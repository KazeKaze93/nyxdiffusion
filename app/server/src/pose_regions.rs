//! A pose set by hand, put to use with no estimator: its figures fitted to a frame for setting
//! them again (`POST /pose/read`) and the regions they give (`POST /regions/from-pose`). A port of
//! nyxdiffusion/pose_edit.py (`fit`, `frames_of`, `regions`) and pose_regions.py (`figures`,
//! `_hull`, `_grown`, `_segments`, `build`): the parts painted with Pillow's polygon (draw.rs),
//! each pixel to the figure whose nearest bone is nearest, as numpy works it out in float64; the
//! bones drawn with Pillow's wide lines and ellipses. A Pose card that is a picture still needs
//! the host's estimator: those questions go on to the engine. tests/test_pose_regions_rust.py
//! holds the two to one answer.

use serde_json::{json, Map, Value};

use crate::draw::{self, Canvas};
use crate::pictures::{self, Pixels};
use crate::pose::{fitted_point, Point};

/// A point in pixels of the frame, and a bone between two.
type Xy = (f64, f64);
type Bone = (Xy, Xy);
/// The figures of a card's pose and the frame they were set in.
pub type CardPose = (Vec<Map<String, Value>>, f64, f64);

const GROW: f64 = 0.12;
const HEAD: f64 = 1.5;
const SURE: f64 = 0.3;
const LEAST_POINTS: usize = 6;
const MOST_FIGURES: usize = 4;
const ROUND: usize = 24;
const BONES: [(usize, usize); 17] = [(1, 2), (1, 5), (2, 3), (3, 4), (5, 6), (6, 7), (1, 8), (8, 9), (9, 10), (1, 11), (11, 12), (12, 13),
    (1, 0), (0, 14), (14, 16), (0, 15), (15, 17)];
const HEAD_POINTS: [usize; 5] = [0, 14, 15, 16, 17];

pub const NO_FIGURE: &str = "No figure was found in the pose.";
pub const ONE_FIGURE: &str = "There is one figure in the pose: regions need two or more.";

/// A figure as kept in a card's pose: its body (18 points or none), face, and hands.
pub struct Kept {
    body: Vec<Point>,
    face: Vec<Point>,
    left: Vec<Point>,
    right: Vec<Point>,
}

fn stored(values: Option<&Value>) -> Vec<Option<(f64, f64)>> {
    values
        .and_then(Value::as_array)
        .map(|values| {
            values
                .iter()
                .map(|value| {
                    let pair = value.as_array()?;
                    Some((pair.first()?.as_f64()?, pair.get(1)?.as_f64()?))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The figures of a card's pose ({"figures", "width", "height"}), or None when it has none.
pub fn pose_of(card: &Map<String, Value>) -> Option<CardPose> {
    let pose = card.get("pose")?.as_object()?;
    let figures = pose.get("figures")?.as_array()?;
    let side = |key: &str| pose.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    if side("width") <= 0.0 || side("height") <= 0.0 {
        return None;
    }
    Some((figures.iter().filter_map(|figure| figure.as_object().cloned()).collect(), side("width"), side("height")))
}

/// `pose_edit.fit`: figures set in a frame of `made`, in a frame of `frame`: scaled to cover it,
/// the middle kept; a point that falls outside is hidden.
pub fn fit(figures: &[Map<String, Value>], made: (f64, f64), frame: (u32, u32)) -> Vec<Kept> {
    let ((mw, mh), (fw, fh)) = (made, (f64::from(frame.0), f64::from(frame.1)));
    let scale = (fw / mw).max(fh / mh);
    let (left, top) = ((mw * scale - fw) / 2.0, (mh * scale - fh) / 2.0);
    let moved = |point: Option<(f64, f64)>| -> Point {
        let (x, y) = point?;
        fitted_point((x * mw * scale - left) / fw, (y * mh * scale - top) / fh)
    };
    figures
        .iter()
        .map(|figure| {
            let hand = |side: &str| {
                let hand: Vec<Point> = stored(figure.get(side)).into_iter().map(moved).collect();
                if hand.iter().any(Option::is_some) {
                    hand
                } else {
                    Vec::new()
                }
            };
            Kept {
                body: stored(figure.get("body")).into_iter().map(moved).collect(),
                face: stored(figure.get("face")).into_iter().map(moved).filter(Option::is_some).collect(),
                left: hand("left"),
                right: hand("right"),
            }
        })
        .collect()
}

/// The fitted figures as the page gets them back from /pose/read.
pub fn fitted_json(figures: &[Kept]) -> Value {
    let points = |points: &[Point]| Value::Array(points.iter().map(|point| point.map_or(Value::Null, |[x, y]| json!([x, y]))).collect());
    Value::Array(figures.iter().map(|figure| json!({"body": points(&figure.body), "face": points(&figure.face),
        "left": points(&figure.left), "right": points(&figure.right)})).collect())
}

/// A figure found: its body, its head's points and every sure point, in pixels of the frame.
struct Found {
    body: Vec<Option<(f64, f64)>>,
    head: Vec<(f64, f64)>,
    points: Vec<(f64, f64)>,
}

/// `frames_of` then `pose_regions.figures` at resolution min(width, height): every point given
/// is sure, in shares of a canvas of the frame's size.
fn found_of(figures: &[Kept], width: u32, height: u32) -> Vec<Found> {
    let (width, height) = (f64::from(width), f64::from(height));
    let scale = width.min(height) / width.min(height);
    let mut found = Vec::new();
    for figure in figures {
        // (x, y, sure) of each point, as frames_of writes them.
        let triples = |points: &[Point]| -> Vec<(f64, f64, f64)> {
            points.iter().map(|point| point.map_or((0.0, 0.0, 0.0), |[x, y]| (x, y, 1.0))).collect()
        };
        let groups = [triples(&figure.body), triples(&figure.face), triples(&figure.left), triples(&figure.right)];
        let every: Vec<f64> = groups.iter().flatten().filter(|(_, _, sure)| *sure > SURE).map(|(x, _, _)| *x)
            .chain(groups.iter().flatten().filter(|(_, _, sure)| *sure > SURE).map(|(_, y, _)| *y))
            .collect();
        let shares = !every.is_empty() && every.iter().copied().fold(f64::NEG_INFINITY, f64::max) <= 1.0 + 1e-6;
        let place = |x: f64, y: f64| ((if shares { x * width } else { x }) * scale, (if shares { y * height } else { y }) * scale);
        let mut body: Vec<Option<(f64, f64)>> = groups[0].iter().take(18).map(|&(x, y, sure)| (sure > SURE).then(|| place(x, y))).collect();
        body.resize(18, None);
        if body.iter().filter(|point| point.is_some()).count() < LEAST_POINTS {
            continue;
        }
        let face: Vec<(f64, f64)> = groups[1].iter().filter(|(_, _, sure)| *sure > SURE).map(|&(x, y, _)| place(x, y)).collect();
        let hands: Vec<(f64, f64)> = groups[2..].iter().flatten().filter(|(_, _, sure)| *sure > SURE).map(|&(x, y, _)| place(x, y)).collect();
        let mut head: Vec<(f64, f64)> = HEAD_POINTS.iter().filter_map(|&number| body[number]).collect();
        head.extend(face.iter().copied());
        let mut points: Vec<(f64, f64)> = body.iter().flatten().copied().collect();
        points.extend(face);
        points.extend(hands);
        found.push(Found { body, head, points });
    }
    found
}

/// `_hull`: the convex hull, counter-clockwise (Andrew's monotone chain).
fn hull(points: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut points = points.to_vec();
    points.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)));
    points.dedup();
    if points.len() < 3 {
        return points;
    }
    let cross = |o: (f64, f64), a: (f64, f64), b: (f64, f64)| (a.0 - o.0) * (b.1 - o.1) - (a.1 - o.1) * (b.0 - o.0);
    let (mut lower, mut upper): (Vec<Xy>, Vec<Xy>) = (Vec::new(), Vec::new());
    for &point in &points {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], point) <= 0.0 {
            lower.pop();
        }
        lower.push(point);
    }
    for &point in points.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], point) <= 0.0 {
            upper.pop();
        }
        upper.push(point);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

fn grown(points: &[(f64, f64)], radius: f64) -> Vec<(f64, f64)> {
    let mut made = Vec::with_capacity(points.len() * ROUND);
    for &(x, y) in points {
        for step in 0..ROUND {
            let turn = 2.0 * std::f64::consts::PI * step as f64 / ROUND as f64;
            made.push((x + radius * turn.cos(), y + radius * turn.sin()));
        }
    }
    made
}

fn segments(figure: &Found) -> Vec<Bone> {
    let mut made: Vec<Bone> = BONES.iter().filter_map(|&(a, b)| Some((figure.body[a]?, figure.body[b]?))).collect();
    let on_bones: Vec<(f64, f64)> = made.iter().flat_map(|(a, b)| [*a, *b]).collect();
    for &point in &figure.points {
        if !on_bones.contains(&point) {
            made.push((point, point));
        }
    }
    made
}

fn base64_png(picture: &Pixels) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(pictures::png(picture, &[]))
}

/// `pose_edit.regions`: the regions the fitted figures give a frame of width x height
/// (`pose_regions.build`): {map, figures, skeleton} and "note" past four figures, or the
/// sentence for the page when there are fewer than two.
pub fn regions(figures: &[Kept], width: u32, height: u32) -> Result<Value, &'static str> {
    let found = found_of(figures, width, height);
    if found.is_empty() {
        return Err(NO_FIGURE);
    }
    if found.len() == 1 {
        return Err(ONE_FIGURE);
    }
    let (w, h) = (f64::from(width), f64::from(height));
    let (side_x, side_y) = ((width / 4).max(1) as usize, (height / 4).max(1) as usize);
    let (sx, sy) = (side_x as f64 / w, side_y as f64 / h);
    let grow = GROW * f64::from(width.min(height));
    let mut areas: Vec<Vec<u8>> = Vec::new();
    for figure in &found {
        let mut shape = grown(&figure.points, grow);
        shape.extend(grown(&figure.head, grow * HEAD));
        let shape: Vec<(f64, f64)> = hull(&shape).into_iter().map(|(x, y)| (x * sx, y * sy)).collect();
        let mut mask = vec![0u8; side_x * side_y];
        draw::polygon(&mut Canvas { data: &mut mask, width: side_x, height: side_y, channels: 1 }, &shape, &[1]);
        areas.push(mask);
    }
    let mut note = None;
    let mut order: Vec<usize> = (0..found.len()).collect();
    if found.len() > MOST_FIGURES {
        note = Some(format!("{} figures found: the four largest have parts.", found.len()));
        order.sort_by_key(|&number| std::cmp::Reverse(areas[number].iter().filter(|cell| **cell != 0).count()));
        order.truncate(MOST_FIGURES);
    }
    let middle = |number: usize| {
        let points = &found[number].points;
        points.iter().fold(0.0, |sum, (x, _)| sum + x) / points.len() as f64
    };
    order.sort_by(|a, b| middle(*a).total_cmp(&middle(*b)));

    // Each pixel of the map to the figure whose nearest bone is nearest, where it claims it.
    let mut painted = vec![0u8; side_x * side_y];
    let bones: Vec<Vec<Bone>> = order.iter().map(|&number| segments(&found[number])).collect();
    for y in 0..side_y {
        let py = (y as f64 + 0.5) / sy;
        for x in 0..side_x {
            let px = (x as f64 + 0.5) / sx;
            let mut owner: Option<(usize, f64)> = None;
            for (place, &number) in order.iter().enumerate() {
                if areas[number][y * side_x + x] == 0 {
                    continue;
                }
                let mut best = f64::INFINITY;
                for &((ax, ay), (bx, by)) in &bones[place] {
                    let (dx, dy) = (bx - ax, by - ay);
                    let length = dx * dx + dy * dy;
                    let along = if length > 0.0 { (((px - ax) * dx + (py - ay) * dy) / length).clamp(0.0, 1.0) } else { 0.0 };
                    best = best.min((px - (ax + along * dx)).hypot(py - (ay + along * dy)));
                }
                if best.is_finite() && owner.is_none_or(|(_, nearest)| best < nearest) {
                    owner = Some((place, best));
                }
            }
            if let Some((place, _)) = owner {
                painted[y * side_x + x] = place as u8 + 1;
            }
        }
    }

    // The bones, for the page to show under the frame.
    let half = ((width / 2).max(1), (height / 2).max(1));
    let mut skeleton = vec![0u8; half.0 as usize * half.1 as usize * 4];
    {
        let mut canvas = Canvas { data: &mut skeleton, width: half.0 as usize, height: half.1 as usize, channels: 4 };
        let thick = (2i64).max((f64::from(half.0.min(half.1)) / 120.0).round_ties_even() as i64);
        let white = [255u8, 255, 255, 255];
        for figure in &bones {
            for &((ax, ay), (bx, by)) in figure {
                let a = (ax * f64::from(half.0) / w, ay * f64::from(half.1) / h);
                let b = (bx * f64::from(half.0) / w, by * f64::from(half.1) / h);
                if a == b {
                    draw::ellipse(&mut canvas, (a.0 - 1.0) as i64, (a.1 - 1.0) as i64, (a.0 + 1.0) as i64, (a.1 + 1.0) as i64, &white);
                } else {
                    draw::wide_line(&mut canvas, a.0 as i64, a.1 as i64, b.0 as i64, b.1 as i64, thick, &white);
                }
            }
        }
    }
    let mut made = json!({"map": base64_png(&Pixels::new(side_x as u32, side_y as u32, 1, painted)), "figures": order.len(),
        "skeleton": base64_png(&Pixels::new(half.0, half.1, 4, skeleton))});
    if let Some(note) = note {
        made["note"] = json!(note);
    }
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hull_keeps_the_corners_counter_clockwise() {
        let points = [(0.0, 0.0), (2.0, 0.0), (1.0, 1.0), (2.0, 2.0), (0.0, 2.0), (2.0, 0.0)];
        assert_eq!(hull(&points), vec![(0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (0.0, 2.0)]);
        assert_eq!(hull(&[(1.0, 1.0), (1.0, 1.0)]), vec![(1.0, 1.0)]);
    }
}
