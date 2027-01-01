//! What a large library is asked for: counted in rows, in readings and in calls, not in milliseconds.

use super::safety::{add, base, begun};
use super::*;

fn ask(query: Value) -> Map<String, Value> {
    query.as_object().unwrap().clone()
}

fn ids(answer: &Value) -> Vec<String> {
    answer["pictures"].as_array().unwrap().iter().map(|one| one["id"].as_str().unwrap().to_string()).collect()
}

/// [SPEED-001] Ten changes in a large library are found by the index, very many by going over all of it;
/// both ways end with the same records in the same order.
#[test]
fn few_changes_do_not_read_every_row() {
    let (folder, library) = begun("speed-few");
    let made: Vec<String> = (0..6).map(|n| add(&library, &format!("s{n}"), "draft", "").unwrap()).collect();
    let db = base(&folder);
    let plan = |query: &str| -> String {
        let mut asked = db.prepare(&format!("EXPLAIN QUERY PLAN {query}")).unwrap();
        let rows: Vec<String> = asked.query_map([0], |row| row.get(3)).unwrap().map(Result::unwrap).collect();
        rows.join("; ")
    };
    assert!(plan(FEW_CHANGED).contains("records_rev") && !plan(FEW_CHANGED).contains("SCAN"), "{}", plan(FEW_CHANGED));
    assert!(plan(HOW_MANY_CHANGED).contains("COVERING INDEX records_rev"), "{}", plan(HOW_MANY_CHANGED));
    assert!(plan(ALL_CHANGED).contains("records_seq"), "{}", plan(ALL_CHANGED));
    // Another program changes some, in another order than they were made, and takes one away.
    let order = |library: &Library| library.with(|state| Ok(state.in_order().map(|(id, rec)| (id.clone(), rec.picked)).collect::<Vec<_>>())).unwrap();
    assert_eq!(order(&library).len(), 6);
    for id in [&made[4], &made[1]] {
        db.execute_batch(&format!("UPDATE counter SET rev = rev + 1;
            UPDATE records SET picked = 1, body = json_set(body, '$.picked', json('true')), rev = (SELECT rev FROM counter) WHERE id = '{id}'")).unwrap();
    }
    db.execute_batch(&format!("UPDATE counter SET rev = rev + 1; DELETE FROM records WHERE id = '{}'", made[2])).unwrap();
    let seen = order(&library);
    assert_eq!(seen, order(&Library::new(folder.clone())), "as one that reads all of it anew");
    let wanted: Vec<(String, bool)> = [0, 1, 3, 4, 5].iter().map(|n| (made[*n].clone(), [1, 4].contains(n))).collect();
    assert_eq!(seen, wanted);
}

/// [SPEED-010] What was put back from the bin is found by going over what is in it, not over the whole
/// library; a library without the index, as an older version left it, answers the same.
#[test]
fn what_is_in_the_bin_is_found_without_reading_every_row() {
    std::env::set_var("NYXD_NO_BIN", "1");
    let (folder, library) = begun("speed-binned");
    let made: Vec<String> = (0..4).map(|n| add(&library, &format!("s{n}"), "draft", "").unwrap()).collect();
    let db = base(&folder);
    let plan = || db.query_row(&format!("EXPLAIN QUERY PLAN {}", adding::BINNED), [], |row| row.get::<_, String>(3)).unwrap();
    assert!(plan().contains("USING INDEX records_binned"), "{}", plan());
    let there = || library.of_medium("picture").unwrap();
    for with in [true, false] {
        if !with {
            db.execute_batch("DROP INDEX records_binned").unwrap();
            assert!(!plan().contains("INDEX"), "{}", plan());
        }
        // One deleted by itself, which is in no bin, and one by the user, whose file is then put back.
        let file = picture_file(&folder, &made[1], false);
        let kept = std::fs::read(&file).unwrap();
        std::fs::remove_file(&file).unwrap();
        library.forget(&made[1..2]).unwrap();
        db.execute_batch(&format!("UPDATE counter SET rev = rev + 1;
            UPDATE records SET gone = 1, body = json_set(body, '$.gone', json('true')), rev = (SELECT rev FROM counter) WHERE id = '{}'", made[2])).unwrap();
        library.come_back().unwrap();
        assert_eq!(there(), [made[0].clone(), made[3].clone()]);
        std::fs::write(&file, kept).unwrap();
        library.come_back().unwrap();
        assert_eq!(there(), [made[0].clone(), made[1].clone(), made[3].clone()]);
    }
}

/// [SPEED-002] The choices of the filters are counted once, not with every part of the list, and
/// anew as soon as a picture came, went or was brought back.
#[test]
fn the_choices_are_counted_once_for_a_list() {
    let (folder, library) = begun("speed-choices");
    let places = cards::Places::default();
    let counted = || COUNTED.with(|times| times.replace(0));
    let search = |query: Value| library.answer_search(&places, &ask(query)).unwrap();
    let made: Vec<String> = (0..5).map(|n| add(&library, &format!("s{n}"), "draft", "").unwrap()).collect();
    counted();
    let first = search(json!({"limit": 2}));
    let next = search(json!({"limit": 2, "offset": 2}));
    assert_eq!((counted(), &first["choices"]), (1, &next["choices"]));
    assert_eq!(first["choices"]["sizes"][0]["count"], 5);
    assert_eq!([ids(&first), ids(&next)].concat().len(), 4);
    // One more by this program, then one changed by another.
    add(&library, "s9", "draft", "").unwrap();
    assert_eq!((search(json!({}))["choices"]["sizes"][0]["count"].clone(), counted()), (json!(6), 1));
    base(&folder).execute_batch(&format!("UPDATE counter SET rev = rev + 1;
        UPDATE records SET gone = 1, body = json_set(body, '$.gone', json('true')), rev = (SELECT rev FROM counter) WHERE id = '{}'", made[0])).unwrap();
    assert_eq!((search(json!({}))["choices"]["sizes"][0]["count"].clone(), counted()), (json!(5), 1));
    // The names of the samplers, kept beside the library, are part of what is shown.
    std::fs::write(folder.join("names.json"), r#"{"sampler": {"euler": "Euler"}}"#).unwrap();
    search(json!({}));
    assert_eq!(counted(), 1);
    search(json!({}));
    assert_eq!(counted(), 0);
}

/// [SPEED-003] The sizes are asked of the disk before the library is held, so a slow disk keeps no other
/// question waiting; the order is by size, the largest first.
#[test]
fn sorting_by_size_does_not_hold_the_library_while_the_disk_answers() {
    let (folder, library) = begun("speed-size");
    let made: Vec<String> = (0..4).map(|n| add(&library, &format!("s{n}"), "draft", "").unwrap()).collect();
    for (n, more) in [(0, 300), (1, 100), (2, 400), (3, 200)] {
        let path = picture_file(&folder, &made[n], false);
        let mut bytes = std::fs::read(&path).unwrap();
        bytes.extend(vec![0u8; more * 10]);
        std::fs::write(path, bytes).unwrap();
    }
    let places = cards::Places::default();
    let answer = library.answer_search(&places, &ask(json!({"sort": "size"}))).unwrap();
    assert_eq!(ids(&answer), [2, 0, 3, 1].map(|n| made[n].clone()));
    // Listed while another thread holds the library.
    let held = library.state.lock().unwrap();
    let listed = std::thread::scope(|scope| scope.spawn(|| library.sizes_asked(&ask(json!({"sort": "size"})))).join().unwrap());
    drop(held);
    assert_eq!(listed.len(), 4);
    assert!(library.sizes_asked(&ask(json!({"sort": "newest"}))).is_empty(), "the disk is asked for nothing else");
}
