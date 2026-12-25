//! The cards of the packs, read only: what a card is called and its category, for the library's
//! search and statistics, and the whole card (its words too) for checking a request and for
//! recipes. The engine reads the same packs for putting requests together
//! (nyxdiffusion/cards.py); the rules for reading a row are the same here, and
//! tests/test_library_rust.py and tests/test_cards_rust.py hold the two to one answer.
//!
//! The packs are, in this order: the CSVs of NyxDiffusion's styles folder (by name), those of
//! the copy of Style Grid's folder and its imports/ (by name, a name once), the add-ons' that
//! are on (source "<add-on>/<file>"). Of two files with one source the first is the pack; of
//! two rows with one name in a pack, the first is the card.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde_json::{json, Value};

use crate::addons::Addons;
use crate::py;

#[derive(Clone, Debug, PartialEq)]
pub struct Known {
    pub title: String,
    pub category: String,
    pub description: String,
    pub prompt: String,
    pub negative: String,
}

impl Known {
    /// The card as the engine gives it (`Cards.get`): source, name, title, category,
    /// description, prompt, negative.
    pub fn whole(&self, source: &str, name: &str) -> serde_json::Value {
        serde_json::json!({"source": source, "name": name, "title": self.title, "category": self.category,
            "description": self.description, "prompt": self.prompt, "negative": self.negative})
    }
}

/// Where the packs are.
#[derive(Clone, Debug, Default)]
pub struct Places {
    /// NyxDiffusion's own styles folder.
    pub styles: Option<PathBuf>,
    /// The copy of Style Grid's folder (its packs and imports/).
    pub style_grid: Option<PathBuf>,
    /// The data folder, for the add-ons.
    pub data: PathBuf,
}

type Stamp = Vec<(PathBuf, String, Option<SystemTime>, u64)>;
type Titles = HashMap<(String, String), Arc<Known>>;

/// One pack as read: its source, its full path, and the names of its cards in its order.
#[derive(Clone, Debug, Default)]
pub struct Pack {
    pub source: String,
    pub path: PathBuf,
    pub names: Vec<String>,
}

/// One card of one pack, as a list of styles goes over them.
pub struct Row {
    /// The place of its pack in `Read::packs`.
    pub pack: usize,
    pub name: String,
    pub known: Arc<Known>,
    /// The place in `Read::same` of the cards equal to it in everything a pack says of them.
    pub same: usize,
    /// What a search looks in, in lower case: its names, what it is and its prompt, without the
    /// names of other styles its description lists.
    words: String,
}

impl Row {
    pub fn says(&self, words: &[&str]) -> bool {
        words.iter().all(|word| self.words.contains(word))
    }
}

/// The packs as read, with all that is worked out of them once.
#[derive(Default)]
pub struct Read {
    stamp: Stamp,
    /// Another for each reading: what is worked out of the rows elsewhere is kept by it.
    pub serial: u64,
    titles: Arc<Titles>,
    pub packs: Vec<Pack>,
    /// Every card: by pack, in a pack by category, in a category as in the file.
    pub rows: Vec<Row>,
    /// The rows by category, in a category by pack.
    pub by_category: Vec<usize>,
    /// The rows equal in their whole content, in the order of the packs. A card of one pack
    /// only stands alone.
    pub same: Vec<Vec<usize>>,
    /// The place of a card in `rows`, by its pack and name.
    places: HashMap<(String, String), usize>,
}

impl Read {
    pub fn place(&self, source: &str, name: &str) -> Option<usize> {
        self.places.get(&(source.to_string(), name.to_string())).copied()
    }
}

/// The cards, read again only when a pack file has changed.
#[derive(Default)]
pub struct Cards {
    read: Mutex<Arc<Read>>,
}

/// CARDS_PAGE (cards.PAGE): cards in one answer of find.
pub const PAGE: usize = 200;

/// What a search found: every card that matches, in its order, and the groups of the whole.
pub struct Found {
    pub groups: Vec<Value>,
    pub cards: Vec<Value>,
}

fn csv_in(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    let mut names: Vec<String> = entries.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect();
    names.sort();
    names.into_iter().filter(|name| name.to_lowercase().ends_with(".csv")).map(|name| folder.join(name)).collect()
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

/// (path, source) of every pack, in the order they are read.
pub fn files(places: &Places) -> Vec<(PathBuf, String)> {
    let mut found: Vec<(PathBuf, String)> = Vec::new();
    if let Some(styles) = &places.styles {
        found.extend(csv_in(styles).into_iter().map(|path| (path.clone(), file_name(&path))));
    }
    if let Some(grid) = &places.style_grid {
        let mut names: Vec<String> = Vec::new();
        for folder in [grid.clone(), grid.join("imports")] {
            for path in csv_in(&folder) {
                let lower = file_name(&path).to_lowercase();
                if !names.contains(&lower) {
                    names.push(lower);
                    found.push((path.clone(), file_name(&path)));
                }
            }
        }
    }
    for file in Addons::of(&places.data).files("cards", ".csv") {
        let source = format!("{}/{}", file.id, file_name(&file.path));
        found.push((file.path, source));
    }
    found
}

/// The part of a name before its extension, as Python's os.path.splitext: a dot that only
/// begins the file's name is no extension.
fn stem(source: &str) -> &str {
    let start = source.rfind(['/', '\\']).map_or(0, |at| at + 1);
    let name = &source[start..];
    let leading = name.len() - name.trim_start_matches('.').len();
    match name[leading..].rfind('.') {
        Some(at) => &source[..start + leading + at],
        None => source,
    }
}

fn upper_first(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

/// (category, title) of a card: the category the pack names, or the part of the name before
/// its first _ or -, or the name of the file.
pub fn category(name: &str, explicit: &str, source: &str) -> (String, String) {
    if !explicit.is_empty() {
        let title = name.split_once('_').map_or(name.to_string(), |(_, rest)| rest.replace('_', " "));
        return (explicit.to_string(), title);
    }
    if let Some((before, rest)) = name.split_once('_') {
        return (before.to_uppercase(), rest.replace('_', " "));
    }
    if let Some((before, rest)) = name.split_once('-') {
        return (before.to_string(), rest.replace('-', " "));
    }
    let base = stem(source).trim();
    (if base.is_empty() { "OTHER".to_string() } else { upper_first(base) }, name.to_string())
}

/// The categories of a pack with how many cards each has: the largest first, then by name in
/// lower case, a tie in the order first met.
fn counted(pack: &Pack, titles: &Titles) -> Vec<(String, usize)> {
    let mut counts: Vec<(String, usize)> = Vec::new();
    for name in &pack.names {
        let category = &titles[&(pack.source.clone(), name.clone())].category;
        match counts.iter_mut().find(|(one, _)| one == category) {
            Some(place) => place.1 += 1,
            None => counts.push((category.clone(), 1)),
        }
    }
    counts.sort_by_key(|a| (std::cmp::Reverse(a.1), a.0.to_lowercase()));
    counts
}

/// The cards of one pack, (name, known) in its order; a file that cannot be read gives none.
pub fn read_pack(path: &Path, source: &str) -> Vec<(String, Known)> {
    std::fs::read(path).map(|bytes| read_bytes(&bytes, source)).unwrap_or_default()
}

/// The cards of a pack's file, as `read_pack` gives them.
pub fn read_bytes(bytes: &[u8], source: &str) -> Vec<(String, Known)> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    if std::str::from_utf8(bytes).is_err() {
        return Vec::new();
    }
    let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(bytes);
    let mut cards = Vec::new();
    let mut header = false;
    for row in reader.records() {
        let Ok(row) = row else { return Vec::new() };
        if row.iter().all(|cell| py::strip(cell).is_empty()) {
            continue;
        }
        let cell = |index: usize| row.get(index).map(py::strip).unwrap_or("");
        if !header {
            header = true;
            if cell(0).to_lowercase() == "name" {
                continue;
            }
        }
        if !cell(0).is_empty() {
            let (category, title) = category(cell(0), cell(4), source);
            cards.push((cell(0).to_string(), Known {
                title,
                category,
                description: cell(3).to_string(),
                prompt: cell(1).to_string(),
                negative: cell(2).to_string(),
            }));
        }
    }
    cards
}

/// A description without the lists of other styles in it (`Combos: …`, `Conflicts: …`, each to
/// its full stop): a search for "boots" is not to find all that goes with boots.
fn without_references(text: &str) -> String {
    let mut rest = text.to_string();
    for head in ["combos:", "combo:", "conflicts:", "conflict:"] {
        while let Some(at) = rest.to_ascii_lowercase().find(head) {
            let mut depth = 0usize;
            let end = rest[at..].char_indices().find_map(|(place, one)| {
                match one {
                    '(' => depth += 1,
                    ')' => depth = depth.saturating_sub(1),
                    '.' if depth == 0 => return Some(at + place + 1),
                    _ => {}
                }
                None
            });
            rest.replace_range(at..end.unwrap_or(rest.len()), "");
        }
    }
    rest
}

/// The rows of the packs, their order by category, and which are equal.
fn rows_of(packs: &[Pack], titles: &Titles) -> (Vec<Row>, Vec<usize>, Vec<Vec<usize>>) {
    let mut rows: Vec<Row> = Vec::with_capacity(titles.len());
    let mut same: Vec<Vec<usize>> = Vec::new();
    let mut met: HashMap<[&str; 5], usize> = HashMap::new();
    for (place, pack) in packs.iter().enumerate() {
        let mut mine: Vec<(&String, &Arc<Known>)> = pack.names.iter().map(|name| (name, &titles[&(pack.source.clone(), name.clone())])).collect();
        mine.sort_by_cached_key(|(_, known)| (known.category.to_lowercase(), known.category.clone()));
        for (name, known) in mine {
            let content = [name.as_str(), &known.category, &known.description, &known.prompt, &known.negative];
            let group = *met.entry(content).or_insert_with(|| {
                same.push(Vec::new());
                same.len() - 1
            });
            same[group].push(rows.len());
            let words = [known.title.as_str(), name, &without_references(&known.description), &known.prompt].join(" ").to_lowercase();
            rows.push(Row { pack: place, name: name.clone(), known: known.clone(), same: group, words });
        }
    }
    let mut by_category: Vec<usize> = (0..rows.len()).collect();
    by_category.sort_by_cached_key(|place| (rows[*place].known.category.to_lowercase(), rows[*place].known.category.clone()));
    (rows, by_category, same)
}

impl Cards {
    /// What a card is called and its category, or None for one no pack has.
    pub fn title_of(&self, places: &Places, source: &str, name: &str) -> Option<Known> {
        self.load(places).titles.get(&(source.to_string(), name.to_string())).map(|known| known.as_ref().clone())
    }

    /// The whole card, as the engine's `Cards.get` gives it, or None for one no pack has.
    pub fn get(&self, places: &Places, source: &str, name: &str) -> Option<serde_json::Value> {
        self.title_of(places, source, name).map(|known| known.whole(source, name))
    }

    /// All of them at once, for an answer that looks up many.
    pub fn all(&self, places: &Places) -> Arc<HashMap<(String, String), Arc<Known>>> {
        self.load(places).titles.clone()
    }

    /// `Cards.path`: a pack's full path by its source, "" for one not found.
    pub fn path(&self, places: &Places, source: &str) -> String {
        self.load(places).packs.iter().find(|pack| pack.source == source).map(|pack| pack.path.to_string_lossy().into_owned()).unwrap_or_default()
    }

    /// `Cards.by_category`: every card of every pack by its category in lower case, in the order
    /// of the packs and of their rows, as Style Grid's tokens draw from them (wildcards.rs).
    pub fn by_category(&self, places: &Places) -> crate::wildcards::ByCategory {
        let read = self.load(places);
        let (packs, titles) = (&read.packs, &read.titles);
        let mut made = crate::wildcards::ByCategory::new();
        for pack in packs {
            for name in &pack.names {
                if let Some(known) = titles.get(&(pack.source.clone(), name.clone())) {
                    made.entry(known.category.to_lowercase()).or_default().push(crate::wildcards::Card {
                        name: name.clone(),
                        prompt: known.prompt.clone(),
                        negative: known.negative.clone(),
                        source: pack.source.clone(),
                    });
                }
            }
        }
        made
    }

    /// `Cards.packs`: each pack with how many cards it has and its categories, the largest
    /// first, then by name in lower case.
    pub fn packs(&self, places: &Places) -> Vec<Value> {
        let read = self.load(places);
        read.packs
            .iter()
            .map(|pack| {
                let counts = counted(pack, &read.titles);
                json!({"source": pack.source, "count": pack.names.len(),
                    "categories": counts.iter().map(|(name, count)| json!({"name": name, "count": count})).collect::<Vec<_>>()})
            })
            .collect()
    }

    /// `Cards.find(source, category, query, 0, limit=None)`: the cards of a pack (every pack
    /// for ""), of a category (every one for ""), with every word of the query in their title,
    /// name, description or prompt; grouped by pack, and in a pack by category as packs()
    /// orders them, a card keeping its file's order in its category.
    pub fn find(&self, places: &Places, source: &str, category: &str, query: &str) -> Found {
        let read = self.load(places);
        let (packs, titles) = (&read.packs, &read.titles);
        let lowered = query.to_lowercase();
        let words: Vec<&str> = lowered.split(py::is_space).filter(|word| !word.is_empty()).collect();
        let mut found = Found { groups: Vec::new(), cards: Vec::new() };
        for pack in packs {
            if !source.is_empty() && pack.source != source {
                continue;
            }
            let mut mine: Vec<(&String, &Arc<Known>)> = Vec::new();
            for name in &pack.names {
                let known = &titles[&(pack.source.clone(), name.clone())];
                if !category.is_empty() && known.category != category {
                    continue;
                }
                if !words.is_empty() {
                    let text = [known.title.as_str(), name, &known.description, &known.prompt].join(" ").to_lowercase();
                    if !words.iter().all(|word| text.contains(word)) {
                        continue;
                    }
                }
                mine.push((name, known));
            }
            mine.sort_by_cached_key(|(_, known)| (known.category.to_lowercase(), known.category.clone()));
            for (name, known) in mine {
                let same = found.groups.last().is_some_and(|group| group["source"] == json!(pack.source) && group["category"] == json!(known.category));
                if same {
                    let last = found.groups.last_mut().expect("there is one");
                    last["count"] = json!(last["count"].as_u64().unwrap_or(0) + 1);
                } else {
                    found.groups.push(json!({"source": pack.source, "category": known.category, "count": 1}));
                }
                found.cards.push(known.whole(&pack.source, name));
            }
        }
        found
    }

    /// The packs as they are on the disk now: read again only when a file of them has changed.
    pub fn load(&self, places: &Places) -> Arc<Read> {
        let mut paths: Vec<(PathBuf, String)> = Vec::new();
        let mut seen: Vec<PathBuf> = Vec::new();
        for (path, source) in files(places) {
            let key = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
            if path.is_file() && !seen.contains(&key) {
                seen.push(key);
                paths.push((path, source));
            }
        }
        let stamp: Stamp = paths
            .iter()
            .map(|(path, source)| {
                let meta = std::fs::metadata(path).ok();
                (path.clone(), source.clone(), meta.as_ref().and_then(|one| one.modified().ok()), meta.map_or(0, |one| one.len()))
            })
            .collect();
        let mut read = self.read.lock().unwrap();
        if read.stamp == stamp && !stamp.is_empty() {
            return read.clone();
        }
        let mut packs: Vec<Pack> = Vec::new();
        let mut index: Titles = HashMap::new();
        for (path, source) in &paths {
            if packs.iter().any(|pack| &pack.source == source) {
                continue;
            }
            let mut names = Vec::new();
            for (name, known) in read_pack(path, source) {
                if let std::collections::hash_map::Entry::Vacant(place) = index.entry((source.clone(), name.clone())) {
                    place.insert(Arc::new(known));
                    names.push(name);
                }
            }
            if !names.is_empty() {
                let path = std::path::absolute(path).unwrap_or_else(|_| path.clone());
                packs.push(Pack { source: source.clone(), path, names });
            }
        }
        let (rows, by_category, same) = rows_of(&packs, &index);
        *read = Arc::new(Read { stamp, serial: read.serial + 1, places: rows.iter().enumerate().map(|(place, row)| ((packs[row.pack].source.clone(), row.name.clone()), place)).collect(), titles: Arc::new(index), packs, rows, by_category, same });
        read.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_category_and_a_title_by_the_rules_of_the_packs() {
        assert_eq!(category("STYLE_Ink_Wash", "Looks", "a.csv"), ("Looks".into(), "Ink Wash".into()));
        assert_eq!(category("Plain", "Looks", "a.csv"), ("Looks".into(), "Plain".into()));
        assert_eq!(category("light_soft_glow", "", "a.csv"), ("LIGHT".into(), "soft glow".into()));
        assert_eq!(category("mood-calm-sea", "", "a.csv"), ("mood".into(), "calm sea".into()));
        assert_eq!(category("Plain", "", "my pack.csv"), ("My pack".into(), "Plain".into()));
        assert_eq!(category("Plain", "", "addon/шрифты.csv"), ("Addon/шрифты".into(), "Plain".into()));
        assert_eq!(category("Plain", "", ""), ("OTHER".into(), "Plain".into()));
        assert_eq!(category("Plain", "", ".csv"), (".csv".into(), "Plain".into()));
        assert_eq!(stem("a.b.csv"), "a.b");
        assert_eq!(stem("noext"), "noext");
    }

    #[test]
    fn a_pack_is_read_as_the_engine_reads_it() {
        let folder = crate::tests::scratch("pack");
        let path = folder.join("p.csv");
        std::fs::write(&path, "\u{feff}name,prompt,negative_prompt,description,category\r\n\
            \"A_One\",\"x, y\",\"\",\"d\",\"Cat\"\r\n\
            ,,,,\r\n\
            \"  B_Two  \",\"multi\nline\"\r\n\
            \"A_One\",\"second row of one name\",,,\"Other\"\r\n\
            short\r\n").unwrap();
        let read = read_pack(&path, "p.csv");
        let names: Vec<&str> = read.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["A_One", "B_Two", "A_One", "short"]);
        assert_eq!((read[0].1.title.as_str(), read[0].1.category.as_str()), ("One", "Cat"));
        assert_eq!((read[0].1.prompt.as_str(), read[0].1.negative.as_str(), read[0].1.description.as_str()), ("x, y", "", "d"));
        assert_eq!(read[1].1.prompt, "multi\nline");
        assert_eq!((read[3].1.title.as_str(), read[3].1.category.as_str(), read[3].1.prompt.as_str()), ("short", "P", ""));
        // No header row: the first row is a card.
        std::fs::write(&path, "Solo_Card,prompt\n").unwrap();
        assert_eq!(read_pack(&path, "p.csv").len(), 1);
        // Not UTF-8, or not there: no cards, no failure.
        std::fs::write(&path, b"name\n\xff\xfe_bad\n").unwrap();
        assert!(read_pack(&path, "p.csv").is_empty());
        assert!(read_pack(&folder.join("none.csv"), "none.csv").is_empty());
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn the_first_pack_of_a_name_and_the_first_row_of_a_name_win() {
        let root = crate::tests::scratch("packs");
        let (styles, grid) = (root.join("styles"), root.join("grid"));
        std::fs::create_dir_all(grid.join("imports")).unwrap();
        std::fs::create_dir_all(&styles).unwrap();
        std::fs::write(styles.join("a.csv"), "name,prompt\nX_First,1\nX_First,2\n").unwrap();
        std::fs::write(styles.join("empty.csv"), "name,prompt\n").unwrap();
        std::fs::write(styles.join("notes.txt"), "X_Not,1\n").unwrap();
        std::fs::write(grid.join("a.csv"), "name,prompt\nY_Shadowed,1\n").unwrap();
        std::fs::write(grid.join("empty.csv"), "name,prompt\nZ_Fills,1\n").unwrap();
        std::fs::write(grid.join("imports").join("A.CSV"), "name,prompt\nW_Twice,1\n").unwrap();
        std::fs::write(grid.join("imports").join("b.csv"), "name,prompt\nV_Import,1\n").unwrap();
        let places = Places { styles: Some(styles.clone()), style_grid: Some(grid), data: root.join("data") };
        let cards = Cards::default();
        let all = cards.all(&places);
        let mut keys: Vec<(String, String)> = all.keys().cloned().collect();
        keys.sort();
        let key = |source: &str, name: &str| (source.to_string(), name.to_string());
        assert_eq!(keys, vec![key("a.csv", "X_First"), key("b.csv", "V_Import"), key("empty.csv", "Z_Fills")]);
        assert_eq!(cards.title_of(&places, "a.csv", "X_First").unwrap().title, "First");
        assert!(cards.title_of(&places, "a.csv", "Y_Shadowed").is_none());
        // A pack changed on disk is read again.
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(styles.join("a.csv"), "name,prompt\nX_New,1\n").unwrap();
        assert!(cards.title_of(&places, "a.csv", "X_New").is_some());
        assert!(cards.title_of(&places, "a.csv", "X_First").is_none());
        let _ = std::fs::remove_dir_all(root);
    }
}
