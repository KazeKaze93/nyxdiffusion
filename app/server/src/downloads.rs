//! Downloads from Civitai, by the server (the Civitai group, stage 3), as civitai.Downloads made
//! them: POST /civitai/download, GET /civitai/downloads, POST /civitai/downloads/cancel.
//! tests/test_civitai_downloads_rust.py holds the two to one result against a stand-in Civitai.
//!
//! - One at a time, in the order asked. Each is a job the page follows: waiting, running, done,
//!   failed or cancelled.
//! - Only checkpoints, LoRAs and embeddings, only a file Civitai's scan passed, and only from
//!   the API's own host. The key goes with the first request only, never on to the file store.
//! - Into the first of the host's folders for that kind (a subfolder of it, if asked), through
//!   a ".part" file. The sha256 is checked before the file gets its name. A file that is
//!   there already is never written over, nor is one that appears meanwhile.
//! - Beside it go a sidecar .json (the A1111 family's LoRA page form, which the model index
//!   reads) and a preview picture fetched from the web only.
//! - The jobs live as long as the server does. An engine restart leaves them alone.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use axum::http::header;
use http_body_util::BodyExt;
use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::civitai::{self, number_of, same, text_or, truthy, unreachable, Civitai, Done, Trouble};
use crate::{models, py};

/// How long a download may go without a byte coming (urllib's timeout=120).
const WAIT: Duration = Duration::from_secs(120);
const PREVIEW_MOST: usize = 20 * 1024 * 1024;
const PREVIEWS: [&str; 4] = [".preview.png", ".preview.jpeg", ".preview.jpg", ".preview.webp"];

fn unwritten(error: impl std::fmt::Display) -> String {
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

struct Job {
    shown: Map<String, Value>,
    /// Where it goes, as os.path.join gives it, to tell two jobs for one file.
    target: String,
    url: String,
    sha: String,
    version: Value,
    stop: bool,
}

#[derive(Default)]
struct Jobs {
    jobs: Vec<Job>,
    working: bool,
}

pub struct Downloads {
    data: PathBuf,
    state: Mutex<Jobs>,
}

enum Ended {
    Stopped,
    Failed(String),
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

    /// Stop a job that is waiting or running (Downloads.cancel).
    pub fn cancel(&self, id: &str) -> bool {
        let mut state = self.state();
        for job in state.jobs.iter_mut() {
            let running = job.shown["state"] == json!("running");
            if job.shown["id"] == json!(id) && (running || job.shown["state"] == json!("waiting")) {
                job.stop = true;
                if !running {
                    job.shown.insert("state".into(), json!("cancelled"));
                }
                return true;
            }
        }
        false
    }

    /// A download asked for: the version's file, refused at once where it cannot be (add).
    pub async fn add(self: &Arc<Self>, facts: &Value, version_id: &str, file_id: Option<&str>, subfolder: &str) -> Done<Value> {
        let refuse = |why: String| Err(Trouble::Bad(why));
        let civitai = Civitai::new(&self.data);
        let version = civitai.version(version_id).await?;
        let Value::String(kind) = version["kind"].clone() else {
            return refuse("NyxDiffusion downloads checkpoints, LoRAs and embeddings; this is another kind of model.".into());
        };
        let all = version["files"].as_array().cloned().unwrap_or_default();
        let models: Vec<Value> = all.iter().filter(|one| one["type"] == json!("Model")).cloned().collect();
        let files = if models.is_empty() { all } else { models };
        let wanted = file_id.map(number_of);
        let chosen = wanted.as_ref().and_then(|id| files.iter().find(|one| same(&one["id"], id)))
            .or_else(|| files.iter().find(|one| one["primary"] == json!(true)))
            .or(files.first())
            .cloned();
        let Some(file) = chosen else { return refuse("This version has no file to download.".into()) };
        if file["safe"] != json!(true) {
            return refuse("Civitai's scan of this file did not pass: it is not downloaded.".into());
        }
        let url = text_or(file.get("url"));
        let (scheme, place) = scheme_and_place(&url);
        if !on_web(&scheme) || place != civitai.host {
            return refuse("The file is not on Civitai's own host.".into());
        }
        let roots: Vec<String> = models::folders_of(facts, &kind).into_iter().filter(|folder| Path::new(folder).is_dir()).collect();
        let Some(root) = roots.first() else { return refuse(format!("The host has no folder for {kind}.")) };
        let mut folder = PathBuf::from(root);
        for part in subfolder.replace('\\', "/").split('/') {
            if !part.trim_matches(|c| c == ' ' || c == '.').is_empty() {
                folder.push(safe_name(part));
            }
        }
        let name = safe_name(file["name"].as_str().unwrap_or(""));
        let target = folder.join(&name).to_string_lossy().into_owned();
        let shown = json!({"id": crate::new_id(), "state": "waiting", "error": "", "version": version["id"], "model": version["model"],
                           "name": if truthy(version.get("modelName")) { version["modelName"].clone() } else { version["name"].clone() },
                           "file": name, "kind": kind, "folder": folder.to_string_lossy(), "size": file["size"], "done": 0, "path": ""});
        let Value::Object(shown) = shown else { unreachable!("a JSON object") };
        let start = {
            let mut state = self.state();
            let busy = state.jobs.iter().any(|one| one.target == target && (one.shown["state"] == json!("waiting") || one.shown["state"] == json!("running")));
            if Path::new(&target).exists() || busy {
                return refuse(format!("{name} is there already; NyxDiffusion does not write over a file."));
            }
            state.jobs.push(Job { shown: shown.clone(), target, url, sha: text_or(file.get("sha256")), version, stop: false });
            !std::mem::replace(&mut state.working, true)
        };
        if start {
            let downloads = Arc::clone(self);
            tokio::spawn(async move { downloads.work().await });
        }
        Ok(Value::Object(shown))
    }

    /// The jobs, one at a time, until none waits.
    async fn work(self: Arc<Self>) {
        loop {
            let next = {
                let mut state = self.state();
                match state.jobs.iter_mut().find(|job| job.shown["state"] == json!("waiting")) {
                    Some(job) => {
                        job.shown.insert("state".into(), json!("running"));
                        Some((job.shown.clone(), job.url.clone(), job.sha.clone(), job.version.clone()))
                    }
                    None => {
                        state.working = false;
                        None
                    }
                }
            };
            let Some((shown, url, sha, version)) = next else { return };
            let id = shown["id"].as_str().unwrap_or("").to_string();
            let ended = self.download(&id, &shown, url, &sha, &version).await;
            self.set(&id, |job| match ended {
                Ok(()) => {
                    job.insert("state".into(), json!("done"));
                }
                Err(Ended::Stopped) => {
                    job.insert("state".into(), json!("cancelled"));
                }
                Err(Ended::Failed(why)) => {
                    job.insert("state".into(), json!("failed"));
                    job.insert("error".into(), json!(why));
                }
            });
        }
    }

    fn stopped(&self, id: &str) -> bool {
        self.state().jobs.iter().any(|job| job.shown["id"] == json!(id) && job.stop)
    }

    async fn download(&self, id: &str, shown: &Map<String, Value>, url: String, sha: &str, version: &Value) -> Result<(), Ended> {
        let folder = PathBuf::from(shown["folder"].as_str().unwrap_or(""));
        let name = shown["file"].as_str().unwrap_or("");
        let target = folder.join(name);
        let mut part = target.clone().into_os_string();
        part.push(".part");
        let part = PathBuf::from(part);
        let came = async {
            let mut digest = Sha256::new();
            std::fs::create_dir_all(&folder).map_err(|error| Ended::Failed(unwritten(error)))?;
            let civitai = Civitai::new(&self.data);
            let answer = civitai::open(url, None, &civitai.key, &civitai.host, true, WAIT).await.map_err(|trouble| Ended::Failed(trouble.said()))?;
            let mut out = std::fs::File::create(&part).map_err(|error| Ended::Failed(unwritten(error)))?;
            let declared = answer.headers().get(header::CONTENT_LENGTH).and_then(|value| value.to_str().ok()).and_then(|text| text.trim().parse::<u64>().ok()).unwrap_or(0);
            if declared > 0 {
                self.set(id, |job| {
                    job.insert("size".into(), json!(declared));
                });
            }
            let mut body = answer.into_body();
            loop {
                if self.stopped(id) {
                    return Err(Ended::Stopped);
                }
                let frame = match tokio::time::timeout(WAIT, body.frame()).await {
                    Err(_) => return Err(Ended::Failed(unreachable("timed out").said())),
                    Ok(None) => break,
                    Ok(Some(Err(error))) => return Err(Ended::Failed(unreachable(error).said())),
                    Ok(Some(Ok(frame))) => frame,
                };
                let Ok(data) = frame.into_data() else { continue };
                tokio::task::block_in_place(|| out.write_all(&data)).map_err(|error| Ended::Failed(unwritten(error)))?;
                digest.update(&data);
                self.set(id, |job| {
                    let done = job.get("done").and_then(Value::as_u64).unwrap_or(0) + data.len() as u64;
                    job.insert("done".into(), json!(done));
                });
            }
            // hyper fails the body itself when it ends before its Content-Length, where Python
            // needed its own check ("the download broke off").
            drop(out);
            Ok(hex(&digest.finalize()))
        };
        let kept = async {
            let found = came.await?;
            if !sha.is_empty() && found != sha {
                return Err(Ended::Failed("The file that came is not the one Civitai lists (its sha256 differs); it is not kept.".into()));
            }
            if target.exists() {
                return Err(Ended::Failed(format!("{name} appeared while it was downloading; NyxDiffusion does not write over a file.")));
            }
            std::fs::rename(&part, &target).map_err(|error| Ended::Failed(unwritten(error)))?;
            Ok(found)
        };
        let found = match kept.await {
            Ok(found) => found,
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
        let stem = folder.join(split_ending(name).0).to_string_lossy().into_owned();
        let side = PathBuf::from(format!("{stem}.json"));
        if !side.exists() {
            let text = sidecar_text(version, &found.to_uppercase());
            std::fs::write(&side, text).map_err(|error| Ended::Failed(unwritten(error)))?;
        }
        preview(version, &stem).await;
        Ok(())
    }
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
