//! Edits of Adjust copied from one picture to others: its colour and its grain. What is painted or
//! masked, the crop and every other step belong to their own picture and are never copied.

use serde_json::{json, Value};

use super::{adjust, adjust_refused, adjust_source, answered, ask_library, graded, importing, library, object_of, Shared};

/// The steps that are the colour of a picture.
const COLOUR: [&str; 10] = ["white_balance", "levels", "haze", "curve", "hsl", "saturation", "split_toning", "lut", "colour_match", "gradient_map"];

/// Which part of the edits a step is: "colour", "grain", or "" for what stays with its picture.
fn part_of(op: &str) -> &'static str {
    if op == "grain" {
        "grain"
    } else if COLOUR.contains(&op) {
        "colour"
    } else {
        ""
    }
}

fn op_of(step: &Value) -> &str {
    step.get("op").and_then(Value::as_str).unwrap_or("")
}

fn steps_of(stack: &Value) -> Vec<Value> {
    stack.get("steps").and_then(Value::as_array).cloned().unwrap_or_default()
}

/// Whether a step does anything.
fn works(step: &Value) -> bool {
    !super::grade::changes_nothing(&json!({"v": 1, "steps": [step], "parts": []}))
}

/// What a stack has to copy: the steps of each part, and how many are left with the picture.
fn holds(stack: &Value) -> Value {
    let steps: Vec<Value> = steps_of(stack).into_iter().filter(works).collect();
    let of = |part: &str| steps.iter().filter(|step| part_of(op_of(step)) == part).map(|step| op_of(step).to_string()).collect::<Vec<_>>();
    let parts = stack.get("parts").and_then(Value::as_array).map_or(0, Vec::len);
    json!({"colour": of("colour"), "grain": of("grain"), "left": of("").len() + parts})
}

/// The stack of `to` with the parts asked for taken from `from`; the rest of it stays as it is.
fn merged(from: &Value, to: &Value, parts: &[String]) -> Value {
    let asked = |step: &Value| parts.iter().any(|part| part == part_of(op_of(step)));
    let mut steps: Vec<Value> = steps_of(from).into_iter().filter(|step| asked(step) && works(step)).collect();
    steps.extend(steps_of(to).into_iter().filter(|step| !asked(step)));
    steps.sort_by_key(|step| super::grade::slot(op_of(step)));
    json!({"v": 1, "steps": steps, "parts": to.get("parts").cloned().unwrap_or(json!([]))})
}

/// A kept stack, checked; none is an empty one. One that cannot be read is refused, never taken for
/// empty: the edits of the picture it is of would be lost in its new version.
fn clean(stack: Option<Value>) -> Result<Value, String> {
    match stack {
        None => Ok(json!({"v": 1, "steps": [], "parts": []})),
        Some(stack) => adjust::clean_stack(Some(&stack)).map_err(|why| adjust_refused(why).1["error"].as_str().unwrap_or("").to_string()),
    }
}

const GONE: &str = "That picture is not in the library.";

/// POST /adjust/copy {"from", "to", "parts", "look"}: `from` and `to` are versions, `parts` of "colour"
/// and "grain". With `look` nothing is kept: what there is to copy, and the stack `to` would get on
/// its `source`. Without it `to`'s picture gets a new version.
pub(super) async fn copy(axum::extract::State(shared): axum::extract::State<Shared>, body: axum::body::Bytes) -> axum::response::Response {
    let given = object_of(&body);
    let run = super::addon_runner(&shared);
    let luts = shared.luts.clone();
    let answer = ask_library(&shared, move |library, packs| {
        let text = |key: &str| importing::text_or_empty(given.get(key));
        let parts: Vec<String> = given.get("parts").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
        let whole = |id: &str| Ok::<_, library::Trouble>(library.record(id)?.filter(|record| !library::truthy(record.get("early"))));
        if whole(&text("from"))?.is_none() {
            return Ok((404, json!({"error": GONE})));
        }
        let from = match clean(adjust_source(library, &text("from"))?.1) {
            Ok(from) => from,
            Err(why) => return Ok((400, json!({"error": why}))),
        };
        let held = holds(&from);
        if text("to").is_empty() {
            return Ok((200, json!({"holds": held})));
        }
        let Some(version) = whole(&text("to"))? else { return Ok((404, json!({"error": GONE}))) };
        let (source, was) = adjust_source(library, &text("to"))?;
        let was = match clean(was) {
            Ok(was) => was,
            Err(why) => return Ok((400, json!({"error": why}))),
        };
        let stack = merged(&from, &was, &parts);
        if given.get("look") == Some(&json!(true)) {
            return Ok((200, json!({"holds": held, "source": source, "stack": stack})));
        }
        if !parts.iter().any(|part| held.get(part).and_then(Value::as_array).is_some_and(|steps| !steps.is_empty())) {
            return Ok((400, json!({"error": "There is nothing of that to copy."})));
        }
        if let Some(missing) = super::grade::lut_missing(&stack, &luts) {
            return Ok((400, json!({"error": missing})));
        }
        let parent = importing::text_or_empty(version.get("parent"));
        let draft = if version.get("kind").and_then(Value::as_str) == Some("final") { library.record(&parent)? } else { Some(version) };
        let Some(record) = draft.filter(|draft| !library::truthy(draft.get("params").and_then(|params| params.get("page")))) else {
            return Ok((404, json!({"error": GONE})));
        };
        if stack == was {
            return Ok((200, json!({"version": ""})));
        }
        Ok(match graded(library, &packs, &luts, &record, &source, &stack, "", "", &run)? {
            Ok(Some(made)) => (200, json!({"version": made["id"]})),
            Ok(None) => (404, json!({"error": GONE})),
            Err(why) => (400, json!({"error": why})),
        })
    })
    .await;
    answer.map_or_else(|response| response, |(status, told)| answered(status, told))
}

/// POST /adjust/copy/undo {"versions"}: each taken back while it is still the newest of its picture.
pub(super) async fn undo(axum::extract::State(shared): axum::extract::State<Shared>, body: axum::body::Bytes) -> axum::response::Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, _| {
        let (mut taken, mut left) = (0, 0);
        for version in given.get("versions").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
            // Only what a copy of edits made may go this way.
            let Some(record) = library.record(version)?.filter(|record| record.get("params").and_then(|params| params.get("fixed")) == Some(&json!("adjust"))) else { continue };
            if library.take_back(version, &importing::text_or_empty(record.get("parent")))? { taken += 1 } else { left += 1 }
        }
        Ok((200, json!({"taken": taken, "left": left})))
    })
    .await;
    answer.map_or_else(|response| response, |(status, told)| answered(status, told))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colour_and_grain_are_copied_and_the_rest_stays_with_its_picture() {
        let from = json!({"v": 1, "steps": [{"op": "grain", "on": true, "amount": 40, "size": 1.0, "colour": 0}, {"op": "white_balance", "on": true, "temperature": 30, "tint": 0},
                                            {"op": "vignette", "on": true, "amount": -40}, {"op": "levels", "on": false}], "parts": []});
        let to = json!({"v": 1, "steps": [{"op": "clarity", "on": true, "amount": 20}, {"op": "white_balance", "on": true, "temperature": -50, "tint": 0}], "parts": [{"mask": {"kind": "circle"}}]});
        let mut from = clean(Some(from)).expect("a good stack");
        from["parts"] = json!([{"mask": {"kind": "brush"}}]);
        assert!(clean(Some(json!({"steps": [{"op": "no such step"}]}))).is_err(), "[PIPE-035] what cannot be read is refused, not taken for empty");
        assert_eq!((&holds(&from)["colour"], &holds(&from)["grain"]), (&json!(["white_balance"]), &json!(["grain"])), "[PIPE-035]");
        let made = merged(&from, &to, &["colour".into(), "grain".into()]);
        let ops: Vec<&str> = made["steps"].as_array().unwrap().iter().map(op_of).collect();
        assert_eq!(ops, ["white_balance", "clarity", "grain"], "[PIPE-035] neither the vignette nor the painted part");
        assert_eq!((&made["steps"][0]["temperature"], &made["parts"]), (&json!(30), &to["parts"]), "[PIPE-035] its own mask stays");
        let grain = merged(&from, &to, &["grain".into()]);
        assert_eq!(grain["steps"][0]["temperature"], -50, "[PIPE-035] only what was asked for");
    }
}
