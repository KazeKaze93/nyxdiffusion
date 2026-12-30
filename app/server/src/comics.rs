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

use md5::Digest;
use serde_json::{json, Value};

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
const NOT_WRITTEN: Refused = (500, "The pages could not be written.");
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

    /// Whether the page under a number is still the one the strip showed (`stands` of `letter_page_saved`).
    pub fn still(&self, number: i64, seen: &str) -> Result<(), Refused> {
        if seen.is_empty() || !self.edit(number).is_file() || stands(&self.edit(number)) == seen { Ok(()) } else { Err(REPLACED) }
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

    /// The whole comic as one file: "pdf", or its PNG pages in a "cbz" or a "zip".
    pub fn export(&self, format: &str) -> Result<Vec<u8>, Refused> {
        let files: Vec<PathBuf> = self.numbers().into_iter().map(|number| self.picture(number)).collect();
        if files.is_empty() {
            return Err((404, "The comic has no pages yet."));
        }
        let read = |file: &PathBuf| std::fs::read(file).map_err(|_| NOT_READ);
        match format {
            "pdf" => pdf(files.iter().map(read), None),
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
        let other = Comic { folder: self.beside(&there) };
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
        let taken = |name: &String| self.known(name).is_some_and(|there| !Comic { folder: self.beside(&there) }.numbers().is_empty());
        std::iter::once(whole("")).chain((2..).map(|number| whole(&format!("_{number}")))).find(|name| !taken(name)).unwrap_or_default()
    }

    /// The comic under another name: what it is called now.
    pub fn rename(&self, name: &str) -> Result<String, Refused> {
        if self.numbers().is_empty() {
            return Err(NO_COMIC);
        }
        let now = self.folder.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let next = slug(name);
        if self.known(&next).is_some_and(|there| there != now) {
            self.make_room(&next)?;
        }
        if next != now {
            std::fs::rename(&self.folder, self.beside(&next)).map_err(|_| STUCK)?;
        }
        Ok(next)
    }

    /// A copy of the comic with everything that opens its pages again: what it is called.
    pub fn copy(&self) -> Result<String, Refused> {
        if self.numbers().is_empty() {
            return Err(NO_COMIC);
        }
        let now = self.folder.file_name().unwrap_or_default().to_string_lossy().into_owned();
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
    /// stays aside for that. `pictures`: the library's pictures of its pages, written down with it.
    pub fn bin(&self, pictures: &[(String, i64)], binned: bool) -> Result<String, Refused> {
        if self.numbers().is_empty() {
            return Err(NO_COMIC);
        }
        let undo = token();
        let place = aside(self.folder.parent().and_then(Path::parent).ok_or(NOT_WRITTEN)?).join(&undo);
        let files = tree(&self.folder, Path::new(""));
        let note = json!({"name": self.folder.file_name().unwrap_or_default().to_string_lossy(), "pictures": pictures}).to_string();
        let kept = std::fs::create_dir_all(&place).is_ok() && std::fs::write(place.join("comic.txt"), note).is_ok() && linked(&files, &self.folder, &place.join("comic"));
        if !kept {
            let _ = std::fs::remove_dir_all(&place);
            return Err(NOT_WRITTEN);
        }
        if !recycle::delete_folder(&self.folder, binned) {
            // Another program holds a part of it: whole again.
            linked(&files, &place.join("comic"), &self.folder);
            let _ = std::fs::remove_dir_all(&place);
            return Err(STUCK);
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
/// name, and the library's pictures of its pages.
pub fn unbin(root: &Path, undo: &str) -> Result<(String, PagePictures), Refused> {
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
    std::fs::rename(place.join("comic"), was.beside(&name)).map_err(|_| NOT_WRITTEN)?;
    let _ = std::fs::remove_dir_all(&place);
    let pictures = note["pictures"].as_array().into_iter().flatten().filter_map(|one| Some((one[0].as_str()?.to_string(), one[1].as_i64()))).collect();
    Ok((name, pictures))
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
    fn a_comic_takes_another_name_and_never_the_place_of_another() {
        let (_kept, comic) = comic("rename", &[1, 2]);
        let other = Comic { folder: comic.beside("Other") };
        std::fs::create_dir_all(other.folder.join("_edit")).unwrap();
        std::fs::write(other.edit(1), "other").unwrap();
        for taken in ["Other", "other", "OTHER!"] {
            assert_eq!(comic.rename(taken).unwrap_err(), TAKEN);
        }
        assert_eq!(comic.rename("My book").unwrap(), "My_book");
        // By the case alone, also where both are one folder.
        assert_eq!(comic.rename("my BOOK").unwrap(), "my_BOOK");
        assert!(names_in(comic.folder.parent().unwrap()).contains(&"my_BOOK".to_string()));
        let comic = Comic { folder: comic.beside("my_BOOK") };
        assert_eq!(comic.rename("Книга 2").unwrap(), "Книга_2");
        assert_eq!(comic.rename("Again").unwrap_err(), NO_COMIC);
        assert_eq!(reads(&Comic { folder: comic.beside("Книга_2") }), ["1", "2"]);
        assert_eq!(std::fs::read_to_string(other.edit(1)).unwrap(), "other");
    }

    #[test]
    fn a_copy_of_a_comic_has_its_pages_and_their_pictures() {
        let (_kept, comic) = comic("whole", &[1, 2, 3]);
        std::fs::create_dir_all(comic.folder.join("_edit").join("sources")).unwrap();
        std::fs::write(comic.folder.join("_edit").join("sources").join("a.png"), "a").unwrap();
        comic.delete(3, &[]).unwrap();
        assert_eq!(comic.copy().unwrap(), "My_book_copy");
        assert_eq!(comic.copy().unwrap(), "My_book_copy_2");
        let copy = Comic { folder: comic.beside("My_book_copy") };
        assert_eq!(reads(&copy), ["1", "2"]);
        assert_eq!(std::fs::read_to_string(copy.folder.join("_edit").join("sources").join("a.png")).unwrap(), "a");
        assert!(!copy.deleted().exists());
        std::fs::write(copy.edit(1), "changed").unwrap();
        assert_eq!(std::fs::read_to_string(comic.edit(1)).unwrap(), "1");
        assert_eq!(Comic { folder: comic.beside("None") }.copy().unwrap_err(), NO_COMIC);
        let long = Comic { folder: comic.beside(&"x".repeat(60)) };
        std::fs::rename(&copy.folder, &long.folder).unwrap();
        assert_eq!(long.copy().unwrap().len(), 60);
        assert_eq!(names_in(comic.folder.parent().unwrap().parent().unwrap()), ["comic-pages"]); // nothing left beside
    }

    #[test]
    fn only_the_first_comic_with_nothing_in_it_is_blank() {
        let (_kept, book) = comic("blank", &[]);
        let first = Comic { folder: book.beside("comic") };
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
        assert!(!text.contains("TrimBox") && !text.contains("ICCBased") && !text.contains("/Info"));
        assert_eq!(comic.export("exe").unwrap_err().0, 400);
        assert!(comic.thumb(3).is_some() && comic.thumb(2).is_none());
        std::fs::remove_file(comic.picture(1)).unwrap();
        assert_eq!(comic.export("zip").unwrap_err().0, 500);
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
