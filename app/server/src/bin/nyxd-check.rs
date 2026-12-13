//! Puts the server's checks to many values at once, for the tests that hold them to the
//! engine's (tests/test_adjust_rust.py). Reads one JSON value a line from stdin and writes one
//! answer a line: {"ok": the cleaned value} or {"refused": the sentence}. A line that is not
//! JSON gets {"unread": true}.
//!
//! nyxd-check stack    the value is a stack of Adjust (adjust::clean_stack, without brushes too)
//! nyxd-check recipe   the value is a recipe (recipes::clean): {"ok": it} or {"none": true}
//! nyxd-check request  {"given", "facts", "cards": [[source, name], ...], "refs": [id, ...]}:
//!                     {"ok": request::clean, "finish": request::clean_finish, "problem":
//!                     request::regions_problem of given's regions}
//! nyxd-check merge    {"given", "models", "loras"}: {"ok": the recipe} or {"refused": the sentence}
//! nyxd-check constants  (one line in, anything): {"ok": request::constants()}
//! nyxd-check lut  {"data": [bytes]}: {"ok": luts::content_id or null}
//! nyxd-check pixels  {"width", "height", "channels", "data": base64, "op": "resize" | "reduce" |
//!                     "thumbnail" | "white" | "jpeg" (q88) | "webp" (lossy, "quality") | "decode" (pictures::open), and "size", "filter", "box", "gap", "factor",
//!                     "side", "alpha" (base64) as each takes}: {"ok": base64 pixels, "width",
//!                     "height"}
//! nyxd-check folders  {"data", "styles", "style_grid", "facts", "given", "keys": [[source, name], ...]}:
//!                     {"ok": request::clean_here, "cards": the whole card or null for each key,
//!                     "refs": references::kept, "names": references::names}

use std::io::{BufRead, Write};

use serde_json::{json, Value};

fn data_of(given: &Value) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(given["data"].as_str().unwrap_or("")).unwrap_or_default()
}

fn pixels(given: &Value) -> Value {
    use base64::Engine;
    use nyxd_server::pictures::{self, Filter, Pixels};
    let engine = base64::engine::general_purpose::STANDARD;
    if given["op"] == "decode" {
        return match pictures::open(&data_of(given)) {
            Some(opened) => json!({"ok": engine.encode(&opened.rgb.data), "width": opened.rgb.width, "height": opened.rgb.height,
                                   "alpha": opened.alpha.map(|alpha| engine.encode(alpha))}),
            None => json!({"none": true}),
        };
    }
    let number = |key: &str| given[key].as_u64().unwrap_or(0) as u32;
    let data = engine.decode(given["data"].as_str().unwrap_or("")).unwrap_or_default();
    let picture = Pixels::new(number("width"), number("height"), number("channels") as usize, data);
    let filter = match given["filter"].as_str() {
        Some("bilinear") => Filter::Bilinear,
        Some("bicubic") => Filter::Bicubic,
        _ => Filter::Lanczos,
    };
    let size = |key: &str, at: usize| given[key][at].as_u64().unwrap_or(0) as u32;
    let made = match given["op"].as_str() {
        Some("resize") => {
            let area = [0, 1, 2, 3].map(|at| given["box"][at].as_f64().unwrap_or(0.0));
            pictures::resize(&picture, size("size", 0), size("size", 1), filter, area)
        }
        Some("gap") => pictures::resize_gap(&picture, size("size", 0), size("size", 1), filter, given["gap"].as_f64()),
        Some("reduce") => pictures::reduce(&picture, size("factor", 0), size("factor", 1)),
        Some("thumbnail") => pictures::thumbnail(&picture, number("side")),
        Some("webp") => return json!({"ok": engine.encode(pictures::webp(&picture, given["quality"].as_f64().unwrap_or(85.0) as f32))}),
        Some("jpeg") => return json!({"ok": engine.encode(pictures::jpeg(&picture, 88))}),
        Some("white") => pictures::on_white(&picture, &engine.decode(given["alpha"].as_str().unwrap_or("")).unwrap_or_default()),
        _ => return json!({"unread": true}),
    };
    json!({"ok": engine.encode(&made.data), "width": made.width, "height": made.height})
}

fn main() {
    let what = std::env::args().nth(1).unwrap_or_default();
    let stdin = std::io::stdin();
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let answer = match serde_json::from_str::<Value>(&line) {
            Err(_) => json!({"unread": true}),
            Ok(given) => match what.as_str() {
                "pixels" => pixels(&given),
                "stack" => match nyxd_server::adjust::clean_stack(Some(&given)) {
                    Ok(stack) => json!({"ok": stack, "plain": nyxd_server::adjust::without_brushes(&stack)}),
                    Err(refused) => json!({"refused": refused.0}),
                },
                "recipe" => match nyxd_server::recipes::clean(&given) {
                    Some(recipe) => json!({"ok": recipe}),
                    None => json!({"none": true}),
                },
                "request" => {
                    let cards: std::collections::HashSet<(String, String)> = given["cards"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|pair| Some((pair.get(0)?.as_str()?.to_string(), pair.get(1)?.as_str()?.to_string())))
                        .collect();
                    let refs: std::collections::HashSet<String> =
                        given["refs"].as_array().into_iter().flatten().filter_map(|id| id.as_str().map(str::to_string)).collect();
                    let has_card = |source: &str, name: &str| cards.contains(&(source.to_string(), name.to_string()));
                    let has_ref = |id: &str| refs.contains(id);
                    let request = &given["given"];
                    json!({"ok": nyxd_server::request::clean(request, &given["facts"], &has_card, &has_ref),
                           "finish": nyxd_server::request::clean_finish(request, &given["facts"]),
                           "problem": nyxd_server::request::regions_problem(request.get("regions"))})
                }
                "merge" => {
                    let models = given["models"].as_array().cloned().unwrap_or_default();
                    let loras = given["loras"].as_array().cloned();
                    match nyxd_server::request::clean_merge(&given["given"], &models, loras.as_deref()) {
                        Ok(recipe) => json!({"ok": recipe}),
                        Err(refused) => json!({"refused": refused}),
                    }
                }
                "constants" => json!({"ok": nyxd_server::request::constants()}),
                "lut" => {
                    let bytes: Vec<u8> = given["data"].as_array().into_iter().flatten().filter_map(|b| b.as_u64().map(|b| b as u8)).collect();
                    json!({"ok": nyxd_server::luts::content_id(&bytes)})
                }
                "folders" => {
                    let folder = |key: &str| given[key].as_str().map(std::path::PathBuf::from);
                    let places = nyxd_server::cards::Places { styles: folder("styles"), style_grid: folder("style_grid"), data: folder("data").unwrap_or_default() };
                    let cards = nyxd_server::cards::Cards::default();
                    let found: Vec<Value> = given["keys"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|key| cards.get(&places, key[0].as_str().unwrap_or_default(), key[1].as_str().unwrap_or_default()).unwrap_or(Value::Null))
                        .collect();
                    json!({"ok": nyxd_server::request::clean_here(&given["given"], &given["facts"], &cards, &places),
                           "cards": found, "refs": nyxd_server::references::kept(&places.data),
                           "names": nyxd_server::references::names(&places.data)})
                }
                _ => json!({"refused": format!("nyxd-check does not know \"{what}\"")}),
            },
        };
        writeln!(out, "{answer}").expect("stdout is open");
    }
}
