//! Recipes kept in data/recipes, one file each: a port of the storage half of
//! nyxdiffusion/recipes.py (clean, Recipes) and of the routes that only keep them (list, rename,
//! delete, import, the file to hand out). Making a recipe from the page or a picture and making
//! one ready for this host stay with the engine: they need its models, cards and library.
//!
//! A recipe is a description, never something to run: here it is only checked and kept.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use md5::{Digest, Md5};
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::addons::Addons;
use crate::adjust;
use crate::py::{self, Unkept};

pub const MARK: &str = "nyxdiffusion-recipe";
/// Recipes saved before the rename (NyxxWorks) carry this mark: still taken in.
const OLD_MARK: &str = "nyxxworks-recipe";
const VERSION: i64 = 1;
pub const MAX_FILE: u64 = 512 * 1024;
const MAX_NAME: usize = 80;
const MAX_NOTE: usize = 600;
const MAX_TEXT: usize = 20000;
const MAX_FIELD: usize = 200;
const MAX_CARDS: usize = 200;
const NUMBERS: [&str; 7] = ["width", "height", "steps", "cfg", "seed", "count", "shift"];
/// How pictures are made besides, kept only when it is set: a recipe without them is made the plain way.
const SET: [&str; 4] = ["clipSkip", "vae", "transparent", "seamless"];
const NAMES: [&str; 4] = ["sampler", "scheduler", "model", "prediction"];
const EXTRAS: [&str; 6] = ["regions", "sampling", "mix", "switch", "controls", "refs"];
const MAX_EXTRA: usize = 20000;
const MAX_REGIONS: usize = 256 * 1024;
const CARD_TEXT: [&str; 6] = ["source", "name", "title", "category", "prompt", "negative"];
/// detail.STEP_LIMITS: what a finishing step's confidence and strength may be.
const STEP_LIMITS: [(&str, f64, f64); 2] = [("confidence", 0.05, 0.95), ("strength", 0.05, 1.0)];

type Recipe = Map<String, Value>;

/// The parts a recipe may hold, and what of the request is each one's. A recipe without a list
/// of parts (all made before there was a choice) holds everything.
pub const PARTS: [(&str, &[&str]); 7] = [
    ("prompt", &["prompt", "negative", "regions"]),
    ("styles", &["cards"]),
    ("model", &["model", "prediction", "shift", "mix", "switch", "clipSkip", "vae"]),
    ("settings", &["width", "height", "steps", "cfg", "count", "sampler", "scheduler", "sampling", "controls", "refs", "transparent", "seamless"]),
    ("seed", &["seed"]),
    ("finish", &[]),
    ("axes", &[]),
];

/// Takes out of a recipe what is not among its parts, so that a file handed on holds no more
/// than its owner chose. Without a list, or with one naming nothing known, it is left whole.
fn only_parts(recipe: &mut Recipe, given: Option<&Value>) {
    let Some(Value::Array(asked)) = given else { return };
    let held: Vec<&str> = PARTS.iter().map(|(part, _)| *part).filter(|part| asked.iter().any(|one| one.as_str() == Some(part))).collect();
    if held.is_empty() {
        return;
    }
    if let Some(Value::Object(request)) = recipe.get_mut("request") {
        for (part, keys) in PARTS {
            if held.contains(&part) {
                continue;
            }
            for key in keys {
                match *key {
                    "prompt" | "negative" => request.insert((*key).into(), json!("")),
                    "cards" => request.insert("cards".into(), json!([])),
                    _ => request.remove(*key),
                };
            }
        }
    }
    for part in ["finish", "axes"] {
        if !held.contains(&part) {
            recipe.remove(part);
        }
    }
    if !held.contains(&"finish") {
        recipe.remove("look");
    }
    recipe.insert("parts".into(), json!(held));
}

/// `value[:limit]` of a string, else "".
fn text(value: Option<&Value>, limit: usize) -> String {
    match value {
        Some(Value::String(text)) => text.chars().take(limit).collect(),
        _ => String::new(),
    }
}

/// `_number`: a number that is no bool, as it was (5 stays 5, 5.0 stays 5.0).
fn number(value: Option<&Value>) -> Option<Value> {
    match value {
        Some(value @ Value::Number(_)) => Some(value.clone()),
        _ => None,
    }
}

/// Python's truth of a number: 0 and 0.0 are false.
fn truthy(value: &Value) -> bool {
    value.as_f64().is_some_and(|x| x != 0.0)
}

fn object(value: Option<&Value>) -> Option<&Map<String, Value>> {
    match value {
        Some(Value::Object(map)) => Some(map),
        _ => None,
    }
}

/// detail.clean_steps: what was set by hand for the finishing steps, only what fits.
fn clean_steps(given: &Map<String, Value>) -> Map<String, Value> {
    let mut cleaned = Map::new();
    for (name, mine) in given {
        let Value::Object(mine) = mine else { continue };
        let mut one = Map::new();
        if let Some(on @ Value::Bool(_)) = mine.get("on") {
            one.insert("on".into(), on.clone());
        }
        for (key, low, high) in STEP_LIMITS {
            if let Some(Value::Number(value)) = mine.get(key) {
                let x = value.as_f64().unwrap_or(0.0).clamp(low, high);
                one.insert(key.into(), json!(py::round_to(x, 2)));
            }
        }
        if !one.is_empty() {
            cleaned.insert(name.chars().take(60).collect(), Value::Object(one));
        }
    }
    cleaned
}

/// A recipe as it came from a file or from the page, with nothing in it but what a recipe has,
/// each thing of its kind and no longer than it may be. None for what is no recipe.
pub fn clean(given: &Value) -> Option<Recipe> {
    let given = object(Some(given))?;
    if !matches!(given.get("kind"), Some(Value::String(kind)) if kind == MARK || kind == OLD_MARK) {
        return None;
    }
    let empty = Map::new();
    let request = object(given.get("request")).unwrap_or(&empty);
    let name = text(given.get("name"), MAX_NAME);
    let name = py::strip(&name);
    let created = number(given.get("created")).filter(truthy).unwrap_or_else(|| json!(py::seconds_now()));
    let mut recipe: Recipe = Map::new();
    recipe.insert("kind".into(), json!(MARK));
    recipe.insert("version".into(), json!(VERSION));
    recipe.insert("name".into(), json!(if name.is_empty() { "Recipe" } else { name }));
    recipe.insert("note".into(), json!(text(given.get("note"), MAX_NOTE)));
    recipe.insert("created".into(), created);
    let mut kept = Map::new();
    kept.insert("prompt".into(), json!(text(request.get("prompt"), MAX_TEXT)));
    kept.insert("negative".into(), json!(text(request.get("negative"), MAX_TEXT)));
    for key in NUMBERS {
        if let Some(value) = number(request.get(key)) {
            kept.insert(key.into(), value);
        }
    }
    for key in NAMES {
        if let Some(Value::String(_)) = request.get(key) {
            kept.insert(key.into(), json!(text(request.get(key), MAX_FIELD)));
        }
    }
    for key in SET {
        let value = match (key, request.get(key)) {
            ("clipSkip", value) => number(value).filter(|value| value.as_f64().is_some_and(|skip| skip > 0.0)),
            ("vae", Some(Value::String(name))) if !name.is_empty() => Some(json!(text(request.get(key), MAX_FIELD))),
            ("transparent" | "seamless", Some(Value::Bool(true))) => Some(json!(true)),
            ("seamless", Some(Value::String(how))) if how == "across" => Some(json!("across")),
            _ => None,
        };
        if let Some(value) = value {
            kept.insert(key.into(), value);
        }
    }
    let mut cards = Vec::new();
    if let Some(Value::Array(given_cards)) = request.get("cards") {
        for card in given_cards {
            if let Value::Object(card) = card {
                if matches!(card.get("name"), Some(Value::String(name)) if !name.is_empty()) {
                    let mut one: Map<String, Value> = CARD_TEXT
                        .iter()
                        .map(|key| (key.to_string(), json!(text(card.get(*key), if *key == "prompt" || *key == "negative" { MAX_TEXT } else { MAX_FIELD }))))
                        .collect();
                    // Its words are in the prompt already.
                    if card.get("written") == Some(&Value::Bool(true)) {
                        one.insert("written".into(), json!(true));
                    }
                    cards.push(Value::Object(one));
                }
            }
            if cards.len() >= MAX_CARDS {
                break;
            }
        }
    }
    kept.insert("cards".into(), Value::Array(cards));
    for key in EXTRAS {
        let Some(value) = request.get(key) else { continue };
        let filled = match value {
            Value::Object(map) => !map.is_empty(),
            Value::Array(items) => !items.is_empty(),
            _ => false,
        };
        if filled && py::dumps_ascii_len(value) <= if key == "regions" { MAX_REGIONS } else { MAX_EXTRA } {
            kept.insert(key.into(), value.clone());
        }
    }
    recipe.insert("request".into(), Value::Object(kept));
    if let Some(look @ Value::Object(_)) = given.get("look") {
        // A look without its brush parts: their masks are of one picture.
        if let Ok(stack) = adjust::clean_stack(Some(look)) {
            recipe.insert("look".into(), adjust::without_brushes(&stack));
        }
    }
    if let Some(finish) = object(given.get("finish")) {
        let mut how = Map::new();
        for key in ["scale", "denoise"] {
            if let Some(value) = number(finish.get(key)) {
                how.insert(key.into(), value);
            }
        }
        if let Some(Value::String(_)) = finish.get("upscaler") {
            how.insert("upscaler".into(), json!(text(finish.get("upscaler"), MAX_FIELD)));
        }
        if let Some(detail @ Value::Bool(_)) = finish.get("detail") {
            how.insert("detail".into(), detail.clone());
        }
        for key in ["tiles", "enlarge_only", "pose"] {
            if finish.get(key) == Some(&Value::Bool(true)) {
                how.insert(key.into(), json!(true)); // only when on: a recipe without it finishes the plain way
            }
        }
        if let Some(steps) = object(finish.get("steps")) {
            how.insert("steps".into(), Value::Object(clean_steps(steps)));
        }
        recipe.insert("finish".into(), Value::Object(how));
    }
    if let Some(axes) = object(given.get("axes")) {
        let mut forms = Map::new();
        for key in ["x", "y", "z"] {
            let Some(form) = object(axes.get(key)) else { continue };
            let Some(Value::String(kind)) = form.get("kind") else { continue };
            let mut one = Map::new();
            one.insert("kind".into(), json!(text(form.get("kind"), MAX_FIELD)));
            one.insert("values".into(), json!(text(form.get("values"), 8000)));
            // A LoRA axis says whose weight changes, a sampling axis which option and setting.
            let more: &[&str] = match kind.as_str() {
                "lora" | "lora_blocks" => &["lora"],
                "sampling" => &["which", "option", "setting"],
                _ => &[],
            };
            for name in more {
                if let Some(Value::String(_)) = form.get(*name) {
                    one.insert((*name).into(), json!(text(form.get(*name), MAX_FIELD)));
                }
            }
            forms.insert(key.into(), Value::Object(one));
        }
        if !forms.is_empty() {
            recipe.insert("axes".into(), Value::Object(forms));
        }
    }
    only_parts(&mut recipe, given.get("parts"));
    Some(recipe)
}

/// What a recipe's file is called when it is handed out.
pub fn file_name(recipe: &Recipe) -> String {
    py::file_name(recipe.get("name"), "recipe", ".nyxd.json")
}

fn id_pattern() -> &'static Regex {
    static ID: OnceLock<Regex> = OnceLock::new();
    ID.get_or_init(|| Regex::new(r"^[0-9a-f]{32}$").expect("a fixed pattern"))
}

/// A recipe file: at most MAX_FILE, UTF-8 (a BOM is not taken), a recipe.
fn read_file(path: &Path) -> Option<Recipe> {
    if std::fs::metadata(path).ok()?.len() > MAX_FILE {
        return None;
    }
    let text = String::from_utf8(std::fs::read(path).ok()?).ok()?;
    clean(&serde_json::from_str::<Value>(&text).ok()?)
}

fn with(mut recipe: Recipe, id: &str, addon: Option<&str>) -> Recipe {
    recipe.insert("id".into(), json!(id));
    if let Some(label) = addon {
        recipe.insert("addon".into(), json!(label));
    }
    recipe
}

pub struct Recipes {
    data: PathBuf,
    lock: Mutex<()>,
}

impl Recipes {
    pub fn new(data: PathBuf) -> Recipes {
        Recipes { data, lock: Mutex::new(()) }
    }

    fn folder(&self) -> PathBuf {
        self.data.join("recipes")
    }

    /// The file of a recipe; None for an id that is not one of ours. An id is never joined into
    /// a path as it came.
    fn path(&self, id: &str) -> Option<PathBuf> {
        id_pattern().is_match(id).then(|| self.folder().join(format!("{id}.json")))
    }

    /// The recipes of the add-ons that are on, each with its id and "addon".
    fn added(&self) -> Vec<Recipe> {
        let mut found = Vec::new();
        for file in Addons::of(&self.data).files("recipes", ".json") {
            if let Some(recipe) = read_file(&file.path) {
                let base = file.path.file_name().and_then(|name| name.to_str()).unwrap_or("");
                let id = format!("{:x}", Md5::digest(format!("addon\n{}\n{base}", file.id).as_bytes()));
                found.push(with(recipe, &id, Some(&file.label)));
            }
        }
        found
    }

    /// Every recipe, newest first, each with its id; those of add-ons after.
    pub fn list(&self) -> Vec<Value> {
        let mut names: Vec<String> = std::fs::read_dir(self.folder())
            .map(|entries| entries.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect())
            .unwrap_or_default();
        names.sort();
        let mut mine: Vec<Recipe> = Vec::new();
        for name in names {
            let Some(id) = name.strip_suffix(".json") else { continue };
            if let Some(recipe) = self.path(id).and_then(|path| read_file(&path)) {
                mine.push(with(recipe, id, None));
            }
        }
        let created = |recipe: &Recipe| recipe.get("created").and_then(Value::as_f64).unwrap_or(0.0);
        mine.sort_by(|a, b| created(b).partial_cmp(&created(a)).unwrap_or(std::cmp::Ordering::Equal));
        let ids: Vec<Value> = mine.iter().filter_map(|recipe| recipe.get("id").cloned()).collect();
        let added = self.added().into_iter().filter(|recipe| !recipe.get("id").is_some_and(|id| ids.contains(id)));
        mine.into_iter().chain(added).map(Value::Object).collect()
    }

    pub fn get(&self, id: &str) -> Option<Recipe> {
        let path = self.path(id)?;
        if path.is_file() {
            if let Some(recipe) = read_file(&path) {
                return Some(with(recipe, id, None));
            }
        }
        self.added().into_iter().find(|recipe| recipe.get("id") == Some(&json!(id)))
    }

    /// Keeps a recipe; with an id, in place of the one of that id. Returns it with its id.
    pub fn save(&self, given: &Value, id: Option<&str>) -> Result<Recipe, Unkept> {
        let id = id.map(str::to_string).unwrap_or_else(crate::new_id);
        let path = self.path(&id).ok_or(Unkept::NotOne)?;
        let recipe = clean(given).ok_or(Unkept::NotOne)?;
        let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        py::write_whole(&path, &py::dumps(&Value::Object(recipe.clone()))).map_err(|_| Unkept::NotSaved)?;
        Ok(with(recipe, &id, None))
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

    pub fn answer_list(&self) -> (u16, Value) {
        (200, json!({"recipes": self.list()}))
    }

    fn changed(&self, recipe: Recipe, id: &str) -> (u16, Value) {
        match self.save(&Value::Object(recipe), Some(id)) {
            Ok(_) => (200, json!({"recipes": self.list()})),
            Err(refused) => refused.answer("That file is not a recipe."),
        }
    }

    pub fn answer_rename(&self, body: &Map<String, Value>) -> (u16, Value) {
        let Some(mut recipe) = self.get(&py::id_text(body.get("id"))) else {
            return (404, json!({"error": "There is no such recipe."}));
        };
        for key in ["name", "note"] {
            if let Some(value @ Value::String(_)) = body.get(key) {
                recipe.insert(key.into(), value.clone());
            }
        }
        let id = recipe.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        self.changed(recipe, &id)
    }

    /// POST /recipes/model {id, from, to}: a checkpoint a recipe names, changed to one that is
    /// here; `from` is what it names now, wherever it does (the pass, a mix, the second one).
    pub fn answer_model(&self, body: &Map<String, Value>) -> (u16, Value) {
        let id = py::id_text(body.get("id"));
        let Some(mut recipe) = self.get(&id).filter(|recipe| !recipe.contains_key("addon")) else {
            return (404, json!({"error": "There is no such recipe."}));
        };
        let (from, to) = (text(body.get("from"), MAX_FIELD), text(body.get("to"), MAX_FIELD));
        if let (Some(Value::Object(request)), false, false) = (recipe.get_mut("request"), from.is_empty(), to.is_empty()) {
            if request.get("model") == Some(&json!(from)) {
                request.insert("model".into(), json!(to));
            }
            for key in ["mix", "switch"] {
                if let Some(Value::Object(other)) = request.get_mut(key) {
                    if other.get("model") == Some(&json!(from)) {
                        other.insert("model".into(), json!(to));
                    }
                }
            }
        }
        self.changed(recipe, &id)
    }

    pub fn answer_delete(&self, body: &Map<String, Value>) -> (u16, Value) {
        let id = py::id_text(body.get("id"));
        if !self.delete(&id) {
            if self.path(&id).is_some_and(|path| path.is_file()) {
                return py::not_deleted();
            }
            if let Some(Value::String(label)) = self.get(&id).and_then(|recipe| recipe.get("addon").cloned()) {
                if !label.is_empty() {
                    return (400, json!({"error": format!("This recipe comes with the add-on “{label}”: switch the add-on off to remove it.")}));
                }
            }
            return (404, json!({"error": "There is no such recipe."}));
        }
        (200, json!({"recipes": self.list()}))
    }

    pub fn answer_import(&self, data: &[u8]) -> (u16, Value) {
        let not_one = || (400, json!({"error": "That file is not a recipe."}));
        if data.is_empty() {
            return not_one();
        }
        if data.len() as u64 > MAX_FILE {
            return (400, json!({"error": "That file is too large for a recipe."}));
        }
        let data = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data);
        let Ok(text) = std::str::from_utf8(data) else { return not_one() };
        let Ok(given) = serde_json::from_str::<Value>(text) else { return not_one() };
        match self.save(&given, None) {
            Ok(saved) => (200, json!({"recipe": saved, "recipes": self.list()})),
            Err(refused) => refused.answer("That file is not a recipe."),
        }
    }

    /// (file name, bytes) of a recipe to hand out, or None. An add-on's keeps its "addon".
    pub fn file(&self, id: &str) -> Option<(String, Vec<u8>)> {
        let mut recipe = self.get(id)?;
        recipe.shift_remove("id");
        Some((file_name(&recipe), py::dumps(&Value::Object(recipe)).into_bytes()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn whole() -> Value {
        json!({"kind": MARK, "name": "Park", "request": {"prompt": "a park <lora:coat:0.8>", "negative": "blurry", "width": 768, "height": 1024, "steps": 20,
               "cfg": 5, "seed": 7, "count": 2, "sampler": "Euler a", "model": "a.safetensors", "mix": {"model": "a.safetensors", "ratio": 0.3},
               "switch": {"model": "b.safetensors", "at": 0.5}, "cards": [{"name": "Ink", "source": "p.csv", "prompt": "ink"}]},
               "finish": {"scale": 1.5}, "axes": {"x": {"kind": "cfg", "values": "3, 5"}}})
    }

    fn of(parts: Value) -> Recipe {
        let mut given = whole();
        given["parts"] = parts;
        clean(&given).unwrap()
    }

    /// [RECIPE-002] With no room on the disk a recipe was answered as kept, a renamed one as renamed,
    /// and a good file taken in as no recipe.
    #[test]
    fn a_recipe_that_could_not_be_written_is_not_said_to_be_kept() {
        let data = crate::tests::scratch("recipes-full");
        let recipes = Recipes::new(data.clone());
        let id = crate::new_id();
        // Its file can be read and not replaced: a folder stands where the new one is written.
        std::fs::create_dir_all(data.join("recipes").join(format!("{id}.json.tmp"))).unwrap();
        std::fs::write(data.join("recipes").join(format!("{id}.json")), whole().to_string()).unwrap();
        let body = |given: Value| given.as_object().unwrap().clone();
        assert_eq!(recipes.answer_rename(&body(json!({"id": id, "name": "New"}))).0, 500);
        assert_eq!(recipes.answer_model(&body(json!({"id": id, "from": "a.safetensors", "to": "c.safetensors"}))).0, 500);
        std::fs::remove_dir_all(data.join("recipes")).unwrap();
        std::fs::write(data.join("recipes"), b"a file where the folder goes").unwrap();
        assert_eq!(recipes.answer_import(whole().to_string().as_bytes()).0, 500);
        assert_eq!(crate::making::kept_answer(&recipes, whole().as_object().unwrap().clone(), None).0, 500);
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn a_recipe_holds_the_parts_chosen_and_nothing_else() {
        // No list, an empty one, one of unknown names or no list at all: everything.
        let all = clean(&whole()).unwrap();
        for parts in [json!(null), json!([]), json!(["colour"]), json!("prompt")] {
            let mut made = of(parts);
            made.insert("created".into(), all["created"].clone());
            assert_eq!(made, all);
        }
        let made = of(json!(["settings", "colour", "prompt"]));
        assert_eq!(made["parts"], json!(["prompt", "settings"]));
        assert_eq!(made["request"], json!({"prompt": "a park <lora:coat:0.8>", "negative": "blurry", "width": 768, "height": 1024, "steps": 20,
                                           "cfg": 5, "count": 2, "sampler": "Euler a", "cards": []}));
        assert!(!made.contains_key("finish") && !made.contains_key("axes"));
        let made = of(json!(["styles", "model", "seed", "finish", "axes"]));
        assert_eq!((&made["request"]["prompt"], &made["request"]["seed"], made["request"].get("steps")), (&json!(""), &json!(7), None));
        assert_eq!((made["request"]["cards"].as_array().unwrap().len(), &made["finish"]["scale"], made["axes"].get("x").is_some()), (1, &json!(1.5), true));
        // Read back from its file, it holds the same.
        assert_eq!(clean(&Value::Object(made.clone())).unwrap(), made);
    }

    #[test]
    fn a_missing_checkpoint_is_changed_wherever_it_is_named() {
        let data = std::env::temp_dir().join(format!("nyxd-recipes-{}", crate::new_id()));
        let recipes = Recipes::new(data.clone());
        let saved = recipes.save(&whole(), None).unwrap();
        let ask = |id: &str, from: &str, to: &str| recipes.answer_model(json!({"id": id, "from": from, "to": to}).as_object().unwrap());
        let id = saved["id"].as_str().unwrap();
        assert_eq!(ask(id, "a.safetensors", "c.safetensors").0, 200);
        let now = recipes.get(id).unwrap();
        assert_eq!((&now["request"]["model"], &now["request"]["mix"]["model"], &now["request"]["switch"]["model"]),
                   (&json!("c.safetensors"), &json!("c.safetensors"), &json!("b.safetensors")));
        // Nothing to change it to, or a name it does not have: it stays.
        for (from, to) in [("c.safetensors", ""), ("", "x"), ("z", "x")] {
            assert_eq!(ask(id, from, to).0, 200);
            assert_eq!(recipes.get(id).unwrap(), now);
        }
        assert_eq!(ask("nope", "a", "b").0, 404);
        std::fs::remove_dir_all(data).unwrap();
    }
}
