//! Writing pictures into the library as the engine does (library.py: `Library.add`, `_write`,
//! `_prune`, `promote`, `_drop`, `describe`, `read_parameters`; file_read.py: `chunk_of`): the
//! PNG with its words and NyxDiffusion's own text, the small JPEG, and the row, in one
//! transaction under library.db.lock, the sheets older than the newest KEEP_SHEETS thrown away
//! when a new one begins.

use std::collections::HashSet;
use std::path::Path;

use regex::Regex;
use rusqlite::params;
use serde_json::{json, Map, Value};

use super::{newest_first, medium_of, next_rev, picture_file, stays, truthy, whole, Library, Rec, State, Trouble};
use crate::lockfile::{LONG, PATIENCE};
use crate::pictures::{self, Pixels};
use crate::py;

/// The longer side of a sheet picture's JPEG (library.THUMB_SIDE).
pub const THUMB_SIDE: u32 = 448;
const THUMB_QUALITY: u8 = 88;
/// NyxDiffusion's own text chunk in a PNG (file_read.CHUNK), and its version.
pub const CHUNK: &str = "nyxdiffusion";
const CHUNK_VERSION: i64 = 1;
const KINDS: [&str; 3] = ["draft", "final", "variant"];
/// What is in the bin, by the index records_binned: it answers only these very words.
pub(super) const BINNED: &str = "SELECT id, seq, body FROM records WHERE gone = 1 AND body LIKE '%\"binned\"%'";
const UPSERT: &str = "INSERT INTO records (id, seq, sheet, created, kind, parent, medium, picked, rejected, station, gone, body, rev) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13) ON CONFLICT(id) DO UPDATE SET \
     seq=excluded.seq, sheet=excluded.sheet, created=excluded.created, kind=excluded.kind, parent=excluded.parent, \
     medium=excluded.medium, picked=excluded.picked, rejected=excluded.rejected, station=excluded.station, \
     gone=excluded.gone, body=excluded.body, rev=excluded.rev";

/// Where a test ends the program in the middle of a write (NYXD_DIE_AT: the step's name).
#[cfg(test)]
pub(super) fn stop_here(step: &str) {
    if std::env::var("NYXD_DIE_AT").is_ok_and(|at| at == step) {
        std::process::exit(77);
    }
}
#[cfg(not(test))]
pub(super) fn stop_here(_step: &str) {}

/// A picture to keep: its colours, and its alpha channel when it has one (kept in its PNG).
pub struct Made {
    pub rgb: Pixels,
    pub alpha: Option<Vec<u8>>,
}

/// A card of the packs by (source, name), whole, or None.
pub type CardOf<'a> = &'a dyn Fn(&str, &str) -> Option<Value>;

// ------------------------------------------------------------------ the words of a picture

fn param() -> Regex {
    Regex::new(r#"\s*([\w][\w \-/]*):\s*("(?:\\.|[^\\"])*"|[^,]*)(?:,|$)"#).expect("a fixed pattern")
}

/// `unquoted`: a value of the A1111 line as written, one in quotes without them and with its
/// escapes read.
pub fn unquoted(value: &str) -> String {
    let value = py::strip(value);
    if value.chars().count() > 1 && value.starts_with('"') && value.ends_with('"') {
        if let Ok(Value::String(read)) = serde_json::from_str::<Value>(value) {
            return read;
        }
        return value[1..value.len() - 1].to_string();
    }
    value.to_string()
}

const READ: [&str; 9] = ["Steps", "Sampler", "Schedule type", "CFG scale", "Distilled CFG Scale", "Seed", "Model", "Clip skip", "VAE"];

/// `_is_settings(line)`: whether a line is the A1111 family's settings, from "Steps" on, or in another order, which
/// that family takes from three keys on; two of them must be known ones, for weights read as keys there too.
fn is_settings(line: &str) -> bool {
    if Regex::new(r"^\s*Steps: \d").expect("a fixed pattern").is_match(line) {
        return true;
    }
    let names: Vec<String> = Regex::new(r"(?:^|,)\s*(\w[\w \-/]*):").expect("a fixed pattern").captures_iter(line).map(|found| found[1].to_string()).collect();
    let known = names.iter().filter(|name| READ.contains(&name.as_str()) || ["Size", "Model hash", "Version"].contains(&name.as_str())).count();
    !line.starts_with("Negative prompt:") && names.len() >= 3 && known >= 2
}

/// Whether a text is of the A1111 family: with its settings or its negative prompt.
pub fn is_parameters(text: &str) -> bool {
    let cleaned = text.replace('\r', "");
    let mut lines = py::strip(&cleaned).split('\n');
    lines.clone().any(|line| line.starts_with("Negative prompt:")) || lines.next_back().is_some_and(is_settings)
}

/// `read_parameters(text)`: what a PNG of the A1111 family says of how it was made.
pub fn read_parameters(text: &str) -> Map<String, Value> {
    read_parameters_with_other(text).0
}

/// `read_parameters(text, other)`: and every other key of the last line, in order, as
/// {"key", "value"}, a quoted value without its quotes.
pub fn read_parameters_with_other(text: &str) -> (Map<String, Value>, Vec<Value>) {
    let mut other = Vec::new();
    let cleaned = text.replace('\r', "");
    let mut lines: Vec<&str> = py::strip(&cleaned).split('\n').collect();
    let mut found = Map::new();
    let size = Regex::new(r"^\d+x\d+$").expect("a fixed pattern");
    if lines.last().is_some_and(|last| is_settings(last)) {
        let last = lines.pop().unwrap_or_default();
        for captures in param().captures_iter(last) {
            let name = &captures[1];
            let value = unquoted(&captures[2]);
            if (name != "Size" || !size.is_match(&value)) && !READ.contains(&name) {
                if !py::strip(name).is_empty() {
                    other.push(json!({"key": py::strip(name), "value": value}));
                }
                continue;
            }
            if name == "Size" && size.is_match(&value) {
                let (width, height) = value.split_once('x').unwrap_or_default();
                if let (Some(width), Some(height)) = (py::int(width), py::int(height)) {
                    found.insert("width".into(), json!(width));
                    found.insert("height".into(), json!(height));
                }
                continue;
            }
            let read = match name {
                "Steps" => py::int(&value).map(|n| ("steps", json!(n))),
                "Seed" => py::seed(&value).map(|n| ("seed", n)),
                "Clip skip" => py::int(&value).map(|n| ("clipSkip", json!(n))),
                "CFG scale" => py::float(py::strip(&value)).and_then(serde_json::Number::from_f64).map(|n| ("cfg", Value::Number(n))),
                "Distilled CFG Scale" => py::float(py::strip(&value)).and_then(serde_json::Number::from_f64).map(|n| ("guidance", Value::Number(n))),
                "Sampler" => Some(("sampler", json!(value))),
                "Schedule type" => Some(("scheduler", json!(value))),
                "Model" => Some(("model", json!(value))),
                "VAE" => Some(("vae", json!(value))),
                _ => None,
            };
            if let Some((key, value)) = read {
                found.insert(key.into(), value);
            }
        }
    }
    let (mut prompt, mut negative, mut in_negative) = (Vec::new(), Vec::new(), false);
    for line in lines {
        let mut line = line;
        if let Some(rest) = line.strip_prefix("Negative prompt:") {
            in_negative = true;
            line = rest.trim_start_matches(py::is_space);
        }
        if in_negative { negative.push(line) } else { prompt.push(line) }
    }
    found.insert("prompt".into(), json!(py::strip(&prompt.join("\n"))));
    found.insert("negative".into(), json!(py::strip(&negative.join("\n"))));
    (found, other)
}

/// `second_pass(params)`: the Hires fix a picture has had; one that was only enlarged had no pass of the model.
fn second_pass(params: &Map<String, Value>) -> Option<&Map<String, Value>> {
    let how = params.get("finish")?.as_object()?;
    (truthy(how.get("scale")) && how.get("denoise").is_some_and(Value::is_number) && !truthy(how.get("enlarge_only"))).then_some(how)
}

/// `_finish_words(params)`: Hires fix, or the enlarging alone, in the words of the A1111 family (its Extras tab for the second).
fn finish_words(params: &Map<String, Value>) -> Vec<(&'static str, Value)> {
    let Some(how) = params.get("finish").and_then(Value::as_object) else { return Vec::new() };
    let Some(scale) = how.get("scale").and_then(Value::as_f64).filter(|scale| *scale != 0.0) else { return Vec::new() };
    let file = how.get("upscaler").and_then(Value::as_str).filter(|name| !name.is_empty()).unwrap_or("Lanczos").replace('\\', "/");
    let file = file.rsplit('/').next().unwrap_or_default();
    let mut upscaler = Regex::new(r"(?i)\.(safetensors|pth|pt|bin)$").expect("a fixed pattern").replace(file, "").into_owned();
    if upscaler.contains([',', ':', '"']) {
        upscaler = json!(upscaler).to_string();
    }
    let number = |value: f64| json!(value.to_string());
    if truthy(how.get("enlarge_only")) {
        return vec![("Postprocess upscale by", number(scale)), ("Postprocess upscaler", json!(upscaler))];
    }
    let Some(denoise) = second_pass(params).and_then(|how| how["denoise"].as_f64()) else { return Vec::new() };
    // That family runs every one of its Hires steps: those that were run are told, not the share they were.
    let share = |own: i64| if denoise >= 1.0 { own.max(1) } else { py::round_whole(own.max(1) as f64 * denoise).max(1) };
    let steps = how.get("hires_steps").and_then(Value::as_i64).filter(|steps| *steps != 0);
    let steps = steps.or_else(|| params.get("steps").and_then(Value::as_i64).filter(|own| *own != 0).map(share));
    vec![("Denoising strength", number(denoise)), ("Hires upscale", number(scale)), ("Hires steps", json!(steps)), ("Hires upscaler", json!(upscaler))]
}

/// `merging.short(recipe)`: a merge that was not saved, in a few words.
fn merge_words(recipe: &Value) -> Option<String> {
    let name = |key: &str| {
        let file = recipe.get(key).and_then(Value::as_str).unwrap_or_default().replace('\\', "/");
        Regex::new(r"(?i)\.(safetensors|ckpt|sft)$").expect("a fixed pattern").replace(file.rsplit('/').next().unwrap_or_default(), "").into_owned()
    };
    let percent = |key: &str| py::round_whole(recipe.get(key).and_then(Value::as_f64).unwrap_or(0.0) * 100.0);
    let (a, b, share) = (name("a"), name("b"), percent("ratio"));
    if a.is_empty() {
        return None;
    }
    let second = !b.is_empty();
    let mut said = vec![match (second, recipe.get("method").and_then(Value::as_str)) {
        (false, _) => a,
        (true, Some("sum")) => format!("{a} {}% + {b} {share}%", 100 - share),
        (true, _) => format!("{a} + {share}% ({b} - {})", name("c")),
    }];
    if second && truthy(recipe.get("blocks")) {
        said.push("By blocks".into());
    }
    if second && truthy(recipe.get("clip")) {
        said.push(format!("Text encoder: {}%", percent("clip")));
    }
    let loras: Vec<String> = recipe.get("loras").and_then(Value::as_array).into_iter().flatten()
        .map(|one| format!("{} {}", one["name"].as_str().unwrap_or_default(), one["weight"].as_f64().unwrap_or(0.0))).collect();
    if !loras.is_empty() {
        said.push(format!("LoRAs baked in: {}", loras.join(", ")));
    }
    Some(said.join("; "))
}

/// `describe(params, size)`: the parameters as the A1111 family writes them into a PNG: after Hires fix the
/// size is that of the first pass, and the enlarging is told beside it.
pub fn describe(params: &Map<String, Value>, size: (u32, u32)) -> String {
    let get = |key: &str| params.get(key).cloned().unwrap_or(Value::Null);
    let or_none = |key: &str| if truthy(params.get(key)) { get(key) } else { Value::Null };
    let noise = params.get("sampling").and_then(|options| options.get("a1111noise"));
    let drawn = |key: &str| noise.and_then(|noise| noise.get(key)).filter(|value| truthy(Some(value))).cloned().unwrap_or(Value::Null);
    let finish = finish_words(params);
    let side = |key: &str| params.get(key).and_then(Value::as_u64).filter(|side| *side > 0).and_then(|side| u32::try_from(side).ok());
    let size = side("width").zip(side("height")).filter(|_| !finish.is_empty()).unwrap_or(size);
    let mut parts = vec![
        ("Steps", get("steps")),
        ("Sampler", get("sampler")),
        ("Schedule type", if truthy(params.get("ownSchedule")) { Value::Null } else { get("scheduler") }),
        ("CFG scale", get("cfg")),
        // Forge's name for the guidance of FLUX.1.
        ("Distilled CFG Scale", or_none("guidance")),
        ("Seed", get("seed")),
        ("Size", json!(format!("{}x{}", size.0, size.1))),
        ("Model", get("model")),
        // Made on a merge that was not saved: the model is its first checkpoint alone.
        ("Merge", params.get("merge").and_then(merge_words).map_or(Value::Null, |said| json!(json!(said).to_string()))),
        ("Clip skip", or_none("clipSkip")),
        ("VAE", or_none("vae")),
    ];
    parts.extend(finish);
    parts.extend([
        // Another checkpoint than the picture's own, taken for a repair alone.
        ("Inpaint checkpoint", params.get("repaint").and_then(|made| made.get("model")).cloned().unwrap_or(Value::Null)),
        ("Anatomy checkpoint", params.get("repair").and_then(|made| made.get("model")).cloned().unwrap_or(Value::Null)),
        ("Variation seed", if truthy(params.get("variation")) { get("subseed") } else { Value::Null }),
        ("Variation seed strength", or_none("variation")),
        // "More like" a picture with variations: those come first. That family has no field for them.
        ("Variations before", params.get("starts").and_then(Value::as_array).map_or(Value::Null, |starts| {
            json!(starts.iter().map(|one| format!("{} at {}", py::py_str(&one[1]), py::py_str(&one[0]))).collect::<Vec<_>>().join("; "))
        })),
        ("ENSD", drawn("ensd")),
        ("RNG", drawn("source")),
    ]);
    let line: Vec<String> = parts
        .iter()
        .filter(|(_, value)| !matches!(value, Value::Null) && value.as_str() != Some(""))
        .map(|(name, value)| format!("{name}: {}", py::py_str(value)))
        .collect();
    let mut text = if truthy(params.get("prompt")) { py::py_str(&params["prompt"]) } else { String::new() };
    if truthy(params.get("negative")) {
        text.push_str(&format!("\nNegative prompt: {}", py::py_str(&params["negative"])));
    }
    format!("{text}\n{}", line.join(", "))
}

fn text_or_empty(value: Option<&Value>) -> String {
    if truthy(value) { py::py_str(value.unwrap_or(&Value::Null)) } else { String::new() }
}

/// `chunk_of(params, card_of)`: NyxDiffusion's own text for a picture, or None for one with no
/// words of its own, no cards and no regions.
pub fn chunk_of(params: &Map<String, Value>, card_of: CardOf) -> Option<String> {
    let whole_card = |card: &Map<String, Value>| -> Value {
        let source = text_or_empty(card.get("source"));
        let name = py::py_str(&card["name"]);
        let mut kept = Map::new();
        kept.insert("source".into(), json!(source));
        kept.insert("name".into(), json!(name));
        if let Some(Value::Object(found)) = card_of(&source, &name) {
            kept.insert("title".into(), if truthy(found.get("title")) { found["title"].clone() } else { json!(name) });
            kept.insert("prompt".into(), if truthy(found.get("prompt")) { found["prompt"].clone() } else { json!("") });
            kept.insert("negative".into(), if truthy(found.get("negative")) { found["negative"].clone() } else { json!("") });
        }
        if card.get("written") == Some(&Value::Bool(true)) {
            kept.insert("written".into(), json!(true));
        }
        Value::Object(kept)
    };
    let named = |card: &&Value| card.as_object().is_some_and(|card| truthy(card.get("name")));
    let own = params.get("own").and_then(Value::as_object);
    let cards: Vec<Value> = match params.get("cards") {
        Some(Value::Array(cards)) => cards.iter().filter(named).map(|card| whole_card(card.as_object().expect("named"))).collect(),
        _ => Vec::new(),
    };
    let regions = params.get("regions").filter(|regions| regions.is_object());
    let hires = second_pass(params).filter(|_| !py::strip(&text_or_empty(params.get("prompt"))).is_empty());
    if own.is_none() && cards.is_empty() && regions.is_none() && hires.is_none() {
        return None;
    }
    let (words, negative) = match own {
        Some(own) => (own.get("prompt"), own.get("negative")),
        None => (params.get("prompt"), params.get("negative")),
    };
    let regions = regions.map(|regions| {
        let mut regions = crate::making::regions_as_written(Some(regions));
        if let Some(Value::Array(parts)) = regions.get("cards") {
            let parts: Vec<Value> = parts
                .iter()
                .map(|part| match part {
                    Value::Array(part) => Value::Array(part.iter().filter(named).map(|card| whole_card(card.as_object().expect("named"))).collect()),
                    _ => json!([]),
                })
                .collect();
            regions["cards"] = Value::Array(parts);
        }
        regions
    });
    let mut kept = json!({"v": CHUNK_VERSION, "words": text_or_empty(words), "negative": text_or_empty(negative),
                      "cards": cards, "regions": regions.unwrap_or(Value::Null)});
    if let Some(hires) = hires {
        // The A1111 words tell how many were run; this, what was chosen: 0 is a share of the picture's own by the strength.
        kept["hires_steps"] = json!(hires.get("hires_steps").and_then(Value::as_i64).unwrap_or(0));
    }
    Some(py::dumps_line(&kept))
}

// ------------------------------------------------------------------ the files

/// `_write`'s words: the host's text, or one made from the params when they have a prompt (a
/// picture taken in with none says nothing), and NyxDiffusion's own text.
fn words_of(params: &Map<String, Value>, infotext: &str, size: (u32, u32), card_of: CardOf) -> (String, Option<String>) {
    let text = if !infotext.is_empty() {
        infotext.to_string()
    } else if !py::strip(&text_or_empty(params.get("prompt"))).is_empty() {
        describe(params, size)
    } else {
        String::new()
    };
    (text, chunk_of(params, card_of))
}

fn texts_of<'a>(text: &'a str, mine: &'a Option<String>) -> Vec<(&'a str, &'a str)> {
    let mut texts: Vec<(&str, &str)> = Vec::new();
    if !text.is_empty() {
        texts.push(("parameters", text));
    }
    if let Some(mine) = mine {
        texts.push((CHUNK, mine));
    }
    texts
}

pub(super) fn files_of(folder: &Path, id: &str) -> Vec<std::path::PathBuf> {
    let images = folder.join("images");
    vec![
        picture_file(folder, id, false),
        picture_file(folder, id, true),
        images.join(format!("{id}.early")),
        images.join(format!("{id}.mp4")),
        images.join(format!("{id}.flac")),
        images.join(format!("{id}.glb")),
        // What is lettered on it in Letter (lettered.rs).
        crate::lettered::file(folder, id),
        crate::lettered::damaged_file(folder, id),
        // Its depth map, and the eyes repainted for Motion.
        images.join(format!("{id}.depth.png")),
        images.join(format!("{id}.eyes-closed.png")),
        images.join(format!("{id}.eyes-aside.png")),
    ]
}

/// Whether none of a record's files is there any more, the picture itself first: while another program
/// holds that one, the others stay too.
fn remove_files(folder: &Path, id: &str) -> bool {
    let picture = picture_file(folder, id, false);
    let mut clear = true;
    for path in files_of(folder, id) {
        let gone = match std::fs::remove_file(&path) {
            Ok(()) => true,
            Err(why) => why.kind() == std::io::ErrorKind::NotFound,
        };
        if !gone && path == picture {
            return false;
        }
        clear &= gone;
    }
    clear
}

/// A file just written beside put in its place; one another program holds is asked for again, for up to 2 s.
fn put_in_place(fresh: &Path, place: &Path) -> std::io::Result<()> {
    let mut tries = 0;
    loop {
        match std::fs::rename(fresh, place) {
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied && tries < 100 => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            done => return done,
        }
    }
}

/// `_write`: the PNG (with its alpha channel when it has one) and its small JPEG, on white.
fn write_files(folder: &Path, id: &str, made: &Made, texts: &[(&str, &str)]) -> std::io::Result<()> {
    std::fs::create_dir_all(folder.join("images"))?;
    let (png, thumb) = files_made(made, texts);
    std::fs::write(picture_file(folder, id, false), png)?;
    std::fs::write(picture_file(folder, id, true), thumb)
}

/// The files of a picture replaced by `with`, the small copy first: written beside and put in their places,
/// so that each is whole at any moment. When one cannot be, both are as they were. Gives what they were.
fn replace_files(folder: &Path, id: &str, with: [&[u8]; 2]) -> std::io::Result<[Option<Vec<u8>>; 2]> {
    let places = [true, false].map(|small| picture_file(folder, id, small));
    let before = places.clone().map(|place| std::fs::read(place).ok());
    let fresh = places.clone().map(|place| place.with_extension(format!("{}.tmp", token())));
    let mut put = 0;
    let done = fresh.iter().zip(with).try_for_each(|(fresh, data)| {
        let mut file = std::fs::File::create(fresh)?;
        std::io::Write::write_all(&mut file, data)?;
        file.sync_all()
    }).and_then(|()| {
        fresh.iter().zip(&places).try_for_each(|(fresh, place)| {
            put_in_place(fresh, place)?;
            put += 1;
            stop_here("replaced");
            Ok(())
        })
    });
    if let Err(error) = done {
        for fresh in &fresh {
            let _ = std::fs::remove_file(fresh);
        }
        if put > 0 {
            put_files_back(folder, id, &before);
        }
        return Err(error);
    }
    Ok(before)
}

/// The files as `replace_files` found them.
fn put_files_back(folder: &Path, id: &str, before: &[Option<Vec<u8>>; 2]) {
    for (small, data) in [true, false].into_iter().zip(before) {
        let place = picture_file(folder, id, small);
        let Some(data) = data else { continue };
        let fresh = place.with_extension(format!("{}.tmp", token()));
        if let Err(error) = std::fs::write(&fresh, data).and_then(|()| put_in_place(&fresh, &place)) {
            let _ = std::fs::remove_file(&fresh);
            eprintln!("{} could not be put back: {error}", place.display());
        }
    }
}

fn files_made(made: &Made, texts: &[(&str, &str)]) -> (Vec<u8>, Vec<u8>) {
    let rgb = &made.rgb;
    let png = match &made.alpha {
        Some(alpha) => {
            let mut rgba = Vec::with_capacity(alpha.len() * 4);
            for (colour, a) in rgb.data.chunks(3).zip(alpha) {
                rgba.extend_from_slice(colour);
                rgba.push(*a);
            }
            pictures::png(&Pixels::new(rgb.width, rgb.height, 4, rgba), texts)
        }
        None => pictures::png(rgb, texts),
    };
    let base = match &made.alpha {
        Some(alpha) => pictures::on_white(rgb, alpha),
        None => rgb.clone(),
    };
    let thumb = pictures::thumbnail(&base, THUMB_SIDE);
    (png, pictures::jpeg(&thumb, THUMB_QUALITY))
}

/// Whether the film, the sound or the 3D model itself is gone, whatever is left of its cover.
fn main_gone(folder: &Path, id: &str, medium: &str) -> bool {
    let ending = match medium {
        "film" => "mp4",
        "sound" => "flac",
        "mesh" => "glb",
        _ => return false,
    };
    !folder.join("images").join(format!("{id}.{ending}")).is_file()
}

/// Whether a picture's small copy can be made from it: a whole PNG, by its first and last bytes.
pub fn can_remake(picture: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    const END: &[u8; 12] = b"\0\0\0\0IEND\xaeB`\x82";
    let ends = || -> std::io::Result<bool> {
        let (mut file, mut head, mut tail) = (std::fs::File::open(picture)?, [0u8; 8], [0u8; 12]);
        file.read_exact(&mut head)?;
        file.seek(SeekFrom::End(-12))?;
        file.read_exact(&mut tail)?;
        Ok(&head == b"\x89PNG\r\n\x1a\n" && &tail == END)
    };
    ends().unwrap_or(false)
}

/// The small copy made anew from the picture, as `write_files` made it; whether it is there now.
pub(super) fn remake_thumb(folder: &Path, id: &str) -> bool {
    let picture = picture_file(folder, id, false);
    if !can_remake(&picture) {
        return false;
    }
    let Some(opened) = std::fs::read(&picture).ok().and_then(|data| pictures::open(&data)) else { return false };
    let thumb = pictures::jpeg(&pictures::thumbnail(&opened.flat(), THUMB_SIDE), THUMB_QUALITY);
    // Beside and renamed: two asked for it at once, or the picture was deleted meanwhile.
    let path = picture_file(folder, id, true);
    let fresh = path.with_extension(format!("{}.tmp", token()));
    let made = std::fs::write(&fresh, thumb).is_ok() && picture.is_file() && std::fs::rename(&fresh, &path).is_ok();
    if !made {
        let _ = std::fs::remove_file(&fresh);
    }
    made || path.is_file()
}

// ------------------------------------------------------------------ the rows

fn upsert(transaction: &rusqlite::Transaction, id: &str, seq: i64, record: &Map<String, Value>, rev: i64) -> Result<(), Trouble> {
    let text = serde_json::to_string(record).map_err(|error| Trouble::Database(error.to_string()))?;
    let created = record.get("created").and_then(Value::as_f64).filter(|_| truthy(record.get("created"))).unwrap_or(0.0);
    let or = |key: &str, usual: &str| if truthy(record.get(key)) { py::py_str(&record[key]) } else { usual.to_string() };
    transaction.execute(
        UPSERT,
        params![
            id,
            seq,
            or("sheet", ""),
            created,
            or("kind", "draft"),
            or("parent", ""),
            medium_of(record),
            truthy(record.get("picked")),
            truthy(record.get("rejected")),
            or("station", "pick"),
            truthy(record.get("gone")),
            text,
            rev
        ],
    )?;
    Ok(())
}

/// The page of a comic a picture was kept from: the comic's folder and the page's number.
fn page_of(rec: &Rec) -> Option<(&str, i64)> {
    let page = rec.params()?.get("page")?;
    Some((page.get("project")?.as_str()?, page.get("number")?.as_i64()?))
}

/// Writes `rows` and deletes `dropped` in one transaction (`_save`), and keeps them in memory.
pub(super) fn save(state: &mut State, rows: Vec<(String, i64, Map<String, Value>)>, dropped: &[String]) -> Result<(), Trouble> {
    let db = state.db.as_mut().expect("open while a question is answered");
    let transaction = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let rev = next_rev(&transaction, state.rev)?;
    for (id, seq, record) in &rows {
        upsert(&transaction, id, *seq, record, rev)?;
    }
    for id in dropped {
        transaction.execute("DELETE FROM records WHERE id = ?1", [id])?;
    }
    transaction.commit()?;
    state.rev = rev;
    for id in dropped {
        state.drop_id(id);
    }
    for (id, seq, record) in rows {
        state.put(id, Rec::of(seq, record));
    }
    Ok(())
}

/// The next place in the order of making: after every row, those this program cannot use too.
fn next_seq(state: &State) -> Result<i64, Trouble> {
    let most: i64 = state.db().query_row("SELECT COALESCE(MAX(seq), 0) FROM records", [], |row| row.get(0))?;
    Ok(most.max(state.order.keys().next_back().copied().unwrap_or(0)) + 1)
}

/// The pictures of the sheets older than the newest `kept`, but for those `stays` keeps. Films, sounds and 3D models are never among them: their stations have nothing to mark one
/// as kept with, and what cannot be kept is not deleted by itself. The batch pinned in Results is never among them, nor is a picture brought in
/// from outside, which counts for no batch either.
fn older<'a>(state: &'a State, folder: &Path, kept: usize, pinned: &str) -> Vec<(&'a String, &'a Rec)> {
    let (parents, since) = (state.parents(), crate::restored::at(folder));
    let drafts: Vec<(&String, &Rec)> =
        state.in_order().filter(|(_, rec)| rec.is_draft() && !rec.gone && !rec.is_watched() && !rec.is_taken() && rec.medium == "picture").collect();
    // Plots and comparisons are counted apart: as many of them, and none pushes a batch of Generate out.
    let (trials, batches): (Vec<_>, Vec<_>) = newest_first(drafts).into_iter().partition(|(_, pictures)| pictures[0].1.is_trial());
    batches
        .into_iter()
        .skip(kept)
        .chain(trials.into_iter().skip(kept))
        .filter(|(sheet, _)| pinned.is_empty() || sheet.as_str() != Some(pinned))
        .flat_map(|(_, pictures)| pictures)
        .filter(|(id, rec)| !stays(folder, id, rec, &parents, since))
        .collect()
}

/// In the record of a picture being thrown away, from the moment it is marked gone until its files are:
/// {"drop": its row goes too, "early": it was shown half-way}, as nyxdiffusion/library.py has it. A program
/// that died between is made good by `sweep`.
pub(super) const LEAVING: &str = "leaving";

type Row = (String, i64, Map<String, Value>);

fn leaving(id: &str, rec: &Rec, drop: bool) -> Row {
    let mut record = whole(rec);
    let early = truthy(record.shift_remove("early").as_ref());
    record.insert("gone".into(), Value::Bool(true));
    record.insert(LEAVING.into(), json!({"drop": drop, "early": early}));
    (id.to_string(), rec.seq, record)
}

/// The files of what is marked as leaving, deleted: called after the save that marked it, so that a save
/// that failed has cost nothing. A draft whose picture cannot be deleted now, or that a job took meanwhile,
/// is of the library again; the next pruning comes to it. `again`: marked in an earlier run, which died
/// before the files went: a draft whose picture is there is of the library again.
fn clear(state: &mut State, folder: &Path, rows: Vec<Row>, needed: &HashSet<String>, again: bool) {
    let (mut changed, mut dropped) = (Vec::new(), Vec::new());
    for (id, seq, mut record) in rows {
        let how = record.get(LEAVING).cloned().unwrap_or(Value::Null);
        let (drop, picture) = (how["drop"] == true, picture_file(folder, &id, false));
        let wanted = needed.contains(&id) || record.get("sheet").and_then(Value::as_str).is_some_and(|sheet| needed.contains(sheet));
        let clear = (drop || !(again && picture.is_file() || wanted)) && remove_files(folder, &id);
        stop_here("cleared");
        if clear && drop {
            dropped.push(id);
            continue;
        }
        if !clear {
            if drop || !picture.is_file() {
                continue; // something of it is left: once more another time
            }
            record.shift_remove("gone");
            if how["early"] == true {
                record.insert("early".into(), json!(true));
            }
        }
        record.shift_remove(LEAVING);
        changed.push((id, seq, record));
    }
    if changed.is_empty() && dropped.is_empty() {
        return;
    }
    if let Err(error) = save(state, changed, &dropped) {
        // What this was called for is saved; `sweep` goes on from here.
        eprintln!("The library could not note what was thrown away: {error:?}");
    }
}

/// What an earlier run marked as leaving and did not come to, or could not delete.
fn sweep(state: &mut State, folder: &Path, needed: &HashSet<String>) -> Result<(), Trouble> {
    let ids: Vec<(String, i64)> = state.in_order().filter(|(_, rec)| rec.leaving).map(|(id, rec)| (id.clone(), rec.seq)).collect();
    let mut rows = Vec::new();
    for (id, seq) in ids {
        let body: String = state.db().query_row("SELECT body FROM records WHERE id = ?1", [&id], |row| row.get(0))?;
        if let Ok(Value::Object(record)) = serde_json::from_str(&body) {
            rows.push((id, seq, record));
        }
    }
    clear(state, folder, rows, needed, true);
    Ok(())
}

/// `_prune`: the drafts outside the kept sheets (storage::kept_sheets) marked as leaving; their files
/// go by `clear` once that is saved. What a job that waits or runs was asked for with (`needed`: a picture, or the batch it
/// adds to) is left for a later time.
fn pruned(state: &State, folder: &Path, needed: &HashSet<String>) -> Vec<Row> {
    let Some(kept) = crate::storage::kept_sheets(folder) else { return Vec::new() };
    older(state, folder, kept, &crate::storage::pinned(folder))
        .into_iter()
        .filter(|(id, rec)| !needed.contains(*id) && !rec.sheet.as_str().is_some_and(|sheet| needed.contains(sheet)))
        .map(|(id, rec)| leaving(id, rec, false))
        .collect()
}

/// The files of these, and of what an earlier pruning could not delete.
fn sweep_after(state: &mut State, folder: &Path, thrown: Vec<Row>, needed: &HashSet<String>) {
    clear(state, folder, thrown, needed, false);
    if let Err(error) = sweep(state, folder, needed) {
        eprintln!("What was thrown away before could not be looked at: {error:?}");
    }
}

/// The version that stands for a picture, and whether it was put on top just now.
pub type Current = (Map<String, Value>, bool);

impl Library {
    /// How many drafts, and how many bytes of them, each number of kept sheets leaves outside; 0
    /// keeps all.
    pub fn outside(&self, choices: &[usize]) -> Result<Vec<(usize, u64)>, Trouble> {
        let pinned = crate::storage::pinned(&self.folder);
        self.with(|state| {
            Ok(choices
                .iter()
                .map(|kept| {
                    let drafts = if *kept == 0 { Vec::new() } else { older(state, &self.folder, *kept, &pinned) };
                    let bytes = drafts.iter().flat_map(|(id, _)| files_of(&self.folder, id)).filter_map(|path| std::fs::metadata(path).ok()).map(|about| about.len()).sum();
                    (drafts.len(), bytes)
                })
                .collect())
        })
    }
}

/// `_checked_from`: made_from when it is the draft `parent` or a live final of it, else "".
fn checked_from(state: &State, made_from: &str, parent: &str) -> String {
    let Some(found) = state.live(made_from) else { return String::new() };
    if parent.is_empty() {
        return String::new();
    }
    if made_from == parent && found.is_draft() {
        return parent.to_string();
    }
    if found.kind == "final" && found.parent == parent {
        return made_from.to_string();
    }
    String::new()
}

/// 32 hex digits, as `uuid.uuid4().hex`.
pub fn token() -> String {
    let mut bytes = [0u8; 16];
    let _ = getrandom::fill(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// What a picture is kept as: `kind` "draft", "final" or "variant", the picture it was made from
/// and, for a final or a variant, the version it was made from.
pub struct Keep<'a> {
    pub sheet: &'a str,
    pub infotext: &'a str,
    pub kind: &'a str,
    pub parent: &'a str,
    pub made_from: &'a str,
    /// How many seconds it took to make, for one the engine made.
    pub took: Option<f64>,
}

/// A file kept beside a picture that stands for it (`_add_beside`): a film ("video", .mp4), a
/// sound ("audio", .flac) or a mesh ("mesh", .glb), moved into the library from `file`, and
/// what the record says of it under that key.
pub struct Beside {
    pub key: &'static str,
    pub about: Value,
    pub file: std::path::PathBuf,
}

/// The ending of the file a record's key stands for.
pub fn beside_ending(key: &str) -> Option<&'static str> {
    match key {
        "video" => Some("mp4"),
        "audio" => Some("flac"),
        "mesh" => Some("glb"),
        _ => None,
    }
}

impl Library {
    /// `Library.add`: keeps a picture and answers with its record.
    pub fn add(&self, made: &Made, params: Map<String, Value>, keep: &Keep, card_of: CardOf) -> Result<Map<String, Value>, Trouble> {
        self.add_with(made, params, keep, card_of, None)
    }

    /// `Library.add_video`, `add_sound`, `add_mesh` (`_add_beside`): the picture is the cover,
    /// the file is moved in beside it. `keep.made_from` is the parent, as the engine checks it.
    pub fn add_beside(&self, made: &Made, params: Map<String, Value>, keep: &Keep, beside: Beside, card_of: CardOf) -> Result<Map<String, Value>, Trouble> {
        self.add_with(made, params, keep, card_of, Some(beside))
    }

    /// `Library.carried_on` with a picture: a picture shown half-way made whole. Its files are
    /// now `made` (written with its own params and no host text, as the engine writes them), its
    /// size is the new one, it is no longer early; its place in the order stays. None for a
    /// picture that is not there.
    pub fn carried_on(&self, id: &str, made: &Made, took: Option<f64>, card_of: CardOf) -> Result<Option<Map<String, Value>>, Trouble> {
        let _held = self.hold(LONG)?;
        let done = self.with(|state| {
            let Some(rec) = state.live(id) else { return Ok(None) };
            let seq = rec.seq;
            let mut record = whole(rec);
            let params = record.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
            let (text, mine) = words_of(&params, "", (made.rgb.width, made.rgb.height), card_of);
            let (png, thumb) = files_made(made, &texts_of(&text, &mine));
            let before = replace_files(&self.folder, id, [&thumb, &png]).map_err(|error| Trouble::Database(error.to_string()))?;
            record.insert("width".into(), json!(made.rgb.width));
            record.insert("height".into(), json!(made.rgb.height));
            if let Some(took) = took {
                let before = record.get("took").and_then(Value::as_f64).unwrap_or(0.0);
                record.insert("took".into(), json!(py::round_to(before + took, 1)));
            }
            record.shift_remove("early");
            if let Err(error) = save(state, vec![(id.to_string(), seq, record.clone())], &[]) {
                // Half-way still, by its record: so are its files, and it can be carried on again.
                put_files_back(&self.folder, id, &before);
                return Err(error);
            }
            stop_here("saved");
            Ok(Some(record))
        })?;
        if done.is_some() {
            // Its depth map too, if it was worked out from the half-way picture.
            for of in ["early", "depth.png"] {
                let _ = std::fs::remove_file(self.folder.join("images").join(format!("{id}.{of}")));
            }
        }
        Ok(done)
    }

    fn add_with(&self, made: &Made, params: Map<String, Value>, keep: &Keep, card_of: CardOf, beside: Option<Beside>) -> Result<Map<String, Value>, Trouble> {
        let id = token();
        let (width, height) = (made.rgb.width, made.rgb.height);
        let (text, mine) = words_of(&params, keep.infotext, (width, height), card_of);
        write_files(&self.folder, &id, made, &texts_of(&text, &mine)).map_err(|error| Trouble::Database(error.to_string()))?;
        if let Some(beside) = &beside {
            let ending = beside_ending(beside.key).unwrap_or("bin");
            if let Err(error) = std::fs::rename(&beside.file, self.folder.join("images").join(format!("{id}.{ending}"))) {
                remove_files(&self.folder, &id);
                return Err(Trouble::Database(error.to_string()));
            }
        }
        stop_here("written");
        let kind = if KINDS.contains(&keep.kind) { keep.kind } else { "draft" };
        let mut record = Map::new();
        record.insert("id".into(), json!(id));
        record.insert("sheet".into(), json!(keep.sheet));
        record.insert("created".into(), json!(py::seconds_now()));
        record.insert("width".into(), json!(width));
        record.insert("height".into(), json!(height));
        record.insert("params".into(), Value::Object(params));
        record.insert("picked".into(), json!(false));
        record.insert("rejected".into(), json!(false));
        record.insert("station".into(), json!("pick"));
        record.insert("kind".into(), json!(kind));
        record.insert("parent".into(), json!(keep.parent));
        if let Some(beside) = beside {
            record.insert(beside.key.into(), beside.about);
        }
        if let Some(took) = keep.took {
            record.insert("took".into(), json!(took));
        }
        let held = self.hold(LONG);
        let added = if let Err(busy) = held { Err(busy) } else { self.with(|state| {
            if kind != "draft" {
                record.insert("from".into(), json!(checked_from(state, keep.made_from, keep.parent)));
            }
            let sheet = json!(keep.sheet);
            let new_sheet = kind == "draft" && !state.in_order().any(|(_, rec)| rec.sheet == sheet);
            let seq = next_seq(state)?;
            state.put(id.clone(), Rec::of(seq, record.clone()));
            let thrown = if new_sheet { pruned(state, &self.folder, &self.needed()) } else { Vec::new() };
            let rows = std::iter::once((id.clone(), seq, record.clone())).chain(thrown.iter().cloned()).collect();
            save(state, rows, &[])?;
            stop_here("saved");
            if new_sheet {
                let needed = self.needed();
                sweep_after(state, &self.folder, thrown, &needed);
            }
            Ok(record.clone())
        }) };
        if added.is_err() {
            remove_files(&self.folder, &id);
        }
        added
    }

    /// `Library.open`: the colours of a picture still there, or None (no file, or one that
    /// cannot be read).
    pub fn open(&self, id: &str) -> Result<Option<Pixels>, Trouble> {
        Ok(self.opened(id)?.map(|opened| opened.rgb))
    }

    /// A picture with all its file holds: its alpha channel too, when it was cut out.
    pub fn opened(&self, id: &str) -> Result<Option<pictures::Opened>, Trouble> {
        let Some(_) = self.record(id)? else { return Ok(None) };
        let Ok(data) = std::fs::read(picture_file(&self.folder, id, false)) else { return Ok(None) };
        Ok(pictures::open(&data))
    }

    /// `Library.latest`: the newest version of a picture of a sheet, what was finished or fixed
    /// from it last, or the picture itself; None for an id that is not a picture of a sheet.
    pub fn latest(&self, id: &str) -> Result<Option<String>, Trouble> {
        self.with(|state| {
            let Some(rec) = state.live(id) else { return Ok(None) };
            if rec.kind != "draft" {
                return Ok(None);
            }
            let mut newest = id.to_string();
            for (other, rec) in state.in_order() {
                if rec.kind == "final" && rec.parent == id && !rec.gone {
                    newest = other.clone();
                }
            }
            Ok(Some(newest))
        })
    }

    /// `Library.promote`: a variant chosen becomes the newest final of its parent; the other
    /// variants of that parent are thrown away. None when it is not a variant of that parent.
    pub fn promote(&self, variant: &str, parent: &str) -> Result<Option<Map<String, Value>>, Trouble> {
        let _held = self.hold(PATIENCE)?;
        self.with(|state| {
            let Some(rec) = state.live(variant) else { return Ok(None) };
            if rec.kind != "variant" || rec.parent != parent {
                return Ok(None);
            }
            let mut record = whole(rec);
            record.insert("kind".into(), json!("final"));
            let seq = next_seq(state)?;
            let dropped: Vec<String> = state
                .in_order()
                .filter(|(id, rec)| id.as_str() != variant && rec.kind == "variant" && rec.parent == parent && !rec.gone)
                .map(|(id, _)| id.clone())
                .collect();
            let thrown: Vec<Row> = dropped.iter().filter_map(|id| state.get(id).map(|rec| leaving(id, rec, true))).collect();
            save(state, std::iter::once((variant.to_string(), seq, record.clone())).chain(thrown.iter().cloned()).collect(), &[])?;
            clear(state, &self.folder, thrown, &HashSet::new(), false);
            Ok(Some(record))
        })
    }

    /// An older version put on top as the newest one, a copy of it: nothing is deleted, and what
    /// stood on top stays a version. `id` is the picture itself or any version of it. The newest
    /// version is answered as it is, with false. None when it is not there, or a variant.
    pub fn make_current(&self, id: &str) -> Result<Option<Current>, Trouble> {
        let _held = self.hold(PATIENCE)?;
        let copied = token();
        let done = self.with(|state| {
            let (Some(rec), Some((draft, listed))) = (state.live(id), super::versions(state, id)) else { return Ok(None) };
            let Some(was) = listed.iter().find(|version| version["id"] == id) else { return Ok(None) };
            if listed.last().is_some_and(|newest| newest["id"] == id) {
                return Ok(Some((whole(rec), false)));
            }
            let mut record = whole(rec);
            let from = if rec.is_draft() { draft.clone() } else { was["from"].as_str().unwrap_or(&draft).to_string() };
            for key in ["early", "final", "last", "chosen", "binned"] {
                record.shift_remove(key);
            }
            record.insert("restored".into(), json!({"of": id, "made": was["made"], "tool": was["tool"], "look": was["look"]}));
            record.insert("id".into(), json!(copied));
            record.insert("created".into(), json!(py::seconds_now()));
            record.insert("picked".into(), json!(false));
            record.insert("rejected".into(), json!(false));
            record.insert("station".into(), json!("pick"));
            record.insert("kind".into(), json!("final"));
            record.insert("parent".into(), json!(draft));
            record.insert("from".into(), json!(from));
            for small in [false, true] {
                let (old, new) = (picture_file(&self.folder, id, small), picture_file(&self.folder, &copied, small));
                match std::fs::copy(old, new) {
                    // The small one is made anew from the picture when it is asked for.
                    Err(error) if !small => return Err(Trouble::Database(error.to_string())),
                    _ => {}
                }
            }
            let seq = next_seq(state)?;
            save(state, vec![(copied.clone(), seq, record.clone())], &[])?;
            Ok(Some((record, true)))
        });
        if done.is_err() {
            remove_files(&self.folder, &copied);
        }
        done
    }

    /// The ids the base knows of, those of pictures thrown away and of rows deleted too.
    pub fn known_ids(&self) -> Result<HashSet<String>, Trouble> {
        self.with(|state| {
            let mut query = state.db().prepare("SELECT id FROM records UNION ALL SELECT id FROM removed")?;
            let rows = query.query_map([], |row| row.get(0))?;
            Ok(rows.collect::<Result<_, _>>()?)
        })
    }

    /// Records of pictures the base lost (restored.rs), under the ids they have, in one transaction; how many.
    pub fn bring_back(&self, records: Vec<Map<String, Value>>) -> Result<usize, Trouble> {
        let _held = self.hold(LONG)?;
        let known = self.known_ids()?;
        self.with(|state| {
            let first = next_seq(state)?;
            let records = records.into_iter().map(|record| (text_or_empty(record.get("id")), record)).filter(|(id, _)| !known.contains(id));
            let rows: Vec<Row> = records.zip(first..).map(|((id, record), seq)| (id, seq, record)).collect();
            let many = rows.len();
            if many > 0 {
                save(state, rows, &[])?;
            }
            Ok(many)
        })
    }

    /// The records of a medium still there.
    pub fn of_medium(&self, medium: &str) -> Result<Vec<String>, Trouble> {
        self.with(|state| Ok(state.in_order().filter(|(_, rec)| rec.medium == medium && !rec.gone).map(|(id, _)| id.clone()).collect()))
    }

    /// Those of these records whose picture was deleted marked gone and off the tray, as the drafts
    /// deleted by themselves are: the statistics keep counting them. The files are deleted by who
    /// asks (storage.rs).
    pub fn forget(&self, known: &[String]) -> Result<(), Trouble> {
        if known.is_empty() {
            return Ok(());
        }
        // Their files are deleted already: this waits longer to be noted.
        let _held = self.hold(LONG)?;
        self.with(|state| {
            let rows: Vec<(String, i64, Map<String, Value>)> = known
                .iter()
                .filter_map(|id| state.live(id).map(|rec| (id, rec)))
                .filter(|(id, rec)| !picture_file(&self.folder, id, false).is_file() || main_gone(&self.folder, id, rec.medium))
                .map(|(id, rec)| {
                    let mut record = whole(rec);
                    let early = record.shift_remove("early").unwrap_or(Value::Null);
                    record.insert("binned".into(), serde_json::json!({"picked": rec.picked, "early": early}));
                    record.insert("picked".into(), Value::Bool(false));
                    record.insert("gone".into(), Value::Bool(true));
                    (id.clone(), rec.seq, record)
                })
                .collect();
            if rows.is_empty() { Ok(()) } else { save(state, rows, &[]) }
        })
    }

    /// At the first question after a start: what an earlier run was throwing away, brought to its end.
    pub fn clear_up(&self) -> Result<(), Trouble> {
        if !self.with(|state| Ok(state.in_order().any(|(_, rec)| rec.leaving)))? {
            return Ok(());
        }
        let _held = self.hold(PATIENCE)?;
        self.with(|state| sweep(state, &self.folder, &self.needed()))
    }

    /// What `forget` marked gone and the user has put back from the Recycle Bin: of the library again,
    /// picked as it was. Drafts deleted by themselves are not in the bin and stay gone.
    pub fn come_back(&self) -> Result<(), Trouble> {
        let found = |state: &State| -> Result<Vec<Row>, Trouble> {
            let mut asked = state.db().prepare(BINNED)?;
            let rows = asked.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?)))?.collect::<Result<Vec<_>, _>>()?;
            Ok(rows.into_iter().filter_map(|(id, seq, body)| {
                let Ok(Value::Object(mut record)) = serde_json::from_str::<Value>(&body) else { return None };
                let was = record.shift_remove("binned").filter(Value::is_object)?;
                // A film, a sound or a 3D model is there with its own file, not with its cover alone.
                let beside = ["video", "audio", "mesh"].into_iter().filter(|key| record.get(*key).is_some_and(Value::is_object)).filter_map(beside_ending);
                let mut files = beside.map(|ending| picture_file(&self.folder, &id, false).with_extension(ending)).chain([picture_file(&self.folder, &id, false)]);
                if !files.all(|file| file.is_file()) {
                    return None;
                }
                record.insert("picked".into(), was["picked"].clone());
                if truthy(was.get("early")) {
                    record.insert("early".into(), was["early"].clone());
                }
                record.shift_remove("gone");
                Some((id, seq, record))
            }).collect())
        };
        if self.with(|state| Ok(found(state)?.is_empty()))? {
            return Ok(());
        }
        let _held = self.hold(PATIENCE)?;
        self.with(|state| {
            let rows = found(state)?;
            save(state, rows, &[])
        })
    }

    /// The pictures kept from the pages of a comic, each with its page's number.
    pub fn of_comic(&self, comic: &str) -> Result<Vec<(String, i64)>, Trouble> {
        self.with(|state| Ok(state.in_order().filter_map(|(id, rec)| page_of(rec).filter(|(named, _)| *named == comic).map(|(_, number)| (id.clone(), number))).collect()))
    }

    /// These pictures are of these pages of `comic` from now on; None for a page that is gone.
    pub fn link_pages(&self, comic: &str, pictures: &[(String, Option<i64>)]) -> Result<(), Trouble> {
        let _held = self.hold(PATIENCE)?;
        self.with(|state| {
            let rows: Vec<(String, i64, Map<String, Value>)> = pictures
                .iter()
                .filter_map(|(id, number)| {
                    let rec = state.get(id)?;
                    let mut record = whole(rec);
                    record.get_mut("params")?.as_object_mut()?.insert("page".into(), json!({"project": comic, "number": number}));
                    Some((id.clone(), rec.seq, record))
                })
                .collect();
            if rows.is_empty() { Ok(()) } else { save(state, rows, &[]) }
        })
    }

    /// `Library.take_back`: delete a version of a picture while it is still its newest one;
    /// says whether it did.
    pub fn take_back(&self, version: &str, parent: &str) -> Result<bool, Trouble> {
        let _held = self.hold(PATIENCE)?;
        self.with(|state| {
            let Some(rec) = state.live(version) else { return Ok(false) };
            if rec.kind != "final" || rec.parent != parent {
                return Ok(false);
            }
            let newest = state.in_order().filter(|(_, rec)| rec.kind == "final" && rec.parent == parent && !rec.gone).map(|(id, _)| id.clone()).last();
            if newest.as_deref() != Some(version) {
                return Ok(false);
            }
            let thrown = vec![leaving(version, rec, true)];
            save(state, thrown.clone(), &[])?;
            stop_here("saved");
            clear(state, &self.folder, thrown, &HashSet::new(), false);
            Ok(true)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [LIB-053], as tests/test_finish_words.py.
    #[test]
    fn hires_fix_is_told_as_the_a1111_family_tells_it() {
        let made = |finish: Value| json!({"prompt": "p", "steps": 22, "width": 832, "height": 1216, "finish": finish}).as_object().cloned().unwrap();
        let said = |finish: Value| describe(&made(finish), (1248, 1824));
        let hires = made(json!({"scale": 1.5, "denoise": 0.35, "upscaler": "up/4x-UltraSharpV2.safetensors", "hires_steps": 0, "enlarge_only": false}));
        assert_eq!(describe(&hires, (1248, 1824)), "p\nSteps: 22, Size: 832x1216, Denoising strength: 0.35, Hires upscale: 1.5, Hires steps: 8, Hires upscaler: 4x-UltraSharpV2");
        assert_eq!(chunk_of(&hires, &|_, _| None).unwrap(), r#"{"v": 1, "words": "p", "negative": "", "cards": [], "regions": null, "hires_steps": 0}"#);
        assert!(said(json!({"scale": 2.0, "denoise": 0.5, "upscaler": "", "hires_steps": 12})).ends_with("Hires upscale: 2, Hires steps: 12, Hires upscaler: Lanczos"));
        assert!(said(json!({"scale": 2.0, "denoise": 0.5, "upscaler": "one, two.pth"})).ends_with("Hires steps: 11, Hires upscaler: \"one, two\""));
        let enlarged = json!({"scale": 1.5, "denoise": 0.35, "upscaler": "a.pth", "enlarge_only": true});
        assert!(said(enlarged.clone()).ends_with("Size: 832x1216, Postprocess upscale by: 1.5, Postprocess upscaler: a"));
        assert_eq!(chunk_of(&made(enlarged), &|_, _| None), None);
        assert_eq!(said(Value::Null), "p\nSteps: 22, Size: 1248x1824");
    }

    #[test]
    fn the_a1111_words_are_read_as_the_engine_reads_them() {
        let found = read_parameters("a cat\nNegative prompt:  ugly\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 5, Size: 512x768, Model: \"m, 1\"");
        assert_eq!(found["prompt"], "a cat");
        assert_eq!(found["negative"], "ugly");
        assert_eq!(found["steps"], 20);
        assert_eq!(found["cfg"], 7.0);
        assert_eq!(found["width"], 512);
        assert_eq!(found["model"], "m, 1");
        assert_eq!(read_parameters("just words")["prompt"], "just words");
        // [GEN-125] A picture of FLUX.1 by Forge: its guidance beside CFG.
        let forge = read_parameters("a cat\nSteps: 20, Sampler: Euler, CFG scale: 1, Distilled CFG Scale: 2.5, Seed: 7, Size: 896x1152");
        assert_eq!((&forge["cfg"], &forge["guidance"]), (&json!(1.0), &json!(2.5)));
        assert!(!found.contains_key("guidance"));
    }

    #[test]
    fn a_description_leaves_out_what_is_not_there() {
        let params = json!({"prompt": "p", "steps": 20, "cfg": 5.0, "seed": 1, "sampler": "", "clipSkip": 0});
        assert_eq!(describe(params.as_object().unwrap(), (8, 9)), "p\nSteps: 20, CFG scale: 5.0, Seed: 1, Size: 8x9");
        let params = json!({"prompt": "p", "steps": 20, "cfg": 1.0, "guidance": 3.5, "seed": 1});
        assert_eq!(describe(params.as_object().unwrap(), (8, 9)), "p\nSteps: 20, CFG scale: 1.0, Distilled CFG Scale: 3.5, Seed: 1, Size: 8x9");
    }

    /// [GEN-255] What was made on a merge not saved, and from a variation of a variation, as library.py `describe` has it.
    #[test]
    fn a_merge_and_the_variations_before_are_written() {
        let params = |more: Value| {
            let mut params = json!({"prompt": "p", "steps": 20, "seed": 1}).as_object().cloned().unwrap();
            params.extend(more.as_object().unwrap().clone());
            describe(&params, (8, 9))
        };
        let recipe = json!({"a": "x/one.safetensors", "b": "two.ckpt", "c": "", "method": "sum", "ratio": 0.3, "blocks": {"IN00": 0.1}, "clip": 0.5, "loras": [{"name": "soft", "weight": 0.8}]});
        assert_eq!(params(json!({"model": "one", "merge": recipe})),
                   "p\nSteps: 20, Seed: 1, Size: 8x9, Model: one, Merge: \"one 70% + two 30%; By blocks; Text encoder: 50%; LoRAs baked in: soft 0.8\"");
        assert_eq!(params(json!({"starts": [[0.2, 7], [0.1, 8]]})), "p\nSteps: 20, Seed: 1, Size: 8x9, Variations before: 7 at 0.2; 8 at 0.1");
    }

    /// [GEN-231] The noise of the A1111 family and a variation are written in its keys, as the engine writes them.
    #[test]
    fn the_noise_is_written() {
        let line = |more: Value| {
            let mut params = json!({"prompt": "p", "steps": 20, "seed": 1});
            params.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            describe(params.as_object().unwrap(), (8, 9))
        };
        assert_eq!(line(json!({"variation": 0.2, "subseed": 99, "sampling": {"a1111noise": {"source": "CPU", "ensd": 5}}})),
                   "p\nSteps: 20, Seed: 1, Size: 8x9, Variation seed: 99, Variation seed strength: 0.2, ENSD: 5, RNG: CPU");
        assert_eq!(line(json!({"sampling": {"a1111noise": {"source": "GPU", "ensd": 0}}})), "p\nSteps: 20, Seed: 1, Size: 8x9, RNG: GPU");
        assert_eq!(line(json!({"subseed": 99, "sampling": {}})), "p\nSteps: 20, Seed: 1, Size: 8x9");
    }
}
