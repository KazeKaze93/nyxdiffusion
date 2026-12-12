//! The LUTs there are, read only, as nyxdiffusion/luts.py finds them (`Luts.find`): those taken
//! in (luts/index.json, each with its table luts/<id>.npy) and the .cube files of the add-ons
//! that are on, whose id is worked out of the file (`read_cube`, `content_id`). Only for saying
//! which LUT a recipe's look uses that is not here; taking LUTs in, deleting them and applying
//! them stay with the engine. tests/test_recipes_use_rust.py holds the two to one answer.

use std::collections::HashSet;
use std::path::Path;

use regex::Regex;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::addons::Addons;
use crate::py;

const MAX_FILE: usize = 64 * 1024 * 1024;
const MAX_3D: f64 = 129.0;
const MAX_1D: f64 = 65536.0;

fn id_pattern() -> &'static Regex {
    static ID: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    ID.get_or_init(|| Regex::new(r"^[0-9a-f]{16}$").expect("the pattern is right"))
}

/// `luts.is_id`.
pub fn is_id(value: &str) -> bool {
    py::matches(id_pattern(), value)
}

/// The ids of every LUT there is.
pub fn ids(data: &Path) -> HashSet<String> {
    let folder = data.join("luts");
    let mut found = HashSet::new();
    if let Ok(raw) = std::fs::read(folder.join("index.json")) {
        if let Ok(Value::Object(saved)) = std::str::from_utf8(&raw).map_or(Ok(Value::Null), serde_json::from_str::<Value>) {
            for entry in saved.get("luts").and_then(Value::as_array).into_iter().flatten() {
                if let Some(id) = entry.get("id").and_then(Value::as_str) {
                    if is_id(id) && folder.join(format!("{id}.npy")).is_file() {
                        found.insert(id.to_string());
                    }
                }
            }
        }
    }
    for file in Addons::of(data).files("luts", ".cube") {
        if let Some(id) = std::fs::read(&file.path).ok().and_then(|data| content_id(&data)) {
            found.insert(id);
        }
    }
    found
}

/// `str.splitlines()`.
fn lines(text: &str) -> Vec<&str> {
    let mut found = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        if matches!(c, '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{1c}' | '\u{1d}' | '\u{1e}' | '\u{85}' | '\u{2028}' | '\u{2029}') {
            found.push(&text[start..at]);
            let mut end = at + c.len_utf8();
            if c == '\r' {
                if let Some(&(next, '\n')) = chars.peek() {
                    chars.next();
                    end = next + 1;
                }
            }
            start = end;
        }
    }
    if start < text.len() {
        found.push(&text[start..]);
    }
    found
}

/// `str.split()`.
fn words(text: &str) -> Vec<&str> {
    text.split(py::is_space).filter(|word| !word.is_empty()).collect()
}

fn three(given: &[&str]) -> Option<[f64; 3]> {
    let values: Vec<f64> = given.iter().map(|word| py::float(word)).collect::<Option<_>>()?;
    (values.len() == 3 && values.iter().all(|value| value.is_finite())).then(|| [values[0], values[1], values[2]])
}

/// `content_id(read_cube(data))`, or None for a file read_cube refuses.
pub fn content_id(data: &[u8]) -> Option<String> {
    if data.is_empty() || data.len() > MAX_FILE {
        return None;
    }
    let text = std::str::from_utf8(data).ok()?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let all = lines(text);
    let mut sizes: Vec<(&str, usize)> = Vec::new();
    let (mut low, mut high) = ([0.0f64; 3], [1.0f64; 3]);
    let mut start = all.len();
    for (at, line) in all.iter().enumerate() {
        let said = words(line.split('#').next().unwrap_or(""));
        let Some(head) = said.first() else { continue };
        if !head.chars().next().is_some_and(char::is_alphabetic) {
            start = at;
            break;
        }
        match *head {
            "LUT_3D_SIZE" | "LUT_1D_SIZE" => {
                let (kind, limit) = if *head == "LUT_3D_SIZE" { ("3d", MAX_3D) } else { ("1d", MAX_1D) };
                let value = if said.len() == 2 { py::float(said[1])? } else { f64::NAN };
                if !(value.is_finite() && value == value.trunc() && (2.0..=limit).contains(&value)) {
                    return None;
                }
                match sizes.iter_mut().find(|(one, _)| *one == kind) {
                    Some(place) => place.1 = value as usize,
                    None => sizes.push((kind, value as usize)),
                }
            }
            "DOMAIN_MIN" => low = three(&said[1..])?,
            "DOMAIN_MAX" => high = three(&said[1..])?,
            "LUT_3D_INPUT_RANGE" | "LUT_1D_INPUT_RANGE" => {
                let pair: Vec<f64> = said[1..].iter().map(|word| py::float(word)).collect::<Option<_>>().unwrap_or_default();
                if pair.len() != 2 || !pair.iter().all(|value| value.is_finite()) {
                    return None;
                }
                (low, high) = ([pair[0]; 3], [pair[1]; 3]);
            }
            _ => {}
        }
    }
    if sizes.len() != 1 || !low.iter().zip(&high).all(|(a, b)| a < b) {
        return None;
    }
    let (kind, size) = sizes[0];
    let mut values: Vec<f64> = Vec::new();
    for line in &all[start..] {
        for word in words(line.split('#').next().unwrap_or("")) {
            values.push(py::float(word)?);
        }
    }
    if !values.len().is_multiple_of(3) || !values.iter().all(|value| value.is_finite()) {
        return None;
    }
    let needed = if kind == "3d" { size.checked_pow(3)? } else { size };
    if values.len() / 3 != needed {
        return None;
    }
    let mut digest = Sha256::new();
    digest.update(format!("{kind} {size} ").as_bytes());
    for value in low.iter().chain(&high) {
        digest.update(value.to_le_bytes());
    }
    for value in &values {
        digest.update((*value as f32).to_le_bytes());
    }
    let hex: String = digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    Some(hex[..16].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_and_words_as_python_splits_them() {
        assert_eq!(lines("a\r\nb\rc\nd\u{2028}e\n"), ["a", "b", "c", "d", "e"]);
        assert_eq!(lines("a\n\nb"), ["a", "", "b"]);
        assert_eq!(words(" a\t b\u{1f}c "), ["a", "b", "c"]);
    }
}
