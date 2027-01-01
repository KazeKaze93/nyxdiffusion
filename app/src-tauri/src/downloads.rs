//! What the page saves (a picture, a video, subtitles, a recipe): where it went is told to the
//! page, with the file's own place in the file manager one press away. The page never names a
//! path here: it shows a file by the number it was told.
//!
//! Where each kind of file goes is chosen in Settings, Storage, and kept in `save-folders.json`
//! of the library: {kind: folder}. A kind without one goes to the system's own folder of
//! downloads, and so does a file whose folder is gone or cannot be written: it is never lost.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::json;
use tauri::webview::DownloadEvent;
use tauri::{AppHandle, Manager, Webview};

const FILE: &str = "save-folders.json";
/// The kinds of files a folder is chosen for.
pub const KINDS: [&str; 7] = ["pictures", "films", "sounds", "meshes", "recipes", "exports", "other"];

/// What kind a file is: by where it comes from, else by its ending.
fn kind_of(url: &str, name: &Path) -> &'static str {
    let path = url.split(['?', '#']).next().unwrap_or_default();
    if path.contains("/nyxdiffusion/export/run/") {
        return "exports";
    }
    if path.contains("/nyxdiffusion/recipes/") {
        return "recipes";
    }
    match name.extension().map(|ending| ending.to_string_lossy().to_lowercase()).unwrap_or_default().as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "avif" => "pictures",
        "mp4" | "webm" | "gif" | "srt" => "films",
        "flac" | "wav" | "mp3" | "ogg" => "sounds",
        "glb" | "gltf" | "obj" => "meshes",
        _ => "other",
    }
}

/// The folders chosen; a file that cannot be read has none.
pub fn chosen(library: &Path) -> BTreeMap<String, String> {
    to_change(library).unwrap_or_default()
}

/// The same for who writes them again: an error while another program holds the file.
fn to_change(library: &Path) -> std::io::Result<BTreeMap<String, String>> {
    let kept = nyxd_server::py::read_kept(&library.join(FILE))?;
    let kept: BTreeMap<String, String> = kept.and_then(|kept| serde_json::from_value(kept).ok()).unwrap_or_default();
    Ok(kept.into_iter().filter(|(kind, folder)| KINDS.contains(&kind.as_str()) && Path::new(folder).is_absolute()).collect())
}

/// Keep the folder of some kinds; an empty one goes back to the usual folder.
pub fn choose(library: &Path, folders: BTreeMap<String, String>) -> Result<BTreeMap<String, String>, String> {
    let mut kept = to_change(library).map_err(|error| error.to_string())?;
    for (kind, folder) in folders {
        if !KINDS.contains(&kind.as_str()) || !(folder.is_empty() || Path::new(&folder).is_absolute()) {
            return Err("no such kind or folder".into());
        }
        if folder.is_empty() {
            kept.remove(&kind);
        } else {
            kept.insert(kind, folder);
        }
    }
    let text = serde_json::to_vec_pretty(&kept).map_err(|error| error.to_string())?;
    // Whole or not at all: a file half written would send everything to the downloads.
    let part = library.join(format!("{FILE}.part"));
    std::fs::create_dir_all(library).and_then(|()| std::fs::write(&part, text)).and_then(|()| std::fs::rename(&part, library.join(FILE))).map_err(|error| error.to_string())?;
    Ok(kept)
}

/// Whether a file can be written into a folder; it is made when it is only missing.
fn takes_files(folder: &Path) -> bool {
    if std::fs::create_dir_all(folder).is_err() {
        return false;
    }
    let probe = folder.join(format!(".nyx-{}.tmp", std::process::id()));
    let good = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(probe);
    good
}

/// Where a kind goes now, and the folder chosen for it when that one cannot be used.
pub fn place(library: &Path, kind: &str, usual: &Path) -> (PathBuf, Option<String>) {
    match chosen(library).remove(kind) {
        Some(folder) if takes_files(Path::new(&folder)) => (PathBuf::from(folder), None),
        lost => (usual.to_path_buf(), lost),
    }
}

#[derive(Default)]
pub struct Downloads {
    /// Those written, by their number.
    written: Mutex<Vec<PathBuf>>,
    /// Those on their way, by the address they come from.
    going: Mutex<HashMap<String, Vec<PathBuf>>>,
    /// The folders that could not be used, by the file that went to the usual one instead.
    lost: Mutex<HashMap<PathBuf, String>>,
}

impl Downloads {
    pub fn path(&self, number: usize) -> Option<PathBuf> {
        self.written.lock().unwrap().get(number).cloned()
    }

    /// A file asked for: where it goes, clear of every file there and of the others on their way.
    fn begin(&self, url: &str, wanted: &Path) -> PathBuf {
        let mut going = self.going.lock().unwrap();
        let taken: Vec<PathBuf> = going.values().flatten().cloned().collect();
        let path = free(wanted, |path| path.exists() || taken.iter().any(|other| other == path));
        going.entry(url.to_string()).or_default().push(path.clone());
        path
    }

    /// One that ended: its number and its path when it was written. A path is not always told
    /// (macOS); it is then the one it was sent to.
    fn end(&self, url: &str, told: Option<PathBuf>, good: bool) -> Option<(usize, PathBuf)> {
        let mut going = self.going.lock().unwrap();
        let mut sent = None;
        if let Some(paths) = going.get_mut(url) {
            let at = told.as_ref().and_then(|told| paths.iter().position(|path| path == told)).unwrap_or(0);
            sent = (at < paths.len()).then(|| paths.remove(at));
            if paths.is_empty() {
                going.remove(url);
            }
        }
        let path = told.filter(|path| !path.as_os_str().is_empty()).or(sent).filter(|_| good)?;
        let mut written = self.written.lock().unwrap();
        written.push(path.clone());
        Some((written.len() - 1, path))
    }
}

/// `wanted`, or with ` (2)`, ` (3)`… before its ending while such a file is there already.
fn free(wanted: &Path, taken: impl Fn(&Path) -> bool) -> PathBuf {
    if !taken(wanted) {
        return wanted.to_path_buf();
    }
    let stem = wanted.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
    let ending = wanted.extension().map(|ending| format!(".{}", ending.to_string_lossy())).unwrap_or_default();
    (2..).map(|n| wanted.with_file_name(format!("{stem} ({n}){ending}"))).find(|path| !taken(path)).expect("some number is free")
}

/// The folder files go to when none is chosen: the system's, or Downloads of the home folder where
/// the system names none (a Linux without xdg-user-dirs). There the web view would write into the
/// folder the program happens to be started from.
pub fn usual(app: &AppHandle) -> Option<PathBuf> {
    let paths = app.path();
    usual_of(paths.download_dir().ok(), paths.home_dir().ok())
}

fn usual_of(named: Option<PathBuf>, home: Option<PathBuf>) -> Option<PathBuf> {
    named.or_else(|| Some(home?.join("Downloads")))
}

/// The window's download hook: always lets it go on.
pub fn hook(webview: Webview, event: DownloadEvent<'_>) -> bool {
    let downloads = webview.state::<Downloads>();
    match event {
        DownloadEvent::Requested { url, destination } => {
            let kind = kind_of(url.as_str(), destination);
            let mut usual = destination.parent().map(Path::to_path_buf).unwrap_or_default();
            if webview.path().download_dir().is_err() {
                usual = self::usual(webview.app_handle()).filter(|folder| takes_files(folder)).unwrap_or(usual);
            }
            let (folder, lost) = place(&webview.state::<crate::AppState>().places.library, kind, &usual);
            let wanted = folder.join(destination.file_name().unwrap_or_default());
            *destination = downloads.begin(url.as_str(), &wanted);
            if let Some(lost) = lost {
                downloads.lost.lock().unwrap().insert(destination.clone(), lost);
            }
        }
        DownloadEvent::Finished { url, path, success } => {
            let detail = match downloads.end(url.as_str(), path, success) {
                Some((number, path)) => json!({
                    "number": number,
                    "name": path.file_name().map(|name| name.to_string_lossy()),
                    "folder": path.parent().map(|folder| folder.to_string_lossy()),
                    // The usual folder: the page calls it as the user's system does.
                    // The folder chosen for it, when that one could not be used.
                    "lost": downloads.lost.lock().unwrap().remove(&path),
                    "usual": path.parent().map(Path::to_path_buf) == usual(webview.app_handle()),
                }),
                None => json!({ "failed": true }),
            };
            let _ = webview.eval(format!("window.dispatchEvent(new CustomEvent('nyx-saved',{{detail:{detail}}}))"));
        }
        _ => {}
    }
    true
}

/// The window's own folder dialog, opened at `start` when that is a folder. None: closed.
pub fn ask_folder(app: &AppHandle, start: Option<String>) -> Option<String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri_plugin_dialog::DialogExt;
    // One at a time: on Linux the dialog does not hold the window behind it.
    static ASKING: AtomicBool = AtomicBool::new(false);
    if ASKING.swap(true, Ordering::SeqCst) {
        return None;
    }
    let mut ask = app.dialog().file();
    if let Some(window) = app.get_webview_window("main") {
        ask = ask.set_parent(&window);
    }
    if let Some(start) = start.map(PathBuf::from).filter(|start| start.is_dir()) {
        ask = ask.set_directory(start);
    }
    let folder = ask.blocking_pick_folder();
    ASKING.store(false, Ordering::SeqCst);
    let folder = folder?.into_path().ok()?;
    Some(folder.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(windows)]
    fn folders_chosen_stay_while_another_program_holds_their_file() {
        // [SAFE-050], of the shell: the folders file and settings.toml.
        use std::os::windows::fs::OpenOptionsExt;
        let library = std::env::temp_dir().join(format!("nyxd-shell-held-{}", std::process::id()));
        std::fs::create_dir_all(&library).unwrap();
        let (file, toml) = (library.join(FILE), library.join("settings.toml"));
        choose(&library, [("films".to_string(), "C:/films".to_string())].into()).unwrap();
        std::fs::write(&toml, "[engine]\nport = 8191\n").unwrap();
        let held = [&file, &toml].map(|path| std::fs::OpenOptions::new().read(true).share_mode(0).open(path).unwrap());
        assert!(crate::settings::is_held(&toml));
        let free = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1000));
            drop(held);
        });
        let kept = choose(&library, [("sounds".to_string(), "C:/sounds".to_string())].into()).unwrap();
        free.join().unwrap();
        assert_eq!(kept.len(), 2, "{kept:?}");
        assert_eq!(chosen(&library), kept);
        assert!(!crate::settings::is_held(&toml) && !crate::settings::is_held(&library.join("none.toml")));
        let _ = std::fs::remove_dir_all(library);
    }

    #[test]
    fn files_go_home_where_the_system_names_no_folder_for_them() {
        // [LINUX-005]
        let (named, home) = (PathBuf::from("/home/a/Load"), PathBuf::from("/home/a"));
        assert_eq!(usual_of(Some(named.clone()), Some(home.clone())), Some(named));
        assert_eq!(usual_of(None, Some(home.clone())), Some(home.join("Downloads")));
        assert_eq!(usual_of(None, None), None);
    }

    #[test]
    fn each_kind_of_file_is_told() {
        for (url, name, kind) in [
            ("http://127.0.0.1:1/nyxdiffusion/image/a/full", "1.png", "pictures"), ("blob:http://127.0.0.1:1/x", "xyz.PNG", "pictures"),
            ("http://127.0.0.1:1/nyxdiffusion/export/run/a/file", "1.png", "exports"), ("http://127.0.0.1:1/nyxdiffusion/export/run/a/file", "all.zip", "exports"),
            ("http://127.0.0.1:1/nyxdiffusion/recipes/a/file?x=1", "a.json", "recipes"), ("http://127.0.0.1:1/nyxdiffusion/setups/a/file", "a.json", "other"),
            ("http://127.0.0.1:1/f", "film.webm", "films"), ("blob:x", "subtitles.srt", "films"), ("http://a", "s.flac", "sounds"), ("http://a", "m.glb", "meshes"),
            ("blob:x", "comic.pdf", "other"), ("http://a", "none", "other"),
        ] {
            assert_eq!(kind_of(url, Path::new(name)), kind, "{url} {name}");
        }
    }

    #[test]
    fn a_folder_is_kept_for_its_kind_and_one_that_is_gone_gives_way_to_the_usual() {
        let library = std::env::temp_dir().join(format!("nyx-save-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&library);
        let (mine, usual) = (library.join("мои картинки"), library.join("usual"));
        let of = |kind: &str, folder: &Path| BTreeMap::from([(kind.to_string(), folder.to_string_lossy().into_owned())]);
        assert_eq!(place(&library, "pictures", &usual), (usual.clone(), None), "none chosen");
        choose(&library, of("pictures", &mine)).unwrap();
        assert_eq!(place(&library, "pictures", &usual), (mine.clone(), None), "made when missing");
        assert!(mine.is_dir() && std::fs::read_dir(&mine).unwrap().next().is_none(), "nothing left of the trial");
        assert_eq!(place(&library, "films", &usual), (usual.clone(), None));
        // Where a folder should be stands a file: it cannot be used.
        let file = library.join("file");
        std::fs::write(&file, b"x").unwrap();
        choose(&library, of("films", &file)).unwrap();
        assert_eq!(place(&library, "films", &usual), (usual.clone(), Some(file.to_string_lossy().into_owned())));
        assert!(choose(&library, of("secrets", &mine)).is_err());
        assert!(choose(&library, of("films", Path::new("relative"))).is_err());
        choose(&library, of("films", Path::new(""))).unwrap();
        assert_eq!(chosen(&library).keys().collect::<Vec<_>>(), ["pictures"]);
        std::fs::write(library.join(FILE), b"{broken").unwrap();
        assert!(chosen(&library).is_empty());
        std::fs::remove_dir_all(library).unwrap();
    }

    #[test]
    fn a_file_never_goes_over_another() {
        let there = ["a.png", "a (2).png", "plain"];
        let free = |name: &str| free(Path::new(name), |path| there.contains(&path.to_str().unwrap())).to_string_lossy().into_owned();
        assert_eq!(free("b.png"), "b.png");
        assert_eq!(free("a.png"), "a (3).png");
        assert_eq!(free("plain"), "plain (2)");
    }

    #[test]
    fn several_of_one_name_on_their_way_each_get_a_place() {
        let downloads = Downloads::default();
        let wanted = std::env::temp_dir().join("nyx-no-such-file.png");
        let first = downloads.begin("http://a/1", &wanted);
        let second = downloads.begin("http://a/2", &wanted);
        let third = downloads.begin("http://a/2", &wanted);
        assert_eq!(first, wanted);
        assert!(second != first && third != second && third != first);
        // Told where it is, or not told: the one it was sent to.
        assert_eq!(downloads.end("http://a/2", Some(third.clone()), true), Some((0, third.clone())));
        assert_eq!(downloads.end("http://a/2", None, true), Some((1, second.clone())));
        // One that failed has no number, and its name is free again.
        assert_eq!(downloads.end("http://a/1", None, false), None);
        assert_eq!(downloads.begin("http://a/3", &wanted), wanted);
        assert_eq!(downloads.path(1), Some(second));
        assert_eq!(downloads.path(2), None);
    }
}
