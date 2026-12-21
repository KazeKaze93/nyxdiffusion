//! Pixel art, a tool of Fix (ROADMAP 369): a picture made of large pixels and few colours, as
//! old games drew them. No model.
//!
//! - The picture is cut into square blocks of `block` pixels; each block becomes one pixel, the
//!   mean of its colours weighted by their alpha (a transparent pixel adds no colour). A block
//!   half or more transparent is transparent; the rest are opaque: pixel art has no soft edges.
//! - The colours are then cut down to a palette: the picture's own (`colours` of them, found by
//!   k-means over its colours counted in a 32×32×32 histogram, started from the most common and
//!   then each time the one farthest from those chosen), PICO-8's sixteen, the Game Boy's four
//!   greens, or `colours` greys. Each pixel takes the nearest colour of the palette; with the
//!   Game Boy's and the greys, which run from dark to light, the one of its brightness (the
//!   Game Boy's darkest for black, its lightest for white). With `dither` on, a 4×4 Bayer
//!   pattern is added first, so a gradient becomes a pattern of two.
//! - The result is the small picture, or with `large` each pixel drawn as a block again: the
//!   picture's size cut down to whole blocks.

use serde_json::{json, Value};

use crate::pictures::Pixels;

pub const MOST_BLOCK: u32 = 64;
pub const MOST_COLOURS: u32 = 64;
/// The fewest pixels the small picture may have on a side.
pub const LEAST_SIDE: u32 = 8;
const BLOCK: &str = "A block is from 1 to 64 pixels.";
const COLOURS: &str = "The colours are from 2 to 64.";
const PALETTE: &str = "Pixel art does not support that palette.";
const SWITCH: &str = "Dither and large must be on or off.";
pub const TOO_SMALL: &str = "Blocks that large leave too small a picture: take smaller blocks.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Palette {
    Own,
    Pico8,
    GameBoy,
    Grey,
}

impl Palette {
    fn name(self) -> &'static str {
        match self {
            Palette::Own => "own",
            Palette::Pico8 => "pico8",
            Palette::GameBoy => "gameboy",
            Palette::Grey => "grey",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pixel {
    pub block: u32,
    pub colours: u32,
    pub palette: Palette,
    pub dither: bool,
    pub large: bool,
}

impl Pixel {
    pub fn usual() -> Pixel {
        Pixel { block: 8, colours: 16, palette: Palette::Own, dither: false, large: true }
    }

    pub fn wire(&self) -> Value {
        json!({"block": self.block, "colours": self.colours, "palette": self.palette.name(), "dither": self.dither, "large": self.large})
    }
}

const PICO8: [[u8; 3]; 16] = [
    [0x00, 0x00, 0x00], [0x1d, 0x2b, 0x53], [0x7e, 0x25, 0x53], [0x00, 0x87, 0x51],
    [0xab, 0x52, 0x36], [0x5f, 0x57, 0x4f], [0xc2, 0xc3, 0xc7], [0xff, 0xf1, 0xe8],
    [0xff, 0x00, 0x4d], [0xff, 0xa3, 0x00], [0xff, 0xec, 0x27], [0x00, 0xe4, 0x36],
    [0x29, 0xad, 0xff], [0x83, 0x76, 0x9c], [0xff, 0x77, 0xa8], [0xff, 0xcc, 0xaa],
];
const GAMEBOY: [[u8; 3]; 4] = [[0x0f, 0x38, 0x0f], [0x30, 0x62, 0x30], [0x8b, 0xac, 0x0f], [0x9b, 0xbc, 0x0f]];
const BAYER: [[f64; 4]; 4] = [[0.0, 8.0, 2.0, 10.0], [12.0, 4.0, 14.0, 6.0], [3.0, 11.0, 1.0, 9.0], [15.0, 7.0, 13.0, 5.0]];

/// A whole number in a range, as the page sends it (a bool or a fraction is not one).
fn whole(value: &Value, least: u32, most: u32) -> Option<u32> {
    let number = value.as_f64().filter(|number| !value.is_boolean() && number.fract() == 0.0)?;
    (number >= f64::from(least) && number <= f64::from(most)).then_some(number as u32)
}

/// The settings as the page sends them: missing keys are their usual value.
pub fn clean(given: Option<&Value>) -> Result<Pixel, String> {
    let usual = Pixel::usual();
    let Some(given) = given else { return Ok(usual) };
    let Some(given) = given.as_object() else { return Err(BLOCK.into()) };
    let block = match given.get("block") {
        None => usual.block,
        Some(value) => whole(value, 1, MOST_BLOCK).ok_or(BLOCK)?,
    };
    let colours = match given.get("colours") {
        None => usual.colours,
        Some(value) => whole(value, 2, MOST_COLOURS).ok_or(COLOURS)?,
    };
    let palette = match given.get("palette") {
        None => usual.palette,
        Some(value) => match value.as_str() {
            Some("own") => Palette::Own,
            Some("pico8") => Palette::Pico8,
            Some("gameboy") => Palette::GameBoy,
            Some("grey") => Palette::Grey,
            _ => return Err(PALETTE.into()),
        },
    };
    let switch = |key: &str, usual: bool| match given.get(key) {
        None => Ok(usual),
        Some(value) => value.as_bool().ok_or_else(|| SWITCH.to_string()),
    };
    Ok(Pixel { block, colours, palette, dither: switch("dither", usual.dither)?, large: switch("large", usual.large)? })
}

/// The small picture's size: whole blocks only.
pub fn small_size(width: u32, height: u32, block: u32) -> (u32, u32) {
    (width / block.max(1), height / block.max(1))
}

/// Why the settings cannot be used on a picture of this size, or None.
pub fn refused(width: u32, height: u32, pixel: &Pixel) -> Option<&'static str> {
    let (small_width, small_height) = small_size(width, height, pixel.block);
    (small_width < LEAST_SIDE || small_height < LEAST_SIDE).then_some(TOO_SMALL)
}

/// Each block as one pixel: colours weighted by alpha, alpha opaque or clear. The picture's edge
/// past the last whole block is left out.
pub fn blocks(rgb: &Pixels, alpha: Option<&[u8]>, block: u32) -> (Pixels, Option<Vec<u8>>) {
    let (small_width, small_height) = small_size(rgb.width, rgb.height, block);
    let (block, width, channels) = (block as usize, rgb.width as usize, rgb.channels);
    let mut data = vec![0u8; small_width as usize * small_height as usize * 3];
    let mut clear = alpha.map(|_| vec![0u8; small_width as usize * small_height as usize]);
    for y in 0..small_height as usize {
        for x in 0..small_width as usize {
            let (mut sum, mut weight) = ([0.0f64; 3], 0.0f64);
            for row in y * block..(y + 1) * block {
                for column in x * block..(x + 1) * block {
                    let index = row * width + column;
                    let seen = alpha.map_or(1.0, |alpha| f64::from(alpha[index]) / 255.0);
                    for (c, total) in sum.iter_mut().enumerate() {
                        *total += f64::from(rgb.data[index * channels + c.min(channels - 1)]) * seen;
                    }
                    weight += seen;
                }
            }
            let at = y * small_width as usize + x;
            if weight > 0.0 {
                for c in 0..3 {
                    data[at * 3 + c] = (sum[c] / weight).round().clamp(0.0, 255.0) as u8;
                }
            }
            if let Some(clear) = clear.as_mut() {
                clear[at] = if weight * 2.0 >= (block * block) as f64 { 255 } else { 0 };
            }
        }
    }
    (Pixels::new(small_width, small_height, 3, data), clear)
}

fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    // Weighted as the eye weighs them, roughly ("redmean" without the mean).
    2.0 * (a[0] - b[0]).powi(2) + 4.0 * (a[1] - b[1]).powi(2) + 3.0 * (a[2] - b[2]).powi(2)
}

/// The picture's own palette of `count` colours: k-means over a histogram of its opaque pixels.
pub fn own_palette(small: &Pixels, alpha: Option<&[u8]>, count: u32) -> Vec<[u8; 3]> {
    // Each bin holds the count and the sum of its colours, so a bin's colour is its true mean.
    let mut bins: std::collections::HashMap<u32, (f64, [f64; 3])> = std::collections::HashMap::new();
    for index in 0..(small.width * small.height) as usize {
        if alpha.is_some_and(|alpha| alpha[index] == 0) {
            continue;
        }
        let colour = [small.data[index * 3], small.data[index * 3 + 1], small.data[index * 3 + 2]];
        let key = (u32::from(colour[0] >> 3) << 10) | (u32::from(colour[1] >> 3) << 5) | u32::from(colour[2] >> 3);
        let entry = bins.entry(key).or_insert((0.0, [0.0; 3]));
        entry.0 += 1.0;
        for c in 0..3 {
            entry.1[c] += f64::from(colour[c]);
        }
    }
    let mut points: Vec<(u32, f64, [f64; 3])> = bins.into_iter().map(|(key, (n, sum))| (key, n, [sum[0] / n, sum[1] / n, sum[2] / n])).collect();
    if points.is_empty() {
        return vec![[0, 0, 0]];
    }
    // The same order every time: most common first, then by bin.
    points.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    let count = (count as usize).min(points.len());
    let mut centres = vec![points[0].2];
    let mut nearest: Vec<f64> = points.iter().map(|point| distance(point.2, centres[0])).collect();
    while centres.len() < count {
        let (far, _) = nearest.iter().enumerate().fold((0, -1.0), |best, (index, value)| if *value > best.1 { (index, *value) } else { best });
        let chosen = points[far].2;
        centres.push(chosen);
        for (index, point) in points.iter().enumerate() {
            nearest[index] = nearest[index].min(distance(point.2, chosen));
        }
    }
    for _ in 0..12 {
        let mut sums = vec![(0.0f64, [0.0f64; 3]); centres.len()];
        for point in &points {
            let closest = closest(&centres, point.2);
            sums[closest].0 += point.1;
            for c in 0..3 {
                sums[closest].1[c] += point.2[c] * point.1;
            }
        }
        let mut moved = false;
        for (centre, (n, sum)) in centres.iter_mut().zip(sums) {
            if n > 0.0 {
                let next = [sum[0] / n, sum[1] / n, sum[2] / n];
                moved |= distance(next, *centre) > 0.01;
                *centre = next;
            }
        }
        if !moved {
            break;
        }
    }
    centres.iter().map(|centre| [centre[0].round() as u8, centre[1].round() as u8, centre[2].round() as u8]).collect()
}

fn closest(palette: &[[f64; 3]], colour: [f64; 3]) -> usize {
    let mut best = (0, f64::MAX);
    for (index, entry) in palette.iter().enumerate() {
        let far = distance(*entry, colour);
        if far < best.1 {
            best = (index, far);
        }
    }
    best.0
}

/// The palette the settings ask for.
pub fn palette_for(small: &Pixels, alpha: Option<&[u8]>, pixel: &Pixel) -> Vec<[u8; 3]> {
    match pixel.palette {
        Palette::Own => own_palette(small, alpha, pixel.colours),
        Palette::Pico8 => PICO8.to_vec(),
        Palette::GameBoy => GAMEBOY.to_vec(),
        Palette::Grey => (0..pixel.colours).map(|step| {
            let grey = (f64::from(step) * 255.0 / f64::from(pixel.colours - 1)).round() as u8;
            [grey, grey, grey]
        }).collect(),
    }
}

/// Each pixel as the nearest colour of the palette, with the Bayer pattern first when dithering.
/// `by_light`: the palette runs from dark to light, and a pixel takes the step of its brightness.
pub fn mapped(small: &Pixels, palette: &[[u8; 3]], dither: bool, by_light: bool) -> Pixels {
    let entries: Vec<[f64; 3]> = palette.iter().map(|colour| [f64::from(colour[0]), f64::from(colour[1]), f64::from(colour[2])]).collect();
    // The pattern spreads a colour about as far as the palette's colours stand apart.
    let spread = 255.0 / (palette.len() as f64).cbrt().max(1.0);
    let mut data = Vec::with_capacity(small.data.len());
    for y in 0..small.height as usize {
        for x in 0..small.width as usize {
            let at = (y * small.width as usize + x) * 3;
            let shift = if dither { (BAYER[y % 4][x % 4] + 0.5) / 16.0 - 0.5 } else { 0.0 };
            let colour = [0, 1, 2].map(|c| f64::from(small.data[at + c]) + shift * spread);
            let index = if by_light {
                let light = 0.299 * colour[0] + 0.587 * colour[1] + 0.114 * colour[2];
                (light / 255.0 * (palette.len() - 1) as f64).round().clamp(0.0, (palette.len() - 1) as f64) as usize
            } else {
                closest(&entries, colour)
            };
            data.extend(palette[index]);
        }
    }
    Pixels::new(small.width, small.height, 3, data)
}

/// Each pixel drawn as a block of `block` pixels.
pub fn enlarged(picture: &Pixels, block: u32) -> Pixels {
    let (block, channels) = (block as usize, picture.channels);
    let width = picture.width as usize * block;
    let mut data = Vec::with_capacity(picture.data.len() * block * block);
    for y in 0..picture.height as usize * block {
        for x in 0..width {
            let at = ((y / block) * picture.width as usize + x / block) * channels;
            data.extend_from_slice(&picture.data[at..at + channels]);
        }
    }
    Pixels::new(picture.width * block as u32, picture.height * block as u32, channels, data)
}

/// The picture as pixel art: its colours and its alpha (when it has one).
pub fn apply(rgb: &Pixels, alpha: Option<&[u8]>, pixel: &Pixel) -> (Pixels, Option<Vec<u8>>) {
    let (small, clear) = blocks(rgb, alpha, pixel.block);
    let palette = palette_for(&small, clear.as_deref(), pixel);
    let mut made = mapped(&small, &palette, pixel.dither, matches!(pixel.palette, Palette::GameBoy | Palette::Grey));
    // A clear pixel keeps no colour: black under it, as Pillow keeps a cleared RGBA pixel.
    if let Some(clear) = clear.as_ref() {
        for (index, value) in clear.iter().enumerate() {
            if *value == 0 {
                made.data[index * 3..index * 3 + 3].fill(0);
            }
        }
    }
    if !pixel.large || pixel.block == 1 {
        return (made, clear);
    }
    let clear = clear.map(|clear| enlarged(&Pixels::new(made.width, made.height, 1, clear), pixel.block).data);
    (enlarged(&made, pixel.block), clear)
}

/// The picture with its alpha as one RGBA picture (for a PNG), or its colours alone.
pub fn joined(rgb: Pixels, alpha: Option<Vec<u8>>) -> Pixels {
    let Some(alpha) = alpha else { return rgb };
    let mut data = Vec::with_capacity(alpha.len() * 4);
    for (index, value) in alpha.iter().enumerate() {
        data.extend_from_slice(&rgb.data[index * 3..index * 3 + 3]);
        data.push(*value);
    }
    Pixels::new(rgb.width, rgb.height, 4, data)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filled(width: u32, height: u32, colour: impl Fn(u32, u32) -> [u8; 3]) -> Pixels {
        let mut data = Vec::new();
        for y in 0..height {
            for x in 0..width {
                data.extend(colour(x, y));
            }
        }
        Pixels::new(width, height, 3, data)
    }

    fn at(picture: &Pixels, x: u32, y: u32) -> [u8; 3] {
        let index = ((y * picture.width + x) as usize) * picture.channels;
        [picture.data[index], picture.data[index + 1], picture.data[index + 2]]
    }

    #[test]
    fn the_settings_are_checked() {
        assert_eq!(clean(None), Ok(Pixel::usual()));
        assert_eq!(clean(Some(&json!({}))), Ok(Pixel::usual()));
        let given = clean(Some(&json!({"block": 4, "colours": 2, "palette": "gameboy", "dither": true, "large": false}))).unwrap();
        assert_eq!(given, Pixel { block: 4, colours: 2, palette: Palette::GameBoy, dither: true, large: false });
        assert_eq!(clean(Some(&given.wire())), Ok(given));
        for (bad, why) in [
            (json!({"block": 0}), BLOCK), (json!({"block": 65}), BLOCK), (json!({"block": 2.5}), BLOCK), (json!({"block": true}), BLOCK), (json!({"block": "8"}), BLOCK),
            (json!({"colours": 1}), COLOURS), (json!({"colours": 65}), COLOURS), (json!({"colours": null}), COLOURS),
            (json!({"palette": "nes"}), PALETTE), (json!({"palette": 1}), PALETTE),
            (json!({"dither": 1}), SWITCH), (json!({"large": "yes"}), SWITCH), (json!([1]), BLOCK),
        ] {
            assert_eq!(clean(Some(&bad)), Err(why.to_string()), "{bad}");
        }
        assert_eq!(clean(Some(&json!({"block": 64, "colours": 64}))).map(|pixel| (pixel.block, pixel.colours)), Ok((64, 64)));
    }

    #[test]
    fn blocks_that_leave_too_small_a_picture_are_refused() {
        let pixel = |block| Pixel { block, ..Pixel::usual() };
        assert_eq!(refused(64, 512, &pixel(8)), None);
        assert_eq!(refused(63, 512, &pixel(8)), Some(TOO_SMALL));
        assert_eq!(refused(512, 71, &pixel(9)), Some(TOO_SMALL));
        assert_eq!(refused(8, 8, &pixel(1)), None);
        assert_eq!(small_size(100, 37, 8), (12, 4));
    }

    #[test]
    fn each_block_is_its_mean_and_the_edge_is_left_out() {
        // Columns alternating 0 and 200 in red, a 10-wide picture in blocks of 4: two blocks.
        let picture = filled(10, 8, |x, y| [if x % 2 == 0 { 0 } else { 200 }, (y * 30) as u8, 7]);
        let (small, alpha) = blocks(&picture, None, 4);
        assert_eq!((small.width, small.height, alpha), (2, 2, None));
        assert_eq!(at(&small, 0, 0), [100, 45, 7]);
        assert_eq!(at(&small, 1, 1), [100, 165, 7]);
    }

    #[test]
    fn transparent_pixels_add_no_colour_and_alpha_is_hard() {
        let picture = filled(4, 2, |x, _| if x < 2 { [255, 0, 0] } else { [0, 0, 255] });
        // Left block: one opaque red pixel of four; right block: three opaque blue of four.
        let alpha = vec![255, 0, 255, 255, 0, 0, 255, 0];
        let (small, clear) = blocks(&picture, Some(&alpha), 2);
        assert_eq!(clear, Some(vec![0, 255]));
        assert_eq!((at(&small, 0, 0), at(&small, 1, 0)), ([255, 0, 0], [0, 0, 255]));
        // Exactly half seen is opaque.
        let (_, half) = blocks(&picture, Some(&[255, 0, 255, 0, 0, 255, 0, 255]), 2);
        assert_eq!(half, Some(vec![255, 255]));
        // Nothing seen: black, clear.
        let (none, clear) = blocks(&picture, Some(&[0; 8]), 2);
        assert_eq!((at(&none, 0, 0), clear), ([0, 0, 0], Some(vec![0, 0])));
    }

    #[test]
    fn the_own_palette_finds_the_colours_there_are() {
        // Three flat colours, unequal in area: three colours asked, the three found.
        let picture = filled(30, 10, |x, _| if x < 15 { [200, 30, 30] } else if x < 25 { [20, 160, 40] } else { [250, 250, 250] });
        let mut found = own_palette(&picture, None, 3);
        found.sort();
        assert_eq!(found, vec![[20, 160, 40], [200, 30, 30], [250, 250, 250]]);
        // Asked for more than there are: as many as there are.
        assert_eq!(own_palette(&picture, None, 16).len(), 3);
        // Two asked of a gradient: one dark and one light, each the mean of its half.
        let ramp = filled(256, 1, |x, _| [x as u8, x as u8, x as u8]);
        let mut two = own_palette(&ramp, None, 2);
        two.sort();
        assert!((60..=68).contains(&two[0][0]) && (187..=195).contains(&two[1][0]), "{two:?}");
        // The clear pixels are not counted; none seen at all gives black.
        let alpha: Vec<u8> = (0..300).map(|index| if index % 30 < 15 { 0 } else { 255 }).collect();
        assert!(!own_palette(&picture, Some(&alpha), 3).contains(&[200, 30, 30]));
        assert_eq!(own_palette(&picture, Some(&[0; 300]), 3), vec![[0, 0, 0]]);
        // The same every time.
        assert_eq!(own_palette(&ramp, None, 7), own_palette(&ramp, None, 7));
    }

    #[test]
    fn fixed_palettes_and_greys() {
        let picture = filled(16, 16, |_, _| [1, 2, 3]);
        let pixel = |palette, colours| Pixel { palette, colours, ..Pixel::usual() };
        assert_eq!(palette_for(&picture, None, &pixel(Palette::Pico8, 4)).len(), 16);
        assert_eq!(palette_for(&picture, None, &pixel(Palette::GameBoy, 40)), GAMEBOY.to_vec());
        assert_eq!(palette_for(&picture, None, &pixel(Palette::Grey, 2)), vec![[0, 0, 0], [255, 255, 255]]);
        assert_eq!(palette_for(&picture, None, &pixel(Palette::Grey, 3))[1], [128, 128, 128]);
    }

    #[test]
    fn colours_go_to_the_nearest_and_dither_makes_a_pattern() {
        let palette = [[0, 0, 0], [255, 255, 255]];
        let picture = filled(8, 8, |x, _| if x < 4 { [100, 100, 100] } else { [160, 160, 160] });
        let flat = mapped(&picture, &palette, false, false);
        assert_eq!((at(&flat, 0, 0), at(&flat, 7, 7)), ([0, 0, 0], [255, 255, 255]));
        // A middle grey dithered: about half of each, in the Bayer order.
        let grey = filled(8, 8, |_, _| [128, 128, 128]);
        let dithered = mapped(&grey, &palette, true, false);
        let white = dithered.data.chunks(3).filter(|colour| colour[0] == 255).count();
        assert_eq!(white, 32);
        assert_ne!(at(&dithered, 0, 0), at(&dithered, 1, 0));
        assert_eq!(at(&dithered, 0, 0), at(&dithered, 4, 4));
        // The extremes stay what they are.
        assert!(mapped(&filled(4, 4, |_, _| [0, 0, 0]), &palette, true, false).data.iter().all(|value| *value == 0));
        assert!(mapped(&filled(4, 4, |_, _| [255, 255, 255]), &palette, true, false).data.iter().all(|value| *value == 255));
        // Green weighs most: 30 off in green is farther than 40 off in red.
        assert_eq!(at(&mapped(&filled(1, 1, |_, _| [100, 100, 100]), &[[100, 130, 100], [140, 100, 100]], false, false), 0, 0), [140, 100, 100]);
        // And blue weighs more than red: 40 off in blue is farther than 45 off in red.
        assert_eq!(at(&mapped(&filled(1, 1, |_, _| [100, 100, 100]), &[[100, 100, 140], [145, 100, 100]], false, false), 0, 0), [145, 100, 100]);
    }

    #[test]
    fn the_game_boy_and_greys_go_by_brightness() {
        // A ramp of bluish greys: by light each takes its step of the four greens, which the
        // nearest colour does not.
        let ramp = filled(4, 1, |x, _| [[0, 0, 0], [60, 60, 255], [150, 150, 255], [255, 255, 255]][x as usize]);
        let steps = mapped(&ramp, &GAMEBOY, false, true);
        assert_eq!([at(&steps, 0, 0), at(&steps, 1, 0), at(&steps, 2, 0), at(&steps, 3, 0)], [GAMEBOY[0], GAMEBOY[1], GAMEBOY[2], GAMEBOY[3]]);
        assert_ne!(mapped(&ramp, &GAMEBOY, false, false).data, steps.data);
        // Brightness as the eye has it: pure green is light, pure blue dark.
        let pure = filled(2, 1, |x, _| if x == 0 { [0, 255, 0] } else { [0, 0, 255] });
        let lit = mapped(&pure, &GAMEBOY, false, true);
        assert_eq!((at(&lit, 0, 0), at(&lit, 1, 0)), (GAMEBOY[2], GAMEBOY[0]));
        // Dithered, a middle grey between two steps alternates between them.
        let between = mapped(&filled(4, 4, |_, _| [128, 128, 128]), &GAMEBOY, true, true);
        let mut seen: Vec<[u8; 3]> = between.data.chunks(3).map(|colour| [colour[0], colour[1], colour[2]]).collect();
        seen.sort();
        seen.dedup();
        assert_eq!(seen.len(), 2);
        // The whole tool: a Game Boy picture uses all four greens on a ramp.
        let wide = filled(64, 8, |x, _| [(x * 4) as u8, (x * 4) as u8, (x * 4) as u8]);
        let (made, _) = apply(&wide, None, &Pixel { block: 1, palette: Palette::GameBoy, large: false, ..Pixel::usual() });
        let mut used: Vec<[u8; 3]> = made.data.chunks(3).map(|colour| [colour[0], colour[1], colour[2]]).collect();
        used.sort();
        used.dedup();
        assert_eq!(used.len(), 4);
    }

    #[test]
    fn small_or_large_with_its_alpha() {
        let picture = filled(40, 24, |x, y| [(x * 6) as u8, (y * 10) as u8, 90]);
        let small = Pixel { block: 4, colours: 4, palette: Palette::Own, dither: false, large: false };
        let (made, alpha) = apply(&picture, None, &small);
        assert_eq!((made.width, made.height, alpha), (10, 6, None));
        let mut seen: Vec<[u8; 3]> = made.data.chunks(3).map(|colour| [colour[0], colour[1], colour[2]]).collect();
        seen.sort();
        seen.dedup();
        assert!(seen.len() <= 4);
        let (large, _) = apply(&picture, None, &Pixel { large: true, ..small.clone() });
        assert_eq!((large.width, large.height), (40, 24));
        assert_eq!((at(&large, 0, 0), at(&large, 3, 3), at(&large, 39, 23)), (at(&made, 0, 0), at(&made, 0, 0), at(&made, 9, 5)));
        // A block of 1 changes the colours alone, at the same size.
        let (same_size, _) = apply(&picture, None, &Pixel { block: 1, ..small.clone() });
        assert_eq!((same_size.width, same_size.height), (40, 24));
        // Alpha comes along, enlarged with the colours; a clear pixel has no colour.
        let mut alpha = vec![255u8; 40 * 24];
        for value in alpha.iter_mut().take(4 * 40) {
            *value = 0;
        }
        let (rgb, clear) = apply(&picture, Some(&alpha), &Pixel { large: true, ..small });
        let clear = clear.unwrap();
        assert_eq!((clear.len(), clear[0], clear[40 * 4]), (40 * 24, 0, 255));
        assert_eq!(at(&rgb, 5, 2), [0, 0, 0]);
        let both = joined(rgb, Some(clear));
        assert_eq!((both.channels, both.data[3], both.data[(40 * 4) * 4 + 3]), (4, 0, 255));
    }

    #[test]
    fn enlarged_draws_blocks() {
        let picture = Pixels::new(2, 1, 1, vec![10, 20]);
        assert_eq!(enlarged(&picture, 2).data, vec![10, 10, 20, 20, 10, 10, 20, 20]);
    }
}
