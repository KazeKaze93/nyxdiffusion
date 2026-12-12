//! The reference cards of the data folder (references/: index.json and <id>.png each), read
//! only, as nyxdiffusion/references.py reads them: which cards there are, for checking a
//! request, and what each is called, for recipes. Taking a picture in and deleting a card stay
//! with the engine. tests/test_cards_rust.py holds the two to one answer.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use regex::Regex;
use serde_json::{Map, Value};

use crate::py;

fn folder(data: &Path) -> PathBuf {
    data.join("references")
}

fn ours() -> &'static Regex {
    static ID: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    ID.get_or_init(|| Regex::new(r"^[0-9a-f]{32}$").expect("the pattern is right"))
}

/// The cards, each once (of two with one id the later), in the order of the index: those with
/// an id of the engine's making and their picture on disk. An index that cannot be read has none.
pub fn kept(data: &Path) -> Vec<Map<String, Value>> {
    let folder = folder(data);
    let Ok(raw) = std::fs::read(folder.join("index.json")) else { return Vec::new() };
    let Ok(text) = String::from_utf8(raw) else { return Vec::new() };
    let Ok(Value::Object(saved)) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
    let mut cards: Vec<Map<String, Value>> = Vec::new();
    for card in saved.get("cards").and_then(Value::as_array).into_iter().flatten() {
        let Value::Object(card) = card else { continue };
        let Some(Value::String(id)) = card.get("id") else { continue };
        if !py::matches(ours(), id) || !folder.join(format!("{id}.png")).is_file() {
            continue;
        }
        match cards.iter().position(|one| one.get("id") == card.get("id")) {
            Some(at) => cards[at] = card.clone(),
            None => cards.push(card.clone()),
        }
    }
    cards
}

/// The ids of the cards there are.
pub fn ids(data: &Path) -> HashSet<String> {
    kept(data).iter().filter_map(|card| card.get("id").and_then(Value::as_str).map(str::to_string)).collect()
}

/// What a card is called (`card.get("name") or ""`, kept as it was written), by its id.
pub fn names(data: &Path) -> Map<String, Value> {
    kept(data)
        .iter()
        .filter_map(|card| {
            let id = card.get("id")?.as_str()?.to_string();
            let name = card.get("name").filter(|name| crate::library::truthy(Some(name))).cloned();
            Some((id, name.unwrap_or_else(|| Value::String(String::new()))))
        })
        .collect()
}
