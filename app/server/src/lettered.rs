//! What is lettered on a picture of the library: its texts, places, drawn areas and look, as the
//! page of Letter holds them. Kept beside the picture, `images/<id>.letter.json`, so that it is
//! deleted, brought back and moved together with it (library/adding.rs, `files_of`).

use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::py;

/// The most one picture's lettering takes: thousands of strokes of the brush are a few MB.
pub const LARGEST: usize = 32 * 1024 * 1024;

pub fn file(folder: &Path, id: &str) -> PathBuf {
    folder.join("images").join(format!("{id}.letter.json"))
}

/// Where a file that could not be read is set aside.
pub fn damaged_file(folder: &Path, id: &str) -> PathBuf {
    folder.join("images").join(format!("{id}.letter-damaged.json"))
}

/// Whether something is lettered on the picture, readable or not.
pub fn there(folder: &Path, id: &str) -> bool {
    file(folder, id).is_file() || damaged_file(folder, id).is_file()
}

/// The file is there and nothing could be had from it.
#[derive(Debug, PartialEq)]
pub enum Unread {
    /// What is in it is no lettering.
    Damaged,
    /// Another program holds it, or the disk did not answer: what is in it may be whole.
    Held,
}

/// What is kept for the picture, None when nothing is. A file that is held (a backup, a virus
/// scanner) is mostly free a moment later: it is asked for again before it is given up.
pub fn read(folder: &Path, id: &str) -> Result<Option<Map<String, Value>>, Unread> {
    let place = file(folder, id);
    let mut waits = [50, 150, 400].into_iter();
    loop {
        match std::fs::read(&place) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => match waits.next() {
                Some(wait) => std::thread::sleep(std::time::Duration::from_millis(wait)),
                None => return Err(Unread::Held),
            },
            Ok(bytes) => {
                return match serde_json::from_slice(&bytes) {
                    Ok(Value::Object(kept)) => Ok(Some(kept)),
                    _ => Err(Unread::Damaged),
                }
            }
        }
    }
}

fn age(kept: &Map<String, Value>) -> f64 {
    kept.get("at").and_then(Value::as_f64).unwrap_or(0.0)
}

/// Keeps `kept` for the picture, None to keep nothing. What was written later than `at` stays: the
/// page hands over what a browser held for long. A damaged file gives way, set aside; one that is held
/// stays. `mine`: the copies the window that asks has read or sent, by their `at`. Another one there is
/// another window's: it stays, and the answer is false.
pub fn keep(folder: &Path, id: &str, at: f64, kept: Option<&Map<String, Value>>, mine: Option<&[f64]>) -> std::io::Result<bool> {
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let place = file(folder, id);
    match read(folder, id) {
        Ok(Some(there)) if mine.is_some_and(|mine| !mine.contains(&age(&there))) => return Ok(false),
        Ok(Some(there)) if age(&there) > at => return Ok(true),
        Err(Unread::Held) => return Err(std::io::ErrorKind::ResourceBusy.into()),
        Err(Unread::Damaged) => std::fs::rename(&place, damaged_file(folder, id))?,
        _ => {}
    }
    match kept {
        Some(kept) => py::write_whole(&place, &Value::Object(kept.clone()).to_string())?,
        None => match std::fs::remove_file(&place) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
            _ => {}
        },
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn what_is_newer_stays_and_a_damaged_file_is_set_aside() {
        let root = std::env::temp_dir().join(format!("nyxd-lettered-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let one = |at: i64, text: &str| json!({"at": at, "text": text}).as_object().unwrap().clone();
        assert_eq!(read(&root, "a"), Ok(None));
        keep(&root, "a", 5.0, None, None).unwrap(); // nothing there: nothing to do
        keep(&root, "a", 5.0, Some(&one(5, "five")), None).unwrap();
        keep(&root, "a", 3.0, Some(&one(3, "three")), None).unwrap();
        keep(&root, "a", 3.0, None, None).unwrap();
        assert_eq!(read(&root, "a").unwrap().unwrap()["text"], "five");
        keep(&root, "a", 5.0, Some(&one(5, "again")), None).unwrap();
        assert_eq!(read(&root, "a").unwrap().unwrap()["text"], "again");
        std::fs::write(file(&root, "a"), "{\"at\": 9, \"te").unwrap();
        assert_eq!(read(&root, "a"), Err(Unread::Damaged));
        keep(&root, "a", 6.0, Some(&one(6, "six")), None).unwrap();
        assert_eq!(read(&root, "a").unwrap().unwrap()["text"], "six");
        assert!(root.join("images").join("a.letter-damaged.json").is_file());
        keep(&root, "a", 7.0, None, None).unwrap();
        assert_eq!(read(&root, "a"), Ok(None));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// [LETTER-052] What another window kept is not written over, nor taken away; what this window sent itself is.
    #[test]
    fn what_another_window_kept_stays() {
        let root = std::env::temp_dir().join(format!("nyxd-lettered-two-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let one = |at: i64, text: &str| json!({"at": at, "text": text}).as_object().unwrap().clone();
        let there = || read(&root, "a").unwrap().map(|kept| kept["text"].clone());
        assert!(keep(&root, "a", 5.0, Some(&one(5, "ten bubbles")), Some(&[])).unwrap()); // nothing was there
        assert!(!keep(&root, "a", 9.0, Some(&one(9, "one bubble")), Some(&[0.0, 9.0])).unwrap());
        assert!(!keep(&root, "a", 9.0, None, Some(&[0.0])).unwrap());
        assert!(!keep(&root, "a", 3.0, Some(&one(3, "older")), Some(&[])).unwrap(), "an older one is told too");
        assert_eq!(there(), Some(json!("ten bubbles")));
        assert!(keep(&root, "a", 9.0, Some(&one(9, "eleven")), Some(&[5.0, 9.0])).unwrap());
        assert!(keep(&root, "a", 9.0, Some(&one(9, "eleven")), Some(&[5.0, 9.0])).unwrap(), "sent again, as its answer was lost");
        assert!(keep(&root, "a", 7.0, Some(&one(7, "late")), Some(&[5.0, 7.0, 9.0])).unwrap());
        assert_eq!(there(), Some(json!("eleven")), "its own newer one stays");
        assert!(keep(&root, "a", 12.0, None, Some(&[9.0])).unwrap());
        assert_eq!(there(), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// [LETTER-053] A file another program holds is whole: it is not called damaged, nor put aside.
    #[cfg(windows)]
    #[test]
    fn a_file_that_is_held_is_not_damaged() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = std::env::temp_dir().join(format!("nyxd-lettered-held-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let kept = json!({"at": 5, "text": "five"}).as_object().unwrap().clone();
        keep(&root, "a", 5.0, Some(&kept), None).unwrap();
        let hold = || std::fs::OpenOptions::new().read(true).share_mode(0).open(file(&root, "a")).unwrap();
        let held = hold();
        assert_eq!(read(&root, "a"), Err(Unread::Held));
        assert!(keep(&root, "a", 6.0, Some(&kept), None).is_err());
        assert!(!root.join("images").join("a.letter-damaged.json").exists());
        drop(held);
        // Held for a moment only: it is waited for.
        let held = hold();
        let freed = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(100));
            drop(held);
        });
        assert_eq!(read(&root, "a").unwrap().unwrap()["text"], "five");
        freed.join().unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }
}
