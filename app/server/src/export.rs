//! Export: pictures of the library written out as PNG, JPEG or WebP,
//! made smaller when asked (never larger), with their generation settings kept or taken off, and
//! a watermark stamped on: a line of text in a font of this computer, or a picture with alpha
//! kept in the data folder (`marks/`). One picture goes to the browser as a file, many as a
//! `.zip`, or all of them into a folder of this computer. The library's own files are only read.
//!
//! - The settings go with the pictures as A1111 writes them: a PNG's `parameters` text, the
//!   UserComment of the EXIF block of a JPEG or a WebP (`UNICODE\0` and UTF-16, as piexif).
//! - A smaller picture is Pillow's Lanczos, its alpha premultiplied as Pillow does it.
//! - A watermark's size and margin are shares of the picture's short side, so it looks the same
//!   on a picture of any size; it is stamped after the picture is made smaller.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use ab_glyph::{Font, FontVec, PxScale, ScaleFont};
use serde_json::{json, Map, Value};

use crate::pictures::{self, Filter, Pixels};

pub const PLACES: [&str; 9] = ["top-left", "top", "top-right", "left", "centre", "right", "bottom-left", "bottom", "bottom-right"];
/// The most pictures one export takes.
pub const MOST: usize = 2000;
/// From this quality on a JPEG keeps the colours at full resolution (4:4:4): thin red and blue lines are
/// not blurred. Below it the colours are halved, as JPEGs usually are, and the file is a third smaller.
const FULL_COLOUR: u8 = 95;
/// Exports remembered, with their files, for the page to fetch.
const KEEP: usize = 10;
/// The most a watermark picture may weigh when it is added.
pub const MOST_MARK_BYTES: usize = 20 * 1024 * 1024;
/// The largest JPEG APP1 segment's body.
const MOST_APP1: usize = 65533;

const SETTINGS: &str = "Export settings must be an object.";
const FORMAT: &str = "Export as PNG, JPEG or WebP.";
const QUALITY: &str = "Quality is a whole number from 60 to 100.";
const LOSSLESS: &str = "Lossless is on or off.";
const SIDE: &str = "The long side is a whole number from 512 to 8192, or the original size.";
const WORDS: &str = "Say whether the generation settings go with the pictures.";
const MARK: &str = "A watermark is none, text or a picture.";
const TEXT: &str = "The watermark's text is 1 to 200 characters on one line.";
const COLOUR: &str = "A colour is written #rrggbb.";
const EDGE: &str = "Choose no edge, an outline or a shadow for the text.";
const PLACE: &str = "Choose one of nine positions, from top-left to bottom-right.";
const MARGIN: &str = "The margin is 0 to 25 % of the short side.";
const SIZE: &str = "The size is 1 to 50 % of the short side.";
const OPACITY: &str = "Opacity is 0 to 100 %.";
const NAMES: &str = "A file name pattern is 1 to 120 characters.";
pub const NO_FONT: &str = "That font is not on this computer.";
pub const NO_MARK: &str = "That watermark picture is not kept here.";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Format {
    Png,
    Jpeg,
    Webp,
}

impl Format {
    pub fn ending(self) -> &'static str {
        match self {
            Format::Png => "png",
            Format::Jpeg => "jpg",
            Format::Webp => "webp",
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Format::Png => "image/png",
            Format::Jpeg => "image/jpeg",
            Format::Webp => "image/webp",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Edge {
    None,
    Outline,
    Shadow,
}

#[derive(Clone, Debug, PartialEq)]
pub enum MarkKind {
    None,
    Text { text: String, font: String, colour: [u8; 3], edge: Edge },
    Picture { name: String },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub kind: MarkKind,
    /// An index into PLACES.
    pub place: usize,
    /// Shares of the short side, in %.
    pub margin: f64,
    pub size: f64,
    pub opacity: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub format: Format,
    pub quality: u8,
    pub lossless: bool,
    pub long_side: Option<u32>,
    pub words: bool,
    pub mark: Mark,
    pub names: String,
}

impl Settings {
    /// What the list of saved files keeps of them (saved.rs).
    pub fn told(&self) -> Value {
        let mark = match &self.mark.kind {
            MarkKind::None => Value::Null,
            MarkKind::Text { text, .. } => json!({"text": text}),
            MarkKind::Picture { name } => json!({"picture": name}),
        };
        let lossy = self.format == Format::Jpeg || (self.format == Format::Webp && !self.lossless);
        json!({"kind": "export", "format": self.format.ending(), "quality": lossy.then_some(self.quality), "long_side": self.long_side, "words": self.words, "mark": mark})
    }
}

fn whole_in(value: &Value, low: i64, high: i64) -> Option<i64> {
    value.as_i64().filter(|n| !value.is_boolean() && (low..=high).contains(n))
}

fn number_in(value: &Value, low: f64, high: f64) -> Option<f64> {
    value.as_f64().filter(|n| !value.is_boolean() && n.is_finite() && (low..=high).contains(n))
}

/// A colour as the page writes it, #rrggbb.
pub fn colour_of(value: &Value) -> Option<[u8; 3]> {
    let text = value.as_str()?.strip_prefix('#')?;
    if text.len() != 6 || !text.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let byte = |at: usize| u8::from_str_radix(&text[at..at + 2], 16).ok();
    Some([byte(0)?, byte(2)?, byte(4)?])
}

/// The settings as the page sends them, each checked; what is left out takes its default, but
/// `words` must be said (keeping or taking off the settings is never chosen for the user).
pub fn clean(given: Option<&Value>) -> Result<Settings, String> {
    let Some(Value::Object(given)) = given else { return Err(SETTINGS.into()) };
    let field = |key: &str| given.get(key).filter(|value| !value.is_null());
    let format = match field("format").map(|value| value.as_str()) {
        None => Format::Png,
        Some(Some("png")) => Format::Png,
        Some(Some("jpeg")) => Format::Jpeg,
        Some(Some("webp")) => Format::Webp,
        Some(_) => return Err(FORMAT.into()),
    };
    let quality = match field("quality") {
        None => 92,
        Some(value) => whole_in(value, 60, 100).ok_or(QUALITY)? as u8,
    };
    let lossless = match field("lossless") {
        None => false,
        Some(value) => value.as_bool().ok_or(LOSSLESS)?,
    };
    let long_side = match field("long_side") {
        None => None,
        Some(value) => Some(whole_in(value, 512, 8192).ok_or(SIDE)? as u32),
    };
    let words = field("words").and_then(Value::as_bool).ok_or(WORDS)?;
    let names = match field("names") {
        None => "{seed}".to_string(),
        Some(value) => {
            let text = value.as_str().map(str::trim).ok_or(NAMES)?;
            if text.is_empty() || text.chars().count() > 120 {
                return Err(NAMES.into());
            }
            text.to_string()
        }
    };
    let mark = match field("mark") {
        None => Mark { kind: MarkKind::None, place: 8, margin: 3.0, size: 5.0, opacity: 60.0 },
        Some(Value::Object(mark)) => clean_mark(mark)?,
        Some(_) => return Err(MARK.into()),
    };
    Ok(Settings { format, quality, lossless, long_side, words, mark, names })
}

fn clean_mark(given: &Map<String, Value>) -> Result<Mark, String> {
    let field = |key: &str| given.get(key).filter(|value| !value.is_null());
    let place = match field("place") {
        None => 8,
        Some(value) => value.as_str().and_then(|place| PLACES.iter().position(|known| *known == place)).ok_or(PLACE)?,
    };
    let margin = match field("margin") {
        None => 3.0,
        Some(value) => number_in(value, 0.0, 25.0).ok_or(MARGIN)?,
    };
    let size = match field("size") {
        None => 5.0,
        Some(value) => number_in(value, 1.0, 50.0).ok_or(SIZE)?,
    };
    let opacity = match field("opacity") {
        None => 60.0,
        Some(value) => number_in(value, 0.0, 100.0).ok_or(OPACITY)?,
    };
    let kind = match field("kind").map(|value| value.as_str()) {
        None | Some(Some("none")) => MarkKind::None,
        Some(Some("text")) => {
            let text = field("text").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if text.is_empty() || text.chars().count() > 200 || text.contains(['\n', '\r']) {
                return Err(TEXT.into());
            }
            let font = field("font").and_then(Value::as_str).unwrap_or("").to_string();
            if font.is_empty() {
                return Err(NO_FONT.into());
            }
            let colour = match field("colour") {
                None => [255, 255, 255],
                Some(value) => colour_of(value).ok_or(COLOUR)?,
            };
            let edge = match field("edge").map(|value| value.as_str()) {
                None | Some(Some("none")) => Edge::None,
                Some(Some("outline")) => Edge::Outline,
                Some(Some("shadow")) => Edge::Shadow,
                Some(_) => return Err(EDGE.into()),
            };
            MarkKind::Text { text: text.to_string(), font, colour, edge }
        }
        Some(Some("picture")) => {
            let name = field("picture").and_then(Value::as_str).unwrap_or("");
            if !mark_name_ok(name) {
                return Err(NO_MARK.into());
            }
            MarkKind::Picture { name: name.to_string() }
        }
        Some(_) => return Err(MARK.into()),
    };
    Ok(Mark { kind, place, margin, size, opacity })
}

// ------------------------------------------------------------------ watermark pictures

/// A watermark picture's name: what `mark_name` makes of a file name.
pub fn mark_name_ok(name: &str) -> bool {
    !name.is_empty() && name == mark_name(name)
}

/// A name for a watermark picture kept in `marks/`: letters, digits, spaces, `-` and `_`, at
/// most 60 characters, "mark" when nothing is left.
const MARK_NAME: usize = 60;

pub fn mark_name(given: &str) -> String {
    let stem = given.rsplit(['/', '\\']).next().unwrap_or("");
    let stem = stem.rsplit_once('.').map_or(stem, |(stem, _)| if stem.is_empty() { "" } else { stem });
    let kept: String = stem.chars().filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_')).take(MARK_NAME).collect();
    let kept = kept.trim().to_string();
    if kept.is_empty() { "mark".into() } else { kept }
}

pub fn marks_folder(data: &Path) -> PathBuf {
    data.join("marks")
}

/// The watermark pictures kept, by name.
pub fn marks(data: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(marks_folder(data))
        .map(|entries| {
            entries
                .flatten()
                .filter_map(|entry| entry.file_name().to_str().and_then(|name| name.strip_suffix(".png")).map(str::to_string))
                .filter(|name| mark_name_ok(name))
                .collect()
        })
        .unwrap_or_default();
    names.sort_by_key(|name| name.to_lowercase());
    names
}

/// A picture kept as a watermark: opened, written as a PNG (alpha kept) under a name not taken.
pub fn add_mark(data: &Path, given_name: &str, bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > MOST_MARK_BYTES {
        return Err("That picture is too large for a watermark.".into());
    }
    let opened = pictures::brought(bytes).ok_or("That is not a picture.")?;
    if opened.rgb.width > 4096 || opened.rgb.height > 4096 {
        return Err("A watermark picture is at most 4096 pixels a side.".into());
    }
    let folder = marks_folder(data);
    std::fs::create_dir_all(&folder).map_err(|_| "The watermark could not be saved.")?;
    let stem = mark_name(given_name);
    let mut name = stem.clone();
    let mut n = 2;
    while folder.join(format!("{name}.png")).exists() {
        // Never longer than a name may be: a longer one is not listed and cannot be removed.
        let more = format!("-{n}");
        name = format!("{}{more}", stem.chars().take(MARK_NAME - more.len()).collect::<String>().trim_end());
        n += 1;
    }
    let picture = joined(&opened.rgb, opened.alpha.as_deref());
    std::fs::write(folder.join(format!("{name}.png")), pictures::png(&picture, &[])).map_err(|_| "The watermark could not be saved.")?;
    Ok(name)
}

// ------------------------------------------------------------------ pictures

/// RGB and alpha as one RGBA picture, or the RGB as it is.
pub fn joined(rgb: &Pixels, alpha: Option<&[u8]>) -> Pixels {
    match alpha {
        None => rgb.clone(),
        Some(alpha) => {
            let mut data = Vec::with_capacity(alpha.len() * 4);
            for (pixel, a) in rgb.data.as_chunks::<3>().0.iter().zip(alpha) {
                data.extend_from_slice(pixel);
                data.push(*a);
            }
            Pixels::new(rgb.width, rgb.height, 4, data)
        }
    }
}

/// The size a picture is made: its long side `long_side` when it is longer, else as it is.
pub fn sized(width: u32, height: u32, long_side: Option<u32>) -> (u32, u32) {
    match long_side {
        Some(side) if width.max(height) > side => {
            let scale = f64::from(side) / f64::from(width.max(height));
            ((f64::from(width) * scale).round().max(1.0) as u32, (f64::from(height) * scale).round().max(1.0) as u32)
        }
        _ => (width, height),
    }
}

/// `Image.resize(size, LANCZOS)` of RGB with an alpha channel or not: with alpha, the colours
/// premultiplied (Pillow's RGBa) and divided again after.
pub fn resized(rgb: &Pixels, alpha: Option<&[u8]>, width: u32, height: u32) -> (Pixels, Option<Vec<u8>>) {
    if (width, height) == (rgb.width, rgb.height) {
        return (rgb.clone(), alpha.map(<[u8]>::to_vec));
    }
    let area = [0.0, 0.0, f64::from(rgb.width), f64::from(rgb.height)];
    let Some(alpha) = alpha else { return (pictures::resize(rgb, width, height, Filter::Lanczos, area), None) };
    let mut premultiplied = rgb.data.clone();
    for (index, value) in premultiplied.iter_mut().enumerate() {
        let a = u32::from(alpha[index / 3]);
        *value = ((u32::from(*value) * a + 127) / 255) as u8;
    }
    let colours = pictures::resize(&Pixels::new(rgb.width, rgb.height, 3, premultiplied), width, height, Filter::Lanczos, area);
    let kept = pictures::resize(&Pixels::new(rgb.width, rgb.height, 1, alpha.to_vec()), width, height, Filter::Lanczos, area).data;
    let mut data = colours.data;
    for (index, value) in data.iter_mut().enumerate() {
        let a = u32::from(kept[index / 3]);
        *value = (u32::from(*value) * 255 + a / 2).checked_div(a).unwrap_or(0).min(255) as u8;
    }
    (Pixels::new(width, height, 3, data), Some(kept))
}

/// A watermark ready to stamp: straight colours and an alpha of 0..1 for each pixel.
#[derive(Clone, Debug)]
pub struct Layer {
    pub width: usize,
    pub height: usize,
    pub rgb: Vec<[f32; 3]>,
    pub alpha: Vec<f32>,
}

/// The largest coverage within `radius` of each pixel (a round brush).
fn dilated(coverage: &[f32], width: usize, height: usize, radius: i64) -> Vec<f32> {
    if radius <= 0 {
        return coverage.to_vec();
    }
    // The brush is a stack of rows: each row's largest value within the brush's width there, the
    // same for every row of it, then the largest of the rows above and below.
    let mut out = vec![0f32; coverage.len()];
    for dy in 0..=radius {
        let half = (0..=radius).rev().find(|dx| dx * dx + dy * dy <= radius * radius).unwrap_or(0) as usize;
        let mut wide = Vec::with_capacity(coverage.len());
        for row in coverage.chunks(width) {
            widest(row, half, &mut wide);
        }
        for (y, row) in wide.chunks(width).enumerate() {
            for to in [y as i64 - dy, y as i64 + dy] {
                if (0..height as i64).contains(&to) {
                    let to = to as usize * width;
                    for (most, value) in out[to..to + width].iter_mut().zip(row) {
                        *most = most.max(*value);
                    }
                }
            }
        }
    }
    out
}

/// The largest value within `half` places of each one of a row, put after `out` (van Herk: the
/// running largest of blocks of the window's width, from the left and from the right).
fn widest(row: &[f32], half: usize, out: &mut Vec<f32>) {
    let block = 2 * half + 1;
    let long = row.len() + 2 * half;
    let at = |index: usize| if index < half { 0.0 } else { row.get(index - half).copied().unwrap_or(0.0) };
    let (mut left, mut right) = (vec![0f32; long], vec![0f32; long]);
    for index in 0..long {
        left[index] = if index % block == 0 { at(index) } else { left[index - 1].max(at(index)) };
    }
    for index in (0..long).rev() {
        right[index] = if index + 1 == long || (index + 1) % block == 0 { at(index) } else { right[index + 1].max(at(index)) };
    }
    out.extend((0..row.len()).map(|index| right[index].max(left[index + 2 * half])));
}

/// A font file opened (the first face of a collection).
pub fn open_font(path: &Path) -> Option<FontVec> {
    let bytes = std::fs::read(path).ok()?;
    FontVec::try_from_vec_and_index(bytes, 0).ok()
}

/// The letters of `text` this font has none for: they would be drawn as empty boxes.
pub fn lacking(font: &FontVec, text: &str) -> String {
    let mut found = String::new();
    for c in text.chars() {
        if !c.is_whitespace() && !c.is_control() && !found.contains(c) && font.glyph_id(c).0 == 0 {
            found.push(c);
        }
    }
    found
}

/// A line of text `height` pixels high (the font's ascent to descent), in `colour`, with an
/// edge to stand out on any picture: an outline or a shadow in black, or in white for a dark
/// colour.
pub fn text_layer(font: &FontVec, text: &str, height: f32, colour: [u8; 3], edge: Edge) -> Layer {
    let scale = PxScale::from(height.max(1.0));
    let scaled = font.as_scaled(scale);
    let (ascent, descent) = (scaled.ascent(), scaled.descent());
    let radius = if edge == Edge::None { 0 } else { (height * 0.06).round().max(1.0) as i64 };
    let pad = radius as usize * 2;
    let mut caret = 0f32;
    let mut last = None;
    let mut glyphs = Vec::new();
    for c in text.chars() {
        let id = scaled.glyph_id(c);
        if let Some(before) = last {
            caret += scaled.kern(before, id);
        }
        glyphs.push(id.with_scale_and_position(scale, ab_glyph::point(caret, ascent)));
        caret += scaled.h_advance(id);
        last = Some(id);
    }
    let width = caret.ceil().max(1.0) as usize + 2 * pad;
    let rows = (ascent - descent).ceil().max(1.0) as usize + 2 * pad;
    let mut coverage = vec![0f32; width * rows];
    for glyph in glyphs {
        let Some(outlined) = font.outline_glyph(glyph) else { continue };
        let bounds = outlined.px_bounds();
        outlined.draw(|x, y, amount| {
            let (px, py) = (bounds.min.x as i64 + i64::from(x) + pad as i64, bounds.min.y as i64 + i64::from(y) + pad as i64);
            if px >= 0 && py >= 0 && (px as usize) < width && (py as usize) < rows {
                let at = py as usize * width + px as usize;
                coverage[at] = coverage[at].max(amount.clamp(0.0, 1.0));
            }
        });
    }
    let behind = match edge {
        Edge::None => vec![0f32; coverage.len()],
        Edge::Outline => dilated(&coverage, width, rows, radius),
        Edge::Shadow => {
            let soft = dilated(&coverage, width, rows, (radius / 2).max(1));
            let mut moved = vec![0f32; coverage.len()];
            for y in 0..rows {
                for x in 0..width {
                    let (sx, sy) = (x as i64 - radius, y as i64 - radius);
                    if sx >= 0 && sy >= 0 {
                        moved[y * width + x] = soft[sy as usize * width + sx as usize] * 0.7;
                    }
                }
            }
            moved
        }
    };
    let light = 0.299 * f32::from(colour[0]) + 0.587 * f32::from(colour[1]) + 0.114 * f32::from(colour[2]);
    let edge_colour = if light > 140.0 { [0f32; 3] } else { [255f32; 3] };
    let fill = colour.map(f32::from);
    let mut layer = Layer { width, height: rows, rgb: vec![[0f32; 3]; coverage.len()], alpha: vec![0f32; coverage.len()] };
    for at in 0..coverage.len() {
        let (front, back) = (coverage[at], behind[at]);
        let a = front + back * (1.0 - front);
        layer.alpha[at] = a;
        if a > 0.0 {
            for c in 0..3 {
                layer.rgb[at][c] = (fill[c] * front + edge_colour[c] * back * (1.0 - front)) / a;
            }
        }
    }
    layer
}

/// A picture as a layer, `width` × `height`.
pub fn picture_layer(rgb: &Pixels, alpha: Option<&[u8]>, width: u32, height: u32) -> Layer {
    let (colours, kept) = resized(rgb, alpha, width.max(1), height.max(1));
    let count = colours.width as usize * colours.height as usize;
    Layer {
        width: colours.width as usize,
        height: colours.height as usize,
        rgb: colours.data.as_chunks::<3>().0.iter().map(|p| p.map(f32::from)).collect(),
        alpha: kept.map_or_else(|| vec![1.0; count], |kept| kept.iter().map(|a| f32::from(*a) / 255.0).collect()),
    }
}

/// Where a layer `size` goes on a picture `picture` at `place` with `margin` pixels: its top left.
pub fn placed(picture: (u32, u32), size: (usize, usize), place: usize, margin: u32) -> (i64, i64) {
    let along = |whole: u32, part: usize, at: usize| -> i64 {
        let (whole, part, margin) = (i64::from(whole), part as i64, i64::from(margin));
        match at {
            0 => margin,
            1 => (whole - part) / 2,
            _ => whole - part - margin,
        }
    };
    (along(picture.0, size.0, place % 3), along(picture.1, size.1, place / 3))
}

/// A layer laid on a picture at (x, y), its alpha times `opacity` (0..1): "over", with the
/// picture's own alpha when it has one.
pub fn stamp(rgb: &mut Pixels, alpha: Option<&mut Vec<u8>>, layer: &Layer, x: i64, y: i64, opacity: f32) {
    let (w, h) = (i64::from(rgb.width), i64::from(rgb.height));
    let mut alpha = alpha;
    for ly in 0..layer.height {
        for lx in 0..layer.width {
            let (px, py) = (x + lx as i64, y + ly as i64);
            if px < 0 || py < 0 || px >= w || py >= h {
                continue;
            }
            let from = ly * layer.width + lx;
            let a = layer.alpha[from] * opacity;
            if a <= 0.0 {
                continue;
            }
            let at = (py * w + px) as usize;
            let under = alpha.as_ref().map_or(1.0, |kept| f32::from(kept[at]) / 255.0);
            let out = a + under * (1.0 - a);
            for c in 0..3 {
                let dst = f32::from(rgb.data[at * 3 + c]);
                let value = if out > 0.0 { (layer.rgb[from][c] * a + dst * under * (1.0 - a)) / out } else { 0.0 };
                rgb.data[at * 3 + c] = value.round().clamp(0.0, 255.0) as u8;
            }
            if let Some(kept) = alpha.as_mut() {
                kept[at] = (out * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

/// What a watermark needs from this computer: the font's file or the watermark picture.
pub enum Material {
    None,
    Font(FontVec),
    Picture(Pixels, Option<Vec<u8>>),
}

/// The material of a mark: its font among `fonts` (name -> file) or its picture in `marks/`.
pub fn material(mark: &Mark, fonts: &HashMap<String, PathBuf>, data: &Path) -> Result<Material, String> {
    match &mark.kind {
        MarkKind::None => Ok(Material::None),
        MarkKind::Text { font, .. } => fonts.get(font).and_then(|path| open_font(path)).map(Material::Font).ok_or_else(|| NO_FONT.to_string()),
        MarkKind::Picture { name } => {
            let bytes = std::fs::read(marks_folder(data).join(format!("{name}.png"))).map_err(|_| NO_MARK.to_string())?;
            let opened = pictures::open(&bytes).ok_or_else(|| NO_MARK.to_string())?;
            Ok(Material::Picture(opened.rgb, opened.alpha))
        }
    }
}

/// The watermark stamped on a picture as it is now.
pub fn marked(rgb: &mut Pixels, alpha: Option<&mut Vec<u8>>, mark: &Mark, material: &Material) {
    let short = f64::from(rgb.width.min(rgb.height));
    let margin = (short * mark.margin / 100.0).round() as u32;
    let room = (rgb.width.saturating_sub(2 * margin).max(1), rgb.height.saturating_sub(2 * margin).max(1));
    let height = (short * mark.size / 100.0).max(1.0);
    let layer = match (&mark.kind, material) {
        (MarkKind::Text { text, colour, edge, .. }, Material::Font(font)) => {
            let first = text_layer(font, text, height as f32, *colour, *edge);
            // Too wide for the picture: drawn again smaller, to fit.
            let fit = (f64::from(room.0) / first.width as f64).min(f64::from(room.1) / first.height as f64);
            if fit < 1.0 { text_layer(font, text, (height * fit * 0.98) as f32, *colour, *edge) } else { first }
        }
        (MarkKind::Picture { .. }, Material::Picture(colours, kept)) => {
            let ratio = f64::from(colours.width) / f64::from(colours.height);
            let (mut w, mut h) = (height * ratio, height);
            let fit = (f64::from(room.0) / w).min(f64::from(room.1) / h).min(1.0);
            w *= fit;
            h *= fit;
            picture_layer(colours, kept.as_deref(), w.round().max(1.0) as u32, h.round().max(1.0) as u32)
        }
        _ => return,
    };
    let (x, y) = placed((rgb.width, rgb.height), (layer.width, layer.height), mark.place, margin);
    stamp(rgb, alpha, &layer, x, y, (mark.opacity / 100.0) as f32);
}

// ------------------------------------------------------------------ files

/// The EXIF block A1111 writes (piexif.dump of an Exif IFD with the UserComment, big-endian):
/// a TIFF header, IFD0 pointing to the Exif IFD, the comment as `UNICODE\0` and UTF-16BE.
pub fn exif_of(words: &str) -> Vec<u8> {
    let mut comment = b"UNICODE\0".to_vec();
    for unit in words.encode_utf16() {
        comment.extend_from_slice(&unit.to_be_bytes());
    }
    let mut out = b"MM\0\x2a".to_vec();
    out.extend_from_slice(&8u32.to_be_bytes());
    // IFD0: one entry, the Exif IFD's place (26).
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&0x8769u16.to_be_bytes());
    out.extend_from_slice(&4u16.to_be_bytes());
    out.extend_from_slice(&1u32.to_be_bytes());
    out.extend_from_slice(&26u32.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes());
    // The Exif IFD: one entry, the UserComment (UNDEFINED) at 44.
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&0x9286u16.to_be_bytes());
    out.extend_from_slice(&7u16.to_be_bytes());
    out.extend_from_slice(&(comment.len() as u32).to_be_bytes());
    out.extend_from_slice(&44u32.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(&comment);
    out
}

/// A JPEG with an EXIF block put right after its start, or None when the block is too long for
/// a JPEG segment.
pub fn jpeg_with_exif(jpeg: &[u8], exif: &[u8]) -> Option<Vec<u8>> {
    let body = [b"Exif\0\0".as_slice(), exif].concat();
    if body.len() > MOST_APP1 || !jpeg.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut out = Vec::with_capacity(jpeg.len() + body.len() + 4);
    out.extend_from_slice(&jpeg[..2]);
    out.extend_from_slice(&[0xFF, 0xE1]);
    out.extend_from_slice(&((body.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(&body);
    out.extend_from_slice(&jpeg[2..]);
    Some(out)
}

/// A WebP made with an EXIF chunk: a simple file wrapped in VP8X, or the VP8X flag set.
pub fn webp_with_exif(webp: &[u8], exif: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    if webp.get(..4)? != b"RIFF" || webp.get(8..12)? != b"WEBP" {
        return None;
    }
    let mut chunks = webp[12..].to_vec();
    if chunks.get(..4)? == b"VP8X" {
        chunks[8] |= 0x08;
    } else {
        let mut head = b"VP8X".to_vec();
        head.extend_from_slice(&10u32.to_le_bytes());
        head.extend_from_slice(&[0x08, 0, 0, 0]);
        head.extend_from_slice(&(width - 1).to_le_bytes()[..3]);
        head.extend_from_slice(&(height - 1).to_le_bytes()[..3]);
        chunks = [head, chunks].concat();
    }
    chunks.extend_from_slice(b"EXIF");
    chunks.extend_from_slice(&(exif.len() as u32).to_le_bytes());
    chunks.extend_from_slice(exif);
    if exif.len() % 2 == 1 {
        chunks.push(0);
    }
    let mut out = b"RIFF".to_vec();
    out.extend_from_slice(&((chunks.len() + 4) as u32).to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&chunks);
    Some(out)
}

/// A WebP of RGB with alpha or not, lossy at `quality` or lossless (exact: the colours under
/// clear pixels kept), by libwebp.
pub fn webp(rgb: &Pixels, alpha: Option<&[u8]>, quality: u8, lossless: bool) -> Vec<u8> {
    use libwebp_sys as webp;
    let Ok(mut config) = webp::WebPConfig::new() else { return Vec::new() };
    config.lossless = i32::from(lossless);
    config.quality = if lossless { 100.0 } else { f32::from(quality) };
    config.alpha_quality = 100;
    config.method = 4;
    config.exact = i32::from(lossless);
    let Ok(mut frame) = webp::WebPPicture::new() else { return Vec::new() };
    frame.width = rgb.width as i32;
    frame.height = rgb.height as i32;
    frame.use_argb = 1;
    // SAFETY: as pictures::webp: the picture and the writer live on this stack until freed below;
    // the ARGB plane libwebp allocates is width × height at argb_stride, filled within it.
    unsafe {
        if webp::WebPValidateConfig(&config) == 0 || webp::WebPPictureAlloc(&mut frame) == 0 {
            return Vec::new();
        }
        let stride = frame.argb_stride as usize;
        let argb = std::slice::from_raw_parts_mut(frame.argb, stride * rgb.height as usize);
        let width = rgb.width as usize;
        for (index, pixel) in rgb.data.as_chunks::<3>().0.iter().enumerate() {
            let a = alpha.map_or(0xff, |alpha| u32::from(alpha[index]));
            argb[(index / width) * stride + index % width] = u32::from(pixel[2]) | (u32::from(pixel[1]) << 8) | (u32::from(pixel[0]) << 16) | (a << 24);
        }
        let mut writer = std::mem::zeroed::<webp::WebPMemoryWriter>();
        webp::WebPMemoryWriterInit(&mut writer);
        frame.writer = Some(webp::WebPMemoryWrite);
        frame.custom_ptr = (&mut writer as *mut webp::WebPMemoryWriter).cast();
        let done = webp::WebPEncode(&config, &mut frame);
        webp::WebPPictureFree(&mut frame);
        let bytes = if done != 0 && !writer.mem.is_null() { std::slice::from_raw_parts(writer.mem, writer.size).to_vec() } else { Vec::new() };
        webp::WebPMemoryWriterClear(&mut writer);
        bytes
    }
}

/// A picture made into the file the settings ask for, and whether its words had to be left out
/// (too long for a JPEG's EXIF).
pub fn encoded(rgb: &Pixels, alpha: Option<&[u8]>, words: &str, settings: &Settings) -> (Vec<u8>, bool) {
    let words = if settings.words { words } else { "" };
    match settings.format {
        Format::Png => {
            let texts: Vec<(&str, &str)> = if words.is_empty() { Vec::new() } else { vec![("parameters", words)] };
            (pictures::png(&joined(rgb, alpha), &texts), false)
        }
        Format::Jpeg => {
            let flat = alpha.map_or_else(|| rgb.clone(), |alpha| pictures::on_white(rgb, alpha));
            let bytes = pictures::jpeg_sampled(&flat, settings.quality, settings.quality >= FULL_COLOUR);
            if words.is_empty() {
                return (bytes, false);
            }
            match jpeg_with_exif(&bytes, &exif_of(words)) {
                Some(with) => (with, false),
                None => (bytes, true),
            }
        }
        Format::Webp => {
            let bytes = webp(rgb, alpha, settings.quality, settings.lossless);
            if words.is_empty() {
                return (bytes, false);
            }
            match webp_with_exif(&bytes, &exif_of(words), rgb.width, rgb.height) {
                Some(with) => (with, false),
                None => (bytes, true),
            }
        }
    }
}

/// One picture made: opened from its file, made smaller, marked, written in its format.
pub struct Made {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub words_left_out: bool,
}

/// The picture as the export makes it, before it is written: smaller and marked.
pub fn prepared(data: &[u8], settings: &Settings, material: &Material) -> Option<(Pixels, Option<Vec<u8>>, String)> {
    let opened = pictures::open(data)?;
    let words = opened.texts.get("parameters").unwrap_or("").to_string();
    let (w, h) = sized(opened.rgb.width, opened.rgb.height, settings.long_side);
    let (mut rgb, mut alpha) = resized(&opened.rgb, opened.alpha.as_deref(), w, h);
    marked(&mut rgb, alpha.as_mut(), &settings.mark, material);
    Some((rgb, alpha, words))
}

pub fn made(data: &[u8], settings: &Settings, material: &Material) -> Option<Made> {
    let (rgb, alpha, words) = prepared(data, settings, material)?;
    let (bytes, words_left_out) = encoded(&rgb, alpha.as_deref(), &words, settings);
    (!bytes.is_empty()).then_some(Made { bytes, width: rgb.width, height: rgb.height, words_left_out })
}

/// A picture to export, as the library knows it.
#[derive(Clone, Debug)]
pub struct Item {
    pub id: String,
    pub file: PathBuf,
    pub seed: String,
    pub date: String,
    /// The checkpoint's file name without its folder and ending; "" when it is not known.
    pub model: String,
    /// The name of the file it was opened from, without its ending; "" for one made here.
    pub name: String,
}

/// A file's name without its ending, when that is a picture's: a dot in the name itself is no ending.
pub fn file_stem(name: &str) -> &str {
    let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
    match name.rsplit_once('.') {
        Some((stem, ending)) if !stem.is_empty() && ["png", "jpg", "jpeg", "jfif", "webp", "avif", "gif", "bmp", "tif", "tiff"].contains(&ending.to_lowercase().as_str()) => stem,
        _ => name,
    }
}

/// The names an export would give, in order, and how many of them had to be numbered because
/// the pattern gives the name of another picture of it or of a file in `folder`.
pub fn names_for(items: &[Item], settings: &Settings, folder: Option<&Path>) -> (Vec<String>, usize) {
    let ending = settings.format.ending();
    let mut taken = HashSet::new();
    let mut numbered = 0;
    let names = items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            let stem = name_of(&settings.names, item, index + 1);
            let name = unique(&stem, ending, &mut taken, folder);
            numbered += usize::from(name != format!("{stem}.{ending}"));
            name
        })
        .collect();
    (names, numbered)
}

/// A file name from the pattern: {seed}, {id}, {n} (1, 2, … in the order asked), {index} (001,
/// 002, …), {model}, {name} (of the file it was opened from; the seed of one made here) and {date} (the day it was made); made safe for every system, "picture" when nothing is left.
pub fn name_of(pattern: &str, item: &Item, n: usize) -> String {
    let model = if item.model.is_empty() { "model" } else { &item.model };
    let filled = pattern.replace("{model}", model).replace("{index}", &format!("{n:03}")).replace("{seed}", &item.seed).replace("{id}", &item.id).replace("{n}", &n.to_string()).replace("{date}", &item.date)
        // Last: what stands in a file's own name is no variable.
        .replace("{name}", if item.name.is_empty() { &item.seed } else { &item.name });
    let cleaned: String = filled.chars().map(|c| if "<>:\"/\\|?*".contains(c) || c <= '\u{1f}' { '_' } else { c }).collect();
    let cleaned = cleaned.trim_matches(|c| c == ' ' || c == '.').to_string();
    let upper = cleaned.to_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&upper.as_str())
        || (upper.len() == 4 && (upper.starts_with("COM") || upper.starts_with("LPT")) && upper.as_bytes()[3].is_ascii_digit());
    let cleaned: String = if reserved { format!("_{cleaned}") } else { cleaned }.chars().take(150).collect();
    if cleaned.is_empty() { "picture".into() } else { cleaned }
}

/// `stem.ending`, or `stem-2.ending`, `stem-3.ending`…: never one already used in this export
/// (`taken`, in lower case) nor a file already in `folder`.
pub fn unique(stem: &str, ending: &str, taken: &mut HashSet<String>, folder: Option<&Path>) -> String {
    let mut n = 1;
    loop {
        let name = if n == 1 { format!("{stem}.{ending}") } else { format!("{stem}-{n}.{ending}") };
        let free = !taken.contains(&name.to_lowercase()) && folder.is_none_or(|folder| !folder.join(&name).exists());
        if free {
            taken.insert(name.to_lowercase());
            return name;
        }
        n += 1;
    }
}

// ------------------------------------------------------------------ runs

/// An export as it goes: how far, and where its files are.
#[derive(Clone, Debug)]
pub struct Run {
    pub id: String,
    pub total: usize,
    pub done: usize,
    /// running, done, failed, cancelled
    pub state: String,
    pub why: String,
    /// What the browser fetches: the one file or the zip.
    pub file: Option<PathBuf>,
    pub file_name: String,
    pub mime: String,
    /// The folder written into.
    pub folder: Option<PathBuf>,
    pub names: Vec<String>,
    pub words_left_out: usize,
    /// Pictures left out: gone from the library, or files that cannot be read.
    pub unread: usize,
    /// What their files would have been called, so that one can find them; of very many the first.
    pub missing: Vec<String>,
    pub stop: Arc<AtomicBool>,
}

impl Run {
    pub fn describe(&self) -> Value {
        json!({"id": self.id, "total": self.total, "done": self.done, "state": self.state, "why": self.why,
               "file": self.file.is_some(), "file_name": self.file_name,
               "folder": self.folder.as_ref().map(|folder| folder.to_string_lossy().trim_start_matches(r"\\?\").to_string()),
               "names": self.names, "words_left_out": self.words_left_out, "unread": self.unread, "missing": self.missing})
    }
}

#[derive(Default, Debug)]
pub struct Exports {
    runs: Mutex<Vec<Run>>,
}

impl Exports {
    /// The folder their files wait in for the browser, emptied at a start: what an earlier one left
    /// there is no run's any more.
    pub fn empty(&self, tmp: &Path) {
        let _ = std::fs::remove_dir_all(tmp);
    }

    /// The ids of those that run: what is cut when the program ends.
    pub fn going(&self) -> Vec<String> {
        self.with(|runs| runs.iter().filter(|run| run.state == "running").map(|run| run.id.clone()).collect())
    }

    fn with<T>(&self, work: impl FnOnce(&mut Vec<Run>) -> T) -> T {
        work(&mut self.runs.lock().unwrap_or_else(std::sync::PoisonError::into_inner))
    }

    /// A new run; the oldest beyond KEEP forgotten with their files, but none that is still going:
    /// without it nobody could stop it or fetch what it makes.
    pub fn start(&self, id: &str, total: usize, folder: Option<PathBuf>) -> Run {
        let run = Run { id: id.into(), total, done: 0, state: "running".into(), why: String::new(), file: None, file_name: String::new(), mime: String::new(),
                        folder, names: Vec::new(), words_left_out: 0, unread: 0, missing: Vec::new(), stop: Arc::new(AtomicBool::new(false)) };
        let gone = self.with(|runs| {
            runs.push(run.clone());
            let mut extra = runs.len().saturating_sub(KEEP);
            runs.extract_if(.., |run| {
                let old = extra > 0 && run.state != "running";
                extra -= usize::from(old);
                old
            }).collect::<Vec<Run>>()
        });
        for old in gone {
            if let Some(file) = old.file {
                let _ = std::fs::remove_file(file);
            }
        }
        run
    }

    pub fn get(&self, id: &str) -> Option<Run> {
        self.with(|runs| runs.iter().find(|run| run.id == id).cloned())
    }

    pub fn update(&self, id: &str, change: impl FnOnce(&mut Run)) {
        self.with(|runs| {
            if let Some(run) = runs.iter_mut().find(|run| run.id == id) {
                change(run);
            }
        });
    }

    pub fn cancel(&self, id: &str) -> bool {
        self.with(|runs| match runs.iter().find(|run| run.id == id) {
            Some(run) if run.state == "running" => {
                run.stop.store(true, Ordering::SeqCst);
                true
            }
            _ => false,
        })
    }
}

/// A file written whole or not at all, and never over another: beside its place first, under a name no
/// other program has, then given its own; what was begun of it is taken away when that fails (a full
/// disk). `name` is asked for a name until there is one that is free at that very moment.
fn whole_file(folder: &Path, mut name: impl FnMut() -> String, write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>) -> std::io::Result<String> {
    let part = folder.join(format!("{}.part", crate::new_id()));
    let mut file = std::fs::File::options().write(true).create_new(true).open(&part)?;
    let done = write(&mut file).and_then(|()| {
        drop(file);
        loop {
            let name = name();
            match named(&part, &folder.join(&name)) {
                Ok(()) => return Ok(name),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
    });
    if done.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    done
}

/// A file given its name, refused when there is one of that name: a second name for it, which no
/// system gives over another file, and the first taken away. A disk without second names (a stick):
/// the name is taken by an empty file first.
fn named(part: &Path, path: &Path) -> std::io::Result<()> {
    match std::fs::hard_link(part, path) {
        Ok(()) => {
            let _ = std::fs::remove_file(part);
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(error),
        Err(_) => {
            std::fs::File::options().write(true).create_new(true).open(path)?;
            std::fs::rename(part, path).inspect_err(|_| {
                let _ = std::fs::remove_file(path);
            })
        }
    }
}

/// Where an export's files go.
pub enum Destination {
    /// Into the browser: one file, or a zip; kept in `tmp` until fetched or forgotten.
    Download(PathBuf),
    Folder(PathBuf),
}

/// An export run to its end on this thread: each picture made and written in turn, the run's
/// state kept in `exports` as it goes; stopped between two pictures when cancelled.
/// The checksum of each file goes into the list of `data` (saved.rs), so that it leads back to its picture.
pub fn run(exports: &Exports, id: &str, items: &[Item], settings: &Settings, material: &Material, into: &Destination, data: &Path) {
    let how = settings.told();
    let stop = exports.get(id).map(|run| run.stop).unwrap_or_default();
    let ending = settings.format.ending();
    let mut taken = HashSet::new();
    let mut names = Vec::new();
    let mut left_out = 0;
    let fail = |why: &str| exports.update(id, |run| {
        run.state = "failed".into();
        run.why = why.into();
    });
    // A download that came to nothing: its file is no use to anyone.
    let forget = || {
        if let Destination::Download(tmp) = into {
            let _ = std::fs::remove_file(tmp.join(format!("{id}.{}", if items.len() > 1 { "zip" } else { ending })));
        }
    };
    let mut zip = match into {
        Destination::Download(tmp) if items.len() > 1 => {
            if std::fs::create_dir_all(tmp).is_err() {
                return fail("The export could not be written.");
            }
            match std::fs::File::create(tmp.join(format!("{id}.zip"))) {
                Ok(file) => Some(zip::ZipWriter::new(file)),
                Err(_) => return fail("The export could not be written."),
            }
        }
        _ => None,
    };
    for (index, item) in items.iter().enumerate() {
        if stop.load(Ordering::SeqCst) {
            drop(zip);
            forget();
            return exports.update(id, |run| run.state = "cancelled".into());
        }
        let Some(made) = std::fs::read(&item.file).ok().and_then(|data| made(&data, settings, material)) else {
            // One bad file does not keep the others back: it is named at the end.
            let name = name_of(&settings.names, item, index + 1);
            exports.update(id, |run| {
                run.done = index + 1;
                run.unread += 1;
                if run.missing.len() < 50 {
                    run.missing.push(name);
                }
            });
            continue;
        };
        left_out += usize::from(made.words_left_out);
        let stem = name_of(&settings.names, item, index + 1);
        let written = match (into, zip.as_mut()) {
            (Destination::Folder(folder), _) => {
                whole_file(folder, || unique(&stem, ending, &mut taken, Some(folder)), |file| std::io::Write::write_all(file, &made.bytes)).ok()
            }
            (Destination::Download(_), Some(writer)) => {
                let name = unique(&stem, ending, &mut taken, None);
                let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
                writer.start_file(name.as_str(), options).ok().and_then(|_| std::io::Write::write_all(writer, &made.bytes).ok()).map(|_| name)
            }
            (Destination::Download(tmp), None) => {
                let name = unique(&stem, ending, &mut taken, None);
                std::fs::create_dir_all(tmp).ok().and_then(|_| std::fs::write(tmp.join(format!("{id}.{ending}")), &made.bytes).ok()).map(|_| name)
            }
        };
        let Some(name) = written else {
            drop(zip);
            forget();
            return fail("The export could not be written.");
        };
        crate::saved::keep(data, &crate::saved::sha_of(&made.bytes), made.bytes.len() as u64, &item.id, &name, &how);
        names.push(name);
        let (done, count, kept) = (index + 1, left_out, names.clone());
        exports.update(id, |run| {
            run.done = done;
            run.words_left_out = count;
            run.names = kept;
        });
    }
    if names.is_empty() {
        drop(zip);
        forget();
        return fail(if items.len() > 1 { "None of the pictures could be read." } else { "A picture could not be read." });
    }
    let (file, file_name, mime) = match into {
        Destination::Folder(_) => (None, String::new(), String::new()),
        Destination::Download(tmp) => match zip.take() {
            Some(writer) => {
                if writer.finish().is_err() {
                    forget();
                    return fail("The export could not be written.");
                }
                (Some(tmp.join(format!("{id}.zip"))), format!("nyxdiffusion-{}.zip", chrono::Local::now().format("%Y-%m-%d")), "application/zip".to_string())
            }
            None => (Some(tmp.join(format!("{id}.{ending}"))), names.first().cloned().unwrap_or_default(), settings.format.mime().to_string()),
        },
    };
    exports.update(id, |run| {
        run.state = "done".into();
        run.file = file;
        run.file_name = file_name;
        run.mime = mime;
    });
}

/// The day a picture was made, from the record's `created` (seconds since 1970), in local time.
pub fn day_of(created: Option<&Value>) -> String {
    let seconds = created.and_then(Value::as_f64).unwrap_or(0.0);
    chrono::DateTime::from_timestamp(seconds as i64, 0).map(|at| at.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_that_could_not_be_written_whole_leaves_nothing() {
        // [EXPORT-011] A full disk: half of the picture is written, then no more.
        let folder = std::env::temp_dir().join(format!("nyxd-whole-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("fox.png");
        let fox = |mut names: std::vec::IntoIter<&'static str>| move || names.next().unwrap().to_string();
        let one = || fox(vec!["fox.png"].into_iter());
        let half = |file: &mut std::fs::File| std::io::Write::write_all(file, b"half").and_then(|()| Err(std::io::Error::other("full")));
        assert!(whole_file(&folder, one(), half).is_err());
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
        whole_file(&folder, one(), |file| std::io::Write::write_all(file, b"whole")).unwrap();
        assert_eq!((std::fs::read(&path).unwrap(), std::fs::read_dir(&folder).unwrap().count()), (b"whole".to_vec(), 1));
        // The picture that stood there stays as it was.
        assert!(whole_file(&folder, one(), half).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"whole");
        // [SAFE-006] A file of another program that takes the name while this one is written, and one
        // that has the name it is written under: both were lost.
        std::fs::write(folder.join("fox-2.png.part"), b"theirs").unwrap();
        let late = |file: &mut std::fs::File| {
            std::fs::write(folder.join("fox-2.png"), b"theirs too")?;
            std::io::Write::write_all(file, b"mine")
        };
        assert_eq!(whole_file(&folder, fox(vec!["fox-2.png", "fox-3.png"].into_iter()), late).unwrap(), "fox-3.png");
        let read = |name: &str| std::fs::read(folder.join(name)).unwrap();
        assert_eq!([read("fox.png"), read("fox-2.png.part"), read("fox-2.png"), read("fox-3.png")], [b"whole".to_vec(), b"theirs".to_vec(), b"theirs too".to_vec(), b"mine".to_vec()]);
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 4);
        std::fs::remove_dir_all(&folder).unwrap();
    }

    /// [SAFE-006] Two exports into one folder at once chose the same names.
    #[test]
    fn exports_side_by_side_do_not_take_each_others_names() {
        let folder = crate::tests::scratch("export-two");
        std::thread::scope(|scope| {
            for hand in 0..4u8 {
                let folder = &folder;
                scope.spawn(move || {
                    let mut taken = HashSet::new();
                    for n in 0..25u8 {
                        whole_file(folder, || unique("42", "png", &mut taken, Some(folder)), |file| std::io::Write::write_all(file, &[hand, n])).unwrap();
                    }
                });
            }
        });
        let mut all: Vec<Vec<u8>> = std::fs::read_dir(&folder).unwrap().flatten().map(|entry| std::fs::read(entry.path()).unwrap()).collect();
        all.sort();
        all.dedup();
        assert_eq!(all.len(), 100);
        std::fs::remove_dir_all(&folder).unwrap();
    }

    fn item() -> Item {
        Item { id: "abc".into(), file: PathBuf::new(), seed: "42".into(), date: "2026-12-14".into(), model: "nyx_nai".into(), name: String::new() }
    }

    #[test]
    fn export_001_one_picture_that_cannot_be_read_does_not_stop_the_others() {
        let folder = std::env::temp_dir().join(format!("nyxd-unread-{}", crate::new_id()));
        std::fs::create_dir_all(&folder).unwrap();
        // Two that can be read, each of its own size and colour.
        let (red, blue) = ([200, 20, 20].repeat(8 * 6), [20, 20, 200].repeat(4 * 10));
        std::fs::write(folder.join("red.png"), pictures::png(&Pixels::new(8, 6, 3, red.clone()), &[])).unwrap();
        std::fs::write(folder.join("blue.png"), pictures::png(&Pixels::new(4, 10, 3, blue.clone()), &[])).unwrap();
        std::fs::write(folder.join("bad.png"), b"half a picture").unwrap();
        let of = |name: &str| Item { id: name.into(), file: folder.join(name), ..item() };
        let (settings, material) = (clean(Some(&json!({"words": false, "names": "{id}"}))).unwrap(), Material::None);
        let exports = Exports::default();
        let ended = |id: &str, items: &[Item]| {
            exports.start(id, items.len(), None);
            run(&exports, id, items, &settings, &material, &Destination::Download(folder.join("tmp")), &folder);
            exports.get(id).unwrap()
        };
        let some = ended("some", &[of("bad.png"), of("red.png"), of("gone.png"), of("blue.png")]);
        assert_eq!((some.state.as_str(), some.names.len(), some.unread, some.done), ("done", 2, 2, 4));
        // [EXPORT-031] Those left out are named, by the name their file would have had.
        assert_eq!((some.missing.as_slice(), some.describe()["missing"][1].as_str()), (["bad.png".to_string(), "gone.png".into()].as_slice(), Some("gone.png")));
        let mut packed = zip::ZipArchive::new(std::fs::File::open(some.file.unwrap()).unwrap()).unwrap();
        assert_eq!(packed.len(), 2);
        for (name, wide, tall, colours) in [(&some.names[0], 8, 6, &red), (&some.names[1], 4, 10, &blue)] {
            let mut data = Vec::new();
            std::io::Read::read_to_end(&mut packed.by_name(name).unwrap(), &mut data).unwrap();
            let kept = pictures::open(&data).unwrap().rgb;
            assert_eq!((kept.width, kept.height, &kept.data), (wide, tall, colours), "{name}");
        }
        let none = ended("none", &[of("bad.png"), of("gone.png")]);
        assert_eq!((none.state.as_str(), none.why.as_str()), ("failed", "None of the pictures could be read."));
        assert!(!folder.join("tmp").join("none.zip").exists());
        // [EXPORT-002] What an earlier start left for the browser goes with the next one.
        Exports::default().empty(&folder.join("tmp"));
        assert!(!folder.join("tmp").exists());
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn export_003_a_watermark_with_a_long_name_is_listed_the_second_time_too() {
        let data = std::env::temp_dir().join(format!("nyxd-marks-{}", crate::new_id()));
        let png = pictures::png(&Pixels::new(4, 4, 3, vec![9; 48]), &[]);
        let given = format!("{}.png", "m".repeat(80));
        let names = [(); 3].map(|()| add_mark(&data, &given, &png).unwrap());
        let mut listed = marks(&data);
        listed.sort_by_key(|name| names.iter().position(|one| one == name));
        assert_eq!(listed, names);
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn export_004_the_edge_of_a_large_watermark_takes_no_minutes() {
        // As the round brush said it, on a small one.
        let (width, height) = (23usize, 17usize);
        let coverage: Vec<f32> = (0..width * height).map(|at| if at * 7919 % 31 == 0 { (at % 5 + 1) as f32 / 5.0 } else { 0.0 }).collect();
        for radius in [1i64, 2, 5, 30] {
            let mut slow = vec![0f32; coverage.len()];
            for y in 0..height as i64 {
                for x in 0..width as i64 {
                    for sy in 0..height as i64 {
                        for sx in 0..width as i64 {
                            if (sx - x).pow(2) + (sy - y).pow(2) <= radius * radius {
                                let at = y as usize * width + x as usize;
                                slow[at] = slow[at].max(coverage[sy as usize * width + sx as usize]);
                            }
                        }
                    }
                }
            }
            assert_eq!(dilated(&coverage, width, height, radius), slow, "{radius}");
        }
        let began = std::time::Instant::now();
        assert_eq!(dilated(&vec![1f32; 1500 * 400], 1500, 400, 48).len(), 600_000);
        assert!(began.elapsed().as_secs() < 15, "{:?}", began.elapsed());
    }

    #[test]
    fn the_names_are_told_before_and_the_alike_are_numbered() {
        let folder = std::env::temp_dir().join(format!("nyxd-names-{}", crate::new_id()));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("42.png"), b"").unwrap();
        let items = [item(), item(), Item { seed: "7".into(), ..item() }];
        let of = |names: &str| clean(Some(&json!({"words": true, "names": names}))).unwrap();
        assert_eq!(names_for(&items, &of("{seed}"), None), (vec!["42.png".into(), "42-2.png".into(), "7.png".into()], 1));
        assert_eq!(names_for(&items, &of("{seed}"), Some(&folder)), (vec!["42-2.png".into(), "42-3.png".into(), "7.png".into()], 2));
        assert_eq!(names_for(&items, &of("{seed}_{index}"), Some(&folder)).1, 0);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn settings_and_their_refusals() {
        let s = clean(Some(&json!({"words": true}))).unwrap();
        assert_eq!((s.format, s.quality, s.lossless, s.long_side, s.names.as_str()), (Format::Png, 92, false, None, "{seed}"));
        assert_eq!(s.mark.kind, MarkKind::None);
        assert_eq!(clean(Some(&json!({}))), Err(WORDS.into()));
        assert_eq!(clean(Some(&json!({"words": "yes"}))), Err(WORDS.into()));
        assert_eq!(clean(None), Err(SETTINGS.into()));
        for (given, said) in [
            (json!({"words": true, "format": "gif"}), FORMAT),
            (json!({"words": true, "quality": 59}), QUALITY),
            (json!({"words": true, "quality": 100.5}), QUALITY),
            (json!({"words": true, "long_side": 511}), SIDE),
            (json!({"words": true, "long_side": 8193}), SIDE),
            (json!({"words": true, "lossless": 1}), LOSSLESS),
            (json!({"words": true, "names": "  "}), NAMES),
            (json!({"words": true, "mark": "logo"}), MARK),
            (json!({"words": true, "mark": {"kind": "stamp"}}), MARK),
            (json!({"words": true, "mark": {"kind": "text", "text": "a\nb", "font": "X"}}), TEXT),
            (json!({"words": true, "mark": {"kind": "text", "text": "a", "font": ""}}), NO_FONT),
            (json!({"words": true, "mark": {"kind": "text", "text": "a", "font": "X", "colour": "red"}}), COLOUR),
            (json!({"words": true, "mark": {"kind": "text", "text": "a", "font": "X", "edge": "glow"}}), EDGE),
            (json!({"words": true, "mark": {"kind": "picture", "picture": "../x"}}), NO_MARK),
            (json!({"words": true, "mark": {"place": "middle"}}), PLACE),
            (json!({"words": true, "mark": {"margin": 26}}), MARGIN),
            (json!({"words": true, "mark": {"size": 0.5}}), SIZE),
            (json!({"words": true, "mark": {"opacity": 101}}), OPACITY),
        ] {
            assert_eq!(clean(Some(&given)), Err(said.to_string()), "{given}");
        }
    }

    #[test]
    fn names() {
        assert_eq!(name_of("{seed}", &item(), 1), "42");
        assert_eq!(name_of("{date}_{n}-{id}", &item(), 7), "2026-12-14_7-abc");
        assert_eq!(name_of("a/b:c?{seed}", &item(), 1), "a_b_c_42");
        assert_eq!(name_of("{model}_{seed}_{index}", &item(), 7), "nyx_nai_42_007");
        // [EXPORT-027] The name of the file it was opened from was lost at an export.
        let opened = Item { name: "Harbour {seed} v1.2".into(), ..item() };
        assert_eq!(name_of("{name}_{index}", &opened, 3), "Harbour {seed} v1.2_003");
        assert_eq!(name_of("{name}", &item(), 1), "42");
        for (file, stem) in [("a.PNG", "a"), ("v1.2", "v1.2"), ("in/b.jpeg", "b"), (".png", ".png"), ("", "")] {
            assert_eq!(file_stem(file), stem);
        }
        assert_eq!(name_of("{model} {index}", &Item { model: String::new(), ..item() }, 1234), "model 1234");
        assert_eq!(name_of(" . ", &item(), 1), "picture");
        assert_eq!(name_of("con", &item(), 1), "_con");
        assert_eq!(name_of("COM1", &item(), 1), "_COM1");
        let mut taken = HashSet::new();
        assert_eq!(unique("42", "png", &mut taken, None), "42.png");
        assert_eq!(unique("42", "png", &mut taken, None), "42-2.png");
        assert_eq!(unique("42", "PNG", &mut taken, None), "42-3.PNG");
        assert_eq!(mark_name("C:\\logos\\My Logo!.png"), "My Logo");
        assert_eq!(mark_name(".png"), "mark");
        assert!(mark_name_ok("My Logo") && !mark_name_ok("a.b") && !mark_name_ok(""));
        let long = Item { id: "x".repeat(200), ..item() };
        assert_eq!(name_of("{id}", &long, 1).chars().count(), 150);
        assert_eq!(name_of("{id}é", &Item { id: "é".repeat(149), ..item() }, 1), "é".repeat(150));
        // The day in local time: noon UTC is the same day everywhere within twelve hours.
        assert_eq!(day_of(Some(&json!(1_615_809_600.0))), "2021-03-15");
    }

    fn bangers() -> FontVec {
        open_font(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fonts/bundled/Bangers-Regular.ttf")).unwrap()
    }

    #[test]
    fn colours_come_back_from_premultiplying() {
        // 101 at alpha 200 premultiplies to 79; 79 × 255 / 200 = 100.7 rounds back to 101.
        let rgb = Pixels::new(4, 4, 3, vec![101; 48]);
        let (colours, kept) = resized(&rgb, Some(&[200; 16]), 2, 2);
        assert_eq!(colours.data, vec![101; 12]);
        assert_eq!(kept, Some(vec![200; 4]));
    }

    #[test]
    fn a_round_brush() {
        let mut point = vec![0f32; 25];
        point[12] = 1.0;
        let grown = dilated(&point, 5, 5, 2);
        assert_eq!((grown[0], grown[2], grown[6], grown[10]), (0.0, 1.0, 1.0, 1.0));
        assert_eq!(grown.iter().filter(|value| **value > 0.0).count(), 13);
        assert_eq!(dilated(&point, 5, 5, 0), point);
    }

    #[test]
    fn export_009_the_letters_a_font_lacks_are_told() {
        assert_eq!(lacking(&bangers(), "Nyx 2026"), "");
        assert_eq!(lacking(&bangers(), "Ночь, Ночь 中"), "Ночь中");
        let other = open_font(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fonts/bundled/PTSans-Regular.ttf")).unwrap();
        assert_eq!(lacking(&other, "Ночь 中"), "中");
    }

    #[test]
    fn text_edges() {
        let font = bangers();
        let plain = text_layer(&font, "Nyx", 100.0, [255, 255, 255], Edge::None);
        let outlined = text_layer(&font, "Nyx", 100.0, [255, 255, 255], Edge::Outline);
        // The edge is 6 % of the height (6 px), and the layer has twice that around it.
        assert_eq!(outlined.width - plain.width, 24);
        assert_eq!(outlined.height - plain.height, 24);
        // A light text gets a black edge, a dark one a white edge.
        assert!(outlined.rgb.iter().zip(&outlined.alpha).any(|(c, a)| *a > 0.99 && *c == [0.0; 3]));
        let dark = text_layer(&font, "Nyx", 100.0, [20, 20, 20], Edge::Outline);
        assert!(dark.rgb.iter().zip(&dark.alpha).any(|(c, a)| *a > 0.99 && *c == [255.0; 3]));
        // A shadow is 70 % strong where the text is not.
        let shadow = text_layer(&font, "Nyx", 100.0, [255, 255, 255], Edge::Shadow);
        let most = shadow.rgb.iter().zip(&shadow.alpha).filter(|(c, _)| **c == [0.0; 3]).map(|(_, a)| *a).fold(0f32, f32::max);
        assert!((most - 0.7).abs() < 1e-4, "{most}");
    }

    #[test]
    fn text_too_wide_is_drawn_smaller() {
        let mut rgb = Pixels::new(200, 100, 3, vec![100; 60000]);
        let mark = Mark { kind: MarkKind::Text { text: "WWWWWWWWWW".into(), font: "Bangers".into(), colour: [255, 0, 0], edge: Edge::None }, place: 4, margin: 0.0, size: 50.0, opacity: 100.0 };
        marked(&mut rgb, None, &mark, &Material::Font(bangers()));
        let column = |x: usize| (0..100).any(|y| rgb.data[(y * 200 + x) * 3] != 100);
        assert!(!column(0) && !column(199));
        assert!((20..180).any(column));
    }

    #[test]
    fn exif_flag_on_a_vp8x() {
        let vp8x = [b"RIFF".as_slice(), &30u32.to_le_bytes(), b"WEBPVP8X", &10u32.to_le_bytes(), &[0x10, 0, 0, 0, 1, 0, 0, 1, 0, 0], b"ALPH", &0u32.to_le_bytes()].concat();
        let wrapped = webp_with_exif(&vp8x, b"ab", 2, 2).unwrap();
        assert_eq!(wrapped[20], 0x18);
        assert_eq!(&wrapped[24..30], &[1, 0, 0, 1, 0, 0]);
        assert!(wrapped.ends_with(b"EXIF\x02\0\0\0ab"));
        assert!(webp_with_exif(b"RIFF\0\0\0\0WEBQ", b"", 1, 1).is_none());
    }

    #[test]
    fn only_the_last_ten_runs_are_kept() {
        let folder = std::env::temp_dir().join(format!("nyxd-export-keep-{}", crate::new_id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("first.zip");
        std::fs::write(&file, b"z").unwrap();
        let exports = Exports::default();
        let done = |id: &str| exports.update(id, |run| run.state = "done".into());
        exports.start("long", 1, None);
        assert_eq!(exports.going(), ["long"]);
        exports.start("first", 1, None);
        exports.update("first", |run| run.file = Some(file.clone()));
        done("first");
        assert_eq!(exports.going(), ["long"], "[SAFE-018] not one that ended");
        for n in 0..8 {
            exports.start(&format!("r{n}"), 1, None);
            done(&format!("r{n}"));
        }
        assert!(exports.get("first").is_some() && file.exists());
        exports.start("r8", 1, None);
        assert!(exports.get("first").is_none() && !file.exists());
        assert!(exports.get("r0").is_some() && exports.get("r8").is_some());
        // [SAFE-016] One that is still going was forgotten too: nobody could stop it.
        for n in 9..30 {
            exports.start(&format!("r{n}"), 1, None);
        }
        assert!(exports.cancel("long") && exports.cancel("r8"));
        assert!(exports.get("r7").is_none(), "of those that ended none is kept beyond ten");
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn sizes_and_places() {
        assert_eq!(sized(1000, 500, Some(600)), (600, 300));
        assert_eq!(sized(500, 1001, Some(512)), (256, 512));
        assert_eq!(sized(400, 300, Some(512)), (400, 300));
        assert_eq!(sized(400, 300, None), (400, 300));
        assert_eq!(placed((100, 80), (20, 10), 0, 5), (5, 5));
        assert_eq!(placed((100, 80), (20, 10), 4, 5), (40, 35));
        assert_eq!(placed((100, 80), (20, 10), 8, 5), (75, 65));
        assert_eq!(placed((100, 80), (20, 10), 3, 5), (5, 35));
    }

    #[test]
    fn exif_and_containers() {
        let exif = exif_of("a é");
        assert_eq!(&exif[..8], b"MM\0\x2a\0\0\0\x08");
        assert_eq!(&exif[44..52], b"UNICODE\0");
        assert_eq!(&exif[52..], &[0, b'a', 0, b' ', 0, 0xe9]);
        let jpeg = jpeg_with_exif(&[0xFF, 0xD8, 0xFF, 0xD9], &exif).unwrap();
        assert_eq!(&jpeg[..4], &[0xFF, 0xD8, 0xFF, 0xE1]);
        assert_eq!(usize::from(u16::from_be_bytes([jpeg[4], jpeg[5]])), exif.len() + 8);
        assert!(jpeg_with_exif(&[0xFF, 0xD8], &vec![0u8; 70000]).is_none());
        let simple = [b"RIFF".as_slice(), &14u32.to_le_bytes(), b"WEBPVP8L", &2u32.to_le_bytes(), &[1, 2]].concat();
        let wrapped = webp_with_exif(&simple, b"xyz", 300, 200).unwrap();
        assert_eq!(&wrapped[12..16], b"VP8X");
        assert_eq!(wrapped[20], 0x08);
        assert_eq!(&wrapped[24..27], &299u32.to_le_bytes()[..3]);
        assert_eq!(&wrapped[27..30], &199u32.to_le_bytes()[..3]);
        assert_eq!(u32::from_le_bytes(wrapped[4..8].try_into().unwrap()) as usize, wrapped.len() - 8);
        assert!(wrapped.ends_with(b"EXIF\x03\0\0\0xyz\0"));
    }

    #[test]
    fn a_stamp_over_alpha() {
        let mut rgb = Pixels::new(2, 1, 3, vec![0, 0, 0, 0, 0, 0]);
        let mut alpha = vec![255u8, 0];
        let layer = Layer { width: 2, height: 1, rgb: vec![[255.0; 3]; 2], alpha: vec![1.0, 1.0] };
        stamp(&mut rgb, Some(&mut alpha), &layer, 0, 0, 0.5);
        assert_eq!(rgb.data, vec![128, 128, 128, 255, 255, 255]);
        assert_eq!(alpha, vec![255, 128]);
        // Off the picture: nothing.
        stamp(&mut rgb, None, &layer, 5, 0, 1.0);
        assert_eq!(rgb.data[0], 128);
    }
}
