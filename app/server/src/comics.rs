//! The pages of a comic as a strip: put in another order, copied, deleted and brought back, and
//! the whole comic written out as one file.
//!
//! Letter saves a page into <data>/letter/comic-pages/<comic>/: page_NN.png as it reads,
//! _edit/page_NN.json what opens it again, _debug/ with files for developers (the engine's
//! tools/lettering/web.py). A page is known by its number, so a page that moves is renamed with
//! all its files, and what moved is answered for whoever points at pages by number.

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::pictures;

/// The most pages of a comic: the numbers the engine takes.
pub const MOST: i64 = 999;
/// The longer side of a page's picture in the strip.
const THUMB: u32 = 256;
/// The dots an inch a page of the PDF is laid out at.
const DPI: f64 = 150.0;

/// The folder name of a comic, as the engine names it (`_slug`).
pub fn slug(name: &str) -> String {
    // Letters and digits of any alphabet, as Python's \w has them.
    static OTHER: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let other = OTHER.get_or_init(|| regex::Regex::new(r"[^\p{L}\p{N}_-]+").unwrap());
    let made: String = other.replace_all(name, "_").trim_matches('_').chars().take(60).collect();
    if made.is_empty() { "comic".into() } else { made }
}

fn stem(number: i64) -> String {
    format!("page_{number:02}")
}

/// What went wrong, in the page's words, with the status it is answered with.
pub type Refused = (u16, &'static str);
const NOT_WRITTEN: Refused = (500, "The pages could not be written.");
const NO_PAGE: Refused = (404, "That page is not in the comic.");
const CHANGED: Refused = (409, "The comic has changed meanwhile. Try again.");
const FULL: Refused = (400, "A comic holds up to 999 pages.");

pub struct Comic {
    folder: PathBuf,
}

/// What became of the numbers: old to new.
pub type Moved = BTreeMap<i64, i64>;

impl Comic {
    /// `root`: <data>/letter; `name`: the comic as the user calls it.
    pub fn new(root: &Path, name: &str) -> Comic {
        Comic { folder: root.join("comic-pages").join(slug(name)) }
    }

    fn picture(&self, number: i64) -> PathBuf {
        self.folder.join(format!("{}.png", stem(number)))
    }

    fn edit(&self, number: i64) -> PathBuf {
        self.folder.join("_edit").join(format!("{}.json", stem(number)))
    }

    fn deleted(&self) -> PathBuf {
        self.folder.join("_deleted")
    }

    /// The numbers of the saved pages, in their order.
    pub fn numbers(&self) -> Vec<i64> {
        let found: BTreeSet<i64> = names_in(&self.folder.join("_edit"))
            .iter()
            .filter_map(|name| {
                let number: i64 = name.strip_prefix("page_")?.strip_suffix(".json")?.parse().ok()?;
                (*name == format!("{}.json", stem(number)) && (1..=MOST).contains(&number)).then_some(number)
            })
            .collect();
        found.into_iter().collect()
    }

    /// Every file of a page, and the same file under another number.
    fn renames(&self, from: i64, to: i64) -> Vec<(PathBuf, PathBuf)> {
        let (old, new) = (stem(from), stem(to));
        let mut found = Vec::new();
        for (file, next) in [(self.picture(from), self.picture(to)), (self.edit(from), self.edit(to))] {
            if file.is_file() {
                found.push((file, next));
            }
        }
        let debug = self.folder.join("_debug");
        for name in names_in(&debug) {
            if let Some(rest) = name.strip_prefix(&old).filter(|rest| rest.starts_with('_') || rest.starts_with('.')) {
                found.push((debug.join(&name), debug.join(format!("{new}{rest}"))));
            }
        }
        found
    }

    /// The pages in this order, numbered anew from 1. `order` names every page once.
    pub fn arrange(&self, order: &[i64]) -> Result<Moved, Refused> {
        let mut sorted = order.to_vec();
        sorted.sort_unstable();
        if sorted != self.numbers() {
            return Err(CHANGED);
        }
        let moved: Moved = order.iter().enumerate().map(|(at, number)| (*number, at as i64 + 1)).filter(|(old, new)| old != new).collect();
        rename_all(&moved.iter().flat_map(|(old, new)| self.renames(*old, *new)).collect::<Vec<_>>())?;
        Ok(moved)
    }

    /// A copy of a page, put right after it: the copy's number, and what moved.
    pub fn duplicate(&self, number: i64) -> Result<(i64, Moved), Refused> {
        let numbers = self.numbers();
        let place = numbers.iter().position(|one| *one == number).ok_or(NO_PAGE)?;
        let free = numbers.last().copied().unwrap_or(0) + 1;
        if free > MOST {
            return Err(FULL);
        }
        let copied = [(self.picture(number), self.picture(free)), (self.edit(number), self.edit(free))];
        for (file, copy) in &copied {
            if file.is_file() && std::fs::copy(file, copy).is_err() {
                for (_, made) in &copied {
                    let _ = std::fs::remove_file(made);
                }
                return Err(NOT_WRITTEN);
            }
        }
        let mut order = numbers;
        order.insert(place + 1, free);
        let mut moved = self.arrange(&order)?;
        let copy = moved.remove(&free).unwrap_or(free);
        Ok((copy, moved))
    }

    /// A page taken out of the comic. The page deleted last is kept aside and can be brought back.
    /// `pictures`: the library's pictures of that page, written down with it.
    pub fn delete(&self, number: i64, pictures: &[String]) -> Result<Moved, Refused> {
        let numbers = self.numbers();
        if !numbers.contains(&number) {
            return Err(NO_PAGE);
        }
        let aside = self.deleted();
        if aside.is_dir() && std::fs::remove_dir_all(&aside).is_err() {
            return Err(NOT_WRITTEN);
        }
        let place = numbers.iter().position(|one| *one == number).unwrap_or(0) as i64 + 1;
        let note = json!({"number": place, "pictures": pictures}).to_string();
        if std::fs::create_dir_all(&aside).is_err() || std::fs::write(aside.join("page.txt"), note).is_err() {
            return Err(NOT_WRITTEN);
        }
        let mut away = vec![(self.edit(number), aside.join("page.json"))];
        if self.picture(number).is_file() {
            away.push((self.picture(number), aside.join("page.png")));
        }
        rename_all(&away)?;
        for (file, _) in self.renames(number, number) {
            let _ = std::fs::remove_file(file); // what is left of it is for developers
        }
        self.arrange(&self.numbers())
    }

    /// The page deleted last, back where it was: its number, what moved, its library pictures.
    pub fn restore(&self) -> Result<(i64, Moved, Vec<String>), Refused> {
        const NOTHING: Refused = (404, "There is no deleted page to bring back.");
        let aside = self.deleted();
        let note: Value = std::fs::read_to_string(aside.join("page.txt")).ok().and_then(|text| serde_json::from_str(&text).ok()).ok_or(NOTHING)?;
        if !aside.join("page.json").is_file() {
            return Err(NOTHING);
        }
        let numbers = self.numbers();
        let free = numbers.last().copied().unwrap_or(0) + 1;
        if free > MOST {
            return Err(FULL);
        }
        let mut back = vec![(aside.join("page.json"), self.edit(free))];
        if aside.join("page.png").is_file() {
            back.push((aside.join("page.png"), self.picture(free)));
        }
        rename_all(&back)?;
        let _ = std::fs::remove_dir_all(&aside);
        let place = (note["number"].as_i64().unwrap_or(free).max(1) as usize - 1).min(numbers.len());
        let mut order = numbers;
        order.insert(place, free);
        let mut moved = self.arrange(&order)?;
        let number = moved.remove(&free).unwrap_or(free);
        let pictures = note["pictures"].as_array().map(|ids| ids.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
        Ok((number, moved, pictures))
    }

    /// A page's picture for the strip, or None where there is none that can be read.
    pub fn thumb(&self, number: i64) -> Option<Vec<u8>> {
        let opened = pictures::open(&std::fs::read(self.picture(number)).ok()?)?;
        Some(pictures::jpeg(&pictures::thumbnail_with(&opened.rgb, THUMB, pictures::Filter::Lanczos), 85))
    }

    /// The pages one under another, cut into slices for reading by scrolling (slices.rs).
    pub fn slices(&self, asked: &crate::slices::Slices) -> Result<crate::slices::Made, Refused> {
        let numbers = self.numbers();
        if numbers.is_empty() {
            return Err((404, "The comic has no pages yet."));
        }
        let pages = numbers.into_iter().map(|number| {
            let opened = std::fs::read(self.picture(number)).ok().and_then(|data| pictures::open(&data));
            opened.map(|opened| opened.rgb).ok_or("A page's picture could not be read. Save that page again.")
        });
        crate::slices::made(pages, asked).map_err(|why| (500, why))
    }

    /// The whole comic as one file: "pdf", or its PNG pages in a "cbz" or a "zip".
    pub fn export(&self, format: &str) -> Result<Vec<u8>, Refused> {
        let files: Vec<PathBuf> = self.numbers().into_iter().map(|number| self.picture(number)).collect();
        if files.is_empty() {
            return Err((404, "The comic has no pages yet."));
        }
        let read = |file: &PathBuf| std::fs::read(file).map_err(|_| -> Refused { (500, "A page's picture could not be read. Save that page again.") });
        match format {
            "pdf" => pdf(files.iter().map(read)),
            "cbz" | "zip" => {
                let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
                // A PNG does not get smaller packed again.
                let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
                for (at, file) in files.iter().enumerate() {
                    let data = read(file)?;
                    writer.start_file(format!("page_{:03}.png", at + 1), options).map_err(|_| NOT_WRITTEN)?;
                    writer.write_all(&data).map_err(|_| NOT_WRITTEN)?;
                }
                writer.finish().map(|made| made.into_inner()).map_err(|_| NOT_WRITTEN)
            }
            _ => Err((400, "Export the comic as pdf, cbz or zip.")),
        }
    }
}

fn names_in(folder: &Path) -> Vec<String> {
    std::fs::read_dir(folder).map(|entries| entries.filter_map(Result::ok).map(|entry| entry.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

/// Renames all of them or none: first aside, so that two pages can change places, then to their
/// new names. What was done is taken back when one fails.
fn rename_all(pairs: &[(PathBuf, PathBuf)]) -> Result<(), Refused> {
    let aside = |file: &Path| file.with_file_name(format!("~{}", file.file_name().unwrap_or_default().to_string_lossy()));
    let steps: Vec<(PathBuf, PathBuf)> = pairs
        .iter()
        .map(|(from, _)| (from.clone(), aside(from)))
        .chain(pairs.iter().map(|(from, to)| (aside(from), to.clone())))
        .collect();
    for (at, (from, to)) in steps.iter().enumerate() {
        if std::fs::rename(from, to).is_err() {
            for (from, to) in steps[..at].iter().rev() {
                let _ = std::fs::rename(to, from);
            }
            return Err(NOT_WRITTEN);
        }
    }
    Ok(())
}

/// A PDF of whole-page pictures, each a JPEG at full colour.
fn pdf(pages: impl ExactSizeIterator<Item = Result<Vec<u8>, Refused>>) -> Result<Vec<u8>, Refused> {
    let count = pages.len();
    let mut out: Vec<u8> = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut places = Vec::new();
    let mut object = |out: &mut Vec<u8>, head: String, stream: Option<&[u8]>| {
        places.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n{head}\n", places.len()).as_bytes());
        if let Some(stream) = stream {
            out.extend_from_slice(b"stream\n");
            out.extend_from_slice(stream);
            out.extend_from_slice(b"\nendstream\n");
        }
        out.extend_from_slice(b"endobj\n");
    };
    // 1 the catalogue, 2 the list of pages, then three objects a page.
    object(&mut out, "<< /Type /Catalog /Pages 2 0 R >>".into(), None);
    let kids: Vec<String> = (0..count).map(|at| format!("{} 0 R", 3 + at * 3)).collect();
    object(&mut out, format!("<< /Type /Pages /Count {count} /Kids [{}] >>", kids.join(" ")), None);
    for (at, data) in pages.enumerate() {
        let opened = pictures::open(&data?).ok_or((500, "A page's picture could not be read. Save that page again."))?;
        let jpeg = pictures::jpeg_sampled(&opened.rgb, 93, true);
        let (across, down) = (opened.rgb.width, opened.rgb.height);
        let (width, height) = (f64::from(across) * 72.0 / DPI, f64::from(down) * 72.0 / DPI);
        let first = 3 + at * 3;
        object(
            &mut out,
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width:.2} {height:.2}] /Contents {} 0 R /Resources << /XObject << /Page {} 0 R >> >> >>",
                first + 1,
                first + 2
            ),
            None,
        );
        let draw = format!("q {width:.2} 0 0 {height:.2} 0 0 cm /Page Do Q");
        object(&mut out, format!("<< /Length {} >>", draw.len()), Some(draw.as_bytes()));
        object(
            &mut out,
            format!(
                "<< /Type /XObject /Subtype /Image /Width {across} /Height {down} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>",
                jpeg.len()
            ),
            Some(&jpeg),
        );
    }
    let table = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", places.len() + 1).as_bytes());
    for place in &places {
        out.extend_from_slice(format!("{place:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{table}\n%%EOF\n", places.len() + 1).as_bytes());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Kept(PathBuf);
    impl Drop for Kept {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A comic of these pages, each file holding the number it was made with.
    fn comic(name: &str, numbers: &[i64]) -> (Kept, Comic) {
        let root = std::env::temp_dir().join(format!("nyxd-comics-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let made = Comic::new(&root, "My book");
        std::fs::create_dir_all(made.folder.join("_edit")).unwrap();
        std::fs::create_dir_all(made.folder.join("_debug")).unwrap();
        for number in numbers {
            std::fs::write(made.picture(*number), number.to_string()).unwrap();
            std::fs::write(made.edit(*number), number.to_string()).unwrap();
        }
        (Kept(root), made)
    }

    /// What each page holds, in order: its text file and its picture must say the same.
    fn reads(comic: &Comic) -> Vec<String> {
        comic
            .numbers()
            .into_iter()
            .map(|number| {
                let text = std::fs::read_to_string(comic.edit(number)).unwrap();
                assert_eq!(text, std::fs::read_to_string(comic.picture(number)).unwrap());
                text
            })
            .collect()
    }

    #[test]
    fn a_comic_is_named_as_the_engine_names_it() {
        for (name, folder) in [("My book!", "My_book"), ("", "comic"), ("  ", "comic"), ("../../up", "up"), ("a -- b", "a_--_b"), ("Книга 2", "Книга_2"), ("漫画 é²", "漫画_é²"), ("a__b", "a__b")] {
            assert_eq!(slug(name), folder, "{name}");
        }
        assert_eq!(slug(&"x".repeat(90)).len(), 60);
    }

    #[test]
    fn pages_change_places_with_all_their_files() {
        let (_kept, comic) = comic("order", &[1, 2, 3, 10]);
        std::fs::write(comic.folder.join("_debug").join("page_01_grid.png"), "1").unwrap();
        std::fs::write(comic.folder.join("_debug").join("page_10.report.json"), "10").unwrap();
        let moved = comic.arrange(&[10, 2, 1, 3]).unwrap();
        assert_eq!(moved, Moved::from([(10, 1), (1, 3), (3, 4)]));
        assert_eq!(comic.numbers(), [1, 2, 3, 4]);
        assert_eq!(reads(&comic), ["10", "2", "1", "3"]);
        let mut debug = names_in(&comic.folder.join("_debug"));
        debug.sort();
        assert_eq!(debug, ["page_01.report.json", "page_03_grid.png"]);
        for wrong in [&[1, 2, 3][..], &[1, 2, 3, 3], &[1, 2, 3, 5], &[1, 2, 3, 4, 5]] {
            assert_eq!(comic.arrange(wrong).unwrap_err().0, 409);
        }
        assert_eq!(reads(&comic), ["10", "2", "1", "3"]);
    }

    #[test]
    fn a_page_that_cannot_move_leaves_all_as_they_were() {
        let (_kept, comic) = comic("stuck", &[1, 2]);
        // Something stands where the first page goes aside.
        std::fs::create_dir_all(comic.folder.join("_edit").join("~page_02.json").join("in the way")).unwrap();
        assert_eq!(comic.arrange(&[2, 1]).unwrap_err().0, 500);
        assert_eq!(reads(&comic), ["1", "2"]);
    }

    #[test]
    fn a_copy_stands_right_after_its_page() {
        let (_kept, comic) = comic("copy", &[1, 2, 3]);
        assert_eq!(comic.duplicate(1).unwrap(), (2, Moved::from([(2, 3), (3, 4)])));
        assert_eq!(reads(&comic), ["1", "1", "2", "3"]);
        assert_eq!(comic.duplicate(4).unwrap(), (5, Moved::new()));
        assert_eq!(comic.duplicate(9).unwrap_err().0, 404);
    }

    #[test]
    fn a_full_comic_takes_no_more() {
        let (_kept, comic) = comic("full", &[1, 999]);
        assert_eq!(comic.duplicate(1).unwrap_err(), FULL);
        assert_eq!(reads(&comic), ["1", "999"]);
    }

    #[test]
    fn the_page_deleted_last_comes_back_to_its_place() {
        let (_kept, comic) = comic("deleted", &[1, 2, 4]);
        assert_eq!(comic.restore().unwrap_err().0, 404);
        std::fs::write(comic.folder.join("_debug").join("page_02_grid.png"), "2").unwrap();
        assert_eq!(comic.delete(1, &[]).unwrap(), Moved::from([(2, 1), (4, 2)]));
        assert_eq!(comic.delete(1, &["a".into(), "b".into()]).unwrap(), Moved::from([(2, 1)]));
        assert_eq!(reads(&comic), ["4"]);
        assert_eq!(names_in(&comic.folder.join("_debug")).len(), 0);
        assert_eq!(comic.restore().unwrap(), (1, Moved::from([(1, 2)]), vec!["a".to_string(), "b".to_string()]));
        assert_eq!(reads(&comic), ["2", "4"]);
        assert_eq!(comic.restore().unwrap_err().0, 404); // only the last one is kept
        assert_eq!(comic.delete(7, &[]).unwrap_err().0, 404);
        // The last page of a comic goes and comes back too.
        comic.delete(1, &[]).unwrap();
        comic.delete(1, &[]).unwrap();
        assert!(comic.numbers().is_empty());
        assert_eq!(comic.restore().unwrap().0, 1);
        assert_eq!(reads(&comic), ["4"]);
    }

    #[test]
    fn a_comic_is_written_out_in_its_order() {
        let (_kept, comic) = comic("export", &[1, 3]);
        assert_eq!(comic.export("cbz").map(|_| ()), Ok(()));
        assert_eq!(comic.export("pdf").unwrap_err().0, 500); // no pictures in these files
        for (number, size) in [(1, (30, 40)), (3, (50, 20))] {
            let picture = pictures::Pixels::new(size.0, size.1, 3, vec![200; (size.0 * size.1 * 3) as usize]);
            std::fs::write(comic.picture(number), pictures::png(&picture, &[])).unwrap();
        }
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(comic.export("zip").unwrap())).unwrap();
        assert_eq!((0..archive.len()).map(|at| archive.by_index(at).unwrap().name().unwrap().to_string()).collect::<Vec<_>>(), ["page_001.png", "page_002.png"]);
        let made = comic.export("pdf").unwrap();
        let text = String::from_utf8_lossy(&made);
        assert!(text.contains("/Count 2 /Kids [3 0 R 6 0 R]") && text.contains("/MediaBox [0 0 14.40 19.20]") && text.contains("/MediaBox [0 0 24.00 9.60]"));
        // Every place in the table is where its object starts.
        let table: usize = text.rsplit("startxref\n").next().unwrap().lines().next().unwrap().parse().unwrap();
        let rows = String::from_utf8_lossy(&made[table..]).into_owned();
        for (at, row) in rows.lines().skip(3).take(8).enumerate() {
            let place: usize = row[..10].parse().unwrap();
            assert!(made[place..].starts_with(format!("{} 0 obj", at + 1).as_bytes()), "{row}");
        }
        assert_eq!(comic.export("exe").unwrap_err().0, 400);
        assert!(comic.thumb(3).is_some() && comic.thumb(2).is_none());
        std::fs::remove_file(comic.picture(1)).unwrap();
        assert_eq!(comic.export("zip").unwrap_err().0, 500);
    }
}
