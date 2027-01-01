//! The models the optional tools need (DDColor for Fix's colouring, LivePortrait, SAM, the text
//! detectors and the rest) and the few offered to one who has no model yet, fetched by one button: GET /kits lists them with what is here,
//! POST /kits/install {"id"} puts the files that are missing into the download line
//! (downloads.rs), POST /kits/folder {"id"} opens the folder they go to, POST /kits/check {"id"}
//! compares the files that are here with their sha256, POST /kits/remove {"id", "paths"} deletes
//! those of them that are the set's alone, POST /kits/mend {"id"} the broken ones, to be fetched anew.
//!
//! kits.json names every file: its repository on Hugging Face at a fixed revision, its folder (a
//! kind of the host's facts, "kitFolders", and a folder of its own in it), its size and sha256.
//! The licence of each is named, with a link to its text (`license_url`) where it is no common one;
//! a file whose page asks for an account is fetched with the user's own token. A file counts as here by its
//! name, or, a large one, by its size under another name; so does a file of a size in `also`,
//! another precision or another published build of the same model. A model whose size others have too
//! bears `middle`, by which one under another name is told. A speech engine with code of its
//! own also has the Python packages it lacks here (nyxdiffusion/speech_apart.py): wheels of PyPI and
//! the library of audio.cpp from its releases on GitHub, by their `url`, one built for a system with
//! that system as `os`. NYXD_KITS names another list (tests).
//!
//! Several sets are asked for at once by {"ids"}: POST /kits/plan counts them first, a file two of
//! them share once, what is here left out, against the room on each disk they go to. Which sets were
//! asked for and are not whole yet is kept in kits-wanted.json of the data folder, so that after a
//! stop, a failure or a new start the rest can be asked for again; nothing goes on by itself.
//! POST /kits/stop {"ids"} stops them and keeps what came, POST /kits/forget {"ids"} gives them up
//! with it. A file another wanted set needs too is left to that one.
//!
//! What a model is made of and works at (`facts`) is taken from its own page or from what was
//! measured with this program, never guessed; a fact that is not known is left out.
//!
//! A set whose Hub files are all on ModelScope too, byte for byte, bears `mirror`: {"from":
//! "modelscope"} fetches them there. Only when asked: the program never turns to it by itself. Its
//! files are held to the sha256 of kits.json, so that site vouches for nothing. NYXD_MODELSCOPE
//! changes its address (tests).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use axum::http::Uri;
use serde::{Deserialize, Serialize};
use sha2::Digest;
use serde_json::{json, Map, Value};

use crate::civitai::{text_or, Site, Trouble};
use crate::downloads::{came_before, part_of, same_place, Downloads, Source, Wanted};
use crate::held::{self, LetGo};
use crate::shelf::Shelf;
use crate::{hf, models, py, recycle, storage};

const LIST: &str = include_str!("kits.json");
pub const LIST_ENV: &str = "NYXD_KITS";
const MODELSCOPE: &str = "https://modelscope.cn";
const MODELSCOPE_ENV: &str = "NYXD_MODELSCOPE";
/// How a request names it.
const FROM_MODELSCOPE: &str = "modelscope";
/// Where the sets that were asked for are kept until they are whole.
const WANTED: &str = "kits-wanted.json";
/// A file at least this large is known by its size under any name.
const TELLING: u64 = 1_000_000;
/// How much of a file `middle` is the sha256 of.
const MIDDLE: usize = 65_536;
/// Where the files of releases on GitHub are.
const RELEASES: &str = "https://github.com/";
/// How deep under its folder a file is looked for, and how many files at most.
const DEPTH: usize = 3;
const MOST: usize = 20_000;

#[derive(Deserialize, Clone, Debug)]
pub struct KitFile {
    #[serde(default)]
    repo: String,
    #[serde(default)]
    rev: String,
    /// Where it is when it is no file of Hugging Face: a package's own address on PyPI or among the releases on GitHub.
    #[serde(default)]
    url: String,
    /// The system it is for (std::env::consts::OS), where it is not for all.
    #[serde(default)]
    os: String,
    path: String,
    folder: String,
    size: u64,
    #[serde(default)]
    sha256: String,
    /// The sizes of other files that do as well: the same model in another precision.
    #[serde(default)]
    also: Vec<u64>,
    /// The sha256 of MIDDLE bytes from its half on, for a model whose size is that of others too (all
    /// that is trained from one model): a file of the size under another name is it only with these.
    #[serde(default)]
    middle: String,
    /// Its name on disk, where it is not the repository's.
    #[serde(default)]
    name: Option<String>,
}

/// What is said of a generative model before it is fetched.
#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Facts {
    architecture: String,
    /// The sizes it works at, the usual one first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sizes: Vec<String>,
    /// What the LoRAs that fit it are made for.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    loras: String,
    /// A prompt as its page writes one.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    example: String,
    /// The page of the model, by whoever made it.
    card: String,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Kit {
    id: String,
    name: String,
    license: String,
    /// Where its text is, for one that is not known by its name.
    #[serde(default)]
    license_url: String,
    /// The gigabytes of video memory it asks for, where that is known.
    #[serde(default)]
    memory: u64,
    /// The gigabytes of the computer's own memory it asks for, where that is more than any computer has.
    #[serde(default)]
    ram: u64,
    /// Whether the Hub gives its files only to an account that accepted the licence on the model's
    /// page. It lists no sha256 of such files to a stranger: theirs are in kits.json from the publisher's own ModelScope.
    #[serde(default)]
    gated: bool,
    /// Whether every file of it that is on the Hub is on ModelScope too.
    #[serde(default)]
    mirror: bool,
    #[serde(default)]
    facts: Option<Facts>,
    files: Vec<KitFile>,
}

fn modelscope() -> String {
    std::env::var(MODELSCOPE_ENV).ok().filter(|given| !given.is_empty()).unwrap_or_else(|| MODELSCOPE.into()).trim_end_matches('/').to_string()
}

/// ModelScope as a file is asked of it: with no key, and led on only to its own stores.
pub(crate) fn mirror() -> Site {
    Site { leads: Some(own_store), ..Site::web("ModelScope") }
}

fn own_store(uri: &Uri) -> bool {
    let own = uri.host().is_some_and(|host| host == "modelscope.cn" || host.ends_with(".modelscope.cn"));
    if own && uri.scheme_str() == Some("https") && uri.port().is_none() {
        return true;
    }
    // The address set in its place (tests), and nothing beside it.
    let set = modelscope();
    set != MODELSCOPE && set.parse::<Uri>().is_ok_and(|one| one.authority() == uri.authority() && one.scheme() == uri.scheme())
}

impl KitFile {
    fn name(&self) -> &str {
        self.name.as_deref().unwrap_or_else(|| self.path.rsplit('/').next().unwrap_or(&self.path))
    }

    /// The host's folders for it, the one downloads go to first.
    fn folders(&self, facts: &Value) -> Vec<PathBuf> {
        let (kind, own) = self.folder.split_once('/').unwrap_or((&self.folder, ""));
        let listed = facts.get("kitFolders").and_then(|folders| folders.get(kind)).and_then(Value::as_array);
        listed.into_iter().flatten().filter_map(Value::as_str).filter(|folder| !folder.is_empty())
            .map(|folder| if own.is_empty() { PathBuf::from(folder) } else { Path::new(folder).join(own) })
            .collect()
    }

    /// Where it is on disk, if it is.
    fn found(&self, facts: &Value) -> Option<PathBuf> {
        let whole = |path: &Path| std::fs::metadata(path).is_ok_and(|about| about.is_file() && about.len() == self.size);
        let folders = self.folders(facts);
        if let Some(path) = folders.iter().map(|folder| folder.join(self.name())).find(|path| whole(path) && !passed(path)) {
            return Some(path);
        }
        if self.size < TELLING {
            return None;
        }
        let sizes: Vec<u64> = std::iter::once(self.size).chain(self.also.iter().copied()).collect();
        folders.iter().find_map(|folder| same_size(folder, &sizes, &|path| self.middle.is_empty() || middle_of(path).is_some_and(|one| one == self.middle)))
    }

    /// Whether a file found for it lies in a folder of another program: one added in Settings, or any
    /// but the folder of models the downloads go to, the program's own and the library's. The sets
    /// use such a file and never delete it.
    fn theirs(&self, path: &Path, facts: &Value, places: &Places) -> bool {
        let own = self.folders(facts).into_iter().next().into_iter().chain(models::main_folder(facts));
        places.others.iter().any(|folder| models::lies_in(path, folder)) || (!own.into_iter().any(|folder| models::lies_in(path, &folder)) && storage::outside(places.root, places.data, path))
    }

    /// Whether a file found for it bears its own name, as one fetched for the set does.
    fn named(&self, path: &Path) -> bool {
        path.file_name().is_some_and(|name| name == self.name()) && std::fs::metadata(path).is_ok_and(|about| about.len() == self.size)
    }

    /// How a file found for it compares with the one published: "whole", "broken", or "own" for one
    /// that is the person's (another name, another build) and nothing is known of. A small one with
    /// no sha256 is held to its size, which finding it did.
    fn compared(&self, path: &Path) -> std::io::Result<&'static str> {
        if !self.sha256.is_empty() {
            let same = std::fs::metadata(path)?.len() == self.size && format!("{:x}", crate::downloads::hashed(path)?.0.finalize()) == self.sha256;
            return Ok(if same { "whole" } else if self.named(path) { "broken" } else { "own" });
        }
        Ok("whole")
    }

    fn url(&self, mirror: bool) -> String {
        if !self.url.is_empty() {
            return self.url.clone();
        }
        let path: Vec<String> = self.path.split('/').map(hf::quote).collect();
        if mirror {
            // Its commits are not the Hub's; that its newest is still our file, the sha256 tells.
            return format!("{}/models/{}/resolve/master/{}", modelscope(), self.repo, path.join("/"));
        }
        format!("{}/{}/resolve/{}/{}", hf::base(), self.repo, self.rev, path.join("/"))
    }

    /// The site it comes from, as the page's list of downloads and an error name it.
    fn site(&self, mirror: bool) -> (&'static str, Source) {
        if self.url.is_empty() && mirror {
            (FROM_MODELSCOPE, Source::Mirror)
        } else if self.url.is_empty() {
            ("huggingface", Source::Hub)
        } else if self.url.starts_with(RELEASES) {
            ("github", Source::Web("GitHub"))
        } else {
            ("pypi", Source::Web("PyPI"))
        }
    }

    /// The page that tells of it.
    fn page(&self) -> String {
        if self.url.is_empty() {
            return format!("https://huggingface.co/{}/blob/{}/{}", self.repo, self.rev, self.path);
        }
        // https://github.com/OWNER/REPO/releases/download/TAG/NAME: the page of that release.
        if let Some((project, rest)) = self.url.split_once("/releases/download/") {
            return format!("{project}/releases/tag/{}", rest.split('/').next().unwrap_or_default());
        }
        // name-version-….whl: the name with _ for -.
        format!("https://pypi.org/project/{}/", self.name().split('-').next().unwrap_or_default().replace('_', "-"))
    }
}

/// The sha256 of MIDDLE bytes from the half of a file on.
fn middle_of(path: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let half = file.metadata().ok()?.len() / 2;
    file.seek(SeekFrom::Start(half)).ok()?;
    let mut part = Vec::with_capacity(MIDDLE);
    file.take(MIDDLE as u64).read_to_end(&mut part).ok()?;
    Some(format!("{:x}", sha2::Sha256::digest(&part)))
}

/// A file of just one of these sizes under a folder that `is_it`: the same model, kept under another name.
fn same_size(folder: &Path, sizes: &[u64], is_it: &dyn Fn(&Path) -> bool) -> Option<PathBuf> {
    let mut left = vec![(folder.to_path_buf(), 0)];
    let mut seen = 0;
    while let Some((here, depth)) = left.pop() {
        for entry in std::fs::read_dir(&here).ok()?.flatten() {
            seen += 1;
            if seen > MOST {
                return None;
            }
            // Through links: a models folder may be made of them.
            let path = entry.path();
            let Ok(about) = std::fs::metadata(&path) else { continue };
            if about.is_dir() {
                if depth < DEPTH {
                    left.push((path, depth + 1));
                }
            } else if sizes.contains(&about.len()) && path.extension().is_none_or(|ending| ending != "part") && !passed(&path) && is_it(&path) {
                return Some(path);
            }
        }
    }
    None
}

impl Kit {
    /// Whether every file of it is here.
    fn ready(&self, facts: &Value) -> bool {
        self.files.iter().all(|file| file.found(facts).is_some())
    }
}

pub fn kits() -> Vec<Kit> {
    let other = std::env::var(LIST_ENV).ok().filter(|path| !path.is_empty()).and_then(|path| std::fs::read_to_string(path).ok());
    let mut all: Vec<Kit> = other.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_else(|| serde_json::from_str(LIST).expect("kits.json is a list of kits"));
    for kit in &mut all {
        kit.files.retain(|file| file.os.is_empty() || file.os == std::env::consts::OS);
    }
    all
}

/// The names of the sets that are whole and use one of these files.
pub fn whole_with(paths: &[&Path], facts: &Value) -> Vec<String> {
    kits().iter().filter(|kit| {
        let found: Vec<Option<PathBuf>> = kit.files.iter().map(|file| file.found(facts)).collect();
        found.iter().all(Option::is_some) && found.iter().flatten().any(|one| paths.iter().any(|path| same_place(&one.to_string_lossy(), &path.to_string_lossy())))
    }).map(|kit| kit.name.clone()).collect()
}

/// The other sets that are whole and use a file at this path.
fn users_of<'a>(path: &Path, kit: &Kit, all: &'a [Kit], facts: &Value) -> Vec<&'a str> {
    all.iter().filter(|other| other.id != kit.id).filter(|other| {
        let found: Vec<Option<PathBuf>> = other.files.iter().map(|file| file.found(facts)).collect();
        found.iter().all(Option::is_some) && found.iter().flatten().any(|one| one == path)
    }).map(|other| other.id.as_str()).collect()
}

fn shown(kit: &Kit, all: &[Kit], facts: &Value, places: &Places) -> Value {
    let mut missing = 0;
    let files: Vec<Value> = kit.files.iter().map(|file| {
        let found = file.found(facts);
        if found.is_none() {
            missing += file.size;
        }
        let folder = file.folders(facts).first().map(|folder| folder.to_string_lossy().into_owned()).unwrap_or_default();
        // Kept when the set is deleted: a file under a name of the person's own, or another set's too.
        let own = found.as_deref().is_some_and(|path| !file.named(path));
        let users = found.as_deref().map(|path| users_of(path, kit, all, facts)).unwrap_or_default();
        let theirs = found.as_deref().is_some_and(|path| file.theirs(path, facts, places));
        // Others may read it too: the user's own folder of models lies where the user keeps it.
        let shared = found.as_deref().is_some_and(|path| storage::outside(places.root, places.data, path));
        json!({"name": file.name(), "size": file.size, "here": found.is_some(), "folder": folder, "own": own, "users": users, "theirs": theirs, "shared": shared,
               "path": found.map(|path| path.to_string_lossy().into_owned()).unwrap_or_default(),
               "page": file.page()})
    }).collect();
    let size: u64 = kit.files.iter().map(|file| file.size).sum();
    json!({"id": kit.id, "name": kit.name, "license": kit.license, "licenseUrl": kit.license_url, "size": size, "missing": missing, "memory": kit.memory, "ram": kit.ram, "gated": kit.gated, "mirror": kit.mirror,
           "facts": kit.facts, "ready": files.iter().all(|file| file["here"] == json!(true)), "files": files})
}

/// What tells whose a file is: the program's folder, the data folder, and the folders of other
/// programs that were added.
pub struct Places<'a> {
    root: &'a Path,
    data: &'a Path,
    others: Vec<PathBuf>,
}

impl<'a> Places<'a> {
    pub fn new(root: &'a Path, data: &'a Path, facts: &Value) -> Places<'a> {
        Places { root, data, others: models::others(facts, data) }
    }
}

// ------------------------------------------------------------------ broken files of others

/// Files of other programs that were found broken: they stay where they are and count as not here, so
/// that a whole one is fetched into the main folder. Each with its size and time: a mended one counts.
const PASSED: &str = "kits-passed.json";
type Passed = Vec<(String, u64, u64)>;
static PASSED_BY: Mutex<Passed> = Mutex::new(Vec::new());

fn stamp(path: &Path) -> Option<(String, u64, u64)> {
    let about = std::fs::metadata(path).ok()?;
    let at = about.modified().ok()?.duration_since(std::time::SystemTime::UNIX_EPOCH).map_or(0, |at| at.as_secs());
    Some((path.to_string_lossy().into_owned(), about.len(), at))
}

fn passed_before(data: &Path) -> std::io::Result<Passed> {
    Ok(py::read_kept(&data.join(PASSED))?.and_then(|kept| serde_json::from_value(kept).ok()).unwrap_or_default())
}

/// Read once, when the server begins.
pub fn begin(data: &Path) {
    *PASSED_BY.lock().unwrap_or_else(PoisonError::into_inner) = passed_before(data).unwrap_or_default();
}

fn passed(path: &Path) -> bool {
    let all = PASSED_BY.lock().unwrap_or_else(PoisonError::into_inner);
    !all.is_empty() && stamp(path).is_some_and(|one| all.contains(&one))
}

fn pass(paths: &[PathBuf], data: &Path) {
    let mut all = PASSED_BY.lock().unwrap_or_else(PoisonError::into_inner);
    // One that changed or went since is no longer known.
    all.retain(|one| stamp(Path::new(&one.0)).as_ref() == Some(one));
    all.extend(paths.iter().filter_map(|path| stamp(path)));
    // With what is in the file and could not be read at the start.
    let kept = passed_before(data).and_then(|before| {
        let more: Passed = before.into_iter().filter(|one| !all.contains(one) && stamp(Path::new(&one.0)).as_ref() == Some(one)).collect();
        all.extend(more);
        py::write_whole(&data.join(PASSED), &json!(*all).to_string())
    });
    if let Err(why) = kept {
        eprintln!("The list of broken files was not written: {why}");
    }
}

// ------------------------------------------------------------------ the sets asked for

static WANTING: Mutex<()> = Mutex::new(());

/// The sets that were asked for and have not all come yet, in the order asked.
pub fn wanted(data: &Path) -> Vec<String> {
    wanted_to_change(data).unwrap_or_default()
}

/// The same for who writes it again: an error while the file cannot be read.
fn wanted_to_change(data: &Path) -> std::io::Result<Vec<String>> {
    Ok(py::read_kept(&data.join(WANTED))?.and_then(|kept| serde_json::from_value(kept).ok()).unwrap_or_default())
}

/// The list changed and kept. A list that cannot be read or written stops no download.
pub(crate) fn change_wanted(data: &Path, change: impl FnOnce(&mut Vec<String>)) {
    let _one = WANTING.lock().unwrap_or_else(PoisonError::into_inner);
    let Ok(was) = wanted_to_change(data) else { return };
    let mut now = was.clone();
    change(&mut now);
    if now != was {
        if let Err(why) = py::write_whole(&data.join(WANTED), &json!(now).to_string()) {
            eprintln!("The list of the models asked for was not written: {why}");
        }
    }
}

/// GET /kits: every kit, with what of it is here. Once all that was asked for is here, nothing is
/// wanted any more; until then those that came stay on the list, for the whole of it to be counted.
pub fn answer_list(facts: &Value, places: &Places) -> Value {
    let data = places.data;
    let kits = kits();
    let whole = |id: &String| kits.iter().find(|kit| kit.id == *id).is_none_or(|kit| kit.ready(facts));
    let asked = wanted(data);
    if !asked.is_empty() && asked.iter().all(whole) {
        change_wanted(data, |now| now.retain(|id| !asked.contains(id)));
    }
    // The room left where the first of them goes: the same disk for all but a rare set-up.
    let folder = kits.iter().flat_map(|kit| &kit.files).find_map(|file| file.folders(facts).into_iter().next());
    let free = folder.as_deref().and_then(crate::storage::free_space);
    json!({"kits": kits.iter().map(|kit| shown(kit, &kits, facts, places)).collect::<Vec<_>>(), "free": free,
           "memory": facts.get("cardMemory").and_then(Value::as_u64).unwrap_or(0), "ram": facts.get("systemMemory").and_then(Value::as_u64).unwrap_or(0)})
}

/// The files of the kits that are here, those of other programs left out, and the folder the first of
/// them goes to.
pub fn installed(facts: &Value, data: &Path) -> (Vec<PathBuf>, String) {
    let others = models::others(facts, data);
    let all = kits();
    let files = || all.iter().flat_map(|kit| &kit.files);
    let folder = files().find_map(|file| file.folders(facts).into_iter().next()).map(|folder| folder.to_string_lossy().into_owned());
    (files().filter_map(|file| file.found(facts)).filter(|path| !others.iter().any(|other| models::lies_in(path, other))).collect(), folder.unwrap_or_default())
}

fn kit_of(body: &Map<String, Value>) -> Result<Kit, (u16, Value)> {
    let id = text_or(body.get("id"));
    kits().into_iter().find(|kit| kit.id == id).ok_or_else(|| (404, json!({"error": "There is no such set of models."})))
}

/// The sets a request names, by "ids" or by the one "id", each once.
fn kits_of(body: &Map<String, Value>) -> Result<Vec<Kit>, (u16, Value)> {
    let Some(asked) = body.get("ids") else { return kit_of(body).map(|kit| vec![kit]) };
    let mut left = kits();
    let mut found: Vec<Kit> = Vec::new();
    for id in asked.as_array().into_iter().flatten() {
        let id = id.as_str().unwrap_or("");
        if found.iter().any(|kit| kit.id == id) {
            continue;
        }
        match left.iter().position(|kit| kit.id == id) {
            Some(at) => found.push(left.swap_remove(at)),
            None => return Err((404, json!({"error": "There is no such set of models."}))),
        }
    }
    if found.is_empty() {
        return Err((404, json!({"error": "There is no such set of models."})));
    }
    Ok(found)
}

/// The disk a folder is on, whether the folder is made yet or not, through links.
pub(crate) fn disk_of(folder: &Path) -> String {
    let there = folder.ancestors().find(|one| one.is_dir()).and_then(|one| std::fs::canonicalize(one).ok());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        there.and_then(|one| std::fs::metadata(one).ok()).map(|about| about.dev().to_string()).unwrap_or_default()
    }
    #[cfg(not(unix))]
    {
        there.and_then(|one| one.components().next().map(|disk| disk.as_os_str().to_string_lossy().to_lowercase())).unwrap_or_default()
    }
}

/// A disk that files go to: a folder of them there, the bytes to come, and the room left where it is told.
struct Room {
    disk: String,
    folder: PathBuf,
    need: u64,
    free: Option<u64>,
}

impl Room {
    fn short(&self) -> bool {
        self.free.is_some_and(|free| free < self.need)
    }
}

/// Several sets counted as one: a file that two of them have is one file.
#[derive(Default)]
struct Plan {
    size: u64,
    here: u64,
    /// What was not counted a second time.
    shared: u64,
    /// On its way already.
    coming: u64,
    missing: u64,
    rooms: Vec<Room>,
}

fn plan(kits: &[&Kit], downloads: &Downloads, facts: &Value) -> Plan {
    let mut plan = Plan::default();
    let mut seen: Vec<String> = Vec::new();
    let coming = downloads.coming();
    let need = |rooms: &mut Vec<Room>, folder: &Path, bytes: u64, new: bool| {
        let disk = disk_of(folder);
        match rooms.iter_mut().find(|room| room.disk == disk) {
            Some(room) => room.need += bytes,
            None if new => rooms.push(Room { disk, folder: folder.to_path_buf(), need: bytes, free: crate::storage::free_space(folder) }),
            None => (),
        }
    };
    for file in kits.iter().flat_map(|kit| &kit.files) {
        let folder = file.folders(facts).into_iter().next();
        let target = folder.as_deref().unwrap_or(Path::new("")).join(file.name()).to_string_lossy().into_owned();
        if seen.iter().any(|one| same_place(one, &target)) {
            plan.shared += file.size;
            continue;
        }
        plan.size += file.size;
        if file.found(facts).is_some() {
            plan.here += file.size;
        } else if let Some((_, left)) = coming.iter().find(|(one, _)| same_place(one, &target)) {
            plan.coming += left;
        } else {
            let came = came_before(downloads.data(), &target, &file.site(false).1, &file.url(false), &file.sha256, Some(file.size)).min(file.size);
            plan.missing += file.size - came;
            if let Some(folder) = folder {
                need(&mut plan.rooms, &folder, file.size - came, true);
            }
        }
        seen.push(target);
    }
    // What is on its way takes room on those disks too.
    for (target, left) in &coming {
        need(&mut plan.rooms, Path::new(target).parent().unwrap_or(Path::new("")), *left, false);
    }
    plan
}

/// POST /kits/plan {"ids"}: what fetching these sets together comes to.
pub fn answer_plan(downloads: &Downloads, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let kits = match kits_of(body) {
        Ok(kits) => kits,
        Err(refused) => return refused,
    };
    let plan = plan(&kits.iter().collect::<Vec<_>>(), downloads, facts);
    let rooms: Vec<Value> = plan.rooms.iter().map(|room| json!({"folder": room.folder.to_string_lossy(), "need": room.need, "free": room.free, "short": room.short()})).collect();
    (200, json!({"size": plan.size, "here": plan.here, "shared": plan.shared, "coming": plan.coming, "missing": plan.missing, "rooms": rooms}))
}

/// Gigabytes, as an error says them: what is needed rounded up, what is there rounded down.
fn gigabytes(bytes: u64, up: bool) -> String {
    let tenths = bytes as f64 / (1u64 << 30) as f64 * 10.0;
    format!("{:.1}", if up { tenths.ceil() } else { tenths.floor() } / 10.0)
}

/// What is said when files do not fit on a disk.
pub(crate) fn no_room(folder: &Path, need: u64, free: u64) -> String {
    let (need, free) = (gigabytes(need, true), gigabytes(free, false));
    format!("Not enough room on the disk of {}: {need} GB needed, {free} GB free.", folder.to_string_lossy())
}

/// The files of these sets with nobody else to want them, each with its place. `others`: the sets
/// that stay wanted; what one of them needs too is not among them, and is told to `kept`.
fn own_files(kits: &[Kit], others: &[Kit], facts: &Value, mut kept: impl FnMut(&str, &Kit)) -> Vec<String> {
    let place = |file: &KitFile| file.folders(facts).into_iter().next().map(|folder| folder.join(file.name()).to_string_lossy().into_owned());
    let mut own: Vec<String> = Vec::new();
    for target in kits.iter().flat_map(|kit| &kit.files).filter_map(place) {
        match others.iter().find(|kit| kit.files.iter().filter_map(place).any(|one| same_place(&one, &target))) {
            Some(other) => kept(&target, other),
            None if own.iter().any(|one| same_place(one, &target)) => (),
            None => own.push(target),
        }
    }
    own
}

/// The sets that are wanted beside these.
fn others_wanted(data: &Path, these: &[Kit]) -> Vec<Kit> {
    let wanted = wanted(data);
    kits().into_iter().filter(|kit| wanted.contains(&kit.id) && these.iter().all(|one| one.id != kit.id)).collect()
}

/// POST /kits/stop {"ids"}: these sets stop coming; what came stays, and they stay wanted.
pub fn answer_stop(downloads: &Downloads, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let kits = match kits_of(body) {
        Ok(kits) => kits,
        Err(refused) => return refused,
    };
    let own = own_files(&kits, &others_wanted(downloads.data(), &kits), facts, |target, other| downloads.hand_over(target, &other.id, &other.name));
    let stopped = downloads.halt(|job, target| job["kind"] == json!("kit") && own.iter().any(|one| same_place(one, target)), true);
    (200, json!({"stopped": stopped}))
}

/// POST /kits/forget {"ids"}: these sets are not wanted any more; they stop, and what came of a file
/// that is not whole goes. Whole files stay.
pub fn answer_forget(downloads: &Downloads, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let kits = match kits_of(body) {
        Ok(kits) => kits,
        Err(refused) => return refused,
    };
    let data = downloads.data();
    let was = wanted(data);
    let own = own_files(&kits, &others_wanted(data, &kits), facts, |target, other| downloads.hand_over(target, &other.id, &other.name));
    let stopped = downloads.halt(|job, target| job["kind"] == json!("kit") && own.iter().any(|one| same_place(one, target)), false);
    // One still ending takes its own part away. Only what was asked for here is ours to delete.
    let ours: Vec<&KitFile> = kits.iter().filter(|kit| was.contains(&kit.id)).flat_map(|kit| &kit.files).collect();
    for file in ours {
        let Some(folder) = file.folders(facts).into_iter().next() else { continue };
        let target = folder.join(file.name()).to_string_lossy().into_owned();
        let part = part_of(&target);
        if own.iter().any(|one| same_place(one, &target)) && !downloads.fetching(&target) && part.is_file() {
            if let Err(why) = std::fs::remove_file(&part) {
                eprintln!("{} was not deleted: {why}", part.display());
            }
        }
    }
    change_wanted(data, |now| now.retain(|id| kits.iter().all(|kit| kit.id != *id)));
    (200, json!({"stopped": stopped}))
}

/// The files of a set that are not here, each with its folder and place; or why none can be fetched.
fn lacking<'a>(kit: &'a Kit, facts: &Value) -> Result<Vec<(&'a KitFile, PathBuf, String)>, String> {
    let mut ready = Vec::new();
    for file in kit.files.iter().filter(|file| file.found(facts).is_none()) {
        let Some(folder) = file.folders(facts).into_iter().next() else {
            return Err(format!("The engine has no folder for {}.", file.name()));
        };
        let target = folder.join(file.name());
        if target.exists() {
            // Come in whole since it was looked for a moment ago.
            if file.found(facts).is_some() {
                continue;
            }
            return Err(format!("{} is there, but it is another file or not whole: move it away first.", target.to_string_lossy()));
        }
        ready.push((file, folder, target.to_string_lossy().into_owned()));
    }
    Ok(ready)
}

/// What stands in the way of a set before the first byte of any of its files: a repository that wants a
/// token or its terms accepted. Each repository is asked once; none when nothing stands there.
pub async fn locked(downloads: &Downloads, facts: &Value, body: &Map<String, Value>) -> Option<(u16, Value)> {
    if text_or(body.get("from")) == FROM_MODELSCOPE {
        return None;
    }
    let kits = kits_of(body).ok()?;
    let mut repos: Vec<&str> = Vec::new();
    let mut files = Vec::new();
    for kit in &kits {
        for (file, ..) in lacking(kit, facts).unwrap_or_default() {
            let (_, source) = file.site(false);
            if source == Source::Hub && !repos.contains(&file.repo.as_str()) {
                repos.push(&file.repo);
                files.push((kit.name.clone(), file.url(false), source));
            }
        }
    }
    downloads.given(files).await.err().map(Trouble::answer)
}

/// POST /kits/install {"id" or "ids", "from"}: the files of the sets that are not here into the
/// download line, from the Hub, or from ModelScope when `from` says so. One that is being fetched
/// already is left to it. Of several sets one that cannot be fetched is told in `refused`, and the
/// others come. With no room for them all nothing is fetched.
pub fn answer_install(downloads: &Arc<Downloads>, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let kits = match kits_of(body) {
        Ok(kits) => kits,
        Err(refused) => return refused,
    };
    let from = text_or(body.get("from"));
    let mirror = from == FROM_MODELSCOPE;
    if !(mirror || from.is_empty()) {
        return (400, json!({"error": "There is no such source of models."}));
    }
    if mirror && kits.iter().any(|kit| !kit.mirror) {
        return (400, json!({"error": "These models are not on ModelScope."}));
    }
    // All the files of a set can be put somewhere, or none of it is fetched.
    let (mut taken, mut ready, mut refused) = (Vec::new(), Vec::new(), Vec::new());
    for kit in &kits {
        match lacking(kit, facts) {
            Ok(files) => {
                taken.push(kit);
                ready.extend(files.into_iter().map(|(file, folder, target)| (kit, file, folder, target)));
            }
            Err(why) => refused.push(json!({"id": kit.id, "error": why})),
        }
    }
    if taken.is_empty() {
        return (400, json!({"error": refused[0]["error"]}));
    }
    if let Some(room) = plan(&taken, downloads, facts).rooms.iter().find(|room| room.short()) {
        return (400, json!({"error": no_room(&room.folder, room.need, room.free.unwrap_or(0))}));
    }
    // Known before the first byte: a program closed in the middle finds them again.
    change_wanted(downloads.data(), |now| {
        let all = self::kits();
        now.retain(|id| all.iter().any(|kit| kit.id == *id && !kit.ready(facts)));
        now.extend(taken.iter().filter(|kit| !kit.ready(facts)).map(|kit| kit.id.clone()).filter(|id| !now.contains(id)).collect::<Vec<_>>());
    });
    let mut jobs = Vec::new();
    for (kit, file, folder, target) in ready {
        if downloads.goes_on(&target) {
            continue;
        }
        let (site, source) = file.site(mirror);
        let shown = json!({"id": crate::new_id(), "state": "waiting", "error": "", "version": null, "model": if file.url.is_empty() { &file.repo } else { file.name() }, "name": kit.name,
                           "file": file.name(), "kind": "kit", "kit": kit.id, "folder": folder.to_string_lossy(), "size": file.size, "done": 0,
                           "path": "", "source": site, "remote": file.path});
        let Value::Object(mut shown) = shown else { unreachable!("a JSON object") };
        if mirror {
            // How `Try again` asks for the rest of the set, whatever site this file is from.
            shown.insert("from".into(), json!(from));
        }
        let wanted = Wanted { shown, target, url: file.url(mirror), sha: file.sha256.clone(), size: Some(file.size), source, replaces: None };
        match downloads.enqueue(wanted) {
            Ok(job) => jobs.push(job),
            Err(Trouble::Bad(_)) => continue, // fetched or asked for in this very moment
            Err(trouble) => return trouble.answer(),
        }
    }
    if body.contains_key("ids") {
        return (200, json!({"jobs": jobs, "refused": refused}));
    }
    (200, json!({"jobs": jobs}))
}

/// POST /kits/check {"id"}: {"files": [{"name", "state"}]} of those that are here (KitFile::compared).
pub fn answer_check(facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let kit = match kit_of(body) {
        Ok(kit) => kit,
        Err(refused) => return refused,
    };
    let mut files = Vec::new();
    for file in &kit.files {
        let Some(path) = file.found(facts) else { continue };
        match file.compared(&path) {
            Ok(state) => files.push(json!({"name": file.name(), "state": state})),
            Err(error) => return (500, json!({"error": format!("{} cannot be read: {error}", path.to_string_lossy())})),
        }
    }
    (200, json!({"files": files}))
}

/// POST /kits/remove {"id", "paths", "forever"}: the files of the set that were shown to the person,
/// into the bin, with `undo` for POST /models/restore. Only one that bears the set's own name, serves
/// no other whole set and lies in no folder of another program goes, whatever was sent. Where the
/// bin does not take them it is asked (`ask`), and they go for good only with "forever".
pub fn answer_remove(facts: &Value, body: &Map<String, Value>, places: &Places, shelf: &Shelf, free: &LetGo) -> (u16, Value) {
    let kit = match kit_of(body) {
        Ok(kit) => kit,
        Err(refused) => return refused,
    };
    let asked: Vec<&str> = body.get("paths").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
    let all = kits();
    let going: Vec<PathBuf> = kit.files.iter().filter_map(|file| file.found(facts).filter(|path| file.named(path) && !file.theirs(path, facts, places)))
        .filter(|path| asked.contains(&path.to_string_lossy().as_ref()) && users_of(path, &kit, &all, facts).is_empty()).collect();
    if going.is_empty() || going.len() != asked.len() {
        return (409, json!({"error": "The files have changed since they were shown. Look at the list again."}));
    }
    // Where they really lie: the bin notes them under that path.
    let going: Vec<PathBuf> = going.iter().map(|path| path.parent().and_then(models::realpath).zip(path.file_name()).map_or(path.clone(), |(folder, name)| folder.join(name))).collect();
    let size = |paths: &[PathBuf]| paths.iter().filter_map(|path| std::fs::metadata(path).ok()).map(|about| about.len()).sum::<u64>();
    let bytes = size(&going);
    let binned = recycle::takes(&going);
    if !binned && body.get("forever") != Some(&json!(true)) {
        return (200, json!({"ask": {"forever": going.iter().map(|path| path.to_string_lossy()).collect::<Vec<_>>(), "bytes": bytes}}));
    }
    let since = std::time::SystemTime::now();
    let own = free(&going);
    let left = held::delete(&going, binned);
    if left.len() == going.len() {
        return held::not_deleted(&left, &own);
    }
    // It came whole while others were still on their way: deleted, it is not wanted again.
    change_wanted(places.data, |now| now.retain(|id| *id != kit.id));
    let gone: Vec<PathBuf> = going.into_iter().filter(|path| !left.contains(path)).collect();
    let answer = json!({"deleted": gone.len(), "bytes": bytes - size(&left), "binned": binned, "left": left.iter().map(|path| path.to_string_lossy()).collect::<Vec<_>>(),
                        "undo": if binned { shelf.undo(since, gone.clone(), gone) } else { String::new() }});
    (200, answer)
}

/// POST /kits/mend {"id"}: the files of the set that are broken, compared anew, out of the way; the
/// download line fetches them again (answer_install). Ours are deleted, into the bin where it takes
/// them; one in a folder of another program stays there and is passed over from now on.
pub fn answer_mend(facts: &Value, body: &Map<String, Value>, places: &Places, free: &LetGo) -> (u16, Value) {
    let kit = match kit_of(body) {
        Ok(kit) => kit,
        Err(refused) => return refused,
    };
    let broken = kit.files.iter().filter_map(|file| file.found(facts).filter(|path| matches!(file.compared(path), Ok("broken"))).map(|path| (file, path)));
    let (theirs, ours): (Vec<_>, Vec<_>) = broken.partition(|(file, path)| file.theirs(path, facts, places));
    if !theirs.is_empty() {
        pass(&theirs.into_iter().map(|(_, path)| path).collect::<Vec<_>>(), places.data);
    }
    let ours: Vec<PathBuf> = ours.into_iter().map(|(_, path)| path).collect();
    let bytes: u64 = ours.iter().filter_map(|path| std::fs::metadata(path).ok()).map(|about| about.len()).sum();
    let own = free(&ours);
    let left = held::delete(&ours, recycle::takes(&ours));
    if !left.is_empty() {
        return held::not_deleted(&left, &own);
    }
    (200, json!({"deleted": ours.len(), "bytes": bytes}))
}

/// The folder a kit's first file goes to, made when it is not there: for POST /kits/folder.
pub fn folder_of(facts: &Value, body: &Map<String, Value>) -> Result<std::io::Result<PathBuf>, (u16, Value)> {
    let kit = kit_of(body)?;
    let folder = kit.files.iter().find_map(|file| file.folders(facts).into_iter().next());
    let Some(folder) = folder else { return Err((400, json!({"error": "The engine has no folder for these models."}))) };
    Ok(std::fs::create_dir_all(&folder).map(|_| folder))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [KITS-026] Every file of every set is held to its sha256, those of a gated model too.
    #[test]
    fn the_list_is_whole() {
        let all: Vec<Kit> = serde_json::from_str(LIST).unwrap();
        let mut ids: Vec<&str> = all.iter().map(|kit| kit.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), all.len(), "an id stands for one kit");
        for kit in &all {
            assert!(!kit.name.is_empty() && !kit.license.is_empty() && !kit.files.is_empty(), "{}", kit.id);
            assert!(kit.license_url.is_empty() || kit.license_url.starts_with("https://"), "{}", kit.id);
            if let Some(facts) = &kit.facts {
                assert!(!facts.architecture.is_empty() && facts.card.starts_with("https://"), "{}", kit.id);
                assert!(facts.sizes.iter().all(|size| !size.is_empty()), "{}", kit.id);
            }
            for file in &kit.files {
                if !file.url.is_empty() {
                    // A package from PyPI or the library of audio.cpp from its releases, and from nowhere else, by the
                    // very name it is kept under, held to its sha256.
                    let library = file.url.starts_with("https://github.com/0xShug0/audio.cpp/releases/download/v");
                    assert!(library || file.url.starts_with("https://files.pythonhosted.org/packages/"), "{}", file.url);
                    assert!(file.url.ends_with(&format!("/{}", file.name())), "{}", file.url);
                    assert!(if library { file.name().ends_with(".zip") || file.name().ends_with(".tar.gz") } else { file.name().ends_with(".whl") }, "{}", file.url);
                    assert!(file.sha256.len() == 64 && file.repo.is_empty(), "{}", file.url);
                    assert!(!file.name().contains("win") || file.name().contains("macos") || file.os == "windows", "{}", file.url);
                    assert!(!library || (!file.os.is_empty() && file.page() == "https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.9"), "{}", file.url);
                    continue;
                }
                assert!(hf::id_ok(&file.repo), "{}", file.repo);
                assert!(file.rev.len() == 40 && file.rev.bytes().all(|byte| byte.is_ascii_hexdigit()), "{}: a fixed revision", file.path);
                assert!(file.size > 0 && !file.path.split('/').any(|part| part.is_empty() || part.starts_with('.')), "{}", file.path);
                assert!(file.also.iter().all(|size| *size >= TELLING && *size != file.size), "{}", file.path);
                assert_eq!(crate::downloads::safe_name(file.name()), file.name(), "a name a disk takes");
                assert!(file.sha256.len() == 64 && file.sha256.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()), "{}: held to its sha256", file.path);
            }
        }
    }

    #[test]
    fn modelscope_leads_only_to_its_own_stores() {
        for (address, want) in [("https://modelscope.cn/x", true), ("https://cdn-lfs-cn-1.modelscope.cn/a?sign=1", true), ("http://modelscope.cn/x", false),
                                ("https://modelscope.cn.evil.org/x", false), ("https://evilmodelscope.cn/x", false), ("https://modelscope.cn@evil.org/x", false),
                                ("https://cdn.modelscope.cn:8443/x", false), ("https://huggingface.co/x", false), ("http://127.0.0.1/x", false)] {
            assert_eq!(own_store(&address.parse().unwrap()), want, "{address}");
        }
    }

    #[test]
    fn a_file_is_known_by_its_name_or_a_large_one_by_its_size() {
        let root = std::env::temp_dir().join(format!("nyxd-kits-{}", crate::new_id()));
        let (first, second) = (root.join("a"), root.join("b"));
        std::fs::create_dir_all(second.join("mine").join("deep")).unwrap();
        let facts = json!({"kitFolders": {"colorization": [first.to_string_lossy(), second.to_string_lossy(), ""]}});
        let file = |size: u64, folder: &str| KitFile { repo: "a/b".into(), rev: "0".repeat(40), url: String::new(), middle: String::new(), os: String::new(), path: "x/model.pth".into(), folder: folder.into(),
                                                       size, sha256: String::new(), also: Vec::new(), name: None };
        let large = file(TELLING, "colorization");
        assert_eq!(large.found(&facts), None, "the first folder is not even there");
        // Under another name, in a folder of the second place; what is still coming does not count.
        std::fs::write(second.join("model.part"), vec![0u8; TELLING as usize]).unwrap();
        assert_eq!(large.found(&facts), None);
        let mine = second.join("mine").join("deep").join("other.pth");
        std::fs::write(&mine, vec![0u8; TELLING as usize]).unwrap();
        assert_eq!(large.found(&facts), Some(mine));
        // Another precision of it does as well; one of neither size does not.
        std::fs::remove_file(second.join("mine").join("deep").join("other.pth")).unwrap();
        let full = second.join("full.pth");
        std::fs::write(&full, vec![0u8; TELLING as usize + 1]).unwrap();
        assert_eq!(large.found(&facts), None);
        let either = KitFile { also: vec![TELLING + 1], ..large.clone() };
        assert_eq!(either.found(&facts), Some(full));
        // A small one goes by its name and size alone, in its own folder.
        let small = file(3, "colorization/own");
        std::fs::write(second.join("other.txt"), b"abc").unwrap();
        assert_eq!(small.found(&facts), None);
        std::fs::create_dir_all(second.join("own")).unwrap();
        std::fs::write(second.join("own").join("model.pth"), b"abcd").unwrap();
        assert_eq!(small.found(&facts), None, "not whole");
        std::fs::write(second.join("own").join("model.pth"), b"abc").unwrap();
        assert_eq!(small.found(&facts), Some(second.join("own").join("model.pth")));
        assert_eq!(file(3, "nowhere").folders(&facts), Vec::<PathBuf>::new());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
