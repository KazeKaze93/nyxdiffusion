//! A report of a problem, for an issue on GitHub: the app's version, the system, the graphics
//! card, the own Python, the engine's state and its last lines, with the user's name taken out
//! of paths. The page adds what the user says happened; the user sends it themselves, signed in
//! to GitHub, so the app holds no token.

use std::path::Path;
use std::process::{Command, Stdio};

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

/// The user's name out of paths: their home folder becomes `~`, and their name as a folder of
/// any other path `<user>` (only between slashes, so a word that is also their name stays).
pub fn hide_user(text: &str) -> String {
    let mut text = text.to_string();
    for variable in ["USERPROFILE", "HOME"] {
        if let Ok(home) = std::env::var(variable) {
            if home.len() > 3 {
                text = text.replace(&home, "~").replace(&home.replace('\\', "/"), "~");
            }
        }
    }
    for variable in ["USERNAME", "USER"] {
        if let Ok(name) = std::env::var(variable) {
            if name.len() > 2 {
                for slash in ["\\", "/"] {
                    text = text.replace(&format!("{slash}{name}{slash}"), &format!("{slash}<user>{slash}"));
                }
            }
        }
    }
    text
}

/// Keys and tokens out of a text: a word that begins as one does, and what stands after a name of
/// one (`token=…`, `Authorization: Bearer …`).
pub fn hide_keys(text: &str) -> String {
    const BEGIN: [&str; 6] = ["hf_", "ghp_", "gho_", "github_pat_", "sk-", "eyJ"];
    const NAMES: [&str; 8] = ["token=", "key=", "api_key=", "apikey=", "secret=", "password=", "bearer ", "token: "];
    let part = |c: char| c.is_ascii_alphanumeric() || "_-.~+/=".contains(c);
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(next) = text[at..].chars().next() {
        let rest = &text[at..];
        let fresh = !out.chars().next_back().is_some_and(|c| c.is_ascii_alphanumeric());
        let named = NAMES.iter().find(|name| rest.get(..name.len()).is_some_and(|head| head.eq_ignore_ascii_case(name)));
        let word = |from: &str| from.chars().take_while(|c| part(*c)).map(char::len_utf8).sum::<usize>();
        if let Some(name) = named {
            let long = word(&rest[name.len()..]);
            if long >= 8 {
                out.push_str(&rest[..name.len()]);
                out.push_str("<hidden>");
                at += name.len() + long;
                continue;
            }
        } else if fresh && BEGIN.iter().any(|begin| rest.starts_with(begin)) {
            let long = word(rest);
            if long >= 20 {
                out.push_str("<hidden>");
                at += long;
                continue;
            }
        }
        out.push(next);
        at += next.len_utf8();
    }
    out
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
}
