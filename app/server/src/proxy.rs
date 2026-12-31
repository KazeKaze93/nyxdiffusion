//! The proxy between this computer and the web. Every request of the server's to a site goes
//! through `Connector`: straight, through the proxy of the system (the usual variables, else the
//! settings of Windows) or through one set in Settings.
//!
//! What is chosen is kept in proxy.json of the data folder: {mode, address, name}, and the password
//! closed by the system's own store, as the keys of Civitai and Hugging Face are (vault.rs). It is never shown again, nor said in an
//! error, and `without_password` takes one out of what another program says (uv, the updater).
//! This computer itself is never asked through a proxy.
//!
//! A set-up script of Windows (AutoConfigURL) is not read: the page says so.

use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::{OnceLock, RwLock};
use std::task::{Context, Poll};

use hyper::Uri;
use hyper_rustls::{HttpsConnector, MaybeHttpsStream};
use hyper_util::client::legacy::connect::proxy::{SocksV4, SocksV5, Tunnel};
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::proxy::matcher::{Intercept, Matcher};
use hyper_util::rt::TokioIo;
use serde_json::{json, Map, Value};
use tokio::net::TcpStream;
use tower::Service;

use crate::{py, vault};

pub const FILE: &str = "proxy.json";
const FORM: &str = "That does not look like the address of a proxy: write it as http://host:8080 or socks5://host:1080.";
const SCHEMES: [&str; 6] = ["http", "https", "socks4", "socks4a", "socks5", "socks5h"];

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Mode {
    /// The one of the system, if it has one.
    #[default]
    System,
    Own,
    Off,
}

impl Mode {
    fn word(self) -> &'static str {
        match self {
            Mode::System => "system",
            Mode::Own => "own",
            Mode::Off => "off",
        }
    }

    fn of(word: &str) -> Option<Mode> {
        [Mode::System, Mode::Own, Mode::Off].into_iter().find(|mode| mode.word() == word)
    }
}

/// What is chosen. `address`: scheme://host:port, with no name in it.
#[derive(Clone, Default, PartialEq)]
struct Kept {
    mode: Mode,
    address: String,
    name: String,
    password: String,
    /// The password lies in the file as plain text.
    plain: bool,
    /// The file, or the password in it, could not be read.
    lost: bool,
    /// The seal of a password that could not be read: it stays until another is given.
    seal: Option<(&'static str, String)>,
}

fn kept() -> &'static RwLock<Kept> {
    static KEPT: OnceLock<RwLock<Kept>> = OnceLock::new();
    KEPT.get_or_init(Default::default)
}

/// What is chosen as far as it is known: a password whose seal is not open yet counts as lost.
fn known() -> Kept {
    kept().read().unwrap_or_else(|broken| broken.into_inner()).clone()
}

/// Put what is chosen in the place of `was`, unless something else has been chosen meanwhile.
fn change(was: &Kept, next: Kept) -> Kept {
    let mut place = kept().write().unwrap_or_else(|broken| broken.into_inner());
    if *place == *was {
        *place = next;
    }
    place.clone()
}

/// What is chosen, with its password. A keyring that was locked at the start may be open by now, so
/// this may WAIT for the store of the system: not to be called where others wait with it.
fn now() -> Kept {
    let found = known();
    let Some((name, seal)) = &found.seal else { return found };
    let there = vault::held(&Map::from_iter([(name.to_string(), json!(seal))]), &found.purpose(), "password");
    if there.lost {
        return known();
    }
    change(&found, Kept { password: there.secret, lost: false, seal: None, ..found.clone() })
}

fn encoded(text: &str) -> String {
    text.bytes().map(|byte| if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) { (byte as char).to_string() } else { format!("%{byte:02X}") }).collect()
}

fn decoded(text: &str) -> String {
    let (raw, mut out, mut at) = (text.as_bytes(), Vec::new(), 0);
    while at < raw.len() {
        let byte = (raw[at] == b'%').then(|| text.get(at + 1..at + 3)).flatten().and_then(|two| u8::from_str_radix(two, 16).ok());
        out.push(byte.unwrap_or(raw[at]));
        at += if byte.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

impl Kept {
    /// What the password is for: it opens for no other proxy and no other name.
    fn purpose(&self) -> String {
        format!("proxy {} {}", self.address, self.name)
    }

    /// What the file holds; one that is not there or cannot be read leaves it to the system.
    /// `opens`: its password is asked of the system's store, which may take a while; else it is
    /// left sealed.
    fn read(data: &Path, opens: bool) -> Kept {
        let said = match vault::fields(&data.join(FILE)) {
            Ok(Some(said)) => said,
            Ok(None) => return Kept::default(),
            Err(_) => return Kept { lost: true, ..Default::default() },
        };
        let text = |name: &str| said.get(name).and_then(Value::as_str).unwrap_or("").to_string();
        let kept = Kept { mode: Mode::of(&text("mode")).unwrap_or_default(), address: text("address"), name: text("name"), ..Default::default() };
        if kept.mode == Mode::Own && parsed(&kept.address).is_none() {
            return Kept { lost: true, ..Default::default() };
        }
        let seal = vault::seal_in(&said);
        if !opens && seal.is_some() && !said.contains_key("password") {
            return Kept { lost: true, seal, ..kept };
        }
        let there = vault::held(&said, &kept.purpose(), "password");
        Kept { password: there.secret, plain: there.plain, lost: there.lost, seal: if there.lost { seal } else { None }, ..kept }
    }

    /// The address with the name and the password in it, as other programs take it.
    fn whole(&self) -> String {
        match self.address.split_once("://") {
            Some((scheme, place)) if !self.name.is_empty() => format!("{scheme}://{}:{}@{place}", encoded(&self.name), encoded(&self.password)),
            _ => self.address.clone(),
        }
    }
}

/// An address as it was typed: (scheme://host:port, name, password). "host:8080" is an http one.
fn parsed(typed: &str) -> Option<(String, String, String)> {
    let typed = py::strip(typed);
    let (scheme, rest) = typed.split_once("://").unwrap_or(("http", typed));
    let scheme = scheme.to_ascii_lowercase();
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let (said, place) = rest.rsplit_once('@').unwrap_or(("", rest));
    if !SCHEMES.contains(&scheme.as_str()) || place.contains(['/', '?', '#', ' ', '\\']) {
        return None;
    }
    let uri: Uri = format!("http://{place}/").parse().ok()?;
    if uri.host().is_none_or(str::is_empty) || uri.port_u16().is_none_or(|port| port == 0) {
        return None;
    }
    let (name, password) = said.split_once(':').unwrap_or((said, ""));
    Some((format!("{scheme}://{place}"), decoded(name), decoded(password)))
}

/// Take what is kept in the data folder as what is chosen now. The password is asked of the
/// system's store beside the start, which does not wait for it: who needs it sooner asks itself.
pub fn open(data: &Path) {
    let sealed = begin(data);
    let data = data.to_path_buf();
    std::thread::spawn(move || settle(&data, sealed));
}

fn begin(data: &Path) -> Kept {
    let sealed = Kept::read(data, false);
    *kept().write().unwrap_or_else(|broken| broken.into_inner()) = sealed.clone();
    sealed
}

/// Take over what an older version kept, and open the password, unless another proxy is chosen by then.
fn settle(data: &Path, sealed: Kept) {
    vault::take_over(&data.join(FILE), &sealed.purpose(), "password");
    change(&sealed, Kept::read(data, true));
}

// ---------------------------------------------------------------------- the system's

/// The proxy of the system: the variables' in the way curl reads them, else that of Windows.
#[derive(Default)]
struct System {
    http: String,
    https: String,
    no: String,
    /// "environment", "windows", or "" for none.
    from: &'static str,
    /// Windows is told by a script, which is not read here.
    script: bool,
}

impl System {
    fn now() -> System {
        let variable = |name: &str| std::env::var(name).or_else(|_| std::env::var(name.to_lowercase())).unwrap_or_default();
        let (all, http, https) = (variable("ALL_PROXY"), variable("HTTP_PROXY"), variable("HTTPS_PROXY"));
        let or_all = |one: String| if one.is_empty() { all.clone() } else { one };
        let found = System { http: or_all(http), https: or_all(https), no: variable("NO_PROXY"), from: "environment", script: false };
        if found.http.is_empty() && found.https.is_empty() { windows() } else { found }
    }

    fn matcher(&self) -> Matcher {
        Matcher::builder().http(self.http.as_str()).https(self.https.as_str()).no(self.no.as_str()).build()
    }
}

/// `ProxyServer` of Windows: one for all ("host:port"), or one for each kind of address
/// ("http=host:port;https=host:port;socks=host:port"). Each is spoken to in plain HTTP, the one
/// for https addresses too. (http, https).
#[cfg_attr(not(windows), allow(dead_code))]
fn of_windows(server: &str) -> (String, String) {
    let (mut http, mut https, mut socks) = (String::new(), String::new(), String::new());
    for part in server.split(';').map(str::trim).filter(|part| !part.is_empty()) {
        match part.split_once('=').map(|(kind, place)| (kind.trim().to_ascii_lowercase(), place.trim().to_string())) {
            None => (http, https) = (part.to_string(), part.to_string()),
            Some((kind, place)) if kind == "http" => http = place,
            Some((kind, place)) if kind == "https" => https = place,
            Some((kind, place)) if kind == "socks" => socks = if place.contains("://") { place } else { format!("socks5://{place}") },
            Some(_) => {}
        }
    }
    let or_socks = |one: String| if one.is_empty() { socks.clone() } else { one };
    (or_socks(http), or_socks(https))
}

/// `ProxyOverride` of Windows in the way of NO_PROXY: "*.corp.example;10.*;<local>".
#[cfg_attr(not(windows), allow(dead_code))]
fn past_windows(list: &str) -> String {
    let one = |entry: &str| {
        let entry = entry.trim().trim_start_matches("https://").trim_start_matches("http://");
        let numbers: Vec<&str> = entry.trim_end_matches(".*").split('.').collect();
        if entry.ends_with(".*") && numbers.len() < 4 && numbers.iter().all(|part| part.parse::<u8>().is_ok()) {
            return format!("{}{}/{}", numbers.join("."), ".0".repeat(4 - numbers.len()), numbers.len() * 8);
        }
        entry.trim_start_matches("*.").to_string()
    };
    // "<local>": names with no dot, of which there are none on the web.
    list.split(';').map(one).filter(|entry| !entry.is_empty() && !entry.starts_with('<')).collect::<Vec<_>>().join(",")
}

#[cfg(windows)]
fn windows() -> System {
    let key = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let Ok(key) = key else { return System::default() };
    let text = |name: &str| key.get_value::<String, _>(name).unwrap_or_default();
    let script = !text("AutoConfigURL").is_empty();
    let (http, https) = if key.get_value::<u32, _>("ProxyEnable").unwrap_or(0) != 0 { of_windows(&text("ProxyServer")) } else { Default::default() };
    let from = if http.is_empty() && https.is_empty() { "" } else { "windows" };
    System { http, https, no: past_windows(&text("ProxyOverride")), from, script }
}

#[cfg(not(windows))]
fn windows() -> System {
    System::default()
}

// ---------------------------------------------------------------------- the way to a site

fn this_computer(uri: &Uri) -> bool {
    let host = uri.host().unwrap_or("").trim_matches(['[', ']']);
    host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|address| address.is_loopback())
}

/// The proxy an address is asked through now; None: straight.
async fn between(uri: &Uri) -> Option<Intercept> {
    if this_computer(uri) {
        return None;
    }
    let mut kept = known();
    if kept.mode == Mode::Own && kept.seal.is_some() {
        kept = tokio::task::spawn_blocking(now).await.unwrap_or(kept);
    }
    match kept.mode {
        Mode::Off => None,
        Mode::Own => Matcher::builder().all(kept.whole()).build().intercept(uri),
        Mode::System => System::now().matcher().intercept(uri),
    }
}

/// Why a proxy did not lead to a site.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Why {
    Silent,
    /// It asks for a name and a password; whether it was given some.
    Locked(bool),
    Refused,
}

/// A request that ended at the proxy. `place`: its host and port, never its name or password.
#[derive(Debug)]
pub struct Failed {
    place: String,
    why: Why,
}

impl std::fmt::Display for Failed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "the proxy {}: {:?}", self.place, self.why)
    }
}

impl std::error::Error for Failed {}

impl Failed {
    /// The libraries' errors say it in words alone.
    fn of(place: String, named: bool, error: &str) -> Failed {
        let error = error.to_ascii_lowercase();
        let why = if error.contains("underlying connection") {
            Why::Silent
        } else if error.contains("auth") || error.contains("credentials") || error.contains("no acceptable") {
            Why::Locked(named)
        } else {
            Why::Refused
        };
        Failed { place, why }
    }

    fn said(&self, site: &str) -> String {
        let place = &self.place;
        match self.why {
            Why::Silent => format!("The proxy {place} does not answer, so {site} cannot be reached."),
            Why::Locked(true) if known().lost => format!("The kept password of the proxy {place} could not be read, so {site} cannot be reached. Type the password in again in Settings › Connection."),
            Why::Locked(true) => format!("The proxy {place} did not take the name and the password, so {site} cannot be reached."),
            Why::Locked(false) => format!("The proxy {place} asks for a name and a password, so {site} cannot be reached."),
            Why::Refused => format!("The proxy {place} refused the connection, so {site} cannot be reached."),
        }
    }
}

/// What is said of a request that failed at the proxy; None when it failed elsewhere.
pub fn said(error: &(dyn std::error::Error + 'static), site: &str) -> Option<String> {
    let mut at = Some(error);
    while let Some(one) = at {
        if let Some(failed) = one.downcast_ref::<Failed>() {
            return Some(failed.said(site));
        }
        at = one.source();
    }
    None
}

type Stream = MaybeHttpsStream<TokioIo<TcpStream>>;
type Wrong = Box<dyn std::error::Error + Send + Sync>;

/// What opens the connections: to the site, or to it through the proxy there is at that moment.
#[derive(Clone)]
pub(crate) struct Connector {
    straight: HttpConnector,
    /// To a proxy, which may itself be asked over https.
    door: HttpsConnector<HttpConnector>,
}

impl Connector {
    #[allow(deprecated)] // ring's provider: see civitai::client
    pub(crate) fn new() -> Connector {
        let mut straight = HttpConnector::new();
        straight.enforce_http(false);
        let door = hyper_rustls::HttpsConnectorBuilder::new()
            .with_provider_and_webpki_roots(rustls::crypto::ring::default_provider())
            .expect("ring's protocol versions")
            .https_or_http()
            .enable_http1()
            .wrap_connector(straight.clone());
        Connector { straight, door }
    }
}

impl Service<Uri> for Connector {
    type Response = Stream;
    type Error = Wrong;
    type Future = Pin<Box<dyn Future<Output = Result<Stream, Wrong>> + Send>>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Wrong>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, uri: Uri) -> Self::Future {
        let (mut straight, door) = (self.straight.clone(), self.door.clone());
        Box::pin(async move {
            let Some(proxy) = between(&uri).await else {
                std::future::poll_fn(|context| straight.poll_ready(context)).await?;
                return Ok(MaybeHttpsStream::Http(straight.call(uri).await?));
            };
            let (at, raw) = (proxy.uri().clone(), proxy.raw_auth().map(|(name, password)| (name.to_string(), password.to_string())));
            let place = at.authority().map(|one| one.as_str().to_string()).unwrap_or_default();
            let named = raw.is_some() || proxy.basic_auth().is_some();
            let failed = |error: String| Wrong::from(Failed::of(place.clone(), named, &error));
            match at.scheme_str() {
                // The name of the site is told to the proxy, not looked up here: where a proxy is
                // needed, the answer here may be a false one.
                Some("socks5" | "socks5h") => {
                    let way = SocksV5::new(at, straight);
                    let mut way = if let Some((name, password)) = raw { way.with_auth(name, password) } else { way };
                    way.call(uri).await.map(MaybeHttpsStream::Http).map_err(|error| failed(error.to_string()))
                }
                Some("socks4" | "socks4a") => SocksV4::new(at, straight).call(uri).await.map(MaybeHttpsStream::Http).map_err(|error| failed(error.to_string())),
                _ => {
                    let way = Tunnel::new(at, door);
                    let mut way = if let Some(auth) = proxy.basic_auth() { way.with_auth(auth.clone()) } else { way };
                    way.call(uri).await.map_err(|error| failed(error.to_string()))
                }
            }
        })
    }
}

// ---------------------------------------------------------------------- for other programs

/// How a program started by this one (uv), or the updater, is to go to the web.
#[derive(Clone, Debug, PartialEq)]
pub enum Way {
    /// It finds the proxy itself, as it stands in the variables, or there is none.
    AsItIs,
    /// Straight, whatever the system says.
    Straight,
    /// Through this one, the name and the password in it: never to be said or written down. And
    /// what is asked straight all the same, in the way of NO_PROXY.
    Through(String, String),
}

/// It may wait for the store of the system, as `now` does.
pub fn way() -> Way {
    match known().mode {
        Mode::Off => Way::Straight,
        Mode::Own => Way::Through(told_names(&now().whole()), String::new()),
        Mode::System => way_of(System::now()),
    }
}

/// Whether the window's own requests go the way of the program's: it knows of the system's proxy,
/// and nothing of the variables or of what is set here.
pub fn window_goes_the_same_way() -> bool {
    known().mode == Mode::System && System::now().from != "environment"
}

/// The system's, for a program that asks https addresses alone, as `Connector` goes to them.
fn way_of(system: System) -> Way {
    let place = system.https;
    match system.from {
        "windows" if place.is_empty() => Way::Straight,
        "windows" => Way::Through(told_names(&if place.contains("://") { place } else { format!("http://{place}") }), system.no),
        // Read there as it is here, but for the names behind SOCKS.
        _ if told_names(&place) != place => Way::Through(told_names(&place), system.no),
        _ => Way::AsItIs,
    }
}

/// A SOCKS address in the way other programs take it for "tell the proxy the name of the site",
/// which `Connector` always does: under "socks5" they look the name up on this computer, where
/// the answer may be a false one or none.
fn told_names(address: &str) -> String {
    match address.split_once("://") {
        Some((scheme, place)) if scheme.eq_ignore_ascii_case("socks5") => format!("socks5h://{place}"),
        Some((scheme, place)) if scheme.eq_ignore_ascii_case("socks4") => format!("socks4a://{place}"),
        _ => address.to_string(),
    }
}

/// The variables that lead a program that way: (name, its value, or None to take it out).
pub fn variables(way: &Way) -> Vec<(&'static str, Option<String>)> {
    const ALL: [&str; 6] = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"];
    const NOT: [&str; 2] = ["NO_PROXY", "no_proxy"];
    let (through, not) = match way {
        Way::AsItIs => return Vec::new(),
        Way::Straight => (None, "*".to_string()),
        Way::Through(address, no) => (Some(address.clone()), ["localhost,127.0.0.1,::1", no].into_iter().filter(|one| !one.is_empty()).collect::<Vec<_>>().join(",")),
    };
    ALL.into_iter().map(|name| (name, through.clone())).chain(NOT.into_iter().map(|name| (name, Some(not.clone())))).collect()
}

/// A text of another program with the name and the password taken out of each address in it.
pub fn without_password(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("://") {
        let (before, after) = rest.split_at(at + 3);
        out.push_str(before);
        let end = after.find(|c: char| c.is_whitespace() || "/?#\"'`<>()".contains(c)).unwrap_or(after.len());
        rest = match after[..end].rfind('@') {
            Some(sign) => &after[sign + 1..],
            None => after,
        };
    }
    out + rest
}

// ---------------------------------------------------------------------- the page

/// GET /proxy: what is chosen (whether there is a password, never which) and what the system has.
/// "plain", "lost": as of a key (civitai::shown_key).
pub fn shown() -> Value {
    let (kept, system) = (now(), System::now());
    let found = if system.https.is_empty() { &system.http } else { &system.https };
    let found = parsed(found).map(|(address, _, _)| address).unwrap_or_default();
    json!({"mode": kept.mode.word(), "address": kept.address, "name": kept.name, "password": !kept.password.is_empty(), "plain": kept.plain, "lost": kept.lost,
           "system": {"address": found, "from": if found.is_empty() { "" } else { system.from }, "script": system.script}})
}

/// POST /proxy: {mode, address, name, password}. Without `password` the one kept stays, as long
/// as it goes to the same proxy under the same name.
pub fn answer_set(data: &Path, body: &Map<String, Value>) -> (u16, Value) {
    let text = |name: &str| body.get(name).and_then(Value::as_str);
    let Some(mode) = text("mode").and_then(Mode::of) else { return (400, json!({"error": FORM})) };
    let had = now();
    let mut next = Kept { mode, ..had.clone() };
    if let Some(typed) = text("address").map(py::strip) {
        if typed.is_empty() && mode != Mode::Own {
            next = Kept { mode, ..Default::default() };
        } else {
            let Some((address, name, password)) = parsed(typed) else { return (400, json!({"error": FORM})) };
            next.name = if name.is_empty() { py::strip(text("name").unwrap_or("")).to_string() } else { name };
            next.password = match text("password") {
                _ if next.name.is_empty() => String::new(),
                _ if !password.is_empty() => password,
                Some(given) => given.to_string(),
                None if (&address, &next.name) == (&had.address, &had.name) => had.password,
                None => String::new(),
            };
            // A password that could not be read waits for its own proxy alone.
            if text("password").is_some() || (&address, &next.name) != (&had.address, &had.name) {
                next.seal = None;
            }
            next.address = address;
        }
    }
    if mode == Mode::Own && next.address.is_empty() || [&next.name, &next.password].iter().any(|one| one.chars().any(char::is_control) || one.len() > 255) {
        return (400, json!({"error": FORM}));
    }
    let path = data.join(FILE);
    let mut fields = Map::from_iter([("mode", next.mode.word()), ("address", &next.address), ("name", &next.name)].map(|(name, value)| (name.to_string(), json!(value))));
    let done = if next == Kept::default() {
        vault::put(&path, None)
    } else if next.password.is_empty() {
        if let Some((name, seal)) = &next.seal {
            fields.insert(name.to_string(), json!(seal));
        }
        vault::put(&path, Some(&fields))
    } else {
        vault::keep(&path, &next.purpose(), "password", fields, &next.password)
    };
    if let Err(error) = done {
        return (500, json!({"error": format!("The proxy could not be kept: {error}.")}));
    }
    *kept().write().unwrap_or_else(|broken| broken.into_inner()) = Kept::read(data, true);
    crate::civitai::forget_connections();
    (200, shown())
}

#[cfg(test)]
mod tests;
