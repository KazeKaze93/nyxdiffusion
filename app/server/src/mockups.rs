//! Mock-ups (`GET /mockups`, `GET /mockups/thumb`, `POST /mockup`): a picture placed on a
//! template, with the template's perspective and light. A port of nyxdiffusion/mockups.py;
//! every step is Pillow's own (PERSPECTIVE with BICUBIC from Geometry.c, the polygon fill from
//! Draw.c, ImageChops.multiply, Image.blend, Image.composite), so the pixels come out the same.
//!
//! The app's own four templates are drawn by mockups.OWN of the engine; their pictures are kept
//! here as they come out of it (assets/mockups), so no photograph of anyone's is shipped.
//! More come in add-ons, in their mockups/ folder (addon_store::read_template).

use std::path::Path;
use std::sync::OnceLock;

use serde_json::{json, Value};

use crate::addon_store;
use crate::addons::Addons;
use crate::pictures::{self, Filter, Pixels};

pub const THUMB: u32 = 320;
/// The edge of the place drawn this many times larger, then made smaller: no jagged edge.
const SUPER: f64 = 4.0;

type Corners = Vec<(f64, f64)>;

/// An app's own template: id, name, picture, corners.
type Own = (&'static str, &'static str, &'static [u8], [(f64, f64); 4]);

/// The app's own templates, in the order they are offered.
const OWN: [Own; 4] = [
    ("poster", "Poster on a wall", include_bytes!("../assets/mockups/poster.png"), [(500.0, 150.0), (1060.0, 215.0), (1060.0, 895.0), (500.0, 960.0)]),
    ("framed", "Framed print", include_bytes!("../assets/mockups/framed.png"), [(570.0, 240.0), (1030.0, 240.0), (1030.0, 920.0), (570.0, 920.0)]),
    ("phone", "Phone screen", include_bytes!("../assets/mockups/phone.png"), [(602.0, 116.0), (998.0, 116.0), (998.0, 1084.0), (602.0, 1084.0)]),
    ("book", "Book cover", include_bytes!("../assets/mockups/book.png"), [(520.0, 150.0), (1010.0, 205.0), (1000.0, 1010.0), (510.0, 1060.0)]),
];

pub struct Template {
    pub picture: Pixels,
    pub corners: Corners,
    pub light: f64,
    /// White where the picture shows, as large as the picture.
    pub mask: Option<Vec<u8>>,
}

/// `mockup_folders`: (add-on id, its mockups folder) of the add-ons that are on.
fn folders(data: &Path) -> Vec<(String, std::path::PathBuf)> {
    let addons = Addons::of(data);
    addons.on().into_iter().map(|id| (id.clone(), data.join("addons").join(&id).join("mockups"))).filter(|(_, folder)| folder.is_dir()).collect()
}

/// `Templates.list`: {"id", "name", "width", "height", "from"} of each template; an add-on's
/// that cannot be read is left out.
pub fn list(data: &Path) -> Vec<Value> {
    let mut found: Vec<Value> = OWN.iter().map(|(id, name, _, _)| json!({"id": id, "name": name, "width": 1600, "height": 1200, "from": ""})).collect();
    for (addon, folder) in folders(data) {
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        let mut names: Vec<String> = entries.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect();
        names.sort();
        for name in names.iter().filter(|name| name.to_lowercase().ends_with(".json")) {
            let Ok(read) = addon_store::read_template(&folder.join(name)) else { continue };
            found.push(json!({"id": format!("{addon}/{}", crate::py::splitext(name).0), "name": read.name, "width": read.size.0, "height": read.size.1, "from": addon}));
        }
    }
    found
}

/// The luminance of RGB as Pillow's convert("L") gives it (ITU-R 601-2, rounded).
pub fn grey(picture: &Pixels) -> Vec<u8> {
    picture
        .data
        .chunks(3)
        .map(|rgb| ((u32::from(rgb[0]) * 19595 + u32::from(rgb[1]) * 38470 + u32::from(rgb[2]) * 7471 + 0x8000) >> 16) as u8)
        .collect()
}

fn own_picture(index: usize) -> Pixels {
    static DRAWN: OnceLock<Vec<Pixels>> = OnceLock::new();
    let drawn = DRAWN.get_or_init(|| OWN.iter().map(|(_, _, data, _)| pictures::open(data).expect("a template of the app's own").rgb).collect());
    drawn[index].clone()
}

/// `Templates.get`: a template, or None when there is none.
pub fn get(data: &Path, id: &str) -> Option<Template> {
    if let Some(index) = OWN.iter().position(|(key, _, _, _)| *key == id) {
        return Some(Template { picture: own_picture(index), corners: OWN[index].3.to_vec(), light: 1.0, mask: None });
    }
    let (addon, stem) = id.split_once('/')?;
    let (_, folder) = folders(data).into_iter().find(|(one, _)| one == addon)?;
    let path = folder.join(format!("{stem}.json"));
    if crate::request::basename(stem) != stem || !path.is_file() {
        return None;
    }
    let read = addon_store::read_template(&path).ok()?;
    let picture = pictures::open(&std::fs::read(&read.picture).ok()?)?.rgb;
    let mask = match &read.mask {
        Some(path) => {
            let opened = pictures::open(&std::fs::read(path).ok()?)?.rgb;
            let plane = Pixels::new(opened.width, opened.height, 1, grey(&opened));
            let sized = if (plane.width, plane.height) == (picture.width, picture.height) {
                plane
            } else {
                pictures::resize(&plane, picture.width, picture.height, Filter::Bicubic, [0.0, 0.0, f64::from(plane.width), f64::from(plane.height)])
            };
            Some(sized.data)
        }
        None => None,
    };
    Some(Template { picture, corners: read.corners, light: read.light, mask })
}

/// `_coefficients`: the eight numbers of PIL's PERSPECTIVE transform that take each point of
/// `target` (on the result) to the point of `source` (on the picture), by `_solve`.
fn coefficients(target: &[(f64, f64)], source: &[(f64, f64)]) -> Result<[f64; 8], String> {
    let mut matrix: Vec<[f64; 9]> = Vec::new();
    for (&(x, y), &(u, v)) in target.iter().zip(source) {
        matrix.push([x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y, u]);
        matrix.push([0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y, v]);
    }
    let size = 8;
    for column in 0..size {
        // max() of Python: the first of the largest.
        let mut pivot = column;
        for index in column + 1..size {
            if matrix[index][column].abs() > matrix[pivot][column].abs() {
                pivot = index;
            }
        }
        if matrix[pivot][column].abs() < 1e-12 {
            return Err("The corners of the template do not make a place.".into());
        }
        matrix.swap(column, pivot);
        for row in 0..size {
            if row != column {
                let factor = matrix[row][column] / matrix[column][column];
                let base = matrix[column];
                for (value, from) in matrix[row].iter_mut().zip(base) {
                    *value -= factor * from;
                }
            }
        }
    }
    let mut found = [0.0; 8];
    for (index, slot) in found.iter_mut().enumerate() {
        *slot = matrix[index][size] / matrix[index][index];
    }
    Ok(found)
}

/// `aspect`: width over height of the place, by the mean length of its opposite sides.
fn aspect(corners: &[(f64, f64)]) -> f64 {
    let [(ax, ay), (bx, by), (cx, cy), (dx, dy)] = [corners[0], corners[1], corners[2], corners[3]];
    let width = ((bx - ax).hypot(by - ay) + (cx - dx).hypot(cy - dy)) / 2.0;
    let height = ((dx - ax).hypot(dy - ay) + (cx - bx).hypot(cy - by)) / 2.0;
    width / height.max(1e-6)
}

/// `cover`: the middle of the picture with this width over height, as large as it fits.
fn cover(picture: &Pixels, ratio: f64) -> Pixels {
    let (width, height) = (i64::from(picture.width), i64::from(picture.height));
    if width as f64 / height as f64 > ratio {
        let cut = (height as f64 * ratio).round_ties_even() as i64;
        let left = (width - cut).div_euclid(2);
        return crop_padded(picture, left, 0, cut, height);
    }
    let cut = (width as f64 / ratio).round_ties_even() as i64;
    let top = (height - cut).div_euclid(2);
    crop_padded(picture, 0, top, width, cut)
}

/// `crop` of a box that may reach past the picture: black where it does, as Pillow's crop.
fn crop_padded(picture: &Pixels, left: i64, top: i64, width: i64, height: i64) -> Pixels {
    let (width, height) = (width.max(0) as usize, height.max(0) as usize);
    let channels = picture.channels;
    let mut out = vec![0u8; width * height * channels];
    for y in 0..height {
        let sy = top + y as i64;
        if sy < 0 || sy >= i64::from(picture.height) {
            continue;
        }
        for x in 0..width {
            let sx = left + x as i64;
            if sx < 0 || sx >= i64::from(picture.width) {
                continue;
            }
            let from = (sy as usize * picture.width as usize + sx as usize) * channels;
            out[(y * width + x) * channels..(y * width + x + 1) * channels].copy_from_slice(&picture.data[from..from + channels]);
        }
    }
    Pixels::new(width as u32, height as u32, channels, out)
}

/// Geometry.c's FLOOR.
fn floor_int(value: f64) -> i64 {
    if value < 0.0 { value.floor() as i64 } else { value as i64 }
}

/// Geometry.c's BICUBIC of four values.
fn bicubic(v1: f64, v2: f64, v3: f64, v4: f64, d: f64) -> f64 {
    let p1 = v2;
    let p2 = -v1 + v3;
    let p3 = 2.0 * (v1 - v2) + v3 - v4;
    let p4 = -v1 + v2 - v3 + v4;
    p1 + d * (p2 + d * (p3 + d * p4))
}

/// `picture.transform(size, PERSPECTIVE, a, BICUBIC)`: ImagingGenericTransform with
/// perspective_transform and bicubic_filter32RGB; black where nothing of the picture falls.
fn perspective(picture: &Pixels, width: u32, height: u32, a: &[f64; 8]) -> Pixels {
    let channels = picture.channels;
    let (xsize, ysize) = (i64::from(picture.width), i64::from(picture.height));
    let mut out = vec![0u8; width as usize * height as usize * channels];
    let xclip = |x: i64| x.clamp(0, xsize - 1) as usize;
    let at = |x: usize, y: i64, c: usize| f64::from(picture.data[(y as usize * xsize as usize + x) * channels + c]);
    for y in 0..height as usize {
        for x in 0..width as usize {
            let (xi, yi) = (x as f64 + 0.5, y as f64 + 0.5);
            let under = a[6] * xi + a[7] * yi + 1.0;
            let xin = (a[0] * xi + a[1] * yi + a[2]) / under;
            let yin = (a[3] * xi + a[4] * yi + a[5]) / under;
            if xin < 0.0 || xin >= xsize as f64 || yin < 0.0 || yin >= ysize as f64 {
                continue;
            }
            let (xin, yin) = (xin - 0.5, yin - 0.5);
            let (fx, fy) = (floor_int(xin), floor_int(yin));
            let (dx, dy) = (xin - fx as f64, yin - fy as f64);
            let (sx, sy) = (fx - 1, fy - 1);
            let xs = [xclip(sx), xclip(sx + 1), xclip(sx + 2), xclip(sx + 3)];
            for c in 0..channels {
                let row = |y: i64| bicubic(at(xs[0], y, c), at(xs[1], y, c), at(xs[2], y, c), at(xs[3], y, c), dx);
                let v1 = row(sy.clamp(0, ysize - 1));
                let v2 = if sy + 1 >= 0 && sy + 1 < ysize { row(sy + 1) } else { v1 };
                let v3 = if sy + 2 >= 0 && sy + 2 < ysize { row(sy + 2) } else { v2 };
                let v4 = if sy + 3 >= 0 && sy + 3 < ysize { row(sy + 3) } else { v3 };
                let value = bicubic(v1, v2, v3, v4, dy);
                out[(y * width as usize + x) * channels + c] = if value <= 0.0 {
                    0
                } else if value >= 255.0 {
                    255
                } else {
                    value as u8
                };
            }
        }
    }
    Pixels::new(width, height, channels, out)
}

/// Draw.c's ROUND_UP and ROUND_DOWN of a float.
fn round_up(value: f32) -> i64 {
    if value >= 0.0 { (value + 0.5).floor() as i64 } else { -((value.abs() + 0.5).floor() as i64) }
}

fn round_down(value: f32) -> i64 {
    if value >= 0.0 { (value - 0.5).ceil() as i64 } else { -((value.abs() - 0.5).ceil() as i64) }
}

/// An edge of Draw.c's polygon engine.
#[derive(Clone, Copy)]
struct Edge {
    x0: i64,
    y0: i64,
    xmin: i64,
    ymin: i64,
    xmax: i64,
    ymax: i64,
    dx: f32,
}

fn edge(x0: i64, y0: i64, x1: i64, y1: i64) -> Edge {
    Edge {
        x0,
        y0,
        xmin: x0.min(x1),
        xmax: x0.max(x1),
        ymin: y0.min(y1),
        ymax: y0.max(y1),
        dx: if y0 == y1 { 0.0 } else { (x1 - x0) as f32 / (y1 - y0) as f32 },
    }
}

/// `ImageDraw.Draw(plane).polygon(points, fill=255)` on an L plane: the points truncated to
/// whole pixels as _draw_polygon does, filled by ImagingDrawPolygon and polygon_generic.
fn fill_polygon(plane: &mut [u8], width: usize, height: usize, points: &[(f64, f64)]) {
    let xy: Vec<(i64, i64)> = points.iter().map(|(x, y)| (*x as i64, *y as i64)).collect();
    let count = xy.len();
    let mut edges: Vec<Edge> = Vec::new();
    let mut i = 0;
    while i < count - 1 {
        let ((x0, y0), (x1, y1)) = (xy[i], xy[i + 1]);
        if y0 == y1 && i != 0 && y0 == xy[i - 1].1 {
            let before = xy[i - 1].0;
            if let Some(last) = edges.last_mut() {
                if x1 > x0 && x0 > before {
                    last.xmax = x1;
                    i += 1;
                    continue;
                } else if x1 < x0 && x0 < before {
                    last.xmin = x1;
                    i += 1;
                    continue;
                }
            }
        }
        edges.push(edge(x0, y0, x1, y1));
        i += 1;
    }
    if xy[count - 1] != xy[0] {
        edges.push(edge(xy[count - 1].0, xy[count - 1].1, xy[0].0, xy[0].1));
    }
    let hline = |plane: &mut [u8], x0: i64, y: i64, x1: i64| {
        if y < 0 || y >= height as i64 || x0 >= width as i64 || x1 < 0 {
            return;
        }
        let (x0, x1) = (x0.max(0), x1.min(width as i64 - 1));
        if x0 <= x1 {
            plane[y as usize * width + x0 as usize..=y as usize * width + x1 as usize].fill(255);
        }
    };
    let (mut ymin, mut ymax) = (height as i64 - 1, 0i64);
    let mut table: Vec<Edge> = Vec::new();
    for e in &edges {
        ymin = ymin.min(e.ymin);
        ymax = ymax.max(e.ymax);
        if e.ymin == e.ymax {
            hline(plane, e.xmin, e.ymin, e.xmax);
            continue;
        }
        table.push(*e);
    }
    ymin = ymin.max(0);
    ymax = ymax.min(height as i64);
    let at = |e: &Edge, y: i64| (y - e.y0) as f32 * e.dx + e.x0 as f32;
    let mut y = ymin;
    while y <= ymax {
        let mut xx: Vec<f32> = Vec::new();
        for (index, current) in table.iter().enumerate() {
            if !(y >= current.ymin && y <= current.ymax) {
                continue;
            }
            xx.push(at(current, y));
            if y == current.ymax && y < ymax {
                // Needed to draw consistent polygons
                xx.push(*xx.last().expect("just pushed"));
            } else if (y == current.ymin || y == current.ymax) && current.dx != 0.0 {
                // Connect discontiguous corners
                for other in &table[..index] {
                    if (y != other.ymin && y != other.ymax) || other.dx == 0.0 {
                        continue;
                    }
                    let last = *xx.last().expect("just pushed");
                    if last.round() == at(other, y).round() {
                        let offset = if y == current.ymax { -1 } else { 1 };
                        let adjacent = at(current, y + offset);
                        if y + offset >= other.ymin && y + offset <= other.ymax {
                            let adjacent_other = at(other, y + offset);
                            let slot = xx.last_mut().expect("just pushed");
                            if last > adjacent + 1.0 && last > adjacent_other + 1.0 {
                                *slot = (f64::from(adjacent).max(f64::from(adjacent_other)) as f32).round() + 1.0;
                            } else if last < adjacent - 1.0 && last < adjacent_other - 1.0 {
                                *slot = (f64::from(adjacent).min(f64::from(adjacent_other)) as f32).round() - 1.0;
                            }
                            break;
                        }
                    }
                }
            }
        }
        xx.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mut k = 1;
        while k < xx.len() {
            hline(plane, round_up(xx[k - 1]), y, round_down(xx[k]));
            k += 2;
        }
        y += 1;
    }
}

/// `ImageChops.multiply` of two planes of the same size.
fn multiply(a: &[u8], b: &[u8]) -> Vec<u8> {
    a.iter().zip(b).map(|(x, y)| ((u32::from(*x) * u32::from(*y)) / 255) as u8).collect()
}

/// `mockups.place`: the picture put into the template's place, in perspective, under the
/// template's light.
pub fn place(picture: &Pixels, template: &Template) -> Result<Pixels, String> {
    let corners = &template.corners;
    let (tw, th) = (template.picture.width, template.picture.height);
    let piece = cover(picture, aspect(corners));
    let (w, h) = (f64::from(piece.width), f64::from(piece.height));
    let source = [(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)];
    let mut warped = perspective(&piece, tw, th, &coefficients(corners, &source)?);
    // Where it shows: the place, drawn large for a smooth edge, and the template's own mask.
    let (bw, bh) = (tw as usize * SUPER as usize, th as usize * SUPER as usize);
    let mut big = vec![0u8; bw * bh];
    fill_polygon(&mut big, bw, bh, &corners.iter().map(|(x, y)| (x * SUPER, y * SUPER)).collect::<Vec<_>>());
    let big = Pixels::new(bw as u32, bh as u32, 1, big);
    let mut shown = pictures::resize(&big, tw, th, Filter::Lanczos, [0.0, 0.0, bw as f64, bh as f64]).data;
    if let Some(mask) = &template.mask {
        shown = multiply(&shown, mask);
    }
    if template.light > 0.0 {
        // The light of the place: its brightness over that of its brightest part (a few per
        // cent of it left out, for a speck), 1 where it is as bright.
        let grey = grey(&template.picture);
        let mut counts = [0u64; 256];
        for (value, seen) in grey.iter().zip(&shown) {
            if *seen > 200 {
                counts[*value as usize] += 1;
            }
        }
        let total: u64 = counts.iter().sum();
        let (mut white, mut seen) = (255.0f64, 0u64);
        for (value, count) in counts.iter().enumerate() {
            seen += count;
            if total != 0 && seen as f64 > total as f64 * 0.98 {
                white = value as f64;
                break;
            }
        }
        let scale = 255.0 / white.max(1.0);
        let table: Vec<u8> = (0..256).map(|v| (f64::from(v) * scale).min(255.0) as u8).collect();
        let shade: Vec<u8> = grey.iter().flat_map(|v| [table[*v as usize]; 3]).collect();
        let lit = multiply(&warped.data, &shade);
        let alpha = template.light as f32;
        warped.data = if template.light < 1.0 {
            warped.data.iter().zip(&lit).map(|(a, b)| (f32::from(*a) + alpha * (i32::from(*b) - i32::from(*a)) as f32) as u8).collect()
        } else {
            lit
        };
    }
    let mut made = template.picture.clone();
    pictures::paste(&mut made, &warped, 0, 0, &shown);
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_square_is_filled_as_pillow_fills_it() {
        let mut plane = vec![0u8; 8 * 8];
        fill_polygon(&mut plane, 8, 8, &[(1.0, 1.0), (5.9, 1.0), (5.9, 4.0), (1.0, 4.0)]);
        let rows: Vec<String> = plane.chunks(8).map(|row| row.iter().map(|v| if *v > 0 { '#' } else { '.' }).collect()).collect();
        assert_eq!(rows[0], "........");
        assert_eq!(rows[1], ".#####..");
        assert_eq!(rows[4], ".#####..");
        assert_eq!(rows[5], "........");
    }

    #[test]
    fn the_corners_of_a_line_make_no_place() {
        let line = [(0.0, 0.0), (1.0, 0.0), (2.0, 0.0), (3.0, 0.0)];
        assert!(coefficients(&line, &line).is_err());
    }
}
