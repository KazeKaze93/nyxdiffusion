//! Motion, a tool of Fix (ROADMAP 6c, iteration 31): a looping film made from one still with no
//! model. Camera moves over the picture cut into layers by its depth map (push in, orbit,
//! sway), or a plain pan and zoom over it when there is no depth. Each layer's hidden part, the
//! part a nearer layer covers, is filled from what lies behind it by a push-pull fill, so a
//! moving near layer uncovers a likely background and not a hole.

use serde_json::{json, Map, Value};

use crate::cv::{self, Mat};
use crate::pictures::Pixels;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Move {
    Push,
    Orbit,
    Sway,
    Zoom,
    Pan,
}

impl Move {
    fn parse(text: &str) -> Option<Move> {
        match text {
            "push" => Some(Move::Push),
            "orbit" => Some(Move::Orbit),
            "sway" => Some(Move::Sway),
            "zoom" => Some(Move::Zoom),
            "pan" => Some(Move::Pan),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Move::Push => "push",
            Move::Orbit => "orbit",
            Move::Sway => "sway",
            Move::Zoom => "zoom",
            Move::Pan => "pan",
        }
    }

    /// Whether the move parts the picture by depth.
    pub fn by_depth(self) -> bool {
        matches!(self, Move::Push | Move::Orbit | Move::Sway)
    }
}

/// A film's settings, checked.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    pub moving: Move,
    /// 0..1
    pub strength: f32,
    /// The depth that stays still, 0 (far) to 1 (near).
    pub focus: f32,
    pub seconds: u32,
    pub fps: u32,
    /// The long side: 720, 1080, or 0 for the picture's own (up to 1920).
    pub size: u32,
}

pub const LONGEST: u32 = 1920;
pub const NO_DEPTH: &str = "The depth of this picture is not worked out: there is no depth reader on this computer. Zoom and Pan need none.";

fn number(given: &Map<String, Value>, key: &str, fallback: f64, low: f64, high: f64, why: &str) -> Result<f64, String> {
    match given.get(key) {
        None => Ok(fallback),
        Some(value) => value.as_f64().filter(|v| v.is_finite() && (low..=high).contains(v)).ok_or_else(|| why.to_string()),
    }
}

/// The settings a page sent, checked: {move, strength 0–100, focus 0–100, seconds 2–12, fps 24
/// or 30, size 720, 1080 or 0}; what is left out takes its default.
pub fn clean(value: Option<&Value>) -> Result<Settings, String> {
    let empty = Map::new();
    let given = match value {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(given)) => given,
        Some(_) => return Err("The motion's settings are not readable.".into()),
    };
    let moving = match given.get("move") {
        None => Move::Push,
        Some(value) => value.as_str().and_then(Move::parse).ok_or("The move is one of push, orbit, sway, zoom and pan.")?,
    };
    let strength = number(given, "strength", 50.0, 0.0, 100.0, "The strength is 0 to 100.")?;
    let focus = number(given, "focus", 70.0, 0.0, 100.0, "The focus is 0 to 100.")?;
    let seconds = number(given, "seconds", 6.0, 2.0, 12.0, "A film from a still is 2 to 12 seconds long.")?;
    if seconds.fract() != 0.0 {
        return Err("A film from a still is 2 to 12 seconds long.".into());
    }
    let fps = number(given, "fps", 24.0, 24.0, 30.0, "A film from a still has 24 or 30 frames a second.")?;
    if fps != 24.0 && fps != 30.0 {
        return Err("A film from a still has 24 or 30 frames a second.".into());
    }
    let size = number(given, "size", 1080.0, 0.0, 1080.0, "The film's size is 720, 1080 or the picture's own.")?;
    if ![0.0, 720.0, 1080.0].contains(&size) {
        return Err("The film's size is 720, 1080 or the picture's own.".into());
    }
    Ok(Settings { moving, strength: (strength / 100.0) as f32, focus: (focus / 100.0) as f32, seconds: seconds as u32, fps: fps as u32, size: size as u32 })
}

impl Settings {
    /// As kept in a film's params.
    pub fn wire(&self) -> Value {
        json!({"move": self.moving.name(), "strength": (self.strength * 100.0).round(), "focus": (self.focus * 100.0).round(),
               "seconds": self.seconds, "fps": self.fps, "size": self.size})
    }

    pub fn frames(&self) -> usize {
        (self.seconds * self.fps) as usize
    }
}

/// The film's size for a picture of `width` × `height` with its long side at `long` (0: the
/// picture's own up to LONGEST), never larger than the picture.
pub fn film_size(width: u32, height: u32, long: u32) -> (u32, u32) {
    let own = width.max(height).max(1);
    let wanted = if long == 0 { own.min(LONGEST) } else { long.min(own) };
    let scale = f64::from(wanted) / f64::from(own);
    ((f64::from(width) * scale).round().max(2.0) as u32, (f64::from(height) * scale).round().max(2.0) as u32)
}

/// How many layers a picture is cut into by depth.
const LAYERS: usize = 8;
/// How far a layer's edge fades, in depth.
const EDGE: f32 = 0.02;

/// Holes filled from what is around them (push-pull): `known` 0..1 says how much each pixel is
/// to be kept; the rest comes from the pyramid of the known pixels, averaged ever coarser and
/// drawn back up, so a hole takes the colours of its rim and blends to the far side.
pub fn fill(values: &Mat, known: &[f32]) -> Mat {
    let c = values.c;
    // Each level: premultiplied values and weights.
    let mut levels: Vec<(Mat, Vec<f32>)> = Vec::new();
    let mut sums = Mat { w: values.w, h: values.h, c, data: values.data.iter().enumerate().map(|(i, v)| v * known[i / c]).collect() };
    let mut weights = known.to_vec();
    loop {
        let (w, h) = (sums.w, sums.h);
        levels.push((sums.clone(), weights.clone()));
        if w <= 1 && h <= 1 {
            break;
        }
        let (nw, nh) = (w.div_ceil(2), h.div_ceil(2));
        let mut next = Mat::new(nw, nh, c);
        let mut next_weights = vec![0.0f32; nw * nh];
        for y in 0..nh {
            for x in 0..nw {
                let mut count = 0.0;
                for (sx, sy) in [(2 * x, 2 * y), (2 * x + 1, 2 * y), (2 * x, 2 * y + 1), (2 * x + 1, 2 * y + 1)] {
                    if sx < w && sy < h {
                        count += 1.0;
                        next_weights[y * nw + x] += weights[sy * w + sx];
                        for k in 0..c {
                            next.data[(y * nw + x) * c + k] += sums.data[(sy * w + sx) * c + k];
                        }
                    }
                }
                next_weights[y * nw + x] /= count;
                for k in 0..c {
                    next.data[(y * nw + x) * c + k] /= count;
                }
            }
        }
        sums = next;
        weights = next_weights;
    }
    // Back up: at each level the known share kept, the rest from the coarser level.
    let mut above: Option<Mat> = None;
    for (sums, weights) in levels.into_iter().rev() {
        let mut out = Mat::new(sums.w, sums.h, c);
        for i in 0..sums.w * sums.h {
            let weight = weights[i];
            let share = weight.min(1.0);
            let (x, y) = (i % sums.w, i / sums.w);
            for k in 0..c {
                let own = if weight > 1e-6 { sums.data[i * c + k] / weight } else { 0.0 };
                let coarse = match &above {
                    Some(up) => sample_up(up, x, y, sums.w, sums.h, k),
                    None => own,
                };
                out.data[i * c + k] = own * share + coarse * (1.0 - share);
            }
        }
        above = Some(out);
    }
    above.expect("a pyramid has a level")
}

/// The coarser level read at a finer level's pixel, bilinear between cell centres.
fn sample_up(up: &Mat, x: usize, y: usize, w: usize, h: usize, k: usize) -> f32 {
    let fx = ((x as f32 + 0.5) * up.w as f32 / w as f32 - 0.5).clamp(0.0, (up.w - 1) as f32);
    let fy = ((y as f32 + 0.5) * up.h as f32 / h as f32 - 0.5).clamp(0.0, (up.h - 1) as f32);
    bilinear(up, fx, fy, k)
}

fn bilinear(m: &Mat, x: f32, y: f32, k: usize) -> f32 {
    let x = x.clamp(0.0, (m.w - 1) as f32);
    let y = y.clamp(0.0, (m.h - 1) as f32);
    let (x0, y0) = (x.floor() as usize, y.floor() as usize);
    let (x1, y1) = ((x0 + 1).min(m.w - 1), (y0 + 1).min(m.h - 1));
    let (ax, ay) = (x - x0 as f32, y - y0 as f32);
    let at = |xx: usize, yy: usize| m.data[(yy * m.w + xx) * m.c + k];
    let top = at(x0, y0) + (at(x1, y0) - at(x0, y0)) * ax;
    let bottom = at(x0, y1) + (at(x1, y1) - at(x0, y1)) * ax;
    top + (bottom - top) * ay
}

/// One layer: its colours and depth (4 channels; hidden parts filled) and how much of it shows.
struct Layer {
    plate: Mat,
    alpha: Option<Mat>,
}

/// A still made ready to be filmed at one size.
pub struct Filming {
    settings: Settings,
    w: usize,
    h: usize,
    layers: Vec<Layer>,
    overscan: f32,
}

/// The lower edges of the depth bands, evenly spaced, the first open below: a band no pixel
/// falls in is left out (its layer would show nothing).
fn bands(depth: &[f32]) -> Vec<f32> {
    let mut used = [false; LAYERS];
    for d in depth {
        used[((d * LAYERS as f32) as usize).min(LAYERS - 1)] = true;
    }
    let mut edges = vec![f32::NEG_INFINITY];
    for (k, used) in used.iter().enumerate().skip(1) {
        if *used {
            edges.push(k as f32 / LAYERS as f32);
        }
    }
    edges
}

impl Filming {
    /// `picture` (RGB) and its depth map (any size, near bright; None for a plain move) made
    /// ready at `size`.
    pub fn new(picture: &Pixels, depth: Option<&Mat>, settings: Settings, size: (u32, u32)) -> Result<Filming, String> {
        if settings.moving.by_depth() && depth.is_none() {
            return Err(NO_DEPTH.into());
        }
        let (w, h) = (size.0 as usize, size.1 as usize);
        let source = Mat { w: picture.width as usize, h: picture.height as usize, c: 3, data: picture.data.iter().map(|v| f32::from(*v) / 255.0).collect() };
        let rgb = if (source.w, source.h) == (w, h) { source } else { cv::resize_area(&source, w, h) };
        let amp = Filming::amplitude(settings, w, h);
        let overscan = 1.0 + 2.0 * amp.0.max(amp.1);
        let layers = match depth.filter(|_| settings.moving.by_depth()) {
            None => {
                let mut plate = Mat::new(w, h, 4);
                for i in 0..w * h {
                    plate.data[i * 4..i * 4 + 3].copy_from_slice(&rgb.data[i * 3..i * 3 + 3]);
                    plate.data[i * 4 + 3] = settings.focus + 1.0;
                }
                vec![Layer { plate, alpha: None }]
            }
            Some(depth) => {
                let sized = cv::resize_linear(depth, w, h);
                let soft = cv::gaussian(&sized, (w.max(h) as f64 / 600.0).max(0.6));
                let edges = bands(&soft.data);
                let mut layers = Vec::new();
                for (j, low) in edges.iter().enumerate() {
                    let high = edges.get(j + 1).copied().unwrap_or(f32::INFINITY);
                    let mut values = Mat::new(w, h, 4);
                    let mut known = vec![0.0f32; w * h];
                    for i in 0..w * h {
                        values.data[i * 4..i * 4 + 3].copy_from_slice(&rgb.data[i * 3..i * 3 + 3]);
                        values.data[i * 4 + 3] = soft.data[i];
                        // Kept: this band and all behind it; what is nearer is filled from them.
                        known[i] = (((high - soft.data[i]) / EDGE) + 0.5).clamp(0.0, 1.0);
                    }
                    let mut plate = if j + 1 < edges.len() { fill(&values, &known) } else { values };
                    for i in 0..w * h {
                        let d = plate.data[i * 4 + 3];
                        plate.data[i * 4 + 3] = d.clamp(if j == 0 { 0.0 } else { *low }, high.min(1.0));
                    }
                    let alpha = (j > 0).then(|| Mat { w, h, c: 1, data: soft.data.iter().map(|d| (((d - low) / EDGE) + 0.5).clamp(0.0, 1.0)).collect() });
                    layers.push(Layer { plate, alpha });
                }
                layers
            }
        };
        Ok(Filming { settings, w, h, layers, overscan })
    }

    /// The largest shift across and down, in shares of the width and the height.
    fn amplitude(settings: Settings, w: usize, h: usize) -> (f32, f32) {
        let reach = if settings.moving.by_depth() { settings.focus.max(1.0 - settings.focus) } else { 1.0 };
        let across = match settings.moving {
            Move::Orbit | Move::Sway => 0.04 * settings.strength * reach,
            Move::Pan => 0.05 * settings.strength,
            Move::Push | Move::Zoom => 0.0,
        };
        let down = if settings.moving == Move::Orbit { across * 0.4 * w as f32 / h as f32 } else { 0.0 };
        (across, down)
    }

    pub fn count(&self) -> usize {
        self.settings.frames()
    }

    /// The camera at frame `i`: (across, down, in), each −1..1 (in 0..1).
    fn camera(&self, i: usize) -> (f32, f32, f32) {
        let phase = std::f32::consts::TAU * i as f32 / self.count().max(1) as f32;
        match self.settings.moving {
            Move::Orbit => (phase.sin(), phase.cos(), 0.0),
            Move::Sway | Move::Pan => (phase.sin(), 0.0, 0.0),
            Move::Push | Move::Zoom => (0.0, 0.0, (1.0 - phase.cos()) / 2.0),
        }
    }

    /// Where a point of the picture at `relative` depth (to the focus) lands: (scale, dx, dy).
    fn placed(&self, camera: (f32, f32, f32), relative: f32) -> (f32, f32, f32) {
        let s = self.settings.strength;
        let (w, h) = (self.w as f32, self.h as f32);
        let amp = Filming::amplitude(self.settings, self.w, self.h);
        let push = match self.settings.moving {
            Move::Push => 0.12 * s * camera.2 * (relative + 1.0),
            Move::Zoom => 0.15 * s * camera.2,
            _ => 0.0,
        };
        // The farthest depth from the focus moves by the whole amplitude.
        let reach = self.settings.focus.max(1.0 - self.settings.focus).max(1e-3);
        let share = if self.settings.moving.by_depth() { relative / reach } else { 1.0 };
        (self.overscan * (1.0 + push), camera.0 * amp.0 * w * share, camera.1 * amp.1 * h * share)
    }

    /// Frame `i` of the film.
    pub fn frame(&self, i: usize) -> Pixels {
        let camera = self.camera(i);
        let (w, h) = (self.w, self.h);
        let (cx, cy) = (w as f32 / 2.0, h as f32 / 2.0);
        let by_depth = self.settings.moving.by_depth();
        let focus = self.settings.focus;
        let mut out = vec![0.0f32; w * h * 3];
        cv::by_rows(&mut out, w * 3, |y, row| {
            for x in 0..w {
                let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
                let mut colour = [0.0f32; 3];
                for (j, layer) in self.layers.iter().enumerate() {
                    // Where in the layer this pixel comes from, by the layer's depth read here: a
                    // layer's depth is held inside its band, so one reading is near enough.
                    let relative = if by_depth { bilinear(&layer.plate, px - 0.5, py - 0.5, 3) - focus } else { 1.0 };
                    let (scale, dx, dy) = self.placed(camera, relative);
                    let q = ((px - cx - dx) / scale + cx - 0.5, (py - cy - dy) / scale + cy - 0.5);
                    let a = match &layer.alpha {
                        None => 1.0,
                        Some(alpha) => bilinear(alpha, q.0, q.1, 0),
                    };
                    if j == 0 || a > 0.0 {
                        for (k, value) in colour.iter_mut().enumerate() {
                            let new = bilinear(&layer.plate, q.0, q.1, k);
                            *value = *value * (1.0 - a) + new * a;
                        }
                    }
                }
                row[x * 3..x * 3 + 3].copy_from_slice(&colour);
            }
        });
        Pixels::new(w as u32, h as u32, 3, out.iter().map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A picture: a far grey-blue field with a near red square in the middle; its depth map.
    fn scene(w: u32, h: u32) -> (Pixels, Mat) {
        let mut data = vec![0u8; (w * h * 3) as usize];
        let mut depth = Mat::new(w as usize, h as usize, 1);
        for y in 0..h as usize {
            for x in 0..w as usize {
                let inside = (w as usize / 3..2 * w as usize / 3).contains(&x) && (h as usize / 3..2 * h as usize / 3).contains(&y);
                let at = (y * w as usize + x) * 3;
                let shade = (x * 160 / w as usize) as u8;
                data[at..at + 3].copy_from_slice(&if inside { [220, 30, 30] } else { [40 + shade / 2, 90, 140 + shade / 3] });
                depth.data[y * w as usize + x] = if inside { 0.9 } else { 0.1 };
            }
        }
        (Pixels::new(w, h, 3, data), depth)
    }

    fn settings(moving: &str, strength: f64, focus: f64) -> Settings {
        clean(Some(&json!({"move": moving, "strength": strength, "focus": focus, "seconds": 2, "fps": 24}))).unwrap()
    }

    fn red_centre(frame: &Pixels) -> (f32, f32) {
        let (mut sx, mut sy, mut n) = (0.0, 0.0, 0.0);
        for y in 0..frame.height as usize {
            for x in 0..frame.width as usize {
                let p = &frame.data[(y * frame.width as usize + x) * 3..][..3];
                if p[0] > 160 && p[1] < 80 {
                    sx += x as f32;
                    sy += y as f32;
                    n += 1.0;
                }
            }
        }
        (sx / n, sy / n)
    }

    fn differ(a: &Pixels, b: &Pixels) -> f64 {
        a.data.iter().zip(&b.data).map(|(x, y)| (f64::from(*x) - f64::from(*y)).abs()).sum::<f64>() / a.data.len() as f64
    }

    #[test]
    fn settings_checked() {
        let base = clean(None).unwrap();
        assert_eq!((base.moving, base.strength, base.focus, base.seconds, base.fps, base.size), (Move::Push, 0.5, 0.7, 6, 24, 1080));
        assert_eq!(clean(Some(&json!({}))).unwrap(), base);
        assert_eq!(clean(Some(&json!({"move": "orbit", "fps": 30, "size": 0}))).unwrap().fps, 30);
        for (bad, why) in [
            (json!({"move": "spin"}), "The move is one of push, orbit, sway, zoom and pan."),
            (json!({"move": 3}), "The move is one of push, orbit, sway, zoom and pan."),
            (json!({"strength": 101}), "The strength is 0 to 100."),
            (json!({"strength": "50"}), "The strength is 0 to 100."),
            (json!({"focus": -1}), "The focus is 0 to 100."),
            (json!({"seconds": 1}), "A film from a still is 2 to 12 seconds long."),
            (json!({"seconds": 13}), "A film from a still is 2 to 12 seconds long."),
            (json!({"seconds": 2.5}), "A film from a still is 2 to 12 seconds long."),
            (json!({"fps": 25}), "A film from a still has 24 or 30 frames a second."),
            (json!({"size": 900}), "The film's size is 720, 1080 or the picture's own."),
            (json!({"size": 1920}), "The film's size is 720, 1080 or the picture's own."),
        ] {
            assert_eq!(clean(Some(&bad)), Err(why.to_string()), "{bad}");
        }
        assert_eq!(clean(Some(&json!([1]))), Err("The motion's settings are not readable.".into()));
        assert_eq!(settings("sway", 40.0, 30.0).wire(), json!({"move": "sway", "strength": 40.0, "focus": 30.0, "seconds": 2, "fps": 24, "size": 1080}));
        assert_eq!(base.frames(), 144);
    }

    #[test]
    fn film_sizes() {
        assert_eq!(film_size(1024, 1536, 1080), (720, 1080));
        assert_eq!(film_size(1536, 1024, 720), (720, 480));
        assert_eq!(film_size(512, 512, 1080), (512, 512));
        assert_eq!(film_size(4000, 3000, 0), (1920, 1440));
        assert_eq!(film_size(800, 600, 0), (800, 600));
    }

    #[test]
    fn fill_keeps_known_and_fills_holes_from_the_rim() {
        let mut values = Mat::new(32, 32, 1);
        let mut known = vec![1.0f32; 32 * 32];
        for y in 0..32 {
            for x in 0..32 {
                values.data[y * 32 + x] = if x < 16 { 0.2 } else { 0.8 };
                if (8..24).contains(&x) && (8..24).contains(&y) {
                    known[y * 32 + x] = 0.0;
                    values.data[y * 32 + x] = 5.0; // what is hidden must not leak in
                }
            }
        }
        let filled = fill(&values, &known);
        for y in 0..32 {
            for x in 0..32 {
                let v = filled.data[y * 32 + x];
                if known[y * 32 + x] == 1.0 {
                    assert!((v - values.data[y * 32 + x]).abs() < 1e-5);
                } else {
                    assert!((0.2..=0.8).contains(&v), "{x},{y}: {v}");
                }
            }
        }
        // The left of the hole leans to its left rim, the right to its right.
        assert!(filled.data[16 * 32 + 9] < 0.45 && filled.data[16 * 32 + 22] > 0.55);
        // A single known pixel fills everything with its value; an odd size works.
        let mut one = vec![0.0f32; 7 * 5];
        one[12] = 1.0;
        let all = fill(&Mat::filled(7, 5, 2, 0.6), &one);
        assert!(all.data.iter().all(|v| (v - 0.6).abs() < 1e-5));
    }

    #[test]
    fn strength_zero_is_the_picture_still() {
        let (picture, depth) = scene(96, 64);
        for moving in ["push", "orbit", "sway", "zoom", "pan"] {
            let filming = Filming::new(&picture, Some(&depth), settings(moving, 0.0, 70.0), (96, 64)).unwrap();
            for i in [0, 11, 30] {
                assert!(differ(&filming.frame(i), &picture) < 0.6, "{moving} {i}: {}", differ(&filming.frame(i), &picture));
            }
        }
    }

    #[test]
    fn films_loop_and_move() {
        let (picture, depth) = scene(96, 64);
        for moving in ["push", "orbit", "sway", "zoom", "pan"] {
            let filming = Filming::new(&picture, Some(&depth), settings(moving, 100.0, 70.0), (96, 64)).unwrap();
            assert_eq!(filming.count(), 48);
            let first = filming.frame(0);
            // The frame after the last is the first: the loop has no seam.
            let step = differ(&filming.frame(47), &first);
            let far = (1..48).map(|i| differ(&filming.frame(i), &first)).fold(0.0, f64::max);
            assert!(far > 3.0 * step && far > 1.0, "{moving}: half-way {far}, last {step}");
        }
    }

    #[test]
    fn near_and_far_move_apart_by_depth() {
        let (picture, depth) = scene(120, 80);
        // Focus on the near square: it stays, the far field slides.
        let filming = Filming::new(&picture, Some(&depth), settings("sway", 100.0, 90.0), (120, 80)).unwrap();
        let (a, b) = (filming.frame(0), filming.frame(12)); // a quarter: the camera at its side
        let (ra, rb) = (red_centre(&a), red_centre(&b));
        assert!((ra.0 - rb.0).abs() < 1.0, "the near square moved: {ra:?} {rb:?}");
        let column = |f: &Pixels, x: usize| f.data[(40 * 120 + x) * 3] as i32;
        let moved = (0..30).map(|x| (column(&a, x) - column(&b, x)).abs()).sum::<i32>();
        assert!(moved > 30, "the far field did not move: {moved}");
        // Orbit goes round: up and down as well as across.
        let orbit = Filming::new(&picture, Some(&depth), settings("orbit", 100.0, 10.0), (120, 80)).unwrap();
        assert!((red_centre(&orbit.frame(0)).1 - red_centre(&orbit.frame(24)).1).abs() > 0.8);
        // Focus far: now the square moves and the field stays.
        let filming = Filming::new(&picture, Some(&depth), settings("sway", 100.0, 10.0), (120, 80)).unwrap();
        let (a, b) = (filming.frame(0), filming.frame(12));
        assert!((red_centre(&a).0 - red_centre(&b).0).abs() > 2.0);
        let still = (0..30).map(|x| (column(&a, x) - column(&b, x)).abs()).sum::<i32>();
        assert!(still < moved / 3, "{still} {moved}");
        // The red square never leaves a hole of black behind it: the gap is filled.
        for i in 0..filming.count() {
            let frame = filming.frame(i);
            assert!(frame.data.chunks(3).all(|p| p.iter().map(|v| u32::from(*v)).sum::<u32>() > 60), "frame {i}");
        }
    }

    #[test]
    fn no_frame_reads_past_the_picture() {
        // The frame is overscanned so far that no move at full strength reaches past an edge.
        let (picture, depth) = scene(120, 80);
        for moving in ["push", "orbit", "sway", "zoom", "pan"] {
            for focus in [0.0, 50.0, 100.0] {
                let filming = Filming::new(&picture, Some(&depth), settings(moving, 100.0, focus), (120, 80)).unwrap();
                for i in 0..filming.count() {
                    for d in [0.0f32, 1.0] {
                        let relative = if filming.settings.moving.by_depth() { d - filming.settings.focus } else { 1.0 };
                        let (scale, dx, dy) = filming.placed(filming.camera(i), relative);
                        for (px, py) in [(0.0, 0.0), (120.0, 80.0), (0.0, 80.0), (120.0, 0.0)] {
                            let q = ((px - 60.0 - dx) / scale + 60.0, (py - 40.0 - dy) / scale + 40.0);
                            assert!((-0.01..=120.01).contains(&q.0) && (-0.01..=80.01).contains(&q.1), "{moving} {focus} {i}: {q:?}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn soft_layer_edges_blend_back_to_the_picture() {
        // A depth ramp crosses every band with soft edges: still, the layers add up to the picture.
        let (w, h) = (96usize, 32usize);
        let data: Vec<u8> = (0..w * h).flat_map(|i| { let x = (i % w) as u8; [x * 2, 200 - x, 40 + x] }).collect();
        let picture = Pixels::new(w as u32, h as u32, 3, data);
        let depth = Mat { w, h, c: 1, data: (0..w * h).map(|i| (i % w) as f32 / (w - 1) as f32).collect() };
        let filming = Filming::new(&picture, Some(&depth), settings("sway", 0.0, 50.0), (w as u32, h as u32)).unwrap();
        let frame = filming.frame(5);
        let worst = frame.data.iter().zip(&picture.data).map(|(a, b)| (i32::from(*a) - i32::from(*b)).abs()).max().unwrap();
        assert!(worst <= 3, "{worst}");
    }

    #[test]
    fn depth_inside_a_layer_still_moves_smoothly() {
        // Depth rises left to right (a floor, a wall); two thin dark lines lie in one depth band
        // (0.25..0.375). Each pixel moves by its own depth, not the layer as a block: the line
        // farther right moves further.
        let (w, h) = (512usize, 8usize);
        let data: Vec<u8> = (0..w * h).flat_map(|i| if [135, 180].contains(&(i % w)) { [10, 10, 10] } else { [200, 190, 180] }).collect();
        let picture = Pixels::new(w as u32, h as u32, 3, data);
        let depth = Mat { w, h, c: 1, data: (0..w * h).map(|i| (i % w) as f32 / (w - 1) as f32).collect() };
        let filming = Filming::new(&picture, Some(&depth), settings("sway", 100.0, 0.0), (w as u32, h as u32)).unwrap();
        let line = |frame: &Pixels, around: usize| {
            let (mut sum, mut weight) = (0.0f32, 0.0f32);
            for x in around - 12..around + 12 {
                let dark = 200.0 - f32::from(frame.data[(4 * w + x) * 3]);
                sum += x as f32 * dark.max(0.0);
                weight += dark.max(0.0);
            }
            sum / weight
        };
        let (a, b) = (filming.frame(0), filming.frame(12));
        let (near, far) = ((line(&b, 135) - line(&a, 135)).abs(), (line(&b, 180) - line(&a, 180)).abs());
        assert!(far > near + 1.0, "{near} {far}");
    }

    #[test]
    fn push_grows_the_near_more_than_the_far() {
        let (picture, depth) = scene(120, 80);
        let filming = Filming::new(&picture, Some(&depth), settings("push", 100.0, 0.0), (120, 80)).unwrap();
        let share = |f: &Pixels| f.data.chunks(3).filter(|p| p[0] > 160 && p[1] < 80).count();
        let (start, deep) = (share(&filming.frame(0)), share(&filming.frame(24)));
        // The far field grows by 1.13 at most, the near square by 1.23: its area by more than 1.4.
        assert!(deep as f32 > start as f32 * 1.4, "{start} -> {deep}");
    }

    #[test]
    fn plain_moves_need_no_depth_and_depth_moves_do() {
        let (picture, _) = scene(64, 48);
        assert!(Filming::new(&picture, None, settings("zoom", 50.0, 70.0), (64, 48)).is_ok());
        assert!(Filming::new(&picture, None, settings("pan", 50.0, 70.0), (32, 24)).is_ok());
        for moving in ["push", "orbit", "sway"] {
            assert_eq!(Filming::new(&picture, None, settings(moving, 50.0, 70.0), (64, 48)).err(), Some(NO_DEPTH.to_string()));
        }
        // Zoom in: the middle grows, still centred.
        let (picture, depth) = scene(120, 80);
        let filming = Filming::new(&picture, Some(&depth), settings("zoom", 100.0, 70.0), (60, 40)).unwrap();
        let (a, b) = (filming.frame(0), filming.frame(24));
        assert_eq!((a.width, a.height), (60, 40));
        let (ca, cb) = (red_centre(&a), red_centre(&b));
        assert!((ca.0 - cb.0).abs() < 1.0 && (ca.1 - cb.1).abs() < 1.0);
    }
}
