//! The pictures of the cards, read only, as nyxdiffusion/card_pictures.py keeps them: a card
//! shows the first it has of "chosen" (a library picture picked for it), "made" (one made for
//! it) and Style Grid's thumbnail, unless that is hidden. The first two are files of the data
//! folder's card_pictures/ named by the card's key, with card_pictures.json saying what each
//! is; Style Grid's thumbnails are found in its folder and never written. Changing them stays
//! Hiding Style Grid's picture or showing it again, removing a picture of NyxDiffusion's own,
//! going back to Style Grid's and undoing the last of these are done here too, under the lock
//! file the engine holds (card_pictures.json.lock), with the step Undo takes back in .removed/
//! as the engine keeps it: the engine still keeps a chosen picture (an undoable step too) and a
//! made one. tests/test_cards_read_rust.py and tests/test_cards_write_rust.py hold the two to
//! one answer.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use md5::{Digest as _, Md5};
use serde_json::{json, Map, Value};
use sha1::Sha1;

use crate::library::truthy;
use crate::lockfile::Held;
use crate::pictures::{self, Pixels};
use crate::py;

/// card_pictures.BASE and NEGATIVE: the words card pictures are made in before a run keeps its own.
const BASE: &str = "1girl, solo, upper body, looking at viewer, simple background";
const NEGATIVE: &str = "lowres, bad anatomy, text";
const MODEL_FIELDS: [&str; 5] = ["checkpoint", "sampler", "scheduler", "steps", "cfg"];

const KINDS: [&str; 2] = ["chosen", "made"];
/// The size of a card's own picture (3 : 4, as Style Grid's thumbnails) and its WebP quality.
const SIZE: (u32, u32) = (384, 512);
const QUALITY: f32 = 85.0;

/// `fit`: a picture cut to its middle at 3 : 4 and made SIZE.
fn fit(picture: &Pixels) -> Pixels {
    let (width, height) = (picture.width, picture.height);
    let want = f64::from(SIZE.0) / f64::from(SIZE.1);
    let shape = f64::from(width) / f64::from(height);
    let cut = if shape > want {
        let cut = py::round_whole(f64::from(height) * want) as u32;
        let left = (width - cut) / 2;
        pictures::crop(picture, left, 0, cut, height)
    } else if shape < want {
        let cut = py::round_whole(f64::from(width) / want) as u32;
        let top = (height - cut) / 2;
        pictures::crop(picture, 0, top, width, cut)
    } else {
        picture.clone()
    };
    pictures::resize(&cut, SIZE.0, SIZE.1, pictures::Filter::Lanczos, [0.0, 0.0, f64::from(cut.width), f64::from(cut.height)])
}
const STYLE_GRID_EXTS: [&str; 5] = [".webp", ".png", ".jpg", ".jpeg", ".gif"];

/// `key_of`: sha1 of "<source>\n<name>", its first 20 hex digits.
pub fn key_of(source: &str, name: &str) -> String {
    let digest = Sha1::digest(format!("{source}\n{name}").as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>()[..20].to_string()
}

fn md5_hex(text: &str) -> String {
    Md5::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The name as it is compared: Windows does not tell `Styles` from `styles`, other systems do.
fn folded(name: &str) -> String {
    if cfg!(windows) { name.to_lowercase() } else { name.to_string() }
}

/// `os.path.normcase(os.path.normpath(os.path.abspath(path)))`: one spelling of a path, to
/// compare two.
fn same_spelling(path: &Path) -> String {
    let whole = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let text = crate::edits::normpath(&whole.to_string_lossy()).replace('/', "\\");
    let text = if text.len() > 3 { text.trim_end_matches('\\').to_string() } else { text };
    folded(&text)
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
    if folded(&path_drive) != folded(&start_drive) {
        return None;
    }
    let common = start_names.iter().zip(&path_names).take_while(|(one, other)| folded(one) == folded(other)).count();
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
        // Packs copied from a WebUI's Style Grid lie beside the ComfyUI ones, their thumbnails
        // named as there: webui/ for the WebUI's own folder, styles/ for the extension's.
        roots: vec![
            ("data".into(), data.clone()),
            ("webui".into(), data.clone()),
            ("styles".into(), data.clone()),
            ("imports".into(), imports.clone()),
            ("samples".into(), samples.clone()),
        ],
        bases: vec![data, imports, samples],
    })
}

/// `StyleGrid.suffixes`: what Style Grid puts after "<name>::" for a pack, in the order it
/// looks: one source id for every prefix whose folder is the pack's, then the relative path.
/// Empty for no path.
fn suffixes(path: &str, at: &Where) -> Vec<String> {
    if path.is_empty() {
        return Vec::new();
    }
    let path = Path::new(path);
    let whole = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let parent = whole.parent().map(Path::to_path_buf).unwrap_or_default();
    let base = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let mut found = Vec::new();
    for (prefix, _) in at.roots.iter().filter(|(_, folder)| same_spelling(folder) == same_spelling(&parent)) {
        found.push(format!("{prefix}/{base}"));
    }
    let made = at.bases.iter().filter_map(|folder| relative(&whole, folder)).find(|made| !made.starts_with(".."));
    let outside = made.is_none();
    found.push(made.unwrap_or_else(|| base.clone()));
    if outside {
        // A pack kept in NyxDiffusion's own folder may have come from a Style Grid: its
        // thumbnails go by the folder it lay in there.
        found.extend(["data", "webui", "styles", "imports"].map(|prefix| format!("{prefix}/{base}")));
    }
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
type Listed = (Option<SystemTime>, Instant, Arc<Listing>);

/// Style Grid's thumbnails: each folder's listing kept, looked at again when it has changed,
/// and that asked at most once a second.
#[derive(Default)]
pub struct StyleGrid {
    listed: Mutex<HashMap<PathBuf, Listed>>,
}

impl StyleGrid {
    fn listing(&self, folder: &Path) -> Arc<Listing> {
        let mut listed = self.listed.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((_, checked, found)) = listed.get(folder) {
            if checked.elapsed() < Duration::from_secs(1) {
                return found.clone();
            }
        }
        let Ok(meta) = std::fs::metadata(folder) else { return Arc::default() };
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
        let found = Arc::new(found);
        listed.insert(folder.to_path_buf(), (stamp, Instant::now(), found.clone()));
        found
    }

    /// `StyleGrid.find`: the file of a card's thumbnail, or None. path: the pack's full path.
    fn find(&self, at: Option<&Where>, name: &str, path: &str, known: &mut HashMap<String, Vec<String>>) -> Option<PathBuf> {
        let at = at?;
        let listings: Vec<(&PathBuf, Arc<Listing>)> = at.folders.iter().map(|folder| (folder, self.listing(folder))).collect();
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
    lock: Mutex<()>,
    /// The entries of the index as last read, by when it was written and its size.
    read: Mutex<Option<ReadIndex>>,
    /// The files of the folder, by when it last changed.
    files: Mutex<Option<(SystemTime, Arc<HashSet<String>>)>>,
    /// Which of the packs' cards have a picture of their own, and what that was worked out of.
    having: Mutex<Option<Having>>,
}

type FileStamp = (Option<SystemTime>, u64);
type ReadIndex = (FileStamp, Arc<Map<String, Value>>);

/// The names a card's pictures may go under: its key, and Style Grid's names for its thumbnail.
struct Names {
    key: String,
    stems: Vec<String>,
}

struct Having {
    serial: u64,
    names: Arc<Vec<Names>>,
    entries: Arc<Map<String, Value>>,
    files: Arc<HashSet<String>>,
    grid: Vec<Arc<Listing>>,
    own: Arc<Vec<Own>>,
}

/// Whether a card has a picture of its own to show.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Own {
    Has,
    None,
    /// It has Style Grid's, which is hidden: it is to show none.
    Hidden,
}

/// `CardPictures._load`: the index as the engine reads it, each part of its kind, in the
/// order the engine writes it.
fn whole(index: &Path) -> std::io::Result<Map<String, Value>> {
    let mut data = Map::new();
    data.insert("v".into(), json!(1));
    data.insert("base".into(), json!(BASE));
    data.insert("negative".into(), json!(NEGATIVE));
    data.insert("kept".into(), json!(false));
    data.insert("model".into(), Value::Null);
    data.insert("seconds".into(), json!({}));
    data.insert("cards".into(), json!({}));
    let Some(Value::Object(saved)) = py::read_kept(index)? else { return Ok(data) };
    for field in ["base", "negative"] {
        if let Some(text @ Value::String(_)) = saved.get(field) {
            data.insert(field.into(), text.clone());
        }
    }
    data.insert("kept".into(), json!(saved.get("kept") == Some(&json!(true))));
    if let Some(Value::Object(model)) = saved.get("model") {
        if model.get("checkpoint").is_some_and(Value::is_string) {
            let kept: Map<String, Value> = MODEL_FIELDS.iter().map(|field| (field.to_string(), model.get(*field).cloned().unwrap_or(Value::Null))).collect();
            data.insert("model".into(), Value::Object(kept));
        }
    }
    if let Some(Value::Object(seconds)) = saved.get("seconds") {
        let kept: Map<String, Value> = seconds
            .iter()
            .filter_map(|(size, value)| {
                let number = match value {
                    Value::Number(number) => number.as_f64()?,
                    Value::Bool(flag) => f64::from(u8::from(*flag)),
                    _ => return None,
                };
                Some((size.clone(), json!(number)))
            })
            .collect();
        data.insert("seconds".into(), Value::Object(kept));
    }
    if let Some(Value::Object(cards)) = saved.get("cards") {
        let kept: Map<String, Value> = cards.iter().filter(|(_, entry)| entry.is_object()).map(|(key, entry)| (key.clone(), entry.clone())).collect();
        data.insert("cards".into(), Value::Object(kept));
    }
    Ok(data)
}

/// `_now()` for a step written by hand without its record: the time now (UTC; the engine
/// writes its local time, and never needs this for a step it wrote itself).
fn now_text() -> String {
    let seconds = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |since| since.as_secs());
    let (days, rest) = (seconds / 86400, seconds % 86400);
    // Days since 1970-01-01 to a date (Howard Hinnant's civil_from_days).
    let z = days as i64 + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}", rest / 3600, rest % 3600 / 60, rest % 60)
}

/// A card's entry in the index, made when it has none (`_entry`).
fn entry_of<'a>(data: &'a mut Map<String, Value>, source: &str, name: &str) -> &'a mut Map<String, Value> {
    let cards = data.get_mut("cards").and_then(Value::as_object_mut).expect("the index has its cards");
    cards
        .entry(key_of(source, name))
        .or_insert_with(|| json!({"source": source, "name": name, "chosen": null, "made": null}))
        .as_object_mut()
        .expect("an entry is an object")
}

/// `CardPictures._load`'s cards: the entries that are objects.
fn entries(index: &Path) -> std::io::Result<Map<String, Value>> {
    Ok(match py::read_kept(index)?.as_ref().and_then(|saved| saved.get("cards")) {
        Some(Value::Object(cards)) => cards.iter().filter(|(_, entry)| entry.is_object()).map(|(key, entry)| (key.clone(), entry.clone())).collect(),
        _ => Map::new(),
    })
}

/// What a change does with the step Undo takes back.
enum Step {
    Stays,
    /// It was taken back.
    Taken,
    /// Made ready in this folder.
    New(PathBuf),
}

/// A name beside a file's own.
fn beside(file: &Path, end: &str) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(end);
    PathBuf::from(name)
}

/// A copy with the time of the file it is made from, by which the page tells one picture of a card from
/// another. Windows keeps it in a copy, other systems do not.
fn copied(from: &Path, to: &Path) -> std::io::Result<()> {
    let when = std::fs::metadata(from)?.modified()?;
    std::fs::copy(from, to)?;
    std::fs::File::options().write(true).open(to)?.set_modified(when)
}

/// Each file becomes a copy of what it is given, or goes, and then `last` is done; where one of these fails
/// all are as they were.
fn swapped(files: &[(PathBuf, Option<PathBuf>)], last: impl FnOnce() -> std::io::Result<()>) -> std::io::Result<()> {
    let mut done = 0;
    let all = || {
        for (file, from) in files {
            if let Some(from) = from {
                copied(from, &beside(file, ".tmp"))?;
            }
        }
        for (file, from) in files {
            if file.is_file() {
                std::fs::rename(file, beside(file, ".was"))?;
            }
            done += 1; // from here on it is to be put back
            if from.is_some() {
                std::fs::rename(beside(file, ".tmp"), file)?;
            }
        }
        last()
    };
    let end = all();
    for (at, (file, from)) in files.iter().enumerate() {
        let _ = std::fs::remove_file(beside(file, ".tmp"));
        let was = beside(file, ".was");
        if end.is_ok() {
            let _ = std::fs::remove_file(was);
        } else if at < done {
            if from.is_some() {
                let _ = std::fs::remove_file(file);
            }
            let _ = std::fs::rename(was, file);
        }
    }
    end
}

impl CardPictures {
    pub fn new(data: &Path, style_grid: Option<PathBuf>) -> CardPictures {
        CardPictures { folder: data.join("card_pictures"), style_grid, grid: StyleGrid::default(), lock: Mutex::new(()), read: Mutex::default(), files: Mutex::default(), having: Mutex::default() }
    }

    fn index(&self) -> PathBuf {
        self.folder.join("card_pictures.json")
    }

    fn removed(&self) -> PathBuf {
        self.folder.join(".removed")
    }

    fn removed_file(&self, key: &str, kind: &str) -> PathBuf {
        self.removed().join(format!("{key}.{kind}.webp"))
    }

    /// The lock of this program's threads and the engine's lock file, held while the index is
    /// read and changed. Refused while another program has it: its change would be lost.
    fn hold(&self) -> std::io::Result<(std::sync::MutexGuard<'_, ()>, Held)> {
        std::fs::create_dir_all(&self.folder)?;
        let inside = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut lock = self.index().into_os_string();
        lock.push(".lock");
        let held = Held::take(PathBuf::from(lock));
        if held.sure() { Ok((inside, held)) } else { Err(std::io::ErrorKind::WouldBlock.into()) }
    }

    /// One change, whole or not at all: each file becomes what it is given (None: it goes), `step` the one
    /// Undo takes back, and the index is written last.
    fn change(&self, held: &Held, data: &Map<String, Value>, files: &[(PathBuf, Option<PathBuf>)], step: Step) -> std::io::Result<()> {
        let done = swapped(files, || {
            let (removed, before) = (self.removed(), self.folder.join(".removed.before"));
            let moved = !matches!(step, Step::Stays) && removed.exists();
            if moved {
                let _ = std::fs::remove_dir_all(&before);
                std::fs::rename(&removed, &before)?;
            }
            let done = match step {
                Step::New(fresh) => std::fs::rename(fresh, &removed),
                _ => Ok(()),
            };
            let done = done.and_then(|()| held.write(&self.index(), &py::dumps_line(&Value::Object(data.clone()))));
            if moved {
                if done.is_ok() {
                    let _ = std::fs::remove_dir_all(&before);
                } else {
                    let _ = std::fs::remove_dir_all(&removed);
                    let _ = std::fs::rename(&before, &removed);
                }
            }
            done
        });
        let _ = std::fs::remove_dir_all(self.folder.join(".removed.new")); // not taken up
        done
    }

    /// `_note_step`, `_keep_removed`: the step made ready beside the last one, with a copy of each file it
    /// puts back.
    fn new_step(&self, step: &[Value], files: &[(String, &str)]) -> std::io::Result<Step> {
        let fresh = self.folder.join(".removed.new");
        let _ = std::fs::remove_dir_all(&fresh);
        std::fs::create_dir_all(&fresh)?;
        for (key, kind) in files {
            copied(&self.file(key, kind), &fresh.join(format!("{key}.{kind}.webp")))?;
        }
        py::write_whole(&fresh.join("step.json"), &py::dumps_line(&Value::Array(step.to_vec())))?;
        Ok(Step::New(fresh))
    }

    /// These (key, kind) pictures taken off in the index, as the one step Undo puts back.
    fn taken_off(&self, data: &mut Map<String, Value>, items: &[(String, &str)]) -> std::io::Result<Step> {
        let mut step = Vec::new();
        for (key, kind) in items {
            let cards = data.get_mut("cards").and_then(Value::as_object_mut).expect("the index has its cards");
            let entry = cards.get_mut(key).and_then(Value::as_object_mut).expect("a card with a picture has an entry");
            step.push(json!({"key": key, "kind": kind, "source": entry.get("source").cloned().unwrap_or(Value::Null),
                "name": entry.get("name").cloned().unwrap_or(Value::Null), "record": entry.get(*kind).cloned().unwrap_or(Value::Null)}));
            entry.insert(kind.to_string(), Value::Null);
        }
        self.new_step(&step, items)
    }

    /// The kinds of NyxDiffusion's own pictures a card has on disk, in KINDS's order.
    fn own_kinds(&self, data: &Map<String, Value>, key: &str) -> Vec<&'static str> {
        let entry = data["cards"].get(key).and_then(Value::as_object);
        KINDS.into_iter().filter(|kind| entry.is_some_and(|entry| truthy(entry.get(*kind))) && self.file(key, kind).is_file()).collect()
    }

    /// `put`: a picture kept as a card's chosen or made one ("chosen" or "made"), cut to 3 : 4
    /// and made SIZE, replacing the one it had. undoable: the step Undo takes back.
    pub fn put(&self, source: &str, name: &str, kind: &'static str, picture: &Pixels, record: Map<String, Value>, undoable: bool) -> std::io::Result<()> {
        let fitted = fit(picture);
        let (_inside, held) = self.hold()?;
        let mut data = whole(&self.index())?;
        let key = key_of(source, name);
        let had = truthy(entry_of(&mut data, source, name).get(kind)) && self.file(&key, kind).is_file();
        let step = match (undoable, had) {
            (false, _) => Step::Stays,
            (true, true) => self.taken_off(&mut data, &[(key.clone(), kind)])?,
            (true, false) => self.new_step(&[json!({"key": key, "kind": kind, "source": source, "name": name, "new": true})], &[])?,
        };
        let file = self.file(&key, kind);
        let fresh = beside(&file, ".new");
        std::fs::write(&fresh, crate::pictures::webp(&fitted, QUALITY))?;
        let mut record = record;
        record.insert("at".into(), json!(py::local_time_text(py::seconds_now())));
        entry_of(&mut data, source, name).insert(kind.to_string(), Value::Object(record));
        let done = self.change(&held, &data, &[(file, Some(fresh.clone()))], step);
        let _ = std::fs::remove_file(fresh);
        done
    }

    /// `remove`: the picture on show taken off when it is chosen or made. Its kind, or None.
    pub fn remove(&self, source: &str, name: &str) -> std::io::Result<Option<&'static str>> {
        let (_inside, held) = self.hold()?;
        let mut data = whole(&self.index())?;
        let key = key_of(source, name);
        let Some(kind) = self.own_kinds(&data, &key).first().copied() else { return Ok(None) };
        let file = self.file(&key, kind);
        let step = self.taken_off(&mut data, &[(key, kind)])?;
        self.change(&held, &data, &[(file, None)], step)?;
        Ok(Some(kind))
    }

    /// `use_stylegrid`: chosen and made both taken off, as one step. The kinds taken off.
    pub fn use_stylegrid(&self, source: &str, name: &str) -> std::io::Result<Vec<&'static str>> {
        let (_inside, held) = self.hold()?;
        let mut data = whole(&self.index())?;
        let key = key_of(source, name);
        let kinds = self.own_kinds(&data, &key);
        if !kinds.is_empty() {
            let items: Vec<(String, &str)> = kinds.iter().map(|kind| (key.clone(), *kind)).collect();
            let step = self.taken_off(&mut data, &items)?;
            let files: Vec<(PathBuf, Option<PathBuf>)> = kinds.iter().map(|kind| (self.file(&key, kind), None)).collect();
            self.change(&held, &data, &files, step)?;
        }
        Ok(kinds)
    }

    /// `hide`: Style Grid's picture of a card hidden, or shown again, as the step Undo takes
    /// back. Whether anything changed.
    pub fn hide(&self, source: &str, name: &str, hidden: bool) -> std::io::Result<bool> {
        let (_inside, held) = self.hold()?;
        let mut data = whole(&self.index())?;
        let key = key_of(source, name);
        let was = data["cards"].get(&key).is_some_and(|entry| truthy(entry.get("hidden")));
        if was == hidden {
            return Ok(false);
        }
        let step = self.new_step(&[json!({"key": key, "source": source, "name": name, "hidden": was})], &[])?;
        let entry = entry_of(&mut data, source, name);
        if hidden {
            entry.insert("hidden".into(), json!(true));
        } else {
            entry.shift_remove("hidden");
        }
        self.change(&held, &data, &[], step)?;
        Ok(true)
    }

    /// `undo`: the last step put back. (source, name, the kinds put back), or None.
    pub fn undo(&self) -> std::io::Result<Option<(Value, Value, Vec<String>)>> {
        let (_inside, held) = self.hold()?;
        let raw = std::fs::read(self.removed().join("step.json")).ok();
        let Some(step) = raw.and_then(|raw| serde_json::from_str::<Value>(std::str::from_utf8(&raw).ok()?).ok()) else { return Ok(None) };
        let mut data = whole(&self.index())?;
        let mut put: Vec<String> = Vec::new();
        let mut card: Option<(Value, Value)> = None;
        let mut files: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
        for item in step.as_array().into_iter().flatten() {
            let Some(item) = item.as_object() else { continue };
            let text = |key: &str| item.get(key).and_then(Value::as_str).map(str::to_string);
            let (source, name) = (item.get("source").cloned().unwrap_or(Value::Null), item.get("name").cloned().unwrap_or(Value::Null));
            let (source_text, name_text) = (py::py_str(&source), py::py_str(&name));
            let kind = item.get("kind").filter(|kind| !kind.is_null());
            if item.contains_key("hidden") && kind.is_none() {
                // Hiding or showing Style Grid's picture: the mark put back as it was.
                let entry = entry_of(&mut data, &source_text, &name_text);
                if truthy(item.get("hidden")) {
                    entry.insert("hidden".into(), json!(true));
                } else {
                    entry.shift_remove("hidden");
                }
                put.push(if truthy(item.get("hidden")) { "hidden" } else { "shown" }.into());
                card = Some((source, name));
                continue;
            }
            let Some(kind) = text("kind").filter(|kind| KINDS.contains(&kind.as_str())) else { continue };
            let key = py::py_str(item.get("key").unwrap_or(&Value::Null));
            if truthy(item.get("new")) {
                // A picture put where there was none: Undo takes it off.
                files.push((self.file(&key, &kind), None));
                entry_of(&mut data, &source_text, &name_text).insert(kind.clone(), Value::Null);
                put.push(kind);
                card = Some((source, name));
                continue;
            }
            if !self.removed_file(&key, &kind).is_file() {
                continue;
            }
            files.push((self.file(&key, &kind), Some(self.removed_file(&key, &kind))));
            let record = item.get("record").filter(|record| truthy(Some(*record))).cloned().unwrap_or_else(|| json!({"at": now_text()}));
            entry_of(&mut data, &source_text, &name_text).insert(kind.clone(), record);
            put.push(kind);
            card = Some((source, name));
        }
        let Some((source, name)) = card.filter(|_| !put.is_empty()) else {
            let _ = std::fs::remove_dir_all(self.removed());
            return Ok(None);
        };
        self.change(&held, &data, &files, Step::Taken)?;
        Ok(Some((source, name, put)))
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

    /// The entries of the index, read again only when it was written.
    fn entries(&self) -> Arc<Map<String, Value>> {
        let Ok(meta) = std::fs::metadata(self.index()) else { return Arc::default() };
        let stamp = (meta.modified().ok(), meta.len());
        let mut read = self.read.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((known, found)) = read.as_ref() {
            if *known == stamp {
                return found.clone();
            }
        }
        // Not to be read now: the cards as they were known, and it is asked for again the next time.
        let Ok(found) = entries(&self.index()) else { return read.as_ref().map(|(_, found)| found.clone()).unwrap_or_default() };
        let found = Arc::new(found);
        *read = Some((stamp, found.clone()));
        found
    }

    /// The names of the files in the folder, listed again only when it has changed.
    fn files(&self) -> Arc<HashSet<String>> {
        let Some(stamp) = std::fs::metadata(&self.folder).ok().and_then(|meta| meta.modified().ok()) else { return Arc::default() };
        let mut files = self.files.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((known, found)) = files.as_ref() {
            if *known == stamp {
                return found.clone();
            }
        }
        let found: HashSet<String> = std::fs::read_dir(&self.folder).into_iter().flatten().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        let found = Arc::new(found);
        *files = Some((stamp, found.clone()));
        found
    }

    /// Which cards have a picture of their own, one for each row of the packs: without a look at
    /// the disk for each, so that a list of many thousands is ready at once.
    pub fn own(&self, read: &crate::cards::Read) -> Arc<Vec<Own>> {
        let (entries, files) = (self.entries(), self.files());
        let at = where_of(self.style_grid.as_deref());
        let grid: Vec<Arc<Listing>> = at.iter().flat_map(|at| &at.folders).map(|folder| self.grid.listing(folder)).collect();
        let mut having = self.having.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let kept = having.as_ref().filter(|kept| kept.serial == read.serial);
        if let Some(kept) = kept {
            let still = Arc::ptr_eq(&kept.entries, &entries) && Arc::ptr_eq(&kept.files, &files);
            if still && kept.grid.len() == grid.len() && kept.grid.iter().zip(&grid).all(|(one, other)| Arc::ptr_eq(one, other)) {
                return kept.own.clone();
            }
        }
        let names = kept.map(|kept| kept.names.clone()).unwrap_or_else(|| {
            let of_packs: Vec<Vec<String>> = read.packs.iter().map(|pack| at.as_ref().map(|at| suffixes(&pack.path.to_string_lossy(), at)).unwrap_or_default()).collect();
            Arc::new(read.rows.iter().map(|row| Names { key: key_of(&read.packs[row.pack].source, &row.name), stems: stems(&row.name, &of_packs[row.pack]) }).collect())
        });
        let own: Vec<Own> = names
            .iter()
            .map(|one| {
                let entry = entries.get(&one.key).and_then(Value::as_object);
                if KINDS.iter().any(|kind| entry.is_some_and(|entry| truthy(entry.get(*kind))) && files.contains(&format!("{}.{kind}.webp", one.key))) {
                    Own::Has
                } else if entry.is_some_and(|entry| truthy(entry.get("hidden"))) {
                    Own::Hidden
                } else if one.stems.iter().any(|stem| grid.iter().any(|listing| listing.contains_key(stem))) {
                    Own::Has
                } else {
                    Own::None
                }
            })
            .collect();
        let own = Arc::new(own);
        *having = Some(Having { serial: read.serial, names, entries, files, grid, own: own.clone() });
        own
    }

    /// `CardPictures.settings`: {base, negative, kept, model, seconds} as the index has them.
    pub fn settings(&self) -> Map<String, Value> {
        let _held = self.index().is_file().then(|| self.hold());
        let data = whole(&self.index()).unwrap_or_default();
        ["base", "negative", "kept", "model", "seconds"].iter().map(|key| (key.to_string(), data.get(*key).cloned().unwrap_or(Value::Null))).collect()
    }

    /// `about_all`: what the page needs of the pictures of many cards, (source, name) each.
    /// path_of(source): the pack's full path.
    pub fn about_all(&self, cards: &[(String, String)], path_of: &mut dyn FnMut(&str) -> String) -> Vec<Map<String, Value>> {
        let entries = self.entries();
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
        let entries = self.entries();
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
        // Drives and names without case are of Windows alone.
        #[cfg(windows)]
        assert_eq!(relative(Path::new("C:/a/b/c.csv"), Path::new("c:/A")), Some("b/c.csv".into()));
        assert_eq!(relative(Path::new("C:/a/c.csv"), Path::new("C:/a/b")), Some("../c.csv".into()));
        assert_eq!(relative(Path::new("C:/a"), Path::new("C:/a")), Some(".".into()));
        #[cfg(windows)]
        assert_eq!(relative(Path::new("C:/a/c.csv"), Path::new("D:/a")), None);
        // [LINUX-001] Elsewhere two folders may differ by case alone.
        #[cfg(not(windows))]
        assert_eq!(relative(Path::new("/a/Styles/c.csv"), Path::new("/a/styles")), Some("../Styles/c.csv".into()));
    }

    /// A card with a chosen and a made picture of a colour each, and a folder nobody else has.
    fn pictured(name: &str) -> (PathBuf, CardPictures) {
        let data = crate::tests::scratch(name);
        let pictures = CardPictures::new(&data, None);
        for (kind, colour) in [("chosen", 200), ("made", 90)] {
            pictures.put("a.csv", "X", kind, &Pixels { width: 30, height: 40, channels: 3, data: vec![colour; 30 * 40 * 3] }, Map::new(), false).unwrap();
        }
        (data, pictures)
    }

    /// Every file of the folder with what is in it, the lock aside.
    fn on_disk(pictures: &CardPictures) -> std::collections::BTreeMap<String, Vec<u8>> {
        let mut found = std::collections::BTreeMap::new();
        let mut folders = vec![pictures.folder.clone()];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
                if entry.path().is_dir() { folders.push(entry.path()) } else {
                    found.insert(entry.path().strip_prefix(&pictures.folder).unwrap().to_string_lossy().replace('\\', "/"), std::fs::read(entry.path()).unwrap());
                }
            }
        }
        found
    }

    /// [SAFE-055] Undo answered that the picture was back while its file could not be put there, and deleted the one
    /// copy there was. Refused, it leaves all as it was, and does it when asked again.
    #[test]
    fn an_undo_that_cannot_be_done_keeps_the_copy() {
        let (data, pictures) = pictured("cards-undo");
        let whole = on_disk(&pictures);
        pictures.use_stylegrid("a.csv", "X").unwrap();
        let before = on_disk(&pictures);
        // The second of the two cannot come back: something stands in its place.
        let made = pictures.file(&key_of("a.csv", "X"), "made");
        std::fs::create_dir(&made).unwrap();
        std::fs::write(made.join("in the way"), "").unwrap();
        assert!(pictures.undo().is_err());
        std::fs::remove_dir_all(&made).unwrap();
        assert_eq!(on_disk(&pictures), before);
        // Nor when the list cannot be written.
        let temp = pictures.folder.join("card_pictures.json.tmp");
        std::fs::create_dir(&temp).unwrap();
        assert!(pictures.undo().is_err());
        assert_eq!(on_disk(&pictures), before);
        std::fs::remove_dir(&temp).unwrap();
        assert_eq!(pictures.undo().unwrap().unwrap().2, ["chosen", "made"]);
        assert_eq!(on_disk(&pictures), whole);
        assert!(pictures.undo().unwrap().is_none());
        let _ = std::fs::remove_dir_all(data);
    }

    /// [SAFE-062] Undo gives a picture back with its own time: on Linux a copy has the time it was made at.
    #[test]
    fn a_picture_that_comes_back_keeps_its_time() {
        let (data, pictures) = pictured("cards-time");
        let chosen = pictures.file(&key_of("a.csv", "X"), "chosen");
        let long_ago = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        std::fs::File::options().write(true).open(&chosen).unwrap().set_modified(long_ago).unwrap();
        pictures.use_stylegrid("a.csv", "X").unwrap();
        assert!(!chosen.exists());
        pictures.undo().unwrap().unwrap();
        assert_eq!(std::fs::metadata(&chosen).unwrap().modified().unwrap(), long_ago);
        let _ = std::fs::remove_dir_all(data);
    }

    /// [SAFE-056] A change that could not be kept was answered as done, or had replaced the picture by then. The step
    /// before it can still be taken back.
    #[test]
    fn a_change_that_cannot_be_kept_changes_nothing() {
        let (data, pictures) = pictured("cards-unkept");
        let new = Pixels { width: 30, height: 40, channels: 3, data: vec![10; 30 * 40 * 3] };
        pictures.hide("a.csv", "X", true).unwrap();
        let before = on_disk(&pictures);
        let temp = pictures.folder.join("card_pictures.json.tmp");
        std::fs::create_dir(&temp).unwrap();
        assert!(pictures.remove("a.csv", "X").is_err());
        assert!(pictures.use_stylegrid("a.csv", "X").is_err());
        assert!(pictures.hide("a.csv", "X", false).is_err());
        assert!(pictures.put("a.csv", "X", "chosen", &new, Map::new(), true).is_err());
        assert!(pictures.put("a.csv", "Y", "chosen", &new, Map::new(), true).is_err());
        assert_eq!(on_disk(&pictures), before);
        std::fs::remove_dir(&temp).unwrap();
        assert_eq!(pictures.undo().unwrap().unwrap().2, ["shown"]);
        // A picture put in place of another: Undo brings the other back.
        let other = std::fs::read(pictures.file(&key_of("a.csv", "X"), "chosen")).unwrap();
        pictures.put("a.csv", "X", "chosen", &new, Map::new(), true).unwrap();
        assert_ne!(std::fs::read(pictures.file(&key_of("a.csv", "X"), "chosen")).unwrap(), other);
        pictures.undo().unwrap().unwrap();
        assert_eq!(std::fs::read(pictures.file(&key_of("a.csv", "X"), "chosen")).unwrap(), other);
        let _ = std::fs::remove_dir_all(data);
    }

    /// [SAFE-057] After ten seconds it went on without the lock another program had, and that one's change was lost.
    #[cfg(windows)]
    #[test]
    fn nothing_is_changed_while_another_program_holds_the_list() {
        let (data, pictures) = pictured("cards-lock");
        let before = on_disk(&pictures);
        let other = Held::take(pictures.folder.join("card_pictures.json.lock"));
        assert!(pictures.hide("a.csv", "X", true).is_err());
        drop(other);
        assert_eq!(on_disk(&pictures), before);
        assert!(pictures.hide("a.csv", "X", true).unwrap());
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn a_webui_pack_in_the_copy_finds_its_thumbnail_by_the_webuis_key() {
        let data = std::env::temp_dir().join(format!("nyxd-grid-webui-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(data.join("thumbnails")).unwrap();
        let pack = data.join("styles_a.csv");
        std::fs::write(&pack, "name,prompt\n").unwrap();
        let at = where_of(Some(&data)).unwrap();
        let path = pack.to_string_lossy().into_owned();
        assert_eq!(&suffixes(&path, &at)[..3], ["data/styles_a.csv", "webui/styles_a.csv", "styles/styles_a.csv"]);
        // The WebUI root's packs (webui/) and the extension's own (styles/), each as Style Grid names them there.
        for (card, key) in [("Root", "webui"), ("Own", "styles")] {
            std::fs::write(data.join("thumbnails").join(format!("{}.webp", md5_hex(&format!("{card}::{key}/styles_a.csv")))), "").unwrap();
        }
        let grid = StyleGrid::default();
        let mut known = HashMap::new();
        for card in ["Root", "Own"] {
            assert!(grid.find(Some(&at), card, &path, &mut known).is_some(), "{card}");
        }
        assert!(grid.find(Some(&at), "Missing", &path, &mut known).is_none());
        let _ = std::fs::remove_dir_all(&data);
    }
}
