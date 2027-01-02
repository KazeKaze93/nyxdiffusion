//! The library, as the page asks for it: the sheets and the tray, a picture's versions, picking
//! and rejecting, the files, the search and the statistics.
//!
//! The engine writes the library (nyxdiffusion/library.py: every picture it makes); this reads
//! it and writes the marks, on the same SQLite file (library.db, schema nyxdiffusion/library.sql),
//! each program holding library.db.lock while it writes. The records are kept in memory here as
//! the engine keeps them, and only what changed since is read again (the `rev` of the rows, the
//! ids in `removed`). The rules are the engine's own (library.py, library_search.py,
//! recipes.statistics), and tests/test_library_rust.py holds the two to the same answers.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use regex::Regex;
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Map, Value};

use crate::cards::{self, Cards, Known};
use crate::lockfile::{Held, PATIENCE};
use crate::words::{plain, Words};

mod adding;
mod deleting;
mod patching;
#[cfg(test)]
pub(crate) mod safety;
#[cfg(test)]
mod speed;
pub use patching::Patch;
pub use deleting::clear_aside;
pub use adding::{can_remake, beside_ending, Beside, chunk_of, describe, is_parameters, read_parameters, read_parameters_with_other, token, unquoted, CardOf, Keep, Made, CHUNK, THUMB_SIDE};

pub const KEEP_SHEETS: usize = 12;
pub const STATIONS: [&str; 4] = ["pick", "fix", "letter", "done"];
const LETTERED: &str = "letter";
const ADJUSTED: &str = "adjust";
const FIX_MARKS: [&str; 5] = ["repaint", "redraw", "instruct", "extend", "addon_tool"];
const SCHEMA_VERSION: i64 = 2;
const PAGE: i64 = 60;
const MOST: i64 = 200;

/// Whether the library in a data folder was kept by a newer version than this one.
pub fn is_newer(data: &Path) -> bool {
    matches!(State::connect(&data.join("library.db")), Err(Trouble::Newer))
}

/// What the page says of a change refused because another program holds the library (shared.Busy).
pub const BUSY: &str = "The library is busy: another program is changing it, or its folder cannot be written to. Nothing was changed. Try again in a moment.";

/// Why the library cannot answer.
#[derive(Debug)]
pub enum Trouble {
    /// No database yet, or one the engine has not brought up to this schema: it does when it starts.
    NotOpen,
    /// Kept by a newer version, whose rows this one would read and write wrongly.
    Newer,
    /// Another program is changing the library, or its folder cannot be written to: nothing was changed.
    Busy,
    Database(String),
}

impl From<rusqlite::Error> for Trouble {
    fn from(error: rusqlite::Error) -> Trouble {
        match error.sqlite_error_code() {
            Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => Trouble::Busy,
            _ => Trouble::Database(error.to_string()),
        }
    }
}

// ------------------------------------------------------------------ Python's ways with values

/// Whether a value is true as Python takes it.
pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(one)) => *one,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|one| one != 0.0),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
    }
}

/// A float as Python's repr writes it (5.0, 0.1, 1e+16).
fn float_text(number: f64) -> String {
    if number.is_nan() {
        return "nan".into();
    }
    if number.is_infinite() {
        return if number > 0.0 { "inf".into() } else { "-inf".into() };
    }
    let plain = format!("{number:?}");
    if (1e-4..1e16).contains(&number.abs()) || number == 0.0 {
        return plain;
    }
    let shown = format!("{number:e}");
    let (mantissa, exponent) = shown.split_once('e').unwrap_or((&shown, "0"));
    let exponent: i32 = exponent.parse().unwrap_or(0);
    format!("{mantissa}e{}{:02}", if exponent < 0 { '-' } else { '+' }, exponent.abs())
}

/// A value as Python's str() writes it.
pub fn py_str(value: &Value) -> String {
    match value {
        Value::Null => "None".into(),
        Value::Bool(one) => if *one { "True" } else { "False" }.into(),
        Value::Number(number) => match (number.as_i64(), number.as_u64()) {
            (Some(whole), _) => whole.to_string(),
            (_, Some(whole)) => whole.to_string(),
            _ => float_text(number.as_f64().unwrap_or(0.0)),
        },
        Value::String(text) => text.clone(),
        other => crate::py::repr(other),
    }
}

/// `str(value or "")`.
fn text_or_empty(value: Option<&Value>) -> String {
    if truthy(value) { py_str(value.unwrap()) } else { String::new() }
}

fn float_of(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Number(number)) => number.as_f64().unwrap_or(0.0),
        Some(Value::Bool(one)) => f64::from(u8::from(*one)),
        _ => 0.0,
    }
}

/// A checkpoint by its file alone (recipes.model_file).
pub fn model_file(name: &str) -> String {
    static HASH: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let hash = HASH.get_or_init(|| Regex::new(r"\s*\[[0-9a-f]+\]$").unwrap());
    let plain = hash.replace(name, "").replace('\\', "/");
    plain.rsplit('/').next().unwrap_or("").to_string()
}

/// The seed a picture is named and found by: the variation seed of one "more like this" made, which is all its
/// batch differs by; else its seed, also where a variation was asked for in the form or came with a file.
pub fn told_seed(params: &Map<String, Value>) -> Option<&Value> {
    params.get("subseed").filter(|_| !params.contains_key("own") && !params.contains_key("imported")).or_else(|| params.get("seed"))
}

/// The LoRAs a prompt's <lora:NAME:...> tags name, by the file alone, each once
/// (library_search.loras_of).
pub fn loras_of(prompt: Option<&Value>) -> Vec<String> {
    static LORA: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let lora = LORA.get_or_init(|| Regex::new(r"(?i)<(?:lora|lyco):([^:>]+)").unwrap());
    let text = match prompt {
        Some(Value::String(text)) => text.as_str(),
        _ => "",
    };
    let mut found: Vec<String> = Vec::new();
    for capture in lora.captures_iter(text) {
        let name = capture[1].replace('\\', "/");
        let name = name.rsplit('/').next().unwrap_or("").trim().to_string();
        if !name.is_empty() && !found.iter().any(|one| one.to_lowercase() == name.to_lowercase()) {
            found.push(name);
        }
    }
    found
}

/// `recipes.lora_key`: a LoRA as a picture's words and the model index both know it: its
/// file's name without the folder and ending, in lower case.
pub fn lora_key(name: &str) -> String {
    let text = crate::py::strip(name).replace('\\', "/");
    let text = text.rsplit('/').next().unwrap_or("");
    let (stem, ending) = crate::py::splitext(text);
    let lower = ending.to_lowercase();
    (if [".safetensors", ".pt", ".ckpt", ".bin"].contains(&lower.as_str()) { stem } else { text }).to_lowercase()
}

/// The checkpoints and LoRAs a picture's params name, each once, as `recipes.model_use`
/// counts them: the picture's own checkpoint, one mixed in, one switched to; a LoRA in a
/// <lora:...> tag of the words or of a region's words, unless its weight is plainly 0.
fn models_used(params: &Map<String, Value>) -> (Vec<String>, Vec<String>) {
    static LORA: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let lora = LORA.get_or_init(|| Regex::new(crate::lora_names::TAG).unwrap());
    let mut checkpoints: Vec<String> = Vec::new();
    let nested = |key: &str| params.get(key).and_then(Value::as_object).and_then(|inner| inner.get("model"));
    for value in [params.get("model"), nested("mix"), nested("switch")] {
        if let Some(Value::String(name)) = value {
            let key = model_file(name).to_lowercase();
            if !name.is_empty() && !checkpoints.contains(&key) {
                checkpoints.push(key);
            }
        }
    }
    let mut texts: Vec<&Value> = params.get("prompt").into_iter().collect();
    if let Some(Value::Array(prompts)) = params.get("regions").and_then(Value::as_object).and_then(|regions| regions.get("prompts")) {
        texts.extend(prompts.iter());
    }
    let mut loras: Vec<String> = Vec::new();
    for text in texts {
        let Value::String(text) = text else { continue };
        for found in lora.captures_iter(text) {
            let (te, unet) = crate::lora_names::weights(&found[2]);
            if [te, unet].iter().all(|weight| crate::py::float(weight) == Some(0.0)) {
                continue;
            }
            let key = lora_key(&found[1]);
            if !loras.contains(&key) {
                loras.push(key);
            }
        }
    }
    (checkpoints, loras)
}

/// How often a checkpoint or a LoRA went into the pictures of the sheets (recipes.model_use).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Use {
    pub used: u64,
    pub picked: u64,
    pub last: i64,
}

// ------------------------------------------------------------------ one record

/// A record as kept in memory: what is looked things up by, and the whole record while it is
/// still there (one thrown away keeps only what Statistics and the search count).
#[derive(Clone, Debug)]
struct Rec {
    seq: i64,
    kind: String,
    parent: String,
    /// The sound a text was said in the voice of, for a sound.
    voice: String,
    sheet: Value,
    created: f64,
    gone: bool,
    /// Deleted by the user, who may bring it back, and not with its old batch.
    binned: bool,
    /// Marked gone, and its files not deleted yet (`LEAVING`).
    leaving: bool,
    picked: bool,
    /// Picked, or picked when its Hires fix was made, and off the tray since: the choice counted.
    chosen: bool,
    /// Picked once and taken off the tray since: it does not go with its old batch until it is rejected.
    held: bool,
    rejected: bool,
    medium: &'static str,
    imported: bool,
    model: Option<Value>,
    settings: [Option<Value>; 4],
    size: String,
    /// Where on an X/Y/Z plot, or in a row of a comparison of Merge ([at, 0, 0]), it stands; None for
    /// any other. Known of a deleted one too.
    place: Option<[i64; 3]>,
    cards: Vec<(String, String)>,
    loras: Vec<String>,
    /// The checkpoints and LoRAs it was made with, as `recipes.model_use` counts them.
    uses: (Vec<String>, Vec<String>),
    /// What it was made by: "sheet", "plot" (X/Y/Z plot), "similar" (more like one), "imported"
    /// or "watched" (the watched folder, watching.rs).
    source: &'static str,
    seed: String,
    width: f64,
    height: f64,
    body: Option<Map<String, Value>>,
}

/// The mark, in `params`, of a picture the watched folder brought in (library.WATCHED). Such
/// batches stand outside the kept ones: they push no draft of the user's out, are not thrown away
/// themselves, and Results do not show them.
pub const WATCHED: &str = "watched";

/// What a draft was made by, as Statistics and the search tell them apart.
const SOURCES: [&str; 5] = ["sheet", "plot", "similar", "imported", "watched"];
/// Asked for as a source: whatever was made here, which is what Statistics counts.
const HERE: &str = "here";

fn source_of(params: &Map<String, Value>) -> &'static str {
    if truthy(params.get(WATCHED)) {
        "watched"
    } else if params.contains_key("imported") {
        "imported"
    } else if truthy(params.get("matrix")) {
        "plot"
    // The form's own words stand beside a request of the form: its variation was set there by hand.
    } else if truthy(params.get("like")) || (truthy(params.get("variation")) && !params.contains_key("own")) {
        "similar"
    } else {
        "sheet"
    }
}

fn medium_of(record: &Map<String, Value>) -> &'static str {
    if truthy(record.get("video")) {
        "film"
    } else if truthy(record.get("audio")) {
        "sound"
    } else if truthy(record.get("mesh")) {
        "mesh"
    } else {
        "picture"
    }
}

fn cards_of(params: &Map<String, Value>) -> Vec<(String, String)> {
    let Some(Value::Array(cards)) = params.get("cards") else { return Vec::new() };
    cards
        .iter()
        .filter_map(|card| card.as_object())
        .filter(|card| truthy(card.get("name")))
        .map(|card| (text_or_empty(card.get("source")), py_str(&card["name"])))
        .collect()
}

/// library.trial and library.place_of.
fn place_of(params: &Map<String, Value>) -> Option<[i64; 3]> {
    let (matrix, compare) = (params.get("matrix"), params.get("compare"));
    let at = |given: Option<&Value>, key: &str| given.and_then(|given| given.get(key)).and_then(Value::as_i64).unwrap_or(0);
    if truthy(matrix) {
        Some([at(matrix, "x"), at(matrix, "y"), at(matrix, "z")])
    } else if truthy(compare) {
        Some([at(compare, "at"), 0, 0])
    } else {
        None
    }
}

impl Rec {
    fn of(seq: i64, record: Map<String, Value>) -> Rec {
        let empty = Map::new();
        let params = record.get("params").and_then(Value::as_object).unwrap_or(&empty);
        let kind = match record.get("kind") {
            None => "draft".to_string(),
            Some(Value::String(kind)) => kind.clone(),
            Some(_) => "\u{0}".to_string(),
        };
        let parent = match record.get("parent") {
            Some(Value::String(parent)) => parent.clone(),
            _ => String::new(),
        };
        let size = format!(
            "{}x{}",
            record.get("width").map_or("None".into(), py_str),
            record.get("height").map_or("None".into(), py_str)
        );
        let gone = truthy(record.get("gone"));
        Rec {
            seq,
            kind,
            parent,
            sheet: record.get("sheet").cloned().unwrap_or(Value::Null),
            created: float_of(record.get("created")),
            gone,
            binned: record.get("binned").is_some_and(Value::is_object),
            leaving: record.contains_key(adding::LEAVING),
            picked: truthy(record.get("picked")),
            chosen: truthy(record.get("picked")) || truthy(record.get("chosen")),
            held: truthy(record.get("held")),
            rejected: truthy(record.get("rejected")),
            medium: medium_of(&record),
            voice: match params.get("sample") {
                Some(Value::String(sample)) if medium_of(&record) == "sound" => sample.clone(),
                _ => String::new(),
            },
            imported: params.contains_key("imported"),
            model: params.get("model").cloned(),
            settings: ["sampler", "scheduler", "steps", "cfg"].map(|key| params.get(key).cloned()),
            size,
            place: place_of(params),
            cards: cards_of(params),
            loras: loras_of(params.get("prompt")),
            uses: models_used(params),
            source: source_of(params),
            seed: told_seed(params).map(py_str).unwrap_or_default(),
            width: float_of(record.get("width")),
            height: float_of(record.get("height")),
            body: if gone { None } else { Some(record) },
        }
    }

    fn is_draft(&self) -> bool {
        self.kind == "draft"
    }

    /// The pictures, films and sounds a film or a 3D model still there was made with.
    fn takes(&self) -> impl Iterator<Item = &String> {
        const TAKEN: [&str; 11] = ["after", "voice", "voice2", "motion_from", "reference", "first", "last", "image", "left", "back", "right"];
        let made = !self.gone && matches!(self.medium, "film" | "mesh") && self.is_draft();
        let params = self.params().filter(|_| made);
        TAKEN.into_iter().filter_map(move |key| match params?.get(key) {
            Some(Value::String(one)) => Some(one),
            _ => None,
        })
    }

    fn is_watched(&self) -> bool {
        self.source == "watched"
    }

    /// Brought in from outside: it takes no place among the batches made here and is not deleted by itself.
    fn is_taken(&self) -> bool {
        self.imported
    }

    /// Of an X/Y/Z plot or a comparison of Merge: kept apart from the batches of Generate, as many of them.
    fn is_trial(&self) -> bool {
        self.place.is_some()
    }

    /// What an older version was made by, when this is that version put on top again.
    fn restored(&self) -> Option<&Map<String, Value>> {
        self.body.as_ref()?.get("restored")?.as_object()
    }

    /// The version it was made from, as its record names it.
    fn from(&self) -> String {
        self.body.as_ref().map_or_else(String::new, |body| text_or_empty(body.get("from")))
    }

    fn params(&self) -> Option<&Map<String, Value>> {
        self.body.as_ref()?.get("params")?.as_object()
    }
}

// ------------------------------------------------------------------ the records in memory

/// Up to so many changed rows are found by the index of the counter; more of them sooner by going over all
/// in their order (100 000 records: ten rows 0.1 ms against 80, 50 000 rows 280 ms against 150).
const FEW: i64 = 5000;
const HOW_MANY_CHANGED: &str = "SELECT count(*) FROM (SELECT 1 FROM records WHERE rev > ?1 LIMIT 5001)";
/// `+seq`: the order is no reason to take the index of `seq`, which SQLite otherwise takes and reads every row.
const FEW_CHANGED: &str = "SELECT id, seq, body FROM records WHERE rev > ?1 ORDER BY +seq";
const ALL_CHANGED: &str = "SELECT id, seq, body FROM records WHERE rev > ?1 ORDER BY seq";

struct State {
    /// Open only while a question is answered: between them the file is free, so the engine
    /// can put a damaged one aside (Windows does not rename a file another program has open).
    db: Option<Connection>,
    /// Everything up to this rev is in memory.
    rev: i64,
    /// When the file was made: one put back from a copy is another file, read whole again.
    born: Option<SystemTime>,
    /// The records by their place in the order of making, and where each id is in it.
    order: BTreeMap<i64, (String, Rec)>,
    seqs: HashMap<String, i64>,
    /// The choices of the filters as last counted; they hold until a record, a card's title or the names change.
    choices: std::cell::RefCell<Option<Choices>>,
}

struct Choices {
    rev: i64,
    titles: Titles,
    names: Names,
    counted: Value,
}

type Titles = std::sync::Arc<HashMap<(String, String), std::sync::Arc<Known>>>;

pub struct Library {
    folder: PathBuf,
    state: Mutex<Option<State>>,
    pub cards: Cards,
    /// Whether what came back from the Recycle Bin was looked for since the start.
    looked: std::sync::atomic::AtomicBool,
    /// What the jobs that wait or run were asked for with (jobs::Line::in_use), set by the server.
    in_use: std::sync::OnceLock<InUse>,
}

pub type InUse = Box<dyn Fn() -> HashSet<String> + Send + Sync>;

impl State {
    fn new() -> State {
        State { db: None, rev: -1, born: None, order: BTreeMap::new(), seqs: HashMap::new(), choices: Default::default() }
    }

    /// The database, never made here (the engine makes it), and only once the engine has
    /// brought it up to this schema.
    fn connect(file: &Path) -> Result<Connection, Trouble> {
        if !file.is_file() {
            return Err(Trouble::NotOpen);
        }
        let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        db.busy_timeout(Duration::from_secs(10))?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version < SCHEMA_VERSION {
            return Err(Trouble::NotOpen);
        }
        if version > SCHEMA_VERSION {
            return Err(Trouble::Newer);
        }
        Ok(db)
    }

    fn db(&self) -> &Connection {
        self.db.as_ref().expect("open while a question is answered")
    }

    fn usable(folder: &Path, id: &str, body: &str) -> Option<Map<String, Value>> {
        let Ok(Value::Object(record)) = serde_json::from_str::<Value>(body) else { return None };
        if record.get("id").and_then(Value::as_str) != Some(id) {
            return None;
        }
        (truthy(record.get("gone")) || picture_file(folder, id, false).is_file()).then_some(record)
    }

    fn put(&mut self, id: String, rec: Rec) {
        if let Some(old) = self.seqs.insert(id.clone(), rec.seq) {
            self.order.remove(&old);
        }
        self.order.insert(rec.seq, (id, rec));
    }

    fn drop_id(&mut self, id: &str) {
        if let Some(seq) = self.seqs.remove(id) {
            self.order.remove(&seq);
        }
    }

    fn get(&self, id: &str) -> Option<&Rec> {
        self.seqs.get(id).and_then(|seq| self.order.get(seq)).map(|(_, rec)| rec)
    }

    /// What another program wrote since the last look: all of it the first time (or when the
    /// counter went back: the database was put back from a copy), else only the rows after.
    fn catch_up(&mut self, folder: &Path) -> Result<(), Trouble> {
        let born = std::fs::metadata(folder.join("library.db")).and_then(|meta| meta.created()).ok();
        let rev: i64 = self.db().query_row("SELECT rev FROM counter", [], |row| row.get(0))?;
        if self.rev < 0 || rev < self.rev || born != self.born {
            self.choices.take();
            self.seqs.clear();
            self.order.clear();
            let rows: Vec<(String, i64, String)> = {
                let mut query = self.db().prepare("SELECT id, seq, body FROM records ORDER BY seq")?;
                let rows = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
                rows.collect::<Result<_, _>>()?
            };
            for (id, seq, body) in rows {
                if let Some(record) = State::usable(folder, &id, &body) {
                    self.put(id, Rec::of(seq, record));
                }
            }
        } else if rev > self.rev {
            let removed: Vec<String> = {
                let mut query = self.db().prepare("SELECT id FROM removed WHERE rev > ?1")?;
                let rows = query.query_map([self.rev], |row| row.get(0))?;
                rows.collect::<Result<_, _>>()?
            };
            for id in removed {
                self.drop_id(&id);
            }
            let rows: Vec<(String, i64, String)> = {
                let many: i64 = self.db().query_row(HOW_MANY_CHANGED, [self.rev], |row| row.get(0))?;
                let mut query = self.db().prepare(if many > FEW { ALL_CHANGED } else { FEW_CHANGED })?;
                let rows = query.query_map([self.rev], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
                rows.collect::<Result<_, _>>()?
            };
            for (id, seq, body) in rows {
                match State::usable(folder, &id, &body) {
                    Some(record) => self.put(id, Rec::of(seq, record)),
                    None => self.drop_id(&id),
                }
            }
        }
        self.rev = rev;
        self.born = born;
        Ok(())
    }

    fn in_order(&self) -> impl Iterator<Item = (&String, &Rec)> {
        self.order.values().map(|(id, rec)| (id, rec))
    }

    fn live(&self, id: &str) -> Option<&Rec> {
        self.get(id).filter(|rec| !rec.gone)
    }

    /// What something was made from: a version, a film, a 3D model, a sound said in its voice.
    fn parents(&self) -> HashSet<String> {
        self.order
            .values()
            .map(|(_, rec)| rec)
            .flat_map(|rec| [if rec.kind == "final" || rec.kind == "variant" { &rec.parent } else { "" }, &rec.voice].into_iter().chain(rec.takes().map(String::as_str)))
            .filter(|id| !id.is_empty())
            .map(str::to_string)
            .collect()
    }
}

pub fn picture_file(folder: &Path, id: &str, thumb: bool) -> PathBuf {
    folder.join("images").join(format!("{id}{}", if thumb { "-thumb.jpg" } else { ".png" }))
}

/// Whether a draft stays when its batch is cleared by itself: it is picked or was until it was taken off the tray, something was made from it
/// (`State::parents`), or a person lettered it. The one rule the clearing and the page's count go by.
/// So does every one from before the base was put back from a copy (`since`, restored.rs): what was picked
/// after that copy, or made from one, is not in it.
fn stays(folder: &Path, id: &str, rec: &Rec, parents: &HashSet<String>, since: f64) -> bool {
    rec.picked || rec.held || rec.created <= since || parents.contains(id) || crate::lettered::there(folder, id)
}

/// The counter one on, for a write by what is known up to `seen`. Refused when another program wrote
/// meanwhile without the lock: its change would be overwritten.
impl State {
    /// Whether one of these was written after `rev`, or the library is not the one that had it (an older copy put back).
    fn written_since(&self, ids: &HashSet<&String>, rev: i64) -> Result<bool, Trouble> {
        if rev > self.rev {
            return Ok(true);
        }
        let mut query = self.db().prepare_cached("SELECT rev > ?1 FROM records WHERE id = ?2")?;
        for id in ids {
            if query.query_row(params![rev, id], |row| row.get(0))? {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

fn next_rev(transaction: &rusqlite::Transaction, seen: i64) -> Result<i64, Trouble> {
    transaction.execute("UPDATE counter SET rev = rev + 1", [])?;
    let rev: i64 = transaction.query_row("SELECT rev FROM counter", [], |row| row.get(0))?;
    if rev == seen + 1 { Ok(rev) } else { Err(Trouble::Busy) }
}

fn whole(rec: &Rec) -> Map<String, Value> {
    rec.body.clone().unwrap_or_default()
}

// ------------------------------------------------------------------ what the page asks

impl Library {
    pub fn new(folder: PathBuf) -> Library {
        Library { folder, state: Mutex::new(None), cards: Cards::default(), looked: Default::default(), in_use: Default::default() }
    }

    pub fn ask_in_use(&self, in_use: InUse) {
        let _ = self.in_use.set(in_use);
    }

    fn needed(&self) -> HashSet<String> {
        self.in_use.get().map(|ask| ask()).unwrap_or_default()
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// The lock every program holds while it writes the library; without it nothing is written.
    fn hold(&self, patience: Duration) -> Result<Held, Trouble> {
        let held = Held::take_within(self.folder.join("library.db.lock"), patience);
        if held.sure() { Ok(held) } else { Err(Trouble::Busy) }
    }

    /// Runs `work` on the records as they are now. A database that fails is let go, so the next
    /// question opens it again (the engine may have put a damaged one aside meanwhile).
    fn with<T>(&self, work: impl FnOnce(&mut State) -> Result<T, Trouble>) -> Result<T, Trouble> {
        let mut held = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let state = held.get_or_insert_with(State::new);
        state.db = Some(State::connect(&self.folder.join("library.db"))?);
        let done = state.catch_up(&self.folder).and_then(|()| work(state));
        state.db = None;
        if let Err(Trouble::Database(_) | Trouble::Busy) = &done {
            *held = None; // read whole again next time
        }
        done
    }

    /// The sheets of a medium, newest first: Library.sheets. Of pictures the newest, as the Library
    /// finds the older ones; films, sounds and 3D models have no other list, so all that are kept.
    pub fn sheets(&self, medium: &str) -> Result<Vec<Value>, Trouble> {
        let pinned = crate::storage::pinned(&self.folder);
        self.with(|state| Ok(sheets(state, &self.folder, if medium == "picture" { KEEP_SHEETS } else { usize::MAX }, medium, &pinned)))
    }

    pub fn tray(&self) -> Result<Vec<Value>, Trouble> {
        self.with(|state| Ok(tray(state)))
    }

    /// `Library.get`: the record of a picture that is still there, whole.
    pub fn record(&self, id: &str) -> Result<Option<Map<String, Value>>, Trouble> {
        self.with(|state| Ok(state.live(id).map(whole)))
    }

    /// `Library.final_of`: the record of what was finished from a picture last by the model
    /// (enlarged and gone over) and is still there, or None: how it was finished is in its
    /// params["finish"].
    pub fn final_of(&self, id: &str) -> Result<Option<Map<String, Value>>, Trouble> {
        self.with(|state| {
            Ok(state
                .in_order()
                .filter(|(_, rec)| rec.kind == "final" && rec.parent == id && rec.params().is_some_and(|params| params.contains_key("finish")))
                .last()
                .map(|(_, rec)| whole(rec)))
        })
    }

    /// The way of finishing a version came by: its own, else that of the version it was made from, and
    /// so on down. None where the picture itself was put on top again; for the picture itself, the
    /// last one it has.
    pub fn finished_as(&self, id: &str, draft: &str) -> Result<Option<Map<String, Value>>, Trouble> {
        let down = self.with(|state| {
            let mut at = id.to_string();
            for _ in 0..200 {
                if at == draft {
                    return Ok(if at == id { None } else { Some(None) });
                }
                let Some(rec) = state.get(&at) else { return Ok(None) };
                if rec.params().is_some_and(|params| params.contains_key("finish")) {
                    return Ok(Some(Some(whole(rec))));
                }
                if rec.restored().is_some_and(|was| was.get("made").and_then(Value::as_str) == Some("draft")) {
                    return Ok(Some(None));
                }
                at = rec.from();
            }
            Ok(None)
        })?;
        match down {
            Some(found) => Ok(found),
            None => self.final_of(draft),
        }
    }

    /// `Library.made_with`: the pictures made with a card, (source, name) both: picked first,
    /// then the newest; drafts and finished ones still there, at most 24. Each {id, picked,
    /// cards, at}.
    pub fn made_with(&self, source: &str, name: &str) -> Result<Vec<Value>, Trouble> {
        self.with(|state| {
            let mut found: Vec<(bool, f64, Value)> = Vec::new();
            for (id, rec) in state.in_order() {
                if rec.gone || (rec.kind != "draft" && rec.kind != "final") {
                    continue;
                }
                let Some(body) = rec.body.as_ref() else { continue };
                let cards: Vec<&Map<String, Value>> = body
                    .get("params")
                    .and_then(|params| params.get("cards"))
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_object)
                    .collect();
                if !cards.iter().any(|card| card.get("source") == Some(&json!(source)) && card.get("name") == Some(&json!(name))) {
                    continue;
                }
                let listed: Vec<Value> = cards
                    .iter()
                    .map(|card| json!({"source": card.get("source").cloned().unwrap_or(json!("")), "name": card.get("name").cloned().unwrap_or(json!(""))}))
                    .collect();
                let at = body.get("created").cloned().unwrap_or(json!(0));
                found.push((rec.chosen, float_of(Some(&at)), json!({"id": id, "picked": rec.chosen, "cards": listed, "at": at})));
            }
            found.sort_by(|a, b| (!a.0).cmp(&!b.0).then(b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal)));
            Ok(found.into_iter().take(24).map(|(_, _, one)| one).collect())
        })
    }

    /// The picture that shows best what each set of cards makes: one made with all of them, first
    /// with no others, then picked, then the newest; None when there is none.
    pub fn picture_of_sets(&self, sets: &[Vec<(String, String)>]) -> Result<Vec<Option<String>>, Trouble> {
        let mut by_first: HashMap<&(String, String), Vec<usize>> = HashMap::new();
        for (at, set) in sets.iter().enumerate() {
            if let Some(first) = set.first() {
                by_first.entry(first).or_default().push(at);
            }
        }
        self.with(|state| {
            let mut best: Vec<Option<(bool, bool, f64, String)>> = vec![None; sets.len()];
            for (id, rec) in state.in_order() {
                if rec.gone || rec.rejected || rec.imported || (rec.kind != "draft" && rec.kind != "final") || rec.medium != "picture" {
                    continue;
                }
                for card in &rec.cards {
                    for &at in by_first.get(card).into_iter().flatten() {
                        if !sets[at].iter().all(|wanted| rec.cards.contains(wanted)) {
                            continue;
                        }
                        let now = (rec.cards.len() == sets[at].len(), rec.chosen, rec.created, id.to_string());
                        if best[at].as_ref().is_none_or(|was| (now.0, now.1, now.2) >= (was.0, was.1, was.2)) {
                            best[at] = Some(now);
                        }
                    }
                }
            }
            Ok(best.into_iter().map(|one| one.map(|(_, _, _, id)| id)).collect())
        })
    }

    /// The newest pictures made from each recipe (a sheet's `params.recipe`): at most four a
    /// recipe, picked first, then the newest; drafts still there and not rejected.
    pub fn recipe_pictures(&self) -> Result<HashMap<String, Vec<String>>, Trouble> {
        self.with(|state| {
            let mut found: HashMap<String, Vec<(bool, f64, String)>> = HashMap::new();
            for (id, rec) in state.in_order() {
                if rec.gone || rec.rejected || rec.kind != "draft" || rec.medium != "picture" {
                    continue;
                }
                let Some(Value::String(recipe)) = rec.body.as_ref().and_then(|body| body.get("params")).and_then(|params| params.get("recipe")) else { continue };
                found.entry(recipe.clone()).or_default().push((rec.chosen, rec.created, id.to_string()));
            }
            Ok(found
                .into_iter()
                .map(|(recipe, mut pictures)| {
                    pictures.sort_by(|a, b| (!a.0).cmp(&!b.0).then(b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal)));
                    (recipe, pictures.into_iter().take(4).map(|(_, _, id)| id).collect())
                })
                .collect())
        })
    }

    /// `recipes.model_use(Library.records())`: {"checkpoints": {file in lower case: use},
    /// "loras": {lora_key: use}}, over the pictures of the sheets, thrown away or not.
    pub fn model_use(&self) -> Result<[HashMap<String, Use>; 2], Trouble> {
        self.with(|state| {
            let mut use_of: [HashMap<String, Use>; 2] = Default::default();
            for (_, rec) in state.in_order() {
                if !rec.is_draft() || rec.imported {
                    continue;
                }
                for (at, keys) in [&rec.uses.0, &rec.uses.1].into_iter().enumerate() {
                    for key in keys {
                        let row = use_of[at].entry(key.clone()).or_default();
                        row.used += 1;
                        row.picked += u64::from(rec.chosen);
                        row.last = row.last.max(rec.created as i64);
                    }
                }
            }
            Ok(use_of)
        })
    }

    /// GET /library.
    pub fn answer_library(&self) -> Result<Value, Trouble> {
        if !self.looked.swap(true, std::sync::atomic::Ordering::Relaxed) {
            self.come_back()?;
            // Not worth an error of the page: the next pruning comes to it.
            let _ = self.clear_up();
        }
        let pinned = crate::storage::pinned(&self.folder);
        self.with(|state| {
            let sheets = sheets(state, &self.folder, KEEP_SHEETS, "picture", &pinned);
            // One deleted since is pinned no more, as far as the page goes; brought back, it is again.
            let there = sheets.iter().any(|sheet| sheet["id"].as_str() == Some(&pinned));
            Ok(json!({"sheets": sheets, "tray": tray(state), "keep": crate::storage::kept_number(&self.folder), "pinned": if there { pinned.as_str() } else { "" }}))
        })
    }

    /// POST /library/pin {"sheet"}: the batch that stays in sight in Results and is never thrown
    /// away by the limit of kept ones; "" takes the pin off.
    pub fn answer_pin(&self, body: &Map<String, Value>) -> Result<(u16, Value), Trouble> {
        let Some(sheet) = body.get("sheet").and_then(Value::as_str) else {
            return Ok((400, json!({"error": "Say which batch to pin."})));
        };
        // Under the lock of the library: the pruning reads the pin under it too.
        let _held = self.hold(PATIENCE)?;
        if !sheet.is_empty() && !self.with(|state| Ok(state.in_order().any(|(_, rec)| rec.is_draft() && !rec.gone && !rec.is_watched() && rec.medium == "picture" && rec.sheet.as_str() == Some(sheet))))? {
            return Ok((404, json!({"error": "That batch is no longer here."})));
        }
        if crate::storage::pin(&self.folder, sheet).is_err() {
            return Ok(crate::py::not_saved());
        }
        self.with(|state| Ok((200, json!({"pinned": sheet, "sheets": sheets(state, &self.folder, KEEP_SHEETS, "picture", sheet)}))))
    }

    /// GET /picture/versions: (status, answer).
    pub fn answer_versions(&self, id: &str) -> Result<(u16, Value), Trouble> {
        self.with(|state| {
            Ok(match versions(state, id) {
                Some((draft, listed)) => (200, json!({"draft": draft, "versions": listed})),
                None => (404, json!({"error": "That picture is not in the library."})),
            })
        })
    }

    /// POST /mark: pick or reject a picture, or move it to a station (Library.mark); with `ids`,
    /// many of them in one write.
    pub fn answer_mark(&self, body: &Map<String, Value>) -> Result<(u16, Value), Trouble> {
        if let Some(Value::Array(ids)) = body.get("ids") {
            return self.answer_mark_many(ids, body);
        }
        let id = text_or_empty(body.get("id"));
        let _held = self.hold(PATIENCE)?;
        let pinned = crate::storage::pinned(&self.folder);
        self.with(|state| {
            let Some(rec) = state.live(&id) else {
                if state.get(&id).is_some_and(|rec| rec.gone) {
                    return Ok((200, json!({"cleared": true, "sheets": sheets(state, &self.folder, KEEP_SHEETS, "picture", &pinned), "tray": tray(state)})));
                }
                return Ok((404, json!({"error": "That picture is not in the library."})));
            };
            let record = with_mark(rec, body);
            let seq = rec.seq;
            let db = state.db.as_mut().expect("open while a question is answered");
            let transaction = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let rev = next_rev(&transaction, state.rev)?;
            write_mark(&transaction, &id, &record, rev)?;
            transaction.commit()?;
            state.rev = rev;
            state.put(id.clone(), Rec::of(seq, record.clone()));
            Ok((200, json!({"picture": record, "sheets": sheets(state, &self.folder, KEEP_SHEETS, "picture", &pinned), "tray": tray(state)})))
        })
    }

    /// The same mark for many pictures, all of them or, when it cannot be written, none. Those
    /// that are not here any more are left out: `marked` names the others.
    fn answer_mark_many(&self, ids: &[Value], body: &Map<String, Value>) -> Result<(u16, Value), Trouble> {
        let _held = self.hold(PATIENCE)?;
        let pinned = crate::storage::pinned(&self.folder);
        self.with(|state| {
            let mut seen = HashSet::new();
            let changed: Vec<(String, i64, Map<String, Value>)> = ids
                .iter()
                .filter_map(Value::as_str)
                .filter(|id| seen.insert(*id))
                .filter_map(|id| state.live(id).map(|rec| (id.to_string(), rec.seq, with_mark(rec, body))))
                .collect();
            if !changed.is_empty() {
                let db = state.db.as_mut().expect("open while a question is answered");
                let transaction = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                let rev = next_rev(&transaction, state.rev)?;
                for (id, _, record) in &changed {
                    write_mark(&transaction, id, record, rev)?;
                }
                transaction.commit()?;
                state.rev = rev;
            }
            let mut marked = Vec::with_capacity(changed.len());
            for (id, seq, record) in changed {
                state.put(id.clone(), Rec::of(seq, record));
                marked.push(id);
            }
            Ok((200, json!({"marked": marked, "sheets": sheets(state, &self.folder, KEEP_SHEETS, "picture", &pinned), "tray": tray(state)})))
        })
    }

    /// The file of a picture still there: (path, kept for good). A picture shown half-way is
    /// not kept (the same address soon gives the whole one).
    pub fn image(&self, id: &str, size: &str) -> Result<Option<(PathBuf, bool)>, Trouble> {
        if size != "thumb" && size != "full" {
            return Ok(None);
        }
        let found = self.with(|state| {
            let Some(rec) = state.live(id) else { return Ok(None) };
            let path = picture_file(&self.folder, id, size == "thumb");
            let early = rec.body.as_ref().is_some_and(|body| truthy(body.get("early")));
            Ok(Some((path, !early)))
        })?;
        // A small copy that was cleared is made again, outside of the library's lock.
        Ok(found.filter(|(path, _)| path.is_file() || (size == "thumb" && adding::remake_thumb(&self.folder, id))))
    }

    /// The film (video), sound (audio) or mesh of a record still there.
    pub fn beside(&self, id: &str, key: &str) -> Result<Option<PathBuf>, Trouble> {
        let ending = match key {
            "video" => "mp4",
            "audio" => "flac",
            "mesh" => "glb",
            _ => return Ok(None),
        };
        self.with(|state| {
            let Some(rec) = state.live(id) else { return Ok(None) };
            if !rec.body.as_ref().is_some_and(|body| truthy(body.get(key))) {
                return Ok(None);
            }
            let path = self.folder.join("images").join(format!("{id}.{ending}"));
            Ok(path.is_file().then_some(path))
        })
    }

    /// The sizes of the files when they are to be sorted by. Asked of the disk before the library is held: a
    /// slow one keeps nobody else waiting.
    fn sizes_asked(&self, query: &Map<String, Value>) -> HashMap<String, u64> {
        if one_of(query, "sort", &["size"]).is_empty() { HashMap::new() } else { sizes_of(&self.folder) }
    }

    /// POST /library/search (library_search.search).
    pub fn answer_search(&self, places: &cards::Places, query: &Map<String, Value>) -> Result<Value, Trouble> {
        let titles = self.cards.all(places);
        let names = names(&self.folder);
        let sizes = self.sizes_asked(query);
        self.with(|state| search(state, &sizes, query, &titles, &names))
    }

    /// GET /stats: recipes.statistics and what the folder holds; `query` counts only the pictures
    /// of a time (`since`, `until`), a checkpoint (`model`) and a `source`.
    pub fn answer_stats(&self, places: &cards::Places, code: &Path, query: &Map<String, Value>) -> Result<Value, Trouble> {
        let titles = self.cards.all(places);
        let names = names(&self.folder);
        let mut answer = self.with(|state| Ok(statistics(state, &titles, &names, &clean(query))))?;
        let gone = self.with(|state| Ok(state.order.values().filter(|(_, rec)| rec.gone).count()))?;
        answer["disk"] = disk(&self.folder, code, gone);
        Ok(answer)
    }
}

// ------------------------------------------------------------------ marks

/// The record with what `body` marks it: picked, rejected, moved to a station.
fn with_mark(rec: &Rec, body: &Map<String, Value>) -> Map<String, Value> {
    let mut record = whole(rec);
    // Taken off the tray, not rejected. It counts for the clearing alone: a pick by mistake is no choice for Statistics.
    if rec.picked && body.get("picked") == Some(&Value::Bool(false)) {
        record.insert("held".into(), Value::Bool(true));
    }
    for key in ["picked", "rejected"] {
        if let Some(Value::Bool(one)) = body.get(key) {
            record.insert(key.into(), Value::Bool(*one));
        }
    }
    if let Some(Value::String(station)) = body.get("station") {
        if STATIONS.contains(&station.as_str()) {
            record.insert("station".into(), Value::String(station.clone()));
        }
    }
    if body.get("picked") == Some(&Value::Bool(true)) {
        record.insert("rejected".into(), Value::Bool(false));
    }
    if body.get("rejected") == Some(&Value::Bool(true)) {
        record.insert("picked".into(), Value::Bool(false));
        // The user's own word stands over what Hires fix kept of the choice.
        record.remove("chosen");
        record.remove("held");
    }
    record
}

fn write_mark(db: &rusqlite::Transaction, id: &str, record: &Map<String, Value>, rev: i64) -> Result<(), Trouble> {
    let text = serde_json::to_string(record).map_err(|error| Trouble::Database(error.to_string()))?;
    let station = if truthy(record.get("station")) { py_str(&record["station"]) } else { "pick".to_string() };
    db.prepare_cached("UPDATE records SET picked = ?1, rejected = ?2, station = ?3, body = ?4, rev = ?5 WHERE id = ?6")?
        .execute(params![truthy(record.get("picked")), truthy(record.get("rejected")), station, text, rev, id])?;
    Ok(())
}

// ------------------------------------------------------------------ sheets, tray, versions

/// A sheet and its pictures.
type Sheet<'a> = (Value, Vec<(&'a String, &'a Rec)>);

fn newest_first<'a>(drafts: Vec<(&'a String, &'a Rec)>) -> Vec<(Value, Vec<(&'a String, &'a Rec)>)> {
    let mut grouped: Vec<(Value, Vec<(&String, &Rec)>)> = Vec::new();
    let mut place: HashMap<String, usize> = HashMap::new();
    for (id, rec) in drafts {
        let key = rec.sheet.to_string();
        match place.get(&key) {
            Some(&at) => grouped[at].1.push((id, rec)),
            None => {
                place.insert(key, grouped.len());
                grouped.push((rec.sheet.clone(), vec![(id, rec)]));
            }
        }
    }
    let mut ranked: Vec<(usize, Sheet)> = grouped.into_iter().enumerate().collect();
    ranked.sort_by(|(a_at, a), (b_at, b)| {
        let (a_made, b_made) = (a.1[0].1.created, b.1[0].1.created);
        b_made.partial_cmp(&a_made).unwrap_or(std::cmp::Ordering::Equal).then(b_at.cmp(a_at))
    });
    ranked.into_iter().map(|(_, entry)| entry).collect()
}

/// The newest `limit` sheets of Generate, as many plots and comparisons ("trial", with the places of
/// their deleted pictures in "gone") and as many of pictures brought in ("taken"), each counted apart;
/// those brought in are never deleted by themselves. The pinned one after them where it is older.
fn sheets(state: &State, folder: &Path, limit: usize, medium: &str, pinned: &str) -> Vec<Value> {
    let drafts: Vec<(&String, &Rec)> = state.in_order().filter(|(_, rec)| rec.is_draft() && !rec.gone && !rec.is_watched() && rec.medium == medium).collect();
    let (parents, since) = (state.parents(), crate::restored::at(folder));
    let mut finished: HashMap<&str, (&str, &str, &Rec)> = HashMap::new();
    for (id, rec) in state.in_order() {
        if rec.kind == "final" && rec.medium == medium && !rec.parent.is_empty() && !rec.gone {
            finished.insert(rec.parent.as_str(), (id.as_str(), made_by(state, rec), rec));
        }
    }
    let mut lost: HashMap<&str, Vec<[i64; 3]>> = HashMap::new();
    for (_, rec) in state.in_order().filter(|(_, rec)| rec.is_draft() && rec.gone) {
        if let (Some(place), Some(sheet)) = (rec.place, rec.sheet.as_str()) {
            lost.entry(sheet).or_default().push(place);
        }
    }
    let mut ranks = [0usize; 3];
    newest_first(drafts)
        .into_iter()
        .map(|(sheet, pictures)| {
            let taken = pictures.iter().all(|(_, rec)| rec.is_taken());
            let trial = !taken && pictures[0].1.is_trial();
            let rank = &mut ranks[if taken { 1 } else if trial { 2 } else { 0 }];
            *rank += 1;
            (*rank <= limit.max(1), !pinned.is_empty() && sheet.as_str() == Some(pinned), (taken, trial), sheet, pictures)
        })
        .filter(|(near, held, ..)| *near || *held)
        .map(|(_, held, (taken, trial), sheet, pictures)| {
            let deletes: Vec<&String> = pictures.iter().filter(|(id, rec)| !(held || medium != "picture" || rec.is_taken() || stays(folder, id, rec, &parents, since))).map(|(id, _)| *id).collect();
            let created = pictures[0].1.body.as_ref().and_then(|body| body.get("created")).cloned().unwrap_or(Value::Null);
            let listed: Vec<Value> = pictures
                .iter()
                .map(|(id, rec)| {
                    let mut record = whole(rec);
                    let made = finished.get(id.as_str()).copied();
                    let (newest, last) = made.map_or(("", ""), |(id, how, _)| (id, how));
                    if medium == "picture" {
                        // The newest version made from it, and by what: the page shows that one.
                        record.insert("final".into(), Value::String(newest.into()));
                        record.insert("last".into(), Value::String(last.into()));
                    } else {
                        record.insert("finished".into(), Value::String(newest.into()));
                        if let Some(steps) = made.and_then(|(_, _, rec)| rec.params()?.get("steps")) {
                            record.insert("finishedSteps".into(), steps.clone());
                        }
                    }
                    Value::Object(record)
                })
                .collect();
            let mut shown = json!({"id": sheet, "created": created, "pictures": listed, "deletable": deletes.len(), "deletes": deletes});
            if taken {
                shown["taken"] = json!(true);
            }
            if trial {
                shown["trial"] = json!(true);
                if let Some(places) = sheet.as_str().and_then(|sheet| lost.get(sheet)) {
                    shown["gone"] = json!(places);
                }
            }
            shown
        })
        .collect()
}

/// The marks of the tools of Fix that are a version's own: one carries those of the version it was made
/// from, whose params are `before` (None when that is not known). Nothing for one made by another tool
/// since, which its "fixed" names.
fn own_marks(params: &Map<String, Value>, before: Option<&Map<String, Value>>) -> Vec<&'static str> {
    let marks: Vec<&str> = FIX_MARKS.iter().copied().filter(|mark| params.contains_key(*mark)).collect();
    let own: Vec<&str> = marks.iter().copied().filter(|mark| before.and_then(|before| before.get(*mark)) != params.get(*mark)).collect();
    if !own.is_empty() {
        own
    } else if truthy(params.get("fixed")) && before.is_some() {
        Vec::new()
    } else {
        marks
    }
}

/// What a version was made by last: "fixed", "lettered" or "finished" (Hires fix); "draft" for the
/// picture itself put on top again (Library.make_current).
fn made_by(state: &State, rec: &Rec) -> &'static str {
    let empty = Map::new();
    let params = rec.params().unwrap_or(&empty);
    if rec.restored().is_some_and(|was| was.get("made").and_then(Value::as_str) == Some("draft")) {
        return "draft";
    }
    let fixed = params.get("fixed");
    let from = rec.from();
    if !own_marks(params, state.live(&from).and_then(Rec::params)).is_empty() {
        "fixed"
    } else if fixed == Some(&Value::String(LETTERED.into())) {
        "lettered"
    } else if truthy(fixed) {
        "fixed"
    } else {
        "finished"
    }
}

/// The grade of an adjusted version and the version it was graded from, "" when that is gone.
fn graded_of(state: &State, rec: &Rec) -> Option<Value> {
    let params = rec.params()?;
    let made = params.get("adjust")?.as_object()?;
    if params.get("fixed").and_then(Value::as_str) != Some(ADJUSTED) {
        return None;
    }
    let source = text_or_empty(made.get("from"));
    let from = if state.live(&source).is_some() { source } else { String::new() };
    Some(json!({"from": from, "stack": made.get("stack").cloned().unwrap_or(Value::Null)}))
}

fn tray(state: &State) -> Vec<Value> {
    let mut finals: HashMap<String, String> = HashMap::new();
    let mut lasts: HashMap<String, &str> = HashMap::new();
    let mut words: HashMap<String, String> = HashMap::new();
    let mut cleans: HashMap<String, String> = HashMap::new();
    let mut reached: HashMap<String, &str> = HashMap::new();
    let mut lettered: HashSet<String> = HashSet::new();
    let mut graded: HashMap<String, Value> = HashMap::new();
    let empty = Map::new();
    for (id, rec) in state.in_order() {
        if rec.kind != "final" || rec.parent.is_empty() || rec.gone {
            continue;
        }
        let params = rec.params().unwrap_or(&empty);
        let parent = rec.parent.clone();
        finals.insert(parent.clone(), id.clone());
        let fixed = params.get("fixed");
        let is_lettered = fixed == Some(&Value::String(LETTERED.into()));
        let last = made_by(state, rec);
        lasts.insert(parent.clone(), last);
        words.insert(parent.clone(), text_or_empty(params.get("prompt")));
        if !is_lettered {
            cleans.insert(parent.clone(), id.clone());
            reached.insert(parent.clone(), last);
            match graded_of(state, rec) {
                Some(made) => graded.insert(parent, made),
                None => graded.remove(&parent),
            };
        } else {
            // An older lettered version put on top again: what it was lettered from is what is lettered anew.
            let under = rec.restored().map(|_| rec.from()).and_then(|from| state.live(&from).map(|below| (from, below)));
            if let Some((from, below)) = under {
                let itself = below.is_draft();
                reached.insert(parent.clone(), if itself { "draft" } else { made_by(state, below) });
                cleans.insert(parent.clone(), from);
                match graded_of(state, below) {
                    Some(made) if !itself => graded.insert(parent.clone(), made),
                    _ => graded.remove(&parent),
                };
            }
            lettered.insert(parent);
        }
    }
    state
        .in_order()
        .filter(|(_, rec)| rec.picked && rec.is_draft() && rec.medium == "picture" && rec.body.is_some())
        .map(|(id, rec)| {
            let mut record = whole(rec);
            record.insert("final".into(), Value::String(finals.get(id).cloned().unwrap_or_default()));
            record.insert("last".into(), Value::String(lasts.get(id).copied().unwrap_or("").into()));
            record.insert("clean".into(), Value::String(cleans.get(id).cloned().unwrap_or_else(|| id.clone())));
            record.insert("reached".into(), Value::String(reached.get(id).copied().unwrap_or("draft").into()));
            record.insert("relettering".into(), Value::Bool(lettered.contains(id) && lasts.get(id).copied() != Some("lettered")));
            if let Some(adjusted) = graded.get(id) {
                record.insert("adjusted".into(), adjusted.clone());
            }
            // The newest version's prompt, when img2img drew it with other words than the picture's.
            if let Some(words) = words.get(id).filter(|words| **words != text_or_empty(rec.params().unwrap_or(&empty).get("prompt"))) {
                record.insert("words".into(), Value::String(words.clone()));
            }
            Value::Object(record)
        })
        .collect()
}

fn versions(state: &State, id: &str) -> Option<(String, Vec<Value>)> {
    let rec = state.live(id)?;
    if rec.kind == "variant" {
        return None;
    }
    let draft_id = if rec.is_draft() { id.to_string() } else { rec.parent.clone() };
    let draft = state.live(&draft_id)?;
    let mut records: Vec<(String, Map<String, Value>)> = vec![(draft_id.clone(), whole(draft))];
    for (other_id, other) in state.in_order() {
        if other.kind == "final" && other.parent == draft_id && !other.gone {
            records.push((other_id.clone(), whole(other)));
        }
    }
    let place: HashMap<String, usize> = records.iter().enumerate().map(|(index, (one, _))| (one.clone(), index)).collect();
    let empty = Map::new();
    let mut listed = Vec::new();
    for (index, (entry_id, entry)) in records.iter().enumerate() {
        let params = entry.get("params").and_then(Value::as_object).unwrap_or(&empty);
        let (mut made, mut tool, mut look, mut source) = ("draft", String::new(), String::new(), String::new());
        let mut finish: Option<Map<String, Value>> = None;
        if index > 0 {
            let graded = params.get("adjust").and_then(Value::as_object).cloned().unwrap_or_default();
            let before = |named: &str| place.get(named).is_some_and(|at| *at < index);
            let mut named = text_or_empty(entry.get("from"));
            if !before(&named) {
                named = text_or_empty(graded.get("from"));
                if !before(&named) {
                    named = records[index - 1].0.clone();
                }
            }
            source = named;
        }
        let was = entry.get("restored").and_then(Value::as_object);
        if let Some(was) = was {
            // An older version put on top again: what it was made by then.
            made = ["finished", "fixed", "adjusted", "lettered"].into_iter().find(|one| was.get("made").and_then(Value::as_str) == Some(*one)).unwrap_or("draft");
            (tool, look) = (text_or_empty(was.get("tool")), text_or_empty(was.get("look")));
            if made == "finished" {
                finish = Some(params.get("finish").and_then(Value::as_object).cloned().unwrap_or_default());
            }
        } else if index > 0 {
            let graded = params.get("adjust").and_then(Value::as_object).cloned().unwrap_or_default();
            let fixed = params.get("fixed");
            let marks = own_marks(params, Some(records[place[&source]].1.get("params").and_then(Value::as_object).unwrap_or(&empty)));
            if let Some(mark) = marks.last() {
                made = "fixed";
                tool = mark.to_string();
            } else if fixed == Some(&Value::String(LETTERED.into())) {
                made = "lettered";
            } else if fixed == Some(&Value::String(ADJUSTED.into())) {
                made = "adjusted";
                look = text_or_empty(graded.get("look"));
            } else if truthy(fixed) {
                made = "fixed";
                tool = py_str(fixed.unwrap());
            } else {
                let given = params.get("finish").and_then(Value::as_object).cloned().unwrap_or_default();
                made = "finished";
                tool = if truthy(given.get("enlarge_only")) { "enlarge".into() } else { String::new() };
                finish = Some(given);
            }
        }
        let mut version = json!({"id": entry_id, "kind": if index == 0 { "draft" } else { "final" }, "made": made, "tool": tool,
                                 "look": look, "width": entry.get("width").cloned().unwrap_or(Value::Null),
                                 "height": entry.get("height").cloned().unwrap_or(Value::Null), "from": source});
        if let Some(finish) = finish {
            version["finish"] = Value::Object(finish);
        }
        if let Some(took) = entry.get("took") {
            version["took"] = took.clone();
        }
        if was.is_some() {
            version["again"] = json!(true);
        }
        listed.push(version);
    }
    Some((draft_id, listed))
}

// ------------------------------------------------------------------ search

struct Query {
    words: String,
    card: Option<(String, String)>,
    model: String,
    /// Any of these, by the file's name in lower case: a family is asked for by its checkpoints.
    models: Option<HashSet<String>>,
    lora: String,
    since: Option<f64>,
    until: Option<f64>,
    mark: String,
    /// "", "portrait", "landscape" or "square".
    shape: String,
    source: String,
    /// "", "draft", "finished" (hires fix) or "fixed" (a later version by another tool).
    stage: String,
    seed: String,
    /// A setting and its value as Statistics shows it: size, sampler, scheduler, steps, cfg, time (of the day).
    settings: Vec<(&'static str, String)>,
    /// newest, oldest, model, resolution, size (of the file) or edited (the newest version).
    sort: String,
    /// Only the ids of all that match, for an export of the whole search.
    ids: bool,
    offset: i64,
    limit: i64,
}

/// The text of a query's field when it is one of `known`, else "".
fn one_of(query: &Map<String, Value>, key: &str, known: &[&str]) -> String {
    query.get(key).and_then(Value::as_str).filter(|text| known.contains(text)).unwrap_or("").to_string()
}

fn number_of(value: Option<&Value>) -> Option<f64> {
    let number = match value? {
        Value::Number(number) => number.as_f64()?,
        Value::Bool(one) => f64::from(u8::from(*one)),
        Value::String(text) => text.trim().replace('_', "").parse::<f64>().ok()?,
        _ => return None,
    };
    (number > 0.0).then_some(number)
}

/// Python's int(value or default): None when int() would fail.
fn whole_of(value: Option<&Value>, default: i64) -> Option<i64> {
    if !truthy(value) {
        return Some(default);
    }
    match value? {
        Value::Number(number) => number.as_i64().or_else(|| number.as_f64().filter(|one| one.is_finite()).map(|one| one.trunc() as i64)),
        Value::Bool(one) => Some(i64::from(*one)),
        Value::String(text) => text.trim().replace('_', "").parse::<i64>().ok(),
        _ => None,
    }
}

fn clean(query: &Map<String, Value>) -> Query {
    let card = query.get("card").and_then(Value::as_object).filter(|card| truthy(card.get("name")));
    Query {
        words: text_or_empty(query.get("words")).trim().chars().take(500).collect(),
        card: card.map(|card| (text_or_empty(card.get("source")), text_or_empty(card.get("name")))),
        model: if truthy(query.get("model")) { model_file(&py_str(&query["model"])) } else { String::new() },
        models: match query.get("models") {
            Some(Value::Array(names)) => Some(names.iter().map(|name| model_file(&py_str(name)).to_lowercase()).collect()),
            // In an address: one name a line.
            Some(Value::String(names)) if !names.is_empty() => Some(names.lines().map(|name| model_file(name).to_lowercase()).collect()),
            _ => None,
        },
        lora: text_or_empty(query.get("lora")).trim().to_string(),
        since: number_of(query.get("since")),
        until: number_of(query.get("until")),
        mark: match query.get("mark") {
            Some(Value::String(mark)) if ["", "picked", "rejected", "unmarked"].contains(&mark.as_str()) => mark.clone(),
            _ => String::new(),
        },
        shape: one_of(query, "shape", &["portrait", "landscape", "square"]),
        source: one_of(query, "source", &[&SOURCES[..], &[HERE]].concat()),
        stage: one_of(query, "stage", &["draft", "finished", "fixed"]),
        seed: text_or_empty(query.get("seed")).trim().to_string(),
        settings: ["size", "sampler", "scheduler", "steps", "cfg", "time"]
            .into_iter()
            .filter_map(|key| query.get(key).filter(|value| !value.is_null()).map(|value| (key, py_str(value))))
            .filter(|(_, value)| !value.is_empty())
            .collect(),
        sort: one_of(query, "sort", &["newest", "oldest", "model", "resolution", "size", "edited"]),
        ids: query.get("ids") == Some(&Value::Bool(true)),
        offset: whole_of(query.get("offset"), 0).unwrap_or(0).max(0),
        limit: whole_of(query.get("limit"), PAGE).map_or(PAGE, |limit| limit.clamp(1, MOST)),
    }
}

/// The ids whose words answer to those of the query, by the trigram index for the parts of three
/// letters or more, then checked one by one.
fn worded(db: &Connection, words: &Words) -> Result<HashSet<String>, Trouble> {
    let indexed = words.trigrams();
    let rows: Vec<(String, String)> = if indexed.is_empty() {
        let mut query = db.prepare("SELECT r.id, t.words FROM records_text t JOIN records r ON r.rowid = t.rowid")?;
        let rows = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect::<Result<_, _>>()?
    } else {
        let mut query = db.prepare("SELECT r.id, t.words FROM records_text t JOIN records r ON r.rowid = t.rowid WHERE records_text MATCH ?1")?;
        let rows = query.query_map([indexed], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect::<Result<_, _>>()?
    };
    Ok(rows
        .into_iter()
        .filter(|(_, text)| words.all_in(&plain(text)))
        .map(|(id, _)| id)
        .collect())
}

type Names = HashMap<String, HashMap<String, String>>;

/// When a picture was made, by the clock of this computer; None when its record does not say.
fn made_at(rec: &Rec) -> Option<chrono::DateTime<chrono::Local>> {
    let made = Some(rec.created).filter(|made| *made > 0.0)?;
    Some(chrono::DateTime::from_timestamp(made as i64, 0)?.with_timezone(&chrono::Local))
}

/// The time of day as Statistics and the Library name it, six hours each.
fn part_of_day(at: &chrono::DateTime<chrono::Local>) -> &'static str {
    ["night", "morning", "day", "evening"][chrono::Timelike::hour(at) as usize / 6]
}

/// A setting of a picture as Statistics shows it: the checkpoint by its file, a sampler and a
/// schedule by the names the host gave them, anything else as it is; None when it has none.
fn setting_shown(rec: &Rec, key: &str, names: &Names) -> Option<Value> {
    let value = match key {
        "size" => return Some(json!(rec.size)),
        "time" => return made_at(rec).map(|at| json!(part_of_day(&at))),
        "model" => rec.model.as_ref()?,
        "sampler" => rec.settings[0].as_ref()?,
        "scheduler" => rec.settings[1].as_ref()?,
        "steps" => rec.settings[2].as_ref()?,
        _ => rec.settings[3].as_ref()?,
    };
    if value.is_null() || value == &Value::String(String::new()) {
        return None;
    }
    Some(match value {
        _ if key == "model" => Value::String(model_file(&py_str(value))),
        Value::String(text) => Value::String(names.get(key).and_then(|table| table.get(text)).cloned().unwrap_or_else(|| text.clone())),
        _ => value.clone(),
    })
}

/// Numbers by their worth (5 is 5.0), text by itself.
fn same_setting(value: &Value, wanted: &str) -> bool {
    match (value.as_f64(), wanted.trim().parse::<f64>()) {
        (Some(one), Ok(other)) => one == other,
        _ => py_str(value) == wanted,
    }
}

fn matches(rec: &Rec, query: &Query, worded: Option<&HashSet<String>>, id: &str, names: &Names) -> bool {
    if worded.is_some_and(|ids| !ids.contains(id)) {
        return false;
    }
    if let Some(card) = &query.card {
        if !rec.cards.contains(card) {
            return false;
        }
    }
    if !query.model.is_empty() {
        let own = rec.model.as_ref().filter(|model| truthy(Some(model))).map(py_str).unwrap_or_default();
        if model_file(&own).to_lowercase() != query.model.to_lowercase() {
            return false;
        }
    }
    if let Some(models) = &query.models {
        let own = rec.model.as_ref().filter(|model| truthy(Some(model))).map(py_str).unwrap_or_default();
        if own.is_empty() || !models.contains(&model_file(&own).to_lowercase()) {
            return false;
        }
    }
    if !query.lora.is_empty() && !rec.loras.iter().any(|name| name.to_lowercase() == query.lora.to_lowercase()) {
        return false;
    }
    if query.since.is_some_and(|since| rec.created < since) || query.until.is_some_and(|until| rec.created >= until) {
        return false;
    }
    let shape = if rec.width > rec.height { "landscape" } else if rec.width < rec.height { "portrait" } else { "square" };
    if (!query.shape.is_empty() && query.shape != shape) || (!query.source.is_empty() && if query.source == HERE { rec.imported } else { query.source != rec.source }) || (!query.seed.is_empty() && query.seed != rec.seed) {
        return false;
    }
    if !query.settings.iter().all(|(key, wanted)| setting_shown(rec, key, names).is_some_and(|value| same_setting(&value, wanted))) {
        return false;
    }
    match query.mark.as_str() {
        "picked" => rec.chosen,
        "rejected" => rec.rejected,
        "unmarked" => !(rec.chosen || rec.rejected),
        _ => true,
    }
}

/// The size of every picture's file, from the list of the folder: asked of each file by itself, 50 000 held
/// the library for a second and a half.
fn sizes_of(folder: &Path) -> HashMap<String, u64> {
    let entries = std::fs::read_dir(folder.join("images")).into_iter().flatten().flatten();
    entries.filter_map(|entry| Some((entry.file_name().to_str()?.strip_suffix(".png").filter(|id| !id.contains('.'))?.to_string(), entry.metadata().ok()?.len()))).collect()
}

fn search(state: &State, sizes: &HashMap<String, u64>, given: &Map<String, Value>, titles: &Titles, names: &Names) -> Result<Value, Trouble> {
    let query = clean(given);
    // Pictures only: films, sounds and meshes are not searched (Works.answer_library_search).
    let of_pictures = || state.in_order().filter(|(_, rec)| rec.medium == "picture");
    let mut finals: HashMap<&str, &str> = HashMap::new();
    // What was made of each draft: its versions still there, and when the newest was.
    let mut made: HashMap<&str, (Vec<&str>, f64, bool, bool)> = HashMap::new();
    for (id, rec) in of_pictures() {
        if rec.kind != "final" || rec.parent.is_empty() || rec.gone {
            continue;
        }
        finals.insert(rec.parent.as_str(), id.as_str());
        let one = made.entry(rec.parent.as_str()).or_default();
        one.0.push(id.as_str());
        one.1 = one.1.max(rec.created);
        if let Some(params) = rec.params() {
            let fixed = truthy(params.get("fixed")) || FIX_MARKS.iter().any(|mark| params.contains_key(*mark));
            one.2 |= !fixed || truthy(params.get("finish")); // a version made after hires fix still carries it
            one.3 |= fixed;
        }
    }
    let worded = if Words::of(&query.words).is_empty() {
        None
    } else {
        // In the other keyboard layout, when as they stand no picture has them.
        let found = std::cell::RefCell::new(Ok(HashSet::new()));
        Words::met(&query.words, |words| {
            let now = worded(state.db(), words);
            let any = !matches!(&now, Ok(ids) if ids.is_empty());
            *found.borrow_mut() = now;
            any
        });
        Some(found.into_inner()?)
    };
    let mut found: Vec<(&String, &Rec)> = Vec::new();
    let mut gone = 0;
    for (id, rec) in of_pictures().filter(|(_, rec)| rec.is_draft()) {
        if !matches(rec, &query, worded.as_ref(), id, names) {
            continue;
        }
        let (finished, fixed) = made.get(id.as_str()).map_or((false, false), |one| (one.2, one.3));
        if match query.stage.as_str() {
            "draft" => finished || fixed,
            "finished" => !finished,
            "fixed" => !fixed,
            _ => false,
        } {
            continue;
        }
        if rec.gone {
            gone += usize::from(!rec.binned);
        } else {
            found.push((id, rec));
        }
    }
    found.sort_by(|a, b| b.1.created.total_cmp(&a.1.created));
    match query.sort.as_str() {
        "oldest" => found.reverse(),
        "model" => found.sort_by_cached_key(|(_, rec)| rec.model.as_ref().map(|model| model_file(&py_str(model)).to_lowercase()).unwrap_or_default()),
        "resolution" => found.sort_by(|a, b| (b.1.width * b.1.height).total_cmp(&(a.1.width * a.1.height))),
        "size" => found.sort_by_key(|(id, _)| std::cmp::Reverse(sizes.get(id.as_str()).copied().unwrap_or(0))),
        "edited" => {
            let at = |one: &(&String, &Rec)| made.get(one.0.as_str()).map_or(one.1.created, |found| found.1.max(one.1.created));
            found.sort_by(|a, b| at(b).total_cmp(&at(a)));
        }
        _ => {}
    }
    let total = found.len();
    if query.ids {
        let ids: Vec<&str> = found.iter().map(|(id, _)| finals.get(id.as_str()).copied().unwrap_or(id)).collect();
        // `drafts`: the pictures themselves, in the same order; `imported` those brought in, by their place.
        let drafts: Vec<&String> = found.iter().map(|(id, _)| *id).collect();
        let imported: Vec<usize> = found.iter().enumerate().filter(|(_, (_, rec))| rec.imported).map(|(at, _)| at).collect();
        return Ok(json!({"ids": ids, "total": total, "drafts": drafts, "imported": imported}));
    }
    let pictures: Vec<Value> = found
        .iter()
        .skip(query.offset as usize)
        .take(query.limit as usize)
        .map(|(id, rec)| {
            let mut record = whole(rec);
            let final_id = finals.get(id.as_str()).copied().unwrap_or("");
            record.insert("final".into(), Value::String(final_id.into()));
            record.insert("made".into(), json!(made.get(id.as_str()).map(|one| one.0.clone()).unwrap_or_default()));
            Value::Object(record)
        })
        .collect();
    let mut last = state.choices.borrow_mut();
    if !last.as_ref().is_some_and(|was| was.rev == state.rev && (std::sync::Arc::ptr_eq(&was.titles, titles) || was.titles.is_empty() && titles.is_empty()) && was.names == *names) {
        let kept: Vec<&Rec> = of_pictures().map(|(_, rec)| rec).filter(|rec| rec.is_draft() && !rec.gone).collect();
        #[cfg(test)]
        COUNTED.with(|times| times.set(times.get() + 1));
        *last = Some(Choices { rev: state.rev, titles: titles.clone(), names: names.clone(), counted: choices(&kept, titles, names) });
    }
    let counted = last.as_ref().map(|one| one.counted.clone());
    Ok(json!({"pictures": pictures, "total": total, "gone": gone, "offset": query.offset, "choices": counted}))
}

#[cfg(test)]
thread_local! {
    /// How often the choices of the filters were counted.
    static COUNTED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Counts in the order first met, then the most first (a stable sort, as Python's).
struct Counted<K> {
    keys: Vec<K>,
    counts: HashMap<K, (String, usize)>,
}

impl<K: std::hash::Hash + Eq + Clone> Counted<K> {
    fn new() -> Self {
        Counted { keys: Vec::new(), counts: HashMap::new() }
    }

    fn add(&mut self, key: K, shown: &str) {
        let entry = self.counts.entry(key.clone()).or_insert_with(|| {
            self.keys.push(key);
            (shown.to_string(), 0)
        });
        entry.1 += 1;
    }

    fn ranked(&self, by: impl Fn(&K, &str) -> String) -> Vec<(K, String, usize)> {
        let mut rows: Vec<(K, String, usize)> = self.keys.iter().map(|key| (key.clone(), self.counts[key].0.clone(), self.counts[key].1)).collect();
        rows.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| by(&a.0, &a.1).cmp(&by(&b.0, &b.1))));
        rows
    }
}

/// The values of a setting among the pictures, the most first, as a filter lists them.
fn values_of(records: &[&Rec], key: &str, names: &Names) -> Vec<Value> {
    let mut counted: Counted<String> = Counted::new();
    for rec in records {
        if let Some(value) = setting_shown(rec, key, names) {
            let text = py_str(&value);
            counted.add(text.clone(), &text);
        }
    }
    counted.ranked(|name, _| name.to_lowercase()).into_iter().map(|(name, _, count)| json!({"name": name, "count": count})).collect()
}

fn choices(records: &[&Rec], titles: &HashMap<(String, String), std::sync::Arc<Known>>, names: &Names) -> Value {
    let mut models: Counted<String> = Counted::new();
    let mut loras: Counted<String> = Counted::new();
    let mut cards: Counted<(String, String)> = Counted::new();
    let (mut first, mut last): (Option<f64>, Option<f64>) = (None, None);
    for rec in records {
        if let Some(model) = rec.model.as_ref().filter(|model| truthy(Some(model))) {
            let name = model_file(&py_str(model));
            models.add(name.clone(), &name);
        }
        for name in &rec.loras {
            loras.add(name.to_lowercase(), name);
        }
        for key in &rec.cards {
            cards.add(key.clone(), "");
        }
        if rec.created != 0.0 {
            first = Some(first.map_or(rec.created, |one| one.min(rec.created)));
            last = Some(last.map_or(rec.created, |one| one.max(rec.created)));
        }
    }
    let models: Vec<Value> = models.ranked(|name, _| name.to_lowercase()).into_iter().map(|(name, _, count)| json!({"name": name, "count": count})).collect();
    let loras: Vec<Value> = loras.ranked(|_, shown| shown.to_lowercase()).into_iter().map(|(_, name, count)| json!({"name": name, "count": count})).collect();
    let cards: Vec<Value> = cards
        .ranked(|key, _| key.1.to_lowercase())
        .into_iter()
        .map(|((source, name), _, count)| {
            let known = titles.get(&(source.clone(), name.clone()));
            let title = known.map(|one| one.title.clone()).filter(|one| !one.is_empty()).unwrap_or_else(|| name.clone());
            let category = known.map(|one| one.category.clone()).unwrap_or_default();
            json!({"source": source, "name": name, "title": title, "category": category, "count": count})
        })
        .collect();
    let sources: Vec<Value> = SOURCES
        .iter()
        .map(|source| json!({"name": source, "count": records.iter().filter(|rec| rec.source == *source).count()}))
        .filter(|one| one["count"] != 0)
        .collect();
    json!({"models": models, "loras": loras, "cards": cards, "first": first, "last": last, "sources": sources,
           "sizes": values_of(records, "size", names), "samplers": values_of(records, "sampler", names)})
}

// ------------------------------------------------------------------ statistics

/// A setting's value as a key of a Python dict: numbers and booleans by their worth (5 and 5.0
/// and True == 1 are one key), text by itself, anything else by its JSON.
#[derive(Clone, PartialEq, Eq, Hash)]
enum Key {
    Number(u64),
    Text(String),
    Other(String),
}

fn key_of(value: &Value) -> Key {
    match value {
        Value::Number(number) => Key::Number(normal(number.as_f64().unwrap_or(0.0))),
        Value::Bool(one) => Key::Number(normal(f64::from(u8::from(*one)))),
        Value::String(text) => Key::Text(text.clone()),
        other => Key::Other(other.to_string()),
    }
}

fn normal(number: f64) -> u64 {
    if number == 0.0 { 0f64.to_bits() } else { number.to_bits() }
}

fn names(folder: &Path) -> HashMap<String, HashMap<String, String>> {
    let mut kept = HashMap::new();
    let Ok(raw) = std::fs::read_to_string(folder.join("names.json")) else { return kept };
    let Ok(Value::Object(read)) = serde_json::from_str::<Value>(&raw) else { return kept };
    for key in ["sampler", "scheduler"] {
        if let Some(Value::Object(table)) = read.get(key) {
            kept.insert(key.to_string(), table.iter().map(|(name, label)| (name.clone(), py_str(label))).collect());
        }
    }
    kept
}

/// Rows counted by key, the keys in the order first met.
type Tally<K> = (Vec<K>, HashMap<K, Row>);

#[derive(Clone)]
struct Row {
    shown: Map<String, Value>,
    made: u64,
    picked: u64,
    rejected: u64,
}

fn count_into<K: std::hash::Hash + Eq + Clone>(rows: &mut (Vec<K>, HashMap<K, Row>), key: K, shown: Map<String, Value>, rec: &Rec) {
    let row = rows.1.entry(key.clone()).or_insert_with(|| {
        rows.0.push(key);
        Row { shown, made: 0, picked: 0, rejected: 0 }
    });
    row.made += 1;
    row.picked += u64::from(rec.chosen);
    row.rejected += u64::from(rec.rejected);
}

fn ranked<K: std::hash::Hash + Eq + Clone>(rows: &(Vec<K>, HashMap<K, Row>)) -> Vec<Value> {
    let mut listed: Vec<Row> = rows.0.iter().map(|key| rows.1[key].clone()).collect();
    let name = |row: &Row| {
        let title = row.shown.get("title").filter(|title| truthy(Some(title)));
        title.or_else(|| row.shown.get("value")).map(py_str).unwrap_or_else(|| "None".into()).to_lowercase()
    };
    listed.sort_by(|a, b| b.picked.cmp(&a.picked).then(b.made.cmp(&a.made)).then_with(|| name(a).cmp(&name(b))));
    listed
        .into_iter()
        .map(|row| {
            let mut shown = row.shown;
            shown.insert("made".into(), json!(row.made));
            shown.insert("picked".into(), json!(row.picked));
            shown.insert("rejected".into(), json!(row.rejected));
            Value::Object(shown)
        })
        .collect()
}

fn statistics(state: &State, titles: &HashMap<(String, String), std::sync::Arc<Known>>, names: &Names, query: &Query) -> Value {
    let every: Vec<&Rec> = state.in_order().map(|(_, rec)| rec).filter(|rec| rec.is_draft() && !rec.imported && rec.medium == "picture").collect();
    let drafts: Vec<&Rec> = every.iter().copied().filter(|rec| matches(rec, query, None, "", names)).collect();
    let mut cards: Tally<(String, String)> = (Vec::new(), HashMap::new());
    let keys = ["model", "sampler", "scheduler", "steps", "cfg", "size", "time"];
    let mut loras: Tally<String> = (Vec::new(), HashMap::new());
    let mut days: std::collections::BTreeMap<chrono::NaiveDate, [u64; 3]> = std::collections::BTreeMap::new();
    let mut settings: Vec<(Vec<Key>, HashMap<Key, Row>)> = keys.iter().map(|_| (Vec::new(), HashMap::new())).collect();
    for rec in &drafts {
        for key in &rec.cards {
            let (category, title) = match titles.get(key) {
                Some(known) => (known.category.clone(), if known.title.is_empty() { key.1.clone() } else { known.title.clone() }),
                None if key.1.contains('_') || key.1.contains('-') => cards::category(&key.1, "", ""),
                None => (String::new(), key.1.clone()),
            };
            let title = if title.is_empty() { key.1.clone() } else { title };
            let mut shown = Map::new();
            shown.insert("source".into(), json!(key.0));
            shown.insert("name".into(), json!(key.1));
            shown.insert("title".into(), json!(title));
            shown.insert("category".into(), json!(category));
            count_into(&mut cards, key.clone(), shown, rec);
        }
        for (at, key) in keys.iter().enumerate() {
            let Some(value) = setting_shown(rec, key, names) else { continue };
            let mut shown = Map::new();
            shown.insert("value".into(), value.clone());
            count_into(&mut settings[at], key_of(&value), shown, rec);
        }
        // By the name alone and any case, as the Library finds them.
        for name in &rec.loras {
            count_into(&mut loras, name.to_lowercase(), Map::from_iter([("value".to_string(), json!(name))]), rec);
        }
        if let Some(at) = made_at(rec) {
            let day = days.entry(at.date_naive()).or_default();
            day[0] += 1;
            day[1] += u64::from(rec.chosen);
            day[2] += u64::from(rec.rejected);
        }
    }
    let mut by_key = Map::new();
    for (at, key) in keys.iter().enumerate() {
        by_key.insert(key.to_string(), Value::Array(ranked(&settings[at])));
    }
    by_key.insert("lora".to_string(), Value::Array(ranked(&loras)));
    let days: Vec<Value> = days.iter().map(|(day, [made, picked, rejected])| json!({"day": day.to_string(), "made": made, "picked": picked, "rejected": rejected})).collect();
    json!({"pictures": drafts.len(), "picked": drafts.iter().filter(|rec| rec.chosen).count(),
           "rejected": drafts.iter().filter(|rec| rec.rejected).count(), "cards": ranked(&cards), "settings": by_key,
           "days": days, "last": last_picked(state, query, names),
           "all": {"pictures": every.len(), "models": values_of(&every, "model", names),
                   "sources": SOURCES.iter().filter(|source| every.iter().any(|rec| rec.source == **source)).collect::<Vec<_>>()}})
}

/// How many of the last picked pictures Statistics shows.
const LAST: usize = 8;

/// The newest picked pictures still there, each with its newest version (`final`) and its words.
fn last_picked(state: &State, query: &Query, names: &Names) -> Vec<Value> {
    let mut found: Vec<(&String, &Rec)> = state
        .in_order()
        .filter(|(_, rec)| rec.chosen && !rec.gone && rec.is_draft() && !rec.imported && rec.medium == "picture" && matches(rec, query, None, "", names))
        .collect();
    found.sort_by(|a, b| b.1.created.total_cmp(&a.1.created));
    found.truncate(LAST);
    let mut finals: HashMap<&str, &str> = HashMap::new();
    for (id, rec) in state.in_order() {
        if rec.kind == "final" && !rec.gone && found.iter().any(|(draft, _)| **draft == rec.parent) {
            finals.insert(rec.parent.as_str(), id.as_str());
        }
    }
    let said = |rec: &Rec| text_or_empty(rec.params().and_then(|params| params.get("prompt"))).chars().take(200).collect::<String>();
    found.iter().map(|(id, rec)| json!({"id": id, "final": finals.get(id.as_str()).copied().unwrap_or(""), "prompt": said(rec)})).collect()
}

fn plain_path(path: &Path) -> PathBuf {
    let path = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => path,
    }
}

/// What the data folder holds, counted now (Works.disk): the pictures (full files counted,
/// thumbnails only in the size), the folder, how many drafts were thrown away.
fn disk(folder: &Path, code: &Path, gone: usize) -> Value {
    let (mut files, mut size) = (0u64, 0u64);
    for place in [folder.join("images"), folder.join("references")] {
        let Ok(entries) = std::fs::read_dir(&place) else { continue };
        for entry in entries.flatten() {
            let lower = entry.file_name().to_string_lossy().to_lowercase();
            if !(lower.ends_with(".png") || lower.ends_with(".jpg")) {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            size += meta.len();
            if lower.ends_with(".png") {
                files += 1;
            }
        }
    }
    let real = plain_path(folder);
    let inside = real.starts_with(plain_path(code)) && real != plain_path(code);
    json!({"files": files, "bytes": size, "folder": real.to_string_lossy(), "gone": gone, "keep": crate::storage::kept_number(folder),
           "inside": inside, "open": true})
}

// ------------------------------------------------------------------ tests of its own

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_are_written_as_python_writes_them() {
        assert_eq!(py_str(&json!(5)), "5");
        assert_eq!(py_str(&json!(5.0)), "5.0");
        assert_eq!(py_str(&json!(0.1)), "0.1");
        assert_eq!(py_str(&json!(1e16)), "1e+16");
        assert_eq!(py_str(&json!(1.5e-7)), "1.5e-07");
        assert_eq!(py_str(&json!(null)), "None");
        assert_eq!(py_str(&json!(true)), "True");
        assert!(truthy(Some(&json!(0.5))) && !truthy(Some(&json!(0))) && !truthy(Some(&json!([]))) && !truthy(Some(&json!(""))));
        assert_eq!(model_file(r"sd\nyx.safetensors [0123abcd]"), "nyx.safetensors");
        assert_eq!(model_file("a/b/c.ckpt"), "c.ckpt");
        assert_eq!(model_file("x [notahash]"), "x [notahash]");
        assert_eq!(loras_of(Some(&json!("<lora:Style One:0.8>, <LORA:style one:1>, <lora:a\\b\\Detail:1> <lora: :1>"))), ["Style One", "Detail"]);
        assert!(loras_of(Some(&json!(5))).is_empty());
    }

    #[test]
    fn a_query_is_cleaned_as_the_engine_cleans_it() {
        let query = |given: Value| clean(given.as_object().unwrap());
        let one = query(json!({"words": "  a b  ", "offset": "7", "limit": 999, "mark": "picked", "since": "12", "until": -1}));
        assert_eq!((one.words.as_str(), one.offset, one.limit, one.mark.as_str(), one.since, one.until), ("a b", 7, MOST, "picked", Some(12.0), None));
        let two = query(json!({"offset": "x", "limit": 0, "mark": "everything", "card": {"source": 1}, "since": true}));
        assert_eq!((two.offset, two.limit, two.mark.as_str(), two.card.is_none(), two.since), (0, PAGE, "", true, Some(1.0)));
        let three = query(json!({"offset": -5, "limit": "3", "model": "sd\\m.safetensors [ab12]", "words": "x".repeat(600)}));
        assert_eq!((three.offset, three.limit, three.model.as_str(), three.words.chars().count()), (0, 3, "m.safetensors", 500));
        assert_eq!(query(json!({"limit": 2.9})).limit, 2);
    }

    #[test]
    fn no_database_or_an_old_one_is_not_open_yet() {
        let folder = crate::tests::scratch("closed");
        let library = Library::new(folder.clone());
        assert!(matches!(library.answer_library(), Err(Trouble::NotOpen)));
        let db = Connection::open(folder.join("library.db")).unwrap();
        db.execute_batch("CREATE TABLE records (id TEXT PRIMARY KEY, seq INTEGER, body TEXT);").unwrap();
        drop(db);
        assert!(matches!(library.answer_library(), Err(Trouble::NotOpen)), "version 1: the engine brings it up");
        // [LIB-006] One of a newer version is not read as if it were this one's.
        let db = Connection::open(folder.join("library.db")).unwrap();
        db.execute_batch("PRAGMA user_version = 3").unwrap();
        drop(db);
        assert!(matches!(library.answer_library(), Err(Trouble::Newer)));
        assert!(is_newer(&folder) && !is_newer(&folder.join("elsewhere")));
        std::fs::write(folder.join("library.db"), b"not a database at all, not at all").unwrap();
        assert!(!is_newer(&folder));
        assert!(library.answer_library().is_err());
        let _ = std::fs::remove_dir_all(folder);
    }
}
