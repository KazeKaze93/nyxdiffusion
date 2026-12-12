//! Pictures of the library posted to Civitai as a draft, through Civitai's own MCP server
//! (civitai_post.py on the server): its public REST API has no upload.
//!
//! - Only a draft is ever made: create_post is always called with publish false, and
//!   publish_post is never called. Publishing is done on Civitai's own site.
//! - Nothing is sent unasked. The preview says what would go and gives a token of it; sending
//!   takes the same request with that token, works the draft out again and refuses when it is
//!   not what was shown.
//! - The words a picture was made with (its PNG's "parameters") go only when asked for.
//! - The API key is sent only as a header, only to the MCP server, and a redirect is refused,
//!   not followed.
//!
//! A picture is read as Pillow reads it (the text chunks before and after the picture's data,
//! the last "parameters" winning) and sent as a PNG of its RGB pixels with nothing else in it
//! but the words when they go. Its bytes are not Pillow's (another deflate), so the server's
//! tokens and sizes are its own: the page sends a token back to the server that gave it.

use std::io::Cursor;
use std::time::Duration;

use axum::body::Bytes;
use axum::http::{header, HeaderValue, Method, Request, Uri};
use base64::Engine as _;
use http_body_util::{BodyExt, Full};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::civitai::{self, truthy, Done, Trouble};
use crate::library::{self, Library};
use crate::py;

pub const MCP: &str = "https://mcp.civitai.com/mcp";
/// Where the MCP server is looked for instead (a stand-in's address in the tests).
pub const MCP_ENV: &str = "NYXD_CIVITAI_MCP";
const PROTOCOL: &str = "2025-03-26";
const TIMEOUT: Duration = Duration::from_secs(120);
const MOST_PICTURES: usize = 20; // a post on Civitai takes up to 20
const MOST_BYTES: usize = 10 * 1024 * 1024; // upload_image takes up to 10 MB a picture
const MOST_TITLE: usize = 200;
const MOST_DETAIL: usize = 5000;
const MOST_TAGS: usize = 10;
/// Pillow's MAX_TEXT_CHUNK and MAX_TEXT_MEMORY: a compressed text over the first, or all text
/// over the second, and Pillow does not open the picture.
const MOST_TEXT_CHUNK: usize = 1024 * 1024;
const MOST_TEXT_MEMORY: usize = 64 * MOST_TEXT_CHUNK;
/// Above twice Pillow's MAX_IMAGE_PIXELS it refuses to open a picture (a decompression bomb).
const MOST_PIXELS: u64 = 2 * 89_478_485;
pub const UNREADABLE: &str = "Civitai's MCP server gave an answer that could not be read.";
const UNREADABLE_PICTURE: &str = "A chosen picture cannot be read.";
const NO_ANSWER: &str = "Civitai's MCP server gave no answer.";

fn mcp() -> String {
    std::env::var(MCP_ENV).ok().filter(|given| !given.is_empty()).unwrap_or_else(|| MCP.to_string())
}

// ------------------------------------------------------------------ the request

/// A request for a draft as the page sends it (civitai_post.clean): anything else left out.
#[derive(Debug, PartialEq)]
pub struct Asked {
    pub ids: Vec<String>,
    pub title: String,
    pub detail: String,
    pub tags: Vec<String>,
    pub words: bool,
}

/// `str(value or "").strip()[:most] if isinstance(value, str) else ""`.
fn text(value: Option<&Value>, most: usize) -> String {
    match value {
        Some(Value::String(given)) => py::strip(given).chars().take(most).collect(),
        _ => String::new(),
    }
}

pub fn clean(body: &Map<String, Value>) -> Asked {
    let mut ids: Vec<String> = Vec::new();
    if let Some(Value::Array(given)) = body.get("ids") {
        for one in given {
            // As Python has it: the whole id is looked for among those already cut to 64.
            if let Value::String(id) = one {
                if !id.is_empty() && !ids.contains(id) {
                    ids.push(id.chars().take(64).collect());
                }
            }
        }
    }
    let mut tags: Vec<String> = Vec::new();
    if let Some(Value::Array(given)) = body.get("tags") {
        for one in given {
            let tag = text(Some(one), 60);
            if !tag.is_empty() && !tags.iter().any(|known| known.to_lowercase() == tag.to_lowercase()) {
                tags.push(tag);
            }
        }
    }
    tags.truncate(MOST_TAGS);
    Asked {
        ids,
        title: text(body.get("title"), MOST_TITLE),
        detail: text(body.get("detail"), MOST_DETAIL),
        tags,
        words: body.get("words") == Some(&Value::Bool(true)),
    }
}

// ------------------------------------------------------------------ a picture as Pillow reads it

/// Pillow's `\w\w\w\w` for a chunk's name.
fn is_cid(kind: &[u8]) -> bool {
    kind.len() == 4 && kind.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
}

/// `s.split(b"\0", 1)`, or None when there is no NUL.
fn split_nul(data: &[u8]) -> Option<(&[u8], &[u8])> {
    let at = data.iter().position(|byte| *byte == 0)?;
    Some((&data[..at], &data[at + 1..]))
}

fn latin1(data: &[u8]) -> String {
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
struct Texts {
    parameters: Option<String>,
    memory: usize,
}

impl Texts {
    fn set(&mut self, key: &[u8], value: String) -> Result<(), ()> {
        self.memory += value.chars().count();
        if key == b"parameters" {
            self.parameters = Some(value);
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
fn texts_of(data: &[u8]) -> Option<(Option<String>, usize)> {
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
    Some((texts.parameters, start))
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

/// The picture's pixels as `image.convert("RGB")` gives them: (width, height, RGB bytes).
fn pixels(data: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let data = bare(data);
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
        }
    }
    Some((width, height, rgb))
}

/// The PNG sent: the pixels, and the words when they go (tEXt when Latin-1 holds them, else
/// iTXt, as Pillow's add_text chooses).
fn encoded(width: u32, height: u32, rgb: &[u8], said: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Default);
        encoder.set_adaptive_filter(png::AdaptiveFilterType::Adaptive);
        if !said.is_empty() {
            if said.chars().all(|c| u32::from(c) <= 0xFF) {
                encoder.add_text_chunk("parameters".into(), said.into()).ok()?;
            } else {
                encoder.add_itxt_chunk("parameters".into(), said.into()).ok()?;
            }
        }
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgb).ok()?;
        writer.finish().ok()?;
    }
    Some(out)
}

/// A picture as it is sent: (bytes, width, height, the words sent), or None when it cannot
/// be read.
fn picture(data: &[u8], words: bool) -> Option<(Vec<u8>, u32, u32, String)> {
    let (parameters, _) = texts_of(data)?;
    let (width, height, rgb) = pixels(data)?;
    let said = if words { parameters.unwrap_or_default() } else { String::new() };
    Some((encoded(width, height, &rgb, &said)?, width, height, said))
}

// ------------------------------------------------------------------ the draft

/// Why a draft cannot be made or sent: said, or the library's own trouble.
pub enum Halt {
    Said(Trouble),
    Library(library::Trouble),
}

impl From<Trouble> for Halt {
    fn from(trouble: Trouble) -> Halt {
        Halt::Said(trouble)
    }
}

fn bad(why: impl Into<String>) -> Halt {
    Halt::Said(Trouble::Bad(why.into()))
}

/// What a draft would be: (what the page is shown, with its token; the pictures' bytes).
pub fn draft(library: &Library, asked: &Asked) -> Result<(Value, Vec<Vec<u8>>), Halt> {
    if asked.ids.is_empty() {
        return Err(bad("Choose the pictures to post."));
    }
    if asked.ids.len() > MOST_PICTURES {
        return Err(bad(format!("A post on Civitai takes up to {MOST_PICTURES} pictures.")));
    }
    let (mut shown, mut sent, mut digest) = (Vec::new(), Vec::new(), Sha256::new());
    for id in &asked.ids {
        if library.record(id).map_err(Halt::Library)?.is_none() {
            return Err(bad("A chosen picture is no longer in the library."));
        }
        let file = std::fs::read(library::picture_file(library.folder(), id, false)).map_err(|_| bad(UNREADABLE_PICTURE))?;
        let (data, width, height, said) = picture(&file, asked.words).ok_or_else(|| bad(UNREADABLE_PICTURE))?;
        if data.len() > MOST_BYTES {
            return Err(bad(format!("A picture is over the 10 MB Civitai takes ({width} x {height}).")));
        }
        digest.update(Sha256::digest(&data));
        shown.push(json!({"id": id, "width": width, "height": height, "bytes": data.len(), "words": said}));
        sent.push(data);
    }
    // As JSON, so no two drafts give the same bytes (tags joined by line breaks did).
    digest.update(serde_json::to_vec(&json!([asked.title, asked.detail, asked.tags, asked.words])).unwrap_or_default());
    let token: String = digest.finalize().iter().map(|byte| format!("{byte:02x}")).collect();
    let answer = json!({"pictures": shown, "title": asked.title, "detail": asked.detail, "tags": asked.tags,
                        "words": asked.words, "draft": true, "to": MCP, "token": token});
    Ok((answer, sent))
}

// ------------------------------------------------------------------ Civitai's MCP server

/// `str.splitlines()`: every line break Python knows, none kept.
fn splitlines(text: &str) -> Vec<&str> {
    let mut lines = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        if matches!(c, '\n' | '\r' | '\x0b' | '\x0c' | '\x1c' | '\x1d' | '\x1e' | '\u{85}' | '\u{2028}' | '\u{2029}') {
            lines.push(&text[start..at]);
            let mut end = at + c.len_utf8();
            if c == '\r' && chars.peek().is_some_and(|(_, next)| *next == '\n') {
                chars.next();
                end += 1;
            }
            start = end;
        }
    }
    if start < text.len() {
        lines.push(&text[start..]);
    }
    lines
}

fn reach(why: impl std::fmt::Display) -> Trouble {
    Trouble::Remote(format!("Civitai's MCP server cannot be reached: {why}."))
}

fn unreadable() -> Trouble {
    Trouble::Remote(UNREADABLE.into())
}

fn loads(text: &str) -> Done<Value> {
    serde_json::from_str(text).map_err(|_| unreadable())
}

/// A client of an MCP server over Streamable HTTP: JSON-RPC by POST, each answer either JSON
/// or a stream of events.
struct Mcp {
    url: String,
    key: String,
    session: Option<Vec<u8>>,
    number: u64,
}

impl Mcp {
    async fn post(&mut self, message: &Value) -> Done<Option<Value>> {
        if self.key.is_empty() {
            return Err(Trouble::Remote("Posting to Civitai needs an API key.".into()));
        }
        let uri: Uri = self.url.parse().map_err(reach)?;
        let mut request = Request::builder()
            .method(Method::POST)
            .uri(uri)
            .header(header::USER_AGENT, civitai::AGENT)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header(header::AUTHORIZATION, format!("Bearer {}", self.key));
        if let Some(session) = &self.session {
            request = request.header("Mcp-Session-Id", HeaderValue::from_bytes(session).map_err(reach)?);
        }
        let body = serde_json::to_vec(message).unwrap_or_default();
        let request = request.body(Full::new(Bytes::from(body))).map_err(reach)?;
        let answer = tokio::time::timeout(TIMEOUT, civitai::client().request(request)).await.map_err(|_| reach("timed out"))?.map_err(reach)?;
        let status = answer.status();
        if !status.is_success() {
            // A redirect too: the request is not posted on elsewhere.
            return Err(Trouble::Remote(match status.as_u16() {
                401 | 403 => "Civitai did not take the API key for posting (it needs one that may write media).".into(),
                code => format!("Civitai's MCP server answered {code}."),
            }));
        }
        if let Some(session) = answer.headers().get("mcp-session-id").filter(|value| !value.is_empty()) {
            self.session = Some(session.as_bytes().to_vec());
        }
        let kind = answer.headers().get(header::CONTENT_TYPE).map(|value| latin1(value.as_bytes())).unwrap_or_default();
        let data = tokio::time::timeout(TIMEOUT, answer.into_body().collect()).await.map_err(|_| reach("timed out"))?.map_err(reach)?.to_bytes();
        let Some(id) = message.get("id") else { return Ok(None) }; // a notification has no answer
        let text = std::str::from_utf8(&data).map_err(|_| unreadable())?;
        if !kind.contains("text/event-stream") {
            return loads(if text.is_empty() { "null" } else { text }).map(Some);
        }
        let mut found = None;
        for line in splitlines(text) {
            if let Some(rest) = line.strip_prefix("data:") {
                let rest = py::strip(rest);
                let event = loads(if rest.is_empty() { "null" } else { rest })?;
                if event.get("id").is_some_and(|given| civitai::same(given, id)) {
                    found = Some(event);
                }
            }
        }
        found.map(Some).ok_or_else(|| Trouble::Remote(NO_ANSWER.into()))
    }

    async fn ask(&mut self, method: &str, params: Value) -> Done<Value> {
        self.number += 1;
        let answer = self.post(&json!({"jsonrpc": "2.0", "id": self.number, "method": method, "params": params})).await?;
        let Some(Value::Object(answer)) = answer else { return Err(Trouble::Remote(NO_ANSWER.into())) };
        let error = answer.get("error");
        if truthy(error) {
            let said = error.and_then(|error| error.as_object()).and_then(|error| error.get("message"));
            let shown = if truthy(said) { said } else { error };
            return Err(Trouble::Remote(format!("Civitai: {}", py::py_str(shown.unwrap_or(&Value::Null)))));
        }
        Ok(answer.get("result").cloned().unwrap_or(Value::Null))
    }

    async fn start(&mut self) -> Done<()> {
        if self.session.is_some() || self.number > 0 {
            return Ok(());
        }
        self.ask("initialize", json!({"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": {"name": civitai::AGENT, "version": "1"}})).await?;
        self.post(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).await?;
        Ok(())
    }

    /// A tool's structured answer, its text under "text" when it has none; an answer the tool
    /// marks as an error is said with its text.
    async fn tool(&mut self, name: &str, arguments: Value) -> Done<Map<String, Value>> {
        self.start().await?;
        let result = self.ask("tools/call", json!({"name": name, "arguments": arguments})).await?;
        let result = if truthy(Some(&result)) { result } else { json!({}) };
        let Value::Object(result) = result else { return Err(unreadable()) };
        let parts: Vec<String> = match result.get("content") {
            Some(Value::Array(parts)) => parts
                .iter()
                .filter_map(Value::as_object)
                .map(|part| if truthy(part.get("text")) { py::py_str(&part["text"]) } else { String::new() })
                .collect(),
            _ => Vec::new(),
        };
        let text = py::strip(&parts.join(" ")).to_string();
        if truthy(result.get("isError")) {
            let said = if text.is_empty() { format!("the {name} tool failed.") } else { text };
            return Err(Trouble::Remote(format!("Civitai: {said}")));
        }
        let mut made = match result.get("structuredContent") {
            Some(Value::Object(structured)) => structured.clone(),
            _ => Map::new(),
        };
        made.entry("text").or_insert(Value::String(text));
        Ok(made)
    }
}

/// Upload the pictures and make the draft, when the draft is the one shown with `token`.
pub async fn send(asked: Asked, shown: Value, sent: Vec<Vec<u8>>, token: &str, key: String) -> Done<Value> {
    if token.is_empty() || Some(token) != shown["token"].as_str() {
        return Err(Trouble::Bad("The draft is not the one shown: look at it again before sending.".into()));
    }
    let mut client = Mcp { url: mcp(), key, session: None, number: 0 };
    let mut images = Vec::new();
    for (picture, data) in shown["pictures"].as_array().into_iter().flatten().zip(sent) {
        let uploaded = client.tool("upload_image", json!({"data": base64::engine::general_purpose::STANDARD.encode(&data)})).await?;
        let said = match uploaded.get("text") {
            Some(Value::String(said)) => said.clone(),
            given if truthy(given) => return Err(unreadable()),
            _ => String::new(),
        };
        let uuid = match uploaded.get("uuid") {
            Some(uuid) if truthy(Some(uuid)) => uuid.clone(),
            _ => Value::String(py::strip(said.split('\n').next().unwrap_or_default()).to_string()),
        };
        if !truthy(Some(&uuid)) {
            return Err(Trouble::Remote("Civitai gave no id for an uploaded picture.".into()));
        }
        images.push(json!({"uuid": uuid, "width": picture["width"], "height": picture["height"]}));
    }
    let count = images.len();
    let mut arguments = json!({"images": images, "publish": false}); // a draft, always
    if !asked.title.is_empty() {
        arguments["title"] = json!(asked.title);
    }
    if !asked.detail.is_empty() {
        arguments["detail"] = json!(asked.detail);
    }
    if !asked.tags.is_empty() {
        arguments["tags"] = json!(asked.tags);
    }
    let made = client.tool("create_post", arguments).await?;
    let id = made.get("id").filter(|id| truthy(Some(id))).cloned();
    let Some(id) = id else {
        let said = made.get("text").filter(|text| truthy(Some(text))).map(py::py_str).unwrap_or_else(|| "no answer".into());
        return Err(Trouble::Remote(format!("Civitai made no post: {said}")));
    };
    Ok(json!({"id": id, "url": format!("https://civitai.com/posts/{}", py::py_str(&id)), "pictures": count,
              "published": truthy(made.get("published"))}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_break_where_python_breaks_them() {
        assert_eq!(splitlines("a\r\nb\rc\nd\u{2028}e\x0bf\u{85}g"), ["a", "b", "c", "d", "e", "f", "g"]);
        assert_eq!(splitlines("a\n\nb\n"), ["a", "", "b"]);
        assert_eq!(splitlines(""), Vec::<&str>::new());
        assert_eq!(splitlines("\r\n"), [""]);
        assert_eq!(splitlines("\r\r\n"), ["", ""]);
    }

    #[test]
    fn a_request_is_cleaned_as_the_engine_cleans_it() {
        let long = "x".repeat(70);
        let body = json!({"ids": ["a", "a", "", 5, long, long], "title": "  T  ", "detail": 7,
                          "tags": ["Kite", "kite", " sky ", "", 3, "ΑΣ", "ας"], "words": 1});
        let asked = clean(body.as_object().unwrap());
        // The whole id is looked for among those cut to 64, so a long one comes twice.
        assert_eq!(asked.ids, ["a".to_string(), "x".repeat(64), "x".repeat(64)]);
        assert_eq!((asked.title.as_str(), asked.detail.as_str(), asked.words), ("T", "", false));
        assert_eq!(asked.tags, ["Kite", "sky", "ΑΣ"]);
        let many: Vec<String> = (0..15).map(|n| format!("t{n}")).collect();
        assert_eq!(clean(json!({"tags": many, "words": true}).as_object().unwrap()).tags.len(), 10);
        assert!(clean(json!({"words": true}).as_object().unwrap()).words);
        assert_eq!(clean(&Map::new()), Asked { ids: vec![], title: String::new(), detail: String::new(), tags: vec![], words: false });
    }
}

