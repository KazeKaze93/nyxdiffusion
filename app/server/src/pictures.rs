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
    match thumbnail_size(picture.width, picture.height, side, side) {
        Some((width, height)) if (width, height) != (picture.width, picture.height) => {
            resize_gap(picture, width, height, Filter::Lanczos, Some(2.0))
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

/// A JPEG of RGB pixels at `quality`, chroma halved both ways as libjpeg does by default.
pub fn jpeg(picture: &Pixels, quality: u8) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut out, quality);
    encoder.set_sampling_factor(jpeg_encoder::SamplingFactor::R_4_2_0);
    let kind = if picture.channels == 1 { jpeg_encoder::ColorType::Luma } else { jpeg_encoder::ColorType::Rgb };
    let _ = encoder.encode(&picture.data, picture.width as u16, picture.height as u16, kind);
    out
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
    fn a_reduction_averages_with_rounding() {
        let picture = Pixels::new(3, 1, 1, vec![1, 2, 9]);
        assert_eq!(reduce(&picture, 2, 1).data, vec![2, 9]);
    }
}
