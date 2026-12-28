//! Fonts for text put on a picture: Fontsource's catalogue to choose from, and a family's whole
//! files into the data folder's fonts/<family>/ beside its licence, through the download line
//! (downloads.rs): Google's fonts from Google's own repository, the others from Fontsource.
//! GET /fonts/catalog, POST /fonts/download. Letter and the text tool draw with what is there
//! (fonts.rs on the server, web.addon_fonts in the engine).
//!
//! - Fontsource serves each font cut by script (latin, cyrillic, ...), and one name can only
//!   be one file in Letter's list: a Google family's full files come from github.com/google/fonts,
//!   named in its METADATA.pb, in the folder of its licence (ofl, apache, ufl); the cuts of any
//!   other are put into one file for each weight and style (fontjoin.rs).
//! - A font is taken under any licence: the page says which on every font and finds by it. The
//!   licence's text is fetched first and lies beside the files; when it cannot be fetched that is
//!   said, and the font is taken without it only when asked again so (`unlicensed`).
//! - The catalogue is kept a day. For tests, the addresses: NYXD_FONTSOURCE, NYXD_GOOGLE_FONTS,
//!   NYXD_FONT_SAMPLES (the cuts too), NYXD_FONT_PACKAGES,
//!   NYXD_FONT_LISTS.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use http_body_util::{BodyExt, Limited};
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::civitai::{self, text_or, unreachable_at, Done, Site, Trouble};
use crate::downloads::{Downloads, Source, Wanted};
use crate::words::{plain, Words};

pub const API: &str = "https://api.fontsource.org";
pub const API_ENV: &str = "NYXD_FONTSOURCE";
pub const REPO: &str = "https://raw.githubusercontent.com/google/fonts/main";
pub const REPO_ENV: &str = "NYXD_GOOGLE_FONTS";
/// Fontsource's small cuts of each font by script, to show a name in its own letters.
pub const FILES: &str = "https://cdn.jsdelivr.net/fontsource/fonts";
pub const FILES_ENV: &str = "NYXD_FONT_SAMPLES";
/// Fontsource's packages of the fonts, each with its licence's text.
pub const PACKAGES: &str = "https://cdn.jsdelivr.net/npm/@fontsource";
pub const PACKAGES_ENV: &str = "NYXD_FONT_PACKAGES";
/// What is in a package.
pub const LISTS: &str = "https://data.jsdelivr.com/v1/packages/npm/@fontsource";
pub const LISTS_ENV: &str = "NYXD_FONT_LISTS";
/// The largest cut taken, and the largest text (a licence, a font's description).
pub(crate) const CUT_MOST: usize = 64 * 1024 * 1024;
const TEXT_MOST: usize = 16 * 1024 * 1024;
/// Where those cuts are kept, in the data folder; a cut larger than SAMPLE_MOST is not taken.
const SAMPLES: &str = "cache/font-samples";
const SAMPLE_MOST: usize = 2 * 1024 * 1024;
pub(crate) const NAME: &str = "Fontsource";
const REPO_NAME: &str = "Google Fonts";
/// Where the families are kept, in the data folder.
pub const FOLDER: &str = "fonts";
const KEPT: Duration = Duration::from_secs(24 * 3600);
/// Fonts in one answer of the catalogue at most.
const MOST: usize = 300;
pub const CATEGORIES: [&str; 5] = ["sans-serif", "serif", "display", "handwriting", "monospace"];
const UNREADABLE: &str = "Fontsource's answer could not be read.";
const WHICH: &str = "Which font? Give its Fontsource id.";
const NO_SUCH: &str = "Fontsource has no such font.";
const NOT_IN_REPO: &str = "This font's files are not in Google's fonts repository.";
const NO_TRUETYPE: &str = "Fontsource has no TrueType files of this font, so it cannot be installed from here.";
const NO_CUT: &str = "The font has no such style.";
const NO_FILES: &str = "Fontsource has no files of this font.";
/// The names a licence's text has beside a family's files.
const LICENCE_FILES: [&str; 3] = ["OFL.txt", "LICENSE.txt", "UFL.txt"];

fn address(variable: &str, usual: &str) -> String {
    std::env::var(variable).ok().filter(|one| !one.is_empty()).unwrap_or_else(|| usual.into()).trim_end_matches('/').to_string()
}

fn site(name: &str, json: bool) -> Site {
    Site { json, ..Site::web(name) }
}

/// The folders of the families fetched: each of the data folder's fonts/, in name order.
pub fn folders(data: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(data.join(FOLDER))
        .map(|entries| entries.flatten().map(|entry| entry.path()).filter(|path| path.is_dir()).collect())
        .unwrap_or_default();
    found.sort();
    found
}

/// A family's folder name: its name, with what a file name cannot hold left out.
pub fn folder_name(family: &str) -> String {
    let name: String = family.chars().filter(|c| c.is_alphanumeric() || " -_".contains(*c)).collect();
    let name = name.trim().to_string();
    if name.is_empty() { "font".into() } else { name.chars().take(80).collect() }
}

/// Google's repository's folder for a family: its name in lower case, letters and digits.
pub fn repo_name(family: &str) -> String {
    family.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_lowercase()
}

/// The licence's folder in the repository and the file holding its text.
pub fn licence_place(licence: &str) -> Option<(&'static str, &'static str)> {
    match licence {
        "OFL-1.1" => Some(("ofl", "OFL.txt")),
        "Apache-2.0" => Some(("apache", "LICENSE.txt")),
        "UFL-1.0" => Some(("ufl", "UFL.txt")),
        _ => None,
    }
}

/// The font files METADATA.pb names, in its order, each once: plain names of .ttf or .otf
/// files only.
pub fn files_named(metadata: &str) -> Vec<String> {
    static LINE: OnceLock<Regex> = OnceLock::new();
    let line = LINE.get_or_init(|| Regex::new(r#"(?m)^\s*filename:\s*"([^"]+)"\s*$"#).expect("a valid pattern"));
    let mut found: Vec<String> = Vec::new();
    for named in line.captures_iter(metadata) {
        let name = named[1].to_string();
        let lower = name.to_lowercase();
        let plain = name.len() <= 200 && !name.contains("..") && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-[], ".contains(c))
            && !name.starts_with(['.', ' ']);
        if plain && (lower.ends_with(".ttf") || lower.ends_with(".otf")) && !found.contains(&name) {
            found.push(name);
        }
    }
    found
}

fn id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100 && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

async fn fetch_text(url: String, site: &Site) -> Done<Vec<u8>> {
    fetch(url, site, TEXT_MOST).await
}

pub(crate) async fn fetch(url: String, site: &Site, most: usize) -> Done<Vec<u8>> {
    let answer = civitai::open_at(url, None, site, civitai::TIMEOUT, 0).await?;
    let data = tokio::time::timeout(civitai::TIMEOUT, Limited::new(answer.into_body(), most).collect())
        .await
        .map_err(|_| unreachable_at(&site.name, "timed out"))?
        .map_err(|error| match error.downcast_ref::<http_body_util::LengthLimitError>() {
            Some(_) => Trouble::Remote(UNREADABLE.into()),
            None => unreachable_at(&site.name, error),
        })?;
    Ok(data.to_bytes().to_vec())
}

type Catalogue = Arc<Vec<Value>>;
static KEPT_CATALOGUE: Mutex<Option<(Instant, Catalogue)>> = Mutex::new(None);

/// The fonts on Fontsource, kept a day: each with an id, a family and a licence.
async fn catalogue() -> Done<Catalogue> {
    if let Some((when, list)) = KEPT_CATALOGUE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref() {
        if when.elapsed() < KEPT {
            return Ok(list.clone());
        }
    }
    let data = fetch_text(format!("{}/v1/fonts", address(API_ENV, API)), &site(NAME, true)).await?;
    let Ok(Value::Array(all)) = serde_json::from_slice::<Value>(&data) else { return Err(Trouble::Remote(UNREADABLE.into())) };
    let list: Vec<Value> = all.into_iter()
        .filter(|one| one["id"].as_str().is_some_and(id_ok) && one["family"].as_str().is_some_and(|family| !family.trim().is_empty())
            && one["license"].as_str().is_some_and(|licence| !licence.trim().is_empty()))
        .collect();
    if list.is_empty() {
        return Err(Trouble::Remote(UNREADABLE.into()));
    }
    let list = Arc::new(list);
    *KEPT_CATALOGUE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((Instant::now(), list.clone()));
    Ok(list)
}

fn strings(value: &Value) -> Vec<Value> {
    value.as_array().into_iter().flatten().filter(|one| one.is_string() || one.is_number()).cloned().collect()
}

/// Whether a family's files are all there.
fn fetched(data: &Path, family: &str) -> bool {
    let folder = data.join(FOLDER).join(folder_name(family));
    std::fs::read_dir(&folder).map(|entries| entries.flatten().any(|entry| {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        name.ends_with(".ttf") || name.ends_with(".otf")
    })).unwrap_or(false)
}

/// Whether a licence's text lies beside a family's files.
fn has_licence(data: &Path, family: &str) -> bool {
    let folder = data.join(FOLDER).join(folder_name(family));
    LICENCE_FILES.iter().any(|name| folder.join(name).is_file())
}

/// The licences of the catalogue, the most frequent first.
fn licences(list: &[Value]) -> Vec<&str> {
    let mut counted: std::collections::BTreeMap<&str, usize> = Default::default();
    for licence in list.iter().filter_map(|one| one["license"].as_str()) {
        *counted.entry(licence).or_default() += 1;
    }
    let mut named: Vec<(&str, usize)> = counted.into_iter().collect();
    named.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
    named.into_iter().map(|(licence, _)| licence).collect()
}

/// GET /fonts/catalog?q&category&subset&licence&fetched&ids: the fonts whose family holds the
/// words, of the kind, the script and the licence asked for (`licences`: all there are), only those there or only those named when asked, and how many
/// there are. MOST of them at a time, from the `from`th on.
pub async fn answer_catalog(data: &Path, query: &std::collections::HashMap<String, String>) -> (u16, Value) {
    let asked = query.get("q").map(String::as_str).unwrap_or_default();
    let category = query.get("category").cloned().unwrap_or_default();
    let subset = query.get("subset").map(|one| one.trim().to_string()).unwrap_or_default();
    let licence = query.get("licence").map(String::as_str).unwrap_or_default();
    if !category.is_empty() && !CATEGORIES.contains(&category.as_str()) {
        return (400, json!({"error": "That font type is not available."}));
    }
    let list = match catalogue().await {
        Ok(list) => list,
        Err(trouble) => return trouble.answer(),
    };
    let only_fetched = query.get("fetched").is_some_and(|one| one == "1");
    let ids: Option<Vec<&str>> = query.get("ids").map(|ids| ids.split(',').collect());
    let named = |one: &Value| plain(one["family"].as_str().unwrap_or(""));
    let words = Words::met(asked, |words| list.iter().any(|one| words.all_in(&named(one))));
    let mut matching: Vec<&Value> = list.iter()
        .filter(|one| ids.as_ref().is_none_or(|ids| one["id"].as_str().is_some_and(|id| ids.contains(&id))))
        .filter(|one| !only_fetched || fetched(data, one["family"].as_str().unwrap_or("")))
        .filter(|one| words.all_in(&named(one)))
        .filter(|one| category.is_empty() || one["category"].as_str() == Some(category.as_str()))
        .filter(|one| licence.is_empty() || one["license"].as_str() == Some(licence))
        .filter(|one| subset.is_empty() || one["subsets"].as_array().is_some_and(|all| all.iter().any(|it| it.as_str() == Some(subset.as_str()))))
        .collect();
    // A family that begins with the words asked for stands before one that only holds them.
    if let Some(first) = words.first() {
        matching.sort_by_cached_key(|one| !named(one).starts_with(first));
    }
    let from = query.get("from").and_then(|one| one.parse::<usize>().ok()).unwrap_or(0);
    let fonts: Vec<Value> = matching.iter().skip(from).take(MOST).map(|one| {
        let family = one["family"].as_str().unwrap_or("");
        json!({
            "id": one["id"], "family": family, "category": text_or(one.get("category")),
            "subsets": strings(&one["subsets"]), "weights": strings(&one["weights"]), "styles": strings(&one["styles"]),
            "variable": one["variable"] == json!(true), "license": text_or(one.get("license")),
            "fetched": fetched(data, family), "licenceHere": has_licence(data, family),
        })
    }).collect();
    (200, json!({"fonts": fonts, "total": matching.len(), "licences": licences(&list)}))
}

/// GET /fonts/sample?id&subset&weight&style: the font's regular (else its first) weight, or the
/// weight and style asked for, cut to one script, as woff2, kept once fetched. Only of a font, a
/// script, a weight and a style the catalogue names; 404 where the font has not both together.
pub async fn answer_sample(data: &Path, query: &std::collections::HashMap<String, String>) -> Result<Vec<u8>, (u16, Value)> {
    let id = query.get("id").map(String::as_str).unwrap_or("");
    let subset = query.get("subset").map(String::as_str).unwrap_or("latin");
    if !id_ok(id) || !id_ok(subset) {
        return Err((400, json!({"error": WHICH})));
    }
    let asked = match (query.get("weight"), query.get("style")) {
        (None, None) => None,
        (weight, style) => match (weight.and_then(|one| one.parse::<u16>().ok()), style.map(String::as_str)) {
            (Some(weight), Some(style @ ("normal" | "italic"))) => Some((u64::from(weight), style)),
            _ => return Err((400, json!({"error": "Which weight and style of the font?"}))),
        },
    };
    let kept = data.join(SAMPLES).join(match asked {
        Some((weight, style)) => format!("{id}.{subset}.{weight}-{style}.woff2"),
        None => format!("{id}.{subset}.woff2"),
    });
    if let Ok(font) = std::fs::read(&kept) {
        return Ok(font);
    }
    let list = catalogue().await.map_err(Trouble::answer)?;
    let font = list.iter().find(|one| one["id"].as_str() == Some(id)).ok_or_else(|| (404, json!({"error": NO_SUCH})))?;
    if !strings(&font["subsets"]).iter().any(|one| one.as_str() == Some(subset)) {
        return Err((404, json!({"error": NO_SUCH})));
    }
    let weights: Vec<u64> = font["weights"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
    if asked.is_some_and(|(weight, style)| !weights.contains(&weight) || !strings(&font["styles"]).iter().any(|one| one == style)) {
        return Err((404, json!({"error": NO_CUT})));
    }
    let weight = if weights.contains(&400) { 400 } else { weights.first().copied().unwrap_or(400) };
    let style = if font["styles"].as_array().is_some_and(|all| !all.is_empty() && !all.iter().any(|one| one == "normal")) { "italic" } else { "normal" };
    let (weight, style) = asked.unwrap_or((weight, style));
    let url = format!("{}/{id}@latest/{subset}-{weight}-{style}.woff2", address(FILES_ENV, FILES));
    let bytes = fetch_text(url, &site(NAME, false)).await.map_err(|trouble| match trouble {
        Trouble::Missing(_) if asked.is_some() => (404, json!({"error": NO_CUT})),
        trouble => trouble.answer(),
    })?;
    if !bytes.starts_with(b"wOF2") || bytes.len() > SAMPLE_MOST {
        return Err((502, json!({"error": UNREADABLE})));
    }
    // Not kept is not lost: it is fetched again the next time.
    if let Some(folder) = kept.parent() {
        let _ = std::fs::create_dir_all(folder).and_then(|_| std::fs::write(&kept, &bytes));
    }
    Ok(bytes)
}

/// Where a family's files come from.
struct Place {
    licence_file: &'static str,
    licence: String,
    site: &'static str,
    /// Each file's name and its source.
    files: Vec<(String, String, Source)>,
}

/// Google's own files of a family; `licence`: its folder in the repository and its text's name.
async fn of_google(family: &str, licence: (&'static str, &'static str)) -> Done<Place> {
    let place = format!("{}/{}/{}", address(REPO_ENV, REPO), licence.0, repo_name(family));
    let metadata = match fetch_text(format!("{place}/METADATA.pb"), &site(REPO_NAME, false)).await {
        Ok(metadata) => metadata,
        Err(Trouble::Missing(_)) => return Err(Trouble::Missing(NOT_IN_REPO.into())),
        Err(trouble) => return Err(trouble),
    };
    let files: Vec<_> = files_named(&String::from_utf8_lossy(&metadata)).into_iter()
        .map(|file| { let url = format!("{place}/{}", crate::hf::quote(&file)); (file, url, Source::Web(REPO_NAME)) }).collect();
    if files.is_empty() {
        return Err(Trouble::Missing(NOT_IN_REPO.into()));
    }
    Ok(Place { licence_file: licence.1, licence: format!("{place}/{}", licence.1), site: REPO_NAME, files })
}

const WEIGHTS: [&str; 9] = ["Thin", "ExtraLight", "Light", "Regular", "Medium", "SemiBold", "Bold", "ExtraBold", "Black"];

/// Each weight and style of a font with the scripts it is cut to, from the names in its package
/// (`listed`: files/<id>-<script>-<weight>-<style>.woff2).
fn faces_of(listed: &Value, id: &str) -> std::collections::BTreeMap<(String, String), Vec<String>> {
    let mut faces: std::collections::BTreeMap<(String, String), Vec<String>> = Default::default();
    for name in listed["files"].as_array().into_iter().flatten().filter_map(|one| one["name"].as_str()) {
        let Some(name) = name.strip_prefix("/files/").and_then(|name| name.strip_suffix(".woff2")?.strip_prefix(id)?.strip_prefix('-')) else { continue };
        let mut parts = name.rsplitn(3, '-');
        let (Some(style), Some(weight), Some(script)) = (parts.next(), parts.next(), parts.next()) else { continue };
        if id_ok(style) && id_ok(script) && weight.parse::<u16>().is_ok() {
            faces.entry((weight.into(), style.into())).or_default().push(script.into());
        }
    }
    faces
}

/// The files of a font that only Fontsource has, one for each weight and style, from the names in
/// its package; `files`: where its cuts are.
fn of_cuts(listed: &Value, id: &str, family: &str, usual: &str, files: &str) -> Vec<(String, String, Source)> {
    let faces = faces_of(listed, id);
    let stem = folder_name(family).replace(' ', "");
    faces.into_iter().map(|((weight, style), mut scripts)| {
        // The first cut gives the whole its names and its kerning.
        scripts.sort_by_key(|script| (script != "latin", script != usual));
        let urls: Vec<String> = scripts.iter().map(|script| format!("{files}/{script}-{weight}-{style}.ttf")).collect();
        let thick = match weight.parse::<usize>() {
            Ok(number) if number % 100 == 0 && (100..=900).contains(&number) => WEIGHTS[number / 100 - 1].to_string(),
            _ => weight,
        };
        let style = match style.as_str() { "normal" => String::new(), "italic" => "Italic".into(), other => other.to_string() };
        let face = if thick == "Regular" && !style.is_empty() { style } else { thick + &style };
        (format!("{stem}-{face}.ttf"), urls[0].clone(), Source::Cuts(urls))
    }).collect()
}

fn gone(trouble: Trouble) -> Trouble {
    if let Trouble::Missing(_) = trouble { Trouble::Missing(NO_FILES.into()) } else { trouble }
}

/// What Fontsource says of a font, the version of its package and the names of the files in it.
async fn package(id: &str) -> Done<(Value, String, Value)> {
    let read = |data: Vec<u8>| serde_json::from_slice::<Value>(&data).map_err(|_| Trouble::Remote(UNREADABLE.into()));
    let about = read(fetch_text(format!("{}/v1/fonts/{id}", address(API_ENV, API)), &site(NAME, true)).await.map_err(gone)?)?;
    let version = about["npmVersion"].as_str().filter(|one| !one.is_empty() && one.chars().all(|c| c.is_ascii_alphanumeric() || ".-".contains(c))).ok_or_else(|| Trouble::Remote(UNREADABLE.into()))?.to_string();
    let listed = read(fetch_text(format!("{}/{id}@{version}?structure=flat", address(LISTS_ENV, LISTS)), &site(NAME, true)).await.map_err(gone)?)?;
    Ok((about, version, listed))
}

/// GET /fonts/cuts?id: the weights and styles a family really has, `{"cuts": [[400, "normal"], …]}`,
/// the thin first and an italic after its upright. The catalogue names weights and styles apart, and
/// not every weight has an italic. Kept while the program runs.
pub async fn answer_cuts(query: &std::collections::HashMap<String, String>) -> (u16, Value) {
    static KNOWN: Mutex<std::collections::BTreeMap<String, Value>> = Mutex::new(std::collections::BTreeMap::new());
    let id = query.get("id").map(String::as_str).unwrap_or("");
    if !id_ok(id) {
        return (400, json!({"error": WHICH}));
    }
    if let Some(known) = KNOWN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(id) {
        return (200, known.clone());
    }
    let list = match catalogue().await {
        Ok(list) => list,
        Err(trouble) => return trouble.answer(),
    };
    if !list.iter().any(|one| one["id"].as_str() == Some(id)) {
        return (404, json!({"error": NO_SUCH}));
    }
    let listed = match package(id).await {
        Ok((_, _, listed)) => listed,
        Err(trouble) => return trouble.answer(),
    };
    let mut cuts: Vec<(u16, String)> = faces_of(&listed, id).into_keys().filter_map(|(weight, style)| Some((weight.parse().ok()?, style))).collect();
    if cuts.is_empty() {
        return (404, json!({"error": NO_FILES}));
    }
    cuts.sort_by(|(a, one), (b, other)| a.cmp(b).then_with(|| (one != "normal", one).cmp(&(other != "normal", other))));
    let answer = json!({"cuts": cuts});
    KNOWN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(id.into(), answer.clone());
    (200, answer)
}

async fn of_fontsource(id: &str, family: &str) -> Done<Place> {
    let (about, version, listed) = package(id).await?;
    let files = of_cuts(&listed, id, family, about["defSubset"].as_str().unwrap_or("latin"), &format!("{}/{id}@{version}", address(FILES_ENV, FILES)));
    let Some((_, first, _)) = files.first() else { return Err(Trouble::Missing(NO_FILES.into())) };
    // One drawn with PostScript outlines has no TrueType files, and only those can be put together.
    match civitai::open_at(first.clone(), None, &site(NAME, false), civitai::TIMEOUT, 0).await {
        Err(Trouble::Missing(_)) => {
            let own = about["source"].as_str().filter(|url| url.starts_with("https://") || url.starts_with("http://"));
            return Err(Trouble::Missing(own.map_or(NO_TRUETYPE.into(), |own| format!("Fontsource has no TrueType files of this font, so it cannot be installed from here. Its own site may have it: {own}."))));
        }
        other => drop(other?),
    }
    Ok(Place { licence_file: "LICENSE.txt", licence: format!("{}/{id}@{version}/LICENSE", address(PACKAGES_ENV, PACKAGES)), site: NAME, files })
}

/// POST /fonts/download {"id", "unlicensed"?}: the family's files and its licence's text into
/// fonts/<family>/. 409 with `unlicensed` when that text cannot be fetched: then nothing is taken,
/// unless the same is asked with `unlicensed` true.
pub async fn answer_download(downloads: &Arc<Downloads>, data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    match download(downloads, data, body).await {
        Ok(answer) => answer,
        Err(trouble) => trouble.answer(),
    }
}

async fn download(downloads: &Arc<Downloads>, data: &Path, body: &Map<String, Value>) -> Done<(u16, Value)> {
    let id = body.get("id").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if !id_ok(&id) {
        return Err(Trouble::Bad(WHICH.into()));
    }
    let list = catalogue().await?;
    let Some(font) = list.iter().find(|one| one["id"].as_str() == Some(id.as_str())) else { return Err(Trouble::Missing(NO_SUCH.into())) };
    let family = font["family"].as_str().unwrap_or("").trim().to_string();
    let licence = font["license"].as_str().unwrap_or("");
    let place = match licence_place(licence) {
        Some(licence) if font["type"] != json!("other") => of_google(&family, licence).await?,
        _ => of_fontsource(&id, &family).await?,
    };
    let folder = data.join(FOLDER).join(folder_name(&family));
    let text = folder.join(place.licence_file);
    let mut wrote = false;
    if !text.is_file() {
        match fetch_text(place.licence, &site(place.site, false)).await {
            Ok(said) if !said.trim_ascii().is_empty() => {
                std::fs::create_dir_all(&folder).and_then(|_| std::fs::write(&text, said)).map_err(|error| Trouble::Bad(crate::downloads::unwritten(error)))?;
                wrote = true;
            }
            _ if body.get("unlicensed") == Some(&json!(true)) => {}
            _ => return Ok((409, json!({"error": format!("The text of this font's licence ({licence}) could not be fetched, so the font was not installed."), "unlicensed": true}))),
        }
    }
    let mut jobs = Vec::new();
    let mut refused = None;
    for (file, url, source) in place.files {
        let target = folder.join(&file);
        if target.exists() {
            continue;
        }
        let shown = json!({
            "id": crate::new_id(), "state": "waiting", "error": "", "version": null, "model": id, "name": family,
            "file": file, "kind": "fonts", "folder": folder.to_string_lossy(), "size": null, "done": 0, "path": "", "source": "fonts",
            "remote": file,
        });
        let Value::Object(shown) = shown else { unreachable!("an object") };
        let wanted = Wanted { shown, target: target.to_string_lossy().into_owned(), url, sha: String::new(), size: None, source, replaces: None };
        match downloads.enqueue(wanted) {
            Ok(job) => jobs.push(job),
            Err(trouble) => refused = Some(trouble),
        }
    }
    if jobs.is_empty() && !wrote {
        return Err(refused.unwrap_or_else(|| Trouble::Bad(format!("{family} is there already."))));
    }
    Ok((200, json!({"family": family, "folder": folder.to_string_lossy(), "jobs": jobs})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_files_a_metadata_names() {
        let metadata = "name: \"Roboto\"\nfonts {\n  filename: \"Roboto[wdth,wght].ttf\"\n}\nfonts {\n  filename: \"Roboto-Italic[wdth,wght].ttf\"\n}\n\
                        fonts {\n  filename: \"Roboto[wdth,wght].ttf\"\n}\nfonts { filename: \"../evil.ttf\" }\n  filename: \"sub/dir.ttf\"\n  filename: \"read.me\"\n\
                        \n  filename: \"Plain-Bold.OTF\"\n  filename: \".hidden.ttf\"\n  filename: \"a\\\\b.ttf\"\n  copyright: \"filename: \\\"x.ttf\\\"\"\n";
        assert_eq!(files_named(metadata), ["Roboto[wdth,wght].ttf", "Roboto-Italic[wdth,wght].ttf", "Plain-Bold.OTF"]);
        assert!(files_named("").is_empty());
    }

    #[test]
    fn the_cuts_of_a_font_make_a_file_for_each_weight_and_style() {
        let names = ["/files/some-font-cyrillic-400-normal.woff2", "/files/some-font-latin-ext-400-normal.woff2", "/files/some-font-latin-400-normal.woff2",
                     "/files/some-font-latin-400-italic.woff2", "/files/some-font-latin-700-italic.woff2", "/files/some-font-latin-450-normal.woff2",
                     "/files/some-font-latin-700-italic.css", "/files/other-latin-900-normal.woff2", "/files/some-font-../up-900-normal.woff2", "/files/some-font-900.woff2", "/400.css"];
        let listed = json!({"files": names.map(|name| json!({"name": name, "size": 1}))});
        let made = of_cuts(&listed, "some-font", "Some Font", "latin", "https://files/some-font@6.0.0");
        let named: Vec<(&str, usize)> = made.iter().map(|(name, _, source)| (name.as_str(), match source { Source::Cuts(urls) => urls.len(), _ => 0 })).collect();
        assert_eq!(named, [("SomeFont-Italic.ttf", 1), ("SomeFont-Regular.ttf", 3), ("SomeFont-450.ttf", 1), ("SomeFont-BoldItalic.ttf", 1)]);
        assert_eq!(made[1].1, "https://files/some-font@6.0.0/latin-400-normal.ttf", "the latin cut first");
        assert!(of_cuts(&json!({"files": 5}), "x", "X", "latin", "https://files").is_empty());
    }

    #[test]
    fn names_of_folders_and_licences() {
        assert_eq!(repo_name("M PLUS 1p"), "mplus1p");
        assert_eq!(repo_name("42dot Sans"), "42dotsans");
        assert_eq!(repo_name("Noto Sans JP"), "notosansjp");
        assert_eq!(folder_name("M PLUS 1p"), "M PLUS 1p");
        assert_eq!(folder_name("Bad/Name:*?"), "BadName");
        assert_eq!(folder_name(" ../ "), "font");
        assert_eq!(licence_place("OFL-1.1"), Some(("ofl", "OFL.txt")));
        assert_eq!(licence_place("Apache-2.0"), Some(("apache", "LICENSE.txt")));
        assert_eq!(licence_place("UFL-1.0"), Some(("ufl", "UFL.txt")));
        assert_eq!(licence_place("GPL-3.0"), None);
        assert!(id_ok("42dot-sans") && !id_ok("") && !id_ok("Roboto") && !id_ok("a/b") && !id_ok("../x"));
    }
}
