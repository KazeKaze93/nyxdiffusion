//! What the server knows of the engine's host: its lists (models, samplers, schedulers, VAEs,
//! LoRAs, upscalers, detectors), what it can do, the ways it follows a reference picture with
//! each model, and the add-ons' sampling options. The engine gives them (`GET /host/facts`,
//! Works.host_facts) with "rev", a hash of all of it; the server keeps the last ones and asks
//! again only when they are older than FRESH, sending the rev it has, so that facts that did not
//! change come back as {"same": true}.
//!
//! These are what a request is checked against (Works.clean); the server answers
//! `GET /host/facts` with them too.

use std::time::{Duration, Instant};

use http_body_util::BodyExt;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use serde_json::Value;
use tokio::sync::Mutex;

/// How long the facts are taken as they are before the engine is asked again.
pub const FRESH: Duration = Duration::from_secs(2);

/// Why there are no facts to give.
#[derive(Debug, Clone, PartialEq)]
pub enum NoFacts {
    /// No engine runs.
    NoEngine,
    /// The engine did not answer, or not with facts.
    Unanswered,
}

struct Kept {
    rev: String,
    facts: Value,
    at: Instant,
}

pub struct HostFacts {
    kept: Mutex<Option<Kept>>,
    fresh: Duration,
}

impl Default for HostFacts {
    fn default() -> HostFacts {
        HostFacts::fresh_for(FRESH)
    }
}

impl HostFacts {
    /// Facts taken as they are for `fresh` (FRESH but in tests).
    pub fn fresh_for(fresh: Duration) -> HostFacts {
        HostFacts { kept: Mutex::new(None), fresh }
    }

    /// Forget the facts: the next question asks the engine (a new engine started).
    pub async fn forget(&self) {
        *self.kept.lock().await = None;
    }

    /// Ask the engine at the next get, however young the facts are; they stay for when it does not answer.
    pub async fn outdated(&self) {
        if let Some(kept) = self.kept.lock().await.as_mut() {
            kept.at = Instant::now().checked_sub(self.fresh).unwrap_or(kept.at);
        }
    }

    /// The host's facts: those kept while fresh, else the engine's. Facts kept from before are
    /// given when the engine does not answer now; with none kept, why there are none.
    pub async fn get(&self, client: &Client<HttpConnector, axum::body::Body>, port: Option<u16>, key: &str) -> Result<Value, NoFacts> {
        // One question to the engine at a time: those who wait get its answer.
        let mut kept = self.kept.lock().await;
        if let Some(found) = kept.as_ref().filter(|found| found.at.elapsed() < self.fresh) {
            return Ok(found.facts.clone());
        }
        let Some(port) = port else {
            return kept.as_ref().map(|found| found.facts.clone()).ok_or(NoFacts::NoEngine);
        };
        let rev = kept.as_ref().map(|found| found.rev.clone()).unwrap_or_default();
        match ask(client, port, key, &rev).await {
            Some(answer) if answer.get("same") == Some(&Value::Bool(true)) && kept.is_some() => {
                let found = kept.as_mut().expect("kept is there");
                found.at = Instant::now();
                Ok(found.facts.clone())
            }
            Some(answer) if answer.get("rev").and_then(Value::as_str).is_some_and(|rev| !rev.is_empty()) && answer.get("same").is_none() => {
                let rev = answer["rev"].as_str().unwrap_or_default().to_string();
                *kept = Some(Kept { rev, facts: answer.clone(), at: Instant::now() });
                Ok(answer)
            }
            _ => kept.as_ref().map(|found| found.facts.clone()).ok_or(NoFacts::Unanswered),
        }
    }
}

/// The engine's facts, or {"rev", "same": true}; None when it does not answer with JSON.
async fn ask(client: &Client<HttpConnector, axum::body::Body>, port: u16, key: &str, rev: &str) -> Option<Value> {
    let rev: String = rev.chars().filter(char::is_ascii_hexdigit).collect();
    let mut request = axum::http::Request::get(format!("http://127.0.0.1:{port}{}/host/facts?rev={rev}", crate::PREFIX))
        .header(axum::http::header::HOST, format!("127.0.0.1:{port}"));
    if !key.is_empty() {
        request = request.header(crate::WORKER_KEY, key);
    }
    let request = request.body(axum::body::Body::empty()).ok()?;
    let answer = tokio::time::timeout(Duration::from_secs(30), client.request(request)).await.ok()?.ok()?;
    if !answer.status().is_success() {
        return None;
    }
    let bytes = answer.into_body().collect().await.ok()?.to_bytes();
    match serde_json::from_slice::<Value>(&bytes).ok()? {
        found @ Value::Object(_) => Some(found),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::Request;
    use axum::Router;
    use serde_json::json;
    use std::sync::Arc;

    /// What the fake engine answers: its facts, "same", an error, or no JSON.
    #[derive(Clone, Copy, PartialEq)]
    enum Mode {
        Facts,
        Broken,
        NotJson,
    }

    struct Engine {
        mode: std::sync::Mutex<Mode>,
        rev: std::sync::Mutex<String>,
        asked: std::sync::Mutex<Vec<String>>,
    }

    async fn engine(state: Arc<Engine>) -> u16 {
        let behind = Router::new().fallback(move |request: Request| {
            let state = state.clone();
            async move {
                let key = request.headers().get(crate::WORKER_KEY).map(|one| one.to_str().unwrap().to_string()).unwrap_or_default();
                state.asked.lock().unwrap().push(format!("{key} {}", request.uri()));
                let rev = state.rev.lock().unwrap().clone();
                let mode = *state.mode.lock().unwrap();
                let wanted = request.uri().query().unwrap_or("").strip_prefix("rev=").unwrap_or("").to_string();
                match mode {
                    Mode::Broken => (axum::http::StatusCode::INTERNAL_SERVER_ERROR, "{}".to_string()),
                    Mode::NotJson => (axum::http::StatusCode::OK, "[1]".to_string()),
                    Mode::Facts if wanted == rev => (axum::http::StatusCode::OK, json!({"rev": rev, "same": true}).to_string()),
                    Mode::Facts => (axum::http::StatusCode::OK, json!({"rev": rev, "models": [format!("model-{rev}")]}).to_string()),
                }
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, behind).await.unwrap() });
        port
    }

    #[tokio::test]
    async fn facts_are_kept_while_fresh_and_asked_again_by_their_rev() {
        let client = Client::builder(hyper_util::rt::TokioExecutor::new()).build_http();
        let state = Arc::new(Engine { mode: std::sync::Mutex::new(Mode::Facts), rev: std::sync::Mutex::new("a1".into()), asked: Default::default() });
        let port = engine(state.clone()).await;
        let facts = HostFacts::fresh_for(Duration::from_millis(150));
        // No engine and nothing kept: none.
        assert_eq!(facts.get(&client, None, "k").await, Err(NoFacts::NoEngine));
        // Broken answers with nothing kept: none either.
        *state.mode.lock().unwrap() = Mode::Broken;
        assert_eq!(facts.get(&client, Some(port), "k").await, Err(NoFacts::Unanswered));
        *state.mode.lock().unwrap() = Mode::NotJson;
        assert_eq!(facts.get(&client, Some(port), "k").await, Err(NoFacts::Unanswered));
        *state.mode.lock().unwrap() = Mode::Facts;
        let first = facts.get(&client, Some(port), "k").await.unwrap();
        assert_eq!(first["models"], json!(["model-a1"]));
        // Fresh: the engine is not asked again, even by many at once.
        let again = futures_join(&facts, &client, port).await;
        assert!(again.iter().all(|one| one == &first));
        assert_eq!(state.asked.lock().unwrap().len(), 3);
        // Stale: asked with the rev kept; the same facts come back as "same".
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(facts.get(&client, Some(port), "k").await.unwrap(), first);
        assert_eq!(state.asked.lock().unwrap().last().unwrap(), "k /nyxdiffusion/host/facts?rev=a1");
        // Changed: the new ones.
        *state.rev.lock().unwrap() = "b2".into();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(facts.get(&client, Some(port), "k").await.unwrap()["models"], json!(["model-b2"]));
        // The engine broken or gone: the facts kept are given.
        *state.mode.lock().unwrap() = Mode::Broken;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(facts.get(&client, Some(port), "k").await.unwrap()["models"], json!(["model-b2"]));
        assert_eq!(facts.get(&client, None, "k").await.unwrap()["models"], json!(["model-b2"]));
        // Forgotten (a new engine): asked afresh, without a rev.
        *state.mode.lock().unwrap() = Mode::Facts;
        facts.forget().await;
        assert_eq!(facts.get(&client, Some(port), "").await.unwrap()["rev"], json!("b2"));
        assert_eq!(state.asked.lock().unwrap().last().unwrap(), " /nyxdiffusion/host/facts?rev=");
    }

    async fn futures_join(facts: &HostFacts, client: &Client<HttpConnector, axum::body::Body>, port: u16) -> Vec<Value> {
        let (a, b, c) = tokio::join!(facts.get(client, Some(port), "k"), facts.get(client, Some(port), "k"), facts.get(client, Some(port), "k"));
        vec![a.unwrap(), b.unwrap(), c.unwrap()]
    }
}
