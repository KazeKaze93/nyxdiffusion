//! The library moved to another folder or disk. The shell does it at a start, before the server and
//! the engine open the library, so nothing writes to it meanwhile.
//!
//! In the root, beside settings.toml:
//! - library-move.json: the wish, from the press of the button until the switch (`Wish`);
//! - library-place.json: where the library is (`Place`); none: `Library` of the root. Writing it is
//!   the switch, one rename: before it the old library is in use, after it the new one;
//! - library-moved.json: what was copied, by which the old copy is removed, and only that.
//!
//! In a library: library-id.json, by which it is known again. In a copy not finished:
//! library-copy.json. In the old one after the switch: library-moved-to.json, so that a lost
//! library-place.json does not bring an old or an empty library back unsaid.
//!
//! Whatever stops a move before the switch, nothing of the old library was changed. An error cleans
//! nothing up: the next try goes on from what is there, `stay` takes the half-made copy away.

use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{py, recycle, storage};

const WISH: &str = "library-move.json";
const PLACE: &str = "library-place.json";
const LIST: &str = "library-moved.json";
/// The library used before another was begun or opened (`Place`): it is offered again when it is there.
const BEFORE: &str = "library-place.before.json";
/// The half-made copy of a move that could not be cleared away, for the page to name (`Mark`).
const UNFINISHED: &str = "library-unfinished.json";
const LOCK: &str = "library-move.lock";
const ID: &str = "library-id.json";
const COPY: &str = "library-copy.json";
const MOVED_TO: &str = "library-moved-to.json";
const MARKS: [&str; 3] = [ID, COPY, MOVED_TO];
/// A file on its way; it gets its name when it is whole.
const HALF: &str = ".nyxmove";
/// The folder made in a chosen one that is not empty.
pub const FOLDER: &str = "NyxDiffusion Library";
/// Windows' longest path without a switch in its registry, the closing zero taken off. The engine
/// and its libraries open the files too, and not all of them know longer ones.
const LONGEST: usize = 259;
/// Room for the names the library will still give its own files.
const NAMES: usize = 130;
/// Left free on the disk moved to.
const SPARE: u64 = 256 << 20;
const AT_ONCE: usize = 4;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Wish {
    pub from: PathBuf,
    pub to: PathBuf,
    id: String,
    /// The copying has begun: a start that finds this was broken off, and asks.
    pub started: bool,
    /// The folder was made for this, and goes when the move is given up.
    made: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Place {
    pub folder: PathBuf,
    id: String,
    /// The library as it was before the move, until it is removed.
    #[serde(default)]
    pub old: Option<PathBuf>,
    /// Whether the page has said that the library is here now.
    #[serde(default)]
    pub told: bool,
}

#[derive(Serialize, Deserialize)]
struct Mark {
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to: Option<PathBuf>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Entry {
    name: PathBuf,
    size: u64,
    /// Nanoseconds since 1970.
    time: i64,
    #[serde(default)]
    sha: String,
}

/// What was copied: the old copy is removed by it.
#[derive(Serialize, Deserialize, Default)]
struct Copied {
    files: Vec<Entry>,
    folders: Vec<PathBuf>,
}

/// Where the library is at a start.
#[derive(Debug, PartialEq)]
pub enum Found {
    Here(PathBuf),
    /// It was moved, and is not where it was moved to; None: where that was cannot be read.
    Gone(Option<PathBuf>),
}

fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    match std::fs::read(path) {
        Ok(raw) => serde_json::from_slice(&raw).map(Some).map_err(|error| error.to_string()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn write<T: Serialize>(path: &Path, what: &T) -> std::io::Result<()> {
    py::write_whole(path, &serde_json::to_string(what).map_err(std::io::Error::other)?)
}

fn usual(root: &Path) -> PathBuf {
    root.join("Library")
}

fn has_library(folder: &Path) -> bool {
    ["library.db", "index.json"].iter().any(|name| folder.join(name).is_file())
}

fn is_the(folder: &Path, id: &str) -> bool {
    match read::<Mark>(&folder.join(ID)) {
        Ok(Some(mark)) => mark.id == id,
        Ok(None) => has_library(folder),
        Err(_) => false,
    }
}

pub fn place_of(root: &Path) -> Option<Place> {
    read(&root.join(PLACE)).ok().flatten()
}

/// Where the library is. Nothing is made here.
pub fn find(root: &Path) -> Found {
    match read::<Place>(&root.join(PLACE)) {
        Ok(Some(place)) if is_the(&place.folder, &place.id) => Found::Here(place.folder),
        Ok(Some(place)) => Found::Gone(Some(place.folder)),
        Err(_) => Found::Gone(None),
        Ok(None) => match read::<Mark>(&usual(root).join(MOVED_TO)) {
            Ok(None) => Found::Here(usual(root)),
            Ok(Some(mark)) => Found::Gone(mark.to),
            Err(_) => Found::Gone(None),
        },
    }
}

/// The move to be made at this start. One that was switched already is only finished. A wish that
/// cannot be read is dropped, as the old library is in use; so is one of a library that is not the one
/// in use any more: another was chosen or begun since.
pub fn wish(root: &Path) -> Option<Wish> {
    let wish = match read::<Wish>(&root.join(WISH)) {
        Ok(found) => found?,
        Err(_) => {
            let _ = std::fs::remove_file(root.join(WISH));
            return None;
        }
    };
    if place_of(root).is_some_and(|place| same(&place.folder, &wish.to)) {
        finish(root, &wish);
        return None;
    }
    if matches!(find(root), Found::Here(now) if !same(&now, &wish.from)) {
        let _ = give_up(root, &wish);
        return None;
    }
    Some(wish)
}

/// The wish dropped with nothing cleared away: what was copied may be all that is left of a library
/// whose disk is gone. The page names the folder.
fn give_up(root: &Path, wish: &Wish) -> std::io::Result<()> {
    if is_copy_of(&wish.to, &wish.id) {
        write(&root.join(UNFINISHED), &Mark { id: wish.id.clone(), to: Some(wish.to.clone()) })?;
    }
    std::fs::remove_file(root.join(WISH))
}

/// Whether a folder holds the half-made copy of this very move.
fn is_copy_of(folder: &Path, id: &str) -> bool {
    read::<Mark>(&folder.join(COPY)).ok().flatten().is_some_and(|mark| mark.id == id)
}

/// The half-made copy that stayed, while it is there.
pub fn unfinished(root: &Path) -> Option<PathBuf> {
    let mark = read::<Mark>(&root.join(UNFINISHED)).ok().flatten()?;
    mark.to.filter(|folder| is_copy_of(folder, &mark.id))
}

// ---- paths ---------------------------------------------------------------------------------

/// The whole path with its links followed, as far as it is there.
fn whole(path: &Path) -> PathBuf {
    let path = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    for there in path.ancestors() {
        if let Ok(real) = there.canonicalize() {
            let rest = path.strip_prefix(there).unwrap_or(Path::new(""));
            let text = real.to_string_lossy().into_owned();
            let plain = match (text.strip_prefix(r"\\?\UNC\"), text.strip_prefix(r"\\?\")) {
                (Some(rest), _) => PathBuf::from(format!(r"\\{rest}")),
                (None, Some(rest)) => PathBuf::from(rest),
                _ => real,
            };
            return if rest.as_os_str().is_empty() { plain } else { plain.join(rest) };
        }
    }
    path
}

fn folded(path: &Path) -> PathBuf {
    let path = whole(path);
    if cfg!(windows) { PathBuf::from(path.to_string_lossy().to_lowercase()) } else { path }
}

pub fn same(one: &Path, other: &Path) -> bool {
    folded(one) == folded(other)
}

/// Whether `inner` is `outer` or lies in it.
pub fn within(inner: &Path, outer: &Path) -> bool {
    folded(inner).starts_with(folded(outer))
}

/// A folder of another computer: the library's database cannot be kept safely there.
fn on_network(path: &Path) -> bool {
    let path = whole(path);
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDriveTypeW(root: *const u16) -> u32;
        }
        const REMOTE: u32 = 4;
        if path.to_string_lossy().starts_with(r"\\") {
            return true;
        }
        let Some(root) = path.ancestors().last() else { return false };
        let text: Vec<u16> = root.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        // SAFETY: the text ends with a zero and outlives the call.
        unsafe { GetDriveTypeW(text.as_ptr()) == REMOTE }
    }
    #[cfg(not(windows))]
    {
        let mounts = std::fs::read_to_string("/proc/mounts").unwrap_or_default();
        let kind = mounts.lines().filter_map(|line| {
            let mut parts = line.split(' ');
            let (_, at, kind) = (parts.next()?, parts.next()?.replace("\\040", " "), parts.next()?);
            path.starts_with(&at).then_some((at.len(), kind))
        }).max().map(|(_, kind)| kind);
        kind.is_some_and(|kind| ["nfs", "cifs", "smb", "fuse.sshfs", "9p", "afs"].iter().any(|one| kind.starts_with(one)))
    }
}

/// The service that copies this folder to other computers, by its own word or by the usual name of its
/// folder: the library's database and its journal go there one by one.
fn synced(path: &Path) -> Option<&'static str> {
    let mut known: Vec<(&'static str, PathBuf)> = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"].iter()
        .filter_map(std::env::var_os).filter(|folder| !folder.is_empty()).map(|folder| ("OneDrive", folder.into())).collect();
    let home = std::env::var_os("HOME").map(|home| Path::new(&home).join(".dropbox"));
    for told in ["APPDATA", "LOCALAPPDATA"].iter().filter_map(std::env::var_os).map(|folder| Path::new(&folder).join("Dropbox")).chain(home) {
        known.extend(dropbox_folders(&told.join("info.json")).into_iter().map(|folder| ("Dropbox", folder)));
    }
    synced_by(path, &known)
}

/// Dropbox's own list of its folders: {"personal": {"path": ...}, "business": {"path": ...}}.
fn dropbox_folders(info: &Path) -> Vec<PathBuf> {
    let told = read::<HashMap<String, serde_json::Value>>(info).ok().flatten().unwrap_or_default();
    told.values().filter_map(|one| one.get("path")?.as_str()).filter(|path| !path.is_empty()).map(PathBuf::from).collect()
}

fn synced_by(path: &Path, known: &[(&'static str, PathBuf)]) -> Option<&'static str> {
    if let Some((name, _)) = known.iter().find(|(_, folder)| within(path, folder)) {
        return Some(name);
    }
    whole(path).components().find_map(|part| {
        let part = part.as_os_str().to_string_lossy().to_lowercase();
        match part.as_str() {
            "onedrive" => Some("OneDrive"),
            "dropbox" => Some("Dropbox"),
            "google drive" | "googledrive" | "my drive" | "мой диск" => Some("Google Drive"),
            "iclouddrive" | "icloud drive" => Some("iCloud Drive"),
            "yandex.disk" | "yandexdisk" => Some("Yandex Disk"),
            "nextcloud" => Some("Nextcloud"),
            _ if part.starts_with("onedrive - ") => Some("OneDrive"),
            _ if part.starts_with("dropbox (") => Some("Dropbox"),
            _ => None,
        }
    })
}

fn length(path: &Path) -> usize {
    path.to_string_lossy().encode_utf16().count()
}

fn is_empty(folder: &Path) -> bool {
    std::fs::read_dir(folder).is_ok_and(|entries| entries.flatten().all(|entry| entry.file_name() == MOVED_TO))
}

// ---- before the move -----------------------------------------------------------------------

/// Everything the library's folder holds, by name, and its folders. What is there only while a
/// program has it open stays out.
fn listed(folder: &Path) -> Result<(Vec<Entry>, Vec<PathBuf>), String> {
    let (mut files, mut folders, mut left) = (Vec::new(), Vec::new(), vec![PathBuf::new()]);
    while let Some(here) = left.pop() {
        let unread = |error: std::io::Error| format!("Could not read {}: {error}", folder.join(&here).display());
        for entry in std::fs::read_dir(folder.join(&here)).map_err(unread)? {
            let entry = entry.map_err(unread)?;
            let name = here.join(entry.file_name());
            let about = std::fs::symlink_metadata(entry.path()).map_err(unread)?;
            let text = name.to_string_lossy().into_owned();
            if about.file_type().is_symlink() {
                // A junction too.
                return Err(format!("The library holds a link to another place, {}. Put the files themselves there first.", folder.join(&name).display()));
            } else if about.is_dir() {
                folders.push(name.clone());
                left.push(name);
            } else if !(MARKS.contains(&text.as_str()) || is_passing(&text)) {
                files.push(Entry { size: about.len(), time: time_of(&about), name, sha: String::new() });
            }
        }
    }
    files.sort_by(|one, other| one.name.cmp(&other.name));
    folders.sort();
    Ok((files, folders))
}

/// A file that is there only while a program has the library open, or left by one that died.
fn is_passing(name: &str) -> bool {
    name == "library.db-shm" || name.ends_with(".db.lock") || name.ends_with(".json.lock")
}

fn time_of(about: &std::fs::Metadata) -> i64 {
    about.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |time| time.as_nanos() as i64)
}

/// What a move to the chosen folder would be.
#[derive(Serialize, Debug)]
pub struct Look {
    /// The folder itself, or a new one in it where it is not empty.
    pub to: PathBuf,
    pub files: usize,
    pub bytes: u64,
    pub free: Option<u64>,
    /// The service that syncs that folder: the page warns of it.
    pub synced: Option<&'static str>,
}

/// Why a move has to wait, by what is at work in the window; the page says them in its language.
pub const WAITS_JOB: &str = "Wait until the work in progress ends.";
pub const WAITS_WORK: &str = "A tool has unsaved work. Keep it first.";
pub const WAITS_DOWNLOAD: &str = "A file is still downloading. Wait until it ends.";
pub const WAITS_EXPORT: &str = "An export is still running. Wait until it ends.";

/// Whether the library can go to the chosen folder, and what that takes. Leaves nothing behind.
/// `code`: the program's own files, which an update writes over.
pub fn look(root: &Path, code: &Path, chosen: &Path) -> Result<Look, String> {
    let Found::Here(from) = find(root) else { return Err("The library is not where it was.".into()) };
    if let Some(old) = place_of(root).and_then(|place| place.old).filter(|old| has_library(old)) {
        return Err(format!("The old copy of the library is still in {}. Remove it first.", old.display()));
    }
    let chosen = whole(chosen);
    if !chosen.is_absolute() {
        return Err("Choose a folder.".into());
    }
    let to = if chosen.parent().is_none() || (chosen.is_dir() && !is_empty(&chosen)) { chosen.join(FOLDER) } else { chosen.clone() };
    if same(&chosen, &from) {
        return Err("The library is in this folder already.".into());
    }
    if within(&to, &from) || within(&from, &to) {
        return Err("The new folder cannot be inside the library, or the library inside it.".into());
    }
    if !same(&to, &usual(root)) && (within(&to, root) || within(&to, code)) {
        return Err("That is a folder of the program itself. Choose one outside it.".into());
    }
    if on_network(&to) {
        return Err("The library cannot be kept on another computer or a network drive: its database may be damaged there.".into());
    }
    if to.exists() && !(to.is_dir() && is_empty(&to)) {
        return Err(format!("The folder {} is not empty. Choose another one.", to.display()));
    }
    let (files, _) = listed(&from)?;
    let longest = files.iter().map(|file| length(&file.name)).max().unwrap_or(0).max(NAMES);
    if cfg!(windows) && length(&to) + 1 + longest > LONGEST {
        return Err("The path of this folder is too long for the files of the library. Choose one nearer to the root of the disk.".into());
    }
    writable(&to).map_err(|error| format!("Nothing can be written into {}: {error}", to.display()))?;
    let bytes = files.iter().map(|file| file.size).sum();
    let free = storage::free_space(&to);
    if free.is_some_and(|free| free < bytes + SPARE) {
        return Err(format!("There is not enough room: the library needs {} GB, and the disk has {} GB free.", gb(bytes + SPARE), gb(free.unwrap_or(0))));
    }
    Ok(Look { synced: synced(&to), to, files: files.len(), bytes, free })
}

fn gb(bytes: u64) -> String {
    format!("{:.1}", bytes as f64 / (1u64 << 30) as f64)
}

/// Tries to make the folder and a file in it, and takes both away.
fn writable(folder: &Path) -> std::io::Result<()> {
    let made: Vec<&Path> = folder.ancestors().take_while(|one| !one.exists()).collect();
    let tried = std::fs::create_dir_all(folder).and_then(|()| {
        let file = folder.join(format!("{}{HALF}", crate::new_id()));
        let written = std::fs::write(&file, b"1");
        let _ = std::fs::remove_file(&file);
        written
    });
    for one in made {
        let _ = std::fs::remove_dir(one);
    }
    tried
}

/// The wish written: the next start makes the move.
pub fn ask(root: &Path, code: &Path, chosen: &Path) -> Result<Look, String> {
    let look = look(root, code, chosen)?;
    let Found::Here(from) = find(root) else { return Err("The library is not where it was.".into()) };
    let id = read::<Mark>(&from.join(ID)).ok().flatten().map_or_else(crate::new_id, |mark| mark.id);
    let wish = Wish { from, made: !look.to.exists(), to: look.to.clone(), id, started: false };
    write(&root.join(WISH), &wish).map_err(|error| format!("The folder of the program could not be written to: {error}"))?;
    Ok(look)
}

// ---- the move ------------------------------------------------------------------------------

#[derive(Serialize, Clone, Default, Debug)]
pub struct Progress {
    /// "count", "copy", "compare" or "switch".
    pub step: &'static str,
    pub files: usize,
    pub of: usize,
    pub bytes: u64,
    pub of_bytes: u64,
}

/// How far a move is, and whether it is to stop.
#[derive(Default)]
pub struct Going {
    progress: Mutex<Progress>,
    stop: AtomicBool,
}

impl Going {
    pub fn progress(&self) -> Progress {
        self.progress.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    fn change(&self, how: impl FnOnce(&mut Progress)) {
        how(&mut self.progress.lock().unwrap_or_else(|poisoned| poisoned.into_inner()));
    }

    fn begin(&self, step: &'static str, files: &[Entry]) {
        self.change(|now| *now = Progress { step, files: 0, of: files.len(), bytes: 0, of_bytes: files.iter().map(|file| file.size).sum() });
    }
}

/// Said when the user stopped it: nothing went wrong.
pub const STOPPED: &str = "The move was stopped.";
const ALREADY: &str = "The library is being moved already.";
const CHANGED: &str = "The library changed while it was copied: another program uses it. Close that program and try again.";

/// One move at a time, of all the programs with this root. Let go in so many words: on Linux a process
/// started meanwhile (`df`, by any thread) has the open file too until it is under way, and closing
/// ours alone would leave the lock with it.
struct Alone(std::fs::File);

impl Alone {
    fn with(root: &Path) -> Result<Alone, String> {
        let lock = std::fs::File::create(root.join(LOCK)).map_err(|error| format!("The folder of the program could not be written to: {error}"))?;
        lock.try_lock().map_err(|_| ALREADY)?;
        Ok(Alone(lock))
    }
}

impl Drop for Alone {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

/// Asked before each write, with the step and the file: tests break the move off there.
type Before<'a> = &'a (dyn Fn(&str, &Path) -> std::io::Result<()> + Sync);

/// Makes the move that was asked for. After an error the old library is in use, whole.
pub fn run(root: &Path, going: &Going) -> Result<PathBuf, String> {
    run_with(root, going, &|_, _| Ok(()))
}

fn run_with(root: &Path, going: &Going, before: Before) -> Result<PathBuf, String> {
    let _alone = Alone::with(root)?;
    going.stop.store(false, Ordering::Relaxed);
    let Some(mut wish) = wish(root) else { return Err("There is nothing to move.".into()) };
    let own = |error: std::io::Error| format!("The folder of the program could not be written to: {error}");
    let there = |error: std::io::Error| trouble(&wish.to, &error);
    going.begin("count", &[]);
    not_in_use(&wish.from)?;
    let (files, folders) = listed(&wish.from)?;

    // The folder may have been filled since it was chosen; a copy of ours is gone on with.
    let copy = wish.to.join(COPY);
    if !is_copy_of(&wish.to, &wish.id) && wish.to.exists() && !is_empty(&wish.to) {
        return Err(format!("The folder {} is not empty. Choose another one.", wish.to.display()));
    }
    let here: u64 = files.iter().filter(|file| std::fs::metadata(wish.to.join(&file.name)).is_ok_and(|about| about.len() == file.size)).map(|file| file.size).sum();
    let needed = files.iter().map(|file| file.size).sum::<u64>() - here + SPARE;
    if let Some(free) = storage::free_space(&wish.to).filter(|free| *free < needed) {
        return Err(format!("There is not enough room: the library needs {} GB, and the disk has {} GB free.", gb(needed), gb(free)));
    }
    before("begin", &root.join(WISH)).map_err(own)?;
    let mut begun = wish.clone();
    begun.started = true;
    write(&root.join(WISH), &begun).map_err(own)?;
    before("mark", &copy).map_err(there)?;
    write(&copy, &Mark { id: wish.id.clone(), to: None }).map_err(there)?;
    for folder in &folders {
        std::fs::create_dir_all(wish.to.join(folder)).map_err(there)?;
    }

    going.begin("copy", &files);
    let copied = each(&files, going, |file| copy_one(&wish, file, going, before))?;
    #[cfg(unix)]
    for folder in std::iter::once(&PathBuf::new()).chain(&folders) {
        // A new name is on the disk only when its folder is.
        std::fs::File::open(wish.to.join(folder)).and_then(|folder| folder.sync_all()).map_err(there)?;
    }

    going.begin("compare", &files);
    let (found, _) = listed(&wish.to)?;
    let expected: HashMap<&Path, u64> = files.iter().map(|file| (file.name.as_path(), file.size)).collect();
    let extra = found.iter().find(|file| !expected.contains_key(file.name.as_path()) && !of_the_system(&file.name));
    if let Some(extra) = extra {
        return Err(format!("The file {} is not of the library. Take it out of the new folder and try again.", wish.to.join(&extra.name).display()));
    }
    let sizes: HashMap<&Path, u64> = found.iter().map(|file| (file.name.as_path(), file.size)).collect();
    if let Some(wrong) = files.iter().find(|file| sizes.get(file.name.as_path()) != Some(&file.size)) {
        return Err(differs(&wrong.name));
    }
    each(&copied, going, |file| {
        before("compare", &file.name).map_err(there)?;
        if hash(&wish.to.join(&file.name), going, true).map_err(there)? != file.sha {
            return Err(if going.stopped() { STOPPED.into() } else { differs(&file.name) });
        }
        Ok(())
    })?;
    // The old one is still what was copied.
    not_in_use(&wish.from)?;
    if listed(&wish.from)?.0 != files {
        return Err(CHANGED.into());
    }

    going.change(|now| now.step = "switch");
    if going.stopped() {
        return Err(STOPPED.into());
    }
    before("list", &root.join(LIST)).map_err(own)?;
    write(&root.join(LIST), &Copied { files: copied, folders }).map_err(own)?;
    before("id", &wish.to.join(ID)).map_err(there)?;
    write(&wish.to.join(ID), &Mark { id: wish.id.clone(), to: None }).map_err(there)?;
    before("place", &root.join(PLACE)).map_err(own)?;
    write(&root.join(PLACE), &Place { folder: wish.to.clone(), id: wish.id.clone(), old: Some(wish.from.clone()), told: false }).map_err(own)?;
    // Switched. What fails from here on is done by the next start.
    before("after", &root.join(WISH)).map_err(own)?;
    wish.started = true;
    finish(root, &wish);
    Ok(wish.to)
}

/// After the switch: the marks of the move cleared, the old library told where it went. The wish
/// goes last, so that a start that finds it does the rest.
fn finish(root: &Path, wish: &Wish) {
    let _ = std::fs::remove_file(wish.to.join(COPY));
    let _ = std::fs::remove_file(wish.to.join(MOVED_TO));
    if wish.from.is_dir() {
        let _ = write(&wish.from.join(MOVED_TO), &Mark { id: wish.id.clone(), to: Some(wish.to.clone()) });
    }
    let _ = std::fs::remove_file(root.join(WISH));
}

fn of_the_system(name: &Path) -> bool {
    name.file_name().is_some_and(|name| ["thumbs.db", "desktop.ini", ".ds_store", ".directory"].contains(&name.to_string_lossy().to_lowercase().as_str()))
}

fn differs(name: &Path) -> String {
    format!("The file {} is not the same in the new folder. The disk may be failing: choose another one.", name.display())
}

/// Why nothing could be written into the new folder.
fn trouble(to: &Path, error: &std::io::Error) -> String {
    if matches!(error.kind(), ErrorKind::StorageFull | ErrorKind::QuotaExceeded) {
        "The disk of the new folder is full.".into()
    } else {
        format!("Nothing can be written into {}: {error}", to.display())
    }
}

/// On Windows a file others have open cannot be had for oneself: a program still uses the library.
/// The engine stopped a moment ago may hold it yet.
fn not_in_use(folder: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const SHARING: i32 = 32;
        let file = folder.join("library.db");
        for tries in 0.. {
            match std::fs::OpenOptions::new().read(true).share_mode(0).open(&file) {
                Err(error) if error.raw_os_error() == Some(SHARING) && tries < 25 => std::thread::sleep(std::time::Duration::from_millis(200)),
                Err(error) if error.raw_os_error() == Some(SHARING) => return Err("Another program uses the library. Close it and try again.".into()),
                _ => break,
            }
        }
    }
    let _ = folder;
    Ok(())
}

/// The work done for each file, several at once; the first error stops the rest.
fn each<T: Send>(files: &[Entry], going: &Going, work: impl Fn(&Entry) -> Result<T, String> + Sync) -> Result<Vec<T>, String> {
    let (next, failed) = (AtomicUsize::new(0), Mutex::new(None::<String>));
    let mut done: Vec<(usize, T)> = std::thread::scope(|scope| {
        let hands: Vec<_> = (0..AT_ONCE).map(|_| scope.spawn(|| {
            let mut mine = Vec::new();
            loop {
                let at = next.fetch_add(1, Ordering::Relaxed);
                let stop = going.stopped().then(|| STOPPED.to_string());
                let Some(file) = files.get(at).filter(|_| failed.lock().unwrap().is_none()) else { return mine };
                match stop.map_or_else(|| work(file), Err) {
                    Ok(made) => mine.push((at, made)),
                    Err(why) => {
                        failed.lock().unwrap().get_or_insert(why);
                        return mine;
                    }
                }
                going.change(|now| now.files += 1);
            }
        })).collect();
        hands.into_iter().flat_map(|hand| hand.join().expect("a copying thread")).collect()
    });
    if let Some(why) = failed.into_inner().unwrap() {
        return Err(why);
    }
    done.sort_by_key(|(at, _)| *at);
    Ok(done.into_iter().map(|(_, made)| made).collect())
}

fn half(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(HALF);
    PathBuf::from(name)
}

fn hex(digest: Sha256) -> String {
    digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The sha256 of a file; of a part of it when the move is stopped.
fn hash(path: &Path, going: &Going, counted: bool) -> std::io::Result<String> {
    let (mut file, mut digest, mut part) = (std::fs::File::open(path)?, Sha256::new(), vec![0u8; 1 << 18]);
    while !going.stopped() {
        let read = file.read(&mut part)?;
        if read == 0 {
            break;
        }
        digest.update(&part[..read]);
        if counted {
            going.change(|now| now.bytes += read as u64);
        }
    }
    Ok(hex(digest))
}

/// One file copied: beside its name first, on the disk before it gets it.
fn copy_one(wish: &Wish, file: &Entry, going: &Going, before: Before) -> Result<Entry, String> {
    let (from, to) = (wish.from.join(&file.name), wish.to.join(&file.name));
    let unread = |error: std::io::Error| format!("Could not read {}: {error}", from.display());
    let there = |error: std::io::Error| trouble(&wish.to, &error);
    if std::fs::metadata(&to).is_ok_and(|about| about.len() == file.size) {
        // Of a try before this one.
        let sha = hash(&from, going, true).map_err(unread)?;
        if !going.stopped() && hash(&to, going, false).map_err(there)? == sha {
            return Ok(Entry { sha, ..file.clone() });
        }
        going.change(|now| now.bytes = now.bytes.saturating_sub(file.size));
    }
    let fresh = half(&to);
    before("copy", &file.name).map_err(there)?;
    let mut source = std::fs::File::open(&from).map_err(unread)?;
    let mut target = std::fs::File::create(&fresh).map_err(there)?;
    let (mut digest, mut part) = (Sha256::new(), vec![0u8; 1 << 18]);
    loop {
        if going.stopped() {
            return Err(STOPPED.into());
        }
        let read = source.read(&mut part).map_err(unread)?;
        if read == 0 {
            break;
        }
        digest.update(&part[..read]);
        target.write_all(&part[..read]).map_err(there)?;
        going.change(|now| now.bytes += read as u64);
    }
    before("written", &file.name).map_err(there)?;
    // Some disks keep no such time; the pictures' own is in the database.
    let _ = target.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_nanos(file.time.max(0) as u64));
    target.sync_all().map_err(there)?;
    drop(target);
    std::fs::rename(&fresh, &to).map_err(there)?;
    Ok(Entry { sha: hex(digest), ..file.clone() })
}

/// Whether a file of the half-made copy is still what the move put there. Somebody may have worked in
/// that folder meanwhile, and the library may have gone on: a copy keeps the time of its original, so
/// what is newer than the mark of the move was written by another, unless it is the original's twin.
fn untouched(copy: &Path, original: &Path, file: &Entry, begun: i64) -> bool {
    const APART: i64 = 2_000_000_000; // some disks keep the time to two seconds
    let Ok(about) = std::fs::symlink_metadata(copy) else { return true };
    let time = time_of(&about);
    if (about.len() == file.size && time == file.time) || time < begun - APART {
        return true;
    }
    let sum = |path: &Path| hash(path, &Going::default(), false).ok();
    about.len() == file.size && sum(copy).is_some_and(|copied| sum(original) == Some(copied))
}

/// The move given up: the half-made copy is taken away, the library stays where it is. Only files
/// the library has under the same names go, from a folder with the mark of this very move, and none
/// that was changed there. When the library cannot be read, all of the copy stays.
pub fn stay(root: &Path) -> Result<(), String> {
    let _alone = Alone::with(root)?;
    let Some(wish) = wish(root) else { return Ok(()) };
    let own = |error: std::io::Error| format!("The folder of the program could not be written to: {error}");
    if is_copy_of(&wish.to, &wish.id) && !within(&wish.to, &wish.from) && !within(&wish.from, &wish.to) {
        let Ok((files, folders)) = listed(&wish.from) else { return give_up(root, &wish).map_err(own) };
        let begun = std::fs::metadata(wish.to.join(COPY)).map_or(0, |about| time_of(&about));
        for file in &files {
            let copy = wish.to.join(&file.name);
            let _ = std::fs::remove_file(half(&copy));
            if untouched(&copy, &wish.from.join(&file.name), file, begun) {
                let _ = std::fs::remove_file(copy);
            }
        }
        remove_folders(&wish.to, &folders);
        let _ = std::fs::remove_file(wish.to.join(ID));
        let _ = std::fs::remove_file(wish.to.join(COPY));
    }
    if wish.made {
        let _ = std::fs::remove_dir(&wish.to);
    }
    std::fs::remove_file(root.join(WISH)).map_err(own)
}

/// The empty ones of these folders removed, the inner before the outer.
fn remove_folders(at: &Path, folders: &[PathBuf]) {
    for folder in folders.iter().rev() {
        let _ = std::fs::remove_dir(at.join(folder));
    }
}

// ---- after the move ------------------------------------------------------------------------

/// The old copy, for the page: its folder, and the files of it that are still there.
#[derive(Serialize, Debug, PartialEq)]
pub struct Old {
    pub folder: PathBuf,
    pub files: usize,
    pub bytes: u64,
}

/// The files of the old copy that are as they were copied, and how many were changed since.
fn old_files(root: &Path) -> Option<(Place, Copied, Vec<PathBuf>, u64, usize)> {
    let place = place_of(root)?;
    let old = place.old.clone()?;
    let list = read::<Copied>(&root.join(LIST)).ok().flatten()?;
    // Never the library in use, whatever the files say.
    if within(&old, &place.folder) || within(&place.folder, &old) {
        return None;
    }
    let (mut files, mut bytes, mut changed) = (Vec::new(), 0, 0);
    for entry in &list.files {
        let path = old.join(&entry.name);
        match std::fs::symlink_metadata(&path) {
            Ok(about) if about.is_file() && about.len() == entry.size && time_of(&about) == entry.time => {
                files.push(path);
                bytes += entry.size;
            }
            Ok(_) => changed += 1,
            Err(_) => {}
        }
    }
    Some((place, list, files, bytes, changed))
}

pub fn old(root: &Path) -> Option<Old> {
    let (place, _, files, bytes, _) = old_files(root)?;
    (!files.is_empty()).then(|| Old { folder: place.old.unwrap_or_default(), files: files.len(), bytes })
}

/// What came of removing the old copy.
#[derive(Serialize, Debug, PartialEq)]
pub struct Removed {
    pub freed: u64,
    /// Files another program holds: the rest is offered again.
    pub left: usize,
    /// Files changed in the old folder since the move: they stay.
    pub changed: usize,
}

/// The old copy removed, once the user has said so: the files that were copied and are as they
/// were then, into the bin where there is one, and nothing else. `files`: the number shown.
pub fn remove_old(root: &Path, files: usize) -> Result<Removed, String> {
    let Some((mut place, list, found, bytes, changed)) = old_files(root) else { return Err("There is no old copy of the library.".into()) };
    if found.len() != files {
        return Err("The files have changed since they were shown. Look at the list again.".into());
    }
    let database = list.files.iter().any(|entry| entry.name == Path::new("library.db"));
    if !is_the(&place.folder, &place.id) || (database && !place.folder.join("library.db").is_file()) {
        return Err("The library is not in its new folder, so the old copy stays.".into());
    }
    let left = recycle::delete(&found, recycle::there());
    let held: u64 = left.iter().filter_map(|path| std::fs::metadata(path).ok()).map(|about| about.len()).sum();
    let old = place.old.clone().unwrap_or_default();
    if left.is_empty() {
        for folder in std::iter::once(&PathBuf::new()).chain(&list.folders) {
            for entry in std::fs::read_dir(old.join(folder)).into_iter().flatten().flatten().filter(|entry| is_passing(&entry.file_name().to_string_lossy())) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    remove_folders(&old, &list.folders);
    if left.is_empty() {
        let _ = std::fs::remove_file(old.join(ID));
        // In the program's own folder the mark stays: without library-place.json a start would else
        // begin an empty library there.
        if !same(&old, &usual(root)) {
            let _ = std::fs::remove_file(old.join(MOVED_TO));
            let _ = std::fs::remove_dir(&old);
        }
        place.old = None;
        write(&root.join(PLACE), &place).map_err(|error| format!("The folder of the program could not be written to: {error}"))?;
        let _ = std::fs::remove_file(root.join(LIST));
    }
    Ok(Removed { freed: bytes - held, left: left.len(), changed })
}

/// Whether the page has still to say that the library was moved; it is said once.
pub fn tell(root: &Path) -> bool {
    match place_of(root) {
        Some(mut place) if !place.told && place.old.is_some() => {
            place.told = true;
            write(&root.join(PLACE), &place).is_ok()
        }
        _ => false,
    }
}

// ---- the place gone at a start -------------------------------------------------------------

/// The library in the folder the user chose; the folder that one lies in will do.
fn library_in(folder: &Path) -> Result<PathBuf, String> {
    let folder = whole(folder);
    let folder = if has_library(&folder) || folder.join(ID).is_file() { folder } else { folder.join(FOLDER) };
    if folder.join(COPY).is_file() {
        return Err("This copy of the library was not finished. Choose the folder it was copied from.".into());
    }
    if read::<Mark>(&folder.join(ID)).ok().flatten().is_none() && !has_library(&folder) {
        return Err("There is no library of NyxDiffusion in this folder.".into());
    }
    Ok(folder)
}

/// The library is in this folder from now on: chosen by the user when it was not found.
pub fn choose(root: &Path, folder: &Path) -> Result<(), String> {
    let folder = library_in(folder)?;
    let known = read::<Mark>(&folder.join(ID)).ok().flatten();
    let own = |error: std::io::Error| format!("Nothing can be written into {}: {error}", folder.display());
    let id = known.map_or_else(crate::new_id, |mark| mark.id);
    write(&folder.join(ID), &Mark { id: id.clone(), to: None }).map_err(own)?;
    write(&root.join(PLACE), &Place { folder: folder.clone(), id, old: None, told: true }).map_err(own)?;
    let _ = std::fs::remove_file(folder.join(MOVED_TO));
    Ok(())
}

/// Opened, it would keep this version from starting, with no page to go back from.
const NEWER: &str = "That library was kept by a newer NyxDiffusion, and this version cannot read it. Nothing in it was changed.";

/// Another library opened in place of the one in use, which stays as it is and is offered again.
/// Without `sure` nothing is changed: only the folder of it is told, or why it cannot be opened.
pub fn open(root: &Path, folder: &Path, sure: bool) -> Result<PathBuf, String> {
    let Found::Here(now) = find(root) else { return Err("The library is not where it was.".into()) };
    if let Some(old) = place_of(root).and_then(|place| place.old).filter(|old| has_library(old)) {
        return Err(format!("The old copy of the library is still in {}. Remove it first.", old.display()));
    }
    let to = library_in(folder)?;
    if same(&to, &now) {
        return Err("The library in this folder is open already.".into());
    }
    if on_network(&to) {
        return Err("The library cannot be kept on another computer or a network drive: its database may be damaged there.".into());
    }
    if crate::library::is_newer(&to) {
        return Err(NEWER.into());
    }
    if !sure {
        return Ok(to);
    }
    let own = |error: std::io::Error| format!("The folder of the program could not be written to: {error}");
    let id = match read::<Mark>(&now.join(ID)).ok().flatten() {
        Some(mark) => mark.id,
        None => {
            let id = crate::new_id();
            write(&now.join(ID), &Mark { id: id.clone(), to: None }).map_err(own)?;
            id
        }
    };
    let left = Place { folder: now.clone(), id: id.clone(), old: None, told: true };
    choose(root, &to)?;
    write(&root.join(BEFORE), &left).map_err(own)?;
    if same(&now, &usual(root)) {
        // As after a move: with library-place.json lost, a start asks and does not open this one unsaid.
        let _ = write(&now.join(MOVED_TO), &Mark { id, to: Some(to.clone()) });
    }
    Ok(to)
}

/// The library used before this one, while it is in its place.
pub fn earlier(root: &Path) -> Option<PathBuf> {
    let before = read::<Place>(&root.join(BEFORE)).ok().flatten()?;
    let in_use = matches!(find(root), Found::Here(now) if same(&now, &before.folder));
    (!in_use && is_the(&before.folder, &before.id)).then_some(before.folder)
}

/// An empty library in the usual place, asked for in so many words: the moved one is lost. Where it
/// was stays written beside.
pub fn begin_anew(root: &Path) -> Result<(), String> {
    let usual = usual(root);
    if has_library(&usual) {
        return Err(format!("There is a library in {}: choose that folder.", usual.display()));
    }
    let own = |error: std::io::Error| format!("The folder of the program could not be written to: {error}");
    let place = root.join(PLACE);
    if place.exists() {
        std::fs::rename(&place, root.join(BEFORE)).map_err(own)?;
    } else if let Ok(Some(Mark { id, to: Some(folder) })) = read::<Mark>(&usual.join(MOVED_TO)) {
        write(&root.join(BEFORE), &Place { folder, id, old: None, told: true }).map_err(own)?;
    }
    match std::fs::remove_file(usual.join(MOVED_TO)) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(own(error)),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests;
