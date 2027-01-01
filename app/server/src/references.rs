//! The reference cards of the data folder (references/: index.json and <id>.png each), as
//! nyxdiffusion/references.py reads them: which cards there are, for checking a request, and
//! what each is called, for recipes; a card's pictures (`/reference/{id}/{size}`) and deleting
//! one (`/references/delete`) under the engine's lock file, which reads the index again when it
//! changes. Taking a picture in stays with the engine. tests/test_cards_rust.py holds the two
//! to one answer.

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
/// an id of the engine's making and their picture on disk. An index that cannot be read shows none.
pub fn kept(data: &Path) -> Vec<Map<String, Value>> {
    to_change(data).unwrap_or_default()
}

/// The same for who writes the index again: an error while it cannot be read.
fn to_change(data: &Path) -> std::io::Result<Vec<Map<String, Value>>> {
    let folder = folder(data);
    let Some(Value::Object(saved)) = py::read_kept(&folder.join("index.json"))? else { return Ok(Vec::new()) };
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
    Ok(cards)
}

/// `References.list`: newest first, a card with no time it was made last.
pub fn listed(data: &Path) -> Vec<Value> {
    let mut cards = kept(data);
    cards.sort_by(|a, b| {
        let made = |card: &Map<String, Value>| match card.get("created") {
            Some(Value::Number(number)) => -number.as_f64().unwrap_or(0.0),
            _ => 0.0,
        };
        made(a).total_cmp(&made(b))
    });
    cards.into_iter().map(Value::Object).collect()
}

/// `References.path`: the picture of a card there is (its small JPEG with `thumb`), never a
/// path made of what was asked.
pub fn file(data: &Path, id: &str, thumb: bool) -> Option<PathBuf> {
    if !ids(data).contains(id) {
        return None;
    }
    let path = folder(data).join(format!("{id}{}", if thumb { "-thumb.jpg" } else { ".png" }));
    path.is_file().then_some(path)
}

/// `References.delete`: false for a card that is not there. The list first: a card that could not be
/// taken off it keeps its picture.
pub fn delete(data: &Path, id: &str) -> std::io::Result<bool> {
    let index = folder(data).join("index.json");
    let mut lock = index.clone().into_os_string();
    lock.push(".lock");
    let held = crate::lockfile::Held::take(PathBuf::from(lock));
    let mut cards = to_change(data)?;
    let Some(at) = cards.iter().position(|card| card.get("id").and_then(Value::as_str) == Some(id)) else { return Ok(false) };
    cards.remove(at);
    let listed: Vec<Value> = cards.into_iter().map(Value::Object).collect();
    held.write(&index, &py::dumps_line(&serde_json::json!({"version": 1, "cards": listed})))?;
    for thumb in [false, true] {
        let _ = std::fs::remove_file(folder(data).join(format!("{id}{}", if thumb { "-thumb.jpg" } else { ".png" })));
    }
    Ok(true)
}

/// The cards whose pictures are gone taken out of the list: who asks deleted them (storage.rs).
pub fn forget_gone(data: &Path) {
    let index = folder(data).join("index.json");
    if !index.is_file() {
        return;
    }
    let mut lock = index.clone().into_os_string();
    lock.push(".lock");
    let held = crate::lockfile::Held::take(PathBuf::from(lock));
    let Ok(cards) = to_change(data) else { return };
    let _ = held.write(&index, &py::dumps_line(&serde_json::json!({"version": 1, "cards": cards})));
}

/// `References.MAX_SIDE`, `THUMB_SIDE`, `MAX_NAME`, `MAX_BYTES`.
const MAX_SIDE: u32 = 2048;
const THUMB_SIDE: u32 = 320;
const MAX_NAME: usize = 80;
pub const MAX_BYTES: usize = 64 * 1024 * 1024;

/// `References.add`: a picture kept as a reference card, made smaller when larger than
/// MAX_SIDE; `pose` a pose set by hand. The card.
pub fn add(data: &Path, picture: &crate::pictures::Pixels, name: &str, pose: Option<Value>) -> std::io::Result<Map<String, Value>> {
    let mut more = Map::new();
    if let Some(pose) = pose {
        more.insert("pose".into(), pose);
    }
    add_with(data, picture, name, more)
}

/// `add`, with more about the card kept in it (a pose set by hand, where a found picture came
/// from and under which licence).
pub fn add_with(data: &Path, picture: &crate::pictures::Pixels, name: &str, more: Map<String, Value>) -> std::io::Result<Map<String, Value>> {
    use crate::pictures;
    let picture = if picture.width.max(picture.height) > MAX_SIDE { pictures::thumbnail(picture, MAX_SIDE) } else { picture.clone() };
    let id = crate::library::token();
    let mut card = Map::new();
    card.insert("id".into(), Value::String(id.clone()));
    card.insert("name".into(), Value::String(name.chars().take(MAX_NAME).collect()));
    card.insert("width".into(), picture.width.into());
    card.insert("height".into(), picture.height.into());
    card.insert("created".into(), serde_json::json!(py::seconds_now()));
    card.extend(more);
    std::fs::create_dir_all(folder(data))?;
    let index = folder(data).join("index.json");
    let mut lock = index.clone().into_os_string();
    lock.push(".lock");
    let held = crate::lockfile::Held::take(PathBuf::from(lock));
    let mut cards = to_change(data)?;
    std::fs::write(folder(data).join(format!("{id}.png")), pictures::png(&picture, &[]))?;
    let thumb = pictures::thumbnail(&picture, THUMB_SIDE);
    std::fs::write(folder(data).join(format!("{id}-thumb.jpg")), pictures::jpeg(&thumb, 88))?;
    cards.push(card.clone());
    let listed: Vec<Value> = cards.into_iter().map(Value::Object).collect();
    held.write(&index, &py::dumps_line(&serde_json::json!({"version": 1, "cards": listed})))?;
    Ok(card)
}

/// `References.of_picture`: the card kept of a picture of the library, the first one.
pub fn of_picture(data: &Path, picture: &str) -> Option<Map<String, Value>> {
    kept(data).into_iter().find(|card| !picture.is_empty() && card.get("from").and_then(Value::as_str) == Some(picture))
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

#[cfg(test)]
mod tests {
    use super::*;

    /// [STORAGE-011] One stroke in a damaged index, or a BOM an editor put before it: the next
    /// picture taken in wrote a list of itself alone, and what was in the old one was lost.
    #[test]
    fn a_damaged_list_is_kept_before_a_new_one_takes_its_place() {
        let data = crate::tests::scratch("references-damaged");
        let picture = crate::pictures::Pixels::new(8, 8, 3, vec![90; 8 * 8 * 3]);
        for name in ["one", "two"] {
            add(&data, &picture, name, None).unwrap();
        }
        let index = folder(&data).join("index.json");
        let whole = std::fs::read(&index).unwrap();
        std::fs::write(&index, [b"\xef\xbb\xbf".as_slice(), &whole].concat()).unwrap();
        assert_eq!(kept(&data).len(), 2, "a BOM is no damage");
        std::fs::write(&index, &whole[..whole.len() - 3]).unwrap();
        add(&data, &picture, "three", None).unwrap();
        assert_eq!(kept(&data).len(), 1);
        let aside = std::fs::read(folder(&data).join("index.json.damaged")).unwrap();
        assert_eq!(aside, &whole[..whole.len() - 3], "what a person could still save from it");
        let _ = std::fs::remove_dir_all(data);
    }
}
