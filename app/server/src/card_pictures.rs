//! The pictures of the cards, read only, as nyxdiffusion/card_pictures.py keeps them: a card
//! shows the first it has of "chosen" (a library picture picked for it), "made" (one made for
//! it) and Style Grid's thumbnail, unless that is hidden. The first two are files of the data
//! folder's card_pictures/ named by the card's key, with card_pictures.json saying what each
//! is; Style Grid's thumbnails are found in its folder and never written. Changing them stays
//! with the engine for now. tests/test_cards_read_rust.py holds the two to one answer.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use md5::{Digest as _, Md5};
use serde_json::{json, Map, Value};
use sha1::Sha1;

use crate::library::truthy;
use crate::py;

const KINDS: [&str; 2] = ["chosen", "made"];
const STYLE_GRID_EXTS: [&str; 5] = [".webp", ".png", ".jpg", ".jpeg", ".gif"];

/// `key_of`: sha1 of "<source>\n<name>", its first 20 hex digits.
pub fn key_of(source: &str, name: &str) -> String {
    let digest = Sha1::digest(format!("{source}\n{name}").as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>()[..20].to_string()
}

fn md5_hex(text: &str) -> String {
    Md5::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `os.path.normcase(os.path.normpath(os.path.abspath(path)))` on Windows: one spelling of a
/// path, to compare two.
fn same_spelling(path: &Path) -> String {
    let whole = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let text = whole.to_string_lossy().replace('/', "\\");
    let text = if text.len() > 3 { text.trim_end_matches('\\').to_string() } else { text };
    text.to_lowercase()
}

/// The drive and the names of an absolute path.
fn drive_and_names(path: &Path) -> (String, Vec<String>) {
    let whole = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let mut drive = String::new();
    let mut names: Vec<String> = Vec::new();
    for part in whole.components() {
        match part {
            Component::Prefix(prefix) => drive = prefix.as_os_str().to_string_lossy().replace('/', "\\"),
            Component::Normal(name) => names.push(name.to_string_lossy().into_owned()),
            Component::ParentDir => {
                names.pop();
            }
            Component::RootDir | Component::CurDir => {}
        }
    }
    (drive, names)
}

/// `os.path.relpath(path, start)` with "/" between, or None where Python raises (another
/// drive).
fn relative(path: &Path, start: &Path) -> Option<String> {
    let (path_drive, path_names) = drive_and_names(path);
    let (start_drive, start_names) = drive_and_names(start);
    if path_drive.to_lowercase() != start_drive.to_lowercase() {
        return None;
    }
    let common = start_names.iter().zip(&path_names).take_while(|(one, other)| one.to_lowercase() == other.to_lowercase()).count();
    let mut made: Vec<String> = vec!["..".to_string(); start_names.len() - common];
    made.extend(path_names[common..].iter().cloned());
    Some(if made.is_empty() { ".".to_string() } else { made.join("/") })
}

/// Where Style Grid keeps its thumbnails and packs, as `Host.stylegrid()` says it for the copy
/// of its folder: {folders, roots, bases}. None when there is no such folder.
struct Where {
    folders: Vec<PathBuf>,
    roots: Vec<(String, PathBuf)>,
    bases: Vec<PathBuf>,
}

fn where_of(style_grid: Option<&Path>) -> Option<Where> {
    let data = style_grid.filter(|folder| folder.is_dir())?;
    let data = std::path::absolute(data).unwrap_or_else(|_| data.to_path_buf());
    let (imports, samples) = (data.join("imports"), data.join("samples"));
    Some(Where {
        folders: vec![data.join("thumbnails")],
        roots: vec![("data".into(), data.clone()), ("imports".into(), imports.clone()), ("samples".into(), samples.clone())],
        bases: vec![data, imports, samples],
    })
}

/// `StyleGrid.suffixes`: what Style Grid puts after "<name>::" for a pack, in the order it
/// looks. Empty for no path.
fn suffixes(path: &str, at: &Where) -> Vec<String> {
    if path.is_empty() {
        return Vec::new();
    }
    let path = Path::new(path);
    let whole = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let parent = whole.parent().map(Path::to_path_buf).unwrap_or_default();
    let base = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let mut found = Vec::new();
    if let Some((prefix, _)) = at.roots.iter().find(|(_, folder)| same_spelling(folder) == same_spelling(&parent)) {
        found.push(format!("{prefix}/{base}"));
    }
    let made = at.bases.iter().filter_map(|folder| relative(&whole, folder)).find(|made| !made.starts_with(".."));
    found.push(made.unwrap_or(base));
    found
}

/// `StyleGrid.stems`: the names Style Grid may have given a card's thumbnail, in its order.
fn stems(name: &str, suffixes: &[String]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for text in suffixes.iter().map(|suffix| format!("{name}::{suffix}")).chain([name.to_string()]) {
        let stem = md5_hex(&text);
        if !found.contains(&stem) {
            found.push(stem);
        }
    }
    found
}

type Listing = HashMap<String, String>;
/// A folder's listing: when the folder was last changed, when that was asked, what it holds.
type Listed = (Option<SystemTime>, Instant, Listing);

/// Style Grid's thumbnails: each folder's listing kept, looked at again when it has changed,
/// and that asked at most once a second.
#[derive(Default)]
pub struct StyleGrid {
    listed: Mutex<HashMap<PathBuf, Listed>>,
}

impl StyleGrid {
    fn listing(&self, folder: &Path) -> Listing {
        let mut listed = self.listed.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((_, checked, found)) = listed.get(folder) {
            if checked.elapsed() < Duration::from_secs(1) {
                return found.clone();
            }
        }
        let Ok(meta) = std::fs::metadata(folder) else { return Listing::new() };
        let stamp = meta.modified().ok();
        if let Some((known, _, found)) = listed.get(folder) {
            if *known == stamp {
                let found = found.clone();
                listed.insert(folder.to_path_buf(), (stamp, Instant::now(), found.clone()));
                return found;
            }
        }
        let mut found = Listing::new();
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let (stem, ext) = py::splitext(&name);
            if STYLE_GRID_EXTS.contains(&ext.to_lowercase().as_str()) && !found.contains_key(stem) {
                found.insert(stem.to_string(), name.clone());
            }
        }
        listed.insert(folder.to_path_buf(), (stamp, Instant::now(), found.clone()));
        found
    }

    /// `StyleGrid.find`: the file of a card's thumbnail, or None. path: the pack's full path.
    fn find(&self, at: Option<&Where>, name: &str, path: &str, known: &mut HashMap<String, Vec<String>>) -> Option<PathBuf> {
        let at = at?;
        let listings: Vec<(&PathBuf, Listing)> = at.folders.iter().map(|folder| (folder, self.listing(folder))).collect();
        if listings.iter().all(|(_, listing)| listing.is_empty()) {
            return None;
        }
        let suffixes = known.entry(path.to_string()).or_insert_with(|| suffixes(path, at));
        for stem in stems(name, suffixes) {
            for (folder, listing) in &listings {
                if let Some(file) = listing.get(&stem) {
                    return Some(folder.join(file));
                }
            }
        }
        None
    }
}

/// The card pictures of a data folder, with Style Grid's beside them.
pub struct CardPictures {
    folder: PathBuf,
    style_grid: Option<PathBuf>,
    grid: StyleGrid,
}

/// `CardPictures._load`'s cards: the entries that are objects.
fn entries(index: &Path) -> Map<String, Value> {
    let Ok(raw) = std::fs::read(index) else { return Map::new() };
    let Ok(Value::Object(saved)) = std::str::from_utf8(&raw).map_or(Ok(Value::Null), serde_json::from_str::<Value>) else { return Map::new() };
    match saved.get("cards") {
        Some(Value::Object(cards)) => cards.iter().filter(|(_, entry)| entry.is_object()).map(|(key, entry)| (key.clone(), entry.clone())).collect(),
        _ => Map::new(),
    }
}

impl CardPictures {
    pub fn new(data: &Path, style_grid: Option<PathBuf>) -> CardPictures {
        CardPictures { folder: data.join("card_pictures"), style_grid, grid: StyleGrid::default() }
    }

    fn file(&self, key: &str, kind: &str) -> PathBuf {
        self.folder.join(format!("{key}.{kind}.webp"))
    }

    /// `_shown`: (kind, file, its record, Style Grid's file).
    fn shown(&self, entry: &Map<String, Value>, source: &str, name: &str, stylegrid: Option<PathBuf>) -> (&'static str, Option<PathBuf>, Map<String, Value>) {
        let key = key_of(source, name);
        for kind in KINDS {
            if truthy(entry.get(kind)) && self.file(&key, kind).is_file() {
                let record = entry[kind].as_object().cloned().unwrap_or_default();
                return (kind, Some(self.file(&key, kind)), record);
            }
        }
        if stylegrid.is_some() && !truthy(entry.get("hidden")) {
            return ("stylegrid", stylegrid, Map::new());
        }
        ("", None, Map::new())
    }

    /// `about_all`: what the page needs of the pictures of many cards, (source, name) each.
    /// path_of(source): the pack's full path.
    pub fn about_all(&self, cards: &[(String, String)], path_of: &mut dyn FnMut(&str) -> String) -> Vec<Map<String, Value>> {
        let entries = entries(&self.folder.join("card_pictures.json"));
        let at = where_of(self.style_grid.as_deref());
        let mut known: HashMap<String, Vec<String>> = HashMap::new();
        cards
            .iter()
            .map(|(source, name)| {
                let entry = entries.get(&key_of(source, name)).and_then(Value::as_object).cloned().unwrap_or_default();
                let path = path_of(source);
                let stylegrid = self.grid.find(at.as_ref(), name, &path, &mut known);
                let has_grid = stylegrid.is_some();
                let (kind, found, record) = self.shown(&entry, source, name, stylegrid);
                let stamp = found
                    .and_then(|file| std::fs::metadata(file).and_then(|meta| meta.modified()).ok())
                    .and_then(|when| when.duration_since(SystemTime::UNIX_EPOCH).ok())
                    .map_or(0, |since| since.as_secs());
                let made = kind == "made" || (truthy(entry.get("made")) && self.file(&key_of(source, name), "made").is_file());
                let at_value = [record.get("made"), record.get("at")].into_iter().find(|value| truthy(*value)).flatten().cloned().unwrap_or(json!(""));
                let mut about = Map::new();
                about.insert("picture".into(), json!(kind));
                about.insert("pv".into(), json!(stamp));
                about.insert("pictureAt".into(), at_value);
                about.insert("stylegrid".into(), json!(has_grid));
                about.insert("made".into(), json!(made));
                about.insert("hidden".into(), json!(truthy(entry.get("hidden"))));
                if kind == "made" {
                    let model = if truthy(record.get("model")) { py::py_str(&record["model"]) } else { String::new() };
                    about.insert("pictureModel".into(), json!(model));
                    about.insert("pictureSeed".into(), record.get("seed").cloned().unwrap_or(Value::Null));
                }
                about
            })
            .collect()
    }

    /// `shown(...)[1]`: the file of the picture a card shows, or None.
    pub fn shown_file(&self, source: &str, name: &str, path: &str) -> Option<PathBuf> {
        let entries = entries(&self.folder.join("card_pictures.json"));
        let entry = entries.get(&key_of(source, name)).and_then(Value::as_object).cloned().unwrap_or_default();
        let at = where_of(self.style_grid.as_deref());
        let stylegrid = self.grid.find(at.as_ref(), name, path, &mut HashMap::new());
        self.shown(&entry, source, name, stylegrid).1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_and_stems_as_the_engine_makes_them() {
        // hashlib.sha1("a.csv\nX".encode()).hexdigest()[:20]; hashlib.md5(b"X").hexdigest()
        assert_eq!(key_of("a.csv", "X"), "fa4c35a71fb674cc285b");
        assert_eq!(md5_hex("X"), "02129bb861061d1a052c592e2dc6b383");
        assert_eq!(stems("X", &[]).len(), 1);
        assert_eq!(relative(Path::new("C:/a/b/c.csv"), Path::new("c:/A")), Some("b/c.csv".into()));
        assert_eq!(relative(Path::new("C:/a/c.csv"), Path::new("C:/a/b")), Some("../c.csv".into()));
        assert_eq!(relative(Path::new("C:/a"), Path::new("C:/a")), Some(".".into()));
        assert_eq!(relative(Path::new("C:/a/c.csv"), Path::new("D:/a")), None);
    }
}
