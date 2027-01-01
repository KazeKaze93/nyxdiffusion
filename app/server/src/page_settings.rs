//! page.json of the data folder: what the page keeps in its browser (theme, scale, the start's
//! look, the session, results taken off the screen), kept beside the library too. The browser's
//! own base lies in a profile of Windows' that can be lost or fall apart without the program
//! knowing; a page that finds its own copy missing or older takes this one
//! (ui/src/lib/pageSettings.ts). `rev` grows with each write and says which copy is newer.
//!
//! begun.json beside it: the version a library was begun with. One without it is older than 0.2.1,
//! and its user keeps what they see: a default that changed since holds for new libraries alone
//! (ui/src/lib/adult.ts).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::lockfile::Held;
use crate::py;

pub const FILE: &str = "page.json";
/// Only the page's own keys, and no more than a browser would hold.
const PREFIX: &str = "nyxdiffusion.";
pub const LARGEST: usize = 6 * 1024 * 1024;

const BEGUN: &str = "begun.json";
/// What a library that was in use has, one of them at least.
const IN_USE: [&str; 4] = ["library.db", "index.json", FILE, crate::settings::FILE];

/// Marks a library that begins now. Called at the server's start, before the engine makes the database.
pub fn mark_begun(data: &Path) {
    let pictures = std::fs::read_dir(data.join("images")).is_ok_and(|mut files| files.next().is_some());
    if pictures || IN_USE.iter().chain([&BEGUN]).any(|name| data.join(name).exists()) {
        return;
    }
    // A folder that cannot be written to says so at the first thing that is kept in it.
    let _ = py::write_whole(&data.join(BEGUN), &py::dumps(&json!({"version": env!("CARGO_PKG_VERSION")})));
}

/// Whether the library was begun with 0.2.1 or later: what a new one starts with goes by this alone.
pub fn is_new(data: &Path) -> bool {
    data.join(BEGUN).exists()
}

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

    /// "" for a library begun before there was a mark.
    fn begun(&self) -> String {
        let file = self.path.with_file_name(BEGUN);
        let version = std::fs::read(&file).ok().and_then(|raw| serde_json::from_slice::<Value>(&raw).ok()).and_then(|mark| Some(mark["version"].as_str()?.to_string()));
        version.unwrap_or_else(|| if file.exists() { "unknown".into() } else { String::new() })
    }

    pub fn answer(&self) -> (u16, Value) {
        let _inside = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match self.read() {
            Ok((rev, values)) => (200, json!({"rev": rev, "values": values, "begun": self.begun()})),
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
        let held = Held::take(PathBuf::from(lock));
        let kept = self.read().and_then(|(rev, mut values)| {
            for (key, value) in changes {
                if value.is_null() {
                    values.remove(key);
                } else {
                    values.insert(key.clone(), value.clone());
                }
            }
            let rev = rev.max(body.get("rev").and_then(Value::as_u64).unwrap_or(0)) + 1;
            held.write(&self.path, &py::dumps(&json!({"rev": rev, "values": values}))).map(|_| rev)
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
        assert_eq!(settings.answer().1, json!({"rev": 0, "values": {}, "begun": ""}));
        assert_eq!(change(&settings, json!({"rev": 0, "changes": {"nyxdiffusion.splash": "ring", "nyxdiffusion.session": "{\"prompt\":\"море\\nволна\"}"}})).1, json!({"rev": 1}));
        assert_eq!(change(&settings, json!({"rev": 1, "changes": {"nyxdiffusion.session": null}})).1, json!({"rev": 2}));
        // Read by another start.
        assert_eq!(PageSettings::new(folder.clone()).answer().1, json!({"rev": 2, "values": {"nyxdiffusion.splash": "ring"}, "begun": ""}));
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

    /// [PRIVACY-005] Adult models were on from the start. They begin switched off in a new library alone.
    #[test]
    fn a_library_that_begins_is_told_from_one_in_use() {
        let folder = std::env::temp_dir().join(format!("nyxd-begun-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        for name in IN_USE {
            let data = folder.join(name.replace('.', "-"));
            std::fs::create_dir_all(&data).unwrap();
            std::fs::write(data.join(name), "{}").unwrap();
            mark_begun(&data);
            assert!(!data.join(BEGUN).exists(), "{name}");
        }
        // One with styles put in by hand and nothing made yet is new; it stays so once it is in use.
        let data = folder.join("new");
        std::fs::create_dir_all(data.join("styles")).unwrap();
        mark_begun(&data);
        std::fs::write(data.join("library.db"), "").unwrap();
        mark_begun(&data);
        let settings = PageSettings::new(data.clone());
        assert_eq!(settings.answer().1["begun"], env!("CARGO_PKG_VERSION"));
        std::fs::write(data.join(BEGUN), "{").unwrap();
        assert_eq!(settings.answer().1["begun"], "unknown");
        // A folder that is not there yet.
        mark_begun(&folder.join("a").join("b"));
        assert_eq!(PageSettings::new(folder.join("a").join("b")).answer().1["begun"], env!("CARGO_PKG_VERSION"));
        let _ = std::fs::remove_dir_all(&folder);
    }
}
