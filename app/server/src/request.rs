//! A request checked as the engine checks it (`Works.clean` and `Works.clean_finish` in
//! nyxdiffusion/web.py, with what they call: cards, references, controls, regions, sampling,
//! merging and detail): every value usable, against the host's facts (host.rs).
//!
//! What a request holds of the host (its lists, what it can do) comes from the facts; which
//! cards and reference cards exist is asked of the caller. tests/test_request_rust.py holds
//! the answers to the engine's for many requests at once, through nyxd-check.

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use crate::py;

pub(crate) const MAX_TEXT: usize = 20000;
const MIX_LIMITS: (f64, f64) = (0.05, 0.95);
const SWITCH_LIMITS: (f64, f64) = (0.1, 0.9);
/// (key, lowest, highest); whole numbers but "cfg".
const LIMITS: [(&str, f64, f64); 8] = [
    ("width", 256.0, 2048.0),
    ("height", 256.0, 2048.0),
    ("steps", 1.0, 150.0),
    ("cfg", 1.0, 30.0),
    ("seed", -1.0, u64::MAX as f64),
    ("count", 1.0, 64.0),
    ("clipSkip", 0.0, 12.0),
    ("batch", 1.0, 8.0),
];
/// web.SHIFT_LIMITS, web.GUIDANCE_LIMITS and web.PREDICTIONS: how the model is sampled, set beside the CFG.
const SHIFT_LIMITS: (f64, f64) = (0.01, 20.0);
const GUIDANCE_LIMITS: (f64, f64) = (0.1, 30.0);
const PREDICTIONS: [&str; 3] = ["eps", "v", "vz"];
const FINISH_LIMITS: [(&str, f64, f64); 2] = [("scale", 1.0, 4.0), ("denoise", 0.05, 1.0)];
const FINISH_OWN: [&str; 3] = ["upscaler", "scale", "denoise"];

const MAX_CARDS: usize = 200;
const MAX_REFS: usize = 3;
const REF_WEIGHT: (f64, f64) = (0.1, 2.0);
const REF_START_MOST: f64 = 0.9;

const CONTROL_TYPES: [&str; 12] = ["pose", "lines", "edges", "softedge", "scribble", "depth", "normal", "segmentation", "tile", "recolor", "inpaint", "qr"];
const MAX_CONTROLS: usize = 4;
const NO_PREPROCESSOR: &str = "none";

const MOST_REGIONS: usize = 4;
const MAX_WORDS: usize = 4000;
const MOST_REGION_CARDS: usize = 20;
const LAYOUTS: [&str; 3] = ["bands", "grid", "paint"];
const MAP_SIDE: u32 = 2048;
const MAP_BYTES: usize = 512 * 1024;
const LEAST_PAINTED: f64 = 0.005;
const GRID_LIMITS: (f64, f64) = (0.1, 0.9);

const METHODS: [&str; 2] = ["sum", "difference"];
const MOST_LORAS: usize = 8;
const LORA_WEIGHT: (f64, f64) = (-2.0, 2.0);

/// detail.CHAIN: each step's name and the words of a detector file's name it is found by.
const CHAIN: [(&str, &[&str]); 3] = [("parts", &["ntd11"]), ("face", &["face"]), ("hands", &["hand"])];
const DETECTOR_ENDINGS: [&str; 2] = [".pt", ".onnx"];
const STEP_LIMITS: [(&str, f64, f64); 2] = [("confidence", 0.05, 0.95), ("strength", 0.05, 1.0)];

/// What the tests compare with the engine's own constants.
pub fn constants() -> Value {
    let limits: Map<String, Value> = LIMITS.iter().map(|(key, low, high)| (key.to_string(), bounds(key, *low, *high))).collect();
    json!({
        "MAX_TEXT": MAX_TEXT, "MIX_LIMITS": [MIX_LIMITS.0, MIX_LIMITS.1], "SWITCH_LIMITS": [SWITCH_LIMITS.0, SWITCH_LIMITS.1],
        "LIMITS": limits, "DEFAULTS": defaults(),
        "FINISH": finish_defaults(), "FINISH_LIMITS": FINISH_LIMITS.iter().map(|(key, low, high)| (key.to_string(), json!([low, high]))).collect::<Map<_, _>>(),
        "FINISH_OWN": FINISH_OWN, "SHIFT_LIMITS": [SHIFT_LIMITS.0, SHIFT_LIMITS.1],
        "GUIDANCE_LIMITS": [GUIDANCE_LIMITS.0, GUIDANCE_LIMITS.1], "PREDICTIONS": PREDICTIONS,
        "MAX_CARDS": MAX_CARDS, "MAX_REFS": MAX_REFS, "REF_WEIGHT": [REF_WEIGHT.0, REF_WEIGHT.1],
        "CONTROL_TYPES": CONTROL_TYPES, "MAX_CONTROLS": MAX_CONTROLS, "CONTROL_LIMITS": control_limits(), "CONTROL_DEFAULTS": control_defaults(),
        "MOST_REGIONS": MOST_REGIONS, "MAX_WORDS": MAX_WORDS, "MOST_REGION_CARDS": MOST_REGION_CARDS, "LAYOUTS": LAYOUTS,
        "MAP_SIDE": MAP_SIDE, "MAP_BYTES": MAP_BYTES, "LEAST_PAINTED": LEAST_PAINTED, "GRID_LIMITS": [GRID_LIMITS.0, GRID_LIMITS.1],
        "METHODS": METHODS, "MOST_LORAS": MOST_LORAS, "LORA_WEIGHT": [LORA_WEIGHT.0, LORA_WEIGHT.1],
        "CHAIN": CHAIN.iter().map(|(name, words)| json!({"name": name, "match": words})).collect::<Vec<_>>(),
        "DETECTOR_ENDINGS": DETECTOR_ENDINGS,
        "STEP_LIMITS": STEP_LIMITS.iter().map(|(key, low, high)| (key.to_string(), json!([low, high]))).collect::<Map<_, _>>(),
    })
}

fn bounds(key: &str, low: f64, high: f64) -> Value {
    if key == "cfg" {
        json!([low, high])
    } else if key == "seed" {
        json!([low as i64, u64::MAX])
    } else {
        json!([low as i64, high as i64])
    }
}

fn defaults() -> Map<String, Value> {
    let made = json!({
        "prompt": "", "negative": "", "width": 896, "height": 1152, "steps": 25, "cfg": 5.0, "sampler": "Euler a",
        "scheduler": "Automatic", "seed": -1, "count": 1, "model": "", "clipSkip": 0, "vae": "",
    });
    made.as_object().cloned().unwrap_or_default()
}

fn finish_defaults() -> Map<String, Value> {
    let made = json!({"scale": 1.5, "denoise": 0.4, "upscaler": "", "detail": true, "steps": {}, "hires_steps": 0});
    made.as_object().cloned().unwrap_or_default()
}

fn control_limits() -> Value {
    json!({"weight": [0.0, 2.0], "start": [0.0, 1.0], "end": [0.0, 1.0], "resolution": [0, 2048]})
}

fn control_defaults() -> Value {
    json!({"weight": 1.0, "start": 0.0, "end": 1.0, "resolution": 0, "mode": "balanced"})
}

// ------------------------------------------------------------ Python's ways with values

/// `bool(value)`.
fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|x| x != 0.0),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
    }
}

/// A number, not a bool: `isinstance(x, (int, float)) and not isinstance(x, bool)`.
fn number(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(number)) => number.as_f64(),
        _ => None,
    }
}

/// `str(value or "")`.
fn str_of(value: Option<&Value>) -> String {
    if truthy(value) {
        value.map(py::py_str).unwrap_or_default()
    } else {
        String::new()
    }
}

/// `a == b` as Python has it for values read from JSON: 1 == 1.0 == True.
pub(crate) fn py_eq(a: &Value, b: &Value) -> bool {
    fn scalar(value: &Value) -> Option<f64> {
        match value {
            Value::Bool(flag) => Some(if *flag { 1.0 } else { 0.0 }),
            Value::Number(number) => number.as_f64(),
            _ => None,
        }
    }
    match (a, b) {
        (Value::Number(x), Value::Number(y)) if (x.is_i64() || x.is_u64()) && (y.is_i64() || y.is_u64()) => {
            x.as_i64() == y.as_i64() && x.as_u64() == y.as_u64()
        }
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(one, other)| py_eq(one, other)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(key, one)| y.get(key).is_some_and(|other| py_eq(one, other))),
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Null, Value::Null) => true,
        _ => match (scalar(a), scalar(b)) {
            (Some(x), Some(y)) => x == y,
            _ => false,
        },
    }
}

/// `value in list` (`None` for a key that is not there).
fn within(list: Option<&Value>, value: Option<&Value>) -> bool {
    let value = value.unwrap_or(&Value::Null);
    match list {
        Some(Value::Array(items)) => items.iter().any(|item| py_eq(item, value)),
        _ => false,
    }
}

/// `max(low, min(high, x))`: Python's min and max keep the first of two equal values, so
/// -0.0 against a lowest of 0.0 is 0.0.
fn clamp(x: f64, low: f64, high: f64) -> f64 {
    let below = if x < high { x } else { high };
    if below > low {
        below
    } else {
        low
    }
}

fn float(x: f64) -> Value {
    Value::from(x)
}

/// `int(round(max(low, min(high, value))))` of a number as it came: a whole one exactly.
fn whole_in(value: &Value, low: f64, high: f64) -> Option<i64> {
    let Value::Number(number) = value else { return None };
    if let Some(whole) = number.as_i64() {
        return Some(whole.clamp(low as i64, high as i64));
    }
    if number.is_u64() {
        return Some(high as i64);
    }
    number.as_f64().map(|x| py::round_whole(clamp(x, low, high)))
}

/// `whole_in` of a seed: -1, or 0 to 2^64 - 1, digit for digit.
fn seed_in(value: &Value) -> Value {
    if let Some(seed) = value.as_u64() {
        return Value::from(seed);
    }
    match value.as_f64() {
        Some(x) if x >= 9_007_199_254_740_992.0 => Value::from(x as u64),
        Some(x) => Value::from(py::round_whole(x.max(-1.0))),
        None => Value::from(-1),
    }
}

/// `seeds.after`: the seed `number` further on; after the largest comes 0.
pub fn seed_after(seed: i128, number: i128) -> u64 {
    (seed + number).rem_euclid(1 << 64) as u64
}

fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Array(items)) => items,
        _ => &[],
    }
}

fn text_of(value: Option<&Value>, limit: usize) -> Option<String> {
    match value {
        Some(Value::String(text)) => Some(text.chars().take(limit).collect()),
        _ => None,
    }
}

/// `os.path.basename` of the engine's host (Windows): after the last / or \, and after a drive.
pub(crate) fn basename(path: &str) -> &str {
    let rest = path.rsplit(['/', '\\']).next().unwrap_or(path);
    if rest.len() == path.len() {
        let mut chars = path.chars();
        if let (Some(_), Some(':')) = (chars.next(), chars.next()) {
            return &path[path.char_indices().nth(2).map_or(path.len(), |(at, _)| at)..];
        }
    }
    rest
}

// ------------------------------------------------------------ the request

/// `Works.clean`: a request with every value usable. `has_card(source, name)`: a pack has the
/// card; `has_ref(id)`: the reference card is kept.
pub fn clean(given: &Value, facts: &Value, has_card: &dyn Fn(&str, &str) -> bool, has_ref: &dyn Fn(&str) -> bool) -> Value {
    let empty = Map::new();
    let given = given.as_object().unwrap_or(&empty);
    let mut request = defaults();
    if let Some(Value::Object(host)) = facts.get("defaults") {
        for (key, value) in host {
            request.insert(key.clone(), value.clone());
        }
    }
    for key in ["prompt", "negative"] {
        if let Some(text) = text_of(given.get(key), MAX_TEXT) {
            request.insert(key.into(), Value::String(text));
        }
    }
    for (key, low, high) in LIMITS {
        let Some(value) = given.get(key).filter(|value| value.is_number()) else { continue };
        let made = if key == "cfg" {
            float(clamp(number(Some(value)).unwrap_or(low), low, high))
        } else if key == "seed" {
            seed_in(value)
        } else {
            Value::from(whole_in(value, low, high).unwrap_or(low as i64))
        };
        request.insert(key.into(), made);
    }
    for key in ["width", "height"] {
        let size = number(request.get(key)).unwrap_or(256.0);
        request.insert(key.into(), Value::from((py::round_whole(size / 8.0) * 8).max(256)));
    }
    if number(request.get("batch")).unwrap_or(1.0) <= 1.0 || !truthy(facts.get("batches")) {
        request.shift_remove("batch");
    }
    for key in ["sampler", "scheduler"] {
        let names = facts.get(if key == "sampler" { "samplers" } else { "schedulers" });
        if matches!(given.get(key), Some(Value::String(_))) && within(names, given.get(key)) {
            request.insert(key.into(), given[key].clone());
        } else if !within(names, request.get(key)) {
            request.insert(key.into(), list(names).first().cloned().unwrap_or_else(|| Value::String(String::new())));
        }
    }
    let models = facts.get("models");
    if matches!(given.get("model"), Some(Value::String(_))) && within(models, given.get("model")) {
        request.insert("model".into(), given["model"].clone());
    }
    let vae = match given.get("vae") {
        Some(Value::String(name)) if within(facts.get("vaes"), given.get("vae")) => name.clone(),
        _ => String::new(),
    };
    request.insert("vae".into(), Value::String(vae));
    if given.get("transparent") == Some(&Value::Bool(true)) && truthy(facts.get("transparent")) {
        request.insert("transparent".into(), Value::Bool(true));
    }
    // The prompt as it is written: no caption is made of it (Ideogram 4).
    if given.get("asWritten") == Some(&Value::Bool(true)) {
        request.insert("asWritten".into(), Value::Bool(true));
    }
    // A picture that tiles: its edges wrap round, or its left and right only for a 360°
    // panorama ("across"). The engine checks the checkpoint.
    if let Some(seamless) = given.get("seamless").filter(|seamless| **seamless == Value::Bool(true) || seamless.as_str() == Some("across")) {
        request.insert("seamless".into(), seamless.clone());
    }
    if let Some(shift) = given.get("shift").filter(|value| value.is_number()).and_then(|value| value.as_f64()) {
        if shift > 0.0 {
            request.insert("shift".into(), float(clamp(shift, SHIFT_LIMITS.0, SHIFT_LIMITS.1)));
        }
    }
    if let Some(guidance) = given.get("guidance").filter(|value| value.is_number()).and_then(|value| value.as_f64()) {
        if guidance > 0.0 {
            request.insert("guidance".into(), float(clamp(guidance, GUIDANCE_LIMITS.0, GUIDANCE_LIMITS.1)));
        }
    }
    // A second noise mixed into the seed's, as A1111's variation seed: its strength, and its seed (-1: random).
    let variation = number(given.get("variation")).filter(|share| *share > 0.0 && share.is_finite());
    if let (Some(share), Some(other)) = (variation, given.get("subseed").filter(|seed| py::is_int(Some(seed)) || seed.as_f64().is_some_and(|large| large >= u64::MAX as f64))) {
        request.insert("variation".into(), float(py::round_to(share.min(1.0), 3).max(0.001)));
        request.insert("subseed".into(), if other.is_i64() && !other.is_u64() { json!(-1) } else { seed_in(other) });
    }
    if let Some(Value::String(prediction)) = given.get("prediction") {
        if PREDICTIONS.contains(&prediction.as_str()) {
            request.insert("prediction".into(), Value::String(prediction.clone()));
        }
    }
    // The recipe the form was set from: its pictures are shown on the recipe's card.
    if let Some(Value::String(recipe)) = given.get("recipe") {
        if recipe.len() == 32 && recipe.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) {
            request.insert("recipe".into(), Value::String(recipe.clone()));
        }
    }
    request.insert("cards".into(), Value::Array(clean_cards(given.get("cards"), has_card)));
    let model = match request.get("model") {
        Some(Value::String(name)) => name.clone(),
        _ => String::new(),
    };
    let kinds: Vec<Value> = list(facts.get("references").and_then(|ways| ways.get(&model)))
        .iter()
        .map(|way| way.get("kind").cloned().unwrap_or(Value::Null))
        .collect();
    request.insert("refs".into(), Value::Array(clean_refs(given.get("refs"), &kinds, has_ref)));
    let controls = clean_controls(given.get("controls"), facts.get("controls"), has_ref);
    if !controls.is_empty() {
        request.insert("controls".into(), Value::Array(controls));
    }
    if let Some(regions) = clean_regions(given.get("regions"), has_card) {
        request.insert("regions".into(), regions);
    }
    if let Some(options) = clean_sampling(given.get("sampling"), facts.get("samplingOptions")) {
        request.insert("sampling".into(), options);
    }
    for (key, at, usual, limits) in [("mix", "ratio", 0.5, MIX_LIMITS), ("switch", "at", 0.5, SWITCH_LIMITS)] {
        let Some(Value::Object(second)) = given.get(key) else { continue };
        let Some(Value::String(name)) = second.get("model") else { continue };
        if !within(models, second.get("model")) || request.get("model").is_some_and(|model| py_eq(model, &second["model"])) {
            continue;
        }
        let share = number(second.get(at)).unwrap_or(usual);
        request.insert(key.into(), json!({"model": name, at: py::round_to(clamp(share, limits.0, limits.1), 3)}));
    }
    if let Some(Value::Object(_)) = given.get("merge") {
        if truthy(facts.get("merges")) {
            if let Ok(recipe) = clean_merge(&given["merge"], list(models), Some(list(facts.get("loras")))) {
                request.insert("model".into(), recipe["a"].clone());
                request.insert("merge".into(), recipe);
                request.shift_remove("mix");
                request.shift_remove("switch");
            }
        }
    }
    Value::Object(request)
}

/// `Works.clean` with the cards of the packs and the reference cards of the data folder, as the
/// server has them.
pub fn clean_here(given: &Value, facts: &Value, cards: &crate::cards::Cards, places: &crate::cards::Places) -> Value {
    let all = cards.all(places);
    let refs = crate::references::ids(&places.data);
    clean(given, facts, &|source, name| all.contains_key(&(source.to_string(), name.to_string())), &|id| refs.contains(id))
}

/// `Cards.clean`: the cards of a request that exist, each once, in the order given. `written`: its
/// words are in the texts already, the page put them there.
fn clean_cards(given: Option<&Value>, has_card: &dyn Fn(&str, &str) -> bool) -> Vec<Value> {
    let mut picks = Vec::new();
    let mut seen = HashSet::new();
    for pick in list(given) {
        let Value::Object(pick) = pick else { continue };
        let key = (str_of(pick.get("source")), str_of(pick.get("name")));
        if seen.contains(&key) || !has_card(&key.0, &key.1) {
            continue;
        }
        let mut card = json!({"source": key.0, "name": key.1});
        if pick.get("written") == Some(&Value::Bool(true)) {
            card["written"] = json!(true);
        }
        picks.push(card);
        seen.insert(key);
        if picks.len() >= MAX_CARDS {
            break;
        }
    }
    picks
}

/// `segment.clean_box`: a part of a picture as shares of its sides; None for a part of nothing.
fn clean_box(given: Option<&Value>) -> Option<Value> {
    let sides = given?.as_array().filter(|sides| sides.len() == 4)?;
    let mut part = Vec::with_capacity(4);
    for side in sides {
        part.push(py::round_to(clamp(number(Some(side))?, 0.0, 1.0), 4));
    }
    (part[2] - part[0] >= 0.005 && part[3] - part[1] >= 0.005).then(|| json!(part))
}

/// `References.clean`: cards that exist, in a way the host can follow, each card once.
fn clean_refs(given: Option<&Value>, kinds: &[Value], has_ref: &dyn Fn(&str) -> bool) -> Vec<Value> {
    let kinds = Value::Array(kinds.to_vec());
    let mut picks = Vec::new();
    let mut seen = HashSet::new();
    for pick in list(given) {
        let Value::Object(pick) = pick else { continue };
        let Some(Value::String(id)) = pick.get("id") else { continue };
        if seen.contains(id) || !within(Some(&kinds), pick.get("kind")) || !has_ref(id) {
            continue;
        }
        let weight = number(pick.get("weight")).unwrap_or(1.0);
        picks.push(json!({"id": id, "kind": pick["kind"], "weight": py::round_to(clamp(weight, REF_WEIGHT.0, REF_WEIGHT.1), 2)}));
        if pick["kind"] == "face" {
            if let Some(part) = clean_box(pick.get("box")) {
                picks.last_mut().expect("just pushed")["box"] = part;
            }
        }
        if pick["kind"] == "character" {
            let made = picks.last_mut().expect("just pushed");
            // Dealt out: each picture of the batch follows one of those that say so.
            if pick.get("turn") == Some(&Value::Bool(true)) {
                made["turn"] = Value::Bool(true);
            }
            // Followed from this share of the steps on: before it the frame is the picture's own.
            let start = py::round_to(clamp(number(pick.get("start")).unwrap_or(0.0), 0.0, REF_START_MOST), 2);
            if start > 0.0 {
                made["start"] = json!(start);
            }
        }
        seen.insert(id.clone());
        if picks.len() >= MAX_REFS {
            break;
        }
    }
    picks
}

/// controls._number.
fn control_number(value: Option<&Value>, key: &str) -> Value {
    let (low, high, usual) = match key {
        "weight" => (0.0, 2.0, 1.0),
        "start" => (0.0, 1.0, 0.0),
        "end" => (0.0, 1.0, 1.0),
        _ => (0.0, 2048.0, 0.0),
    };
    let value = clamp(number(value).unwrap_or(usual), low, high);
    if key == "resolution" {
        Value::from(py::round_whole(value))
    } else {
        float(py::round_to(value, 3))
    }
}

/// `controls.clean`: the units the host can follow.
fn clean_controls(given: Option<&Value>, offered: Option<&Value>, has_ref: &dyn Fn(&str) -> bool) -> Vec<Value> {
    let empty = Value::Object(Map::new());
    let mut made = Vec::new();
    for unit in list(given) {
        if made.len() >= MAX_CONTROLS {
            break;
        }
        let Value::Object(unit) = unit else { continue };
        let Some(Value::String(kind)) = unit.get("type") else { continue };
        if !CONTROL_TYPES.contains(&kind.as_str()) {
            continue;
        }
        let has = offered.and_then(|offered| offered.get(kind)).filter(|has| truthy(Some(has))).unwrap_or(&empty);
        if !within(has.get("models"), unit.get("model")) {
            continue;
        }
        let preprocessor = if truthy(unit.get("preprocessor")) { unit["preprocessor"].clone() } else { Value::String(NO_PREPROCESSOR.into()) };
        if preprocessor != NO_PREPROCESSOR && !within(has.get("preprocessors"), Some(&preprocessor)) {
            continue;
        }
        let card = str_of(unit.get("ref"));
        if card.is_empty() || !has_ref(&card) {
            continue;
        }
        let (mut start, mut end) = (control_number(unit.get("start"), "start"), control_number(unit.get("end"), "end"));
        if end.as_f64() <= start.as_f64() {
            (start, end) = (float(0.0), float(1.0));
        }
        let balanced = json!(["balanced"]);
        let modes = has.get("modes").filter(|modes| truthy(Some(modes))).unwrap_or(&balanced);
        let mode = if within(Some(modes), unit.get("mode")) { unit["mode"].clone() } else { json!("balanced") };
        let mut found = json!({"ref": card, "type": kind, "preprocessor": preprocessor, "model": unit["model"],
            "weight": control_number(unit.get("weight"), "weight"), "start": start, "end": end, "mode": mode,
            "resolution": control_number(unit.get("resolution"), "resolution")});
        let key = preprocessor.as_str().unwrap_or_default();
        let specs = has.get("settings").filter(|all| truthy(Some(all))).and_then(|all| all.get(key));
        let settings = clean_control_settings(unit.get("settings"), list(specs.filter(|specs| truthy(Some(specs)))));
        if !settings.is_empty() {
            found["settings"] = Value::Object(settings);
        }
        if let Some(Value::String(mask)) = unit.get("mask") {
            if !mask.is_empty() && has_ref(mask) {
                found["mask"] = json!(mask);
            }
        }
        made.push(found);
    }
    made
}

/// `controls.clean_settings`.
fn clean_control_settings(given: Option<&Value>, specs: &[Value]) -> Map<String, Value> {
    let empty = Map::new();
    let given = given.and_then(Value::as_object).unwrap_or(&empty);
    let mut made = Map::new();
    for spec in specs {
        let name = spec.get("name").and_then(Value::as_str).unwrap_or_default();
        let Some(value) = number(given.get(name)) else { continue };
        let value = clamp(value, number(spec.get("min")).unwrap_or(f64::MIN), number(spec.get("max")).unwrap_or(f64::MAX));
        let value = if truthy(spec.get("integer")) { Value::from(py::round_whole(value)) } else { float(py::round_to(value, 4)) };
        made.insert(name.into(), value);
    }
    made
}

// ------------------------------------------------------------ regions

/// The values of a painted map's pixels as Pillow reads it in mode L (8, 4 or 2 bits of grey,
/// the fewer bits stretched to 0..255) or P (the palette's numbers), with its width and height;
/// None for any other PNG or one Pillow cannot read whole.
fn map_values(data: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    if !crate::adjust::png_opens(data) {
        return None;
    }
    let mut decoder = png::Decoder::new(std::io::Cursor::new(data));
    decoder.ignore_checksums(true);
    decoder.set_transformations(png::Transformations::IDENTITY);
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    let (width, height, interlaced) = (info.width, info.height, info.interlaced);
    let bits = info.bit_depth as u8;
    let stretch: u8 = match (info.color_type, bits) {
        (png::ColorType::Grayscale, 8) | (png::ColorType::Indexed, _) => 1,
        (png::ColorType::Grayscale, 4) => 17,
        (png::ColorType::Grayscale, 2) => 85,
        _ => return None,
    };
    if width.max(height) > MAP_SIDE {
        return None;
    }
    let line = reader.output_line_size(width);
    let mut packed = Vec::with_capacity(line * height as usize);
    if interlaced {
        let mut buffer = vec![0; reader.output_buffer_size()];
        reader.next_frame(&mut buffer).ok()?;
        packed = buffer;
    } else {
        for _ in 0..height {
            let row = reader.next_row().ok()??;
            packed.extend_from_slice(row.data());
        }
    }
    let per_byte = 8 / bits as usize;
    let mask = ((1u16 << bits) - 1) as u8;
    let mut values = Vec::with_capacity(width as usize * height as usize);
    for row in packed.chunks(line).take(height as usize) {
        for x in 0..width as usize {
            let byte = *row.get(x / per_byte)?;
            let shift = 8 - bits as usize * (x % per_byte + 1);
            values.push(((byte >> shift) & mask) * stretch);
        }
    }
    Some((width, height, values))
}

/// regions.read_map + painted_shares: each part's share of the map, or None when it cannot be read.
fn painted_shares(map: Option<&Value>, count: usize) -> Option<Vec<f64>> {
    let Some(Value::String(text)) = map else { return None };
    if text.is_empty() {
        return None;
    }
    let data = crate::adjust::strict_base64(text)?;
    if data.len() > MAP_BYTES {
        return None;
    }
    let (width, height, values) = map_values(&data)?;
    let mut histogram = [0u64; 256];
    for value in values {
        histogram[value as usize] += 1;
    }
    let total = (width as u64 * height as u64) as f64;
    let total = if total == 0.0 { 1.0 } else { total };
    Some((1..=count).map(|number| histogram[number] as f64 / total).collect())
}

/// `regions.problem`: why the regions cannot be used, or "".
pub fn regions_problem(given: Option<&Value>) -> String {
    let Some(Value::Object(given)) = given else { return String::new() };
    let Some(Value::Array(prompts)) = given.get("prompts") else { return String::new() };
    let count = prompts.iter().take(MOST_REGIONS).filter(|text| text.is_string()).count();
    let layout = given.get("layout").and_then(Value::as_str);
    if layout == Some("grid") && count != 4 {
        return "A grid has four regions.".into();
    }
    if layout == Some("paint") && count >= 2 {
        let Some(shares) = painted_shares(given.get("map"), count) else {
            return "The painted parts could not be read: paint them again.".into();
        };
        for (number, share) in shares.iter().enumerate() {
            if *share < LEAST_PAINTED {
                return format!("Region {} has nothing painted.", number + 1);
            }
        }
    }
    String::new()
}

/// `regions.clean`, with each part's cards cleaned as the request's are.
fn clean_regions(given: Option<&Value>, has_card: &dyn Fn(&str, &str) -> bool) -> Option<Value> {
    let Some(Value::Object(regions)) = given else { return None };
    let Some(Value::Array(asked)) = regions.get("prompts") else { return None };
    let prompts: Vec<String> = asked.iter().take(MOST_REGIONS).filter_map(|text| text_of(Some(text), MAX_WORDS)).collect();
    if prompts.len() < 2 || !regions_problem(given).is_empty() {
        return None;
    }
    let count = prompts.len();
    let layout = match regions.get("layout").and_then(Value::as_str) {
        Some(layout) if LAYOUTS.contains(&layout) => layout,
        _ => "bands",
    };
    let ratios = list(regions.get("ratios"));
    let ratios: Vec<f64> = if layout == "grid" {
        let mut made: Vec<f64> = ratios.iter().take(2).map(|value| number(Some(value)).map_or(0.5, |share| py::round_to(clamp(share, GRID_LIMITS.0, GRID_LIMITS.1), 3))).collect();
        made.resize(2, 0.5);
        made
    } else {
        let made: Vec<f64> = ratios.iter().take(count).filter_map(|value| number(Some(value))).filter(|share| *share > 0.0).collect();
        if made.len() == count {
            made
        } else {
            vec![1.0; count]
        }
    };
    let mut negatives: Vec<String> = list(regions.get("negatives")).iter().take(count).map(|text| text_of(Some(text), MAX_WORDS).unwrap_or_default()).collect();
    negatives.resize(count, String::new());
    let share = |key: &str, low: f64, high: f64, usual: f64| match number(regions.get(key)) {
        Some(value) => py::round_to(clamp(value, low, high), 3),
        None => usual,
    };
    let mut made = json!({"layout": layout, "across": regions.get("across") != Some(&Value::Bool(false)),
        "ratios": ratios, "prompts": prompts, "negatives": negatives,
        "strength": share("strength", 0.0, 2.0, 0.0), "bound": share("bound", 0.0, 10.0, 0.0), "until": share("until", 0.0, 1.0, 0.4)});
    if layout == "paint" {
        made["map"] = regions["map"].clone();
    }
    if let Some(Value::Array(lists)) = regions.get("cards") {
        let cards: Vec<Vec<Value>> = (0..count)
            .map(|number| {
                let mut found = clean_cards(lists.get(number), has_card);
                found.truncate(MOST_REGION_CARDS);
                found
            })
            .collect();
        if cards.iter().any(|found| !found.is_empty()) {
            made["cards"] = json!(cards);
        }
    }
    Some(made)
}

// ------------------------------------------------------------ sampling

/// `sampling._setting`.
fn setting(value: Option<&Value>, usual: &Value, low: Option<&Value>, high: Option<&Value>) -> Value {
    match usual {
        Value::Bool(_) => match value {
            Some(Value::Bool(flag)) => Value::Bool(*flag),
            _ => usual.clone(),
        },
        Value::String(_) => {
            if within(low, value) {
                value.cloned().unwrap_or(Value::Null)
            } else {
                usual.clone()
            }
        }
        _ => {
            let Some(x) = number(value) else { return usual.clone() };
            let x = clamp(x, number(low).unwrap_or(f64::MIN), number(high).unwrap_or(f64::MAX));
            if usual.is_i64() || usual.is_u64() {
                Value::from(py::round_whole(x))
            } else {
                float(py::round_to(x, 4))
            }
        }
    }
}

/// `sampling.clean`: the options that are on, each with its settings; None when none is.
/// `options`: the facts' samplingOptions, every option in the order they go on.
fn clean_sampling(given: Option<&Value>, options: Option<&Value>) -> Option<Value> {
    let Some(Value::Object(given)) = given else { return None };
    let empty = Map::new();
    let mut found = Map::new();
    for option in list(options) {
        let Some(name) = option.get("name").and_then(Value::as_str) else { continue };
        let asked = match given.get(name) {
            Some(Value::Bool(true)) => &empty,
            Some(Value::Object(asked)) => asked,
            _ => continue,
        };
        let mut settings = Map::new();
        for one in list(option.get("settings")) {
            let Some(key) = one.get(0).and_then(Value::as_str) else { continue };
            let usual = one.get(1).unwrap_or(&Value::Null);
            settings.insert(key.into(), setting(asked.get(key), usual, one.get(2), one.get(3)));
        }
        found.insert(name.into(), Value::Object(settings));
    }
    if found.is_empty() {
        None
    } else {
        Some(Value::Object(found))
    }
}

// ------------------------------------------------------------ merging

/// merging._share: a share from 0 to 1, or the usual one where it may be left out.
fn merge_share(value: Option<&Value>, label: &str, usual: Option<f64>) -> Result<f64, String> {
    if matches!(value, None | Some(Value::Null)) {
        if let Some(usual) = usual {
            return Ok(usual);
        }
    }
    match number(value) {
        Some(share) if (0.0..=1.0).contains(&share) => Ok(py::round_to(share, 4)),
        _ => Err(format!("{label} is a share from 0 to 1.")),
    }
}

fn block_name() -> &'static regex::Regex {
    static BLOCK: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    BLOCK.get_or_init(|| regex::Regex::new(r"^(BASE|M00|IN\d\d|OUT\d\d)$").expect("the pattern is right"))
}

/// `merging.clean`: a recipe checked against the host's checkpoints and LoRAs; the reason when
/// it cannot be made.
pub fn clean_merge(given: &Value, models: &[Value], loras: Option<&[Value]>) -> Result<Value, String> {
    let Value::Object(given) = given else { return Err("The recipe of the merge could not be read.".into()) };
    let method = match given.get("method") {
        None => "sum",
        Some(Value::String(method)) if METHODS.contains(&method.as_str()) => method.as_str(),
        _ => return Err("A merge uses a weighted sum or adds a model difference.".into()),
    };
    let asked_loras = if truthy(given.get("loras")) { given.get("loras") } else { None };
    let lora_count = match asked_loras {
        Some(Value::Array(items)) => items.len(),
        _ => 0,
    };
    let models = Value::Array(models.to_vec());
    let mut names: Vec<String> = Vec::new();
    for (key, label) in [("a", "first"), ("b", "second"), ("c", "third")] {
        let mut name = if truthy(given.get(key)) { given[key].clone() } else { json!("") };
        if key == "c" && method == "sum" {
            name = json!("");
        }
        let Value::String(name) = name else { return Err(format!("The {label} checkpoint could not be read.")) };
        let alone = key == "b" && method == "sum" && name.is_empty() && lora_count > 0;
        if (key != "c" || method == "difference") && !alone {
            if name.is_empty() {
                return Err(format!("Choose the {label} checkpoint."));
            }
            if !within(Some(&models), Some(&json!(name))) {
                return Err(format!("The checkpoint {name} is not here."));
            }
        }
        names.push(name);
    }
    let named: Vec<&String> = names.iter().filter(|name| !name.is_empty()).collect();
    if named.iter().collect::<HashSet<_>>().len() < named.len() {
        return Err("Choose different checkpoints.".into());
    }
    let blocks = if truthy(given.get("blocks")) { &given["blocks"] } else { &Value::Object(Map::new()) };
    let Value::Object(blocks) = blocks else { return Err("The block weights could not be read.".into()) };
    if blocks.len() > 40 {
        return Err("The block weights could not be read.".into());
    }
    let mut kept = Map::new();
    for (block, value) in blocks {
        if !py::matches(block_name(), block) {
            return Err(format!("There is no block {block}."));
        }
        kept.insert(block.clone(), float(merge_share(Some(value), &format!("The share of {block}"), None)?));
    }
    let asked = asked_loras.cloned().unwrap_or(json!([]));
    let Value::Array(asked) = asked else { return Err(format!("At most {MOST_LORAS} LoRAs are baked in at once.")) };
    if asked.len() > MOST_LORAS {
        return Err(format!("At most {MOST_LORAS} LoRAs are baked in at once."));
    }
    let known_loras = loras.map(|loras| Value::Array(loras.to_vec()));
    let mut found = Vec::new();
    for one in &asked {
        let name = match one.get("name") {
            Some(Value::String(name)) if one.is_object() && !name.is_empty() => name.clone(),
            _ => return Err("A LoRA to bake in could not be read.".into()),
        };
        if let Some(known) = &known_loras {
            if !within(Some(known), Some(&json!(name))) {
                return Err(format!("The LoRA {name} is not here."));
            }
        }
        let weight = match one.get("weight") {
            None => Some(1.0),
            value => number(value),
        };
        let weight = match weight {
            Some(weight) if (LORA_WEIGHT.0..=LORA_WEIGHT.1).contains(&weight) => weight,
            _ => return Err(format!("A LoRA's weight is from {} to {}.", py::g(LORA_WEIGHT.0), py::g(LORA_WEIGHT.1))),
        };
        let mut kept = json!({"name": name, "weight": py::round_to(weight, 3)});
        match one.get("made") {
            None | Some(Value::Null) => {}
            Some(Value::String(made)) if made.is_empty() => {}
            // anima_blocks.CHOICES
            Some(Value::String(made)) if ["2B", "2.9B"].contains(&made.as_str()) => kept["made"] = json!(made),
            _ => return Err("A LoRA is made for Anima 2B or 2.9B.".into()),
        }
        found.push(kept);
    }
    let ratio = merge_share(given.get("ratio"), "The share", Some(0.5))?;
    let clip = merge_share(given.get("clip"), "The share of the text encoder", Some(0.0))?;
    Ok(json!({"a": names[0], "b": names[1], "c": names[2], "method": method, "ratio": ratio, "blocks": kept, "clip": clip, "loras": found}))
}

// ------------------------------------------------------------ finishing

/// `detail.clean_steps`: what was set by hand for the steps of detailing.
fn clean_steps(given: Option<&Value>) -> Map<String, Value> {
    let mut cleaned = Map::new();
    let Some(Value::Object(given)) = given else { return cleaned };
    for (name, mine) in given {
        let Value::Object(mine) = mine else { continue };
        let mut one = Map::new();
        if let Some(Value::Bool(on)) = mine.get("on") {
            one.insert("on".into(), Value::Bool(*on));
        }
        for (key, low, high) in STEP_LIMITS {
            if let Some(value) = number(mine.get(key)) {
                one.insert(key.into(), float(py::round_to(clamp(value, low, high), 2)));
            }
        }
        if !one.is_empty() {
            cleaned.insert(name.chars().take(60).collect(), Value::Object(one));
        }
    }
    cleaned
}

/// Whether `detail.plan` has a step: CHAIN's steps the detectors have a file for, less those
/// turned off by hand.
fn detail_planned(detectors: &[Value], steps: &Map<String, Value>) -> bool {
    let mut files: Vec<&str> = detectors
        .iter()
        .filter_map(Value::as_str)
        .filter(|path| {
            let lower = path.to_lowercase();
            DETECTOR_ENDINGS.iter().any(|ending| lower.ends_with(ending))
        })
        .collect();
    files.sort_by_key(|path| basename(path).to_lowercase());
    CHAIN.iter().any(|(name, words)| {
        let found = files.iter().any(|path| {
            let base = basename(path).to_lowercase();
            words.iter().any(|word| base.contains(word))
        });
        found && steps.get(*name).and_then(|mine| mine.get("on")) != Some(&Value::Bool(false))
    })
}

/// `Works.clean_finish`: how pictures are finished.
pub fn clean_finish(given: &Value, facts: &Value) -> Value {
    let empty = Map::new();
    let given = given.as_object().unwrap_or(&empty);
    let own: Vec<&str> = match given.get("own") {
        Some(Value::Array(_)) => FINISH_OWN.iter().copied().filter(|key| within(given.get("own"), Some(&json!(key)))).collect(),
        _ => FINISH_OWN.iter().copied().filter(|key| given.contains_key(*key)).collect(),
    };
    let mut how = finish_defaults();
    for (key, low, high) in FINISH_LIMITS {
        if own.contains(&key) {
            if let Some(value) = number(given.get(key)) {
                how.insert(key.into(), float(py::round_to(clamp(value, low, high), 3)));
            }
        }
    }
    let names = facts.get("upscalers");
    let upscaler = match given.get("upscaler") {
        Some(Value::String(_)) if own.contains(&"upscaler") && within(names, given.get("upscaler")) => given["upscaler"].clone(),
        _ => facts.get("upscaler").cloned().unwrap_or(json!("")),
    };
    how.insert("upscaler".into(), upscaler);
    how.insert("own".into(), json!(own));
    for key in ["pose", "tiles", "enlarge_only"] {
        how.insert(key.into(), Value::Bool(given.get(key) == Some(&Value::Bool(true))));
    }
    // A1111's Hires steps: so many are run, all of them, at any strength. 0: the share of the picture's
    // own steps that the strength is.
    let run = given.get("hires_steps").filter(|steps| py::is_int(Some(steps))).and_then(Value::as_f64).unwrap_or(0.0);
    how.insert("hires_steps".into(), json!(clamp(run, 0.0, 150.0) as i64));
    let steps = clean_steps(given.get("steps"));
    let planned = truthy(facts.get("detail")) && detail_planned(list(facts.get("detectors")), &steps);
    how.insert("steps".into(), Value::Object(steps));
    how.insert("detail".into(), Value::Bool(given.get("detail") != Some(&Value::Bool(false)) && planned));
    Value::Object(how)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basename_is_the_engine_hosts() {
        assert_eq!(basename("C:\\models\\face_yolov8s.pt"), "face_yolov8s.pt");
        assert_eq!(basename("D:/a/b/hand.onnx"), "hand.onnx");
        assert_eq!(basename("C:face.pt"), "face.pt");
        assert_eq!(basename("face.pt"), "face.pt");
        assert_eq!(basename("dir/"), "");
    }

    #[test]
    fn equality_is_pythons() {
        assert!(py_eq(&json!(1), &json!(1.0)));
        assert!(py_eq(&json!(true), &json!(1)));
        assert!(!py_eq(&json!("1"), &json!(1)));
        assert!(py_eq(&json!([1, "a"]), &json!([1.0, "a"])));
        assert!(!py_eq(&json!(u64::MAX), &json!(-1)));
    }
}
