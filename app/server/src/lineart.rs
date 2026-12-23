//! Colorize's strokes: line art coloured by a few strokes of colour, with no model.
//!
//! - The lines are what is darker than the paper round it (the brightest within a few pixels),
//!   so a page scanned grey or toned works as a white one does.
//! - The open areas between the lines are found with a gap closed: a place narrower than `gap`
//!   does not join two areas, so a colour does not run out through a line's small break. An area
//!   takes the colour of the stroke that covers it most; two strokes that each cover a good part
//!   of one area share it. An area with no stroke stays as it was.
//! - From the areas the colours grow into the narrow places, the widest first, and at last under
//!   the lines, so no pale rim is left along them.
//! - The colour is laid as ink is under a drawing: picture × colour, the lines and the shading
//!   stay. `lined` does the same with the colours of another picture (one an edit model made of
//!   this one): its colours off the lines, the drawing's own lines on them.

use std::collections::VecDeque;

use serde_json::{json, Value};

use crate::cv::{self, Mat};
use crate::pictures::{self, Filter, Pixels};
use crate::strokes::{self, Line};

pub const GAP: (f64, f64) = (0.0, 40.0);
pub const USUAL_GAP: f64 = 8.0;
pub const LINES: (f64, f64) = (0.0, 100.0);
pub const USUAL_LINES: f64 = 50.0;
pub const NO_COLOUR: &str = "A stroke's colour is #rrggbb, or none to leave its area as it is.";
pub const NO_GAP: &str = "The gap closed is from 0 to 40.";
pub const NO_LINES: &str = "The line sensitivity is from 0 to 100.";
/// The areas are worked out on a picture at most this long, then the colours are stretched.
const SIDE: usize = 1536;
/// How far the paper's brightness is looked for round a pixel, at SIDE.
const PAPER: usize = 7;
/// Half the width of the widest thin line `lined` keeps, on a picture 1152 long.
const THIN: usize = 3;
/// A stroke covering less than this share of what the most covering one has in an area only
/// strayed into it.
const STRAY: f32 = 0.2;
/// An area smaller than this is a speck of the drawing and takes the colour round it.
const SPECK: usize = 24;

#[derive(Clone, Debug, PartialEq)]
pub struct Scribbles {
    /// Each stroke and its colour; None leaves the area as it is.
    pub strokes: Vec<(Line, Option<[u8; 3]>)>,
    /// The widest break of a line closed, in thousandths of the long side.
    pub gap: f64,
    /// How faint a line counts, 0 only the black ones .. 100 the faintest.
    pub lines: f64,
}

fn number(value: Option<&Value>, usual: f64, span: (f64, f64), why: &'static str) -> Result<f64, &'static str> {
    match value {
        None | Some(Value::Null) => Ok(usual),
        Some(value) => value.as_f64().filter(|n| (span.0..=span.1).contains(n)).ok_or(why),
    }
}

impl Scribbles {
    pub fn clean(given: &serde_json::Map<String, Value>) -> Result<Scribbles, &'static str> {
        let strokes = strokes::clean(given.get("strokes"), |stroke| match stroke.get("colour") {
            None | Some(Value::Null) => Ok(None),
            Some(value) => crate::export::colour_of(value).map(Some).ok_or(NO_COLOUR),
        })?;
        Ok(Scribbles { strokes, gap: number(given.get("gap"), USUAL_GAP, GAP, NO_GAP)?, lines: number(given.get("lines"), USUAL_LINES, LINES, NO_LINES)? })
    }

    pub fn wire(&self) -> Value {
        let strokes: Vec<Value> = self
            .strokes
            .iter()
            .map(|(line, colour)| {
                let mut stroke = line.wire();
                stroke.insert("colour".into(), colour.map_or(Value::Null, |[r, g, b]| json!(format!("#{r:02x}{g:02x}{b:02x}"))));
                Value::Object(stroke)
            })
            .collect();
        json!({"strokes": strokes, "gap": self.gap, "lines": self.lines})
    }
}

/// The largest value within `reach` pixels, along rows and then columns.
fn widest(plane: &Mat, reach: usize) -> Mat {
    let along = |from: &Mat| {
        let mut out = Mat::new(from.w, from.h, 1);
        cv::by_rows(&mut out.data, from.w, |y, row| {
            let own = &from.data[y * from.w..(y + 1) * from.w];
            for (x, slot) in row.iter_mut().enumerate() {
                *slot = own[x.saturating_sub(reach)..(x + reach + 1).min(own.len())].iter().copied().fold(f32::MIN, f32::max);
            }
        });
        out
    };
    let turned = |from: &Mat| {
        let mut out = Mat::new(from.h, from.w, 1);
        for y in 0..from.h {
            for x in 0..from.w {
                out.data[x * from.h + y] = from.data[y * from.w + x];
            }
        }
        out
    };
    turned(&along(&turned(&along(plane))))
}

/// The picture's light, 0..1.
fn light_of(picture: &Pixels) -> Mat {
    let (w, h, c) = (picture.width as usize, picture.height as usize, picture.channels);
    let data = picture.data.chunks(c).map(|p| if c < 3 { f32::from(p[0]) / 255.0 } else { (0.299 * f32::from(p[0]) + 0.587 * f32::from(p[1]) + 0.114 * f32::from(p[2])) / 255.0 }).collect();
    Mat { w, h, c: 1, data }
}

/// Where the lines are: darker than the paper round them by more than the sensitivity asks.
fn lines_of(light: &Mat, sensitivity: f64) -> Vec<bool> {
    let least = 0.45 - 0.4 * (sensitivity as f32 / 100.0);
    let paper = widest(light, PAPER);
    light.data.iter().zip(&paper.data).map(|(own, paper)| paper - own > least * paper.max(0.05)).collect()
}

/// How far each open pixel is from the nearest line (0 on a line), in pixels, by two passes
/// with steps of 1 and √2. The picture's edge is no line.
fn from_lines(line: &[bool], w: usize, h: usize) -> Vec<f32> {
    const ACROSS: f32 = std::f32::consts::SQRT_2;
    let mut far: Vec<f32> = line.iter().map(|line| if *line { 0.0 } else { f32::MAX / 4.0 }).collect();
    let mut step = |x: usize, y: usize, dx: i64, dy: i64, cost: f32| {
        let (nx, ny) = (x as i64 + dx, y as i64 + dy);
        if nx >= 0 && ny >= 0 && nx < w as i64 && ny < h as i64 {
            let near = far[ny as usize * w + nx as usize] + cost;
            let slot = &mut far[y * w + x];
            *slot = slot.min(near);
        }
    };
    for y in 0..h {
        for x in 0..w {
            for (dx, dy, cost) in [(-1, 0, 1.0), (0, -1, 1.0), (-1, -1, ACROSS), (1, -1, ACROSS)] {
                step(x, y, dx, dy, cost);
            }
        }
    }
    for y in (0..h).rev() {
        for x in (0..w).rev() {
            for (dx, dy, cost) in [(1, 0, 1.0), (0, 1, 1.0), (1, 1, ACROSS), (-1, 1, ACROSS)] {
                step(x, y, dx, dy, cost);
            }
        }
    }
    far
}

/// The pixels beside `at`, up, down and to the sides.
fn beside(at: usize, w: usize, h: usize) -> impl Iterator<Item = usize> {
    let (x, y) = (at % w, at / w);
    [(x > 0).then(|| at - 1), (x + 1 < w).then_some(at + 1), (y > 0).then(|| at - w), (y + 1 < h).then_some(at + w)].into_iter().flatten()
}

/// No colour chosen yet, and an area no stroke is in.
const OPEN: u16 = u16::MAX;
const LEFT: u16 = u16::MAX - 1;

/// Which stroke's colour each pixel takes (LEFT: none), for lines and strokes on w × h.
fn areas(line: &[bool], seeds: &[u16], strokes: usize, gap: f32, w: usize, h: usize) -> Vec<u16> {
    let far = from_lines(line, w, h);
    let mut label = vec![OPEN; w * h];
    let half = gap / 2.0;
    let wide: Vec<bool> = far.iter().zip(line).map(|(far, line)| !line && *far > half).collect();
    let mut seen = vec![false; w * h];
    let mut area = Vec::new();
    for start in 0..w * h {
        if seen[start] || !wide[start] {
            continue;
        }
        area.clear();
        area.push(start);
        seen[start] = true;
        let mut next = 0;
        while next < area.len() {
            for near in beside(area[next], w, h) {
                if wide[near] && !seen[near] {
                    seen[near] = true;
                    area.push(near);
                }
            }
            next += 1;
        }
        let mut covered = vec![0usize; strokes];
        for at in &area {
            if let Some(count) = covered.get_mut(seeds[*at] as usize) {
                *count += 1;
            }
        }
        let most = covered.iter().copied().max().unwrap_or(0);
        if most == 0 {
            // No stroke in the open part. A speck waits for what is round it.
            if area.len() >= SPECK {
                area.iter().for_each(|at| label[*at] = LEFT);
            }
            continue;
        }
        for at in &area {
            let own = seeds[*at];
            if covered.get(own as usize).is_some_and(|count| *count as f32 >= most as f32 * STRAY) {
                label[*at] = own;
            }
        }
    }
    // Strokes in places too narrow to be an area of their own.
    for at in 0..w * h {
        if label[at] == OPEN && !wide[at] && !line[at] && (seeds[at] as usize) < strokes {
            label[at] = seeds[at];
        }
    }
    // The open pixels, the widest places first; then the lines themselves.
    let levels = (half.ceil() as usize + 2).max(2);
    let level_of = |at: usize| if wide[at] { 0 } else { (levels - 1).saturating_sub(far[at] as usize).clamp(1, levels - 1) };
    let mut waiting: Vec<VecDeque<usize>> = vec![VecDeque::new(); levels];
    for at in 0..w * h {
        if label[at] != OPEN && !line[at] {
            waiting[0].push_back(at);
        }
    }
    for level in 0..levels {
        while let Some(at) = waiting[level].pop_front() {
            for near in beside(at, w, h) {
                if label[near] == OPEN && !line[near] {
                    label[near] = label[at];
                    waiting[level_of(near).max(level)].push_back(near);
                }
            }
        }
    }
    // Places the lines shut off with no stroke stay as they were; specks take what is round them.
    let mut shut = vec![false; w * h];
    for start in 0..w * h {
        if label[start] != OPEN || line[start] || shut[start] {
            continue;
        }
        let mut found = vec![start];
        shut[start] = true;
        let mut next = 0;
        while next < found.len() {
            for near in beside(found[next], w, h) {
                if label[near] == OPEN && !line[near] && !shut[near] {
                    shut[near] = true;
                    found.push(near);
                }
            }
            next += 1;
        }
        if found.len() >= SPECK {
            found.iter().for_each(|at| label[*at] = LEFT);
        }
    }
    let mut rim: VecDeque<usize> = (0..w * h).filter(|at| label[*at] != OPEN).collect();
    while let Some(at) = rim.pop_front() {
        for near in beside(at, w, h) {
            if label[near] == OPEN {
                label[near] = label[at];
                rim.push_back(near);
            }
        }
    }
    label.iter_mut().filter(|one| **one == OPEN).for_each(|one| *one = LEFT);
    label
}

/// The size the areas are worked out at.
fn small_size(width: u32, height: u32) -> (usize, usize) {
    let scale = (SIDE as f64 / f64::from(width.max(height))).min(1.0);
    let side = |n: u32| ((f64::from(n) * scale).round() as usize).max(1);
    (side(width), side(height))
}

/// The colour each pixel of the picture takes (white: none), as a map of the picture's size.
fn colours(picture: &Pixels, asked: &Scribbles) -> Mat {
    let (w, h) = small_size(picture.width, picture.height);
    let small = if (w as u32, h as u32) == (picture.width, picture.height) { picture.clone() } else { pictures::resize(picture, w as u32, h as u32, Filter::Bilinear, [0.0, 0.0, f64::from(picture.width), f64::from(picture.height)]) };
    let line = lines_of(&light_of(&small), asked.lines);
    let mut seeds = vec![OPEN; w * h];
    for (index, (stroke, _)) in asked.strokes.iter().enumerate() {
        let spot = strokes::laid(stroke, w, h);
        for (at, far) in spot.far.iter().enumerate() {
            if *far <= 1.0 {
                seeds[(spot.y + at / spot.w) * w + spot.x + at % spot.w] = index as u16;
            }
        }
    }
    // Strokes of one colour are one: together they cover an area.
    let first: Vec<u16> = asked.strokes.iter().map(|(_, colour)| asked.strokes.iter().position(|(_, other)| other == colour).unwrap_or(0) as u16).collect();
    seeds.iter_mut().filter(|seed| **seed != OPEN).for_each(|seed| *seed = first[*seed as usize]);
    let label = areas(&line, &seeds, asked.strokes.len(), (asked.gap / 1000.0) as f32 * w.max(h) as f32, w, h);
    let mut map = Mat::filled(w, h, 3, 1.0);
    for (at, own) in label.iter().enumerate() {
        if let Some((_, Some(colour))) = asked.strokes.get(*own as usize) {
            for c in 0..3 {
                map.data[at * 3 + c] = f32::from(colour[c]) / 255.0;
            }
        }
    }
    cv::resize_linear(&map, picture.width as usize, picture.height as usize)
}

/// The picture with the strokes' colours laid under its drawing. No stroke of colour: as it was.
pub fn coloured(picture: &Pixels, asked: &Scribbles) -> Pixels {
    if asked.strokes.iter().all(|(_, colour)| colour.is_none()) {
        return picture.clone();
    }
    let map = colours(picture, asked);
    let data = picture.data.iter().zip(&map.data).map(|(own, colour)| (f32::from(*own) * colour).round().clamp(0.0, 255.0) as u8).collect();
    Pixels::new(picture.width, picture.height, 3, data)
}

/// `made` at the picture's size.
pub fn sized(made: &Pixels, picture: &Pixels) -> Pixels {
    if (made.width, made.height) == (picture.width, picture.height) {
        return made.clone();
    }
    pictures::resize(made, picture.width, picture.height, Filter::Lanczos, [0.0, 0.0, f64::from(made.width), f64::from(made.height)])
}

/// The brightness round each thin dark stroke of the drawing, that is, the drawing with what is
/// narrower than twice `reach` taken out. A place filled with black stays: it is no line.
fn without_lines(light: &Mat, reach: usize) -> Mat {
    let mut turned = widest(light, reach);
    turned.data.iter_mut().for_each(|v| *v = -*v);
    let mut shut = widest(&turned, reach);
    shut.data.iter_mut().for_each(|v| *v = -*v);
    shut
}

/// The colours of `made` (a coloured copy of `picture`, of any size) under the picture's own
/// lines: off the lines its colours as they are, on them the nearest colour darkened as the
/// drawing is there. Only thin lines count: what the drawing fills with black (hair, a skirt,
/// a pupil) is coloured as the copy has it.
pub fn lined(picture: &Pixels, made: &Pixels) -> Pixels {
    let made = sized(made, picture);
    let (w, h) = (picture.width as usize, picture.height as usize);
    let reach = (w.max(h) * THIN / 1152).max(2);
    let own = light_of(picture);
    let paper = without_lines(&own, reach);
    let least = 0.45 - 0.4 * (USUAL_LINES as f32 / 100.0);
    let thin = |light: &Mat, paper: &Mat| Mat { w, h, c: 1, data: light.data.iter().zip(&paper.data).map(|(v, paper)| if paper - v > least * paper.max(0.05) { 1.0 } else { 0.0 }).collect() };
    let line = thin(&own, &paper);
    // The copy's own lines are put out where they stand beside the drawing's, a pixel or two off.
    let near = widest(&line, reach);
    let light = light_of(&made);
    let drawn = thin(&light, &without_lines(&light, reach));
    let known: Vec<f32> = (0..w * h).map(|at| if line.data[at] > 0.0 || (drawn.data[at] > 0.0 && near.data[at] > 0.0) { 0.0 } else { 1.0 }).collect();
    let colours = Mat { w, h, c: 3, data: made.data.iter().map(|v| f32::from(*v) / 255.0).collect() };
    let filled = crate::motion::fill(&colours, &known);
    let mut out = Vec::with_capacity(w * h * 3);
    for at in 0..w * h {
        // Off the lines the copy is taken as it is: the drawing's faint grain is no line.
        let ink = if known[at] == 0.0 { (own.data[at] / paper.data[at].max(0.02)).clamp(0.0, 1.0) } else { 1.0 };
        for c in 0..3 {
            out.push((filled.data[at * 3 + c] * ink * 255.0).round().clamp(0.0, 255.0) as u8);
        }
    }
    Pixels::new(picture.width, picture.height, 3, out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: Option<[u8; 3]> = Some([255, 0, 0]);
    const BLUE: Option<[u8; 3]> = Some([0, 0, 255]);

    /// White paper with two boxes drawn side by side, sharing a wall at x = 60; the wall has a
    /// break of `broken` pixels in its middle.
    fn boxes(broken: usize) -> Pixels {
        let (w, h) = (120usize, 80usize);
        let mut data = vec![255u8; w * h * 3];
        let mut ink = |x: usize, y: usize| data[(y * w + x) * 3..(y * w + x) * 3 + 3].fill(0);
        for x in 10..110 {
            for t in 0..2 {
                ink(x, 10 + t);
                ink(x, 68 + t);
            }
        }
        for y in 10..70 {
            for t in 0..2 {
                ink(10 + t, y);
                ink(108 + t, y);
                if y < 40 - broken.div_ceil(2) || y >= 40 + broken / 2 {
                    ink(60 + t, y);
                }
            }
        }
        Pixels::new(w as u32, h as u32, 3, data)
    }

    fn dot(x: f32, y: f32, colour: Option<[u8; 3]>) -> (Line, Option<[u8; 3]>) {
        (Line { points: vec![[x / 120.0, y / 80.0]], size: 3.0 / 120.0 }, colour)
    }

    fn asked(strokes: Vec<(Line, Option<[u8; 3]>)>, gap: f64) -> Scribbles {
        Scribbles { strokes, gap, lines: USUAL_LINES }
    }

    fn at(picture: &Pixels, x: usize, y: usize) -> [u8; 3] {
        let i = (y * picture.width as usize + x) * 3;
        [picture.data[i], picture.data[i + 1], picture.data[i + 2]]
    }

    #[test]
    fn the_settings_are_cleaned() {
        let read = |value: Value| Scribbles::clean(value.as_object().unwrap());
        assert_eq!(read(json!({})), Ok(Scribbles { strokes: vec![], gap: 8.0, lines: 50.0 }));
        let sent = json!({"strokes": [{"points": [[0.5, 0.5]], "size": 0.02, "colour": "#ff8000"}, {"points": [[0.1, 0.5]], "size": 0.02, "colour": null}], "gap": 0.0, "lines": 100.0});
        assert_eq!(read(sent.clone()).unwrap().wire(), sent);
        assert_eq!(read(json!({"strokes": [{"points": [[0, 0]], "size": 0.02, "colour": "red"}]})), Err(NO_COLOUR));
        assert_eq!(read(json!({"strokes": 3})), Err(strokes::NO_LIST));
        for wrong in [json!(-1), json!(40.5), json!("8"), json!(true)] {
            assert_eq!(read(json!({"gap": wrong})), Err(NO_GAP));
        }
        for wrong in [json!(-1), json!(101), json!([])] {
            assert_eq!(read(json!({"lines": wrong})), Err(NO_LINES));
        }
    }

    #[test]
    fn an_area_takes_its_strokes_colour_and_the_rest_stays() {
        let picture = boxes(0);
        let made = coloured(&picture, &asked(vec![dot(30.0, 40.0, RED)], 8.0));
        assert_eq!(at(&made, 14, 14), [255, 0, 0], "into the corner");
        assert_eq!(at(&made, 57, 40), [255, 0, 0], "up to the wall");
        assert_eq!((at(&made, 80, 40), at(&made, 3, 3)), ([255; 3], [255; 3]), "no stroke, no colour");
        assert_eq!(at(&made, 10, 40), [0; 3], "the lines stay black");
        let both = coloured(&picture, &asked(vec![dot(30.0, 40.0, RED), dot(80.0, 40.0, BLUE)], 8.0));
        assert_eq!((at(&both, 56, 20), at(&both, 65, 20), at(&both, 3, 40)), ([255, 0, 0], [0, 0, 255], [255; 3]));
        assert_eq!(coloured(&picture, &asked(vec![], 8.0)), picture);
        assert_eq!(coloured(&picture, &asked(vec![dot(30.0, 40.0, None)], 8.0)), picture);
    }

    #[test]
    fn a_break_in_a_line_is_closed_as_wide_as_asked() {
        // 6 pixels of 120 are 50 thousandths: more than the usual 8 (1 pixel), less than 70.
        let picture = boxes(6);
        let leaks = coloured(&picture, &asked(vec![dot(30.0, 40.0, RED)], 0.0));
        assert_eq!(at(&leaks, 90, 20), [255, 0, 0], "open: the colour runs through");
        let mut wide = asked(vec![dot(30.0, 40.0, RED)], 0.0);
        wide.gap = 70.0;
        let shut = coloured(&picture, &wide);
        assert_eq!((at(&shut, 30, 20), at(&shut, 90, 20)), ([255, 0, 0], [255; 3]));
    }

    #[test]
    fn a_stroke_that_strays_over_a_line_does_not_take_the_next_area() {
        let picture = boxes(0);
        // Blue well inside the right box; red's line reaches three pixels past the wall.
        let red = (Line { points: vec![[20.0 / 120.0, 0.5], [62.0 / 120.0, 0.5]], size: 3.0 / 120.0 }, RED);
        let blue = (Line { points: vec![[75.0 / 120.0, 0.5], [100.0 / 120.0, 0.5]], size: 3.0 / 120.0 }, BLUE);
        let made = coloured(&picture, &asked(vec![red, blue], 8.0));
        assert_eq!((at(&made, 64, 40), at(&made, 64, 20), at(&made, 40, 20)), ([0, 0, 255], [0, 0, 255], [255, 0, 0]));
    }

    #[test]
    fn two_strokes_share_one_area_and_strokes_of_one_colour_are_one() {
        let picture = boxes(0);
        let made = coloured(&picture, &asked(vec![dot(20.0, 40.0, RED), dot(50.0, 40.0, BLUE)], 8.0));
        assert_eq!((at(&made, 15, 20), at(&made, 55, 20)), ([255, 0, 0], [0, 0, 255]));
        // Six small dots of red against one of blue: red is counted as one, both are kept.
        let mut many: Vec<_> = (0..6).map(|n| dot(16.0 + n as f32 * 4.0, 60.0, RED)).collect();
        many.push(dot(50.0, 20.0, BLUE));
        let made = coloured(&picture, &asked(many, 8.0));
        assert_eq!((at(&made, 15, 60), at(&made, 55, 15)), ([255, 0, 0], [0, 0, 255]));
    }

    #[test]
    fn shading_stays_and_faint_lines_count_by_the_sensitivity() {
        // Paper with a smooth shade: no line, the colour is darkened as the paper is.
        let shade: Vec<u8> = (0..60 * 40).flat_map(|i| [255 - (i % 60) as u8 * 2; 3]).collect();
        let made = coloured(&Pixels::new(60, 40, 3, shade), &asked(vec![(Line { points: vec![[0.1, 0.5]], size: 0.05 }, RED)], 8.0));
        assert_eq!((at(&made, 0, 5), at(&made, 50, 5)), ([255, 0, 0], [155, 0, 0]));
        // A faint grey wall (light 0.8) stops the colour only when faint lines count.
        let mut grey = boxes(0);
        grey.data.iter_mut().filter(|v| **v == 0).for_each(|v| *v = 204);
        let faint = |lines: f64| at(&coloured(&grey, &Scribbles { strokes: vec![dot(30.0, 40.0, RED)], gap: 0.0, lines }), 90, 40);
        assert_eq!((faint(50.0), faint(100.0)), ([255, 0, 0], [255; 3]));
    }

    #[test]
    fn a_large_picture_is_coloured_as_a_small_one() {
        let small = boxes(0);
        let large = Pixels::new(120 * 20, 80 * 20, 3, (0..80 * 20).flat_map(|y| (0..120 * 20).flat_map(move |x| (0..3).map(move |c| ((y / 20) * 120 + x / 20) * 3 + c))).map(|i| small.data[i]).collect());
        let made = coloured(&large, &asked(vec![dot(30.0, 40.0, RED)], 8.0));
        assert_eq!((made.width, made.height), (2400, 1600));
        assert_eq!((at(&made, 600, 400), at(&made, 1600, 400), at(&made, 205, 800)), ([255, 0, 0], [255; 3], [0; 3]));
    }

    #[test]
    fn another_pictures_colours_go_under_the_drawings_own_lines() {
        let picture = boxes(0);
        // The coloured copy: half the size, its wall two pixels aside, the boxes filled.
        let (w, h) = (60usize, 40usize);
        let mut data = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let inside = (6..54).contains(&x) && (6..34).contains(&y);
                data.extend(if x == 31 && inside { [0, 0, 0] } else if inside && x < 31 { [200, 60, 40] } else if inside { [40, 60, 200] } else { [250, 250, 240] });
            }
        }
        let made = lined(&picture, &Pixels::new(w as u32, h as u32, 3, data));
        let near = |a: [u8; 3], b: [u8; 3]| a.iter().zip(&b).all(|(a, b)| a.abs_diff(*b) <= 12);
        assert!(near(at(&made, 30, 40), [200, 60, 40]) && near(at(&made, 90, 40), [40, 60, 200]), "{:?}", at(&made, 30, 40));
        assert_eq!(at(&made, 60, 40), [0; 3], "the drawing's wall");
        assert!(at(&made, 63, 40).iter().any(|v| *v > 100), "the copy's own wall is gone: {:?}", at(&made, 63, 40));
        assert_eq!((made.width, made.height), (120, 80));
    }

    #[test]
    fn a_place_filled_with_black_takes_the_copys_colour() {
        // A box filled with black, a thin line beside it; the copy has it green, with a fold drawn.
        let paint = |x: usize, y: usize, fill: [u8; 3], fold: bool| {
            let inside = (10..50).contains(&x) && (10..50).contains(&y);
            if x == 60 { [0; 3] } else if inside && fold && x == 30 { [20, 60, 20] } else if inside { fill } else { [255; 3] }
        };
        let picture = |fill, fold| Pixels::new(80, 60, 3, (0..60).flat_map(|y| (0..80).flat_map(move |x| paint(x, y, fill, fold))).collect());
        let made = lined(&picture([0; 3], false), &picture([40, 160, 40], true));
        assert_eq!((at(&made, 20, 30), at(&made, 11, 30)), ([40, 160, 40], [40, 160, 40]), "inside and at its edge");
        assert_eq!(at(&made, 30, 30), [20, 60, 20], "the copy's fold stays: the drawing has no line there");
        assert_eq!((at(&made, 60, 30), at(&made, 70, 30)), ([0; 3], [255; 3]));
    }
}
