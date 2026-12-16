//! A QR code as a reference card (ROADMAP 369): the picture a QR guide (a QR ControlNet such as
//! QR Code Monster) draws a scene into, so that the scene can be scanned.
//!
//! - The code has the highest error correction (H, 30%): the model changes many of its modules,
//!   and a phone still reads it.
//! - Dark modules are black and light ones white, and so is the quiet zone round it (four
//!   modules): a scanner finds the code by that light border, and the model keeps it light (with
//!   a grey one, as QR Code Monster's makers suggest for blending, it drew a dark scene there and
//!   no scanner read the code). Past it, two modules of mid grey: there the model is free.
//! - The card is SIDE pixels square, each module a whole number of pixels, centred.

use qrcode::{Color, EcLevel, QrCode};

use crate::pictures::Pixels;

pub const SIDE: u32 = 768;
pub const MOST_TEXT: usize = 1000;
const QUIET: u32 = 4;
/// The grey round the quiet zone, in modules on each side.
const FREE: u32 = 2;
const GREY: u8 = 128;
pub const EMPTY: &str = "Write what the QR code should say.";
pub const TOO_LONG: &str = "That is too long for a QR code a picture can hide: keep it under 1000 characters, a link best.";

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
