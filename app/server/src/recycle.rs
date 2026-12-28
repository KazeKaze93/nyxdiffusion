//! Deleting what the user made or keeps: into the Recycle Bin of Windows or the trash of a Linux
//! desktop, from where it can be had back. What does not fit there, and everything on a Mac, goes for good.

use std::path::{Path, PathBuf};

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

/// Whether the bin takes these files, all of one disk: more than there is room for in it, or files on
/// a disk without a bin (a stick, the network), would be deleted for good.
pub fn takes(paths: &[PathBuf]) -> bool {
    let Some(first) = paths.first() else { return true };
    if !there() {
        return false;
    }
    let most = if stand_in().is_some() { std::env::var("NYXD_BIN_ROOM").ok().and_then(|most| most.parse().ok()) } else { room(first) };
    most.is_none_or(|most| paths.iter().filter_map(|path| std::fs::metadata(path).ok()).map(|about| about.len()).sum::<u64>() < most)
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
    if let Some(folder) = stand_in().filter(|_| bin) {
        let _ = std::fs::create_dir_all(&folder);
        for path in paths {
            let place = folder.join(path.file_name().unwrap_or_default());
            if place.is_dir() {
                // An older folder of that name (a comic) makes room: the bin takes both.
                let _ = std::fs::rename(&place, folder.join(crate::new_id()));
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
    paths.iter().filter(|path| is_there(path) || !came_back(path, since)).cloned().collect()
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
    }
    const FIXED: u32 = 3;

    /// The most bytes the bin of a file's disk takes: 0 for a disk without one, None where that is not told.
    pub fn room(path: &Path) -> Option<u64> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let (mut root, mut name) = ([0u16; 1024], [0u16; 64]);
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
        let kept = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey(key).ok()?;
        if kept.get_value::<u32, _>("NukeOnDelete").is_ok_and(|on| on != 0) {
            return Some(0);
        }
        kept.get_value::<u32, _>("MaxCapacity").ok().map(|megabytes| u64::from(megabytes) << 20)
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

    /// The disk's bin is a folder: `$Recycle.Bin\<user>\$Rxxxxxx.ext` is the file and `$Ixxxxxx.ext`
    /// the note of it. The newest of this path deleted since then is renamed back, as Explorer does.
    pub fn bring_back(path: &Path, since: std::time::SystemTime) -> bool {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut root = [0u16; 1024];
        // SAFETY: the text ends with a zero, the place is as long as it is said to be, and both outlive the call.
        if unsafe { GetVolumePathNameW(wide.as_ptr(), root.as_mut_ptr(), 1024) } == 0 {
            return false;
        }
        let root = String::from_utf16_lossy(&root[..root.iter().position(|unit| *unit == 0).unwrap_or(0)]);
        // The clock of the file system may stand a little behind.
        let since = since.duration_since(std::time::SystemTime::UNIX_EPOCH).map_or(0, |since| since.as_nanos() as u64 / 100 + TO_1970).saturating_sub(20_000_000);
        let wanted = path.to_string_lossy().replace('/', "\\").to_lowercase();
        // Those of other users of the machine cannot be read.
        let users = std::fs::read_dir(Path::new(&root).join("$Recycle.Bin")).into_iter().flatten().flatten();
        let mut found: Option<(u64, PathBuf, PathBuf)> = None;
        for entry in users.filter_map(|user| std::fs::read_dir(user.path()).ok()).flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(rest) = name.strip_prefix("$I") else { continue };
            let Some((from, at)) = std::fs::read(entry.path()).ok().and_then(|note| told(&note)) else { continue };
            let kept = entry.path().with_file_name(format!("$R{rest}"));
            if from.to_lowercase() == wanted && at >= since && kept.is_file() && found.as_ref().is_none_or(|(before, ..)| at > *before) {
                found = Some((at, kept, entry.path()));
            }
        }
        let Some((_, kept, note)) = found else { return false };
        let back = std::fs::rename(kept, path).is_ok();
        if back {
            let _ = std::fs::remove_file(note);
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
