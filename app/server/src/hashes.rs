//! The sha256 of model files with no sidecar .json giving it, worked out in the background,
//! so that models put in by hand are found on Civitai too.
//!
//! - Only asked for by POST /civitai/installed, the one place a hash goes out, and only when the
//!   page's button is pressed: listing models never reads a whole file.
//! - And by a recipe that names files by their sha256 (recipe_files.rs): its files go before the
//!   rest of the line, say how far they are read, and can be let go of.
//! - Two files at a time, each on a thread of its own that ends when nothing is left to do.
//! - Kept in `<data>/model-hashes.json` by where the file really is, with its size and time: a
//!   file that changed is read again, one changed while it was read is not kept. Written every
//!   WRITE_EVERY while a line is read and at its end, and only then without the files that are gone.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::py;

const FILE: &str = "model-hashes.json";
const VERSION: u64 = 1;
/// Files read at once.
const READERS: usize = 2;
/// What a program closed in the middle of a long line may have to read again.
const WRITE_EVERY: Duration = Duration::from_secs(5);

#[derive(Default)]
struct State {
    /// The cache, by real path; read from the file on first use.
    known: Option<Map<String, Value>>,
    wanted: VecDeque<PathBuf>,
    /// Waiting or being read.
    pending: HashSet<PathBuf>,
    /// Being read now.
    going: HashMap<PathBuf, Arc<Reading>>,
    readers: usize,
    /// When the cache was written last, and whether something is known since.
    written: Option<Instant>,
    unwritten: bool,
    /// Files read so far, and writings of the cache with the files asked after for them.
    #[cfg(test)]
    reads: usize,
    #[cfg(test)]
    writes: usize,
    #[cfg(test)]
    looks: usize,
}

/// How far a file is read.
#[derive(Default)]
struct Reading {
    done: AtomicU64,
    total: u64,
    stop: AtomicBool,
}

pub struct Hashes {
    path: PathBuf,
    state: Mutex<State>,
}

/// A file's size and time of change, as the cache keeps them.
fn stamp(path: &Path) -> Option<Value> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let since = meta.modified().ok()?.duration_since(SystemTime::UNIX_EPOCH).ok()?;
    Some(json!([meta.len(), since.as_nanos().to_string()]))
}

/// The sha256 of a whole file, in lowercase hex.
pub fn sha256_of(path: &Path) -> std::io::Result<String> {
    read_by(path, &Reading::default())
}

fn read_by(path: &Path, reading: &Reading) -> std::io::Result<String> {
    let mut digest = Sha256::new();
    let mut file = std::fs::File::open(path)?;
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
        reading.done.fetch_add(count as u64, Ordering::Relaxed);
        if reading.stop.load(Ordering::Relaxed) {
            return Err(std::io::ErrorKind::Interrupted.into());
        }
    }
    Ok(digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

impl Hashes {
    pub fn new(data: &Path) -> Arc<Hashes> {
        Arc::new(Hashes { path: data.join(FILE), state: Mutex::new(State::default()) })
    }

    fn read(&self) -> Map<String, Value> {
        let Ok(text) = std::fs::read_to_string(&self.path) else { return Map::new() };
        match serde_json::from_str::<Value>(&text) {
            Ok(Value::Object(found)) if found.get("version") == Some(&json!(VERSION)) => {
                found.get("files").and_then(Value::as_object).cloned().unwrap_or_default()
            }
            _ => Map::new(),
        }
    }

    fn known<'a>(&self, state: &'a mut State) -> &'a mut Map<String, Value> {
        state.known.get_or_insert_with(|| self.read())
    }

    /// The file's sha256 when it is known for the file as it is now; else None, and the file is
    /// put in line to be read (once, however often it is asked for).
    pub fn sha_of(self: &Arc<Self>, path: &Path) -> Option<String> {
        let real = crate::models::realpath(path).unwrap_or_else(|| path.to_path_buf());
        let now = stamp(&real)?;
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(sha) = self.found(&mut state, &real, &now) {
            return Some(sha);
        }
        if state.pending.insert(real.clone()) {
            state.wanted.push_back(real);
            self.start(&mut state);
        }
        None
    }

    fn found(&self, state: &mut State, real: &Path, now: &Value) -> Option<String> {
        let kept = self.known(state).get(real.to_string_lossy().as_ref())?;
        (kept.get("stamp") == Some(now)).then(|| kept.get("sha256").and_then(Value::as_str).map(str::to_string)).flatten()
    }

    fn start(self: &Arc<Self>, state: &mut State) {
        if state.readers < READERS {
            state.readers += 1;
            let hashes = self.clone();
            std::thread::spawn(move || hashes.work());
        }
    }

    /// The file's sha256 when it is known for the file as it is now. Nothing is read for it.
    pub fn known_sha(&self, path: &Path) -> Option<String> {
        let real = crate::models::realpath(path)?;
        let now = stamp(&real)?;
        self.found(&mut self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner()), &real, &now)
    }

    /// Files to be read before the rest of the line, in this order.
    pub fn first(self: &Arc<Self>, paths: &[PathBuf]) {
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for path in paths.iter().rev() {
            let Some(real) = crate::models::realpath(path).filter(|real| real.is_file()) else { continue };
            if let Some(reading) = state.going.get(&real) {
                // Let go of a moment ago and wanted again: read on.
                reading.stop.store(false, Ordering::Relaxed);
                state.pending.insert(real);
                continue;
            }
            state.wanted.retain(|one| *one != real);
            state.pending.insert(real.clone());
            state.wanted.push_front(real);
            self.start(&mut state);
        }
    }

    /// Files not wanted after all: taken out of the line, and one being read is let go of. Who
    /// else waits for one asks for it again.
    pub fn let_go(&self, paths: &[PathBuf]) {
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for real in paths.iter().filter_map(|path| crate::models::realpath(path)) {
            state.wanted.retain(|one| *one != real);
            state.pending.remove(&real);
            if let Some(reading) = state.going.get(&real) {
                reading.stop.store(true, Ordering::Relaxed);
            }
        }
    }

    /// (bytes read, bytes of the file) of a file that waits or is being read, else None.
    pub fn progress(&self, path: &Path) -> Option<(u64, u64)> {
        let real = crate::models::realpath(path)?;
        let state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !state.pending.contains(&real) {
            return None;
        }
        Some(state.going.get(&real).map_or((0, 0), |reading| (reading.done.load(Ordering::Relaxed), reading.total)))
    }

    /// How many files wait or are being read.
    pub fn pending(&self) -> usize {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).pending.len()
    }

    fn work(self: Arc<Self>) {
        loop {
            let next = {
                let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                let next = state.wanted.pop_front();
                match &next {
                    None => {
                        state.readers -= 1;
                        if state.readers == 0 {
                            self.keep(&mut state, true);
                        }
                    }
                    Some(path) => {
                        let total = std::fs::metadata(path).map_or(0, |meta| meta.len());
                        state.going.insert(path.clone(), Arc::new(Reading { total, ..Reading::default() }));
                    }
                }
                next.map(|path| (state.going[&path].clone(), path))
            };
            let Some((reading, path)) = next else { return };
            let before = stamp(&path);
            let sha = read_by(&path, &reading).ok();
            #[cfg(test)]
            {
                self.state.lock().unwrap().reads += 1;
            }
            let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            state.going.remove(&path);
            // Wanted again while the reading was being let go of: it goes back into the line.
            if sha.is_none() && reading.stop.load(Ordering::Relaxed) && state.pending.contains(&path) && !state.wanted.contains(&path) {
                state.wanted.push_front(path);
                continue;
            }
            state.pending.remove(&path);
            // Kept only when the file did not change while it was read.
            let (Some(sha), Some(before)) = (sha, before) else { continue };
            if stamp(&path).as_ref() != Some(&before) {
                continue;
            }
            let key = path.to_string_lossy().into_owned();
            let known = self.known(&mut state);
            known.insert(key, json!({"stamp": before, "sha256": sha}));
            state.unwritten = true;
            let last = state.pending.is_empty();
            if last || state.written.is_none_or(|at| at.elapsed() >= WRITE_EVERY) {
                self.keep(&mut state, last);
            }
        }
    }

    /// Writes what is known, if there is news. `clean`: without the files no longer there, asked after once
    /// for a whole line and not with each of its files.
    fn keep(&self, state: &mut State, clean: bool) {
        if !state.unwritten {
            return;
        }
        #[cfg(test)]
        {
            state.writes += 1;
            state.looks += if clean { state.known.as_ref().map_or(0, Map::len) } else { 0 };
        }
        let known = self.known(state);
        if clean {
            known.retain(|key, _| Path::new(key).is_file());
        }
        let text = py::dumps_line(&json!({"version": VERSION, "files": known}));
        let _ = py::write_whole(&self.path, &text);
        state.unwritten = false;
        state.written = Some(Instant::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [SPEED-005] A long line of files: the cache is not written with each of them, and those known are asked
    /// after once, at the end. What the end leaves is whole, without the file that is gone; and what was
    /// known before the end is on the disk already.
    #[test]
    fn a_long_line_is_not_written_with_each_file() {
        let folder = crate::tests::scratch("hashes-line");
        let hashes = Hashes::new(&folder);
        let gone = folder.join("gone.safetensors");
        std::fs::write(&gone, "gone").unwrap();
        hashes.sha_of(&gone);
        settled(&hashes);
        std::fs::remove_file(&gone).unwrap();
        let files: Vec<PathBuf> = (0..300).map(|n| folder.join(format!("m{n}.safetensors"))).collect();
        for (n, file) in files.iter().enumerate() {
            std::fs::write(file, format!("model {n}")).unwrap();
        }
        let before = {
            let state = hashes.state.lock().unwrap();
            (state.writes, state.looks)
        };
        // All in line before the first is read, as the page asks for them.
        hashes.first(&files);
        settled(&hashes);
        {
            let state = hashes.state.lock().unwrap();
            // By the clock now and then, and once at the end: far from once a file, or a file for a file.
            assert!(state.writes - before.0 <= 30, "{} writings", state.writes - before.0);
            assert!(state.looks - before.1 <= 2 * 301, "{} looks", state.looks - before.1);
        }
        let kept = hashes.read();
        assert_eq!(kept.len(), 300);
        assert!(!kept.keys().any(|path| path.contains("gone")));
        // In the middle of a line, with the last writing some time ago: written before the end.
        let (small, large) = (folder.join("small.safetensors"), folder.join("large.safetensors"));
        std::fs::write(&small, "small").unwrap();
        std::fs::File::create(&large).unwrap().set_len(3 << 30).unwrap();
        hashes.state.lock().unwrap().written = Instant::now().checked_sub(WRITE_EVERY);
        hashes.first(&[large.clone(), small.clone()]);
        let end = Instant::now() + Duration::from_secs(20);
        while hashes.known_sha(&small).is_none() {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(2));
        }
        assert!(hashes.progress(&large).is_some(), "the large one is still read");
        assert_eq!(hashes.read().len(), 301);
        hashes.let_go(&[large]);
        std::fs::remove_dir_all(folder).unwrap();
    }

    fn settled(hashes: &Arc<Hashes>) {
        let end = Instant::now() + Duration::from_secs(10);
        while hashes.pending() > 0 {
            assert!(Instant::now() < end, "the hashes were not worked out");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// [RECIPE-012] A checkpoint of several gigabytes asked for by a recipe: how far it is read is
    /// said, it goes before the rest of the line, and let go of, its reading ends and nothing is kept.
    #[test]
    fn a_file_asked_for_first_says_how_far_it_is_and_can_be_let_go_of() {
        let folder = crate::tests::scratch("hashes-first");
        let large = folder.join("large.safetensors");
        std::fs::File::create(&large).unwrap().set_len(3 << 30).unwrap();
        let hashes = Hashes::new(&folder);
        hashes.first(std::slice::from_ref(&large));
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            let (done, total) = hashes.progress(&large).expect("it is being read");
            if done > 0 {
                assert!(done < total && total == 3 << 30);
                break;
            }
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(2));
        }
        hashes.let_go(std::slice::from_ref(&large));
        assert_eq!((hashes.progress(&large), hashes.pending()), (None, 0));
        while hashes.state.lock().unwrap().readers > 0 {
            assert!(Instant::now() < end, "the reading went on");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(hashes.known_sha(&large), None);
        assert!(!folder.join(FILE).exists());
        // Asked for in front, and known after without reading.
        let small = folder.join("small.safetensors");
        std::fs::write(&small, b"small").unwrap();
        hashes.first(std::slice::from_ref(&small));
        settled(&hashes);
        assert_eq!(hashes.known_sha(&small), Some(sha256_of(&small).unwrap()));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn worked_out_once_kept_and_read_again_when_the_file_changes() {
        let folder = std::env::temp_dir().join(format!("nyxd-hashes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let files: Vec<PathBuf> = (0..5).map(|n| folder.join(format!("m{n}.safetensors"))).collect();
        for (n, file) in files.iter().enumerate() {
            std::fs::write(file, format!("model {n}").repeat(1000 * (n + 1))).unwrap();
        }
        let hashes = Hashes::new(&folder);
        // Asked twice, mostly before it is read: put in line once. The worker may already have
        // read a small file by the second ask, so that one answers with its hash.
        for file in files.iter().chain(files.iter()) {
            let answer = hashes.sha_of(file);
            assert!(answer.is_none() || answer == Some(sha256_of(file).unwrap()), "{answer:?}");
        }
        assert!(hashes.pending() <= files.len());
        settled(&hashes);
        assert_eq!(hashes.state.lock().unwrap().reads, files.len(), "each read once");
        for file in &files {
            assert_eq!(hashes.sha_of(file), Some(sha256_of(file).unwrap()));
        }
        assert_eq!(hashes.sha_of(&files[0]).unwrap(), format!("{:x}", Sha256::digest(b"model 0".repeat(1000))));
        // Kept on disk: a new server knows them without reading.
        let again = Hashes::new(&folder);
        assert_eq!(again.sha_of(&files[1]), Some(sha256_of(&files[1]).unwrap()));
        assert_eq!(again.pending(), 0);
        // A changed file is read again; one gone is dropped and never asked for.
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&files[2], "changed").unwrap();
        std::fs::remove_file(&files[3]).unwrap();
        assert_eq!(again.sha_of(&files[3]), None);
        assert_eq!(again.pending(), 0);
        assert_eq!(again.sha_of(&files[2]), None);
        settled(&again);
        assert_eq!(again.sha_of(&files[2]).unwrap(), format!("{:x}", Sha256::digest(b"changed")));
        let kept: Value = serde_json::from_str(&std::fs::read_to_string(folder.join(FILE)).unwrap()).unwrap();
        assert_eq!(kept["files"].as_object().unwrap().len(), 4, "the gone file is no longer kept");
        // A folder, or nothing there, has no hash.
        assert_eq!(again.sha_of(&folder), None);
        assert_eq!(again.sha_of(&folder.join("none.safetensors")), None);
        assert_eq!(again.pending(), 0);
        // A file that changes while it is read: its hash is not kept.
        let growing = folder.join("growing.safetensors");
        std::fs::write(&growing, vec![7u8; 64 << 20]).unwrap();
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let writer = {
            let (growing, stop) = (growing.clone(), stop.clone());
            std::thread::spawn(move || {
                use std::io::Write;
                let mut file = std::fs::OpenOptions::new().append(true).open(&growing).unwrap();
                while !stop.load(std::sync::atomic::Ordering::SeqCst) {
                    file.write_all(b"more").unwrap();
                    file.flush().unwrap();
                }
            })
        };
        // On a busy machine the writer may get no turn during one read, and the file has not changed
        // then: read again, a few times. Kept every time is a failure.
        let mut changing;
        let mut tries = 0;
        loop {
            let _ = std::fs::remove_file(folder.join(FILE));
            changing = Hashes::new(&folder);
            assert_eq!(changing.sha_of(&growing), None);
            settled(&changing);
            tries += 1;
            if !folder.join(FILE).exists() || tries == 8 {
                break;
            }
        }
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
        writer.join().unwrap();
        assert!(!folder.join(FILE).exists(), "nothing kept of a file that changed while it was read");
        assert_eq!(changing.sha_of(&growing), None);
        settled(&changing);
        assert_eq!(changing.sha_of(&growing), Some(sha256_of(&growing).unwrap()));
        // A cache of another version, or broken, is read as empty.
        for broken in ["{\"version\": 2, \"files\": {}}", "not json", "[]"] {
            std::fs::write(folder.join(FILE), broken).unwrap();
            let fresh = Hashes::new(&folder);
            assert_eq!(fresh.sha_of(&files[0]), None);
            settled(&fresh);
        }
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
