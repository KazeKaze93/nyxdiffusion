//! Handing a recipe to somebody else: the file is built anew from what may go out, field by field,
//! never by taking things out of the recipe that is kept. No folder of this computer, no name of a
//! reference card, no id and no add-on goes into it; its pictures are encoded anew, so nothing
//! that was written into them goes along. The model files are named by their sha256, read by
//! hashes.rs while the window is open; the files themselves never go.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use crate::hashes::Hashes;
use crate::library::lora_key;
use crate::models::ModelIndex;
use crate::pictures::{self, Pixels};
use crate::recipe_files::{each_name, each_text, key_in, needs, with_loras, Locals, State};
use crate::recipes::{self, bare, Recipes, MAX_INPUTS, PARTS};
use crate::shared_pictures::{self, Example};
use crate::{py, references};

/// Files and examples waiting at a time; the oldest goes first.
const KEPT: usize = 4;
const KEPT_PICTURES: usize = 24;
/// The largest picture taken as an example.
pub const MAX_EXAMPLE: usize = references::MAX_BYTES;

/// A picture as it goes into the file: its type, its bytes in base64, and it small for the page.
struct Input {
    kind: &'static str,
    data: String,
    thumb: String,
}

#[derive(Default)]
struct Waiting {
    /// (token, name, bytes) of files made.
    files: VecDeque<(String, String, Vec<u8>)>,
    /// (token, a picture sent up to be the example).
    sent: VecDeque<(String, Example)>,
    /// What was encoded already, by what it was made of.
    examples: VecDeque<(String, Example)>,
    inputs: VecDeque<(String, Arc<Input>)>,
}

#[derive(Default)]
pub struct Handouts {
    waiting: Mutex<Waiting>,
}

/// What a hand-out is made with.
pub struct With<'a> {
    pub recipes: &'a Recipes,
    pub facts: &'a Value,
    pub index: &'a ModelIndex,
    pub hashes: &'a Arc<Hashes>,
    pub data: &'a std::path::Path,
    /// The folder of the library's pictures.
    pub library: PathBuf,
}

fn remember<T>(kept: &mut VecDeque<(String, T)>, key: String, made: T, most: usize) {
    if kept.len() >= most {
        kept.pop_front();
    }
    kept.push_back((key, made));
}

impl Handouts {
    fn waiting(&self) -> std::sync::MutexGuard<'_, Waiting> {
        self.waiting.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The file made under a token: (its name, its bytes).
    pub fn file(&self, token: &str) -> Option<(String, Vec<u8>)> {
        self.waiting().files.iter().find(|(one, _, _)| one == token).map(|(_, name, bytes)| (name.clone(), bytes.clone()))
    }

    /// POST /recipes/example: a picture sent up to be the example of a file.
    pub fn answer_example(&self, data: &[u8]) -> (u16, Value) {
        let Some(made) = pictures::brought(data).and_then(|opened| shared_pictures::example(opened.flat(), false)) else {
            return (400, json!({"error": "That file is not a picture that can be read."}));
        };
        let token = crate::new_id();
        let mut answer = made.shown();
        answer["token"] = json!(token);
        remember(&mut self.waiting().sent, token, made, KEPT);
        (200, answer)
    }

    /// The example asked for: a picture of the library, one sent up, or the one the recipe has.
    fn example(&self, asked: &Value, id: &str, with: &With) -> Result<Option<Example>, (u16, Value)> {
        let gone = || (404, json!({"error": "That picture is not here any more: choose another example."}));
        let text = |key: &str| asked.get(key).and_then(Value::as_str);
        let mut made = if let Some(token) = text("token") {
            self.waiting().sent.iter().find(|(one, _)| one == token).map(|(_, made)| made.clone()).ok_or_else(gone)?
        } else if let Some(picture) = text("picture") {
            let key = format!("library:{picture}");
            let known = self.waiting().examples.iter().find(|(one, _)| *one == key).map(|(_, made)| made.clone());
            match known {
                Some(made) => made,
                None => {
                    let picture = Some(picture).filter(|id| id.len() <= 64 && id.bytes().all(|byte| byte.is_ascii_alphanumeric())).ok_or_else(gone)?;
                    let bytes = std::fs::read(crate::library::picture_file(&with.library, picture, false)).map_err(|_| gone())?;
                    let made = pictures::open(&bytes).and_then(|opened| shared_pictures::example(opened.flat(), false)).ok_or_else(gone)?;
                    remember(&mut self.waiting().examples, key, made.clone(), KEPT_PICTURES);
                    made
                }
            }
        } else if asked.get("own") == Some(&json!(true)) {
            let bytes = with.recipes.example(id).ok_or_else(gone)?;
            let picture = shared_pictures::decoded(&bytes).ok_or_else(gone)?;
            Example { bytes, width: picture.width, height: picture.height, adult: false }
        } else {
            return Ok(None);
        };
        made.adult = asked.get("adult") == Some(&json!(true));
        Ok(Some(made))
    }

    /// One of the pictures the recipe is made from: that of its card here, or the one it carries.
    fn input(&self, recipe_id: &str, what: &str, at: u64, card: &str, with: &With, carried: &mut Option<Vec<(&'static str, u64, Pixels)>>) -> Option<Arc<Input>> {
        let key = format!("{recipe_id}:{what}:{at}:{card}");
        if let Some((_, made)) = self.waiting().inputs.iter().find(|(one, _)| *one == key) {
            return Some(made.clone());
        }
        let picture = references::file(with.data, card, false)
            .and_then(|path| pictures::open(&std::fs::read(path).ok()?).map(|opened| opened.flat()))
            .or_else(|| carried.get_or_insert_with(|| with.recipes.inputs(recipe_id)).iter().find(|(one, place, _)| (*one, *place) == (what, at)).map(|(_, _, picture)| picture.clone()))?;
        let thumb = shared_pictures::thumb(&picture);
        let (kind, bytes) = shared_pictures::input(picture, what != "refs")?;
        let made = Arc::new(Input { kind, data: shared_pictures::encoded(&bytes), thumb });
        remember(&mut self.waiting().inputs, key, made.clone(), KEPT_PICTURES);
        Some(made)
    }

    /// POST /recipes/handout {id, parts, note, example, inputs, pages, read, stop, save}: what the
    /// file would hold now, how large it is and how far its model files are read. `read`: those
    /// not known yet are read; `save`: the file is made, once they all are, and waits under
    /// "token"; with `stop` it is made at once, without the hashes that are not known. The note goes
    /// into the kept recipe too.
    pub fn answer(&self, body: &Map<String, Value>, with: &With) -> (u16, Value) {
        let id = py::id_text(body.get("id"));
        let Some(kept) = with.recipes.get(&id) else {
            return (404, json!({"error": "There is no such recipe."}));
        };
        let says = |key: &str| body.get(key) == Some(&json!(true));
        let (request, controls) = (kept.get("request").cloned().unwrap_or_default(), "controls");
        let list = |what: &str| request.get(what).and_then(Value::as_array).cloned().unwrap_or_default();
        let mut out = outgoing(&kept, body.get("parts"), body.get("note"), with.facts);
        let mut locals = Locals::new(with.facts, with.index);
        let read = files_of(&mut out, &mut locals, body.get("pages"), with);
        if says("stop") {
            with.hashes.let_go(&read.waiting);
        } else if says("read") || says("save") {
            with.hashes.first(&read.waiting);
        }
        // What it is made from, each with whether it goes along: a mask goes with its unit.
        let asked = |what: &str, at: u64| body.get("inputs").and_then(Value::as_array).into_iter().flatten().any(|one| recipes::input_of(one) == recipes::input_of(&json!({"for": what, "at": at})));
        let goes = out.get("request").is_some_and(|request| request.get(controls).is_some() || request.get("refs").is_some());
        let (mut offered, mut inside, mut carried) = (Vec::new(), Vec::new(), None);
        for (what, field) in [(controls, "ref"), ("refs", "id")] {
            for (at, one) in list(what).iter().enumerate().filter(|_| goes) {
                let at = at as u64;
                let card = one.get(field).and_then(Value::as_str).unwrap_or("");
                let Some(picture) = self.input(&id, what, at, card, with, &mut carried) else { continue };
                let mut parts = vec![(what, at, picture.clone())];
                if let Some(mask) = one.get("mask").and_then(Value::as_str).filter(|_| what == controls) {
                    parts.extend(self.input(&id, "masks", at, mask, with, &mut carried).map(|mask| ("masks", at, mask)));
                }
                let size: usize = parts.iter().map(|(_, _, picture)| picture.data.len()).sum();
                let chosen = asked(what, at);
                offered.push(json!({"for": what, "at": at, "what": one.get(if what == controls { "type" } else { "kind" }).cloned().unwrap_or(Value::Null),
                                    "size": size, "picture": picture.thumb, "chosen": chosen}));
                if chosen {
                    inside.extend(parts);
                }
            }
        }
        if inside.len() > MAX_INPUTS {
            return (400, json!({"error": format!("At most {MAX_INPUTS} pictures go into a file, masks among them.")}));
        }
        if !inside.is_empty() {
            out.insert("inputs".into(), inside.iter().map(|(what, at, picture)| json!({"for": what, "at": at, "type": picture.kind, "data": picture.data})).collect());
        }
        let example = match self.example(body.get("example").unwrap_or(&Value::Null), &id, with) {
            Ok(example) => example,
            Err(refused) => return refused,
        };
        if let Some(example) = &example {
            let mut entry = example.about();
            entry["type"] = json!("image/webp");
            entry["data"] = json!(shared_pictures::encoded(&example.bytes));
            out.insert("example".into(), entry);
        }
        let name = file_name(&kept);
        let random = drawn_from(&out, &crate::wildcards::categories);
        let lists = drawn_from(&out, &crate::wildcards::lists);
        let bytes = py::dumps(&Value::Object(out)).into_bytes();
        let too_large = bytes.len() as u64 > recipes::MAX_FILE;
        let mut answer = json!({"name": name, "size": bytes.len(), "tooLarge": too_large, "files": read.rows, "inputs": offered, "random": random, "lists": lists,
                                "reading": !read.waiting.is_empty(), "example": example.map(|made| json!({"width": made.width, "height": made.height, "size": made.bytes.len()}))});
        if says("save") && (read.waiting.is_empty() || says("stop")) {
            if too_large {
                return (400, json!({"error": "The file would be larger than 4 MB: leave some of the pictures out."}));
            }
            let note = body.get("note").and_then(Value::as_str);
            if note.is_some_and(|note| kept.get("note") != Some(&json!(note))) && !kept.contains_key("addon") {
                let (status, refused) = with.recipes.answer_rename(json!({"id": id, "note": note}).as_object().expect("an object"));
                if status != 200 {
                    return (status, refused);
                }
            }
            let token = crate::new_id();
            answer["token"] = json!(token);
            let mut waiting = self.waiting();
            if waiting.files.len() >= KEPT {
                waiting.files.pop_front();
            }
            waiting.files.push_back((token, name, bytes));
        }
        (200, answer)
    }

    /// GET /recipes/{id}/file: the whole recipe with its example, no pictures it was made from, and
    /// the sha256 of the files that are known already.
    pub fn plain(&self, id: &str, with: &With) -> Option<(String, Vec<u8>)> {
        let kept = with.recipes.get(id)?;
        let mut out = outgoing(&kept, None, None, with.facts);
        files_of(&mut out, &mut Locals::new(with.facts, with.index), None, with);
        if let Some(bytes) = kept.get("example").and_then(|_| with.recipes.example(id)) {
            let mut entry = kept["example"].clone();
            entry["type"] = json!("image/webp");
            entry["data"] = json!(shared_pictures::encoded(&bytes));
            out.insert("example".into(), entry);
        }
        Some((file_name(&kept), py::dumps(&Value::Object(out)).into_bytes()))
    }
}

struct Read {
    rows: Vec<Value>,
    waiting: Vec<PathBuf>,
}

/// The categories of styles the words draw from at random, each once, as they are written
/// ("hair", "hair@my_pack"): their styles are in the packs of this computer and do not go along. So
/// it is with the wildcard lists: `named` finds the one or the other in a text.
fn drawn_from(out: &Map<String, Value>, named: &dyn Fn(&str) -> Vec<String>) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut look = |text: &str| {
        for name in named(text) {
            if !found.contains(&name) {
                found.push(name);
            }
        }
    };
    if let Some(Value::Object(request)) = out.get("request") {
        each_text(&mut request.clone(), &mut |text| {
            look(text);
            text.to_string()
        });
    }
    for (_, form) in out.get("axes").and_then(Value::as_object).into_iter().flatten() {
        look(form.get("values").and_then(Value::as_str).unwrap_or(""));
    }
    found
}

/// The files a recipe that goes out works with, put into it, its names made theirs.
fn files_of(out: &mut Map<String, Value>, locals: &mut Locals, pages: Option<&Value>, with: &With) -> Read {
    let (mut rows, mut waiting, mut files, mut names) = (Vec::new(), Vec::new(), Vec::new(), HashMap::new());
    let wanted = needs(out, with.facts);
    let mut called: Vec<String> = wanted.iter().filter(|need| need.kind == "lora" && !need.name.contains('/')).map(|need| lora_key(&need.name)).collect();
    for need in wanted {
        let judged = locals.judge(&need, with.hashes);
        let local = judged.local.filter(|_| judged.state == State::Here);
        let path = local.as_ref().and_then(|local| local.path.clone());
        let mut file = json!({"kind": need.kind, "name": need.name});
        if let Some(local) = &local {
            // Its own name where it is told by that alone (a LoRA by its alias, a file in a folder);
            // one known by its hash keeps the name the recipe has.
            if need.sha256.is_empty() && local.path.is_some() {
                let file_name = bare(&local.file);
                let mut goes = if need.kind == "lora" { stem(file_name) } else { file_name.to_string() };
                if need.kind == "lora" && need.name.contains('/') {
                    // Another of the recipe has this name already: no folder goes out, so a number tells them apart.
                    let (own, ending) = (goes.clone(), file_name[goes.len()..].to_string());
                    let mut number = 2;
                    while called.contains(&goes.to_lowercase()) {
                        goes = format!("{own} {number}");
                        number += 1;
                    }
                    called.push(goes.to_lowercase());
                    file["name"] = json!(format!("{goes}{ending}"));
                } else {
                    file["name"] = json!(file_name);
                }
                names.insert((need.kind, key_in(with.facts, need.kind, &need.name)), goes);
            }
        }
        if let Some(size) = need.size.or(local.as_ref().and_then(|local| local.size)) {
            file["size"] = json!(size);
        }
        let mut row = file.clone();
        let sha = Some(need.sha256.clone()).filter(|sha| !sha.is_empty()).or_else(|| path.as_ref().and_then(|path| with.hashes.known_sha(path)));
        let given = pages.and_then(Value::as_array).into_iter().flatten().find(|page| sha.as_ref().is_some_and(|sha| page.get("sha256") == Some(&json!(sha))));
        let page = given.map(|given| given["page"].clone()).or_else(|| Some(need.page.clone()).filter(|page| !page.is_null())).or_else(|| local.as_ref().map(|local| local.page.clone())).unwrap_or(Value::Null);
        match (sha, path) {
            (Some(sha), _) => {
                file["sha256"] = json!(sha);
                row["sha256"] = json!(sha);
                row["state"] = json!("ready");
            }
            (None, Some(path)) => {
                if let Some((done, total)) = with.hashes.progress(&path) {
                    row["done"] = json!(done);
                    row["total"] = json!(total);
                }
                row["state"] = json!("reading");
                waiting.push(path);
            }
            (None, None) => row["state"] = json!("unknown"),
        }
        if !page.is_null() {
            file["page"] = page.clone();
        }
        row["page"] = page;
        rows.push(row);
        files.push(file);
    }
    // A LoRA in no need (one a plot alone tries) goes without its folder too.
    let mut goes = |kind: &'static str, name: &str| names.get(&(kind, key_in(with.facts, kind, name))).cloned().or_else(|| (kind == "lora").then(|| bare(name).to_string()));
    each_name(out, &mut goes);
    for form in out.get_mut("axes").and_then(Value::as_object_mut).into_iter().flat_map(|axes| axes.iter_mut().map(|(_, form)| form)) {
        if let Some(Value::String(values)) = form.get_mut("values") {
            *values = with_loras(values, &mut |name| goes("lora", name.trim()));
        }
    }
    if !files.is_empty() {
        out.insert("files".into(), Value::Array(files));
        // Cleaned as a file that comes in is: a page is numbers or a repository's name.
        if let Some(clean) = recipes::clean(&Value::Object(out.clone())) {
            match clean.get("files") {
                Some(files) => out.insert("files".into(), files.clone()),
                None => out.shift_remove("files"),
            };
        }
    }
    Read { rows, waiting }
}

fn stem(name: &str) -> String {
    let (stem, ending) = py::splitext(name);
    if [".safetensors", ".pt", ".ckpt", ".bin"].contains(&ending.to_lowercase().as_str()) { stem.to_string() } else { name.to_string() }
}

/// What of an extra of the request goes out, each by its fields.
const CONTROL: [&str; 9] = ["type", "preprocessor", "model", "weight", "start", "end", "mode", "resolution", "settings"];
const REF: [&str; 5] = ["kind", "weight", "box", "turn", "start"];
const REGIONS: [&str; 10] = ["layout", "across", "ratios", "prompts", "negatives", "strength", "bound", "until", "map", "cards"];
const CARD: [&str; 7] = ["source", "name", "title", "category", "prompt", "negative", "written"];
const WHOLE: [&str; 5] = ["kind", "version", "name", "created", "request"];

fn of_fields(given: &Value, fields: &[&str]) -> Value {
    Value::Object(fields.iter().filter_map(|key| Some((key.to_string(), given.get(*key)?.clone()))).collect())
}

fn each_of(given: &Value, fields: &[&str]) -> Value {
    given.as_array().into_iter().flatten().map(|one| of_fields(one, fields)).collect()
}

/// A path of this computer or another, or a model file in a folder, by its file alone.
fn no_folder(text: &str) -> String {
    let absolute = text.starts_with(['/', '\\']) || matches!(text.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic());
    let model = [".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".sft", ".onnx"].iter().any(|ending| text.to_lowercase().ends_with(ending));
    if (absolute || model) && text.contains(['/', '\\']) { bare(text).to_string() } else { text.to_string() }
}

fn no_folders(value: &mut Value) {
    match value {
        Value::String(text) => *text = no_folder(text),
        Value::Array(items) => items.iter_mut().for_each(no_folders),
        Value::Object(map) => map.values_mut().for_each(no_folders),
        _ => {}
    }
}

fn cards_out(cards: &Value) -> Value {
    let mut cards = each_of(cards, &CARD);
    for card in cards.as_array_mut().into_iter().flatten() {
        if let Some(source) = card.get_mut("source") {
            no_folders(source);
        }
    }
    cards
}

/// A kept recipe as it goes out, without its files and pictures.
fn outgoing(kept: &Map<String, Value>, parts: Option<&Value>, note: Option<&Value>, facts: &Value) -> Map<String, Value> {
    let whole = Value::Object(kept.clone());
    let mut given = of_fields(&whole, &WHOLE);
    given["note"] = note.filter(|note| note.is_string()).or(kept.get("note")).cloned().unwrap_or_default();
    // What is left out of the kept one stays left out.
    let held: Vec<&str> = PARTS.iter().map(|(part, _)| *part).collect();
    let among = |list: Option<&Value>, part: &str| list.and_then(Value::as_array).is_none_or(|list| list.iter().any(|one| one == part));
    let chosen: Vec<&str> = held.iter().copied().filter(|part| among(parts, part) && among(kept.get("parts"), part)).collect();
    if chosen.len() < held.len() {
        given["parts"] = json!(chosen);
    }
    for key in ["look", "finish", "axes", "files"] {
        if let Some(value) = kept.get(key) {
            given[key] = value.clone();
        }
    }
    let request = whole.get("request").cloned().unwrap_or_default();
    for (key, value) in request.as_object().into_iter().flatten() {
        given["request"][key] = match key.as_str() {
            "cards" => cards_out(value),
            "controls" => each_of(value, &CONTROL),
            "refs" => each_of(value, &REF),
            "mix" => of_fields(value, &["model", "ratio"]),
            "switch" => of_fields(value, &["model", "at"]),
            "regions" => {
                let mut regions = of_fields(value, &REGIONS);
                if let Some(cards) = value.get("cards").and_then(Value::as_array) {
                    regions["cards"] = cards.iter().map(cards_out).collect();
                }
                regions
            }
            "sampling" => {
                let mut sampling = value.clone();
                no_folders(&mut sampling);
                sampling
            }
            _ => value.clone(),
        };
    }
    let mut out = recipes::clean(&given).unwrap_or_default();
    if chosen.is_empty() {
        // Nothing of it chosen: the name and the note alone, not all of it.
        out.insert("request".into(), json!({"prompt": "", "negative": "", "cards": []}));
        for key in ["finish", "axes", "look", "files"] {
            out.shift_remove(key);
        }
    }
    out.insert("app".into(), json!(env!("CARGO_PKG_VERSION")));
    // One of several LoRAs of a file name keeps the folder until its file is found (files_of).
    let shown = |kind: &str, name: &str| crate::lora_names::find(facts, name).filter(|here| kind == "lora" && here.contains('/')).unwrap_or_else(|| bare(name).to_string());
    each_name(&mut out, &mut |kind, name| Some(shown(kind, name)));
    for form in out.get_mut("axes").and_then(Value::as_object_mut).into_iter().flat_map(|axes| axes.iter_mut().map(|(_, form)| form)) {
        if let Some(Value::String(values)) = form.get_mut("values") {
            *values = with_loras(values, &mut |name| Some(shown("lora", name.trim())));
        }
    }
    out
}

/// What the file is called: the recipe's name in small Latin letters, a Cyrillic one spelt so.
fn file_name(recipe: &Map<String, Value>) -> String {
    const LETTERS: [(char, &str); 37] = [
        ('а', "a"), ('б', "b"), ('в', "v"), ('г', "g"), ('д', "d"), ('е', "e"), ('ё', "e"), ('ж', "zh"), ('з', "z"), ('и', "i"), ('й', "y"), ('к', "k"), ('л', "l"),
        ('м', "m"), ('н', "n"), ('о', "o"), ('п', "p"), ('р', "r"), ('с', "s"), ('т', "t"), ('у', "u"), ('ф', "f"), ('х', "kh"), ('ц', "ts"), ('ч', "ch"), ('ш', "sh"),
        ('щ', "shch"), ('ъ', ""), ('ы', "y"), ('ь', ""), ('э', "e"), ('ю', "yu"), ('я', "ya"), ('і', "i"), ('ї', "yi"), ('є', "ye"), ('ґ', "g"),
    ];
    let name = recipe.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase();
    let latin: String = name.chars().map(|letter| LETTERS.iter().find(|(one, _)| *one == letter).map_or_else(|| letter.to_string(), |(_, spelt)| spelt.to_string())).collect();
    py::file_name(Some(&json!(latin)), "recipe", ".nyxd.json")
}
