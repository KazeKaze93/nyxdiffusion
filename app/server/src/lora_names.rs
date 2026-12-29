//! What a LoRA is called by in a prompt, as the engine says it (nyxdiffusion/lora_names.py): the
//! facts' "loras" are the names, and "loraFiles" {name: file} those whose file's name several files
//! have, told apart by their folders.

use serde_json::Value;

fn files(facts: &Value) -> impl Iterator<Item = (&str, &str)> {
    facts.get("loraFiles").and_then(Value::as_object).into_iter().flatten().filter_map(|(name, file)| Some((name.as_str(), file.as_str()?)))
}

/// The file of one of those names, from its folder.
pub fn file<'a>(facts: &'a Value, name: &str) -> Option<&'a str> {
    files(facts).find(|(one, _)| *one == name).map(|(_, file)| file)
}

/// The name of a file, given from its folder, that shares its own with another.
pub fn name_of<'a>(facts: &'a Value, file: &str) -> Option<&'a str> {
    let file = file.replace('\\', "/").to_lowercase();
    files(facts).find(|(_, one)| one.to_lowercase() == file).map(|(name, _)| name)
}

/// Whether a list of LoRAs (models::answer_models) calls two files by one name.
pub fn twice(answer: &Value) -> bool {
    let mut seen = std::collections::HashSet::new();
    answer["kind"] == "loras" && answer["models"].as_array().into_iter().flatten().filter_map(|one| one["name"].as_str()).any(|name| !seen.insert(name.to_lowercase()))
}

/// `lora_names.find`: the host's name that a tag's name means.
pub fn find(facts: &Value, name: &str) -> Option<String> {
    let wanted = name.trim().replace('\\', "/").to_lowercase();
    let listed = || facts.get("loras").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
    let found = listed().find(|one| one.to_lowercase() == wanted);
    if found.is_some() || !wanted.contains('/') {
        return found.map(str::to_string);
    }
    let path = wanted.strip_prefix("./").unwrap_or(&wanted);
    if let Some((one, _)) = files(facts).find(|(_, file)| {
        let file = file.to_lowercase();
        path == file || path == crate::py::splitext(&file).0
    }) {
        return Some(one.to_string());
    }
    let last = path.rsplit('/').next().unwrap_or("");
    let alike: Vec<&str> = listed()
        .filter(|one| {
            let one = one.replace('\\', "/").to_lowercase();
            let one = one.rsplit('/').next().unwrap_or("");
            one == last || one == crate::py::splitext(last).0
        })
        .collect();
    (alike.len() == 1).then(|| alike[0].to_string())
}

/// `lora_names.called`: what to write in a prompt for a file a graph names.
pub fn called(facts: &Value, file: &str) -> Option<String> {
    let found = find(facts, file);
    let path = file.replace('\\', "/");
    let stem = |path: &str| crate::py::splitext(path.rsplit('/').next().unwrap_or("")).0.to_lowercase();
    if found.is_some() || !path.contains('/') || !files(facts).any(|(one, _)| stem(one) == stem(&path)) {
        return found;
    }
    Some(crate::py::splitext(&path).0.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// [MODEL-107] A LoRA whose file's name another file has too is found by its folder.
    #[test]
    fn two_files_of_one_name() {
        let facts = json!({"loras": ["ink", "style/ink", "fog"], "loraFiles": {"ink": "look/ink.safetensors", "style/ink": "style/ink.safetensors"}});
        for (said, here) in [("ink", Some("ink")), ("INK", Some("ink")), ("style\\Ink", Some("style/ink")), ("look/ink", Some("ink")), ("look/ink.safetensors", Some("ink")),
                             ("gone/ink", None), ("old/fog", Some("fog")), ("mist", None), ("a/mist", None)] {
            assert_eq!(find(&facts, said).as_deref(), here, "{said}");
        }
        assert_eq!((name_of(&facts, "Style\\ink.safetensors"), name_of(&facts, "fog.safetensors")), (Some("style/ink"), None));
        assert_eq!(file(&facts, "style/ink"), Some("style/ink.safetensors"));
        assert_eq!(find(&json!({}), "ink"), None);
    }
}
