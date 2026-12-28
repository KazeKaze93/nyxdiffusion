//! Values of the records of pictures brought in, changed and put back (rereading.rs).

use std::collections::{BTreeMap, HashSet};

use serde_json::{json, Map, Value};

use super::adding::save;
use super::{whole, Library, Rec, Trouble};
use crate::lockfile::Held;

/// What a picture's params get: a value, or None for one that goes.
pub type Patch = BTreeMap<String, Option<Value>>;

/// A picture by its id, with its whole record.
pub type Whole = (String, Map<String, Value>);

/// Under this key a record keeps the values it had before it was first read anew, null for one it
/// had not, and the run that changed it last.
const FORMER: &str = "reread";
const PART: usize = 500;

fn is_brought_in(rec: &Rec) -> bool {
    !rec.gone && rec.imported && rec.medium == "picture" && rec.is_draft()
}

fn has_former(rec: &Rec) -> bool {
    !rec.gone && rec.body.as_ref().is_some_and(|body| body.contains_key(FORMER))
}

/// The params with the patch on them, and the former values noted in the record.
fn patched(record: &mut Map<String, Value>, run: &str, patch: &Patch) {
    let mut was = record.get(FORMER).and_then(|former| former.get("was")).and_then(Value::as_object).cloned().unwrap_or_default();
    let Some(Value::Object(params)) = record.get_mut("params") else { return };
    for (key, value) in patch {
        let old = match value {
            Some(value) => params.insert(key.clone(), value.clone()),
            None => params.shift_remove(key),
        };
        // The first ones stay: they are what the picture came with.
        was.entry(key.clone()).or_insert(old.unwrap_or(Value::Null));
    }
    record.insert(FORMER.into(), json!({"run": run, "was": was}));
}

impl Library {
    /// The pictures brought in from outside, in their order: all, or those of `asked`.
    pub fn brought_in(&self, asked: Option<&[String]>) -> Result<Vec<String>, Trouble> {
        let asked = asked.map(|ids| ids.iter().collect::<HashSet<_>>());
        self.with(|state| Ok(state.in_order().filter(|(id, rec)| is_brought_in(rec) && asked.as_ref().is_none_or(|asked| asked.contains(id))).map(|(id, _)| id.clone()).collect()))
    }

    /// The records of these pictures still there, whole.
    pub fn records(&self, ids: &[String]) -> Result<Vec<Whole>, Trouble> {
        self.with(|state| Ok(ids.iter().filter_map(|id| Some((id.clone(), whole(state.live(id)?)))).collect()))
    }

    /// These values into these pictures, all in one transaction; how many there still were.
    pub fn patch<'a>(&self, run: &str, patches: impl Iterator<Item = (&'a String, &'a Patch)>) -> Result<usize, Trouble> {
        let _held = Held::take(self.folder.join("library.db.lock"));
        self.with(|state| {
            let rows: Vec<_> = patches
                .filter_map(|(id, patch)| {
                    let rec = state.live(id)?;
                    let mut record = whole(rec);
                    patched(&mut record, run, patch);
                    Some((id.clone(), rec.seq, record))
                })
                .collect();
            let many = rows.len();
            if many > 0 {
                save(state, rows, &[])?;
            }
            Ok(many)
        })
    }

    /// How many pictures have former values to go back to.
    pub fn with_former(&self) -> Result<usize, Trouble> {
        self.with(|state| Ok(state.in_order().filter(|(_, rec)| has_former(rec)).count()))
    }

    /// The former values back: of the pictures the run `run` changed, or of all when it is "".
    pub fn unpatch(&self, run: &str) -> Result<usize, Trouble> {
        let ids: Vec<String> = self.with(|state| {
            let of_run = |rec: &Rec| run.is_empty() || rec.body.as_ref().is_some_and(|body| body[FORMER]["run"] == run);
            Ok(state.in_order().filter(|(_, rec)| has_former(rec) && of_run(rec)).map(|(id, _)| id.clone()).collect())
        })?;
        let mut back = 0;
        for part in ids.chunks(PART) {
            let _held = Held::take(self.folder.join("library.db.lock"));
            back += self.with(|state| {
                let rows: Vec<_> = part
                    .iter()
                    .filter_map(|id| {
                        let rec = state.live(id)?;
                        let mut record = whole(rec);
                        let former = record.shift_remove(FORMER)?;
                        let params = record.get_mut("params")?.as_object_mut()?;
                        for (key, value) in former.get("was")?.as_object()? {
                            if value.is_null() {
                                params.shift_remove(key);
                            } else {
                                params.insert(key.clone(), value.clone());
                            }
                        }
                        Some((id.clone(), rec.seq, record))
                    })
                    .collect();
                let many = rows.len();
                if many > 0 {
                    save(state, rows, &[])?;
                }
                Ok(many)
            })?;
        }
        Ok(back)
    }
}
