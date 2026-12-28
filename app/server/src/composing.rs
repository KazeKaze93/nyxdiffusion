//! A text and cards put together (`POST /cards/compose`), as `Cards.compose` of
//! nyxdiffusion/cards.py does it: the cards after the text in their order, a card with
//! {prompt} taking what is before it into that place; then, for words written as tags, a tag
//! said twice said once and a negative tag the prompt has left out. Those last two are Style
//! Grid's (nyxdiffusion/tools/stylegrid/prompt_ops.py: `dedup_prompt`, `drop_shared_tags`), and
//! telling tags from sentences is nyxdiffusion/words.py's. The engine keeps its own copy for
//! making sheets; tests/test_cards_read_rust.py holds the two to one answer.

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::cards::{Cards, Places};
use crate::library::{py_str, truthy};
use crate::py;

/// cards.PLACEHOLDER.
pub const PLACEHOLDER: &str = "{prompt}";
/// cards.MAX_CARDS: cards in one request.
pub const MAX_CARDS: usize = 200;
/// words.CLAUSE_WORDS.
const CLAUSE_WORDS: usize = 6;
const BREAK: &str = "BREAK";

fn pattern(cell: &'static std::sync::OnceLock<Regex>, text: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(text).expect("the pattern is right"))
}

/// words._ENDS_SENTENCE.
fn ends_sentence() -> &'static Regex {
    static CELL: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    pattern(&CELL, r#"[.!?:;…]['")\]]*$"#)
}

/// words._SENTENCE_END (Python's \s and \S: str.isspace(), which has \x1c to \x1f too).
fn sentence_end() -> &'static Regex {
    static CELL: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    pattern(&CELL, r"[A-Za-z0-9\)\]][.!?]+[\s\x1c-\x1f]+[^\s\x1c-\x1f]")
}

/// words._WEIGHTS.
fn weights() -> &'static Regex {
    static CELL: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    pattern(&CELL, r"<[^>]*>|\([^()]*:[\s\x1c-\x1f]*-?[\d.]+[\s\x1c-\x1f]*\)")
}

/// prompt_ops._EXPLICIT_WEIGHT.
fn explicit_weight() -> &'static Regex {
    static CELL: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    pattern(&CELL, r"^\((?P<tag>[^():]+):(?P<weight>\d+(?:\.\d+)?)\)$")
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
pub fn join(parts: &[&str]) -> String {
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

/// `words.pieces`: the pieces between commas and lines, LoRA tags and weights left out.
fn pieces(text: &str) -> Vec<String> {
    let plain = weights().replace_all(text, " ");
    plain.split([',', '\n']).map(|piece| py::strip(piece).to_string()).filter(|piece| !piece.is_empty()).collect()
}

/// `words.is_sentences`: whether the words are written as sentences.
pub fn is_sentences(text: &str) -> bool {
    pieces(text).iter().any(|piece| {
        let words = piece.split(py::is_space).filter(|word| !word.is_empty()).count();
        words >= CLAUSE_WORDS || sentence_end().is_match(piece) || (words >= 3 && ends_sentence().is_match(piece))
    })
}

/// `split_tags`: the segments between the commas that are in no bracket, bare of spaces, none
/// empty. Only a bracket that has its pair holds commas; one without a pair and an escaped one
/// are letters as any other. `<` opens a tag with a name (`<lora:`) only: `>_<` is a face.
fn split_tags(prompt: &str) -> Vec<&str> {
    const OPENS: &[u8; 4] = b"([{<";
    const CLOSES: &[u8; 4] = b")]}>";
    let text = prompt.as_bytes();
    let named = |at: usize| {
        let letters = text[at + 1..].iter().take_while(|c| c.is_ascii_alphabetic() || **c == b'_').count();
        letters > 0 && text.get(at + 1 + letters) == Some(&b':')
    };
    let mut opened: Vec<(usize, usize)> = Vec::new();
    let mut waiting = [0usize; 4];
    let mut depth = vec![0i64; text.len()];
    let mut at = 0;
    while at < text.len() {
        let letter = text[at];
        if letter == b'\\' {
            at += 1; // the letter after it is one; of a longer one the rest are no brackets
        } else if let Some(kind) = OPENS.iter().position(|one| *one == letter) {
            if letter != b'<' || named(at) {
                opened.push((kind, at));
                waiting[kind] += 1;
            }
        } else if let Some(kind) = CLOSES.iter().position(|one| *one == letter) {
            if waiting[kind] > 0 {
                while let Some((other, start)) = opened.pop() {
                    waiting[other] -= 1;
                    if other == kind {
                        depth[start] += 1;
                        depth[at] -= 1;
                        break;
                    }
                }
            }
        }
        at += 1;
    }
    let (mut found, mut inside, mut start) = (Vec::new(), 0, 0);
    for (at, letter) in text.iter().enumerate() {
        inside += depth[at];
        if *letter == b',' && inside == 0 {
            found.push(&prompt[start..at]);
            start = at + 1;
        }
    }
    found.push(&prompt[start..]);
    found.into_iter().map(py::strip).filter(|segment| !segment.is_empty()).collect()
}

/// `_parse`: (tag, weight) of a bare tag or of (tag:w); None for one that is opaque.
fn parse(segment: &str) -> Option<(String, f64)> {
    let balanced = [('(', ')'), ('[', ']'), ('<', '>'), ('{', '}')]
        .iter()
        .all(|(open, close)| segment.matches(*open).count() == segment.matches(*close).count());
    if !balanced {
        return None;
    }
    if let Some(found) = explicit_weight().captures(segment) {
        // The pattern's digits are any script's, as Python's \d: float() reads them all.
        if let Some(weight) = py::float(&found["weight"]) {
            return Some((py::strip(&found["tag"]).to_string(), weight));
        }
    }
    if segment.chars().any(|c| "()[]<>{}:".contains(c)) {
        return None;
    }
    Some((segment.to_string(), 1.0))
}

fn tag_key(segment: &str, parsed: &Option<(String, f64)>) -> String {
    match parsed {
        None => segment.to_lowercase(),
        Some((tag, _)) => tag.to_lowercase(),
    }
}

/// `dedup_prompt`: a tag said twice said once, at its first place; the highest weight kept
/// unless one of them is below 1.
pub fn dedup_prompt(prompt: &str) -> String {
    struct Slot {
        text: String,
        tag: Option<String>,
        weight: f64,
    }
    let mut slots: Vec<Slot> = Vec::new();
    let mut index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for segment in split_tags(prompt) {
        if segment.to_uppercase() == BREAK {
            slots.push(Slot { text: segment.to_string(), tag: None, weight: 1.0 });
            continue;
        }
        let parsed = parse(segment);
        let key = tag_key(segment, &parsed);
        let Some(&at) = index.get(&key) else {
            index.insert(key, slots.len());
            let (tag, weight) = match parsed {
                None => (None, 1.0),
                Some((tag, weight)) => (Some(tag), weight),
            };
            slots.push(Slot { text: segment.to_string(), tag, weight });
            continue;
        };
        let kept = &mut slots[at];
        let (Some((_, new_weight)), Some(tag)) = (parsed, kept.tag.clone()) else { continue };
        if kept.weight.min(new_weight) < 1.0 || new_weight <= kept.weight {
            continue;
        }
        kept.weight = new_weight;
        kept.text = format!("({tag}:{})", py::g(new_weight));
    }
    slots.iter().map(|slot| slot.text.as_str()).collect::<Vec<_>>().join(", ")
}

/// `drop_shared_tags`: the tags of `prompt` that are not in `other`, and those left out.
pub fn drop_shared_tags(prompt: &str, other: &str) -> (String, Vec<String>) {
    let others: std::collections::HashSet<String> = split_tags(other)
        .into_iter()
        .map(|segment| tag_key(segment, &parse(segment)))
        .collect();
    let (mut kept, mut dropped) = (Vec::new(), Vec::new());
    for segment in split_tags(prompt) {
        if segment.to_uppercase() != BREAK && others.contains(&tag_key(segment, &parse(segment))) {
            dropped.push(segment.to_string());
        } else {
            kept.push(segment);
        }
    }
    (kept.join(", "), dropped)
}

/// `Cards.clean`: the cards of a request as (source, name), those that exist, each once, in the
/// order given, at most MAX_CARDS.
pub fn clean_picks(cards: &Cards, places: &Places, given: Option<&Value>) -> Vec<(String, String)> {
    let mut picks: Vec<(String, String)> = Vec::new();
    for pick in given.and_then(Value::as_array).into_iter().flatten() {
        let Some(pick) = pick.as_object() else { continue };
        let key = (text_of(pick.get("source")), text_of(pick.get("name")));
        if picks.contains(&key) || cards.title_of(places, &key.0, &key.1).is_none() {
            continue;
        }
        picks.push(key);
        if picks.len() >= MAX_CARDS {
            break;
        }
    }
    picks
}

/// Those of the picks whose words are in the texts already: the page wrote them there.
fn written(picks: Option<&Value>) -> std::collections::HashSet<(String, String)> {
    let there = |pick: &&Value| pick.get("written") == Some(&Value::Bool(true));
    let name = |pick: &Value| (text_of(pick.get("source")), text_of(pick.get("name")));
    picks.and_then(Value::as_array).into_iter().flatten().filter(there).map(name).collect()
}

/// `Cards.compose(text, negative, picks)`.
pub fn compose(cards: &Cards, places: &Places, text: &str, negative: &str, picks: Option<&Value>) -> Value {
    let used: Vec<(String, String, crate::cards::Known)> = clean_picks(cards, places, picks)
        .into_iter()
        .filter_map(|(source, name)| cards.title_of(places, &source, &name).map(|known| (source, name, known)))
        .collect();
    if used.is_empty() {
        return json!({"prompt": text, "negative": negative, "dropped": [], "used": []});
    }
    let (mut positive, mut against) = (text.to_string(), negative.to_string());
    let there = written(picks);
    for (source, name, card) in &used {
        if there.contains(&(source.clone(), name.clone())) {
            continue;
        }
        for (piece, current) in [(&card.prompt, &mut positive), (&card.negative, &mut against)] {
            *current = if piece.contains(PLACEHOLDER) { piece.replace(PLACEHOLDER, current) } else { join(&[current.as_str(), piece.as_str()]) };
        }
    }
    let mut dropped: Vec<String> = Vec::new();
    if !is_sentences(&positive) {
        positive = dedup_prompt(&positive);
    }
    if !is_sentences(&against) {
        against = dedup_prompt(&against);
        if !is_sentences(&positive) {
            (against, dropped) = drop_shared_tags(&against, &positive);
        }
    }
    let used: Vec<Value> = used
        .iter()
        .map(|(source, name, card)| json!({"source": source, "name": name, "title": card.title, "category": card.category}))
        .collect();
    json!({"prompt": positive, "negative": against, "dropped": dropped, "used": used})
}

/// The names a description lists after `Conflicts:`, up to the first full stop outside brackets,
/// without the notes in brackets.
fn conflicts_of(description: &str) -> Vec<String> {
    static CELL: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let Some(head) = pattern(&CELL, r"(?i)\bconflicts?(?: with)?:").find(description) else { return Vec::new() };
    let (mut names, mut name, mut depth) = (Vec::new(), String::new(), 0usize);
    for one in description[head.end()..].chars() {
        match one {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth > 0 => {}
            '.' => break,
            ';' | ',' | '+' => names.push(std::mem::take(&mut name)),
            _ => name.push(one),
        }
    }
    names.push(name);
    names.iter().map(|name| py::strip(name).to_lowercase()).filter(|name| !name.is_empty()).collect()
}

/// The pairs of the chosen cards a pack says do not go together: by the whole name, or by a
/// category written `HAIR_*`.
fn conflicts(cards: &Cards, places: &Places, picks: Option<&Value>) -> Vec<Value> {
    let chosen: Vec<(String, String, String, Vec<String>)> = clean_picks(cards, places, picks)
        .into_iter()
        .filter_map(|(source, name)| cards.title_of(places, &source, &name).map(|known| (source, name.to_lowercase(), name, conflicts_of(&known.description))))
        .collect();
    let against = |names: &[String], other: &str| names.iter().any(|name| name == other || name.strip_suffix('*').is_some_and(|start| !start.is_empty() && other.starts_with(start)));
    let mut pairs = Vec::new();
    for (place, one) in chosen.iter().enumerate() {
        for other in &chosen[place + 1..] {
            if one.1 != other.1 && (against(&one.3, &other.1) || against(&other.3, &one.1)) {
                pairs.push(json!([{"source": one.0, "name": one.2}, {"source": other.0, "name": other.2}]));
            }
        }
    }
    pairs
}

/// POST /cards/compose: body {prompt, negative, cards}; with `conflicts`, also the pairs of
/// the cards that a pack says do not go together; with `words`, the words of each card used, for
/// the page to write into its fields.
pub fn answer_compose(cards: &Cards, places: &Places, body: &Map<String, Value>) -> Value {
    let text = |key: &str| py::text(body.get(key), crate::request::MAX_TEXT);
    let mut made = compose(cards, places, &text("prompt"), &text("negative"), body.get("cards"));
    if truthy(body.get("conflicts")) {
        made["conflicts"] = Value::Array(conflicts(cards, places, body.get("cards")));
    }
    if truthy(body.get("words")) {
        for one in made["used"].as_array_mut().into_iter().flatten() {
            let found = cards.title_of(places, one["source"].as_str().unwrap_or(""), one["name"].as_str().unwrap_or(""));
            if let Some(card) = found {
                (one["prompt"], one["negative"]) = (json!(card.prompt), json!(card.negative));
            }
        }
    }
    made
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_names_a_pack_says_do_not_go_together() {
        assert_eq!(conflicts_of("A coat. Conflicts: OUTFIT_Bare (v. 2, all); HAIR_*, X + Y. Combos: Z."), ["outfit_bare", "hair_*", "x", "y"]);
        assert_eq!(conflicts_of("conflict: a"), ["a"]);
        assert!(conflicts_of("No conflict here. Combos: a.").is_empty());
        assert!(conflicts_of("Conflicts: .").is_empty());
    }

    #[test]
    fn tags_said_once_as_style_grid_says_them() {
        assert_eq!(dedup_prompt("a, B, a , (b:1.2), (b:1.5), BREAK, break"), "a, (B:1.5), BREAK, break");
        assert_eq!(dedup_prompt("(a:0.8), (a:1.5)"), "(a:0.8)");
        assert_eq!(dedup_prompt("(a:1.2), a"), "(a:1.2)");
        assert_eq!(dedup_prompt("<lora:x:1>, <LORA:X:1>, (a, a"), "<lora:x:1>, (a, a");
        // [GEN-095] Commas inside brackets take nothing apart.
        for whole in ["(a, b:1.4), (a, c:1.2)", "{sg:hair:Red,Long}, {sg:dress:Blue,Long}", "(a \\(b, c\\), d:1.2), (é, d:1.2)"] {
            assert_eq!(dedup_prompt(whole), whole);
        }
        assert_eq!(dedup_prompt(">_<, smile, >_<, smile"), ">_<, smile");
        assert_eq!(dedup_prompt("a, (a:12345678)"), "(a:1.23457e+07)");
        assert_eq!(drop_shared_tags("x, (y:1.2), BREAK, z", "Y, break"), ("x, BREAK, z".into(), vec!["(y:1.2)".into()]));
        assert!(is_sentences("A cat sat. Then it slept"));
        assert!(!is_sentences("1girl, red coat, rain"));
        assert!(is_sentences("one two three four five six"));
        assert!(!is_sentences("(masterpiece:1.2), <lora:a b c d e f:1>"));
        assert_eq!(join(&["a cat", "ink"]), "a cat, ink");
        assert_eq!(join(&["A cat.", "ink"]), "A cat. ink");
        assert_eq!(join(&[" , a ,", "", ",,", "b"]), "a, b");
    }
}
