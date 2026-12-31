//! A picture from outside taken into the library (`Works.answer_import` of nyxdiffusion/web.py):
//! opened as Pillow opens it, its A1111 words (a PNG's, or those in the EXIF of a JPEG or a WebP), or
//! else its ComfyUI graph, read as the request it gives, kept as a sheet of one or into the sheet the page names.

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::checkpoint_names;
use crate::library::{self, CardOf, Keep, Library, Made, Trouble};
use crate::foreign;
use crate::picture_read::{self, Written};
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

/// This host's name of a "sampler" or a "scheduler" (picture_read::here_name).
pub type Named<'a> = &'a dyn Fn(&str, &Value) -> Option<String>;

/// POST /import. `clean` is the engine's `Works.clean` on this host; `count` the form's count.
/// (The engine's own `answer_import` stays for the folders it takes pictures from, with words
/// that stand for a picture that says none.)
#[allow(clippy::too_many_arguments)]
pub fn answer_import(
    library: &Library,
    data: &[u8],
    name: &str,
    sheet: &str,
    clean: &dyn Fn(&Value) -> Value,
    named: Named,
    count: Value,
    card_of: CardOf,
) -> Result<(u16, Value), Trouble> {
    take_in(library, data, name, sheet, clean, named, count, card_of, &Given::default())
}

/// `answer_import` with what a folder gives its pictures.
#[allow(clippy::too_many_arguments)]
pub fn take_in(
    library: &Library,
    data: &[u8],
    name: &str,
    sheet: &str,
    clean: &dyn Fn(&Value) -> Value,
    named: Named,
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
    let written = Written::of(&opened, data);
    let size = (opened.rgb.width, opened.rgb.height);
    let Said { mut params, request, text, unknown, read, .. } = said(written, opened.texts.get("prompt"), size, clean, named, count, from);
    params.insert("imported".into(), json!(name.chars().take(MAX_NAME).collect::<String>()));
    if from.watched {
        params.insert(library::WATCHED.into(), json!(true));
    }
    let sheet = match sheet_of(sheet) {
        Some(sheet) => sheet.to_string(),
        None => library::token(),
    };
    let made = Made { rgb: opened.rgb, alpha: opened.alpha };
    let keep = Keep { sheet: &sheet, infotext: &text, kind: "draft", parent: "", made_from: "", took: None };
    let record = library.add(&made, params, &keep, card_of)?;
    let mut answer = json!({"picture": record, "request": request, "read": read});
    if !unknown.is_empty() {
        answer["unknown"] = Value::Array(unknown);
    }
    Ok((200, answer))
}

/// What a file says of its picture, in this host's terms.
pub struct Said {
    /// The keys it says something of.
    pub keys: Vec<String>,
    pub params: Map<String, Value>,
    pub request: Value,
    /// The words kept in the library's copy.
    pub text: String,
    /// The sampler and the schedule this host does not have.
    pub unknown: Vec<Value>,
    pub read: bool,
}

/// Said only where the file says them: a request's own values would look true.
pub const STATED: [&str; 5] = ["steps", "cfg", "sampler", "scheduler", "seed"];

/// The A1111 words of a file, another program's (foreign.rs), or else its ComfyUI graph, read: for a picture taken in, and for one of
/// the library read anew (rereading.rs).
#[allow(clippy::too_many_arguments)]
pub fn said(written: Written, prompt: Option<&str>, (width, height): (u32, u32), clean: &dyn Fn(&Value) -> Value, named: Named, count: Value, from: &Given) -> Said {
    let Written { mut text, other: program, .. } = written;
    let (mut tags, mut graph, mut other) = (Vec::new(), false, Vec::new());
    let mut found = match (&text, prompt) {
        _ if program.is_some() => {
            let read = program.map(foreign::Read::said).unwrap_or_default();
            other = read["other"].as_array().cloned().unwrap_or_default();
            graph = true;
            let (read, loras) = picture_read::params_of_read(&read, named);
            tags = loras;
            read
        }
        (text, _) if !py::strip(text).is_empty() => {
            let (mut read, mut beside) = library::read_parameters_with_other(text);
            if let Some(loras) = foreign::a1111(&mut read, &mut beside) {
                tags = picture_read::params_of_read(json!({"settings": {}, "loras": loras}).as_object().expect("an object"), named).1;
            }
            if let Some(options) = foreign::options_of(&read) {
                read.insert("sampling".into(), options);
            }
            other = beside;
            read
        }
        (_, Some(prompt)) => {
            let (read, loras) = picture_read::params_of_graph(prompt, named);
            graph = !read.is_empty() || !loras.is_empty();
            tags = loras;
            read
        }
        _ => Map::new(),
    };
    let code = checkpoint_names::hash_in(&other);
    if library::truthy(found.get("model")) && !code.is_empty() {
        found.insert(checkpoint_names::HASH.into(), json!(code));
    }
    // The sampler and the schedule by this host's names; one it does not have stays as written.
    let (sampler, scheduler) = picture_read::names_here(named, found.get("sampler"), found.get("scheduler"));
    let mut unknown = Vec::new();
    for (key, here) in [("sampler", sampler), ("scheduler", scheduler)] {
        match here {
            Some(name) => {
                found.insert(key.into(), json!(name));
            }
            None if library::truthy(found.get(key)) => unknown.push(found[key].clone()),
            None => {}
        }
    }
    found.entry("width").or_insert(json!(width));
    found.entry("height").or_insert(json!(height));
    if !py::strip(from.words).is_empty() && py::strip(&text_or_empty(found.get("prompt"))).is_empty() {
        found.insert("prompt".into(), json!(from.words.chars().take(crate::request::MAX_TEXT).collect::<String>()));
    }
    // What a graph or another program says is written into the kept picture as the A1111 family writes it: only
    // that, without the steps and the sampler a request gets when nothing is known of them.
    let words = text_or_empty(found.get("prompt"));
    tags.retain(|tag| !words.to_lowercase().contains(&tag.to_lowercase()));
    if !tags.is_empty() {
        if !words.is_empty() {
            tags.insert(0, words);
        }
        found.insert("prompt".into(), json!(tags.join(", ")));
    }
    if graph {
        text = library::describe(&found, (width, height));
    }
    let mut given = found.clone();
    given.insert("count".into(), count);
    let mut request = clean(&Value::Object(given));
    if !found.contains_key("seed") {
        request["seed"] = json!(-1);
    }
    let mut params: Map<String, Value> = request.as_object().cloned().unwrap_or_default();
    params.shift_remove("count");
    // What the file does not say is not known: the request's own values would look true.
    for key in STATED {
        if !library::truthy(found.get(key)) && !found.get(key).is_some_and(Value::is_number) {
            params.shift_remove(key);
        } else if unknown.contains(&found[key]) {
            params.insert(key.into(), found[key].clone());
        }
    }
    let model = text_or_empty(found.get("model"));
    params.insert("model".into(), json!(if model.is_empty() { from.model.to_string() } else { model }));
    if let Some(code) = found.get(checkpoint_names::HASH) {
        params.insert(checkpoint_names::HASH.into(), code.clone());
    }
    let read = library::truthy(found.get("prompt")) || found.contains_key("steps");
    Said { keys: found.keys().cloned().collect(), params, request, text, unknown, read }
}
