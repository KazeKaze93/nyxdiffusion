//! The engine: nyxdiffusion/engine.py on the copy of ComfyUI's core, run by NyxDiffusion's own
//! Python, hidden, with its output in Logs/engine.log. The own Python is installed first when it
//! is not there yet. It listens on a port of its own; the page is served by the app's server
//! (nyxd-server), which passes on to the engine what it does not answer itself.
//! The shell waits for the page to answer, then shows it; when the engine stops on its own, the
//! shell says so and keeps the log's last lines.

use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::detect;
use crate::job::Job;
use crate::places::Places;
use crate::python::{OwnPython, DOWNLOAD_SIZE};
use crate::settings::{self, Settings};

const KEPT_LINES: usize = 5000;
const STARTING_TIMEOUT: Duration = Duration::from_secs(15 * 60);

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
            inner: Mutex::new(Inner { phase: Phase::Stopped, message: String::new(), url: String::new(), run: 0, job: None }),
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
            inner.run
        };
        self.lines.lock().unwrap().clear();
        let app = app.clone();
        std::thread::spawn(move || run_engine(app, run));
    }

    /// Stop the engine and everything it started. It is not said to have failed.
    pub fn stop(&self) {
        self.worker.clear();
        let mut inner = self.inner.lock().unwrap();
        inner.run += 1;
        inner.phase = Phase::Stopped;
        inner.message.clear();
        inner.url.clear();
        if let Some(job) = inner.job.take() {
            job.kill();
        }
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

pub fn free_port(wanted: u16) -> u16 {
    if wanted != 0 && TcpListener::bind(("127.0.0.1", wanted)).is_ok() {
        return wanted;
    }
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .unwrap_or(settings::DEFAULT_PORT)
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

fn fail(app: &AppHandle, run: u64, message: &str) {
    let state = app.state::<crate::AppState>();
    state.places.note(&format!("engine failed: {message}"));
    if state.engine.set(run, Phase::Failed, message) {
        state.engine.worker.clear();
        crate::show_splash(app, "failed");
    }
}

fn run_engine(app: AppHandle, run: u64) {
    let state = app.state::<crate::AppState>();
    let places: &Places = &state.places;
    let engine = &state.engine;

    let (settings, install): (Settings, _) = settings::load(&places.settings).unwrap_or_default().migrated();
    if let Some(install) = install {
        // A settings file of a version that ran on a ComfyUI install: what NyxDiffusion read
        // there is copied once into its own folders, and the file is written anew without it.
        engine.set(run, Phase::Starting, "Copying the Style Grid's packs and the tools' models from ComfyUI: once");
        match detect::copy_from_comfyui(&install, &places.tool_folders()) {
            Ok(copied) => places.note(&format!("copied {copied} files from {}", install.display())),
            Err(error) => places.note(&format!("copying from {} failed: {error}", install.display())),
        }
        if let Err(error) = settings::save(&places.settings, &settings) {
            places.note(&format!("settings not written: {error}"));
        }
    }
    if !settings.has_models() {
        return fail(&app, run, "No folder of models to run with. Choose it in Settings.");
    }
    let Some(core) = places.core() else {
        return fail(&app, run, "The copy of ComfyUI's core is missing: reinstall NyxDiffusion.");
    };
    let script = places.own_engine();
    if !script.is_file() {
        return fail(&app, run, &format!("{} is missing: reinstall NyxDiffusion.", script.display()));
    }
    // A port of its own: the page's port is the app's server's.
    let port = free_port(0);

    let log_path = places.engine_log();
    let _ = std::fs::rename(&log_path, places.logs.join("engine.previous.log"));
    let log: Log = Arc::new(Mutex::new(File::create(&log_path).ok()));

    // One job object for the install and the engine: stopping kills whichever runs.
    let job = Job::new().map(Arc::new);
    {
        let mut inner = engine.inner.lock().unwrap();
        if inner.run != run {
            return;
        }
        inner.job = job.clone();
    }

    let python = {
        let (Some(uv), Some(lock)) = (places.uv(), places.python_lock()) else {
            return fail(&app, run, "uv or the list of NyxDiffusion's Python packages is missing: reinstall NyxDiffusion.");
        };
        let own_python = OwnPython::new(&places.engine);
        if !own_python.is_ready(&lock) {
            engine.set(run, Phase::Starting, &format!("Installing NyxDiffusion's own Python: once, {DOWNLOAD_SIZE}"));
            places.note("python: installing the own Python");
            let say = |line: String| record(&engine.lines, &log, &app, line);
            let made = own_python.make(&uv, &lock, job.as_ref(), &say);
            if !engine.is_current(run) {
                return;
            }
            if let Err(message) = made {
                return fail(&app, run, &message);
            }
            places.note("python: installed");
            engine.set(run, Phase::Starting, "Starting the engine");
        }
        own_python.python()
    };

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
    command.arg("--styles").arg(places.styles()).arg("--style-grid").arg(places.tool_folders().style_grid);
    // The engine puts the core's files under Engine/comfy by itself.
    command.arg("--core").arg(&core);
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

    places.note(&format!("engine: {} with the models of {} on port {port}", python.display(), settings.models.root));
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return fail(&app, run, &format!("The engine could not be started: {error}")),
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
        return;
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
            return;
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                return fail(&app, run, &format!("The engine stopped while starting ({status})."));
            }
            Ok(None) => {}
            Err(error) => return fail(&app, run, &format!("The engine cannot be watched: {error}")),
        }
        if answers(port, &engine.worker_key) {
            break;
        }
        if broken.lock().unwrap().is_some() {
            if let Some(job) = &job {
                job.kill();
            }
            return fail(&app, run, "ComfyUI could not load NyxDiffusion: the lines above say why.");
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
            return;
        }
        inner.phase = Phase::Ready;
        inner.message.clear();
        inner.url = url.clone();
    }
    engine.worker.set(port);
    places.note(&format!("engine ready on port {port}, the page at {url}"));
    crate::show_page(&app, &url);

    let status = child.wait();
    if engine.is_current(run) {
        let how = match status {
            Ok(status) => format!("The engine stopped ({status})."),
            Err(error) => format!("The engine stopped: {error}"),
        };
        fail(&app, run, &how);
    }
}
