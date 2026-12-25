//! The language of the app's own words: the tray menu, the quit dialog, and the texts of its
//! setup and start page. It is the page's language: the page tells it when it is chosen
//! (`set_language`), and it is kept in `language.txt` of the root for the next start.
//!
//! The texts come from the same locale files as the page's, read the same way (the app's server,
//! nyxd_server::locales): the built-in ones, then the user's in `Library/locales` and those of
//! the add-ons that are on, over them.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use nyxd_server::locales::{is_code, Places};

pub struct Words {
    code: Mutex<String>,
    strings: Mutex<HashMap<String, String>>,
    kept: PathBuf,
    places: Places,
}

/// The language the app begins in on a system in `system` ("ru-RU"): a translation that comes with
/// it, else English. The page chooses the same way (ui/src/lib/i18n.ts systemLanguage()).
fn first_language(system: &str) -> &'static str {
    match system.split(['-', '_', '.']).next().unwrap_or_default().to_ascii_lowercase().as_str() {
        "ru" => "ru",
        "zh" => "zh-CN",
        _ => "en",
    }
}

/// The language Windows shows its own windows in; elsewhere the one the environment names.
#[cfg(windows)]
fn system_language() -> String {
    use windows_sys::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
    let (mut count, mut length, mut names) = (0u32, 128u32, [0u16; 128]);
    // SAFETY: the buffer is as long as `length` says, and the names in it end with a zero.
    let told = unsafe { GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, names.as_mut_ptr(), &mut length) };
    if told == 0 {
        return String::new();
    }
    String::from_utf16_lossy(names.split(|unit| *unit == 0).next().unwrap_or_default())
}
#[cfg(not(windows))]
fn system_language() -> String {
    ["LC_ALL", "LC_MESSAGES", "LANG"].iter().find_map(|name| std::env::var(name).ok().filter(|value| !value.is_empty())).unwrap_or_default()
}

impl Words {
    /// `built_in` the folder of the locales that come with the app, `data` the data folder (its
    /// locales/ and add-ons), `kept` where the language chosen is kept.
    pub fn new(built_in: PathBuf, data: PathBuf, kept: PathBuf) -> Words {
        // Nothing chosen yet: the system's language, where there is a translation of it.
        let code = std::fs::read_to_string(&kept).map(|text| text.trim().to_string()).unwrap_or_else(|_| first_language(&system_language()).to_string());
        let words = Words { code: Mutex::new(String::new()), strings: Mutex::new(HashMap::new()), kept, places: Places { built_in, data } };
        words.load(if is_code(&code) { &code } else { "en" });
        words
    }

    fn load(&self, code: &str) {
        let mut strings = HashMap::new();
        if code != "en" {
            for (english, text) in self.places.strings_of(code).unwrap_or_default() {
                if let Some(text) = text.as_str() {
                    strings.insert(english, text.to_string());
                }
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
    fn the_first_language_is_the_system_s_where_there_is_a_translation() {
        for (system, code) in [("ru-RU", "ru"), ("ru", "ru"), ("RU_ru.UTF-8", "ru"), ("zh-Hans-CN", "zh-CN"), ("zh-TW", "zh-CN"), ("en-US", "en"), ("de-DE", "en"), ("", "en"), ("C.UTF-8", "en"), ("rue-UA", "en")] {
            assert_eq!(first_language(system), code, "{system}");
        }
    }

    #[test]
    fn own_over_built_in_and_kept() {
        let root = std::env::temp_dir().join(format!("nyxdiffusion-words-{}", std::process::id()));
        let (built_in, data) = (root.join("built"), root.join("data"));
        let own = data.join("locales");
        std::fs::create_dir_all(&built_in).unwrap();
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(built_in.join("ru.json"), r#"{"code": "ru", "strings": {"Quit": "Выйти", "Stay": "Остаться"}}"#).unwrap();
        std::fs::write(own.join("ru.json"), "\u{feff}{\"code\": \"ru\", \"strings\": {\"Stay\": \"Остаюсь\", \"Show\": \" \"}}").unwrap();
        let kept = root.join("language.txt");
        std::fs::write(&kept, "en").unwrap();
        let words = Words::new(built_in.clone(), data.clone(), kept.clone());
        assert_eq!((words.code(), words.tr("Quit")), ("en".to_string(), "Quit".to_string()));
        assert!(words.choose("ru"));
        assert!(!words.choose("ru"));
        assert_eq!((words.tr("Quit"), words.tr("Stay"), words.tr("Show")), ("Выйти".into(), "Остаюсь".into(), "Show".into()));
        assert_eq!(Words::new(built_in, data, kept).tr("Quit"), "Выйти");
        let _ = std::fs::remove_dir_all(root);
    }
}
