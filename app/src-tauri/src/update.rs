//! The app updates itself (tauri-plugin-updater): a release's `latest.json` on GitHub names the
//! new version, its installer and the installer's signature, made with the updater key the author
//! keeps; the app takes only an installer signed by that key, of the version announced. Looked for
//! a little after the start (unless switched off in Settings) and when asked; installed only when
//! asked, from the page's Settings or the tray, after the same question as quitting when a job
//! runs or work is not kept. A new `python.lock` in the new version brings a new venv as before.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Where a release says what it is: the newest release's `latest.json` on GitHub.
pub const ENDPOINT: &str = "https://github.com/KazeKaze93/nyxdiffusion/releases/latest/download/latest.json";
/// Read in place of ENDPOINT, for trying an update from a server of one's own.
pub const ENDPOINT_VARIABLE: &str = "NYXD_UPDATE_URL";

/// A version found, as the page shows it.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Found {
    pub version: String,
    /// What the release says of itself, at most NOTES_LONGEST characters.
    pub notes: String,
    /// The day it was released (YYYY-MM-DD), when it says.
    pub date: String,
}

/// How long after the start the app looks for a new version.
pub const FIRST_LOOK: std::time::Duration = std::time::Duration::from_secs(20);

/// The longest release notes shown; the rest is on GitHub.
pub const NOTES_LONGEST: usize = 2000;

/// What the page and the tray are told.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct View {
    /// The version running.
    pub current: String,
    /// Whether this build can update itself: it carries the key to check a release by.
    pub can: bool,
    /// Whether it looks for a new version a little after the start.
    pub auto: bool,
    pub checking: bool,
    /// Whether it has looked at least once in this run.
    pub checked: bool,
    /// When a check last succeeded, in milliseconds since 1970; none until one has.
    pub checked_at: Option<u64>,
    pub found: Option<Found>,
    /// Why the last look or install failed, in the updater's words: shown only under Details.
    pub error: String,
    /// What kind of failure that was, for the page to say in plain words (`Trouble::code`);
    /// empty when nothing failed.
    pub trouble: String,
    /// Whether it was the install that failed, not a look: then trying again installs.
    pub install_failed: bool,
    pub installing: bool,
    /// Bytes of the installer downloaded, and of how many when the server says.
    pub done: u64,
    pub total: Option<u64>,
}

pub struct Updates {
    view: Mutex<View>,
    update: Mutex<Option<Update>>,
}

impl Updates {
    pub fn new(current: &str, can: bool, auto: bool) -> Self {
        Updates {
            view: Mutex::new(View {
                current: current.into(),
                can,
                auto,
                checking: false,
                checked: false,
                checked_at: None,
                found: None,
                error: String::new(),
                trouble: String::new(),
                install_failed: false,
                installing: false,
                done: 0,
                total: None,
            }),
            update: Mutex::new(None),
        }
    }

    pub fn view(&self) -> View {
        self.view.lock().unwrap().clone()
    }

    fn change(&self, how: impl FnOnce(&mut View)) -> View {
        let mut view = self.view.lock().unwrap();
        how(&mut view);
        view.clone()
    }

    pub fn set_auto(&self, auto: bool) -> View {
        self.change(|view| view.auto = auto)
    }
}

/// Why the updater failed, as the page says it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Trouble {
    /// GitHub could not be reached: no connection, a proxy, a time-out.
    Offline,
    /// The release answered but could not be read (a broken `latest.json`, no build for this system).
    Unreadable,
    /// The installer's signature is not the author's: nothing was installed.
    Signature,
    /// Anything else (disk, the installer itself).
    Other,
}

impl Trouble {
    pub fn code(self) -> &'static str {
        match self {
            Trouble::Offline => "offline",
            Trouble::Unreadable => "unreadable",
            Trouble::Signature => "signature",
            Trouble::Other => "other",
        }
    }
}

/// How a look for a new version ended, from the updater's answer: `Ok(None)` also when no release
/// is published yet (GitHub answers 404, the updater calls it ReleaseNotFound): that is not a
/// failure, there is simply nothing newer.
pub fn looked<T>(answer: Result<Option<T>, tauri_plugin_updater::Error>) -> Result<Option<T>, (Trouble, String)> {
    use tauri_plugin_updater::Error as E;
    match answer {
        Ok(found) => Ok(found),
        Err(E::ReleaseNotFound) => Ok(None),
        Err(error) => Err((trouble_of(&error), error.to_string())),
    }
}

/// The kind of an updater error.
pub fn trouble_of(error: &tauri_plugin_updater::Error) -> Trouble {
    use tauri_plugin_updater::Error as E;
    match error {
        E::Reqwest(_) | E::Network(_) => Trouble::Offline,
        E::Serialization(_) | E::Semver(_) | E::TargetNotFound(_) | E::TargetsNotFound(_) | E::UrlParse(_) => Trouble::Unreadable,
        E::Minisign(_) | E::Base64(_) | E::SignatureUtf8(_) => Trouble::Signature,
        _ => Trouble::Other,
    }
}

/// Whether a build can check a release: it has a public key.
pub fn can_update(pubkey: &str) -> bool {
    !pubkey.trim().is_empty()
}

/// The public key this build checks releases by: the updater's `pubkey` in tauri.conf.json.
pub fn pubkey_of(plugins: &serde_json::Value) -> String {
    plugins.get("updater").and_then(|one| one.get("pubkey")).and_then(|one| one.as_str()).unwrap_or("").to_string()
}

/// The address to ask: the variable's when set and a URL, else ENDPOINT.
pub fn endpoint(variable: Option<&str>) -> Url {
    variable
        .map(str::trim)
        .filter(|one| !one.is_empty())
        .and_then(|one| Url::parse(one).ok())
        .unwrap_or_else(|| Url::parse(ENDPOINT).expect("a fixed address"))
}

/// A release as the page shows it: its notes cut to NOTES_LONGEST characters (with "…"), its
/// date as a day.
pub fn found(version: &str, notes: Option<&str>, date: Option<String>) -> Found {
    let notes = notes.unwrap_or("").trim();
    let notes = if notes.chars().count() > NOTES_LONGEST {
        format!("{}…", notes.chars().take(NOTES_LONGEST).collect::<String>().trim_end())
    } else {
        notes.to_string()
    };
    let date = date.map(|one| one.chars().take(10).collect()).unwrap_or_default();
    Found { version: version.into(), notes, date }
}

/// Looks for a newer version; the view after it. A build that cannot update, or a look already
/// under way, changes nothing.
pub async fn check(app: &AppHandle) -> View {
    let updates = app.state::<Updates>();
    let start = updates.view();
    if !start.can || start.checking || start.installing {
        return start;
    }
    updates.change(|view| {
        view.checking = true;
        view.error.clear();
        view.trouble.clear();
        view.install_failed = false;
    });
    let address = endpoint(std::env::var(ENDPOINT_VARIABLE).ok().as_deref());
    let asked = match app.updater_builder().endpoints(vec![address]) {
        Ok(builder) => match builder.build() {
            Ok(updater) => looked(updater.check().await),
            Err(error) => Err((trouble_of(&error), error.to_string())),
        },
        Err(error) => Err((trouble_of(&error), error.to_string())),
    };
    let seen = asked.map(|update| {
        let shown = update.as_ref().map(|update| found(&update.version, update.body.as_deref(), update.date.map(|day| day.to_string())));
        (shown, update)
    });
    updates.change(|view| after_look(view, &mut updates.update.lock().unwrap(), seen))
}

/// What a look changes. One that failed leaves the version found before, on the page and to
/// install alike.
fn after_look<U>(view: &mut View, kept: &mut Option<U>, seen: Result<(Option<Found>, Option<U>), (Trouble, String)>) {
        view.checking = false;
        view.checked = true;
        match seen {
            Ok((found, update)) => {
                *kept = update;
                view.found = found;
                view.checked_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok().map(|age| age.as_millis() as u64);
            }
            Err((trouble, error)) => {
                view.trouble = trouble.code().into();
                view.error = error;
            }
        }
}

/// Downloads the version found and installs it; on Windows the installer ends the app, which is
/// then started again by it. `before` runs once the installer is downloaded and checked, right
/// before it starts (the engine is stopped there), `failed` when the installer then did not start
/// (the engine is needed again). An error is said in the view.
pub async fn install(app: &AppHandle, before: impl FnOnce() + Send, failed: impl FnOnce() + Send) -> View {
    let updates = app.state::<Updates>();
    let Some(update) = updates.update.lock().unwrap().clone() else {
        return updates.change(|view| {
            view.trouble = Trouble::Other.code().into();
            view.error = "There is no new version to install: check for updates first.".into();
        });
    };
    if updates.view().installing {
        return updates.view();
    }
    updates.change(|view| {
        view.installing = true;
        view.done = 0;
        view.total = None;
        view.error.clear();
        view.trouble.clear();
        view.install_failed = false;
    });
    let handle = app.clone();
    let mut done = 0u64;
    let downloaded = update
        .download(
            move |chunk, total| {
                done += chunk as u64;
                handle.state::<Updates>().change(|view| {
                    view.done = done;
                    view.total = total;
                });
            },
            || {},
        )
        .await;
    let result = match downloaded {
        Ok(bytes) => run_installer(before, || update.install(bytes), failed).map_err(|error| (trouble_of(&error), error.to_string())),
        Err(error) => Err((trouble_of(&error), error.to_string())),
    };
    match result {
        Ok(()) => {
            // Where the installer does not end the app itself, it starts again here.
            app.restart();
        }
        Err((trouble, error)) => updates.change(|view| {
            view.installing = false;
            view.install_failed = true;
            view.trouble = trouble.code().into();
            view.error = error;
        }),
    }
}

fn run_installer<E>(before: impl FnOnce(), install: impl FnOnce() -> Result<(), E>, failed: impl FnOnce()) -> Result<(), E> {
    before();
    install().inspect_err(|_| failed())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_007_a_look_that_failed_leaves_the_version_found_before() {
        let updates = Updates::new("0.1.0", true, true);
        let mut kept = None;
        updates.change(|view| after_look(view, &mut kept, Ok((Some(found("0.2.0", None, None)), Some(7)))));
        let view = updates.change(|view| after_look(view, &mut kept, Err((Trouble::Offline, "down".into()))));
        assert_eq!((view.found.unwrap().version.as_str(), kept, view.trouble.as_str()), ("0.2.0", Some(7), "offline"));
        let view = updates.change(|view| after_look(view, &mut kept, Ok((None, None))));
        assert_eq!((view.found, kept), (None, None));
    }

    #[test]
    fn shell_008_an_installer_that_did_not_start_brings_the_engine_back() {
        let said = std::cell::RefCell::new(Vec::new());
        let say = |word: &'static str| said.borrow_mut().push(word);
        assert_eq!(run_installer(|| say("stop"), || Err("no room"), || say("start")), Err("no room"));
        assert!(run_installer(|| say("stop"), || Ok::<(), ()>(()), || say("start")).is_ok());
        assert_eq!(*said.borrow(), ["stop", "start", "stop"]);
    }

    #[test]
    fn a_build_without_a_key_cannot_update() {
        assert!(!can_update(""));
        assert!(!can_update("  \n"));
        assert!(can_update("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk="));
        let plugins = serde_json::json!({"updater": {"pubkey": "KEY", "endpoints": []}});
        assert_eq!(pubkey_of(&plugins), "KEY");
        assert_eq!(pubkey_of(&serde_json::json!({})), "");
        assert_eq!(pubkey_of(&serde_json::json!({"updater": {"pubkey": 5}})), "");
        assert_eq!(pubkey_of(&serde_json::Value::Null), "");
    }

    #[test]
    fn the_address_asked() {
        assert_eq!(endpoint(None).as_str(), ENDPOINT);
        assert_eq!(endpoint(Some("")).as_str(), ENDPOINT);
        assert_eq!(endpoint(Some("not an address")).as_str(), ENDPOINT);
        assert_eq!(endpoint(Some(" http://127.0.0.1:8765/latest.json ")).as_str(), "http://127.0.0.1:8765/latest.json");
        assert!(ENDPOINT.starts_with("https://github.com/KazeKaze93/nyxdiffusion/releases/latest/download/"));
    }

    #[test]
    fn a_release_as_the_page_shows_it() {
        assert_eq!(found("0.2.0", Some("  Better pictures.\n"), Some("2026-12-20 10:00:00.0 +00:00:00".into())),
                   Found { version: "0.2.0".into(), notes: "Better pictures.".into(), date: "2026-12-20".into() });
        assert_eq!(found("0.2.0", None, None), Found { version: "0.2.0".into(), notes: String::new(), date: String::new() });
        let long = "ж".repeat(NOTES_LONGEST + 5);
        let cut = found("1", Some(&long), None).notes;
        assert_eq!(cut.chars().count(), NOTES_LONGEST + 1);
        assert!(cut.ends_with('…'));
        let exact = "a".repeat(NOTES_LONGEST);
        assert_eq!(found("1", Some(&exact), None).notes, exact);
    }

    #[test]
    fn no_release_yet_is_nothing_newer_not_a_failure() {
        use tauri_plugin_updater::Error as E;
        assert_eq!(looked::<u8>(Err(E::ReleaseNotFound)), Ok(None));
        assert_eq!(looked(Ok(Some(3u8))), Ok(Some(3)));
        assert_eq!(looked::<u8>(Ok(None)), Ok(None));
        let (trouble, said) = looked::<u8>(Err(E::Network("refused".into()))).unwrap_err();
        assert_eq!((trouble, said.as_str()), (Trouble::Offline, "`refused`"));
    }

    #[test]
    fn the_kinds_of_failure() {
        use tauri_plugin_updater::Error as E;
        let broken: serde_json::Error = serde_json::from_str::<u8>("x").unwrap_err();
        assert_eq!(trouble_of(&E::Serialization(broken)), Trouble::Unreadable);
        assert_eq!(trouble_of(&E::TargetNotFound("windows-x86_64".into())), Trouble::Unreadable);
        assert_eq!(trouble_of(&E::SignatureUtf8("sig".into())), Trouble::Signature);
        assert_eq!(trouble_of(&E::EmptyEndpoints), Trouble::Other);
        assert_eq!(trouble_of(&E::Network("down".into())), Trouble::Offline);
        let codes = [Trouble::Offline, Trouble::Unreadable, Trouble::Signature, Trouble::Other].map(Trouble::code);
        assert_eq!(codes, ["offline", "unreadable", "signature", "other"]);
    }

    #[test]
    fn the_view_changes() {
        let updates = Updates::new("0.1.0", true, true);
        let view = updates.view();
        assert_eq!((view.current.as_str(), view.can, view.auto, view.checked, view.found.is_none()), ("0.1.0", true, true, false, true));
        assert!(!updates.set_auto(false).auto);
        assert!(!updates.view().auto);
        let json = serde_json::to_value(updates.view()).unwrap();
        for key in ["current", "can", "auto", "checking", "checked", "found", "error", "installing", "done", "total"] {
            assert!(json.get(key).is_some(), "{key}");
        }
    }
}
