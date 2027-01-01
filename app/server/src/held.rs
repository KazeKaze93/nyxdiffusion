//! Model files that are about to be deleted, and who holds them. Windows puts no file into the Recycle
//! Bin while it is mapped, and the weights of a model stay a map of their file for as long as the engine
//! keeps them: the engine and the reading of hashes let go of the file first (`LetGo`), then it goes.
//! Where it still does not, the program that holds it is named.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::{py, recycle};

/// Has this program let go of these files; gives the numbers of its own processes that could hold one.
/// Waits for the engine: never called on the server's own threads, only where files are worked with.
pub type LetGo = Arc<dyn Fn(&[PathBuf]) -> Vec<u32> + Send + Sync>;

/// Nobody to ask: a server without an engine.
pub fn nobody() -> LetGo {
    Arc::new(|_| vec![std::process::id()])
}

/// Windows gives a file back a little after the last who had it.
const TRIES: u32 = 6;
const BETWEEN: Duration = Duration::from_millis(250);

/// `recycle::delete`, asked again for a moment where something is held. What was let go of is the caller's.
pub fn delete(paths: &[PathBuf], bin: bool) -> Vec<PathBuf> {
    let mut left = recycle::delete(paths, bin);
    for _ in 1..TRIES {
        if left.is_empty() {
            break;
        }
        std::thread::sleep(BETWEEN);
        left = recycle::delete(&left, bin);
    }
    left
}

/// The programs that hold one of these files, by the names Windows shows; `own`: the processes of this
/// one, told by "NyxDiffusion". Empty where that is not known.
pub fn holders(paths: &[PathBuf], own: &[u32]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for (process, name) in of_windows(paths) {
        let name = if own.contains(&process) { "NyxDiffusion".to_string() } else { name };
        if !name.is_empty() && !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// What is said of files nothing of which could be deleted.
pub fn not_deleted(paths: &[PathBuf], own: &[u32]) -> (u16, Value) {
    let by = holders(paths, own);
    match by.iter().find(|name| *name != "NyxDiffusion") {
        Some(_) => (409, json!({"error": format!("Nothing was deleted. These programs use the file: {}. Close them and try again.", by.join(", "))})),
        None if !by.is_empty() => (409, json!({"error": "Nothing was deleted: the work in progress still uses the file. Try again when it ends."})),
        None => py::not_deleted(),
    }
}

#[cfg(not(windows))]
fn of_windows(_: &[PathBuf]) -> Vec<(u32, String)> {
    Vec::new()
}

/// Windows' Restart Manager, which installers ask who has a file open.
#[cfg(windows)]
fn of_windows(paths: &[PathBuf]) -> Vec<(u32, String)> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::RestartManager::{RmEndSession, RmGetList, RmRegisterResources, RmStartSession, CCH_RM_SESSION_KEY, RM_PROCESS_INFO};
    const MORE: u32 = 234; // ERROR_MORE_DATA

    let wide: Vec<Vec<u16>> = paths.iter().map(|path: &PathBuf| path.as_os_str().encode_wide().chain(std::iter::once(0)).collect()).collect();
    let files: Vec<*const u16> = wide.iter().map(|one| one.as_ptr()).collect();
    let mut session = 0u32;
    let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
    // SAFETY: the key has the room the call wants, each path ends with a zero, and all outlive the session.
    unsafe {
        if RmStartSession(&mut session, 0, key.as_mut_ptr()) != 0 {
            return Vec::new();
        }
        let mut found: Vec<RM_PROCESS_INFO> = Vec::new();
        if RmRegisterResources(session, files.len() as u32, files.as_ptr(), 0, std::ptr::null(), 0, std::ptr::null()) == 0 {
            // How many there are is told by the first call; one that starts in between makes it ask once more.
            for _ in 0..4 {
                let (mut needed, mut count, mut why) = (0u32, found.len() as u32, 0u32);
                let answer = RmGetList(session, &mut needed, &mut count, found.as_mut_ptr(), &mut why);
                if answer == MORE {
                    found.resize_with(needed as usize + 2, || std::mem::zeroed());
                    continue;
                }
                found.truncate(if answer == 0 { count as usize } else { 0 });
                break;
            }
        }
        RmEndSession(session);
        found.iter().map(|one| {
            let name = &one.strAppName;
            (one.Process.dwProcessId, String::from_utf16_lossy(&name[..name.iter().position(|unit| *unit == 0).unwrap_or(name.len())]))
        }).collect()
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// [MODEL-272] A file a program holds is told by that program, and this one by its own name.
    #[test]
    fn who_holds_a_file_is_named() {
        use std::os::windows::fs::OpenOptionsExt;
        let folder = crate::tests::scratch("held");
        let file = folder.join("model.safetensors");
        std::fs::write(&file, b"weights").unwrap();
        assert_eq!(holders(std::slice::from_ref(&file), &[]), Vec::<String>::new());
        let open = std::fs::OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();
        assert_eq!(holders(std::slice::from_ref(&file), &[std::process::id()]), ["NyxDiffusion"]);
        let named = holders(std::slice::from_ref(&file), &[]);
        assert!(named.len() == 1 && named[0] != "NyxDiffusion", "{named:?}");
        assert!(not_deleted(std::slice::from_ref(&file), &[]).1["error"].as_str().unwrap().contains(&named[0]));
        // Let go of while it is tried: it goes.
        let late = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            drop(open);
        });
        assert!(delete(std::slice::from_ref(&file), false).is_empty());
        late.join().unwrap();
        assert!(!file.exists());
    }
}
