//! A picture from outside taken into the library (`Works.answer_import` of nyxdiffusion/web.py):
//! opened as Pillow opens it, its A1111 words read as the request it gives, kept as a sheet of
//! one or into the sheet the page names.

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::library::{self, CardOf, Keep, Library, Made, Trouble};
use crate::pictures;
use crate::py;

pub const MAX_IMPORT: usize = 64 * 1024 * 1024;
const MAX_NAME: usize = 200;

/// `str(value or "")`.
pub fn text_or_empty(value: Option<&Value>) -> String {
    if library::truthy(value) { py::py_str(value.unwrap_or(&Value::Null)) } else { String::new() }
}

/// `sheet_of`: a sheet's own id named by the page, or None for a sheet of its own.
fn sheet_of(value: &str) -> Option<&str> {
    let id = Regex::new(r"^[0-9a-f]{32}$").expect("a fixed pattern");
    py::matches(&id, value).then_some(value)
}

/// What a picture from a folder is given besides what its file says.
#[derive(Default)]
pub struct Given<'a> {
    /// The words of a picture that says none.
    pub words: &'a str,
    /// The checkpoint of a picture that names none.
    pub model: &'a str,
    /// Brought in by the watched folder (library::WATCHED).
    pub watched: bool,
}

/// POST /import. `clean` is the engine's `Works.clean` on this host; `count` the form's count.
/// (The engine's own `answer_import` stays for the folders it takes pictures from, with words
/// that stand for a picture that says none.)
pub fn answer_import(
    library: &Library,
    data: &[u8],
    name: &str,
    sheet: &str,
    clean: &dyn Fn(&Value) -> Value,
    count: Value,
    card_of: CardOf,
) -> Result<(u16, Value), Trouble> {
    take_in(library, data, name, sheet, clean, count, card_of, &Given::default())
}

/// `answer_import` with what a folder gives its pictures.
#[allow(clippy::too_many_arguments)]
pub fn take_in(
    library: &Library,
    data: &[u8],
    name: &str,
    sheet: &str,
    clean: &dyn Fn(&Value) -> Value,
    count: Value,
    card_of: CardOf,
    from: &Given,
) -> Result<(u16, Value), Trouble> {
    if data.is_empty() {
        return Ok((400, json!({"error": "no image"})));
    }
    if data.len() > MAX_IMPORT {
        return Ok((400, json!({"error": "That file is too large."})));
    }
    let Some(opened) = pictures::open(data) else {
        return Ok((400, json!({"error": "That file is not a picture."})));
    };
    let (width, height) = (opened.rgb.width, opened.rgb.height);
    let text = opened.texts.get("parameters").map(str::to_string);
    let mut found = match &text {
        Some(text) if !py::strip(text).is_empty() => library::read_parameters(text),
        _ => Map::new(),
    };
    found.entry("width").or_insert(json!(width));
    found.entry("height").or_insert(json!(height));
    if !py::strip(from.words).is_empty() && py::strip(&text_or_empty(found.get("prompt"))).is_empty() {
        found.insert("prompt".into(), json!(from.words.chars().take(crate::request::MAX_TEXT).collect::<String>()));
    }
    let mut given = found.clone();
    given.insert("count".into(), count);
    let mut request = clean(&Value::Object(given));
    if !found.contains_key("seed") {
        request["seed"] = json!(-1);
    }
    let mut params: Map<String, Value> = request.as_object().cloned().unwrap_or_default();
    params.shift_remove("count");
    let model = text_or_empty(found.get("model"));
    params.insert("model".into(), json!(if model.is_empty() { from.model.to_string() } else { model }));
    params.insert("imported".into(), json!(name.chars().take(MAX_NAME).collect::<String>()));
    if from.watched {
        params.insert(library::WATCHED.into(), json!(true));
    }
    let sheet = match sheet_of(sheet) {
        Some(sheet) => sheet.to_string(),
        None => library::token(),
    };
    let made = Made { rgb: opened.rgb, alpha: opened.alpha };
    let keep = Keep { sheet: &sheet, infotext: text.as_deref().unwrap_or(""), kind: "draft", parent: "", made_from: "", took: None };
    let record = library.add(&made, params, &keep, card_of)?;
    let read = library::truthy(found.get("prompt")) || found.contains_key("steps");
    Ok((200, json!({"picture": record, "request": request, "read": read})))
}
