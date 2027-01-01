//! Pictures as Pillow makes them: resampling (`Image.resize` with LANCZOS, BICUBIC, BILINEAR),
//! `Image.reduce` and `Image.thumbnail`, ported from Pillow's Resample.c and Reduce.c so the
//! pixels come out the same; and writing a PNG with its words and a JPEG. The encoders are not
//! Pillow's (zlib and libjpeg), so the files differ while the pixels a PNG holds do not.

/// 8-bit pixels, `channels` to a pixel (1: L, 3: RGB, 4: RGBA), row after row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    pub channels: usize,
    pub data: Vec<u8>,
}

impl Pixels {
    pub fn new(width: u32, height: u32, channels: usize, data: Vec<u8>) -> Pixels {
        debug_assert_eq!(data.len(), width as usize * height as usize * channels);
        Pixels { width, height, channels, data }
    }

    fn row(&self, y: usize) -> &[u8] {
        let stride = self.width as usize * self.channels;
        &self.data[y * stride..(y + 1) * stride]
    }
}

/// `crop((left, top, left + width, top + height))` of a box inside the picture.
pub fn crop(picture: &Pixels, left: u32, top: u32, width: u32, height: u32) -> Pixels {
    let channels = picture.channels;
    let mut out = Vec::with_capacity(width as usize * height as usize * channels);
    for y in top..top + height {
        let row = picture.row(y as usize);
        out.extend_from_slice(&row[left as usize * channels..(left + width) as usize * channels]);
    }
    Pixels::new(width, height, channels, out)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Filter {
    Bilinear,
    Bicubic,
    Lanczos,
}

impl Filter {
    fn support(self) -> f64 {
        match self {
            Filter::Bilinear => 1.0,
            Filter::Bicubic => 2.0,
            Filter::Lanczos => 3.0,
        }
    }

    fn weight(self, x: f64) -> f64 {
        match self {
            Filter::Bilinear => {
                let x = x.abs();
                if x < 1.0 { 1.0 - x } else { 0.0 }
            }
            Filter::Bicubic => {
                const A: f64 = -0.5;
                let x = x.abs();
                if x < 1.0 {
                    ((A + 2.0) * x - (A + 3.0)) * x * x + 1.0
                } else if x < 2.0 {
                    (((x - 5.0) * x + 8.0) * x - 4.0) * A
                } else {
                    0.0
                }
            }
            Filter::Lanczos => {
                if (-3.0..3.0).contains(&x) { sinc(x) * sinc(x / 3.0) } else { 0.0 }
            }
        }
    }
}

fn sinc(x: f64) -> f64 {
    if x == 0.0 {
        return 1.0;
    }
    let x = x * std::f64::consts::PI;
    x.sin() / x
}

const PRECISION_BITS: u32 = 32 - 8 - 2;

/// `precompute_coeffs` and `normalize_coeffs_8bpc`: for each pixel out, the first pixel in, how
/// many, and their weights in fixed point.
fn coefficients(in_size: usize, in0: f32, in1: f32, out_size: usize, filter: Filter) -> (usize, Vec<(usize, usize)>, Vec<i32>) {
    let scale = f64::from(in1 - in0) / out_size as f64;
    let in0 = f64::from(in0);
    let filterscale = scale.max(1.0);
    let support = filter.support() * filterscale;
    let ksize = support.ceil() as usize * 2 + 1;
    let mut bounds = Vec::with_capacity(out_size);
    let mut weights = vec![0i32; out_size * ksize];
    let mut k = vec![0f64; ksize];
    for xx in 0..out_size {
        let center = in0 + (xx as f64 + 0.5) * scale;
        let ss = 1.0 / filterscale;
        let xmin = ((center - support + 0.5) as i64).max(0) as usize;
        let xmax = ((center + support + 0.5) as i64).min(in_size as i64) as usize;
        let count = xmax.saturating_sub(xmin);
        let mut total = 0.0;
        for (x, slot) in k.iter_mut().enumerate().take(count) {
            let w = filter.weight((x as f64 + xmin as f64 - center + 0.5) * ss);
            *slot = w;
            total += w;
        }
        for (x, slot) in k.iter_mut().enumerate() {
            let w = if x < count {
                if total != 0.0 { *slot / total } else { *slot }
            } else {
                0.0
            };
            let fixed = w * f64::from(1u32 << PRECISION_BITS);
            weights[xx * ksize + x] = if w < 0.0 { (-0.5 + fixed) as i32 } else { (0.5 + fixed) as i32 };
        }
        bounds.push((xmin, count));
    }
    (ksize, bounds, weights)
}

fn clip8(value: i32) -> u8 {
    if value >= (1 << PRECISION_BITS << 8) {
        255
    } else if value <= 0 {
        0
    } else {
        (value >> PRECISION_BITS) as u8
    }
}

/// One pass of `ImagingResampleHorizontal_8bpc`: `rows` rows from `offset`, `out_w` wide.
fn horizontal(picture: &Pixels, out_w: usize, rows: usize, offset: usize, ksize: usize, bounds: &[(usize, usize)], weights: &[i32]) -> Pixels {
    let channels = picture.channels;
    let mut out = vec![0u8; out_w * rows * channels];
    for yy in 0..rows {
        let line = picture.row(yy + offset);
        for xx in 0..out_w {
            let (xmin, count) = bounds[xx];
            let k = &weights[xx * ksize..xx * ksize + count];
            for c in 0..channels {
                let mut ss: i32 = 1 << (PRECISION_BITS - 1);
                for (x, weight) in k.iter().enumerate() {
                    ss = ss.wrapping_add(i32::from(line[(x + xmin) * channels + c]).wrapping_mul(*weight));
                }
                out[(yy * out_w + xx) * channels + c] = clip8(ss);
            }
        }
    }
    Pixels::new(out_w as u32, rows as u32, channels, out)
}

/// One pass of `ImagingResampleVertical_8bpc`.
fn vertical(picture: &Pixels, out_h: usize, ksize: usize, bounds: &[(usize, usize)], weights: &[i32]) -> Pixels {
    let (channels, width) = (picture.channels, picture.width as usize);
    let mut out = vec![0u8; width * out_h * channels];
    for (yy, &(ymin, count)) in bounds.iter().enumerate() {
        let k = &weights[yy * ksize..yy * ksize + count];
        for xx in 0..width {
            for c in 0..channels {
                let mut ss: i32 = 1 << (PRECISION_BITS - 1);
                for (y, weight) in k.iter().enumerate() {
                    let value = picture.data[((y + ymin) * width + xx) * channels + c];
                    ss = ss.wrapping_add(i32::from(value).wrapping_mul(*weight));
                }
                out[(yy * width + xx) * channels + c] = clip8(ss);
            }
        }
    }
    Pixels::new(width as u32, out_h as u32, channels, out)
}

/// `Image.resize(size, filter, box)` for 8-bit pixels without alpha to premultiply (L, RGB):
/// `ImagingResampleInner`, the box in C's floats, the vertical pass first where the height is
/// cut more than twice as much as the width.
pub fn resize(picture: &Pixels, width: u32, height: u32, filter: Filter, area: [f64; 4]) -> Pixels {
    let area = area.map(|value| value as f32);
    let (in_w, in_h) = (picture.width as usize, picture.height as usize);
    let (out_w, out_h) = (width as usize, height as usize);
    let need_horizontal = out_w != in_w || area[0] != 0.0 || area[2] != out_w as f32;
    let need_vertical = out_h != in_h || area[1] != 0.0 || area[3] != out_h as f32;
    let cut_h = in_h as i64 - out_h as i64;
    let cut_w = in_w as i64 - out_w as i64;
    let horizontal_first = !(cut_h > 0 && cut_h > cut_w * 2);
    let (ksize_v, mut bounds_v, weights_v) = coefficients(in_h, area[1], area[3], out_h, filter);
    let (ksize_h, bounds_h, weights_h) = coefficients(in_w, area[0], area[2], out_w, filter);
    let mut current = picture.clone();
    if horizontal_first {
        if need_horizontal {
            let first = bounds_v[0].0;
            let last = bounds_v[out_h - 1].0 + bounds_v[out_h - 1].1;
            for bound in bounds_v.iter_mut() {
                bound.0 -= first;
            }
            current = horizontal(&current, out_w, last - first, first, ksize_h, &bounds_h, &weights_h);
        }
        if need_vertical {
            current = vertical(&current, out_h, ksize_v, &bounds_v, &weights_v);
        }
    } else {
        if need_vertical {
            current = vertical(&current, out_h, ksize_v, &bounds_v, &weights_v);
        }
        if need_horizontal {
            current = horizontal(&current, out_w, out_h, 0, ksize_h, &bounds_h, &weights_h);
        }
    }
    current
}

/// `division_UINT32(divider, 8)` of Reduce.c, in its float arithmetic.
fn multiplier(divider: u32) -> u32 {
    let max_int: f32 = 4_294_967_296.0;
    (max_int / ((1u32 << 8) * divider) as f32) as u32
}

/// `Image.reduce((xscale, yscale))` of a whole picture: each block averaged, the blocks cut at
/// the right and bottom edges by the pixels they have (ImagingReduceCorners).
pub fn reduce(picture: &Pixels, xscale: u32, yscale: u32) -> Pixels {
    let channels = picture.channels;
    let (w, h) = (picture.width, picture.height);
    let out_w = w.div_ceil(xscale);
    let out_h = h.div_ceil(yscale);
    let mut out = vec![0u8; out_w as usize * out_h as usize * channels];
    let mut block = |x: u32, y: u32, x_from: u32, x_to: u32, y_from: u32, y_to: u32| {
        let n = (x_to - x_from) * (y_to - y_from);
        let (mult, amend) = (multiplier(n), n / 2);
        for c in 0..channels {
            let mut ss = amend;
            for yy in y_from..y_to {
                for xx in x_from..x_to {
                    ss += u32::from(picture.data[(yy as usize * w as usize + xx as usize) * channels + c]);
                }
            }
            out[(y as usize * out_w as usize + x as usize) * channels + c] = (ss.wrapping_mul(mult) >> 24) as u8;
        }
    };
    for y in 0..out_h {
        for x in 0..out_w {
            block(x, y, x * xscale, ((x + 1) * xscale).min(w), y * yscale, ((y + 1) * yscale).min(h));
        }
    }
    Pixels::new(out_w, out_h, channels, out)
}

/// `Image.resize(size, filter)` as Python calls it, with `reducing_gap` (`thumbnail` passes 2.0):
/// reduced by whole factors first where the picture is that much larger.
pub fn resize_gap(picture: &Pixels, width: u32, height: u32, filter: Filter, reducing_gap: Option<f64>) -> Pixels {
    let mut area = [0.0, 0.0, f64::from(picture.width), f64::from(picture.height)];
    if (picture.width, picture.height) == (width, height) {
        return picture.clone();
    }
    let mut source = picture.clone();
    if let Some(gap) = reducing_gap {
        let factor_x = ((area[2] - area[0]) / f64::from(width) / gap) as u32;
        let factor_y = ((area[3] - area[1]) / f64::from(height) / gap) as u32;
        let (factor_x, factor_y) = (factor_x.max(1), factor_y.max(1));
        if factor_x > 1 || factor_y > 1 {
            source = reduce(picture, factor_x, factor_y);
            area = [0.0, 0.0, area[2] / f64::from(factor_x), area[3] / f64::from(factor_y)];
        }
    }
    resize(&source, width, height, filter, area)
}

/// The size `Image.thumbnail((side, side))` gives: within the side, the shape kept, None when
/// the picture is not larger.
pub fn thumbnail_size(width: u32, height: u32, side_x: u32, side_y: u32) -> Option<(u32, u32)> {
    if side_x >= width && side_y >= height {
        return None;
    }
    let aspect = f64::from(width) / f64::from(height);
    let round_aspect = |number: f64, key: &dyn Fn(f64) -> f64| -> u32 {
        let (low, high) = (number.floor(), number.ceil());
        let chosen = if key(high) < key(low) { high } else { low };
        (chosen as i64).max(1) as u32
    };
    let (x, y) = (f64::from(side_x), f64::from(side_y));
    if x / y >= aspect {
        let made = round_aspect(y * aspect, &|n| (aspect - n / y).abs());
        Some((made, side_y))
    } else {
        let made = round_aspect(x / aspect, &|n| if n == 0.0 { 0.0 } else { (aspect - x / n).abs() });
        Some((side_x, made))
    }
}

/// `Image.thumbnail((side, side), LANCZOS)` of a picture that is not a JPEG file being read.
pub fn thumbnail(picture: &Pixels, side: u32) -> Pixels {
    thumbnail_with(picture, side, Filter::Lanczos)
}

/// `Image.thumbnail((side, side), filter)` (Pillow's default filter is BICUBIC).
pub fn thumbnail_with(picture: &Pixels, side: u32, filter: Filter) -> Pixels {
    match thumbnail_size(picture.width, picture.height, side, side) {
        Some((width, height)) if (width, height) != (picture.width, picture.height) => {
            resize_gap(picture, width, height, filter, Some(2.0))
        }
        _ => picture.clone(),
    }
}

/// The colours of an RGBA or LA picture put on white, as `Image.new("RGB", size, white)` and
/// `paste(picture, (0, 0), alpha)` make them: each colour blended by alpha, rounded as Pillow
/// rounds (`((255 - a) * 255 + a * c + 128) * 257 >> 16`... as ImagingPaste's blend does).
pub fn on_white(colours: &Pixels, alpha: &[u8]) -> Pixels {
    let mut out = colours.data.clone();
    for (index, value) in out.iter_mut().enumerate() {
        let a = u32::from(alpha[index / colours.channels]);
        let c = u32::from(*value);
        // paste_mask_L: out = in2 * mask + out * (255 - mask), divided by 255 with rounding.
        let tmp = c * a + 255 * (255 - a) + 128;
        *value = ((tmp + (tmp >> 8)) >> 8) as u8;
    }
    Pixels::new(colours.width, colours.height, colours.channels, out)
}

/// An RGBA picture as its RGB and its alpha; an RGB one as it is.
pub fn parted(picture: &Pixels) -> (Pixels, Option<Vec<u8>>) {
    if picture.channels != 4 {
        return (picture.clone(), None);
    }
    let (pixels, _) = picture.data.as_chunks::<4>();
    (Pixels::new(picture.width, picture.height, 3, pixels.iter().flat_map(|p| [p[0], p[1], p[2]]).collect()), Some(pixels.iter().map(|p| p[3]).collect()))
}

/// A picture opened as Pillow's `Image.open` and `load` open it: its colours as `convert("RGB")`
/// gives them, its alpha channel when Pillow's picture is RGBA or LA, and the texts of a PNG.
pub struct Opened {
    /// Pillow's name of the format, in lower case: "png", "jpeg", "webp", "gif", "bmp", ...
    pub format: &'static str,
    pub rgb: Pixels,
    pub alpha: Option<Vec<u8>>,
    pub texts: crate::png_read::Texts,
}

impl Opened {
    /// Its colours in sRGB by the profile of its file, itself turned as its EXIF says.
    fn put_right(mut self, profile: Option<Vec<u8>>, turn: u16) -> Opened {
        if let Some(profile) = profile {
            crate::profiles::to_srgb(&mut self.rgb, &profile);
        }
        if turn > 1 {
            let (width, height) = (self.rgb.width, self.rgb.height);
            self.alpha = self.alpha.map(|alpha| upright(Pixels::new(width, height, 1, alpha), turn).data);
            self.rgb = upright(self.rgb, turn);
        }
        self
    }

    /// For what has no alpha (a film, a reference): its clear parts white, as the library shows them.
    pub fn flat(self) -> Pixels {
        match &self.alpha {
            Some(alpha) => on_white(&self.rgb, alpha),
            None => self.rgb,
        }
    }
}

/// Above twice Pillow's MAX_IMAGE_PIXELS it refuses to open a picture (a decompression bomb).
const MOST_PIXELS: u64 = 2 * 89_478_485;

/// A file opened as a picture, or None where Pillow does not open it. A PNG is read as Pillow
/// reads it (png_read); the rest by the image crate: JPEG, WebP, GIF, BMP, TIFF, ICO, TGA, PNM.
/// A GIF's colours come without its transparency, as Pillow's palette picture has none.
/// For the program's own files; one from outside is opened by `brought`.
pub fn open(data: &[u8]) -> Option<Opened> {
    opened(data, false)
}

/// A file from outside (opened, dropped, pasted, from a watched folder, back from an editor, a
/// reference) as other programs show it: its colours brought to sRGB by its colour profile, turned
/// upright, and clear where it is clear, by a palette or in a GIF too.
pub fn brought(data: &[u8]) -> Option<Opened> {
    opened(data, true)
}

fn opened(data: &[u8], outside: bool) -> Option<Opened> {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        let (texts, _) = crate::png_read::texts_of(data)?;
        let decoded = if outside { crate::png_read::pixels_whole(data)? } else { crate::png_read::pixels(data)? };
        let rgb = Pixels::new(decoded.width, decoded.height, 3, decoded.rgb);
        let made = Opened { format: "png", rgb, alpha: decoded.alpha, texts };
        if !outside {
            return Some(made);
        }
        let turn = crate::png_read::chunk(data, b"eXIf").and_then(orientation_of).unwrap_or(1);
        return Some(made.put_right(crate::profiles::in_png(data), turn));
    }
    if data.starts_with(&[0xFF, 0xD8]) {
        let made = open_jpeg(data)?; // upright already
        return Some(if outside { made.put_right(crate::profiles::in_jpeg(data), 1) } else { made });
    }
    let reader = image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format().ok()?;
    let format = reader.format()?;
    let (width, height) = reader.into_dimensions().ok()?;
    if u64::from(width) * u64::from(height) > MOST_PIXELS || width == 0 || height == 0 {
        return None;
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(data));
    reader.set_format(format);
    reader.no_limits();
    let mut decoder = reader.into_decoder().ok()?;
    let (mut profile, mut turn) = (None, 1);
    if outside {
        use image::ImageDecoder as _;
        profile = if format == image::ImageFormat::Tiff {
            // The crate holds a TIFF's profile to the size of its picture: a small picture would lose it.
            image::codecs::tiff::TiffDecoder::new(std::io::Cursor::new(data)).ok().and_then(|mut whole| whole.icc_profile().ok().flatten())
        } else {
            decoder.icc_profile().ok().flatten()
        };
        // A WebP's EXIF may begin as a JPEG's does; a TIFF has the tag among its own.
        let exif = decoder.exif_metadata().ok().flatten();
        turn = exif
            .and_then(|exif| orientation_of(exif.strip_prefix(b"Exif\0\0").unwrap_or(&exif)))
            .unwrap_or_else(|| decoder.orientation().map_or(1, |turn| u16::from(turn.to_exif())));
    }
    let picture = image::DynamicImage::from_decoder(decoder).ok()?;
    let gif = format == image::ImageFormat::Gif;
    let alpha = (picture.color().has_alpha() && (outside || !gif))
        .then(|| picture.to_rgba8().pixels().map(|pixel| pixel.0[3]).collect::<Vec<u8>>())
        // A GIF is always read with an alpha, clear somewhere or not.
        .filter(|alpha| !gif || alpha.iter().any(|level| *level < 255));
    let rgb = picture.to_rgb8();
    let format = match format {
        image::ImageFormat::WebP => "webp",
        image::ImageFormat::Gif => "gif",
        image::ImageFormat::Bmp => "bmp",
        image::ImageFormat::Tiff => "tiff",
        image::ImageFormat::Ico => "ico",
        image::ImageFormat::Tga => "tga",
        image::ImageFormat::Pnm => "ppm",
        _ => "",
    };
    Some(Opened { format, rgb: Pixels::new(width, height, 3, rgb.into_raw()), alpha, texts: Default::default() }.put_right(profile, turn))
}

/// Whether a JPEG's data reaches its end marker (EOI) after its first scan. libjpeg reading a
/// file cut short makes up an end and fills the rest grey (a warning); Pillow refuses it, "image
/// file is truncated". The marker segments are walked by their lengths (an EXIF thumbnail's
/// markers stay inside its APP1), and the entropy-coded data after each SOS up to the next
/// marker that is not a stuffed 0xFF00 or a restart marker.
pub fn jpeg_whole(data: &[u8]) -> bool {
    if !data.starts_with(&[0xFF, 0xD8]) {
        return false;
    }
    let mut at = 2;
    let mut scanned = false;
    loop {
        // Fill bytes (0xFF) may come before a marker.
        while at < data.len() && data[at] == 0xFF && data.get(at + 1) == Some(&0xFF) {
            at += 1;
        }
        let (Some(&0xFF), Some(&marker)) = (data.get(at), data.get(at + 1)) else { return false };
        at += 2;
        match marker {
            0xD9 => return scanned,
            0xD0..=0xD7 | 0x01 => continue,
            _ => {}
        }
        let Some(length) = data.get(at..at + 2).map(|two| usize::from(u16::from_be_bytes([two[0], two[1]]))) else { return false };
        if length < 2 {
            return false;
        }
        at += length;
        if marker == 0xDA {
            scanned = true;
            // The scan's data: to the next real marker.
            loop {
                let Some(found) = data.get(at..).and_then(|rest| rest.iter().position(|byte| *byte == 0xFF)) else { return false };
                at += found;
                match data.get(at + 1) {
                    None => return false,
                    Some(0x00) | Some(0xD0..=0xD7) | Some(0xFF) => at += 1,
                    Some(_) => break,
                }
            }
        }
    }
}

/// A JPEG by libjpeg (mozjpeg's, libjpeg-turbo's code), as Pillow decodes it: the same IDCT
/// and the same fancy upsampling, so the same pixels.
fn open_jpeg(data: &[u8]) -> Option<Opened> {
    if !jpeg_whole(data) {
        return None;
    }
    let decoded = std::panic::catch_unwind(|| -> Option<(usize, usize, Vec<u8>)> {
        let decompress = mozjpeg::Decompress::new_mem(data).ok()?;
        let (width, height) = decompress.size();
        if width as u64 * height as u64 > MOST_PIXELS || width == 0 || height == 0 {
            return None;
        }
        let rgb = match decompress.image().ok()? {
            mozjpeg::Format::RGB(mut started) => {
                let rgb = started.read_scanlines::<u8>().ok()?;
                started.finish().ok()?;
                rgb
            }
            mozjpeg::Format::Gray(mut started) => {
                let grey = started.read_scanlines::<u8>().ok()?;
                started.finish().ok()?;
                grey.iter().flat_map(|one| [*one; 3]).collect()
            }
            mozjpeg::Format::CMYK(mut started) => {
                let cmyk = started.read_scanlines::<u8>().ok()?;
                started.finish().ok()?;
                // Pillow reads an Adobe file's CMYK inverted ("CMYK;I") and converts it as
                // cmyk2rgb does: each colour nk - c * nk / 255, rounded (MULDIV255).
                cmyk.chunks(4)
                    .flat_map(|p| {
                        let nk = 255 - u32::from(255 - p[3]);
                        [0, 1, 2].map(|at| {
                            let tmp = u32::from(255 - p[at]) * nk + 128;
                            (nk - (((tmp >> 8) + tmp) >> 8)) as u8
                        })
                    })
                    .collect()
            }
        };
        Some((width, height, rgb))
    })
    .ok()??;
    let (width, height, rgb) = decoded;
    (rgb.len() == width * height * 3).then(|| Opened { format: "jpeg", rgb: upright(Pixels::new(width as u32, height as u32, 3, rgb), orientation(data)), alpha: None, texts: Default::default() })
}

/// How a JPEG says it is to be turned to stand upright (the EXIF tag Orientation, 1 to 8): a phone
/// writes the picture as its sensor lies, and every program that shows it turns it.
fn orientation(data: &[u8]) -> u16 {
    let mut at = 2;
    while let Some(&[0xFF, marker, high, low]) = data.get(at..at + 4) {
        let length = usize::from(u16::from_be_bytes([high, low]));
        if marker == 0xDA || length < 2 {
            break;
        }
        if marker == 0xE1 {
            if let Some(found) = data.get(at + 4..at + 2 + length).and_then(|part| part.strip_prefix(b"Exif\0\0")).and_then(orientation_of) {
                return found;
            }
        }
        at += 2 + length;
    }
    1
}

/// The same of the EXIF block itself, a small TIFF of either byte order.
fn orientation_of(tiff: &[u8]) -> Option<u16> {
    let little = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let two = |at: usize| tiff.get(at..at + 2).map(|b| if little { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) });
    let first = if little { u32::from_le_bytes(tiff.get(4..8)?.try_into().ok()?) } else { u32::from_be_bytes(tiff.get(4..8)?.try_into().ok()?) } as usize;
    let count = usize::from(two(first)?);
    (0..count).map(|index| first + 2 + index * 12).find(|entry| two(*entry) == Some(0x0112)).and_then(|entry| two(entry + 8)).filter(|value| (1..=8).contains(value))
}

/// A picture turned as its orientation says (`ImageOps.exif_transpose`).
fn upright(picture: Pixels, orientation: u16) -> Pixels {
    let (w, h, c) = (picture.width as usize, picture.height as usize, picture.channels);
    // For each pixel of the upright picture, the pixel of the file it is.
    let (across, down) = if orientation >= 5 { (h, w) } else { (w, h) };
    let from = |x: usize, y: usize| match orientation {
        2 => (w - 1 - x, y),
        3 => (w - 1 - x, h - 1 - y),
        4 => (x, h - 1 - y),
        5 => (y, x),
        6 => (y, h - 1 - x),
        7 => (w - 1 - y, h - 1 - x),
        8 => (w - 1 - y, x),
        _ => (x, y),
    };
    if orientation <= 1 {
        return picture;
    }
    let mut data = Vec::with_capacity(picture.data.len());
    for y in 0..down {
        for x in 0..across {
            let (sx, sy) = from(x, y);
            let at = (sy * w + sx) * c;
            data.extend_from_slice(&picture.data[at..at + c]);
        }
    }
    Pixels::new(across as u32, down as u32, c, data)
}

/// A JPEG of L or RGB pixels at `quality` by libjpeg with libjpeg-turbo's settings (baseline,
/// chroma halved both ways, the standard tables): the file Pillow writes, pixel for pixel.
pub fn jpeg(picture: &Pixels, quality: u8) -> Vec<u8> {
    jpeg_sampled(picture, quality, false)
}

/// `jpeg`, or with `full_colour` as `save(..., subsampling=0)`: colour at full resolution (4:4:4).
pub fn jpeg_sampled(picture: &Pixels, quality: u8, full_colour: bool) -> Vec<u8> {
    let made = std::panic::catch_unwind(|| -> std::io::Result<Vec<u8>> {
        let space = if picture.channels == 1 { mozjpeg::ColorSpace::JCS_GRAYSCALE } else { mozjpeg::ColorSpace::JCS_RGB };
        let mut compress = mozjpeg::Compress::new(space);
        compress.set_fastest_defaults();
        compress.set_quality(f32::from(quality));
        if full_colour && picture.channels == 3 {
            compress.set_chroma_sampling_pixel_sizes((1, 1), (1, 1));
        }
        compress.set_size(picture.width as usize, picture.height as usize);
        let mut started = compress.start_compress(Vec::new())?;
        started.write_scanlines(&picture.data)?;
        started.finish()
    });
    match made {
        Ok(Ok(bytes)) => bytes,
        _ => Vec::new(),
    }
}

/// A lossy WebP of RGB pixels as Pillow's `save(..., "WEBP", quality=q)` makes it (_webp.c of
/// Pillow 13: the default config at that quality, method 4, the pixels given as ARGB), by the
/// same libwebp, 1.6.0. Empty when it cannot be made.
pub fn webp(picture: &Pixels, quality: f32) -> Vec<u8> {
    use libwebp_sys as webp;
    let Ok(mut config) = webp::WebPConfig::new() else { return Vec::new() };
    config.lossless = 0;
    config.quality = quality;
    config.alpha_quality = 100;
    config.method = 4;
    config.exact = 0;
    let Ok(mut frame) = webp::WebPPicture::new() else { return Vec::new() };
    frame.width = picture.width as i32;
    frame.height = picture.height as i32;
    frame.use_argb = 1;
    // SAFETY: the picture and the writer live on this stack until freed below; the ARGB plane
    // libwebp allocates is width × height at argb_stride, filled row by row within it.
    unsafe {
        if webp::WebPValidateConfig(&config) == 0 || webp::WebPPictureAlloc(&mut frame) == 0 {
            return Vec::new();
        }
        let stride = frame.argb_stride as usize;
        let argb = std::slice::from_raw_parts_mut(frame.argb, stride * picture.height as usize);
        for (y, row) in picture.data.chunks(picture.width as usize * picture.channels).enumerate() {
            for (x, pixel) in row.chunks(picture.channels).enumerate() {
                let (r, g, b) = if picture.channels >= 3 { (pixel[0], pixel[1], pixel[2]) } else { (pixel[0], pixel[0], pixel[0]) };
                argb[y * stride + x] = u32::from(b) | (u32::from(g) << 8) | (u32::from(r) << 16) | (0xff << 24);
            }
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

/// A PNG of L, RGB or RGBA pixels with its words: each as tEXt where Latin-1 holds it, else as
/// iTXt, as Pillow's `PngInfo.add_text` writes them.
pub fn png(picture: &Pixels, texts: &[(&str, &str)]) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, picture.width, picture.height);
        encoder.set_color(match picture.channels {
            1 => png::ColorType::Grayscale,
            2 => png::ColorType::GrayscaleAlpha,
            4 => png::ColorType::Rgba,
            _ => png::ColorType::Rgb,
        });
        encoder.set_depth(png::BitDepth::Eight);
        // zlib's level 6 (as Pillow) with a filter chosen for each row, as Pillow's encoder
        // chooses it: a fixed filter makes a picture a third bigger.
        encoder.set_compression(png::Compression::Default);
        encoder.set_adaptive_filter(png::AdaptiveFilterType::Adaptive);
        for (key, value) in texts {
            if value.chars().all(|c| (c as u32) < 256) {
                let _ = encoder.add_text_chunk(key.to_string(), value.to_string());
            } else {
                let _ = encoder.add_itxt_chunk(key.to_string(), value.to_string());
            }
        }
        if let Ok(mut writer) = encoder.write_header() {
            let _ = writer.write_image_data(&picture.data);
        }
    }
    out
}

/// A grey picture as `Image.open(...).convert("L")` gives it: a PNG of an L mask, or one in
/// colours that are all grey (a page's canvas writes such ones; any alpha is passed over, as
/// Pillow does), or None.
pub fn open_grey(data: &[u8]) -> Option<Pixels> {
    let decoded = image::load_from_memory(data).ok()?;
    let grey = match decoded {
        image::DynamicImage::ImageLuma8(grey) => grey,
        image::DynamicImage::ImageRgb8(colours) if colours.pixels().all(|one| one[0] == one[1] && one[1] == one[2]) => {
            image::GrayImage::from_fn(colours.width(), colours.height(), |x, y| image::Luma([colours.get_pixel(x, y)[0]]))
        }
        image::DynamicImage::ImageRgba8(colours) if colours.pixels().all(|one| one[0] == one[1] && one[1] == one[2]) => {
            image::GrayImage::from_fn(colours.width(), colours.height(), |x, y| image::Luma([colours.get_pixel(x, y)[0]]))
        }
        _ => return None,
    };
    let (width, height) = grey.dimensions();
    Some(Pixels::new(width, height, 1, grey.into_raw()))
}

/// `ImageOps.fit(picture, size, LANCZOS)`: the picture cut to the shape of the size from its
/// middle, then made that size (the cut is a float box of `Image.resize`).
pub fn cover(picture: &Pixels, width: u32, height: u32) -> Pixels {
    let (live_w, live_h) = (f64::from(picture.width), f64::from(picture.height));
    let live_ratio = live_w / live_h;
    let output_ratio = f64::from(width) / f64::from(height);
    let (crop_w, crop_h) = if live_ratio == output_ratio {
        (live_w, live_h)
    } else if live_ratio >= output_ratio {
        (output_ratio * live_h, live_h)
    } else {
        (live_w, live_w / output_ratio)
    };
    let left = (live_w - crop_w) * 0.5;
    let top = (live_h - crop_h) * 0.5;
    if (width, height) == (picture.width, picture.height) && [left, top, left + crop_w, top + crop_h] == [0.0, 0.0, live_w, live_h] {
        return picture.clone();
    }
    resize(picture, width, height, Filter::Lanczos, [left, top, left + crop_w, top + crop_h])
}

/// `ImageOps.mirror`: left and right swapped.
pub fn mirror(picture: &Pixels) -> Pixels {
    let channels = picture.channels;
    let mut out = Vec::with_capacity(picture.data.len());
    for y in 0..picture.height as usize {
        for pixel in picture.row(y).chunks(channels).rev() {
            out.extend_from_slice(pixel);
        }
    }
    Pixels::new(picture.width, picture.height, channels, out)
}

/// `canvas.paste(piece, (x, y), mask)` with an L mask of the piece's size: each colour blended
/// by the mask as Pillow's paste_mask_L rounds it; what falls outside the canvas is cut off.
pub fn paste(canvas: &mut Pixels, piece: &Pixels, x: i64, y: i64, mask: &[u8]) {
    let channels = canvas.channels;
    debug_assert_eq!(channels, piece.channels);
    let (cw, ch) = (i64::from(canvas.width), i64::from(canvas.height));
    let pw = piece.width as usize;
    for py in 0..i64::from(piece.height) {
        let ty = y + py;
        if ty < 0 || ty >= ch {
            continue;
        }
        for px in 0..pw as i64 {
            let tx = x + px;
            if tx < 0 || tx >= cw {
                continue;
            }
            let from = (py as usize * pw + px as usize) * channels;
            let to = (ty as usize * cw as usize + tx as usize) * channels;
            let a = u32::from(mask[py as usize * pw + px as usize]);
            for c in 0..channels {
                let tmp = u32::from(piece.data[from + c]) * a + u32::from(canvas.data[to + c]) * (255 - a) + 128;
                canvas.data[to + c] = ((tmp + (tmp >> 8)) >> 8) as u8;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thumbnail_sizes_as_pillow_gives_them() {
        assert_eq!(thumbnail_size(1000, 500, 448, 448), Some((448, 224)));
        assert_eq!(thumbnail_size(333, 1000, 448, 448), Some((149, 448)));
        assert_eq!(thumbnail_size(448, 100, 448, 448), None);
        assert_eq!(thumbnail_size(5000, 3, 448, 448), Some((448, 1)));
    }

    #[test]
    fn edit_005_a_photo_taken_on_its_side_is_opened_upright() {
        // Red above, blue below, 32 by 64; its file says how it is to be turned.
        let plain = jpeg(&Pixels::new(32, 64, 3, (0..32 * 64).flat_map(|at| if at < 32 * 32 { [255, 0, 0] } else { [0, 0, 255] }).collect()), 95);
        let said = |value: u16, little: bool| {
            let two = |v: u16| if little { v.to_le_bytes() } else { v.to_be_bytes() };
            let four = |v: u32| if little { v.to_le_bytes() } else { v.to_be_bytes() };
            let mut tiff = if little { b"II".to_vec() } else { b"MM".to_vec() };
            for part in [&two(42)[..], &four(8), &two(1), &two(0x0112), &two(3), &four(1), &two(value), &[0; 6]] {
                tiff.extend_from_slice(part);
            }
            let mut out = vec![0xFF, 0xD8, 0xFF, 0xE1];
            out.extend_from_slice(&((tiff.len() + 8) as u16).to_be_bytes());
            out.extend_from_slice(b"Exif\0\0");
            out.extend_from_slice(&tiff);
            out.extend_from_slice(&plain[2..]);
            open(&out).unwrap().rgb
        };
        let red = |picture: &Pixels, x: u32, y: u32| picture.data[((y * picture.width + x) * 3) as usize] > 128;
        for little in [true, false] {
            for (value, size, first) in [(1, (32, 64), "top"), (3, (32, 64), "bottom"), (6, (64, 32), "right"), (8, (64, 32), "left"), (9, (32, 64), "top")] {
                let made = said(value, little);
                assert_eq!((made.width, made.height), size, "{value}");
                let (x, y) = match first { "top" => (16, 8), "bottom" => (16, 56), "right" => (56, 16), _ => (8, 16) };
                assert!(red(&made, x, y) && !red(&made, made.width - 1 - x, made.height - 1 - y), "{value} {first}");
            }
        }
    }

    #[test]
    fn a_reduction_averages_with_rounding() {
        let picture = Pixels::new(3, 1, 1, vec![1, 2, 9]);
        assert_eq!(reduce(&picture, 2, 1).data, vec![2, 9]);
    }
}
