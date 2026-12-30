//! The watched folder: pictures that arrive in one folder of this computer go through Hires fix or
//! get a saved look of Adjust, one after another, behind whatever the user asks for.
//!
//! What is there is looked at every LOOK_EVERY seconds (a network drive may tell of no change by
//! itself). A picture is taken once its size and time have stood still for two looks and it can be
//! read to its end. It is copied into the library, never moved, never written: the originals are
//! only read. `watching.db` of the data folder is the ledger: the folder and its work as they were
//! switched on, and every file with how it was when last seen and what came of it. After a start
//! the watch is paused until the user says go on; a file that was in the engine's hands is taken
//! up again, unless its result is in the library already.
//!
//! What the watch needs of the program (the library, the job line, the models) it asks a `World`
//! for, so that the tests can give it one of their own.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::{importing, py};

pub const FILE: &str = "watching.db";
/// Seconds between two looks at the folder.
pub const LOOK_EVERY: f64 = 2.0;
/// Seconds between two looks that ask each file by itself (`pictures_in`).
const EACH_EVERY: f64 = 60.0;
/// Seconds a picture that cannot be read is waited for after it last changed: a copy may have
/// come to a halt half-way.
const PATIENCE: f64 = 30.0;
/// Failures in a row that stop the watch.
const IN_A_ROW: usize = 3;
/// Free bytes the disk of the library must have for another file.
const ROOM: u64 = 500 * 1024 * 1024;
/// Of the pictures there before the watch: how many are read at one look, and for how many seconds.
const OLD_AT_ONCE: usize = 100;
const OLD_FOR: f64 = 0.2;
/// The files left out that the page is told of, the last ones first.
const TOLD: usize = 200;
/// Why a file is left: its copy was deleted from the library.
const DELETED: &str = "deleted";
/// Pictures a folder is taken from (`FOLDER_PICTURES`).
pub const PICTURES: [&str; 4] = [".png", ".jpg", ".jpeg", ".webp"];

/// What the watch asks of the program.
pub trait World {
    /// Whether the engine can take a file now, and nothing the user asked for waits or runs.
    fn free_to_work(&self) -> bool;
    /// The checkpoints there are.
    fn models(&self) -> Vec<String>;
    /// Bytes free where the library is.
    fn room(&self) -> Option<u64>;
    /// The picture into the library, its id.
    fn take(&self, watch: &Watch, name: &str, data: &[u8]) -> Result<String, String>;
    /// The work on a picture of the library into the line: the job's id.
    fn submit(&self, watch: &Watch, picture: &str) -> String;
    /// How a job stands.
    fn job(&self, id: &str) -> Stands;
    /// What the engine noted on a job that is done (`Job.notes`).
    fn notes(&self, id: &str) -> Value;
    /// The file of the newest version made of a picture, when there is one; an error while the
    /// library cannot say.
    fn made_of(&self, picture: &str) -> Result<Option<PathBuf>, String>;
    /// Whether the library has that picture still.
    fn has(&self, picture: &str) -> bool;
    /// Whether this folder may not be watched any more: files are saved into it by now.
    fn taken(&self, folder: &Path) -> bool;
}

#[derive(Clone, Debug, PartialEq)]
pub enum Stands {
    Going,
    Done,
    Failed(String),
    /// The engine went while it held the job.
    Dropped,
    Cancelled,
    /// The line does not know it.
    Unknown,
}

/// The folder and its work, as they were when it was switched on.
#[derive(Clone, Debug, PartialEq)]
pub struct Watch {
    pub folder: String,
    /// {"kind": "finish", "how", "prompt", "model"} or {"kind": "adjust", "look", "stack"}.
    pub work: Map<String, Value>,
    pub since: f64,
}

impl Watch {
    pub fn text(&self, key: &str) -> String {
        importing::text_or_empty(self.work.get(key))
    }

    /// Whether a checkpoint is needed for it.
    fn needs_model(&self) -> bool {
        self.text("kind") == "finish" && self.work.get("how").and_then(|how| how.get("enlarge_only")) != Some(&Value::Bool(true))
    }

    /// The batch its pictures go into: one a day.
    pub fn sheet(&self) -> String {
        let day = chrono::Local::now().format("%Y-%m-%d");
        let made = Sha256::digest(format!("{day}|{}|{}", self.folder, self.since));
        made.iter().take(16).map(|byte| format!("{byte:02x}")).collect()
    }
}

/// Size in bytes and time of the last change in nanoseconds.
type Stamp = (i64, i64);

#[derive(Clone, Debug, Default, PartialEq)]
struct Row {
    stamp: Stamp,
    /// Of the whole file; of one that is old, of its picture alone (`core_of`), "" until it was read.
    sha: String,
    /// old (there before the watch, not asked for), waiting, sent, done, failed, left
    state: String,
    /// A word of ours (large, same, old, unread) or what the engine said; of one that is done, how it
    /// was done otherwise than asked (`otherwise`).
    why: String,
    /// The picture of the library it became, and the job it is in.
    picture: String,
    job: String,
    seen: f64,
    at: f64,
}

#[derive(Default)]
struct Kept {
    db: Option<Connection>,
    watch: Option<Watch>,
    /// on, paused or stopped
    state: String,
    /// Why it is stopped or paused: restart, cancelled, folder, own, disk, model, errors; "" for a pause asked for.
    why: String,
    files: BTreeMap<String, Row>,
    /// Files that are new or have changed, not yet still: (stamp, looks it stood still, since).
    fresh: HashMap<String, (Stamp, u32, f64)>,
    /// Unreadable so far, and since when their stamp stands.
    unread: HashMap<String, f64>,
    /// The sha256 of what was made, an export put back into the folder being no new picture, and
    /// of the pictures it was made of (`core_of`), which may get a tag written into them.
    made: HashSet<String>,
    /// The picture in the engine's hands (`core_of`).
    core: String,
    /// Old ones that cannot be read, and when the last were (`know_the_old`).
    unknown: HashSet<String>,
    learnt: f64,
    in_a_row: usize,
    /// Dropped once by an engine that stopped: a second time is a failure.
    again: HashSet<String>,
    looked: f64,
    /// When each file was last asked by itself.
    each: f64,
    /// Held back by the user's own jobs or by an engine that is not there.
    held: bool,
}

pub struct Watching {
    data: PathBuf,
    kept: Mutex<Kept>,
}

fn stamp_of(path: &Path) -> Option<Stamp> {
    #[cfg(test)]
    ASKED.with(|times| times.set(times.get() + 1));
    stamp_by(&std::fs::metadata(path).ok()?)
}

#[cfg(test)]
thread_local! {
    /// How often a file by itself was asked for its size and time.
    static ASKED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn stamp_by(meta: &std::fs::Metadata) -> Option<Stamp> {
    if !meta.is_file() {
        return None;
    }
    let time = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).map(|since| since.as_nanos() as i64).unwrap_or(0);
    Some((meta.len() as i64, time))
}

#[cfg(windows)]
fn hidden(entry: &std::fs::DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    entry.metadata().is_ok_and(|meta| meta.file_attributes() & 0x2 != 0)
}

#[cfg(not(windows))]
fn hidden(_entry: &std::fs::DirEntry) -> bool {
    false
}

/// The pictures of a folder, without its subfolders, hidden files and half-made downloads
/// (`a.png.part` does not end as a picture does). An error when the folder is not there.
///
/// Windows tells the size and time of a file with the list of its folder, but late for one that is being
/// written. So what the list says is taken only where it is what is `known` already; any other file is
/// asked by itself, as each of them was: 50 000 took over a second, every two seconds.
fn pictures_in(folder: &Path, known: &HashMap<String, Stamp>) -> std::io::Result<Vec<(String, Stamp)>> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let lower = name.to_lowercase();
        if name.starts_with('.') || !PICTURES.iter().any(|ending| lower.ends_with(ending)) || hidden(&entry) {
            continue;
        }
        let listed = if cfg!(windows) { entry.metadata().ok().and_then(|meta| stamp_by(&meta)) } else { None };
        let same = listed.filter(|stamp| known.get(&name) == Some(stamp));
        if let Some(stamp) = same.or_else(|| stamp_of(&entry.path())) {
            found.push((name, stamp));
        }
    }
    found.sort_by_cached_key(|(name, _)| name.to_lowercase());
    Ok(found)
}

/// Whether a file ends as its kind ends: decoders forgive a JPEG that breaks off. The small
/// picture inside a photo has an end of its own, so only the file's last part counts.
fn whole(data: &[u8]) -> bool {
    if data.starts_with(&[0xFF, 0xD8]) {
        return data[data.len().saturating_sub(4096)..].windows(2).any(|two| two == [0xFF, 0xD9]);
    }
    if data.starts_with(b"RIFF") && data.len() >= 12 {
        let said = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
        return data.len() >= said + 8;
    }
    true
}

/// The sha256 of the picture in a file, without the words, tags and dates beside it: a program that
/// writes those into a file makes no other picture of it. Of the whole file where its parts cannot
/// be told.
fn core_of(data: &[u8]) -> String {
    let mut core = Sha256::new();
    let mut any = false;
    let mut take = |part: &[u8]| {
        core.update(part);
        any = true;
    };
    let long = |at: usize, big: bool| data.get(at..at + 4).map(|four| <[u8; 4]>::try_from(four).unwrap()).map(|four| if big { u32::from_be_bytes(four) } else { u32::from_le_bytes(four) } as usize);
    if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        let mut at = 8;
        while let Some(size) = long(at, true) {
            let end = (at + 12).saturating_add(size).min(data.len());
            if matches!(data.get(at + 4..at + 8), Some(b"IHDR" | b"PLTE" | b"tRNS" | b"IDAT" | b"fdAT")) {
                take(&data[at + 4..end]);
            }
            at = end;
        }
    } else if data.starts_with(&[0xFF, 0xD8]) {
        let mut at = 2;
        while let Some(&[0xFF, kind, high, low]) = data.get(at..at + 4) {
            let end = (at + 2 + usize::from(u16::from_be_bytes([high, low]))).min(data.len());
            if kind == 0xDA {
                take(&data[at..]); // the picture itself, to the end
                break;
            }
            // The programs' own parts (Exif, XMP, a profile) and a comment.
            if !matches!(kind, 0xE0..=0xEF | 0xFE) {
                take(&data[at..end]);
            }
            at = end;
        }
    } else if data.starts_with(b"RIFF") {
        let mut at = 12;
        while let Some(size) = long(at + 4, false) {
            let end = (at + 8).saturating_add(size).min(data.len());
            if matches!(&data[at..at + 4], b"VP8 " | b"VP8L" | b"ALPH" | b"ANMF") {
                take(&data[at..end]);
            }
            at = end + (size & 1);
        }
    }
    let core: String = if any { core.finalize().iter().map(|byte| format!("{byte:02x}")).collect() } else { sha_of(data) };
    format!("core:{core}")
}

/// What was done otherwise than asked, of a job's notes: another checkpoint in place of one that is
/// not here, the plain way instead of tiles. "" when all went as asked.
fn otherwise(notes: &Value) -> String {
    let mut said = Map::new();
    for key in ["gone", "alike", "other", "why", "said"] {
        if let Some(note) = notes.get(key).filter(|note| crate::library::truthy(Some(note))) {
            said.insert(key.into(), note.clone());
        }
    }
    if said.is_empty() { String::new() } else { py::dumps(&Value::Object(said)) }
}

fn sha_of(data: &[u8]) -> String {
    Sha256::digest(data).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A path as it really is, for comparing: links followed, in one case where the system has one.
fn real(path: &Path) -> Option<PathBuf> {
    let found = std::fs::canonicalize(path).ok()?;
    Some(if cfg!(windows) { PathBuf::from(found.to_string_lossy().to_lowercase()) } else { found })
}

/// Why a folder cannot be watched: it is not there, or it is one of `own` (the program's own),
/// lies in one or contains one.
pub fn refused(folder: &Path, own: &[PathBuf]) -> Option<&'static str> {
    if folder.as_os_str().is_empty() || !folder.is_dir() {
        return Some("There is no such folder.");
    }
    let Some(asked) = real(folder) else { return Some("There is no such folder.") };
    let taken = own.iter().filter_map(|one| real(one)).any(|one| asked.starts_with(&one) || one.starts_with(&asked));
    taken.then_some("NyxDiffusion keeps its own files in this folder, in a folder inside it or in one around it. Choose another folder.")
}

/// The folders the program saves into, as Settings, Storage has them (save-folders.json). `usual`:
/// where pictures go when no folder is chosen for them.
pub fn save_folders(data: &Path, usual: Option<PathBuf>) -> Vec<PathBuf> {
    let kept: BTreeMap<String, String> = std::fs::read(data.join("save-folders.json")).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default();
    let kept: BTreeMap<String, PathBuf> = kept.into_iter().map(|(kind, folder)| (kind, PathBuf::from(folder))).filter(|(_, folder)| folder.is_absolute()).collect();
    let usual = usual.filter(|_| ["pictures", "exports"].iter().any(|kind| !kept.contains_key(*kind)));
    kept.into_values().chain(usual).collect()
}

impl Kept {
    fn db(&self) -> rusqlite::Result<&Connection> {
        self.db.as_ref().ok_or(rusqlite::Error::InvalidQuery)
    }

    /// The ledger: made when it is not there; one that cannot be read is put aside, never deleted.
    fn open(data: &Path) -> rusqlite::Result<Connection> {
        let db = Connection::open(data.join(FILE))?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS watch (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, size INTEGER NOT NULL, time INTEGER NOT NULL, sha TEXT NOT NULL,
                 state TEXT NOT NULL, why TEXT NOT NULL, picture TEXT NOT NULL, job TEXT NOT NULL, seen REAL NOT NULL, at REAL NOT NULL);
             CREATE TABLE IF NOT EXISTS made (sha TEXT PRIMARY KEY);",
        )?;
        Ok(db)
    }

    fn read(&mut self) -> rusqlite::Result<()> {
        let db = self.db.as_ref().ok_or(rusqlite::Error::InvalidQuery)?;
        let said: HashMap<String, String> = db.prepare("SELECT key, value FROM watch")?.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<Result<_, _>>()?;
        let watch = said.get("watch").and_then(|text| serde_json::from_str::<Value>(text).ok()).and_then(|value| {
            Some(Watch { folder: value.get("folder")?.as_str()?.to_string(), work: value.get("work")?.as_object()?.clone(), since: value.get("since")?.as_f64()? })
        });
        let files = db
            .prepare("SELECT name, size, time, sha, state, why, picture, job, seen, at FROM files")?
            .query_map([], |row| {
                Ok((row.get(0)?, Row { stamp: (row.get(1)?, row.get(2)?), sha: row.get(3)?, state: row.get(4)?, why: row.get(5)?, picture: row.get(6)?, job: row.get(7)?, seen: row.get(8)?, at: row.get(9)? }))
            })?
            .collect::<Result<_, _>>()?;
        let made = db.prepare("SELECT sha FROM made")?.query_map([], |row| row.get(0))?.collect::<Result<_, _>>()?;
        self.files = files;
        self.made = made;
        self.watch = watch;
        // Never at work unasked after a start. One that had stopped still says why.
        self.state = if said.get("state").is_some_and(|state| state == "stopped") { "stopped" } else { "paused" }.into();
        self.why = if self.state == "stopped" { said.get("why").cloned().unwrap_or_default() } else { "restart".into() };
        Ok(())
    }

    /// Says how the watch stands, kept at once.
    fn stand(&mut self, state: &str, why: &str) {
        self.state = state.into();
        self.why = why.into();
        let kept = self.db().and_then(|db| {
            for (key, value) in [("state", state), ("why", why)] {
                db.execute("INSERT INTO watch (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, value])?;
            }
            Ok(())
        });
        if let Err(why) = kept {
            eprintln!("The watched folder's ledger was not written: {why}");
        }
    }

    fn write(writing: &rusqlite::Transaction, changed: &[(String, Row)]) -> rusqlite::Result<()> {
        for (name, row) in changed {
            writing.execute(
                "INSERT OR REPLACE INTO files (name, size, time, sha, state, why, picture, job, seen, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![name, row.stamp.0, row.stamp.1, row.sha, row.state, row.why, row.picture, row.job, row.seen, row.at],
            )?;
        }
        Ok(())
    }

    fn put(&mut self, changed: Vec<(String, Row)>) {
        let kept = self.db.as_mut().ok_or(rusqlite::Error::InvalidQuery).and_then(|db| {
            let writing = db.transaction()?;
            Kept::write(&writing, &changed)?;
            writing.commit()
        });
        if let Err(why) = kept {
            eprintln!("The watched folder's ledger was not written: {why}");
        }
        self.files.extend(changed);
    }

    fn drop_file(&mut self, name: &str) {
        let _ = self.db().and_then(|db| db.execute("DELETE FROM files WHERE name = ?1", [name]));
        self.files.remove(name);
    }

    fn keep_made(&mut self, sha: String) {
        let _ = self.db().and_then(|db| db.execute("INSERT OR IGNORE INTO made (sha) VALUES (?1)", [&sha]));
        self.made.insert(sha);
    }

    fn change(&mut self, name: &str, change: impl FnOnce(&mut Row)) {
        let Some(mut row) = self.files.get(name).cloned() else { return };
        change(&mut row);
        self.put(vec![(name.to_string(), row)]);
    }

    fn sent(&self) -> Option<(String, Row)> {
        self.files.iter().find(|(_, row)| row.state == "sent").map(|(name, row)| (name.clone(), row.clone()))
    }

    fn next(&self) -> Option<(String, Row)> {
        self.files
            .iter()
            .filter(|(name, row)| row.state == "waiting" && !self.unread.contains_key(*name) && !self.fresh.contains_key(*name))
            .min_by(|(a, one), (b, other)| one.seen.total_cmp(&other.seen).then_with(|| a.to_lowercase().cmp(&b.to_lowercase())))
            .map(|(name, row)| (name.clone(), row.clone()))
    }

    fn count(&self, state: &str) -> usize {
        self.files.values().filter(|row| row.state == state).count()
    }

    /// A picture that was there before the watch, found again by its content: under another name,
    /// touched, or a copy of one still there.
    fn was_there(&mut self, name: &str, core: &str, now: f64) -> bool {
        // The row of this very file has kept what it was.
        let itself = self.files.get(name).is_some_and(|row| row.sha == core);
        let first = self.files.iter().find(|(other, row)| *other != name && row.state == "old" && row.sha == core).map(|(other, _)| other.clone());
        if !itself && first.is_none() {
            return false;
        }
        let copy = !itself && first.is_some_and(|first| self.watch.as_ref().is_some_and(|watch| Path::new(&watch.folder).join(first).is_file()));
        self.change(name, |row| {
            row.state = if copy { "left" } else { "old" }.into();
            row.why = if copy { "old".into() } else { String::new() };
            row.sha = core.into();
            row.at = now;
        });
        true
    }

    /// A file that came to nothing; the third in a row stops the watch.
    fn fail(&mut self, name: &str, why: &str, now: f64) {
        self.change(name, |row| {
            row.state = "failed".into();
            row.why = why.into();
            row.at = now;
        });
        self.in_a_row += 1;
        if self.in_a_row >= IN_A_ROW && self.state == "on" {
            self.stand("stopped", "errors");
        }
    }

    /// What is in the folder now against the ledger: a file that is new or has changed waits
    /// until it stands still for two looks.
    fn compare(&mut self, found: Vec<(String, Stamp)>, now: f64) {
        let there: HashSet<&str> = found.iter().map(|(name, _)| name.as_str()).collect();
        // One taken out of the folder before its turn is not asked for any more.
        let gone: Vec<String> = self.files.iter().filter(|(name, row)| row.state == "waiting" && !there.contains(name.as_str())).map(|(name, _)| name.clone()).collect();
        self.fresh.retain(|name, _| there.contains(name.as_str()));
        self.unread.retain(|name, _| there.contains(name.as_str()));
        for name in gone {
            self.drop_file(&name);
        }
        // An old one under another name: its size and time went with it.
        let mut moved: HashMap<Stamp, Vec<String>> = HashMap::new();
        for (name, row) in self.files.iter().filter(|(name, row)| row.state == "old" && !there.contains(name.as_str())) {
            moved.entry(row.stamp).or_default().push(name.clone());
        }
        let mut settled = Vec::new();
        for (name, stamp) in found {
            if !moved.is_empty() && !self.files.contains_key(&name) {
                if let Some(was) = moved.get_mut(&stamp).and_then(Vec::pop) {
                    let row = self.files.get(&was).cloned().unwrap_or_default();
                    self.fresh.remove(&name);
                    self.drop_file(&was);
                    settled.push((name, row));
                    continue;
                }
            }
            let known = self.files.get(&name);
            if known.is_some_and(|row| row.stamp == stamp || row.state == "sent") {
                self.fresh.remove(&name);
                continue;
            }
            let still = match self.fresh.get(&name) {
                Some((was, looks, since)) if *was == stamp => (stamp, looks + 1, *since),
                _ => (stamp, 1, now),
            };
            if still.1 < 2 || now - still.2 < LOOK_EVERY * 0.9 {
                self.fresh.insert(name, still);
                continue;
            }
            self.fresh.remove(&name);
            self.unread.remove(&name);
            let mut row = Row { stamp, state: "waiting".into(), seen: now, at: now, ..Row::default() };
            if let Some(known) = known {
                // Written again: whether it is another picture, its bytes will say.
                row.sha = known.sha.clone();
                row.picture = known.picture.clone();
                // With what was to be said of it, should it be the same picture.
                row.why = match known.state.as_str() {
                    "done" => format!("done{}", known.why),
                    "waiting" if known.why.starts_with("done") => known.why.clone(),
                    _ => String::new(),
                };
            }
            settled.push((name, row));
        }
        if !settled.is_empty() {
            self.put(settled);
        }
    }
}

impl Watching {
    /// The watch as the ledger has it: paused, when there is one.
    pub fn new(data: &Path) -> Watching {
        let mut kept = Kept::default();
        if data.join(FILE).is_file() {
            let read = Kept::open(data).and_then(|db| {
                kept.db = Some(db);
                kept.read()
            });
            if let Err(why) = read {
                eprintln!("The watched folder's ledger cannot be read and is put aside: {why}");
                kept = Kept::default();
                let _ = std::fs::rename(data.join(FILE), data.join(format!("{FILE}.unreadable")));
            }
        }
        Watching { data: data.to_path_buf(), kept: Mutex::new(kept) }
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Whether a folder is watched, at work or not.
    pub fn there(&self) -> bool {
        self.kept().watch.is_some()
    }

    /// Whether the next look may hand a file over: then the engine is asked for what it has.
    pub fn wants_work(&self) -> bool {
        let kept = self.kept();
        kept.watch.is_some() && kept.state == "on" && kept.sent().is_none() && kept.count("waiting") > 0
    }

    /// Whether something goes on now, so that the next look comes soon.
    pub fn at_work(&self) -> bool {
        let kept = self.kept();
        kept.watch.is_some() && (kept.sent().is_some() || (kept.state == "on" && kept.count("waiting") > 0))
    }

    /// The job of the file in the engine's hands.
    pub fn job(&self) -> String {
        self.kept().sent().map(|(_, row)| row.job).unwrap_or_default()
    }

    /// How many pictures are in a folder that may be watched.
    pub fn count(folder: &Path) -> Result<usize, &'static str> {
        pictures_in(folder, &HashMap::new()).map(|found| found.len()).map_err(|_| "This folder cannot be read.")
    }

    /// Switches a watch on; `old`: the pictures there already are asked for too.
    pub fn begin(&self, folder: &Path, work: Map<String, Value>, old: bool, now: f64) -> Result<(), String> {
        let mut kept = self.kept();
        if kept.watch.is_some() {
            return Err("A folder is watched already. Turn that off first.".into());
        }
        let found = pictures_in(folder, &HashMap::new()).map_err(|_| "This folder cannot be read.".to_string())?;
        let watch = Watch { folder: folder.to_string_lossy().into_owned(), work, since: now };
        // As they are now: one that is still being written changes, and then it is a new one.
        let there: Vec<(String, Row)> = if old { Vec::new() } else { found.into_iter().map(|(name, stamp)| (name, Row { stamp, state: "old".into(), seen: now, at: now, ..Row::default() })).collect() };
        let begun = (|| -> rusqlite::Result<Connection> {
            let db = match kept.db.take() {
                Some(db) => db,
                None => Kept::open(&self.data)?,
            };
            // All of it or nothing: without the list of the old ones, all would be new after a start.
            let writing = db.unchecked_transaction()?;
            writing.execute_batch("DELETE FROM files; DELETE FROM made; DELETE FROM watch;")?;
            let text = py::dumps(&json!({"folder": watch.folder, "work": watch.work, "since": watch.since}));
            writing.execute("INSERT INTO watch (key, value) VALUES ('watch', ?1), ('state', 'on'), ('why', '')", [text])?;
            Kept::write(&writing, &there)?;
            writing.commit()?;
            Ok(db)
        })();
        let db = begun.map_err(|why| {
            eprintln!("The watched folder's ledger was not written: {why}");
            "The watch could not be saved: the disk may be full or the file is held by another program.".to_string()
        })?;
        *kept = Kept { db: Some(db), watch: Some(watch), state: "on".into(), files: there.into_iter().collect(), ..Kept::default() };
        Ok(())
    }

    /// Stops handing files over; the one in the engine's hands ends. `drop`: takes a job out of
    /// the line that the engine has not begun, and says whether it did.
    pub fn pause(&self, drop: &dyn Fn(&str) -> bool) {
        let mut kept = self.kept();
        if kept.watch.is_none() || kept.state != "on" {
            return;
        }
        kept.stand("paused", "");
        if let Some((name, _)) = kept.sent().filter(|(_, row)| drop(&row.job)) {
            kept.change(&name, |row| row.state = "waiting".into());
        }
    }

    /// Goes on, when the folder is there and may still be watched. `taken`: files are saved into it.
    pub fn resume(&self, taken: &dyn Fn(&Path) -> bool) {
        let mut kept = self.kept();
        let Some(folder) = kept.watch.as_ref().map(|watch| PathBuf::from(&watch.folder)) else { return };
        kept.in_a_row = 0;
        kept.looked = 0.0;
        if std::fs::read_dir(&folder).is_err() {
            kept.stand("stopped", "folder");
        } else if taken(&folder) {
            kept.stand("stopped", "own");
        } else {
            kept.stand("on", "");
        }
    }

    /// The files that failed wait again.
    pub fn retry(&self, now: f64) {
        let mut kept = self.kept();
        let again: Vec<(String, Row)> = kept.files.iter().filter(|(_, row)| row.state == "failed").map(|(name, row)| (name.clone(), Row { state: "waiting".into(), why: String::new(), seen: now, at: now, ..row.clone() })).collect();
        for (name, _) in &again {
            kept.unread.remove(name);
        }
        kept.again.clear();
        kept.put(again);
    }

    /// These pictures were deleted from the library: a file that waits with its copy there is left alone,
    /// or the copy would be made again.
    pub fn let_be(&self, pictures: &[String]) {
        self.turn(pictures, ("waiting", ""), ("left", DELETED));
    }

    /// They are in the library again: their files wait as before.
    pub fn take_up(&self, pictures: &[String]) {
        self.turn(pictures, ("left", DELETED), ("waiting", ""));
    }

    fn turn(&self, pictures: &[String], from: (&str, &str), to: (&str, &str)) {
        let mut kept = self.kept();
        let of_these = |row: &Row| row.state == from.0 && row.why == from.1 && !row.picture.is_empty() && pictures.contains(&row.picture);
        let rows: Vec<(String, Row)> = kept.files.iter().filter(|(_, row)| of_these(row)).map(|(name, row)| (name.clone(), Row { state: to.0.into(), why: to.1.into(), ..row.clone() })).collect();
        if !rows.is_empty() {
            kept.put(rows);
        }
    }

    /// No folder is watched any more. What was made stays in the library, and a file the engine
    /// has begun is ended.
    pub fn end(&self, drop: &dyn Fn(&str) -> bool) {
        let mut kept = self.kept();
        if let Some((_, row)) = kept.sent() {
            drop(&row.job);
        }
        if let Err(why) = kept.db().and_then(|db| db.execute_batch("DELETE FROM watch; DELETE FROM files; DELETE FROM made;")) {
            eprintln!("The watched folder's ledger was not written: {why}");
        }
        *kept = Kept { db: kept.db.take(), ..Kept::default() };
    }

    /// Where the file of each picture brought in from the folder lies: rereading.rs.
    pub fn originals(&self) -> HashMap<String, PathBuf> {
        let kept = self.kept();
        let Some(watch) = &kept.watch else { return HashMap::new() };
        let folder = Path::new(&watch.folder);
        kept.files.iter().filter(|(_, row)| !row.picture.is_empty()).map(|(name, row)| (row.picture.clone(), folder.join(name))).collect()
    }

    /// What the page shows.
    pub fn told(&self) -> Map<String, Value> {
        let kept = self.kept();
        let mut told = Map::new();
        let Some(watch) = &kept.watch else {
            told.insert("state".into(), json!("off"));
            return told;
        };
        let sent = kept.sent();
        let mut left: Vec<(&String, &Row)> = kept.files.iter().filter(|(_, row)| matches!(row.state.as_str(), "failed" | "left")).collect();
        left.sort_by(|a, b| b.1.at.total_cmp(&a.1.at).then_with(|| a.0.cmp(b.0)));
        let all = left.len();
        let left: Vec<Value> = left.into_iter().take(TOLD).map(|(name, row)| json!({"name": name, "why": row.why, "failed": row.state == "failed"})).collect();
        let mut noted: Vec<(&String, &Row)> = kept.files.iter().filter(|(_, row)| row.state == "done" && !row.why.is_empty()).collect();
        noted.sort_by(|a, b| b.1.at.total_cmp(&a.1.at).then_with(|| a.0.cmp(b.0)));
        let noted_all = noted.len();
        let noted: Vec<Value> = noted.into_iter().take(TOLD).map(|(name, row)| json!({"name": name, "notes": serde_json::from_str::<Value>(&row.why).unwrap_or(Value::Null)})).collect();
        let waiting = kept.count("waiting") + kept.fresh.keys().filter(|name| kept.files.get(*name).is_none_or(|row| row.state != "waiting")).count();
        told.insert("state".into(), json!(if kept.state == "paused" && sent.is_some() { "pausing" } else { kept.state.as_str() }));
        told.insert("why".into(), json!(kept.why));
        told.insert("folder".into(), json!(watch.folder));
        told.insert("kind".into(), json!(watch.text("kind")));
        told.insert("look".into(), json!(watch.text("look")));
        told.insert("how".into(), watch.work.get("how").cloned().unwrap_or(Value::Null));
        told.insert("model".into(), json!(watch.text("model")));
        told.insert("waiting".into(), json!(waiting));
        told.insert("done".into(), json!(kept.count("done")));
        told.insert("failed".into(), json!(kept.count("failed")));
        told.insert("left".into(), json!(left));
        told.insert("leftAll".into(), json!(all));
        told.insert("noted".into(), json!(noted));
        told.insert("notedAll".into(), json!(noted_all));
        told.insert("now".into(), sent.map_or(Value::Null, |(name, row)| json!({"name": name, "job": row.job, "progress": 0.0})));
        told.insert("held".into(), json!(kept.held && kept.state == "on" && waiting > 0));
        told
    }

    /// One look: how the file in the engine's hands stands, what is in the folder, and the next
    /// file when nothing is in the way.
    pub fn look(&self, now: f64, world: &dyn World) {
        self.settle(now, world);
        let Some((watch, name, mut row)) = self.choose(now, world) else { return self.know_the_old(now) };
        // The file is read and taken in without the lock: the page can ask and pause meanwhile.
        let path = Path::new(&watch.folder).join(&name);
        let read = self.read(&path, &row, now, &name);
        let data = match read {
            Read::Whole(data) => data,
            Read::Later => return,
            Read::Left(state, why) => {
                let mut kept = self.kept();
                if state == "failed" {
                    kept.fail(&name, &why, now);
                } else {
                    kept.change(&name, |row| {
                        row.state = state.into();
                        row.why = why;
                        row.at = now;
                    });
                }
                return;
            }
        };
        let (sha, core) = (sha_of(&data), core_of(&data));
        {
            let mut kept = self.kept();
            if let Some(noted) = row.why.strip_prefix("done").filter(|_| sha == row.sha || kept.made.contains(&core)) {
                // Saved again as it was, or with other words beside the picture: done already.
                kept.change(&name, |row| {
                    row.state = "done".into();
                    row.why = noted.into();
                });
                return;
            }
            if kept.was_there(&name, &core, now) {
                return;
            }
            let twin = kept.made.contains(&sha) || kept.made.contains(&core) || kept.files.iter().any(|(other, one)| *other != name && one.sha == sha && one.state == "done");
            if twin {
                kept.change(&name, |row| {
                    row.state = "left".into();
                    row.why = "same".into();
                    row.sha = sha;
                    row.at = now;
                });
                return;
            }
        }
        if row.sha != sha || row.picture.is_empty() || !world.has(&row.picture) {
            row.picture = match world.take(&watch, &name, &data) {
                Ok(id) => id,
                Err(why) => {
                    let mut kept = self.kept();
                    if world.room().is_some_and(|free| free < ROOM) {
                        kept.stand("stopped", "disk");
                    } else {
                        kept.fail(&name, &why, now);
                    }
                    return;
                }
            };
        }
        row.sha = sha;
        row.why = String::new();
        row.state = "waiting".into();
        let mut kept = self.kept();
        if kept.watch.as_ref() != Some(&watch) {
            return; // turned off meanwhile
        }
        kept.put(vec![(name.clone(), row.clone())]);
        if kept.state == "on" {
            // Written as sent before the line has it: a stop in between is found at the next start.
            kept.change(&name, |row| {
                row.state = "sent".into();
                row.job = String::new();
            });
            kept.core = core;
            let job = world.submit(&watch, &row.picture);
            kept.change(&name, |row| row.job = job);
        }
    }

    /// The file in the engine's hands: what came of it.
    fn settle(&self, now: f64, world: &dyn World) {
        let mut kept = self.kept();
        let Some((name, row)) = kept.sent() else { return };
        let stands = if row.job.is_empty() { Stands::Unknown } else { world.job(&row.job) };
        if stands == Stands::Going {
            return;
        }
        // A library that cannot be read now says nothing of what is in it: asked again at the next look.
        let Ok(made) = world.made_of(&row.picture) else { return };
        // Made, though going over its details failed or the engine stopped right after: it is there,
        // and what was said is told beside it.
        let failed = match &stands {
            Stands::Failed(why) if made.is_some() => Some(why.clone()),
            _ => None,
        };
        let noted = match &failed {
            Some(why) => otherwise(&json!({"said": why})),
            None if stands == Stands::Done => otherwise(&world.notes(&row.job)),
            None => String::new(),
        };
        // Stopped by hand, whether half-way or just after its end: the folder waits for the user.
        if stands == Stands::Cancelled && kept.state == "on" {
            kept.stand("paused", if made.is_some() { "" } else { "cancelled" });
        }
        let stands = if failed.is_some() || (matches!(stands, Stands::Dropped | Stands::Cancelled) && made.is_some()) { Stands::Done } else { stands };
        match stands {
            Stands::Going => {}
            Stands::Done | Stands::Unknown => match made {
                Some(file) => {
                    if let Ok(data) = std::fs::read(file) {
                        kept.keep_made(sha_of(&data));
                    }
                    let core = std::mem::take(&mut kept.core);
                    if !core.is_empty() {
                        kept.keep_made(core);
                    }
                    kept.in_a_row = 0;
                    kept.again.remove(&name);
                    kept.change(&name, |row| {
                        row.state = "done".into();
                        row.why = noted;
                        row.at = now;
                    });
                }
                None if stands == Stands::Done => kept.fail(&name, DELETED, now),
                None => kept.change(&name, |row| row.state = "waiting".into()),
            },
            Stands::Dropped if kept.again.insert(name.clone()) => kept.change(&name, |row| row.state = "waiting".into()),
            Stands::Dropped => kept.fail(&name, crate::jobs::STOPPED, now),
            Stands::Failed(why) => {
                if world.room().is_some_and(|free| free < ROOM) {
                    kept.change(&name, |row| row.state = "waiting".into());
                    kept.stand("stopped", "disk");
                } else {
                    kept.fail(&name, &why, now);
                }
            }
            Stands::Cancelled => kept.change(&name, |row| row.state = "waiting".into()),
        }
    }

    /// Looks at the folder when it is time, and says which file is next when one may go.
    fn choose(&self, now: f64, world: &dyn World) -> Option<(Watch, String, Row)> {
        let (folder, due, known) = {
            let mut kept = self.kept();
            let folder = kept.watch.as_ref()?.folder.clone();
            let due = now - kept.looked >= LOOK_EVERY || now < kept.looked;
            // Now and then each file is asked by itself all the same: a list can stay behind for good, as
            // of a file written under another name of it.
            let each = due && !(0.0..EACH_EVERY).contains(&(now - kept.each));
            if each {
                kept.each = now;
            }
            let known = if due && !each { kept.files.iter().map(|(name, row)| (name.clone(), row.stamp)).collect() } else { HashMap::new() };
            (folder, due, known)
        };
        // Listed without the lock: a sleeping disk or a network drive may take its time.
        let listed = due.then(|| pictures_in(Path::new(&folder), &known));
        let taken = due && world.taken(Path::new(&folder));
        let mut kept = self.kept();
        let watch = kept.watch.clone().filter(|watch| watch.folder == folder)?;
        match listed {
            Some(Ok(found)) => {
                kept.looked = now;
                kept.compare(found, now);
                if kept.state == "on" && taken {
                    kept.stand("stopped", "own");
                }
            }
            Some(Err(_)) => {
                // Gone is not empty: nothing of the ledger is touched.
                kept.looked = now;
                if kept.state == "on" {
                    kept.stand("stopped", "folder");
                }
            }
            None => {}
        }
        kept.held = false;
        if kept.state != "on" || kept.sent().is_some() {
            return None;
        }
        let unread = &kept.unread;
        // One that cannot be read yet, or is being written again, lets the others go first.
        let (name, row) = kept.next().or_else(|| {
            let name = unread.iter().min_by(|a, b| a.1.total_cmp(b.1)).map(|(name, _)| name.clone())?;
            kept.files.get(&name).filter(|row| row.state == "waiting").map(|row| (name, row.clone()))
        })?;
        if !world.free_to_work() {
            kept.held = true;
            return None;
        }
        if world.room().is_some_and(|free| free < ROOM) {
            kept.stand("stopped", "disk");
            return None;
        }
        if watch.needs_model() {
            let (models, wanted) = (world.models(), watch.text("model"));
            if models.is_empty() || (!wanted.is_empty() && !models.contains(&wanted)) {
                kept.stand("stopped", "model");
                return None;
            }
        }
        Some((watch, name, row))
    }

    /// Reads some of the pictures that were there before the watch, while no file is handed over: one
    /// touched later is told by its content from another picture under the same name.
    fn know_the_old(&self, now: f64) {
        let (folder, next) = {
            let mut kept = self.kept();
            let Some(watch) = kept.watch.as_ref().filter(|_| now - kept.learnt >= LOOK_EVERY || now < kept.learnt) else { return };
            let folder = PathBuf::from(&watch.folder);
            kept.learnt = now;
            let next: Vec<(String, Row)> = kept.files.iter().filter(|(name, row)| row.state == "old" && row.sha.is_empty() && !kept.unknown.contains(*name)).take(OLD_AT_ONCE).map(|(name, row)| (name.clone(), row.clone())).collect();
            (folder, next)
        };
        let begun = std::time::Instant::now();
        let (mut known, mut unknown) = (Vec::new(), Vec::new());
        for (name, mut row) in next {
            let path = folder.join(&name);
            let still = || stamp_of(&path).is_some_and(|stamp| stamp == row.stamp);
            // The same before and after: the content is that of the picture there was.
            match (row.stamp.0 <= importing::MAX_IMPORT as i64 && still()).then(|| std::fs::read(&path)) {
                Some(Ok(data)) if still() => {
                    row.sha = core_of(&data);
                    known.push((name, row));
                }
                _ => unknown.push(name),
            }
            if begun.elapsed().as_secs_f64() > OLD_FOR {
                break;
            }
        }
        let mut kept = self.kept();
        if kept.watch.as_ref().is_some_and(|watch| Path::new(&watch.folder) == folder) {
            known.retain(|(name, row)| kept.files.get(name).is_some_and(|now| now.state == "old" && now.stamp == row.stamp));
            if !known.is_empty() {
                kept.put(known);
            }
            kept.unknown.extend(unknown);
        }
    }

    fn read(&self, path: &Path, row: &Row, now: f64, name: &str) -> Read {
        match stamp_of(path) {
            Some(stamp) if stamp == row.stamp => {}
            // Gone or changed since the look: the next one says.
            _ => return Read::Later,
        }
        if row.stamp.0 > importing::MAX_IMPORT as i64 {
            return Read::Left("left", "large".into());
        }
        let data = match std::fs::read(path) {
            Ok(data) => data,
            Err(_) => {
                // Held by the program that writes it: it is waited for as long as it is held.
                self.kept().unread.insert(name.to_string(), now);
                return Read::Later;
            }
        };
        let (reads, ends) = (crate::pictures::open(&data).is_some(), whole(&data));
        let mut kept = self.kept();
        if !(reads && ends) {
            let since = *kept.unread.entry(name.to_string()).or_insert(now);
            if now - since < PATIENCE {
                return Read::Later;
            }
        }
        kept.unread.remove(name);
        if reads { Read::Whole(data) } else { Read::Left("failed", "unread".into()) }
    }
}

enum Read {
    Whole(Vec<u8>),
    Later,
    Left(&'static str, String),
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// A program with what the tests set in it.
    struct Fake {
        free: RefCell<bool>,
        models: RefCell<Vec<String>>,
        room: RefCell<u64>,
        jobs: RefCell<Vec<(String, Stands)>>,
        taken: RefCell<Vec<String>>,
        made: RefCell<HashMap<String, PathBuf>>,
        notes: RefCell<Value>,
        /// The library cannot be read, a picture of it was deleted, files are saved into a folder.
        shut: RefCell<bool>,
        deleted: RefCell<Vec<String>>,
        saved_into: RefCell<Option<PathBuf>>,
        folder: PathBuf,
    }

    impl World for Fake {
        fn free_to_work(&self) -> bool {
            *self.free.borrow()
        }
        fn models(&self) -> Vec<String> {
            self.models.borrow().clone()
        }
        fn room(&self) -> Option<u64> {
            Some(*self.room.borrow())
        }
        fn take(&self, _: &Watch, name: &str, _: &[u8]) -> Result<String, String> {
            let mut taken = self.taken.borrow_mut();
            taken.push(name.to_string());
            Ok(format!("picture-{}", taken.len()))
        }
        fn submit(&self, _: &Watch, picture: &str) -> String {
            self.jobs.borrow_mut().push((picture.to_string(), Stands::Going));
            format!("{}", self.jobs.borrow().len() - 1)
        }
        fn job(&self, id: &str) -> Stands {
            id.parse::<usize>().ok().and_then(|at| self.jobs.borrow().get(at).map(|job| job.1.clone())).unwrap_or(Stands::Unknown)
        }
        fn notes(&self, _: &str) -> Value {
            self.notes.borrow().clone()
        }
        fn made_of(&self, picture: &str) -> Result<Option<PathBuf>, String> {
            if *self.shut.borrow() { Err("shut".into()) } else { Ok(self.made.borrow().get(picture).cloned()) }
        }
        fn has(&self, picture: &str) -> bool {
            !self.deleted.borrow().iter().any(|one| one == picture)
        }
        fn taken(&self, folder: &Path) -> bool {
            self.saved_into.borrow().as_deref() == Some(folder)
        }
    }

    impl Fake {
        fn new(folder: &Path) -> Fake {
            Fake {
                free: RefCell::new(true),
                models: RefCell::new(vec!["one".into()]),
                room: RefCell::new(u64::MAX),
                jobs: RefCell::default(),
                taken: RefCell::default(),
                made: RefCell::default(),
                notes: RefCell::new(json!({})),
                shut: RefCell::default(),
                deleted: RefCell::default(),
                saved_into: RefCell::default(),
                folder: folder.to_path_buf(),
            }
        }

        /// The last job ends well: its picture has a version, whose file is `bytes`.
        fn finish(&self, bytes: &[u8]) {
            let mut jobs = self.jobs.borrow_mut();
            let job = jobs.last_mut().expect("a job");
            job.1 = Stands::Done;
            let file = self.folder.join(format!("{}.made", job.0));
            std::fs::write(&file, bytes).unwrap();
            self.made.borrow_mut().insert(job.0.clone(), file);
        }

        fn ends(&self, how: Stands) {
            self.jobs.borrow_mut().last_mut().expect("a job").1 = how;
        }
    }

    struct Place {
        root: PathBuf,
        data: PathBuf,
        folder: PathBuf,
        now: RefCell<f64>,
    }

    impl Drop for Place {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    impl Place {
        fn new(name: &str) -> Place {
            let root = std::env::temp_dir().join(format!("nyxd-watching-{name}-{}", crate::new_id()));
            let (data, folder) = (root.join("data"), root.join("in"));
            std::fs::create_dir_all(&data).unwrap();
            std::fs::create_dir_all(&folder).unwrap();
            Place { root, data, folder, now: RefCell::new(1000.0) }
        }

        /// A picture of its own colour.
        fn put(&self, name: &str, colour: u8) {
            std::fs::write(self.folder.join(name), png(colour)).unwrap();
        }

        /// So many looks, two seconds apart.
        fn looks(&self, watching: &Watching, world: &Fake, count: usize) {
            for _ in 0..count {
                *self.now.borrow_mut() += LOOK_EVERY;
                watching.look(*self.now.borrow(), world);
            }
        }

        fn begun(&self, old: bool) -> (Watching, Fake) {
            let watching = Watching::new(&self.data);
            watching.begin(&self.folder, finish_work(), old, *self.now.borrow()).unwrap();
            (watching, Fake::new(&self.root))
        }
    }

    #[test]
    #[ignore]
    fn measure_a_large_folder() {
        let folder = PathBuf::from(std::env::var("NYXD_LARGE_FOLDER").unwrap());
        for _ in 0..3 {
            let begun = std::time::Instant::now();
            let found = pictures_in(&folder, &HashMap::new()).unwrap();
            let each = begun.elapsed();
            let known = found.iter().cloned().collect();
            let begun = std::time::Instant::now();
            assert_eq!(pictures_in(&folder, &known).unwrap(), found);
            println!("{} files: each asked {each:?}, by the list {:?}", found.len(), begun.elapsed());
        }
    }

    fn png(colour: u8) -> Vec<u8> {
        let mut bytes = Vec::new();
        image::RgbImage::from_pixel(8, 8, image::Rgb([colour, 20, 30])).write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Png).unwrap();
        bytes
    }

    fn finish_work() -> Map<String, Value> {
        json!({"kind": "finish", "how": {"enlarge_only": false}, "model": "one", "prompt": ""}).as_object().unwrap().clone()
    }

    fn counts(watching: &Watching) -> (u64, u64, u64) {
        let told = watching.told();
        let number = |key: &str| told[key].as_u64().unwrap();
        (number("waiting"), number("done"), number("failed"))
    }

    fn stands(watching: &Watching) -> (String, String) {
        let told = watching.told();
        (told["state"].as_str().unwrap().into(), told["why"].as_str().unwrap().into())
    }

    fn is(state: &str, why: &str) -> (String, String) {
        (state.into(), why.into())
    }

    /// [SPEED-009] A folder that stands still: its files are not asked one by one at every look, only now and
    /// then. A new one and a changed one are still taken, once they stand still.
    #[cfg(windows)]
    #[test]
    fn a_folder_that_stands_still_costs_its_list_and_no_more() {
        let place = Place::new("still");
        for n in 0..40 {
            place.put(&format!("old{n}.png"), n);
        }
        let (watching, world) = place.begun(false);
        place.looks(&watching, &world, 1);
        let asked = || ASKED.with(|times| times.replace(0));
        asked();
        place.looks(&watching, &world, 10);
        assert_eq!(asked(), 0, "ten looks at a folder where nothing happens");
        place.looks(&watching, &world, 30);
        assert_eq!(asked(), 40, "each once a minute all the same");
        std::fs::write(place.folder.join("new.png"), png(99)).unwrap();
        std::fs::write(place.folder.join("old3.png"), png(98)).unwrap();
        place.looks(&watching, &world, 4);
        assert!((1..30).contains(&asked()), "only those that are not as they were");
        world.finish(b"made of it");
        place.looks(&watching, &world, 3);
        let mut taken = world.taken.borrow().clone();
        taken.sort();
        assert_eq!(taken, ["new.png", "old3.png"]);
    }

    #[test]
    fn only_new_ones_go_one_after_another_and_the_original_is_not_touched() {
        let place = Place::new("new");
        place.put("old.png", 1);
        let (watching, world) = place.begun(false);
        place.put("b.png", 2);
        place.put("A.PNG", 3);
        std::fs::write(place.folder.join("c.png.part"), png(4)).unwrap();
        std::fs::write(place.folder.join(".d.png"), png(5)).unwrap();
        std::fs::create_dir(place.folder.join("inside")).unwrap();
        std::fs::write(place.folder.join("inside").join("e.png"), png(6)).unwrap();
        place.looks(&watching, &world, 1);
        assert_eq!((counts(&watching), world.taken.borrow().len()), ((2, 0, 0), 0), "seen once: waited for");
        place.looks(&watching, &world, 4);
        assert_eq!(*world.taken.borrow(), ["A.PNG"], "the next waits until the first has ended");
        assert_eq!(watching.told()["now"]["name"], json!("A.PNG"));
        world.finish(b"made of A");
        place.looks(&watching, &world, 1);
        world.finish(b"made of b");
        place.looks(&watching, &world, 3);
        assert_eq!(*world.taken.borrow(), ["A.PNG", "b.png"]);
        assert_eq!(counts(&watching), (0, 2, 0));
        assert_eq!(std::fs::read(place.folder.join("b.png")).unwrap(), png(2));
    }

    #[test]
    fn the_pictures_there_already_go_when_they_are_asked_for() {
        let place = Place::new("old");
        for colour in 0..5 {
            place.put(&format!("{colour}.png"), colour);
        }
        assert_eq!(Watching::count(&place.folder), Ok(5));
        let (watching, world) = place.begun(true);
        place.looks(&watching, &world, 2);
        assert_eq!((counts(&watching).0, world.jobs.borrow().len()), (4, 1));
    }

    #[test]
    fn a_file_still_being_written_is_waited_for_and_then_said_unreadable() {
        let place = Place::new("writing");
        let (watching, world) = place.begun(false);
        let whole = png(7);
        std::fs::write(place.folder.join("slow.png"), &whole[..whole.len() / 2]).unwrap();
        place.looks(&watching, &world, 5);
        assert_eq!(counts(&watching), (1, 0, 0), "half a picture is no failure yet");
        // Another one that is whole goes first meanwhile.
        place.put("ready.png", 8);
        place.looks(&watching, &world, 3);
        assert_eq!(*world.taken.borrow(), ["ready.png"]);
        world.finish(b"1");
        std::fs::write(place.folder.join("slow.png"), &whole).unwrap();
        place.looks(&watching, &world, 3);
        assert_eq!(*world.taken.borrow(), ["ready.png", "slow.png"]);
        world.finish(b"2");
        std::fs::write(place.folder.join("broken.png"), b"no picture at all").unwrap();
        place.looks(&watching, &world, 25);
        assert_eq!(counts(&watching), (0, 2, 1));
        assert_eq!(watching.told()["left"], json!([{"name": "broken.png", "why": "unread", "failed": true}]));
        assert_eq!(stands(&watching), is("on", ""));
    }

    #[test]
    fn a_jpeg_cut_short_is_not_taken_for_a_whole_one() {
        let mut data = Vec::new();
        image::RgbImage::from_fn(64, 64, |x, y| image::Rgb([x as u8 * 3, y as u8 * 3, 90])).write_to(&mut std::io::Cursor::new(&mut data), image::ImageFormat::Jpeg).unwrap();
        assert!(whole(&data) && !whole(&data[..data.len() - 40]));
    }

    #[test]
    fn the_same_picture_is_not_done_twice() {
        let place = Place::new("same");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.looks(&watching, &world, 2);
        world.finish(b"unused");
        std::fs::write(world.made.borrow().get("picture-1").unwrap(), png(50)).unwrap();
        place.looks(&watching, &world, 1);
        assert_eq!(counts(&watching), (0, 1, 0));
        place.put("copy.png", 1);
        place.put("export.png", 50); // the result, put back into the folder
        place.looks(&watching, &world, 5);
        assert_eq!(world.taken.borrow().len(), 1);
        let left = watching.told()["left"].as_array().unwrap().clone();
        assert!(left.len() == 2 && left.iter().all(|one| one["why"] == json!("same") && one["failed"] == json!(false)));
        // Saved again as it was: still done. Saved again as another picture: a new one.
        std::thread::sleep(std::time::Duration::from_millis(20));
        place.put("a.png", 1);
        place.looks(&watching, &world, 4);
        assert_eq!((counts(&watching), world.taken.borrow().len()), ((0, 1, 0), 1));
        place.put("a.png", 9);
        std::fs::OpenOptions::new().append(true).open(place.folder.join("a.png")).unwrap().set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(5)).unwrap();
        place.looks(&watching, &world, 4);
        assert_eq!(*world.taken.borrow(), ["a.png", "a.png"]);
    }

    /// [GEN-081]
    #[test]
    fn what_was_done_otherwise_than_asked_is_said_and_kept() {
        let place = Place::new("noted");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.put("b.png", 2);
        place.looks(&watching, &world, 2);
        *world.notes.borrow_mut() = json!({"gone": "gone_xl", "plain": 1, "why": ["It has regions."], "skipped": 0});
        world.finish(b"a");
        place.looks(&watching, &world, 1);
        *world.notes.borrow_mut() = json!({});
        world.finish(b"b");
        place.looks(&watching, &world, 1);
        let said = json!([{"name": "a.png", "notes": {"gone": "gone_xl", "why": ["It has regions."]}}]);
        assert_eq!((counts(&watching), watching.told()["noted"].clone(), watching.told()["notedAll"].clone()), ((0, 2, 0), said.clone(), json!(1)));
        drop(watching);
        assert_eq!(Watching::new(&place.data).told()["noted"], said);
    }

    #[test]
    fn three_failures_in_a_row_stop_it_and_going_on_leaves_them_out() {
        let place = Place::new("three");
        let (watching, world) = place.begun(false);
        for at in 0..6 {
            place.put(&format!("{at}.png"), at);
        }
        place.looks(&watching, &world, 2);
        for how in ["x", "", "x", "x", "x"] {
            if how.is_empty() { world.finish(b"good") } else { world.ends(Stands::Failed("Out of memory.".into())) }
            assert_eq!(stands(&watching).0, "on");
            place.looks(&watching, &world, 1);
        }
        assert_eq!((stands(&watching), counts(&watching)), (is("stopped", "errors"), (1, 1, 4)));
        assert_eq!(watching.told()["left"][0]["why"], json!("Out of memory."));
        place.looks(&watching, &world, 5);
        assert_eq!(world.jobs.borrow().len(), 5, "nothing goes while it is stopped");
        watching.resume(&|_| false);
        place.looks(&watching, &world, 1);
        assert_eq!((stands(&watching), world.jobs.borrow().len()), (is("on", ""), 6));
        world.finish(b"last");
        watching.retry(*place.now.borrow());
        place.looks(&watching, &world, 1);
        assert_eq!(world.taken.borrow().len(), 6, "one tried again is in the library already");
        assert_eq!(counts(&watching).2, 0);
    }

    #[test]
    fn what_is_missing_stops_it_at_once_and_says_what() {
        let place = Place::new("missing");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.looks(&watching, &world, 1);
        *world.models.borrow_mut() = vec!["another".into()];
        place.looks(&watching, &world, 2);
        assert_eq!(stands(&watching), is("stopped", "model"));
        *world.models.borrow_mut() = vec!["one".into()];
        *world.room.borrow_mut() = 1024;
        watching.resume(&|_| false);
        place.looks(&watching, &world, 1);
        assert_eq!((stands(&watching), world.jobs.borrow().len()), (is("stopped", "disk"), 0));
        *world.room.borrow_mut() = u64::MAX;
        let away = place.root.join("away");
        std::fs::rename(&place.folder, &away).unwrap();
        watching.resume(&|_| false);
        assert_eq!(stands(&watching), is("stopped", "folder"));
        assert_eq!(counts(&watching).0, 1, "gone is not emptied");
        std::fs::rename(&away, &place.folder).unwrap();
        watching.resume(&|_| false);
        place.looks(&watching, &world, 1);
        assert_eq!((stands(&watching), world.jobs.borrow().len()), (is("on", ""), 1));
        std::fs::rename(&place.folder, &away).unwrap();
        world.finish(b"ended all the same");
        place.looks(&watching, &world, 1);
        assert_eq!((stands(&watching), counts(&watching)), (is("stopped", "folder"), (0, 1, 0)));
    }

    #[test]
    fn the_users_own_work_goes_first_and_a_pause_ends_the_file() {
        let place = Place::new("pause");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.put("b.png", 2);
        *world.free.borrow_mut() = false;
        place.looks(&watching, &world, 4);
        assert_eq!((world.jobs.borrow().len(), watching.told()["held"].clone()), (0, json!(true)));
        *world.free.borrow_mut() = true;
        place.looks(&watching, &world, 1);
        watching.pause(&|_| false);
        assert_eq!(stands(&watching).0, "pausing");
        world.finish(b"a");
        place.looks(&watching, &world, 3);
        assert_eq!((stands(&watching), counts(&watching), world.jobs.borrow().len()), (is("paused", ""), (1, 1, 0), 1));
        // A job the engine has not begun is taken back, and its picture is not taken in twice.
        watching.resume(&|_| false);
        place.looks(&watching, &world, 1);
        watching.pause(&|_| true);
        assert_eq!((stands(&watching), counts(&watching)), (is("paused", ""), (1, 1, 0)));
        watching.resume(&|_| false);
        place.looks(&watching, &world, 1);
        assert_eq!((world.taken.borrow().len(), world.jobs.borrow().len()), (2, 3));
        world.ends(Stands::Cancelled);
        place.looks(&watching, &world, 1);
        assert_eq!((stands(&watching), counts(&watching).0), (is("paused", "cancelled"), 1));
    }

    #[test]
    fn a_picture_can_be_stopped_and_one_finished_by_then_is_not_made_again() {
        // [GEN-084]
        let place = Place::new("stop");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.looks(&watching, &world, 4);
        let job = watching.told()["now"]["job"].clone();
        assert_eq!(job, json!(watching.job()));
        assert_ne!(job, json!(""));
        // The press came when the picture was made already.
        world.finish(b"a");
        world.ends(Stands::Cancelled);
        place.looks(&watching, &world, 1);
        assert_eq!((stands(&watching), counts(&watching)), (is("paused", ""), (0, 1, 0)));
    }

    #[test]
    fn after_a_start_it_is_paused_and_nothing_is_lost_or_done_twice() {
        let place = Place::new("again");
        place.put("old.png", 9);
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.put("b.png", 2);
        place.put("c.png", 3);
        place.looks(&watching, &world, 2);
        world.finish(b"a");
        place.looks(&watching, &world, 1); // b is in the engine's hands
        drop(watching);
        let watching = Watching::new(&place.data);
        assert_eq!(stands(&watching).1, "restart");
        world.jobs.borrow_mut().clear(); // the line is empty after a start
        place.looks(&watching, &world, 3);
        assert_eq!((stands(&watching), counts(&watching), world.jobs.borrow().len()), (is("paused", "restart"), (2, 1, 0), 0));
        watching.resume(&|_| false);
        place.looks(&watching, &world, 1);
        assert_eq!((world.taken.borrow().len(), world.jobs.borrow().len()), (2, 1), "b's copy in the library is used again");
        // This time its result was kept before the program stopped.
        world.finish(b"b");
        world.jobs.borrow_mut().clear();
        drop(watching);
        let watching = Watching::new(&place.data);
        place.looks(&watching, &world, 1);
        assert_eq!(counts(&watching), (1, 2, 0));
        watching.end(&|_| false);
        assert_eq!(watching.told()["state"], json!("off"));
        drop(watching);
        assert!(!Watching::new(&place.data).there());
    }

    #[test]
    fn an_engine_that_stops_with_a_file_gets_it_once_more() {
        let place = Place::new("dropped");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.looks(&watching, &world, 2);
        world.ends(Stands::Dropped);
        place.looks(&watching, &world, 1);
        assert_eq!((counts(&watching).2, world.jobs.borrow().len()), (0, 2));
        world.ends(Stands::Dropped);
        place.looks(&watching, &world, 1);
        assert_eq!((counts(&watching), world.jobs.borrow().len()), ((0, 0, 1), 2));
    }

    #[test]
    fn a_thousand_at_once_are_handed_out_one_by_one() {
        let place = Place::new("many");
        let (watching, world) = place.begun(false);
        for at in 0..1000_u32 {
            let one = image::RgbImage::from_pixel(8, 8, image::Rgb([(at / 256) as u8, (at % 256) as u8, 30]));
            one.save(place.folder.join(format!("{at:04}.png"))).unwrap();
        }
        place.looks(&watching, &world, 2);
        assert_eq!((counts(&watching).0, world.jobs.borrow().len()), (999, 1));
        for _ in 0..20 {
            world.finish(b"x");
            place.looks(&watching, &world, 1);
        }
        assert_eq!((counts(&watching), world.jobs.borrow().len()), ((979, 20, 0), 21));
        assert_eq!(world.taken.borrow().last().unwrap(), "0020.png");
    }

    #[test]
    fn a_file_too_large_is_left_out_by_name() {
        let place = Place::new("large");
        let (watching, world) = place.begun(false);
        std::fs::File::create(place.folder.join("huge.png")).unwrap().set_len(importing::MAX_IMPORT as u64 + 1).unwrap();
        place.looks(&watching, &world, 3);
        assert_eq!(watching.told()["left"], json!([{"name": "huge.png", "why": "large", "failed": false}]));
        assert_eq!(counts(&watching), (0, 0, 0));
    }

    #[test]
    fn the_programs_own_folders_are_refused_with_what_is_in_and_around_them() {
        let place = Place::new("own");
        let inside = place.data.join("images");
        std::fs::create_dir_all(&inside).unwrap();
        let own = [place.data.clone(), place.root.join("not there")];
        for folder in [&place.data, &inside, &place.root] {
            assert!(refused(folder, &own).is_some_and(|why| why.starts_with("NyxDiffusion keeps")), "{}", folder.display());
        }
        // By another writing of the same path.
        assert!(refused(&place.folder.join("..").join("data"), &own).is_some_and(|why| why.starts_with("NyxDiffusion keeps")));
        assert_eq!(refused(&place.folder, &own), None);
        assert_eq!(refused(&place.root.join("not there"), &own), Some("There is no such folder."));
        assert_eq!(refused(Path::new(""), &own), Some("There is no such folder."));
        let beside = place.root.join("data-two"); // begins alike, is another folder
        std::fs::create_dir_all(&beside).unwrap();
        assert_eq!(refused(&beside, &own), None);
        std::fs::write(place.data.join("save-folders.json"), json!({"pictures": place.folder.to_string_lossy()}).to_string()).unwrap();
        assert!(refused(&place.folder, &save_folders(&place.data, None)).is_some());
        // [STORAGE-020] The usual one, unless another is chosen for all that saves pictures.
        assert_eq!(save_folders(&place.data, Some(beside.clone())), [place.folder.clone(), beside.clone()]);
        let both = json!({"pictures": place.folder.to_string_lossy(), "exports": place.folder.to_string_lossy()});
        std::fs::write(place.data.join("save-folders.json"), both.to_string()).unwrap();
        assert!(!save_folders(&place.data, Some(beside.clone())).contains(&beside));
        std::fs::remove_file(place.data.join("save-folders.json")).unwrap();
        assert_eq!(save_folders(&place.data, Some(beside.clone())), [beside]);
    }

    /// A PNG with a word written beside its picture.
    fn tagged(colour: u8, word: &str) -> Vec<u8> {
        let mut bytes = png(colour);
        let end = bytes.split_off(bytes.len() - 12);
        bytes.extend((word.len() as u32).to_be_bytes());
        bytes.extend(b"tEXt");
        bytes.extend(word.as_bytes());
        bytes.extend([0; 4]);
        bytes.extend(end);
        bytes
    }

    /// [STORAGE-021]
    #[test]
    fn only_new_ones_leaves_those_renamed_touched_or_copied() {
        let place = Place::new("renamed");
        for (at, name) in ["a.png", "b.png", "c.png", "d.png", "output.png"].into_iter().enumerate() {
            place.put(name, at as u8 + 1);
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let (watching, world) = place.begun(false);
        let at = |name: &str| place.folder.join(name);
        // At once: a rename keeps the size and the time.
        std::fs::rename(at("a.png"), at("renamed.png")).unwrap();
        place.looks(&watching, &world, 5);
        assert_eq!((world.taken.borrow().len(), counts(&watching)), (0, (0, 0, 0)));
        // A tag written into one, one renamed as well, a copy with a time of its own.
        std::fs::write(at("b.png"), tagged(2, "Comment\0seen")).unwrap();
        std::fs::remove_file(at("c.png")).unwrap();
        std::fs::write(at("2026-001.png"), tagged(3, "Comment\0sorted")).unwrap();
        std::fs::write(at("copy.png"), tagged(4, "Comment\0copied")).unwrap();
        place.looks(&watching, &world, 8);
        assert_eq!((world.taken.borrow().len(), counts(&watching)), (0, (0, 0, 0)));
        assert_eq!(watching.told()["left"], json!([{"name": "copy.png", "why": "old", "failed": false}]));
        // Another picture under an old name is new, and so it is after a start.
        drop(watching);
        let watching = Watching::new(&place.data);
        watching.resume(&|_| false);
        std::fs::write(at("renamed.png"), tagged(1, "Comment\0later")).unwrap();
        std::fs::write(at("output.png"), png(77)).unwrap();
        place.looks(&watching, &world, 5);
        assert_eq!(*world.taken.borrow(), ["output.png"]);
        // Done, then a tag written into it: done still.
        world.finish(b"made");
        place.looks(&watching, &world, 1);
        std::fs::write(at("output.png"), tagged(77, "Comment\0good")).unwrap();
        place.looks(&watching, &world, 5);
        assert_eq!((world.taken.borrow().len(), counts(&watching)), (1, (0, 1, 0)));
    }

    #[test]
    fn the_picture_of_a_file_is_told_from_the_words_beside_it() {
        assert_eq!(core_of(&png(5)), core_of(&tagged(5, "a word")));
        assert_ne!(core_of(&png(5)), core_of(&png(6)));
        let as_kind = |colour: u8, kind| {
            let mut data = Vec::new();
            image::RgbImage::from_pixel(16, 16, image::Rgb([colour, 90, 10])).write_to(&mut std::io::Cursor::new(&mut data), kind).unwrap();
            data
        };
        let jpeg = as_kind(200, image::ImageFormat::Jpeg);
        let mut with_exif = jpeg[..2].to_vec();
        with_exif.extend([0xFF, 0xE1, 0, 6, b'E', b'x', b'i', b'f']);
        with_exif.extend(&jpeg[2..]);
        assert_eq!(core_of(&jpeg), core_of(&with_exif));
        assert_ne!(core_of(&jpeg), core_of(&as_kind(20, image::ImageFormat::Jpeg)));
        let webp = as_kind(200, image::ImageFormat::WebP);
        let mut with_words = webp.clone();
        with_words.extend(b"XMP \x03\0\0\0abc\0");
        assert_eq!(core_of(&webp), core_of(&with_words));
        assert_ne!(core_of(&webp), core_of(&as_kind(20, image::ImageFormat::WebP)));
        // Broken off anywhere it is read without a fall.
        for data in [&with_exif, &with_words, &tagged(5, "a word")] {
            for end in 0..data.len() {
                core_of(&data[..end]);
            }
        }
    }

    /// [STORAGE-022]
    #[test]
    fn a_copy_deleted_from_the_library_is_taken_in_again() {
        let place = Place::new("deleted");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.looks(&watching, &world, 2);
        world.deleted.borrow_mut().push("picture-1".into());
        world.ends(Stands::Done); // nothing was made: the engine found no picture
        place.looks(&watching, &world, 1);
        assert_eq!(watching.told()["left"][0]["why"], json!("deleted"));
        watching.retry(*place.now.borrow());
        place.looks(&watching, &world, 1);
        assert_eq!((world.taken.borrow().len(), world.jobs.borrow()[1].0.clone()), (2, "picture-2".into()));
        world.finish(b"made");
        place.looks(&watching, &world, 1);
        assert_eq!(counts(&watching), (0, 1, 0));
    }

    /// [STORAGE-045] One deleted while its file waits is not made again, whatever is resumed; brought
    /// back, its file waits as before.
    #[test]
    fn a_copy_deleted_while_it_waits_is_let_be() {
        let place = Place::new("let-be");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.looks(&watching, &world, 2);
        world.ends(Stands::Cancelled);
        place.looks(&watching, &world, 1);
        assert_eq!(counts(&watching), (1, 0, 0));
        world.deleted.borrow_mut().push("picture-1".into());
        watching.let_be(&["picture-1".into(), "another".into()]);
        watching.resume(&|_| false);
        place.looks(&watching, &world, 3);
        assert_eq!((world.taken.borrow().len(), world.jobs.borrow().len()), (1, 1));
        assert_eq!(watching.told()["left"][0]["why"], json!("deleted"));
        world.deleted.borrow_mut().clear();
        watching.take_up(&["picture-1".into()]);
        place.looks(&watching, &world, 1);
        assert_eq!((world.taken.borrow().len(), world.jobs.borrow().len()), (1, 2), "its copy is used again");
    }

    /// [STORAGE-023]
    #[test]
    fn a_folder_files_are_saved_into_by_now_stops_it_with_that_reason() {
        let place = Place::new("saved");
        let (watching, world) = place.begun(false);
        place.looks(&watching, &world, 1);
        *world.saved_into.borrow_mut() = Some(place.folder.clone());
        place.put("exported.png", 1);
        place.looks(&watching, &world, 3);
        assert_eq!((stands(&watching), world.taken.borrow().len()), (is("stopped", "own"), 0));
        watching.resume(&|folder| world.taken(folder));
        assert_eq!(stands(&watching), is("stopped", "own"));
        *world.saved_into.borrow_mut() = None;
        watching.resume(&|folder| world.taken(folder));
        place.looks(&watching, &world, 2);
        assert_eq!((stands(&watching), world.taken.borrow().len()), (is("on", ""), 1));
    }

    /// [STORAGE-024]
    #[test]
    fn a_picture_made_before_its_job_failed_is_done() {
        let place = Place::new("half");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.looks(&watching, &world, 2);
        world.finish(b"made");
        world.ends(Stands::Failed("The details failed.".into()));
        place.looks(&watching, &world, 1);
        assert_eq!(counts(&watching), (0, 1, 0));
        assert_eq!(watching.told()["noted"], json!([{"name": "a.png", "notes": {"said": "The details failed."}}]));
    }

    /// [STORAGE-025]
    #[test]
    fn a_file_written_again_and_again_lets_the_others_go() {
        let place = Place::new("busy");
        let (watching, world) = place.begun(false);
        place.put("busy.png", 1);
        place.looks(&watching, &world, 1);
        *world.free.borrow_mut() = false;
        place.put("ready.png", 200);
        place.looks(&watching, &world, 2); // both wait, the busy one first
        *world.free.borrow_mut() = true;
        for at in 0..4 {
            std::thread::sleep(std::time::Duration::from_millis(20));
            place.put("busy.png", 10 + at);
            place.looks(&watching, &world, 1);
        }
        assert_eq!(*world.taken.borrow(), ["ready.png"]);
        world.finish(b"made");
        place.looks(&watching, &world, 3);
        assert_eq!(*world.taken.borrow(), ["ready.png", "busy.png"]);
    }

    /// [STORAGE-026]
    #[test]
    fn a_library_that_cannot_be_read_makes_nothing_twice() {
        let place = Place::new("shut");
        let (watching, world) = place.begun(false);
        place.put("a.png", 1);
        place.looks(&watching, &world, 2);
        world.finish(b"made");
        world.jobs.borrow_mut().clear();
        *world.shut.borrow_mut() = true;
        drop(watching);
        let watching = Watching::new(&place.data);
        watching.resume(&|_| false);
        place.looks(&watching, &world, 3);
        assert_eq!(world.jobs.borrow().len(), 0);
        *world.shut.borrow_mut() = false;
        place.looks(&watching, &world, 1);
        assert_eq!((counts(&watching), world.jobs.borrow().len()), ((0, 1, 0), 0));
    }

    /// [STORAGE-027]
    #[test]
    fn a_list_of_old_ones_that_is_not_written_switches_nothing_on() {
        let place = Place::new("full");
        place.put("old.png", 1);
        let watching = Watching::new(&place.data);
        Kept::open(&place.data).unwrap().execute_batch("CREATE TRIGGER full BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT, 'disk full'); END").unwrap();
        assert!(watching.begin(&place.folder, finish_work(), false, 1.0).is_err());
        assert!(!watching.there() && !Watching::new(&place.data).there());
        Kept::open(&place.data).unwrap().execute_batch("DROP TRIGGER full").unwrap();
        watching.begin(&place.folder, finish_work(), false, 1.0).unwrap();
    }

    #[test]
    fn a_ledger_that_cannot_be_read_is_put_aside_not_deleted() {
        let place = Place::new("broken");
        std::fs::write(place.data.join(FILE), b"this is no database, and it is long enough to look at").unwrap();
        let watching = Watching::new(&place.data);
        assert!(!watching.there() && place.data.join(format!("{FILE}.unreadable")).is_file());
        watching.begin(&place.folder, finish_work(), false, 1.0).unwrap();
        assert!(watching.begin(&place.folder, finish_work(), false, 1.0).is_err(), "one folder at a time");
    }
}
