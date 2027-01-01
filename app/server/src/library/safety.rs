//! What a write that fails, a file another program holds and a program that dies half-way may cost:
//! nothing of the user's. The engine's side has the same in tests/test_data_safety.py.

use std::fs;
use std::path::{Path, PathBuf};

use super::*;
use crate::pictures::{self, Pixels};

const RED: u8 = 200;
const BLUE: u8 = 30;

pub(crate) fn made(colour: u8) -> Made {
    Made { rgb: Pixels::new(16, 16, 3, vec![colour; 768]), alpha: None }
}

/// A library in a folder of its own, which keeps the drafts of the newest batches alone.
pub(crate) fn begun(name: &str) -> (PathBuf, Library) {
    let folder = crate::tests::scratch(name);
    std::fs::write(folder.join(crate::storage::FILE), format!("{{\"batches\": {KEEP_SHEETS}}}")).unwrap();
    base(&folder).execute_batch(&format!("{} PRAGMA user_version = 2;", include_str!("../../../../nyxdiffusion/library.sql"))).unwrap();
    (folder.clone(), Library::new(folder))
}

pub(crate) fn base(folder: &Path) -> Connection {
    Connection::open(folder.join("library.db")).unwrap()
}

pub(crate) fn add(library: &Library, sheet: &str, kind: &str, parent: &str) -> Result<String, Trouble> {
    let keep = Keep { sheet, infotext: "", kind, parent, made_from: "", took: None };
    library.add(&made(RED), Map::new(), &keep, &|_, _| None).map(|record| record["id"].as_str().unwrap().to_string())
}

/// As many batches of one draft as are kept.
fn full(library: &Library) -> Vec<String> {
    (0..KEEP_SHEETS).map(|n| add(library, &format!("s{n}"), "draft", "").unwrap()).collect()
}

fn gone(folder: &Path, id: &str) -> Option<bool> {
    base(folder).query_row("SELECT gone FROM records WHERE id = ?1", [id], |row| row.get(0)).ok()
}

fn refuse(folder: &Path, what: &str) {
    base(folder).execute_batch(&format!("CREATE TRIGGER refuse BEFORE {what} ON records BEGIN SELECT RAISE(ABORT, 'no room'); END")).unwrap();
}

fn names(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(folder.join("images")).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

/// The file open as another program holds it: it can be read, neither replaced nor deleted.
#[cfg(windows)]
pub(crate) fn held(path: &Path) -> fs::File {
    std::os::windows::fs::OpenOptionsExt::share_mode(fs::OpenOptions::new().read(true), 1).open(path).unwrap()
}

fn half_way(folder: &Path, library: &Library) -> String {
    let id = add(library, "s", "draft", "").unwrap();
    base(folder).execute_batch("UPDATE records SET body = json_set(body, '$.early', json('true')), rev = rev + 1; UPDATE counter SET rev = rev + 1").unwrap();
    fs::write(folder.join("images").join(format!("{id}.early")), "what it needs").unwrap();
    id
}

fn colour(folder: &Path, id: &str) -> u8 {
    pictures::open(&fs::read(picture_file(folder, id, false)).unwrap()).expect("whole").rgb.data[0]
}

/// [SAFE-002] The files of the oldest drafts went before the new batch was saved: when that failed, both were lost.
#[test]
fn a_batch_that_cannot_be_saved_costs_no_old_draft() {
    let (folder, library) = begun("safe-refused");
    let ids = full(&library);
    refuse(&folder, "INSERT");
    let before = names(&folder);
    assert!(add(&library, "newest", "draft", "").is_err());
    assert_eq!(names(&folder), before, "every old one, and nothing of the new one");
    assert_eq!(library.of_medium("picture").unwrap(), ids);
}

/// [SAFE-002] It was marked gone with its file still there, out of sight for good.
#[cfg(windows)]
#[test]
fn a_draft_that_cannot_be_deleted_is_not_marked_gone() {
    let (folder, library) = begun("safe-held");
    let ids = full(&library);
    let hold = held(&picture_file(&folder, &ids[0], false));
    add(&library, "a", "draft", "").unwrap();
    assert!(library.record(&ids[0]).unwrap().is_some());
    assert_eq!(gone(&folder, &ids[0]), Some(false));
    assert!(picture_file(&folder, &ids[0], true).is_file(), "whole");
    drop(hold);
    let hold = held(&picture_file(&folder, &ids[1], true));
    add(&library, "b", "draft", "").unwrap();
    assert_eq!((gone(&folder, &ids[0]), gone(&folder, &ids[1])), (Some(true), Some(true)));
    assert!(!picture_file(&folder, &ids[0], false).exists());
    drop(hold);
    add(&library, "c", "draft", "").unwrap();
    assert!(!picture_file(&folder, &ids[1], true).exists(), "the small copy goes with the next pruning");
    let left: i64 = base(&folder).query_row("SELECT count(*) FROM records WHERE body LIKE '%\"leaving\"%'", [], |row| row.get(0)).unwrap();
    assert_eq!(left, 0);
}

/// [SAFE-002] A job asked for with an old draft between the look at the jobs and the save keeps it.
#[test]
fn a_draft_a_job_took_meanwhile_stays() {
    let (folder, library) = begun("safe-taken");
    let ids = full(&library);
    let (asked, first) = (std::sync::atomic::AtomicUsize::new(0), ids[0].clone());
    library.ask_in_use(Box::new(move || if asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 { HashSet::new() } else { HashSet::from([first.clone()]) }));
    add(&library, "newest", "draft", "").unwrap();
    assert!(library.record(&ids[0]).unwrap().is_some());
    assert_eq!(gone(&folder, &ids[0]), Some(false));
    assert!(picture_file(&folder, &ids[0], false).is_file());
}

/// [SAFE-002] take_back and promote deleted the files before saving.
#[test]
fn a_version_not_taken_back_keeps_its_file() {
    let (folder, library) = begun("safe-back");
    let draft = add(&library, "s", "draft", "").unwrap();
    let last = add(&library, "s", "final", &draft).unwrap();
    let (one, two) = (add(&library, "s", "variant", &draft).unwrap(), add(&library, "s", "variant", &draft).unwrap());
    refuse(&folder, "UPDATE");
    assert!(library.take_back(&last, &draft).is_err());
    assert!(library.promote(&one, &draft).is_err());
    for id in [&last, &one, &two] {
        assert!(picture_file(&folder, id, false).is_file() && library.record(id).unwrap().is_some());
    }
    base(&folder).execute_batch("DROP TRIGGER refuse").unwrap();
    assert!(library.take_back(&last, &draft).unwrap());
    assert_eq!(library.promote(&one, &draft).unwrap().unwrap()["kind"], "final");
    for id in [&last, &two] {
        assert!(!picture_file(&folder, id, false).exists());
        assert_eq!(gone(&folder, id), None, "no row either");
    }
}

/// [SAFE-015] The picture was replaced before its record was saved.
#[test]
fn a_finished_picture_that_is_not_saved_leaves_the_half_way_one() {
    let (folder, library) = begun("safe-carried");
    let id = half_way(&folder, &library);
    let small = fs::read(picture_file(&folder, &id, true)).unwrap();
    let whole = |library: &Library| {
        assert_eq!(colour(&folder, &id), RED);
        assert_eq!(fs::read(picture_file(&folder, &id, true)).unwrap(), small);
        assert_eq!(library.record(&id).unwrap().unwrap()["early"], true);
        assert_eq!(names(&folder).len(), 3, "nothing left beside");
    };
    refuse(&folder, "UPDATE");
    assert!(library.carried_on(&id, &made(BLUE), None, &|_, _| None).is_err());
    whole(&library);
    base(&folder).execute_batch("DROP TRIGGER refuse").unwrap();
    #[cfg(windows)]
    for small in [true, false] {
        let hold = held(&picture_file(&folder, &id, small));
        assert!(library.carried_on(&id, &made(BLUE), None, &|_, _| None).is_err());
        drop(hold);
        whole(&library);
    }
    assert!(library.carried_on(&id, &made(BLUE), Some(2.0), &|_, _| None).unwrap().is_some());
    assert_eq!(colour(&folder, &id), BLUE);
    assert_eq!(names(&folder).len(), 2);
}

/// [SAFE-007] After ten seconds a write went on without the lock. The one refused says so and changes nothing.
#[cfg(windows)]
#[test]
fn a_write_without_the_lock_is_refused() {
    let (folder, library) = begun("safe-lock");
    let id = add(&library, "s", "draft", "").unwrap();
    let mark = |body: Value| library.answer_mark(body.as_object().unwrap());
    let other = Held::take(folder.join("library.db.lock"));
    let started = std::time::Instant::now();
    assert!(matches!(mark(json!({"id": id, "picked": true})), Err(Trouble::Busy)));
    assert!(started.elapsed() < Duration::from_secs(13), "the page does not hang");
    assert_eq!(library.record(&id).unwrap().unwrap()["picked"], false);
    drop(other);
    assert_eq!(mark(json!({"id": id, "picked": true})).unwrap().0, 200);
    let picked: bool = base(&folder).query_row("SELECT picked FROM records", [], |row| row.get(0)).unwrap();
    assert!(picked);
}

/// [SAFE-007] A program that went without the lock wrote in between: its change is not overwritten.
#[test]
fn a_write_over_a_change_not_seen_is_refused() {
    let (folder, library) = begun("safe-between");
    let id = add(&library, "s", "draft", "").unwrap();
    let done = library.with(|state| {
        let mut record = whole(state.live(&id).unwrap());
        record.insert("station".into(), json!("fix"));
        base(&folder).execute_batch("UPDATE records SET body = json_set(body, '$.picked', json('true')), picked = 1, rev = rev + 1; UPDATE counter SET rev = rev + 1").unwrap();
        adding::save(state, vec![(id.clone(), 1, record)], &[])
    });
    assert!(matches!(done, Err(Trouble::Busy)));
    let record = library.record(&id).unwrap().unwrap();
    assert_eq!((&record["picked"], &record["station"]), (&json!(true), &json!("pick")));
}

/// Run by the tests below in a process of its own, which ends at the step NYXD_DIE_AT.
#[test]
#[ignore]
fn child() {
    let Some(folder) = std::env::var_os("NYXD_DIE_IN").map(PathBuf::from) else { return };
    let library = Library::new(folder);
    let of = |kind: &str| library.with(|state| Ok(state.in_order().find(|(_, rec)| rec.kind == kind && (kind == "final" || rec.body.as_ref().is_some_and(|body| body.contains_key("early")))).map(|(id, rec)| (id.clone(), rec.parent.clone())))).unwrap();
    match std::env::var("NYXD_DIE_WHAT").unwrap().as_str() {
        "add" => drop(add(&library, "newest", "draft", "")),
        "delete" => drop(library.answer_delete(json!({"ids": library.of_medium("picture").unwrap()[..1], "sure": true, "forever": true}).as_object().unwrap(), &Default::default())),
        "carry" => drop(library.carried_on(&of("draft").unwrap().0, &made(BLUE), None, &|_, _| None)),
        _ => {
            let (version, parent) = of("final").unwrap();
            let _ = library.take_back(&version, &parent);
        }
    }
}

fn died(folder: &Path, what: &str, at: &str) -> Library {
    let done = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "library::safety::child", "--ignored"])
        .envs([("NYXD_DIE_WHAT", what), ("NYXD_DIE_AT", at)])
        .env("NYXD_DIE_IN", folder)
        .output()
        .unwrap();
    assert_eq!(done.status.code(), Some(77), "it came to {at}");
    Library::new(folder.to_path_buf())
}

/// [SAFE-002] Killed with the drafts marked and their files there, or some of them gone.
#[test]
fn a_program_that_dies_while_pruning_leaves_whole_drafts() {
    for at in ["saved", "cleared"] {
        let (folder, library) = begun("safe-died");
        full(&library);
        add(&library, "s0", "draft", "").unwrap(); // two in the oldest
        let again = died(&folder, "add", at);
        again.answer_library().unwrap();
        let live = again.of_medium("picture").unwrap();
        assert!(live.len() >= KEEP_SHEETS);
        assert_eq!(live.len() * 2, names(&folder).len(), "each with its two files, and no file besides");
        add(&again, "one more", "draft", "").unwrap();
        assert_eq!(names(&folder).len(), KEEP_SHEETS * 2, "the next pruning came to them");
    }
}

/// [SAFE-002] [SAFE-015] Killed at the steps of taking back a version and of finishing a half-way picture.
#[test]
fn a_program_that_dies_leaves_the_old_one_or_the_new_one() {
    for at in ["saved", "cleared"] {
        let (folder, library) = begun("safe-died-back");
        let draft = add(&library, "s", "draft", "").unwrap();
        let last = add(&library, "s", "final", &draft).unwrap();
        let again = died(&folder, "take back", at);
        again.answer_library().unwrap();
        assert_eq!((names(&folder).len(), gone(&folder, &last)), (2, None), "it was asked for: it is done");
    }
    for at in ["replaced", "saved"] {
        let (folder, library) = begun("safe-died-carried");
        let id = half_way(&folder, &library);
        let again = died(&folder, "carry", at);
        if again.record(&id).unwrap().unwrap().contains_key("early") {
            assert!(folder.join("images").join(format!("{id}.early")).is_file(), "it can go on");
            colour(&folder, &id);
            assert!(again.carried_on(&id, &made(BLUE), None, &|_, _| None).unwrap().is_some());
        }
        assert_eq!(colour(&folder, &id), BLUE);
    }
}

/// [SAFE-028] Killed between the file and the base: with the picture written and no record of it yet, and with
/// the files of a deletion gone and the record still there. Neither shows half a picture, nor costs another.
#[test]
fn a_program_that_dies_between_the_file_and_the_base() {
    let (folder, library) = begun("safe-died-written");
    let before = full(&library);
    let again = died(&folder, "add", "written");
    again.answer_library().unwrap();
    assert_eq!(again.of_medium("picture").unwrap(), before, "no old draft went for a batch that was never kept");
    assert!(before.iter().all(|id| picture_file(&folder, id, false).is_file()));
    assert_eq!(names(&folder).len(), before.len() * 2 + 2, "what was made lies there, to be found");

    std::env::set_var("NYXD_NO_BIN", "1");
    let (folder, library) = begun("safe-died-binned");
    let ids: Vec<String> = (0..2).map(|_| add(&library, "s", "draft", "").unwrap()).collect();
    let again = died(&folder, "delete", "binned");
    let shown = again.answer_library().unwrap().to_string();
    assert!(!shown.contains(&ids[0]) && shown.contains(&ids[1]), "{shown}");
    assert_eq!(again.of_medium("picture").unwrap(), ids[1..]);
    assert!(picture_file(&folder, &ids[1], false).is_file());
    // The file put back by hand: the picture is there again.
    let aside = fs::read_dir(folder.join("tmp/deleted")).unwrap().next().unwrap().unwrap().path();
    fs::copy(aside.join(format!("{}.png", ids[0])), picture_file(&folder, &ids[0], false)).unwrap();
    assert!(Library::new(folder).answer_library().unwrap().to_string().contains(&ids[0]));
}

/// [SAFE-013] Many are deleted a part at a time: when a second name could not be given to the files of a
/// later part, those of the first went too, with what Undo would have brought back.
#[test]
fn a_part_that_cannot_be_kept_for_undo_leaves_the_first() {
    std::env::set_var("NYXD_NO_BIN", "1");
    let (folder, library) = begun("undo-parts");
    let ids: Vec<String> = (0..2).map(|_| add(&library, "s", "draft", "").unwrap()).collect();
    let ask = |id: &str, undo: Option<&str>| {
        let mut body = json!({"ids": [id], "sure": true, "forever": true});
        if let Some(undo) = undo {
            body["undo"] = json!(undo);
        }
        library.answer_delete(body.as_object().unwrap(), &Default::default()).unwrap()
    };
    let (status, first) = ask(&ids[0], None);
    let undo = first["undo"].as_str().unwrap().to_string();
    assert_eq!((status, undo.len()), (200, 32));
    // A folder in the place of one of its files: neither a link nor a copy can be made.
    let way = folder.join("tmp/deleted").join(&undo).join(format!("{}-thumb.jpg", ids[1]));
    fs::create_dir_all(&way).unwrap();
    // Without the bin it is asked about first ([LIB-049]); with one it is refused ([LIB-050]).
    let (status, asked) = ask(&ids[1], Some(&undo));
    assert_eq!((status, &asked["ask"]["lost"], &asked["deleted"]), (200, &json!(true), &Value::Null));
    assert!(picture_file(&folder, &ids[1], false).is_file(), "not deleted: it could not be brought back");
    fs::remove_dir(&way).unwrap();
    assert_eq!(ask(&ids[1], Some(&undo)).0, 200);
    let (status, back) = library.answer_restore(json!({"undo": undo}).as_object().unwrap()).unwrap();
    assert_eq!((status, back["restored"].as_array().unwrap().len()), (200, 2));
    assert!(ids.iter().all(|id| picture_file(&folder, id, false).is_file()));
    let _ = fs::remove_dir_all(folder);
}

/// The base put back from an older copy, as nyxdiffusion/library.py does it: these pictures are on the
/// disk, and it never heard of them.
pub(crate) fn put_back_without(folder: &Path, ids: &[String]) {
    let db = base(folder);
    for id in ids {
        db.execute("DELETE FROM records WHERE id = ?1", [id]).unwrap();
        db.execute("DELETE FROM removed WHERE id = ?1", [id]).unwrap();
    }
    db.execute_batch("UPDATE counter SET rev = 0").unwrap();
    fs::write(folder.join("restored.json"), json!({"day": "2026-12-29", "at": crate::py::seconds_now() + 0.01, "seen": false}).to_string()).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(30));
}

/// [SAFE-020] Nothing done unasked touches a picture the base does not know: neither a new one, nor the
/// pruning, nor what a start clears.
#[test]
fn files_without_a_record_are_left_alone() {
    let (folder, library) = begun("safe-unknown");
    let lost = add(&library, "after the copy", "draft", "").unwrap();
    let images = folder.join("images");
    let ends = [".png", "-thumb.jpg", ".letter.json", ".mp4", ".flac", ".glb", ".depth.png", ".early"];
    for end in &ends[2..] {
        fs::write(images.join(format!("{lost}{end}")), "mine").unwrap();
    }
    put_back_without(&folder, std::slice::from_ref(&lost));
    let was: Vec<Vec<u8>> = ends.iter().map(|end| fs::read(images.join(format!("{lost}{end}"))).unwrap()).collect();
    let library = Library::new(folder.clone());
    library.answer_library().unwrap();
    for n in 0..KEEP_SHEETS + 3 {
        assert_ne!(add(&library, &format!("new{n}"), "draft", "").unwrap(), lost);
    }
    library.clear_up().unwrap();
    let now: Vec<Vec<u8>> = ends.iter().map(|end| fs::read(images.join(format!("{lost}{end}"))).unwrap()).collect();
    assert_eq!(now, was);
}

/// [SAFE-021] What was picked after the copy is not picked in it: the next batches threw such drafts away.
#[test]
fn drafts_of_a_base_put_back_are_not_pruned() {
    let (folder, library) = begun("safe-unpicked");
    let old = full(&library);
    put_back_without(&folder, &[]);
    let library = Library::new(folder.clone());
    let new: Vec<String> = (0..KEEP_SHEETS + 1).map(|n| add(&library, &format!("new{n}"), "draft", "").unwrap()).collect();
    for id in &old {
        assert!(picture_file(&folder, id, false).is_file() && library.record(id).unwrap().is_some());
    }
    assert!(library.record(&new[0]).unwrap().is_none(), "those made since go as ever");
    assert_eq!(library.outside(&[1]).unwrap()[0].0, KEEP_SHEETS - 1, "and the count of Storage says so");
}
