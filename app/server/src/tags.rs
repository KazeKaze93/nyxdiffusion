//! The booru tags offered while the words are typed, as nyxdiffusion/tag_list.py reads them (the
//! tags group, stage 1): the tagger's own list (selected_tags.csv beside its model.onnx) and the
//! lists put into the data folder's "tags" folder in the format of a1111-sd-webui-tagcomplete
//! (name, category, count, "aliases", no header). Merged, each name once, the most used first,
//! and read again only when one of the files changes. GET /tags/list answers as
//! Works.answer_tag_list did; tests/test_tag_list_rust.py holds the two to one answer.
//!
//! The tagger is looked for where nyxdiffusion/tagger.py looks: a "Taggers" folder beside each
//! of the host's model folders (the host's facts give them, "modelFolders"), by where each
//! really is, then the data folder's "taggers"; the first folder inside, in name order, that
//! holds both files. The engine keeps its own copy of the list for its wildcards' categories.
//!
//! A count is read as Python's `int(float(text))`, 0 where that fails; a count past what 64
//! bits hold is held at the end (Python's is exact), so only the order among such absurd counts
//! could differ.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde::Serialize;
use serde_json::Value;

use crate::{models, py};

/// The tagger's category of general, sensitive, questionable, explicit: not offered.
pub const RATINGS: i64 = 9;
/// Tags sent to the page at most, the most used first.
pub const MOST: usize = 150_000;
/// `csv.field_size_limit()`: a longer field makes Python's reader fail, and the file is left out.
const FIELD_MOST: usize = 131_072;
/// The folder beside the model folders that taggers are kept in (tagger.FOLDER).
pub const TAGGERS: &str = "Taggers";

/// Characters `str.isdigit()` takes that are not decimal digits (Unicode 15.0, as Python 3.12
/// has them): superscripts, circled digits and the like.
const OTHER_DIGITS: [(u32, u32); 20] = [
    (0xB2, 0xB3), (0xB9, 0xB9), (0x1369, 0x1371), (0x19DA, 0x19DA), (0x2070, 0x2070), (0x2074, 0x2079), (0x2080, 0x2089),
    (0x2460, 0x2468), (0x2474, 0x247C), (0x2488, 0x2490), (0x24EA, 0x24EA), (0x24F5, 0x24FD), (0x24FF, 0x24FF),
    (0x2776, 0x277E), (0x2780, 0x2788), (0x278A, 0x2792), (0x10A40, 0x10A43), (0x10E60, 0x10E68), (0x11052, 0x1105A),
    (0x1F100, 0x1F10A),
];

/// A file that is left out: not there, not UTF-8 where it must be, or past what Python's csv
/// module reads.
#[derive(Debug)]
pub struct Unreadable;

/// [name, category, count, aliases].
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Tag(pub String, pub i64, pub i64, pub String);

/// `int(float(str(text).strip() or 0))`, 0 where Python cannot (no field is "None").
fn number(text: Option<&str>) -> i64 {
    match py::float(py::strip(text.unwrap_or("None"))) {
        Some(found) if found.is_finite() => found.trunc() as i64,
        _ => 0,
    }
}

/// `text.isdigit()`.
fn is_digit(text: &str) -> bool {
    !text.is_empty()
        && text.chars().all(|c| py::ascii_digit(c).is_some() || OTHER_DIGITS.iter().any(|(from, to)| (*from..=*to).contains(&(c as u32))))
}

/// The rows of a file's text as Python's csv module reads a file opened with universal newlines
/// (a field longer than its limit fails the file). Blank lines give no row.
fn rows(text: &str) -> Result<Vec<Vec<String>>, Unreadable> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    // The csv crate drops a byte-order mark that starts the text; Python's reader keeps it in
    // the first field.
    let mark = text.starts_with('\u{feff}');
    let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(text.as_bytes());
    let mut found = Vec::new();
    for record in reader.records() {
        let record = record.map_err(|_| Unreadable)?;
        let mut row: Vec<String> = record.iter().map(str::to_string).collect();
        if mark && found.is_empty() {
            if let Some(first) = row.first_mut() {
                first.insert(0, '\u{feff}');
            }
        }
        if row.iter().any(|field| field.chars().count() > FIELD_MOST) {
            return Err(Unreadable);
        }
        found.push(row);
    }
    Ok(found)
}

/// (name, category, count, aliases) of a tagger's selected_tags.csv (tag_list.read_tagger): its
/// header names the columns; a list without a count column counts each tag 0.
pub fn read_tagger(path: &Path) -> Result<Vec<Tag>, Unreadable> {
    let text = String::from_utf8(std::fs::read(path).map_err(|_| Unreadable)?).map_err(|_| Unreadable)?;
    if text.starts_with('\n') || text.starts_with('\r') {
        // csv.DictReader takes the blank first line as a header of no columns.
        return Ok(Vec::new());
    }
    let mut found_rows = rows(&text)?.into_iter();
    let Some(header) = found_rows.next() else { return Ok(Vec::new()) };
    let column = |name: &str| header.iter().rposition(|field| field == name);
    let (name_at, category_at, count_at) = (column("name"), column("category"), column("count"));
    let mut found = Vec::new();
    for row in found_rows {
        let field = |at: Option<usize>| at.and_then(|at| row.get(at)).map(String::as_str);
        let name = py::strip(field(name_at).unwrap_or(""));
        let category = number(field(category_at));
        if !name.is_empty() && category != RATINGS {
            found.push(Tag(name.to_string(), category, number(field(count_at)), String::new()));
        }
    }
    Ok(found)
}

/// (name, category, count, aliases) of a tagcomplete-format list (tag_list.read_list); a header
/// row, when there is one, is skipped as a row whose count is not a number.
pub fn read_list(path: &Path) -> Result<Vec<Tag>, Unreadable> {
    let raw = std::fs::read(path).map_err(|_| Unreadable)?;
    let text = String::from_utf8_lossy(&raw);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let mut found = Vec::new();
    for row in rows(text)? {
        if row.is_empty() || py::strip(&row[0]).is_empty() {
            continue;
        }
        if row.len() > 2 && !is_digit(py::strip(&row[2]).trim_start_matches('-')) {
            continue;
        }
        let at = |index: usize| row.get(index).map(String::as_str);
        let aliases = at(3).map(py::strip).unwrap_or("");
        found.push(Tag(py::strip(&row[0]).to_string(), if row.len() > 1 { number(at(1)) } else { 0 },
                       if row.len() > 2 { number(at(2)) } else { 0 }, aliases.to_string()));
    }
    Ok(found)
}

/// One list, each name once (case aside) with its highest count and all its aliases, the most
/// used first, at most MOST (tag_list.merged).
pub fn merged(lists: Vec<Vec<Tag>>) -> Vec<Tag> {
    merged_with(lists, None)
}

/// The same with the tags of the `first`th list before all others.
fn merged_with(lists: Vec<Vec<Tag>>, first: Option<usize>) -> Vec<Tag> {
    let ahead: HashSet<String> = first.and_then(|at| lists.get(at)).into_iter().flatten().map(|tag| tag.0.to_lowercase()).collect();
    let mut by_name: HashMap<String, Tag> = HashMap::new();
    for tag in lists.into_iter().flatten() {
        let key = tag.0.to_lowercase();
        let Some(have) = by_name.get_mut(&key) else {
            by_name.insert(key, tag);
            continue;
        };
        if tag.2 > have.2 {
            (have.1, have.2) = (tag.1, tag.2);
        }
        if !tag.3.is_empty() {
            let known: HashSet<&str> = have.3.split(',').filter(|alias| !alias.is_empty()).collect();
            let mut aliases: Vec<&str> = have.3.split(',').filter(|alias| !alias.is_empty()).collect();
            aliases.extend(tag.3.split(',').filter(|alias| !alias.is_empty() && !known.contains(alias)));
            have.3 = aliases.join(",");
        }
    }
    let mut found: Vec<(String, Tag)> = by_name.into_iter().collect();
    found.sort_by(|(one, a), (other, b)| ahead.contains(other).cmp(&ahead.contains(one)).then_with(|| b.2.cmp(&a.2)).then_with(|| one.cmp(other)));
    found.into_iter().take(MOST).map(|(_, tag)| tag).collect()
}

// ------------------------------------------------------------------ where the files are

/// `os.path.realpath` of a path that may not be there: the part that is there by where it
/// really is, the rest as written.
fn realpath_loose(path: &Path) -> PathBuf {
    let full = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let mut rest = Vec::new();
    let mut at = full.as_path();
    loop {
        if let Some(mut real) = models::realpath(at) {
            real.extend(rest.iter().rev());
            return real;
        }
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_os_string());
                at = parent;
            }
            _ => return full,
        }
    }
}

/// The names in a folder in Python's `sorted(os.listdir(folder), key=str.lower)` order.
fn names_in(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(folder)
        .map(|entries| entries.filter_map(Result::ok).map(|entry| entry.file_name().to_string_lossy().into_owned()).collect())
        .unwrap_or_default();
    names.sort_by_cached_key(|name| name.to_lowercase());
    names
}

/// The tagger's list (selected_tags.csv) as tagger.find(tagger.folders_of(...)) finds its folder:
/// "Taggers" beside each model folder of the facts, then the data folder's "taggers".
pub fn tagger_list(facts: &Value, data: &Path) -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(Value::Object(kinds)) = facts.get("modelFolders") {
        for folders in kinds.values() {
            for folder in folders.as_array().into_iter().flatten() {
                let real = realpath_loose(Path::new(&py::py_str(folder)));
                // A place given twice is looked at twice: the first look decides.
                roots.push(real.parent().unwrap_or(&real).join(TAGGERS));
            }
        }
    }
    roots.push(data.join("taggers"));
    for root in roots.iter().filter(|root| root.is_dir()) {
        for name in names_in(root) {
            let folder = root.join(name);
            if folder.join("model.onnx").is_file() && folder.join("selected_tags.csv").is_file() {
                return Some(folder.join("selected_tags.csv"));
            }
        }
    }
    None
}

/// The lists of the tags folder, in name order.
fn csv_files(folder: &Path) -> Vec<PathBuf> {
    names_in(folder).into_iter().filter(|name| name.to_lowercase().ends_with(".csv")).map(|name| folder.join(name)).filter(|path| path.is_file()).collect()
}

/// Which lists are switched off, in the tags folder beside them; absent, all are on.
const OFF_FILE: &str = "off.json";
const TAGGER_KEY: &str = "tagger:";

fn source_key(name: &str, tagger: bool) -> String {
    if tagger { TAGGER_KEY.into() } else { format!("file:{}", name.to_lowercase()) }
}

fn switched_off(data: &Path) -> HashSet<String> {
    off_to_change(data).unwrap_or_default()
}

/// The same for who writes it again: an error while the file cannot be read.
fn off_to_change(data: &Path) -> std::io::Result<HashSet<String>> {
    let kept = crate::py::read_kept(&data.join("tags").join(OFF_FILE))?;
    Ok(kept.and_then(|kept| serde_json::from_value(kept).ok()).unwrap_or_default())
}

fn keep_off(data: &Path, off: &HashSet<String>) -> std::io::Result<()> {
    let folder = data.join("tags");
    std::fs::create_dir_all(&folder)?;
    let mut names: Vec<&String> = off.iter().collect();
    names.sort();
    crate::py::write_whole(&folder.join(OFF_FILE), &serde_json::to_string(&names)?)
}

// ------------------------------------------------------------------ the list, kept

/// The list whose tags go before the others', in the tags folder beside them; absent, none does.
const FIRST_FILE: &str = "first.json";

fn first_of(data: &Path) -> Option<String> {
    std::fs::read(data.join("tags").join(FIRST_FILE)).ok().and_then(|raw| serde_json::from_slice(&raw).ok())
}

/// The files the tags come from, and which of them goes first.
type Stamp = (Vec<(PathBuf, Option<SystemTime>, u64)>, Option<usize>);

/// The tags offered, kept until one of the files they come from changes (tag_list.TagList).
#[derive(Default)]
pub struct TagList {
    kept: Mutex<Option<(Stamp, Arc<Vec<Tag>>)>>,
}

#[derive(Serialize)]
struct Answer<'a> {
    tags: &'a [Tag],
    sources: Vec<String>,
    folder: String,
}

impl TagList {
    /// (tags, the file names they come from) from the tagger's list and the .csv files of
    /// `folder`.
    pub fn get(&self, tagger: Option<&Path>, folder: &Path) -> (Arc<Vec<Tag>>, Vec<String>) {
        self.get_but(tagger, folder, &HashSet::new(), None)
    }

    /// The same without the lists that are switched off, the tags of `first` before the others.
    fn get_but(&self, tagger: Option<&Path>, folder: &Path, off: &HashSet<String>, first: Option<&str>) -> (Arc<Vec<Tag>>, Vec<String>) {
        let mut paths: Vec<PathBuf> = tagger.filter(|path| path.is_file()).map(Path::to_path_buf).into_iter().collect();
        paths.extend(csv_files(folder).into_iter()
            .filter(|path| path.file_name().is_none_or(|name| !off.contains(&source_key(&name.to_string_lossy(), false)))));
        let is_tagger = |at: usize, path: &Path| at == 0 && tagger.is_some_and(|tagger| tagger == path);
        let ahead = first.and_then(|first| paths.iter().enumerate()
            .position(|(at, path)| path.file_name().is_some_and(|name| source_key(&name.to_string_lossy(), is_tagger(at, path)) == first)));
        let stamp: Stamp = (paths.iter().map(|path| {
            let about = std::fs::metadata(path).ok();
            (path.clone(), about.as_ref().and_then(|about| about.modified().ok()), about.map(|about| about.len()).unwrap_or(0))
        }).collect(), ahead);
        let sources = paths.iter().map(|path| path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()).collect();
        let mut kept = self.kept.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((was, tags)) = kept.as_ref() {
            if *was == stamp {
                return (tags.clone(), sources);
            }
        }
        let lists = paths.iter().enumerate()
            // One that cannot be read is an empty one: the others keep their places.
            .map(|(at, path)| if is_tagger(at, path) { read_tagger(path) } else { read_list(path) }.unwrap_or_default())
            .collect();
        let tags = Arc::new(merged_with(lists, ahead));
        *kept = Some((stamp, tags.clone()));
        (tags, sources)
    }

    /// GET /tags/sources: every list there is, in the order it is read, each with how many tags it
    /// holds, when it was written and whether it is on. `null` tags: the file could not be read.
    pub fn answer_sources(&self, facts: &Value, data: &Path) -> (u16, Value) {
        let off = switched_off(data);
        let first = first_of(data);
        let row = |path: &Path, tagger: bool| {
            let about = std::fs::metadata(path).ok();
            let read = if tagger { read_tagger(path) } else { read_list(path) };
            let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
            serde_json::json!({
                "name": name, "path": path.to_string_lossy(), "tagger": tagger,
                "tags": read.ok().map(|tags| tags.len()),
                "changed": about.and_then(|about| about.modified().ok()).and_then(|when| when.duration_since(SystemTime::UNIX_EPOCH).ok()).map(|age| age.as_secs()),
                "on": !off.contains(&source_key(&name, tagger)),
                "first": first.as_deref() == Some(source_key(&name, tagger).as_str()),
            })
        };
        let folder = data.join("tags");
        let mut sources: Vec<Value> = tagger_list(facts, data).iter().map(|path| row(path, true)).collect();
        sources.extend(csv_files(&folder).iter().map(|path| row(path, false)));
        (200, serde_json::json!({"sources": sources, "folder": folder.to_string_lossy()}))
    }

    /// POST /tags/sources/switch {"name", "tagger", "on"}: a list offered or not; its file stays.
    pub fn answer_switch(&self, data: &Path, body: &serde_json::Map<String, Value>) -> (u16, Value) {
        let (Some(name), Some(on)) = (body.get("name").and_then(Value::as_str), body.get("on").and_then(Value::as_bool)) else {
            return (400, serde_json::json!({"error": "Which list, and on or off?"}));
        };
        let tagger = body.get("tagger").and_then(Value::as_bool).unwrap_or(false);
        // The tagger's list and one of the folder may both be selected_tags.csv: told apart.
        if !tagger && !csv_files(&data.join("tags")).iter().any(|path| path.file_name().is_some_and(|one| one.to_string_lossy() == name)) {
            return (404, serde_json::json!({"error": "No such tag list."}));
        }
        let key = source_key(name, tagger);
        let kept = off_to_change(data).and_then(|mut off| {
            if on { off.remove(&key); } else { off.insert(key); }
            keep_off(data, &off)
        });
        match kept {
            Ok(()) => (200, serde_json::json!({"ok": true})),
            Err(_) => (500, serde_json::json!({"error": "The choice could not be saved."})),
        }
    }

    /// POST /tags/sources/first {"name", "tagger"}: that list's tags are offered before the others';
    /// {"name": null}: by how often each is used, whatever its list.
    pub fn answer_first(&self, data: &Path, body: &serde_json::Map<String, Value>) -> (u16, Value) {
        let folder = data.join("tags");
        let place = folder.join(FIRST_FILE);
        let kept = match body.get("name") {
            Some(Value::Null) => match std::fs::remove_file(&place) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
                _ => Ok(()),
            },
            Some(Value::String(name)) => {
                let tagger = body.get("tagger").and_then(Value::as_bool).unwrap_or(false);
                if !tagger && !csv_files(&folder).iter().any(|path| path.file_name().is_some_and(|one| one.to_string_lossy() == name.as_str())) {
                    return (404, serde_json::json!({"error": "No such tag list."}));
                }
                std::fs::create_dir_all(&folder).and_then(|_| std::fs::write(&place, serde_json::to_vec(&source_key(name, tagger)).unwrap_or_default()))
            }
            _ => return (400, serde_json::json!({"error": "Which list goes first?"})),
        };
        match kept {
            Ok(()) => (200, serde_json::json!({"ok": true})),
            Err(_) => (500, serde_json::json!({"error": "The choice could not be saved."})),
        }
    }

    /// POST /tags/sources/add?name=…, the file as the body: a list of one's own put into the
    /// tags folder, under a name of its own when that one is taken.
    pub fn answer_add(&self, data: &Path, name: &str, bytes: &[u8]) -> (u16, Value) {
        let refuse = |why: &str| (400, serde_json::json!({"error": why}));
        let base = name.replace('\\', "/");
        let base = base.rsplit('/').next().unwrap_or("").trim();
        let stem: String = base.strip_suffix(".csv").or_else(|| base.strip_suffix(".CSV")).unwrap_or("").chars()
            .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).take(80).collect();
        let stem = stem.trim().trim_end_matches('.').to_string();
        if stem.is_empty() {
            return refuse("A tag list is a .csv file.");
        }
        let folder = data.join("tags");
        if std::fs::create_dir_all(&folder).is_err() {
            return (500, serde_json::json!({"error": "The tag list could not be saved."}));
        }
        // Read from beside its place first, so that a file that is no list never stands in the folder.
        let coming = folder.join(".coming");
        let saved = std::fs::write(&coming, bytes);
        let count = saved.is_ok().then(|| read_list(&coming).map(|tags| tags.len()).unwrap_or(0));
        let done = match count {
            None => Err((500, serde_json::json!({"error": "The tag list could not be saved."}))),
            Some(0) => Err(refuse("No tags in this file. Each line is: name, category, count, \"aliases\".")),
            Some(count) => {
                let mut place = folder.join(format!("{stem}.csv"));
                let mut again = 2;
                while place.exists() {
                    place = folder.join(format!("{stem} {again}.csv"));
                    again += 1;
                }
                std::fs::rename(&coming, &place)
                    .map(|_| serde_json::json!({"name": place.file_name().map(|one| one.to_string_lossy().into_owned()), "tags": count}))
                    .map_err(|_| (500, serde_json::json!({"error": "The tag list could not be saved."})))
            }
        };
        let _ = std::fs::remove_file(&coming);
        match done {
            Ok(answer) => (200, answer),
            Err(refused) => refused,
        }
    }

    /// GET /tags/list's answer as JSON: {"tags", "sources", "folder"} (Works.answer_tag_list).
    pub fn answer(&self, facts: &Value, data: &Path) -> Vec<u8> {
        let folder = data.join("tags");
        let off = switched_off(data);
        let tagger = tagger_list(facts, data).filter(|_| !off.contains(TAGGER_KEY));
        let (tags, sources) = self.get_but(tagger.as_deref(), &folder, &off, first_of(data).as_deref());
        serde_json::to_vec(&Answer { tags: &tags, sources, folder: folder.to_string_lossy().into_owned() }).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, text: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn tag(name: &str, category: i64, count: i64, aliases: &str) -> Tag {
        Tag(name.into(), category, count, aliases.into())
    }

    fn folder(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("nyxd-tags-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn a_list_is_added_switched_off_and_on_again() {
        let data = folder("sources");
        let lists = TagList::default();
        let facts = serde_json::json!({});
        let names = |answer: &Value| answer["sources"].as_array().unwrap().iter().map(|one| (one["name"].as_str().unwrap().to_string(), one["on"] == true, one["tags"].as_u64())).collect::<Vec<_>>();
        assert_eq!(names(&lists.answer_sources(&facts, &data).1), []);
        // Two of one name both stand; a path in the name is only a name.
        assert_eq!(lists.answer_add(&data, "C:\\my\\../mine.csv", b"cat_ears,0,50,\"nekomimi\"\nsmile,0,9,\n").1, serde_json::json!({"name": "mine.csv", "tags": 2}));
        assert_eq!(lists.answer_add(&data, "mine.csv", b"dog_ears,0,40,\n").1["name"], "mine 2.csv");
        assert_eq!(names(&lists.answer_sources(&facts, &data).1), [("mine 2.csv".into(), true, Some(1)), ("mine.csv".into(), true, Some(2))]);
        // No list, or not a .csv: refused, and nothing is left in the folder.
        for (name, bytes) in [("words.csv", &b""[..]), ("words.txt", &b"a,0,1,\n"[..]), (".csv", &b"a,0,1,\n"[..]), ("", &b"a,0,1,\n"[..])] {
            assert_eq!(lists.answer_add(&data, name, bytes).0, 400, "{name}");
        }
        assert_eq!(names_in(&data.join("tags")), ["mine 2.csv", "mine.csv"]);

        let offered = |lists: &TagList| -> Vec<String> {
            let answer: Value = serde_json::from_slice(&lists.answer(&facts, &data)).unwrap();
            answer["tags"].as_array().unwrap().iter().map(|tag| tag[0].as_str().unwrap().to_string()).collect()
        };
        assert_eq!(offered(&lists), ["cat_ears", "dog_ears", "smile"]);
        let switch = |name: &str, on: bool| lists.answer_switch(&data, serde_json::json!({"name": name, "on": on}).as_object().unwrap()).0;
        assert_eq!(switch("mine.csv", false), 200);
        assert_eq!(offered(&lists), ["dog_ears"]);
        // Kept in the folder: another server reads the same.
        assert_eq!(offered(&TagList::default()), ["dog_ears"]);
        assert_eq!(names(&lists.answer_sources(&facts, &data).1), [("mine 2.csv".into(), true, Some(1)), ("mine.csv".into(), false, Some(2))]);
        assert_eq!(switch("mine.csv", true), 200);
        assert_eq!(offered(&lists), ["cat_ears", "dog_ears", "smile"]);
        assert_eq!(switch("gone.csv", false), 404);
        assert_eq!(lists.answer_switch(&data, &serde_json::Map::new()).0, 400);
        // The tagger's list, told apart from one of the folder with its name.
        write(&data.join("taggers/wd/model.onnx"), b"x");
        write(&data.join("taggers/wd/selected_tags.csv"), b"tag_id,name,category,count\n1,hat,0,70\n");
        assert_eq!(offered(&lists)[0], "hat");
        assert_eq!(lists.answer_switch(&data, serde_json::json!({"name": "selected_tags.csv", "tagger": true, "on": false}).as_object().unwrap()).0, 200);
        assert_eq!(offered(&lists), ["cat_ears", "dog_ears", "smile"]);
        assert_eq!(names(&lists.answer_sources(&facts, &data).1)[0], ("selected_tags.csv".into(), false, Some(1)));
        // What the choice file holds is no list: everything is on.
        write(&data.join("tags").join(OFF_FILE), b"{broken");
        assert_eq!(offered(&lists)[0], "hat");
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn the_tags_of_the_chosen_list_go_first() {
        let data = folder("first");
        let lists = TagList::default();
        let facts = serde_json::json!({});
        write(&data.join("tags/big.csv"), b"smile,0,900,\nhat,0,800,\"cap\"\n");
        write(&data.join("tags/mine.csv"), b"zebra,0,1,\nHat,0,2,\"bonnet\"\n");
        let offered = |lists: &TagList| -> Vec<(String, i64, String)> {
            let answer: Value = serde_json::from_slice(&lists.answer(&facts, &data)).unwrap();
            answer["tags"].as_array().unwrap().iter().map(|tag| (tag[0].as_str().unwrap().into(), tag[2].as_i64().unwrap(), tag[3].as_str().unwrap().into())).collect()
        };
        let names = |lists: &TagList| offered(lists).into_iter().map(|tag| tag.0).collect::<Vec<_>>();
        let choose = |body: Value| lists.answer_first(&data, body.as_object().unwrap()).0;
        assert_eq!(names(&lists), ["smile", "hat", "zebra"]);
        assert_eq!(choose(serde_json::json!({"name": "mine.csv"})), 200);
        // Those of the list among themselves by use; one that others have too keeps its count and aliases.
        assert_eq!(offered(&lists), [("hat".into(), 800, "cap,bonnet".into()), ("zebra".into(), 1, String::new()), ("smile".into(), 900, String::new())]);
        assert_eq!(names(&TagList::default()), ["hat", "zebra", "smile"], "kept in the folder");
        let first = lists.answer_sources(&facts, &data).1["sources"].as_array().unwrap().iter().map(|one| one["first"] == true).collect::<Vec<_>>();
        assert_eq!(first, [false, true]);
        // Switched off, it puts nothing first, and does so again once it is on.
        let switch = |on: bool| lists.answer_switch(&data, serde_json::json!({"name": "mine.csv", "on": on}).as_object().unwrap()).0;
        assert_eq!(switch(false), 200);
        assert_eq!(names(&lists), ["smile", "hat"]);
        assert_eq!(switch(true), 200);
        assert_eq!(names(&lists), ["hat", "zebra", "smile"]);
        // Another list that cannot be read does not move it to another's place.
        write(&data.join("tags/a.csv"), format!("a,0,1,\"{}\"\n", "x".repeat(FIELD_MOST + 1)).as_bytes());
        assert_eq!(names(&lists), ["hat", "zebra", "smile"]);
        assert_eq!(choose(serde_json::json!({"name": "gone.csv"})), 404);
        assert_eq!(choose(serde_json::json!({})), 400);
        assert_eq!(names(&lists), ["hat", "zebra", "smile"]);
        assert_eq!((choose(serde_json::json!({"name": null})), choose(serde_json::json!({"name": null}))), (200, 200));
        assert_eq!(names(&lists), ["smile", "hat", "zebra"]);
        write(&data.join("tags").join(FIRST_FILE), b"{broken");
        assert_eq!(names(&lists), ["smile", "hat", "zebra"]);
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn a_count_is_read_as_python_reads_it() {
        for (text, want) in [(Some("12"), 12), (Some(" 7.9 "), 7), (Some("-3.5"), -3), (Some("1e3"), 1000), (Some("1_000"), 1000),
                             (Some(""), 0), (Some("  "), 0), (None, 0), (Some("many"), 0), (Some("nan"), 0), (Some("inf"), 0),
                             (Some("-Infinity"), 0), (Some("1e400"), 0), (Some("٣"), 3), (Some("²"), 0), (Some("--5"), 0)] {
            assert_eq!(number(text), want, "{text:?}");
        }
        for (text, want) in [("12", true), ("", false), ("٣", true), ("²", true), ("①", true), ("½", false), ("1.5", false), ("1 2", false)] {
            assert_eq!(is_digit(text), want, "{text}");
        }
    }

    #[test]
    fn a_tagger_list_by_its_header_without_ratings() {
        let root = folder("tagger");
        let path = root.join("selected_tags.csv");
        let read = |text: &str| {
            write(&path, text.as_bytes());
            read_tagger(&path).unwrap()
        };
        assert_eq!(read("tag_id,name,category,count\r\n1,general,9,100\r\n2,1girl,0,500\r\n\r\n3, red_hair ,0,x\r\n4,,0,9\r\n5,miku\r\n"),
                   vec![tag("1girl", 0, 500, ""), tag("red_hair", 0, 0, ""), tag("miku", 0, 0, "")]);
        // No count column, columns in another order, a name given twice (the last one counts).
        assert_eq!(read("category,name,x,name\n0,a,1,b\n9,c,1,d\n"), vec![tag("b", 0, 0, "")]);
        // A blank first line is a header of nothing; a byte-order mark spoils the first name.
        assert_eq!(read("\nname,category\na,0\n"), vec![]);
        assert_eq!(read("\u{feff}name,category\na,0\n"), vec![]);
        assert_eq!(read(""), vec![]);
        write(&path, b"name,category\n\xff,0\n");
        assert!(read_tagger(&path).is_err(), "not UTF-8: the file is left out");
        write(&path, format!("name,category\n{},0\n", "a".repeat(FIELD_MOST + 1)).as_bytes());
        assert!(read_tagger(&path).is_err(), "a field past the limit");
        write(&path, format!("name,category\n{},0\n", "a".repeat(FIELD_MOST)).as_bytes());
        assert_eq!(read_tagger(&path).unwrap().len(), 1, "a field at the limit");
        assert!(read_tagger(&root.join("missing.csv")).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_tagcomplete_list_skips_its_header_and_bad_counts() {
        let root = folder("list");
        let path = root.join("danbooru.csv");
        let read = |text: &[u8]| {
            write(&path, text);
            read_list(&path).unwrap()
        };
        assert_eq!(read(b"\xef\xbb\xbfname,category,count,aliases\r\nred_hair,0,9000,\"redhead,red_hairs\"\r\n smile ,1, 70 , x \r\n\
                         bad row,0,many\r\nempty count,0,\r\n,0,5\r\n  ,0,5\r\nneg,0,-4\r\ndash,0,--4\r\nsup,0,\xc2\xb2\r\nalone\r\npair,3\r\n"),
                   vec![tag("red_hair", 0, 9000, "redhead,red_hairs"), tag("smile", 1, 70, "x"), tag("neg", 0, -4, ""),
                        tag("dash", 0, 0, ""), tag("sup", 0, 0, ""), tag("alone", 0, 0, ""), tag("pair", 3, 0, "")]);
        // Bytes that are not UTF-8 are replaced, not refused; a lone \r ends a line.
        assert_eq!(read(b"caf\xe9,0,1\rnext,0,2"), vec![tag("caf\u{fffd}", 0, 1, ""), tag("next", 0, 2, "")]);
        // A quoted field keeps its line break, as universal newlines give it.
        assert_eq!(read(b"\"two\r\nlines\",0,3,\"a\r\nb\"\n\"lone\rcr\",0,2"), vec![tag("two\nlines", 0, 3, "a\nb"), tag("lone\ncr", 0, 2, "")]);
        write(&path, format!("{},0,1\n", "a".repeat(FIELD_MOST + 1)).as_bytes());
        assert!(read_list(&path).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn merged_each_name_once_with_its_highest_count_and_every_alias() {
        let made = merged(vec![
            vec![tag("Red_Hair", 0, 40, ""), tag("smile", 0, 10, "grin,,smiling"), tag("b", 1, 5, ""), tag("a", 1, 5, "")],
            vec![tag("red_hair", 3, 90, "redhead"), tag("SMILE", 2, 10, "smiling,beam,beam"), tag("x", 0, -1, "")],
            vec![tag("red_hair", 4, 50, "redhead,ginger"), tag("smile", 0, 9, "")],
        ]);
        assert_eq!(made, vec![tag("Red_Hair", 3, 90, "redhead,ginger"), tag("smile", 0, 10, "grin,smiling,beam,beam"),
                              tag("a", 1, 5, ""), tag("b", 1, 5, ""), tag("x", 0, -1, "")]);
        let many: Vec<Tag> = (0..MOST + 3).map(|at| tag(&format!("t{at}"), 0, at as i64, "")).collect();
        let cut = merged(vec![many]);
        assert_eq!((cut.len(), cut[0].2, cut[MOST - 1].2), (MOST, (MOST + 2) as i64, 3));
    }

    #[test]
    fn the_tagger_is_found_beside_the_model_folders_then_in_the_data_folder() {
        let root = folder("find");
        let facts = serde_json::json!({"modelFolders": {"checkpoints": [root.join("models").join("checkpoints").to_string_lossy()],
                                                        "loras": [root.join("models").join("missing").join("deeper").to_string_lossy()],
                                                        "embeddings": []}});
        let data = root.join("data");
        assert_eq!(tagger_list(&facts, &data), None);
        write(&data.join("taggers").join("own").join("model.onnx"), b"x");
        write(&data.join("taggers").join("own").join("selected_tags.csv"), b"name\n");
        assert_eq!(tagger_list(&facts, &data), Some(data.join("taggers").join("own").join("selected_tags.csv")));
        // Beside a folder that is not there: by the part that is.
        let missing_beside = root.join("models").join("missing").join(TAGGERS);
        write(&missing_beside.join("Zeta").join("model.onnx"), b"x");
        write(&missing_beside.join("Zeta").join("selected_tags.csv"), b"name\n");
        assert_eq!(tagger_list(&facts, &data), Some(missing_beside.join("Zeta").join("selected_tags.csv")));
        // Beside the checkpoints come first; in a folder, by name without case; one file alone is not a tagger.
        let beside = root.join("models").join(TAGGERS);
        write(&beside.join("alpha").join("model.onnx"), b"x");
        write(&beside.join("Beta").join("model.onnx"), b"x");
        write(&beside.join("Beta").join("selected_tags.csv"), b"name\n");
        write(&beside.join("gamma").join("model.onnx"), b"x");
        write(&beside.join("gamma").join("selected_tags.csv"), b"name\n");
        assert_eq!(tagger_list(&facts, &data), Some(beside.join("Beta").join("selected_tags.csv")));
        assert_eq!(tagger_list(&serde_json::json!({"modelFolders": "x"}), &data), Some(data.join("taggers").join("own").join("selected_tags.csv")));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn the_list_is_kept_until_a_file_changes() {
        let root = folder("kept");
        let tagger = root.join("t").join("selected_tags.csv");
        write(&tagger, b"name,category,count\nsolo,0,5\n");
        let tags = root.join("tags");
        let list = TagList::default();
        assert_eq!(list.get(Some(&tagger), &tags).1, vec!["selected_tags.csv"]);
        write(&tags.join("b.CSV"), b"smile,0,9\n");
        write(&tags.join("A.csv"), b"blush,0,7\n");
        // Python's order is by lowered name: "_" comes before letters there, after them in NTFS's.
        write(&tags.join("_under.csv"), b"");
        write(&tags.join("notes.txt"), b"x,0,99\n");
        std::fs::create_dir_all(tags.join("dir.csv")).unwrap();
        let (made, sources) = list.get(Some(&tagger), &tags);
        assert_eq!(sources, vec!["selected_tags.csv", "_under.csv", "A.csv", "b.CSV"]);
        assert_eq!(made.iter().map(|tag| tag.0.as_str()).collect::<Vec<_>>(), vec!["smile", "blush", "solo"]);
        // The same files: the same list, not read again.
        assert!(Arc::ptr_eq(&made, &list.get(Some(&tagger), &tags).0));
        write(&tags.join("A.csv"), b"blush,0,70\n");
        let (again, _) = list.get(Some(&tagger), &tags);
        assert_eq!(again[0], tag("blush", 0, 70, ""));
        // The tagger's list read as a tagcomplete list when it lies in the tags folder too.
        write(&tags.join("selected_tags.csv"), b"name,category,count\ncat,0,1\n");
        let (both, sources) = list.get(Some(&tagger), &tags);
        assert_eq!(sources, vec!["selected_tags.csv", "_under.csv", "A.csv", "b.CSV", "selected_tags.csv"]);
        assert_eq!(both.iter().map(|tag| tag.0.as_str()).collect::<Vec<_>>(), vec!["blush", "smile", "solo", "cat"]);
        // No tagger, no folder.
        let (none, sources) = list.get(None, &root.join("nothing"));
        assert!(none.is_empty() && sources.is_empty());
        let (gone, sources) = list.get(Some(&root.join("gone.csv")), &root.join("nothing"));
        assert!(gone.is_empty() && sources.is_empty());
        let _ = std::fs::remove_dir_all(root);
    }
}
