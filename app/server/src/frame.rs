//! Frame, a tool of Fix: a picture flipped, turned by quarter turns,
//! straightened and cropped, and a crop fitted to a ratio around the subject. No model.
//!
//! - A frame is {flip_x, flip_y, turns, angle, crop}, applied in that order: flips, quarter
//!   turns clockwise, then straightening by `angle` degrees clockwise (−45 to 45), which keeps
//!   the largest rectangle of the picture's own shape that fits inside the turned picture
//!   (centred: no corners are ever filled). `crop` is [x, y, width, height] in shares of that
//!   straightened picture. The page works the same sizes out (ui/src/stations/frame/geometry.ts).
//! - Flips, quarter turns and crops copy pixels; straightening samples bicubically (a = −0.5,
//!   as Pillow's). Alpha goes the same way as the colours.
//! - Fitting a ratio: the largest window of the ratio in the straightened picture, put on the
//!   subject. The subject is a box the engine finds (a body detector, a background removal
//!   model, a face detector, in that order, `/worker/subject`); without one, the window with the
//!   most saliency (colour far from the picture's mean, as Achanta's frequency-tuned saliency,
//!   with a mild weight to the centre).

use serde_json::{json, Map, Value};

use crate::cv::{self, Mat};
use crate::pictures::Pixels;

/// The smallest side a crop may leave (or the picture's own side when it is smaller).
pub const LEAST: u32 = 64;
const ANGLE: &str = "Straighten turns by −45° to 45°.";
const TURNS: &str = "Turn by quarter turns: 0 to 3.";
const FLIP: &str = "A flip is on or off.";
const CROP: &str = "That crop is not inside the picture.";
const RATIO: &str = "That aspect ratio is not available.";
pub const NOTHING: &str = "Nothing has changed yet.";

#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    pub flip_x: bool,
    pub flip_y: bool,
    pub turns: u8,
    pub angle: f64,
    pub crop: [f64; 4],
}

impl Frame {
    pub fn whole() -> Frame {
        Frame { flip_x: false, flip_y: false, turns: 0, angle: 0.0, crop: [0.0, 0.0, 1.0, 1.0] }
    }

    pub fn wire(&self) -> Value {
        json!({"flip_x": self.flip_x, "flip_y": self.flip_y, "turns": self.turns, "angle": self.angle, "crop": self.crop})
    }
}

fn number(value: &Value) -> Option<f64> {
    if value.is_boolean() {
        return None;
    }
    value.as_f64().filter(|number| number.is_finite())
}

/// A frame as the page sends it: missing keys are their neutral value. `with_crop` false leaves
/// the crop out (fitting makes its own).
pub fn clean(given: Option<&Value>, with_crop: bool) -> Result<Frame, String> {
    let empty = Map::new();
    let given = match given {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(given)) => given,
        Some(_) => return Err("Frame must be an object.".into()),
    };
    let flip = |key: &str| match given.get(key) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(on)) => Ok(*on),
        Some(_) => Err(FLIP.to_string()),
    };
    let turns = match given.get("turns") {
        None | Some(Value::Null) => 0,
        Some(value) => match value.as_u64().filter(|_| !value.is_boolean()) {
            Some(turns) if turns <= 3 => turns as u8,
            _ => return Err(TURNS.into()),
        },
    };
    let angle = match given.get("angle") {
        None | Some(Value::Null) => 0.0,
        Some(value) => match number(value) {
            Some(angle) if (-45.0..=45.0).contains(&angle) => angle,
            _ => return Err(ANGLE.into()),
        },
    };
    let crop = match given.get("crop").filter(|_| with_crop) {
        None | Some(Value::Null) => [0.0, 0.0, 1.0, 1.0],
        Some(Value::Array(four)) if four.len() == 4 => {
            let mut crop = [0.0; 4];
            for (at, value) in four.iter().enumerate() {
                crop[at] = number(value).ok_or_else(|| CROP.to_string())?;
            }
            let [x, y, w, h] = crop;
            let inside = |start: f64, span: f64| start >= 0.0 && span > 0.0 && start + span <= 1.0 + 1e-9;
            if !inside(x, w) || !inside(y, h) {
                return Err(CROP.into());
            }
            crop
        }
        Some(_) => return Err(CROP.into()),
    };
    Ok(Frame { flip_x: flip("flip_x")?, flip_y: flip("flip_y")?, turns, angle, crop })
}

/// Whether a frame leaves the picture as it is.
pub fn changes_nothing(frame: &Frame) -> bool {
    !frame.flip_x && !frame.flip_y && frame.turns == 0 && frame.angle == 0.0 && frame.crop == [0.0, 0.0, 1.0, 1.0]
}

/// The size after the quarter turns.
pub fn turned_size(width: u32, height: u32, turns: u8) -> (u32, u32) {
    if turns % 2 == 1 { (height, width) } else { (width, height) }
}

/// The size of the straightened picture: the largest rectangle of the same shape inside the
/// picture turned by `angle` degrees, rounded down. 0° keeps the size.
pub fn straightened_size(width: u32, height: u32, angle: f64) -> (u32, u32) {
    if angle == 0.0 {
        return (width, height);
    }
    let (w, h) = (width as f64, height as f64);
    let (sin, cos) = angle.to_radians().sin_cos();
    let (sin, cos) = (sin.abs(), cos.abs());
    let scale = (w / (w * cos + h * sin)).min(h / (w * sin + h * cos));
    (((w * scale) + 1e-9).floor().max(1.0) as u32, ((h * scale) + 1e-9).floor().max(1.0) as u32)
}

/// The crop in pixels of the straightened picture: (left, top, width, height).
pub fn crop_box(size: (u32, u32), crop: [f64; 4]) -> (u32, u32, u32, u32) {
    let (w, h) = (size.0 as f64, size.1 as f64);
    let left = ((crop[0] * w).round() as u32).min(size.0 - 1);
    let top = ((crop[1] * h).round() as u32).min(size.1 - 1);
    let width = ((crop[2] * w).round() as u32).clamp(1, size.0 - left);
    let height = ((crop[3] * h).round() as u32).clamp(1, size.1 - top);
    (left, top, width, height)
}

/// The size a frame gives a picture of this size.
pub fn framed_size(width: u32, height: u32, frame: &Frame) -> (u32, u32) {
    let (w, h) = turned_size(width, height, frame.turns);
    let (_, _, cw, ch) = crop_box(straightened_size(w, h, frame.angle), frame.crop);
    (cw, ch)
}

/// Why a frame cannot be kept on a picture of this size, or None.
pub fn refused(width: u32, height: u32, frame: &Frame) -> Option<String> {
    if changes_nothing(frame) {
        return Some(NOTHING.into());
    }
    let (w, h) = turned_size(width, height, frame.turns);
    let (sw, sh) = straightened_size(w, h, frame.angle);
    let (cw, ch) = framed_size(width, height, frame);
    if cw < LEAST.min(sw) || ch < LEAST.min(sh) {
        return Some(format!("The crop must keep at least {LEAST} pixels a side."));
    }
    None
}

fn flipped(picture: &Pixels, x: bool, y: bool) -> Pixels {
    if !x && !y {
        return picture.clone();
    }
    let (w, h, c) = (picture.width as usize, picture.height as usize, picture.channels);
    let mut out = vec![0u8; picture.data.len()];
    for row in 0..h {
        let from = if y { h - 1 - row } else { row };
        for col in 0..w {
            let source = if x { w - 1 - col } else { col };
            out[(row * w + col) * c..(row * w + col + 1) * c].copy_from_slice(&picture.data[(from * w + source) * c..(from * w + source + 1) * c]);
        }
    }
    Pixels::new(picture.width, picture.height, c, out)
}

/// Turned clockwise by `turns` quarter turns.
fn turned(picture: &Pixels, turns: u8) -> Pixels {
    match turns % 4 {
        0 => picture.clone(),
        2 => flipped(picture, true, true),
        turns => {
            let (w, h, c) = (picture.width as usize, picture.height as usize, picture.channels);
            let mut out = vec![0u8; picture.data.len()];
            // Out is h wide and w high. Clockwise: out(x, y) = in(y, h - 1 - x).
            for y in 0..w {
                for x in 0..h {
                    let (sx, sy) = if turns == 1 { (y, h - 1 - x) } else { (w - 1 - y, x) };
                    out[(y * h + x) * c..(y * h + x + 1) * c].copy_from_slice(&picture.data[(sy * w + sx) * c..(sy * w + sx + 1) * c]);
                }
            }
            Pixels::new(picture.height, picture.width, c, out)
        }
    }
}

fn cubic(t: f64) -> [f64; 4] {
    // Pillow's bicubic, a = -0.5.
    let a = -0.5;
    let weight = |x: f64| {
        let x = x.abs();
        if x < 1.0 {
            ((a + 2.0) * x - (a + 3.0)) * x * x + 1.0
        } else if x < 2.0 {
            (((x - 5.0) * x + 8.0) * x - 4.0) * a
        } else {
            0.0
        }
    };
    [weight(t + 1.0), weight(t), weight(1.0 - t), weight(2.0 - t)]
}

/// The window `(left, top, width, height)` of the picture straightened by `angle` degrees
/// clockwise, sampled bicubically.
fn straightened_window(picture: &Pixels, angle: f64, window: (u32, u32, u32, u32)) -> Pixels {
    let (sw, sh) = straightened_size(picture.width, picture.height, angle);
    let (left, top, width, height) = window;
    let (w, h, c) = (picture.width as i64, picture.height as i64, picture.channels);
    let (sin, cos) = angle.to_radians().sin_cos();
    let mut out = vec![0u8; width as usize * height as usize * c];
    let stride = width as usize * c;
    let work = |row: usize, line: &mut [u8]| {
        let v = (top as usize + row) as f64 + 0.5 - sh as f64 / 2.0;
        for col in 0..width as usize {
            let u = (left as usize + col) as f64 + 0.5 - sw as f64 / 2.0;
            // The inverse of a clockwise turn (y down).
            let x = u * cos + v * sin + w as f64 / 2.0 - 0.5;
            let y = -u * sin + v * cos + h as f64 / 2.0 - 0.5;
            let (x0, y0) = (x.floor(), y.floor());
            let (kx, ky) = (cubic(x - x0), cubic(y - y0));
            let mut sums = [0f64; 4];
            // The same by how much each is seen: a clear pixel's colour is not mixed into the edge.
            let (mut seen, mut clear) = ([0f64; 3], false);
            for (j, wy) in ky.iter().enumerate() {
                let sy = (y0 as i64 - 1 + j as i64).clamp(0, h - 1) as usize;
                for (i, wx) in kx.iter().enumerate() {
                    let sx = (x0 as i64 - 1 + i as i64).clamp(0, w - 1) as usize;
                    let at = (sy * w as usize + sx) * c;
                    for k in 0..c {
                        sums[k] += wx * wy * picture.data[at + k] as f64;
                    }
                    if c == 4 && picture.data[at + 3] < 255 {
                        clear = true;
                    }
                }
            }
            if clear && sums[3] >= 0.5 {
                for (j, wy) in ky.iter().enumerate() {
                    let sy = (y0 as i64 - 1 + j as i64).clamp(0, h - 1) as usize;
                    for (i, wx) in kx.iter().enumerate() {
                        let sx = (x0 as i64 - 1 + i as i64).clamp(0, w - 1) as usize;
                        let at = (sy * w as usize + sx) * c;
                        for k in 0..3 {
                            seen[k] += wx * wy * picture.data[at + k] as f64 * picture.data[at + 3] as f64;
                        }
                    }
                }
                for k in 0..3 {
                    sums[k] = seen[k] / sums[3];
                }
            }
            for k in 0..c {
                line[col * c + k] = sums[k].round().clamp(0.0, 255.0) as u8;
            }
        }
    };
    let chunks: Vec<(usize, &mut [u8])> = out.chunks_mut(stride.max(1)).enumerate().collect();
    std::thread::scope(|scope| {
        let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).max(1);
        let mut parts: Vec<Vec<(usize, &mut [u8])>> = (0..threads).map(|_| Vec::new()).collect();
        for (index, chunk) in chunks {
            parts[index % threads].push((index, chunk));
        }
        for part in parts {
            let work = &work;
            scope.spawn(move || {
                for (row, line) in part {
                    work(row, line);
                }
            });
        }
    });
    Pixels::new(width, height, c, out)
}

/// A picture framed: its colours (and alpha, when it has one) flipped, turned, straightened and
/// cropped.
pub fn apply(rgb: &Pixels, alpha: Option<&[u8]>, frame: &Frame) -> (Pixels, Option<Vec<u8>>) {
    let joined = match alpha {
        Some(alpha) => {
            let mut data = Vec::with_capacity(rgb.data.len() / 3 * 4);
            for (pixel, a) in rgb.data.as_chunks::<3>().0.iter().zip(alpha) {
                data.extend_from_slice(pixel);
                data.push(*a);
            }
            Pixels::new(rgb.width, rgb.height, 4, data)
        }
        None => rgb.clone(),
    };
    let turned = turned(&flipped(&joined, frame.flip_x, frame.flip_y), frame.turns);
    let size = straightened_size(turned.width, turned.height, frame.angle);
    let window = crop_box(size, frame.crop);
    let made = if frame.angle == 0.0 {
        crate::pictures::crop(&turned, window.0, window.1, window.2, window.3)
    } else {
        straightened_window(&turned, frame.angle, window)
    };
    if alpha.is_none() {
        return (made, None);
    }
    let mut colours = Vec::with_capacity(made.data.len() / 4 * 3);
    let mut kept = Vec::with_capacity(made.data.len() / 4);
    for pixel in made.data.as_chunks::<4>().0 {
        colours.extend_from_slice(&pixel[..3]);
        kept.push(pixel[3]);
    }
    (Pixels::new(made.width, made.height, 3, colours), Some(kept))
}

/// A point of the picture as it was, in pixels, where it lands in the straightened picture.
fn moved_point(width: u32, height: u32, frame: &Frame, point: (f64, f64)) -> (f64, f64) {
    let (w, h) = (width as f64, height as f64);
    let (mut x, mut y) = point;
    if frame.flip_x {
        x = w - x;
    }
    if frame.flip_y {
        y = h - y;
    }
    let (mut tw, mut th) = (w, h);
    for _ in 0..frame.turns % 4 {
        // Clockwise: (x, y) in a picture tw x th goes to (th - y, x) in one th x tw.
        let (nx, ny) = (th - y, x);
        x = nx;
        y = ny;
        std::mem::swap(&mut tw, &mut th);
    }
    let (sw, sh) = straightened_size(tw as u32, th as u32, frame.angle);
    let (sin, cos) = frame.angle.to_radians().sin_cos();
    let (dx, dy) = (x - tw / 2.0, y - th / 2.0);
    // A clockwise turn (y down).
    (dx * cos - dy * sin + sw as f64 / 2.0, dx * sin + dy * cos + sh as f64 / 2.0)
}

/// A box of the picture as it was ([x0, y0, x1, y1] in pixels), as the box around it in the
/// straightened picture, in shares of it, kept inside.
pub fn moved_box(width: u32, height: u32, frame: &Frame, found: [f64; 4]) -> [f64; 4] {
    let (tw, th) = turned_size(width, height, frame.turns);
    let (sw, sh) = straightened_size(tw, th, frame.angle);
    let corners = [(found[0], found[1]), (found[2], found[1]), (found[0], found[3]), (found[2], found[3])];
    let points: Vec<(f64, f64)> = corners.iter().map(|corner| moved_point(width, height, frame, *corner)).collect();
    let share = |value: f64, side: u32| (value / side as f64).clamp(0.0, 1.0);
    let x0 = points.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
    let x1 = points.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
    let y0 = points.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
    let y1 = points.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max);
    [share(x0, sw), share(y0, sh), share(x1, sw), share(y1, sh)]
}

/// A ratio as the page sends it: [width, height], each above 0, their ratio from 1:5 to 5:1.
pub fn ratio_of(given: Option<&Value>) -> Result<f64, String> {
    let Some(Value::Array(two)) = given else { return Err(RATIO.into()) };
    let [Some(a), Some(b)] = [two.first().and_then(number), two.get(1).and_then(number)] else { return Err(RATIO.into()) };
    if two.len() != 2 || a <= 0.0 || b <= 0.0 || !(0.2..=5.0).contains(&(a / b)) {
        return Err(RATIO.into());
    }
    Ok(a / b)
}

/// The largest window of `ratio` (width / height) in a picture of this size, in shares.
fn window_shares(size: (u32, u32), ratio: f64) -> (f64, f64) {
    let (w, h) = (size.0 as f64, size.1 as f64);
    if w / h > ratio { ((h * ratio) / w, 1.0) } else { (1.0, (w / ratio) / h) }
}

/// The crop of `ratio` on a subject box (in shares of the straightened picture): centred on
/// it across; down the picture, its top kept when it is taller than the window (heads), else
/// centred. Kept inside.
pub fn fit_on_box(size: (u32, u32), ratio: f64, subject: [f64; 4]) -> [f64; 4] {
    let (ww, wh) = window_shares(size, ratio);
    let centre_x = (subject[0] + subject[2]) / 2.0;
    let x = (centre_x - ww / 2.0).clamp(0.0, 1.0 - ww);
    let tall = subject[3] - subject[1];
    let y = if tall > wh { subject[1] } else { (subject[1] + subject[3]) / 2.0 - wh / 2.0 };
    [x, y.clamp(0.0, 1.0 - wh), ww, wh]
}

/// Saliency of a small picture: how far each pixel's (slightly blurred) colour is from the
/// picture's mean in Lab, times a mild weight to the centre.
pub fn saliency(picture: &Pixels) -> Mat {
    let image = crate::grade::to_float(picture);
    let blurred = cv::gaussian(&image, 1.5);
    let (w, h) = (blurred.w, blurred.h);
    let lab: Vec<(f32, f32, f32)> = blurred.data.as_chunks::<3>().0.iter().map(|p| cv::rgb_to_lab(p[0].clamp(0.0, 1.0), p[1].clamp(0.0, 1.0), p[2].clamp(0.0, 1.0))).collect();
    let n = lab.len().max(1) as f32;
    let mean = lab.iter().fold((0f32, 0f32, 0f32), |s, p| (s.0 + p.0, s.1 + p.1, s.2 + p.2));
    let mean = (mean.0 / n, mean.1 / n, mean.2 / n);
    let mut out = Mat::new(w, h, 1);
    for y in 0..h {
        for x in 0..w {
            let p = lab[y * w + x];
            let far = ((p.0 - mean.0).powi(2) + (p.1 - mean.1).powi(2) + (p.2 - mean.2).powi(2)).sqrt();
            let (dx, dy) = ((x as f32 + 0.5) / w as f32 - 0.5, (y as f32 + 0.5) / h as f32 - 0.5);
            let centre = (-(dx * dx + dy * dy) / (2.0 * 0.35 * 0.35)).exp();
            out.data[y * w + x] = far * (0.6 + 0.4 * centre);
        }
    }
    out
}

/// Where depth of field should focus, in shares of the picture (size in pixels): on a subject's
/// box (pixels) a third of the way down it, the chest or face rather than an edge against the
/// background; with none, the peak of the saliency map smoothed over a sixteenth of its width
/// (the centre for a flat map).
pub fn focus_point(size: (u32, u32), subject: Option<[f64; 4]>, map: &Mat) -> [f64; 2] {
    let round = |value: f64| (value.clamp(0.0, 1.0) * 10000.0).round() / 10000.0;
    if let Some([x0, y0, x1, y1]) = subject {
        let (w, h) = (size.0.max(1) as f64, size.1.max(1) as f64);
        return [round((x0 + x1) / 2.0 / w), round((y0 + (y1 - y0) / 3.0) / h)];
    }
    let smooth = cv::gaussian(map, (map.w as f64 / 16.0).max(1.0));
    let (cx, cy) = (smooth.w / 2, smooth.h / 2);
    let mut best = (smooth.data.get(cy * smooth.w + cx).copied().unwrap_or(0.0), cx, cy);
    for y in 0..smooth.h {
        for x in 0..smooth.w {
            let value = smooth.data[y * smooth.w + x];
            if value > best.0 + 1e-6 {
                best = (value, x, y);
            }
        }
    }
    [round((best.1 as f64 + 0.5) / smooth.w.max(1) as f64), round((best.2 as f64 + 0.5) / smooth.h.max(1) as f64)]
}

/// The crop of `ratio` with the most saliency in it, on a saliency map of the straightened
/// picture, whose own size is `size` (the map is a small copy). A flat map gives the centre.
pub fn fit_on_saliency(map: &Mat, ratio: f64, size: (u32, u32)) -> [f64; 4] {
    let (w, h) = (map.w, map.h);
    let (ww, wh) = window_shares(size, ratio);
    let (cw, ch) = (((ww * w as f64).round() as usize).clamp(1, w), ((wh * h as f64).round() as usize).clamp(1, h));
    // A summed-area table.
    let mut table = vec![0f64; (w + 1) * (h + 1)];
    for y in 0..h {
        let mut row = 0f64;
        for x in 0..w {
            row += map.data[y * w + x] as f64;
            table[(y + 1) * (w + 1) + x + 1] = table[y * (w + 1) + x + 1] + row;
        }
    }
    let sum = |x: usize, y: usize| table[(y + ch) * (w + 1) + x + cw] - table[y * (w + 1) + x + cw] - table[(y + ch) * (w + 1) + x] + table[y * (w + 1) + x];
    let (centre_x, centre_y) = ((w - cw) / 2, (h - ch) / 2);
    let mut best = (sum(centre_x, centre_y), centre_x, centre_y);
    for y in 0..=h - ch {
        for x in 0..=w - cw {
            // Ties stay with the centre, so a flat picture is cropped in its middle.
            let here = sum(x, y);
            if here > best.0 * (1.0 + 1e-6) + 1e-9 {
                best = (here, x, y);
            }
        }
    }
    // The window found, at the map's coarse grid, recentred as the exact window.
    let x = ((best.1 as f64 + cw as f64 / 2.0) / w as f64 - ww / 2.0).clamp(0.0, 1.0 - ww);
    let y = ((best.2 as f64 + ch as f64 / 2.0) / h as f64 - wh / 2.0).clamp(0.0, 1.0 - wh);
    [x, y, ww, wh]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_on_the_subject_or_what_stands_out() {
        // A box: its middle across, a third of the way down it.
        assert_eq!(focus_point((400, 200), Some([100.0, 20.0, 200.0, 170.0]), &Mat::new(1, 1, 1)), [0.375, 0.35]);
        // Out of the picture: kept in it.
        assert_eq!(focus_point((100, 100), Some([90.0, -60.0, 130.0, 0.0]), &Mat::new(1, 1, 1)), [1.0, 0.0]);
        // No subject: the saliency's peak, smoothed; a flat map gives the centre.
        let mut map = Mat::new(64, 32, 1);
        for y in 4..10 {
            for x in 44..52 {
                map.data[y * 64 + x] = 1.0;
            }
        }
        let [x, y] = focus_point((640, 320), None, &map);
        assert!((x - 48.0 / 64.0).abs() < 0.03 && (y - 7.0 / 32.0).abs() < 0.05, "{x} {y}");
        // A lone speck counts less than a patch.
        map.data[30 * 64 + 2] = 1.0;
        assert_eq!(focus_point((640, 320), None, &map), [x, y]);
        assert_eq!(focus_point((64, 32), None, &Mat::new(64, 32, 1)), [0.5078, 0.5156]);
        // Smoothed over a sixteenth of the width: a wide patch outweighs a brighter small spot.
        let mut map = Mat::new(64, 64, 1);
        for y in 10..13 {
            for x in 10..13 {
                map.data[y * 64 + x] = 1.0;
            }
        }
        for y in 40..52 {
            for x in 40..52 {
                map.data[y * 64 + x] = 0.5;
            }
        }
        let [x, y] = focus_point((64, 64), None, &map);
        assert!((40.0 / 64.0..52.0 / 64.0).contains(&x) && (40.0 / 64.0..52.0 / 64.0).contains(&y), "{x} {y}");
    }

    fn numbered(w: u32, h: u32) -> Pixels {
        Pixels::new(w, h, 3, (0..w * h).flat_map(|i| [(i % 256) as u8, (i / 256) as u8, 7]).collect())
    }

    #[test]
    fn quarter_turns_and_flips_copy_pixels() {
        let picture = numbered(3, 2);
        let once = turned(&picture, 1);
        assert_eq!((once.width, once.height), (2, 3));
        // Clockwise: the bottom-left pixel (0, 1) lands top-left.
        assert_eq!(&once.data[0..3], &picture.data[3 * 3..3 * 3 + 3]);
        assert_eq!(turned(&turned(&picture, 1), 3), picture);
        assert_eq!(turned(&turned(&picture, 1), 1), turned(&picture, 2));
        assert_eq!(flipped(&flipped(&picture, true, false), true, false), picture);
        assert_eq!(turned(&picture, 2), flipped(&picture, true, true));
    }

    #[test]
    fn straightened_sizes() {
        assert_eq!(straightened_size(100, 50, 0.0), (100, 50));
        let (w, h) = straightened_size(1000, 1000, 45.0);
        assert_eq!((w, h), (707, 707));
        let (w, h) = straightened_size(1000, 500, -10.0);
        assert!(w < 1000 && h < 500 && (w as f64 / h as f64 - 2.0).abs() < 0.01, "{w} {h}");
        assert_eq!(straightened_size(1, 1, 30.0), (1, 1));
    }

    #[test]
    fn a_box_moves_with_the_frame() {
        let frame = Frame { turns: 1, ..Frame::whole() };
        // A box at the top-left of a 200 x 100 picture is at the top-right after a clockwise turn.
        let moved = moved_box(200, 100, &frame, [0.0, 0.0, 50.0, 20.0]);
        let expected = [0.8, 0.0, 1.0, 0.25];
        for k in 0..4 {
            assert!((moved[k] - expected[k]).abs() < 1e-9, "{moved:?}");
        }
        let flipped_frame = Frame { flip_x: true, ..Frame::whole() };
        assert_eq!(moved_box(200, 100, &flipped_frame, [0.0, 0.0, 50.0, 20.0]), [0.75, 0.0, 1.0, 0.2]);
    }

    #[test]
    fn fitting() {
        // A square window in a 200 x 100 picture, on a subject at the right.
        assert_eq!(fit_on_box((200, 100), 1.0, [0.8, 0.2, 0.9, 0.6]), [0.5, 0.0, 0.5, 1.0]);
        // A tall subject in a wide window keeps its top.
        let fit = fit_on_box((100, 200), 2.0, [0.4, 0.3, 0.6, 0.9]);
        assert!((fit[1] - 0.3).abs() < 1e-9 && (fit[3] - 0.25).abs() < 1e-9, "{fit:?}");
        let flat = Mat::new(40, 20, 1);
        assert_eq!(fit_on_saliency(&flat, 1.0, (400, 200)), [0.25, 0.0, 0.5, 1.0]);
        // A spot at the right edge: the window goes as far right as it can.
        let mut spot = Mat::new(40, 20, 1);
        spot.data[10 * 40 + 39] = 1.0;
        assert_eq!(fit_on_saliency(&spot, 1.0, (400, 200)), [0.5, 0.0, 0.5, 1.0]);
        // A window that is not whole cells of the map: the best cells recentred as the exact window.
        let fit = fit_on_saliency(&spot, 1.0, (401, 200));
        let ww = 200.0 / 401.0;
        assert!((fit[0] - (0.75 - ww / 2.0)).abs() < 1e-9 && (fit[2] - ww).abs() < 1e-12, "{fit:?}");
        // A narrow subject in the middle, a window that does not reach an edge: centred on it.
        assert_eq!(fit_on_box((400, 200), 0.5, [0.45, 0.2, 0.55, 0.8]), [0.375, 0.0, 0.25, 1.0]);
    }

    #[test]
    fn crops_round_and_bicubic_is_pillows() {
        // 0.335 of 300 is 100.5: rounded, not cut.
        assert_eq!(crop_box((300, 200), [0.0, 0.0, 0.335, 1.0]), (0, 0, 101, 200));
        assert_eq!(crop_box((300, 200), [0.2, 0.1, 0.5, 0.5]), (60, 20, 150, 100));
        // Pillow's weights at the half (a = -0.5), and whole at a pixel.
        assert_eq!(cubic(0.5), [-0.0625, 0.5625, 0.5625, -0.0625]);
        assert_eq!(cubic(0.0), [0.0, 1.0, 0.0, 0.0]);
    }

    #[test]
    fn a_box_turns_with_the_straightening() {
        // Turned clockwise, a point below the middle goes left, one right of it goes down.
        let frame = Frame { angle: 10.0, ..Frame::whole() };
        let below = moved_box(200, 100, &frame, [100.0, 70.0, 100.0, 70.0]);
        let right = moved_box(200, 100, &frame, [150.0, 50.0, 150.0, 50.0]);
        let (sw, sh) = straightened_size(200, 100, 10.0);
        let (sin, cos) = 10f64.to_radians().sin_cos();
        assert!((below[0] - (-20.0 * sin + sw as f64 / 2.0) / sw as f64).abs() < 1e-9, "{below:?}");
        assert!((below[1] - (20.0 * cos + sh as f64 / 2.0) / sh as f64).abs() < 1e-9, "{below:?}");
        assert!(below[0] < 0.5 && right[1] > 0.5, "{below:?} {right:?}");
    }
}
