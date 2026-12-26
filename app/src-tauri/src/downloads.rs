//! What the page saves (a picture, a video, subtitles, a recipe): where it went is told to the
//! page, with the file's own place in the file manager one press away. The page never names a
//! path here: it shows a file by the number it was told.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::json;
use tauri::webview::DownloadEvent;
use tauri::{AppHandle, Manager, Webview};

#[derive(Default)]
pub struct Downloads {
    /// Those written, by their number.
    written: Mutex<Vec<PathBuf>>,
    /// Those on their way, by the address they come from.
    going: Mutex<HashMap<String, Vec<PathBuf>>>,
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

/// The window's download hook: always lets it go on.
pub fn hook(webview: Webview, event: DownloadEvent<'_>) -> bool {
    let downloads = webview.state::<Downloads>();
    match event {
        DownloadEvent::Requested { url, destination } => {
            *destination = downloads.begin(url.as_str(), destination);
        }
        DownloadEvent::Finished { url, path, success } => {
            let detail = match downloads.end(url.as_str(), path, success) {
                Some((number, path)) => json!({
                    "number": number,
                    "name": path.file_name().map(|name| name.to_string_lossy()),
                    "folder": path.parent().map(|folder| folder.to_string_lossy()),
                    // The usual folder: the page calls it as the user's system does.
                    "usual": path.parent().map(Path::to_path_buf) == webview.path().download_dir().ok(),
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
    use tauri_plugin_dialog::DialogExt;
    let mut ask = app.dialog().file();
    if let Some(window) = app.get_webview_window("main") {
        ask = ask.set_parent(&window);
    }
    if let Some(start) = start.map(PathBuf::from).filter(|start| start.is_dir()) {
        ask = ask.set_directory(start);
    }
    let folder = ask.blocking_pick_folder()?.into_path().ok()?;
    Some(folder.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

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
