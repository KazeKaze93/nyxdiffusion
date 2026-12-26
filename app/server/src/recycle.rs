//! Deleting what the user made or keeps: into the Recycle Bin of Windows, from where it can be had
//! back. What does not fit there, and everything on another system, goes for good.

use std::path::{Path, PathBuf};

/// Whether deleted files go to a bin here. NYXD_NO_BIN: the tests leave nothing in the user's.
pub fn there() -> bool {
    cfg!(windows) && std::env::var_os("NYXD_NO_BIN").is_none()
}

/// Delete files, into the bin with `bin`; those that could not be (a program holds them) are given
/// back.
pub fn delete(paths: &[PathBuf], bin: bool) -> Vec<PathBuf> {
    if bin {
        #[cfg(windows)]
        // In parts, so that one file that is held does not stop all the rest.
        for part in paths.chunks(64) {
            shell::recycle(part);
        }
    } else {
        for path in paths {
            let _ = std::fs::remove_file(path);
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
    use std::path::PathBuf;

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
