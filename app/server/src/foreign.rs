//! How other programs write down how a picture was made: SwarmUI, Fooocus, InvokeAI and NovelAI, and
//! the keys of the A1111 family's line past the plain ones: a port of nyxdiffusion/foreign.py, which
//! says what each is read by. The two are changed together (tests/test_picture_read_rust.py).

use std::collections::HashSet;
use std::io::Read as _;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::{pictures, py};

/// The most a hidden text may be once unpacked.
const MAX_HIDDEN: usize = 8 * 1024 * 1024;

/// What another program wrote, as file_read.read gives it.
pub struct Read {
    pub format: &'static str,
    pub words: Option<String>,
    pub negative: Option<String>,
    pub settings: Map<String, Value>,
    pub loras: Vec<Value>,
    pub other: Vec<Value>,
    pub notes: Vec<&'static str>,
    pub raw: String,
}

impl Read {
    pub fn said(self) -> Map<String, Value> {
        let made = json!({"format": self.format, "words": self.words, "negative": self.negative, "settings": self.settings, "loras": self.loras,
                          "other": self.other, "notes": self.notes, "raw": self.raw});
        made.as_object().cloned().unwrap_or_default()
    }
}

macro_rules! pattern {
    ($text:expr) => {{
        static MADE: OnceLock<Regex> = OnceLock::new();
        MADE.get_or_init(|| Regex::new($text).expect("a fixed pattern"))
    }};
}

/// A whole number, written as one or as text.
fn whole(value: Option<&Value>) -> Option<Value> {
    match value? {
        Value::Number(number) if number.is_i64() || number.is_u64() => Some(json!(number)),
        Value::Number(number) => number.as_f64().filter(|x| x.abs() < 9007199254740992.0 && x.fract() == 0.0).map(|x| json!(x as i64)),
        Value::String(text) => whole_of(text),
        _ => None,
    }
}

fn whole_of(text: &str) -> Option<Value> {
    let text = py::strip(text);
    if !pattern!(r"^-?[0-9]{1,20}$").is_match(text) {
        return None;
    }
    text.parse::<i64>().map(Value::from).or_else(|_| text.parse::<u64>().map(Value::from)).ok()
}

fn small(value: Option<&Value>) -> Option<i64> {
    whole(value).and_then(|value| value.as_i64())
}

fn real(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(number) => number.as_f64().filter(|x| x.abs() < 1e30),
        Value::String(text) => real_of(text),
        _ => None,
    }
}

fn real_of(text: &str) -> Option<f64> {
    let text = py::strip(text);
    pattern!(r"^-?[0-9]{1,20}(\.[0-9]{1,20})?$").is_match(text).then(|| text.parse().ok()).flatten()
}

fn sides(text: &str) -> Option<(i64, i64)> {
    let found = pattern!(r"^\(?\s*([0-9]{1,5})\s*[x,]\s*([0-9]{1,5})\s*\)?$").captures(text)?;
    Some((found[1].parse().ok()?, found[2].parse().ok()?))
}

/// A value as the window shows it.
fn shown(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Bool(on) => on.to_string(),
        Value::Array(all) => all.iter().map(shown).collect::<Vec<_>>().join(", "),
        Value::Object(map) => match ["name", "model_name", "image_name"].iter().find_map(|key| map.get(*key)?.as_str()) {
            Some(name) => name.to_string(),
            None => map.iter().map(|(key, one)| format!("{key}: {}", shown(one))).collect::<Vec<_>>().join(", "),
        },
        _ => py::py_str(value),
    }
}

/// The name of a file without its folder and .safetensors, and the whole of it.
fn file_of(name: &str) -> (String, String) {
    let path = name.replace('\\', "/");
    let last = path.rsplit('/').next().unwrap_or("");
    (last.strip_suffix(".safetensors").unwrap_or(last).to_string(), path.clone())
}

fn lora(name: &str, weight: Option<f64>, te: Option<f64>) -> Value {
    let (short, path) = file_of(name);
    let weight = weight.unwrap_or(1.0);
    let mut made = json!({"name": short, "weight": weight});
    if let Some(te) = te.filter(|te| *te != weight) {
        made["te"] = json!(te);
    }
    if path.contains('/') {
        made["file"] = json!(path); // its folder tells two of one name apart
    }
    made
}

// ------------------------------------------------------------------ weights in the words

enum Part {
    Text(String),
    Group(Vec<Part>, f64),
}

fn number(value: f64) -> String {
    format!("{value:.3}").trim_end_matches('0').trim_end_matches('.').to_string()
}

/// Parts of a text as this program reads them.
fn written(parts: &[Part], weight: f64) -> String {
    let (mut parts, mut weight) = (parts, weight);
    while let [Part::Group(inside, more)] = parts {
        // {{a}}: one weight, not two
        weight *= more;
        parts = inside;
    }
    inside(parts, weight)
}

fn inside(parts: &[Part], weight: f64) -> String {
    let mut text = String::new();
    for part in parts {
        match part {
            Part::Text(one) => text.push_str(one),
            Part::Group(parts, weight) => text.push_str(&written(parts, *weight)),
        }
    }
    let said = number(weight);
    if said == "1" || py::strip(&text).is_empty() { text } else { format!("({text}:{said})") }
}

/// Brackets in brackets; a deeper one is a letter.
const DEEPEST: usize = 60;

fn letter_as_text(letter: char) -> Part {
    Part::Text(if "()[]".contains(letter) { format!("\\{letter}") } else { letter.to_string() })
}

/// NovelAI's weights as (words:weight): {a} is 1.05 times stronger, [a] as much weaker,
/// 1.3::a:: by the number, up to the next :: ; round brackets are letters there.
pub fn nai_words(text: &str) -> String {
    fn close(groups: &mut Vec<(char, Vec<Part>, f64)>) {
        if let Some((_, parts, weight)) = groups.pop() {
            groups.last_mut().expect("the text itself").1.push(Part::Group(parts, weight));
        }
    }
    let numbered = pattern!(r"^-?[0-9]{1,6}(\.[0-9]{1,6})?::");
    let mut groups: Vec<(char, Vec<Part>, f64)> = vec![(' ', Vec::new(), 1.0)];
    let (mut at, mut before) = (0, ' ');
    while let Some(letter) = text[at..].chars().next() {
        let begins = (letter == '-' || letter.is_ascii_digit()) && !(before.is_ascii_digit() || before == '.');
        let weight = if begins { numbered.find(&text[at..]) } else { None };
        if weight.is_some() || text[at..].starts_with("::") {
            if groups.iter().any(|(kind, _, _)| *kind == ':') {
                while groups.last().is_some_and(|(kind, _, _)| *kind != ':') {
                    close(&mut groups);
                }
                close(&mut groups);
            } else if weight.is_none() {
                groups.last_mut().expect("the text itself").1.push(Part::Text("::".into()));
            }
            if let Some(weight) = weight.filter(|_| groups.len() <= DEEPEST) {
                groups.push((':', Vec::new(), weight.as_str().trim_end_matches(':').parse().unwrap_or(1.0)));
            }
            at += weight.map_or(2, |weight| weight.len());
            before = ':';
            continue;
        }
        if (letter == '{' || letter == '[') && groups.len() <= DEEPEST {
            groups.push((letter, Vec::new(), if letter == '{' { 1.05 } else { 1.0 / 1.05 }));
        } else if (letter == '}' || letter == ']') && groups.last().is_some_and(|(kind, _, _)| *kind == if letter == '}' { '{' } else { '[' }) {
            close(&mut groups);
        } else {
            groups.last_mut().expect("the text itself").1.push(letter_as_text(letter));
        }
        before = letter;
        at += letter.len_utf8();
    }
    while groups.len() > 1 {
        close(&mut groups);
    }
    inside(&groups[0].1, 1.0)
}

/// How many of `sign` a text begins with, 20 at most.
fn signs(text: &str, sign: char) -> usize {
    text.chars().take(20).take_while(|one| *one == sign).count()
}

fn sign_weight(sign: char, many: usize) -> f64 {
    (if sign == '+' { 1.1f64 } else { 0.9 }).powi(many as i32)
}

/// The weight right after a closing bracket: its length and what it is.
fn compel_weight(text: &str) -> Option<(usize, f64)> {
    let ends = |at: usize| text[at..].chars().next().is_none_or(|next| next.is_whitespace() || ",.)".contains(next));
    let plus = signs(text, '+');
    if plus > 0 {
        return Some((plus, sign_weight('+', plus)));
    }
    let minus = signs(text, '-');
    if minus > 0 {
        return ends(minus).then(|| (minus, sign_weight('-', minus)));
    }
    let digits = |from: usize| text[from..].bytes().take_while(u8::is_ascii_digit).count();
    let front = digits(0);
    if !(1..=6).contains(&front) {
        return None;
    }
    let mut end = front;
    if text[front..].starts_with('.') {
        let back = digits(front + 1);
        if (1..=6).contains(&back) && ends(front + 1 + back) {
            end = front + 1 + back;
        }
    }
    if ends(end) { Some((end, text[..end].parse().ok()?)) } else { None }
}

/// InvokeAI's weights as (words:weight), and whether all of it could be: word++ and (some words)1.3.
/// Brackets without a weight only group there. .and(), .blend() and .swap() are left as written.
pub fn compel_words(text: &str) -> (String, bool) {
    // Its own way to name an embedding.
    let text = pattern!(r"<([^<>\s:]{1,200})>").replace_all(text, "embedding:$1").into_owned();
    if pattern!(r#"\)\s*\.(and|blend|swap)\(|"\s*\)?\s*\.(swap|blend|and)\("#).is_match(&text) {
        return (text, false);
    }
    let mut groups: Vec<Vec<Part>> = vec![Vec::new()];
    let (mut at, mut word) = (0, 0); // word: where in the open group the last word begins
    while let Some(letter) = text[at..].chars().next() {
        let rest = &text[at + letter.len_utf8()..];
        let deep = groups.len();
        let open = groups.last_mut().expect("the text itself");
        if letter == '\\' {
            if let Some(next) = rest.chars().next() {
                open.push(Part::Text(format!("\\{next}")));
                at += 1 + next.len_utf8();
                continue;
            }
        }
        if letter == '(' && deep <= DEEPEST {
            groups.push(Vec::new());
            (at, word) = (at + 1, 0);
            continue;
        }
        if letter == ')' && deep > 1 {
            let parts = groups.pop().unwrap_or_default();
            let (long, weight) = compel_weight(rest).unwrap_or((0, 1.0));
            let open = groups.last_mut().expect("the text itself");
            open.push(Part::Group(vec![Part::Group(parts, 1.0), Part::Text(String::new())], weight));
            (at, word) = (at + 1 + long, open.len());
            continue;
        }
        if (letter == '+' || letter == '-') && open.len() > word {
            let many = signs(&text[at..], letter);
            if text[at + many..].chars().next().is_none_or(|next| next.is_whitespace() || ",)".contains(next)) {
                let taken = open.split_off(word);
                open.push(Part::Group(vec![Part::Group(taken, 1.0), Part::Text(String::new())], sign_weight(letter, many)));
                (at, word) = (at + many, open.len());
                continue;
            }
        }
        open.push(letter_as_text(letter));
        at += letter.len_utf8();
        if letter.is_whitespace() || letter == ',' {
            word = open.len();
        }
    }
    while groups.len() > 1 {
        // A bracket never closed is a letter.
        let parts = groups.pop().unwrap_or_default();
        let open = groups.last_mut().expect("the text itself");
        open.push(Part::Text("\\(".into()));
        open.extend(parts);
    }
    (inside(&groups[0], 1.0), true)
}

// ------------------------------------------------------------------ the programs

fn made(format: &'static str) -> Read {
    Read { format, words: None, negative: None, settings: Map::new(), loras: Vec::new(), other: Vec::new(), notes: Vec::new(), raw: String::new() }
}

fn put(settings: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    if let Some(value) = value.filter(|value| value.as_str() != Some("")) {
        settings.insert(key.into(), value);
    }
}

fn put_real(settings: &mut Map<String, Value>, key: &str, value: Option<f64>) {
    put(settings, key, value.map(|value| json!(value)));
}

fn seed(value: Option<Value>) -> Option<Value> {
    value.filter(|value| value.is_u64())
}

fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(|text| py::strip(text).to_string())
}

fn put_text(settings: &mut Map<String, Value>, key: &str, value: Option<&Value>) {
    put(settings, key, text(value).map(Value::from));
}

fn rest(found: &mut Read, given: &Map<String, Value>, used: &HashSet<&str>) {
    for (key, value) in given {
        if !used.contains(key.as_str()) && !shown(value).is_empty() {
            found.other.push(json!({"key": key, "value": shown(value)}));
        }
    }
}

fn listed(value: Option<&Value>) -> Vec<Value> {
    match value {
        Some(Value::String(text)) if !py::strip(text).is_empty() => text.split(',').map(|part| json!(py::strip(part))).collect(),
        Some(Value::Array(all)) => all.clone(),
        _ => Vec::new(),
    }
}

fn none_of(value: &Option<String>, nothing: &[&str]) -> bool {
    value.as_deref().is_none_or(|value| nothing.contains(&value))
}

fn swarm(given: &Map<String, Value>, size: (u32, u32)) -> Read {
    let mut found = made("swarmui");
    let mut used: HashSet<&str> = HashSet::from(["prompt", "negativeprompt", "steps", "cfgscale", "fluxguidancescale", "seed", "sampler", "scheduler", "model", "initimagecreativity"]);
    let mut words = text(given.get("prompt")).unwrap_or_default();
    // SwarmUI's words for one part of the pass or of the picture, not for all of it.
    if let Some(part) = pattern!(r"<(segment|object|region|clear|refiner|base|video|videoswap|extend|edit)[:>]").find(&words).map(|part| part.start()) {
        found.other.push(json!({"key": "prompt", "value": &words[part..]}));
        words = py::strip(&words[..part]).to_string();
    }
    found.words = Some(words);
    found.negative = Some(text(given.get("negativeprompt")).unwrap_or_default());
    let get = |key: &str| given.get(key);
    let raw = get("rawresolution").and_then(Value::as_str).and_then(sides);
    let shape = get("aspectratio").filter(|value| crate::library::truthy(Some(value))).map_or("Custom".into(), py::py_str);
    let sided = whole(get("sidelength")).is_some() && shape != "Custom";
    let (mut width, mut height) = (whole(get("width")), whole(get("height")));
    if let Some((one, other)) = raw {
        used.insert("rawresolution");
        (width, height) = (Some(json!(one)), Some(json!(other)));
    } else if sided || width.is_none() || height.is_none() {
        // Worked out by its own table of shapes: the picture says it, unless it was enlarged since.
        let plain = real(get("refinerupscale")).filter(|scale| *scale != 0.0).unwrap_or(1.0) == 1.0;
        (width, height) = if plain { (Some(json!(size.0)), Some(json!(size.1))) } else { (None, None) };
    }
    if let (Some(width), Some(height)) = (width.filter(|side| side.as_i64() != Some(0)), height.filter(|side| side.as_i64() != Some(0))) {
        used.extend(["width", "height"]);
        found.settings.insert("width".into(), width);
        found.settings.insert("height".into(), height);
    }
    let settings = &mut found.settings;
    put(settings, "steps", whole(get("steps")));
    put_real(settings, "cfg", real(get("cfgscale")));
    put_real(settings, "guidance", real(get("fluxguidancescale")));
    put(settings, "seed", seed(whole(get("seed"))));
    for key in ["sampler", "scheduler", "model"] {
        put_text(settings, key, get(key));
    }
    let vae = text(get("vae"));
    if !none_of(&vae, &["", "None", "Automatic"]) {
        used.insert("vae");
        settings.insert("vae".into(), json!(file_of(&vae.unwrap_or_default()).1.rsplit('/').next().unwrap_or("")));
    }
    if let Some(stop) = small(get("clipstopatlayer")).filter(|stop| *stop != 0) {
        used.insert("clipstopatlayer");
        settings.insert("clipSkip".into(), json!(stop.unsigned_abs()));
    }
    if let (Some(strength), Some(other)) = (real(get("variationseedstrength")).filter(|strength| *strength != 0.0), seed(whole(get("variationseed")))) {
        used.extend(["variationseed", "variationseedstrength"]);
        settings.insert("variation".into(), json!(strength));
        settings.insert("subseed".into(), other);
    }
    put_real(settings, "denoise", real(get("initimagecreativity")));
    let (scale, share) = (real(get("refinerupscale")).filter(|scale| *scale > 1.0), real(get("refinercontrolpercentage")).filter(|share| *share != 0.0));
    if let (Some(scale), Some(share), true) = (scale, share, none_of(&text(get("refinermodel")), &["", "(Use Base)"])) {
        used.extend(["refinerupscale", "refinercontrolpercentage", "refinerupscalemethod", "refinermodel"]);
        let method = text(get("refinerupscalemethod")).unwrap_or_default();
        let method = pattern!("^(model|pixel)-").replace(&method, "");
        settings.insert("hires".into(), json!({"scale": scale, "denoise": share, "upscaler": method, "steps": 0}));
    }
    let [names, weights, tencs, places] = ["loras", "loraweights", "loratencweights", "lorasectionconfinement"].map(|key| listed(get(key)));
    if !places.iter().any(|place| small(Some(place)).unwrap_or(0) > 0) {
        // One for a part of the picture stays with what is not used.
        used.extend(["loras", "loraweights", "loratencweights", "lorasectionconfinement"]);
        for (at, name) in names.iter().enumerate() {
            if let Some(name) = name.as_str().filter(|name| !name.is_empty()) {
                found.loras.push(lora(name, real(weights.get(at)), real(tencs.get(at))));
            }
        }
    }
    rest(&mut found, given, &used);
    found
}

fn fooocus(given: &Map<String, Value>) -> Read {
    let mut found = made("fooocus");
    let mut used: HashSet<&str> = HashSet::from([
        "full_prompt", "full_negative_prompt", "steps", "guidance_scale", "seed", "sampler", "scheduler", "base_model", "base_model_hash", "clip_skip",
        "resolution", "loras", "metadata_scheme",
    ]);
    let get = |key: &str| given.get(key);
    let mut side = |whole_of: &str, typed: &'static str| {
        // What the model was given: the words as typed with those of its styles.
        let all = get(whole_of).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).filter(|one| !py::strip(one).is_empty());
        let all = all.collect::<Vec<_>>().join(", ");
        let plain = text(get(typed)).unwrap_or_default();
        let said = if all.is_empty() { plain.clone() } else { all };
        if said == plain {
            used.insert(typed);
        }
        Some(said)
    };
    found.words = side("full_prompt", "prompt");
    found.negative = side("full_negative_prompt", "negative_prompt");
    let settings = &mut found.settings;
    if let Some((width, height)) = get("resolution").and_then(Value::as_str).and_then(sides) {
        settings.insert("width".into(), json!(width));
        settings.insert("height".into(), json!(height));
    }
    put(settings, "steps", whole(get("steps")));
    put_real(settings, "cfg", real(get("guidance_scale")));
    put(settings, "seed", seed(whole(get("seed"))));
    put_text(settings, "sampler", get("sampler"));
    put_text(settings, "scheduler", get("scheduler"));
    put_text(settings, "model", get("base_model"));
    put(settings, "clipSkip", whole(get("clip_skip")));
    let vae = text(get("vae"));
    if !none_of(&vae, &["", "Default (model)"]) {
        used.insert("vae");
        settings.insert("vae".into(), json!(vae));
    }
    if let Some(code) = text(get("base_model_hash")).filter(|code| !code.is_empty()) {
        found.other.push(json!({"key": "Model hash", "value": code}));
    }
    for one in get("loras").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_array).filter(|one| one.len() > 1) {
        if let Some(name) = one[0].as_str().filter(|name| !["", "None"].contains(name)) {
            found.loras.push(lora(name, real(one.get(1)), None));
        }
    }
    let combined = pattern!("^lora_combined_[0-9]+$");
    let listed = crate::library::truthy(get("loras"));
    for (key, value) in given.iter().filter(|(key, _)| combined.is_match(key)) {
        used.insert(key);
        let value = py::py_str(value);
        if let Some((name, weight)) = value.rsplit_once(" : ").filter(|(name, _)| !listed && !["", "None"].contains(name)) {
            found.loras.push(lora(name, real_of(weight), None));
        }
    }
    rest(&mut found, given, &used);
    found
}

/// A model's name: {"name"} now, {"model_name"} before InvokeAI 4.
fn invoke_name(value: Option<&Value>) -> Option<String> {
    let filled = |value: Option<&Value>| text(value).filter(|name| !name.is_empty());
    match value {
        Some(Value::Object(map)) => filled(map.get("name")).or_else(|| filled(map.get("model_name"))),
        value => filled(value),
    }
}

fn invoke(given: &Map<String, Value>) -> Read {
    let mut found = made("invokeai");
    let mut used: HashSet<&str> = HashSet::from([
        "positive_prompt", "negative_prompt", "positive_style_prompt", "negative_style_prompt", "width", "height", "steps", "seed", "scheduler", "model", "vae",
        "loras", "strength", "guidance", "metadata_version",
    ]);
    let get = |key: &str| given.get(key);
    let mut notes = Vec::new();
    let mut side = |key: &str, style: &str| {
        let said = text(get(key))?;
        let (mut words, all_of_it) = compel_words(&said);
        if !all_of_it && !notes.contains(&"compel") {
            notes.push("compel");
        }
        let two = text(get(style)).unwrap_or_default();
        if !two.is_empty() && two != said {
            words = [words, compel_words(&two).0].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(", ");
            if !notes.contains(&"two_texts") {
                notes.push("two_texts");
            }
        }
        Some(words)
    };
    found.words = side("positive_prompt", "positive_style_prompt");
    found.negative = side("negative_prompt", "negative_style_prompt");
    found.notes = notes;
    let settings = &mut found.settings;
    for key in ["width", "height", "steps"] {
        put(settings, key, whole(get(key)).filter(|value| value.as_u64().is_some_and(|value| value > 0)));
    }
    if let Some(cfg) = real(get("cfg_scale")) {
        used.insert("cfg_scale");
        settings.insert("cfg".into(), json!(cfg));
    }
    put_real(settings, "guidance", real(get("guidance")));
    put(settings, "seed", seed(whole(get("seed"))));
    if let Some(sampler) = text(get("scheduler")).filter(|sampler| !sampler.is_empty()) {
        // InvokeAI's schedulers that are named otherwise; "_k" at the end is Karras' schedule, else
        // diffusers' own spacing, which no schedule here is for certain.
        let name = sampler.strip_suffix("_k").unwrap_or(&sampler);
        let here = match name {
            "euler_a" => "euler_ancestral",
            "kdpm_2" => "dpm_2",
            "kdpm_2_a" => "dpm_2_ancestral",
            "unipc" => "uni_pc",
            name => name,
        };
        settings.insert("sampler".into(), json!(here));
        if name.len() < sampler.len() {
            settings.insert("scheduler".into(), json!("karras"));
        }
    }
    put(settings, "model", invoke_name(get("model")).map(Value::from));
    put(settings, "vae", invoke_name(get("vae")).map(Value::from));
    if let Some(skip) = small(get("clip_skip")).filter(|skip| *skip >= 0) {
        used.insert("clip_skip");
        if skip > 0 {
            settings.insert("clipSkip".into(), json!(skip.saturating_add(1))); // how many are left out there, which one is read here
        }
    }
    put_real(settings, "denoise", real(get("strength")));
    for one in get("loras").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_object) {
        let model = one.get("model").filter(|model| crate::library::truthy(Some(model))).or_else(|| one.get("lora"));
        if let Some(name) = invoke_name(model) {
            found.loras.push(lora(&name, real(one.get("weight")), None));
        }
    }
    rest(&mut found, given, &used);
    found
}

fn novelai(texts: &Texts) -> Option<Read> {
    let comment = texts("Comment")?;
    let given = match &comment {
        Value::String(text) => object(text)?,
        Value::Object(map) => map.clone(),
        _ => return None,
    };
    if !given.contains_key("uc") && !given.contains_key("prompt") {
        return None;
    }
    let mut found = made("novelai");
    let used: HashSet<&str> = HashSet::from([
        "prompt", "uc", "width", "height", "steps", "scale", "seed", "sampler", "noise_schedule", "strength", "v4_prompt", "v4_negative_prompt", "signed_hash", "n_samples",
    ]);
    let get = |key: &str| given.get(key);
    let mut other = Vec::new();
    let mut side = |plain: &str, block: &str, called: &str| {
        let caption = get(block).and_then(|block| block.get("caption"));
        let mut said = text(get(plain));
        if said.is_none() && plain == "prompt" {
            said = text(texts("Description").as_ref());
        }
        let base = text(caption.and_then(|caption| caption.get("base_caption"))).filter(|base| !base.is_empty());
        for (at, one) in caption.and_then(|caption| caption.get("char_captions")).and_then(Value::as_array).into_iter().flatten().enumerate() {
            if let Some(words) = text(one.get("char_caption")).filter(|words| !words.is_empty()) {
                other.push(json!({"key": format!("{called}, character {}", at + 1), "value": nai_words(&words)}));
            }
        }
        Some(nai_words(&base.or(said).unwrap_or_default()))
    };
    found.words = side("prompt", "v4_prompt", "prompt");
    found.negative = side("uc", "v4_negative_prompt", "negative");
    found.other = other;
    let settings = &mut found.settings;
    for key in ["width", "height", "steps"] {
        put(settings, key, whole(get(key)).filter(|value| value.as_u64().is_some_and(|value| value > 0)));
    }
    put_real(settings, "cfg", real(get("scale")));
    put(settings, "seed", seed(whole(get("seed"))));
    if let Some(sampler) = text(get("sampler")).filter(|sampler| !sampler.is_empty()) {
        let name = sampler.strip_prefix("k_").unwrap_or(&sampler);
        settings.insert("sampler".into(), json!(name.strip_suffix("_v3").unwrap_or(name)));
    }
    if let Some(schedule) = text(get("noise_schedule")).filter(|schedule| !schedule.is_empty()) {
        settings.insert("scheduler".into(), json!(if schedule == "native" { "normal" } else { &schedule }));
    }
    put_text(settings, "model", texts("Source").as_ref());
    put_real(settings, "denoise", real(get("strength")));
    rest(&mut found, &given, &used);
    found.raw = texts("hidden").or(Some(comment)).and_then(|raw| raw.as_str().map(str::to_string)).unwrap_or_default();
    Some(found)
}

/// The texts of a file by their names.
pub type Texts<'a> = dyn Fn(&str) -> Option<Value> + 'a;

/// What the texts of a file say when one of these programs wrote it. `said`: the one the A1111
/// family's would be in (PNG "parameters", or the comment in the EXIF).
pub fn read(texts: &Texts, said: &str, size: (u32, u32)) -> Option<Read> {
    if said.trim_start_matches(py::is_space).starts_with('{') {
        let given = object(said)?;
        let mut found = if let Some(Value::Object(params)) = given.get("sui_image_params") {
            swarm(params, size)
        } else if given.contains_key("base_model") && (given.contains_key("guidance_scale") || given.contains_key("full_prompt")) {
            fooocus(&given)
        } else {
            return None;
        };
        found.raw = said.to_string();
        return Some(found);
    }
    if !py::strip(said).is_empty() {
        return None;
    }
    if let Some(Value::String(invoked)) = texts("invokeai_metadata") {
        if let Some(given) = object(&invoked) {
            let mut found = invoke(&given);
            found.raw = invoked;
            return Some(found);
        }
    }
    let by = texts("Software").and_then(|by| by.as_str().map(|by| py::strip(by) == "NovelAI")).unwrap_or(false);
    if by { novelai(texts) } else { None }
}

fn object(text: &str) -> Option<Map<String, Value>> {
    if text.chars().count() > MAX_HIDDEN {
        return None;
    }
    match crate::picture_read::read_json(text) {
        Ok(Value::Object(found)) => Some(found),
        _ => None,
    }
}

// ------------------------------------------------------------------ the A1111 family's line

/// The rest of the A1111 family's line: `params` as library::read_parameters gives them, with what of
/// `other` has a setting here put in and taken out of `other`. Some(LoRAs) for a line of Fooocus, which
/// writes them beside the words.
pub fn a1111(params: &mut Map<String, Value>, other: &mut Vec<Value>) -> Option<Vec<Value>> {
    let line = |key: &str| other.iter().find(|one| one["key"] == key).and_then(|one| one["value"].as_str()).map(str::to_string);
    let mut used: Vec<&str> = Vec::new();
    let version = line("Version").unwrap_or_default();
    let mut loras = None;
    if version.starts_with("Fooocus") {
        if let Some(schedule) = line("Scheduler").filter(|schedule| !schedule.is_empty() && !crate::library::truthy(params.get("scheduler"))) {
            params.insert("scheduler".into(), json!(schedule));
            used.push("Scheduler");
        }
        let weights = line("Lora weights").unwrap_or_default();
        loras = Some(weights.split(", ").filter_map(|part| part.rsplit_once(": ")).filter(|(name, _)| !name.is_empty()).map(|(name, weight)| lora(name, real_of(weight), None)).collect());
        used.push("Lora weights");
    } else {
        let number = |key: &str| line(key).and_then(|text| real_of(&text));
        if let (Some(strength), Some(other)) = (number("Variation seed strength").filter(|strength| *strength != 0.0), seed(line("Variation seed").and_then(|text| whole_of(&text)))) {
            params.insert("variation".into(), json!(strength));
            params.insert("subseed".into(), other);
            used.extend(["Variation seed", "Variation seed strength"]);
        }
        let ensd = line("ENSD").and_then(|text| whole_of(&text));
        let written = line("RNG");
        let source = written.as_deref().unwrap_or("GPU");
        // The versions A1111, Forge and reForge write: "v1.10.1", "f2.0.1v1.10.1-previous-…", "neo". Where the
        // noise was drawn is written only when it is not the card.
        if ["GPU", "CPU", "NV"].contains(&source) && (written.is_some() || ensd.is_some() || pattern!(r"^([fv][0-9]+\.[0-9]|neo)").is_match(&version)) {
            params.insert("noise".into(), json!({"source": source, "ensd": ensd.unwrap_or(json!(0))}));
            used.extend(["RNG", "ENSD"]);
        }
        // Automatic is written where the sampler has no schedule of its own, and before 1.9 nothing was: even steps
        // of time, which is Normal here, and DDIM's own for DDIM.
        let sampler = params.get("sampler").and_then(Value::as_str).unwrap_or("").to_string();
        let unsaid = !crate::library::truthy(params.get("scheduler"));
        if params.get("scheduler").is_some_and(|schedule| schedule == "Automatic")
            || (unsaid && pattern!(r"^v1\.[0-8](\.|-|$)").is_match(&version) && !sampler.is_empty() && !sampler.ends_with(" Karras") && !sampler.ends_with(" Exponential"))
        {
            params.insert("scheduler".into(), json!(if sampler.starts_with("DDIM") { "DDIM" } else { "Normal" }));
        }
        let mut options = Map::new();
        if sampler.starts_with("DPM++ 3M SDE") && pattern!(r"^([fv][0-9]+\.[0-9]|neo)").is_match(&version) {
            options.insert("discardsigma".into(), json!(true)); // it does that for this sampler unasked and unsaid
        }
        if line("Discard penultimate sigma").as_deref() == Some("True") {
            options.insert("discardsigma".into(), json!(true));
            used.push("Discard penultimate sigma");
        }
        if let Some(share) = number("Skip Early CFG").filter(|share| *share > 0.0) {
            options.insert("skipcfg".into(), json!({"share": share}));
            used.push("Skip Early CFG");
        }
        if !options.is_empty() {
            params.insert("options".into(), Value::Object(options));
        }
        let denoise = number("Denoising strength");
        let side = |key: &str| params.get(key).and_then(Value::as_f64).filter(|side| *side != 0.0);
        let scale = number("Hires upscale").or_else(|| {
            // One side left at 0 follows the other; both given, the picture covers them and is cut.
            let to = sides(&line("Hires resize")?)?;
            Some(py::round_to((to.0 as f64 / side("width")?).max(to.1 as f64 / side("height")?), 3))
        });
        if let (Some(scale), Some(denoise)) = (scale.filter(|scale| *scale != 0.0), denoise) {
            // Its own steps, or as many as the first pass: all of them, at any strength.
            let steps = line("Hires steps").and_then(|text| whole_of(&text)).filter(|steps| steps.as_i64() != Some(0));
            let steps = steps.or_else(|| params.get("steps").cloned()).unwrap_or(json!(0));
            params.insert("hires".into(), json!({"scale": scale, "denoise": denoise, "upscaler": line("Hires upscaler").unwrap_or_default(), "steps": steps}));
            used.extend(["Hires upscale", "Hires resize", "Hires steps", "Hires upscaler", "Denoising strength"]);
        } else if let Some(denoise) = denoise {
            params.insert("denoise".into(), json!(denoise));
            used.push("Denoising strength");
        }
    }
    other.retain(|one| !used.iter().any(|key| one["key"] == *key));
    loras
}

/// The sampling options of a request for what a file says of the noise and of reForge's settings.
pub fn options_of(settings: &Map<String, Value>) -> Option<Value> {
    let mut options = settings.get("options").and_then(Value::as_object).cloned().unwrap_or_default();
    if let Some(noise) = settings.get("noise") {
        options.insert("a1111noise".into(), noise.clone());
    }
    (!options.is_empty()).then_some(Value::Object(options))
}

/// This host's name of the upscaler a file says, None for one it does not have (those of the latent).
pub fn upscaler_here(wanted: &str, names: &[String]) -> Option<String> {
    let short = |name: &str| {
        let name = name.replace('\\', "/").rsplit('/').next().unwrap_or("").to_lowercase();
        pattern!(r"\.(safetensors|pth|pt|bin)$").replace(&name, "").into_owned()
    };
    let wanted = short(wanted);
    // A1111's names of the upscalers it brings, and their files'.
    let file = match wanted.as_str() {
        "" => return None,
        "none" => "lanczos",
        "r-esrgan 4x+" => "realesrgan_x4plus",
        "r-esrgan 4x+ anime6b" => "realesrgan_x4plus_anime_6b",
        "r-esrgan 2x+" => "realesrgan_x2plus",
        same => same,
    };
    names.iter().find(|name| [wanted.as_str(), file].contains(&short(name).as_str())).cloned()
}

// ------------------------------------------------------------------ hidden in the picture

/// The text hidden in the lowest bits of a picture's alpha, down its columns, as NovelAI writes it
/// and the A1111 extension sd_webui_stealth_pnginfo does: NovelAI's texts, or "parameters", the A1111
/// family's. Empty for none.
pub fn hidden(opened: &pictures::Opened) -> Map<String, Value> {
    let none = Map::new();
    let (width, height) = (opened.rgb.width as usize, opened.rgb.height as usize);
    let Some(alpha) = opened.alpha.as_ref().filter(|alpha| width * height >= 8 * 32 && alpha.len() == width * height) else { return none };
    let taken = |at: usize, count: usize| -> Vec<u8> {
        (at..at + count).map(|byte| (0..8).fold(0u8, |made, bit| { let place = byte * 8 + bit; made << 1 | alpha[place % height * width + place / height] & 1 })).collect()
    };
    let kind = taken(0, 15);
    if kind != b"stealth_pngcomp" && kind != b"stealth_pnginfo" {
        return none;
    }
    let size = taken(15, 4).iter().fold(0usize, |made, byte| made << 8 | usize::from(*byte)) / 8;
    if size > MAX_HIDDEN.min(alpha.len() / 8 - 19) {
        return none;
    }
    let mut body = taken(19, size);
    if kind == b"stealth_pngcomp" {
        let mut unpacked = Vec::new();
        if flate2::read::GzDecoder::new(body.as_slice()).take(MAX_HIDDEN as u64 + 1).read_to_end(&mut unpacked).is_err() || unpacked.len() > MAX_HIDDEN {
            return none;
        }
        body = unpacked;
    }
    let Ok(text) = String::from_utf8(body) else { return none };
    if let Some(mut found) = object(&text).filter(|found| found.contains_key("Comment")) {
        found.insert("Software".into(), json!("NovelAI"));
        found.insert("hidden".into(), json!(text));
        return found;
    }
    Map::from_iter([("parameters".to_string(), json!(text))])
}
