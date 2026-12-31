//! Making recipes: the way of working the page has now (`POST /recipes/save`) and how a picture
//! of the library was made (`POST /recipes/from`), kept as recipes. A port of
//! `Works.answer_recipe_save`, `answer_recipe_from`, `_recipe_request` and `regions_as_written`
//! of nyxdiffusion/web.py; tests/test_recipes_making_rust.py holds the two to one answer.
//!
//! A request is checked as the engine checks it (`request::clean_here`, with the host's facts,
//! the cards of the packs and the reference cards); the recipe is kept by `recipes::Recipes`.

use serde_json::{json, Map, Value};

use crate::cards::{Cards, Places};
use crate::checkpoint_names;
use crate::library::{truthy, Library, Trouble};
use crate::recipes::{Recipes, MARK};
use crate::request;

/// What a recipe of the request names, number or name.
const KEPT: [&str; 21] = ["prompt", "negative", "width", "height", "steps", "cfg", "seed", "variation", "subseed", "count", "shift", "guidance", "sampler", "scheduler", "model", "prediction", "clipSkip", "vae", "transparent", "seamless", "asWritten"];
const EXTRAS: [&str; 6] = ["regions", "sampling", "mix", "switch", "controls", "refs"];
/// library.ADJUSTED: params["fixed"] of a version Adjust made.
const ADJUSTED: &str = "adjust";

/// `web.carried`: a version's params as a tool other than Adjust carries them into what it
/// makes: without Adjust's grade, which is of that version alone.
pub fn carried(params: &Map<String, Value>) -> Map<String, Value> {
    params.iter().filter(|(key, value)| key.as_str() != "adjust" && !(key.as_str() == "fixed" && **value == json!(ADJUSTED))).map(|(key, value)| (key.clone(), value.clone())).collect()
}

/// What a recipe is made with on this host: its facts, its cards and where they are.
pub struct Here<'a> {
    pub facts: &'a Value,
    pub cards: &'a Cards,
    pub places: &'a Places,
}

impl Here<'_> {
    fn clean(&self, given: &Value) -> Value {
        request::clean_here(given, self.facts, self.cards, self.places)
    }

    /// The whole cards of picks ({source, name}), those no pack has left out.
    fn whole_cards(&self, picks: Option<&Value>) -> Value {
        let picks = picks.and_then(Value::as_array).cloned().unwrap_or_default();
        Value::Array(
            picks
                .iter()
                .filter_map(|pick| {
                    let source = pick.get("source").and_then(Value::as_str)?;
                    let name = pick.get("name").and_then(Value::as_str)?;
                    let mut card = self.cards.get(self.places, source, name)?;
                    if pick.get("written") == Some(&Value::Bool(true)) {
                        card["written"] = json!(true);
                    }
                    Some(card)
                })
                .collect(),
        )
    }

    /// `Works._recipe_request`: a cleaned request as a recipe holds it, the cards whole, the
    /// checkpoint by its name also when it is the one that is loaded, guides and references
    /// with the name of their card.
    pub fn recipe_request(&self, request: &Value) -> Value {
        let mut kept = Map::new();
        for key in KEPT {
            if let Some(value) = request.get(key) {
                kept.insert(key.to_string(), value.clone());
            }
        }
        let model = request.get("model").filter(|model| truthy(Some(model))).or_else(|| self.facts.get("model"));
        kept.insert("model".into(), model.cloned().unwrap_or(Value::Null));
        kept.insert("cards".into(), self.whole_cards(request.get("cards")));
        let names = crate::references::names(&self.places.data);
        let named = |id: Option<&Value>| -> Value {
            id.and_then(Value::as_str).and_then(|id| names.get(id)).cloned().unwrap_or_else(|| json!(""))
        };
        for key in EXTRAS {
            let Some(value) = request.get(key).filter(|value| truthy(Some(value))) else { continue };
            let value = match key {
                "refs" | "controls" => {
                    let ident = if key == "refs" { "id" } else { "ref" };
                    Value::Array(
                        value
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|one| {
                                let mut one = one.as_object().cloned().unwrap_or_default();
                                let card = named(one.get(ident));
                                one.insert("card".into(), card);
                                Value::Object(one)
                            })
                            .collect(),
                    )
                }
                "regions" if truthy(value.get("cards")) => {
                    let mut regions = value.as_object().cloned().unwrap_or_default();
                    let parts: Vec<Value> =
                        value["cards"].as_array().into_iter().flatten().map(|picks| self.whole_cards(Some(picks))).collect();
                    regions.insert("cards".into(), Value::Array(parts));
                    Value::Object(regions)
                }
                _ => value.clone(),
            };
            kept.insert(key.to_string(), value);
        }
        Value::Object(kept)
    }
}

/// `regions_as_written`: a picture's regions with each part's words as they were written, before
/// its cards were put into them. Regions that do not have their words apart have the cards'
/// words in them already: no cards twice.
pub fn regions_as_written(given: Option<&Value>) -> Value {
    let Some(Value::Object(given)) = given else { return given.cloned().unwrap_or(Value::Null) };
    let Some(Value::Object(own)) = given.get("own") else {
        return Value::Object(given.iter().filter(|(key, _)| key.as_str() != "cards").map(|(k, v)| (k.clone(), v.clone())).collect());
    };
    let mut made: Map<String, Value> = given.iter().filter(|(key, _)| key.as_str() != "own").map(|(k, v)| (k.clone(), v.clone())).collect();
    for key in ["prompts", "negatives"] {
        if let Some(Value::Array(words)) = own.get(key) {
            made.insert(key.to_string(), Value::Array(words.clone()));
        }
    }
    Value::Object(made)
}

pub(crate) fn kept_answer(recipes: &Recipes, recipe: Map<String, Value>, id: Option<&str>) -> (u16, Value) {
    match recipes.save(&Value::Object(recipe), id) {
        Ok(saved) => (200, json!({"recipe": saved, "recipes": recipes.list()})),
        Err(refused) => refused.answer("That file is not a recipe."),
    }
}

/// POST /recipes/save: body["name"], body["note"], body["request"], body["finish"], body["axes"],
/// body["parts"] (what of it is kept, all without it); with body["id"], in place of that recipe,
/// which keeps its name, its note and its day.
pub fn answer_save(recipes: &Recipes, body: &Map<String, Value>, here: &Here) -> (u16, Value) {
    let field = |key: &str| body.get(key).cloned().unwrap_or(Value::Null);
    let mut recipe = Map::new();
    recipe.insert("kind".into(), json!(MARK));
    recipe.insert("name".into(), field("name"));
    recipe.insert("note".into(), field("note"));
    recipe.insert("request".into(), here.recipe_request(&here.clean(&field("request"))));
    recipe.insert("finish".into(), request::clean_finish(&field("finish"), here.facts));
    recipe.insert("axes".into(), field("axes"));
    recipe.insert("parts".into(), field("parts"));
    let id = crate::py::id_text(body.get("id"));
    if id.is_empty() {
        return kept_answer(recipes, recipe, None);
    }
    let Some(old) = recipes.get(&id).filter(|old| !old.contains_key("addon")) else {
        return (404, json!({"error": "There is no such recipe."}));
    };
    for key in ["name", "note", "created"] {
        recipe.insert(key.into(), old.get(key).cloned().unwrap_or(Value::Null));
    }
    let (status, answer) = kept_answer(recipes, recipe, Some(&id));
    if status == 200 {
        // Its example and its pictures were of what it held before.
        recipes.forget_pictures(&id);
    }
    (status, answer)
}

/// POST /recipes/from: a recipe of how a picture of a sheet was made, body["id"], body["name"],
/// body["note"]. Its own words and its cards when the picture has them apart, else its whole
/// prompt; its settings and its seed; how it was finished, when it was; the grade of its newest
/// version without lettering, when Adjust made that one. `count` is the form's own.
pub fn answer_from(recipes: &Recipes, library: &Library, body: &Map<String, Value>, here: &Here, count: Value, sha_of: &dyn Fn(&str) -> String) -> Result<(u16, Value), Trouble> {
    let shown = crate::py::id_text(body.get("id"));
    let mut record = library.record(&shown)?;
    if let Some(found) = &record {
        let kind = found.get("kind").cloned().unwrap_or_else(|| json!("draft"));
        if kind != "draft" {
            let parent = found.get("parent").filter(|parent| truthy(Some(parent))).and_then(Value::as_str).unwrap_or("").to_string();
            record = if parent.is_empty() { None } else { library.record(&parent)? };
        }
    }
    let Some(record) = record else {
        return Ok((404, json!({"error": "That picture is not in the library."})));
    };
    let params = record.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut given = params.clone();
    given.insert("width".into(), record.get("width").cloned().unwrap_or(Value::Null));
    given.insert("height".into(), record.get("height").cloned().unwrap_or(Value::Null));
    given.insert("count".into(), count);
    match params.get("own") {
        Some(Value::Object(own)) => {
            given.insert("prompt".into(), own.get("prompt").cloned().unwrap_or(Value::Null));
            given.insert("negative".into(), own.get("negative").cloned().unwrap_or(Value::Null));
        }
        // The prompt of the picture has the cards' words in it already.
        _ => {
            given.insert("cards".into(), json!([]));
        }
    }
    given.insert("regions".into(), regions_as_written(params.get("regions")));
    let name = match body.get("name") {
        Some(name) if truthy(Some(name)) => name.clone(),
        _ => json!(format!("Seed {}", params.get("seed").map_or(String::new(), crate::py::py_str))),
    };
    let mut recipe = Map::new();
    recipe.insert("kind".into(), json!(MARK));
    recipe.insert("name".into(), name);
    recipe.insert("note".into(), body.get("note").cloned().unwrap_or(Value::Null));
    // The checkpoint by its name here; where that is not certain, as written, which is said when
    // the recipe is used.
    let wanted = checkpoint_names::wanted(&crate::importing::text_or_empty(params.get("model")), &crate::importing::text_or_empty(params.get(checkpoint_names::HASH)));
    let models: Vec<String> = here.facts.get("models").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
    let meant = checkpoint_names::find(&wanted, &crate::importing::text_or_empty(params.get(checkpoint_names::HASH)), &models, sha_of);
    let certain = meant.alike == 1 && !meant.other;
    if certain {
        given.insert("model".into(), json!(meant.name));
    }
    let mut request = here.recipe_request(&here.clean(&Value::Object(given)));
    if !wanted.is_empty() && !certain {
        let code = crate::importing::text_or_empty(params.get(checkpoint_names::HASH));
        request["model"] = json!(checkpoint_names::with_hash(&wanted, &code));
    }
    recipe.insert("request".into(), request);
    let id = record.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    if let Some(last) = library.finished_as(&shown, &id)? {
        let how = last.get("params").and_then(|params| params.get("finish")).cloned().unwrap_or(Value::Null);
        recipe.insert("finish".into(), request::clean_finish(&how, here.facts));
    }
    let clean = library.tray()?.into_iter().find(|picture| picture.get("id").and_then(Value::as_str) == Some(id.as_str()));
    let clean = clean.and_then(|picture| picture.get("clean").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
    if !clean.is_empty() {
        if let Some(graded) = library.record(&clean)? {
            let params = graded.get("params").cloned().unwrap_or(Value::Null);
            if params.get("fixed") == Some(&json!(ADJUSTED)) {
                if let Some(Value::Object(adjust)) = params.get("adjust") {
                    recipe.insert("look".into(), adjust.get("stack").cloned().unwrap_or(Value::Null));
                }
            }
        }
    }
    Ok(kept_answer(recipes, recipe, None))
}
