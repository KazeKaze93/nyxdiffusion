//! Civitai, read by the server (the Civitai group, stage 2), as nyxdiffusion/civitai.py reads
//! it: the API key, searching and reading models, and looking up the installed models by their
//! sha256. GET/POST /civitai/key, GET /civitai/search, GET /civitai/model and
//! POST /civitai/installed answer as the Works methods of the same names did;
//! tests/test_civitai_read_rust.py holds the two to one answer against a stand-in Civitai.
//!
//! - The key comes from the environment (CIVITAI_API_KEY), else from the data folder's
//!   civitai-key.json, where the system's own store keeps it closed (vault.rs). Only its
//!   last four characters are ever shown. It is sent only as a header, only to the API's own
//!   host over https, and never on a redirect. Another address set in its place gets no key
//!   (`key_for`), unless it is this computer's own.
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
use std::io::Read;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::http::{header, Method, Request, StatusCode, Uri};
use http_body_util::{BodyExt, Full};
use hyper_rustls::HttpsConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::{models, proxy, py, vault};

pub const API: &str = "https://civitai.com/api/v1";
/// Another address for the API (a stand-in server in the tests).
pub const API_ENV: &str = "NYXD_CIVITAI_API";
pub const KEY_ENV: &str = "CIVITAI_API_KEY";
pub const KEY_FILE: &str = "civitai-key.json";
pub(crate) const AGENT: &str = "NyxDiffusion";
pub(crate) const TIMEOUT: Duration = Duration::from_secs(30);
const MOST_PAGE: i64 = 100;
const MOST_BATCH: usize = 100;
/// Requests on their way to Civitai at once.
const TOGETHER: usize = 8;
/// How long an answer is given again without asking (another number of seconds in the tests).
const KEPT: Duration = Duration::from_secs(300);
pub const KEPT_ENV: &str = "NYXD_KEPT";
const MOST_KEPT: usize = 200;
/// The largest JSON answer read, once unpacked.
const MOST_JSON: u64 = 64 << 20;
/// Redirects followed at most, as urllib's.
const MOST_REDIRECTS: usize = 10;
pub const UNREADABLE: &str = "Civitai's answer could not be read.";
/// Civitai's types and the host's folders for them; any other goes to the user's Downloads (OTHER).
const KINDS: [(&str, &str); 13] = [
    ("Checkpoint", "checkpoints"), ("LORA", "loras"), ("LoCon", "loras"), ("DoRA", "loras"), ("TextualInversion", "embeddings"),
    ("Controlnet", "controlnet"), ("Upscaler", "upscale_models"), ("Detection", "ultralytics_bbox"), ("VAE", "vae"),
    ("TextEncoder", "text_encoders"), ("CLIP", "text_encoders"), ("UNet", "diffusion_models"), ("CLIPVision", "clip_vision"),
];
/// The file formats Civitai filters by that say something to a user.
const FORMATS: [&str; 5] = ["SafeTensor", "GGUF", "Diffusers", "PickleTensor", "ONNX"];
/// The header of ours in which an answer has the sha256 its site named for the file.
pub(crate) const NAMED: &str = "x-nyxd-named";
/// The kind of a file nothing here reads.
pub(crate) const OTHER: &str = "other";
/// The types Civitai gives the files of a version and the folders for them. A "Model" and a "Pruned
/// Model" are of the version's own kind, any other type (Config, Training Data…) is read by nothing here.
const FILES: [(&str, &str); 5] = [("VAE", "vae"), ("Text Encoder", "text_encoders"), ("Diffusion Model", "diffusion_models"),
                                  ("Enhancement LoRA", "loras"), ("CLIPVision", "clip_vision")];
const SORTS: [&str; 10] = ["Hot", "Highest Rated", "Most Downloaded", "Most Liked", "Most Discussed", "Most Collected", "Most Images", "Newest",
                           "Oldest", "Recently Added"];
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
    /// 502: Civitai refused, or answered what cannot be read.
    Remote(String),
    /// 502: no answer, or one that it cannot answer now (5xx): the same may be had in a while.
    Away(String),
    /// 502: it answered and says to ask later (429): the same may be had in a while.
    Busy(String),
    /// 416: the file has nothing from where the rest was asked for.
    NoRest(String),
    /// 502: the site gives it only for a key, or to an account that accepted its terms: what is said,
    /// the site's own answer, and for a download what the page asks the user for (`downloads::needs`).
    Locked(String, u16, Value),
}

impl Trouble {
    pub fn answer(self) -> (u16, Value) {
        match self {
            Trouble::Missing(why) => (404, json!({"error": why})),
            Trouble::Bad(why) => (400, json!({"error": why})),
            Trouble::Remote(why) | Trouble::Away(why) | Trouble::Busy(why) | Trouble::NoRest(why) => (502, json!({"error": why})),
            Trouble::Locked(why, _, Value::Null) => (502, json!({"error": why})),
            Trouble::Locked(why, _, needs) => (502, json!({"error": why, "needs": needs})),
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

/// The kind of one of Civitai's types (_kind): a list or a dict cannot be looked up.
fn kind_of(value: Option<&Value>) -> Done<Value> {
    if !truthy(value) {
        return Ok(Value::Null);
    }
    match value {
        Some(Value::String(name)) => Ok(json!(KINDS.iter().find(|(given, _)| given == name).map_or(OTHER, |(_, kind)| kind))),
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

/// The API key: the one given to the program, else the environment's (Key.get).
pub fn key_of(data: &Path) -> String {
    key_with(environment(), data)
}

fn key_with(environment: Option<String>, data: &Path) -> String {
    kept_key(environment, &data.join(KEY_FILE))
}

/// The key of a `{"key": ...}` file, else the environment's value: "" when neither has one.
pub(crate) fn kept_key(environment: Option<String>, file: &Path) -> String {
    let own = own_key(file);
    if own.is_empty() { py::strip(&environment.unwrap_or_default()).to_string() } else { own }
}

/// The key of one's own, as the system's store or an older version's file has it (vault.rs).
fn own(file: &Path) -> vault::Held {
    let held = vault::read(file, &purpose(file), "key");
    let secret = py::strip(&held.secret).to_string();
    vault::Held { plain: held.plain && !secret.is_empty(), secret, ..held }
}

fn own_key(file: &Path) -> String {
    own(file).secret
}

/// What a kept key is for: its file's name, so that one does not open as another.
fn purpose(file: &Path) -> String {
    file.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

/// A key an older version kept as plain text goes to the system's store.
pub(crate) fn take_over(file: &Path) {
    vault::take_over(file, &purpose(file), "key");
}

/// What may be shown of the key (Key.shown).
pub fn shown(data: &Path) -> Value {
    shown_with(environment(), data)
}

fn shown_with(environment: Option<String>, data: &Path) -> Value {
    shown_key(environment, &data.join(KEY_FILE))
}

/// What may be shown of a key: whether there is one, where it is from, its last four characters;
/// "plain" when it lies in the data folder as plain text, "lost" when the one kept cannot be read.
pub(crate) fn shown_key(environment: Option<String>, file: &Path) -> Value {
    let own = own(file);
    let from_file = !own.secret.is_empty();
    let found = if from_file { own.secret } else { py::strip(&environment.unwrap_or_default()).to_string() };
    let count = found.chars().count();
    let mut said = json!({"set": !found.is_empty(), "from": if from_file { "file" } else if found.is_empty() { "" } else { "environment" },
           "end": if count > 8 { found.chars().skip(count - 4).collect::<String>() } else { String::new() }});
    for (name, so) in [("plain", own.plain), ("lost", own.lost)] {
        if so {
            said[name] = json!(true);
        }
    }
    said
}

/// POST /civitai/key: keep a key in the data folder, an empty one takes it away (Key.set).
pub fn answer_key_set(data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    key_set_with(environment(), data, body)
}

fn key_set_with(environment: Option<String>, data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    set_key(environment, &data.join(KEY_FILE), body, key_form(), "That does not look like a Civitai API key.")
}

fn key_form() -> &'static Regex {
    static FORM: OnceLock<Regex> = OnceLock::new();
    FORM.get_or_init(|| Regex::new(r"^[A-Za-z0-9_\-]{8,200}$").expect("a valid pattern"))
}

/// Keep the body's "key" in `file` when it has the form, or take the file away for an empty one.
pub(crate) fn set_key(environment: Option<String>, path: &Path, body: &Map<String, Value>, form: &Regex, wrong: &str) -> (u16, Value) {
    let key = py::strip(&text_or(body.get("key"))).to_string();
    if !key.is_empty() && !form.is_match(&key) {
        return (400, json!({"error": wrong}));
    }
    let done = if !key.is_empty() {
        vault::keep(path, &purpose(path), "key", Map::new(), &key)
    } else {
        vault::put(path, None)
    };
    match done {
        Ok(()) => (200, shown_key(environment, path)),
        Err(error) => (500, json!({"error": format!("The key could not be kept: {error}")})),
    }
}

// ------------------------------------------------------------------ talking to Civitai

type Https = Client<HttpsConnector<proxy::Connector>, Full<Bytes>>;

static CLIENT: RwLock<Option<Https>> = RwLock::new(None);

/// After another proxy was chosen: the next request opens a connection of its own.
pub(crate) fn forget_connections() {
    *CLIENT.write().unwrap_or_else(|broken| broken.into_inner()) = None;
}

// ring rather than aws-lc-rs, which needs a C toolchain to build; rustls marks ring's provider
// deprecated only for its lack of post-quantum key exchange.
#[allow(deprecated)]
pub(crate) fn client() -> Https {
    if let Some(there) = &*CLIENT.read().unwrap_or_else(|broken| broken.into_inner()) {
        return there.clone();
    }
    let connector = hyper_rustls::HttpsConnectorBuilder::new()
        .with_provider_and_webpki_roots(rustls::crypto::ring::default_provider())
        .expect("ring's protocol versions")
        .https_or_http()
        .enable_http1()
        .wrap_connector(proxy::Connector::new());
    let fresh: Https = Client::builder(TokioExecutor::new()).build(connector);
    CLIENT.write().unwrap_or_else(|broken| broken.into_inner()).get_or_insert(fresh).clone()
}

/// The API's address, without a closing slash.
pub fn base() -> String {
    std::env::var(API_ENV).ok().filter(|given| !given.is_empty()).unwrap_or_else(|| API.to_string()).trim_end_matches('/').to_string()
}

/// Whether an address is this computer's own, as the stand-ins of the tests are.
fn on_this_computer(uri: &Uri) -> bool {
    matches!(uri.host(), Some("127.0.0.1" | "localhost" | "[::1]")) && !uri.authority().is_some_and(|one| one.as_str().contains('@'))
}

/// The key as it may be sent to `base`: to the site it was given for, over https, or to this
/// computer; "" for any other address set in that site's place.
pub(crate) fn key_for(base: &str, official: &str, key: &str) -> String {
    let (Ok(asked), Ok(own)) = (base.parse::<Uri>(), official.parse::<Uri>()) else { return String::new() };
    let same = asked.scheme_str() == Some("https") && match (asked.authority(), own.authority()) {
        (Some(one), Some(other)) => one.as_str().eq_ignore_ascii_case(other.as_str()),
        _ => false,
    };
    if same || on_this_computer(&asked) { key.to_string() } else { String::new() }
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

pub(crate) fn unreachable_at(name: &str, why: impl std::fmt::Display) -> Trouble {
    Trouble::Away(format!("{name} cannot be reached: {why}."))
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
    /// Whether the answer may come gzipped: only where it is read by `unpacked`.
    pub gzip: bool,
    /// The only places a redirect may lead to; None: any on the web.
    pub leads: Option<fn(&Uri) -> bool>,
}

impl Site {
    /// A public site asked for with no key, as NyxDiffusion.
    pub(crate) fn web(name: &str) -> Site {
        Site { name: name.into(), host: String::new(), key: String::new(), json: false, agent: crate::hf::AGENT, locked: format!("{name} refused."), locked_403: true, gzip: false, leads: None }
    }

    /// Civitai as it was asked before there were other sites: its key and JSON only for its API.
    pub(crate) fn civitai(key: &str, host: &str, api: bool) -> Site {
        Site { name: "Civitai".into(), host: host.into(), key: if api { key.into() } else { String::new() }, json: api, agent: AGENT,
               locked: "Civitai asks for an API key for this.".into(), locked_403: false, gzip: false, leads: None }
    }
}

impl Trouble {
    /// What a download's job says of it.
    pub(crate) fn said(self) -> String {
        match self {
            Trouble::Missing(why) | Trouble::Bad(why) | Trouble::Remote(why) | Trouble::Away(why) | Trouble::Busy(why) | Trouble::NoRest(why) | Trouble::Locked(why, ..) => why,
        }
    }
}

/// The JSON at `url` (the body, when there is one, posted as JSON), as Client._json reads it.
async fn fetch(url: String, body: Option<Vec<u8>>, key: &str, host: &str) -> Done<Value> {
    let site = Site { gzip: true, ..Site::civitai(key, host, true) };
    let answer = open_at(url, body, &site, TIMEOUT, 0).await?;
    let text = String::from_utf8(unpacked(answer, &site.name).await?.ok_or_else(shape)?).map_err(|_| shape())?;
    serde_json::from_str(&text).map_err(|_| shape())
}

/// An answer's bytes, taken out of gzip when the site sent them so; None where they are broken.
pub(crate) async fn unpacked(answer: hyper::Response<hyper::body::Incoming>, name: &str) -> Done<Option<Vec<u8>>> {
    let zipped = answer.headers().get(header::CONTENT_ENCODING).is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"gzip"));
    let data = tokio::time::timeout(TIMEOUT, answer.into_body().collect())
        .await
        .map_err(|_| unreachable_at(name, "timed out"))?
        .map_err(|error| unreachable_at(name, error))?
        .to_bytes();
    if !zipped {
        return Ok(Some(data.to_vec()));
    }
    let mut made = Vec::new();
    let read = flate2::read::MultiGzDecoder::new(&data[..]).take(MOST_JSON + 1).read_to_end(&mut made);
    Ok(read.is_ok().then_some(made).filter(|made| made.len() as u64 <= MOST_JSON))
}

/// The answers of the last minutes, by their address and the key they were asked with.
type Kept = Mutex<HashMap<(String, String), (Instant, Value)>>;

fn kept() -> &'static Kept {
    static KEPT_ANSWERS: OnceLock<Kept> = OnceLock::new();
    KEPT_ANSWERS.get_or_init(Default::default)
}

/// The answer kept for an address asked with a key, while it is young enough.
pub(crate) fn remembered(name: &(String, String)) -> Option<Value> {
    let most = kept_for();
    kept().lock().unwrap_or_else(|error| error.into_inner()).get(name).filter(|(at, _)| at.elapsed() < most).map(|(_, found)| found.clone())
}

pub(crate) fn remember(name: (String, String), found: &Value) {
    let most = kept_for();
    if most.is_zero() {
        return;
    }
    let mut all = kept().lock().unwrap_or_else(|error| error.into_inner());
    all.retain(|_, (at, _)| at.elapsed() < most);
    if all.len() >= MOST_KEPT {
        if let Some(oldest) = all.iter().min_by_key(|(_, (at, _))| *at).map(|(name, _)| name.clone()) {
            all.remove(&oldest);
        }
    }
    all.insert(name, (Instant::now(), found.clone()));
}

fn kept_for() -> Duration {
    std::env::var(KEPT_ENV).ok().and_then(|given| given.parse().ok()).map_or(KEPT, Duration::from_secs)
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
///
/// An address that leads to a store may name the sha256 of the file on the way (the Hub does): the
/// answer has it as NAMED.
pub(crate) async fn open_at(url: String, body: Option<Vec<u8>>, site: &Site, wait: Duration, from: u64) -> Done<hyper::Response<hyper::body::Incoming>> {
    let unreachable = |why: &dyn std::fmt::Display| unreachable_at(&site.name, why);
    // As urllib.request.Request takes an address: no spaces around it (the http crate drops a
    // fragment itself).
    let mut url = py::strip(&url).to_string();
    let mut body = body;
    let mut named = None;
    for hop in 0..=MOST_REDIRECTS {
        let uri: Uri = url.parse().map_err(|error| unreachable(&error))?;
        let posting = body.is_some();
        let answer = asked_once(if posting { Method::POST } else { Method::GET }, &uri, &body, site, wait, from, hop == 0).await?;
        let status = answer.status();
        if status.is_success() {
            let mut answer = answer;
            answer.headers_mut().remove(NAMED);
            if let Some(named) = named.or_else(|| answer.headers().get("x-linked-etag").cloned()) {
                answer.headers_mut().insert(NAMED, named);
            }
            return Ok(answer);
        }
        named = named.or_else(|| answer.headers().get("x-linked-etag").cloned());
        let code = status.as_u16();
        let location = answer.headers().get(header::LOCATION).and_then(|value| value.to_str().ok()).map(str::to_string);
        let followed = match (code, posting) {
            (301..=303, _) | (307 | 308, false) => location,
            _ => None,
        };
        let Some(location) = followed else { return Err(refused(site, status)) };
        if hop == MOST_REDIRECTS {
            return Err(refused(site, status));
        }
        url = led(site, &uri, &location, status)?;
        body = None;   // a POST redirected becomes a GET
    }
    Err(unreachable(&"too many redirects"))
}

/// One request to one address, its redirect not followed. The key goes with the `first` alone.
async fn asked_once(method: Method, uri: &Uri, body: &Option<Vec<u8>>, site: &Site, wait: Duration, from: u64, first: bool) -> Done<hyper::Response<hyper::body::Incoming>> {
    let unreachable = |why: &dyn std::fmt::Display| unreachable_at(&site.name, why);
    let posting = method == Method::POST;
    let mut request = Request::builder().method(method).uri(uri.clone()).header(header::USER_AGENT, site.agent);
    if site.json {
        request = request.header(header::ACCEPT, "application/json");
    }
    if site.gzip {
        request = request.header(header::ACCEPT_ENCODING, "gzip");
    }
    if posting {
        request = request.header(header::CONTENT_TYPE, "application/json");
    }
    if from > 0 {
        request = request.header(header::RANGE, format!("bytes={from}-"));
    }
    let private = uri.scheme_str() == Some("https") || on_this_computer(uri);
    if first && private && !site.key.is_empty() && uri.authority().is_some_and(|one| one.as_str() == site.host) {
        // Not sent on to another place when the site redirects (to its file store), nor where
        // anyone on the way could read it.
        request = request.header(header::AUTHORIZATION, format!("Bearer {}", site.key));
    }
    let request = request.body(Full::new(Bytes::from(body.clone().unwrap_or_default()))).map_err(|error| unreachable(&error))?;
    tokio::time::timeout(wait, client().request(request)).await.map_err(|_| unreachable(&"timed out"))?.map_err(|error| proxy::said(&error, &site.name).map_or_else(|| unreachable(&error), Trouble::Away))
}

/// Whether the site gives the file at this address to who asks now: its head alone is asked for, so that
/// no store is asked and no byte of the file comes. Only a refusal (401, 403) says no; whatever else it
/// answers, the download itself finds out.
pub(crate) async fn gives(url: &str, site: &Site, wait: Duration) -> Done<()> {
    let uri: Uri = py::strip(url).parse().map_err(|error| unreachable_at(&site.name, error))?;
    let status = asked_once(Method::HEAD, &uri, &None, site, wait, 0, true).await?.status();
    if matches!(status.as_u16(), 401 | 403) { Err(refused(site, status)) } else { Ok(()) }
}

/// Where a redirect from `uri` leads, when it may be followed: on the web, never from https to http,
/// and only where the site's own may lead.
fn led(site: &Site, uri: &Uri, location: &str, status: StatusCode) -> Done<String> {
    let next = joined(uri, location);
    if !(next.starts_with("http://") || next.starts_with("https://")) {
        return Err(refused(site, status));
    }
    if uri.scheme_str() == Some("https") && !next.starts_with("https://") {
        return Err(Trouble::Remote(format!("The request to {} led to an address without encryption (http); it was not followed.", site.name)));
    }
    if site.leads.is_some_and(|allowed| !next.parse::<Uri>().is_ok_and(|uri| allowed(&uri))) {
        return Err(Trouble::Remote(format!("The download from {} led to another site; it was not followed.", site.name)));
    }
    Ok(next)
}

/// What a site's refusal is said as (Client._json for Civitai).
fn refused(site: &Site, status: StatusCode) -> Trouble {
    let name = &site.name;
    match status.as_u16() {
        401 => Trouble::Locked(site.locked.clone(), 401, Value::Null),
        403 if site.locked_403 => Trouble::Locked(site.locked.clone(), 403, Value::Null),
        404 => Trouble::Missing(format!("{name} has no such thing.")),
        429 => Trouble::Busy(format!("{name} is limiting requests. Try again in a minute.")),
        416 => Trouble::NoRest(format!("{name} answered 416.")),
        code @ 500..=599 => Trouble::Away(format!("{name} answered {code}.")),
        code => Trouble::Remote(format!("{name} answered {code}.")),
    }
}

/// Civitai's API, with the key of this moment.
#[derive(Clone)]
pub struct Civitai {
    pub(crate) base: String,
    pub(crate) host: String,
    pub(crate) key: String,
}

impl Civitai {
    pub fn new(data: &Path) -> Civitai {
        let base = base();
        let host = base.parse::<Uri>().ok().and_then(|uri| uri.authority().map(|one| one.as_str().to_string())).unwrap_or_default();
        let key = key_for(&base, API, &key_of(data));
        Civitai { base, host, key }
    }

    /// GET a path with its query: values None, "" or [] left out, lists given as one pair each.
    async fn get(&self, path: &str, params: &[(&str, Param)]) -> Done<Value> {
        fetch(self.address(path, params), None, &self.key, &self.host).await
    }

    /// `get`, or the same answer again when it was asked for in the last minutes: going back to a
    /// search or to a model's page does not wait. A refusal is not kept.
    async fn get_kept(&self, path: &str, params: &[(&str, Param)]) -> Done<Value> {
        let name = (self.address(path, params), self.key.clone());
        if let Some(found) = remembered(&name) {
            return Ok(found);
        }
        let found = self.get(path, params).await?;
        remember(name, &found);
        Ok(found)
    }

    /// Several paths at once, no more than TOGETHER on their way; the answers in the paths' order.
    async fn get_each(&self, paths: Vec<String>, again: bool) -> Vec<Done<Value>> {
        let room = Arc::new(tokio::sync::Semaphore::new(TOGETHER));
        let mut asked = tokio::task::JoinSet::new();
        let mut made: Vec<Done<Value>> = paths.iter().map(|_| Err(shape())).collect();
        for (at, path) in paths.into_iter().enumerate() {
            let (own, room) = (self.clone(), room.clone());
            asked.spawn(async move {
                let _place = room.acquire_owned().await;
                (at, if again { own.get_kept(&path, &[]).await } else { own.get(&path, &[]).await })
            });
        }
        while let Some(done) = asked.join_next().await {
            if let Ok((at, found)) = done {
                made[at] = found;
            }
        }
        made
    }

    fn address(&self, path: &str, params: &[(&str, Param)]) -> String {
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
        format!("{}{path}{query}", self.base)
    }

    async fn post(&self, path: &str, body: &Value) -> Done<Value> {
        fetch(format!("{}{path}", self.base), Some(serde_json::to_vec(body).unwrap_or_default()), &self.key, &self.host).await
    }

    /// Models by the page's filters (Client.search); "next" is null on the last page. Several
    /// base models are asked for one by one at the same time: together in one request Civitai
    /// takes ten seconds for what it gives in half a second each. Their results are laid in turn,
    /// the first of each, then the second, for Civitai's own order within a sort cannot be
    /// worked out from what it shows; "next" is then a JSON object, a cursor for each base that
    /// has more.
    pub async fn search(&self, given: &HashMap<String, String>) -> Done<Value> {
        let text = |name: &str| given.get(name).map(String::as_str).unwrap_or("");
        let cut = |name: &str, most: usize| Some(py::strip(text(name)).chars().take(most).collect::<String>()).filter(|one| !one.is_empty());
        let list = |name: &str| text(name).split(',').filter(|part| !py::strip(part).is_empty()).map(str::to_string).collect::<Vec<_>>();
        let types: Vec<String> = list("types").into_iter().filter(|kind| kind.len() <= 40 && kind.bytes().all(|byte| byte.is_ascii_alphabetic())).collect();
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
        let params = |bases: Vec<String>, limit: i64, cursor: Option<String>| [
            ("query", Param::Text(cut("query", 200))),
            ("types", Param::List(Some(types.clone()).filter(|one| !one.is_empty()))),
            ("baseModels", Param::List(Some(bases).filter(|one| !one.is_empty()))),
            ("sort", Param::Text(chosen("sort", &SORTS))),
            ("period", Param::Text(chosen("period", &PERIODS))),
            ("tag", Param::Text(cut("tag", 80))),
            ("username", Param::Text(cut("username", 80))),
            ("nsfw", Param::Text(nsfw.clone())),
            // Twice, for Civitai refuses a list of one.
            ("fileFormats", Param::List(chosen("format", &FORMATS).map(|format| vec![format.clone(), format]))),
            ("limit", Param::Whole(limit)),
            ("cursor", Param::Text(cursor)),
        ];
        let mut once = std::collections::HashSet::new();
        let bases: Vec<String> = bases.into_iter().filter(|base| once.insert(base.clone())).collect();
        if bases.len() < 2 {
            let cursor = cut("cursor", 200);
            let (made, next) = page_of(&self.get_kept("/models", &params(bases, limit, cursor.clone())).await?, cursor.as_deref())?;
            return Ok(json!({"items": made, "next": next}));
        }
        // Where each base goes on from: all of them from their beginning on the first page.
        let from: Option<Map<String, Value>> = serde_json::from_str(text("cursor")).ok();
        let each = (limit + bases.len() as i64 - 1) / bases.len() as i64;
        let mut asked = tokio::task::JoinSet::new();
        for (at, base) in bases.iter().enumerate() {
            let cursor = match &from {
                None => None,
                Some(from) => match from.get(base).and_then(Value::as_str) {
                    Some(cursor) => Some(cursor.chars().take(200).collect::<String>()),
                    None => continue,   // this base has ended
                },
            };
            let (own, wanted) = (self.clone(), params(vec![base.clone()], each, cursor.clone()));
            asked.spawn(async move { (at, own.get_kept("/models", &wanted).await.and_then(|found| page_of(&found, cursor.as_deref()))) });
        }
        let mut pages: Vec<(Vec<Value>, Option<String>)> = vec![Default::default(); bases.len()];
        while let Some(done) = asked.join_next().await {
            let (at, page) = done.map_err(|_| shape())?;
            pages[at] = page?;
        }
        let mut next = Map::new();
        for (base, (_, cursor)) in bases.iter().zip(&pages) {
            if let Some(cursor) = cursor {
                next.insert(base.clone(), json!(cursor));
            }
        }
        let mut made: Vec<Value> = Vec::new();
        for place in 0..pages.iter().map(|(models, _)| models.len()).max().unwrap_or(0) {
            for model in pages.iter().filter_map(|(models, _)| models.get(place)) {
                // A model with a version for each of two bases comes in both.
                if !made.iter().any(|one| one["id"] == model["id"]) {
                    made.push(model.clone());
                }
            }
        }
        let next = if next.is_empty() { Value::Null } else { json!(Value::Object(next).to_string()) };
        Ok(json!({"items": made, "next": next}))
    }

    /// A model with its versions, each version's pictures with their settings (Client.model).
    pub async fn model(&self, id: &str) -> Done<Value> {
        let found = self.get_kept(&format!("/models/{id}"), &[]).await?;
        let mut made = summary(&found)?;
        let description = text_of_html(get(&found, "description")?);
        let mut versions = Vec::new();
        let listed = items(get(&found, "modelVersions")?)?;
        // The model's own answer has pictures without their settings; the version's has them.
        let numbers: Vec<Option<_>> = listed.iter().map(|version| version.as_object().and_then(|one| one.get("id")).and_then(int_of)).collect();
        let mut asked = self.get_each(numbers.iter().flatten().map(|number| format!("/model-versions/{number}")).collect(), true).await.into_iter();
        for (version, number) in listed.iter().zip(&numbers) {
            let full = if number.is_some() { asked.next().and_then(Result::ok) } else { None };
            versions.push(version_of(full.as_ref().unwrap_or(version), &found)?);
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
                // An answer without files says only which versions: each of those by itself.
                let left: Vec<&String> = batch.iter().filter(|sha| !found.contains_key(*sha)).collect();
                let answers = self.get_each(left.iter().map(|sha| format!("/model-versions/by-hash/{sha}")).collect(), false).await;
                for (sha, answer) in left.into_iter().zip(answers) {
                    match answer {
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

    /// The very files of some sha256, of any kind: {sha256: {model, version, file, name, size, safe}}.
    pub async fn files_by_hash(&self, hashes: &[String]) -> Done<Map<String, Value>> {
        let mut found = Map::new();
        let answers = self.get_each(hashes.iter().map(|sha| format!("/model-versions/by-hash/{sha}")).collect(), false).await;
        for (sha, answer) in hashes.iter().zip(answers) {
            let version = match answer {
                Ok(version) => version_of(&version, &or_dict(get(&version, "model")?)?)?,
                Err(Trouble::Missing(_)) => continue,
                Err(other) => return Err(other),
            };
            // A version that no longer lists the file has a page and nothing to download.
            let file = version["files"].as_array().into_iter().flatten().find(|file| file["sha256"] == json!(sha));
            let name = [&version["modelName"], &version["name"]].iter().filter_map(|part| part.as_str()).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ");
            found.insert(sha.clone(), json!({"model": version["model"], "version": version["id"], "name": name,
                "file": file.map_or(Value::Null, |file| file["id"].clone()), "size": file.map_or(Value::Null, |file| file["size"].clone()),
                "safe": file.is_some_and(|file| file["safe"] == json!(true))}));
        }
        Ok(found)
    }

    /// Models by their ids: a hundred in a request, and by itself each that did not come so.
    async fn models_of(&self, ids: &[i128]) -> HashMap<i128, Value> {
        let mut found = HashMap::new();
        for part in ids.chunks(MOST_BATCH) {
            let params = [("ids", Param::List(Some(part.iter().map(i128::to_string).collect()))), ("limit", Param::Whole(MOST_PAGE)),
                          ("nsfw", Param::Text(Some("true".into())))];
            let Ok(answer) = self.get("/models", &params).await else { continue };
            for model in answer.get("items").and_then(Value::as_array).into_iter().flatten() {
                if let Some(id) = model.get("id").and_then(int_of) {
                    found.insert(id, model.clone());
                }
            }
        }
        let left: Vec<i128> = ids.iter().copied().filter(|id| !found.contains_key(id)).collect();
        for (id, answer) in left.iter().zip(self.get_each(left.iter().map(|id| format!("/models/{id}")).collect(), false).await) {
            if let Ok(answer) = answer {
                found.insert(*id, answer);
            }
        }
        found
    }

    /// Whose key it is: the account's name, or none for a key Civitai does not take.
    async fn account(&self) -> Done<Option<String>> {
        let site = Site::civitai(&self.key, &self.host, true);
        whose(format!("{}/me", self.base), &site, "username").await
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
        let mut latest: Vec<(Value, Value, Value)> = Vec::new();
        for (_, known, _) in &rows {
            let model = known.get("model").cloned().unwrap_or(Value::Null);
            if matches!(model, Value::Array(_) | Value::Object(_)) {
                return Err(shape());
            }
            if !model.is_null() && !latest.iter().any(|(id, _, _)| same(id, &model)) {
                latest.push((model, Value::Null, Value::Null));
            }
        }
        let numbers: Vec<Option<i128>> = latest.iter().map(|(model, _, _)| int_of(model)).collect();
        let found = self.models_of(&numbers.iter().flatten().copied().collect::<Vec<_>>()).await;
        for ((_, newest, about), number) in latest.iter_mut().zip(&numbers) {
            if let Some(answer) = number.and_then(|number| found.get(&number)) {
                *newest = newest_of(answer);
                *about = versions_of(answer);
            }
        }
        let mut made = Vec::new();
        for (sha, known, file) in rows {
            let model = known.get("model").cloned().unwrap_or(Value::Null);
            let (newest, about) = latest.iter().find(|(id, _, _)| same(id, &model)).map_or((Value::Null, Value::Null), |(_, newest, about)| (newest.clone(), about.clone()));
            let version = known.get("version").cloned().unwrap_or(Value::Null);
            let update = truthy(Some(&newest)) && !same(&newest, &version);
            let entry = &by_hash[&sha];
            made.push(json!({"file": file, "kind": entry.get("kind").cloned().ok_or_else(shape)?, "model": model, "version": version,
                             "name": known.get("name").cloned().unwrap_or(Value::Null), "latest": newest, "update": update,
                             "baseModel": known.get("baseModel").cloned().unwrap_or(Value::Null), "about": about}));
        }
        Ok(made)
    }
}

/// The models of a search's answer and the cursor of its next page: none without models, or when
/// the cursor does not move, so paging always ends.
fn page_of(found: &Value, cursor: Option<&str>) -> Done<(Vec<Value>, Option<String>)> {
    let mut made = Vec::new();
    for model in items(get(found, "items")?)? {
        if model.is_object() {
            made.push(summary(&model)?);
        }
    }
    let next = text_or(get(&or_dict(get(found, "metadata")?)?, "nextCursor")?);
    let next = Some(next).filter(|next| !made.is_empty() && !next.is_empty() && Some(next.as_str()) != cursor);
    Ok((made, next))
}

/// What a site says of who a key belongs to: the name under `field`, None for a key it refuses.
pub(crate) async fn whose(url: String, site: &Site, field: &str) -> Done<Option<String>> {
    // A 401 and nothing else is a refusal of the key.
    let site = Site { locked: String::new(), locked_403: false, gzip: true, ..site.clone() };
    let answer = match open_at(url, None, &site, TIMEOUT, 0).await {
        Ok(answer) => answer,
        Err(Trouble::Locked(why, ..)) if why.is_empty() => return Ok(None),
        Err(trouble) => return Err(trouble),
    };
    let said = unpacked(answer, &site.name).await?.and_then(|data| serde_json::from_slice::<Value>(&data).ok()).unwrap_or(Value::Null);
    Ok(Some(text_or(said.get(field))))
}

/// The words of an account's answer: `known` false for a key that is refused.
pub(crate) fn account_said(found: Done<Option<String>>) -> (u16, Value) {
    match found {
        Ok(name) => (200, json!({"known": name.is_some(), "name": name.unwrap_or_default()})),
        Err(trouble) => trouble.answer(),
    }
}

/// A model of the updates: its name, type and picture, and its versions, the newest first.
fn versions_of(answer: &Value) -> Value {
    let list = |value: &Value, key: &str| value.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let versions: Vec<Value> = list(answer, "modelVersions")
        .iter()
        .filter(|version| version.get("id").and_then(int_of).is_some())
        .map(|version| {
            let files = list(version, "files");
            let file = files.iter().find(|file| truthy(file.get("primary"))).or(files.first());
            let images = list(version, "images");
            let image = images.iter().find(|image| truthy(image.get("url")));
            json!({"id": version["id"], "name": text_or(version.get("name")), "baseModel": text_or(version.get("baseModel")),
                   "published": text_or(version.get("publishedAt")),
                   "size": file.and_then(|file| file.get("sizeKB")).and_then(Value::as_f64).map(|size| (size * 1024.0) as u64),
                   "file": file.map(|file| text_or(file.get("name"))).unwrap_or_default(),
                   "picture": image.map(|image| text_or(image.get("url"))).unwrap_or_default(),
                   "level": image.and_then(|image| image.get("nsfwLevel")).cloned().unwrap_or(Value::Null),
                   // Not given to everyone yet: Civitai refuses its file to who has not paid.
                   "early": text_or(version.get("availability")) == "EarlyAccess"})
        })
        .collect();
    json!({"name": text_or(answer.get("name")), "type": text_or(answer.get("type")), "versions": versions})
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

/// Where a file of a version goes (_file_kind); `own`: the version's kind.
fn file_kind(given: &Value, own: &Value) -> Value {
    match given.as_str() {
        None | Some("" | "Model" | "Pruned Model") => own.clone(),
        Some(name) => json!(FILES.iter().find(|(one, _)| *one == name).map_or(OTHER, |(_, kind)| kind)),
    }
}

/// A version with its files and pictures (version_of).
pub fn version_of(version: &Value, model: &Value) -> Done<Value> {
    let mut files = Vec::new();
    let own = kind_of(get(model, "type")?)?;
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
                          "kind": file_kind(&got(&file, "type")?, &own),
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
              "kind": own, "modelName": text_or(get(model, "name")?),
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
    // Forge's word for the guidance of FLUX.1; the site keeps what it does not know as text.
    if let Some(guidance) = meta.get("Distilled CFG Scale").and_then(|said| said.as_f64().or_else(|| py::float(py::strip(said.as_str()?)))).and_then(serde_json::Number::from_f64) {
        made.insert("guidance".into(), Value::Number(guidance));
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

/// GET /civitai/enums: the types and base models Civitai's own filters have.
/// POST /recipes/find {hashes}: which of a recipe's files Civitai has, by their sha256 alone.
pub async fn answer_find(data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    let mut hashes: Vec<String> = body.get("hashes").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str)
        .filter(|sha| crate::recipes::is_sha256(sha)).map(str::to_string).collect();
    hashes.sort();
    hashes.dedup();
    hashes.truncate(crate::recipes::MAX_FILES);
    answered(Civitai::new(data).files_by_hash(&hashes).await.map(|found| json!({"found": found})))
}

pub async fn answer_enums(data: &Path) -> (u16, Value) {
    let names = |found: &Value, key: &str| -> Vec<String> {
        found.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).filter(|one| !one.is_empty() && one.len() <= 60).map(str::to_string).collect()
    };
    match Civitai::new(data).get_kept("/enums", &[]).await {
        Ok(found) => {
            let (types, bases) = (names(&found, "ModelType"), names(&found, "ActiveBaseModel"));
            if types.is_empty() || bases.is_empty() { shape().answer() } else { (200, json!({"types": types, "bases": bases})) }
        }
        Err(trouble) => trouble.answer(),
    }
}

/// Whether a key is kept from this address (`key_for`).
fn withheld(base: &str) -> bool {
    key_for(base, API, "key").is_empty()
}

/// GET /civitai/account: whose the key in use is.
pub async fn answer_account(data: &Path) -> (u16, Value) {
    if withheld(&base()) {
        return Trouble::Remote("The key was not checked: it goes only to Civitai, and another address is set.".into()).answer();
    }
    account_said(Civitai::new(data).account().await)
}

/// Whether Civitai refuses this key; one it cannot be asked about is not refused. One that is no
/// key by its form is not sent: `answer_key_set` says so of it.
pub async fn refused_key(data: &Path, body: &Map<String, Value>) -> bool {
    let key = py::strip(&text_or(body.get("key"))).to_string();
    if !key_form().is_match(&key) {
        return false;
    }
    if withheld(&base()) {
        return false;
    }
    let civitai = Civitai { key, ..Civitai::new(data) };
    matches!(civitai.account().await, Ok(None))
}

/// POST /civitai/fill: what Civitai knows of models already here put beside them where it is
/// missing: the preview, the trigger words, the description, which version it is. Nothing that is
/// there is changed. `models` are their files with their sha256.
pub async fn answer_fill(data: &Path, models: &[(String, std::path::PathBuf, String)]) -> (u16, Value) {
    let civitai = Civitai::new(data);
    let done = async {
        let found = civitai.by_hashes(&models.iter().map(|(_, _, sha)| sha.clone()).collect::<Vec<_>>()).await?;
        // Two files of one model are each known.
        let known: Vec<_> = models.iter().filter_map(|(file, path, sha)| Some((file, path, sha, found.get(&sha.to_lowercase())?.get("version").and_then(int_of)?))).collect();
        let unknown = models.len() - known.len();
        let versions = civitai.get_each(known.iter().map(|(_, _, _, version)| format!("/model-versions/{version}")).collect(), true).await;
        let (mut filled, mut failed) = (Vec::new(), Vec::new());
        for ((file, path, sha, _), version) in known.into_iter().zip(versions) {
            let version = version.and_then(|found| version_of(&found, &or_dict(get(&found, "model")?)?));
            let made = match version {
                Ok(version) => crate::downloads::fill(path, &version, sha).await,
                Err(trouble) => Err(trouble.said()),
            };
            match made {
                Ok(true) => filled.push(json!(file)),
                Ok(false) => {}
                Err(why) => failed.push(json!({"file": file, "error": why})),
            }
        }
        Ok(json!({"filled": filled, "failed": failed, "unknown": unknown}))
    };
    answered(done.await)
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

/// Where a file of a version lies already, for the kinds that have no list on the shelf (its models are told by
/// their sha256): the same name and size in a folder of its kind.
pub fn mark_here(answer: &mut Value, facts: &Value) {
    fn mark(value: &mut Value, facts: &Value) {
        match value {
            Value::Array(all) => all.iter_mut().for_each(|one| mark(one, facts)),
            Value::Object(all) => {
                let (name, kind) = (all.get("name").and_then(Value::as_str).unwrap_or_default(), all.get("kind").and_then(Value::as_str).unwrap_or_default());
                let size = all.get("size").and_then(Value::as_f64).unwrap_or(0.0);
                if all.contains_key("sha256") && size > 0.0 && !name.is_empty() && !kind.is_empty() && !models::KINDS.contains(&kind) {
                    // The site counts in kilobytes, so the last of them may be rounded.
                    let same = |path: &Path| std::fs::metadata(path).is_ok_and(|about| about.is_file() && (about.len() as f64 - size).abs() <= 1024.0);
                    let all_of_kind = models::named_under(&models::download_folders_of(facts, kind));
                    let here = all_of_kind.into_iter().map(|(_, path)| path).find(|path| path.file_name().is_some_and(|one| one.eq_ignore_ascii_case(name)) && same(path));
                    if let Some(path) = here {
                        all.insert("here".into(), json!(path.to_string_lossy()));
                    }
                }
                all.values_mut().for_each(|one| mark(one, facts));
            }
            _ => {}
        }
    }
    mark(answer, facts);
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
    fn a_key_goes_only_to_the_site_it_was_given_for() {
        // [MODEL-034] Another address set in the site's place gets none, nor does the site over plain http.
        let hub = "https://huggingface.co";
        for good in ["https://huggingface.co", "https://HuggingFace.co/", "https://huggingface.co/some/path", "http://127.0.0.1:8080", "http://localhost:1/x", "http://[::1]:5"] {
            assert_eq!(key_for(good, hub, "k"), "k", "{good}");
        }
        for other in ["", "huggingface.co", "http://huggingface.co", "https://huggingface.co.evil.org", "https://huggingface.co@evil.org", "https://user@huggingface.co",
                      "https://huggingface.co:8443", "https://hf-mirror.com", "http://127.0.0.2:8080", "http://127.0.0.1.evil.org", "http://127.0.0.1@evil.org", "http://localhost.evil.org",
                      "https://evil.org/huggingface.co", "https://evil.org?huggingface.co"] {
            assert_eq!(key_for(other, hub, "k"), "", "{other}");
        }
        assert_eq!(key_for(hub, API, "k"), "");
        assert_eq!(key_for(API, API, "k"), "k");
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
    fn safe_034_a_redirect_keeps_the_encryption() {
        // [SAFE-034] What began over https ends over https; http is followed only from http.
        let site = Site::web("A site");
        let led = |from: &str, to: &str| led(&site, &from.parse().unwrap(), to, StatusCode::FOUND).map_err(Trouble::said);
        for (from, to, wanted) in [("https://a.org/x/y", "https://b.org/z", "https://b.org/z"), ("https://a.org/x/y", "/z", "https://a.org/z"), ("https://a.org/x/y", "//b.org/z", "https://b.org/z"),
                                   ("http://a.org/x/y", "z", "http://a.org/x/z"), ("http://a.org/x", "http://b.org/z", "http://b.org/z"), ("http://a.org/x", "https://b.org/z", "https://b.org/z")] {
            assert_eq!(led(from, to).as_deref(), Ok(wanted));
        }
        for to in ["http://a.org/x", "http://b.org/z", "http://127.0.0.1:8190/"] {
            assert!(led("https://a.org/x", to).unwrap_err().contains("without encryption"), "{to}");
        }
        assert!(led("https://a.org/x", "file:///c:/x").is_err());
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
    fn safe_040_a_key_kept_as_plain_text_is_said() {
        let _none = crate::vault::tests::NoStore::now();
        let data = std::env::temp_dir().join(format!("nyxd-civitai-plain-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let set = |key: &str| key_set_with(None, &data, json!({"key": key}).as_object().unwrap());
        assert_eq!(set("abcdef0123456789"), (200, json!({"set": true, "from": "file", "end": "6789", "plain": true})));
        assert_eq!(set(""), (200, json!({"set": false, "from": "", "end": ""})));
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn the_key_kept_in_the_data_folder() {
        if !crate::vault::tests::has_store() {
            return;
        }
        let data = std::env::temp_dir().join(format!("nyxd-civitai-key-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let shown = |data: &Path| shown_with(None, data);
        let key_of = |data: &Path| key_with(None, data);
        assert_eq!(shown(&data), json!({"set": false, "from": "", "end": ""}));
        let set = |key: Value| key_set_with(None, &data, json!({"key": key}).as_object().unwrap());
        assert_eq!(set(json!("  abcdef0123456789\n")), (200, json!({"set": true, "from": "file", "end": "6789"})));
        assert!(!std::fs::read_to_string(data.join(KEY_FILE)).unwrap().contains("abcdef"), "[SAFE-039] not as plain text");
        assert_eq!(set(json!("not a key; rm -rf")).0, 400);
        assert_eq!(set(json!("short")).0, 400);
        assert_eq!(set(json!(12345678)), (200, json!({"set": true, "from": "file", "end": ""})));
        assert_eq!(key_of(&data), "12345678");
        std::fs::write(data.join(KEY_FILE), "[1]").unwrap();
        assert_eq!(key_of(&data), "");
        // [SAFE-041] A damaged file is said, and the environment's key works past it.
        assert_eq!(shown(&data), json!({"set": false, "from": "", "end": "", "lost": true}));
        assert_eq!(shown_with(Some("envKey0123456789".into()), &data), json!({"set": true, "from": "environment", "end": "6789", "lost": true}));
        std::fs::write(data.join(KEY_FILE), "{\"key\": 123456789}").unwrap();
        assert_eq!(shown(&data)["end"], json!("6789"));
        assert_eq!(set(json!(null)), (200, json!({"set": false, "from": "", "end": ""})));
        assert!(!data.join(KEY_FILE).exists());
        assert_eq!(set(json!("")).0, 200);
        // The environment's key where the program has none of its own, without its spaces; one of spaces only is none.
        assert_eq!(shown_with(Some(" envKey0123456789 ".into()), &data), json!({"set": true, "from": "environment", "end": "6789"}));
        assert_eq!(key_with(Some(" envKey0123456789 ".into()), &data), "envKey0123456789");
        assert_eq!(shown_with(Some("  ".into()), &data)["set"], json!(false));
        std::fs::write(data.join(KEY_FILE), "{\"key\": \"filekey0123456\"}").unwrap();
        assert_eq!(key_with(Some("envKey0123456789".into()), &data), "filekey0123456");
        assert_eq!(shown_with(Some("envKey0123456789".into()), &data), json!({"set": true, "from": "file", "end": "3456", "plain": true}));
        assert_eq!(shown_with(None, &data)["end"], json!("3456"));
        std::fs::write(data.join(KEY_FILE), "{\"key\": \"12345678\"}").unwrap();
        assert_eq!(shown_with(None, &data)["end"], json!(""), "eight characters show no end");
        assert_eq!(key_set_with(Some("envKey0123456789".into()), &data, json!({"key": "abcdefgh1"}).as_object().unwrap()).1["from"],
                   json!("file"));
        assert_eq!(key_set_with(Some("envKey0123456789".into()), &data, json!({"key": ""}).as_object().unwrap()).1["from"], json!("environment"));
        let _ = std::fs::remove_dir_all(&data);
    }
}
