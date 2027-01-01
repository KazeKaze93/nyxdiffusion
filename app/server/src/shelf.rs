//! The files behind the shelf of models: whether anything among them changed (GET /models/rev), one
//! or several deleted (POST /models/delete) and brought back (POST /models/restore), and where one
//! lies (POST /models/reveal).
//!
//! A model goes with what is its own beside it, the sidecar and the preview, into the Recycle Bin.
//! Undo takes them out of the bin again. No second name of the file is kept for it, as one is of a
//! film: a checkpoint has many gigabytes, and emptying the bin has to give them back.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use md5::{Digest, Md5};
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::downloads::{own_beside, same_place};
use crate::held::{self, LetGo};
use crate::jobs::Line;
use crate::models::{self, ModelIndex};
use crate::{recycle, storage};

/// The deletions that can be undone on the page: more than it has room for notices.
const KEPT: usize = 5;
/// The most models one press deletes.
const MOST: usize = 1000;

struct Gone {
    token: String,
    since: SystemTime,
    files: Vec<PathBuf>,
    /// Those of them without which it is not whole: a preview that is lost is no loss of the model.
    needed: Vec<PathBuf>,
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

/// The name of a file that is one half of a Wan 2.2 pair without the word that says which half
/// (video.py `pair_name`, `lora_halves`) and without what parts the words; None for one that says no half.
fn without_half(name: &str) -> Option<String> {
    static HALVES: OnceLock<[Regex; 4]> = OnceLock::new();
    let halves = HALVES.get_or_init(|| {
        [r"(?i)(^|[^a-z])(?:high|low)[ _.-]*noise", r"(?i)(^|[^a-z])(?:high|low)($|[^a-z])", r"([a-z0-9])(?:High|Low)($|[^a-z])", r"(?i)(^|[^a-z])(?:hn|ln|h|l)($|[^a-z])"].map(|one| Regex::new(one).expect("a fixed pattern"))
    });
    let half = halves.iter().find(|half| half.is_match(name))?;
    Some(half.replace_all(name, "$1$2").to_lowercase().replace([' ', '_', '.', '-'], ""))
}

/// Whether `said` is the pair this file is one half of: by the name of the pair, or of its other half.
fn of_pair(file: &str, said: &str) -> bool {
    let whole = |name: &str| name.rsplit_once('.').map_or(name, |(stem, _)| stem).replace('\\', "/");
    let Some(own) = without_half(&whole(file)) else { return false };
    match said.strip_suffix(" (high + low noise)") {
        Some(pair) => pair.to_lowercase().replace('\\', "/").replace([' ', '_', '.', '-'], "") == if own.is_empty() { "wan22".to_string() } else { own },
        None => without_half(&whole(said)).is_some_and(|other| other == own),
    }
}

/// Whether a word of a request names this model: a checkpoint by its file, a LoRA by its name, alone
/// or in the prompt, an embedding by its name in the prompt.
fn names(kind: &str, file: &str, said: &str) -> bool {
    // Of checkpoints only noise comes in halves: "style-high" and "style-low" may be two models.
    let pairs = kind == "loras" || (kind == "checkpoints" && (said.ends_with(" (high + low noise)") || said.to_lowercase().contains("noise")));
    if pairs && of_pair(file, said) {
        return true;
    }
    let (file, said) = (plain(file), plain(said));
    let name = stem(&file);
    match kind {
        "checkpoints" => said == file || said == file.rsplit('/').next().unwrap_or(&file),
        "loras" => stem(&said) == name || said.rsplit('/').next() == Some(name) || ["lora", "lyco"].iter().any(|tag| said.contains(&format!("<{tag}:{name}:")) || said.contains(&format!("<{tag}:{name}>"))),
        _ => said.contains(name),
    }
}

/// The same with the names a LoRA was trained under, which the engine takes for it too.
fn asked_for(kind: &str, file: &str, facts: &Value, said: &str) -> bool {
    let trained = || crate::lora_names::name_of(facts, file).unwrap_or_else(|| stem(file)).to_string();
    names(kind, file, said) || (kind == "loras" && crate::lora_names::aliases_of(facts, &trained()).iter().any(|alias| names(kind, &format!("{alias}.safetensors"), said)))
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

/// The name a file has in the lists, by its path: the rest of it from the folder of its kind.
fn under(folders: &[String], path: &str) -> Option<String> {
    let whole = plain(path);
    folders.iter().find_map(|folder| {
        let folder = format!("{}/", plain(folder).trim_end_matches('/'));
        whole.starts_with(&folder).then(|| path.replace('\\', "/")[folder.len()..].to_string())
    })
}

fn text<'a>(body: &'a Map<String, Value>, key: &str) -> &'a str {
    body.get(key).and_then(Value::as_str).unwrap_or_default()
}

const NONE: &str = "There is no such model here.";

/// The file of a model for POST /models/reveal {"kind", "file", "path"}: one of those listed, never a
/// path given. `path`: where the page showed it; another file that has the name by now is not it.
pub fn file_of(index: &ModelIndex, facts: &Value, body: &Map<String, Value>) -> Option<PathBuf> {
    let kind = text(body, "kind");
    index.model_path(kind, &models::folders_of(facts, kind), text(body, "file")).filter(|path| as_shown(body.get("path"), path))
}

/// Whether a file is the one that was shown; without a word of it, it is.
fn as_shown(shown: Option<&Value>, path: &Path) -> bool {
    shown.and_then(Value::as_str).is_none_or(|shown| same_place(shown, &path.to_string_lossy()))
}

impl Shelf {
    /// Files that went into the bin, kept for POST /models/restore: what it is asked for with.
    pub fn undo(&self, since: SystemTime, files: Vec<PathBuf>, needed: Vec<PathBuf>) -> String {
        let token = crate::new_id();
        let mut kept = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        kept.push(Gone { token: token.clone(), since, files, needed });
        let over = kept.len().saturating_sub(KEPT);
        kept.drain(..over);
        token
    }

    /// POST /models/delete {"kind", "files", "paths", "sure", "forever"}. `paths`: where the page showed
    /// each file; nothing goes where another file has the name by now. What the user should know before is
    /// asked back (`ask`): that a model is loaded, or lies where other programs read it too; and apart
    /// from that, that the bin does not take one and it would go for good.
    #[allow(clippy::too_many_arguments)]
    pub fn answer_delete(&self, index: &ModelIndex, facts: &Value, root: &Path, data: &Path, line: &Line, free: &LetGo, body: &Map<String, Value>) -> (u16, Value) {
        let kind = text(body, "kind");
        let folders = models::folders_of(facts, kind);
        let mut asked: Vec<&str> = body.get("files").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
        let mut seen = std::collections::HashSet::new();
        asked.retain(|file| seen.insert(*file));
        if asked.len() > MOST {
            return (400, json!({"error": format!("At most {MOST} models are deleted at once.")}));
        }
        let shown = body.get("paths").and_then(Value::as_object);
        let here: Vec<(&str, PathBuf)> = if models::KINDS.contains(&kind) {
            // One the shelf shows no more is told by its path: a download may lie under a name that was not read yet.
            asked.iter().filter_map(|file| Some((*file, index.model_path(kind, &folders, file).or_else(|| index.model_path(kind, &folders, &under(&folders, file)?))?))).collect()
        } else {
            // A part or a tool's model has no list on the shelf: it is named by its path, and is one only in a folder of its kind.
            let all = models::named_under(&models::download_folders_of(facts, kind));
            asked.iter().filter_map(|file| Some((*file, all.iter().find(|(_, path)| models::is_model(&path.to_string_lossy()) && same_place(&path.to_string_lossy(), file))?.1.clone()))).collect()
        };
        if here.iter().any(|(file, path)| !as_shown(shown.and_then(|shown| shown.get(*file)), path)) {
            return (409, json!({"error": "The files have changed since they were shown. Look at the list again."}));
        }
        let found: Vec<(&str, PathBuf)> = here.into_iter().filter_map(|(file, path)| {
            // Where it really lies: the bin of that disk is the one it goes to, and it is noted there under that path.
            let real = models::realpath(path.parent()?)?.join(path.file_name()?);
            Some((file, real))
        }).collect();
        if found.is_empty() {
            return (404, json!({"error": NONE}));
        }
        let loaded = |file: &str| kind == "checkpoints" && facts["model"].as_str().is_some_and(|model| names(kind, file, model));
        let mut jobs: Vec<String> = found.iter().flat_map(|(file, _)| line.using(&|said| asked_for(kind, file, facts, said), loaded(file))).collect();
        if !jobs.is_empty() {
            jobs.sort();
            jobs.dedup();
            return (200, json!({"ask": {"jobs": jobs}}));
        }
        let yes = |key: &str| body.get(key) == Some(&json!(true));
        let outside: Vec<String> = found.iter().filter(|(_, path)| storage::outside(root, data, path)).filter_map(|(_, path)| Some(path.parent()?.to_string_lossy().into_owned())).collect();
        let loaded: Vec<&str> = found.iter().map(|(file, _)| *file).filter(|file| loaded(file)).collect();
        // A set that works now would lack it. Of what the shelf lists the user knows what it is.
        let sets = if models::KINDS.contains(&kind) { Vec::new() } else { crate::kits::whole_with(&found.iter().map(|(_, path)| path.as_path()).collect::<Vec<_>>(), facts) };
        if !yes("sure") && (!outside.is_empty() || !loaded.is_empty() || !sets.is_empty()) {
            let mut folders = outside;
            folders.sort();
            folders.dedup();
            return (200, json!({"ask": {"loaded": loaded, "folders": folders, "sets": sets}}));
        }
        // All of them together: a bin that is full throws out for good what came first.
        let fits = recycle::fits(&found.iter().map(|(_, path)| own_beside(path)).collect::<Vec<_>>());
        let lost: Vec<&(&str, PathBuf)> = found.iter().zip(fits).filter(|(_, fits)| !fits).map(|(one, _)| one).collect();
        if !lost.is_empty() && !yes("forever") {
            let bytes: u64 = lost.iter().filter_map(|(_, path)| std::fs::metadata(path).ok()).map(|about| about.len()).sum();
            return (200, json!({"ask": {"forever": lost.iter().map(|(file, _)| file).collect::<Vec<_>>(), "bytes": bytes}}));
        }
        let forever: Vec<&str> = lost.iter().map(|(file, _)| *file).collect();
        let own = free(&found.iter().map(|(_, path)| path.clone()).collect::<Vec<_>>());
        let mut held = Vec::new();
        let (since, mut binned, mut needed, mut deleted, mut left) = (SystemTime::now(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for (file, path) in &found {
            let bin = !forever.contains(file);
            let all = own_beside(path);
            // The model first: while another program holds it, what lies beside it stays too.
            if !held::delete(std::slice::from_ref(path), bin).is_empty() {
                left.push(*file);
                held.push(path.clone());
                continue;
            }
            recycle::delete(&all[1..], bin);
            deleted.push(*file);
            if bin {
                binned.extend(all.into_iter().filter(|one| !one.exists()));
                needed.push(path.clone());
            }
        }
        if deleted.is_empty() {
            return held::not_deleted(&held, &own);
        }
        let all_binned = deleted.iter().all(|file| !forever.contains(file));
        let undo = if binned.is_empty() { String::new() } else { self.undo(since, binned, needed) };
        (200, json!({"deleted": deleted, "left": left, "by": if held.is_empty() { Vec::new() } else { held::holders(&held, &own) }, "binned": all_binned, "undo": undo}))
    }

    /// POST /models/restore {"undo"}: what a deletion took, out of the bin and back in its place.
    pub fn answer_restore(&self, body: &Map<String, Value>) -> (u16, Value) {
        let mut kept = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let gone = kept.iter().position(|gone| gone.token == text(body, "undo")).map(|at| kept.remove(at));
        let Some(gone) = gone else {
            return (404, json!({"error": "It can no longer be brought back here. Look in the Recycle Bin."}));
        };
        let left = recycle::bring_back(&gone.files, gone.since);
        if left.iter().any(|path| gone.needed.contains(path)) {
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
            // [MODEL-224] A model of two files is asked for by the name of the pair, or of its other half.
            ("checkpoints", "wan/wan2.2_i2v_high_noise_14B_fp8.safetensors", "wan/wan2.2_i2v_14B_fp8 (high + low noise)", true),
            ("checkpoints", "wan/wan2.2_i2v_low_noise_14B_fp8.safetensors", "wan/wan2.2_i2v_14B_fp8 (high + low noise)", true),
            ("checkpoints", r"wan\Wan2.2-I2V-A14B-LowNoise-Q6_K.gguf", "wan/Wan2.2-I2V-A14B-Q6_K (high + low noise)", true),
            ("checkpoints", "high_noise.safetensors", "Wan 2.2 (high + low noise)", true),
            ("checkpoints", "a/wan2.2_i2v_low_noise.safetensors", "a/wan2.2_i2v_high_noise.safetensors", true),
            ("checkpoints", "wan2.2_t2v_high_noise_14B_fp8.safetensors", "wan2.2_i2v_14B_fp8 (high + low noise)", false),
            ("checkpoints", "wan2.2_i2v_14B_fp8.safetensors", "wan2.2_i2v_14B_fp8 (high + low noise)", false),
            ("checkpoints", "style-high.safetensors", "style-low.safetensors", false),
            ("loras", "StyleLow.safetensors", "StyleHigh", true),
            ("loras", "style_LN.safetensors", "style_HN", true),
            ("loras", "Glow.safetensors", "Ghigh", false),
            ("loras", "Ink.safetensors", "Ink high", false),
        ] {
            assert_eq!(names(kind, file, said), wanted, "{kind} {file} in {said}");
        }
        // [MODEL-255] By the name it was trained under too.
        let facts = json!({"loras": ["Ink", "fog"], "loraAliases": {"Ink_Train": "Ink", "fog": "Ink"}});
        for (said, wanted) in [("a cat, <lora:ink_train:1>", true), ("ink_train", true), ("<lora:fog:1>", false), ("<lora:ink_trainer:1>", false)] {
            assert_eq!(asked_for("loras", "style/Ink.safetensors", &facts, said), wanted, "{said}");
        }
    }
}
