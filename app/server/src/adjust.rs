//! Adjust's stack checked, as `nyxdiffusion/adjust.py` checks it (`clean_stack`,
//! `without_brushes`): every step and part with all its settings, or the sentence the page
//! shows. Only the checking: the pictures are changed by the engine. tests/test_adjust_rust.py
//! holds this to the engine's answers on many generated stacks.

use std::sync::{OnceLock, RwLock};

use base64::Engine;
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::py;

pub const VERSION: i64 = 1;
const MAX_STEPS: usize = 32;
const MAX_PARTS: usize = 8;
pub const MAX_NAME: usize = 40;
const MAP_BYTES: usize = 512 * 1024;
const MAP_SIDE: u32 = 1024;
const LUT_NAME: usize = 80;
const CHANNELS: [&str; 4] = ["all", "r", "g", "b"];
const HSL_NAMES: [&str; 8] = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"];
const HSL_FIELDS: [&str; 3] = ["hue", "saturation", "lightness"];
const LEVEL_FIELDS: [&str; 5] = ["black", "gamma", "white", "out_black", "out_white"];
const MASK_KINDS: [&str; 4] = ["brush", "gradient", "luminance", "depth"];
const MAX_STOPS: usize = 5;
const PART_FIELDS: [&str; 8] = ["brightness", "contrast", "temperature", "tint", "saturation", "clarity", "sharpen", "fine_detail"];

/// A stack that cannot be used: the sentence the page shows.
#[derive(Debug, Clone, PartialEq)]
pub struct Refused(pub String);

type Checked<T> = Result<T, Refused>;

fn refuse<T>(text: impl Into<String>) -> Checked<T> {
    Err(Refused(text.into()))
}

fn span(value: f64) -> String {
    let text = py::g(value.abs());
    if value < 0.0 {
        format!("\u{2212}{text}")
    } else {
        text
    }
}

/// A number of JSON that is no bool: its value.
fn number_of(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64(),
        _ => None,
    }
}

/// `_number`: a setting in its range, a whole number or a float; the default when left out.
#[allow(clippy::too_many_arguments)]
fn number(given: &Map<String, Value>, key: &str, label: &str, low: f64, high: f64, default: Value, whole: bool, words: Option<&str>) -> Checked<Value> {
    let Some(value) = given.get(key) else { return Ok(default) };
    match number_of(value) {
        Some(x) if low <= x && x <= high => {
            if !whole {
                return Ok(json!(x));
            }
            if let Value::Number(n) = value {
                if let Some(exact) = n.as_i64() {
                    return Ok(json!(exact));
                }
            }
            Ok(json!(py::round_whole(x)))
        }
        _ => refuse(format!("{label} is {}.", words.map(str::to_string).unwrap_or_else(|| format!("{} to {}", span(low), span(high))))),
    }
}

fn whole(given: &Map<String, Value>, key: &str, label: &str, low: f64, high: f64, default: i64) -> Checked<Value> {
    number(given, key, label, low, high, json!(default), true, None)
}

fn signed(given: &Map<String, Value>, key: &str, label: &str) -> Checked<Value> {
    whole(given, key, label, -100.0, 100.0, 0)
}

/// A float setting rounded as `round(x, digits)` rounds it.
#[allow(clippy::too_many_arguments)]
fn rounded(given: &Map<String, Value>, key: &str, label: &str, low: f64, high: f64, default: f64, words: &str, digits: usize) -> Checked<Value> {
    let x = number(given, key, label, low, high, json!(default), false, Some(words))?;
    Ok(json!(py::round_to(x.as_f64().unwrap_or(default), digits)))
}

fn only(given: &Map<String, Value>, allowed: &[&str], title: &str) -> Checked<()> {
    match given.keys().find(|key| !allowed.contains(&key.as_str())) {
        Some(key) => refuse(format!("{title} has no setting \"{key}\".")),
        None => Ok(()),
    }
}

fn dict<'a>(value: Option<&'a Value>, what: &str) -> Checked<&'a Map<String, Value>> {
    match value {
        Some(Value::Object(map)) => Ok(map),
        _ => refuse(format!("{what} could not be read.")),
    }
}

/// `given.get(key, {})` as `_dict` takes it: left out is an empty dict.
fn dict_or_empty<'a>(given: &'a Map<String, Value>, key: &str, what: &str, empty: &'a Map<String, Value>) -> Checked<&'a Map<String, Value>> {
    match given.get(key) {
        None => Ok(empty),
        value => dict(value, what),
    }
}

fn object(pairs: Vec<(&str, Value)>) -> Map<String, Value> {
    pairs.into_iter().map(|(key, value)| (key.to_string(), value)).collect()
}

// ------------------------------------------------------------------ the steps

fn denoise(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["luminance", "colour"], "Noise reduction")?;
    Ok(object(vec![
        ("luminance", whole(given, "luminance", "Luminance noise", 0.0, 100.0, 0)?),
        ("colour", whole(given, "colour", "Colour noise", 0.0, 100.0, 0)?),
    ]))
}

fn jpeg(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount"], "JPEG clean-up")?;
    Ok(object(vec![("amount", whole(given, "amount", "JPEG clean-up", 0.0, 100.0, 0)?)]))
}

fn white_balance(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["temperature", "tint"], "White balance")?;
    Ok(object(vec![("temperature", signed(given, "temperature", "Temperature")?), ("tint", signed(given, "tint", "Tint")?)]))
}

fn levels(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["channels"], "Levels")?;
    let empty = Map::new();
    let channels = dict_or_empty(given, "channels", "Levels", &empty)?;
    let mut found = Map::new();
    for (name, level) in channels {
        if !CHANNELS.contains(&name.as_str()) {
            return refuse(format!("Levels has no channel \"{name}\"."));
        }
        let level = dict(Some(level), "Levels")?;
        only(level, &LEVEL_FIELDS, "Levels")?;
        let black = whole(level, "black", "Black", 0.0, 253.0, 0)?;
        let gamma = rounded(level, "gamma", "Gamma", 0.1, 9.99, 1.0, "0.10 to 9.99", 2)?;
        let white = whole(level, "white", "White", 2.0, 255.0, 255)?;
        let out_black = whole(level, "out_black", "Output black", 0.0, 255.0, 0)?;
        let out_white = whole(level, "out_white", "Output white", 0.0, 255.0, 255)?;
        if white.as_i64().unwrap_or(0) - black.as_i64().unwrap_or(0) < 2 {
            return refuse("Black must be at least 2 below white.");
        }
        found.insert(name.clone(), Value::Object(object(vec![("black", black), ("gamma", gamma), ("white", white), ("out_black", out_black), ("out_white", out_white)])));
    }
    Ok(object(vec![("channels", Value::Object(found))]))
}

fn haze(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount"], "Haze")?;
    Ok(object(vec![("amount", signed(given, "amount", "Haze")?)]))
}

fn curve(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["channels"], "Curve")?;
    let empty = Map::new();
    let channels = dict_or_empty(given, "channels", "Curve", &empty)?;
    let mut found = Map::new();
    for (name, points) in channels {
        if !CHANNELS.contains(&name.as_str()) {
            return refuse(format!("Curve has no channel \"{name}\"."));
        }
        let points = match points {
            Value::Array(points) if (2..=16).contains(&points.len()) => points,
            _ => return refuse("A curve has 2 to 16 points."),
        };
        let mut clean: Vec<[f64; 2]> = Vec::new();
        for point in points {
            let pair: Option<Vec<f64>> = match point {
                Value::Array(pair) if pair.len() == 2 => pair.iter().map(|v| number_of(v).filter(|x| (0.0..=255.0).contains(x))).collect(),
                _ => None,
            };
            let Some(pair) = pair else { return refuse("A curve's points are 0 to 255.") };
            clean.push([py::round_to(pair[0], 2), py::round_to(pair[1], 2)]);
        }
        if clean.windows(2).any(|two| two[1][0] <= two[0][0]) {
            return refuse("A curve's points go from left to right.");
        }
        found.insert(name.clone(), json!(clean));
    }
    Ok(object(vec![("channels", Value::Object(found))]))
}

fn capitalised(word: &str) -> String {
    let mut chars = word.chars();
    chars.next().map(|first| first.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase()).unwrap_or_default()
}

fn hsl(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["ranges"], "Colour ranges")?;
    let empty = Map::new();
    let ranges = dict_or_empty(given, "ranges", "Colour ranges", &empty)?;
    let mut found = Map::new();
    for (name, values) in ranges {
        if !HSL_NAMES.contains(&name.as_str()) {
            return refuse(format!("Colour ranges has no range \"{name}\"."));
        }
        let values = dict(Some(values), "Colour ranges")?;
        only(values, &HSL_FIELDS, "Colour ranges")?;
        let mut range = Map::new();
        for field in HSL_FIELDS {
            range.insert(field.into(), signed(values, field, &format!("{} of {}", capitalised(field), capitalised(name)))?);
        }
        found.insert(name.clone(), Value::Object(range));
    }
    Ok(object(vec![("ranges", Value::Object(found))]))
}

fn saturation(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["saturation", "vibrance"], "Saturation")?;
    Ok(object(vec![("saturation", signed(given, "saturation", "Saturation")?), ("vibrance", signed(given, "vibrance", "Vibrance")?)]))
}

fn split_toning(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["shadows", "highlights", "balance"], "Split toning")?;
    let mut found = object(vec![("balance", signed(given, "balance", "Balance")?)]);
    let empty = Map::new();
    for (key, title) in [("shadows", "shadows"), ("highlights", "highlights")] {
        let tone = dict_or_empty(given, key, "Split toning", &empty)?;
        only(tone, &["hue", "amount"], "Split toning")?;
        found.insert(
            key.into(),
            Value::Object(object(vec![
                ("hue", whole(tone, "hue", &format!("The hue of {title}"), 0.0, 359.0, 0)?),
                ("amount", whole(tone, "amount", &format!("The amount of {title}"), 0.0, 100.0, 0)?),
            ])),
        );
    }
    Ok(found)
}

fn colour_match(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["name", "mean", "spread", "amount", "tone"], "Colours like a picture")?;
    let name = match given.get("name") {
        None => json!(""),
        Some(value @ Value::String(text)) if text.chars().count() <= MAX_NAME * 2 => value.clone(),
        _ => return refuse("The name of the picture whose colours are taken is too long."),
    };
    let mut found = object(vec![("name", name)]);
    let unread = || refuse("The colours of the other picture could not be read.");
    for (key, ranges, usual) in [
        ("mean", [(0.0, 100.0), (-128.0, 128.0), (-128.0, 128.0)], [50.0, 0.0, 0.0]),
        ("spread", [(0.5, 100.0); 3], [20.0, 10.0, 10.0]),
    ] {
        let values = match given.get(key) {
            None | Some(Value::Null) => usual.iter().map(|x| json!(x)).collect::<Vec<_>>(),
            Some(Value::Array(values)) if values.len() == 3 => values.clone(),
            _ => return unread(),
        };
        let mut kept = Vec::new();
        for (value, (low, high)) in values.iter().zip(ranges) {
            match number_of(value) {
                Some(x) if low <= x && x <= high => kept.push(json!(x)),
                _ => return unread(),
            }
        }
        found.insert(key.into(), Value::Array(kept));
    }
    found.insert("amount".into(), whole(given, "amount", "How much of its colour", 0.0, 100.0, 100)?);
    found.insert("tone".into(), whole(given, "tone", "How much of its light", 0.0, 100.0, 0)?);
    Ok(found)
}

/// A colour written as #rrggbb, lowercased.
fn hex_colour(value: &Value) -> Option<String> {
    match value {
        Value::String(text) if text.len() == 7 && text.starts_with('#') && text[1..].chars().all(|c| c.is_ascii_hexdigit()) => Some(text.to_ascii_lowercase()),
        _ => None,
    }
}

fn gradient_map(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount", "stops"], "Gradient map")?;
    let amount = whole(given, "amount", "Gradient map", 0.0, 100.0, 0)?;
    let stops = match given.get("stops") {
        None => vec![json!([0, "#000000"]), json!([100, "#ffffff"])],
        Some(Value::Array(stops)) if (2..=MAX_STOPS).contains(&stops.len()) => {
            let mut clean = Vec::new();
            let mut last = 0;
            for stop in stops {
                let Value::Array(pair) = stop else { return refuse("A gradient map's colour could not be read.") };
                if pair.len() != 2 {
                    return refuse("A gradient map's colour could not be read.");
                }
                let at = whole(&object(vec![("at", pair[0].clone())]), "at", "The place of a colour", 0.0, 100.0, 0)?;
                let Some(colour) = hex_colour(&pair[1]) else { return refuse("A gradient map's colours are written as #rrggbb.") };
                let at_whole = at.as_i64().unwrap_or(0);
                if at_whole < last {
                    return refuse("A gradient map's colours go from left to right.");
                }
                last = at_whole;
                clean.push(json!([at, colour]));
            }
            clean
        }
        _ => return refuse(format!("A gradient map has 2 to {MAX_STOPS} colours.")),
    };
    Ok(object(vec![("amount", amount), ("stops", Value::Array(stops))]))
}

/// One of a few words, or `start` when it is left out.
fn word_of(given: &Map<String, Value>, key: &str, words: &[&str], start: &str, sorry: &str) -> Checked<Value> {
    match given.get(key) {
        None => Ok(json!(start)),
        Some(Value::String(text)) if words.contains(&text.as_str()) => Ok(json!(text)),
        _ => refuse(sorry),
    }
}

fn halftone(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount", "mode", "shape", "size", "angle"], "Halftone")?;
    let amount = whole(given, "amount", "Halftone", 0.0, 100.0, 0)?;
    let mode = word_of(given, "mode", &["mono", "colour"], "mono", "Halftone is in black or in print colours.")?;
    let shape = word_of(given, "shape", &["dot", "line"], "dot", "Halftone is made of dots or of lines.")?;
    let size = whole(given, "size", "Cell size", 2.0, 40.0, 8)?;
    let angle = whole(given, "angle", "Angle", 0.0, 90.0, 45)?;
    Ok(object(vec![("amount", amount), ("mode", mode), ("shape", shape), ("size", size), ("angle", angle)]))
}

fn line_art(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount", "detail", "width", "clean", "tones", "size"], "Line art")?;
    Ok(object(vec![
        ("amount", whole(given, "amount", "Line art", 0.0, 100.0, 0)?),
        ("detail", whole(given, "detail", "Detail", 0.0, 100.0, 50)?),
        ("width", whole(given, "width", "Line width", 1.0, 5.0, 1)?),
        ("clean", whole(given, "clean", "Clean-up", 0.0, 100.0, 10)?),
        ("tones", whole(given, "tones", "Tones", 0.0, 3.0, 0)?),
        ("size", whole(given, "size", "Tone cell size", 2.0, 40.0, 6)?),
    ]))
}

fn lut_id() -> &'static Regex {
    static ID: OnceLock<Regex> = OnceLock::new();
    ID.get_or_init(|| Regex::new(r"^[0-9a-f]{16}$").expect("a fixed pattern"))
}

fn lut(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["lut", "name", "strength"], "LUT")?;
    let lut = given.get("lut").cloned().unwrap_or(json!(""));
    let name = given.get("name").cloned().unwrap_or(json!(""));
    let lut_ok = match &lut {
        Value::String(text) => text.is_empty() || py::matches(lut_id(), text),
        _ => false,
    };
    let name_ok = matches!(&name, Value::String(text) if text.chars().count() <= LUT_NAME);
    if !lut_ok || !name_ok {
        return refuse("The LUT could not be read.");
    }
    Ok(object(vec![("lut", lut), ("name", name), ("strength", whole(given, "strength", "LUT strength", 0.0, 100.0, 100)?)]))
}

fn clarity(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount"], "Clarity")?;
    Ok(object(vec![("amount", signed(given, "amount", "Clarity")?)]))
}

fn sharpen(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount", "radius", "edges"], "Sharpen")?;
    Ok(object(vec![
        ("amount", whole(given, "amount", "Sharpen", 0.0, 150.0, 0)?),
        ("radius", rounded(given, "radius", "Radius", 0.5, 3.0, 1.0, "0.5 to 3.0", 2)?),
        ("edges", whole(given, "edges", "Edges only", 0.0, 100.0, 0)?),
    ]))
}

fn fine_detail(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount"], "Fine detail")?;
    Ok(object(vec![("amount", signed(given, "amount", "Fine detail")?)]))
}

/// A point of the picture, or `start` when it is left out.
fn point_or(given: &Map<String, Value>, key: &str, what: &str, start: [f64; 2]) -> Checked<Value> {
    match given.get(key) {
        None => Ok(json!(start)),
        found => point(found, what),
    }
}

fn depth_of_field(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount", "source", "focus", "zone", "near", "from", "to"], "Depth of field")?;
    let source = match given.get("source") {
        None => "depth".to_string(),
        Some(Value::String(text)) if text == "depth" || text == "gradient" => text.clone(),
        _ => return refuse("Depth of field works by the depth or by a gradient."),
    };
    let near = match given.get("near") {
        None => false,
        Some(Value::Bool(on)) => *on,
        _ => return refuse("Near blur: on or off."),
    };
    let start = point_or(given, "from", "The gradient's start", [0.5, 1.0])?;
    let end = point_or(given, "to", "The gradient's end", [0.5, 0.0])?;
    if start == end {
        return refuse("Draw a longer gradient.");
    }
    Ok(object(vec![
        ("amount", whole(given, "amount", "Blur", 0.0, 100.0, 0)?),
        ("source", json!(source)),
        ("focus", point_or(given, "focus", "The focus", [0.5, 0.5])?),
        ("zone", whole(given, "zone", "Sharp zone", 0.0, 100.0, 20)?),
        ("near", json!(near)),
        ("from", start),
        ("to", end),
    ]))
}

fn bloom(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount", "threshold", "spread"], "Bloom")?;
    Ok(object(vec![
        ("amount", whole(given, "amount", "Bloom", 0.0, 100.0, 0)?),
        ("threshold", whole(given, "threshold", "From", 50.0, 100.0, 80)?),
        ("spread", whole(given, "spread", "Spread", 1.0, 100.0, 40)?),
    ]))
}

fn glow(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["strength", "reach", "hue", "colour", "x", "y"], "Glow from a point")?;
    let mut found = object(vec![
        ("strength", whole(given, "strength", "Glow strength", 0.0, 100.0, 0)?),
        ("reach", whole(given, "reach", "Reach", 1.0, 100.0, 50)?),
        ("hue", whole(given, "hue", "The glow's hue", 0.0, 359.0, 36)?),
        ("colour", whole(given, "colour", "The glow's colour", 0.0, 100.0, 60)?),
    ]);
    for (key, start) in [("x", 0.5), ("y", 0.25)] {
        found.insert(key.into(), rounded(given, key, "The glow's point", 0.0, 1.0, start, "0 to 1 across and down", 4)?);
    }
    Ok(found)
}

fn vignette(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount", "midpoint", "roundness", "feather"], "Vignette")?;
    Ok(object(vec![
        ("amount", signed(given, "amount", "Vignette")?),
        ("midpoint", whole(given, "midpoint", "Midpoint", 0.0, 100.0, 50)?),
        ("roundness", signed(given, "roundness", "Roundness")?),
        ("feather", whole(given, "feather", "Feather", 0.0, 100.0, 50)?),
    ]))
}

fn aberration(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount"], "Chromatic aberration")?;
    Ok(object(vec![("amount", signed(given, "amount", "Chromatic aberration")?)]))
}

fn grain(given: &Map<String, Value>) -> Checked<Map<String, Value>> {
    only(given, &["amount", "size", "colour"], "Grain")?;
    Ok(object(vec![
        ("amount", whole(given, "amount", "Grain", 0.0, 100.0, 0)?),
        ("size", rounded(given, "size", "Size", 0.5, 3.0, 1.0, "0.5 to 3.0", 2)?),
        ("colour", whole(given, "colour", "Colour", 0.0, 100.0, 0)?),
    ]))
}

type Cleaner = fn(&Map<String, Value>) -> Checked<Map<String, Value>>;

/// The steps by name: (title, cleaner).
fn op(name: &str) -> Option<(&'static str, Cleaner)> {
    Some(match name {
        "denoise" => ("Noise reduction", denoise as Cleaner),
        "jpeg" => ("JPEG clean-up", jpeg),
        "white_balance" => ("White balance", white_balance),
        "levels" => ("Levels", levels),
        "haze" => ("Haze", haze),
        "curve" => ("Curve", curve),
        "hsl" => ("Colour ranges", hsl),
        "saturation" => ("Saturation", saturation),
        "split_toning" => ("Split toning", split_toning),
        "colour_match" => ("Colours like a picture", colour_match),
        "gradient_map" => ("Gradient map", gradient_map),
        "lut" => ("LUT", lut),
        "clarity" => ("Clarity", clarity),
        "sharpen" => ("Sharpen", sharpen),
        "fine_detail" => ("Fine detail", fine_detail),
        "depth_of_field" => ("Depth of field", depth_of_field),
        "bloom" => ("Bloom", bloom),
        "glow" => ("Glow from a point", glow),
        "vignette" => ("Vignette", vignette),
        "line_art" => ("Line art", line_art),
        "halftone" => ("Halftone", halftone),
        "aberration" => ("Chromatic aberration", aberration),
        "grain" => ("Grain", grain),
        _ => return None,
    })
}

// ------------------------------------------------------------------ steps of add-ons

/// The op of a step of an add-on: `addon:<id>:<name>` (`ADDED_PREFIX` in adjust.py).
pub const ADDED_PREFIX: &str = "addon:";

/// A setting of an add-on's step, as `addons.read_settings` reads it.
#[derive(Debug, Clone, PartialEq)]
pub enum Setting {
    Flag(bool),
    Choice(String, Vec<String>),
    Number { default: Value, low: f64, high: f64, whole: bool },
}

/// A step of Adjust from an add-on that is on and trusted (`set_added` in adjust.py): its op,
/// its label and its settings with their labels, in the order its file gives them.
#[derive(Debug, Clone, PartialEq)]
pub struct AddedStep {
    pub op: String,
    pub label: String,
    pub settings: Vec<(String, String, Setting)>,
}

impl AddedStep {
    fn default_of(setting: &Setting) -> Value {
        match setting {
            Setting::Flag(on) => json!(on),
            Setting::Choice(default, _) => json!(default),
            Setting::Number { default, .. } => default.clone(),
        }
    }

    /// `_clean_added`: the step's settings checked and filled.
    fn clean(&self, given: &Map<String, Value>) -> Checked<Map<String, Value>> {
        let keys: Vec<&str> = self.settings.iter().map(|(key, _, _)| key.as_str()).collect();
        only(given, &keys, &self.label)?;
        let mut out = Map::new();
        for (key, label, setting) in &self.settings {
            let value = match (setting, given.get(key)) {
                (_, None) => AddedStep::default_of(setting),
                (Setting::Flag(_), Some(Value::Bool(on))) => json!(on),
                (Setting::Flag(_), Some(_)) => return refuse(format!("{label} is on or off.")),
                (Setting::Choice(_, choices), Some(value)) => match value.as_str().filter(|one| choices.iter().any(|choice| choice == one)) {
                    Some(one) => json!(one),
                    None => return refuse(format!("{label} is one of {}.", choices.join(", "))),
                },
                (Setting::Number { default, low, high, whole }, Some(_)) => number(given, key, label, *low, *high, default.clone(), *whole, None)?,
            };
            out.insert(key.clone(), value);
        }
        Ok(out)
    }

    /// At its defaults a step of an add-on changes nothing.
    pub fn neutral(&self, step: &Value) -> bool {
        self.settings.iter().all(|(key, _, setting)| {
            let (given, default) = (step.get(key), AddedStep::default_of(setting));
            match (given.and_then(Value::as_f64), default.as_f64()) {
                (Some(a), Some(b)) => a == b,
                _ => given == Some(&default),
            }
        })
    }
}

fn added_steps() -> &'static RwLock<Vec<AddedStep>> {
    static ADDED: OnceLock<RwLock<Vec<AddedStep>>> = OnceLock::new();
    ADDED.get_or_init(|| RwLock::new(Vec::new()))
}

/// The steps of the add-ons that are on and trusted; those set before go.
pub fn set_added(steps: Vec<AddedStep>) {
    *added_steps().write().unwrap_or_else(|poisoned| poisoned.into_inner()) = steps;
}

/// The step of an add-on of this op, when it is here.
pub fn added(op: &str) -> Option<AddedStep> {
    added_steps().read().unwrap_or_else(|poisoned| poisoned.into_inner()).iter().find(|step| step.op == op).cloned()
}

// ------------------------------------------------------------------ the parts

/// `read_map`: a brush map is empty, or a PNG of at most MAP_SIDE a side in base64.
fn read_map(text: Option<&Value>) -> Checked<()> {
    let sorry = || refuse("The painted mask could not be read: paint it again.");
    let text = match text {
        None | Some(Value::Null) => return Ok(()),
        Some(Value::String(text)) if text.is_empty() => return Ok(()),
        Some(Value::String(text)) => text,
        _ => return sorry(),
    };
    let encoded = text.split_once(',').map_or(text.as_str(), |(_, rest)| rest);
    let Some(data) = strict_base64(encoded) else { return sorry() };
    if data.len() > MAP_BYTES {
        return sorry();
    }
    if readable_png(&data) {
        Ok(())
    } else {
        sorry()
    }
}

/// `base64.b64decode(text, validate=True)`.
pub(crate) fn strict_base64(text: &str) -> Option<Vec<u8>> {
    let engine = base64::engine::GeneralPurpose::new(
        &base64::alphabet::STANDARD,
        base64::engine::GeneralPurposeConfig::new()
            .with_decode_allow_trailing_bits(true)
            .with_decode_padding_mode(base64::engine::DecodePaddingMode::RequireCanonical),
    );
    engine.decode(text.as_bytes()).ok()
}

/// Whether Pillow opens these bytes as a PNG: the signature, then whole chunks with right
/// checksums up to the picture's data.
pub(crate) fn png_opens(data: &[u8]) -> bool {
    if !data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return false;
    }
    let mut at = 8;
    loop {
        let Some(head) = data.get(at..at + 8) else { return false };
        let length = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let kind = &head[4..8];
        if kind == b"IDAT" {
            return true;
        }
        let Some(body) = data.get(at + 4..at + 8 + length) else { return false };
        let Some(sum) = data.get(at + 8 + length..at + 12 + length) else { return false };
        if crc32fast::hash(body) != u32::from_be_bytes([sum[0], sum[1], sum[2], sum[3]]) {
            return false;
        }
        if kind == b"IEND" {
            return false;
        }
        at += 12 + length;
    }
}

/// Whether Pillow opens these bytes as a PNG of at most MAP_SIDE a side and reads all its
/// rows. Pillow checks the chunks before the picture's data (their checksums too), then reads
/// rows until it has them all: what comes after them (the data's own checksums, the end
/// chunk) is never looked at.
fn readable_png(data: &[u8]) -> bool {
    if !png_opens(data) {
        return false;
    }
    let mut decoder = png::Decoder::new(std::io::Cursor::new(data));
    decoder.ignore_checksums(true);
    let Ok(mut reader) = decoder.read_info() else { return false };
    let info = reader.info();
    let (height, interlaced) = (info.height, info.interlaced);
    if info.width.max(info.height) > MAP_SIDE {
        return false;
    }
    if interlaced {
        let mut buffer = vec![0; reader.output_buffer_size()];
        return reader.next_frame(&mut buffer).is_ok();
    }
    let mut rows = 0;
    while let Ok(Some(_)) = reader.next_row() {
        rows += 1;
        if rows == height {
            return true;
        }
    }
    false
}

fn point(value: Option<&Value>, what: &str) -> Checked<Value> {
    let pair: Option<Vec<f64>> = match value {
        Some(Value::Array(pair)) if pair.len() == 2 => pair.iter().map(|v| number_of(v).filter(|x| (0.0..=1.0).contains(x))).collect(),
        _ => None,
    };
    match pair {
        Some(pair) => Ok(json!([py::round_to(pair[0], 4), py::round_to(pair[1], 4)])),
        None => refuse(format!("{what} is a point of the picture, 0 to 1 across and down.")),
    }
}

fn mask(given: Option<&Value>) -> Checked<Map<String, Value>> {
    let mask = dict(given, "A part's mask")?;
    let kind = mask.get("kind");
    let kind = match kind {
        Some(Value::String(text)) if MASK_KINDS.contains(&text.as_str()) => text.clone(),
        other => return refuse(format!("A part has no mask called \"{}\".", py::py_str(other.unwrap_or(&Value::Null)))),
    };
    let invert = match mask.get("invert") {
        None => false,
        Some(Value::Bool(on)) => *on,
        _ => return refuse("A mask's Invert is on or off."),
    };
    if kind == "brush" {
        only(mask, &["kind", "invert", "map"], "A brush mask")?;
        read_map(mask.get("map"))?;
        let map = match mask.get("map") {
            Some(Value::String(text)) => text.clone(),
            _ => String::new(),
        };
        return Ok(object(vec![("kind", json!(kind)), ("invert", json!(invert)), ("map", json!(map))]));
    }
    if kind == "gradient" {
        only(mask, &["kind", "invert", "from", "to"], "A gradient mask")?;
        let start = point(mask.get("from"), "The gradient's start")?;
        let end = point(mask.get("to"), "The gradient's end")?;
        if start == end {
            return refuse("Draw a longer gradient.");
        }
        return Ok(object(vec![("kind", json!(kind)), ("invert", json!(invert)), ("from", start), ("to", end)]));
    }
    let (title, start, stop) = if kind == "depth" { ("A depth mask", 50, 100) } else { ("A brightness mask", 0, 35) };
    only(mask, &["kind", "invert", "from", "to", "soft"], title)?;
    let from = whole(mask, "from", "From", 0.0, 100.0, start)?;
    let to = whole(mask, "to", "To", 0.0, 100.0, stop)?;
    let soft = whole(mask, "soft", "Soft", 0.0, 50.0, 10)?;
    if from.as_i64() >= to.as_i64() {
        return refuse("From must be below To.");
    }
    Ok(object(vec![("kind", json!(kind)), ("invert", json!(invert)), ("from", from), ("to", to), ("soft", soft)]))
}

fn part(given: &Value) -> Checked<Value> {
    let part = dict(Some(given), "A part")?;
    only(part, &["name", "on", "mask", "adjust"], "A part")?;
    let name = match part.get("name") {
        Some(Value::String(text)) if (1..=MAX_NAME).contains(&py::strip(text).chars().count()) => py::strip(text).to_string(),
        _ => return refuse(format!("A part's name is 1 to {MAX_NAME} characters.")),
    };
    let on = match part.get("on") {
        None => true,
        Some(Value::Bool(on)) => *on,
        _ => return refuse("A part is on or off."),
    };
    let empty = Map::new();
    let sliders_given = dict_or_empty(part, "adjust", "A part's sliders", &empty)?;
    only(sliders_given, &PART_FIELDS, "A part")?;
    let labels = [
        ("brightness", "Brightness"),
        ("contrast", "Contrast"),
        ("temperature", "Temperature"),
        ("tint", "Tint"),
        ("saturation", "Saturation"),
        ("clarity", "Clarity"),
        ("fine_detail", "Fine detail"),
    ];
    let mut sliders = Map::new();
    for (field, label) in labels {
        sliders.insert(field.into(), signed(sliders_given, field, label)?);
    }
    sliders.insert("sharpen".into(), whole(sliders_given, "sharpen", "Sharpen", 0.0, 100.0, 0)?);
    let mask = mask(part.get("mask"))?;
    Ok(Value::Object(object(vec![("name", json!(name)), ("on", json!(on)), ("mask", Value::Object(mask)), ("adjust", Value::Object(sliders))])))
}

// ------------------------------------------------------------------ the stack

/// `_could_be_added`: whether a step whose add-on is not here could be one: its op, and at most
/// 16 settings, each a number, a choice or on and off.
fn could_be_added(op: &str, step: &Map<String, Value>) -> bool {
    static OP: OnceLock<regex::Regex> = OnceLock::new();
    OP.get_or_init(|| regex::Regex::new(r"^addon:[a-z0-9][a-z0-9-]{1,62}:[a-z0-9][a-z0-9-]{0,39}$").expect("a fixed pattern")).is_match(op)
        && step.get("on").is_none_or(Value::is_boolean)
        && step.keys().filter(|key| *key != "op" && *key != "on").count() <= 16
        && step.iter().filter(|(key, _)| *key != "op").all(|(key, value)| {
            key.chars().count() <= 41
                && match value {
                    Value::String(text) => text.chars().count() <= 60,
                    Value::Bool(_) | Value::Number(_) => true,
                    _ => false,
                }
        })
}

/// The stack checked and filled: every step with all its settings. A step of an add-on that is
/// not here is taken out.
pub fn clean_stack(given: Option<&Value>) -> Checked<Value> {
    checked_stack(given, false)
}

/// `clean_stack` for a stack that is kept in a file (a look, a recipe): a step of an add-on that
/// is not here stays in it as it is, and works again when its add-on is back. Never for drawing.
pub fn keep_stack(given: Option<&Value>) -> Checked<Value> {
    checked_stack(given, true)
}

fn checked_stack(given: Option<&Value>, keep: bool) -> Checked<Value> {
    let stack = dict(given, "The changes")?;
    match stack.get("v") {
        None => {}
        Some(Value::Number(n)) if n.is_i64() || n.is_u64() => {
            if n.as_i64().is_none_or(|v| v > VERSION) {
                return refuse("This preset was made by a newer NyxDiffusion.");
            }
        }
        Some(_) => return refuse("The changes could not be read."),
    }
    if let Some(key) = stack.keys().find(|key| !["v", "steps", "parts"].contains(&key.as_str())) {
        return refuse(format!("The changes have no part called \"{key}\"."));
    }
    let no_list = Vec::new();
    let steps = match stack.get("steps") {
        None => &no_list,
        Some(Value::Array(steps)) => steps,
        Some(_) => return refuse("The changes could not be read."),
    };
    let parts = match stack.get("parts") {
        None => &no_list,
        Some(Value::Array(parts)) => parts,
        Some(_) => return refuse("The changes could not be read."),
    };
    if steps.len() > MAX_STEPS {
        return refuse(format!("There are at most {MAX_STEPS} steps."));
    }
    if parts.len() > MAX_PARTS {
        return refuse(format!("Up to {MAX_PARTS} parts."));
    }
    let mut seen: Vec<String> = Vec::new();
    let mut clean_steps = Vec::new();
    let mut added_found = Vec::new(); // after every step of Adjust's own, in their order
    for step in steps {
        let step = dict(Some(step), "A step")?;
        let name = step.get("op");
        if let Some(Value::String(text)) = name.filter(|name| name.as_str().is_some_and(|text| text.starts_with(ADDED_PREFIX))) {
            let Some(step_of) = added(text) else {
                // Its add-on is not here: the rest still holds.
                if keep && !seen.contains(text) && could_be_added(text, step) {
                    seen.push(text.clone());
                    added_found.push(Value::Object(step.clone()));
                }
                continue;
            };
            if seen.contains(text) {
                return refuse(format!("{} is there twice.", step_of.label));
            }
            seen.push(text.clone());
            let on = match step.get("on") {
                None => true,
                Some(Value::Bool(on)) => *on,
                _ => return refuse("A step is on or off."),
            };
            let settings: Map<String, Value> = step.iter().filter(|(key, _)| *key != "op" && *key != "on").map(|(key, value)| (key.clone(), value.clone())).collect();
            let mut clean = step_of.clean(&settings)?;
            clean.insert("op".into(), json!(text));
            clean.insert("on".into(), json!(on));
            added_found.push(Value::Object(clean));
            continue;
        }
        let found = match name {
            Some(Value::String(text)) => op(text).map(|found| (text.clone(), found)),
            _ => None,
        };
        let Some((name, (title, cleaner))) = found else {
            return refuse(format!("Adjust has no step called \"{}\".", py::py_str(name.unwrap_or(&Value::Null))));
        };
        if seen.contains(&name) {
            return refuse(format!("{title} is there twice."));
        }
        seen.push(name.clone());
        let on = match step.get("on") {
            None => true,
            Some(Value::Bool(on)) => *on,
            _ => return refuse("A step is on or off."),
        };
        let settings: Map<String, Value> = step.iter().filter(|(key, _)| *key != "op" && *key != "on").map(|(key, value)| (key.clone(), value.clone())).collect();
        let mut clean = cleaner(&settings)?;
        clean.insert("op".into(), json!(name));
        clean.insert("on".into(), json!(on));
        clean_steps.push(Value::Object(clean));
    }
    clean_steps.extend(added_found);
    let parts: Vec<Value> = parts.iter().map(part).collect::<Checked<_>>()?;
    Ok(json!({"v": VERSION, "steps": clean_steps, "parts": parts}))
}

/// The stack with its brush parts taken out: their masks are of one picture.
pub fn without_brushes(stack: &Value) -> Value {
    let mut stack = stack.clone();
    if let Some(Value::Array(parts)) = stack.get_mut("parts") {
        parts.retain(|part| part.get("mask").and_then(|mask| mask.get("kind")) != Some(&json!("brush")));
    }
    stack
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stack_is_checked() {
        let clean = clean_stack(Some(&json!({"steps": [{"op": "grain", "size": 1.005}, {"op": "levels", "channels": {"r": {"gamma": 2.675}}}]}))).unwrap();
        assert_eq!(clean["steps"][0], json!({"amount": 0, "size": 1.0, "colour": 0, "op": "grain", "on": true}));
        assert_eq!(clean["steps"][1]["channels"]["r"]["gamma"], json!(2.67));
        assert_eq!(clean_stack(Some(&json!({"v": 2}))), Err(Refused("This preset was made by a newer NyxDiffusion.".into())));
        assert_eq!(clean_stack(Some(&json!({"steps": [{"op": null}]}))), Err(Refused("Adjust has no step called \"None\".".into())));
        assert_eq!(clean_stack(Some(&json!({"steps": [{"op": "clarity", "amount": 101}]}))), Err(Refused("Clarity is \u{2212}100 to 100.".into())));
    }

    /// The step itself; clean_stack with the registry is held to the engine by
    /// tests/test_adjust_addons_rust.py (the registry is one for the process, shared by tests).
    #[test]
    fn a_step_of_an_addon_checks_its_settings() {
        let step = AddedStep {
            op: "addon:unit-test:tone".into(),
            label: "Tone".into(),
            settings: vec![("amount".into(), "Amount".into(), Setting::Number { default: json!(0), low: 0.0, high: 10.0, whole: true }),
                           ("soft".into(), "Soft".into(), Setting::Flag(false)),
                           ("mode".into(), "Mode".into(), Setting::Choice("a".into(), vec!["a".into(), "b".into()]))],
        };
        let given = |value: Value| value.as_object().unwrap().clone();
        assert_eq!(Value::Object(step.clean(&given(json!({"amount": 2.6}))).unwrap()), json!({"amount": 3, "soft": false, "mode": "a"}));
        assert!(step.neutral(&json!({"amount": 0, "soft": false, "mode": "a"})));
        assert!(!step.neutral(&json!({"amount": 0, "soft": true, "mode": "a"})));
        assert_eq!(step.clean(&given(json!({"amount": 11}))), Err(Refused("Amount is 0 to 10.".into())));
        assert_eq!(step.clean(&given(json!({"soft": 1}))), Err(Refused("Soft is on or off.".into())));
        assert_eq!(step.clean(&given(json!({"mode": "c"}))), Err(Refused("Mode is one of a, b.".into())));
        assert_eq!(step.clean(&given(json!({"x": 1}))), Err(Refused("Tone has no setting \"x\".".into())));
    }
}
