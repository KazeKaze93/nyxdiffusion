//! Puts the server's checks to many values at once, for the tests that hold them to the
//! engine's (tests/test_adjust_rust.py). Reads one JSON value a line from stdin and writes one
//! answer a line: {"ok": the cleaned value} or {"refused": the sentence}. A line that is not
//! JSON gets {"unread": true}.
//!
//! nyxd-check stack    the value is a stack of Adjust (adjust::clean_stack, without brushes too)
//! nyxd-check recipe   the value is a recipe (recipes::clean): {"ok": it} or {"none": true}

use std::io::{BufRead, Write};

use serde_json::{json, Value};

fn main() {
    let what = std::env::args().nth(1).unwrap_or_default();
    let stdin = std::io::stdin();
    let mut out = std::io::BufWriter::new(std::io::stdout());
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let answer = match serde_json::from_str::<Value>(&line) {
            Err(_) => json!({"unread": true}),
            Ok(given) => match what.as_str() {
                "stack" => match nyxd_server::adjust::clean_stack(Some(&given)) {
                    Ok(stack) => json!({"ok": stack, "plain": nyxd_server::adjust::without_brushes(&stack)}),
                    Err(refused) => json!({"refused": refused.0}),
                },
                "recipe" => match nyxd_server::recipes::clean(&given) {
                    Some(recipe) => json!({"ok": recipe}),
                    None => json!({"none": true}),
                },
                _ => json!({"refused": format!("nyxd-check does not know \"{what}\"")}),
            },
        };
        writeln!(out, "{answer}").expect("stdout is open");
    }
}
