//! Strokes painted on a picture, as the page sends them: a list of points in shares of the
//! picture's width and height, and the brush's radius in shares of its long side. What Colorize's
//! scribbles (lineart.rs) and Retouch (retouch.rs) are painted with.

use serde_json::{json, Map, Value};

/// The most strokes and points one ask holds.
pub const MOST_STROKES: usize = 200;
pub const MOST_POINTS: usize = 8000;
pub const SIZE: (f64, f64) = (0.001, 0.5);
pub const NO_LIST: &str = "The strokes must be a list.";
pub const NO_STROKE: &str = "A stroke has points from 0 to 1 and a size from 0.001 to 0.5.";
pub const TOO_MUCH: &str = "There are too many strokes: keep these, then paint more.";

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub points: Vec<[f32; 2]>,
    pub size: f32,
}

impl Line {
    /// As kept in the params: shares to four places.
    pub fn wire(&self) -> Map<String, Value> {
        let short = |value: f32| (f64::from(value) * 1e4).round() / 1e4;
        let points: Vec<[f64; 2]> = self.points.iter().map(|[x, y]| [short(*x), short(*y)]).collect();
        json!({"points": points, "size": short(self.size)}).as_object().cloned().unwrap_or_default()
    }
}

/// The strokes sent, each with what `rest` reads of its other keys; none when left out.
pub fn clean<T>(given: Option<&Value>, rest: impl Fn(&Map<String, Value>) -> Result<T, &'static str>) -> Result<Vec<(Line, T)>, &'static str> {
    let given = match given {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(given)) => given,
        Some(_) => return Err(NO_LIST),
    };
    if given.len() > MOST_STROKES {
        return Err(TOO_MUCH);
    }
    let share = |value: &Value| value.as_f64().filter(|found| (0.0..=1.0).contains(found)).map(|found| found as f32);
    let (mut made, mut total) = (Vec::new(), 0);
    for stroke in given {
        let stroke = stroke.as_object().ok_or(NO_STROKE)?;
        let given = stroke.get("points").and_then(Value::as_array).filter(|points| !points.is_empty()).ok_or(NO_STROKE)?;
        total += given.len();
        if total > MOST_POINTS {
            return Err(TOO_MUCH);
        }
        let mut points = Vec::with_capacity(given.len());
        for point in given {
            match point.as_array().map(Vec::as_slice) {
                Some([x, y]) => points.push([share(x).ok_or(NO_STROKE)?, share(y).ok_or(NO_STROKE)?]),
                _ => return Err(NO_STROKE),
            }
        }
        let size = stroke.get("size").and_then(Value::as_f64).filter(|size| (SIZE.0..=SIZE.1).contains(size)).ok_or(NO_STROKE)? as f32;
        made.push((Line { points, size }, rest(stroke)?));
    }
    Ok(made)
}

/// Where a stroke lies on a picture of w × h: its box (left, top, width, height) and in it how
/// far each pixel is from the line, in shares of the brush's radius (1 and more: outside).
pub struct Laid {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
    pub far: Vec<f32>,
}

pub fn laid(line: &Line, w: usize, h: usize) -> Laid {
    let radius = (line.size * w.max(h) as f32).max(0.5);
    let at: Vec<[f32; 2]> = line.points.iter().map(|[x, y]| [x * w as f32, y * h as f32]).collect();
    let span = |axis: usize, most: usize| {
        let (low, high) = at.iter().fold((f32::MAX, f32::MIN), |(low, high), p| (low.min(p[axis]), high.max(p[axis])));
        let low = ((low - radius).floor().max(0.0) as usize).min(most - 1);
        (low, ((high + radius).ceil() as usize).clamp(low + 1, most))
    };
    let ((x, right), (y, bottom)) = (span(0, w), span(1, h));
    let (bw, bh) = (right - x, bottom - y);
    let mut far = vec![f32::MAX; bw * bh];
    // Each piece of the line touches only the pixels it can reach.
    let single = [at[0], at[0]];
    let pieces: Vec<&[[f32; 2]]> = if at.len() == 1 { vec![&single[..]] } else { at.windows(2).collect() };
    for piece in pieces {
        let (a, b) = (piece[0], piece[1]);
        let reach = |axis: usize, from: usize, count: usize| {
            let low = (a[axis].min(b[axis]) - radius - from as f32).floor().max(0.0) as usize;
            let high = ((a[axis].max(b[axis]) + radius - from as f32).ceil().max(0.0) as usize).min(count);
            low.min(high)..high
        };
        for row in reach(1, y, bh) {
            for column in reach(0, x, bw) {
                let near = to_segment([(x + column) as f32 + 0.5, (y + row) as f32 + 0.5], a, b) / radius;
                let slot = &mut far[row * bw + column];
                *slot = slot.min(near);
            }
        }
    }
    Laid { x, y, w: bw, h: bh, far }
}

/// How far `p` is from the segment a..b.
fn to_segment(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let long = dx * dx + dy * dy;
    let t = if long <= f32::EPSILON { 0.0 } else { (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / long).clamp(0.0, 1.0) };
    (p[0] - a[0] - t * dx).hypot(p[1] - a[1] - t * dy)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strokes_are_checked() {
        let read = |value: Value| clean(Some(&value), |_| Ok(()));
        assert_eq!(clean(None, |_| Ok(())), Ok(vec![]));
        assert_eq!(read(Value::Null), Ok(vec![]));
        let made = read(json!([{"points": [[0, 1], [0.5, 0.25]], "size": 0.1}])).unwrap();
        assert_eq!(made[0].0, Line { points: vec![[0.0, 1.0], [0.5, 0.25]], size: 0.1 });
        assert_eq!(Value::Object(made[0].0.wire()), json!({"points": [[0.0, 1.0], [0.5, 0.25]], "size": 0.1}));
        assert_eq!(read(json!({})), Err(NO_LIST));
        for wrong in [
            json!([3]), json!([{"points": [], "size": 0.1}]), json!([{"points": [[0, 1.01]], "size": 0.1}]), json!([{"points": [[0, -0.01]], "size": 0.1}]),
            json!([{"points": [[0, 1, 1]], "size": 0.1}]), json!([{"points": [["0", 1]], "size": 0.1}]), json!([{"points": [[0, 1]]}]),
            json!([{"points": [[0, 1]], "size": 0.51}]), json!([{"points": [[0, 1]], "size": 0}]), json!([{"size": 0.1}]),
        ] {
            assert_eq!(read(wrong.clone()), Err(NO_STROKE), "{wrong}");
        }
        let one = json!({"points": [[0, 0]], "size": 0.1});
        assert_eq!(read(Value::Array(vec![one.clone(); MOST_STROKES])).map(|all| all.len()), Ok(MOST_STROKES));
        assert_eq!(read(Value::Array(vec![one; MOST_STROKES + 1])), Err(TOO_MUCH));
        assert!(read(json!([{"points": vec![[0, 0]; MOST_POINTS], "size": 0.1}])).is_ok());
        assert_eq!(read(json!([{"points": vec![[0, 0]; MOST_POINTS + 1], "size": 0.1}])), Err(TOO_MUCH));
        assert_eq!(clean(Some(&json!([{"points": [[0, 0]], "size": 0.1}])), |_| Err::<(), _>("no")), Err("no"));
    }

    #[test]
    fn a_stroke_is_laid_round_its_line() {
        // A level line across the middle of 40 × 20, 4 pixels each side of it.
        let spot = laid(&Line { points: vec![[0.25, 0.5], [0.75, 0.5]], size: 0.1 }, 40, 20);
        assert_eq!((spot.x, spot.y, spot.w, spot.h), (6, 6, 28, 8));
        let at = |x: usize, y: usize| spot.far[(y - spot.y) * spot.w + x - spot.x];
        assert!((at(20, 10) - 0.125).abs() < 1e-5 && (at(20, 13) - 0.875).abs() < 1e-5);
        assert!(at(6, 6) > 1.0, "the box's corner is outside the round end");
        // A dot in the corner, and one past the right edge's last pixel: held to the picture.
        let dot = laid(&Line { points: vec![[0.0, 0.0]], size: 0.05 }, 40, 20);
        assert_eq!((dot.x, dot.y, dot.w, dot.h), (0, 0, 2, 2));
        let last = laid(&Line { points: vec![[1.0, 1.0]], size: 0.001 }, 40, 20);
        assert_eq!((last.x, last.y, last.w, last.h), (39, 19, 1, 1));
    }
}
