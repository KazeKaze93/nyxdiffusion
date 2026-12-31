//! What each picture of a sheet draws for itself, drawn here before the engine makes it: Style
//! Grid's {sg:...} and {sgd:...} tokens resolved to cards, Dynamic Prompts' variants ({a|b},
//! weights, how many and their joiner) and wildcard lists (__name__). The engine's
//! nyxdiffusion/wildcards.py is the rule, and its words: a prompt written for Style Grid or
//! Dynamic Prompts means the same here. The draws are Python's `random.Random`'s (pyrandom.rs),
//! so a seed gives the cards and words it always gave; tests/test_expand_rust.py holds the two to
//! one answer.
//!
//! A job of kind "sheet" or "like" whose words draw anything gets "cells": a request for each
//! picture, its seed the sheet's plus its number, its words drawn, the cards drawn in "drawn".
//! A "matrix" job's cells are drawn by their seed alone, so cells of one
//! seed have the same words. The engine then only makes them.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::importing::text_or_empty;
use crate::py;
use crate::pyrandom::Random;

const SEPARATOR: char = ',';
const PASSES: usize = 3;
const DEPTH: usize = 20;
const LIST_FILE: &str = ".txt";
const MAX_LIST_FILES: usize = 50_000;
const MAX_LIST_BYTES: u64 = 32 * 1024 * 1024;
/// Python's `\s` (str.isspace) as a class: Unicode's white space and \x1c-\x1f.
const SPACE: &str = r"[\t\n\x0B\x0C\r\x1C-\x1F \x{85}\x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}]";

/// A card as a token draws it.
#[derive(Clone, Debug, PartialEq)]
pub struct Card {
    pub name: String,
    pub prompt: String,
    pub negative: String,
    pub source: String,
}

/// Every card of every pack by its category in lower case, in the order of the packs.
pub type ByCategory = HashMap<String, Vec<Card>>;
/// The wildcard lists by name in lower case; sorted, as `sorted(lists)` goes over them.
pub type Lists = BTreeMap<String, Arc<Vec<String>>>;
/// The files of the lists as last read, with their size and time then.
type Known = HashMap<PathBuf, ((u64, Option<SystemTime>), Arc<Vec<String>>)>;
/// (kind, category, spec normalized) and the card a token drew.
type Pick = ((String, String, String), Card);

fn token() -> &'static Regex {
    static P: OnceLock<Regex> = OnceLock::new();
    P.get_or_init(|| Regex::new(r"(?i)\{(sgd?):([^}]+)\}").expect("a fixed pattern"))
}

fn style_grid() -> &'static Regex {
    static P: OnceLock<Regex> = OnceLock::new();
    P.get_or_init(|| Regex::new(r"(?i)^\{sgd?:").expect("a fixed pattern"))
}

fn wildcard() -> &'static Regex {
    static P: OnceLock<Regex> = OnceLock::new();
    P.get_or_init(|| Regex::new(r"__([A-Za-z0-9_\-./*]+?)__").expect("a fixed pattern"))
}

fn count() -> &'static Regex {
    static P: OnceLock<Regex> = OnceLock::new();
    P.get_or_init(|| Regex::new(&format!(r"^{SPACE}*(\d*){SPACE}*(-?){SPACE}*(\d*){SPACE}*\$\$")).expect("a fixed pattern"))
}

fn weight() -> &'static Regex {
    static P: OnceLock<Regex> = OnceLock::new();
    P.get_or_init(|| Regex::new(&format!(r"^{SPACE}*(\d+(?:\.\d+)?){SPACE}*::")).expect("a fixed pattern"))
}

pub fn has_tokens(text: &str) -> bool {
    token().is_match(text)
}

/// The categories the tokens of the words draw from, as they are written, in lower case.
pub fn categories(text: &str) -> Vec<String> {
    token().captures_iter(text).map(|found| parse(&found[2]).0).filter(|category| !category.is_empty()).collect()
}

/// The wildcard lists named in a text, as they are written: "__hair__".
pub fn lists(text: &str) -> Vec<String> {
    wildcard().find_iter(text).map(|found| found.as_str().to_string()).collect()
}

/// Whether the words have a variant or a wildcard list to draw.
pub fn has_variants(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    for (at, char) in chars.iter().enumerate() {
        if *char == '{' && (at == 0 || chars[at - 1] != '\\') && !is_style_grid(&chars, at) && !is_json(&chars, at) {
            return true;
        }
    }
    wildcard().is_match(text)
}

fn is_style_grid(chars: &[char], at: usize) -> bool {
    let start: String = chars[at..chars.len().min(at + 5)].iter().collect();
    style_grid().is_match(&start)
}

/// Whether a brace opens a JSON object (a caption for Ideogram 4 or FLUX.2), not a variant: a name in
/// quotation marks and a colon come first.
fn is_json(chars: &[char], at: usize) -> bool {
    let after = |from: usize| (from..chars.len()).find(|&one| !chars[one].is_whitespace());
    let Some(quote) = after(at + 1).filter(|&one| chars[one] == '"') else { return false };
    let Some(end) = (quote + 1..chars.len()).find(|&one| chars[one] == '"' || chars[one] == '\n') else { return false };
    chars[end] == '"' && after(end + 1).is_some_and(|one| chars[one] == ':')
}

/// `parse`: (category, spec) of a token's inside, split at the first ":".
fn parse(inner: &str) -> (String, Option<String>) {
    match inner.split_once(':') {
        Some((left, right)) => {
            let spec = py::strip(right);
            (py::strip(left).to_lowercase(), (!spec.is_empty()).then(|| spec.to_string()))
        }
        None => (py::strip(inner).to_lowercase(), None),
    }
}

/// The part of a pack's file name a token names it by: without its ending, in lower case.
fn pack_word(source: &str) -> String {
    let low = source.to_lowercase();
    low.strip_suffix(".csv").unwrap_or(&low).to_string()
}

/// A token's category as (its category, the cards it draws from): `{sg:hair@my_pack}` draws from
/// that one pack, `{sg:hair}` from all of them. A category whose own name has an @ is itself.
fn candidates_of<'a>(category: &'a str, by_category: &'a ByCategory) -> Option<(&'a str, Cow<'a, [Card]>)> {
    if let Some(cards) = by_category.get(category) {
        return (!cards.is_empty()).then_some((category, Cow::Borrowed(cards.as_slice())));
    }
    let (bare, pack) = category.rsplit_once('@')?;
    let (bare, pack) = (py::strip(bare), pack_word(py::strip(pack)));
    let cards: Vec<Card> = by_category.get(bare)?.iter().filter(|card| pack_word(&card.source) == pack).cloned().collect();
    (!cards.is_empty()).then_some((bare, Cow::Owned(cards)))
}

fn normalized(spec: Option<&str>) -> String {
    let Some(spec) = spec else { return String::new() };
    let lower = spec.to_lowercase();
    let mut parts: Vec<&str> = lower.split(SEPARATOR).map(py::strip).filter(|part| !part.is_empty()).collect();
    parts.sort();
    parts.join(",")
}

/// `distinct`: cards of one content once, the first kept, in the order they stand. A style that
/// several packs have is drawn no oftener than one that a single pack has.
fn distinct<'a>(pool: &[&'a Card]) -> Vec<&'a Card> {
    let mut unique: Vec<&Card> = Vec::new();
    let mut met: HashSet<(&str, &str)> = HashSet::new();
    for card in pool {
        if met.insert((&card.prompt, &card.negative)) {
            unique.push(card);
        }
    }
    unique
}

/// `deck_pool`: the same, in the order of their content.
fn deck_pool<'a>(pool: &[&'a Card]) -> Vec<&'a Card> {
    let mut unique = distinct(pool);
    unique.sort_by(|a, b| (&a.prompt, &a.negative).cmp(&(&b.prompt, &b.negative)));
    unique
}

fn name_matches(name: &str, pattern: &str, glob: bool) -> bool {
    let (name, pattern) = (name.to_lowercase(), pattern.to_lowercase());
    if glob {
        name.starts_with(&pattern)
    } else {
        name == pattern
    }
}

/// `slice_of`: the candidates a spec keeps.
fn slice_of<'a>(candidates: &'a [Card], category: &str, spec: &str) -> Vec<&'a Card> {
    let (mut includes, mut excludes) = (Vec::new(), Vec::new());
    let upper = category.to_uppercase();
    for raw in spec.split(SEPARATOR) {
        let entry = py::strip(raw);
        if entry.is_empty() {
            continue;
        }
        let leave = entry.starts_with('-');
        let body = if leave { py::strip(&entry[1..]) } else { entry };
        if body.is_empty() {
            continue;
        }
        let glob = body.ends_with('*');
        let pattern = format!("{}_{}", upper, if glob { &body[..body.len() - 1] } else { body });
        if leave { &mut excludes } else { &mut includes }.push((pattern, glob));
    }
    candidates
        .iter()
        .filter(|card| includes.is_empty() || includes.iter().any(|(pattern, glob)| name_matches(&card.name, pattern, *glob)))
        .filter(|card| !excludes.iter().any(|(pattern, glob)| name_matches(&card.name, pattern, *glob)))
        .collect()
}

fn epoch_rng(base_seed: i128, deck_id: &str, epoch: usize) -> Random {
    let digest = Sha256::digest(format!("{base_seed}\x1f{deck_id}\x1f{epoch}").as_bytes());
    Random::from_big_endian(&digest[..16])
}

fn shuffled(count: usize, rng: &mut Random) -> Vec<usize> {
    let mut order: Vec<usize> = (0..count).collect();
    for index in (1..count).rev() {
        let other = (rng.random() * (index + 1) as f64) as usize;
        order.swap(index, other);
    }
    order
}

/// `deck_position`: the place in a deck of `count` (> 0) for draw `index`.
fn deck_position(count: usize, base_seed: i128, deck_id: &str, index: usize) -> usize {
    if count == 1 {
        return 0;
    }
    let (epoch, offset) = (index / count, index % count);
    let mut previous: Option<Vec<usize>> = None;
    let mut current = Vec::new();
    for one in 0..=epoch {
        current = shuffled(count, &mut epoch_rng(base_seed, deck_id, one));
        if let Some(previous) = &previous {
            if one > 0 && current[0] == previous[count - 1] {
                current.swap(0, 1);
            }
        }
        previous = Some(current.clone());
    }
    current[offset]
}

/// `resolve`: the text with its tokens replaced by the prompt (or with `negative` the negative)
/// of the cards drawn, and the picks in the order of the tokens. `paired`: the positive's picks,
/// which the negative's tokens take.
fn resolve(text: &str, by_category: &ByCategory, negative: bool, seed: i128, index: i128, paired: &[Pick]) -> (String, Vec<Pick>) {
    let mut picker = Random::from_text(&format!("{seed}|{index}"));
    let mut queues: HashMap<(String, String, String), Vec<Card>> = HashMap::new();
    for (key, card) in paired {
        queues.entry(key.clone()).or_default().push(card.clone());
    }
    let mut seen: HashMap<(String, String, String), usize> = HashMap::new();
    let mut picks: Vec<Pick> = Vec::new();
    let mut text = text.to_string();
    for _ in 0..PASSES {
        if !token().is_match(&text) {
            return (text, picks);
        }
        let mut totals: HashMap<(String, String), usize> = HashMap::new();
        for found in token().captures_iter(&text) {
            if found[1].to_lowercase() == "sgd" {
                let (category, spec) = parse(&found[2]);
                *totals.entry((category, normalized(spec.as_deref()))).or_default() += 1;
            }
        }
        let mut running: HashMap<(String, String), usize> = HashMap::new();
        let made = token().replace_all(&text, |found: &regex::Captures| -> String {
            let kind = found[1].to_lowercase();
            let (category, spec) = parse(&found[2]);
            let Some((bare, candidates)) = candidates_of(&category, by_category) else {
                return found[0].to_string();
            };
            let pool: Vec<&Card> = match &spec {
                Some(spec) => slice_of(&candidates, bare, spec),
                None => candidates.iter().collect(),
            };
            if spec.is_some() && pool.is_empty() {
                return String::new();
            }
            let key = (kind.clone(), category.clone(), normalized(spec.as_deref()));
            let mut draw = 0;
            if kind == "sgd" {
                let count = running.entry((key.1.clone(), key.2.clone())).or_default();
                draw = *count;
                *count += 1;
            }
            let number = seen.entry(key.clone()).or_default();
            let taken = *number;
            *number += 1;
            let queued = queues.get(&key).and_then(|queue| queue.get(taken));
            let card = if let Some(card) = queued {
                card.clone()
            } else if kind == "sg" {
                let even = distinct(&pool);
                even[picker.choice(even.len())].clone()
            } else {
                let deck = deck_pool(&pool);
                let total = totals.get(&(key.1.clone(), key.2.clone())).copied().unwrap_or(0) as i128;
                let counter = (index * total + draw as i128).max(0) as usize;
                deck[deck_position(deck.len(), seed, &format!("{}|{}", category, key.2), counter)].clone()
            };
            let words = if negative { card.negative.clone() } else { card.prompt.clone() };
            picks.push((key, card));
            words
        });
        text = made.into_owned();
    }
    (token().replace_all(&text, "").into_owned(), picks)
}

// ------------------------------------------------------------ variants and wildcard lists

/// A file's entries: its lines (as `str.splitlines` cuts them), stripped, without empty ones and
/// those starting with #.
pub fn lines_of(data: &str) -> Vec<String> {
    let mut lines = Vec::new();
    let mut line = String::new();
    let mut chars = data.chars().peekable();
    let push = |line: &mut String, lines: &mut Vec<String>| {
        let kept = py::strip(line);
        if !kept.is_empty() && !kept.starts_with('#') {
            lines.push(kept.to_string());
        }
        line.clear();
    };
    while let Some(char) = chars.next() {
        match char {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                push(&mut line, &mut lines);
            }
            '\n' | '\x0b' | '\x0c' | '\x1c' | '\x1d' | '\x1e' | '\u{85}' | '\u{2028}' | '\u{2029}' => push(&mut line, &mut lines),
            _ => line.push(char),
        }
    }
    if !line.is_empty() {
        push(&mut line, &mut lines);
    }
    lines
}

fn linked(path: &Path) -> bool {
    std::fs::symlink_metadata(path).map(|meta| meta.file_type().is_symlink()).unwrap_or(false)
}

/// `os.walk` of the folder, its folders by name in lower case: the .txt files and their names in
/// it ("/" between, without the ending).
fn walk(root: &Path, relative: &str, paths: &mut Vec<(PathBuf, String)>) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    let (mut folders, mut files) = (Vec::new(), Vec::new());
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
        let kind = entry.file_type().ok();
        if kind.is_some_and(|kind| kind.is_dir()) || kind.is_some_and(|kind| kind.is_symlink()) && entry.path().is_dir() {
            folders.push(name);
        } else {
            files.push(name);
        }
    }
    files.sort_by_key(|name| name.to_lowercase());
    folders.sort_by_key(|name| name.to_lowercase());
    for name in files {
        if name.to_lowercase().ends_with(LIST_FILE) {
            let whole = format!("{relative}{name}");
            let kept: String = whole.chars().take(whole.chars().count() - LIST_FILE.len()).collect();
            paths.push((root.join(&name), kept));
        }
    }
    for name in folders {
        let path = root.join(&name);
        if !linked(&path) {
            walk(&path, &format!("{relative}{name}/"), paths);
        }
    }
}

/// `read_lists`: the .txt lists of `folder` and its folders, then `extra` (path, name); a name
/// found twice keeps the first. A file that did not change is not read again.
pub fn read_lists(folder: Option<&Path>, extra: &[(PathBuf, String)]) -> Lists {
    let mut paths = Vec::new();
    if let Some(folder) = folder.filter(|folder| folder.is_dir()) {
        walk(folder, "", &mut paths);
    }
    paths.extend(extra.iter().cloned());
    static READ: Mutex<Option<Known>> = Mutex::new(None);
    let before = READ.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take().unwrap_or_default();
    let mut kept = Known::new();
    let mut found = Lists::new();
    for (path, name) in paths.into_iter().take(MAX_LIST_FILES) {
        let key = name.to_lowercase();
        if found.contains_key(&key) || linked(&path) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        if meta.len() > MAX_LIST_BYTES {
            continue;
        }
        let stamp = (meta.len(), meta.modified().ok());
        let entries = match before.get(&path) {
            Some((then, entries)) if *then == stamp => entries.clone(),
            _ => {
                let Ok(bytes) = std::fs::read(&path) else { continue };
                let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
                Arc::new(lines_of(&String::from_utf8_lossy(bytes)))
            }
        };
        kept.insert(path, (stamp, entries.clone()));
        found.insert(key, entries);
    }
    *READ.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(kept);
    found
}

/// `fnmatch.fnmatchcase` for a pattern whose only special character is *.
fn glob_matches(name: &[char], pattern: &[char]) -> bool {
    let (mut at, mut from) = (0usize, 0usize);
    let (mut star, mut resume) = (None::<usize>, 0usize);
    while at < name.len() {
        if from < pattern.len() && pattern[from] == '*' {
            star = Some(from);
            from += 1;
            resume = at;
        } else if from < pattern.len() && pattern[from] == name[at] {
            from += 1;
            at += 1;
        } else if let Some(star) = star {
            from = star + 1;
            resume += 1;
            at = resume;
        } else {
            return false;
        }
    }
    pattern[from..].iter().all(|char| *char == '*')
}

/// `list_entries`: the entries a __name__ draws from, None when no list is so named.
fn list_entries(name: &str, lists: &Lists) -> Option<Vec<String>> {
    let key = name.to_lowercase();
    if !key.contains('*') {
        return lists.get(&key).map(|entries| entries.to_vec());
    }
    let pattern: Vec<char> = key.chars().collect();
    let matched: Vec<&Arc<Vec<String>>> = lists.iter().filter(|(one, _)| glob_matches(&one.chars().collect::<Vec<_>>(), &pattern)).map(|(_, entries)| entries).collect();
    if matched.is_empty() {
        return None;
    }
    Some(matched.into_iter().flat_map(|entries| entries.iter().cloned()).collect())
}

fn wildcard_char(char: char) -> bool {
    char.is_ascii_alphanumeric() || matches!(char, '_' | '-' | '.' | '/' | '*')
}

/// `WILDCARD.match(text, at)`: (the name, where the match ends).
fn wildcard_at(text: &[char], at: usize) -> Option<(String, usize)> {
    if text.get(at) != Some(&'_') || text.get(at + 1) != Some(&'_') {
        return None;
    }
    let start = at + 2;
    let mut end = start;
    loop {
        if end >= text.len() || !wildcard_char(text[end]) {
            return None;
        }
        end += 1;
        if text.get(end) == Some(&'_') && text.get(end + 1) == Some(&'_') {
            return Some((text[start..end].iter().collect(), end + 2));
        }
    }
}

/// `WILDCARD.fullmatch(text)`: the name.
fn wildcard_whole(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() < 5 || chars[..2] != ['_', '_'] || chars[chars.len() - 2..] != ['_', '_'] {
        return None;
    }
    let name = &chars[2..chars.len() - 2];
    name.iter().all(|char| wildcard_char(*char)).then(|| name.iter().collect())
}

fn closing(text: &[char], at: usize) -> Option<usize> {
    let (mut depth, mut index) = (0i64, at);
    while index < text.len() {
        match text[index] {
            '\\' => {
                index += 2;
                continue;
            }
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(index);
                }
            }
            _ => {}
        }
        index += 1;
    }
    None
}

fn split_options(body: &[char]) -> Vec<String> {
    let (mut options, mut depth, mut start, mut index) = (Vec::new(), 0i64, 0usize, 0usize);
    while index < body.len() {
        match body[index] {
            '\\' => {
                index += 2;
                continue;
            }
            '{' => depth += 1,
            '}' => depth -= 1,
            '|' if depth == 0 => {
                options.push(body[start..index].iter().collect());
                start = index + 1;
            }
            _ => {}
        }
        index += 1;
    }
    options.push(body[start.min(body.len())..].iter().collect());
    options
}

/// Python's `int()` of a run of decimal digits (any script's), held to what a count can mean.
fn whole_number(digits: &str) -> i128 {
    let mut made: i128 = 0;
    for digit in digits.chars() {
        let value = py::decimal_value(digit).to_digit(10).unwrap_or(0) as i128;
        made = (made * 10 + value).min(1_000_000_000_000_000_000);
    }
    made
}

fn variant(body: &[char], lists: &Lists, rng: &mut Random, depth: usize) -> String {
    let (mut low, mut high, mut joiner): (i128, i128, String) = (1, 1, ", ".into());
    let mut body: String = body.iter().collect();
    if let Some(found) = count().captures(&body) {
        let (first, range, last) = (found[1].to_string(), found[2].to_string(), found[3].to_string());
        if !first.is_empty() || !last.is_empty() || !range.is_empty() {
            let rest = body[found.get(0).map_or(0, |whole| whole.end())..].to_string();
            if !range.is_empty() {
                low = if first.is_empty() { 1 } else { whole_number(&first) };
                high = if last.is_empty() { -1 } else { whole_number(&last) };
            } else {
                low = whole_number(if first.is_empty() { &last } else { &first });
                high = low;
            }
            body = rest;
            if let Some(cut) = body.find("$$") {
                if !body[..cut].contains('|') && !body[..cut].contains('{') {
                    joiner = body[..cut].to_string();
                    body = body[cut + 2..].to_string();
                }
            }
        }
    }
    let chars: Vec<char> = body.chars().collect();
    let mut options = split_options(&chars);
    if options.len() == 1 {
        if let Some(entries) = wildcard_whole(py::strip(&options[0])).and_then(|name| list_entries(&name, lists)) {
            options = entries;
        }
    }
    let weighted: Vec<(f64, String)> = options
        .into_iter()
        .map(|option| match weight().captures(&option) {
            Some(found) => {
                let number: String = found[1].chars().map(|char| if char == '.' { '.' } else { py::decimal_value(char) }).collect();
                (number.parse::<f64>().unwrap_or(0.0), option[found.get(0).map_or(0, |whole| whole.end())..].to_string())
            }
            None => (1.0, option),
        })
        .collect();
    let length = weighted.len() as i128;
    if high < 0 {
        high = length;
    }
    let (low, high) = (low.min(length).max(0), high.min(length).max(0));
    let many = if high != 0 { rng.randint(low.min(high) as u64, high as u64) as usize } else { 0 };
    let mut chosen = Vec::new();
    let mut pool: Vec<(f64, String)> = weighted.into_iter().filter(|(weight, _)| *weight > 0.0).collect();
    for _ in 0..many.min(pool.len()) {
        let total: f64 = pool.iter().fold(0.0, |sum, (weight, _)| sum + weight);
        let mut point = rng.random() * total;
        for number in 0..pool.len() {
            point -= pool[number].0;
            if point < 0.0 || number == pool.len() - 1 {
                chosen.push(pool.remove(number).1);
                break;
            }
        }
    }
    chosen
        .iter()
        .map(|option| py::strip(&expand_in(&option.chars().collect::<Vec<_>>(), lists, rng, depth + 1)).to_string())
        .collect::<Vec<_>>()
        .join(&joiner)
}

fn expand_in(text: &[char], lists: &Lists, rng: &mut Random, depth: usize) -> String {
    if depth > DEPTH {
        return text.iter().collect();
    }
    let mut out = String::new();
    let mut index = 0;
    while index < text.len() {
        let char = text[index];
        if char == '\\' && index + 1 < text.len() && matches!(text[index + 1], '{' | '}') {
            out.push(char);
            out.push(text[index + 1]);
            index += 2;
            continue;
        }
        if char == '{' && !is_json(text, index) {
            let Some(end) = closing(text, index) else {
                out.extend(&text[index..]);
                break;
            };
            if is_style_grid(text, index) {
                out.extend(&text[index..=end]);
            } else {
                out.push_str(&variant(&text[index + 1..end], lists, rng, depth));
            }
            index = end + 1;
            continue;
        }
        if let Some((name, end)) = (char == '_').then(|| wildcard_at(text, index)).flatten() {
            match list_entries(&name, lists).filter(|entries| !entries.is_empty()) {
                Some(entries) => {
                    let line = &entries[rng.choice(entries.len())];
                    out.push_str(&expand_in(&line.chars().collect::<Vec<_>>(), lists, rng, depth + 1));
                }
                None => out.extend(&text[index..end]),
            }
            index = end;
            continue;
        }
        out.push(char);
        index += 1;
    }
    out
}

/// `expand`: the words with their variants and wildcard lists drawn, the same for the same seed,
/// picture and salt; \{ and \} become braces.
pub fn expand(text: &str, lists: &Lists, seed: i128, index: i128, salt: &str) -> String {
    let mut rng = Random::from_text(&format!("{seed}|{index}|variants{salt}"));
    let made = expand_in(&text.chars().collect::<Vec<_>>(), lists, &mut rng, 0);
    made.replace("\\{", "{").replace("\\}", "}")
}

// ------------------------------------------------------------ requests and jobs

/// `int(value)` of a request's seed.
fn seed_of(value: Option<&Value>) -> i128 {
    match value {
        Some(Value::Number(number)) => number.as_i64().map(i128::from).or_else(|| number.as_u64().map(i128::from)).unwrap_or_else(|| number.as_f64().unwrap_or(0.0) as i128),
        Some(Value::Bool(true)) => 1,
        _ => 0,
    }
}

fn texts_of(request: &Map<String, Value>) -> Vec<String> {
    let mut texts = vec![text_or_empty(request.get("prompt")), text_or_empty(request.get("negative"))];
    if let Some(Value::Object(given)) = request.get("regions") {
        for field in ["prompts", "negatives"] {
            if let Some(Value::Array(parts)) = given.get(field) {
                texts.extend(parts.iter().map(|part| text_or_empty(Some(part))));
            }
        }
    }
    texts
}

/// `has_tokens` (web.py): whether a request's words, or a region's, draw anything.
pub fn request_draws(request: &Map<String, Value>) -> bool {
    texts_of(request).iter().any(|text| has_tokens(text) || has_variants(text))
}

/// Where the cards and lists come from: read once for a job, and only when it draws.
pub struct Sources<'a> {
    pub by_category: &'a dyn Fn() -> ByCategory,
    pub lists: &'a dyn Fn() -> Lists,
}

struct Read<'a> {
    sources: &'a Sources<'a>,
    by_category: Option<ByCategory>,
    lists: Option<Lists>,
}

impl Read<'_> {
    fn both(&mut self) -> (&ByCategory, &Lists) {
        if self.by_category.is_none() {
            self.by_category = Some((self.sources.by_category)());
            self.lists = Some((self.sources.lists)());
        }
        (self.by_category.as_ref().expect("read"), self.lists.as_ref().expect("read"))
    }
}

/// `_drawn`: a request with its words drawn for picture `index` of a sheet of `seed`, the cards
/// in "drawn" (a region's with its number); as it was when it draws nothing.
fn drawn(request: &Map<String, Value>, seed: i128, index: i128, read: &mut Read) -> Map<String, Value> {
    if !request_draws(request) {
        return request.clone();
    }
    let (by_category, lists) = read.both();
    let draw = |text: Option<&Value>, against: Option<&Value>| {
        let text = expand(&text_or_empty(text), lists, seed, index, "");
        let against = expand(&text_or_empty(against), lists, seed, index, "negative");
        let (words, picks) = resolve(&text, by_category, false, seed, index, &[]);
        let (negative, _) = resolve(&against, by_category, true, seed, index, &picks);
        let cards: Vec<Value> = picks.iter().map(|((_, category, _), card)| json!({"category": candidates_of(category, by_category).map_or(category.as_str(), |(bare, _)| bare), "name": card.name, "source": card.source})).collect();
        (words, negative, cards)
    };
    let (prompt, negative, mut cards) = draw(request.get("prompt"), request.get("negative"));
    let mut made = request.clone();
    made.insert("prompt".into(), Value::String(prompt));
    made.insert("negative".into(), Value::String(negative));
    if let Some(Value::Object(given)) = request.get("regions").filter(|given| library_truthy(given)) {
        let empty = Vec::new();
        let parts = given.get("prompts").and_then(Value::as_array).unwrap_or(&empty);
        let againsts = given.get("negatives").and_then(Value::as_array).unwrap_or(&empty);
        let (mut prompts, mut negatives) = (Vec::new(), Vec::new());
        for (number, text) in parts.iter().enumerate() {
            let (words, against, picks) = draw(Some(text), againsts.get(number));
            prompts.push(Value::String(words));
            negatives.push(Value::String(against));
            cards.extend(picks.into_iter().map(|mut pick| {
                pick["region"] = json!(number);
                pick
            }));
        }
        let mut region = given.clone();
        region.insert("prompts".into(), Value::Array(prompts));
        region.insert("negatives".into(), Value::Array(negatives));
        made.insert("regions".into(), Value::Object(region));
    }
    made.insert("drawn".into(), Value::Array(cards));
    made
}

fn library_truthy(value: &Value) -> bool {
    crate::library::truthy(Some(value))
}

/// A job's request as the engine is to make it: a sheet's (or a sheet like a picture's) whose
/// words draw gets "cells", one drawn request for each of its `total` pictures; a sheet with
/// axes has each of its cells drawn. Any other job is left as it is.
pub fn expand_job(kind: &str, request: &mut Map<String, Value>, total: i64, sources: &Sources) {
    let mut read = Read { sources, by_category: None, lists: None };
    match kind {
        "matrix" => {
            if let Some(Value::Array(cells)) = request.get_mut("cells") {
                for cell in cells.iter_mut() {
                    if let Value::Object(given) = cell {
                        let seed = seed_of(given.get("seed"));
                        // One draw for all the cells of a seed: they differ by their axes alone,
                        // and a picture made later draws what the others have.
                        *given = drawn(given, seed, 0, &mut read);
                    }
                }
            }
        }
        "sheet" | "like" if request_draws(request) => {
            let seed = seed_of(request.get("seed"));
            // With a variation the pictures share their seed, and the variation seed counts up, as in a batch.
            let counts = if request.get("variation").is_some_and(|share| !share.is_null()) { "subseed" } else { "seed" };
            let first = seed_of(request.get(counts));
            let cells: Vec<Value> = (0..total.max(0) as i128)
                .map(|index| {
                    let mut cell = request.clone();
                    cell.insert(counts.into(), json!(crate::request::seed_after(first, index)));
                    Value::Object(drawn(&cell, seed, index, &mut read))
                })
                .collect();
            request.insert("cells".into(), Value::Array(cells));
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(name: &str, prompt: &str) -> Card {
        Card { name: name.into(), prompt: prompt.into(), negative: format!("not {prompt}"), source: "a.csv".into() }
    }

    #[test]
    fn lines_as_splitlines_cuts_them() {
        assert_eq!(lines_of("a\r\nb\rc\u{2028}d\x1ce\n\n # no\n#x\n  f  "), ["a", "b", "c", "d", "e", "f"]);
    }

    #[test]
    fn names_and_globs() {
        assert_eq!(wildcard_at(&"___a__".chars().collect::<Vec<_>>(), 0), Some(("_a".into(), 6)));
        assert_eq!(wildcard_whole("__a__b__"), Some("a__b".into()));
        assert_eq!(wildcard_whole("____"), None);
        let lists: Lists = [("people/a", vec!["x".to_string()]), ("people/b/c", vec!["y".to_string()]), ("pets", vec![])].into_iter().map(|(name, entries)| (name.to_string(), Arc::new(entries))).collect();
        assert_eq!(list_entries("PEOPLE/*", &lists), Some(vec!["x".to_string(), "y".to_string()]));
        assert_eq!(list_entries("nobody*", &lists), None);
        assert!(has_variants("{a|b}") && !has_variants("\\{a} {sg:x}") && has_variants("__a__"));
    }

    /// [SPEED-006] [SPEED-007] A list that did not change is the one read before; one changed, new or gone is
    /// seen at once. A list over 2 MB is read, one over the limit is not.
    #[test]
    fn a_list_that_did_not_change_is_not_read_again() {
        let folder = crate::tests::scratch("lists-kept");
        let put = |name: &str, text: &str| std::fs::write(folder.join(name), text).unwrap();
        put("a.txt", "one\ntwo\n");
        put("b.txt", "three\n");
        put("large.txt", &"a line of a large list\n".repeat(130_000));
        std::fs::File::create(folder.join("huge.txt")).unwrap().set_len(MAX_LIST_BYTES + 1).unwrap();
        // Another test may read other lists in between: then all are read anew, so it is tried again.
        let (first, second) = (0..20).map(|_| (read_lists(Some(&folder), &[]), read_lists(Some(&folder), &[]))).find(|(one, two)| Arc::ptr_eq(&one["a"], &two["a"])).expect("read each time");
        assert!(["a", "b", "large"].iter().all(|name| Arc::ptr_eq(&first[*name], &second[*name])));
        assert_eq!((first["large"].len(), first.contains_key("huge")), (130_000, false));
        put("a.txt", "one\ntwo\nfour\n");
        put("c.txt", "five");
        std::fs::remove_file(folder.join("b.txt")).unwrap();
        let third = read_lists(Some(&folder), &[]);
        assert_eq!(third.keys().collect::<Vec<_>>(), ["a", "c", "large"]);
        assert_eq!(*third["a"], ["one", "two", "four"]);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_json_caption_is_no_variant() {
        // [MODEL-214] The outer braces were taken off as those of a variant with one choice; lists in it are drawn still.
        let lists: Lists = [("pets".to_string(), Arc::new(vec!["fox".to_string()]))].into_iter().collect();
        let caption = r#"{"high_level_description":"a __pets__","elements":[{"type":"text","text":"A | B"}, { "bbox" : [1,2,3,4]}]}"#;
        assert_eq!(expand(caption, &lists, 5, 0, ""), caption.replace("__pets__", "fox"));
        assert!(!has_variants(&caption.replace("__pets__", "fox")) && has_variants(caption));
        assert_eq!(expand(r#"{"red"} {"a"|"a"} {"# , &lists, 5, 0, ""), r#""red" "a" {"#);
        assert_eq!(expand("{ \"a\": 1", &lists, 5, 0, ""), "{ \"a\": 1", "not closed");
    }

    #[test]
    fn a_token_draws_a_card_and_the_negative_takes_it() {
        let by_category: ByCategory = [("scene".to_string(), vec![card("SCENE_Night", "night"), card("SCENE_Day", "day")])].into_iter().collect();
        let (words, picks) = resolve("a {sg:scene}, {sg:none}", &by_category, false, 5, 0, &[]);
        // A category no pack has is kept through the passes, then left out.
        assert!(words == "a night, " || words == "a day, ");
        let (negative, _) = resolve("{SG:Scene}", &by_category, true, 5, 0, &picks);
        assert_eq!(negative, format!("not {}", picks[0].1.prompt));
        assert_eq!(resolve("{sg:scene:Dusk}", &by_category, false, 5, 0, &[]).0, "");
    }

    /// [STYLE-020] A style in five packs came up five times as often as one in a single pack.
    #[test]
    fn a_style_of_several_packs_is_drawn_no_oftener_than_the_others() {
        let mut cards = vec![card("HAIR_Red", "red"); 5];
        cards.push(card("HAIR_Blue", "blue"));
        let by_category: ByCategory = [("hair".to_string(), cards)].into_iter().collect();
        let red = (0..600).filter(|seed| resolve("{sg:hair}", &by_category, false, *seed, 0, &[]).0 == "red").count();
        assert!((240..360).contains(&red), "{red} of 600");
    }
}
