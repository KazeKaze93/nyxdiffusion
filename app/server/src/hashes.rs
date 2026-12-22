//! The sha256 of model files with no sidecar .json giving it, worked out in the background
//! (ROADMAP section 12, item 3), so that models put in by hand are found on Civitai too.
//!
//! - Only asked for by POST /civitai/installed, the one place a hash goes out, and only when the
//!   page's button is pressed: listing models never reads a whole file.
//! - Two files at a time, each on a thread of its own that ends when nothing is left to do.
//! - Kept in `<data>/model-hashes.json` by where the file really is, with its size and time: a
//!   file that changed is read again, one changed while it was read is not kept.

use std::collections::{HashSet, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::py;

const FILE: &str = "model-hashes.json";
const VERSION: u64 = 1;
/// Files read at once.
const READERS: usize = 2;

#[derive(Default)]
struct State {
    /// The cache, by real path; read from the file on first use.
    known: Option<Map<String, Value>>,
    wanted: VecDeque<PathBuf>,
    /// Waiting or being read.
    pending: HashSet<PathBuf>,
    readers: usize,
    /// Files read so far.
    #[cfg(test)]
    reads: usize,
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
    let mut digest = Sha256::new();
    let mut file = std::fs::File::open(path)?;
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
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
        let key = real.to_string_lossy().into_owned();
        if let Some(kept) = self.known(&mut state).get(&key) {
            if kept.get("stamp") == Some(&now) {
                if let Some(sha) = kept.get("sha256").and_then(Value::as_str) {
                    return Some(sha.to_string());
                }
            }
        }
        if state.pending.insert(real.clone()) {
            state.wanted.push_back(real);
            if state.readers < READERS {
                state.readers += 1;
                let hashes = self.clone();
                std::thread::spawn(move || hashes.work());
            }
        }
        None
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
                if next.is_none() {
                    state.readers -= 1;
                }
                next
            };
            let Some(path) = next else { return };
            let before = stamp(&path);
            let sha = sha256_of(&path).ok();
            #[cfg(test)]
            {
                self.state.lock().unwrap().reads += 1;
            }
            let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            state.pending.remove(&path);
            // Kept only when the file did not change while it was read.
            let (Some(sha), Some(before)) = (sha, before) else { continue };
            if stamp(&path).as_ref() != Some(&before) {
                continue;
            }
            let key = path.to_string_lossy().into_owned();
            let known = self.known(&mut state);
            known.insert(key, json!({"stamp": before, "sha256": sha}));
            // Files no longer there are dropped as it is written.
            known.retain(|key, _| Path::new(key).is_file());
            let text = py::dumps_line(&json!({"version": VERSION, "files": known}));
            let _ = py::write_whole(&self.path, &text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn settled(hashes: &Arc<Hashes>) {
        let end = Instant::now() + Duration::from_secs(10);
        while hashes.pending() > 0 {
            assert!(Instant::now() < end, "the hashes were not worked out");
            std::thread::sleep(Duration::from_millis(10));
        }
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
