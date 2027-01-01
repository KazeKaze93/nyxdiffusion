//! What the page asks of the pipelines (runs.rs, pipelines.rs), and the program as a run sees it.

use super::*;
use runs::{Ask, File, Out, Preset, Steps};

pub(super) fn routes() -> Router<Shared> {
    use axum::routing::post;
    Router::new()
        .route(&format!("{PREFIX}/runs"), get(told))
        .route(&format!("{PREFIX}/runs/plan"), post(plan))
        .route(&format!("{PREFIX}/runs/start"), post(start))
        .route(&format!("{PREFIX}/runs/accept"), post(accept))
        .route(&format!("{PREFIX}/runs/stop"), post(|state, body| act(state, body, Do::Stop)))
        .route(&format!("{PREFIX}/runs/go"), post(|state, body| act(state, body, Do::Go)))
        .route(&format!("{PREFIX}/runs/leave"), post(|state, body| act(state, body, Do::Leave)))
        .route(&format!("{PREFIX}/runs/retry"), post(|state, body| act(state, body, Do::Retry)))
        .route(&format!("{PREFIX}/runs/back"), post(|state, body| act(state, body, Do::Back)))
        .route(&format!("{PREFIX}/runs/cancel"), post(cancel))
        .route(&format!("{PREFIX}/pipelines"), get(pipelines_list))
        .route(&format!("{PREFIX}/pipelines/save"), post(|state, body| pipelines_do(state, body, pipelines::Pipelines::save)))
        .route(&format!("{PREFIX}/pipelines/rename"), post(|state, body| pipelines_do(state, body, pipelines::Pipelines::rename)))
        .route(&format!("{PREFIX}/pipelines/pin"), post(|state, body| pipelines_do(state, body, pipelines::Pipelines::pin)))
        .route(&format!("{PREFIX}/pipelines/delete"), post(|state, body| pipelines_do(state, body, pipelines::Pipelines::delete)))
        .route(&format!("{PREFIX}/pipelines/restore"), post(|state, body| pipelines_do(state, body, pipelines::Pipelines::restore)))
}

// ------------------------------------------------------------------ the program as a run sees it

/// `facts`: what the engine has, asked for before the look; None while there is no engine.
struct RunWorld {
    shared: Shared,
    facts: Option<Value>,
}

fn why(trouble: library::Trouble) -> String {
    match trouble {
        library::Trouble::Database(why) => why,
        library::Trouble::Busy => library::BUSY.into(),
        _ => "The library is not open yet: the engine opens it when it starts.".into(),
    }
}

const GONE: &str = "The picture is gone from the library.";

/// The checkpoint a picture was made with, when it is not among the engine's.
fn missing(params: Option<&Value>, models: &[String], sha_of: &dyn Fn(&str) -> String) -> Option<String> {
    let text = |key: &str| importing::text_or_empty(params.and_then(|params| params.get(key)));
    let code = text(checkpoint_names::HASH);
    let wanted = checkpoint_names::wanted(&text("model"), &code);
    (!wanted.is_empty() && checkpoint_names::find(&wanted, &code, models, sha_of).name.is_none()).then(|| library::model_file(&wanted))
}

fn models_of(facts: &Value) -> Vec<String> {
    facts.get("models").and_then(Value::as_array).into_iter().flatten().map(py::py_str).collect()
}

impl runs::World for RunWorld {
    fn engine(&self) -> bool {
        self.facts.is_some() && self.shared.worker.port().is_some()
    }

    fn refused(&self, draft: &str, steps: &Steps) -> Result<(), String> {
        let record = self.shared.library.record(draft).map_err(why)?.ok_or(GONE)?;
        let facts = self.facts.clone().unwrap_or_default();
        if !steps.needs_model() {
            return Ok(());
        }
        let sha_of = recipe_files::checkpoint_shas(&facts, &self.shared.model_index, &self.shared.hashes);
        match missing(record.get("params"), &models_of(&facts), &sha_of) {
            Some(name) => Err(format!("The checkpoint {name} is not here any more.")),
            None => Ok(()),
        }
    }

    fn submit(&self, draft: &str, how: &Value, mark: &str) -> String {
        let mut request = serde_json::Map::new();
        request.insert("ids".into(), json!([draft]));
        request.insert("how".into(), how.clone());
        request.insert("step".into(), json!(mark));
        importing::text_or_empty(self.shared.line.submit("finish", request, 1).get("id"))
    }

    fn job(&self, id: &str) -> watching::Stands {
        watching::World::job(&WatchWorld { shared: self.shared.clone(), facts: None }, id)
    }

    fn marked(&self, draft: &str, mark: &str) -> Result<Option<String>, String> {
        self.shared.library.marked(draft, mark).map_err(why)
    }

    fn adjust(&self, draft: &str, source: &str, preset: &Preset, mark: &str) -> Result<String, String> {
        let (library, packs, luts) = (&self.shared.library, self.shared.packs(), &self.shared.luts);
        let record = library.record(draft).map_err(why)?.ok_or(GONE)?;
        let (_, stack) = look_to_put(Some(&json!({"name": preset.look, "stack": preset.stack})), luts)?;
        if grade::needs_depth(&stack) {
            tokio::runtime::Handle::current().block_on(ensure_depth(&self.shared, source))?;
        }
        let run = addon_runner(&self.shared);
        let made = graded(library, &packs, luts, &record, source, &stack, &preset.look, mark, &run).map_err(why)??.ok_or(GONE)?;
        // As Adjust's own Keep: the picture stands with what was done to its colours.
        let _ = library.answer_mark(json!({"id": draft, "station": "letter"}).as_object().expect("an object"));
        Ok(importing::text_or_empty(made.get("id")))
    }

    fn export(&self, draft: &str, version: &str, out: &Out, n: usize, about: &dyn Fn(&File, &std::path::Path) -> bool) -> Result<File, String> {
        let (library, data) = (&self.shared.library, &self.shared.config.data);
        let settings = export::clean(Some(&out.settings))?;
        let material = export::material(&settings.mark, &Default::default(), data)?;
        let record = library.record(draft).map_err(why)?.ok_or(GONE)?;
        let item = export_item(library, draft, &record);
        let read = std::fs::read(library::picture_file(library.folder(), version, false)).map_err(|_| "A picture could not be read.")?;
        let made = export::made(&read, &settings, &material).ok_or("A picture could not be read.")?;
        let folder = export_folder(&self.shared, &out.folder);
        if std::fs::create_dir_all(&folder).is_err() || !folder.is_dir() {
            return Err("That folder cannot be written.".into());
        }
        let file = File { name: String::new(), folder: folder.to_string_lossy().into_owned(), sha: saved::sha_of(&made.bytes), size: made.bytes.len() as u64, width: made.width, height: made.height };
        let part = folder.join(format!("{}.part", new_id()));
        let stem = export::name_of(&settings.names, &item, n);
        let (mut taken, mut noted) = (Default::default(), true);
        let name = || {
            let name = export::unique(&stem, settings.format.ending(), &mut taken, Some(&folder));
            noted = noted && about(&File { name: name.clone(), ..file.clone() }, &part);
            name
        };
        let written = export::whole_file_by(&folder, &part, name, |to| std::io::Write::write_all(to, &made.bytes));
        let name = written.map_err(|_| "The export could not be written.")?;
        if !noted {
            eprintln!("An export of a pipeline was written and could not be noted: {name}");
        }
        saved::keep(data, &file.sha, file.size, version, &name, &settings.told());
        Ok(File { name, ..file })
    }

    fn room(&self, folder: Option<&str>) -> Option<u64> {
        let here = storage::free_space(&self.shared.config.data);
        let there = folder.and_then(|folder| storage::free_space(&export_folder(&self.shared, folder)));
        here.into_iter().chain(there).min()
    }
}

/// Looks after the runs from now on, while the program goes.
pub(super) fn work(shared: &Shared) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
    let shared = shared.clone();
    runtime.spawn(async move {
        loop {
            let busy = shared.runs.at_work();
            tokio::time::sleep(std::time::Duration::from_secs_f64(if busy { runs::SOON } else { runs::LATER })).await;
            if !shared.runs.at_work() {
                continue;
            }
            engine_gone(&shared);
            let facts = if shared.runs.wants_engine() { facts_of(&shared).await.ok() } else { None };
            let world = RunWorld { shared: shared.clone(), facts };
            let _ = tokio::task::spawn_blocking(move || world.shared.runs.look(py::seconds_now(), &world)).await;
        }
    });
}

// ------------------------------------------------------------------ what the page asks

/// How the runs stand, with the progress of the pictures in the engine's hands.
async fn answer(shared: &Shared) -> Value {
    engine_gone(shared);
    if !shared.runs.jobs().is_empty() {
        if let Some(live) = ask_engine(shared, axum::http::Method::GET, "/worker/jobs/live", None, std::time::Duration::from_secs(2)).await {
            shared.line.live(live.get("jobs").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]));
        }
    }
    let runs = shared.runs.clone();
    let mut told = on_files(move || runs.told(py::seconds_now())).await;
    for item in told["runs"].as_array_mut().into_iter().flatten().filter_map(|run| run["items"].as_array_mut()).flatten().filter_map(Value::as_object_mut) {
        let job = importing::text_or_empty(item.get("job"));
        let Some(job) = (!job.is_empty()).then(|| shared.line.get(&job)).flatten() else { continue };
        let said = job.describe();
        item.insert("queued".into(), json!(job.state == "waiting"));
        for key in ["progress", "share"] {
            if let Some(one) = said.get(key) {
                item.insert(key.into(), one.clone());
            }
        }
        if let Some(stage) = said.get("stage") {
            item.insert("doing".into(), stage.clone());
        }
    }
    told["engine"] = json!(shared.worker.port().is_some());
    told
}

async fn told(State(shared): State<Shared>) -> Response {
    answered(200, answer(&shared).await)
}

fn steps_of(given: &serde_json::Map<String, Value>) -> Steps {
    given.get("steps").and_then(|steps| serde_json::from_value(steps.clone()).ok()).unwrap_or_default()
}

fn ids_of(given: &serde_json::Map<String, Value>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    given.get("ids").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).filter(|id| seen.insert(*id)).take(export::MOST).map(str::to_string).collect()
}

/// Why a run cannot start: a word the page knows where to show, and the sentence.
struct Stopped(&'static str, String);

fn stopped(kind: &'static str, why: impl Into<String>) -> Stopped {
    Stopped(kind, why.into())
}

/// The steps as they will be done: Hires fix cleaned as a finish cleans it, the preset as it is now
/// (or as it was, when the steps bring it), the export checked, its folder named.
fn checked(shared: &Shared, mut steps: Steps, facts: Option<&Value>) -> (Steps, Option<Stopped>) {
    let mut why = steps.nothing().then(|| stopped("nothing", "Every step is off."));
    if steps.hires.on {
        match facts {
            Some(facts) => steps.hires.how = request::clean_finish(&steps.hires.how, facts),
            None => why = why.or(Some(stopped("engine", "Hires fix needs the engine, and it is not running. The other steps can be done without it."))),
        }
    }
    if steps.adjust.on {
        if !steps.adjust.stack.is_object() {
            let look = shared.looks.list().into_iter().find(|look| look.get("name").and_then(Value::as_str) == Some(steps.adjust.look.as_str()));
            steps.adjust.stack = look.and_then(|look| look.get("stack").cloned()).unwrap_or_default();
        }
        let (named, known) = (!steps.adjust.look.is_empty(), steps.adjust.stack.is_object());
        match look_to_put(Some(&json!({"name": steps.adjust.look, "stack": steps.adjust.stack})), &shared.luts) {
            _ if !named => why = why.or(Some(stopped("preset", "Choose an Adjust preset or turn that step off."))),
            _ if !known => why = why.or(Some(stopped("preset", format!("The preset “{}” is not here any more. Choose another one or turn that step off.", steps.adjust.look)))),
            Ok((_, stack)) => steps.adjust.stack = stack,
            Err(said) => why = why.or(Some(stopped("preset", said))),
        }
    }
    if steps.export.on {
        if let Some(settings) = steps.export.settings.as_object_mut() {
            settings.remove("mark");
        }
        if let Err(said) = export::clean(Some(&steps.export.settings)) {
            why = why.or(Some(stopped("settings", said)));
        }
        let folder = export_folder(shared, &steps.export.folder);
        if folder.is_absolute() {
            steps.export.folder = folder.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        } else {
            why = why.or(Some(stopped("folder", "Give the folder's full path.")));
        }
    }
    (steps, why)
}

/// The drafts of a batch asked for, in the order given, with their records.
fn drafts(library: &library::Library, sheet: &str, ids: &[String]) -> Result<Vec<serde_json::Map<String, Value>>, library::Trouble> {
    let mut there: std::collections::HashMap<_, _> = library.records(ids)?.into_iter().collect();
    let right = |record: &serde_json::Map<String, Value>| {
        record.get("kind").and_then(Value::as_str).unwrap_or("draft") == "draft"
            && record.get("sheet").and_then(Value::as_str) == Some(sheet)
            && !["early", "video", "audio", "mesh"].iter().any(|key| library::truthy(record.get(*key)))
            && !library::truthy(record.get("params").and_then(|params| params.get("page")))
    };
    Ok(ids.iter().filter_map(|id| there.remove(id)).filter(right).collect())
}

/// What a run would do, worked out before it starts.
struct Plan {
    steps: Steps,
    pictures: Vec<serde_json::Map<String, Value>>,
    why: Option<Stopped>,
    missing: Vec<(String, usize)>,
    names: Vec<String>,
    size: (u32, u32),
    bytes: u64,
    free: Option<u64>,
}

/// MB as the page writes them.
fn megabytes(bytes: u64) -> u64 {
    bytes / (1024 * 1024)
}

async fn planned(shared: &Shared, given: &serde_json::Map<String, Value>) -> Result<Plan, Response> {
    let steps = steps_of(given);
    let facts = if steps.hires.on { facts_of(shared).await.ok() } else { None };
    let (sheet, ids, again) = (importing::text_or_empty(given.get("sheet")), ids_of(given), given.get("again") == Some(&json!(true)));
    let shared_here = shared.clone();
    ask_library(shared, move |library, _| {
        let shared = shared_here;
        let (steps, mut why) = checked(&shared, steps, facts.as_ref());
        let pictures = drafts(library, &sheet, &ids)?;
        let mut missed = Vec::new();
        if let Some(facts) = facts.as_ref().filter(|_| steps.needs_model()) {
            let sha_of = recipe_files::checkpoint_shas(facts, &shared.model_index, &shared.hashes);
            let models = models_of(facts);
            missed = runs::counted(pictures.iter().filter_map(|record| missing(record.get("params"), &models, &sha_of)));
            if !missed.is_empty() {
                why = why.or(Some(stopped("model", "The checkpoint of these pictures is missing. Without Hires fix the other steps can be done.")));
            }
        }
        let scale = if steps.hires.on { steps.hires.how.get("scale").and_then(Value::as_f64).unwrap_or(1.0) } else { 1.0 };
        let side = |record: &serde_json::Map<String, Value>, key: &str| {
            let side = record.get(key).and_then(Value::as_f64).unwrap_or(0.0);
            // As Hires fix rounds them: to whole eights.
            if scale == 1.0 { side as u32 } else { ((side * scale / 8.0).round() * 8.0) as u32 }
        };
        let settings = steps.export.on.then(|| export::clean(Some(&steps.export.settings)).ok()).flatten();
        let (mut names, mut size, mut bytes, mut kept) = (Vec::new(), (0, 0), 0, 0u64);
        for (at, record) in pictures.iter().enumerate() {
            let (width, height) = (side(record, "width"), side(record, "height"));
            // The versions stay in the library as PNG, beside the files.
            kept += (u64::from(width) * u64::from(height)) * 3 / 2 * (u64::from(steps.hires.on) + u64::from(steps.adjust.on));
            let out = settings.as_ref().map_or((width, height), |settings| export::sized(width, height, settings.long_side));
            bytes += settings.as_ref().map_or(0, |settings| runs::weight(out.0, out.1, settings));
            if at == 0 {
                size = out;
            }
        }
        if let Some(settings) = &settings {
            let items: Vec<export::Item> = pictures.iter().map(|record| export_item(library, &importing::text_or_empty(record.get("id")), record)).collect();
            names = runs::names(&items, settings, std::path::Path::new(&steps.export.folder), shared.runs.next_number(&sheet, again));
        }
        let here = storage::free_space(&shared.config.data);
        let there = if steps.export.on { storage::free_space(std::path::Path::new(&steps.export.folder)) } else { None };
        let full = |free: Option<u64>, needs: u64| free.filter(|free| *free < needs.saturating_add(runs::ROOM));
        if let Some(free) = full(there, bytes) {
            why = why.or(Some(stopped("disk", format!("The disk of this folder has {} MB free, and {} MB always stay free. Choose another folder.", megabytes(free), megabytes(runs::ROOM)))));
        } else if let Some(free) = full(here, kept) {
            why = why.or(Some(stopped("library", format!("The disk of the library has {} MB free, and {} MB always stay free.", megabytes(free), megabytes(runs::ROOM)))));
        }
        if pictures.is_empty() {
            why = why.or(Some(stopped("none", "Pick pictures of this batch first.")));
        }
        Ok(Plan { steps, pictures, why, missing: missed, names, size, bytes, free: there.or(here) })
    })
    .await
}

/// POST /runs/plan {"sheet", "ids", "steps", "again"}: what would be done, nothing begun.
async fn plan(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    match planned(&shared, &object_of(&body)).await {
        Ok(plan) => {
            let missing: Vec<Value> = plan.missing.iter().map(|(name, count)| json!({"name": name, "count": count})).collect();
            answered(200, json!({"pictures": plan.pictures.len(), "files": plan.names, "folder": plan.steps.export.folder, "width": plan.size.0, "height": plan.size.1,
                                 "bytes": plan.bytes, "free": plan.free, "missing": missing, "steps": plan.steps,
                                 "stop": plan.why.as_ref().map(|why| why.0), "why": plan.why.as_ref().map(|why| why.1.clone())}))
        }
        Err(response) => response,
    }
}

fn picked_before(pictures: &[serde_json::Map<String, Value>]) -> Vec<(String, bool)> {
    pictures.iter().map(|record| (importing::text_or_empty(record.get("id")), library::truthy(record.get("picked")))).collect()
}

/// The pictures of a run are picked ones from now on, as if the user had pressed them.
async fn pick(shared: &Shared, pictures: &[(String, bool)], picked: bool) {
    let ids: Vec<String> = pictures.iter().filter(|(_, was)| *was != picked).map(|(id, _)| id.clone()).collect();
    if !ids.is_empty() {
        let body = serde_json::Map::from_iter([("ids".to_string(), json!(ids)), ("picked".to_string(), json!(picked))]);
        let _ = ask_library(shared, move |library, _| library.answer_mark(&body)).await;
    }
}

/// POST /runs/start {"key", "sheet", "ids", "steps", "name", "hold", "trial", "again"}: the pictures of
/// one batch put through the steps. The same key is the same order.
async fn start(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let plan = match planned(&shared, &given).await {
        Ok(plan) => plan,
        Err(response) => return response,
    };
    if let Some(Stopped(kind, why)) = plan.why {
        return answered(400, json!({"error": why, "stop": kind}));
    }
    let pictures = picked_before(&plan.pictures);
    let (name, flag) = (importing::text_or_empty(given.get("name")), |key: &str| given.get(key) == Some(&json!(true)));
    let ask = Ask {
        key: importing::text_or_empty(given.get("key")).chars().take(100).collect(),
        sheet: importing::text_or_empty(given.get("sheet")),
        pictures: pictures.clone(),
        steps: plan.steps.clone(),
        name: name.clone(),
        hold: given.get("hold").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 30.0),
        trial: flag("trial"),
        again: flag("again"),
    };
    let here = shared.clone();
    let begun = on_files(move || {
        let id = here.runs.start(ask, py::seconds_now())?;
        here.pipelines.used(&name, &plan.steps);
        Ok::<String, String>(id)
    })
    .await;
    match begun {
        Ok(id) => {
            pick(&shared, &pictures, true).await;
            let mut told = answer(&shared).await;
            told["run"] = json!(id);
            answered(200, told)
        }
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /runs/accept {"run", "sheet", "ids", "steps"}: the trial counts, the other pictures follow.
async fn accept(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let mut given = object_of(&body);
    let id = importing::text_or_empty(given.get("run"));
    let Some(run) = shared.runs.get(&id) else { return answered(404, json!({"error": "That run is not here any more."})) };
    given.insert("sheet".into(), json!(run.sheet));
    let plan = match planned(&shared, &given).await {
        Ok(plan) => plan,
        Err(response) => return response,
    };
    // Without another picture to make there is nothing that could be in the way but the steps.
    if let Some(Stopped(kind, why)) = plan.why.filter(|why| why.0 != "none") {
        return answered(400, json!({"error": why, "stop": kind}));
    }
    let rest = picked_before(&plan.pictures).into_iter().filter(|(one, _)| *one != run.trial).collect();
    let here = shared.clone();
    match on_files(move || here.runs.accept(&id, plan.steps.clone(), rest).map(|()| here.pipelines.used(&run.name, &plan.steps))).await {
        Ok(()) => answered(200, answer(&shared).await),
        Err(why) => answered(400, json!({"error": why})),
    }
}

enum Do {
    Stop,
    Go,
    Leave,
    Retry,
    Back,
}

async fn act(State(shared): State<Shared>, body: axum::body::Bytes, what: Do) -> Response {
    let given = object_of(&body);
    let (id, ids, runs) = (importing::text_or_empty(given.get("run")), ids_of(&given), shared.runs.clone());
    let done = on_files(move || match what {
        Do::Stop => runs.stop(&id).map(|()| Vec::new()),
        Do::Go => runs.go(&id).map(|()| Vec::new()),
        Do::Leave => runs.leave(&id).map(|()| Vec::new()),
        Do::Retry => runs.retry(&id).map(|()| Vec::new()),
        Do::Back => runs.back(&id, &ids),
    })
    .await;
    match done {
        Ok(unpick) => {
            pick(&shared, &unpick.into_iter().map(|id| (id, true)).collect::<Vec<_>>(), false).await;
            answered(200, answer(&shared).await)
        }
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /runs/cancel {"run"}: the trial given up, its job with it.
async fn cancel(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (id, runs) = (importing::text_or_empty(object_of(&body).get("run")), shared.runs.clone());
    match on_files(move || runs.give_up(&id)).await {
        Ok(job) => {
            if !job.is_empty() {
                let body = axum::body::Bytes::from(json!({"job": job}).to_string());
                let _ = jobs_cancel(State(shared.clone()), body).await;
            }
            answered(200, answer(&shared).await)
        }
        Err(why) => answered(400, json!({"error": why})),
    }
}

async fn pipelines_list(State(shared): State<Shared>) -> Response {
    let kept = shared.pipelines.clone();
    answered(200, on_files(move || kept.list()).await)
}

async fn pipelines_do(State(shared): State<Shared>, body: axum::body::Bytes, what: fn(&pipelines::Pipelines, &serde_json::Map<String, Value>) -> (u16, Value)) -> Response {
    let (kept, given) = (shared.pipelines.clone(), object_of(&body));
    let (status, told) = on_files(move || what(&kept, &given)).await;
    answered(status, told)
}

