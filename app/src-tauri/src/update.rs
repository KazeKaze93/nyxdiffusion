//! The app updates itself (tauri-plugin-updater): a release's `latest.json` on GitHub names the
//! new version, its installer and the installer's signature, made with the updater key the author
//! keeps; the app takes only an installer signed by that key, of the version announced. Looked for
//! a little after the start (unless switched off in Settings) and when asked; installed only when
//! asked, from the page's Settings or the tray, after the same question as quitting when a job
//! runs or work is not kept, and once more when the installer is here if such work was begun
//! meanwhile. The installer is told the folder the app runs from. A new `python.lock` in the new
//! version brings a new venv at its first start (python.rs); `latest.json` says so beforehand
//! (`python`, the sha256 of each lock: scripts/latest.mjs). An app installed from a `.deb` is offered
//! the release's `.deb` and nothing else (`own_package`): the system's package manager installs it,
//! after the administrator's password. A release without a package for this install is refused when
//! it is looked for, before a download and with the engine running.

use std::ffi::OsString;
use std::future::Future;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Manager, Url};
use semver::Version;
use nyxd_server::proxy::{without_password, Way};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Where a release says what it is: the newest release's `latest.json` on GitHub.
pub const ENDPOINT: &str = "https://github.com/KazeKaze93/nyxdiffusion/releases/latest/download/latest.json";
/// Read in place of ENDPOINT, for trying an update from a server of one's own.
pub const ENDPOINT_VARIABLE: &str = "NYXD_UPDATE_URL";

/// A version found, as the page shows it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub version: String,
    /// What the release says of itself, in English, at most NOTES_LONGEST characters.
    pub notes: String,
    /// The same in other languages, by their codes, where the release has them.
    pub notes_in: Notes,
    /// The day it was released (YYYY-MM-DD), when it says.
    pub date: String,
    /// Whether it comes with other Python packages than this version has, or does not say.
    pub packages: bool,
}

/// What the installer leaves beside the program until its last file is there (nsis/hooks.nsh,
/// UNFINISHED), with the version it was installing in it.
const UNFINISHED: &str = "install-unfinished";

/// The version whose install in this folder did not get to its end: the files are then of two
/// versions. None when there is nothing of the kind.
pub fn unfinished(folder: &Path) -> Option<String> {
    let said = std::fs::read(folder.join(UNFINISHED)).ok()?;
    Some(String::from_utf8_lossy(&said).trim().to_string())
}

/// Whether a release is offered: a newer one, and after an unfinished install the same one too,
/// since the program may be new already while the files around it are not.
fn is_offered(current: &Version, release: &Version, unfinished: bool) -> bool {
    release > current || (unfinished && release == current)
}

/// The entry of `latest.json` this install takes its new version from, when only that one will do;
/// None leaves it to the updater (Windows, an AppImage). The updater by itself falls back to the
/// AppImage, which a `.deb`'s install then refuses with the engine stopped already; a program that
/// is no package at all would have its file replaced by it.
fn own_package(linux: bool, arch: &str, kind: Option<BundleType>) -> Option<String> {
    let name = match kind {
        _ if !linux => return None,
        Some(BundleType::AppImage) => return None,
        Some(BundleType::Deb) => "deb",
        Some(BundleType::Rpm) => "rpm",
        _ => "unpacked",
    };
    Some(format!("linux-{arch}-{name}"))
}

/// Whether installing asks for the administrator's password: the system's package manager does it.
pub fn asks_password() -> bool {
    cfg!(target_os = "linux") && matches!(tauri::utils::platform::bundle_type(), Some(BundleType::Deb))
}

/// Whether what came is a package this install can take: a `.deb` is an `ar` archive that opens
/// with its `debian-binary`. Asked before the engine is stopped.
fn is_own_kind(deb: bool, bytes: &[u8]) -> bool {
    !deb || bytes.starts_with(b"!<arch>\ndebian-binary")
}

/// How long after the start the app looks for a new version.
pub const FIRST_LOOK: Duration = Duration::from_secs(20);

/// How often it is asked whether another look is due.
pub const STEP: Duration = Duration::from_secs(10 * 60);
/// A window may stay open for days: a look a day, and one that failed is made again sooner.
const AGAIN: Duration = Duration::from_secs(24 * 60 * 60);
const AGAIN_FAILED: Duration = Duration::from_secs(60 * 60);

/// Whether the app looks by itself now: the option is on, and `last`, how long ago it looked and
/// whether it got an answer, lies far enough back.
pub fn is_due(auto: bool, last: Option<(Duration, bool)>) -> bool {
    auto && last.is_none_or(|(ago, answered)| ago >= if answered { AGAIN } else { AGAIN_FAILED })
}

/// The longest a look may take, and how long a server may be silent while the installer comes:
/// without them one that never answers holds the update for good.
const LOOK_LIMIT: Duration = Duration::from_secs(30);
const SILENCE: Duration = Duration::from_secs(60);

/// The notes in the languages other than English, by the code of each.
pub type Notes = std::collections::BTreeMap<String, String>;

/// The longest release notes taken, each language by itself; the rest is on GitHub.
pub const NOTES_LONGEST: usize = 20_000;

/// The notes of this version, built into the program so that they are read without a net: the
/// message of the release's tag, given to the build in NYXD_RELEASE_NOTES.
fn own_notes(built_in: Option<&str>) -> (String, Notes) {
    by_language(built_in.unwrap_or_default())
}

/// The notes as a tag holds them: English first, each other language after a line of its own,
/// `<!-- ru -->` (app/scripts/notes.mjs reads the same for the release).
fn by_language(text: &str) -> (String, Notes) {
    let language = |line: &str| {
        let code = line.trim_end().strip_prefix("<!-- ")?.strip_suffix(" -->")?;
        let (language, land) = code.split_once('-').unwrap_or((code, "XX"));
        let fits = |part: &str, kind: fn(&u8) -> bool| part.len() == 2 && part.as_bytes().iter().all(kind);
        (fits(language, u8::is_ascii_lowercase) && fits(land, u8::is_ascii_uppercase)).then(|| code.to_string())
    };
    let mut parts = vec![(String::new(), String::new())];
    for line in text.lines() {
        match language(line) {
            Some(code) => parts.push((code, String::new())),
            None => {
                let (_, part) = parts.last_mut().expect("English is there from the start");
                part.push_str(line);
                part.push('\n');
            }
        }
    }
    let english = parts.remove(0).1.trim().to_string();
    (english, parts.into_iter().map(|(code, part)| (code, part.trim().to_string())).filter(|(_, part)| !part.is_empty()).collect())
}

/// The notes in other languages that a release brings beside its English ones: `notes_in` of its
/// latest.json. Releases before 0.2.1 have none, and anything else there is passed over.
fn notes_in(release: &serde_json::Value) -> Notes {
    let given = release["notes_in"].as_object();
    given.into_iter().flatten().filter_map(|(code, text)| Some((code.clone(), cut(text.as_str()?)))).filter(|(_, text)| !text.is_empty()).collect()
}

fn cut(notes: &str) -> String {
    let notes = notes.trim();
    if notes.chars().count() > NOTES_LONGEST {
        format!("{}…", notes.chars().take(NOTES_LONGEST).collect::<String>().trim_end())
    } else {
        notes.to_string()
    }
}

/// What the page and the tray are told.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct View {
    /// The version running.
    pub current: String,
    /// What is new in it, as its release says, in English; empty in a build made without it (`own_notes`).
    pub notes: String,
    /// The same in other languages, by their codes.
    pub notes_in: Notes,
    /// Whether this build can update itself: it carries the key to check a release by.
    pub can: bool,
    /// Whether it looks for a new version a little after the start, and once a day after that.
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
    /// Whether the last install did not get to its end (`unfinished`).
    pub unfinished: bool,
    /// Whether installing asks for the administrator's password (`asks_password`).
    pub password: bool,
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
    pub fn new(current: &str, can: bool, auto: bool, unfinished: bool) -> Self {
        let (notes, notes_in) = own_notes(option_env!("NYXD_RELEASE_NOTES"));
        Updates {
            view: Mutex::new(View {
                current: current.into(),
                notes,
                notes_in,
                can,
                auto,
                checking: false,
                checked: false,
                checked_at: None,
                found: None,
                error: String::new(),
                trouble: String::new(),
                install_failed: false,
                unfinished,
                password: asks_password(),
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
    /// GitHub answered, but with a refusal or an error of its own (403, 429, 5xx).
    Refused,
    /// The release answered but could not be read (a broken `latest.json`).
    Unreadable,
    /// The release has no package for this kind of install, or it is not one.
    Package,
    /// The administrator's password was not given, or the package manager refused the package.
    Denied,
    /// The installer's signature is not the author's: nothing was installed.
    Signature,
    /// Anything else (disk, the installer itself).
    Other,
}

impl Trouble {
    pub fn code(self) -> &'static str {
        match self {
            Trouble::Offline => "offline",
            Trouble::Refused => "refused",
            Trouble::Unreadable => "unreadable",
            Trouble::Package => "package",
            Trouble::Denied => "denied",
            Trouble::Signature => "signature",
            Trouble::Other => "other",
        }
    }
}

/// How a look for a new version ended, from the updater's answer. It says ReleaseNotFound for
/// every answer that is not a success, so then `status` is what the address answers when asked
/// again: 404 is no release published yet, which is no failure, unless one was found before
/// (`known`); anything else is a failure of GitHub's, never "nothing newer".
pub fn looked<T>(answer: Result<Option<T>, tauri_plugin_updater::Error>, status: Option<u16>, known: bool) -> Result<Option<T>, (Trouble, String)> {
    use tauri_plugin_updater::Error as E;
    match (answer, status) {
        (Ok(found), _) => Ok(found),
        (Err(E::ReleaseNotFound), Some(404)) if !known => Ok(None),
        (Err(E::ReleaseNotFound), Some(status)) => Err((Trouble::Refused, format!("latest.json: HTTP {status}"))),
        (Err(E::ReleaseNotFound), None) => Err((Trouble::Offline, "latest.json: no answer".into())),
        (Err(error), _) => Err((trouble_of(&error), without_password(&error.to_string()))),
    }
}

/// The status an address answers with; None when it does not.
async fn status_of(address: Url) -> Option<u16> {
    let client = reqwest::Client::builder().user_agent("NyxDiffusion").timeout(LOOK_LIMIT);
    let client = on_its_way(client, way().await).build().ok()?;
    client.get(address).send().await.ok().map(|answer| answer.status().as_u16())
}

/// The way of the whole program; the system's store may be waited for.
async fn way() -> Way {
    tauri::async_runtime::spawn_blocking(nyxd_server::proxy::way).await.unwrap_or(Way::AsItIs)
}

/// The way to the web of the whole program, for a client of the updater's.
fn on_its_way(client: reqwest::ClientBuilder, way: Way) -> reqwest::ClientBuilder {
    match way {
        Way::AsItIs => client,
        Way::Straight => client.no_proxy(),
        Way::Through(proxy, no) => match reqwest::Proxy::all(proxy) {
            Ok(proxy) => client.proxy(proxy.no_proxy(reqwest::NoProxy::from_string(&no))),
            Err(_) => client,
        },
    }
}

/// What the installer is told besides the plugin's own arguments: the folder the app runs from.
/// Without it NSIS takes the folder in the registry, which is another one after the app's folder
/// was moved or with a second copy. NSIS reads `/D=` to the end of the line: it stays the last
/// argument and is never put in quotes, whatever is in the path.
pub fn into_folder(program: &Path) -> Option<OsString> {
    let mut said = OsString::from("/D=");
    said.push(program.parent().filter(|folder| folder.is_absolute())?);
    Some(said)
}

/// Whether a release comes with another list of Python packages than the one this version has:
/// `python` of its latest.json, the sha256 of each lock by its name. One that does not say may.
pub fn other_packages(release: &serde_json::Value, lock: Option<&Path>) -> bool {
    use sha2::{Digest, Sha256};
    let own = lock.and_then(|lock| Some((lock.file_name()?.to_str()?, format!("{:x}", Sha256::digest(std::fs::read(lock).ok()?)))));
    own.is_none_or(|(name, sha)| release["python"][name].as_str() != Some(sha.as_str()))
}

/// The kind of an updater error.
pub fn trouble_of(error: &tauri_plugin_updater::Error) -> Trouble {
    use tauri_plugin_updater::Error as E;
    match error {
        E::Reqwest(_) => Trouble::Offline,
        // The installer's address answered, with an error.
        E::Network(_) => Trouble::Refused,
        E::Serialization(_) | E::Semver(_) | E::UrlParse(_) => Trouble::Unreadable,
        E::TargetNotFound(_) | E::TargetsNotFound(_) => Trouble::Package,
        E::AuthenticationFailed | E::PackageInstallFailed => Trouble::Denied,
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
pub fn found(version: &str, notes: Option<&str>, date: Option<String>, packages: bool) -> Found {
    let notes = cut(notes.unwrap_or(""));
    let date = date.map(|one| one.chars().take(10).collect()).unwrap_or_default();
    Found { version: version.into(), notes, notes_in: Notes::new(), date, packages }
}

/// Tells the page that a look or an install has begun, whoever asked for it: it then asks how it goes
/// (lib/update.ts). A page loaded later asks by itself.
fn tell_page(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval("window.dispatchEvent(new Event('nyx-update'))");
    }
}

/// Looks for a newer version; the view after it. A build that cannot update, or a look already
/// under way, changes nothing. `lock`: the list of Python packages this app runs on.
pub async fn check(app: &AppHandle, lock: Option<&Path>) -> View {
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
    tell_page(app);
    let address = endpoint(std::env::var(ENDPOINT_VARIABLE).ok().as_deref());
    // Not in a build of the repository: its folder is no install.
    let folder = std::env::current_exe().ok().filter(|_| !cfg!(debug_assertions)).and_then(|program| into_folder(&program));
    let mut builder = app.updater_builder();
    let way = way().await;
    if let Some(entry) = own_package(cfg!(target_os = "linux"), std::env::consts::ARCH, tauri::utils::platform::bundle_type()) {
        builder = builder.target(entry);
    }
    let builder = builder
        .timeout(LOOK_LIMIT)
        .version_comparator(move |current, release| is_offered(&current, &release.version, start.unfinished))
        .configure_client(move |client| on_its_way(client.connect_timeout(LOOK_LIMIT).read_timeout(SILENCE), way.clone()))
        .installer_args(folder);
    let asked = match builder.endpoints(vec![address.clone()]) {
        Ok(builder) => match builder.build() {
            Ok(updater) => {
                let answer = updater.check().await;
                let status = match &answer {
                    Err(tauri_plugin_updater::Error::ReleaseNotFound) => status_of(address).await,
                    _ => None,
                };
                looked(answer, status, start.found.is_some())
            }
            Err(error) => Err((trouble_of(&error), without_password(&error.to_string()))),
        },
        Err(error) => Err((trouble_of(&error), without_password(&error.to_string()))),
    };
    let seen = asked.map(|update| {
        let shown = update.as_ref().map(|update| Found {
            notes_in: notes_in(&update.raw_json),
            ..found(&update.version, update.body.as_deref(), update.date.map(|day| day.to_string()), other_packages(&update.raw_json, lock))
        });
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
/// then started again by it. `still` is asked once the installer is downloaded and checked: no
/// leaves everything as it is. `before` runs right before the installer starts (the engine is
/// stopped there), `failed` when it then did not start (the engine is needed again). An error is
/// said in the view.
pub async fn install(app: &AppHandle, still: impl Future<Output = bool> + Send, before: impl FnOnce() + Send, failed: impl FnOnce() + Send) -> View {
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
    tell_page(app);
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
        Ok(bytes) if !is_own_kind(asks_password(), &bytes) => Err((Trouble::Package, "The file that came is not a .deb package.".into())),
        Ok(_) if !still.await => return updates.change(|view| view.installing = false),
        Ok(bytes) => run_installer(before, || update.install(bytes), failed).map_err(|error| (trouble_of(&error), without_password(&error.to_string()))),
        Err(error) => Err((trouble_of(&error), without_password(&error.to_string()))),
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

    /// [SHELL-037] The app may stay open for days: a look a day while the option is on, sooner after one
    /// that failed, none with it off.
    #[test]
    fn shell_037_a_look_is_due_once_a_day_and_only_with_the_option_on() {
        let hours = |count: u64| Duration::from_secs(count * 60 * 60);
        assert!(is_due(true, None));
        assert!(!is_due(false, None));
        assert!(!is_due(true, Some((hours(23), true))));
        assert!(is_due(true, Some((hours(24), true))));
        assert!(!is_due(false, Some((hours(240), true))));
        assert!(!is_due(true, Some((STEP, false))));
        assert!(is_due(true, Some((hours(1), false))));
    }

    #[test]
    fn shell_007_a_look_that_failed_leaves_the_version_found_before() {
        let updates = Updates::new("0.1.0", true, true, false);
        let mut kept = None;
        updates.change(|view| after_look(view, &mut kept, Ok((Some(found("0.2.0", None, None, false)), Some(7)))));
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

    /// The updater asked this computer for the address of the site, which only the proxy may know.
    #[test]
    #[allow(deprecated)] // As the server does (civitai.rs).
    fn net_010_behind_socks_the_proxy_is_told_the_name_of_the_site() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let place = listener.local_addr().unwrap();
        let serving = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut greeting = [0u8; 2];
            stream.read_exact(&mut greeting).unwrap();
            stream.read_exact(&mut vec![0u8; greeting[1] as usize]).unwrap();
            stream.write_all(&[5, 0]).unwrap();
            let mut asked = [0u8; 5];
            stream.read_exact(&mut asked).unwrap();
            assert_eq!(asked[3], 3, "a name, not an address looked up here");
            let mut host = vec![0u8; asked[4] as usize + 2];
            stream.read_exact(&mut host).unwrap();
            stream.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).unwrap();
            let mut head = Vec::new();
            let mut one = [0u8; 1];
            while !head.ends_with(b"\r\n\r\n") && stream.read(&mut one).unwrap() == 1 {
                head.push(one[0]);
            }
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
            String::from_utf8_lossy(&host[..host.len() - 2]).into_owned()
        });
        let _ = rustls::crypto::ring::default_provider().install_default();
        let data = std::env::temp_dir().join(format!("nyxd-updater-proxy-{}", std::process::id()));
        let set = |body: serde_json::Value| nyxd_server::proxy::answer_set(&data, body.as_object().unwrap()).0;
        assert_eq!(set(serde_json::json!({"mode": "own", "address": format!("socks5://{place}")})), 200);
        let client = on_its_way(reqwest::Client::builder().timeout(Duration::from_secs(20)), nyxd_server::proxy::way()).build().unwrap();
        let answer = tauri::async_runtime::block_on(async move { client.get("http://site.invalid/latest.json").send().await });
        set(serde_json::json!({"mode": "system", "address": ""}));
        let _ = std::fs::remove_dir_all(&data);
        assert_eq!(answer.map(|answer| answer.status().as_u16()).map_err(|error| format!("{error:?}")), Ok(200));
        assert_eq!(serving.join().unwrap(), "site.invalid");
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
        assert_eq!(found("0.2.0", Some("  Better pictures.\n"), Some("2026-12-20 10:00:00.0 +00:00:00".into()), true),
                   Found { version: "0.2.0".into(), notes: "Better pictures.".into(), notes_in: Notes::new(), date: "2026-12-20".into(), packages: true });
        assert_eq!(found("0.2.0", None, None, false), Found { version: "0.2.0".into(), notes: String::new(), notes_in: Notes::new(), date: String::new(), packages: false });
        let long = "ж".repeat(NOTES_LONGEST + 5);
        let cut = found("1", Some(&long), None, false).notes;
        assert_eq!(cut.chars().count(), NOTES_LONGEST + 1);
        assert!(cut.ends_with('…'));
        let exact = "a".repeat(NOTES_LONGEST);
        assert_eq!(found("1", Some(&exact), None, false).notes, exact);
    }

    #[test]
    fn shell_041_the_notes_come_in_the_languages_of_the_program() {
        let of = |pairs: &[(&str, &str)]| pairs.iter().map(|(code, text)| (code.to_string(), text.to_string())).collect::<Notes>();
        let text = "# What is new\n\nFaster.\n\n<!-- ru -->\r\n\r\nБыстрее.\r\n\n<!-- zh-CN -->\n更快。\n";
        assert_eq!(by_language(text), ("# What is new\n\nFaster.".into(), of(&[("ru", "Быстрее."), ("zh-CN", "更快。")])));
        // A release before there were others, one language missing or empty, a comment that is no language.
        assert_eq!(own_notes(Some(" Faster.\n")), ("Faster.".into(), Notes::new()));
        assert_eq!(own_notes(None), (String::new(), Notes::new()));
        assert_eq!(by_language("A\n<!-- ru -->\n\n<!-- zh-CN -->\nB").1, of(&[("zh-CN", "B")]));
        assert_eq!(by_language("A\n<!-- note -->\nB"), ("A\n<!-- note -->\nB".into(), Notes::new()));
        // As latest.json brings them.
        assert_eq!(notes_in(&serde_json::json!({"notes": "Faster."})), Notes::new());
        assert_eq!(notes_in(&serde_json::json!({"notes_in": {"ru": " Быстрее. ", "zh-CN": 5, "de": ""}})), of(&[("ru", "Быстрее.")]));
        assert_eq!(notes_in(&serde_json::json!({"notes_in": "Быстрее."})), Notes::new());
        assert_eq!(notes_in(&serde_json::json!({"notes_in": {"ru": "ж".repeat(NOTES_LONGEST + 5)}}))["ru"].chars().count(), NOTES_LONGEST + 1);
    }

    #[test]
    fn no_release_yet_is_nothing_newer_not_a_failure() {
        use tauri_plugin_updater::Error as E;
        assert_eq!(looked::<u8>(Err(E::ReleaseNotFound), Some(404), false), Ok(None));
        assert_eq!(looked(Ok(Some(3u8)), None, false), Ok(Some(3)));
        assert_eq!(looked::<u8>(Ok(None), None, true), Ok(None));
        let (trouble, said) = looked::<u8>(Err(E::Network("refused".into())), None, false).unwrap_err();
        assert_eq!((trouble, said.as_str()), (Trouble::Refused, "`refused`"));
    }

    /// The updater says ReleaseNotFound for any status that is not a success.
    #[test]
    fn shell_013_an_error_of_github_is_not_the_newest_version() {
        use tauri_plugin_updater::Error as E;
        let kind = |status, known| looked::<u8>(Err(E::ReleaseNotFound), status, known).map_err(|(trouble, _)| trouble);
        for status in [403, 429, 500, 502, 503, 200] {
            assert_eq!(kind(Some(status), false), Err(Trouble::Refused), "{status}");
        }
        assert_eq!(kind(None, false), Err(Trouble::Offline));
        // latest.json away for a while, with a version found before: that one stays.
        assert_eq!(kind(Some(404), true), Err(Trouble::Refused));
        assert_eq!(Trouble::Refused.code(), "refused");
    }

    #[test]
    fn shell_019_after_an_unfinished_install_the_same_version_is_offered() {
        let version = |text| Version::parse(text).unwrap();
        for (release, usual, after) in [("0.1.1", false, false), ("0.1.2", false, true), ("0.1.3", true, true)] {
            assert_eq!(is_offered(&version("0.1.2"), &version(release), false), usual, "{release}");
            assert_eq!(is_offered(&version("0.1.2"), &version(release), true), after, "{release} after an unfinished install");
        }
        let folder = std::env::temp_dir().join(format!("nyxd-unfinished-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(unfinished(&folder), None);
        std::fs::write(folder.join(UNFINISHED), "0.1.2").unwrap();
        assert_eq!(unfinished(&folder).as_deref(), Some("0.1.2"));
        let _ = std::fs::remove_dir_all(&folder);
        // The installer writes it before its first file and takes it away after the last.
        let hooks = include_str!("../nsis/hooks.nsh");
        assert!(hooks.contains(&format!("!define UNFINISHED \"{UNFINISHED}\"")));
        let at = |text: &str| hooks.find(text).unwrap();
        assert!(at("!macro NSIS_HOOK_PREINSTALL") < at("FileOpen $0") && at("FileOpen $0") < at("!macro NSIS_HOOK_POSTINSTALL"));
        assert!(at("AllowSkipFiles off") < at("!macro NSIS_HOOK_PREINSTALL"), "no file is left out");
    }

    #[cfg(windows)]
    #[test]
    fn shell_014_the_installer_is_told_the_folder_the_app_runs_from() {
        for folder in [r"D:\NyxDiffusion App", r"D:\Мои программы\Никс (2)", r"\\server\share\Nyx"] {
            let said = into_folder(&Path::new(folder).join("nyxdiffusion.exe")).unwrap();
            assert_eq!(said.to_str().unwrap(), format!("/D={folder}"), "no quotes, nothing after it");
        }
        assert_eq!(into_folder(Path::new("nyxdiffusion.exe")), None);
    }

    #[test]
    fn a_release_says_whether_its_python_packages_differ() {
        let lock = std::env::temp_dir().join(format!("nyxd-lock-{}.lock", std::process::id()));
        std::fs::write(&lock, "torch==1\n").unwrap();
        let name = lock.file_name().unwrap().to_str().unwrap();
        assert!(other_packages(&serde_json::json!({"python": {name: "another"}}), Some(&lock)));
        let sha = { use sha2::Digest; format!("{:x}", sha2::Sha256::digest(b"torch==1\n")) };
        assert!(!other_packages(&serde_json::json!({"python": {name: sha}}), Some(&lock)));
        assert!(other_packages(&serde_json::json!({}), Some(&lock)), "it does not say");
        assert!(other_packages(&serde_json::json!({"python": 5}), None));
        std::fs::remove_file(&lock).unwrap();
    }

    #[test]
    fn the_kinds_of_failure() {
        use tauri_plugin_updater::Error as E;
        let broken: serde_json::Error = serde_json::from_str::<u8>("x").unwrap_err();
        assert_eq!(trouble_of(&E::Serialization(broken)), Trouble::Unreadable);
        assert_eq!(trouble_of(&E::TargetNotFound("linux-x86_64-deb".into())), Trouble::Package);
        assert_eq!(trouble_of(&E::TargetsNotFound(vec!["windows-x86_64".into()])), Trouble::Package);
        assert_eq!(trouble_of(&E::PackageInstallFailed), Trouble::Denied);
        assert_eq!(trouble_of(&E::AuthenticationFailed), Trouble::Denied);
        assert_eq!(trouble_of(&E::SignatureUtf8("sig".into())), Trouble::Signature);
        assert_eq!(trouble_of(&E::EmptyEndpoints), Trouble::Other);
        assert_eq!(trouble_of(&E::Network("Download request failed with status: 404".into())), Trouble::Refused, "[SHELL-013] of the download too");
        let codes = [Trouble::Offline, Trouble::Refused, Trouble::Unreadable, Trouble::Package, Trouble::Denied, Trouble::Signature, Trouble::Other].map(Trouble::code);
        assert_eq!(codes, ["offline", "refused", "unreadable", "package", "denied", "signature", "other"]);
    }

    #[test]
    fn shell_021_an_install_from_a_deb_takes_a_deb_only() {
        assert_eq!(own_package(true, "x86_64", Some(BundleType::Deb)).as_deref(), Some("linux-x86_64-deb"));
        assert_eq!(own_package(true, "x86_64", Some(BundleType::Rpm)).as_deref(), Some("linux-x86_64-rpm"));
        assert_eq!(own_package(true, "x86_64", None).as_deref(), Some("linux-x86_64-unpacked"), "never an AppImage over a program of another kind");
        assert_eq!(own_package(true, "x86_64", Some(BundleType::AppImage)), None);
        assert_eq!(own_package(false, "x86_64", Some(BundleType::Nsis)), None);
        assert_eq!(own_package(false, "x86_64", None), None);
        // The names are those latest.json is written with.
        let written = include_str!("../../scripts/latest.mjs");
        assert!(written.contains("['linux-x86_64-deb', 'deb', '.deb']"));
        assert!(written.contains("['linux-x86_64', 'appimage', '.AppImage']"));
    }

    #[test]
    fn shell_021_what_is_not_a_deb_is_refused_before_the_engine_stops() {
        assert!(is_own_kind(true, b"!<arch>\ndebian-binary   1700000000  0"));
        for other in [&b"\x7fELF\x02\x01\x01\0AI\x02"[..], b"!<arch>\nother.o", b"", b"<html>"] {
            assert!(!is_own_kind(true, other));
            assert!(is_own_kind(false, other), "the updater looks at the others itself");
        }
    }

    #[test]
    fn a_build_without_notes_has_none() {
        assert_eq!(own_notes(None), Default::default());
        assert_eq!(own_notes(Some(" \r\n")), Default::default());
        assert_eq!(own_notes(Some("# What is new in 0.1.0\n\n- Ж\n")), ("# What is new in 0.1.0\n\n- Ж".into(), Notes::new()));
    }

    #[test]
    fn the_view_changes() {
        let updates = Updates::new("0.1.0", true, true, false);
        let view = updates.view();
        assert_eq!((view.current.as_str(), view.can, view.auto, view.checked, view.found.is_none()), ("0.1.0", true, true, false, true));
        assert!(!updates.set_auto(false).auto);
        assert!(!updates.view().auto);
        let json = serde_json::to_value(updates.view()).unwrap();
        for key in ["current", "notes", "can", "auto", "checking", "checked", "found", "error", "installing", "password", "done", "total"] {
            assert!(json.get(key).is_some(), "{key}");
        }
    }
}
