//! Adjust's pictures (nyxdiffusion/adjust.py: `apply`, `render`, `cleaned`, `auto_levels`,
//! `neutral_at`, `colour_stats`): a checked stack (adjust.rs) put on a picture.
//!
//! Every step works on float32 RGB in sRGB gamma space, 0..1, and does not clip; `render`
//! clips once at the end and dithers to 8 bits from the picture's seed, with numpy's own
//! random numbers (nprandom.rs). Arithmetic is float32 where numpy's is, float64 where numpy
//! widens; OpenCV's operations come from cv.rs. tests/test_adjust_pixels_rust.py holds every
//! step to the engine within a level.

use std::sync::Arc;

use serde_json::{json, Map, Value};

use crate::cv::{self, Mat};
use crate::luts::Luts;
use crate::nprandom::Rng;
use crate::pictures::Pixels;

const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];
const WB_TEMPERATURE: f64 = 0.22;
const WB_TINT: f64 = 0.16;
const SPLIT_STRENGTH: f64 = 0.3;
const GRAIN_STRENGTH: f64 = 0.12;
const HSL_CENTRES: [(&str, f32); 8] =
    [("red", 0.0), ("orange", 30.0), ("yellow", 60.0), ("green", 120.0), ("aqua", 180.0), ("blue", 220.0), ("purple", 270.0), ("magenta", 310.0)];
const TABLE_SIZE: usize = 4096;
pub const CLEAN_END: i64 = 20;
const PARTS_SLOT: i64 = 60;
const DENOISE_RANGE: f64 = 40.0;
const JPEG_FOUND: f64 = 1.10;
const HAZE_ADD: f64 = 0.5;
const HAZE_SAMPLE: f64 = 256.0;
const MATCH_SPREAD: f32 = 0.5;
const FINE_LO: f64 = 1.5;
const FINE_HI: f64 = 6.0;
const FINE_HOLD: f32 = 0.03;
const ABERRATION_SHIFT: f64 = 0.005;
const DITHER_SALT: u64 = 0x5D17;
/// Halftone: how many ink covers the spot's thresholds are measured for.
const HALFTONE_TABLE: usize = 1024;
/// Depth of field: the widest blur, a share of the short side; how many disc sizes are blended;
/// how far in depth (0..1) beyond the sharp zone the blur takes to reach its widest.
const DOF_REACH: f64 = 0.03;
const DOF_LAYERS: usize = 6;
const DOF_RAMP: f32 = 0.35;
/// The disc's radius above which it is drawn on a smaller copy, in pixels.
const DISC_SMALL: f32 = 8.0;
pub const NO_DEPTH: &str = "The depth of this picture is not worked out: there is no depth reader on this computer. Use a gradient instead.";
const LEVELS_NEUTRAL: [(&str, f64); 5] = [("black", 0.0), ("gamma", 1.0), ("white", 255.0), ("out_black", 0.0), ("out_white", 255.0)];

/// The slot of the steps of add-ons: after every step of Adjust's own, before the dither.
pub const ADDED_SLOT: i64 = 90;
/// Said when a stack has steps of add-ons and no engine runs them.
pub const ADDED_NEED_ENGINE: &str = "Steps of add-ons are run by the engine, and it is not running now.";

/// The slot of each step (`register` in adjust.py): the order they are applied in.
pub fn slot(op: &str) -> i64 {
    match op {
        "denoise" => 10,
        "jpeg" => 11,
        "white_balance" => 20,
        "levels" => 30,
        "haze" => 31,
        "curve" => 32,
        "hsl" => 40,
        "saturation" => 41,
        "split_toning" => 42,
        "lut" => 43,
        "colour_match" => 44,
        "gradient_map" => 45,
        "clarity" => 50,
        "sharpen" => 51,
        "fine_detail" => 52,
        "depth_of_field" => 61,
        "bloom" => 70,
        "glow" => 71,
        "vignette" => 72,
        "line_art" => 74,
        "halftone" => 75,
        "aberration" => 80,
        "grain" => 81,
        op if op.starts_with(crate::adjust::ADDED_PREFIX) => ADDED_SLOT,
        _ => 1000,
    }
}

fn number(value: &Value, key: &str) -> f64 {
    value.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn object(value: &Value, key: &str) -> Map<String, Value> {
    value.get(key).and_then(Value::as_object).cloned().unwrap_or_default()
}

/// `_straight`: a curve whose points all lie on the diagonal.
fn straight(points: &Value) -> bool {
    points.as_array().is_some_and(|points| points.iter().all(|point| {
        let (x, y) = (point[0].as_f64().unwrap_or(0.0), point[1].as_f64().unwrap_or(0.0));
        (x - y).abs() < 1e-6
    }))
}

fn level_neutral(level: &Value) -> bool {
    LEVELS_NEUTRAL.iter().all(|(key, value)| level.get(*key).and_then(Value::as_f64) == Some(*value))
        && level.as_object().is_some_and(|level| level.len() == LEVELS_NEUTRAL.len())
}

/// `step_neutral`: whether a checked step changes nothing.
pub fn step_neutral(step: &Value) -> bool {
    let zero = |key: &str| number(step, key) == 0.0;
    match step.get("op").and_then(Value::as_str).unwrap_or_default() {
        op if op.starts_with(crate::adjust::ADDED_PREFIX) => crate::adjust::added(op).is_none_or(|added| added.neutral(step)),
        "denoise" => zero("luminance") && zero("colour"),
        "white_balance" => zero("temperature") && zero("tint"),
        "levels" => object(step, "channels").values().all(level_neutral),
        "curve" => object(step, "channels").values().all(straight),
        "hsl" => object(step, "ranges").values().all(|values| values.as_object().is_none_or(|values| values.values().all(|v| v.as_f64() == Some(0.0)))),
        "saturation" => zero("saturation") && zero("vibrance"),
        "split_toning" => number(&step["shadows"], "amount") == 0.0 && number(&step["highlights"], "amount") == 0.0,
        "colour_match" => zero("amount") && zero("tone"),
        "lut" => step.get("lut").and_then(Value::as_str).unwrap_or_default().is_empty() || zero("strength"),
        "glow" => zero("strength"),
        _ => zero("amount"),
    }
}

fn part_neutral(part: &Value) -> bool {
    object(part, "adjust").values().all(|value| value.as_f64() == Some(0.0))
}

fn on(value: &Value) -> bool {
    value.get("on").and_then(Value::as_bool).unwrap_or(true)
}

fn steps(stack: &Value) -> Vec<Value> {
    stack.get("steps").and_then(Value::as_array).cloned().unwrap_or_default()
}

/// `changes_nothing`: whether a checked stack leaves every picture as it is.
pub fn changes_nothing(stack: &Value) -> bool {
    steps(stack).iter().all(|step| !on(step) || step_neutral(step))
        && stack.get("parts").and_then(Value::as_array).is_none_or(|parts| parts.iter().all(|part| !on(part) || part_neutral(part)))
}

/// `_missing`.
fn missing(step: &Value) -> String {
    match step.get("name").and_then(Value::as_str).filter(|name| !name.is_empty()) {
        Some(name) => format!("The LUT “{name}” is not here: take its .cube file in again, or turn it off."),
        None => "The LUT is not here: take its .cube file in again, or turn it off.".into(),
    }
}

/// `lut_missing`: the sentence for the first LUT step that is on, changes something and whose
/// LUT is not here.
pub fn lut_missing(stack: &Value, luts: &Luts) -> Option<String> {
    steps(stack).iter()
        .find(|step| step["op"] == "lut" && on(step) && !step_neutral(step) && luts.find(step["lut"].as_str().unwrap_or_default()).is_none())
        .map(missing)
}

/// What an operation may need besides its settings (`context`); `depth` the picture's depth
/// map (near bright, 0..1, of any size), when it has one.
#[derive(Clone, Debug)]
pub struct Ctx {
    pub seed: u64,
    pub full: (usize, usize),
    pub scale: f64,
    pub depth: Option<Arc<Mat>>,
}

/// `context(seed, full_size, size)`: a seed that is not a whole number 0 ≤ seed < 2⁶³ is 0.
pub fn context(seed: Option<&Value>, full: (usize, usize), size: (usize, usize)) -> Ctx {
    let seed = seed.and_then(|seed| if seed.is_i64() || seed.is_u64() { seed.as_u64() } else { None }).filter(|seed| *seed < 1 << 63).unwrap_or(0);
    Ctx { seed, full, scale: size.0.max(size.1) as f64 / full.0.max(full.1).max(1) as f64, depth: None }
}

// ------------------------------------------------------------ shared pieces

fn luma(image: &Mat) -> Mat {
    Mat { w: image.w, h: image.h, c: 1, data: image.data.as_chunks::<3>().0.iter().map(|p| p[0] * LUMA[0] + p[1] * LUMA[1] + p[2] * LUMA[2]).collect() }
}

fn shorter(image: &Mat) -> usize {
    image.w.min(image.h)
}

fn map(m: &Mat, f: impl Fn(f32) -> f32) -> Mat {
    Mat { w: m.w, h: m.h, c: m.c, data: m.data.iter().map(|v| f(*v)).collect() }
}

fn zip(a: &Mat, b: &Mat, f: impl Fn(f32, f32) -> f32) -> Mat {
    Mat { w: a.w, h: a.h, c: a.c, data: a.data.iter().zip(&b.data).map(|(x, y)| f(*x, *y)).collect() }
}

/// A picture with a plane of the same size taking part per pixel: f(pixel value, plane value).
fn with_plane(image: &Mat, plane: &Mat, f: impl Fn(f32, f32) -> f32) -> Mat {
    let c = image.c;
    Mat { w: image.w, h: image.h, c, data: image.data.iter().enumerate().map(|(i, v)| f(*v, plane.data[i / c])).collect() }
}

/// `_blur`: a wide blur is worked out on a smaller copy and enlarged again.
fn blur(m: &Mat, sigma: f64) -> Mat {
    if sigma <= 0.05 {
        return m.clone();
    }
    if sigma > 6.0 {
        let step = 8.min((sigma / 3.0) as usize);
        let small = cv::resize_area(m, (m.w / step).max(1), (m.h / step).max(1));
        let small = cv::gaussian(&small, sigma / step as f64);
        return cv::resize_linear(&small, m.w, m.h);
    }
    cv::gaussian(m, sigma)
}

fn smoothstep(low: f32, high: f32, value: f32) -> f32 {
    if high <= low {
        return if value >= high { 1.0 } else { 0.0 };
    }
    let t = ((value - low) / (high - low)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// `_relight`: luma moved from before to after, the colour kept.
fn relight(image: &Mat, before: &Mat, after: &Mat) -> Mat {
    let eps = 1e-3f32;
    let ratio = zip(after, before, |a, b| (a + eps) / (b + eps));
    with_plane(image, &ratio, |v, r| v * r)
}

/// numpy's `%` of floats: the sign of the divisor.
fn remainder(a: f32, b: f32) -> f32 {
    let r = a % b;
    if r != 0.0 && (r < 0.0) != (b < 0.0) { r + b } else { r }
}

/// `_table(function)`: a change of 0..1 as TABLE_SIZE values, worked out in double.
fn table(function: impl Fn(f64) -> f64) -> Vec<f32> {
    (0..TABLE_SIZE).map(|i| function(if i == TABLE_SIZE - 1 { 1.0 } else { i as f64 * (1.0 / (TABLE_SIZE - 1) as f64) }) as f32).collect()
}

fn look_up_index(value: f32) -> usize {
    (value.clamp(0.0, 1.0) * (TABLE_SIZE - 1) as f32 + 0.5) as usize
}

/// `hue_colour`: the pure colour of a hue in degrees.
fn hue_colour(hue: f32) -> [f32; 3] {
    let (r, g, b) = cv::hsv_to_rgb(remainder(hue, 360.0), 1.0, 1.0);
    [r, g, b]
}

fn wb_gains(temperature: f64, tint: f64) -> [f32; 3] {
    let warm = temperature / 100.0 * WB_TEMPERATURE;
    let green = tint / 100.0 * WB_TINT;
    let gains = [(1.0 + warm) as f32, (1.0 - green) as f32, (1.0 - warm) as f32];
    let dot = gains[0] * LUMA[0] + gains[1] * LUMA[1] + gains[2] * LUMA[2];
    gains.map(|g| g / dot)
}

fn times_gains(image: &Mat, gains: [f32; 3]) -> Mat {
    Mat { w: image.w, h: image.h, c: 3, data: image.data.iter().enumerate().map(|(i, v)| v * gains[i % 3]).collect() }
}

// ------------------------------------------------------------ cleaning (10, 11)

fn denoise(image: &Mat, step: &Value) -> Mat {
    let mut ycc = image.clone();
    for p in ycc.data.as_chunks_mut::<3>().0.iter_mut() {
        let (y, cr, cb) = cv::rgb_to_ycrcb(p[0], p[1], p[2]);
        p.copy_from_slice(&[y, cr, cb]);
    }
    for (channels, share, reach) in [(&[0usize][..], number(step, "luminance"), 1.5), (&[1, 2][..], number(step, "colour"), 3.0)] {
        if share != 0.0 {
            for &k in channels {
                let plane = cv::bilateral(&ycc.channel(k), share / 100.0 * DENOISE_RANGE / 255.0, reach);
                ycc.set_channel(k, &plane);
            }
        }
    }
    for p in ycc.data.as_chunks_mut::<3>().0.iter_mut() {
        let (r, g, b) = cv::ycrcb_to_rgb(p[0], p[1], p[2]);
        p.copy_from_slice(&[r, g, b]);
    }
    ycc
}

/// `jpeg_grid`: the column and row phase after which JPEG's 8 × 8 blocks end, or None.
pub fn jpeg_grid(image: &Mat) -> Option<(usize, usize)> {
    let level = luma(image);
    let (w, h) = (level.w, level.h);
    let mut found = Vec::new();
    for across in [true, false] {
        let (count, others) = if across { (w.saturating_sub(1), h) } else { (h.saturating_sub(1), w) };
        if count < 16 {
            return None;
        }
        let steps: Vec<f64> = (0..count).map(|i| {
            let mut sum = 0.0f32;
            for o in 0..others {
                let (a, b) = if across { (level.data[o * w + i], level.data[o * w + i + 1]) } else { (level.data[i * w + o], level.data[(i + 1) * w + o]) };
                sum += (b - a).abs();
            }
            (sum / others as f32) as f64
        }).collect();
        let strength: Vec<f64> = (0..8).map(|phase| {
            let picked: Vec<f64> = steps.iter().skip(phase).step_by(8).copied().collect();
            picked.iter().sum::<f64>() / picked.len() as f64
        }).collect();
        let mut sorted = strength.clone();
        sorted.sort_by(|a, b| b.total_cmp(a));
        if sorted[0] < JPEG_FOUND * sorted[1].max(1e-6) {
            return None;
        }
        found.push(strength.iter().enumerate().fold(0, |best, (i, v)| if *v > strength[best] { i } else { best }));
    }
    Some((found[0], found[1]))
}

fn deblock(image: &Mat, threshold: f32, phases: (usize, usize)) -> Mat {
    let mut out = image.clone();
    let (w, h) = (out.w, out.h);
    for (across, phase) in [(true, phases.0), (false, phases.1)] {
        let size = if across { w } else { h };
        let lines = if across { h } else { w };
        let edges: Vec<usize> = (phase..size.saturating_sub(2)).step_by(8).filter(|e| *e >= 1).collect();
        if edges.is_empty() {
            continue;
        }
        let index = |line: usize, at: usize, k: usize| if across { (line * w + at) * 3 + k } else { (at * w + line) * 3 + k };
        for line in 0..lines {
            for &edge in &edges {
                for k in 0..3 {
                    let read = |shift: isize| out.data[index(line, (edge as isize + shift) as usize, k)];
                    let (before, a0, a1, after) = (read(-1), read(0), read(1), read(2));
                    let step = a1 - a0;
                    let block = step.abs() < threshold && (a0 - before).abs() < threshold / 2.0 && (after - a1).abs() < threshold / 2.0;
                    let step = if block { step } else { 0.0 };
                    for (shift, weight) in [(-1isize, 0.125f32), (0, 0.375), (1, -0.375), (2, -0.125)] {
                        let at = index(line, (edge as isize + shift) as usize, k);
                        out.data[at] += step * weight;
                    }
                }
            }
        }
    }
    out
}

fn jpeg(image: &Mat, step: &Value) -> Mat {
    let amount = number(step, "amount");
    let out = match jpeg_grid(image) {
        Some(grid) => deblock(image, ((4.0 + 0.25 * amount) / 255.0) as f32, grid),
        None => image.clone(),
    };
    cv::bilateral(&out, 0.12 * amount / 255.0, 3.0)
}

// ------------------------------------------------------------ tone (20..32)

fn level_of(x: f64, level: &Value) -> f64 {
    let (low, high) = (number(level, "black") / 255.0, number(level, "white") / 255.0);
    let mut x = ((x - low) / (high - low)).clamp(0.0, 1.0);
    let gamma = number(level, "gamma");
    if gamma != 1.0 {
        x = x.powf(1.0 / gamma);
    }
    number(level, "out_black") / 255.0 + x * ((number(level, "out_white") - number(level, "out_black")) / 255.0)
}

type Change<'a> = Box<dyn Fn(f64) -> f64 + 'a>;

/// `_per_channel`: pointwise changes of "all" and then of each channel's own.
fn per_channel(image: &Mat, changes: &std::collections::HashMap<String, Change>) -> Mat {
    let mut out = image.clone();
    for (k, name) in ["r", "g", "b"].iter().enumerate() {
        let every = changes.get("all");
        let own = changes.get(*name);
        let made = match (every, own) {
            (None, None) => continue,
            (Some(first), Some(then)) => table(|x| then(first(x).clamp(0.0, 1.0))),
            (Some(one), None) | (None, Some(one)) => table(one),
        };
        for p in out.data.as_chunks_mut::<3>().0.iter_mut() {
            p[k] = made[look_up_index(p[k])];
        }
    }
    out
}

fn levels(image: &Mat, step: &Value) -> Mat {
    let channels = object(step, "channels");
    let mut changes: std::collections::HashMap<String, Change> = std::collections::HashMap::new();
    for (name, level) in &channels {
        if !level_neutral(level) {
            changes.insert(name.clone(), Box::new(move |x| level_of(x, level)));
        }
    }
    per_channel(image, &changes)
}

/// `_small`: the copy the mist is read on.
fn small(image: &Mat) -> Mat {
    let share = HAZE_SAMPLE / image.h.max(image.w) as f64;
    if share >= 1.0 {
        return image.clone();
    }
    cv::resize_area(image, ((image.w as f64 * share) as usize).max(1), ((image.h as f64 * share) as usize).max(1))
}

/// `mist_colour`.
pub fn mist_colour(image: &Mat) -> [f32; 3] {
    let small = small(image);
    let darkest = Mat { w: small.w, h: small.h, c: 1, data: small.data.as_chunks::<3>().0.iter().map(|p| p[0].min(p[1]).min(p[2])).collect() };
    let dark = cv::erode7(&darkest);
    let count = (dark.data.len() / 1000).max(1);
    let mut order: Vec<usize> = (0..dark.data.len()).collect();
    order.sort_by(|a, b| dark.data[*b].total_cmp(&dark.data[*a]));
    let mut sum = [0.0f32; 3];
    for &at in &order[..count] {
        for k in 0..3 {
            sum[k] += small.data[at * 3 + k];
        }
    }
    sum.map(|s| (s / count as f32).clamp(0.05, 1.0))
}

/// numpy's `percentile(values, q)`, linear.
fn percentile(values: &mut [f32], q: f64) -> f64 {
    values.sort_by(|a, b| a.total_cmp(b));
    let index = q / 100.0 * (values.len() - 1) as f64;
    let below = index.floor();
    let t = index - below;
    let (a, b) = (values[below as usize] as f64, values[(below as usize + 1).min(values.len() - 1)] as f64);
    let diff = b - a;
    if t >= 0.5 { b - diff * (1.0 - t) } else { a + diff * t }
}

/// `veil`: how much mist lies over the picture's darkest parts.
fn veil(image: &Mat, mist: [f32; 3]) -> f64 {
    let small = small(image);
    let mut dark: Vec<f32> = small.data.as_chunks::<3>().0.iter().map(|p| (p[0] / mist[0]).min(p[1] / mist[1]).min(p[2] / mist[2])).collect();
    percentile(&mut dark, 0.5).clamp(0.0, 0.95)
}

fn haze(image: &Mat, step: &Value) -> Mat {
    let mist = mist_colour(image);
    let share = number(step, "amount") / 100.0;
    if share > 0.0 {
        let s = HAZE_ADD * share;
        let (keep, add) = ((1.0 - s) as f32, s as f32);
        return Mat { w: image.w, h: image.h, c: 3, data: image.data.iter().enumerate().map(|(i, v)| v * keep + mist[i % 3] * add).collect() };
    }
    let s = -share * veil(image, mist);
    let (take, divide) = (s as f32, (1.0 - s) as f32);
    Mat { w: image.w, h: image.h, c: 3, data: image.data.iter().enumerate().map(|(i, v)| (v - mist[i % 3] * take) / divide).collect() }
}

/// scipy's PchipInterpolator through the points, read in double.
struct Pchip {
    xs: Vec<f64>,
    coefficients: Vec<[f64; 4]>,
}

impl Pchip {
    fn new(xs: Vec<f64>, ys: Vec<f64>) -> Pchip {
        let n = xs.len();
        let hk: Vec<f64> = (0..n - 1).map(|i| xs[i + 1] - xs[i]).collect();
        let mk: Vec<f64> = (0..n - 1).map(|i| (ys[i + 1] - ys[i]) / hk[i]).collect();
        let mut dk = vec![0.0; n];
        if n == 2 {
            dk = vec![mk[0], mk[0]];
        } else {
            for i in 1..n - 1 {
                let (m0, m1) = (mk[i - 1], mk[i]);
                if m0.signum() != m1.signum() || m1 == 0.0 || m0 == 0.0 {
                    dk[i] = 0.0;
                } else {
                    let w1 = 2.0 * hk[i] + hk[i - 1];
                    let w2 = hk[i] + 2.0 * hk[i - 1];
                    dk[i] = 1.0 / ((w1 / m0 + w2 / m1) / (w1 + w2));
                }
            }
            let edge = |h0: f64, h1: f64, m0: f64, m1: f64| {
                let d = ((2.0 * h0 + h1) * m0 - h0 * m1) / (h0 + h1);
                let sign = |v: f64| if v > 0.0 { 1.0 } else if v < 0.0 { -1.0 } else { 0.0 };
                if sign(d) != sign(m0) {
                    0.0
                } else if sign(m0) != sign(m1) && d.abs() > 3.0 * m0.abs() {
                    3.0 * m0
                } else {
                    d
                }
            };
            dk[0] = edge(hk[0], hk[1], mk[0], mk[1]);
            dk[n - 1] = edge(hk[n - 2], hk[n - 3], mk[n - 2], mk[n - 3]);
        }
        let coefficients = (0..n - 1).map(|i| {
            let t = (dk[i] + dk[i + 1] - 2.0 * mk[i]) / hk[i];
            [t / hk[i], (mk[i] - dk[i]) / hk[i] - t, dk[i], ys[i]]
        }).collect();
        Pchip { xs, coefficients }
    }

    fn at(&self, x: f64) -> f64 {
        let last = self.xs.len() - 2;
        let i = self.xs.partition_point(|v| *v <= x).saturating_sub(1).min(last);
        let s = x - self.xs[i];
        let mut result = 0.0;
        let mut z = 1.0;
        for c in self.coefficients[i].iter().rev() {
            result += c * z;
            z *= s;
        }
        result
    }
}

fn curve_of(points: &Value) -> Change<'static> {
    let pairs: Vec<(f64, f64)> = points.as_array().map(|points| points.iter().map(|p| (p[0].as_f64().unwrap_or(0.0) / 255.0, p[1].as_f64().unwrap_or(0.0) / 255.0)).collect()).unwrap_or_default();
    let (low, high) = (pairs[0].0, pairs[pairs.len() - 1].0);
    let through = Pchip::new(pairs.iter().map(|p| p.0).collect(), pairs.iter().map(|p| p.1).collect());
    Box::new(move |x| through.at(x.clamp(low, high)).clamp(0.0, 1.0))
}

/// `curve_table`: the curve through the points (0..255) as `size` values over 0..1.
pub fn curve_table(points: &Value, size: usize) -> Vec<f32> {
    let curve = curve_of(points);
    (0..size).map(|i| curve(if i == size - 1 { 1.0 } else { i as f64 * (1.0 / (size - 1) as f64) }) as f32).collect()
}

fn curve(image: &Mat, step: &Value) -> Mat {
    let mut changes: std::collections::HashMap<String, Change> = std::collections::HashMap::new();
    for (name, points) in &object(step, "channels") {
        if !straight(points) {
            changes.insert(name.clone(), curve_of(points));
        }
    }
    per_channel(image, &changes)
}

// ------------------------------------------------------------ colour (40..44)

/// `hsl_weights` of one hue in degrees: each range's weight.
fn hsl_weights(hue: f32) -> [f32; 8] {
    let mut weights = [0f32; 8];
    let h = remainder(hue, 360.0);
    for index in 0..8 {
        let start = HSL_CENTRES[index].1;
        let end = HSL_CENTRES[(index + 1) % 8].1 + if index == 7 { 360.0 } else { 0.0 };
        let span = end - start;
        let offset = remainder(h - start, 360.0);
        if offset < span {
            let t = offset / span;
            let falling = 0.5 * (1.0 + (std::f32::consts::PI * t).cos());
            weights[index] += falling;
            weights[(index + 1) % 8] += 1.0 - falling;
        }
    }
    weights
}

fn hsl(image: &Mat, step: &Value) -> Mat {
    let ranges = object(step, "ranges");
    let mut moves = [[0f32; 3]; 8];
    for (index, (name, _)) in HSL_CENTRES.iter().enumerate() {
        if let Some(values) = ranges.get(*name).filter(|values| values.as_object().is_some_and(|v| !v.is_empty())) {
            moves[index] = [
                (number(values, "hue") * 0.3) as f32,
                (number(values, "saturation") / 100.0) as f32,
                (number(values, "lightness") / 100.0 * 0.3) as f32,
            ];
        }
    }
    if moves.iter().all(|row| row.iter().all(|v| *v == 0.0)) {
        return image.clone();
    }
    const BINS: usize = 1440;
    let moved: Vec<[f32; 3]> = (0..BINS).map(|bin| {
        let weights = hsl_weights(bin as f32 * (360.0 / BINS as f32));
        let mut out = [0f32; 3];
        for (k, slot) in out.iter_mut().enumerate() {
            *slot = (0..8).fold(0.0f32, |sum, i| sum + weights[i] * moves[i][k]);
        }
        out
    }).collect();
    let outside = image.data.iter().any(|v| *v < 0.0 || *v > 1.0);
    let mut out = image.clone();
    for (p, q) in out.data.as_chunks_mut::<3>().0.iter_mut().zip(image.data.as_chunks::<3>().0.iter()) {
        let (h, s, v) = cv::rgb_to_hsv(q[0].clamp(0.0, 1.0), q[1].clamp(0.0, 1.0), q[2].clamp(0.0, 1.0));
        let index = ((h * (BINS as f32 / 360.0) + 0.5) as i64).rem_euclid(BINS as i64) as usize;
        let m = moved[index];
        let hue = remainder(h + m[0], 360.0);
        let saturation = (s * (1.0 + m[1])).clamp(0.0, 1.0);
        let (r, g, b) = cv::hsv_to_rgb(hue, saturation, v);
        let light = m[2] * s;
        let mut made = [r + light, g + light, b + light];
        if outside {
            for k in 0..3 {
                made[k] += q[k] - q[k].clamp(0.0, 1.0);
            }
        }
        p.copy_from_slice(&made);
    }
    out
}

/// `chroma_scaled` by one factor: through the 3 × 3 matrix OpenCV's transform reads.
fn chroma_scaled(image: &Mat, factor: f64) -> Mat {
    let f = factor as f32;
    let rest = (1.0 - factor) as f32;
    let m: [[f32; 3]; 3] = std::array::from_fn(|i| std::array::from_fn(|j| (if i == j { f } else { 0.0 }) + rest * LUMA[j]));
    Mat { w: image.w, h: image.h, c: 3, data: image.data.as_chunks::<3>().0.iter().flat_map(|p| {
        std::array::from_fn::<f32, 3, _>(|i| p[0] * m[i][0] + p[1] * m[i][1] + p[2] * m[i][2])
    }).collect() }
}

/// `chroma_scaled` by a factor per pixel.
fn chroma_scaled_by(image: &Mat, factor: &Mat) -> Mat {
    let level = luma(image);
    Mat { w: image.w, h: image.h, c: 3, data: image.data.iter().enumerate().map(|(i, v)| {
        let l = level.data[i / 3];
        (v - l) * factor.data[i / 3] + l
    }).collect() }
}

fn saturation(image: &Mat, step: &Value) -> Mat {
    let factor = 1.0 + number(step, "saturation") / 100.0;
    let vibrance = number(step, "vibrance");
    if vibrance == 0.0 {
        return chroma_scaled(image, factor);
    }
    let per = Mat { w: image.w, h: image.h, c: 1, data: image.data.as_chunks::<3>().0.iter().map(|p| {
        let (_, s, _) = cv::rgb_to_hsv(p[0].clamp(0.0, 1.0), p[1].clamp(0.0, 1.0), p[2].clamp(0.0, 1.0));
        (1.0 + (vibrance / 100.0) as f32 * (1.0 - s)) * factor as f32
    }).collect() };
    chroma_scaled_by(image, &per)
}

fn split_toning(image: &Mat, step: &Value) -> Mat {
    let power = 0.5f64.ln() / (0.5 + number(step, "balance") / 400.0).ln();
    let mut tints = [[0f32; 3]; 2];
    for (row, key) in ["shadows", "highlights"].iter().enumerate() {
        let tone = &step[*key];
        let colour = hue_colour(number(tone, "hue") as f32);
        let grey = colour[0] * LUMA[0] + colour[1] * LUMA[1] + colour[2] * LUMA[2];
        let strength = (number(tone, "amount") / 100.0 * SPLIT_STRENGTH) as f32;
        tints[row] = colour.map(|c| (c - grey) * strength);
    }
    let shadows = table(|x| (1.0 - x.powf(power)).powi(2));
    let highlights = table(|x| x.powf(2.0 * power));
    let level = luma(image);
    Mat { w: image.w, h: image.h, c: 3, data: image.data.iter().enumerate().map(|(i, v)| {
        let at = look_up_index(level.data[i / 3]);
        v + (shadows[at] * tints[0][i % 3] + highlights[at] * tints[1][i % 3])
    }).collect() }
}

fn lab_of(image: &Mat) -> Vec<[f32; 3]> {
    image.data.as_chunks::<3>().0.iter().map(|p| {
        let (l, a, b) = cv::rgb_to_lab(p[0].clamp(0.0, 1.0), p[1].clamp(0.0, 1.0), p[2].clamp(0.0, 1.0));
        [l, a, b]
    }).collect()
}

/// numpy's float32 mean and standard deviation of each column, added row by row.
fn mean_spread(lab: &[[f32; 3]]) -> ([f32; 3], [f32; 3]) {
    let n = lab.len() as f32;
    let mut sum = [0f32; 3];
    for p in lab {
        for k in 0..3 {
            sum[k] += p[k];
        }
    }
    let mean = sum.map(|s| s / n);
    let mut squares = [0f32; 3];
    for p in lab {
        for k in 0..3 {
            let d = p[k] - mean[k];
            squares[k] += d * d;
        }
    }
    (mean, squares.map(|s| (s / n).sqrt()))
}

fn colour_match(image: &Mat, step: &Value) -> Mat {
    let lab = lab_of(image);
    let (mean, spread) = mean_spread(&lab);
    let spread = spread.map(|s| s.max(MATCH_SPREAD));
    let target_mean: Vec<f64> = step["mean"].as_array().map(|v| v.iter().map(|v| v.as_f64().unwrap_or(0.0)).collect()).unwrap_or_default();
    let target_spread: Vec<f64> = step["spread"].as_array().map(|v| v.iter().map(|v| v.as_f64().unwrap_or(0.0)).collect()).unwrap_or_default();
    let shares = [number(step, "tone") / 100.0, number(step, "amount") / 100.0, number(step, "amount") / 100.0];
    let mut out = image.clone();
    for ((p, q), original) in out.data.as_chunks_mut::<3>().0.iter_mut().zip(&lab).zip(image.data.as_chunks::<3>().0.iter()) {
        let mut moved = *q;
        for k in 0..3 {
            if shares[k] != 0.0 {
                let ratio = (target_spread[k] / spread[k] as f64) as f32;
                let target = (q[k] - mean[k]) * ratio + target_mean[k] as f32;
                moved[k] = q[k] + (target - q[k]) * shares[k] as f32;
            }
        }
        moved[0] = moved[0].clamp(0.0, 100.0);
        let (r, g, b) = cv::lab_to_rgb(moved[0], moved[1], moved[2]);
        for (k, made) in [r, g, b].iter().enumerate() {
            p[k] = original[k] + (made - original[k].clamp(0.0, 1.0));
        }
    }
    out
}

/// `colour_stats`: {"mean", "spread"} of a picture in Lab, as Adjust's colour_match takes them.
pub fn colour_stats(rgb: &Pixels) -> Value {
    let picture = crate::pictures::thumbnail_with(rgb, 512, crate::pictures::Filter::Bicubic);
    let image = to_float(&picture);
    let (mean, spread) = mean_spread(&lab_of(&image));
    json!({"mean": mean.iter().map(|v| crate::py::round_to(*v as f64, 3)).collect::<Vec<_>>(),
           "spread": spread.iter().map(|v| crate::py::round_to((MATCH_SPREAD as f64).max(*v as f64), 3)).collect::<Vec<_>>()})
}

// ------------------------------------------------------------ detail (50..52)

fn clarity(image: &Mat, amount: f64) -> Mat {
    let level = luma(image);
    let blurred = blur(&level, 0.015 * shorter(image) as f64);
    let share = (amount / 100.0) as f32;
    let after = Mat { w: level.w, h: level.h, c: 1, data: level.data.iter().zip(&blurred.data).map(|(l, b)| {
        let detail = l - b;
        let mid = l.clamp(0.0, 1.0);
        l + share * detail * (4.0 * mid * (1.0 - mid))
    }).collect() };
    relight(image, &level, &after)
}

fn sharpen(image: &Mat, amount: f64, radius: f64, edges: f64, scale: f64) -> Mat {
    let sigma = (radius * scale).max(0.3);
    let level = luma(image);
    let blurred = blur(&level, sigma);
    let mut detail = zip(&level, &blurred, |l, b| l - b);
    if edges != 0.0 {
        let (gx, gy) = cv::sobel(&level);
        let magnitude = zip(&gx, &gy, |x, y| (x * x + y * y).sqrt() * scale as f32);
        let strength = blur(&magnitude, 2.0 * sigma);
        let share = (edges / 100.0) as f32;
        detail = zip(&detail, &strength, |d, s| d * ((1.0 - share) + share * (s / 0.25).clamp(0.0, 1.0)));
    }
    let share = (amount / 100.0) as f32;
    with_plane(image, &detail, |v, d| v + share * d)
}

fn fine_detail(image: &Mat, amount: f64, scale: f64) -> Mat {
    let level = luma(image);
    let inner = blur(&level, (FINE_LO * scale).max(0.3));
    let outer = blur(&level, (FINE_HI * scale).max(0.3));
    let gain = if amount > 0.0 { 1.5 } else { 1.0 };
    let share = (gain * (amount / 100.0)) as f32;
    let after = Mat { w: level.w, h: level.h, c: 1, data: level.data.iter().enumerate().map(|(i, l)| {
        let band = inner.data[i] - outer.data[i];
        let held = band / (1.0 + (band / FINE_HOLD).powi(2));
        l + share * held
    }).collect() };
    relight(image, &level, &after)
}

// ------------------------------------------------------------ depth of field (61)

/// A disc blur (a lens's out-of-focus blur, not a Gaussian) of every channel, radius in pixels:
/// each pixel the mean of the disc around it, the borders repeated. Wide discs are drawn on a
/// smaller copy and brought back.
pub fn disc_blur(m: &Mat, radius: f32) -> Mat {
    if radius < 0.5 {
        return m.clone();
    }
    let step = (radius / DISC_SMALL).floor().max(1.0) as usize;
    if step > 1 {
        let small = cv::resize_area(m, m.w.div_ceil(step).max(1), m.h.div_ceil(step).max(1));
        let blurred = disc_blur(&small, radius / step as f32);
        return cv::resize_linear(&blurred, m.w, m.h);
    }
    let (w, h, c) = (m.w, m.h, m.c);
    let reach = radius.ceil() as i64;
    let halves: Vec<(i64, i64)> = (-reach..=reach)
        .filter_map(|dy| {
            let left = radius * radius - (dy * dy) as f32;
            (left >= 0.0).then(|| (dy, left.sqrt().floor() as i64))
        })
        .collect();
    let count: i64 = halves.iter().map(|(_, half)| 2 * half + 1).sum();
    // Each row's running sums, the row widened by `reach` repeated pixels on both sides.
    let wide = w + 2 * reach as usize;
    let mut sums = vec![0f32; h * (wide + 1) * c];
    for y in 0..h {
        let base = y * (wide + 1) * c;
        for x in 0..wide {
            let from = (x as i64 - reach).clamp(0, w as i64 - 1) as usize;
            for k in 0..c {
                sums[base + (x + 1) * c + k] = sums[base + x * c + k] + m.data[(y * w + from) * c + k];
            }
        }
    }
    let mut out = Mat::new(w, h, c);
    cv::by_rows(&mut out.data, w * c, |y, row| {
        for (dy, half) in &halves {
            let sy = (y as i64 + dy).clamp(0, h as i64 - 1) as usize;
            let base = sy * (wide + 1) * c;
            for x in 0..w {
                let (lo, hi) = ((x as i64 + reach - half) as usize, (x as i64 + reach + half + 1) as usize);
                for k in 0..c {
                    row[x * c + k] += sums[base + hi * c + k] - sums[base + lo * c + k];
                }
            }
        }
        for value in row.iter_mut() {
            *value /= count as f32;
        }
    });
    out
}

/// How wide the blur is at each pixel, 0..widest: by how far its depth is past the focus's
/// (behind it; in front too with `near`), beyond the sharp zone (0..1 of depth: 1 keeps all).
fn blur_radii(depth: &Mat, focus: f32, zone: f32, near: bool, widest: f32) -> Vec<f32> {
    depth.data.iter().map(|d| {
        let behind = focus - d;
        let off = if near { behind.abs() } else { behind.max(0.0) };
        widest * ((off - zone) / DOF_RAMP).clamp(0.0, 1.0)
    }).collect()
}

/// The depth at a point of the picture (0..1 across and down): the mean of the 5 × 5 pixels
/// around it.
fn depth_at(depth: &Mat, x: f64, y: f64) -> f32 {
    let (w, h) = (depth.w, depth.h);
    let cx = ((x * w as f64) as usize).min(w - 1);
    let cy = ((y * h as f64) as usize).min(h - 1);
    let mut sum = 0f32;
    let mut count = 0;
    for row in cy.saturating_sub(2)..(cy + 3).min(h) {
        for column in cx.saturating_sub(2)..(cx + 3).min(w) {
            sum += depth.data[row * w + column];
            count += 1;
        }
    }
    sum / count as f32
}

/// Depth of field: what lies behind the focus (in front too with `near`) blurred by discs that
/// grow with the distance in depth, the sharp zone kept. The blur of the background leaves the
/// sharp parts out (their weight is 0, feathered by 2 pixels), so no halo of the subject's
/// colour spreads around it. Six disc sizes, each pixel blended between the two nearest its own.
fn depth_of_field(image: &Mat, step: &Value, ctx: &Ctx) -> Result<Mat, Refused> {
    let (w, h) = (image.w, image.h);
    let depth = if step["source"] == "gradient" {
        gradient_plane(step, w, h)
    } else {
        map(&depth_plane(ctx, w, h).ok_or_else(|| Refused(NO_DEPTH.into()))?, |v| v.clamp(0.0, 1.0))
    };
    let widest = (number(step, "amount") / 100.0 * DOF_REACH * shorter(image) as f64) as f32;
    if widest < 0.5 {
        return Ok(image.clone());
    }
    let focus = depth_at(&depth, step["focus"][0].as_f64().unwrap_or(0.5), step["focus"][1].as_f64().unwrap_or(0.5));
    let zone = (number(step, "zone") / 100.0) as f32;
    let near = step.get("near").and_then(Value::as_bool).unwrap_or(false);
    let radii = blur_radii(&depth, focus, zone, near, widest);
    let layer = widest / DOF_LAYERS as f32;
    // What the background's blur may take: 0 where sharp, rising over the first disc size.
    let taken = cv::gaussian(&Mat { w, h, c: 1, data: radii.iter().map(|r| (r / layer).clamp(0.0, 1.0)).collect() }, 2.0);
    let mut weighted = Mat::new(w, h, 4);
    for i in 0..w * h {
        let weight = taken.data[i];
        for k in 0..3 {
            weighted.data[i * 4 + k] = image.data[i * 3 + k] * weight;
        }
        weighted.data[i * 4 + 3] = weight;
    }
    let mut out = Mat { w, h, c: 3, data: image.data.iter().enumerate().map(|(i, v)| v * (1.0 - radii[i / 3] / layer).max(0.0)).collect() };
    for size in 1..=DOF_LAYERS {
        let blurred = disc_blur(&weighted, layer * size as f32);
        for i in 0..w * h {
            let share = (1.0 - (radii[i] / layer - size as f32).abs()).max(0.0);
            if share == 0.0 {
                continue;
            }
            let weight = blurred.data[i * 4 + 3];
            for k in 0..3 {
                let colour = if weight > 1e-4 { blurred.data[i * 4 + k] / weight } else { image.data[i * 3 + k] };
                out.data[i * 3 + k] += share * colour;
            }
        }
    }
    Ok(out)
}

// ------------------------------------------------------------ light (70..72)

fn bloom(image: &Mat, step: &Value) -> Mat {
    let cut = number(step, "threshold") / 100.0;
    let small = cv::resize_area(image, (image.w / 4).max(1), (image.h / 4).max(1));
    let level = luma(&small);
    let (low, high) = ((cut - 0.05) as f32, (cut + 0.05) as f32);
    let small = with_plane(&small, &level, |v, l| v * smoothstep(low, high, l));
    let share = 0.005 + (number(step, "spread") - 1.0) / 99.0 * 0.055;
    let small = blur(&small, share * shorter(image) as f64 / 4.0);
    let glow = cv::resize_linear(&small, image.w, image.h);
    let amount = (number(step, "amount") / 100.0) as f32;
    zip(image, &glow, |v, g| 1.0 - (1.0 - v) * (1.0 - (g * amount).clamp(0.0, 1.0)))
}

fn glow(image: &Mat, step: &Value, ctx: &Ctx) -> Mat {
    let (w, h) = (image.w, image.h);
    let sigma = (0.05 + number(step, "reach") / 100.0 * 0.6) * (ctx.full.0 as f64).hypot(ctx.full.1 as f64) * ctx.scale / 2.0;
    let (px, py) = ((number(step, "x") * w as f64) as f32, (number(step, "y") * h as f64) as f32);
    let xs: Vec<f32> = (0..w).map(|x| (x as f32 + 0.5 - px).powi(2)).collect();
    let ys: Vec<f32> = (0..h).map(|y| (y as f32 + 0.5 - py).powi(2)).collect();
    let twice = (2.0 * sigma * sigma) as f32;
    let share = number(step, "colour") / 100.0;
    let colour = hue_colour(number(step, "hue") as f32);
    let tint = colour.map(|c| (1.0 - share) as f32 + share as f32 * c);
    let strength = (number(step, "strength") / 100.0) as f32;
    let mut out = image.clone();
    for (y, down) in ys.iter().enumerate() {
        for (x, across) in xs.iter().enumerate() {
            let falloff = (-(down + across) / twice).exp() * strength;
            for (k, colour) in tint.iter().enumerate() {
                let at = (y * w + x) * 3 + k;
                out.data[at] = 1.0 - (1.0 - image.data[at]) * (1.0 - falloff * colour);
            }
        }
    }
    out
}

fn vignette(image: &Mat, step: &Value) -> Mat {
    let (w, h) = (image.w, image.h);
    let (half_x, half_y) = (w as f64 / 2.0, h as f64 / 2.0);
    let t = (number(step, "roundness") + 100.0) / 200.0;
    let circle = (half_x * half_y).sqrt();
    let reach_x = half_x.powf(1.0 - t) * circle.powf(t);
    let reach_y = half_y.powf(1.0 - t) * circle.powf(t);
    let xs: Vec<f32> = (0..w).map(|x| (x as f32 + 0.5 - half_x as f32) / reach_x as f32).collect();
    let ys: Vec<f32> = (0..h).map(|y| (y as f32 + 0.5 - half_y as f32) / reach_y as f32).collect();
    let start = (0.25 + number(step, "midpoint") / 100.0 * 0.9) as f32;
    let edge = (0.03 + number(step, "feather") / 100.0 * 1.0) as f32;
    let amount = (number(step, "amount") / 100.0) as f32;
    let mut out = image.clone();
    for (y, down) in ys.iter().enumerate() {
        for (x, across) in xs.iter().enumerate() {
            let distance = (down * down + across * across).sqrt();
            let falloff = ((distance - start) / edge).clamp(0.0, 1.0).powf(2.2);
            for k in 0..3 {
                let at = (y * w + x) * 3 + k;
                let v = image.data[at];
                out.data[at] = if amount < 0.0 { v * (1.0 + amount * falloff) } else { v + (1.0 - v) * (amount * falloff) };
            }
        }
    }
    out
}

// ------------------------------------------------------------ film (80, 81)

/// A colour of #rrggbb as 0..1.
fn colour_of(text: &str) -> [f32; 3] {
    let channel = |i: usize| text.get(1 + 2 * i..3 + 2 * i).and_then(|hex| u8::from_str_radix(hex, 16).ok()).unwrap_or(0) as f32 / 255.0;
    [channel(0), channel(1), channel(2)]
}

/// The gradient at a brightness: its first colour below the first stop, its last above the last,
/// a straight blend between two stops, and a hard step where two stops sit at one place (the
/// pair of them is never reached: the brightness is below the first or past it already).
fn gradient_at(stops: &[(f32, [f32; 3])], level: f32) -> [f32; 3] {
    let Some(first) = stops.first() else { return [level; 3] };
    if level <= first.0 {
        return first.1;
    }
    for pair in stops.windows(2) {
        let ((a, from), (b, to)) = (pair[0], pair[1]);
        if level < b {
            let t = (level - a) / (b - a);
            return std::array::from_fn(|k| from[k] + (to[k] - from[k]) * t);
        }
    }
    stops[stops.len() - 1].1
}

fn gradient_map(image: &Mat, step: &Value) -> Mat {
    let stops: Vec<(f32, [f32; 3])> = step["stops"].as_array().map(|stops| stops.iter().map(|stop| {
        ((stop[0].as_f64().unwrap_or(0.0) / 100.0) as f32, colour_of(stop[1].as_str().unwrap_or_default()))
    }).collect()).unwrap_or_default();
    let share = (number(step, "amount") / 100.0) as f32;
    let mut out = image.clone();
    for p in out.data.as_chunks_mut::<3>().0 {
        let level = p[0] * LUMA[0] + p[1] * LUMA[1] + p[2] * LUMA[2];
        let colour = gradient_at(&stops, level);
        for k in 0..3 {
            p[k] += (colour[k] - p[k]) * share;
        }
    }
    out
}

/// A halftone screen's spot: 1 at a cell's middle, 0 at its corners (a dot) or between its
/// lines (a line), for a place in the cell -0.5..0.5.
fn spot(line: bool, u: f32, v: f32) -> f32 {
    let tau = std::f32::consts::TAU;
    if line {
        (tau * v).cos() / 2.0 + 0.5
    } else {
        ((tau * u).cos() + (tau * v).cos()) / 4.0 + 0.5
    }
}

/// For each ink cover 0..1 (HALFTONE_TABLE steps), the spot's threshold that inks that share of
/// a cell: measured on a fine grid of the spot, so a flat tone keeps its brightness.
fn spot_thresholds(line: bool) -> &'static [f32] {
    static DOT: std::sync::OnceLock<Vec<f32>> = std::sync::OnceLock::new();
    static LINE: std::sync::OnceLock<Vec<f32>> = std::sync::OnceLock::new();
    (if line { &LINE } else { &DOT }).get_or_init(|| {
        let side = 256;
        let place = |i: usize| (i as f32 + 0.5) / side as f32 - 0.5;
        let mut values: Vec<f32> = (0..side * side).map(|i| spot(line, place(i % side), place(i / side))).collect();
        values.sort_by(|a, b| b.total_cmp(a));
        (0..HALFTONE_TABLE).map(|i| {
            let cover = i as f64 / (HALFTONE_TABLE - 1) as f64;
            let at = ((cover * values.len() as f64) as usize).min(values.len() - 1);
            if i == 0 { 1.0 } else { values[at.saturating_sub(1)] }
        }).collect()
    })
}

/// One screen at an angle: for each pixel how much ink (0..1) a cover plane puts there.
fn screen(cover: &Mat, cell: f32, angle: f32, line: bool) -> Vec<f32> {
    let thresholds = spot_thresholds(line);
    let (sin, cos) = angle.to_radians().sin_cos();
    let width = std::f32::consts::PI / cell * if line { 1.0 } else { 0.5 };
    (0..cover.w * cover.h).map(|i| {
        let k = cover.data[i];
        if k <= 1e-4 {
            return 0.0;
        }
        if k >= 1.0 - 1e-4 {
            return 1.0;
        }
        let (x, y) = ((i % cover.w) as f32 + 0.5, (i / cover.w) as f32 + 0.5);
        let (a, b) = ((x * cos + y * sin) / cell, (y * cos - x * sin) / cell);
        let (u, v) = (a - a.floor() - 0.5, b - b.floor() - 0.5);
        let threshold = thresholds[(k * (HALFTONE_TABLE - 1) as f32 + 0.5) as usize];
        ((spot(line, u, v) - threshold) / width + 0.5).clamp(0.0, 1.0)
    }).collect()
}

/// Halftone: the picture as print dots or lines, black ink on white paper (a screentone) or
/// C, M, Y and K screens at their own angles; blended with the picture by Amount.
fn halftone(image: &Mat, step: &Value, ctx: &Ctx) -> Mat {
    let cell = (number(step, "size") * ctx.scale).max(1.0) as f32;
    let angle = number(step, "angle") as f32;
    let line = step["shape"] == "line";
    let share = (number(step, "amount") / 100.0) as f32;
    let soft = blur(&map(image, |v| v.clamp(0.0, 1.0)), cell as f64 / 4.0);
    let n = image.w * image.h;
    let made: Vec<[f32; 3]> = if step["mode"] == "colour" {
        let mut planes = [vec![0f32; n], vec![0f32; n], vec![0f32; n], vec![0f32; n]];
        for (i, p) in soft.data.as_chunks::<3>().0.iter().enumerate() {
            // Black only in the darker half of the tones (a skeleton black, as print does): the
            // light and middle tones are made of cyan, magenta and yellow, so the paper shows.
            let black = ((1.0 - p[0].max(p[1]).max(p[2]) - 0.5) * 2.0).clamp(0.0, 1.0);
            planes[3][i] = black;
            for k in 0..3 {
                planes[k][i] = if black < 1.0 { (1.0 - p[k] - black) / (1.0 - black) } else { 0.0 };
            }
        }
        let inks: Vec<Vec<f32>> = planes.iter().zip([-30.0, 30.0, -45.0, 0.0]).map(|(plane, turn)| {
            screen(&Mat { w: image.w, h: image.h, c: 1, data: plane.clone() }, cell, angle + turn, line)
        }).collect();
        (0..n).map(|i| std::array::from_fn(|k| (1.0 - inks[k][i]) * (1.0 - inks[3][i]))).collect()
    } else {
        let cover = map(&luma(&soft), |l| 1.0 - l.clamp(0.0, 1.0));
        screen(&cover, cell, angle, line).into_iter().map(|ink| [1.0 - ink; 3]).collect()
    };
    let mut out = image.clone();
    for (p, m) in out.data.as_chunks_mut::<3>().0.iter_mut().zip(&made) {
        for k in 0..3 {
            p[k] += (m[k] - p[k]) * share;
        }
    }
    out
}

/// Ink pixels in 8-connected groups smaller than `least` taken away.
fn without_specks(ink: &mut [bool], w: usize, h: usize, least: usize) {
    let mut seen = vec![false; ink.len()];
    let mut group = Vec::new();
    for start in 0..ink.len() {
        if !ink[start] || seen[start] {
            continue;
        }
        group.clear();
        group.push(start);
        seen[start] = true;
        let mut next = 0;
        while next < group.len() {
            let at = group[next];
            next += 1;
            let (x, y) = (at % w, at / w);
            for dy in -1i64..=1 {
                for dx in -1i64..=1 {
                    let (nx, ny) = (x as i64 + dx, y as i64 + dy);
                    if nx < 0 || ny < 0 || nx >= w as i64 || ny >= h as i64 {
                        continue;
                    }
                    let near = ny as usize * w + nx as usize;
                    if ink[near] && !seen[near] {
                        seen[near] = true;
                        group.push(near);
                    }
                }
            }
        }
        if group.len() < least {
            for at in &group {
                ink[*at] = false;
            }
        }
    }
}

/// Line art and tones: lines found by a difference of Gaussians, specks cleaned away, over a
/// few screentone tones (or paper alone), black on white; blended with the picture by Amount.
fn line_art(image: &Mat, step: &Value, ctx: &Ctx) -> Mat {
    let scale = ctx.scale;
    let level = map(&luma(image), |l| l.clamp(0.0, 1.0));
    let sigma = (0.8 * number(step, "width") * scale).max(0.5);
    let (fine, wide) = (cv::gaussian(&level, sigma), cv::gaussian(&level, sigma * 1.6));
    // From 0.03 at no detail to 0.002 at full, evenly by ratio: 0.0077 at 50 (tried on a painting).
    let threshold = (0.03 * (0.002f64 / 0.03).powf(number(step, "detail") / 100.0)) as f32;
    let mut ink: Vec<bool> = fine.data.iter().zip(&wide.data).map(|(f, w)| f - w < -threshold).collect();
    let least = (number(step, "clean") * scale * scale).round() as usize;
    without_specks(&mut ink, image.w, image.h, least);
    let tones = number(step, "tones") as usize;
    let paper: Vec<f32> = if tones == 0 {
        vec![1.0; image.w * image.h]
    } else {
        let cell = (number(step, "size") * scale).max(1.0) as f32;
        let bands = (tones + 2) as f32;
        let soft = blur(&level, cell as f64 / 2.0);
        let cover = map(&soft, |l| {
            let band = (l * bands).floor().clamp(0.0, bands - 1.0);
            1.0 - band / (bands - 1.0)
        });
        screen(&cover, cell, 45.0, false).into_iter().map(|ink| 1.0 - ink).collect()
    };
    let share = (number(step, "amount") / 100.0) as f32;
    let mut out = image.clone();
    for (i, p) in out.data.as_chunks_mut::<3>().0.iter_mut().enumerate() {
        let made = if ink[i] { 0.0 } else { paper[i] };
        for v in p.iter_mut() {
            *v += (made - *v) * share;
        }
    }
    out
}

fn aberration(image: &Mat, step: &Value, ctx: &Ctx) -> Mat {
    let (w, h) = (image.w, image.h);
    let shift = number(step, "amount") / 100.0 * ABERRATION_SHIFT * ctx.full.0.min(ctx.full.1) as f64 * ctx.scale;
    let corner = (w as f64 / 2.0).hypot(h as f64 / 2.0);
    let mut out = image.clone();
    for (k, sign) in [(0usize, 1.0f64), (2, -1.0)] {
        let s = 1.0 + sign * shift / corner;
        let moved = cv::warp_scale(&image.channel(k), s as f32, ((1.0 - s) * (w as f64 - 1.0) / 2.0) as f32, ((1.0 - s) * (h as f64 - 1.0) / 2.0) as f32);
        out.set_channel(k, &moved);
    }
    out
}

/// `_noise`: Gaussian noise of one cell size over a plane of that size.
fn noise(rng: &mut Rng, h: usize, w: usize, cell: f64, channels: usize) -> Mat {
    if cell >= 1.0 {
        let (sh, sw) = (((h as f64 / cell).ceil() as usize).max(1), ((w as f64 / cell).ceil() as usize).max(1));
        let small = Mat { w: sw, h: sh, c: channels, data: (0..sh * sw * channels).map(|_| rng.normal()).collect() };
        return cv::resize_cubic(&small, w, h);
    }
    let cell = cell as f32;
    Mat { w, h, c: channels, data: (0..h * w * channels).map(|_| rng.normal() * cell).collect() }
}

fn grain(image: &Mat, step: &Value, ctx: &Ctx) -> Mat {
    let (w, h) = (image.w, image.h);
    let cell = number(step, "size") * ctx.scale;
    let colour = number(step, "colour");
    let mut rng = Rng::new(ctx.seed);
    let mono = noise(&mut rng, h, w, cell, 1);
    let made = if colour == 0.0 {
        mono.spread()
    } else {
        let share = (colour / 100.0) as f32;
        let coloured = noise(&mut rng, h, w, cell, 3);
        Mat { w, h, c: 3, data: coloured.data.iter().enumerate().map(|(i, c)| (1.0 - share) * mono.data[i / 3] + share * c).collect() }
    };
    let strength = (number(step, "amount") / 100.0 * GRAIN_STRENGTH) as f32;
    let level = luma(image);
    Mat { w, h, c: 3, data: image.data.iter().enumerate().map(|(i, v)| {
        let l = level.data[i / 3].clamp(0.0, 1.0);
        v + made.data[i] * (4.0 * l * (1.0 - l) * strength)
    }).collect() }
}

// ------------------------------------------------------------ parts (60)

/// `read_map`: a brush map as coverage 0..1, or None for an empty one.
fn read_map(text: Option<&Value>) -> Option<Mat> {
    use base64::Engine;
    let text = text.and_then(Value::as_str).filter(|text| !text.is_empty())?;
    let encoded = text.split_once(',').map_or(text, |(_, rest)| rest);
    let data = base64::engine::general_purpose::STANDARD.decode(encoded).ok()?;
    let grey = crate::pictures::open_grey(&data)?;
    Some(Mat { w: grey.width as usize, h: grey.height as usize, c: 1, data: grey.data.iter().map(|v| *v as f32 / 255.0).collect() })
}

/// A gradient from `from` (1) to `to` (0), smoothed, over a picture of w × h.
fn gradient_plane(given: &Value, w: usize, h: usize) -> Mat {
    let point = |key: &str, k: usize| given[key][k].as_f64().unwrap_or(0.0);
    let (x0, y0) = (point("from", 0) * w as f64, point("from", 1) * h as f64);
    let (x1, y1) = (point("to", 0) * w as f64, point("to", 1) * h as f64);
    let (dx, dy) = (x1 - x0, y1 - y0);
    let length = (dx * dx + dy * dy).max(1e-6) as f32;
    let (dx, dy, x0, y0) = (dx as f32, dy as f32, x0 as f32, y0 as f32);
    let mut plane = Mat::new(w, h, 1);
    for y in 0..h {
        let ys = y as f32 + 0.5 - y0;
        for x in 0..w {
            let xs = x as f32 + 0.5 - x0;
            plane.data[y * w + x] = 1.0 - smoothstep(0.0, 1.0, (ys * dy + xs * dx) / length);
        }
    }
    plane
}

/// The depth map at the picture's size, or None when it has none.
fn depth_plane(ctx: &Ctx, w: usize, h: usize) -> Option<Mat> {
    ctx.depth.as_ref().map(|depth| if (depth.w, depth.h) == (w, h) { (**depth).clone() } else { cv::resize_linear(depth, w, h) })
}

/// `mask_plane`: a part's mask over the picture, 0..1; None when it covers nothing. A depth
/// mask without a depth map is refused.
fn mask_plane(mask: &Value, image: &Mat, level: &Mat, depth: Option<&Mat>) -> Result<Option<Mat>, Refused> {
    let (w, h) = (image.w, image.h);
    let kind = mask.get("kind").and_then(Value::as_str).unwrap_or_default();
    let mut plane = match kind {
        "brush" => match read_map(mask.get("map")) {
            Some(found) => cv::resize_linear(&found, w, h),
            None => Mat::new(w, h, 1),
        },
        "gradient" => gradient_plane(mask, w, h),
        _ => {
            let from = number(mask, "from") as f32;
            let to = number(mask, "to") as f32;
            let soft = number(mask, "soft") as f32;
            let level = if kind == "depth" { match depth { Some(depth) => depth, None => return Err(Refused(NO_DEPTH.into())) } } else { level };
            map(level, |l| {
                let value = l * 100.0;
                if soft == 0.0 {
                    if value >= from && value <= to { 1.0 } else { 0.0 }
                } else {
                    smoothstep(from - soft, from, value) * (1.0 - smoothstep(to, to + soft, value))
                }
            })
        }
    };
    if mask.get("invert").and_then(Value::as_bool).unwrap_or(false) {
        plane = map(&plane, |v| 1.0 - v);
    }
    let plane = map(&plane, |v| v.clamp(0.0, 1.0));
    Ok(plane.data.iter().any(|v| *v > 0.0).then_some(plane))
}

/// `adjust_part`: the whole picture changed by a part's sliders.
fn adjust_part(image: &Mat, sliders: &Value, ctx: &Ctx) -> Mat {
    let get = |key: &str| number(sliders, key);
    let mut out = image.clone();
    if get("temperature") != 0.0 || get("tint") != 0.0 {
        out = times_gains(&out, wb_gains(get("temperature"), get("tint")));
    }
    if get("brightness") != 0.0 {
        let factor = 2f64.powf(get("brightness") / 100.0 * 1.5 / 2.2) as f32;
        out = map(&out, |v| v * factor);
    }
    if get("contrast") != 0.0 {
        let factor = (1.0 + get("contrast") / 100.0) as f32;
        out = map(&out, |v| (v - 0.5) * factor + 0.5);
    }
    if get("saturation") != 0.0 {
        out = chroma_scaled(&out, 1.0 + get("saturation") / 100.0);
    }
    if get("clarity") != 0.0 {
        out = clarity(&out, get("clarity"));
    }
    if get("sharpen") != 0.0 {
        out = sharpen(&out, get("sharpen"), 1.0, 30.0, ctx.scale);
    }
    if get("fine_detail") != 0.0 {
        out = fine_detail(&out, get("fine_detail"), ctx.scale);
    }
    out
}

fn apply_parts(image: &Mat, parts: &[Value], ctx: &Ctx) -> Result<Mat, Refused> {
    let level = map(&luma(image), |l| l.clamp(0.0, 1.0));
    let needs_depth = parts.iter().any(|part| on(part) && !part_neutral(part) && part["mask"]["kind"] == "depth");
    let depth = if needs_depth { depth_plane(ctx, image.w, image.h).map(|depth| map(&depth, |v| v.clamp(0.0, 1.0))) } else { None };
    let mut out = image.clone();
    for part in parts {
        if !on(part) || part_neutral(part) {
            continue;
        }
        let Some(plane) = mask_plane(&part["mask"], &out, &level, depth.as_ref())? else { continue };
        let adjusted = adjust_part(&out, &part["adjust"], ctx);
        out = Mat { w: out.w, h: out.h, c: 3, data: out.data.iter().zip(&adjusted.data).enumerate().map(|(i, (o, a))| o + plane.data[i / 3] * (a - o)).collect() };
    }
    Ok(out)
}

// ------------------------------------------------------------ the stack

/// A refusal while applying: the sentence the page shows.
#[derive(Debug, PartialEq)]
pub struct Refused(pub String);

fn apply_step(image: &Mat, step: &Value, ctx: &Ctx, luts: &Luts) -> Result<Mat, Refused> {
    Ok(match step["op"].as_str().unwrap_or_default() {
        "denoise" => denoise(image, step),
        "jpeg" => jpeg(image, step),
        "white_balance" => times_gains(image, wb_gains(number(step, "temperature"), number(step, "tint"))),
        "levels" => levels(image, step),
        "haze" => haze(image, step),
        "curve" => curve(image, step),
        "hsl" => hsl(image, step),
        "saturation" => saturation(image, step),
        "split_toning" => split_toning(image, step),
        "lut" => {
            let prepared = luts.prepared(step["lut"].as_str().unwrap_or_default()).ok_or_else(|| Refused(missing(step)))?;
            crate::lut_tables::apply(image, &prepared, (number(step, "strength") / 100.0) as f32)
        }
        "colour_match" => colour_match(image, step),
        "gradient_map" => gradient_map(image, step),
        "clarity" => clarity(image, number(step, "amount")),
        "sharpen" => sharpen(image, number(step, "amount"), number(step, "radius"), number(step, "edges"), ctx.scale),
        "fine_detail" => fine_detail(image, number(step, "amount"), ctx.scale),
        "depth_of_field" => depth_of_field(image, step, ctx)?,
        "bloom" => bloom(image, step),
        "glow" => glow(image, step, ctx),
        "vignette" => vignette(image, step),
        "line_art" => line_art(image, step, ctx),
        "halftone" => halftone(image, step, ctx),
        "aberration" => aberration(image, step, ctx),
        "grain" => grain(image, step, ctx),
        _ => image.clone(),
    })
}

/// Runs the steps of add-ons on a float picture, after Adjust's own: the engine does
/// (`/worker/adjust/addon`, `answer_worker_adjust_addon` in web.py). The sentence when it cannot.
pub type AddonRun<'a> = &'a (dyn Fn(&Mat, &[Value], &Ctx) -> Result<Mat, String> + Sync);

/// `added_steps`: the steps of add-ons in a checked stack that are on and change something.
pub fn added_on(stack: &Value) -> Vec<Value> {
    steps(stack).into_iter().filter(|step| step["op"].as_str().is_some_and(|op| op.starts_with(crate::adjust::ADDED_PREFIX)) && on(step) && !step_neutral(step)).collect()
}

/// `apply`: a checked stack on a float picture, unclipped. before_slot: only the steps whose
/// slot is below it (the parts too when it is above theirs); from_slot: the steps below it skipped.
pub fn apply(image: &Mat, stack: &Value, ctx: &Ctx, luts: &Luts, before_slot: Option<i64>, from_slot: Option<i64>) -> Result<Mat, Refused> {
    let parts = stack.get("parts").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out = image.clone();
    let mut parts_done = false;
    for step in steps(stack) {
        let at = slot(step["op"].as_str().unwrap_or_default());
        if before_slot.is_some_and(|before| at >= before) {
            break;
        }
        if from_slot.is_some_and(|from| at < from) {
            continue;
        }
        if !parts_done && at > PARTS_SLOT {
            out = apply_parts(&out, &parts, ctx)?;
            parts_done = true;
        }
        if on(&step) && !step_neutral(&step) && at != ADDED_SLOT {
            out = apply_step(&out, &step, ctx, luts)?;
        }
    }
    if !parts_done && before_slot.is_none_or(|before| before > PARTS_SLOT) {
        out = apply_parts(&out, &parts, ctx)?;
    }
    Ok(out)
}

/// Whether a checked stack needs the picture's depth map: depth of field by depth, or a part
/// with a depth mask, that is on and changes something.
pub fn needs_depth(stack: &Value) -> bool {
    steps(stack).iter().any(|step| step["op"] == "depth_of_field" && step["source"] != "gradient" && on(step) && !step_neutral(step))
        || stack.get("parts").and_then(Value::as_array).is_some_and(|parts| parts.iter().any(|part| on(part) && !part_neutral(part) && part["mask"]["kind"] == "depth"))
}

/// `to_float`: 8-bit RGB to float 0..1.
pub fn to_float(rgb: &Pixels) -> Mat {
    let scale = 1.0f32 / 255.0;
    Mat { w: rgb.width as usize, h: rgb.height as usize, c: 3, data: rgb.data.iter().map(|v| *v as f32 * scale).collect() }
}

/// `to_image`: float RGB to 8 bits; with a seed, random rounding from one noise plane for all
/// channels (a value already on a level stays that level); without one, rounded.
pub fn to_image(plane: &Mat, seed: Option<u64>) -> Pixels {
    let scaled: Vec<f32> = plane.data.iter().map(|v| (v * 255.0).clamp(0.0, 255.0)).collect();
    let Some(seed) = seed else {
        return Pixels::new(plane.w as u32, plane.h as u32, 3, scaled.iter().map(|v| (v + 0.5) as u8).collect());
    };
    let mut rng = Rng::new((seed ^ DITHER_SALT) & ((1 << 63) - 1));
    let noise: Vec<f32> = (0..plane.w * plane.h).map(|_| rng.float()).collect();
    Pixels::new(plane.w as u32, plane.h as u32, 3, scaled.iter().enumerate().map(|(i, v)| {
        let near = v.round_ties_even();
        let made = if (v - near).abs() < 1e-3 { near } else { (v + noise[i / 3]).floor() };
        made.clamp(0.0, 255.0) as u8
    }).collect())
}

/// `cleaned`: the picture with the stack's cleaning steps on it at its own size, rounded to
/// 8 bits; the picture itself when the stack has none that change anything.
pub fn cleaned(rgb: &Pixels, stack: &Value, luts: &Luts) -> Pixels {
    let cleaning = steps(stack).iter().any(|step| slot(step["op"].as_str().unwrap_or_default()) < CLEAN_END && on(step) && !step_neutral(step));
    if !cleaning {
        return rgb.clone();
    }
    let size = (rgb.width as usize, rgb.height as usize);
    let mut only = stack.clone();
    only["parts"] = json!([]);
    match apply(&to_float(rgb), &only, &context(Some(&json!(0)), size, size), luts, Some(CLEAN_END), None) {
        Ok(plane) => to_image(&map(&plane, |v| v.clamp(0.0, 1.0)), None),
        Err(_) => rgb.clone(),
    }
}

/// `render`: a picture that went through `cleaned`, perhaps a smaller copy of one of full
/// size, with the stack on it, clipped and dithered from the picture's seed. The steps of
/// add-ons are put on last by `run` (None: no engine to run them).
#[allow(clippy::too_many_arguments)]
pub fn render(rgb: &Pixels, stack: &Value, seed: Option<&Value>, full: Option<(usize, usize)>, luts: &Luts, depth: Option<Arc<Mat>>, run: Option<AddonRun>) -> Result<Pixels, Refused> {
    let size = (rgb.width as usize, rgb.height as usize);
    let ctx = Ctx { depth, ..context(seed, full.unwrap_or(size), size) };
    let mut plane = apply(&to_float(rgb), stack, &ctx, luts, None, Some(CLEAN_END))?;
    let added = added_on(stack);
    if !added.is_empty() {
        let run = run.ok_or_else(|| Refused(ADDED_NEED_ENGINE.into()))?;
        let made = run(&plane, &added, &ctx).map_err(Refused)?;
        if (made.w, made.h, made.c, made.data.len()) != (plane.w, plane.h, 3, plane.w * plane.h * 3) {
            return Err(Refused("The steps of add-ons gave back no picture of the same size.".into()));
        }
        plane = made;
    }
    Ok(to_image(&plane, Some(ctx.seed)))
}

/// `auto_levels`: levels per channel that clip 0.1 % at each end, gamma 1.
pub fn auto_levels(rgb: &Pixels) -> Value {
    let mut found = Map::new();
    for (k, name) in ["r", "g", "b"].iter().enumerate() {
        let mut counts = [0usize; 256];
        for p in rgb.data.as_chunks::<3>().0.iter() {
            counts[p[k] as usize] += 1;
        }
        let total: usize = counts.iter().sum();
        let nth = |index: usize| {
            let mut seen = 0;
            for (value, count) in counts.iter().enumerate() {
                seen += count;
                if seen > index {
                    return value as f64;
                }
            }
            255.0
        };
        let at = |q: f64| {
            let index = q / 100.0 * (total - 1) as f64;
            let below = index.floor();
            let t = index - below;
            let (a, b) = (nth(below as usize), nth((below as usize + 1).min(total - 1)));
            let diff = b - a;
            if t >= 0.5 { b - diff * (1.0 - t) } else { a + diff * t }
        };
        let (low, high) = (at(0.1), at(99.9));
        let level = if high - low < 4.0 {
            json!({"black": 0, "gamma": 1.0, "white": 255, "out_black": 0, "out_white": 255})
        } else {
            let black = low.floor().clamp(0.0, 253.0) as i64;
            let white = (high.ceil().min(255.0) as i64).max(black + 2);
            json!({"black": black, "gamma": 1.0, "white": white, "out_black": 0, "out_white": 255})
        };
        found.insert(name.to_string(), level);
    }
    Value::Object(found)
}

/// `neutral_at`: the temperature and tint that make a 5 × 5 patch at (x, y), 0..1, grey.
pub fn neutral_at(rgb: &Pixels, stack: &Value, seed: Option<&Value>, x: f64, y: f64, full: (usize, usize), luts: &Luts) -> Result<(i64, i64), Refused> {
    let size = (rgb.width as usize, rgb.height as usize);
    // White balance comes before the parts and depth of field: no depth map is needed.
    let plane = apply(&to_float(rgb), stack, &context(seed, full, size), luts, Some(slot("white_balance")), Some(CLEAN_END))?;
    let (w, h) = (plane.w, plane.h);
    let cx = ((x * (w - 1) as f64).round_ties_even().max(0.0) as usize).min(w - 1);
    let cy = ((y * (h - 1) as f64).round_ties_even().max(0.0) as usize).min(h - 1);
    let mut sum = [0f32; 3];
    let mut count = 0;
    for row in cy.saturating_sub(2)..(cy + 3).min(h) {
        for column in cx.saturating_sub(2)..(cx + 3).min(w) {
            for k in 0..3 {
                sum[k] += plane.data[(row * w + column) * 3 + k];
            }
            count += 1;
        }
    }
    let patch = sum.map(|s| s / count as f32);
    let level = (patch[0] * LUMA[0] + patch[1] * LUMA[1] + patch[2] * LUMA[2]) as f64;
    if !(0.05..=0.95).contains(&level) {
        return Err(Refused("Pick something grey, not black or white.".into()));
    }
    let [r, g, b] = patch.map(|v| (v as f64).max(1e-4));
    let warm = (b - r) / (r + b);
    let green = 1.0 - r * (1.0 + warm) / g;
    let temperature = (warm / WB_TEMPERATURE * 100.0).clamp(-100.0, 100.0).round_ties_even() as i64;
    let tint = (green / WB_TINT * 100.0).clamp(-100.0, 100.0).round_ties_even() as i64;
    Ok((temperature, tint))
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 200;
    const H: usize = 100;

    /// Left half near (depth 1, red), right half far (depth 0, blue and black stripes).
    fn halves() -> (Mat, Arc<Mat>) {
        let (w, h) = (W, H);
        let mut image = Mat::new(w, h, 3);
        let mut depth = Mat::new(w, h, 1);
        for y in 0..h {
            for x in 0..w {
                let at = y * w + x;
                if x < w / 2 {
                    image.data[at * 3] = 1.0;
                    depth.data[at] = 1.0;
                } else if (x / 2) % 2 == 0 {
                    image.data[at * 3 + 2] = 1.0;
                }
            }
        }
        (image, Arc::new(depth))
    }

    fn no_luts() -> Luts {
        Luts::new(std::env::temp_dir().join("nyxd-grade-no-luts"))
    }

    fn ctx_with(depth: Option<Arc<Mat>>) -> Ctx {
        Ctx { depth, ..context(None, (W, H), (W, H)) }
    }

    fn dof(settings: Value) -> Value {
        let mut step = json!({"op": "depth_of_field", "on": true, "amount": 100, "source": "depth", "focus": [0.25, 0.5], "zone": 20, "near": false, "from": [0.5, 1.0], "to": [0.5, 0.0]});
        for (key, value) in settings.as_object().unwrap() {
            step[key] = value.clone();
        }
        step
    }

    #[test]
    fn blur_grows_over_the_ramp_past_the_sharp_zone() {
        // Focus 0.9, zone 0.1: sharp down to depth 0.8, the widest blur DOF_RAMP (0.35) further.
        let depth = Mat { w: 6, h: 1, c: 1, data: vec![0.9, 0.8, 0.8 - 0.175, 0.8 - 0.35, 0.0, 1.0] };
        let radii = blur_radii(&depth, 0.9, 0.1, false, 10.0);
        for (got, want) in radii.iter().zip([0.0, 0.0, 5.0, 10.0, 10.0, 0.0]) {
            assert!((got - want).abs() < 1e-3, "{radii:?}");
        }
        // In front, only with `near`.
        assert!((blur_radii(&depth, 0.4, 0.1, true, 10.0)[5] - 10.0).abs() < 1e-3);
        assert!((blur_radii(&depth, 0.4, 0.1, true, 10.0)[1] - 10.0 * 0.3 / 0.35).abs() < 1e-3);
    }

    #[test]
    fn at_the_subjects_edge() {
        let (image, depth) = halves();
        let out = apply_step(&image, &dof(json!({})), &ctx_with(Some(depth)), &no_luts()).unwrap();
        let at = |x: usize, k: usize| out.data[(50 * W + x) * 3 + k];
        // Only the 2-pixel feather lets the subject's red into the blur behind it.
        assert!(at(W / 2, 0) < 0.25 && at(W / 2 + 1, 0) < 0.15 && at(W / 2 + 2, 0) < 0.05 && at(W / 2 + 3, 0) == 0.0);
        // The stripes behind, right up to the edge, run together at their own brightness.
        for x in W / 2..W / 2 + 6 {
            assert!((0.4..0.6).contains(&at(x, 2)), "{x}: {}", at(x, 2));
        }
        // The focus is the depth around the point clicked, not one pixel of it.
        let mut speck = Mat::new(9, 9, 1);
        speck.data[40] = 1.0;
        assert!((depth_at(&speck, 0.5, 0.5) - 1.0 / 25.0).abs() < 1e-6);
        assert!((depth_at(&speck, 0.0, 0.0)).abs() < 1e-6);
        assert!((depth_at(&Mat::filled(9, 9, 1, 0.3), 1.0, 1.0) - 0.3).abs() < 1e-6);
    }

    #[test]
    fn a_disc_blur() {
        let mut point = Mat::new(11, 11, 1);
        point.data[60] = 29.0;
        let blurred = disc_blur(&point, 3.0);
        // Rows of 1, 5, 5, 7, 5, 5, 1 pixels: 29, each a 29th of the point.
        assert_eq!(blurred.data.iter().filter(|v| **v > 0.0).count(), 29);
        assert!((blurred.data.iter().sum::<f32>() - 29.0).abs() < 1e-3);
        assert!(blurred.data.iter().all(|v| *v == 0.0 || (*v - 1.0).abs() < 1e-5));
        assert_eq!(blurred.data[5], 0.0);
        assert!((blurred.data[5 * 11 + 2] - 1.0).abs() < 1e-5 && blurred.data[5 * 11 + 1] == 0.0);
        let flat = Mat::filled(30, 20, 3, 0.4);
        assert!(disc_blur(&flat, 12.5).data.iter().all(|v| (v - 0.4).abs() < 1e-5));
        assert_eq!(disc_blur(&point, 0.4), point);
    }

    #[test]
    fn the_background_blurred_the_subject_kept_and_no_halo() {
        let (image, depth) = halves();
        let out = apply_step(&image, &dof(json!({})), &ctx_with(Some(depth.clone())), &no_luts()).unwrap();
        let at = |m: &Mat, x: usize, y: usize, k: usize| m.data[(y * W + x) * 3 + k];
        for y in 0..H {
            for x in 0..W / 2 {
                for k in 0..3 {
                    assert_eq!(at(&out, x, y, k), at(&image, x, y, k), "{x},{y}");
                }
            }
            // Behind: no red of the subject past the feather.
            for x in W / 2 + 4..W {
                assert!(at(&out, x, y, 0) < 0.02, "{x},{y}: {}", at(&out, x, y, 0));
            }
        }
        // The stripes are blurred towards their mean.
        let spread = |m: &Mat| (130..170).map(|x| (at(m, x, 50, 2) - 0.5).abs()).sum::<f32>();
        assert!(spread(&out) < spread(&image) * 0.3);
        // No blur at 0, nor with the focus behind everything when the near is left sharp.
        assert_eq!(apply_step(&image, &dof(json!({"amount": 0})), &ctx_with(Some(depth.clone())), &no_luts()).unwrap(), image);
        let behind = dof(json!({"focus": [0.75, 0.5]}));
        assert_eq!(apply_step(&image, &behind, &ctx_with(Some(depth.clone())), &no_luts()).unwrap(), image);
        // Near too: the red half in front of the focus is blurred into the stripes' side? Its
        // inside stays red, its edge softens.
        let near = apply_step(&image, &dof(json!({"focus": [0.75, 0.5], "near": true})), &ctx_with(Some(depth.clone())), &no_luts()).unwrap();
        assert_ne!(near, image);
        assert!((at(&near, 20, 50, 0) - 1.0).abs() < 1e-4);
        // A sharp zone as deep as the picture: nothing blurred; one just short of it: blurred.
        assert_eq!(apply_step(&image, &dof(json!({"zone": 100})), &ctx_with(Some(depth.clone())), &no_luts()).unwrap(), image);
        assert_ne!(apply_step(&image, &dof(json!({"zone": 95})), &ctx_with(Some(depth)), &no_luts()).unwrap(), image);
    }

    #[test]
    fn without_a_depth_map() {
        let (image, _) = halves();
        assert_eq!(apply_step(&image, &dof(json!({})), &ctx_with(None), &no_luts()), Err(Refused(NO_DEPTH.into())));
        // A gradient needs none: from the bottom (near) to the top (far), focus low.
        let by_gradient = apply_step(&image, &dof(json!({"source": "gradient", "focus": [0.5, 0.95]})), &ctx_with(None), &no_luts()).unwrap();
        assert_ne!(by_gradient, image);
        assert_eq!(&by_gradient.data[((H - 1) * W) * 3..], &image.data[((H - 1) * W) * 3..]);
        let stack = json!({"steps": [dof(json!({}))], "parts": []});
        assert!(needs_depth(&stack));
        assert!(!needs_depth(&json!({"steps": [dof(json!({"source": "gradient"}))], "parts": []})));
        assert!(!needs_depth(&json!({"steps": [dof(json!({"amount": 0}))], "parts": []})));
        assert!(!needs_depth(&json!({"steps": [dof(json!({"on": false}))], "parts": []})));
        let lit = json!({"name": "Lit", "mask": {"kind": "luminance", "from": 0, "to": 50, "soft": 0}, "adjust": {"brightness": 20}});
        assert!(!needs_depth(&json!({"steps": [], "parts": [lit]})));
    }

    #[test]
    fn a_part_by_depth() {
        let (image, depth) = halves();
        let part = json!({"name": "Near", "on": true, "mask": {"kind": "depth", "invert": false, "from": 50, "to": 100, "soft": 0}, "adjust": {"brightness": 100}});
        let stack = json!({"v": 1, "steps": [], "parts": [part]});
        assert!(needs_depth(&stack));
        let out = apply(&image, &stack, &ctx_with(Some(depth)), &no_luts(), None, None).unwrap();
        assert!(out.data[0] > 1.5 && out.data[(50 * W + 152) * 3 + 2] == 1.0);
        assert_eq!(apply(&image, &stack, &ctx_with(None), &no_luts(), None, None), Err(Refused(NO_DEPTH.into())));
        assert_eq!(slot("depth_of_field"), 61);
    }

    #[test]
    fn pchip_goes_through_its_points_and_keeps_shape() {
        let curve = Pchip::new(vec![0.0, 0.25, 0.75, 1.0], vec![0.0, 0.4, 0.6, 1.0]);
        for (x, y) in [(0.0, 0.0), (0.25, 0.4), (0.75, 0.6), (1.0, 1.0)] {
            assert!((curve.at(x) - y).abs() < 1e-12, "{x}");
        }
        let mut last = -1.0;
        for i in 0..=100 {
            let value = curve.at(i as f64 / 100.0);
            assert!(value >= last, "monotone at {i}");
            last = value;
        }
        let two = Pchip::new(vec![0.0, 1.0], vec![0.2, 0.8]);
        assert!((two.at(0.5) - 0.5).abs() < 1e-12);
    }

    #[test]
    fn hsl_weights_of_neighbours_sum_to_one() {
        for hue in [0.0f32, 15.0, 45.0, 90.0, 200.0, 300.0, 340.0, 359.75] {
            let weights = hsl_weights(hue);
            assert!((weights.iter().sum::<f32>() - 1.0).abs() < 1e-5, "{hue}");
        }
        assert_eq!(hsl_weights(30.0)[1], 1.0);
    }

    #[test]
    fn plain_rounding_and_dither_keep_levels() {
        let plane = Mat { w: 2, h: 1, c: 3, data: vec![0.0, 0.5, 1.0, 1.2, -0.1, 128.0 / 255.0] };
        assert_eq!(to_image(&plane, None).data, [0, 128, 255, 255, 0, 128]);
        let dithered = to_image(&plane, Some(7));
        assert_eq!(dithered.data[0], 0);
        assert_eq!(dithered.data[5], 128, "a value on a level stays");
        assert!(dithered.data[1] == 127 || dithered.data[1] == 128);
    }

    #[test]
    fn auto_levels_of_a_flat_channel_is_neutral() {
        let mut data = Vec::new();
        for i in 0..1000u32 {
            data.extend([100u8, (i % 256) as u8, 7]);
        }
        let found = auto_levels(&Pixels::new(1000, 1, 3, data));
        assert_eq!(found["r"]["white"], 255);
        assert_eq!(found["g"]["black"], 0);
        assert_eq!(found["g"]["white"], 255);
    }

    #[test]
    fn neutral_steps_and_stacks() {
        assert!(step_neutral(&json!({"op": "levels", "on": true, "channels": {"all": {"black": 0, "gamma": 1.0, "white": 255, "out_black": 0, "out_white": 255}}})));
        assert!(!step_neutral(&json!({"op": "levels", "on": true, "channels": {"r": {"black": 3, "gamma": 1.0, "white": 255, "out_black": 0, "out_white": 255}}})));
        assert!(step_neutral(&json!({"op": "curve", "on": true, "channels": {"all": [[0, 0], [255, 255]]}})));
        assert!(!step_neutral(&json!({"op": "curve", "on": true, "channels": {"all": [[0, 0], [128, 140], [255, 255]]}})));
        assert!(step_neutral(&json!({"op": "lut", "on": true, "lut": "", "name": "", "strength": 100})));
        assert!(changes_nothing(&json!({"v": 1, "steps": [{"op": "grain", "on": false, "amount": 40, "size": 1.0, "colour": 0}], "parts": []})));
        assert!(step_neutral(&json!({"op": "gradient_map", "on": true, "amount": 0, "stops": [[0, "#ff0000"], [100, "#00ff00"]]})));
        assert!(step_neutral(&json!({"op": "halftone", "on": true, "amount": 0, "mode": "colour", "shape": "dot", "size": 8, "angle": 45})));
        assert!(!step_neutral(&json!({"op": "halftone", "on": true, "amount": 1, "mode": "mono", "shape": "dot", "size": 8, "angle": 45})));
    }

    fn flat(w: usize, h: usize, rgb: [f32; 3]) -> Mat {
        Mat { w, h, c: 3, data: (0..w * h).flat_map(|_| rgb).collect() }
    }

    fn mapped(stops: Value, amount: i64, rgb: [f32; 3]) -> [f32; 3] {
        let step = json!({"op": "gradient_map", "on": true, "amount": amount, "stops": stops});
        let out = apply_step(&flat(2, 2, rgb), &step, &ctx_with(None), &no_luts()).unwrap();
        [out.data[0], out.data[1], out.data[2]]
    }

    fn near(a: [f32; 3], b: [f32; 3]) -> bool {
        a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-3)
    }

    fn line_step(settings: Value) -> Value {
        let mut step = json!({"op": "line_art", "on": true, "amount": 100, "detail": 50, "width": 1, "clean": 10, "tones": 0, "size": 6});
        for (key, value) in settings.as_object().unwrap() {
            step[key] = value.clone();
        }
        step
    }

    fn drawn(image: &Mat, settings: Value, ctx: &Ctx) -> Mat {
        apply_step(image, &line_step(settings), ctx, &no_luts()).unwrap()
    }

    /// White, with a black square from (40, 40) to (88, 88), on 128 x 128.
    fn square() -> Mat {
        let mut image = flat(128, 128, [1.0; 3]);
        for y in 40..88 {
            for x in 40..88 {
                for k in 0..3 {
                    image.data[(y * 128 + x) * 3 + k] = 0.0;
                }
            }
        }
        image
    }

    fn ink_share(m: &Mat) -> f32 {
        m.data.iter().step_by(3).filter(|v| **v < 0.5).count() as f32 / (m.w * m.h) as f32
    }

    #[test]
    fn line_art_draws_outlines_not_areas() {
        let ctx = context(None, (128, 128), (128, 128));
        assert_eq!(drawn(&flat(128, 128, [0.3; 3]), json!({}), &ctx), flat(128, 128, [1.0; 3]));
        let out = drawn(&square(), json!({}), &ctx);
        assert!(out.data.iter().all(|v| *v == 0.0 || *v == 1.0));
        // The outline is drawn, the middle of the square and the paper away from it are white.
        let at = |x: usize, y: usize| out.data[(y * 128 + x) * 3];
        assert_eq!(at(64, 64), 1.0);
        assert_eq!(at(10, 10), 1.0);
        assert!((36..44).any(|x| at(x, 64) == 0.0) && (84..92).any(|x| at(x, 64) == 0.0));
        assert!((36..44).any(|y| at(64, y) == 0.0));
        // One line per edge, on its dark side: not a pair on both sides of it.
        let runs = (30..60).filter(|x| at(*x, 64) == 0.0 && at(x - 1, 64) == 1.0).count();
        assert_eq!(runs, 1);
        assert!((40..44).any(|x| at(x, 64) == 0.0) && (34..40).all(|x| at(x, 64) == 1.0));
        // Wider lines take more ink; more detail finds fainter edges.
        assert!(ink_share(&drawn(&square(), json!({"width": 4}), &ctx)) > ink_share(&out) * 1.5);
        let mut faint = flat(128, 128, [0.5; 3]);
        for y in 40..88 {
            for x in 40..88 {
                for k in 0..3 {
                    faint.data[(y * 128 + x) * 3 + k] = 0.44;
                }
            }
        }
        assert_eq!(ink_share(&drawn(&faint, json!({"detail": 0}), &ctx)), 0.0);
        assert!(ink_share(&drawn(&faint, json!({"detail": 100}), &ctx)) > 0.01);
        // Half of it blends.
        let half = drawn(&square(), json!({"amount": 50}), &ctx);
        assert!(half.data.iter().zip(&out.data).zip(&square().data).all(|((h, o), i)| (h - (o + i) / 2.0).abs() < 1e-6));
    }

    #[test]
    fn line_art_cleans_specks_and_keeps_lines() {
        let ctx = context(None, (128, 128), (128, 128));
        let mut ink = vec![false; 20 * 20];
        ink[3 * 20 + 3] = true;
        ink[3 * 20 + 4] = true;
        for x in 0..15 {
            ink[10 * 20 + x] = true;
        }
        ink[19 * 20 + 19] = true;
        ink[18 * 20 + 18] = true; // diagonal neighbours are one group of 2
        let mut kept = ink.clone();
        without_specks(&mut kept, 20, 20, 3);
        assert!(!kept[3 * 20 + 3] && !kept[3 * 20 + 4] && !kept[19 * 20 + 19]);
        assert!((0..15).all(|x| kept[10 * 20 + x]));
        let mut all = ink.clone();
        without_specks(&mut all, 20, 20, 2);
        assert!(all[3 * 20 + 3] && all[19 * 20 + 19]);
        let mut none = ink.clone();
        without_specks(&mut none, 20, 20, 16);
        assert!(none.iter().all(|on| !on));
        // A dot of 2 x 2 on white: kept with no clean-up, gone with it.
        let mut dot = flat(128, 128, [1.0; 3]);
        for y in 20..22 {
            for x in 20..22 {
                for k in 0..3 {
                    dot.data[(y * 128 + x) * 3 + k] = 0.0;
                }
            }
        }
        assert!(ink_share(&drawn(&dot, json!({"clean": 0}), &ctx)) > 0.0);
        assert_eq!(ink_share(&drawn(&dot, json!({"clean": 100}), &ctx)), 0.0);
        // Clean-up counts pixels of the full picture: a speck that a full-size clean-up of its
        // own size takes away stays on a copy half as large, where it is a quarter of that.
        let specks = (ink_share(&drawn(&dot, json!({"clean": 0}), &ctx)) * 128.0 * 128.0).round() as i64;
        let half = context(None, (256, 256), (128, 128));
        assert_eq!(ink_share(&drawn(&dot, json!({"clean": specks + 1}), &ctx)), 0.0);
        assert!(ink_share(&drawn(&dot, json!({"clean": specks + 1}), &half)) > 0.0);
        // In full pixels: on a copy half as large, the same settings at half the size.
        assert_eq!(drawn(&square(), json!({"width": 2, "clean": 40}), &half), drawn(&square(), json!({"width": 1, "clean": 10}), &ctx));
    }

    #[test]
    fn line_art_tones_in_bands() {
        let ctx = context(None, (96, 96), (96, 96));
        // Tones 0: paper only; tones 2: four bands, darkest black, lightest paper, two screens.
        for (tone, want) in [(0.05f32, 0.0f32), (0.3, 1.0 / 3.0), (0.6, 2.0 / 3.0), (0.95, 1.0)] {
            let image = flat(96, 96, [tone; 3]);
            assert_eq!(drawn(&image, json!({}), &ctx), flat(96, 96, [1.0; 3]));
            let out = drawn(&image, json!({"tones": 2}), &ctx);
            assert!((mean(&out) - want).abs() < 0.03, "{tone}: {}", mean(&out));
        }
        let middle = drawn(&flat(96, 96, [0.45; 3]), json!({"tones": 3}), &ctx);
        assert!((mean(&middle) - 0.5).abs() < 0.03, "{}", mean(&middle));
        assert_ne!(drawn(&flat(96, 96, [0.45; 3]), json!({"tones": 3, "size": 12}), &ctx), middle);
        // Lines over the tones stay black.
        let mut lit = square();
        for v in lit.data.iter_mut() {
            if *v == 1.0 {
                *v = 0.6;
            }
        }
        let out = drawn(&lit, json!({"tones": 2}), &ctx);
        assert!((36..44).any(|x| out.data[(64 * 128 + x) * 3] == 0.0));
    }

    #[test]
    fn a_gradient_map() {
        assert_eq!(colour_of("#0a80ff"), [10.0 / 255.0, 128.0 / 255.0, 1.0]);
        let grey = json!([[0, "#000000"], [100, "#ffffff"]]);
        assert!(near(mapped(grey.clone(), 100, [0.2, 0.6, 0.9]), [0.2 * LUMA[0] + 0.6 * LUMA[1] + 0.9 * LUMA[2]; 3]));
        let red_blue = json!([[0, "#ff0000"], [100, "#0000ff"]]);
        assert!(near(mapped(red_blue.clone(), 100, [0.0; 3]), [1.0, 0.0, 0.0]));
        assert!(near(mapped(red_blue.clone(), 100, [1.0; 3]), [0.0, 0.0, 1.0]));
        assert!(near(mapped(red_blue.clone(), 100, [0.5; 3]), [0.5, 0.0, 0.5]));
        // Out of 0..1 the brightness is clamped: the end colours.
        assert!(near(mapped(red_blue.clone(), 100, [1.6; 3]), [0.0, 0.0, 1.0]));
        assert!(near(mapped(red_blue.clone(), 100, [-0.4; 3]), [1.0, 0.0, 0.0]));
        // Amount blends with the picture.
        assert!(near(mapped(red_blue, 50, [0.0; 3]), [0.5, 0.0, 0.0]));
        // Below the first stop its colour, above the last the last's; three stops.
        let inside = json!([[20, "#ff0000"], [50, "#ffffff"], [80, "#00ff00"]]);
        assert!(near(mapped(inside.clone(), 100, [0.1; 3]), [1.0, 0.0, 0.0]));
        assert!(near(mapped(inside.clone(), 100, [0.9; 3]), [0.0, 1.0, 0.0]));
        assert!(near(mapped(inside.clone(), 100, [0.35; 3]), [1.0, 0.5, 0.5]));
        assert!(near(mapped(inside, 100, [0.65; 3]), [0.5, 1.0, 0.5]));
        // Two stops at one place: a hard step.
        let step = json!([[0, "#000000"], [50, "#000000"], [50, "#ffffff"], [100, "#ffffff"]]);
        assert!(near(mapped(step.clone(), 100, [0.49; 3]), [0.0; 3]));
        assert!(near(mapped(step, 100, [0.51; 3]), [1.0; 3]));
    }

    fn halftone_step(settings: Value) -> Value {
        let mut step = json!({"op": "halftone", "on": true, "amount": 100, "mode": "mono", "shape": "dot", "size": 8, "angle": 45});
        for (key, value) in settings.as_object().unwrap() {
            step[key] = value.clone();
        }
        step
    }

    fn screened(image: &Mat, settings: Value, ctx: &Ctx) -> Mat {
        apply_step(image, &halftone_step(settings), ctx, &no_luts()).unwrap()
    }

    fn mean(m: &Mat) -> f32 {
        m.data.iter().sum::<f32>() / m.data.len() as f32
    }

    #[test]
    fn halftone_keeps_the_tone_in_ink_and_paper() {
        let thresholds = spot_thresholds(false);
        assert_eq!(thresholds[0], 1.0);
        assert!(thresholds.windows(2).all(|two| two[1] <= two[0]));
        let ctx = context(None, (160, 160), (160, 160));
        for shape in ["dot", "line"] {
            for tone in [0.1f32, 0.3, 0.5, 0.7, 0.9] {
                let out = screened(&flat(160, 160, [tone; 3]), json!({"shape": shape}), &ctx);
                assert!((mean(&out) - tone).abs() < 0.02, "{shape} {tone}: {}", mean(&out));
                // Ink or paper, apart from an edge a pixel wide.
                let between = out.data.iter().filter(|v| **v > 0.1 && **v < 0.9).count() as f32 / out.data.len() as f32;
                assert!(between < 0.35, "{shape} {tone}: {between}");
                assert!(out.data.chunks(3).all(|p| p[0] == p[1] && p[1] == p[2]));
            }
            for paper in [0.0f32, 1.0] {
                assert_eq!(screened(&flat(40, 40, [paper; 3]), json!({"shape": shape}), &ctx), flat(40, 40, [paper; 3]));
            }
        }
        // The tone is read over a cell, not per pixel: a fine checker of black and white is a
        // mid grey, screened, not drawn back as it was.
        let checker = Mat { w: 64, h: 64, c: 3, data: (0..64 * 64).flat_map(|i| [((i % 64 + i / 64) % 2) as f32; 3]).collect() };
        let screened_checker = screened(&checker, json!({}), &ctx);
        let differs = screened_checker.data.iter().zip(&checker.data).filter(|(a, b)| (*a - *b).abs() > 0.5).count();
        assert!(differs > checker.data.len() / 5, "{differs}");
        assert!((mean(&screened_checker) - 0.5).abs() < 0.03);
        // Half of it: halfway between the picture and the screen.
        let image = flat(64, 64, [0.4; 3]);
        let (full, half) = (screened(&image, json!({}), &ctx), screened(&image, json!({"amount": 50}), &ctx));
        assert!(full.data.iter().zip(&half.data).zip(&image.data).all(|((f, h), i)| (h - (f + i) / 2.0).abs() < 1e-5));
    }

    #[test]
    fn halftone_shape_angle_size_and_colour() {
        let ctx = context(None, (96, 96), (96, 96));
        let image = flat(96, 96, [0.5; 3]);
        let dots = screened(&image, json!({}), &ctx);
        assert_ne!(dots, screened(&image, json!({"shape": "line"}), &ctx));
        assert_ne!(dots, screened(&image, json!({"angle": 0}), &ctx));
        // Lines at 0 run across: each row one value; at 90 down: each column one value.
        let across = screened(&image, json!({"shape": "line", "angle": 0}), &ctx);
        assert!((0..96).all(|y| (0..96).all(|x| across.data[(y * 96 + x) * 3] == across.data[y * 96 * 3])));
        assert!((1..95).any(|y| across.data[y * 96 * 3] != across.data[0]));
        let down = screened(&image, json!({"shape": "line", "angle": 90}), &ctx);
        assert!((0..96).all(|y| (0..96).all(|x| (down.data[(y * 96 + x) * 3] - down.data[x * 3]).abs() < 1e-4)));
        // The cell is in pixels of the full picture: on a copy half as large it is half as large.
        let half = context(None, (192, 192), (96, 96));
        assert_eq!(screened(&image, json!({"size": 16}), &half), screened(&image, json!({"size": 8}), &ctx));
        assert_ne!(screened(&image, json!({"size": 16}), &ctx), dots);
        // Print colours: red stays red (no cyan, full magenta and yellow).
        let red = screened(&flat(64, 64, [1.0, 0.0, 0.0]), json!({"mode": "colour"}), &ctx);
        assert!(red.data.chunks(3).all(|p| p[0] > 0.99 && p[1] < 0.01 && p[2] < 0.01));
        // Mid grey has no black ink: cyan, magenta and yellow, and paper between them; a dark
        // grey takes black.
        let grey = screened(&image, json!({"mode": "colour"}), &ctx);
        let black = |m: &Mat| m.data.chunks(3).filter(|p| p[0] < 0.02 && p[1] < 0.02 && p[2] < 0.02).count() as f32 / (m.data.len() / 3) as f32;
        assert!(grey.data.chunks(3).any(|p| (p[0] - p[1]).abs() > 0.5));
        assert!(grey.data.chunks(3).filter(|p| p.iter().all(|v| *v > 0.98)).count() > 96 * 96 / 40);
        let dark = screened(&flat(96, 96, [0.1; 3]), json!({"mode": "colour"}), &ctx);
        assert!(black(&grey) < 0.08 && black(&dark) > 0.5, "{} {}", black(&dark), black(&grey));
        for (k, out) in [(0, &grey), (1, &grey), (2, &grey), (0, &dark), (2, &dark)] {
            let got = out.data.iter().skip(k).step_by(3).sum::<f32>() / (96.0 * 96.0);
            let want = if std::ptr::eq(out, &grey) { 0.5 } else { 0.1 };
            assert!((got - want).abs() < 0.05, "{k}: {got} {want}");
        }
        // Edges are smoothed over about a pixel, for lines as for dots: neither stair-stepped
        // nor blurred over the cell.
        for shape in ["line", "dot"] {
            let out = screened(&image, json!({"shape": shape, "angle": 0}), &ctx);
            let between = out.data.iter().step_by(3).filter(|v| **v > 0.02 && **v < 0.98).count() as f32 / (96.0 * 96.0);
            assert!((0.15..0.35).contains(&between), "{shape}: {between}");
        }
        // A colour keeps its look on average, within the screens' few percent.
        let teal = screened(&flat(128, 128, [0.2, 0.6, 0.7]), json!({"mode": "colour"}), &ctx);
        let chunks: Vec<&[f32]> = teal.data.chunks(3).collect();
        for (k, want) in [0.2f32, 0.6, 0.7].iter().enumerate() {
            let got = chunks.iter().map(|p| p[k]).sum::<f32>() / chunks.len() as f32;
            assert!((got - want).abs() < 0.08, "{k}: {got}");
        }
    }
}
