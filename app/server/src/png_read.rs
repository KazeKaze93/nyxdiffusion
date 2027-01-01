//! A PNG read as Pillow reads it: the text chunks before and after the picture's data (the
//! last of a key winning, Pillow's limits on text), and the pixels as `convert("RGB")` gives
//! them, with the alpha channel of an RGBA or LA picture. Used for the drafts posted to Civitai
//! and for pictures taken into the library.

use std::io::Cursor;

/// Pillow's MAX_TEXT_CHUNK and MAX_TEXT_MEMORY: a compressed text over the first, or all text
/// over the second, and Pillow does not open the picture.
const MOST_TEXT_CHUNK: usize = 1024 * 1024;
const MOST_TEXT_MEMORY: usize = 64 * MOST_TEXT_CHUNK;
/// Above twice Pillow's MAX_IMAGE_PIXELS it refuses to open a picture (a decompression bomb).
const MOST_PIXELS: u64 = 2 * 89_478_485;

/// Pillow's `\w\w\w\w` for a chunk's name.
fn is_cid(kind: &[u8]) -> bool {
    kind.len() == 4 && kind.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
}

/// `s.split(b"\0", 1)`, or None when there is no NUL.
fn split_nul(data: &[u8]) -> Option<(&[u8], &[u8])> {
    let at = data.iter().position(|byte| *byte == 0)?;
    Some((&data[..at], &data[at + 1..]))
}

pub fn latin1(data: &[u8]) -> String {
    data.iter().map(|byte| char::from(*byte)).collect()
}

enum Inflated {
    Text(Vec<u8>),
    /// Over Pillow's MAX_TEXT_CHUNK: a ValueError, and the picture does not open.
    TooLarge,
    /// zlib.error: the text is dropped.
    Broken,
}

/// `_safe_zlib_decompress`: a stream cut short gives what came of it, as zlib's own does.
fn inflate(data: &[u8]) -> Inflated {
    use miniz_oxide::inflate::core::{decompress, inflate_flags, DecompressorOxide};
    use miniz_oxide::inflate::TINFLStatus;
    let mut state = DecompressorOxide::new();
    let mut out = vec![0; MOST_TEXT_CHUNK + 1];
    let flags = inflate_flags::TINFL_FLAG_PARSE_ZLIB_HEADER | inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF;
    let (status, _, written) = decompress(&mut state, data, &mut out, 0, flags);
    if written > MOST_TEXT_CHUNK {
        return Inflated::TooLarge;
    }
    out.truncate(written);
    match status {
        TINFLStatus::Done | TINFLStatus::FailedCannotMakeProgress | TINFLStatus::NeedsMoreInput => Inflated::Text(out),
        TINFLStatus::HasMoreOutput => Inflated::TooLarge,
        _ => Inflated::Broken,
    }
}

/// The text chunks as Pillow keeps them: what "parameters" says last, and how much text there
/// was in all.
#[derive(Default)]
pub struct Texts {
    /// What "parameters" says last (the A1111 family's words).
    pub parameters: Option<String>,
    /// Every text by its key, as `image.info` keeps them: the last of a key wins.
    pub all: Vec<(String, String)>,
    memory: usize,
}

impl Texts {
    /// The text of a key, as `image.info.get(key)`.
    pub fn get(&self, key: &str) -> Option<&str> {
        self.all.iter().find(|(one, _)| one == key).map(|(_, value)| value.as_str())
    }

    fn set(&mut self, key: &[u8], value: String) -> Result<(), ()> {
        self.memory += value.chars().count();
        if key == b"parameters" {
            self.parameters = Some(value.clone());
        }
        let name = latin1(key);
        match self.all.iter_mut().find(|(one, _)| *one == name) {
            Some(kept) => kept.1 = value,
            None => self.all.push((name, value)),
        }
        if self.memory > MOST_TEXT_MEMORY {
            return Err(()); // check_text_memory's ValueError
        }
        Ok(())
    }

    /// chunk_tEXt, chunk_zTXt and chunk_iTXt; Err where Pillow raises.
    fn read(&mut self, kind: &[u8], body: &[u8]) -> Result<(), ()> {
        match kind {
            b"tEXt" => {
                let (key, value) = split_nul(body).unwrap_or((body, b""));
                if !key.is_empty() {
                    self.set(key, latin1(value))?;
                }
            }
            b"zTXt" => {
                let (key, value) = split_nul(body).unwrap_or((body, b""));
                if value.first().is_some_and(|method| *method != 0) {
                    return Err(()); // "Unknown compression method"
                }
                let value = match inflate(value.get(1..).unwrap_or_default()) {
                    Inflated::Text(text) => text,
                    Inflated::TooLarge => return Err(()),
                    Inflated::Broken => Vec::new(),
                };
                if !key.is_empty() {
                    self.set(key, latin1(&value))?;
                }
            }
            b"iTXt" => {
                let Some((key, rest)) = split_nul(body) else { return Ok(()) };
                if rest.len() < 2 {
                    return Ok(());
                }
                let (flag, method, rest) = (rest[0], rest[1], &rest[2..]);
                let Some((language, rest)) = split_nul(rest) else { return Ok(()) };
                let Some((translated, value)) = split_nul(rest) else { return Ok(()) };
                let value = if flag != 0 {
                    if method != 0 {
                        return Ok(());
                    }
                    match inflate(value) {
                        Inflated::Text(text) => text,
                        Inflated::TooLarge => return Err(()),
                        Inflated::Broken => return Ok(()),
                    }
                } else {
                    value.to_vec()
                };
                let (Ok(_), Ok(_), Ok(value)) = (std::str::from_utf8(language), std::str::from_utf8(translated), String::from_utf8(value)) else {
                    return Ok(());
                };
                self.set(key, value)?;
            }
            _ => {}
        }
        Ok(())
    }
}

/// The words a PNG was made with and where its picture's data begins, read as Pillow's
/// Image.open and load read them; None where Pillow cannot open or load it.
pub fn texts_of(data: &[u8]) -> Option<(Texts, usize)> {
    if !data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    let mut texts = Texts::default();
    // Up to the picture's data: whole chunks with right checksums, or it does not open.
    let mut at = 8;
    let start = loop {
        let head = data.get(at..at + 8)?;
        let kind = &head[4..8];
        if !is_cid(kind) {
            return None;
        }
        if kind == b"IDAT" {
            break at;
        }
        let length = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let body = data.get(at + 8..at + 8 + length)?;
        texts.read(kind, body).ok()?;
        let sum = data.get(at + 8 + length..at + 12 + length)?;
        if crc32fast::hash(&data[at + 4..at + 8 + length]) != u32::from_be_bytes([sum[0], sum[1], sum[2], sum[3]]) || kind == b"IEND" {
            return None;
        }
        at += 12 + length;
    };
    // The picture's data is read by its decoder, only as far as it needs: the run of IDAT
    // chunks may be cut short.
    let mut at = start;
    while let Some(head) = data.get(at..at + 8).filter(|head| &head[4..8] == b"IDAT") {
        at += 12 + u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
    }
    // After it (load_end): no checksums; a chunk cut short stops the load, a broken head only
    // the reading.
    while let Some(head) = data.get(at..at + 8) {
        let kind = &head[4..8];
        if !is_cid(kind) || kind == b"IEND" {
            break;
        }
        let length = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let body = data.get(at + 8..at + 8 + length)?;
        texts.read(kind, body).ok()?;
        at += 12 + length;
    }
    Some((texts, start))
}

/// The first chunk of this kind. (EXIF may stand after the picture's data too.)
pub fn chunk<'a>(data: &'a [u8], wanted: &[u8; 4]) -> Option<&'a [u8]> {
    let mut at = 8;
    loop {
        let head = data.get(at..at + 8)?;
        let length = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
        if &head[4..8] == wanted {
            return data.get(at + 8..at + 8 + length);
        }
        at += 12 + length;
    }
}

/// What a tRNS chunk makes clear: an alpha for each colour of a palette (those after its last are
/// opaque), or the one clear colour of a picture without an alpha channel.
enum Clear<'a> {
    Palette(&'a [u8]),
    Colour([u16; 3]),
}

impl Clear<'_> {
    fn of(data: &[u8], kind: png::ColorType) -> Option<Clear<'_>> {
        let body = chunk(data, b"tRNS")?;
        let level = |n: usize| body.get(n * 2..n * 2 + 2).map(|two| u16::from_be_bytes([two[0], two[1]]));
        match kind {
            png::ColorType::Indexed => Some(Clear::Palette(body)),
            png::ColorType::Grayscale => level(0).map(|grey| Clear::Colour([grey; 3])),
            png::ColorType::Rgb => Some(Clear::Colour([level(0)?, level(1)?, level(2)?])),
            _ => None,
        }
    }
}

/// Whether a PNG is as it was written, to its end: the sum of every part of it is right. Readers pass
/// over a wrong one, and show what they make of the rest.
pub fn sound(data: &[u8]) -> bool {
    let Some(mut left) = data.strip_prefix(b"\x89PNG\r\n\x1a\n") else { return false };
    while let Some((length, rest)) = left.split_first_chunk::<4>() {
        let Some((part, rest)) = rest.split_at_checked((u32::from_be_bytes(*length) as usize).saturating_add(4)) else { return false };
        let Some((sum, rest)) = rest.split_first_chunk::<4>() else { return false };
        if crc32fast::hash(part) != u32::from_be_bytes(*sum) {
            return false;
        }
        if part.starts_with(b"IEND") {
            return true;
        }
        left = rest;
    }
    false
}

/// The PNG with one more text, before its picture: as tEXt where Latin-1 holds it, else as iTXt, as
/// `pictures::png` writes them. None for what is no PNG.
pub fn with_text(data: &[u8], key: &str, value: &str) -> Option<Vec<u8>> {
    const HEAD: usize = 33; // the signature and IHDR
    if !data.starts_with(b"\x89PNG\r\n\x1a\n") || data.get(12..16) != Some(b"IHDR") || data.len() < HEAD {
        return None;
    }
    let plain: Option<Vec<u8>> = value.chars().map(|one| u8::try_from(one as u32).ok()).collect();
    let (kind, body) = match plain {
        Some(plain) => (b"tEXt", [key.as_bytes(), b"\0", &plain].concat()),
        None => (b"iTXt", [key.as_bytes(), b"\0\0\0\0\0", value.as_bytes()].concat()),
    };
    let mut made = Vec::with_capacity(data.len() + body.len() + 12);
    made.extend_from_slice(&data[..HEAD]);
    made.extend_from_slice(&(body.len() as u32).to_be_bytes());
    made.extend_from_slice(kind);
    made.extend_from_slice(&body);
    made.extend_from_slice(&crc32fast::hash(&made[HEAD + 4..]).to_be_bytes());
    made.extend_from_slice(&data[HEAD..]);
    Some(made)
}

/// What Pillow takes the picture itself from: the head, the palette and the first run of the
/// picture's data, as a PNG of its own (the png crate reads the text chunks Pillow has already
/// read, and refuses some that Pillow lets be). A chunk cut short gives what there is of it.
fn bare(data: &[u8]) -> Vec<u8> {
    let mut made = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut put = |kind: &[u8], body: &[u8]| {
        made.extend_from_slice(&(body.len() as u32).to_be_bytes());
        made.extend_from_slice(kind);
        made.extend_from_slice(body);
        let mut sum = crc32fast::Hasher::new();
        sum.update(kind);
        sum.update(body);
        made.extend_from_slice(&sum.finalize().to_be_bytes());
    };
    let (mut at, mut in_data) = (8, false);
    while let Some(head) = data.get(at..at + 8) {
        let kind = &head[4..8];
        if !is_cid(kind) || kind == b"IEND" || (in_data && kind != b"IDAT") {
            break;
        }
        let length = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let body = &data[at + 8..(at + 8 + length).min(data.len())];
        if matches!(kind, b"IHDR" | b"PLTE" | b"IDAT") {
            put(kind, body);
        }
        in_data = kind == b"IDAT";
        at += 12 + length;
    }
    put(b"IEND", b"");
    made
}

/// A picture's pixels: RGB, and its alpha channel when it has one.
pub struct Decoded {
    pub width: u32,
    pub height: u32,
    pub rgb: Vec<u8>,
    pub alpha: Option<Vec<u8>>,
}

/// The picture's pixels as `image.convert("RGB")` gives them: (width, height, RGB bytes, and the
/// alpha channel of a picture Pillow opens as RGBA or LA: colour types 6 and 4; a tRNS chunk
/// leaves Pillow's picture without one).
pub fn pixels(data: &[u8]) -> Option<Decoded> {
    decoded(data, false)
}

/// The same of a picture from outside, where Pillow's way loses something: what tRNS makes clear is
/// clear, and a grey of 16 bits is its high byte, not white from 255 on.
pub fn pixels_whole(data: &[u8]) -> Option<Decoded> {
    decoded(data, true)
}

fn decoded(file: &[u8], whole: bool) -> Option<Decoded> {
    let data = bare(file);
    let mut decoder = png::Decoder::new(Cursor::new(&data[..]));
    decoder.ignore_checksums(true);
    decoder.set_transformations(png::Transformations::IDENTITY);
    decoder.set_limits(png::Limits { bytes: usize::MAX });
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    let (width, height) = (info.width, info.height);
    if u64::from(width) * u64::from(height) > MOST_PIXELS {
        return None;
    }
    let (kind, bits, interlaced) = (info.color_type, info.bit_depth as usize, info.interlaced);
    let palette = info.palette.as_ref().map(|colours| colours.to_vec()).unwrap_or_default();
    let per_pixel = kind.samples() * bits;
    let line = (width as usize * per_pixel).div_ceil(8);
    let mut buffer = vec![0; line * height as usize];
    // Row by row, as Pillow reads them: once it has them all it looks no further (a stream
    // that lacks only its checksum, or its end, still gives the picture).
    if !interlaced {
        for y in 0..height as usize {
            let row = reader.next_row().ok()??;
            buffer[y * line..(y + 1) * line].copy_from_slice(row.data().get(..line)?);
        }
    } else {
        const ADAM7: [(u32, u32, u32, u32); 7] = [(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)];
        for (pass, (x0, y0, dx, dy)) in (1u8..).zip(ADAM7) {
            let across = if width > x0 { (width - x0).div_ceil(dx) } else { 0 };
            let down = if height > y0 { (height - y0).div_ceil(dy) } else { 0 };
            if across == 0 {
                continue;
            }
            for line_of_pass in 0..down {
                let row = reader.next_row().ok()??;
                png::expand_interlaced_row(&mut buffer, line, row.data(), &png::Adam7Info::new(pass, line_of_pass, across), per_pixel as u8);
            }
        }
    }
    let mut rgb = Vec::with_capacity(width as usize * height as usize * 3);
    let clear = if whole { Clear::of(file, kind) } else { None };
    let has_alpha = clear.is_some() || matches!(kind, png::ColorType::GrayscaleAlpha | png::ColorType::Rgba);
    let mut alpha = Vec::with_capacity(if has_alpha { width as usize * height as usize } else { 0 });
    for row in buffer.chunks(line).take(height as usize) {
        for x in 0..width as usize {
            // A sample of `bits` bits: the n-th in the row.
            let sample = |n: usize| -> u16 {
                match bits {
                    16 => u16::from_be_bytes([row[n * 2], row[n * 2 + 1]]),
                    8 => u16::from(row[n]),
                    _ => {
                        let byte = row[n * bits / 8];
                        let shift = 8 - bits * (n % (8 / bits) + 1);
                        u16::from((byte >> shift) & ((1u8 << bits) - 1))
                    }
                }
            };
            // 16 bits a sample: the high byte, as Pillow's ";16B" raw modes read them.
            let high = |n: usize| -> u8 { if bits == 16 { (sample(n) >> 8) as u8 } else { sample(n) as u8 } };
            let [r, g, b] = match kind {
                png::ColorType::Grayscale => {
                    let grey = match bits {
                        16 if whole => high(x),
                        16 => sample(x).min(255) as u8, // mode I;16, clipped on the way to RGB
                        8 => sample(x) as u8,
                        _ => (sample(x) * (255 / ((1u16 << bits) - 1))) as u8,
                    };
                    [grey; 3]
                }
                png::ColorType::GrayscaleAlpha => [high(x * 2); 3],
                png::ColorType::Rgb => [high(x * 3), high(x * 3 + 1), high(x * 3 + 2)],
                png::ColorType::Rgba => [high(x * 4), high(x * 4 + 1), high(x * 4 + 2)],
                png::ColorType::Indexed => {
                    let at = sample(x) as usize * 3;
                    match palette.get(at..at + 3) {
                        Some(colour) => [colour[0], colour[1], colour[2]],
                        None => [0, 0, 0],
                    }
                }
            };
            rgb.extend_from_slice(&[r, g, b]);
            match kind {
                png::ColorType::GrayscaleAlpha => alpha.push(high(x * 2 + 1)),
                png::ColorType::Rgba => alpha.push(high(x * 4 + 3)),
                _ => match &clear {
                    Some(Clear::Palette(levels)) => alpha.push(levels.get(sample(x) as usize).copied().unwrap_or(255)),
                    Some(Clear::Colour(colour)) => {
                        let own = if kind == png::ColorType::Rgb { [sample(x * 3), sample(x * 3 + 1), sample(x * 3 + 2)] } else { [sample(x); 3] };
                        alpha.push(if own == *colour { 0 } else { 255 });
                    }
                    None => {}
                },
            }
        }
    }
    // A clear colour the picture does not use: a picture without an alpha.
    let has_alpha = has_alpha && (clear.is_none() || alpha.iter().any(|level| *level < 255));
    Some(Decoded { width, height, rgb, alpha: has_alpha.then_some(alpha) })
}
