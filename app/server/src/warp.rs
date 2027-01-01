//! Warp, a tool of Fix: a puppet warp with no model. The user paints or lassoes the
//! part that moves (the cut-out), places pins on it and drags them; the part is bent as rigidly
//! as it can be (a triangle mesh over the cut-out, as-rigid-as-possible by local and global
//! steps), what it uncovers is filled from around it (motion::fill), and the rest stays as it is.
//! Bones join two pins: the part along a bone stays straight and keeps its length. Two or more
//! poses of the pins make a looping film that goes through them and back, eased at each pose.

use serde_json::{json, Map, Value};

use crate::cv::Mat;
use crate::motion;
use crate::pictures::{self, Pixels};

pub const MOST_SHAPES: usize = 64;
pub const MOST_POINTS: usize = 400;
pub const MOST_PINS: usize = 64;
pub const MOST_POSES: usize = 8;

pub const NOT_READABLE: &str = "The warp's settings are not readable.";
pub const NO_CUT: &str = "Paint or lasso the part that moves first.";
pub const PINS: &str = "Place 1 to 64 pins on the part that moves.";
pub const PIN_INSIDE: &str = "A pin is a point inside the picture.";
pub const PIN_OFF: &str = "Put every pin on the part that moves.";
pub const POSE: &str = "Each pose must keep every pin inside the picture.";
pub const POSES: &str = "A pose video has 2 to 8 poses.";
pub const BONE: &str = "A bone joins two different pins.";

/// How a shape of the cut-out is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Paint {
    Brush,
    Lasso,
    Erase,
}

impl Paint {
    fn name(self) -> &'static str {
        match self {
            Paint::Brush => "brush",
            Paint::Lasso => "lasso",
            Paint::Erase => "erase",
        }
    }
}

/// A shape of the cut-out: a brush or eraser stroke (its width a share of the picture's long
/// side) or a lasso, its points shares of the picture's width and height.
#[derive(Clone, Debug, PartialEq)]
pub struct Shape {
    pub how: Paint,
    pub width: f32,
    pub points: Vec<(f32, f32)>,
}

/// A warp, checked: the cut-out, the pins where they were put, the bones between them, where
/// the pins are dragged (a still) or the poses a film goes through, and the film's settings.
#[derive(Clone, Debug, PartialEq)]
pub struct Warp {
    pub cut: Vec<Shape>,
    pub pins: Vec<(f32, f32)>,
    pub bones: Vec<(usize, usize)>,
    pub to: Vec<(f32, f32)>,
    pub poses: Vec<Vec<(f32, f32)>>,
    pub seconds: u32,
    pub fps: u32,
    pub size: u32,
}

fn inside(value: &Value) -> Option<f32> {
    value.as_f64().filter(|v| v.is_finite() && (0.0..=1.0).contains(v)).map(|v| v as f32)
}

fn point(value: &Value) -> Option<(f32, f32)> {
    match value.as_array().map(Vec::as_slice) {
        Some([x, y]) => Some((inside(x)?, inside(y)?)),
        _ => None,
    }
}

fn points(value: Option<&Value>) -> Option<Vec<(f32, f32)>> {
    value?.as_array()?.iter().map(point).collect()
}

fn shape(value: &Value) -> Result<Shape, String> {
    let one = value.as_object().ok_or(NOT_READABLE)?;
    let how = match one.get("how").and_then(Value::as_str) {
        Some("brush") => Paint::Brush,
        Some("lasso") => Paint::Lasso,
        Some("erase") => Paint::Erase,
        _ => return Err("A part is painted with the brush, lassoed or erased.".into()),
    };
    if how == Paint::Lasso {
        let points = points(one.get("points")).filter(|points| (3..=MOST_POINTS).contains(&points.len())).ok_or("A lasso has 3 to 400 points inside the picture.")?;
        return Ok(Shape { how, width: 0.0, points });
    }
    let width = one.get("width").and_then(Value::as_f64).filter(|w| (1.0..=30.0).contains(w)).ok_or("A brush stroke is 1 to 30 wide.")?;
    let points = points(one.get("points")).filter(|points| (1..=MOST_POINTS).contains(&points.len())).ok_or("A brush stroke has 1 to 400 points inside the picture.")?;
    Ok(Shape { how, width: width as f32 / 100.0, points })
}

fn whole(given: &Map<String, Value>, key: &str, fallback: f64, allowed: &[f64], why: &str) -> Result<u32, String> {
    match given.get(key) {
        None => Ok(fallback as u32),
        Some(value) => value.as_f64().filter(|v| allowed.contains(v)).map(|v| v as u32).ok_or_else(|| why.to_string()),
    }
}

/// The warp a page sent, checked: {cut: [{how: brush, erase or lasso, width 1–30 (brush and
/// erase), points [[x, y], …]}] at most 64, pins: [[x, y], …] 1 to 64 on the cut-out, bones:
/// [[a, b], …] pins' indices, to: [[x, y], …] one for each pin (a still: left out, the pins stay)
/// or, for a `film`, poses: 2 to 8 such lists with seconds 2–12, fps 24 or 30, size 720, 1080
/// or 0. Every point is a share of the picture's width and height, 0 to 1. Whether the pins
/// lie on the cut-out is checked when it is drawn (Warping::new).
pub fn clean(value: Option<&Value>, film: bool) -> Result<Warp, String> {
    let given = value.and_then(Value::as_object).ok_or(NOT_READABLE)?;
    let cut = match given.get("cut") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(list)) if list.len() <= MOST_SHAPES => list.iter().map(shape).collect::<Result<Vec<_>, _>>()?,
        Some(Value::Array(_)) => return Err("Paint at most 64 strokes and lassos.".into()),
        Some(_) => return Err(NOT_READABLE.into()),
    };
    if !cut.iter().any(|shape| shape.how != Paint::Erase) {
        return Err(NO_CUT.into());
    }
    let pins = match given.get("pins").and_then(Value::as_array) {
        Some(list) if (1..=MOST_PINS).contains(&list.len()) => list.iter().map(point).collect::<Option<Vec<_>>>().ok_or(PIN_INSIDE)?,
        _ => return Err(PINS.into()),
    };
    let bones = match given.get("bones") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(list)) if list.len() <= MOST_PINS => list
            .iter()
            .map(|bone| {
                let pair = bone.as_array().filter(|pair| pair.len() == 2)?;
                let index = |value: &Value| value.as_u64().map(|v| v as usize).filter(|v| *v < pins.len());
                let (a, b) = (index(&pair[0])?, index(&pair[1])?);
                (a != b).then_some((a.min(b), a.max(b)))
            })
            .collect::<Option<Vec<_>>>()
            .ok_or(BONE)?,
        Some(_) => return Err("Join at most 64 bones.".into()),
    };
    let pose = |value: &Value| points(Some(value)).filter(|pose| pose.len() == pins.len());
    let (to, poses) = if film {
        let poses = match given.get("poses").and_then(Value::as_array) {
            Some(list) if (2..=MOST_POSES).contains(&list.len()) => list.iter().map(pose).collect::<Option<Vec<_>>>().ok_or(POSE)?,
            _ => return Err(POSES.into()),
        };
        (pins.clone(), poses)
    } else {
        let to = match given.get("to") {
            None | Some(Value::Null) => pins.clone(),
            Some(value) => pose(value).ok_or(POSE)?,
        };
        (to, Vec::new())
    };
    let seconds = whole(given, "seconds", 4.0, &[2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0], "A pose video is 2 to 12 seconds long.")?;
    let fps = whole(given, "fps", 24.0, &[24.0, 30.0], "A pin film has 24 or 30 frames a second.")?;
    let size = whole(given, "size", 1080.0, &[0.0, 720.0, 1080.0], "The video size is 720, 1080 or the picture's own.")?;
    Ok(Warp { cut, pins, bones, to, poses, seconds, fps, size })
}

fn short(v: f32) -> f64 {
    (f64::from(v) * 1e4).round() / 1e4
}

fn points_wire(points: &[(f32, f32)]) -> Value {
    Value::Array(points.iter().map(|(x, y)| json!([short(*x), short(*y)])).collect())
}

impl Warp {
    /// As kept in a version's params: a still's warp, or a film's with its poses and settings.
    pub fn wire(&self, film: bool) -> Value {
        let cut: Vec<Value> = self
            .cut
            .iter()
            .map(|shape| {
                let mut one = json!({"how": shape.how.name(), "points": points_wire(&shape.points)});
                if shape.how != Paint::Lasso {
                    one["width"] = json!((f64::from(shape.width) * 1000.0).round() / 10.0);
                }
                one
            })
            .collect();
        let bones: Vec<Value> = self.bones.iter().map(|(a, b)| json!([a, b])).collect();
        let mut wire = json!({"cut": cut, "pins": points_wire(&self.pins), "bones": bones});
        if film {
            wire["poses"] = Value::Array(self.poses.iter().map(|pose| points_wire(pose)).collect());
            wire["seconds"] = json!(self.seconds);
            wire["fps"] = json!(self.fps);
            wire["size"] = json!(self.size);
        } else {
            wire["to"] = points_wire(&self.to);
        }
        wire
    }

    pub fn frames(&self) -> usize {
        (self.seconds * self.fps) as usize
    }
}

/// The cut-out drawn at `w` × `h`: how much of each pixel moves, 0 to 1. Shapes are drawn in
/// order: a brush adds a round-ended band (its edge smoothed over a pixel), a lasso fills what
/// it encloses (even-odd, by pixel centres), an eraser takes a band away.
pub fn mask(cut: &[Shape], w: usize, h: usize) -> Vec<f32> {
    let mut out = vec![0.0f32; w * h];
    let long = w.max(h) as f32;
    for shape in cut {
        let points: Vec<(f32, f32)> = shape.points.iter().map(|(x, y)| (x * w as f32, y * h as f32)).collect();
        if shape.how == Paint::Lasso {
            for y in 0..h {
                let centre = y as f32 + 0.5;
                let mut crossings: Vec<f32> = Vec::new();
                for (i, &(ax, ay)) in points.iter().enumerate() {
                    let (bx, by) = points[(i + 1) % points.len()];
                    if (ay <= centre && centre < by) || (by <= centre && centre < ay) {
                        crossings.push(ax + (centre - ay) / (by - ay) * (bx - ax));
                    }
                }
                crossings.sort_by(f32::total_cmp);
                for pair in crossings.chunks(2) {
                    if let [from, to] = pair {
                        let first = ((from - 0.5).ceil().max(0.0) as usize).min(w);
                        let last = ((to - 0.5).ceil().max(0.0) as usize).clamp(first, w);
                        for value in &mut out[y * w + first..y * w + last] {
                            *value = 1.0;
                        }
                    }
                }
            }
            continue;
        }
        let r = (shape.width * long / 2.0).max(0.5);
        let segments: Vec<((f32, f32), (f32, f32))> = if points.len() == 1 { vec![(points[0], points[0])] } else { points.windows(2).map(|pair| (pair[0], pair[1])).collect() };
        for ((ax, ay), (bx, by)) in segments {
            let (dx, dy) = (bx - ax, by - ay);
            let length = (dx * dx + dy * dy).sqrt();
            let (ux, uy) = if length > 1e-6 { (dx / length, dy / length) } else { (1.0, 0.0) };
            let x0 = (ax.min(bx) - r - 1.0).floor().max(0.0) as usize;
            let x1 = ((ax.max(bx) + r + 1.0).ceil().max(0.0) as usize).min(w);
            let y0 = (ay.min(by) - r - 1.0).floor().max(0.0) as usize;
            let y1 = ((ay.max(by) + r + 1.0).ceil().max(0.0) as usize).min(h);
            for y in y0..y1 {
                for x in x0..x1 {
                    let (px, py) = (x as f32 + 0.5 - ax, y as f32 + 0.5 - ay);
                    let along = (px * ux + py * uy).clamp(0.0, length);
                    let (ex, ey) = (px - along * ux, py - along * uy);
                    let cover = (r - (ex * ex + ey * ey).sqrt() + 0.5).clamp(0.0, 1.0);
                    let value = &mut out[y * w + x];
                    *value = if shape.how == Paint::Erase { value.min(1.0 - cover) } else { value.max(cover) };
                }
            }
        }
    }
    out
}

/// How many cells the mesh has across the cut-out's longer side.
const CELLS: f64 = 32.0;
/// How strongly a pin holds the mesh, against the mesh's own stiffness (1 an edge).
const PIN_HOLD: f64 = 1000.0;
/// How strongly a point along a bone holds: enough to keep the bone straight, less than a pin.
const BONE_HOLD: f64 = 300.0;
/// How strongly a piece of the cut-out with no pin on it holds its place.
const STILL_HOLD: f64 = 1000.0;

/// A triangle mesh over the cut-out: a grid of square cells, those the cut-out touches, each cut
/// into two triangles; the vertices numbered row by row, so that the system is banded.
#[derive(Clone, Debug)]
struct Mesh {
    rest: Vec<(f64, f64)>,
    triangles: Vec<[usize; 3]>,
    origin: (f64, f64),
    cell: f64,
    columns: usize,
    rows: usize,
    /// For each cell (row by row) whether it is in the mesh.
    used: Vec<bool>,
    /// The vertex at each grid point, row by row.
    at: Vec<Option<usize>>,
}

impl Mesh {
    fn over(mask: &[f32], w: usize, h: usize) -> Option<Mesh> {
        let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0, 0);
        for y in 0..h {
            for x in 0..w {
                if mask[y * w + x] > 0.0 {
                    (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x + 1), y1.max(y + 1));
                }
            }
        }
        if x0 == usize::MAX {
            return None;
        }
        let cell = (((x1 - x0).max(y1 - y0) as f64 / CELLS).ceil()).max(2.0) as usize;
        let (columns, rows) = ((x1 - x0).div_ceil(cell), (y1 - y0).div_ceil(cell));
        let mut used = vec![false; columns * rows];
        for y in y0..y1 {
            for x in x0..x1 {
                if mask[y * w + x] > 0.0 {
                    used[((y - y0) / cell) * columns + (x - x0) / cell] = true;
                }
            }
        }
        let mut at = vec![None; (columns + 1) * (rows + 1)];
        let mut rest = Vec::new();
        for j in 0..=rows {
            for i in 0..=columns {
                let touches = [(i.wrapping_sub(1), j.wrapping_sub(1)), (i, j.wrapping_sub(1)), (i.wrapping_sub(1), j), (i, j)]
                    .iter()
                    .any(|&(ci, cj)| ci < columns && cj < rows && used[cj * columns + ci]);
                if touches {
                    at[j * (columns + 1) + i] = Some(rest.len());
                    rest.push(((x0 + i * cell) as f64, (y0 + j * cell) as f64));
                }
            }
        }
        let mut triangles = Vec::new();
        for j in 0..rows {
            for i in 0..columns {
                if used[j * columns + i] {
                    let v = |i: usize, j: usize| at[j * (columns + 1) + i].expect("a used cell's corners are vertices");
                    let (a, b, c, d) = (v(i, j), v(i + 1, j), v(i, j + 1), v(i + 1, j + 1));
                    triangles.push([a, b, d]);
                    triangles.push([a, d, c]);
                }
            }
        }
        Some(Mesh { rest, triangles, origin: (x0 as f64, y0 as f64), cell: cell as f64, columns, rows, used, at })
    }

    /// The point (x, y) in pixels as weights of the corners of the triangle it falls in, or
    /// None where no cell of the mesh is.
    fn locate(&self, x: f64, y: f64) -> Option<[(usize, f64); 3]> {
        let u = (x - self.origin.0) / self.cell;
        let v = (y - self.origin.1) / self.cell;
        if u < 0.0 || v < 0.0 {
            return None;
        }
        // A point on the far edge of the last cell is in that cell.
        let (i, j) = ((u.floor() as usize).min(self.columns - 1), (v.floor() as usize).min(self.rows - 1));
        if u > self.columns as f64 || v > self.rows as f64 || !self.used[j * self.columns + i] {
            return None;
        }
        let (u, v) = ((u - i as f64).clamp(0.0, 1.0), (v - j as f64).clamp(0.0, 1.0));
        let corner = |di: usize, dj: usize| self.at[(j + dj) * (self.columns + 1) + i + di].expect("a used cell's corners are vertices");
        let (a, b, c, d) = (corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1));
        Some(if u >= v { [(a, 1.0 - u), (b, u - v), (d, v)] } else { [(a, 1.0 - v), (d, u), (c, v - u)] })
    }

    /// The pieces of the mesh, joined where triangles share a vertex: each vertex's piece.
    fn pieces(&self) -> Vec<usize> {
        let mut parent: Vec<usize> = (0..self.rest.len()).collect();
        fn root(parent: &mut [usize], mut i: usize) -> usize {
            while parent[i] != i {
                parent[i] = parent[parent[i]];
                i = parent[i];
            }
            i
        }
        for triangle in &self.triangles {
            for k in 1..3 {
                let (a, b) = (root(&mut parent, triangle[0]), root(&mut parent, triangle[k]));
                parent[a] = b;
            }
        }
        (0..self.rest.len()).map(|i| root(&mut parent, i)).collect()
    }
}

/// A symmetric positive definite banded matrix, factored (Cholesky): `band` below the diagonal.
struct Banded {
    n: usize,
    band: usize,
    /// Row i holds the entries (i, i − band) … (i, i).
    data: Vec<f64>,
}

impl Banded {
    fn new(n: usize, band: usize) -> Banded {
        Banded { n, band, data: vec![0.0; n * (band + 1)] }
    }

    fn at(&mut self, i: usize, j: usize) -> &mut f64 {
        let (i, j) = if i >= j { (i, j) } else { (j, i) };
        &mut self.data[i * (self.band + 1) + self.band - (i - j)]
    }

    fn get(&self, i: usize, j: usize) -> f64 {
        self.data[i * (self.band + 1) + self.band - (i - j)]
    }

    fn factor(&mut self) -> Result<(), String> {
        for i in 0..self.n {
            for j in i.saturating_sub(self.band)..=i {
                let mut sum = self.get(i, j);
                for k in i.saturating_sub(self.band).max(j.saturating_sub(self.band))..j {
                    sum -= self.get(i, k) * self.get(j, k);
                }
                if i == j {
                    if sum <= 1e-12 {
                        return Err("The part could not be bent: place the pins further apart.".into());
                    }
                    *self.at(i, i) = sum.sqrt();
                } else {
                    *self.at(i, j) = sum / self.get(j, j);
                }
            }
        }
        Ok(())
    }

    fn solve(&self, b: &mut [f64]) {
        for i in 0..self.n {
            let mut sum = b[i];
            for (k, value) in b.iter().enumerate().take(i).skip(i.saturating_sub(self.band)) {
                sum -= self.get(i, k) * value;
            }
            b[i] = sum / self.get(i, i);
        }
        for i in (0..self.n).rev() {
            let mut sum = b[i];
            for (k, value) in b.iter().enumerate().take((i + self.band + 1).min(self.n)).skip(i + 1) {
                sum -= self.get(k, i) * value;
            }
            b[i] = sum / self.get(i, i);
        }
    }
}

/// A held point: a place on the mesh (corner weights) and how strongly it holds.
#[derive(Clone, Debug)]
struct Hold {
    corners: [(usize, f64); 3],
    strength: f64,
}

/// The as-rigid-as-possible solver of a mesh with its held points (pins, points along bones and
/// the corners of pieces with no pin): the energy of each triangle's edges against a rotation of
/// its rest edges, plus each hold's pull to its place, by turns of best rotations (local) and a
/// banded solve (global), the factor made once.
struct Solver {
    mesh: Mesh,
    holds: Vec<Hold>,
    factor: Banded,
    now: Vec<(f64, f64)>,
}

impl Solver {
    fn new(mesh: Mesh, holds: Vec<Hold>) -> Result<Solver, String> {
        let n = mesh.rest.len();
        let mut band = 0;
        for triangle in &mesh.triangles {
            for a in triangle {
                for b in triangle {
                    band = band.max(a.abs_diff(*b));
                }
            }
        }
        for hold in &holds {
            for (a, _) in hold.corners {
                for (b, _) in hold.corners {
                    band = band.max(a.abs_diff(b));
                }
            }
        }
        let mut matrix = Banded::new(n, band);
        for triangle in &mesh.triangles {
            for k in 0..3 {
                let (a, b) = (triangle[k], triangle[(k + 1) % 3]);
                *matrix.at(a, a) += 1.0;
                *matrix.at(b, b) += 1.0;
                *matrix.at(a, b) -= 1.0;
            }
        }
        // A hold adds strength · w wᵀ: each entry of the symmetric matrix once, from (a, b) with
        // a ≥ b (a corner weighed 0 adds nothing).
        for hold in &holds {
            for (a, wa) in hold.corners {
                for (b, wb) in hold.corners {
                    if a >= b {
                        *matrix.at(a, b) += hold.strength * wa * wb;
                    }
                }
            }
        }
        matrix.factor()?;
        let now = mesh.rest.clone();
        Ok(Solver { mesh, holds, factor: matrix, now })
    }

    /// The mesh posed with each hold pulled to its place in `targets`, from where it was last: at
    /// least `turns` turns, and on until no corner moves by a thousandth of a pixel (at most
    /// MOST_TURNS), so that a pose comes out the same whatever it was reached from.
    fn pose(&mut self, targets: &[(f64, f64)], turns: usize) -> &[(f64, f64)] {
        let n = self.mesh.rest.len();
        for turn in 0..MOST_TURNS {
            let mut bx = vec![0.0f64; n];
            let mut by = vec![0.0f64; n];
            for triangle in &self.mesh.triangles {
                // Local: the rotation that best takes the rest edges to the current ones.
                let (mut dot, mut cross) = (0.0, 0.0);
                for k in 0..3 {
                    let (a, b) = (triangle[k], triangle[(k + 1) % 3]);
                    let (ex, ey) = (self.mesh.rest[a].0 - self.mesh.rest[b].0, self.mesh.rest[a].1 - self.mesh.rest[b].1);
                    let (fx, fy) = (self.now[a].0 - self.now[b].0, self.now[a].1 - self.now[b].1);
                    dot += fx * ex + fy * ey;
                    cross += fy * ex - fx * ey;
                }
                let angle = cross.atan2(dot);
                let (s, c) = angle.sin_cos();
                for k in 0..3 {
                    let (a, b) = (triangle[k], triangle[(k + 1) % 3]);
                    let (ex, ey) = (self.mesh.rest[a].0 - self.mesh.rest[b].0, self.mesh.rest[a].1 - self.mesh.rest[b].1);
                    let (rx, ry) = (c * ex - s * ey, s * ex + c * ey);
                    bx[a] += rx;
                    by[a] += ry;
                    bx[b] -= rx;
                    by[b] -= ry;
                }
            }
            for (hold, &(tx, ty)) in self.holds.iter().zip(targets) {
                for (a, weight) in hold.corners {
                    bx[a] += hold.strength * weight * tx;
                    by[a] += hold.strength * weight * ty;
                }
            }
            // Global: the positions that best meet those rotations and the holds.
            self.factor.solve(&mut bx);
            self.factor.solve(&mut by);
            let next: Vec<(f64, f64)> = bx.into_iter().zip(by).collect();
            let moved = next.iter().zip(&self.now).map(|(a, b)| (a.0 - b.0).abs().max((a.1 - b.1).abs())).fold(0.0, f64::max);
            self.now = next;
            if turn + 1 >= turns && moved < SETTLED {
                break;
            }
        }
        &self.now
    }
}

/// How many turns a still takes from rest at least, and a film's frame from the frame before;
/// how many at most, and how little the mesh moves in a turn when it has settled, in pixels.
pub const STILL_TURNS: usize = 20;
pub const FRAME_TURNS: usize = 4;
const MOST_TURNS: usize = 2000;
const SETTLED: f64 = 1e-3;

/// A picture made ready to be warped at one size: the part's colours, the cut-out, the picture
/// with the part taken out and filled from around it, and the solver of the mesh with its pins.
pub struct Warping {
    w: usize,
    h: usize,
    /// 3 channels, or 4 with the picture's alpha, the colours then by how much they are seen.
    picture: Mat,
    /// The colours of a picture with an alpha as they were, for where nothing is seen.
    under: Option<Vec<u8>>,
    mask: Vec<f32>,
    background: Mat,
    solver: Solver,
    /// The pins and bones, as held points: for each, how its place follows from the pins'.
    follows: Vec<Follow>,
    pins: Vec<(f32, f32)>,
    bones: Vec<(usize, usize)>,
}

/// How many rounds the bones are set to their lengths in: enough for a chain of a few.
const BONE_ROUNDS: usize = 40;

/// The pins at `placed` moved, each bone in turn, so that every bone has its length at `rest`
/// again: both ends move alike along the bone, a pin with no bone stays where it is put.
pub fn boned(rest: &[(f64, f64)], bones: &[(usize, usize)], placed: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut placed = placed.to_vec();
    if bones.is_empty() {
        return placed;
    }
    for _ in 0..BONE_ROUNDS {
        for &(a, b) in bones {
            let length = ((rest[b].0 - rest[a].0).powi(2) + (rest[b].1 - rest[a].1).powi(2)).sqrt();
            let (dx, dy) = (placed[b].0 - placed[a].0, placed[b].1 - placed[a].1);
            let now = (dx * dx + dy * dy).sqrt();
            // Two pins dragged onto one spot keep the bone's direction at rest.
            let (ux, uy) = if now > 1e-9 { (dx / now, dy / now) } else if length > 1e-9 { ((rest[b].0 - rest[a].0) / length, (rest[b].1 - rest[a].1) / length) } else { (1.0, 0.0) };
            let half = (now - length) / 2.0;
            placed[a] = (placed[a].0 + ux * half, placed[a].1 + uy * half);
            placed[b] = (placed[b].0 - ux * half, placed[b].1 - uy * half);
        }
    }
    placed
}

/// How a held point's place follows from the pins': a pin's own place, or a point of a bone
/// between two pins, `share` of the way from the first, the bone kept at its rest length.
#[derive(Clone, Copy, Debug)]
enum Follow {
    Pin(usize),
    Bone { a: usize, b: usize, share: f64, length: f64 },
}

impl Warping {
    /// The picture (and its alpha) at `size`, with its cut-out, pins and bones, made ready.
    pub fn new(picture: &Pixels, alpha: Option<&[u8]>, warp: &Warp, size: (u32, u32)) -> Result<Warping, String> {
        let (w, h) = (size.0 as usize, size.1 as usize);
        let resized = |pixels: &Pixels| {
            if (pixels.width, pixels.height) == size {
                pixels.clone()
            } else {
                pictures::resize(pixels, size.0, size.1, pictures::Filter::Lanczos, [0.0, 0.0, f64::from(pixels.width), f64::from(pixels.height)])
            }
        };
        let (rgb, alpha) = match alpha {
            Some(alpha) => crate::export::resized(picture, Some(alpha), size.0, size.1),
            None => (resized(picture), None),
        };
        let c = if alpha.is_some() { 4 } else { 3 };
        let mut values = Mat::new(w, h, c);
        for i in 0..w * h {
            for k in 0..3 {
                values.data[i * c + k] = f32::from(rgb.data[i * 3 + k]) / 255.0;
            }
            // Mixed by how much each pixel is seen: the colour under a clear one stays out of the edge.
            if let Some(alpha) = &alpha {
                let seen = f32::from(alpha[i]) / 255.0;
                values.data[i * c..i * c + 3].iter_mut().for_each(|value| *value *= seen);
                values.data[i * c + 3] = seen;
            }
        }
        let mask = mask(&warp.cut, w, h);
        let mesh = Mesh::over(&mask, w, h).ok_or(NO_CUT)?;
        let pixel = |(x, y): (f32, f32)| (f64::from(x) * w as f64, f64::from(y) * h as f64);
        let mut holds = Vec::new();
        let mut follows = Vec::new();
        for (index, &pin) in warp.pins.iter().enumerate() {
            let (x, y) = pixel(pin);
            let (px, py) = ((x as usize).min(w - 1), (y as usize).min(h - 1));
            if mask[py * w + px] <= 0.0 {
                return Err(PIN_OFF.into());
            }
            let corners = mesh.locate(x, y).ok_or(PIN_OFF)?;
            holds.push(Hold { corners, strength: PIN_HOLD });
            follows.push(Follow::Pin(index));
        }
        for &(a, b) in &warp.bones {
            let (from, to) = (pixel(warp.pins[a]), pixel(warp.pins[b]));
            let length = ((to.0 - from.0).powi(2) + (to.1 - from.1).powi(2)).sqrt();
            let steps = (length / mesh.cell).ceil() as usize;
            for step in 1..steps {
                let share = step as f64 / steps as f64;
                let (x, y) = (from.0 + (to.0 - from.0) * share, from.1 + (to.1 - from.1) * share);
                let (px, py) = ((x as usize).min(w - 1), (y as usize).min(h - 1));
                // Only where the bone runs over the part.
                if mask[py * w + px] <= 0.0 {
                    continue;
                }
                if let Some(corners) = mesh.locate(x, y) {
                    holds.push(Hold { corners, strength: BONE_HOLD });
                    follows.push(Follow::Bone { a, b, share, length });
                }
            }
        }
        // A piece of the cut-out with no pin on it stays where it is.
        let pieces = mesh.pieces();
        let pinned: std::collections::HashSet<usize> = holds.iter().map(|hold| pieces[hold.corners[0].0]).collect();
        for (vertex, piece) in pieces.iter().enumerate() {
            if !pinned.contains(piece) {
                holds.push(Hold { corners: [(vertex, 1.0), (vertex, 0.0), (vertex, 0.0)], strength: STILL_HOLD });
            }
        }
        let known: Vec<f32> = mask.iter().map(|m| 1.0 - m).collect();
        let background = motion::fill(&values, &known);
        let solver = Solver::new(mesh, holds)?;
        let under = alpha.is_some().then_some(rgb.data);
        Ok(Warping { w, h, under, picture: values, mask, background, solver, follows, pins: warp.pins.clone(), bones: warp.bones.clone() })
    }

    /// Where every held point goes for the pins at `pose` (shares of the picture): the pins first
    /// moved so that each bone keeps its length.
    fn targets(&self, pose: &[(f32, f32)]) -> Vec<(f64, f64)> {
        let pixel = |(x, y): (f32, f32)| (f64::from(x) * self.w as f64, f64::from(y) * self.h as f64);
        let rest: Vec<(f64, f64)> = self.pins.iter().map(|&pin| pixel(pin)).collect();
        let placed = boned(&rest, &self.bones, &pose.iter().map(|&pin| pixel(pin)).collect::<Vec<_>>());
        let pixel = |index: usize| placed[index];
        let mut targets: Vec<(f64, f64)> = self
            .follows
            .iter()
            .map(|follow| match *follow {
                Follow::Pin(index) => pixel(index),
                Follow::Bone { a, b, share, length } => {
                    let (from, to) = (pixel(a), pixel(b));
                    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
                    let now = (dx * dx + dy * dy).sqrt();
                    let middle = ((from.0 + to.0) / 2.0, (from.1 + to.1) / 2.0);
                    let (ux, uy) = if now > 1e-9 { (dx / now, dy / now) } else { (1.0, 0.0) };
                    (middle.0 + ux * (share - 0.5) * length, middle.1 + uy * (share - 0.5) * length)
                }
            })
            .collect();
        // The still pieces: each corner held at its rest place.
        for hold in &self.solver.holds[self.follows.len()..] {
            targets.push(self.solver.mesh.rest[hold.corners[0].0]);
        }
        targets
    }

    /// The picture with the pins at `pose`, by `turns` solver turns from the last pose.
    pub fn posed(&mut self, pose: &[(f32, f32)], turns: usize) -> (Pixels, Option<Vec<u8>>) {
        let targets = self.targets(pose);
        let now = self.solver.pose(&targets, turns).to_vec();
        self.render(&now)
    }

    /// The mesh at `now` drawn over the filled picture: each output pixel inside a bent
    /// triangle takes the part's colour from where it was, by the cut-out's share there.
    fn render(&self, now: &[(f64, f64)]) -> (Pixels, Option<Vec<u8>>) {
        let (w, h, c) = (self.w, self.h, self.picture.c);
        let mut out = self.background.clone();
        let mut done = vec![false; w * h];
        let rest = &self.solver.mesh.rest;
        let cut = Mat { w, h, c: 1, data: self.mask.clone() };
        for triangle in &self.solver.mesh.triangles {
            let [p0, p1, p2] = triangle.map(|i| now[i]);
            let area = (p1.0 - p0.0) * (p2.1 - p0.1) - (p2.0 - p0.0) * (p1.1 - p0.1);
            if area.abs() < 1e-9 {
                continue;
            }
            let x0 = p0.0.min(p1.0).min(p2.0).floor().max(0.0) as usize;
            let x1 = (p0.0.max(p1.0).max(p2.0).ceil().max(0.0) as usize).min(w);
            let y0 = p0.1.min(p1.1).min(p2.1).floor().max(0.0) as usize;
            let y1 = (p0.1.max(p1.1).max(p2.1).ceil().max(0.0) as usize).min(h);
            let [r0, r1, r2] = triangle.map(|i| rest[i]);
            for y in y0..y1 {
                for x in x0..x1 {
                    if done[y * w + x] {
                        continue;
                    }
                    let (px, py) = (x as f64 + 0.5, y as f64 + 0.5);
                    let l1 = ((px - p0.0) * (p2.1 - p0.1) - (p2.0 - p0.0) * (py - p0.1)) / area;
                    let l2 = ((p1.0 - p0.0) * (py - p0.1) - (px - p0.0) * (p1.1 - p0.1)) / area;
                    let l0 = 1.0 - l1 - l2;
                    if l0 < -1e-9 || l1 < -1e-9 || l2 < -1e-9 {
                        continue;
                    }
                    done[y * w + x] = true;
                    let sx = (l0 * r0.0 + l1 * r1.0 + l2 * r2.0) as f32 - 0.5;
                    let sy = (l0 * r0.1 + l1 * r1.1 + l2 * r2.1) as f32 - 0.5;
                    let a = sample(&cut, sx, sy, 0);
                    if a <= 0.0 {
                        continue;
                    }
                    for k in 0..c {
                        let at = (y * w + x) * c + k;
                        out.data[at] = out.data[at] * (1.0 - a) + sample(&self.picture, sx, sy, k) * a;
                    }
                }
            }
        }
        let byte = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
        let rgb = (0..w * h)
            .flat_map(|i| (0..3).map(move |k| (i, k)))
            .map(|(i, k)| match &self.under {
                Some(under) if byte(out.data[i * c + 3]) == 0 => under[i * 3 + k],
                Some(_) => byte(out.data[i * c + k] / out.data[i * c + 3]),
                None => byte(out.data[i * c + k]),
            })
            .collect();
        let alpha = (c == 4).then(|| (0..w * h).map(|i| byte(out.data[i * c + 3])).collect());
        (Pixels::new(w as u32, h as u32, 3, rgb), alpha)
    }
}

/// A plane or picture read between pixels (bilinear); outside it, nothing.
fn sample(m: &Mat, x: f32, y: f32, k: usize) -> f32 {
    if x < -0.5 || y < -0.5 || x > m.w as f32 - 0.5 || y > m.h as f32 - 0.5 {
        return 0.0;
    }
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

/// The pins' places at frame `i` of `count`: through the poses and back, each step eased in and
/// out, so the loop has no seam and the film rests a moment at each pose.
pub fn pose_at(poses: &[Vec<(f32, f32)>], i: usize, count: usize) -> Vec<(f32, f32)> {
    let n = poses.len();
    if n < 2 {
        return poses.first().cloned().unwrap_or_default();
    }
    let steps = 2 * (n - 1);
    let u = (i % count.max(1)) as f64 / count.max(1) as f64 * steps as f64;
    let step = (u.floor() as usize).min(steps - 1);
    let t = u - step as f64;
    let eased = ((1.0 - (std::f64::consts::PI * t).cos()) / 2.0) as f32;
    let (from, to) = if step < n - 1 { (step, step + 1) } else { (steps - step, steps - step - 1) };
    poses[from].iter().zip(&poses[to]).map(|(a, b)| (a.0 + (b.0 - a.0) * eased, a.1 + (b.1 - a.1) * eased)).collect()
}

/// The film's frames, one after another: each pose solved from the one before.
pub struct Frames<'a> {
    warping: &'a mut Warping,
    poses: &'a [Vec<(f32, f32)>],
    count: usize,
    next: usize,
}

impl Warping {
    /// The frames of a film of `count` frames going through `poses` and back.
    pub fn film<'a>(&'a mut self, poses: &'a [Vec<(f32, f32)>], count: usize) -> Frames<'a> {
        Frames { warping: self, poses, count, next: 0 }
    }
}

impl Iterator for Frames<'_> {
    type Item = Pixels;

    fn next(&mut self) -> Option<Pixels> {
        if self.next >= self.count {
            return None;
        }
        let pose = pose_at(self.poses, self.next, self.count);
        let turns = if self.next == 0 { STILL_TURNS } else { FRAME_TURNS };
        self.next += 1;
        Some(self.warping.posed(&pose, turns).0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A grey picture with a red square (x 40..80, y 30..70) on 160 × 120.
    fn scene() -> Pixels {
        let (w, h) = (160usize, 120usize);
        let mut data = vec![0u8; w * h * 3];
        for y in 0..h {
            for x in 0..w {
                let red = (40..80).contains(&x) && (30..70).contains(&y);
                data[(y * w + x) * 3..][..3].copy_from_slice(&if red { [220, 30, 30] } else { [90, 110, 130] });
            }
        }
        Pixels::new(w as u32, h as u32, 3, data)
    }

    /// The lasso of the red square, a little larger, in shares.
    fn square_cut() -> Value {
        json!([{"how": "lasso", "points": [[36.0 / 160.0, 26.0 / 120.0], [84.0 / 160.0, 26.0 / 120.0], [84.0 / 160.0, 74.0 / 120.0], [36.0 / 160.0, 74.0 / 120.0]]}])
    }

    fn share(x: f32, y: f32) -> Value {
        json!([x / 160.0, y / 120.0])
    }

    fn red(frame: &Pixels) -> (f32, f32, f32) {
        let (mut sx, mut sy, mut n) = (0.0f32, 0.0f32, 0.0f32);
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
        (sx / n.max(1.0), sy / n.max(1.0), n)
    }

    fn warped(warp: Value) -> Pixels {
        let warp = clean(Some(&warp), false).unwrap();
        let picture = scene();
        let mut warping = Warping::new(&picture, None, &warp, (160, 120)).unwrap();
        warping.posed(&warp.to, STILL_TURNS).0
    }

    #[test]
    fn settings_checked() {
        let good = json!({"cut": square_cut(), "pins": [share(60.0, 50.0)]});
        let warp = clean(Some(&good), false).unwrap();
        assert_eq!(warp.to, warp.pins);
        assert_eq!((warp.seconds, warp.fps, warp.size, warp.poses.len()), (4, 24, 1080, 0));
        let with = |key: &str, value: Value| {
            let mut given = good.clone();
            given[key] = value;
            clean(Some(&given), false)
        };
        let film = |value: Value| {
            let mut given = good.clone();
            given["poses"] = value;
            clean(Some(&given), true)
        };
        for (value, said) in [
            (None, NOT_READABLE),
            (Some(json!("all")), NOT_READABLE),
            (Some(json!({"pins": [[0.5, 0.5]]})), NO_CUT),
            (Some(json!({"cut": [], "pins": [[0.5, 0.5]]})), NO_CUT),
            (Some(json!({"cut": [{"how": "erase", "width": 5, "points": [[0.5, 0.5]]}], "pins": [[0.5, 0.5]]})), NO_CUT),
        ] {
            assert_eq!(clean(value.as_ref(), false), Err(said.to_string()), "{value:?}");
        }
        let stroke = |how: &str, width: f64, points: Value| json!([{"how": how, "width": width, "points": points}]);
        for (cut, said) in [
            (stroke("spray", 5.0, json!([[0.5, 0.5]])), "A part is painted with the brush, lassoed or erased."),
            (stroke("brush", 0.5, json!([[0.5, 0.5]])), "A brush stroke is 1 to 30 wide."),
            (stroke("brush", 31.0, json!([[0.5, 0.5]])), "A brush stroke is 1 to 30 wide."),
            (stroke("brush", 5.0, json!([])), "A brush stroke has 1 to 400 points inside the picture."),
            (stroke("brush", 5.0, json!([[0.5, 1.2]])), "A brush stroke has 1 to 400 points inside the picture."),
            (stroke("brush", 5.0, json!(vec![[0.5, 0.5]; 401])), "A brush stroke has 1 to 400 points inside the picture."),
            (stroke("lasso", 0.0, json!([[0.1, 0.1], [0.2, 0.2]])), "A lasso has 3 to 400 points inside the picture."),
            (stroke("lasso", 0.0, json!([[0.1, 0.1], [0.2, 0.2], [-0.1, 0.3]])), "A lasso has 3 to 400 points inside the picture."),
            (json!(vec![json!({"how": "brush", "width": 5, "points": [[0.5, 0.5]]}); 65]), "Paint at most 64 strokes and lassos."),
            (json!({"how": "brush"}), NOT_READABLE),
            (json!(["brush"]), NOT_READABLE),
        ] {
            assert_eq!(with("cut", cut.clone()), Err(said.to_string()), "{cut}");
        }
        // A brush stroke of one point (a dab) and the widest are fine.
        assert!(with("cut", stroke("brush", 30.0, json!([[0.5, 0.5]]))).is_ok());
        assert!(with("cut", stroke("brush", 1.0, json!(vec![[0.5, 0.5]; 400]))).is_ok());
        for (pins, said) in [
            (json!([]), PINS),
            (json!(vec![[0.5, 0.5]; 65]), PINS),
            (json!("pins"), PINS),
            (json!([[0.5, 1.01]]), PIN_INSIDE),
            (json!([[-0.01, 0.5]]), PIN_INSIDE),
            (json!([[0.5]]), PIN_INSIDE),
            (json!([[f64::MAX, 0.5]]), PIN_INSIDE),
        ] {
            assert_eq!(with("pins", pins.clone()), Err(said.to_string()), "{pins}");
        }
        assert_eq!(with("pins", json!(vec![[0.5, 0.5]; 64])).unwrap().pins.len(), 64);
        assert_eq!(with("pins", json!([[0.0, 1.0]])).unwrap().pins, vec![(0.0, 1.0)]);
        for to in [json!([]), json!([[0.5, 0.5], [0.5, 0.5]]), json!([[1.5, 0.5]]), json!("here")] {
            assert_eq!(with("to", to.clone()), Err(POSE.to_string()), "{to}");
        }
        assert_eq!(with("to", json!([[0.25, 0.75]])).unwrap().to, vec![(0.25, 0.75)]);
        // Bones join two different pins of the list.
        let two = json!({"cut": square_cut(), "pins": [share(45.0, 50.0), share(75.0, 50.0)]});
        let bones = |value: Value| {
            let mut given = two.clone();
            given["bones"] = value;
            clean(Some(&given), false)
        };
        assert_eq!(bones(json!([[1, 0]])).unwrap().bones, vec![(0, 1)]);
        for bad in [json!([[0, 0]]), json!([[0, 2]]), json!([[0]]), json!([[0, -1]]), json!([["a", 1]])] {
            assert_eq!(bones(bad.clone()), Err(BONE.to_string()), "{bad}");
        }
        assert_eq!(bones(json!("bone")), Err("Join at most 64 bones.".to_string()));
        assert_eq!(bones(json!(vec![[0, 1]; 65])), Err("Join at most 64 bones.".to_string()));
        // A film: 2 to 8 poses, each with every pin.
        let pose = json!([share(60.0, 50.0)]);
        assert_eq!(film(json!([pose, pose])).unwrap().poses.len(), 2);
        assert_eq!(film(json!(vec![pose.clone(); 8])).unwrap().poses.len(), 8);
        for bad in [json!([pose]), json!(vec![pose.clone(); 9]), json!(null)] {
            assert_eq!(film(bad.clone()), Err(POSES.to_string()), "{bad}");
        }
        assert_eq!(film(json!([pose, [[0.5, 0.5], [0.5, 0.5]]])), Err(POSE.to_string()));
        assert_eq!(film(json!([pose, [[0.5, 2.0]]])), Err(POSE.to_string()));
        let mut settings = good.clone();
        settings["poses"] = json!([pose, pose]);
        for (key, value, said) in [
            ("seconds", json!(1), "A pose video is 2 to 12 seconds long."),
            ("seconds", json!(13), "A pose video is 2 to 12 seconds long."),
            ("seconds", json!(2.5), "A pose video is 2 to 12 seconds long."),
            ("fps", json!(25), "A pin film has 24 or 30 frames a second."),
            ("size", json!(480), "The video size is 720, 1080 or the picture's own."),
        ] {
            let mut given = settings.clone();
            given[key] = value;
            assert_eq!(clean(Some(&given), true), Err(said.to_string()), "{key}");
        }
        let mut given = settings.clone();
        given["seconds"] = json!(12);
        given["fps"] = json!(30);
        given["size"] = json!(0);
        let warp = clean(Some(&given), true).unwrap();
        assert_eq!((warp.seconds, warp.fps, warp.size, warp.frames()), (12, 30, 0, 360));
    }

    #[test]
    fn wire_keeps_what_was_asked() {
        let given = json!({"cut": [{"how": "brush", "width": 12.5, "points": [[0.25, 0.5], [0.3, 0.5]]}, {"how": "lasso", "points": [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]]},
                                   {"how": "erase", "width": 3, "points": [[0.25, 0.5]]}],
                           "pins": [[0.25, 0.5], [0.3, 0.5]], "bones": [[0, 1]], "to": [[0.3, 0.5], [0.35, 0.5]]});
        let warp = clean(Some(&given), false).unwrap();
        assert_eq!(warp.wire(false), json!({"cut": [{"how": "brush", "width": 12.5, "points": [[0.25, 0.5], [0.3, 0.5]]}, {"how": "lasso", "points": [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]]},
                                                    {"how": "erase", "width": 3.0, "points": [[0.25, 0.5]]}],
                                           "pins": [[0.25, 0.5], [0.3, 0.5]], "bones": [[0, 1]], "to": [[0.3, 0.5], [0.35, 0.5]]}));
        let mut film = given.clone();
        film["poses"] = json!([[[0.25, 0.5], [0.3, 0.5]], [[0.2, 0.5], [0.3, 0.4]]]);
        film["seconds"] = json!(6);
        let warp = clean(Some(&film), true).unwrap();
        let wire = warp.wire(true);
        assert_eq!((wire["poses"].clone(), wire["seconds"].clone(), wire["fps"].clone(), wire["size"].clone()),
                   (json!([[[0.25, 0.5], [0.3, 0.5]], [[0.2, 0.5], [0.3, 0.4]]]), json!(6), json!(24), json!(1080)));
        assert!(wire.get("to").is_none());
        // What is kept reads back the same.
        assert_eq!(clean(Some(&wire), true).unwrap(), warp);
    }

    #[test]
    fn the_cut_out_is_drawn_by_brush_lasso_and_eraser() {
        let shapes = |value: Value| clean(Some(&json!({"cut": value, "pins": [[0.5, 0.5]]})), false).unwrap().cut;
        // A dab of 10 % of 100 is a disc of radius 5 round (50, 50).
        let dab = mask(&shapes(json!([{"how": "brush", "width": 10, "points": [[0.5, 0.5]]}])), 100, 100);
        assert_eq!(dab[50 * 100 + 50], 1.0);
        assert_eq!(dab[50 * 100 + 53], 1.0);
        assert_eq!(dab[50 * 100 + 57], 0.0);
        assert!(dab[50 * 100 + 54] > 0.5 && dab[50 * 100 + 54] < 1.0, "{}", dab[50 * 100 + 54]);
        let area: f32 = dab.iter().sum();
        assert!((area - std::f32::consts::PI * 25.0).abs() < 4.0, "{area}");
        // A lasso fills what it encloses, by pixel centres: 20..60 × 10..40.
        let lasso = mask(&shapes(json!([{"how": "lasso", "points": [[0.2, 0.1], [0.6, 0.1], [0.6, 0.4], [0.2, 0.4]]}])), 100, 100);
        assert_eq!(lasso.iter().filter(|v| **v == 1.0).count(), 40 * 30);
        assert_eq!((lasso[10 * 100 + 20], lasso[39 * 100 + 59], lasso[9 * 100 + 20], lasso[10 * 100 + 60]), (1.0, 1.0, 0.0, 0.0));
        // A lasso crossing itself: a bow tie, both of its halves in, the gap between them out.
        let bow = mask(&shapes(json!([{"how": "lasso", "points": [[0.1, 0.1], [0.9, 0.9], [0.9, 0.1], [0.1, 0.9]]}])), 100, 100);
        assert_eq!((bow[50 * 100 + 20], bow[50 * 100 + 80], bow[20 * 100 + 50]), (1.0, 1.0, 0.0));
        // The eraser takes a band away, after what was drawn before it only.
        let erased = mask(&shapes(json!([{"how": "lasso", "points": [[0.2, 0.1], [0.6, 0.1], [0.6, 0.4], [0.2, 0.4]]},
                                         {"how": "erase", "width": 4, "points": [[0.4, 0.0], [0.4, 1.0]]},
                                         {"how": "brush", "width": 2, "points": [[0.0, 0.25], [1.0, 0.25]]}])), 100, 100);
        assert_eq!(erased[20 * 100 + 40], 0.0);
        assert_eq!(erased[20 * 100 + 30], 1.0);
        assert_eq!(erased[25 * 100 + 40], 1.0); // the brush after the eraser
        // A lasso touching the border, and one past every edge of a smaller picture.
        let border = mask(&shapes(json!([{"how": "lasso", "points": [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]}])), 30, 20);
        assert!(border.iter().all(|v| *v == 1.0));
    }

    #[test]
    fn no_pin_move_keeps_the_picture() {
        let picture = scene();
        let still = warped(json!({"cut": square_cut(), "pins": [share(60.0, 50.0)]}));
        // Not a level off anywhere but a hair at the cut-out's edge.
        let off = still.data.iter().zip(&picture.data).filter(|(a, b)| a.abs_diff(**b) > 2).count();
        assert!(off < 20, "{off}");
    }

    #[test]
    fn one_pin_moves_the_part_whole_and_fills_where_it_was() {
        let frame = warped(json!({"cut": square_cut(), "pins": [share(60.0, 50.0)], "to": [share(110.0, 60.0)]}));
        let (x, y, n) = red(&frame);
        // The square (centre 59.5, 49.5) moved by (50, 10), its size kept.
        assert!((x - 109.5).abs() < 0.6 && (y - 59.5).abs() < 0.6, "{x} {y}");
        assert!((n - 1600.0).abs() < 60.0, "{n}");
        // Where it was is filled from the grey around it, not red, not black.
        let p = &frame.data[(50 * 160 + 50) * 3..][..3];
        assert!(p.iter().zip([90u8, 110, 130]).all(|(a, b)| a.abs_diff(b) < 25), "{p:?}");
        // Far from both, the picture as it was.
        assert_eq!(&frame.data[(110 * 160 + 10) * 3..][..3], &[90, 110, 130]);
    }

    #[test]
    fn two_pins_turn_the_part_rigidly() {
        // Pins at the square's left and right; the right one taken round a quarter turn.
        let frame = warped(json!({"cut": square_cut(), "pins": [share(45.0, 50.0), share(75.0, 50.0)], "to": [share(60.0, 35.0), share(60.0, 65.0)]}));
        let (x, y, n) = red(&frame);
        assert!((x - 59.5).abs() < 1.0 && (y - 49.5).abs() < 1.0, "{x} {y}");
        // Still a square of the same size: neither squashed nor grown.
        assert!((n - 1600.0).abs() < 80.0, "{n}");
        // Turned: the red reaches as far across as down.
        let rows: Vec<usize> = (0..120).filter(|y| (0..160).any(|x| frame.data[(y * 160 + x) * 3] > 160 && frame.data[(y * 160 + x) * 3 + 1] < 80)).collect();
        assert!((rows.len() as i64 - 40).abs() <= 2, "{}", rows.len());
    }

    #[test]
    fn pins_in_a_line_and_a_stretch_bend_but_do_not_break() {
        // Three pins on one line, the middle one pulled down: the part bends, nothing tears.
        let frame = warped(json!({"cut": square_cut(), "pins": [share(42.0, 50.0), share(60.0, 50.0), share(78.0, 50.0)],
                                  "to": [share(42.0, 50.0), share(60.0, 62.0), share(78.0, 50.0)]}));
        let (_, y, n) = red(&frame);
        assert!(y > 52.0, "{y}");
        assert!((n - 1600.0).abs() < 200.0, "{n}");
        // The pins stay where they were put: red under each.
        for (px, py) in [(42usize, 50usize), (60, 62), (78, 50)] {
            assert!(frame.data[(py * 160 + px) * 3] > 160, "{px} {py}");
        }
    }

    #[test]
    fn bones_keep_their_length() {
        let rest = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0)];
        // Pulled apart: both ends come back alike.
        let got = boned(&rest, &[(0, 1)], &[(-5.0, 0.0), (15.0, 0.0), (3.0, 3.0)]);
        assert!((got[0].0 - 0.0).abs() < 1e-9 && (got[1].0 - 10.0).abs() < 1e-9, "{got:?}");
        assert_eq!(got[2], (3.0, 3.0));
        // A chain of two bones: both lengths held, the turn kept.
        let got = boned(&rest, &[(0, 1), (1, 2)], &[(0.0, 0.0), (20.0, 0.0), (20.0, 20.0)]);
        let length = |a: (f64, f64), b: (f64, f64)| ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
        assert!((length(got[0], got[1]) - 10.0).abs() < 1e-3 && (length(got[1], got[2]) - 10.0).abs() < 1e-3, "{got:?}");
        // No bones: the pins as they are put; two pins on one spot part along the bone at rest.
        assert_eq!(boned(&rest, &[], &[(1.0, 2.0), (3.0, 4.0), (5.0, 6.0)]), vec![(1.0, 2.0), (3.0, 4.0), (5.0, 6.0)]);
        let got = boned(&rest, &[(0, 1)], &[(5.0, 0.0), (5.0, 0.0), (0.0, 0.0)]);
        assert!((got[0].0 - 0.0).abs() < 1e-9 && (got[1].0 - 10.0).abs() < 1e-9, "{got:?}");
    }

    #[test]
    fn a_bone_keeps_its_length() {
        // Two pins pulled apart: with no bone the part stretches; with a bone it moves whole.
        let pins = json!([share(45.0, 50.0), share(75.0, 50.0)]);
        let to = json!([share(35.0, 50.0), share(85.0, 50.0)]);
        let width = |frame: &Pixels| (0..160).filter(|x| frame.data[(50 * 160 + x) * 3] > 160 && frame.data[(50 * 160 + x) * 3 + 1] < 80).count();
        let loose = warped(json!({"cut": square_cut(), "pins": pins, "to": to}));
        let boned = warped(json!({"cut": square_cut(), "pins": pins, "bones": [[0, 1]], "to": to}));
        assert!(width(&loose) > 46, "{}", width(&loose));
        assert!((width(&boned) as i64 - 40).abs() <= 1, "{}", width(&boned));
    }

    #[test]
    fn a_pin_off_the_part_and_an_empty_part_are_refused() {
        let picture = scene();
        let off = clean(Some(&json!({"cut": square_cut(), "pins": [share(10.0, 10.0)]})), false).unwrap();
        assert_eq!(Warping::new(&picture, None, &off, (160, 120)).err(), Some(PIN_OFF.to_string()));
        // A pin just inside the lasso is fine; just outside it is not.
        let edge = clean(Some(&json!({"cut": square_cut(), "pins": [share(36.2, 50.0)]})), false).unwrap();
        assert!(Warping::new(&picture, None, &edge, (160, 120)).is_ok());
        let past = clean(Some(&json!({"cut": square_cut(), "pins": [share(35.8, 50.0)]})), false).unwrap();
        assert_eq!(Warping::new(&picture, None, &past, (160, 120)).err(), Some(PIN_OFF.to_string()));
        // A cut-out erased whole, or a lasso too thin to hold a pixel centre: nothing to move.
        let erased = clean(Some(&json!({"cut": [{"how": "brush", "width": 5, "points": [[0.5, 0.5]]}, {"how": "erase", "width": 30, "points": [[0.5, 0.5]]}],
                                         "pins": [[0.5, 0.5]]})), false).unwrap();
        assert_eq!(Warping::new(&picture, None, &erased, (160, 120)).err(), Some(NO_CUT.to_string()));
        let thin = clean(Some(&json!({"cut": [{"how": "lasso", "points": [[0.5, 0.5], [0.501, 0.5], [0.5, 0.501]]}], "pins": [[0.5, 0.5]]})), false).unwrap();
        assert_eq!(Warping::new(&picture, None, &thin, (160, 120)).err(), Some(NO_CUT.to_string()));
    }

    #[test]
    fn a_cut_out_on_the_border_and_the_whole_picture() {
        let picture = scene();
        // The left strip, on the border, moved right: the border is filled, nothing panics.
        let strip = json!([{"how": "lasso", "points": [[0.0, 0.0], [0.2, 0.0], [0.2, 1.0], [0.0, 1.0]]}]);
        let frame = warped(json!({"cut": strip, "pins": [[0.0, 0.5]], "to": [[0.1, 0.5]]}));
        assert_eq!((frame.width, frame.height), (160, 120));
        let filled = &frame.data[(60 * 160 + 2) * 3..][..3];
        assert!(filled.iter().zip([90u8, 110, 130]).all(|(a, b)| a.abs_diff(b) < 30), "{filled:?}");
        // A pin on the picture's very corner.
        let corner = clean(Some(&json!({"cut": strip, "pins": [[0.0, 1.0]], "to": [[1.0, 0.0]]})), false).unwrap();
        let mut warping = Warping::new(&picture, None, &corner, (160, 120)).unwrap();
        let _ = warping.posed(&corner.to, STILL_TURNS);
        // The whole picture cut out and moved: what is uncovered has nothing to come from.
        let all = json!([{"how": "lasso", "points": [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]}]);
        let frame = warped(json!({"cut": all, "pins": [[0.5, 0.5]], "to": [[0.6, 0.5]]}));
        let (x, _, _) = red(&frame);
        assert!((x - 75.5).abs() < 0.7, "{x}");
    }

    #[test]
    fn a_piece_with_no_pin_stays() {
        // Two separate dabs; the pin on the left one only: the right one does not move.
        let picture = scene();
        let cut = json!([{"how": "lasso", "points": [[36.0 / 160.0, 26.0 / 120.0], [84.0 / 160.0, 26.0 / 120.0], [84.0 / 160.0, 74.0 / 120.0], [36.0 / 160.0, 74.0 / 120.0]]},
                         {"how": "brush", "width": 8, "points": [[0.85, 0.5]]}]);
        let warp = clean(Some(&json!({"cut": cut, "pins": [share(60.0, 50.0)], "to": [share(70.0, 50.0)]})), false).unwrap();
        let mut warping = Warping::new(&picture, None, &warp, (160, 120)).unwrap();
        let frame = warping.posed(&warp.to, STILL_TURNS).0;
        let (x, _, _) = red(&frame);
        assert!((x - 69.5).abs() < 0.7, "{x}");
        // The dab's corners are where they were.
        let mesh = &warping.solver.mesh;
        let far: Vec<usize> = (0..mesh.rest.len()).filter(|&v| mesh.rest[v].0 > 120.0).collect();
        assert!(!far.is_empty());
        for v in far {
            let (now, rest) = (warping.solver.now[v], mesh.rest[v]);
            assert!((now.0 - rest.0).abs() < 1e-3 && (now.1 - rest.1).abs() < 1e-3, "{now:?} {rest:?}");
        }
    }

    #[test]
    fn a_smaller_size_moves_the_same() {
        let warp = clean(Some(&json!({"cut": square_cut(), "pins": [share(60.0, 50.0)], "to": [share(100.0, 50.0)]})), false).unwrap();
        let mut warping = Warping::new(&scene(), None, &warp, (80, 60)).unwrap();
        let frame = warping.posed(&warp.to, STILL_TURNS).0;
        assert_eq!((frame.width, frame.height), (80, 60));
        let (x, y, _) = red(&frame);
        assert!((x - 49.5).abs() < 0.8 && (y - 24.5).abs() < 0.8, "{x} {y}");
    }

    #[test]
    fn alpha_moves_with_the_part() {
        let picture = scene();
        let alpha: Vec<u8> = (0..160 * 120).map(|i| if (i % 160) < 80 { 255 } else { 0 }).collect();
        let warp = clean(Some(&json!({"cut": square_cut(), "pins": [share(60.0, 50.0)], "to": [share(120.0, 50.0)]})), false).unwrap();
        let mut warping = Warping::new(&picture, Some(&alpha), &warp, (160, 120)).unwrap();
        let (rgb, alpha) = warping.posed(&warp.to, STILL_TURNS);
        let alpha = alpha.expect("the alpha is kept");
        // The square, opaque, now on the clear right half.
        assert_eq!(alpha[50 * 160 + 120], 255);
        assert!(rgb.data[(50 * 160 + 120) * 3] > 160);
        assert_eq!(alpha[50 * 160 + 150], 0);
    }

    #[test]
    fn poses_go_there_and_back_eased() {
        let a = vec![(0.0f32, 0.0f32)];
        let b = vec![(1.0f32, 0.5f32)];
        let c = vec![(0.0f32, 1.0f32)];
        let two = [a.clone(), b.clone()];
        // 0 → 1 → 0 over 8 frames: rests at each pose, half-way at a quarter.
        assert_eq!(pose_at(&two, 0, 8), a);
        assert_eq!(pose_at(&two, 4, 8), b);
        assert_eq!(pose_at(&two, 8, 8), a); // wraps
        let quarter = pose_at(&two, 2, 8)[0];
        assert!((quarter.0 - 0.5).abs() < 1e-6, "{quarter:?}");
        let early = pose_at(&two, 1, 8)[0];
        assert!(early.0 < 0.25, "eased: {early:?}");
        // Symmetric: the way back is the way there.
        for i in 1..4 {
            let (there, back) = (pose_at(&two, i, 8)[0], pose_at(&two, 8 - i, 8)[0]);
            assert!((there.0 - back.0).abs() < 1e-6 && (there.1 - back.1).abs() < 1e-6, "{there:?} {back:?}");
        }
        // Three poses: 0 → 1 → 2 → 1 → 0.
        let three = [a.clone(), b.clone(), c.clone()];
        assert_eq!(pose_at(&three, 0, 12), a);
        assert_eq!(pose_at(&three, 3, 12), b);
        assert_eq!(pose_at(&three, 6, 12), c);
        assert_eq!(pose_at(&three, 9, 12), b);
        assert_eq!(pose_at(std::slice::from_ref(&a), 3, 12), a);
        assert!(pose_at(&[], 3, 12).is_empty());
    }

    #[test]
    fn a_film_loops_through_the_poses() {
        let warp = clean(Some(&json!({"cut": square_cut(), "pins": [share(60.0, 50.0)], "poses": [[share(60.0, 50.0)], [share(100.0, 50.0)]], "seconds": 2})), true).unwrap();
        let mut warping = Warping::new(&scene(), None, &warp, (160, 120)).unwrap();
        let frames: Vec<Pixels> = warping.film(&warp.poses, 16).collect();
        assert_eq!(frames.len(), 16);
        let xs: Vec<f32> = frames.iter().map(|frame| red(frame).0).collect();
        assert!((xs[0] - 59.5).abs() < 0.6 && (xs[8] - 99.5).abs() < 0.8, "{xs:?}");
        // There and back the same way, and the last frame leads into the first.
        assert!((xs[4] - xs[12]).abs() < 0.8, "{xs:?}");
        assert!((xs[15] - xs[1]).abs() < 0.8, "{xs:?}");
        assert!(xs[0..8].windows(2).all(|pair| pair[1] >= pair[0] - 0.3), "{xs:?}");
    }

    #[test]
    fn a_lasso_edge_between_pixels_counts_by_pixel_centres() {
        // Top edge at y 10.3: row 10 (centre 10.5) is in, row 9 is not.
        let cut = clean(Some(&json!({"cut": [{"how": "lasso", "points": [[0.2, 0.103], [0.6, 0.103], [0.6, 0.4], [0.2, 0.4]]}], "pins": [[0.5, 0.5]]})), false).unwrap().cut;
        let drawn = mask(&cut, 100, 100);
        assert_eq!((drawn[10 * 100 + 30], drawn[9 * 100 + 30]), (1.0, 0.0));
    }

    #[test]
    fn the_mesh_is_fine_and_its_points_are_found_exactly() {
        let drawn = mask(&clean(Some(&json!({"cut": square_cut(), "pins": [[0.5, 0.5]]})), false).unwrap().cut, 160, 120);
        let mesh = Mesh::over(&drawn, 160, 120).unwrap();
        // 48 pixels across: cells of 2, 24 a side.
        assert_eq!((mesh.cell, mesh.columns, mesh.rows, mesh.origin), (2.0, 24, 24, (36.0, 26.0)));
        for (x, y) in [(40.3, 30.9), (40.9, 30.3), (37.0, 27.0), (83.5, 73.99), (60.0, 50.0)] {
            let corners = mesh.locate(x, y).unwrap();
            let sum: f64 = corners.iter().map(|(_, w)| w).sum();
            let back = corners.iter().fold((0.0, 0.0), |at, &(v, w)| (at.0 + mesh.rest[v].0 * w, at.1 + mesh.rest[v].1 * w));
            assert!((sum - 1.0).abs() < 1e-9 && corners.iter().all(|(_, w)| *w >= 0.0), "{corners:?}");
            assert!((back.0 - x).abs() < 1e-9 && (back.1 - y).abs() < 1e-9, "{back:?} {x} {y}");
        }
        assert!(mesh.locate(10.0, 10.0).is_none());
    }

    #[test]
    fn a_pin_in_a_cell_of_the_mesh_but_off_the_part_is_refused() {
        // A lasso 36..85 by pixel centres covers pixels 36..84; the last cell of 2 holds 84 and 85.
        let cut = json!([{"how": "lasso", "points": [[36.0 / 160.0, 26.0 / 120.0], [85.0 / 160.0, 26.0 / 120.0], [85.0 / 160.0, 74.0 / 120.0], [36.0 / 160.0, 74.0 / 120.0]]}]);
        let off = clean(Some(&json!({"cut": cut, "pins": [share(85.5, 50.0)]})), false).unwrap();
        assert_eq!(Warping::new(&scene(), None, &off, (160, 120)).err(), Some(PIN_OFF.to_string()));
    }

    #[test]
    fn a_soft_edge_blends_where_it_lands() {
        // A dab inside the red square (soft at its rim) moved onto the grey: its rim is half red.
        let warp = clean(Some(&json!({"cut": [{"how": "brush", "width": 10, "points": [share(60.0, 50.0)]}], "pins": [share(60.0, 50.0)], "to": [share(120.0, 50.0)]})), false).unwrap();
        let mut warping = Warping::new(&scene(), None, &warp, (160, 120)).unwrap();
        let frame = warping.posed(&warp.to, STILL_TURNS).0;
        let blended = (40..80).flat_map(|y| (100..140).map(move |x| (x, y))).filter(|&(x, y)| (110..200).contains(&frame.data[(y * 160 + x) * 3])).count();
        assert!(blended >= 8, "{blended}");
    }

    #[test]
    fn nothing_is_read_from_past_the_picture() {
        // Blue above, a green strip along the bottom (rows 96..120) cut out whole: its mesh's cells
        // reach two rows past the picture. Lifted by 30, what lies under those rows is the blue.
        let (w, h) = (160usize, 120usize);
        let data = (0..w * h).flat_map(|i| if i / w >= 96 { [40u8, 180, 60] } else { [60u8, 90, 200] }).collect();
        let picture = Pixels::new(w as u32, h as u32, 3, data);
        let warp = clean(Some(&json!({"cut": [{"how": "lasso", "points": [[0.0, 0.8], [1.0, 0.8], [1.0, 1.0], [0.0, 1.0]]}], "pins": [[0.5, 0.9]], "to": [[0.5, 0.65]]})), false).unwrap();
        let mut warping = Warping::new(&picture, None, &warp, (160, 120)).unwrap();
        let frame = warping.posed(&warp.to, STILL_TURNS).0;
        assert_eq!(&frame.data[(70 * w + 80) * 3..][..3], &[40, 180, 60]);
        assert_eq!(&frame.data[(89 * w + 80) * 3..][..3], &[40, 180, 60]);
        assert_eq!(&frame.data[(90 * w + 80) * 3..][..3], &[60, 90, 200]);
    }

    #[test]
    fn a_film_frame_is_the_still_of_its_pose() {
        // Two pins: the part turned a quarter at the far pose; the film's frame there is the still.
        let pins = json!([share(45.0, 50.0), share(75.0, 50.0)]);
        let turned = json!([share(60.0, 35.0), share(60.0, 65.0)]);
        let film = clean(Some(&json!({"cut": square_cut(), "pins": pins, "poses": [pins, turned]})), true).unwrap();
        let mut warping = Warping::new(&scene(), None, &film, (160, 120)).unwrap();
        let frames: Vec<Pixels> = warping.film(&film.poses, 8).collect();
        let still = warped(json!({"cut": square_cut(), "pins": pins, "to": turned}));
        let off = frames[4].data.iter().zip(&still.data).filter(|(a, b)| a.abs_diff(**b) > 40).count();
        assert!(off < 30, "{off}");
    }

    #[test]
    fn the_banded_solve_is_exact() {
        // A small symmetric positive definite banded matrix against its known solution.
        let n = 6;
        let mut m = Banded::new(n, 2);
        let mut dense = vec![vec![0.0; n]; n];
        for i in 0..n {
            for j in i.saturating_sub(2)..=i {
                let v = if i == j { 6.0 + i as f64 } else { -1.0 - 0.1 * (i + j) as f64 };
                *m.at(i, j) = v;
                dense[i][j] = v;
                dense[j][i] = v;
            }
        }
        let x: Vec<f64> = (0..n).map(|i| i as f64 - 2.5).collect();
        let mut b: Vec<f64> = (0..n).map(|i| (0..n).map(|j| dense[i][j] * x[j]).sum()).collect();
        m.factor().unwrap();
        m.solve(&mut b);
        for (got, want) in b.iter().zip(&x) {
            assert!((got - want).abs() < 1e-9, "{b:?}");
        }
        let mut singular = Banded::new(2, 1);
        *singular.at(0, 0) = 1.0;
        *singular.at(1, 0) = 1.0;
        *singular.at(1, 1) = 1.0;
        assert!(singular.factor().is_err());
    }
}
