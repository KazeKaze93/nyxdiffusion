//! Fix's Light tool. Without a model: the picture's depth map read as a relief, its slopes lit by
//! one light (and up to two more) from a direction and a height, with a colour, over the light the picture has (a
//! surface facing the viewer keeps its brightness, one turned to the light brightens, one turned
//! away darkens). With a model: the words that tell an edit model the same light.

use serde_json::{json, Map, Value};

use crate::cv::{self, Mat};
use crate::pictures::{self, Pixels};

/// The light the page starts with: warm, from the upper left, half way up.
pub const START: Light = Light { from: 135.0, height: 35.0, colour: [255, 214, 160], strength: 60.0, ambient: 50.0, relief: 50.0, more: [None; MORE] };
/// How many lights Light takes beside the first.
pub const MORE: usize = 2;
pub const NO_MORE: &str = "Light takes at most three lights.";
pub const NO_OTHER: &str = "Each other light is a set of numbers.";
pub const NO_LIGHT: &str = "The light is a set of numbers.";
pub const NO_FROM: &str = "The light comes from 0 to 360 degrees.";
pub const NO_HEIGHT: &str = "The light stands 5 to 90 degrees high.";
pub const NO_COLOUR: &str = "The light's colour is written #rrggbb.";
pub const NO_STRENGTH: &str = "The light's strength is 0 to 100.";
pub const NO_AMBIENT: &str = "The light around is 0 to 100.";
pub const NO_RELIEF: &str = "The relief is 0 to 100.";
/// How far a strength of 100 lights a surface turned full to the light, over the light around.
const GAIN: f32 = 1.5;
/// How high the relief of a depth of 0..1 stands at a relief of 100, in the picture's long sides.
const STEEP: f32 = 0.5;
/// A slope much steeper than this is not a surface but where one thing stands before another (a
/// figure before the sky): it fades to flat there, or the edge would glow or go black.
const EDGE: f32 = 1.2;
/// How far round an edge the light stays flat, in pixels: the depth is smoothed by one before its
/// slopes are read, which spreads a step over about three either side.
const EDGE_REACH: usize = 3;

/// One light. `from`: the side it comes from, in degrees, 0 the right, 90 above, 180 the left,
/// 270 below. `height`: how high it stands over the picture, 90 straight in front.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Light {
    pub from: f32,
    pub height: f32,
    pub colour: [u8; 3],
    pub strength: f32,
    pub ambient: f32,
    pub relief: f32,
    /// The other lights, each from its own side with its own colour and strength; the light
    /// around and the relief are the first light's, for all.
    pub more: [Option<Other>; MORE],
}

/// A light beside the first: as the first one, without the light around and the relief.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Other {
    pub from: f32,
    pub height: f32,
    pub colour: [u8; 3],
    pub strength: f32,
}

fn hex([r, g, b]: [u8; 3]) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

impl Other {
    /// This light as a whole one, the light around and the relief the first one's.
    fn whole(&self, first: &Light) -> Light {
        Light { from: self.from, height: self.height, colour: self.colour, strength: self.strength, more: [None; MORE], ..*first }
    }
}

impl Light {
    pub fn wire(&self) -> Value {
        let mut wire = json!({"from": self.from, "height": self.height, "colour": hex(self.colour),
               "strength": self.strength, "ambient": self.ambient, "relief": self.relief});
        let more: Vec<Value> = self.more.iter().flatten().map(|other| json!({"from": other.from, "height": other.height, "colour": hex(other.colour), "strength": other.strength})).collect();
        if !more.is_empty() {
            wire["more"] = Value::Array(more);
        }
        wire
    }

    /// This light and the others, each as a whole one.
    fn all(&self) -> Vec<Light> {
        let first = Light { more: [None; MORE], ..*self };
        std::iter::once(first).chain(self.more.iter().flatten().map(|other| other.whole(self))).collect()
    }

    /// The direction to the light: across (right), down the picture, towards the viewer.
    fn towards(&self) -> [f32; 3] {
        let (across, up) = (self.from.to_radians(), self.height.to_radians());
        [up.cos() * across.cos(), -up.cos() * across.sin(), up.sin()]
    }
}

/// A light as the page sends it; what it leaves out is START's.
pub fn clean(given: Option<&Value>) -> Result<Light, &'static str> {
    let empty = Map::new();
    let given = match given {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(given)) => given,
        Some(_) => return Err(NO_LIGHT),
    };
    let first = side(given, &START)?;
    let mut more = [None; MORE];
    match given.get("more") {
        None | Some(Value::Null) => {}
        Some(Value::Array(others)) if others.len() <= MORE => {
            for (slot, other) in more.iter_mut().zip(others) {
                let Value::Object(other) = other else { return Err(NO_OTHER) };
                let made = side(other, &START)?;
                *slot = Some(Other { from: made.from, height: made.height, colour: made.colour, strength: made.strength });
            }
        }
        Some(Value::Array(_)) => return Err(NO_MORE),
        Some(_) => return Err(NO_OTHER),
    }
    Ok(Light { more, ..first })
}

/// One light of `given`, what it leaves out `start`'s.
fn side(given: &Map<String, Value>, start: &Light) -> Result<Light, &'static str> {
    let number = |key: &str, start: f32, low: f32, high: f32, why: &'static str| -> Result<f32, &'static str> {
        match given.get(key) {
            None => Ok(start),
            Some(value) => match value.as_f64() {
                Some(found) if (f64::from(low)..=f64::from(high)).contains(&found) => Ok(found as f32),
                _ => Err(why),
            },
        }
    };
    let colour = match given.get("colour") {
        None => start.colour,
        Some(value) => colour_of(value.as_str().unwrap_or("")).ok_or(NO_COLOUR)?,
    };
    Ok(Light {
        from: number("from", start.from, 0.0, 360.0, NO_FROM)?,
        height: number("height", start.height, 5.0, 90.0, NO_HEIGHT)?,
        colour,
        strength: number("strength", start.strength, 0.0, 100.0, NO_STRENGTH)?,
        ambient: number("ambient", start.ambient, 0.0, 100.0, NO_AMBIENT)?,
        relief: number("relief", start.relief, 0.0, 100.0, NO_RELIEF)?,
        more: [None; MORE],
    })
}

fn colour_of(text: &str) -> Option<[u8; 3]> {
    let hex = text.strip_prefix('#')?;
    if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let part = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok();
    Some([part(0)?, part(2)?, part(4)?])
}

/// The picture lit by `light` at `size`, its relief read from `depth` (0..1, near bright, of
/// any size).
pub fn lit(picture: &Pixels, depth: &Mat, light: &Light, size: (u32, u32)) -> Pixels {
    let (w, h) = (size.0 as usize, size.1 as usize);
    let rgb = if (picture.width, picture.height) == size {
        picture.clone()
    } else {
        pictures::resize(picture, size.0, size.1, pictures::Filter::Bicubic, [0.0, 0.0, f64::from(picture.width), f64::from(picture.height)])
    };
    let long = w.max(h) as f32;
    // The slopes of the relief, in pixels of height to pixels across (each difference spans two
    // pixels), from the depth barely smoothed: an edge where one thing stands before another is
    // steep and narrow there, and is faded out whole before the slopes are smoothed, so the light
    // falls on shapes and no rim glows round a figure.
    let height = cv::gaussian(&cv::resize_linear(depth, w, h), 1.0);
    let steep = light.relief / 100.0 * STEEP * long / 2.0;
    let at = |x: usize, y: usize| height.data[y * w + x];
    let mut slopes = Mat::new(w, h, 2);
    let mut steepest = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let across = (at((x + 1).min(w - 1), y) - at(x.saturating_sub(1), y)) * steep;
            let down = (at(x, (y + 1).min(h - 1)) - at(x, y.saturating_sub(1))) * steep;
            slopes.data[(y * w + x) * 2] = across;
            slopes.data[(y * w + x) * 2 + 1] = down;
            steepest[y * w + x] = across.hypot(down);
        }
    }
    // An edge fades out with the gentler slopes beside it, where its smoothing spread it.
    let steepest = widest(&widest(&steepest, w, h, 1, EDGE_REACH), w, h, w, EDGE_REACH);
    for (i, most) in steepest.iter().enumerate() {
        let keep = (-(most * most) / (EDGE * EDGE)).exp();
        slopes.data[i * 2] *= keep;
        slopes.data[i * 2 + 1] *= keep;
    }
    let slopes = cv::gaussian(&slopes, f64::from(1.0 + long * 0.006));
    let around = light.ambient / 100.0;
    // Each light: where it is, how far it reaches, its colour.
    let lights: Vec<([f32; 3], f32, [f32; 3])> = light
        .all()
        .iter()
        .map(|one| {
            let most = f32::from(*one.colour.iter().max().unwrap()).max(1.0);
            (one.towards(), one.strength / 100.0 * GAIN, one.colour.map(|c| f32::from(c) / most))
        })
        .collect();
    // A surface facing the viewer keeps its brightness: the gains are over its light.
    let facing = around + lights.iter().map(|(towards, reach, _)| reach * towards[2]).sum::<f32>();
    let mut out = vec![0u8; w * h * 3];
    for i in 0..w * h {
        let (across, down) = (slopes.data[i * 2], slopes.data[i * 2 + 1]);
        let size = (across * across + down * down + 1.0).sqrt();
        let mut got = [around; 3];
        for (towards, reach, tint) in &lights {
            let shade = ((-across * towards[0] - down * towards[1] + towards[2]) / size).max(0.0);
            for c in 0..3 {
                got[c] += reach * shade * tint[c];
            }
        }
        let place = i * rgb.channels;
        for c in 0..3 {
            let gain = if facing < 1e-3 { 1.0 } else { got[c] / facing };
            out[i * 3 + c] = (f32::from(rgb.data[place + c]) * gain).round().clamp(0.0, 255.0) as u8;
        }
    }
    Pixels::new(size.0, size.1, 3, out)
}

/// The largest of `values` (rows of `w`) within `reach` steps of `step` either way: one pass of a
/// square maximum (step 1 along rows, step `w` down columns).
fn widest(values: &[f32], w: usize, h: usize, step: usize, reach: usize) -> Vec<f32> {
    let (along, count) = if step == 1 { (w, h) } else { (h, w) };
    let mut out = vec![0.0f32; values.len()];
    for line in 0..count {
        let start = if step == 1 { line * w } else { line };
        for at in 0..along {
            let (low, high) = (at.saturating_sub(reach), (at + reach).min(along - 1));
            out[start + at * step] = (low..=high).map(|near| values[start + near * step]).fold(0.0, f32::max);
        }
    }
    out
}

/// The words that tell an edit model to finish this light: the version lit by `lit` is its
/// reference, so the model is asked to make that light believable, not to invent one.
pub fn words(light: &Light) -> String {
    let around = if light.ambient <= 25.0 { " The rest of the picture is dark." } else { "" };
    // Said to a model, in English, never translated: the page's strings script does not take it.
    const ASK: &str = "Make the lighting look natural and believable, as it is lit now:";
    let each: Vec<String> = light
        .all()
        .iter()
        .map(|one| {
            let (what, coming, height) = told(one);
            let article = if what.starts_with(['a', 'e', 'i', 'o', 'u']) { "an" } else { "a" };
            format!("{article} {what} light coming {coming}{height}")
        })
        .collect();
    format!("{ASK} {}.{around} Keep everything else as it is.", joined(&each))
}

/// "a, b and c".
fn joined(each: &[String]) -> String {
    match each {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// The light alone, as IC-Light reads words (CLIP's tags, not an ask): "strong, orange light
/// coming from the left, dark shadows"; each light so, one after the other.
pub fn short_words(light: &Light) -> String {
    let around = if light.ambient <= 25.0 { ", dark shadows" } else { "" };
    let each: Vec<String> = light
        .all()
        .iter()
        .map(|one| {
            let (what, coming, height) = told(one);
            format!("{what} light coming {coming}{height}")
        })
        .collect();
    format!("{}{around}", each.join(", "))
}

/// What `words` and `short_words` say of a light: how strong and its colour, where it comes
/// from, how high.
fn told(light: &Light) -> (String, String, &'static str) {
    const SIDES: [&str; 8] = ["the right", "the upper right", "above", "the upper left", "the left", "the lower left", "below", "the lower right"];
    let side = SIDES[((light.from / 45.0).round() as usize) % 8];
    let coming = if light.height >= 75.0 { "from straight in front".to_string() } else { format!("from {side}") };
    let height = if light.height < 20.0 { ", low, with long shadows" } else if (55.0..75.0).contains(&light.height) { ", from high up" } else { "" };
    let how = if light.strength >= 70.0 { "strong, " } else if light.strength <= 30.0 { "soft, " } else { "" };
    (format!("{how}{}", colour_words(light.colour)), coming, height)
}

/// A light's colour in words: white when it is near grey, "pale" when it is little coloured (a
/// model told "blue" floods the picture with it).
fn colour_words(colour: [u8; 3]) -> String {
    let [r, g, b] = colour.map(|c| f32::from(c) / 255.0);
    let (most, least) = (r.max(g).max(b), r.min(g).min(b));
    let span = most - least;
    if span < 0.15 * most.max(1e-3) {
        return "white".into();
    }
    let hue = 60.0
        * if most == r {
            ((g - b) / span).rem_euclid(6.0)
        } else if most == g {
            (b - r) / span + 2.0
        } else {
            (r - g) / span + 4.0
        };
    let name = match hue {
        h if !(15.0..330.0).contains(&h) => "red",
        h if h < 45.0 => "orange",
        h if h < 70.0 => "yellow",
        h if h < 170.0 => "green",
        h if h < 260.0 => "blue",
        _ => "purple",
    };
    if span < 0.5 * most { format!("pale {name}") } else { name.into() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat(value: u8, w: u32, h: u32) -> Pixels {
        Pixels::new(w, h, 3, vec![value; (w * h * 3) as usize])
    }

    /// A depth map of a dome in the middle (1 at its top, 0 at its foot), w × h.
    fn dome(w: usize, h: usize) -> Mat {
        let r = w.min(h) as f32 * 0.4;
        let data = (0..w * h)
            .map(|i| {
                let (x, y) = ((i % w) as f32 - w as f32 / 2.0, (i / w) as f32 - h as f32 / 2.0);
                (1.0 - (x * x + y * y) / (r * r)).max(0.0).sqrt()
            })
            .collect();
        Mat { w, h, c: 1, data }
    }

    fn grey(picture: &Pixels, x: usize, y: usize) -> u8 {
        picture.data[(y * picture.width as usize + x) * 3]
    }

    #[test]
    fn the_light_is_checked() {
        assert_eq!(clean(None), Ok(START));
        assert_eq!(clean(Some(&Value::Null)), Ok(START));
        assert_eq!(clean(Some(&json!({}))), Ok(START));
        assert_eq!(clean(Some(&json!(3))), Err(NO_LIGHT));
        assert_eq!(clean(Some(&json!([1]))), Err(NO_LIGHT));
        let made = clean(Some(&json!({"from": 0, "height": 90, "colour": "#A0b0C0", "strength": 0, "ambient": 100, "relief": 100}))).unwrap();
        assert_eq!(made, Light { from: 0.0, height: 90.0, colour: [160, 176, 192], strength: 0.0, ambient: 100.0, relief: 100.0, more: [None; MORE] });
        assert_eq!(clean(Some(&json!({"from": 360}))).unwrap().from, 360.0);
        assert_eq!(clean(Some(&json!({"height": 5}))).unwrap().height, 5.0);
        for (given, why) in [
            (json!({"from": -1}), NO_FROM),
            (json!({"from": 360.5}), NO_FROM),
            (json!({"from": "90"}), NO_FROM),
            (json!({"height": 4.9}), NO_HEIGHT),
            (json!({"height": 91}), NO_HEIGHT),
            (json!({"colour": "fff"}), NO_COLOUR),
            (json!({"colour": "#ffff"}), NO_COLOUR),
            (json!({"colour": "#gg0000"}), NO_COLOUR),
            (json!({"colour": "#ff00001"}), NO_COLOUR),
            (json!({"colour": 5}), NO_COLOUR),
            (json!({"colour": null}), NO_COLOUR),
            (json!({"strength": 101}), NO_STRENGTH),
            (json!({"strength": true}), NO_STRENGTH),
            (json!({"ambient": -0.1}), NO_AMBIENT),
            (json!({"relief": 100.01}), NO_RELIEF),
        ] {
            assert_eq!(clean(Some(&given)), Err(why), "{given}");
        }
        assert_eq!(START.wire(), json!({"from": 135.0, "height": 35.0, "colour": "#ffd6a0", "strength": 60.0, "ambient": 50.0, "relief": 50.0}));
        assert_eq!(clean(Some(&START.wire())), Ok(START));
    }

    #[test]
    fn a_flat_picture_facing_the_viewer_keeps_its_light() {
        // No relief (an even depth): every surface faces the viewer, a white light changes nothing.
        let picture = flat(120, 40, 30);
        let even = Mat { w: 10, h: 10, c: 1, data: vec![0.5; 100] };
        let white = Light { colour: [255, 255, 255], ..START };
        assert_eq!(lit(&picture, &even, &white, (40, 30)), picture);
        // A warm light tints it: red kept, blue lowered by the colour's share (over the light around).
        let warm = lit(&picture, &even, &Light { colour: [255, 128, 0], ambient: 0.0, ..START }, (40, 30));
        assert_eq!(&warm.data[..3], &[120, 60, 0]);
        // No light at all: the picture as it is.
        assert_eq!(lit(&picture, &even, &Light { strength: 0.0, ambient: 0.0, ..START }, (40, 30)), picture);
    }

    #[test]
    fn the_side_turned_to_the_light_brightens_and_the_other_darkens() {
        let picture = flat(100, 120, 100);
        let depth = dome(120, 100);
        let white = Light { colour: [255, 255, 255], from: 180.0, height: 30.0, ..START };
        let left = lit(&picture, &depth, &white, (120, 100));
        // Light from the left: the dome's left flank bright, its right flank dark, its top and the
        // flat ground around as they were.
        assert!(grey(&left, 35, 50) > 120, "{}", grey(&left, 35, 50));
        assert!(grey(&left, 85, 50) < 80, "{}", grey(&left, 85, 50));
        assert!(grey(&left, 60, 50).abs_diff(100) <= 3, "{}", grey(&left, 60, 50));
        assert!(grey(&left, 2, 2).abs_diff(100) <= 1);
        // From the right: the other way round; from above: the top flank.
        let right = lit(&picture, &depth, &Light { from: 0.0, ..white }, (120, 100));
        assert!(grey(&right, 85, 50) > 120 && grey(&right, 35, 50) < 80);
        let above = lit(&picture, &depth, &Light { from: 90.0, ..white }, (120, 100));
        assert!(grey(&above, 60, 25) > 120 && grey(&above, 60, 75) < 80, "{} {}", grey(&above, 60, 25), grey(&above, 60, 75));
        // More relief, more contrast; none, none.
        let low = lit(&picture, &depth, &Light { relief: 10.0, ..white }, (120, 100));
        assert!(grey(&low, 35, 50) < grey(&left, 35, 50) && grey(&low, 35, 50) > 100);
        assert_eq!(lit(&picture, &depth, &Light { relief: 0.0, ..white }, (120, 100)), picture);
        // More light around, less contrast.
        let soft = lit(&picture, &depth, &Light { ambient: 100.0, ..white }, (120, 100));
        assert!(grey(&soft, 85, 50) > grey(&left, 85, 50));
    }

    #[test]
    fn a_ramp_is_lit_as_its_slope_says() {
        // Depth rising evenly to the right over 101 pixels: at a relief of 100 its slope is 0.5 ×
        // 101 / 100 height a pixel, faded by exp(-slope² / 1.2²), the surface facing left.
        let (w, h) = (101usize, 21usize);
        let ramp = Mat { w, h, c: 1, data: (0..w * h).map(|i| (i % w) as f32 / (w - 1) as f32).collect() };
        let picture = flat(100, w as u32, h as u32);
        let slope = 0.5 * 101.0 / 100.0_f32;
        let across = slope * (-(slope * slope) / (1.2 * 1.2)).exp();
        for (from, height) in [(0.0_f32, 45.0_f32), (180.0, 45.0), (180.0, 20.0)] {
            let light = Light { from, height, colour: [255, 255, 255], strength: 60.0, ambient: 50.0, relief: 100.0, more: [None; MORE] };
            let towards = light.towards();
            let shade = ((-across * towards[0] + towards[2]) / (across * across + 1.0).sqrt()).max(0.0);
            let facing = 0.5 + 0.9 * towards[2];
            let wanted = (100.0 * (0.5 + 0.9 * shade) / facing).round() as u8;
            let got = lit(&picture, &ramp, &light, (w as u32, h as u32));
            assert!(grey(&got, 50, 10).abs_diff(wanted) <= 1, "{from} {height}: {} for {wanted}", grey(&got, 50, 10));
        }
    }

    #[test]
    fn a_step_in_depth_makes_no_rim_and_grain_makes_no_speckle() {
        // A figure before the sky: the depth jumps at x = 60. Its edge is not a surface: no rim at all.
        let (w, h) = (120usize, 80usize);
        let step = Mat { w, h, c: 1, data: (0..w * h).map(|i| if i % w < 60 { 0.1 } else { 0.9 }).collect() };
        let picture = flat(100, w as u32, h as u32);
        for from in [0.0, 180.0] {
            let got = lit(&picture, &step, &Light { from, height: 25.0, colour: [255, 255, 255], strength: 80.0, ..START }, (w as u32, h as u32));
            let worst = (0..w).map(|x| grey(&got, x, 40).abs_diff(100)).max().unwrap();
            assert_eq!(worst, 0, "{from}");
        }
        // The same across a step down the picture: the columns are faded as the rows are.
        let step = Mat { w, h, c: 1, data: (0..w * h).map(|i| if i / w < 40 { 0.1 } else { 0.9 }).collect() };
        for from in [90.0, 270.0] {
            let got = lit(&picture, &step, &Light { from, height: 25.0, colour: [255, 255, 255], strength: 80.0, ..START }, (w as u32, h as u32));
            let worst = (0..h).map(|y| grey(&got, 60, y).abs_diff(100)).max().unwrap();
            assert_eq!(worst, 0, "{from}");
        }
        // The depth reader's grain: a small uneven ripple, every pixel its own. The light falls on
        // the shapes, not on the grain.
        let grain = Mat { w, h, c: 1, data: (0..w * h).map(|i| 0.5 + 0.02 * (((i * 7919) % 13) as f32 / 12.0 - 0.5)).collect() };
        let got = lit(&picture, &grain, &Light { from: 180.0, height: 20.0, colour: [255, 255, 255], strength: 100.0, relief: 100.0, ..START }, (w as u32, h as u32));
        // Neighbours differ little: the speckle is smoothed away.
        let jumps = (0..h).flat_map(|y| (1..w).map(move |x| (x, y))).map(|(x, y)| grey(&got, x, y).abs_diff(grey(&got, x - 1, y))).max().unwrap();
        assert!(jumps <= 4, "{jumps}");
    }

    #[test]
    fn a_dim_colour_tints_as_the_bright_one_and_the_far_side_keeps_the_light_around() {
        let picture = flat(100, 120, 100);
        let depth = dome(120, 100);
        let bright = lit(&picture, &depth, &Light { colour: [254, 128, 0], ..START }, (120, 100));
        assert_eq!(lit(&picture, &depth, &Light { colour: [127, 64, 0], ..START }, (120, 100)), bright);
        // A light from the left, nearly flat along the picture: the right flank is turned away, and
        // keeps the light around (0.5 of 0.5 + 0.9 sin 5°), no darker.
        let low = Light { from: 180.0, height: 5.0, colour: [255, 255, 255], relief: 100.0, ..START };
        let got = lit(&picture, &depth, &low, (120, 100));
        let around = (100.0 * 0.5 / (0.5 + 0.9 * 5.0_f32.to_radians().sin())).round() as u8;
        let darkest = (60..100).map(|x| grey(&got, x, 50)).min().unwrap();
        assert!(darkest.abs_diff(around) <= 1, "{darkest} {around}");
    }

    #[test]
    fn lit_at_another_size_from_a_depth_map_of_any_size() {
        let picture = flat(100, 240, 200);
        let small = lit(&picture, &dome(60, 50), &Light { colour: [255, 255, 255], from: 180.0, ..START }, (120, 100));
        assert_eq!((small.width, small.height, small.channels), (120, 100, 3));
        assert!(grey(&small, 35, 50) > grey(&small, 85, 50));
        // A picture with alpha: its colours lit, three channels out.
        let rgba = Pixels::new(4, 4, 4, vec![200; 64]);
        let out = lit(&rgba, &Mat { w: 4, h: 4, c: 1, data: vec![0.0; 16] }, &Light { colour: [255, 255, 255], ..START }, (4, 4));
        assert_eq!(out.data, vec![200; 48]);
    }

    #[test]
    fn the_short_words_say_the_light_alone() {
        assert_eq!(short_words(&START), "pale orange light coming from the upper left");
        assert_eq!(short_words(&Light { from: 180.0, height: 30.0, colour: [255, 154, 90], strength: 80.0, ambient: 25.0, ..START }),
                   "strong, orange light coming from the left, dark shadows");
        assert_eq!(short_words(&Light { from: 270.0, height: 60.0, colour: [40, 90, 255], strength: 20.0, ambient: 26.0, ..START }),
                   "soft, blue light coming from below, from high up");
        assert_eq!(short_words(&Light { height: 10.0, colour: [255, 255, 255], ..START }), "white light coming from the upper left, low, with long shadows");
        assert_eq!(short_words(&Light { height: 75.0, ..START }), "pale orange light coming from straight in front");
    }

    #[test]
    fn the_words_say_the_light() {
        const HEAD: &str = "Make the lighting look natural and believable, as it is lit now: ";
        const TAIL: &str = " Keep everything else as it is.";
        let said = |light: Light| {
            let words = words(&light);
            assert!(words.starts_with(HEAD) && words.ends_with(TAIL), "{words}");
            words[HEAD.len()..words.len() - TAIL.len()].to_string()
        };
        assert_eq!(said(START), "a pale orange light coming from the upper left.");
        assert_eq!(said(Light { from: 0.0, height: 10.0, colour: [255, 255, 255], strength: 90.0, ..START }), "a strong, white light coming from the right, low, with long shadows.");
        assert_eq!(said(Light { from: 270.0, height: 60.0, colour: [40, 90, 255], strength: 20.0, ambient: 10.0, ..START }),
                   "a soft, blue light coming from below, from high up. The rest of the picture is dark.");
        assert_eq!(said(Light { height: 80.0, ..START }), "a pale orange light coming from straight in front.");
        // "an" before a vowel, after "strong" or "soft" "a" again.
        assert_eq!(said(Light { colour: [255, 140, 0], ..START }), "an orange light coming from the upper left.");
        assert_eq!(said(Light { colour: [255, 140, 0], strength: 80.0, ..START }), "a strong, orange light coming from the upper left.");
        // The eight sides, rounded to the nearest; 360 is the right again.
        let sides: Vec<String> = [0.0, 22.0, 23.0, 90.0, 135.0, 180.0, 225.0, 270.0, 315.0, 338.0, 360.0]
            .iter()
            .map(|from| said(Light { from: *from, ..START }).split("coming from ").nth(1).unwrap().trim_end_matches('.').to_string())
            .collect();
        assert_eq!(sides, ["the right", "the right", "the upper right", "above", "the upper left", "the left", "the lower left", "below", "the lower right", "the right", "the right"]);
        // Edges of the bands.
        assert!(said(Light { height: 19.9, ..START }).ends_with(", low, with long shadows."));
        assert!(!said(Light { height: 20.0, ..START }).contains("low"));
        assert!(!said(Light { height: 54.9, ..START }).contains("high"));
        assert!(said(Light { height: 55.0, ..START }).ends_with(", from high up."));
        assert!(said(Light { height: 74.9, ..START }).ends_with(", from high up."));
        assert!(said(Light { height: 75.0, ..START }).ends_with("from straight in front."));
        assert!(said(Light { strength: 70.0, ..START }).starts_with("a strong, "));
        assert!(!said(Light { strength: 69.9, ..START }).contains("strong"));
        assert!(said(Light { strength: 30.0, ..START }).starts_with("a soft, "));
        assert!(!said(Light { strength: 31.0, ..START }).contains("soft"));
        assert!(said(Light { ambient: 25.0, ..START }).ends_with(" The rest of the picture is dark."));
        assert!(!said(Light { ambient: 26.0, ..START }).contains("dark"));
    }

    #[test]
    fn other_lights_are_checked() {
        let given = json!({"from": 180, "more": [{"from": 0, "colour": "#9fc4ff", "strength": 40}, {"height": 80}]});
        let made = clean(Some(&given)).unwrap();
        assert_eq!(made.from, 180.0);
        assert_eq!(made.more[0], Some(Other { from: 0.0, height: START.height, colour: [159, 196, 255], strength: 40.0 }));
        assert_eq!(made.more[1], Some(Other { from: START.from, height: 80.0, colour: START.colour, strength: START.strength }));
        // Sent on as it came, read back the same; no others, no "more".
        assert_eq!(made.wire()["more"], json!([{"from": 0.0, "height": 35.0, "colour": "#9fc4ff", "strength": 40.0}, {"from": 135.0, "height": 80.0, "colour": "#ffd6a0", "strength": 60.0}]));
        assert_eq!(clean(Some(&made.wire())), Ok(made));
        assert_eq!(clean(Some(&json!({"more": []}))), Ok(START));
        assert_eq!(clean(Some(&json!({"more": null}))), Ok(START));
        assert!(START.wire().get("more").is_none());
        for (given, why) in [
            (json!({"more": [{}, {}, {}]}), NO_MORE),
            (json!({"more": {}}), NO_OTHER),
            (json!({"more": 1}), NO_OTHER),
            (json!({"more": [3]}), NO_OTHER),
            (json!({"more": [{}, []]}), NO_OTHER),
            (json!({"more": [{"from": 400}]}), NO_FROM),
            (json!({"more": [{"height": 2}]}), NO_HEIGHT),
            (json!({"more": [{"colour": "red"}]}), NO_COLOUR),
            (json!({"more": [{"strength": -1}]}), NO_STRENGTH),
        ] {
            assert_eq!(clean(Some(&given)), Err(why), "{given}");
        }
    }

    #[test]
    fn two_lights_light_both_flanks() {
        let picture = flat(100, 120, 100);
        let depth = dome(120, 100);
        let white = Light { colour: [255, 255, 255], from: 180.0, height: 30.0, ..START };
        let other = Other { from: 0.0, height: 30.0, colour: [255, 255, 255], strength: START.strength };
        let both = lit(&picture, &depth, &Light { more: [Some(other), None], ..white }, (120, 100));
        let left = lit(&picture, &depth, &white, (120, 100));
        // Both flanks lit alike, the right one no longer dark; the top as it was.
        assert!(grey(&both, 35, 50).abs_diff(grey(&both, 84, 50)) <= 2, "{} {}", grey(&both, 35, 50), grey(&both, 84, 50));
        assert!(grey(&both, 85, 50) > grey(&left, 85, 50) + 20);
        assert!(grey(&both, 60, 50).abs_diff(100) <= 3, "{}", grey(&both, 60, 50));
        // An even depth: every surface faces the viewer, two white lights change nothing either.
        let even = Mat { w: 10, h: 10, c: 1, data: vec![0.5; 100] };
        assert_eq!(lit(&picture, &even, &Light { more: [Some(other), Some(other)], ..white }, (120, 100)), picture);
        // A coloured other light tints its own flank: blue from the right.
        let blue = Other { colour: [0, 0, 255], ..other };
        let tinted = lit(&picture, &depth, &Light { more: [Some(blue), None], ..white }, (120, 100));
        let at = |x: usize| &tinted.data[(50 * 120 + x) * 3..(50 * 120 + x) * 3 + 3];
        assert!(at(85)[2] > at(85)[0] + 5, "{:?}", at(85));
        // The left flank, turned from it, takes far less of the blue.
        assert!(at(35)[2] - at(35)[0] < (at(85)[2] - at(85)[0]) / 2, "{:?} {:?}", at(35), at(85));
        // A second light of no strength is no light.
        assert_eq!(lit(&picture, &depth, &Light { more: [None, Some(Other { strength: 0.0, ..blue })], ..white }, (120, 100)), left);
    }

    #[test]
    fn the_words_say_every_light() {
        let warm = Light { from: 180.0, ..START };
        let blue = Other { from: 0.0, height: 35.0, colour: [159, 196, 255], strength: 60.0 };
        let white = Other { from: 90.0, height: 80.0, colour: [255, 255, 255], strength: 90.0 };
        assert_eq!(words(&Light { more: [Some(blue), None], ..warm }),
                   "Make the lighting look natural and believable, as it is lit now: a pale orange light coming from the left and a pale blue light coming from the right. Keep everything else as it is.");
        assert_eq!(words(&Light { ambient: 20.0, more: [Some(blue), Some(white)], ..warm }),
                   "Make the lighting look natural and believable, as it is lit now: a pale orange light coming from the left, a pale blue light coming from the right and a strong, white light coming from straight in front. The rest of the picture is dark. Keep everything else as it is.");
        assert_eq!(short_words(&Light { ambient: 20.0, more: [None, Some(blue)], ..warm }),
                   "pale orange light coming from the left, pale blue light coming from the right, dark shadows");
        assert_eq!(joined(&[]), "");
    }

    #[test]
    fn colours_by_name() {
        for (colour, name) in [
            ([255, 255, 255], "white"),
            ([40, 40, 40], "white"),
            ([0, 0, 0], "white"),
            ([255, 230, 220], "white"),
            ([255, 0, 0], "red"),
            ([255, 0, 40], "red"),
            ([255, 140, 0], "orange"),
            ([255, 230, 0], "yellow"),
            ([0, 255, 0], "green"),
            ([0, 120, 255], "blue"),
            ([160, 0, 255], "purple"),
            ([159, 196, 255], "pale blue"),
            ([255, 214, 160], "pale orange"),
            ([255, 127, 127], "red"),
            ([255, 128, 128], "pale red"),
            ([255, 210, 210], "pale red"),
            ([255, 180, 0], "orange"),
            ([0, 60, 255], "blue"),
            ([100, 0, 255], "purple"),
            ([70, 0, 255], "blue"),
        ] {
            assert_eq!(colour_words(colour), name, "{colour:?}");
        }
    }
}
