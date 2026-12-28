//! Downloads from Civitai, by the server (the Civitai group, stage 3), as civitai.Downloads made
//! them: POST /civitai/download, GET /civitai/downloads, POST /civitai/downloads/cancel.
//! tests/test_civitai_downloads_rust.py holds the two to one result against a stand-in Civitai.
//!
//! - Two at a time (SLOTS), started in the order asked, so a small file does not wait behind a
//!   large one. More connections to one file gain nothing: measured on 2026-12-14, one stream
//!   already fills the line (Hugging Face 17 MB/s with 1, 4 or 8 ranges), and Civitai's store
//!   slows to 2 MB/s at 8. Each is a job the page follows: waiting, running, done, failed or
//!   cancelled.
//! - Only checkpoints, LoRAs and embeddings, only a file Civitai's scan passed, and only from
//!   the API's own host. The key goes with the first request only, never on to the file store.
//! - Into the first of the host's folders for that kind (a subfolder of it, if asked), through
//!   a ".part" file. The sha256 is checked before the file gets its name. A file that is
//!   there already is never written over, nor is one that appears meanwhile.
//! - Beside it go a sidecar .json (the A1111 family's LoRA page form, which the model index
//!   reads) and a preview picture fetched from the web only.
//! - A break while the file comes is not the end: the rest is asked for with a Range from where
//!   it broke, up to three times, after 1, 3 and 10 s (a try that brought more counts anew).
//!   Where Civitai answers with the whole file instead, it starts over. When it still breaks and
//!   Civitai lists the file's sha256, the .part stays: asking for the file again, even after a
//!   restart, goes on from it, since the sha256 tells at the end whether the pieces make the
//!   file. So it is when the site does not answer, or says to ask later (429, 5xx): the same three
//!   tries, and what came stays. A refusal (401, 403, 404) ends it at once and keeps it too; only a
//!   site with nothing from there on (416) makes it start over. A cancel, a wrong sha256 and a file with no sha256 to check leave no .part.
//! - A job of a set of models can also be stopped so that what came stays (`halt`, kits.rs): asked for
//!   again, even while it is still ending, it goes on.
//! - The jobs live as long as the server does. An engine restart leaves them alone.
//! - The same line takes the other sources' files (`Source`): Hugging Face's (hf.rs) are checked
//!   by the sha256 Hugging Face lists, or by their size where it lists none, and get no sidecar.
//! - A set's file from ModelScope (`Source::Mirror`, kits.rs) is held to the sha256 of our own
//!   list, never to what that site says; no key goes there, and a redirect may lead nowhere else.
//!   What came of it from the Hub is gone on from: the .part is of the file, not of the site.

use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use axum::http::header;
use http_body_util::BodyExt;
use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::civitai::{self, number_of, same, text_or, truthy, unreachable_at, Civitai, Done, Site, Trouble};
use crate::{models, py};

/// How long a download may go without a byte coming (urllib's timeout=120).
const WAIT: Duration = Duration::from_secs(120);
/// How long the first answer for a set's file is waited for: a site that is blocked and says
/// nothing is told of in half a minute, not in two.
const WAIT_FIRST: Duration = Duration::from_secs(30);
/// Where a site says the sha256 of the file it is about to send.
const LISTED: &str = "x-linked-etag";
const PREVIEW_MOST: usize = 20 * 1024 * 1024;
/// The pauses before the rest of a file is asked for again after a break, one per try.
const BREAK_PAUSES: [u64; 3] = [1, 3, 10];
const PREVIEWS: [&str; 4] = [".preview.png", ".preview.jpeg", ".preview.jpg", ".preview.webp"];

pub(crate) fn unwritten(error: impl std::fmt::Display) -> String {
    format!("The file could not be written: {error}.")
}

// ------------------------------------------------------------------ names

/// `ntpath.basename` (Python 3.12) of a path whose separators are all "/".
fn basename(path: &str) -> &str {
    let rest = if let Some(after) = path.strip_prefix("//") {
        // A UNC drive (//server/share) is no part of the name.
        let start = if path.chars().take(8).collect::<String>().to_uppercase() == "//?/UNC/" { 6 } else { 0 };
        let Some(first) = after[start..].find('/').map(|at| start + at) else { return "" };
        let Some(second) = after[first + 1..].find('/').map(|at| first + 1 + at) else { return "" };
        &after[second + 1..]
    } else if path.chars().nth(1) == Some(':') {
        let first = path.chars().next().map_or(0, char::len_utf8);
        &path[first + 1..]
    } else {
        path
    };
    &rest[rest.rfind('/').map_or(0, |at| at + 1)..]
}

/// `os.path.splitext` of a name made by safe_name: the ending from the last dot (such a name
/// never begins with one, the one case where splitext would give no ending).
fn split_ending(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) => (&name[..at], &name[at..]),
        None => (name, ""),
    }
}

/// A file name with nothing that could leave its folder or trouble Windows (safe_name).
pub fn safe_name(name: &str) -> String {
    static RESERVED: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let name = basename(&name.replace('\\', "/")).to_string();
    let name: String = name.chars().map(|c| if "<>:\"/\\|?*".contains(c) || c <= '\u{1f}' { '_' } else { c }).collect();
    let name = name.trim_matches(|c| c == ' ' || c == '.');
    let (stem, ending) = split_ending(name);
    let upper = stem.to_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&upper.as_str())
        || py::matches(RESERVED.get_or_init(|| Regex::new(r"^(COM|LPT)\d$").expect("a valid pattern")), &upper);
    let stem = if reserved { format!("_{stem}") } else { stem.to_string() };
    let stem: String = stem.chars().take(150).collect();
    format!("{}{}", if stem.is_empty() { "model" } else { &stem }, ending.chars().take(12).collect::<String>())
}

/// `urlsplit(url)`'s scheme (lowered) and place, enough to tell an address on `host`.
fn scheme_and_place(url: &str) -> (String, String) {
    let cleaned: String = url.trim_matches(|c: char| c <= ' ').chars().filter(|c| !matches!(c, '\t' | '\r' | '\n')).collect();
    let mut scheme = String::new();
    let mut rest = cleaned.as_str();
    if let Some(at) = cleaned.find(':') {
        let given = &cleaned[..at];
        if given.starts_with(|c: char| c.is_ascii_alphabetic()) && given.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) {
            scheme = given.to_ascii_lowercase();
            rest = &cleaned[at + 1..];
        }
    }
    let place = rest.strip_prefix("//").map_or("", |after| &after[..after.find(['/', '?', '#']).unwrap_or(after.len())]);
    (scheme, place.to_string())
}

fn on_web(scheme: &str) -> bool {
    scheme == "http" || scheme == "https"
}

/// Whether a preview may be fetched from this address: the web only, never a file:// one.
fn fetchable(url: &Value) -> Option<&str> {
    match url {
        Value::String(url) if on_web(&scheme_and_place(url).0) => Some(url),
        _ => None,
    }
}

// ------------------------------------------------------------------ the jobs

/// Where a download comes from: who is asked for it, with the key of the moment it starts.
#[derive(Clone, Debug, PartialEq)]
pub enum Source {
    /// A Civitai version's file: a sidecar and a preview go beside it.
    Civitai(Value),
    /// A file of a Hugging Face repository.
    Hub,
    /// The same file on ModelScope, held to the sha256 of our own list.
    Mirror,
    /// A file of another public site, asked for with no key: its name for the messages.
    Web(&'static str),
    /// A font of Fontsource's cuts by script, put into one file (fontjoin.rs): their addresses.
    Cuts(Vec<String>),
}

impl Source {
    fn site(&self, data: &Path) -> Site {
        match self {
            Source::Civitai(_) => {
                let civitai = Civitai::new(data);
                Site::civitai(&civitai.key, &civitai.host, true)
            }
            Source::Hub => crate::hf::site(data),
            Source::Mirror => crate::kits::mirror(),
            Source::Web(name) => Site::web(name),
            Source::Cuts(_) => Site::web(crate::fontsource::NAME),
        }
    }
}

/// A file to fetch, as a source hands it to the line.
pub struct Wanted {
    pub shown: Map<String, Value>,
    pub target: String,
    pub url: String,
    /// The sha256 the source lists, "" when it lists none.
    pub sha: String,
    /// The size the source lists, checked where it lists no sha256.
    pub size: Option<u64>,
    pub source: Source,
    /// The model this one takes the place of.
    pub replaces: Option<Replaces>,
}

/// What is done with a new file and its sha256 once it took the place of the old one.
type After = Arc<dyn Fn(&Path, &str) + Send + Sync>;

/// A model here that a newer version takes the place of, once the new file is whole.
#[derive(Clone)]
pub struct Replaces {
    pub path: PathBuf,
    /// Its kind and file, as the job says them: `Try again` asks the same.
    pub said: Value,
    /// What is done after, with the new file and its sha256: the user's note moves to it.
    pub after: After,
}

struct Job {
    shown: Map<String, Value>,
    /// Where it goes, as os.path.join gives it, to tell two jobs for one file.
    target: String,
    url: String,
    sha: String,
    size: Option<u64>,
    source: Source,
    replaces: Option<Replaces>,
    stop: bool,
    /// Stopped to be gone on with: what came of it stays.
    keep: bool,
}

impl Job {
    /// Whether it waits or runs.
    fn live(&self) -> bool {
        self.shown["state"] == json!("waiting") || self.shown["state"] == json!("running")
    }
}

/// How many downloads run at once.
pub const SLOTS: usize = 2;

#[derive(Default)]
struct Jobs {
    jobs: Vec<Job>,
    /// Workers taking jobs, at most SLOTS.
    working: usize,
}

pub struct Downloads {
    data: PathBuf,
    state: Mutex<Jobs>,
}

impl std::fmt::Debug for Downloads {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(out, "Downloads({})", self.data.display())
    }
}

enum Ended {
    Stopped,
    Failed(String),
    /// Failed while the file came: what came may be kept to go on from.
    Broke(String),
    /// All of it came, and its place could not be taken: kept for the next try.
    Kept(String),
}

/// Where a "bytes start-end/size" Content-Range begins, and the whole size when it is given.
fn range_start(value: &str) -> Option<(u64, Option<u64>)> {
    let rest = value.trim().strip_prefix("bytes ")?;
    let (span, size) = rest.split_once('/')?;
    let (start, end) = span.split_once('-')?;
    let start: u64 = start.trim().parse().ok()?;
    let end: u64 = end.trim().parse().ok()?;
    if end < start {
        return None;
    }
    let size = if size.trim() == "*" { None } else { Some(size.trim().parse::<u64>().ok()?) };
    if size.is_some_and(|size| end >= size) {
        return None;
    }
    Some((start, size))
}

/// A file cut back to nothing, written again from its start.
fn start_over(file: &mut std::fs::File) -> std::io::Result<()> {
    file.set_len(0)?;
    file.seek(SeekFrom::Start(0)).map(|_| ())
}

/// The sha256 of what a file holds so far, and its length.
pub(crate) fn hashed(path: &Path) -> std::io::Result<(Sha256, u64)> {
    use std::io::Read;
    let mut digest = Sha256::new();
    let mut file = std::fs::File::open(path)?;
    let mut buffer = vec![0u8; 1 << 20];
    let mut length = 0u64;
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            return Ok((digest, length));
        }
        digest.update(&buffer[..count]);
        length += count as u64;
    }
}

impl Downloads {
    pub fn new(data: &Path) -> Downloads {
        Downloads { data: data.to_path_buf(), state: Mutex::new(Jobs::default()) }
    }

    fn state(&self) -> MutexGuard<'_, Jobs> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Change a job's shown values while it runs.
    fn set(&self, id: &str, change: impl FnOnce(&mut Map<String, Value>)) {
        if let Some(job) = self.state().jobs.iter_mut().find(|job| job.shown["id"] == json!(id)) {
            change(&mut job.shown);
        }
    }

    pub fn list(&self) -> Vec<Value> {
        self.state().jobs.iter().map(|job| Value::Object(job.shown.clone())).collect()
    }

    /// The ids of the jobs that wait or run: what is cut when the program ends.
    pub fn going(&self) -> Vec<String> {
        let state = self.state();
        let going = state.jobs.iter().filter(|job| job.shown["state"] == json!("waiting") || job.shown["state"] == json!("running"));
        going.filter_map(|job| job.shown["id"].as_str().map(String::from)).collect()
    }

    /// Stop a job that is waiting or running (Downloads.cancel).
    pub fn cancel(&self, id: &str) -> bool {
        self.halt(|job, _| job["id"] == json!(id), false) > 0
    }

    /// Stop the jobs told by `which` (what is shown of one, and its place), and say how many. With
    /// `keep` what came of them stays, to go on from.
    pub fn halt(&self, which: impl Fn(&Map<String, Value>, &str) -> bool, keep: bool) -> usize {
        let mut halted = 0;
        for job in self.state().jobs.iter_mut().filter(|job| job.live()) {
            if !which(&job.shown, &job.target) {
                continue;
            }
            job.stop = true;
            job.keep = keep;
            job.shown.remove("kept");
            if keep {
                job.shown.insert("kept".into(), json!(true));
            }
            if job.shown["state"] == json!("waiting") {
                job.shown.insert("state".into(), json!("cancelled"));
            }
            halted += 1;
        }
        halted
    }

    /// Whether a job brings this file. One that was told to stop and has not ended yet goes on.
    pub fn goes_on(&self, target: &str) -> bool {
        let mut state = self.state();
        let Some(job) = state.jobs.iter_mut().find(|job| job.live() && same_place(&job.target, target)) else { return false };
        job.stop = false;
        job.shown.remove("kept");
        true
    }

    /// A file on its way becomes another set's: the one it was asked for no longer wants it.
    pub fn hand_over(&self, target: &str, kit: &str, name: &str) {
        for job in self.state().jobs.iter_mut().filter(|job| job.live() && same_place(&job.target, target)) {
            job.shown.insert("kit".into(), json!(kit));
            job.shown.insert("name".into(), json!(name));
        }
    }

    /// The files on their way, each with the bytes still to come.
    pub fn coming(&self) -> Vec<(String, u64)> {
        let state = self.state();
        let live = state.jobs.iter().filter(|job| job.live() && !job.stop);
        live.map(|job| (job.target.clone(), job.shown["size"].as_u64().unwrap_or(0).saturating_sub(job.shown["done"].as_u64().unwrap_or(0)))).collect()
    }

    /// The data folder.
    pub fn data(&self) -> &Path {
        &self.data
    }

    /// A download asked for: the version's file, refused at once where it cannot be (add).
    /// With `sha256` it is the version's file of that hash and no other.
    pub async fn add(self: &Arc<Self>, facts: &Value, version_id: &str, file_id: Option<&str>, subfolder: &str, replaces: Option<Replaces>, sha256: Option<&str>) -> Done<Value> {
        let refuse = |why: String| Err(Trouble::Bad(why));
        let civitai = Civitai::new(&self.data);
        let version = civitai.version(version_id).await?;
        let Value::String(mut kind) = version["kind"].clone() else {
            return refuse("Civitai does not say what kind of model this is, so where it goes is not known.".into());
        };
        let all = version["files"].as_array().cloned().unwrap_or_default();
        let models: Vec<Value> = all.iter().filter(|one| one["type"] == json!("Model")).cloned().collect();
        let files = if models.is_empty() { all } else { models };
        let wanted = file_id.map(number_of);
        let chosen = wanted.as_ref().and_then(|id| files.iter().find(|one| same(&one["id"], id)))
            .or_else(|| files.iter().find(|one| one["primary"] == json!(true)))
            .or(files.first())
            .cloned();
        let chosen = match sha256 {
            None => chosen,
            Some(sha) => {
                let Some(same) = version["files"].as_array().into_iter().flatten().find(|one| one["sha256"] == json!(sha)).cloned() else {
                    return refuse("Civitai no longer has the file of this recipe under that version.".into());
                };
                // A VAE offered with a checkpoint goes where a VAE is looked for.
                if same["type"] == json!("VAE") {
                    kind = "vae".into();
                }
                Some(same)
            }
        };
        let Some(file) = chosen else { return refuse("This version has no file to download.".into()) };
        if file["safe"] != json!(true) {
            return refuse("Civitai's scan of this file did not pass: it is not downloaded.".into());
        }
        let url = text_or(file.get("url"));
        let (scheme, place) = scheme_and_place(&url);
        if !on_web(&scheme) || place != civitai.host {
            return refuse("The file is not on Civitai's own server.".into());
        }
        let folder = match &replaces {
            // Where the one it takes the place of is.
            Some(old) => old.path.parent().map(Path::to_path_buf),
            None if kind == civitai::OTHER => downloads_folder(),
            None => {
                let listed = models::download_folders_of(facts, &kind);
                let there = listed.iter().find(|folder| Path::new(folder).is_dir());
                // The folder of a tool's models may not be there yet: it is made.
                there.or(listed.first().filter(|_| !models::KINDS.contains(&kind.as_str()))).map(PathBuf::from)
            }
        };
        let Some(mut folder) = folder else { return refuse(format!("The engine has no folder for {kind}.")) };
        let subfolder = if replaces.is_some() || kind == civitai::OTHER { "" } else { subfolder };
        for part in subfolder.replace('\\', "/").split('/') {
            if !part.trim_matches(|c| c == ' ' || c == '.').is_empty() {
                folder.push(safe_name(part));
            }
        }
        // Whatever its folder, it would be no model of the kind the user has there.
        if replaces.as_ref().is_some_and(|old| old.said["kind"] != json!(kind)) {
            return refuse("This is another kind of model: it cannot take the place of the one that is here.".into());
        }
        let name = safe_name(file["name"].as_str().unwrap_or(""));
        let target = folder.join(&name).to_string_lossy().into_owned();
        let sha = text_or(file.get("sha256"));
        let shown = json!({"id": crate::new_id(), "state": "waiting", "error": "", "version": version["id"], "model": version["model"],
                           "name": if truthy(version.get("modelName")) { version["modelName"].clone() } else { version["name"].clone() },
                           "file": name, "kind": kind, "folder": folder.to_string_lossy(), "size": file["size"], "done": 0, "path": ""});
        let Value::Object(mut shown) = shown else { unreachable!("a JSON object") };
        // How `Try again` asks for the same.
        shown.insert("again".into(), json!({"file": file["id"], "folder": subfolder}));
        if let Some(sha) = sha256 {
            shown.insert("sha256".into(), json!(sha));
        }
        if let Some(old) = &replaces {
            shown.insert("replaces".into(), old.said.clone());
        }
        self.enqueue(Wanted { shown, target, url, sha, size: None, source: Source::Civitai(version), replaces })
    }

    /// Whether a job for this file waits or runs.
    pub fn fetching(&self, target: &str) -> bool {
        self.state().jobs.iter().any(|one| same_place(&one.target, target) && (one.shown["state"] == json!("waiting") || one.shown["state"] == json!("running")))
    }

    /// A file put in the line, unless it is there already or a job is fetching it.
    pub fn enqueue(self: &Arc<Self>, wanted: Wanted) -> Done<Value> {
        let Wanted { shown, target, url, sha, size, source, replaces } = wanted;
        let start = {
            let mut state = self.state();
            let busy = state.jobs.iter().any(|one| same_place(&one.target, &target) && (one.shown["state"] == json!("waiting") || one.shown["state"] == json!("running")));
            let own = replaces.as_ref().is_some_and(|old| same_place(&old.path.to_string_lossy(), &target));
            if (Path::new(&target).exists() && !own) || busy {
                let name = shown.get("file").and_then(Value::as_str).unwrap_or("The file");
                return Err(Trouble::Bad(format!("{name} is there already; NyxDiffusion does not write over a file.")));
            }
            state.jobs.push(Job { shown: shown.clone(), target, url, sha, size, source, replaces, stop: false, keep: false });
            let free = state.working < SLOTS;
            if free {
                state.working += 1;
            }
            free
        };
        if start {
            let downloads = Arc::clone(self);
            tokio::spawn(async move { downloads.work().await });
        }
        Ok(Value::Object(shown))
    }

    /// One worker: the jobs, one after another, until none waits; SLOTS of them at most.
    async fn work(self: Arc<Self>) {
        loop {
            let next = {
                let mut state = self.state();
                match state.jobs.iter_mut().find(|job| job.shown["state"] == json!("waiting")) {
                    Some(job) => {
                        job.shown.insert("state".into(), json!("running"));
                        Some((job.shown.clone(), job.url.clone(), job.sha.clone(), job.size, job.source.clone(), job.replaces.clone()))
                    }
                    None => {
                        state.working -= 1;
                        None
                    }
                }
            };
            let Some((shown, url, sha, size, source, replaces)) = next else { return };
            let id = shown["id"].as_str().unwrap_or("").to_string();
            let ended = self.download(&id, &shown, url, &sha, size, &source, replaces).await;
            if matches!(ended, Err(Ended::Stopped)) && self.waits_again(&id) {
                continue;
            }
            self.set(&id, |job| match ended {
                Ok(()) => {
                    job.insert("state".into(), json!("done"));
                }
                Err(Ended::Stopped) => {
                    job.insert("state".into(), json!("cancelled"));
                }
                Err(Ended::Failed(why) | Ended::Broke(why) | Ended::Kept(why)) => {
                    job.insert("state".into(), json!("failed"));
                    job.insert("error".into(), json!(why));
                }
            });
        }
    }

    /// A job asked for again while it was ending (`goes_on`) is back in the line.
    fn waits_again(&self, id: &str) -> bool {
        let mut state = self.state();
        let Some(job) = state.jobs.iter_mut().find(|job| job.shown["id"] == json!(id) && !job.stop) else { return false };
        job.shown.insert("state".into(), json!("waiting"));
        true
    }

    fn keeps(&self, id: &str) -> bool {
        self.state().jobs.iter().any(|job| job.shown["id"] == json!(id) && job.keep)
    }

    fn stopped(&self, id: &str) -> bool {
        self.state().jobs.iter().any(|job| job.shown["id"] == json!(id) && job.stop)
    }

    async fn told_to_stop(&self, id: &str) {
        while !self.stopped(id) {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    /// Said of a job whose site gave no answer: the page may offer another source.
    fn unreached(&self, id: &str, source: &Source) {
        if *source == Source::Hub {
            self.set(id, |job| {
                job.insert("unreached".into(), json!(true));
            });
        }
    }

    /// The pause before the rest is asked for again; `why` ends the download once all are spent.
    async fn pause(&self, id: &str, breaks: &mut usize, why: String) -> Result<(), Ended> {
        let Some(pause) = BREAK_PAUSES.get(*breaks) else { return Err(Ended::Broke(why)) };
        *breaks += 1;
        let until = tokio::time::Instant::now() + Duration::from_secs(*pause);
        while tokio::time::Instant::now() < until {
            if self.stopped(id) {
                return Err(Ended::Stopped);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Ok(())
    }

    /// The cuts of a font one after another, and the one font of them.
    async fn joined(&self, id: &str, cuts: &[String], site: &Site, target: &Path, part: &Path) -> Result<(), Ended> {
        let (mut came, mut done, mut breaks) = (Vec::new(), 0, 0);
        while came.len() < cuts.len() {
            if self.stopped(id) {
                return Err(Ended::Stopped);
            }
            match crate::fontsource::fetch(cuts[came.len()].clone(), site, crate::fontsource::CUT_MOST).await {
                Ok(cut) => {
                    done += cut.len();
                    came.push(cut);
                    self.set(id, |job| {
                        job.insert("done".into(), json!(done));
                    });
                }
                Err(Trouble::Away(why) | Trouble::Busy(why)) => self.pause(id, &mut breaks, why).await?,
                Err(trouble) => return Err(Ended::Failed(trouble.said())),
            }
        }
        let font = tokio::task::block_in_place(|| crate::fontjoin::join(&came)).map_err(|why| Ended::Failed(why.into()))?;
        let written = tokio::task::block_in_place(|| {
            std::fs::create_dir_all(target.parent().unwrap_or(target))?;
            std::fs::write(part, &font)?;
            std::fs::rename(part, target)
        });
        written.map_err(|error| {
            let _ = std::fs::remove_file(part);
            Ended::Failed(unwritten(error))
        })?;
        self.set(id, |job| {
            job.insert("size".into(), json!(done));
            job.insert("path".into(), json!(target.to_string_lossy()));
        });
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    async fn download(&self, id: &str, shown: &Map<String, Value>, url: String, sha: &str, size: Option<u64>, source: &Source, replaces: Option<Replaces>) -> Result<(), Ended> {
        let site = source.site(&self.data);
        let said = site.name.clone();
        let folder = PathBuf::from(shown["folder"].as_str().unwrap_or(""));
        let name = shown["file"].as_str().unwrap_or("");
        let target = folder.join(name);
        let mut part = target.clone().into_os_string();
        part.push(".part");
        let part = PathBuf::from(part);
        if let Source::Cuts(cuts) = source {
            return self.joined(id, cuts, &site, &target, &part).await;
        }
        let came = async {
            std::fs::create_dir_all(&folder).map_err(|error| Ended::Failed(unwritten(error)))?;
            // What an earlier download of this file left, when the sha256 can tell at the end
            // whether it and the rest make the file.
            let kept = !sha.is_empty() && part.is_file();
            let (mut digest, mut written) = if kept {
                tokio::task::block_in_place(|| hashed(&part)).map_err(|error| Ended::Failed(unwritten(error)))?
            } else {
                (Sha256::new(), 0)
            };
            // Written on from its end, and cut back to nothing to start over (a file opened to
            // append only cannot be cut on Windows).
            let mut out = if kept {
                std::fs::OpenOptions::new().write(true).open(&part).and_then(|mut file| file.seek(SeekFrom::End(0)).map(|_| file))
            } else {
                std::fs::File::create(&part)
            }
            .map_err(|error| Ended::Failed(unwritten(error)))?;
            let set_done = |done: u64| {
                self.set(id, |job| {
                    job.insert("done".into(), json!(done));
                });
            };
            if written > 0 {
                set_done(written);
                // All of it came before, and only its place could not be taken.
                if hex(&digest.clone().finalize()) == sha {
                    self.set(id, |job| {
                        job.insert("size".into(), json!(written));
                    });
                    return Ok((sha.to_string(), written));
                }
            }
            let mut breaks = 0;
            let mut anew = false;
            let first = if shown["kind"] == json!("kit") { WAIT_FIRST } else { WAIT };
            loop {
                if self.stopped(id) {
                    return Err(Ended::Stopped);
                }
                let answer = match civitai::open_at(url.clone(), None, &site, first, written).await {
                    Ok(answer) => answer,
                    Err(Trouble::NoRest(_)) if written > 0 && !anew => {
                        // The site has no rest of what was left (416: the file changed): once,
                        // from the start.
                        anew = true;
                        start_over(&mut out).map_err(|error| Ended::Failed(unwritten(error)))?;
                        (digest, written) = (Sha256::new(), 0);
                        set_done(0);
                        continue;
                    }
                    // Nothing came of it before: there is nothing to go on with.
                    Err(trouble) if written == 0 => {
                        if matches!(trouble, Trouble::Away(_)) {
                            self.unreached(id, source);
                        }
                        return Err(Ended::Failed(trouble.said()));
                    }
                    Err(Trouble::Busy(why)) => {
                        self.pause(id, &mut breaks, why).await?;
                        continue;
                    }
                    Err(Trouble::Away(why)) => {
                        self.pause(id, &mut breaks, why).await.inspect_err(|ended| if matches!(ended, Ended::Broke(_)) { self.unreached(id, source) })?;
                        continue;
                    }
                    Err(trouble) => return Err(Ended::Broke(trouble.said())),
                };
                if *source == Source::Mirror && !sha.is_empty() {
                    let listed = answer.headers().get(LISTED).and_then(|value| value.to_str().ok()).map(|value| value.trim_matches('"').to_ascii_lowercase());
                    if listed.is_some_and(|one| one.len() == 64 && one.bytes().all(|byte| byte.is_ascii_hexdigit()) && one != sha) {
                        // Known before a byte of it came; what is here of the right one stays.
                        return Err(if written > 0 { Ended::Broke(other_file(&said)) } else { Ended::Failed(other_file(&said)) });
                    }
                }
                let declared = answer.headers().get(header::CONTENT_LENGTH).and_then(|value| value.to_str().ok()).and_then(|text| text.trim().parse::<u64>().ok()).unwrap_or(0);
                let mut size = declared;
                let range = answer.headers().get(header::CONTENT_RANGE).and_then(|value| value.to_str().ok()).and_then(range_start);
                // ModelScope gives the rest of a small file with a 200 and a Content-Range.
                let rest = range.is_some_and(|(start, whole)| start == written && whole.is_some_and(|whole| whole == written + declared));
                let resumed = written > 0 && (answer.status() == hyper::StatusCode::PARTIAL_CONTENT || rest);
                if resumed {
                    match range {
                        Some((start, whole)) if start == written => size = whole.unwrap_or(if declared > 0 { written + declared } else { 0 }),
                        _ => return Err(Ended::Failed(format!("{said} gave the rest of the file from another place; it is not kept."))),
                    }
                } else if written > 0 {
                    // The whole file again: it starts over.
                    start_over(&mut out).map_err(|error| Ended::Failed(unwritten(error)))?;
                    (digest, written) = (Sha256::new(), 0);
                    set_done(0);
                }
                if size > 0 {
                    self.set(id, |job| {
                        job.insert("size".into(), json!(size));
                    });
                }
                let from = written;
                let mut body = answer.into_body();
                // hyper fails the body itself when it ends before its Content-Length, where
                // Python needed its own check ("the download broke off").
                let broke = loop {
                    if self.stopped(id) {
                        return Err(Ended::Stopped);
                    }
                    // A site that sends nothing for a while does not hold up a stop.
                    let came = tokio::select! {
                        came = tokio::time::timeout(WAIT, body.frame()) => came,
                        () = self.told_to_stop(id) => return Err(Ended::Stopped),
                    };
                    let frame = match came {
                        Err(_) => break Some(unreachable_at(&said, "timed out").said()),
                        Ok(None) => break None,
                        Ok(Some(Err(error))) => break Some(unreachable_at(&said, error).said()),
                        Ok(Some(Ok(frame))) => frame,
                    };
                    let Ok(data) = frame.into_data() else { continue };
                    tokio::task::block_in_place(|| out.write_all(&data)).map_err(|error| Ended::Failed(unwritten(error)))?;
                    digest.update(&data);
                    written += data.len() as u64;
                    set_done(written);
                };
                let Some(why) = broke else { break };
                if resumed && written > from {
                    breaks = 0;
                }
                self.pause(id, &mut breaks, why).await.inspect_err(|ended| if matches!(ended, Ended::Broke(_)) { self.unreached(id, source) })?;
            }
            drop(out);
            Ok((hex(&digest.finalize()), written))
        };
        let kept = async {
            let (found, written) = came.await?;
            if !sha.is_empty() && found != sha && *source == Source::Mirror {
                return Err(Ended::Failed(other_file(&said)));
            }
            if !sha.is_empty() && found != sha {
                return Err(Ended::Failed(format!("The downloaded file differs from the one {said} lists (its sha256 differs); it was not saved.")));
            }
            if sha.is_empty() && size.is_some_and(|size| size != written) {
                return Err(Ended::Failed(format!("The download is not the size {said} lists; it was not saved.")));
            }
            if replaces.as_ref().is_some_and(|old| same_place(&old.path.to_string_lossy(), &target.to_string_lossy())) {
                put_away(&target).map_err(|held| {
                    if sha.is_empty() {
                        return Ended::Failed(in_use(&held));
                    }
                    Ended::Kept(format!("Another program holds the old version: {}. The new one is kept: close that program and try again.", held.display()))
                })?;
            }
            if target.exists() {
                return Err(Ended::Failed(format!("{name} appeared while it was downloading; NyxDiffusion does not write over a file.")));
            }
            std::fs::rename(&part, &target).map_err(|error| Ended::Kept(unwritten(error)))?;
            Ok(found)
        };
        let found = match kept.await {
            Ok(found) => found,
            Err(Ended::Broke(why)) if !sha.is_empty() && part.is_file() => {
                return Err(Ended::Broke(format!("{why} What came is kept: asking for it again goes on from there.")));
            }
            Err(Ended::Kept(why)) if !sha.is_empty() => return Err(Ended::Kept(why)),
            Err(Ended::Stopped) if !sha.is_empty() && self.keeps(id) => return Err(Ended::Stopped),
            Err(ended) => {
                if part.exists() {
                    let _ = std::fs::remove_file(&part);
                }
                return Err(ended);
            }
        };
        self.set(id, |job| {
            job.insert("path".into(), json!(target.to_string_lossy()));
        });
        let Source::Civitai(version) = source else { return Ok(()) };
        if !shown["kind"].as_str().is_some_and(|kind| models::KINDS.contains(&kind)) {
            return Ok(());
        }
        // The old one goes with its words and picture before the new one's come: theirs may be the
        // same names. One that is held is said once the new one is whole.
        let mut held = Ok(());
        if let Some(old) = replaces {
            (old.after)(&target, &found);
            if !same_place(&old.path.to_string_lossy(), &target.to_string_lossy()) {
                held = put_away(&old.path);
            }
        }
        let stem = folder.join(split_ending(name).0).to_string_lossy().into_owned();
        let side = PathBuf::from(format!("{stem}.json"));
        if !side.exists() {
            let text = sidecar_text(version, &found.to_uppercase());
            std::fs::write(&side, text).map_err(|error| Ended::Failed(unwritten(error)))?;
        }
        preview(version, &stem).await;
        held.map_err(|held| Ended::Failed(in_use(&held)))
    }
}

fn other_file(said: &str) -> String {
    format!("The file from {said} is not the published one (its sha256 differs); it was not saved.")
}

/// Whether two paths are one file: on Windows the case of the letters does not matter.
pub(crate) fn same_place(one: &str, other: &str) -> bool {
    one == other || (cfg!(windows) && one.to_lowercase() == other.to_lowercase())
}

fn in_use(held: &Path) -> String {
    format!("The old version could not be removed, another program holds it: {}.", held.display())
}

/// A model that was replaced, with its sidecar and preview, into the Recycle Bin where there is one.
/// The model first: while a program holds it, what lies beside it stays too, and it is given back.
fn put_away(path: &Path) -> Result<(), PathBuf> {
    tokio::task::block_in_place(|| {
        let (all, bin) = (models::beside(path), crate::recycle::there());
        let (model, rest): (Vec<PathBuf>, Vec<PathBuf>) = all.into_iter().partition(|one| one == path);
        if let Some(held) = crate::recycle::delete(&model, bin).pop() {
            return Err(held);
        }
        crate::recycle::delete(&rest, bin);
        Ok(())
    })
}

/// The user's Downloads, where Windows has them; for files nothing here reads.
pub(crate) fn downloads_folder() -> Option<PathBuf> {
    if let Some(given) = std::env::var_os("NYXD_DOWNLOADS").filter(|given| !given.is_empty()) {
        return Some(PathBuf::from(given));
    }
    let home = PathBuf::from(std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?);
    #[cfg(windows)]
    {
        let key = r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders";
        let moved = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey(key)
            .and_then(|opened| opened.get_value::<String, _>("{374DE290-123F-4565-9164-39C4925E467B}"));
        if let Ok(moved) = moved {
            let whole = PathBuf::from(moved.replace("%USERPROFILE%", &home.to_string_lossy()));
            if whole.is_absolute() && whole.is_dir() {
                return Some(whole);
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        let config = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).filter(|given| given.is_absolute()).unwrap_or_else(|| home.join(".config"));
        let dirs = std::fs::read_to_string(config.join("user-dirs.dirs")).unwrap_or_default();
        if let Some(moved) = named_downloads(&dirs, &home).filter(|moved| moved.is_dir()) {
            return Some(moved);
        }
    }
    Some(home.join("Downloads"))
}

/// The Downloads a Linux desktop names in `user-dirs.dirs`: translated (`~/Загрузки`) or moved.
/// The home folder itself stands there for "none".
#[cfg(any(test, target_os = "linux"))]
fn named_downloads(dirs: &str, home: &Path) -> Option<PathBuf> {
    let said = dirs.lines().rev().find_map(|line| line.trim().strip_prefix("XDG_DOWNLOAD_DIR=")?.trim().strip_prefix('"')?.strip_suffix('"'))?;
    let mut plain = String::new();
    let mut signs = said.chars();
    while let Some(sign) = signs.next() {
        plain.extend(if sign == '\\' { signs.next() } else { Some(sign) });
    }
    let whole = match plain.strip_prefix("$HOME") {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => home.join(rest.trim_matches('/')),
        _ if plain.starts_with('/') => PathBuf::from(plain),
        _ => return None,
    };
    (whole != home && whole != home.join("")).then_some(whole)
}

/// What a version says put beside a model that is here, only where it is missing: whether
/// anything was.
pub(crate) async fn fill(path: &Path, version: &Value, sha: &str) -> Result<bool, String> {
    let text = path.to_string_lossy().into_owned();
    let stem = py::splitext(&text).0.to_string();
    let side = PathBuf::from(format!("{stem}.json"));
    let own: Value = serde_json::from_str(&sidecar_text(version, &sha.to_uppercase())).map_err(|error| error.to_string())?;
    let mut changed = false;
    if !side.exists() {
        std::fs::write(&side, sidecar_text(version, &sha.to_uppercase())).map_err(unwritten)?;
        changed = true;
    } else if let Some(Value::Object(mut there)) = std::fs::read_to_string(&side).ok().and_then(|text| serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()) {
        // A sidecar that cannot be read is left as it is.
        for key in ["description", "activation text", "sha256", "modelId", "modelVersionId", "baseModel"] {
            if !truthy(there.get(key)) && truthy(own.get(key)) {
                there.insert(key.into(), own[key].clone());
                changed = true;
            }
        }
        if changed {
            let text = serde_json::to_string_pretty(&Value::Object(there)).map_err(|error| error.to_string())?;
            py::write_whole(&side, &text).map_err(unwritten)?;
        }
    }
    if models::beside(path).iter().all(|one| one == path || *one == side) {
        preview(version, &stem).await;
        changed |= models::beside(path).iter().any(|one| one != path && *one != side);
    }
    Ok(changed)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The .json beside a model (sidecar), as `json.dump(indent=4, ensure_ascii=False)` writes it
/// to a file opened as text on Windows: "\r\n" between lines, none at the end.
fn sidecar_text(version: &Value, sha256: &str) -> String {
    let words: Vec<String> = version["triggers"].as_array().into_iter().flatten().map(py::py_str).collect();
    let description = if truthy(version.get("description")) { version["description"].clone() } else if truthy(version.get("modelDescription")) {
        version["modelDescription"].clone()
    } else {
        json!("")
    };
    let side = json!({"description": description, "activation text": words.join(", "), "sd version": "Other", "preferred weight": 0,
                      "notes": "", "sha256": sha256, "modelId": version["model"], "modelVersionId": version["id"],
                      "baseModel": if truthy(version.get("baseModel")) { version["baseModel"].clone() } else { json!("") }});
    let mut out = Vec::new();
    let mut writer = serde_json::Serializer::with_formatter(&mut out, serde_json::ser::PrettyFormatter::with_indent(b"    "));
    serde::Serialize::serialize(&side, &mut writer).expect("JSON values serialize");
    String::from_utf8(out).expect("serde_json writes UTF-8").replace('\n', if cfg!(windows) { "\r\n" } else { "\n" })
}

/// The version's first picture beside the model, when it has none yet; a model without its
/// preview is still the model.
async fn preview(version: &Value, stem: &str) {
    let Some(picture) = version["pictures"].as_array().and_then(|pictures| pictures.iter().find(|one| truthy(one.get("url")))) else { return };
    if PREVIEWS.iter().any(|ending| Path::new(&format!("{stem}{ending}")).exists()) {
        return;
    }
    let Some(url) = fetchable(&picture["url"]) else { return };
    let Ok(answer) = civitai::open(url.to_string(), None, "", "", false, civitai::TIMEOUT).await else { return };
    let kind = answer.headers().get(header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or("").to_string();
    let mut body = answer.into_body();
    let mut data = Vec::new();
    while data.len() < PREVIEW_MOST {
        match tokio::time::timeout(civitai::TIMEOUT, body.frame()).await {
            Ok(None) => break,
            Ok(Some(Ok(frame))) => {
                if let Ok(piece) = frame.into_data() {
                    data.extend_from_slice(&piece);
                }
            }
            _ => return,
        }
    }
    data.truncate(PREVIEW_MOST);
    let ending = if kind.contains("png") { ".preview.png" } else if kind.contains("webp") { ".preview.webp" } else { ".preview.jpeg" };
    let _ = std::fs::write(format!("{stem}{ending}"), data);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [SHELL-022] A translated or moved Downloads of a Linux desktop.
    #[test]
    fn the_downloads_a_linux_desktop_names() {
        let home = Path::new("/home/a");
        let of = |line: &str| named_downloads(&format!("# made by xdg-user-dirs-update\nXDG_DESKTOP_DIR=\"$HOME/Desk\"\n{line}\n"), home);
        assert_eq!(of("XDG_DOWNLOAD_DIR=\"$HOME/\u{417}\u{430}\u{433}\u{440}\u{443}\u{437}\u{43a}\u{438}\""), Some(home.join("\u{417}\u{430}\u{433}\u{440}\u{443}\u{437}\u{43a}\u{438}")));
        assert_eq!(of("  XDG_DOWNLOAD_DIR=\"/data/my \\\"new\\\" files\""), Some(PathBuf::from("/data/my \"new\" files")));
        // The last one counts, as in a shell.
        assert_eq!(of("XDG_DOWNLOAD_DIR=\"/one\"\nXDG_DOWNLOAD_DIR=\"/two\""), Some(PathBuf::from("/two")));
        for none in ["", "#XDG_DOWNLOAD_DIR=\"/one\"", "XDG_DOWNLOAD_DIR=\"$HOME/\"", "XDG_DOWNLOAD_DIR=\"$HOME\"", "XDG_DOWNLOAD_DIR=\"$HOMEless\"",
                     "XDG_DOWNLOAD_DIR=\"files\"", "XDG_DOWNLOAD_DIR=/bare", "XDG_DOWNLOAD_DIR=\""] {
            assert_eq!(of(none), None, "{none:?}");
        }
    }

    #[test]
    fn where_the_rest_of_a_file_begins() {
        assert_eq!(range_start("bytes 100-999/1000"), Some((100, Some(1000))));
        assert_eq!(range_start(" bytes 0-0/1 "), Some((0, Some(1))));
        assert_eq!(range_start("bytes 5-9/*"), Some((5, None)));
        for odd in ["bytes 9-5/10", "bytes 5-10/10", "bytes */10", "bytes 5-/10", "items 1-2/3", "bytes 1-2", "bytes a-2/3", "bytes -1-2/3", ""] {
            assert_eq!(range_start(odd), None, "{odd:?}");
        }
    }

    #[test]
    fn names_as_python_makes_them() {
        // From nyxdiffusion.civitai.safe_name on Python 3.12.
        for (given, want) in [("Look v1.safetensors", "Look v1.safetensors"), ("../../evil.ckpt", "evil.ckpt"), ("a\\b\\c.pt", "c.pt"),
                              ("C:foo.bin", "foo.bin"), ("a/C:foo", "C_foo"), ("//a/b", "model"), ("//a/b/c.x", "c.x"), ("///x", "model"),
                              ("//?/UNC/s/h/z.y", "z.y"), ("con.txt", "_con.txt"), ("Com1.safetensors", "_Com1.safetensors"),
                              ("LPT\u{0663}.pt", "_LPT\u{0663}.pt"), ("COM10.x", "COM10.x"), ("aux", "_aux"), ("  . name .  ", "name"),
                              ("...", "model"), ("", "model"), ("a.eeeeeeeeeeeeeeeeeeee", "a.eeeeeeeeeee"),
                              ("q<u>o:t\"e|s?*.bin", "q_u_o_t_e_s__.bin"), ("tab\there\u{1f}.bin", "tab_here_.bin"),
                              ("stra\u{df}e.\u{e9}xt", "stra\u{df}e.\u{e9}xt"), (".hidden", "hidden"), ("name.", "name"), ("nul.tar.gz", "nul.tar.gz"),
                              ("NUL.bin", "_NUL.bin"), ("prn", "_prn"), ("Lpt9", "_Lpt9"), ("com0.x", "_com0.x")] {
            assert_eq!(safe_name(given), want, "{given:?}");
        }
        let long = format!("{}.safetensors", "x".repeat(200));
        assert_eq!(safe_name(&long), format!("{}.safetensors", "x".repeat(150)));
    }

    #[test]
    fn addresses_on_the_hosts_own_place() {
        for (url, want) in [("https://civitai.com/api/download/models/1", ("https", "civitai.com")), (" HTTP://civitai.com?x", ("http", "civitai.com")),
                            ("ftp://civitai.com/x", ("ftp", "civitai.com")), ("//civitai.com/x", ("", "civitai.com")),
                            ("https://civ\titai.com/x", ("https", "civitai.com")), ("5", ("", "")), ("1http://civitai.com", ("", "")),
                            ("https://user@civitai.com:443/x#y", ("https", "user@civitai.com:443"))] {
            let (scheme, place) = scheme_and_place(url);
            assert_eq!((scheme.as_str(), place.as_str()), want, "{url:?}");
        }
        assert!(on_web("https") && on_web("http") && !on_web("file") && !on_web(""));
        assert_eq!(fetchable(&json!("https://image.civitai.com/a.png")), Some("https://image.civitai.com/a.png"));
        for refused in [json!("file:///C:/Windows/win.ini"), json!("FILE:///x"), json!("ftp://h/x"), json!("//h/x"), json!("x.png"), json!(5), json!(null)] {
            assert_eq!(fetchable(&refused), None, "{refused}");
        }
    }

    #[test]
    fn the_sidecar_as_python_writes_it() {
        let version = json!({"id": 12, "model": 7, "description": "", "modelDescription": "Soft \"look\"\n\u{e9}\u{1f}", "triggers": ["a", "b c"],
                             "baseModel": null});
        let want = "{\n    \"description\": \"Soft \\\"look\\\"\\n\u{e9}\\u001f\",\n    \"activation text\": \"a, b c\",\n    \"sd version\": \"Other\",\n    \"preferred weight\": 0,\n    \"notes\": \"\",\n    \"sha256\": \"AB\",\n    \"modelId\": 7,\n    \"modelVersionId\": 12,\n    \"baseModel\": \"\"\n}";
        assert_eq!(sidecar_text(&version, "AB"), if cfg!(windows) { want.replace('\n', "\r\n") } else { want.to_string() });
        assert!(sidecar_text(&json!({"description": "d", "modelDescription": "m"}), "").contains("\"description\": \"d\""));
    }
}
