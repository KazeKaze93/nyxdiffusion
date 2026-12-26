//! Mock-ups (`GET /mockups`, `GET /mockups/thumb`, `POST /mockup`): a picture placed on a
//! template, with the template's perspective and light. A port of nyxdiffusion/mockups.py;
//! every step is Pillow's own (PERSPECTIVE with BICUBIC from Geometry.c, the polygon fill of
//! draw.rs, ImageChops.multiply, Image.blend, Image.composite), so the pixels come out the same.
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
const OWN: [Own; 5] = [
    ("poster", "Poster on a wall", include_bytes!("../assets/mockups/poster.png"), [(500.0, 150.0), (1060.0, 215.0), (1060.0, 895.0), (500.0, 960.0)]),
    ("framed", "Framed print", include_bytes!("../assets/mockups/framed.png"), [(570.0, 240.0), (1030.0, 240.0), (1030.0, 920.0), (570.0, 920.0)]),
    ("phone", "Phone screen", include_bytes!("../assets/mockups/phone.png"), [(602.0, 116.0), (998.0, 116.0), (998.0, 1084.0), (602.0, 1084.0)]),
    ("book", "Book cover", include_bytes!("../assets/mockups/book.png"), [(520.0, 150.0), (1010.0, 205.0), (1000.0, 1010.0), (510.0, 1060.0)]),
    ("mug", "Mug", include_bytes!("../assets/mockups/mug.png"), [(560.0, 380.0), (1000.0, 380.0), (1000.0, 940.0), (560.0, 940.0)]),
];

/// The app's own templates whose place is bent: id, degrees of the cylinder seen, sag.
const BENT: [(&str, f64, f64); 1] = [("mug", 120.0, 0.06)];

pub struct Template {
    pub picture: Pixels,
    pub corners: Corners,
    pub light: f64,
    /// White where the picture shows, as large as the picture.
    pub mask: Option<Vec<u8>>,
    /// The place bent round a cylinder (degrees seen) with its edges sagging (share of height).
    pub curve: f64,
    pub bow: f64,
    /// The grey of a map of folds, as large as the picture, and the most it moves a pixel.
    pub displace: Option<Vec<u8>>,
    pub depth: f64,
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
        let (curve, bow) = BENT.iter().find(|(key, _, _)| *key == id).map_or((0.0, 0.0), |(_, curve, bow)| (*curve, *bow));
        return Some(Template { picture: own_picture(index), corners: OWN[index].3.to_vec(), light: 1.0, mask: None, curve, bow, displace: None, depth: 0.0 });
    }
    let (addon, stem) = id.split_once('/')?;
    let (_, folder) = folders(data).into_iter().find(|(one, _)| one == addon)?;
    let path = folder.join(format!("{stem}.json"));
    if crate::request::basename(stem) != stem || !path.is_file() {
        return None;
    }
    let read = addon_store::read_template(&path).ok()?;
    let picture = pictures::open(&std::fs::read(&read.picture).ok()?)?.rgb;
    let plane_of = |path: &std::path::PathBuf| -> Option<Vec<u8>> {
        let opened = pictures::open(&std::fs::read(path).ok()?)?.rgb;
        let plane = Pixels::new(opened.width, opened.height, 1, grey(&opened));
        let sized = if (plane.width, plane.height) == (picture.width, picture.height) {
            plane
        } else {
            pictures::resize(&plane, picture.width, picture.height, Filter::Bicubic, [0.0, 0.0, f64::from(plane.width), f64::from(plane.height)])
        };
        Some(sized.data)
    };
    let mask = match &read.mask {
        Some(path) => Some(plane_of(path)?),
        None => None,
    };
    let displace = match &read.displace {
        Some(path) => Some(plane_of(path)?),
        None => None,
    };
    Some(Template { picture, corners: read.corners, light: read.light, mask, curve: read.curve, bow: read.bow, displace, depth: read.depth })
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
            return Err("The template corners do not form an area.".into());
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

/// How much longer the arc of a cylinder is than the width it is seen at.
fn arc_ratio(curve: f64) -> f64 {
    let half = curve.to_radians() / 2.0;
    if half < 1e-6 { 1.0 } else { half / half.sin() }
}

/// A plane's value at (x, y) by bilinear weights, with its coverage: 0 outside it.
fn sample(picture: &Pixels, x: f64, y: f64, c: usize) -> (f64, f64) {
    let (w, h) = (f64::from(picture.width), f64::from(picture.height));
    if x < -0.5 || y < -0.5 || x > w - 0.5 || y > h - 0.5 {
        return (0.0, 0.0);
    }
    let (x, y) = (x.clamp(0.0, w - 1.0), y.clamp(0.0, h - 1.0));
    let (x0, y0) = (x.floor() as usize, y.floor() as usize);
    let (x1, y1) = ((x0 + 1).min(picture.width as usize - 1), (y0 + 1).min(picture.height as usize - 1));
    let (dx, dy) = (x - x0 as f64, y - y0 as f64);
    let at = |x: usize, y: usize| f64::from(picture.data[(y * picture.width as usize + x) * picture.channels + c]);
    let top = at(x0, y0) * (1.0 - dx) + at(x1, y0) * dx;
    let bottom = at(x0, y1) * (1.0 - dx) + at(x1, y1) * dx;
    (top * (1.0 - dy) + bottom * dy, 1.0)
}

/// The picture as a place bent round a cylinder shows it, flat at `ratio`: its middle seen
/// whole, its sides narrowing as they turn away (`curve` degrees seen), the rows sagging at the
/// middle by `bow` of the height (the rims of a mug seen from a little above). With a plane of
/// coverage: 255 where the picture is, 0 where the sag leaves none.
fn bend(piece: &Pixels, ratio: f64, curve: f64, bow: f64) -> (Pixels, Pixels) {
    let height = piece.height.max(1);
    let width = ((f64::from(height) * ratio).round() as u32).max(1);
    let (w, h) = (f64::from(width), f64::from(height));
    let half = curve.to_radians() / 2.0;
    let sag = bow * h;
    let mut out = vec![0u8; width as usize * height as usize * 3];
    let mut seen = vec![0u8; width as usize * height as usize];
    for x in 0..width as usize {
        let u = (x as f64 + 0.5) / w * 2.0 - 1.0;
        // Where on the arc this column is, and so where in the picture.
        let (along, drop) = if half < 1e-6 {
            (u, 1.0 - u * u)
        } else {
            let angle = (u * half.sin()).asin();
            (angle / half, (angle.cos() - half.cos()) / (1.0 - half.cos()))
        };
        let sx = (along + 1.0) / 2.0 * f64::from(piece.width) - 0.5;
        let shift = sag * drop;
        let scale = h / (h - sag).max(1.0);
        for y in 0..height as usize {
            let sy = (y as f64 + 0.5 - shift) * scale - 0.5;
            let index = y * width as usize + x;
            let mut cover = 0.0;
            for c in 0..3 {
                let (value, there) = sample(piece, sx, sy, c);
                out[index * 3 + c] = value.round().clamp(0.0, 255.0) as u8;
                cover = there;
            }
            seen[index] = (cover * 255.0) as u8;
        }
    }
    (Pixels::new(width, height, 3, out), Pixels::new(width, height, 1, seen))
}

/// Each pixel taken from where the map's grey sends it: mid grey stays, white and black move
/// it by up to `depth` pixels (both ways along each axis), as folds of cloth do.
fn displaced(picture: &Pixels, map: &[u8], depth: f64) -> Pixels {
    let mut out = vec![0u8; picture.data.len()];
    let channels = picture.channels;
    for y in 0..picture.height as usize {
        for x in 0..picture.width as usize {
            let index = y * picture.width as usize + x;
            let offset = (f64::from(map[index]) - 128.0) / 128.0 * depth;
            for c in 0..channels {
                let (value, there) = sample(picture, x as f64 + offset, y as f64 + offset, c);
                out[index * channels + c] = (value * there).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    Pixels::new(picture.width, picture.height, channels, out)
}

/// `ImageChops.multiply` of two planes of the same size.
fn multiply(a: &[u8], b: &[u8]) -> Vec<u8> {
    a.iter().zip(b).map(|(x, y)| ((u32::from(*x) * u32::from(*y)) / 255) as u8).collect()
}

/// The picture brought into the template's place, and where it shows there.
fn laid(picture: &Pixels, template: &Template) -> Result<(Pixels, Vec<u8>), String> {
    let corners = &template.corners;
    let (tw, th) = (template.picture.width, template.picture.height);
    let (mut warped, mut shown) = if template.curve > 0.0 || template.bow > 0.0 {
        // Bent: the picture's arc laid on the place, its coverage warped with it as its edge.
        let ratio = aspect(corners);
        let (piece, seen) = bend(&cover(picture, ratio * arc_ratio(template.curve)), ratio, template.curve, template.bow);
        let (w, h) = (f64::from(piece.width), f64::from(piece.height));
        let a = coefficients(corners, &[(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)])?;
        (perspective(&piece, tw, th, &a), perspective(&seen, tw, th, &a).data)
    } else {
        let piece = cover(picture, aspect(corners));
        let (w, h) = (f64::from(piece.width), f64::from(piece.height));
        let source = [(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)];
        let warped = perspective(&piece, tw, th, &coefficients(corners, &source)?);
        // Where it shows: the place, drawn large for a smooth edge.
        let (bw, bh) = (tw as usize * SUPER as usize, th as usize * SUPER as usize);
        let mut big = vec![0u8; bw * bh];
        let points: Vec<(f64, f64)> = corners.iter().map(|(x, y)| (x * SUPER, y * SUPER)).collect();
        crate::draw::polygon(&mut crate::draw::Canvas { data: &mut big, width: bw, height: bh, channels: 1 }, &points, &[255]);
        let big = Pixels::new(bw as u32, bh as u32, 1, big);
        (warped, pictures::resize(&big, tw, th, Filter::Lanczos, [0.0, 0.0, bw as f64, bh as f64]).data)
    };
    if let Some(map) = &template.displace {
        warped = displaced(&warped, map, template.depth);
        shown = displaced(&Pixels::new(tw, th, 1, shown), map, template.depth).data;
    }
    Ok((warped, shown))
}

/// `mockups.place`: the picture put into the template's place, in perspective, under the
/// template's light.
pub fn place(picture: &Pixels, template: &Template) -> Result<Pixels, String> {
    let (picture, alpha) = &pictures::parted(picture);
    let (mut warped, mut shown) = laid(picture, template)?;
    if let Some(alpha) = alpha {
        // A picture cut out: the template shows through what is clear in it.
        let (clear, _) = laid(&Pixels::new(picture.width, picture.height, 3, alpha.iter().flat_map(|a| [*a; 3]).collect()), template)?;
        shown = multiply(&shown, &clear.data.iter().step_by(3).copied().collect::<Vec<u8>>());
    }
    // The template's own mask.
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

    fn gradient(width: u32, height: u32) -> Pixels {
        let mut data = Vec::new();
        for y in 0..height {
            for x in 0..width {
                data.extend([(x * 255 / (width - 1)) as u8, (y * 255 / (height - 1)) as u8, 128]);
            }
        }
        Pixels::new(width, height, 3, data)
    }

    fn at(picture: &Pixels, x: usize, y: usize, c: usize) -> u8 {
        picture.data[(y * picture.width as usize + x) * picture.channels + c]
    }

    #[test]
    fn edit_003_the_template_shows_through_a_picture_cut_out() {
        let template = Template { picture: Pixels::new(80, 80, 3, [0, 255, 0].repeat(6400)), corners: vec![(20.0, 20.0), (60.0, 20.0), (60.0, 60.0), (20.0, 60.0)], light: 0.0,
            mask: None, curve: 0.0, bow: 0.0, displace: None, depth: 0.0 };
        let picture = Pixels::new(40, 40, 4, (0..1600).flat_map(|at| if at % 40 < 20 { [0, 0, 255, 0] } else { [255, 0, 0, 255] }).collect());
        let made = place(&picture, &template).unwrap();
        let of = |x: usize| [0, 1, 2].map(|c| at(&made, x, 40, c));
        assert_eq!((of(28), of(52)), ([0, 255, 0], [255, 0, 0]));
    }

    #[test]
    fn a_cylinder_shows_its_middle_whole_and_narrows_its_sides() {
        assert!((arc_ratio(0.0) - 1.0).abs() < 1e-9 && (arc_ratio(180.0) - std::f64::consts::FRAC_PI_2).abs() < 1e-9);
        let piece = gradient(201, 100);
        // Flat: the picture as it is, seen all over.
        let (flat, seen) = bend(&piece, 2.01, 0.0, 0.0);
        assert_eq!((flat.width, flat.height), (201, 100));
        assert!(seen.data.iter().all(|value| *value == 255));
        assert_eq!((at(&flat, 0, 50, 0), at(&flat, 100, 50, 0), at(&flat, 200, 50, 1)), (at(&piece, 0, 50, 0), at(&piece, 100, 50, 0), at(&piece, 200, 50, 1)));
        // Round: the middle stays and is drawn wider, the sides squeezed as they turn away: a
        // column a quarter in shows a point of the picture nearer its middle.
        let (round, _) = bend(&piece, 2.01, 160.0, 0.0);
        assert!((i32::from(at(&round, 100, 50, 0)) - 127).abs() <= 1);
        assert!(at(&round, 50, 50, 0) > at(&piece, 50, 50, 0) + 10, "{} {}", at(&round, 50, 50, 0), at(&piece, 50, 50, 0));
        assert!(at(&round, 150, 50, 0) < at(&piece, 150, 50, 0) - 10);
        // Near a side the picture runs by faster: 10 columns hold its first 22 (of 201: 28 of 255).
        assert!((25..=31).contains(&at(&round, 10, 50, 0)), "{}", at(&round, 10, 50, 0));
        // Both edges of the picture still reach the place's sides.
        assert!(at(&round, 0, 50, 0) < 6 && at(&round, 200, 50, 0) > 249);
    }

    #[test]
    fn the_rows_sag_at_the_middle() {
        let piece = gradient(201, 100);
        let (sagging, seen) = bend(&piece, 2.01, 120.0, 0.2);
        // At the middle the top is empty and the bottom row is the picture's; at the sides the reverse.
        assert_eq!((at(&seen, 100, 5, 0), at(&seen, 100, 99, 0), at(&seen, 0, 2, 0), at(&seen, 0, 95, 0)), (0, 255, 255, 0));
        assert!(at(&sagging, 100, 99, 1) > 245 && at(&sagging, 0, 0, 1) < 10);
        // The rows are squeezed into the height left: the middle shows the picture's top row too.
        assert!(at(&sagging, 100, 21, 1) < 12, "{}", at(&sagging, 100, 21, 1));
    }

    #[test]
    fn a_map_of_folds_moves_the_picture() {
        let picture = gradient(64, 64);
        let still = displaced(&picture, &[128; 64 * 64], 10.0);
        assert_eq!(still.data, picture.data);
        let mut map = vec![128u8; 64 * 64];
        map[32 * 64 + 20] = 255;
        map[32 * 64 + 40] = 0;
        let moved = displaced(&picture, &map, 10.0);
        // White takes the pixel from 10 further on each axis, black from 10 back.
        assert!((i32::from(at(&moved, 20, 32, 0)) - i32::from(at(&picture, 30, 42, 0))).abs() <= 1);
        assert!((i32::from(at(&moved, 20, 32, 1)) - i32::from(at(&picture, 30, 42, 1))).abs() <= 1);
        assert!((i32::from(at(&moved, 40, 32, 0)) - i32::from(at(&picture, 30, 22, 0))).abs() <= 1);
        assert_eq!(at(&moved, 10, 10, 0), at(&picture, 10, 10, 0));
        // Sent past the picture: nothing there.
        let mut edge = vec![128u8; 64 * 64];
        edge[63 * 64 + 63] = 255;
        assert_eq!(at(&displaced(&picture, &edge, 10.0), 63, 63, 0), 0);
    }

    #[test]
    fn a_template_with_folds_moves_the_placed_picture() {
        let base = Pixels::new(200, 200, 3, vec![200; 200 * 200 * 3]);
        let mut folds = vec![128u8; 200 * 200];
        for value in folds.iter_mut().skip(100 * 200) {
            *value = 255;
        }
        let flat = Template { picture: base.clone(), corners: vec![(20.0, 20.0), (180.0, 20.0), (180.0, 180.0), (20.0, 180.0)], light: 0.0, mask: None,
                              curve: 0.0, bow: 0.0, displace: None, depth: 0.0 };
        let folded = Template { displace: Some(folds), depth: 30.0, ..flat_copy(&flat) };
        let picture = gradient(160, 160);
        let (a, b) = (place(&picture, &flat).expect("flat"), place(&picture, &folded).expect("folded"));
        // Above the fold nothing moves; below it the picture is taken from 30 further on.
        assert_eq!(at(&a, 100, 60, 0), at(&b, 100, 60, 0));
        assert!((i32::from(at(&b, 100, 120, 0)) - i32::from(at(&a, 130, 150, 0))).abs() <= 2, "{} {}", at(&b, 100, 120, 0), at(&a, 130, 150, 0));
        // Moved past the place: the template shows there.
        assert_eq!(at(&b, 170, 170, 0), 200);
    }

    fn flat_copy(template: &Template) -> Template {
        Template { picture: template.picture.clone(), corners: template.corners.clone(), light: template.light, mask: None, curve: 0.0, bow: 0.0,
                   displace: None, depth: 0.0 }
    }

    #[test]
    fn the_mug_is_bent_and_the_others_are_flat() {
        let mug = get(Path::new("."), "mug").expect("the mug");
        assert_eq!((mug.curve, mug.bow), (120.0, 0.06));
        let poster = get(Path::new("."), "poster").expect("the poster");
        assert_eq!((poster.curve, poster.bow, poster.displace.is_none()), (0.0, 0.0, true));
        let placed = place(&gradient(300, 300), &mug).expect("placed");
        // The picture is on the mug's face, none of it past the place's sides.
        assert_eq!((placed.width, placed.height), (1600, 1200));
        let before = own_picture(4);
        assert_ne!(at(&placed, 780, 660, 2), at(&before, 780, 660, 2));
        assert_eq!(at(&placed, 540, 660, 0), at(&before, 540, 660, 0));
        assert_eq!(at(&placed, 1020, 660, 0), at(&before, 1020, 660, 0));
    }

    #[test]
    fn the_corners_of_a_line_make_no_place() {
        let line = [(0.0, 0.0), (1.0, 0.0), (2.0, 0.0), (3.0, 0.0)];
        assert!(coefficients(&line, &line).is_err());
    }
}
