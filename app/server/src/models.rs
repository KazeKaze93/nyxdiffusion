//! The host's model files, as nyxdiffusion/model_index.py says them (the models group, stage 1):
//! what a checkpoint, a LoRA or an embedding is, from what lies beside it (the sidecar .json,
//! a preview) and from the start of a .safetensors file, never by loading it. Kept in the cache
//! file the engine keeps too (models-index.json, by path, size and time), under its lock file,
//! so a folder of hundreds of LoRAs is read once by either program.
//!
//! The folders of each kind are the engine's (ComfyUI's own, extra_model_paths.yaml's
//! included): they come with the host's facts ("modelFolders"). NyxDiffusion's own notes on a
//! model (model-notes.json, model_notes.py) are read here as well. GET /models and
//! GET /models/{kind}/picture answer as Works.answer_models and Works.model_picture did;
//! tests/test_models_read_rust.py holds the two to one answer.

use std::collections::HashMap;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::library::{lora_key, model_file, truthy, Use};
use crate::lockfile::Held;
use crate::py;

pub const KINDS: [&str; 3] = ["checkpoints", "loras", "embeddings"];
const EXTENSIONS: [&str; 7] = [".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".sft"];
const PICTURES: [&str; 8] = [".preview.png", ".preview.jpg", ".preview.jpeg", ".preview.webp", ".png", ".jpg", ".jpeg", ".webp"];
const MOST_HEADER: u64 = 32 * 1024 * 1024;
const MOST_TAGS: usize = 30;
const CACHE_VERSION: f64 = 3.0;

/// The media type of a preview by its ending (model_index.PICTURE_TYPES).
pub fn picture_type(path: &Path) -> &'static str {
    match path.extension().map(|ending| ending.to_string_lossy().to_lowercase()).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        _ => "application/octet-stream",
    }
}

// ------------------------------------------------------------------ paths as Python has them

/// `os.path.realpath` of a path that is there (links and junctions followed, the system's own
/// spelling), or None.
fn realpath(path: &Path) -> Option<PathBuf> {
    let found = std::fs::canonicalize(path).ok()?;
    let text = found.to_string_lossy();
    Some(match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.starts_with(r"UNC\") => PathBuf::from(format!(r"\\{}", &rest[4..])),
        Some(rest) => PathBuf::from(rest),
        None => found,
    })
}

fn is_model(name: &str) -> bool {
    let lower = name.to_lowercase();
    EXTENSIONS.iter().any(|ending| lower.ends_with(ending))
}

/// `int(os.stat(path).st_mtime)`: the seconds as Python's float holds them, cut to a whole.
fn seconds(when: std::io::Result<SystemTime>) -> i64 {
    let Ok(when) = when else { return 0 };
    match when.duration_since(SystemTime::UNIX_EPOCH) {
        Ok(since) => (since.as_secs() as f64 + f64::from(since.subsec_nanos()) * 1e-9) as i64,
        Err(before) => -((before.duration().as_secs() as f64 + f64::from(before.duration().subsec_nanos()) * 1e-9) as i64),
    }
}

/// The folders of a kind, each once by where it really is; those not there left out
/// (ModelIndex.roots).
pub fn roots(folders: &[String]) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = Vec::new();
    for folder in folders {
        if let Some(real) = realpath(Path::new(folder)) {
            if real.is_dir() && !found.contains(&real) {
                found.push(real);
            }
        }
    }
    found
}

/// (root, path) of every model file of the folders, following linked folders, each file once
/// by where it really is (ModelIndex.files: os.walk, the files of a folder in name order).
fn files(roots: &[PathBuf]) -> Vec<(PathBuf, PathBuf)> {
    fn walk(root: &Path, folder: &Path, seen: &mut Vec<PathBuf>, walked: &mut Vec<PathBuf>, found: &mut Vec<(PathBuf, PathBuf)>) {
        // A folder reached a second time (a link back up) is not walked again: its files are
        // already in, and Python's walk would not end.
        if let Some(real) = realpath(folder) {
            if walked.contains(&real) {
                return;
            }
            walked.push(real);
        }
        let Ok(entries) = std::fs::read_dir(folder) else { return };
        let (mut folders, mut names) = (Vec::new(), Vec::new());
        for entry in entries.flatten() {
            let path = entry.path();
            if std::fs::metadata(&path).is_ok_and(|meta| meta.is_dir()) {
                folders.push(path);
            } else {
                names.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        names.sort();
        for name in names {
            if is_model(&name) {
                let path = folder.join(&name);
                let real = realpath(&path).unwrap_or_else(|| path.clone());
                if !seen.contains(&real) {
                    seen.push(real);
                    found.push((root.to_path_buf(), path));
                }
            }
        }
        for inner in folders {
            walk(root, &inner, seen, walked, found);
        }
    }
    let (mut seen, mut found) = (Vec::new(), Vec::new());
    for root in roots {
        let mut walked = Vec::new();
        walk(root, root, &mut seen, &mut walked, &mut found);
    }
    found
}

// ------------------------------------------------------------------ what a file says

/// (metadata, tensor names) of a .safetensors file's header; nothing for another file or a bad
/// header (model_index.read_safetensors).
fn read_header(path: &Path) -> (Map<String, Value>, Vec<String>) {
    let name = path.to_string_lossy().to_lowercase();
    if !(name.ends_with(".safetensors") || name.ends_with(".sft")) {
        return (Map::new(), Vec::new());
    }
    let read = || -> Option<Map<String, Value>> {
        let mut source = std::fs::File::open(path).ok()?;
        let mut length = [0u8; 8];
        source.read_exact(&mut length).ok()?;
        let length = u64::from_le_bytes(length);
        if length == 0 || length > MOST_HEADER {
            return None;
        }
        let mut header = Vec::new();
        source.take(length).read_to_end(&mut header).ok()?;
        match serde_json::from_str::<Value>(std::str::from_utf8(&header).ok()?).ok()? {
            Value::Object(header) => Some(header),
            _ => None,
        }
    };
    let Some(header) = read() else { return (Map::new(), Vec::new()) };
    let meta = match header.get("__metadata__") {
        Some(Value::Object(found)) => found.iter().map(|(key, value)| (key.clone(), Value::String(py::py_str(value)))).collect(),
        _ => Map::new(),
    };
    let names = header.keys().filter(|key| *key != "__metadata__").cloned().collect();
    (meta, names)
}

fn patterns(table: &'static OnceLock<Vec<(Regex, &'static str)>>, given: &[(&str, &'static str)]) -> &'static [(Regex, &'static str)] {
    table.get_or_init(|| given.iter().map(|(pattern, name)| (Regex::new(pattern).unwrap(), *name)).collect())
}

/// What the tensors' names say a file is for, when the metadata does not (BY_TENSORS).
fn base_by_tensors(names: &[String]) -> &'static str {
    static TABLE: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let table = patterns(
        &TABLE,
        &[
            (r"double_stream_modulation_img", "FLUX.2"),
            (r"(^|\.)double_blocks\.\d+\..*single_blocks|^single_blocks\.", "FLUX.1"),
            (r"cap_embedder|context_refiner", "Z-Image"),
            (r"llm_adapter|^net\.blocks\.|lora_unet_blocks_\d+_cross_attn", "Anima"),
            (r"^conditioner\.embedders\.1\.|^lora_te2_", "SDXL"),
            (r"^cond_stage_model\.model\.", "SD 2"),
            (r"^cond_stage_model\.transformer\.|^lora_te_|^lora_te1_|lora_unet_down_blocks_", "SD 1.5"),
        ],
    );
    table.iter().find(|(pattern, _)| names.iter().any(|name| pattern.is_match(name))).map_or("", |(_, name)| name)
}

fn text_of(meta: &Map<String, Value>, key: &str) -> String {
    meta.get(key).map(|value| if truthy(Some(value)) { py::py_str(value) } else { String::new() }).unwrap_or_default()
}

/// What kind of model a file is for, from its header (base_of).
fn base_of(meta: &Map<String, Value>) -> &'static str {
    static TABLE: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let table = patterns(
        &TABLE,
        &[
            (r"flux.?2", "FLUX.2"),
            (r"flux", "FLUX.1"),
            (r"z.?image", "Z-Image"),
            (r"anima|cosmos", "Anima"),
            (r"stable-diffusion-3|sd3", "SD3"),
            (r"sdxl|stable-diffusion-xl", "SDXL"),
            (r"sd.?v?2|stable-diffusion-v2", "SD 2"),
            (r"sd.?v?1|stable-diffusion-v1", "SD 1.5"),
        ],
    );
    for key in ["modelspec.architecture", "ss_base_model_version", "ss_v2", "ss_sd_model_name"] {
        let value = text_of(meta, key).to_lowercase();
        if key == "ss_v2" {
            if value == "true" {
                return "SD 2";
            }
            continue;
        }
        if let Some((_, name)) = table.iter().find(|(pattern, _)| !value.is_empty() && pattern.is_match(&value)) {
            return name;
        }
    }
    ""
}

/// The line of models a file belongs to (line_of).
fn line_of(meta: &Map<String, Value>, file_name: &str, civitai_base: &str) -> &'static str {
    static TABLE: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let table = patterns(&TABLE, &[(r"noob", "NoobAI"), (r"illustrious|illu", "Illustrious"), (r"pony", "Pony"), (r"animagine", "Animagine")]);
    for text in [text_of(meta, "ss_sd_model_name"), text_of(meta, "modelspec.title"), civitai_base.to_string(), file_name.to_string()] {
        let text = text.to_lowercase();
        if let Some((_, name)) = table.iter().find(|(pattern, _)| !text.is_empty() && pattern.is_match(&text)) {
            return name;
        }
    }
    ""
}

/// The tags of a LoRA's training pictures, most frequent first (tags_of).
fn tags_of(meta: &Map<String, Value>) -> Vec<String> {
    let given = text_of(meta, "ss_tag_frequency");
    let Ok(Value::Object(frequency)) = serde_json::from_str::<Value>(if given.is_empty() { "{}" } else { &given }) else { return Vec::new() };
    let mut counts: Vec<(String, i128)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for found in frequency.values() {
        let Value::Object(found) = found else { continue };
        for (tag, count) in found {
            let tag = py::strip(tag).to_string();
            let count = match count {
                Value::Bool(flag) => i128::from(*flag),
                Value::Number(number) => number.as_i64().map(i128::from).or_else(|| number.as_u64().map(i128::from)).unwrap_or_else(|| number.as_f64().unwrap_or(0.0) as i128),
                _ => continue,
            };
            if tag.is_empty() {
                continue;
            }
            match at.get(&tag) {
                Some(place) => counts[*place].1 += count,
                None => {
                    at.insert(tag.clone(), counts.len());
                    counts.push((tag, count));
                }
            }
        }
    }
    counts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    counts.into_iter().take(MOST_TAGS).map(|(tag, _)| tag).collect()
}

/// The sidecar .json beside a model, or nothing (_sidecar).
fn sidecar(stem: &str) -> Map<String, Value> {
    let Ok(raw) = std::fs::read(format!("{stem}.json")) else { return Map::new() };
    match std::str::from_utf8(&raw).ok().and_then(|text| serde_json::from_str::<Value>(text).ok()) {
        Some(Value::Object(found)) => found,
        _ => Map::new(),
    }
}

/// `str(value).isdigit()`: every character a digit, as Python counts digits.
fn is_digits(text: &str) -> bool {
    let digit = |c: char| {
        py::ascii_digit(c).is_some()
            || matches!(c, '²' | '³' | '¹' | '⁰'..='⁹' | '₀'..='₉' | '①'..='⑨' | '⑴'..='⑼' | '⒈'..='⒐' | '⓵'..='⓽' | '❶'..='❾' | '➀'..='➈' | '➊'..='➒')
    };
    !text.is_empty() && text.chars().all(digit)
}

/// The preview beside a model: the first of PICTURES there (_picture).
fn picture_of(stem: &str) -> Option<PathBuf> {
    PICTURES.iter().map(|ending| PathBuf::from(format!("{stem}{ending}"))).find(|path| path.is_file())
}

/// The preferred weight of a sidecar (_number), when it is not 0.
fn weight_of(value: Option<&Value>) -> Value {
    let number = match value {
        None | Some(Value::Bool(_)) => return Value::Null,
        Some(Value::Number(number)) => return if number.as_f64().is_some_and(|one| one != 0.0) { Value::Number(number.clone()) } else { Value::Null },
        Some(other) => py::float(py::strip(&py::py_str(other))),
    };
    match number {
        Some(number) if number != 0.0 && number.is_finite() => json!(number),
        _ => Value::Null,
    }
}

fn stem_of(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    let (stem, _) = py::splitext(&text);
    stem.to_string()
}

/// What is known of one model file without loading it (describe_file).
fn describe(kind: &str, root: &Path, path: &Path) -> Value {
    let stem = stem_of(path);
    let relative = path.strip_prefix(root).map(|inner| inner.to_string_lossy().replace('\\', "/")).unwrap_or_default();
    let name = Path::new(&stem).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let folder = relative.rsplit_once('/').map_or("", |(folder, _)| folder).to_string();
    let side = sidecar(&stem);
    let (meta, tensors) = read_header(path);
    let meta_data = std::fs::metadata(path);
    let version = side.get("modelVersionId").cloned().unwrap_or(Value::Null);
    let side_text = |key: &str| -> String {
        side.get(key).filter(|value| truthy(Some(value))).map(|value| py::strip(&py::py_str(value)).to_string()).unwrap_or_default()
    };
    let is_whole = match &version {
        Value::Bool(_) => true,
        Value::Number(number) => number.is_i64() || number.is_u64(),
        other => is_digits(&if truthy(Some(other)) { py::py_str(other) } else { String::new() }),
    };
    let base = match base_of(&meta) {
        "" => base_by_tensors(&tensors),
        found => found,
    };
    let civitai_base = side.get("baseModel").filter(|value| truthy(Some(value))).map(py::py_str).unwrap_or_default();
    let title = [text_of(&meta, "modelspec.title"), text_of(&meta, "ss_output_name")].into_iter().find(|text| !text.is_empty()).unwrap_or_default();
    let mut entry = Map::new();
    entry.insert("kind".into(), json!(kind));
    entry.insert("name".into(), json!(name));
    entry.insert("file".into(), json!(relative));
    entry.insert("folder".into(), json!(folder));
    entry.insert("size".into(), json!(meta_data.as_ref().map_or(0, std::fs::Metadata::len)));
    entry.insert("modified".into(), json!(seconds(meta_data.and_then(|meta| meta.modified()))));
    entry.insert("picture".into(), json!(picture_of(&stem).is_some()));
    entry.insert("description".into(), json!(side_text("description")));
    entry.insert("triggers".into(), json!(side_text("activation text")));
    entry.insert("weight".into(), weight_of(side.get("preferred weight")));
    entry.insert("notes".into(), json!(side_text("notes")));
    let sha = side.get("sha256").filter(|value| truthy(Some(value))).map(py::py_str).unwrap_or_default().to_lowercase();
    entry.insert("sha256".into(), json!(sha));
    entry.insert(
        "civitai".into(),
        if is_whole { json!({"model": side.get("modelId").cloned().unwrap_or(Value::Null), "version": version}) } else { Value::Null },
    );
    entry.insert("base".into(), json!(base));
    entry.insert("line".into(), json!(if kind == "embeddings" { "" } else { line_of(&meta, &name, &civitai_base) }));
    entry.insert("tags".into(), json!(if kind == "loras" { tags_of(&meta) } else { Vec::new() }));
    entry.insert("title".into(), json!(py::strip(&title)));
    Value::Object(entry)
}

// ------------------------------------------------------------------ the index

/// The cache file as last read or written: its (time, size), and its files.
struct Cached {
    stamp: Option<(SystemTime, u64)>,
    files: Map<String, Value>,
}

pub struct ModelIndex {
    path: PathBuf,
    cached: Mutex<Option<Cached>>,
}

fn stamp_of(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

impl ModelIndex {
    pub fn new(data: &Path) -> ModelIndex {
        ModelIndex { path: data.join("models-index.json"), cached: Mutex::new(None) }
    }

    fn read(&self) -> Map<String, Value> {
        let Ok(raw) = std::fs::read(&self.path) else { return Map::new() };
        let Some(Value::Object(found)) = std::str::from_utf8(&raw).ok().and_then(|text| serde_json::from_str::<Value>(text).ok()) else {
            return Map::new();
        };
        match (found.get("version").and_then(Value::as_f64), found.get("files")) {
            (Some(version), Some(Value::Object(files))) if version == CACHE_VERSION && !matches!(found.get("version"), Some(Value::Bool(_))) => files.clone(),
            _ => Map::new(),
        }
    }

    /// The models of a kind in these folders, by folder and name; with a query, those whose
    /// name, title, trigger words, description or tags hold every word of it (ModelIndex.list).
    pub fn list(&self, kind: &str, folders: &[String], query: &str) -> Vec<Value> {
        if !KINDS.contains(&kind) {
            return Vec::new();
        }
        let mut made: Vec<Value> = Vec::new();
        {
            let mut held = self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut lock = self.path.clone().into_os_string();
            lock.push(".lock");
            let _lock = Held::take(PathBuf::from(lock));
            let now = stamp_of(&self.path);
            if held.as_ref().is_none_or(|cached| cached.stamp != now) {
                *held = Some(Cached { stamp: now, files: self.read() });
            }
            let cached = held.as_mut().expect("read just now");
            let mut changed = false;
            for (root, path) in files(&roots(folders)) {
                let Ok(meta) = std::fs::metadata(&path) else { continue };
                let stem = stem_of(&path);
                let side = PathBuf::from(format!("{stem}.json"));
                let side_seconds = if side.is_file() { seconds(std::fs::metadata(&side).and_then(|meta| meta.modified())) } else { 0 };
                let stamp = json!([meta.len(), seconds(meta.modified()), side_seconds, picture_of(&stem).is_some()]);
                let real = realpath(&path).unwrap_or_else(|| path.clone());
                let key = format!("{kind}|{}", real.to_string_lossy());
                // Also read again when it is reached from another folder now: its file is named
                // from the folder it is found in.
                let relative = path.strip_prefix(&root).map(|inner| inner.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                let fresh = cached.files.get(&key).filter(|kept| truthy(Some(kept))).and_then(Value::as_object).is_some_and(|kept| {
                    kept.get("stamp") == Some(&stamp) && kept.get("entry").and_then(|entry| entry.get("file")) == Some(&json!(relative))
                });
                if !fresh {
                    cached.files.insert(key.clone(), json!({"stamp": stamp, "entry": describe(kind, &root, &path)}));
                    changed = true;
                }
                made.push(cached.files[&key].get("entry").cloned().unwrap_or(Value::Null));
            }
            if changed {
                let text = py::dumps_line(&json!({"version": 3, "files": cached.files}));
                if py::write_whole(&self.path, &text).is_ok() {
                    cached.stamp = stamp_of(&self.path);
                }
            }
        }
        let text_of = |entry: &Value, key: &str| entry.get(key).map(py::py_str).unwrap_or_default();
        let words: Vec<String> = query.to_lowercase().split(py::is_space).filter(|word| !word.is_empty()).map(str::to_string).collect();
        if !words.is_empty() {
            made.retain(|entry| {
                let tags: Vec<String> = entry.get("tags").and_then(Value::as_array).into_iter().flatten().map(py::py_str).collect();
                let text = [text_of(entry, "name"), text_of(entry, "title"), text_of(entry, "triggers"), text_of(entry, "description"), tags.join(" ")]
                    .join(" ")
                    .to_lowercase();
                words.iter().all(|word| text.contains(word.as_str()))
            });
        }
        made.sort_by_cached_key(|entry| (text_of(entry, "folder").to_lowercase(), text_of(entry, "name").to_lowercase()));
        made
    }

    /// The preview of a model named by its file as list() gives it, or None: only a file inside
    /// one of the kind's folders is looked at (ModelIndex.picture).
    pub fn picture(&self, kind: &str, folders: &[String], file: &str) -> Option<PathBuf> {
        if !KINDS.contains(&kind) || file.is_empty() {
            return None;
        }
        let plain = file.replace('\\', "/");
        let parts: Vec<&str> = plain.split('/').collect();
        if parts.iter().any(|part| ["", ".", ".."].contains(part)) || file.contains(':') {
            return None;
        }
        for root in roots(folders) {
            // Not resolved: a subfolder may be a link to another place, and the file is in the
            // kind's folder as far as the host goes.
            let path = parts.iter().fold(root.clone(), |path, part| path.join(part));
            let name = path.to_string_lossy().into_owned();
            if !path.starts_with(&root) || !path.is_file() || !is_model(&name) {
                continue;
            }
            return picture_of(&stem_of(&path));
        }
        None
    }
}

// ------------------------------------------------------------------ the notes

/// `model_notes.key_of`.
fn note_key(kind: &str, file: &str) -> String {
    format!("{kind}/{}", file.replace('\\', "/"))
}

/// NyxDiffusion's own notes on the models, as the file has them now (ModelNotes.all).
pub fn notes(data: &Path) -> Map<String, Value> {
    let Ok(raw) = std::fs::read(data.join("model-notes.json")) else { return Map::new() };
    let Some(Value::Object(found)) = std::str::from_utf8(&raw).ok().and_then(|text| serde_json::from_str::<Value>(text).ok()) else {
        return Map::new();
    };
    match found.get("notes") {
        Some(Value::Object(notes)) => notes.iter().filter(|(_, note)| note.is_object()).map(|(key, note)| (key.clone(), note.clone())).collect(),
        _ => Map::new(),
    }
}

/// The note of a model, by its file, else by its sha256 (a file that was moved); {}
/// (ModelNotes.find).
pub fn note_of(notes: &Map<String, Value>, kind: &str, file: &str, sha256: &str) -> Value {
    const FIELDS: [&str; 5] = ["favourite", "weight", "triggers", "note", "defaults"];
    let mut found = notes.get(&note_key(kind, file));
    if found.is_none() && !sha256.is_empty() {
        let wanted = json!(sha256.to_lowercase());
        found = notes.iter().find(|(key, note)| key.starts_with(&format!("{kind}/")) && note.get("sha256") == Some(&wanted)).map(|(_, note)| note);
    }
    let Some(Value::Object(found)) = found else { return json!({}) };
    Value::Object(FIELDS.iter().filter_map(|field| found.get(*field).map(|value| (field.to_string(), value.clone()))).collect())
}

// ------------------------------------------------------------------ the answers

/// The folders of a kind in the host's facts.
pub fn folders_of(facts: &Value, kind: &str) -> Vec<String> {
    facts.get("modelFolders").and_then(|folders| folders.get(kind)).and_then(Value::as_array).into_iter().flatten().map(py::py_str).collect()
}

/// GET /models (Works.answer_models): query kind, q, sort, favourites.
pub fn answer_models(index: &ModelIndex, data: &Path, facts: &Value, use_of: Option<&[HashMap<String, Use>; 2]>, query: &HashMap<String, String>) -> (u16, Value) {
    let given = |key: &str| query.get(key).cloned().unwrap_or_default();
    let kind = if given("kind").is_empty() { "loras".to_string() } else { given("kind") };
    if !KINDS.contains(&kind.as_str()) {
        return (400, json!({"error": format!("There is no such kind of model: {kind}.")}));
    }
    let table = match kind.as_str() {
        "checkpoints" => use_of.map(|use_of| &use_of[0]),
        "loras" => use_of.map(|use_of| &use_of[1]),
        _ => None,
    };
    let notes = notes(data);
    let text_of = |entry: &Value, key: &str| entry.get(key).map(py::py_str).unwrap_or_default();
    let mut found: Vec<Value> = Vec::new();
    for mut entry in index.list(&kind, &folders_of(facts, &kind), &given("q")) {
        let Some(map) = entry.as_object_mut() else { continue };
        let sha = map.get("sha256").filter(|value| truthy(Some(value))).map(py::py_str).unwrap_or_default();
        let file = map.get("file").map(py::py_str).unwrap_or_default();
        map.insert("mine".into(), note_of(&notes, &kind, &file, &sha));
        if let Some(table) = table {
            let key = if kind == "loras" { lora_key(&text_of(&Value::Object(map.clone()), "name")) } else { model_file(&file).to_lowercase() };
            let row = table.get(&key).copied().unwrap_or_default();
            map.insert("use".into(), json!({"used": row.used, "picked": row.picked, "last": row.last}));
        }
        found.push(entry);
    }
    if ["1", "true"].contains(&given("favourites").as_str()) {
        found.retain(|entry| truthy(entry.get("mine").and_then(|mine| mine.get("favourite"))));
    }
    let number = |entry: &Value, key: &str| entry.get("use").and_then(|row| row.get(key)).and_then(Value::as_f64).unwrap_or(0.0);
    let sort = given("sort");
    if table.is_some() || sort == "recent" {
        let order = |entry: &Value| -> (f64, f64) {
            match sort.as_str() {
                "used" => (-number(entry, "used"), -number(entry, "picked")),
                "picked" => (-number(entry, "picked"), -number(entry, "used")),
                "last" => (-number(entry, "last"), 0.0),
                _ => (-entry.get("modified").and_then(Value::as_f64).unwrap_or(0.0), 0.0),
            }
        };
        // Stable: the same count stays in folder and name order.
        if ["used", "picked", "last", "recent"].contains(&sort.as_str()) {
            found.sort_by(|a, b| order(a).partial_cmp(&order(b)).unwrap_or(std::cmp::Ordering::Equal));
        }
    }
    (200, json!({"kind": kind, "models": found}))
}
