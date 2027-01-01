//! What a picture file says of how it was made (`POST /picture/read`): a port of
//! nyxdiffusion/file_read.py (`read`, `read_graph`, `user_comment`, `loras_in`) and of
//! `Works.answer_picture_read`, which judges it against this host and gives "take", the values
//! for the request in this host's terms. Nothing is written anywhere.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::checkpoint_names;
use crate::library::{self, truthy};
use crate::foreign;
use crate::making::Here;
use crate::pictures;
use crate::py;

pub const MAX_READ: usize = 64 * 1024 * 1024;

use crate::request::MAX_TEXT;
const MAX_NAME: usize = 200;
/// NyxDiffusion's own chunk, and the name it had before (NyxxWorks): read, never written.
const CHUNK: &str = "nyxdiffusion";
const OLD_CHUNK: &str = "nyxxworks";
const EXIF_IFD: u16 = 0x8769;
const USER_COMMENT: u16 = 0x9286;
const SAMPLERS: [&str; 2] = ["KSampler", "KSamplerAdvanced"];

/// file_read.KNOWN_NAMES: ComfyUI's names of the samplers and schedules the A1111 family calls
/// otherwise, for a host that has no table of its own (names.json).
const KNOWN_SAMPLERS: &[(&str, &str)] = &[
    ("euler", "Euler"), ("euler_ancestral", "Euler a"), ("heun", "Heun"), ("dpm_2", "DPM2"),
    ("dpm_2_ancestral", "DPM2 a"), ("lms", "LMS"), ("dpm_fast", "DPM fast"), ("dpm_adaptive", "DPM adaptive"),
    ("dpmpp_2s_ancestral", "DPM++ 2S a"), ("dpmpp_sde", "DPM++ SDE"), ("dpmpp_2m", "DPM++ 2M"),
    ("dpmpp_2m_sde", "DPM++ 2M SDE"), ("dpmpp_2m_sde_heun", "DPM++ 2M SDE Heun"), ("dpmpp_3m_sde", "DPM++ 3M SDE"), ("ddim", "DDIM"), ("uni_pc", "UniPC"),
    ("lcm", "LCM"), ("restart", "Restart"),
    ("euler_a2", "Euler A2"), ("euler_dy", "Euler Dy"), ("euler_smea_dy", "Euler SMEA Dy"), ("euler_negative", "Euler Negative"),
    ("euler_dy_negative", "Euler Negative Dy"), ("kohaku_lonyu_yog", "Kohaku_LoNyu_Yog"), ("dpmpp_2m_dy", "DPM++ 2M DY"),
    ("dpmpp_3m_dy", "DPM++ 3M DY"), ("dpmpp_3m_sde_dy", "DPM++ 3M SDE DY"), ("euler_dy_cfg_pp", "Euler DY CFG++"),
    ("euler_smea_dy_cfg_pp", "Euler SMEA DY CFG++"), ("euler_ancestral_dy_cfg_pp", "Euler A DY CFG++"),
    ("dpmpp_2m_dy_cfg_pp", "DPM++ 2M DY CFG++"), ("dpmpp_sde_cfg_pp", "DPM++ SDE CFG++"), ("dpmpp_3m_sde_cfg_pp", "DPM++ 3M SDE CFG++"),
    ("dpmpp_sde_classic", "DPM++ SDE Classic"),
];
const KNOWN_SCHEDULERS: &[(&str, &str)] = &[
    ("normal", "Normal"), ("karras", "Karras"), ("exponential", "Exponential"), ("sgm_uniform", "SGM Uniform"),
    ("simple", "Simple"), ("ddim_uniform", "DDIM"), ("beta", "Beta"), ("kl_optimal", "KL Optimal"),
    ("align_your_steps", "Align Your Steps"),
    ("polyexponential", "Polyexponential"), ("sinusoidal_sf", "Sinusoidal SF"), ("invcosinusoidal_sf", "Invcosinusoidal SF"),
    ("react_cosinusoidal_dynsf", "React Cosinusoidal DynSF"), ("cosine", "Cosine"), ("cosexpblend", "Cosine-exponential Blend"),
    ("phi", "Phi"), ("laplace", "Laplace"), ("karras_dynamic", "Karras Dynamic"), ("turbo", "Turbo"),
    ("align_your_steps_32", "Align Your Steps 32"), ("linear_quadratic", "Linear Quadratic"),
];

fn regex(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("a fixed pattern"))
}

fn text_of(value: Option<&Value>) -> String {
    if truthy(value) { py::py_str(value.unwrap_or(&Value::Null)) } else { String::new() }
}

fn is_number(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Number(_)))
}

// ------------------------------------------------------------------ EXIF

/// A value of an EXIF entry as Pillow gives it, where it matters here.
enum Tagged {
    Text(String),
    Bytes(Vec<u8>),
    Other,
}

struct Tiff<'a> {
    data: &'a [u8],
    big: bool,
}

impl Tiff<'_> {
    fn u16_at(&self, at: usize) -> Option<u16> {
        let bytes: [u8; 2] = self.data.get(at..at + 2)?.try_into().ok()?;
        Some(if self.big { u16::from_be_bytes(bytes) } else { u16::from_le_bytes(bytes) })
    }

    fn u32_at(&self, at: usize) -> Option<u32> {
        let bytes: [u8; 4] = self.data.get(at..at + 4)?.try_into().ok()?;
        Some(if self.big { u32::from_be_bytes(bytes) } else { u32::from_le_bytes(bytes) })
    }

    /// The entries of the IFD at `offset`: tag, its value (Pillow's ImageFileDirectory_v2,
    /// an entry whose data runs past the end left out).
    fn ifd(&self, offset: usize) -> Vec<(u16, u16, Vec<u8>)> {
        let mut found = Vec::new();
        let Some(count) = self.u16_at(offset) else { return found };
        for at in 0..count as usize {
            let entry = offset + 2 + at * 12;
            let (Some(tag), Some(kind), Some(many)) = (self.u16_at(entry), self.u16_at(entry + 2), self.u32_at(entry + 4)) else { break };
            let unit = match kind {
                1 | 2 | 6 | 7 => 1,
                3 | 8 => 2,
                4 | 9 | 11 | 13 => 4,
                5 | 10 | 12 => 8,
                _ => continue,
            };
            let size = unit * many as usize;
            let data = if size <= 4 {
                self.data.get(entry + 8..entry + 8 + size)
            } else {
                self.u32_at(entry + 8).and_then(|start| self.data.get(start as usize..start as usize + size))
            };
            if let Some(data) = data {
                found.retain(|(one, _, _): &(u16, u16, Vec<u8>)| *one != tag);
                found.push((tag, kind, data.to_vec()));
            }
        }
        found
    }

    fn value(&self, entries: &[(u16, u16, Vec<u8>)], tag: u16) -> Option<Tagged> {
        let (_, kind, data) = entries.iter().find(|(one, _, _)| *one == tag)?;
        Some(match kind {
            1 | 7 => Tagged::Bytes(data.clone()),
            2 => {
                let data = data.strip_suffix(b"\0").unwrap_or(data);
                Tagged::Text(data.iter().map(|byte| char::from(*byte)).collect())
            }
            _ => Tagged::Other,
        })
    }
}

/// The UserComment of an EXIF block ("Exif\0\0" first or not), from the Exif IFD, else IFD0.
fn user_comment_of(exif: &[u8]) -> Option<Tagged> {
    let data = exif.strip_prefix(b"Exif\0\0").unwrap_or(exif);
    let big = match data.get(..4)? {
        b"II*\0" => false,
        b"MM\0*" => true,
        _ => return None,
    };
    let tiff = Tiff { data, big };
    let first = tiff.ifd(tiff.u32_at(4)? as usize);
    let in_exif = first.iter().find(|(tag, _, _)| *tag == EXIF_IFD).and_then(|(_, kind, value)| {
        let bytes: [u8; 4] = value.as_slice().try_into().ok().filter(|_| matches!(kind, 4 | 13))?;
        let pointer = if big { u32::from_be_bytes(bytes) } else { u32::from_le_bytes(bytes) };
        tiff.value(&tiff.ifd(pointer as usize), USER_COMMENT)
    });
    in_exif.or_else(|| tiff.value(&first, USER_COMMENT))
}

/// `bytes.decode(codec, "replace")` for UTF-16.
fn utf16(body: &[u8], big: bool) -> String {
    let units: Vec<u16> = body.chunks(2).filter(|pair| pair.len() == 2).map(|pair| if big { u16::from_be_bytes([pair[0], pair[1]]) } else { u16::from_le_bytes([pair[0], pair[1]]) }).collect();
    let mut text: String = char::decode_utf16(units).map(|one| one.unwrap_or(char::REPLACEMENT_CHARACTER)).collect();
    if body.len() % 2 == 1 {
        text.push(char::REPLACEMENT_CHARACTER);
    }
    text
}

/// `user_comment`: the text of the UserComment and how it was written ("" when none).
fn user_comment(exif: Option<&[u8]>) -> (String, String) {
    let found = exif.and_then(user_comment_of);
    let found = match found {
        Some(Tagged::Text(text)) => return (text, "text".into()),
        Some(Tagged::Bytes(bytes)) if !bytes.is_empty() => bytes,
        _ => return (String::new(), String::new()),
    };
    let head = &found[..found.len().min(8)];
    let body = &found[found.len().min(8)..];
    let trimmed = |text: String| text.trim_end_matches('\0').to_string();
    if head.starts_with(b"UNICODE") {
        if body.is_empty() {
            return (String::new(), "UNICODE".into());
        }
        let big = body[0] == 0;
        return (trimmed(utf16(body, big)), format!("UNICODE {}", if big { "big-endian" } else { "little-endian" }));
    }
    if head.starts_with(b"ASCII") {
        let text: String = body.iter().map(|byte| if byte.is_ascii() { char::from(*byte) } else { char::REPLACEMENT_CHARACTER }).collect();
        return (trimmed(text), "ASCII".into());
    }
    if head.iter().all(|byte| *byte == 0) {
        return (trimmed(String::from_utf8_lossy(body).into_owned()), "undefined".into());
    }
    (trimmed(String::from_utf8_lossy(&found).into_owned()), "no charset".into())
}

/// A JPEG's APP segments before its picture: the EXIF block, and whether it is an MPO
/// (an MPF block of more than one picture, and no Ultra HDR mark), as Pillow's jpeg_factory.
fn jpeg_parts(data: &[u8]) -> (Option<Vec<u8>>, bool) {
    let (mut exif, mut pictures, mut hdr) = (None, 0u32, false);
    let mut at = 2;
    while at + 4 <= data.len() && data[at] == 0xFF {
        let marker = data[at + 1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if marker == 0xFF || (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            at += if marker == 0xFF { 1 } else { 2 };
            continue;
        }
        let length = usize::from(u16::from_be_bytes([data[at + 2], data[at + 3]]));
        let Some(body) = data.get(at + 4..at + 2 + length.max(2)) else { break };
        if marker == 0xE1 && body.starts_with(b"Exif\0\0") && exif.is_none() {
            exif = Some(body.to_vec());
        }
        if marker == 0xE1 && body.windows(16).any(|window| window == b" hdrgm:Version=\"") {
            hdr = true;
        }
        if marker == 0xE2 && body.starts_with(b"MPF\0") {
            let mpf = &body[4..];
            let big = mpf.starts_with(b"MM\0*");
            if mpf.starts_with(b"II*\0") || big {
                let tiff = Tiff { data: mpf, big };
                if let Some(first) = tiff.u32_at(4) {
                    for (tag, kind, value) in tiff.ifd(first as usize) {
                        if tag == 0xB001 && kind == 4 && value.len() == 4 {
                            pictures = if big { u32::from_be_bytes(value[..4].try_into().unwrap_or_default()) } else { u32::from_le_bytes(value[..4].try_into().unwrap_or_default()) };
                        }
                    }
                }
            }
        }
        at += 2 + length;
    }
    (exif, pictures > 1 && !hdr)
}

/// A WebP's EXIF chunk.
fn webp_exif(data: &[u8]) -> Option<Vec<u8>> {
    if data.get(..4)? != b"RIFF" || data.get(8..12)? != b"WEBP" {
        return None;
    }
    let mut at = 12;
    while at + 8 <= data.len() {
        let size = u32::from_le_bytes(data[at + 4..at + 8].try_into().ok()?) as usize;
        if &data[at..at + 4] == b"EXIF" {
            return data.get(at + 8..at + 8 + size).map(<[u8]>::to_vec);
        }
        at += 8 + size + size % 2;
    }
    None
}

// ------------------------------------------------------------------ the words

/// `loras_in`: the LoRAs named in words as <lora:name:weight>, in order, each once.
pub fn loras_in(words: &str) -> Vec<Value> {
    static LORA: OnceLock<Regex> = OnceLock::new();
    let lora = regex(&LORA, crate::lora_names::TAG);
    let (mut found, mut seen) = (Vec::new(), HashSet::new());
    for captures in lora.captures_iter(words) {
        let name = py::strip(&captures[1]).to_string();
        if name.is_empty() || !seen.insert(name.clone()) {
            continue;
        }
        let (te, unet) = crate::lora_names::weights(&captures[2]);
        let [te, weight] = [te, unet].map(|text| py::float(&text).filter(|value| value.is_finite()).unwrap_or(1.0));
        let mut lora = json!({"name": name, "weight": weight});
        if te != weight {
            lora["te"] = json!(te);
        }
        found.push(lora);
    }
    found
}

// ------------------------------------------------------------------ a ComfyUI graph

/// `_link`: the node a graph input comes from: ["12", 0] gives "12".
fn link(value: Option<&Value>) -> Option<String> {
    let Some(Value::Array(pair)) = value else { return None };
    if pair.len() != 2 {
        return None;
    }
    match &pair[0] {
        Value::String(id) => Some(id.clone()),
        Value::Number(number) if number.is_i64() || number.is_u64() => Some(number.to_string()),
        _ => None,
    }
}

fn kind_of(node: &Map<String, Value>) -> String {
    text_of(node.get("class_type"))
}

fn inputs_of(node: &Map<String, Value>) -> &Map<String, Value> {
    static NONE: OnceLock<Map<String, Value>> = OnceLock::new();
    match node.get("inputs") {
        Some(Value::Object(inputs)) => inputs,
        _ => NONE.get_or_init(Map::new),
    }
}

/// A graph longer than this, or of more samplers, is not read: nobody's own is, and one made to
/// be slow would hold the server.
const MAX_GRAPH: usize = 8 * 1024 * 1024;
const MAX_SAMPLERS: usize = 100;
/// How much looking for the words of one side may cost: a node 100, each input and letter 1.
const MAX_WORDS_COST: usize = 1_000_000;
/// The words of an encoder: one text, or one for each of its models (SDXL, Flux, SD 3).
const TEXTS: [&str; 6] = ["text", "text_g", "text_l", "clip_l", "clip_g", "t5xxl"];

/// `_raw`: the node an input is joined to.
fn raw_of<'a>(graph: &'a Map<String, Value>, value: Option<&Value>) -> Option<(String, &'a Map<String, Value>)> {
    let node = graph.get(&link(value)?)?.as_object()?;
    Some((kind_of(node), inputs_of(node)))
}

/// `_said`: an input as written, or as ComfyUI's own boxes, switches and joined texts before it
/// say; the link to the node that says something else.
fn said(graph: &Map<String, Value>, value: Option<&Value>) -> Value {
    said_within(graph, value, &mut (100, 200_000))
}

/// `left`: how many nodes and letters more.
fn said_within(graph: &Map<String, Value>, value: Option<&Value>, left: &mut (usize, usize)) -> Value {
    static NULL: Value = Value::Null;
    let mut value = value.unwrap_or(&NULL);
    loop {
        let Some(nodes) = left.0.checked_sub(1) else { return value.clone() };
        left.0 = nodes;
        let Some((kind, inputs)) = raw_of(graph, Some(value)) else { return value.clone() };
        if kind.starts_with("Primitive") {
            value = inputs.get("value").unwrap_or(&NULL);
        } else if kind == "ComfySwitchNode" {
            let Value::Bool(on) = said_within(graph, inputs.get("switch"), left) else { return value.clone() };
            value = inputs.get(if on { "on_true" } else { "on_false" }).unwrap_or(&NULL);
        } else if kind == "PreviewAny" {
            let source = said_within(graph, inputs.get("source"), left);
            return if source.is_string() || link(Some(&source)).is_some() { source } else { value.clone() };
        } else if kind == "StringConcatenate" {
            let none = json!("");
            let parts = ["string_a", "string_b", "delimiter"].map(|key| said_within(graph, Some(inputs.get(key).unwrap_or(&none)), left));
            let [Value::String(first), Value::String(second), Value::String(between)] = &parts else { return value.clone() };
            let Some(letters) = left.1.checked_sub([first, second, between].iter().map(|part| part.chars().count()).sum()) else { return value.clone() };
            left.1 = letters;
            return json!(format!("{first}{between}{second}"));
        } else {
            return value.clone();
        }
    }
}

/// `_node`: the node an input comes from, past the switches.
fn node_of<'a>(graph: &'a Map<String, Value>, value: Option<&Value>) -> Option<(String, &'a Map<String, Value>)> {
    raw_of(graph, Some(&said(graph, value)))
}

/// `_sampled`: the inputs of a sampler as KSampler has them. SamplerCustom and
/// SamplerCustomAdvanced have theirs in nodes of their own: the noise, the guider, the sampler
/// and the sigmas.
fn sampled(graph: &Map<String, Value>, node: &Map<String, Value>) -> Map<String, Value> {
    let inputs = inputs_of(node);
    let mut made = inputs.clone();
    let mut take = |from: &Map<String, Value>, keys: &[(&str, &str)]| {
        for (key, name) in keys {
            made.insert((*key).into(), from.get(*name).cloned().unwrap_or(Value::Null));
        }
    };
    if kind_of(node).starts_with("SamplerCustom") {
        if let Some((kind, noise)) = node_of(graph, inputs.get("noise")) {
            if kind == "RandomNoise" {
                take(noise, &[("noise_seed", "noise_seed")]);
            }
        }
        if let Some((kind, guider)) = node_of(graph, inputs.get("guider")).filter(|(kind, _)| !kind.is_empty()) {
            take(guider, &[("model", "model")]);
            if kind == "CFGGuider" || kind == "DualModelGuider" {
                take(guider, &[("positive", "positive"), ("negative", "negative"), ("cfg", "cfg")]);
            } else if kind == "BasicGuider" {
                // The words alone, as a CFG of 1 has them.
                take(guider, &[("positive", "conditioning")]);
                take(json!({"cfg": 1}).as_object().expect("an object"), &[("cfg", "cfg")]);
            }
        }
        if let Some((kind, sampler)) = node_of(graph, inputs.get("sampler")) {
            if kind == "KSamplerSelect" {
                take(sampler, &[("sampler_name", "sampler_name")]);
            }
        }
        if let Some((kind, sigmas)) = node_of(graph, inputs.get("sigmas")) {
            if kind.ends_with("Scheduler") {
                take(sigmas, &[("steps", "steps"), ("scheduler", "scheduler")]);
            }
        }
    }
    for key in ["steps", "cfg", "sampler_name", "scheduler", "seed", "noise_seed", "model", "positive", "negative"] {
        if let Some(value) = made.get(key) {
            let value = said(graph, Some(value));
            made.insert(key.into(), value);
        }
    }
    made
}

fn is_sampler(kind: &str) -> bool {
    SAMPLERS.contains(&kind) || kind.starts_with("SamplerCustom")
}

/// `_empty_start`: the empty latent a sampler's latent comes from, through nodes that pass one
/// latent on.
fn empty_start(graph: &Map<String, Value>, node_id: Option<String>) -> Option<String> {
    static EMPTY: OnceLock<Regex> = OnceLock::new();
    let empty = regex(&EMPTY, r"^Empty.*Latent");
    let mut seen = HashSet::new();
    let mut node_id = node_id;
    while let Some(id) = node_id.take() {
        if !seen.insert(id.clone()) {
            return None;
        }
        let node = graph.get(&id)?.as_object()?;
        let kind = kind_of(node);
        if empty.is_match(&kind) {
            return Some(id);
        }
        if kind.contains("Upscale") || kind.contains("Encode") || is_sampler(&kind) {
            return None;
        }
        let links: Vec<String> = inputs_of(node).values().filter_map(|value| link(Some(value))).collect();
        if links.len() != 1 {
            return None;
        }
        node_id = links.into_iter().next();
    }
    None
}

/// `_words`: the words a conditioning comes from: Ok(text), or Err(the class of the node that
/// is not plain text, or "nothing"). `apart`: set where the encoders of a node had each a text of its own.
fn words(graph: &Map<String, Value>, node_id: Option<&str>, depth: usize, left: &mut usize, apart: &mut bool) -> Result<String, String> {
    let node = node_id.and_then(|id| graph.get(id)).and_then(Value::as_object);
    let Some(node) = node.filter(|_| depth <= 20) else { return Err("nothing".into()) };
    let kind = kind_of(node);
    let inputs = inputs_of(node);
    // Two inputs from one node, twenty times over, are a million ways to the same words.
    *left = left.checked_sub(100 + inputs.len()).ok_or("nothing")?;
    if kind.starts_with("CLIPTextEncode") || kind.starts_with("TextEncode") {
        let keys: &[&str] = if kind.starts_with("CLIP") { &TEXTS } else { &["prompt"] };
        let given: Vec<&Value> = keys.iter().filter_map(|key| inputs.get(*key)).collect();
        let texts: Vec<Value> = given.iter().map(|text| said(graph, Some(text))).collect();
        *left = left.checked_sub(texts.iter().filter_map(Value::as_str).map(|text| text.chars().count()).sum()).ok_or("nothing")?;
        if !texts.is_empty() && texts.iter().all(|text| text.is_string()) {
            let mut unique: Vec<&str> = Vec::new();
            for text in &texts {
                let text = text.as_str().unwrap_or("");
                if !unique.contains(&text) {
                    unique.push(text);
                }
            }
            unique.retain(|text| !text.is_empty());
            *apart |= unique.len() > 1;
            return Ok(unique.join(", "));
        }
        let bad = given.iter().zip(&texts).find(|(_, text)| !text.is_string()).and_then(|(first, text)| link(Some(text)).or_else(|| link(Some(first))));
        let other = bad.and_then(|id| graph.get(&id)).and_then(Value::as_object);
        return Err(match other {
            Some(other) => py::py_str(other.get("class_type").unwrap_or(&Value::Null)),
            None => kind,
        });
    }
    if kind.starts_with("ConditioningCombine") || kind.starts_with("ConditioningConcat") {
        let mut keys: Vec<&String> = inputs.keys().collect();
        keys.sort();
        let mut parts = Vec::new();
        for key in keys {
            let Some(from) = link(Some(&said(graph, inputs.get(key)))) else { continue };
            parts.push(words(graph, Some(&from), depth + 1, left, apart)?);
        }
        return Ok(parts.into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(", "));
    }
    // Emptied: nothing is left of the words it came from (the negative of Flux and Z-Image).
    if kind == "ConditioningZeroOut" {
        return Ok(String::new());
    }
    // Nodes that set the area, strength or timing of words, or lay a picture beside them, pass them on.
    if kind.starts_with("ConditioningSet") || ["FluxGuidance", "ReferenceLatent", "FluxKontextMultiReferenceLatentMethod"].contains(&kind.as_str()) {
        if let Some(from) = link(Some(&said(graph, inputs.get("conditioning")))) {
            return words(graph, Some(&from), depth + 1, left, apart);
        }
    }
    Err(kind)
}

/// The guidance of FLUX.1 the words go to a sampler with: the last FluxGuidance or CLIPTextEncodeFlux
/// before it, through the nodes that pass one conditioning on.
fn guidance(graph: &Map<String, Value>, node_id: Option<String>) -> Option<Value> {
    let mut node_id = node_id;
    for _ in 0..20 {
        let node = graph.get(&node_id?)?.as_object()?;
        let (kind, inputs) = (kind_of(node), inputs_of(node));
        if kind == "FluxGuidance" || kind == "CLIPTextEncodeFlux" {
            return Some(said(graph, inputs.get("guidance"))).filter(Value::is_number);
        }
        node_id = link(Some(&said(graph, inputs.get("conditioning"))));
    }
    None
}

/// `_model`: the checkpoint a sampler's model comes from, through LoRA loaders, and those
/// LoRAs from the checkpoint out.
fn model(graph: &Map<String, Value>, node_id: Option<String>) -> (Option<String>, Vec<Value>) {
    static ENDING: OnceLock<Regex> = OnceLock::new();
    let ending = regex(&ENDING, r"\.safetensors$");
    let mut loras = Vec::new();
    let mut seen = HashSet::new();
    let mut node_id = node_id;
    while let Some(id) = node_id.take() {
        if !seen.insert(id.clone()) {
            break;
        }
        let Some(node) = graph.get(&id).and_then(Value::as_object) else { break };
        let kind = kind_of(node);
        let inputs = inputs_of(node);
        if kind.starts_with("CheckpointLoader") || kind == "UNETLoader" || kind == "UnetLoaderGGUF" {
            let name = if truthy(inputs.get("ckpt_name")) { inputs.get("ckpt_name") } else { inputs.get("unet_name") };
            loras.reverse();
            return (said(graph, name).as_str().map(str::to_string), loras);
        }
        if kind.starts_with("LoraLoader") {
            if let Value::String(name) = said(graph, inputs.get("lora_name")) {
                let file = name.replace('\\', "/");
                let file = file.rsplit('/').next().unwrap_or("");
                let weight = match said(graph, inputs.get("strength_model")) {
                    Value::Number(number) => number.as_f64().unwrap_or(1.0),
                    _ => 1.0,
                };
                loras.push(json!({"name": ending.replace(file, "").into_owned(), "weight": weight}));
                // The CLIP's weight is one of its own; a loader without a CLIP leaves it alone.
                let clip = match inputs.get("strength_clip") {
                    _ if kind == "LoraLoaderModelOnly" => Some(0.0),
                    None => None,
                    clip => said(graph, clip).as_f64(),
                };
                if let Some(clip) = clip.filter(|clip| *clip != weight && clip.abs() < 1e6) {
                    loras.last_mut().expect("just put in")["te"] = json!(clip);
                }
                let whole = name.replace('\\', "/");
                if whole.contains('/') {
                    // Its folder tells two of one name apart.
                    loras.last_mut().expect("just put in")["file"] = json!(whole);
                }
            }
        }
        node_id = link(Some(&said(graph, inputs.get("model"))));
    }
    loras.reverse();
    (None, loras)
}

/// `read_graph`: what a ComfyUI graph as run says, by the empty-picture rule.
fn read_graph(graph: &Map<String, Value>, found: &mut Map<String, Value>) {
    found.insert("words".into(), Value::Null);
    found.insert("negative".into(), Value::Null);
    found.insert("settings".into(), json!({}));
    found.insert("loras".into(), json!([]));
    let samplers: Vec<(&String, &Map<String, Value>)> =
        graph.iter().filter_map(|(id, node)| Some((id, node.as_object()?))).filter(|(_, node)| is_sampler(&kind_of(node))).collect();
    if samplers.len() > MAX_SAMPLERS {
        found.insert("comfy".into(), json!({"samplers": samplers.len(), "read_from": null, "why": "its graph could not be read"}));
        return;
    }
    let first: Vec<(&String, &Map<String, Value>, String)> = samplers
        .iter()
        .filter_map(|(id, node)| empty_start(graph, link(Some(&said(graph, inputs_of(node).get("latent_image"))))).map(|start| (*id, *node, start)))
        .collect();
    let mut comfy = json!({"samplers": samplers.len(), "read_from": null, "why": null});
    if first.len() != 1 {
        comfy["why"] = json!(if first.is_empty() {
            "no sampler starts from an empty picture".to_string()
        } else {
            format!("{} samplers start from an empty picture, so which one made it cannot be told", first.len())
        });
        found.insert("comfy".into(), comfy);
        return;
    }
    let (id, node, start) = &first[0];
    let kind = kind_of(node);
    comfy["read_from"] = json!(format!("{id} · {kind}"));
    let inputs = &sampled(graph, node);
    let empty = graph.get(start).and_then(Value::as_object).map(inputs_of);
    let mut settings = Map::new();
    for (key, name) in [("steps", "steps"), ("cfg", "cfg"), ("sampler", "sampler_name"), ("scheduler", "scheduler")] {
        if let Some(value @ (Value::Number(_) | Value::String(_))) = inputs.get(name) {
            settings.insert(key.into(), value.clone());
        }
    }
    let seed = if inputs.contains_key("seed") { inputs.get("seed") } else { inputs.get("noise_seed") };
    if let Some(seed @ Value::Number(number)) = seed {
        if number.is_i64() || number.is_u64() {
            settings.insert("seed".into(), seed.clone());
        }
    }
    for key in ["width", "height"] {
        if let Value::Number(number) = said(graph, empty.and_then(|empty| empty.get(key))) {
            if number.is_i64() || number.is_u64() {
                settings.insert(key.into(), Value::Number(number));
            }
        }
    }
    let (checkpoint, loras) = model(graph, link(inputs.get("model")));
    if let Some(checkpoint) = checkpoint.filter(|name| !name.is_empty()) {
        settings.insert("model".into(), json!(checkpoint));
    }
    if let Some(guidance) = guidance(graph, link(inputs.get("positive"))) {
        settings.insert("guidance".into(), guidance);
    }
    found.insert("settings".into(), Value::Object(settings));
    found.insert("loras".into(), Value::Array(loras));
    let (mut whys, mut apart) = (Vec::new(), false);
    for (side, key) in [("words", "positive"), ("negative", "negative")] {
        match words(graph, link(inputs.get(key)).as_deref(), 0, &mut { MAX_WORDS_COST }, &mut apart) {
            Ok(text) => {
                found.insert(side.into(), json!(text));
            }
            Err(why) => {
                found.insert(side.into(), Value::Null);
                if !why.is_empty() && why != "nothing" {
                    whys.push(why);
                }
            }
        }
    }
    if apart {
        found.insert("notes".into(), json!(["two_texts"]));
    }
    if let Some(why) = whys.first() {
        comfy["why"] = json!(format!("they come from a node that is not plain text ({why})"));
    }
    found.insert("comfy".into(), comfy);
}

/// JSON as Python writes it: NaN, Infinity and -Infinity outside strings are read as null. ComfyUI
/// itself saves `"is_changed": [NaN]` in the graph of a node that always runs anew.
pub fn read_json(text: &str) -> serde_json::Result<Value> {
    serde_json::from_str(text).or_else(|why| {
        let (mut made, mut rest, mut quoted) = (String::with_capacity(text.len()), text, false);
        let mut changed = false;
        while let Some(letter) = rest.chars().next() {
            let word = if quoted { None } else { ["NaN", "Infinity", "-Infinity"].into_iter().find(|word| rest.starts_with(word)) };
            // In a string a backslash takes the letter after it along.
            let taken = match (word, letter) {
                (Some(word), _) => word.len(),
                (None, '\\') if quoted => 1 + rest[1..].chars().next().map_or(0, char::len_utf8),
                _ => letter.len_utf8(),
            };
            quoted ^= letter == '"';
            made.push_str(if word.is_some() { "null" } else { &rest[..taken] });
            changed |= word.is_some();
            rest = &rest[taken..];
        }
        if changed { serde_json::from_str(&made) } else { Err(why) }
    })
}

/// `read_text_graph`: a ComfyUI graph as it stands in a file; false for one that cannot be read.
fn read_text_graph(text: &str, found: &mut Map<String, Value>) -> bool {
    match read_json(if text.len() > MAX_GRAPH { "" } else { text }) {
        Ok(Value::Object(graph)) => read_graph(&graph, found),
        _ => return false,
    }
    true
}

/// `file_read._tells`: whether a ComfyUI graph says how its picture was made.
fn tells(prompt: &str) -> bool {
    let mut read = Map::new();
    read_text_graph(prompt, &mut read) && (truthy(read.get("words")) || truthy(read.get("settings")))
}

/// `params_of_graph`: what a ComfyUI graph says for certain, as `library::read_parameters` gives
/// it: a key it does not say is not there. The sampler and the schedule by the names `named` has
/// for them here, else as written; the LoRAs apart, as tags.
pub fn params_of_graph(text: &str, named: &dyn Fn(&str, &Value) -> Option<String>) -> (Map<String, Value>, Vec<String>) {
    let mut read = Map::new();
    if !read_text_graph(text, &mut read) {
        return Default::default();
    }
    params_of_read(&read, named)
}

/// `params_of_graph` for what was read already: a graph, or another program's text (foreign.rs).
pub fn params_of_read(read: &Map<String, Value>, named: &dyn Fn(&str, &Value) -> Option<String>) -> (Map<String, Value>, Vec<String>) {
    let mut found = Map::new();
    for (side, key) in [("words", "prompt"), ("negative", "negative")] {
        if let Some(Value::String(words)) = read.get(side) {
            found.insert(key.into(), json!(py::strip(words).chars().take(MAX_TEXT).collect::<String>()));
        }
    }
    for (key, value) in read["settings"].as_object().into_iter().flatten() {
        let known = match key.as_str() {
            "sampler" | "scheduler" if value.is_string() => Some(json!(named(key, value).unwrap_or_else(|| text_of(Some(value))))),
            "model" | "vae" => Some(value.clone()),
            "seed" | "subseed" => value.as_u64().map(Value::from),
            "steps" | "width" | "height" | "clipSkip" if value.as_u64().is_some_and(|number| number > 0) => Some(value.clone()),
            "cfg" | "guidance" | "variation" if value.as_f64().is_some_and(|number| number > 0.0) => Some(value.clone()),
            _ => None,
        };
        if let Some(value) = known {
            found.insert(key.clone(), value);
        }
    }
    let mut tags: Vec<String> = Vec::new();
    let mut length = 0;
    for lora in read["loras"].as_array().into_iter().flatten() {
        let here = lora.get("file").and_then(|file| named("lora", file)).filter(|here| here.contains('/'));
        // One of several of that file name, else the file's name alone.
        let name = here.unwrap_or_else(|| short(lora["name"].as_str().unwrap_or("")));
        if name.is_empty() || name.contains(['<', '>', ':']) {
            continue;
        }
        // The CLIP's weight, the model's.
        let weights: Vec<String> = ["te", "weight"].iter().filter_map(|key| lora.get(*key)?.as_f64()).map(|weight| {
            format!("{weight:.4}").trim_end_matches('0').trim_end_matches('.').to_string()
        }).collect();
        let tag = format!("<lora:{name}:{}>", weights.join(":"));
        length += tag.chars().count();
        if length > MAX_TEXT {
            break;
        }
        tags.push(tag);
    }
    (found, tags)
}

// ------------------------------------------------------------------ the file

/// `file_read.written_text`: the A1111 family's text of a file, a PNG's or the one in the EXIF of a
/// JPEG or a WebP, and how the EXIF was written ("" for a text that is not from there). The one
/// reader for the window of a file and for a picture taken into the library.
pub fn written_text(opened: &pictures::Opened, data: &[u8]) -> (String, String) {
    let text = opened.texts.get("parameters").unwrap_or("");
    if !text.is_empty() {
        return (text.to_string(), String::new());
    }
    match opened.format {
        "jpeg" => user_comment(jpeg_parts(data).0.as_deref()),
        "webp" => user_comment(webp_exif(data).as_deref()),
        _ => (String::new(), String::new()),
    }
}

/// `file_read.texts_of`: all the texts of an opened file.
#[derive(Default)]
pub struct Written {
    /// The A1111 family's text, and how it was written.
    pub text: String,
    how: String,
    /// What another program wrote.
    pub other: Option<foreign::Read>,
    /// The texts hidden in the alpha, where the file has none that is read.
    hidden: Option<Map<String, Value>>,
}

impl Written {
    pub fn of(opened: &pictures::Opened, data: &[u8]) -> Written {
        let (text, how) = written_text(opened, data);
        let size = (opened.rgb.width, opened.rgb.height);
        let other = foreign::read(&|key| opened.texts.get(key).map(Value::from), &text, size);
        if other.is_none() && !py::strip(&text).is_empty() && !library::is_parameters(&text) && opened.texts.get("prompt").is_some_and(tells) {
            // Not of that family, beside a graph that says how the picture was made: that is read.
            return Written::default();
        }
        if other.is_some() || !py::strip(&text).is_empty() || ["prompt", CHUNK, OLD_CHUNK].iter().any(|key| opened.texts.get(key).is_some()) {
            return Written { text, how, other, hidden: None };
        }
        let hidden = foreign::hidden(opened);
        let text = text_of(hidden.get("parameters"));
        let other = foreign::read(&|key| hidden.get(key).cloned(), &text, size);
        Written { text, how: String::new(), other, hidden: Some(hidden) }
    }

    /// Of the texts of a PNG alone.
    pub fn of_texts(texts: &crate::png_read::Texts, size: (u32, u32)) -> Written {
        let text = texts.get("parameters").unwrap_or("").to_string();
        let other = foreign::read(&|key| texts.get(key).map(Value::from), &text, size);
        Written { text, other, ..Written::default() }
    }
}

/// `file_read.read`: everything a picture file says of how it was made. Err for bytes that
/// are not a picture.
pub fn read(data: &[u8]) -> Result<Map<String, Value>, &'static str> {
    let opened = pictures::open(data).ok_or("That file is not a picture.")?;
    let mpo = opened.format == "jpeg" && jpeg_parts(data).1;
    let container = if mpo { "mpo" } else if opened.format.is_empty() { "png" } else { opened.format };
    let mut found = Map::new();
    for (key, value) in [
        ("format", json!("none")), ("container", json!(container)), ("width", json!(opened.rgb.width)), ("height", json!(opened.rgb.height)),
        ("words", Value::Null), ("negative", Value::Null), ("settings", json!({})), ("cards", json!([])), ("own_words", Value::Null),
        ("own_negative", Value::Null), ("regions", Value::Null), ("loras", json!([])), ("other", json!([])), ("raw", Value::Null),
        ("comfy", Value::Null), ("exif", Value::Null), ("notes", json!([])),
    ] {
        found.insert(key.into(), value);
    }
    let texts = &opened.texts;
    let Written { text, how, other, hidden } = Written::of(&opened, data);
    if !text.is_empty() && !how.is_empty() {
        found.insert("exif".into(), json!(how));
    }
    if let Some(other) = other {
        found.append(&mut other.said());
    } else if !py::strip(&text).is_empty() {
        let (mut params, mut other) = library::read_parameters_with_other(&text);
        let beside = foreign::a1111(&mut params, &mut other);
        let prompt = text_of(params.get("prompt"));
        found.insert("format".into(), json!(if beside.is_some() { "fooocus" } else { "a1111" }));
        found.insert("words".into(), json!(prompt));
        found.insert("negative".into(), json!(text_of(params.get("negative"))));
        found.insert("other".into(), Value::Array(other));
        found.insert("raw".into(), json!(text));
        found.insert("loras".into(), Value::Array(beside.unwrap_or_else(|| loras_in(&prompt))));
        let mut settings = Map::new();
        for key in ["width", "height", "steps", "sampler", "scheduler", "cfg", "guidance", "seed", "model", "clipSkip", "vae", "variation", "subseed", "noise", "options", "hires", "denoise"] {
            if let Some(value) = params.get(key) {
                settings.insert(key.into(), value.clone());
            }
        }
        found.insert("settings".into(), Value::Object(settings));
    } else if let Some(prompt) = texts.get("prompt").filter(|_| hidden.is_none()) {
        found.insert("format".into(), json!("comfyui"));
        found.insert("raw".into(), json!(prompt));
        if !read_text_graph(prompt, &mut found) {
            found.insert("comfy".into(), json!({"samplers": 0, "read_from": null, "why": "its graph could not be read"}));
        }
        // Not used: shown.
        if let (Some(beside), Some(Value::Array(other))) = (texts.get("parameters").filter(|text| !py::strip(text).is_empty()), found.get_mut("other")) {
            other.push(json!({"key": "parameters", "value": beside}));
        }
    }
    let mine = texts.get(CHUNK).filter(|mine| !mine.is_empty()).or_else(|| texts.get(OLD_CHUNK));
    if let Some(Ok(Value::Object(kept))) = mine.map(read_json) {
        found.insert("format".into(), json!("nyxdiffusion"));
        found.insert("own_words".into(), json!(text_of(kept.get("words"))));
        found.insert("own_negative".into(), json!(text_of(kept.get("negative"))));
        let cards: Vec<Value> = match kept.get("cards") {
            Some(Value::Array(cards)) => cards.iter().filter(|card| card.get("name").is_some_and(Value::is_string)).cloned().collect(),
            _ => Vec::new(),
        };
        found.insert("cards".into(), Value::Array(cards));
        found.insert("regions".into(), kept.get("regions").filter(|regions| regions.is_object()).cloned().unwrap_or(Value::Null));
        if let (Some(steps), Some(Value::Object(hires))) = (kept.get("hires_steps").filter(|steps| steps.is_i64()), found["settings"].get_mut("hires")) {
            hires.insert("steps".into(), steps.clone());
        }
    }
    Ok(found)
}

/// The words as written, the styles and the regions of a picture made here, from the program's own text in it,
/// as its record has them.
pub fn own_of(texts: &crate::png_read::Texts) -> Map<String, Value> {
    let mut own = Map::new();
    let Some(Ok(Value::Object(kept))) = texts.get(CHUNK).filter(|mine| !mine.is_empty()).map(read_json) else { return own };
    own.insert("own".into(), json!({"prompt": text_of(kept.get("words")), "negative": text_of(kept.get("negative"))}));
    if let Some(Value::Array(cards)) = kept.get("cards") {
        let named = cards.iter().filter(|card| card.get("name").is_some_and(Value::is_string));
        own.insert("cards".into(), named.map(|card| json!({"source": text_of(card.get("source")), "name": card["name"]})).collect());
    }
    own
}

// ------------------------------------------------------------------ judged against this host

/// A model by its file without the ending: the A1111 family's text writes none.
fn short(name: &str) -> String {
    static ENDING: OnceLock<Regex> = OnceLock::new();
    regex(&ENDING, r"(?i)\.(safetensors|ckpt|pt|pth|sft|gguf)$").replace(&library::model_file(name), "").into_owned()
}

fn listed(facts: &Value, key: &str) -> Vec<String> {
    facts.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
}

/// `Works._here_name`: this host's name of a sampler ("sampler"), a schedule ("scheduler") or a LoRA ("lora").
pub fn here_name(facts: &Value, data: &std::path::Path, key: &str, wanted: Option<&Value>) -> Option<String> {
    if key == "lora" {
        return wanted.and_then(Value::as_str).and_then(|wanted| crate::lora_names::called(facts, wanted));
    }
    let have = listed(facts, if key == "sampler" { "samplers" } else { "schedulers" });
    let wanted = wanted.and_then(Value::as_str).filter(|wanted| !wanted.is_empty())?;
    if have.iter().any(|one| one == wanted) {
        return Some(wanted.to_string());
    }
    let known: &[(&str, &str)] = if key == "sampler" { KNOWN_SAMPLERS } else { KNOWN_SCHEDULERS };
    // dict(KNOWN_NAMES[key]) updated by names(): the host's own table wins, a new name last.
    let mut pairs: Vec<(String, String)> = known.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
    for (name, label) in crate::using::pairs_in_order(data, key) {
        match pairs.iter_mut().find(|(one, _)| *one == name) {
            Some(pair) => pair.1 = label,
            None => pairs.push((name, label)),
        }
    }
    let direct = pairs.iter().find(|(one, _)| one == wanted).map(|(_, label)| label.clone());
    // Last, written otherwise: "SGMUniform", "Euler A".
    let folded = |name: &str| name.replace(' ', "").to_lowercase();
    let alike = folded(wanted);
    direct
        .into_iter()
        .chain(pairs.iter().filter(|(_, same)| same == wanted).map(|(other, _)| other.clone()))
        .chain(have.iter().filter(|name| folded(name) == alike).cloned())
        .chain(pairs.iter().filter(|(_, same)| folded(same) == alike).map(|(other, _)| other.clone()))
        .find(|name| !name.is_empty() && have.contains(name))
}

/// `file_read.names_here`: this host's names of the sampler and the schedule a file says, None for
/// one it does not have. The A1111 family before 1.9 wrote both in one name ("DPM++ 2M Karras"):
/// it is cut where both parts are known.
pub fn names_here(named: crate::importing::Named, sampler: Option<&Value>, scheduler: Option<&Value>) -> (Option<String>, Option<String>) {
    let here = |key: &str, name: Option<&Value>| name.and_then(|name| named(key, name));
    let (mut one, mut other) = (here("sampler", sampler), here("scheduler", scheduler));
    if let (None, Some(Value::String(both))) = (&one, sampler) {
        for (at, _) in both.match_indices(' ') {
            let parts = (named("sampler", &json!(both[..at])), named("scheduler", &json!(both[at + 1..])));
            if let (Some(front), Some(end)) = parts {
                one = Some(front);
                if !truthy(scheduler) {
                    other = Some(end);
                }
                break;
            }
        }
    }
    (one, other)
}

/// POST /picture/read: the file as the body, "name" in the query.
pub fn answer_read(data: &[u8], name: &str, here: &Here, folder: &std::path::Path, sha_of: &dyn Fn(&str) -> String) -> (u16, Value) {
    if data.is_empty() {
        return (400, json!({"error": "no image"}));
    }
    if data.len() > MAX_READ {
        return (400, json!({"error": "That file is too large."}));
    }
    let mut found = match read(data) {
        Ok(found) => found,
        Err(why) => return (400, json!({"error": why})),
    };
    found.insert("name".into(), json!(name.chars().take(MAX_NAME).collect::<String>()));
    let settings = found["settings"].as_object().cloned().unwrap_or_default();
    let models = listed(here.facts, "models");
    let code = checkpoint_names::hash_in(found["other"].as_array().map_or(&[], Vec::as_slice));
    let wanted = checkpoint_names::wanted(settings.get("model").and_then(Value::as_str).unwrap_or(""), &code);
    let meant = Some(wanted.as_str()).filter(|wanted| !wanted.is_empty()).map_or_else(Default::default, |wanted| {
        let meant = checkpoint_names::find(wanted, &code, &models, sha_of);
        // The same name with another ending.
        if meant.name.is_some() { meant } else { checkpoint_names::find(&short(wanted), "", &models, sha_of) }
    });
    let (sampler, scheduler) = names_here(&|key, name| here_name(here.facts, folder, key, Some(name)), settings.get("sampler"), settings.get("scheduler"));
    let shown_model = match settings.get("model") {
        Some(model) if truthy(Some(model)) => short(&py::py_str(model)),
        _ => wanted.clone(),
    };
    let mut about = json!({"here": meant.name.is_some(), "name": shown_model});
    if meant.alike > 1 {
        about["alike"] = json!(meant.alike);
    }
    if meant.other {
        about["other"] = json!(true);
    }
    found.insert(
        "host".into(),
        json!({"model": about, "sampler": sampler.is_some(), "scheduler": scheduler.is_some()}),
    );
    // A LoRA is here when this host has a file of that name, or takes it as an alias.
    let mut known: HashSet<String> = listed(here.facts, "loras").iter().map(|name| short(name).to_lowercase()).collect();
    if let Some(Value::Object(aliases)) = here.facts.get("loraAliases") {
        known.extend(aliases.keys().map(|alias| alias.to_lowercase()));
    }
    if let Some(Value::Array(loras)) = found.get_mut("loras") {
        for lora in loras.iter_mut() {
            let mut name = text_of(lora.get("name"));
            let file = lora.as_object_mut().and_then(|lora| lora.shift_remove("file"));
            let mine = crate::lora_names::called(here.facts, file.as_ref().and_then(Value::as_str).unwrap_or(&name));
            if let Some(mine) = mine.as_ref().filter(|mine| mine.contains('/')) {
                // One of several of that file name.
                lora["name"] = json!(mine);
                name = mine.clone();
            }
            let several = here.facts.get("loraFiles").and_then(Value::as_object).is_some_and(|files| files.keys().any(|one| short(one).to_lowercase() == short(&name).to_lowercase()));
            lora["here"] = json!(crate::lora_names::find(here.facts, &name).is_some() || known.contains(&name.to_lowercase()) || (known.contains(&short(&name).to_lowercase()) && !several));
        }
    }
    if let Some(Value::Array(cards)) = found.get_mut("cards") {
        for card in cards.iter_mut() {
            let name = text_of(card.get("name"));
            let mine = here.cards.get(here.places, &text_of(card.get("source")), card["name"].as_str().unwrap_or(""));
            card["here"] = json!(mine.is_some());
            let title = mine.as_ref().and_then(|mine| mine.get("title")).filter(|title| truthy(Some(title))).cloned();
            let own = card.get("title").filter(|title| truthy(Some(title))).cloned();
            card["title"] = title.or(own).unwrap_or(json!(name));
        }
    }
    let mut take = Map::new();
    if found["format"] == "nyxdiffusion" {
        let mut loose: Vec<String> = Vec::new();
        let (prompt, negative, picks) =
            crate::using::recipe_cards(here, text_of(found.get("own_words")), text_of(found.get("own_negative")), found.get("cards"), &mut loose);
        take.insert("prompt".into(), json!(prompt));
        take.insert("negative".into(), json!(negative));
        take.insert("cards".into(), Value::Array(picks));
        if let Some(Value::Object(parts)) = found.get("regions") {
            if let Some(Value::Array(prompts)) = parts.get("prompts") {
                let mut parts = parts.clone();
                let mut prompts = prompts.clone();
                let mut negatives: Vec<Value> = match parts.get("negatives") {
                    Some(Value::Array(negatives)) => negatives.clone(),
                    Some(other) if truthy(Some(other)) => Vec::new(),
                    _ => Vec::new(),
                };
                while negatives.len() < prompts.len() {
                    negatives.push(json!(""));
                }
                if let Some(Value::Array(cards)) = parts.get("cards") {
                    let mut chosen = Vec::new();
                    for (number, cards) in cards.iter().take(prompts.len()).enumerate() {
                        let (prompt, negative, mine) =
                            crate::using::recipe_cards(here, text_of(prompts.get(number)), text_of(negatives.get(number)), Some(cards), &mut loose);
                        prompts[number] = json!(prompt);
                        negatives[number] = json!(negative);
                        chosen.push(Value::Array(mine));
                    }
                    parts.insert("cards".into(), Value::Array(chosen));
                }
                parts.insert("prompts".into(), Value::Array(prompts));
                parts.insert("negatives".into(), Value::Array(negatives));
                let cleaned = crate::request::clean_here(&json!({"regions": parts}), here.facts, here.cards, here.places);
                take.insert("regions".into(), cleaned.get("regions").cloned().unwrap_or(Value::Null));
            }
        }
        found.insert("loose".into(), json!(loose));
    } else {
        for (side, key) in [("words", "prompt"), ("negative", "negative")] {
            if let Some(Value::String(text)) = found.get(side) {
                take.insert(key.into(), json!(text.chars().take(MAX_TEXT).collect::<String>()));
            }
        }
    }
    for key in ["width", "height", "steps", "cfg", "guidance", "seed", "clipSkip", "variation", "subseed"] {
        if is_number(settings.get(key)) {
            take.insert(key.into(), settings[key].clone());
        }
    }
    if let Some(sampler) = sampler {
        take.insert("sampler".into(), json!(sampler));
    }
    if let Some(scheduler) = scheduler {
        take.insert("scheduler".into(), json!(scheduler));
    }
    if let Some(matched) = meant.name {
        take.insert("model".into(), json!(matched));
    }
    if let Some(Value::String(vae)) = settings.get("vae").filter(|vae| truthy(Some(vae))) {
        // Written with or without its extension; taken when this host has that file.
        let stem = py::splitext(vae).0.to_lowercase();
        if let Some(found_vae) = listed(here.facts, "vaes").into_iter().find(|name| py::splitext(crate::request::basename(name)).0.to_lowercase() == stem) {
            take.insert("vae".into(), json!(found_vae));
        }
    }
    if let Some(options) = foreign::options_of(&settings) {
        take.insert("sampling".into(), options);
    }
    if let Some(hires) = settings.get("hires") {
        let upscaler = foreign::upscaler_here(hires["upscaler"].as_str().unwrap_or(""), &listed(here.facts, "upscalers"));
        found["host"]["upscaler"] = json!(upscaler.is_some());
        let mut own = vec!["scale", "denoise"];
        own.extend(upscaler.is_some().then_some("upscaler"));
        let how = json!({"scale": hires["scale"], "denoise": hires["denoise"], "upscaler": upscaler, "own": own, "hires_steps": hires["steps"]});
        let how = crate::request::clean_finish(&how, here.facts);
        own.extend(["hires_steps", "own"]);
        found.insert("take_finish".into(), own.iter().map(|key| (key.to_string(), how[*key].clone())).collect::<Map<_, _>>().into());
    }
    if !take.is_empty() {
        // In the request's own terms and limits; only the keys the file gave.
        let mut given = take.clone();
        let cards = given.get("cards").filter(|cards| truthy(Some(cards))).cloned().unwrap_or(json!([]));
        given.insert("cards".into(), cards);
        let cleaned = crate::request::clean_here(&Value::Object(given), here.facts, here.cards, here.places);
        take = take.keys().filter_map(|key| cleaned.get(key).map(|value| (key.clone(), value.clone()))).collect();
    }
    found.insert("take".into(), Value::Object(take));
    (200, Value::Object(found))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loras_are_read_once_each_with_their_weight() {
        let found = loras_in("<lora:a:0.5> <LORA:b> <lora:a:2> <lora: :1> <lora:c:x>");
        assert_eq!(found, vec![json!({"name": "a", "weight": 0.5}), json!({"name": "b", "weight": 1.0}), json!({"name": "c", "weight": 1.0})]);
    }

    #[test]
    fn json_of_python_is_read() {
        let read = |text: &str| read_json(text).ok();
        assert_eq!(read(r#"{"a": [NaN, -Infinity, Infinity, -1], "NaN": "NaN \" NaN \\"}"#), Some(json!({"a": [null, null, null, -1], "NaN": "NaN \" NaN \\"})));
        for broken in ["", "NaNx", "{\"a\": Nan}", "{\"a\": \"NaN", "{\"a\": \"\\", "[NaN"] {
            assert_eq!(read(broken), None, "{broken}");
        }
    }

    #[test]
    fn a_user_comment_is_read_in_each_charset() {
        let tiff = |comment: &[u8]| -> Vec<u8> {
            let mut data = b"Exif\0\0II*\0\x08\0\0\0".to_vec();
            data.extend_from_slice(&[1, 0, 0x86, 0x92, 7, 0]);
            data.extend_from_slice(&(comment.len() as u32).to_le_bytes());
            data.extend_from_slice(&26u32.to_le_bytes());
            data.extend_from_slice(&[0, 0, 0, 0]);
            data.extend_from_slice(comment);
            data
        };
        assert_eq!(user_comment(Some(&tiff(b"UNICODE\0a\0b\0"))), ("ab".to_string(), "UNICODE little-endian".to_string()));
        assert_eq!(user_comment(Some(&tiff(b"ASCII\0\0\0hi\0"))), ("hi".to_string(), "ASCII".to_string()));
        assert_eq!(user_comment(Some(&tiff(b"\0\0\0\0\0\0\0\0ok"))), ("ok".to_string(), "undefined".to_string()));
        assert_eq!(user_comment(None), (String::new(), String::new()));
    }

    #[test]
    fn a_graph_of_flux1_says_its_guidance() {
        // [GEN-125] Through FluxGuidance, and from the words' own node; a graph without either says nothing of it.
        let graph = |positive: Value, inputs: Value| {
            json!({"1": {"class_type": "KSampler", "inputs": {"seed": 7, "steps": 20, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0, "positive": ["2", 0], "negative": ["3", 0], "latent_image": ["4", 0]}},
                   "4": {"class_type": "EmptySD3LatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
                   "2": {"class_type": positive, "inputs": inputs}, "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "a cat"}}})
                .to_string()
        };
        let read = |text: &str| params_of_graph(text, &|_, _| None).0;
        let found = read(&graph(json!("FluxGuidance"), json!({"guidance": 2.5, "conditioning": ["3", 0]})));
        assert_eq!((found["guidance"].as_f64(), found["prompt"].as_str()), (Some(2.5), Some("a cat")));
        let found = read(&graph(json!("CLIPTextEncodeFlux"), json!({"guidance": 4.0, "clip_l": "a cat", "t5xxl": "a cat"})));
        assert_eq!(found["guidance"].as_f64(), Some(4.0));
        assert!(!read(&graph(json!("CLIPTextEncode"), json!({"text": "a cat"}))).contains_key("guidance"));
    }
}
