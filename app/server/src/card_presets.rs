//! Presets of cards, as Style Grid has them: a named set of chosen cards put into
//! the request in one click, with a note; no model or settings (a recipe is the whole request).
//! Kept in the data folder as `card-presets.json`: [{name, note, cards: [[source, name], ...],
//! created, used}], the most recently used first. A card is (source, name), never a name alone.

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::cards::{Cards, Places};
use crate::library::py_str;
use crate::py;

const PRESETS: &str = "card-presets.json";
/// The most presets kept, and the most cards one holds.
pub const MOST_PRESETS: usize = 500;
pub const MOST_CARDS: usize = 200;
/// The longest name and note.
const NAME_LONGEST: usize = 80;
const NOTE_LONGEST: usize = 500;

#[derive(Clone, Debug, PartialEq)]
pub struct Preset {
    pub name: String,
    pub note: String,
    pub cards: Vec<(String, String)>,
    pub created: String,
    pub used: String,
}

fn now() -> String {
    chrono::Local::now().format("%Y-%m-%dT%H:%M:%S").to_string()
}

/// The presets as kept, to show; none when the file is missing or unreadable.
pub fn read(data: &Path) -> Vec<Preset> {
    to_change(data).unwrap_or_default()
}

/// The same for who writes them again: an error while the file cannot be read.
fn to_change(data: &Path) -> std::io::Result<Vec<Preset>> {
    let Some(Value::Array(kept)) = py::read_kept(&data.join(PRESETS))? else { return Ok(Vec::new()) };
    Ok(kept.iter().filter_map(|one| one.as_object()).filter_map(preset_of).collect())
}

fn preset_of(one: &Map<String, Value>) -> Option<Preset> {
    let name = one.get("name").and_then(Value::as_str)?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    let cards = one
        .get("cards")
        .and_then(Value::as_array)
        .map(|cards| {
            cards
                .iter()
                .filter_map(Value::as_array)
                .filter(|pair| pair.len() == 2)
                .map(|pair| (py_str(&pair[0]), py_str(&pair[1])))
                .collect()
        })
        .unwrap_or_default();
    let text = |key: &str| one.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    Some(Preset { name, note: text("note"), cards, created: text("created"), used: text("used") })
}

fn write(held: &crate::lockfile::Held, data: &Path, presets: &[Preset]) -> std::io::Result<()> {
    let listed: Vec<Value> = presets
        .iter()
        .map(|one| {
            json!({"name": one.name, "note": one.note, "cards": one.cards.iter().map(|(source, name)| json!([source, name])).collect::<Vec<_>>(),
                   "created": one.created, "used": one.used})
        })
        .collect();
    held.write(&data.join(PRESETS), &py::dumps_line(&Value::Array(listed)))
}

/// The most recently used first, then the newest.
fn ordered(mut presets: Vec<Preset>) -> Vec<Preset> {
    presets.sort_by(|one, other| other.used.cmp(&one.used).then(other.created.cmp(&one.created)));
    presets
}

/// Under the lock: read, change, write. The change answers (status, answer) and whether to write.
fn changed(places: &Places, lock: &std::sync::Mutex<()>, change: impl FnOnce(&mut Vec<Preset>) -> Result<Value, (u16, String)>) -> (u16, Value) {
    let _inside = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut held = places.data.join(PRESETS).into_os_string();
    held.push(".lock");
    let held = crate::lockfile::Held::take(PathBuf::from(held));
    let Ok(mut presets) = to_change(&places.data) else {
        return (500, json!({"error": "The presets could not be saved."}));
    };
    match change(&mut presets) {
        Ok(answer) => {
            if write(&held, &places.data, &ordered(presets)).is_err() {
                return (500, json!({"error": "The presets could not be saved."}));
            }
            (200, answer)
        }
        Err((status, error)) => (status, json!({"error": error})),
    }
}

fn name_in(body: &Map<String, Value>, key: &str) -> Result<String, (u16, String)> {
    let name = body.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    if name.is_empty() {
        return Err((400, "Give the preset a name.".into()));
    }
    if name.chars().count() > NAME_LONGEST {
        return Err((400, format!("A preset's name is at most {NAME_LONGEST} characters.")));
    }
    Ok(name)
}

pub fn same_name(one: &str, other: &str) -> bool {
    one.to_lowercase() == other.to_lowercase()
}

/// The cards of a body, as (source, name), each once, in order: [{source, name}, ...].
fn cards_in(body: &Map<String, Value>) -> Vec<(String, String)> {
    let mut cards: Vec<(String, String)> = Vec::new();
    for one in body.get("cards").and_then(Value::as_array).into_iter().flatten() {
        let (Some(source), Some(name)) = (one.get("source").and_then(Value::as_str), one.get("name").and_then(Value::as_str)) else { continue };
        let key = (source.to_string(), name.to_string());
        if !source.is_empty() && !name.is_empty() && !cards.contains(&key) {
            cards.push(key);
        }
    }
    cards
}

/// GET /cards/presets: each preset with its cards as the packs know them now; a card no pack
/// holds any more is `missing`, kept so it comes back when its pack does.
pub fn answer_list(cards: &Cards, places: &Places) -> Value {
    let presets: Vec<Value> = ordered(read(&places.data))
        .iter()
        .map(|one| {
            let members: Vec<Value> = one
                .cards
                .iter()
                .map(|(source, name)| match cards.title_of(places, source, name) {
                    Some(known) => json!({"source": source, "name": name, "title": known.title, "category": known.category, "missing": false}),
                    None => json!({"source": source, "name": name, "title": name, "category": "", "missing": true}),
                })
                .collect();
            json!({"name": one.name, "note": one.note, "cards": members, "created": one.created, "used": one.used})
        })
        .collect();
    json!({"presets": presets})
}

/// The list with what its tiles show: `picture`, the id of a picture made with all the styles of
/// the preset ("" for none), and for each style whether it has a preview of its own, and its version.
pub fn with_pictures(mut answer: Value, library: &crate::library::Library, pictures: &crate::card_pictures::CardPictures, places: &Places) -> Value {
    let Some(presets) = answer.get_mut("presets").and_then(Value::as_array_mut) else { return answer };
    let sets: Vec<Vec<(String, String)>> = presets
        .iter()
        .map(|one| {
            let cards = one["cards"].as_array().into_iter().flatten();
            cards.filter(|card| card["missing"] == json!(false)).map(|card| (py_str(&card["source"]), py_str(&card["name"]))).collect()
        })
        .collect();
    let mut every: Vec<(String, String)> = sets.iter().flatten().cloned().collect();
    every.sort();
    every.dedup();
    let about: std::collections::HashMap<(String, String), Map<String, Value>> =
        every.iter().cloned().zip(pictures.about_all(&every, &mut |source| library.cards.path(places, source))).collect();
    // A library that cannot be read leaves the presets with the previews of their styles.
    let made = library.picture_of_sets(&sets).unwrap_or_else(|_| vec![None; sets.len()]);
    for (one, made) in presets.iter_mut().zip(made) {
        for card in one["cards"].as_array_mut().into_iter().flatten() {
            if let Some(shows) = about.get(&(py_str(&card["source"]), py_str(&card["name"]))) {
                card["picture"] = shows["picture"].clone();
                card["pv"] = shows["pv"].clone();
            }
        }
        one["picture"] = json!(made.unwrap_or_default());
    }
    answer
}

/// POST /cards/presets/save: {name, note, cards: [{source, name}], replace}. A name taken is
/// refused (409) unless `replace`; a card no pack holds is refused.
pub fn answer_save(cards: &Cards, places: &Places, lock: &std::sync::Mutex<()>, body: &Map<String, Value>) -> (u16, Value) {
    let given = cards_in(body);
    let note = body.get("note").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let replace = body.get("replace") == Some(&json!(true));
    let unknown: Vec<String> = given.iter().filter(|(source, name)| cards.title_of(places, source, name).is_none()).map(|(_, name)| name.clone()).collect();
    changed(places, lock, |presets| {
        let name = name_in(body, "name")?;
        if given.is_empty() {
            return Err((400, "Choose the styles of the preset first.".into()));
        }
        if given.len() > MOST_CARDS {
            return Err((400, format!("A preset holds at most {MOST_CARDS} styles.")));
        }
        if note.chars().count() > NOTE_LONGEST {
            return Err((400, format!("A note is at most {NOTE_LONGEST} characters.")));
        }
        // {"back": true}, Undo: as it was, with the styles whose pack is away.
        if let Some(first) = unknown.first().filter(|_| body.get("back") != Some(&json!(true))) {
            return Err((400, format!("No pack holds the style {first}.")));
        }
        let at = presets.iter().position(|one| same_name(&one.name, &name));
        if at.is_some() && !replace {
            return Err((409, format!("There is a preset called {name} already.")));
        }
        let stamp = now();
        match at {
            Some(at) => {
                let created = presets[at].created.clone();
                presets[at] = Preset { name: name.clone(), note: note.clone(), cards: given.clone(), created, used: stamp };
            }
            None => {
                if presets.len() >= MOST_PRESETS {
                    return Err((400, format!("There can be at most {MOST_PRESETS} presets.")));
                }
                presets.push(Preset { name: name.clone(), note: note.clone(), cards: given.clone(), created: stamp.clone(), used: stamp });
            }
        }
        Ok(json!({"name": name, "count": given.len()}))
    })
}

/// POST /cards/presets/rename: {name, to}.
pub fn answer_rename(places: &Places, lock: &std::sync::Mutex<()>, body: &Map<String, Value>) -> (u16, Value) {
    changed(places, lock, |presets| {
        let name = name_in(body, "name")?;
        let to = name_in(body, "to")?;
        let Some(at) = presets.iter().position(|one| one.name == name) else { return Err((404, "There is no such preset.".into())) };
        if presets.iter().enumerate().any(|(other, one)| other != at && same_name(&one.name, &to)) {
            return Err((409, format!("There is a preset called {to} already.")));
        }
        presets[at].name = to.clone();
        Ok(json!({"name": to}))
    })
}

/// POST /cards/presets/delete: {name}. Answers the preset as it was, for Undo (saved again).
pub fn answer_delete(places: &Places, lock: &std::sync::Mutex<()>, body: &Map<String, Value>) -> (u16, Value) {
    changed(places, lock, |presets| {
        let name = name_in(body, "name")?;
        let Some(at) = presets.iter().position(|one| one.name == name) else { return Err((404, "There is no such preset.".into())) };
        let gone = presets.remove(at);
        Ok(json!({"name": gone.name, "note": gone.note, "cards": gone.cards.iter().map(|(source, name)| json!({"source": source, "name": name})).collect::<Vec<_>>()}))
    })
}

/// POST /cards/presets/used: {name}: put into the request now, so it comes first.
pub fn answer_used(places: &Places, lock: &std::sync::Mutex<()>, body: &Map<String, Value>) -> (u16, Value) {
    changed(places, lock, |presets| {
        let name = name_in(body, "name")?;
        let Some(at) = presets.iter().position(|one| one.name == name) else { return Err((404, "There is no such preset.".into())) };
        presets[at].used = now();
        Ok(json!({"name": name}))
    })
}

/// The last part of a path, either slash: Style Grid writes `webui/styles_x.csv`.
pub fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// The packs here, looked up by the file another program's Style Grid names.
pub struct Sources(Vec<String>);

impl Sources {
    pub fn of(cards: &Cards, places: &Places) -> Sources {
        Sources(cards.packs(places).iter().filter_map(|pack| pack["source"].as_str().map(str::to_string)).collect())
    }

    pub fn of_file(&self, file: &str) -> Option<String> {
        let wanted = base_name(file).to_lowercase();
        self.0.iter().find(|source| base_name(source).to_lowercase() == wanted).cloned()
    }
}

/// POST /cards/presets/import: {presets: Style Grid's presets.json}. Each preset's styles become
/// cards by (the pack's file name, the style's name); a style no pack here holds is left out
/// and counted. A name taken gets " (2)", " (3)", or with "missingOnly" is left as it is here. Wildcards and decks are Style Grid's own: left out.
pub fn answer_import(cards: &Cards, places: &Places, lock: &std::sync::Mutex<()>, body: &Map<String, Value>) -> (u16, Value) {
    let Some(given) = body.get("presets").and_then(Value::as_object) else {
        return (400, json!({"error": "This is not a presets.json of Style Grid."}));
    };
    let sources = Sources::of(cards, places);
    let missing_only = body.get("missingOnly") == Some(&json!(true));
    let mut read_in: Vec<Preset> = Vec::new();
    let mut left_out = 0usize;
    for (name, preset) in given {
        let mut members: Vec<(String, String)> = Vec::new();
        for style in preset.get("styles").and_then(Value::as_array).into_iter().flatten() {
            let (Some(file), Some(card)) = (style.get("source_file").and_then(Value::as_str), style.get("name").and_then(Value::as_str)) else { continue };
            match sources.of_file(file).filter(|source| cards.title_of(places, source, card).is_some()) {
                Some(source) => {
                    let key = (source, card.to_string());
                    if !members.contains(&key) {
                        members.push(key);
                    }
                }
                None => left_out += 1,
            }
        }
        let name: String = name.trim().chars().take(NAME_LONGEST).collect();
        if name.is_empty() || members.is_empty() {
            continue;
        }
        members.truncate(MOST_CARDS);
        let note: String = preset.get("note").and_then(Value::as_str).unwrap_or_default().chars().take(NOTE_LONGEST).collect();
        let stamp = |key: &str| preset.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        read_in.push(Preset { name, note, cards: members, created: stamp("created"), used: stamp("last_used") });
    }
    changed(places, lock, |presets| {
        let mut added = 0usize;
        for mut one in read_in {
            if presets.len() >= MOST_PRESETS {
                break;
            }
            if missing_only && presets.iter().any(|kept| same_name(&kept.name, &one.name)) {
                continue;
            }
            let base = one.name.clone();
            let mut count = 2;
            while presets.iter().any(|kept| same_name(&kept.name, &one.name)) {
                one.name = format!("{base} ({count})");
                count += 1;
            }
            if one.created.is_empty() {
                one.created = now();
            }
            presets.push(one);
            added += 1;
        }
        Ok(json!({"added": added, "leftOut": left_out}))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("nyxd-presets-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(path.join("styles")).unwrap();
        std::fs::write(
            path.join("styles").join("styles_creatures.csv"),
            "\u{feff}\"name\",\"prompt\",\"negative_prompt\",\"description\",\"category\"\r\n\"CREATURE_Dragon\",\"dragon\",\"\",\"\",\"CREATURE\"\r\n\"CREATURE_Griffin\",\"griffin\",\"\",\"\",\"CREATURE\"\r\n",
        )
        .unwrap();
        path
    }

    fn places(path: &Path) -> Places {
        Places { styles: Some(path.join("styles")), style_grid: None, data: path.to_path_buf() }
    }

    fn body(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn saved_listed_renamed_used_deleted() {
        let path = folder("cycle");
        let (cards, places, lock) = (Cards::default(), places(&path), std::sync::Mutex::new(()));
        let two = json!([{"source": "styles_creatures.csv", "name": "CREATURE_Dragon"}, {"source": "styles_creatures.csv", "name": "CREATURE_Griffin"},
                         {"source": "styles_creatures.csv", "name": "CREATURE_Dragon"}]);
        assert_eq!(answer_save(&cards, &places, &lock, &body(json!({"name": " Beasts ", "note": "two", "cards": two}))), (200, json!({"name": "Beasts", "count": 2})));
        // A name taken, in any case: refused, unless replaced.
        assert_eq!(answer_save(&cards, &places, &lock, &body(json!({"name": "beasts", "cards": two}))).0, 409);
        assert_eq!(answer_save(&cards, &places, &lock, &body(json!({"name": "Other", "cards": [{"source": "styles_creatures.csv", "name": "CREATURE_Dragon"}]}))).0, 200);
        let listed = answer_list(&cards, &places);
        let names: Vec<&str> = listed["presets"].as_array().unwrap().iter().map(|one| one["name"].as_str().unwrap()).collect();
        assert_eq!(names.len(), 2);
        let beasts = listed["presets"].as_array().unwrap().iter().find(|one| one["name"] == "Beasts").unwrap();
        assert_eq!(beasts["note"], "two");
        assert_eq!(beasts["cards"][1], json!({"source": "styles_creatures.csv", "name": "CREATURE_Griffin", "title": "Griffin", "category": "CREATURE", "missing": false}));
        assert_eq!(answer_rename(&places, &lock, &body(json!({"name": "Beasts", "to": "other"}))).0, 409);
        assert_eq!(answer_rename(&places, &lock, &body(json!({"name": "Beasts", "to": "Monsters"}))), (200, json!({"name": "Monsters"})));
        assert_eq!(answer_used(&places, &lock, &body(json!({"name": "Nobody"}))).0, 404);
        let (status, gone) = answer_delete(&places, &lock, &body(json!({"name": "Monsters"})));
        assert_eq!((status, gone["cards"].as_array().unwrap().len()), (200, 2));
        assert_eq!(answer_list(&cards, &places)["presets"].as_array().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn refused_without_a_name_cards_or_known_cards() {
        let path = folder("refused");
        let (cards, places, lock) = (Cards::default(), places(&path), std::sync::Mutex::new(()));
        let one = json!([{"source": "styles_creatures.csv", "name": "CREATURE_Dragon"}]);
        assert_eq!(answer_save(&cards, &places, &lock, &body(json!({"name": "  ", "cards": one}))).1, json!({"error": "Give the preset a name."}));
        assert_eq!(answer_save(&cards, &places, &lock, &body(json!({"name": "A", "cards": []}))).1, json!({"error": "Choose the styles of the preset first."}));
        assert_eq!(answer_save(&cards, &places, &lock, &body(json!({"name": "A", "cards": [{"source": "styles_creatures.csv", "name": "Nope"}]}))).1,
                   json!({"error": "No pack holds the style Nope."}));
        assert_eq!(answer_save(&cards, &places, &lock, &body(json!({"name": "x".repeat(81), "cards": one}))).0, 400);
        assert!(!path.join(PRESETS).exists());
        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn a_card_gone_is_kept_and_shown_missing() {
        let path = folder("missing");
        std::fs::write(path.join(PRESETS), r#"[{"name": "Old", "note": "", "cards": [["styles_creatures.csv", "CREATURE_Dragon"], ["gone.csv", "X"]], "created": "", "used": ""}, {"name": ""}, 5]"#).unwrap();
        let listed = answer_list(&Cards::default(), &places(&path));
        assert_eq!(listed["presets"].as_array().unwrap().len(), 1);
        assert_eq!(listed["presets"][0]["cards"][1], json!({"source": "gone.csv", "name": "X", "title": "X", "category": "", "missing": true}));
        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn style_grid_presets_read_in_by_pack_file_and_name() {
        let path = folder("import");
        let (cards, places, lock) = (Cards::default(), places(&path), std::sync::Mutex::new(()));
        assert_eq!(answer_save(&cards, &places, &lock, &body(json!({"name": "Beasts", "cards": [{"source": "styles_creatures.csv", "name": "CREATURE_Dragon"}]}))).0, 200);
        let grid = json!({"presets": {
            "Beasts": {"styles": [{"name": "CREATURE_Griffin", "source_file": "webui/styles_creatures.csv", "weight": 1.0},
                                   {"name": "CREATURE_Unicorn", "source_file": "webui/styles_creatures.csv", "weight": 1.0}], "wildcards": [], "note": "n",
                       "created": "2026-11-30T21:14:22", "last_used": "2026-12-22T00:03:23"},
            "Elsewhere": {"styles": [{"name": "CREATURE_Dragon", "source_file": "other/styles_missing.csv"}]}
        }});
        assert_eq!(answer_import(&cards, &places, &lock, &body(grid)), (200, json!({"added": 1, "leftOut": 2})));
        let listed = answer_list(&cards, &places);
        let imported = listed["presets"].as_array().unwrap().iter().find(|one| one["name"] == "Beasts (2)").unwrap();
        assert_eq!(imported["cards"].as_array().unwrap().len(), 1);
        assert_eq!(imported["cards"][0]["name"], "CREATURE_Griffin");
        assert_eq!(imported["note"], "n");
        assert_eq!(answer_import(&cards, &places, &lock, &body(json!({"presets": []}))).0, 400);
        let _ = std::fs::remove_dir_all(&path);
    }
}
