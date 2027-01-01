//! settings.json of the data folder: the last request of a sheet and, under "finish", the last
//! way of finishing. The engine writes the request (Works._remember) when a sheet starts and
//! the way of finishing when a finish starts; the server writes the way of finishing the
//! finishing panel has now (POST /finish/settings). Both hold settings.json.lock while they read
//! and write it, so that neither puts back what the other has just changed.
//!
//! The file is written as the engine writes it (`json.dumps(saved, ensure_ascii=False,
//! indent=2)`), and read as it reads it: one that is not a JSON object is taken as empty.
//! tests/test_settings_rust.py holds the two to one file.

use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{Map, Value};

use crate::lockfile::Held;
use crate::py;

pub const FILE: &str = "settings.json";

pub struct Settings {
    data: PathBuf,
    lock: Mutex<()>,
}

impl Settings {
    pub fn new(data: PathBuf) -> Settings {
        Settings { data, lock: Mutex::new(()) }
    }

    fn path(&self) -> PathBuf {
        self.data.join(FILE)
    }

    /// What is kept: `Works._saved`.
    pub fn saved(&self) -> Map<String, Value> {
        self.to_change().unwrap_or_default()
    }

    /// The same for who writes it again: an error while the file cannot be read.
    fn to_change(&self) -> std::io::Result<Map<String, Value>> {
        Ok(match py::read_kept(&self.path())? {
            Some(Value::Object(saved)) => saved,
            _ => Map::new(),
        })
    }

    /// Keep a way of finishing, the request as it was: `Works._remember(finish=how)`. A file that
    /// cannot be written, or read before that, is let be, as the engine lets it be.
    pub fn remember_finish(&self, how: Value) {
        let _inside = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut lock = self.path().into_os_string();
        lock.push(".lock");
        let held = Held::take(PathBuf::from(lock));
        let Ok(mut saved) = self.to_change() else { return };
        saved.insert("finish".into(), how);
        let _ = held.write(&self.path(), &py::dumps(&Value::Object(saved)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("nyxd-settings-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).expect("a temporary folder");
        folder
    }

    #[test]
    fn the_request_stays_and_finish_keeps_its_place() {
        let data = folder("place");
        std::fs::write(data.join(FILE), "{\"finish\": {\"scale\": 2.0}, \"prompt\": \"a cat\"}").expect("written");
        let settings = Settings::new(data.clone());
        settings.remember_finish(json!({"scale": 1.5}));
        let saved = settings.saved();
        assert_eq!(saved.keys().collect::<Vec<_>>(), ["finish", "prompt"]);
        assert_eq!(saved["finish"], json!({"scale": 1.5}));
        assert!(!data.join("settings.json.lock").exists(), "the lock is let go");
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn a_file_that_is_no_object_is_empty() {
        let data = folder("empty");
        let settings = Settings::new(data.clone());
        assert!(settings.saved().is_empty(), "no file");
        for text in ["[1]", "", "\u{feff}{}", "{\"a\": NaN}", "not json"] {
            std::fs::write(data.join(FILE), text).expect("written");
            assert!(settings.saved().is_empty(), "{text}");
        }
        std::fs::write(data.join(FILE), [0x7b, 0xff, 0x7d]).expect("written");
        assert!(settings.saved().is_empty(), "not UTF-8");
        let _ = std::fs::remove_dir_all(&data);
    }
}
