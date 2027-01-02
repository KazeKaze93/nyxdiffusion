//! The model files a recipe works with, and which of them are here. A recipe that says the sha256
//! of a file means that file: another one of the same name is not it, and the same one under
//! another name is. Files are told apart by what is known already (the index of hashes, a
//! sidecar), then by their size; only one of the same size is ever read, and only when asked.
//! A recipe without hashes (of before, or of an add-on) goes by the names, as it always did.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::checkpoint_names;
use crate::hashes::Hashes;
use crate::library::{lora_key, model_file};
use crate::lora_names;
use crate::models::{self, ModelIndex};
use crate::recipes::bare;

/// A file a recipe names.
#[derive(Clone, Debug, PartialEq)]
pub struct Need {
    pub kind: &'static str,
    pub name: String,
    pub size: Option<u64>,
    pub sha256: String,
    pub page: Value,
}

/// A model of this computer, as the host calls it.
#[derive(Clone, Debug)]
pub struct Local {
    pub host: String,
    /// From its folder, as it is shown.
    pub file: String,
    pub path: Option<PathBuf>,
    pub size: Option<u64>,
    side_sha: String,
    /// Its page on Civitai, where a sidecar says it.
    pub page: Value,
}

#[derive(Clone, Debug, PartialEq)]
pub enum State {
    /// The very file, or for a recipe that says no hash one of its name.
    Here,
    /// The same name and size, not read yet.
    Unread,
    /// One of the same name, and it is another file.
    Other,
    Missing,
}

pub struct Judged {
    pub state: State,
    pub local: Option<Local>,
    /// Only the name says so: the recipe has no hash of it.
    pub by_name: bool,
    /// Files that may be it and were not read, the likeliest first; and how many could be at all.
    pub unread: Vec<PathBuf>,
    pub alike: usize,
}

/// `<lora:NAME:...>` (and `<lyco:`) tags of a text with each NAME changed; None takes the tag out,
/// with the comma after it.
pub fn with_loras(text: &str, change: &mut dyn FnMut(&str) -> Option<String>) -> String {
    static TAG: OnceLock<Regex> = OnceLock::new();
    let tag = TAG.get_or_init(|| Regex::new(r"(?i)(<(?:lora|lyco):([^<>]*)>)([ \t]*,[ \t]*)?").expect("a fixed pattern"));
    let mut gone = false;
    let made = tag.replace_all(text, |found: &regex::Captures| {
        let inner = &found[2];
        // The colon of a drive is no end of the name.
        let drive = matches!(inner.as_bytes(), [letter, b':', b'\\' | b'/', ..] if letter.is_ascii_alphabetic());
        let end = inner[if drive { 2 } else { 0 }..].find(':').map_or(inner.len(), |at| at + if drive { 2 } else { 0 });
        match change(&inner[..end]) {
            Some(name) => format!("{}{name}{}>{}", &found[1][..6], &inner[end..], found.get(3).map_or("", |comma| comma.as_str())),
            None => {
                gone = true;
                String::new()
            }
        }
    });
    if gone { made.trim_end_matches([' ', '\t', ',']).to_string() } else { made.into_owned() }
}

/// Every text of a request that may name LoRAs, changed: its own, its styles', its regions'.
pub fn each_text(request: &mut Map<String, Value>, change: &mut dyn FnMut(&str) -> String) {
    fn cards(given: Option<&mut Value>, change: &mut dyn FnMut(&str) -> String) {
        for card in given.and_then(Value::as_array_mut).into_iter().flatten() {
            for key in ["prompt", "negative"] {
                if let Some(Value::String(text)) = card.get_mut(key) {
                    *text = change(text);
                }
            }
        }
    }
    for key in ["prompt", "negative"] {
        if let Some(Value::String(text)) = request.get_mut(key) {
            *text = change(text);
        }
    }
    cards(request.get_mut("cards"), change);
    if let Some(Value::Object(regions)) = request.get_mut("regions") {
        for key in ["prompts", "negatives"] {
            for text in regions.get_mut(key).and_then(Value::as_array_mut).into_iter().flatten() {
                if let Value::String(text) = text {
                    *text = change(text);
                }
            }
        }
        for part in regions.get_mut("cards").and_then(Value::as_array_mut).into_iter().flatten() {
            cards(Some(part), change);
        }
    }
}

/// Every model a recipe names, changed: (its kind, its name as written) to the new name, None to
/// leave it as it is; "" for a LoRA takes its tag out. What a plot tries is changed too.
pub fn each_name(recipe: &mut Map<String, Value>, change: &mut dyn FnMut(&'static str, &str) -> Option<String>) {
    fn one(place: Option<&mut Value>, kind: &'static str, change: &mut dyn FnMut(&'static str, &str) -> Option<String>) {
        if let Some(Value::String(name)) = place {
            if let Some(new) = (!name.is_empty()).then(|| change(kind, name)).flatten() {
                *name = new;
            }
        }
    }
    if let Some(Value::Object(request)) = recipe.get_mut("request") {
        one(request.get_mut("model"), "checkpoint", change);
        for key in ["mix", "switch"] {
            one(request.get_mut(key).and_then(|other| other.get_mut("model")), "checkpoint", change);
        }
        each_text(request, &mut |text| {
            with_loras(text, &mut |name| {
                let name = name.trim();
                match change("lora", name) {
                    None => Some(name.to_string()),
                    Some(new) if new.is_empty() => None,
                    new => new,
                }
            })
        });
        one(request.get_mut("vae"), "vae", change);
        for unit in request.get_mut("controls").and_then(Value::as_array_mut).into_iter().flatten() {
            one(unit.get_mut("model"), "controlnet", change);
        }
    }
    one(recipe.get_mut("finish").and_then(|finish| finish.get_mut("upscaler")), "upscaler", change);
    for form in recipe.get_mut("axes").and_then(Value::as_object_mut).into_iter().flat_map(|axes| axes.iter_mut().map(|(_, form)| form)) {
        one(form.get_mut("lora"), "lora", change);
        if form.get("kind") == Some(&json!("model")) {
            if let Some(Value::String(values)) = form.get_mut("values") {
                // As a plot reads them: a line or a comma each.
                static PIECE: OnceLock<Regex> = OnceLock::new();
                let piece = PIECE.get_or_init(|| Regex::new(r"[^\n,]+").expect("a fixed pattern"));
                *values = piece
                    .replace_all(values, |found: &regex::Captures| {
                        let (text, name) = (&found[0], found[0].trim());
                        if name.is_empty() { text.to_string() } else { change("checkpoint", name).map_or_else(|| text.to_string(), |new| text.replace(name, &new)) }
                    })
                    .into_owned();
            }
        }
    }
}

/// What a name is known by here: a LoRA by the host's own name for it, its folder in it where
/// several files have the name; anything else as `key_of` says.
pub fn key_in(facts: &Value, kind: &str, name: &str) -> String {
    if kind != "lora" {
        return key_of(kind, name);
    }
    if let Some(here) = lora_names::find(facts, name) {
        return here.to_lowercase();
    }
    // One of a folder that is not here is not the one of that name in another folder.
    let key = lora_key(name);
    let several = facts.get("loraFiles").and_then(Value::as_object).is_some_and(|files| files.keys().any(|one| lora_key(one) == key));
    if several && name.contains(['/', '\\']) { name.trim().replace('\\', "/").to_lowercase() } else { key }
}

/// Two names of one file, as each kind is called.
fn key_of(kind: &str, name: &str) -> String {
    if kind == "lora" { lora_key(name) } else { model_file(name).to_lowercase() }
}

/// An upscaler that is a way of resizing, with no file of its own.
fn no_file(kind: &str, name: &str) -> bool {
    kind == "upscaler" && ![".safetensors", ".pth", ".pt", ".ckpt", ".bin", ".gguf", ".sft"].iter().any(|ending| name.to_lowercase().ends_with(ending))
}

/// The files a recipe works with, each once, with what it says of them. An upscaler that is no
/// file is one only where the host does not have it.
pub fn needs(recipe: &Map<String, Value>, facts: &Value) -> Vec<Need> {
    let mut found: Vec<Need> = Vec::new();
    let said = recipe.get("files").and_then(Value::as_array);
    let mut look = recipe.clone();
    // What a plot tries is not what the recipe works with.
    look.shift_remove("axes");
    each_name(&mut look, &mut |kind, name| {
        if no_file(kind, name) && names_of(facts, kind).iter().any(|one| one == name) {
            return None;
        }
        let key = key_in(facts, kind, name);
        if key.is_empty() || found.iter().any(|one| one.kind == kind && key_in(facts, kind, &one.name) == key) {
            return None;
        }
        let about = said.into_iter().flatten().find(|file| file.get("kind") == Some(&json!(kind)) && file.get("name").and_then(Value::as_str).is_some_and(|name| key_in(facts, kind, name) == key));
        let text = |key: &str| about.and_then(|about| about.get(key)).and_then(Value::as_str);
        found.push(Need {
            kind,
            name: text("name").map_or_else(|| lora_names::find(facts, name).filter(|_| kind == "lora" && key.contains('/')).unwrap_or_else(|| bare(name).to_string()), str::to_string),
            size: about.and_then(|about| about.get("size")).and_then(Value::as_u64),
            sha256: text("sha256").unwrap_or("").to_string(),
            page: about.and_then(|about| about.get("page")).cloned().unwrap_or(Value::Null),
        });
        None
    });
    found.sort_by_key(|need| crate::recipes::FILE_KINDS.iter().position(|kind| *kind == need.kind));
    found
}

/// The names the host has for the models of a kind.
fn names_of(facts: &Value, kind: &str) -> Vec<String> {
    let listed = |value: Option<&Value>| -> Vec<String> { value.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect() };
    match kind {
        "checkpoint" => listed(facts.get("models")),
        "lora" => listed(facts.get("loras")),
        "vae" => listed(facts.get("vaes")),
        "upscaler" => listed(facts.get("upscalers")),
        _ => {
            let mut all: Vec<String> = facts.get("controls").and_then(Value::as_object).into_iter().flatten().flat_map(|(_, has)| listed(has.get("models"))).collect();
            all.sort();
            all.dedup();
            all
        }
    }
}

/// The models of this computer, each kind looked up once and only when it is asked for.
pub struct Locals<'a> {
    facts: &'a Value,
    index: &'a ModelIndex,
    found: HashMap<&'static str, Vec<Local>>,
}

impl<'a> Locals<'a> {
    pub fn new(facts: &'a Value, index: &'a ModelIndex) -> Locals<'a> {
        Locals { facts, index, found: HashMap::new() }
    }

    fn of(&mut self, kind: &'static str) -> &[Local] {
        let (facts, index) = (self.facts, self.index);
        self.found.entry(kind).or_insert_with(|| listed(facts, index, kind))
    }

    /// Which file of this computer a need is.
    pub fn judge(&mut self, need: &Need, hashes: &Hashes) -> Judged {
        let facts = self.facts;
        let key = key_in(facts, need.kind, &need.name);
        let alias = (need.kind == "lora").then(|| self.facts.get("loraAliases").and_then(Value::as_object).into_iter().flatten().find(|(alias, _)| alias.to_lowercase() == key).and_then(|(_, name)| name.as_str()).map(|name| key_in(facts, "lora", name))).flatten();
        let all = self.of(need.kind);
        // A name of the host is its own key.
        let host_key = |local: &Local| if need.kind == "lora" { local.host.to_lowercase() } else { key_of(need.kind, &local.host) };
        // A1111 writes a checkpoint without its ending.
        let no_ending = need.kind == "checkpoint" && checkpoint_names::is_bare(&need.name);
        let named = |local: &&Local| host_key(local) == key || (no_ending && checkpoint_names::stem(bare(&local.host)) == key) || alias.as_ref().is_some_and(|alias| *alias == host_key(local));
        let same = all.iter().find(named);
        let differs = |local: &Local| matches!((need.size, local.size), (Some(one), Some(other)) if one != other);
        if need.sha256.is_empty() {
            let state = match same {
                Some(local) if differs(local) => State::Other,
                Some(_) => State::Here,
                None => State::Missing,
            };
            return Judged { state, local: same.cloned(), by_name: true, unread: Vec::new(), alike: 0 };
        }
        let mut judged = Judged { state: State::Missing, local: None, by_name: false, unread: Vec::new(), alike: 0 };
        // The one of that name first: it is the likeliest.
        for local in same.into_iter().chain(all.iter().filter(|local| !same.is_some_and(|one| one.path == local.path))) {
            let Some(path) = local.path.as_ref().filter(|_| !differs(local)) else { continue };
            let is_named = same.is_some_and(|one| one.path == local.path);
            let known = need.size.is_some() || is_named;
            let sha = known.then(|| hashes.known_sha(path)).flatten().or_else(|| Some(local.side_sha.clone()).filter(|sha| !sha.is_empty()));
            judged.alike += usize::from(known);
            match sha {
                Some(sha) if sha == need.sha256 => {
                    if judged.state != State::Here {
                        judged.state = State::Here;
                        judged.local = Some(local.clone());
                    }
                }
                Some(_) => {}
                None if known => {
                    judged.unread.push(path.clone());
                    if is_named {
                        judged.state = State::Unread;
                        judged.local = Some(local.clone());
                    }
                }
                None => {}
            }
        }
        if let (State::Missing, Some(local)) = (&judged.state, same) {
            // A host that does not say where its models are is taken at its word.
            judged.state = if local.path.is_some() { State::Other } else { State::Here };
            judged.by_name = local.path.is_none();
            judged.local = Some(local.clone());
        }
        judged
    }
}

/// The sha256 of the checkpoints by their names here, where it is known; nothing is read for it.
pub fn checkpoint_shas<'a>(facts: &'a Value, index: &'a ModelIndex, hashes: &'a Hashes) -> impl Fn(&str) -> String + 'a {
    let all: OnceLock<Vec<Local>> = OnceLock::new();
    move |name| {
        let local = all.get_or_init(|| listed(facts, index, "checkpoint")).iter().find(|local| local.host == name);
        local.and_then(|local| local.path.as_ref().and_then(|path| hashes.known_sha(path)).or_else(|| Some(local.side_sha.clone()))).unwrap_or_default()
    }
}

fn listed(facts: &Value, index: &ModelIndex, kind: &'static str) -> Vec<Local> {
    let plain = |name: &str| {
        static HASH: OnceLock<Regex> = OnceLock::new();
        let name = HASH.get_or_init(|| Regex::new(r"\s*\[[0-9a-fA-F]+\]\s*$").expect("a fixed pattern")).replace(name, "").replace('\\', "/").to_lowercase();
        if kind == "lora" { lora_key(&name) } else { name }
    };
    let text = |entry: &Value, key: &str| entry.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    let files: Vec<Local> = match kind {
        "checkpoint" | "lora" => models::shown_at(index, facts, if kind == "lora" { "loras" } else { "checkpoints" }, "")
            .into_iter()
            .map(|(entry, path)| {
                let page = entry.get("civitai").filter(|page| page["model"].is_u64() && page["version"].is_u64());
                Local { host: String::new(), file: text(&entry, "file"), path: Some(path), size: entry.get("size").and_then(Value::as_u64), side_sha: text(&entry, "sha256"),
                        page: page.map_or(Value::Null, |page| json!({"site": "civitai", "model": page["model"], "version": page["version"]})) }
            })
            .collect(),
        _ => {
            let folder = match kind { "vae" => "vae", "controlnet" => "controlnet", _ => "upscale_models" };
            models::named_under(&models::download_folders_of(facts, folder))
                .into_iter()
                .map(|(file, path)| Local { host: String::new(), file, size: std::fs::metadata(&path).ok().map(|meta| meta.len()), path: Some(path), side_sha: String::new(), page: Value::Null })
                .collect()
        }
    };
    let mut by_name: HashMap<String, usize> = HashMap::new();
    let mut by_file: HashMap<String, usize> = HashMap::new();
    for (at, local) in files.iter().enumerate() {
        by_name.entry(plain(&local.file)).or_insert(at);
        by_file.entry(plain(bare(&local.file))).or_insert(at);
    }
    names_of(facts, kind)
        .into_iter()
        .map(|host| {
            let own = (kind == "lora").then(|| lora_names::file(facts, &host)).flatten().and_then(|file| files.iter().position(|local| local.file.eq_ignore_ascii_case(file)));
            let at = own.as_ref();
            let at = at.or_else(|| by_name.get(&plain(&host)).or_else(|| (bare(&host) == host).then(|| by_file.get(&plain(&host))).flatten()));
            match at {
                Some(at) => Local { host, ..files[*at].clone() },
                None => Local { file: host.replace('\\', "/"), host, path: None, size: None, side_sha: String::new(), page: Value::Null },
            }
        })
        .collect()
}

/// The files of a recipe with where each stands, as the page shows them.
pub fn shown(recipe: &Map<String, Value>, facts: &Value, index: &ModelIndex, hashes: &Hashes) -> Value {
    shown_with(recipe, &mut Locals::new(facts, index), hashes)
}

/// Where a need stands, and how far the file that may be it is read. One that was still being read
/// as it was judged and is read by now is judged anew: else it would pass for one never read, and
/// the page, which asks again only while something is read, would leave it at that.
fn stands(locals: &mut Locals, need: &Need, hashes: &Hashes, progress: &mut dyn FnMut(&std::path::Path) -> Option<(u64, u64)>) -> (Judged, Option<(u64, u64)>) {
    let judged = locals.judge(need, hashes);
    if judged.state == State::Here || judged.unread.is_empty() {
        return (judged, None);
    }
    match judged.unread.iter().find_map(|path| progress(path)) {
        None => (locals.judge(need, hashes), None),
        reading => (judged, reading),
    }
}

pub fn shown_with(recipe: &Map<String, Value>, locals: &mut Locals, hashes: &Hashes) -> Value {
    let rows = needs(recipe, locals.facts).into_iter().map(|need| {
        let (judged, reading) = stands(locals, &need, hashes, &mut |path| hashes.progress(path));
        let state = match (&judged.state, reading) {
            (_, Some(_)) => "reading",
            (State::Here, _) => "here",
            (State::Unread, _) => "unread",
            (State::Other, _) => "other",
            (State::Missing, _) => "missing",
        };
        let mut row = json!({"kind": need.kind, "name": need.name, "size": need.size.or_else(|| judged.local.as_ref().filter(|_| judged.state == State::Here).and_then(|local| local.size)),
                             "sha256": need.sha256, "page": need.page, "state": state, "byName": judged.by_name,
                             "unread": if judged.state == State::Here { 0 } else { judged.unread.len() }});
        // One of its name and size is used, though it was not compared.
        if judged.state == State::Unread {
            row["local"] = json!(true);
        }
        if let Some(local) = judged.local.filter(|local| judged.state == State::Here && key_of(need.kind, &need.name) != key_of(need.kind, &local.file)) {
            row["as"] = json!(local.file);
        }
        if let Some((done, total)) = reading {
            row["done"] = json!(done);
            row["total"] = json!(total);
            row["at"] = json!(judged.alike + 1 - judged.unread.len());
            row["of"] = json!(judged.alike);
        }
        row
    });
    let mut rows: Vec<Value> = rows.collect();
    rows.extend(add_ons(recipe, locals.facts));
    Value::Array(rows)
}

/// The add-ons whose sampling options and steps of Adjust a recipe has, as rows beside its files:
/// one that is not here, is off or no longer has all of them is missing.
fn add_ons(recipe: &Map<String, Value>, facts: &Value) -> Vec<Value> {
    let options = facts.get("samplingOptions").and_then(Value::as_array);
    let sampling = recipe.get("request").and_then(|request| request.get("sampling")).and_then(Value::as_object).into_iter().flatten().filter(|(_, asked)| asked.is_object() || **asked == json!(true))
        .filter_map(|(name, _)| name.split_once(':').map(|(id, _)| (id, options.into_iter().flatten().any(|one| one.get("name").and_then(Value::as_str) == Some(name)))));
    let steps = recipe.get("look").and_then(|look| look.get("steps")).and_then(Value::as_array).into_iter().flatten().filter_map(|step| step.get("op").and_then(Value::as_str))
        .filter_map(|op| op.strip_prefix("addon:").and_then(|name| name.split_once(':')).map(|(id, _)| (id, crate::adjust::added(op).is_some())));
    let mut found: Vec<(&str, bool)> = Vec::new();
    for (id, here) in sampling.chain(steps) {
        match found.iter_mut().find(|(one, _)| *one == id) {
            Some((_, all)) => *all &= here,
            None => found.push((id, here)),
        }
    }
    found.into_iter().map(|(id, here)| json!({"kind": "addon", "name": id, "size": null, "sha256": "", "page": null, "state": if here { "here" } else { "missing" }, "byName": false, "unread": 0})).collect()
}

/// POST /recipes/files: `recipe` as POST /recipes/read gave it, or the `id` of a kept one.
/// `read`: the files that may be the ones it names are read now, all of them or those of
/// {"kind", "name"} rows; `stop`: they are let go of; `again`: the models are listed anew first.
pub fn answer_files(recipe: &Map<String, Value>, body: &Map<String, Value>, facts: &Value, index: &ModelIndex, hashes: &Arc<Hashes>) -> (u16, Value) {
    let mut locals = Locals::new(facts, index);
    let asked = |key: &str, need: &Need| match body.get(key) {
        Some(Value::Bool(all)) => *all,
        Some(Value::Array(rows)) => rows.iter().any(|row| row.get("kind") == Some(&json!(need.kind)) && row.get("name") == Some(&json!(need.name))),
        _ => false,
    };
    let (mut wanted, mut left) = (Vec::new(), Vec::new());
    for need in needs(recipe, facts) {
        let judged = locals.judge(&need, hashes);
        // Found: the others that could have been it need not be read.
        if judged.state == State::Here || asked("stop", &need) {
            left.extend(judged.unread);
        } else if asked("read", &need) {
            wanted.extend(judged.unread);
        }
    }
    left.retain(|path| !wanted.contains(path));
    hashes.let_go(&left);
    hashes.first(&wanted);
    (200, json!({"files": shown_with(recipe, &mut locals, hashes)}))
}

/// What a recipe's files are called here, put into it: one known by its hash under the name it
/// has here, one that is another file of the same name left out, and so is a LoRA that is not
/// here: its tag would fail the generation. Notes on each; on LoRAs only where the `words` are taken.
pub fn put_in(recipe: &mut Map<String, Value>, facts: &Value, index: &ModelIndex, hashes: &Hashes, words: bool) -> Vec<String> {
    let mut locals = Locals::new(facts, index);
    let (mut notes, mut names, mut by_name) = (Vec::new(), HashMap::new(), std::collections::HashSet::new());
    let mut wanted = needs(recipe, facts);
    // A plot's checkpoints are known by their files, as the request's are.
    each_name(&mut recipe.clone(), &mut |kind, name| {
        let key = key_in(facts, kind, name);
        if !key.is_empty() && !no_file(kind, name) && !wanted.iter().any(|one| one.kind == kind && key_in(facts, kind, &one.name) == key) {
            wanted.push(Need { kind, name: if key.contains('/') { name.to_string() } else { bare(name).to_string() }, size: None, sha256: String::new(), page: Value::Null });
        }
        None
    });
    for need in wanted {
        let judged = locals.judge(&need, hashes);
        if need.kind == "checkpoint" && judged.by_name && judged.state == State::Here {
            by_name.insert(key_in(facts, need.kind, &need.name));
        }
        let new = match (judged.state, judged.local) {
            (State::Here, Some(local)) => Some(local.host),
            (State::Unread, Some(local)) => {
                notes.push(format!("Found by its name and size, its contents were not compared: {}.", need.name));
                Some(local.host)
            }
            (State::Other, _) => {
                notes.push(format!("Not used, the file of that name here is another one: {}.", need.name));
                Some(String::new())
            }
            // The other kinds are said to be missing where they are put into the form.
            (State::Missing, _) if need.kind == "lora" && facts.get("loras").is_some_and(Value::is_array) => {
                if words {
                    notes.push(format!("The LoRA {} is not here: left out.", need.name));
                }
                Some(String::new())
            }
            _ => None,
        };
        if let Some(new) = new {
            names.insert((need.kind, key_in(facts, need.kind, &need.name)), new);
        }
    }
    let models = names_of(facts, "checkpoint");
    let sha_of = checkpoint_shas(facts, index, hashes);
    each_name(recipe, &mut |kind, name| {
        if kind == "checkpoint" && by_name.contains(&key_in(facts, kind, name)) {
            // Several files may have the name: the folder it was written with tells them apart.
            let found = checkpoint_names::find(name, "", &models, &sha_of);
            if let Some(note) = checkpoint_names::note(name, &found).filter(|note| !notes.contains(note)) {
                notes.push(note);
            }
            return found.name;
        }
        // The name as the host has it needs no other.
        let new = names.get(&(kind, key_in(facts, kind, name)))?;
        // A LoRA told by its hash may be the other one of that name.
        let other = kind == "lora" && !new.eq_ignore_ascii_case(name) && lora_names::file(facts, new).is_some();
        (new.is_empty() || other || !names_of(facts, kind).iter().any(|one| one == name)).then(|| new.clone())
    });
    notes
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [RECIPE-027] A LoRA left out leaves no empty place between the commas; one that stays
    /// keeps what is written round it.
    #[test]
    fn a_tag_taken_out_goes_with_its_comma() {
        let without = |text: &str| with_loras(text, &mut |name| (name != "gone").then(|| name.to_string()));
        assert_eq!(without("snow, <lora:gone:0.6>, best quality"), "snow, best quality");
        assert_eq!(without("snow, <lora:gone:0.6>"), "snow");
        assert_eq!(without("<lora:gone:1>,snow"), "snow");
        assert_eq!(without("a coat <LoRA:gone:1:lbw=XL> in snow"), "a coat  in snow");
        assert_eq!(without("snow, <lora:here:0.6> , quality, "), "snow, <lora:here:0.6> , quality, ");
    }

    /// [RECIPE-030] A file read to its end between the two questions, whether it is the one and
    /// whether it is being read, passed for one never read, and the page left it at that.
    #[test]
    fn a_file_read_to_its_end_meanwhile_is_told_at_once() {
        let root = std::env::temp_dir().join(format!("nyxd-recipe-files-{}", std::process::id()));
        let folder = root.join("vae");
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("other.safetensors");
        std::fs::write(&path, b"the contents").unwrap();
        let facts = json!({"vaes": ["other.safetensors"], "partFolders": {"vae": [folder.to_string_lossy()]}});
        let (index, hashes) = (ModelIndex::new(&root), Hashes::new(&root));
        let need = Need { kind: "vae", name: "soft.safetensors".into(), size: Some(12), sha256: crate::hashes::sha256_of(&path).unwrap(), page: Value::Null };
        let mut locals = Locals::new(&facts, &index);
        let never = stands(&mut locals, &need, &hashes, &mut |path| hashes.progress(path));
        assert_eq!((never.0.state, never.0.unread.len(), never.1), (State::Missing, 1, None));
        hashes.first(std::slice::from_ref(&path));
        let (judged, reading) = stands(&mut locals, &need, &hashes, &mut |path| {
            while hashes.pending() > 0 {
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
            hashes.progress(path)
        });
        assert_eq!((judged.state, judged.local.map(|local| local.host), reading), (State::Here, Some("other.safetensors".into()), None));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
