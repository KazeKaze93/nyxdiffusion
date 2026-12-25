//! The user's own styles and the packs taken in from a file. Own styles are kept in one pack,
//! `my_styles.csv` of NyxDiffusion's styles folder; no other pack is ever written to. The file as
//! it was before a change stays beside it as `my_styles.csv.bak`. A style keeps its name when it
//! is changed: presets, favourites, previews and old pictures know it by that name.

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::cards::{self, Cards, Places};
use crate::py;

pub const OWN: &str = "my_styles.csv";
const HEAD: [&str; 5] = ["name", "prompt", "negative_prompt", "description", "category"];
/// The longest name and category, and the most own styles.
const NAME_LONGEST: usize = 100;
const MOST: usize = 20_000;
/// The largest file taken in as a pack.
pub const PACK_LARGEST: usize = 32 * 1024 * 1024;

type Answer = (u16, Value);

fn no(status: u16, words: &str) -> Answer {
    (status, json!({"error": words}))
}

fn not_saved() -> Answer {
    no(500, "The style could not be saved. Check that the styles folder can be written to.")
}

/// The rows of the own pack as they are, the first being the heading; None for a file that is
/// there and cannot be read, which is then left alone.
fn rows(path: &Path) -> Option<Vec<Vec<String>>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(_) => return None,
    };
    let text = std::str::from_utf8(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes)).ok()?;
    let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(text.as_bytes());
    let mut made: Vec<Vec<String>> = Vec::new();
    for row in reader.records() {
        made.push(row.ok()?.iter().map(str::to_string).collect());
    }
    if made.first().and_then(|row| row.first()).is_none_or(|cell| py::strip(cell).to_lowercase() != "name") {
        made.insert(0, HEAD.map(str::to_string).to_vec());
    }
    Some(made)
}

fn write(path: &Path, rows: &[Vec<String>]) -> Option<()> {
    let mut writer = csv::WriterBuilder::new().flexible(true).quote_style(csv::QuoteStyle::Always).from_writer(Vec::new());
    for row in rows {
        writer.write_record(row).ok()?;
    }
    let text = String::from_utf8(writer.into_inner().ok()?).ok()?.replace("\r\n", "\n");
    if path.is_file() {
        std::fs::copy(path, path.with_extension("csv.bak")).ok()?;
    }
    py::write_whole(path, &text).ok()
}

/// A name's or a category's words: one line, no marks a token would be cut at.
fn words_of(body: &Map<String, Value>, key: &str) -> String {
    let text = py::text(body.get(key), NAME_LONGEST);
    let plain: String = text.chars().map(|one| if one.is_control() || ",:{}@\"".contains(one) { ' ' } else { one }).collect();
    plain.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn row_of(rows: &[Vec<String>], name: &str) -> Option<usize> {
    rows.iter().skip(1).position(|row| row.first().is_some_and(|cell| py::strip(cell) == name)).map(|at| at + 1)
}

fn answer_of(cards: &Cards, places: &Places, name: &str) -> Answer {
    cards.get(places, OWN, name).map_or_else(not_saved, |card| (200, json!({"card": card})))
}

/// POST /cards/own/save: body {title, category, prompt, negative, description}, a new style; with
/// `name`, the own style of that name changed; with `cells` and `at`, a deleted one put back.
pub fn answer_save(cards: &Cards, places: &Places, lock: &std::sync::Mutex<()>, body: &Map<String, Value>) -> Answer {
    let Some(folder) = &places.styles else { return not_saved() };
    let path = folder.join(OWN);
    let _inside = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(mut kept) = rows(&path) else { return no(409, "my_styles.csv cannot be read as a pack, so nothing was changed in it.") };
    let text = |key: &str| py::strip(&py::text(body.get(key), crate::request::MAX_TEXT)).to_string();
    if let Some(cells) = body.get("cells").and_then(Value::as_array) {
        let row: Vec<String> = cells.iter().filter_map(|cell| cell.as_str().map(str::to_string)).collect();
        let name = row.first().map(|cell| py::strip(cell).to_string()).unwrap_or_default();
        if name.is_empty() || row_of(&kept, &name).is_some() {
            return no(409, "A style of this name is there already.");
        }
        let at = body.get("at").and_then(Value::as_u64).map_or(kept.len(), |at| (at as usize).clamp(1, kept.len()));
        kept.insert(at, row);
        return if write(&path, &kept).is_some() { answer_of(cards, places, &name) } else { not_saved() };
    }
    let (prompt, negative, description) = (text("prompt"), text("negative"), text("description"));
    if prompt.is_empty() && negative.is_empty() {
        return no(400, "Write a prompt or a negative prompt for the style.");
    }
    let given = py::text(body.get("name"), crate::request::MAX_TEXT);
    let name = if given.is_empty() {
        let (title, category) = (words_of(body, "title"), words_of(body, "category"));
        if title.is_empty() || category.is_empty() {
            return no(400, "A style needs a name and a category.");
        }
        if kept.len() > MOST {
            return no(400, "There are too many styles of your own already.");
        }
        // The category as a pack writes it when it is there already, else in capitals.
        let wanted = category.replace(' ', "_").to_lowercase();
        let read = cards.load(places);
        let known = read.rows.iter().map(|row| &row.known.category).find(|one| one.replace(' ', "_").to_lowercase() == wanted);
        let category = known.cloned().unwrap_or_else(|| category.replace([' ', '_'], "-").to_uppercase());
        let name = format!("{}_{}", category.replace(' ', "_"), title.replace(' ', "_"));
        if kept.iter().skip(1).any(|row| row.first().is_some_and(|cell| cell.to_lowercase() == name.to_lowercase())) {
            return no(409, "A style of this name is there already.");
        }
        kept.push(vec![name.clone(), prompt, negative, description, category]);
        name
    } else {
        let Some(at) = row_of(&kept, &given) else { return no(404, "This style is not among your own.") };
        let row = &mut kept[at];
        while row.len() < 4 {
            row.push(String::new());
        }
        (row[1], row[2], row[3]) = (prompt, negative, description);
        given
    };
    if write(&path, &kept).is_none() {
        return not_saved();
    }
    answer_of(cards, places, &name)
}

/// POST /cards/own/delete: body {name}. The answer has what puts it back.
pub fn answer_delete(places: &Places, lock: &std::sync::Mutex<()>, body: &Map<String, Value>) -> Answer {
    let Some(folder) = &places.styles else { return not_saved() };
    let path = folder.join(OWN);
    let _inside = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(mut kept) = rows(&path) else { return no(409, "my_styles.csv cannot be read as a pack, so nothing was changed in it.") };
    let Some(at) = row_of(&kept, &py::text(body.get("name"), crate::request::MAX_TEXT)) else { return no(404, "This style is not among your own.") };
    let cells = kept.remove(at);
    if write(&path, &kept).is_none() {
        return not_saved();
    }
    (200, json!({"cells": cells, "at": at}))
}

/// A file's name kept inside the folder: no path, none of the marks Windows refuses.
fn pack_name(given: &str) -> String {
    let last = given.rsplit(['/', '\\']).next().unwrap_or_default();
    let plain: String = last.chars().map(|one| if one.is_control() || "<>:\"|?*".contains(one) { '_' } else { one }).take(120).collect();
    let plain = plain.trim().trim_start_matches('.');
    let stem = if plain.to_lowercase().ends_with(".csv") { &plain[..plain.len() - 4] } else { plain };
    let stem = stem.trim_end_matches(['.', ' ']);
    let upper = stem.to_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL"].contains(&upper.as_str()) || (upper.len() == 4 && (upper.starts_with("COM") || upper.starts_with("LPT")));
    if stem.is_empty() || device { "styles_pack".into() } else { stem.into() }
}

/// POST /cards/packs/add?name=…: the body is the file. It is copied as it is into the styles
/// folder, under a name no pack has; a pack that is there already is not copied again.
pub fn answer_add(places: &Places, lock: &std::sync::Mutex<()>, name: &str, bytes: &[u8]) -> Answer {
    let Some(folder) = &places.styles else { return not_saved() };
    if bytes.len() > PACK_LARGEST {
        return no(400, "That file is too large.");
    }
    let plain = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    if std::str::from_utf8(plain).is_err() {
        return no(400, "This file is not in UTF-8. Save it as “CSV UTF-8” and add it again.");
    }
    let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(plain);
    let head = reader.records().flatten().next();
    let cell = |at: usize| head.as_ref().and_then(|row| row.get(at)).map(|cell| py::strip(cell).to_lowercase()).unwrap_or_default();
    let count = cards::read_bytes(bytes, name).len();
    if cell(0) != "name" || cell(1) != "prompt" || count == 0 {
        return no(400, "This is not a pack of styles: a CSV with the columns name, prompt and negative_prompt is needed.");
    }
    let _inside = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let there = cards::files(places);
    if let Some((_, source)) = there.iter().find(|(path, _)| std::fs::metadata(path).is_ok_and(|about| about.len() == bytes.len() as u64) && std::fs::read(path).is_ok_and(|old| old == bytes)) {
        return (200, json!({"source": source, "count": count, "already": true}));
    }
    let stem = pack_name(name);
    let taken = |file: &str| file.eq_ignore_ascii_case(OWN) || folder.join(file).exists() || there.iter().any(|(_, source)| source.to_lowercase() == file.to_lowercase());
    let file = (1..).map(|number| if number == 1 { format!("{stem}.csv") } else { format!("{stem}_{number}.csv") }).find(|file| !taken(file)).expect("a number is free");
    let temp = folder.join(format!("{file}.tmp"));
    if std::fs::create_dir_all(folder).and_then(|_| std::fs::write(&temp, bytes)).and_then(|_| std::fs::rename(&temp, folder.join(&file))).is_err() {
        let _ = std::fs::remove_file(&temp);
        return no(500, "The pack could not be saved. Check that the styles folder can be written to.");
    }
    (200, json!({"source": file, "count": count, "already": false}))
}

/// POST /cards/packs/remove: body {source}: a pack of the styles folder put aside into `removed`
/// there, never deleted.
pub fn answer_put_aside(places: &Places, lock: &std::sync::Mutex<()>, body: &Map<String, Value>) -> Answer {
    let _inside = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let source = py::text(body.get("source"), 400);
    let found = places.styles.as_ref().and_then(|folder| cards::files(places).into_iter().find(|(path, name)| *name == source && path.parent() == Some(folder.as_path())).map(|(path, _)| (folder.join("removed"), path)));
    let Some((aside, path)) = found else { return no(404, "This pack is not in the styles folder.") };
    let to: PathBuf = (1..).map(|number| aside.join(if number == 1 { source.clone() } else { format!("{number}_{source}") })).find(|to| !to.exists()).expect("a number is free");
    if std::fs::create_dir_all(&aside).and_then(|_| std::fs::rename(&path, &to)).is_err() {
        return no(500, "The pack could not be moved. It may be open in another program.");
    }
    (200, json!({"source": source}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_name_stays_in_the_folder() {
        for (given, kept) in [("a.csv", "a"), ("../../x.csv", "x"), ("C:\\y\\z.CSV", "z"), ("con.csv", "styles_pack"), ("", "styles_pack"), ("..csv", "csv"), (".csv", "csv"), ("a<b>.csv", "a_b_"), ("мои стили", "мои стили")] {
            assert_eq!(pack_name(given), kept, "{given}");
        }
    }
}
