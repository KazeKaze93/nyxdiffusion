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
//!   site with nothing from there on (416) makes it start over, and a full disk keeps it as well. A
//!   cancel, a wrong sha256 and a file of which nothing tells that a rest is its own leave no .part.
//! - What tells it: the sha256, or for a file of the Hub with none in its listing (a gated one hides
//!   them) its address at one commit and its size. `BEGUN` in the data folder says what each .part
//!   was begun for: one of another version under the same name is not gone on from.
//! - What came is told by its header (the engine, nyxdiffusion/what_model.py): a model in parts taken for
//!   a checkpoint goes to the folder it is read from, and one that will not run is named (`unfit`).
//! - A single file is held against the free room before it is asked for, as a set is (kits.rs).
//! - An old version is taken away into the bin only; where there is none, or it does not fit, it stays
//!   and the job says where (`stayed`).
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
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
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
/// What each .part was begun for, by its file: {"of": …, "sha256": what the site named as it handed it out}.
const BEGUN: &str = "downloads-begun.json";
const KEPT: &str = "The downloaded part is kept: try again to resume.";
const PREVIEW_MOST: usize = 20 * 1024 * 1024;
/// The pauses before the rest of a file is asked for again after a break, one per try.
const BREAK_PAUSES: [u64; 3] = [1, 3, 10];
/// The kinds a file is told apart among once it is here.
const SORTED: [&str; 5] = ["checkpoints", "diffusion_models", "loras", "text_encoders", "vae"];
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

/// The most bytes of a name's stem where names are counted in bytes (255 on Linux), with room for
/// ".preview.jpeg" and " (old 2)" after it.
const STEM_BYTES: Option<usize> = if cfg!(windows) { None } else { Some(200) };

/// A file name with nothing that could leave its folder or trouble Windows (safe_name).
pub fn safe_name(name: &str) -> String {
    let name = harmless(name);
    let (stem, ending) = split_ending(&name);
    format!("{}{}", bounded(stem), ending.chars().take(12).collect::<String>())
}

/// A folder's name the same way: what stands after a dot in it is no ending.
fn folder_name(name: &str) -> String {
    bounded(&harmless(name))
}

/// The folder inside `root` that is asked for, one name after another; one that is there is used by
/// the name it has.
pub(crate) fn subfolder(root: &Path, asked: &str) -> PathBuf {
    let mut folder = root.to_path_buf();
    for part in asked.replace('\\', "/").split('/') {
        if part.trim_matches(|c| c == ' ' || c == '.').is_empty() {
            continue;
        }
        let plain = !part.contains(|c: char| "<>:\"|?*".contains(c) || c <= '\u{1f}');
        let there = plain && folder.join(part).is_dir();
        folder.push(if there { part.to_string() } else { folder_name(part) });
    }
    folder
}

fn harmless(name: &str) -> String {
    let name = basename(&name.replace('\\', "/")).to_string();
    let name: String = name.chars().map(|c| if "<>:\"/\\|?*".contains(c) || c <= '\u{1f}' { '_' } else { c }).collect();
    name.trim_matches(|c| c == ' ' || c == '.').to_string()
}

/// A stem that is no device of Windows and not too long.
fn bounded(stem: &str) -> String {
    static RESERVED: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let upper = stem.to_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&upper.as_str())
        || py::matches(RESERVED.get_or_init(|| Regex::new(r"^(COM|LPT)\d$").expect("a valid pattern")), &upper);
    let stem = if reserved { format!("_{stem}") } else { stem.to_string() };
    let mut stem: String = stem.chars().take(150).collect();
    while STEM_BYTES.is_some_and(|most| stem.len() > most) {
        stem.pop();
    }
    if stem.is_empty() { "model".into() } else { stem }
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

/// A refusal for want of a key or of accepted terms, told apart, with what the page asks the user
/// for: {"site", "why": "key" | "refused" | "access", "page": of the model, "name"}.
fn needs(trouble: Trouble, source: &Source, site: &Site, url: &str, name: &str) -> Trouble {
    let Trouble::Locked(said, status, Value::Null) = trouble else { return trouble };
    let none = site.key.is_empty();
    let (of, why, said) = match source {
        Source::Civitai(_) => ("civitai", if none { "key" } else { "refused" }, if none { said } else { CIVITAI_REFUSED.into() }),
        Source::Hub if said != crate::hf::GATED => return Trouble::Locked(said, status, Value::Null),
        Source::Hub if none => ("huggingface", "key", said),
        Source::Hub if status == 401 => ("huggingface", "refused", HUB_REFUSED.into()),
        Source::Hub => ("huggingface", "access", HUB_TERMS.into()),
        _ => return Trouble::Locked(said, status, Value::Null),
    };
    let page = if of == "huggingface" { url.split("/resolve/").next().unwrap_or_default() } else { "" };
    Trouble::Locked(said, status, json!({"site": of, "why": why, "page": page, "name": name}))
}

const CIVITAI_REFUSED: &str = "Civitai did not give this file for the key that is set: the key no longer works, or the model is not open to this account.";
const HUB_REFUSED: &str = "Hugging Face no longer accepts this token. Replace it with a new one.";
const HUB_TERMS: &str = "Your token is set, but this account has no access to the model yet: open its page on Hugging Face and accept the terms.";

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
    /// What tells a file that came by its header; none while no engine has been met.
    tells: std::sync::OnceLock<Tells>,
    /// What has the engine let go of a model that is replaced (held.rs).
    frees: std::sync::OnceLock<crate::held::LetGo>,
}

/// What a model file is: asked with its path and the kind it was taken for.
#[derive(Default, Debug)]
pub struct Told {
    /// The kind it is, and the folder of that kind, where they differ from what it was taken for.
    pub belongs: Option<(String, PathBuf)>,
    /// The name of a family that does not run here, "" where that is not known.
    pub unfit: String,
}
pub type Tells = Box<dyn Fn(PathBuf, String) -> std::pin::Pin<Box<dyn std::future::Future<Output = Told> + Send>> + Send + Sync>;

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

/// Where what came of a file lies until it is whole.
pub(crate) fn part_of(target: &str) -> PathBuf {
    PathBuf::from(format!("{target}.part"))
}

/// What tells that a part and the rest of a file are of one file; "" when nothing does.
fn origin(source: &Source, url: &str, sha: &str, size: Option<u64>) -> String {
    static COMMIT: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    if !sha.is_empty() {
        return sha.to_string();
    }
    let commit = COMMIT.get_or_init(|| Regex::new(r"/resolve/[0-9a-f]{40}/").expect("a valid pattern"));
    match size {
        Some(size) if *source == Source::Hub && commit.is_match(url) => format!("{size} {url}"),
        _ => String::new(),
    }
}

static BEGINNING: Mutex<()> = Mutex::new(());

/// An error while it cannot be read: then it is not written either.
fn begun(data: &Path) -> std::io::Result<Map<String, Value>> {
    Ok(py::read_kept(&data.join(BEGUN))?.and_then(|kept| kept.as_object().cloned()).unwrap_or_default())
}

/// What the part of this file was begun for, and the sha256 the site named for it.
fn begun_for(data: &Path, target: &str) -> Option<(String, String)> {
    let said = begun(data).ok()?.into_iter().find(|(one, _)| same_place(one, target))?.1;
    Some((text_or(said.get("of")), text_or(said.get("sha256"))))
}

/// Keep what a part is begun for, or with None forget it; with it all whose part is gone.
pub(crate) fn begin(data: &Path, target: &str, what: Option<(&str, &str)>) {
    let _one = BEGINNING.lock().unwrap_or_else(PoisonError::into_inner);
    let Ok(was) = begun(data) else { return };
    let mut now = was.clone();
    // One on a disk that is not there now is not gone.
    now.retain(|one, _| !same_place(one, target) && (part_of(one).is_file() || !Path::new(one).parent().is_some_and(Path::is_dir)));
    if let Some((of, sha)) = what {
        now.insert(target.into(), json!({"of": of, "sha256": sha}));
    }
    if now != was {
        // Not written: a part with a sha256 is gone on from all the same, another starts over.
        if let Err(why) = py::write_whole(&data.join(BEGUN), &Value::Object(now).to_string()) {
            eprintln!("What the downloads were begun for was not written: {why}");
        }
    }
}

/// How much of this file came before and can be gone on from.
pub(crate) fn came_before(data: &Path, target: &str, source: &Source, url: &str, sha: &str, size: Option<u64>) -> u64 {
    let origin = origin(source, url, sha, size);
    let length = std::fs::metadata(part_of(target)).map_or(0, |about| if about.is_file() { about.len() } else { 0 });
    let ours = match begun_for(data, target) {
        Some((of, _)) => of == origin,
        // From before this was written down: the sha256 tells at the end.
        None => !sha.is_empty(),
    };
    // With no sha256 to catch it, one that is too long is not of this file.
    if origin.is_empty() || !ours || (sha.is_empty() && size.is_some_and(|size| length > size)) { 0 } else { length }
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
        Downloads { data: data.to_path_buf(), state: Mutex::new(Jobs::default()), tells: std::sync::OnceLock::new(), frees: std::sync::OnceLock::new() }
    }

    /// Who is asked what a file is (lib.rs: the engine). The first one given stays.
    pub fn told_by(&self, tells: Tells) {
        let _ = self.tells.set(tells);
    }

    /// What lets go of a model before it is replaced. The first one given stays.
    pub fn freed_by(&self, frees: crate::held::LetGo) {
        let _ = self.frees.set(frees);
    }

    /// A model that came is told by its header: one of another kind goes to the folder of that kind,
    /// never over a file, and one that will not run is named. Gives where it is and its kind.
    async fn placed(&self, id: &str, target: PathBuf, kind: &str) -> (PathBuf, String) {
        let stays = (target.clone(), kind.to_string());
        let Some(tells) = self.tells.get().filter(|_| SORTED.contains(&kind)) else { return stays };
        let told = tells(target.clone(), kind.to_string()).await;
        if !told.unfit.is_empty() {
            self.set(id, |job| {
                job.insert("unfit".into(), json!(told.unfit));
            });
        }
        let Some((belongs, folder)) = told.belongs else { return stays };
        let Some(there) = target.file_name().map(|name| folder.join(name)) else { return stays };
        let moved = tokio::task::block_in_place(|| {
            std::fs::create_dir_all(&folder).is_ok() && !there.exists() && std::fs::rename(&target, &there).is_ok()
        });
        if !moved {
            return stays;
        }
        self.set(id, |job| {
            job.insert("takenFor".into(), json!(kind));
            job.insert("kind".into(), json!(belongs));
            job.insert("folder".into(), json!(folder.to_string_lossy()));
            job.insert("path".into(), json!(there.to_string_lossy()));
        });
        (there, belongs)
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
        let mut all: Vec<Map<String, Value>> = self.state().jobs.iter().map(|job| job.shown.clone()).collect();
        for shown in all.iter_mut().filter(|shown| shown["state"] == json!("done")) {
            // It may have been deleted or moved since.
            let here = shown["path"].as_str().is_some_and(|path| Path::new(path).is_file());
            shown.insert("here".into(), json!(here));
        }
        all.into_iter().map(Value::Object).collect()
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

    /// Whether the disk has room for a file, with what is on its way to it already.
    fn room_for(&self, wanted: &Wanted) -> Done<()> {
        let Some(size) = wanted.size.or(wanted.shown["size"].as_u64()) else { return Ok(()) };
        let folder = Path::new(&wanted.target).parent().unwrap_or(Path::new(""));
        let Some(free) = crate::storage::free_space(folder) else { return Ok(()) };
        let disk = crate::kits::disk_of(folder);
        let coming: u64 = self.coming().iter().filter(|(one, _)| crate::kits::disk_of(Path::new(one).parent().unwrap_or(Path::new(""))) == disk).map(|(_, left)| left).sum();
        let came = came_before(&self.data, &wanted.target, &wanted.source, &wanted.url, &wanted.sha, wanted.size);
        let need = size.saturating_sub(came).saturating_add(coming);
        if need > free {
            return Err(Trouble::Bad(crate::kits::no_room(folder, need, free)));
        }
        Ok(())
    }

    /// A single file put in the line, if there is room for it. (A set is counted as a whole, kits.rs.)
    pub async fn ask_for(self: &Arc<Self>, wanted: Wanted) -> Done<Value> {
        self.free_for(&wanted)?;
        self.room_for(&wanted)?;
        let name = wanted.shown.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        self.given(vec![(name, wanted.url.clone(), wanted.source.clone())]).await?;
        self.enqueue(wanted)
    }

    /// Every file of a request asked for before the first byte of any: one that wants a key, or terms
    /// accepted, is said at once, not when the files before it are here. A site that does not answer
    /// now is left to the download itself, which tries again. Each with the name it is told by.
    pub(crate) async fn given(&self, files: Vec<(String, String, Source)>) -> Done<()> {
        let mut asked = tokio::task::JoinSet::new();
        for (at, (name, url, source)) in files.into_iter().enumerate() {
            let site = source.site(&self.data);
            asked.spawn(async move {
                let answer = civitai::gives(&url, &site, WAIT_FIRST).await;
                (at, answer.map_err(|trouble| needs(trouble, &source, &site, &url, &name)))
            });
        }
        let mut refused: Option<(usize, Trouble)> = None;
        while let Some(done) = asked.join_next().await {
            if let Ok((at, Err(trouble @ (Trouble::Locked(..) | Trouble::Remote(_))))) = done {
                if refused.as_ref().is_none_or(|(before, _)| at < *before) {
                    refused = Some((at, trouble));
                }
            }
        }
        refused.map_or(Ok(()), |(_, trouble)| Err(trouble))
    }

    /// The data folder.
    pub fn data(&self) -> &Path {
        &self.data
    }

    /// A download asked for: the version's file, refused at once where it cannot be (add).
    /// With `sha256` (a recipe's file) it is the version's file of that hash and no other, and it is
    /// put beside another file of its name under a free one: a recipe finds it by the hash.
    pub async fn add(self: &Arc<Self>, facts: &Value, version_id: &str, file_id: Option<&str>, asked: &str, replaces: Option<Replaces>, sha256: Option<&str>) -> Done<Value> {
        let refuse = |why: String| Err(Trouble::Bad(why));
        let civitai = Civitai::new(&self.data);
        let version = civitai.version(version_id).await?;
        let Value::String(mut kind) = version["kind"].clone() else {
            return refuse("Civitai does not say what kind of model this is, so where it goes is not known.".into());
        };
        let files = version["files"].as_array().cloned().unwrap_or_default();
        // 0 is no file's id: the main one (Updates).
        let wanted = file_id.map(number_of).filter(|id| !same(id, &json!(0)));
        let file = if let Some(sha) = sha256 {
            let Some(file) = files.iter().find(|one| one["sha256"] == json!(sha)) else {
                return refuse("Civitai no longer has the file of this recipe under that version.".into());
            };
            file
        } else if let Some(id) = wanted {
            // The one that was asked for, whatever it is, and never another in its place.
            let Some(file) = files.iter().find(|one| same(&one["id"], &id)) else {
                return refuse("Civitai no longer has this file under that version.".into());
            };
            file
        } else {
            let models: Vec<&Value> = files.iter().filter(|one| one["type"] == json!("Model")).collect();
            let files = if models.is_empty() { files.iter().collect() } else { models };
            let Some(file) = files.iter().find(|one| one["primary"] == json!(true)).or(files.first()).copied() else {
                return refuse("This version has no file to download.".into());
            };
            file
        };
        // A VAE offered with a checkpoint goes where a VAE is looked for.
        if let Some(own) = file["kind"].as_str() {
            kind = own.into();
        }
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
            None => models::download_folder(facts, self.data(), &kind),
        };
        let Some(folder) = folder else { return refuse(format!("The engine has no folder for {kind}.")) };
        let asked = if replaces.is_some() || kind == civitai::OTHER { "" } else { asked };
        let folder = subfolder(&folder, asked);
        // Whatever its folder, it would be no model of the kind the user has there.
        if replaces.as_ref().is_some_and(|old| old.said["kind"] != json!(kind)) {
            return refuse("This is another kind of model: it cannot take the place of the one that is here.".into());
        }
        let mut name = safe_name(file["name"].as_str().unwrap_or(""));
        if sha256.is_some() && replaces.is_none() {
            name = self.free_name(&folder, &name, sha256);
        }
        let target = folder.join(&name).to_string_lossy().into_owned();
        let sha = text_or(file.get("sha256"));
        let shown = json!({"id": crate::new_id(), "state": "waiting", "error": "", "version": version["id"], "model": version["model"],
                           "name": if truthy(version.get("modelName")) { version["modelName"].clone() } else { version["name"].clone() },
                           "file": name, "kind": kind, "folder": folder.to_string_lossy(), "size": file["size"], "done": 0, "path": ""});
        let Value::Object(mut shown) = shown else { unreachable!("a JSON object") };
        // How `Try again` asks for the same.
        shown.insert("again".into(), json!({"file": file["id"], "folder": asked}));
        if let Some(sha) = sha256 {
            shown.insert("sha256".into(), json!(sha));
        }
        if let Some(old) = &replaces {
            shown.insert("replaces".into(), old.said.clone());
        }
        self.ask_for(Wanted { shown, target, url, sha, size: None, source: Source::Civitai(version), replaces }).await
    }

    /// `name`, or `name_2` and so on, that no file of the folder has and no job brings; the one
    /// that a job for the very same file brings, so that it is not fetched twice.
    fn free_name(&self, folder: &Path, name: &str, sha256: Option<&str>) -> String {
        let (stem, ending) = name.rsplit_once('.').map_or((name, String::new()), |(stem, ending)| (stem, format!(".{ending}")));
        let names = std::iter::once(name.to_string()).chain((2..1000).map(|number| format!("{stem}_{number}{ending}")));
        let state = self.state();
        for one in names {
            let path = folder.join(&one);
            match state.jobs.iter().find(|job| job.live() && same_place(&job.target, &path.to_string_lossy())) {
                Some(job) if sha256.is_some_and(|sha| job.sha == sha) => return one,
                None if !path.exists() => return one,
                _ => {}
            }
        }
        name.to_string()
    }

    /// Whether a job for this file waits or runs.
    pub fn fetching(&self, target: &str) -> bool {
        self.state().jobs.iter().any(|one| same_place(&one.target, target) && (one.shown["state"] == json!("waiting") || one.shown["state"] == json!("running")))
    }

    /// Refused when the file is there already or a job is fetching it.
    fn free_for(&self, wanted: &Wanted) -> Done<()> {
        Self::free_among(&self.state(), wanted)
    }

    fn free_among(state: &Jobs, wanted: &Wanted) -> Done<()> {
        let busy = state.jobs.iter().any(|one| one.live() && same_place(&one.target, &wanted.target));
        let own = wanted.replaces.as_ref().is_some_and(|old| same_place(&old.path.to_string_lossy(), &wanted.target));
        if (Path::new(&wanted.target).exists() && !own) || busy {
            let name = wanted.shown.get("file").and_then(Value::as_str).unwrap_or("The file");
            return Err(Trouble::Bad(format!("The folder has {name} already; NyxDiffusion does not write over a file.")));
        }
        Ok(())
    }

    /// A file put in the line, unless it is there already or a job is fetching it.
    pub fn enqueue(self: &Arc<Self>, wanted: Wanted) -> Done<Value> {
        let start = {
            let mut state = self.state();
            Self::free_among(&state, &wanted)?;
            let Wanted { shown, target, url, sha, size, source, replaces } = wanted;
            let answer = shown.clone();
            state.jobs.push(Job { shown, target, url, sha, size, source, replaces, stop: false, keep: false });
            let free = state.working < SLOTS;
            if free {
                state.working += 1;
            }
            (free, answer)
        };
        if start.0 {
            let downloads = Arc::clone(self);
            tokio::spawn(async move { downloads.work().await });
        }
        Ok(Value::Object(start.1))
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
        let place = target.to_string_lossy().into_owned();
        let part = part_of(&place);
        if let Source::Cuts(cuts) = source {
            return self.joined(id, cuts, &site, &target, &part).await;
        }
        let origin = origin(source, &url, sha, size);
        let listed = size;
        // One that cannot be read or written on now may be later: it stays.
        let unwritable = |error: std::io::Error| Ended::Broke(unwritten(error));
        let came = async {
            std::fs::create_dir_all(&folder).map_err(|error| Ended::Failed(unwritten(error)))?;
            // What an earlier download of this file left, when it can be told that it and the rest
            // make the file.
            let kept = came_before(&self.data, &place, source, &url, sha, size) > 0;
            // The sha256 the site itself names, for a file that has none in the list.
            let mut named = if kept && sha.is_empty() { begun_for(&self.data, &place).map(|(_, named)| named).unwrap_or_default() } else { String::new() };
            let (mut digest, mut written) = if kept {
                tokio::task::block_in_place(|| hashed(&part)).map_err(unwritable)?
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
            .map_err(unwritable)?;
            if !origin.is_empty() {
                begin(&self.data, &place, Some((&origin, &named)));
            }
            let set_done = |done: u64| {
                self.set(id, |job| {
                    job.insert("done".into(), json!(done));
                });
            };
            if written > 0 {
                set_done(written);
                // All of it came before, and only its place could not be taken.
                let found = hex(&digest.clone().finalize());
                let whole = if sha.is_empty() { listed == Some(written) } else { found == sha };
                if whole {
                    self.set(id, |job| {
                        job.insert("size".into(), json!(written));
                    });
                    return Ok((found, written, named));
                }
            }
            let mut breaks = 0;
            let mut anew = false;
            let first = if shown["kind"] == json!("kit") { WAIT_FIRST } else { WAIT };
            loop {
                if self.stopped(id) {
                    return Err(Ended::Stopped);
                }
                let answer = civitai::open_at(url.clone(), None, &site, first, written).await;
                let answer = answer.map_err(|trouble| needs(trouble, source, &site, &url, shown["name"].as_str().unwrap_or("")));
                if let Err(Trouble::Locked(_, _, needs @ Value::Object(_))) = &answer {
                    self.set(id, |job| {
                        job.insert("needs".into(), needs.clone());
                    });
                }
                let answer = match answer {
                    Ok(answer) => answer,
                    Err(Trouble::NoRest(_)) if written > 0 && !anew => {
                        // The site has no rest of what was left (416: the file changed): once,
                        // from the start.
                        anew = true;
                        start_over(&mut out).map_err(unwritable)?;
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
                if *source == Source::Hub && sha.is_empty() && !origin.is_empty() {
                    let said = answer.headers().get(civitai::NAMED).and_then(|value| value.to_str().ok()).map(|value| value.trim_matches('"').to_ascii_lowercase());
                    if let Some(said) = said.filter(|one| one.len() == 64 && one.bytes().all(|byte| byte.is_ascii_hexdigit()) && *one != named) {
                        begin(&self.data, &place, Some((&origin, &said)));
                        named = said;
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
                    start_over(&mut out).map_err(unwritable)?;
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
                    tokio::task::block_in_place(|| out.write_all(&data)).map_err(unwritable)?;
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
            Ok((hex(&digest.finalize()), written, named))
        };
        let kept = async {
            let (found, written, named) = came.await?;
            if !sha.is_empty() && found != sha && *source == Source::Mirror {
                return Err(Ended::Failed(other_file(&said)));
            }
            if (!sha.is_empty() && found != sha) || (!named.is_empty() && found != named) {
                return Err(Ended::Failed(format!("The downloaded file differs from the one {said} lists (its sha256 differs); it was not saved.")));
            }
            if sha.is_empty() && size.is_some_and(|size| size != written) {
                return Err(Ended::Failed(format!("The download is not the size {said} lists; it was not saved.")));
            }
            // The one it takes the place of steps aside first where the two have one name, or one but for
            // the ending: the words and the picture beside them would be the same files.
            let mut old = Vec::new();
            let stem = |path: &str| split_ending(path).0.to_string();
            if let Some(one) = replaces.as_ref().filter(|one| one.path.is_file() && same_place(&stem(&one.path.to_string_lossy()), &stem(&place))) {
                old = tokio::task::block_in_place(|| aside(&one.path)).map_err(|held| {
                    if origin.is_empty() {
                        return Ended::Failed(in_use(&held, &[]));
                    }
                    Ended::Kept(format!("Another program holds the old version: {}. The new one is kept: close that program and try again.", held.display()))
                })?;
            }
            if target.exists() {
                back(&old);
                return Err(Ended::Failed(format!("{name} appeared while it was downloading; NyxDiffusion does not write over a file.")));
            }
            std::fs::rename(&part, &target).map_err(|error| {
                // As it was: the next try finds the old one where it looks for it.
                back(&old);
                Ended::Kept(unwritten(error))
            })?;
            Ok((found, old))
        };
        let there = || std::fs::metadata(&part).is_ok_and(|about| about.len() > 0);
        let (found, old) = match kept.await {
            Ok(found) => found,
            Err(Ended::Broke(why)) if !origin.is_empty() && there() => return Err(Ended::Broke(format!("{why} {KEPT}"))),
            Err(Ended::Kept(why)) if !origin.is_empty() => return Err(Ended::Kept(why)),
            Err(Ended::Stopped) if !origin.is_empty() && self.keeps(id) => return Err(Ended::Stopped),
            Err(ended) => {
                if part.exists() {
                    let _ = std::fs::remove_file(&part);
                }
                begin(&self.data, &place, None);
                return Err(ended);
            }
        };
        if !origin.is_empty() {
            begin(&self.data, &place, None);
        }
        self.set(id, |job| {
            job.insert("path".into(), json!(target.to_string_lossy()));
        });
        let (target, kind) = self.placed(id, target, shown["kind"].as_str().unwrap_or("")).await;
        let Source::Civitai(version) = source else { return Ok(()) };
        // One of a listed kind keeps its words and its picture in the folder it went to as well.
        if !models::KINDS.contains(&kind.as_str()) && !shown["kind"].as_str().is_some_and(|kind| models::KINDS.contains(&kind)) {
            return Ok(());
        }
        // The old one goes with its words and picture before the new one's come: theirs may be the
        // same names. One that is held is said once the new one is whole.
        let mut held = Ok(());
        if let Some(replaced) = replaces {
            (replaced.after)(&target, &found);
            let away = if old.is_empty() { own_beside(&replaced.path) } else { old.into_iter().map(|(_, now)| now).collect() };
            // The place it had is the one the engine knows it by.
            let files: Vec<PathBuf> = std::iter::once(replaced.path.clone()).chain(away.first().cloned()).collect();
            let own = tokio::task::block_in_place(|| self.frees.get().map_or_else(Vec::new, |free| free(&files)));
            match put_away(&away) {
                Ok(true) => (),
                Ok(false) => self.set(id, |job| {
                    job.insert("stayed".into(), json!(away[0].to_string_lossy()));
                }),
                Err(path) => held = Err((path, own)),
            }
        }
        let stem = target.with_file_name(split_ending(name).0).to_string_lossy().into_owned();
        let side = PathBuf::from(format!("{stem}.json"));
        if !side.exists() {
            let text = sidecar_text(version, &found.to_uppercase());
            std::fs::write(&side, text).map_err(|error| Ended::Failed(unwritten(error)))?;
        }
        preview(version, &stem).await;
        held.map_err(|(held, own)| Ended::Failed(in_use(&held, &own)))
    }
}

fn other_file(said: &str) -> String {
    format!("The file from {said} is not the published one (its sha256 differs); it was not saved.")
}

/// Whether two paths are one file: on Windows the case of the letters does not matter.
pub(crate) fn same_place(one: &str, other: &str) -> bool {
    one == other || (cfg!(windows) && one.to_lowercase() == other.to_lowercase())
}

fn in_use(held: &Path, own: &[u32]) -> String {
    let by = crate::held::holders(&[held.to_path_buf()], own);
    if !by.is_empty() {
        return format!("The old version could not be removed: {} is held by {}.", held.display(), by.join(", "));
    }
    format!("The old version could not be removed, another program holds it: {}.", held.display())
}

/// A model that is here with its sidecar and preview, the model first. What another model of the same
/// name (`look.ckpt` beside `look.safetensors`) has beside it too is not its own.
pub(crate) fn own_beside(path: &Path) -> Vec<PathBuf> {
    let same_stem = |one: &Path| one.file_stem().zip(path.file_stem()).is_some_and(|(one, own)| same_place(&one.to_string_lossy(), &own.to_string_lossy()));
    let around = path.parent().and_then(|folder| std::fs::read_dir(folder).ok()).into_iter().flatten().flatten().map(|entry| entry.path());
    let shared = around.into_iter().any(|one| same_stem(&one) && models::is_model(&one.to_string_lossy()) && !same_place(&one.to_string_lossy(), &path.to_string_lossy()));
    let mut all = models::beside(path);
    all.retain(|one| one == path || !shared);
    all
}

/// A model that was replaced, and what is its own beside it, into the bin. False: there is no bin that
/// takes it, and it stays, for what goes to the bin can be had back. The model goes first: while a
/// program holds it, what lies beside it stays too, and it is given back.
fn put_away(all: &[PathBuf]) -> Result<bool, PathBuf> {
    tokio::task::block_in_place(|| {
        let Some((model, rest)) = all.split_first() else { return Ok(true) };
        if !crate::recycle::takes(std::slice::from_ref(model)) {
            return Ok(false);
        }
        if let Some(held) = crate::held::delete(std::slice::from_ref(model), true).pop() {
            return Err(held);
        }
        crate::recycle::delete(rest, true);
        Ok(true)
    })
}

/// A model and what is its own beside it, renamed out of the way of a new one: each with its new
/// place, the model first. The path of one that is held, and nothing is renamed.
fn aside(path: &Path) -> Result<Vec<(PathBuf, PathBuf)>, PathBuf> {
    let all = own_beside(path);
    let stem = split_ending(&path.to_string_lossy()).0.to_string();
    let moved = |number: usize| -> Vec<(PathBuf, PathBuf)> {
        let word = if number == 1 { " (old)".to_string() } else { format!(" (old {number})") };
        all.iter().map(|one| (one.clone(), PathBuf::from(format!("{stem}{word}{}", &one.to_string_lossy()[stem.len()..])))).collect()
    };
    let pairs = (1..).map(moved).find(|pairs| pairs.iter().all(|(_, to)| !to.exists())).unwrap_or_default();
    for (at, (from, to)) in pairs.iter().enumerate() {
        if std::fs::rename(from, to).is_err() {
            back(&pairs[..at]);
            return Err(from.clone());
        }
    }
    Ok(pairs)
}

fn back(pairs: &[(PathBuf, PathBuf)]) {
    for (from, to) in pairs {
        if let Err(why) = std::fs::rename(to, from) {
            eprintln!("{} was not put back: {why}", to.display());
        }
    }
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

    /// [MODEL-054] A folder's name is not cut at a dot; one that is there is used as it is.
    #[test]
    fn folders_that_are_asked_for() {
        let root = std::env::temp_dir().join(format!("nyxd-folders-{}", crate::new_id()));
        let there = format!("v0.1 {}", "long ".repeat(35).trim_end());
        std::fs::create_dir_all(root.join(&there)).unwrap();
        for (asked, want) in [("Flux.1 dev characters", "Flux.1 dev characters"), ("a\\b.c d e f g h i j k", "a/b.c d e f g h i j k"), ("../ . /x", "x"), ("C:/abs", "model/abs"),
                              ("con/LPT1.x", "_con/LPT1.x"), ("", ""), (there.as_str(), there.as_str()), ("a?b.", "a_b")] {
            let want = want.split('/').filter(|part| !part.is_empty()).fold(root.clone(), |to, part| to.join(part));
            assert_eq!(subfolder(&root, asked), want, "{asked:?}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Names are counted in bytes on Linux: 150 Cyrillic letters are 300.
    #[cfg(not(windows))]
    #[test]
    fn a_long_name_fits_where_bytes_are_counted() {
        assert!(safe_name(&format!("{}.safetensors", "\u{436}".repeat(150))).len() <= 212);
    }

    /// What tells that a rest is of the same file: a sha256, or an address of one commit with a size.
    #[test]
    fn what_a_part_is_begun_for() {
        let commit = format!("https://huggingface.co/a/b/resolve/{}/x.safetensors", "0a".repeat(20));
        assert_eq!(origin(&Source::Hub, &commit, "", Some(5)), format!("5 {commit}"));
        assert_eq!(origin(&Source::Hub, &commit, "ab", Some(5)), "ab");
        assert_eq!(origin(&Source::Hub, "https://huggingface.co/a/b/resolve/main/x.safetensors", "", Some(5)), "");
        assert_eq!(origin(&Source::Hub, &commit, "", None), "");
        assert_eq!(origin(&Source::Mirror, &commit, "", Some(5)), "");
        assert_eq!(origin(&Source::Web("PyPI"), &commit, "", Some(5)), "");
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
