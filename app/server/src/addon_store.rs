//! The add-ons as the page keeps them (nyxdiffusion/addons.py, `Addons` and `check`): listed with
//! what is in them, a .zip unpacked into <data>/addons/.incoming and checked there, moved in when
//! the page says so, switched on and off, removed. Which are on, and which add-ons' code is
//! trusted, is <data>/addons.json, written as Python writes it. The engine reads the add-ons'
//! sampling options and code: it is told after each change (`/worker/addons/changed`), and says
//! why an add-on that is on could not be loaded (`/worker/addons/failed`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::addons::{linked, text, API, ID, MANIFEST, MAX_MANIFEST, STATE};
use crate::py;

const KINDS: [(&str, &[&str]); 14] = [
    ("cards", &[".csv"]),
    ("luts", &[".cube"]),
    ("fonts", &[".ttf", ".otf", ".ttc"]),
    ("looks", &[".json"]),
    ("recipes", &[".json"]),
    ("setups", &[".json"]),
    ("sampling", &[".json", ".py"]),
    ("adjust", &[".json", ".py"]),
    ("fix", &[".json", ".py"]),
    ("wildcards", &[".txt"]),
    ("mockups", &[".json", ".png", ".jpg", ".jpeg", ".webp"]),
    ("themes", &[".json", ".wav", ".ogg", ".mp3", ".flac"]), // a theme and the sounds it brings
    ("locales", &[".json"]),
    ("stations", &[".json"]), // a station's description; its page is the folder of the same name beside it
];
const CODE: &str = ".py";
/// The files a station's page may have, in stations/<name>/ and folders in it, at most PAGE_DEPTH deep.
pub const PAGE: [&str; 18] = [
    ".html", ".htm", ".js", ".mjs", ".css", ".json", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".woff", ".woff2", ".ttf", ".otf", ".txt", ".md",
];
const PAGE_DEPTH: usize = 8;
/// What a station's page may ask the app for, each only when its description lists it.
const ASKS: [&str; 4] = ["pictures.picked", "picture.read", "picture.add", "notify"];
/// The signs a tool of Fix or a station may name; any other is shown as a piece of a puzzle.
const ICONS: [&str; 10] = ["brush", "wand", "sparkles", "palette", "scissors", "layers", "sun", "droplet", "grid", "shapes"];
const MAX_SETTINGS: usize = 16;
const BESIDE: [&str; 6] = [".png", ".jpg", ".jpeg", ".webp", ".md", ".txt"];
const BESIDE_NAMES: [&str; 3] = ["license", "licence", "copying"];
pub const COVERS: [&str; 4] = ["cover.png", "cover.jpg", "cover.jpeg", "cover.webp"];
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_FILES: usize = 5000;
/// A description of sampling/, adjust/, fix/ or stations/, a file of looks/.
pub const MAX_JSON: u64 = 1024 * 1024;
const INCOMING: &str = ".incoming";
/// Where the version an update took the place of stays when there is no bin for it. No ID has a space.
const FORMER: &str = "former versions";
/// The engine's mark of the add-on whose code it is loading (`Addons.loading` in addons.py): there
/// for the moment that takes, and for as long as the code hangs or once it has ended the engine.
const LOADING: &str = "addons-loading.json";
const NOT_SAVED: &str = "The choice could not be saved.";
const NOT_DELETED: &str = "The add-on is off, but a file of it is in use, so it is not deleted. Close what uses it and delete it again.";
pub const NOT_LOADED: &str = "The engine has not got through loading its code: it hangs there, or ended the engine. Restart the engine: it starts without this add-on.";
const TRUST: &str = "runs its own code in the engine, with the same rights as you: it can read and change your files, read the saved keys of Civitai and Hugging Face, and use the network. Switch it on only if you trust whoever made it.";
const PICTURES: [&str; 4] = [".png", ".jpg", ".jpeg", ".webp"];
const TEMPLATE_FILE: u64 = 64 * 1024;
const TEMPLATE_SIDE: u32 = 4096;

fn pattern(cell: &'static std::sync::OnceLock<Regex>, text: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(text).expect("a fixed pattern"))
}

fn option_name() -> &'static Regex {
    static P: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    pattern(&P, r"^[a-z0-9][a-z0-9-]{0,39}$")
}

fn setting_name() -> &'static Regex {
    static P: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    pattern(&P, r"^[a-z_][a-z0-9_]{0,40}$")
}

fn core_module() -> &'static Regex {
    static P: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    pattern(&P, r"^nodes_[a-z0-9_]+$")
}

fn core_class() -> &'static Regex {
    static P: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    pattern(&P, r"^[A-Za-z][A-Za-z0-9_]{0,80}$")
}

/// What the page is told: a refusal, or that the user must trust the add-on's code first.
#[derive(Debug)]
pub enum Said {
    Refused(String),
    Trust(String),
}

fn refused<T>(why: impl Into<String>) -> Result<T, Said> {
    Err(Said::Refused(why.into()))
}

fn trust(name: &str) -> Said {
    Said::Trust(format!("“{name}” {TRUST}"))
}

fn base(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default()
}

fn ends_with_any(low: &str, endings: &[&str]) -> bool {
    endings.iter().any(|ending| low.ends_with(ending))
}

/// A file read as JSON as `io.open(path, encoding="utf-8-sig")` and `json.load` read it.
fn json_file(path: &Path) -> Option<Value> {
    let raw = std::fs::read(path).ok()?;
    let text = std::str::from_utf8(raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&raw)).ok()?;
    serde_json::from_str(text).ok()
}

/// `described`: a description of an add-on read as JSON; `place` is its place in the add-on.
fn described(path: &Path, place: &str) -> Result<Value, Said> {
    not_too_large(path, place)?;
    json_file(path).map_or_else(|| refused(format!("{place} is not JSON that can be read.")), Ok)
}

fn not_too_large(path: &Path, place: &str) -> Result<(), Said> {
    if std::fs::metadata(path).map_or(0, |meta| meta.len()) > MAX_JSON {
        return refused(format!("The file {place} is too large: at most 1 MB."));
    }
    Ok(())
}

/// `read_manifest`: the manifest of an add-on folder, checked.
pub fn read_manifest(folder: &Path) -> Result<Map<String, Value>, Said> {
    let path = folder.join(MANIFEST);
    if !path.is_file() {
        return refused(format!("There is no {MANIFEST} in it: that is not an add-on."));
    }
    if std::fs::metadata(&path).map_or(0, |meta| meta.len()) > MAX_MANIFEST {
        return refused(format!("Its {MANIFEST} is too big."));
    }
    let Some(given) = json_file(&path) else { return refused(format!("Its {MANIFEST} is invalid JSON.")) };
    let Value::Object(given) = given else { return refused(format!("Its {MANIFEST} is not a JSON object.")) };
    let id = match given.get("id") {
        Some(Value::String(id)) if py::matches(&ID, id) => id.clone(),
        _ => return refused("Its ID must be 2 to 63 lowercase Latin letters, digits and dashes, starting with a letter or digit."),
    };
    let api = match given.get("api") {
        Some(Value::Number(number)) if number.is_i64() => number.as_i64().unwrap_or_default(),
        // Past i64 but within u64: newer, named as given (Python keeps every digit).
        Some(Value::Number(number)) if number.is_u64() => {
            return refused(format!("It needs a newer NyxDiffusion (add-on API {number}; this version has {API})."));
        }
        _ => return refused(format!("Its manifest does not specify the API version (\"api\": {API}).")),
    };
    if api > API {
        return refused(format!("It needs a newer NyxDiffusion (add-on API {api}; this version has {API})."));
    }
    let name = text(given.get("name"), 80);
    if name.is_empty() {
        return refused("Its manifest has no name.");
    }
    let permissions = match given.get("permissions") {
        Some(Value::Array(items)) => items.clone(),
        _ => Vec::new(),
    };
    if let Some(unknown) = permissions.iter().find(|one| one.as_str() != Some("code")) {
        let shown = text(Some(&json!(py::py_str(unknown))), 40);
        return refused(format!("Its manifest requests an unsupported permission: {shown}."));
    }
    let version = text(given.get("version"), 40);
    Ok(json!({"id": id, "name": name, "version": if version.is_empty() { "0".to_string() } else { version },
              "author": text(given.get("author"), 80), "url": text(given.get("url"), 300),
              "license": text(given.get("license"), 80), "description": text(given.get("description"), 600),
              "api": api, "code": permissions.iter().any(|one| one.as_str() == Some("code"))})
    .as_object()
    .cloned()
    .unwrap_or_default())
}

/// `_allowed`: whether a file at this place in an add-on is one it may have.
fn allowed(relative: &str) -> bool {
    let parts: Vec<&str> = relative.split('/').collect();
    let low = parts[parts.len() - 1].to_lowercase();
    if parts.len() == 1 {
        return low == MANIFEST || ends_with_any(&low, &BESIDE) || BESIDE_NAMES.contains(&low.as_str());
    }
    if parts[0] == "stations" && (3..=PAGE_DEPTH).contains(&parts.len()) {
        return parts.iter().all(|part| !part.is_empty()) && ends_with_any(&low, &PAGE);
    }
    parts.len() == 2 && KINDS.iter().any(|(kind, endings)| *kind == parts[0] && ends_with_any(&low, endings))
}

type Found = HashMap<&'static str, Vec<PathBuf>>;

/// `files_of`: the files of an add-on by kind, walked as os.walk walks it.
fn files_of(folder: &Path) -> Result<Found, Said> {
    let mut found: Found = KINDS.iter().map(|(kind, _)| (*kind, Vec::new())).collect();
    found.insert("pages", Vec::new()); // the files of the stations' pages
    let (mut count, mut size) = (0usize, 0u64);
    walk(folder, folder, &mut found, &mut count, &mut size)?;
    for files in found.values_mut() {
        files.sort_by_key(|path| base(path).to_lowercase());
    }
    Ok(found)
}

fn walk(top: &Path, root: &Path, found: &mut Found, count: &mut usize, size: &mut u64) -> Result<(), Said> {
    let Ok(entries) = std::fs::read_dir(root) else { return Ok(()) };
    let (mut folders, mut names) = (Vec::new(), Vec::new());
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            // What Python once left beside an add-on's code.
            if base(&path) != PYCACHE {
                folders.push(path);
            }
        } else {
            names.push(path);
        }
    }
    for path in &folders {
        if linked(path) {
            return refused(format!("It contains a link ({}). Links are not imported.", base(path)));
        }
    }
    for path in &names {
        let relative = path.strip_prefix(top).map(|rest| rest.to_string_lossy().replace('\\', "/")).unwrap_or_default();
        if linked(path) {
            return refused(format!("It contains a link ({relative}). Links are not imported."));
        }
        if !allowed(&relative) {
            return refused(format!(
                "It contains a file not allowed in an add-on: {relative}. Add-ons store packs, LUTs, fonts, presets and recipes in their own folders."
            ));
        }
        *count += 1;
        *size += std::fs::metadata(path).map_or(0, |meta| meta.len());
        if *count > MAX_FILES || *size > MAX_BYTES {
            return refused(format!("It is too big: at most {MAX_FILES} files and 2 GB."));
        }
        let kind = relative.split('/').next().unwrap_or("");
        if kind == "stations" && relative.matches('/').count() > 1 {
            if let Some(files) = found.get_mut("pages") {
                files.push(path.clone());
            }
        } else if let Some(files) = KINDS.iter().find(|(one, _)| *one == kind).and_then(|(one, _)| found.get_mut(one)) {
            files.push(path.clone());
        }
    }
    for path in folders {
        walk(top, &path, found, count, size)?;
    }
    Ok(())
}

/// A number as `_number` takes one: not a bool, not NaN.
fn number(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(number)) => number.as_f64().filter(|value| !value.is_nan()),
        _ => None,
    }
}

/// `os.path.basename(code) != code` on Windows: a slash, a backslash or a drive.
fn not_a_bare_name(code: &str) -> bool {
    code.contains(['/', '\\']) || code.chars().nth(1) == Some(':')
}

/// The places of the pass an add-on's code may step into (`addons.PASS`).
pub const PASS: [&str; 5] = ["prompt", "conditioning", "start", "end", "picture"];

/// `read_option`, as far as checking goes: the option's name, or why it is refused.
fn read_option(path: &Path, folder: &Path) -> Result<String, Said> {
    let place = format!("sampling/{}", base(path));
    let given = described(path, &place)?;
    let Value::Object(given) = given else { return refused(format!("{place} is not a JSON object.")) };
    let name = match given.get("name") {
        Some(Value::String(name)) if py::matches(option_name(), name) => name.clone(),
        _ => return refused(format!("{place}: its name must be 1 to 40 small Latin letters, digits and dashes.")),
    };
    let models = given.get("models").cloned().unwrap_or(json!("any"));
    let at = given.get("place").cloned().unwrap_or(json!("guidance"));
    if !["unet", "dit", "any"].iter().any(|one| models == json!(one)) {
        return refused(format!("{place}: \"models\" is unet, dit or any."));
    }
    if !["model", "guidance"].iter().chain(PASS.iter()).any(|one| at == json!(one)) {
        return refused(format!("{place}: \"place\" is model, guidance, {}.", PASS.join(", ")));
    }
    let given_node = given.get("node").filter(|value| !value.is_null());
    let given_code = given.get("code").filter(|value| !value.is_null());
    if given_node.is_none() == given_code.is_none() {
        return refused(format!("{place} names either a \"node\" of ComfyUI's core or its \"code\", one of them."));
    }
    let in_pass = PASS.iter().any(|one| at == json!(one));
    if given_node.is_some() && in_pass {
        let at = at.as_str().unwrap_or("");
        return refused(format!("{place}: a node of the pass (\"place\": {at}) is the add-on's own \"code\", not a node of ComfyUI's core."));
    }
    if let Some(node) = given_node {
        let parts: Vec<&str> = node.as_str().map(|node| node.split('.').collect()).unwrap_or_default();
        if parts.len() != 2 || !py::matches(core_module(), parts[0]) || !py::matches(core_class(), parts[1]) {
            return refused(format!("{place}: \"node\" is a node of ComfyUI's core as module.Class, as nodes_cfg.CFGZeroStar."));
        }
    } else {
        let code = given_code.and_then(Value::as_str).unwrap_or("");
        if given_code.and_then(Value::as_str).is_none() || not_a_bare_name(code) || !code.ends_with(CODE) {
            return refused(format!("{place}: \"code\" is the name of a .py beside it."));
        }
        if !folder.join("sampling").join(code).is_file() {
            return refused(format!("{place}: its code {code} is not there."));
        }
    }
    read_settings(given.get("settings"), &place)?;
    Ok(name)
}

/// `read_settings`: the settings of a sampling option or a step of Adjust, with their labels.
fn read_settings(given: Option<&Value>, place: &str) -> Result<Vec<(String, String, crate::adjust::Setting)>, Said> {
    use crate::adjust::Setting;
    let empty = json!({});
    let settings = given.unwrap_or(&empty);
    let Some(settings) = settings.as_object().filter(|settings| settings.len() <= MAX_SETTINGS) else {
        return refused(format!("{place}: \"settings\" is an object of at most {MAX_SETTINGS} settings."));
    };
    let mut found = Vec::new();
    for (key, spec) in settings {
        let Some(spec) = spec.as_object().filter(|spec| py::matches(setting_name(), key) && spec.contains_key("default")) else {
            return refused(format!("{place}: the setting {} needs a name of small letters, digits and _, and a default.", text(Some(&json!(key)), 40)));
        };
        let setting = match &spec["default"] {
            Value::Bool(on) => Setting::Flag(*on),
            Value::String(default) => {
                let fits = match spec.get("choices") {
                    Some(Value::Array(choices)) => {
                        !choices.is_empty()
                            && choices.len() <= 40
                            && choices.iter().all(|one| one.as_str().is_some_and(|one| one.chars().count() <= 60))
                            && choices.iter().any(|one| one.as_str() == Some(default))
                    }
                    _ => false,
                };
                if !fits {
                    return refused(format!("{place}: the setting {key} is a choice: its choices must hold its default."));
                }
                let choices = spec["choices"].as_array().map(|choices| choices.iter().filter_map(|one| one.as_str().map(str::to_string)).collect()).unwrap_or_default();
                Setting::Choice(default.clone(), choices)
            }
            default => {
                let (low, high) = match (number(Some(default)), number(spec.get("min")), number(spec.get("max"))) {
                    (Some(value), Some(low), Some(high)) if low <= value && value <= high => (low, high),
                    _ => {
                        return refused(format!(
                            "{place}: the setting {key} is a number with min <= default <= max, a true or false, or a choice."
                        ))
                    }
                };
                let integer = |value: Option<&Value>| value.is_some_and(|value| value.is_i64() || value.is_u64());
                let whole = integer(Some(default)) && integer(spec.get("min")) && integer(spec.get("max"));
                let default = if whole { default.clone() } else { json!(number(Some(default)).unwrap_or(0.0)) };
                Setting::Number { default, low, high, whole }
            }
        };
        let label = match text(spec.get("label"), 40) {
            given if !given.is_empty() => given,
            _ => {
                let plain = key.replace('_', " ");
                let mut letters = plain.chars();
                letters.next().map(|first| first.to_uppercase().chain(letters.flat_map(char::to_lowercase)).collect()).unwrap_or_default()
            }
        };
        found.push((key.clone(), label, setting));
    }
    Ok(found)
}

/// `read_step`: a step of Adjust from an add-on's adjust/<name>.json, as the server holds it
/// (`op` is `addon:<id>:<name>`), or why it is refused.
pub fn read_step(path: &Path, folder: &Path, id: &str) -> Result<crate::adjust::AddedStep, Said> {
    let (name, label, settings, _) = read_code_entry(path, folder, "adjust")?;
    Ok(crate::adjust::AddedStep { op: format!("{}{id}:{name}", crate::adjust::ADDED_PREFIX), label, settings })
}

/// `read_tool`: a tool of Fix from an add-on's fix/<name>.json, checked as the engine reads it:
/// its name, or why it is refused. The engine runs it; the server only checks the add-on.
pub fn read_tool(path: &Path, folder: &Path) -> Result<String, Said> {
    let (name, _, _, given) = read_code_entry(path, folder, "fix")?;
    let place = format!("fix/{}", base(path));
    for flag in ["mask", "words", "model"] {
        if given.get(flag).is_some_and(|value| !value.is_boolean()) {
            return refused(format!("{place}: \"{flag}\" is true or false."));
        }
    }
    Ok(name)
}

/// `read_station`: a station from an add-on's stations/<name>.json, its page in the folder of its
/// name: {"name", "label", "description", "icon", "page", "asks"}, or why it is refused.
pub fn read_station(path: &Path, folder: &Path) -> Result<Map<String, Value>, Said> {
    let place = format!("stations/{}", base(path));
    let given = described(path, &place)?;
    let Value::Object(given) = given else { return refused(format!("{place} is not a JSON object.")) };
    let name = match given.get("name") {
        Some(Value::String(name)) if py::matches(option_name(), name) => name.clone(),
        _ => return refused(format!("{place}: its name must be 1 to 40 small Latin letters, digits and dashes.")),
    };
    let page = match given.get("page") {
        None => "index.html".to_string(),
        Some(Value::String(page)) => page.clone(),
        Some(_) => String::new(),
    };
    let parts: Vec<&str> = page.split('/').collect();
    let low = page.to_lowercase();
    if page.is_empty()
        || parts.iter().any(|part| part.is_empty() || *part == "." || *part == ".." || part.contains('\\') || part.contains(':'))
        || !(low.ends_with(".html") || low.ends_with(".htm"))
    {
        return refused(format!("{place}: \"page\" is the .html of its folder to open."));
    }
    let mut file = folder.join("stations").join(&name);
    for part in &parts {
        file.push(part);
    }
    if !file.is_file() {
        return refused(format!("{place}: its page stations/{name}/{page} is not there."));
    }
    let asks = match given.get("asks") {
        None => Vec::new(),
        Some(Value::Array(asks)) => asks.clone(),
        Some(_) => return refused(format!("{place}: \"asks\" is a list of what its page asks for.")),
    };
    for ask in &asks {
        if !ask.as_str().is_some_and(|ask| ASKS.contains(&ask)) {
            let shown = match ask {
                Value::String(text) => text.clone(),
                other => py::repr(other),
            };
            return refused(format!("{place}: it asks for {}, which a page cannot ask for ({}).", text(Some(&json!(shown)), 40), ASKS.join(", ")));
        }
    }
    let icon = given.get("icon").and_then(Value::as_str).filter(|icon| ICONS.contains(icon)).unwrap_or("");
    let label = match text(given.get("label"), 40) {
        label if !label.is_empty() => label,
        _ => name.clone(),
    };
    let asked: Vec<&str> = ASKS.iter().copied().filter(|one| asks.iter().any(|ask| ask.as_str() == Some(one))).collect();
    Ok(json!({"name": name, "label": label, "description": text(given.get("description"), 200), "icon": icon, "page": page, "asks": asked})
        .as_object()
        .cloned()
        .unwrap_or_default())
}

/// The file of a station's page that a request names, when the add-on is here, its station is,
/// and the path stays in the station's folder: no empty, dot or link parts, a page's ending.
pub fn page_file(folder: &Path, name: &str, path: &str) -> Option<PathBuf> {
    if !py::matches(option_name(), name) {
        return None;
    }
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() + 2 > PAGE_DEPTH
        || parts.iter().any(|part| part.is_empty() || *part == "." || *part == ".." || part.contains('\\') || part.contains(':'))
        || !ends_with_any(&path.to_lowercase(), &PAGE)
    {
        return None;
    }
    read_station(&folder.join("stations").join(format!("{name}.json")), folder).ok()?;
    let mut file = folder.join("stations");
    for part in std::iter::once(name).chain(parts.iter().copied()) {
        file.push(part);
        if linked(&file) {
            return None;
        }
    }
    file.is_file().then_some(file)
}

type CodeEntry = (String, String, Vec<(String, String, crate::adjust::Setting)>, serde_json::Map<String, Value>);

fn read_code_entry(path: &Path, folder: &Path, kind: &str) -> Result<CodeEntry, Said> {
    let place = format!("{kind}/{}", base(path));
    let given = described(path, &place)?;
    let Value::Object(given) = given else { return refused(format!("{place} is not a JSON object.")) };
    let name = match given.get("name") {
        Some(Value::String(name)) if py::matches(option_name(), name) => name.clone(),
        _ => return refused(format!("{place}: its name must be 1 to 40 small Latin letters, digits and dashes.")),
    };
    let code = given.get("code").and_then(Value::as_str).unwrap_or("");
    if given.get("code").and_then(Value::as_str).is_none() || not_a_bare_name(code) || !code.ends_with(CODE) {
        return refused(format!("{place}: \"code\" is the name of a .py beside it."));
    }
    if !folder.join(kind).join(code).is_file() {
        return refused(format!("{place}: its code {code} is not there."));
    }
    let settings = read_settings(given.get("settings"), &place)?;
    let label = match text(given.get("label"), 40) {
        label if !label.is_empty() => label,
        _ => name.clone(),
    };
    Ok((name, label, settings, given))
}

/// `code_hash`: a hash of an add-on's code files, names and contents. The sampling code by its
/// name alone, as before steps of Adjust came; Adjust's and Fix's code by their folder and name.
pub fn code_hash(folder: &Path) -> String {
    let mut digest = Sha256::new();
    for (kind, prefix) in [("sampling", ""), ("adjust", "adjust/"), ("fix", "fix/")] {
        let place = folder.join(kind);
        let mut names: Vec<String> = std::fs::read_dir(&place)
            .map(|entries| entries.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect())
            .unwrap_or_default();
        names.sort();
        for name in names {
            if name.to_lowercase().ends_with(CODE) {
                digest.update(format!("{prefix}{name}").as_bytes());
                digest.update(b"\0");
                digest.update(std::fs::read(place.join(&name)).unwrap_or_default());
                digest.update(b"\0");
            }
        }
    }
    let place = folder.join("stations");
    let mut pages = Vec::new();
    every_file(&place, &place, &mut pages);
    pages.sort();
    for relative in pages {
        digest.update(format!("stations/{relative}").as_bytes());
        digest.update(b"\0");
        digest.update(std::fs::read(place.join(&relative)).unwrap_or_default());
        digest.update(b"\0");
    }
    digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Every file under `root`, its path from `top` with forward slashes, as os.walk finds them.
fn every_file(top: &Path, root: &Path, found: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            every_file(top, &path, found);
        } else if let Ok(rest) = path.strip_prefix(top) {
            found.push(rest.to_string_lossy().replace('\\', "/"));
        }
    }
}

/// `mockups._corners`: four [x, y] points of numbers.
fn corners(given: Option<&Value>) -> Option<Vec<(f64, f64)>> {
    let points = given?.as_array().filter(|points| points.len() == 4)?;
    points
        .iter()
        .map(|point| {
            let pair = point.as_array().filter(|pair| pair.len() == 2)?;
            Some((number(pair.first())?, number(pair.get(1))?))
        })
        .collect()
}

/// `mockups._area`, by the shoelace formula.
fn area(corners: &[(f64, f64)]) -> f64 {
    let mut total = 0.0;
    for (index, (x, y)) in corners.iter().enumerate() {
        let (nx, ny) = corners[(index + 1) % 4];
        total += x * ny - nx * y;
    }
    total / 2.0
}

/// The size of a picture as `Image.open(...).size` reads it from its head.
pub fn picture_size(path: &Path) -> Option<(u32, u32)> {
    image::ImageReader::open(path).ok()?.with_guessed_format().ok()?.into_dimensions().ok()
}

/// `mockups.read_template`, as far as checking goes: why a template is refused.
pub fn check_template(path: &Path) -> Result<(), String> {
    read_template(path).map(|_| ())
}

/// A mock-up template as its .json says, checked against the picture beside it.
pub struct Template {
    pub name: String,
    pub picture: PathBuf,
    pub size: (u32, u32),
    pub corners: Vec<(f64, f64)>,
    pub light: f64,
    pub mask: Option<PathBuf>,
    /// The place bent round a cylinder: degrees of it seen (0 flat, to 180), and how far its
    /// top and bottom edges sag at the middle, a share of its height (0 to 0.3).
    pub curve: f64,
    pub bow: f64,
    /// A grey picture beside it whose brightness moves the picture (folds of cloth), and how
    /// many pixels white or black move it at most (1 to 64).
    pub displace: Option<PathBuf>,
    pub depth: f64,
}

/// `mockups.read_template`: a template's .json read and checked; Err with why it is refused.
pub fn read_template(path: &Path) -> Result<Template, String> {
    let name = base(path);
    if std::fs::metadata(path).map_or(0, |meta| meta.len()) > TEMPLATE_FILE {
        return Err(format!("{name} is too large for a template."));
    }
    let Some(given) = json_file(path) else { return Err(format!("{name} is not a template that can be read.")) };
    let Value::Object(given) = given else { return Err(format!("{name} is not a template.")) };
    let folder = path.parent().unwrap_or(Path::new(""));
    let stem = py::splitext(&name).0.to_string();
    let Some(picture) = PICTURES.iter().map(|ending| folder.join(format!("{stem}{ending}"))).find(|path| path.is_file()) else {
        return Err(format!("{name} has no picture beside it ({stem}.png, .jpg or .webp)."));
    };
    let Some((width, height)) = picture_size(&picture) else { return Err(format!("The picture of {name} cannot be read.")) };
    if width.max(height) > TEMPLATE_SIDE {
        return Err(format!("The picture of {name} is larger than {TEMPLATE_SIDE} pixels."));
    }
    let Some(corners) = corners(given.get("corners")) else {
        return Err(format!("{name} needs \"corners\": four [x, y] points, top left first."));
    };
    if corners.iter().any(|(x, y)| !(0.0 <= *x && *x <= width as f64 && 0.0 <= *y && *y <= height as f64)) {
        return Err(format!("A corner of {name} is outside its picture."));
    }
    if area(&corners) < 64.0 * 64.0 {
        return Err(format!("The area of {name} is too small, or its corners are out of order."));
    }
    let light = given.get("light").cloned().unwrap_or(json!(1.0));
    let Some(light) = number(Some(&light)).filter(|light| (0.0..=1.0).contains(light)) else {
        return Err(format!("\"light\" of {name} is from 0 to 1."));
    };
    let mut mask = None;
    if let Some(given) = given.get("mask").filter(|mask| !mask.is_null()) {
        let fits = given.as_str().filter(|mask| {
            !not_a_bare_name(mask) && ends_with_any(&mask.to_lowercase(), &PICTURES) && folder.join(mask).is_file()
        });
        let Some(fits) = fits else {
            return Err(format!("\"mask\" of {name} is a picture beside it."));
        };
        mask = Some(folder.join(fits));
    }
    let shape = |key: &str, most: f64, why: &str| -> Result<f64, String> {
        match given.get(key).filter(|value| !value.is_null()) {
            None => Ok(0.0),
            Some(value) => number(Some(value)).filter(|value| (0.0..=most).contains(value)).ok_or_else(|| format!("\"{key}\" of {name} is {why}.")),
        }
    };
    let curve = shape("curve", 180.0, "the degrees of a cylinder seen, from 0 to 180")?;
    let bow = shape("bow", 0.3, "from 0 to 0.3")?;
    let mut displace = None;
    if let Some(given) = given.get("displace").filter(|map| !map.is_null()) {
        let fits = given.as_str().filter(|map| !not_a_bare_name(map) && ends_with_any(&map.to_lowercase(), &PICTURES) && folder.join(map).is_file());
        let Some(fits) = fits else {
            return Err(format!("\"displace\" of {name} is a picture beside it."));
        };
        displace = Some(folder.join(fits));
    }
    let depth = match given.get("depth").filter(|value| !value.is_null()) {
        None => 12.0,
        Some(value) => number(Some(value)).filter(|value| (1.0..=64.0).contains(value)).ok_or_else(|| format!("\"depth\" of {name} is from 1 to 64 pixels."))?,
    };
    let shown = match given.get("name") {
        Some(Value::String(text)) if !py::strip(text).is_empty() => py::strip(text).chars().take(80).collect(),
        _ => stem,
    };
    Ok(Template { name: shown, picture, size: (width, height), corners, light, mask, curve, bow, displace, depth })
}

/// Whether a font file can be read: one face at least.
fn font_readable(path: &Path) -> bool {
    std::fs::read(path).is_ok_and(|data| ttf_parser::Face::parse(&data, 0).is_ok())
}

/// `read_recipe`: a recipe file of an add-on (a BOM is let).
fn recipe_readable(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|meta| meta.len() <= crate::recipes::MAX_FILE)
        && json_file(path).and_then(|given| crate::recipes::clean(&given)).is_some()
}

/// `check`: read all of an add-on as the app will, and say what is in it; refused with the
/// first thing wrong.
pub fn check(folder: &Path) -> Result<Map<String, Value>, Said> {
    let mut manifest = read_manifest(folder)?;
    let found = files_of(folder)?;
    let mut cards = 0;
    for path in &found["cards"] {
        let read = crate::cards::read_pack(path, "");
        if read.is_empty() {
            return refused(format!("cards/{} has no cards that can be read.", base(path)));
        }
        cards += read.len();
    }
    for path in &found["luts"] {
        let data = std::fs::read(path).unwrap_or_default();
        if let Err(why) = crate::luts::read_cube_said(&data, &base(path)) {
            return refused(format!("luts/{}: {why}", base(path)));
        }
    }
    for path in &found["fonts"] {
        if !font_readable(path) {
            return refused(format!("fonts/{} is not a font that can be read.", base(path)));
        }
    }
    let mut looks = 0;
    for path in &found["looks"] {
        not_too_large(path, &format!("looks/{}", base(path)))?;
        let given = crate::looks::looks_in(path);
        if given.is_empty() {
            return refused(format!("looks/{} holds no looks.", base(path)));
        }
        for look in &given {
            if let Err(crate::adjust::Refused(why)) = crate::looks::clean(look) {
                return refused(format!("looks/{}: {why}", base(path)));
            }
        }
        looks += given.len();
    }
    for path in &found["recipes"] {
        if !recipe_readable(path) {
            return refused(format!("recipes/{} is not a recipe.", base(path)));
        }
    }
    for kind in ["sampling", "adjust", "fix"] {
        let code_files: Vec<&PathBuf> = found[kind].iter().filter(|path| base(path).to_lowercase().ends_with(CODE)).collect();
        if let Some(first) = code_files.first() {
            if manifest.get("code") != Some(&json!(true)) {
                return refused(format!(
                    "It has code ({kind}/{}), but its manifest does not say so (\"permissions\": [\"code\"]).",
                    base(first)
                ));
            }
        }
    }
    if let Some(first) = found["stations"].iter().chain(found["pages"].iter()).next() {
        if manifest.get("code") != Some(&json!(true)) {
            let relative = first.strip_prefix(folder).map(|rest| rest.to_string_lossy().replace('\\', "/")).unwrap_or_default();
            return refused(format!(
                "It has a page of its own ({relative}), but its manifest does not say so (\"permissions\": [\"code\"])."
            ));
        }
    }
    let mut names = Vec::new();
    for path in found["sampling"].iter().filter(|path| !base(path).to_lowercase().ends_with(CODE)) {
        names.push(read_option(path, folder)?);
    }
    let unique: std::collections::HashSet<&String> = names.iter().collect();
    if unique.len() != names.len() {
        return refused("Two of its sampling options have the same name.");
    }
    let id = manifest.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let mut steps = Vec::new();
    for path in found["adjust"].iter().filter(|path| !base(path).to_lowercase().ends_with(CODE)) {
        steps.push(read_step(path, folder, &id)?.op);
    }
    if steps.iter().collect::<std::collections::HashSet<_>>().len() != steps.len() {
        return refused("Two of its Adjust steps have the same name.");
    }
    let mut tools = Vec::new();
    for path in found["fix"].iter().filter(|path| !base(path).to_lowercase().ends_with(CODE)) {
        tools.push(read_tool(path, folder)?);
    }
    if tools.iter().collect::<std::collections::HashSet<_>>().len() != tools.len() {
        return refused("Two of its Fix tools have the same name.");
    }
    let mut stations = Vec::new();
    for path in &found["stations"] {
        stations.push(Value::Object(read_station(path, folder)?));
    }
    let station_names: std::collections::HashSet<_> = stations.iter().map(|station| station["name"].clone().to_string()).collect();
    if station_names.len() != stations.len() {
        return refused("Two of its stations have one name.");
    }
    let mut templates = 0;
    for path in found["mockups"].iter().filter(|path| base(path).to_lowercase().ends_with(".json")) {
        check_template(path).or_else(|why| refused(format!("mockups/{why}")))?;
        templates += 1;
    }
    for path in &found["setups"] {
        if crate::setups::read_file(path).is_none() {
            return refused(format!("setups/{} is not a layout of the page.", base(path)));
        }
    }
    let theme_files: Vec<_> = found["themes"].iter().filter(|path| base(path).to_lowercase().ends_with(".json")).collect();
    for path in &theme_files {
        if crate::themes::read(path).is_none() {
            return refused(format!("themes/{} is not a theme: it sets no colour the page has.", base(path)));
        }
    }
    for path in &found["locales"] {
        if crate::locales::read(path).is_none() {
            return refused(format!("locales/{} is not a translation: it has no code or no text.", base(path)));
        }
    }
    let count = |kind: &str| found[kind].len();
    manifest.insert(
        "contents".into(),
        json!({"locales": count("locales"), "themes": theme_files.len(), "packs": count("cards"), "cards": cards, "luts": count("luts"),
               "fonts": count("fonts"), "looks": looks, "recipes": count("recipes"), "sampling": names.len(), "adjust": steps.len(), "fix": tools.len(), "stations": stations.len(), "mockups": templates,
               "setups": count("setups")}),
    );
    manifest.insert("stations".into(), Value::Array(stations));
    Ok(manifest)
}

/// `unpack`: a .zip unpacked into `into`; the folder of the add-on in it (the zip's top, or the
/// one folder it has).
/// Never part of an add-on: not unpacked, not looked into.
const PYCACHE: &str = "__pycache__";

fn unpack(data: &[u8], into: &Path) -> Result<PathBuf, Said> {
    const BROKEN: &str = "That .zip could not be unpacked.";
    let Ok(mut archive) = zip::ZipArchive::new(std::io::Cursor::new(data)) else { return refused("That file is not a .zip.") };
    let mut entries: Vec<(usize, String, u64)> = Vec::new();
    let mut total = 0u64;
    for at in 0..archive.len() {
        let Ok(file) = archive.by_index_raw(at) else { return refused(BROKEN) };
        // As zipfile gives a name: cut at a NUL, with backslashes made slashes (on Windows).
        let raw = file.name().map(|name| name.to_string()).unwrap_or_default();
        let shown = raw.split('\0').next().unwrap_or("").replace('\\', "/");
        if shown.ends_with('/') {
            continue;
        }
        let attributes = file.external_attributes();
        // Not past what a number holds: the limit below is for what is really listed.
        total = total.saturating_add(file.size());
        entries.push((at, shown, u64::from(attributes)));
    }
    if entries.len() > MAX_FILES || total > MAX_BYTES {
        return refused(format!("It is too big: at most {MAX_FILES} files and 2 GB."));
    }
    let mut names = Vec::new();
    for (_, shown, attributes) in &entries {
        let name = shown.clone();
        let parts: Vec<&str> = name.split('/').collect();
        if name.starts_with('/') || name.contains(':') || parts.iter().any(|part| matches!(*part, "" | "." | "..")) {
            return refused(format!("It has a file outside its own folder ({shown})."));
        }
        if (attributes >> 16) & 0o170000 == 0o120000 {
            return refused(format!("It contains a link ({shown}). Links are not imported."));
        }
        names.push(name);
    }
    let cached = |name: &String| name.split('/').any(|part| part == PYCACHE);
    entries.retain(|(_, shown, _)| !cached(shown));
    names.retain(|name| !cached(name));
    let tops: std::collections::HashSet<&str> = names.iter().map(|name| name.split('/').next().unwrap_or("")).collect();
    let mut prefix = String::new();
    if !names.iter().any(|name| name == MANIFEST) && tops.len() == 1 {
        let top = tops.iter().next().copied().unwrap_or("");
        if names.iter().any(|name| *name == format!("{top}/{MANIFEST}")) {
            prefix = format!("{top}/");
        }
    }
    let root = into.join("addon");
    std::fs::create_dir_all(&root).or_else(|_| refused(BROKEN))?;
    for ((at, shown, _), name) in entries.iter().zip(&names) {
        if !prefix.is_empty() && !name.starts_with(&prefix) {
            continue;
        }
        let target = name[prefix.len()..].split('/').fold(root.clone(), |path, part| path.join(part));
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).or_else(|_| refused(BROKEN))?;
        }
        let Ok(mut file) = archive.by_index(*at) else { return refused(BROKEN) };
        let declared = file.size();
        let mut out = std::fs::File::create(&target).or_else(|_| refused(BROKEN))?;
        let mut limited = std::io::Read::take(&mut file, declared + 1);
        let written = std::io::copy(&mut limited, &mut out).or_else(|_| refused(BROKEN))?;
        if written > declared {
            return refused(format!("It does not match its own listing ({shown})."));
        }
    }
    Ok(root)
}

/// An add-on unpacked and checked: where it is, and what `check` said of it.
type Staged = (PathBuf, Map<String, Value>);
/// Every file of an add-on: its place, time and size.
type Stamp = Vec<(String, u128, u64)>;
/// What `check` said of an add-on, while its files stay the same.
type Seen = (Stamp, Map<String, Value>);

/// The version an update took the place of, until it is known whether the new one loads: `settle`
/// puts it away, `bring_back` in its place again.
pub struct Former {
    id: String,
    pub version: String,
    /// Where the archive was unpacked; the former folder is `old` in it.
    place: PathBuf,
    trusted: Option<Value>,
    /// It was on and nothing was wrong with it.
    pub worked: bool,
}

/// The add-ons of a data folder, as `addons.Addons` keeps them.
pub struct Store {
    folder: PathBuf,
    state_path: PathBuf,
    lock: Mutex<()>,
    /// Held through a whole change, the engine's loading included: an update may have to be taken back.
    pub turn: tokio::sync::Mutex<()>,
    staged: Mutex<HashMap<String, Staged>>,
    seen: Mutex<HashMap<String, Seen>>,
}

impl Store {
    /// What was being added when the app stopped is dropped, and the add-ons marked to be
    /// removed (a file of theirs was in use) are removed now.
    pub fn new(data: &Path) -> Store {
        let store = Store {
            folder: data.join("addons"),
            state_path: data.join(STATE),
            lock: Mutex::new(()),
            turn: tokio::sync::Mutex::new(()),
            staged: Mutex::new(HashMap::new()),
            seen: Mutex::new(HashMap::new()),
        };
        for entry in std::fs::read_dir(store.folder.join(INCOMING)).into_iter().flatten().flatten() {
            store.after_a_stop(&entry.path());
        }
        let _ = std::fs::remove_dir(store.folder.join(INCOMING));
        // Not to be read now: what waits to be deleted waits for the next start.
        let mut state = store.to_change().unwrap_or_else(|_| store.state_of(Map::new()));
        let removed = list_of(&state, "remove");
        for id in &removed {
            if py::matches(&ID, id) {
                let _ = std::fs::remove_dir_all(store.folder.join(id));
            }
        }
        if !removed.is_empty() {
            let left: Vec<Value> = removed.iter().filter(|id| store.folder.join(id).is_dir()).map(|id| json!(id)).collect();
            state.insert("remove".into(), Value::Array(left));
            // What is gone is no longer looked for: asked again at the next start, nothing is lost by it.
            let _ = store.save(&state);
        }
        store
    }

    /// The app stopped in the middle of an update: the former version goes back when nothing has its
    /// place yet, else it is kept.
    fn after_a_stop(&self, place: &Path) {
        let old = place.join("old");
        if let Some(id) = read_manifest(&old).ok().and_then(|about| about.get("id").and_then(Value::as_str).map(str::to_string)) {
            let target = self.folder.join(&id);
            if !target.exists() {
                let _ = std::fs::rename(&old, &target);
            }
            self.drop_place(place, &id);
        } else {
            self.drop_place(place, "add-on");
        }
    }

    /// An unpacked archive deleted; a former version that is still in it is never deleted with it.
    fn drop_place(&self, place: &Path, id: &str) {
        let old = place.join("old");
        if !old.exists() || self.keep(&old, id).is_some() {
            let _ = std::fs::remove_dir_all(place);
        }
    }

    /// A former version moved among the kept ones, under its name and version: where it is now.
    fn keep(&self, old: &Path, id: &str) -> Option<PathBuf> {
        let folder = self.folder.join(FORMER);
        std::fs::create_dir_all(&folder).ok()?;
        let name = format!("{id} {}", version_of(old)).trim_end().to_string();
        let target = (1..).map(|at| folder.join(if at == 1 { name.clone() } else { format!("{name} ({at})") })).find(|path| std::fs::symlink_metadata(path).is_err())?;
        std::fs::rename(old, &target).ok().map(|()| target)
    }

    /// `_state`, to show and to ask: with none switched on while it cannot be read.
    fn state(&self) -> Map<String, Value> {
        self.to_change().unwrap_or_else(|_| self.state_of(Map::new()))
    }

    /// The same for who writes it again: refused while the file cannot be read.
    fn to_change(&self) -> Result<Map<String, Value>, Said> {
        match py::read_kept(&self.state_path) {
            Ok(given) => Ok(self.state_of(given.and_then(|given| given.as_object().cloned()).unwrap_or_default())),
            Err(_) => refused(NOT_SAVED),
        }
    }

    fn state_of(&self, given: Map<String, Value>) -> Map<String, Value> {
        let strings = |key: &str| -> Value {
            match given.get(key) {
                Some(Value::Array(items)) => Value::Array(items.iter().filter(|item| item.is_string()).cloned().collect()),
                _ => json!([]),
            }
        };
        let trusted: Map<String, Value> = match given.get("trusted") {
            Some(Value::Object(trusted)) => trusted.iter().filter(|(_, value)| value.is_string()).map(|(k, v)| (k.clone(), v.clone())).collect(),
            _ => Map::new(),
        };
        json!({"version": 1, "on": strings("on"), "remove": strings("remove"), "trusted": trusted}).as_object().cloned().unwrap_or_default()
    }

    /// Refused when it could not be written: then all is as it was.
    fn save(&self, state: &Map<String, Value>) -> Result<(), Said> {
        py::write_whole(&self.state_path, &py::dumps(&Value::Object(state.clone()))).or_else(|error| {
            eprintln!("{} could not be written: {error}", self.state_path.display());
            refused(NOT_SAVED)
        })
    }

    /// `_folders`: the ids of the add-on folders here, by name.
    fn folders(&self) -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(&self.folder) else { return Vec::new() };
        let removed = list_of(&self.state(), "remove");
        let mut found: Vec<String> = entries
            .flatten()
            .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
            .filter(|name| py::matches(&ID, name) && !removed.contains(name))
            .filter(|name| self.folder.join(name).is_dir() && !linked(&self.folder.join(name)))
            .collect();
        found.sort();
        found
    }

    fn on(&self) -> Vec<String> {
        let wanted = list_of(&self.state(), "on");
        self.folders().into_iter().filter(|id| wanted.contains(id)).collect()
    }

    fn trusted(&self, id: &str) -> bool {
        self.state()["trusted"].get(id).and_then(Value::as_str) == Some(code_hash(&self.folder.join(id)).as_str())
    }

    /// The steps of Adjust of the add-ons that are on and whose code is trusted as it is now
    /// (`Addons.adjust` in addons.py); an add-on whose steps cannot be read gives none.
    pub fn adjust_steps(&self) -> Vec<crate::adjust::AddedStep> {
        let mut found = Vec::new();
        for id in self.on() {
            let folder = self.folder.join(&id);
            let place = folder.join("adjust");
            if !place.is_dir() || linked(&place) || !self.trusted(&id) || read_manifest(&folder).ok().and_then(|manifest| manifest.get("code").cloned()) != Some(json!(true)) {
                continue;
            }
            let mut names: Vec<String> = std::fs::read_dir(&place)
                .map(|entries| entries.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect())
                .unwrap_or_default();
            names.sort();
            let read: Result<Vec<_>, Said> = names
                .iter()
                .filter(|name| name.to_lowercase().ends_with(".json") && !linked(&place.join(name)))
                .map(|name| read_step(&place.join(name), &folder, &id))
                .collect();
            if let Ok(steps) = read {
                found.extend(steps);
            }
        }
        found
    }

    /// `list`: every add-on here with what is in it and whether it is on; one that cannot be
    /// read says why. `failed`: why an add-on that is on could not be loaded, as the engine says.
    pub fn list(&self, failed: &Map<String, Value>) -> Vec<Value> {
        let on = self.on();
        let loading = self.loading();
        let mut listing = Vec::new();
        for id in self.folders() {
            let folder = self.folder.join(&id);
            let stamp = stamp(&folder);
            let about = {
                let mut seen = self.seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                match seen.get(&id) {
                    Some((kept, about)) if *kept == stamp => about.clone(),
                    _ => {
                        let about = match check(&folder).and_then(|about| match about.get("id").and_then(Value::as_str) {
                            Some(said) if said == id => Ok(about),
                            said => refused(format!("Its folder is {id}, but its manifest lists ID {}.", said.unwrap_or(""))),
                        }) {
                            Ok(mut about) => {
                                about.insert("problem".into(), json!(""));
                                about
                            }
                            Err(Said::Refused(why) | Said::Trust(why)) => json!({"id": id, "name": id, "version": "", "author": "", "url": "",
                                "license": "", "description": "", "contents": {}, "problem": why})
                            .as_object()
                            .cloned()
                            .unwrap_or_default(),
                        };
                        seen.insert(id.clone(), (stamp, about.clone()));
                        about
                    }
                }
            };
            let cover = COVERS.iter().any(|name| folder.join(name).is_file());
            let code = about.get("code").is_some_and(|code| crate::library::truthy(Some(code)));
            let is_on = on.contains(&id);
            let mut shown = about;
            shown.insert("on".into(), json!(is_on));
            shown.insert("cover".into(), json!(cover));
            shown.insert("code".into(), json!(code));
            shown.insert("trusted".into(), json!(code && self.trusted(&id)));
            let why = match failed.get(&id) {
                Some(why) => why.clone(),
                None if is_on && loading.as_deref() == Some(id.as_str()) => json!(NOT_LOADED),
                None => json!(""),
            };
            shown.insert("failed".into(), why);
            listing.push(Value::Object(shown));
        }
        listing
    }

    /// The add-on whose code the engine began to load and has not got through.
    fn loading(&self) -> Option<String> {
        let kept = py::read_kept(&self.state_path.with_file_name(LOADING)).ok()??;
        kept.get("loading").and_then(Value::as_str).filter(|id| !id.is_empty()).map(str::to_string)
    }

    /// `cover`: the cover picture of an add-on, or None.
    pub fn cover(&self, id: &str) -> Option<PathBuf> {
        if !py::matches(&ID, id) {
            return None;
        }
        let folder = self.folder.join(id);
        COVERS.iter().map(|name| folder.join(name)).find(|path| path.is_file())
    }

    /// A file of a station's page, served only while its add-on is on and its code, page
    /// included, is trusted as it is now.
    pub fn page(&self, id: &str, name: &str, path: &str) -> Option<PathBuf> {
        if !py::matches(&ID, id) || !self.on().iter().any(|one| one == id) || !self.trusted(id) {
            return None;
        }
        let folder = self.folder.join(id);
        if linked(&folder) {
            return None;
        }
        page_file(&folder, name, path)
    }

    /// `switch`: on (checked first) or off. Code not trusted as it is now is switched on only
    /// with trust. Returns whether anything changed for the engine.
    pub fn switch(&self, id: &str, on: bool, trusting: bool) -> Result<(), Said> {
        if !self.folders().iter().any(|one| one == id) {
            return refused("There is no such add-on.");
        }
        let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut state = self.to_change()?;
        if on {
            let folder = self.folder.join(id);
            let about = check(&folder)?;
            let said = about.get("id").and_then(Value::as_str).unwrap_or("");
            if said != id {
                return refused(format!("Its folder is {id}, but its manifest lists ID {said}."));
            }
            let hash = code_hash(&folder);
            if about.get("code") == Some(&json!(true)) && state["trusted"].get(id).and_then(Value::as_str) != Some(hash.as_str()) {
                if !trusting {
                    return Err(trust(about.get("name").and_then(Value::as_str).unwrap_or(id)));
                }
                if let Some(Value::Object(trusted)) = state.get_mut("trusted") {
                    trusted.insert(id.to_string(), json!(hash));
                }
            }
        }
        let mut listed: Vec<Value> = list_of(&state, "on").into_iter().filter(|other| other != id).map(Value::String).collect();
        if on {
            listed.push(json!(id));
        }
        state.insert("on".into(), Value::Array(listed));
        self.save(&state)
    }

    /// `stage`: a .zip unpacked and checked, waiting for `confirm`.
    pub fn stage(&self, data: &[u8], failed: &Map<String, Value>) -> Result<Value, Said> {
        let token = token();
        let place = self.folder.join(INCOMING).join(&token);
        std::fs::create_dir_all(&place).or_else(|_| refused("The add-on could not be unpacked."))?;
        let made = unpack(data, &place).and_then(|root| check(&root).map(|about| (root, about)));
        let (root, about) = match made {
            Ok(made) => made,
            Err(why) => {
                let _ = std::fs::remove_dir_all(&place);
                return Err(why);
            }
        };
        let id = about.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        // `former`: whose place it takes, for the page to say when that is another's or a newer one.
        let (mut replaces, mut former) = (Value::Null, Value::Null);
        if self.folders().contains(&id) {
            let here = self.list(failed).into_iter().find(|item| item.get("id") == Some(&json!(id)));
            let version = here.as_ref().and_then(|here| here.get("version")).filter(|version| crate::library::truthy(Some(version)));
            replaces = version.cloned().unwrap_or(json!("?"));
            if let Some(here) = here.filter(|here| here.get("problem") == Some(&json!(""))) {
                former = json!({"name": here["name"], "version": here["version"], "author": here["author"]});
            }
        }
        self.staged.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(token.clone(), (root, about.clone()));
        Ok(json!({"token": token, "addon": about, "replaces": replaces, "former": former}))
    }

    /// `confirm`: a staged add-on moved in, in place of the one of its id. A new one is switched on, an
    /// update is as the former was; that one is given back, for `settle` or `bring_back`. `failed`: as
    /// in `list`.
    pub fn confirm(&self, token: &str, trusting: bool, failed: &Map<String, Value>) -> Result<(Map<String, Value>, Option<Former>), Said> {
        let staged = {
            let mut staged = self.staged.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some((_, about)) = staged.get(token) {
                if about.get("code") == Some(&json!(true)) && !trusting {
                    return Err(trust(about.get("name").and_then(Value::as_str).unwrap_or("")));
                }
            }
            staged.remove(token)
        };
        let Some((root, about)) = staged else { return refused("That add-on is no longer pending: add it again.") };
        let id = about.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let target = self.folder.join(&id);
        let place = root.parent().map(Path::to_path_buf).unwrap_or_default();
        let moved = (|| {
            let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut state = self.to_change()?;
            let old = place.join("old");
            // One that was deleted and only waits for its files to be let go is no former version.
            let former = (target.is_dir() && !list_of(&state, "remove").contains(&id)).then(|| Former {
                id: id.clone(),
                version: read_manifest(&target).ok().and_then(|about| about.get("version").and_then(Value::as_str).map(str::to_string)).unwrap_or_default(),
                place: place.clone(),
                trusted: state["trusted"].get(&id).cloned(),
                worked: list_of(&state, "on").contains(&id) && !failed.get(&id).is_some_and(|why| crate::library::truthy(Some(why))),
            });
            if target.is_dir() && std::fs::rename(&target, &old).is_err() {
                return refused("The existing add-on is in use: switch it off, restart the app and add it again.");
            }
            if std::fs::rename(&root, &target).is_err() {
                // The one that was there goes back: it is not lost for the new one's sake.
                let _ = std::fs::rename(&old, &target);
                return refused("The add-on could not be installed.");
            }
            let mut on = list_of(&state, "on");
            if former.is_none() {
                on.retain(|other| *other != id);
                on.push(id.clone());
            }
            let remove: Vec<Value> = list_of(&state, "remove").into_iter().filter(|other| *other != id).map(Value::String).collect();
            state.insert("on".into(), json!(on));
            state.insert("remove".into(), Value::Array(remove));
            if let Some(Value::Object(trusted)) = state.get_mut("trusted") {
                trusted.shift_remove(&id);
                if about.get("code") == Some(&json!(true)) {
                    trusted.insert(id.clone(), json!(code_hash(&target)));
                }
            }
            if let Err(why) = self.save(&state) {
                let _ = std::fs::rename(&target, &root);
                let _ = std::fs::rename(&old, &target);
                return Err(why);
            }
            if former.is_none() {
                let _ = std::fs::remove_dir_all(&old);
            }
            Ok(former)
        })();
        self.forget(&id);
        match moved {
            Ok(Some(former)) => Ok((about, Some(former))),
            moved => {
                self.drop_place(&place, &id);
                moved.map(|_| (about, None))
            }
        }
    }

    fn forget(&self, id: &str) {
        self.seen.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(id);
    }

    /// The new version stays: the former one, with whatever the user had put into it, goes into the bin,
    /// or stays among the add-ons where the bin does not take it. Whether it is in the bin.
    pub fn settle(&self, former: Former) -> bool {
        let kept = self.keep(&former.place.join("old"), &former.id);
        self.drop_place(&former.place, &former.id);
        let binned = kept.is_some_and(|kept| crate::recycle::takes(std::slice::from_ref(&kept)) && crate::recycle::delete_folder(&kept, true));
        // Only when nothing else is kept there.
        let _ = std::fs::remove_dir(self.folder.join(FORMER));
        binned
    }

    /// The new version does not load: the former one is put in its place again, trusted as it was; that
    /// it is on did not change. False when that cannot be done: then the former one is kept.
    pub fn bring_back(&self, former: &Former) -> bool {
        let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let target = self.folder.join(&former.id);
        let (old, new) = (former.place.join("old"), former.place.join("new"));
        let back = std::fs::rename(&target, &new).is_ok() && (std::fs::rename(&old, &target).is_ok() || {
            let _ = std::fs::rename(&new, &target);
            false
        });
        // Not written, its code is asked to be trusted again: its row says so.
        let _ = self.to_change().and_then(|mut state| {
            let Some(hash) = former.trusted.as_ref().filter(|_| back) else { return Ok(()) };
            if let Some(Value::Object(trusted)) = state.get_mut("trusted") {
                trusted.insert(former.id.clone(), hash.clone());
            }
            self.save(&state)
        });
        // The mark of the code the engine hangs on: the next engine would leave the former one out for it.
        if back && self.loading().as_ref() == Some(&former.id) {
            let _ = std::fs::remove_file(self.state_path.with_file_name(LOADING));
        }
        self.drop_place(&former.place, &former.id);
        self.forget(&former.id);
        back
    }

    /// `cancel`: a staged add-on dropped.
    pub fn cancel(&self, token: &str) {
        let staged = self.staged.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(token);
        if let Some((root, _)) = staged {
            if let Some(place) = root.parent() {
                let _ = std::fs::remove_dir_all(place);
            }
        }
    }

    /// `put_off`: an add-on whose code ended the engine as it was loaded, switched off; its trust is kept.
    pub fn put_off(&self, id: &str) {
        let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let Ok(mut state) = self.to_change() else { return };
        let on: Vec<Value> = list_of(&state, "on").into_iter().filter(|other| other != id).map(Value::String).collect();
        state.insert("on".into(), Value::Array(on));
        // Said in the log: the engine, which asks for it, has left the add-on out by itself.
        let _ = self.save(&state);
    }

    /// `remove`, first half: the add-on switched off and its trust forgotten. The engine is told
    /// before `delete` takes its files away.
    pub fn take_off(&self, id: &str) -> Result<(), Said> {
        if !self.folders().iter().any(|one| one == id) {
            return refused("There is no such add-on.");
        }
        {
            let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut state = self.to_change()?;
            let on: Vec<Value> = list_of(&state, "on").into_iter().filter(|other| other != id).map(Value::String).collect();
            state.insert("on".into(), Value::Array(on));
            if let Some(Value::Object(trusted)) = state.get_mut("trusted") {
                trusted.shift_remove(id);
            }
            self.save(&state)?;
        }
        Ok(())
    }

    /// `remove`, second half: an add-on's folder deleted, or, when a file of it is in use,
    /// hidden and deleted when the app starts next. Returns whether it is gone now; refused when it
    /// is not and that could not be written down: then it is still listed, switched off.
    pub fn delete(&self, id: &str) -> Result<bool, Said> {
        let folder = self.folder.join(id);
        let _ = remove_all(&folder);
        let gone = !folder.exists();
        if !gone {
            let _held = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut state = self.to_change().or_else(|_| refused(NOT_DELETED))?;
            let mut remove: Vec<Value> = list_of(&state, "remove").into_iter().filter(|other| other != id).map(Value::String).collect();
            remove.push(json!(id));
            state.insert("remove".into(), Value::Array(remove));
            self.save(&state).or_else(|_| refused(NOT_DELETED))?;
        }
        self.forget(id);
        Ok(gone)
    }
}

/// `shutil.rmtree(path, ignore_errors=True)`: as much as can be deleted.
fn remove_all(path: &Path) -> std::io::Result<()> {
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            let inner = entry.path();
            if inner.is_dir() && !linked(&inner) {
                let _ = remove_all(&inner);
            } else {
                let _ = std::fs::remove_file(&inner).or_else(|_| std::fs::remove_dir(&inner));
            }
        }
    }
    std::fs::remove_dir(path)
}

/// The version of an add-on's folder as a part of a folder's name; '' when it says none.
fn version_of(folder: &Path) -> String {
    let said = read_manifest(folder).ok().and_then(|about| about.get("version").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
    let plain: String = said.chars().take(40).map(|one| if one.is_ascii_alphanumeric() || ".+-_".contains(one) { one } else { '-' }).collect();
    plain.trim_end_matches('.').to_string()
}

fn list_of(state: &Map<String, Value>, key: &str) -> Vec<String> {
    state.get(key).and_then(Value::as_array).map(|items| items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

/// `_stamp`: every file's place, time and size, to see an add-on changed.
fn stamp(folder: &Path) -> Stamp {
    let mut found = Vec::new();
    let mut waiting = vec![folder.to_path_buf()];
    while let Some(root) = waiting.pop() {
        let Ok(entries) = std::fs::read_dir(&root) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if !linked(&path) {
                    waiting.push(path);
                }
                continue;
            }
            let Ok(meta) = std::fs::metadata(&path) else { continue };
            let when = meta.modified().ok().and_then(|when| when.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |when| when.as_nanos());
            found.push((path.strip_prefix(folder).map(|rest| rest.to_string_lossy().to_string()).unwrap_or_default(), when, meta.len()));
        }
    }
    found.sort();
    found
}

/// 32 hex digits, as `uuid.uuid4().hex`.
fn token() -> String {
    let mut bytes = [0u8; 16];
    let _ = getrandom::fill(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addon_003_a_replacement_that_cannot_be_moved_in_leaves_the_one_that_was_there() {
        let data = std::env::temp_dir().join(format!("nyxd-addon-back-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let store = Store::new(&data);
        let zip = |version: &str| {
            let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            writer.start_file(MANIFEST, zip::write::SimpleFileOptions::default()).unwrap();
            std::io::Write::write_all(&mut writer, json!({"id": "my-pack", "name": "My pack", "version": version, "api": 1}).to_string().as_bytes()).unwrap();
            writer.finish().unwrap().into_inner()
        };
        let staged = |version: &str| store.stage(&zip(version), &Map::new()).map_err(|_| "refused").unwrap()["token"].as_str().unwrap().to_string();
        assert!(store.confirm(&staged("1.0"), false, &Map::new()).is_ok());
        let next = staged("2.0");
        // What was unpacked is gone before it is confirmed: the move in fails.
        let root = store.staged.lock().unwrap()[&next].0.clone();
        std::fs::remove_dir_all(&root).unwrap();
        assert!(store.confirm(&next, false, &Map::new()).is_err());
        let kept = std::fs::read_to_string(data.join("addons").join("my-pack").join(MANIFEST)).expect("the first is still there");
        assert!(kept.contains("1.0"));
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn addon_017_an_add_on_whose_code_the_engine_did_not_get_through_says_so() {
        let data = std::env::temp_dir().join(format!("nyxd-addon-hung-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let store = Store::new(&data);
        for id in ["hung", "fine"] {
            crate::addons::tests::make(&data, id, id, true);
        }
        let failed = |id: &str| store.list(&Map::new()).into_iter().find(|one| one["id"] == id).unwrap()["failed"].clone();
        assert_eq!(failed("hung"), "");
        std::fs::write(data.join(LOADING), r#"{"loading": "hung", "stopped": []}"#).unwrap();
        assert_eq!((failed("hung"), failed("fine")), (json!(NOT_LOADED), json!("")));
        // Switched off, it is no longer said to be at it; what the engine says itself goes first.
        let said = json!({"hung": "Its code is broken."}).as_object().cloned().unwrap();
        assert_eq!(store.list(&said).into_iter().find(|one| one["id"] == "hung").unwrap()["failed"], "Its code is broken.");
        store.put_off("hung");
        assert_eq!(failed("hung"), "");
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn the_places_a_file_may_have() {
        assert!(allowed("nyxdiffusion-addon.json"));
        assert!(allowed("cover.PNG") && allowed("LICENSE") && allowed("readme.md"));
        assert!(allowed("luts/warm.CUBE") && allowed("sampling/x.py"));
        assert!(!allowed("luts/a/b.cube") && !allowed("luts/x.py") && !allowed("run.exe") && !allowed("other/x.json"));
        assert!(not_a_bare_name("a/b.py") && not_a_bare_name("C:b.py") && !not_a_bare_name("b.py"));
    }
}
