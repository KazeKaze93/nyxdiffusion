//! The host's model files, as nyxdiffusion/model_index.py says them (the models group, stage 1):
//! what a checkpoint, a LoRA or an embedding is, from what lies beside it (the sidecar .json,
//! a preview) and from the start of a .safetensors file, never by loading it. Kept in the cache
//! file the engine keeps too (models-index.json, by path, size and time), under its lock file,
//! so a folder of hundreds of LoRAs is read once by either program.
//!
//! The folders of each kind are the engine's (ComfyUI's own, extra_model_paths.yaml's
//! included): they come with the host's facts ("modelFolders"). NyxDiffusion's own notes on a
//! model (model-notes.json, model_notes.py) are read and changed here as well, under the lock
//! file the engine's ModelNotes holds. GET /models, GET /models/{kind}/picture and
//! POST /models/note answer as Works.answer_models, Works.model_picture and
//! Works.answer_model_note did; tests/test_models_read_rust.py and
//! tests/test_models_notes_rust.py hold the two to one answer.
//!
//! A kind's list, once made, is kept with a watch on every folder walked for it (one by one,
//! so folders linked in from elsewhere are watched too): it is made again only when something
//! in them changes, when the cache file changes (the engine wrote it, or it was damaged), when a
//! minute has gone by (a network drive may send no word), or always when the folders cannot be
//! watched or one of them is not there.

use std::collections::{HashMap, HashSet};
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use notify::Watcher as _;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::library::{lora_key, model_file, truthy, Use};
use crate::lockfile::Held;
use crate::py;
use crate::words::{plain, Words};

pub const KINDS: [&str; 3] = ["checkpoints", "loras", "embeddings"];
const EXTENSIONS: [&str; 7] = [".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".sft"];
const PICTURES: [&str; 8] = [".preview.png", ".preview.jpg", ".preview.jpeg", ".preview.webp", ".png", ".jpg", ".jpeg", ".webp"];
/// The longer side of a preview kept for a model.
const PREVIEW_SIDE: u32 = 1024;
const MOST_HEADER: u64 = 32 * 1024 * 1024;
const MOST_TAGS: usize = 30;
const CACHE_VERSION: f64 = 15.0;

/// The media type of a preview by its ending (model_index.PICTURE_TYPES).
pub fn picture_type(path: &Path) -> &'static str {
    match path.extension().map(|ending| ending.to_string_lossy().to_lowercase()).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        _ => "application/octet-stream",
    }
}

// ------------------------------------------------------------------ paths as Python has them

/// `os.path.realpath` of a path that is there (links and junctions followed, the system's own
/// spelling), or None.
pub fn realpath(path: &Path) -> Option<PathBuf> {
    let found = std::fs::canonicalize(path).ok()?;
    let text = found.to_string_lossy();
    Some(match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.starts_with(r"UNC\") => PathBuf::from(format!(r"\\{}", &rest[4..])),
        Some(rest) => PathBuf::from(rest),
        None => found,
    })
}

pub(crate) fn is_model(name: &str) -> bool {
    let lower = name.to_lowercase();
    EXTENSIONS.iter().any(|ending| lower.ends_with(ending))
}

/// `int(os.stat(path).st_mtime)`: the seconds as Python's float holds them, cut to a whole.
fn seconds(when: std::io::Result<SystemTime>) -> i64 {
    let Ok(when) = when else { return 0 };
    match when.duration_since(SystemTime::UNIX_EPOCH) {
        Ok(since) => (since.as_secs() as f64 + f64::from(since.subsec_nanos()) * 1e-9) as i64,
        Err(before) => -((before.duration().as_secs() as f64 + f64::from(before.duration().subsec_nanos()) * 1e-9) as i64),
    }
}

/// The folders of a kind, each once by where it really is; those not there left out
/// (ModelIndex.roots).
pub fn roots(folders: &[String]) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = Vec::new();
    for folder in folders {
        if let Some(real) = realpath(Path::new(folder)) {
            if real.is_dir() && !found.contains(&real) {
                found.push(real);
            }
        }
    }
    found
}

/// What a file is asked for by, from its folder: on Windows whatever the case of its letters.
fn name_in(root: &Path, path: &Path) -> String {
    let name = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
    if cfg!(windows) { name.to_lowercase() } else { name }
}

/// How many models of the last of these folders are not listed, as an earlier one has a file of the
/// same name at the same place.
pub fn hidden(folders: &[String]) -> usize {
    let Some(last) = folders.last().and_then(|last| realpath(Path::new(last))) else { return 0 };
    let mut names = HashSet::new();
    walked_files(&roots(folders)).0.iter().filter(|(root, path)| !names.insert(name_in(root, path)) && *root == last).count()
}

/// (root, path) of every model file of the folders, following linked folders, each file once
/// by where it really is (ModelIndex.files: os.walk, the files of a folder in name order), and
/// every folder walked for them, by where it really is, with its time from before it was read.
fn walked_files(roots: &[PathBuf]) -> (Vec<(PathBuf, PathBuf)>, Vec<Walked>) {
    fn walk(root: &Path, folder: &Path, seen: &mut Vec<PathBuf>, walked: &mut Vec<Walked>, found: &mut Vec<(PathBuf, PathBuf)>) {
        // A folder reached a second time (a link back up) is not walked again: its files are
        // already in, and Python's walk would not end.
        if let Some(real) = realpath(folder) {
            if walked.iter().any(|(one, _)| *one == real) {
                return;
            }
            let time = time_of(&real);
            walked.push((real, time));
        }
        let Ok(entries) = std::fs::read_dir(folder) else { return };
        let (mut folders, mut names) = (Vec::new(), Vec::new());
        for entry in entries.flatten() {
            let path = entry.path();
            if std::fs::metadata(&path).is_ok_and(|meta| meta.is_dir()) {
                folders.push(path);
            } else {
                names.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        names.sort();
        for name in names {
            if is_model(&name) {
                let path = folder.join(&name);
                let real = realpath(&path).unwrap_or_else(|| path.clone());
                if !seen.contains(&real) {
                    seen.push(real);
                    found.push((root.to_path_buf(), path));
                }
            }
        }
        for inner in folders {
            walk(root, &inner, seen, walked, found);
        }
    }
    let (mut seen, mut found, mut all) = (Vec::new(), Vec::new(), Vec::<Walked>::new());
    for root in roots {
        let mut walked = Vec::new();
        walk(root, root, &mut seen, &mut walked, &mut found);
        for folder in walked {
            if !all.iter().any(|(one, _)| *one == folder.0) {
                all.push(folder);
            }
        }
    }
    (found, all)
}

/// A folder walked, and its time (`time_of`) from before its files were read.
type Walked = (PathBuf, Option<SystemTime>);

/// When a folder last had something added, removed or renamed in it. None when that cannot be told: also
/// when it was only just now, as what comes in the same moment would leave the time as it is.
fn time_of(folder: &Path) -> Option<SystemTime> {
    let time = std::fs::metadata(folder).and_then(|meta| meta.modified()).ok()?;
    SystemTime::now().duration_since(time).map_or(true, |since| since > SAME_MOMENT).then_some(time)
}

/// How far apart two changes of a folder must be to leave different times: Linux stamps by its own tick.
const SAME_MOMENT: Duration = Duration::from_millis(50);

/// How long a kept list is used without a word from its folders.
const KEPT_FOR: Duration = Duration::from_secs(60);
/// Lists kept at most (one per kind and set of folders).
const MOST_KEPT: usize = 16;

/// A kind's list as last made, sorted, with the watch on its folders.
struct Listing {
    made: Vec<(Value, PathBuf)>,
    at: Instant,
    /// The cache file as it was when the list was made.
    index: Option<(SystemTime, u64)>,
    changed: Arc<AtomicBool>,
    /// The folders by their times. The watch tells of a change a little after it, and it begins after the
    /// folders were read: a model put there and asked for at once would not be listed.
    folders: Vec<Walked>,
    _watch: notify::RecommendedWatcher,
}

impl Listing {
    fn holds(&self, index: Option<(SystemTime, u64)>) -> bool {
        !self.changed.load(Ordering::SeqCst)
            && self.at.elapsed() < KEPT_FOR
            && self.index == index
            && self.folders.iter().all(|(folder, time)| time.is_some() && std::fs::metadata(folder).and_then(|meta| meta.modified()).ok() == *time)
    }
}

/// A watch on each folder (not into its subfolders, which are watched themselves) that marks
/// `changed` on any change: a file or folder made, removed, renamed or written. Reading is no
/// change. None when a folder cannot be watched.
fn watch(folders: &[Walked], changed: Arc<AtomicBool>) -> Option<notify::RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if !matches!(event, Ok(notify::Event { kind: notify::EventKind::Access(_), .. })) {
            changed.store(true, Ordering::SeqCst);
        }
    })
    .ok()?;
    for (folder, _) in folders {
        watcher.watch(folder, notify::RecursiveMode::NonRecursive).ok()?;
    }
    Some(watcher)
}

// ------------------------------------------------------------------ what a file says

/// (metadata, tensor names) of a .safetensors file's header; nothing for another file or a bad
/// header (model_index.read_safetensors).
fn read_header(path: &Path) -> (Map<String, Value>, Vec<String>) {
    let (meta, header) = read_shapes(path);
    (meta, header.keys().cloned().collect())
}

/// (metadata, {tensor name: what the header says of it}) (model_index.read_safetensors_shapes).
fn read_shapes(path: &Path) -> (Map<String, Value>, Map<String, Value>) {
    let name = path.to_string_lossy().to_lowercase();
    if !(name.ends_with(".safetensors") || name.ends_with(".sft")) {
        return (Map::new(), Map::new());
    }
    let read = || -> Option<Map<String, Value>> {
        let mut source = std::fs::File::open(path).ok()?;
        let mut length = [0u8; 8];
        source.read_exact(&mut length).ok()?;
        let length = u64::from_le_bytes(length);
        if length == 0 || length > MOST_HEADER {
            return None;
        }
        let mut header = Vec::new();
        source.take(length).read_to_end(&mut header).ok()?;
        match serde_json::from_str::<Value>(std::str::from_utf8(&header).ok()?).ok()? {
            Value::Object(header) => Some(header),
            _ => None,
        }
    };
    let Some(mut header) = read() else { return (Map::new(), Map::new()) };
    let meta = match header.remove("__metadata__") {
        Some(Value::Object(found)) => found.iter().map(|(key, value)| (key.clone(), Value::String(py::py_str(value)))).collect(),
        _ => Map::new(),
    };
    (meta, header)
}

fn patterns(table: &'static OnceLock<Vec<(Regex, &'static str)>>, given: &[(&str, &'static str)]) -> &'static [(Regex, &'static str)] {
    table.get_or_init(|| given.iter().map(|(pattern, name)| (Regex::new(pattern).unwrap(), *name)).collect())
}

/// What the tensors' names say a file is for, when the metadata does not (BY_TENSORS).
fn base_by_tensors(names: &[String]) -> &'static str {
    static TABLE: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let table = patterns(
        &TABLE,
        &[
            // Not models of pictures, though some of them lie among the checkpoints.
            (r"hk_music_token_pair_proj|(^|\.)to_global_embed\.0\.weight$", "Audio"),
            (r"^model\.blocks\.0\.attn1\.k_norm\.weight$", "3D"),
            (r"(^|\.)patchify_proj\.weight$|individual_token_refiner|(^|\.)adaln_t_table$|(^|\.)audio_patch_proj\.", "Video"),
            (r"(^|\.)img2shape\.", "3D"),
            (r"^(model\.diffusion_model\.)?decoder\.condition_embedder\.", "Audio"),
            // Wan, a whole model or a LoRA: its layers are q, k, v, o, where Anima's are q_proj, k_proj.
            (r"(^|[._])blocks[._]\d+[._](self|cross)_attn[._](q|k|v|o|k_img|v_img)\.", "Video"),
            // A LoRA of MiniMax H3, and one of LTX with sound.
            (r"(^|[._])blocks[._]\d+[._]attn[._]qkv_proj[._]|(^|[._])transformer_blocks[._]\d+[._](audio_attn\d|audio_to_video_attn|video_to_audio_attn)[._]", "Video"),
            (r"txt_in\.text_norm|img_mlp[._]gate_(up|layer)", "Qwen-Image 2.1"),
            // Krea 2, a whole model or a LoRA, by its own names or those of diffusers (text_fusion, attn.to_gate).
            (r"(^|[._])(txtfusion|text_fusion)[._]|(^|[._])blocks[._]\d+[._]attn[._]((wq|wk|wv|wo)[._]|to_gate(\.|_lora))", "Krea 2"),
            // MOSS-Image, a whole model or a LoRA: its q, k, v and o stand under "proj".
            (r"shared_block_modulation|(^|[._])layers[._]\d+[._]proj[._](ffn_up_gate|ffn_down|qkv|q|k|v|o)[._]", "MOSS-Image"),
            // Ideogram 4, a whole model or a LoRA: Z-Image's say attention.out.
            (r"(^|[._])layers[._]\d+[._](attention[._]o[._]|adaln_modulation[._]lora)|(^|[._])(embed_image_indicator|llm_cond_proj)[._]", "Ideogram 4"),
            // ERNIE-Image, a whole model or a LoRA.
            (r"(^|[._])layers[._]\d+[._](self_attention[._]to_(q|k|v|out)|mlp[._]linear_fc2)[._]", "ERNIE-Image"),
            // HunyuanVideo's LoRAs: FLUX.1's blocks, one more of each, their layers called otherwise.
            (r"(^|[._])double_blocks[._]19[._]|(^|[._])single_transformer_blocks[._]3[89][._]attn[._]to_[qkv][._]|(^|[._])(double|single)_blocks[._]\d+[._](((img|txt)_mod|modulation)[._]linear|(img|txt)_mlp[._]fc[12])[._]", "Video"),
            // FLUX.3, a whole model or a LoRA: before FLUX.2 and FLUX.1, whose blocks diffusers calls the same.
            (r"(^|[._])(content_mode_blocks|txt_mode_blocks|mode_blocks[._]image(_cond)?)[._]|(^|[._])(early|single)_stream_modulations[._]|(^|[._])single_blocks[._]\d+[._]((q|k|v)_proj|qkv|attn_out|mlp_(in|out))[._]|(^|[._])single_transformer_blocks[._]\d+[._]ff[._]linear_(in|out)[._]", "FLUX.3"),
            // FLUX.2 and FLUX.1, a whole model or a LoRA (kohya, diffusers, ai-toolkit, XLabs). FLUX.1 has a modulation in
            // each block and 19 double blocks, FLUX.2 has 8 at most; where the names say neither, flux_line tells.
            (r"double_stream_modulation_img|(^|[._])single_transformer_blocks[._]\d+[._]attn[._]to_qkv_mlp_proj[._]|(^|[._])transformer_blocks[._]\d+[._]ff(_context)?[._]linear_(in|out)[._]", "FLUX.2"),
            (r"distilled_guidance_layer", "Chroma"),
            (r"(^|[._])(double|single)_blocks[._]\d+[._](((img|txt)_mod|modulation)[._]lin[._]|processor[._](qkv|proj)_lora)|(^|[._])double_blocks[._](8|9|1[0-8])[._](img|txt)_(attn|mlp)[._]|(^|[._])single_transformer_blocks[._]\d+[._](attn[._]to_[qkv]|proj_mlp|proj_out|norm[._]linear)[._]", "FLUX.1"),
            (r"cap_embedder|context_refiner", "Z-Image"),
            (r"llm_adapter|^net\.blocks\.|lora_unet_blocks_\d+_cross_attn", "Anima"),
            (r"^conditioner\.embedders\.1\.|^lora_te2_", "SDXL"),
            (r"^cond_stage_model\.model\.", "SD 2"),
            (r"^cond_stage_model\.transformer\.|^lora_te_|^lora_te1_|lora_unet_down_blocks_", "SD 1.5"),
        ],
    );
    table.iter().find(|(pattern, _)| names.iter().any(|name| pattern.is_match(name))).map_or("", |(_, name)| name)
}

/// "FLUX.1" or "FLUX.2" for a LoRA whose names fit both, by how long the side of a layer is that FLUX.1
/// has; "" where it has none of those layers (flux_line).
fn flux_line(tensors: &Map<String, Value>) -> &'static str {
    static TABLE: OnceLock<Vec<(Regex, usize, u64)>> = OnceLock::new();
    let table = TABLE.get_or_init(|| {
        [
            (r"(^|[._])single_blocks[._]\d+[._]linear1[._]lora(_up|\.up|_B)(\.default)?\.weight$", 0, 21504),
            (r"(^|[._])single_blocks[._]\d+[._]linear2[._]lora(_down|\.down|_A)(\.default)?\.weight$", 1, 15360),
            (r"(^|[._])double_blocks[._]\d+[._](img|txt)_mlp[._]0[._]lora(_up|\.up|_B)(\.default)?\.weight$", 0, 12288),
        ]
        .map(|(pattern, side, length)| (Regex::new(pattern).unwrap(), side, length))
        .into()
    });
    for (name, about) in tensors {
        for (test, side, length) in table {
            if let (true, Some([first, second])) = (test.is_match(name), about["shape"].as_array().map(Vec::as_slice)) {
                return if [first, second][*side].as_u64() == Some(*length) { "FLUX.1" } else { "FLUX.2" };
            }
        }
    }
    ""
}

/// Whether a LoRA that reads as one of FLUX.1 is of Chroma, which has the same blocks but for the modulation
/// in each: that is `said` of it, and it changes nothing Chroma has not (chroma_line).
fn chroma_line(tensors: &Map<String, Value>, said: &[&str]) -> bool {
    static TESTS: OnceLock<[Regex; 2]> = OnceLock::new();
    let [told, flux] = TESTS.get_or_init(|| {
        [r"(^|[^a-z])chroma(hd|flash)?([^a-z]|$)", r"(^|[._])((img|txt)_mod|modulation|norm1(_context)?|norm|guidance_in|vector_in|time_text_embed|lora_te1)[._]"]
            .map(|pattern| Regex::new(pattern).unwrap())
    });
    said.iter().any(|one| told.is_match(&one.to_lowercase())) && !tensors.keys().any(|name| flux.is_match(name))
}

/// The video models a LoRA is made for, by a layer's name and how wide it is: the lines by width,
/// that of 0 for any (VIDEO_LINES).
const VIDEO_LINES: [(&str, &[(u64, &str)]); 6] = [
    (r"(^|[._])blocks[._]\d+[._]attn[._]qkv_proj[._]", &[(0, "MiniMax H3")]),
    (r"(^|[._])blocks[._]\d+[._](attn[._]out_proj|mlp[._]fc[12])[._]", &[(7168, "MiniMax H3"), (5376, "MiniMax H3"), (14336, "MiniMax H3")]),
    (r"(^|[._])transformer_blocks[._]\d+[._](audio_attn\d|audio_to_video_attn|video_to_audio_attn)[._]", &[(0, "LTX-2")]),
    (r"(^|[._])blocks[._]\d+[._](self|cross)_attn[._](q|k|v)[._]", &[(5120, "Wan 14B"), (3072, "Wan 2.2 5B"), (1536, "Wan 1.3B")]),
    (r"^(diffusion_model|transformer)\.transformer_blocks\.\d+\.attn1\.to_(q|k|v)\.", &[(4096, "LTX-2"), (2048, "LTX-Video")]),
    (r"(^|[._])double_blocks[._]\d+[._](img|txt)_attn[._]?(qkv|q|k|v)[._]", &[(2048, "HunyuanVideo 1.5")]),
];

/// The video model a LoRA is of, by its layers; "" where they do not say (video_line).
fn video_line(tensors: &Map<String, Value>) -> &'static str {
    static TABLE: OnceLock<(Vec<Regex>, Regex)> = OnceLock::new();
    let (tests, takes_in) = TABLE.get_or_init(|| {
        let takes_in = r"(lora_A(\.default)?|lora_down|lora\.down|(self|cross)_attn\.[qkv]|to_[qkv])\.weight$|\.diff$";
        (VIDEO_LINES.iter().map(|(pattern, _)| Regex::new(pattern).unwrap()).collect(), Regex::new(takes_in).unwrap())
    });
    for (test, (_, widths)) in tests.iter().zip(VIDEO_LINES) {
        for (name, about) in tensors.iter().filter(|(name, _)| test.is_match(name)) {
            if widths[0].0 == 0 {
                return widths[0].1;
            }
            let width = if takes_in.is_match(name) { about["shape"][1].as_u64() } else { None };
            if let Some((_, line)) = widths.iter().find(|(one, _)| Some(*one) == width) {
                return line;
            }
        }
    }
    ""
}

/// "Qwen-Image", "Qwen-Image-Edit" or "Qwen-Image-Layered" for a model or a LoRA of those, by its layers and
/// what is `said` of it; "" for any other file (qwen_line, where the marks are explained).
fn qwen_line(tensors: &Map<String, Value>, said: &[&str]) -> &'static str {
    static TESTS: OnceLock<[Regex; 4]> = OnceLock::new();
    let [layers, attention, line_21, edit] = TESTS.get_or_init(|| {
        [
            r"(^|[._])(img|txt)_(mlp[._]net|mod[._]1)[._]",
            r"(?:^|\.|unet_|transformer_|lycoris_|diffusion_model_)transformer_blocks[._](\d+)[._]attn[._](?:to|add)_",
            r"qwen.?(image)?.?2([._-]?1)?($|[^0-9])",
            r"(^|[^a-z]|image|qwen)edit|2509|2511",
        ]
        .map(|pattern| Regex::new(pattern).unwrap())
    });
    let words: Vec<String> = said.iter().map(|one| one.to_lowercase()).collect();
    let told = words.iter().any(|one| one.contains("qwen")) && !words.iter().any(|one| line_21.is_match(one));
    let single = tensors.keys().any(|name| name.contains("single_transformer_blocks"));
    let fits = tensors.iter().any(|(name, about)| {
        let wide = about["shape"].as_array().is_some_and(|sides| sides.iter().any(|side| side.as_u64() == Some(3072)));
        if !wide && !name.contains(".lokr_") && !name.contains(".hada_") {
            return false;
        }
        let deep = |found: regex::Captures| found[1].parse::<u32>().is_ok_and(|block| block > 19);
        layers.is_match(name) || (!single && attention.captures(name).is_some_and(|found| told || (wide && deep(found))))
    });
    let has = |end: &str| tensors.keys().any(|name| name.ends_with(end));
    if !fits {
        ""
    } else if has("time_text_embed.addition_t_embedding.weight") || words.iter().any(|one| one.contains("layered")) {
        "Qwen-Image-Layered"
    } else if has("__index_timestep_zero__") || words.iter().any(|one| edit.is_match(one)) {
        "Qwen-Image-Edit"
    } else {
        "Qwen-Image"
    }
}

/// MiniMax H3 Image has the layers of MiniMax H3, the video model, and so have the LoRAs of both: only
/// what is said of a LoRA tells whose it is.
const H3_IMAGE: &str = "MiniMax H3 Image";

/// Whether a file is MiniMax H3 Image (no sound, six output heads) or a LoRA of it by what is `said` of it (h3_image).
fn h3_image(tensors: &Map<String, Value>, said: &[&str]) -> bool {
    static SAID: OnceLock<Regex> = OnceLock::new();
    if let Some((_, about)) = tensors.iter().find(|(name, _)| name.ends_with("final_layer.video_out.weight")) {
        return about["shape"][0].as_u64() == Some(576) && !tensors.keys().any(|name| name.ends_with("audio_patch_proj.weight"));
    }
    let test = SAID.get_or_init(|| Regex::new(r"h3.?image").unwrap());
    video_line(tensors) == "MiniMax H3" && said.iter().any(|one| test.is_match(&one.to_lowercase()))
}

fn text_of(meta: &Map<String, Value>, key: &str) -> String {
    meta.get(key).map(|value| if truthy(Some(value)) { py::py_str(value) } else { String::new() }).unwrap_or_default()
}

/// The names of video models, in lower case, as headers and Civitai write them.
const VIDEO: &str = r"(^|[^a-z])(wan.?(video|2)|hunyuan.?video|ltx|mochi|cogvideo)";

/// What kind of model a file is for, from its header (base_of).
fn base_of(meta: &Map<String, Value>) -> &'static str {
    static TABLE: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let table = patterns(
        &TABLE,
        &[
            (VIDEO, "Video"),
            (r"krea.?2", "Krea 2"),
            (r"moss.?image", "MOSS-Image"),
            (r"ideogram[-_. ]?v?4[-_. ]6([^0-9]|$)", "Ideogram 4.6"),
            (r"ideogram[-_. ]?v?4", "Ideogram 4"),
            (r"ernie.?image|(^|[^a-z])ernie([^a-z]|$)", "ERNIE-Image"),
            (r"h3.?image", H3_IMAGE),
            (r"qwen.?image.?2([._-]?1)?($|[^0-9])", "Qwen-Image 2.1"),
            (r"qwen.?image", "Qwen-Image"),
            (r"chroma", "Chroma"),
            (r"flux.?3", "FLUX.3"),
            (r"flux.?2", "FLUX.2"),
            (r"flux", "FLUX.1"),
            (r"z.?image", "Z-Image"),
            (r"anima|cosmos", "Anima"),
            (r"stable-diffusion-3|sd3", "SD3"),
            (r"sdxl|stable-diffusion-xl", "SDXL"),
            (r"sd.?v?2|stable-diffusion-v2", "SD 2"),
            (r"sd.?v?1|stable-diffusion-v1", "SD 1.5"),
        ],
    );
    for key in ["modelspec.architecture", "ss_base_model_version", "ss_v2", "ss_sd_model_name"] {
        let value = text_of(meta, key).to_lowercase();
        if key == "ss_v2" {
            if value == "true" {
                return "SD 2";
            }
            continue;
        }
        if let Some((_, name)) = table.iter().find(|(pattern, _)| !value.is_empty() && pattern.is_match(&value)) {
            return name;
        }
    }
    ""
}

/// The line of models a file belongs to (line_of).
fn line_of(meta: &Map<String, Value>, file_name: &str, civitai_base: &str) -> &'static str {
    static TABLE: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let table = patterns(&TABLE, &[(r"noob", "NoobAI"), (r"illustrious|illu", "Illustrious"), (r"pony", "Pony"), (r"animagine", "Animagine")]);
    for text in [text_of(meta, "ss_sd_model_name"), text_of(meta, "modelspec.title"), civitai_base.to_string(), file_name.to_string()] {
        let text = text.to_lowercase();
        if let Some((_, name)) = table.iter().find(|(pattern, _)| !text.is_empty() && pattern.is_match(&text)) {
            return name;
        }
    }
    ""
}

/// For how many blocks a LoRA of Anima was made, 28 (2B) or 40 (2.9B); 0 when that cannot be told,
/// null when it changes no block. The engine goes by the same (anima_blocks.py `made_for`).
fn anima_blocks(tensors: &Map<String, Value>, meta: &Map<String, Value>, file_name: &str) -> Value {
    const FIRST: usize = 28;
    const DEEP: usize = 40;
    static BLOCK: OnceLock<Regex> = OnceLock::new();
    static SAID: OnceLock<[Regex; 2]> = OnceLock::new();
    let block = BLOCK.get_or_init(|| Regex::new(r"^(?:diffusion_model\.|lora_unet_)blocks[._](\d+)[._]").unwrap());
    let [deep, first] = SAID.get_or_init(|| {
        [r"(^|[^0-9])2[._ ]?9[ _-]?b(v[0-9]|[^a-z0-9]|$)", r"(^|[^0-9.,])2[ _-]?b(v[0-9]|[^a-z0-9]|$)|anima.{0,12}(base|preview)"].map(|one| Regex::new(one).unwrap())
    });
    let named = |text: &str| {
        let text = text.to_lowercase();
        if deep.is_match(&text) { DEEP } else if first.is_match(&text) { FIRST } else { 0 }
    };
    let found: std::collections::BTreeSet<usize> = tensors.keys().filter_map(|key| block.captures(key)?[1].parse().ok()).collect();
    let Some(last) = found.last() else { return Value::Null };
    if *last >= FIRST {
        return json!(DEEP.max(last + 1));
    }
    let taught = named(&text_of(meta, "ss_sd_model_name"));
    json!(if taught != 0 {
        taught
    } else if found.len() == FIRST {
        FIRST
    } else {
        [text_of(meta, "modelspec.title"), text_of(meta, "ss_output_name"), file_name.to_string()].iter().map(|one| named(one)).find(|one| *one != 0).unwrap_or(0)
    })
}

/// The tags of a LoRA's training pictures, most frequent first (tags_of).
fn tags_of(meta: &Map<String, Value>) -> Vec<String> {
    let given = text_of(meta, "ss_tag_frequency");
    let Ok(Value::Object(frequency)) = serde_json::from_str::<Value>(if given.is_empty() { "{}" } else { &given }) else { return Vec::new() };
    let mut counts: Vec<(String, i128)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for found in frequency.values() {
        let Value::Object(found) = found else { continue };
        for (tag, count) in found {
            let tag = py::strip(tag).to_string();
            let count = match count {
                Value::Bool(flag) => i128::from(*flag),
                Value::Number(number) => number.as_i64().map(i128::from).or_else(|| number.as_u64().map(i128::from)).unwrap_or_else(|| number.as_f64().unwrap_or(0.0) as i128),
                _ => continue,
            };
            if tag.is_empty() {
                continue;
            }
            match at.get(&tag) {
                Some(place) => counts[*place].1 += count,
                None => {
                    at.insert(tag.clone(), counts.len());
                    counts.push((tag, count));
                }
            }
        }
    }
    counts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    counts.into_iter().take(MOST_TAGS).map(|(tag, _)| tag).collect()
}

/// The sidecar .json beside a model, or nothing (_sidecar).
fn sidecar(stem: &str) -> Map<String, Value> {
    let Ok(raw) = std::fs::read(format!("{stem}.json")) else { return Map::new() };
    match std::str::from_utf8(&raw).ok().and_then(|text| serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')).ok()) {
        Some(Value::Object(found)) => found,
        _ => Map::new(),
    }
}

/// `str(value).isdigit()`: every character a digit, as Python counts digits.
fn is_digits(text: &str) -> bool {
    let digit = |c: char| {
        py::ascii_digit(c).is_some()
            || matches!(c, '²' | '³' | '¹' | '⁰'..='⁹' | '₀'..='₉' | '①'..='⑨' | '⑴'..='⑼' | '⒈'..='⒐' | '⓵'..='⓽' | '❶'..='❾' | '➀'..='➈' | '➊'..='➒')
    };
    !text.is_empty() && text.chars().all(digit)
}

/// The preview beside a model: the first of PICTURES there (_picture).
fn picture_of(stem: &str) -> Option<PathBuf> {
    PICTURES.iter().map(|ending| PathBuf::from(format!("{stem}{ending}"))).find(|path| path.is_file())
}

/// The preferred weight of a sidecar (_number), when it is not 0.
fn weight_of(value: Option<&Value>) -> Value {
    let number = match value {
        None | Some(Value::Bool(_)) => return Value::Null,
        Some(Value::Number(number)) => return if number.as_f64().is_some_and(|one| one != 0.0) { Value::Number(number.clone()) } else { Value::Null },
        Some(other) => py::float(py::strip(&py::py_str(other))),
    };
    match number {
        Some(number) if number != 0.0 && number.is_finite() => json!(number),
        _ => Value::Null,
    }
}

fn stem_of(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    let (stem, _) = py::splitext(&text);
    stem.to_string()
}

/// What is known of one model file without loading it (describe_file).
fn describe(kind: &str, root: &Path, path: &Path) -> Value {
    let stem = stem_of(path);
    let relative = path.strip_prefix(root).map(|inner| inner.to_string_lossy().replace('\\', "/")).unwrap_or_default();
    let name = Path::new(&stem).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let folder = relative.rsplit_once('/').map_or("", |(folder, _)| folder).to_string();
    let side = sidecar(&stem);
    let (meta, tensors) = read_shapes(path);
    let film = if kind == "loras" { video_line(&tensors) } else { "" };
    let meta_data = std::fs::metadata(path);
    let version = side.get("modelVersionId").cloned().unwrap_or(Value::Null);
    let side_text = |key: &str| -> String {
        side.get(key).filter(|value| truthy(Some(value))).map(|value| py::strip(&py::py_str(value)).to_string()).unwrap_or_default()
    };
    let is_whole = match &version {
        Value::Bool(_) => true,
        Value::Number(number) => number.is_i64() || number.is_u64(),
        other => is_digits(&if truthy(Some(other)) { py::py_str(other) } else { String::new() }),
    };
    let civitai_base = side.get("baseModel").filter(|value| truthy(Some(value))).map(py::py_str).unwrap_or_default();
    let said = [text_of(&meta, "modelspec.architecture"), text_of(&meta, "ss_base_model_version"), text_of(&meta, "base_model"), civitai_base.clone(), name.clone()];
    let said: Vec<&str> = said.iter().map(String::as_str).collect();
    let qwen = qwen_line(&tensors, &said);
    let base = match if qwen.is_empty() { base_of(&meta) } else { qwen } {
        "" if h3_image(&tensors, &[&text_of(&meta, "base_model"), &civitai_base, &name]) => H3_IMAGE,
        "" => match base_by_tensors(&tensors.keys().cloned().collect::<Vec<_>>()) {
            "" => flux_line(&tensors),
            found => found,
        },
        found => found,
    };
    let base = if base == "FLUX.1" && chroma_line(&tensors, &said) { "Chroma" } else { base };
    static ON_CIVITAI: OnceLock<Regex> = OnceLock::new();
    let base = if base.is_empty() && (!film.is_empty() || ON_CIVITAI.get_or_init(|| Regex::new(VIDEO).unwrap()).is_match(&civitai_base.to_lowercase())) { "Video" } else { base };
    let title = [text_of(&meta, "modelspec.title"), text_of(&meta, "ss_output_name")].into_iter().find(|text| !text.is_empty()).unwrap_or_default();
    let mut entry = Map::new();
    entry.insert("kind".into(), json!(kind));
    entry.insert("name".into(), json!(name));
    entry.insert("file".into(), json!(relative));
    entry.insert("folder".into(), json!(folder));
    entry.insert("size".into(), json!(meta_data.as_ref().map_or(0, std::fs::Metadata::len)));
    entry.insert("modified".into(), json!(seconds(meta_data.and_then(|meta| meta.modified()))));
    entry.insert("picture".into(), json!(picture_of(&stem).is_some()));
    entry.insert("description".into(), json!(side_text("description")));
    entry.insert("triggers".into(), json!(side_text("activation text")));
    entry.insert("weight".into(), weight_of(side.get("preferred weight")));
    entry.insert("notes".into(), json!(side_text("notes")));
    let sha = side.get("sha256").filter(|value| truthy(Some(value))).map(py::py_str).unwrap_or_default().to_lowercase();
    entry.insert("sha256".into(), json!(sha));
    entry.insert(
        "civitai".into(),
        if is_whole { json!({"model": side.get("modelId").cloned().unwrap_or(Value::Null), "version": version}) } else { Value::Null },
    );
    entry.insert("base".into(), json!(base));
    entry.insert("line".into(), json!(if kind == "embeddings" { "" } else if kind == "loras" && base == "Video" { film } else { line_of(&meta, &name, &civitai_base) }));
    entry.insert("blocks".into(), if kind == "loras" && base == "Anima" { anima_blocks(&tensors, &meta, &name) } else { Value::Null });
    entry.insert("tags".into(), json!(if kind == "loras" { tags_of(&meta) } else { Vec::new() }));
    entry.insert("title".into(), json!(py::strip(&title)));
    Value::Object(entry)
}

// ------------------------------------------------------------------ the index

/// The cache file as last read or written: its (time, size), and its files.
struct Cached {
    stamp: Option<(SystemTime, u64)>,
    files: Map<String, Value>,
}

pub struct ModelIndex {
    path: PathBuf,
    cached: Mutex<Option<Cached>>,
    /// The lists last made, by kind and folders.
    listings: Mutex<HashMap<String, Listing>>,
    /// How many lists were made, not taken as kept.
    #[cfg(test)]
    made_count: std::sync::atomic::AtomicUsize,
    /// Held while model-notes.json is read and changed.
    notes_lock: Mutex<()>,
}

fn stamp_of(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

impl ModelIndex {
    pub fn new(data: &Path) -> ModelIndex {
        ModelIndex {
            path: data.join("models-index.json"),
            cached: Mutex::new(None),
            listings: Mutex::new(HashMap::new()),
            #[cfg(test)]
            made_count: Default::default(),
            notes_lock: Mutex::new(()),
        }
    }

    fn read(&self) -> Map<String, Value> {
        let Ok(raw) = std::fs::read(&self.path) else { return Map::new() };
        let Some(Value::Object(found)) = std::str::from_utf8(&raw).ok().and_then(|text| serde_json::from_str::<Value>(text).ok()) else {
            return Map::new();
        };
        match (found.get("version").and_then(Value::as_f64), found.get("files")) {
            (Some(version), Some(Value::Object(files))) if version == CACHE_VERSION && !matches!(found.get("version"), Some(Value::Bool(_))) => files.clone(),
            _ => Map::new(),
        }
    }

    /// The models of a kind in these folders, by folder and name; with a query, those whose
    /// name, title, trigger words, description or tags hold every word of it (ModelIndex.list).
    pub fn list(&self, kind: &str, folders: &[String], query: &str) -> Vec<Value> {
        self.listed(kind, folders, query).into_iter().map(|(entry, _)| entry).collect()
    }

    /// `list`, each entry with the path its file was found at.
    pub fn listed(&self, kind: &str, folders: &[String], query: &str) -> Vec<(Value, PathBuf)> {
        if !KINDS.contains(&kind) {
            return Vec::new();
        }
        let key = format!("{kind}\n{}", folders.join("\n"));
        let kept = {
            let listings = self.listings.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            listings
                .get(&key)
                .filter(|listing| listing.holds(stamp_of(&self.path)))
                .map(|listing| listing.made.clone())
        };
        let mut made = match kept {
            Some(made) => made,
            None => {
                // A sidecar written in place between the walk and the watch is seen when the minute is up.
                let changed = Arc::new(AtomicBool::new(false));
                let (made, walked) = self.made(kind, folders);
                #[cfg(test)]
                self.made_count.fetch_add(1, Ordering::SeqCst);
                let index = stamp_of(&self.path);
                let mut listings = self.listings.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                listings.remove(&key);
                // A folder not there yet could not be watched for coming: such a list is made
                // each time.
                let all_there = folders.iter().all(|folder| Path::new(folder).is_dir());
                if let Some(watcher) = watch(&walked, changed.clone()).filter(|_| all_there) {
                    if listings.len() >= MOST_KEPT {
                        listings.clear();
                    }
                    listings.insert(key, Listing { made: made.clone(), at: Instant::now(), index, changed, folders: walked, _watch: watcher });
                }
                made
            }
        };
        let text_of = |entry: &Value, key: &str| entry.get(key).map(py::py_str).unwrap_or_default();
        if !Words::of(query).is_empty() {
            let texts: Vec<String> = made
                .iter()
                .map(|(entry, _)| {
                    let tags: Vec<String> = entry.get("tags").and_then(Value::as_array).into_iter().flatten().map(py::py_str).collect();
                    plain(&[text_of(entry, "name"), text_of(entry, "title"), text_of(entry, "triggers"), text_of(entry, "description"), tags.join(" ")].join(" "))
                })
                .collect();
            let words = Words::met(query, |words| texts.iter().any(|text| words.all_in(text)));
            let mut texts = texts.iter();
            made.retain(|_| texts.next().is_some_and(|text| words.all_in(text)));
        }
        made
    }

    /// The kept lists made older, as a minute going by would.
    #[cfg(test)]
    fn age(&self, by: Duration) {
        for listing in self.listings.lock().unwrap().values_mut() {
            listing.at -= by;
        }
    }

    /// Every model of a kind in these folders, sorted by folder and name, and the folders walked.
    fn made(&self, kind: &str, folders: &[String]) -> (Vec<(Value, PathBuf)>, Vec<Walked>) {
        let mut made: Vec<(Value, PathBuf)> = Vec::new();
        let walked;
        {
            let mut held = self.cached.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut lock = self.path.clone().into_os_string();
            lock.push(".lock");
            let _lock = Held::take(PathBuf::from(lock));
            let now = stamp_of(&self.path);
            if held.as_ref().is_none_or(|cached| cached.stamp != now) {
                *held = Some(Cached { stamp: now, files: self.read() });
            }
            let cached = held.as_mut().expect("read just now");
            let mut changed = false;
            let (found, folders_walked) = walked_files(&roots(folders));
            walked = folders_walked;
            let mut names = HashSet::new();
            for (root, path) in found {
                // Two folders may have the same name at the same place: the engine loads the first,
                // and the other would be shown, noted and deleted in its stead.
                if !names.insert(name_in(&root, &path)) {
                    continue;
                }
                let Ok(meta) = std::fs::metadata(&path) else { continue };
                let stem = stem_of(&path);
                let side = PathBuf::from(format!("{stem}.json"));
                let side_seconds = if side.is_file() { seconds(std::fs::metadata(&side).and_then(|meta| meta.modified())) } else { 0 };
                let stamp = json!([meta.len(), seconds(meta.modified()), side_seconds, picture_of(&stem).is_some()]);
                let real = realpath(&path).unwrap_or_else(|| path.clone());
                let key = format!("{kind}|{}", real.to_string_lossy());
                // Also read again when it is reached from another folder now: its file is named
                // from the folder it is found in.
                let relative = path.strip_prefix(&root).map(|inner| inner.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                let fresh = cached.files.get(&key).filter(|kept| truthy(Some(kept))).and_then(Value::as_object).is_some_and(|kept| {
                    kept.get("stamp") == Some(&stamp) && kept.get("entry").and_then(|entry| entry.get("file")) == Some(&json!(relative))
                });
                if !fresh {
                    cached.files.insert(key.clone(), json!({"stamp": stamp, "entry": describe(kind, &root, &path)}));
                    changed = true;
                }
                made.push((cached.files[&key].get("entry").cloned().unwrap_or(Value::Null), path.clone()));
            }
            if changed {
                let text = py::dumps_line(&json!({"version": CACHE_VERSION as u64, "files": cached.files}));
                if py::write_whole(&self.path, &text).is_ok() {
                    cached.stamp = stamp_of(&self.path);
                }
            }
        }
        let text_of = |entry: &Value, key: &str| entry.get(key).map(py::py_str).unwrap_or_default();
        made.sort_by_cached_key(|(entry, _)| (text_of(entry, "folder").to_lowercase(), text_of(entry, "name").to_lowercase()));
        (made, walked)
    }

    /// The preview of a model named by its file as list() gives it, or None: only a file inside
    /// one of the kind's folders is looked at (ModelIndex.picture).
    pub fn picture(&self, kind: &str, folders: &[String], file: &str) -> Option<PathBuf> {
        picture_of(&stem_of(&self.model_path(kind, folders, file)?))
    }

    /// A picture kept as the preview of a model that has none, beside it as A1111 keeps one.
    /// One that is there already is never written over.
    pub fn set_picture(&self, kind: &str, folders: &[String], file: &str, picture: &crate::pictures::Pixels) -> (u16, Value) {
        use std::io::Write;
        let Some(path) = self.model_path(kind, folders, file) else { return (404, json!({"error": "There is no such model here."})) };
        let stem = stem_of(&path);
        if picture_of(&stem).is_some() {
            return (409, json!({"error": "That model already has a preview."}));
        }
        let whole = crate::pictures::png(&crate::pictures::thumbnail(picture, PREVIEW_SIDE), &[]);
        let target = PathBuf::from(format!("{stem}{}", PICTURES[0]));
        let written = std::fs::OpenOptions::new().write(true).create_new(true).open(&target).and_then(|mut out| {
            out.write_all(&whole).inspect_err(|_| {
                // Half a picture is no preview.
                let _ = std::fs::remove_file(&target);
            })
        });
        match written {
            Ok(()) => (200, json!({"kind": kind, "file": file, "picture": true})),
            Err(_) => (500, json!({"error": "The preview could not be saved beside the model."})),
        }
    }

    /// Where a model named by its file as list() gives it is; None for any other name.
    pub fn model_path(&self, kind: &str, folders: &[String], file: &str) -> Option<PathBuf> {
        if !KINDS.contains(&kind) || file.is_empty() {
            return None;
        }
        let plain = file.replace('\\', "/");
        let parts: Vec<&str> = plain.split('/').collect();
        if parts.iter().any(|part| ["", ".", ".."].contains(part)) || file.contains(':') {
            return None;
        }
        for root in roots(folders) {
            // Not resolved: a subfolder may be a link to another place, and the file is in the
            // kind's folder as far as the host goes.
            let path = parts.iter().fold(root.clone(), |path, part| path.join(part));
            let name = path.to_string_lossy().into_owned();
            if !path.starts_with(&root) || !path.is_file() || !is_model(&name) {
                continue;
            }
            return Some(path);
        }
        None
    }
}

// ------------------------------------------------------------------ the notes

/// `model_notes.key_of`.
fn note_key(kind: &str, file: &str) -> String {
    format!("{kind}/{}", file.replace('\\', "/"))
}

/// `model_notes._same`: whether a note is of this very file, by the sha256, else by the size.
fn same_model(note: &Value, sha256: &str, size: u64) -> bool {
    match note.get("sha256").and_then(Value::as_str).filter(|sha| !sha.is_empty()) {
        Some(sha) if !sha256.is_empty() => sha == sha256.to_lowercase(),
        _ => note.get("size").and_then(Value::as_u64).is_none_or(|kept| kept == 0 || size == 0 || kept == size),
    }
}

/// `model_notes._place`: the key the note of a model is kept under. The note of another model that
/// had the name before is not its own.
fn note_place(notes: &Map<String, Value>, kind: &str, file: &str, sha256: &str, size: u64) -> Option<String> {
    let key = note_key(kind, file);
    let aside = format!("{key}#");
    let own = notes.get_key_value(&key).into_iter().chain(notes.iter().filter(|(name, _)| name.starts_with(&aside)));
    let sha = json!(sha256.to_lowercase());
    own.into_iter()
        .find(|(_, note)| same_model(note, sha256, size))
        .or_else(|| notes.iter().find(|(name, note)| !sha256.is_empty() && name.starts_with(&format!("{kind}/")) && note.get("sha256") == Some(&sha)))
        .map(|(name, _)| name.clone())
}

/// NyxDiffusion's own notes on the models, as the file has them now (ModelNotes.all).
pub fn notes(data: &Path) -> Map<String, Value> {
    notes_to_change(data).unwrap_or_default()
}

/// The same for who writes them again: an error while the file cannot be read.
fn notes_to_change(data: &Path) -> std::io::Result<Map<String, Value>> {
    Ok(match py::read_kept(&data.join("model-notes.json"))?.as_ref().and_then(|found| found.get("notes")) {
        Some(Value::Object(notes)) => notes.iter().filter(|(_, note)| note.is_object()).map(|(key, note)| (key.clone(), note.clone())).collect(),
        _ => Map::new(),
    })
}

/// The most text encoders a model reads its prompt with (HiDream has four).
const MOST_ENCODERS: usize = 4;
/// A file with the folders it is in: a name cut short is another file.
const MOST_FILE: usize = 500;
const FIELDS: [&str; 5] = ["favourite", "weight", "triggers", "note", "defaults"];
const WEIGHT: (f64, f64) = (-2.0, 2.0);
const MOST_TRIGGERS: usize = 50;
const MOST_TRIGGER: usize = 200;
const MOST_NOTE: usize = 2000;
const MOST_NAME: usize = 80;
/// A family of checkpoints is any name: the user may write one of their own.
const MOST_LINE: usize = 40;

/// `model_notes._number`: a number that is no bool and no NaN, or None.
fn usable(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(number)) => number.as_f64().filter(|one| !one.is_nan()),
        _ => None,
    }
}

/// `text[:most]`, counted in characters.
fn cut(text: &str, most: usize) -> String {
    text.chars().take(most).collect()
}

/// `clean_defaults`: a checkpoint's own starting settings, each only when usable; sizes are
/// multiples of 8.
fn clean_defaults(given: Option<&Value>) -> Map<String, Value> {
    let mut made = Map::new();
    let Some(Value::Object(given)) = given else { return made };
    for (key, low, high) in [("steps", 1.0, 150.0), ("cfg", 1.0, 30.0), ("guidance", 0.1, 30.0), ("width", 256.0, 2048.0), ("height", 256.0, 2048.0), ("scale", 1.0, 4.0), ("denoise", 0.05, 1.0)] {
        let Some(value) = usable(given.get(key)) else { continue };
        let value: f64 = f64::max(low, f64::min(high, value));
        let kept = match key {
            "cfg" | "guidance" | "scale" | "denoise" => json!(py::round_to(value, 2)),
            "width" | "height" => json!(i64::max(low as i64, py::round_whole(value / 8.0) * 8)),
            _ => json!(py::round_whole(value)),
        };
        made.insert(key.into(), kept);
    }
    for key in ["sampler", "scheduler", "upscaler", "vae"] {
        if let Some(Value::String(text)) = given.get(key) {
            if !py::strip(text).is_empty() {
                made.insert(key.into(), json!(cut(py::strip(text), if key == "vae" { MOST_FILE } else { MOST_NAME })));
            }
        }
    }
    // The parts of a model only ComfyUI's core knows, where they were chosen by hand.
    let encoders: Vec<String> = given.get("encoders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(|name| cut(py::strip(name), MOST_FILE)).filter(|name| !name.is_empty()).take(MOST_ENCODERS).collect();
    if !encoders.is_empty() {
        made.insert("encoders".into(), json!(encoders));
    }
    if let Some(Value::String(line)) = given.get("line") {
        let line = cut(py::strip(line), MOST_LINE);
        if !line.is_empty() {
            made.insert("line".into(), json!(line));
        }
    }
    made
}

/// `clean_change`: what a change sets, checked, in the order the engine sets it; None takes
/// the field away.
fn clean_change(given: &Map<String, Value>) -> Vec<(&'static str, Option<Value>)> {
    let mut made = Vec::new();
    if given.contains_key("favourite") {
        made.push(("favourite", (given["favourite"] == json!(true)).then(|| json!(true))));
    }
    if given.contains_key("weight") {
        made.push(("weight", usable(given.get("weight")).map(|value| json!(py::round_to(f64::max(WEIGHT.0, f64::min(WEIGHT.1, value)), 2)))));
    }
    if given.contains_key("triggers") {
        let mut words: Vec<String> = Vec::new();
        for word in given["triggers"].as_array().into_iter().flatten() {
            let Value::String(word) = word else { continue };
            let word = cut(py::strip(word), MOST_TRIGGER);
            if !py::strip(&word).is_empty() && !words.contains(&word) {
                words.push(word);
            }
        }
        words.truncate(MOST_TRIGGERS);
        // An empty list is a choice too: none of its words go in.
        made.push(("triggers", given["triggers"].is_array().then(|| json!(words))));
    }
    if given.contains_key("note") {
        let text = cut(py::strip(given["note"].as_str().unwrap_or("")), MOST_NOTE);
        made.push(("note", (!text.is_empty()).then(|| json!(text))));
    }
    if given.contains_key("defaults") {
        let defaults = clean_defaults(given.get("defaults"));
        made.push(("defaults", (!defaults.is_empty()).then(|| Value::Object(defaults))));
    }
    made
}

impl ModelIndex {
    /// `ModelNotes.change`: what given says set on a model's note, and the note given back. A
    /// note with nothing left in it is taken away; one kept under the file's old place (by
    /// its sha256) moves with it.
    pub fn change_note(&self, data: &Path, kind: &str, file: &str, given: &Map<String, Value>, sha256: &str, size: u64) -> Result<Value, String> {
        let _inside = self.notes_lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let path = data.join("model-notes.json");
        let mut lock = path.clone().into_os_string();
        lock.push(".lock");
        let held = Held::take(PathBuf::from(lock));
        let change = clean_change(given);
        let mut notes = notes_to_change(data).map_err(|_| "The note could not be saved.".to_string())?;
        let key = note_key(kind, file);
        let sha = sha256.to_lowercase();
        let old = note_place(&notes, kind, file, sha256, size);
        if old.as_ref() != Some(&key) {
            if let Some(was) = notes.shift_remove(&key) {
                // Another model had this name: its note waits aside for it to come back.
                let whose = was.get("sha256").and_then(Value::as_str).filter(|sha| !sha.is_empty()).map_or_else(|| was["size"].to_string(), str::to_string);
                notes.insert(format!("{key}#{whose}"), was);
            }
            if let Some(moved) = old.and_then(|old| notes.shift_remove(&old)) {
                notes.insert(key.clone(), moved);
            }
        }
        let mut note = notes.get(&key).and_then(Value::as_object).cloned().unwrap_or_default();
        for (field, value) in change {
            match value {
                None => {
                    note.shift_remove(field);
                }
                Some(value) => {
                    note.insert(field.to_string(), value);
                }
            }
        }
        if !sha256.is_empty() {
            note.insert("sha256".into(), json!(sha));
        }
        if size > 0 {
            note.insert("size".into(), json!(size));
        } else {
            note.shift_remove("size");
        }
        if FIELDS.iter().any(|field| note.contains_key(*field)) {
            notes.insert(key, Value::Object(note.clone()));
        } else {
            notes.shift_remove(&key);
        }
        held.write(&path, &py::dumps_indent_one(&json!({"notes": notes}))).map_err(|_| "The note could not be saved.".to_string())?;
        Ok(Value::Object(FIELDS.iter().filter_map(|field| note.get(*field).map(|value| (field.to_string(), value.clone()))).collect()))
    }
}

/// POST /models/note (Works.answer_model_note): body kind, file, and any of the fields.
pub fn answer_note(index: &ModelIndex, data: &Path, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let text = |key: &str| body.get(key).filter(|value| truthy(Some(value))).map(py::py_str).unwrap_or_default();
    let (kind, file) = (text("kind"), text("file"));
    if !KINDS.contains(&kind.as_str()) {
        return (400, json!({"error": format!("There is no such kind of model: {kind}.")}));
    }
    let entry = shown(index, facts, &kind, "").into_iter().find(|one| one.get("file") == Some(&json!(file)));
    let Some(entry) = entry else { return (404, json!({"error": "There is no such model here."})) };
    let given: Map<String, Value> = FIELDS.iter().filter_map(|field| body.get(*field).map(|value| (field.to_string(), value.clone()))).collect();
    let sha = entry.get("sha256").filter(|value| truthy(Some(value))).map(py::py_str).unwrap_or_default();
    match index.change_note(data, &kind, &file, &given, &sha, entry["size"].as_u64().unwrap_or(0)) {
        Ok(note) => (200, json!({"kind": kind, "file": file, "mine": note})),
        Err(error) => (500, json!({"error": error})),
    }
}

/// The note of a model, by its file, else by its sha256 (a file that was moved); {}
/// (ModelNotes.find).
pub fn note_of(notes: &Map<String, Value>, kind: &str, file: &str, sha256: &str, size: u64) -> Value {
    let found = note_place(notes, kind, file, sha256, size).and_then(|key| notes.get(&key));
    let Some(Value::Object(found)) = found else { return json!({}) };
    Value::Object(FIELDS.iter().filter_map(|field| found.get(*field).map(|value| (field.to_string(), value.clone()))).collect())
}

// ------------------------------------------------------------------ the Merge station's blocks

/// `merging.block_of`: the block a weight of the UNet belongs to, IN00…, M00, OUT00…, BASE.
fn block_of(key: &str) -> String {
    static BLOCK: OnceLock<Regex> = OnceLock::new();
    let block = BLOCK.get_or_init(|| Regex::new(r"^(?:model\.)?(?:diffusion_model\.)?(input_blocks|middle_block|output_blocks)\.(\d+)\.").unwrap());
    let Some(found) = block.captures(key) else { return "BASE".into() };
    match &found[1] {
        "middle_block" => "M00".into(),
        part => {
            // int() of the digits, any decimal digits as Python's \d takes them; however long.
            let digits: String = found[2].chars().map(crate::py::decimal_value).collect();
            let number = digits.trim_start_matches('0');
            let number = if number.is_empty() { "0" } else { number };
            let head = if part == "input_blocks" { "IN" } else { "OUT" };
            if number.len() < 2 { format!("{head}0{number}") } else { format!("{head}{number}") }
        }
    }
}

/// `merging._order`: a block's number compared as a number however long (its digits carry no
/// leading zero but the one of %02d, so by length and then as text).
fn block_order(block: &str) -> (u8, usize, String) {
    if block == "BASE" {
        return (0, 0, String::new());
    }
    let head = if block.starts_with("IN") { 1 } else if block == "M00" { 2 } else { 3 };
    let digits: String = block.chars().filter(char::is_ascii_digit).collect();
    let number = digits.trim_start_matches('0').to_string();
    (head, number.len(), number)
}

/// `merging.blocks_of`: the UNet blocks of a checkpoint file, in order; none when its header
/// cannot be read or it has no such UNet.
pub fn blocks_of(path: &Path) -> Vec<String> {
    let (_, names) = read_header(path);
    let mut found: Vec<String> = Vec::new();
    for name in names.iter().filter(|name| name.starts_with("model.diffusion_model.")) {
        let block = block_of(name);
        if !found.contains(&block) {
            found.push(block);
        }
    }
    if !found.iter().any(|block| block != "BASE") {
        return Vec::new();
    }
    found.sort_by_cached_key(|block| block_order(block));
    found
}

/// `GET /merge/blocks` (Works.answer_merge_blocks): query["model"], a checkpoint the host lists;
/// its file found as ComfyUI's folder_paths.get_full_path finds it, the first checkpoint folder
/// that holds it.
pub fn answer_merge_blocks(facts: &Value, name: &str) -> (u16, Value) {
    let listed = facts.get("models").and_then(Value::as_array).is_some_and(|models| models.iter().any(|one| one.as_str() == Some(name)));
    if !listed {
        return (404, json!({"error": "That checkpoint is not here."}));
    }
    if !truthy(facts.get("merges")) {
        return (200, json!({"blocks": []}));
    }
    let file = said(facts, "modelFolders", "checkpoints").iter().map(|folder| Path::new(folder).join(name)).find(|path| path.is_file());
    (200, json!({"blocks": file.map(|path| blocks_of(&path)).unwrap_or_default()}))
}

// ------------------------------------------------------------------ the answers

/// `Works._checkpoints_by_name(...).get(name)[0]`: the index entry of a checkpoint the host
/// lists as `name`, matched by its path without the host's [hash], else by its file alone.
/// None when the host does not list that name or the index has no such file.
pub fn checkpoint_entry(index: &ModelIndex, facts: &Value, name: &str) -> Option<Value> {
    static HASH: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let hash = HASH.get_or_init(|| regex::Regex::new(r"\s*\[[0-9a-fA-F]+\]\s*$").unwrap());
    let listed = facts.get("models").and_then(Value::as_array).is_some_and(|models| models.iter().any(|one| one.as_str() == Some(name)));
    if !listed {
        return None;
    }
    let mut by_path: Vec<(String, Value)> = Vec::new();
    for entry in shown(index, facts, "checkpoints", "") {
        let path = entry.get("file").map(py::py_str).unwrap_or_default().replace('\\', "/").to_lowercase();
        // A dict keeps the first place of a key and the last value.
        match by_path.iter_mut().find(|(kept, _)| *kept == path) {
            Some(found) => found.1 = entry,
            None => by_path.push((path, entry)),
        }
    }
    let path = hash.replace(name, "").replace('\\', "/").to_lowercase();
    let file = path.rsplit('/').next().unwrap_or("").to_string();
    by_path
        .iter()
        .find(|(kept, _)| *kept == path)
        .or_else(|| by_path.iter().find(|(kept, _)| kept.rsplit('/').next() == Some(file.as_str())))
        .map(|(_, entry)| entry.clone())
}

fn said(facts: &Value, folders: &str, kind: &str) -> Vec<String> {
    facts.get(folders).and_then(|folders| folders.get(kind)).and_then(Value::as_array).into_iter().flatten().map(py::py_str).collect()
}

/// The folders a kind of model is listed from. Checkpoints are listed from the diffusion models'
/// folders too: Anima, FLUX, Z-Image and the like are kept there, and are chosen as any other.
pub fn folders_of(facts: &Value, kind: &str) -> Vec<String> {
    let mut found = said(facts, "modelFolders", kind);
    if kind == "checkpoints" {
        found.extend(said(facts, "partFolders", "diffusion_models"));
    }
    found
}

/// Every model file under some folders, each once.
pub fn files_under(folders: &[String]) -> Vec<PathBuf> {
    walked_files(&roots(folders)).0.into_iter().map(|(_, path)| path).collect()
}

/// Every model file under some folders, each once: (its path from its folder, the path itself).
pub fn named_under(folders: &[String]) -> Vec<(String, PathBuf)> {
    let named = |(root, path): (PathBuf, PathBuf)| (path.strip_prefix(&root).map(|inner| inner.to_string_lossy().replace('\\', "/")).unwrap_or_default(), path);
    walked_files(&roots(folders)).0.into_iter().map(named).collect()
}

/// Whether a file of the diffusion models' folders is shown: the host makes pictures with it, as
/// it lists the name, or it is known to make videos, sounds or 3D. A file of the checkpoints' own
/// folders is always shown, a part of another tool lying among the diffusion models is not.
fn offered(facts: &Value, path: &Path, file: &str, base: &str, parts: &[PathBuf]) -> bool {
    if !parts.iter().any(|root| path.starts_with(root)) || ["Video", "Audio", "3D"].contains(&base) {
        return true;
    }
    let plain = |name: &str| name.replace('\\', "/").to_lowercase();
    facts.get("models").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).any(|name| plain(name) == plain(file))
}

/// The models of a kind the user has, each with what is known of it.
pub fn shown(index: &ModelIndex, facts: &Value, kind: &str, query: &str) -> Vec<Value> {
    shown_at(index, facts, kind, query).into_iter().map(|(entry, _)| entry).collect()
}

/// `shown`, each with the path its file was found at.
pub fn shown_at(index: &ModelIndex, facts: &Value, kind: &str, query: &str) -> Vec<(Value, PathBuf)> {
    let parts = if kind == "checkpoints" { roots(&said(facts, "partFolders", "diffusion_models")) } else { Vec::new() };
    let listed = index.listed(kind, &folders_of(facts, kind), query);
    listed.into_iter().filter(|(entry, path)| {
        let text = |key: &str| entry.get(key).map(py::py_str).unwrap_or_default();
        offered(facts, path, &text("file"), &text("base"), &parts)
    }).collect()
}

/// The folders a downloaded file of a kind may go to: the listed kinds' ("modelFolders"), or the
/// folders of the parts a model loaded in parts is made of ("partFolders": diffusion models,
/// text encoders, VAEs), or those of the tools' models ("kitFolders").
pub fn download_folders_of(facts: &Value, kind: &str) -> Vec<String> {
    ["modelFolders", "partFolders", "kitFolders"].iter().map(|facts_key| said(facts, facts_key, kind)).find(|listed| !listed.is_empty()).unwrap_or_default()
}

/// The folders of other programs that were added in Settings: the programs themselves and each folder
/// that is read there. One that has become the main folder since, or holds it, is not another's.
pub fn others(facts: &Value, data: &Path) -> Vec<PathBuf> {
    let main = main_folder(facts);
    let mut found = Vec::new();
    for (program, kinds) in crate::transfer::connected(data) {
        found.push(PathBuf::from(program));
        found.extend(kinds.as_object().into_iter().flat_map(|kinds| kinds.values()).filter_map(Value::as_array).flatten().filter_map(Value::as_str).map(PathBuf::from));
    }
    found.retain(|folder| main.as_ref().is_none_or(|main| !lies_in(main, folder) && !folder.parent().is_some_and(|parent| lies_in(parent, main) && lies_in(main, parent))));
    found
}

/// Whether a path is this folder or lies in it, as they are written; on Windows whatever the case.
pub fn lies_in(path: &Path, folder: &Path) -> bool {
    if cfg!(windows) {
        return PathBuf::from(path.to_string_lossy().to_lowercase()).starts_with(folder.to_string_lossy().to_lowercase());
    }
    path.starts_with(folder)
}

/// The folder a download of a kind goes to: the main folder's own for it, made when it is not there,
/// else the first the engine names. Never one of another program's that was added in Settings.
pub fn download_folder(facts: &Value, data: &Path, kind: &str) -> Option<PathBuf> {
    let others = others(facts, data);
    let own: Vec<PathBuf> = download_folders_of(facts, kind).iter().map(PathBuf::from).filter(|folder| !others.iter().any(|other| lies_in(folder, other))).collect();
    let main = main_folder(facts);
    let within: Vec<&PathBuf> = own.iter().filter(|folder| main.as_ref().is_some_and(|main| lies_in(folder, main))).collect();
    let named = |folder: &&&PathBuf| folder.file_name().is_some_and(|name| name.eq_ignore_ascii_case(kind));
    let chosen = within.iter().find(|folder| folder.is_dir()).or_else(|| within.iter().find(named)).or_else(|| within.first()).copied();
    chosen.or_else(|| own.iter().find(|folder| folder.is_dir())).or_else(|| own.first()).cloned()
}

/// The folder of models chosen at the set-up: the one its checkpoints' folder is in.
pub fn main_folder(facts: &Value) -> Option<PathBuf> {
    said(facts, "modelFolders", "checkpoints").first().and_then(|first| Path::new(first).parent()).map(Path::to_path_buf)
}

/// A model that takes the place of another keeps what the user noted of that one.
pub fn move_note(index: &ModelIndex, data: &Path, kind: &str, from: &str, to: &str, sha256: &str) -> Result<(), String> {
    let notes = notes_to_change(data).map_err(|_| "The note could not be saved.".to_string())?;
    let mut note = note_of(&notes, kind, from, "", 0).as_object().cloned().unwrap_or_default();
    if note.is_empty() {
        return Ok(());
    }
    // Its own trigger words are the new version's to say: none, also where the name stays.
    note.insert("triggers".into(), Value::Null);
    index.change_note(data, kind, to, &note, sha256, 0).map(|_| ())
}

/// A model's file and what is kept beside it: the sidecar and the preview.
pub fn beside(path: &Path) -> Vec<PathBuf> {
    let stem = stem_of(path);
    let mut all = vec![path.to_path_buf(), PathBuf::from(format!("{stem}.json"))];
    all.extend(picture_of(&stem));
    all.retain(|one| one.is_file());
    all
}

/// GET /models (Works.answer_models): query kind, q, sort, favourites.
pub fn answer_models(index: &ModelIndex, data: &Path, facts: &Value, use_of: Option<&[HashMap<String, Use>; 2]>, query: &HashMap<String, String>) -> (u16, Value) {
    let given = |key: &str| query.get(key).cloned().unwrap_or_default();
    let kind = if given("kind").is_empty() { "loras".to_string() } else { given("kind") };
    if !KINDS.contains(&kind.as_str()) {
        return (400, json!({"error": format!("There is no such kind of model: {kind}.")}));
    }
    let table = match kind.as_str() {
        "checkpoints" => use_of.map(|use_of| &use_of[0]),
        "loras" => use_of.map(|use_of| &use_of[1]),
        _ => None,
    };
    let notes = notes(data);
    let text_of = |entry: &Value, key: &str| entry.get(key).map(py::py_str).unwrap_or_default();
    let mut found: Vec<Value> = Vec::new();
    for (mut entry, path) in shown_at(index, facts, &kind, &given("q")) {
        let Some(map) = entry.as_object_mut() else { continue };
        map.insert("path".into(), json!(path.to_string_lossy()));
        let sha = map.get("sha256").filter(|value| truthy(Some(value))).map(py::py_str).unwrap_or_default();
        let file = map.get("file").map(py::py_str).unwrap_or_default();
        let size = map.get("size").and_then(Value::as_u64).unwrap_or(0);
        // Two LoRAs of one file name are told apart by their folders, as the prompt names them.
        if let Some(name) = (kind == "loras").then(|| crate::lora_names::name_of(facts, &file)).flatten() {
            map.insert("name".into(), json!(name));
        }
        map.insert("mine".into(), note_of(&notes, &kind, &file, &sha, size));
        if let Some(table) = table {
            let key = if kind == "loras" { lora_key(&text_of(&Value::Object(map.clone()), "name")) } else { model_file(&file).to_lowercase() };
            let mut row = table.get(&key).copied().unwrap_or_default();
            // Pictures made by the name it was trained under are its pictures too.
            for alias in (kind == "loras").then(|| crate::lora_names::aliases_of(facts, &key)).into_iter().flatten() {
                if let Some(more) = table.get(&lora_key(&alias)) {
                    row = Use { used: row.used + more.used, picked: row.picked + more.picked, last: row.last.max(more.last) };
                }
            }
            map.insert("use".into(), json!({"used": row.used, "picked": row.picked, "last": row.last}));
        }
        found.push(entry);
    }
    if ["1", "true"].contains(&given("favourites").as_str()) {
        found.retain(|entry| truthy(entry.get("mine").and_then(|mine| mine.get("favourite"))));
    }
    let number = |entry: &Value, key: &str| entry.get("use").and_then(|row| row.get(key)).and_then(Value::as_f64).unwrap_or(0.0);
    let sort = given("sort");
    if table.is_some() || sort == "recent" {
        let order = |entry: &Value| -> (f64, f64) {
            match sort.as_str() {
                "used" => (-number(entry, "used"), -number(entry, "picked")),
                "picked" => (-number(entry, "picked"), -number(entry, "used")),
                "last" => (-number(entry, "last"), 0.0),
                _ => (-entry.get("modified").and_then(Value::as_f64).unwrap_or(0.0), 0.0),
            }
        };
        // Stable: the same count stays in folder and name order.
        if ["used", "picked", "last", "recent"].contains(&sort.as_str()) {
            found.sort_by(|a, b| order(a).partial_cmp(&order(b)).unwrap_or(std::cmp::Ordering::Equal));
        }
    }
    (200, json!({"kind": kind, "models": found}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(index: &ModelIndex, folder: &Path, query: &str) -> Vec<String> {
        index.list("loras", &[folder.to_string_lossy().into_owned()], query).iter().map(|entry| format!("{}={}", entry["file"].as_str().unwrap(), entry["triggers"].as_str().unwrap())).collect()
    }

    /// The list once it shows what is wanted: the word from the watch comes a moment later.
    fn until(index: &ModelIndex, folder: &Path, wanted: &[&str]) {
        let end = Instant::now() + Duration::from_secs(5);
        loop {
            let found = names(index, folder, "");
            if found == wanted {
                return;
            }
            assert!(Instant::now() < end, "the list stayed {found:?}, not {wanted:?}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn a_checkpoint_that_makes_no_pictures_is_told_from_one_that_does() {
        let base = |names: &[&str]| super::base_by_tensors(&names.iter().map(|name| name.to_string()).collect::<Vec<_>>());
        assert_eq!(base(&["model.diffusion_model.embeddings.hk_music_token_pair_proj.weight"]), "Audio");
        assert_eq!(base(&["model.model.to_global_embed.0.weight"]), "Audio");
        assert_eq!(base(&["conditioner.main_image_encoder.model.embeddings.cls_token", "model.blocks.0.attn1.k_norm.weight"]), "3D");
        assert_eq!(base(&["model.diffusion_model.patchify_proj.weight"]), "Video");
        for video in ["blocks.0.cross_attn.q.weight", "lora_unet_blocks_0_cross_attn_k_img.lora_down.weight", "diffusion_model.blocks.11.self_attn.o.lora_A.weight",
                      "model.diffusion_model.txt_in.individual_token_refiner.blocks.0.adaLN_modulation.1.weight"] {
            assert_eq!(base(&[video]), "Video", "{video}");
        }
        assert_eq!(base(&["adaln_t_table", "audio_patch_proj.bias"]), "Video", "MiniMax");
        assert_eq!(base(&["model.img2shape.blocks.0.cross_attn.to_kv.weight"]), "3D", "TRELLIS");
        assert_eq!(base(&["decoder.condition_embedder.weight"]), "Audio", "ACE-Step 1.5");
        assert_eq!(base(&["model.diffusion_model.decoder.condition_embedder.weight"]), "Audio", "ACE-Step 1.5 in one file");
        for anima in ["lora_unet_blocks_0_cross_attn_q_proj.lora_down.weight", "net.blocks.0.cross_attn.k_proj.weight"] {
            assert_eq!(base(&[anima]), "Anima", "{anima}");
        }
        // [MODEL-141] The LoRAs of FLUX.1 and FLUX.2 as each trainer names them; what fits both is left to the sides.
        for (name, wanted) in [
            ("lora_unet_double_blocks_12_img_attn_qkv.lora_down.weight", "FLUX.1"),
            ("lora_unet_single_blocks_37_modulation_lin.lora_up.weight", "FLUX.1"),
            ("transformer.single_transformer_blocks.3.proj_mlp.lora_B.weight", "FLUX.1"),
            ("diffusion_model.double_blocks.18.txt_mlp.0.lora_A.weight", "FLUX.1"),
            ("double_blocks.0.processor.qkv_lora1.down.weight", "FLUX.1"),
            // [MODEL-174] FLUX.3, by its own names, those of diffusers and of kohya.
            ("diffusion_model.content_mode_blocks.image.0.q_proj.lora_A.weight", "FLUX.3"),
            ("transformer.mode_blocks.image_cond.0.attn.to_k.lora_A.weight", "FLUX.3"),
            ("transformer.single_transformer_blocks.3.ff.linear_in.lora_A.weight", "FLUX.3"),
            ("lora_unet_single_blocks_7_mlp_in.lora_down.weight", "FLUX.3"),
            ("transformer.single_transformer_blocks.3.attn.to_qkv_mlp_proj.lora_A.weight", "FLUX.2"),
            ("transformer.transformer_blocks.0.ff.linear_in.lora_A.weight", "FLUX.2"),
            ("distilled_guidance_layer.layers.0.in_layer.weight", "Chroma"),
            ("diffusion_model.double_blocks.3.img_mod.linear.lora_A.weight", "Video"),
            ("lora_unet_double_blocks_2_img_attn_qkv.lora_down.weight", ""),
        ] {
            assert_eq!(base(&[name]), wanted, "{name}");
        }
        // [GEN-173] For which Anima a LoRA was made, told as the engine tells it (tests/test_anima_blocks.py, GEN-166).
        let blocks = |numbers: &[usize], key: &str, said: &str, name: &str| {
            let tensors: serde_json::Map<String, Value> = numbers.iter().map(|one| (format!("lora_unet_blocks_{one}_mlp_layer1.alpha"), json!({}))).collect();
            super::anima_blocks(&tensors, json!({key: said}).as_object().unwrap(), name)
        };
        let whole: Vec<usize> = (0..28).collect();
        for (numbers, wanted) in [(&whole[..], json!(28)), (&[3, 28], json!(40)), (&[45], json!(46)), (&[4, 5], json!(0)), (&[], Value::Null)] {
            assert_eq!(blocks(numbers, "", "", ""), wanted, "{numbers:?}");
        }
        for (said, wanted) in [("anima-base-v1.0.safetensors", 28), ("anima_baseV10.safetensors", 28), ("circlestone-labs/Anima-Base-v1.0-Diffusers", 28), ("animaOfficial_preview3", 28),
                               ("Anima-2B.safetensors", 28), ("anima-2.9b-preview.safetensors", 40), ("oneObsession_anima29BV1", 40), ("Turbo V4-29B", 40), ("anima 2_9B", 40),
                               ("nyx_anima.safetensors", 0), ("anima_12b", 0), ("turbo_v1.2b", 0), ("animals_2bears", 0), ("", 0)] {
            assert_eq!(blocks(&[4, 5], "ss_sd_model_name", said, ""), json!(wanted), "{said}");
            assert_eq!(blocks(&[4, 5], "", "", said), json!(wanted), "{said}");
        }
        assert_eq!(blocks(&whole, "ss_sd_model_name", "anima29B", ""), json!(40));
        assert_eq!(blocks(&[4], "modelspec.architecture", "anima-preview/lora", ""), json!(0));
        assert_eq!(super::anima_blocks(json!({"diffusion_model.llm_adapter.blocks.3.x": {}}).as_object().unwrap(), &serde_json::Map::new(), "2b"), Value::Null);
        // [MODEL-142]
        let line = |name: &str, shape: Value| super::flux_line(json!({name: {"shape": shape}}).as_object().unwrap());
        assert_eq!(line("lora_unet_single_blocks_7_linear1.lora_up.weight", json!([21504, 16])), "FLUX.1");
        assert_eq!(line("lora_unet_single_blocks_7_linear1.lora_up.weight", json!([27648, 16])), "FLUX.2");
        assert_eq!(line("diffusion_model.single_blocks.7.linear2.lora_A.weight", json!([16, 15360])), "FLUX.1");
        assert_eq!(line("diffusion_model.double_blocks.2.img_mlp.0.lora_B.weight", json!([18432, 4])), "FLUX.2");
        assert_eq!(line("lora_unet_double_blocks_2_img_attn_qkv.lora_up.weight", json!([9216, 16])), "");
        assert_eq!(line("lora_unet_single_blocks_7_linear1.lora_up.weight", json!([21504])), "");
        let said = |key: &str, value: &str| super::base_of(json!({key: value}).as_object().unwrap());
        for video in ["wan2.1", "Wan_2_2_i2v", "hunyuan-video", "ltxv", "musubi/wan21"] {
            assert_eq!(said("modelspec.architecture", video), "Video", "{video}");
        }
        assert_eq!(said("ss_sd_model_name", "swan_2_sdxl.safetensors"), "SDXL", "a word that only ends so");
        assert_eq!(base(&["transformer_blocks.0.img_mlp.gate_up.weight"]), "Qwen-Image 2.1");
        for krea in ["txtfusion.projector.weight", "diffusion_model.blocks.0.attn.wq.lora_A.weight", "transformer.text_fusion.projector.lora_A.weight",
                     "lora_unet_blocks_0_attn_wv.lora_down.weight", "diffusion_model.blocks.0.attn.to_gate.lora_A.weight"] {
            assert_eq!(base(&[krea]), "Krea 2", "{krea}");
        }
        for moss in ["layers.0.proj.qkv.weight", "model.diffusion_model.shared_block_modulation.weight", "diffusion_model.layers.0.proj.qkv.lora_A.weight",
                     "layers.0.proj.q.lora_A", "lora_unet_layers_0_proj_ffn_down.lora_down.weight", "diffusion_model.layers.41.proj.k.lokr_w1"] {
            assert_eq!(base(&[moss]), "MOSS-Image", "{moss}");
        }
        for other in ["diffusion_model.layers.0.attention.qkv.lora_A.weight", "lora_unet_input_blocks_1_1_proj_in.lora_down.weight"] {
            assert_ne!(base(&[other]), "MOSS-Image", "{other}");
        }
        assert_eq!(said("ss_base_model_version", "moss_image"), "MOSS-Image");
        // [MODEL-216] Ideogram 4, a whole model or a LoRA, its 4.6 told by the words of the file; Z-Image's rows are others.
        for ideogram in ["layers.0.attention.o.weight", "diffusion_model.layers.33.attention.o.lora_A.weight", "diffusion_model.layers.0.adaln_modulation.lora_B.weight",
                         "lora_unet_layers_0_attention_o.lora_down.weight", "embed_image_indicator.weight"] {
            assert_eq!(base(&[ideogram]), "Ideogram 4", "{ideogram}");
        }
        for other in ["diffusion_model.layers.0.attention.out.lora_A.weight", "layers.0.attention.qkv.weight", "layers.0.adaLN_modulation.1.weight", "layers.0.feed_forward.w1.weight"] {
            assert_ne!(base(&[other]), "Ideogram 4", "{other}");
        }
        assert_eq!(said("ss_base_model_version", "ideogram4"), "Ideogram 4");
        assert_eq!(said("ss_base_model_version", "ideogram-4.6-dev"), "Ideogram 4.6");
        // [MODEL-206] ERNIE-Image, a whole model or a LoRA; Z-Image's and MOSS-Image's rows and an encoder's are others.
        for ernie in ["layers.0.mlp.linear_fc2.weight", "diffusion_model.layers.0.self_attention.to_q.lora_A.weight", "transformer.layers.35.mlp.linear_fc2.lora_B.weight",
                      "lora_unet_layers_0_self_attention_to_out_0.lora_down.weight"] {
            assert_eq!(base(&[ernie]), "ERNIE-Image", "{ernie}");
        }
        for other in ["diffusion_model.layers.0.attention.to_q.lora_A.weight", "model.layers.0.mlp.gate_proj.weight", "model.layers.0.self_attn.q_proj.weight"] {
            assert_ne!(base(&[other]), "ERNIE-Image", "{other}");
        }
        assert_eq!(said("ss_base_model_version", "ernie_image"), "ERNIE-Image");
        assert_eq!(said("ss_sd_model_name", "bernie_sdxl.safetensors"), "SDXL", "a word that only holds it");
        // [MODEL-155] MiniMax H3 Image and the video model have the same layers: the whole file by its heads, a LoRA by what is said of it.
        let h3 = |tensors: Value, said: &[&str]| super::h3_image(tensors.as_object().unwrap(), said);
        let head = |side: u64| json!({"final_layer.video_out.weight": {"shape": [side, 7168]}});
        assert!(h3(head(576), &[]) && !h3(head(96), &["MiniMax H3 Image"]));
        assert!(!h3(json!({"final_layer.video_out.weight": {"shape": [576, 7168]}, "audio_patch_proj.weight": {"shape": [7168, 64]}}), &[]));
        let narrow = json!({"diffusion_model.blocks.0.mlp.fc1.lora_A.weight": {"shape": [16, 5376]}});
        assert!(h3(narrow.clone(), &["", "MiniMax-H3-Image"]) && !h3(narrow.clone(), &["", "MiniMax H3"]) && !h3(json!({"a.weight": {"shape": [16, 640]}}), &["h3_image"]));
        assert_eq!(super::video_line(narrow.as_object().unwrap()), "MiniMax H3");
        assert_eq!(said("ss_base_model_version", "minimax_h3_image"), "MiniMax H3 Image");
        for (version, wanted) in [("qwen_image", "Qwen-Image"), ("qwen_image_2512", "Qwen-Image"), ("qwen_image_2", "Qwen-Image 2.1"), ("qwen-image-2.1", "Qwen-Image 2.1")] {
            assert_eq!(said("ss_base_model_version", version), wanted, "{version}");
        }
        // [MODEL-163] [MODEL-164] [MODEL-165] Qwen-Image by a layer of its own or a block past FLUX.1's; Edit and Layered by what is said.
        let qwen = |name: &str, shape: Value, said: &str| super::qwen_line(json!({name: {"shape": shape}}).as_object().unwrap(), &["", said]);
        for (name, shape, said, wanted) in [
            ("transformer_blocks.0.img_mlp.net.2.lora_down.weight", json!([16, 3072]), "", "Qwen-Image"),
            ("base_model.model.transformer_blocks.20.attn.to_q.lora_A.weight", json!([16, 3072]), "", "Qwen-Image"),
            ("lora_unet_transformer_blocks_40_attn_to_q.lora_down.weight", json!([16, 3072]), "", "Qwen-Image"),
            ("lycoris_transformer_blocks_0_img_mlp_net_2.lokr_w1", json!([16, 16]), "", "Qwen-Image"),
            ("transformer_blocks.18.attn.to_q.lora_A.weight", json!([16, 3072]), "", ""),
            ("transformer_blocks.30.attn.to_q.lora_A.weight", json!([16, 2432]), "", ""),
            ("transformer.single_transformer_blocks.30.attn.to_q.lora_A.weight", json!([16, 3072]), "", ""),
            ("transformer_blocks.3.attn.to_q.lora_A.weight", json!([16, 3072]), "Qwen", "Qwen-Image"),
            ("transformer_blocks.3.attn.to_q.lora_A.weight", json!([16, 3072]), "Qwen 2.1", ""),
            ("transformer_blocks.40.attn.to_q.lora_A.weight", json!([16, 3072]), "Qwen-Image-Edit-2511", "Qwen-Image-Edit"),
            ("transformer_blocks.40.attn.to_q.lora_A.weight", json!([16, 3072]), "qwen_2509_scene", "Qwen-Image-Edit"),
            ("transformer_blocks.40.attn.to_q.lora_A.weight", json!([16, 3072]), "qwen_meditation", "Qwen-Image"),
            ("transformer_blocks.40.attn.to_q.lora_A.weight", json!([16, 3072]), "qwen_layered_x", "Qwen-Image-Layered"),
        ] {
            assert_eq!(qwen(name, shape, said), wanted, "{name} {said}");
        }
        // [MODEL-192] A LoRA of FLUX.1's layers is of Chroma where that is said, unless it changes a modulation.
        let chroma = |name: &str, said: &str| super::chroma_line(json!({name: {"shape": [12288, 16]}}).as_object().unwrap(), &["", said]);
        for said in ["Chroma", "chroma1-hd/lora", "Hyper-Chroma-low-step-LoRA", "the_artist_for_chromaHD", "chroma_flash"] {
            assert!(chroma("lora_unet_double_blocks_0_img_mlp_0.lora_up.weight", said), "{said}");
            assert!(!chroma("lora_unet_double_blocks_0_img_mod_lin.lora_up.weight", said), "{said}");
            assert!(!chroma("transformer.single_transformer_blocks.0.norm.linear.lora_B.weight", said), "{said}");
        }
        for said in ["", "Flux.1 D", "chromatic_glow", "chromakey", "monochroma"] {
            assert!(!chroma("lora_unet_double_blocks_0_img_mlp_0.lora_up.weight", said), "{said}");
        }
        assert_ne!(base(&["blocks.0.attn.to_gate_compress.weight"]), "Krea 2");
        assert_eq!(said("modelspec.architecture", "krea2/lora"), "Krea 2");
        assert_eq!(base(&["conditioner.embedders.1.model.ln_final.weight", "model.diffusion_model.out.0.weight"]), "SDXL");
    }

    /// [MODEL-256] Pictures made by the name a LoRA was trained under are counted as its own.
    #[test]
    fn a_lora_is_counted_by_its_other_name() {
        let root = std::env::temp_dir().join(format!("nyxd-alias-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (data, loras) = (root.join("data"), root.join("loras"));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(&loras).unwrap();
        for name in ["ink", "fog"] {
            std::fs::write(loras.join(format!("{name}.safetensors")), name).unwrap();
        }
        let facts = json!({"loras": ["ink", "fog"], "loraAliases": {"Ink_Train": "ink", "fog": "ink"}, "modelFolders": {"loras": [loras.to_string_lossy()]}});
        let row = |used, picked, last| Use { used, picked, last };
        let table = [HashMap::new(), HashMap::from([("ink".to_string(), row(1, 1, 5)), ("ink_train".to_string(), row(3, 0, 9)), ("fog".to_string(), row(7, 0, 2))])];
        let answer = answer_models(&ModelIndex::new(&data), &data, &facts, Some(&table), &HashMap::new()).1;
        let used: HashMap<&str, (u64, u64, i64)> = answer["models"].as_array().unwrap().iter()
            .map(|one| (one["file"].as_str().unwrap(), (one["use"]["used"].as_u64().unwrap(), one["use"]["picked"].as_u64().unwrap(), one["use"]["last"].as_i64().unwrap()))).collect();
        assert_eq!(used, HashMap::from([("ink.safetensors", (4, 1, 9)), ("fog.safetensors", (7, 0, 2))]));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// [MODEL-257] A model put into a folder and asked for at once was not listed: the word of the change
    /// was still on its way. Here it never comes.
    #[test]
    fn a_new_model_is_listed_before_the_watch_tells_of_it() {
        let root = std::env::temp_dir().join(format!("nyxd-unheard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (data, loras) = (root.join("data"), root.join("loras"));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(loras.join("sub")).unwrap();
        std::fs::write(loras.join("a.safetensors"), b"x").unwrap();
        let index = ModelIndex::new(&data);
        let unheard = || {
            std::thread::sleep(SAME_MOMENT * 2);
            let listed = names(&index, &loras, "");
            for listing in index.listings.lock().unwrap().values_mut() {
                listing._watch = notify::recommended_watcher(|_| {}).unwrap();
                listing.changed = Default::default();
            }
            listed
        };
        assert_eq!(unheard(), ["a.safetensors="]);
        std::fs::write(loras.join("b.safetensors"), b"x").unwrap();
        assert_eq!(names(&index, &loras, ""), ["a.safetensors=", "b.safetensors="]);
        // Another in the very same moment as the one before.
        std::fs::write(loras.join("c.safetensors"), b"x").unwrap();
        assert_eq!(names(&index, &loras, "").len(), 3);
        assert_eq!(unheard().len(), 3);
        std::fs::write(loras.join("sub").join("d.safetensors"), b"x").unwrap();
        assert_eq!(names(&index, &loras, "").len(), 4);
        assert_eq!(unheard().len(), 4);
        std::fs::remove_file(loras.join("a.safetensors")).unwrap();
        assert_eq!(names(&index, &loras, "").len(), 3);
        drop(index);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_list_is_kept_until_its_folders_change_or_a_minute_goes_by() {
        let root = std::env::temp_dir().join(format!("nyxd-watch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (data, loras) = (root.join("data"), root.join("loras"));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(&loras).unwrap();
        std::fs::write(loras.join("a.safetensors"), b"x").unwrap();
        let index = ModelIndex::new(&data);
        // A folder changed this very moment is read again each time.
        std::thread::sleep(SAME_MOMENT * 2);
        assert_eq!(names(&index, &loras, ""), ["a.safetensors="]);
        assert_eq!(index.listings.lock().unwrap().len(), 1);
        let made = || index.made_count.load(Ordering::SeqCst);
        // Kept while nothing changed.
        assert_eq!(made(), 1);
        assert_eq!(names(&index, &loras, ""), ["a.safetensors="]);
        assert_eq!(names(&index, &loras, "a"), ["a.safetensors="]);
        assert_eq!(made(), 1, "the kept list was used");
        // The cache file changed (the engine wrote it, or it broke): made again, and written whole.
        std::fs::write(data.join("models-index.json"), "{broken").unwrap();
        names(&index, &loras, "");
        assert_eq!(made(), 2);
        assert!(std::fs::read_to_string(data.join("models-index.json")).unwrap().starts_with(&format!("{{\"version\": {CACHE_VERSION}")));
        names(&index, &loras, "");
        assert_eq!(made(), 2);
        // A query picks from the kept list.
        std::fs::write(loras.join("b.safetensors"), b"x").unwrap();
        until(&index, &loras, &["a.safetensors=", "b.safetensors="]);
        assert_eq!(names(&index, &loras, "B"), ["b.safetensors="]);
        assert!(names(&index, &loras, "zzz").is_empty());
        // A sidecar written in place, a new subfolder with a model, a file removed, one renamed.
        std::fs::write(loras.join("a.json"), r#"{"activation text": "soft look"}"#).unwrap();
        until(&index, &loras, &["a.safetensors=soft look", "b.safetensors="]);
        // The index keeps a sidecar's time in whole seconds (as the engine does): a second on.
        std::fs::write(loras.join("a.json"), r#"{"activation text": "hard look"}"#).unwrap();
        std::fs::File::options().write(true).open(loras.join("a.json")).unwrap().set_modified(SystemTime::now() + Duration::from_secs(2)).unwrap();
        until(&index, &loras, &["a.safetensors=hard look", "b.safetensors="]);
        std::fs::create_dir_all(loras.join("sub")).unwrap();
        std::fs::write(loras.join("sub").join("c.safetensors"), b"x").unwrap();
        until(&index, &loras, &["a.safetensors=hard look", "b.safetensors=", "sub/c.safetensors="]);
        // The subfolder is watched itself now.
        std::fs::write(loras.join("sub").join("d.safetensors"), b"x").unwrap();
        until(&index, &loras, &["a.safetensors=hard look", "b.safetensors=", "sub/c.safetensors=", "sub/d.safetensors="]);
        std::fs::remove_file(loras.join("b.safetensors")).unwrap();
        std::fs::rename(loras.join("sub").join("c.safetensors"), loras.join("sub").join("e.safetensors")).unwrap();
        until(&index, &loras, &["a.safetensors=hard look", "sub/d.safetensors=", "sub/e.safetensors="]);
        // A minute without a word: made again.
        std::thread::sleep(SAME_MOMENT * 2);
        names(&index, &loras, "");
        let before = made();
        names(&index, &loras, "");
        assert_eq!(made(), before);
        index.age(KEPT_FOR - Duration::from_secs(1));
        names(&index, &loras, "");
        assert_eq!(made(), before, "not yet a minute");
        index.age(Duration::from_secs(1));
        names(&index, &loras, "");
        assert_eq!(made(), before + 1, "made again after the minute");
        // Folders not there are never kept: nothing to watch, nothing listed.
        let none = root.join("none");
        let before = made();
        assert!(names(&index, &none, "").is_empty());
        assert!(names(&index, &none, "").is_empty());
        assert_eq!(made(), before + 2);
        // Nor with one there and one not: the one not there is seen as soon as it is made.
        let both = [loras.to_string_lossy().into_owned(), none.to_string_lossy().into_owned()];
        assert_eq!(index.list("loras", &both, "").len(), 3);
        std::fs::create_dir_all(&none).unwrap();
        std::fs::write(none.join("n.safetensors"), b"x").unwrap();
        assert_eq!(index.list("loras", &both, "").len(), 4);
        // Each kind and set of folders is a list of its own, and there are never too many.
        for n in 0..MOST_KEPT + 3 {
            let folder = root.join(format!("more{n}"));
            std::fs::create_dir_all(&folder).unwrap();
            names(&index, &folder, "");
            assert!(index.listings.lock().unwrap().len() <= MOST_KEPT);
        }
        // Another kind over the same folder is a list of its own.
        let other: Vec<Value> = index.list("checkpoints", &[loras.to_string_lossy().into_owned()], "");
        assert_eq!(other.iter().map(|entry| entry["kind"].as_str().unwrap()).collect::<Vec<_>>(), ["checkpoints"; 3]);
        assert!(index.list("nothing", &[loras.to_string_lossy().into_owned()], "").is_empty());
        drop(index);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
