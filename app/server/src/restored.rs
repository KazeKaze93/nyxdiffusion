//! The library put back from a daily copy, and the pictures made after that copy: they lie in images/
//! and the base does not know them. GET /library/restored says so, POST /library/restored/seen is the
//! user's "I have read it", POST /library/restored/return takes them into the library again under the
//! ids they have, from what their own files say.
//!
//! The engine writes FILE when it puts the base back (nyxdiffusion/library.py `_note_restored`):
//! {"day": "2026-12-29", "at": 1798600000.0, "seen": false}; "day" is "" where there was no copy and a
//! new base was begun. It stays: the drafts made before "at" are never pruned, for the base lost what was picked
//! since the copy. Of one that is damaged the time it was written stands for "at".
//!
//! What the files do not say (what was picked, the batches, which picture was a version of which) is not
//! made up: each comes back as a picture of its own that was brought in, so nothing deletes it by itself.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, MutexGuard};
use std::time::SystemTime;

use serde_json::{json, Map, Value};

use crate::importing::{self, Given, Named};
use crate::library::{self, picture_file, Library, Trouble};
use crate::{cutting, film, film_import, picture_read, py, rereading, sound_import};

const FILE: &str = "restored.json";
/// Pictures brought back in one transaction.
const PART: usize = 200;
/// Pictures brought back stand together in batches of this many: Results show the newest batches whole.
const SHEET: usize = 24;

struct Note {
    day: String,
    at: f64,
    seen: bool,
}

fn seconds(time: SystemTime) -> f64 {
    time.duration_since(SystemTime::UNIX_EPOCH).map_or(0.0, |since| since.as_secs_f64())
}

fn note(data: &Path) -> Option<Note> {
    let path = data.join(FILE);
    let written = seconds(std::fs::metadata(&path).ok()?.modified().ok()?);
    let said = std::fs::read(&path).ok().and_then(|raw| serde_json::from_slice::<Value>(&raw).ok()).unwrap_or(Value::Null);
    let at = said["at"].as_f64();
    Some(Note { day: said["day"].as_str().unwrap_or_default().to_string(), at: at.unwrap_or(written), seen: said["seen"] == true })
}

/// When the base was last put back, 0 for never: no draft from before is thrown away by itself.
pub fn at(data: &Path) -> f64 {
    note(data).map_or(0.0, |note| note.at)
}

/// A picture on the disk that the base does not know.
pub struct Lost {
    pub id: String,
    /// When its file was written.
    made: f64,
    medium: &'static str,
}

/// The pictures from before the base was put back that it does not know, the oldest first. What is
/// being made now is newer than that, and never among them.
pub fn lost(library: &Library, data: &Path) -> Result<Vec<Lost>, Trouble> {
    let Some(note) = note(data) else { return Ok(Vec::new()) };
    let (mut pictures, mut beside) = (Vec::new(), HashSet::new());
    for entry in std::fs::read_dir(data.join("images")).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some((id, ending)) = name.split_at_checked(32).filter(|(id, _)| id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))) else { continue };
        match ending {
            ".png" => pictures.push((id.to_string(), entry)),
            ".mp4" | ".flac" | ".glb" => {
                beside.insert(name);
            }
            _ => {}
        }
    }
    let known = library.known_ids()?;
    let mut found: Vec<Lost> = pictures
        .into_iter()
        .filter(|(id, _)| !known.contains(id))
        .filter_map(|(id, entry)| Some((id, seconds(entry.metadata().ok()?.modified().ok()?))))
        .filter(|(_, made)| *made <= note.at)
        .map(|(id, made)| {
            let has = |ending: &str| beside.contains(&format!("{id}.{ending}"));
            let medium = if has("mp4") { "film" } else if has("flac") { "sound" } else if has("glb") { "mesh" } else { "picture" };
            Lost { id, made, medium }
        })
        .collect();
    found.sort_by(|a, b| a.made.total_cmp(&b.made).then_with(|| a.id.cmp(&b.id)));
    Ok(found)
}

/// How a file is read here, as for a picture taken in (importing.rs).
pub struct Reader<'a> {
    pub data: &'a Path,
    pub clean: &'a dyn Fn(&Value) -> Value,
    pub named: Named<'a>,
    pub ffmpeg: Option<PathBuf>,
}

/// What ffmpeg says of a file.
fn told_of(ffmpeg: &Path, file: &Path) -> Option<String> {
    let said = film::finished(film::quiet(&mut Command::new(ffmpeg)).arg("-hide_banner").args(film::FROM_OUTSIDE).arg("-i").arg(file).stdin(Stdio::null())).ok()?;
    Some(String::from_utf8_lossy(&said.stderr).into_owned())
}

/// The corners and the faces of a .glb, from its own description.
fn shape_of(file: &Path) -> Option<Value> {
    use std::io::Read;
    let mut from = std::fs::File::open(file).ok()?;
    let mut head = [0u8; 20];
    from.read_exact(&mut head).ok()?;
    if &head[..4] != b"glTF" || &head[16..] != b"JSON" {
        return None;
    }
    let mut text = Vec::new();
    from.take(u64::from(u32::from_le_bytes([head[12], head[13], head[14], head[15]])).min(1 << 26)).read_to_end(&mut text).ok()?;
    let made: Value = serde_json::from_slice(&text).ok()?;
    let count = |at: &Value| at.as_u64().and_then(|at| made["accessors"][at as usize]["count"].as_u64());
    let (mut vertices, mut corners) = (0, 0);
    for part in made["meshes"].as_array()?.iter().filter_map(|mesh| mesh["primitives"].as_array()).flatten() {
        let own = count(&part["attributes"]["POSITION"])?;
        vertices += own;
        corners += count(&part["indices"]).unwrap_or(own);
    }
    Some(json!({"vertices": vertices, "faces": corners / 3}))
}

impl Reader<'_> {
    /// The record of one, from its own files; None where they cannot be read, and then they stay as they are.
    fn record(&self, one: &Lost, sheet: &str) -> Option<Map<String, Value>> {
        let picture = picture_file(self.data, &one.id, false);
        let (texts, size) = rereading::head_of(&picture)?;
        if !library::can_remake(&picture) {
            return None;
        }
        let beside = |ending: &str| self.data.join("images").join(format!("{}.{ending}", one.id));
        let hundredth = |value: f64| (value * 100.0).round() / 100.0;
        let about = match one.medium {
            "film" => {
                let seen = film_import::seen(&told_of(self.ffmpeg.as_deref()?, &beside("mp4"))?)?;
                let long = seen.seconds?;
                Some(("video", "mp4", json!({"frames": (long * seen.fps).round() as u64, "fps": (seen.fps * 1000.0).round() / 1000.0, "seconds": hundredth(long), "sound": !seen.sound.is_empty()})))
            }
            "sound" => {
                let said = told_of(self.ffmpeg.as_deref()?, &beside("flac"))?;
                let (rate, channels) = sound_import::stream_of(&said)?;
                Some(("audio", "flac", json!({"seconds": hundredth(cutting::probed(&said).seconds?), "rate": rate, "channels": channels})))
            }
            "mesh" => Some(("mesh", "glb", shape_of(&beside("glb"))?)),
            _ => None,
        };
        let said = importing::said(texts.get("parameters").unwrap_or("").to_string(), texts.get("prompt"), size, self.clean, self.named, json!(1), &Given::default());
        let mut params = said.params;
        if about.is_some() {
            // The rest of these would be what a picture is asked for with.
            params.retain(|key, _| said.keys.contains(key));
        } else {
            params.extend(picture_read::own_of(&texts));
        }
        let name = about.as_ref().map_or(String::new(), |(_, ending, _)| format!("{}.{ending}", &one.id[..8]));
        params.insert("imported".into(), json!(name));
        let mut record = json!({"id": one.id, "sheet": sheet, "created": one.made, "width": size.0, "height": size.1, "params": params,
                                "picked": false, "rejected": false, "station": "pick", "kind": "draft", "parent": "", "found": true});
        if let Some((key, _, about)) = about {
            record[key] = about;
        }
        record.as_object().cloned()
    }
}

#[derive(Default)]
struct Kept {
    /// "" (not asked yet), returning, done or failed.
    state: &'static str,
    done: usize,
    total: usize,
    back: usize,
    unread: usize,
    error: String,
    stop: bool,
}

#[derive(Default)]
pub struct Returning(Mutex<Kept>);

impl Returning {
    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// GET /library/restored. "day" is null when the base was never put back.
    pub fn told(&self, library: &Library, data: &Path) -> Result<Value, Trouble> {
        let mut answer = {
            let kept = self.kept();
            json!({"day": null, "seen": true, "found": 0, "others": 0, "state": kept.state, "done": kept.done, "total": kept.total, "back": kept.back, "unread": kept.unread, "error": kept.error})
        };
        let Some(note) = note(data) else { return Ok(answer) };
        answer["day"] = json!(note.day);
        answer["seen"] = json!(note.seen);
        if answer["state"] != "returning" {
            let lost = lost(library, data)?;
            answer["found"] = json!(lost.len());
            answer["others"] = json!(lost.iter().filter(|one| one.medium != "picture").count());
        }
        Ok(answer)
    }

    /// It begins: false while it goes on already.
    pub fn begin(&self) -> bool {
        let mut kept = self.kept();
        if kept.state == "returning" {
            return false;
        }
        *kept = Kept { state: "returning", ..Kept::default() };
        true
    }

    /// What was read so far is brought back, the rest stays as it is.
    pub fn stop(&self) {
        self.kept().stop = true;
    }

    /// All that is lost taken back, on a thread of its own. Broken off half-way, what is not back yet is
    /// lost as before and can be asked for again.
    pub fn run(&self, library: &Library, reader: &Reader) {
        let done = self.returned(library, reader);
        let mut kept = self.kept();
        kept.state = if done.is_ok() { "done" } else { "failed" };
        if let Err(why) = done {
            eprintln!("Bringing the pictures back broke off: {why:?}");
            kept.error = "The library could not be written. The pictures brought back so far are in it, the rest are still on the disk: try again.".into();
        }
    }

    fn returned(&self, library: &Library, reader: &Reader) -> Result<(), Trouble> {
        let lost = lost(library, reader.data)?;
        self.kept().total = lost.len();
        let mut sheets: std::collections::HashMap<&str, (String, usize)> = std::collections::HashMap::new();
        for part in lost.chunks(PART) {
            let (mut records, mut looked) = (Vec::new(), 0);
            for one in part {
                if self.kept().stop {
                    break;
                }
                looked += 1;
                let sheet = sheets.entry(one.medium).or_default();
                if sheet.1.is_multiple_of(SHEET) {
                    sheet.0 = library::token();
                }
                if let Some(record) = reader.record(one, &sheet.0) {
                    sheet.1 += 1;
                    records.push(record);
                }
                self.kept().done += 1;
            }
            let unread = looked - records.len();
            let back = library.bring_back(records)?;
            let mut kept = self.kept();
            kept.back += back;
            kept.unread += unread;
            if kept.stop {
                break;
            }
        }
        Ok(())
    }
}

/// POST /library/restored/seen.
pub fn answer_seen(data: &Path) -> (u16, Value) {
    let Some(note) = note(data) else { return (200, json!({})) };
    match py::write_whole(&data.join(FILE), &py::dumps(&json!({"day": note.day, "at": note.at, "seen": true}))) {
        Ok(()) => (200, json!({})),
        Err(_) => py::not_saved(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::safety::{add, base, begun, made, put_back_without};
    use crate::library::Keep;

    const WORDS: &str = "a red lamp, soft light\nNegative prompt: blur\nSteps: 20, Sampler: Euler, CFG scale: 7, Seed: 12345678901, Size: 16x16, Model: lamp";

    fn back(library: &Library, data: &Path) -> Value {
        let returning = Returning::default();
        assert!(returning.begin() && !returning.begin(), "one at a time");
        let reader = Reader { data, clean: &|given| given.clone(), named: &|_, name| name.as_str().map(str::to_string), ffmpeg: None };
        returning.run(library, &reader);
        returning.told(library, data).unwrap()
    }

    fn glb(path: &Path) {
        let text = br#"{"accessors":[{"count":8},{"count":36}],"meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}]}  "#;
        let mut data = b"glTF\x02\0\0\0\0\0\0\0".to_vec();
        data.extend((text.len() as u32).to_le_bytes());
        data.extend(b"JSON");
        data.extend(text);
        std::fs::write(path, data).unwrap();
    }

    /// [SAFE-024] The pictures made after the copy lay on the disk, and nothing brought them back.
    #[test]
    fn pictures_the_base_lost_come_back_as_their_files_say() {
        let (data, library) = begun("restored-back");
        assert_eq!(Returning::default().told(&library, &data).unwrap()["day"], Value::Null, "never put back");
        let kept = add(&library, "s", "draft", "").unwrap();
        let params = json!({"prompt": "a red lamp, soft light", "own": {"prompt": "a red lamp", "negative": ""}, "cards": [{"source": "pack", "name": "Soft"}]});
        let keep = Keep { sheet: "t", infotext: WORDS, kind: "draft", parent: "", made_from: "", took: None };
        let one = library.add(&made(9), params.as_object().unwrap().clone(), &keep, &|_, _| None).unwrap()["id"].as_str().unwrap().to_string();
        let ids: Vec<String> = std::iter::once(one.clone()).chain((0..3).map(|_| add(&library, "t", "draft", "").unwrap())).collect();
        let images = data.join("images");
        glb(&images.join(format!("{}.glb", ids[1])));
        std::fs::write(images.join(format!("{}.mp4", ids[2])), "not a film").unwrap();
        let whole = std::fs::read(images.join(format!("{}.png", ids[3]))).unwrap();
        std::fs::write(images.join(format!("{}.png", ids[3])), &whole[..whole.len() - 6]).unwrap();
        std::fs::write(images.join("holiday.png"), "somebody's own").unwrap();
        let names = || {
            let mut all: Vec<_> = std::fs::read_dir(&images).unwrap().flatten().map(|entry| (entry.file_name(), entry.metadata().unwrap().len())).collect();
            all.sort();
            all
        };
        let before = names();
        put_back_without(&data, &ids);
        let library = Library::new(data.clone());
        let fresh = add(&library, "new", "draft", "").unwrap();
        let told = Returning::default().told(&library, &data).unwrap();
        assert_eq!((&told["day"], &told["seen"], &told["found"], &told["others"]), (&json!("2026-12-29"), &json!(false), &json!(4), &json!(2)));

        let told = back(&library, &data);
        assert_eq!((&told["state"], &told["back"], &told["unread"], &told["found"]), (&json!("done"), &json!(2), &json!(2), &json!(2)));
        let record = library.record(&one).unwrap().unwrap();
        assert_eq!((&record["params"]["prompt"], &record["params"]["negative"], &record["params"]["seed"]), (&json!("a red lamp, soft light"), &json!("blur"), &json!(12345678901u64)));
        assert_eq!((&record["params"]["own"]["prompt"], &record["params"]["cards"]), (&json!("a red lamp"), &json!([{"source": "pack", "name": "Soft"}])));
        assert_eq!((&record["width"], &record["picked"], &record["kind"], &record["found"]), (&json!(16), &json!(false), &json!("draft"), &json!(true)));
        assert!(record["created"].as_f64().unwrap() < library.record(&fresh).unwrap().unwrap()["created"].as_f64().unwrap(), "when it was made");
        assert_eq!(library.record(&ids[1]).unwrap().unwrap()["mesh"], json!({"vertices": 8, "faces": 12}));
        assert!(library.record(&kept).unwrap().is_some());
        let now: Vec<_> = names().into_iter().filter(|(name, _)| !name.to_string_lossy().starts_with(&fresh)).collect();
        assert_eq!(now, before, "nothing is deleted or written over");
        assert_eq!(back(&library, &data)["back"], 0, "once");

        // Batches made since push none of them out.
        for n in 0..crate::library::KEEP_SHEETS + 2 {
            add(&library, &format!("more{n}"), "draft", "").unwrap();
        }
        std::fs::remove_file(data.join(FILE)).unwrap();
        add(&library, "last", "draft", "").unwrap();
        assert!(library.record(&one).unwrap().is_some());
    }

    /// [SAFE-024] A base that refuses the write costs nothing: the rest comes with the next try.
    #[test]
    fn a_return_that_breaks_off_is_done_the_next_time() {
        let (data, library) = begun("restored-refused");
        let ids: Vec<String> = (0..PART + 30).map(|_| add(&library, "t", "draft", "").unwrap()).collect();
        put_back_without(&data, &ids);
        let library = Library::new(data.clone());
        base(&data).execute_batch("CREATE TRIGGER refuse BEFORE INSERT ON records WHEN (SELECT count(*) FROM records) >= 200 BEGIN SELECT RAISE(ABORT, 'no room'); END").unwrap();
        let told = back(&library, &data);
        assert_eq!((&told["state"], &told["back"], &told["found"]), (&json!("failed"), &json!(PART), &json!(30)));
        assert!(!told["error"].as_str().unwrap().is_empty());
        base(&data).execute_batch("DROP TRIGGER refuse").unwrap();
        let told = back(&library, &data);
        assert_eq!((&told["state"], &told["back"], &told["found"]), (&json!("done"), &json!(30), &json!(0)));
        assert_eq!(library.of_medium("picture").unwrap().len(), PART + 30);
        let most = base(&data).query_row("SELECT max(n) FROM (SELECT count(*) AS n FROM records GROUP BY sheet)", [], |row| row.get::<_, usize>(0)).unwrap();
        assert_eq!(most, SHEET);
    }

    /// [SAFE-024] Stopped, the rest waits for the next time.
    #[test]
    fn a_return_that_is_stopped_leaves_the_rest_to_be_asked_for() {
        let (data, library) = begun("restored-stopped");
        let ids: Vec<String> = (0..PART + 5).map(|_| add(&library, "t", "draft", "").unwrap()).collect();
        put_back_without(&data, &ids);
        let library = Library::new(data.clone());
        let returning = Returning::default();
        assert!(returning.begin());
        let asked = std::cell::Cell::new(0);
        let clean = |given: &Value| {
            asked.set(asked.get() + 1);
            if asked.get() == 7 {
                returning.stop();
            }
            given.clone()
        };
        returning.run(&library, &Reader { data: &data, clean: &clean, named: &|_, _| None, ffmpeg: None });
        let told = returning.told(&library, &data).unwrap();
        assert_eq!((&told["state"], &told["back"], &told["unread"], &told["found"]), (&json!("done"), &json!(7), &json!(0), &json!(PART - 2)));
        assert_eq!(back(&library, &data)["found"], 0);
    }

    /// [SAFE-023] Said until it was seen; a note that cannot be read still keeps the drafts.
    #[test]
    fn a_note_is_seen_once_and_a_damaged_one_keeps_the_drafts() {
        let (data, library) = begun("restored-note");
        assert_eq!((at(&data), answer_seen(&data).0, data.join(FILE).exists()), (0.0, 200, false));
        put_back_without(&data, &[]);
        let was = at(&data);
        assert_eq!(answer_seen(&data).0, 200);
        let told = Returning::default().told(&library, &data).unwrap();
        assert_eq!((&told["seen"], &told["day"], at(&data)), (&json!(true), &json!("2026-12-29"), was));
        std::fs::write(data.join(FILE), "{torn").unwrap();
        assert!((at(&data) - py::seconds_now()).abs() < 60.0);
    }
}
