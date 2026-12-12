//! A LUT's table as Adjust applies it (nyxdiffusion/luts.py: `prepare`, `apply_lut`), and the
//! .npy file it is kept in (numpy's format 1.0, float32, C order).
//!
//! A 3D table smaller than WORKING points a side is first resampled to it by its own trilinear
//! interpolation; applying reads it as OpenCV's remap does, at 1/32 of a cell.

use crate::cv::{remap_at, Mat};

const WORKING: usize = 65;
const MAX_1D_WORKING: usize = 4096;

/// `np.save` of a float32 array of that shape.
pub fn npy(shape: &[usize], values: &[f32]) -> Vec<u8> {
    let dims: Vec<String> = shape.iter().map(usize::to_string).collect();
    let shape_text = if dims.len() == 1 { format!("({},)", dims[0]) } else { format!("({})", dims.join(", ")) };
    let mut header = format!("{{'descr': '<f4', 'fortran_order': False, 'shape': {shape_text}, }}");
    header.push_str(&" ".repeat(21usize.saturating_sub(dims.first().map_or(0, String::len))));
    let used = 10 + header.len() + 1;
    let pad = 64 - used % 64;
    header.push_str(&" ".repeat(pad));
    header.push('\n');
    let mut out = b"\x93NUMPY\x01\x00".to_vec();
    out.extend_from_slice(&(header.len() as u16).to_le_bytes());
    out.extend_from_slice(header.as_bytes());
    for value in values {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

/// A float32, C-ordered .npy file: (shape, values); None for any other.
pub fn read_npy(data: &[u8]) -> Option<(Vec<usize>, Vec<f32>)> {
    if data.len() < 10 || &data[..6] != b"\x93NUMPY" {
        return None;
    }
    let (length, start) = match data[6] {
        1 => (u16::from_le_bytes([data[8], data[9]]) as usize, 10),
        2 | 3 => (u32::from_le_bytes(data.get(8..12)?.try_into().ok()?) as usize, 12),
        _ => return None,
    };
    let header = std::str::from_utf8(data.get(start..start + length)?).ok()?;
    let compact: String = header.chars().filter(|c| !c.is_whitespace()).collect();
    if !compact.contains("'descr':'<f4'") || !compact.contains("'fortran_order':False") {
        return None;
    }
    let shape_at = compact.find("'shape':(")? + "'shape':(".len();
    let shape_end = shape_at + compact[shape_at..].find(')')?;
    let shape: Vec<usize> = compact[shape_at..shape_end].split(',').filter(|part| !part.is_empty()).map(|part| part.parse().ok()).collect::<Option<_>>()?;
    let count: usize = shape.iter().product();
    let body = data.get(start + length..)?;
    if body.len() != count * 4 {
        return None;
    }
    Some((shape, body.as_chunks::<4>().0.iter().map(|bytes| f32::from_le_bytes(*bytes)).collect()))
}

/// What applying a LUT needs, made once per LUT.
pub struct Prepared {
    three: bool,
    n: usize,
    /// 3D: the table as a picture n × n² (rows green, columns blue · n + red); 1D: one 1 × n
    /// plane a colour.
    textures: Vec<Mat>,
    low: [f32; 3],
    span: [f32; 3],
}

/// `np.linspace(0, 1, n, dtype=float32)`.
fn grid(n: usize) -> Vec<f32> {
    let step = 1.0 / (n - 1) as f64;
    (0..n).map(|i| if i == n - 1 { 1.0 } else { (i as f64 * step) as f32 }).collect()
}

/// `_trilinear`: the table (n³ rows of rgb, red fastest) read at a point, each 0..1.
fn trilinear(table: &[f32], n: usize, point: [f32; 3]) -> [f32; 3] {
    let mut index = [0usize; 3];
    let mut fraction = [0f32; 3];
    for k in 0..3 {
        let x = point[k].clamp(0.0, 1.0) * (n - 1) as f32;
        index[k] = (x as usize).min(n - 2);
        fraction[k] = (x as f64 - index[k] as f64) as f32;
    }
    let base = index[2] * n * n + index[1] * n + index[0];
    let [fr, fg, fb] = fraction;
    let mut out = [0f32; 3];
    for (k, slot) in out.iter_mut().enumerate() {
        let at = |db: usize, dg: usize, dr: usize| table[(base + db * n * n + dg * n + dr) * 3 + k];
        let c00 = at(0, 0, 0) * (1.0 - fr) + at(0, 0, 1) * fr;
        let c01 = at(0, 1, 0) * (1.0 - fr) + at(0, 1, 1) * fr;
        let c10 = at(1, 0, 0) * (1.0 - fr) + at(1, 0, 1) * fr;
        let c11 = at(1, 1, 0) * (1.0 - fr) + at(1, 1, 1) * fr;
        *slot = (c00 * (1.0 - fg) + c01 * fg) * (1.0 - fb) + (c10 * (1.0 - fg) + c11 * fg) * fb;
    }
    out
}

/// `np.interp` of evenly spaced points.
fn interp(new: f64, old: &[f64], values: &[f32]) -> f64 {
    let at = old.partition_point(|x| *x <= new).clamp(1, old.len() - 1);
    let (x0, x1) = (old[at - 1], old[at]);
    let (y0, y1) = (values[at - 1] as f64, values[at] as f64);
    if new >= old[old.len() - 1] {
        return values[values.len() - 1] as f64;
    }
    let slope = (y1 - y0) / (x1 - x0);
    slope * (new - x0) + y0
}

/// `luts.prepare`.
pub fn prepare(three: bool, size: usize, table: &[f32], domain: [[f64; 3]; 2]) -> Prepared {
    let low = domain[0].map(|v| v as f32);
    let high = domain[1].map(|v| v as f32);
    let span = [high[0] - low[0], high[1] - low[1], high[2] - low[2]];
    if three {
        let (n, table) = if size < WORKING {
            let points = grid(WORKING);
            let mut resampled = Vec::with_capacity(WORKING * WORKING * WORKING * 3);
            for blue in &points {
                for green in &points {
                    for red in &points {
                        resampled.extend(trilinear(table, size, [*red, *green, *blue]));
                    }
                }
            }
            (WORKING, resampled)
        } else {
            (size, table.to_vec())
        };
        let mut texture = Mat::new(n * n, n, 3);
        for b in 0..n {
            for g in 0..n {
                for r in 0..n {
                    let from = ((b * n + g) * n + r) * 3;
                    let to = (g * n * n + b * n + r) * 3;
                    texture.data[to..to + 3].copy_from_slice(&table[from..from + 3]);
                }
            }
        }
        return Prepared { three, n, textures: vec![texture], low, span };
    }
    let (n, columns): (usize, Vec<Vec<f32>>) = if size > MAX_1D_WORKING {
        let old: Vec<f64> = (0..size).map(|i| linspace(i, size)).collect();
        let columns = (0..3).map(|c| {
            let values: Vec<f32> = (0..size).map(|i| table[i * 3 + c]).collect();
            (0..MAX_1D_WORKING).map(|i| interp(linspace(i, MAX_1D_WORKING), &old, &values) as f32).collect()
        }).collect();
        (MAX_1D_WORKING, columns)
    } else {
        (size, (0..3).map(|c| (0..size).map(|i| table[i * 3 + c]).collect()).collect())
    };
    let textures = columns.into_iter().map(|data| Mat { w: n, h: 1, c: 1, data }).collect();
    Prepared { three, n, textures, low, span }
}

/// `np.linspace(0.0, 1.0, n)[i]` in double.
fn linspace(i: usize, n: usize) -> f64 {
    if i == n - 1 { 1.0 } else { i as f64 * (1.0 / (n - 1) as f64) }
}

/// `luts.apply_lut`: a float RGB picture through the LUT, mixed with itself by strength (0..1).
pub fn apply(image: &Mat, prepared: &Prepared, strength: f32) -> Mat {
    let n = prepared.n;
    let mut out = Mat::new(image.w, image.h, 3);
    crate::cv::by_rows(&mut out.data, image.w * 3, |y, row| {
        for x in 0..image.w {
            let at = (y * image.w + x) * 3;
            let mut point = [0f32; 3];
            for k in 0..3 {
                point[k] = ((image.data[at + k] - prepared.low[k]) / prepared.span[k]).clamp(0.0, 1.0) * (n - 1) as f32;
            }
            for k in 0..3 {
                let value = if prepared.three {
                    let texture = &prepared.textures[0];
                    let blue = point[2];
                    let b0 = (blue as i64).min(n as i64 - 2);
                    let fb = blue as f64 - b0 as f64;
                    let map_x = (b0 as f64 * n as f64 + point[0] as f64) as f32;
                    let lo = remap_at(texture, map_x, point[1], k) as f64;
                    let hi = remap_at(texture, map_x + n as f32, point[1], k) as f64;
                    let through = lo + (hi - lo) * fb;
                    if strength >= 1.0 { through } else { image.data[at + k] as f64 + (through - image.data[at + k] as f64) * strength as f64 }
                } else {
                    let through = remap_at(&prepared.textures[k], point[k], 0.0, 0) as f64;
                    if strength >= 1.0 { through } else { (image.data[at + k] + (through as f32 - image.data[at + k]) * strength) as f64 }
                };
                row[x * 3 + k] = value as f32;
            }
        }
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn npy_reads_back_and_has_numpy_header() {
        let file = npy(&[2, 2, 2, 3], &(0..24).map(|v| v as f32).collect::<Vec<_>>());
        assert_eq!((file.len() - 24 * 4) % 64, 0, "the header ends on 64 bytes");
        assert!(file.starts_with(b"\x93NUMPY\x01\x00"));
        let (shape, values) = read_npy(&file).expect("read");
        assert_eq!(shape, [2, 2, 2, 3]);
        assert_eq!(values[23], 23.0);
        assert!(read_npy(&file[..file.len() - 1]).is_none());
    }

    #[test]
    fn identity_lut_keeps_colours() {
        let n = 5;
        let mut table = Vec::new();
        for b in 0..n {
            for g in 0..n {
                for r in 0..n {
                    table.extend([r as f32 / 4.0, g as f32 / 4.0, b as f32 / 4.0]);
                }
            }
        }
        let prepared = prepare(true, n, &table, [[0.0; 3], [1.0; 3]]);
        let image = Mat { w: 2, h: 1, c: 3, data: vec![0.1, 0.5, 0.9, 1.0, 0.0, 0.33] };
        let out = apply(&image, &prepared, 1.0);
        for (a, b) in out.data.iter().zip(&image.data) {
            assert!((a - b).abs() < 1.0 / 64.0 / 64.0 + 1e-4, "{a} {b}");
        }
    }
}
