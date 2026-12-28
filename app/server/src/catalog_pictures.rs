//! The pictures the page shows from the sites of the Catalog: Civitai's, Hugging Face's and Poly
//! Haven's. GET /outside?url=.
//!
//! - The window goes to the web by itself, and of a proxy it knows only that of the system: one
//!   set by hand, `No proxy` or one of the environment variables would not hold for its pictures.
//!   Then they go by way of this server (proxy.rs).
//! - Where the window's own way is the same, it is sent to the site itself (302): many at once,
//!   none of them through here.
//! - Only those sites, over https, also where they lead on; up to MOST; only what is a picture or a
//!   clip by its first bytes. A picture elsewhere (a card of Hugging Face may name one) is not
//!   asked for in the window's place.

use std::time::Duration;

use axum::http::Uri;
use serde_json::{json, Value};

use crate::civitai::{Site, Trouble};
use crate::{openverse, proxy};

const MOST: usize = 32 * 1024 * 1024;
/// Short: the page has few connections to this server, and pictures that hang would hold them.
const WAIT: Duration = Duration::from_secs(15);
const SITES: [&str; 4] = ["civitai.com", "huggingface.co", "hf.co", "polyhaven.com"];
const NOT_ONE: &str = "Not a picture of the Catalog's sites.";

#[derive(Debug)]
pub enum Picture {
    /// The window asks for it itself, at this address.
    There(String),
    Here(Vec<u8>, &'static str),
}

/// One of the Catalog's sites, or a place of theirs: https, its usual port, nobody's name in it.
fn of_the_catalog(uri: &Uri) -> bool {
    uri.scheme_str() == Some("https")
        && uri.port_u16().is_none_or(|port| port == 443)
        && uri.authority().is_some_and(|one| !one.as_str().contains('@'))
        && uri.host().is_some_and(|host| {
            let host = host.to_ascii_lowercase();
            SITES.iter().any(|site| host.strip_suffix(site).is_some_and(|before| before.is_empty() || before.ends_with('.')))
        })
}

/// What the first bytes say it is: only what a tile shows is passed on.
fn kind_of(data: &[u8]) -> Option<&'static str> {
    match data {
        [_, _, _, _, b'f', b't', b'y', b'p', b'a', b'v', b'i', b'f' | b's', ..] => Some("image/avif"),
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => Some("video/mp4"),
        [0x1A, 0x45, 0xDF, 0xA3, ..] => Some("video/webm"),
        _ => openverse::kind_of(data),
    }
}

pub async fn answer(url: &str) -> Result<Picture, (u16, Value)> {
    let wrong = || (400, json!({"error": NOT_ONE}));
    let uri: Uri = url.parse().map_err(|_| wrong())?;
    if uri.scheme_str() != Some("https") || uri.host().is_none() {
        return Err(wrong());
    }
    if proxy::window_goes_the_same_way() {
        return Ok(Picture::There(uri.to_string()));
    }
    if !of_the_catalog(&uri) {
        return Err(wrong());
    }
    let site = Site { leads: Some(of_the_catalog), ..Site::web("The picture's site") };
    let data = openverse::fetch(uri.to_string(), &site, MOST, WAIT).await.map_err(Trouble::answer)?;
    kind_of(&data).map(|kind| Picture::Here(data, kind)).ok_or((502, json!({"error": NOT_ONE})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn net_011_only_the_sites_of_the_catalog_and_only_pictures() {
        for good in ["https://image.civitai.com/a/b/width=320/1.jpeg", "https://huggingface.co/a/b/resolve/main/x.png", "https://cdn-lfs-us-1.hf.co/x?sign=1",
                     "https://cas-bridge.xethub.hf.co/x", "https://CDN.polyhaven.com/asset_img/thumbs/a.png?width=256", "https://civitai.com:443/x"] {
            assert!(of_the_catalog(&good.parse().unwrap()), "{good}");
        }
        for bad in ["http://image.civitai.com/x", "https://image.civitai.com.evil.org/x", "https://evilcivitai.com/x", "https://image.civitai.com@evil.org/x",
                    "https://me:a@image.civitai.com/x", "https://image.civitai.com:8443/x", "https://127.0.0.1/x", "https://192.168.0.1/x", "https://[::1]/x", "https://localhost/x", "/x"] {
            assert!(!of_the_catalog(&bad.parse().unwrap()), "{bad}");
        }
        assert_eq!(kind_of(b"\0\0\0\x20ftypisom...."), Some("video/mp4"));
        assert_eq!(kind_of(b"\0\0\0\x20ftypavif...."), Some("image/avif"));
        assert_eq!(kind_of(b"\x1A\x45\xDF\xA3...."), Some("video/webm"));
        assert_eq!((kind_of(b"\xFF\xD8\xFF\xE0"), kind_of(b"<html>"), kind_of(b"<svg onload=1>"), kind_of(b"")), (Some("image/jpeg"), None, None, None));
    }
}
