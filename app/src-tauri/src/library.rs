//! The library moved, and looked for when it is gone (nyxd_server::moving), as the window shows it.
//! The page asks for a move and the app starts anew: with a move to make, or the library gone, that
//! run starts neither the server nor the engine, only the app's own page at #library; when it is
//! done, the app starts anew once more, as usual.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::{AppState, Loss};
use nyxd_server::moving::{self, Going, Look, Old, Progress, Removed, Wish};

/// What this run of the app is for.
#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Run {
    Usual,
    Move,
    Gone,
}

pub struct Library {
    pub run: Run,
    going: Arc<Going>,
    moving: Mutex<Moving>,
}

#[derive(Default)]
struct Moving {
    from: PathBuf,
    to: PathBuf,
    at_work: bool,
    /// Begun by a run before this one, which did not end it.
    broken: bool,
    trouble: String,
}

/// For the app's own page.
#[derive(Serialize)]
pub struct State {
    run: Run,
    from: PathBuf,
    to: PathBuf,
    at_work: bool,
    broken: bool,
    trouble: String,
    progress: Progress,
}

impl Library {
    pub fn new(gone: bool, wish: Option<Wish>) -> Library {
        let run = match &wish {
            _ if gone => Run::Gone,
            Some(_) => Run::Move,
            None => Run::Usual,
        };
        let moving = wish.map(|wish| Moving { broken: wish.started, from: wish.from, to: wish.to, ..Moving::default() }).unwrap_or_default();
        Library { run, going: Arc::default(), moving: Mutex::new(moving) }
    }

    /// Whether files are being copied now.
    pub fn at_work(&self) -> bool {
        self.moving.lock().unwrap().at_work
    }
}

/// At the start: a move asked for in the run before is made at once; one that was broken off waits
/// for the user's word.
pub fn begin(app: &AppHandle) {
    let state = app.state::<AppState>();
    let library = &state.library;
    if library.run == Run::Move && !library.moving.lock().unwrap().broken {
        go(app);
    }
}

fn go(app: &AppHandle) {
    let state = app.state::<AppState>();
    {
        let mut moving = state.library.moving.lock().unwrap();
        if moving.at_work || state.library.run != Run::Move {
            return;
        }
        (moving.at_work, moving.broken) = (true, false);
        moving.trouble.clear();
        state.places.note(&format!("library: moving to {}", moving.to.display()));
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let made = moving::run(&state.places.root, &state.library.going);
        match made {
            Ok(to) => {
                state.places.note(&format!("library: moved to {}", to.display()));
                app.request_restart();
            }
            Err(why) => {
                state.places.note(&format!("library: not moved: {why}"));
                let mut moving = state.library.moving.lock().unwrap();
                (moving.at_work, moving.trouble) = (false, why);
            }
        }
    });
}

// ---- commands of the app's own page --------------------------------------------------------

#[tauri::command]
pub fn library_state(state: tauri::State<AppState>) -> State {
    let library = &state.library;
    let moving = library.moving.lock().unwrap();
    State {
        run: library.run,
        from: if library.run == Run::Gone { state.places.library.clone() } else { moving.from.clone() },
        to: moving.to.clone(),
        at_work: moving.at_work,
        broken: moving.broken,
        trouble: moving.trouble.clone(),
        progress: library.going.progress(),
    }
}

/// The move, or the rest of it.
#[tauri::command]
pub fn library_go(app: AppHandle) {
    go(&app);
}

/// The library stays where it is: a move at work is stopped, what it copied is taken away.
#[tauri::command]
pub async fn library_stay(app: AppHandle) -> Result<(), String> {
    let done = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = done.state::<AppState>();
        if state.library.run != Run::Move {
            return Ok(());
        }
        state.library.going.stop();
        while state.library.at_work() {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        moving::stay(&state.places.root)
    }).await.map_err(|error| error.to_string())??;
    app.state::<AppState>().places.note("library: stays where it is");
    app.request_restart();
    Ok(())
}

/// Whether the library is in its place now; then the app starts with it.
#[tauri::command]
pub fn library_again(app: AppHandle, state: tauri::State<AppState>) -> bool {
    let there = matches!(moving::find(&state.places.root), moving::Found::Here(_));
    if there && state.library.run == Run::Gone {
        app.request_restart();
    }
    there
}

#[tauri::command]
pub fn library_choose(app: AppHandle, state: tauri::State<AppState>, folder: PathBuf) -> Result<(), String> {
    if state.library.run != Run::Gone {
        return Ok(());
    }
    moving::choose(&state.places.root, &folder)?;
    state.places.note(&format!("library: chosen in {}", folder.display()));
    app.request_restart();
    Ok(())
}

/// An empty library, once the user has said so twice.
#[tauri::command]
pub fn library_anew(app: AppHandle, state: tauri::State<AppState>) -> Result<(), String> {
    if state.library.run != Run::Gone {
        return Ok(());
    }
    moving::begin_anew(&state.places.root)?;
    state.places.note(&format!("library: begun anew, it was in {}", state.places.library.display()));
    app.request_restart();
    Ok(())
}

// ---- commands of the engine's page ---------------------------------------------------------

#[derive(Serialize)]
pub struct Place {
    folder: PathBuf,
    old: Option<Old>,
    /// The library used before this one, when it is there.
    earlier: Option<PathBuf>,
    /// What a move that was broken off left and nothing uses.
    unfinished: Option<PathBuf>,
    /// The first time it is asked after a move.
    fresh: bool,
}

/// Where the library is, and the old copy of it that is still there.
#[tauri::command]
pub async fn library_place(app: AppHandle) -> Result<Place, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let places = &app.state::<AppState>().places;
        Place { folder: places.library.clone(), old: moving::old(&places.root), earlier: moving::earlier(&places.root), unfinished: moving::unfinished(&places.root), fresh: moving::tell(&places.root) }
    }).await.map_err(|error| error.to_string())
}

/// What a move to the folder chosen would take, or why it cannot be.
#[tauri::command]
pub async fn library_look(app: AppHandle, folder: PathBuf) -> Result<Look, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let places = &app.state::<AppState>().places;
        moving::look(&places.root, &places.code, &folder)
    }).await.map_err(|error| error.to_string())?
}

/// The move asked for, once the user has said so: the app starts anew and makes it. Not while
/// something is at work, which would be lost.
#[tauri::command]
pub async fn library_move(app: AppHandle, folder: PathBuf) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<AppState>();
        if let Some(why) = state.at_work().losses().first().map(waits) {
            return Err(why.to_string());
        }
        let look = moving::ask(&state.places.root, &state.places.code, &folder)?;
        state.places.note(&format!("library: to be moved to {}, {} files", look.to.display(), look.files));
        state.engine.stop();
        Ok(())
    }).await.map_err(|error| error.to_string())??;
    app.request_restart();
    Ok(())
}

/// Another library in place of this one: what folder it is, or, when the user is `sure`, the app
/// starts anew with it. Not while something is at work, as with a move.
#[tauri::command]
pub async fn library_open(app: AppHandle, folder: PathBuf, sure: bool) -> Result<PathBuf, String> {
    let handle = app.clone();
    let to = tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<AppState>();
        if let Some(why) = state.at_work().losses().first().map(waits).filter(|_| sure) {
            return Err(why.to_string());
        }
        let to = moving::open(&state.places.root, &folder, sure)?;
        if sure {
            state.places.note(&format!("library: {} opened in place of {}", to.display(), state.places.library.display()));
            state.engine.stop();
        }
        Ok(to)
    }).await.map_err(|error| error.to_string())??;
    if sure {
        app.request_restart();
    }
    Ok(to)
}

fn waits(loss: &Loss) -> &'static str {
    match loss {
        Loss::Job => moving::WAITS_JOB,
        Loss::Work => moving::WAITS_WORK,
        Loss::Download => moving::WAITS_DOWNLOAD,
        Loss::Export => moving::WAITS_EXPORT,
    }
}

/// The old copy removed, by its own yes; `files` is the number the user was shown.
#[tauri::command]
pub async fn library_remove_old(app: AppHandle, files: usize) -> Result<Removed, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let places = &app.state::<AppState>().places;
        let made = moving::remove_old(&places.root, files);
        places.note(&format!("library: the old copy: {made:?}"));
        made
    }).await.map_err(|error| error.to_string())?
}
