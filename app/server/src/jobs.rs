//! The job line (nyxdiffusion/jobs.py, Queue and Job): one thing at a time on the graphics card,
//! the rest waiting in order. The server keeps the line; the engine takes the oldest waiting job
//! (`GET /worker/jobs/next`), runs it and says how it ended. A yielding job (card pictures, go
//! on, prepare, turbo) asks between two of its steps whether a job asked meanwhile goes first
//! (`/worker/jobs/{id}/yield`), and is "paused" while that runs on the engine's same thread.
//!
//! While a job is in the engine's hands, what it has made so far (done, pictures, notes, the
//! card being made) is the engine's to say: `GET /jobs` asks the engine for its held jobs
//! (`/worker/jobs/live`) and keeps the last answer for when the engine does not answer.
//! tests/test_jobs_rust.py holds the line to the engine's own Queue.
//!
//! An engine that stops leaves its jobs behind: the server learns it when the app clears the
//! engine's port (stopped or failed) or when a new engine asks for work under another session
//! (`x-nyxd-engine`). The jobs it held fail with why, keeping what it said they had made; the
//! waiting ones stay in the line for the engine that comes next.
//!
//! An answer with a job may be lost on its way. Each question for work names the jobs in the
//! engine's hands (`x-nyxd-held`, those whose end was not heard here among them) and has a number
//! (`x-nyxd-ask`): a job given to an earlier question and not named never came, and waits again.

use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::Notify;


/// Finished jobs remembered, for the page to show what happened.
pub const KEEP: usize = 30;
/// Kinds that let the jobs asked meanwhile go first.
pub const YIELDING: [&str; 4] = ["card_pictures", "go_on", "prepare", "turbo"];
/// How long the engine's question for the next job is held when there is none.
pub const NEXT_WAIT: Duration = Duration::from_secs(25);
/// What the engine makes ready for later of its own accord: nobody waits for it.
const AHEAD: [&str; 2] = ["prepare", "turbo"];
/// The most characters of a job's own words told in the list of jobs, which is asked for all the time.
const MOST_WORDS: usize = 300;
/// Why a job failed that the engine held when it stopped.
pub const STOPPED: &str = "The engine stopped while this was being made.";

#[derive(Clone, Debug)]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub request: Map<String, Value>,
    pub total: i64,
    /// waiting, running, paused, done, failed, cancelled
    pub state: String,
    pub stop: bool,
    /// Set by the server: the job failed here (its engine stopped), whatever the engine says.
    pub failed_here: Option<String>,
    /// It failed, and something else was asked for since: the page need not tell of it any more.
    pub passed: bool,
    /// The engine's own description, last said: for a job in its hands or ended by it.
    pub said: Option<Map<String, Value>>,
    /// The number of the engine's question it was given to, 0 for one without a number.
    pub given_to: u64,
    /// What was made before the pass and went out with it, until the engine is known to have it.
    pub sent: Option<Value>,
}

/// An engine's question for work: its number, and the jobs it has (none told: nothing is known of them).
#[derive(Clone, Debug, Default)]
pub struct Asking {
    pub number: u64,
    pub held: Option<Vec<String>>,
}

impl Job {
    /// `Job.describe()`: the engine's own word for a job it holds or ended, else (a job not yet
    /// in its hands) as Job.describe gives it with nothing made yet.
    pub fn describe(&self) -> Value {
        let cards = if self.kind == "card_pictures" {
            self.request.get("cards").filter(|cards| crate::library::truthy(Some(cards))).cloned().unwrap_or(json!([]))
        } else {
            json!([])
        };
        if let Some(said) = &self.said {
            let mut said = said.clone();
            said.insert("state".into(), json!(self.state));
            said.insert("cards".into(), cards); // not sent back by the engine: it may be a list of thousands
            if let Some(error) = &self.failed_here {
                said.insert("error".into(), json!(error));
            }
            return Value::Object(said);
        }
        // Nothing made yet: the engine says what a job made once it holds it.
        let progress = if self.state == "done" { 1.0 } else { 0.0 };
        let text = |key: &str| self.request.get(key).cloned().unwrap_or(json!(""));
        let tiles = self.kind == "finish" && self.request.get("how").and_then(|how| how.get("tiles")).is_some_and(|tiles| crate::library::truthy(Some(tiles)));
        json!({"id": self.id, "kind": self.kind, "state": self.state, "total": self.total, "done": 0,
               "progress": progress, "error": self.failed_here.clone().unwrap_or_default(), "pictures": [],
               "sheet": text("sheet"), "label": text("label"), "current": text("current"),
               "currentCategory": text("current_category"), "each": self.request.get("each").cloned().unwrap_or(json!(0)),
               "notes": {}, "tiles": tiles, "cards": cards})
    }

    /// What the list of the queue says of a job besides its description: the words it was asked
    /// for with, as they were written, the size of its pictures, and whether it is Merge's: a batch on a
    /// merge not saved, or a comparison, which is made as a plot is.
    fn asked(&self) -> Map<String, Value> {
        let first = self.request.get("cells").and_then(|cells| cells.get(0)).and_then(Value::as_object).unwrap_or(&self.request);
        let own = first.get("own").and_then(Value::as_object);
        let written = own.and_then(|own| own.get("prompt")).into_iter().chain(["prompt", "words", "lyrics"].iter().filter_map(|key| first.get(*key)));
        let words = written.filter_map(Value::as_str).map(str::trim).find(|words| !words.is_empty()).unwrap_or("");
        let mut said = Map::new();
        said.insert("words".into(), json!(words.chars().take(MOST_WORDS).collect::<String>()));
        let mark = if self.kind == "matrix" { "compare" } else { "merge" };
        said.insert("tries".into(), json!(crate::library::truthy(first.get(mark))));
        for side in ["width", "height"] {
            if let Some(length) = first.get(side).filter(|length| length.is_number()) {
                said.insert(side.into(), length.clone());
            }
        }
        said
    }

    /// A file of the watched folder (watching.rs): it goes after everything the user asked for,
    /// and the page is not told of it among the jobs.
    fn watched(&self) -> bool {
        crate::library::truthy(self.request.get(crate::library::WATCHED))
    }

    /// Nobody asked for it: what the user asked for and the watched folder's files go before it.
    fn ahead(&self) -> bool {
        AHEAD.contains(&self.kind.as_str())
    }

    fn finished(&self) -> bool {
        matches!(self.state.as_str(), "done" | "failed" | "cancelled")
    }

    /// What the engine needs to run it, now running there. What was made before the pass is not
    /// kept in the request as well: aside, until the engine is known to have it.
    fn hand(&mut self, number: u64) -> Value {
        self.state = "running".into();
        self.given_to = number;
        let handed = json!({"id": self.id, "kind": self.kind, "request": self.request, "total": self.total});
        self.sent = self.request.shift_remove("prepared");
        handed
    }

    /// The engine never got it: it waits again in its old place, or is over if it was cancelled meanwhile.
    fn take_back(&mut self) {
        self.state = if self.stop { "cancelled" } else { "waiting" }.into();
        if let Some(sent) = self.sent.take() {
            self.request.insert("prepared".into(), sent);
        }
    }
}

/// What a cancel did.
pub enum Cancelled {
    /// No such job.
    Unknown,
    /// Done with here: a waiting job dropped, a finished one left as it was.
    Here(Value),
    /// The engine holds it and must be told: `interrupt` for a running one.
    Tell { describe: Value, interrupt: bool },
}

#[derive(Default)]
pub struct Line {
    jobs: std::sync::Mutex<Vec<Job>>,
    wake: Notify,
    /// The checkpoint the host had loaded, as the engine last said.
    pub model: std::sync::Mutex<Option<Value>>,
    /// The engine session last heard from.
    engine: std::sync::Mutex<String>,
    /// Whether the engine's port was there when last looked: the jobs fail when it goes, not
    /// while a new engine starts (it takes jobs before the app sets its port).
    there: std::sync::atomic::AtomicBool,
}

/// The jobs given to an earlier question than this one that the engine does not have.
fn take_back_lost(jobs: &mut [Job], asking: &Asking) {
    let Some(held) = &asking.held else { return };
    for job in jobs.iter_mut().filter(|job| matches!(job.state.as_str(), "running" | "paused")) {
        if held.contains(&job.id) {
            job.sent = None;
        } else if job.given_to != 0 && job.given_to < asking.number {
            eprintln!("NyxDiffusion: the engine never got the job {} ({}): it waits again.", job.id, job.kind);
            job.take_back();
        }
    }
}

/// The jobs the engine held, failed: it stopped.
fn fail_held(jobs: &mut [Job]) {
    for job in jobs.iter_mut().filter(|job| matches!(job.state.as_str(), "running" | "paused")) {
        job.sent = None;
        job.state = "failed".into();
        job.failed_here = Some(STOPPED.into());
    }
}

impl Line {
    fn with<T>(&self, work: impl FnOnce(&mut Vec<Job>) -> T) -> T {
        let mut jobs = self.jobs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        work(&mut jobs)
    }

    /// `Queue.submit`.
    pub fn submit(&self, kind: &str, request: Map<String, Value>, total: i64) -> Value {
        let job = Job {
            id: crate::new_id(),
            kind: kind.to_string(),
            request,
            total,
            state: "waiting".into(),
            stop: false,
            said: None,
            failed_here: None,
            passed: false,
            given_to: 0,
            sent: None,
        };
        let described = job.describe();
        self.with(|jobs| {
            if job.watched() {
                // The ledger of the folder has read how the last one ended.
                jobs.retain(|one| !(one.watched() && one.finished()));
            }
            // What the engine asks for by itself, half-way pictures carried on too, is not
            // something the user asked for since.
            if !job.watched() && !job.ahead() && job.kind != "go_on" {
                for failed in jobs.iter_mut().filter(|one| one.state == "failed") {
                    failed.passed = true;
                }
            }
            jobs.push(job);
            let finished: Vec<String> = jobs.iter().filter(|one| one.finished() && !one.watched()).map(|one| one.id.clone()).collect();
            let over = finished.len().saturating_sub(KEEP);
            for id in &finished[..over] {
                jobs.retain(|one| &one.id != id);
            }
        });
        self.wake.notify_waiters();
        self.wake.notify_one();
        described
    }

    /// An engine session asks for work: one other than the last heard from means that one
    /// stopped, and the jobs it held fail (a new engine asks before it holds any).
    pub fn seen(&self, session: &str) {
        if session.is_empty() {
            return;
        }
        let mut last = self.engine.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if *last != session {
            *last = session.to_string();
            self.with(|jobs| fail_held(jobs));
        }
    }

    /// Whether the engine's port is there now. When it has just gone (the app cleared it: the
    /// engine stopped or failed), every job the engine held fails; while there is still none
    /// (a new engine starting) nothing more does.
    pub fn port_there(&self, there: bool) {
        let was = self.there.swap(there, std::sync::atomic::Ordering::SeqCst);
        if was && !there {
            self.with(|jobs| fail_held(jobs));
        }
    }

    /// The oldest waiting job, marked running: first what the user asked for, then a file of the
    /// watched folder, then what is made ready for later; None when there is none.
    fn take_next(&self, number: u64) -> Option<Value> {
        self.with(|jobs| {
            let turn = |job: &Job| (job.watched(), job.ahead());
            let waits = |wanted: (bool, bool)| jobs.iter().position(|one| one.state == "waiting" && turn(one) == wanted);
            let at = waits((false, false)).or_else(|| waits((true, false))).or_else(|| waits((false, true)))?;
            Some(jobs[at].hand(number))
        })
    }

    /// The oldest waiting job for the engine, waiting up to `wait` for one.
    pub async fn next(&self, wait: Duration, asking: &Asking) -> Option<Value> {
        let until = tokio::time::Instant::now() + wait;
        self.with(|jobs| take_back_lost(jobs, asking));
        loop {
            let woken = self.wake.notified();
            if let Some(job) = self.take_next(asking.number) {
                return Some(job);
            }
            if tokio::time::timeout_at(until, woken).await.is_err() {
                return self.take_next(asking.number);
            }
        }
    }

    /// `Queue.let_others_go`, one step: the job asked meanwhile that runs now while this one is
    /// paused, or None (this one runs again). With it, whether this one was told to stop. What is
    /// made ready for later lets a file of the watched folder go first too.
    pub fn yield_to(&self, id: &str, asking: &Asking) -> Option<(Option<Value>, bool)> {
        self.with(|jobs| {
            take_back_lost(jobs, asking);
            let at = jobs.iter().position(|one| one.id == id)?;
            let stop = jobs[at].stop;
            let ahead = jobs[at].ahead();
            let waits = |watched: bool| jobs.iter().position(|one| one.state == "waiting" && one.watched() == watched && !YIELDING.contains(&one.kind.as_str()));
            let other = if stop { None } else { waits(false).or_else(|| waits(true).filter(|_| ahead)) };
            match other {
                None => {
                    if jobs[at].state == "paused" {
                        jobs[at].state = "running".into();
                    }
                    Some((None, stop))
                }
                Some(other) => {
                    jobs[at].state = "paused".into();
                    Some((Some(jobs[other].hand(asking.number)), stop))
                }
            }
        })
    }

    /// The engine's word on a job: how it ended (`state` done, failed or cancelled) or what it
    /// has made since (a take-back). Its description is kept as said. Whether the job is known.
    pub fn said(&self, id: &str, described: &Map<String, Value>) -> bool {
        self.with(|jobs| {
            let Some(job) = jobs.iter_mut().find(|one| one.id == id) else { return false };
            if job.failed_here.is_some() {
                return true; // failed here, its engine gone: a late word does not bring it back
            }
            if let Some(state) = described.get("state").and_then(Value::as_str) {
                if matches!(state, "done" | "failed" | "cancelled") {
                    job.state = state.to_string();
                }
            }
            job.said = Some(described.clone());
            job.sent = None;
            true
        })
    }

    /// The live descriptions of the jobs the engine holds, as it gave them.
    pub fn live(&self, held: &[Value]) {
        self.with(|jobs| {
            for one in held {
                let Some(said) = one.as_object() else { continue };
                let Some(id) = said.get("id").and_then(Value::as_str) else { continue };
                if let Some(job) = jobs.iter_mut().find(|job| job.id == id && matches!(job.state.as_str(), "running" | "paused")) {
                    job.said = Some(said.clone());
                    job.sent = None;
                }
            }
        });
    }

    /// `Queue.cancel`.
    pub fn cancel(&self, id: &str) -> Cancelled {
        self.with(|jobs| {
            let Some(job) = jobs.iter_mut().find(|one| one.id == id) else { return Cancelled::Unknown };
            match job.state.as_str() {
                "waiting" => {
                    job.state = "cancelled".into();
                    Cancelled::Here(job.describe())
                }
                "paused" | "running" => {
                    job.stop = true;
                    Cancelled::Tell { describe: job.describe(), interrupt: job.state == "running" }
                }
                _ => Cancelled::Here(job.describe()),
            }
        })
    }

    /// Those of the named jobs that still wait are dropped, and told. One that began meanwhile goes
    /// on: taking out what waits never stops what is being made.
    pub fn drop_waiting(&self, ids: &[String]) -> Vec<Value> {
        self.with(|jobs| {
            let waiting = jobs.iter_mut().filter(|job| job.state == "waiting" && ids.contains(&job.id));
            waiting
                .map(|job| {
                    job.state = "cancelled".into();
                    job.describe()
                })
                .collect()
        })
    }

    /// `Queue.state`: every remembered job, oldest first. Those of the watched folder are told by
    /// GET /watching.
    pub fn state(&self) -> Vec<Value> {
        self.with(|jobs| {
            let told = jobs.iter().filter(|job| !job.watched());
            told.map(|job| {
                let mut said = job.describe();
                if let Some(said) = said.as_object_mut() {
                    said.extend(job.asked());
                    if job.passed {
                        said.insert("passed".into(), json!(true));
                    }
                }
                said
            })
            .collect()
        })
    }

    /// `Queue.busy`.
    pub fn busy(&self) -> bool {
        self.with(|jobs| jobs.iter().any(|job| matches!(job.state.as_str(), "waiting" | "running" | "paused")))
    }

    /// Whether anything waits or runs but what the engine makes ready for later.
    pub fn asked_for(&self) -> bool {
        self.with(|jobs| jobs.iter().any(|job| !job.finished() && !job.ahead()))
    }

    /// Whether a job that waits or runs was asked for with this picture, film, sound or model.
    pub fn uses(&self, id: &str) -> bool {
        self.asks(&|one| one == id)
    }

    /// Whether any text in what a job that waits or runs was asked for is one looked for.
    pub fn asks(&self, wanted: &dyn Fn(&str) -> bool) -> bool {
        fn any(value: &Value, wanted: &dyn Fn(&str) -> bool) -> bool {
            match value {
                Value::String(one) => wanted(one),
                Value::Array(all) => all.iter().any(|one| any(one, wanted)),
                Value::Object(all) => all.values().any(|one| any(one, wanted)),
                _ => false,
            }
        }
        self.with(|jobs| jobs.iter().any(|job| !job.finished() && job.request.values().any(|value| any(value, wanted))))
    }

    /// The jobs that wait or run and use a model: one of the texts they were asked for with is `wanted`, or,
    /// with `loaded`, they draw and name no model, so that the one loaded is meant.
    pub fn using(&self, wanted: &dyn Fn(&str) -> bool, loaded: bool) -> Vec<String> {
        fn any(value: &Value, wanted: &dyn Fn(&str) -> bool) -> bool {
            match value {
                Value::String(one) => wanted(one),
                Value::Array(all) => all.iter().any(|one| any(one, wanted)),
                Value::Object(all) => all.values().any(|one| any(one, wanted)),
                _ => false,
            }
        }
        let unnamed = |job: &Job| job.request.contains_key("prompt") && job.request.get("model").and_then(Value::as_str).unwrap_or_default().is_empty();
        self.with(|jobs| jobs.iter().filter(|job| !job.finished() && (job.request.values().any(|value| any(value, wanted)) || (loaded && unnamed(job)))).map(|job| job.id.clone()).collect())
    }

    /// Every text the jobs that wait or run were asked for with: the ids of the pictures, films, sounds
    /// and models they take are among them.
    pub fn in_use(&self) -> std::collections::HashSet<String> {
        fn names(value: &Value, into: &mut std::collections::HashSet<String>) {
            match value {
                Value::String(one) => _ = into.insert(one.clone()),
                Value::Array(all) => all.iter().for_each(|one| names(one, into)),
                Value::Object(all) => all.values().for_each(|one| names(one, into)),
                _ => {}
            }
        }
        let mut found = std::collections::HashSet::new();
        self.with(|jobs| jobs.iter().filter(|job| !job.finished()).flat_map(|job| job.request.values()).for_each(|value| names(value, &mut found)));
        found
    }

    /// A remembered job by its id (`Queue.get`), as it is now.
    pub fn get(&self, id: &str) -> Option<Job> {
        self.with(|jobs| jobs.iter().find(|job| job.id == id).cloned())
    }

    /// The pictures a job made, changed here (a take-back), as the engine's `Queue.changed`
    /// would say them.
    pub fn set_pictures(&self, id: &str, pictures: Vec<Value>) {
        self.with(|jobs| {
            if let Some(said) = jobs.iter_mut().find(|job| job.id == id).and_then(|job| job.said.as_mut()) {
                said.insert("pictures".into(), Value::Array(pictures));
            }
        });
    }

    /// Whether a job is in the engine's hands now.
    pub fn held(&self) -> bool {
        self.with(|jobs| jobs.iter().any(|job| matches!(job.state.as_str(), "running" | "paused")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_of_the_watched_folder_goes_after_what_the_user_asked() {
        let line = Line::default();
        let mut watched = Map::new();
        watched.insert("watched".into(), json!(true));
        let file = line.submit("finish", watched.clone(), 1);
        let previews = line.submit("card_pictures", Map::new(), 1);
        let sheet = line.submit("sheet", Map::new(), 1);
        assert_eq!(line.take_next(0).map(|job| job["id"].clone()), Some(previews["id"].clone()));
        // The previews let the user's batch go first, not the folder's file.
        let id = previews["id"].as_str().unwrap_or_default();
        assert_eq!(line.yield_to(id, &Asking::default()).and_then(|(job, _)| job).map(|job| job["id"].clone()), Some(sheet["id"].clone()));
        assert!(line.yield_to(id, &Asking::default()).is_some_and(|(job, _)| job.is_none()));
        assert_eq!(line.take_next(0).map(|job| job["id"].clone()), Some(file["id"].clone()));
        assert_eq!(line.state().len(), 2, "the page is not told of the folder's file among the jobs");
        assert!(line.busy());
    }

    #[test]
    fn what_was_prepared_goes_to_the_engine_once_and_is_not_kept() {
        let line = Line::default();
        let mut request = Map::new();
        request.insert("label".into(), json!("Repaint"));
        request.insert("prepared".into(), json!({"mask": "data:image/png;base64,AAAA"}));
        let first = line.submit("repaint", request.clone(), 1);
        line.submit("sheet", request, 1);
        let handed = line.take_next(0).expect("a job waits");
        assert_eq!(handed["request"]["prepared"]["mask"], json!("data:image/png;base64,AAAA"));
        let id = first["id"].as_str().unwrap_or_default().to_string();
        assert!(line.get(&id).is_some_and(|job| !job.request.contains_key("prepared") && job.request.contains_key("label")));
        // A job handed while another yields to it is not kept either.
        let (other, _) = line.yield_to(&id, &Asking::default()).expect("the job is there");
        assert_eq!(other.expect("the sheet runs meanwhile")["request"]["prepared"]["mask"], json!("data:image/png;base64,AAAA"));
        assert!(line.state().len() == 2 && line.with(|jobs| jobs.iter().all(|job| !job.request.contains_key("prepared"))));
    }

    fn asked(of: Value) -> Map<String, Value> {
        of.as_object().cloned().unwrap_or_default()
    }

    /// [GEN-099] [PLOT-013] Each job of the list has words of its own, as they were written.
    #[test]
    fn a_job_is_told_with_its_own_words() {
        let line = Line::default();
        let words = |job: Map<String, Value>| {
            let id = line.submit("sheet", job, 1)["id"].clone();
            line.state().into_iter().find(|one| one["id"] == id).expect("it is on the list")
        };
        let one = words(asked(json!({"prompt": "a coat, masterpiece", "own": {"prompt": " a coat "}, "width": 832, "height": 1216})));
        assert_eq!((one["words"].clone(), one["width"].clone(), one["height"].clone(), one["tries"].clone()), (json!("a coat"), json!(832), json!(1216), json!(false)));
        // Styles alone: nothing was written, the words put together say it.
        assert_eq!(words(asked(json!({"prompt": "masterpiece", "own": {"prompt": ""}})))["words"], json!("masterpiece"));
        // A plot has them in its cells, a trial of a merge says what it is, a song may have only its words.
        let plot = words(asked(json!({"cells": [{"prompt": "x", "own": {"prompt": "a boat"}, "merge": {"a": "one"}}]})));
        assert_eq!((plot["words"].clone(), plot["tries"].clone()), (json!("a boat"), json!(true)));
        // A comparison is made as a plot is and is Merge's, though its first picture is on no merge.
        for (cell, of_merge) in [(json!({"prompt": "a boat", "compare": {"at": 0, "labels": ["A alone", "B alone"]}}), true), (json!({"prompt": "a boat", "matrix": {"x": 0}}), false)] {
            let id = line.submit("matrix", asked(json!({"cells": [cell]})), 2)["id"].clone();
            let told = line.state().into_iter().find(|one| one["id"] == id).expect("it is on the list");
            assert_eq!(told["tries"], json!(of_merge));
        }
        assert_eq!(words(asked(json!({"prompt": "", "lyrics": "la la"})))["words"], json!("la la"));
        assert_eq!(words(asked(json!({"ids": ["a"], "cells": []})))["words"], json!(""));
        // Long words are cut by characters, not in the middle of one.
        assert_eq!(words(asked(json!({"prompt": "снег ".repeat(200)})))["words"].as_str().map(|words| words.chars().count()), Some(MOST_WORDS));
    }

    /// [GEN-100] What waits is taken out; what began meanwhile, and what was not named, stays.
    #[test]
    fn only_what_waits_is_dropped() {
        let line = Line::default();
        let ids: Vec<String> = (0..4).map(|_| line.submit("sheet", Map::new(), 1)["id"].as_str().unwrap_or_default().to_string()).collect();
        assert_eq!(line.take_next(0).map(|job| job["id"].clone()), Some(json!(ids[0])));
        let dropped = line.drop_waiting(&[ids[0].clone(), ids[1].clone(), ids[3].clone(), "gone".into()]);
        assert_eq!(dropped.iter().map(|job| job["id"].clone()).collect::<Vec<_>>(), vec![json!(ids[1]), json!(ids[3])]);
        let states: Vec<Value> = line.state().into_iter().map(|job| job["state"].clone()).collect();
        assert_eq!(states, vec![json!("running"), json!("cancelled"), json!("waiting"), json!("cancelled")]);
        assert!(line.drop_waiting(&[]).is_empty());
        assert_eq!(line.take_next(0).map(|job| job["id"].clone()), Some(json!(ids[2])));
    }

    /// [GEN-115] What the engine makes ready for later holds up nobody: a file of the watched folder
    /// goes before it and between two of its steps, what the user asked for before both.
    #[test]
    fn a_file_of_the_watched_folder_goes_before_what_is_made_ready_for_later() {
        let mut watched = Map::new();
        watched.insert("watched".into(), json!(true));
        let id = |job: &Value| job["id"].as_str().unwrap_or_default().to_string();
        for kind in AHEAD {
            let line = Line::default();
            let ready = id(&line.submit(kind, Map::new(), 8));
            assert!(line.busy() && !line.asked_for(), "{kind}");
            let first = id(&line.submit("finish", watched.clone(), 1));
            assert!(line.asked_for());
            assert_eq!(line.take_next(0).map(|job| id(&job)), Some(first.clone()), "{kind}");
            line.said(&first, &asked(json!({"state": "done"})));
            assert_eq!(line.take_next(0).map(|job| id(&job)), Some(ready.clone()));
            let file = id(&line.submit("finish", watched.clone(), 1));
            let sheet = id(&line.submit("sheet", Map::new(), 1));
            let next = || line.yield_to(&ready, &Asking::default()).and_then(|(job, _)| job).map(|job| id(&job));
            assert_eq!((next(), next(), next()), (Some(sheet), Some(file), None), "{kind}");
            assert_eq!(line.get(&ready).map(|job| job.state), Some("running".into()));
            // Stopped, it lets nothing go first.
            line.submit("finish", watched.clone(), 1);
            line.cancel(&ready);
            assert_eq!(next(), None);
        }
        // Half-way pictures are the user's own: the folder waits for them.
        let line = Line::default();
        line.submit("go_on", Map::new(), 1);
        assert!(line.asked_for());
    }

    /// [GEN-104] A job that failed among others is told of until something is asked for after it.
    #[test]
    fn a_failure_in_the_middle_of_the_queue_is_told_until_something_new_is_asked() {
        let line = Line::default();
        line.port_there(true);
        let failed = line.submit("sheet", Map::new(), 1)["id"].clone();
        line.submit("sheet", Map::new(), 1);
        line.take_next(0);
        line.port_there(false);
        let told = || line.state().into_iter().find(|job| job["id"] == failed).expect("it is remembered");
        assert_eq!((told()["state"].clone(), told()["error"].clone(), told().get("passed").cloned()), (json!("failed"), json!(STOPPED), None));
        // What waited is made, and the model is made ready by itself: neither was asked for since.
        let next = line.take_next(0).expect("the other one waits");
        line.said(next["id"].as_str().unwrap_or_default(), &asked(json!({"state": "done"})));
        line.submit("prepare", Map::new(), 1);
        assert!(told().get("passed").is_none());
        // [GEN-116] Nor are the half-way pictures the engine carries on by itself.
        line.submit("go_on", Map::new(), 1);
        assert!(told().get("passed").is_none());
        line.submit("sheet", Map::new(), 1);
        assert_eq!(told()["passed"], json!(true));
    }

    /// [GEN-250] A job whose answer was lost waits again, with what was prepared for it. Not one the engine
    /// has, nor one given to a later question, nor one of an engine that does not say what it has.
    #[test]
    fn a_job_the_engine_never_got_waits_again() {
        let line = Line::default();
        let asking = |number: u64, held: &[&String]| Asking { number, held: Some(held.iter().map(|id| id.to_string()).collect()) };
        let id = |job: &Value| job["id"].as_str().unwrap_or_default().to_string();
        let state = |id: &String| line.get(id).map(|job| job.state).unwrap_or_default();
        let lost = id(&line.submit("repaint", asked(json!({"prepared": {"mask": "AAAA"}})), 1));
        assert_eq!(line.take_next(1).map(|job| id(&job)), Some(lost.clone()));
        // The question before it, late on its way, and one that says nothing: it stays.
        line.with(|jobs| take_back_lost(jobs, &asking(1, &[])));
        line.with(|jobs| take_back_lost(jobs, &Asking { number: 5, held: None }));
        assert_eq!(state(&lost), "running");
        line.with(|jobs| take_back_lost(jobs, &asking(2, &[])));
        assert_eq!(state(&lost), "waiting");
        let again = line.take_next(2).expect("it waits again");
        assert_eq!((id(&again), again["request"]["prepared"]["mask"].clone()), (lost.clone(), json!("AAAA")));
        // Had by the engine, it is not given again, and nothing is kept for that any more.
        line.with(|jobs| take_back_lost(jobs, &asking(3, &[&lost])));
        assert!(state(&lost) == "running" && line.get(&lost).is_some_and(|job| job.sent.is_none()));
        // Lost while another yields to it: it is given at the next step. Cancelled meanwhile, it is over.
        let cards = id(&line.submit("card_pictures", Map::new(), 3));
        line.said(&lost, &asked(json!({"state": "done"})));
        line.take_next(4);
        let sheet = id(&line.submit("sheet", Map::new(), 1));
        let given = |number: u64| line.yield_to(&cards, &asking(number, &[&cards])).and_then(|(job, _)| job).map(|job| id(&job));
        assert_eq!((given(5), given(6)), (Some(sheet.clone()), Some(sheet.clone())));
        line.cancel(&sheet);
        assert_eq!((given(7), state(&sheet), state(&cards)), (None, "cancelled".into(), "running".into()));
    }
}
