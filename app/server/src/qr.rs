//! A QR code as a reference card: the picture a QR guide (a QR ControlNet such as
//! QR Code Monster) draws a scene into, so that the scene can be scanned.
//!
//! - The code has the highest error correction (H, 30%): the model changes many of its modules,
//!   and a phone still reads it.
//! - Dark modules are black and light ones white, and so is the quiet zone round it (four
//!   modules): a scanner finds the code by that light border, and the model keeps it light (with
//!   a grey one, as QR Code Monster's makers suggest for blending, it drew a dark scene there and
//!   no scanner read the code). Past it, two modules of mid grey: there the model is free.
//! - The card is SIDE pixels square, each module a whole number of pixels, centred.
//!
//! And whether a made picture still reads as a code: read(), on this computer alone.

use qrcode::{Color, EcLevel, QrCode};
use rxing::common::HybridBinarizer;
use rxing::qrcode::QRCodeReader;
use rxing::{BinaryBitmap, DecodeHints, Luma8LuminanceSource, Reader};

use crate::pictures::{self, Filter, Pixels};

pub const SIDE: u32 = 768;
pub const MOST_TEXT: usize = 1000;
const QUIET: u32 = 4;
/// The grey round the quiet zone, in modules on each side.
const FREE: u32 = 2;
const GREY: u8 = 128;
pub const EMPTY: &str = "Write what the QR code should say.";
pub const TOO_LONG: &str = "That is too long for a hidden QR code: use under 1000 characters, ideally a link.";

/// The card's picture for `text`, or why there is none.
pub fn picture(text: &str) -> Result<Pixels, &'static str> {
    let text = text.trim();
    if text.is_empty() {
        return Err(EMPTY);
    }
    if text.chars().count() > MOST_TEXT {
        return Err(TOO_LONG);
    }
    let code = QrCode::with_error_correction_level(text.as_bytes(), EcLevel::H).map_err(|_| TOO_LONG)?;
    let width = code.width() as u32;
    let colours = code.to_colors();
    let module = SIDE / (width + 2 * (QUIET + FREE));
    let drawn = module * width;
    let start = (SIDE - drawn) / 2;
    let mut data = vec![GREY; (SIDE * SIDE * 3) as usize];
    // The quiet zone, white.
    let (light, side) = (start - QUIET * module, drawn + 2 * QUIET * module);
    for y in light..light + side {
        let at = ((y * SIDE + light) * 3) as usize;
        data[at..at + (side * 3) as usize].fill(255);
    }
    for y in 0..drawn {
        for x in 0..drawn {
            let colour = colours[((y / module) * width + x / module) as usize];
            let value = if colour == Color::Dark { 0 } else { 255 };
            let at = (((start + y) * SIDE + start + x) * 3) as usize;
            data[at..at + 3].fill(value);
        }
    }
    Ok(Pixels::new(SIDE, SIDE, 3, data))
}

/// The longer sides a picture is looked at, in pixels. A drawn code reads better small, where the
/// scene's detail inside a module melts away, as it does in a phone's camera from a step back.
const LOOKS: [u32; 5] = [0, 600, 400, 300, 200];

/// What the QR code in a picture says, or None where none can be read.
pub fn read(picture: &Pixels) -> Option<String> {
    let longer = picture.width.max(picture.height);
    LOOKS.iter().filter(|side| **side < longer).find_map(|side| {
        if *side == 0 {
            return read_at(picture);
        }
        let size = |one: u32| (one * side / longer).max(1);
        let (width, height) = (size(picture.width), size(picture.height));
        read_at(&pictures::resize(picture, width, height, Filter::Bilinear, [0.0, 0.0, f64::from(picture.width), f64::from(picture.height)]))
    })
}

fn read_at(picture: &Pixels) -> Option<String> {
    let channels = picture.channels;
    let grey = |pixel: &[u8]| {
        let [red, green, blue] = if channels < 3 { [pixel[0]; 3] } else { [pixel[0], pixel[1], pixel[2]] };
        ((u32::from(red) * 299 + u32::from(green) * 587 + u32::from(blue) * 114) / 1000) as u8
    };
    let light = Luma8LuminanceSource::new(picture.data.chunks_exact(channels).map(grey).collect(), picture.width, picture.height).ok()?;
    let hints = DecodeHints { TryHarder: Some(true), ..Default::default() };
    // Any picture may come: one the reader stumbles over is one it cannot read.
    let read = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| QRCodeReader::new().decode_with_hints(&mut BinaryBitmap::new(HybridBinarizer::new(light)), &hints)));
    read.ok()?.ok().map(|code| code.getText().to_string()).filter(|text| !text.is_empty())
}

/// The reference cards a picture was drawn round as QR guides, by its record.
pub fn cards_of(record: &serde_json::Map<String, serde_json::Value>) -> Vec<String> {
    let guides = record.get("params").and_then(|params| params.get("controls")).and_then(serde_json::Value::as_array);
    let ids = guides.into_iter().flatten().filter(|guide| guide.get("type").and_then(serde_json::Value::as_str) == Some("qr"));
    ids.filter_map(|guide| guide.get("ref").and_then(serde_json::Value::as_str)).map(String::from).collect()
}

/// The card's name: the text, shortened.
pub fn name_of(text: &str) -> String {
    let text = text.trim();
    let short: String = text.chars().take(40).collect();
    if short.chars().count() < text.chars().count() { format!("QR {short}…") } else { format!("QR {short}") }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(picture: &Pixels, x: u32, y: u32) -> u8 {
        picture.data[((y * picture.width + x) * 3) as usize]
    }

    #[test]
    fn a_picture_says_what_its_code_says() {
        let card = picture("https://example.com/nyx?a=привет").unwrap();
        assert_eq!(read(&card).as_deref(), Some("https://example.com/nyx?a=привет"));
        // Larger, and in a corner of a frame that is not square.
        let mut frame = Pixels::new(1600, 1000, 3, vec![90; 1600 * 1000 * 3]);
        for y in 0..SIDE {
            let (from, to) = ((y * SIDE * 3) as usize, (((y + 200) * 1600 + 700) * 3) as usize);
            frame.data[to..to + (SIDE * 3) as usize].copy_from_slice(&card.data[from..from + (SIDE * 3) as usize]);
        }
        assert_eq!(read(&frame).as_deref(), Some("https://example.com/nyx?a=привет"));
    }

    #[test]
    fn a_code_drawn_into_a_scene_reads() {
        // A beach drawn round a code by QR Code Monster on an SDXL checkpoint, at a weight of 1.8.
        let beach = pictures::open(include_bytes!("../tests/qr-beach.png")).unwrap().flat();
        assert_eq!(read(&beach).as_deref(), Some("https://example.com/nyx"));
    }

    #[test]
    fn a_picture_without_a_readable_code_says_nothing() {
        assert_eq!(read(&Pixels::new(1, 1, 3, vec![0; 3])), None);
        assert_eq!(read(&Pixels::new(640, 480, 3, vec![200; 640 * 480 * 3])), None);
        // A code painted over past what its error correction mends.
        let mut card = picture("https://example.com/nyx").unwrap();
        let row = (SIDE * 3) as usize;
        card.data[row * 300..row * 700].fill(255);
        assert_eq!(read(&card), None);
    }

    #[test]
    fn a_code_is_drawn_square_with_its_finders_and_a_grey_border() {
        let card = picture("https://example.com/nyx").unwrap();
        assert_eq!((card.width, card.height, card.channels), (SIDE, SIDE, 3));
        let width = QrCode::with_error_correction_level(b"https://example.com/nyx", EcLevel::H).unwrap().width() as u32;
        let module = SIDE / (width + 12);
        let start = (SIDE - module * width) / 2;
        // Four modules of white round the code, grey past them; the top left finder's corner is
        // dark, its ring's inside light, its centre dark.
        assert_eq!((at(&card, 2, 2), at(&card, start - 1, start), at(&card, start - 4 * module, start)), (GREY, 255, 255));
        assert_eq!((at(&card, start - 4 * module - 1, start), at(&card, start, start + (width + 4) * module)), (GREY, GREY));
        assert_eq!(at(&card, start, start + (width + 4) * module - 1), 255);
        assert_eq!(at(&card, start, start), 0);
        assert_eq!(at(&card, start + module, start + module), 255);
        assert_eq!(at(&card, start + 3 * module, start + 3 * module), 0);
        // Only three values anywhere.
        assert!(card.data.iter().all(|value| [0, 255, GREY].contains(value)));
        // Every module is whole: the pixels of one module are alike.
        let (x, y) = (start + 10 * module, start + 12 * module);
        for dy in 0..module {
            for dx in 0..module {
                assert_eq!(at(&card, x + dx, y + dy), at(&card, x, y));
            }
        }
        // Centred: the same border on the left and right.
        assert_eq!(start, SIDE - start - module * width);
    }

    #[test]
    fn the_modules_are_the_codes() {
        let text = "NyxDiffusion";
        let card = picture(text).unwrap();
        let code = QrCode::with_error_correction_level(text.as_bytes(), EcLevel::H).unwrap();
        let width = code.width() as u32;
        let module = SIDE / (width + 12);
        let start = (SIDE - module * width) / 2;
        let colours = code.to_colors();
        for y in 0..width {
            for x in 0..width {
                let want = if colours[(y * width + x) as usize] == Color::Dark { 0 } else { 255 };
                assert_eq!(at(&card, start + x * module + module / 2, start + y * module + module / 2), want);
            }
        }
        // H: a longer text makes a larger code than M would.
        let medium = QrCode::with_error_correction_level(text.as_bytes(), EcLevel::M).unwrap();
        assert!(code.width() >= medium.width());
    }

    #[test]
    fn empty_and_too_long_are_refused() {
        assert_eq!(picture("   ").err(), Some(EMPTY));
        assert_eq!(picture(&"x".repeat(MOST_TEXT + 1)).err(), Some(TOO_LONG));
        // Under the limit of characters but past what H holds (multi-byte letters).
        assert_eq!(picture(&"ж".repeat(MOST_TEXT)).err(), Some(TOO_LONG));
        assert!(picture(&"x".repeat(MOST_TEXT)).is_ok());
        // Spaces round it are not part of it.
        assert_eq!(picture("  hello ").unwrap().data, picture("hello").unwrap().data);
    }

    #[test]
    fn the_name_is_the_text_shortened() {
        assert_eq!(name_of(" https://a.b "), "QR https://a.b");
        assert_eq!(name_of(&"y".repeat(41)), format!("QR {}…", "y".repeat(40)));
        assert_eq!(name_of(&"y".repeat(40)), format!("QR {}", "y".repeat(40)));
    }
}
