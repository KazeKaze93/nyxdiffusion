//! What Repaint and Extend put on a picture before the host's masked pass, made when the job
//! is asked for (`POST /worker/jobs`), so the engine only runs the pass: a port of
//! nyxdiffusion/canvas.py (`spot_with_colours`, `paint_colours`, `extended`, `pieces`),
//! library.py's `stroke_mask` and segment.py's `from_data_url`, with Pillow's ImageDraw (draw.rs)
//! and Pillow's GaussianBlur (`gaussian_blur`, a port of BoxBlur.c).
//!
//! The request gets "prepared": for a repaint {"width", "height", "mask": the spot as a PNG
//! data URL, and "colours": the colour hints as an RGBA PNG data URL when there are any}; for an
//! extend {"width", "height", "canvas": the larger canvas as a PNG data URL, black where the
//! picture goes, "spots"}. Anything this cannot make as the engine would (a picture shown
//! half-way, a mask it cannot read as Pillow does) is left to the engine: no "prepared".
//! tests/test_fix_prep_rust.py holds the two to one answer.

use serde_json::{json, Map, Value};

use crate::draw::{self, Canvas};
use crate::pictures::{self, Pixels};

const MOST_MASK: usize = 8 * 1024 * 1024;
const OVERLAP: i64 = 64;
const PIECE_OVERLAP: i64 = 128;
const FILL_BLUR: f32 = 48.0;
const PASSES: usize = 3;

/// A brush stroke as the engine cleaned it: points in pixels and a width.
struct Stroke {
    points: Vec<(f64, f64)>,
    width: f64,
}

/// The strokes of a cleaned request, or None when one is not as clean_strokes leaves it.
fn strokes(given: Option<&Value>) -> Option<Vec<(Stroke, Option<[u8; 3]>)>> {
    let empty = Vec::new();
    let list = match given {
        None => &empty,
        Some(given) => given.as_array()?,
    };
    let mut made = Vec::new();
    for stroke in list {
        let stroke = stroke.as_object()?;
        let points = stroke
            .get("points")?
            .as_array()?
            .iter()
            .map(|point| {
                let pair = point.as_array().filter(|pair| pair.len() == 2)?;
                Some((pair[0].as_f64()?, pair[1].as_f64()?))
            })
            .collect::<Option<Vec<_>>>()?;
        let width = stroke.get("width")?.as_f64()?;
        if points.is_empty() || !width.is_finite() {
            return None;
        }
        let colour = match stroke.get("colour") {
            None => None,
            Some(Value::String(text)) if text.len() == 7 && text.starts_with('#') => {
                let part = |at: usize| u8::from_str_radix(text.get(at..at + 2)?, 16).ok();
                Some([part(1)?, part(3)?, part(5)?])
            }
            Some(_) => return None,
        };
        made.push((Stroke { points, width }, colour));
    }
    Some(made)
}

/// `stroke_mask` of one stroke, drawn with `ink`: a wide line through the points, then a
/// disc on each.
fn draw_stroke(canvas: &mut Canvas, stroke: &Stroke, ink: &[u8]) {
    let wide = stroke.width;
    if stroke.points.len() > 1 {
        let width = wide.round_ties_even() as i64;
        for pair in stroke.points.windows(2) {
            let ((x0, y0), (x1, y1)) = (pair[0], pair[1]);
            draw::wide_line(canvas, x0 as i64, y0 as i64, x1 as i64, y1 as i64, width, ink);
        }
    }
    for &(x, y) in &stroke.points {
        let half = wide / 2.0;
        draw::ellipse(canvas, (x - half) as i64, (y - half) as i64, (x + half) as i64, (y + half) as i64, ink);
    }
}

/// What reading a mask the page sent back gave.
enum Given {
    None,
    Mask(Vec<u8>),
    /// Something Pillow may read and this cannot: left to the engine.
    Unsure,
}

/// `segment.from_data_url`: the mask at the picture's size, 255 where it is over 127.
fn given_mask(given: Option<&Value>, width: u32, height: u32) -> Given {
    use base64::Engine;
    let Some(Value::String(text)) = given else { return Given::None };
    let Some(data) = text.strip_prefix("data:image/png;base64,") else { return Given::None };
    let Ok(data) = base64::engine::general_purpose::STANDARD.decode(data) else { return Given::Unsure };
    if data.len() > MOST_MASK {
        return Given::None;
    }
    let Some(grey) = pictures::open_grey(&data) else { return Given::Unsure };
    let mut mask = vec![0u8; width as usize * height as usize];
    // Image.resize(size, NEAREST), ImagingScaleAffine: the place in the mask of each pixel's
    // middle, stepped by adding the scale (not multiplying: the sums round otherwise).
    let places = |given: u32, wanted: u32| -> Vec<usize> {
        let step = f64::from(given) / f64::from(wanted);
        let mut at = step * 0.5;
        (0..wanted)
            .map(|_| {
                let place = (at as usize).min(given as usize - 1);
                at += step;
                place
            })
            .collect()
    };
    let (across, down) = if (grey.width, grey.height) == (width, height) {
        ((0..width as usize).collect(), (0..height as usize).collect())
    } else {
        (places(grey.width, width), places(grey.height, height))
    };
    for (y, &from_y) in down.iter().enumerate() {
        for (x, &from_x) in across.iter().enumerate() {
            if grey.data[from_y * grey.width as usize + from_x] > 127 {
                mask[y * width as usize + x] = 255;
            }
        }
    }
    if mask.iter().all(|value| *value == 0) {
        return Given::None;
    }
    Given::Mask(mask)
}

fn data_url(picture: &Pixels) -> String {
    use base64::Engine;
    format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(pictures::png(picture, &[])))
}

/// What `_run_repaint` makes of the picture before its pass: the spot (strokes, colour hints
/// and the mask given) and the colour hints painted, in the order they were drawn.
pub fn repaint(request: &Map<String, Value>, width: u32, height: u32) -> Option<Value> {
    let drawn = strokes(request.get("strokes"))?;
    if drawn.iter().any(|(_, colour)| colour.is_some()) {
        return None;
    }
    let colours = strokes(request.get("colours"))?;
    if colours.iter().any(|(_, colour)| colour.is_none()) {
        return None;
    }
    let (w, h) = (width as usize, height as usize);
    let mut mask = vec![0u8; w * h];
    {
        let mut canvas = Canvas { data: &mut mask, width: w, height: h, channels: 1 };
        for (stroke, _) in drawn.iter().chain(colours.iter()) {
            draw_stroke(&mut canvas, stroke, &[255]);
        }
    }
    match given_mask(request.get("mask"), width, height) {
        Given::Unsure => return None,
        Given::None => {}
        Given::Mask(given) => {
            for (one, other) in mask.iter_mut().zip(given) {
                *one = (*one).max(other);
            }
        }
    }
    let mut made = json!({"width": width, "height": height, "mask": data_url(&Pixels::new(width, height, 1, mask))});
    if !colours.is_empty() {
        let mut layer = vec![0u8; w * h * 4];
        let mut canvas = Canvas { data: &mut layer, width: w, height: h, channels: 4 };
        for (stroke, colour) in &colours {
            let [r, g, b] = colour.unwrap_or_default();
            draw_stroke(&mut canvas, stroke, &[r, g, b, 255]);
        }
        made["colours"] = json!(data_url(&Pixels::new(width, height, 4, layer)));
    }
    Some(made)
}

/// `_gaussian_blur_radius`: the box radius of one of `passes` box blurs as wide as a Gaussian
/// blur of `radius`, in C's float.
fn box_radius(radius: f32, passes: usize) -> f32 {
    let sigma2 = radius * radius / passes as f32;
    let length = (12.0 * f64::from(sigma2) + 1.0).sqrt() as f32;
    let whole = ((f64::from(length) - 1.0) / 2.0).floor() as f32;
    let mut part = (2.0 * whole + 1.0) * (whole * (whole + 1.0) - 3.0 * sigma2);
    part /= 6.0 * (sigma2 - (whole + 1.0) * (whole + 1.0));
    whole + part
}

/// ImagingHorizontalBoxBlur on each row of `lines` (`count` rows of `size` pixels of 3 bytes).
fn box_blur_rows(lines: &mut [u8], size: usize, count: usize, float_radius: f32) {
    let radius = float_radius as i64;
    let ww = (16_777_216.0f32 / (float_radius * 2.0 + 1.0)) as u32;
    let fw = 16_777_216u32.wrapping_sub(((radius * 2 + 1) as u32).wrapping_mul(ww)) / 2;
    let edge_a = (radius + 1).min(size as i64);
    let edge_b = (size as i64 - radius - 1).max(0);
    let last = size as i64 - 1;
    let mut out = vec![0u8; size * 3];
    for row in 0..count {
        let line = &lines[row * size * 3..(row + 1) * size * 3];
        for channel in 0..3 {
            let at = |x: i64| u32::from(line[x as usize * 3 + channel]);
            let mut acc = at(0).wrapping_mul((radius + 1) as u32);
            for x in 0..edge_a - 1 {
                acc = acc.wrapping_add(at(x));
            }
            acc = acc.wrapping_add(at(last).wrapping_mul((radius - edge_a + 1) as u32));
            let mut step = |x: i64, subtract: i64, add: i64, left: i64, right: i64| {
                acc = acc.wrapping_add(at(add)).wrapping_sub(at(subtract));
                let bulk = acc.wrapping_mul(ww).wrapping_add((at(left) + at(right)).wrapping_mul(fw));
                out[x as usize * 3 + channel] = (bulk.wrapping_add(1 << 23) >> 24) as u8;
            };
            if edge_a <= edge_b {
                for x in 0..edge_a {
                    step(x, 0, x + radius, 0, x + radius + 1);
                }
                for x in edge_a..edge_b {
                    step(x, x - radius - 1, x + radius, x - radius - 1, x + radius + 1);
                }
                for x in edge_b..=last {
                    step(x, x - radius - 1, last, x - radius - 1, last);
                }
            } else {
                for x in 0..edge_b {
                    step(x, 0, x + radius, 0, x + radius + 1);
                }
                for x in edge_b..edge_a {
                    step(x, 0, last, 0, last);
                }
                for x in edge_a..=last {
                    step(x, x - radius - 1, last, x - radius - 1, last);
                }
            }
        }
        lines[row * size * 3..(row + 1) * size * 3].copy_from_slice(&out);
    }
}

fn transposed(picture: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut made = vec![0u8; picture.len()];
    for y in 0..height {
        for x in 0..width {
            made[(x * height + y) * 3..(x * height + y) * 3 + 3].copy_from_slice(&picture[(y * width + x) * 3..(y * width + x) * 3 + 3]);
        }
    }
    made
}

/// `picture.filter(ImageFilter.GaussianBlur(radius))` of an RGB picture: Pillow's three box
/// blurs along the rows, then along the columns.
pub fn gaussian_blur(picture: &Pixels, radius: f32) -> Pixels {
    let (width, height) = (picture.width as usize, picture.height as usize);
    let mut data = picture.data.clone();
    if radius == 0.0 {
        return Pixels::new(picture.width, picture.height, 3, data);
    }
    let along = box_radius(radius, PASSES);
    for _ in 0..PASSES {
        box_blur_rows(&mut data, width, height, along);
    }
    let mut turned = transposed(&data, width, height);
    for _ in 0..PASSES {
        box_blur_rows(&mut turned, height, width, along);
    }
    Pixels::new(picture.width, picture.height, 3, transposed(&turned, height, width))
}

/// `canvas.pieces`: start..end cut into pieces no longer than `longest`, overlapping by
/// PIECE_OVERLAP, the last one ending at `end`.
fn pieces(start: i64, end: i64, longest: i64) -> Vec<(i64, i64)> {
    if end - start <= longest {
        return vec![(start, end)];
    }
    let mut made = Vec::new();
    let mut first = start;
    loop {
        let last = end.min(first + longest);
        made.push((first, last));
        if last >= end {
            return made;
        }
        first = (first + 1).max(last - PIECE_OVERLAP);
    }
}

/// `canvas.extended` of the picture and the cleaned sides: the larger canvas, its new margins
/// the picture's edge stretched out and blurred, black where the picture itself goes (the
/// engine puts it there), and the spots drawn one pass each.
pub fn extend(request: &Map<String, Value>, picture: &Pixels) -> Option<Value> {
    let sides = request.get("sides")?.as_object()?;
    let side = |name: &str| sides.get(name).and_then(Value::as_i64).filter(|value| (0..=1024).contains(value) && value % 8 == 0);
    let (left, right, top, bottom) = (side("left")?, side("right")?, side("top")?, side("bottom")?);
    let (iw, ih) = (i64::from(picture.width), i64::from(picture.height));
    let (width, height) = (iw + left + right, ih + top + bottom);
    let mut stretched = vec![0u8; (width * height * 3) as usize];
    for y in 0..height {
        let from_y = (y - top).clamp(0, ih - 1);
        for x in 0..width {
            let from_x = (x - left).clamp(0, iw - 1);
            let (to, from) = (((y * width + x) * 3) as usize, ((from_y * iw + from_x) * 3) as usize);
            stretched[to..to + 3].copy_from_slice(&picture.data[from..from + 3]);
        }
    }
    let mut canvas = gaussian_blur(&Pixels::new(width as u32, height as u32, 3, stretched), FILL_BLUR);
    for y in top..top + ih {
        let at = ((y * width + left) * 3) as usize;
        canvas.data[at..at + (iw * 3) as usize].fill(0);
    }
    let (x0, y0, x1, y1) = (left, top, left + iw, top + ih);
    let mut strips = Vec::new();
    if left > 0 {
        strips.push(((0, 0, x0 + OVERLAP, height), false));
    }
    if right > 0 {
        strips.push(((x1 - OVERLAP, 0, width, height), false));
    }
    if top > 0 {
        strips.push(((0, 0, width, y0 + OVERLAP), true));
    }
    if bottom > 0 {
        strips.push(((0, y1 - OVERLAP, width, height), true));
    }
    let longest = width.min(height);
    let mut spots = Vec::new();
    for ((a, b, c, d), along_x) in strips {
        let (start, end) = if along_x { (a, c) } else { (b, d) };
        for (first, last) in pieces(start, end, longest) {
            spots.push(if along_x { json!([first, b, last, d]) } else { json!([a, first, c, last]) });
        }
    }
    Some(json!({"width": iw, "height": ih, "canvas": data_url(&canvas), "spots": spots}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces_overlap_and_end_at_the_end() {
        assert_eq!(pieces(0, 100, 200), vec![(0, 100)]);
        assert_eq!(pieces(0, 1000, 400), vec![(0, 400), (272, 672), (544, 944), (816, 1000)]);
    }

    #[test]
    fn a_blur_of_one_colour_keeps_it() {
        let flat = Pixels::new(7, 5, 3, [10u8, 200, 77].repeat(35));
        assert_eq!(gaussian_blur(&flat, 48.0).data, flat.data);
    }
}
