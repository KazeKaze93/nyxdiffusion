//! A character sheet: one character seen from several sides, each view drawn by an edit model
//! (Change, with a sentence of its own for each view) and the views laid side by side on one
//! light canvas as a collage (`collage::compose`); under them, when asked for, the character's
//! colours as a row of swatches (`palette_of`, `paint_palette`).

use serde_json::{json, Value};

use crate::pictures::Pixels;
use crate::pixel;

/// Klein drew two figures for "from the side" and a profile for "turned three-quarters": telling
/// it to turn the character, one person alone, gives the view asked for (Qwen draws either).
/// The views a sheet is made of, in their order: (key, the page's label, the words an edit model
/// is told, in English, never translated: `// told to a model` keeps them out of the page's strings).
pub const VIEWS: [(&str, &str, &str); 5] = [
    ("front", "Front", "Show the same character from the front, standing, full body, with the same face, hair and clothes, on a plain light grey background."), // told to a model
    ("three_quarter", "Three-quarter", "Turn the character a little to the left, so the character is seen at a three-quarter angle, one person alone, standing, full body, with the same face, hair and clothes, on a plain light grey background."), // told to a model
    ("side", "Side", "Turn the character ninety degrees to face the left side of the picture, seen in profile, one person alone, standing, full body, with the same face, hair and clothes, on a plain light grey background."), // told to a model
    ("back", "Back", "Show the same character from behind, standing, full body, with the same hair and clothes, on a plain light grey background."), // told to a model
    ("clothes", "The clothes", "Show only the clothes, shoes and accessories of this character, taken off and laid out flat side by side, each piece whole and apart from the others, seen from above, with no person and no mannequin, on a plain light grey background."), // told to a model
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
/// The most colours of the palette, and how tall their row is.
pub const COLOURS: usize = 5;
const SWATCHES: f64 = 72.0;

/// The views as the page takes them.
pub fn views() -> Value {
    Value::Array(VIEWS.iter().map(|(key, label, words)| json!({"key": key, "label": label, "words": words})).collect())
}

/// The collage (`collage::clean`'s body) of views of these sizes (width, height), in order: each
/// as tall as the others, side by side with GAP around and between, the sheet no wider than
/// WIDEST and no view taller than TALLEST_VIEW; with `palette`, room for its row under them. Err
/// with the words of the refusal.
pub fn layout(ids: &[String], sizes: &[(u32, u32)], palette: bool) -> Result<Value, String> {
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
    Ok(json!({"width": x.min(WIDEST), "height": tall + 2.0 * GAP + if palette { SWATCHES + GAP } else { 0.0 }, "background": {"colour": BACKGROUND}, "pieces": pieces}))
}

/// The character's own colours, the one that covers most first: those of the first view without
/// its background (the colour of its upper corners). Colours hardly there, and ones the eye takes
/// for another of the row, are left out, so there may be fewer than COLOURS, or none.
pub fn palette_of(view: &Pixels) -> Vec<[u8; 3]> {
    let block = (view.width.max(view.height) / 128).max(1);
    let (small, _) = pixel::blocks(view, None, block);
    let (width, count) = (small.width as usize, small.width as usize * small.height as usize);
    if count == 0 {
        return Vec::new();
    }
    let at = |index: usize| [small.data[index * 3], small.data[index * 3 + 1], small.data[index * 3 + 2]];
    let far = |a: [u8; 3], b: [u8; 3]| (0..3).map(|c| i32::from(a[c]).abs_diff(i32::from(b[c]))).max().unwrap_or(0);
    let corners = [at(0), at(width - 1)];
    let figure: Vec<u8> = (0..count).map(|index| if corners.iter().any(|corner| far(*corner, at(index)) <= 20) { 0 } else { 255 }).collect();
    let opaque = figure.iter().filter(|one| **one > 0).count();
    if opaque == 0 {
        return Vec::new();
    }
    let found = pixel::own_palette(&small, Some(&figure), 12);
    let mut shares = vec![0usize; found.len()];
    for index in (0..count).filter(|index| figure[*index] > 0) {
        let nearest = (0..found.len()).min_by_key(|one| far(found[*one], at(index))).unwrap_or(0);
        shares[nearest] += 1;
    }
    let mut order: Vec<usize> = (0..found.len()).collect();
    order.sort_by_key(|one| std::cmp::Reverse(shares[*one]));
    let mut kept: Vec<[u8; 3]> = Vec::new();
    for one in order {
        if kept.len() < COLOURS && shares[one] * 100 >= opaque && kept.iter().all(|other| far(*other, found[one]) > 32) {
            kept.push(found[one]);
        }
    }
    kept
}

/// The palette's row, swatches of one width side by side, in the room `layout` left at the bottom.
pub fn paint_palette(sheet: &mut Pixels, palette: &[[u8; 3]]) {
    let (width, height, channels) = (sheet.width as usize, sheet.height as usize, sheet.channels);
    let (gap, tall) = (GAP as usize, SWATCHES as usize);
    if palette.is_empty() || height < tall + 2 * gap || width < 2 * gap + palette.len() {
        return;
    }
    let each = (width - 2 * gap) / palette.len();
    for (place, colour) in palette.iter().enumerate() {
        for y in height - gap - tall..height - gap {
            for x in gap + place * each..gap + (place + 1) * each {
                for c in 0..channels.min(3) {
                    sheet.data[(y * width + x) * channels + c] = colour[c];
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_colours_are_the_characters_and_not_its_backgrounds() {
        // A light grey picture, a red coat over a third of it, blue trousers, and a speck of green.
        let (width, height) = (400u32, 600u32);
        let mut data = Vec::new();
        for y in 0..height {
            for x in 0..width {
                let inside = (100..300).contains(&x);
                data.extend_from_slice(&if inside && (100..350).contains(&y) { [200u8, 30, 30] } else if inside && (350..550).contains(&y) { [30, 40, 160] } else if x < 8 && y > 590 { [0, 255, 0] } else { [230, 230, 228] });
            }
        }
        let view = Pixels::new(width, height, 3, data);
        assert_eq!(palette_of(&view), [[200, 30, 30], [30, 40, 160]]);
        // Nothing but the background: no colours, and no row.
        let empty = Pixels::new(64, 64, 3, vec![230; 64 * 64 * 3]);
        assert!(palette_of(&empty).is_empty());
        // The row is at the bottom, inside the gaps.
        let ids: Vec<String> = ["a", "b"].iter().map(|one| one.to_string()).collect();
        let plain = layout(&ids, &[(512, 1024); 2], false).unwrap();
        let taller = layout(&ids, &[(512, 1024); 2], true).unwrap();
        assert_eq!(taller["height"].as_f64().unwrap() - plain["height"].as_f64().unwrap(), 96.0);
        let mut sheet = Pixels::new(200, 200, 3, vec![230; 200 * 200 * 3]);
        paint_palette(&mut sheet, &[[200, 30, 30], [30, 40, 160]]);
        let at = |x: usize, y: usize| [sheet.data[(y * 200 + x) * 3], sheet.data[(y * 200 + x) * 3 + 1], sheet.data[(y * 200 + x) * 3 + 2]];
        assert_eq!([at(24, 104), at(99, 175), at(100, 175), at(175, 104)], [[200, 30, 30], [200, 30, 30], [30, 40, 160], [30, 40, 160]]);
        assert_eq!([at(23, 104), at(176, 104), at(50, 103), at(50, 176)], [[230; 3]; 4]);
        // Too small a picture is left alone.
        let mut tiny = Pixels::new(10, 10, 3, vec![230; 300]);
        paint_palette(&mut tiny, &[[0; 3]]);
        assert!(tiny.data.iter().all(|one| *one == 230));
    }

    #[test]
    fn each_view_has_its_own_words() {
        let made = views();
        let keys: Vec<&str> = made.as_array().unwrap().iter().map(|one| one["key"].as_str().unwrap()).collect();
        assert_eq!(keys, ["front", "three_quarter", "side", "back", "clothes"]);
        assert!(made[4]["words"].as_str().unwrap().contains("no person"));
        for one in &made.as_array().unwrap()[..4] {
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
        let made = layout(&ids, &[(768, 1024); 4], false).unwrap();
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
        let made = layout(&ids, &[(512, 1024), (1024, 1024)], false).unwrap();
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
        assert_eq!(layout(&ids(1), &[(1, 1)], false), refused);
        assert_eq!(layout(&ids(7), &[(1, 1); 7], false), refused);
        assert_eq!(layout(&ids(3), &[(1, 1); 2], false), refused);
        assert!(layout(&ids(6), &[(64, 64); 6], false).is_ok());
        assert!(layout(&ids(2), &[(0, 0); 2], false).is_ok());
    }
}
