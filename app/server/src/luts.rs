//! The LUTs there are, as nyxdiffusion/luts.py finds them (`Luts.find`): those taken in
//! (luts/index.json, each with its table luts/<id>.npy) and the .cube files of the add-ons that
//! are on, whose id is worked out of the file (`read_cube`, `content_id`). Listed, taken in,
//! deleted and put back here (`Luts`, `/adjust/luts`, `/adjust/luts/add`, `/adjust/luts/delete`,
//! `/adjust/luts/restore`), and prepared for Adjust to apply (`Luts::prepared`, lut_tables.rs).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::addons::Addons;
use crate::py;

const MAX_FILE: usize = 64 * 1024 * 1024;
const MAX_NAME: usize = 80;
const INDEX: &str = "index.json";
const DELETED: &str = ".npy.deleted";
const MAX_3D: f64 = 129.0;
const MAX_LUTS: usize = 200;
/// Tables prepared for applying, the last used.
const PREPARED: usize = 4;
const MAX_1D: f64 = 65536.0;

fn id_pattern() -> &'static Regex {
    static ID: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    ID.get_or_init(|| Regex::new(r"^[0-9a-f]{16}$").expect("the pattern is right"))
}

/// `luts.is_id`.
pub fn is_id(value: &str) -> bool {
    py::matches(id_pattern(), value)
}

/// The ids of every LUT there is.
pub fn ids(data: &Path) -> HashSet<String> {
    let folder = data.join("luts");
    let mut found = HashSet::new();
    if let Ok(raw) = std::fs::read(folder.join("index.json")) {
        if let Ok(Value::Object(saved)) = std::str::from_utf8(&raw).map_or(Ok(Value::Null), serde_json::from_str::<Value>) {
            for entry in saved.get("luts").and_then(Value::as_array).into_iter().flatten() {
                if let Some(id) = entry.get("id").and_then(Value::as_str) {
                    if is_id(id) && folder.join(format!("{id}.npy")).is_file() {
                        found.insert(id.to_string());
                    }
                }
            }
        }
    }
    for file in Addons::of(data).files("luts", ".cube") {
        if let Some(id) = std::fs::read(&file.path).ok().and_then(|data| content_id(&data)) {
            found.insert(id);
        }
    }
    found
}

/// `str.splitlines()`.
fn lines(text: &str) -> Vec<&str> {
    let mut found = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        if matches!(c, '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{1c}' | '\u{1d}' | '\u{1e}' | '\u{85}' | '\u{2028}' | '\u{2029}') {
            found.push(&text[start..at]);
            let mut end = at + c.len_utf8();
            if c == '\r' {
                if let Some(&(next, '\n')) = chars.peek() {
                    chars.next();
                    end = next + 1;
                }
            }
            start = end;
        }
    }
    if start < text.len() {
        found.push(&text[start..]);
    }
    found
}

/// `str.split()`.
fn words(text: &str) -> Vec<&str> {
    text.split(py::is_space).filter(|word| !word.is_empty()).collect()
}

fn three(given: &[&str]) -> Option<[f64; 3]> {
    let values: Vec<f64> = given.iter().map(|word| py::float(word)).collect::<Option<_>>()?;
    (values.len() == 3 && values.iter().all(|value| value.is_finite())).then(|| [values[0], values[1], values[2]])
}

/// `content_id(read_cube(data))`, or None for a file read_cube refuses.
pub fn content_id(data: &[u8]) -> Option<String> {
    read_cube(data, "").map(|cube| cube.id)
}

/// What `read_cube` says of a file, with its `content_id`.
pub struct Cube {
    pub name: String,
    pub kind: &'static str,
    pub size: usize,
    pub id: String,
    /// DOMAIN_MIN and DOMAIN_MAX.
    pub domain: [[f64; 3]; 2],
    /// The rows of colour as float32, red changing fastest.
    pub table: Vec<f32>,
}

/// The title of a TITLE line: quoted it may hold a "#", unquoted a "#" starts a comment.
fn title_of(line: &str) -> String {
    let rest = py::strip(&py::strip(line)["TITLE".len()..]);
    if let Some(quoted) = rest.strip_prefix('"') {
        if let Some(end) = quoted.rfind('"') {
            return quoted[..end].to_string();
        }
    }
    py::strip(rest.split('#').next().unwrap_or("")).trim_matches('"').to_string()
}

/// `read_cube(data, file_name)` without its table, or None where it refuses the file.
pub fn read_cube(data: &[u8], file_name: &str) -> Option<Cube> {
    read_cube_said(data, file_name).ok()
}

fn three_said(given: &[&str], what: &str) -> Result<[f64; 3], String> {
    three(given).ok_or_else(|| what.to_string())
}

/// `read_cube(data, file_name)` without its table; refused with the sentence read_cube says.
pub fn read_cube_said(data: &[u8], file_name: &str) -> Result<Cube, String> {
    const NOT: &str = "That file is not a .cube LUT.";
    const DOMAIN: &str = "DOMAIN_MIN and DOMAIN_MAX are three numbers each.";
    if data.is_empty() {
        return Err("no file".into());
    }
    if data.len() > MAX_FILE {
        return Err("That file is too large.".into());
    }
    let text = std::str::from_utf8(data).map_err(|_| NOT.to_string())?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let all = lines(text);
    let mut sizes: Vec<(&str, usize)> = Vec::new();
    let (mut low, mut high) = ([0.0f64; 3], [1.0f64; 3]);
    let mut start = all.len();
    let mut title: Option<String> = None;
    for (at, line) in all.iter().enumerate() {
        let said = words(line.split('#').next().unwrap_or(""));
        let Some(head) = said.first() else { continue };
        if !head.chars().next().is_some_and(char::is_alphabetic) {
            start = at;
            break;
        }
        match *head {
            "TITLE" => title = Some(title_of(line)),
            "LUT_3D_SIZE" | "LUT_1D_SIZE" => {
                let (kind, limit) = if *head == "LUT_3D_SIZE" { ("3d", MAX_3D) } else { ("1d", MAX_1D) };
                let sentence = format!("{head} is 2 to {}.", limit as u64);
                let value = if said.len() == 2 { py::float(said[1]).ok_or_else(|| sentence.clone())? } else { f64::NAN };
                if !(value.is_finite() && value == value.trunc() && (2.0..=limit).contains(&value)) {
                    return Err(sentence);
                }
                match sizes.iter_mut().find(|(one, _)| *one == kind) {
                    Some(place) => place.1 = value as usize,
                    None => sizes.push((kind, value as usize)),
                }
            }
            "DOMAIN_MIN" => low = three_said(&said[1..], DOMAIN)?,
            "DOMAIN_MAX" => high = three_said(&said[1..], DOMAIN)?,
            "LUT_3D_INPUT_RANGE" | "LUT_1D_INPUT_RANGE" => {
                let pair: Vec<f64> = said[1..].iter().map(|word| py::float(word)).collect::<Option<_>>().unwrap_or_default();
                if pair.len() != 2 || !pair.iter().all(|value| value.is_finite()) {
                    return Err(DOMAIN.into());
                }
                (low, high) = ([pair[0]; 3], [pair[1]; 3]);
            }
            _ => {}
        }
    }
    if sizes.is_empty() {
        return Err("That file is not a .cube LUT: it has no LUT_3D_SIZE or LUT_1D_SIZE line.".into());
    }
    if sizes.len() == 2 {
        return Err("A .cube with both a 1D and a 3D table is not read: export it as one 3D table.".into());
    }
    if !low.iter().zip(&high).all(|(a, b)| a < b) {
        return Err("DOMAIN_MIN must be below DOMAIN_MAX on each colour.".into());
    }
    let (kind, size) = sizes[0];
    let body: Vec<&str> = all[start..].iter().map(|line| line.split('#').next().unwrap_or("")).collect();
    let values: Option<Vec<f64>> = body.iter().flat_map(|line| words(line)).map(py::float).collect();
    let values = match values {
        Some(values) if values.len().is_multiple_of(3) && values.iter().all(|value| value.is_finite()) => values,
        _ => {
            for (offset, line) in body.iter().enumerate() {
                let said = words(line);
                if !said.is_empty() {
                    three_said(&said, &format!("LUT line {} must contain three numbers.", start + offset + 1))?;
                }
            }
            return Err(NOT.into());
        }
    };
    let needed = if kind == "3d" { size.checked_pow(3).ok_or(NOT)? } else { size };
    if values.len() / 3 != needed {
        return Err(format!("The LUT has {} rows of colour where its size needs {needed}.", values.len() / 3));
    }
    let mut digest = Sha256::new();
    digest.update(format!("{kind} {size} ").as_bytes());
    for value in low.iter().chain(&high) {
        digest.update(value.to_le_bytes());
    }
    for value in &values {
        digest.update((*value as f32).to_le_bytes());
    }
    let hex: String = digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    let name = title.unwrap_or_else(|| {
        let base = file_name.rsplit(['/', '\\']).next().unwrap_or("");
        let lower = base.to_lowercase();
        if lower.ends_with(".cube") && lower.len() == base.len() { base[..base.len() - 5].to_string() } else { base.to_string() }
    });
    let name: String = py::strip(&name).chars().take(MAX_NAME).collect();
    let name = py::strip(&name);
    Ok(Cube {
        name: if name.is_empty() { "LUT".into() } else { name.to_string() },
        kind,
        size,
        id: hex[..16].to_string(),
        domain: [low, high],
        table: values.iter().map(|value| *value as f32).collect(),
    })
}

/// An entry of the index the engine would read: an object with an id of ours whose table is
/// on disk, and the fields a LUT is shown with.
fn usable(folder: &Path, entry: &Value) -> bool {
    let Value::Object(entry) = entry else { return false };
    let Some(Value::String(id)) = entry.get("id") else { return false };
    is_id(id)
        && folder.join(format!("{id}.npy")).is_file()
        && entry.get("name").is_some_and(Value::is_string)
        && ["kind", "size", "created"].iter().all(|key| entry.contains_key(*key))
}

/// `Luts._shown`.
fn shown(entry: &Map<String, Value>) -> Value {
    let mut shown = Map::new();
    for key in ["id", "name", "kind", "size", "created"] {
        shown.insert(key.into(), entry.get(key).cloned().unwrap_or(Value::Null));
    }
    if let Some(addon) = entry.get("addon").filter(|addon| crate::library::truthy(Some(addon))) {
        shown.insert("addon".into(), addon.clone());
    }
    Value::Object(shown)
}

pub struct Refused(pub String);

/// The LUTs of the data folder, as `luts.Luts` keeps them: deleted ones wait in memory (and as
/// <id>.npy.deleted) to be put back until the server stops.
pub struct Luts {
    data: PathBuf,
    state: Mutex<State>,
}

/// A file's time and size.
type Stamp = (std::time::SystemTime, u64);

#[derive(Default)]
struct State {
    deleted: HashMap<String, Map<String, Value>>,
    cubes: HashMap<PathBuf, (Stamp, Map<String, Value>)>,
    prepared: Vec<(String, std::sync::Arc<crate::lut_tables::Prepared>)>,
}

impl Luts {
    /// Tables deleted before are gone for good: they could only be put back while the server
    /// that deleted them ran.
    pub fn new(data: PathBuf) -> Luts {
        if let Ok(found) = std::fs::read_dir(data.join("luts")) {
            for entry in found.flatten() {
                if entry.file_name().to_string_lossy().ends_with(DELETED) {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
        Luts { data, state: Mutex::new(State::default()) }
    }

    fn folder(&self) -> PathBuf {
        self.data.join("luts")
    }

    fn read(&self) -> Vec<Map<String, Value>> {
        let folder = self.folder();
        let Ok(raw) = std::fs::read(folder.join(INDEX)) else { return Vec::new() };
        let Ok(Value::Object(saved)) = std::str::from_utf8(&raw).map_or(Ok(Value::Null), serde_json::from_str::<Value>) else {
            return Vec::new();
        };
        let listed = saved.get("luts").and_then(Value::as_array).cloned().unwrap_or_default();
        listed.into_iter().filter(|entry| usable(&folder, entry)).filter_map(|entry| entry.as_object().cloned()).collect()
    }

    fn write(&self, entries: &[Map<String, Value>]) -> std::io::Result<()> {
        py::write_whole(&self.folder().join(INDEX), &py::dumps_line(&json!({"version": 1, "luts": entries})))
    }

    fn added(&self, state: &mut State) -> Vec<Map<String, Value>> {
        let mut found = Vec::new();
        for file in Addons::of(&self.data).files("luts", ".cube") {
            let Ok(meta) = std::fs::metadata(&file.path) else { continue };
            let stamp = (meta.modified().unwrap_or(std::time::UNIX_EPOCH), meta.len());
            let fresh = state.cubes.get(&file.path).is_some_and(|(kept, _)| *kept == stamp);
            if !fresh {
                let name = file.path.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
                let Some(cube) = std::fs::read(&file.path).ok().and_then(|data| read_cube(&data, &name)) else { continue };
                let entry = json!({"name": cube.name, "kind": cube.kind, "size": cube.size, "id": cube.id, "created": 0.0});
                state.cubes.insert(file.path.clone(), (stamp, entry.as_object().cloned().unwrap_or_default()));
            }
            let mut entry = state.cubes[&file.path].1.clone();
            entry.insert("addon".into(), Value::String(file.label));
            found.push(entry);
        }
        found
    }

    fn all(&self, state: &mut State) -> Vec<Map<String, Value>> {
        let mut entries = self.read();
        let mut ids: HashSet<String> = entries.iter().filter_map(|entry| entry["id"].as_str().map(str::to_string)).collect();
        for entry in self.added(state) {
            if ids.insert(entry["id"].as_str().unwrap_or_default().to_string()) {
                entries.push(entry);
            }
        }
        entries
    }

    /// `Luts.list`: by name, case folded.
    pub fn list(&self) -> Vec<Value> {
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut entries = self.all(&mut state);
        entries.sort_by_cached_key(|entry| py::casefold(entry["name"].as_str().unwrap_or_default()));
        entries.iter().map(shown).collect()
    }

    pub fn find(&self, id: &str) -> Option<Value> {
        if !is_id(id) {
            return None;
        }
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        self.all(&mut state).iter().find(|entry| entry["id"] == id).map(shown)
    }

    /// `Luts.add`: a .cube file taken in. (its entry, whether it was here already: then the
    /// entry is the one here, with the name it has here).
    pub fn add(&self, data: &[u8], file_name: &str) -> Result<(Value, bool), Refused> {
        let cube = read_cube_said(data, file_name).map_err(Refused)?;
        let _state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let entries = self.read();
        if let Some(same) = entries.iter().find(|entry| entry["id"] == cube.id.as_str()) {
            return Ok((shown(same), true));
        }
        if entries.len() >= MAX_LUTS {
            return Err(Refused(format!("There are {MAX_LUTS} LUTs: delete one first.")));
        }
        let folder = self.folder();
        let saved = (|| -> std::io::Result<()> {
            std::fs::create_dir_all(&folder)?;
            let shape: Vec<usize> = if cube.kind == "3d" { vec![cube.size; 3].into_iter().chain([3]).collect() } else { vec![cube.size, 3] };
            let path = folder.join(format!("{}.npy", cube.id));
            let temp = folder.join(format!("{}.npy.tmp", cube.id));
            std::fs::write(&temp, crate::lut_tables::npy(&shape, &cube.table))?;
            std::fs::rename(&temp, &path)
        })();
        if saved.is_err() {
            return Err(Refused("The LUT could not be saved.".into()));
        }
        let entry = json!({"id": cube.id, "name": cube.name, "kind": cube.kind, "size": cube.size,
                           "domain": cube.domain, "created": py::seconds_now()});
        let entry = entry.as_object().cloned().unwrap_or_default();
        let mut all = entries;
        all.push(entry.clone());
        if self.write(&all).is_err() {
            return Err(Refused("The LUTs could not be saved.".into()));
        }
        Ok((shown(&entry), false))
    }

    /// `Luts.get`: the LUT prepared for applying, or None when it is not here.
    pub fn prepared(&self, id: &str) -> Option<std::sync::Arc<crate::lut_tables::Prepared>> {
        if !is_id(id) {
            return None;
        }
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(at) = state.prepared.iter().position(|(one, _)| one == id) {
            let found = state.prepared.remove(at);
            state.prepared.push(found.clone());
            return Some(found.1);
        }
        let entry = self.all(&mut state).into_iter().find(|entry| entry["id"] == id)?;
        let (kind, domain, table, size) = if let Some(path) = Addons::of(&self.data).files("luts", ".cube").into_iter()
            .map(|file| file.path)
            .find(|path| state.cubes.get(path).is_some_and(|(_, cube)| cube["id"] == id) && entry.contains_key("addon"))
        {
            let cube = std::fs::read(&path).ok().and_then(|data| read_cube(&data, ""))?;
            (cube.kind == "3d", cube.domain, cube.table, cube.size)
        } else {
            let domain: [[f64; 3]; 2] = serde_json::from_value(entry.get("domain")?.clone()).ok()?;
            let (shape, table) = crate::lut_tables::read_npy(&std::fs::read(self.folder().join(format!("{id}.npy"))).ok()?)?;
            let kind = entry.get("kind").and_then(Value::as_str) == Some("3d");
            let size = *shape.first()?;
            let fits = if kind { shape == [size, size, size, 3] } else { shape == [size, 3] };
            if !fits {
                return None;
            }
            (kind, domain, table, size)
        };
        let prepared = std::sync::Arc::new(crate::lut_tables::prepare(kind, size, &table, domain));
        state.prepared.push((id.to_string(), prepared.clone()));
        if state.prepared.len() > PREPARED {
            state.prepared.remove(0);
        }
        Some(prepared)
    }

    /// `Luts.forget`: the prepared tables dropped (an add-on was switched on or off).
    pub fn forget(&self) {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).prepared.clear();
    }

    /// `Luts.delete`.
    pub fn delete(&self, id: &str) -> Result<Value, Refused> {
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let entries = self.read();
        // The first entry of that id only, as the engine's `other is not entry` does with an
        // index edited by hand that names one id twice.
        let Some(at) = entries.iter().position(|entry| is_id(id) && entry["id"] == id) else {
            if let Some(added) = self.added(&mut state).into_iter().find(|other| other["id"] == id) {
                return Err(Refused(format!(
                    "This LUT comes with the add-on “{}”: switch the add-on off to remove it.",
                    added["addon"].as_str().unwrap_or_default()
                )));
            }
            return Err(Refused("There is no such LUT.".into()));
        };
        let folder = self.folder();
        std::fs::rename(folder.join(format!("{id}.npy")), folder.join(format!("{id}{DELETED}")))
            .map_err(|_| Refused("There is no such LUT.".into()))?;
        let mut kept = entries;
        let entry = kept.remove(at);
        if self.write(&kept).is_err() {
            let _ = std::fs::rename(folder.join(format!("{id}{DELETED}")), folder.join(format!("{id}.npy")));
            return Err(Refused("The LUTs could not be saved.".into()));
        }
        state.deleted.insert(id.to_string(), entry.clone());
        Ok(shown(&entry))
    }

    /// `Luts.restore`.
    pub fn restore(&self, id: &str) -> Result<Value, Refused> {
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let folder = self.folder();
        let gone = folder.join(format!("{id}{DELETED}"));
        let Some(entry) = state.deleted.get(id).filter(|_| is_id(id) && gone.is_file()).cloned() else {
            return Err(Refused("There is no such LUT.".into()));
        };
        let mut entries = self.read();
        std::fs::rename(&gone, folder.join(format!("{id}.npy"))).map_err(|_| Refused("There is no such LUT.".into()))?;
        if !entries.iter().any(|other| other["id"] == id) {
            entries.push(entry.clone());
            if self.write(&entries).is_err() {
                let _ = std::fs::rename(folder.join(format!("{id}.npy")), &gone);
                return Err(Refused("The LUTs could not be saved.".into()));
            }
        }
        state.deleted.remove(id);
        Ok(shown(&entry))
    }

    pub fn answer_list(&self) -> (u16, Value) {
        (200, json!({"luts": self.list()}))
    }

    /// `Works.answer_lut_delete`: refused while a look uses it.
    pub fn answer_delete(&self, looks: &crate::looks::Looks, body: &Map<String, Value>) -> (u16, Value) {
        let id = py::id_text(body.get("id"));
        if self.find(&id).is_none() {
            return (404, json!({"error": "There is no such LUT."}));
        }
        for look in looks.list() {
            let steps = look.get("stack").and_then(|stack| stack.get("steps")).and_then(Value::as_array).cloned().unwrap_or_default();
            if steps.iter().any(|step| step.get("op") == Some(&json!("lut")) && step.get("lut") == Some(&json!(id))) {
                let name = look.get("name").and_then(Value::as_str).unwrap_or_default();
                return (400, json!({"error": format!("The preset “{name}” uses this LUT: change or delete the preset first.")}));
            }
        }
        match self.delete(&id) {
            Ok(entry) => (200, json!({"deleted": entry, "luts": self.list()})),
            Err(Refused(why)) => (404, json!({"error": why})),
        }
    }

    pub fn answer_restore(&self, body: &Map<String, Value>) -> (u16, Value) {
        match self.restore(&py::id_text(body.get("id"))) {
            Ok(entry) => (200, json!({"lut": entry, "luts": self.list()})),
            Err(Refused(why)) => (404, json!({"error": why})),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_and_words_as_python_splits_them() {
        assert_eq!(lines("a\r\nb\rc\nd\u{2028}e\n"), ["a", "b", "c", "d", "e"]);
        assert_eq!(lines("a\n\nb"), ["a", "", "b"]);
        assert_eq!(words(" a\t b\u{1f}c "), ["a", "b", "c"]);
    }
}
