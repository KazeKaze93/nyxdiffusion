//! Pictures brought in earlier read anew: what their file says of the prompt, the sampler, the
//! schedule and the rest, by the reader of today (importing::said).
//!
//! It goes in two parts. The look only reads: the words in the library's own copy, and where that
//! holds none (a JPEG, a WebP, a graph once passed over) the original, when the watched folder knows
//! where it is and its picture is still the same. It ends with how many would change and how many
//! could not be read, and why. Only then, asked for once more, are the values written, a part of the
//! pictures at a time in one transaction each: stopped or broken off, a picture has either its old
//! values or its new ones. The old ones stay in the record (`reread`) and can be put back.
//!
//! Only the values a file speaks of are touched. Marks, the batch, the names and all else of a record
//! stay.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde_json::{json, Map, Value};

use crate::importing::{self, Given, Named, Said, STATED};
use crate::library::{self, picture_file, Library, Patch, Trouble};
use crate::picture_read::Written;
use crate::{pictures, png_read, py};

/// Pictures read from the library, and written, in one go.
const PART: usize = 200;

/// Why a picture could not be read anew.
const NO_WORDS: &str = "bare"; // the copy says nothing, and where the original lies is not known
const NO_FILE: &str = "gone"; // the original is not where it was
const OTHER_FILE: &str = "other"; // there is another picture under its name now
const SILENT: &str = "silent"; // the original says nothing either
const LOST: &str = "lost"; // the library's own copy cannot be read

/// What one picture gets, and the words its copy lacks.
struct Found {
    id: String,
    patch: Patch,
    words: Option<String>,
}

#[derive(Default)]
struct Kept {
    run: String,
    /// "" (nothing asked yet), looking, ready, writing, done, stopped or failed.
    state: &'static str,
    done: usize,
    total: usize,
    same: usize,
    /// How many pictures get each value.
    values: BTreeMap<String, usize>,
    unread: BTreeMap<&'static str, usize>,
    /// A few names of those that could not be read, for the user to find their files by.
    names: Vec<String>,
    found: Vec<Found>,
    changed: usize,
    error: String,
    stop: bool,
}

#[derive(Default)]
pub struct Rereading(Mutex<Kept>);

const NAMES: usize = 5;

fn same(one: &Value, other: &Value) -> bool {
    match (one, other) {
        // 7 and 7.0; whole numbers to the last digit, a seed is longer than a float holds.
        (Value::Number(a), Value::Number(b)) => a == b || ((a.is_f64() || b.is_f64()) && a.as_f64() == b.as_f64()),
        _ => one == other,
    }
}

/// What the file says otherwise than the record: the values it speaks of, and those the record has
/// although the file is silent of them (they were a request's own).
fn patch_of(said: &Said, params: &Map<String, Value>) -> Patch {
    let mut patch = Patch::new();
    for key in &said.keys {
        let Some(new) = said.params.get(key) else { continue };
        let old = params.get(key).unwrap_or(&Value::Null);
        // An empty value is no better than what is there: the folder may have given the words.
        let empty = matches!(new, Value::String(text) if text.is_empty()) && key != "negative";
        if !empty && !same(old, new) && !(old.is_null() && !library::truthy(Some(new))) {
            patch.insert(key.clone(), Some(new.clone()));
        }
    }
    for key in STATED {
        if params.contains_key(key) && !said.params.contains_key(key) {
            patch.insert(key.into(), None);
        }
    }
    // A sampler this program does not have (an add-on's, switched off) stays as written in one piece,
    // "Own Karras": the record that has it apart already is the better one.
    let text = |value: Option<&Value>| value.and_then(Value::as_str).unwrap_or("").to_lowercase();
    let (new, old) = (text(said.params.get("sampler")), text(params.get("sampler")));
    if said.params.get("sampler").is_some_and(|name| said.unknown.contains(name)) && !old.is_empty() && new.starts_with(&old) {
        patch.remove("sampler");
        patch.remove("scheduler");
    }
    patch
}

/// Whether the size in the words is only that of the picture itself: the library writes it so for a
/// ComfyUI graph (library::describe), whose own size, before any enlarging, the record has already.
fn size_of_the_file(text: &str, size: (u32, u32)) -> bool {
    const OURS: [&str; 10] = ["Steps", "Sampler", "Schedule type", "CFG scale", "Distilled CFG Scale", "Seed", "Size", "Model", "Clip skip", "VAE"];
    let last = py::strip(text).lines().last().unwrap_or("");
    let parts: Vec<(&str, &str)> = last.split(", ").filter_map(|part| part.split_once(": ")).collect();
    // A1111 and Forge always add a hash or a version to these.
    parts.iter().all(|(name, _)| OURS.contains(name)) && parts.contains(&("Size", format!("{}x{}", size.0, size.1).as_str()))
}

/// The words of a PNG of the library.
fn words_in(path: &Path) -> Option<png_read::Texts> {
    head_of(path).map(|(texts, _)| texts)
}

/// The words of a PNG and its size, read without its picture: they stand before it.
pub fn head_of(path: &Path) -> Option<(png_read::Texts, (u32, u32))> {
    use std::io::Read;
    let mut file = std::io::BufReader::new(std::fs::File::open(path).ok()?);
    let mut data = vec![0u8; 8];
    file.read_exact(&mut data).ok()?;
    loop {
        let mut head = [0u8; 8];
        file.read_exact(&mut head).ok()?;
        data.extend_from_slice(&head);
        if &head[4..] == b"IDAT" {
            let side = |at: usize| data.get(at..at + 4).map(|side| u32::from_be_bytes([side[0], side[1], side[2], side[3]]));
            return Some((png_read::texts_of(&data)?.0, (side(16)?, side(20)?)));
        }
        let length = u64::from(u32::from_be_bytes([head[0], head[1], head[2], head[3]])) + 4;
        if length > importing::MAX_IMPORT as u64 || file.by_ref().take(length).read_to_end(&mut data).ok()? as u64 != length {
            return None;
        }
    }
}

/// The library's copy with words in it, its picture as it is: beside it and renamed.
fn write_words(path: &Path, words: &str) -> std::io::Result<()> {
    let data = std::fs::read(path)?;
    let Some(made) = png_read::with_text(&data, "parameters", words) else { return Err(std::io::ErrorKind::InvalidData.into()) };
    let fresh = path.with_extension(format!("{}.tmp", library::token()));
    let done = std::fs::write(&fresh, made).and_then(|()| std::fs::rename(&fresh, path));
    if done.is_err() {
        let _ = std::fs::remove_file(&fresh);
    }
    done
}

/// How a file is read here: `clean` and `named` as for a picture taken in.
pub struct Reader<'a> {
    pub folder: &'a Path,
    pub clean: &'a dyn Fn(&Value) -> Value,
    pub named: Named<'a>,
    /// Where the originals of the pictures from the watched folder lie, by the picture.
    pub originals: &'a HashMap<String, PathBuf>,
}

impl Reader<'_> {
    fn said(&self, written: Written, prompt: Option<&str>, size: (u32, u32)) -> Said {
        importing::said(written, prompt, size, self.clean, self.named, json!(1), &Given::default())
    }

    /// What one picture gets: None when it is as its file says; Err with why it could not be read.
    fn read(&self, id: &str, record: &Map<String, Value>) -> Result<Option<Found>, &'static str> {
        let copy = picture_file(self.folder, id, false);
        let texts = words_in(&copy).ok_or(LOST)?;
        let side = |key: &str| record.get(key).and_then(Value::as_u64).unwrap_or(0) as u32;
        let size = (side("width"), side("height"));
        let empty = Map::new();
        let params = record.get("params").and_then(Value::as_object).unwrap_or(&empty);
        let written = texts.get("parameters").unwrap_or("");
        let (said, words) = if !py::strip(written).is_empty() {
            (self.said(Written::of_texts(&texts, size), None, size), None)
        } else {
            let said = self.original(id, &copy, size)?;
            let words = said.text.clone();
            (said, Some(words))
        };
        let mut patch = patch_of(&said, params);
        if words.is_none() && size_of_the_file(written, size) {
            patch.retain(|key, _| !matches!(key.as_str(), "width" | "height") || !params.contains_key(key));
        }
        Ok((!patch.is_empty()).then(|| Found { id: id.to_string(), patch, words }))
    }

    fn original(&self, id: &str, copy: &Path, size: (u32, u32)) -> Result<Said, &'static str> {
        let path = self.originals.get(id).ok_or(NO_WORDS)?;
        if !std::fs::metadata(path).is_ok_and(|about| about.is_file() && about.len() <= importing::MAX_IMPORT as u64) {
            return Err(NO_FILE);
        }
        let data = std::fs::read(path).map_err(|_| NO_FILE)?;
        let ours = std::fs::read(copy).ok().and_then(|data| pictures::open(&data)).ok_or(LOST)?;
        // As it is taken in now, or as the versions before 0.2.1 did: without its colour profile and its turn.
        let opened = [pictures::brought, pictures::open].into_iter().find_map(|open| open(&data).filter(|opened| opened.rgb == ours.rgb)).ok_or(OTHER_FILE)?;
        let said = self.said(Written::of(&opened, &data), opened.texts.get("prompt"), size);
        // Read, but of nothing: as good as no words at all.
        if py::strip(&said.text).is_empty() { Err(SILENT) } else { Ok(said) }
    }
}

impl Rereading {
    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// GET /library/reread. `former`: how many pictures have former values to go back to.
    pub fn told(&self, former: usize) -> Value {
        let kept = self.kept();
        json!({"run": kept.run, "state": kept.state, "done": kept.done, "total": kept.total, "change": kept.found.len(), "same": kept.same,
               "values": kept.values, "unread": kept.unread, "names": kept.names, "changed": kept.changed, "error": kept.error, "former": former})
    }

    pub fn at_work(&self) -> bool {
        matches!(self.kept().state, "looking" | "writing")
    }

    pub fn stop(&self) {
        self.kept().stop = true;
    }

    /// The look begins: false while another one, or a writing, is going on.
    pub fn begin(&self) -> bool {
        let mut kept = self.kept();
        if matches!(kept.state, "looking" | "writing") {
            return false;
        }
        *kept = Kept { run: library::token(), state: "looking", ..Kept::default() };
        true
    }

    /// The writing of what the look `run` found begins.
    pub fn begin_writing(&self, run: &str) -> bool {
        let mut kept = self.kept();
        if kept.state != "ready" || kept.run != run || run.is_empty() {
            return false;
        }
        (kept.state, kept.done, kept.total, kept.stop) = ("writing", 0, kept.found.len(), false);
        true
    }

    fn end(&self, done: Result<&'static str, Trouble>) {
        let mut kept = self.kept();
        match done {
            Ok(state) => kept.state = state,
            Err(why) => {
                eprintln!("Reading the pictures anew broke off: {why:?}");
                kept.state = "failed";
                kept.error = "The library could not be read or written. The pictures done so far keep their new values.".into();
            }
        }
    }

    /// The look, on a thread of its own: `asked` the pictures chosen, None for all brought in.
    pub fn look(&self, library: &Library, asked: Option<&[String]>, reader: &Reader) {
        let done = self.looked(library, asked, reader);
        self.end(done);
    }

    fn looked(&self, library: &Library, asked: Option<&[String]>, reader: &Reader) -> Result<&'static str, Trouble> {
        let ids = library.brought_in(asked)?;
        self.kept().total = ids.len();
        for part in ids.chunks(PART) {
            for (id, record) in library.records(part)? {
                let read = reader.read(&id, &record);
                let mut kept = self.kept();
                if kept.stop {
                    kept.found.clear();
                    return Ok("stopped");
                }
                kept.done += 1;
                match read {
                    Ok(None) => kept.same += 1,
                    Ok(Some(found)) => {
                        for key in found.patch.keys() {
                            *kept.values.entry(key.clone()).or_default() += 1;
                        }
                        kept.found.push(found);
                    }
                    Err(why) => {
                        *kept.unread.entry(why).or_default() += 1;
                        if kept.names.len() < NAMES {
                            kept.names.push(importing::text_or_empty(record.get("params").and_then(|params| params.get("imported"))));
                        }
                    }
                }
            }
        }
        // Those deleted between the list and the look are no part of it.
        let mut kept = self.kept();
        kept.total = kept.done;
        Ok("ready")
    }

    /// What the look found, written.
    pub fn write(&self, library: &Library) {
        let done = self.written(library);
        self.end(done);
    }

    fn written(&self, library: &Library) -> Result<&'static str, Trouble> {
        let (run, found) = {
            let mut kept = self.kept();
            (kept.run.clone(), std::mem::take(&mut kept.found))
        };
        for part in found.chunks(PART) {
            if self.kept().stop {
                return Ok("stopped");
            }
            // The words first: should it break off here, the next look finds them in the copy.
            for (id, words) in part.iter().filter_map(|one| Some((&one.id, one.words.as_ref()?))) {
                if let Err(why) = write_words(&picture_file(library.folder(), id, false), words) {
                    eprintln!("The words of {id} were not written into its file: {why}");
                }
            }
            let changed = library.patch(&run, part.iter().map(|one| (&one.id, &one.patch)))?;
            let mut kept = self.kept();
            kept.done += part.len();
            kept.changed += changed;
        }
        Ok("done")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap_or_default()
    }

    #[test]
    fn what_changes_and_what_is_the_same() {
        let said = |params: Value, keys: &[&str]| Said {
            keys: keys.iter().map(|key| key.to_string()).collect(),
            params: map(params),
            request: Value::Null,
            text: String::new(),
            unknown: Vec::new(),
            read: true,
        };
        // 7 is 7.0, a seed counts to its last digit, a value the file is silent of goes, all else stays.
        let file = said(json!({"cfg": 7.0, "seed": 9007199254740993u64, "prompt": "", "negative": "", "steps": 20}), &["cfg", "seed", "prompt", "negative"]);
        let patch = patch_of(&file, &map(json!({"cfg": 7, "seed": 9007199254740992u64, "prompt": "kept", "negative": "old", "sampler": "DPM++ 2M", "steps": 20, "title": "mine"})));
        let expected: Patch = [("negative", Some(json!(""))), ("sampler", None), ("seed", Some(json!(9007199254740993u64)))].map(|(key, value)| (key.to_string(), value)).into();
        assert_eq!(patch, expected);
        // A sampler that is not here now: what was read when it was stays.
        let mut unknown = said(json!({"sampler": "Own Karras"}), &["sampler"]);
        unknown.unknown = vec![json!("Own Karras")];
        assert!(patch_of(&unknown, &map(json!({"sampler": "Own", "scheduler": "Karras"}))).is_empty());
        assert_eq!(patch_of(&unknown, &map(json!({"sampler": "Euler", "scheduler": "Karras"}))).len(), 2);
        assert!(patch_of(&said(json!({}), &[]), &map(json!({"prompt": "x"}))).is_empty());
    }

    #[test]
    fn whose_size_the_words_tell() {
        assert!(size_of_the_file("a mill\nSteps: 9, Seed: 4, Size: 64x80, Model: dream", (64, 80)));
        assert!(!size_of_the_file("a mill\nSteps: 9, Seed: 4, Size: 32x40, Model: dream", (64, 80)));
        assert!(!size_of_the_file("a mill\nSteps: 9, Seed: 4, Size: 64x80, Model: dream, Version: v1.10", (64, 80)));
        assert!(!size_of_the_file("", (64, 80)));
    }
}
