//! The pages of a comic as a strip: put in another order, copied, deleted and brought back, and
//! the whole comic written out as one file.
//!
//! Letter saves a page into <data>/letter/comic-pages/<comic>/: page_NN.png as it reads,
//! _edit/page_NN.json what opens it again, _debug/ with files for developers (the engine's
//! tools/lettering/web.py). A page is known by its number, so a page that moves is renamed with
//! all its files, and what moved is answered for whoever points at pages by number.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{Seek, Write};
use std::path::{Path, PathBuf};

use md5::Digest;
use serde_json::{json, Value};

use crate::lockfile::Held;
use crate::{library::token, pictures, recycle};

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

/// The least and the most a page is cut to on a side, and the most bleed, in millimetres: with them
/// a page at 300 dots an inch stays within what the engine draws.
const CUT: std::ops::RangeInclusive<f64> = 50.0..=600.0;
const BLEED: std::ops::RangeInclusive<f64> = 0.0..=10.0;
/// The quality of the JPEGs in a PDF for reading, and in one for print.
const READ_QUALITY: u8 = 93;
const PRINT_QUALITY: u8 = 95;
const MM: f64 = 25.4;

/// What went wrong, in the page's words, with the status it is answered with.
pub type Refused = (u16, &'static str);
pub const NOT_WRITTEN: Refused = (500, "The pages could not be written.");
const NOT_READ: Refused = (500, "A page's picture could not be read. Save that page again.");
const NO_PAGE: Refused = (404, "That page is not in the comic.");
const CHANGED: Refused = (409, "The comic has changed meanwhile. Try again.");
const FULL: Refused = (400, "A comic holds up to 999 pages.");
const NO_COMIC: Refused = (404, "That comic is no longer there.");
const REPLACED: Refused = (409, "Another page has this number now: the comic was changed in another window. Nothing was deleted.");
const LEFT_THERE: Refused = (409, "The comic that had this name has a deleted page in it, and the Recycle Bin cannot take it. Choose another name.");
const TAKEN: Refused = (409, "There is already a comic of that name.");
const STUCK: Refused = (409, "The comic could not be changed: another program is using its files.");

/// The comics deleted that can be brought back on the page, until the program is started again.
const KEPT_ASIDE: usize = 5;

pub struct Comic {
    folder: PathBuf,
    /// The library's pictures of its pages, by the page's number: they follow when pages move.
    pictures: Vec<(String, i64)>,
}

/// The paper of a page made for print: what it is cut to and how far the picture goes past the
/// cut on every side, in millimetres, and the dots an inch it is drawn at.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Paper {
    cut: (f64, f64),
    bleed: f64,
    dpi: f64,
}

impl Paper {
    /// From a saved page (`page.print`); None for a page without a print size.
    fn of(saved: &Value) -> Option<Paper> {
        let print = saved.get("page")?.get("print")?;
        let cut = print.get("trim")?.as_array()?;
        let paper = Paper { cut: (cut.first()?.as_f64()?, cut.get(1)?.as_f64()?), bleed: print.get("bleed")?.as_f64()?, dpi: print.get("dpi")?.as_f64()? };
        (CUT.contains(&paper.cut.0) && CUT.contains(&paper.cut.1) && BLEED.contains(&paper.bleed) && (72.0..=600.0).contains(&paper.dpi)).then_some(paper)
    }

    /// The picture of a page, in pixels, as the page of Letter works it out.
    fn pixels(&self) -> (f64, f64) {
        let side = |cut: f64| ((cut + 2.0 * self.bleed) / MM * self.dpi).round();
        (side(self.cut.0), side(self.cut.1))
    }
}

/// A comic written out for print: the file, and the pages whose pictures are too small for its
/// dots an inch, each with what the smallest of them comes to.
pub struct Printed {
    pub pdf: Vec<u8>,
    pub small: Vec<(usize, u32)>,
}

/// What became of the numbers: old to new.
pub type Moved = BTreeMap<i64, i64>;

impl Comic {
    /// `root`: <data>/letter; `name`: the comic as the user calls it.
    pub fn new(root: &Path, name: &str) -> Comic {
        Comic::at(root.join("comic-pages").join(slug(name)))
    }

    fn at(folder: PathBuf) -> Comic {
        Comic { folder, pictures: Vec::new() }
    }

    pub fn with(self, pictures: Vec<(String, i64)>) -> Comic {
        Comic { pictures, ..self }
    }

    /// <data>/letter.
    fn root(&self) -> &Path {
        self.folder.parent().and_then(Path::parent).unwrap_or(&self.folder)
    }

    fn name(&self) -> String {
        self.folder.file_name().unwrap_or_default().to_string_lossy().into_owned()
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

    /// The numbers under which only a picture is left: what opened the page again is lost. It is all
    /// there is of that page, so no other page takes its number.
    fn alone(&self) -> BTreeSet<i64> {
        let pages = self.numbers();
        let number = |name: &String| name.strip_prefix("page_")?.strip_suffix(".png")?.parse::<i64>().ok();
        names_in(&self.folder).iter().filter_map(number).filter(|number| !pages.contains(number)).collect()
    }

    /// The number after the last page, a picture alone counted too.
    fn free(&self) -> Result<i64, Refused> {
        let last = self.numbers().into_iter().chain(self.alone()).max().unwrap_or(0);
        if last < MOST { Ok(last + 1) } else { Err(FULL) }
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
        let (moved, renames) = self.numbered(order)?;
        self.change(renames, &moved, self.links(&moved, None))?;
        Ok(moved)
    }

    /// These pages numbered from 1 on: what becomes of the numbers, and of the files.
    fn numbered(&self, order: &[i64]) -> Result<(Moved, Vec<(PathBuf, PathBuf)>), Refused> {
        let alone = self.alone();
        let next: Vec<i64> = (1..=MOST).filter(|number| !alone.contains(number)).take(order.len()).collect();
        if next.len() < order.len() {
            return Err(FULL);
        }
        let moved: Moved = order.iter().copied().zip(next).filter(|(old, new)| old != new).collect();
        let renames = moved.iter().flat_map(|(old, new)| self.renames(*old, *new)).collect();
        Ok((moved, renames))
    }

    /// The library's pictures whose page has another number now; those of `gone` are of none.
    fn links(&self, moved: &Moved, gone: Option<i64>) -> PagePictures {
        self.pictures.iter().filter_map(|(id, number)| if Some(*number) == gone { Some((id.clone(), None)) } else { moved.get(number).map(|next| (id.clone(), Some(*next))) }).collect()
    }

    /// The files renamed, all or none, and the pictures of the library that are to follow them
    /// written down first: a program stopped in between is caught up with by `settle`.
    fn change(&self, renames: Vec<(PathBuf, PathBuf)>, moved: &Moved, links: PagePictures) -> Result<(), Refused> {
        if renames.is_empty() && links.is_empty() {
            return Ok(());
        }
        let debug = self.folder.join("_debug");
        let taken = |to: &PathBuf| !to.starts_with(&debug) && to.exists() && !renames.iter().any(|(from, _)| from == to);
        if renames.iter().any(|(_, to)| taken(to)) {
            return Err(CHANGED);
        }
        debug_assert!(moved.values().all(|number| (1..=MOST).contains(number)));
        let root = self.root();
        let inside = |file: &PathBuf| file.strip_prefix(root).unwrap_or(file).to_string_lossy().into_owned();
        let moves: Vec<(String, String)> = renames.iter().map(|(from, to)| (inside(from), inside(to))).collect();
        begin(root, &json!({"project": self.name(), "links": links, "moves": moves, "mark": mark(&renames)}))?;
        stop_here("written");
        let done = rename_all(&renames);
        if done.is_ok() {
            // Said, not worked out from the files: two pages may be the same to the last letter.
            let _ = begin(root, &json!({"project": self.name(), "links": links}));
        }
        if done.is_err() && !renames.iter().any(|(from, _)| aside_name(from).is_file()) {
            let _ = std::fs::remove_file(root.join(MOVING));
        }
        done
    }

    /// A copy of a page, put right after it: the copy's number, and what moved.
    pub fn duplicate(&self, number: i64) -> Result<(i64, Moved), Refused> {
        let numbers = self.numbers();
        let place = numbers.iter().position(|one| *one == number).ok_or(NO_PAGE)?;
        let free = self.free()?;
        let copied = [(self.picture(number), self.picture(free)), (self.edit(number), self.edit(free))];
        let away = |why: Refused| {
            for (_, made) in &copied {
                let _ = std::fs::remove_file(made);
            }
            why
        };
        for (file, copy) in &copied {
            if file.is_file() && std::fs::copy(file, copy).is_err() {
                return Err(away(NOT_WRITTEN));
            }
        }
        let mut order = numbers;
        order.insert(place + 1, free);
        let mut moved = self.arrange(&order).map_err(away)?;
        let copy = moved.remove(&free).unwrap_or(free);
        Ok((copy, moved))
    }

    /// Whether the page under a number is still the one the strip showed (`stands` of `letter_page_saved`).
    pub fn still(&self, number: i64, seen: &str) -> Result<(), Refused> {
        if seen.is_empty() || !self.edit(number).is_file() || stands(&self.edit(number)) == seen { Ok(()) } else { Err(REPLACED) }
    }

    /// A page taken out of the comic. The page deleted last is kept aside and can be brought back.
    pub fn delete(&self, number: i64) -> Result<Moved, Refused> {
        let mut numbers = self.numbers();
        if !numbers.contains(&number) {
            return Err(NO_PAGE);
        }
        let aside = self.deleted();
        if aside.is_dir() && std::fs::remove_dir_all(&aside).is_err() {
            return Err(NOT_WRITTEN);
        }
        let place = numbers.iter().position(|one| *one == number).unwrap_or(0) as i64 + 1;
        let pictures: Vec<&String> = self.pictures.iter().filter(|(_, of)| *of == number).map(|(id, _)| id).collect();
        let note = json!({"number": place, "pictures": pictures}).to_string();
        if std::fs::create_dir_all(&aside).is_err() || std::fs::write(aside.join("page.txt"), note).is_err() {
            return Err(NOT_WRITTEN);
        }
        let mut away = vec![(self.edit(number), aside.join("page.json"))];
        if self.picture(number).is_file() {
            away.push((self.picture(number), aside.join("page.png")));
        }
        let pages = away.iter().map(|(from, _)| from.clone()).collect::<Vec<_>>();
        for (file, _) in self.renames(number, number) {
            if !pages.contains(&file) {
                let _ = std::fs::remove_file(file); // what is left of it is for developers
            }
        }
        numbers.retain(|one| *one != number);
        let (moved, renames) = self.numbered(&numbers)?;
        away.extend(renames);
        self.change(away, &moved, self.links(&moved, Some(number)))?;
        Ok(moved)
    }

    /// The page deleted last, back where it was: its number, and what moved.
    pub fn restore(&self) -> Result<(i64, Moved), Refused> {
        const NOTHING: Refused = (404, "There is no deleted page to bring back.");
        let aside = self.deleted();
        let note: Value = std::fs::read_to_string(aside.join("page.txt")).ok().and_then(|text| serde_json::from_str(&text).ok()).ok_or(NOTHING)?;
        if !aside.join("page.json").is_file() {
            return Err(NOTHING);
        }
        let mut order = self.numbers();
        let place = (note["number"].as_i64().unwrap_or(MOST).max(1) as usize - 1).min(order.len());
        order.insert(place, 0); // the page that comes, which has no number yet
        let (mut moved, renames) = self.numbered(&order)?;
        let number = moved.remove(&0).unwrap_or(1);
        let mut back = vec![(aside.join("page.json"), self.edit(number))];
        if aside.join("page.png").is_file() {
            back.push((aside.join("page.png"), self.picture(number)));
        }
        back.extend(renames);
        let pictures: Vec<String> = note["pictures"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
        let mut links = self.links(&moved, None);
        links.retain(|(id, _)| !pictures.contains(id));
        links.extend(pictures.into_iter().map(|id| (id, Some(number))));
        self.change(back, &moved, links)?;
        let _ = std::fs::remove_dir_all(&aside);
        Ok((number, moved))
    }

    /// Which copy of its picture a page has (`stands`), "" for none: the strip's small one is kept by it.
    pub fn drawn(&self, number: i64) -> String {
        stands(&self.picture(number))
    }

    /// A page's picture for the strip, or None where there is none that can be read.
    pub fn thumb(&self, number: i64) -> Option<Vec<u8>> {
        let opened = pictures::open(&std::fs::read(self.picture(number)).ok()?)?;
        Some(pictures::jpeg(&pictures::thumbnail_with(&opened.rgb, THUMB, pictures::Filter::Lanczos), 85))
    }

    /// The pages one under another, cut into slices for reading by scrolling (slices.rs).
    pub fn slices(&self, asked: &crate::slices::Slices, out: impl Write + Seek) -> Result<crate::slices::Made, Refused> {
        let numbers = self.numbers();
        if numbers.is_empty() {
            return Err((404, "The comic has no pages yet."));
        }
        let pages = numbers.into_iter().map(|number| {
            let opened = std::fs::read(self.picture(number)).ok().and_then(|data| pictures::open(&data));
            opened.map(|opened| opened.rgb).ok_or("A page's picture could not be read. Save that page again.")
        });
        crate::slices::made(pages, asked, out).map_err(|why| (500, why))
    }

    /// The pages, by their place in the strip, saved without letters that no font has.
    pub fn left_out(&self) -> Vec<usize> {
        let said = |number: &i64| {
            let saved = std::fs::read(self.edit(*number)).ok().and_then(|text| serde_json::from_slice::<Value>(&text).ok());
            saved.is_some_and(|saved| saved["left_out"].as_str().is_some_and(|letters| !letters.is_empty()))
        };
        self.numbers().iter().enumerate().filter(|(_, number)| said(number)).map(|(at, _)| at + 1).collect()
    }

    /// The whole comic as a PDF for a printer: every page at the size it is cut to, with its bleed.
    /// Pages without a print size, or of different ones, are named and nothing is made.
    pub fn print(&self) -> Result<Printed, (u16, String)> {
        let numbers = self.numbers();
        if numbers.is_empty() {
            return Err((404, "The comic has no pages yet.".into()));
        }
        let saved: Vec<Value> = numbers
            .iter()
            .map(|number| std::fs::read(self.edit(*number)).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default())
            .collect();
        let papers: Vec<Option<Paper>> = saved.iter().map(Paper::of).collect();
        // Pages are told by their place in the strip.
        let named = |wrong: &dyn Fn(&Option<Paper>) -> bool| {
            let found: Vec<String> = papers.iter().enumerate().filter(|(_, paper)| wrong(paper)).map(|(at, _)| (at + 1).to_string()).collect();
            found.join(", ")
        };
        let without = named(&|paper| paper.is_none());
        if !without.is_empty() {
            return Err((400, format!("No print size yet on these pages: {without}. Open each and choose one in Page, Size.")));
        }
        let first = papers[0].expect("every page has one");
        let others = named(&|paper| *paper != Some(first));
        if !others.is_empty() {
            return Err((400, format!("These pages have another print size than page 1: {others}. A book is printed at one size.")));
        }
        let small = saved
            .iter()
            .enumerate()
            .filter_map(|(at, page)| Some((at + 1, page.get("print_dpi")?.as_f64()?.round() as u32)))
            .filter(|(_, dpi)| f64::from(*dpi) < first.dpi)
            .collect();
        let title = self.folder.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let pages = numbers.iter().map(|number| std::fs::read(self.picture(*number)).map_err(|_| NOT_READ));
        let pdf = pdf(pages, Some((&first, &title))).map_err(|(status, why)| (status, why.to_string()))?;
        Ok(Printed { pdf, small })
    }

    /// The whole comic written into `out`: "pdf", or its PNG pages in a "cbz" or a "zip", one after another.
    pub fn export(&self, format: &str, mut out: impl Write + Seek) -> Result<(), Refused> {
        let files: Vec<PathBuf> = self.numbers().into_iter().map(|number| self.picture(number)).collect();
        if files.is_empty() {
            return Err((404, "The comic has no pages yet."));
        }
        let read = |file: &PathBuf| std::fs::read(file).map_err(|_| NOT_READ);
        match format {
            "pdf" => out.write_all(&pdf(files.iter().map(read), None)?).map_err(|_| NOT_WRITTEN),
            "cbz" | "zip" => {
                let mut writer = zip::ZipWriter::new(out);
                // A PNG does not get smaller packed again.
                let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
                for (at, file) in files.iter().enumerate() {
                    let data = read(file)?;
                    writer.start_file(format!("page_{:03}.png", at + 1), options).map_err(|_| NOT_WRITTEN)?;
                    writer.write_all(&data).map_err(|_| NOT_WRITTEN)?;
                }
                writer.finish().and_then(|mut out| Ok(out.flush()?)).map_err(|_| NOT_WRITTEN)
            }
            _ => Err((400, "Export the comic as pdf, cbz or zip.")),
        }
    }
}

/// Tells the copies of a page apart: a move keeps it, a save gives another.
pub fn stands(file: &Path) -> String {
    let written = std::fs::metadata(file).and_then(|found| found.modified()).ok();
    written.and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok()).map(|since| since.as_nanos().to_string()).unwrap_or_default()
}

/// The whole comic: named otherwise, copied, deleted and brought back.
impl Comic {
    fn beside(&self, name: &str) -> PathBuf {
        self.folder.with_file_name(name)
    }

    /// The folder a name stands for beside this one, whatever its case: on Windows "book" is "Book".
    fn known(&self, name: &str) -> Option<String> {
        let comics = self.folder.parent()?;
        names_in(comics).into_iter().find(|there| there.to_lowercase() == name.to_lowercase())
    }

    /// Whether a comic can have this name. What is left in a folder of it with no pages goes to the bin.
    fn make_room(&self, name: &str) -> Result<(), Refused> {
        let Some(there) = self.known(name) else { return Ok(()) };
        let other = Comic::at(self.beside(&there));
        if !other.numbers().is_empty() {
            return Err(TAKEN);
        }
        // What can still be brought back there does not go for good unasked.
        if recycle::there() && names_in(&other.deleted()).iter().any(|name| name != "page.txt") && !recycle::takes(std::slice::from_ref(&other.folder)) {
            return Err(LEFT_THERE);
        }
        if recycle::delete_folder(&other.folder, recycle::there()) { Ok(()) } else { Err(STUCK) }
    }

    /// The first name no comic has: `name`, then with 2, 3 and on after it.
    fn free_name(&self, name: &str) -> String {
        let whole = |end: &str| name.chars().take(60 - end.len()).chain(end.chars()).collect::<String>();
        let taken = |name: &String| self.known(name).is_some_and(|there| !Comic::at(self.beside(&there)).numbers().is_empty());
        std::iter::once(whole("")).chain((2..).map(|number| whole(&format!("_{number}")))).find(|name| !taken(name)).unwrap_or_default()
    }

    /// The comic under another name: what it is called now.
    pub fn rename(&self, name: &str) -> Result<String, Refused> {
        if self.numbers().is_empty() {
            return Err(NO_COMIC);
        }
        let now = self.name();
        let next = slug(name);
        if self.known(&next).is_some_and(|there| there != now) {
            self.make_room(&next)?;
        }
        if next != now {
            let links = self.pictures.iter().map(|(id, number)| (id.clone(), Some(*number))).collect();
            whole(self.root(), &next, links, Some(&now), Some(&next), || std::fs::rename(&self.folder, self.beside(&next)).map_err(|_| STUCK))?;
        }
        Ok(next)
    }

    /// A copy of the comic with everything that opens its pages again: what it is called.
    pub fn copy(&self) -> Result<String, Refused> {
        if self.numbers().is_empty() {
            return Err(NO_COMIC);
        }
        let now = self.name();
        let name = self.free_name(&format!("{}_copy", now.chars().take(55).collect::<String>()));
        // Written beside the comics and put among them whole.
        let part = self.folder.parent().map(|comics| comics.with_file_name(format!("{}.part", token()))).ok_or(NOT_WRITTEN)?;
        let copied = tree(&self.folder, Path::new("")).into_iter().filter(|file| !file.starts_with("_deleted") && !file.starts_with("_debug")).try_for_each(|file| {
            let to = part.join(&file);
            std::fs::create_dir_all(to.parent().unwrap_or(&part)).and_then(|()| std::fs::copy(self.folder.join(&file), to)).map(|_| ())
        });
        let done = copied.map_err(|_| NOT_WRITTEN).and_then(|()| self.make_room(&name)).and_then(|()| std::fs::rename(&part, self.beside(&name)).map_err(|_| NOT_WRITTEN));
        if done.is_err() {
            let _ = std::fs::remove_dir_all(&part);
        }
        done.map(|()| name)
    }

    /// Whether the Recycle Bin takes the comic: as the one folder it goes as, however small its files are.
    pub fn fits_bin(&self) -> Result<bool, Refused> {
        if self.numbers().is_empty() { Err(NO_COMIC) } else { Ok(recycle::takes(std::slice::from_ref(&self.folder))) }
    }

    /// The comic deleted with all its files, into the Recycle Bin with `binned`, else for good: what
    /// brings it back on the page. As with a video (library/deleting.rs), a second name of each file
    /// stays aside for that, and the library's pictures of its pages are written down with it.
    pub fn bin(&self, binned: bool) -> Result<String, Refused> {
        if self.numbers().is_empty() {
            return Err(NO_COMIC);
        }
        let undo = token();
        let place = aside(self.folder.parent().and_then(Path::parent).ok_or(NOT_WRITTEN)?).join(&undo);
        let files = tree(&self.folder, Path::new(""));
        let note = json!({"name": self.name(), "pictures": self.pictures}).to_string();
        let kept = std::fs::create_dir_all(&place).is_ok() && std::fs::write(place.join("comic.txt"), note).is_ok() && linked(&files, &self.folder, &place.join("comic"));
        if !kept {
            let _ = std::fs::remove_dir_all(&place);
            return Err(NOT_WRITTEN);
        }
        let links = self.pictures.iter().map(|(id, _)| (id.clone(), None)).collect();
        let gone = whole(self.root(), &self.name(), links, Some(&self.name()), None, || {
            if recycle::delete_folder(&self.folder, binned) {
                return Ok(());
            }
            // Another program holds a part of it: whole again.
            linked(&files, &place.join("comic"), &self.folder);
            Err(STUCK)
        });
        if gone.is_err() {
            let _ = std::fs::remove_dir_all(&place);
            return gone.map(|()| undo);
        }
        let_go(place.parent().unwrap_or(&place));
        Ok(undo)
    }

    /// Whether it is the comic a first try is saved into, and nothing was put on its pages.
    pub fn blank(&self) -> bool {
        let empty = |value: &Value| match value {
            Value::Null => true,
            Value::String(text) => text.is_empty(),
            Value::Array(list) => list.is_empty(),
            Value::Object(map) => map.is_empty(),
            _ => false,
        };
        let numbers = self.numbers();
        self.folder.ends_with("comic") && !numbers.is_empty() && !self.deleted().is_dir() && numbers.into_iter().all(|number| {
            let Some(saved) = std::fs::read(self.edit(number)).ok().and_then(|text| serde_json::from_slice::<Value>(&text).ok()) else { return false };
            let (page, lettering) = (&saved["page"], &saved["lettering"]);
            page.is_object() && [&page["panels"], &page["print"], &lettering["pins"], &lettering["regions"], &lettering["texts"]["text"], &lettering["texts"]["caption"], &lettering["texts"]["sfx"]].into_iter().all(empty)
        })
    }
}

/// Pictures of the library and which page of the comic each is; none: of none any more.
pub type PagePictures = Vec<(String, Option<i64>)>;

/// A comic deleted, back in its place, or under a free name when another has taken its own: its
/// name. The library's pictures of its pages are of them again.
pub fn unbin(root: &Path, undo: &str) -> Result<String, Refused> {
    const NOTHING: Refused = (404, "It can no longer be brought back here. Look in the Recycle Bin.");
    if undo.len() != 32 || !undo.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(NOTHING);
    }
    let place = aside(root).join(undo);
    let note: Value = std::fs::read(place.join("comic.txt")).ok().and_then(|text| serde_json::from_slice(&text).ok()).ok_or(NOTHING)?;
    let was = Comic::new(root, note["name"].as_str().unwrap_or(""));
    let name = was.free_name(note["name"].as_str().unwrap_or("comic"));
    was.make_room(&name)?;
    std::fs::create_dir_all(root.join("comic-pages")).map_err(|_| NOT_WRITTEN)?;
    let links = note["pictures"].as_array().into_iter().flatten().filter_map(|one| Some((one[0].as_str()?.to_string(), one[1].as_i64()))).collect();
    whole(root, &name, links, None, Some(&name), || std::fs::rename(place.join("comic"), was.beside(&name)).map_err(|_| NOT_WRITTEN))?;
    let _ = std::fs::remove_dir_all(&place);
    Ok(name)
}

// ------------------------------------------------------------------ a change that was cut off

/// A change of a comic under way, in <data>/letter: written before the first file moves, taken away
/// when the library's pictures have followed. The engine looks whether it is there (comic_pages.py).
const MOVING: &str = "comics-moving.json";
/// The files of a page the engine is putting in their places, [[from, to], ...] (comic_pages.py).
const SAVING: &str = "comic-saving/ready.json";

/// Where a test ends the program in the middle of a change (NYXD_DIE_AT: the step's name).
#[cfg(test)]
fn stop_here(step: &str) {
    if std::env::var("NYXD_DIE_AT").is_ok_and(|at| at == step) {
        std::process::exit(77);
    }
}
#[cfg(not(test))]
fn stop_here(_step: &str) {}

/// The lock both programs hold while files of comics take their places: the engine when it puts a
/// saved page in, this one for every change. `root`: <data>/letter.
pub fn held(root: &Path) -> Result<Held, Refused> {
    let _ = std::fs::create_dir_all(root);
    let held = Held::take(root.join("comics.lock"));
    if held.sure() { Ok(held) } else { Err(STUCK) }
}

fn begin(root: &Path, change: &Value) -> Result<(), Refused> {
    crate::py::write_whole(&root.join(MOVING), &change.to_string()).map_err(|_| NOT_WRITTEN)
}

/// A whole comic changed by `work`: done when the folder `gone` is not there any more and `there` is.
fn whole(root: &Path, project: &str, links: PagePictures, gone: Option<&str>, there: Option<&str>, work: impl FnOnce() -> Result<(), Refused>) -> Result<(), Refused> {
    begin(root, &json!({"project": project, "links": links, "gone": gone, "there": there}))?;
    let done = work();
    if done.is_err() {
        let _ = std::fs::remove_file(root.join(MOVING));
    }
    done
}

/// Which page stands where the first one of these goes from: a sum of what opens it again.
fn mark(renames: &[(PathBuf, PathBuf)]) -> Option<String> {
    let (page, _) = renames.iter().find(|(from, _)| from.extension().is_some_and(|ending| ending == "json"))?;
    Some(format!("{:x}", md5::Md5::digest(std::fs::read(page).ok()?)))
}

/// The files of pages a program that stopped left under the names they have in between.
fn stray(root: &Path) -> Vec<(PathBuf, i64)> {
    let mut found = Vec::new();
    for name in names_in(&root.join("comic-pages")) {
        let comic = root.join("comic-pages").join(name);
        for (folder, ending) in [(comic.clone(), ".png"), (comic.join("_edit"), ".json")] {
            for name in names_in(&folder) {
                let number = name.strip_prefix("~page_").and_then(|rest| rest.strip_suffix(ending)).and_then(|number| number.parse().ok());
                if let Some(number) = number.filter(|_| folder.join(&name).is_file()) {
                    found.push((comic.clone(), number));
                }
            }
        }
    }
    found.sort();
    found.dedup();
    found
}

/// Whether a change was cut off.
pub fn unsettled(root: &Path) -> bool {
    root.join(MOVING).is_file() || root.join(SAVING).is_file() || !stray(root).is_empty()
}

/// What a change left to be done: the files of a saved page and of pages that were moving are put in
/// their places, and `link` tells the library which page of the comic its pictures are of. Asked
/// before every change and after it, with the lock held (`held`).
pub fn settle(root: &Path, link: &mut dyn FnMut(&str, &PagePictures) -> bool) -> Result<(), Refused> {
    if let Some(ready) = read(&root.join(SAVING)) {
        for (from, to) in pairs(root, &ready["files"]) {
            if from.is_file() {
                std::fs::create_dir_all(to.parent().unwrap_or(root)).and_then(|()| std::fs::rename(&from, &to)).map_err(|_| STUCK)?;
            }
        }
        let _ = std::fs::remove_file(root.join(SAVING));
        let _ = std::fs::remove_dir_all(root.join("comic-saving"));
    }
    let path = root.join(MOVING);
    if let Some(change) = read(&path) {
        let done = match change.get("moves") {
            Some(moves) => go_on(&pairs(root, moves), change["mark"].as_str())?,
            None => {
                let there = names_in(&root.join("comic-pages"));
                let stands = |key: &str| change[key].as_str().map(|name| there.iter().any(|one| one == name));
                stands("gone") != Some(true) && stands("there") != Some(false)
            }
        };
        let links: PagePictures = change["links"].as_array().into_iter().flatten().filter_map(|one| Some((one[0].as_str()?.to_string(), one[1].as_i64()))).collect();
        if done && !links.is_empty() && !link(change["project"].as_str().unwrap_or(""), &links) {
            return Err(STUCK);
        }
        let _ = std::fs::remove_file(&path);
    }
    // Left by a version that did not write down what it was doing.
    for (folder, number) in stray(root) {
        let comic = Comic::at(folder);
        let waiting = |file: PathBuf| aside_name(&file).is_file().then(|| (aside_name(&file), file));
        let files = [waiting(comic.picture(number)), waiting(comic.edit(number))];
        let taken = files.iter().flatten().any(|(_, home)| home.exists());
        let place = if taken { comic.free().ok() } else { Some(number) };
        let Some(place) = place else { continue };
        for ((from, _), to) in files.iter().zip([comic.picture(place), comic.edit(place)]).filter_map(|(file, to)| Some((file.as_ref()?, to))) {
            let _ = std::fs::rename(from, to);
        }
    }
    Ok(())
}

/// The rest of `rename_all`, cut off at any place: whether anything of it was done.
fn go_on(renames: &[(PathBuf, PathBuf)], begun: Option<&str>) -> Result<bool, Refused> {
    let waits: Vec<bool> = renames.iter().map(|(from, _)| aside_name(from).is_file()).collect();
    if !waits.contains(&true) {
        // All of it, or nothing: the first page still stands under its old number.
        return Ok(begun.is_none() || mark(renames).as_deref() != begun);
    }
    if waits[0] {
        for ((from, _), _) in renames.iter().zip(&waits).filter(|(_, waits)| !**waits) {
            std::fs::rename(from, aside_name(from)).map_err(|_| STUCK)?;
        }
    }
    for (from, to) in renames {
        if aside_name(from).is_file() {
            std::fs::rename(aside_name(from), to).map_err(|_| STUCK)?;
        }
    }
    Ok(true)
}

fn read(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// [[from, to], ...] of a file in `root`, both within it.
fn pairs(root: &Path, listed: &Value) -> Vec<(PathBuf, PathBuf)> {
    let file = |name: &Value| name.as_str().map(|name| root.join(name)).filter(|file| !file.components().any(|part| part == std::path::Component::ParentDir));
    listed.as_array().into_iter().flatten().filter_map(|pair| Some((file(&pair[0])?, file(&pair[1])?))).collect()
}

/// Where the deleted comics stay for Undo; `root`: <data>/letter.
fn aside(root: &Path) -> PathBuf {
    root.with_file_name("tmp").join("deleted-comics")
}

/// At a start of the server: no page is left that could undo a deletion.
pub fn clear_aside(data: &Path) {
    let _ = std::fs::remove_dir_all(aside(&data.join("letter")));
}

/// The oldest deletions let go, the newest KEPT_ASIDE left.
fn let_go(folder: &Path) {
    let mut dated: Vec<_> = std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| (entry.metadata().and_then(|about| about.modified()).ok(), entry.path())).collect();
    dated.sort();
    for (_, old) in dated.iter().take(dated.len().saturating_sub(KEPT_ASIDE)) {
        let _ = std::fs::remove_dir_all(old);
    }
}

/// The files under a folder, each by its path within it.
fn tree(folder: &Path, within: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(folder.join(within)).into_iter().flatten().flatten() {
        let path = within.join(entry.file_name());
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => found.extend(tree(folder, &path)),
            Ok(kind) if kind.is_file() => found.push(path),
            _ => {}
        }
    }
    found
}

/// These files of one folder in another too, by a second name for each or a copy; what is there stays.
fn linked(files: &[PathBuf], from: &Path, to: &Path) -> bool {
    files.iter().all(|file| {
        let (from, to) = (from.join(file), to.join(file));
        to.is_file() || (to.parent().is_some_and(|folder| std::fs::create_dir_all(folder).is_ok()) && (std::fs::hard_link(&from, &to).is_ok() || std::fs::copy(&from, &to).is_ok()))
    })
}

fn names_in(folder: &Path) -> Vec<String> {
    std::fs::read_dir(folder).map(|entries| entries.filter_map(Result::ok).map(|entry| entry.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

/// The name a file has between its old one and its new one.
fn aside_name(file: &Path) -> PathBuf {
    file.with_file_name(format!("~{}", file.file_name().unwrap_or_default().to_string_lossy()))
}

/// Renames all of them or none: first aside, so that two pages can change places, then to their
/// new names. What was done is taken back when one fails.
fn rename_all(pairs: &[(PathBuf, PathBuf)]) -> Result<(), Refused> {
    let steps: Vec<(PathBuf, PathBuf)> = pairs
        .iter()
        .map(|(from, _)| (from.clone(), aside_name(from)))
        .chain(pairs.iter().map(|(from, to)| (aside_name(from), to.clone())))
        .collect();
    for (at, (from, to)) in steps.iter().enumerate() {
        if std::fs::rename(from, to).is_err() {
            for (from, to) in steps[..at].iter().rev() {
                let _ = std::fs::rename(to, from);
            }
            return Err(NOT_WRITTEN);
        }
        stop_here(&format!("step {}", at + 1));
    }
    Ok(())
}

/// A text of a PDF in any alphabet: UTF-16 in hexadecimal.
fn pdf_text(text: &str) -> String {
    let units: String = text.encode_utf16().map(|unit| format!("{unit:04X}")).collect();
    format!("<FEFF{units}>")
}

/// A PDF of whole-page pictures, each a JPEG at full colour. `print`: the paper they are for and
/// the title; the pages then have that size to the hundredth of a point, say where they are cut,
/// and carry the sRGB profile.
fn pdf(pages: impl ExactSizeIterator<Item = Result<Vec<u8>, Refused>>, print: Option<(&Paper, &str)>) -> Result<Vec<u8>, Refused> {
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
    let profile = 3 + count * 3; // after the pages, and after it what the file says of itself
    let colours = if print.is_some() { format!("[/ICCBased {profile} 0 R]") } else { "/DeviceRGB".into() };
    for (at, data) in pages.enumerate() {
        let opened = pictures::open(&data?).ok_or(NOT_READ)?;
        let jpeg = pictures::jpeg_sampled(&opened.rgb, if print.is_some() { PRINT_QUALITY } else { READ_QUALITY }, true);
        if jpeg.is_empty() {
            return Err(NOT_WRITTEN);
        }
        let (across, down) = (opened.rgb.width, opened.rgb.height);
        let (mut width, mut height) = (f64::from(across) * 72.0 / DPI, f64::from(down) * 72.0 / DPI);
        let mut boxes = String::new();
        if let Some((paper, _)) = print {
            let asked = paper.pixels();
            if (f64::from(across) - asked.0).abs() > 1.0 || (f64::from(down) - asked.1).abs() > 1.0 {
                return Err((409, "A page's picture is not of the size chosen for it. Open that page and save it again."));
            }
            let points = |mm: f64| mm / MM * 72.0;
            let bleed = points(paper.bleed);
            let (right, top) = (bleed + points(paper.cut.0), bleed + points(paper.cut.1));
            (width, height) = (right + bleed, top + bleed);
            boxes = format!(" /BleedBox [0 0 {width:.2} {height:.2}] /TrimBox [{bleed:.2} {bleed:.2} {right:.2} {top:.2}]");
        }
        let first = 3 + at * 3;
        object(
            &mut out,
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width:.2} {height:.2}]{boxes} /Contents {} 0 R /Resources << /XObject << /Page {} 0 R >> >> >>",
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
                "<< /Type /XObject /Subtype /Image /Width {across} /Height {down} /ColorSpace {colours} /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>",
                jpeg.len()
            ),
            Some(&jpeg),
        );
    }
    let mut about = String::new();
    if let Some((_, title)) = print {
        let icc = crate::srgb::profile();
        object(&mut out, format!("<< /N 3 /Alternate /DeviceRGB /Length {} >>", icc.len()), Some(&icc));
        let now = chrono::Local::now();
        let zone = now.format("%z").to_string(); // +0300, a PDF writes +03'00'
        let date = format!("{}{}'{}'", now.format("D:%Y%m%d%H%M%S"), &zone[..3], &zone[3..]);
        object(&mut out, format!("<< /Title {} /Producer (NyxDiffusion) /CreationDate ({date}) /Trapped /False >>", pdf_text(title)), None);
        let id = format!("{:x}", md5::Md5::digest(&out));
        about = format!(" /Info {} 0 R /ID [<{id}> <{id}>]", profile + 1);
    }
    let table = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", places.len() + 1).as_bytes());
    for place in &places {
        out.extend_from_slice(format!("{place:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R{about} >>\nstartxref\n{table}\n%%EOF\n", places.len() + 1).as_bytes());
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

    /// What the library is told after a change.
    fn links(comic: &Comic) -> PagePictures {
        let mut told = Vec::new();
        settle(comic.root(), &mut |project, links| {
            assert_eq!(project, comic.name());
            told.extend(links.iter().cloned());
            true
        })
        .unwrap();
        assert!(!unsettled(comic.root()));
        told
    }

    /// [SAFE-009] A page of which only the picture was left was written over by a copy of another one.
    #[test]
    fn a_picture_left_alone_is_no_ones_place() {
        let (_kept, comic) = comic("alone", &[1, 2, 3]);
        std::fs::remove_file(comic.edit(2)).unwrap();
        let alone = || std::fs::read_to_string(comic.picture(2)).unwrap();
        assert_eq!(comic.duplicate(1).unwrap(), (3, Moved::from([(3, 4)])));
        assert_eq!((reads(&comic), alone()), (vec!["1".to_string(), "1".into(), "3".into()], "2".to_string()));
        assert_eq!(comic.arrange(&[4, 3, 1]).unwrap(), Moved::from([(4, 1), (1, 4)]));
        assert_eq!((reads(&comic), alone()), (vec!["3".to_string(), "1".into(), "1".into()], "2".to_string()));
        comic.delete(1).unwrap();
        comic.restore().unwrap();
        assert_eq!((reads(&comic), alone()), (vec!["3".to_string(), "1".into(), "1".into()], "2".to_string()));
    }

    const CHANGES: [&str; 4] = ["arrange", "delete", "restore", "duplicate"];

    /// Three pages, the third brought in for "restore" from what was deleted last.
    fn begun(name: &str, what: &str) -> (Kept, Comic) {
        let (kept, comic) = comic(name, &[1, 2, 3]);
        if what == "restore" {
            comic.delete(1).unwrap();
            settle(comic.root(), &mut |_, _| true).unwrap();
        }
        (kept, comic)
    }

    /// Each picture is of the page that holds its name.
    fn followed(comic: Comic) -> Comic {
        let pictures = comic.numbers().into_iter().map(|number| (std::fs::read_to_string(comic.edit(number)).unwrap(), number)).collect();
        comic.with(pictures)
    }

    fn changed(comic: &Comic, what: &str) {
        match what {
            "arrange" => comic.arrange(&[3, 1, 2]).map(|_| ()),
            "delete" => comic.delete(1).map(|_| ()),
            "restore" => comic.restore().map(|_| ()),
            _ => comic.duplicate(1).map(|_| ()),
        }
        .unwrap();
    }

    /// Not a test by itself: the program that is stopped (`a_change_cut_off_at_any_step_is_finished`).
    #[test]
    #[ignore]
    fn change_and_stop() {
        let Ok(folder) = std::env::var("NYXD_COMIC") else { return };
        changed(&followed(Comic::at(PathBuf::from(folder))), &std::env::var("NYXD_CHANGE").unwrap());
    }

    fn stopped(comic: &Comic, what: &str, step: &str) -> bool {
        let done = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "comics::tests::change_and_stop", "--ignored"])
            .envs([("NYXD_COMIC", comic.folder.as_os_str()), ("NYXD_CHANGE", what.as_ref()), ("NYXD_DIE_AT", step.as_ref())])
            .output()
            .unwrap();
        assert!(matches!(done.status.code(), Some(0 | 77)), "{}", String::from_utf8_lossy(&done.stdout));
        done.status.code() == Some(77)
    }

    /// [SAFE-017] A program that stopped while pages changed places left them under names in between,
    /// out of the comic, and the library's pictures with the numbers of before.
    #[test]
    fn a_change_cut_off_at_any_step_is_finished() {
        std::thread::scope(|scope| {
            for what in CHANGES {
                scope.spawn(move || {
                    for step in (0..).map(|at| if at == 0 { "written".to_string() } else { format!("step {at}") }) {
                        let (_kept, comic) = begun(&format!("cut-{what}"), what);
                        let comic = followed(comic);
                        let was = comic.pictures.clone();
                        if !stopped(&comic, what, &step) {
                            assert!(step.len() == 6 && step.as_str() > "step 4" || step.len() > 6, "{what}: {step}");
                            break;
                        }
                        let mut now: BTreeMap<String, Option<i64>> = was.iter().map(|(id, number)| (id.clone(), Some(*number))).collect();
                        now.extend(links(&comic));
                        let wanted: &[&str] = match (what, step.as_str()) {
                            ("arrange", "written") => &["1", "2", "3"],
                            ("restore", "written") => &["2", "3"],
                            ("duplicate", "written") => &["1", "2", "3", "1"], // the copy is there, at the end
                            ("arrange", _) => &["3", "1", "2"],
                            ("delete", _) if step != "written" => &["2", "3"],
                            ("duplicate", _) => &["1", "1", "2", "3"],
                            _ => &["1", "2", "3"],
                        };
                        assert_eq!(reads(&comic), wanted, "{what}: {step}");
                        for (id, number) in now {
                            match number {
                                Some(number) => assert_eq!(std::fs::read_to_string(comic.edit(number)).unwrap(), id, "{what}: {step}"),
                                None => assert!(!wanted.contains(&id.as_str()), "{what}: {step}"),
                            }
                        }
                    }
                });
            }
        });
    }

    /// [SAFE-017] A page and its copy cannot be told apart, and the pictures follow all the same.
    #[test]
    fn the_same_page_twice_changes_places_with_its_pictures() {
        let (_kept, comic) = comic("twins", &[1]);
        comic.duplicate(1).unwrap();
        assert!(links(&comic).is_empty());
        let comic = comic.with(vec![("a".into(), 1), ("b".into(), 2)]);
        comic.arrange(&[2, 1]).unwrap();
        assert_eq!(links(&comic), [("a".into(), Some(2)), ("b".into(), Some(1))]);
    }

    /// [SAFE-017] As 0.1.1 left it, with nothing written down: no page is lost and none written over.
    #[test]
    fn pages_an_older_version_left_half_way_are_in_the_comic_again() {
        for at in 1..=12 {
            let (_kept, comic) = comic("older", &[1, 2, 3]);
            assert!(stopped(&comic, "arrange", &format!("step {at}")));
            std::fs::remove_file(comic.root().join(MOVING)).unwrap();
            assert!(links(&comic).is_empty());
            let read = |file: PathBuf| std::fs::read_to_string(file).ok();
            let (mut pages, mut pictures): (Vec<_>, Vec<_>) = (1..9).map(|number| (read(comic.edit(number)), read(comic.picture(number)))).unzip();
            pages.sort();
            pictures.sort();
            let all = ["1", "2", "3"].map(|text| Some(text.to_string()));
            assert_eq!((&pages[5..], &pictures[5..]), (&all[..], &all[..]), "step {at}");
        }
    }

    /// [SAFE-017] The library could not be written: the numbers it had stayed with it for good.
    #[test]
    fn a_library_that_cannot_be_written_is_told_later() {
        let (_kept, book) = comic("later", &[1, 2]);
        let book = book.with(vec![("a".into(), 1)]);
        book.arrange(&[2, 1]).unwrap();
        assert_eq!(settle(book.root(), &mut |_, _| false).unwrap_err(), STUCK);
        assert!(unsettled(book.root()));
        assert_eq!(links(&book), [("a".into(), Some(2))]);
        // The whole comic too, whatever was done with it.
        let book = book.with(vec![("a".into(), 2)]);
        for to in ["my BOOK", "Other"] {
            let from = Comic::at(book.beside(&names_in(book.folder.parent().unwrap())[0])).with(book.pictures.clone());
            let next = Comic::at(book.beside(&from.rename(to).unwrap()));
            assert!(settle(next.root(), &mut |_, _| false).is_err());
            assert_eq!(links(&next), [("a".into(), Some(2))]);
        }
        let other = Comic::at(book.beside("Other")).with(book.pictures.clone());
        let undo = other.bin(false).unwrap();
        assert_eq!(links(&other), [("a".into(), None)]);
        assert_eq!(unbin(other.root(), &undo).unwrap(), "Other");
        assert_eq!(links(&other), [("a".into(), Some(2))]);
        // Written down, and stopped before anything was done: nothing is told.
        begin(other.root(), &json!({"project": "New", "links": [["a", 1]], "gone": "Other", "there": "New"})).unwrap();
        assert!(links(&other).is_empty());
        // The engine stopped while it put a saved page in its place.
        let ready = other.root().join("comic-saving");
        std::fs::create_dir_all(&ready).unwrap();
        for (name, text) in [("a.png", "new"), ("a.json", "new")] {
            std::fs::write(ready.join(name), text).unwrap();
        }
        let files = json!([["comic-saving/gone.png", "comic-pages/Other/page_09.png"], ["comic-saving/a.png", "comic-pages/Other/page_01.png"], ["comic-saving/a.json", "comic-pages/Other/_edit/page_01.json"], ["comic-saving/a.json", "../../up"]]);
        std::fs::write(ready.join("ready.json"), json!({"files": files}).to_string()).unwrap();
        assert!(links(&other).is_empty());
        assert_eq!(reads(&other)[0], "new");
        assert!(!ready.exists());
    }

    /// [SAFE-001] No page moves while the engine puts one in its place, and the other way round.
    #[test]
    fn one_program_at_a_time_changes_a_comic() {
        let (_kept, book) = comic("held", &[1]);
        let mine = held(book.root()).unwrap();
        let root = book.root().to_path_buf();
        let other = std::thread::spawn(move || {
            let waited = std::time::Instant::now();
            held(&root).map(|_| waited.elapsed().as_millis() >= 150)
        });
        std::thread::sleep(std::time::Duration::from_millis(250));
        drop(mine);
        assert_eq!(other.join().unwrap(), Ok(true));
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
        assert_eq!(comic.delete(1).unwrap(), Moved::from([(2, 1), (4, 2)]));
        let comic = comic.with(vec![("a".into(), 1), ("b".into(), 1), ("c".into(), 2)]);
        assert_eq!(comic.delete(1).unwrap(), Moved::from([(2, 1)]));
        assert_eq!(links(&comic), [("a".into(), None), ("b".into(), None), ("c".into(), Some(1))]);
        let comic = comic.with(vec![("c".into(), 1)]);
        assert_eq!(reads(&comic), ["4"]);
        assert_eq!(names_in(&comic.folder.join("_debug")).len(), 0);
        assert_eq!(comic.restore().unwrap(), (1, Moved::from([(1, 2)])));
        assert_eq!(links(&comic), [("c".into(), Some(2)), ("a".into(), Some(1)), ("b".into(), Some(1))]);
        assert_eq!(reads(&comic), ["2", "4"]);
        assert_eq!(comic.restore().unwrap_err().0, 404); // only the last one is kept
        assert_eq!(comic.delete(7).unwrap_err().0, 404);
        // The last page of a comic goes and comes back too.
        comic.delete(1).unwrap();
        comic.delete(1).unwrap();
        assert!(comic.numbers().is_empty());
        assert_eq!(comic.restore().unwrap().0, 1);
        assert_eq!(reads(&comic), ["4"]);
    }

    #[test]
    fn a_comic_takes_another_name_and_never_the_place_of_another() {
        let (_kept, comic) = comic("rename", &[1, 2]);
        let other = Comic::at(comic.beside("Other"));
        std::fs::create_dir_all(other.folder.join("_edit")).unwrap();
        std::fs::write(other.edit(1), "other").unwrap();
        for taken in ["Other", "other", "OTHER!"] {
            assert_eq!(comic.rename(taken).unwrap_err(), TAKEN);
        }
        assert_eq!(comic.rename("My book").unwrap(), "My_book");
        // By the case alone, also where both are one folder.
        assert_eq!(comic.rename("my BOOK").unwrap(), "my_BOOK");
        assert!(names_in(comic.folder.parent().unwrap()).contains(&"my_BOOK".to_string()));
        let comic = Comic::at(comic.beside("my_BOOK"));
        assert_eq!(comic.rename("Книга 2").unwrap(), "Книга_2");
        assert_eq!(comic.rename("Again").unwrap_err(), NO_COMIC);
        assert_eq!(reads(&Comic::at(comic.beside("Книга_2"))), ["1", "2"]);
        assert_eq!(std::fs::read_to_string(other.edit(1)).unwrap(), "other");
    }

    #[test]
    fn a_copy_of_a_comic_has_its_pages_and_their_pictures() {
        let (_kept, comic) = comic("whole", &[1, 2, 3]);
        std::fs::create_dir_all(comic.folder.join("_edit").join("sources")).unwrap();
        std::fs::write(comic.folder.join("_edit").join("sources").join("a.png"), "a").unwrap();
        comic.delete(3).unwrap();
        assert!(links(&comic).is_empty());
        assert_eq!(comic.copy().unwrap(), "My_book_copy");
        assert_eq!(comic.copy().unwrap(), "My_book_copy_2");
        let copy = Comic::at(comic.beside("My_book_copy"));
        assert_eq!(reads(&copy), ["1", "2"]);
        assert_eq!(std::fs::read_to_string(copy.folder.join("_edit").join("sources").join("a.png")).unwrap(), "a");
        assert!(!copy.deleted().exists());
        std::fs::write(copy.edit(1), "changed").unwrap();
        assert_eq!(std::fs::read_to_string(comic.edit(1)).unwrap(), "1");
        assert_eq!(Comic::at(comic.beside("None")).copy().unwrap_err(), NO_COMIC);
        let long = Comic::at(comic.beside(&"x".repeat(60)));
        std::fs::rename(&copy.folder, &long.folder).unwrap();
        assert_eq!(long.copy().unwrap().len(), 60);
        assert_eq!(names_in(comic.folder.parent().unwrap().parent().unwrap()), ["comic-pages"]); // nothing left beside
    }

    #[test]
    fn only_the_first_comic_with_nothing_in_it_is_blank() {
        let (_kept, book) = comic("blank", &[]);
        let first = Comic::at(book.beside("comic"));
        std::fs::create_dir_all(first.folder.join("_edit")).unwrap();
        assert!(!first.blank()); // no pages: nothing to take away
        let empty = json!({"page": {"size": [10, 20], "panels": {}}, "lettering": {"pins": {}, "regions": [], "texts": {"text": "", "caption": "", "sfx": ""}, "settings": {"font": "A"}}});
        std::fs::write(first.edit(1), empty.to_string()).unwrap();
        std::fs::write(book.edit(1), empty.to_string()).unwrap();
        assert_eq!((first.blank(), book.blank()), (true, false));
        for (part, key, value) in [("page", "panels", json!({"1": {}})), ("page", "print", json!({"dpi": 300})), ("lettering", "regions", json!([{}])), ("lettering", "texts", json!({"text": "Hi"}))] {
            let mut page = empty.clone();
            page[part][key] = value;
            std::fs::write(first.edit(2), page.to_string()).unwrap();
            assert!(!first.blank(), "{key}");
        }
        std::fs::write(first.edit(2), "{ cut").unwrap();
        assert!(!first.blank());
    }

    fn written(comic: &Comic, format: &str) -> Result<Vec<u8>, Refused> {
        let mut out = std::io::Cursor::new(Vec::new());
        comic.export(format, &mut out).map(|()| out.into_inner())
    }

    #[test]
    fn a_comic_is_written_out_in_its_order() {
        let (_kept, comic) = comic("export", &[1, 3]);
        assert_eq!(written(&comic, "cbz").map(|_| ()), Ok(()));
        assert_eq!(written(&comic, "pdf").unwrap_err().0, 500); // no pictures in these files
        for (number, size) in [(1, (30, 40)), (3, (50, 20))] {
            let picture = pictures::Pixels::new(size.0, size.1, 3, vec![200; (size.0 * size.1 * 3) as usize]);
            std::fs::write(comic.picture(number), pictures::png(&picture, &[])).unwrap();
        }
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(written(&comic, "zip").unwrap())).unwrap();
        assert_eq!((0..archive.len()).map(|at| archive.by_index(at).unwrap().name().unwrap().to_string()).collect::<Vec<_>>(), ["page_001.png", "page_002.png"]);
        let made = written(&comic, "pdf").unwrap();
        let text = String::from_utf8_lossy(&made);
        assert!(text.contains("/Count 2 /Kids [3 0 R 6 0 R]") && text.contains("/MediaBox [0 0 14.40 19.20]") && text.contains("/MediaBox [0 0 24.00 9.60]"));
        // Every place in the table is where its object starts.
        let table: usize = text.rsplit("startxref\n").next().unwrap().lines().next().unwrap().parse().unwrap();
        let rows = String::from_utf8_lossy(&made[table..]).into_owned();
        for (at, row) in rows.lines().skip(3).take(8).enumerate() {
            let place: usize = row[..10].parse().unwrap();
            assert!(made[place..].starts_with(format!("{} 0 obj", at + 1).as_bytes()), "{row}");
        }
        assert!(!text.contains("TrimBox") && !text.contains("ICCBased") && !text.contains("/Info"));
        assert_eq!(written(&comic, "exe").unwrap_err().0, 400);
        assert!(comic.thumb(3).is_some() && comic.thumb(2).is_none());
        std::fs::remove_file(comic.picture(1)).unwrap();
        assert_eq!(written(&comic, "zip").unwrap_err().0, 500);
    }

    #[test]
    fn letter_028_pages_without_some_letters_are_told() {
        let (_kept, comic) = comic("left-out", &[1, 3, 4, 7]);
        assert!(comic.left_out().is_empty());
        for (number, letters) in [(1, json!("𓀀")), (3, json!("")), (4, json!(7)), (7, json!("𓀀𓀁"))] {
            std::fs::write(comic.edit(number), json!({"page": {}, "left_out": letters}).to_string()).unwrap();
        }
        assert_eq!(comic.left_out(), vec![1, 4]);
    }

    /// A page saved with this print size, its picture drawn at it.
    fn printed(comic: &Comic, number: i64, print: Value, dpi: Option<f64>) {
        let mut saved = json!({"version": 1, "page": {"print": print}});
        if let Some(dpi) = dpi {
            saved["print_dpi"] = json!(dpi);
        }
        let (width, height) = Paper::of(&saved).map_or((30, 40), |paper| (paper.pixels().0 as u32, paper.pixels().1 as u32));
        std::fs::write(comic.edit(number), saved.to_string()).unwrap();
        std::fs::write(comic.picture(number), pictures::png(&pictures::Pixels::new(width, height, 3, vec![90; (width * height * 3) as usize]), &[])).unwrap();
    }

    #[test]
    fn a_comic_for_print_has_the_size_it_is_cut_to_and_its_bleed() {
        // The canvas of each common size, as the page works it out too (pageLayout.ts).
        for (cut, bleed, pixels) in [((168.275, 260.35), 3.175, (2063.0, 3150.0)), ((148.0, 210.0), 3.0, (1819.0, 2551.0)), ((182.0, 257.0), 3.0, (2220.0, 3106.0)), ((210.0, 297.0), 3.0, (2551.0, 3579.0)), ((210.0, 210.0), 3.0, (2551.0, 2551.0))] {
            assert_eq!(Paper { cut, bleed, dpi: 300.0 }.pixels(), pixels);
        }
        let (_kept, comic) = comic("print", &[1, 2]);
        let a5 = json!({"trim": [148, 210], "bleed": 3, "dpi": 300});
        printed(&comic, 1, a5.clone(), Some(187.4));
        printed(&comic, 2, a5.clone(), Some(300.0));
        let made = comic.print().unwrap_or_else(|why| panic!("{why:?}"));
        assert_eq!(made.small, [(1, 187)]);
        let text = String::from_utf8_lossy(&made.pdf);
        assert_eq!(text.matches("/MediaBox [0 0 436.54 612.28] /BleedBox [0 0 436.54 612.28] /TrimBox [8.50 8.50 428.03 603.78]").count(), 2);
        assert_eq!(text.matches("/ColorSpace [/ICCBased 9 0 R]").count(), 2);
        assert!(text.contains("/Info 10 0 R") && text.contains("/Title <FEFF004D0079005F0062006F006F006B>"));
        let table: usize = text.rsplit("startxref\n").next().unwrap().lines().next().unwrap().parse().unwrap();
        let rows = String::from_utf8_lossy(&made.pdf[table..]).into_owned();
        for (at, row) in rows.lines().skip(3).take(10).enumerate() {
            let place: usize = row[..10].parse().unwrap();
            assert!(made.pdf[place..].starts_with(format!("{} 0 obj", at + 1).as_bytes()), "{row}");
        }
    }

    #[test]
    fn pages_without_a_print_size_or_of_another_are_named() {
        let (_kept, comic) = comic("mixed", &[1, 2, 3]);
        assert_eq!(Comic::new(&comic.folder, "none").print().map(|_| ()).unwrap_err().0, 404);
        let a5 = json!({"trim": [148, 210], "bleed": 3, "dpi": 300});
        printed(&comic, 1, a5.clone(), None);
        printed(&comic, 3, Value::Null, None);
        let why = comic.print().map(|_| ()).unwrap_err(); // page 2 holds no page at all
        assert!(why.0 == 400 && why.1.contains(": 2, 3."), "{why:?}");
        // Numbers no paper has are no print size.
        for wrong in [json!({"trim": [148], "bleed": 3, "dpi": 300}), json!({"trim": [0, 210], "bleed": 3, "dpi": 300}), json!({"trim": [148, 9000], "bleed": 3, "dpi": 300}), json!({"trim": [148, 210], "bleed": -3, "dpi": 300}), json!({"trim": [148, 210], "bleed": 3, "dpi": 0})] {
            assert_eq!(Paper::of(&json!({"page": {"print": wrong}})), None);
        }
        printed(&comic, 2, a5.clone(), None);
        printed(&comic, 3, json!({"trim": [148, 210], "bleed": 5, "dpi": 300}), None);
        let why = comic.print().map(|_| ()).unwrap_err();
        assert!(why.0 == 400 && why.1.contains(": 3."), "{why:?}");
        // The picture on the disk is not the one the page speaks of.
        printed(&comic, 3, a5, None);
        std::fs::write(comic.picture(3), pictures::png(&pictures::Pixels::new(30, 40, 3, vec![90; 3600]), &[])).unwrap();
        assert_eq!(comic.print().map(|_| ()).unwrap_err().0, 409);
    }
}
