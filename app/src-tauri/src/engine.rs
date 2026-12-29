//! The engine: nyxdiffusion/engine.py on the copy of ComfyUI's core, run by NyxDiffusion's own
//! Python, hidden, with its output in Logs/engine.log. The own Python is installed first when it
//! is not there yet. It listens on a port of its own; the page is served by the app's server
//! (nyxd-server), which passes on to the engine what it does not answer itself.
//! The shell waits for the page to answer, then shows it. When the engine stops on its own after
//! it was ready, it is started again, up to three times with a pause that grows (`again`); a run
//! of ten minutes counts the tries anew. An add-on that ends the engine while its code is loaded
//! is left out by the next start, so that one is made too. Else, when it stops while starting (a
//! broken setup is not mended by trying again), the shell says so and keeps the log's last lines.
//! Each start writes engine.log; the logs of the four runs before are kept (`turn_logs`).

use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::detect;
use crate::job::Job;
use crate::places::Places;
use crate::python::{self, OwnPython};
use crate::settings::{self, Settings};

const KEPT_LINES: usize = 5000;
const STARTING_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// The pauses before the engine is started again after it stopped on its own, one per try.
const PAUSES: [u64; 3] = [2, 8, 30];
/// A run at least this long counts the tries from the first again.
const RAN_LONG: Duration = Duration::from_secs(10 * 60);
/// The core's own arguments (after --) on the processor. PyTorch's attention takes a third less
/// time there than the one the core picks without a card (SD 1.5: 1.8 s a step against 2.8);
/// bfloat16 was no faster, and is very slow on processors without it.
const ON_PROCESSOR: [&str; 2] = ["--cpu", "--use-pytorch-cross-attention"];
/// The logs kept of the runs before this one: engine.1.log (the last) to engine.4.log.
const OLD_LOGS: usize = 4;

/// After the engine stopped on its own, having been ready for `ran`, with `tries` starts again
/// behind it: the tries counted with this one and the pause before it, or None when it is not
/// started again.
pub fn again(tries: u32, ran: Duration) -> Option<(u32, Duration)> {
    let tries = if ran >= RAN_LONG { 0 } else { tries };
    PAUSES.get(tries as usize).map(|pause| (tries + 1, Duration::from_secs(*pause)))
}

/// The engine's logs moved on by one run before a start writes engine.log anew: engine.log to
/// engine.1.log and so on, the oldest dropped. engine.previous.log, the one log older versions
/// kept, goes too.
pub fn turn_logs(logs: &Path) {
    let name = |number: usize| if number == 0 { logs.join("engine.log") } else { logs.join(format!("engine.{number}.log")) };
    let _ = std::fs::remove_file(name(OLD_LOGS));
    for number in (0..OLD_LOGS).rev() {
        let _ = std::fs::rename(name(number), name(number + 1));
    }
    let _ = std::fs::remove_file(logs.join("engine.previous.log"));
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Stopped,
    Starting,
    Ready,
    Failed,
}

#[derive(Serialize, Clone)]
pub struct Status {
    pub phase: Phase,
    pub message: String,
    pub url: String,
    pub lines: Vec<String>,
}

#[derive(Serialize, Clone)]
struct Line {
    line: String,
}

struct Inner {
    phase: Phase,
    message: String,
    url: String,
    run: u64,
    job: Option<Arc<Job>>,
    /// How many times in a row the engine was started again after it stopped on its own.
    tries: u32,
}

pub struct Engine {
    inner: Mutex<Inner>,
    lines: Arc<Mutex<VecDeque<String>>>,
    /// Where the app's server passes on what it does not answer itself.
    worker: nyxd_server::Worker,
    /// The port of the app's server: the page's address.
    page_port: u16,
    /// Given to the engine (NYXD_WORKER_KEY): it answers only requests that carry it.
    worker_key: String,
}

impl Engine {
    pub fn new(worker: nyxd_server::Worker, page_port: u16, worker_key: String) -> Engine {
        Engine {
            inner: Mutex::new(Inner { phase: Phase::Stopped, message: String::new(), url: String::new(), run: 0, job: None, tries: 0 }),
            lines: Arc::new(Mutex::new(VecDeque::new())),
            worker,
            page_port,
            worker_key,
        }
    }

    pub fn status(&self) -> Status {
        let inner = self.inner.lock().unwrap();
        let lines = self.lines.lock().unwrap();
        let skip = lines.len().saturating_sub(40);
        Status {
            phase: inner.phase,
            message: inner.message.clone(),
            url: inner.url.clone(),
            lines: lines.iter().skip(skip).cloned().collect(),
        }
    }

    /// Every line kept of this start: the install's and the engine's, for the log window.
    pub fn lines(&self) -> Vec<String> {
        self.lines.lock().unwrap().iter().cloned().collect()
    }

    pub fn phase(&self) -> Phase {
        self.inner.lock().unwrap().phase
    }

    /// Start the engine unless it is starting or running already.
    pub fn start(&self, app: &AppHandle) {
        let run = {
            let mut inner = self.inner.lock().unwrap();
            if matches!(inner.phase, Phase::Starting | Phase::Ready) {
                return;
            }
            inner.run += 1;
            inner.phase = Phase::Starting;
            inner.message = "Starting the engine".into();
            inner.url.clear();
            inner.tries = 0;
            inner.run
        };
        self.lines.lock().unwrap().clear();
        let app = app.clone();
        std::thread::spawn(move || {
            // Each run hands on the next one when the engine is started again.
            let mut run = run;
            while let Some(next) = run_engine(app.clone(), run) {
                run = next;
            }
        });
    }

    /// Stop the engine and everything it started. It is not said to have failed.
    pub fn stop(&self) {
        if let Some(job) = self.let_go() {
            job.kill();
        }
    }

    /// The same before the app itself ends: only when nothing of it runs any more.
    pub fn stop_whole(&self) {
        if let Some(job) = self.let_go() {
            job.end();
        }
    }

    fn let_go(&self) -> Option<Arc<Job>> {
        self.worker.clear();
        let mut inner = self.inner.lock().unwrap();
        inner.run += 1;
        inner.phase = Phase::Stopped;
        inner.message.clear();
        inner.url.clear();
        inner.job.take()
    }

    fn is_current(&self, run: u64) -> bool {
        self.inner.lock().unwrap().run == run
    }

    fn set(&self, run: u64, phase: Phase, message: &str) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if inner.run != run {
            return false;
        }
        inner.phase = phase;
        inner.message = message.to_string();
        true
    }
}

/// Why the new packages did not arrive, for a dialog: too little room is said, anything else is
/// in uv's words in the log.
fn kept_back_why(why: &str, words: &crate::words::Words) -> String {
    let numbers: Vec<&str> = why.split(' ').filter(|word| word.parse::<f64>().is_ok()).collect();
    match numbers[..] {
        [needed, free] if why.starts_with("The Python packages need") => {
            words.tr("The Python packages need {0} GB of free space, and the disk has {1} GB.").replace("{0}", needed).replace("{1}", free)
        }
        _ => words.tr("The engine's log says why."),
    }
}

pub fn free_port(wanted: u16) -> u16 {
    if wanted != 0 && TcpListener::bind(("127.0.0.1", wanted)).is_ok() {
        return wanted;
    }
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .unwrap_or(settings::DEFAULT_PORT)
}

/// A free port for the engine, never one of those the system gives to outgoing connections (from
/// 32768 on Linux, 49152 on Windows), as launch.py chooses it: one of them can be taken between
/// this and the engine's listening.
fn worker_port() -> u16 {
    use std::hash::{BuildHasher, Hasher};
    let start = std::collections::hash_map::RandomState::new().build_hasher().finish() % 12000;
    (0..200u64)
        .map(|step| 20000 + ((start + step * 61) % 12000) as u16)
        .find(|port| TcpListener::bind(("127.0.0.1", *port)).is_ok())
        .unwrap_or_else(|| free_port(0))
}

/// Whether NyxDiffusion answers on the port: one plain HTTP request, no client library, with
/// the key the engine was given (it refuses a request without it).
fn answers(port: u16, key: &str) -> bool {
    let Ok(address) = format!("127.0.0.1:{port}").parse() else { return false };
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(500)) else { return false };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    if stream
        .write_all(format!("GET /nyxdiffusion/options HTTP/1.0\r\nHost: 127.0.0.1\r\n{}: {key}\r\nConnection: close\r\n\r\n", nyxd_server::WORKER_KEY).as_bytes())
        .is_err()
    {
        return false;
    }
    let mut head = [0u8; 16];
    let mut read = 0;
    while read < head.len() {
        match stream.read(&mut head[read..]) {
            Ok(0) | Err(_) => break,
            Ok(count) => read += count,
        }
    }
    let head = String::from_utf8_lossy(&head[..read]);
    head.starts_with("HTTP/1.") && head.get(8..).is_some_and(|rest| rest.trim_start().starts_with("200"))
}

/// A line without the terminal's colour codes (ESC [ ... letter), which ComfyUI's log writes.
fn plain(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for code in chars.by_ref() {
                if code.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

type Lines = Arc<Mutex<VecDeque<String>>>;
type Log = Arc<Mutex<Option<File>>>;

/// One line of the engine (or of the install before it): into the log, the kept lines and the
/// app's own page.
fn record(lines: &Lines, log: &Log, app: &AppHandle, line: String) {
    if let Some(file) = log.lock().unwrap().as_mut() {
        let _ = writeln!(file, "{line}");
    }
    if line.is_empty() {
        return;
    }
    {
        let mut kept = lines.lock().unwrap();
        kept.push_back(line.clone());
        while kept.len() > KEPT_LINES {
            kept.pop_front();
        }
    }
    let _ = app.emit("engine-line", Line { line });
}

/// The engine failed: said on the start page, and not started again (no next run).
fn fail(app: &AppHandle, run: u64, message: &str) -> Option<u64> {
    let state = app.state::<crate::AppState>();
    state.places.note(&format!("engine failed: {message}"));
    if state.engine.set(run, Phase::Failed, message) {
        state.engine.worker.clear();
        crate::show_splash(app, "failed");
    }
    None
}

/// The add-on whose code was being loaded when the engine ended, by its name, "" for none
/// (nyxdiffusion/addons.py, `loading`). The next start leaves it out and switches it off.
fn ended_by(library: &Path) -> String {
    let read = |path: &Path| std::fs::read_to_string(path).ok().and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
    let Some(id) = read(&library.join("addons-loading.json")).and_then(|kept| kept["loading"].as_str().map(str::to_string)) else { return String::new() };
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        return String::new();
    }
    let name = read(&library.join("addons").join(&id).join("nyxdiffusion-addon.json")).and_then(|about| about["name"].as_str().map(|name| name.trim().to_string()));
    name.filter(|name| !name.is_empty()).unwrap_or(id)
}

/// One run of the engine, to its end. The number of the next run when it is started again.
fn run_engine(app: AppHandle, run: u64) -> Option<u64> {
    let state = app.state::<crate::AppState>();
    let places: &Places = &state.places;
    let engine = &state.engine;

    let (settings, install): (Settings, _) = settings::load(&places.settings).unwrap_or_default().migrated();
    if let Some(install) = install {
        // A settings file of a version that ran on a ComfyUI install: what NyxDiffusion read
        // there is copied once into its own folders, and the file is written anew without it.
        engine.set(run, Phase::Starting, "Copying the Style Grid's packs and the tools' models from ComfyUI: once");
        match detect::copy_from_comfyui(&install, &places.tool_folders()) {
            Ok(copied) => {
                places.note(&format!("copied {copied} files from {}", install.display()));
                if let Err(error) = settings::save(&places.settings, &settings) {
                    places.note(&format!("settings not written: {error}"));
                }
            }
            // The file still names the install: the next start goes on with what is missing.
            Err(error) => places.note(&format!("copying from {} failed: {error}", install.display())),
        }
    }
    // Said before anything is read or written: the engine and the server refuse such a library too.
    if nyxd_server::library::is_newer(&places.library) {
        return fail(&app, run, "This library was kept by a newer NyxDiffusion, and this version cannot read it. Nothing in it was changed: install the newer version again.");
    }
    if !settings.has_models() {
        return fail(&app, run, "No folder of models to run with. Choose it in Settings.");
    }
    let Some(core) = places.core() else {
        return fail(&app, run, "The copy of ComfyUI's core is missing: reinstall NyxDiffusion.");
    };
    let script = places.own_engine();
    if !script.is_file() {
        return fail(&app, run, &format!("The file {} is missing: reinstall NyxDiffusion.", script.display()));
    }
    let log_path = places.engine_log();
    turn_logs(&places.logs);
    let log: Log = Arc::new(Mutex::new(File::create(&log_path).ok()));

    // One job object for the install and the engine: stopping kills whichever runs.
    let job = Job::new().map(Arc::new);
    {
        let mut inner = engine.inner.lock().unwrap();
        if inner.run != run {
            return None;
        }
        inner.job = job.clone();
    }

    let mut processor = settings.on_processor(crate::python::has_nvidia());
    // Why the engine runs on the packages it had, when the new ones did not arrive.
    let mut kept_back: Option<String> = None;
    let python = {
        let (Some(uv), Some(lock)) = (places.uv(), places.python_lock(processor)) else {
            return fail(&app, run, "The uv tool or the list of NyxDiffusion's Python packages is missing: reinstall NyxDiffusion.");
        };
        let own_python = OwnPython::new(&places.engine);
        if !own_python.is_ready(&lock) {
            let size = own_python.download_size(&lock);
            let doing = match own_python.whole() {
                Some(_) => format!("Updating NyxDiffusion's Python packages: once, {size}."),
                None => format!("Installing NyxDiffusion's own Python: once, {size}."),
            };
            engine.set(run, Phase::Starting, &doing);
            places.note("python: installing the own Python");
            let say = |line: String| record(&engine.lines, &log, &app, line);
            let came = |came: u64, all: u64| {
                let _ = app.emit("install-came", serde_json::json!({"came": came, "all": all}));
            };
            let made = own_python.make(&uv, &lock, job.as_ref(), &say, &came);
            if !engine.is_current(run) {
                return None;
            }
            match (made, own_python.whole()) {
                (Ok(()), _) => places.note("python: installed"),
                (Err(message), Some(kept)) => {
                    places.note(&format!("python: {message} Going on with the packages from before."));
                    say(message.clone());
                    // They may be for the processor while the card is wanted now.
                    processor = processor || python::for_processor(&kept);
                    kept_back = Some(message);
                }
                (Err(message), None) => return fail(&app, run, &message),
            }
            engine.set(run, Phase::Starting, "Starting the engine");
        }
        own_python.python()
    };

    // A port of its own: the page's port is the app's server's. Chosen now, not before an install
    // of many minutes, in which another program could take it.
    let port = worker_port();
    let mut command = Command::new(&python);
    command.arg("-u").arg(&script);
    command
        .args(["--port", &port.to_string()])
        .arg("--data")
        .arg(&places.library)
        .arg("--engine-dir")
        .arg(&places.engine);
    // Turbo's packages are installed with the uv the app ships, when asked for.
    if let Some(uv) = places.uv() {
        command.arg("--uv").arg(uv);
    }
    let models = if settings.models.layout == settings::STABILITY_MATRIX { "--models-root" } else { "--models-dir" };
    command.arg(models).arg(&settings.models.root);
    if settings.models.layout == settings::WEBUI {
        let file = places.engine.join("webui_paths.yaml");
        if let Err(message) = detect::write_webui_folders(Path::new(&settings.models.root), &file) {
            return fail(&app, run, &message);
        }
        command.arg("--model-folders").arg(file);
    }
    command.arg("--styles").arg(places.styles()).arg("--style-grid").arg(places.tool_folders().style_grid);
    // The engine puts the core's files under Engine/comfy by itself.
    command.arg("--core").arg(&core);
    if processor {
        command.arg("--").args(ON_PROCESSOR);
    }
    crate::python::clean_environment(&mut command);
    command
        .current_dir(&places.code)
        .env("PYTHONUNBUFFERED", "1")
        .env("NYXD_WORKER_KEY", &engine.worker_key)
        // The server keeps the job line; the engine takes its jobs from there.
        .env("NYXD_SERVER", format!("http://127.0.0.1:{}", engine.page_port))
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    crate::job::own_group(&mut command);

    places.note(&format!("engine: {} on the {} with the models of {} on port {port}", python.display(), if processor { "processor" } else { "graphics card" }, settings.models.root));
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return fail(&app, run, &format!("The engine could not be started: {error}.")),
    };
    if let Some(job) = &job {
        if !job.add(&child) {
            places.note("engine: could not be put in a job object");
        }
    }
    if !engine.is_current(run) {
        // Stopped while it was being started.
        if let Some(job) = &job {
            job.kill();
        }
        let _ = child.kill();
        return None;
    }

    // ComfyUI goes on when a node pack fails to import; without NyxDiffusion it would never
    // answer, so its failed import ends the wait at once.
    let broken: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    for stream in [child.stdout.take().map(|out| Box::new(out) as Box<dyn Read + Send>),
                   child.stderr.take().map(|err| Box::new(err) as Box<dyn Read + Send>)]
        .into_iter()
        .flatten()
    {
        let lines = engine.lines.clone();
        let log = log.clone();
        let app = app.clone();
        let broken = broken.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stream);
            let mut buffer = Vec::new();
            loop {
                buffer.clear();
                match reader.read_until(b'\n', &mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let line = plain(&String::from_utf8_lossy(&buffer)).trim_end().to_string();
                if line.contains("IMPORT FAILED") && line.to_lowercase().contains("nyxdiffusion") {
                    *broken.lock().unwrap() = Some(line.clone());
                }
                record(&lines, &log, &app, line);
            }
        });
    }

    // Wait for the page to answer, or for the engine to end first.
    let began = Instant::now();
    let url = format!("http://127.0.0.1:{}/", engine.page_port);
    loop {
        if !engine.is_current(run) {
            return None;
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let addon = ended_by(&places.library);
                let tries = engine.inner.lock().unwrap().tries;
                if let (false, Some((tries, pause))) = (addon.is_empty(), again(tries, Duration::ZERO)) {
                    let how = format!("The engine stopped while the add-on {addon} was loading ({status}).");
                    places.note(&format!("{how} Started again without it in {} s, try {tries}.", pause.as_secs()));
                    record(&engine.lines, &log, &app, format!("{how} Started again without it in {} s.", pause.as_secs()));
                    if let Some(job) = &job {
                        job.kill();
                    }
                    let message = format!("The add-on {addon} stopped the engine. Starting again without it.");
                    return start_again(&app, run, tries, pause, message);
                }
                return fail(&app, run, &match &kept_back {
                    // Why is in the lines, with uv's own words before it.
                    Some(_) => "The engine does not start on the old Python packages, and the new ones could not be installed: the lines above say why.".into(),
                    None => format!("The engine stopped while starting ({status})."),
                });
            }
            Ok(None) => {}
            Err(error) => return fail(&app, run, &format!("The engine cannot be watched: {error}.")),
        }
        if answers(port, &engine.worker_key) {
            break;
        }
        if broken.lock().unwrap().is_some() {
            if let Some(job) = &job {
                job.kill();
            }
            return fail(&app, run, "The core could not load NyxDiffusion: the lines above say why.");
        }
        if began.elapsed() > STARTING_TIMEOUT {
            if let Some(job) = &job {
                job.kill();
            }
            return fail(&app, run, "The engine did not answer in 15 minutes.");
        }
        std::thread::sleep(Duration::from_millis(700));
    }
    {
        let mut inner = engine.inner.lock().unwrap();
        if inner.run != run {
            return None;
        }
        inner.phase = Phase::Ready;
        inner.message.clear();
        inner.url = url.clone();
    }
    engine.worker.set(port);
    places.note(&format!("engine ready on port {port}, the page at {url}"));
    crate::show_page(&app, &url);
    if let Some(why) = &kept_back {
        let words = &state.words;
        crate::tell(&app, words.tr("New Python packages were not installed"),
            format!("{}\n\n{}", words.tr("NyxDiffusion runs on the packages it had and tries again at its next start. Until then something of the new version may not work."), kept_back_why(why, words)));
    }
    let ready = Instant::now();

    let status = child.wait();
    if !engine.is_current(run) {
        return None;
    }
    let how = match status {
        Ok(status) => format!("The engine stopped ({status})."),
        Err(error) => format!("The engine stopped: {error}"),
    };
    // What the engine had started goes with it before it is started again.
    if let Some(job) = &job {
        job.kill();
    }
    let tries = engine.inner.lock().unwrap().tries;
    let Some((tries, pause)) = again(tries, ready.elapsed()) else {
        places.note(&format!("{how} Not started again after {} tries.", PAUSES.len()));
        return fail(&app, run, &format!("The engine stopped {} times in a row, so it will not restart. See the messages above for details.", PAUSES.len() + 1));
    };
    engine.worker.clear();
    places.note(&format!("{how} Started again in {} s, try {tries}.", pause.as_secs()));
    record(&engine.lines, &log, &app, format!("{how} Started again in {} s.", pause.as_secs()));
    start_again(&app, run, tries, pause, format!("The engine stopped. Starting it again in {} s, try {tries} of {}.", pause.as_secs(), PAUSES.len()))
}

/// The start page with `message` for the pause, then the number of the next run; None when it was
/// stopped or started by hand meanwhile.
fn start_again(app: &AppHandle, run: u64, tries: u32, pause: Duration, message: String) -> Option<u64> {
    let engine = &app.state::<crate::AppState>().engine;
    {
        let mut inner = engine.inner.lock().unwrap();
        if inner.run != run {
            return None;
        }
        inner.tries = tries;
        inner.phase = Phase::Starting;
        inner.message = message;
        inner.url.clear();
        inner.job = None;
    }
    crate::show_splash(app, "start");
    let until = Instant::now() + pause;
    while Instant::now() < until {
        if !engine.is_current(run) {
            return None;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    let mut inner = engine.inner.lock().unwrap();
    if inner.run != run {
        return None;
    }
    inner.run += 1;
    inner.message = "Starting the engine".into();
    Some(inner.run)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_engine_is_started_again_three_times_with_a_pause_that_grows() {
        let quick = Duration::from_secs(5);
        assert_eq!(again(0, quick), Some((1, Duration::from_secs(2))));
        assert_eq!(again(1, quick), Some((2, Duration::from_secs(8))));
        assert_eq!(again(2, quick), Some((3, Duration::from_secs(30))));
        assert_eq!(again(3, quick), None);
        assert_eq!(again(40, quick), None);
    }

    #[test]
    fn shell_028_the_engines_port_is_below_those_of_outgoing_connections() {
        for _ in 0..50 {
            assert!((20000..32768).contains(&worker_port()));
        }
    }

    #[test]
    fn a_long_run_counts_the_tries_anew() {
        assert_eq!(again(3, RAN_LONG), Some((1, Duration::from_secs(2))));
        assert_eq!(again(2, RAN_LONG + Duration::from_secs(1)), Some((1, Duration::from_secs(2))));
        assert_eq!(again(3, RAN_LONG - Duration::from_millis(1)), None);
        assert_eq!(again(1, RAN_LONG - Duration::from_millis(1)), Some((2, Duration::from_secs(8))));
    }

    #[test]
    fn shell_033_the_addon_that_ended_the_start_is_named() {
        let folder = std::env::temp_dir().join(format!("nyxd-ended-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        let addon = folder.join("addons").join("kill-kit");
        std::fs::create_dir_all(&addon).unwrap();
        let mark = |text: &str| std::fs::write(folder.join("addons-loading.json"), text).unwrap();
        assert_eq!(ended_by(&folder), ""); // no mark: a broken setup, not started again
        mark(r#"{"loading": "", "stopped": ["kill-kit"]}"#);
        assert_eq!(ended_by(&folder), "");
        mark(r#"{"loading": "kill-kit", "stopped": []}"#);
        assert_eq!(ended_by(&folder), "kill-kit"); // its description cannot be read
        std::fs::write(addon.join("nyxdiffusion-addon.json"), r#"{"name": " Kill kit "}"#).unwrap();
        assert_eq!(ended_by(&folder), "Kill kit");
        for broken in ["", "[]", r#"{"loading": 3}"#, r#"{"loading": "../../x"}"#] {
            mark(broken);
            assert_eq!(ended_by(&folder), "", "{broken}");
        }
        std::fs::remove_dir_all(&folder).unwrap();
    }

    fn logs_of(folder: &Path) -> Vec<(String, String)> {
        let mut found: Vec<(String, String)> = std::fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .map(|path| (path.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&path).unwrap()))
            .collect();
        found.sort();
        found
    }

    #[test]
    fn the_logs_of_the_four_runs_before_are_kept() {
        let folder = std::env::temp_dir().join(format!("nyxd-logs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        // A first start: nothing to move.
        turn_logs(&folder);
        assert!(logs_of(&folder).is_empty());
        std::fs::write(folder.join("engine.previous.log"), "older version").unwrap();
        std::fs::write(folder.join("shell.log"), "shell").unwrap();
        for run in 1..=6 {
            turn_logs(&folder);
            std::fs::write(folder.join("engine.log"), format!("run {run}")).unwrap();
        }
        let names = |pairs: &[(&str, &str)]| pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
        assert_eq!(
            logs_of(&folder),
            names(&[
                ("engine.1.log", "run 5"),
                ("engine.2.log", "run 4"),
                ("engine.3.log", "run 3"),
                ("engine.4.log", "run 2"),
                ("engine.log", "run 6"),
                ("shell.log", "shell"),
            ])
        );
        // A gap (a log removed by hand) moves on as a gap.
        std::fs::remove_file(folder.join("engine.2.log")).unwrap();
        turn_logs(&folder);
        let after: Vec<String> = logs_of(&folder).into_iter().map(|(name, text)| format!("{name}={text}")).collect();
        assert_eq!(after, ["engine.1.log=run 6", "engine.2.log=run 5", "engine.4.log=run 3", "shell.log=shell"]);
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
