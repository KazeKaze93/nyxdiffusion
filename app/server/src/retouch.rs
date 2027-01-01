//! Retouch, a tool of Fix: a picture mended by hand with no model, by frequency separation. The
//! picture is split in two: its tones (what is left when it is blurred by `detail`) and its
//! texture (the rest: pores, grain, hair, thin lines). Each brush changes one and leaves the other:
//!
//! - `spot`: a blemish goes. Its tones are filled in from round it, its texture is taken from a
//!   clean place near by that matches best.
//! - `tone`: patches of colour and shade are evened out, the texture stays on top of them. An
//!   edge between two tones is kept.
//! - `texture`: fine grain and roughness are smoothed, the tones and the strong lines stay.
//!
//! The spots are mended first, in the order painted, then the tones, then the texture.

use serde_json::{json, Map, Value};

use crate::clear;
use crate::cv::{self, Mat};
use crate::motion;
use crate::pictures::Pixels;
use crate::strokes::{self, Laid, Line};

pub const DETAIL: (f64, f64) = (1.0, 20.0);
pub const USUAL_DETAIL: f64 = 4.0;
pub const NO_DETAIL: &str = "The texture size is from 1 to 20.";
pub const NO_HOW: &str = "A stroke is a spot, tone or texture.";
pub const NO_STRENGTH: &str = "A stroke's strength is from 1 to 100.";
pub const NOTHING: &str = "Paint over what to retouch first.";
/// Texture weaker than the first goes whole, stronger than the second (a drawn line) stays.
const SOFT: (f32, f32) = (0.05, 0.16);
/// How far tones may differ and still be evened out as one, 0..1.
const ONE_TONE: f64 = 0.12;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    Spot,
    Tone,
    Texture,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stroke {
    pub how: How,
    /// 0..1.
    pub strength: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Retouch {
    pub strokes: Vec<(Line, Stroke)>,
    /// The size of what counts as texture, in thousandths of the long side.
    pub detail: f64,
}

pub fn clean(given: Option<&Value>) -> Result<Retouch, &'static str> {
    let empty = Map::new();
    let given = match given {
        None | Some(Value::Null) => &empty,
        Some(value) => value.as_object().ok_or(strokes::NO_LIST)?,
    };
    let strokes = strokes::clean(given.get("strokes"), |stroke| {
        let how = match stroke.get("how").and_then(Value::as_str) {
            Some("spot") => How::Spot,
            Some("tone") => How::Tone,
            Some("texture") => How::Texture,
            _ => return Err(NO_HOW),
        };
        let strength = match stroke.get("strength") {
            None | Some(Value::Null) => 100.0,
            Some(value) => value.as_f64().filter(|n| (1.0..=100.0).contains(n)).ok_or(NO_STRENGTH)?,
        };
        Ok(Stroke { how, strength: strength as f32 / 100.0 })
    })?;
    let detail = match given.get("detail") {
        None | Some(Value::Null) => USUAL_DETAIL,
        Some(value) => value.as_f64().filter(|n| (DETAIL.0..=DETAIL.1).contains(n)).ok_or(NO_DETAIL)?,
    };
    Ok(Retouch { strokes, detail })
}

impl Retouch {
    pub fn wire(&self) -> Value {
        let strokes: Vec<Value> = self
            .strokes
            .iter()
            .map(|(line, stroke)| {
                let mut made = line.wire();
                made.insert("how".into(), json!(match stroke.how { How::Spot => "spot", How::Tone => "tone", How::Texture => "texture" }));
                made.insert("strength".into(), json!((f64::from(stroke.strength) * 100.0).round()));
                Value::Object(made)
            })
            .collect();
        json!({"strokes": strokes, "detail": self.detail})
    }
}

/// How much of a brush is laid at `far` (shares of its radius): whole in the middle, none at the edge.
fn level(far: f32, soft: f32) -> f32 {
    let t = ((1.0 - far) / soft).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// The strokes of one kind together, 0..1: where they cross, the stronger.
fn mask(strokes: &[(Line, Stroke)], how: How, w: usize, h: usize) -> Option<Vec<f32>> {
    let mut out: Option<Vec<f32>> = None;
    for (line, stroke) in strokes.iter().filter(|(_, stroke)| stroke.how == how) {
        let map = out.get_or_insert_with(|| vec![0.0; w * h]);
        let spot = strokes::laid(line, w, h);
        for (at, far) in spot.far.iter().enumerate() {
            let slot = &mut map[(spot.y + at / spot.w) * w + spot.x + at % spot.w];
            *slot = slot.max(level(*far, 0.5) * stroke.strength);
        }
    }
    out
}

fn part(m: &Mat, x: usize, y: usize, w: usize, h: usize) -> Mat {
    let mut out = Mat::new(w, h, m.c);
    for row in 0..h {
        let from = ((y + row) * m.w + x) * m.c;
        out.data[row * w * m.c..(row + 1) * w * m.c].copy_from_slice(&m.data[from..from + w * m.c]);
    }
    out
}

/// The tones a spot is filled with: those at its rim, drawn over it as a skin is over a frame,
/// so they meet what is round it on every side. `known` is 0 in the spot, 1 round it.
fn tones(around: &Mat, known: &[f32], sigma: f64, radius: f32) -> Mat {
    let (w, h) = (around.w, around.h);
    // Blurred with the spot left out: nothing of the blemish is in the rim.
    let masked = Mat { w, h, c: 3, data: around.data.iter().enumerate().map(|(at, v)| v * known[at / 3]).collect() };
    let (sums, shares) = (cv::gaussian(&masked, sigma), cv::gaussian(&Mat { w, h, c: 1, data: known.to_vec() }, sigma));
    let mut out = motion::fill(around, known);
    for at in (0..w * h).filter(|at| known[*at] > 0.0) {
        for c in 0..3 {
            out.data[at * 3 + c] = sums.data[at * 3 + c] / shares.data[at].max(1e-6);
        }
    }
    let inside: Vec<usize> = (0..w * h).filter(|at| known[*at] == 0.0).collect();
    // Over-relaxed: about as many rounds as the spot is wide.
    let omega = 2.0 / (1.0 + (std::f32::consts::PI / (2.0 * radius + 2.0)).sin());
    for _ in 0..((radius * 3.0) as usize).clamp(20, 400) {
        for at in &inside {
            let (x, y) = (at % w, at / w);
            let beside = [(x > 0).then(|| at - 1), (x + 1 < w).then_some(at + 1), (y > 0).then(|| at - w), (y + 1 < h).then_some(at + w)];
            let count = beside.iter().flatten().count().max(1) as f32;
            for c in 0..3 {
                let mean = beside.iter().flatten().map(|near| out.data[near * 3 + c]).sum::<f32>() / count;
                let slot = &mut out.data[at * 3 + c];
                *slot += omega * (mean - *slot);
            }
        }
    }
    out
}

/// How strong the texture round a spot usually is: the middle one of its pixels.
fn usual_texture(texture: &Mat, known: &[f32]) -> f32 {
    let mut found: Vec<f32> = texture.data.chunks(3).zip(known).filter(|(_, known)| **known > 0.0).map(|(own, _)| own.iter().fold(0.0f32, |most, v| most.max(v.abs()))).collect();
    if found.is_empty() {
        return 0.0;
    }
    let middle = found.len() / 2;
    *found.select_nth_unstable_by(middle, f32::total_cmp).1
}

/// How much more a texture stronger than the usual one (a hair, a glint) counts against a place
/// than tones that are as far off.
const STRANGE: f32 = 8.0;

/// Where the texture for a spot comes from: the shift to the place near by whose tones are the
/// nearest to those the spot is filled with and that has no lines of its own, or None where no
/// place fits in the picture.
#[allow(clippy::too_many_arguments)]
fn source(low: &Mat, high: &Mat, filled: &Mat, spot: &Laid, left: usize, top: usize, radius: f32, usual: f32) -> Option<(i64, i64)> {
    let inside: Vec<(usize, usize, usize)> = (0..spot.far.len())
        .filter(|at| spot.far[*at] < 1.0)
        .map(|at| {
            let (x, y) = (spot.x + at % spot.w, spot.y + at / spot.w);
            (x, y, (y - top) * filled.w + x - left)
        })
        .collect();
    // A few hundred points say enough of a large spot.
    let every = (inside.len() / 400).max(1);
    let mut best: Option<(f32, (i64, i64))> = None;
    for reach in [2.3f32, 3.2, 4.5, 6.5] {
        for turn in 0..16 {
            let angle = turn as f32 * std::f32::consts::TAU / 16.0;
            let (dx, dy) = ((angle.cos() * reach * radius).round() as i64, (angle.sin() * reach * radius).round() as i64);
            let fits = spot.x as i64 + dx >= 0 && spot.y as i64 + dy >= 0 && (spot.x + spot.w) as i64 + dx <= low.w as i64 && (spot.y + spot.h) as i64 + dy <= low.h as i64;
            if !fits {
                continue;
            }
            // Not from under the spot itself: a long stroke moved along its own line.
            let own = |x: i64, y: i64| {
                let (x, y) = (x - spot.x as i64, y - spot.y as i64);
                x >= 0 && y >= 0 && x < spot.w as i64 && y < spot.h as i64 && spot.far[y as usize * spot.w + x as usize] < 1.0
            };
            let (mut sum, mut count) = (0.0f32, 0.0f32);
            for (x, y, at) in inside.iter().step_by(every) {
                let (sx, sy) = (*x as i64 + dx, *y as i64 + dy);
                if own(sx, sy) {
                    sum += 1.0;
                } else {
                    let from = (sy as usize * low.w + sx as usize) * 3;
                    sum += (0..3).map(|c| (low.data[from + c] - filled.data[at * 3 + c]).powi(2)).sum::<f32>();
                    sum += STRANGE * (0..3).map(|c| (high.data[from + c].abs() - 2.0 * usual).max(0.0).powi(2)).sum::<f32>();
                }
                count += 1.0;
            }
            // The nearer of two alike.
            let cost = sum / count.max(1.0) + reach * 1e-5;
            if best.is_none_or(|(least, _)| cost < least) {
                best = Some((cost, (dx, dy)));
            }
        }
    }
    best.map(|(_, shift)| shift)
}

/// A picture cut out (`alpha`) retouched: nothing of what lies under its clear parts comes into what is seen.
pub fn cut_out(picture: &Pixels, alpha: Option<&[u8]>, asked: &Retouch) -> Pixels {
    clear::put_back(apply(&clear::filled(picture, alpha), asked), picture, alpha)
}

/// The picture retouched; no strokes: as it was.
pub fn apply(picture: &Pixels, asked: &Retouch) -> Pixels {
    if asked.strokes.is_empty() {
        return picture.clone();
    }
    let (w, h) = (picture.width as usize, picture.height as usize);
    let long = w.max(h) as f32;
    let sigma = (asked.detail / 1000.0 * f64::from(long)).max(0.6);
    let image = Mat { w, h, c: 3, data: picture.data.iter().map(|v| f32::from(*v) / 255.0).collect() };
    let mut low = cv::gaussian(&image, sigma);
    let mut high = Mat { w, h, c: 3, data: image.data.iter().zip(&low.data).map(|(own, low)| own - low).collect() };

    for (line, stroke) in asked.strokes.iter().filter(|(_, stroke)| stroke.how == How::Spot) {
        let spot = strokes::laid(line, w, h);
        let radius = (line.size * long).max(1.0);
        // The tones round the spot: far enough out that the blurred blemish is not among them.
        let room = (radius + 6.0 * sigma as f32).ceil() as usize + 2;
        let (left, top) = (spot.x.saturating_sub(room), spot.y.saturating_sub(room));
        let (right, bottom) = ((spot.x + spot.w + room).min(w), (spot.y + spot.h + room).min(h));
        // The tones are read again from the picture with the spot left out, so its colour does
        // not come back from the blur's rim.
        let mut around = part(&low, left, top, right - left, bottom - top);
        let texture = part(&high, left, top, right - left, bottom - top);
        around.data.iter_mut().zip(&texture.data).for_each(|(tone, texture)| *tone += texture);
        let mut known = vec![1.0f32; around.w * around.h];
        for (at, far) in spot.far.iter().enumerate() {
            if *far < 1.0 {
                known[(spot.y - top + at / spot.w) * around.w + spot.x - left + at % spot.w] = 0.0;
            }
        }
        let filled = tones(&around, &known, sigma, radius);
        let usual = usual_texture(&texture, &known);
        let shift = source(&low, &high, &filled, &spot, left, top, radius, usual);
        // A hair or a glint that is in the place taken from all the same does not come along.
        let most = (4.0 * usual).max(0.01);
        let taken = high.clone();
        for (at, far) in spot.far.iter().enumerate() {
            let share = level(*far, 0.35) * stroke.strength;
            if share <= 0.0 {
                continue;
            }
            let (x, y) = (spot.x + at % spot.w, spot.y + at / spot.w);
            let (to, from) = ((y * w + x) * 3, ((y - top) * filled.w + x - left) * 3);
            for c in 0..3 {
                let texture = shift.map_or(0.0, |(dx, dy)| taken.data[((y as i64 + dy) as usize * w + (x as i64 + dx) as usize) * 3 + c].clamp(-most, most));
                low.data[to + c] += (filled.data[from + c] - low.data[to + c]) * share;
                high.data[to + c] += (texture - high.data[to + c]) * share;
            }
        }
    }

    if let Some(mask) = mask(&asked.strokes, How::Tone, w, h) {
        // The tones are smooth already: a small copy holds them, evened out there with the
        // edges between two tones kept; what changed is stretched back.
        let step = (sigma * 1.5).max(1.0);
        let small_side = |n: usize| ((n as f64 / step).round() as usize).max(1);
        let small = cv::resize_area(&low, small_side(w), small_side(h));
        let even = cv::bilateral(&small, ONE_TONE, 5.0);
        let changed = Mat { data: even.data.iter().zip(&small.data).map(|(even, own)| even - own).collect(), ..small };
        let changed = cv::resize_linear(&changed, w, h);
        for (at, value) in low.data.iter_mut().enumerate() {
            *value += changed.data[at] * mask[at / 3];
        }
    }
    if let Some(mask) = mask(&asked.strokes, How::Texture, w, h) {
        for (at, share) in mask.iter().enumerate().filter(|(_, share)| **share > 0.0) {
            let texture = &mut high.data[at * 3..at * 3 + 3];
            let strong = texture.iter().fold(0.0f32, |most, v| most.max(v.abs()));
            let kept = ((strong - SOFT.0) / (SOFT.1 - SOFT.0)).clamp(0.0, 1.0);
            texture.iter_mut().for_each(|v| *v *= 1.0 - share * (1.0 - kept));
        }
    }
    let data = low.data.iter().zip(&high.data).map(|(low, high)| ((low + high) * 255.0).round().clamp(0.0, 255.0) as u8).collect();
    Pixels::new(picture.width, picture.height, 3, data)
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 160;
    const H: usize = 120;

    /// Skin of one tone with an even weave of ±6 levels, changed by `more`.
    fn skin(more: impl Fn(usize, usize) -> [i32; 3]) -> Pixels {
        let mut data = Vec::new();
        for y in 0..H {
            for x in 0..W {
                let weave = if (x + y) % 2 == 0 { 6 } else { -6 };
                let extra = more(x, y);
                data.extend([200, 160, 140].iter().zip(extra).map(|(tone, extra)| (tone + weave + extra).clamp(0, 255) as u8));
            }
        }
        Pixels::new(W as u32, H as u32, 3, data)
    }

    fn painted(how: How, points: &[[f32; 2]], radius: f32, strength: f32) -> (Line, Stroke) {
        (Line { points: points.iter().map(|[x, y]| [x / W as f32, y / H as f32]).collect(), size: radius / W as f32 }, Stroke { how, strength })
    }

    fn asked(strokes: Vec<(Line, Stroke)>) -> Retouch {
        Retouch { strokes, detail: 12.0 }
    }

    /// The mean of a square of 8 pixels, and how far its pixels are from it.
    fn square(picture: &Pixels, x: usize, y: usize) -> (f64, f64) {
        let values: Vec<f64> = (y..y + 8).flat_map(|y| (x..x + 8).map(move |x| (y * W + x) * 3)).map(|at| f64::from(picture.data[at])).collect();
        let mean = values.iter().sum::<f64>() / values.len() as f64;
        (mean, (values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / values.len() as f64).sqrt())
    }

    #[test]
    fn the_settings_are_cleaned() {
        assert_eq!(clean(None), Ok(Retouch { strokes: vec![], detail: 4.0 }));
        let sent = json!({"strokes": [{"points": [[0.5, 0.5]], "size": 0.02, "how": "tone", "strength": 40.0}, {"points": [[0.5, 0.5]], "size": 0.02, "how": "spot", "strength": 100.0}, {"points": [[0.5, 0.5]], "size": 0.02, "how": "texture", "strength": 1.0}], "detail": 20.0});
        assert_eq!(clean(Some(&sent)).unwrap().wire(), sent);
        let one = |more: Value| {
            let mut stroke = json!({"points": [[0, 0]], "size": 0.02, "how": "spot"});
            stroke.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            clean(Some(&json!({"strokes": [stroke]}))).map(|made| made.strokes[0].1.strength)
        };
        assert_eq!(one(json!({})), Ok(1.0));
        assert_eq!(one(json!({"how": "heal"})), Err(NO_HOW));
        for wrong in [json!(0), json!(101), json!("50")] {
            assert_eq!(one(json!({"strength": wrong})), Err(NO_STRENGTH));
        }
        for wrong in [json!(0.5), json!(21), json!(true)] {
            assert_eq!(clean(Some(&json!({"detail": wrong}))), Err(NO_DETAIL));
        }
        assert_eq!(clean(Some(&json!(3))), Err(strokes::NO_LIST));
    }

    #[test]
    fn a_spot_goes_and_the_weave_is_there_instead() {
        let mole = |x: usize, y: usize| if (x as f32 - 80.0).hypot(y as f32 - 60.0) < 7.0 { [-110, -100, -90] } else { [0; 3] };
        let picture = skin(mole);
        assert!(square(&picture, 76, 56).0 < 100.0);
        let made = apply(&picture, &asked(vec![painted(How::Spot, &[[80.0, 60.0]], 13.0, 1.0)]));
        let (mean, rough) = square(&made, 76, 56);
        assert!((mean - 200.0).abs() < 3.0, "the tone of the skin: {mean}");
        assert!((rough - 6.0).abs() < 1.5, "and its weave: {rough}");
        // Outside the brush nothing changes.
        let same = |x: usize, y: usize| made.data[(y * W + x) * 3..(y * W + x) * 3 + 3] == picture.data[(y * W + x) * 3..(y * W + x) * 3 + 3];
        assert!((0..H).all(|y| (0..W).all(|x| (x as f32 + 0.5 - 80.0).hypot(y as f32 + 0.5 - 60.0) < 13.0 || same(x, y))));
        // Half as strong: half way.
        let half = square(&apply(&picture, &asked(vec![painted(How::Spot, &[[80.0, 60.0]], 13.0, 0.5)])), 76, 56).0;
        assert!((half - 145.0).abs() < 8.0, "{half}");
    }

    #[test]
    fn a_spot_takes_no_hairs_with_it_and_meets_the_shade_round_it() {
        // Hairs above and under the mole, the skin darker to the right by a level a pixel.
        let shade = |x: usize| -(x as i32 - 80);
        let picture = skin(|x, y| if (x as f32 - 80.0).hypot(y as f32 - 60.0) < 7.0 { [-110; 3] } else if x % 9 == 0 && !(38..=82).contains(&y) { [-90; 3] } else { [shade(x); 3] });
        let made = apply(&picture, &asked(vec![painted(How::Spot, &[[80.0, 60.0]], 13.0, 1.0)]));
        for (x, y) in (70..90).flat_map(|x| (52..68).map(move |y| (x, y))).filter(|(x, y)| (*x as f32 - 80.0).hypot(*y as f32 - 60.0) < 12.0) {
            let (own, wanted) = (i32::from(made.data[(y * W + x) * 3]), 200 + shade(x));
            assert!((own - wanted).abs() <= 16, "{x} {y}: {own}, not {wanted}");
        }
        // The shade runs through it as if nothing had been there, on both sides.
        for x in [69, 84] {
            let (mean, wanted) = (square(&made, x, 56).0, 200.0 - (x as f64 + 3.5 - 80.0));
            assert!((mean - wanted).abs() < 1.5, "{x}: {mean}, not {wanted}");
        }
        // Hairs wherever it could take from: they stay where they are.
        let picture = skin(|x, y| if (x as f32 - 80.0).hypot(y as f32 - 60.0) < 13.0 { [0; 3] } else if x % 9 == 0 { [-90; 3] } else { [0; 3] });
        let made = apply(&picture, &asked(vec![painted(How::Spot, &[[80.0, 60.0]], 9.0, 1.0)]));
        let darkest = (74..86).flat_map(|x| (56..64).map(move |y| (y * W + x) * 3)).map(|at| made.data[at]).min();
        assert!(darkest > Some(150), "{darkest:?}");
    }

    #[test]
    fn a_spot_by_the_edge_and_one_as_large_as_the_picture() {
        let picture = skin(|x, y| if x < 6 && y < 6 { [-110; 3] } else { [0; 3] });
        let made = apply(&picture, &asked(vec![painted(How::Spot, &[[0.0, 0.0]], 14.0, 1.0)]));
        assert!((f64::from(made.data[0]) - 200.0).abs() < 14.0, "{}", made.data[0]);
        // Nothing left to take from: no panic, the size kept.
        let all = apply(&picture, &asked(vec![painted(How::Spot, &[[0.0, 0.0], [160.0, 120.0]], 80.0, 1.0)]));
        assert_eq!((all.width, all.height, all.data.len()), (160, 120, picture.data.len()));
    }

    #[test]
    fn tones_are_evened_out_under_the_weave_and_an_edge_stays() {
        // A reddish patch of 18 levels, and a dark half at the right.
        let picture = skin(|x, y| if x >= 110 { [-120, -110, -100] } else if (x as f32 - 50.0).hypot(y as f32 - 60.0) < 9.0 { [18, 0, 0] } else { [0; 3] });
        let made = apply(&picture, &asked(vec![painted(How::Tone, &[[20.0, 60.0], [130.0, 60.0]], 30.0, 1.0)]));
        let (before, after) = (square(&picture, 46, 56), square(&made, 46, 56));
        assert!((before.0 - 218.0).abs() < 1.0 && after.0 < 210.0, "{before:?} {after:?}");
        assert!((after.1 - 6.0).abs() < 1.5, "the weave stays: {}", after.1);
        assert!((square(&made, 96, 56).0 - 200.0).abs() < 4.0 && (square(&made, 118, 56).0 - 80.0).abs() < 4.0, "the edge stays");
    }

    #[test]
    fn texture_is_smoothed_and_a_drawn_line_stays() {
        let picture = skin(|x, _| if (79..81).contains(&x) { [-180, -150, -130] } else { [0; 3] });
        let made = apply(&picture, &asked(vec![painted(How::Texture, &[[40.0, 60.0], [120.0, 60.0]], 30.0, 1.0)]));
        let (mean, rough) = square(&made, 50, 56);
        assert!((mean - 200.0).abs() < 1.5 && rough < 1.5, "{mean} {rough}");
        assert!(made.data[(60 * W + 79) * 3] < 45, "the line: {}", made.data[(60 * W + 79) * 3]);
        assert!((square(&made, 50, 4).1 - 6.0).abs() < 0.1, "not painted, not smoothed");
    }

    #[test]
    fn no_strokes_no_change() {
        let picture = skin(|_, _| [0; 3]);
        assert_eq!(apply(&picture, &asked(vec![])), picture);
    }
}
