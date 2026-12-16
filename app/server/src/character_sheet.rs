//! A character sheet: one character seen from several sides, each view drawn by an edit model
//! (Change, with a sentence of its own for each view) and the views laid side by side on one
//! light canvas as a collage (`collage::compose`).

use serde_json::{json, Value};

/// Klein drew two figures for "from the side" and a profile for "turned three-quarters": telling
/// it to turn the character, one person alone, gives the view asked for (Qwen draws either).
/// The views a sheet is made of, in their order: (key, the page's label, the words an edit model
/// is told, in English, never translated: `// told to a model` keeps them out of the page's strings).
pub const VIEWS: [(&str, &str, &str); 4] = [
    ("front", "Front", "Show the same character from the front, standing, full body, with the same face, hair and clothes, on a plain light grey background."), // told to a model
    ("three_quarter", "Three-quarter", "Turn the character a little to the left, so the character is seen at a three-quarter angle, one person alone, standing, full body, with the same face, hair and clothes, on a plain light grey background."), // told to a model
    ("side", "Side", "Turn the character ninety degrees to face the left side of the picture, seen in profile, one person alone, standing, full body, with the same face, hair and clothes, on a plain light grey background."), // told to a model
    ("back", "Back", "Show the same character from behind, standing, full body, with the same hair and clothes, on a plain light grey background."), // told to a model
];

/// The colour of the sheet behind the views.
pub const BACKGROUND: &str = "#e6e6e6";
/// The room around and between the views, in pixels.
pub const GAP: f64 = 24.0;
/// The widest and the tallest the sheet may be (the collage's own limit) and the tallest a view.
const WIDEST: f64 = 2048.0;
const TALLEST_VIEW: f64 = 1024.0;
/// The fewest and the most views a sheet lays out.
pub const FEWEST: usize = 2;
pub const MOST: usize = 6;

/// The views as the page takes them.
pub fn views() -> Value {
    Value::Array(VIEWS.iter().map(|(key, label, words)| json!({"key": key, "label": label, "words": words})).collect())
}

/// The collage (`collage::clean`'s body) of views of these sizes (width, height), in order: each
/// as tall as the others, side by side with GAP around and between, the sheet no wider than
/// WIDEST and no view taller than TALLEST_VIEW. Err with the words of the refusal.
pub fn layout(ids: &[String], sizes: &[(u32, u32)]) -> Result<Value, String> {
    if ids.len() < FEWEST || ids.len() > MOST || ids.len() != sizes.len() {
        return Err(format!("A character sheet lays out {FEWEST} to {MOST} views."));
    }
    let shapes: Vec<f64> = sizes.iter().map(|(width, height)| f64::from((*width).max(1)) / f64::from((*height).max(1))).collect();
    let gaps = GAP * (ids.len() as f64 + 1.0);
    let tall = ((WIDEST - gaps) / shapes.iter().sum::<f64>()).min(TALLEST_VIEW).floor();
    let mut x = GAP;
    let mut pieces = Vec::new();
    for (id, shape) in ids.iter().zip(&shapes) {
        let wide = (tall * shape).floor();
        pieces.push(json!({"id": id, "x": x + wide / 2.0, "y": GAP + tall / 2.0, "width": wide}));
        x += wide + GAP;
    }
    Ok(json!({"width": x.min(WIDEST), "height": tall + 2.0 * GAP, "background": {"colour": BACKGROUND}, "pieces": pieces}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn four_views_with_their_own_words() {
        let made = views();
        let keys: Vec<&str> = made.as_array().unwrap().iter().map(|one| one["key"].as_str().unwrap()).collect();
        assert_eq!(keys, ["front", "three_quarter", "side", "back"]);
        for one in made.as_array().unwrap() {
            let words = one["words"].as_str().unwrap();
            assert!(words.contains("the same character") || words.starts_with("Turn the character"), "{words}");
            assert!(words.ends_with("full body, with the same face, hair and clothes, on a plain light grey background.") || one["key"] == "back", "{words}");
        }
        // Klein: the turned views say one person, so it does not draw two.
        assert!(made[1]["words"].as_str().unwrap().contains("three-quarter angle, one person alone"));
        assert!(made[2]["words"].as_str().unwrap().contains("in profile, one person alone"));
        assert!(made[3]["words"].as_str().unwrap().contains("from behind"));
        assert_eq!(made[2]["label"], "Side");
    }

    #[test]
    fn views_side_by_side_as_tall_as_each_other() {
        let ids: Vec<String> = ["a", "b", "c", "d"].iter().map(|one| one.to_string()).collect();
        // Four portraits of 768 x 1024: (2048 - 5 * 24) / (4 * 0.75) = 642.67 tall.
        let made = layout(&ids, &[(768, 1024); 4]).unwrap();
        assert_eq!(made["height"], 642.0 + 48.0);
        assert_eq!(made["background"]["colour"], BACKGROUND);
        let pieces = made["pieces"].as_array().unwrap();
        assert_eq!(pieces.len(), 4);
        // 642 * 0.75 = 481.5, floored: 481 wide each, laid from 24 with 24 between.
        let centres: Vec<f64> = pieces.iter().map(|one| one["x"].as_f64().unwrap()).collect();
        assert_eq!(centres, [24.0 + 240.5, 529.0 + 240.5, 1034.0 + 240.5, 1539.0 + 240.5]);
        assert!(pieces.iter().all(|one| one["width"] == 481.0 && one["y"] == 24.0 + 321.0));
        assert_eq!(made["width"], 2044.0);
        // The collage takes it as it is.
        let asked = crate::collage::clean(&made).unwrap();
        assert_eq!((asked.width, asked.height, asked.pieces.len()), (2048, 688, 4));
        assert_eq!(asked.pieces.iter().map(|one| one.id.as_str()).collect::<Vec<_>>(), ["a", "b", "c", "d"]);
    }

    #[test]
    fn a_view_is_no_taller_than_its_limit_and_shapes_are_kept() {
        let ids: Vec<String> = ["a", "b"].iter().map(|one| one.to_string()).collect();
        let made = layout(&ids, &[(512, 1024), (1024, 1024)]).unwrap();
        assert_eq!(made["height"], 1024.0 + 48.0);
        let pieces = made["pieces"].as_array().unwrap();
        assert_eq!((pieces[0]["width"].as_f64(), pieces[1]["width"].as_f64()), (Some(512.0), Some(1024.0)));
        assert_eq!(made["width"], 24.0 + 512.0 + 24.0 + 1024.0 + 24.0);
        assert_eq!(pieces[1]["x"], 24.0 + 512.0 + 24.0 + 512.0);
    }

    #[test]
    fn too_few_or_too_many_or_a_size_missing_is_refused() {
        let ids = |count: usize| (0..count).map(|one| one.to_string()).collect::<Vec<_>>();
        let refused = Err("A character sheet lays out 2 to 6 views.".to_string());
        assert_eq!(layout(&ids(1), &[(1, 1)]), refused);
        assert_eq!(layout(&ids(7), &[(1, 1); 7]), refused);
        assert_eq!(layout(&ids(3), &[(1, 1); 2]), refused);
        assert!(layout(&ids(6), &[(64, 64); 6]).is_ok());
        assert!(layout(&ids(2), &[(0, 0); 2]).is_ok());
    }
}
