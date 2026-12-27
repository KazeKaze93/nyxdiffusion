//! Danbooru's tags for the suggestions while typing: the most used tags and the
//! active aliases that lead to them, written as a tagcomplete list (name, category, count,
//! "aliases") into the data folder's tags folder as danbooru.csv, which tags.rs reads with the
//! rest. One refresh at a time, in the background: POST /tags/refresh starts it, GET
//! /tags/refresh follows it, POST /tags/refresh/cancel stops it.
//!
//! - Danbooru asks for a User-Agent of its own and about one request a second: one page of 1000
//!   a second. A page that fails is asked again after 2, 5 and 10 pauses.
//! - The site gives 1000 pages at most: tags by count, page 1 on; aliases by id going down
//!   (page=b<id>) until a page comes short. Only aliases of a tag in the list are kept.
//! - Written through danbooru.csv.part and renamed over the old list only when everything came;
//!   a refresh that fails or is cancelled leaves the old list as it was.
//! - For tests: the address (NYXD_DANBOORU) and the pause in ms (NYXD_DANBOORU_PAUSE).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use http_body_util::BodyExt;
use serde_json::{json, Map, Value};

use crate::civitai::{self, unreachable_at, Done, Site, Trouble};

pub const API: &str = "https://danbooru.donmai.us";
pub const API_ENV: &str = "NYXD_DANBOORU";
const PAUSE_ENV: &str = "NYXD_DANBOORU_PAUSE";
const NAME: &str = "Danbooru";
const AGENT: &str = "NyxDiffusion (+https://github.com/KazeKaze93/nyxdiffusion)";
pub const FILE: &str = "danbooru.csv";
/// Tags or aliases on a page, the most Danbooru gives.
const PAGE: usize = 1000;
/// Tags asked for when the page says no number; also the most.
pub const MOST: usize = 100_000;
pub const LEAST: usize = 1_000;
/// Alias pages at most: a site that never ends a list does not hold the refresh forever.
const MOST_ALIAS_PAGES: usize = 1000;
/// Tries after a page fails, in pauses.
const AGAIN: [u64; 3] = [2, 5, 10];
const UNREADABLE: &str = "Danbooru's answer could not be read.";
const NUMBER: &str = "How many tags? A number from 1000 to 100000.";
const BUSY: &str = "The tags are being refreshed already.";
const NONE_CAME: &str = "Danbooru gave no tags.";
const UNWRITTEN: &str = "The tag list could not be written: {}.";

fn base() -> String {
    std::env::var(API_ENV).ok().filter(|one| !one.is_empty()).unwrap_or_else(|| API.into()).trim_end_matches('/').to_string()
}

fn pause() -> Duration {
    Duration::from_millis(std::env::var(PAUSE_ENV).ok().and_then(|one| one.parse().ok()).unwrap_or(1000))
}

fn site() -> Site {
    let base = base();
    let host = base.split("://").nth(1).unwrap_or("").split('/').next().unwrap_or("").to_string();
    Site { name: NAME.into(), host, key: String::new(), json: true, agent: AGENT, locked: format!("{NAME} refused."), locked_403: true, gzip: false, leads: None }
}

/// Where the refresh stands, as GET /tags/refresh gives it.
#[derive(Clone, Debug, Default)]
struct State {
    /// "idle", "running", "done", "failed" or "cancelled".
    state: &'static str,
    /// While running: "tags", "aliases" or "writing".
    phase: &'static str,
    pages: usize,
    of: usize,
    tags: usize,
    aliases: usize,
    error: String,
    stop: bool,
}

#[derive(Default)]
pub struct Refresh {
    state: Mutex<State>,
}

enum Ended {
    Stopped,
    Failed(String),
}

impl From<Trouble> for Ended {
    fn from(trouble: Trouble) -> Ended {
        Ended::Failed(trouble.answer().1["error"].as_str().unwrap_or(UNREADABLE).to_string())
    }
}

/// A field as tagcomplete's lists and Python's csv module have it: quoted when it must be.
fn field(text: &str, always: bool) -> String {
    if always || text.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_string()
    }
}

/// The list as written: one line a tag, the most used first, its aliases quoted.
pub fn written(tags: &[(String, i64, i64)], aliases: &HashMap<String, Vec<String>>) -> String {
    let mut out = String::with_capacity(tags.len() * 40);
    for (name, category, count) in tags {
        let joined = aliases.get(name).map(|names| names.join(",")).unwrap_or_default();
        out.push_str(&format!("{},{category},{count},{}\n", field(name, false), field(&joined, true)));
    }
    out
}

/// A name Danbooru may give that a list can hold: not empty, one line, no stray spaces.
fn name_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 200 && !name.contains(['\n', '\r', '\t']) && name.trim() == name
}

impl Refresh {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn stopped(&self) -> bool {
        self.state().stop
    }

    /// GET /tags/refresh: where it stands, and when the list on disk was written.
    pub fn answer(&self, data: &Path) -> Value {
        let state = self.state().clone();
        let path = data.join("tags").join(FILE);
        let updated = std::fs::metadata(&path).and_then(|about| about.modified()).ok()
            .and_then(|when| when.duration_since(SystemTime::UNIX_EPOCH).ok()).map(|since| since.as_secs());
        json!({
            "state": if state.state.is_empty() { "idle" } else { state.state },
            "phase": state.phase, "pages": state.pages, "of": state.of, "tags": state.tags, "aliases": state.aliases,
            "error": state.error, "updated": updated, "file": path.to_string_lossy(),
        })
    }

    /// POST /tags/refresh/cancel.
    pub fn cancel(&self) -> bool {
        let mut state = self.state();
        if state.state == "running" && !state.stop {
            state.stop = true;
            return true;
        }
        false
    }

    /// POST /tags/refresh: {"most": n} (1000 to 100000, the most when not given).
    pub fn start(self: &Arc<Self>, data: &Path, body: &Map<String, Value>) -> (u16, Value) {
        let most = match body.get("most") {
            None | Some(Value::Null) => MOST,
            Some(Value::Number(number)) => match number.as_u64() {
                Some(most) if (LEAST as u64..=MOST as u64).contains(&most) => most as usize,
                _ => return (400, json!({"error": NUMBER})),
            },
            Some(_) => return (400, json!({"error": NUMBER})),
        };
        {
            let mut state = self.state();
            if state.state == "running" {
                return (400, json!({"error": BUSY}));
            }
            *state = State { state: "running", phase: "tags", of: most.div_ceil(PAGE), ..State::default() };
        }
        let refresh = Arc::clone(self);
        let folder = data.to_path_buf();
        tokio::spawn(async move {
            let ended = refresh.work(&folder, most).await;
            let mut state = refresh.state();
            state.phase = "";
            match ended {
                Ok(()) => state.state = "done",
                Err(Ended::Stopped) => state.state = "cancelled",
                Err(Ended::Failed(why)) => {
                    state.state = "failed";
                    state.error = why;
                }
            }
        });
        (200, self.answer(data))
    }

    /// A pause, cut short by a cancel.
    async fn wait(&self, length: Duration) -> Result<(), Ended> {
        let until = tokio::time::Instant::now() + length;
        while tokio::time::Instant::now() < until {
            if self.stopped() {
                return Err(Ended::Stopped);
            }
            tokio::time::sleep(Duration::from_millis(50).min(until - tokio::time::Instant::now())).await;
        }
        Ok(())
    }

    /// One page: a JSON list, asked again after a pause where it fails.
    async fn page(&self, url: &str, site: &Site) -> Result<Vec<Value>, Ended> {
        let mut tries = AGAIN.iter();
        loop {
            if self.stopped() {
                return Err(Ended::Stopped);
            }
            match fetch(url, site).await {
                Ok(list) => return Ok(list),
                Err(trouble) => match tries.next() {
                    Some(pauses) => self.wait(pause() * *pauses as u32).await?,
                    None => return Err(trouble.into()),
                },
            }
        }
    }

    async fn work(&self, data: &Path, most: usize) -> Result<(), Ended> {
        let site = site();
        let base = base();
        let mut tags: Vec<(String, i64, i64)> = Vec::new();
        let mut names: HashSet<String> = HashSet::new();
        for page in 1..=most.div_ceil(PAGE) {
            let url = format!("{base}/tags.json?search%5Border%5D=count&search%5Bhide_empty%5D=yes&limit={PAGE}&page={page}&only=name,post_count,category");
            let list = self.page(&url, &site).await?;
            for one in &list {
                let (Some(name), Some(category), Some(count)) = (one["name"].as_str(), one["category"].as_i64(), one["post_count"].as_i64()) else { continue };
                if tags.len() < most && name_ok(name) && names.insert(name.to_string()) {
                    tags.push((name.to_string(), category, count));
                }
            }
            {
                let mut state = self.state();
                state.pages = page;
                state.tags = tags.len();
            }
            if list.len() < PAGE || tags.len() >= most {
                break;
            }
            self.wait(pause()).await?;
        }
        if tags.is_empty() {
            return Err(Ended::Failed(NONE_CAME.into()));
        }

        {
            let mut state = self.state();
            state.phase = "aliases";
            state.pages = 0;
            state.of = 0;
        }
        let mut aliases: HashMap<String, Vec<String>> = HashMap::new();
        let mut kept = 0;
        let mut below: Option<i64> = None;
        for page in 1..=MOST_ALIAS_PAGES {
            self.wait(pause()).await?;
            let at = below.map(|id| format!("b{id}")).unwrap_or_else(|| "1".into());
            let url = format!("{base}/tag_aliases.json?search%5Bstatus%5D=active&limit={PAGE}&page={at}&only=id,antecedent_name,consequent_name");
            let list = self.page(&url, &site).await?;
            let mut lowest = below;
            for one in &list {
                if let Some(id) = one["id"].as_i64() {
                    lowest = Some(lowest.map_or(id, |was| was.min(id)));
                }
                let (Some(from), Some(to)) = (one["antecedent_name"].as_str(), one["consequent_name"].as_str()) else { continue };
                if name_ok(from) && !from.contains(',') && names.contains(to) {
                    let list = aliases.entry(to.to_string()).or_default();
                    if !list.iter().any(|was| was == from) {
                        list.push(from.to_string());
                        kept += 1;
                    }
                }
            }
            {
                let mut state = self.state();
                state.pages = page;
                state.aliases = kept;
            }
            // A page that comes short, or one that does not go lower, is the last.
            if list.len() < PAGE || lowest == below {
                break;
            }
            below = lowest;
        }

        self.state().phase = "writing";
        let text = written(&tags, &aliases);
        let folder = data.join("tags");
        let path = folder.join(FILE);
        let part = folder.join(format!("{FILE}.part"));
        let unwritten = |error: std::io::Error| Ended::Failed(UNWRITTEN.replace("{}", &error.to_string()));
        if self.stopped() {
            return Err(Ended::Stopped);
        }
        tokio::task::spawn_blocking(move || {
            std::fs::create_dir_all(&folder)?;
            std::fs::write(&part, text.as_bytes())?;
            std::fs::rename(&part, &path).inspect_err(|_| {
                let _ = std::fs::remove_file(&part);
            })
        })
        .await
        .map_err(|error| Ended::Failed(UNWRITTEN.replace("{}", &error.to_string())))?
        .map_err(unwritten)
    }
}

async fn fetch(url: &str, site: &Site) -> Done<Vec<Value>> {
    let answer = civitai::open_at(url.to_string(), None, site, civitai::TIMEOUT, 0).await?;
    let data = tokio::time::timeout(civitai::TIMEOUT, answer.into_body().collect())
        .await
        .map_err(|_| unreachable_at(NAME, "timed out"))?
        .map_err(|error| unreachable_at(NAME, error))?;
    match serde_json::from_slice(&data.to_bytes()) {
        Ok(Value::Array(list)) => Ok(list),
        _ => Err(Trouble::Remote(UNREADABLE.into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_is_written_as_tagcomplete_writes_it() {
        let tags = vec![("1girl".to_string(), 0, 9), ("a,b".to_string(), 4, 3), ("say_\"hi\"".to_string(), 5, 1), ("lone".to_string(), 1, 0)];
        let mut aliases = HashMap::new();
        aliases.insert("1girl".to_string(), vec!["girl".to_string(), "1_girl".to_string()]);
        aliases.insert("say_\"hi\"".to_string(), vec!["\"hi\"".to_string()]);
        assert_eq!(written(&tags, &aliases), "1girl,0,9,\"girl,1_girl\"\n\"a,b\",4,3,\"\"\n\"say_\"\"hi\"\"\",5,1,\"\"\"hi\"\"\"\nlone,1,0,\"\"\n");
    }

    #[test]
    fn names_a_list_can_hold() {
        for good in ["1girl", "hatsune_miku", ":d", "a,b", "^_^"] {
            assert!(name_ok(good), "{good}");
        }
        for bad in ["", " lead", "trail ", "two\nlines", "tab\there", &"x".repeat(201)] {
            assert!(!name_ok(bad), "{bad:?}");
        }
    }
}
