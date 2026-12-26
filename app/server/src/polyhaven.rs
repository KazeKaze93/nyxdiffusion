//! HDRIs from Poly Haven to light and look at models in the 3D station: their list
//! to choose from, an HDRI's .hdr at 1k or 2k into the data folder's hdri/ through the download
//! line (downloads.rs), the ones fetched, and their files for the viewer. GET /hdri/catalog,
//! POST /hdri/download, GET /hdri/list, GET /hdri/file.
//!
//! - Poly Haven's assets are CC0. Its terms ask for a User-Agent of one's own and for "Powered by
//!   Poly Haven" where its assets are offered; the page says it beside the list.
//! - A file is checked by the size the API lists (it gives md5, not sha256).
//! - Named <id>_<resolution>.hdr; only such names are listed and served.
//! - The list is kept a day. For tests, the address: NYXD_POLYHAVEN.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use http_body_util::BodyExt;
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::civitai::{self, unreachable_at, Done, Site, Trouble};
use crate::downloads::{Downloads, Source, Wanted};
use crate::words::{plain, Words};

pub const API: &str = "https://api.polyhaven.com";
pub const API_ENV: &str = "NYXD_POLYHAVEN";
const NAME: &str = "Poly Haven";
/// Where the HDRIs are kept, in the data folder.
pub const FOLDER: &str = "hdri";
const KEPT: Duration = Duration::from_secs(24 * 3600);
/// HDRIs in one answer of the list at most.
const MOST: usize = 400;
pub const RESOLUTIONS: [&str; 2] = ["1k", "2k"];
pub const CATEGORIES: [&str; 8] = ["outdoor", "indoor", "studio", "nature", "urban", "skies", "night", "sunrise-sunset"];
const UNREADABLE: &str = "Poly Haven's answer could not be read.";
const WHICH: &str = "Which HDRI? Give its Poly Haven id.";
const SIZES: &str = "Which size? 1k or 2k.";
const NO_SUCH: &str = "Poly Haven has no such HDRI.";

fn base() -> String {
    std::env::var(API_ENV).ok().filter(|one| !one.is_empty()).unwrap_or_else(|| API.into()).trim_end_matches('/').to_string()
}

fn site() -> Site {
    Site { json: true, ..Site::web(NAME) }
}

fn id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100 && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

/// An HDRI's file name: <id>_<resolution>.hdr.
pub fn file_name(id: &str, resolution: &str) -> String {
    format!("{id}_{resolution}.hdr")
}

/// (id, resolution) of a file name the list holds, None for any other name.
pub fn parsed(name: &str) -> Option<(String, String)> {
    static FORM: OnceLock<Regex> = OnceLock::new();
    let found = FORM.get_or_init(|| Regex::new(r"^([a-z0-9_-]{1,100})_(1k|2k)\.hdr$").expect("a valid pattern")).captures(name)?;
    Some((found[1].to_string(), found[2].to_string()))
}

async fn fetch(url: String) -> Done<Value> {
    let site = site();
    let answer = civitai::open_at(url, None, &site, civitai::TIMEOUT, 0).await?;
    let data = tokio::time::timeout(civitai::TIMEOUT, answer.into_body().collect())
        .await
        .map_err(|_| unreachable_at(NAME, "timed out"))?
        .map_err(|error| unreachable_at(NAME, error))?;
    serde_json::from_slice(&data.to_bytes()).map_err(|_| Trouble::Remote(UNREADABLE.into()))
}

type Catalogue = Arc<Vec<Value>>;
static KEPT_CATALOGUE: Mutex<Option<(Instant, Catalogue)>> = Mutex::new(None);

/// The HDRIs, each {id, name, categories, tags}, kept a day, most downloaded first as the API
/// gives them.
async fn catalogue() -> Done<Catalogue> {
    if let Some((when, list)) = KEPT_CATALOGUE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref() {
        if when.elapsed() < KEPT {
            return Ok(list.clone());
        }
    }
    let Value::Object(all) = fetch(format!("{}/assets?t=hdris", base())).await? else { return Err(Trouble::Remote(UNREADABLE.into())) };
    let strings = |value: &Value| -> Vec<Value> { value.as_array().into_iter().flatten().filter(|one| one.is_string()).take(20).cloned().collect() };
    let mut list: Vec<(i64, Value)> = all.iter()
        .filter(|(id, about)| id_ok(id) && about.is_object())
        .map(|(id, about)| {
            let name = about["name"].as_str().filter(|name| !name.trim().is_empty()).unwrap_or(id);
            (about["download_count"].as_i64().unwrap_or(0),
             json!({"id": id, "name": name, "categories": strings(&about["categories"]), "tags": strings(&about["tags"])}))
        })
        .collect();
    if list.is_empty() {
        return Err(Trouble::Remote(UNREADABLE.into()));
    }
    list.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1["id"].as_str().cmp(&b.1["id"].as_str())));
    let list: Catalogue = Arc::new(list.into_iter().map(|(_, one)| one).collect());
    *KEPT_CATALOGUE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((Instant::now(), list.clone()));
    Ok(list)
}

/// The HDRIs fetched: (id, resolution, file), in name order.
pub fn fetched(data: &Path) -> Vec<(String, String, PathBuf)> {
    let mut found: Vec<(String, String, PathBuf)> = std::fs::read_dir(data.join(FOLDER))
        .map(|entries| entries.flatten().filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let (id, resolution) = parsed(&name)?;
            entry.path().is_file().then(|| (id, resolution, entry.path()))
        }).collect())
        .unwrap_or_default();
    found.sort_by(|a, b| a.2.cmp(&b.2));
    found
}

/// GET /hdri/list: [{id, resolution, file}].
pub fn answer_list(data: &Path) -> Value {
    let hdris: Vec<Value> = fetched(data).into_iter()
        .map(|(id, resolution, path)| json!({"id": id, "resolution": resolution, "file": path.file_name().map(|name| name.to_string_lossy().into_owned())}))
        .collect();
    json!({"hdris": hdris})
}

/// GET /hdri/file?name: the path of a fetched HDRI, None for a name the list does not hold.
pub fn file_of(data: &Path, name: &str) -> Option<PathBuf> {
    parsed(name)?;
    let path = data.join(FOLDER).join(name);
    path.is_file().then_some(path)
}

/// GET /hdri/catalog?q&category: the HDRIs whose name or tags hold the words, of the category
/// asked for, MOST at most, each with the sizes fetched.
pub async fn answer_catalog(data: &Path, query: &std::collections::HashMap<String, String>) -> (u16, Value) {
    let asked = query.get("q").map(String::as_str).unwrap_or_default();
    let category = query.get("category").cloned().unwrap_or_default();
    if !category.is_empty() && !CATEGORIES.contains(&category.as_str()) {
        return (400, json!({"error": "That is not a kind of HDRI the list has."}));
    }
    let list = match catalogue().await {
        Ok(list) => list,
        Err(trouble) => return trouble.answer(),
    };
    let texts: Vec<String> = list
        .iter()
        .map(|one| {
            let tags = one["tags"].as_array().into_iter().flatten().filter_map(Value::as_str);
            plain(&std::iter::once(one["name"].as_str().unwrap_or("")).chain(tags).collect::<Vec<_>>().join(" "))
        })
        .collect();
    let words = Words::met(asked, |words| texts.iter().any(|text| words.all_in(text)));
    let matching: Vec<&Value> = list.iter().zip(&texts)
        .filter(|(_, text)| words.all_in(text))
        .map(|(one, _)| one)
        .filter(|one| category.is_empty() || one["categories"].as_array().is_some_and(|all| all.iter().any(|it| it.as_str() == Some(category.as_str()))))
        .collect();
    let have = fetched(data);
    let hdris: Vec<Value> = matching.iter().take(MOST).map(|one| {
        let id = one["id"].as_str().unwrap_or("");
        let sizes: Vec<&str> = have.iter().filter(|(got, _, _)| got == id).map(|(_, resolution, _)| resolution.as_str()).collect();
        let mut shown = (*one).clone();
        shown["fetched"] = json!(sizes);
        shown
    }).collect();
    (200, json!({"hdris": hdris, "total": matching.len()}))
}

/// POST /hdri/download {"id", "resolution"}: the .hdr into hdri/<id>_<resolution>.hdr.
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
    // 1k when not said; anything else said must be one of the sizes.
    let resolution = match body.get("resolution") {
        None | Some(Value::Null) => "1k".to_string(),
        Some(Value::String(size)) if RESOLUTIONS.contains(&size.as_str()) => size.clone(),
        Some(_) => return Err(Trouble::Bad(SIZES.into())),
    };
    let file = file_name(&id, &resolution);
    let folder = data.join(FOLDER);
    if folder.join(&file).exists() {
        return Err(Trouble::Bad(format!("{file} is there already.")));
    }
    let files = match fetch(format!("{}/files/{id}", base())).await {
        Ok(files) => files,
        Err(Trouble::Missing(_)) => return Err(Trouble::Missing(NO_SUCH.into())),
        Err(trouble) => return Err(trouble),
    };
    let wanted = &files["hdri"][resolution.as_str()]["hdr"];
    if files.get("hdri").is_none() {
        return Err(Trouble::Missing(NO_SUCH.into()));
    }
    let (Some(url), Some(size)) = (wanted["url"].as_str(), wanted["size"].as_u64()) else {
        return Err(Trouble::Missing(format!("Poly Haven has no {resolution} .hdr of this HDRI.")));
    };
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(Trouble::Remote(UNREADABLE.into()));
    }
    let shown = json!({
        "id": crate::new_id(), "state": "waiting", "error": "", "version": null, "model": id, "name": id, "file": file,
        "kind": "hdris", "folder": folder.to_string_lossy(), "size": size, "done": 0, "path": "", "source": "polyhaven", "remote": resolution,
    });
    let Value::Object(shown) = shown else { unreachable!("an object") };
    let target = folder.join(&file).to_string_lossy().into_owned();
    downloads.enqueue(Wanted { shown, target, url: url.to_string(), sha: String::new(), size: Some(size), source: Source::Web(NAME), replaces: None })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_of_files() {
        assert_eq!(file_name("abandoned_parking", "2k"), "abandoned_parking_2k.hdr");
        assert_eq!(parsed("abandoned_parking_2k.hdr"), Some(("abandoned_parking".into(), "2k".into())));
        assert_eq!(parsed("a-b_1k.hdr"), Some(("a-b".into(), "1k".into())));
        for other in ["abandoned_parking_4k.hdr", "Abandoned_1k.hdr", "x_1k.exr", "_1k.hdr", "../x_1k.hdr", "x_1k.hdr.part", "x 1k.hdr"] {
            assert_eq!(parsed(other), None, "{other}");
        }
        assert!(id_ok("abandoned_parking") && !id_ok("") && !id_ok("A") && !id_ok("a/b") && !id_ok(".."));
    }
}
