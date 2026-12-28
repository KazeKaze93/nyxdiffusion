//! Deleting what the user made or keeps: into the Recycle Bin of Windows, from where it can be had
//! back. What does not fit there, and everything on another system, goes for good.

use std::path::{Path, PathBuf};

/// Whether deleted files go to a bin here. NYXD_NO_BIN: the tests leave nothing in the user's.
pub fn there() -> bool {
    stand_in().is_some() || (cfg!(windows) && std::env::var_os("NYXD_NO_BIN").is_none())
}

/// A folder in the bin's place (tests).
fn stand_in() -> Option<PathBuf> {
    std::env::var_os("NYXD_BIN").filter(|given| !given.is_empty()).map(PathBuf::from)
}

/// Whether the bin takes this file: one that is too large for it, or on a disk without a bin (a stick,
/// the network), would be deleted for good.
pub fn takes(path: &Path) -> bool {
    there() && (stand_in().is_some() || std::fs::metadata(path).is_ok_and(|about| room(path).is_none_or(|most| about.len() < most)))
}

#[cfg(windows)]
use shell::room;

#[cfg(not(windows))]
fn room(_: &Path) -> Option<u64> {
    Some(0)
}

/// Delete files, into the bin with `bin`; those that could not be (a program holds them) are given
/// back.
pub fn delete(paths: &[PathBuf], bin: bool) -> Vec<PathBuf> {
    if let Some(folder) = stand_in().filter(|_| bin) {
        let _ = std::fs::create_dir_all(&folder);
        for path in paths {
            let _ = std::fs::rename(path, folder.join(path.file_name().unwrap_or_default()));
        }
    } else if bin {
        #[cfg(windows)]
        // In parts, so that one file that is held does not stop all the rest.
        for part in paths.chunks(64) {
            shell::recycle(part);
        }
    } else {
        for path in paths {
            // A folder whole (a comic); a link to one is a file here, and what it leads to stays.
            let folder = std::fs::symlink_metadata(path).is_ok_and(|about| about.is_dir());
            let _ = if folder { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) };
        }
    }
    paths.iter().filter(|path| is_there(path)).cloned().collect()
}

fn is_there(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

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
        std::fs::remove_dir_all(folder).unwrap();
    }
}
