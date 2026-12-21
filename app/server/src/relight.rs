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
pub const NO_MORE: &str = "Relight supports up to three lights.";
pub const NO_OTHER: &str = "Each extra light is a set of numbers.";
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

// ------------------------------------------------------------------ light painted by hand

/// The most strokes and points a painted light holds.
pub const MOST_STROKES: usize = 64;
pub const MOST_POINTS: usize = 4000;
pub const NO_PAINTED: &str = "The painted light is a list of strokes.";
pub const NO_STROKE: &str = "A painted light stroke has coordinates from 0 to 1, a size from 0.01 to 0.5 and a colour.";
pub const TOO_MUCH: &str = "The painted light has too many strokes.";
/// How much a painted stroke brightens what is under it at its middle (its own light), and how
/// much light it lays on black.
const PAINT_GAIN: f32 = 0.8;
const PAINT_LIFT: f32 = 60.0;
/// The painted map is drawn this big on its long side, then smoothed and stretched.
const PAINT_SIDE: f32 = 256.0;

/// A stroke of light painted on the picture: its points in shares of the picture's width and
/// height, its brush's radius in shares of the long side, its colour.
#[derive(Clone, Debug, PartialEq)]
pub struct Stroke {
    pub points: Vec<[f32; 2]>,
    pub size: f32,
    pub colour: [u8; 3],
}

impl Stroke {
    /// As kept in the params: shares to four places (a stroke's f32 read back as it was sent).
    pub fn wire(&self) -> Value {
        let short = |value: f32| (f64::from(value) * 1e4).round() / 1e4;
        let points: Vec<[f64; 2]> = self.points.iter().map(|[x, y]| [short(*x), short(*y)]).collect();
        json!({"points": points, "size": short(self.size), "colour": hex(self.colour)})
    }
}

/// The strokes of a light (its `painted`), checked; none when there are none.
pub fn clean_painted(light: Option<&Value>) -> Result<Vec<Stroke>, &'static str> {
    let given = match light.and_then(|light| light.get("painted")) {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(given)) => given,
        Some(_) => return Err(NO_PAINTED),
    };
    if given.len() > MOST_STROKES {
        return Err(TOO_MUCH);
    }
    let mut strokes = Vec::new();
    let mut total = 0;
    for stroke in given {
        let share = |value: &Value| value.as_f64().filter(|found| (0.0..=1.0).contains(found)).map(|found| found as f32);
        let points = match stroke.get("points") {
            Some(Value::Array(points)) if !points.is_empty() => points,
            _ => return Err(NO_STROKE),
        };
        let mut made = Vec::new();
        for point in points {
            match point.as_array().map(Vec::as_slice) {
                Some([x, y]) => made.push([share(x).ok_or(NO_STROKE)?, share(y).ok_or(NO_STROKE)?]),
                _ => return Err(NO_STROKE),
            }
        }
        total += made.len();
        if total > MOST_POINTS {
            return Err(TOO_MUCH);
        }
        let size = stroke.get("size").and_then(Value::as_f64).filter(|size| (0.01..=0.5).contains(size)).ok_or(NO_STROKE)? as f32;
        let colour = stroke.get("colour").and_then(Value::as_str).and_then(colour_of).ok_or(NO_STROKE)?;
        strokes.push(Stroke { points: made, size, colour });
    }
    Ok(strokes)
}

/// The light the strokes lay at `size`: three channels of 0..1, the colour of each stroke, full
/// along its line and fading to none at its brush's edge; where strokes cross, the brighter.
pub fn painted_map(strokes: &[Stroke], size: (u32, u32)) -> Mat {
    let (w, h) = (size.0.max(1) as usize, size.1.max(1) as usize);
    let scale = PAINT_SIDE / w.max(h) as f32;
    let (sw, sh) = (((w as f32 * scale).round() as usize).max(1), ((h as f32 * scale).round() as usize).max(1));
    let mut small = Mat::new(sw, sh, 3);
    for stroke in strokes {
        let radius = (stroke.size * sw.max(sh) as f32).max(0.5);
        let at: Vec<[f32; 2]> = stroke.points.iter().map(|[x, y]| [x * sw as f32, y * sh as f32]).collect();
        let most = f32::from(*stroke.colour.iter().max().unwrap()).max(1.0);
        let tint = stroke.colour.map(|c| f32::from(c) / most);
        let (low_x, high_x) = at.iter().fold((f32::MAX, f32::MIN), |(low, high), p| (low.min(p[0]), high.max(p[0])));
        let (low_y, high_y) = at.iter().fold((f32::MAX, f32::MIN), |(low, high), p| (low.min(p[1]), high.max(p[1])));
        let span_x = ((low_x - radius).floor().max(0.0) as usize)..((high_x + radius).ceil().min(sw as f32) as usize);
        let span_y = ((low_y - radius).floor().max(0.0) as usize)..((high_y + radius).ceil().min(sh as f32) as usize);
        for y in span_y {
            for x in span_x.clone() {
                let here = [x as f32 + 0.5, y as f32 + 0.5];
                let near = if at.len() == 1 {
                    (here[0] - at[0][0]).hypot(here[1] - at[0][1])
                } else {
                    at.windows(2).map(|pair| to_segment(here, pair[0], pair[1])).fold(f32::MAX, f32::min)
                };
                if near >= radius {
                    continue;
                }
                // Full along the line, fading smoothly to the brush's edge.
                let t = near / radius;
                let level = 1.0 - t * t * (3.0 - 2.0 * t);
                for c in 0..3 {
                    let slot = &mut small.data[(y * sw + x) * 3 + c];
                    *slot = slot.max(level * tint[c]);
                }
            }
        }
    }
    cv::resize_linear(&cv::gaussian(&small, 1.5), w, h)
}

/// How far `p` is from the segment a..b.
fn to_segment(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let long = dx * dx + dy * dy;
    let t = if long <= f32::EPSILON { 0.0 } else { (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / long).clamp(0.0, 1.0) };
    (p[0] - a[0] - t * dx).hypot(p[1] - a[1] - t * dy)
}

/// `lit` with the strokes' light laid on it: brighter where painted, in their colour, some light
/// on black as well. No strokes: `lit` as it is.
pub fn painted_on(lit: Pixels, strokes: &[Stroke]) -> Pixels {
    if strokes.is_empty() {
        return lit;
    }
    let map = painted_map(strokes, (lit.width, lit.height));
    let mut out = lit;
    for (i, pixel) in out.data.chunks_mut(3).enumerate() {
        for c in 0..3 {
            let m = map.data[i * 3 + c];
            pixel[c] = (f32::from(pixel[c]) * (1.0 + PAINT_GAIN * m) + PAINT_LIFT * m).round().clamp(0.0, 255.0) as u8;
        }
    }
    out
}

/// What the words add for the painted strokes: their colours, each once, in the order painted.
fn painted_colours(strokes: &[Stroke]) -> Vec<String> {
    let mut colours: Vec<String> = Vec::new();
    for stroke in strokes {
        let name = colour_words(stroke.colour);
        if !colours.contains(&name) {
            colours.push(name);
        }
    }
    colours
}

/// `words` with the painted light told as well.
pub fn words_painted(light: &Light, strokes: &[Stroke]) -> String {
    let made = words(light);
    let colours = painted_colours(strokes);
    if colours.is_empty() {
        return made;
    }
    // Said to a model, in English, never translated.
    const KEEP: &str = " Keep everything else as it is.";
    let glows: Vec<String> = colours.iter().map(|name| format!("{} {name}", if name.starts_with(['a', 'e', 'i', 'o', 'u']) { "an" } else { "a" })).collect();
    let told = format!(" Some places glow brighter in {} light, as painted.", joined(&glows));
    format!("{}{told}{KEEP}", made.strip_suffix(KEEP).unwrap_or(&made))
}

/// `short_words` with the painted light: "…, orange glow".
pub fn short_words_painted(light: &Light, strokes: &[Stroke]) -> String {
    let mut made = short_words(light);
    for name in painted_colours(strokes) {
        made.push_str(&format!(", {name} glow"));
    }
    made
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

    fn stroke(points: &[[f32; 2]], size: f32, colour: [u8; 3]) -> Stroke {
        Stroke { points: points.to_vec(), size, colour }
    }

    #[test]
    fn painted_strokes_are_checked() {
        let light = |painted: Value| json!({"painted": painted});
        assert_eq!(clean_painted(None), Ok(vec![]));
        assert_eq!(clean_painted(Some(&json!({}))), Ok(vec![]));
        assert_eq!(clean_painted(Some(&light(Value::Null))), Ok(vec![]));
        let made = clean_painted(Some(&light(json!([{"points": [[0, 0.5], [1, 1]], "size": 0.1, "colour": "#FF8000"}])))).unwrap();
        assert_eq!(made, vec![stroke(&[[0.0, 0.5], [1.0, 1.0]], 0.1, [255, 128, 0])]);
        assert_eq!(made[0].wire(), json!({"points": [[0.0, 0.5], [1.0, 1.0]], "size": 0.1, "colour": "#ff8000"}));
        assert_eq!(stroke(&[[0.123_456, 0.2]], 0.333_33, [0, 0, 0]).wire()["points"], json!([[0.1235, 0.2]]));
        assert_eq!(clean_painted(Some(&light(json!({})))), Err(NO_PAINTED));
        assert_eq!(clean_painted(Some(&light(json!("x")))), Err(NO_PAINTED));
        let good = json!({"points": [[0.5, 0.5]], "size": 0.05, "colour": "#ffffff"});
        for bad in [
            json!(1),
            json!({"points": [], "size": 0.05, "colour": "#ffffff"}),
            json!({"points": [[0.5]], "size": 0.05, "colour": "#ffffff"}),
            json!({"points": [[0.5, 1.01]], "size": 0.05, "colour": "#ffffff"}),
            json!({"points": [[-0.01, 0.5]], "size": 0.05, "colour": "#ffffff"}),
            json!({"points": [[0.5, "1"]], "size": 0.05, "colour": "#ffffff"}),
            json!({"points": [[0.5, 0.5, 0.5]], "size": 0.05, "colour": "#ffffff"}),
            json!({"points": [[0.5, 0.5]], "size": 0.009, "colour": "#ffffff"}),
            json!({"points": [[0.5, 0.5]], "size": 0.51, "colour": "#ffffff"}),
            json!({"points": [[0.5, 0.5]], "colour": "#ffffff"}),
            json!({"points": [[0.5, 0.5]], "size": 0.05, "colour": "white"}),
            json!({"points": [[0.5, 0.5]], "size": 0.05}),
        ] {
            assert_eq!(clean_painted(Some(&light(json!([good.clone(), bad.clone()])))), Err(NO_STROKE), "{bad}");
        }
        assert!(clean_painted(Some(&light(Value::Array(vec![good.clone(); MOST_STROKES])))).is_ok());
        assert_eq!(clean_painted(Some(&light(Value::Array(vec![good.clone(); MOST_STROKES + 1])))), Err(TOO_MUCH));
        let long = |count: usize| json!({"points": vec![[0.5, 0.5]; count], "size": 0.05, "colour": "#ffffff"});
        assert!(clean_painted(Some(&light(json!([long(MOST_POINTS)])))).is_ok());
        assert_eq!(clean_painted(Some(&light(json!([long(MOST_POINTS - 1), long(2)])))), Err(TOO_MUCH));
    }

    #[test]
    fn a_painted_stroke_lights_along_its_line_and_fades_at_its_edge() {
        // A line across the middle of a 200 x 100 picture, its brush 0.1 of the long side (20 px).
        let line = stroke(&[[0.25, 0.5], [0.9, 0.5]], 0.1, [255, 128, 0]);
        let map = painted_map(std::slice::from_ref(&line), (200, 100));
        assert_eq!((map.w, map.h, map.c), (200, 100, 3));
        let at = |x: usize, y: usize, c: usize| map.data[(y * 200 + x) * 3 + c];
        assert!(at(100, 50, 0) > 0.9, "{}", at(100, 50, 0));
        assert!((at(100, 50, 1) / at(100, 50, 0) - 128.0 / 255.0).abs() < 0.02);
        assert_eq!(at(100, 50, 2), 0.0);
        // Fading from its line, none well past its brush, none before its first point.
        assert!(at(100, 60, 0) < at(100, 50, 0) && at(100, 60, 0) > 0.1, "{}", at(100, 60, 0));
        assert!(at(100, 80, 0) < 0.01 && at(100, 5, 0) < 0.01);
        assert!(at(2, 50, 0) < 0.01);
        // One point is a round dot; two strokes crossing keep the brighter of each colour.
        let dot = painted_map(&[stroke(&[[0.5, 0.5]], 0.05, [255, 255, 255])], (100, 100));
        assert!(dot.data[(50 * 100 + 50) * 3] > 0.8 && dot.data[(50 * 100 + 70) * 3] < 0.01);
        // Round, not square: the corner of its brush's box is dark.
        let big = painted_map(&[stroke(&[[0.5, 0.5]], 0.2, [255, 255, 255])], (100, 100));
        assert!(big.data[(31 * 100 + 31) * 3] < 0.01, "{}", big.data[(31 * 100 + 31) * 3]);
        // A piece of a line ends where it ends: none past its end along it, though the stroke
        // goes on elsewhere (its box reaches there).
        let bent = painted_map(&[stroke(&[[0.1, 0.1], [0.3, 0.1], [0.9, 0.9]], 0.05, [255, 255, 255])], (100, 100));
        assert!(bent.data[(10 * 100 + 20) * 3] > 0.9 && bent.data[(10 * 100 + 80) * 3] < 0.01, "{}", bent.data[(10 * 100 + 80) * 3]);
        // Overlapping strokes of one colour are no brighter than one.
        let twice = painted_map(&[stroke(&[[0.5, 0.5]], 0.1, [255, 255, 255]), stroke(&[[0.52, 0.5]], 0.1, [255, 255, 255])], (100, 100));
        assert!(twice.data.iter().all(|value| *value <= 1.0));
        let blue = stroke(&[[0.5, 0.1], [0.5, 0.9]], 0.1, [0, 0, 255]);
        let both = painted_map(&[line, blue], (200, 100));
        let cross = &both.data[(50 * 200 + 100) * 3..(50 * 200 + 100) * 3 + 3];
        assert!(cross[0] > 0.9 && cross[2] > 0.9 && cross.iter().all(|value| *value <= 1.0), "{cross:?}");
        // None at all: nothing.
        assert!(painted_map(&[], (30, 20)).data.iter().all(|value| *value == 0.0));
    }

    #[test]
    fn painted_light_brightens_what_is_under_it() {
        let picture = flat(100, 200, 100);
        let line = stroke(&[[0.1, 0.5], [0.9, 0.5]], 0.1, [255, 255, 255]);
        assert_eq!(painted_on(picture.clone(), &[]), picture);
        let got = painted_on(picture.clone(), std::slice::from_ref(&line));
        // At the line: 100 × (1 + 0.8) + 60 at most; far from it as it was.
        let middle = grey(&got, 100, 50);
        assert!((230..=240).contains(&middle), "{middle}");
        assert_eq!(grey(&got, 100, 5), 100);
        // Black is lit too, in the stroke's colour.
        let black = painted_on(flat(0, 200, 100), &[Stroke { colour: [255, 0, 0], ..line }]);
        let at = &black.data[(50 * 200 + 100) * 3..(50 * 200 + 100) * 3 + 3];
        assert!(at[0] > 50 && at[1] == 0 && at[2] == 0, "{at:?}");
    }

    #[test]
    fn the_words_tell_the_painted_light() {
        let warm = Light { from: 180.0, ..START };
        let orange = stroke(&[[0.5, 0.5]], 0.1, [255, 140, 0]);
        let blue = stroke(&[[0.2, 0.5]], 0.1, [0, 120, 255]);
        assert_eq!(words_painted(&warm, &[]), words(&warm));
        assert_eq!(words_painted(&warm, &[orange.clone(), blue.clone(), orange.clone()]),
                   "Make the lighting look natural and believable, as it is lit now: a pale orange light coming from the left. Some places glow brighter in an orange and a blue light, as painted. Keep everything else as it is.");
        assert_eq!(short_words_painted(&warm, &[blue.clone(), orange]), "pale orange light coming from the left, blue glow, orange glow");
        assert_eq!(short_words_painted(&warm, &[]), short_words(&warm));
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
