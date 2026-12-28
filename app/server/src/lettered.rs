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

/// The file is there and cannot be read.
#[derive(Debug, PartialEq)]
pub struct Damaged;

/// What is kept for the picture, None when nothing is. An error when there is a file that cannot be read.
pub fn read(folder: &Path, id: &str) -> Result<Option<Map<String, Value>>, Damaged> {
    match std::fs::read(file(folder, id)) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(Damaged),
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(Value::Object(kept)) => Ok(Some(kept)),
            _ => Err(Damaged),
        },
    }
}

fn age(kept: &Map<String, Value>) -> f64 {
    kept.get("at").and_then(Value::as_f64).unwrap_or(0.0)
}

/// Keeps `kept` for the picture, None to keep nothing. What was written later than `at` stays: the
/// page hands over what a browser held for long. A file that cannot be read gives way, set aside.
pub fn keep(folder: &Path, id: &str, at: f64, kept: Option<&Map<String, Value>>) -> std::io::Result<()> {
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let place = file(folder, id);
    match read(folder, id) {
        Ok(Some(there)) if age(&there) > at => return Ok(()),
        Err(Damaged) => std::fs::rename(&place, damaged_file(folder, id))?,
        _ => {}
    }
    match kept {
        Some(kept) => py::write_whole(&place, &Value::Object(kept.clone()).to_string()),
        None => match std::fs::remove_file(&place) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        },
    }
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
        keep(&root, "a", 5.0, None).unwrap(); // nothing there: nothing to do
        keep(&root, "a", 5.0, Some(&one(5, "five"))).unwrap();
        keep(&root, "a", 3.0, Some(&one(3, "three"))).unwrap();
        keep(&root, "a", 3.0, None).unwrap();
        assert_eq!(read(&root, "a").unwrap().unwrap()["text"], "five");
        keep(&root, "a", 5.0, Some(&one(5, "again"))).unwrap();
        assert_eq!(read(&root, "a").unwrap().unwrap()["text"], "again");
        std::fs::write(file(&root, "a"), "{\"at\": 9, \"te").unwrap();
        assert_eq!(read(&root, "a"), Err(Damaged));
        keep(&root, "a", 6.0, Some(&one(6, "six"))).unwrap();
        assert_eq!(read(&root, "a").unwrap().unwrap()["text"], "six");
        assert!(root.join("images").join("a.letter-damaged.json").is_file());
        keep(&root, "a", 7.0, None).unwrap();
        assert_eq!(read(&root, "a"), Ok(None));
        let _ = std::fs::remove_dir_all(&root);
    }
}
