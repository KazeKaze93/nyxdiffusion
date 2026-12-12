//! A recipe made ready for this host (`POST /recipes/use`): a port of `Works.answer_recipe_use`,
//! `_recipe_cards`, `_recipe_extras_notes` and `_missing_luts` of nyxdiffusion/web.py. The
//! answer has the request and the way of finishing for the forms, the axes as they were kept, and
//! in "notes" what of the recipe this host does not have and what was done about it. Nothing is
//! made; a look the recipe carries is taken into Adjust's Looks. tests/test_recipes_use_rust.py
//! holds the two to one answer.

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::library::{model_file, py_str, truthy};
use crate::looks::Looks;
use crate::making::Here;
use crate::recipes::Recipes;
use crate::request::{self, py_eq};
use crate::{adjust, luts, py};

/// cards.PLACEHOLDER: where a card's words take the prompt in.
const PLACEHOLDER: &str = "{prompt}";

fn ends_sentence() -> &'static Regex {
    static END: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    END.get_or_init(|| Regex::new(r#"[.!?:;…]['")\]]*$"#).expect("the pattern is right"))
}

/// `str(value or "")`.
fn text_of(value: Option<&Value>) -> String {
    if truthy(value) {
        value.map(py_str).unwrap_or_default()
    } else {
        String::new()
    }
}

/// `words.join`: words put one after another, after a sentence's end with a space, else ", ".
fn join(parts: &[&str]) -> String {
    let mut made = String::new();
    for part in parts {
        let part = py::strip(py::strip(part).trim_matches(','));
        if part.is_empty() {
            continue;
        }
        if made.is_empty() {
            made = part.to_string();
        } else if ends_sentence().is_match(&made) {
            made = format!("{made} {part}");
        } else {
            made = format!("{made}, {part}");
        }
    }
    made
}

/// `Works._recipe_cards`: a recipe's cards made ready for this host, as (prompt, negative,
/// picks). A card this host does not have, or has with other words, has its words written into
/// the texts; its name goes into `loose`.
fn recipe_cards(here: &Here, prompt: String, negative: String, cards: Option<&Value>, loose: &mut Vec<String>) -> (String, String, Vec<Value>) {
    let (mut prompt, mut negative) = (prompt, negative);
    let mut picks = Vec::new();
    for card in cards.and_then(Value::as_array).into_iter().flatten() {
        let Some(Value::String(name)) = card.get("name") else { continue };
        // `card.get("source") or ""`: a source that is no text names no pack.
        let source = match card.get("source") {
            Some(Value::String(text)) => Some(text.clone()),
            other if !truthy(other) => Some(String::new()),
            _ => None,
        };
        if let Some(mine) = source.and_then(|source| here.cards.get(here.places, &source, name)) {
            let same = |field: &str| card.get(field).is_some_and(|value| py_eq(value, &mine[field]));
            if same("prompt") && same("negative") {
                picks.push(json!({"source": card.get("source").cloned().unwrap_or(Value::Null), "name": name}));
                continue;
            }
        }
        loose.push(match card.get("title") {
            title if truthy(title) => title.map(py_str).unwrap_or_default(),
            _ => name.clone(),
        });
        for field in ["prompt", "negative"] {
            let piece = text_of(card.get(field));
            let current = if field == "prompt" { &prompt } else { &negative };
            let merged = if piece.contains(PLACEHOLDER) { piece.replace(PLACEHOLDER, current) } else { join(&[current, &piece]) };
            if field == "prompt" {
                prompt = merged;
            } else {
                negative = merged;
            }
        }
    }
    (prompt, negative, picks)
}

/// A string as the request has it: its text, "" for anything else.
fn string_in(value: Option<&Value>) -> String {
    value.and_then(Value::as_str).unwrap_or("").to_string()
}

/// `next(name == wanted) or next(short(name) == short(wanted))`: the first of `names` that is
/// `wanted` (a text), else, when `by_file`, the first whose file is that of `wanted` as text.
fn found_model(names: &[String], wanted: &Value, by_file: bool) -> Option<String> {
    let exact = wanted.as_str().and_then(|text| names.iter().find(|name| name.as_str() == text && !name.is_empty()).cloned());
    exact.or_else(|| {
        let short = model_file(&py_str(wanted));
        by_file.then(|| names.iter().find(|name| model_file(name) == short).cloned()).flatten()
    })
}

fn listed(facts: &Value, key: &str) -> Vec<String> {
    facts.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(|name| name.as_str().map(str::to_string)).collect()
}

/// `Works._recipe_extras_notes`: what became of a recipe's regions, sampling options,
/// checkpoints mixed in or switched to, guides and references on this host.
fn extras_notes(given: &Map<String, Value>, request: &Value) -> Vec<String> {
    let mut notes = Vec::new();
    if let Some(Value::Object(regions)) = given.get("regions") {
        if !regions.is_empty() {
            let parts = if truthy(request.get("regions")) { request["regions"]["prompts"].as_array().map_or(0, Vec::len) } else { 0 };
            notes.push(if parts > 0 {
                format!("The regions of the frame ({parts} parts) are in the request.")
            } else {
                "The recipe's regions could not be used here.".to_string()
            });
        }
    }
    if truthy(given.get("sampling")) {
        let mut kept: Vec<String> = request.get("sampling").and_then(Value::as_object).map(|map| map.keys().cloned().collect()).unwrap_or_default();
        kept.sort();
        let mut dropped: Vec<String> = match given.get("sampling") {
            Some(Value::Object(map)) => map.keys().filter(|key| !kept.contains(key)).cloned().collect(),
            _ => Vec::new(),
        };
        dropped.sort();
        if !kept.is_empty() {
            notes.push(format!("Sampling options in the request: {}.", kept.join(", ")));
        }
        if !dropped.is_empty() {
            let missing: Vec<&String> = dropped.iter().filter(|key| key.contains(':')).collect();
            if !missing.is_empty() {
                notes.push(format!(
                    "Sampling options of add-ons that are not on here, left out: {}.",
                    missing.iter().map(|key| key.as_str()).collect::<Vec<_>>().join(", ")
                ));
            }
            if missing.len() < dropped.len() {
                let plain: Vec<&str> = dropped.iter().filter(|key| !key.contains(':')).map(String::as_str).collect();
                notes.push(format!("Sampling options left out: {}.", plain.join(", ")));
            }
        }
    }
    for (key, kept_text, gone_text) in [
        ("mix", "The checkpoint {} is mixed in.", "The checkpoint {} to mix in is not here: left out."),
        ("switch", "The last steps go on with {}.", "The second checkpoint {} is not here: left out."),
    ] {
        if let Some(Value::Object(other)) = given.get(key) {
            if truthy(other.get("model")) {
                let short = model_file(&py_str(&other["model"]));
                let text = if truthy(request.get(key)) { kept_text } else { gone_text };
                notes.push(text.replace("{}", &short));
            }
        }
    }
    for (key, ident, label) in [("refs", "id", "Reference pictures"), ("controls", "ref", "Guides")] {
        let asked = given.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
        if asked.is_empty() {
            continue;
        }
        let got: Vec<Value> = request.get(key).and_then(Value::as_array).into_iter().flatten().map(|one| one.get(ident).cloned().unwrap_or(Value::Null)).collect();
        let gone: Vec<String> = asked
            .iter()
            .filter_map(Value::as_object)
            .filter(|one| {
                let ident = one.get(ident).cloned().unwrap_or(Value::Null);
                !got.iter().any(|kept| py_eq(kept, &ident))
            })
            .map(|one| if truthy(one.get("card")) { py_str(&one["card"]) } else { "a picture".to_string() })
            .collect();
        if !got.is_empty() {
            notes.push(format!("{label} in the request: {}.", got.len()));
        }
        if !gone.is_empty() {
            notes.push(format!("{label} left out, their card or model is not here: {}.", gone.join(", ")));
        }
    }
    notes
}

/// `Works._missing_luts`: a note for each LUT a look uses that is not here.
fn missing_luts(stack: &Value, here: &Here) -> Vec<String> {
    let Ok(stack) = adjust::clean_stack(Some(stack)) else { return Vec::new() };
    let mut there: Option<std::collections::HashSet<String>> = None;
    let mut notes = Vec::new();
    for step in stack.get("steps").and_then(Value::as_array).into_iter().flatten() {
        if step.get("op") != Some(&json!("lut")) || !truthy(step.get("lut")) {
            continue;
        }
        let id = string_in(step.get("lut"));
        let there = there.get_or_insert_with(|| luts::ids(&here.places.data));
        if !(luts::is_id(&id) && there.contains(&id)) {
            let shown = if truthy(step.get("name")) { py_str(&step["name"]) } else { py_str(&step["lut"]) };
            notes.push(format!("Its look uses the LUT “{shown}”, which is not here: take its .cube file in under Colour."));
        }
    }
    notes
}

/// POST /recipes/use: body["id"].
pub fn answer_use(recipes: &Recipes, looks: &Looks, body: &Map<String, Value>, here: &Here) -> (u16, Value) {
    let Some(recipe) = recipes.get(&py::id_text(body.get("id"))) else {
        return (404, json!({"error": "There is no such recipe."}));
    };
    let facts = here.facts;
    let mut notes: Vec<String> = Vec::new();
    let mut given = recipe.get("request").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut loose: Vec<String> = Vec::new();
    let (prompt, negative, picks) =
        recipe_cards(here, string_in(given.get("prompt")), string_in(given.get("negative")), given.get("cards"), &mut loose);
    if let Some(Value::Object(parts)) = given.get("regions").cloned() {
        if let (Some(Value::Array(cards)), Some(Value::Array(prompts))) = (parts.get("cards"), parts.get("prompts")) {
            // Each part's cards the same way, into that part's words.
            let mut prompts = prompts.clone();
            let mut negatives = parts.get("negatives").and_then(Value::as_array).cloned().unwrap_or_default();
            while negatives.len() < prompts.len() {
                negatives.push(json!(""));
            }
            let mut chosen = Vec::new();
            for (number, cards) in cards.iter().take(prompts.len()).enumerate() {
                let (words, unwanted, mine) =
                    recipe_cards(here, text_of(prompts.get(number)), text_of(negatives.get(number)), Some(cards), &mut loose);
                prompts[number] = json!(words);
                negatives[number] = json!(unwanted);
                chosen.push(Value::Array(mine));
            }
            let mut parts = parts.clone();
            parts.insert("prompts".into(), Value::Array(prompts));
            parts.insert("negatives".into(), Value::Array(negatives));
            parts.insert("cards".into(), Value::Array(chosen));
            given.insert("regions".into(), Value::Object(parts));
        }
    }
    if !loose.is_empty() {
        notes.push(format!("Cards that are not in your packs, written into the texts instead: {}.", loose.join(", ")));
    }
    given.insert("prompt".into(), json!(prompt));
    given.insert("negative".into(), json!(negative));
    given.insert("cards".into(), Value::Array(picks));
    let models = listed(facts, "models");
    let loaded = string_in(facts.get("model"));
    let wanted_value = given.get("model").cloned().unwrap_or(Value::Null);
    let wanted = text_of(Some(&wanted_value));
    let found = found_model(&models, &wanted_value, truthy(Some(&wanted_value)));
    if !wanted.is_empty() && found.is_none() && model_file(&wanted) != model_file(&loaded) {
        notes.push(format!("The checkpoint {} is not here: the one that is loaded is used.", model_file(&wanted)));
    }
    let model = match found {
        Some(name) if name != loaded => name,
        _ => String::new(),
    };
    given.insert("model".into(), json!(model));
    // A checkpoint mixed in or switched to is found by its name the same way.
    for key in ["mix", "switch"] {
        if let Some(Value::Object(other)) = given.get(key).cloned() {
            if let Some(Value::String(name)) = other.get("model") {
                let found = found_model(&models, &json!(name), true);
                let mut other = other.clone();
                other.insert("model".into(), json!(found.unwrap_or_else(|| name.clone())));
                given.insert(key.into(), Value::Object(other));
            }
        }
    }
    // A sampler or a schedule the other kind of host calls by another name is the same one here,
    // under this host's name, when the table of names knows the pair.
    for (key, label) in [("sampler", "sampler"), ("scheduler", "schedule")] {
        let have = listed(facts, &format!("{key}s"));
        let Some(Value::String(wanted)) = given.get(key).cloned() else { continue };
        if wanted.is_empty() || have.contains(&wanted) {
            continue;
        }
        let pairs = pairs_in_order(&here.places.data, key);
        let mut candidates: Vec<String> = pairs.iter().find(|(name, _)| *name == wanted).map(|(_, label)| label.clone()).into_iter().collect();
        candidates.extend(pairs.into_iter().filter(|(_, same)| *same == wanted).map(|(other, _)| other));
        if let Some(mine) = candidates.into_iter().find(|name| !name.is_empty() && have.contains(name)) {
            notes.push(format!("The {label} {wanted} is called {mine} here."));
            given.insert(key.into(), json!(mine));
        }
    }
    let given_value = Value::Object(given.clone());
    let cleaned = request::clean_here(&given_value, facts, here.cards, here.places);
    for (key, label) in [("sampler", "sampler"), ("scheduler", "schedule")] {
        if truthy(given.get(key)) && !py_eq(&cleaned[key], &given[key]) {
            let used = if truthy(cleaned.get(key)) { py_str(&cleaned[key]) } else { "the host's own".to_string() };
            notes.push(format!("The {label} {} is not here: {used} is used.", py_str(&given[key])));
        }
    }
    notes.extend(extras_notes(&given, &cleaned));
    if let Some(look @ Value::Object(_)) = recipe.get("look") {
        // The look goes into Adjust's Looks; it is not put on anything by itself.
        let name = if truthy(recipe.get("name")) { py_str(&recipe["name"]) } else { "Recipe".to_string() };
        if let Some(name) = looks.take_in(&name, look) {
            notes.push(format!("Its look is in Adjust’s Looks: {name}."));
            notes.extend(missing_luts(look, here));
        }
    }
    let mut finish = Value::Null;
    if let Some(kept) = recipe.get("finish") {
        finish = request::clean_finish(kept, facts);
        let asked = kept.get("upscaler");
        if truthy(asked) && !py_eq(&finish["upscaler"], asked.unwrap_or(&Value::Null)) {
            let used = if truthy(finish.get("upscaler")) { py_str(&finish["upscaler"]) } else { "none".to_string() };
            notes.push(format!("The upscaler {} is not here: {used} is used.", py_str(asked.unwrap_or(&Value::Null))));
        }
    }
    (200, json!({"recipe": recipe, "request": cleaned, "finish": finish, "axes": recipe.get("axes").cloned().unwrap_or(Value::Null), "notes": notes}))
}

/// The pairs of names.json for one key, in the file's order (Works.names keeps a dict, whose
/// order is the file's).
fn pairs_in_order(data: &std::path::Path, key: &str) -> Vec<(String, String)> {
    let Ok(raw) = std::fs::read_to_string(data.join("names.json")) else { return Vec::new() };
    let Ok(Value::Object(read)) = serde_json::from_str::<Value>(&raw) else { return Vec::new() };
    match read.get(key) {
        Some(Value::Object(table)) => table.iter().map(|(name, label)| (name.clone(), py_str(label))).collect(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_joined_as_the_engine_joins_them() {
        assert_eq!(join(&["a cat", "ink"]), "a cat, ink");
        assert_eq!(join(&["A cat.", "ink"]), "A cat. ink");
        assert_eq!(join(&["\"Hi!\"", "x"]), "\"Hi!\" x");
        assert_eq!(join(&[" , a ,", "", ",,", "b"]), "a, b");
        assert_eq!(join(&["a…", "b"]), "a… b");
    }
}
