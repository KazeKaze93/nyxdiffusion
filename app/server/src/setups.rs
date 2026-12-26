//! Setups: how the page is laid out, kept and handed to others. A port of
//! `nyxdiffusion/setups.py`, which tests/test_setups_rust.py holds this to.
//!
//! The setup in use is `<data>/setup.json` (the engine reads it too, for `/options`); with none,
//! the page is laid out as it always was. Saved setups are files of their own in
//! `<data>/setups/`, beside those of the add-ons that are on.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use md5::{Digest, Md5};
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::addons::Addons;
use crate::py::{self, Unkept};

pub const VERSION: i64 = 1;
pub const MARK: &str = "nyxdiffusion-setup";
pub const MAX_FILE: usize = 64 * 1024;
const MAX_NAME: usize = 80;
const MAX_NOTE: usize = 600;
const MAX_PARTS: usize = 120;
const MAX_PLACES: usize = 16;
const MAX_PINS: usize = 40;
const MAX_PIN_LABEL: usize = 40;
const MAX_PIN_FROM: usize = 80;

/// `PIN_ADDON` and `PIN_NAME`: a pinned station of an add-on, its add-on's id and its name.
fn pin_addon() -> &'static Regex {
    static PIN: OnceLock<Regex> = OnceLock::new();
    PIN.get_or_init(|| Regex::new(r"^[a-z0-9][a-z0-9-]{1,62}$").expect("a fixed pattern"))
}

fn pin_name() -> &'static Regex {
    static PIN: OnceLock<Regex> = OnceLock::new();
    PIN.get_or_init(|| Regex::new(r"^[a-z0-9][a-z0-9-]{0,39}$").expect("a fixed pattern"))
}

/// `_pins`: the pinned stations of add-ons, each once, in the order given.
fn pins(value: Option<&Value>) -> Vec<Value> {
    let mut found: Vec<Value> = Vec::new();
    let Some(Value::Array(items)) = value else { return found };
    for item in items {
        let Some(pin) = item.as_object() else { continue };
        let (Some(Value::String(addon)), Some(Value::String(name))) = (pin.get("addon"), pin.get("name")) else { continue };
        if !py::matches(pin_addon(), addon) || !py::matches(pin_name(), name) {
            continue;
        }
        if found.iter().any(|one| one["addon"] == json!(addon) && one["name"] == json!(name)) {
            continue;
        }
        found.push(json!({"addon": addon, "name": name, "label": py::strip(&py::text(pin.get("label"), MAX_PIN_LABEL)),
                          "from": py::strip(&py::text(pin.get("from"), MAX_PIN_FROM))}));
        if found.len() >= MAX_PINS {
            break;
        }
    }
    found
}

fn part() -> &'static Regex {
    static PART: OnceLock<Regex> = OnceLock::new();
    PART.get_or_init(|| Regex::new(r"^[a-z][a-zA-Z0-9_-]{0,39}$").expect("a fixed pattern"))
}

fn id_pattern() -> &'static Regex {
    static ID: OnceLock<Regex> = OnceLock::new();
    ID.get_or_init(|| Regex::new(r"^[0-9a-f]{32}$").expect("a fixed pattern"))
}

/// A list of part ids, each once, in the order given; what is no id is left out.
fn parts(value: Option<&Value>) -> Vec<Value> {
    let mut found: Vec<Value> = Vec::new();
    if let Some(Value::Array(items)) = value {
        for item in items {
            if let Value::String(text) = item {
                if py::matches(part(), text) && !found.iter().any(|one| one == item) {
                    found.push(item.clone());
                }
            }
            if found.len() >= MAX_PARTS {
                break;
            }
        }
    }
    found
}

fn place(value: &Value) -> Value {
    let empty = Map::new();
    let given = value.as_object().unwrap_or(&empty);
    let mut place = Map::new();
    place.insert("order".into(), Value::Array(parts(given.get("order"))));
    place.insert("hidden".into(), Value::Array(parts(given.get("hidden"))));
    // `columns in (1, 2)`: True is 1 to Python, and 2.0 is 2.
    let columns = given.get("columns");
    let one_or_two = match columns {
        Some(Value::Bool(true)) => true,
        Some(Value::Number(number)) => matches!(number.as_f64(), Some(n) if n == 1.0 || n == 2.0),
        _ => false,
    };
    if one_or_two {
        place.insert("columns".into(), columns.cloned().unwrap_or(Value::Null));
    }
    Value::Object(place)
}

/// A setup as it came from a file or from the page, with nothing in it but what a setup has.
/// None for what is no setup.
pub fn clean(given: &Value) -> Option<Map<String, Value>> {
    let given = given.as_object()?;
    if given.get("kind") != Some(&json!(MARK)) {
        return None;
    }
    // No migrations yet: a setup of any version is read as far as this one understands it.
    let mut places = Map::new();
    if let Some(Value::Object(given_places)) = given.get("places") {
        for (name, value) in given_places {
            if py::matches(part(), name) && places.len() < MAX_PLACES {
                places.insert(name.clone(), place(value));
            }
        }
    }
    let created = match given.get("created") {
        Some(value @ Value::Number(_)) => value.clone(),
        _ => json!(py::seconds_now()),
    };
    let mut setup = Map::new();
    setup.insert("kind".into(), json!(MARK));
    setup.insert("version".into(), json!(VERSION));
    setup.insert("name".into(), json!(py::strip(&py::text(given.get("name"), MAX_NAME))));
    setup.insert("note".into(), json!(py::strip(&py::text(given.get("note"), MAX_NOTE))));
    setup.insert("created".into(), created);
    setup.insert("known".into(), Value::Array(parts(given.get("known"))));
    setup.insert("places".into(), Value::Object(places));
    if let Some(Value::String(start)) = given.get("start") {
        if py::matches(part(), start) {
            setup.insert("start".into(), json!(start));
        }
    }
    let pinned = pins(given.get("addonPins"));
    if !pinned.is_empty() {
        setup.insert("addonPins".into(), Value::Array(pinned));
    }
    Some(setup)
}

/// The text of a file with a BOM or none, as Python's "utf-8-sig" reads it.
fn read_text(path: &Path, limit: usize) -> Option<String> {
    if std::fs::metadata(path).ok()?.len() > limit as u64 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
    String::from_utf8(bytes.to_vec()).ok()
}

pub fn read_file(path: &Path) -> Option<Map<String, Value>> {
    let text = read_text(path, MAX_FILE)?;
    clean(&serde_json::from_str(&text).ok()?)
}

/// What a setup's file is called when it is handed out.
pub fn file_name(setup: &Map<String, Value>) -> String {
    py::file_name(setup.get("name"), "setup", ".nyxd-setup.json")
}

fn created_of(setup: &Map<String, Value>) -> f64 {
    setup.get("created").and_then(Value::as_f64).unwrap_or(0.0)
}

fn with(mut setup: Map<String, Value>, id: &str, addon: Option<&str>) -> Map<String, Value> {
    setup.insert("id".into(), json!(id));
    if let Some(label) = addon {
        setup.insert("addon".into(), json!(label));
    }
    setup
}

pub struct Setups {
    data: PathBuf,
    lock: Mutex<()>,
}

impl Setups {
    pub fn new(data: PathBuf) -> Setups {
        Setups { data, lock: Mutex::new(()) }
    }

    fn current_path(&self) -> PathBuf {
        self.data.join("setup.json")
    }

    fn folder(&self) -> PathBuf {
        self.data.join("setups")
    }

    fn write(path: &Path, setup: &Map<String, Value>) -> bool {
        py::write_whole(path, &py::dumps(&Value::Object(setup.clone()))).is_ok()
    }

    /// The setup in use; None when the page is laid out as it always was.
    pub fn current(&self) -> Option<Map<String, Value>> {
        let path = self.current_path();
        if path.is_file() {
            read_file(&path)
        } else {
            None
        }
    }

    /// Use a setup (None: back to the usual layout). Err for what is no setup.
    pub fn set_current(&self, given: &Value) -> Result<Option<Map<String, Value>>, Unkept> {
        let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let path = self.current_path();
        if given.is_null() {
            if path.is_file() {
                std::fs::remove_file(&path).map_err(|_| Unkept::NotSaved)?;
            }
            return Ok(None);
        }
        let setup = clean(given).ok_or(Unkept::NotOne)?;
        if Setups::write(&path, &setup) { Ok(Some(setup)) } else { Err(Unkept::NotSaved) }
    }

    fn path(&self, id: &str) -> Option<PathBuf> {
        id_pattern().is_match(id).then(|| self.folder().join(format!("{id}.json")))
    }

    fn added(&self) -> Vec<Map<String, Value>> {
        let mut found = Vec::new();
        for file in Addons::of(&self.data).files("setups", ".json") {
            if let Some(setup) = read_file(&file.path) {
                let base = file.path.file_name().and_then(|name| name.to_str()).unwrap_or("");
                let id = format!("{:x}", Md5::digest(format!("addon-setup\n{}\n{base}", file.id).as_bytes()));
                found.push(with(setup, &id, Some(&file.label)));
            }
        }
        found
    }

    /// Every saved setup, newest first, each with its id; those of add-ons after.
    pub fn list(&self) -> Vec<Value> {
        let mut names: Vec<String> = std::fs::read_dir(self.folder())
            .map(|entries| entries.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect())
            .unwrap_or_default();
        names.sort();
        let mut mine: Vec<Map<String, Value>> = Vec::new();
        for name in names {
            let Some(id) = name.strip_suffix(".json") else { continue };
            if let Some(setup) = self.path(id).and_then(|path| read_file(&path)) {
                mine.push(with(setup, id, None));
            }
        }
        mine.sort_by(|a, b| created_of(b).partial_cmp(&created_of(a)).unwrap_or(std::cmp::Ordering::Equal));
        let ids: Vec<Value> = mine.iter().filter_map(|setup| setup.get("id").cloned()).collect();
        let added = self.added().into_iter().filter(|setup| !setup.get("id").is_some_and(|id| ids.contains(id)));
        mine.into_iter().chain(added).map(Value::Object).collect()
    }

    pub fn get(&self, id: &str) -> Option<Map<String, Value>> {
        let path = self.path(id)?;
        if path.is_file() {
            if let Some(setup) = read_file(&path) {
                return Some(with(setup, id, None));
            }
        }
        self.added().into_iter().find(|setup| setup.get("id") == Some(&json!(id)))
    }

    /// Keep a setup; with an id, in place of the one of that id.
    pub fn save(&self, given: &Value, id: Option<&str>) -> Result<Map<String, Value>, Unkept> {
        let id = id.map(str::to_string).unwrap_or_else(crate::new_id);
        let path = self.path(&id).ok_or(Unkept::NotOne)?;
        let setup = clean(given).ok_or(Unkept::NotOne)?;
        let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if Setups::write(&path, &setup) { Ok(with(setup, &id, None)) } else { Err(Unkept::NotSaved) }
    }

    pub fn delete(&self, id: &str) -> bool {
        let Some(path) = self.path(id) else { return false };
        if !path.is_file() {
            return false;
        }
        let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        std::fs::remove_file(&path).is_ok()
    }

    // ------------------------------------------------------------ the routes' answers

    pub fn answer_current(&self) -> (u16, Value) {
        (200, json!({"setup": self.current()}))
    }

    pub fn answer_set(&self, body: &Map<String, Value>) -> (u16, Value) {
        match self.set_current(body.get("setup").unwrap_or(&Value::Null)) {
            Ok(setup) => (200, json!({"setup": setup})),
            Err(refused) => refused.answer("That is not a layout."),
        }
    }

    pub fn answer_list(&self) -> (u16, Value) {
        (200, json!({"setups": self.list()}))
    }

    pub fn answer_save(&self, body: &Map<String, Value>) -> (u16, Value) {
        match self.save(body.get("setup").unwrap_or(&Value::Null), None) {
            Ok(saved) => (200, json!({"saved": saved, "setups": self.list()})),
            Err(refused) => refused.answer("That is not a layout."),
        }
    }

    pub fn answer_use(&self, body: &Map<String, Value>) -> (u16, Value) {
        let Some(mut setup) = self.get(&py::id_text(body.get("id"))) else {
            return (404, json!({"error": "There is no such layout."}));
        };
        setup.shift_remove("id");
        setup.shift_remove("addon");
        let mut asked = Map::new();
        asked.insert("setup".into(), Value::Object(setup));
        self.answer_set(&asked)
    }

    pub fn answer_rename(&self, body: &Map<String, Value>) -> (u16, Value) {
        let Some(mut setup) = self.get(&py::id_text(body.get("id"))) else {
            return (404, json!({"error": "There is no such layout."}));
        };
        for key in ["name", "note"] {
            if let Some(value @ Value::String(_)) = body.get(key) {
                setup.insert(key.into(), value.clone());
            }
        }
        let id = setup.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        match self.save(&Value::Object(setup), Some(&id)) {
            Ok(_) => (200, json!({"setups": self.list()})),
            Err(refused) => refused.answer("That is not a layout."),
        }
    }

    pub fn answer_delete(&self, body: &Map<String, Value>) -> (u16, Value) {
        let id = py::id_text(body.get("id"));
        if !self.delete(&id) {
            if self.path(&id).is_some_and(|path| path.is_file()) {
                return py::not_deleted();
            }
            if let Some(label) = self.get(&id).and_then(|setup| setup.get("addon").and_then(Value::as_str).map(str::to_string)) {
                return (400, json!({"error": format!("This layout comes with the add-on “{label}”: switch the add-on off to remove it.")}));
            }
            return (404, json!({"error": "There is no such layout."}));
        }
        (200, json!({"setups": self.list()}))
    }

    /// Take a setup file in: the bytes of the file. It is kept, not used.
    pub fn answer_import(&self, data: &[u8]) -> (u16, Value) {
        if data.is_empty() {
            return (400, json!({"error": "That file is not a layout."}));
        }
        if data.len() > MAX_FILE {
            return (400, json!({"error": "That file is too large for a layout."}));
        }
        let data = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data);
        let given = std::str::from_utf8(data).ok().and_then(|text| serde_json::from_str::<Value>(text).ok());
        match given.ok_or(Unkept::NotOne).and_then(|given| self.save(&given, None)) {
            Ok(saved) => (200, json!({"saved": saved, "setups": self.list()})),
            Err(refused) => refused.answer("That file is not a layout."),
        }
    }

    /// (file name, bytes) of a saved setup to hand out.
    pub fn file(&self, id: &str) -> Option<(String, Vec<u8>)> {
        let mut setup = self.get(id)?;
        setup.shift_remove("id");
        setup.shift_remove("addon");
        Some((file_name(&setup), py::dumps(&Value::Object(setup)).into_bytes()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [STORAGE-012] A layout that could not be written (no room, a folder in the way) was
    /// answered as kept, and was gone at the next start.
    #[test]
    fn a_layout_that_could_not_be_written_is_not_said_to_be_kept() {
        let data = crate::tests::scratch("setups-full");
        std::fs::write(data.join("setups"), b"a file where the folder goes").unwrap();
        std::fs::create_dir_all(data.join("setup.json").join("x")).unwrap();
        let setups = Setups::new(data.clone());
        let given = json!({"setup": {"kind": MARK, "name": "Mine"}});
        let body = given.as_object().unwrap();
        assert_eq!((setups.answer_save(body).0, setups.answer_import(given["setup"].to_string().as_bytes()).0, setups.answer_set(body).0), (500, 500, 500));
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn a_setup_is_cleaned_as_python_cleans_it() {
        assert!(clean(&json!({"kind": "other"})).is_none());
        assert!(clean(&json!([MARK])).is_none());
        let setup = clean(&json!({"kind": MARK, "version": 9, "name": "  Mine \u{1f}", "created": 5, "start": "pick\n",
            "known": ["a", "a", "B", 3, "b\n"], "places": {"top": {"order": ["x"], "columns": true}, "Bad": {}, "fix": {"columns": 2.0}}}))
        .unwrap();
        assert_eq!(setup["name"], json!("Mine"));
        assert_eq!(setup["known"], json!(["a", "b\n"]));
        assert_eq!(setup["start"], json!("pick\n"));
        assert_eq!(setup["places"], json!({"top": {"order": ["x"], "hidden": [], "columns": true}, "fix": {"order": [], "hidden": [], "columns": 2.0}}));
        assert_eq!(setup["version"], json!(1));
    }
}
