//! A comic for reading by scrolling (a webtoon): its pages put one under another at one width,
//! then cut into slices no higher than asked, as the sites take them. A cut goes through a quiet
//! place (a row of one colour: the gutter between panels, a margin) where there is one in the
//! lower half of a slice, so a face or a bubble is not split; with none it goes at the full height,
//! and the slices still join without a seam.

use std::io::{Seek, Write};

use serde_json::Value;

use crate::pictures::{self, Filter, Pixels};

pub const WIDTH: (u32, u32) = (320, 2048);
pub const HEIGHT: (u32, u32) = (320, 8192);
pub const MOST_SPACE: u32 = 1000;
const NO_WIDTH: &str = "The width of the slices is from 320 to 2048 pixels.";
const NO_HEIGHT: &str = "The height of the slices is from 320 to 8192 pixels.";
const NO_SPACE: &str = "The space between pages is from 0 to 1000 pixels.";
const NO_FORMAT: &str = "Slices are saved as jpeg or png.";
const NO_COLOUR: &str = "A colour is written #rrggbb.";
const NOT_WRITTEN: &str = "The slices could not be written.";
/// How far apart the levels of a quiet row may be.
const QUIET: u8 = 14;

#[derive(Clone, Debug, PartialEq)]
pub struct Slices {
    pub width: u32,
    pub height: u32,
    pub space: u32,
    pub colour: [u8; 3],
    pub png: bool,
}

/// The settings as a query gives them: words, each optional.
pub fn clean(read: impl Fn(&str) -> Option<String>) -> Result<Slices, &'static str> {
    let whole = |key: &str, usual: u32, span: (u32, u32), why: &'static str| match read(key).filter(|text| !text.is_empty()) {
        None => Ok(usual),
        Some(text) => text.parse::<u32>().ok().filter(|n| (span.0..=span.1).contains(n)).ok_or(why),
    };
    Ok(Slices {
        width: whole("width", 800, WIDTH, NO_WIDTH)?,
        height: whole("height", 1280, HEIGHT, NO_HEIGHT)?,
        space: whole("space", 0, (0, MOST_SPACE), NO_SPACE)?,
        colour: match read("colour").filter(|text| !text.is_empty()) {
            None => [255; 3],
            Some(text) => crate::export::colour_of(&Value::String(text)).ok_or(NO_COLOUR)?,
        },
        png: match read("format").as_deref() {
            None | Some("") | Some("jpeg") => false,
            Some("png") => true,
            Some(_) => return Err(NO_FORMAT),
        },
    })
}

/// Whether a row is of one colour, nearly.
fn quiet(row: &[u8]) -> bool {
    (0..3).all(|c| {
        let (low, high) = row.iter().skip(c).step_by(3).fold((u8::MAX, 0u8), |(low, high), v| (low.min(*v), high.max(*v)));
        high - low <= QUIET
    })
}

/// Where to cut rows of which at least `height` are there: how many go into the slice, and
/// whether the cut is in a quiet place. The middle of the lowest quiet run in the lower half.
fn cut(rows: &[u8], width: usize, height: usize) -> (usize, bool) {
    let row = |at: usize| quiet(&rows[at * width * 3..(at + 1) * width * 3]);
    let half = height / 2;
    let mut last = height;
    while last > half && !row(last - 1) {
        last -= 1;
    }
    if last == half {
        return (height, false);
    }
    let mut first = last;
    while first > half && row(first - 1) {
        first -= 1;
    }
    // A run that goes to the slice's end is cut at the end: nothing there can be split.
    (if last == height { height } else { (first + last).div_ceil(2) }, true)
}

/// What was made: how many slices there are, and how many of the cuts went through a drawing.
#[derive(Debug, PartialEq)]
pub struct Made {
    pub count: usize,
    pub through: usize,
}

/// The pages, each opened when its turn comes, as slices in a zip written into `out` as they are cut.
pub fn made(pages: impl Iterator<Item = Result<Pixels, &'static str>>, asked: &Slices, out: impl Write + Seek) -> Result<Made, &'static str> {
    let (width, height) = (asked.width as usize, asked.height as usize);
    let line = width * 3;
    let mut writer = zip::ZipWriter::new(out);
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let (mut count, mut through) = (0, 0);
    let mut write = |rows: Vec<u8>| {
        count += 1;
        let picture = Pixels::new(width as u32, (rows.len() / line) as u32, 3, rows);
        let (data, ending) = if asked.png { (pictures::png(&picture, &[]), "png") } else { (pictures::jpeg_sampled(&picture, 93, true), "jpg") };
        writer.start_file(format!("slice_{count:03}.{ending}"), options).map_err(|_| NOT_WRITTEN)?;
        writer.write_all(&data).map_err(|_| NOT_WRITTEN)
    };
    let mut rows: Vec<u8> = Vec::new();
    for (index, page) in pages.enumerate() {
        let page = page?;
        if index > 0 {
            rows.extend(asked.colour.iter().copied().cycle().take(line * asked.space as usize));
        }
        let high = ((u64::from(page.height) * width as u64 + u64::from(page.width) / 2) / u64::from(page.width)).max(1) as u32;
        let sized = if (page.width, page.height) == (asked.width, high) { page } else { pictures::resize(&page, asked.width, high, Filter::Lanczos, [0.0, 0.0, f64::from(page.width), f64::from(page.height)]) };
        rows.extend_from_slice(&sized.data);
        // More than a slice must be there: the last one is written whole below.
        while rows.len() > height * line {
            let (taken, calm) = cut(&rows, width, height);
            through += usize::from(!calm);
            let rest = rows.split_off(taken * line);
            write(std::mem::replace(&mut rows, rest))?;
        }
    }
    if !rows.is_empty() {
        write(rows)?;
    }
    writer.finish().and_then(|mut out| Ok(out.flush()?)).map_err(|_| NOT_WRITTEN)?;
    Ok(Made { count, through })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What was made, with the zip it was written into.
    #[derive(Debug, PartialEq)]
    struct Made {
        zip: Vec<u8>,
        count: usize,
        through: usize,
    }

    fn made(pages: impl Iterator<Item = Result<Pixels, &'static str>>, asked: &Slices) -> Result<Made, &'static str> {
        let mut out = std::io::Cursor::new(Vec::new());
        super::made(pages, asked, &mut out).map(|done| Made { zip: out.into_inner(), count: done.count, through: done.through })
    }

    fn asked(height: u32) -> Slices {
        Slices { width: 320, height, space: 0, colour: [255; 3], png: true }
    }

    /// A page of 320 wide: busy rows (a pattern that changes along the row) and white ones.
    fn page(parts: &[(usize, bool)]) -> Pixels {
        let mut data = Vec::new();
        let mut y = 0usize;
        for (rows, busy) in parts {
            for _ in 0..*rows {
                data.extend((0..320 * 3).map(|i| if *busy { ((i / 3 * 7 + y * 13) % 200) as u8 } else { 255 }));
                y += 1;
            }
        }
        Pixels::new(320, y as u32, 3, data)
    }

    fn slices(made: &Made) -> Vec<(String, Pixels)> {
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(made.zip.clone())).unwrap();
        (0..zip.len())
            .map(|at| {
                let mut file = zip.by_index(at).unwrap();
                let mut data = Vec::new();
                std::io::Read::read_to_end(&mut file, &mut data).unwrap();
                (file.name().unwrap().to_string(), pictures::open(&data).unwrap().rgb)
            })
            .collect()
    }

    fn heights(made: &Made) -> Vec<u32> {
        slices(made).iter().map(|(_, picture)| picture.height).collect()
    }

    #[test]
    fn the_settings_are_cleaned() {
        let read = |pairs: &'static [(&str, &str)]| clean(move |key| pairs.iter().find(|(name, _)| *name == key).map(|(_, value)| value.to_string()));
        assert_eq!(read(&[]), Ok(Slices { width: 800, height: 1280, space: 0, colour: [255; 3], png: false }));
        assert_eq!(read(&[("width", "320"), ("height", "8192"), ("space", "1000"), ("colour", "#000000"), ("format", "png")]), Ok(Slices { width: 320, height: 8192, space: 1000, colour: [0; 3], png: true }));
        assert_eq!(read(&[("width", "319")]), Err(NO_WIDTH));
        assert_eq!(read(&[("width", "2049")]), Err(NO_WIDTH));
        assert_eq!(read(&[("height", "8193")]), Err(NO_HEIGHT));
        assert_eq!(read(&[("height", "12.5")]), Err(NO_HEIGHT));
        assert_eq!(read(&[("space", "-1")]), Err(NO_SPACE));
        assert_eq!(read(&[("space", "1001")]), Err(NO_SPACE));
        assert_eq!(read(&[("colour", "white")]), Err(NO_COLOUR));
        assert_eq!(read(&[("format", "webp")]), Err(NO_FORMAT));
    }

    #[test]
    fn a_cut_goes_through_the_gutter() {
        // Panels of 300 with gutters of 20: a slice of 400 ends in the middle of the first gutter.
        let whole = page(&[(300, true), (20, false), (300, true), (20, false), (100, true)]);
        let made = made([Ok(whole.clone())].into_iter(), &asked(400)).unwrap();
        assert_eq!((heights(&made), made.count, made.through), (vec![310, 320, 110], 3, 0));
        // Joined again they are the page, to the pixel.
        let joined: Vec<u8> = slices(&made).into_iter().flat_map(|(_, picture)| picture.data).collect();
        assert_eq!(joined, whole.data);
        assert_eq!(slices(&made).iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), ["slice_001.png", "slice_002.png", "slice_003.png"]);
    }

    #[test]
    fn with_no_quiet_place_a_slice_is_full() {
        let made = made([Ok(page(&[(1000, true)]))].into_iter(), &asked(400)).unwrap();
        assert_eq!((heights(&made), made.through), (vec![400, 400, 200], 2));
        // A gutter in the upper half would leave a slice too short: not taken.
        let short = self::made([Ok(page(&[(150, true), (20, false), (400, true)]))].into_iter(), &asked(400)).unwrap();
        assert_eq!((heights(&short), short.through), (vec![400, 170], 1));
    }

    #[test]
    fn exactly_one_slice_and_an_empty_end() {
        let one = made([Ok(page(&[(400, true)]))].into_iter(), &asked(400)).unwrap();
        assert_eq!((heights(&one), one.through), (vec![400], 0));
        // White to the slice's end: cut at its full height.
        let white = made([Ok(page(&[(300, true), (300, false)]))].into_iter(), &asked(400)).unwrap();
        assert_eq!((heights(&white), white.through), (vec![400, 200], 0));
    }

    #[test]
    fn pages_are_brought_to_one_width_with_space_between() {
        let small = Pixels::new(160, 100, 3, vec![90; 160 * 100 * 3]);
        let mut wanted = asked(1000);
        wanted.space = 30;
        wanted.colour = [10, 20, 30];
        let made = made([Ok(page(&[(200, true)])), Ok(small)].into_iter(), &wanted).unwrap();
        let all = slices(&made);
        assert_eq!((all.len(), all[0].1.width, all[0].1.height), (1, 320, 200 + 30 + 200));
        assert_eq!(all[0].1.data[210 * 320 * 3..210 * 320 * 3 + 3], [10, 20, 30]);
        assert_eq!(all[0].1.data[300 * 320 * 3], 90);
    }

    #[test]
    fn jpeg_slices_and_a_page_that_cannot_be_read() {
        let mut wanted = asked(400);
        wanted.png = false;
        let made = made([Ok(page(&[(300, true)]))].into_iter(), &wanted).unwrap();
        assert_eq!(slices(&made)[0].0, "slice_001.jpg");
        assert_eq!(self::made([Ok(page(&[(300, true)])), Err("gone")].into_iter(), &wanted), Err("gone"));
    }
}
