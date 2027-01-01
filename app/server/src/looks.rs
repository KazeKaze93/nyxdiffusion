//! Adjust's looks, kept by name in looks.json: a port of `Looks` in nyxdiffusion/adjust.py.
//! A look is a stack without brush parts (their masks are of one picture) and the time it was
//! made. The looks of the add-ons that are on are listed as well, with "addon", and are not
//! renamed or deleted here; a look kept here under the same name is the one shown.
//!
//! A recipe's look is taken in here too when the recipe is used (take_in, Looks.take_in). The
//! engine still writes this file (a look saved from Adjust's own routes); both hold
//! looks.json.lock while they read and write it.

use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::addons::Addons;
use crate::adjust::{self, Refused, MAX_NAME};
use crate::lockfile::Held;
use crate::py;

pub const MAX_LOOKS: usize = 100;
const FILE: &str = "looks.json";

type Look = Map<String, Value>;

pub struct Looks {
    data: PathBuf,
    lock: Mutex<()>,
}

/// `Looks.name`: a look's name, checked.
pub fn name(given: Option<&Value>) -> Result<String, Refused> {
    match given {
        Some(Value::String(text)) if (1..=MAX_NAME).contains(&py::strip(text).chars().count()) => Ok(py::strip(text).to_string()),
        _ => Err(Refused(format!("A preset's name is 1 to {MAX_NAME} characters."))),
    }
}

fn same_name(a: &str, b: &str) -> bool {
    py::casefold(py::strip(a)) == py::casefold(py::strip(b))
}

fn named(look: &Look) -> &str {
    look.get("name").and_then(Value::as_str).unwrap_or("")
}

/// A look as given, checked: its name, its stack, when it was made (now, when it does not say).
pub(crate) fn clean(given: &Value) -> Result<Look, Refused> {
    let Value::Object(look) = given else { return Err(Refused("The preset could not be read.".into())) };
    let name = name(look.get("name"))?;
    let stack = adjust::without_brushes(&adjust::clean_stack(look.get("stack"))?);
    let created = match look.get("created") {
        Some(Value::Number(number)) => number.as_f64().unwrap_or_else(py::seconds_now),
        _ => py::seconds_now(),
    };
    Ok([("name".to_string(), json!(name)), ("stack".to_string(), stack), ("created".to_string(), json!(created))].into_iter().collect())
}

/// The looks a file of an add-on's looks/ holds, as given: {"looks": [...]} or one look.
pub(crate) fn looks_in(path: &std::path::Path) -> Vec<Value> {
    if std::fs::metadata(path).map_or(0, |meta| meta.len()) > crate::addon_store::MAX_JSON {
        return Vec::new();
    }
    let Ok(raw) = std::fs::read(path) else { return Vec::new() };
    let Ok(text) = String::from_utf8(raw) else { return Vec::new() };
    let Ok(given) = serde_json::from_str::<Value>(text.strip_prefix('\u{feff}').unwrap_or(&text)) else { return Vec::new() };
    match given {
        Value::Object(ref map) if matches!(map.get("looks"), Some(Value::Array(_))) => match map.get("looks") {
            Some(Value::Array(looks)) => looks.clone(),
            _ => Vec::new(),
        },
        Value::Object(ref map) if map.contains_key("stack") => vec![given],
        _ => Vec::new(),
    }
}

impl Looks {
    pub fn new(data: PathBuf) -> Looks {
        Looks { data, lock: Mutex::new(()) }
    }

    fn path(&self) -> PathBuf {
        self.data.join(FILE)
    }

    /// Holds the looks for this program and the others.
    fn hold(&self) -> (std::sync::MutexGuard<'_, ()>, Held) {
        let inside = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut lock = self.path().into_os_string();
        lock.push(".lock");
        (inside, Held::take(PathBuf::from(lock)))
    }

    fn read(&self) -> Result<Vec<Look>, Refused> {
        let saved = py::read_kept(&self.path()).map_err(|_| Refused("The presets could not be saved.".into()))?;
        let Some(Value::Array(looks)) = saved.as_ref().and_then(|saved| saved.get("looks")) else { return Ok(Vec::new()) };
        Ok(looks.iter().filter_map(|look| clean(look).ok()).collect())
    }

    fn write(&self, held: &Held, looks: Vec<Look>) -> Result<(), Refused> {
        let text = py::dumps_line(&json!({"version": 1, "looks": looks}));
        held.write(&self.path(), &text).map_err(|_| Refused("The presets could not be saved.".into()))
    }

    fn added(&self) -> Vec<Look> {
        let mut found = Vec::new();
        for file in Addons::of(&self.data).files("looks", ".json") {
            for given in looks_in(&file.path) {
                let Ok(mut look) = clean(&given) else { continue };
                look.insert("created".into(), json!(0.0));
                look.insert("addon".into(), json!(file.label));
                found.push(look);
            }
        }
        found
    }

    pub fn list(&self) -> Vec<Look> {
        let mut looks = {
            let _held = self.hold();
            self.read().unwrap_or_default()
        };
        for look in self.added() {
            if !looks.iter().any(|other| same_name(named(other), named(&look))) {
                looks.push(look);
            }
        }
        looks.sort_by_cached_key(|look| py::casefold(named(look)));
        looks
    }

    fn refuse_added(&self, given: Option<&Value>) -> Result<(), Refused> {
        let Some(Value::String(wanted)) = given else { return Ok(()) };
        match self.added().into_iter().find(|look| same_name(named(look), wanted)) {
            Some(look) => Err(Refused(format!(
                "This preset comes with the add-on “{}”: save it under a name of your own to change it.",
                look.get("addon").and_then(Value::as_str).unwrap_or("")
            ))),
            None => Ok(()),
        }
    }

    /// The look of this name among those kept here.
    fn place(looks: &[Look], given: Option<&Value>) -> Option<usize> {
        let Some(Value::String(wanted)) = given else { return None };
        looks.iter().position(|look| same_name(named(look), wanted))
    }

    fn too_many() -> Refused {
        Refused(format!("There are {MAX_LOOKS} presets: delete one first."))
    }

    /// Keeps a look; one of the same name (case aside) is replaced.
    pub fn save(&self, given_name: Option<&Value>, stack: Option<&Value>) -> Result<Look, Refused> {
        let name = name(given_name)?;
        let stack = adjust::without_brushes(&adjust::clean_stack(stack)?);
        let look: Look = [("name".to_string(), json!(name)), ("stack".to_string(), stack), ("created".to_string(), json!(py::seconds_now()))].into_iter().collect();
        let (_inside, held) = self.hold();
        let mut kept: Vec<Look> = self.read()?.into_iter().filter(|other| !same_name(named(other), &name)).collect();
        if kept.len() >= MAX_LOOKS {
            return Err(Self::too_many());
        }
        kept.push(look.clone());
        self.write(&held, kept)?;
        Ok(look)
    }

    /// `Looks.take_in`: a look carried by a recipe, kept under the recipe's name unless an equal
    /// look is here already. A name that is taken gets " 2", " 3" and so on. Returns the name it
    /// is under, or None for a stack that cannot be read, a name that is no name, or no room.
    pub fn take_in(&self, given_name: &str, stack: &Value) -> Option<String> {
        let stack = adjust::without_brushes(&adjust::clean_stack(Some(stack)).ok()?);
        let cut: String = given_name.chars().take(MAX_NAME).collect();
        let base = name(Some(&json!(cut))).ok()?;
        let (_inside, held) = self.hold();
        let looks = self.read().ok()?;
        if let Some(same) = looks.iter().find(|look| look.get("stack").is_some_and(|kept| crate::request::py_eq(kept, &stack))) {
            return Some(named(same).to_string());
        }
        let taken: Vec<String> = looks.iter().map(|look| py::casefold(named(look))).collect();
        let (mut chosen, mut number) = (base.clone(), 1);
        while taken.contains(&py::casefold(&chosen)) {
            number += 1;
            let suffix = format!(" {number}");
            let room = MAX_NAME - suffix.chars().count();
            let head: String = base.chars().take(room).collect();
            chosen = format!("{}{suffix}", head.trim_end_matches(py::is_space));
        }
        if looks.len() >= MAX_LOOKS {
            return None;
        }
        let look: Look = [("name".to_string(), json!(chosen)), ("stack".to_string(), stack), ("created".to_string(), json!(py::seconds_now()))].into_iter().collect();
        let mut kept = looks;
        kept.push(look);
        self.write(&held, kept).ok()?;
        Some(chosen)
    }

    pub fn rename(&self, given_name: Option<&Value>, to: Option<&Value>) -> Result<(), Refused> {
        let to = name(to)?;
        let (_inside, held) = self.hold();
        let mut looks = self.read()?;
        let Some(at) = Self::place(&looks, given_name) else {
            self.refuse_added(given_name)?;
            return Err(Refused("There is no such preset.".into()));
        };
        if looks.iter().enumerate().any(|(other, look)| other != at && same_name(named(look), &to)) {
            return Err(Refused(format!("There is a preset called “{to}” already.")));
        }
        looks[at].insert("name".into(), json!(to));
        self.write(&held, looks)
    }

    /// Deletes a look; returns it, for restore().
    pub fn delete(&self, given_name: Option<&Value>) -> Result<Look, Refused> {
        let (_inside, held) = self.hold();
        let mut looks = self.read()?;
        let Some(at) = Self::place(&looks, given_name) else {
            self.refuse_added(given_name)?;
            return Err(Refused("There is no such preset.".into()));
        };
        let look = looks.remove(at);
        self.write(&held, looks)?;
        Ok(look)
    }

    /// Puts a deleted look back as it was, its time of making kept.
    pub fn restore(&self, given: Option<&Value>) -> Result<(), Refused> {
        let look = clean(given.unwrap_or(&Value::Null))?;
        let (_inside, held) = self.hold();
        let mut looks: Vec<Look> = self.read()?.into_iter().filter(|other| !same_name(named(other), named(&look))).collect();
        if looks.len() >= MAX_LOOKS {
            return Err(Self::too_many());
        }
        looks.push(look);
        self.write(&held, looks)
    }

    // ------------------------------------------------------------ answers

    pub fn answer_list(&self) -> (u16, Value) {
        (200, json!({"looks": self.list()}))
    }

    fn answer<T: Into<Value>>(&self, change: Result<T, Refused>, extra: Option<&str>) -> (u16, Value) {
        match change {
            Err(refused) => (400, json!({"error": refused.0})),
            Ok(got) => {
                let mut answer = json!({"looks": self.list()});
                if let Some(key) = extra {
                    answer[key] = got.into();
                }
                (200, answer)
            }
        }
    }

    pub fn answer_save(&self, body: &Map<String, Value>) -> (u16, Value) {
        let change = self.save(body.get("name"), body.get("stack")).map(|_| Value::Null);
        self.answer(change, None)
    }

    pub fn answer_rename(&self, body: &Map<String, Value>) -> (u16, Value) {
        let change = self.rename(body.get("name"), body.get("to")).map(|_| Value::Null);
        self.answer(change, None)
    }

    pub fn answer_delete(&self, body: &Map<String, Value>) -> (u16, Value) {
        let change = self.delete(body.get("name")).map(Value::Object);
        self.answer(change, Some("deleted"))
    }

    pub fn answer_restore(&self, body: &Map<String, Value>) -> (u16, Value) {
        let change = self.restore(body.get("look")).map(|_| Value::Null);
        self.answer(change, None)
    }
}
