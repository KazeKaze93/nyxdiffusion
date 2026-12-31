//! Which checkpoint here a picture or a recipe means by a name (nyxdiffusion/checkpoint_names.py,
//! which finds a name the same way).
//!
//! A1111 writes the file's name without its ending and its folder, and beside it the first ten
//! signs of its sha256. Files of one name in several folders are told apart by that hash where the
//! sha256 of the files here is known; else the first of them is taken and the user is told.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

/// Where a picture's params keep what A1111 wrote as "Model hash".
pub const HASH: &str = "modelHash";

#[derive(Debug, Default, PartialEq)]
pub struct Found {
    /// The host's own name of it, None when it is not here.
    pub name: Option<String>,
    /// How many files here it may be.
    pub alike: usize,
    /// The hash says that the file of that name here is another one.
    pub other: bool,
}

fn written() -> &'static Regex {
    static WRITTEN: OnceLock<Regex> = OnceLock::new();
    WRITTEN.get_or_init(|| Regex::new(r"\s*\[([0-9a-f]+)\]$").expect("a fixed pattern"))
}

fn ending() -> &'static Regex {
    static ENDING: OnceLock<Regex> = OnceLock::new();
    ENDING.get_or_init(|| Regex::new(r"(?i)\.(safetensors|ckpt|pt|pth|sft|gguf)$").expect("a fixed pattern"))
}

/// Whether a name was written without its ending.
pub fn is_bare(name: &str) -> bool {
    !ending().is_match(&path(name))
}

fn path(name: &str) -> String {
    written().replace(name, "").replace('\\', "/").to_lowercase()
}

/// A checkpoint's path in lower case, without its ending.
pub fn stem(name: &str) -> String {
    ending().replace(&path(name), "").into_owned()
}

fn last(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or("")
}

/// The one of `models` that `name` means. `code`: the hash written beside it. `sha_of`: the sha256
/// of a model by its name here, "" while it is not known.
pub fn find(name: &str, code: &str, models: &[String], sha_of: &dyn Fn(&str) -> String) -> Found {
    if name.is_empty() {
        return Found::default();
    }
    let one = |name: &String, other: bool| Found { name: Some(name.clone()), alike: 1, other };
    if let Some(exact) = models.iter().find(|model| *model == name) {
        return one(exact, false);
    }
    let wanted = path(name);
    let bare = is_bare(name);
    let at = |model: &str| if bare { stem(model) } else { path(model) };
    let mut alike: Vec<&String> = models.iter().filter(|model| last(&at(model)) == last(&wanted)).collect();
    if wanted.contains('/') {
        let there: Vec<&String> = alike.iter().copied().filter(|model| format!("/{}", at(model)).ends_with(&format!("/{wanted}"))).collect();
        if !there.is_empty() {
            alike = there;
        }
    }
    let beside = written().captures(name).map(|found| found[1].to_string()).unwrap_or_default();
    let code = if code.is_empty() { beside } else { code.trim().to_lowercase() };
    // Older versions wrote eight signs of another sum, which tells nothing here.
    if (10..=64).contains(&code.len()) && code.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        if let Some(same) = alike.iter().copied().chain(models).find(|model| sha_of(model).starts_with(&code)) {
            return one(same, false);
        }
        let unknown: Vec<&String> = alike.iter().copied().filter(|model| sha_of(model).is_empty()).collect();
        if let (Some(first), true) = (alike.first(), unknown.is_empty()) {
            return one(first, true);
        }
        alike = unknown;
    }
    Found { name: alike.first().map(|name| (*name).clone()), alike: alike.len(), other: false }
}

/// A name with its hash after it, as A1111 lists its checkpoints.
pub fn with_hash(name: &str, code: &str) -> String {
    if code.is_empty() || written().is_match(name) { name.to_string() } else { format!("{name} [{code}]") }
}

/// The name to look for: the one written, else the hash alone as `find` takes it. Older versions' eight signs tell nothing.
pub fn wanted(name: &str, code: &str) -> String {
    let code = code.trim().to_lowercase();
    if name.is_empty() && (10..=64).contains(&code.len()) && code.bytes().all(|byte| byte.is_ascii_hexdigit()) { format!("[{code}]") } else { name.to_string() }
}

/// What A1111 wrote as "Model hash", of the keys `read_parameters` does not use.
pub fn hash_in(other: &[Value]) -> String {
    let found = other.iter().find(|one| one["key"] == "Model hash").and_then(|one| one["value"].as_str());
    found.map(|code| code.trim().to_lowercase()).unwrap_or_default()
}

/// What a recipe says of a checkpoint that was not certain.
pub fn note(name: &str, found: &Found) -> Option<String> {
    let used = found.name.as_ref()?;
    let shown = crate::library::model_file(name);
    if found.alike > 1 {
        return Some(format!("Several checkpoints here are called {shown}: {used} is used."));
    }
    found.other.then(|| format!("The checkpoint {used} here is another file than the one the picture was made with."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_126_a_name_as_a1111_writes_it_is_found_and_two_of_one_name_are_told_apart() {
        let models: Vec<String> = ["a\\nyx.safetensors", "b\\nyx.safetensors", "one.v1.5.safetensors", "sd/two.ckpt", "renamed.safetensors"].map(String::from).to_vec();
        let sha = |name: &str| match name {
            "b\\nyx.safetensors" => format!("0123456789ab{}", "0".repeat(52)),
            "renamed.safetensors" => format!("ffffffffffff{}", "0".repeat(52)),
            _ => String::new(),
        };
        let none = |_: &str| String::new();
        let is = |name: &str, alike: usize, other: bool| Found { name: Some(name.into()), alike, other };
        assert_eq!(find("one.v1.5", "", &models, &none), is("one.v1.5.safetensors", 1, false));
        assert_eq!(find("two", "", &models, &none), is("sd/two.ckpt", 1, false));
        assert_eq!(find("two.safetensors", "", &models, &none), Found::default());
        assert_eq!(find("gone", "", &models, &none), Found::default());
        assert_eq!(find("", "0123456789", &models, &sha), Found::default());
        // No name, the hash alone.
        assert_eq!(find(&wanted("", "0123456789"), "", &models, &sha), is("b\\nyx.safetensors", 1, false));
        assert_eq!(find(&wanted("", "aaaaaaaaaa"), "", &models, &sha), Found::default());
        assert_eq!((wanted("", "01234567"), wanted("nyx", "0123456789")), (String::new(), "nyx".to_string()));
        // Two of one name: by the folder, by the hash, else the first with the number of them.
        assert_eq!(find("b/nyx.safetensors", "", &models, &none), is("b\\nyx.safetensors", 1, false));
        assert_eq!(find("nyx", "0123456789", &models, &sha), is("b\\nyx.safetensors", 1, false));
        assert_eq!(find("nyx.safetensors [0123456789]", "", &models, &sha), is("b\\nyx.safetensors", 1, false));
        assert_eq!(find("nyx", "", &models, &sha), is("a\\nyx.safetensors", 2, false));
        assert_eq!(find("nyx", "0123456789", &models, &none), is("a\\nyx.safetensors", 2, false));
        // Known to be another: the one not known may be it; eight signs are another sum.
        assert_eq!(find("nyx", "aaaaaaaaaa", &models, &sha), is("a\\nyx.safetensors", 1, false));
        assert_eq!(find("nyx", "01234567", &models, &sha), is("a\\nyx.safetensors", 2, false));
        assert_eq!(find("nyx", "aaaaaaaaaa", &models[1..], &sha), is("b\\nyx.safetensors", 1, true));
        // Called otherwise here.
        assert_eq!(find("first", "ffffffffff", &models, &sha), is("renamed.safetensors", 1, false));
    }
}
