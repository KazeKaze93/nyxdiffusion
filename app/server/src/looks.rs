//! Adjust's looks, kept by name in looks.json: a port of `Looks` in nyxdiffusion/adjust.py.
//! A look is a stack without brush parts (their masks are of one picture) and the time it was
//! made. The looks of the add-ons that are on are listed as well, with "addon", and are not
//! renamed or deleted here; a look kept here under the same name is the one shown.
//!
//! A look that cannot be used now (of a newer version, with a setting its add-on no longer takes)
//! stays in the file as it is and is in `unusable`, until it can be used again or is deleted.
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

/// One thing in the file's list, as it stands there, its name ("" when it has none), and the look it
/// is, or why it cannot be used.
struct Kept {
    raw: Value,
    name: String,
    look: Result<Look, String>,
}

impl Kept {
    fn of(raw: Value) -> Kept {
        match clean(&raw) {
            Ok(look) => Kept { name: named(&look).to_string(), look: Ok(look), raw },
            Err(Refused(why)) => {
                let name = raw.get("name").and_then(Value::as_str).map_or(String::new(), |name| py::strip(name).to_string());
                Kept { raw, name, look: Err(why) }
            }
        }
    }

    fn is(&self, name: &str) -> bool {
        !self.name.is_empty() && same_name(&self.name, name)
    }
}

/// looks.json: what it holds besides the looks, and its list.
#[derive(Default)]
struct File {
    rest: Map<String, Value>,
    kept: Vec<Kept>,
    /// The copy beside it, when it cannot be read or is of another make.
    damaged: String,
}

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
    let stack = adjust::without_brushes(&adjust::keep_stack(look.get("stack"))?);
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

    fn read(&self) -> Result<File, Refused> {
        let not_saved = |_| Refused("The presets could not be saved.".into());
        let mut file = File::default();
        let aside = || std::fs::read(self.path()).and_then(|raw| if raw.is_empty() { Ok(String::new()) } else { py::put_aside(&self.path(), &raw) });
        match py::read_kept(&self.path()).map_err(not_saved)? {
            None if !self.path().exists() => {}
            None => file.damaged = aside().map_err(not_saved)?,
            Some(Value::Object(mut saved)) if matches!(saved.get("looks"), None | Some(Value::Array(_))) => {
                if let Some(Value::Array(looks)) = saved.shift_remove("looks") {
                    file.kept = looks.into_iter().map(Kept::of).collect();
                }
                file.rest = saved;
            }
            Some(other) => {
                // Of another make: written over it would be gone.
                file.damaged = aside().map_err(not_saved)?;
                if let Value::Object(mut saved) = other {
                    saved.shift_remove("looks");
                    file.rest = saved;
                }
            }
        }
        Ok(file)
    }

    fn write(&self, held: &Held, file: File) -> Result<(), Refused> {
        let looks: Vec<Value> = file.kept.into_iter().map(|one| one.raw).collect();
        let mut whole = json!({"version": 1, "looks": looks}).as_object().cloned().unwrap_or_default();
        whole.extend(file.rest);
        held.write(&self.path(), &py::dumps_line(&Value::Object(whole))).map_err(|_| Refused("The presets could not be saved.".into()))
    }

    /// Writes a look in the place of the one of its name.
    fn put(&self, held: &Held, mut file: File, look: &Look) -> Result<(), Refused> {
        if let Some(taken) = file.kept.iter().find(|one| one.look.is_err() && one.is(named(look))) {
            return Err(Refused(format!("The preset “{}” is kept, though it cannot be used now: choose another name, or delete it first.", taken.name)));
        }
        file.kept.retain(|one| !one.is(named(look)));
        if file.kept.len() >= MAX_LOOKS {
            return Err(Self::too_many());
        }
        file.kept.push(Kept::of(Value::Object(look.clone())));
        self.write(held, file)
    }

    fn kept(&self) -> Vec<Kept> {
        let _held = self.hold();
        self.read().unwrap_or_default().kept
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
        let mut looks: Vec<Look> = self.kept().into_iter().filter_map(|one| one.look.ok()).collect();
        for look in self.added() {
            if !looks.iter().any(|other| same_name(named(other), named(&look))) {
                looks.push(look);
            }
        }
        looks.sort_by_cached_key(|look| py::casefold(named(look)));
        looks
    }

    /// The looks kept here that cannot be used now, by name, each with the reason.
    pub fn unusable(&self) -> Vec<Value> {
        let mut found: Vec<Kept> = self.kept().into_iter().filter(|one| one.look.is_err() && !one.name.is_empty()).collect();
        found.sort_by_cached_key(|one| py::casefold(&one.name));
        found.into_iter().map(|one| json!({"name": one.name, "problem": one.look.err()})).collect()
    }

    /// The name of a look that uses this LUT; one that cannot be used now counts as well.
    pub fn using(&self, lut: &str) -> Option<String> {
        let uses = |stack: Option<&Value>| {
            let steps = stack.and_then(|stack| stack.get("steps")).and_then(Value::as_array);
            steps.into_iter().flatten().any(|step| step.get("op") == Some(&json!("lut")) && step.get("lut") == Some(&json!(lut)))
        };
        let usable = self.list().into_iter().find(|look| uses(look.get("stack"))).map(|look| named(&look).to_string());
        usable.or_else(|| self.kept().into_iter().find(|one| one.look.is_err() && !one.name.is_empty() && uses(one.raw.get("stack"))).map(|one| one.name))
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

    /// The one of this name among those kept here: one that can be used before one that cannot.
    fn place(kept: &[Kept], given: Option<&Value>) -> Option<usize> {
        let Some(Value::String(wanted)) = given else { return None };
        kept.iter().position(|one| one.look.is_ok() && one.is(wanted)).or_else(|| kept.iter().position(|one| one.is(wanted)))
    }

    fn too_many() -> Refused {
        Refused(format!("There are {MAX_LOOKS} presets: delete one first."))
    }

    /// Keeps a look; one of the same name (case aside) is replaced.
    pub fn save(&self, given_name: Option<&Value>, stack: Option<&Value>) -> Result<Look, Refused> {
        let name = name(given_name)?;
        let stack = adjust::without_brushes(&adjust::keep_stack(stack)?);
        let look: Look = [("name".to_string(), json!(name)), ("stack".to_string(), stack), ("created".to_string(), json!(py::seconds_now()))].into_iter().collect();
        let (_inside, held) = self.hold();
        self.put(&held, self.read()?, &look)?;
        Ok(look)
    }

    /// `Looks.take_in`: a look carried by a recipe, kept under the recipe's name unless an equal
    /// look is here already. A name that is taken gets " 2", " 3" and so on. Returns the name it
    /// is under, or None for a stack that cannot be read, a name that is no name, or no room.
    pub fn take_in(&self, given_name: &str, stack: &Value) -> Option<String> {
        let stack = adjust::without_brushes(&adjust::keep_stack(Some(stack)).ok()?);
        let cut: String = given_name.chars().take(MAX_NAME).collect();
        let base = name(Some(&json!(cut))).ok()?;
        let (_inside, held) = self.hold();
        let mut file = self.read().ok()?;
        let equal = |look: &Look| look.get("stack").is_some_and(|kept| crate::request::py_eq(kept, &stack));
        if let Some(same) = file.kept.iter().find(|one| one.look.as_ref().is_ok_and(equal)) {
            return Some(same.name.clone());
        }
        let taken: Vec<String> = file.kept.iter().map(|one| py::casefold(&one.name)).collect();
        let (mut chosen, mut number) = (base.clone(), 1);
        while taken.contains(&py::casefold(&chosen)) {
            number += 1;
            let suffix = format!(" {number}");
            let room = MAX_NAME - suffix.chars().count();
            let head: String = base.chars().take(room).collect();
            chosen = format!("{}{suffix}", head.trim_end_matches(py::is_space));
        }
        if file.kept.len() >= MAX_LOOKS {
            return None;
        }
        let look: Look = [("name".to_string(), json!(chosen)), ("stack".to_string(), stack), ("created".to_string(), json!(py::seconds_now()))].into_iter().collect();
        file.kept.push(Kept::of(Value::Object(look)));
        self.write(&held, file).ok()?;
        Some(chosen)
    }

    pub fn rename(&self, given_name: Option<&Value>, to: Option<&Value>) -> Result<(), Refused> {
        let to = name(to)?;
        let (_inside, held) = self.hold();
        let mut file = self.read()?;
        let Some(at) = Self::place(&file.kept, given_name) else {
            self.refuse_added(given_name)?;
            return Err(Refused("There is no such preset.".into()));
        };
        if file.kept.iter().enumerate().any(|(other, one)| other != at && one.is(&to)) {
            return Err(Refused(format!("There is a preset called “{to}” already.")));
        }
        file.kept[at].raw["name"] = json!(to);
        self.write(&held, file)
    }

    /// Deletes a look; returns it, for restore(): one that cannot be used with what stood in the
    /// file as "kept".
    pub fn delete(&self, given_name: Option<&Value>) -> Result<Look, Refused> {
        let (_inside, held) = self.hold();
        let mut file = self.read()?;
        let Some(at) = Self::place(&file.kept, given_name) else {
            self.refuse_added(given_name)?;
            return Err(Refused("There is no such preset.".into()));
        };
        let Kept { raw, name, look } = file.kept.remove(at);
        self.write(&held, file)?;
        Ok(look.unwrap_or_else(|why| [("name".to_string(), json!(name)), ("problem".to_string(), json!(why)), ("kept".to_string(), raw)].into_iter().collect()))
    }

    /// Puts a deleted look back as it was, its time of making kept.
    pub fn restore(&self, given: Option<&Value>) -> Result<(), Refused> {
        if let Some(raw @ Value::Object(_)) = given.and_then(|given| given.get("kept")) {
            let back = Kept::of(raw.clone());
            if back.name.is_empty() {
                return Err(Refused("The preset could not be read.".into()));
            }
            let (_inside, held) = self.hold();
            let mut file = self.read()?;
            if file.kept.iter().any(|one| one.is(&back.name)) {
                return Err(Refused(format!("There is a preset called “{}” already.", back.name)));
            }
            if file.kept.len() >= MAX_LOOKS {
                return Err(Self::too_many());
            }
            file.kept.push(back);
            return self.write(&held, file);
        }
        let look = clean(given.unwrap_or(&Value::Null))?;
        let (_inside, held) = self.hold();
        self.put(&held, self.read()?, &look)
    }

    // ------------------------------------------------------------ answers

    /// `damaged`: the name of the copy of a looks.json that cannot be read, until the next look is saved.
    fn all(&self) -> Value {
        let damaged = {
            let _held = self.hold();
            self.read().unwrap_or_default().damaged
        };
        json!({"looks": self.list(), "unusable": self.unusable(), "damaged": damaged})
    }

    pub fn answer_list(&self) -> (u16, Value) {
        (200, self.all())
    }

    fn answer<T: Into<Value>>(&self, change: Result<T, Refused>, extra: Option<&str>) -> (u16, Value) {
        match change {
            Err(refused) => (400, json!({"error": refused.0})),
            Ok(got) => {
                let mut answer = self.all();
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adjust::{set_added, AddedStep, Setting};

    #[test]
    fn addon_019_a_preset_its_add_on_no_longer_takes_is_back_when_it_fits_again() {
        let data = crate::tests::scratch("looks-fit");
        let step = |most: f64| {
            let levels = Setting::Number { default: json!(2), low: 2.0, high: most, whole: true };
            set_added(vec![AddedStep { op: "addon:unit-looks:poster".into(), label: "Posterise".into(), settings: vec![("levels".into(), "Levels".into(), levels)] }]);
        };
        let kept = json!({"name": "Poster", "stack": {"v": 1, "steps": [{"op": "addon:unit-looks:poster", "levels": 9}], "parts": []}, "created": 5.0});
        std::fs::write(data.join(FILE), json!({"version": 1, "looks": [kept]}).to_string()).unwrap();
        let looks = Looks::new(data.clone());
        step(4.0);
        assert!(looks.list().is_empty());
        assert_eq!(looks.unusable(), vec![json!({"name": "Poster", "problem": "Levels is 2 to 4."})]);
        looks.save(Some(&json!("Other")), Some(&json!({"v": 1}))).unwrap();
        step(16.0);
        assert!(looks.unusable().is_empty());
        assert_eq!(looks.list()[1]["stack"]["steps"][0]["levels"], json!(9));
        set_added(Vec::new());
        let _ = std::fs::remove_dir_all(data);
    }
}
