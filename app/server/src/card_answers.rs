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
