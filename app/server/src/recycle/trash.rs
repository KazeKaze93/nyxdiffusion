//! The trash of a Linux desktop, by the freedesktop.org rules (Trash specification 1.0): `files`
//! holds what was deleted, `info` a note of each, with where it was and when it went. What lies on the
//! disk of the home folder goes to `~/.local/share/Trash`, the rest into the trash at the top of its own
//! disk, so that nothing is copied from disk to disk. The file manager shows both.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// A trash: its folder, and the top of the disk its notes name files from; none for the one at home.
struct Trash {
    folder: PathBuf,
    top: Option<PathBuf>,
}

/// The trash of one's own at home, whether it is there yet or not.
fn at_home() -> Option<PathBuf> {
    let whole = |name| std::env::var_os(name).map(PathBuf::from).filter(|path| path.is_absolute());
    Some(whole("XDG_DATA_HOME").or_else(|| Some(whole("HOME")?.join(".local/share")))?.join("Trash"))
}

/// The disk of a path, or of the nearest folder over it that is there.
fn disk(path: &Path) -> Option<u64> {
    path.ancestors().find_map(|one| std::fs::metadata(one).ok()).map(|about| about.dev())
}

/// Where a path lies with every link on the way followed, but not one that it is itself.
fn real(path: &Path) -> Option<PathBuf> {
    Some(std::fs::canonicalize(path.parent()?).ok()?.join(path.file_name()?))
}

/// A folder of this user alone, made when it is not there; a link in its place is none.
fn own(folder: &Path, user: u32) -> bool {
    let _ = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(folder);
    std::fs::symlink_metadata(folder).is_ok_and(|about| about.is_dir() && about.uid() == user)
}

impl Trash {
    /// The trash a file goes to (`real`); none on a disk that lets no trash be made.
    fn of(path: &Path, home: &Path) -> Option<Trash> {
        let user = std::fs::metadata("/proc/self").ok()?.uid();
        let parent = path.parent()?;
        let here = disk(parent)?;
        let with = |folder: PathBuf, top| (own(&folder, user) && own(&folder.join("files"), user) && own(&folder.join("info"), user)).then_some(Trash { folder, top });
        if disk(home) == Some(here) {
            return with(home.to_path_buf(), None);
        }
        let top = parent.ancestors().take_while(|one| disk(one) == Some(here)).last()?.to_path_buf();
        // One for all users, made by who runs the machine, counts only as the rules want it.
        let shared = top.join(".Trash");
        let kept = std::fs::symlink_metadata(&shared).is_ok_and(|about| about.is_dir() && about.permissions().mode() & 0o1000 != 0);
        kept.then(|| with(shared.join(user.to_string()), Some(top.clone()))).flatten().or_else(|| with(top.join(format!(".Trash-{user}")), Some(top.clone())))
    }

    fn note(&self, name: &OsStr) -> PathBuf {
        let mut note = name.to_os_string();
        note.push(".trashinfo");
        self.folder.join("info").join(note)
    }

    /// Put into it, under the first free name; whether it is there now.
    fn put(&self, path: &Path) -> bool {
        use std::io::Write;
        let Some(name) = path.file_name() else { return false };
        let from = self.top.as_deref().and_then(|top| path.strip_prefix(top).ok()).unwrap_or(path);
        let now = crate::py::local_time_text(crate::py::seconds_now());
        let text = format!("[Trash Info]\nPath={}\nDeletionDate={now}\n", coded(from.as_os_str()));
        for turn in 1..=10_000 {
            let name = named(name, turn);
            let (note, place) = (self.note(&name), self.folder.join("files").join(&name));
            // The note comes first: who makes it has the name.
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&note) {
                Ok(mut file) => {
                    if std::fs::symlink_metadata(&place).is_ok() {
                        let _ = std::fs::remove_file(&note); // one without a note: left as it is
                        continue;
                    }
                    let done = file.write_all(text.as_bytes()).is_ok() && std::fs::rename(path, &place).is_ok();
                    if !done {
                        let _ = std::fs::remove_file(&note);
                    }
                    return done;
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(_) => return false,
            }
        }
        false
    }

    /// The newest of this path put here since then: its note, and where it lies.
    fn find(&self, path: &Path, since: SystemTime) -> Option<(PathBuf, PathBuf)> {
        let notes = std::fs::read_dir(self.folder.join("info")).ok()?.flatten().filter_map(|entry| {
            let at = entry.metadata().ok()?.modified().ok().filter(|at| *at >= since)?;
            let name = entry.file_name();
            let kept = self.folder.join("files").join(OsStr::from_bytes(name.as_bytes().strip_suffix(b".trashinfo")?));
            let from = told(&std::fs::read(entry.path()).ok()?)?;
            let from = self.top.as_ref().map_or(from.clone(), |top| top.join(from));
            (from == path && std::fs::symlink_metadata(&kept).is_ok()).then(|| (at, entry.path(), kept))
        });
        notes.max_by_key(|(at, ..)| *at).map(|(_, note, kept)| (note, kept))
    }
}

/// `a.png`, then `a.2.png`; one too long for its note's name is cut.
fn named(name: &OsStr, turn: usize) -> OsString {
    const MOST: usize = 255 - ".trashinfo".len();
    if turn == 1 && name.len() <= MOST {
        return name.to_os_string();
    }
    let path = Path::new(name);
    let mut end = format!(".{turn}").into_bytes();
    if let Some(kind) = path.extension().filter(|kind| kind.len() < 32) {
        end.push(b'.');
        end.extend(kind.as_bytes());
    }
    let stem = path.file_stem().unwrap_or(name).as_bytes();
    let mut most = stem.len().min(MOST - end.len());
    // Not through the middle of a letter.
    while most > 0 && most < stem.len() && stem[most] & 0xC0 == 0x80 {
        most -= 1;
    }
    let mut whole = stem[..most].to_vec();
    whole.extend(end);
    OsString::from_vec(whole)
}

/// A path as a note has it: every byte but the plain ones as %XX, as in a URL.
fn coded(path: &OsStr) -> String {
    path.as_bytes().iter().map(|byte| if byte.is_ascii_alphanumeric() || b"/-_.~".contains(byte) { char::from(*byte).to_string() } else { format!("%{byte:02X}") }).collect()
}

/// The path a note names.
fn told(note: &[u8]) -> Option<PathBuf> {
    let text = std::str::from_utf8(note).ok()?;
    let given = text.lines().find_map(|line| line.strip_prefix("Path="))?.trim_end().as_bytes();
    let mut path = Vec::new();
    let mut at = 0;
    while at < given.len() {
        let byte = if given[at] == b'%' { given.get(at + 1..at + 3).and_then(|two| u8::from_str_radix(std::str::from_utf8(two).ok()?, 16).ok()) } else { None };
        path.push(byte.unwrap_or(given[at]));
        at += if byte.is_some() { 3 } else { 1 };
    }
    Some(PathBuf::from(OsString::from_vec(path)))
}

/// Whether what lies here has a trash to go to.
pub fn there(path: &Path) -> bool {
    at_home().zip(real(path)).is_some_and(|(home, path)| Trash::of(&path, &home).is_some())
}

/// Into the trash; on a disk without one, gone for good, as Windows does it.
pub fn put(path: &Path) {
    let Some((home, path)) = at_home().zip(real(path)) else { return };
    match Trash::of(&path, &home) {
        Some(trash) => {
            trash.put(&path);
        }
        None if std::fs::symlink_metadata(&path).is_ok_and(|about| about.is_dir()) => {
            let _ = std::fs::remove_dir_all(&path);
        }
        None => {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// The newest of this path deleted since then, back in its place; the caller saw that it is free.
pub fn bring_back(path: &Path, since: SystemTime) -> bool {
    let Some((home, path)) = at_home().zip(real(path)) else { return false };
    // The clock of the file system may stand a little behind.
    let since = since.checked_sub(std::time::Duration::from_secs(2)).unwrap_or(since);
    let Some((note, kept)) = Trash::of(&path, &home).and_then(|trash| trash.find(&path, since)) else { return false };
    let back = std::fs::rename(kept, &path).is_ok();
    if back {
        let _ = std::fs::remove_file(note);
    }
    back
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(under: &Path) -> PathBuf {
        let folder = under.join(format!("nyxd-trash-{}", crate::new_id()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::canonicalize(folder).unwrap()
    }

    /// [STORAGE-046] A file and a folder go into the trash with a note any file manager reads, the
    /// second of a name beside the first, and the newest comes back.
    #[test]
    fn what_is_deleted_lies_in_the_trash_and_comes_back() {
        let base = scratch(&std::env::temp_dir());
        let home = base.join("home/Trash");
        let path = base.join("а b%.png");
        let trash = Trash::of(&path, &home).unwrap();
        assert!(trash.top.is_none());
        let began = SystemTime::now() - std::time::Duration::from_secs(2);
        for text in ["first", "second"] {
            std::fs::write(&path, text).unwrap();
            assert!(trash.put(&path));
            assert!(!path.exists());
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let note = std::fs::read_to_string(home.join("info/а b%.png.trashinfo")).unwrap();
        let lines: Vec<&str> = note.lines().collect();
        assert_eq!(lines[0], "[Trash Info]");
        assert_eq!(lines[1], format!("Path={}/%D0%B0%20b%25.png", base.display()));
        assert!(regex::Regex::new(r"^DeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$").unwrap().is_match(lines[2]), "{note}");
        assert_eq!(std::fs::read_to_string(home.join("files/а b%.2.png")).unwrap(), "second");
        assert_eq!(std::fs::metadata(&home).unwrap().permissions().mode() & 0o777, 0o700);
        let (note, kept) = trash.find(&path, began).unwrap();
        assert_eq!(std::fs::read_to_string(kept).unwrap(), "second");
        assert!(note.ends_with("info/а b%.2.png.trashinfo"));
        assert!(trash.find(&path, SystemTime::now() + std::time::Duration::from_secs(60)).is_none(), "an older deletion is not taken for this one");
        let folder = base.join("comic");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("page.txt"), "x").unwrap();
        assert!(trash.put(&folder));
        assert!(home.join("files/comic/page.txt").is_file() && !folder.exists());
        std::fs::remove_dir_all(base).unwrap();
    }

    /// [STORAGE-047] On another disk than home's the trash is that disk's own; a link in its place, or a
    /// `.Trash` for everyone without the sticky bit, is not used.
    #[test]
    fn another_disk_has_a_trash_of_its_own() {
        let memory = Path::new("/dev/shm");
        let home = std::env::temp_dir().join("Trash");
        if disk(memory).is_none() || disk(memory) == disk(&home) || std::fs::metadata("/dev").unwrap().dev() == disk(memory).unwrap() {
            return;
        }
        let user = std::fs::metadata("/proc/self").unwrap().uid();
        let place = memory.join(format!(".Trash-{user}"));
        let was = place.exists();
        let base = scratch(memory);
        let path = base.join("a.bin");
        std::fs::write(&path, "x").unwrap();
        let trash = Trash::of(&path, &home).unwrap();
        assert_eq!((trash.folder.as_path(), trash.top.as_deref()), (place.as_path(), Some(memory)));
        assert!(trash.put(&path));
        let (note, kept) = trash.find(&path, SystemTime::now() - std::time::Duration::from_secs(5)).unwrap();
        assert_eq!(told(&std::fs::read(&note).unwrap()).unwrap(), path.strip_prefix(memory).unwrap());
        std::fs::remove_file(note).unwrap();
        std::fs::remove_file(kept).unwrap();
        if !was {
            std::fs::remove_dir_all(&place).unwrap();
            std::os::unix::fs::symlink(&base, &place).unwrap();
            assert!(Trash::of(&path, &home).is_none());
            std::fs::remove_file(&place).unwrap();
        }
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_long_name_is_cut_between_letters() {
        let long = format!("{}.safetensors", "ж".repeat(121)); // 254 bytes
        for turn in [1, 2, 300] {
            let name = named(OsStr::new(&long), turn);
            assert!(name.len() + 10 <= 255 && name.to_str().unwrap().ends_with(&format!("ж.{turn}.safetensors")));
        }
        assert_eq!(named(OsStr::new("a.png"), 1), "a.png");
        assert_eq!(told(b"[Trash Info]\nPath=/a%20b%zz%\n"), Some(PathBuf::from("/a b%zz%")));
        assert_eq!(told(b"[Trash Info]\n"), None);
    }
}
