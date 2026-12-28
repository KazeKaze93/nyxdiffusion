//! The folders models are read from (Settings, Model folders): GET /models/folders tells the one in
//! use and those added to it, POST /models/folders/look {"folder"} what a folder has and by whose
//! names, POST /models/folders/add {"folder", "kind"} adds it, POST /transfer/disconnect takes it off.
//!
//! A folder is added where it stands: nothing in it is copied, moved or changed, and taking it off
//! leaves every file. What is added is named in `model-folders.json`, as a WebUI's folders are
//! (transfer.rs), and the engine reads it without a restart.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::transfer::{self, connected, models_under, read_now};
use crate::models;

type Kinds = &'static [(&'static str, &'static [&'static str])];

/// ComfyUI's folders of models by kind.
const COMFYUI: Kinds = &[
    ("checkpoints", &["checkpoints"]), ("loras", &["loras"]), ("embeddings", &["embeddings"]), ("diffusion_models", &["diffusion_models", "unet"]),
    ("text_encoders", &["text_encoders", "clip"]), ("vae", &["vae"]), ("controlnet", &["controlnet"]), ("upscale_models", &["upscale_models"]),
    ("clip_vision", &["clip_vision"]), ("audio_encoders", &["audio_encoders"]), ("model_patches", &["model_patches"]), ("latent_upscale_models", &["latent_upscale_models"]),
];
/// Stability Matrix's (nyxdiffusion/engine.py, SM_LAYOUT).
const STABILITY_MATRIX: Kinds = &[
    ("checkpoints", &["StableDiffusion"]), ("loras", &["Lora", "LyCORIS"]), ("embeddings", &["Embeddings"]), ("diffusion_models", &["DiffusionModels"]),
    ("text_encoders", &["TextEncoders"]), ("vae", &["VAE"]), ("controlnet", &["ControlNet", "T2IAdapter"]), ("upscale_models", &["ESRGAN", "RealESRGAN", "SwinIR"]),
    ("clip_vision", &["ClipVision"]), ("audio_encoders", &["AudioEncoders"]), ("model_patches", &["ModelPatches"]), ("latent_upscale_models", &["LatentUpscaleModels"]),
];
/// What a folder of models without such names may be said to hold.
const PLAIN: [&str; 8] = ["checkpoints", "loras", "embeddings", "diffusion_models", "text_encoders", "vae", "controlnet", "upscale_models"];

/// By whose names a folder of models is laid out.
pub fn layout(folder: &Path) -> Option<&'static str> {
    let any = |names: &[&str]| names.iter().any(|name| folder.join(name).is_dir());
    if transfer::is_models(folder) && !folder.join("StableDiffusion").is_dir() {
        Some("webui")
    } else if any(&["StableDiffusion", "Lora", "DiffusionModels"]) {
        Some("stability-matrix")
    } else if any(&["checkpoints", "loras", "diffusion_models", "unet"]) {
        Some("comfyui")
    } else {
        None
    }
}

/// The folders of each kind in a folder laid out so; those that are there, each once by where it is.
fn places(folder: &Path, layout: &str) -> Vec<(&'static str, PathBuf)> {
    let named: Vec<(&'static str, PathBuf)> = match layout {
        "webui" => transfer::model_places(folder).into_iter().flat_map(|(kind, all)| all.into_iter().map(move |one| (kind, one))).collect(),
        _ => (if layout == "comfyui" { COMFYUI } else { STABILITY_MATRIX }).iter()
            .flat_map(|(kind, names)| names.iter().map(|name| (*kind, folder.join(name)))).collect(),
    };
    let mut seen: Vec<(&str, PathBuf)> = Vec::new();
    named.into_iter().filter(|(kind, one)| {
        let Ok(real) = std::fs::canonicalize(one) else { return false };
        let fresh = real.is_dir() && !seen.contains(&(*kind, real.clone()));
        seen.push((*kind, real));
        fresh
    }).collect()
}

/// What kind a folder is named for, "" for a name that says nothing.
fn kind_named(folder: &Path) -> &'static str {
    let Some(name) = folder.file_name().map(|name| name.to_string_lossy().to_lowercase()) else { return "" };
    let webui = [("checkpoints", "stable-diffusion"), ("loras", "lora"), ("text_encoders", "text_encoder")];
    let all = COMFYUI.iter().chain(STABILITY_MATRIX).flat_map(|(kind, names)| names.iter().map(move |one| (*kind, *one))).chain(webui);
    all.into_iter().find(|(kind, one)| one.eq_ignore_ascii_case(&name) && PLAIN.contains(kind)).map_or("", |(kind, _)| kind)
}

struct Look {
    folder: PathBuf,
    layout: &'static str,
    /// The folders by kind, with how many models each has and whether it is read already.
    places: Vec<(&'static str, PathBuf, usize, bool)>,
}

fn look(facts: &Value, body: &Map<String, Value>) -> Result<Look, (u16, Value)> {
    let refused = |why: &str| Err((400, json!({"error": why})));
    let given = body.get("folder").and_then(Value::as_str).unwrap_or_default().trim().trim_matches('"');
    let folder: PathBuf = Path::new(given).components().collect(); // with the separators of this system
    if !folder.is_absolute() || !folder.is_dir() {
        return refused("That folder is not there.");
    }
    // The program's own folder is chosen as often as the models/ in it; a WebUI has both.
    let inner = folder.join("models");
    let (folder, laid) = match layout(&folder) {
        Some(found) => (folder, found),
        None => match layout(&inner) {
            Some(found) => (inner, found),
            None => (folder, ""),
        },
    };
    let kind = body.get("kind").and_then(Value::as_str).unwrap_or_default();
    let all = if !laid.is_empty() {
        places(&folder, laid)
    } else if let Some(kind) = PLAIN.iter().find(|one| **one == kind) {
        vec![(*kind, folder.clone())]
    } else {
        Vec::new()
    };
    let places = all.into_iter().map(|(kind, one)| {
        let real = std::fs::canonicalize(&one).unwrap_or(one.clone());
        let read = read_now(facts, kind).iter().any(|root| real.starts_with(root));
        let count = models_under(&one).len();
        (kind, one, count, read)
    }).collect();
    Ok(Look { folder, layout: laid, places })
}

/// POST /models/folders/look {"folder", "kind"}: `layout` "" is a folder without the names of any
/// program, where `kind` is what its name says it holds, and `models` how many lie in it.
pub fn answer_look(facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let look = match look(facts, body) {
        Ok(look) => look,
        Err(refused) => return refused,
    };
    let count = if look.layout.is_empty() { models_under(&look.folder).len() } else { look.places.iter().map(|one| one.2).sum() };
    let kinds: Vec<Value> = look.places.iter().map(|(kind, folder, count, read)| json!({"kind": kind, "folder": folder.to_string_lossy(), "models": count, "read": read})).collect();
    (200, json!({"folder": look.folder.to_string_lossy(), "layout": look.layout, "kind": kind_named(&look.folder), "models": count, "kinds": kinds}))
}

/// POST /models/folders/add {"folder", "kind"}: `kind` for one without the names of any program.
pub fn answer_add(data: &Path, lock: &Mutex<()>, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let look = match look(facts, body) {
        Ok(look) => look,
        Err(refused) => return refused,
    };
    if look.places.is_empty() {
        return (400, json!({"error": "Choose what kind of models is in this folder."}));
    }
    let mut folders: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (kind, folder, ..) in look.places.iter().filter(|one| !one.3) {
        folders.entry(kind.to_string()).or_default().push(folder.to_string_lossy().into_owned());
    }
    if folders.is_empty() {
        return (400, json!({"error": "The models of this folder are listed here already."}));
    }
    if let Err(refused) = transfer::connect(data, lock, &look.folder.to_string_lossy(), folders) {
        return refused;
    }
    let count: usize = look.places.iter().filter(|one| !one.3).map(|one| one.2).sum();
    (200, json!({"folder": look.folder.to_string_lossy(), "models": count}))
}

/// GET /models/folders: `folder` is the one chosen at the set-up, "" while the engine has none.
pub fn answer_list(data: &Path, facts: &Value) -> (u16, Value) {
    let added: Vec<Value> = connected(data).iter().map(|(program, kinds)| {
        let kinds: Vec<(String, Vec<PathBuf>)> = kinds.as_object().into_iter().flatten()
            .map(|(kind, all)| (kind.clone(), all.as_array().into_iter().flatten().filter_map(Value::as_str).map(PathBuf::from).collect())).collect();
        let there = Path::new(program).is_dir();
        let counts: Vec<Value> = kinds.iter().map(|(kind, all)| json!({"kind": kind, "models": all.iter().map(|one| models_under(one).len()).sum::<usize>()})).collect();
        // Of one name in two folders the engine loads the first: the others are not in the lists.
        let hidden: usize = if there { kinds.iter().flat_map(|(kind, all)| all.iter().map(move |one| (kind, one))).map(|(kind, one)| {
            let read = models::download_folders_of(facts, kind);
            read.iter().position(|folder| Path::new(folder) == one).map_or(0, |at| models::hidden(&read[..=at]))
        }).sum() } else { 0 };
        json!({"folder": program, "there": there, "kinds": counts, "hidden": hidden})
    }).collect();
    let main = models::main_folder(facts).map(|main| main.to_string_lossy().into_owned()).unwrap_or_default();
    (200, json!({"folder": main, "added": added}))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [MODEL-060] The names of each program are known, also from the folder around its models.
    #[test]
    fn a_folder_is_read_by_the_names_of_its_program() {
        let root = std::env::temp_dir().join(format!("nyxd-folders-{}", crate::new_id()));
        let put = |path: &str| {
            let path = root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"x").unwrap();
        };
        for path in ["comfy/models/checkpoints/a.safetensors", "comfy/models/unet/deep/b.gguf", "comfy/models/clip/c.safetensors", "comfy/models/notes/d.safetensors",
                     "sm/Models/StableDiffusion/a.safetensors", "sm/Models/TextEncoders/t.safetensors", "webui/webui.py", "webui/modules/x.py",
                     "webui/models/Stable-diffusion/a.ckpt", "webui/embeddings/e.pt", "loose/Loras/x.safetensors", "loose/readme.txt"] {
            put(path);
        }
        let told = |folder: &str, kind: &str| {
            let body = json!({"folder": root.join(folder).to_string_lossy(), "kind": kind});
            let (status, answer) = answer_look(&json!({}), body.as_object().unwrap());
            assert_eq!(status, 200, "{answer}");
            let kinds: Vec<String> = answer["kinds"].as_array().unwrap().iter().map(|one| format!("{}={}", one["kind"].as_str().unwrap(), one["models"])).collect();
            (answer["layout"].as_str().unwrap().to_string(), answer["kind"].as_str().unwrap().to_string(), answer["models"].as_u64().unwrap(), kinds.join(" "))
        };
        let of = |layout: &str, kind: &str, count: u64, kinds: &str| (layout.to_string(), kind.to_string(), count, kinds.to_string());
        assert_eq!(told("comfy", ""), of("comfyui", "", 3, "checkpoints=1 diffusion_models=1 text_encoders=1"));
        assert_eq!(told("comfy/models", ""), told("comfy", ""));
        if cfg!(windows) {
            assert_eq!(told("sm", ""), of("stability-matrix", "", 2, "checkpoints=1 text_encoders=1"));
        }
        assert_eq!(told("webui", ""), of("webui", "", 2, "checkpoints=1 embeddings=1"));
        assert_eq!(told("loose/Loras", ""), of("", "loras", 1, ""));
        assert_eq!(told("loose/Loras", "vae"), of("", "loras", 1, "vae=1"));
        assert_eq!(told("comfy/models/notes", "nonsense"), of("", "", 1, ""));
        assert_eq!(answer_look(&json!({}), json!({"folder": "loras"}).as_object().unwrap()).0, 400);
        std::fs::remove_dir_all(root).unwrap();
    }
}
