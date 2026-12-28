//! The pictures of a recipe file: its example, and the ones it was made from (ControlNet, masks,
//! references). What comes in a file is never handed on as it came: the size is read from the
//! header first, the picture is decoded once within a limit of memory and written anew, so nothing
//! but its pixels is left, whichever way it goes.

use base64::Engine as _;
use serde_json::{json, Value};

use crate::pictures::{self, Pixels};
use crate::recipes::{input_of, MAX_INPUTS};

/// The longer side of a picture in a recipe file.
pub const SIDE: u32 = 1024;
/// The most bytes of an example, and of a picture it was made from.
pub const MOST_EXAMPLE: usize = 200 * 1024;
pub const MOST_INPUT: usize = 512 * 1024;
/// The largest picture read out of a file, in pixels.
const MOST_PIXELS: u64 = 4_000_000;
const THUMB: u32 = 96;

/// An example as it goes into a file and onto the page: a WebP.
#[derive(Clone)]
pub struct Example {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub adult: bool,
}

impl Example {
    /// What the recipe says of it.
    pub fn about(&self) -> Value {
        let mut made = json!({"width": self.width, "height": self.height});
        if self.adult {
            made["adult"] = json!(true);
        }
        made
    }

    /// The same with the picture, for the page.
    pub fn shown(&self) -> Value {
        let mut made = self.about();
        made["size"] = json!(self.bytes.len());
        made["picture"] = json!(address("image/webp", &self.bytes));
        made
    }
}

pub fn encoded(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn address(kind: &str, bytes: &[u8]) -> String {
    format!("data:{kind};base64,{}", encoded(bytes))
}

fn smaller(picture: Pixels) -> Pixels {
    if picture.width.max(picture.height) > SIDE { pictures::thumbnail(&picture, SIDE) } else { picture }
}

/// A WebP of a picture of at most `most` bytes: the quality goes down until it fits, then the size.
fn webp_within(picture: &Pixels, most: usize) -> Option<(Vec<u8>, u32, u32)> {
    let mut picture = picture.clone();
    loop {
        for quality in [88.0, 80.0, 70.0, 58.0, 45.0] {
            let bytes = pictures::webp(&picture, quality);
            if !bytes.is_empty() && bytes.len() <= most {
                return Some((bytes, picture.width, picture.height));
            }
        }
        let side = picture.width.max(picture.height) * 3 / 4;
        if side < 64 {
            return None;
        }
        picture = pictures::thumbnail(&picture, side);
    }
}

pub fn example(picture: Pixels, adult: bool) -> Option<Example> {
    let (bytes, width, height) = webp_within(&smaller(picture), MOST_EXAMPLE)?;
    Some(Example { bytes, width, height, adult })
}

/// A picture the recipe was made from, as it goes into a file: (its type, its bytes). A map of
/// ControlNet stays exact where it fits, as a lossy edge is another edge.
pub fn input(picture: Pixels, exact: bool) -> Option<(&'static str, Vec<u8>)> {
    let picture = smaller(picture);
    if exact {
        let bytes = pictures::png(&picture, &[]);
        if bytes.len() <= MOST_INPUT {
            return Some(("image/png", bytes));
        }
    }
    webp_within(&picture, MOST_INPUT).map(|(bytes, _, _)| ("image/webp", bytes))
}

pub fn thumb(picture: &Pixels) -> String {
    address("image/jpeg", &pictures::jpeg(&pictures::thumbnail(picture, THUMB), 85))
}

/// A picture out of a file somebody sent: PNG, JPEG or WebP by its first bytes, no larger than
/// MOST_PIXELS by its header, decoded within a limit of memory.
pub fn decoded(bytes: &[u8]) -> Option<Pixels> {
    let format = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        image::ImageFormat::Png
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        image::ImageFormat::Jpeg
    } else if bytes.len() > 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        image::ImageFormat::WebP
    } else {
        return None;
    };
    let reader = |limited: bool| {
        let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes));
        reader.set_format(format);
        if limited {
            let mut limits = image::Limits::default();
            limits.max_alloc = Some(MOST_PIXELS * 16);
            reader.limits(limits);
        }
        reader
    };
    let (width, height) = reader(false).into_dimensions().ok()?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MOST_PIXELS {
        return None;
    }
    // A decoder that gives up on a broken file must not take the request with it.
    let picture = std::panic::catch_unwind(|| reader(true).decode().ok()).ok()??;
    let clear = picture.color().has_alpha();
    let rgb = Pixels::new(picture.width(), picture.height(), 3, picture.to_rgb8().into_raw());
    Some(if clear { pictures::on_white(&rgb, &picture.to_rgba8().pixels().map(|pixel| pixel.0[3]).collect::<Vec<_>>()) } else { rgb })
}

/// The picture of an entry of a file: its "data", base64.
fn data_of(entry: &Value) -> Option<Pixels> {
    let data = entry.get("data").and_then(Value::as_str)?;
    decoded(&base64::engine::general_purpose::STANDARD.decode(data).ok()?)
}

/// The example of a recipe file, made anew; None where there is none or it cannot be read.
pub fn example_in(given: &Value) -> Option<Example> {
    let entry = given.get("example")?;
    example(data_of(entry)?, entry.get("adult") == Some(&Value::Bool(true)))
}

/// The pictures a recipe file was made from, those that can be read, each place once.
pub fn inputs_in(given: &Value) -> Vec<(&'static str, u64, Pixels)> {
    let mut found: Vec<(&'static str, u64, Pixels)> = Vec::new();
    for entry in given.get("inputs").and_then(Value::as_array).into_iter().flatten().take(MAX_INPUTS) {
        let Some((what, at)) = input_of(entry) else { continue };
        if found.iter().any(|(one, place, _)| (*one, *place) == (what, at)) {
            continue;
        }
        if let Some(picture) = data_of(entry) {
            found.push((what, at, smaller(picture)));
        }
    }
    found
}
