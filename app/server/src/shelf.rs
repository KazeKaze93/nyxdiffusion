//! The files behind the shelf of models: whether anything among them changed (GET /models/rev), one
//! or several deleted (POST /models/delete) and brought back (POST /models/restore), and where one
//! lies (POST /models/reveal).
//!
//! A model goes with what is its own beside it, the sidecar and the preview, into the Recycle Bin.
//! Undo takes them out of the bin again. No second name of the file is kept for it, as one is of a
//! film: a checkpoint has many gigabytes, and emptying the bin has to give them back.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use md5::{Digest, Md5};
use serde_json::{json, Map, Value};

use crate::downloads::own_beside;
use crate::jobs::Line;
use crate::models::{self, ModelIndex};
use crate::{py, recycle, storage};

/// The deletions that can be undone on the page: more than it has room for notices.
const KEPT: usize = 5;
/// The most models one press deletes.
const MOST: usize = 1000;

struct Gone {
    token: String,
    since: SystemTime,
    files: Vec<PathBuf>,
}

/// The last deletions, the newest last.
#[derive(Default)]
pub struct Shelf(Mutex<Vec<Gone>>);

fn plain(name: &str) -> String {
    let name = name.replace('\\', "/").to_lowercase();
    match name.rfind(" [") {
        Some(at) if name.ends_with(']') => name[..at].trim_end().to_string(),
        _ => name,
    }
}

fn stem(file: &str) -> &str {
    let last = file.rsplit('/').next().unwrap_or(file);
    last.rsplit_once('.').map_or(last, |(stem, _)| stem)
}

/// Whether a word of a request names this model: a checkpoint by its file, a LoRA by its name, alone
/// or in the prompt, an embedding by its name in the prompt.
fn names(kind: &str, file: &str, said: &str) -> bool {
    let (file, said) = (plain(file), plain(said));
    let name = stem(&file);
    match kind {
        "checkpoints" => said == file || said == file.rsplit('/').next().unwrap_or(&file),
        "loras" => stem(&said) == name || said.rsplit('/').next() == Some(name) || said.contains(&format!("<lora:{name}:")) || said.contains(&format!("<lora:{name}>")),
        _ => said.contains(name),
    }
}

/// What changes whenever a file of any kind of model came, went or was written: the lists of the
/// page are read again then. Not what is loaded, nor the memory of the card.
pub fn revision(index: &ModelIndex, facts: &Value) -> String {
    let mut hash = Md5::new();
    for key in ["models", "loras", "vaes", "modelFolders", "partFolders", "kitFolders"] {
        hash.update(facts.get(key).map(Value::to_string).unwrap_or_default());
    }
    for kind in models::KINDS {
        for (entry, path) in index.listed(kind, &models::folders_of(facts, kind), "") {
            hash.update(format!("{kind}|{}|{}|{}|{}\n", path.display(), entry["size"], entry["modified"], entry["picture"]));
        }
    }
    // Text encoders and VAEs have no list of their own on the shelf, but a model made of parts needs them.
    for kind in ["text_encoders", "vae"] {
        let folders: Vec<String> = facts["partFolders"][kind].as_array().into_iter().flatten().filter_map(|one| one.as_str().map(str::to_string)).collect();
        for (name, path) in models::named_under(&folders) {
            hash.update(format!("{kind}|{name}|{}\n", std::fs::metadata(path).map_or(0, |about| about.len())));
        }
    }
    hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn text<'a>(body: &'a Map<String, Value>, key: &str) -> &'a str {
    body.get(key).and_then(Value::as_str).unwrap_or_default()
}

const NONE: &str = "There is no such model here.";

/// The file of a model for POST /models/reveal {"kind", "file"}: one of those listed, never a path given.
pub fn file_of(index: &ModelIndex, facts: &Value, body: &Map<String, Value>) -> Option<PathBuf> {
    let kind = text(body, "kind");
    index.model_path(kind, &models::folders_of(facts, kind), text(body, "file"))
}

impl Shelf {
    /// POST /models/delete {"kind", "files", "sure", "forever"}. What the user should know before is
    /// asked back (`ask`): that a model is loaded, or lies where other programs read it too; and apart
    /// from that, that the bin does not take one and it would go for good.
    pub fn answer_delete(&self, index: &ModelIndex, facts: &Value, root: &Path, data: &Path, line: &Line, body: &Map<String, Value>) -> (u16, Value) {
        let kind = text(body, "kind");
        let folders = models::folders_of(facts, kind);
        let mut asked: Vec<&str> = body.get("files").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
        let mut seen = std::collections::HashSet::new();
        asked.retain(|file| seen.insert(*file));
        if asked.len() > MOST {
            return (400, json!({"error": format!("At most {MOST} models are deleted at once.")}));
        }
        let found: Vec<(&str, PathBuf)> = asked.iter().filter_map(|file| {
            let path = index.model_path(kind, &folders, file)?;
            // Where it really lies: the bin of that disk is the one it goes to, and it is noted there under that path.
            let real = models::realpath(path.parent()?)?.join(path.file_name()?);
            Some((*file, real))
        }).collect();
        if found.is_empty() {
            return (404, json!({"error": NONE}));
        }
        let loaded = |file: &str| kind == "checkpoints" && facts["model"].as_str().is_some_and(|model| names(kind, file, model));
        if found.iter().any(|(file, _)| line.asks(&|said| names(kind, file, said)) || (loaded(file) && line.busy())) {
            return (409, json!({"error": "The work in progress uses it. Wait until that ends, or cancel it first."}));
        }
        let yes = |key: &str| body.get(key) == Some(&json!(true));
        let outside: Vec<String> = found.iter().filter(|(_, path)| storage::outside(root, data, path)).filter_map(|(_, path)| Some(path.parent()?.to_string_lossy().into_owned())).collect();
        let loaded: Vec<&str> = found.iter().map(|(file, _)| *file).filter(|file| loaded(file)).collect();
        if !yes("sure") && (!outside.is_empty() || !loaded.is_empty()) {
            let mut folders = outside;
            folders.sort();
            folders.dedup();
            return (200, json!({"ask": {"loaded": loaded, "folders": folders}}));
        }
        let lost: Vec<&(&str, PathBuf)> = found.iter().filter(|(_, path)| !recycle::takes(std::slice::from_ref(path))).collect();
        if !lost.is_empty() && !yes("forever") {
            let bytes: u64 = lost.iter().filter_map(|(_, path)| std::fs::metadata(path).ok()).map(|about| about.len()).sum();
            return (200, json!({"ask": {"forever": lost.iter().map(|(file, _)| file).collect::<Vec<_>>(), "bytes": bytes}}));
        }
        let forever: Vec<&str> = lost.iter().map(|(file, _)| *file).collect();
        let (since, mut binned, mut deleted, mut left) = (SystemTime::now(), Vec::new(), Vec::new(), Vec::new());
        for (file, path) in &found {
            let bin = !forever.contains(file);
            let all = own_beside(path);
            // The model first: while another program holds it, what lies beside it stays too.
            if !recycle::delete(std::slice::from_ref(path), bin).is_empty() {
                left.push(*file);
                continue;
            }
            recycle::delete(&all[1..], bin);
            deleted.push(*file);
            if bin {
                binned.extend(all.into_iter().filter(|one| !one.exists()));
            }
        }
        if deleted.is_empty() {
            return py::not_deleted();
        }
        let undo = if binned.is_empty() { String::new() } else { crate::new_id() };
        let all_binned = deleted.iter().all(|file| !forever.contains(file));
        if !undo.is_empty() {
            let mut kept = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            kept.push(Gone { token: undo.clone(), since, files: binned });
            let over = kept.len().saturating_sub(KEPT);
            kept.drain(..over);
        }
        (200, json!({"deleted": deleted, "left": left, "binned": all_binned, "undo": undo}))
    }

    /// POST /models/restore {"undo"}: what a deletion took, out of the bin and back in its place.
    pub fn answer_restore(&self, body: &Map<String, Value>) -> (u16, Value) {
        let mut kept = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let gone = kept.iter().position(|gone| gone.token == text(body, "undo")).map(|at| kept.remove(at));
        let Some(gone) = gone else {
            return (404, json!({"error": "It can no longer be brought back here. Look in the Recycle Bin."}));
        };
        let left = recycle::bring_back(&gone.files, gone.since);
        // A preview that is lost is no loss of the model.
        if left.iter().any(|path| models::is_model(&path.to_string_lossy())) {
            let whole = left.len() == gone.files.len();
            kept.push(Gone { files: left, ..gone }); // what holds it may let go of it
            let why = if whole { "It can no longer be brought back here. Look in the Recycle Bin." } else { "Not all of them could be brought back. Look in the Recycle Bin." };
            return (409, json!({"error": why}));
        }
        (200, json!({}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [MODEL-059] A job that waits is told by the name it gives a model, whatever the way of writing it.
    #[test]
    fn a_model_is_found_in_what_a_job_asks_for() {
        for (kind, file, said, wanted) in [
            ("checkpoints", "sub/One.safetensors", r"sub\one.safetensors", true),
            ("checkpoints", "One.safetensors", "one.safetensors [abc123]", true),
            ("checkpoints", "One.safetensors", "a picture of one.safetensors", false),
            ("checkpoints", "One.safetensors", "", false),
            ("loras", "style/Ink v2.safetensors", "ink v2", true),
            ("loras", "Ink.safetensors", "a cat, <lora:ink:0.8>", true),
            ("loras", "Ink.safetensors", "a cat in ink", false),
            ("loras", "Ink.safetensors", "<lora:inkwell:1>", false),
            ("embeddings", "bad_hands.pt", "worst quality, bad_hands", true),
            ("embeddings", "bad_hands.pt", "worst quality", false),
        ] {
            assert_eq!(names(kind, file, said), wanted, "{kind} {file} in {said}");
        }
    }
}
