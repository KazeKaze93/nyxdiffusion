//! Hugging Face Hub as a second source of models beside Civitai: searching, a
//! repository's model files, and downloads into the host's folder for the kind the user picks,
//! through the same line as Civitai's (downloads.rs). GET/POST /hf/key, GET /hf/search,
//! GET /hf/model, POST /hf/download. Asked only when the page asks.
//!
//! - The token is optional: from the environment (HF_TOKEN), else the data folder's
//!   hf-token.json, closed by the system's own store (vault.rs). Only its last four characters are ever shown. It goes only to the Hub's own
//!   host, never to the file store a download is redirected to (its addresses are signed), nor to
//!   another address set in the Hub's place (civitai::key_for).
//! - A gated repository lists its files to anyone but gives them only with a token whose owner
//!   was let in, on the repository's page: without one it is refused before it starts.
//! - A file is checked by the sha256 its listing gives (Git LFS); a small file has none and is
//!   checked by its size. A file split in parts (`-00001-of-00003`) is not taken: the host loads
//!   single files.
//! - The Hub's address can be changed for tests (NYXD_HF).

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, OnceLock};

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::civitai::{self, text_or, Done, Site, Trouble};
use crate::downloads::{safe_name, Downloads, Source, Wanted};
use crate::{catalog_pictures, models, py};

pub const API: &str = "https://huggingface.co";
pub const API_ENV: &str = "NYXD_HF";
pub const KEY_ENV: &str = "HF_TOKEN";
pub const KEY_FILE: &str = "hf-token.json";
const NAME: &str = "Hugging Face";
pub(crate) const AGENT: &str = "NyxDiffusion (+https://github.com/KazeKaze93/nyxdiffusion)";
const ELSEWHERE: &str = "This model needs your token, and the token goes only to Hugging Face. It cannot be fetched from another address.";
const UNREADABLE: &str = "Hugging Face's answer could not be read.";
pub const GATED: &str = "This model needs access: request it on its Hugging Face page, then give NyxDiffusion your token.";
/// Models on a page of the search.
const PAGE: usize = 30;
/// Files of a repository listed at most.
const MOST_FILES: usize = 500;
/// The Hub's names of what NyxDiffusion can make with a model.
const PURPOSES: [&str; 6] = ["text-to-image", "image-to-image", "text-to-video", "image-to-video", "text-to-audio", "image-to-3d"];
/// The Hub's tag of repositories with whole model files, as this engine loads them.
const SINGLE_FILE: &str = "diffusion-single-file";
const TYPES: [&str; 5] = ["", "lora", "controlnet", "vae", "textual_inversion"];
const FORMATS: [&str; 3] = ["", "safetensors", "gguf"];
/// Repositories asked for of each part of a search of several.
const PART_PAGE: usize = 10;
const SORTS: [&str; 4] = ["downloads", "likes", "trendingScore", "lastModified"];
/// Where a file can go: the host's folders of each kind.
pub const KINDS: [&str; 9] = ["checkpoints", "loras", "embeddings", "diffusion_models", "text_encoders", "clip_vision", "vae", "controlnet", "upscale_models"];
const MODEL_ENDINGS: [&str; 7] = [".safetensors", ".gguf", ".sft", ".ckpt", ".pt", ".pth", ".bin"];

fn environment() -> Option<String> {
    std::env::var(KEY_ENV).ok()
}

/// The Hub's address, without a closing slash.
pub fn base() -> String {
    std::env::var(API_ENV).ok().filter(|given| !given.is_empty()).unwrap_or_else(|| API.to_string()).trim_end_matches('/').to_string()
}

fn host_of(base: &str) -> String {
    base.parse::<axum::http::Uri>().ok().and_then(|uri| uri.authority().map(|one| one.as_str().to_string())).unwrap_or_default()
}

/// Whether the token is kept from the address in use: one set in the Hub's place.
fn withheld() -> bool {
    civitai::key_for(&base(), API, "key").is_empty()
}

/// The Hub as the server asks it, with the token of this moment.
pub(crate) fn site(data: &Path) -> Site {
    let base = base();
    let locked = if withheld() { ELSEWHERE } else { GATED };
    Site { name: NAME.into(), host: host_of(&base), key: civitai::key_for(&base, API, &token_of(data)), json: true, agent: AGENT, locked: locked.into(), locked_403: true, gzip: false, leads: None }
}

pub fn token_of(data: &Path) -> String {
    civitai::kept_key(environment(), &data.join(KEY_FILE))
}

/// Whether the Hub answers at all, asked as anybody.
pub(crate) async fn reachable() -> Done<()> {
    civitai::open_at(format!("{}/api/models?limit=1", base()), None, &Site::web(NAME), std::time::Duration::from_secs(20), 0).await.map(|_| ())
}

/// GET /hf/key.
pub fn shown(data: &Path) -> Value {
    civitai::shown_key(environment(), &data.join(KEY_FILE))
}

/// POST /hf/key: keep a token, an empty one takes it away.
pub fn answer_key_set(data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    civitai::set_key(environment(), &data.join(KEY_FILE), body, key_form(), "That does not look like a Hugging Face token: it starts with hf_.")
}

fn key_form() -> &'static Regex {
    static FORM: OnceLock<Regex> = OnceLock::new();
    FORM.get_or_init(|| Regex::new(r"^hf_[A-Za-z0-9_\-]{8,200}$").expect("a valid pattern"))
}

fn unreadable() -> Trouble {
    Trouble::Remote(UNREADABLE.into())
}

/// The next page's cursor in a `Link` header: `<...&cursor=X>; rel="next"`.
fn next_cursor(link: &str) -> Option<String> {
    for part in link.split(',') {
        let (address, rest) = part.trim().split_once('>')?;
        if !rest.replace(' ', "").contains("rel=\"next\"") {
            continue;
        }
        let query = address.trim_start_matches('<').split_once('?')?.1;
        let cursor = query.split('&').find_map(|pair| pair.strip_prefix("cursor="))?;
        return cursor_ok(cursor).then(|| cursor.to_string());
    }
    None
}

/// A cursor as the Hub makes them, passed back as it came: nothing that could change the query.
fn cursor_ok(cursor: &str) -> bool {
    !cursor.is_empty() && cursor.len() <= 1000 && cursor.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"%_-.=".contains(&byte))
}

/// JSON from the Hub, with the next page's cursor when the answer has one.
async fn fetch(url: String, site: &Site) -> Done<(Value, Option<String>)> {
    let name = (url.clone(), site.key.clone());
    if let Some(found) = civitai::remembered(&name) {
        return Ok((found[0].clone(), found[1].as_str().map(str::to_string)));
    }
    let site = &Site { gzip: true, ..site.clone() };
    let answer = civitai::open_at(url, None, site, civitai::TIMEOUT, 0).await?;
    let next = answer.headers().get("link").and_then(|value| value.to_str().ok()).and_then(next_cursor);
    let data = civitai::unpacked(answer, NAME).await?.ok_or_else(unreadable)?;
    let value: Value = serde_json::from_slice(&data).map_err(|_| unreadable())?;
    civitai::remember(name, &json!([value, next]));
    Ok((value, next))
}

pub(crate) fn quote(text: &str) -> String {
    text.bytes()
        .map(|byte| if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) { (byte as char).to_string() } else { format!("%{byte:02X}") })
        .collect()
}

/// A repository's id: `owner/name` or a bare `name`, of the characters the Hub allows.
pub fn id_ok(id: &str) -> bool {
    static FORM: OnceLock<Regex> = OnceLock::new();
    FORM.get_or_init(|| Regex::new(r"^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,95}/)?[A-Za-z0-9][A-Za-z0-9._-]{0,95}$").expect("a valid pattern")).is_match(id)
        && !id.contains("..")
}

fn strings(value: Option<&Value>, most: usize) -> Vec<String> {
    value.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).take(most).map(str::to_string).collect()
}

fn count(value: Option<&Value>) -> u64 {
    value.and_then(Value::as_u64).unwrap_or(0)
}

/// Whether a listing says the repository is gated: false, or "auto" / "manual" / true.
fn gated(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::String(text)) => !text.is_empty() && text != "false",
        Some(_) => true,
    }
}

/// The tags worth showing: not the Hub's own bookkeeping (regions, endpoints, licences, arXiv).
fn shown_tags(value: Option<&Value>) -> Vec<String> {
    strings(value, 200)
        .into_iter()
        .filter(|tag| !["region:", "endpoints", "license:", "arxiv:", "deploy:", "base_model:"].iter().any(|start| tag.starts_with(start)))
        .take(10)
        .collect()
}

/// GET /hf/search: repositories by words, a purpose, a type, a format and an order. Unless `all`
/// is given, only what NyxDiffusion can run: the Hub takes one purpose a request, so without one
/// chosen each is asked for by itself, and the single-file repositories beside them (their pages
/// often name no purpose). Such a page's cursor is theirs at commas, '' for one that has ended.
pub async fn answer_search(data: &Path, query: &HashMap<String, String>) -> (u16, Value) {
    let text = |name: &str| query.get(name).map(|one| py::strip(one).to_string()).unwrap_or_default();
    let (purpose, kind, format) = (text("purpose"), text("type"), text("format"));
    let all = text("all") == "1";
    // Any other filter the Hub has: its tags, as its own page writes them (`license:mit`, `diffusers`,
    // `base_model:owner/name`).
    let tags: Vec<String> = text("tags").split(',').filter(|one| !one.is_empty()).map(str::to_string).collect();
    if tags.len() > 5 || !tags.iter().all(|one| tag_ok(one)) {
        return (400, json!({"error": "That search filter is not available."}));
    }
    if !(purpose.is_empty() || (tag_ok(&purpose) && !purpose.contains(':'))) || !TYPES.contains(&kind.as_str()) || !FORMATS.contains(&format.as_str()) {
        return (400, json!({"error": "That search filter is not available."}));
    }
    let sort = Some(text("sort")).filter(|one| !one.is_empty()).unwrap_or_else(|| "downloads".into());
    if !SORTS.contains(&sort.as_str()) {
        return (400, json!({"error": "That sort order is not available."}));
    }
    let parts: Vec<String> = if !purpose.is_empty() {
        vec![format!("&pipeline_tag={purpose}")]
    } else if all {
        vec![String::new()]
    } else {
        PURPOSES.iter().map(|one| format!("&pipeline_tag={one}")).chain([format!("&filter={SINGLE_FILE}")]).collect()
    };
    let cursor = text("cursor");
    let cursors: Vec<&str> = if cursor.is_empty() { vec![""; parts.len()] } else { cursor.split(',').collect() };
    if cursors.len() != parts.len() || cursors.iter().any(|one| !one.is_empty() && !cursor_ok(one)) {
        return (400, json!({"error": "That page cannot be asked for."}));
    }
    let words: String = text("q").chars().take(200).collect();
    let limit = if parts.len() == 1 { PAGE } else { PART_PAGE };
    let mut asked = tokio::task::JoinSet::new();
    for (at, (part, from)) in parts.iter().zip(&cursors).enumerate() {
        // A part that has ended is not asked for again.
        if !cursor.is_empty() && from.is_empty() {
            continue;
        }
        let mut url = format!("{}/api/models?sort={sort}&direction=-1&limit={limit}{part}", base());
        if !words.is_empty() {
            url.push_str(&format!("&search={}", quote(&words)));
        }
        for tag in [&kind, &format].into_iter().chain(&tags) {
            if !tag.is_empty() {
                url.push_str(&format!("&filter={}", quote(tag)));
            }
        }
        for field in ["gated", "downloads", "likes", "pipeline_tag", "tags", "lastModified", "trendingScore", "widgetData", "cardData", "baseModels"] {
            url.push_str(&format!("&expand%5B%5D={field}"));
        }
        if !from.is_empty() {
            url.push_str(&format!("&cursor={from}"));
        }
        let site = site(data);
        asked.spawn(async move { (at, fetch(url, &site).await) });
    }
    let mut next = vec![String::new(); parts.len()];
    let mut pages: Vec<Vec<Value>> = vec![Vec::new(); parts.len()];
    while let Some(done) = asked.join_next().await {
        let (at, found) = match done {
            Ok((at, Ok((Value::Array(items), more)))) => (at, (items, more)),
            Ok((_, Err(trouble))) => return trouble.answer(),
            _ => return unreadable().answer(),
        };
        pages[at] = found.0;
        next[at] = found.1.unwrap_or_default();
    }
    let mut items: Vec<Value> = pages.into_iter().flatten().filter(|item| item.get("id").and_then(Value::as_str).is_some_and(id_ok)).collect();
    if parts.len() > 1 {
        match sort.as_str() {
            "lastModified" => items.sort_by_key(|item| std::cmp::Reverse(text_or(item.get("lastModified")))),
            name => {
                let score = |item: &Value| item.get(name).and_then(Value::as_f64).unwrap_or(0.0);
                items.sort_by(|a, b| score(b).total_cmp(&score(a)));
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    items.retain(|item| seen.insert(text_or(item.get("id"))));
    let models: Vec<Value> = items
        .iter()
        .map(|item| {
            json!({"id": item["id"], "downloads": count(item.get("downloads")), "likes": count(item.get("likes")),
                   "pipeline": text_or(item.get("pipeline_tag")), "tags": shown_tags(item.get("tags")), "gated": gated(item.get("gated")),
                   "updated": text_or(item.get("lastModified")), "picture": picture_of(item).0, "adult": adult(item),
                   "baseModel": text_or(item.pointer("/baseModels/models/0/id"))})
        })
        .collect();
    let next = if next.iter().all(String::is_empty) { Value::Null } else { json!(next.join(",")) };
    (200, json!({"models": models, "next": next}))
}

/// The model a repository says it was made from: a card names one, or a list whose first is meant.
fn made_from(info: &Value) -> String {
    let said = info.pointer("/cardData/base_model");
    let one = said.and_then(|said| said.as_str().or_else(|| said.as_array()?.first()?.as_str())).unwrap_or_default();
    one.chars().take(200).collect()
}

/// A tag of the Hub that can be asked for.
fn tag_ok(tag: &str) -> bool {
    !tag.is_empty() && tag.len() <= 200 && tag.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.:/".contains(&byte))
}

/// A picture of what a repository makes, and the address of one that lies on another site: the
/// first of the examples on its page, else its card's own; "" when it has none. Only what lies on
/// the Catalog's own sites is shown by itself, the other is a link.
fn picture_of(item: &Value) -> (String, String) {
    let shown = |url: &str| url.starts_with("https://") && [".png", ".jpg", ".jpeg", ".webp", ".gif"].iter().any(|ending| url.split('?').next().unwrap_or("").to_lowercase().ends_with(ending));
    let id = text_or(item.get("id"));
    let whole = |url: &str| if url.contains("://") { url.to_string() } else { format!("{API}/{id}/resolve/main/{}", url.trim_start_matches("./").trim_start_matches('/')) };
    let examples = item.get("widgetData").and_then(Value::as_array).into_iter().flatten().filter_map(|one| one.pointer("/output/url").and_then(Value::as_str));
    let named = examples.chain(item.pointer("/cardData/thumbnail").and_then(Value::as_str)).map(whole).filter(|url| shown(url));
    let (own, other): (Vec<String>, Vec<String>) = named.partition(|url| url.parse().is_ok_and(|uri| catalog_pictures::of_the_catalog(&uri)));
    let first = |some: Vec<String>| some.into_iter().next().unwrap_or_default();
    (first(own), first(other))
}

/// A picture among a repository's files that is likely an example and not a drawing about the
/// model; "" when there is none.
fn picture_in(info: &Value, id: &str) -> String {
    let about = ["logo", "icon", "badge", "arch", "chart", "bench", "diagram", "graph", "table", "qr", "wechat", "banner", "score", "arena", "overview", "pipeline", "compar", "result", "eval", "spectro", "wave"];
    info.get("siblings").and_then(Value::as_array).into_iter().flatten()
        .filter(|one| one.get("size").and_then(Value::as_u64).is_some_and(|size| (10_000..4_000_000).contains(&size)))
        .filter_map(|one| one.get("rfilename").and_then(Value::as_str))
        .filter(|path| path_ok(path))
        .find(|path| {
            let lower = path.to_lowercase();
            [".png", ".jpg", ".jpeg", ".webp"].iter().any(|ending| lower.ends_with(ending)) && !about.iter().any(|word| lower.contains(word))
        })
        .map(|path| format!("{API}/{id}/resolve/main/{}", path.split('/').map(quote).collect::<Vec<_>>().join("/")))
        .unwrap_or_default()
}

/// Whether a repository says it is not for everyone.
fn adult(item: &Value) -> bool {
    strings(item.get("tags"), 500).iter().any(|tag| tag == "not-for-all-audiences")
}

/// GET /hf/filters: the purposes, libraries and licences the Hub's own page filters by.
pub async fn answer_filters(data: &Path) -> (u16, Value) {
    let found = match fetch(format!("{}/api/models-tags-by-type", base()), &site(data)).await {
        Ok((found, _)) => found,
        Err(trouble) => return trouble.answer(),
    };
    let of = |key: &str| -> Vec<Value> {
        found.get(key).and_then(Value::as_array).into_iter().flatten()
            .filter(|one| one.get("id").and_then(Value::as_str).is_some_and(tag_ok))
            .map(|one| json!({"id": one["id"], "label": text_or(one.get("label")), "group": text_or(one.get("subType"))}))
            .collect()
    };
    (200, json!({"purposes": of("pipeline_tag"), "libraries": of("library"), "licenses": of("license")}))
}

/// GET /hf/account: whose the token in use is.
pub async fn answer_account(data: &Path) -> (u16, Value) {
    if withheld() {
        return Trouble::Remote("The token was not checked: it goes only to Hugging Face, and another address is set.".into()).answer();
    }
    civitai::account_said(civitai::whose(format!("{}/api/whoami-v2", base()), &site(data), "name").await)
}

/// Whether the Hub refuses this token; one it cannot be asked about is not refused. One that is
/// no token by its form is not sent.
pub async fn refused_key(data: &Path, body: &Map<String, Value>) -> bool {
    let key = py::strip(&text_or(body.get("key"))).to_string();
    if !key_form().is_match(&key) || withheld() {
        return false;
    }
    let site = Site { key, ..site(data) };
    matches!(civitai::whose(format!("{}/api/whoami-v2", base()), &site, "name").await, Ok(None))
}

/// A file split in parts, as `model-00001-of-00003.safetensors`.
fn split(path: &str) -> bool {
    static FORM: OnceLock<Regex> = OnceLock::new();
    FORM.get_or_init(|| Regex::new(r"-\d{5}-of-\d{5}\.[A-Za-z0-9]+$").expect("a valid pattern")).is_match(path)
}

fn is_model_file(path: &str) -> bool {
    let lower = path.to_lowercase();
    MODEL_ENDINGS.iter().any(|ending| lower.ends_with(ending))
}

/// A path inside a repository that can be asked for: relative, no `..`, no backslashes.
fn path_ok(path: &str) -> bool {
    !path.is_empty() && path.len() <= 1000 && !path.starts_with('/') && !path.contains('\\') && path.split('/').all(|part| !part.is_empty() && part != "." && part != "..")
}

/// A model that writes text (an LLM), by what its repository says it does: nothing here runs one.
/// Some image models read their prompt with one, and then their own page names the file.
fn writes_text(pipeline: &str) -> bool {
    ["text-generation", "image-text-to-text"].contains(&pipeline)
}

/// Where a file most likely goes, from its path and the repository's tags: a suggestion the
/// user can change, "" when nothing tells.
pub fn kind_for(path: &str, tags: &[String], pipeline: &str) -> &'static str {
    let lower = path.to_lowercase();
    let words: Vec<&str> = lower.split(|c: char| !c.is_ascii_alphanumeric()).filter(|word| !word.is_empty()).collect();
    let has = |wanted: &[&str]| words.iter().any(|word| wanted.contains(word));
    let tagged = |wanted: &str| tags.iter().any(|tag| tag.eq_ignore_ascii_case(wanted));
    if writes_text(pipeline) && !lower.contains("text_encoder") {
        // A GGUF of a chat model is no diffusion model: the user is asked, nothing is guessed.
        ""
    } else if lower.starts_with("unet/") || lower.starts_with("transformer/") || lower.contains("diffusion_models/") {
        // The folder says it before the name: `diffusion_models/qwen_image.safetensors` is no text encoder.
        "diffusion_models"
    } else if lower.contains("clip_vision") || lower.contains("image_encoder") || has(&["dino", "dinov2", "dinov3", "siglip", "siglip2"]) {
        // What reads a picture for a model of 3D or video: "clip" in its name makes it no text encoder.
        "clip_vision"
    } else if has(&["vae", "ae"]) {
        "vae"
    } else if lower.contains("text_encoder") || has(&["clip", "t5", "t5xxl", "umt5", "gemma", "llava", "llm", "te"])
        || (has(&["qwen"]) && !has(&["image", "edit", "lora", "loras"])) {
        "text_encoders"
    } else if lower.contains("controlnet") || tagged("controlnet") {
        "controlnet"
    } else if has(&["lora", "loras", "locon", "lycoris"]) || tagged("lora") {
        "loras"
    } else if has(&["embedding", "embeddings", "textual", "inversion"]) || tagged("textual_inversion") {
        "embeddings"
    } else if lower.contains("diffusion_models") || lower.ends_with(".gguf") {
        "diffusion_models"
    } else if pipeline == "text-to-image" || pipeline == "image-to-image" {
        "checkpoints"
    } else {
        ""
    }
}

/// The repository's listing (blobs included), its revision, and its model files.
async fn listing(data: &Path, id: &str) -> Done<(Value, String, Vec<Value>)> {
    let (info, _) = fetch(format!("{}/api/models/{id}?blobs=true", base()), &site(data)).await?;
    if !info.is_object() {
        return Err(unreadable());
    }
    let rev = text_or(info.get("sha"));
    let rev = if rev.len() == 40 && rev.bytes().all(|byte| byte.is_ascii_hexdigit()) { rev } else { "main".into() };
    let tags = strings(info.get("tags"), 500);
    let pipeline = text_or(info.get("pipeline_tag"));
    let files = info
        .get("siblings")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|file| {
            let path = file.get("rfilename").and_then(Value::as_str).filter(|path| path_ok(path) && is_model_file(path))?;
            let sha = file.pointer("/lfs/sha256").and_then(Value::as_str).filter(|sha| sha.len() == 64 && sha.bytes().all(|byte| byte.is_ascii_hexdigit()));
            Some(json!({"path": path, "size": file.get("size").and_then(Value::as_u64), "sha256": sha.map(str::to_lowercase).unwrap_or_default(),
                        "kind": kind_for(path, &tags, &pipeline), "split": split(path)}))
        })
        .take(MOST_FILES)
        .collect();
    Ok((info, rev, files))
}

/// GET /hf/model?id=owner/name: what the repository is and its model files.
///
/// With the host's facts, each file says whether it is in the folder it would go to, and the
/// answer how much memory the graphics card has.
pub async fn answer_model(data: &Path, facts: Option<&Value>, query: &HashMap<String, String>) -> (u16, Value) {
    let id = py::strip(query.get("id").map(String::as_str).unwrap_or("")).to_string();
    if !id_ok(&id) {
        return (400, json!({"error": "That is not the name of a model on Hugging Face (owner/name)."}));
    }
    match listing(data, &id).await {
        Ok((info, rev, mut files)) => {
            for file in &mut files {
                let name = file_name(&id, &text_or(file.get("path")));
                let roots = facts.map(|facts| models::download_folders_of(facts, &text_or(file.get("kind")))).unwrap_or_default();
                let size = file["size"].as_u64();
                let here = roots.iter().map(|root| Path::new(root).join(&name)).find(|path| std::fs::metadata(path).is_ok_and(|meta| size.is_none_or(|size| meta.len() == size)));
                file["here"] = json!(here.map(|path| path.to_string_lossy().into_owned()).unwrap_or_default());
            }
            let memory = facts.and_then(|facts| facts.get("cardMemory")).and_then(Value::as_u64).unwrap_or(0);
            let license = text_or(info.pointer("/cardData/license"));
            let license = if license.is_empty() {
                strings(info.get("tags"), 500).iter().find_map(|tag| tag.strip_prefix("license:").map(str::to_string)).unwrap_or_default()
            } else {
                license
            };
            (200, json!({"id": id, "rev": rev, "memory": memory, "picture": picture_in(&info, &id), "elsewhere": picture_of(&info).1, "updated": text_or(info.get("lastModified")), "gated": gated(info.get("gated")), "pipeline": text_or(info.get("pipeline_tag")),
                         "language": writes_text(&text_or(info.get("pipeline_tag"))),
                         "tags": shown_tags(info.get("tags")), "license": license, "downloads": count(info.get("downloads")),
                         "likes": count(info.get("likes")), "files": files, "baseModel": made_from(&info), "token": !token_of(data).is_empty()}))
        }
        Err(trouble) => trouble.answer(),
    }
}

/// What a file is called on disk: its own name, or the repository's name before it where its
/// own says nothing (`diffusion_pytorch_model.safetensors`).
pub fn file_name(id: &str, path: &str) -> String {
    let own = path.rsplit('/').next().unwrap_or(path);
    let stem = own.split('.').next().unwrap_or("").to_lowercase();
    let plain = ["diffusion_pytorch_model", "model", "pytorch_model", "adapter_model", "pytorch_lora_weights"].contains(&stem.as_str());
    let repository = id.rsplit('/').next().unwrap_or(id);
    safe_name(&if plain { format!("{repository}-{own}") } else { own.to_string() })
}

/// POST /hf/download {id, path, kind, folder}: the file put in the download line.
pub async fn answer_download(downloads: &Arc<Downloads>, data: &Path, facts: &Value, body: &Map<String, Value>) -> (u16, Value) {
    let id = py::strip(&text_or(body.get("id"))).to_string();
    let path = text_or(body.get("path"));
    let kind = text_or(body.get("kind"));
    if !id_ok(&id) {
        return (400, json!({"error": "That is not the name of a model on Hugging Face (owner/name)."}));
    }
    if !path_ok(&path) {
        return (400, json!({"error": "Which file? Give its path in the repository."}));
    }
    if !KINDS.contains(&kind.as_str()) {
        return (400, json!({"error": "Where does it go? Choose checkpoints, LoRAs, embeddings, diffusion models, text encoders, image encoders or VAEs."}));
    }
    if !is_model_file(&path) {
        return (400, json!({"error": "NyxDiffusion downloads model files only (.safetensors, .gguf, .ckpt, .pt, .pth, .bin)."}));
    }
    if split(&path) {
        return (400, json!({"error": "This file is one part of a split model; NyxDiffusion requires models in one file."}));
    }
    let (info, rev, files) = match listing(data, &id).await {
        Ok(found) => found,
        Err(trouble) => return trouble.answer(),
    };
    let Some(file) = files.iter().find(|file| file["path"] == json!(path)) else {
        return (404, json!({"error": "Hugging Face's listing of this model has no such file."}));
    };
    if gated(info.get("gated")) && withheld() {
        return (400, json!({"error": ELSEWHERE}));
    }
    if gated(info.get("gated")) && token_of(data).is_empty() {
        return (400, json!({"error": GATED, "needs": {"site": "huggingface", "why": "key", "page": format!("{}/{id}", base()), "name": id}}));
    }
    let Some(root) = models::download_folder(facts, data, &kind) else { return (400, json!({"error": format!("The engine has no folder for {kind}.")})) };
    let folder = crate::downloads::subfolder(&root, &text_or(body.get("folder")));
    let name = file_name(&id, &path);
    let target = folder.join(&name).to_string_lossy().into_owned();
    let address: Vec<String> = path.split('/').map(quote).collect();
    let url = format!("{}/{id}/resolve/{rev}/{}", base(), address.join("/"));
    let size = file["size"].as_u64();
    let shown = json!({"id": crate::new_id(), "state": "waiting", "error": "", "version": null, "model": id, "name": id, "file": name,
                       "kind": kind, "folder": folder.to_string_lossy(), "size": size, "done": 0, "path": "", "source": "huggingface", "remote": path});
    let Value::Object(shown) = shown else { unreachable!("a JSON object") };
    let wanted = Wanted { shown, target, url, sha: text_or(file.get("sha256")), size, source: Source::Hub, replaces: None };
    match downloads.ask_for(wanted).await {
        Ok(job) => (200, job),
        Err(trouble) => trouble.answer(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_paths_that_can_be_asked_for() {
        for good in ["black-forest-labs/FLUX.1-dev", "gpt2", "a/b", "Comfy-Org/z_image_turbo", "x1/y.z-w_v"] {
            assert!(id_ok(good), "{good}");
        }
        for bad in ["", "/a", "a/", "a/b/c", "../x", "a/..", "a b/c", "a/b?x=1", "-a/b", "a/.b", "a/b..c", &"x".repeat(97)] {
            assert!(!id_ok(bad), "{bad}");
        }
        for good in ["model.safetensors", "vae/diffusion_pytorch_model.safetensors", "a b/c.gguf"] {
            assert!(path_ok(good), "{good}");
        }
        for bad in ["", "/x", "a//b", "../x", "a/../b", "a\\b", "./x", "a/."] {
            assert!(!path_ok(bad), "{bad}");
        }
    }

    #[test]
    fn the_next_page_from_a_link() {
        assert_eq!(next_cursor("<https://huggingface.co/api/models?limit=30&cursor=eyJ0%3D>; rel=\"next\""), Some("eyJ0%3D".into()));
        assert_eq!(next_cursor("<https://h/api?a=1>; rel=\"prev\", <https://h/api?cursor=abc&a=1>; rel=\"next\""), Some("abc".into()));
        for none in ["", "<https://h/api?cursor=abc>; rel=\"prev\"", "<https://h/api?a=1>; rel=\"next\"", "<https://h/api?cursor=a&b>; rel=\"next\"",
                     "<https://h/api?cursor=a%26b=c#x>; rel=\"next\"", "garbage"] {
            let found = next_cursor(none);
            assert!(found.is_none() || found.as_deref().is_some_and(cursor_ok), "{none}: {found:?}");
        }
        assert_eq!(next_cursor("<https://h/api?cursor=a#x>; rel=\"next\""), None, "a fragment is not a cursor");
        assert!(!cursor_ok("a&b") && !cursor_ok("") && !cursor_ok(&"a".repeat(1001)) && cursor_ok("Ab-_.%3D="));
    }

    #[test]
    fn where_a_file_goes() {
        let none: Vec<String> = Vec::new();
        let lora = vec!["lora".to_string()];
        for (path, tags, pipeline, want) in [
            ("vae/diffusion_pytorch_model.safetensors", &none, "text-to-image", "vae"),
            ("ae.safetensors", &none, "text-to-image", "vae"),
            ("text_encoder_2/model.safetensors", &none, "", "text_encoders"),
            ("split_files/text_encoders/umt5_xxl_fp8.safetensors", &none, "", "text_encoders"),
            ("t5xxl_fp16.safetensors", &none, "", "text_encoders"),
            // [MODEL-099] An image encoder lies in a folder of its own.
            ("split_files/clip_vision/dino_v3_vit_l.safetensors", &none, "image-to-3d", "clip_vision"),
            ("clip_vision/dino_v3_vit_h16_fp16.safetensors", &none, "", "clip_vision"),
            ("split_files/clip_vision/clip_vision_h.safetensors", &none, "", "clip_vision"),
            ("image_encoder/model.safetensors", &none, "text-to-image", "clip_vision"),
            ("clip_l.safetensors", &none, "", "text_encoders"),
            ("dinosaur-style-lora.safetensors", &lora, "text-to-image", "loras"),
            ("split_files/diffusion_models/qwen_image_fp8.safetensors", &none, "", "diffusion_models"),
            ("qwen-image-2.1-Q4_K_M.gguf", &none, "text-to-image", "diffusion_models"),
            ("split_files/text_encoders/qwen_2.5_vl_7b.safetensors", &none, "", "text_encoders"),
            ("Qwen-Image-Lightning-4steps.safetensors", &lora, "text-to-image", "loras"),
            ("pytorch_lora_weights.safetensors", &none, "", "loras"),
            ("style.safetensors", &lora, "text-to-image", "loras"),
            ("controlnet-union.safetensors", &none, "text-to-image", "controlnet"),
            ("unet/diffusion_pytorch_model.safetensors", &none, "", "diffusion_models"),
            ("flux1-dev-Q4_K_S.gguf", &none, "", "diffusion_models"),
            ("sd_xl_base_1.0.safetensors", &none, "text-to-image", "checkpoints"),
            ("weights.bin", &none, "", ""),
            ("aesthetic.safetensors", &none, "", ""),
            // A chat model: neither its GGUF nor a telling name is taken for a part of an image model.
            ("Llama-3.2-3B-Instruct-Q4_K_M.gguf", &none, "text-generation", ""),
            ("Qwen3-VL-8B-Q4_K_M.gguf", &none, "image-text-to-text", ""),
            ("adapter_model.safetensors", &lora, "text-generation", ""),
            ("split_files/text_encoders/qwen_3_4b.safetensors", &none, "text-generation", "text_encoders"),
        ] {
            assert_eq!(kind_for(path, tags, pipeline), want, "{path}");
        }
    }

    #[test]
    fn names_on_disk() {
        assert_eq!(file_name("stabilityai/sdxl-vae", "vae/diffusion_pytorch_model.safetensors"), "sdxl-vae-diffusion_pytorch_model.safetensors");
        assert_eq!(file_name("a/b", "pytorch_lora_weights.safetensors"), "b-pytorch_lora_weights.safetensors");
        assert_eq!(file_name("a/b", "dir/Look v1.safetensors"), "Look v1.safetensors");
        assert_eq!(file_name("a/con", "model.safetensors"), "con-model.safetensors");
        assert_eq!(file_name("a/b", "aux.safetensors"), "_aux.safetensors");
        assert!(split("model-00001-of-00003.safetensors") && !split("model-0001-of-0003.safetensors") && !split("model.safetensors"));
        assert!(is_model_file("x.GGUF") && !is_model_file("README.md") && !is_model_file("config.json"));
    }

    #[test]
    fn gated_as_the_listing_says_it() {
        for (value, want) in [(None, false), (Some(json!(null)), false), (Some(json!(false)), false), (Some(json!("")), false),
                              (Some(json!("auto")), true), (Some(json!("manual")), true), (Some(json!(true)), true)] {
            assert_eq!(gated(value.as_ref()), want, "{value:?}");
        }
        let tags = shown_tags(Some(&json!(["diffusers", "region:us", "license:mit", "lora", 5, "endpoints_compatible"])));
        assert_eq!(tags, ["diffusers", "lora"]);
    }
}
