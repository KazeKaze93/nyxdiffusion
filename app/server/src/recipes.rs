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
use crate::shared_pictures;

pub const MARK: &str = "nyxdiffusion-recipe";
/// Recipes saved before the rename (NyxxWorks) carry this mark: still taken in.
const OLD_MARK: &str = "nyxxworks-recipe";
/// Version 2 may hold an example picture, the model files it was made with (their sha256) and the
/// pictures it was made from. A file of a newer version is read as far as it is understood.
/// Version 3 has something of NEW, or the steps of a Hires fix: a program of before then says what of it is not read there.
const VERSION: i64 = 3;
const NEW: [&str; 4] = ["guidance", "variation", "subseed", "asWritten"];
/// The largest recipe file taken: an example and eight pictures of recipe_pictures.rs fit in it.
pub const MAX_FILE: u64 = 4 * 1024 * 1024;
const MAX_NAME: usize = 80;
const MAX_NOTE: usize = 600;
const MAX_TEXT: usize = 20000;
const MAX_FIELD: usize = 200;
/// The values of one axis: a hundred of them, file names and words among them.
const MAX_AXIS: usize = 40000;
const MAX_CARDS: usize = 200;
const NUMBERS: [&str; 8] = ["width", "height", "steps", "cfg", "seed", "count", "shift", "guidance"];
/// How pictures are made besides, kept only when it is set: a recipe without them is made the plain way.
const SET: [&str; 5] = ["clipSkip", "vae", "transparent", "seamless", "asWritten"];
const NAMES: [&str; 4] = ["sampler", "scheduler", "model", "prediction"];
const EXTRAS: [&str; 6] = ["regions", "sampling", "mix", "switch", "controls", "refs"];
const MAX_EXTRA: usize = 20000;
const MAX_REGIONS: usize = 256 * 1024;
pub const MAX_FILES: usize = 64;
pub const MAX_INPUTS: usize = 8;
/// The kinds of model files a recipe names.
pub const FILE_KINDS: [&str; 5] = ["checkpoint", "lora", "vae", "controlnet", "upscaler"];
/// What a picture in a recipe file is for: a unit of ControlNet, its mask, a reference.
pub const INPUTS: [&str; 3] = ["controls", "masks", "refs"];
const CARD_TEXT: [&str; 6] = ["source", "name", "title", "category", "prompt", "negative"];
/// detail.STEP_LIMITS: what a finishing step's confidence and strength may be.
const STEP_LIMITS: [(&str, f64, f64); 2] = [("confidence", 0.05, 0.95), ("strength", 0.05, 1.0)];

type Recipe = Map<String, Value>;

/// The parts a recipe may hold, and what of the request is each one's. A recipe without a list
/// of parts (all made before there was a choice) holds everything.
pub const PARTS: [(&str, &[&str]); 7] = [
    ("prompt", &["prompt", "negative", "regions"]),
    ("styles", &["cards"]),
    ("model", &["model", "prediction", "shift", "guidance", "mix", "switch", "clipSkip", "vae"]),
    ("settings", &["width", "height", "steps", "cfg", "count", "batch", "sampler", "scheduler", "sampling", "controls", "refs", "transparent", "seamless", "asWritten"]),
    ("seed", &["seed", "variation", "subseed"]),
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
    recipe.insert("version".into(), json!(2)); // or 3, below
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
            ("transparent" | "seamless" | "asWritten", Some(Value::Bool(true))) => Some(json!(true)),
            ("seamless", Some(Value::String(how))) if how == "across" => Some(json!("across")),
            _ => None,
        };
        if let Some(value) = value {
            kept.insert(key.into(), value);
        }
    }
    let above = |value: Option<&Value>| number(value).filter(|value| value.as_f64().is_some_and(|value| value > 0.0));
    // A second noise: its share and its seed, both or neither.
    if let (Some(share), Some(seed)) = (above(request.get("variation")), number(request.get("subseed"))) {
        kept.insert("variation".into(), share);
        kept.insert("subseed".into(), seed);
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
        // Each of the kind the request has: a list of units, or a table. A checkpoint named by a
        // number would stop the page that shows it.
        let named = |map: &Map<String, Value>| matches!(map.get("model"), Some(Value::String(name)) if name.chars().count() <= MAX_FIELD);
        let filled = match value {
            Value::Object(map) => !map.is_empty() && !matches!(key, "controls" | "refs") && (!matches!(key, "mix" | "switch") || named(map)),
            Value::Array(items) => !items.is_empty() && matches!(key, "controls" | "refs") && items.iter().all(Value::is_object),
            _ => false,
        };
        if filled && py::dumps_ascii_len(value) <= if key == "regions" { MAX_REGIONS } else { MAX_EXTRA } {
            kept.insert(key.into(), value.clone());
        }
    }
    if NEW.iter().any(|key| kept.contains_key(*key)) {
        recipe.insert("version".into(), json!(VERSION));
    }
    recipe.insert("request".into(), Value::Object(kept));
    if let Some(look @ Value::Object(_)) = given.get("look") {
        // A look without its brush parts: their masks are of one picture.
        if let Ok(stack) = adjust::keep_stack(Some(look)) {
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
        if let Some(steps) = above(finish.get("hires_steps")) {
            how.insert("hires_steps".into(), steps);
            recipe.insert("version".into(), json!(VERSION));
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
            one.insert("values".into(), json!(text(form.get("values"), MAX_AXIS)));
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
    if let Some(Value::String(app)) = given.get("app") {
        recipe.insert("app".into(), json!(app.chars().take(40).collect::<String>()));
    }
    let files = clean_files(given.get("files"));
    if !files.is_empty() {
        recipe.insert("files".into(), Value::Array(files));
    }
    // Of the pictures only what they are: the pictures themselves lie beside the recipe.
    if let Some(example) = object(given.get("example")) {
        let side = |key: &str| example.get(key).and_then(Value::as_u64).filter(|side| (1..=4096).contains(side));
        if let (Some(width), Some(height)) = (side("width"), side("height")) {
            let mut made = json!({"width": width, "height": height});
            if example.get("adult") == Some(&Value::Bool(true)) {
                made["adult"] = json!(true);
            }
            recipe.insert("example".into(), made);
        }
    }
    let inputs: Vec<Value> = given.get("inputs").and_then(Value::as_array).into_iter().flatten().filter_map(input_of).take(MAX_INPUTS).map(|(what, at)| json!({"for": what, "at": at})).collect();
    if !inputs.is_empty() {
        recipe.insert("inputs".into(), Value::Array(inputs));
    }
    // The sha256 of the file it was taken in from.
    if let Some(Value::String(sha)) = given.get("from_file") {
        if is_sha256(sha) {
            recipe.insert("from_file".into(), json!(sha));
        }
    }
    Some(recipe)
}

/// What a picture of a recipe is for, and for which one.
pub fn input_of(given: &Value) -> Option<(&'static str, u64)> {
    let what = given.get("for").and_then(Value::as_str)?;
    let what = INPUTS.into_iter().find(|one| *one == what)?;
    Some((what, given.get("at").and_then(Value::as_u64).filter(|at| *at < 64)?))
}

pub fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// A file's name without the folders before it, of this system or another; "" for none.
pub fn bare(name: &str) -> &str {
    let name = &name[name.rfind(['/', '\\']).map_or(0, |at| at + 1)..];
    // `C:name`, a file of the folder a drive is at.
    let name = match name.as_bytes() {
        [drive, b':', ..] if drive.is_ascii_alphabetic() => &name[2..],
        _ => name,
    };
    if name == "." || name == ".." { "" } else { name }
}

/// The page a file is on, by numbers and names alone: an address is never taken from a recipe.
fn page_of(given: Option<&Value>) -> Option<Value> {
    static REPO: OnceLock<Regex> = OnceLock::new();
    static FILE: OnceLock<Regex> = OnceLock::new();
    let given = object(given)?;
    match given.get("site").and_then(Value::as_str)? {
        "civitai" => {
            let id = |key: &str| given.get(key).and_then(Value::as_u64).filter(|id| (1..=1 << 53).contains(id));
            Some(json!({"site": "civitai", "model": id("model")?, "version": id("version")?}))
        }
        "huggingface" => {
            let text = |key: &str| given.get(key).and_then(Value::as_str);
            let repo = REPO.get_or_init(|| Regex::new(r"^[A-Za-z0-9_-][A-Za-z0-9._-]{0,95}/[A-Za-z0-9_-][A-Za-z0-9._-]{0,95}$").expect("a fixed pattern"));
            let file = FILE.get_or_init(|| Regex::new(r"^[A-Za-z0-9_-][A-Za-z0-9 ._-]*(/[A-Za-z0-9_-][A-Za-z0-9 ._-]*)*$").expect("a fixed pattern"));
            let (at, name) = (text("repo").filter(|one| repo.is_match(one))?, text("file").filter(|one| one.len() <= 300 && file.is_match(one))?);
            Some(json!({"site": "huggingface", "repo": at, "file": name}))
        }
        _ => None,
    }
}

/// The model files a recipe was made with: their kind, bare name, size, sha256 and page.
fn clean_files(given: Option<&Value>) -> Vec<Value> {
    let mut files = Vec::new();
    for file in given.and_then(Value::as_array).into_iter().flatten() {
        let Some(kind) = file.get("kind").and_then(Value::as_str).filter(|kind| FILE_KINDS.contains(kind)) else { continue };
        let name: String = bare(file.get("name").and_then(Value::as_str).unwrap_or("")).chars().filter(|c| *c >= ' ').take(MAX_FIELD).collect();
        if name.is_empty() {
            continue;
        }
        let mut one = Map::new();
        one.insert("kind".into(), json!(kind));
        one.insert("name".into(), json!(name));
        if let Some(size) = file.get("size").and_then(Value::as_u64).filter(|size| *size <= 1 << 53) {
            one.insert("size".into(), json!(size));
        }
        if let Some(sha) = file.get("sha256").and_then(Value::as_str).map(str::to_ascii_lowercase).filter(|sha| is_sha256(sha)) {
            one.insert("sha256".into(), json!(sha));
        }
        if let Some(page) = page_of(file.get("page")) {
            one.insert("page".into(), page);
        }
        files.push(Value::Object(one));
        if files.len() >= MAX_FILES {
            break;
        }
    }
    files
}

/// What of a file of a newer version is not understood here, by name: None for a file of a
/// version this one knows whole.
pub fn unread(given: &Value) -> Option<Vec<String>> {
    let version = given.get("version").and_then(Value::as_f64)?;
    if version <= VERSION as f64 {
        return None;
    }
    let known: [(&str, Vec<&str>); 3] = [
        ("", vec!["kind", "version", "name", "note", "created", "request", "look", "finish", "axes", "parts", "app", "files", "example", "inputs", "from_file"]),
        ("request", ["prompt", "negative", "cards"].iter().chain(&NUMBERS).chain(&NAMES).chain(&SET).chain(&EXTRAS).chain(&["variation", "subseed"]).copied().collect()),
        ("finish", vec!["scale", "denoise", "upscaler", "detail", "tiles", "enlarge_only", "pose", "steps", "hires_steps"]),
    ];
    let mut found = Vec::new();
    for (place, known) in &known {
        let inside = if place.is_empty() { given.as_object() } else { object(given.get(*place)) };
        for key in inside.into_iter().flat_map(Map::keys).filter(|key| !known.contains(&key.as_str())) {
            let name = if place.is_empty() { key.clone() } else { format!("{place}.{key}") };
            found.push(name.chars().filter(|c| *c >= ' ').take(60).collect());
            if found.len() == 10 {
                return Some(found);
            }
        }
    }
    Some(found)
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

/// The recipe with what clean() left out of `raw`, the file it was read from: a preset that cannot be
/// used now, things of a newer version.
fn with_unread(mut recipe: Recipe, raw: Option<&Value>) -> Recipe {
    let Some((raw, read)) = raw.and_then(|raw| Some((raw.as_object()?, clean(raw)?))) else { return recipe };
    let more = |was: &Map<String, Value>, known: &Map<String, Value>, into: &mut Map<String, Value>| {
        for (key, value) in was {
            if !known.contains_key(key) && !into.contains_key(key) && key != "id" && key != "addon" {
                into.insert(key.clone(), value.clone());
            }
        }
    };
    more(raw, &read, &mut recipe);
    for place in ["request", "finish"] {
        if let (Some(was), Some(known), Some(Value::Object(into))) = (object(raw.get(place)), object(read.get(place)), recipe.get_mut(place)) {
            more(was, known, into);
        }
    }
    let version = |of: &Map<String, Value>| of.get("version").and_then(Value::as_f64).unwrap_or(0.0);
    if version(raw) > version(&recipe) {
        recipe.insert("version".into(), raw["version"].clone());
    }
    recipe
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

    /// The recipes kept here, in the order of their files, each with its id.
    fn kept(&self) -> Vec<Recipe> {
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
        mine
    }

    /// Every recipe, newest first, each with its id; those of add-ons after.
    pub fn list(&self) -> Vec<Value> {
        let mut mine = self.kept();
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
        self.save_over(given, id, None)
    }

    /// `over`: what the file of that id holds, of which what cannot be read now stays in it.
    fn save_over(&self, given: &Value, id: Option<&str>, over: Option<&Value>) -> Result<Recipe, Unkept> {
        let id = id.map(str::to_string).unwrap_or_else(crate::new_id);
        let path = self.path(&id).ok_or(Unkept::NotOne)?;
        let recipe = clean(given).ok_or(Unkept::NotOne)?;
        let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        py::write_whole(&path, &py::dumps(&Value::Object(with_unread(recipe.clone(), over)))).map_err(|_| Unkept::NotSaved)?;
        Ok(with(recipe, &id, None))
    }

    pub fn delete(&self, id: &str) -> bool {
        let Some(path) = self.path(id) else { return false };
        if !path.is_file() {
            return false;
        }
        let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let gone = std::fs::remove_file(&path).is_ok();
        if gone {
            self.forget_pictures(id);
        }
        gone
    }

    // ------------------------------------------------------------ the pictures of a recipe

    /// Where a picture of a kept recipe lies: "example", or what it is for and which.
    fn picture_path(&self, id: &str, what: &str) -> PathBuf {
        self.folder().join(format!("{id}.{what}.{}", if what == "example" { "webp" } else { "png" }))
    }

    pub(crate) fn forget_pictures(&self, id: &str) {
        for what in std::iter::once("example".to_string()).chain(INPUTS.iter().flat_map(|what| (0..64).map(move |at| format!("{what}-{at}")))) {
            let _ = std::fs::remove_file(self.picture_path(id, &what));
        }
    }

    /// The file of an add-on's recipe, whose pictures are inside it.
    fn added_file(&self, id: &str) -> Option<Value> {
        let file = Addons::of(&self.data).files("recipes", ".json").into_iter().find(|file| {
            let base = file.path.file_name().and_then(|name| name.to_str()).unwrap_or("");
            format!("{:x}", Md5::digest(format!("addon\n{}\n{base}", file.id).as_bytes())) == id
        })?;
        if std::fs::metadata(&file.path).ok()?.len() > MAX_FILE {
            return None;
        }
        serde_json::from_slice(&std::fs::read(&file.path).ok()?).ok()
    }

    /// The example of a recipe, a WebP of our own making.
    pub fn example(&self, id: &str) -> Option<Vec<u8>> {
        let kept = self.path(id)?;
        if kept.is_file() {
            return std::fs::read(self.picture_path(id, "example")).ok();
        }
        shared_pictures::example_in(&self.added_file(id)?).map(|made| made.bytes)
    }

    /// The pictures a recipe was made from, as it carries them.
    pub fn inputs(&self, id: &str) -> Vec<(&'static str, u64, crate::pictures::Pixels)> {
        let Some(kept) = self.path(id) else { return Vec::new() };
        if !kept.is_file() {
            return self.added_file(id).map(|given| shared_pictures::inputs_in(&given)).unwrap_or_default();
        }
        let Some(recipe) = read_file(&kept) else { return Vec::new() };
        recipe.get("inputs").and_then(Value::as_array).into_iter().flatten().filter_map(input_of).filter_map(|(what, at)| {
            let bytes = std::fs::read(self.picture_path(id, &format!("{what}-{at}"))).ok()?;
            Some((what, at, shared_pictures::decoded(&bytes)?))
        }).collect()
    }

    /// Keeps what a recipe file holds, its pictures written anew beside it.
    pub fn take_in(&self, given: &Value, sha256: &str) -> Result<Recipe, Unkept> {
        let mut given = clean(given).map(|_| given.as_object().cloned().unwrap_or_default()).ok_or(Unkept::NotOne)?;
        let whole = Value::Object(given.clone());
        let example = shared_pictures::example_in(&whole);
        let inputs = shared_pictures::inputs_in(&whole);
        given.shift_remove("example");
        given.shift_remove("inputs");
        given.insert("from_file".into(), json!(sha256));
        if let Some(made) = &example {
            given.insert("example".into(), made.about());
        }
        if !inputs.is_empty() {
            given.insert("inputs".into(), inputs.iter().map(|(what, at, _)| json!({"for": what, "at": at})).collect());
        }
        let given = Value::Object(given);
        // The same file opened and used again is the same recipe, as long as nothing of it was changed.
        let timed = given.get("created").and_then(Value::as_f64).is_some_and(|created| created != 0.0);
        if let Some(same) = clean(&given).filter(|_| timed).and_then(|made| {
            self.kept().into_iter().find(|kept| kept.get("from_file") == Some(&json!(sha256)) && made.iter().all(|(key, value)| kept.get(key) == Some(value)))
        }) {
            return Ok(same);
        }
        let id = crate::new_id();
        let written = std::fs::create_dir_all(self.folder()).is_ok()
            && example.is_none_or(|made| std::fs::write(self.picture_path(&id, "example"), made.bytes).is_ok())
            && inputs.iter().all(|(what, at, picture)| std::fs::write(self.picture_path(&id, &format!("{what}-{at}")), crate::pictures::png(picture, &[])).is_ok());
        let saved = if written { self.save(&given, Some(&id)) } else { Err(Unkept::NotSaved) };
        if saved.is_err() {
            self.forget_pictures(&id);
        }
        saved
    }

    /// POST /recipes/copy {id, name}: the recipe once more, its pictures with it.
    pub fn answer_copy(&self, body: &Map<String, Value>) -> (u16, Value) {
        let id = py::id_text(body.get("id"));
        let Some(mut recipe) = self.get(&id) else {
            return (404, json!({"error": "There is no such recipe."}));
        };
        if let Some(name @ Value::String(_)) = body.get("name") {
            recipe.insert("name".into(), name.clone());
        }
        let copy = crate::new_id();
        let mut done = std::fs::create_dir_all(self.folder()).is_ok();
        if let Some(bytes) = recipe.get("example").and_then(|_| self.example(&id)) {
            done &= std::fs::write(self.picture_path(&copy, "example"), bytes).is_ok();
        } else {
            recipe.shift_remove("example");
        }
        for (what, at, picture) in self.inputs(&id) {
            done &= std::fs::write(self.picture_path(&copy, &format!("{what}-{at}")), crate::pictures::png(&picture, &[])).is_ok();
        }
        let saved = if done { self.save(&Value::Object(recipe), Some(&copy)) } else { Err(Unkept::NotSaved) };
        match saved {
            Ok(saved) => (200, json!({"recipe": saved, "recipes": self.list()})),
            Err(refused) => {
                self.forget_pictures(&copy);
                refused.answer("That file is not a recipe.")
            }
        }
    }

    // ------------------------------------------------------------ the routes' answers

    pub fn answer_list(&self) -> (u16, Value) {
        (200, json!({"recipes": self.list()}))
    }

    fn changed(&self, recipe: Recipe, id: &str) -> (u16, Value) {
        let raw = self.path(id).and_then(|path| std::fs::read(path).ok()).and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
        match self.save_over(&Value::Object(recipe), Some(id), raw.as_ref()) {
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
            // As the recipe writes it, or by its file alone, as the list of its files does.
            let named = |value: Option<&Value>| value.and_then(Value::as_str).is_some_and(|name| name == from || bare(name) == from);
            if named(request.get("model")) {
                request.insert("model".into(), json!(to));
            }
            for key in ["mix", "switch"] {
                if let Some(Value::Object(other)) = request.get_mut(key) {
                    if named(other.get("model")) {
                        other.insert("model".into(), json!(to));
                    }
                }
            }
        }
        // The one chosen is meant as it is here: what the recipe knew of another file of that name goes.
        for file in recipe.get_mut("files").and_then(Value::as_array_mut).into_iter().flatten().filter_map(Value::as_object_mut) {
            let same = |name: &str| !to.is_empty() && crate::library::model_file(name).to_lowercase() == crate::library::model_file(&to).to_lowercase();
            if file.get("kind") == Some(&json!("checkpoint")) && file.get("name").and_then(Value::as_str).is_some_and(same) {
                file.shift_remove("sha256");
                file.shift_remove("size");
            }
        }
        // {"accept": [{"kind", "name"}]}: the file that has this name here is taken for the one the
        // recipe names, though it is another: from now on it is known by its name alone.
        for one in body.get("accept").and_then(Value::as_array).into_iter().flatten() {
            for file in recipe.get_mut("files").and_then(Value::as_array_mut).into_iter().flatten().filter_map(Value::as_object_mut) {
                if file.get("kind") == one.get("kind") && file.get("name") == one.get("name") {
                    file.shift_remove("sha256");
                    file.shift_remove("size");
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

    /// POST /recipes/read: what a recipe file holds, for the window that shows it. Keeps nothing.
    pub fn answer_read(&self, data: &[u8]) -> (u16, Value) {
        let given = match opened(data) {
            Ok(given) => given,
            Err(refused) => return refused,
        };
        let Some(mut recipe) = clean(&given) else { return not_one() };
        let said = |key: &str| given.get(key).is_some_and(|value| !value.is_null());
        let example = shared_pictures::example_in(&given);
        let inputs = shared_pictures::inputs_in(&given);
        recipe.shift_remove("example");
        recipe.shift_remove("inputs");
        recipe.shift_remove("from_file");
        let shown: Vec<Value> = inputs.iter().map(|(what, at, picture)| json!({"for": what, "at": at, "picture": shared_pictures::thumb(picture)})).collect();
        let lost = given.get("inputs").and_then(Value::as_array).map_or(0, Vec::len).min(MAX_INPUTS).saturating_sub(inputs.len());
        (200, json!({"recipe": recipe, "newer": unread(&given), "broken": said("example") && example.is_none(), "lost": lost,
                     "example": example.map(|made| made.shown()), "inputs": shown}))
    }

    pub fn answer_import(&self, data: &[u8]) -> (u16, Value) {
        let given = match opened(data) {
            Ok(given) => given,
            Err(refused) => return refused,
        };
        match self.take_in(&given, &format!("{:x}", sha2::Sha256::digest(data))) {
            Ok(saved) => (200, json!({"recipe": saved, "recipes": self.list()})),
            Err(refused) => refused.answer("That file is not a recipe."),
        }
    }

}

fn not_one() -> (u16, Value) {
    (400, json!({"error": "That file is not a recipe."}))
}

/// The JSON of a recipe file that was sent, or why it is not taken.
fn opened(data: &[u8]) -> Result<Value, (u16, Value)> {
    if data.is_empty() {
        return Err(not_one());
    }
    if data.len() as u64 > MAX_FILE {
        return Err((400, json!({"error": "That file is too large for a recipe."})));
    }
    let data = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data);
    std::str::from_utf8(data).ok().and_then(|text| serde_json::from_str::<Value>(text).ok()).ok_or_else(not_one)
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
