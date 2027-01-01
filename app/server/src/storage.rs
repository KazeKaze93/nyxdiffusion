//! What the data folder and the models take on the disk, and how many batches keep their drafts
//! (Settings, Storage): GET /storage, POST /storage/keep {"batches"}, POST /storage/delete
//! {"id", "files", "stamp"}, POST /storage/open {"id"} and POST /storage/clear {"parts": {id: files}}.
//!
//! What can be made again (AGAIN) is told apart and cleared together: files of work that was cut
//! off, the small copies of pictures whose picture is there, and the samples of fonts. What it
//! cannot be told of whether it can be made again is not among them.
//!
//! The rule stands in storage.json of the data folder, read by the engine too (library.kept_sheets):
//! {"batches": 12}; 0 keeps every draft. One that cannot be read, or is not there, keeps everything, so that
//! no draft is lost to a lost file. The newest KEEP_SHEETS are always whole: Results show them.
//!
//! A new library keeps every draft. Up to 0.2.0 it was the newest 12 batches, by no file at all: a library of
//! that time gets its rule written down at the first start (`settle`), so that it goes on as it did. The base says which
//! it is: one that this version began or has settled bears MARK as its application_id, and its copies with it.
//!
//! "told" in it: the user has answered the one offer to clear old drafts (`answer_room`).
//!
//! "pinned" beside it is the batch the user pinned in Results (POST /library/pin): its drafts are
//! never thrown away, however old it is.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use md5::Digest;
use serde_json::{json, Map, Value};

use crate::library::{Library, Trouble, KEEP_SHEETS};
use crate::{kits, models, py, recycle, references};

pub const FILE: &str = "storage.json";
/// The numbers the page offers; 0 is all.
pub const CHOICES: [usize; 4] = [KEEP_SHEETS, 50, 200, 0];
const MOST: usize = 100_000;
/// The parts that lie in images/, each with the medium its records have in the library.
const MADE: [(&str, &str); 4] = [("pictures", "picture"), ("films", "film"), ("sounds", "sound"), ("meshes", "mesh")];

/// How many of the newest batches keep all their drafts; None: every one.
pub fn kept_sheets(data: &Path) -> Option<usize> {
    let raw = match std::fs::read(data.join(FILE)) {
        Ok(raw) => raw,
        Err(_) => return None,
    };
    let said = serde_json::from_slice::<Value>(&raw).ok().and_then(|rule| rule.get("batches").and_then(Value::as_u64));
    match said {
        None | Some(0) => None,
        Some(number) => Some((number as usize).clamp(KEEP_SHEETS, MOST)),
    }
}

/// The batch pinned in Results, "" for none.
pub fn pinned(data: &Path) -> String {
    let rule = std::fs::read(data.join(FILE)).ok().and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
    rule.and_then(|rule| rule.get("pinned").and_then(Value::as_str).map(str::to_string)).unwrap_or_default()
}

/// Whether the one offer to clear old drafts was answered.
fn told(data: &Path) -> bool {
    std::fs::read(data.join(FILE)).ok().and_then(|raw| serde_json::from_slice::<Value>(&raw).ok()).is_some_and(|rule| rule["told"] == true)
}

/// application_id of a library whose rule was written down (`settle`); the engine gives it to one it begins
/// (nyxdiffusion/library.py SETTLED).
const MARK: i32 = 0x4e79_7832;

/// At the start of the server, before anything is added: without a rule a library of 0.2.0 or older gets the one it
/// had, one begun since keeps every draft (`page_settings::is_new`, the one mark of that; the number in the base says
/// another thing, that the rule was written once, so that a library copied without it is not taken for an old one).
/// What cannot be told now (the base is damaged, or another program holds it) is left for the next start; until then
/// everything is kept.
pub fn settle(data: &Path) {
    let base = data.join("library.db");
    let bare = matches!(std::fs::metadata(data.join(FILE)), Err(why) if why.kind() == std::io::ErrorKind::NotFound);
    let rule = if crate::page_settings::is_new(data) { 0 } else { KEEP_SHEETS };
    match std::fs::metadata(&base) {
        Err(why) if why.kind() == std::io::ErrorKind::NotFound => {
            if bare {
                let _ = write_rule(data, Some(rule), None);
            }
            return;
        }
        Err(_) => return,
        Ok(_) => {}
    }
    let Ok(db) = rusqlite::Connection::open_with_flags(&base, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE) else { return };
    let _ = db.busy_timeout(std::time::Duration::from_secs(5));
    let Ok(mark) = db.query_row("PRAGMA application_id", [], |row| row.get::<_, i32>(0)) else { return };
    if mark == MARK {
        return;
    }
    if bare && write_rule(data, Some(rule), None).is_err() {
        return;
    }
    let _ = db.execute_batch(&format!("PRAGMA application_id = {MARK}"));
}

/// Change the rule: one at a time, and the other parts of it stay as they were.
fn write_rule(data: &Path, batches: Option<usize>, pin: Option<&str>) -> std::io::Result<()> {
    change_rule(data, batches, pin, false)
}

fn change_rule(data: &Path, batches: Option<usize>, pin: Option<&str>, tell: bool) -> std::io::Result<()> {
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    match std::fs::read(data.join(FILE)) {
        Err(why) if why.kind() != std::io::ErrorKind::NotFound => return Err(why),
        _ => {}
    }
    let mut rule = json!({"batches": batches.unwrap_or_else(|| kept_number(data))});
    let pin = pin.map_or_else(|| pinned(data), str::to_string);
    if !pin.is_empty() {
        rule["pinned"] = Value::String(pin);
    }
    if tell || told(data) {
        rule["told"] = Value::Bool(true);
    }
    py::write_whole(&data.join(FILE), &py::dumps(&rule))
}

/// Pin a batch, or none ("").
pub fn pin(data: &Path, sheet: &str) -> std::io::Result<()> {
    write_rule(data, None, Some(sheet))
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
    match write_rule(data, Some(number), None) {
        Ok(()) => (200, json!({"keep": number})),
        Err(_) => py::not_saved(),
    }
}

/// Less than this of old drafts is not worth a word, however full the disk is.
const WORTH: u64 = 5_000_000_000;

/// Whether old drafts take a noticeable share of the disk: a tenth or more of what would be free without them.
fn noticeable(drafts: u64, free: u64) -> bool {
    drafts >= WORTH && drafts.saturating_mul(10) >= free.saturating_add(drafts)
}

/// GET /storage/room: where every draft is kept, whether those outside the newest KEEP_SHEETS batches take so much of the
/// disk that clearing them is offered. Once: after an answer never again.
pub fn answer_room(library: &Library, data: &Path) -> Result<Value, Trouble> {
    if kept_sheets(data).is_some() || told(data) {
        return Ok(json!({"ask": false}));
    }
    let (drafts, bytes) = library.outside(&[KEEP_SHEETS])?[0];
    Ok(json!({"ask": free_space(data).is_some_and(|free| noticeable(bytes, free)), "drafts": drafts, "bytes": bytes}))
}

/// POST /storage/room/seen: the user closed the offer or went to Storage by it.
pub fn answer_room_seen(data: &Path) -> (u16, Value) {
    match change_rule(data, None, None, true) {
        Ok(()) => (200, json!({"ask": false})),
        Err(_) => py::not_saved(),
    }
}

/// The parts that the program makes again by itself when they are wanted.
const AGAIN: [&str; 3] = ["temporary", "small", "cache"];
/// A file of work not finished is one of work cut off when nothing wrote to it for this long.
const CUT_OFF: std::time::Duration = std::time::Duration::from_secs(3600);

/// Whether a file of images/ is one that is still being made, or was when the program was stopped.
fn unfinished(name: &str) -> bool {
    static NAME: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    NAME.get_or_init(|| regex::Regex::new(r"^[0-9a-f]{32}\.(making\.(mp4|flac|glb|gif|webm|png)|taking)$").expect("a fixed pattern")).is_match(name)
}

/// What work that was cut off left: half-made films, sounds and meshes, and archives of an export
/// in tmp/ (one that is being made, or that was just handed out, is younger).
fn cut_off(data: &Path) -> Vec<PathBuf> {
    let half = std::fs::read_dir(data.join("images")).into_iter().flatten().flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()) && unfinished(&entry.file_name().to_string_lossy())).map(|entry| entry.path());
    half.chain(files_in(&data.join("tmp").join("exports"), false))
        .filter(|path| std::fs::metadata(path).and_then(|about| about.modified()).is_ok_and(|time| time.elapsed().is_ok_and(|ago| ago > CUT_OFF))).collect()
}

/// The small copies whose picture is there and is a whole PNG: they are made from it when they are
/// shown again (Library::image).
fn small(files: &[PathBuf]) -> Vec<PathBuf> {
    files.iter().filter(|path| {
        path.file_name().and_then(|name| name.to_str()).and_then(|name| name.strip_suffix("-thumb.jpg"))
            .is_some_and(|id| crate::library::can_remake(&path.with_file_name(format!("{id}.png"))))
    }).cloned().collect()
}

/// The files under a folder, links not followed; of the references and the previews only the
/// pictures, not the list beside them that says what each is.
fn files_in(folder: &Path, pictures: bool) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut left = vec![folder.to_path_buf()];
    while let Some(here) = left.pop() {
        for entry in std::fs::read_dir(&here).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            let path = entry.path();
            if kind.is_dir() {
                left.push(path);
            } else if kind.is_file() && !(pictures && path.extension().is_some_and(|ending| ending == "json" || ending == "lock")) {
                found.push(path);
            }
        }
    }
    found
}

/// Whether a file is one the program made: named by the id of what it belongs to, thirty-two
/// digits, then a dot or a dash. Whatever else lies in its folders is somebody's own.
fn ours(path: &Path) -> bool {
    let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let (id, rest) = name.split_at_checked(32).unwrap_or_default();
    !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_hexdigit()) && rest.starts_with(['.', '-'])
}

/// What the library's own folder holds, in the order of MADE. All the files of one picture go
/// together: the cover of a video is the video's, its thumbnail too.
/// Not those the base does not know since it was put back (`lost`): they are not the library's yet, and
/// nobody was told that they would go (restored.rs).
fn made(data: &Path, lost: &HashSet<String>) -> [Vec<PathBuf>; 4] {
    let files: Vec<(String, PathBuf)> = std::fs::read_dir(data.join("images")).into_iter().flatten().flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()) && ours(&entry.path()))
        .map(|entry| (entry.file_name().to_string_lossy().to_lowercase(), entry.path()))
        .filter(|(name, _)| !lost.contains(&name[..32]) && !unfinished(name)).collect();
    let id_of = |name: &str| name.split(['.', '-']).next().unwrap_or_default().to_string();
    let kind_of = |name: &str| match name.rsplit('.').next().unwrap_or("") {
        "mp4" | "webm" | "gif" => 1,
        "flac" | "wav" | "mp3" => 2,
        "glb" => 3,
        _ => 0,
    };
    let mut others: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (name, _) in &files {
        if kind_of(name) > 0 {
            others.insert(id_of(name), kind_of(name));
        }
    }
    let mut all: [Vec<PathBuf>; 4] = Default::default();
    for (name, path) in files {
        all[others.get(&id_of(&name)).copied().unwrap_or(0)].push(path);
    }
    all
}

/// How many things a part of images/ has: a picture with its thumbnail is one.
fn things(at: usize, files: &[PathBuf]) -> usize {
    files.iter().filter(|path| {
        let ending = path.extension().map(|ending| ending.to_string_lossy().to_lowercase()).unwrap_or_default();
        if at == 0 { ending == "png" } else { !["png", "jpg", "early"].contains(&ending.as_str()) }
    }).count()
}

/// The files of each kind of model, each file once, with the folders they are looked for in.
fn model_files(facts: &Value, data: &Path) -> Vec<(String, Vec<PathBuf>, Vec<String>)> {
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut once = |paths: Vec<PathBuf>| -> Vec<PathBuf> {
        paths.into_iter().filter(|path| path.is_file() && seen.insert(models::realpath(path).unwrap_or(path.clone()))).collect()
    };
    let mut found = Vec::new();
    for kind in models::KINDS {
        let folders = models::folders_of(facts, kind);
        found.push((kind.to_string(), once(models::files_under(&folders)), folders));
    }
    let (paths, folder) = kits::installed(facts, data);
    found.push(("tools".to_string(), once(paths), vec![folder]));
    found
}

/// A part of the storage: its files, how many things they are, and the folders they lie in.
struct Part {
    id: String,
    files: Vec<PathBuf>,
    count: usize,
    folders: Vec<String>,
}

fn parts(data: &Path, facts: Option<&Value>, lost: &HashSet<String>) -> Vec<Part> {
    let text = |path: PathBuf| path.to_string_lossy().into_owned();
    let made = made(data, lost);
    let small = small(&made.concat());
    let mut found: Vec<Part> = made.into_iter().enumerate()
        .map(|(at, files)| Part { id: MADE[at].0.into(), count: things(at, &files), files, folders: vec![text(data.join("images"))] }).collect();
    for (id, name) in [("references", "references"), ("previews", "card_pictures"), ("fonts", "fonts"), ("backups", "backups"), ("cache", "cache")] {
        let mut files = files_in(&data.join(name), id == "references" || id == "previews");
        if id == "references" {
            files.retain(|path| ours(path));
        }
        // A reference is one picture, whatever stands beside it.
        let count = if id == "references" { files.iter().filter(|path| path.extension().is_some_and(|ending| ending == "png")).count() } else { files.len() };
        found.push(Part { id: id.into(), count, files, folders: vec![text(data.join(name))] });
    }
    for (id, files, folder) in [("small", small, data.join("images")), ("temporary", cut_off(data), data.join("tmp"))] {
        found.push(Part { id: id.into(), count: files.len(), files, folders: vec![text(folder)] });
    }
    // What came of a download that was broken off is gone on from (downloads.rs): it is not rubbish.
    for part in found.iter_mut().filter(|part| AGAIN.contains(&part.id.as_str())) {
        part.files.retain(|path| path.extension().is_none_or(|ending| ending != "part"));
        part.count = part.files.len();
    }
    for (id, files, folders) in facts.map(|facts| model_files(facts, data)).unwrap_or_default() {
        found.push(Part { id, count: files.len(), files, folders });
    }
    found
}

/// Whether a part has files outside the program's own folder (`root`) and the library's, where others
/// may read them too. The library may lie anywhere, so the folder around it says nothing.
fn shared(root: &Path, data: &Path, part: &Part) -> bool {
    part.files.iter().any(|path| outside(root, data, path))
}

/// `shared` of one file.
pub fn outside(root: &Path, data: &Path, path: &Path) -> bool {
    let path = models::realpath(path).unwrap_or(path.to_path_buf());
    ![root, data].into_iter().filter_map(models::realpath).any(|own| path.starts_with(own))
}

/// How much these files take, and what they are: which, how large and of when. The page gives that
/// back with the yes to delete them, so that nothing goes that was not there when it was asked.
fn state_of(files: &[PathBuf]) -> (u64, String) {
    let mut bytes = 0;
    let mut lines: Vec<String> = files.iter().filter_map(|path| {
        let about = std::fs::metadata(path).ok()?;
        bytes += about.len();
        Some(format!("{}\n{} {:?}", path.display(), about.len(), about.modified().ok()))
    }).collect();
    lines.sort_unstable();
    (bytes, format!("{:x}", md5::Md5::digest(lines.join("\n"))))
}

/// Whether nothing keeps a file from being deleted: another program that holds it does on Windows.
fn can_go(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const DELETE: u32 = 0x0001_0000;
        std::fs::OpenOptions::new().access_mode(DELETE).share_mode(1 | 2 | 4).open(path).map_or_else(|why| why.kind() == std::io::ErrorKind::NotFound, |_| true)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        true
    }
}

/// These files, and those that stay: all the files of one picture or film go together, or none when
/// one of them is held. A film without its cover, or a cover without its film, is of no use.
fn together(files: Vec<PathBuf>) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let id_of = |path: &PathBuf| path.file_name().map(|name| name.to_string_lossy().chars().take(32).collect::<String>().to_lowercase()).unwrap_or_default();
    let held: HashSet<String> = files.iter().filter(|path| !can_go(path)).map(id_of).collect();
    files.into_iter().partition(|path| !held.contains(&id_of(path)))
}

/// Those of these small copies whose picture is sound, each looked through: the copy of a
/// damaged one may be all that is left to see of it. Several at once, half of the processor.
fn made_again(files: Vec<PathBuf>) -> Vec<PathBuf> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let hands = std::thread::available_parallelism().map_or(1, |all| all.get().div_ceil(2));
    let work = || {
        let mut good = Vec::new();
        while let Some(path) = files.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)) {
            let name = path.file_name().unwrap_or_default().to_string_lossy().replace("-thumb.jpg", ".png");
            if std::fs::read(path.with_file_name(name)).is_ok_and(|data| crate::png_read::sound(&data)) {
                good.push(path.clone());
            }
        }
        good
    };
    std::thread::scope(|scope| {
        let all: Vec<_> = (0..hands).map(|_| scope.spawn(work)).collect();
        all.into_iter().flat_map(|hand| hand.join().unwrap_or_default()).collect()
    })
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

fn lost_ids(library: &Library, data: &Path) -> Result<HashSet<String>, Trouble> {
    Ok(crate::restored::lost(library, data)?.into_iter().map(|one| one.id).collect())
}

/// GET /storage. `facts`: what the engine said of its folders, None while it is away: then the
/// models are not counted, and "models" says so.
pub fn answer(library: &Library, root: &Path, data: &Path, facts: Option<&Value>) -> Result<Value, Trouble> {
    library.come_back()?;
    let parts: Vec<Value> = parts(data, facts, &lost_ids(library, data)?).iter()
        .map(|part| (part, state_of(&part.files)))
        .map(|(part, (bytes, stamp))| json!({"id": part.id, "files": part.count, "bytes": bytes, "stamp": stamp, "folder": part.folders.first().cloned().unwrap_or_default(),
                           "folders": folders_with(part), "again": AGAIN.contains(&part.id.as_str()), "shared": facts.is_some() && !part.files.is_empty() && shared(root, data, part)}))
        .collect();
    // What each choice would take now: the drafts that are older and that nobody picked.
    let choices = library.outside(&CHOICES)?.into_iter().zip(CHOICES)
        .map(|((drafts, bytes), batches)| json!({"batches": batches, "drafts": drafts, "bytes": bytes}))
        .collect::<Vec<_>>();
    Ok(json!({"parts": parts, "models": facts.is_some(), "bin": recycle::there(), "free": free_space(data), "keep": kept_number(data), "choices": choices}))
}

/// The folders of a part that hold some of its files: what is shown before they are deleted.
fn folders_with(part: &Part) -> Vec<&String> {
    part.folders.iter().filter(|folder| part.files.iter().any(|path| path.starts_with(folder))).collect()
}

/// POST /storage/delete {"id", "files", "stamp"}: everything of one part, once the user has said so.
/// "files" is the number that was shown and "stamp" what they were (`state_of`); others now are not
/// what was agreed to. What can be made again goes by the number alone. What was
/// made keeps its records for the statistics, marked gone, as drafts deleted by themselves are.
pub fn answer_delete(library: &Library, data: &Path, facts: Option<&Value>, body: &Map<String, Value>) -> Result<(u16, Value), Trouble> {
    let id = body.get("id").and_then(Value::as_str).unwrap_or_default();
    let Some(mut part) = parts(data, facts, &lost_ids(library, data)?).into_iter().find(|part| part.id == id) else {
        return Ok((404, json!({"error": "No such part of the storage."})));
    };
    let again = AGAIN.contains(&id);
    let same = again || body.get("stamp").and_then(Value::as_str) == Some(state_of(&part.files).1.as_str());
    if !same || body.get("files").and_then(Value::as_u64) != Some(part.count as u64) {
        return Ok((409, json!({"error": "The files have changed since they were shown. Look at the list again."})));
    }
    let size = |paths: &[PathBuf]| paths.iter().filter_map(|path| std::fs::metadata(path).ok()).map(|about| about.len()).sum::<u64>();
    let all = part.files.len();
    if id == "small" {
        part.files = made_again(part.files);
    }
    let kept = all - part.files.len();
    let before = size(&part.files);
    let medium = MADE.iter().find(|(name, _)| *name == id).map(|(_, medium)| *medium);
    // Which records there are is known before their files go: after, they would be passed over.
    let known = medium.map(|medium| library.of_medium(medium)).transpose()?;
    let (going, mut left) = if medium.is_some() || id == "references" { together(part.files) } else { (part.files, Vec::new()) };
    // What is made again by itself is not worth the room in the bin.
    left.extend(recycle::delete(&going, !again && recycle::there()));
    // Only what went is forgotten: a file another program holds is still a picture of the library.
    library.forget(&known.unwrap_or_default())?;
    if id == "references" {
        references::forget_gone(data);
    }
    let gone = all - kept - left.len();
    if gone == 0 && !left.is_empty() {
        return Ok(py::not_deleted());
    }
    Ok((200, json!({"freed": before.saturating_sub(size(&left)), "left": left.len(), "first": left.first().map(|path| path.to_string_lossy()), "kept": kept})))
}

/// POST /storage/clear {"parts": {"cache": 12}}: these parts cleared together, each with the number
/// of files that was shown. Only what can be made again; one that changed since is left out and said.
pub fn answer_clear(library: &Library, data: &Path, facts: Option<&Value>, body: &Map<String, Value>) -> Result<(u16, Value), Trouble> {
    let asked = body.get("parts").and_then(Value::as_object).filter(|asked| !asked.is_empty() && asked.keys().all(|id| AGAIN.contains(&id.as_str())));
    let Some(asked) = asked else {
        return Ok((400, json!({"error": "Only what can be made again is cleared here."})));
    };
    let (mut freed, mut left, mut kept, mut first, mut changed) = (0, 0, 0, Value::Null, Vec::new());
    for (id, files) in asked {
        let one = json!({"id": id, "files": files});
        let (status, said) = answer_delete(library, data, facts, one.as_object().expect("an object"))?;
        if status == 200 {
            freed += said["freed"].as_u64().unwrap_or(0);
            left += said["left"].as_u64().unwrap_or(0);
            kept += said["kept"].as_u64().unwrap_or(0);
            first = if first.is_null() { said["first"].clone() } else { first };
        } else {
            changed.push(id.clone());
        }
    }
    Ok((200, json!({"freed": freed, "left": left, "first": first, "kept": kept, "changed": changed})))
}

/// The folder of a part, for POST /storage/open {"id"}: one of those listed, never a path given.
pub fn folder_of(data: &Path, facts: Option<&Value>, id: &str) -> Option<PathBuf> {
    match id {
        "pictures" | "films" | "sounds" | "meshes" | "small" => Some(data.join("images")),
        "temporary" => Some(data.join("tmp")),
        "previews" => Some(data.join("card_pictures")),
        "references" | "fonts" | "backups" | "cache" => Some(data.join(id)),
        "tools" => facts.map(|facts| PathBuf::from(kits::installed(facts, data).1)).filter(|folder| !folder.as_os_str().is_empty()),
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

    /// [STORAGE-041] The library moved to a folder beside shared models: those are not the program's
    /// own; what lies in the program's folder or in the library is.
    #[test]
    fn models_beside_a_moved_library_are_shared_with_others() {
        let disk = folder("shared");
        let (root, data) = (disk.join("Nyx"), disk.join("NyxLibrary"));
        for (file, others) in [(disk.join("A1111/models/a.safetensors"), true), (root.join("Engine/models/b.safetensors"), false), (data.join("images/c.png"), false)] {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "1").unwrap();
            let part = Part { id: "checkpoints".into(), files: vec![file.clone()], count: 1, folders: Vec::new() };
            assert_eq!(shared(&root, &data, &part), others, "{}", file.display());
        }
        std::fs::remove_dir_all(&disk).unwrap();
    }

    #[test]
    fn the_rule_of_keeping() {
        let data = folder("rule");
        assert_eq!(kept_sheets(&data), None, "no file");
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

    fn base(data: &Path, sql: &str) {
        rusqlite::Connection::open(data.join("library.db")).unwrap().execute_batch(&format!("{} PRAGMA user_version = 2; {sql}", include_str!("../../../nyxdiffusion/library.sql"))).unwrap();
    }
    const ONE: &str = "INSERT INTO records (id, seq, sheet, created, kind, parent, medium, picked, rejected, station, gone, body, rev) VALUES ('a', 1, 's', 1, 'draft', '', 'picture', 0, 0, 'pick', 0, '{}', 1);";

    /// [SAFE-051] The usual number became "all": a new library keeps every draft, one of 0.2.0 whose owner never chose goes
    /// on with the newest 12 batches, one with a rule of its own keeps it, and a rule lost later deletes nothing.
    #[test]
    fn a_new_library_keeps_every_draft_and_one_of_before_its_rule() {
        // As the server starts: the mark of a new library first.
        let start = |data: &Path| {
            crate::page_settings::mark_begun(data);
            settle(data);
        };
        let new = folder("settle-new");
        start(&new);
        assert_eq!(kept_sheets(&new), None, "new");
        assert!(new.join(FILE).is_file());

        let empty = folder("settle-empty");
        base(&empty, "");
        start(&empty);
        assert_eq!(kept_sheets(&empty), Some(KEEP_SHEETS), "installed before, nothing made yet");

        let old = folder("settle-old");
        base(&old, ONE);
        start(&old);
        assert_eq!(kept_sheets(&old), Some(KEEP_SHEETS), "never chosen");
        // The file is lost later: nothing is deleted for it.
        std::fs::remove_file(old.join(FILE)).unwrap();
        settle(&old);
        assert_eq!(kept_sheets(&old), None, "lost");

        for (name, rule, wanted) in [("own", "{\"batches\": 50, \"pinned\": \"s\"}", Some(50)), ("all", "{\"batches\": 0}", None), ("broken", "{", None)] {
            let own = folder(&format!("settle-{name}"));
            base(&own, ONE);
            std::fs::write(own.join(FILE), rule).unwrap();
            settle(&own);
            assert_eq!((kept_sheets(&own), std::fs::read_to_string(own.join(FILE)).unwrap().as_str()), (wanted, rule), "{name}");
            std::fs::remove_file(own.join(FILE)).unwrap();
            settle(&own);
            assert_eq!(kept_sheets(&own), None, "{name}, then lost");
            std::fs::remove_dir_all(&own).unwrap();
        }

        // What was there before the base, and a base that cannot be read: kept as it was, or left for later.
        let index = folder("settle-index");
        std::fs::write(index.join("index.json"), "[]").unwrap();
        start(&index);
        assert_eq!(kept_sheets(&index), Some(KEEP_SHEETS));
        let pictures = folder("settle-pictures");
        std::fs::create_dir(pictures.join("images")).unwrap();
        std::fs::write(pictures.join("images").join("a.png"), "a").unwrap();
        start(&pictures);
        assert_eq!(kept_sheets(&pictures), Some(KEEP_SHEETS), "the base is lost, its pictures are there");
        let damaged = folder("settle-damaged");
        std::fs::write(damaged.join("library.db"), "no base at all, and long enough to be looked at").unwrap();
        settle(&damaged);
        assert!(!damaged.join(FILE).exists());
        assert_eq!(kept_sheets(&damaged), None);
        for one in [new, empty, old, index, pictures, damaged] {
            std::fs::remove_dir_all(&one).unwrap();
        }
    }

    /// [SAFE-052] One offer, where every draft is kept and they take a tenth of what would be free; after an answer none.
    #[test]
    fn the_clearing_is_offered_once() {
        const GB: u64 = 1_000_000_000;
        for (drafts, free, wanted) in [(4, 0, false), (5, 45, true), (5, 46, false), (60, 500, true), (50, 500, false), (0, 0, false)] {
            assert_eq!(noticeable(drafts * GB, free * GB), wanted, "{drafts} of {free}");
        }
        let data = folder("offer");
        base(&data, ONE);
        std::fs::write(data.join(FILE), "{\"batches\": 0}").unwrap();
        let library = Library::new(data.clone());
        assert_eq!(answer_room(&library, &data).unwrap(), json!({"ask": false, "drafts": 0, "bytes": 0}));
        assert_eq!(answer_room_seen(&data).0, 200);
        assert_eq!(answer_room(&library, &data).unwrap(), json!({"ask": false}));
        // What is chosen and pinned afterwards does not bring it back.
        assert_eq!(answer_keep(&data, json!({"batches": 50}).as_object().unwrap()).0, 200);
        pin(&data, "b").unwrap();
        assert_eq!(answer_keep(&data, json!({"batches": 0}).as_object().unwrap()).0, 200);
        assert!(told(&data) && pinned(&data) == "b" && kept_sheets(&data).is_none());
        drop(library);
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn the_pin_and_the_number_stand_in_one_file_and_do_not_undo_each_other() {
        let data = folder("pin");
        assert_eq!(pinned(&data), "", "no file");
        pin(&data, "a1").unwrap();
        assert_eq!((pinned(&data).as_str(), kept_sheets(&data)), ("a1", None));
        assert_eq!(answer_keep(&data, json!({"batches": 50}).as_object().unwrap()).0, 200);
        assert_eq!((pinned(&data).as_str(), kept_sheets(&data)), ("a1", Some(50)));
        pin(&data, "").unwrap();
        assert_eq!((pinned(&data).as_str(), kept_sheets(&data)), ("", Some(50)));
        // A broken file keeps every draft; a pin does not turn that into the usual number.
        std::fs::write(data.join(FILE), "{").unwrap();
        assert_eq!(pinned(&data), "");
        pin(&data, "b2").unwrap();
        assert_eq!((pinned(&data).as_str(), kept_sheets(&data)), ("b2", None));
        std::fs::remove_dir_all(&data).unwrap();
    }

    fn put(data: &Path, names: &[&str]) {
        for name in names {
            std::fs::create_dir_all(data.join(name).parent().unwrap()).unwrap();
            std::fs::write(data.join(name), b"12345").unwrap();
        }
    }

    /// The name of a file of the program's own making.
    fn own(one: &str, rest: &str) -> String {
        format!("{}{rest}", one.repeat(32))
    }

    /// A yes to what the page shows now.
    fn yes(data: &Path, facts: Option<&Value>, id: &str) -> Value {
        let part = parts(data, facts, &HashSet::new()).into_iter().find(|part| part.id == id).unwrap();
        json!({"id": id, "files": part.count, "stamp": state_of(&part.files).1})
    }

    fn delete(library: &Library, data: &Path, facts: Option<&Value>, said: &Value) -> (u16, Value) {
        answer_delete(library, data, facts, said.as_object().unwrap()).ok().unwrap()
    }

    #[test]
    fn the_files_of_one_thing_are_counted_together() {
        let data = folder("parts");
        let images = ["a.png", "a-thumb.jpg", "a.depth.png", "b.png", "b-thumb.jpg", "b.mp4", "c.flac", "c.png"].map(|name| format!("images/{}", own(&name[..1], &name[1..])));
        put(&data, &images.iter().map(String::as_str).collect::<Vec<_>>());
        put(&data, &[&format!("references/{}", own("d", ".png")), &format!("references/{}", own("d", "-thumb.jpg")), "references/index.json", "card_pictures/e.made.webp", "card_pictures/card_pictures.json"]);
        // Somebody's own, put beside them.
        put(&data, &["images/notes.txt", "images/fox.png", "images/0123.png", "references/plan.txt"]);
        let found = parts(&data, None, &HashSet::new());
        let of = |id: &str| found.iter().find(|part| part.id == id).map(|part| (part.count, part.files.len())).unwrap();
        assert_eq!(of("pictures"), (2, 3));
        assert_eq!(of("films"), (1, 3), "with its cover");
        assert_eq!(of("sounds"), (1, 2));
        assert_eq!(of("meshes"), (0, 0));
        assert_eq!(of("references"), (1, 2), "not their list");
        assert_eq!(of("previews"), (1, 1));
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// [SAFE-005] A file of the user's own beside the pictures went with them, and so did pictures
    /// made after the question was asked, when there were as many.
    #[test]
    fn only_what_was_shown_is_deleted() {
        std::env::set_var("NYXD_NO_BIN", "1");
        let data = folder("shown");
        let library = library_with(&data, &["1".repeat(32)]);
        put(&data, &["images/handwritten-notes.txt", "images/fox.png"]);
        let old = yes(&data, None, "pictures");
        assert_eq!(old["files"], 1);
        std::fs::rename(data.join(format!("images/{}.png", "1".repeat(32))), data.join(format!("images/{}.png", "2".repeat(32)))).unwrap();
        assert_eq!(delete(&library, &data, None, &old).0, 409, "another picture");
        let old = yes(&data, None, "pictures");
        std::fs::write(data.join(format!("images/{}.png", "2".repeat(32))), "another").unwrap();
        assert_eq!(delete(&library, &data, None, &old).0, 409, "the same name");
        assert_eq!(delete(&library, &data, None, &json!({"id": "pictures", "files": 1})).0, 409, "a page that does not say what it showed");
        assert_eq!(delete(&library, &data, None, &yes(&data, None, "pictures")).0, 200);
        let mut left: Vec<String> = std::fs::read_dir(data.join("images")).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["fox.png", "handwritten-notes.txt"]);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// [SAFE-011] The cover of a film was held: the film went, and its record stood for nothing.
    #[cfg(windows)]
    #[test]
    fn a_film_goes_with_its_cover_or_stays_whole() {
        use std::os::windows::fs::OpenOptionsExt;
        std::env::set_var("NYXD_NO_BIN", "1");
        let data = folder("film");
        let ids = ["1".repeat(32), "2".repeat(32), "3".repeat(32)];
        let library = library_with(&data, &ids);
        let db = rusqlite::Connection::open(data.join("library.db")).unwrap();
        db.execute("UPDATE records SET body = json_set(body, '$.video', json_array(1)), rev = 2", []).unwrap();
        db.execute("UPDATE counter SET rev = 2", []).unwrap();
        drop(db);
        let file = |id: &str, ending: &str| data.join(format!("images/{id}{ending}"));
        for id in &ids {
            put(&data, &[&format!("images/{id}.mp4"), &format!("images/{id}-thumb.jpg")]);
        }
        let hold = |path: PathBuf| std::fs::OpenOptions::new().read(true).share_mode(1).open(path).unwrap();
        let held = [hold(file(&ids[0], ".png")), hold(file(&ids[1], ".mp4"))];
        let (status, said) = delete(&library, &data, None, &yes(&data, None, "films"));
        assert_eq!((status, said["left"].clone()), (200, json!(6)));
        drop(held);
        for (id, there) in ids.iter().zip([true, true, false]) {
            for ending in [".png", ".mp4", "-thumb.jpg"] {
                assert_eq!(file(id, ending).is_file(), there, "{id}{ending}");
            }
            assert_eq!(library.record(id).ok().unwrap().is_some_and(|record| record.get("gone").is_none()), there, "{id}");
        }
        // Gone by another way, whatever is left of it: it is not of the library any more.
        std::fs::remove_file(file(&ids[0], ".mp4")).unwrap();
        library.forget(&ids).ok().unwrap();
        assert_eq!(library.of_medium("film").ok().unwrap(), [ids[1].clone()]);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// [SAFE-012] A picture damaged in the middle looks whole by its ends: its small copy, all that
    /// could still be seen of it, was cleared.
    #[test]
    fn the_small_copy_of_a_damaged_picture_stays() {
        let data = folder("damaged");
        let ids = ["1".repeat(32), "2".repeat(32), "3".repeat(32)];
        let library = library_with(&data, &ids);
        let png = crate::pictures::png(&crate::pictures::Pixels::new(90, 60, 3, (0..90 * 60 * 3).map(|n| (n * n % 251) as u8).collect()), &[]);
        for (id, at) in ids.iter().zip([None, Some(18), Some(png.len() / 2)]) {
            let mut png = png.clone();
            if let Some(at) = at {
                png[at] ^= 0x5a;
            }
            std::fs::write(data.join(format!("images/{id}.png")), png).unwrap();
            put(&data, &[&format!("images/{id}-thumb.jpg")]);
        }
        let (status, said) = answer_clear(&library, &data, None, json!({"parts": {"small": 3}}).as_object().unwrap()).ok().unwrap();
        assert_eq!((status, said["kept"].clone(), said["left"].clone(), said["freed"].clone()), (200, json!(2), json!(0), json!(5)));
        assert_eq!(ids.map(|id| data.join(format!("images/{id}-thumb.jpg")).is_file()), [false, true, true]);
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn one_part_is_deleted_and_nothing_else() {
        std::env::set_var("NYXD_NO_BIN", "1");
        let data = folder("delete");
        let library = Library::new(data.clone());
        let there = ["cache/font-samples/a.woff2", "cache/b.bin", "card_pictures/d.jpg", "card_pictures/card_pictures.json", "fonts/e.ttf", "models/loras/f.safetensors", "models/loras/f.txt"];
        put(&data, &there);
        let facts = json!({"modelFolders": {"loras": [data.join("models").join("loras").to_string_lossy()]}});
        let ask = |id: &str, files: u64| {
            let said = yes(&data, Some(&facts), id);
            assert_eq!(said["files"], json!(files), "{id}");
            delete(&library, &data, Some(&facts), &said)
        };
        assert_eq!(delete(&library, &data, Some(&facts), &json!({"id": "cache", "files": 7})).0, 409, "another number than was shown");
        assert_eq!(delete(&library, &data, Some(&facts), &json!({"id": "../fonts", "files": 1})).0, 404);
        assert!(there.iter().all(|name| data.join(name).is_file()));
        let mut left: Vec<&str> = there.to_vec();
        for (id, files, gone) in [("cache", 2, vec!["cache/font-samples/a.woff2", "cache/b.bin"]), ("previews", 1, vec!["card_pictures/d.jpg"]),
                                  ("loras", 1, vec!["models/loras/f.safetensors"])] {
            let (status, said) = ask(id, files);
            assert_eq!((status, said["left"].as_u64(), said["freed"].as_u64()), (200, Some(0), Some(5 * gone.len() as u64)), "{id}");
            left.retain(|name| !gone.contains(name));
            for name in there {
                assert_eq!(data.join(name).is_file(), left.contains(&name), "{id}: {name}");
            }
        }
        let _ = std::fs::remove_dir_all(&data);
    }

    /// [STORAGE-035] What can be made again is cleared, and nothing that cannot, or that is in use.
    #[test]
    fn only_what_can_be_made_again_is_cleared() {
        let data = folder("again");
        let library = library_with(&data, &["1".repeat(32), "2".repeat(32), "3".repeat(32)]);
        let image = |name: &str| format!("images/{name}");
        let (one, two, three) = ("1".repeat(32), "2".repeat(32), "3".repeat(32));
        // A real picture, one whose file is damaged, and one that is gone but for its small copy.
        let png = crate::pictures::png(&crate::pictures::Pixels::new(900, 600, 3, vec![90; 900 * 600 * 3]), &[]);
        std::fs::write(data.join(image(&format!("{one}.png"))), png).unwrap();
        std::fs::remove_file(data.join(image(&format!("{three}.png")))).unwrap();
        let old = image(&format!("{}.making.mp4", "a".repeat(32)));
        let going = image(&format!("{}.taking", "b".repeat(32)));
        let small = |id: &str| image(&format!("{id}-thumb.jpg"));
        let all = [small(&one), small(&two), small(&three), old.clone(), going, "tmp/exports/old.zip".into(), "tmp/exports/new.zip".into(), "tmp/kept-by-hand.txt".into(), "cache/font-samples/a.woff2".into(),
                   "card_pictures/d.made.webp".into(), "card_pictures/.removed/d.made.webp".into(), "backups/library-20260101.db".into(), "recipes/r.json".into(), "settings.json".into(), "edits/x.png".into(), "references/r-thumb.jpg".into(),
                   // Downloads broken off, and the list by which they go on.
                   "kits-wanted.json".into(), "cache/font-samples/b.woff2.part".into(), "tmp/exports/model.safetensors.part".into(), "images/x.safetensors.part".into()];
        put(&data, &all.iter().map(String::as_str).collect::<Vec<_>>());
        let long_ago = std::time::SystemTime::now() - 2 * CUT_OFF;
        for name in [&old, "tmp/exports/old.zip", "tmp/exports/model.safetensors.part"] {
            std::fs::File::options().write(true).open(data.join(name)).unwrap().set_modified(long_ago).unwrap();
        }
        let of = |id: &str| parts(&data, None, &HashSet::new()).into_iter().find(|part| part.id == id).unwrap().count;
        assert_eq!((of("small"), of("temporary"), of("cache")), (1, 2, 1));
        // [STORAGE-050] A film that is being made, or was cut off, is no film of the library yet.
        assert_eq!(made(&data, &HashSet::new()).map(|files| files.len())[1], 0);
        let ask = |asked: Value| answer_clear(&library, &data, None, asked.as_object().unwrap()).ok().unwrap();
        for wrong in [json!({}), json!({"parts": {}}), json!({"parts": {"pictures": 3}}), json!({"parts": {"cache": 1, "backups": 1}})] {
            assert_eq!(ask(wrong.clone()).0, 400, "{wrong}");
        }
        assert!(all.iter().all(|name| data.join(name).is_file()));
        let (status, said) = ask(json!({"parts": {"small": 1, "temporary": 2, "cache": 5}}));
        assert_eq!((status, said["freed"].clone(), said["changed"].clone()), (200, json!(15), json!(["cache"])));
        let gone = [small(&one), old, "tmp/exports/old.zip".into()];
        for name in &all {
            assert_eq!(data.join(name).is_file(), !gone.contains(name), "{name}");
        }
        // It is made again when it is shown.
        let (path, _) = library.image(&one, "thumb").ok().unwrap().unwrap();
        let again = crate::pictures::open(&std::fs::read(&path).unwrap()).unwrap().rgb;
        assert_eq!((again.width, again.height), (448, 299));
        std::fs::remove_file(data.join(small(&two))).unwrap();
        assert!(library.image(&two, "thumb").ok().unwrap().is_none(), "of a damaged picture none is made");
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// [STORAGE-010] Files another program holds stay, and what they are must stay known too: a
    /// refused clearing took every picture out of the library, with its marks, though its file was there.
    #[cfg(windows)]
    #[test]
    fn what_could_not_be_deleted_is_not_forgotten() {
        use std::os::windows::fs::OpenOptionsExt;
        std::env::set_var("NYXD_NO_BIN", "1");
        let data = folder("held");
        let made = |name: &str| data.join("references").join(format!("{name}.png"));
        let (one, two) = ("a".repeat(32), "b".repeat(32));
        put(&data, &[&format!("references/{one}.png"), &format!("references/{two}.png")]);
        let cards = json!({"version": 1, "cards": [{"id": one, "name": "one"}, {"id": two, "name": "two"}]});
        std::fs::write(data.join("references/index.json"), cards.to_string()).unwrap();
        let library = library_with(&data, &["1".repeat(32), "2".repeat(32)]);
        let hold = |path: PathBuf| std::fs::OpenOptions::new().read(true).share_mode(1).open(path).unwrap();
        let ask = |id: &str| delete(&library, &data, None, &yes(&data, None, id)).0;
        let shown = || library.answer_search(&crate::cards::Places { data: data.clone(), ..Default::default() }, &Map::new()).ok().unwrap()["total"].clone();
        let all = [hold(made(&one)), hold(made(&two)), hold(data.join(format!("images/{}.png", "1".repeat(32)))), hold(data.join(format!("images/{}.png", "2".repeat(32))))];
        assert_eq!((ask("references"), ask("pictures")), (409, 409), "nothing went");
        assert_eq!((references::kept(&data).len(), shown()), (2, json!(2)), "all is known as before");
        drop(all);
        let some = [hold(made(&two)), hold(data.join(format!("images/{}.png", "2".repeat(32))))];
        assert_eq!((ask("references"), ask("pictures")), (200, 200));
        assert_eq!((references::kept(&data).len(), shown()), (1, json!(1)), "only what went is forgotten");
        drop(some);
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// [STORAGE-014] Pictures deleted here and put back from the Recycle Bin stayed marked as deleted.
    #[test]
    fn what_was_put_back_from_the_bin_is_of_the_library_again() {
        std::env::set_var("NYXD_NO_BIN", "1");
        let data = folder("back");
        let ids = ["1".repeat(32), "2".repeat(32)];
        let library = library_with(&data, &ids);
        library.answer_mark(json!({"id": ids[0], "picked": true}).as_object().unwrap()).ok().unwrap();
        let shown = |library: &Library| library.answer_search(&crate::cards::Places { data: data.clone(), ..Default::default() }, &Map::new()).ok().unwrap()["total"].clone();
        assert_eq!(delete(&library, &data, None, &yes(&data, None, "pictures")).0, 200);
        assert_eq!(library.answer_library().ok().unwrap()["tray"], json!([]));
        put(&data, &[&format!("images/{}.png", ids[0])]);
        answer(&library, &data, &data, None).ok().unwrap();
        let there = library.answer_library().ok().unwrap();
        assert_eq!((there["tray"][0]["id"].clone(), there["tray"].as_array().unwrap().len()), (json!(ids[0]), 1), "picked as it was");
        assert!(there["tray"][0].get("binned").is_none() && there["tray"][0].get("gone").is_none());
        assert_eq!(library.record(&ids[1]).ok().unwrap(), None, "the other is still in the bin");
        // The program started anew finds them too.
        put(&data, &[&format!("images/{}.png", ids[1])]);
        let library = Library::new(data.clone());
        library.answer_library().ok().unwrap();
        assert_eq!(shown(&library), json!(2));
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// A library of these pictures, as the engine makes it.
    fn library_with(data: &Path, ids: &[String]) -> Library {
        let db = rusqlite::Connection::open(data.join("library.db")).unwrap();
        db.execute_batch(include_str!("../../../nyxdiffusion/library.sql")).unwrap();
        db.execute_batch("PRAGMA user_version = 2").unwrap();
        for (at, id) in ids.iter().enumerate() {
            put(data, &[&format!("images/{id}.png")]);
            let body = json!({"id": id, "sheet": "s", "created": at + 1, "kind": "draft", "params": {}}).to_string();
            db.execute("INSERT INTO records (id, seq, sheet, created, body, rev) VALUES (?1, ?2, 's', ?2, ?3, 1)", rusqlite::params![id, at as i64 + 1, body]).unwrap();
        }
        Library::new(data.to_path_buf())
    }

    #[test]
    fn the_disk_says_its_room_also_for_a_folder_not_made() {
        let data = folder("room");
        assert!(free_space(&data).is_some_and(|free| free > 0));
        assert!(free_space(&data.join("not").join("made")).is_some());
        std::fs::remove_dir_all(&data).unwrap();
    }

    /// [SAFE-022] Pictures the base put back does not know were counted among those of the library and went with them.
    #[test]
    fn pictures_without_a_record_are_not_deleted_with_the_others() {
        use crate::library::safety::{add, begun, put_back_without};
        let (data, library) = begun("storage-unknown");
        let ids: Vec<String> = (0..3).map(|_| add(&library, "s", "draft", "").unwrap()).collect();
        let images = data.join("images");
        std::fs::write(images.join(format!("{}.mp4", ids[2])), "film").unwrap();
        put_back_without(&data, &ids[1..]);
        let library = Library::new(data.clone());
        for (id, files) in [("pictures", 1), ("films", 0)] {
            let answer = answer(&library, &data, &data, None).unwrap();
            let part = answer["parts"].as_array().unwrap().iter().find(|part| part["id"] == id).unwrap().clone();
            assert_eq!(part["files"], files, "{id}");
            let asked = json!({"id": id, "files": part["files"], "stamp": part["stamp"]});
            assert_eq!(answer_delete(&library, &data, None, asked.as_object().unwrap()).unwrap().0, 200);
        }
        assert!(!images.join(format!("{}.png", ids[0])).exists());
        for name in [format!("{}.png", ids[1]), format!("{}-thumb.jpg", ids[1]), format!("{}.png", ids[2]), format!("{}.mp4", ids[2])] {
            assert!(images.join(&name).is_file(), "{name}");
        }
    }
}
