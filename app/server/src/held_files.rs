//! [SAFE-050] Files of the data folder that are read, changed and written anew, while another program
//! (a virus scanner, a backup, a sync) holds them: what was in them stays.
//!
//! On Windows only: elsewhere a program cannot keep another from reading a file.

use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::tests::scratch;

fn object(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap()
}

/// `change` while the file is held for `long` by someone who lets nobody read it; the file after it.
fn held<T>(file: &Path, long: u64, change: impl FnOnce() -> T) -> (T, String) {
    let holder = std::fs::OpenOptions::new().read(true).share_mode(0).open(file).unwrap();
    let free = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(long));
        drop(holder);
    });
    let said = change();
    free.join().unwrap();
    (said, std::fs::read_to_string(file).unwrap())
}

/// A store: its file, what is in it before, and the change.
type Case = (&'static str, &'static str, Value, Box<dyn FnOnce(&Path) + Send>);

fn cases() -> Vec<Case> {
    let grey = || crate::pictures::Pixels::new(8, 8, 3, vec![90; 8 * 8 * 3]);
    let stack = || json!({"v": 1, "steps": [], "parts": []});
    let preset = json!([{"name": "kept-one", "note": "", "cards": [["a.csv", "X"]], "created": "", "used": ""}]);
    let other = "ab".repeat(16);
    vec![
        ("looks", "looks.json", json!({"version": 1, "looks": [{"name": "kept-one", "stack": stack(), "created": 1.0}]}), Box::new(move |data| {
            let _ = crate::looks::Looks::new(data.to_path_buf()).save(Some(&json!("new")), Some(&stack()));
        })),
        ("references", "references/index.json", json!({"version": 1, "cards": [{"id": other, "name": "kept-one"}]}), Box::new(move |data| {
            let _ = crate::references::add(data, &grey(), "new", None);
        })),
        ("references-gone", "references/index.json", json!({"version": 1, "cards": [{"id": "ab".repeat(16), "name": "kept-one"}]}), Box::new(|data| {
            crate::references::forget_gone(data);
        })),
        ("notes", "model-notes.json", json!({"notes": {"loras/a.safetensors": {"note": "kept-one"}}}), Box::new(|data| {
            let _ = crate::models::ModelIndex::new(data).change_note(data, "loras", "b.safetensors", &object(json!({"note": "new"})), "", 0);
        })),
        ("favourites", "card-favourites.json", json!([["a.csv", "kept-one"]]), Box::new(|data| {
            let places = crate::cards::Places { styles: None, style_grid: None, data: data.to_path_buf() };
            let _ = crate::card_answers::add_favourites(&places, &Default::default(), vec![("b.csv".into(), "new".into())]);
        })),
        ("presets", "card-presets.json", preset, Box::new(|data| {
            let places = crate::cards::Places { styles: None, style_grid: None, data: data.to_path_buf() };
            let body = object(json!({"name": "new", "cards": [{"source": "b.csv", "name": "Y"}], "back": true}));
            crate::card_presets::answer_save(&crate::cards::Cards::default(), &places, &Default::default(), &body);
        })),
        ("previews", "card_pictures/card_pictures.json", json!({"v": 1, "cards": {"1": {"source": "a.csv", "name": "kept-one", "chosen": {"at": ""}, "made": null}}}), Box::new(move |data| {
            let _ = crate::card_pictures::CardPictures::new(data, None).put("b.csv", "Y", "chosen", &grey(), Map::new(), true);
        })),
        ("luts", "luts/index.json", json!({"version": 1, "luts": [{"id": "ab".repeat(8), "name": "kept-one", "kind": "1d", "size": 2, "created": 1.0}]}), Box::new(|data| {
            let cube = b"LUT_1D_SIZE 2\n0 0 0\n1 1 1\n";
            let _ = crate::luts::Luts::new(data.to_path_buf()).add(cube, "new.cube");
        })),
        ("last form", "settings.json", json!({"prompt": "kept-one"}), Box::new(|data| {
            let _ = crate::settings::Settings::new(data.to_path_buf()).remember_finish(json!({"scale": 2.0}));
        })),
        ("add-ons", "addons.json", json!({"version": 1, "on": ["kept-one", "other"], "remove": [], "trusted": {}}), Box::new(|data| {
            crate::addon_store::Store::new(data).put_off("other");
        })),
        ("edits", "edits/edits.json", json!({"editor": "", "files": {"kept-one.png": {"draft": "a", "from": "a", "stamp": [1, 2]}}}), Box::new(|data| {
            let _ = crate::edits::Edits::new(data.join("edits")).choose("new");
        })),
        ("model folders", "model-folders.json", json!({"kept-one": {"loras": ["C:/a"]}}), Box::new(|data| {
            let _ = crate::transfer::connect(data, &Default::default(), "new", [("loras".to_string(), vec!["C:/b".to_string()])].into());
        })),
        ("tag lists", "tags/off.json", json!(["file:kept-one.csv"]), Box::new(|data| {
            crate::tags::TagList::default().answer_switch(data, &object(json!({"name": "a", "tagger": true, "on": false})));
        })),
        ("models asked for", "kits-wanted.json", json!(["kept-one"]), Box::new(|data| {
            crate::kits::change_wanted(data, |now| now.push("new".into()));
        })),
        ("downloads begun", "downloads-begun.json", json!({"Q:/gone/kept-one": {"of": "a", "sha256": "b"}}), Box::new(|data| {
            crate::downloads::begin(data, "Q:/gone/new", Some(("c", "d")));
        })),
    ]
}

/// The file of a store made, with the files what is in it speaks of.
fn laid(name: &str, file: &str, was: &Value) -> (PathBuf, PathBuf) {
    let data = scratch(&format!("held-{}", name.replace(' ', "-")));
    let path = data.join(file);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, was.to_string()).unwrap();
    std::fs::write(data.join("references").join(format!("{}.png", "ab".repeat(16))), b"x").or_else(|_| std::fs::write(data.join("x"), b"x")).unwrap();
    std::fs::write(path.parent().unwrap().join(format!("{}.npy", "ab".repeat(8))), b"x").unwrap();
    (data, path)
}

#[test]
fn what_is_in_a_file_another_program_holds_is_not_lost() {
    // For less than a writing waits; and longer than a reading waits, but not than both together.
    let lost: Vec<String> = [1500, 2600]
        .into_iter()
        .flat_map(|long| cases().into_iter().map(move |one| (long, one)))
        .map(|(long, (name, file, was, change))| {
            std::thread::spawn(move || {
                let (data, path) = laid(name, file, &was);
                let (_, after) = held(&path, long, || change(&data));
                let free = after.contains("kept-one");
                let _ = std::fs::remove_dir_all(data);
                (!free).then(|| format!("{name}, held for {long} ms: {after}"))
            })
        })
        .collect::<Vec<_>>()
        .into_iter()
        .filter_map(|one| one.join().unwrap())
        .collect();
    assert!(lost.is_empty(), "{} lost:\n{}", lost.len(), lost.join("\n"));
}

#[test]
fn a_preset_saved_while_the_file_is_held_is_kept_or_refused() {
    let save = |data: PathBuf, name: &str| crate::looks::Looks::new(data).save(Some(&json!(name)), Some(&json!({"v": 1}))).map(|_| ()).map_err(|refused| refused.0);
    let data = scratch("held-look");
    let path = data.join("looks.json");
    save(data.clone(), "first").unwrap();
    let (said, after) = held(&path, 1500, || save(data.clone(), "second"));
    assert!(said.is_ok() && after.contains("first") && after.contains("second"), "{said:?} {after}");
    let (said, after) = held(&path, 2600, || save(data.clone(), "third"));
    assert_eq!(said, Err("The presets could not be saved.".to_string()));
    assert!(after.contains("first") && after.contains("second") && !after.contains("third"), "{after}");
    assert!(!data.join("looks.json.damaged").exists(), "a held file is not a damaged one");
    let _ = std::fs::remove_dir_all(data);
}

#[test]
fn a_change_to_a_free_file_keeps_the_rest_and_adds_its_own() {
    // The cases themselves: what they change is changed.
    for (name, file, was, change) in cases() {
        let (data, path) = laid(name, file, &was);
        change(&data);
        let after = std::fs::read_to_string(&path).unwrap();
        assert!(after.contains("kept-one"), "{name}: {after}");
        assert!(name == "references-gone" || serde_json::from_str::<Value>(&after).unwrap() != was, "{name} changed nothing");
        let _ = std::fs::remove_dir_all(data);
    }
}
