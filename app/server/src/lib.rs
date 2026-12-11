//! NyxDiffusion's own server. It answers the page itself where it can: the page and its files,
//! the themes and the translations. Everything else goes on to the Python engine (the worker),
//! as it is, and its answer comes back as it is. While there is no worker, that is 503.
//!
//! The desktop app runs it inside its own process; `nyxd-serve` runs it alone, in front of an
//! engine started by hand (or the fake host of the end-to-end tests).

pub mod addons;
pub mod locales;
pub mod page;
pub mod themes;

use std::path::PathBuf;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Query, Request, State};
use axum::http::{header, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use serde_json::{json, Value};

pub const PREFIX: &str = "/nyxdiffusion";

/// Where the server reads from.
#[derive(Clone, Debug)]
pub struct Config {
    /// NyxDiffusion's code: ui/dist (the built page) and nyxdiffusion/locales are in it.
    pub code: PathBuf,
    /// The data folder (the app's Library): locales/, themes/, the add-ons.
    pub data: PathBuf,
}

/// The port of the worker the rest goes to; 0 while there is none.
#[derive(Clone, Default, Debug)]
pub struct Worker(Arc<AtomicU16>);

impl Worker {
    pub fn set(&self, port: u16) {
        self.0.store(port, Ordering::SeqCst);
    }

    pub fn clear(&self) {
        self.set(0);
    }

    pub fn port(&self) -> Option<u16> {
        Some(self.0.load(Ordering::SeqCst)).filter(|port| *port != 0)
    }
}

#[derive(Clone)]
struct Shared {
    config: Arc<Config>,
    worker: Worker,
    client: Client<HttpConnector, Body>,
}

impl Shared {
    fn locales(&self) -> locales::Places {
        locales::Places { built_in: self.config.code.join("nyxdiffusion").join("locales"), data: self.config.data.clone() }
    }
}

/// Every route of the server, with the worker behind the ones it does not have.
pub fn router(config: Config, worker: Worker) -> Router {
    let client = Client::builder(TokioExecutor::new()).build_http();
    let shared = Shared { config: Arc::new(config), worker, client };
    Router::new()
        .route("/", get(page))
        .route(&format!("{PREFIX}/ui"), get(page))
        .route(&format!("{PREFIX}/static/{{*path}}"), get(static_file))
        .route(&format!("{PREFIX}/themes"), get(themes))
        .route(&format!("{PREFIX}/locales"), get(locales))
        .route(&format!("{PREFIX}/locale"), get(locale))
        .fallback(pass_on)
        .with_state(shared)
}

/// Serve on a listener until the process ends.
pub async fn serve(listener: tokio::net::TcpListener, config: Config, worker: Worker) -> std::io::Result<()> {
    axum::serve(listener, router(config, worker)).await
}

/// Serve on a listener the caller bound already (to know its port first), on the runtime the
/// caller is in.
pub async fn serve_std(listener: std::net::TcpListener, config: Config, worker: Worker) -> std::io::Result<()> {
    listener.set_nonblocking(true)?;
    serve(tokio::net::TcpListener::from_std(listener)?, config, worker).await
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

async fn page(State(shared): State<Shared>) -> Response {
    match page::html(&shared.config.code, &format!("{PREFIX}/static")) {
        Some(html) => ([(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-store")], html).into_response(),
        None => (StatusCode::INTERNAL_SERVER_ERROR, [(header::CONTENT_TYPE, "text/html; charset=utf-8")], page::MISSING).into_response(),
    }
}

async fn static_file(State(shared): State<Shared>, axum::extract::Path(path): axum::extract::Path<String>) -> Response {
    match page::file(&shared.config.code, &path) {
        Some((bytes, kind)) => ([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-cache")], bytes).into_response(),
        None => error(StatusCode::NOT_FOUND, "no such file"),
    }
}

async fn themes(State(shared): State<Shared>) -> Response {
    let data = shared.config.data.clone();
    let listed = tokio::task::spawn_blocking(move || themes::found(&data)).await.unwrap_or_default();
    let folder = shared.config.data.join("themes");
    Json(json!({"themes": listed, "folder": folder.to_string_lossy()})).into_response()
}

async fn locales(State(shared): State<Shared>) -> Response {
    let places = shared.locales();
    let folder = places.own();
    let listed = tokio::task::spawn_blocking(move || places.listed()).await.unwrap_or_default();
    Json(json!({"languages": listed, "folder": folder.to_string_lossy()})).into_response()
}

async fn locale(State(shared): State<Shared>, Query(query): Query<std::collections::HashMap<String, String>>) -> Response {
    let code = query.get("code").cloned().unwrap_or_default();
    let places = shared.locales();
    let wanted = code.clone();
    let found = tokio::task::spawn_blocking(move || places.strings_of(&wanted).map(|strings| (strings, places.server_sentences())))
        .await
        .ok()
        .flatten();
    match found {
        Some((strings, sentences)) => {
            let server: Vec<String> = sentences.into_iter().filter(|one| strings.contains_key(one)).collect();
            Json(json!({"code": code, "strings": Value::Object(strings), "server": server})).into_response()
        }
        None => error(StatusCode::NOT_FOUND, "There is no translation of that language."),
    }
}

/// Headers that belong to one connection, not to what is asked: never passed on.
const HOP: [&str; 8] = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

/// Anything else goes to the worker as it is: the method, the address, the headers and the body
/// (a picture sent up streams through), and its answer comes back the same way.
async fn pass_on(State(shared): State<Shared>, request: Request) -> Response {
    let Some(port) = shared.worker.port() else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "The engine is not running.");
    };
    let (mut parts, body) = request.into_parts();
    let path = parts.uri.path_and_query().map(|one| one.as_str()).unwrap_or("/");
    let Ok(uri) = format!("http://127.0.0.1:{port}{path}").parse::<Uri>() else {
        return error(StatusCode::BAD_REQUEST, "That address cannot be passed on.");
    };
    parts.uri = uri;
    for name in HOP {
        parts.headers.remove(name);
    }
    if let Ok(host) = HeaderValue::from_str(&format!("127.0.0.1:{port}")) {
        parts.headers.insert(header::HOST, host);
    }
    match shared.client.request(Request::from_parts(parts, body)).await {
        Ok(answer) => {
            let (mut parts, body) = answer.into_parts();
            for name in HOP {
                parts.headers.remove(name);
            }
            Response::from_parts(parts, Body::new(body))
        }
        Err(_) => error(StatusCode::BAD_GATEWAY, "The engine did not answer."),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    /// A new empty folder for one test.
    pub fn scratch(name: &str) -> PathBuf {
        use std::sync::atomic::AtomicUsize;
        static COUNT: AtomicUsize = AtomicUsize::new(0);
        let folder = std::env::temp_dir().join(format!("nyxd-server-{name}-{}-{}", std::process::id(), COUNT.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    async fn ask(app: Router, method: &str, path: &str, body: &str) -> (StatusCode, String, String) {
        let request = Request::builder().method(method).uri(path).body(Body::from(body.to_string())).unwrap();
        let answer = app.oneshot(request).await.unwrap();
        let status = answer.status();
        let kind = answer.headers().get(header::CONTENT_TYPE).map(|one| one.to_str().unwrap().to_string()).unwrap_or_default();
        let bytes = answer.into_body().collect().await.unwrap().to_bytes();
        (status, kind, String::from_utf8_lossy(&bytes).into_owned())
    }

    fn config(root: &std::path::Path) -> Config {
        let code = root.join("code");
        std::fs::create_dir_all(code.join("ui").join("dist").join("assets")).unwrap();
        std::fs::create_dir_all(code.join("nyxdiffusion").join("locales")).unwrap();
        std::fs::write(code.join("ui").join("dist").join("index.html"), r#"<script type="module" src="./assets/index.js"></script>"#).unwrap();
        std::fs::write(code.join("ui").join("dist").join("assets").join("index.js"), "export {}").unwrap();
        std::fs::write(code.join("nyxdiffusion").join("locales").join("ru.json"),
                       json!({"code": "ru", "name": "Русский", "strings": {"Save": "Сохранить", "There is no such folder.": "Такой папки нет."}}).to_string()).unwrap();
        std::fs::write(code.join("nyxdiffusion").join("locales").join("server.json"), json!(["There is no such folder.", "The look {0} is not here."]).to_string()).unwrap();
        Config { code, data: root.join("data") }
    }

    #[tokio::test]
    async fn the_page_its_files_and_the_translations() {
        let root = scratch("routes");
        let app = router(config(&root), Worker::default());
        let (status, kind, html) = ask(app.clone(), "GET", "/", "").await;
        assert_eq!((status, kind.as_str()), (StatusCode::OK, "text/html; charset=utf-8"));
        assert!(html.contains(r#"src="/nyxdiffusion/static/assets/index.js?v="#), "{html}");
        let (status, kind, script) = ask(app.clone(), "GET", "/nyxdiffusion/static/assets/index.js", "").await;
        assert_eq!((status, kind.as_str(), script.as_str()), (StatusCode::OK, "text/javascript", "export {}"));
        assert_eq!(ask(app.clone(), "GET", "/nyxdiffusion/static/../index.html", "").await.0, StatusCode::NOT_FOUND);
        let (_, _, listed) = ask(app.clone(), "GET", "/nyxdiffusion/locales", "").await;
        let listed: Value = serde_json::from_str(&listed).unwrap();
        assert_eq!(listed["languages"], json!([{"code": "ru", "name": "Русский", "from": "", "count": 2}]));
        let (_, _, ru) = ask(app.clone(), "GET", "/nyxdiffusion/locale?code=ru", "").await;
        let ru: Value = serde_json::from_str(&ru).unwrap();
        assert_eq!(ru, json!({"code": "ru", "strings": {"Save": "Сохранить", "There is no such folder.": "Такой папки нет."}, "server": ["There is no such folder."]}));
        assert_eq!(ask(app.clone(), "GET", "/nyxdiffusion/locale?code=ja", "").await.0, StatusCode::NOT_FOUND);
        let (status, _, themes) = ask(app, "GET", "/nyxdiffusion/themes", "").await;
        assert_eq!((status, serde_json::from_str::<Value>(&themes).unwrap()["themes"].clone()), (StatusCode::OK, json!([])));
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn the_rest_goes_to_the_worker() {
        let root = scratch("proxy");
        let worker = Worker::default();
        let app = router(config(&root), worker.clone());
        assert_eq!(ask(app.clone(), "GET", "/nyxdiffusion/options", "").await.0, StatusCode::SERVICE_UNAVAILABLE);
        // A worker that answers with what it was asked.
        let behind = Router::new().fallback(|request: Request| async move {
            let line = format!("{} {}", request.method(), request.uri());
            let body = request.into_body().collect().await.unwrap().to_bytes();
            (StatusCode::CREATED, [(header::CONTENT_TYPE, "application/json")], format!("{line} {}", String::from_utf8_lossy(&body)))
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        worker.set(listener.local_addr().unwrap().port());
        tokio::spawn(async move { axum::serve(listener, behind).await.unwrap() });
        let (status, kind, said) = ask(app.clone(), "POST", "/nyxdiffusion/sheet?x=1", "{\"a\":1}").await;
        assert_eq!((status, kind.as_str(), said.as_str()), (StatusCode::CREATED, "application/json", "POST /nyxdiffusion/sheet?x=1 {\"a\":1}"));
        worker.clear();
        assert_eq!(ask(app, "GET", "/nyxdiffusion/options", "").await.0, StatusCode::SERVICE_UNAVAILABLE);
        let _ = std::fs::remove_dir_all(root);
    }
}
