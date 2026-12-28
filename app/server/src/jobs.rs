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

use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::Notify;


/// Finished jobs remembered, for the page to show what happened.
pub const KEEP: usize = 30;
/// Kinds that let the jobs asked meanwhile go first.
pub const YIELDING: [&str; 4] = ["card_pictures", "go_on", "prepare", "turbo"];
/// How long the engine's question for the next job is held when there is none.
pub const NEXT_WAIT: Duration = Duration::from_secs(25);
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
    /// The engine's own description, last said: for a job in its hands or ended by it.
    pub said: Option<Map<String, Value>>,
}

impl Job {
    /// `Job.describe()`: the engine's own word for a job it holds or ended, else (a job not yet
    /// in its hands) as Job.describe gives it with nothing made yet.
    pub fn describe(&self) -> Value {
        if let Some(said) = &self.said {
            let mut said = said.clone();
            said.insert("state".into(), json!(self.state));
            if let Some(error) = &self.failed_here {
                said.insert("error".into(), json!(error));
            }
            return Value::Object(said);
        }
        // Nothing made yet: the engine says what a job made once it holds it.
        let progress = if self.state == "done" { 1.0 } else { 0.0 };
        let text = |key: &str| self.request.get(key).cloned().unwrap_or(json!(""));
        let tiles = self.kind == "finish" && self.request.get("how").and_then(|how| how.get("tiles")).is_some_and(|tiles| crate::library::truthy(Some(tiles)));
        let cards = if self.kind == "card_pictures" {
            self.request.get("cards").filter(|cards| crate::library::truthy(Some(cards))).cloned().unwrap_or(json!([]))
        } else {
            json!([])
        };
        json!({"id": self.id, "kind": self.kind, "state": self.state, "total": self.total, "done": 0,
               "progress": progress, "error": self.failed_here.clone().unwrap_or_default(), "pictures": [],
               "sheet": text("sheet"), "label": text("label"), "current": text("current"),
               "currentCategory": text("current_category"), "each": self.request.get("each").cloned().unwrap_or(json!(0)),
               "notes": {}, "tiles": tiles, "cards": cards})
    }

    /// A file of the watched folder (watching.rs): it goes after everything the user asked for,
    /// and the page is not told of it among the jobs.
    fn watched(&self) -> bool {
        crate::library::truthy(self.request.get(crate::library::WATCHED))
    }

    fn finished(&self) -> bool {
        matches!(self.state.as_str(), "done" | "failed" | "cancelled")
    }

    /// What the engine needs to run it.
    fn handed(&self) -> Value {
        json!({"id": self.id, "kind": self.kind, "request": self.request, "total": self.total})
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

/// The jobs the engine held, failed: it stopped.
fn fail_held(jobs: &mut [Job]) {
    for job in jobs.iter_mut().filter(|job| matches!(job.state.as_str(), "running" | "paused")) {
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
        };
        let described = job.describe();
        self.with(|jobs| {
            if job.watched() {
                // The ledger of the folder has read how the last one ended.
                jobs.retain(|one| !(one.watched() && one.finished()));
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

    /// The oldest waiting job, marked running, one of the watched folder only when there is no
    /// other; None when there is none.
    fn take_next(&self) -> Option<Value> {
        self.with(|jobs| {
            let waits = |watched: bool| jobs.iter().position(|one| one.state == "waiting" && one.watched() == watched);
            let at = waits(false).or_else(|| waits(true))?;
            let job = &mut jobs[at];
            job.state = "running".into();
            let handed = job.handed();
            // What was made before the pass is the engine's now: not kept here as well.
            job.request.shift_remove("prepared");
            Some(handed)
        })
    }

    /// The oldest waiting job for the engine, waiting up to `wait` for one.
    pub async fn next(&self, wait: Duration) -> Option<Value> {
        let until = tokio::time::Instant::now() + wait;
        loop {
            let woken = self.wake.notified();
            if let Some(job) = self.take_next() {
                return Some(job);
            }
            if tokio::time::timeout_at(until, woken).await.is_err() {
                return self.take_next();
            }
        }
    }

    /// `Queue.let_others_go`, one step: the job asked meanwhile that runs now while this one is
    /// paused, or None (this one runs again). With it, whether this one was told to stop.
    pub fn yield_to(&self, id: &str) -> Option<(Option<Value>, bool)> {
        self.with(|jobs| {
            let at = jobs.iter().position(|one| one.id == id)?;
            let stop = jobs[at].stop;
            let other = if stop { None } else { jobs.iter().position(|one| one.state == "waiting" && !one.watched() && !YIELDING.contains(&one.kind.as_str())) };
            match other {
                None => {
                    if jobs[at].state == "paused" {
                        jobs[at].state = "running".into();
                    }
                    Some((None, stop))
                }
                Some(other) => {
                    jobs[at].state = "paused".into();
                    jobs[other].state = "running".into();
                    let handed = jobs[other].handed();
                    jobs[other].request.shift_remove("prepared");
                    Some((Some(handed), stop))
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

    /// `Queue.state`: every remembered job, oldest first. Those of the watched folder are told by
    /// GET /watching.
    pub fn state(&self) -> Vec<Value> {
        self.with(|jobs| jobs.iter().filter(|job| !job.watched()).map(|job| job.describe()).collect())
    }

    /// `Queue.busy`.
    pub fn busy(&self) -> bool {
        self.with(|jobs| jobs.iter().any(|job| matches!(job.state.as_str(), "waiting" | "running" | "paused")))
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
        assert_eq!(line.take_next().map(|job| job["id"].clone()), Some(previews["id"].clone()));
        // The previews let the user's batch go first, not the folder's file.
        let id = previews["id"].as_str().unwrap_or_default();
        assert_eq!(line.yield_to(id).and_then(|(job, _)| job).map(|job| job["id"].clone()), Some(sheet["id"].clone()));
        assert!(line.yield_to(id).is_some_and(|(job, _)| job.is_none()));
        assert_eq!(line.take_next().map(|job| job["id"].clone()), Some(file["id"].clone()));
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
        let handed = line.take_next().expect("a job waits");
        assert_eq!(handed["request"]["prepared"]["mask"], json!("data:image/png;base64,AAAA"));
        let id = first["id"].as_str().unwrap_or_default().to_string();
        assert!(line.get(&id).is_some_and(|job| !job.request.contains_key("prepared") && job.request.contains_key("label")));
        // A job handed while another yields to it is not kept either.
        let (other, _) = line.yield_to(&id).expect("the job is there");
        assert_eq!(other.expect("the sheet runs meanwhile")["request"]["prepared"]["mask"], json!("data:image/png;base64,AAAA"));
        assert!(line.state().len() == 2 && line.with(|jobs| jobs.iter().all(|job| !job.request.contains_key("prepared"))));
    }
}
