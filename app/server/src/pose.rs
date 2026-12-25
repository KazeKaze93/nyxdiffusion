//! A pose set by hand kept as a reference card (`POST /pose/save`): a port of
//! nyxdiffusion/pose_edit.py (`clean`, `draw`) and `Works.answer_pose_save`. The card's picture
//! is the skeleton drawn as controlnet_aux's OpenPose preprocessor draws one, with Pillow's
//! ImageDraw (draw.rs). Reading a pose from a picture needs the host's estimator and stays
//! with the worker (`/pose/read`).
//!
//! A figure is {"body": [point or None] * 18 (OpenPose's body, COCO order), "left": the 21
//! points of its left hand or [], "right": its right hand or [], "face": the points of its
//! face or []}, each point [x, y] in shares of the frame it was set in.

use serde_json::{json, Map, Value};

use crate::draw::{self, Canvas};
use crate::pictures::Pixels;

/// pose_regions.MOST_FIGURES
const MOST_FIGURES: usize = 4;
const BODY: usize = 18;
const HAND: usize = 21;
const MOST_FACE: usize = 70;
pub const NO_FIGURE: &str = "Add a figure first: the pose has none.";
/// The bones (by 1-based point) and their colours, as controlnet_aux draws them.
const LIMBS: [(usize, usize); 17] = [(2, 3), (2, 6), (3, 4), (4, 5), (6, 7), (7, 8), (2, 9), (9, 10), (10, 11), (2, 12), (12, 13), (13, 14),
    (2, 1), (1, 15), (15, 17), (1, 16), (16, 18)];
const COLOURS: [[u8; 3]; 18] = [[255, 0, 0], [255, 85, 0], [255, 170, 0], [255, 255, 0], [170, 255, 0], [85, 255, 0], [0, 255, 0],
    [0, 255, 85], [0, 255, 170], [0, 255, 255], [0, 170, 255], [0, 85, 255], [0, 0, 255], [85, 0, 255],
    [170, 0, 255], [255, 0, 255], [255, 0, 170], [255, 0, 85]];
const STICK: i64 = 4;
const HAND_EDGES: [(usize, usize); 20] = [(0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8), (0, 9), (9, 10), (10, 11), (11, 12),
    (0, 13), (13, 14), (14, 15), (15, 16), (0, 17), (17, 18), (18, 19), (19, 20)];
/// A hand's or the face's point this near the top or left edge is not drawn, as there.
const EDGE: f64 = 0.01;
/// web.LIMITS of the frame.
const SIDE: (f64, f64) = (256.0, 2048.0);

pub type Point = Option<[f64; 2]>;

pub struct Figure {
    body: Vec<Point>,
    left: Vec<Point>,
    right: Vec<Point>,
    face: Vec<[f64; 2]>,
}

impl Figure {
    fn json(&self) -> Value {
        let points = |points: &[Point]| Value::Array(points.iter().map(|point| point.map_or(Value::Null, |[x, y]| json!([x, y]))).collect());
        json!({"body": points(&self.body), "left": points(&self.left), "right": points(&self.right),
               "face": self.face.iter().map(|[x, y]| json!([x, y])).collect::<Vec<_>>()})
    }
}

/// `_point`: [x, y] within the frame, each rounded to 5 places, or None.
fn point(value: &Value) -> Point {
    let pair = value.as_array().filter(|pair| pair.len() >= 2)?;
    // A boolean is no number here (serde never reads one as such), nor is NaN.
    let number = |value: &Value| value.as_f64().filter(|value| !value.is_nan());
    fitted_point(number(&pair[0])?, number(&pair[1])?)
}

/// `_point` of two numbers: within the frame, each rounded to 5 places, or None.
pub fn fitted_point(x: f64, y: f64) -> Point {
    if !((0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y)) {
        return None;
    }
    Some([crate::py::round_to(x, 5), crate::py::round_to(y, 5)])
}

/// `_points`: the first `most` of a list, each a point or None.
fn points(values: Option<&Value>, most: usize) -> Vec<Point> {
    values.and_then(Value::as_array).map(|values| values.iter().take(most).map(point).collect()).unwrap_or_default()
}

/// `pose_edit.clean`: the figures as the page sent them, usable; Err(NO_FIGURE) when none is.
pub fn clean(given: Option<&Value>) -> Result<Vec<Figure>, &'static str> {
    let mut figures = Vec::new();
    for figure in given.and_then(Value::as_array).into_iter().flatten() {
        let Value::Object(figure) = figure else { continue };
        let mut body = points(figure.get("body"), BODY);
        body.resize(BODY, None);
        if body.iter().filter(|point| point.is_some()).count() < 2 {
            continue;
        }
        let hand = |side: &str| {
            let mut hand = points(figure.get(side), HAND);
            if hand.iter().all(Option::is_none) {
                return Vec::new();
            }
            hand.resize(HAND, None);
            hand
        };
        let face = points(figure.get("face"), MOST_FACE).into_iter().flatten().collect();
        figures.push(Figure { body, left: hand("left"), right: hand("right"), face });
        if figures.len() >= MOST_FIGURES {
            break;
        }
    }
    if figures.is_empty() {
        return Err(NO_FIGURE);
    }
    Ok(figures)
}

/// `Works._frame_of`: the frame's "width" and "height" of a body, within the limits, in steps
/// of 8.
pub fn frame_of(body: &Map<String, Value>) -> (u32, u32) {
    let side = |key: &str| {
        let value = body.get(key).and_then(Value::as_f64).filter(|value| !value.is_nan()).unwrap_or(SIDE.0);
        let held = value.min(SIDE.1).max(SIDE.0);
        ((held / 8.0).round_ties_even() as i64 * 8).max(SIDE.0 as i64) as u32
    };
    (side("width"), side("height"))
}

/// `colorsys.hsv_to_rgb(h, 1, 1)`, each part times 255, truncated.
fn rainbow(h: f64) -> [u8; 3] {
    let i = (h * 6.0) as i64;
    let f = h * 6.0 - i as f64;
    let (v, p, q, t) = (1.0, 0.0, 1.0 - f, 1.0 - (1.0 - f));
    let (r, g, b) = match i % 6 {
        0 => (v, t, p),
        1 => (q, v, p),
        2 => (p, v, t),
        3 => (p, q, v),
        4 => (t, p, v),
        _ => (v, p, q),
    };
    [(r * 255.0) as u8, (g * 255.0) as u8, (b * 255.0) as u8]
}

/// `pose_edit.stick`: how wide a bone is on a picture of this size: STICK as at 512, wider on a
/// larger one. The ControlNets of SDXL learnt from bones as wide as that, and hardly see thinner ones.
fn stick(width: u32, height: u32) -> i64 {
    ((i64::from(width.max(height)) + 50) / 100).max(STICK)
}

/// `_bone`: a filled ellipse from end to end, `wide` wide, its colour at 60 percent.
fn bone(canvas: &mut Canvas, (ax, ay): (f64, f64), (bx, by): (f64, f64), colour: [u8; 3], wide: i64) {
    let middle = ((ax + bx) / 2.0, (ay + by) / 2.0);
    let half = (bx - ax).hypot(by - ay) / 2.0;
    let angle = (by - ay).atan2(bx - ax);
    let shape: Vec<(f64, f64)> = (0..360)
        .step_by(10)
        .map(|step| {
            let turn = f64::from(step).to_radians();
            let (x, y) = (half * turn.cos(), wide as f64 * turn.sin());
            (middle.0 + x * angle.cos() - y * angle.sin(), middle.1 + x * angle.sin() + y * angle.cos())
        })
        .collect();
    draw::polygon(canvas, &shape, &colour.map(|part| (f64::from(part) * 0.6) as u8));
}

fn dot(canvas: &mut Canvas, x: i64, y: i64, radius: i64, colour: [u8; 3]) {
    draw::ellipse(canvas, x - radius, y - radius, x + radius, y + radius, &colour);
}

/// `pose_edit.draw`: the skeleton of the figures on black, width × height.
pub fn draw(figures: &[Figure], width: u32, height: u32) -> Pixels {
    let mut data = vec![0u8; width as usize * height as usize * 3];
    let mut canvas = Canvas { data: &mut data, width: width as usize, height: height as usize, channels: 3 };
    let (w, h) = (f64::from(width), f64::from(height));
    let at = |[x, y]: [f64; 2]| (x * w, y * h);
    let whole = |[x, y]: [f64; 2]| ((x * w) as i64, (y * h) as i64);
    let wide = stick(width, height);
    for figure in figures {
        for ((first, second), colour) in LIMBS.iter().zip(COLOURS) {
            if let (Some(a), Some(b)) = (figure.body[first - 1], figure.body[second - 1]) {
                bone(&mut canvas, at(a), at(b), colour, wide);
            }
        }
        for (point, colour) in figure.body.iter().zip(COLOURS) {
            if let Some(point) = point {
                let (x, y) = whole(*point);
                dot(&mut canvas, x, y, wide, colour);
            }
        }
        for hand in [&figure.left, &figure.right] {
            if hand.is_empty() {
                continue;
            }
            for (number, (first, second)) in HAND_EDGES.iter().enumerate() {
                let (Some(a), Some(b)) = (hand[*first], hand[*second]) else { continue };
                if a[0].min(a[1]).min(b[0]).min(b[1]) <= EDGE {
                    continue;
                }
                let colour = rainbow(number as f64 / HAND_EDGES.len() as f64);
                let ((x0, y0), (x1, y1)) = (whole(a), whole(b));
                draw::wide_line(&mut canvas, x0, y0, x1, y1, 2, &colour);
            }
            for point in hand.iter().flatten() {
                if point[0].min(point[1]) > EDGE {
                    let (x, y) = whole(*point);
                    dot(&mut canvas, x, y, 4, [0, 0, 255]);
                }
            }
        }
        for point in &figure.face {
            if point[0].min(point[1]) > EDGE {
                let (x, y) = whole(*point);
                dot(&mut canvas, x, y, 3, [255, 255, 255]);
            }
        }
    }
    Pixels::new(width, height, 3, data)
}

/// The pose as references keep it beside the card: {"figures", "width", "height"}.
pub fn kept(figures: &[Figure], width: u32, height: u32) -> Value {
    json!({"figures": figures.iter().map(Figure::json).collect::<Vec<_>>(), "width": width, "height": height})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn figures_without_two_points_of_a_body_are_left_out() {
        assert_eq!(clean(Some(&json!([{"body": [[0.5, 0.5]]}, "x", {"body": [[2, 0], [0.1, true]]}]))).err(), Some(NO_FIGURE));
        let made = clean(Some(&json!([{"body": [[0.123456, 0.5], [0.2, 0.3, 9]], "left": [null, null], "right": [[0.5, 0.5]], "face": [null, [0.1, 0.2]]}]))).unwrap();
        assert_eq!(made[0].json()["body"][0], json!([0.12346, 0.5]));
        assert_eq!(made[0].json()["left"], json!([]));
        assert_eq!(made[0].json()["right"].as_array().unwrap().len(), HAND);
        assert_eq!(made[0].json()["face"], json!([[0.1, 0.2]]));
    }

    #[test]
    fn the_frame_is_held_within_its_limits_in_steps_of_eight() {
        let frame = |body: Value| frame_of(body.as_object().unwrap());
        assert_eq!(frame(json!({"width": 1000, "height": true})), (1000, 256));
        assert_eq!(frame(json!({"width": 99999, "height": 300})), (2048, 304));
    }

    #[test]
    fn a_bone_is_wider_on_a_larger_picture() {
        assert_eq!([stick(256, 256), stick(400, 440), stick(512, 512), stick(832, 1216), stick(2048, 1024)], [4, 4, 5, 12, 20]);
    }

    #[test]
    fn the_rainbow_is_colorsys_hsv() {
        assert_eq!(rainbow(0.0), [255, 0, 0]);
        assert_eq!(rainbow(0.05), [255, 76, 0]);
        assert_eq!(rainbow(0.5), [0, 255, 255]);
    }
}
