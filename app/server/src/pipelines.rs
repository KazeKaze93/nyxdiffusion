//! The pipelines saved by name (`pipelines.json`), at most MOST_PINNED of them pinned to the heading of
//! a batch, and the settings used last. A pipeline names its preset of Adjust; how the preset is, is
//! looked up when it is used.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::lockfile::Held;
use crate::py;
use crate::runs::Steps;

const FILE: &str = "pipelines.json";
pub const MOST: usize = 100;
pub const MOST_PINNED: usize = 3;
const MAX_NAME: usize = 40;
const GONE: &str = "That pipeline is not here any more.";
const FULL: &str = "3 of 3 are pinned. Unpin one first.";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Pipeline {
    pub id: String,
    pub name: String,
    pub steps: Steps,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Last {
    #[serde(default)]
    pub name: String,
    pub steps: Steps,
}

#[derive(Default)]
struct Kept {
    pipelines: Vec<Pipeline>,
    last: Option<Last>,
}

pub struct Pipelines {
    data: PathBuf,
    lock: Mutex<()>,
}

/// Steps as they are saved: the preset by its name alone.
pub fn to_save(steps: &Steps) -> Steps {
    let mut steps = steps.clone();
    steps.adjust.stack = Value::Null;
    steps
}

fn same_name(a: &str, b: &str) -> bool {
    py::casefold(py::strip(a)) == py::casefold(py::strip(b))
}

fn named(given: &Map<String, Value>) -> Result<String, String> {
    match given.get("name") {
        Some(Value::String(text)) if (1..=MAX_NAME).contains(&py::strip(text).chars().count()) => Ok(py::strip(text).to_string()),
        _ => Err(format!("A pipeline's name is 1 to {MAX_NAME} characters.")),
    }
}

impl Pipelines {
    pub fn new(data: PathBuf) -> Pipelines {
        Pipelines { data, lock: Mutex::new(()) }
    }

    fn path(&self) -> PathBuf {
        self.data.join(FILE)
    }

    fn hold(&self) -> (std::sync::MutexGuard<'_, ()>, Held) {
        let inside = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        (inside, Held::take(self.data.join(format!("{FILE}.lock"))))
    }

    fn read(&self) -> Kept {
        let Some(Value::Object(saved)) = py::read_kept(&self.path()) else { return Kept::default() };
        let mut pipelines: Vec<Pipeline> = saved.get("pipelines").and_then(Value::as_array).into_iter().flatten().filter_map(|one| serde_json::from_value(one.clone()).ok()).collect();
        let mut pinned = 0;
        for one in pipelines.iter_mut().filter(|one| one.pinned) {
            pinned += 1;
            one.pinned = pinned <= MOST_PINNED;
        }
        Kept { pipelines, last: saved.get("last").and_then(|last| serde_json::from_value(last.clone()).ok()) }
    }

    fn write(&self, held: &Held, kept: &Kept) -> Result<(), String> {
        let text = py::dumps(&json!({"version": 1, "pipelines": kept.pipelines, "last": kept.last}));
        held.write(&self.path(), &text).map_err(|_| "The pipelines could not be saved.".into())
    }

    fn told(kept: &Kept) -> Value {
        json!({"pipelines": kept.pipelines, "last": kept.last})
    }

    pub fn list(&self) -> Value {
        let _held = self.hold();
        Pipelines::told(&self.read())
    }

    fn change(&self, change: impl FnOnce(&mut Kept) -> Result<Value, String>) -> (u16, Value) {
        let (_inside, held) = self.hold();
        let mut kept = self.read();
        match change(&mut kept).and_then(|more| self.write(&held, &kept).map(|()| more)) {
            Ok(Value::Object(more)) => {
                let mut told = Pipelines::told(&kept);
                told.as_object_mut().expect("an object").extend(more);
                (200, told)
            }
            Ok(_) => (200, Pipelines::told(&kept)),
            Err(why) => (400, json!({"error": why})),
        }
    }

    /// Kept under its name; one of that name gets these steps and keeps its place. Without `pinned` the
    /// pin stays as it was.
    pub fn save(&self, given: &Map<String, Value>) -> (u16, Value) {
        self.change(|kept| {
            let name = named(given)?;
            let steps: Steps = given.get("steps").and_then(|steps| serde_json::from_value(steps.clone()).ok()).ok_or("The steps could not be read.")?;
            if steps.nothing() {
                return Err("Every step is off.".into());
            }
            let at = kept.pipelines.iter().position(|one| same_name(&one.name, &name));
            let pinned = given.get("pinned").and_then(Value::as_bool).unwrap_or(at.is_some_and(|at| kept.pipelines[at].pinned));
            if pinned && kept.pipelines.iter().enumerate().filter(|(n, one)| one.pinned && Some(*n) != at).count() >= MOST_PINNED {
                return Err(FULL.into());
            }
            let id = at.map_or_else(crate::new_id, |at| kept.pipelines[at].id.clone());
            let made = Pipeline { id: id.clone(), name, steps: to_save(&steps), pinned };
            match at {
                Some(at) => kept.pipelines[at] = made,
                None if kept.pipelines.len() >= MOST => return Err(format!("At most {MOST} pipelines are kept. Delete one first.")),
                None => kept.pipelines.push(made),
            }
            Ok(json!({"saved": id}))
        })
    }

    pub fn rename(&self, given: &Map<String, Value>) -> (u16, Value) {
        self.change(|kept| {
            let (name, id) = (named(given)?, crate::importing::text_or_empty(given.get("id")));
            if kept.pipelines.iter().any(|one| one.id != id && same_name(&one.name, &name)) {
                return Err(format!("There is a pipeline called “{name}” already."));
            }
            kept.pipelines.iter_mut().find(|one| one.id == id).ok_or(GONE)?.name = name;
            Ok(Value::Null)
        })
    }

    pub fn pin(&self, given: &Map<String, Value>) -> (u16, Value) {
        self.change(|kept| {
            let (on, id) = (given.get("pinned") == Some(&Value::Bool(true)), crate::importing::text_or_empty(given.get("id")));
            if on && kept.pipelines.iter().filter(|one| one.pinned && one.id != id).count() >= MOST_PINNED {
                return Err(FULL.into());
            }
            kept.pipelines.iter_mut().find(|one| one.id == id).ok_or(GONE)?.pinned = on;
            Ok(Value::Null)
        })
    }

    /// Answers with the one deleted and its place, for `restore`.
    pub fn delete(&self, given: &Map<String, Value>) -> (u16, Value) {
        self.change(|kept| {
            let id = crate::importing::text_or_empty(given.get("id"));
            let at = kept.pipelines.iter().position(|one| one.id == id).ok_or(GONE)?;
            let was = kept.pipelines.remove(at);
            Ok(json!({"deleted": was, "at": at}))
        })
    }

    pub fn restore(&self, given: &Map<String, Value>) -> (u16, Value) {
        self.change(|kept| {
            let mut was: Pipeline = given.get("deleted").and_then(|one| serde_json::from_value(one.clone()).ok()).ok_or(GONE)?;
            if kept.pipelines.iter().any(|one| one.id == was.id) {
                return Ok(Value::Null);
            }
            if kept.pipelines.iter().any(|one| same_name(&one.name, &was.name)) {
                return Err(format!("There is a pipeline called “{}” already.", was.name));
            }
            was.pinned = was.pinned && kept.pipelines.iter().filter(|one| one.pinned).count() < MOST_PINNED;
            let at = given.get("at").and_then(Value::as_u64).map_or(usize::MAX, |at| at as usize).min(kept.pipelines.len());
            kept.pipelines.insert(at, was);
            Ok(Value::Null)
        })
    }

    /// The steps a run began with, for `Take and finish` without a pinned pipeline.
    pub fn used(&self, name: &str, steps: &Steps) {
        let last = Last { name: name.into(), steps: to_save(steps) };
        let _ = self.change(|kept| {
            kept.last = Some(last);
            Ok(Value::Null)
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn given(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap()
    }

    #[test]
    fn they_are_saved_pinned_renamed_and_deleted() {
        let root = std::env::temp_dir().join(format!("nyxd-pipelines-{}", crate::new_id()));
        std::fs::create_dir_all(&root).unwrap();
        let kept = Pipelines::new(root.clone());
        let steps = json!({"adjust": {"on": true, "look": "Evening", "stack": {"steps": []}}});
        for name in ["One", "Two", "Three"] {
            assert_eq!(kept.save(&given(json!({"name": name, "steps": steps, "pinned": true}))).0, 200);
        }
        assert_eq!(kept.save(&given(json!({"name": "Four", "steps": steps, "pinned": true}))), (400, json!({"error": FULL})), "[PIPE-017] three are pinned at most");
        let (_, told) = kept.save(&given(json!({"name": " two ", "steps": {"export": {"on": true}}})));
        assert_eq!((told["pipelines"].as_array().unwrap().len(), &told["pipelines"][1]["pinned"], &told["pipelines"][1]["steps"]["adjust"]["on"]), (3, &json!(true), &json!(false)), "[PIPE-017] the same name is the same pipeline, pinned as it was");
        assert!(told["pipelines"][0]["steps"]["adjust"]["stack"].is_null(), "[PIPE-017] a preset is kept by its name");
        let id = told["pipelines"][1]["id"].clone();
        assert_eq!(kept.rename(&given(json!({"id": id, "name": "ONE"}))).0, 400);
        assert_eq!(kept.rename(&given(json!({"id": id, "name": "Web"}))).1["pipelines"][1]["name"], "Web");
        let (_, told) = kept.delete(&given(json!({"id": id})));
        assert_eq!(told["pipelines"].as_array().unwrap().len(), 2);
        assert_eq!(kept.restore(&given(told)).1["pipelines"][1]["name"], "Web", "[PIPE-017] back in its place");
        assert_eq!(kept.save(&given(json!({"name": "None", "steps": {}}))).0, 400);
        kept.used("Web", &Steps::default());
        assert_eq!(Pipelines::new(root.clone()).list()["last"]["name"], "Web");
        let _ = std::fs::remove_dir_all(&root);
    }
}
