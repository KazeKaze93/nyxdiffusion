//! Themes of the page made by others: JSON files in the data folder's "themes" folder and in the
//! "themes" folder of an add-on that is on.
//!
//! A theme is {"name": "...", "base": "dark" or "light", "tokens": {"background": "222 18% 9%",
//! "primary": "#f97316", ...}}. Its base is the built-in theme it starts from; its tokens change
//! some of the page's colour variables (TOKENS, the names in ui/src/index.css without their "--"),
//! each as the page writes them (hue, saturation and lightness: "24 95% 53%") or as a hex colour,
//! which is turned into that. A name the page does not have, or a value it cannot read, is left
//! out: a theme only ever sets colours.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::addons::Addons;
use crate::locales::{json_files, read_json};

const TOKENS: [&str; 30] = [
    "background", "foreground", "canvas", "card", "card-foreground", "popover", "popover-foreground",
    "primary", "primary-foreground", "secondary", "secondary-foreground", "muted", "muted-foreground",
    "accent", "accent-foreground", "destructive", "destructive-foreground", "border", "input", "ring",
    "found", "chosen", "mask", "warning", "region-1", "region-2", "region-3", "region-4", "primary-text",
    "hand",
];
const CATEGORIES: u32 = 30; // cat-0 … cat-29
const MOST_THEMES: usize = 100;
const MOST_BYTES: u64 = 64 * 1024;
const MAX_NAME: usize = 60;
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

/// `themes._read`: a theme file, or None.
pub fn read(path: &Path) -> Option<Map<String, Value>> {
    clean(&read_json(path, MOST_BYTES)?, &stem(path))
}

fn stem(path: &Path) -> String {
    path.file_stem().and_then(|stem| stem.to_str()).unwrap_or("").to_string()
}

/// The themes of the data folder's themes/, then those of the add-ons that are on, each {"id",
/// "name", "base", "tokens", "from"}: "from" is "" for one of the folder and the add-on's name
/// for one of an add-on. The id is the file's for the first and "<add-on id>/<file>" for the others.
pub fn found(data: &Path) -> Vec<Value> {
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
    let mut made = Vec::new();
    for (path, id, from) in places {
        if let Some(mut theme) = read_json(&path, MOST_BYTES).and_then(|given| clean(&given, &stem(&path))) {
            theme.insert("id".into(), json!(id));
            theme.insert("from".into(), json!(from));
            made.push(Value::Object(theme));
        }
        if made.len() >= MOST_THEMES {
            break;
        }
    }
    made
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
    fn the_folder_then_the_addons() {
        let data = crate::tests::scratch("themes");
        let folder = data.join("themes");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("sea.json"), json!({"name": "Sea", "base": "light", "tokens": {"primary": "#0ea5e9"}}).to_string()).unwrap();
        std::fs::write(folder.join("broken.json"), "{not json").unwrap();
        std::fs::write(folder.join("notes.txt"), "not a theme").unwrap();
        assert_eq!(found(&data), [json!({"name": "Sea", "base": "light", "tokens": {"primary": "199 89% 48%"}, "id": "sea", "from": ""})]);
        let pack = crate::addons::tests::make(&data, "night-pack", "Night pack", true);
        std::fs::create_dir_all(pack.join("themes")).unwrap();
        std::fs::write(pack.join("themes").join("plum.json"), json!({"name": "Plum", "tokens": {"primary": "#7e22ce"}}).to_string()).unwrap();
        let listed: Vec<_> = found(&data).iter().map(|one| (one["id"].as_str().unwrap().to_string(), one["from"].as_str().unwrap().to_string())).collect();
        assert_eq!(listed, [("sea".to_string(), String::new()), ("night-pack/plum".to_string(), "Night pack".to_string())]);
        let _ = std::fs::remove_dir_all(data);
    }
}
