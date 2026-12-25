//! What the data folder and the models take on the disk, and how many batches keep their drafts
//! (Settings, Storage): GET /storage, POST /storage/keep {"batches"}, POST /storage/clear and
//! POST /storage/open {"id"}.
//!
//! The rule stands in storage.json of the data folder, read by the engine too (library.kept_sheets):
//! {"batches": 12}; 0 keeps every draft. No file: the usual number. One that cannot be read keeps
//! everything, so that no draft is lost to a broken file. The newest KEEP_SHEETS are always whole:
//! Results show them.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::library::{Library, Trouble, KEEP_SHEETS};
use crate::{kits, models, py};

pub const FILE: &str = "storage.json";
/// The numbers the page offers; 0 is all.
pub const CHOICES: [usize; 4] = [KEEP_SHEETS, 50, 200, 0];
const MOST: usize = 100_000;
/// What stands in cache/ and is fetched or made again when it is wanted.
const CACHES: [&str; 1] = ["font-samples"];

/// How many of the newest batches keep all their drafts; None: every one.
pub fn kept_sheets(data: &Path) -> Option<usize> {
    let raw = match std::fs::read(data.join(FILE)) {
        Ok(raw) => raw,
        Err(why) if why.kind() == std::io::ErrorKind::NotFound => return Some(KEEP_SHEETS),
        Err(_) => return None,
    };
    let said = serde_json::from_slice::<Value>(&raw).ok().and_then(|rule| rule.get("batches").and_then(Value::as_u64));
    match said {
        None | Some(0) => None,
        Some(number) => Some((number as usize).clamp(KEEP_SHEETS, MOST)),
    }
}

/// The rule as the page is told it: 0 for all.
pub fn kept_number(data: &Path) -> usize {
    kept_sheets(data).unwrap_or(0)
}

/// POST /storage/keep {"batches": 50}.
pub fn answer_keep(data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    let Some(number) = body.get("batches").and_then(Value::as_u64).map(|number| number as usize).filter(|number| *number == 0 || (KEEP_SHEETS..=MOST).contains(number)) else {
        return (400, json!({"error": format!("Keep all the batches, or at least {KEEP_SHEETS}.")}));
    };
    match py::write_whole(&data.join(FILE), &py::dumps(&json!({"batches": number}))) {
        Ok(()) => (200, json!({"keep": number})),
        Err(_) => (500, json!({"error": "That could not be saved. Check that the disk has room."})),
    }
}

/// The files and bytes under a folder, links not followed.
fn weigh(folder: &Path) -> (u64, u64) {
    let (mut files, mut bytes) = (0, 0);
    let mut left = vec![folder.to_path_buf()];
    while let Some(here) = left.pop() {
        for entry in std::fs::read_dir(&here).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                left.push(entry.path());
            } else if kind.is_file() {
                files += 1;
                bytes += entry.metadata().map(|about| about.len()).unwrap_or(0);
            }
        }
    }
    (files, bytes)
}

/// What the library's own folder holds: pictures with their thumbnails, films, sounds, models.
/// A file beside a picture (a film's .mp4) is counted as what it is, its cover as a picture.
fn made(data: &Path) -> [(&'static str, u64, u64); 4] {
    let mut all = [("pictures", 0, 0), ("films", 0, 0), ("sounds", 0, 0), ("meshes", 0, 0)];
    for entry in std::fs::read_dir(data.join("images")).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        let at = match name.rsplit('.').next().unwrap_or("") {
            "mp4" | "webm" | "gif" => 1,
            "flac" | "wav" | "mp3" => 2,
            "glb" => 3,
            _ => 0,
        };
        let Ok(about) = entry.metadata() else { continue };
        all[at].2 += about.len();
        // A thumbnail is no picture of its own.
        if at > 0 || name.ends_with(".png") {
            all[at].1 += 1;
        }
    }
    all
}

fn model_kinds(facts: &Value) -> Vec<Value> {
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut counted = |id: &str, paths: Vec<PathBuf>, folder: String| {
        let (mut files, mut bytes) = (0u64, 0u64);
        for path in paths {
            let Ok(about) = std::fs::metadata(&path) else { continue };
            if seen.insert(models::realpath(&path).unwrap_or(path)) {
                files += 1;
                bytes += about.len();
            }
        }
        json!({"id": id, "files": files, "bytes": bytes, "folder": folder})
    };
    let mut found = Vec::new();
    for kind in models::KINDS {
        let folders = models::folders_of(facts, kind);
        found.push(counted(kind, models::files_under(&folders), folders.first().cloned().unwrap_or_default()));
    }
    let (paths, folder) = kits::installed(facts);
    found.push(counted("tools", paths, folder));
    found
}

/// How much room the disk of a path has left; None where that cannot be told.
pub fn free_space(path: &Path) -> Option<u64> {
    // A folder not made yet stands on the disk of the nearest one that is.
    let there = path.ancestors().find(|one| one.is_dir())?;
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDiskFreeSpaceExW(folder: *const u16, free: *mut u64, total: *mut u64, all_free: *mut u64) -> i32;
        }
        let wide: Vec<u16> = there.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut free = 0u64;
        // SAFETY: `wide` ends with a zero and outlives the call; the two places not wanted are null, as the call allows.
        let told = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
        (told != 0).then_some(free)
    }
    #[cfg(not(windows))]
    {
        let said = std::process::Command::new("df").arg("-Pk").arg(there).output().ok()?;
        let text = String::from_utf8_lossy(&said.stdout).into_owned();
        text.lines().nth(1)?.split_whitespace().nth(3)?.parse::<u64>().ok().map(|kilobytes| kilobytes * 1024)
    }
}

/// GET /storage. `facts`: what the engine said of its folders, None while it is away: then the
/// models are not counted, and "models" says so.
pub fn answer(library: &Library, data: &Path, facts: Option<&Value>) -> Result<Value, Trouble> {
    let of_folder = |id: &str, name: &str| {
        let (files, bytes) = weigh(&data.join(name));
        json!({"id": id, "files": files, "bytes": bytes, "folder": data.join(name).to_string_lossy()})
    };
    let mut parts: Vec<Value> = made(data).iter()
        .map(|(id, files, bytes)| json!({"id": id, "files": files, "bytes": bytes, "folder": data.join("images").to_string_lossy()}))
        .collect();
    parts.push(of_folder("references", "references"));
    parts.push(of_folder("previews", "card_pictures"));
    parts.push(of_folder("fonts", "fonts"));
    parts.push(of_folder("backups", "backups"));
    parts.push(of_folder("cache", "cache"));
    if let Some(facts) = facts {
        parts.extend(model_kinds(facts));
    }
    // What each choice would take now: the drafts that are older and that nobody picked.
    let choices = library.outside(&CHOICES)?.into_iter().zip(CHOICES)
        .map(|((drafts, bytes), batches)| json!({"batches": batches, "drafts": drafts, "bytes": bytes}))
        .collect::<Vec<_>>();
    Ok(json!({"parts": parts, "models": facts.is_some(), "free": free_space(data), "keep": kept_number(data), "choices": choices}))
}

/// POST /storage/clear: what is fetched or made again by itself; nothing the user made or keeps.
pub fn answer_clear(data: &Path) -> (u16, Value) {
    let before = weigh(&data.join("cache")).1;
    for name in CACHES {
        let _ = std::fs::remove_dir_all(data.join("cache").join(name));
    }
    let left = weigh(&data.join("cache")).1;
    (200, json!({"freed": before.saturating_sub(left)}))
}

/// The folder of a part, for POST /storage/open {"id"}: one of those listed, never a path given.
pub fn folder_of(data: &Path, facts: Option<&Value>, id: &str) -> Option<PathBuf> {
    match id {
        "pictures" | "films" | "sounds" | "meshes" => Some(data.join("images")),
        "previews" => Some(data.join("card_pictures")),
        "references" | "fonts" | "backups" | "cache" => Some(data.join(id)),
        "tools" => facts.map(|facts| PathBuf::from(kits::installed(facts).1)).filter(|folder| !folder.as_os_str().is_empty()),
        // Of the video and the sound models: no part of the list, only a place to put one.
        "diffusion_models" => facts.and_then(|facts| facts["kitFolders"][id][0].as_str()).filter(|folder| !folder.is_empty()).map(PathBuf::from),
        kind if models::KINDS.contains(&kind) => facts.and_then(|facts| models::folders_of(facts, kind).first().map(PathBuf::from)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("nyxd-storage-{name}-{}", crate::new_id()));
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn the_folder_of_the_video_models_is_opened_by_its_name() {
        let facts = json!({"kitFolders": {"diffusion_models": ["D:/models/diffusion_models", "D:/other"]}});
        let data = Path::new("data");
        assert_eq!(folder_of(data, Some(&facts), "diffusion_models"), Some(PathBuf::from("D:/models/diffusion_models")));
        assert_eq!(folder_of(data, Some(&json!({})), "diffusion_models"), None);
        assert_eq!(folder_of(data, Some(&facts), "../x"), None);
    }

    #[test]
    fn the_rule_of_keeping() {
        let data = folder("rule");
        assert_eq!(kept_sheets(&data), Some(KEEP_SHEETS), "no file");
        for (text, wanted) in [("{\"batches\": 50}", Some(50)), ("{\"batches\": 0}", None), ("{\"batches\": 1}", Some(KEEP_SHEETS)),
                               // A broken file deletes nothing.
                               ("", None), ("{", None), ("[]", None), ("{\"batches\": \"50\"}", None), ("{\"batches\": -5}", None)] {
            std::fs::write(data.join(FILE), text).unwrap();
            assert_eq!(kept_sheets(&data), wanted, "{text}");
        }
        let ask = |value: Value| answer_keep(&data, json!({"batches": value}).as_object().unwrap());
        assert_eq!(ask(json!(200)).0, 200);
        assert_eq!(kept_number(&data), 200);
        for wrong in [json!(1), json!(-1), json!("50"), json!(null), json!(12.5)] {
            assert_eq!(ask(wrong.clone()).0, 400, "{wrong}");
        }
        assert_eq!(kept_number(&data), 200, "a refused number changes nothing");
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn clearing_takes_the_cache_and_nothing_else() {
        let data = folder("clear");
        for name in ["cache/font-samples/a.woff2", "cache/other/b.bin", "images/c.png", "card_pictures/d.jpg", "fonts/e.ttf"] {
            std::fs::create_dir_all(data.join(name).parent().unwrap()).unwrap();
            std::fs::write(data.join(name), b"12345").unwrap();
        }
        assert_eq!(answer_clear(&data), (200, json!({"freed": 5})));
        assert!(!data.join("cache/font-samples").exists());
        for name in ["cache/other/b.bin", "images/c.png", "card_pictures/d.jpg", "fonts/e.ttf"] {
            assert!(data.join(name).is_file(), "{name}");
        }
        assert_eq!(answer_clear(&data).1, json!({"freed": 0}));
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn the_disk_says_its_room_also_for_a_folder_not_made() {
        let data = folder("room");
        assert!(free_space(&data).is_some_and(|free| free > 0));
        assert!(free_space(&data.join("not").join("made")).is_some());
        std::fs::remove_dir_all(&data).unwrap();
    }
}
