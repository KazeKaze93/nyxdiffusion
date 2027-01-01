//! A picture edited in another program (`edits.py`): the editors installed, the folder of
//! edits, and what comes back from it.
//!
//! A version is saved as a PNG into the data folder's "edits" folder and opened in the chosen
//! editor (Photoshop, Krita, GIMP, Paint.NET, Clip Studio Paint, or the program PNG files open
//! with). The folder is watched: when the file is saved again, what was saved comes back as a new
//! version of the picture, and a later save as one more. With no editor the file can be taken
//! elsewhere and dropped back on the picture. `edits.json` keeps the editor chosen last and each
//! file's picture, version and how it was when last seen, as the engine wrote it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::pictures::{self, Opened, Pixels};
use crate::py;

/// The program PNG files open with.
pub const SYSTEM: &str = "system";
/// Seconds between two looks at the folder.
pub const WATCH_EVERY: f64 = 2.0;
/// Seconds a file is left alone after it changed: an editor may still be writing.
pub const SETTLE: f64 = 1.0;

struct Known {
    id: &'static str,
    name: &'static str,
    /// The executables Windows' App Paths may list.
    exes: &'static [&'static str],
    /// Where to look under each Program Files folder.
    folders: &'static [&'static str],
    /// macOS app globs.
    apps: &'static [&'static str],
    /// Linux commands.
    commands: &'static [&'static str],
}

const KNOWN: [Known; 5] = [
    Known {
        id: "photoshop",
        name: "Photoshop",
        exes: &["Photoshop.exe"],
        folders: &[r"Adobe\Adobe Photoshop*\Photoshop.exe"],
        apps: &["/Applications/Adobe Photoshop*/Adobe Photoshop*.app"],
        commands: &[],
    },
    Known { id: "krita", name: "Krita", exes: &["krita.exe"], folders: &[r"Krita*\bin\krita.exe"], apps: &["/Applications/krita.app"], commands: &["krita"] },
    Known {
        id: "gimp",
        name: "GIMP",
        exes: &["gimp.exe"],
        folders: &[r"GIMP*\bin\gimp-*.exe", r"GIMP*\bin\gimp.exe"],
        apps: &["/Applications/GIMP*.app"],
        commands: &["gimp"],
    },
    Known { id: "paintnet", name: "Paint.NET", exes: &["paintdotnet.exe"], folders: &[r"paint.net\paintdotnet.exe"], apps: &[], commands: &[] },
    Known {
        id: "clipstudio",
        name: "Clip Studio Paint",
        exes: &["CLIPStudioPaint.exe"],
        folders: &[r"CELSYS\CLIP STUDIO*\CLIP STUDIO PAINT\CLIPStudioPaint.exe"],
        apps: &["/Applications/CLIP STUDIO*/CLIP STUDIO PAINT.app"],
        commands: &[],
    },
];

/// Where an editor sold on Steam is, under a Steam library's steamapps\common.
fn steam_places(id: &str) -> &'static [&'static str] {
    match id {
        "krita" => &[r"Krita\krita\bin\krita.exe", r"Krita\bin\krita.exe"],
        "paintnet" => &[r"paint.net\paintdotnet.exe"],
        "clipstudio" => &[r"CLIP STUDIO PAINT*\CLIP STUDIO PAINT\CLIPStudioPaint.exe", r"CLIP STUDIO*\CLIPStudioPaint.exe"],
        _ => &[],
    }
}

/// `os.path.normpath`: one kind of separator, no "." and ".." parts, on Windows the drive kept.
/// `std::path::absolute` takes the ".." out on Windows alone, so a check that a path lies in a
/// folder goes by this one.
pub fn normpath(path: &str) -> String {
    if !cfg!(windows) {
        let kept = without_dots(path, '/');
        return match (path.starts_with('/'), kept.is_empty()) {
            (true, _) => format!("/{kept}"),
            (false, true) => ".".into(),
            (false, false) => kept,
        };
    }
    let path = path.replace('/', "\\");
    let (prefix, rest) = if let Some(unc) = path.strip_prefix(r"\\") {
        // \\server\share\...: the share is the prefix.
        let parts: Vec<&str> = unc.splitn(3, '\\').collect();
        let share = format!(r"\\{}\{}", parts.first().unwrap_or(&""), parts.get(1).unwrap_or(&""));
        (share, format!(r"\{}", parts.get(2).unwrap_or(&"")))
    } else if path.len() >= 2 && path.as_bytes()[1] == b':' {
        (path[..2].to_string(), path[2..].to_string())
    } else {
        (String::new(), path.clone())
    };
    let rooted = rest.starts_with('\\');
    let body = without_dots(&rest, '\\');
    let made = format!("{prefix}{}{body}", if rooted { "\\" } else { "" });
    if made.is_empty() { ".".into() } else { made }
}

/// The parts of a path joined again without "." and, where there is something before it, "..".
fn without_dots(path: &str, separator: char) -> String {
    let rooted = path.starts_with(separator);
    let mut kept: Vec<&str> = Vec::new();
    for part in path.split(separator) {
        match part {
            "" | "." => {}
            ".." => {
                if kept.last().is_some_and(|last| *last != "..") {
                    kept.pop();
                } else if !rooted {
                    kept.push("..");
                }
            }
            part => kept.push(part),
        }
    }
    kept.join(&separator.to_string())
}

/// `os.path.normcase` on Windows.
fn normcase(path: &str) -> String {
    if cfg!(windows) { path.replace('/', "\\").to_lowercase() } else { path.to_string() }
}

/// `sorted(glob.glob(pattern), reverse=True)`: as Python's glob matches on this system (no
/// hidden names for a wildcard, without regard to case on Windows).
fn glob_newest_first(pattern: &str) -> Vec<String> {
    let options = glob::MatchOptions { case_sensitive: !cfg!(windows), require_literal_separator: true, require_literal_leading_dot: true };
    let mut hits: Vec<String> = match glob::glob_with(pattern, options) {
        Ok(found) => found.filter_map(Result::ok).map(|path| path.to_string_lossy().into_owned()).collect(),
        Err(_) => Vec::new(),
    };
    hits.sort();
    hits.reverse();
    hits
}

fn join(root: &str, part: &str) -> String {
    let root = root.trim_end_matches(['\\', '/']);
    let separator = if cfg!(windows) { "\\" } else { "/" };
    if root.is_empty() { part.to_string() } else { format!("{root}{separator}{part}") }
}

/// Where Windows' App Paths says an executable is, or "".
#[cfg(windows)]
fn app_path(exe: &str) -> String {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let key = format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe}");
        let Ok(opened) = winreg::RegKey::predef(root).open_subkey(key) else { continue };
        let Ok(value) = opened.get_value::<String, _>("") else { continue };
        let value = value.trim().trim_matches('"').to_string();
        if !value.is_empty() && Path::new(&value).is_file() {
            return value;
        }
    }
    String::new()
}

#[cfg(not(windows))]
fn app_path(_exe: &str) -> String {
    String::new()
}

/// Steam's own folders as its registry entries say.
#[cfg(windows)]
fn steam_registered() -> Vec<String> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    let mut found = Vec::new();
    for (root, key, value) in [(HKEY_CURRENT_USER, r"Software\Valve\Steam", "SteamPath"), (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath")] {
        if let Ok(path) = winreg::RegKey::predef(root).open_subkey(key).and_then(|opened| opened.get_value::<String, _>(value)) {
            found.push(normpath(&path));
        }
    }
    found
}

#[cfg(not(windows))]
fn steam_registered() -> Vec<String> {
    Vec::new()
}

/// The Steam libraries of this machine: Steam's own folder, as its registry entry or the usual
/// place says, and every path its libraryfolders.vdf lists.
fn steam_libraries() -> Vec<String> {
    static PATH: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let listed_path = PATH.get_or_init(|| Regex::new(r#""path"\s+"([^"]+)""#).unwrap());
    let mut steam = steam_registered();
    for key in ["ProgramFiles(x86)", "ProgramFiles"] {
        if let Some(root) = std::env::var_os(key).filter(|root| !root.is_empty()) {
            steam.push(join(&root.to_string_lossy(), "Steam"));
        }
    }
    let mut found: Vec<String> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for folder in steam {
        if !Path::new(&folder).is_dir() || seen.contains(&normcase(&folder)) {
            continue;
        }
        seen.push(normcase(&folder));
        found.push(folder.clone());
        let vdf = Path::new(&folder).join("steamapps").join("libraryfolders.vdf");
        let text = std::fs::read(&vdf).map(|raw| String::from_utf8_lossy(&raw).into_owned()).unwrap_or_default();
        for hit in listed_path.captures_iter(&text) {
            let path = normpath(&hit[1].replace(r"\\", "\\"));
            if !seen.contains(&normcase(&path)) && Path::new(&path).is_dir() {
                seen.push(normcase(&path));
                found.push(path);
            }
        }
    }
    found
}

/// `shutil.which(command)`: the first file of that name on PATH, or "".
fn which(command: &str) -> String {
    let Some(paths) = std::env::var_os("PATH") else { return String::new() };
    std::env::split_paths(&paths).map(|folder| folder.join(command)).find(|path| path.is_file()).map(|path| path.to_string_lossy().into_owned()).unwrap_or_default()
}

/// The editors installed on this machine, {"id", "name", "path"} each, and last the program PNG
/// files open with.
pub fn editors() -> Vec<Map<String, Value>> {
    let mut found = Vec::new();
    let mut steam: Option<Vec<String>> = None;
    for known in &KNOWN {
        let mut path;
        if cfg!(windows) {
            path = known.exes.iter().map(|exe| app_path(exe)).find(|hit| !hit.is_empty()).unwrap_or_default();
            let roots: Vec<String> = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"]
                .iter()
                .filter_map(|key| std::env::var_os(key).filter(|root| !root.is_empty()))
                .map(|root| root.to_string_lossy().into_owned())
                .collect();
            for root in &roots {
                if !path.is_empty() {
                    break;
                }
                for pattern in known.folders {
                    if let Some(hit) = glob_newest_first(&join(root, pattern)).into_iter().next() {
                        path = hit;
                        break;
                    }
                }
            }
            let places = steam_places(known.id);
            if path.is_empty() && !places.is_empty() {
                let libraries = steam.get_or_insert_with(steam_libraries);
                let mut hits: Vec<String> = libraries
                    .iter()
                    .flat_map(|library| places.iter().flat_map(move |pattern| glob_newest_first(&join(&join(&join(library, "steamapps"), "common"), pattern))))
                    .collect();
                hits.sort();
                hits.reverse();
                path = hits.into_iter().next().unwrap_or_default();
            }
        } else if cfg!(target_os = "macos") {
            let mut hits: Vec<String> = known.apps.iter().flat_map(|pattern| glob_newest_first(pattern)).collect();
            hits.sort();
            hits.reverse();
            path = hits.into_iter().next().unwrap_or_default();
        } else {
            path = known.commands.iter().map(|command| which(command)).find(|hit| !hit.is_empty()).unwrap_or_default();
        }
        if !path.is_empty() {
            let mut editor = Map::new();
            editor.insert("id".into(), json!(known.id));
            editor.insert("name".into(), json!(known.name));
            editor.insert("path".into(), json!(path));
            found.push(editor);
        }
    }
    let mut system = Map::new();
    system.insert("id".into(), json!(SYSTEM));
    system.insert("name".into(), json!("The program PNG files open with"));
    system.insert("path".into(), json!(""));
    found.push(system);
    found
}

/// Opens a file in an editor of editors() on this machine. NYXD_OPENED_LOG, when set, names a
/// file the editor's id and the file are written to instead (the tests start no program).
pub fn launch(editor: &Map<String, Value>, path: &Path) -> std::io::Result<()> {
    let id = editor.get("id").map(py::py_str).unwrap_or_default();
    let program = editor.get("path").map(py::py_str).unwrap_or_default();
    if let Some(log) = std::env::var_os("NYXD_OPENED_LOG").filter(|log| !log.is_empty()) {
        use std::io::Write;
        return writeln!(std::fs::OpenOptions::new().create(true).append(true).open(log)?, "{id}\t{}", path.display());
    }
    let mut command = if id == SYSTEM || program.is_empty() {
        let opener = if cfg!(windows) { "explorer" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        let mut command = std::process::Command::new(opener);
        command.arg(path);
        command
    } else if cfg!(target_os = "macos") {
        let mut command = std::process::Command::new("open");
        command.arg("-a").arg(&program).arg(path);
        command
    } else {
        let mut command = std::process::Command::new(&program);
        command.arg(path);
        command
    };
    command.spawn().map(|_| ())
}

/// `[round(mtime, 3), float(size)]` of a file, or None when there is none.
fn stamp(path: &Path) -> Option<Value> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).map(|since| since.as_secs_f64()).unwrap_or(0.0);
    Some(json!([py::round_to(modified, 3), meta.len() as f64]))
}

/// `_slug`: a title as a file name's start.
pub fn slug(text: &str) -> String {
    static NOT_WORD: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let not_word = NOT_WORD.get_or_init(|| Regex::new(r"[^A-Za-z0-9]+").unwrap());
    let made: String = not_word.replace_all(text, "-").trim_matches('-').chars().take(40).collect();
    if made.is_empty() { "picture".into() } else { made }
}

/// `json.dump(value, handle, indent=1)`: every character past ASCII escaped, as Python's
/// default ensure_ascii writes it.
fn dumps_ascii_indent_one(value: &Value) -> String {
    let mut out = String::new();
    for c in py::dumps_indent_one(value).chars() {
        if c.is_ascii() {
            out.push(c);
        } else {
            let mut units = [0u16; 2];
            for unit in c.encode_utf16(&mut units) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    out
}

struct Inner {
    state: Map<String, Value>,
    /// The file could not be read yet: `state` is empty and is not written over it.
    unread: bool,
    /// What is known was not written: the next look writes it.
    unsaved: bool,
    /// How many edits came back: the page asks, and reads the library again.
    changes: u64,
    /// The newest edit of each picture, by its draft.
    last: HashMap<String, String>,
}

/// The folder of edits and what is known of each file in it.
pub struct Edits {
    pub folder: PathBuf,
    inner: Mutex<Inner>,
    watching: AtomicBool,
}

/// What `look` hands a changed file to: (draft id, the version it was saved from, the picture)
/// → the new version's id, None when its picture is gone, or Err when it could not be kept now.
pub type Bring<'a> = &'a dyn Fn(&str, &str, Opened) -> Result<Option<String>, ()>;

impl Edits {
    pub fn new(folder: PathBuf) -> Edits {
        let (state, unread) = read(&folder).map_or_else(|_| (Map::new(), true), |state| (state, false));
        Edits { folder, inner: Mutex::new(Inner { state, unread, unsaved: false, changes: 0, last: HashMap::new() }), watching: AtomicBool::new(false) }
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Inner> {
        let mut held = self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if held.unread {
            if let Ok(state) = read(&self.folder) {
                (held.state, held.unread) = (state, false);
            }
        }
        held
    }

    fn write(&self, held: &Inner) -> std::io::Result<()> {
        if held.unread {
            return Err(std::io::ErrorKind::ResourceBusy.into());
        }
        std::fs::create_dir_all(&self.folder)?;
        py::write_whole(&self.folder.join("edits.json"), &dumps_ascii_indent_one(&Value::Object(held.state.clone())))
    }

    /// The editor chosen last, by its id.
    pub fn editor(&self) -> String {
        let held = self.held();
        held.state.get("editor").filter(|value| crate::library::truthy(Some(value))).map(py::py_str).unwrap_or_default()
    }

    pub fn choose(&self, id: &str) -> std::io::Result<()> {
        let mut held = self.held();
        held.state.insert("editor".into(), json!(id));
        self.write(&held)
    }

    /// The version saved into the folder for an editor: its path. A version already there is
    /// saved again over its file only when the file has not been edited since.
    pub fn save(&self, picture: &Pixels, draft: &str, from: &str, title: &str) -> std::io::Result<PathBuf> {
        std::fs::create_dir_all(&self.folder)?;
        let mut held = self.held();
        let name = format!("{}-{}.png", slug(title), from.chars().take(8).collect::<String>());
        let path = self.folder.join(&name);
        let known = files(&held.state).get(&name).cloned();
        let edited = known.as_ref().is_some_and(|known| crate::library::truthy(Some(known)) && path.is_file() && stamp(&path).as_ref() != known.get("stamp"));
        if !edited {
            std::fs::write(&path, pictures::png(picture, &[]))?;
        }
        // An edit not taken in yet keeps the mark it is told by, so `look` still brings it back.
        let seen = known.filter(|_| edited).and_then(|known| known.get("stamp").cloned()).unwrap_or_else(|| json!(stamp(&path)));
        files_mut(&mut held.state).insert(name, json!({"draft": draft, "from": from, "stamp": seen}));
        self.write(&held)?;
        Ok(path)
    }

    /// Takes in each file saved since it was last seen and left alone for SETTLE seconds: the ids
    /// of the new versions.
    pub fn look(&self, now: f64, bring: Bring) -> Vec<String> {
        let mut made = Vec::new();
        let mut held = self.held();
        if held.unsaved {
            held.unsaved = self.write(&held).is_err();
        }
        let names: Vec<String> = files(&held.state).keys().cloned().collect();
        for name in names {
            let path = self.folder.join(&name);
            let Some(now_stamp) = stamp(&path) else {
                files_mut(&mut held.state).shift_remove(&name);
                held.unsaved = self.write(&held).is_err();
                continue;
            };
            let Some(entry) = files(&held.state).get(&name).cloned() else { continue };
            let changed_at = now_stamp[0].as_f64().unwrap_or(0.0);
            if Some(&now_stamp) == entry.get("stamp") || now - changed_at < SETTLE {
                continue;
            }
            // Not a whole picture yet: looked at again later.
            let Some(opened) = std::fs::read(&path).ok().and_then(|data| pictures::brought(&data)) else { continue };
            let draft = entry.get("draft").map(py::py_str).unwrap_or_default();
            let from = entry.get("from").map(py::py_str).unwrap_or_default();
            // Not to be marked as taken in now: it would be taken in once more after the next start.
            if self.write(&held).is_err() {
                continue;
            }
            // Not kept (the disk is full, the library is busy): the file stays as not seen, asked again.
            let Ok(new_id) = bring(&draft, &from, opened) else { continue };
            let Some(Value::Object(kept)) = files_mut(&mut held.state).get_mut(&name) else { continue };
            kept.insert("stamp".into(), now_stamp);
            if let Some(new_id) = new_id {
                // A later save of this file is one more version, made from this one.
                kept.insert("from".into(), json!(new_id));
                made.push(new_id.clone());
                held.last.insert(draft, new_id);
                held.changes += 1;
            }
            held.unsaved = self.write(&held).is_err();
        }
        made
    }

    /// Whether any file is watched.
    pub fn watched(&self) -> bool {
        !files(&self.held().state).is_empty()
    }

    /// (how many edits came back, the newest of the picture whose draft is `draft`).
    pub fn state_of(&self, draft: &str) -> (u64, String) {
        let held = self.held();
        (held.changes, held.last.get(draft).cloned().unwrap_or_default())
    }

    /// True the first time only: the caller starts watching the folder then.
    pub fn begin_watching(&self) -> bool {
        !self.watching.swap(true, Ordering::SeqCst)
    }
}

fn read(folder: &Path) -> std::io::Result<Map<String, Value>> {
    let read = py::read_kept(&folder.join("edits.json"))?;
    Ok(match read {
        Some(Value::Object(state)) if state.get("files").is_some_and(Value::is_object) => state,
        _ => {
            let mut state = Map::new();
            state.insert("editor".into(), json!(""));
            state.insert("files".into(), json!({}));
            state
        }
    })
}

fn files(state: &Map<String, Value>) -> &Map<String, Value> {
    static NONE: std::sync::OnceLock<Map<String, Value>> = std::sync::OnceLock::new();
    state.get("files").and_then(Value::as_object).unwrap_or_else(|| NONE.get_or_init(Map::new))
}

fn files_mut(state: &mut Map<String, Value>) -> &mut Map<String, Value> {
    if !state.get("files").is_some_and(Value::is_object) {
        state.insert("files".into(), json!({}));
    }
    state.get_mut("files").and_then(Value::as_object_mut).expect("made an object just now")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_001_an_edit_saved_just_before_edit_is_pressed_again_still_comes_back() {
        let folder = std::env::temp_dir().join(format!("nyxd-edits-again-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        let edits = Edits::new(folder.clone());
        let of = |value: u8, alpha: u8| Pixels::new(4, 4, 4, [value, value, value, alpha].repeat(16));
        let path = edits.save(&of(10, 0), "draft", "version-1", "seed 5").unwrap();
        // A picture cut out goes to the editor cut out.
        assert_eq!(pictures::open(&std::fs::read(&path).unwrap()).unwrap().alpha, Some(vec![0; 16]));
        std::fs::write(&path, pictures::png(&Pixels::new(5, 5, 3, vec![200; 75]), &[])).unwrap();
        // The page's "Edit" again, before the folder was looked at.
        edits.save(&of(10, 0), "draft", "version-1", "seed 5").unwrap();
        let brought = std::cell::RefCell::new(Vec::new());
        let bring = |draft: &str, _: &str, opened: Opened| {
            brought.borrow_mut().push((draft.to_string(), opened.rgb.width));
            Ok(Some("version-2".to_string()))
        };
        let later = py::seconds_now() + 60.0;
        // [EDIT-006] The library could not take it: the edit was taken as seen and never came back.
        assert_eq!(edits.look(later, &|_, _, _| Err(())), Vec::<String>::new());
        assert_eq!(edits.look(later, &bring), ["version-2"]);
        assert_eq!(edits.look(later, &bring), Vec::<String>::new());
        assert_eq!(*brought.borrow(), [("draft".to_string(), 5)]);
        let _ = std::fs::remove_dir_all(folder);
    }

    /// [SAFE-059] An edit whose mark could not be written came back once more after the next start. It is taken in
    /// once it can be marked, and a mark that failed after it is written with the next look.
    #[test]
    fn an_edit_that_cannot_be_marked_is_taken_in_once() {
        let folder = crate::tests::scratch("edits-unmarked");
        let edits = Edits::new(folder.clone());
        let grey = Pixels { width: 4, height: 4, channels: 3, data: vec![9; 48] };
        let path = edits.save(&grey, "origin", "origin", "one").unwrap();
        std::fs::write(&path, pictures::png(&Pixels { width: 4, height: 4, channels: 3, data: vec![99; 48] }, &[])).unwrap();
        let (later, brought) = (py::seconds_now() + 60.0, std::cell::RefCell::new(Vec::new()));
        let temp = folder.join("edits.json.tmp");
        let bring = |_: &str, from: &str, _: Opened| {
            brought.borrow_mut().push(from.to_string());
            Ok(Some(format!("made-{}", brought.borrow().len())))
        };
        std::fs::create_dir(&temp).unwrap();
        assert!(edits.look(later, &bring).is_empty(), "not to be marked: it waits");
        std::fs::remove_dir(&temp).unwrap();
        // The disk fills up while it is taken in.
        let breaking = |draft: &str, from: &str, opened: Opened| {
            std::fs::create_dir(&temp).unwrap();
            bring(draft, from, opened)
        };
        assert_eq!(edits.look(later, &breaking), ["made-1"]);
        assert!(edits.look(later, &bring).is_empty());
        std::fs::remove_dir(&temp).unwrap();
        assert!(edits.look(later, &bring).is_empty());
        assert!(Edits::new(folder.clone()).look(later, &bring).is_empty(), "nor after the next start");
        assert_eq!(*brought.borrow(), ["origin"]);
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn slugs_and_paths_as_python_makes_them() {
        assert_eq!(slug("seed-12"), "seed-12");
        assert_eq!(slug("  a  b.png "), "a-b-png");
        assert_eq!(slug("é…"), "picture");
        assert_eq!(slug(&"x".repeat(50)), "x".repeat(40));
        if cfg!(windows) {
            assert_eq!(normpath(r"C:/a\\b\.\c\..\d"), r"C:\a\b\d");
            assert_eq!(normpath(r"D:\Steam\"), r"D:\Steam");
            assert_eq!(normcase(r"C:/Program Files"), r"c:\program files");
        } else {
            // [LINUX-004] A path that goes up is told as where it really leads, or a file outside
            // the library passes for one inside it.
            assert_eq!(normpath("/home/a/images/../../b.png"), "/home/b.png");
            assert_eq!(normpath("/../a//./b/"), "/a/b");
            assert_eq!(normpath("../a/.."), "..");
            assert_eq!(normpath("a/.."), ".");
        }
    }
}
