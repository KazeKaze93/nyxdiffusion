//! page.json of the data folder: what the page keeps in its browser (theme, scale, the start's
//! look, the session, results taken off the screen), kept beside the library too. The browser's
//! own base lies in a profile of Windows' that can be lost or fall apart without the program
//! knowing; a page that finds its own copy missing or older takes this one
//! (ui/src/lib/pageSettings.ts). `rev` grows with each write and says which copy is newer.

use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::lockfile::Held;
use crate::py;

pub const FILE: &str = "page.json";
/// Only the page's own keys, and no more than a browser would hold.
const PREFIX: &str = "nyxdiffusion.";
pub const LARGEST: usize = 6 * 1024 * 1024;

pub struct PageSettings {
    path: PathBuf,
    lock: Mutex<()>,
}

impl PageSettings {
    pub fn new(data: PathBuf) -> PageSettings {
        PageSettings { path: data.join(FILE), lock: Mutex::new(()) }
    }

    /// (rev, values). A file that is not there is (0, nothing). One that cannot be read is put
    /// beside, so that the next write does not take away what a person could still save from it.
    fn read(&self) -> std::io::Result<(u64, Map<String, Value>)> {
        let raw = match std::fs::read(&self.path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok((0, Map::new())),
            Err(error) => return Err(error),
        };
        if let Ok(Value::Object(mut whole)) = serde_json::from_slice::<Value>(&raw) {
            if let (Some(rev), Some(Value::Object(values))) = (whole.get("rev").and_then(Value::as_u64), whole.remove("values")) {
                return Ok((rev, values));
            }
        }
        eprintln!("page.json is damaged; it is kept as page.json.damaged");
        std::fs::rename(&self.path, self.path.with_extension("json.damaged"))?;
        Ok((0, Map::new()))
    }

    pub fn answer(&self) -> (u16, Value) {
        let _inside = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match self.read() {
            Ok((rev, values)) => (200, json!({"rev": rev, "values": values})),
            Err(_) => (500, json!({"error": "The page's settings could not be read."})),
        }
    }

    /// `changes`: a text for a key, or null to take it away. `rev`: the newest the page knows of;
    /// the answer's is always above it, also when the file was lost in between.
    pub fn answer_change(&self, body: &Map<String, Value>) -> (u16, Value) {
        let Some(Value::Object(changes)) = body.get("changes") else {
            return (400, json!({"error": "There is nothing to keep."}));
        };
        if changes.iter().any(|(key, value)| !key.starts_with(PREFIX) || !(value.is_string() || value.is_null())) {
            return (400, json!({"error": "That is not a setting of the page."}));
        }
        let _inside = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut lock = self.path.clone().into_os_string();
        lock.push(".lock");
        let _held = Held::take(PathBuf::from(lock));
        let kept = self.read().and_then(|(rev, mut values)| {
            for (key, value) in changes {
                if value.is_null() {
                    values.remove(key);
                } else {
                    values.insert(key.clone(), value.clone());
                }
            }
            let rev = rev.max(body.get("rev").and_then(Value::as_u64).unwrap_or(0)) + 1;
            py::write_whole(&self.path, &py::dumps(&json!({"rev": rev, "values": values}))).map(|_| rev)
        });
        match kept {
            Ok(rev) => (200, json!({"rev": rev})),
            Err(_) => (500, json!({"error": "The page's settings could not be saved. Check that the library folder can be written to."})),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(settings: &PageSettings, body: Value) -> (u16, Value) {
        settings.answer_change(body.as_object().unwrap())
    }

    /// [STORAGE-005] The page's settings outlive the browser's own base.
    #[test]
    fn kept_changed_taken_away_and_a_damaged_file_put_beside() {
        let folder = std::env::temp_dir().join(format!("nyxd-page-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        let settings = PageSettings::new(folder.clone());
        assert_eq!(settings.answer().1, json!({"rev": 0, "values": {}}));
        assert_eq!(change(&settings, json!({"rev": 0, "changes": {"nyxdiffusion.splash": "ring", "nyxdiffusion.session": "{\"prompt\":\"море\\nволна\"}"}})).1, json!({"rev": 1}));
        assert_eq!(change(&settings, json!({"rev": 1, "changes": {"nyxdiffusion.session": null}})).1, json!({"rev": 2}));
        // Read by another start.
        assert_eq!(PageSettings::new(folder.clone()).answer().1, json!({"rev": 2, "values": {"nyxdiffusion.splash": "ring"}}));
        for wrong in [json!({}), json!({"changes": {"other": "x"}}), json!({"changes": {"nyxdiffusion.a": 1}})] {
            assert_eq!(change(&settings, wrong).0, 400);
        }
        std::fs::write(folder.join(FILE), "{\"rev\": 2, \"val").unwrap();
        assert_eq!(settings.answer().1["rev"], 0);
        assert!(folder.join("page.json.damaged").is_file());
        // The page still knows of 2: the next is above it.
        assert_eq!(change(&settings, json!({"rev": 2, "changes": {"nyxdiffusion.splash": "path"}})).1, json!({"rev": 3}));
        let _ = std::fs::remove_dir_all(&folder);
    }
}
