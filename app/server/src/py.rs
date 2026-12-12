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

/// `str.isspace()` of one character.
pub fn is_space(c: char) -> bool {
    space(c)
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
    write_json(value, true)
}

/// `json.dumps(value, ensure_ascii=False)`: on one line, ", " and ": " between, floats as
/// Python writes them (`1e-07`).
pub fn dumps_line(value: &Value) -> String {
    write_json(value, false)
}

/// JSON as Python's json module writes it, without escaping what is not ASCII: with an indent
/// of 2 (",\n" between) or on one line (", " between); ": " after a key; floats by repr.
struct PyFormatter {
    indented: bool,
    level: usize,
    has_value: bool,
}

impl PyFormatter {
    fn next<W: ?Sized + std::io::Write>(&self, writer: &mut W, first: bool) -> std::io::Result<()> {
        if !self.indented {
            return if first { Ok(()) } else { writer.write_all(b", ") };
        }
        writer.write_all(if first { b"\n" } else { b",\n" })?;
        (0..self.level).try_for_each(|_| writer.write_all(b"  "))
    }

    fn close<W: ?Sized + std::io::Write>(&mut self, writer: &mut W, mark: &[u8]) -> std::io::Result<()> {
        self.level -= 1;
        if self.indented && self.has_value {
            writer.write_all(b"\n")?;
            (0..self.level).try_for_each(|_| writer.write_all(b"  "))?;
        }
        writer.write_all(mark)
    }
}

impl serde_json::ser::Formatter for PyFormatter {
    fn begin_array<W: ?Sized + std::io::Write>(&mut self, writer: &mut W) -> std::io::Result<()> {
        self.level += 1;
        self.has_value = false;
        writer.write_all(b"[")
    }
    fn end_array<W: ?Sized + std::io::Write>(&mut self, writer: &mut W) -> std::io::Result<()> {
        self.close(writer, b"]")
    }
    fn begin_array_value<W: ?Sized + std::io::Write>(&mut self, writer: &mut W, first: bool) -> std::io::Result<()> {
        self.next(writer, first)
    }
    fn end_array_value<W: ?Sized + std::io::Write>(&mut self, _writer: &mut W) -> std::io::Result<()> {
        self.has_value = true;
        Ok(())
    }
    fn begin_object<W: ?Sized + std::io::Write>(&mut self, writer: &mut W) -> std::io::Result<()> {
        self.level += 1;
        self.has_value = false;
        writer.write_all(b"{")
    }
    fn end_object<W: ?Sized + std::io::Write>(&mut self, writer: &mut W) -> std::io::Result<()> {
        self.close(writer, b"}")
    }
    fn begin_object_key<W: ?Sized + std::io::Write>(&mut self, writer: &mut W, first: bool) -> std::io::Result<()> {
        self.next(writer, first)
    }
    fn begin_object_value<W: ?Sized + std::io::Write>(&mut self, writer: &mut W) -> std::io::Result<()> {
        writer.write_all(b": ")
    }
    fn end_object_value<W: ?Sized + std::io::Write>(&mut self, _writer: &mut W) -> std::io::Result<()> {
        self.has_value = true;
        Ok(())
    }
    fn write_f64<W: ?Sized + std::io::Write>(&mut self, writer: &mut W, value: f64) -> std::io::Result<()> {
        writer.write_all(float_repr(value).as_bytes())
    }
}

fn write_json(value: &Value, indented: bool) -> String {
    let mut out = Vec::new();
    let mut writer = serde_json::Serializer::with_formatter(&mut out, PyFormatter { indented, level: 0, has_value: false });
    serde::Serialize::serialize(value, &mut writer).expect("a value always serialises");
    String::from_utf8(out).expect("serde_json writes UTF-8")
}

/// `len(json.dumps(value))`: on one line, and what is not printable ASCII escaped
/// (`\u00e9`, a pair of them past U+FFFF).
pub fn dumps_ascii_len(value: &Value) -> usize {
    match value {
        Value::Null | Value::Bool(true) => 4,
        Value::Bool(false) => 5,
        Value::Number(number) if number.is_f64() => float_repr(number.as_f64().unwrap_or(0.0)).len(),
        Value::Number(number) => number.to_string().len(),
        Value::String(text) => 2 + text
            .chars()
            .map(|c| match c {
                '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
                ' '..='~' => 1,
                c if (c as u32) < 0x10000 => 6,
                _ => 12,
            })
            .sum::<usize>(),
        Value::Array(items) if items.is_empty() => 2,
        Value::Array(items) => 2 + 2 * (items.len() - 1) + items.iter().map(dumps_ascii_len).sum::<usize>(),
        Value::Object(map) if map.is_empty() => 2,
        Value::Object(map) => {
            2 + 2 * (map.len() - 1) + map.iter().map(|(key, one)| dumps_ascii_len(&Value::String(key.clone())) + 2 + dumps_ascii_len(one)).sum::<usize>()
        }
    }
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

/// `repr(x)` of a float: the shortest text that reads back, as Python writes it
/// (`1e+16`, `1e-05`, `5.0`).
pub fn float_repr(x: f64) -> String {
    if x.is_nan() {
        return "nan".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "inf".into() } else { "-inf".into() };
    }
    let scientific = format!("{x:e}");
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let exponent: i32 = exponent.parse().unwrap_or(0);
    if x != 0.0 && !(-4..16).contains(&exponent) {
        let sign = if exponent < 0 { '-' } else { '+' };
        return format!("{mantissa}e{sign}{:02}", exponent.abs());
    }
    let plain = format!("{x}");
    if plain.contains('.') {
        plain
    } else {
        format!("{plain}.0")
    }
}

/// `repr(text)`: in single quotes unless it holds one and no double quote.
fn str_repr(text: &str) -> String {
    let quote = if text.contains('\'') && !text.contains('"') { '"' } else { '\'' };
    let mut out = String::from(quote);
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c == quote => {
                out.push('\\');
                out.push(c);
            }
            c if (c as u32) < 0x20 || c as u32 == 0x7f => out.push_str(&format!("\\x{:02x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push(quote);
    out
}

/// `repr()` of a value read from JSON.
pub fn repr(value: &Value) -> String {
    match value {
        Value::String(text) => str_repr(text),
        Value::Array(items) => format!("[{}]", items.iter().map(repr).collect::<Vec<_>>().join(", ")),
        Value::Object(map) => format!("{{{}}}", map.iter().map(|(key, one)| format!("{}: {}", str_repr(key), repr(one))).collect::<Vec<_>>().join(", ")),
        other => py_str(other),
    }
}

/// `str()` of a value read from JSON, as `"%s" % value` writes it.
pub fn py_str(value: &Value) -> String {
    match value {
        Value::Null => "None".into(),
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        Value::Number(number) if number.is_i64() || number.is_u64() => number.to_string(),
        Value::Number(number) => float_repr(number.as_f64().unwrap_or(0.0)),
        Value::String(text) => text.clone(),
        other => repr(other),
    }
}

/// `"%g" % x`.
pub fn g(x: f64) -> String {
    if x == x.trunc() && x.abs() < 1e6 {
        return format!("{}", x as i64);
    }
    let scientific = format!("{x:.5e}");
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let exponent: i32 = exponent.parse().unwrap_or(0);
    if (-4..6).contains(&exponent) {
        let text = format!("{:.*}", (5 - exponent).max(0) as usize, x);
        let text = if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.').to_string() } else { text };
        return text;
    }
    let mantissa = if mantissa.contains('.') { mantissa.trim_end_matches('0').trim_end_matches('.') } else { mantissa };
    format!("{mantissa}e{}{:02}", if exponent < 0 { '-' } else { '+' }, exponent.abs())
}

/// `round(x, digits)` of a float: the decimal of that many digits nearest to x's exact value
/// (an exact tie to the even one), read back.
pub fn round_to(x: f64, digits: usize) -> f64 {
    format!("{x:.digits$}").parse().unwrap_or(x)
}

/// `int(round(x))`.
pub fn round_whole(x: f64) -> i64 {
    x.round_ties_even() as i64
}

/// `text.casefold()`.
pub fn casefold(text: &str) -> String {
    caseless::default_case_fold_str(text)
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
