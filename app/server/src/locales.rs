//! Translations of the page: locale files, each {"code": "ru", "name": "Русский", "strings":
//! {"English text": "the same text in that language"}}. The page writes every text in English and
//! looks it up by the English itself; a text a file does not have stays in English.
//!
//! The ones that come with NyxDiffusion are in nyxdiffusion/locales/. A user's own go in
//! <data>/locales/, and an add-on that is on may carry some in its locales/ folder: one with the
//! code of a built-in one changes or adds to its texts. The app's own words (the tray, its setup
//! page) are read from the same files.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::addons::Addons;

const MOST_BYTES: u64 = 4 * 1024 * 1024;
const MOST_TEXT: usize = 4000;
const MAX_NAME: usize = 60;
static CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$").unwrap());

/// A locale as a file gave it, made usable.
#[derive(Debug, PartialEq)]
pub struct Locale {
    pub code: String,
    pub name: String,
    pub strings: Map<String, Value>,
}

/// Whether a language code is one a locale file may have: letters, and a region after a dash.
pub fn is_code(code: &str) -> bool {
    CODE.is_match(code)
}

/// A locale with only texts that are text; None when it has no code (English is none) or no text.
pub fn clean(given: &Value, fallback_code: &str) -> Option<Locale> {
    let given = given.as_object()?;
    let code = given.get("code").and_then(Value::as_str).unwrap_or(fallback_code);
    if !is_code(code) || code == "en" {
        return None;
    }
    let mut strings = Map::new();
    if let Some(Value::Object(raw)) = given.get("strings") {
        for (key, value) in raw {
            if let Some(text) = value.as_str() {
                if !key.is_empty() && !text.trim().is_empty() && key.chars().count() <= MOST_TEXT && text.chars().count() <= MOST_TEXT {
                    strings.insert(key.clone(), Value::String(text.to_string()));
                }
            }
        }
    }
    if strings.is_empty() {
        return None;
    }
    let name = given.get("name").and_then(Value::as_str).filter(|name| !name.trim().is_empty()).unwrap_or(code);
    Some(Locale { code: code.to_string(), name: name.trim().chars().take(MAX_NAME).collect(), strings })
}

/// A file read as JSON: a byte order mark is let; too big, unreadable or not JSON gives None.
pub fn read_json(path: &Path, most: u64) -> Option<Value> {
    if std::fs::metadata(path).ok()?.len() > most {
        return None;
    }
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()
}

fn stem(path: &Path) -> String {
    path.file_stem().and_then(|stem| stem.to_str()).unwrap_or("").to_string()
}

pub fn read(path: &Path) -> Option<Locale> {
    clean(&read_json(path, MOST_BYTES)?, &stem(path))
}

/// The .json files of a folder, by name whatever the case.
pub fn json_files(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    let mut names: Vec<String> = entries.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect();
    names.sort_by_key(|name| name.to_lowercase());
    names
        .into_iter()
        .filter(|name| name.to_lowercase().ends_with(".json"))
        .map(|name| folder.join(name))
        .filter(|path| path.is_file())
        .collect()
}

/// Where the locales are: the built-in folder and the data folder (its locales/ and add-ons).
pub struct Places {
    pub built_in: PathBuf,
    pub data: PathBuf,
}

impl Places {
    pub fn own(&self) -> PathBuf {
        self.data.join("locales")
    }

    /// Every locale there is, each with where it came from ("" built in, "own" the data
    /// folder, else the add-on's name), built-in ones first.
    fn all(&self) -> Vec<(Locale, String)> {
        let mut found = Vec::new();
        for path in json_files(&self.built_in) {
            found.extend(read(&path).map(|locale| (locale, String::new())));
        }
        for path in json_files(&self.own()) {
            found.extend(read(&path).map(|locale| (locale, "own".to_string())));
        }
        for file in Addons::of(&self.data).files("locales", ".json") {
            found.extend(read(&file.path).map(|locale| (locale, file.label.clone())));
        }
        found
    }

    /// The languages the page can be in besides English: {"code", "name", "from", "count"}, one
    /// for each code. A code of several files is named as its first one, "from" where the last
    /// came from, and counts the texts of all of them together.
    pub fn listed(&self) -> Vec<Value> {
        let mut made: Vec<(String, String, String, std::collections::HashSet<String>)> = Vec::new();
        for (locale, from) in self.all() {
            let keys = locale.strings.keys().cloned();
            match made.iter_mut().find(|entry| entry.0 == locale.code) {
                Some(entry) => {
                    entry.2 = from;
                    entry.3.extend(keys);
                }
                None => made.push((locale.code, locale.name, from, keys.collect())),
            }
        }
        made.into_iter()
            .map(|(code, name, from, texts)| json!({"code": code, "name": name, "from": from, "count": texts.len()}))
            .collect()
    }

    /// The texts of one language: the built-in file's, then the data folder's and the add-ons'
    /// over them. None for a language there is no file of.
    pub fn strings_of(&self, code: &str) -> Option<Map<String, Value>> {
        let mut merged: Option<Map<String, Value>> = None;
        for (locale, _) in self.all() {
            if locale.code == code {
                merged.get_or_insert_with(Map::new).extend(locale.strings);
            }
        }
        merged
    }

    /// The English sentences of the server there are translations for, in any language
    /// (server.json, written by scripts/server_strings.py).
    pub fn server_sentences(&self) -> Vec<String> {
        match read_json(&self.built_in.join("server.json"), MOST_BYTES) {
            Some(Value::Array(items)) => items.into_iter().filter_map(|item| item.as_str().map(str::to_string)).collect(),
            _ => Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, value: Value) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, value.to_string()).unwrap();
    }

    #[test]
    fn a_locale_keeps_only_texts() {
        let made = clean(&json!({"code": "ru", "name": " Русский ", "strings": {"Save": "Сохранить", "Cancel": "  ", "": "x", "Size": 3}}), "").unwrap();
        assert_eq!((made.code.as_str(), made.name.as_str()), ("ru", "Русский"));
        assert_eq!(Value::Object(made.strings), json!({"Save": "Сохранить"}));
        assert_eq!(clean(&json!({"strings": {"Save": "Guardar"}}), "es").unwrap().name, "es");
        for wrong in [json!({"code": "en", "strings": {"Save": "Save"}}), json!({"code": "../x", "strings": {"Save": "x"}}),
                      json!({"code": "de", "strings": {}}), json!(["not", "a", "locale"])] {
            assert!(clean(&wrong, "").is_none(), "{wrong}");
        }
        assert!(clean(&json!({"code": "", "strings": {"Save": ""}}), "template").is_none(), "the template is no locale");
    }

    #[test]
    fn own_files_and_addons_go_over_the_built_in_one() {
        let root = crate::tests::scratch("locales");
        let places = Places { built_in: root.join("built-in"), data: root.join("data") };
        write(&places.built_in.join("ru.json"), json!({"code": "ru", "name": "Русский", "strings": {"Save": "Сохранить", "Close": "Закрыть"}}));
        write(&places.built_in.join("template.json"), json!({"code": "", "name": "", "strings": {"Save": ""}}));
        write(&places.built_in.join("server.json"), json!(["There is no such folder."]));
        write(&places.own().join("ru.json"), json!({"code": "ru", "name": "Mine", "strings": {"Close": "Закрой", "Keep": "Оставить"}}));
        write(&places.own().join("de.json"), json!({"name": "Deutsch", "strings": {"Save": "Speichern"}}));
        std::fs::write(places.own().join("broken.json"), "{not json").unwrap();
        let pack = crate::addons::tests::make(&places.data, "pack", "Pack", true);
        write(&pack.join("locales").join("fr.json"), json!({"code": "fr", "name": "Français", "strings": {"Save": "Enregistrer"}}));
        assert_eq!(places.listed(), [
            json!({"code": "ru", "name": "Русский", "from": "own", "count": 3}),
            json!({"code": "de", "name": "Deutsch", "from": "own", "count": 1}),
            json!({"code": "fr", "name": "Français", "from": "Pack", "count": 1})]);
        assert_eq!(Value::Object(places.strings_of("ru").unwrap()), json!({"Save": "Сохранить", "Close": "Закрой", "Keep": "Оставить"}));
        assert!(places.strings_of("ja").is_none());
        assert_eq!(places.server_sentences(), ["There is no such folder."]);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn the_built_in_ones_are_read() {
        let built_in = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("nyxdiffusion").join("locales");
        let places = Places { built_in, data: crate::tests::scratch("built-in-locales") };
        let codes: Vec<_> = places.listed().iter().map(|one| one["code"].as_str().unwrap().to_string()).collect();
        assert!(codes.contains(&"ru".to_string()) && codes.contains(&"zh-CN".to_string()), "{codes:?}");
        assert!(!places.server_sentences().is_empty());
        let _ = std::fs::remove_dir_all(places.data);
    }
}
