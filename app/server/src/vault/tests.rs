//! With made-up keys alone.

use std::path::PathBuf;

use serde_json::json;

use super::*;

/// This test's system has no store until it ends.
pub(crate) struct NoStore;

impl NoStore {
    pub fn now() -> NoStore {
        store::ABSENT.set(true);
        NoStore
    }
}

impl Drop for NoStore {
    fn drop(&mut self) {
        store::ABSENT.set(false);
    }
}

/// The store takes this long to open a seal, until this goes.
pub(crate) struct Slow;

impl Slow {
    pub fn by(ms: u64) -> Slow {
        store::SLOW.store(ms, std::sync::atomic::Ordering::Relaxed);
        Slow
    }
}

impl Drop for Slow {
    fn drop(&mut self) {
        store::SLOW.store(0, std::sync::atomic::Ordering::Relaxed);
    }
}

/// Whether this computer has a store: always on Windows, on Linux where a keyring runs.
pub(crate) fn has_store() -> bool {
    let there = match store::seal("made-up", "a test", AT_START) {
        Ok((name, seal)) => {
            store::forget(name, &seal);
            true
        }
        Err(why) => {
            println!("no store here: {why}");
            false
        }
    };
    assert!(there || (!cfg!(windows) && std::env::var_os("NYXD_TEST_KEYRING").is_none()), "a store was promised");
    there
}

fn file(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("nyxd-vault-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    folder.join("site-key.json")
}

fn text(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap()
}

fn whole(secret: &str, plain: bool) -> Held {
    Held { secret: secret.into(), plain, lost: false }
}

const LOST: Held = Held { secret: String::new(), plain: false, lost: true };

#[test]
fn safe_039_a_key_of_an_older_version_is_taken_over_once() {
    if !has_store() {
        return;
    }
    let path = file("taken-over");
    for old in [r#"{"key": "madeUpKey0123456789", "more": 1}"#, r#"{"key":"madeUpKey0123456789","more":1}"#] {
        std::fs::write(&path, old).unwrap();
        std::fs::write(path.with_extension("json.new"), r#"{"key": "madeUpKey01234"#).unwrap();
        take_over(&path, "site", "key");
        assert!(!text(&path).contains("madeUp") && text(&path).contains(r#""more":1"#), "{}", text(&path));
        assert!(!path.with_extension("json.new").exists(), "nothing of a stop half-way stays");
        assert!(read(&path, "site", "key") == whole("madeUpKey0123456789", false));
        // Twice in a row: the same file.
        let once = text(&path);
        take_over(&path, "site", "key");
        assert_eq!(text(&path), once);
        put(&path, None).unwrap();
        assert!(read(&path, "site", "key") == Held::default());
    }
    // Nothing to take over, or nothing that can be read: left as it is.
    for odd in ["", "{", "[1]", "{}", r#"{"key": ""}"#, r#"{"key": null}"#] {
        std::fs::write(&path, odd).unwrap();
        take_over(&path, "site", "key");
        assert_eq!(text(&path), odd);
    }
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn safe_040_without_a_store_nothing_is_lost_and_it_is_said() {
    let _none = NoStore::now();
    let path = file("no-store");
    let old = r#"{"key": "madeUpKey0123456789"}"#;
    std::fs::write(&path, old).unwrap();
    take_over(&path, "site", "key");
    assert_eq!(text(&path), old, "not even written again");
    assert!(read(&path, "site", "key") == whole("madeUpKey0123456789", true));
    keep(&path, "site", "key", Map::new(), "anotherMadeUp01").unwrap();
    assert!(read(&path, "site", "key") == whole("anotherMadeUp01", true));
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn safe_041_what_cannot_be_opened_is_lost_and_stays() {
    if !has_store() {
        return;
    }
    let path = file("lost");
    keep(&path, "site", "key", Map::new(), "madeUpKey0123456789").unwrap();
    let kept = text(&path);
    assert!(!kept.contains("madeUp"));
    // For another purpose, and where the store is not there.
    assert!(read(&path, "another site", "key") == LOST);
    {
        let _none = NoStore::now();
        assert!(read(&path, "site", "key") == LOST);
        take_over(&path, "site", "key");
    }
    assert_eq!(text(&path), kept);
    assert!(read(&path, "site", "key") == whole("madeUpKey0123456789", false), "and it is there again with the store");
    // As another user or another computer finds it: a seal that was never made here. And damaged files.
    let (name, _) = seal_in(&fields(&path).unwrap().unwrap()).unwrap();
    for bad in [json!({name: "AQAAANCMnd8BFdERjHoAwE/Cl+sBAAAA"}).to_string(), json!({name: "no seal"}).to_string(), json!({name: 5}).to_string(),
                json!({"sealed": "AQAA", "keyring": "0a"}).to_string(), kept[..kept.len() / 2].to_string(), String::new()] {
        std::fs::write(&path, &bad).unwrap();
        assert!(read(&path, "site", "key") == LOST, "{bad}");
    }
    // Given again, all is well.
    keep(&path, "site", "key", Map::new(), "anotherMadeUp01").unwrap();
    assert!(read(&path, "site", "key") == whole("anotherMadeUp01", false));
    put(&path, None).unwrap();
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn safe_042_a_file_that_cannot_be_put_in_place_keeps_the_old_one() {
    if !has_store() {
        return;
    }
    let path = file("held");
    let old = r#"{"key": "madeUpKey0123456789"}"#;
    std::fs::write(&path, old).unwrap();
    // A folder stands where the new file is written: the disk is full, a program holds it, no right to write.
    let fresh = path.with_extension("json.new");
    std::fs::create_dir_all(fresh.join("in the way")).unwrap();
    take_over(&path, "site", "key");
    assert_eq!(text(&path), old);
    assert!(keep(&path, "site", "key", Map::new(), "anotherMadeUp01").is_err());
    assert!(read(&path, "site", "key") == whole("madeUpKey0123456789", true));
    // The next start takes it over.
    std::fs::remove_dir_all(&fresh).unwrap();
    take_over(&path, "site", "key");
    assert!(read(&path, "site", "key") == whole("madeUpKey0123456789", false));
    put(&path, None).unwrap();
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn safe_046_what_is_done_after_nobody_waits_is_undone() {
    use std::sync::{atomic::{AtomicU32, Ordering}, Arc};
    let undone = Arc::new(AtomicU32::new(0));
    let after = |ms: u64, done: Result<(), String>| {
        let count = undone.clone();
        within(Duration::from_millis(200), move || { std::thread::sleep(Duration::from_millis(ms)); done }, move || { count.fetch_add(1, Ordering::SeqCst); })
    };
    assert_eq!(after(0, Ok(())), Ok(()));
    assert_eq!(after(0, Err("locked".into())), Err("locked".into()));
    assert!(after(500, Err("locked".into())).is_err(), "nothing was made, nothing is undone");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(undone.load(Ordering::SeqCst), 0);
    // An entry made after the prompt was left open too long: no file knows of it.
    assert!(after(500, Ok(())).is_err());
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(undone.load(Ordering::SeqCst), 1);
}

/// What was written is compared before the old file goes.
#[test]
fn safe_043_a_file_that_reads_back_otherwise_is_not_put_in_place() {
    let path = file("other");
    let old = r#"{"key": "madeUpKey0123456789"}"#;
    std::fs::write(&path, old).unwrap();
    let fields = Map::from_iter([("key".to_string(), json!("x"))]);
    assert!(replace(&path, Some(&fields), |back| held(back, "site", "key").secret == "y").is_err());
    assert_eq!(text(&path), old);
    assert!(!path.with_extension("json.new").exists());
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
