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

use crate::card_pictures::{CardPictures, Own};
use crate::cards::{Cards, Places, Read, Row, PAGE};
use crate::library::{py_str, truthy};
use crate::py;
use crate::words::Words;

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
    to_change(data).unwrap_or_default()
}

/// The same for who writes them again: refused while the file cannot be read.
fn to_change(data: &Path) -> Result<HashSet<(String, String)>, (u16, Value)> {
    let Some(Value::Array(kept)) = py::read_kept(&data.join(FAVOURITES)).map_err(|_| not_kept())? else { return Ok(HashSet::new()) };
    Ok(kept
        .iter()
        .filter_map(Value::as_array)
        .filter(|one| one.len() == 2)
        .map(|one| (py_str(&one[0]), py_str(&one[1])))
        .collect())
}

fn not_kept() -> (u16, Value) {
    (500, json!({"error": "The favourites could not be saved."}))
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
    json!({"packs": packs, "total": total, "together": together(&cards.load(places))})
}

/// Where a list of styles is looked for: the query of GET /cards/find with view=1.
struct Wanted {
    source: String,
    category: String,
    words: String,
    /// Only styles whose names answer to the words: what a prompt field offers.
    named: bool,
    favourites: bool,
    /// In all the packs together, the pack a category is narrowed to: {category: source}.
    within: Map<String, Value>,
    /// The categories folded on the page: they keep their headings and their numbers, and their
    /// styles take no place in the pages sent.
    shut: HashSet<String>,
}

/// GET /cards/find with view=1, as the page lists styles. All packs (and the favourites) come as
/// one section for a category, and styles equal in their whole content as one card, which names
/// the packs it is in ("copies"); a pack alone comes as its file has it. A style without a
/// picture shows the one of an equal style of another pack ("pictureFrom").
fn answer_view(cards: &Cards, pictures: &CardPictures, places: &Places, query: &Query) -> Value {
    let given = |key: &str| query.get(key).cloned().unwrap_or_default();
    let offset = usize::try_from(py::int(&given("offset")).unwrap_or(0).max(0)).unwrap_or(usize::MAX);
    let wanted = Wanted {
        source: given("source"),
        category: given("category"),
        words: given("q").chars().take(200).collect(),
        named: given("named") == "1",
        favourites: matches!(given("favourites").as_str(), "1" | "true"),
        within: serde_json::from_str(&given("within")).unwrap_or_default(),
        shut: serde_json::from_str(&given("shut")).unwrap_or_default(),
    };
    let liked = favourites(&places.data);
    let read = cards.load(places);
    let own = pictures.own(&read);
    let source_of = |place: usize| read.packs[read.rows[place].pack].source.as_str();
    let is_liked = |place: usize| liked.contains(&(source_of(place).to_string(), read.rows[place].name.clone()));
    let answers = |row: &Row, words: &Words| if wanted.named { row.named(words) } else { row.says(words) };
    let words = Words::met(&wanted.words, |words| read.rows.iter().any(|row| answers(row, words)));
    let together = wanted.source.is_empty();
    let whole: Vec<usize>;
    let order: &[usize] = if together {
        &read.by_category
    } else {
        whole = (0..read.rows.len()).collect();
        &whole
    };

    // One section after another, each with the cards it shows.
    struct Section<'a> {
        category: &'a str,
        packs: Vec<(usize, usize)>,
        count: usize,
        without: usize,
    }
    let mut sections: Vec<Section> = Vec::new();
    let mut shown: Vec<usize> = Vec::new();
    let mut met: HashSet<usize> = HashSet::new();
    for &place in order {
        let row = &read.rows[place];
        if !together && source_of(place) != wanted.source || !wanted.category.is_empty() && row.known.category != wanted.category || !answers(row, &words) {
            continue;
        }
        if wanted.favourites && !is_liked(place) {
            continue;
        }
        if sections.last().is_none_or(|last| last.category != row.known.category) {
            sections.push(Section { category: &row.known.category, packs: Vec::new(), count: 0, without: 0 });
        }
        let section = sections.last_mut().expect("there is one");
        match section.packs.iter_mut().find(|(pack, _)| *pack == row.pack) {
            Some(known) => known.1 += 1,
            None => section.packs.push((row.pack, 1)),
        }
        let copies = &read.same[row.same];
        let mut stands = place;
        if together {
            if let Some(only) = wanted.within.get(&row.known.category).and_then(Value::as_str).filter(|only| !only.is_empty()) {
                if source_of(place) != only {
                    continue;
                }
            } else {
                if !met.insert(row.same) {
                    continue;
                }
                // Of equal ones the favourite stands for all, then one whose picture is hidden (hidden
                // here, it is not to come back from another pack), then one with a picture.
                let of = |kind: Own| copies.iter().copied().find(|one| own[*one] == kind);
                stands = copies.iter().copied().find(|one| is_liked(*one)).or_else(|| of(Own::Hidden)).or_else(|| of(Own::Has)).unwrap_or(place);
            }
        }
        section.count += 1;
        if own[stands] != Own::Has && (own[stands] == Own::Hidden || !copies.iter().any(|one| own[*one] == Own::Has)) {
            section.without += 1;
        }
        if !wanted.shut.contains(&row.known.category) {
            shown.push(stands);
        }
    }

    let total: usize = sections.iter().map(|section| section.count).sum();
    let start = offset.min(shown.len());
    let page = &shown[start..start.saturating_add(PAGE).min(shown.len())];
    let path_of = |source: &str| read.packs.iter().find(|pack| pack.source == source).map(|pack| pack.path.to_string_lossy().into_owned()).unwrap_or_default();
    let keys: Vec<(String, String)> = page.iter().map(|place| (source_of(*place).to_string(), read.rows[*place].name.clone())).collect();
    let about = pictures.about_all(&keys, &mut |source| path_of(source));
    let listed: Vec<Value> = page
        .iter()
        .zip(about)
        .map(|(&place, about)| {
            let row = &read.rows[place];
            let copies = &read.same[row.same];
            let mut card = row.known.whole(source_of(place), &row.name);
            let card_map = card.as_object_mut().expect("a card is an object");
            let liked_in: Vec<&str> = copies.iter().copied().filter(|one| is_liked(*one)).map(source_of).collect();
            card_map.insert("favourite".into(), json!(if together { !liked_in.is_empty() } else { is_liked(place) }));
            card_map.extend(about);
            borrow(card_map, pictures, &read, place, &own, &path_of);
            if together && copies.len() > 1 {
                card_map.insert("copies".into(), json!(copies.iter().copied().map(source_of).collect::<Vec<_>>()));
                card_map.insert("likedIn".into(), json!(liked_in));
            }
            card
        })
        .collect();
    let groups: Vec<Value> = sections
        .iter()
        .map(|one| {
            let packs: Vec<Value> = one.packs.iter().map(|(pack, count)| json!({"source": read.packs[*pack].source, "count": count})).collect();
            json!({"source": wanted.source, "category": one.category, "count": one.count, "without": one.without, "packs": packs})
        })
        .collect();
    json!({"total": total, "offset": offset, "groups": groups, "cards": listed})
}

/// A card without a picture shows that of an equal style of another pack, unless its own is
/// hidden: what it shows then is said with whose it is, "pictureFrom".
fn borrow(card: &mut Map<String, Value>, pictures: &CardPictures, read: &Read, place: usize, own: &[Own], path_of: &dyn Fn(&str) -> String) {
    if truthy(card.get("picture")) || own[place] == Own::Hidden {
        return;
    }
    let row = &read.rows[place];
    let Some(&from) = read.same[row.same].iter().find(|one| **one != place && own[**one] == Own::Has) else { return };
    let source = read.packs[read.rows[from].pack].source.clone();
    let about = pictures.about_all(&[(source.clone(), row.name.clone())], &mut |source| path_of(source)).remove(0);
    if !truthy(about.get("picture")) {
        return;
    }
    for key in ["picture", "pv", "pictureAt", "pictureModel", "pictureSeed"] {
        if let Some(value) = about.get(key) {
            card.insert(key.into(), value.clone());
        }
    }
    card.insert("pictureFrom".into(), json!(source));
}

/// How many different styles all the packs have together, and of each category: what the list
/// of all packs shows.
fn together(read: &Read) -> Value {
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for &place in &read.by_category {
        let row = &read.rows[place];
        if read.same[row.same][0] != place {
            continue;
        }
        match counts.last_mut().filter(|last| last.0 == row.known.category) {
            Some(last) => last.1 += 1,
            None => counts.push((&row.known.category, 1)),
        }
    }
    json!({"total": read.same.len(), "categories": counts.iter().map(|(name, count)| json!({"name": name, "count": count})).collect::<Vec<_>>()})
}

/// GET /cards/find: query source, category, q, offset, favourites; view=1 as the page lists them.
pub fn answer_find(cards: &Cards, pictures: &CardPictures, places: &Places, query: &Query) -> Value {
    if query.get("view").is_some_and(|view| view == "1") {
        return answer_view(cards, pictures, places, query);
    }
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

fn no_preview() -> (u16, Value) {
    (500, json!({"error": "The style's preview could not be saved."}))
}

fn no_card() -> (u16, Value) {
    (404, json!({"error": "There is no such style."}))
}

fn has_style_grid(cards: &Cards, pictures: &CardPictures, places: &Places, source: &str, name: &str) -> bool {
    card_shows(cards, pictures, places, source, name)["stylegrid"] == json!(true)
}

/// Styles added to the favourites; how many were not among them.
pub fn add_favourites(places: &Places, lock: &std::sync::Mutex<()>, more: Vec<(String, String)>) -> Result<usize, (u16, Value)> {
    let _inside = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let path = places.data.join(FAVOURITES);
    let mut held = path.clone().into_os_string();
    held.push(".lock");
    let held = crate::lockfile::Held::take(PathBuf::from(held));
    let mut liked = to_change(&places.data)?;
    let before = liked.len();
    liked.extend(more);
    let added = liked.len() - before;
    if added > 0 {
        write_favourites(&held, &path, &liked)?;
    }
    Ok(added)
}

fn write_favourites(held: &crate::lockfile::Held, path: &Path, liked: &HashSet<(String, String)>) -> Result<(), (u16, Value)> {
    let mut kept: Vec<&(String, String)> = liked.iter().collect();
    kept.sort();
    let listed = Value::Array(kept.iter().map(|(source, name)| json!([source, name])).collect());
    held.write(path, &py::dumps_line(&listed)).map_err(|_| not_kept())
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
    let held = crate::lockfile::Held::take(PathBuf::from(held));
    let mut liked = match to_change(&places.data) {
        Ok(liked) => liked,
        Err(refused) => return refused,
    };
    if body.get("favourite") == Some(&json!(true)) {
        liked.insert(key.clone());
    } else {
        liked.remove(&key);
    }
    if let Err(refused) = write_favourites(&held, &path, &liked) {
        return refused;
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
    if pictures.hide(&source, &name, hidden).is_err() {
        return no_preview();
    }
    (200, json!({"card": card_shows(cards, pictures, places, &source, &name)}))
}

/// POST /cards/picture/remove: body {source, name}.
pub fn answer_remove(cards: &Cards, pictures: &CardPictures, places: &Places, body: &Map<String, Value>) -> (u16, Value) {
    let Some((source, name)) = card_in_body(cards, places, body) else { return no_card() };
    let removed = match pictures.remove(&source, &name) {
        Ok(Some(removed)) => removed,
        Ok(None) => return (400, json!({"error": "This style has no preview made in NyxDiffusion to remove."})),
        Err(_) => return no_preview(),
    };
    (200, json!({"removed": removed, "card": card_shows(cards, pictures, places, &source, &name)}))
}

/// POST /cards/picture/use-style-grid: body {source, name}.
pub fn answer_use_style_grid(cards: &Cards, pictures: &CardPictures, places: &Places, body: &Map<String, Value>) -> (u16, Value) {
    let Some((source, name)) = card_in_body(cards, places, body) else { return no_card() };
    if !has_style_grid(cards, pictures, places, &source, &name) {
        return (400, json!({"error": "Style Grid has no picture of this style."}));
    }
    let Ok(removed) = pictures.use_stylegrid(&source, &name) else { return no_preview() };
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
        return Ok(no_preview());
    }
    Ok((200, json!({"card": card_shows(cards, pictures, places, &source, &name)})))
}

/// POST /cards/picture/file?source=…&name=…: the body is a picture file, the card's own picture.
pub fn answer_file(cards: &Cards, pictures: &CardPictures, places: &Places, query: &Query, bytes: &[u8]) -> (u16, Value) {
    let given = |key: &str| query.get(key).cloned().unwrap_or_default();
    let Some((source, name)) = card_of(cards, places, &given("source"), &given("name")) else { return no_card() };
    if bytes.len() > crate::references::MAX_BYTES {
        return (400, json!({"error": "That file is too large."}));
    }
    let Some(opened) = crate::pictures::brought(bytes) else { return (400, json!({"error": "That file is not a picture."})) };
    if pictures.put(&source, &name, "chosen", &opened.rgb, Map::new(), true).is_err() {
        return no_preview();
    }
    (200, json!({"card": card_shows(cards, pictures, places, &source, &name)}))
}

/// POST /cards/picture/undo.
pub fn answer_undo(cards: &Cards, pictures: &CardPictures, places: &Places) -> (u16, Value) {
    let (source, name, put) = match pictures.undo() {
        Ok(Some(put)) => put,
        Ok(None) => return (400, json!({"error": "There is nothing to put back."})),
        Err(_) => return no_preview(),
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
    let read = cards.load(places);
    let own = pictures.own(&read);
    let answer: Vec<Value> = asked
        .iter()
        .zip(found)
        .map(|((source, name), one)| match one {
            None => json!({"source": source, "name": name, "title": name, "category": "", "picture": "", "pv": 0}),
            Some(known) => {
                let mut shown = about.next().unwrap_or_default();
                if let Some(place) = read.place(source, name) {
                    borrow(&mut shown, pictures, &read, place, &own, &|source| cards.path(places, source));
                }
                let title = if known.title.is_empty() { name.clone() } else { known.title.clone() };
                let mut card = json!({"source": source, "name": name, "title": title, "category": known.category,
                    "picture": shown.get("picture").cloned().unwrap_or(json!("")), "pv": shown.get("pv").cloned().unwrap_or(json!(0))});
                if let Some(from) = shown.get("pictureFrom") {
                    card["pictureFrom"] = from.clone();
                }
                card
            }
        })
        .collect();
    json!({"cards": answer})
}
