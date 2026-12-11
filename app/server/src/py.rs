//! Python's ways with values, where the server must answer as the engine's Python code does:
//! slicing by characters, `str.strip()`, `re.match` with `$`, `str(x or "")`, and
//! `json.dumps(..., ensure_ascii=False, indent=2)`.

use regex::Regex;
use serde_json::Value;

/// `value[:limit]` for a string, else "": Python's `_text`.
pub fn text(value: Option<&Value>, limit: usize) -> String {
    match value {
        Some(Value::String(text)) => text.chars().take(limit).collect(),
        _ => String::new(),
    }
}

/// What `str.isspace()` calls space: Unicode's white space and the separators \x1c to \x1f.
fn space(c: char) -> bool {
    c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c)
}

/// `text.strip()`.
pub fn strip(text: &str) -> &str {
    text.trim_matches(space)
}

/// `re.match(r"^...$", text)`: Python's `$` also matches before a newline that ends the text.
pub fn matches(pattern: &Regex, text: &str) -> bool {
    pattern.is_match(text.strip_suffix('\n').unwrap_or(text))
}

/// A number that Python reads as `int` (not a bool, not written with a point or an exponent).
pub fn is_int(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Number(number)) if number.is_i64() || number.is_u64())
}

/// A number of any kind, not a bool: `isinstance(x, (int, float)) and not isinstance(x, bool)`.
pub fn is_number(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Number(_)))
}

/// `str(value or "")` for an id sent by the page. What Python would print for a list or an
/// object can never be an id, so it is given as a text no id matches.
pub fn id_text(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => String::new(),
        Some(Value::Bool(true)) => "True".into(),
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => {
            if number.as_f64() == Some(0.0) {
                String::new()
            } else {
                number.to_string()
            }
        }
        Some(Value::Array(items)) if items.is_empty() => String::new(),
        Some(Value::Object(map)) if map.is_empty() => String::new(),
        Some(_) => "<not an id>".into(),
    }
}

/// `json.dumps(value, ensure_ascii=False, indent=2)`.
pub fn dumps(value: &Value) -> String {
    let mut out = Vec::new();
    let formatter = serde_json::ser::PrettyFormatter::with_indent(b"  ");
    let mut writer = serde_json::Serializer::with_formatter(&mut out, formatter);
    serde::Serialize::serialize(value, &mut writer).expect("a value always serialises");
    String::from_utf8(out).expect("serde_json writes UTF-8")
}

/// What a file is called when it is handed out: Python's `file_name` of setups and recipes.
pub fn file_name(name: Option<&Value>, usual: &str, ending: &str) -> String {
    let name = match name {
        Some(Value::String(text)) => text.as_str(),
        _ => "",
    };
    let joined = Regex::new(r"[^A-Za-z0-9_-]+").expect("a fixed pattern").replace_all(name, "-");
    let stem: String = joined.trim_matches('-').chars().take(60).collect();
    format!("{}{ending}", if stem.is_empty() { usual } else { stem.as_str() })
}

/// Writes a text file whole or not at all: a temporary file beside it, then a rename. Its lines
/// end as Python's text files end them on this system (`\r\n` on Windows).
pub fn write_whole(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let mut temp = path.as_os_str().to_owned();
    temp.push(".tmp");
    let text = if cfg!(windows) { text.replace('\n', "\r\n") } else { text.to_string() };
    std::fs::write(&temp, text)?;
    std::fs::rename(&temp, path)
}

pub fn seconds_now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_secs_f64()).unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn as_python_does() {
        assert_eq!(text(Some(&json!("Маяк🌊abc")), 5), "Маяк🌊");
        assert_eq!(text(Some(&json!(5)), 5), "");
        assert_eq!(strip("\u{1f} \u{a0}x y\u{3000}\n"), "x y");
        let part = Regex::new(r"^[a-z][a-zA-Z0-9_-]{0,39}$").unwrap();
        assert!(matches(&part, "abc\n"));
        assert!(!matches(&part, "abc\n\n"));
        assert!(!matches(&part, "Abc"));
        assert!(is_int(Some(&json!(3))) && !is_int(Some(&json!(3.0))) && !is_int(Some(&json!(true))));
        assert_eq!(id_text(Some(&json!(false))), "");
        assert_eq!(id_text(Some(&json!(0))), "");
        assert_eq!(id_text(Some(&json!(12))), "12");
        assert_eq!(id_text(Some(&json!(true))), "True");
        assert_eq!(id_text(Some(&json!([1]))), "<not an id>");
        assert_eq!(dumps(&json!({"a": [], "b": {}, "c": [1, "ж\u{1}"]})), "{\n  \"a\": [],\n  \"b\": {},\n  \"c\": [\n    1,\n    \"ж\\u0001\"\n  ]\n}");
        assert_eq!(file_name(Some(&json!("  My look: дом!")), "setup", ".nyxd-setup.json"), "My-look.nyxd-setup.json");
        assert_eq!(file_name(Some(&json!("дом")), "setup", ".nyxd-setup.json"), "setup.nyxd-setup.json");
        assert_eq!(file_name(None, "recipe", ".nyxd.json"), "recipe.nyxd.json");
    }
}
