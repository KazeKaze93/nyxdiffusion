//! What the page reads of the cards: the packs (`GET /cards`), a search with each card's
//! picture and whether it is a favourite (`GET /cards/find`), the picture a card shows
//! (`GET /cards/picture`) and the pictures of many cards at once (`POST /cards/pictures/about`),
//! as `Works.answer_cards`, `answer_cards_find`, `card_picture_file` and
//! `answer_card_pictures_about` of nyxdiffusion/web.py answer them. Marking favourites and
//! changing pictures stay with the engine for now. tests/test_cards_read_rust.py holds the two
//! to one answer.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::card_pictures::CardPictures;
use crate::cards::{Cards, Places, PAGE};
use crate::library::{py_str, truthy};
use crate::py;

/// web.MAX_CARDS_ABOUT: cards asked about at once.
const MAX_CARDS_ABOUT: usize = 500;
/// web.CARD_FAVOURITES, in the data folder: [[source, name], ...].
const FAVOURITES: &str = "card-favourites.json";

/// A query as the engine reads it (`dict(request.query)`): the first value of a key.
pub type Query = HashMap<String, String>;

pub fn query_of(pairs: Vec<(String, String)>) -> Query {
    let mut query = Query::new();
    for (key, value) in pairs {
        query.entry(key).or_insert(value);
    }
    query
}

/// `str(value or "")`.
fn text_of(value: Option<&Value>) -> String {
    if truthy(value) {
        value.map(py_str).unwrap_or_default()
    } else {
        String::new()
    }
}

/// `Works._card_favourites`: the favourite cards as (source, name).
pub fn favourites(data: &Path) -> HashSet<(String, String)> {
    let Ok(raw) = std::fs::read(data.join(FAVOURITES)) else { return HashSet::new() };
    let Ok(Value::Array(kept)) = std::str::from_utf8(&raw).map_or(Ok(Value::Null), serde_json::from_str::<Value>) else { return HashSet::new() };
    kept.iter()
        .filter_map(Value::as_array)
        .filter(|one| one.len() == 2)
        .map(|one| (py_str(&one[0]), py_str(&one[1])))
        .collect()
}

/// `Works._pack_paths`: each pack's full path, looked up once for one answer.
fn path_finder<'a>(cards: &'a Cards, places: &'a Places) -> impl FnMut(&str) -> String + 'a {
    let mut known: HashMap<String, String> = HashMap::new();
    move |source: &str| known.entry(source.to_string()).or_insert_with(|| cards.path(places, source)).clone()
}

/// GET /cards.
pub fn answer_cards(cards: &Cards, places: &Places) -> Value {
    let packs = cards.packs(places);
    let total: u64 = packs.iter().map(|pack| pack["count"].as_u64().unwrap_or(0)).sum();
    json!({"packs": packs, "total": total})
}

/// GET /cards/find: query source, category, q, offset, favourites.
pub fn answer_find(cards: &Cards, pictures: &CardPictures, places: &Places, query: &Query) -> Value {
    let given = |key: &str| query.get(key).cloned().unwrap_or_default();
    // A number past i64 is held at its end: the page it gives is the same (none).
    let offset = py::int(&given("offset")).unwrap_or(0);
    let liked = favourites(&places.data);
    let words: String = given("q").chars().take(200).collect();
    let found = cards.find(places, &given("source"), &given("category"), &words);
    let key_of = |card: &Value| (py_str(&card["source"]), py_str(&card["name"]));
    let mut path_of = path_finder(cards, places);
    let (mut answer, mut shown, about) = if given("favourites") == "1" || given("favourites") == "true" {
        let mine: Vec<Value> = found.cards.into_iter().filter(|card| liked.contains(&key_of(card))).collect();
        let keys: Vec<(String, String)> = mine.iter().map(key_of).collect();
        let about = pictures.about_all(&keys, &mut path_of);
        (json!({"total": mine.len(), "offset": 0, "groups": []}), mine, about)
    } else {
        let keys: Vec<(String, String)> = found.cards.iter().map(key_of).collect();
        let about = pictures.about_all(&keys, &mut path_of);
        // Each group says how many of its cards have no picture, whatever part of it this
        // page holds.
        let mut without: HashMap<(String, String), u64> = HashMap::new();
        for (card, one) in found.cards.iter().zip(&about) {
            if !truthy(one.get("picture")) {
                *without.entry((py_str(&card["source"]), py_str(&card["category"]))).or_insert(0) += 1;
            }
        }
        let groups: Vec<Value> = found
            .groups
            .into_iter()
            .map(|mut group| {
                let key = (py_str(&group["source"]), py_str(&group["category"]));
                group["without"] = json!(without.get(&key).copied().unwrap_or(0));
                group
            })
            .collect();
        let total = found.cards.len();
        let start = usize::try_from(offset.max(0)).unwrap_or(usize::MAX).min(total);
        let end = start.saturating_add(PAGE).min(total);
        let page: Vec<Value> = found.cards[start..end].to_vec();
        let about = about[start..end].to_vec();
        (json!({"total": total, "offset": offset.max(0), "groups": groups}), page, about)
    };
    for (card, one) in shown.iter_mut().zip(about) {
        let favourite = liked.contains(&key_of(card));
        let card = card.as_object_mut().expect("a card is an object");
        card.insert("favourite".into(), json!(favourite));
        card.extend(one);
    }
    answer["cards"] = Value::Array(shown);
    answer
}

/// `Works._card_of`: (source, name) of a card some pack has, or None.
fn card_of(cards: &Cards, places: &Places, source: &str, name: &str) -> Option<(String, String)> {
    cards.title_of(places, source, name).map(|_| (source.to_string(), name.to_string()))
}

/// GET /cards/picture: (the file a card shows, its media type), or None.
pub fn picture_file(cards: &Cards, pictures: &CardPictures, places: &Places, query: &Query) -> Option<(PathBuf, &'static str)> {
    let given = |key: &str| query.get(key).cloned().unwrap_or_default();
    let (source, name) = card_of(cards, places, &given("source"), &given("name"))?;
    let found = pictures.shown_file(&source, &name, &cards.path(places, &source))?;
    if !found.is_file() {
        return None;
    }
    let name = found.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let kind = match py::splitext(&name).1.to_lowercase().as_str() {
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        _ => "image/webp",
    };
    Some((found, kind))
}

/// `Works._card_shows`: what the page needs of a card's picture, with the card named.
fn card_shows(cards: &Cards, pictures: &CardPictures, places: &Places, source: &str, name: &str) -> Value {
    let path = cards.path(places, source);
    let mut about = pictures.about_all(&[(source.to_string(), name.to_string())], &mut |_| path.clone()).remove(0);
    about.insert("source".into(), json!(source));
    about.insert("name".into(), json!(name));
    Value::Object(about)
}

/// (source, name) of a card some pack has, from a body, or None.
fn card_in_body(cards: &Cards, places: &Places, body: &Map<String, Value>) -> Option<(String, String)> {
    card_of(cards, places, &text_of(body.get("source")), &text_of(body.get("name")))
}

fn no_card() -> (u16, Value) {
    (404, json!({"error": "There is no such style."}))
}

fn has_style_grid(cards: &Cards, pictures: &CardPictures, places: &Places, source: &str, name: &str) -> bool {
    card_shows(cards, pictures, places, source, name)["stylegrid"] == json!(true)
}

/// POST /cards/favourite: body {source, name, favourite}.
pub fn answer_favourite(cards: &Cards, places: &Places, lock: &std::sync::Mutex<()>, body: &Map<String, Value>) -> (u16, Value) {
    let key = (text_of(body.get("source")), text_of(body.get("name")));
    if cards.title_of(places, &key.0, &key.1).is_none() {
        return no_card();
    }
    let path = places.data.join(FAVOURITES);
    let _inside = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut held = path.clone().into_os_string();
    held.push(".lock");
    let _held = crate::lockfile::Held::take(PathBuf::from(held));
    let mut liked = favourites(&places.data);
    if body.get("favourite") == Some(&json!(true)) {
        liked.insert(key.clone());
    } else {
        liked.remove(&key);
    }
    let mut kept: Vec<&(String, String)> = liked.iter().collect();
    kept.sort();
    let listed = Value::Array(kept.iter().map(|(source, name)| json!([source, name])).collect());
    if py::write_whole(&path, &py::dumps_line(&listed)).is_err() {
        return (500, json!({"error": "The favourites could not be saved."}));
    }
    let favourite = liked.contains(&key);
    (200, json!({"source": key.0, "name": key.1, "favourite": favourite}))
}

/// POST /cards/picture/hide and /cards/picture/show: body {source, name}.
pub fn answer_hide(cards: &Cards, pictures: &CardPictures, places: &Places, body: &Map<String, Value>, hidden: bool) -> (u16, Value) {
    let Some((source, name)) = card_in_body(cards, places, body) else { return no_card() };
    if hidden && !has_style_grid(cards, pictures, places, &source, &name) {
        return (400, json!({"error": "Style Grid has no picture of this style."}));
    }
    pictures.hide(&source, &name, hidden);
    (200, json!({"card": card_shows(cards, pictures, places, &source, &name)}))
}

/// POST /cards/picture/remove: body {source, name}.
pub fn answer_remove(cards: &Cards, pictures: &CardPictures, places: &Places, body: &Map<String, Value>) -> (u16, Value) {
    let Some((source, name)) = card_in_body(cards, places, body) else { return no_card() };
    let Some(removed) = pictures.remove(&source, &name) else {
        return (400, json!({"error": "This style has no preview made in NyxDiffusion to remove."}));
    };
    (200, json!({"removed": removed, "card": card_shows(cards, pictures, places, &source, &name)}))
}

/// POST /cards/picture/use-style-grid: body {source, name}.
pub fn answer_use_style_grid(cards: &Cards, pictures: &CardPictures, places: &Places, body: &Map<String, Value>) -> (u16, Value) {
    let Some((source, name)) = card_in_body(cards, places, body) else { return no_card() };
    if !has_style_grid(cards, pictures, places, &source, &name) {
        return (400, json!({"error": "Style Grid has no picture of this style."}));
    }
    let removed = pictures.use_stylegrid(&source, &name);
    (200, json!({"removed": removed, "card": card_shows(cards, pictures, places, &source, &name)}))
}

/// POST /cards/picture/choose: body {source, name, picture}: a picture of the library as the
/// card's own, only one made with that card (or a version of one).
pub fn answer_choose(cards: &Cards, pictures: &CardPictures, places: &Places, library: &crate::library::Library, body: &Map<String, Value>) -> Result<(u16, Value), crate::library::Trouble> {
    let Some((source, name)) = card_in_body(cards, places, body) else { return Ok(no_card()) };
    let id = text_of(body.get("picture"));
    let not_there = || (404, json!({"error": "That picture is not in the library."}));
    let Some(record) = library.record(&id)? else { return Ok(not_there()) };
    // A finished or fixed version was made with the cards of the draft it comes from.
    let mut made: Vec<Map<String, Value>> = Vec::new();
    let mut seen = Some(record.clone());
    // Each record once: a chain of parents that runs in a ring ends (the engine's loop did not).
    let mut visited: std::collections::HashSet<String> = std::collections::HashSet::new();
    while let Some(one) = seen.take() {
        if !visited.insert(text_of(one.get("id"))) {
            break;
        }
        made = match one.get("params").and_then(|params| params.get("cards")) {
            Some(Value::Array(listed)) => listed.iter().filter_map(|card| card.as_object().cloned()).collect(),
            _ => Vec::new(),
        };
        if !made.is_empty() {
            break;
        }
        let parent = one.get("parent").filter(|parent| truthy(Some(parent))).cloned();
        if let Some(parent) = parent.filter(|parent| Some(parent) != one.get("id")) {
            seen = library.record(&py_str(&parent))?;
        }
    }
    let wanted = (json!(source), json!(name));
    if !made.iter().any(|one| (one.get("source").cloned().unwrap_or(Value::Null), one.get("name").cloned().unwrap_or(Value::Null)) == wanted) {
        return Ok((400, json!({"error": "That picture was not made with this style."})));
    }
    let Some(picture) = library.open(&id)? else { return Ok(not_there()) };
    let created = record.get("created").filter(|created| truthy(Some(created))).and_then(Value::as_f64).unwrap_or_else(py::seconds_now);
    let mut kept = Map::new();
    kept.insert("from".into(), json!(id));
    kept.insert("made".into(), json!(py::local_time_text(created)));
    if pictures.put(&source, &name, "chosen", &picture, kept, true).is_err() {
        return Ok((500, json!({"error": "The style's preview could not be saved."})));
    }
    Ok((200, json!({"card": card_shows(cards, pictures, places, &source, &name)})))
}

/// POST /cards/picture/undo.
pub fn answer_undo(cards: &Cards, pictures: &CardPictures, places: &Places) -> (u16, Value) {
    let Some((source, name, put)) = pictures.undo() else {
        return (400, json!({"error": "There is nothing to put back."}));
    };
    let (source, name) = (py_str(&source), py_str(&name));
    (200, json!({"put": put, "card": card_shows(cards, pictures, places, &source, &name)}))
}

/// (source, name) of a card some pack has, from a query, or None: GET /cards/made-with.
pub fn card_in_query(cards: &Cards, places: &Places, query: &Query) -> Option<(String, String)> {
    let given = |key: &str| query.get(key).cloned().unwrap_or_default();
    card_of(cards, places, &given("source"), &given("name"))
}

/// POST /cards/pictures/about: body["cards"], at most MAX_CARDS_ABOUT, answered in the same
/// order; a card no longer in any pack has no picture and its name as its title.
pub fn answer_pictures_about(cards: &Cards, pictures: &CardPictures, places: &Places, body: &Map<String, Value>) -> Value {
    let mut asked: Vec<(String, String)> = Vec::new();
    for pick in body.get("cards").and_then(Value::as_array).into_iter().flatten() {
        if let Some(pick) = pick.as_object() {
            asked.push((text_of(pick.get("source")), text_of(pick.get("name"))));
        }
        if asked.len() >= MAX_CARDS_ABOUT {
            break;
        }
    }
    let found: Vec<_> = asked.iter().map(|(source, name)| cards.title_of(places, source, name)).collect();
    let here: Vec<(String, String)> = asked.iter().zip(&found).filter(|(_, one)| one.is_some()).map(|(card, _)| card.clone()).collect();
    let mut path_of = path_finder(cards, places);
    let mut about = pictures.about_all(&here, &mut path_of).into_iter();
    let answer: Vec<Value> = asked
        .iter()
        .zip(found)
        .map(|((source, name), one)| match one {
            None => json!({"source": source, "name": name, "title": name, "category": "", "picture": "", "pv": 0}),
            Some(known) => {
                let shown = about.next().unwrap_or_default();
                let title = if known.title.is_empty() { name.clone() } else { known.title.clone() };
                json!({"source": source, "name": name, "title": title, "category": known.category,
                    "picture": shown.get("picture").cloned().unwrap_or(json!("")), "pv": shown.get("pv").cloned().unwrap_or(json!(0))})
            }
        })
        .collect();
    json!({"cards": answer})
}
