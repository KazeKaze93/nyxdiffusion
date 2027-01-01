//! Pipelines: the picked drafts of one batch taken through Hires fix, a preset of Adjust and export,
//! one picture after another.
//!
//! `runs.db` of the data folder is the ledger: what was asked for, each picture, each try of each step
//! with what came of it, each file. A try is written down before it begins, under a mark of its own that
//! the version made by it carries in the library (`Library::marked`), and a file is written down before
//! it gets its name. So after a crash what is there already is recognised and not made twice. After a
//! start nothing goes on by itself: the run is `cut` until the user says go on.
//!
//! A batch has one run at a time: more of its pictures join it, `again` begins another one. What the run
//! needs of the program (the library, the job line, the export) it asks a `World` for, so that the tests
//! can give it one of their own. No call to the World is made while the ledger is held: the library asks
//! the ledger which drafts it needs (`needed`).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::watching::Stands;

pub const FILE: &str = "runs.db";
/// Seconds between two looks while something goes on, and while nothing does.
pub const SOON: f64 = 0.25;
pub const LATER: f64 = 1.0;
/// Free bytes that always stay on a disk.
pub const ROOM: u64 = 500 * 1024 * 1024;
/// Runs that ended and are remembered, and of them those the page is told of.
const KEEP: usize = 200;
const TOLD: usize = 40;

pub const HIRES: &str = "hires";
pub const ADJUST: &str = "adjust";
pub const EXPORT: &str = "export";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Hires {
    pub on: bool,
    /// How, as Hires fix takes it (`request::clean_finish`).
    pub how: Value,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Preset {
    pub on: bool,
    pub look: String,
    /// The preset as it was when the run was asked for; null in a saved pipeline.
    pub stack: Value,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Out {
    pub on: bool,
    /// As an export takes them (`export::clean`).
    pub settings: Value,
    /// "": the library's `exports/<day>`.
    pub folder: String,
}

/// The steps, in their fixed order; each can be off.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Steps {
    pub hires: Hires,
    pub adjust: Preset,
    pub export: Out,
}

impl Steps {
    /// Whether what is made of a picture is the same with the other steps; the export may differ.
    pub fn same_picture(&self, other: &Steps) -> bool {
        let made = |steps: &Steps| (steps.hires.on.then(|| steps.hires.how.clone()), steps.adjust.on.then(|| steps.adjust.stack.clone()));
        made(self) == made(other)
    }

    pub fn nothing(&self) -> bool {
        !(self.hires.on || self.adjust.on || self.export.on)
    }

    /// Whether Hires fix needs the checkpoint of the picture.
    pub fn needs_model(&self) -> bool {
        self.hires.on && self.hires.how.get("enlarge_only") != Some(&Value::Bool(true))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct File {
    pub name: String,
    pub folder: String,
    pub sha: String,
    pub size: u64,
    pub width: u32,
    pub height: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Item {
    /// The draft.
    pub id: String,
    /// Its number in the run, for the names of files.
    pub n: usize,
    /// Which of the run's `sets` it goes by.
    pub set: usize,
    /// waits, runs, ready, failed, skipped
    pub state: String,
    /// Not before this time: so long it can be taken back.
    pub hold: f64,
    /// Whether it was picked before it was asked for here.
    pub had: bool,
    /// What came of the steps: the versions made and the file.
    pub hires: String,
    pub adjust: String,
    pub file: Option<File>,
    /// The step begun and not known to have ended: its name, its mark, its job.
    pub stage: String,
    pub mark: String,
    pub job: String,
    pub why: String,
    pub began: f64,
    /// Seconds it took.
    pub took: f64,
    /// Given back once by an engine that stopped: a second time is a failure.
    pub dropped: bool,
}

impl Item {
    /// The step to do next, None when all are done.
    fn next(&self, steps: &Steps) -> Option<&'static str> {
        if steps.hires.on && self.hires.is_empty() {
            Some(HIRES)
        } else if steps.adjust.on && self.adjust.is_empty() {
            Some(ADJUST)
        } else if steps.export.on && self.file.is_none() {
            Some(EXPORT)
        } else {
            None
        }
    }

    /// The newest picture of it: the version made last here, else the draft.
    fn newest(&self) -> &str {
        [&self.adjust, &self.hires].into_iter().find(|id| !id.is_empty()).unwrap_or(&self.id)
    }

    fn end(&mut self, state: &str, why: &str, now: f64) {
        self.state = state.into();
        self.why = why.into();
        self.stage.clear();
        self.mark.clear();
        self.job.clear();
        self.took = if self.began > 0.0 { (now - self.began).max(0.0) } else { 0.0 };
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Run {
    pub id: String,
    pub sheet: String,
    /// The pipeline it was begun with.
    pub name: String,
    pub created: f64,
    /// trial: one picture is tried; look: the trial waits for the user's word; run; stopped; cut: the
    /// program was closed in the middle; ended; gone: taken back or replaced, and not shown.
    pub state: String,
    /// Why it stopped: disk, cancelled, ledger; "" when the user stopped it.
    pub why: String,
    /// The picture of the trial, until it is accepted.
    pub trial: String,
    /// Stop after the present picture.
    pub stop: bool,
    /// How many times these files were made.
    pub again: usize,
    pub sets: Vec<Steps>,
    pub items: Vec<Item>,
    /// The number the next picture gets.
    pub next: usize,
}

impl Run {
    fn live(&self) -> bool {
        matches!(self.state.as_str(), "run" | "trial" | "look")
    }

    fn open(&self) -> bool {
        !matches!(self.state.as_str(), "ended" | "gone")
    }

    fn any(&self, states: &[&str]) -> bool {
        self.items.iter().any(|item| states.contains(&item.state.as_str()))
    }

    /// How the run stands once a picture of it ended, or its waiting ones went.
    fn settle(&mut self) {
        let tried = self.items.iter().find(|item| item.id == self.trial).map(|item| item.state.clone());
        if self.state == "trial" || self.state == "look" {
            match tried.as_deref() {
                Some("waits" | "runs") => return,
                Some("ready") => {
                    self.state = "look".into();
                    return;
                }
                // The trial came to nothing: what else was asked for goes on.
                _ => {
                    self.trial.clear();
                    self.state = "run".into();
                }
            }
        }
        if self.state != "run" {
            return;
        }
        if !self.any(&["waits", "runs"]) {
            self.state = "ended".into();
            self.stop = false;
        } else if self.stop && !self.any(&["runs"]) {
            self.state = "stopped".into();
            self.stop = false;
        }
    }

    fn told(&self, now: f64) -> Value {
        let items: Vec<Value> = self
            .items
            .iter()
            .map(|item| {
                json!({"id": item.id, "set": item.set, "state": item.state, "stage": item.stage, "hold": (item.hold - now).max(0.0),
                       "why": item.why, "version": if item.newest() == item.id { "" } else { item.newest() }, "file": item.file, "took": item.took, "job": item.job})
            })
            .collect();
        json!({"id": self.id, "sheet": self.sheet, "name": self.name, "state": self.state, "why": self.why, "trial": self.trial,
               "stop": self.stop, "again": self.again, "sets": self.sets, "items": items})
    }
}

/// What a run is asked for with.
#[derive(Clone, Debug, Default)]
pub struct Ask {
    /// The same key gives the same run: an order sent twice is one order.
    pub key: String,
    pub sheet: String,
    /// The drafts, and whether each was picked before.
    pub pictures: Vec<(String, bool)>,
    pub steps: Steps,
    pub name: String,
    /// Seconds in which it can be taken back.
    pub hold: f64,
    /// One picture first: the rest is asked for when it is accepted.
    pub trial: bool,
    /// The files of the last run made once more, as a run of their own.
    pub again: bool,
}

/// What the run asks of the program.
pub trait World {
    /// Whether the engine can take a job now.
    fn engine(&self) -> bool;
    /// Why Hires fix cannot be made of a draft: it is gone, its checkpoint is not here.
    fn refused(&self, draft: &str, steps: &Steps) -> Result<(), String>;
    /// Hires fix of a draft into the line: the job's id.
    fn submit(&self, draft: &str, how: &Value, mark: &str) -> String;
    fn job(&self, id: &str) -> Stands;
    /// The version of a draft that carries this mark; an error while the library cannot say.
    fn marked(&self, draft: &str, mark: &str) -> Result<Option<String>, String>;
    /// The preset on a version of a draft, as a new version: its id.
    fn adjust(&self, draft: &str, source: &str, preset: &Preset, mark: &str) -> Result<String, String>;
    /// A version written as a file. `about`: told of the file and the one it is written to first,
    /// before it gets its name; on false nothing is written.
    fn export(&self, draft: &str, version: &str, out: &Out, n: usize, about: &dyn Fn(&File, &Path) -> bool) -> Result<File, String>;
    /// Bytes free on the disk of the library, and of the folder when there is one.
    fn room(&self, folder: Option<&str>) -> Option<u64>;
}

#[derive(Default)]
struct Kept {
    db: Option<Connection>,
    /// Oldest first.
    runs: Vec<Run>,
}

pub struct Runs {
    data: PathBuf,
    kept: Mutex<Kept>,
    /// The drafts and versions of runs that have not ended. By itself: the library asks for it while it
    /// is held.
    needed: Mutex<HashSet<String>>,
}

fn open(data: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(data.join(FILE))?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, sheet TEXT NOT NULL, created REAL NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS orders (key TEXT PRIMARY KEY, run TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS steps (mark TEXT PRIMARY KEY, run TEXT NOT NULL, picture TEXT NOT NULL, step TEXT NOT NULL, try INTEGER NOT NULL,
             state TEXT NOT NULL, job TEXT NOT NULL, result TEXT NOT NULL, why TEXT NOT NULL, began REAL NOT NULL, ended REAL NOT NULL);
         CREATE TABLE IF NOT EXISTS files (mark TEXT PRIMARY KEY, run TEXT NOT NULL, picture TEXT NOT NULL, state TEXT NOT NULL, part TEXT NOT NULL, body TEXT NOT NULL);",
    )?;
    Ok(db)
}

const NOT_KEPT: &str = "The run could not be written down: the disk may be full or the file is held by another program.";
const NO_RUN: &str = "That run is not here any more.";

fn lost(why: rusqlite::Error) -> String {
    eprintln!("The ledger of the pipelines was not written: {why}");
    NOT_KEPT.into()
}

impl Kept {
    fn db(&self) -> rusqlite::Result<&Connection> {
        self.db.as_ref().ok_or(rusqlite::Error::InvalidQuery)
    }

    /// The ledger, made when it is not there; one that cannot be read is put aside, never deleted.
    fn load(data: &Path) -> Kept {
        if !data.join(FILE).is_file() {
            return Kept::default();
        }
        let read = open(data).and_then(|db| {
            let bodies: Vec<String> = db.prepare("SELECT body FROM runs ORDER BY created, rowid")?.query_map([], |row| row.get(0))?.collect::<Result<_, _>>()?;
            Ok((db, bodies))
        });
        match read {
            Ok((db, bodies)) => Kept { db: Some(db), runs: bodies.iter().filter_map(|body| serde_json::from_str(body).ok()).collect() },
            Err(why) => {
                eprintln!("The ledger of the pipelines cannot be read and is put aside: {why}");
                let _ = std::fs::rename(data.join(FILE), data.join(format!("{FILE}.unreadable")));
                Kept::default()
            }
        }
    }

    fn save(&self, run: &Run) -> rusqlite::Result<()> {
        let body = serde_json::to_string(run).map_err(|_| rusqlite::Error::InvalidQuery)?;
        self.db()?.execute(
            "INSERT INTO runs (id, sheet, created, state, body) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(id) DO UPDATE SET state = excluded.state, body = excluded.body",
            params![run.id, run.sheet, run.created, run.state, body],
        )?;
        Ok(())
    }

    fn at(&self, id: &str) -> Option<usize> {
        self.runs.iter().position(|run| run.id == id && run.state != "gone")
    }

    /// The run a batch has now.
    fn of(&self, sheet: &str) -> Option<usize> {
        self.runs.iter().rposition(|run| run.sheet == sheet && run.state != "gone")
    }

    /// Ended ones beyond KEEP are forgotten, with what was written of them.
    fn forget(&mut self) {
        let mut over = self.runs.iter().filter(|run| !run.open()).count().saturating_sub(KEEP);
        let gone: Vec<String> = self.runs.iter().filter(|run| !run.open()).take(over).map(|run| run.id.clone()).collect();
        for id in &gone {
            let _ = self.db().and_then(|db| {
                for table in ["orders", "steps", "files"] {
                    db.execute(&format!("DELETE FROM {table} WHERE run = ?1"), [id])?;
                }
                db.execute("DELETE FROM runs WHERE id = ?1", [id])
            });
        }
        self.runs.retain(|run| {
            let old = over > 0 && !run.open();
            over -= usize::from(old);
            !old
        });
    }
}

/// How a step begun before a crash came out.
enum Came {
    Version(String),
    File(File),
    Nothing,
}

impl Runs {
    /// The runs as the ledger has them. What was going on is cut: it waits for the user.
    pub fn new(data: &Path) -> Runs {
        let mut kept = Kept::load(data);
        let mut changed = Vec::new();
        for run in kept.runs.iter_mut().filter(|run| run.live()) {
            if run.state == "look" && !run.any(&["waits", "runs"]) {
                continue;
            }
            run.state = "cut".into();
            run.stop = false;
            for item in run.items.iter_mut() {
                item.hold = 0.0;
                item.began = 0.0;
                item.job.clear();
                if item.state == "runs" {
                    item.state = "waits".into();
                }
            }
            changed.push(run.clone());
        }
        for run in &changed {
            if let Err(why) = kept.save(run) {
                lost(why);
            }
        }
        let runs = Runs { data: data.to_path_buf(), kept: Mutex::new(kept), needed: Mutex::default() };
        runs.tell_needed(&runs.kept());
        runs
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn tell_needed(&self, kept: &Kept) {
        let needed = kept.runs.iter().filter(|run| run.open()).flat_map(|run| &run.items).flat_map(|item| [&item.id, &item.hires, &item.adjust]).filter(|id| !id.is_empty()).cloned().collect();
        *self.needed.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = needed;
    }

    /// What the library must not clear away with its old batches.
    pub fn needed(&self) -> HashSet<String> {
        self.needed.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    /// A run changed and written down. A change that could not be written is taken back.
    fn change<T>(&self, id: &str, change: impl FnOnce(&mut Run) -> Result<T, String>) -> Result<T, String> {
        let mut kept = self.kept();
        let at = kept.at(id).ok_or(NO_RUN)?;
        let mut run = kept.runs[at].clone();
        let answer = change(&mut run)?;
        kept.save(&run).map_err(lost)?;
        kept.runs[at] = run;
        self.tell_needed(&kept);
        Ok(answer)
    }

    /// Whether a look is wanted at all, and whether soon.
    pub fn at_work(&self) -> bool {
        self.kept().runs.iter().any(|run| (run.live() && run.any(&["waits", "runs"])) || (run.state == "cut" && run.items.iter().any(|item| !item.mark.is_empty())))
    }

    /// Whether the next look may need the engine: then it is asked for what it has.
    pub fn wants_engine(&self) -> bool {
        self.kept().runs.iter().any(|run| run.live() && run.items.iter().any(|item| ["waits", "runs"].contains(&item.state.as_str()) && run.sets.get(item.set).is_some_and(|steps| steps.hires.on && item.hires.is_empty())))
    }

    /// The jobs in the engine's hands, to ask it how far they are.
    pub fn jobs(&self) -> Vec<String> {
        self.kept().runs.iter().filter(|run| run.live()).flat_map(|run| &run.items).filter(|item| !item.job.is_empty()).map(|item| item.job.clone()).collect()
    }

    /// The number the next picture of a batch gets, for the names shown before the start.
    pub fn next_number(&self, sheet: &str, again: bool) -> usize {
        let kept = self.kept();
        if again { 1 } else { kept.of(sheet).map_or(1, |at| kept.runs[at].next.max(1)) }
    }

    pub fn get(&self, id: &str) -> Option<Run> {
        let kept = self.kept();
        kept.at(id).map(|at| kept.runs[at].clone())
    }

    /// The run of a batch, and seconds a picture took the last time Hires fix was in it.
    pub fn told(&self, now: f64) -> Value {
        let kept = self.kept();
        let (mut seen, mut ended, mut told, mut pace) = (HashSet::new(), 0, Vec::new(), None);
        for run in kept.runs.iter().rev().filter(|run| run.state != "gone") {
            if pace.is_none() {
                pace = run.items.iter().rev().find(|item| item.state == "ready" && item.took > 0.0 && run.sets.get(item.set).is_some_and(|steps| steps.hires.on)).map(|item| item.took);
            }
            if !seen.insert(run.sheet.as_str()) || (!run.open() && ended >= TOLD) {
                continue;
            }
            ended += usize::from(!run.open());
            told.push(run.told(now));
        }
        json!({"runs": told, "pace": pace})
    }

    // -------------------------------------------------------------- what the user asks for

    /// Pictures of a batch asked for. The same key gives the run it began; pictures that wait or run
    /// already are not taken twice. Answers with the run's id.
    pub fn start(&self, ask: Ask, now: f64) -> Result<String, String> {
        let mut kept = self.kept();
        if kept.db.is_none() {
            kept.db = Some(open(&self.data).map_err(lost)?);
        }
        if !ask.key.is_empty() {
            let known: Option<String> = kept.db().and_then(|db| db.query_row("SELECT run FROM orders WHERE key = ?1", [&ask.key], |row| row.get(0)).optional()).map_err(lost)?;
            if let Some(run) = known {
                return Ok(run);
            }
        }
        let was = kept.of(&ask.sheet);
        if let Some(at) = was.filter(|_| ask.trial || ask.again) {
            // A trial that waits for its word is replaced by the next one; its version stays.
            if !matches!(kept.runs[at].state.as_str(), "ended" | "look") || kept.runs[at].any(&["waits", "runs"]) {
                return Err("This batch is being finished already. Wait for it or stop it first.".into());
            }
        }
        if was.is_some_and(|at| kept.runs[at].state == "trial") {
            return Err("A trial of this batch is being made. Look at it first, or cancel it.".into());
        }
        let fresh = Run { id: crate::new_id(), sheet: ask.sheet.clone(), created: now, state: "ended".into(), again: 1, next: 1, ..Run::default() };
        let mut run = match was {
            Some(at) if ask.again => Run { again: kept.runs[at].again + 1, ..fresh },
            Some(at) => kept.runs[at].clone(),
            None => fresh,
        };
        if run.state == "look" && ask.trial {
            let tried = std::mem::take(&mut run.trial);
            run.items.retain(|item| item.id != tried);
            run.state = "ended".into();
        }
        if run.state == "look" {
            // Others are ordered without a word about the trial: it is whole, it counts, and they go on.
            run.trial.clear();
            run.state = "ended".into();
        }
        let set = match run.sets.iter().position(|steps| *steps == ask.steps) {
            Some(set) => set,
            None => {
                run.sets.push(ask.steps);
                run.sets.len() - 1
            }
        };
        let mut pictures = ask.pictures;
        pictures.truncate(if ask.trial { 1 } else { usize::MAX });
        for (id, had) in pictures {
            if run.items.iter().any(|item| item.id == id && ["waits", "runs"].contains(&item.state.as_str())) {
                continue;
            }
            run.items.retain(|item| item.id != id);
            if ask.trial {
                run.trial = id.clone();
            }
            let hold = if ask.hold > 0.0 { now + ask.hold } else { 0.0 };
            run.items.push(Item { id, n: run.next, set, state: "waits".into(), hold, had, ..Item::default() });
            run.next += 1;
        }
        if run.items.is_empty() {
            return Err("Pick pictures of this batch first.".into());
        }
        run.name = ask.name;
        run.why.clear();
        if run.state == "ended" {
            run.state = if ask.trial { "trial" } else { "run" }.into();
        }
        run.settle();
        let id = run.id.clone();
        let written = (|| {
            let db = kept.db()?;
            let writing = db.unchecked_transaction()?;
            kept.save(&run)?;
            if !ask.key.is_empty() {
                db.execute("INSERT INTO orders (key, run) VALUES (?1, ?2)", params![ask.key, id])?;
            }
            writing.commit()
        })();
        written.map_err(lost)?;
        match was.filter(|at| kept.runs[*at].id == id) {
            Some(at) => kept.runs[at] = run,
            None => kept.runs.push(run),
        }
        kept.forget();
        self.tell_needed(&kept);
        Ok(id)
    }

    /// The trial is good: it counts, and the rest goes the same way. Another export is made of it
    /// without making the picture again; another Hires fix or preset needs a trial of its own.
    pub fn accept(&self, id: &str, steps: Steps, rest: Vec<(String, bool)>) -> Result<(), String> {
        self.change(id, |run| {
            if run.state != "look" {
                // Pressed twice: it was accepted already.
                return if run.trial.is_empty() { Ok(()) } else { Err("The trial is not ready yet.".into()) };
            }
            let tried = run.trial.clone();
            let item = run.items.iter_mut().find(|item| item.id == tried).ok_or(NO_RUN)?;
            let was = run.sets.get(item.set).cloned().unwrap_or_default();
            if !was.same_picture(&steps) {
                return Err("Hires fix or the preset is another one now: try it on one picture again.".into());
            }
            if was != steps {
                run.sets.push(steps.clone());
                item.set = run.sets.len() - 1;
                if steps.export.on && was.export != steps.export {
                    item.file = None;
                    item.began = 0.0;
                    item.state = "waits".into();
                }
            }
            let set = item.set;
            for (id, had) in rest {
                if run.items.iter().any(|item| item.id == id && item.state != "failed" && item.state != "skipped") {
                    continue;
                }
                run.items.retain(|item| item.id != id);
                run.items.push(Item { id, n: run.next, set, state: "waits".into(), had, ..Item::default() });
                run.next += 1;
            }
            run.trial.clear();
            run.state = "run".into();
            run.settle();
            Ok(())
        })
    }

    /// Stop after the present picture; at once when none is being made.
    pub fn stop(&self, id: &str) -> Result<(), String> {
        self.change(id, |run| {
            if run.state == "run" {
                run.stop = true;
                run.why.clear();
                for item in run.items.iter_mut() {
                    item.hold = 0.0;
                }
                run.settle();
            }
            Ok(())
        })
    }

    /// Goes on with what waits.
    pub fn go(&self, id: &str) -> Result<(), String> {
        self.change(id, |run| {
            if run.state == "stopped" || run.state == "cut" {
                run.state = if run.trial.is_empty() { "run" } else { "trial" }.into();
                run.stop = false;
                run.why.clear();
                run.settle();
            }
            Ok(())
        })
    }

    /// What waits is left: it was asked for and not made, so the run does not count as ready.
    pub fn leave(&self, id: &str) -> Result<(), String> {
        self.change(id, |run| {
            if run.state != "stopped" && run.state != "cut" {
                return Ok(());
            }
            for item in run.items.iter_mut().filter(|item| item.state == "waits") {
                item.end("skipped", "", 0.0);
            }
            run.trial.clear();
            run.state = "run".into();
            run.settle();
            Ok(())
        })
    }

    /// The failed ones once more, each from the step that failed.
    pub fn retry(&self, id: &str) -> Result<(), String> {
        self.change(id, |run| {
            if !matches!(run.state.as_str(), "ended" | "run") {
                return Ok(());
            }
            for item in run.items.iter_mut().filter(|item| item.state == "failed") {
                item.state = "waits".into();
                item.why.clear();
                item.began = 0.0;
                item.dropped = false;
            }
            if run.any(&["waits", "runs"]) {
                run.state = "run".into();
            }
            Ok(())
        })
    }

    /// Takes waiting pictures out again. Answers with those that were not picked before.
    pub fn back(&self, id: &str, ids: &[String]) -> Result<Vec<String>, String> {
        self.change(id, |run| {
            let out = |item: &Item| ids.contains(&item.id) && item.state == "waits";
            let unpick = run.items.iter().filter(|item| out(item) && !item.had).map(|item| item.id.clone()).collect();
            run.items.retain(|item| !out(item));
            if run.items.is_empty() {
                run.state = "gone".into();
            } else if run.state == "stopped" || run.state == "cut" {
                if !run.any(&["waits"]) {
                    run.state = "ended".into();
                }
            } else {
                run.settle();
            }
            Ok(unpick)
        })
    }

    /// The trial given up. Answers with its job, to be stopped.
    pub fn give_up(&self, id: &str) -> Result<String, String> {
        self.change(id, |run| {
            if run.state != "trial" && run.state != "look" {
                return Ok(String::new());
            }
            let tried = std::mem::take(&mut run.trial);
            let job = run.items.iter().find(|item| item.id == tried).map(|item| item.job.clone()).unwrap_or_default();
            run.items.retain(|item| item.id != tried);
            run.state = if run.items.is_empty() { "gone" } else { "run" }.into();
            run.settle();
            Ok(job)
        })
    }

    // -------------------------------------------------------------- the work

    /// Changes one picture of a run, and writes it and the try of its step down.
    fn change_item(&self, run: &str, picture: &str, change: impl FnOnce(&mut Item)) -> Result<(), String> {
        self.change(run, |run| {
            let item = run.items.iter_mut().find(|item| item.id == picture).ok_or(NO_RUN)?;
            change(item);
            run.settle();
            Ok(())
        })
    }

    /// A try of a step written down before it begins: its mark.
    fn begin(&self, run: &str, item: &Item, step: &str, now: f64) -> Result<String, String> {
        let mark = {
            let kept = self.kept();
            let db = kept.db().map_err(lost)?;
            let tries: i64 = db.query_row("SELECT COUNT(*) FROM steps WHERE run = ?1 AND picture = ?2 AND step = ?3", params![run, item.id, step], |row| row.get(0)).map_err(lost)?;
            let mark = format!("{run}/{}/{step}/{}", item.id, tries + 1);
            db.execute("INSERT INTO steps (mark, run, picture, step, try, state, job, result, why, began, ended) VALUES (?1, ?2, ?3, ?4, ?5, 'begun', '', '', '', ?6, 0)", params![mark, run, item.id, step, tries + 1, now])
                .map_err(lost)?;
            mark
        };
        self.change_item(run, &item.id, |item| {
            item.state = "runs".into();
            item.stage = step.into();
            item.mark = mark.clone();
            if item.hires.is_empty() && item.adjust.is_empty() {
                item.began = now;
            } else if item.began == 0.0 {
                item.began = now - item.took; // gone on with: what its first steps took counts too
            }
        })?;
        Ok(mark)
    }

    fn ended(&self, mark: &str, state: &str, result: &str, why: &str, now: f64) {
        let kept = self.kept();
        let written = kept.db().and_then(|db| db.execute("UPDATE steps SET state = ?2, result = ?3, why = ?4, ended = ?5 WHERE mark = ?1", params![mark, state, result, why, now]));
        if let Err(why) = written {
            lost(why);
        }
    }

    fn fail(&self, run: &str, item: &Item, why: &str, now: f64) {
        self.ended(&item.mark, "failed", "", why, now);
        let _ = self.change_item(run, &item.id, |item| item.end("failed", why, now));
    }

    /// A step that is done, kept with its picture.
    fn done(&self, run: &str, item: &Item, came: Came, now: f64) {
        let result = match &came {
            Came::Version(id) => id.clone(),
            Came::File(file) => Path::new(&file.folder).join(&file.name).to_string_lossy().into_owned(),
            Came::Nothing => return,
        };
        self.ended(&item.mark, "done", &result, "", now);
        let step = item.stage.clone();
        let _ = self.change(run, |run| {
            let at = run.items.iter().position(|one| one.id == item.id).ok_or(NO_RUN)?;
            let steps = run.sets.get(run.items[at].set).cloned().unwrap_or_default();
            let one = &mut run.items[at];
            match came {
                Came::Version(id) if step == HIRES => one.hires = id,
                Came::Version(id) => one.adjust = id,
                Came::File(file) => one.file = Some(file),
                Came::Nothing => {}
            }
            one.stage.clear();
            one.mark.clear();
            one.job.clear();
            if one.next(&steps).is_none() {
                one.end("ready", "", now);
            }
            run.settle();
            Ok(())
        });
    }

    /// What came of a step that was begun when the program ended: the version with its mark, or the file
    /// under the name written down, if it is that very file.
    fn came(&self, item: &Item, world: &dyn World) -> Result<Came, String> {
        if item.stage != EXPORT {
            return Ok(world.marked(&item.id, &item.mark)?.map_or(Came::Nothing, Came::Version));
        }
        let row: Option<(String, String)> = {
            let kept = self.kept();
            kept.db().and_then(|db| db.query_row("SELECT part, body FROM files WHERE mark = ?1", [&item.mark], |row| Ok((row.get(0)?, row.get(1)?))).optional()).map_err(lost)?
        };
        let Some((part, body)) = row else { return Ok(Came::Nothing) };
        let file: File = serde_json::from_str(&body).unwrap_or_default();
        let path = Path::new(&file.folder).join(&file.name);
        // Of its size first: a large file of another is not read for it.
        let same = std::fs::metadata(&path).is_ok_and(|meta| meta.is_file() && meta.len() == file.size) && std::fs::read(&path).is_ok_and(|data| crate::saved::sha_of(&data) == file.sha);
        let _ = std::fs::remove_file(&part);
        Ok(if same { Came::File(file) } else { Came::Nothing })
    }

    /// One look: goes on with what is being made, begins the next one, or does nothing.
    pub fn look(&self, now: f64, world: &dyn World) {
        // What a run that was cut had begun: counted if it is there, so that the page says what is true.
        let begun: Vec<(String, Item)> =
            self.kept().runs.iter().filter(|run| run.state == "cut").flat_map(|run| run.items.iter().filter(|item| !item.mark.is_empty()).map(|item| (run.id.clone(), item.clone()))).collect();
        for (run, item) in begun {
            let Ok(came) = self.came(&item, world) else { continue };
            if matches!(came, Came::Nothing) {
                self.ended(&item.mark, "cut", "", "", now);
                let _ = self.change_item(&run, &item.id, |item| {
                    item.stage.clear();
                    item.mark.clear();
                });
            } else {
                self.done(&run, &item, came, now);
                let _ = self.change(&run, |run| {
                    if run.state == "cut" && !run.any(&["waits"]) {
                        run.state = if run.trial.is_empty() { "run" } else { "trial" }.into();
                        run.settle();
                    }
                    Ok(())
                });
            }
        }
        let Some((run, item, steps)) = self.turn(now) else { return };
        if let Some(step) = item.next(&steps) {
            self.step(&run, &item, &steps, step, now, world);
        } else {
            let _ = self.change_item(&run, &item.id, |item| item.end("ready", "", now));
        }
    }

    /// The picture whose turn it is: the one begun, else the first that waits, the oldest run first.
    fn turn(&self, now: f64) -> Option<(String, Item, Steps)> {
        let kept = self.kept();
        let of = |state: &'static str| {
            kept.runs.iter().filter(|run| run.live()).find_map(|run| {
                let item = run.items.iter().find(|item| item.state == state && item.hold <= now)?;
                Some((run.id.clone(), item.clone(), run.sets.get(item.set).cloned().unwrap_or_default()))
            })
        };
        of("runs").or_else(|| of("waits"))
    }

    fn halt(&self, run: &str, picture: &str, why: &str) {
        let _ = self.change(run, |run| {
            if let Some(item) = run.items.iter_mut().find(|item| item.id == picture) {
                item.state = "waits".into();
                item.stage.clear();
                item.mark.clear();
                item.job.clear();
            }
            run.state = "stopped".into();
            run.stop = false;
            run.why = why.into();
            Ok(())
        });
    }

    fn step(&self, run: &str, item: &Item, steps: &Steps, step: &'static str, now: f64, world: &dyn World) {
        if !item.job.is_empty() {
            return self.follow(run, item, now, world);
        }
        if step == HIRES && !world.engine() {
            return; // it waits for the engine, and the page says so
        }
        let folder = (step == EXPORT).then_some(steps.export.folder.as_str());
        if world.room(folder).is_some_and(|room| room < ROOM) {
            return self.halt(run, &item.id, "disk");
        }
        if step == HIRES {
            if let Err(why) = world.refused(&item.id, steps) {
                let _ = self.change_item(run, &item.id, |item| item.end("failed", &why, now));
                return;
            }
        }
        let Ok(mark) = self.begin(run, item, step, now) else { return self.halt(run, &item.id, "ledger") };
        let item = Item { stage: step.into(), mark: mark.clone(), ..item.clone() };
        match step {
            HIRES => {
                let job = world.submit(&item.id, &steps.hires.how, &mark);
                let _ = self.kept().db().and_then(|db| db.execute("UPDATE steps SET job = ?2 WHERE mark = ?1", params![mark, job]));
                let _ = self.change_item(run, &item.id, |item| item.job = job);
            }
            ADJUST => {
                let source = if item.hires.is_empty() { &item.id } else { &item.hires };
                let made = world.adjust(&item.id, source, &steps.adjust, &mark);
                let now = now.max(crate::py::seconds_now());
                match made {
                    Ok(id) => self.done(run, &item, Came::Version(id), now),
                    Err(why) => self.fail(run, &item, &why, now),
                }
            }
            _ => {
                let about = |file: &File, part: &Path| {
                    let body = serde_json::to_string(file).unwrap_or_default();
                    let written = self.kept().db().and_then(|db| {
                        db.execute("INSERT OR REPLACE INTO files (mark, run, picture, state, part, body) VALUES (?1, ?2, ?3, 'writing', ?4, ?5)", params![mark, run, item.id, part.to_string_lossy(), body])
                    });
                    written.map_err(lost).is_ok()
                };
                let made = world.export(&item.id, item.newest(), &steps.export, item.n, &about);
                let now = now.max(crate::py::seconds_now());
                match made {
                    Ok(file) => {
                        let _ = self.kept().db().and_then(|db| db.execute("UPDATE files SET state = 'done' WHERE mark = ?1", [&mark]));
                        self.done(run, &item, Came::File(file), now)
                    }
                    Err(why) => self.fail(run, &item, &why, now),
                }
            }
        }
    }

    /// A picture in the engine's hands.
    fn follow(&self, run: &str, item: &Item, now: f64, world: &dyn World) {
        let stands = world.job(&item.job);
        if stands == Stands::Going {
            return;
        }
        // Only a whole one carries the mark: of one whose details failed the version stays unmarked.
        let Ok(made) = world.marked(&item.id, &item.mark) else { return };
        if let Some(id) = made {
            return self.done(run, item, Came::Version(id), now);
        }
        match stands {
            Stands::Going => {}
            Stands::Done => self.fail(run, item, "It was left out while it was being made.", now),
            Stands::Failed(why) => self.fail(run, item, &why, now),
            Stands::Cancelled => {
                self.ended(&item.mark, "cancelled", "", "", now);
                self.halt(run, &item.id, "cancelled");
            }
            Stands::Dropped | Stands::Unknown => {
                if item.dropped {
                    return self.fail(run, item, "The engine stopped twice while it made this picture.", now);
                }
                self.ended(&item.mark, "dropped", "", "", now);
                let _ = self.change_item(run, &item.id, |item| {
                    item.dropped = true;
                    item.stage.clear();
                    item.mark.clear();
                    item.job.clear();
                });
            }
        }
    }

    /// The tries of a run's steps as written down, for the tests and for whoever looks for a fault.
    pub fn tries(&self, run: &str) -> Vec<(String, String, i64, String)> {
        let kept = self.kept();
        let read = || -> rusqlite::Result<Vec<_>> {
            kept.db()?.prepare("SELECT picture, step, try, state FROM steps WHERE run = ?1 ORDER BY rowid")?.query_map([run], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?.collect()
        };
        read().unwrap_or_default()
    }
}

/// Names of the files to come, as they would be given now: each with its number, none taken twice.
pub fn names(items: &[crate::export::Item], settings: &crate::export::Settings, folder: &Path, first: usize) -> Vec<String> {
    let mut taken = HashSet::new();
    items.iter().enumerate().map(|(at, item)| crate::export::unique(&crate::export::name_of(&settings.names, item, first + at), settings.format.ending(), &mut taken, Some(folder))).collect()
}

/// About how many bytes a file of this size takes. By the pictures of this program: a guess, said as one.
pub fn weight(width: u32, height: u32, settings: &crate::export::Settings) -> u64 {
    use crate::export::Format;
    let pixels = f64::from(width) * f64::from(height);
    let each = match settings.format {
        Format::Png => 1.5,
        Format::Webp if settings.lossless => 1.1,
        Format::Webp => 0.17 * f64::from(settings.quality) / 90.0,
        Format::Jpeg => 0.26 * f64::from(settings.quality) / 90.0,
    };
    (pixels * each) as u64
}

/// The checkpoints that are not here, each with how many of the pictures were made with it.
pub fn counted(missing: impl Iterator<Item = String>) -> Vec<(String, usize)> {
    let mut found: HashMap<String, usize> = HashMap::new();
    missing.for_each(|name| *found.entry(name).or_default() += 1);
    let mut found: Vec<_> = found.into_iter().collect();
    found.sort();
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// A program of its own for the tests: the versions it has with their marks, its jobs, its folder.
    struct Fake {
        engine: RefCell<bool>,
        jobs: RefCell<Vec<(String, String, Stands)>>,
        made: RefCell<Vec<(String, String, String)>>,
        adjusts: RefCell<usize>,
        exports: RefCell<usize>,
        /// Drafts Hires fix refuses, versions whose export fails, whether the library can be read.
        refuses: RefCell<Vec<String>>,
        unread: RefCell<Vec<String>>,
        shut: RefCell<bool>,
        room: RefCell<u64>,
        /// The program ends right after the file got its name.
        dies: RefCell<bool>,
    }

    impl World for Fake {
        fn engine(&self) -> bool {
            *self.engine.borrow()
        }
        fn refused(&self, draft: &str, _: &Steps) -> Result<(), String> {
            if self.refuses.borrow().iter().any(|one| one == draft) { Err("no model".into()) } else { Ok(()) }
        }
        fn submit(&self, draft: &str, _: &Value, mark: &str) -> String {
            self.jobs.borrow_mut().push((draft.into(), mark.into(), Stands::Going));
            format!("{}", self.jobs.borrow().len() - 1)
        }
        fn job(&self, id: &str) -> Stands {
            id.parse::<usize>().ok().and_then(|at| self.jobs.borrow().get(at).map(|job| job.2.clone())).unwrap_or(Stands::Unknown)
        }
        fn marked(&self, draft: &str, mark: &str) -> Result<Option<String>, String> {
            if *self.shut.borrow() {
                return Err("shut".into());
            }
            Ok(self.made.borrow().iter().find(|(of, with, _)| of == draft && with == mark).map(|(_, _, id)| id.clone()))
        }
        fn adjust(&self, draft: &str, source: &str, _: &Preset, mark: &str) -> Result<String, String> {
            *self.adjusts.borrow_mut() += 1;
            let id = format!("{source}+a");
            self.made.borrow_mut().push((draft.into(), mark.into(), id.clone()));
            Ok(id)
        }
        fn export(&self, _: &str, version: &str, out: &Out, n: usize, about: &dyn Fn(&File, &Path) -> bool) -> Result<File, String> {
            if self.unread.borrow().iter().any(|one| one == version) {
                return Err("unread".into());
            }
            *self.exports.borrow_mut() += 1;
            let data = format!("{version} {}", out.settings);
            let folder = Path::new(&out.folder);
            let mut name = format!("{n}.png");
            while folder.join(&name).exists() {
                name = format!("x{name}");
            }
            let file = File { name: name.clone(), folder: out.folder.clone(), sha: crate::saved::sha_of(data.as_bytes()), size: data.len() as u64, width: 1, height: 1 };
            if !about(&file, &folder.join("one.part")) {
                return Err("not written down".into());
            }
            std::fs::write(folder.join(&name), data).unwrap();
            if *self.dies.borrow() {
                panic!("the program ends here");
            }
            Ok(file)
        }
        fn room(&self, _: Option<&str>) -> Option<u64> {
            Some(*self.room.borrow())
        }
    }

    impl Fake {
        fn new() -> Fake {
            Fake {
                engine: RefCell::new(true),
                jobs: RefCell::default(),
                made: RefCell::default(),
                adjusts: RefCell::default(),
                exports: RefCell::default(),
                refuses: RefCell::default(),
                unread: RefCell::default(),
                shut: RefCell::default(),
                room: RefCell::new(u64::MAX),
                dies: RefCell::default(),
            }
        }
        /// The last job ends well: its version is in the library with its mark.
        fn finish(&self) {
            let mut jobs = self.jobs.borrow_mut();
            let job = jobs.last_mut().expect("a job");
            job.2 = Stands::Done;
            self.made.borrow_mut().push((job.0.clone(), job.1.clone(), format!("{}+h", job.0)));
        }
        fn ends(&self, how: Stands) {
            self.jobs.borrow_mut().last_mut().expect("a job").2 = how;
        }
        fn count(&self) -> usize {
            self.jobs.borrow().len()
        }
    }

    struct Place(PathBuf);

    impl Place {
        fn new(name: &str) -> Place {
            let root = std::env::temp_dir().join(format!("nyxd-runs-{name}-{}", crate::new_id()));
            std::fs::create_dir_all(root.join("out")).unwrap();
            Place(root)
        }
        fn steps(&self) -> Steps {
            Steps {
                hires: Hires { on: true, how: json!({"scale": 1.5}) },
                adjust: Preset { on: true, look: "Evening".into(), stack: json!({"steps": [1]}) },
                export: Out { on: true, settings: json!({"format": "webp"}), folder: self.0.join("out").to_string_lossy().into_owned() },
            }
        }
        fn ask(&self, key: &str, ids: &[&str]) -> Ask {
            Ask { key: key.into(), sheet: "sheet".into(), pictures: ids.iter().map(|id| (id.to_string(), true)).collect(), steps: self.steps(), ..Ask::default() }
        }
        fn files(&self) -> usize {
            std::fs::read_dir(self.0.join("out")).unwrap().count()
        }
    }

    impl Drop for Place {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn states(runs: &Runs, id: &str) -> Vec<String> {
        runs.get(id).map(|run| run.items.iter().map(|item| item.state.clone()).collect()).unwrap_or_default()
    }

    fn state(runs: &Runs, id: &str) -> String {
        runs.get(id).map(|run| run.state).unwrap_or("gone".into())
    }

    /// Looks until nothing more happens, each job ending well.
    fn through(runs: &Runs, world: &Fake) {
        for _ in 0..60 {
            runs.look(100.0, world);
            if world.jobs.borrow().last().is_some_and(|job| job.2 == Stands::Going) {
                world.finish();
            }
        }
    }

    #[test]
    fn every_picture_goes_through_every_step_in_order() {
        let place = Place::new("whole");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let id = runs.start(place.ask("k", &["a", "b"]), 1.0).unwrap();
        runs.look(1.0, &world);
        assert_eq!(states(&runs, &id), ["runs", "waits"], "[PIPE-001] one at a time");
        assert_eq!(runs.needed().len(), 2, "[PIPE-001] the drafts are kept while they are needed");
        through(&runs, &world);
        let run = runs.get(&id).unwrap();
        assert_eq!((run.state.as_str(), world.count(), *world.adjusts.borrow(), place.files()), ("ended", 2, 2, 2), "[PIPE-001]");
        assert_eq!((run.items[0].hires.as_str(), run.items[0].adjust.as_str()), ("a+h", "a+h+a"));
        assert_eq!(runs.tries(&id).iter().map(|one| one.1.as_str()).collect::<Vec<_>>(), ["hires", "adjust", "export", "hires", "adjust", "export"]);
        assert!(runs.needed().is_empty());
    }

    #[test]
    fn an_order_sent_twice_is_one_order() {
        let place = Place::new("twice");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let id = runs.start(place.ask("k", &["a"]), 1.0).unwrap();
        assert_eq!(runs.start(place.ask("k", &["a"]), 1.0).unwrap(), id, "[PIPE-002] the same key, the same run");
        assert_eq!(runs.start(place.ask("other", &["a", "b"]), 1.0).unwrap(), id);
        assert_eq!(states(&runs, &id).len(), 2, "[PIPE-002] one that waits is not taken twice");
        through(&runs, &world);
        assert_eq!(world.count(), 2);
        // The answer was lost and the program started again meanwhile.
        let runs = Runs::new(&place.0);
        assert_eq!(runs.start(place.ask("k", &["a"]), 9.0).unwrap(), id, "[PIPE-002] after a restart too");
        assert_eq!(state(&runs, &id), "ended");
    }

    #[test]
    fn one_that_failed_is_not_counted_and_is_tried_from_its_step() {
        let place = Place::new("failed");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        world.unread.borrow_mut().push("a+h+a".into());
        let id = runs.start(place.ask("k", &["a", "b", "c"]), 1.0).unwrap();
        runs.look(1.0, &world);
        world.finish();
        for _ in 0..4 {
            runs.look(1.0, &world);
        }
        world.ends(Stands::Failed("memory".into()));
        through(&runs, &world);
        assert_eq!(states(&runs, &id), ["failed", "failed", "ready"], "[PIPE-003] one that failed does not hold the others");
        assert_eq!(runs.get(&id).unwrap().items[1].why, "memory");
        world.unread.borrow_mut().clear();
        let jobs = world.count();
        runs.retry(&id).unwrap();
        through(&runs, &world);
        assert_eq!(states(&runs, &id), ["ready"; 3]);
        assert_eq!(world.count(), jobs + 1, "[PIPE-003] the one whose export failed is not made by the model again");
        assert_eq!(*world.adjusts.borrow(), 3, "[PIPE-003] nor graded again");
    }

    #[test]
    fn it_stops_after_the_present_one() {
        let place = Place::new("stop");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let id = runs.start(place.ask("k", &["a", "b", "c"]), 1.0).unwrap();
        runs.look(1.0, &world);
        runs.stop(&id).unwrap();
        assert_eq!(state(&runs, &id), "run");
        through(&runs, &world);
        assert_eq!((state(&runs, &id).as_str(), world.count()), ("stopped", 1), "[PIPE-004]");
        runs.leave(&id).unwrap();
        assert_eq!(states(&runs, &id), ["ready", "skipped", "skipped"], "[PIPE-004] what was left is not ready");
        assert_eq!(state(&runs, &id), "ended");
    }

    #[test]
    fn a_picture_saved_before_the_crash_is_not_made_twice() {
        let place = Place::new("crash");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let id = runs.start(place.ask("k", &["a", "b"]), 1.0).unwrap();
        runs.look(1.0, &world);
        world.finish(); // it is in the library, and the program ends before it is written down
        drop(runs);
        let runs = Runs::new(&place.0);
        assert_eq!(state(&runs, &id), "cut", "[PIPE-005] nothing goes on by itself");
        assert_eq!(runs.needed().len(), 2, "[PIPE-005] the drafts are kept over the restart");
        *world.shut.borrow_mut() = true;
        runs.look(2.0, &world);
        *world.shut.borrow_mut() = false;
        runs.look(2.0, &world);
        assert_eq!((runs.get(&id).unwrap().items[0].hires.as_str(), world.count()), ("a+h", 1), "[PIPE-005]");
        runs.look(2.0, &world);
        assert_eq!(world.count(), 1, "[PIPE-005] and it waits");
        runs.go(&id).unwrap();
        through(&runs, &world);
        assert_eq!((states(&runs, &id), world.count()), (vec!["ready".to_string(); 2], 2));
    }

    #[test]
    fn a_file_written_before_the_crash_is_counted_and_anothers_is_left() {
        for other in [false, true] {
            let place = Place::new("file");
            let world = Fake::new();
            let runs = Runs::new(&place.0);
            let id = runs.start(place.ask("k", &["a"]), 1.0).unwrap();
            runs.look(1.0, &world);
            world.finish();
            for _ in 0..2 {
                runs.look(1.0, &world);
            }
            *world.dies.borrow_mut() = true;
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| runs.look(1.0, &world)));
            *world.dies.borrow_mut() = false;
            if other {
                std::fs::write(place.0.join("out").join("1.png"), "a file of the user's own").unwrap();
            }
            drop(runs);
            let runs = Runs::new(&place.0);
            runs.look(2.0, &world);
            assert_eq!(state(&runs, &id), if other { "cut" } else { "ended" }, "[PIPE-006]");
            runs.go(&id).unwrap();
            through(&runs, &world);
            assert_eq!(states(&runs, &id), ["ready"]);
            assert_eq!(place.files(), if other { 2 } else { 1 }, "[PIPE-006] the same file is not written twice, another's is not written over");
            if other {
                assert_eq!(std::fs::read_to_string(place.0.join("out").join("1.png")).unwrap(), "a file of the user's own");
            }
        }
    }

    #[test]
    fn a_trial_counts_and_only_another_picture_needs_another() {
        let place = Place::new("trial");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let id = runs.start(Ask { trial: true, ..place.ask("k", &["a"]) }, 1.0).unwrap();
        through(&runs, &world);
        assert_eq!((state(&runs, &id).as_str(), world.count()), ("look", 1), "[PIPE-007] it waits for a word");
        let rest = vec![("b".to_string(), true), ("c".to_string(), true)];
        let mut other = place.steps();
        other.hires.how = json!({"scale": 2});
        assert!(runs.accept(&id, other, rest.clone()).is_err(), "[PIPE-007] another Hires fix is another picture");
        let mut smaller = place.steps();
        smaller.export.settings = json!({"format": "png"});
        runs.accept(&id, smaller, rest).unwrap();
        through(&runs, &world);
        assert_eq!((states(&runs, &id).len(), world.count()), (3, 3), "[PIPE-007] the tried one is not made again");
        assert_eq!((*world.adjusts.borrow(), *world.exports.borrow()), (3, 4), "[PIPE-007] another export is only written again");
        assert_eq!(state(&runs, &id), "ended");
    }

    #[test]
    fn an_order_beside_a_trial_is_refused_while_it_is_made_and_goes_on_after_it() {
        let place = Place::new("beside");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let id = runs.start(Ask { trial: true, ..place.ask("k", &["a"]) }, 1.0).unwrap();
        assert!(runs.start(place.ask("l", &["b"]), 1.0).is_err(), "[PIPE-039] the trial is looked at first");
        through(&runs, &world);
        assert_eq!(runs.start(place.ask("m", &["b"]), 1.0).unwrap(), id);
        assert_eq!(state(&runs, &id), "run", "[PIPE-039] the page is told that something is being made");
        through(&runs, &world);
        assert_eq!((state(&runs, &id).as_str(), states(&runs, &id), world.count()), ("ended", vec!["ready".to_string(); 2], 2), "[PIPE-039] the tried one counts");
    }

    #[test]
    fn a_new_trial_takes_the_place_of_the_last() {
        let place = Place::new("trials");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let id = runs.start(Ask { trial: true, ..place.ask("k", &["a"]) }, 1.0).unwrap();
        assert!(runs.start(Ask { trial: true, ..place.ask("l", &["b"]) }, 1.0).is_err(), "[PIPE-008] not while one is made");
        through(&runs, &world);
        assert_eq!(runs.start(Ask { trial: true, ..place.ask("m", &["a"]) }, 1.0).unwrap(), id);
        through(&runs, &world);
        assert_eq!((states(&runs, &id), world.count()), (vec!["ready".to_string()], 2), "[PIPE-008]");
        runs.give_up(&id).unwrap();
        assert_eq!(state(&runs, &id), "gone");
    }

    #[test]
    fn it_can_be_taken_back_before_it_begins() {
        let place = Place::new("hold");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let mut ask = place.ask("k", &["a", "b"]);
        ask.hold = 5.0;
        ask.pictures[1].1 = false;
        let id = runs.start(ask, 1.0).unwrap();
        runs.look(5.9, &world);
        assert_eq!(world.count(), 0, "[PIPE-009] it is held for five seconds");
        assert_eq!(runs.back(&id, &["a".into(), "b".into()]).unwrap(), ["b"], "[PIPE-009] only the one not picked before is to be let go");
        assert_eq!(state(&runs, &id), "gone");
        let mut ask = place.ask("l", &["a"]);
        ask.hold = 5.0;
        let id = runs.start(ask, 1.0).unwrap();
        runs.look(6.1, &world);
        assert_eq!(states(&runs, &id), ["runs"]);
        assert!(runs.back(&id, &["a".into()]).unwrap().is_empty());
        assert_eq!(states(&runs, &id), ["runs"], "[PIPE-009] one that is being made is not taken back");
    }

    #[test]
    fn a_full_disk_or_a_stopped_job_stops_the_run() {
        let place = Place::new("disk");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        *world.room.borrow_mut() = ROOM - 1;
        let id = runs.start(place.ask("k", &["a", "b"]), 1.0).unwrap();
        runs.look(1.0, &world);
        assert_eq!((runs.get(&id).unwrap().why.as_str(), world.count()), ("disk", 0), "[PIPE-010]");
        *world.room.borrow_mut() = u64::MAX;
        runs.go(&id).unwrap();
        runs.look(1.0, &world);
        world.ends(Stands::Cancelled);
        runs.look(1.0, &world);
        assert_eq!((runs.get(&id).unwrap().why.as_str(), states(&runs, &id)), ("cancelled", vec!["waits".to_string(); 2]), "[PIPE-010] the stopped one waits again");
    }

    #[test]
    fn without_the_engine_the_other_steps_are_done() {
        let place = Place::new("cpu");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        *world.engine.borrow_mut() = false;
        let id = runs.start(place.ask("k", &["a"]), 1.0).unwrap();
        through(&runs, &world);
        assert_eq!((states(&runs, &id), world.count()), (vec!["waits".to_string()], 0), "[PIPE-011] Hires fix waits for it");
        runs.back(&id, &["a".into()]).unwrap();
        let mut ask = place.ask("l", &["a"]);
        ask.steps.hires.on = false;
        let id = runs.start(ask, 1.0).unwrap();
        through(&runs, &world);
        assert_eq!((states(&runs, &id), place.files()), (vec!["ready".to_string()], 1), "[PIPE-011]");
    }

    #[test]
    fn an_engine_that_stops_twice_is_not_asked_for_ever() {
        let place = Place::new("dropped");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let id = runs.start(place.ask("k", &["a"]), 1.0).unwrap();
        for _ in 0..2 {
            runs.look(1.0, &world);
            world.ends(Stands::Dropped);
            runs.look(1.0, &world);
        }
        runs.look(1.0, &world);
        assert_eq!((states(&runs, &id), world.count()), (vec!["failed".to_string()], 2), "[PIPE-012]");
    }

    #[test]
    fn a_version_without_its_mark_is_not_ready() {
        let place = Place::new("details");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        world.refuses.borrow_mut().push("b".into());
        let id = runs.start(place.ask("k", &["a", "b"]), 1.0).unwrap();
        runs.look(1.0, &world);
        // Enlarged and kept, and the details failed.
        world.made.borrow_mut().push(("a".into(), String::new(), "a+h".into()));
        world.ends(Stands::Failed("The details failed.".into()));
        through(&runs, &world);
        assert_eq!((states(&runs, &id), place.files()), (vec!["failed".to_string(); 2], 0), "[PIPE-013] neither ready nor exported");
        assert_eq!(runs.get(&id).unwrap().items[1].why, "no model");
    }

    #[test]
    fn again_is_a_run_of_its_own() {
        let place = Place::new("again");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        let first = runs.start(place.ask("k", &["a"]), 1.0).unwrap();
        through(&runs, &world);
        let id = runs.start(Ask { again: true, ..place.ask("l", &["a"]) }, 2.0).unwrap();
        through(&runs, &world);
        assert_ne!(first, id);
        assert_eq!((runs.get(&id).unwrap().again, world.count(), place.files()), (2, 2, 2), "[PIPE-014] new files beside the old ones");
        assert_eq!(runs.told(3.0)["runs"].as_array().unwrap().len(), 1, "the page is told of the batch's last one");
    }

    #[test]
    fn a_ledger_that_cannot_be_read_is_put_aside() {
        let place = Place::new("broken");
        std::fs::write(place.0.join(FILE), "not a database, and long enough to be looked at as one: ".repeat(20)).unwrap();
        let runs = Runs::new(&place.0);
        assert!(place.0.join(format!("{FILE}.unreadable")).is_file(), "[PIPE-015]");
        runs.start(place.ask("k", &["a"]), 1.0).unwrap();
    }

    #[test]
    fn old_runs_are_forgotten_and_open_ones_are_not() {
        let place = Place::new("many");
        let (runs, world) = (Runs::new(&place.0), Fake::new());
        *world.engine.borrow_mut() = false;
        let first = runs.start(Ask { sheet: "first".into(), ..place.ask("first", &["z"]) }, 1.0).unwrap();
        runs.stop(&first).unwrap();
        for n in 0..KEEP + 5 {
            let mut ask = place.ask(&format!("k{n}"), &["a"]);
            ask.sheet = format!("sheet{n}");
            let id = runs.start(ask, 2.0).unwrap();
            runs.stop(&id).unwrap();
            runs.leave(&id).unwrap();
        }
        runs.start(place.ask("last", &["a"]), 3.0).unwrap();
        assert!(runs.get(&first).is_some(), "[PIPE-016]");
        assert_eq!(runs.kept().runs.len(), KEEP + 2);
        assert_eq!(Runs::new(&place.0).kept().runs.len(), KEEP + 2);
    }
}
