//! Deleting what the user made or keeps: into the Recycle Bin of Windows or the trash of a Linux
//! desktop, from where it can be had back. What does not fit there, and everything on a Mac, goes for good.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

/// Whether deleted files go to a bin here. NYXD_NO_BIN: the tests leave nothing in the user's.
pub fn there() -> bool {
    match stand_in() {
        Some(folder) => !folder.is_file(),
        None => cfg!(any(windows, target_os = "linux")) && std::env::var_os("NYXD_NO_BIN").is_none(),
    }
}

/// A folder in the bin's place (tests); a file there instead is a disk without a bin.
fn stand_in() -> Option<PathBuf> {
    std::env::var_os("NYXD_BIN").filter(|given| !given.is_empty()).map(PathBuf::from)
}

/// What this program put into the bin in the last minutes: its path, its size and when.
struct Lately {
    path: PathBuf,
    bytes: u64,
    at: SystemTime,
}
static LATELY: Mutex<Vec<Lately>> = Mutex::new(Vec::new());
/// Deletions so close together count as one: the page still offers to undo the first of them, and
/// many pictures go a part at a time.
const TOGETHER: Duration = Duration::from_secs(600);

fn lately() -> MutexGuard<'static, Vec<Lately>> {
    LATELY.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Whether the bin takes all of these together: more than there is room for in it, or files on a disk
/// without a bin (a stick, the network), would be deleted for good.
pub fn takes(paths: &[PathBuf]) -> bool {
    fits(&[paths.to_vec()]) == [true]
}

/// Which of these deletions, one after another, the bins take whole. A full bin makes room by throwing
/// out for good what came first, so they are counted together, and with them what went there a moment ago.
pub fn fits(each: &[Vec<PathBuf>]) -> Vec<bool> {
    struct Bin {
        disk: String,
        room: Option<u64>,
        held: u64,
    }
    if !there() {
        return each.iter().map(Vec::is_empty).collect();
    }
    let mut bins: Vec<Bin> = Vec::new();
    // For each deletion, what it brings to which bin.
    let mut asked: Vec<Vec<(usize, u64)>> = Vec::new();
    for paths in each {
        let mut brings: Vec<(usize, u64)> = Vec::new();
        for path in paths {
            let disk = disk_of(path);
            let at = bins.iter().position(|bin| bin.disk == disk).unwrap_or_else(|| {
                bins.push(Bin { disk, room: room_for(path), held: 0 });
                bins.len() - 1
            });
            let bytes = size_of(path);
            match brings.iter_mut().find(|(bin, _)| *bin == at) {
                Some((_, sum)) => *sum += bytes,
                None => brings.push((at, bytes)),
            }
        }
        asked.push(brings);
    }
    for (at, bin) in bins.iter_mut().enumerate() {
        let Some(room) = bin.room else { continue };
        let all: u64 = asked.iter().flatten().filter(|(one, _)| *one == at).map(|(_, bytes)| bytes).sum();
        let before: Vec<(PathBuf, u64, SystemTime)> = {
            let mut lately = lately();
            lately.retain(|one| one.at.elapsed().is_ok_and(|gone| gone < TOGETHER));
            lately.iter().filter(|one| disk_of(&one.path) == bin.disk).map(|one| (one.path.clone(), one.bytes, one.at)).collect()
        };
        // Whether it still lies there is looked at only where that decides.
        if !before.is_empty() && before.iter().map(|one| one.1).sum::<u64>() + all >= room {
            bin.held = still_there(&before);
        }
    }
    asked.iter().map(|brings| {
        let fit = brings.iter().all(|(at, bytes)| bins[*at].room.is_none_or(|room| bins[*at].held + bytes < room));
        if fit {
            brings.iter().for_each(|(at, bytes)| bins[*at].held += bytes);
        }
        fit
    }).collect()
}

fn size_of(path: &Path) -> u64 {
    match std::fs::symlink_metadata(path) {
        Ok(about) if about.is_dir() => std::fs::read_dir(path).into_iter().flatten().flatten().map(|entry| size_of(&entry.path())).sum(),
        Ok(_) => std::fs::metadata(path).map_or(0, |about| about.len()),
        Err(_) => 0,
    }
}

/// What tells the disk a path is on; the bins that have a limit are Windows' and the tests'.
fn disk_of(path: &Path) -> String {
    if stand_in().is_some() {
        return String::new();
    }
    #[cfg(windows)]
    return shell::root_of(path).unwrap_or_default().to_lowercase();
    #[cfg(not(windows))]
    path.parent().unwrap_or(path).to_string_lossy().into_owned()
}

fn room_for(path: &Path) -> Option<u64> {
    if stand_in().is_some() { std::env::var("NYXD_BIN_ROOM").ok().and_then(|most| most.parse().ok()) } else { room(path) }
}

/// The bytes of these deletions that lie in the bin yet: neither brought back nor thrown out.
fn still_there(gone: &[(PathBuf, u64, SystemTime)]) -> u64 {
    if let Some(folder) = stand_in() {
        return gone.iter().filter(|(path, ..)| is_there(&folder.join(path.file_name().unwrap_or_default()))).map(|one| one.1).sum();
    }
    #[cfg(windows)]
    return shell::still_there(gone);
    #[cfg(not(windows))]
    0
}

#[cfg(windows)]
use shell::room;

#[cfg(target_os = "linux")]
fn room(path: &Path) -> Option<u64> {
    if trash::there(path) { None } else { Some(0) }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn room(_: &Path) -> Option<u64> {
    Some(0)
}

/// Delete files, into the bin with `bin`; those that could not be (a program holds them) are given
/// back.
pub fn delete(paths: &[PathBuf], bin: bool) -> Vec<PathBuf> {
    let at = SystemTime::now();
    let sizes: Vec<u64> = if bin { paths.iter().map(|path| size_of(path)).collect() } else { Vec::new() };
    let left = put(paths, bin);
    let gone = paths.iter().zip(sizes).filter(|(path, _)| !left.contains(path)).map(|(path, bytes)| Lately { path: path.clone(), bytes, at });
    lately().extend(gone);
    left
}

fn put(paths: &[PathBuf], bin: bool) -> Vec<PathBuf> {
    if let Some(folder) = stand_in().filter(|_| bin) {
        let _ = std::fs::create_dir_all(&folder);
        for path in paths {
            let place = folder.join(path.file_name().unwrap_or_default());
            if place.is_dir() {
                // An older folder of that name (a comic) makes room: the bin takes both.
                let _ = std::fs::rename(&place, folder.join(crate::new_id()));
            } else if is_there(path) {
                // Deleted and brought back by its second name, it is the same file still: on Linux a
                // rename onto it does nothing and says it did.
                let _ = std::fs::remove_file(&place);
            }
            let _ = std::fs::rename(path, place);
        }
    } else if bin {
        #[cfg(windows)]
        // In parts, so that one file that is held does not stop all the rest.
        for part in paths.chunks(64) {
            shell::recycle(part);
            // The shell gives the rest of the part up at the first that is held.
            let left: Vec<&PathBuf> = part.iter().filter(|path| is_there(path)).collect();
            for path in left {
                shell::recycle(std::slice::from_ref(path));
            }
        }
        #[cfg(target_os = "linux")]
        paths.iter().filter(|path| is_there(path)).for_each(|path| trash::put(path));
    } else {
        for path in paths {
            let _ = std::fs::remove_file(path);
        }
    }
    paths.iter().filter(|path| is_there(path)).cloned().collect()
}

/// A folder with all that is in it (a comic), into the bin with `bin`; whether it is gone. Apart from
/// `delete`, which leaves folders alone: a list of files never takes one along by mistake. A link to a
/// folder is not followed.
pub fn delete_folder(folder: &Path, bin: bool) -> bool {
    if !bin && std::fs::symlink_metadata(folder).is_ok_and(|about| about.is_dir()) {
        let _ = std::fs::remove_dir_all(folder);
        return !is_there(folder);
    }
    delete(&[folder.to_path_buf()], bin).is_empty()
}

/// Files `delete` put into the bin at `since` or later, back where they were; the ones that could not
/// be are given back: the bin was emptied, or something else has the name now.
pub fn bring_back(paths: &[PathBuf], since: std::time::SystemTime) -> Vec<PathBuf> {
    let left: Vec<PathBuf> = paths.iter().filter(|path| is_there(path) || !came_back(path, since)).cloned().collect();
    lately().retain(|one| !paths.contains(&one.path) || left.contains(&one.path));
    left
}

fn came_back(path: &Path, since: std::time::SystemTime) -> bool {
    if let Some(folder) = stand_in() {
        return std::fs::rename(folder.join(path.file_name().unwrap_or_default()), path).is_ok();
    }
    #[cfg(windows)]
    let back = shell::bring_back(path, since);
    #[cfg(target_os = "linux")]
    let back = trash::bring_back(path, since);
    #[cfg(not(any(windows, target_os = "linux")))]
    let back = since > std::time::SystemTime::now(); // never: there is no bin here
    back
}

fn is_there(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

#[cfg(target_os = "linux")]
mod trash;

#[cfg(windows)]
mod shell {
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};

    #[repr(C)]
    struct FileOperation {
        window: *mut std::ffi::c_void,
        what: u32,
        from: *const u16,
        to: *const u16,
        flags: u16,
        aborted: i32,
        names: *mut std::ffi::c_void,
        title: *const u16,
    }
    const DELETE: u32 = 3;
    /// Silent, no questions, into the bin, no window for an error.
    const FLAGS: u16 = 0x4 | 0x10 | 0x40 | 0x400;

    #[link(name = "shell32")]
    extern "system" {
        fn SHFileOperationW(operation: *mut FileOperation) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetVolumePathNameW(path: *const u16, root: *mut u16, length: u32) -> i32;
        fn GetVolumeNameForVolumeMountPointW(root: *const u16, name: *mut u16, length: u32) -> i32;
        fn GetDriveTypeW(root: *const u16) -> u32;
        fn GetDiskFreeSpaceExW(folder: *const u16, free: *mut u64, total: *mut u64, all_free: *mut u64) -> i32;
    }
    const FIXED: u32 = 3;

    /// The most bytes the bin of a file's disk takes: 0 for a disk without one, None where that is not told.
    pub fn room(path: &Path) -> Option<u64> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let (mut root, mut name) = ([0u16; 1024], [0u16; 64]);
        let mut whole = 0u64;
        // SAFETY: each text ends with a zero, each place is as long as it is said to be, and all outlive the calls.
        let (fixed, named) = unsafe {
            if GetVolumePathNameW(wide.as_ptr(), root.as_mut_ptr(), 1024) == 0 {
                return Some(0);
            }
            (GetDriveTypeW(root.as_ptr()) == FIXED, GetVolumeNameForVolumeMountPointW(root.as_ptr(), name.as_mut_ptr(), 64) != 0)
        };
        if !fixed {
            return Some(0);
        }
        // \\?\Volume{…}\: the bin's settings are kept by what is in the braces.
        let name = String::from_utf16_lossy(&name);
        let volume = name.get(name.find('{')?..=name.find('}')?).filter(|_| named)?;
        let key = format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{volume}");
        let kept = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey(key).ok();
        if kept.as_ref().is_some_and(|kept| kept.get_value::<u32, _>("NukeOnDelete").is_ok_and(|on| on != 0)) {
            return Some(0);
        }
        if let Some(megabytes) = kept.and_then(|kept| kept.get_value::<u32, _>("MaxCapacity").ok()) {
            return Some(u64::from(megabytes) << 20);
        }
        // Written down only once the bin of that disk was used or looked at.
        // SAFETY: the text ends with a zero and outlives the call; the two places not wanted may be null.
        let told = unsafe { GetDiskFreeSpaceExW(root.as_ptr(), std::ptr::null_mut(), &mut whole, std::ptr::null_mut()) } != 0;
        told.then(|| usual(whole))
    }

    /// What Windows gives the bin of a disk of this size until the user says otherwise: a tenth of the
    /// first 40 GB and a twentieth of the rest.
    pub fn usual(disk: u64) -> u64 {
        let first = disk.min(40 << 30);
        first / 10 + (disk - first) / 20
    }

    /// The top of the disk a path is on.
    pub fn root_of(path: &Path) -> Option<String> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut root = [0u16; 1024];
        // SAFETY: the text ends with a zero, the place is as long as it is said to be, and both outlive the call.
        let told = unsafe { GetVolumePathNameW(wide.as_ptr(), root.as_mut_ptr(), 1024) } != 0;
        told.then(|| String::from_utf16_lossy(&root[..root.iter().position(|unit| *unit == 0).unwrap_or(0)]))
    }

    /// One thing in a bin: the path it had, in small letters, when it went, the file and the note of it.
    struct Binned {
        from: String,
        at: u64,
        kept: PathBuf,
        note: PathBuf,
    }

    /// The disk's bin is a folder: `$Recycle.Bin\<user>\$Rxxxxxx.ext` is the file and `$Ixxxxxx.ext`
    /// the note of it. What is noted there and lies there yet; that of other users cannot be read.
    fn lying(root: &str) -> Vec<Binned> {
        let users = std::fs::read_dir(Path::new(root).join("$Recycle.Bin")).into_iter().flatten().flatten();
        users.filter_map(|user| std::fs::read_dir(user.path()).ok()).flatten().flatten().filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let rest = name.strip_prefix("$I")?;
            let (from, at) = std::fs::read(entry.path()).ok().and_then(|note| told(&note))?;
            let kept = entry.path().with_file_name(format!("$R{rest}"));
            kept.exists().then(|| Binned { from: from.to_lowercase(), at, kept, note: entry.path() })
        }).collect()
    }

    /// A path as the bin notes it, in small letters, and a time as it does. The clock of the file
    /// system may stand a little behind.
    fn noted(path: &Path, at: std::time::SystemTime) -> (String, u64) {
        let at = at.duration_since(std::time::SystemTime::UNIX_EPOCH).map_or(0, |at| at.as_nanos() as u64 / 100 + TO_1970).saturating_sub(20_000_000);
        (path.to_string_lossy().replace('/', "\\").to_lowercase(), at)
    }

    pub fn still_there(gone: &[(PathBuf, u64, std::time::SystemTime)]) -> u64 {
        let Some(root) = gone.first().and_then(|(path, ..)| root_of(path)) else { return 0 };
        let mut all: std::collections::HashMap<String, Vec<u64>> = std::collections::HashMap::new();
        lying(&root).into_iter().for_each(|one| all.entry(one.from).or_default().push(one.at));
        gone.iter().filter(|(path, _, at)| {
            let (from, since) = noted(path, *at);
            // Each note stands for one deletion: a file deleted twice lies there twice.
            all.get_mut(&from).and_then(|times| times.iter().position(|at| *at >= since).map(|found| times.swap_remove(found))).is_some()
        }).map(|one| one.1).sum()
    }

    /// 1601, where Windows counts its hundreds of nanoseconds from, to 1970.
    const TO_1970: u64 = 116_444_736_000_000_000;

    /// What the bin's own note of a deletion (`$I…`) says: the path the file had, and when it went.
    /// 28 bytes and the path as Windows 10 writes it, 24 and 260 letters before that.
    pub fn told(note: &[u8]) -> Option<(String, u64)> {
        let number = |at: usize| note.get(at..at + 8).and_then(|bytes| bytes.try_into().ok()).map(u64::from_le_bytes);
        let from = match number(0)? {
            1 => 24,
            2 => 28,
            _ => return None,
        };
        let units: Vec<u16> = note.get(from..)?.as_chunks::<2>().0.iter().map(|two| u16::from_le_bytes(*two)).take_while(|unit| *unit != 0).collect();
        Some((String::from_utf16(&units).ok()?, number(16)?))
    }

    /// The newest of this path deleted since then is renamed back, as Explorer does.
    pub fn bring_back(path: &Path, since: std::time::SystemTime) -> bool {
        let Some(root) = root_of(path) else { return false };
        let (wanted, since) = noted(path, since);
        let found = lying(&root).into_iter().filter(|one| one.from == wanted && one.at >= since && one.kept.is_file()).max_by_key(|one| one.at);
        let Some(found) = found else { return false };
        let back = std::fs::rename(found.kept, path).is_ok();
        if back {
            let _ = std::fs::remove_file(found.note);
        }
        back
    }

    /// Whole paths only: the shell takes no `\\?\` and no part of a path.
    pub fn recycle(paths: &[PathBuf]) {
        let mut list: Vec<u16> = Vec::new();
        for path in paths.iter().filter(|path| path.is_absolute()) {
            let text: Vec<u16> = path.as_os_str().encode_wide().map(|unit| if unit == u16::from(b'/') { u16::from(b'\\') } else { unit }).collect();
            let verbatim: Vec<u16> = r"\\?\".encode_utf16().collect();
            list.extend(text.strip_prefix(verbatim.as_slice()).unwrap_or(&text));
            list.push(0);
        }
        if list.is_empty() {
            return;
        }
        list.push(0);
        let mut operation = FileOperation {
            window: std::ptr::null_mut(), what: DELETE, from: list.as_ptr(), to: std::ptr::null(), flags: FLAGS,
            aborted: 0, names: std::ptr::null_mut(), title: std::ptr::null(),
        };
        // SAFETY: the list ends with two zeros and outlives the call; every other pointer may be null.
        unsafe { SHFileOperationW(&mut operation) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [MODEL-053] A file on the network has no bin; an ordinary small one is taken by the disk's own.
    #[cfg(windows)]
    #[test]
    fn a_disk_without_a_bin_takes_nothing() {
        assert_eq!(shell::room(Path::new(r"\\127.0.0.1\none\a.safetensors")), Some(0));
        assert_ne!(shell::room(&std::env::temp_dir()), Some(0));
    }

    /// [MODEL-100] Where Windows has not written down yet what the bin of a disk takes.
    #[cfg(windows)]
    #[test]
    fn what_a_bin_takes_until_it_is_written_down() {
        for (disk, megabytes) in [(812_418_854_912, 40787), (1_000_186_310_656, 49740), (1_187_752_439_808, 58684), (10 << 30, 1024)] {
            assert_eq!(shell::usual(disk) >> 20, megabytes);
        }
    }

    /// [MODEL-101] What was put into the bin a moment ago is known to lie there, until it is brought back.
    #[cfg(windows)]
    #[test]
    fn what_lies_in_the_bin_yet_is_told() {
        let folder = std::env::temp_dir().join(format!("nyxd-lying-{}", crate::new_id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = crate::models::realpath(&folder).unwrap().join("лежит.safetensors");
        let one = std::slice::from_ref(&path);
        std::fs::write(&path, b"seven b").unwrap();
        if takes(one) {
            let began = SystemTime::now();
            let gone = [(path.clone(), 7, began)];
            assert_eq!(shell::still_there(&gone), 0);
            assert!(delete(one, true).is_empty());
            assert_eq!(shell::still_there(&gone), 7);
            assert_eq!(shell::still_there(&[gone[0].clone(), gone[0].clone()]), 7, "one note is one deletion");
            assert!(lately().iter().any(|one| one.path == path && one.bytes == 7));
            assert!(bring_back(one, began).is_empty());
            assert_eq!(shell::still_there(&gone), 0);
            assert!(!lately().iter().any(|one| one.path == path));
        }
        std::fs::remove_dir_all(folder).unwrap();
    }

    /// [MODEL-057] The bin's note of a file, as Windows 10 and as the ones before it write it.
    #[cfg(windows)]
    #[test]
    fn the_note_of_the_bin_is_read() {
        let path = "D:\\models\\б 模型.safetensors";
        let text: Vec<u8> = path.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
        let mut note = [2u64.to_le_bytes(), 7u64.to_le_bytes(), 99u64.to_le_bytes()].concat();
        note.extend((path.encode_utf16().count() as u32 + 1).to_le_bytes());
        note.extend(&text);
        assert_eq!(shell::told(&note), Some((path.to_string(), 99)));
        let mut old = [1u64.to_le_bytes(), 7u64.to_le_bytes(), 98u64.to_le_bytes()].concat();
        old.extend(&text);
        old.resize(24 + 520, 0);
        assert_eq!(shell::told(&old), Some((path.to_string(), 98)));
        for broken in [&note[..20], &[], &[9; 40][..]] {
            assert_eq!(shell::told(broken), None);
        }
    }

    /// [MODEL-058] A file of the bin comes back whole, and nothing is written over: neither one that
    /// has the name since, nor is an older deletion taken for this one.
    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn a_file_comes_back_from_the_bin() {
        let folder = std::env::temp_dir().join(format!("nyxd-back-{}", crate::new_id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = crate::models::realpath(&folder).unwrap().join("назад 1.safetensors");
        let one = std::slice::from_ref(&path);
        std::fs::write(&path, b"first").unwrap();
        if takes(std::slice::from_ref(&path)) {
            let began = std::time::SystemTime::now();
            assert!(delete(one, true).is_empty());
            std::fs::write(&path, b"second").unwrap();
            assert_eq!(bring_back(one, began), one);
            assert_eq!(std::fs::read(&path).unwrap(), b"second");
            std::fs::remove_file(&path).unwrap();
            assert_eq!(bring_back(one, began + std::time::Duration::from_secs(60)), one);
            assert!(bring_back(one, began).is_empty());
            assert_eq!(std::fs::read(&path).unwrap(), b"first");
        }
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn files_go_and_those_held_are_named() {
        let folder = std::env::temp_dir().join(format!("nyxd-recycle-{}", crate::new_id()));
        std::fs::create_dir_all(&folder).unwrap();
        let paths: Vec<PathBuf> = ["a.txt", "б в.txt"].iter().map(|name| folder.join(name)).collect();
        for path in &paths {
            std::fs::write(path, b"x").unwrap();
        }
        assert!(delete(&paths, false).is_empty());
        assert!(paths.iter().all(|path| !path.exists()));
        assert!(delete(&paths, false).is_empty(), "what is gone already is no failure");
        // A folder is no file: it stays and is named.
        assert_eq!(delete(std::slice::from_ref(&folder), false), vec![folder.clone()]);
        // A folder asked for as one goes whole.
        std::fs::write(folder.join("page.txt"), b"x").unwrap();
        assert!(delete_folder(&folder, false));
        assert!(!folder.exists());
        assert!(delete_folder(&folder, false), "what is gone already is no failure");
    }
}
