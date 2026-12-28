//! One film, sound or 3D model deleted on its own station, and brought back again. Pictures are not
//! deleted here: they are picked or rejected, and Settings deletes a whole kind (storage.rs).
//!
//! The files go into the Recycle Bin, as those of a whole kind do, and the record is marked gone,
//! so that the statistics keep counting it (`Library::forget`). For the page's "Undo" a hard link of
//! each file stays aside in `tmp/deleted/<token>`: it takes no room while the bin holds the file, and
//! the last KEPT_ASIDE deletions have one until the program is started again.

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::adding::{files_of, token};
use super::{Library, State, Trouble};
use crate::{py, recycle};

/// The deletions that can be undone on the page: more than it has room for notices.
const KEPT_ASIDE: usize = 5;

fn aside(data: &Path) -> PathBuf {
    data.join("tmp").join("deleted")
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

/// The files a second time under `folder`; without one of them, none.
fn put_aside(files: &[PathBuf], folder: &Path) -> bool {
    let keep = |file: &PathBuf| {
        let there = folder.join(file.file_name().unwrap_or_default());
        std::fs::hard_link(file, &there).or_else(|_| std::fs::copy(file, &there).map(|_| ()))
    };
    let kept = std::fs::create_dir_all(folder).and_then(|()| files.iter().try_for_each(keep)).is_ok();
    if !kept {
        let _ = std::fs::remove_dir_all(folder);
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

/// Those of `ids` and what is lost to others with them: a film whose start, voice or motion is one of
/// them can no longer be joined with it, nor made in full again.
fn used_by(state: &State, ids: &[String]) -> usize {
    let of_these = |value: Option<&Value>| value.and_then(Value::as_str).is_some_and(|one| ids.iter().any(|id| id == one));
    state
        .in_order()
        .filter(|(id, rec)| !rec.gone && rec.medium == "film" && rec.is_draft() && !ids.contains(id))
        .filter(|(_, rec)| rec.params().is_some_and(|params| ["after", "voice", "voice2", "motion_from"].into_iter().any(|key| of_these(params.get(key)))))
        .count()
}

impl Library {
    /// POST /library/delete {"id", "sure"}: a film, a sound or a 3D model, with the versions made of
    /// it. What the user should know before is asked back once: `ask`, the number of its `versions`
    /// and of the films that `use` it. `busy` says whether a job that waits or runs takes it.
    pub fn answer_delete(&self, body: &Map<String, Value>, busy: &dyn Fn(&str) -> bool) -> Result<(u16, Value), Trouble> {
        let id = body.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let found = self.with(|state| {
            let Some(rec) = state.live(&id) else { return Ok(None) };
            let mut ids = vec![id.clone()];
            ids.extend(state.in_order().filter(|(_, one)| !one.gone && !one.is_draft() && one.parent == id && one.medium == rec.medium).map(|(id, _)| id.clone()));
            let used = used_by(state, &ids);
            Ok(Some((rec.medium, ids, used)))
        })?;
        let Some((medium, ids, used)) = found else {
            return Ok((404, json!({"error": "It is no longer in the library."})));
        };
        if medium == "picture" {
            return Ok((400, json!({"error": "Only a video, a sound or a 3D model is deleted here."})));
        }
        if ids.iter().any(|id| busy(id)) {
            return Ok((409, json!({"error": "The work in progress uses it. Wait until that ends, or cancel it first."})));
        }
        if (ids.len() > 1 || used > 0) && body.get("sure") != Some(&json!(true)) {
            return Ok((200, json!({"ask": {"versions": ids.len() - 1, "used": used}})));
        }
        let files: Vec<PathBuf> = ids.iter().flat_map(|id| files_of(&self.folder, id)).filter(|file| file.is_file()).collect();
        let undo = token();
        let folder = aside(&self.folder).join(&undo);
        let kept = put_aside(&files, &folder);
        let binned = files.iter().all(|file| recycle::takes(file));
        let left = recycle::delete(&files, recycle::there());
        if !left.is_empty() && kept {
            // Another program holds a part of it: whole again, or a film without its cover would stay.
            put_back(&folder, &self.folder.join("images"));
            return Ok(py::not_deleted());
        }
        self.forget(&ids)?;
        let_go(&self.folder);
        Ok((200, json!({"deleted": ids, "binned": binned, "undo": if kept { undo } else { String::new() }})))
    }

    /// POST /library/restore {"undo"}: what a deletion took, back in the library as it was.
    pub fn answer_restore(&self, body: &Map<String, Value>) -> Result<(u16, Value), Trouble> {
        let undo = body.get("undo").and_then(Value::as_str).filter(|undo| undo.len() == 32 && undo.bytes().all(|byte| byte.is_ascii_hexdigit()));
        let folder = undo.map(|undo| aside(&self.folder).join(undo)).filter(|folder| folder.is_dir());
        let Some(folder) = folder else {
            return Ok((404, json!({"error": "It can no longer be brought back here. Look in the Recycle Bin."})));
        };
        if !put_back(&folder, &self.folder.join("images")) {
            return Ok(py::not_saved());
        }
        self.come_back()?;
        Ok((200, json!({})))
    }
}
