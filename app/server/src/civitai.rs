//! Civitai, read by the server (the Civitai group, stage 2), as nyxdiffusion/civitai.py reads
//! it: the API key, searching and reading models, and looking up the installed models by their
//! sha256. GET/POST /civitai/key, GET /civitai/search, GET /civitai/model and
//! POST /civitai/installed answer as the Works methods of the same names did;
//! tests/test_civitai_read_rust.py holds the two to one answer against a stand-in Civitai.
//!
//! - The key comes from the environment (CIVITAI_API_KEY), else from the data folder's
//!   civitai-key.json, which the engine reads too (its downloads and draft posts). Only its
//!   last four characters are ever shown. It is sent only as a header, only to the API's own
//!   host, and never on a redirect.
//! - HTTPS is rustls with its own roots. The API's address can be changed for tests
//!   (NYXD_CIVITAI_API).
//! - Civitai's answers are read as the engine's Python reads them, `str()`, truthiness and
//!   iteration of any JSON value included. Where Python would fail on an answer of the wrong
//!   shape, both say "Civitai's answer could not be read." (502).
//!
//! Known limits, the same on both sides only up to them: whole numbers past 64 bits in an
//! answer, and a `\d` or case-insensitive match where the two regex engines' Unicode tables
//! differ.

use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use axum::body::Bytes;
use axum::http::{header, Method, Request, StatusCode, Uri};
use http_body_util::{BodyExt, Full};
use hyper_rustls::HttpsConnector;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::py;

pub const API: &str = "https://civitai.com/api/v1";
/// Another address for the API (a stand-in server in the tests).
pub const API_ENV: &str = "NYXD_CIVITAI_API";
pub const KEY_ENV: &str = "CIVITAI_API_KEY";
pub const KEY_FILE: &str = "civitai-key.json";
pub(crate) const AGENT: &str = "NyxDiffusion";
pub(crate) const TIMEOUT: Duration = Duration::from_secs(30);
const MOST_PAGE: i64 = 100;
const MOST_BATCH: usize = 100;
/// Redirects followed at most, as urllib's.
const MOST_REDIRECTS: usize = 10;
pub const UNREADABLE: &str = "Civitai's answer could not be read.";
const KINDS: [(&str, &str); 5] =
    [("Checkpoint", "checkpoints"), ("LORA", "loras"), ("LoCon", "loras"), ("DoRA", "loras"), ("TextualInversion", "embeddings")];
const SORTS: [&str; 3] = ["Highest Rated", "Most Downloaded", "Newest"];
const PERIODS: [&str; 5] = ["AllTime", "Year", "Month", "Week", "Day"];
/// The kinds of installed models (model_index.KINDS).
const INSTALLED: [&str; 3] = ["checkpoints", "loras", "embeddings"];

/// Why there is no answer, as the Works answer says it.
#[derive(Debug, PartialEq)]
pub enum Trouble {
    /// 404: Civitai has no such thing.
    Missing(String),
    /// 400: what was asked cannot be done (a download refused before it starts).
    Bad(String),
    /// 502: Civitai refused, could not be reached, or answered what cannot be read.
    Remote(String),
}

impl Trouble {
    pub fn answer(self) -> (u16, Value) {
        match self {
            Trouble::Missing(why) => (404, json!({"error": why})),
            Trouble::Bad(why) => (400, json!({"error": why})),
            Trouble::Remote(why) => (502, json!({"error": why})),
        }
    }
}

pub(crate) type Done<T> = Result<T, Trouble>;

/// An answer not of the shape Civitai's API has (where Python raises).
fn shape() -> Trouble {
    Trouble::Remote(UNREADABLE.into())
}

fn answered(done: Done<Value>) -> (u16, Value) {
    match done {
        Ok(value) => (200, value),
        Err(trouble) => trouble.answer(),
    }
}

// ------------------------------------------------------------------ Python's ways with values

/// `bool(value)`.
pub(crate) fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(yes)) => *yes,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|x| x != 0.0),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
    }
}

/// `value.get(key)`: only a dict has it.
fn get<'a>(value: &'a Value, key: &str) -> Done<Option<&'a Value>> {
    match value {
        Value::Object(map) => Ok(map.get(key)),
        _ => Err(shape()),
    }
}

/// `value.get(key)` as JSON, None as null.
fn got(value: &Value, key: &str) -> Done<Value> {
    Ok(get(value, key)?.cloned().unwrap_or(Value::Null))
}

/// `(value or {})`, to be asked `.get` of.
fn or_dict(value: Option<&Value>) -> Done<Value> {
    if !truthy(value) {
        return Ok(Value::Object(Map::new()));
    }
    match value {
        Some(found @ Value::Object(_)) => Ok(found.clone()),
        _ => Err(shape()),
    }
}

/// What `for one in (value or [])` goes over: a list's items, a dict's keys, a string's
/// characters; a number cannot be gone over.
fn items(value: Option<&Value>) -> Done<Vec<Value>> {
    if !truthy(value) {
        return Ok(Vec::new());
    }
    match value {
        Some(Value::Array(found)) => Ok(found.clone()),
        Some(Value::Object(map)) => Ok(map.keys().map(|key| Value::String(key.clone())).collect()),
        Some(Value::String(text)) => Ok(text.chars().map(|c| Value::String(c.to_string())).collect()),
        _ => Err(shape()),
    }
}

/// `str(value or "")`.
pub(crate) fn text_or(value: Option<&Value>) -> String {
    if truthy(value) {
        value.map(py::py_str).unwrap_or_default()
    } else {
        String::new()
    }
}

/// `KINDS.get(value or "")`: a list or a dict cannot be looked up.
fn kind_of(value: Option<&Value>) -> Done<Value> {
    if !truthy(value) {
        return Ok(Value::Null);
    }
    match value {
        Some(Value::String(name)) => Ok(KINDS.iter().find(|(given, _)| given == name).map_or(Value::Null, |(_, kind)| json!(kind))),
        Some(Value::Array(_) | Value::Object(_)) => Err(shape()),
        _ => Ok(Value::Null),
    }
}

/// `float(value)`, None where Python cannot.
fn float_of(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64(),
        Value::Bool(yes) => Some(if *yes { 1.0 } else { 0.0 }),
        Value::String(text) => py::float(py::strip(text)),
        _ => None,
    }
}

/// `int(value)` of a value read from JSON, None where Python raises.
fn int_of(value: &Value) -> Option<i128> {
    match value {
        Value::Number(number) => match (number.as_i64(), number.as_u64(), number.as_f64()) {
            (Some(whole), _, _) => Some(i128::from(whole)),
            (_, Some(whole), _) => Some(i128::from(whole)),
            (_, _, Some(x)) if x.is_finite() => Some(x.trunc() as i128),
            _ => None,
        },
        Value::Bool(yes) => Some(i128::from(*yes)),
        Value::String(text) => py::int(text).map(i128::from),
        _ => None,
    }
}

/// `a == b` as Python compares what JSON gives: numbers and booleans by their value.
pub(crate) fn same(a: &Value, b: &Value) -> bool {
    let number = |value: &Value| match value {
        Value::Number(number) => number.as_f64(),
        Value::Bool(yes) => Some(if *yes { 1.0 } else { 0.0 }),
        _ => None,
    };
    match (number(a), number(b)) {
        (Some(x), Some(y)) => x == y,
        (None, None) => a == b,
        _ => false,
    }
}

/// The decimal digits of `text` when `str.isdecimal()` says it is one (any script), as `int()`
/// writes them back: no leading zeros.
pub(crate) fn decimal(text: &str) -> Option<String> {
    if text.is_empty() {
        return None;
    }
    let digits: String = text.chars().map(py::ascii_digit).collect::<Option<_>>()?;
    let trimmed = digits.trim_start_matches('0');
    Some(if trimmed.is_empty() { "0".into() } else { trimmed.into() })
}

pub(crate) fn number_of(digits: &str) -> Value {
    digits.parse::<u64>().map(Value::from).unwrap_or_else(|_| json!(digits.parse::<f64>().unwrap_or(0.0)))
}

/// `urllib.parse.quote_plus`.
fn quote_plus(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'.' | b'-' | b'~' => out.push(byte as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

// ------------------------------------------------------------------ the key

/// The environment's key, as it is set (CIVITAI_API_KEY).
fn environment() -> Option<String> {
    std::env::var(KEY_ENV).ok()
}

/// The API key: from the environment, else from the data folder's file (Key.get).
pub fn key_of(data: &Path) -> String {
    key_with(environment(), data)
}

fn key_with(environment: Option<String>, data: &Path) -> String {
    kept_key(environment, &data.join(KEY_FILE))
}

/// A key from the environment's value, else from a `{"key": ...}` file: "" when neither has one.
pub(crate) fn kept_key(environment: Option<String>, file: &Path) -> String {
    if let Some(found) = environment {
        let found = py::strip(&found);
        if !found.is_empty() {
            return found.to_string();
        }
    }
    let Ok(text) = std::fs::read_to_string(file) else { return String::new() };
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => py::strip(&text_or(map.get("key"))).to_string(),
        _ => String::new(),
    }
}

/// What may be shown of the key (Key.shown).
pub fn shown(data: &Path) -> Value {
    shown_with(environment(), data)
}

fn shown_with(environment: Option<String>, data: &Path) -> Value {
    shown_key(environment, &data.join(KEY_FILE))
}

/// What may be shown of a key: whether there is one, where it is from, its last four characters.
pub(crate) fn shown_key(environment: Option<String>, file: &Path) -> Value {
    let from_environment = environment.as_deref().is_some_and(|given| !py::strip(given).is_empty());
    let found = kept_key(environment, file);
    let count = found.chars().count();
    json!({"set": !found.is_empty(), "from": if from_environment { "environment" } else if found.is_empty() { "" } else { "file" },
           "end": if count > 8 { found.chars().skip(count - 4).collect::<String>() } else { String::new() }})
}

/// POST /civitai/key: keep a key in the data folder, an empty one takes it away (Key.set).
pub fn answer_key_set(data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    key_set_with(environment(), data, body)
}

fn key_set_with(environment: Option<String>, data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    static FORM: OnceLock<Regex> = OnceLock::new();
    let form = FORM.get_or_init(|| Regex::new(r"^[A-Za-z0-9_\-]{8,200}$").expect("a valid pattern"));
    set_key(environment, data, &data.join(KEY_FILE), body, form, "That does not look like a Civitai API key.")
}

/// Keep the body's "key" in `file` when it has the form, or take the file away for an empty one.
pub(crate) fn set_key(environment: Option<String>, data: &Path, path: &Path, body: &Map<String, Value>, form: &Regex, wrong: &str) -> (u16, Value) {
    let key = py::strip(&text_or(body.get("key"))).to_string();
    if !key.is_empty() && !form.is_match(&key) {
        return (400, json!({"error": wrong}));
    }
    let done = if !key.is_empty() {
        std::fs::create_dir_all(data).and_then(|_| std::fs::write(path, format!("{{\"key\": \"{key}\"}}")))
    } else if path.exists() {
        std::fs::remove_file(path)
    } else {
        Ok(())
    };
    match done {
        Ok(()) => (200, shown_key(environment, path)),
        Err(error) => (500, json!({"error": format!("The key could not be kept: {error}")})),
    }
}

// ------------------------------------------------------------------ talking to Civitai

type Https = Client<HttpsConnector<HttpConnector>, Full<Bytes>>;

// ring rather than aws-lc-rs, which needs a C toolchain to build; rustls marks ring's provider
// deprecated only for its lack of post-quantum key exchange.
#[allow(deprecated)]
pub(crate) fn client() -> &'static Https {
    static CLIENT: OnceLock<Https> = OnceLock::new();
    CLIENT.get_or_init(|| {
        let connector = hyper_rustls::HttpsConnectorBuilder::new()
            .with_provider_and_webpki_roots(rustls::crypto::ring::default_provider())
            .expect("ring's protocol versions")
            .https_or_http()
            .enable_http1()
            .build();
        Client::builder(TokioExecutor::new()).build(connector)
    })
}

/// The API's address, without a closing slash.
pub fn base() -> String {
    std::env::var(API_ENV).ok().filter(|given| !given.is_empty()).unwrap_or_else(|| API.to_string()).trim_end_matches('/').to_string()
}

/// `urljoin(url, location)` for what a redirect gives.
fn joined(url: &Uri, location: &str) -> String {
    let scheme = url.scheme_str().unwrap_or("http");
    let authority = url.authority().map(|one| one.as_str()).unwrap_or("");
    if location.contains("://") {
        location.to_string()
    } else if let Some(rest) = location.strip_prefix("//") {
        format!("{scheme}://{rest}")
    } else if location.starts_with('/') {
        format!("{scheme}://{authority}{location}")
    } else {
        let path = url.path();
        let folder = &path[..path.rfind('/').map_or(0, |at| at + 1)];
        format!("{scheme}://{authority}{folder}{location}")
    }
}

pub(crate) fn unreachable(why: impl std::fmt::Display) -> Trouble {
    unreachable_at("Civitai", why)
}

pub(crate) fn unreachable_at(name: &str, why: impl std::fmt::Display) -> Trouble {
    Trouble::Remote(format!("{name} cannot be reached: {why}."))
}

/// A service on the web as the server asks it: its name in what is said, the host its key goes
/// to (only there, and never on a redirect), whether JSON is asked for, who asks, and what a
/// refusal for want of a key says (401, and 403 too where `locked_403`).
#[derive(Clone, Debug)]
pub(crate) struct Site {
    pub name: String,
    pub host: String,
    pub key: String,
    pub json: bool,
    pub agent: &'static str,
    pub locked: String,
    pub locked_403: bool,
}

impl Site {
    /// A public site asked for with no key, as NyxDiffusion.
    pub(crate) fn web(name: &str) -> Site {
        Site { name: name.into(), host: String::new(), key: String::new(), json: false, agent: crate::hf::AGENT, locked: format!("{name} refused."), locked_403: true }
    }

    /// Civitai as it was asked before there were other sites: its key and JSON only for its API.
    pub(crate) fn civitai(key: &str, host: &str, api: bool) -> Site {
        Site { name: "Civitai".into(), host: host.into(), key: if api { key.into() } else { String::new() }, json: api, agent: AGENT,
               locked: "Civitai asks for an API key for this.".into(), locked_403: false }
    }
}

impl Trouble {
    /// What a download's job says of it.
    pub(crate) fn said(self) -> String {
        match self {
            Trouble::Missing(why) | Trouble::Bad(why) | Trouble::Remote(why) => why,
        }
    }
}

/// The JSON at `url` (the body, when there is one, posted as JSON), as Client._json reads it.
async fn fetch(url: String, body: Option<Vec<u8>>, key: &str, host: &str) -> Done<Value> {
    let answer = open(url, body, key, host, true, TIMEOUT).await?;
    let data = tokio::time::timeout(TIMEOUT, answer.into_body().collect()).await.map_err(|_| unreachable("timed out"))?.map_err(unreachable)?;
    let text = String::from_utf8(data.to_bytes().to_vec()).map_err(|_| shape())?;
    serde_json::from_str(&text).map_err(|_| shape())
}

/// The answer at `url`, its redirects followed as urllib follows them, to be read as it comes;
/// asked as Client.request asks (`civitai`), or with nothing but who asks (a preview).
pub(crate) async fn open(url: String, body: Option<Vec<u8>>, key: &str, host: &str, civitai: bool, wait: Duration) -> Done<hyper::Response<hyper::body::Incoming>> {
    open_from(url, body, key, host, civitai, wait, 0).await
}

/// `open`, asking for the file from byte `from` on (a Range on every hop, so it reaches the file
/// store Civitai redirects to) when it is not 0.
pub(crate) async fn open_from(url: String, body: Option<Vec<u8>>, key: &str, host: &str, civitai: bool, wait: Duration, from: u64) -> Done<hyper::Response<hyper::body::Incoming>> {
    open_at(url, body, &Site::civitai(key, host, civitai), wait, from).await
}

/// `open_from` for any site.
pub(crate) async fn open_at(url: String, body: Option<Vec<u8>>, site: &Site, wait: Duration, from: u64) -> Done<hyper::Response<hyper::body::Incoming>> {
    let unreachable = |why: &dyn std::fmt::Display| unreachable_at(&site.name, why);
    // As urllib.request.Request takes an address: no spaces around it (the http crate drops a
    // fragment itself).
    let mut url = py::strip(&url).to_string();
    let mut body = body;
    for hop in 0..=MOST_REDIRECTS {
        let uri: Uri = url.parse().map_err(|error| unreachable(&error))?;
        let posting = body.is_some();
        let mut request = Request::builder().method(if posting { Method::POST } else { Method::GET }).uri(uri.clone()).header(header::USER_AGENT, site.agent);
        if site.json {
            request = request.header(header::ACCEPT, "application/json");
        }
        if posting {
            request = request.header(header::CONTENT_TYPE, "application/json");
        }
        if from > 0 {
            request = request.header(header::RANGE, format!("bytes={from}-"));
        }
        if hop == 0 && !site.key.is_empty() && uri.authority().is_some_and(|one| one.as_str() == site.host) {
            // Not sent on to another place when the site redirects (to its file store).
            request = request.header(header::AUTHORIZATION, format!("Bearer {}", site.key));
        }
        let request = request.body(Full::new(Bytes::from(body.clone().unwrap_or_default()))).map_err(|error| unreachable(&error))?;
        let answer = tokio::time::timeout(wait, client().request(request)).await.map_err(|_| unreachable(&"timed out"))?.map_err(|error| unreachable(&error))?;
        let status = answer.status();
        if status.is_success() {
            return Ok(answer);
        }
        let code = status.as_u16();
        let location = answer.headers().get(header::LOCATION).and_then(|value| value.to_str().ok()).map(str::to_string);
        let followed = match (code, posting) {
            (301..=303, _) | (307 | 308, false) => location,
            _ => None,
        };
        let Some(location) = followed else { return Err(refused(site, status)) };
        let next = joined(&uri, &location);
        if !(next.starts_with("http://") || next.starts_with("https://")) || hop == MOST_REDIRECTS {
            return Err(refused(site, status));
        }
        url = next;
        body = None;   // a POST redirected becomes a GET
    }
    Err(unreachable(&"too many redirects"))
}

/// What a site's refusal is said as (Client._json for Civitai).
fn refused(site: &Site, status: StatusCode) -> Trouble {
    let name = &site.name;
    match status.as_u16() {
        401 => Trouble::Remote(site.locked.clone()),
        403 if site.locked_403 => Trouble::Remote(site.locked.clone()),
        404 => Trouble::Missing(format!("{name} has no such thing.")),
        429 => Trouble::Remote(format!("{name} is limiting requests. Try again in a minute.")),
        code => Trouble::Remote(format!("{name} answered {code}.")),
    }
}

/// Civitai's API, with the key of this moment.
pub struct Civitai {
    pub(crate) base: String,
    pub(crate) host: String,
    pub(crate) key: String,
}

impl Civitai {
    pub fn new(data: &Path) -> Civitai {
        let base = base();
        let host = base.parse::<Uri>().ok().and_then(|uri| uri.authority().map(|one| one.as_str().to_string())).unwrap_or_default();
        Civitai { base, host, key: key_of(data) }
    }

    /// GET a path with its query: values None, "" or [] left out, lists given as one pair each.
    async fn get(&self, path: &str, params: &[(&str, Param)]) -> Done<Value> {
        let mut pairs = Vec::new();
        for (name, value) in params {
            match value {
                Param::Text(Some(text)) if !text.is_empty() => pairs.push(format!("{}={}", quote_plus(name), quote_plus(text))),
                Param::List(Some(list)) => pairs.extend(list.iter().map(|one| format!("{}={}", quote_plus(name), quote_plus(one)))),
                Param::Whole(number) => pairs.push(format!("{}={number}", quote_plus(name))),
                _ => {}
            }
        }
        let query = if pairs.is_empty() { String::new() } else { format!("?{}", pairs.join("&")) };
        fetch(format!("{}{path}{query}", self.base), None, &self.key, &self.host).await
    }

    async fn post(&self, path: &str, body: &Value) -> Done<Value> {
        fetch(format!("{}{path}", self.base), Some(serde_json::to_vec(body).unwrap_or_default()), &self.key, &self.host).await
    }

    /// Models by the page's filters (Client.search); "next" is null on the last page.
    pub async fn search(&self, given: &HashMap<String, String>) -> Done<Value> {
        let text = |name: &str| given.get(name).map(String::as_str).unwrap_or("");
        let cut = |name: &str, most: usize| Some(py::strip(text(name)).chars().take(most).collect::<String>()).filter(|one| !one.is_empty());
        let list = |name: &str| text(name).split(',').filter(|part| !py::strip(part).is_empty()).map(str::to_string).collect::<Vec<_>>();
        let types: Vec<String> = list("types").into_iter().filter(|kind| KINDS.iter().any(|(given, _)| given == kind)).collect();
        let bases: Vec<String> = list("baseModels").into_iter().take(10).map(|base| base.chars().take(60).collect()).collect();
        let chosen = |name: &str, among: &[&str]| Some(text(name).to_string()).filter(|one| among.contains(&one.as_str()));
        let word = py::strip(text("nsfw")).to_lowercase();
        let nsfw = match word.as_str() {
            "true" | "1" => Some("true".to_string()),
            "false" | "0" => Some("false".to_string()),
            _ => None,
        };
        let limit = if text("limit").is_empty() {
            20
        } else {
            decimal(text("limit")).map_or(20, |digits| digits.parse::<i64>().unwrap_or(i64::MAX).clamp(1, MOST_PAGE))
        };
        let cursor = cut("cursor", 200);
        let params = [
            ("query", Param::Text(cut("query", 200))),
            ("types", Param::List(Some(types).filter(|one| !one.is_empty()))),
            ("baseModels", Param::List(Some(bases).filter(|one| !one.is_empty()))),
            ("sort", Param::Text(chosen("sort", &SORTS))),
            ("period", Param::Text(chosen("period", &PERIODS))),
            ("tag", Param::Text(cut("tag", 80))),
            ("username", Param::Text(cut("username", 80))),
            ("nsfw", Param::Text(nsfw)),
            ("limit", Param::Whole(limit)),
            ("cursor", Param::Text(cursor.clone())),
        ];
        let found = self.get("/models", &params).await?;
        let mut made = Vec::new();
        for model in items(get(&found, "items")?)? {
            if model.is_object() {
                made.push(summary(&model)?);
            }
        }
        let next = text_or(get(&or_dict(get(&found, "metadata")?)?, "nextCursor")?);
        let next = if !made.is_empty() && !next.is_empty() && Some(&next) != cursor.as_ref() { json!(next) } else { Value::Null };
        Ok(json!({"items": made, "next": next}))
    }

    /// A model with its versions, each version's pictures with their settings (Client.model).
    pub async fn model(&self, id: &str) -> Done<Value> {
        let found = self.get(&format!("/models/{id}"), &[]).await?;
        let mut made = summary(&found)?;
        let description = text_of_html(get(&found, "description")?);
        let mut versions = Vec::new();
        for version in items(get(&found, "modelVersions")?)? {
            // The model's own answer has pictures without their settings; the version's has them.
            let asked = match version.as_object().and_then(|one| one.get("id")).and_then(int_of) {
                Some(number) => self.get(&format!("/model-versions/{number}"), &[]).await.ok(),
                None => None,
            };
            versions.push(version_of(asked.as_ref().unwrap_or(&version), &found)?);
        }
        if let Value::Object(map) = &mut made {
            map.insert("description".into(), json!(description));
            map.insert("versions".into(), Value::Array(versions));
        }
        Ok(made)
    }

    /// A version as a download takes it (Client.version).
    pub(crate) async fn version(&self, digits: &str) -> Done<Value> {
        let found = self.get(&format!("/model-versions/{digits}"), &[]).await?;
        version_of(&found, &or_dict(get(&found, "model")?)?)
    }

    /// What Civitai knows of files by their sha256, in batches (Client.by_hashes).
    async fn by_hashes(&self, hashes: &[String]) -> Done<Map<String, Value>> {
        static HASH: OnceLock<Regex> = OnceLock::new();
        let form = HASH.get_or_init(|| Regex::new(r"^[0-9a-fA-F]{64}$").expect("a valid pattern"));
        let mut wanted: Vec<String> = hashes.iter().filter(|one| py::matches(form, one)).map(|one| one.to_lowercase()).collect();
        // The index's sha256 are lowercase and one per entry already: Python's set() changes nothing.
        wanted.sort();
        let said = |version: &Value| -> Done<Value> {
            Ok(json!({"model": got(version, "modelId")?, "version": got(version, "id")?, "name": got(version, "name")?,
                      "baseModel": got(version, "baseModel")?}))
        };
        let mut found = Map::new();
        for batch in wanted.chunks(MOST_BATCH) {
            let answer = self.post("/model-versions/by-hash", &json!(batch)).await?;
            if let Value::Array(versions) = &answer {
                for version in versions {
                    for file in items(get(version, "files")?)? {
                        let sha = text_or(get(&or_dict(get(&file, "hashes")?)?, "SHA256")?).to_lowercase();
                        if batch.contains(&sha) {
                            found.insert(sha, said(version)?);
                        }
                    }
                }
            }
            let mut any = false;
            for version in items(Some(&answer))? {
                if version.is_object() && truthy(get(&version, "files")?) {
                    any = true;
                    break;
                }
            }
            if !any {
                // An answer without files says only which versions: one by one for those.
                for sha in batch {
                    if found.contains_key(sha) {
                        continue;
                    }
                    match self.get(&format!("/model-versions/by-hash/{sha}"), &[]).await {
                        Ok(version) => {
                            found.insert(sha.clone(), said(&version)?);
                        }
                        Err(Trouble::Missing(_)) => {}
                        Err(other) => return Err(other),
                    }
                }
            }
        }
        Ok(found)
    }

    /// The index's models Civitai knows, with the newest version of each (lookup_installed).
    pub async fn installed(&self, entries: &[Value]) -> Done<Vec<Value>> {
        let mut by_hash: Map<String, Value> = Map::new();
        for entry in entries {
            if let Some(Value::String(sha)) = entry.get("sha256").filter(|sha| truthy(Some(sha))) {
                by_hash.insert(sha.clone(), entry.clone());
            }
        }
        let found = self.by_hashes(&by_hash.keys().cloned().collect::<Vec<_>>()).await?;
        let mut rows: Vec<(String, Value, Value)> = Vec::new();
        for (sha, known) in found {
            let entry = by_hash.get(&sha).ok_or_else(shape)?;
            let file = entry.get("file").cloned().ok_or_else(shape)?;
            rows.push((sha, known, file));
        }
        rows.sort_by_key(|(_, _, file)| py::py_str(file));
        let mut latest: Vec<(Value, Value)> = Vec::new();
        let mut made = Vec::new();
        for (sha, known, file) in rows {
            let model = known.get("model").cloned().unwrap_or(Value::Null);
            if matches!(model, Value::Array(_) | Value::Object(_)) {
                return Err(shape());
            }
            if !model.is_null() && !latest.iter().any(|(id, _)| same(id, &model)) {
                let newest = match int_of(&model) {
                    Some(number) => match self.get(&format!("/models/{number}"), &[]).await {
                        Ok(answer) => newest_of(&answer),
                        Err(_) => Value::Null,
                    },
                    None => Value::Null,
                };
                latest.push((model.clone(), newest));
            }
            let newest = latest.iter().find(|(id, _)| same(id, &model)).map_or(Value::Null, |(_, newest)| newest.clone());
            let version = known.get("version").cloned().unwrap_or(Value::Null);
            let update = truthy(Some(&newest)) && !same(&newest, &version);
            let entry = &by_hash[&sha];
            made.push(json!({"file": file, "kind": entry.get("kind").cloned().ok_or_else(shape)?, "model": model, "version": version,
                             "name": known.get("name").cloned().unwrap_or(Value::Null), "latest": newest, "update": update}));
        }
        Ok(made)
    }
}

/// The newest version's id of a model's answer, null where it cannot be read.
fn newest_of(answer: &Value) -> Value {
    let Ok(Some(versions)) = get(answer, "modelVersions").map(|found| found.filter(|one| truthy(Some(one)))) else { return Value::Null };
    match versions {
        Value::Array(list) => list.first().and_then(|first| get(first, "id").ok().flatten()).cloned().unwrap_or(Value::Null),
        _ => Value::Null,
    }
}

enum Param {
    Text(Option<String>),
    List(Option<Vec<String>>),
    Whole(i64),
}

// ------------------------------------------------------------------ what is shown of an answer

/// A description's HTML as plain text (_text).
fn text_of_html(html: Option<&Value>) -> String {
    static BREAKS: OnceLock<[Regex; 3]> = OnceLock::new();
    let [breaks, tags, blank] = BREAKS.get_or_init(|| {
        [Regex::new(r"(?i)<\s*(br|/p|/li|/h\d)\s*/?>").expect("a valid pattern"),
         Regex::new(r"<[^>]+>").expect("a valid pattern"),
         Regex::new(r"\n{3,}").expect("a valid pattern")]
    });
    let text = breaks.replace_all(&text_or(html), "\n").into_owned();
    let mut text = tags.replace_all(&text, "").into_owned();
    for (name, char) in [("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&nbsp;", " ")] {
        text = text.replace(name, char);
    }
    py::strip(&blank.replace_all(&text, "\n\n")).chars().take(20000).collect()
}

/// A model as a search shows it (summary).
pub fn summary(model: &Value) -> Done<Value> {
    let versions = get(model, "modelVersions")?;
    let first = if !truthy(versions) {
        Value::Object(Map::new())
    } else {
        match versions {
            Some(Value::Array(list)) => list[0].clone(),
            _ => return Err(shape()),
        }
    };
    let (mut picture, mut level) = (json!(""), Value::Null);
    for image in items(get(&first, "images")?)? {
        let url = get(&image, "url")?;
        if truthy(url) {
            picture = url.cloned().unwrap_or(Value::Null);
            level = got(&image, "nsfwLevel")?;
            break;
        }
    }
    let tags = items(get(model, "tags")?)?.into_iter().take(20).collect::<Vec<_>>();
    let stats = get(model, "stats")?;
    Ok(json!({"id": got(model, "id")?, "name": text_or(get(model, "name")?), "type": got(model, "type")?,
              "kind": kind_of(get(model, "type")?)?, "nsfw": truthy(get(model, "nsfw")?),
              "creator": text_or(get(&or_dict(get(model, "creator")?)?, "username")?), "tags": tags,
              "baseModel": got(&first, "baseModel")?, "picture": picture, "level": level,
              "stats": if truthy(stats) { stats.cloned().unwrap_or(Value::Null) } else { json!({}) }, "latest": got(&first, "id")?}))
}

/// A version with its files and pictures (version_of).
pub fn version_of(version: &Value, model: &Value) -> Done<Value> {
    let mut files = Vec::new();
    for file in items(get(version, "files")?)? {
        let size = get(&file, "sizeKB")?;
        let size = if truthy(size) { size.and_then(float_of) } else { Some(0.0) };
        let size = size.map(|kb| kb * 1024.0).filter(|bytes| bytes.is_finite()).map_or(0, |bytes| bytes.trunc() as i64);
        let scanned = |name: &str| -> Done<bool> {
            Ok(match get(&file, name)? {
                None | Some(Value::Null) => true,
                Some(Value::String(said)) => said == "Success",
                _ => false,
            })
        };
        files.push(json!({"id": got(&file, "id")?, "name": text_or(get(&file, "name")?), "size": size, "type": got(&file, "type")?,
                          "format": got(&or_dict(get(&file, "metadata")?)?, "format")?,
                          "sha256": text_or(get(&or_dict(get(&file, "hashes")?)?, "SHA256")?).to_lowercase(),
                          "primary": truthy(get(&file, "primary")?), "url": got(&file, "downloadUrl")?,
                          "safe": scanned("pickleScanResult")? && scanned("virusScanResult")?}));
    }
    let mut pictures = Vec::new();
    for image in items(get(version, "images")?)? {
        match get(&image, "type")? {
            None | Some(Value::Null) => {}
            Some(Value::String(kind)) if kind == "image" => {}
            _ => continue,
        }
        let meta = or_dict(get(&image, "meta")?)?;
        pictures.push(json!({"url": got(&image, "url")?, "width": got(&image, "width")?, "height": got(&image, "height")?,
                             "nsfwLevel": got(&image, "nsfwLevel")?, "settings": settings_of(&meta)}));
    }
    let model_id = get(version, "modelId")?;
    let triggers: Vec<String> = items(get(version, "trainedWords")?)?.iter().map(py::py_str).collect();
    Ok(json!({"id": got(version, "id")?, "model": if truthy(model_id) { model_id.cloned().unwrap_or(Value::Null) } else { got(model, "id")? },
              "name": text_or(get(version, "name")?), "baseModel": got(version, "baseModel")?, "triggers": triggers,
              "description": text_of_html(get(version, "description")?), "files": files, "pictures": pictures,
              "kind": kind_of(get(model, "type")?)?, "modelName": text_or(get(model, "name")?),
              "modelDescription": text_of_html(get(model, "description")?)}))
}

/// A picture's settings as a request takes them (settings_of); `meta` is a dict.
fn settings_of(meta: &Value) -> Value {
    static SIZE: OnceLock<Regex> = OnceLock::new();
    let empty = Map::new();
    let meta = meta.as_object().unwrap_or(&empty);
    let mut made = Map::new();
    if let Some(Value::String(prompt)) = meta.get("prompt") {
        made.insert("prompt".into(), json!(prompt));
    }
    if let Some(Value::String(negative)) = meta.get("negativePrompt") {
        made.insert("negative".into(), json!(negative));
    }
    for (key, name) in [("steps", "steps"), ("cfgScale", "cfg"), ("seed", "seed"), ("clipSkip", "clipSkip")] {
        if let Some(number @ Value::Number(_)) = meta.get(key) {
            made.insert(name.into(), number.clone());
        }
    }
    for (key, name) in [("sampler", "sampler"), ("Schedule type", "scheduler")] {
        if let Some(Value::String(said)) = meta.get(key) {
            made.insert(name.into(), json!(said));
        }
    }
    let size = SIZE.get_or_init(|| Regex::new(r"^\s*(\d+)\s*x\s*(\d+)\s*$").expect("a valid pattern"));
    if let Some(found) = size.captures(&text_or(meta.get("Size"))) {
        let whole = |at: usize| decimal(&found[at]).map_or(Value::Null, |digits| number_of(&digits));
        made.insert("width".into(), whole(1));
        made.insert("height".into(), whole(2));
    }
    Value::Object(made)
}

/// A pasted Civitai link: (model, version) as their digits, or None (link_of).
fn link_of(text: &str) -> Option<(String, Option<String>)> {
    static LINKS: OnceLock<[Regex; 2]> = OnceLock::new();
    let [model, version] = LINKS.get_or_init(|| {
        [Regex::new(r"civitai\.(?:com|green|red)/models/(\d+)").expect("a valid pattern"), Regex::new(r"modelVersionId=(\d+)").expect("a valid pattern")]
    });
    let found = decimal(&model.captures(text)?[1])?;
    Some((found, version.captures(text).and_then(|one| decimal(&one[1]))))
}

fn link_json(link: &(String, Option<String>)) -> Value {
    let mut made = Map::new();
    made.insert("model".into(), number_of(&link.0));
    if let Some(version) = &link.1 {
        made.insert("version".into(), number_of(version));
    }
    Value::Object(made)
}

// ------------------------------------------------------------------ the answers

/// GET /civitai/search (Works.answer_civitai_search): a pasted link opens that model.
pub async fn answer_search(data: &Path, query: &HashMap<String, String>) -> (u16, Value) {
    let civitai = Civitai::new(data);
    let pasted = [query.get("link"), query.get("query")].into_iter().flatten().find(|one| !one.is_empty()).cloned().unwrap_or_default();
    if let Some(link) = link_of(&pasted) {
        let done = async {
            let found = civitai.get(&format!("/models/{}", link.0), &[]).await?;
            Ok(json!({"items": [summary(&found)?], "next": null, "link": link_json(&link)}))
        };
        return answered(done.await);
    }
    answered(civitai.search(query).await)
}

/// GET /civitai/model (Works.answer_civitai_model): by its id or its link.
pub async fn answer_model(data: &Path, query: &HashMap<String, String>) -> (u16, Value) {
    let link = link_of(query.get("link").map(String::as_str).unwrap_or(""));
    let id = match &link {
        // A link to model 0 is no model, as `str(0 or "")` is not a number.
        Some((model, _)) => Some(model.clone()).filter(|digits| digits != "0"),
        None => query.get("id").and_then(|id| decimal(id)),
    };
    let Some(id) = id else { return (400, json!({"error": "Which model? Give its id or its link."})) };
    let civitai = Civitai::new(data);
    answered(civitai.model(&id).await.map(|mut made| {
        if let Value::Object(map) = &mut made {
            map.insert("chosen".into(), link.as_ref().and_then(|(_, version)| version.as_deref()).map_or(Value::Null, number_of));
        }
        made
    }))
}

/// The kind POST /civitai/installed asks for, or its refusal (Works.answer_civitai_installed).
pub fn installed_kind(body: &Map<String, Value>) -> Result<String, (u16, Value)> {
    let kind = if truthy(body.get("kind")) { text_or(body.get("kind")) } else { "loras".into() };
    if INSTALLED.contains(&kind.as_str()) {
        Ok(kind)
    } else {
        Err((400, json!({"error": format!("There is no such kind of model: {kind}.")})))
    }
}

/// POST /civitai/installed: the installed models of a kind Civitai knows by their sha256.
pub async fn answer_installed(data: &Path, kind: &str, entries: &[Value]) -> (u16, Value) {
    let civitai = Civitai::new(data);
    answered(civitai.installed(entries).await.map(|models| json!({"kind": kind, "models": models})))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn python_values() {
        for (value, want) in [("null", false), ("0", false), ("0.0", false), ("1", true), ("\"\"", false), ("\"0\"", true), ("[]", false),
                              ("{}", false), ("[0]", true), ("false", false), ("true", true)] {
            assert_eq!(truthy(Some(&read(value))), want, "{value}");
        }
        assert_eq!(items(Some(&read("{\"a\": 1, \"b\": 2}"))).unwrap(), vec![json!("a"), json!("b")]);
        assert_eq!(items(Some(&read("\"ab\""))).unwrap(), vec![json!("a"), json!("b")]);
        assert_eq!(items(Some(&read("0"))).unwrap(), Vec::<Value>::new());
        assert!(items(Some(&read("5"))).is_err() && items(Some(&read("true"))).is_err());
        assert_eq!(text_or(Some(&read("12.0"))), "12.0");
        assert_eq!(text_or(Some(&read("[1, \"a\"]"))), "[1, 'a']");
        assert_eq!(text_or(Some(&read("0"))), "");
        assert_eq!(kind_of(Some(&json!("LoCon"))).unwrap(), json!("loras"));
        assert_eq!(kind_of(Some(&json!(5))).unwrap(), Value::Null);
        assert!(kind_of(Some(&json!(["LORA"]))).is_err());
        assert_eq!([int_of(&json!(5.9)), int_of(&json!(true)), int_of(&json!(" 7 ")), int_of(&json!("x")), int_of(&json!([1]))],
                   [Some(5), Some(1), Some(7), None, None]);
        assert!(same(&json!(5), &json!(5.0)) && same(&json!(1), &json!(true)) && !same(&json!("5"), &json!(5)));
        assert_eq!([decimal("0012"), decimal("\u{0663}"), decimal("\u{b2}"), decimal(""), decimal("1 ")],
                   [Some("12".into()), Some("3".into()), None, None, None]);
        assert_eq!(quote_plus("a b&c/é~_.-"), "a+b%26c%2F%C3%A9~_.-");
    }

    #[test]
    fn descriptions_as_plain_text() {
        let html = json!("<p>Soft &amp; light</p><BR/>line<br >two< /li>\n\n\n\n<h2>T</h2>&lt;x&gt; &quot;q&quot; &#39;s&#39;&nbsp;");
        assert_eq!(text_of_html(Some(&html)), "Soft & light\n\nline\ntwo\n\nT\n<x> \"q\" 's'");
        assert_eq!(text_of_html(Some(&json!(5))), "5");
        assert_eq!(text_of_html(None), "");
        assert_eq!(text_of_html(Some(&json!("x".repeat(20010)))).len(), 20000);
    }

    #[test]
    fn a_summary_and_a_version() {
        let model = read(r#"{"id": 7, "name": "Look", "type": "LORA", "nsfw": 0, "creator": {"username": "maker"}, "tags": "ab",
            "stats": 0, "modelVersions": [{"id": 12, "baseModel": "Pony", "images": [{"url": ""}, {"url": "u", "nsfwLevel": 4}, 5]}]}"#);
        assert_eq!(summary(&model).unwrap(), json!({"id": 7, "name": "Look", "type": "LORA", "kind": "loras", "nsfw": false,
            "creator": "maker", "tags": ["a", "b"], "baseModel": "Pony", "picture": "u", "level": 4, "stats": {}, "latest": 12}));
        for wrong in [r#"{"modelVersions": "abc"}"#, r#"{"modelVersions": {"a": 1}}"#, r#"{"modelVersions": [5]}"#, r#"{"creator": "x"}"#,
                      r#"{"tags": 7}"#, r#"{"type": {"a": 1}}"#, r#"{"modelVersions": [{"images": [5]}]}"#, "[1]"] {
            assert_eq!(summary(&read(wrong)), Err(shape()), "{wrong}");
        }
        let version = read(r#"{"id": 3, "modelId": 0, "name": null, "trainedWords": [null, 1.0, "w"],
            "files": [{"id": 1, "sizeKB": "1.5", "hashes": {"SHA256": "AB"}, "pickleScanResult": "Success", "virusScanResult": null},
                      {"sizeKB": "x"}, {"sizeKB": "1e400"}, {"sizeKB": true, "pickleScanResult": "Danger"}],
            "images": [{"type": "video"}, {"url": "p", "meta": {"prompt": "a", "steps": 20, "cfgScale": true, "seed": 1.5,
                       "sampler": 5, "Size": " ٣x4 \n"}}]}"#);
        let made = version_of(&version, &read(r#"{"id": 9, "type": "Checkpoint", "name": "M", "description": "<b>d</b>"}"#)).unwrap();
        assert_eq!(made["model"], json!(9));
        assert_eq!(made["name"], json!(""));
        assert_eq!(made["triggers"], json!(["None", "1.0", "w"]));
        assert_eq!(made["files"].as_array().unwrap().iter().map(|file| file["size"].clone()).collect::<Vec<_>>(), vec![json!(1536), json!(0), json!(0), json!(1024)]);
        assert_eq!((made["files"][0]["sha256"].clone(), made["files"][0]["safe"].clone(), made["files"][3]["safe"].clone()),
                   (json!("ab"), json!(true), json!(false)));
        assert_eq!(made["pictures"], json!([{"url": "p", "width": null, "height": null, "nsfwLevel": null,
                                             "settings": {"prompt": "a", "steps": 20, "seed": 1.5, "width": 3, "height": 4}}]));
        assert_eq!((made["kind"].clone(), made["modelDescription"].clone()), (json!("checkpoints"), json!("d")));
        for wrong in [r#"{"files": [5]}"#, r#"{"files": [{"hashes": "x"}]}"#, r#"{"images": ["x"]}"#, r#"{"images": [{"meta": [1]}]}"#,
                      r#"{"trainedWords": 3}"#, r#"{"files": [{"metadata": 1}]}"#] {
            assert_eq!(version_of(&read(wrong), &json!({})), Err(shape()), "{wrong}");
        }
    }

    #[test]
    fn the_http_crate_drops_a_fragment() {
        // So open() needs no fragment cut of its own, as urllib's Request makes one.
        let uri: Uri = "http://h:1/api/download/models/12?x=1#part".parse().unwrap();
        assert_eq!(uri.path_and_query().map(|one| one.as_str()), Some("/api/download/models/12?x=1"));
    }

    #[test]
    fn links() {
        assert_eq!(link_of("https://civitai.com/models/0071/x?modelVersionId=12"), Some(("71".into(), Some("12".into()))));
        assert_eq!(link_of("civitai.green/models/\u{0663}"), Some(("3".into(), None)));
        assert_eq!(link_of("https://CIVITAI.com/models/7"), None);
        assert_eq!(link_of("civitai.com/model/7"), None);
        assert_eq!(link_json(&("7".into(), Some("12".into()))), json!({"model": 7, "version": 12}));
    }

    #[test]
    fn the_key_kept_in_the_data_folder() {
        let data = std::env::temp_dir().join(format!("nyxd-civitai-key-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let shown = |data: &Path| shown_with(None, data);
        let key_of = |data: &Path| key_with(None, data);
        assert_eq!(shown(&data), json!({"set": false, "from": "", "end": ""}));
        let set = |key: Value| key_set_with(None, &data, json!({"key": key}).as_object().unwrap());
        assert_eq!(set(json!("  abcdef0123456789\n")), (200, json!({"set": true, "from": "file", "end": "6789"})));
        assert_eq!(std::fs::read_to_string(data.join(KEY_FILE)).unwrap(), "{\"key\": \"abcdef0123456789\"}");
        assert_eq!(set(json!("not a key; rm -rf")).0, 400);
        assert_eq!(set(json!("short")).0, 400);
        assert_eq!(set(json!(12345678)), (200, json!({"set": true, "from": "file", "end": ""})));
        assert_eq!(key_of(&data), "12345678");
        std::fs::write(data.join(KEY_FILE), "[1]").unwrap();
        assert_eq!(key_of(&data), "");
        std::fs::write(data.join(KEY_FILE), "{\"key\": 123456789}").unwrap();
        assert_eq!(shown(&data)["end"], json!("6789"));
        assert_eq!(set(json!(null)), (200, json!({"set": false, "from": "", "end": ""})));
        assert!(!data.join(KEY_FILE).exists());
        assert_eq!(set(json!("")).0, 200);
        // The environment's key first, without its spaces; one of spaces only is none.
        std::fs::write(data.join(KEY_FILE), "{\"key\": \"filekey0123456\"}").unwrap();
        assert_eq!(shown_with(Some(" envKey0123456789 ".into()), &data), json!({"set": true, "from": "environment", "end": "6789"}));
        assert_eq!(key_with(Some(" envKey0123456789 ".into()), &data), "envKey0123456789");
        assert_eq!(shown_with(Some("  ".into()), &data), json!({"set": true, "from": "file", "end": "3456"}));
        assert_eq!(shown_with(None, &data)["end"], json!("3456"));
        std::fs::write(data.join(KEY_FILE), "{\"key\": \"12345678\"}").unwrap();
        assert_eq!(shown_with(None, &data)["end"], json!(""), "eight characters show no end");
        assert_eq!(key_set_with(Some("envKey0123456789".into()), &data, json!({"key": "abcdefgh1"}).as_object().unwrap()).1["from"],
                   json!("environment"));
        let _ = std::fs::remove_dir_all(&data);
    }
}
