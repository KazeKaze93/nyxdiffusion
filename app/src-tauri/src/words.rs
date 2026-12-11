//! The language of the app's own words: the tray menu, the quit dialog, and the texts of its
//! setup and start page. It is the page's language: the page tells it when it is chosen
//! (`set_language`), and it is kept in `language.txt` of the root for the next start.
//!
//! The texts come from the same locale files as the page's (nyxdiffusion/locales.py): the
//! built-in one of the code, then one of the same code in `Library/locales`, over it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct Words {
    code: Mutex<String>,
    strings: Mutex<HashMap<String, String>>,
    kept: PathBuf,
    folders: Vec<PathBuf>,
}

/// A language code as locale files are named: letters, and a region after a dash.
fn is_code(code: &str) -> bool {
    let mut parts = code.splitn(2, '-');
    let main = parts.next().unwrap_or("");
    let region = parts.next().unwrap_or("x0");
    (2..=3).contains(&main.len())
        && main.chars().all(|c| c.is_ascii_lowercase())
        && (2..=8).contains(&region.len())
        && region.chars().all(|c| c.is_ascii_alphanumeric())
}

fn read(path: &Path, code: &str) -> HashMap<String, String> {
    let Ok(text) = std::fs::read_to_string(path) else { return HashMap::new() };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text.trim_start_matches('\u{feff}')) else { return HashMap::new() };
    if value.get("code").and_then(|one| one.as_str()).is_some_and(|given| given != code) {
        return HashMap::new();
    }
    value
        .get("strings")
        .and_then(|one| one.as_object())
        .map(|found| {
            found
                .iter()
                .filter_map(|(key, text)| text.as_str().filter(|text| !text.trim().is_empty()).map(|text| (key.clone(), text.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

impl Words {
    /// `built_in` the folder of the locales that come with the app, `own` the user's, `kept` where
    /// the language chosen is kept.
    pub fn new(built_in: PathBuf, own: PathBuf, kept: PathBuf) -> Words {
        let code = std::fs::read_to_string(&kept).map(|text| text.trim().to_string()).unwrap_or_default();
        let words = Words { code: Mutex::new(String::new()), strings: Mutex::new(HashMap::new()), kept, folders: vec![built_in, own] };
        words.load(if is_code(&code) { &code } else { "en" });
        words
    }

    fn load(&self, code: &str) {
        let mut strings = HashMap::new();
        if code != "en" {
            for folder in &self.folders {
                strings.extend(read(&folder.join(format!("{code}.json")), code));
            }
        }
        *self.strings.lock().unwrap() = strings;
        *self.code.lock().unwrap() = code.to_string();
    }

    /// Choose a language, and keep it. Whether it changed.
    pub fn choose(&self, code: &str) -> bool {
        let code = if is_code(code) { code } else { "en" };
        if *self.code.lock().unwrap() == code {
            return false;
        }
        self.load(code);
        let _ = std::fs::write(&self.kept, code);
        true
    }

    pub fn code(&self) -> String {
        self.code.lock().unwrap().clone()
    }

    /// The text in the language chosen, English where there is none.
    pub fn tr(&self, english: &str) -> String {
        self.strings.lock().unwrap().get(english).cloned().unwrap_or_else(|| english.to_string())
    }

    /// Every text of the language chosen, for the app's own page to put in.
    pub fn all(&self) -> HashMap<String, String> {
        self.strings.lock().unwrap().clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes() {
        assert!(is_code("ru") && is_code("zh-CN") && is_code("pt-BR"));
        assert!(!is_code("") && !is_code("../x") && !is_code("RU") && !is_code("ru-"));
    }

    #[test]
    fn own_over_built_in_and_kept() {
        let root = std::env::temp_dir().join(format!("nyxdiffusion-words-{}", std::process::id()));
        let (built_in, own) = (root.join("built"), root.join("own"));
        std::fs::create_dir_all(&built_in).unwrap();
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(built_in.join("ru.json"), r#"{"code": "ru", "strings": {"Quit": "Выйти", "Stay": "Остаться"}}"#).unwrap();
        std::fs::write(own.join("ru.json"), "\u{feff}{\"code\": \"ru\", \"strings\": {\"Stay\": \"Остаюсь\", \"Show\": \" \"}}").unwrap();
        let kept = root.join("language.txt");
        let words = Words::new(built_in.clone(), own.clone(), kept.clone());
        assert_eq!((words.code(), words.tr("Quit")), ("en".to_string(), "Quit".to_string()));
        assert!(words.choose("ru"));
        assert!(!words.choose("ru"));
        assert_eq!((words.tr("Quit"), words.tr("Stay"), words.tr("Show")), ("Выйти".into(), "Остаюсь".into(), "Show".into()));
        assert_eq!(Words::new(built_in, own, kept).tr("Quit"), "Выйти");
        let _ = std::fs::remove_dir_all(root);
    }
}
