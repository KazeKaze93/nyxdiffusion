use super::*;
use std::collections::{BTreeMap, HashSet};

struct Desk {
    top: PathBuf,
    root: PathBuf,
    code: PathBuf,
}

impl Drop for Desk {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.top);
    }
}

/// A program with a library, its names in Russian and with spaces.
fn desk(name: &str) -> Desk {
    std::env::set_var("NYXD_NO_BIN", "1");
    let top = std::env::temp_dir().join(format!("nyxd-moving-{name}-{}", crate::new_id()));
    let desk = Desk { root: top.join("Ядро программы"), code: top.join("code"), top };
    let library = desk.root.join("Library");
    std::fs::create_dir_all(&desk.code).unwrap();
    for (name, text) in [("images/a.png", "one"), ("images/a-thumb.jpg", "small"), ("styles/Мои стили.csv", "name,prompt"), ("letter/Комикс 1/_edit/page_01.json", "{}"),
                         ("empty.json", ""), ("settings.json", "{\"a\": 1}"), ("page.json", "{}")] {
        put(&library.join(name), text);
    }
    std::fs::create_dir_all(library.join("themes")).unwrap();
    let db = rusqlite::Connection::open(library.join("library.db")).unwrap();
    db.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE t (x); INSERT INTO t VALUES (7)").unwrap();
    drop(db);
    desk
}

fn put(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// Everything in a folder but the marks of the move.
fn all(folder: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let (mut found, mut left) = (BTreeMap::new(), vec![folder.to_path_buf()]);
    while let Some(here) = left.pop() {
        for entry in std::fs::read_dir(here).into_iter().flatten().flatten() {
            let name = entry.path().strip_prefix(folder).unwrap().to_path_buf();
            if entry.path().is_dir() {
                left.push(entry.path());
            } else if !MARKS.iter().any(|mark| name == Path::new(mark)) {
                found.insert(name, std::fs::read(entry.path()).unwrap());
            }
        }
    }
    found
}

impl Desk {
    fn library(&self) -> PathBuf {
        self.root.join("Library")
    }

    fn there(&self) -> PathBuf {
        self.top.join("Новый диск").join("мои картинки")
    }

    fn move_to(&self, to: &Path) -> Result<PathBuf, String> {
        ask(&self.root, &self.code, to)?;
        run(&self.root, &Going::default())
    }

    fn here(&self) -> PathBuf {
        match find(&self.root) {
            Found::Here(folder) => folder,
            gone => panic!("{gone:?}"),
        }
    }
}

fn number(folder: &Path) -> i64 {
    rusqlite::Connection::open(folder.join("library.db")).unwrap().query_row("SELECT x FROM t", [], |row| row.get(0)).unwrap()
}

/// [STORAGE-028] The library goes whole to another folder, and the old copy only by its own yes.
#[test]
fn the_library_is_moved_and_the_old_copy_stays_until_it_is_removed() {
    let desk = desk("whole");
    let before = all(&desk.library());
    assert_eq!(desk.here(), desk.library());
    let look = look(&desk.root, &desk.code, &desk.there()).unwrap();
    assert_eq!((look.to.clone(), look.files), (desk.there(), before.len()));
    assert!(!desk.top.join("Новый диск").exists(), "a look leaves nothing");
    assert_eq!(desk.move_to(&desk.there()).unwrap(), desk.there());
    assert_eq!((desk.here(), wish(&desk.root)), (desk.there(), None));
    assert_eq!(all(&desk.there()), before);
    assert_eq!(all(&desk.library()), before, "the old one is as it was");
    assert!(desk.there().join("themes").is_dir(), "empty folders too");
    assert!(!desk.there().join(COPY).exists());
    let time = |folder: &Path| std::fs::metadata(folder.join("images/a.png")).unwrap().modified().unwrap();
    assert_eq!(time(&desk.library()), time(&desk.there()));
    assert!(tell(&desk.root) && !tell(&desk.root), "said once");

    // Another move waits for the old copy; its removal needs the number that was shown.
    assert!(super::look(&desk.root, &desk.code, &desk.top.join("third")).unwrap_err().contains("old copy"));
    let shown = old(&desk.root).unwrap();
    assert_eq!((shown.folder.clone(), shown.files), (desk.library(), before.len()));
    assert!(remove_old(&desk.root, shown.files - 1).is_err());
    assert_eq!(all(&desk.library()), before);
    // What came into the old folder after the move, or was changed there, is not the copy's.
    put(&desk.library().join("images/new.png"), "mine");
    put(&desk.library().join("settings.json"), "{\"a\": 2}");
    let shown = old(&desk.root).unwrap();
    assert_eq!(remove_old(&desk.root, shown.files).unwrap(), Removed { freed: shown.bytes, left: 0, changed: 1 });
    assert_eq!(all(&desk.library()).into_keys().collect::<Vec<_>>(), [PathBuf::from("images").join("new.png"), "settings.json".into()]);
    assert_eq!((all(&desk.there()), old(&desk.root), desk.here()), (before, None, desk.there()));
    assert_eq!(number(&desk.there()), 7);
}

/// [STORAGE-029] A move cut at any write, as by the power, a full disk or the program closed: before
/// the switch the old library is in use and whole, after it the new one. The next try ends it, and
/// giving up leaves nothing of the copy.
#[test]
fn a_move_cut_at_any_write_loses_nothing() {
    let mut steps = HashSet::new();
    for at in 0.. {
        let desk = desk("cut");
        let before = all(&desk.library());
        ask(&desk.root, &desk.code, &desk.there()).unwrap();
        let (count, hit) = (AtomicUsize::new(0), Mutex::new(None));
        let cut = run_with(&desk.root, &Going::default(), &|step, _| {
            if count.fetch_add(1, Ordering::SeqCst) == at {
                *hit.lock().unwrap() = Some(step.to_string());
                return Err(std::io::Error::from(ErrorKind::StorageFull));
            }
            Ok(())
        });
        let Some(step) = hit.into_inner().unwrap() else {
            assert!(cut.is_ok());
            break;
        };
        let switched = step == "after";
        assert!(cut.is_err(), "{step}");
        assert_eq!(all(&desk.library()), before, "{step}: the old one is whole");
        assert_eq!(desk.here(), if switched { desk.there() } else { desk.library() }, "{step}");
        if switched {
            assert_eq!((wish(&desk.root), all(&desk.there())), (None, before.clone()));
            assert!(!desk.root.join(WISH).exists() && !desk.there().join(COPY).exists(), "the start does the rest");
        } else {
            let left = wish(&desk.root).unwrap();
            assert_eq!(left.started, step != "begin", "{step}: a start asks about one that was begun");
            if at % 2 == 0 {
                stay(&desk.root).unwrap();
                assert!(!desk.there().exists() && wish(&desk.root).is_none(), "{step}: nothing of the copy is left");
                assert_eq!((desk.here(), all(&desk.library())), (desk.library(), before.clone()));
                desk.move_to(&desk.there()).unwrap();
            } else {
                run(&desk.root, &Going::default()).unwrap();
            }
        }
        assert_eq!((desk.here(), all(&desk.there()), all(&desk.library())), (desk.there(), before.clone(), before), "{step}");
        steps.insert(step);
    }
    assert_eq!(steps, ["begin", "mark", "copy", "written", "compare", "list", "id", "place", "after"].map(String::from).into());
}

/// [STORAGE-028] A download that was broken off goes on after the move: the list of what was asked for
/// goes with the library, and what came of the file lies by the models, which are not moved.
#[test]
fn a_download_broken_off_is_still_asked_for_after_the_move() {
    let desk = desk("download");
    let part = desk.top.join("models").join("a.safetensors.part");
    put(&part, "half of it");
    put(&desk.library().join("kits-wanted.json"), "[\"anime\",\"photo\"]");
    desk.move_to(&desk.there()).unwrap();
    assert_eq!(crate::kits::wanted(&desk.here()), ["anime", "photo"]);
    let files = old(&desk.root).unwrap().files;
    remove_old(&desk.root, files).unwrap();
    assert_eq!(crate::kits::wanted(&desk.here()), ["anime", "photo"]);
    assert_eq!(std::fs::read_to_string(part).unwrap(), "half of it");
}

/// [STORAGE-029] The user stops it, and a file that was half written before is not taken for whole.
#[test]
fn a_stopped_move_goes_on_and_a_damaged_part_is_copied_again() {
    let desk = desk("stop");
    let before = all(&desk.library());
    ask(&desk.root, &desk.code, &desk.there()).unwrap();
    let going = Going::default();
    let stopped = run_with(&desk.root, &going, &|step, _| {
        if step == "compare" {
            going.stop();
        }
        Ok(())
    });
    assert_eq!(stopped.unwrap_err(), STOPPED);
    assert_eq!(desk.here(), desk.library());
    // The same size and other bytes: a cut of the power on a disk that did not keep its word.
    put(&desk.there().join("images/a.png"), "\0\0\0");
    run(&desk.root, &going).unwrap();
    assert_eq!(all(&desk.there()), before);
}

/// [STORAGE-030] A file that came out different, or a library changed meanwhile, stops the switch.
#[test]
fn nothing_is_switched_to_a_copy_that_differs() {
    let desk = desk("differs");
    ask(&desk.root, &desk.code, &desk.there()).unwrap();
    let spoil = |path: PathBuf, text: &'static str| {
        run_with(&desk.root, &Going::default(), &move |step, name| {
            // Of this very file: the others are compared beside it, in any order.
            if step == "compare" && name == Path::new("styles/Мои стили.csv") {
                std::fs::write(&path, text)?;
            }
            Ok(())
        }).unwrap_err()
    };
    assert!(spoil(desk.there().join("styles/Мои стили.csv"), "name.prompt").contains("not the same"));
    assert_eq!(spoil(desk.library().join("images/late.png"), "made meanwhile"), CHANGED);
    assert_eq!(desk.here(), desk.library());
    // A file that is not of the library could be a stale part of its database.
    put(&desk.there().join("library.db-wal"), "stale");
    assert!(run(&desk.root, &Going::default()).unwrap_err().contains("not of the library"));
    std::fs::remove_file(desk.there().join("library.db-wal")).unwrap();
    put(&desk.there().join("Thumbs.db"), "of the system");
    run(&desk.root, &Going::default()).unwrap();
    assert_eq!(desk.here(), desk.there());
}

/// [STORAGE-031] A second start while the first is at it changes nothing.
#[test]
fn two_moves_at_once_are_one() {
    let desk = desk("twice");
    ask(&desk.root, &desk.code, &desk.there()).unwrap();
    let second = Mutex::new(Vec::new());
    run_with(&desk.root, &Going::default(), &|step, _| {
        if step == "mark" {
            second.lock().unwrap().extend([run(&desk.root, &Going::default()).map(|_| ()), stay(&desk.root)]);
        }
        Ok(())
    }).unwrap();
    assert_eq!(second.into_inner().unwrap(), [Err(ALREADY.to_string()), Err(ALREADY.to_string())]);
    assert_eq!(desk.here(), desk.there());
}

/// [STORAGE-044] A process started during a move has its lock too, for a moment after the move ended:
/// the next try was told that the library is being moved already.
#[test]
fn a_move_that_ended_does_not_hold_up_the_next() {
    let desk = desk("ended");
    let first = Alone::with(&desk.root).unwrap();
    let of_a_child = first.0.try_clone().unwrap();
    assert_eq!(Alone::with(&desk.root).err().as_deref(), Some(ALREADY));
    drop(first);
    assert!(Alone::with(&desk.root).is_ok());
    drop(of_a_child);
}

#[cfg(windows)]
#[test]
fn a_library_another_program_has_open_is_not_moved() {
    let desk = desk("open");
    ask(&desk.root, &desk.code, &desk.there()).unwrap();
    let held = rusqlite::Connection::open(desk.library().join("library.db")).unwrap();
    let _: i64 = held.query_row("SELECT x FROM t", [], |row| row.get(0)).unwrap();
    assert!(run(&desk.root, &Going::default()).unwrap_err().contains("Another program"));
    drop(held);
    run(&desk.root, &Going::default()).unwrap();
}

/// [STORAGE-032] Places the library cannot go to are refused before anything is written.
#[test]
fn a_place_that_will_not_do_is_refused() {
    let desk = desk("places");
    let say = |to: &Path| look(&desk.root, &desk.code, to).unwrap_err();
    assert!(say(&desk.library()).contains("already"));
    assert!(say(&desk.library().join("images").join("in")).contains("inside"));
    assert!(say(&desk.root.join("Engine")).contains("program itself"));
    assert!(say(&desk.code.join("x")).contains("program itself"));
    // The folder of the program is not empty: a new one in it would be inside the program.
    assert!(say(&desk.root).contains("program itself"));
    if cfg!(windows) {
        assert!(say(Path::new(r"\\nas\pictures")).contains("network"));
        assert!(say(&desk.top.join("long".repeat(40))).contains("too long"));
    }
    // A folder with something in it gets one of its own; that one must be empty.
    let full = desk.top.join("full");
    put(&full.join("mine.txt"), "x");
    assert_eq!(look(&desk.root, &desk.code, &full).unwrap().to, full.join(FOLDER));
    put(&full.join(FOLDER).join("mine.txt"), "x");
    assert!(say(&full).contains("not empty"));
    let file = desk.top.join("file");
    put(&file, "x");
    assert!(look(&desk.root, &desk.code, &file).is_err() && look(&desk.root, &desk.code, &file.join("in")).is_err());
    assert!(!desk.root.join(WISH).exists());
    // Filled after it was chosen: still not written into.
    ask(&desk.root, &desk.code, &desk.there()).unwrap();
    put(&desk.there().join("images/a.png"), "someone's");
    assert!(run(&desk.root, &Going::default()).unwrap_err().contains("not empty"));
    stay(&desk.root).unwrap();
    assert_eq!(std::fs::read_to_string(desk.there().join("images/a.png")).unwrap(), "someone's");
}

#[test]
fn a_library_with_a_link_in_it_is_not_moved_in_part() {
    let desk = desk("link");
    let elsewhere = desk.top.join("elsewhere");
    put(&elsewhere.join("b.png"), "far");
    let link = desk.library().join("more");
    #[cfg(windows)]
    let made = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"]).arg(&link).arg(&elsewhere).output().is_ok_and(|said| said.status.success());
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(&elsewhere, &link).is_ok();
    assert!(made);
    assert!(look(&desk.root, &desk.code, &desk.there()).unwrap_err().contains("link to another place"));
    let _ = std::fs::remove_dir(&link).or_else(|_| std::fs::remove_file(&link));
    assert!(elsewhere.join("b.png").is_file());
}

/// [STORAGE-033] The place gone at a start is said; no empty library is begun in its stead.
#[test]
fn a_library_that_is_not_there_is_not_replaced_by_an_empty_one() {
    let desk = desk("gone");
    desk.move_to(&desk.there()).unwrap();
    let shown = old(&desk.root).unwrap();
    remove_old(&desk.root, shown.files).unwrap();
    let away = desk.top.join("disk pulled out");
    std::fs::rename(desk.there(), &away).unwrap();
    assert_eq!(find(&desk.root), Found::Gone(Some(desk.there())));
    // Another disk under the same letter: a folder there, but not this library.
    std::fs::create_dir_all(desk.there()).unwrap();
    assert_eq!(find(&desk.root), Found::Gone(Some(desk.there())));
    std::fs::remove_dir(desk.there()).unwrap();
    // Nothing of it goes to a wrong folder, and the right one is taken wherever it is.
    assert!(choose(&desk.root, &desk.top.join("nowhere")).is_err());
    assert!(!desk.top.join("nowhere").exists());
    choose(&desk.root, &away).unwrap();
    assert_eq!((desk.here(), number(&away)), (away.clone(), 7));
    // Its place forgotten, or not to be read: asked, though a folder Library is there.
    for text in [None, Some("{"), Some("")] {
        match text {
            None => std::fs::remove_file(desk.root.join(PLACE)).unwrap(),
            Some(text) => std::fs::write(desk.root.join(PLACE), text).unwrap(),
        }
        assert!(matches!(find(&desk.root), Found::Gone(_)), "{text:?}");
    }
    begin_anew(&desk.root).unwrap();
    assert_eq!(desk.here(), desk.library());
    assert!(away.join("library.db").is_file());
}

/// [STORAGE-033] An old copy that was kept is not brought back unsaid, and can be chosen.
#[test]
fn an_old_copy_is_not_taken_for_the_library() {
    let desk = desk("kept");
    desk.move_to(&desk.there()).unwrap();
    std::fs::remove_file(desk.root.join(PLACE)).unwrap();
    assert_eq!(find(&desk.root), Found::Gone(Some(desk.there())));
    assert!(begin_anew(&desk.root).unwrap_err().contains("There is a library"));
    choose(&desk.root, &desk.library()).unwrap();
    assert_eq!(desk.here(), desk.library());
    // A half-made copy is no library to choose.
    ask(&desk.root, &desk.code, &desk.top.join("half")).unwrap();
    run_with(&desk.root, &Going::default(), &|step, _| if step == "compare" { Err(ErrorKind::NotConnected.into()) } else { Ok(()) }).unwrap_err();
    assert!(choose(&desk.root, &desk.top.join("half")).unwrap_err().contains("not finished"));
}

/// [STORAGE-034] There and back again, and to a third place.
#[test]
fn a_moved_library_can_be_moved_back() {
    let desk = desk("back");
    let before = all(&desk.library());
    for to in [desk.there(), desk.library(), desk.top.join("third")] {
        desk.move_to(&to).unwrap();
        // Left by a program that died.
        put(&place_of(&desk.root).unwrap().old.unwrap().join("images/x.json.lock"), "1");
        assert_eq!((desk.here(), all(&to)), (to.clone(), before.clone()));
        let shown = old(&desk.root).unwrap();
        assert_eq!(remove_old(&desk.root, shown.files).unwrap().left, 0);
        assert_eq!((desk.here(), all(&to)), (to, before.clone()));
    }
    assert!(!desk.there().exists(), "the folder left goes too");
    assert_eq!(all(&desk.library()).len(), 0);
}

#[test]
fn a_wish_that_cannot_be_read_is_dropped() {
    let desk = desk("broken");
    std::fs::write(desk.root.join(WISH), "{\"from\"").unwrap();
    assert_eq!((wish(&desk.root), desk.here()), (None, desk.library()));
    assert!(!desk.root.join(WISH).exists());
    assert!(run(&desk.root, &Going::default()).is_err());
    assert_eq!((stay(&desk.root), old(&desk.root)), (Ok(()), None));
}

/// [STORAGE-031] Files held in the old copy are offered again; the new library is never touched.
#[cfg(windows)]
#[test]
fn an_old_copy_held_by_a_program_is_removed_later() {
    use std::os::windows::fs::OpenOptionsExt;
    let desk = desk("held");
    desk.move_to(&desk.there()).unwrap();
    let held = std::fs::OpenOptions::new().read(true).share_mode(1).open(desk.library().join("images/a.png")).unwrap();
    let shown = old(&desk.root).unwrap();
    assert_eq!(remove_old(&desk.root, shown.files).unwrap().left, 1);
    drop(held);
    assert_eq!(old(&desk.root).unwrap().files, 1);
    // The new one is away: then the old one is the only one there is.
    std::fs::rename(desk.there(), desk.top.join("away")).unwrap();
    assert!(remove_old(&desk.root, 1).unwrap_err().contains("not in its new folder"));
    std::fs::rename(desk.top.join("away"), desk.there()).unwrap();
    assert_eq!(remove_old(&desk.root, 1).unwrap().left, 0);
    assert_eq!(old(&desk.root), None);
}

/// By hand: NYXD_MOVE_TRY=<folder> cargo test --release many_files -- --ignored --nocapture
#[test]
#[ignore = "10 000 files on a disk of your choice"]
fn many_files() {
    std::env::set_var("NYXD_NO_BIN", "1");
    let top = PathBuf::from(std::env::var_os("NYXD_MOVE_TRY").expect("a folder")).join(crate::new_id());
    let desk = Desk { root: top.join("root"), code: top.join("code"), top };
    for at in 0..10_000u32 {
        let size = 2_000 + (at as usize * 7919) % 60_000;
        let path = desk.library().join("images").join(format!("{:032x}.png", at));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, vec![at as u8; size]).unwrap();
    }
    let began = std::time::Instant::now();
    println!("{:?}", look(&desk.root, &desk.code, &desk.there()).unwrap());
    println!("looked in {:?}", began.elapsed());
    desk.move_to(&desk.there()).unwrap();
    println!("moved in {:?}", began.elapsed());
    assert_eq!(all(&desk.library()), all(&desk.there()));
    let began = std::time::Instant::now();
    println!("{:?} in {:?}", remove_old(&desk.root, 10_000).unwrap(), began.elapsed());
}

/// A move cut in the middle, on its way from `from`.
fn cut(desk: &Desk, to: &Path) {
    ask(&desk.root, &desk.code, to).unwrap();
    run_with(&desk.root, &Going::default(), &|step, _| if step == "compare" { Err(ErrorKind::NotConnected.into()) } else { Ok(()) }).unwrap_err();
}

/// [SAFE-014] A file changed in the new folder before the move was given up went with the copy.
#[test]
fn what_was_changed_in_the_new_folder_stays_there() {
    let desk = desk("changed");
    let to = desk.there();
    cut(&desk, &to);
    let was = all(&desk.library());
    put(&to.join("images/a.png"), "two"); // as long as it was
    put(&to.join("styles/Мои стили.csv"), "name,prompt\nmine,cat");
    put(&to.join("mine.txt"), "mine");
    // The time alone is another, as on a disk that keeps none.
    std::fs::File::options().write(true).open(to.join("settings.json")).unwrap().set_modified(std::time::SystemTime::now()).unwrap();
    // And the library went on meanwhile: what was copied of it before is still only a copy.
    put(&desk.library().join("page.json"), "{\"new\": 1}");
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
    std::fs::File::options().write(true).open(to.join("page.json")).unwrap().set_modified(old).unwrap();
    stay(&desk.root).unwrap();
    let left: Vec<(PathBuf, String)> = all(&to).into_iter().map(|(name, data)| (name, String::from_utf8(data).unwrap())).collect();
    let wanted = [("images/a.png", "two"), ("mine.txt", "mine"), ("styles/Мои стили.csv", "name,prompt\nmine,cat")];
    assert_eq!(left, wanted.map(|(name, text)| (name.split('/').collect::<PathBuf>(), text.to_string())));
    assert!(!to.join(COPY).exists() && wish(&desk.root).is_none());
    assert_eq!(all(&desk.library()).len(), was.len());
    assert_eq!(desk.here(), desk.library());
}

/// [STORAGE-039] The disk moved from is pulled out in the middle of a move. The library is then found
/// under another letter, or an empty one is begun: the start after that opens it and asks for no move,
/// also when the old disk is there again.
#[test]
fn a_move_from_a_disk_that_is_gone_does_not_lock_the_program() {
    for anew in [false, true] {
        let desk = desk("pulled");
        let (half, away) = (desk.top.join("half"), desk.top.join("F"));
        desk.move_to(&desk.there()).unwrap();
        remove_old(&desk.root, old(&desk.root).unwrap().files).unwrap();
        cut(&desk, &half);
        std::fs::rename(desk.there(), &away).unwrap();
        assert!(matches!(find(&desk.root), Found::Gone(_)));
        let now = if anew {
            begin_anew(&desk.root).unwrap();
            desk.library()
        } else {
            choose(&desk.root, &away).unwrap();
            away.clone()
        };
        if anew {
            std::fs::rename(&away, desk.there()).unwrap();
        }
        assert_eq!((wish(&desk.root), desk.here()), (None, now.clone()));
        assert_eq!((wish(&desk.root), desk.here()), (None, now));
        assert!(half.join("library.db").is_file(), "what was copied may be all there is");
    }
}

/// [STORAGE-039] A library that is there and cannot be read whole: staying in it is no trouble.
#[test]
fn a_move_is_given_up_though_the_library_cannot_be_read() {
    let desk = desk("unread");
    cut(&desk, &desk.there());
    std::fs::rename(desk.library(), desk.top.join("away")).unwrap();
    stay(&desk.root).unwrap();
    assert!(!desk.root.join(WISH).exists());
    assert!(desk.there().join("library.db").is_file());
}

/// [STORAGE-039] The half-made copy that stayed is named until it is gone.
#[test]
fn a_half_made_copy_that_stayed_is_named() {
    let desk = desk("named");
    assert_eq!(unfinished(&desk.root), None);
    cut(&desk, &desk.there());
    std::fs::rename(desk.library(), desk.top.join("away")).unwrap();
    stay(&desk.root).unwrap();
    std::fs::rename(desk.top.join("away"), desk.library()).unwrap();
    assert_eq!((unfinished(&desk.root), desk.here()), (Some(desk.there()), desk.library()));
    std::fs::remove_dir_all(desk.there()).unwrap();
    assert_eq!(unfinished(&desk.root), None);
}

/// [STORAGE-040] The library left for an empty one is offered when its disk is there again, and can be
/// opened; the one left for it is offered then. Any other library can be opened too.
#[test]
fn another_library_is_opened_and_the_one_left_is_offered() {
    let desk = desk("open");
    let away = desk.top.join("unplugged");
    desk.move_to(&desk.there()).unwrap();
    // The old copy of a move first: it would be forgotten.
    assert!(open(&desk.root, &desk.library(), true).unwrap_err().contains("old copy"));
    remove_old(&desk.root, old(&desk.root).unwrap().files).unwrap();
    std::fs::rename(desk.there(), &away).unwrap();
    begin_anew(&desk.root).unwrap();
    assert_eq!((desk.here(), earlier(&desk.root)), (desk.library(), None));
    put(&desk.library().join("index.json"), "{}");
    std::fs::rename(&away, desk.there()).unwrap();
    assert_eq!(earlier(&desk.root), Some(desk.there()));
    // Looking changes nothing; what is no library, or this one, is refused.
    assert_eq!(open(&desk.root, &desk.there(), false).unwrap(), desk.there());
    assert_eq!(desk.here(), desk.library());
    assert!(open(&desk.root, &desk.top, true).unwrap_err().contains("no library"));
    assert!(open(&desk.root, &desk.library(), true).unwrap_err().contains("open already"));
    // [STORAGE-048] One a newer version kept would not start here: refused, and the present one stays.
    let version = |number: i64| {
        let db = rusqlite::Connection::open(desk.there().join("library.db")).unwrap();
        let was: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0)).unwrap();
        db.execute_batch(&format!("PRAGMA user_version = {number}")).unwrap();
        was
    };
    let was = version(999);
    for sure in [false, true] {
        assert!(open(&desk.root, &desk.there(), sure).unwrap_err().contains("newer NyxDiffusion"));
    }
    assert_eq!(desk.here(), desk.library());
    version(was);
    open(&desk.root, &desk.there(), true).unwrap();
    assert_eq!((desk.here(), number(&desk.there()), earlier(&desk.root)), (desk.there(), 7, Some(desk.library())));
    // The place lost: asked, as after a move, and the one left is not opened unsaid.
    let place = std::fs::read(desk.root.join(PLACE)).unwrap();
    std::fs::remove_file(desk.root.join(PLACE)).unwrap();
    assert_eq!(find(&desk.root), Found::Gone(Some(desk.there())));
    std::fs::write(desk.root.join(PLACE), place).unwrap();
    // And back.
    open(&desk.root, &desk.library(), true).unwrap();
    assert_eq!((desk.here(), earlier(&desk.root)), (desk.library(), Some(desk.there())));
    assert_eq!(wish(&desk.root), None);
}

/// [STORAGE-042] A synced folder is told by the service's own word and by its usual names.
#[test]
fn a_synced_folder_is_told() {
    let desk = desk("synced");
    let info = desk.top.join("info.json");
    std::fs::write(&info, serde_json::json!({"personal": {"path": desk.top.join("Мои файлы"), "host": 1}}).to_string()).unwrap();
    let known: Vec<_> = dropbox_folders(&info).into_iter().map(|folder| ("Dropbox", folder)).collect();
    for (folder, by) in [("Мои файлы/Nyx", Some("Dropbox")), ("Мои файлы 2", None), ("OneDrive/Nyx", Some("OneDrive")), ("OneDrive - Contoso/a", Some("OneDrive")),
                         ("Google Drive/Nyx", Some("Google Drive")), ("Nyx/dropbox notes", None), ("Nyx", None)] {
        assert_eq!(synced_by(&desk.top.join(folder), &known), by, "{folder}");
    }
    assert_eq!(look(&desk.root, &desk.code, &desk.top.join("Dropbox")).unwrap().synced, Some("Dropbox"));
    assert_eq!(look(&desk.root, &desk.code, &desk.there()).unwrap().synced, None);
    assert_eq!(dropbox_folders(&desk.top.join("none.json")), Vec::<PathBuf>::new());
}
