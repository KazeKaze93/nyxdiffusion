//! NyxDiffusion's desktop shell: one window, a tray icon, and the engine it starts and stops.
//!
//! The window first shows the app's own page (app/splash): setting up on the first run, the
//! engine starting, or why it stopped. Once the engine answers, the window goes to the page the
//! engine serves, the same NyxDiffusion page the hosts show.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod detect;
mod engine;
mod job;
mod places;
mod python;
mod settings;
mod words;

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Url, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use engine::{Engine, Phase, Status};
use places::Places;
use settings::Settings;
use words::Words;

#[derive(Default, Clone, Copy)]
struct PageState {
    unkept: bool,
    busy: bool,
}

pub struct AppState {
    places: Places,
    engine: Engine,
    page: Mutex<PageState>,
    splash: Mutex<Option<Url>>,
    words: Words,
}

/// Go to the app's own page, at the given step (setup, start or failed).
pub fn show_splash(app: &AppHandle, step: &str) {
    let state = app.state::<AppState>();
    *state.page.lock().unwrap() = PageState::default();
    let Some(mut url) = state.splash.lock().unwrap().clone().or_else(own_page) else { return };
    url.set_fragment(Some(step));
    if let Some(window) = app.get_webview_window("main") {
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

/// Quit, asking first while a job runs or a tool holds work that was not kept. Quitting ends
/// the engine with the app (see job.rs).
fn quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    let page = *state.page.lock().unwrap();
    if state.engine.phase() != Phase::Ready || !(page.busy || page.unkept) {
        exit(app);
        return;
    }
    let words = &state.words;
    let text = if page.busy {
        words.tr("A job is still running. Quitting stops it, and what it has not made yet is lost.")
    } else {
        words.tr("A tool holds work that was not kept. Quitting loses it.")
    };
    show_window(app);
    let handle = app.clone();
    let mut ask = app.dialog().message(text);
    // Owned by the window, so it stays above it (a dialog without an owner can open behind it).
    if let Some(window) = app.get_webview_window("main") {
        ask = ask.parent(&window);
    }
    ask
        .title(words.tr("Quit NyxDiffusion?"))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(words.tr("Quit"), words.tr("Stay")))
        .show(move |go| {
            if go {
                exit(&handle);
            }
        });
}

/// The engine is stopped first: on Windows closing its job object would end it anyway, elsewhere
/// nothing else would.
fn exit(app: &AppHandle) {
    app.state::<AppState>().engine.stop();
    app.exit(0);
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
    models: Vec<String>,
    old_data: Vec<String>,
    library_has_data: bool,
    /// What installing the own Python downloads, and whether this machine can run it.
    python_size: String,
    nvidia: bool,
}

/// Whether settings are enough to start: a ComfyUI that is there, or with the own Python a
/// Stability Matrix models folder instead.
fn is_configured(saved: &Settings) -> bool {
    let comfyui = PathBuf::from(&saved.engine.comfyui);
    if !saved.engine.comfyui.is_empty() && detect::is_comfyui(&comfyui) {
        return saved.engine.own_python() || detect::find_python(&comfyui).is_some();
    }
    saved.engine.own_python()
        && saved.engine.comfyui.is_empty()
        && saved.models.layout == "stability-matrix"
        && PathBuf::from(&saved.models.root).is_dir()
}

#[tauri::command]
fn setup_info(state: tauri::State<AppState>) -> SetupInfo {
    let places = &state.places;
    let saved = settings::load(&places.settings);
    SetupInfo {
        root: places.root.to_string_lossy().into_owned(),
        configured: saved.as_ref().is_some_and(is_configured),
        settings: saved.unwrap_or_default(),
        comfyui: detect::comfyui_folders(&places.code),
        models: detect::model_folders(),
        old_data: detect::old_data(),
        library_has_data: detect::has_library(&places.library),
        python_size: python::DOWNLOAD_SIZE.to_string(),
        nvidia: python::has_nvidia(),
    }
}

#[derive(Deserialize)]
struct Setup {
    python: String,
    comfyui: String,
    models_layout: String,
    models_root: String,
    copy_from: String,
}

#[tauri::command]
async fn save_setup(app: AppHandle, setup: Setup) -> Result<String, String> {
    let own_python = setup.python != settings::COMFYUI;
    let comfyui_text = setup.comfyui.trim().to_string();
    let comfyui = PathBuf::from(&comfyui_text);
    if own_python && !python::has_nvidia() {
        return Err("NyxDiffusion's own Python needs an NVIDIA graphics card for now. Choose the Python of a ComfyUI instead.".into());
    }
    if !comfyui_text.is_empty() && !detect::is_comfyui(&comfyui) {
        return Err("That folder is not ComfyUI: it has no main.py and no comfy folder.".into());
    }
    if !own_python && comfyui_text.is_empty() {
        return Err("Choose the ComfyUI whose Python runs the engine.".into());
    }
    if !own_python && detect::find_python(&comfyui).is_none() {
        return Err("That ComfyUI has no Python of its own (no venv and no python_embeded).".into());
    }
    let layout = if setup.models_layout == "stability-matrix" || comfyui_text.is_empty() { "stability-matrix" } else { "comfyui" };
    let models_root = setup.models_root.trim().to_string();
    if layout == "stability-matrix" && !PathBuf::from(&models_root).is_dir() {
        return Err(if comfyui_text.is_empty() {
            "Without a ComfyUI, choose a folder of models laid out as Stability Matrix's.".into()
        } else {
            "The models folder is not there.".into()
        });
    }
    let state = app.state::<AppState>();
    let mut saved = settings::load(&state.places.settings).unwrap_or_default();
    saved.engine.python = if own_python { settings::OWN } else { settings::COMFYUI }.into();
    saved.engine.comfyui = if comfyui_text.is_empty() { String::new() } else { comfyui.to_string_lossy().into_owned() };
    saved.models.layout = layout.into();
    saved.models.root = if layout == "stability-matrix" { models_root } else { String::new() };
    settings::save(&state.places.settings, &saved)?;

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
    state.places.note(&format!("settings saved: python {}, comfyui {:?}", saved.engine.python, saved.engine.comfyui));
    Ok(said)
}

#[tauri::command]
fn start_engine(app: AppHandle, state: tauri::State<AppState>) {
    state.engine.start(&app);
}

#[tauri::command]
fn engine_status(state: tauri::State<AppState>) -> Status {
    state.engine.status()
}

#[tauri::command]
fn open_log(app: AppHandle, state: tauri::State<AppState>) {
    let _ = app.opener().open_path(state.places.engine_log().to_string_lossy(), None::<&str>);
}

/// From the engine's page: whether a job runs and whether a tool holds work not kept.
#[tauri::command]
fn page_state(state: tauri::State<AppState>, unkept: bool, busy: bool) {
    *state.page.lock().unwrap() = PageState { unkept, busy };
    state.places.note(&format!("page: busy {busy}, unkept {unkept}"));
}

/// From the engine's page: the language chosen there, for the tray, the dialogs and the app's
/// own page. The tray menu is made again when it changes.
#[tauri::command]
fn set_language(app: AppHandle, state: tauri::State<AppState>, code: String) {
    if !state.words.choose(&code) {
        return;
    }
    state.places.note(&format!("language: {}", state.words.code()));
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("main"), tray_menu(&app)) {
        let _ = tray.set_menu(Some(menu));
    }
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
    let restart = MenuItem::with_id(app, "restart", words.tr("Restart the engine"), true, None::<&str>)?;
    let setup = MenuItem::with_id(app, "setup", words.tr("Settings…"), true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", words.tr("Quit"), true, None::<&str>)?;
    Menu::with_items(
        app,
        &[
            &show,
            &PredefinedMenuItem::separator(app)?,
            &pictures,
            &log,
            &PredefinedMenuItem::separator(app)?,
            &restart,
            &setup,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )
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
                let _ = std::fs::create_dir_all(&folder);
                let _ = app.opener().open_path(folder.to_string_lossy(), None::<&str>);
            }
            "log" => {
                let state = app.state::<AppState>();
                let _ = app.opener().open_path(state.places.engine_log().to_string_lossy(), None::<&str>);
            }
            "restart" => {
                show_window(app);
                restart_engine(app, "start");
            }
            "setup" => {
                show_window(app);
                restart_engine(app, "setup");
            }
            "quit" => quit(app),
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let places = Places::find(app.path().resource_dir().ok());
            places.make();
            let words = Words::new(
                places.code.join("nyxdiffusion").join("locales"),
                places.library.join("locales"),
                places.root.join("language.txt"),
            );
            places.note(&format!("started; root {} code {}", places.root.display(), places.code.display()));
            app.manage(AppState {
                places,
                engine: Engine::new(),
                page: Mutex::new(PageState::default()),
                splash: Mutex::new(None),
                words,
            });
            build_tray(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                quit(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            setup_info,
            save_setup,
            start_engine,
            engine_status,
            open_log,
            page_state,
            set_language,
            words
        ])
        .run(tauri::generate_context!())
        .expect("NyxDiffusion could not start");
}
