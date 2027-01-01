//! NyxDiffusion's desktop shell: one window, a tray icon, and the engine it starts and stops.
//!
//! The window first shows the app's own page (app/splash): setting up on the first run, the
//! engine starting, or why it stopped. Once the engine answers, the window goes to the page the
//! engine serves, the same NyxDiffusion page the hosts show.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod detect;
mod downloads;
mod engine;
mod gpu;
mod history;
mod job;
mod library;
mod places;
mod python;
mod report;
mod settings;
mod update;
mod words;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Url, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;

use engine::{Engine, Phase, Status};
use places::Places;
use settings::Settings;
use words::Words;

#[derive(Default, Clone)]
struct PageState {
    unkept: bool,
    /// The ids of the jobs that wait, run or are paused.
    jobs: Vec<String>,
    /// The files being made of a film to be saved, by the app's server and not the engine.
    films: Vec<String>,
}

/// What is at work now, and is cut when the app or its engine stops.
#[derive(Default, Clone, Debug, PartialEq)]
struct AtWork {
    jobs: Vec<String>,
    /// Whether a tool of the page holds what it has not kept.
    unkept: bool,
    /// The ids of the files on their way (the app's server fetches them, not the engine).
    downloads: Vec<String>,
    /// The ids of the exports, films being saved among them (they are the app's server's too).
    exports: Vec<String>,
}

impl AtWork {
    /// The page's part counts while there is a page: without the engine it is gone already.
    fn of(phase: Phase, page: PageState, downloads: Vec<String>, mut exports: Vec<String>) -> AtWork {
        let page = if phase == Phase::Ready { page } else { PageState::default() };
        exports.extend(page.films);
        AtWork { jobs: page.jobs, unkept: page.unkept, downloads, exports }
    }

    /// What the user was not asked about when `asked` was at work: jobs, downloads and exports begun since.
    /// What a tool holds may have grown since, so it is always asked about again.
    fn since(&self, asked: &AtWork) -> AtWork {
        let new = |now: &[String], then: &[String]| now.iter().filter(|id| !then.contains(id)).cloned().collect();
        AtWork { jobs: new(&self.jobs, &asked.jobs), unkept: self.unkept, downloads: new(&self.downloads, &asked.downloads), exports: new(&self.exports, &asked.exports) }
    }

    /// What is lost with it, each thing once, as the questions say it.
    fn losses(&self) -> Vec<Loss> {
        let all = [(!self.jobs.is_empty(), Loss::Job), (self.unkept, Loss::Work), (!self.downloads.is_empty(), Loss::Download), (!self.exports.is_empty(), Loss::Export)];
        all.into_iter().filter(|(there, _)| *there).map(|(_, loss)| loss).collect()
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Loss {
    /// A job that runs.
    Job,
    /// What a tool of the page holds and has not kept.
    Work,
    /// A file that is being downloaded.
    Download,
    /// An export that writes its files.
    Export,
}

pub struct AppState {
    places: Places,
    engine: Engine,
    page: Mutex<PageState>,
    /// Whether the page stands drawn, as it says itself.
    drawn: AtomicBool,
    splash: Mutex<Option<Url>>,
    words: Words,
    downloads: Arc<nyxd_server::downloads::Downloads>,
    exports: Arc<nyxd_server::export::Exports>,
    repair: Mutex<Repair>,
    library: library::Library,
}

/// Whether the user has still to be asked about an install that did not get to its end.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Repair {
    ToAsk,
    /// Asked, or being installed again: the engine waits.
    Going,
    Settled,
}

impl AppState {
    fn at_work(&self) -> AtWork {
        AtWork::of(self.engine.phase(), self.page.lock().unwrap().clone(), self.downloads.going(), self.exports.going())
    }

    /// The list of Python packages the engine runs on here.
    fn python_lock(&self) -> Option<PathBuf> {
        let settings = settings::load(&self.places.settings).unwrap_or_default().migrated().0;
        self.places.python_lock(settings.on_processor(python::has_nvidia()))
    }

    /// What an install loses, in the words of its question.
    fn install_loses(&self, at_work: &AtWork) -> Vec<String> {
        let words = &self.words;
        at_work.losses().into_iter().map(|loss| match loss {
            Loss::Job => words.tr("A job is still running. Installing stops it, and what it has not made yet is lost."),
            Loss::Work => words.tr("Installing the update will discard unsaved changes in an open tool."),
            Loss::Download => words.tr("A file is still downloading. Installing stops it; started again later, it usually goes on from where it stopped."),
            Loss::Export => words.tr("An export is still running. Installing stops it: the files it has saved stay, the others are not made."),
        }).collect()
    }
}

/// Go to the app's own page, at the given step (setup, start or failed).
pub fn show_splash(app: &AppHandle, step: &str) {
    let state = app.state::<AppState>();
    *state.page.lock().unwrap() = PageState::default();
    let Some(mut url) = state.splash.lock().unwrap().clone().or_else(own_page) else { return };
    url.set_fragment(Some(step));
    if let Some(window) = app.get_webview_window("main") {
        history::ask();
        let _ = window.navigate(url);
    }
}

/// Go to the page the engine serves. The window's address just before is the app's own page:
/// it is kept to come back to (at start the webview has not loaded it yet, so it is read here).
pub fn show_page(app: &AppHandle, address: &str) {
    let Some(window) = app.get_webview_window("main") else { return };
    if let Ok(current) = window.url() {
        if !current.as_str().starts_with("http://127.0.0.1") && current.scheme() != "about" {
            let mut own = current;
            own.set_fragment(None);
            *app.state::<AppState>().splash.lock().unwrap() = Some(own);
        }
    }
    if let Ok(url) = Url::parse(address) {
        let _ = window.navigate(url);
    }
}

/// The app's own page as Tauri serves it, for when it was never read from the window.
fn own_page() -> Option<Url> {
    let address = if cfg!(windows) { "http://tauri.localhost/index.html" } else { "tauri://localhost/index.html" };
    Url::parse(address).ok()
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Quit, asking first while a job runs, a tool holds work that was not kept or a file is being
/// downloaded. Quitting ends the engine with the app (see job.rs).
fn quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    let words = &state.words;
    if state.library.at_work() {
        let text = words.tr("The library is being moved. Quitting stops that: the library stays whole in its old folder, and the next start offers to go on.");
        return ask(app, words.tr("Quit NyxDiffusion?"), text, words.tr("Quit"), exit);
    }
    let lost: Vec<String> = state.at_work().losses().into_iter().map(|loss| match loss {
        Loss::Job => words.tr("A job is still running. Quitting stops it, and anything unfinished is lost."),
        Loss::Work => words.tr("Quitting will discard unsaved changes in an open tool."),
        Loss::Download => words.tr("A file is still downloading. Quitting stops it; started again later, it usually goes on from where it stopped."),
        Loss::Export => words.tr("An export is still running. Quitting stops it: the files it has saved stay, the others are not made."),
    }).collect();
    if lost.is_empty() {
        return exit(app);
    }
    ask(app, words.tr("Quit NyxDiffusion?"), lost.join("\n\n"), words.tr("Quit"), exit);
}

/// A question over the window, before something is lost; `then` runs when the answer is yes.
fn ask(app: &AppHandle, title: String, text: String, yes: String, then: impl FnOnce(&AppHandle) + Send + 'static) {
    let handle = app.clone();
    let stay = app.state::<AppState>().words.tr("Stay");
    dialog(app, title, text, MessageDialogKind::Warning, MessageDialogButtons::OkCancelCustom(yes, stay), move |go| {
        if go {
            then(&handle);
        }
    });
}

/// A dialog over the window; `then` is told whether its first button was pressed.
fn dialog(app: &AppHandle, title: String, text: String, kind: MessageDialogKind, buttons: MessageDialogButtons, then: impl FnOnce(bool) + Send + 'static) {
    show_window(app);
    let mut dialog = app.dialog().message(text);
    // Owned by the window, so it stays above it (a dialog without an owner can open behind it).
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    dialog.title(title).kind(kind).buttons(buttons).show(then);
}

/// Something the user has to know, with nothing to choose.
pub fn tell(app: &AppHandle, title: String, text: String) {
    let ok = app.state::<AppState>().words.tr("OK");
    dialog(app, title, text, MessageDialogKind::Warning, MessageDialogButtons::OkCustom(ok), |_| ());
}

/// The engine is stopped first: on Windows closing its job object would end it anyway, elsewhere
/// nothing else would.
fn exit(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide(); // the wait below is not looked at
    }
    app.state::<AppState>().engine.stop_whole();
    app.exit(0);
}

/// From the tray: the engine again, or the settings of its start. Asked first, as quitting is.
fn ask_to_restart(app: &AppHandle, step: &'static str) {
    show_window(app);
    let state = app.state::<AppState>();
    if state.library.run != library::Run::Usual {
        return; // the window says what it waits for
    }
    let words = &state.words;
    let lost: Vec<String> = state.at_work().losses().into_iter().filter_map(|loss| match loss {
        Loss::Job => Some(words.tr("A job is still running. Stopping the engine stops it, and what it has not made yet is lost.")),
        Loss::Work => Some(words.tr("Stopping the engine will discard unsaved changes in an open tool.")),
        // The app's server goes on with them while the engine is away.
        Loss::Download | Loss::Export => None,
    }).collect();
    if lost.is_empty() {
        return restart_engine(app, step);
    }
    ask(app, words.tr("Stop the engine?"), lost.join("\n\n"), words.tr("Stop the engine"), move |app| restart_engine(app, step));
}

fn restart_engine(app: &AppHandle, step: &str) {
    let state = app.state::<AppState>();
    state.engine.stop();
    state.places.note(&format!("engine stopped from the tray ({step})"));
    show_splash(app, step);
}

// ---- commands of the app's own page --------------------------------------------------------

#[derive(Serialize)]
struct SetupInfo {
    root: String,
    configured: bool,
    settings: Settings,
    comfyui: Vec<String>,
    /// WebUIs of the A1111 family with Style Grid, to copy its packs and thumbnails from.
    webui: Vec<String>,
    models: Vec<String>,
    /// The folder offered for models when none was found; made when the set-up is agreed to.
    new_models: String,
    old_data: Vec<String>,
    library_has_data: bool,
    /// Whether this machine has an NVIDIA card; without one the engine runs on the processor.
    nvidia: bool,
    /// The NVIDIA card the engine runs on, or the cards found when there is none.
    cards: String,
    /// The NVIDIA card's memory in GB when it is small.
    small: Option<u64>,
}

/// Whether settings are enough to start: a folder of models that is there (a settings file of a
/// version that ran on a ComfyUI install counts with that install's models).
fn is_configured(saved: &Settings) -> bool {
    saved.clone().migrated().0.has_models()
}

#[tauri::command]
fn setup_info(state: tauri::State<AppState>) -> SetupInfo {
    let places = &state.places;
    let saved = settings::load(&places.settings);
    let comfyui = detect::comfyui_folders(&places.code);
    let (nvidia, cards, small) = gpu::for_setup(&gpu::cards());
    SetupInfo {
        root: places.root.to_string_lossy().into_owned(),
        configured: saved.as_ref().is_some_and(is_configured),
        settings: saved.map(|saved| saved.migrated().0).unwrap_or_default(),
        models: detect::model_folders(&comfyui, places),
        new_models: places.new_models().to_string_lossy().into_owned(),
        comfyui,
        webui: detect::webui_folders(&places.code),
        old_data: detect::old_data(),
        library_has_data: detect::has_library(&places.library),
        nvidia,
        cards,
        small,
    }
}

#[derive(Deserialize)]
struct Setup {
    models_root: String,
    /// Run on the processor though there is a card.
    #[serde(default)]
    processor: bool,
    /// ComfyUI installs and WebUIs to copy the Style Grid's packs and the tools' models from, once.
    copy_tools_from: Vec<String>,
    copy_from: String,
}

/// What a folder chosen on the set-up page to copy from is: "comfyui", "webui" or None.
#[tauri::command]
fn source_kind(folder: String) -> Option<&'static str> {
    detect::source_kind(&PathBuf::from(folder.trim()))
}

#[tauri::command]
async fn save_setup(app: AppHandle, setup: Setup) -> Result<String, String> {
    let tools_from: Vec<String> = setup.copy_tools_from.iter().map(|folder| folder.trim().to_string()).filter(|folder| !folder.is_empty()).collect();
    if tools_from.iter().any(|folder| detect::source_kind(&PathBuf::from(folder)).is_none()) {
        return Err(detect::NOT_A_SOURCE.into());
    }
    let state = app.state::<AppState>();
    if state.library.run != library::Run::Usual {
        return Err("The library is not in its place yet.".into());
    }
    let (models_root, layout) = detect::take_models(&PathBuf::from(setup.models_root.trim()), &state.places)?;
    if settings::is_held(&state.places.settings) {
        return Err("settings.toml cannot be read".into());
    }
    let (mut saved, _) = settings::load(&state.places.settings).unwrap_or_default().migrated();
    saved.models.layout = layout.into();
    saved.models.root = models_root.to_string_lossy().into_owned();
    saved.engine.device = if setup.processor { settings::PROCESSOR } else { settings::AUTO }.into();

    let mut said = String::new();
    let from = setup.copy_from.trim().to_string();
    if !from.is_empty() && !detect::has_library(&state.places.library) {
        let to = state.places.library.clone();
        let source = PathBuf::from(&from);
        let copied = tauri::async_runtime::spawn_blocking(move || detect::copy_library(&source, &to))
            .await
            .map_err(|error| error.to_string())??;
        state.places.note(&format!("copied {copied} files of the library from {from}"));
        said = format!("{copied} files copied from {from}.");
    }
    for from in tools_from {
        let folders = state.places.tool_folders();
        let source = PathBuf::from(&from);
        let copied = tauri::async_runtime::spawn_blocking(move || detect::copy_from_source(&source, &folders))
            .await
            .map_err(|error| error.to_string())??;
        state.places.note(&format!("copied {copied} files of the Style Grid and the tools from {from}"));
    }
    // Last: with them the next start is not asked anything, so a copy that stopped above is
    // offered again.
    settings::save(&state.places.settings, &saved)?;
    state.places.note(&format!("settings saved: models {} ({})", saved.models.root, saved.models.layout));
    Ok(said)
}

/// The proxy as Settings › Connection shows it (nyxd_server::proxy), for the start page: the
/// packages of the first install may need one before the page of the engine can be opened.
/// Off the window's thread, both: the keyring of the system may ask for its password first.
#[tauri::command]
async fn proxy_state() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(nyxd_server::proxy::shown).await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn proxy_set(state: tauri::State<'_, AppState>, proxy: serde_json::Map<String, serde_json::Value>) -> Result<serde_json::Value, String> {
    if state.library.run != library::Run::Usual {
        return Err("The library is not in its place yet.".into());
    }
    let library = state.places.library.clone();
    let answer = tauri::async_runtime::spawn_blocking(move || nyxd_server::proxy::answer_set(&library, &proxy)).await.map_err(|error| error.to_string())?;
    match answer {
        (200, kept) => Ok(kept),
        (_, said) => Err(said["error"].as_str().unwrap_or_default().to_string()),
    }
}

#[tauri::command]
fn start_engine(app: AppHandle, state: tauri::State<AppState>) {
    if state.library.run != library::Run::Usual {
        return;
    }
    let repair = {
        let mut repair = state.repair.lock().unwrap();
        let was = *repair;
        if was == Repair::ToAsk {
            *repair = Repair::Going;
        }
        was
    };
    match repair {
        Repair::ToAsk => ask_to_repair(&app),
        Repair::Going => {}
        Repair::Settled => state.engine.start(&app),
    }
}

/// The last install stopped halfway, so files of two versions are mixed: installing again is
/// offered before anything runs on them.
fn ask_to_repair(app: &AppHandle) {
    let words = &app.state::<AppState>().words;
    let mut text = vec![
        words.tr("Something stopped the last installation halfway, so files of two versions are mixed and NyxDiffusion may not work properly. Your pictures, settings and models are not affected."),
        words.tr("Download the installer and install again?"),
    ];
    if app.state::<update::Updates>().view().password {
        text.push(words.tr("Linux will ask for the administrator’s password."));
    }
    let text = text.join("\n\n");
    let buttons = MessageDialogButtons::OkCancelCustom(words.tr("Install again"), words.tr("Start as it is"));
    let handle = app.clone();
    dialog(app, words.tr("The installation did not finish"), text, MessageDialogKind::Warning, buttons, move |go| {
        tauri::async_runtime::spawn(async move {
            if go {
                install_again(&handle).await;
            }
            // Here only when it was not installed: the engine runs on what there is.
            let state = handle.state::<AppState>();
            *state.repair.lock().unwrap() = Repair::Settled;
            state.engine.start(&handle);
        });
    });
}

async fn install_again(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut view = look_for_update(app).await;
    if view.found.is_some() && view.trouble.is_empty() {
        view = install_update(app.clone(), state.at_work()).await;
    }
    state.places.note(&format!("update: not installed again ({}): {}", view.trouble, view.error));
    let words = &state.words;
    let why = if view.trouble.is_empty() { "There is no version to install on GitHub yet." } else { install_trouble(&view.trouble) };
    let how = words.tr("NyxDiffusion starts as it is. Install again from Settings > Updates, or run the installer into the same folder.");
    tell(app, words.tr("The new version was not installed"), format!("{}\n\n{how}", words.tr(why)));
}

#[tauri::command]
fn engine_status(state: tauri::State<AppState>, updates: tauri::State<update::Updates>) -> Status {
    let mut status = state.engine.status();
    if *state.repair.lock().unwrap() == Repair::Going {
        status.message = repairing(&updates.view());
    }
    status
}

/// What the start page says while the program is installed again.
fn repairing(view: &update::View) -> String {
    let mb = |bytes: u64| bytes.div_ceil(1 << 20);
    match view.total {
        Some(total) if view.installing => format!("Downloading the installer: {} of {} MB.", mb(view.done), mb(total)),
        _ if view.installing || view.checking => "Looking for the installer on GitHub.".into(),
        _ => "The installation did not finish.".into(),
    }
}

#[tauri::command]
fn engine_lines(state: tauri::State<AppState>) -> Vec<String> {
    state.engine.lines()
}

/// From the app's own page. Async: on Windows a window made in a synchronous command waits on
/// the thread that would draw it, and stays blank.
#[tauri::command]
async fn open_log_window(app: AppHandle, report: bool) {
    show_log_window(&app, report);
}

/// The log in a window of its own, the app's own page at #log (or #report, the report of a
/// problem open). Shown again if it is open already.
fn show_log_window(app: &AppHandle, report: bool) {
    let step = if report { "report" } else { "log" };
    if let Some(window) = app.get_webview_window("log") {
        if let Ok(mut url) = window.url() {
            url.set_fragment(Some(step));
            let _ = window.navigate(url);
        }
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let title = app.state::<AppState>().words.tr("NyxDiffusion: the log");
    let built = tauri::WebviewWindowBuilder::new(app, "log", tauri::WebviewUrl::App(format!("index.html#{step}").into()))
        .title(title)
        .inner_size(960.0, 760.0)
        .min_inner_size(640.0, 420.0)
        .background_color(tauri::window::Color(0x13, 0x16, 0x1c, 0xff))
        .build();
    if let Err(error) = built {
        app.state::<AppState>().places.note(&format!("the log window could not open: {error}"));
    }
}

/// The report of a problem, without what happened: the page puts that first.
#[tauri::command]
fn problem_report(app: AppHandle, state: tauri::State<AppState>) -> String {
    let version = app.package_info().version.to_string();
    report::make(&version, &state.places, &state.engine.status(), &state.engine.lines())
}

/// The folder of the logs, shown in the file manager.
#[tauri::command]
fn open_logs(app: AppHandle, state: tauri::State<AppState>) -> Result<(), String> {
    std::fs::create_dir_all(&state.places.logs).map_err(|error| error.to_string())?;
    app.opener().open_path(state.places.logs.to_string_lossy(), None::<&str>).map_err(|error| error.to_string())
}

/// From the engine's page (Settings, Model folders): the settings of the start, as from the tray.
#[tauri::command]
fn open_setup(app: AppHandle) {
    ask_to_restart(&app, "setup");
}

/// A folder chosen in the system's own window: no path is ever typed on the page.
#[tauri::command]
async fn pick_folder(app: AppHandle, start: Option<String>) -> Option<String> {
    downloads::ask_folder(&app, start)
}

/// A folder shown in the file manager; nothing but a folder is opened.
#[tauri::command]
fn open_folder(app: AppHandle, path: PathBuf) -> Result<(), String> {
    if !path.is_dir() {
        return Err("no such folder".into());
    }
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|error| error.to_string())
}

/// The folders the kinds of saved files go to, and the usual one for those without: for Settings.
#[tauri::command]
fn save_folders(app: AppHandle, state: tauri::State<AppState>, folders: Option<std::collections::BTreeMap<String, String>>) -> Result<serde_json::Value, String> {
    let kept = match folders {
        Some(folders) => downloads::choose(&state.places.library, folders)?,
        None => downloads::chosen(&state.places.library),
    };
    let usual = downloads::usual(&app).map(|folder| folder.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(serde_json::json!({ "folders": kept, "usual": usual }))
}

/// Where the files of a kind go now, tried: the engine writes an export of several files itself.
#[tauri::command]
fn save_place(app: AppHandle, state: tauri::State<AppState>, kind: String) -> Result<serde_json::Value, String> {
    let usual = downloads::usual(&app).ok_or("the system names no folder for downloads")?;
    let (folder, lost) = downloads::place(&state.places.library, &kind, &usual);
    Ok(serde_json::json!({ "folder": folder.to_string_lossy(), "lost": lost }))
}

/// A file the page saved, by the number it was told, shown in its folder.
#[tauri::command]
fn show_saved(app: AppHandle, downloads: tauri::State<downloads::Downloads>, number: usize) -> Result<(), String> {
    let path = downloads.path(number).ok_or("no such file")?;
    if !path.is_file() {
        // Moved or deleted since: its folder at least.
        let folder = path.parent().filter(|folder| folder.is_dir()).ok_or("the folder is gone")?;
        return app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(|error| error.to_string());
    }
    app.opener().reveal_item_in_dir(&path).map_err(|error| error.to_string())
}

/// The file of a picture of the library, by its id: 32 letters and digits, so that no path is ever named.
fn picture_of(library: &std::path::Path, id: &str) -> Option<PathBuf> {
    let known = id.len() == 32 && id.bytes().all(|one| matches!(one, b'0'..=b'9' | b'a'..=b'f'));
    known.then(|| library.join("images").join(format!("{id}.png"))).filter(|file| file.is_file())
}

/// A picture of the library shown in its folder; where the file manager cannot point at a file, the
/// folder is opened.
#[tauri::command]
fn show_picture(app: AppHandle, state: tauri::State<AppState>, id: String) -> Result<(), String> {
    let path = picture_of(&state.places.library, &id).ok_or("no such picture")?;
    if app.opener().reveal_item_in_dir(&path).is_ok() {
        return Ok(());
    }
    let folder = state.places.library.join("images");
    app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(|error| error.to_string())
}

/// A report kept as a file in Logs/reports, shown in its folder.
#[tauri::command]
fn save_report(app: AppHandle, state: tauri::State<AppState>, text: String) -> Result<String, String> {
    let folder = state.places.logs.join("reports");
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let seconds = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
    let file = folder.join(format!("report-{seconds}.md"));
    std::fs::write(&file, text).map_err(|error| error.to_string())?;
    let _ = app.opener().reveal_item_in_dir(&file);
    Ok(file.to_string_lossy().into_owned())
}

/// A new issue on GitHub with the report in it, in the user's browser: they send it, signed in.
#[tauri::command]
fn open_issue(app: AppHandle, title: String, body: String) -> Result<(), String> {
    app.opener().open_url(report::issue_address(&title, &body), None::<&str>).map_err(|error| error.to_string())
}

/// Text put on the clipboard by the shell: the page's own copying needs the window focused and
/// a click of the user's, which a log copied as the install runs may not have.
#[tauri::command]
fn copy_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|error| error.to_string())
}

/// Whether the report is longer than an issue's address takes, so the page puts it on the
/// clipboard whole.
#[tauri::command]
fn report_fits(body: String) -> bool {
    report::fits(&body)
}

/// From the engine's page: the jobs at work, whether a tool holds work not kept, and whether the
/// page stands drawn, which the check of a finished build reads in the log (app/scripts/smoke.mjs).
#[tauri::command]
fn page_state(state: tauri::State<AppState>, unkept: bool, jobs: Vec<String>, films: Option<Vec<String>>, drawn: Option<bool>) {
    let drawn = drawn.unwrap_or(false);
    if state.drawn.swap(drawn, Ordering::Relaxed) != drawn {
        state.places.note(if drawn { "page: drawn" } else { "page: blank" });
    }
    let busy = !jobs.is_empty();
    let before = std::mem::replace(&mut *state.page.lock().unwrap(), PageState { unkept, jobs, films: films.unwrap_or_default() });
    if (unkept, busy) != (before.unkept, !before.jobs.is_empty()) {
        state.places.note(&format!("page: busy {busy}, unkept {unkept}"));
    }
}

/// From the engine's page: the language chosen there, for the tray, the dialogs and the app's
/// own page. The tray menu is made again when it changes.
#[tauri::command]
fn set_language(app: AppHandle, state: tauri::State<AppState>, code: String) {
    if !state.words.choose(&code) {
        return;
    }
    state.places.note(&format!("language: {}", state.words.code()));
    renew_tray(&app);
}

/// The page's look as the app's own page takes it: `dark` or `light` (the system already asked),
/// the motion setting (`system`, `less` or `none`), how the start shows its steps (`list`,
/// `ring` or `path`) and whether a spark runs along its line (`spark` or `none`). Anything
/// else is the default.
fn look_of(text: &str) -> (String, String, String, String) {
    let mut words = text.split_whitespace();
    let theme = if words.next() == Some("light") { "light" } else { "dark" };
    let motion = words.next().filter(|motion| matches!(*motion, "less" | "none")).unwrap_or("system");
    let splash = words.next().filter(|splash| matches!(*splash, "ring" | "path")).unwrap_or("list");
    let figure = words.next().filter(|figure| matches!(*figure, "none")).unwrap_or("spark");
    (theme.to_string(), motion.to_string(), splash.to_string(), figure.to_string())
}

/// From the engine's page: its theme, motion and the start's own look, kept so the app's own
/// page (the setup, the start and a failure) looks that way at the next start. A page from
/// before the start's look says only the first two.
#[tauri::command]
fn set_look(state: tauri::State<AppState>, theme: String, motion: String, splash: Option<String>, figure: Option<String>) {
    let splash = splash.unwrap_or_default();
    let figure = figure.unwrap_or_default();
    let (theme, motion, splash, figure) = look_of(&format!("{theme} {motion} {splash} {figure}"));
    let _ = std::fs::write(state.places.root.join("look.txt"), format!("{theme} {motion} {splash} {figure}"));
}

/// Where a window goes that does not fit the free part of its screen (the taskbar taken off):
/// made smaller to fit and moved inside. None: it fits. `outer` is its place and size with its
/// frame, `room` that part of the screen, both (left, top, width, height) in the screen's dots.
fn fitted(outer: (i32, i32, u32, u32), room: (i32, i32, u32, u32)) -> Option<(i32, i32, u32, u32)> {
    let (left, top, width, height) = outer;
    if width <= room.2 && height <= room.3 {
        return None; // it may still hang over an edge, where its owner put it
    }
    let (width, height) = (width.min(room.2), height.min(room.3));
    let inside = |at: i32, size: u32, from: i32, all: u32| at.clamp(from, from + (all - size) as i32);
    Some((inside(left, width, room.0, room.2), inside(top, height, room.1, room.3), width, height))
}

/// The window at the start, on a small screen or one Windows enlarges: 1440 by 900 is more than
/// 1920 by 1080 at 150 % has. A window that was maximized or full screen stays so.
fn fit_window(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    if window.is_maximized()? || window.is_fullscreen()? {
        return Ok(());
    }
    let Some(screen) = window.current_monitor()?.or(window.primary_monitor()?) else { return Ok(()) };
    let (room, at, outer, inner) = (*screen.work_area(), window.outer_position()?, window.outer_size()?, window.inner_size()?);
    let now = (at.x, at.y, outer.width, outer.height);
    if let Some((left, top, width, height)) = fitted(now, (room.position.x, room.position.y, room.size.width, room.size.height)) {
        // The size is set without the frame.
        let frame = (outer.width - inner.width, outer.height - inner.height);
        window.set_size(tauri::PhysicalSize::new(width.saturating_sub(frame.0), height.saturating_sub(frame.1)))?;
        window.set_position(tauri::PhysicalPosition::new(left, top))?;
    }
    Ok(())
}

/// The size of the page the setting allows, as a zoom of the window: 50 to 200 %, else 100.
fn zoom_of(percent: f64) -> f64 {
    if (50.0..=200.0).contains(&percent) { percent / 100.0 } else { 1.0 }
}

/// From the engine's page: how large it is shown (Settings, Look), as a browser zooms a page.
#[tauri::command]
fn set_scale(window: tauri::WebviewWindow, percent: f64) -> Result<(), String> {
    window.set_zoom(zoom_of(percent)).map_err(|error| error.to_string())
}

/// For the app's own page: the look the engine's page had last.
#[tauri::command]
fn look(state: tauri::State<AppState>) -> (String, String, String, String) {
    look_of(&std::fs::read_to_string(state.places.root.join("look.txt")).unwrap_or_default())
}

#[derive(Serialize)]
struct WordsAnswer {
    code: String,
    strings: std::collections::HashMap<String, String>,
}

/// For the app's own page: the language chosen and its texts.
#[tauri::command]
fn words(state: tauri::State<AppState>) -> WordsAnswer {
    WordsAnswer { code: state.words.code(), strings: state.words.all() }
}

// ---- tray ----------------------------------------------------------------------------------

fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let words = &app.state::<AppState>().words;
    let show = MenuItem::with_id(app, "show", words.tr("Show NyxDiffusion"), true, None::<&str>)?;
    let pictures = MenuItem::with_id(app, "pictures", words.tr("Open the pictures folder"), true, None::<&str>)?;
    let log = MenuItem::with_id(app, "log", words.tr("Open the engine's log"), true, None::<&str>)?;
    let report = MenuItem::with_id(app, "report", words.tr("Report a problem…"), true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", words.tr("Restart the engine"), true, None::<&str>)?;
    let setup = MenuItem::with_id(app, "setup", words.tr("Settings…"), true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", words.tr("Quit"), true, None::<&str>)?;
    let found = app.state::<update::Updates>().view().found;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &PredefinedMenuItem::separator(app)?,
            &pictures,
            &log,
            &report,
            &PredefinedMenuItem::separator(app)?,
            &restart,
            &setup,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;
    // A new version found: installing it is offered right under "Show".
    if let Some(found) = found {
        let label = words.tr("Install NyxDiffusion {0}…").replace("{0}", &found.version);
        menu.insert(&MenuItem::with_id(app, "update", label, true, None::<&str>)?, 1)?;
    }
    Ok(menu)
}

/// The tray menu made again (a language chosen, a new version found).
fn renew_tray(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("main"), tray_menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

// ---- updates ---------------------------------------------------------------------------------

/// The updates as the page's Settings show them, and whether a file is being downloaded, which an
/// install stops too: the page may not know of it after it was loaded anew.
#[derive(Serialize)]
struct UpdateView {
    #[serde(flatten)]
    view: update::View,
    downloading: bool,
    exporting: bool,
}

fn for_page(app: &AppHandle, view: update::View) -> UpdateView {
    let state = app.state::<AppState>();
    UpdateView { view, downloading: !state.downloads.going().is_empty(), exporting: !state.exports.going().is_empty() }
}

/// What the page's Settings show of updates.
#[tauri::command]
fn update_state(app: AppHandle, updates: tauri::State<update::Updates>) -> UpdateView {
    for_page(&app, updates.view())
}

/// Looks for a new version now.
#[tauri::command]
async fn update_check(app: AppHandle) -> UpdateView {
    let view = look_for_update(&app).await;
    for_page(&app, view)
}

async fn look_for_update(app: &AppHandle) -> update::View {
    let lock = app.state::<AppState>().python_lock();
    let view = update::check(app, lock.as_deref()).await;
    renew_tray(app);
    view
}

/// Installs the version found; the page has asked the user already. The app ends and the new
/// version starts.
#[tauri::command]
async fn update_install(app: AppHandle) -> UpdateView {
    let asked = app.state::<AppState>().at_work();
    let view = install_update(app.clone(), asked).await;
    for_page(&app, view)
}

/// Whether to look for a new version after the start, kept in settings.toml.
#[tauri::command]
fn update_auto(app: AppHandle, state: tauri::State<AppState>, updates: tauri::State<update::Updates>, on: bool) -> Result<UpdateView, String> {
    if settings::is_damaged(&state.places.settings) {
        return Err("settings.toml cannot be read".into());
    }
    let mut saved = settings::load(&state.places.settings).unwrap_or_default();
    saved.updates.look = on;
    settings::save(&state.places.settings, &saved)?;
    Ok(for_page(&app, updates.set_auto(on)))
}

/// Whether the installer may start now that it is here: the user is asked about what was begun
/// since the last question (`asked`), until nothing new was begun while they answered.
async fn still_install(app: AppHandle, version: String, mut asked: AtWork) -> bool {
    let state = app.state::<AppState>();
    let words = &state.words;
    loop {
        let now = state.at_work();
        let lost = state.install_loses(&now.since(&asked));
        if lost.is_empty() {
            return true;
        }
        state.places.note("update: work was begun during the download, asked again");
        let text = format!("{}\n\n{}", words.tr("NyxDiffusion {0} is downloaded and ready to install.").replace("{0}", &version), lost.join("\n\n"));
        let (answer, mut answered) = tauri::async_runtime::channel(1);
        let buttons = MessageDialogButtons::OkCancelCustom(words.tr("Install"), words.tr("Later"));
        dialog(&app, words.tr("Install the new version?"), text, MessageDialogKind::Warning, buttons, move |go| {
            let _ = answer.try_send(go);
        });
        if answered.recv().await != Some(true) {
            state.places.note("update: put off");
            return false;
        }
        // What a tool holds was asked about just now; it is not asked about without end.
        if state.at_work().since(&now).losses().iter().all(|loss| *loss == Loss::Work) {
            return true;
        }
        asked = now;
    }
}

/// `asked`: what was at work when the user said yes to the install.
async fn install_update(app: AppHandle, asked: AtWork) -> update::View {
    let (handle, again) = (app.clone(), app.clone());
    let version = app.state::<update::Updates>().view().found.map(|found| found.version).unwrap_or_default();
    update::install(
        &app,
        still_install(app.clone(), version, asked),
        move || {
            let state = handle.state::<AppState>();
            state.places.note("update: installing, the engine stopped");
            state.engine.stop();
        },
        move || {
            again.state::<AppState>().places.note("update: the installer did not start, the engine again");
            show_splash(&again, "start");
        },
    )
    .await
}

/// From the tray: the same question as quitting when a job runs or work is not kept, then the
/// install.
fn ask_to_update(app: &AppHandle) {
    let state = app.state::<AppState>();
    let updates = app.state::<update::Updates>().view();
    let Some(found) = updates.found.filter(|_| !updates.installing) else { return };
    let words = &state.words;
    let mut text = vec![words.tr("NyxDiffusion {0} will download, install and restart.").replace("{0}", &found.version)];
    if found.packages {
        text.push(words.tr("Its first start may also download new Python packages, about 3 GB. If they do not arrive, NyxDiffusion goes on with the ones it has."));
    }
    if updates.password {
        text.push(words.tr("Linux will ask for the administrator’s password."));
    }
    let asked = state.at_work();
    text.extend(state.install_loses(&asked));
    let handle = app.clone();
    let buttons = MessageDialogButtons::OkCancelCustom(words.tr("Install"), words.tr("Later"));
    dialog(app, words.tr("Install the new version?"), text.join("\n\n"), MessageDialogKind::Info, buttons, move |go| {
        if go {
            tauri::async_runtime::spawn(async move {
                let view = install_update(handle.clone(), asked).await;
                tell_of_failure(&handle, &view);
            });
        }
    });
}

/// An install asked for from the tray that failed: the page's Settings, where it is said, may be
/// far from what the user sees.
fn tell_of_failure(app: &AppHandle, view: &update::View) {
    if !view.install_failed {
        return;
    }
    let words = &app.state::<AppState>().words;
    app.state::<AppState>().places.note(&format!("update: failed ({}): {}", view.trouble, view.error));
    tell(app, words.tr("The new version was not installed"), format!("{}\n\n{}", words.tr(install_trouble(&view.trouble)), view.error));
}

/// Why an install failed, in the words the page's Settings use (UpdatesSection.tsx).
fn install_trouble(trouble: &str) -> &'static str {
    match trouble {
        "offline" => "Could not reach GitHub. Check the connection and try again.",
        "refused" => "GitHub answered with an error. Try again later.",
        "package" => "This release has no package for your system.",
        "denied" => "The package was not installed: Linux did not get the administrator’s password or refused the package.",
        "signature" => "The download is not signed by the author, so nothing was installed.",
        _ => "Could not install the new version.",
    }
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let menu = tray_menu(app.handle())?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("NyxDiffusion")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_window(app),
            "pictures" => {
                let state = app.state::<AppState>();
                let folder = state.places.pictures();
                if state.places.gone {
                    return show_window(app);
                }
                let _ = std::fs::create_dir_all(&folder);
                let _ = app.opener().open_path(folder.to_string_lossy(), None::<&str>);
            }
            "log" => show_log_window(app, false),
            "report" => show_log_window(app, true),
            "restart" => ask_to_restart(app, "start"),
            "setup" => ask_to_restart(app, "setup"),
            "quit" => quit(app),
            "update" => ask_to_update(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Keeps the window from walking its history: see no_history.js.
const NO_HISTORY: &str = include_str!("no_history.js");

/// What the page may ask of its window: said to Tauri once the page's port is known, for that port alone.
const PAGE_RIGHTS: &str = include_str!("../engine-page.json");

fn page_rights(port: u16) -> String {
    PAGE_RIGHTS.replace(":PORT\"", &format!(":{port}\""))
}

/// The environment without what an AppImage added to it, for the copy that starts after this one:
/// each variable that names a place under `mount`, with the rest of it, or none when no rest is.
#[cfg(any(target_os = "linux", test))]
fn without_mount(vars: impl Iterator<Item = (String, String)>, mount: &str) -> Vec<(String, Option<String>)> {
    let mount = mount.trim_end_matches('/');
    let inside = |part: &str| part.strip_prefix(mount).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    vars.filter(|(_, value)| !mount.is_empty() && value.split(':').any(inside))
        .map(|(name, value)| {
            let rest: Vec<&str> = value.split(':').filter(|part| !part.is_empty() && !inside(part)).collect();
            (name, (!rest.is_empty()).then(|| rest.join(":")))
        })
        .collect()
}

/// An AppImage starts with its own libraries first on the path, and a restart hands that path to the
/// new copy, whose first step is the system's own `env` and `bash`: on a system newer than the one
/// it was built on they do not run with these libraries, and nothing comes up again.
#[cfg(target_os = "linux")]
fn leave_mount() {
    let Ok(mount) = std::env::var("APPDIR") else { return };
    let vars = std::env::vars_os().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?)));
    for (name, rest) in without_mount(vars, &mount) {
        match rest {
            Some(rest) => std::env::set_var(name, rest),
            None => std::env::remove_var(name),
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("no-history")
                .js_init_script(NO_HISTORY.to_string())
                .on_navigation(|webview, to| webview.label() != "main" || history::decide(webview.url().ok().as_ref(), to))
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let places = Places::find(app.path().resource_dir().ok());
            // First: it ends a move that was switched already, and says where the library is then.
            let library = library::Library::new(places.gone, nyxd_server::moving::wish(&places.root));
            let usual = library.run == library::Run::Usual;
            places.make();
            let words = Words::new(
                places.code.join("nyxdiffusion").join("locales"),
                places.library.clone(),
                places.root.join("language.txt"),
            );
            // The app's server: the page and what it asks, the engine behind it for the rest. It
            // stays up while the engine is restarted; the page's port is kept from start to
            // start, so the page keeps the settings it holds for its address.
            let saved = settings::load(&places.settings).unwrap_or_default();
            let wanted = saved.engine.port;
            let can = update::can_update(&update::pubkey_of(&serde_json::to_value(&app.config().plugins).unwrap_or_default()));
            let unfinished = std::env::current_exe().ok().and_then(|program| update::unfinished(program.parent()?));
            if let Some(version) = &unfinished {
                places.note(&format!("update: the install of {version} did not get to its end"));
            }
            app.manage(update::Updates::new(&app.package_info().version.to_string(), can, saved.updates.look, unfinished.is_some()));
            if can && usual {
                // A little after the start, so the engine and the page come first; the option may be
                // switched on or off meanwhile.
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let mut last: Option<(std::time::Instant, bool)> = None;
                    std::thread::sleep(update::FIRST_LOOK);
                    loop {
                        let auto = handle.state::<update::Updates>().view().auto;
                        if update::is_due(auto, last.map(|(at, answered)| (at.elapsed(), answered))) {
                            let view = tauri::async_runtime::block_on(look_for_update(&handle));
                            last = Some((std::time::Instant::now(), view.error.is_empty()));
                        }
                        std::thread::sleep(update::STEP);
                    }
                });
            }
            // Nothing opens a library that is moved or gone: the page's address is not taken either,
            // so that the start after this one has it.
            let listener = usual.then(|| std::net::TcpListener::bind(("127.0.0.1", engine::free_port(wanted)))).transpose()?;
            let page_port = listener.as_ref().map_or(Ok(wanted), |listener| listener.local_addr().map(|address| address.port()))?;
            app.add_capability(page_rights(page_port))?;
            // Before the first download: the engine's packages, and the look for a new version.
            nyxd_server::proxy::open(&places.library);
            let worker = nyxd_server::Worker::default();
            // A key for this run: the server sends it to the engine, which takes nothing without it.
            let worker_key = nyxd_server::new_key();
            let downloads = Arc::new(nyxd_server::downloads::Downloads::new(&places.library));
            let exports = Arc::new(nyxd_server::export::Exports::default());
            let config = nyxd_server::Config {
                downloads: downloads.clone(),
                exports: exports.clone(),
                code: places.code.clone(),
                data: places.library.clone(),
                root: places.root.clone(),
                worker_key: worker_key.clone(),
                styles: Some(places.styles()),
                style_grid: Some(places.tool_folders().style_grid),
            };
            let served = worker.clone();
            if let Some(listener) = listener {
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = nyxd_server::serve_std(listener, config, served).await {
                        eprintln!("the app's server stopped: {error}");
                    }
                });
            }
            places.note(&format!("started; root {} code {} library {} ({:?}), the page on port {page_port}", places.root.display(), places.code.display(), places.library.display(), library.run));
            app.manage(AppState {
                places,
                engine: Engine::new(worker, page_port, worker_key),
                page: Mutex::new(PageState::default()),
                drawn: AtomicBool::new(false),
                splash: Mutex::new(None),
                words,
                downloads,
                exports,
                library,
                repair: Mutex::new(if unfinished.is_some() { Repair::ToAsk } else { Repair::Settled }),
            });
            app.manage(downloads::Downloads::default());
            // Made here, not by Tauri from the settings, so that it can say where a file was saved.
            let window = app.config().app.windows.iter().find(|window| window.label == "main").cloned().expect("the main window's settings");
            tauri::WebviewWindowBuilder::from_config(app.handle(), &window)?
                .on_download(downloads::hook)
                // Several pictures saved at once: asked for by the user already.
                .on_permission_request(|_, kind| match kind {
                    tauri::webview::PermissionKind::AutomaticDownloads => tauri::webview::PermissionResponse::Allow,
                    _ => tauri::webview::PermissionResponse::Default,
                })
                .build()?;
            build_tray(app)?;
            library::begin(app.handle());
            if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = fit_window(&window) {
                    app.state::<AppState>().places.note(&format!("the window could not be fitted to the screen: {error}"));
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the log window closes only it; closing the main one asks to quit.
            if let (WindowEvent::CloseRequested { api, .. }, "main") = (event, window.label()) {
                api.prevent_close();
                quit(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            setup_info,
            save_setup,
            source_kind,
            start_engine,
            engine_status,
            engine_lines,
            open_log_window,
            problem_report,
            open_logs,
            open_setup,
            pick_folder,
            open_folder,
            show_saved,
            show_picture,
            save_folders,
            save_place,
            save_report,
            open_issue,
            report_fits,
            copy_text,
            page_state,
            set_language,
            set_look,
            set_scale,
            look,
            words,
            update_state,
            update_check,
            update_install,
            update_auto,
            library::library_state,
            library::library_go,
            library::library_stay,
            library::library_again,
            library::library_choose,
            library::library_anew,
            proxy_state,
            proxy_set,
            library::library_place,
            library::library_look,
            library::library_move,
            library::library_open,
            library::library_remove_old
        ])
        .build(tauri::generate_context!())
        .expect("NyxDiffusion could not start")
        .run(|_app, _event| {
            // The last word before Tauri starts the next copy, when one was asked for.
            #[cfg(target_os = "linux")]
            if let tauri::RunEvent::Exit = _event {
                leave_mount();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{fitted, install_trouble, look_of, picture_of, repairing, update, without_mount, zoom_of, AtWork, Loss, PageState, Phase};

    /// [SHELL-043] The copy that starts after an update or a move of the library gets the system's
    /// own libraries: nothing of the old AppImage's mount stays, and nothing else is touched.
    #[test]
    fn a_restart_leaves_the_mount_of_the_appimage() {
        let old = "/tmp/.mount_NyxDifab";
        let vars = [
            ("APPDIR", "/tmp/.mount_NyxDifab"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_NyxDifab/usr/lib/:/tmp/.mount_NyxDifab/lib/:"),
            ("GTK_PATH", "/tmp/.mount_NyxDifab//usr/lib/gtk-3.0"),
            ("PATH", "/tmp/.mount_NyxDifab/usr/bin/:/usr/local/bin:/usr/bin"),
            ("XDG_DATA_DIRS", "/tmp/.mount_NyxDifab/usr/share:/usr/share:"),
            ("APPIMAGE", "/home/me/NyxDiffusion.AppImage"),
            ("OTHER", "/tmp/.mount_NyxDifabc/usr/lib"),
            ("HOME", "/home/me"),
        ];
        let vars = || vars.iter().map(|(name, value)| (name.to_string(), value.to_string()));
        let of = |name: &str, rest: Option<&str>| (name.to_string(), rest.map(String::from));
        let left = [
            of("APPDIR", None),
            of("LD_LIBRARY_PATH", None),
            of("GTK_PATH", None),
            of("PATH", Some("/usr/local/bin:/usr/bin")),
            of("XDG_DATA_DIRS", Some("/usr/share")),
        ];
        assert_eq!(without_mount(vars(), old), left);
        assert_eq!(without_mount(vars(), &format!("{old}/")), left);
        assert_eq!(without_mount(vars(), ""), []);
    }

    /// [SHELL-032] Only a picture that is there is shown, and nothing that names a way out of the folder.
    #[test]
    fn shell_032_a_picture_is_known_by_its_id_alone() {
        let library = std::env::temp_dir().join(format!("nyx-show-{}", std::process::id()));
        std::fs::create_dir_all(library.join("images")).unwrap();
        let id = "0a".repeat(16);
        assert_eq!(picture_of(&library, &id), None);
        let file = library.join("images").join(format!("{id}.png"));
        std::fs::write(&file, b"x").unwrap();
        std::fs::write(library.join("settings.png"), b"x").unwrap();
        assert_eq!(picture_of(&library, &id), Some(file));
        for wrong in ["", "../settings", "0A0A0A0A0A0A0A0A0A0A0A0A0A0A0A0A", &format!("{id}0"), "..\\..\\0a0a0a0a0a0a0a0a0a0a0a0a0a"] {
            assert_eq!(picture_of(&library, wrong), None, "{wrong}");
        }
        std::fs::remove_dir_all(&library).unwrap();
    }

    #[test]
    fn shell_009_what_stopping_the_engine_loses_is_asked_about() {
        let of = |phase, busy: bool, unkept| AtWork::of(phase, PageState { jobs: busy.then(|| "a".to_string()).into_iter().collect(), unkept, ..PageState::default() }, Vec::new(), Vec::new()).losses();
        // [SAFE-048] A GIF or a WebM being made of a film was cut without a question.
        assert_eq!(AtWork::of(Phase::Ready, PageState { films: vec!["gif".into()], ..PageState::default() }, Vec::new(), Vec::new()).losses(), [Loss::Export]);
        assert_eq!(of(Phase::Ready, false, false), []);
        assert_eq!(of(Phase::Ready, true, true), [Loss::Job, Loss::Work]);
        assert_eq!(of(Phase::Ready, false, true), [Loss::Work]);
        for phase in [Phase::Starting, Phase::Stopped, Phase::Failed] {
            assert_eq!(of(phase, true, true), [], "the page is not there to lose it");
            // [SHELL-016] The app's own server fetches files, with the engine or without it.
            assert_eq!(AtWork::of(phase, PageState::default(), vec!["file".into()], Vec::new()).losses(), [Loss::Download]);
            // [SAFE-018] So does it export, and nobody was asked before that was cut.
            assert_eq!(AtWork::of(phase, PageState::default(), Vec::new(), vec!["export".into()]).losses(), [Loss::Export]);
        }
    }

    #[test]
    fn shell_015_work_begun_while_an_update_downloads_is_asked_about() {
        let ids = |all: &[&str]| all.iter().map(|id| id.to_string()).collect::<Vec<_>>();
        let work = |jobs: &[&str], unkept, downloads: &[&str]| AtWork { jobs: ids(jobs), unkept, downloads: ids(downloads), exports: Vec::new() };
        let nothing = AtWork::default();
        // Agreed to already, or finished meanwhile: no second question.
        assert_eq!(work(&["a"], false, &["f"]).since(&work(&["a", "b"], false, &["f"])).losses(), []);
        assert_eq!(nothing.since(&work(&["a"], true, &["f"])).losses(), []);
        // Begun since, even where another of its kind was agreed to.
        assert_eq!(work(&["a"], false, &[]).since(&nothing).losses(), [Loss::Job]);
        assert_eq!(work(&["a", "b"], false, &["f"]).since(&work(&["a"], false, &["f"])).losses(), [Loss::Job]);
        assert_eq!(work(&[], false, &["f", "g"]).since(&work(&["a"], false, &["f"])).losses(), [Loss::Download]);
        // [SAFE-018] An export begun while the installer was on its way.
        let exporting = |all: &[&str]| AtWork { exports: ids(all), ..AtWork::default() };
        assert_eq!(exporting(&["a", "b"]).since(&exporting(&["a"])).losses(), [Loss::Export]);
        assert_eq!(exporting(&["a"]).since(&exporting(&["a"])).losses(), []);
        assert_eq!(work(&[], true, &[]).since(&work(&[], true, &[])).losses(), [Loss::Work], "it may have grown");
    }

    #[test]
    fn shell_019_installing_again_says_how_far_it_is() {
        let updates = update::Updates::new("0.1.2", true, false, true);
        let mut view = updates.view();
        assert!(view.unfinished);
        assert_eq!(repairing(&view), "The installation did not finish.");
        view.checking = true;
        assert_eq!(repairing(&view), "Looking for the installer on GitHub.");
        (view.checking, view.installing, view.done, view.total) = (false, true, 3 << 20, Some(82 << 20));
        assert_eq!(repairing(&view), "Downloading the installer: 3 of 82 MB.");
    }

    #[test]
    fn each_failure_of_an_install_is_said_in_words() {
        let said = ["offline", "refused", "signature", "other", "unreadable", "package", "denied"].map(install_trouble);
        assert_eq!(said[3], said[4]);
        assert_eq!(said.iter().collect::<std::collections::HashSet<_>>().len(), 6);
    }

    #[test]
    fn a_window_too_big_for_its_screen_is_made_to_fit() {
        // 1440×900 at 150 % on 1920×1080, its taskbar 72 dots high.
        let room = (0, 0, 1920, 1008);
        assert_eq!(fitted((-120, -171, 2160, 1398), room), Some((0, 0, 1920, 1008)));
        // Only as much as is needed: the width that fits is kept, and the place too.
        assert_eq!(fitted((100, 50, 1500, 1200), room), Some((100, 0, 1500, 1008)));
        assert_eq!(fitted((900, 50, 1500, 1200), room), Some((420, 0, 1500, 1008)));
        // One that fits is left where it is, even half over the edge or on the very size.
        assert_eq!(fitted((1500, 700, 1200, 800), room), None);
        assert_eq!(fitted((0, 0, 1920, 1008), room), None);
        // A second screen to the left, and a taskbar at the top.
        assert_eq!(fitted((-1366, 0, 2000, 900), (-1366, 40, 1366, 728)), Some((-1366, 40, 1366, 728)));
    }

    #[test]
    fn the_size_of_the_page_stays_in_its_bounds() {
        assert_eq!([50.0, 100.0, 125.0, 200.0].map(zoom_of), [0.5, 1.0, 1.25, 2.0]);
        // Out of bounds, or not a number: as it was made.
        assert_eq!([49.0, 201.0, 0.0, -100.0, f64::NAN, f64::INFINITY].map(zoom_of), [1.0; 6]);
    }

    #[test]
    fn the_look_is_read_with_defaults_for_anything_else() {
        let all = |theme: &str, motion: &str, splash: &str, figure: &str| {
            (theme.to_string(), motion.to_string(), splash.to_string(), figure.to_string())
        };
        assert_eq!(look_of("light less"), all("light", "less", "list", "spark"));
        assert_eq!(look_of("dark none\n"), all("dark", "none", "list", "spark"));
        assert_eq!(look_of("light"), all("light", "system", "list", "spark"));
        assert_eq!(look_of(""), all("dark", "system", "list", "spark"));
        assert_eq!(look_of("purple fast"), all("dark", "system", "list", "spark"));
        assert_eq!(look_of("LIGHT less"), all("dark", "less", "list", "spark"));
        assert_eq!(look_of("light less ring none"), all("light", "less", "ring", "none"));
        assert_eq!(look_of("light less ring moon"), all("light", "less", "ring", "spark"));
        assert_eq!(look_of("dark system path spark\n"), all("dark", "system", "path", "spark"));
        assert_eq!(look_of("dark system list none"), all("dark", "system", "list", "none"));
        assert_eq!(look_of("dark system wheel cat"), all("dark", "system", "list", "spark"));
        assert_eq!(look_of("dark system RING Moon"), all("dark", "system", "list", "spark"));
        // A figure of an earlier build (the moon, an owl) falls back to the spark.
        assert_eq!(look_of("dark system list owl"), all("dark", "system", "list", "spark"));
    }
}
