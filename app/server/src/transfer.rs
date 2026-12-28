//! What someone has in a WebUI of the A1111 family (A1111, Forge, reForge), brought over:
//! GET /transfer names the WebUIs found and those whose model folders are connected, POST
//! /transfer/look {"folder"} counts what is there and what of it is new, POST /transfer/take
//! {"folder", "parts"} brings over the parts asked for, POST /transfer/disconnect {"folder"} lets
//! its model folders go.
//!
//! Nothing in the WebUI is changed, and nothing kept here is replaced: a pack, a preview, a preset
//! or a favourite that is here already stays as it is, so it can be done again for what has been
//! added since. Models are not copied: the folders that are not among the engine's already are
//! named in `model-folders.json` of the data folder, {webui: {kind: [folder, ...]}}, which the
//! engine reads (Works.connect_folders).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::cards::{Cards, Places};
use crate::{card_answers, card_presets, py};

pub const FOLDERS: &str = "model-folders.json";
pub const PARTS: [&str; 6] = ["packs", "previews", "presets", "oldPresets", "favourites", "models"];
/// The folders of a WebUI by the engine's name for their kind; each is one folder of models/, or
/// from the WebUI's own folder where it starts with "/".
const KINDS: [(&str, &[&str]); 7] = [
    ("checkpoints", &["Stable-diffusion"]),
    ("loras", &["Lora", "LyCORIS"]),
    ("vae", &["VAE"]),
    ("embeddings", &["/embeddings", "embeddings"]),
    ("controlnet", &["ControlNet", "/extensions/sd-webui-controlnet/models"]),
    ("upscale_models", &["ESRGAN", "RealESRGAN", "SwinIR", "DAT"]),
    ("text_encoders", &["text_encoder", "text_encoders"]),
];
const MODEL_ENDINGS: [&str; 6] = ["safetensors", "ckpt", "pt", "pth", "bin", "gguf"];
/// How deep under a folder models are looked for, and how many entries at most.
const DEPTH: usize = 6;
const MOST: usize = 50_000;

fn is_webui(folder: &Path) -> bool {
    folder.join("webui.py").is_file() && folder.join("modules").is_dir()
}

/// The place of a folder of KINDS in a WebUI.
fn place(webui: &Path, name: &str) -> PathBuf {
    match name.strip_prefix('/') {
        Some(own) => webui.join(own),
        None => webui.join("models").join(name),
    }
}

/// The folders of a WebUI's models/ for each kind, the first the one to download into: those that
/// are there, else the one the WebUI makes itself.
pub fn model_places(models: &Path) -> Vec<(&'static str, Vec<PathBuf>)> {
    // models/ is looked at under its own name; what stands outside it, beside it.
    let webui = models.parent().unwrap_or(models);
    let at = |name: &str| if name.starts_with('/') { place(webui, name) } else { models.join(name) };
    KINDS
        .iter()
        .map(|(kind, names)| {
            let there: Vec<PathBuf> = names.iter().map(|name| at(name)).filter(|folder| folder.is_dir()).collect();
            let usual = names.iter().find(|name| !name.starts_with('/') || is_webui(webui)).unwrap_or(&names[0]);
            (*kind, if there.is_empty() { vec![at(usual)] } else { there })
        })
        .collect()
}

/// Whether a folder is the models/ of a WebUI: by the WebUI around it, or by its checkpoints'
/// folder, whose name no other program has.
pub fn is_models(folder: &Path) -> bool {
    let named = folder.file_name().is_some_and(|name| name.eq_ignore_ascii_case("models"));
    folder.is_dir() && (named && folder.parent().is_some_and(is_webui) || folder.join(KINDS[0].1[0]).is_dir())
}

/// The WebUIs among Stability Matrix's packages.
fn found() -> Vec<String> {
    let library = std::env::var_os("APPDATA")
        .and_then(|appdata| std::fs::read_to_string(PathBuf::from(appdata).join("StabilityMatrix").join("library.json")).ok())
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| value["LibraryPath"].as_str().map(PathBuf::from));
    let Some(Ok(entries)) = library.map(|library| std::fs::read_dir(library.join("Packages"))) else { return Vec::new() };
    let mut found: Vec<String> = entries.flatten().map(|entry| entry.path()).filter(|folder| is_webui(folder)).map(|folder| folder.to_string_lossy().into_owned()).collect();
    found.sort();
    found
}

/// The Style Grid extension, whatever folder it was cloned into.
fn style_grid_of(webui: &Path) -> Option<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(webui.join("extensions")).ok()?.flatten().map(|entry| entry.path())
        .filter(|folder| folder.join("scripts").join("style_grid.py").is_file()).collect();
    found.sort();
    found.into_iter().next()
}

/// Where its Style Grid keeps presets, favourites and thumbnails: beside the WebUI, or in the
/// extension of an older one.
fn data_of(webui: &Path) -> Vec<PathBuf> {
    std::iter::once(webui.join("style_grid")).chain(style_grid_of(webui).map(|extension| extension.join("data"))).filter(|folder| folder.is_dir()).collect()
}

fn files_in(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    let mut found: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).filter(|path| path.is_file()).collect();
    found.sort();
    found
}

fn json_of(path: &Path) -> Option<Value> {
    let raw = std::fs::read(path).ok()?;
    serde_json::from_slice(raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&raw)).ok()
}

/// Copy a file to a name nobody has, whole or not at all.
fn copied(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Some(folder) = to.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let temp = to.with_file_name(format!("{}.tmp", crate::new_id()));
    let done = std::fs::copy(from, &temp).and_then(|_| if to.exists() { std::fs::remove_file(&temp) } else { std::fs::rename(&temp, to) });
    if done.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    done
}

/// The packs there: (its file, where it goes, "new", "same" or "other" for a different one of
/// that name here). A CSV that is no pack is left out.
fn packs_of(webui: &Path, into: &Path) -> Vec<(PathBuf, PathBuf, &'static str)> {
    let mut found: Vec<(PathBuf, PathBuf, &'static str)> = Vec::new();
    for folder in std::iter::once(webui.to_path_buf()).chain(style_grid_of(webui).map(|extension| extension.join("styles"))) {
        for path in files_in(&folder) {
            let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            if !name.to_lowercase().ends_with(".csv") || found.iter().any(|(_, to, _)| to.file_name().is_some_and(|one| one.to_string_lossy().eq_ignore_ascii_case(&name))) {
                continue;
            }
            let Ok(bytes) = std::fs::read(&path) else { continue };
            let plain = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
            let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(plain);
            let head = reader.byte_records().flatten().next();
            let cell = |at: usize| head.as_ref().and_then(|row| row.get(at)).map(|cell| String::from_utf8_lossy(cell).trim().to_lowercase()).unwrap_or_default();
            if cell(0) != "name" || cell(1) != "prompt" {
                continue;
            }
            let to = into.join(&name);
            let state = match std::fs::read(&to) {
                Err(_) => "new",
                Ok(old) if old == bytes => "same",
                Ok(_) => "other",
            };
            found.push((path, to, state));
        }
    }
    found
}

/// The previews there and where each goes, those here already left out; and how many there are.
fn previews_of(webui: &Path, into: &Path) -> (Vec<(PathBuf, PathBuf)>, usize) {
    let mut all: BTreeMap<String, PathBuf> = BTreeMap::new();
    for path in data_of(webui).iter().flat_map(|data| files_in(&data.join("thumbnails"))) {
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if ["webp", "png", "jpg", "jpeg"].iter().any(|ending| name.to_lowercase().ends_with(&format!(".{ending}"))) {
            all.entry(name).or_insert(path);
        }
    }
    let count = all.len();
    (all.into_iter().map(|(name, path)| (path, into.join("thumbnails").join(name))).filter(|(_, to)| !to.exists()).collect(), count)
}

fn presets_of(webui: &Path) -> Map<String, Value> {
    let mut found = Map::new();
    for given in data_of(webui).iter().filter_map(|data| json_of(&data.join("presets.json"))) {
        for (name, preset) in given.as_object().into_iter().flatten().filter(|(_, preset)| preset["styles"].is_array()) {
            found.entry(name.clone()).or_insert_with(|| preset.clone());
        }
    }
    found
}

/// The presets its presets.json no longer has, from the copies Style Grid makes of it: those beside
/// it (.bak, .bak.2, …) and its backups by day, the newest first.
fn old_presets_of(webui: &Path) -> Map<String, Value> {
    let now = presets_of(webui);
    let mut found = Map::new();
    for data in data_of(webui) {
        let mut copies: Vec<PathBuf> = files_in(&data).into_iter()
            .filter(|path| path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("presets.json.bak"))).collect();
        let mut days: Vec<PathBuf> = std::fs::read_dir(data.join("backups")).into_iter().flatten().flatten()
            .map(|entry| entry.path().join("presets.json")).filter(|path| path.is_file()).collect();
        days.sort();
        copies.extend(days.into_iter().rev());
        for given in copies.iter().filter_map(|path| json_of(path)) {
            for (name, preset) in given.as_object().into_iter().flatten().filter(|(_, preset)| preset["styles"].is_array()) {
                if !now.keys().any(|one| card_presets::same_name(one.trim(), name.trim())) {
                    found.entry(name.clone()).or_insert_with(|| preset.clone());
                }
            }
        }
    }
    found
}

/// The favourites there as (the pack's file, the style): kept as "webui/pack.csv\0name".
fn favourites_of(webui: &Path) -> Vec<(String, String)> {
    let mut found = Vec::new();
    for given in data_of(webui).iter().filter_map(|data| json_of(&data.join("favorites.json"))) {
        for (file, name) in given["items"].as_array().into_iter().flatten().filter_map(Value::as_str).filter_map(|item| item.split_once('\0')) {
            let key = (card_presets::base_name(file).to_string(), name.to_string());
            if !found.contains(&key) {
                found.push(key);
            }
        }
    }
    found
}

/// What a new picture starts with there, for the page to put into the form when asked to.
fn settings_of(webui: &Path) -> Value {
    let mut made = Map::new();
    if let Some(given) = json_of(&webui.join("ui-config.json")) {
        for (key, label) in [("sampler", "Sampling method"), ("scheduler", "Schedule type"), ("steps", "Sampling steps"), ("cfg", "CFG Scale"), ("width", "Width"), ("height", "Height")] {
            let value = &given[format!("txt2img/{label}/value").as_str()];
            let fits = if ["sampler", "scheduler"].contains(&key) { value.as_str().is_some_and(|text| !text.is_empty()) } else { value.as_f64().is_some_and(|number| number > 0.0) };
            if fits {
                made.insert(key.into(), value.clone());
            }
        }
    }
    // 1 is the A1111 family's way to say "the model's own".
    if let Some(skip) = json_of(&webui.join("config.json")).and_then(|given| given["CLIP_stop_at_last_layers"].as_i64()).filter(|skip| (2..=12).contains(skip)) {
        made.insert("clipSkip".into(), json!(skip));
    }
    Value::Object(made)
}

/// The files of models under a folder, by where they truly are; through links.
pub fn models_under(folder: &Path) -> Vec<PathBuf> {
    let (mut left, mut found, mut seen) = (vec![(folder.to_path_buf(), 0)], Vec::new(), 0);
    while let Some((here, depth)) = left.pop() {
        for entry in std::fs::read_dir(&here).into_iter().flatten().flatten() {
            seen += 1;
            if seen > MOST {
                return found;
            }
            let path = entry.path();
            if path.is_dir() {
                if depth < DEPTH {
                    left.push((path, depth + 1));
                }
            } else if path.extension().is_some_and(|ending| MODEL_ENDINGS.contains(&ending.to_string_lossy().to_lowercase().as_str())) {
                found.extend(std::fs::canonicalize(&path));
            }
        }
    }
    found
}

/// The folders the engine reads a kind from, as its facts say.
pub fn read_now(facts: &Value, kind: &str) -> Vec<PathBuf> {
    ["modelFolders", "partFolders", "kitFolders"].iter().flat_map(|key| facts[*key][kind].as_array().into_iter().flatten())
        .filter_map(Value::as_str).filter_map(|folder| std::fs::canonicalize(folder).ok()).collect()
}

/// The folders of models there: every one with models the engine does not read already, by kind,
/// and how many models are new and how many there are. A WebUI of Stability Matrix has links to its
/// shared folders: those are the same models, and are not listed twice.
fn models_of(webui: &Path, facts: &Value) -> (BTreeMap<String, Vec<String>>, usize, usize) {
    let (mut folders, mut new, mut whole) = (BTreeMap::new(), 0, 0);
    for (kind, names) in KINDS {
        let here = read_now(facts, kind);
        let mut taken: Vec<PathBuf> = Vec::new();
        for name in names {
            let folder = place(webui, name);
            let Ok(real) = std::fs::canonicalize(&folder) else { continue };
            if taken.contains(&real) {
                continue;
            }
            taken.push(real);
            let models = models_under(&folder);
            let fresh = models.iter().filter(|path| !here.iter().any(|root| path.starts_with(root))).count();
            whole += models.len();
            new += fresh;
            if fresh > 0 {
                folders.entry(kind.to_string()).or_insert_with(Vec::new).push(folder.to_string_lossy().into_owned());
            }
        }
    }
    (folders, new, whole)
}

/// The connected folders as kept: {webui: {kind: [folder]}}.
pub fn connected(data: &Path) -> Map<String, Value> {
    py::read_kept(&data.join(FOLDERS)).and_then(|kept| kept.as_object().cloned()).unwrap_or_default()
}

/// Every folder of another program that is connected, as the engine names it.
pub fn added(data: &Path) -> Vec<PathBuf> {
    let kinds = connected(data).into_iter().flat_map(|(_, kinds)| kinds.as_object().cloned().unwrap_or_default());
    kinds.flat_map(|(_, all)| all.as_array().cloned().unwrap_or_default()).filter_map(|one| one.as_str().map(PathBuf::from)).collect()
}

/// Folders of a program added to those connected of it already.
pub fn connect(data: &Path, lock: &Mutex<()>, program: &str, folders: BTreeMap<String, Vec<String>>) -> Result<(), (u16, Value)> {
    let _inside = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut kept = connected(data);
    let mut own = kept.get(program).and_then(Value::as_object).cloned().unwrap_or_default();
    for (kind, more) in folders {
        let listed = own.entry(kind).or_insert_with(|| json!([]));
        if !listed.is_array() {
            *listed = json!([]);
        }
        let listed = listed.as_array_mut().expect("made an array above");
        for folder in more {
            if !listed.contains(&json!(folder)) {
                listed.push(json!(folder));
            }
        }
    }
    kept.insert(program.to_string(), Value::Object(own));
    py::write_whole(&data.join(FOLDERS), &py::dumps(&Value::Object(kept))).map_err(|_| (500, json!({"error": "The model folders could not be saved."})))
}

/// GET /transfer
pub fn answer_found(data: &Path) -> Value {
    json!({"found": found(), "connected": connected(data).keys().collect::<Vec<_>>()})
}

fn webui_in(body: &Map<String, Value>) -> Result<PathBuf, (u16, Value)> {
    let folder: PathBuf = Path::new(body.get("folder").and_then(Value::as_str).unwrap_or_default().trim().trim_matches('"')).components().collect(); // with the separators of this system
    if folder.is_absolute() && is_webui(&folder) {
        Ok(folder)
    } else {
        Err((400, json!({"error": "This is not the folder of a WebUI (A1111, Forge or reForge): webui.py is not in it."})))
    }
}

/// Where packs and previews go: the copy of Style Grid's folder, as the set-up puts them.
fn packs_into(places: &Places) -> Option<&Path> {
    places.style_grid.as_deref().or(places.styles.as_deref())
}

/// POST /transfer/look {"folder"}: each part as {"all", "new"}, the packs of a name that is another
/// pack's here, and the settings.
pub fn answer_look(cards: &Cards, places: &Places, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let webui = match webui_in(body) {
        Ok(webui) => webui,
        Err(refused) => return refused,
    };
    let into = packs_into(places).unwrap_or(&places.data);
    let packs = packs_of(&webui, into);
    let (previews, all_previews) = previews_of(&webui, into);
    let presets = presets_of(&webui);
    let kept = card_presets::read(&places.data);
    let new_of = |there: &Map<String, Value>| there.keys().filter(|name| !kept.iter().any(|one| card_presets::same_name(&one.name, name.trim()))).cloned().collect::<Vec<_>>();
    let new_presets = new_of(&presets).len();
    let old_presets = old_presets_of(&webui);
    let new_old = new_of(&old_presets);
    // A favourite counts as new also where its pack is still to come.
    let liked = card_answers::favourites(&places.data);
    let favourites = favourites_of(&webui);
    let sources = card_presets::Sources::of(cards, places);
    let new_favourites = favourites.iter().filter(|(file, name)| !sources.of_file(file).is_some_and(|source| liked.contains(&(source, name.clone())))).count();
    let (folders, new_models, models) = models_of(&webui, facts);
    (200, json!({
        "folder": webui.to_string_lossy(),
        "packs": {"all": packs.len(), "new": packs.iter().filter(|pack| pack.2 == "new").count(),
                  "other": packs.iter().filter(|pack| pack.2 == "other").map(|pack| pack.1.file_name().unwrap_or_default().to_string_lossy()).collect::<Vec<_>>()},
        "previews": {"all": all_previews, "new": previews.len()},
        "presets": {"all": presets.len(), "new": new_presets},
        "oldPresets": {"all": old_presets.len(), "new": new_old.len(), "names": new_old},
        "favourites": {"all": favourites.len(), "new": new_favourites},
        "models": {"all": models, "new": new_models, "folders": folders.values().flatten().collect::<Vec<_>>()},
        "settings": settings_of(&webui),
    }))
}

/// The locks of the files written to.
pub struct Locks<'a> {
    pub presets: &'a Mutex<()>,
    pub favourites: &'a Mutex<()>,
    pub folders: &'a Mutex<()>,
}

/// POST /transfer/take {"folder", "parts"}: how much of each part came over, and what of the
/// presets and favourites names a style no pack here holds.
pub fn answer_take(cards: &Cards, places: &Places, locks: &Locks, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let webui = match webui_in(body) {
        Ok(webui) => webui,
        Err(refused) => return refused,
    };
    let asked: Vec<&str> = body.get("parts").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
    if asked.is_empty() || asked.iter().any(|part| !PARTS.contains(part)) {
        return (400, json!({"error": "Choose what to bring over."}));
    }
    let Some(into) = packs_into(places) else { return (500, json!({"error": "There is no folder for styles."})) };
    let not_copied = |path: &Path, error: std::io::Error| (500, json!({"error": format!("{} could not be copied: {error}. What was copied before it stays; do it again for the rest.", path.to_string_lossy())}));
    let mut answer = Map::new();
    let mut left_out = 0;
    if asked.contains(&"packs") {
        let mut count = 0;
        for (from, to, _) in packs_of(&webui, into).iter().filter(|pack| pack.2 == "new") {
            if let Err(error) = copied(from, to) {
                return not_copied(from, error);
            }
            count += 1;
        }
        answer.insert("packs".into(), json!(count));
    }
    if asked.contains(&"previews") {
        let (missing, _) = previews_of(&webui, into);
        for (from, to) in &missing {
            if let Err(error) = copied(from, to) {
                return not_copied(from, error);
            }
        }
        answer.insert("previews".into(), json!(missing.len()));
    }
    // After the packs: both name styles of theirs.
    for (part, there) in [("presets", presets_of as fn(&Path) -> Map<String, Value>), ("oldPresets", old_presets_of)] {
        if !asked.contains(&part) {
            continue;
        }
        let given = json!({"presets": there(&webui), "missingOnly": true});
        let (status, done) = card_presets::answer_import(cards, places, locks.presets, given.as_object().expect("an object"));
        if status != 200 {
            return (status, done);
        }
        left_out += done["leftOut"].as_u64().unwrap_or(0);
        answer.insert(part.into(), done["added"].clone());
    }
    if asked.contains(&"favourites") {
        let sources = card_presets::Sources::of(cards, places);
        let (mut known, all) = (Vec::new(), favourites_of(&webui));
        for (file, name) in &all {
            match sources.of_file(file).filter(|source| cards.title_of(places, source, name).is_some()) {
                Some(source) => known.push((source, name.clone())),
                None => left_out += 1,
            }
        }
        match card_answers::add_favourites(places, locks.favourites, known) {
            Ok(count) => answer.insert("favourites".into(), json!(count)),
            Err(refused) => return refused,
        };
    }
    if asked.contains(&"models") {
        let (folders, count, _) = models_of(&webui, facts);
        if count > 0 {
            if let Err(refused) = connect(&places.data, locks.folders, &webui.to_string_lossy(), folders) {
                return refused;
            }
        }
        answer.insert("models".into(), json!(count));
    }
    answer.insert("leftOut".into(), json!(left_out));
    (200, Value::Object(answer))
}

/// POST /transfer/disconnect {"folder"}: its models are no longer listed here; they stay where they are.
pub fn answer_disconnect(data: &Path, lock: &Mutex<()>, body: &Map<String, Value>) -> (u16, Value) {
    let _inside = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut kept = connected(data);
    if kept.remove(body.get("folder").and_then(Value::as_str).unwrap_or_default()).is_none() {
        return (404, json!({"error": "This folder is not connected."}));
    }
    if py::write_whole(&data.join(FOLDERS), &py::dumps(&Value::Object(kept))).is_err() {
        return (500, json!({"error": "The model folders could not be saved."}));
    }
    (200, json!({}))
}
