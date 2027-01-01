//! Reference images found on Openverse: openly licensed pictures searched by
//! words, and one the user picks kept as a reference card with its attribution in the card.
//! GET /openverse/search, GET /openverse/thumb, POST /openverse/take.
//!
//! - Openverse's terms (checked 2026-12-14): no key needed (100 requests a minute and 1000 a day
//!   for each address), no scraping of its catalogue (only what the user searches and picks is
//!   asked for), and an app must say it is made using Openverse but not endorsed or certified by
//!   it: the page says so where it searches.
//! - The rights are each picture's own licence, whichever it is: the page says it on every result
//!   and finds pictures by it (`licence`: one of LICENCES, or `free` for those that allow changes
//!   and any use); what is done with the picture is the user's to decide. The card keeps the title,
//!   creator, licence and source page, and the page shows them under it.
//! - The thumbnails go by way of this server: Openverse's site turns away the page's own requests
//!   (403, found 2026-12-22) and answers an app that says its name. It has none for most pictures
//!   of Wikimedia (424): those are asked of the picture's own site, small where the site has it.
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
/// The licences Openverse knows.
const LICENCES: [&str; 10] = ["cc0", "pdm", "by", "by-sa", "by-nc", "by-nc-sa", "by-nd", "by-nc-nd", "sampling+", "nc-sampling+"];
/// Those that allow changes and any use, asked for together as `free`. Openverse's own
/// "modification" filter lets non-commercial ones through.
const FREE: [&str; 4] = ["cc0", "pdm", "by", "by-sa"];
const UNREADABLE: &str = "Openverse's answer could not be read.";
const WORDS: &str = "Say what to look for.";
const PAGE_WRONG: &str = "That page cannot be asked for.";
const WHICH: &str = "Which picture? Give its Openverse id.";
const LICENCE_WRONG: &str = "Openverse has no such licence.";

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

/// The picture (or the answer) at an address, up to `most` bytes, `wait` for its start and for each piece of the rest.
pub(crate) async fn fetch(url: String, site: &Site, most: usize, wait: std::time::Duration) -> Done<Vec<u8>> {
    let answer = civitai::open_at(url, None, site, wait, 0).await?;
    let mut body = Limited::new(answer.into_body(), most);
    let mut data = Vec::new();
    // The wait is for each piece: a large one over a slow way comes in as long as it comes.
    while let Some(piece) = tokio::time::timeout(wait, body.frame()).await.map_err(|_| unreachable_at(&site.name, "timed out"))? {
        let piece = piece.map_err(|error| match error.downcast_ref::<http_body_util::LengthLimitError>() {
            Some(_) => Trouble::Bad("That picture is too large to keep.".into()),
            None => unreachable_at(&site.name, error),
        })?;
        if let Some(piece) = piece.data_ref() {
            data.extend_from_slice(piece);
        }
    }
    Ok(data)
}

async fn fetch_json(url: String) -> Done<Value> {
    let data = fetch(url, &site(true), 8 * 1024 * 1024, civitai::TIMEOUT).await?;
    serde_json::from_slice(&data).map_err(|_| Trouble::Remote(UNREADABLE.into()))
}

/// What the page and the card keep of a result: who made it, under which licence, from where.
fn shown(one: &Value) -> Option<Value> {
    let id = one["id"].as_str().filter(|id| id_ok(id))?;
    let licence = one["license"].as_str()?.to_lowercase();
    // One that Openverse adds later is shown by its name too.
    if !(1..=40).contains(&licence.len()) || !licence.chars().all(|c| c.is_ascii_alphanumeric() || "+-. ".contains(c)) || one["mature"] == json!(true) {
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

/// GET /openverse/search?q&page&licence: twenty pictures a page.
pub async fn answer_search(query: &std::collections::HashMap<String, String>) -> (u16, Value) {
    let words = query.get("q").map(|q| q.trim().to_string()).unwrap_or_default();
    if words.is_empty() || words.chars().count() > 200 {
        return (400, json!({"error": WORDS}));
    }
    let page = match query.get("page").map(String::as_str).unwrap_or("1").parse::<u64>() {
        Ok(page) if (1..=MOST_PAGES).contains(&page) => page,
        _ => return (400, json!({"error": PAGE_WRONG})),
    };
    let licences = match query.get("licence").map(String::as_str).unwrap_or("") {
        "" => String::new(),
        "free" => format!("&license={}", FREE.join(",")),
        one if LICENCES.contains(&one) => format!("&license={}", crate::hf::quote(one)),
        _ => return (400, json!({"error": LICENCE_WRONG})),
    };
    let url = format!("{}/v1/images/?q={}&page={page}&page_size={PAGE}{licences}&mature=false", base(), crate::hf::quote(&words));
    let found = match fetch_json(url).await {
        Ok(found) => found,
        Err(trouble) => return trouble.answer(),
    };
    let Some(results) = found["results"].as_array() else { return Trouble::Remote(UNREADABLE.into()).answer() };
    let pictures: Vec<Value> = results.iter().filter_map(shown).collect();
    remember(&pictures);
    let pages = found["page_count"].as_u64().unwrap_or(0).min(MOST_PAGES);
    (200, json!({"pictures": pictures, "page": page, "pages": pages, "count": found["result_count"].as_u64().unwrap_or(0)}))
}

/// The most a thumbnail may weigh; Openverse's own are 600 pixels wide.
const THUMB_BYTES: usize = 4 * 1024 * 1024;

/// What a picture's first bytes say it is: only what a page shows is passed on.
pub(crate) fn kind_of(data: &[u8]) -> Option<&'static str> {
    match data {
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// GET /openverse/thumb?id: the thumbnail of a found picture and its kind.
pub async fn answer_thumb(query: &std::collections::HashMap<String, String>) -> Result<(Vec<u8>, &'static str), (u16, Value)> {
    let id = query.get("id").map(|id| id.to_lowercase()).unwrap_or_default();
    if !id_ok(&id) {
        return Err((400, json!({"error": WHICH})));
    }
    match fetch(format!("{}/v1/images/{id}/thumb/", base()), &site(false), THUMB_BYTES, civitai::TIMEOUT).await {
        Ok(data) => {
            if let Some(kind) = kind_of(&data) {
                return Ok((data, kind));
            }
        }
        Err(trouble @ Trouble::Missing(_)) => return Err(trouble.answer()),
        Err(_) => {}
    }
    from_its_site(&id).await.map(|data| (data, "image/jpeg")).map_err(Trouble::answer)
}

/// Where the pictures of the last searches are, by id: a thumbnail Openverse lacks is asked of
/// the picture's site without asking Openverse about each (it counts what an address asks).
static FOUND: std::sync::Mutex<std::collections::VecDeque<(String, String, u64)>> = std::sync::Mutex::new(std::collections::VecDeque::new());
const REMEMBERED: usize = 400;
/// Few at a time: the sites count too.
static AT_ONCE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

fn remember(pictures: &[Value]) {
    let mut found = FOUND.lock().unwrap_or_else(|broken| broken.into_inner());
    for one in pictures {
        let (Some(id), Some(url)) = (one["id"].as_str(), one["url"].as_str()) else { continue };
        let id = id.to_lowercase();
        found.retain(|known| known.0 != id);
        found.push_back((id, url.to_string(), one["width"].as_u64().unwrap_or(0)));
    }
    while found.len() > REMEMBERED {
        found.pop_front();
    }
}

/// The side of a thumbnail made here, and the width asked of Wikimedia (one of those it keeps).
const SMALL: u32 = 500;

/// A Wikimedia picture's small copy on its own site; any other address as it is.
fn small_of(url: &str, width: u64) -> String {
    let start = "https://upload.wikimedia.org/wikipedia/";
    let parts: Vec<&str> = url.strip_prefix(start).map(|rest| rest.split(['?', '#']).next().unwrap_or(rest).split('/').collect()).unwrap_or_default();
    match parts[..] {
        [wiki, a, ab, name] if a != "thumb" && width > u64::from(SMALL) => {
            let kind = if name.to_lowercase().ends_with(".svg") { ".png" } else { "" };
            format!("{start}{wiki}/thumb/{a}/{ab}/{name}/{SMALL}px-{name}{kind}")
        }
        _ => url.to_string(),
    }
}

async fn from_its_site(id: &str) -> Done<Vec<u8>> {
    let known = FOUND.lock().unwrap_or_else(|broken| broken.into_inner()).iter().find(|one| one.0 == id).cloned();
    let (url, width) = match known {
        Some((_, url, width)) => (url, width),
        None => {
            let about = shown(&fetch_json(format!("{}/v1/images/{id}/", base())).await?).ok_or_else(|| Trouble::Remote(UNREADABLE.into()))?;
            (about["url"].as_str().unwrap_or("").to_string(), about["width"].as_u64().unwrap_or(0))
        }
    };
    let _turn = AT_ONCE.acquire().await.map_err(|_| Trouble::Remote(UNREADABLE.into()))?;
    let bytes = fetch(small_of(&url, width), &Site { json: false, ..Site::web("The picture's site") }, references::MAX_BYTES, civitai::TIMEOUT).await?;
    tokio::task::spawn_blocking(move || pictures::brought(&bytes).map(|opened| pictures::jpeg(&pictures::thumbnail(&opened.rgb, SMALL), 85)))
        .await
        .ok()
        .flatten()
        .ok_or_else(|| Trouble::Remote(UNREADABLE.into()))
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
        return Err(Trouble::Remote(UNREADABLE.into()));
    };
    let url = source["url"].as_str().unwrap_or("").to_string();
    let provider = { let named = text_or(source.get("provider")); if named.is_empty() { "The picture's site".to_string() } else { named } };
    let bytes = fetch(url, &Site { json: false, ..Site::web(&provider) }, references::MAX_BYTES, civitai::TIMEOUT).await?;
    let data_folder = data.to_path_buf();
    let title = text_or(source.get("title"));
    source.remove("thumbnail");
    source.insert("site".into(), json!(NAME));
    tokio::task::spawn_blocking(move || {
        let Some(opened) = pictures::brought(&bytes) else { return Err(Trouble::Bad("That file is not a picture.".into())) };
        let mut more = Map::new();
        more.insert("source".into(), Value::Object(source));
        let card = references::add_with(&data_folder, &opened.rgb, &title, more).map_err(|_| Trouble::Remote("The reference image could not be saved.".into()))?;
        Ok(json!({"card": card, "cards": references::listed(&data_folder)}))
    })
    .await
    .map_err(|_| Trouble::Remote("The reference image could not be saved.".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_pictures_are_passed_on() {
        for (data, kind) in [(&b"\xFF\xD8\xFF\xE0"[..], Some("image/jpeg")), (b"\x89PNG\r\n", Some("image/png")), (b"GIF89a", Some("image/gif")),
                             (b"RIFF\0\0\0\0WEBPVP8 ", Some("image/webp")), (b"RIFF\0\0\0\0WAVE", None), (b"<svg onload=1>", None), (b"<html>", None), (b"", None)] {
            assert_eq!(kind_of(data), kind, "{data:?}");
        }
    }

    /// [MODEL-226] The wait is for each piece: what keeps coming comes in whole, what stops is given up.
    #[tokio::test]
    async fn a_large_one_over_a_slow_way_comes_in_whole() {
        use std::time::Duration;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = format!("http://{}/clip", listener.local_addr().unwrap());
        tokio::spawn(async move {
            // The second one stops after its first piece.
            for pieces in [8, 1] {
                let (mut line, _) = listener.accept().await.unwrap();
                tokio::spawn(async move {
                    let _ = line.read(&mut [0; 4096]).await;
                    line.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\n").await.unwrap();
                    for _ in 0..pieces {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        line.write_all(b"x").await.unwrap();
                        line.flush().await.unwrap();
                    }
                    tokio::time::sleep(Duration::from_secs(5)).await;
                });
            }
        });
        let wait = Duration::from_millis(800);
        assert_eq!(fetch(at.clone(), &site(false), 100, wait).await.ok(), Some(vec![b'x'; 8]));
        assert!(fetch(at, &site(false), 100, wait).await.is_err());
    }

    #[test]
    fn a_small_copy_of_a_wikimedia_picture() {
        let whole = "https://upload.wikimedia.org/wikipedia/commons/7/7d/A%20b.jpg";
        assert_eq!(small_of(whole, 2448), "https://upload.wikimedia.org/wikipedia/commons/thumb/7/7d/A%20b.jpg/500px-A%20b.jpg");
        assert_eq!(small_of("https://upload.wikimedia.org/wikipedia/commons/7/7d/A.SVG", 900), "https://upload.wikimedia.org/wikipedia/commons/thumb/7/7d/A.SVG/500px-A.SVG.png");
        assert_eq!(small_of(&format!("{whole}?utm_source=commons.wikimedia.org&utm_campaign=a/b"), 2448), small_of(whole, 2448));
        // Small already, of unknown width, a thumbnail as it is, or on another site.
        for (url, width) in [(whole, 500), (whole, 0), ("https://upload.wikimedia.org/wikipedia/commons/thumb/7/7d/A.jpg/500px-A.jpg", 900),
                             ("https://upload.wikimedia.org/wikipedia/commons/A.jpg", 900), ("https://live.staticflickr.com/7/7d/1/A.jpg", 900)] {
            assert_eq!(small_of(url, width), url);
        }
    }

    #[test]
    fn the_last_found_are_remembered() {
        let one = |n: usize| json!({"id": format!("{n:08}-F870-47f7-bdec-49cd2eb5f173"), "url": format!("https://x/{n}.jpg"), "width": n});
        remember(&(0..REMEMBERED + 5).map(one).collect::<Vec<_>>());
        remember(&[one(REMEMBERED), json!({"id": 5})]);
        let found = FOUND.lock().unwrap();
        assert_eq!(found.len(), REMEMBERED);
        assert_eq!(found.back().unwrap().0, format!("{REMEMBERED:08}-f870-47f7-bdec-49cd2eb5f173"));
        assert!(!found.iter().any(|known| known.1 == "https://x/4.jpg"));
    }

    #[test]
    fn ids_and_what_is_offered() {
        assert!(id_ok("94f51e61-f870-47f7-bdec-49cd2eb5f173"));
        for bad in ["", "94f51e61f87047f7bdec49cd2eb5f173", "94f51e61-f870-47f7-bdec-49cd2eb5f17", "../../../../../../../../../../../../x", "94f51e61-f870-47f7-bdec-49cd2eb5f17g"] {
            assert!(!id_ok(bad), "{bad}");
        }
        let one = |licence: &str, mature: bool| json!({"id": "94f51e61-f870-47f7-bdec-49cd2eb5f173", "license": licence, "mature": mature,
                                                       "url": "https://x/y.jpg", "creator_url": "javascript:alert(1)"});
        for licence in LICENCES.into_iter().chain(["BY", "by-new"]) {
            assert_eq!(shown(&one(licence, false)).unwrap()["license"], json!(licence.to_lowercase()));
        }
        for not in ["", "<b>", "by\nby"] {
            assert!(shown(&one(not, false)).is_none(), "{not}");
        }
        assert!(shown(&one("by", true)).is_none());
        assert_eq!(shown(&one("by", false)).unwrap()["creatorUrl"], json!(""));
        assert!(shown(&json!({"id": "94f51e61-f870-47f7-bdec-49cd2eb5f173", "license": "by", "url": "file:///etc/passwd"})).is_none());
    }
}
