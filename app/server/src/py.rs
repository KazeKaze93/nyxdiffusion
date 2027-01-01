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

/// The first character of each block of ten decimal digits (Unicode 15.0, category Nd, as
/// Python 3.12's unicodedata has them): `float` reads a digit of any script.
const DIGIT_ZEROS: [u32; 68] = [
    0x30, 0x660, 0x6F0, 0x7C0, 0x966, 0x9E6, 0xA66, 0xAE6, 0xB66, 0xBE6, 0xC66, 0xCE6, 0xD66, 0xDE6, 0xE50, 0xED0, 0xF20,
    0x1040, 0x1090, 0x17E0, 0x1810, 0x1946, 0x19D0, 0x1A80, 0x1A90, 0x1B50, 0x1BB0, 0x1C40, 0x1C50, 0xA620, 0xA8D0, 0xA900,
    0xA9D0, 0xA9F0, 0xAA50, 0xABF0, 0xFF10, 0x104A0, 0x10D30, 0x11066, 0x110F0, 0x11136, 0x111D0, 0x112F0, 0x11450, 0x114D0,
    0x11650, 0x116C0, 0x11730, 0x118E0, 0x11950, 0x11C50, 0x11D50, 0x11DA0, 0x11F50, 0x16A60, 0x16AC0, 0x16B50, 0x1D7CE,
    0x1D7D8, 0x1D7E2, 0x1D7EC, 0x1D7F6, 0x1E140, 0x1E2F0, 0x1E4F0, 0x1E950, 0x1FBF0,
];

/// A decimal digit of any script as its ASCII digit.
pub fn ascii_digit(c: char) -> Option<char> {
    let code = c as u32;
    DIGIT_ZEROS.iter().find(|zero| (**zero..**zero + 10).contains(&code)).and_then(|zero| char::from_digit(code - zero, 10))
}

/// `float(word)` of one word (no space around it): digits of any script and underscores
/// between digits allowed, as Python allows them.
pub fn float(word: &str) -> Option<f64> {
    let word: String = word.chars().map(|c| if c.is_ascii() { Some(c) } else { ascii_digit(c) }).collect::<Option<_>>()?;
    if !underscores_right(&word) {
        return None;
    }
    word.replace('_', "").parse::<f64>().ok()
}

/// Underscores only between two digits, as Python's `int()` and `float()` allow them.
fn underscores_right(word: &str) -> bool {
    let chars: Vec<char> = word.chars().collect();
    chars.iter().enumerate().all(|(at, c)| {
        *c != '_' || (at > 0 && chars[at - 1].is_ascii_digit() && chars.get(at + 1).is_some_and(char::is_ascii_digit))
    })
}

/// `int(text)` of a string, None where Python raises: space around it, a sign, digits of any
/// script, underscores between digits. A number past i64 is held at its end (a slice of a list
/// by it gives what the whole number would).
pub fn int(text: &str) -> Option<i64> {
    let word = strip(text);
    let word: String = word.chars().map(|c| if c.is_ascii() { Some(c) } else { ascii_digit(c) }).collect::<Option<_>>()?;
    if !underscores_right(&word) {
        return None;
    }
    let word = word.replace('_', "");
    let (negative, digits) = match word.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, word.strip_prefix('+').unwrap_or(&word)),
    };
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let held = digits.parse::<i64>().unwrap_or(i64::MAX);
    Some(if negative { -held } else { held })
}

/// `int(text)` of a seed: whole up to 2^64 - 1, the largest there is; None past it.
pub fn seed(text: &str) -> Option<serde_json::Value> {
    let digits = strip(text).replace('_', "");
    match int(text)? {
        i64::MAX => digits.trim_start_matches('+').chars().map(|c| ascii_digit(c).unwrap_or(c)).collect::<String>().parse::<u64>().ok().map(serde_json::Value::from),
        held => Some(serde_json::Value::from(held)),
    }
}

/// `os.path.splitext(name)`: (root, extension); a dot that only begins the name is no extension.
pub fn splitext(name: &str) -> (&str, &str) {
    let start = name.rfind(['/', '\\']).map_or(0, |at| at + 1);
    let base = &name[start..];
    let leading = base.len() - base.trim_start_matches('.').len();
    match base[leading..].rfind('.') {
        Some(at) => name.split_at(start + leading + at),
        None => (name, ""),
    }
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
    write_json(value, true, b"  ")
}

/// `json.dumps(value, ensure_ascii=False, indent=1)`.
pub fn dumps_indent_one(value: &Value) -> String {
    write_json(value, true, b" ")
}

/// `json.dumps(value, ensure_ascii=False)`: on one line, ", " and ": " between, floats as
/// Python writes them (`1e-07`).
pub fn dumps_line(value: &Value) -> String {
    write_json(value, false, b"")
}

/// JSON as Python's json module writes it, without escaping what is not ASCII: with an indent
/// of 2 (",\n" between) or on one line (", " between); ": " after a key; floats by repr.
struct PyFormatter {
    indented: bool,
    /// What one level of the indent is.
    step: &'static [u8],
    level: usize,
    has_value: bool,
}

impl PyFormatter {
    fn next<W: ?Sized + std::io::Write>(&self, writer: &mut W, first: bool) -> std::io::Result<()> {
        if !self.indented {
            return if first { Ok(()) } else { writer.write_all(b", ") };
        }
        writer.write_all(if first { b"\n" } else { b",\n" })?;
        (0..self.level).try_for_each(|_| writer.write_all(self.step))
    }

    fn close<W: ?Sized + std::io::Write>(&mut self, writer: &mut W, mark: &[u8]) -> std::io::Result<()> {
        self.level -= 1;
        if self.indented && self.has_value {
            writer.write_all(b"\n")?;
            (0..self.level).try_for_each(|_| writer.write_all(self.step))?;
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

fn write_json(value: &Value, indented: bool, step: &'static [u8]) -> String {
    let mut out = Vec::new();
    let mut writer = serde_json::Serializer::with_formatter(&mut out, PyFormatter { indented, step, level: 0, has_value: false });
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

/// What is answered when a file of the data folder could not be written.
pub fn not_saved() -> (u16, Value) {
    (500, serde_json::json!({"error": "That could not be saved. Check that the disk has room."}))
}

/// Why something given to keep (a layout, a recipe) is not kept.
#[derive(Debug)]
pub enum Unkept {
    /// What was sent is no such thing.
    NotOne,
    /// Its file could not be written.
    NotSaved,
}

impl Unkept {
    pub fn answer(&self, not_one: &str) -> (u16, Value) {
        match self {
            Unkept::NotOne => (400, serde_json::json!({"error": not_one})),
            Unkept::NotSaved => not_saved(),
        }
    }
}

/// What is answered when a file that is there could not be deleted.
pub fn not_deleted() -> (u16, Value) {
    (409, serde_json::json!({"error": "Nothing could be deleted: another program is using the files, or the folder is read-only."}))
}

/// A JSON file of the data folder that is written anew whole: what it holds, None where it is not
/// there. One another program holds for a moment is asked for again, for up to 2 s, and is then an
/// error: who changes the file writes nothing then, or all that was in it would be gone. One that is
/// damaged is kept beside as `<name>.damaged` (shared.read_kept does the same) before it is taken as empty: the next write would else take away what a person could still save from it.
/// Without that copy it is an error as well.
pub fn read_kept(path: &std::path::Path) -> std::io::Result<Option<Value>> {
    let end = std::time::Instant::now() + std::time::Duration::from_secs(2);
    let raw = loop {
        match std::fs::read(path) {
            Ok(raw) => break raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) if std::time::Instant::now() >= end => {
                eprintln!("{} cannot be read now: {error}", path.display());
                return Err(error);
            }
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(20)),
        }
    };
    let read = serde_json::from_slice(raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&raw)).ok();
    if read.is_none() && !raw.is_empty() {
        put_aside(path, &raw)?;
    }
    Ok(read)
}

/// `shared.put_aside`: a copy of a file that cannot be used beside it, as `<name>.damaged`, `.damaged-2`
/// and so on: those of earlier damages stay, and the same bytes are kept once. The name of the copy.
pub fn put_aside(path: &std::path::Path, raw: &[u8]) -> std::io::Result<String> {
    for number in 1..100 {
        let mut beside = path.as_os_str().to_owned();
        beside.push(if number == 1 { ".damaged".to_string() } else { format!(".damaged-{number}") });
        let beside = std::path::PathBuf::from(beside);
        let name = beside.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if beside.is_file() {
            if std::fs::read(&beside)? == raw {
                return Ok(name);
            }
        } else if !beside.exists() {
            eprintln!("{} is damaged; it is kept beside as {}", path.display(), beside.display());
            return std::fs::write(&beside, raw).map(|_| name).inspect_err(|_| {
                let _ = std::fs::remove_file(&beside); // half of a copy is none
            });
        }
    }
    Err(std::io::Error::other("there is no room for a copy of the damaged file"))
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
    // On the disk before it takes the old one's place: at a power cut the name would else stand for an
    // empty file, and the old one be gone too.
    let mut fresh = std::fs::File::create(&temp)?;
    std::io::Write::write_all(&mut fresh, text.as_bytes())?;
    fresh.sync_all()?;
    drop(fresh);
    // On Windows a file someone has open without letting it be deleted (the engine reading it
    // with Python's open()) cannot be replaced for that moment: try again, for up to 2 s.
    let mut tries = 0;
    loop {
        match std::fs::rename(&temp, path) {
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied && tries < 100 => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            done => return done,
        }
    }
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

/// `str.isprintable()` of one character (Unicode 15.0, Python 3.12's): not a control, format,
/// surrogate, private-use or unassigned character, nor a separator other than the space.
fn printable(c: char) -> bool {
    use unicode_general_category::{get_general_category, GeneralCategory as G};
    c == ' '
        || !matches!(
            get_general_category(c),
            G::Control | G::Format | G::Surrogate | G::PrivateUse | G::Unassigned | G::LineSeparator | G::ParagraphSeparator | G::SpaceSeparator
        )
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
            c if !printable(c) => out.push_str(&match c as u32 {
                code @ 0..=0xff => format!("\\x{code:02x}"),
                code @ 0x100..=0xffff => format!("\\u{code:04x}"),
                code => format!("\\U{code:08x}"),
            }),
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

/// `time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(seconds))`: the local time, the seconds
/// floored as Python takes a float.
pub fn local_time_text(seconds: f64) -> String {
    use chrono::TimeZone;
    let whole = seconds.floor() as i64;
    match chrono::Local.timestamp_opt(whole, 0) {
        chrono::LocalResult::Single(when) | chrono::LocalResult::Ambiguous(when, _) => when.format("%Y-%m-%dT%H:%M:%S").to_string(),
        chrono::LocalResult::None => String::new(),
    }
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
    /// A file held open as Python opens it (no sharing of delete) is replaced once let go; one
    /// held for longer than the tries gives the error.
    #[cfg(windows)]
    #[test]
    fn a_held_file_is_replaced_once_let_go() {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        const FILE_SHARE_WRITE: u32 = 2;
        let folder = std::env::temp_dir().join(format!("nyxd-py-held-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("held.json");
        std::fs::write(&path, "old").unwrap();
        let open = || std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE).open(&path).unwrap();
        let held = open();
        let letting = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            drop(held);
        });
        write_whole(&path, "new\n").unwrap();
        letting.join().unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new\r\n");
        let held = open();
        let refused = write_whole(&path, "newer");
        drop(held);
        assert_eq!(refused.map_err(|error| error.kind()), Err(std::io::ErrorKind::PermissionDenied));
        std::fs::remove_dir_all(&folder).unwrap();
    }

    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_and_names_read_as_python_reads_them() {
        assert_eq!(float("1_0"), Some(10.0));
        assert_eq!(float("_1"), None);
        assert_eq!(float("1__0"), None);
        assert_eq!(float("-Infinity"), Some(f64::NEG_INFINITY));
        assert_eq!(float("0x10"), None);
        assert_eq!(float("\u{661}\u{FF15}"), Some(15.0));
        assert_eq!(float("1\u{e9}"), None);
        assert_eq!(int(" +1_2 "), Some(12));
        assert_eq!(int("-3"), Some(-3));
        assert_eq!(int("\u{663}"), Some(3));
        assert_eq!(int("99999999999999999999999"), Some(i64::MAX));
        assert_eq!(int("-99999999999999999999999"), Some(-i64::MAX));
        for bad in ["", " ", "5.0", "1e3", "0x1", "--1", "+", "1_", "_1", "1 2"] {
            assert_eq!(int(bad), None, "{bad}");
        }
        assert_eq!(splitext("a/b.c.WebP"), ("a/b.c", ".WebP"));
        assert_eq!(splitext(".webp"), (".webp", ""));
        assert_eq!(splitext("..x.png"), ("..x", ".png"));
        assert_eq!(splitext("dir.d\\name"), ("dir.d\\name", ""));
    }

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

#[cfg(test)]
mod printable_tests {
    use serde_json::json;

    #[test]
    fn repr_escapes_what_python_does_not_print() {
        // Held to Python 3.12 (Unicode 15.0) over every code point once; these are its kinds.
        assert_eq!(super::repr(&json!(["\u{3000}\u{200b}\u{85}"])), "['\\u3000\\u200b\\x85']");
        assert_eq!(super::repr(&json!("a b\u{a0}\u{e000}\u{2028}\u{10ffff}\u{1f600}é\u{378}")), "'a b\\xa0\\ue000\\u2028\\U0010ffff\u{1f600}é\\u0378'");
        assert_eq!(super::repr(&json!("it's")), "\"it's\"");
    }
}

/// The ASCII digit of a decimal digit (Unicode category Nd, what Python's \\d and int() take):
/// Nd characters come in runs of ten, 0 to 9, so its value is how far into its run it is.
pub fn decimal_value(digit: char) -> char {
    use unicode_general_category::{get_general_category, GeneralCategory};
    let mut back = 0u32;
    let mut at = digit as u32;
    while let Some(before) = at.checked_sub(1).and_then(char::from_u32) {
        if get_general_category(before) != GeneralCategory::DecimalNumber {
            break;
        }
        back += 1;
        at -= 1;
    }
    char::from_digit(back % 10, 10).unwrap_or('0')
}

/// `int()` of decimal digits as a JSON number: past u64 an f64 (a known difference: the engine
/// writes the whole integer).
pub fn int_of_digits(digits: &str) -> Option<serde_json::Value> {
    let ascii: String = digits.chars().map(decimal_value).collect();
    match ascii.parse::<u64>() {
        Ok(number) => Some(serde_json::json!(number)),
        Err(_) => ascii.parse::<f64>().ok().map(|number| serde_json::json!(number)),
    }
}
