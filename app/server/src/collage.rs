//! Collage (`POST /collage`): pictures of the tray, cut out or whole, laid on a canvas made a
//! picture of its own. A port of nyxdiffusion/collage.py and `Works.answer_collage`; the
//! figure of a piece to be cut out comes from the worker's background removal model.
//!
//! A collage is asked for as {"width", "height", "background", "pieces"}:
//!     background  {"colour": "#rrggbb"} or {"id": a picture}, cut to cover the canvas
//!     pieces      [{"id", "x", "y", "width", "cut", "flip"}], the first lowest: x and y the
//!                 middle of the piece on the canvas, width its width there

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::pictures::{self, Filter, Pixels};

pub const MOST: usize = 12;
const SIDE: (f64, f64) = (256.0, 2048.0);
const PEOPLE: [&str; 13] = ["1girl", "2girls", "3girls", "multiple girls", "1boy", "2boys", "3boys", "multiple boys", "1other",
    "2others", "multiple others", "solo", "couple"];
/// What was a piece's own and not the collage's: its own words and cards, its regions, what
/// was done to it.
const NOT_CARRIED: [&str; 14] = ["own", "drawn", "repaint", "redraw", "instruct", "extend", "addon_tool", "repair", "fixed", "regions", "imported", "like", "references", "controls"];

pub enum Background {
    Colour([u8; 3]),
    Picture(String),
}

pub struct Piece {
    pub id: String,
    x: f64,
    y: f64,
    width: f64,
    pub cut: bool,
    flip: bool,
}

pub struct Collage {
    pub width: u32,
    pub height: u32,
    pub background: Background,
    pub pieces: Vec<Piece>,
}

/// `_number`: a number held within [low, high]; None for anything else (bool and NaN too).
fn number(value: Option<&Value>, low: f64, high: f64) -> Option<f64> {
    let value = value?.as_f64().filter(|value| !value.is_nan())?;
    Some(value.min(high).max(low))
}

fn id_of(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).filter(|id| !id.is_empty()).map(str::to_string)
}

/// `collage.clean`: a collage as asked for, checked; Err with the words of the refusal.
pub fn clean(body: &Value) -> Result<Collage, String> {
    static COLOUR: OnceLock<Regex> = OnceLock::new();
    let colour = COLOUR.get_or_init(|| Regex::new(r"^#[0-9a-fA-F]{6}$").expect("a fixed pattern"));
    let Value::Object(body) = body else { return Err("No collage was given.".into()) };
    let mut sizes = [0u32; 2];
    for (slot, key) in sizes.iter_mut().zip(["width", "height"]) {
        let value = number(body.get(key), SIDE.0, SIDE.1).ok_or("The canvas needs a width and a height.")?;
        *slot = ((value / 8.0).round_ties_even() as u32) * 8;
    }
    let [width, height] = sizes;
    let given = body.get("background").and_then(Value::as_object);
    let background = match (given.and_then(|given| id_of(given.get("id"))), given.and_then(|given| given.get("colour")).and_then(Value::as_str)) {
        (Some(id), _) => Background::Picture(id),
        (None, Some(text)) if colour.is_match(text) => {
            let at = |from: usize| u8::from_str_radix(&text[from..from + 2], 16).unwrap_or(255);
            Background::Colour([at(1), at(3), at(5)])
        }
        _ => Background::Colour([255, 255, 255]),
    };
    let pieces = match body.get("pieces") {
        Some(Value::Array(pieces)) if !pieces.is_empty() => pieces,
        _ => return Err("Put a picture on the canvas first.".into()),
    };
    if pieces.len() > MOST {
        return Err(format!("A collage takes {MOST} pictures at most."));
    }
    let (w, h) = (f64::from(width), f64::from(height));
    let mut made = Vec::new();
    for piece in pieces {
        let Some(id) = id_of(piece.get("id")).filter(|_| piece.is_object()) else {
            return Err("A piece of the collage is not a picture.".into());
        };
        let x = number(piece.get("x"), -w, 2.0 * w);
        let y = number(piece.get("y"), -h, 2.0 * h);
        let size = number(piece.get("width"), 16.0, 4.0 * w.max(h));
        let (Some(x), Some(y), Some(size)) = (x, y, size) else { return Err("A collage item has no position.".into()) };
        made.push(Piece { id, x, y, width: size, cut: piece.get("cut") == Some(&Value::Bool(true)), flip: piece.get("flip") == Some(&Value::Bool(true)) });
    }
    Ok(Collage { width, height, background, pieces: made })
}

/// `collage.compose`: the canvas with its pieces on it. `open(id)` gives a picture (RGB, or RGBA
/// when it was cut out: what is clear in it stays clear on the canvas) or None;
/// `masks` the figure of each piece to be cut out (by its id), when the host has a model.
pub fn compose(collage: &Collage, open: &mut dyn FnMut(&str) -> Option<Pixels>, masks: &HashMap<String, Pixels>) -> Result<Pixels, String> {
    let (width, height) = (collage.width, collage.height);
    let mut canvas = match &collage.background {
        Background::Picture(id) => {
            let image = open(id).ok_or("The background picture is gone from the library.")?;
            let (rgb, alpha) = pictures::parted(&image);
            pictures::cover(&alpha.map_or(rgb.clone(), |alpha| pictures::on_white(&rgb, &alpha)), width, height)
        }
        Background::Colour(rgb) => Pixels::new(width, height, 3, rgb.iter().copied().cycle().take(width as usize * height as usize * 3).collect()),
    };
    for piece in &collage.pieces {
        let image = open(&piece.id).ok_or("A picture of the collage is gone from the library.")?;
        let w = (piece.width.round_ties_even() as i64).max(1) as u32;
        let h = ((piece.width * f64::from(image.height) / f64::from(image.width)).round_ties_even() as i64).max(1) as u32;
        let full = |picture: &Pixels| [0.0, 0.0, f64::from(picture.width), f64::from(picture.height)];
        let same = |picture: &Pixels| (picture.width, picture.height) == (w, h);
        let sized = |picture: &Pixels| if same(picture) { picture.clone() } else { pictures::resize(picture, w, h, Filter::Lanczos, full(picture)) };
        let (rgb, alpha) = pictures::parted(&image);
        let (mut image, alpha) = crate::export::resized(&rgb, alpha.as_deref(), w, h);
        let mut mask = match masks.get(&piece.id).filter(|_| piece.cut) {
            Some(mask) => sized(mask),
            None => Pixels::new(w, h, 1, vec![255; w as usize * h as usize]),
        };
        for (shown, a) in mask.data.iter_mut().zip(alpha.iter().flatten()) {
            *shown = ((u32::from(*shown) * u32::from(*a) + 127) / 255) as u8;
        }
        if piece.flip {
            image = pictures::mirror(&image);
            mask = pictures::mirror(&mask);
        }
        let x = (piece.x - f64::from(w) / 2.0).round_ties_even() as i64;
        let y = (piece.y - f64::from(h) / 2.0).round_ties_even() as i64;
        pictures::paste(&mut canvas, &image, x, y, &mask.data);
    }
    Ok(canvas)
}

/// `collage.words_of`: the words of the pieces, then those of the background picture, each tag
/// once. A piece's own background is not on the canvas, so its tag goes; so does "no humans"
/// of a background when the pieces bring someone.
pub fn words_of(pieces: &[String], background: &str) -> String {
    fn take(prompt: &str, drop: &dyn Fn(&str) -> bool, seen: &mut HashSet<String>, kept: &mut Vec<String>) {
        for piece in prompt.split(',') {
            let tag = crate::py::strip(piece);
            let low = tag.to_lowercase();
            if !tag.is_empty() && !seen.contains(&low) && !drop(&low) {
                seen.insert(low);
                kept.push(tag.to_string());
            }
        }
    }
    let (mut seen, mut kept) = (HashSet::new(), Vec::new());
    take(&pieces.join(", "), &|low| low.ends_with("background"), &mut seen, &mut kept);
    let people = seen.iter().any(|low| PEOPLE.contains(&low.as_str()));
    take(background, &|low| people && low == "no humans", &mut seen, &mut kept);
    kept.join(", ")
}

/// The params of the collage: those of its first piece as other tools carry them, without
/// what was that piece's own, with the collage's words and size.
pub fn params_of(first: &Map<String, Value>, words: &str, collage: &Collage) -> Map<String, Value> {
    let mut params = crate::making::carried(first);
    for key in NOT_CARRIED {
        params.remove(key);
    }
    params.insert("prompt".into(), json!(words.chars().take(crate::request::MAX_TEXT).collect::<String>()));
    params.insert("width".into(), json!(collage.width));
    params.insert("height".into(), json!(collage.height));
    params.insert("collage".into(), json!(collage.pieces.len()));
    params
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_words_drop_a_piece_background_and_no_humans_beside_people() {
        let words = words_of(&["1girl, white background, smile".into(), "Smile, cat".into()], "forest, no humans, simple background");
        assert_eq!(words, "1girl, smile, cat, forest, simple background");
        assert_eq!(words_of(&["cat".into()], "no humans"), "cat, no humans");
    }

    #[test]
    fn edit_002_what_is_clear_in_a_piece_stays_clear_on_the_canvas() {
        let asked = clean(&json!({"width": 256, "height": 256, "background": {"colour": "#00ff00"},
            "pieces": [{"id": "a", "x": 128, "y": 128, "width": 64}, {"id": "a", "x": 32, "y": 128, "width": 32, "flip": true}]})).unwrap();
        // Red, its left half clear with blue left under it.
        let image = Pixels::new(64, 64, 4, (0..64 * 64).flat_map(|at| if at % 64 < 32 { [0, 0, 255, 0] } else { [255, 0, 0, 255] }).collect());
        let made = compose(&asked, &mut |_| Some(image.clone()), &HashMap::new()).unwrap();
        let at = |x: usize| made.data[(128 * 256 + x) * 3..][..3].to_vec();
        assert_eq!((at(100), at(150)), (vec![0, 255, 0], vec![255, 0, 0]));
        assert_eq!((at(22), at(44)), (vec![255, 0, 0], vec![0, 255, 0]), "a flipped one has its clear half on the right");
    }

    #[test]
    fn a_collage_is_refused_as_the_engine_refuses_it() {
        let refused = |body: Value| clean(&body).err().unwrap_or_default();
        assert_eq!(refused(json!([])), "No collage was given.");
        assert_eq!(refused(json!({"width": true, "height": 512})), "The canvas needs a width and a height.");
        assert_eq!(refused(json!({"width": 512, "height": 512})), "Put a picture on the canvas first.");
        assert_eq!(refused(json!({"width": 512, "height": 512, "pieces": [{"id": ""}]})), "A piece of the collage is not a picture.");
        assert_eq!(refused(json!({"width": 512, "height": 512, "pieces": [{"id": "a", "x": 1, "y": 1}]})), "A collage item has no position.");
        let made = clean(&json!({"width": 300, "height": 5000, "background": {"colour": "#A0b0C0"}, "pieces": [{"id": "a", "x": -9999, "y": 1, "width": 1, "cut": 1}]})).unwrap();
        assert_eq!((made.width, made.height), (304, 2048));
        assert!(matches!(made.background, Background::Colour([160, 176, 192])));
        assert_eq!((made.pieces[0].x, made.pieces[0].width, made.pieces[0].cut), (-304.0, 16.0, false));
    }
}
