//! Reference pictures found on Openverse (ROADMAP 3a): openly licensed pictures searched by
//! words, and one the user picks kept as a reference card with its attribution in the card.
//! GET /openverse/search, POST /openverse/take.
//!
//! - Openverse's terms (checked 2026-12-14): no key needed (100 requests a minute and 1000 a day
//!   for each address), no scraping of its catalogue (only what the user searches and picks is
//!   asked for), and an app must say it is made using Openverse but not endorsed or certified by
//!   it: the page says so where it searches.
//! - The rights are each picture's own licence: only those that allow changes are offered (CC0,
//!   public domain, BY, BY-SA, and with "commercial" only those that allow that too). The card
//!   keeps the title, creator, licence and source page, and the page shows them under it.
//! - Pictures marked mature are left out. The picture itself comes from the provider's own
//!   site (Flickr, Wikimedia...), up to references::MAX_BYTES.
//! - For tests, the address: NYXD_OPENVERSE.

use std::path::Path;

use http_body_util::{BodyExt, Limited};
use serde_json::{json, Map, Value};

use crate::civitai::{self, text_or, unreachable_at, Done, Site, Trouble};
use crate::{pictures, references};

pub const API: &str = "https://api.openverse.org";
pub const API_ENV: &str = "NYXD_OPENVERSE";
const NAME: &str = "Openverse";
/// Results on a page: the most Openverse gives without a key.
const PAGE: usize = 20;
/// Pages asked for at most.
const MOST_PAGES: u64 = 50;
/// The licences whose pictures may be changed: a reference is followed, not copied, but the
/// picture made from it is a change of it.
const CHANGEABLE: [&str; 4] = ["cc0", "pdm", "by", "by-sa"];
const UNREADABLE: &str = "Openverse's answer could not be read.";
const WORDS: &str = "Say what to look for.";
const PAGE_WRONG: &str = "That page cannot be asked for.";
const USES: &str = "That is not a use the search knows.";
const WHICH: &str = "Which picture? Give its Openverse id.";
const NOT_FREE: &str = "This picture's licence does not let it be changed; it is not taken.";

fn base() -> String {
    std::env::var(API_ENV).ok().filter(|one| !one.is_empty()).unwrap_or_else(|| API.into()).trim_end_matches('/').to_string()
}

fn site(json: bool) -> Site {
    Site { json, ..Site::web(NAME) }
}

/// An Openverse id: a UUID.
pub fn id_ok(id: &str) -> bool {
    id.len() == 36 && id.chars().enumerate().all(|(at, c)| if [8, 13, 18, 23].contains(&at) { c == '-' } else { c.is_ascii_hexdigit() })
}

async fn fetch(url: String, site: &Site, most: usize) -> Done<Vec<u8>> {
    let answer = civitai::open_at(url, None, site, civitai::TIMEOUT, 0).await?;
    let data = tokio::time::timeout(civitai::TIMEOUT, Limited::new(answer.into_body(), most).collect())
        .await
        .map_err(|_| unreachable_at(&site.name, "timed out"))?
        .map_err(|error| match error.downcast_ref::<http_body_util::LengthLimitError>() {
            Some(_) => Trouble::Bad("That picture is too large to keep.".into()),
            None => unreachable_at(&site.name, error),
        })?;
    Ok(data.to_bytes().to_vec())
}

async fn fetch_json(url: String) -> Done<Value> {
    let data = fetch(url, &site(true), 8 * 1024 * 1024).await?;
    serde_json::from_slice(&data).map_err(|_| Trouble::Remote(UNREADABLE.into()))
}

/// What the page and the card keep of a result: who made it, under which licence, from where.
fn shown(one: &Value) -> Option<Value> {
    let id = one["id"].as_str().filter(|id| id_ok(id))?;
    let licence = one["license"].as_str()?.to_lowercase();
    if !CHANGEABLE.contains(&licence.as_str()) || one["mature"] == json!(true) {
        return None;
    }
    let url = one["url"].as_str().filter(|url| url.starts_with("https://") || url.starts_with("http://"))?;
    let link = |key: &str| one[key].as_str().filter(|url| url.starts_with("https://") || url.starts_with("http://")).unwrap_or("").to_string();
    Some(json!({
        "id": id, "title": text_or(one.get("title")), "creator": text_or(one.get("creator")), "creatorUrl": link("creator_url"),
        "license": licence, "licenseVersion": text_or(one.get("license_version")), "licenseUrl": link("license_url"),
        "landing": link("foreign_landing_url"), "attribution": text_or(one.get("attribution")), "provider": text_or(one.get("provider")),
        "url": url, "thumbnail": link("thumbnail"),
        "width": one["width"].as_u64(), "height": one["height"].as_u64(),
    }))
}

/// GET /openverse/search?q&page&use: twenty pictures a page; `use` "change" (the usual) or
/// "commercial" (those that may be sold too).
pub async fn answer_search(query: &std::collections::HashMap<String, String>) -> (u16, Value) {
    let words = query.get("q").map(|q| q.trim().to_string()).unwrap_or_default();
    if words.is_empty() || words.chars().count() > 200 {
        return (400, json!({"error": WORDS}));
    }
    let page = match query.get("page").map(String::as_str).unwrap_or("1").parse::<u64>() {
        Ok(page) if (1..=MOST_PAGES).contains(&page) => page,
        _ => return (400, json!({"error": PAGE_WRONG})),
    };
    let licence_type = match query.get("use").map(String::as_str).unwrap_or("change") {
        "change" | "" => "modification",
        "commercial" => "commercial,modification",
        _ => return (400, json!({"error": USES})),
    };
    let url = format!("{}/v1/images/?q={}&page={page}&page_size={PAGE}&license_type={licence_type}&mature=false", base(), crate::hf::quote(&words));
    let found = match fetch_json(url).await {
        Ok(found) => found,
        Err(trouble) => return trouble.answer(),
    };
    let Some(results) = found["results"].as_array() else { return Trouble::Remote(UNREADABLE.into()).answer() };
    let pictures: Vec<Value> = results.iter().filter_map(shown).collect();
    let pages = found["page_count"].as_u64().unwrap_or(0).min(MOST_PAGES);
    (200, json!({"pictures": pictures, "page": page, "pages": pages, "count": found["result_count"].as_u64().unwrap_or(0)}))
}

/// POST /openverse/take {"id"}: the picture kept as a reference card, its attribution with it.
pub async fn answer_take(data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    match take(data, body).await {
        Ok(answer) => (200, answer),
        Err(trouble) => trouble.answer(),
    }
}

async fn take(data: &Path, body: &Map<String, Value>) -> Done<Value> {
    let id = body.get("id").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    if !id_ok(&id) {
        return Err(Trouble::Bad(WHICH.into()));
    }
    let about = match fetch_json(format!("{}/v1/images/{id}/", base())).await {
        Err(Trouble::Missing(_)) => return Err(Trouble::Missing("Openverse has no such picture.".into())),
        other => other?,
    };
    if about["mature"] == json!(true) {
        return Err(Trouble::Bad("This picture is marked mature; it is not taken.".into()));
    }
    let Some(Value::Object(mut source)) = shown(&about) else {
        return Err(if about["id"].is_string() && about["url"].is_string() { Trouble::Bad(NOT_FREE.into()) } else { Trouble::Remote(UNREADABLE.into()) });
    };
    let url = source["url"].as_str().unwrap_or("").to_string();
    let provider = { let named = text_or(source.get("provider")); if named.is_empty() { "The picture's site".to_string() } else { named } };
    let bytes = fetch(url, &Site { json: false, ..Site::web(&provider) }, references::MAX_BYTES).await?;
    let data_folder = data.to_path_buf();
    let title = text_or(source.get("title"));
    source.remove("thumbnail");
    source.insert("site".into(), json!(NAME));
    tokio::task::spawn_blocking(move || {
        let Some(opened) = pictures::open(&bytes) else { return Err(Trouble::Bad("That file is not a picture.".into())) };
        let mut more = Map::new();
        more.insert("source".into(), Value::Object(source));
        let card = references::add_with(&data_folder, &opened.rgb, &title, more).map_err(|_| Trouble::Remote("The reference card could not be saved.".into()))?;
        Ok(json!({"card": card, "cards": references::listed(&data_folder)}))
    })
    .await
    .map_err(|_| Trouble::Remote("The reference card could not be saved.".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_what_is_offered() {
        assert!(id_ok("94f51e61-f870-47f7-bdec-49cd2eb5f173"));
        for bad in ["", "94f51e61f87047f7bdec49cd2eb5f173", "94f51e61-f870-47f7-bdec-49cd2eb5f17", "../../../../../../../../../../../../x", "94f51e61-f870-47f7-bdec-49cd2eb5f17g"] {
            assert!(!id_ok(bad), "{bad}");
        }
        let one = |licence: &str, mature: bool| json!({"id": "94f51e61-f870-47f7-bdec-49cd2eb5f173", "license": licence, "mature": mature,
                                                       "url": "https://x/y.jpg", "creator_url": "javascript:alert(1)"});
        for free in ["cc0", "pdm", "by", "by-sa", "BY"] {
            assert!(shown(&one(free, false)).is_some(), "{free}");
        }
        for not in ["by-nd", "by-nc", "by-nc-sa", "by-nc-nd", "sampling+", "nc-sampling+", ""] {
            assert!(shown(&one(not, false)).is_none(), "{not}");
        }
        assert!(shown(&one("by", true)).is_none());
        assert_eq!(shown(&one("by", false)).unwrap()["creatorUrl"], json!(""));
        assert!(shown(&json!({"id": "94f51e61-f870-47f7-bdec-49cd2eb5f173", "license": "by", "url": "file:///etc/passwd"})).is_none());
    }
}
