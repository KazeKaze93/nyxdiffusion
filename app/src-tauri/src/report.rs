//! A report of a problem, for an issue on GitHub: the app's version, the system, the graphics
//! card, the own Python, the engine's state and its last lines, with the user's name taken out
//! of paths. The page adds what the user says happened; the user sends it themselves, signed in
//! to GitHub, so the app holds no token.

use std::path::Path;
use std::process::{Command, Stdio};

use regex::{Captures, Regex};

use crate::engine::Status;
use crate::places::Places;

pub const ISSUES: &str = "https://github.com/KazeKaze93/nyxdiffusion/issues/new";
/// How long the body put into the issue's address may be, encoded: GitHub refuses an address of
/// over 8 KB. A letter that is not Latin takes six characters there or more. A longer report is
/// put on the clipboard whole.
pub const MOST_IN_ADDRESS: usize = 6600;
/// The same of the title.
const MOST_IN_TITLE: usize = 900;
const CUT: &str = "\n\n*The report was too long for the address: the whole of it is on the clipboard, paste it below.*\n";
const ENGINE_LINES: usize = 150;
const SHELL_LINES: usize = 40;

fn quiet(command: &mut Command) -> Option<String> {
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command.output().ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn system() -> String {
    #[cfg(windows)]
    let name = quiet(Command::new("cmd").args(["/c", "ver"]));
    #[cfg(not(windows))]
    let name = std::fs::read_to_string("/etc/os-release").ok().and_then(|text| {
        text.lines()
            .find_map(|line| line.strip_prefix("PRETTY_NAME=").map(|name| name.trim_matches('"').to_string()))
    });
    format!("{} ({})", name.unwrap_or_else(|| std::env::consts::OS.to_string()), std::env::consts::ARCH)
}

fn graphics() -> String {
    quiet(Command::new("nvidia-smi").args(["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader"]))
        .filter(|text| !text.is_empty())
        .or_else(|| {
            let cards: Vec<String> = crate::gpu::cards().iter().map(crate::gpu::Card::said).collect();
            (!cards.is_empty()).then(|| format!("{} (nvidia-smi did not answer)", cards.join("; ")))
        })
        .unwrap_or_else(|| "no graphics card found (nvidia-smi did not answer)".into())
}

/// What stands between two folders in a text: a slash of either kind, twice as Python and JSON
/// write one, or as an address has it.
const SLASH: &str = r"(?:[\\/]|%5C|%2F)+";

/// The places `pattern` is found at, each put as `put(before, found, after)` says; None leaves it.
fn change(text: &str, pattern: &str, put: impl Fn(Option<char>, &Captures, &str) -> Option<String>) -> String {
    let pattern = Regex::new(&format!("(?i){pattern}")).expect("a valid pattern");
    let (mut out, mut kept, mut at) = (String::with_capacity(text.len()), 0, 0);
    while let Some(found) = pattern.captures_at(text, at) {
        let whole = found.get(0).expect("the whole match");
        if let Some(new) = put(text[..whole.start()].chars().next_back(), &found, &text[whole.end()..]) {
            out.push_str(&text[kept..whole.start()]);
            out.push_str(&new);
            (kept, at) = (whole.end(), whole.end());
        } else {
            at = whole.start() + text[whole.start()..].chars().next().map_or(1, char::len_utf8);
        }
    }
    out + &text[kept..]
}

/// Whether the name of a folder ends where `after` begins.
fn name_ends(after: &str) -> bool {
    let mut letters = after.chars();
    match letters.next() {
        None => true,
        Some('.') => letters.next().is_none_or(char::is_whitespace),
        Some('%') => ["%5c", "%2f", "%22"].iter().any(|one| after.get(..3).is_some_and(|head| head.eq_ignore_ascii_case(one))),
        Some(one) => !(one.is_alphanumeric() || "_-~+@$!".contains(one)),
    }
}

/// A name as paths may write it: as it is, as in an address, and the short name of Windows.
fn written(name: &str) -> String {
    let encoded = |text: String| text.bytes().map(|byte| format!("%{byte:02X}")).collect::<String>();
    let whole: String = name
        .chars()
        .map(|one| match one {
            ' ' => "(?: |%20)".to_string(),
            one if one.is_ascii() => regex::escape(&one.to_string()),
            one => format!("(?:{one}|{}|{})", encoded(one.to_lowercase().collect()), encoded(one.to_uppercase().collect())),
        })
        .collect();
    let short: String = name.chars().filter(|one| !" .".contains(*one)).take(6).collect();
    if name.chars().count() > 8 || name.contains(' ') { format!("(?:{whole}|{}~[0-9])", regex::escape(&short)) } else { whole }
}

/// The user's name out of paths: their home folder becomes `~`, and their name as a folder of any
/// other path `<user>`. Only as a whole folder's name: a word that is also their name stays.
pub fn hide_user(text: &str) -> String {
    let of = |names: [&str; 2]| names.iter().filter_map(|name| std::env::var(name).ok()).collect::<Vec<_>>();
    without_names(text, &of(["USERPROFILE", "HOME"]), &of(["USERNAME", "USER"]))
}

fn without_names(text: &str, homes: &[String], names: &[String]) -> String {
    let mut text = text.to_string();
    let mut names = names.to_vec();
    for home in homes.iter().filter(|home| home.len() > 3) {
        let parts: Vec<&str> = home.split(['\\', '/']).filter(|part| !part.is_empty()).collect();
        let root = if home.starts_with(['\\', '/']) { SLASH } else { "" };
        let pattern = root.to_string() + &parts.iter().map(|part| written(part)).collect::<Vec<_>>().join(SLASH);
        text = change(&text, &pattern, |before, _, after| (!before.is_some_and(char::is_alphanumeric) && name_ends(after)).then(|| "~".into()));
        names.extend(parts.last().map(|part| part.to_string()));
    }
    // The folder of any user: an account and its folder may have two names.
    text = change(&text, &format!(r#"([A-Z]:{SLASH}Users{SLASH}|/(?:Users|home)/)([^\\/"'<>|:*?\r\n]+)"#), |before, found, after| {
        // `/home/` begins a path: in the middle of one it is a folder like another.
        if found[1].starts_with('/') && before.is_some_and(char::is_alphanumeric) {
            return None;
        }
        let lower = found[2].to_ascii_lowercase();
        let cut = ["%5c", "%2f"].iter().filter_map(|one| lower.find(one)).min();
        let whole = cut.is_none() && after.starts_with(['\\', '/', '"', '\'']) && !found[2].ends_with(' ');
        let end = cut.unwrap_or(if whole { found[2].len() } else { found[2].find(char::is_whitespace).unwrap_or(found[2].len()) });
        let name = if whole { &found[2] } else { found[2][..end].trim_end_matches(['.', ',', ';', ')', ']']) };
        let everyones = ["public", "default", "all users", "default user"].contains(&name.to_lowercase().as_str());
        (!everyones && !name.is_empty()).then(|| format!("{}<user>{}", &found[1], &found[2][name.len()..]))
    });
    // OneDrive's folder is named after its person or their work.
    text = change(&text, r#"(OneDrive(?: |%20)-(?: |%20))([^\\/"'<>|:*?,;\r\n]+)"#, |_, found, _| {
        let lower = found[2].to_ascii_lowercase();
        let end = ["%5c", "%2f"].iter().filter_map(|one| lower.find(one)).min().unwrap_or(found[2].len());
        Some(format!("{}<user>{}", &found[1], &found[2][end..]))
    });
    for name in names.iter().filter(|name| name.len() > 2) {
        text = change(&text, &format!("({SLASH}){}", written(name)), |_, found, after| name_ends(after).then(|| format!("{}<user>", &found[1])));
    }
    text
}

/// Keys and tokens out of a text: a word that begins as one does, what stands after a name of one
/// (`token=…`, `"key": "…"`, `Authorization: Bearer …`), and what an address asks for.
pub fn hide_keys(text: &str) -> String {
    const HIDDEN: &str = "<hidden>";
    const NAME: &str = r#"((?:[A-Z0-9]+[_-])*(?:api|access|secret|auth|refresh|private|client)?(?:token|key|secret|signature|password|passwd|credential|authorization))(\\*["']?\s*[=:]\s*)"#;
    // `hotkey=` is no key; `%22hf_…` begins after a quotation mark.
    let fresh = |before: Option<char>| !before.is_some_and(char::is_alphanumeric);
    let text = change(text, r#"(https?://[^\s"'<>?#]+)\?[^\s"'<>]+"#, |_, found, _| {
        let host = found[1].split("://").nth(1).unwrap_or("").to_ascii_lowercase();
        let own = ["127.0.0.1", "localhost"].iter().any(|own| host.starts_with(own));
        (!own).then(|| format!("{}?{HIDDEN}", &found[1]))
    });
    let text = change(&text, r"(%[0-9A-F]{2})?((?-i:hf_|ghp_|gho_|github_pat_|sk-|eyJ)[A-Z0-9_\-.~+/=]{17,})", |before, found, _| {
        (found.get(1).is_some() || fresh(before)).then(|| format!("{}{HIDDEN}", found.get(1).map_or("", |one| one.as_str())))
    });
    let text = change(&text, r#"(bearer\s+|authorization["':\s]+basic\s+)[A-Z0-9_\-.~+/=]{8,}"#, |before, found, _| fresh(before).then(|| format!("{}{HIDDEN}", &found[1])));
    // In quotes the whole of it, else to the end of the word.
    let text = change(&text, &format!(r#"{NAME}(\\*["'])([^"'\\\r\n]+)"#), |before, found, _| {
        (fresh(before) && is_secret(&found[1], &found[2], &found[4])).then(|| format!("{}{}{}{HIDDEN}", &found[1], &found[2], &found[3]))
    });
    change(&text, &format!(r#"{NAME}([^\s"'\\&,;<>()\[\]{{}}]+)"#), |before, found, _| {
        (fresh(before) && is_secret(&found[1], &found[2], &found[3])).then(|| format!("{}{}{HIDDEN}", &found[1], &found[2]))
    })
}

/// Whether what stands after a name is to be hidden. `key` alone is also what the engine calls a
/// part of a model (`key: blocks.0.attn…`): there only what looks like a key goes.
fn is_secret(name: &str, between: &str, value: &str) -> bool {
    let name = name.to_ascii_lowercase();
    if name.ends_with("password") || name.ends_with("passwd") {
        return value.len() >= 4;
    }
    let of_a_site = ["api", "access", "secret", "auth", "private", "civitai"].iter().any(|one| name.contains(one));
    if name.ends_with("key") && !of_a_site && !between.contains('=') {
        return value.split(|one: char| !one.is_ascii_alphanumeric()).any(|run| {
            run.len() >= 16 && run.bytes().any(|one| one.is_ascii_digit()) && run.bytes().any(|one| one.is_ascii_alphabetic())
        });
    }
    value.len() >= 8
}

fn tail(path: &Path, count: usize) -> Vec<String> {
    let text = std::fs::read(path).map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(count)..].iter().map(|line| line.to_string()).collect()
}

/// The report, without what happened: the page puts that first.
pub fn make(version: &str, places: &Places, status: &Status, engine_lines: &[String]) -> String {
    let (settings, _) = crate::settings::load(&places.settings).unwrap_or_default().migrated();
    let python = crate::python::OwnPython::new(&places.engine);
    let processor = settings.on_processor(crate::python::has_nvidia());
    let python_state = match places.python_lock(processor) {
        Some(lock) if python.is_ready(&lock) => "installed, at the app's lock",
        Some(_) if python.python().is_file() => "installed at another lock, or not finished",
        Some(_) => "not installed",
        None => "the app has no lock (a build without it)",
    };
    let engine_lines = &engine_lines[engine_lines.len().saturating_sub(ENGINE_LINES)..];
    let text = format!(
        "### The app\n\
         - NyxDiffusion {version}\n\
         - System: {system}\n\
         - Graphics card: {graphics}\n\
         - Runs on: {device}\n\
         - Own Python {python_version}: {python_state}\n\
         - Models: {layout}\n\
         - Engine: {phase:?}{message}\n\n\
         ### The engine's last lines\n\
         ```\n{engine}\n```\n\n\
         ### The shell's last lines\n\
         ```\n{shell}\n```\n",
        system = system(),
        graphics = graphics(),
        device = if processor { "the processor" } else { "the graphics card" },
        python_version = crate::python::PYTHON_VERSION,
        layout = if settings.models.layout.is_empty() { "not chosen yet".to_string() } else { format!("{} layout", settings.models.layout) },
        phase = status.phase,
        message = if status.message.is_empty() { String::new() } else { format!(": {}", status.message) },
        engine = if engine_lines.is_empty() { "(none)".to_string() } else { engine_lines.join("\n") },
        shell = tail(&places.logs.join("shell.log"), SHELL_LINES).join("\n"),
    );
    hide_keys(&hide_user(&nyxd_server::proxy::without_password(&text)))
}

fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 3);
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Whether a report goes into an issue's address whole.
pub fn fits(body: &str) -> bool {
    encode(body).len() <= MOST_IN_ADDRESS
}

/// The beginning of a text that takes at most `most` characters encoded.
fn beginning(text: &str, most: usize) -> &str {
    let mut taken = 0;
    for (at, letter) in text.char_indices() {
        taken += encode(letter.encode_utf8(&mut [0; 4])).len();
        if taken > most {
            return &text[..at];
        }
    }
    text
}

/// The address of a new issue with its title and body. A body longer than MOST_IN_ADDRESS is
/// cut at a line, with a note that the whole report is on the clipboard.
pub fn issue_address(title: &str, body: &str) -> String {
    let body = if fits(body) {
        body.to_string()
    } else {
        // Room for the note and for the end of a code block.
        let mut cut = beginning(body, MOST_IN_ADDRESS - encode(CUT).len() - 12).to_string();
        if let Some(at) = cut.rfind('\n') {
            cut.truncate(at);
        }
        // An open code block is closed so the note is not shown as part of it.
        if cut.matches("```").count() % 2 == 1 {
            cut += "\n```";
        }
        format!("{cut}{CUT}")
    };
    format!("{ISSUES}?labels=bug&title={}&body={}", encode(beginning(title, MOST_IN_TITLE)), encode(&body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_issue_address_is_encoded_and_cut() {
        let address = issue_address("It stopped & failed", "a b\n```\nline\n```");
        assert!(address.starts_with(ISSUES));
        assert!(address.contains("title=It%20stopped%20%26%20failed"));
        assert!(address.contains("body=a%20b%0A%60%60%60"));
        let long = format!("start\n```\n{}```\n", "x\n".repeat(MOST_IN_ADDRESS));
        let address = issue_address("t", &long);
        assert!(address.len() < 8000);
        assert!(address.contains("on%20the%20clipboard"));
        assert_eq!(address.matches("%60%60%60").count() % 2, 0, "the code block is closed");
    }

    #[test]
    fn shell_006_a_report_in_russian_fits_the_address_github_takes() {
        let body = "Что случилось: картинка не получилась.\n".repeat(60);
        assert!(body.chars().count() < 5000 && !fits(&body), "two bytes a letter, six characters encoded");
        let address = issue_address(&"Не работает ".repeat(40), &body);
        assert!(address.len() < 8000, "{}", address.len());
        assert!(address.contains("on%20the%20clipboard"));
        assert!(fits("коротко") && issue_address("t", "коротко").ends_with(&encode("коротко")));
    }

    #[test]
    fn keys_are_taken_out() {
        let key = "a1B2".repeat(8);
        for (text, wanted) in [
            (format!("GET /x?token={key}&page=2"), "GET /x?token=<hidden>&page=2".to_string()),
            (format!("Authorization: Bearer {key}"), "Authorization: Bearer <hidden>".to_string()),
            (format!("the key hf_{key} was refused"), "the key <hidden> was refused".to_string()),
            ("CLIP token=77, seed=12".to_string(), "CLIP token=77, seed=12".to_string()),
            ("модель hf_x и task-force".to_string(), "модель hf_x и task-force".to_string()),
        ] {
            assert_eq!(hide_keys(&text), wanted);
        }
    }

    #[test]
    fn the_users_name_is_taken_out() {
        let name = std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default();
        if name.len() > 2 {
            let hidden = hide_user(&format!("D:/Data/{name}/models, E:\\{name}\\x and the word {name}"));
            assert_eq!(hidden, format!("D:/Data/<user>/models, E:\\<user>\\x and the word {name}"));
        }
        if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
            assert_eq!(hide_user(&format!("{home}/x")), "~/x");
        }
    }

    const PERSON: &str = "Ivan Petrov";

    fn cleaned(text: &str) -> String {
        without_names(text, &["C:\\Users\\Ivan Petrov".into()], &[PERSON.into()])
    }

    /// [PRIVACY-002] The name stood at the end of a path, in other letters, after a doubled slash.
    #[test]
    fn privacy_002_the_name_is_taken_out_however_a_path_is_written() {
        for (text, wanted) in [
            ("saved to D:\\Work\\Ivan Petrov", "saved to D:\\Work\\<user>"),
            ("saved to D:\\Work\\Ivan Petrov.", "saved to D:\\Work\\<user>."),
            ("no folder 'E:/work/ivan petrov'", "no folder 'E:/work/<user>'"),
            ("D:\\OneDrive - Ivan Petrov\\Models\\a.safetensors", "D:\\OneDrive - <user>\\Models\\a.safetensors"),
            ("C:\\Users\\Ivan Petrov\\OneDrive - Contoso\\a", "~\\OneDrive - <user>\\a"),
            ("c:\\users\\ivan petrov\\x", "~\\x"),
            ("'C:\\\\Users\\\\Ivan Petrov\\\\x.py'", "'~\\\\x.py'"),
            ("c:/Users/Ivan Petrov", "~"),
            ("file:///C:/Users/Ivan%20Petrov/x", "file:///~/x"),
            ("C:\\Users\\IVANPE~1\\AppData\\Local\\Temp", "~\\AppData\\Local\\Temp"),
            ("F:\\Users\\Ivan Petrov\\x", "F:\\Users\\<user>\\x"),
            // A folder that is named otherwise than the account.
            ("'C:\\\\Users\\\\ivanp\\\\a'", "'C:\\\\Users\\\\<user>\\\\a'"),
            ("open C:\\Users\\ivanp and go", "open C:\\Users\\<user> and go"),
            ("File \"/home/ivanp/x.py\", line 3", "File \"/home/<user>/x.py\", line 3"),
            ("C:\\Users\\Public\\x", "C:\\Users\\Public\\x"),
        ] {
            assert_eq!(cleaned(text), wanted, "{text}");
        }
        let russian = |text: &str| without_names(text, &["C:\\Users\\Иван Петров".into()], &["Иван Петров".into()]);
        for (text, wanted) in [
            ("C:\\Users\\Иван Петров\\модели", "~\\модели"),
            ("d:\\работа\\ИВАН ПЕТРОВ", "d:\\работа\\<user>"),
            ("D:/OneDrive - Иван Петров/x", "D:/OneDrive - <user>/x"),
            ("file:///D:/%D0%98%D0%B2%D0%B0%D0%BD%20%D0%9F%D0%B5%D1%82%D1%80%D0%BE%D0%B2/x", "file:///D:/<user>/x"),
            ("Иван Петров сказал", "Иван Петров сказал"),
        ] {
            assert_eq!(russian(text), wanted, "{text}");
        }
    }

    /// [PRIVACY-002] A name that is a usual word takes nothing but folders of that very name.
    #[test]
    fn privacy_002_a_usual_word_as_a_name_leaves_the_text_readable() {
        let test = |text: &str| without_names(text, &["C:\\Users\\test".into()], &["test".into()]);
        for same in ["the test failed: test_a.py, latest, contest", "D:\\tests\\test.py line 3", "D:\\test-data\\x", "D:/models/test_lora.safetensors", "test", "C:\\Users\\tester2"] {
            let wanted = if same.ends_with("tester2") { "C:\\Users\\<user>" } else { same };
            assert_eq!(test(same), wanted);
        }
        assert_eq!(test("C:\\Users\\test\\a and D:\\test\\b: a test"), "~\\a and D:\\<user>\\b: a test");
    }

    /// [PRIVACY-003] Only `key=` and a few other forms were known.
    #[test]
    fn privacy_003_keys_are_taken_out_however_they_are_written() {
        let key = "a1b2c3d4".repeat(4);
        for (text, wanted) in [
            (format!("{{\"key\": \"{key}\", \"id\": 7}}"), "{\"key\": \"<hidden>\", \"id\": 7}".to_string()),
            (format!("{{'token': '{key}'}}"), "{'token': '<hidden>'}".into()),
            (format!("{{\\\"api_key\\\": \\\"{key}\\\"}}"), "{\\\"api_key\\\": \\\"<hidden>\\\"}".into()),
            (format!("api_key: {key}"), "api_key: <hidden>".into()),
            (format!("Key: {key}"), "Key: <hidden>".into()),
            (format!("x-api-key: {key}, next"), "x-api-key: <hidden>, next".into()),
            (format!("X-Amz-Signature={key}&x=1"), "X-Amz-Signature=<hidden>&x=1".into()),
            (format!("bearer {key}"), "bearer <hidden>".into()),
            (format!("'Authorization': 'Bearer {key}'"), "'Authorization': '<hidden>'".into()),
            ("password: \"my own words\"".into(), "password: \"<hidden>\"".into()),
            (format!("\"hf_{key}\""), "\"<hidden>\"".into()),
            (format!("%22hf_{key}%22"), "%22<hidden>%22".into()),
            ("GET https://cdn.example.org/a/b.safetensors?Policy=abc&Key-Pair-Id=K2 403".into(), "GET https://cdn.example.org/a/b.safetensors?<hidden> 403".into()),
            ("http://127.0.0.1:8190/nyxdiffusion/jobs?after=3".into(), "http://127.0.0.1:8190/nyxdiffusion/jobs?after=3".into()),
        ] {
            assert_eq!(hide_keys(&text), wanted);
        }
    }

    /// [PRIVACY-003] What names a part of a model, or only sounds like a key, stays: it tells the fault.
    #[test]
    fn privacy_003_what_is_no_key_stays() {
        for same in [
            "KeyError: 'model.diffusion_model.input_blocks'",
            "unexpected key: model.diffusion_model.input_blocks.0.0.weight",
            "lora key not loaded: lora_unet_down_blocks_0_attentions_0_proj_in.alpha",
            "\"key\": \"lora_te2_text_model_encoder_layers_0_mlp_fc1\"",
            "77 tokens: too long", "hotkey=Ctrl+Shift+Enter", "basic settings", "seed=1234567890123456",
            "https://github.com/KazeKaze93/nyxdiffusion/issues/12",
        ] {
            assert_eq!(hide_keys(same), same);
        }
    }
}
