//! The window is an app, not a browser (remark 1): it never walks back to the start page it left.
//! The shell moves the main window between its own start page and the engine's page with
//! `navigate`, and each move is a step of the webview's history; Back (the mouse's side button,
//! Alt+Left) would then show the old start page, with nothing driving it any more. no_history.js
//! stops those keys and buttons in the page; this refuses, as a last guard, any move from the
//! engine's page to the start page that the shell itself did not ask for.

use std::sync::Mutex;

use tauri::Url;

/// Set by the shell right before it sends the window to its own page; taken by the next move.
static ASKED: Mutex<bool> = Mutex::new(false);

/// The shell is about to send the window to its own page.
pub fn ask() {
    *ASKED.lock().unwrap() = true;
}

/// Whether an address is the engine's page (the app's server on this machine).
pub fn engine_page(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && url.host_str() == Some("127.0.0.1")
}

/// Whether the window may go from `from` to `to`: everything but a move from the engine's page
/// to anything else that the shell did not ask for (`asked`, which the move takes).
pub fn allowed(from: Option<&Url>, to: &Url, asked: bool) -> bool {
    match from {
        Some(from) if engine_page(from) && !engine_page(to) => asked,
        _ => true,
    }
}

/// The navigation hook: decides with the window's current address and takes the shell's ask.
pub fn decide(from: Option<&Url>, to: &Url) -> bool {
    let mut asked = ASKED.lock().unwrap();
    let ok = allowed(from, to, *asked);
    if from.is_some_and(engine_page) && !engine_page(to) {
        *asked = false;
    }
    ok
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn back_from_the_engine_page_to_the_start_page_is_refused_unless_asked() {
        let engine = url("http://127.0.0.1:8190/");
        let splash = url("http://tauri.localhost/index.html#start");
        assert!(!allowed(Some(&engine), &splash, false));
        assert!(allowed(Some(&engine), &splash, true));
        // The start page to the engine's page, the engine's page to itself, the first load.
        assert!(allowed(Some(&splash), &engine, false));
        assert!(allowed(Some(&engine), &url("http://127.0.0.1:8190/?x=1"), false));
        assert!(allowed(None, &splash, false));
        assert!(!allowed(Some(&engine), &url("tauri://localhost/index.html"), false));
        assert!(!engine_page(&url("http://localhost:8190/")));
    }

    #[test]
    fn an_ask_is_taken_by_one_move() {
        let engine = url("http://127.0.0.1:8190/");
        let splash = url("http://tauri.localhost/index.html");
        ask();
        assert!(decide(Some(&engine), &engine));
        assert!(decide(Some(&engine), &splash));
        assert!(!decide(Some(&engine), &splash));
    }
}
