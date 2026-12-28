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
//! another precision or another published build of the same model. A speech engine with code of its
//! own also has the Python packages it lacks here (nyxdiffusion/speech_apart.py): wheels of PyPI and
//! the library of audio.cpp from its releases on GitHub, by their `url`, one built for a system with
//! that system as `os`. NYXD_KITS names another list (tests).
//!
//! A set whose Hub files are all on ModelScope too, byte for byte, bears `mirror`: {"from":
//! "modelscope"} fetches them there. Only when asked: the program never turns to it by itself. Its
//! files are held to the sha256 of kits.json, so that site vouches for nothing. NYXD_MODELSCOPE
//! changes its address (tests).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::http::Uri;
use serde::Deserialize;
use sha2::Digest;
use serde_json::{json, Map, Value};

use crate::civitai::{text_or, Site, Trouble};
use crate::downloads::{Downloads, Source, Wanted};
use crate::hf;

const LIST: &str = include_str!("kits.json");
pub const LIST_ENV: &str = "NYXD_KITS";
const MODELSCOPE: &str = "https://modelscope.cn";
const MODELSCOPE_ENV: &str = "NYXD_MODELSCOPE";
/// How a request names it.
const FROM_MODELSCOPE: &str = "modelscope";
/// A file at least this large is known by its size under any name.
const TELLING: u64 = 1_000_000;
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
    /// Its name on disk, where it is not the repository's.
    #[serde(default)]
    name: Option<String>,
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
    /// Whether every file of it that is on the Hub is on ModelScope too.
    #[serde(default)]
    mirror: bool,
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
        if let Some(path) = folders.iter().map(|folder| folder.join(self.name())).find(|path| whole(path)) {
            return Some(path);
        }
        if self.size < TELLING {
            return None;
        }
        let sizes: Vec<u64> = std::iter::once(self.size).chain(self.also.iter().copied()).collect();
        folders.iter().find_map(|folder| same_size(folder, &sizes))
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

/// A file of just one of these sizes under a folder: the same model, kept under another name.
fn same_size(folder: &Path, sizes: &[u64]) -> Option<PathBuf> {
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
            } else if sizes.contains(&about.len()) && path.extension().is_none_or(|ending| ending != "part") {
                return Some(path);
            }
        }
    }
    None
}

pub fn kits() -> Vec<Kit> {
    let other = std::env::var(LIST_ENV).ok().filter(|path| !path.is_empty()).and_then(|path| std::fs::read_to_string(path).ok());
    let mut all: Vec<Kit> = other.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_else(|| serde_json::from_str(LIST).expect("kits.json is a list of kits"));
    for kit in &mut all {
        kit.files.retain(|file| file.os.is_empty() || file.os == std::env::consts::OS);
    }
    all
}

/// The other sets that are whole and use a file at this path.
fn users_of<'a>(path: &Path, kit: &Kit, all: &'a [Kit], facts: &Value) -> Vec<&'a str> {
    all.iter().filter(|other| other.id != kit.id).filter(|other| {
        let found: Vec<Option<PathBuf>> = other.files.iter().map(|file| file.found(facts)).collect();
        found.iter().all(Option::is_some) && found.iter().flatten().any(|one| one == path)
    }).map(|other| other.id.as_str()).collect()
}

fn shown(kit: &Kit, all: &[Kit], facts: &Value) -> Value {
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
        json!({"name": file.name(), "size": file.size, "here": found.is_some(), "folder": folder, "own": own, "users": users,
               "path": found.map(|path| path.to_string_lossy().into_owned()).unwrap_or_default(),
               "page": file.page()})
    }).collect();
    let size: u64 = kit.files.iter().map(|file| file.size).sum();
    json!({"id": kit.id, "name": kit.name, "license": kit.license, "licenseUrl": kit.license_url, "size": size, "missing": missing, "memory": kit.memory, "mirror": kit.mirror,
           "ready": files.iter().all(|file| file["here"] == json!(true)), "files": files})
}

/// GET /kits: every kit, with what of it is here.
pub fn answer_list(facts: &Value) -> Value {
    let kits = kits();
    // The room left where the first of them goes: the same disk for all but a rare set-up.
    let folder = kits.iter().flat_map(|kit| &kit.files).find_map(|file| file.folders(facts).into_iter().next());
    let free = folder.as_deref().and_then(crate::storage::free_space);
    json!({"kits": kits.iter().map(|kit| shown(kit, &kits, facts)).collect::<Vec<_>>(), "free": free,
           "memory": facts.get("cardMemory").and_then(Value::as_u64).unwrap_or(0)})
}

/// The files of the kits that are here, and the folder the first of them goes to.
pub fn installed(facts: &Value) -> (Vec<PathBuf>, String) {
    let all = kits();
    let files = || all.iter().flat_map(|kit| &kit.files);
    let folder = files().find_map(|file| file.folders(facts).into_iter().next()).map(|folder| folder.to_string_lossy().into_owned());
    (files().filter_map(|file| file.found(facts)).collect(), folder.unwrap_or_default())
}

fn kit_of(body: &Map<String, Value>) -> Result<Kit, (u16, Value)> {
    let id = text_or(body.get("id"));
    kits().into_iter().find(|kit| kit.id == id).ok_or_else(|| (404, json!({"error": "There is no such set of models."})))
}

/// POST /kits/install {"id", "from"}: the files of the kit that are not here into the download line,
/// from the Hub, or from ModelScope when `from` says so. One that is being fetched already is left to it.
pub fn answer_install(downloads: &Arc<Downloads>, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let kit = match kit_of(body) {
        Ok(kit) => kit,
        Err(refused) => return refused,
    };
    let from = text_or(body.get("from"));
    let mirror = from == FROM_MODELSCOPE;
    if !(mirror || from.is_empty()) {
        return (400, json!({"error": "There is no such source of models."}));
    }
    if mirror && !kit.mirror {
        return (400, json!({"error": "These models are not on ModelScope."}));
    }
    let wanted: Vec<&KitFile> = kit.files.iter().filter(|file| file.found(facts).is_none()).collect();
    // All of them can be put somewhere, or none is fetched.
    let mut ready = Vec::new();
    for file in wanted {
        let Some(folder) = file.folders(facts).into_iter().next() else {
            return (400, json!({"error": format!("The engine has no folder for {}.", file.name())}));
        };
        let target = folder.join(file.name());
        if target.exists() {
            // Come in whole since it was looked for a moment ago.
            if file.found(facts).is_some() {
                continue;
            }
            return (400, json!({"error": format!("{} is there, but it is another file or not whole: move it away first.", target.to_string_lossy())}));
        }
        ready.push((file, folder, target.to_string_lossy().into_owned()));
    }
    let mut jobs = Vec::new();
    for (file, folder, target) in ready {
        if downloads.fetching(&target) {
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

fn deleted(paths: &[PathBuf]) -> (u16, Value) {
    let mut bytes = 0;
    for path in paths {
        let size = std::fs::metadata(path).map(|about| about.len()).unwrap_or(0);
        if let Err(error) = std::fs::remove_file(path) {
            return (409, json!({"error": format!("{} cannot be deleted, a program may be using it: {error}", path.to_string_lossy())}));
        }
        bytes += size;
    }
    (200, json!({"deleted": paths.len(), "bytes": bytes}))
}

/// POST /kits/remove {"id", "paths"}: deletes the files of the set that were shown to the person.
/// Only one that bears the set's own name and serves no other whole set goes, whatever was sent.
pub fn answer_remove(facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let kit = match kit_of(body) {
        Ok(kit) => kit,
        Err(refused) => return refused,
    };
    let asked: Vec<&str> = body.get("paths").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
    let all = kits();
    let going: Vec<PathBuf> = kit.files.iter().filter_map(|file| file.found(facts).filter(|path| file.named(path)))
        .filter(|path| asked.contains(&path.to_string_lossy().as_ref()) && users_of(path, &kit, &all, facts).is_empty()).collect();
    if going.is_empty() || going.len() != asked.len() {
        return (409, json!({"error": "The files have changed since they were shown. Look at the list again."}));
    }
    deleted(&going)
}

/// POST /kits/mend {"id"}: deletes the files of the set that are broken, compared anew; the
/// download line fetches them again (answer_install).
pub fn answer_mend(facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let kit = match kit_of(body) {
        Ok(kit) => kit,
        Err(refused) => return refused,
    };
    let broken: Vec<PathBuf> = kit.files.iter().filter_map(|file| file.found(facts).filter(|path| matches!(file.compared(path), Ok("broken")))).collect();
    deleted(&broken)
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
        let file = |size: u64, folder: &str| KitFile { repo: "a/b".into(), rev: "0".repeat(40), url: String::new(), os: String::new(), path: "x/model.pth".into(), folder: folder.into(),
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
