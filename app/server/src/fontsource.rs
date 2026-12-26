//! Fonts for text put on a picture: Fontsource's catalogue of Google's fonts to
//! choose from, and a family's whole files from Google's own fonts repository, into the data
//! folder's fonts/<family>/ beside its licence, through the download line (downloads.rs).
//! GET /fonts/catalog, POST /fonts/download. Letter and the text tool draw with what is there
//! (fonts.rs on the server, web.addon_fonts in the engine).
//!
//! - Fontsource serves each font cut by script (latin, cyrillic, ...), and one name can only
//!   be one file in Letter's list: the family's full files come from github.com/google/fonts,
//!   named in its METADATA.pb, in the folder of its licence (ofl, apache, ufl).
//! - Only Google's fonts: their licences (OFL, Apache, Ubuntu) let them be used in pictures
//!   and shared; the licence's text is fetched beside the files.
//! - The catalogue is kept a day. For tests, the addresses: NYXD_FONTSOURCE, NYXD_GOOGLE_FONTS,
//!   NYXD_FONT_SAMPLES.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use http_body_util::BodyExt;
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
/// Where those cuts are kept, in the data folder; a cut larger than SAMPLE_MOST is not taken.
const SAMPLES: &str = "cache/font-samples";
const SAMPLE_MOST: usize = 2 * 1024 * 1024;
const NAME: &str = "Fontsource";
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
const LICENCES: &str = "NyxDiffusion takes fonts under the OFL, Apache or Ubuntu licences only.";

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
    let answer = civitai::open_at(url, None, site, civitai::TIMEOUT, 0).await?;
    let data = tokio::time::timeout(civitai::TIMEOUT, answer.into_body().collect())
        .await
        .map_err(|_| unreachable_at(&site.name, "timed out"))?
        .map_err(|error| unreachable_at(&site.name, error))?;
    Ok(data.to_bytes().to_vec())
}

type Catalogue = Arc<Vec<Value>>;
static KEPT_CATALOGUE: Mutex<Option<(Instant, Catalogue)>> = Mutex::new(None);

/// Google's fonts on Fontsource, kept a day: each with an id, a family and a licence.
async fn catalogue() -> Done<Catalogue> {
    if let Some((when, list)) = KEPT_CATALOGUE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref() {
        if when.elapsed() < KEPT {
            return Ok(list.clone());
        }
    }
    let data = fetch_text(format!("{}/v1/fonts?type=google", address(API_ENV, API)), &site(NAME, true)).await?;
    let Ok(Value::Array(all)) = serde_json::from_slice::<Value>(&data) else { return Err(Trouble::Remote(UNREADABLE.into())) };
    let list: Vec<Value> = all.into_iter()
        .filter(|one| one["id"].as_str().is_some_and(id_ok) && one["family"].as_str().is_some_and(|family| !family.trim().is_empty())
            && one["license"].is_string())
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

/// GET /fonts/catalog?q&category&subset&fetched&ids: the fonts whose family holds the words, of
/// the kind and the script asked for, only those there or only those named when asked, and how many
/// there are. MOST of them at a time, from the `from`th on.
pub async fn answer_catalog(data: &Path, query: &std::collections::HashMap<String, String>) -> (u16, Value) {
    let asked = query.get("q").map(String::as_str).unwrap_or_default();
    let category = query.get("category").cloned().unwrap_or_default();
    let subset = query.get("subset").map(|one| one.trim().to_string()).unwrap_or_default();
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
            "fetched": fetched(data, family),
        })
    }).collect();
    (200, json!({"fonts": fonts, "total": matching.len()}))
}

/// GET /fonts/sample?id&subset: the font's regular (else its first) weight cut to one script, as
/// woff2, kept once fetched. Only of a font and a script the catalogue names.
pub async fn answer_sample(data: &Path, query: &std::collections::HashMap<String, String>) -> Result<Vec<u8>, (u16, Value)> {
    let id = query.get("id").map(String::as_str).unwrap_or("");
    let subset = query.get("subset").map(String::as_str).unwrap_or("latin");
    if !id_ok(id) || !id_ok(subset) {
        return Err((400, json!({"error": WHICH})));
    }
    let kept = data.join(SAMPLES).join(format!("{id}.{subset}.woff2"));
    if let Ok(font) = std::fs::read(&kept) {
        return Ok(font);
    }
    let list = catalogue().await.map_err(Trouble::answer)?;
    let font = list.iter().find(|one| one["id"].as_str() == Some(id)).ok_or_else(|| (404, json!({"error": NO_SUCH})))?;
    if !strings(&font["subsets"]).iter().any(|one| one.as_str() == Some(subset)) {
        return Err((404, json!({"error": NO_SUCH})));
    }
    let weights: Vec<u64> = font["weights"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
    let weight = if weights.contains(&400) { 400 } else { weights.first().copied().unwrap_or(400) };
    let style = if font["styles"].as_array().is_some_and(|all| !all.is_empty() && !all.iter().any(|one| one == "normal")) { "italic" } else { "normal" };
    let url = format!("{}/{id}@latest/{subset}-{weight}-{style}.woff2", address(FILES_ENV, FILES));
    let bytes = fetch_text(url, &site(NAME, false)).await.map_err(Trouble::answer)?;
    if !bytes.starts_with(b"wOF2") || bytes.len() > SAMPLE_MOST {
        return Err((502, json!({"error": UNREADABLE})));
    }
    // Not kept is not lost: it is fetched again the next time.
    if let Some(folder) = kept.parent() {
        let _ = std::fs::create_dir_all(folder).and_then(|_| std::fs::write(&kept, &bytes));
    }
    Ok(bytes)
}

/// POST /fonts/download {"id"}: the family's files and its licence's text into fonts/<family>/.
pub async fn answer_download(downloads: &Arc<Downloads>, data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    match download(downloads, data, body).await {
        Ok(answer) => (200, answer),
        Err(trouble) => trouble.answer(),
    }
}

async fn download(downloads: &Arc<Downloads>, data: &Path, body: &Map<String, Value>) -> Done<Value> {
    let id = body.get("id").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if !id_ok(&id) {
        return Err(Trouble::Bad(WHICH.into()));
    }
    let list = catalogue().await?;
    let Some(font) = list.iter().find(|one| one["id"].as_str() == Some(id.as_str())) else { return Err(Trouble::Missing(NO_SUCH.into())) };
    let family = font["family"].as_str().unwrap_or("").trim().to_string();
    let Some((licence_folder, licence_file)) = licence_place(font["license"].as_str().unwrap_or("")) else { return Err(Trouble::Bad(LICENCES.into())) };
    let repo = address(REPO_ENV, REPO);
    let place = format!("{repo}/{licence_folder}/{}", repo_name(&family));
    let metadata = match fetch_text(format!("{place}/METADATA.pb"), &site(REPO_NAME, false)).await {
        Ok(metadata) => metadata,
        Err(Trouble::Missing(_)) => return Err(Trouble::Missing(NOT_IN_REPO.into())),
        Err(trouble) => return Err(trouble),
    };
    let files = files_named(&String::from_utf8_lossy(&metadata));
    if files.is_empty() {
        return Err(Trouble::Missing(NOT_IN_REPO.into()));
    }
    let folder_named = folder_name(&family);
    let folder = data.join(FOLDER).join(&folder_named);
    let mut jobs = Vec::new();
    let mut refused = None;
    for file in std::iter::once(licence_file.to_string()).chain(files) {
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
        let wanted = Wanted { shown, target: target.to_string_lossy().into_owned(), url: format!("{place}/{}", crate::hf::quote(&file)), sha: String::new(), size: None, source: Source::Web(REPO_NAME), replaces: None };
        match downloads.enqueue(wanted) {
            Ok(job) => jobs.push(job),
            Err(trouble) => refused = Some(trouble),
        }
    }
    if jobs.is_empty() {
        return Err(refused.unwrap_or_else(|| Trouble::Bad(format!("{family} is there already."))));
    }
    Ok(json!({"family": family, "folder": folder.to_string_lossy(), "jobs": jobs}))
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
