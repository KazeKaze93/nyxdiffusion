//! Themes of the page made by others: JSON files in the data folder's "themes" folder and in the
//! "themes" folder of an add-on that is on.
//!
//! A theme is {"name": "...", "base": "dark" or "light", "tokens": {"background": "222 18% 9%",
//! "primary": "#f97316", ...}}. Its base is the built-in theme it starts from; its tokens change
//! some of the page's colour variables (TOKENS, the names in ui/src/index.css without their "--"),
//! each as the page writes them (hue, saturation and lightness: "24 95% 53%") or as a hex colour,
//! which is turned into that. A name the page does not have, or a value it cannot read, is left
//! out: a theme only ever sets colours.
//!
//! A theme may bring sounds of its own for the page's sounds (SOUNDS): {"sounds": {"done":
//! "chime.ogg"}}, each a plain file name beside the theme's file, of a kind a browser plays
//! (SOUND_ENDINGS) and at most MOST_SOUND_BYTES; the page asks for them by `sound`. A sound it
//! does not bring, or one that cannot be used, is the page's own.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::addons::Addons;
use crate::locales::{json_files, read_json};

const TOKENS: [&str; 68] = [
    "background", "foreground", "canvas", "card", "card-foreground", "popover", "popover-foreground",
    "primary", "primary-foreground", "secondary", "secondary-foreground", "muted", "muted-foreground",
    "accent", "accent-foreground", "destructive", "destructive-foreground", "border", "input", "ring",
    "found", "chosen", "mask", "warning", "region-1", "region-2", "region-3", "region-4", "primary-text",
    "hand",
    // The redesign's (2026-12) surfaces, states and the colours of the picture tools.
    "rail", "sunken", "raised", "faint", "placeholder", "selected", "selected-foreground", "primary-hover",
    "chosen-foreground", "chosen-soft", "chosen-text", "divider", "warning-foreground", "success", "disabled", "disabled-foreground",
    "progress", "shadow", "highlight", "overlay", "on-overlay", "temp-cool", "temp-warm",
    "tint-green", "tint-magenta", "range-red", "range-orange", "range-yellow", "range-green", "range-aqua",
    "range-blue", "range-purple", "range-magenta", "light-warm", "light-white", "light-blue", "light-orange",
    "light-violet",
];
const CATEGORIES: u32 = 30; // cat-0 … cat-29
const MOST_THEMES: usize = 100;
const MOST_BYTES: u64 = 64 * 1024;
const MAX_NAME: usize = 60;
/// The page's sounds (ui/src/lib/sounds.ts).
pub const SOUNDS: [&str; 4] = ["done", "failed", "pick", "keep"];
const SOUND_ENDINGS: [&str; 4] = ["wav", "ogg", "mp3", "flac"];
const MOST_SOUND_BYTES: u64 = 2 * 1024 * 1024;
static HSL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*(\d{1,3}(?:\.\d+)?)\s+(\d{1,3}(?:\.\d+)?)%\s+(\d{1,3}(?:\.\d+)?)%\s*$").unwrap());
static HEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\s*$").unwrap());

fn is_token(name: &str) -> bool {
    TOKENS.contains(&name)
        || name.strip_prefix("cat-").and_then(|number| number.parse::<u32>().ok().filter(|n| n.to_string() == number)).is_some_and(|n| n < CATEGORIES)
}

/// A number as C's %g writes it (six significant digits, no trailing zeros), as the themes
/// written so far were.
fn general(value: f64) -> String {
    if value == 0.0 {
        return "0".into();
    }
    let scientific = format!("{value:.5e}");
    let (mantissa, exponent) = scientific.split_once('e').unwrap();
    let exponent: i32 = exponent.parse().unwrap();
    let trim = |text: &str| -> String {
        if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.').to_string() } else { text.to_string() }
    };
    if (-4..6).contains(&exponent) {
        trim(&format!("{value:.*}", (5 - exponent) as usize))
    } else {
        format!("{}e{}{:02}", trim(mantissa), if exponent < 0 { '-' } else { '+' }, exponent.abs())
    }
}

/// Red, green and blue (0 to 1) as hue, lightness and saturation, as Python's colorsys has them.
fn hls(red: f64, green: f64, blue: f64) -> (f64, f64, f64) {
    let (most, least) = (red.max(green).max(blue), red.min(green).min(blue));
    let lightness = (most + least) / 2.0;
    if most == least {
        return (0.0, lightness, 0.0);
    }
    let span = most - least;
    let saturation = if lightness <= 0.5 { span / (most + least) } else { span / (2.0 - most - least) };
    let (r, g, b) = ((most - red) / span, (most - green) / span, (most - blue) / span);
    let hue = if red == most {
        b - g
    } else if green == most {
        2.0 + r - b
    } else {
        4.0 + g - r
    };
    ((hue / 6.0).rem_euclid(1.0), lightness, saturation)
}

/// A colour as the page's variables hold it ("24 95% 53%"), from that or a hex colour; None for
/// anything else.
pub fn colour(value: &Value) -> Option<String> {
    let given = value.as_str()?;
    if let Some(found) = HSL.captures(given) {
        let part = |index: usize| found[index].parse::<f64>().unwrap();
        let (hue, saturation, lightness) = (part(1), part(2), part(3));
        if hue > 360.0 || saturation > 100.0 || lightness > 100.0 {
            return None;
        }
        return Some(format!("{} {}% {}%", general(hue), general(saturation), general(lightness)));
    }
    let digits = HEX.captures(given)?[1].to_string();
    let digits = if digits.len() == 3 { digits.chars().flat_map(|c| [c, c]).collect() } else { digits };
    let channel = |start: usize| u8::from_str_radix(&digits[start..start + 2], 16).unwrap() as f64 / 255.0;
    let (hue, lightness, saturation) = hls(channel(0), channel(2), channel(4));
    let whole = |value: f64| general(value.round_ties_even());
    Some(format!("{} {}% {}%", whole(hue * 360.0), whole(saturation * 100.0), whole(lightness * 100.0)))
}

/// A theme as a file gave it, usable: {"name", "base", "tokens"}; None when it is no theme (not
/// an object, or no colour of it can be read).
pub fn clean(given: &Value, fallback_name: &str) -> Option<Map<String, Value>> {
    let given = given.as_object()?;
    let mut tokens = Map::new();
    if let Some(Value::Object(raw)) = given.get("tokens") {
        for (key, value) in raw {
            let name = key.trim().trim_start_matches('-');
            if let (true, Some(read)) = (is_token(name), colour(value)) {
                tokens.insert(name.to_string(), Value::String(read));
            }
        }
    }
    if tokens.is_empty() {
        return None;
    }
    let name = given.get("name").and_then(Value::as_str).filter(|name| !name.trim().is_empty()).unwrap_or(fallback_name);
    let base = given.get("base").and_then(Value::as_str).filter(|base| ["dark", "light"].contains(base)).unwrap_or("dark");
    let mut made = Map::new();
    made.insert("name".into(), Value::String(name.trim().chars().take(MAX_NAME).collect()));
    made.insert("base".into(), Value::String(base.into()));
    made.insert("tokens".into(), Value::Object(tokens));
    Some(made)
}

/// POST /themes/import?name=…, the file as the body: a theme put into the data folder's themes,
/// under a name of its own when that one is taken. It is kept as it was given (its comments and
/// sounds too), once it reads as a theme.
pub fn answer_import(data: &Path, name: &str, bytes: &[u8]) -> (u16, Value) {
    let refuse = |why: &str| (400, serde_json::json!({"error": why}));
    let base = name.replace('\\', "/");
    let base = base.rsplit('/').next().unwrap_or("");
    let given = base.strip_suffix(".json").unwrap_or(base);
    let stem: String = given.chars().map(|c| if c.is_alphanumeric() || " -_".contains(c) { c } else { '-' }).take(60).collect();
    let stem = Some(stem.trim().trim_matches('-').to_string()).filter(|stem| !stem.is_empty()).unwrap_or_else(|| "theme".into());
    if bytes.len() as u64 > MOST_BYTES {
        return refuse("That file is too large.");
    }
    let text = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    if serde_json::from_slice::<Value>(text).ok().and_then(|given| clean(&given, &stem)).is_none() {
        return refuse("This file is not a theme: a theme is a .json file with its colours under \"tokens\".");
    }
    let folder = data.join("themes");
    let mut place = folder.join(format!("{stem}.json"));
    let mut again = 2;
    while place.exists() {
        place = folder.join(format!("{stem}-{again}.json"));
        again += 1;
    }
    if std::fs::create_dir_all(&folder).and_then(|_| std::fs::write(&place, text)).is_err() {
        return (500, serde_json::json!({"error": "The theme could not be saved."}));
    }
    let file = place.clone();
    let added = found(data).into_iter().find(|one| one["id"].as_str() == file.file_stem().and_then(|stem| stem.to_str()));
    (200, serde_json::json!({"theme": added}))
}

/// `themes._read`: a theme file, or None.
pub fn read(path: &Path) -> Option<Map<String, Value>> {
    clean(&read_json(path, MOST_BYTES)?, &stem(path))
}

fn stem(path: &Path) -> String {
    path.file_stem().and_then(|stem| stem.to_str()).unwrap_or("").to_string()
}

/// A theme's sounds that can be used, by name: each a plain file name beside the theme's file
/// (`folder`), of a kind in SOUND_ENDINGS, there, a file and not a link (so it cannot lead out of
/// the folder), and small enough.
pub fn sound_files(given: &Value, folder: &Path) -> Vec<(&'static str, PathBuf)> {
    let Some(Value::Object(sounds)) = given.get("sounds") else { return Vec::new() };
    let mut usable = Vec::new();
    for name in SOUNDS {
        let Some(file) = sounds.get(name).and_then(Value::as_str) else { continue };
        // Its own last part: no folder, drive or "..".
        let plain = Path::new(file).file_name().and_then(|one| one.to_str()) == Some(file);
        let ending = Path::new(file).extension().and_then(|one| one.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
        if !plain || !SOUND_ENDINGS.contains(&ending.as_str()) {
            continue;
        }
        let path = folder.join(file);
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        if meta.is_file() && meta.len() <= MOST_SOUND_BYTES {
            usable.push((name, path));
        }
    }
    usable
}

/// Every theme file: (path, id, the add-on's name or "").
fn places(data: &Path) -> Vec<(PathBuf, String, String)> {
    let mut places: Vec<(PathBuf, String, String)> = json_files(&data.join("themes"))
        .into_iter()
        .map(|path| {
            let id = stem(&path);
            (path, id, String::new())
        })
        .collect();
    for file in Addons::of(data).files("themes", ".json") {
        let id = format!("{}/{}", file.id, stem(&file.path));
        places.push((file.path, id, file.label));
    }
    places
}

/// The themes of the data folder's themes/, then those of the add-ons that are on, each {"id",
/// "name", "base", "tokens", "from", "sounds"}: "from" is "" for one of the folder and the add-on's
/// name for one of an add-on, "sounds" the names of the sounds it brings. The id is the file's for
/// the first and "<add-on id>/<file>" for the others.
pub fn found(data: &Path) -> Vec<Value> {
    let mut made = Vec::new();
    for (path, id, from) in places(data) {
        let Some(given) = read_json(&path, MOST_BYTES) else { continue };
        if let Some(mut theme) = clean(&given, &stem(&path)) {
            theme.insert("id".into(), json!(id));
            theme.insert("from".into(), json!(from));
            let folder = path.parent().unwrap_or(Path::new("."));
            let sounds: Vec<&str> = sound_files(&given, folder).into_iter().map(|(name, _)| name).collect();
            theme.insert("sounds".into(), json!(sounds));
            made.push(Value::Object(theme));
        }
        if made.len() >= MOST_THEMES {
            break;
        }
    }
    made
}

/// The file of a sound a theme brings: the theme by its id as `found` gives it, a usable theme
/// among the first MOST_THEMES; None when it has no such sound.
pub fn sound(data: &Path, id: &str, name: &str) -> Option<PathBuf> {
    let mut usable = 0;
    for (path, theme, _) in places(data) {
        let Some(given) = read_json(&path, MOST_BYTES) else { continue };
        if clean(&given, &stem(&path)).is_none() {
            continue;
        }
        usable += 1;
        if usable > MOST_THEMES {
            return None;
        }
        if theme == id {
            let folder = path.parent()?;
            return sound_files(&given, folder).into_iter().find(|(one, _)| *one == name).map(|(_, file)| file);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_are_read_as_the_page_writes_them() {
        assert_eq!(colour(&json!("24 95% 53%")).unwrap(), "24 95% 53%");
        assert_eq!(colour(&json!(" 210.5 40%  8% ")).unwrap(), "210.5 40% 8%");
        assert_eq!(colour(&json!("#ff0000")).unwrap(), "0 100% 50%");
        assert_eq!(colour(&json!("#fff")).unwrap(), "0 0% 100%");
        assert_eq!(colour(&json!("#e0f2fe")).unwrap(), "204 94% 94%");
        assert_eq!(colour(&json!("#0ea5e9")).unwrap(), "199 89% 48%");
        assert_eq!(colour(&json!("0.00001 1.50 33.3333333%")), None, "the saturation lacks its %");
        assert_eq!(colour(&json!("0.00001 1.50% 33.3333333%")).unwrap(), "1e-05 1.5% 33.3333%");
        for wrong in [json!("400 10% 10%"), json!("10 10 10"), json!("red"), json!("#12345"), json!("url(x)"), json!(12), json!(null)] {
            assert!(colour(&wrong).is_none(), "{wrong}");
        }
    }

    #[test]
    fn a_theme_sets_only_the_colours_the_page_has() {
        let made = clean(&json!({"name": "  Sea ", "base": "light", "tokens": {
            "--background": "#e0f2fe", "primary": "199 89% 48%", "font-family": "Comic Sans", "card": "url(evil)", "cat-3": "#0f0", "cat-30": "#0f0"}}), "").unwrap();
        assert_eq!(Value::Object(made), json!({"name": "Sea", "base": "light", "tokens": {"background": "204 94% 94%", "primary": "199 89% 48%", "cat-3": "120 100% 50%"}}));
        assert_eq!(clean(&json!({"tokens": {"primary": "#000"}}), "file").unwrap()["base"], "dark");
        assert_eq!(clean(&json!({"tokens": {"primary": "#000"}, "base": "blue"}), "file").unwrap()["name"], "file");
        assert!(clean(&json!({"name": "Nothing", "tokens": {"font": "x"}}), "").is_none());
        assert!(clean(&json!(["not", "a", "theme"]), "").is_none());
    }

    #[test]
    fn the_redesigns_colours_are_set_too_but_not_its_sizes() {
        let made = clean(&json!({"name": "Deep", "tokens": {
            "rail": "#101010", "raised": "224 12% 14%", "selected-foreground": "#fff", "range-aqua": "180 65% 45%",
            "elevation-1": "0 1px 2px black", "text-sm": "13px", "duration-base": "200ms", "radius-panel": "12px", "rail-width": "76px"}}), "").unwrap();
        assert_eq!(made["tokens"], json!({"rail": "0 0% 6%", "raised": "224 12% 14%", "selected-foreground": "0 0% 100%", "range-aqua": "180 65% 45%"}));
        // Every colour token of the page is one a theme may set, and the list has no name twice.
        let css = include_str!("../../../ui/src/index.css");
        for name in TOKENS {
            assert!(css.contains(&format!("--{name}: ")), "{name} is not in index.css");
        }
        let mut sorted = TOKENS.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), TOKENS.len());
    }

    #[test]
    fn a_theme_is_taken_in_under_a_name_of_its_own() {
        let data = std::env::temp_dir().join(format!("nyxd-themes-import-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let dusk = json!({"name": "Dusk", "base": "light", "tokens": {"--primary": "#ff0055"}}).to_string();
        for (name, id) in [("dusk.json", "dusk"), ("dusk.json", "dusk-2"), ("C:\\up\\../night:sky.json", "night-sky"), ("..", "theme")] {
            let (status, answer) = answer_import(&data, name, dusk.as_bytes());
            assert_eq!((status, answer["theme"]["id"].as_str(), answer["theme"]["name"].as_str()), (200, Some(id), Some("Dusk")), "{name}");
        }
        // With a byte-order mark, as Notepad writes it.
        assert_eq!(answer_import(&data, "bom.json", &[b"\xef\xbb\xbf", dusk.as_bytes()].concat()).0, 200);
        for wrong in ["", "{", "[]", "{\"name\": \"x\"}", "{\"tokens\": {\"nothing\": 1}}"] {
            assert_eq!(answer_import(&data, "wrong.json", wrong.as_bytes()).0, 400, "{wrong}");
        }
        assert_eq!(answer_import(&data, "long.json", &vec![b' '; MOST_BYTES as usize + 1]).0, 400);
        assert_eq!(std::fs::read_dir(data.join("themes")).unwrap().count(), 5);
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn the_folder_then_the_addons() {
        let data = crate::tests::scratch("themes");
        let folder = data.join("themes");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("sea.json"), json!({"name": "Sea", "base": "light", "tokens": {"primary": "#0ea5e9"}}).to_string()).unwrap();
        std::fs::write(folder.join("broken.json"), "{not json").unwrap();
        std::fs::write(folder.join("notes.txt"), "not a theme").unwrap();
        assert_eq!(found(&data), [json!({"name": "Sea", "base": "light", "tokens": {"primary": "199 89% 48%"}, "id": "sea", "from": "", "sounds": []})]);
        let pack = crate::addons::tests::make(&data, "night-pack", "Night pack", true);
        std::fs::create_dir_all(pack.join("themes")).unwrap();
        std::fs::write(pack.join("themes").join("plum.json"), json!({"name": "Plum", "tokens": {"primary": "#7e22ce"}}).to_string()).unwrap();
        let listed: Vec<_> = found(&data).iter().map(|one| (one["id"].as_str().unwrap().to_string(), one["from"].as_str().unwrap().to_string())).collect();
        assert_eq!(listed, [("sea".to_string(), String::new()), ("night-pack/plum".to_string(), "Night pack".to_string())]);
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn a_theme_brings_the_sounds_it_can() {
        let data = crate::tests::scratch("theme-sounds");
        let folder = data.join("themes");
        std::fs::create_dir_all(folder.join("deeper")).unwrap();
        for (name, size) in [("chime.ogg", 10), ("BUZZ.WAV", 10), ("note.txt", 10), ("big.mp3", MOST_SOUND_BYTES + 1), ("edge.flac", MOST_SOUND_BYTES)] {
            std::fs::write(folder.join(name), vec![1u8; size as usize]).unwrap();
        }
        std::fs::write(folder.join("deeper").join("in.wav"), b"x").unwrap();
        std::fs::create_dir_all(folder.join("dir.wav")).unwrap();
        let theme = json!({"name": "Bells", "tokens": {"primary": "#123456"}, "sounds": {
            "done": "chime.ogg", "failed": "BUZZ.WAV", "pick": "edge.flac", "keep": "big.mp3", "other": "chime.ogg"}});
        std::fs::write(folder.join("bells.json"), theme.to_string()).unwrap();
        let wrong = json!({"name": "Wrong", "tokens": {"primary": "#123456"}, "sounds": {
            "done": "deeper/in.wav", "failed": "..\\bells.json", "pick": "note.txt", "keep": "dir.wav"}});
        std::fs::write(folder.join("wrong.json"), wrong.to_string()).unwrap();
        std::fs::write(folder.join("odd.json"), json!({"tokens": {"primary": "#000"}, "sounds": ["chime.ogg"]}).to_string()).unwrap();
        std::fs::write(folder.join("plain.json"), json!({"tokens": {"primary": "#000"}, "sounds": {"done": 5, "pick": "", "keep": "missing.ogg"}}).to_string()).unwrap();
        // A file that is no theme brings nothing either.
        std::fs::write(folder.join("nocolour.json"), json!({"tokens": {}, "sounds": {"done": "chime.ogg"}}).to_string()).unwrap();
        let sounds: Vec<(String, Value)> = found(&data).iter().map(|one| (one["id"].as_str().unwrap().to_string(), one["sounds"].clone())).collect();
        assert_eq!(sounds, [
            ("bells".to_string(), json!(["done", "failed", "pick"])),
            ("odd".to_string(), json!([])),
            ("plain".to_string(), json!([])),
            ("wrong".to_string(), json!([])),
        ]);
        assert_eq!(sound(&data, "bells", "done"), Some(folder.join("chime.ogg")));
        assert_eq!(sound(&data, "bells", "failed"), Some(folder.join("BUZZ.WAV")));
        assert_eq!(sound(&data, "bells", "keep"), None, "too big");
        assert_eq!(sound(&data, "bells", "other"), None);
        assert_eq!(sound(&data, "nocolour", "done"), None);
        assert_eq!(sound(&data, "missing", "done"), None);
        for name in SOUNDS {
            assert_eq!(sound(&data, "wrong", name), None, "{name}");
        }
        // An add-on's theme: its sounds beside it, asked for by its id.
        let pack = crate::addons::tests::make(&data, "bell-pack", "Bell pack", true);
        std::fs::create_dir_all(pack.join("themes")).unwrap();
        std::fs::write(pack.join("themes").join("ring.wav"), b"RIFF").unwrap();
        std::fs::write(pack.join("themes").join("tin.json"), json!({"tokens": {"primary": "#abc"}, "sounds": {"pick": "ring.wav"}}).to_string()).unwrap();
        assert_eq!(sound(&data, "bell-pack/tin", "pick"), Some(pack.join("themes").join("ring.wav")));
        assert_eq!(sound(&data, "tin", "pick"), None);
        let _ = std::fs::remove_dir_all(data);
    }
}
