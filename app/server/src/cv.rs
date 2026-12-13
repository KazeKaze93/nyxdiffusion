//! The few OpenCV operations Adjust uses (opencv 4.11, float images), written as OpenCV writes
//! them: its kernel sizes, its borders, its sampling positions and its 1/32 steps where it has
//! them. Sums may be added in another order than OpenCV's vector code adds them, so a result
//! can differ from OpenCV's in its last bits; tests/test_adjust_pixels_rust.py holds the whole of
//! Adjust to the engine within a level.

/// A float picture, `c` channels interleaved, rows top to bottom.
#[derive(Clone, Debug, PartialEq)]
pub struct Mat {
    pub w: usize,
    pub h: usize,
    pub c: usize,
    pub data: Vec<f32>,
}

impl Mat {
    pub fn new(w: usize, h: usize, c: usize) -> Mat {
        Mat { w, h, c, data: vec![0.0; w * h * c] }
    }

    pub fn filled(w: usize, h: usize, c: usize, value: f32) -> Mat {
        Mat { w, h, c, data: vec![value; w * h * c] }
    }

    pub fn row(&self) -> usize {
        self.w * self.c
    }

    /// The picture's one channel `k` as a plane.
    pub fn channel(&self, k: usize) -> Mat {
        Mat { w: self.w, h: self.h, c: 1, data: self.data.iter().skip(k).step_by(self.c).copied().collect() }
    }

    pub fn set_channel(&mut self, k: usize, plane: &Mat) {
        let c = self.c;
        for (index, value) in plane.data.iter().enumerate() {
            self.data[index * c + k] = *value;
        }
    }

    /// A plane as three equal channels (`_spread`).
    pub fn spread(&self) -> Mat {
        let mut out = Mat::new(self.w, self.h, 3);
        for (index, value) in self.data.iter().enumerate() {
            out.data[index * 3..index * 3 + 3].fill(*value);
        }
        out
    }
}

/// `cvRound` of a double: to the nearest, halves to even.
pub fn round(value: f64) -> i64 {
    value.round_ties_even() as i64
}

/// Rows of `data` (each `row` long) worked on by `work(row index, row)`, spread over the
/// machine's cores.
pub fn by_rows<F: Fn(usize, &mut [f32]) + Sync>(data: &mut [f32], row: usize, work: F) {
    if row == 0 || data.is_empty() {
        return;
    }
    let rows = data.len() / row;
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(rows.div_ceil(8)).max(1);
    let per = rows.div_ceil(threads);
    let work = &work;
    std::thread::scope(|scope| {
        for (part, chunk) in data.chunks_mut(per * row).enumerate() {
            scope.spawn(move || {
                for (index, one) in chunk.chunks_mut(row).enumerate() {
                    work(part * per + index, one);
                }
            });
        }
    });
}

/// How OpenCV reads past an edge.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Border {
    /// `BORDER_REFLECT`: fedcba|abcdefgh|hgfedcb
    Reflect,
    /// `BORDER_REFLECT_101`, OpenCV's default: gfedcb|abcdefgh|gfedcba
    Reflect101,
    /// `BORDER_REPLICATE`: aaaaaa|abcdefgh|hhhhhhh
    Replicate,
}

/// `borderInterpolate`: the index read for `p` on a row of `n`.
pub fn border(p: i64, n: usize, how: Border) -> usize {
    let n = n as i64;
    if (0..n).contains(&p) {
        return p as usize;
    }
    match how {
        Border::Replicate => p.clamp(0, n - 1) as usize,
        _ if n == 1 => 0,
        Border::Reflect => {
            let mut p = p;
            while !(0..n).contains(&p) {
                p = if p < 0 { -p - 1 } else { 2 * n - p - 1 };
            }
            p as usize
        }
        Border::Reflect101 => {
            let mut p = p;
            while !(0..n).contains(&p) {
                p = if p < 0 { -p } else { 2 * n - p - 2 };
            }
            p as usize
        }
    }
}

/// A separable filter: `kx` along rows, then `ky` down columns, each centred.
fn separable(m: &Mat, kx: &[f32], ky: &[f32], how: Border) -> Mat {
    let (w, h, c) = (m.w, m.h, m.c);
    let (rx, ry) = (kx.len() as i64 / 2, ky.len() as i64 / 2);
    let xs: Vec<Vec<usize>> = (0..w as i64).map(|x| (0..kx.len() as i64).map(|k| border(x + k - rx, w, how)).collect()).collect();
    let mut across = Mat::new(w, h, c);
    by_rows(&mut across.data, w * c, |y, out| {
        let source = &m.data[y * w * c..(y + 1) * w * c];
        for x in 0..w {
            for k in 0..c {
                let mut sum = 0.0f32;
                for (tap, weight) in xs[x].iter().zip(kx) {
                    sum += source[tap * c + k] * weight;
                }
                out[x * c + k] = sum;
            }
        }
    });
    let mut out = Mat::new(w, h, c);
    by_rows(&mut out.data, w * c, |y, row| {
        let taps: Vec<usize> = (0..ky.len() as i64).map(|k| border(y as i64 + k - ry, h, how)).collect();
        for (index, value) in row.iter_mut().enumerate() {
            let mut sum = 0.0f32;
            for (tap, weight) in taps.iter().zip(ky) {
                sum += across.data[tap * w * c + index] * weight;
            }
            *value = sum;
        }
    });
    out
}

/// `getGaussianKernel(n, sigma, CV_32F)` with the size GaussianBlur picks for a float picture.
pub fn gaussian_kernel(sigma: f64) -> Vec<f32> {
    let n = (round(sigma * 4.0 * 2.0 + 1.0) | 1).max(1) as usize;
    let half = n / 2;
    let scale = -0.5 / (sigma * sigma);
    let values: Vec<f64> = (0..half).map(|i| {
        let x = i as f64 - half as f64;
        (x * x * scale).exp()
    }).collect();
    let sum = values.iter().sum::<f64>() * 2.0 + 1.0;
    let mul = 1.0 / sum;
    let mut kernel = vec![0.0f32; n];
    for (i, value) in values.iter().enumerate() {
        kernel[i] = (value * mul) as f32;
        kernel[n - 1 - i] = (value * mul) as f32;
    }
    kernel[half] = mul as f32;
    kernel
}

/// `cv2.GaussianBlur(m, (0, 0), sigma, sigma, borderType=BORDER_REFLECT)`.
pub fn gaussian(m: &Mat, sigma: f64) -> Mat {
    let kernel = gaussian_kernel(sigma);
    if kernel.len() == 1 {
        return m.clone();
    }
    separable(m, &kernel, &kernel, Border::Reflect)
}

/// `cv2.Sobel(plane, CV_32F, 1, 0, ksize=3)` and `(0, 1)`: (across, down).
pub fn sobel(plane: &Mat) -> (Mat, Mat) {
    let derive = [-1.0f32, 0.0, 1.0];
    let smooth = [1.0f32, 2.0, 1.0];
    (separable(plane, &derive, &smooth, Border::Reflect101), separable(plane, &smooth, &derive, Border::Reflect101))
}

/// `cv2.erode(plane, np.ones((7, 7)))`: the smallest value of the 7 × 7 around each pixel,
/// what lies outside the picture not counted.
pub fn erode7(plane: &Mat) -> Mat {
    let (w, h) = (plane.w, plane.h);
    let mut across = Mat::new(w, h, 1);
    for y in 0..h {
        for x in 0..w {
            let (low, high) = (x.saturating_sub(3), (x + 3).min(w - 1));
            across.data[y * w + x] = plane.data[y * w + low..=y * w + high].iter().copied().fold(f32::INFINITY, f32::min);
        }
    }
    let mut out = Mat::new(w, h, 1);
    for y in 0..h {
        let (low, high) = (y.saturating_sub(3), (y + 3).min(h - 1));
        for x in 0..w {
            out.data[y * w + x] = (low..=high).map(|row| across.data[row * w + x]).fold(f32::INFINITY, f32::min);
        }
    }
    out
}

// ------------------------------------------------------------ resizing

fn scales(source: usize, size: usize) -> (f64, f64) {
    let inv = size as f64 / source as f64;
    (inv, 1.0 / inv)
}

/// `computeResizeAreaTab`: (target, source, weight) for one side.
fn area_tab(source: usize, size: usize, scale: f64) -> Vec<(usize, usize, f32)> {
    let mut tab = Vec::new();
    for dx in 0..size {
        let fsx1 = dx as f64 * scale;
        let fsx2 = fsx1 + scale;
        let cell = scale.min(source as f64 - fsx1);
        let mut sx1 = fsx1.ceil() as i64;
        let mut sx2 = fsx2.floor() as i64;
        sx2 = sx2.min(source as i64 - 1);
        sx1 = sx1.min(sx2);
        if sx1 as f64 - fsx1 > 1e-3 {
            tab.push((dx, (sx1 - 1) as usize, ((sx1 as f64 - fsx1) / cell) as f32));
        }
        for sx in sx1..sx2 {
            tab.push((dx, sx as usize, (1.0 / cell) as f32));
        }
        if fsx2 - sx2 as f64 > 1e-3 {
            tab.push((dx, sx2 as usize, ((fsx2 - sx2 as f64).min(1.0).min(cell) / cell) as f32));
        }
    }
    tab
}

/// `cv2.resize(m, (w, h), interpolation=INTER_AREA)` to a size no larger on either side.
pub fn resize_area(m: &Mat, w: usize, h: usize) -> Mat {
    if (w, h) == (m.w, m.h) {
        return m.clone();
    }
    let c = m.c;
    let ((_, scale_x), (_, scale_y)) = (scales(m.w, w), scales(m.h, h));
    let (iscale_x, iscale_y) = (round(scale_x), round(scale_y));
    let mut out = Mat::new(w, h, c);
    if (scale_x - iscale_x as f64).abs() < f64::EPSILON && (scale_y - iscale_y as f64).abs() < f64::EPSILON {
        let (sx, sy) = (iscale_x as usize, iscale_y as usize);
        let scale = 1.0f32 / (sx * sy) as f32;
        by_rows(&mut out.data, w * c, |dy, row| {
            for dx in 0..w {
                for k in 0..c {
                    let mut sum = 0.0f32;
                    for y in 0..sy {
                        for x in 0..sx {
                            sum += m.data[((dy * sy + y) * m.w + dx * sx + x) * c + k];
                        }
                    }
                    row[dx * c + k] = sum * scale;
                }
            }
        });
        return out;
    }
    let xtab = area_tab(m.w, w, scale_x);
    let ytab = area_tab(m.h, h, scale_y);
    let mut starts = vec![0usize; h + 1];
    for (k, entry) in ytab.iter().enumerate() {
        if k == 0 || entry.0 != ytab[k - 1].0 {
            starts[entry.0] = k;
        }
    }
    starts[h] = ytab.len();
    by_rows(&mut out.data, w * c, |dy, row| {
        let mut buf = vec![0.0f32; w * c];
        let mut sum = vec![0.0f32; w * c];
        for (index, &(_, sy, beta)) in ytab[starts[dy]..starts[dy + 1]].iter().enumerate() {
            buf.fill(0.0);
            let source = &m.data[sy * m.w * c..(sy + 1) * m.w * c];
            for &(dx, sx, alpha) in &xtab {
                for k in 0..c {
                    buf[dx * c + k] += source[sx * c + k] * alpha;
                }
            }
            if index == 0 {
                for (s, b) in sum.iter_mut().zip(&buf) {
                    *s = b * beta;
                }
            } else {
                for (s, b) in sum.iter_mut().zip(&buf) {
                    *s += b * beta;
                }
            }
        }
        row.copy_from_slice(&sum);
    });
    out
}

/// `interpolateCubic`, A = -0.75.
fn cubic_weights(x: f32) -> [f32; 4] {
    const A: f32 = -0.75;
    let c0 = ((A * (x + 1.0) - 5.0 * A) * (x + 1.0) + 8.0 * A) * (x + 1.0) - 4.0 * A;
    let c1 = ((A + 2.0) * x - (A + 3.0)) * x * x + 1.0;
    let c2 = ((A + 2.0) * (1.0 - x) - (A + 3.0)) * (1.0 - x) * (1.0 - x) + 1.0;
    [c0, c1, c2, 1.0 - c0 - c1 - c2]
}

/// Where each target pixel of one side reads: (first source index, weights) for linear
/// (2 taps) or cubic (4 taps, the first at index − 1), as `resizeGeneric_` sets them up.
fn taps(source: usize, size: usize, scale: f64, cubic: bool, columns: bool) -> Vec<(i64, Vec<f32>)> {
    (0..size).map(|d| {
        let mut f = ((d as f64 + 0.5) * scale - 0.5) as f32;
        let mut s = f.floor() as i64;
        f -= s as f32;
        if columns && !cubic {
            if s < 0 {
                f = 0.0;
                s = 0;
            }
            if s >= source as i64 - 1 {
                f = 0.0;
                s = source as i64 - 1;
            }
        }
        if cubic { (s - 1, cubic_weights(f).to_vec()) } else { (s, vec![1.0 - f, f]) }
    }).collect()
}

fn resize_taps(m: &Mat, w: usize, h: usize, cubic: bool) -> Mat {
    let c = m.c;
    let ((_, scale_x), (_, scale_y)) = (scales(m.w, w), scales(m.h, h));
    let xs = taps(m.w, w, scale_x, cubic, true);
    let ys = taps(m.h, h, scale_y, cubic, false);
    let mut across = Mat::new(w, m.h, c);
    by_rows(&mut across.data, w * c, |y, row| {
        let source = &m.data[y * m.w * c..(y + 1) * m.w * c];
        for (dx, (first, weights)) in xs.iter().enumerate() {
            for k in 0..c {
                let mut sum = 0.0f32;
                for (j, weight) in weights.iter().enumerate() {
                    let at = (first + j as i64).clamp(0, m.w as i64 - 1) as usize;
                    sum += source[at * c + k] * weight;
                }
                row[dx * c + k] = sum;
            }
        }
    });
    let mut out = Mat::new(w, h, c);
    by_rows(&mut out.data, w * c, |dy, row| {
        let (first, weights) = &ys[dy];
        let rows: Vec<usize> = (0..weights.len() as i64).map(|j| (first + j).clamp(0, m.h as i64 - 1) as usize).collect();
        for (index, value) in row.iter_mut().enumerate() {
            let mut sum = 0.0f32;
            for (source, weight) in rows.iter().zip(weights) {
                sum += across.data[source * w * c + index] * weight;
            }
            *value = sum;
        }
    });
    out
}

/// `cv2.resize(m, (w, h), interpolation=INTER_LINEAR)`.
pub fn resize_linear(m: &Mat, w: usize, h: usize) -> Mat {
    if (w, h) == (m.w, m.h) {
        return m.clone();
    }
    let ((_, scale_x), (_, scale_y)) = (scales(m.w, w), scales(m.h, h));
    // Halving both sides exactly is done as INTER_AREA, as OpenCV does.
    if (scale_x - 2.0).abs() < f64::EPSILON && (scale_y - 2.0).abs() < f64::EPSILON {
        return resize_area(m, w, h);
    }
    resize_taps(m, w, h, false)
}

/// `cv2.resize(m, (w, h), interpolation=INTER_CUBIC)`.
pub fn resize_cubic(m: &Mat, w: usize, h: usize) -> Mat {
    if (w, h) == (m.w, m.h) {
        return m.clone();
    }
    resize_taps(m, w, h, true)
}

// ------------------------------------------------------------ colour

/// `COLOR_RGB2HSV` of one float pixel: hue in degrees, 0..360.
pub fn rgb_to_hsv(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let v = r.max(g).max(b);
    let low = r.min(g).min(b);
    let diff = v - low;
    let s = diff / (v.abs() + f32::EPSILON);
    let step = (60.0 / (diff as f64 + f32::EPSILON as f64)) as f32;
    let mut h = if v == r {
        (g - b) * step
    } else if v == g {
        (b - r) * step + 120.0
    } else {
        (r - g) * step + 240.0
    };
    if h < 0.0 {
        h += 360.0;
    }
    (h, s, v)
}

/// `COLOR_HSV2RGB` of one float pixel, hue in degrees.
pub fn hsv_to_rgb(h: f32, s: f32, v: f32) -> (f32, f32, f32) {
    if s == 0.0 {
        return (v, v, v);
    }
    let h = h * (6.0 / 360.0);
    let sector = h.floor();
    let h = h - sector;
    let sector = (sector as i64).rem_euclid(6) as usize;
    let tab = [v, v * (1.0 - s), v * (1.0 - s * h), v * (1.0 - s * (1.0 - h))];
    // (b, g, r) of each sector, as OpenCV lists them.
    const SECTORS: [[usize; 3]; 6] = [[1, 3, 0], [1, 0, 2], [3, 0, 1], [0, 2, 1], [0, 1, 3], [2, 1, 0]];
    let [b, g, r] = SECTORS[sector];
    (tab[r], tab[g], tab[b])
}

const SRGB_TO_XYZ: [u64; 9] = [
    0x3fda65a14488c60d, 0x3fd6e297396d0918, 0x3fc71819d2391d58,
    0x3fcb38cda6e75ff6, 0x3fe6e297396d0918, 0x3fb279aae6c8f755,
    0x3f93cc4ac6cdaf4b, 0x3fbe836eb4e98138, 0x3fee68427418d691,
];
const XYZ_TO_SRGB: [u64; 9] = [
    0x4009ec804102ff8f, 0xbff8982a9930be0e, 0xbfdfe7ff583a53b9,
    0xbfef042528ae74f3, 0x3ffe040f23897204, 0x3fa546d3f9e7b80b,
    0x3fac7de5082cf52c, 0xbfca1e14bdfd2631, 0x3ff0eabef06b3786,
];
const WHITE: [u64; 3] = [0x3fee6a22b3892ee8, 0x3ff0000000000000, 0x3ff16b8950763a19];

fn matrix(raw: &[u64; 9]) -> [f64; 9] {
    raw.map(f64::from_bits)
}

fn to_linear(value: f64) -> f64 {
    if value <= 0.04045 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) }
}

fn to_gamma(value: f64) -> f64 {
    if value <= 0.0031308 { value * 12.92 } else { 1.055 * value.powf(1.0 / 2.4) - 0.055 }
}

/// `COLOR_RGB2Lab` of one float sRGB pixel, 0..1: L 0..100.
pub fn rgb_to_lab(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let m = matrix(&SRGB_TO_XYZ);
    let white = WHITE.map(f64::from_bits);
    let (r, g, b) = (to_linear(r as f64), to_linear(g as f64), to_linear(b as f64));
    let x = (m[0] * r + m[1] * g + m[2] * b) / white[0];
    let y = m[3] * r + m[4] * g + m[5] * b;
    let z = (m[6] * r + m[7] * g + m[8] * b) / white[2];
    let f = |t: f64| if t > 0.008856 { t.cbrt() } else { 7.787 * t + 16.0 / 116.0 };
    let (fx, fy, fz) = (f(x), f(y), f(z));
    let l = if y > 0.008856 { 116.0 * fy - 16.0 } else { 903.3 * y };
    (l as f32, (500.0 * (fx - fy)) as f32, (200.0 * (fy - fz)) as f32)
}

/// `COLOR_Lab2RGB` of one float pixel: sRGB 0..1, clipped.
pub fn lab_to_rgb(l: f32, a: f32, b: f32) -> (f32, f32, f32) {
    let m = matrix(&XYZ_TO_SRGB);
    let white = WHITE.map(f64::from_bits);
    let (l, a, b) = (l as f64, a as f64, b as f64);
    let (y, fy) = if l <= 8.0 {
        let y = l / 903.3;
        (y, 7.787 * y + 16.0 / 116.0)
    } else {
        let fy = (l + 16.0) / 116.0;
        (fy * fy * fy, fy)
    };
    let back = |f: f64| if f <= 6.0 / 29.0 { (f - 16.0 / 116.0) / 7.787 } else { f * f * f };
    let x = back(a / 500.0 + fy) * white[0];
    let z = back(fy - b / 200.0) * white[2];
    let channel = |row: usize| to_gamma((m[row] * x + m[row + 1] * y + m[row + 2] * z).clamp(0.0, 1.0)) as f32;
    (channel(0), channel(3), channel(6))
}

/// `COLOR_RGB2YCrCb` of one float pixel.
pub fn rgb_to_ycrcb(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let y = r * 0.299 + g * 0.587 + b * 0.114;
    (y, (r - y) * 0.713 + 0.5, (b - y) * 0.564 + 0.5)
}

/// `COLOR_YCrCb2RGB` of one float pixel.
pub fn ycrcb_to_rgb(y: f32, cr: f32, cb: f32) -> (f32, f32, f32) {
    let (cr, cb) = (cr - 0.5, cb - 0.5);
    (y + cr * 1.403, y + cb * -0.344 + cr * -0.714, y + cb * 1.773)
}

// ------------------------------------------------------------ the bilateral filter

/// `cv2.bilateralFilter(m, 0, sigma_color, sigma_space)` of a 1- or 3-channel float picture.
pub fn bilateral(m: &Mat, sigma_color: f64, sigma_space: f64) -> Mat {
    let c = m.c;
    let sigma_color = if sigma_color <= 0.0 { 1.0 } else { sigma_color };
    let sigma_space = if sigma_space <= 0.0 { 1.0 } else { sigma_space };
    let colour_coeff = -0.5 / (sigma_color * sigma_color);
    let space_coeff = -0.5 / (sigma_space * sigma_space);
    let radius = round(sigma_space * 1.5).max(1);
    let (low, high) = m.data.iter().fold((f32::INFINITY, f32::NEG_INFINITY), |(lo, hi), v| (lo.min(*v), hi.max(*v)));
    if ((low as f64) - (high as f64)).abs() < f32::EPSILON as f64 {
        return m.clone();
    }
    let bins = (1usize << 12) * c;
    let len = (high as f64 - low as f64) as f32 * c as f32;
    let scale_index = bins as f32 / len;
    let mut table = vec![0.0f32; bins + 2];
    let mut last = 1.0f32;
    for (i, slot) in table.iter_mut().enumerate() {
        if last > 0.0 {
            let value = (i as f32 / scale_index) as f64;
            *slot = (value * value * colour_coeff).exp() as f32;
            last = *slot;
        }
    }
    let mut offsets = Vec::new();
    for i in -radius..=radius {
        for j in -radius..=radius {
            let r = ((i * i + j * j) as f64).sqrt();
            if r > radius as f64 || (i == 0 && j == 0) {
                continue;
            }
            offsets.push((i, j, (r * r * space_coeff).exp() as f32));
        }
    }
    let (w, h) = (m.w as i64, m.h as i64);
    let at = |x: i64, y: i64, k: usize| m.data[(border(y, m.h, Border::Reflect101) * m.w + border(x, m.w, Border::Reflect101)) * c + k];
    let weight = |alpha: f32| {
        let idx = alpha.floor();
        let alpha = alpha - idx;
        let idx = idx as usize;
        table[idx] + alpha * (table[idx + 1] - table[idx])
    };
    let mut out = Mat::new(m.w, m.h, c);
    by_rows(&mut out.data, m.w * c, |y, row| {
        let y = y as i64;
        for x in 0..w {
            let centre: Vec<f32> = (0..c).map(|k| m.data[((y * w + x) as usize) * c + k]).collect();
            let mut sums = [0.0f32; 3];
            let mut wsum = 0.0f32;
            for &(i, j, space) in &offsets {
                let (sx, sy) = (x + j, y + i);
                let inside = sx >= 0 && sx < w && sy >= 0 && sy < h;
                let read = |k: usize| if inside { m.data[((sy * w + sx) as usize) * c + k] } else { at(sx, sy, k) };
                let mut distance = 0.0f32;
                let mut values = [0.0f32; 3];
                for k in 0..c {
                    values[k] = read(k);
                    distance += (values[k] - centre[k]).abs();
                }
                let w = space * weight(distance * scale_index);
                wsum += w;
                for k in 0..c {
                    sums[k] += values[k] * w;
                }
            }
            if c == 1 {
                row[x as usize] = (sums[0] + centre[0]) / (wsum + 1.0);
            } else {
                let scale = 1.0 / (wsum + 1.0);
                for k in 0..c {
                    row[x as usize * c + k] = (sums[k] + centre[k]) * scale;
                }
            }
        }
    });
    out
}

// ------------------------------------------------------------ warping and remapping

const TAB: i64 = 32;

/// Bilinear read at a position in 1/32 of a pixel, as remap's tables give it.
fn read_32(m: &Mat, x32: i64, y32: i64, how: Border, k: usize) -> f32 {
    let (sx, sy) = (x32 >> 5, y32 >> 5);
    let (fx, fy) = ((x32 & 31) as f32 / TAB as f32, (y32 & 31) as f32 / TAB as f32);
    let (wx, wy) = ([1.0 - fx, fx], [1.0 - fy, fy]);
    let pixel = |dx: i64, dy: i64| m.data[(border(sy + dy, m.h, how) * m.w + border(sx + dx, m.w, how)) * m.c + k];
    pixel(0, 0) * (wy[0] * wx[0]) + pixel(1, 0) * (wy[0] * wx[1]) + pixel(0, 1) * (wy[1] * wx[0]) + pixel(1, 1) * (wy[1] * wx[1])
}

/// `cv2.warpAffine(plane, [[s, 0, tx], [0, s, ty]], size, INTER_LINEAR, BORDER_REFLECT)` for
/// a matrix given in float32, read through its inverse at OpenCV's 1/1024 then 1/32 steps.
pub fn warp_scale(plane: &Mat, s: f32, tx: f32, ty: f32) -> Mat {
    let (s, tx, ty) = (s as f64, tx as f64, ty as f64);
    // invertAffineTransform: D = 1 / (s * s), A11 = A22 = s * D, b = -A * t.
    let d = 1.0 / (s * s);
    let inverse = s * d;
    let (m0, m2, m4, m5) = (inverse, -inverse * tx - -0.0 * ty, inverse, -(-0.0) * tx - inverse * ty);
    const AB: f64 = 1024.0;
    let delta = 1024 / TAB / 2;
    let across: Vec<i64> = (0..plane.w).map(|x| round(m0 * x as f64 * AB)).collect();
    let mut out = Mat::new(plane.w, plane.h, 1);
    by_rows(&mut out.data, plane.w, |y, row| {
        let x0 = round(m2 * AB) + delta;
        let y0 = round((m4 * y as f64 + m5) * AB) + delta;
        for (x, value) in row.iter_mut().enumerate() {
            let fx = (x0 + across[x]) >> 5;
            let fy = y0 >> 5;
            *value = read_32(plane, fx, fy, Border::Reflect, 0);
        }
    });
    out
}

/// `cv2.remap(texture, map_x, map_y, INTER_LINEAR, borderMode=BORDER_REPLICATE)` at one
/// position: each channel of the texture.
pub fn remap_at(texture: &Mat, x: f32, y: f32, k: usize) -> f32 {
    let x32 = (x * TAB as f32).round_ties_even() as i64;
    let y32 = (y * TAB as f32).round_ties_even() as i64;
    read_32(texture, x32, y32, Border::Replicate, k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn borders_read_as_opencv() {
        let read = |how| (-3..8).map(|p| border(p, 5, how)).collect::<Vec<_>>();
        assert_eq!(read(Border::Reflect), [2, 1, 0, 0, 1, 2, 3, 4, 4, 3, 2]);
        assert_eq!(read(Border::Reflect101), [3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1]);
        assert_eq!(read(Border::Replicate), [0, 0, 0, 0, 1, 2, 3, 4, 4, 4, 4]);
        assert_eq!(border(-4, 1, Border::Reflect101), 0);
        assert_eq!(border(9, 2, Border::Reflect), 1);
    }

    #[test]
    fn gaussian_kernel_sums_to_one_and_has_opencv_size() {
        for (sigma, size) in [(0.3, 3), (1.0, 9), (1.5, 13), (6.0, 49), (0.06, 1)] {
            let kernel = gaussian_kernel(sigma);
            assert_eq!(kernel.len(), size, "{sigma}");
            assert!((kernel.iter().map(|v| *v as f64).sum::<f64>() - 1.0).abs() < 1e-6);
        }
    }

    #[test]
    fn area_averages_cells() {
        let m = Mat { w: 4, h: 2, c: 1, data: vec![0.0, 2.0, 4.0, 6.0, 2.0, 4.0, 6.0, 8.0] };
        assert_eq!(resize_area(&m, 2, 1).data, [2.0, 6.0]);
        let three = resize_area(&Mat { w: 3, h: 1, c: 1, data: vec![0.0, 3.0, 6.0] }, 2, 1);
        assert_eq!(three.data, [1.0, 5.0]);
    }

    #[test]
    fn hsv_round_trip() {
        for (r, g, b) in [(1.0f32, 0.0, 0.0), (0.2, 0.7, 0.4), (0.5, 0.5, 0.5), (0.1, 0.2, 0.9)] {
            let (h, s, v) = rgb_to_hsv(r, g, b);
            let (r2, g2, b2) = hsv_to_rgb(h, s, v);
            assert!((r - r2).abs() < 1e-5 && (g - g2).abs() < 1e-5 && (b - b2).abs() < 1e-5, "{r} {g} {b}");
        }
        assert_eq!(rgb_to_hsv(0.0, 1.0, 0.0).0, 120.0);
    }

    #[test]
    fn lab_of_white_and_black() {
        let (l, a, b) = rgb_to_lab(1.0, 1.0, 1.0);
        assert!((l - 100.0).abs() < 1e-3 && a.abs() < 1e-3 && b.abs() < 1e-3, "{l} {a} {b}");
        assert_eq!(rgb_to_lab(0.0, 0.0, 0.0), (0.0, 0.0, 0.0));
        let (r, g, b) = lab_to_rgb(53.24, 80.09, 67.2);
        assert!(r > 0.99 && g < 0.01 && b < 0.01, "{r} {g} {b}");
    }

    #[test]
    fn warp_by_one_is_the_picture() {
        let plane = Mat { w: 3, h: 2, c: 1, data: vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0] };
        assert_eq!(warp_scale(&plane, 1.0, 0.0, 0.0).data, plane.data);
    }
}
