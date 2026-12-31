//! One film, sound or 3D model deleted on its own station, one picture or the selected ones in the
//! library, and brought back again. Settings deletes a whole kind (storage.rs).
//!
//! The files go into the Recycle Bin, as those of a whole kind do, and the record is marked gone,
//! so that the statistics keep counting it (`Library::forget`). For the page's "Undo" a hard link of
//! each file stays aside in `tmp/deleted/<token>`: it takes no room while the bin holds the file, and
//! the last KEPT_ASIDE deletions have one until the program is started again.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::adding::{files_of, stop_here, token};
use super::{Library, Rec, State, Trouble};
use crate::{py, recycle};

/// The deletions that can be undone on the page: more than it has room for notices.
const KEPT_ASIDE: usize = 5;
/// From how many on it is asked first, whatever they are.
const MANY: usize = 10;

fn aside(data: &Path) -> PathBuf {
    data.join("tmp").join("deleted")
}

/// The folder of one deletion, None for what is no token of ours.
fn aside_of(data: &Path, undo: &str) -> Option<PathBuf> {
    (undo.len() == 32 && undo.bytes().all(|byte| byte.is_ascii_hexdigit())).then(|| aside(data).join(undo))
}

/// At a start of the server: no page is left that could undo a deletion.
pub fn clear_aside(data: &Path) {
    let _ = std::fs::remove_dir_all(aside(data));
}

/// The oldest deletions let go, the newest KEPT_ASIDE left.
fn let_go(data: &Path) {
    let folders = std::fs::read_dir(aside(data)).into_iter().flatten().flatten();
    let mut dated: Vec<_> = folders.map(|entry| (entry.metadata().and_then(|about| about.modified()).ok(), entry.path())).collect();
    dated.sort();
    for (_, folder) in dated.iter().take(dated.len().saturating_sub(KEPT_ASIDE)) {
        let _ = std::fs::remove_dir_all(folder);
    }
}

/// The files a second time under `folder`; without one of them, none of these is kept there. What the
/// parts before put there stays.
fn put_aside(files: &[PathBuf], folder: &Path) -> bool {
    let mut put = Vec::new();
    let mut keep = |file: &PathBuf| {
        let there = folder.join(file.file_name().unwrap_or_default());
        if !there.exists() {
            put.push(there.clone());
        }
        std::fs::hard_link(file, &there).or_else(|_| std::fs::copy(file, &there).map(|_| ()))
    };
    let kept = std::fs::create_dir_all(folder).and_then(|()| files.iter().try_for_each(&mut keep)).is_ok();
    if !kept {
        for there in put {
            let _ = std::fs::remove_file(there);
        }
        let _ = std::fs::remove_dir(folder); // when nothing else is there
    }
    kept
}

/// What was put aside, back in its place; what is there already stays. Whether all of it is there.
fn put_back(folder: &Path, images: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(folder) else { return false };
    let back = entries.flatten().all(|entry| {
        let place = images.join(entry.file_name());
        place.is_file() || std::fs::rename(entry.path(), &place).is_ok()
    });
    if back {
        let _ = std::fs::remove_dir_all(folder);
    }
    back
}

/// One that could not be deleted whole again, and nothing of it left aside.
fn keep_whole(folder: &Path, data: &Path, ids: &[String]) {
    for place in ids.iter().flat_map(|id| files_of(data, id)) {
        let kept = folder.join(place.file_name().unwrap_or_default());
        if !place.is_file() {
            let _ = std::fs::rename(&kept, &place);
        }
        let _ = std::fs::remove_file(&kept);
    }
}

/// What goes together: a picture, a film, a sound or a 3D model, with what was made of it.
struct Whole {
    ids: Vec<String>,
    /// The versions among them, without the variants nobody has chosen.
    versions: usize,
    /// The version that could go alone: the one asked for, or the newest.
    version: Option<String>,
    picked: bool,
    /// The file it was brought in from, "" for one made here: that is known by its seed.
    name: String,
    seed: String,
    busy: bool,
}

/// `asked` as what goes with each of them; those no longer there are passed over. `alone`: a version
/// goes without the picture it was made of. A film's, a sound's or a 3D model's full version always
/// does, when it is the one asked for.
fn wholes(state: &State, asked: &[String], alone: bool, in_use: &HashSet<String>) -> Vec<Whole> {
    let mut made: HashMap<&str, Vec<(&String, &Rec)>> = HashMap::new();
    for (id, rec) in state.in_order().filter(|(_, rec)| !rec.gone && !rec.is_draft() && !rec.parent.is_empty()) {
        made.entry(rec.parent.as_str()).or_default().push((id, rec));
    }
    let mut met = HashSet::new();
    let mut found = Vec::new();
    for id in asked {
        let Some(mut rec) = state.live(id) else { continue };
        let mut first = id;
        if rec.kind == "final" && rec.medium == "picture" && !alone {
            if let Some(draft) = state.live(&rec.parent) {
                (first, rec) = (&rec.parent, draft);
            }
        }
        if !met.insert(first) {
            continue;
        }
        let versions: Vec<&(&String, &Rec)> = made.get(first.as_str()).into_iter().flatten().filter(|(_, one)| one.medium == rec.medium).collect();
        let finals: Vec<&String> = versions.iter().filter(|(_, one)| one.kind == "final").map(|(id, _)| *id).collect();
        found.push(Whole {
            ids: std::iter::once(first).chain(versions.iter().map(|(id, _)| *id)).cloned().collect(),
            versions: finals.len(),
            version: if first == id { finals.last().map(|id| id.to_string()) } else { Some(id.clone()) },
            picked: rec.picked,
            name: rec.params().and_then(|params| params.get("imported")).and_then(Value::as_str).unwrap_or_default().to_string(),
            seed: rec.seed.clone(),
            // Half-way pictures are carried on by the job of their batch.
            busy: rec.body.as_ref().is_some_and(|body| super::truthy(body.get("early"))) && rec.sheet.as_str().is_some_and(|sheet| in_use.contains(sheet)),
        });
    }
    found
}

/// How many films and 3D models lose something with these: a film whose start, frame, voice or motion
/// is one of them can no longer be joined with it, nor made in full; a 3D model not made anew.
fn used_by(state: &State, ids: &HashSet<&String>) -> usize {
    state.in_order().filter(|(id, rec)| !ids.contains(id) && rec.takes().any(|one| ids.contains(one))).count()
}

/// How many sounds are said in the voice of one of these: no more can be said in it afterwards.
fn voiced_by(state: &State, ids: &HashSet<&String>) -> usize {
    state.in_order().filter(|(id, rec)| !rec.gone && !ids.contains(id) && ids.contains(&rec.voice)).count()
}

impl Library {
    /// POST /library/delete {"id" or "ids", "alone", "look", "sure", "forever", "lost", "undo"}: films, sounds, 3D
    /// models or pictures, each with the versions made of it; "alone": only the version asked for.
    ///
    /// What the user should know before is asked back once (`ask`; always with "look"), and done with "sure": how many
    /// `pictures`, their `versions`, the films and 3D models that `use` them, the sounds `voiced` by them, how many are `picked`, how
    /// many are `busy` (`in_use`: what the jobs that wait or run take) and stay; `forever`: the bin does
    /// not take them, and they go for good only with "forever"; `lost`: no copy for "Undo" can be laid
    /// aside either, and then only with "lost" too. The page sends many a part at a time,
    /// with the "undo" of the first, so that all come back together. Those that could not be deleted are
    /// `failed`, each whole as it was, with the reason and its name.
    ///
    /// `rev` beside the question is the library the user was told about, sent back as "since": when one of
    /// those that would go was written since (picked, or a new version of it made), it is asked anew (`changed`).
    pub fn answer_delete(&self, body: &Map<String, Value>, in_use: &HashSet<String>) -> Result<(u16, Value), Trouble> {
        let said = |key: &str| body.get(key) == Some(&json!(true));
        let one = body.get("id").and_then(Value::as_str);
        let asked: Vec<String> = match body.get("ids").and_then(Value::as_array) {
            Some(ids) => ids.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            None => one.map(str::to_string).into_iter().collect(),
        };
        let alone = said("alone");
        let since = body.get("since").and_then(Value::as_i64);
        let (all, used, voiced, rev, changed) = self.with(|state| {
            let mut all = wholes(state, &asked, alone, in_use);
            for whole in &mut all {
                if alone {
                    whole.ids.truncate(1);
                }
                whole.busy |= whole.ids.iter().any(|id| in_use.contains(id));
            }
            let going = all.iter().filter(|whole| !whole.busy).flat_map(|whole| &whole.ids).collect();
            let (used, voiced) = (used_by(state, &going), voiced_by(state, &going));
            let changed = since.map_or(Ok(false), |since| state.written_since(&going, since))?;
            Ok((all, used, voiced, state.rev, changed))
        })?;
        // Of several, one gone meanwhile is no failure of the others.
        let single = asked.len() < 2;
        if all.is_empty() && single {
            return Ok((404, json!({"error": "It is no longer in the library."})));
        }
        let (busy, going): (Vec<Whole>, Vec<Whole>) = all.into_iter().partition(|whole| whole.busy);
        if going.is_empty() && single {
            return Ok((409, json!({"error": "The work in progress uses it. Wait until that ends, or cancel it first."})));
        }
        let files_of_one = |whole: &Whole| -> Vec<PathBuf> { whole.ids.iter().flat_map(|id| files_of(&self.folder, id)).filter(|file| file.is_file()).collect() };
        let files: Vec<PathBuf> = going.iter().flat_map(&files_of_one).collect();
        let binned = recycle::takes(&files);
        let versions: usize = if alone { 0 } else { going.iter().map(|whole| whole.versions).sum() };
        let picked = going.iter().filter(|whole| whole.picked).count();
        let several = going.len() + busy.len() > 1;
        let tell = said("look") || versions > 0 || used > 0 || voiced > 0 || going.len() >= MANY || (several && (picked > 0 || !busy.is_empty()));
        let ask = |lost: bool| {
            let version = going[0].version.as_ref().filter(|_| !several && !alone);
            (200, json!({"ask": {"pictures": going.len(), "versions": versions, "used": used, "voiced": voiced, "picked": picked, "busy": busy.len(), "forever": !binned, "lost": lost, "version": version, "name": going[0].name, "seed": going[0].seed}, "rev": rev, "changed": changed}))
        };
        if !going.is_empty() && ((tell && !said("sure")) || (!binned && !said("forever")) || changed) {
            return Ok(ask(false));
        }

        // The first part of many begins what Undo brings back; the next ones add to it.
        let before = body.get("undo").and_then(Value::as_str);
        let undo = before.map_or_else(token, str::to_string);
        let folder = aside_of(&self.folder, &undo).filter(|folder| before.is_none() || folder.is_dir());
        let kept = folder.as_ref().is_some_and(|folder| put_aside(&files, folder));
        // Neither the bin nor "Undo" would have them: nothing goes before that is said.
        if !kept && !binned && !going.is_empty() && !said("lost") {
            return Ok(ask(true));
        }
        if !kept && folder.is_some() && before.is_some() && !said("lost") {
            // The page offers to bring all of them back: a part it could not bring back does not go.
            return Ok(py::not_saved());
        }
        let left: HashSet<PathBuf> = recycle::delete(&files, binned).into_iter().collect();
        stop_here("binned");
        let failure = |whole: &Whole, why: &str| json!({"id": whole.ids[0], "why": why, "name": whole.name, "seed": whole.seed});
        let mut failed: Vec<Value> = busy.iter().map(|whole| failure(whole, "busy")).collect();
        let named = going.first().map(|whole| (whole.name.clone(), whole.seed.clone())).unwrap_or_default();
        let (mut deleted, mut pictures) = (Vec::new(), 0);
        for whole in going {
            let own = if left.is_empty() { Vec::new() } else { files_of_one(&whole) };
            if own.iter().any(|file| left.contains(file)) {
                // Another program holds a part of it: whole again, or a film without its cover would stay.
                if let Some(folder) = folder.as_ref().filter(|_| kept) {
                    keep_whole(folder, &self.folder, &whole.ids);
                }
                failed.push(failure(&whole, "held"));
            } else {
                deleted.extend(whole.ids);
                pictures += 1;
            }
        }
        if deleted.is_empty() && before.is_none() {
            if let Some(folder) = &folder {
                let _ = std::fs::remove_dir_all(folder);
            }
            if single {
                return Ok(py::not_deleted());
            }
        }
        self.forget(&deleted)?;
        if before.is_none() {
            let_go(&self.folder);
        }
        // What stands for the picture once only a version of it is gone.
        let newest = if alone { self.newest_beside(&asked[0])? } else { None };
        let undo = if kept && (before.is_some() || !deleted.is_empty()) { undo } else { String::new() };
        Ok((200, json!({"deleted": deleted, "pictures": pictures, "failed": failed, "binned": binned, "undo": undo, "newest": newest, "name": named.0, "seed": named.1})))
    }

    /// The newest version still there of the picture `id` was a version of.
    fn newest_beside(&self, id: &str) -> Result<Option<String>, Trouble> {
        let parent = self.with(|state| Ok(state.get(id).map(|rec| rec.parent.clone())))?;
        parent.map_or(Ok(None), |parent| self.latest(&parent))
    }

    /// POST /library/restore {"undo"}: what a deletion took, back in the library as it was.
    pub fn answer_restore(&self, body: &Map<String, Value>) -> Result<(u16, Value), Trouble> {
        let folder = body.get("undo").and_then(Value::as_str).and_then(|undo| aside_of(&self.folder, undo)).filter(|folder| folder.is_dir());
        let Some(folder) = folder else {
            return Ok((404, json!({"error": "It can no longer be brought back here. Look in the Recycle Bin."})));
        };
        let ids = std::fs::read_dir(&folder).into_iter().flatten().flatten();
        let ids: Vec<String> = ids.filter_map(|entry| entry.file_name().to_string_lossy().strip_suffix(".png").filter(|id| !id.contains('.')).map(str::to_string)).collect();
        if !put_back(&folder, &self.folder.join("images")) {
            return Ok(py::not_saved());
        }
        self.come_back()?;
        Ok((200, json!({"restored": ids})))
    }
}
