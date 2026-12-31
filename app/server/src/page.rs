//! The built page (ui/dist) and its files.

use std::path::Path;

use regex::Regex;

/// What is shown when the page was not built.
pub const MISSING: &str = "<html><body style='font-family:sans-serif;background:#111;color:#ddd;padding:2em'>\
<h3>NyxDiffusion: the page is not built</h3><p>ui/dist/index.html is missing. Reinstall NyxDiffusion, \
or build the page with <code>npm run build</code> in the ui folder.</p></body></html>";

/// The built page, with its relative asset addresses turned into addresses under `base`. A
/// fresh ?v= on each call keeps the browser from showing an old build. None when it is not built.
pub fn html(code: &Path, base: &str) -> Option<String> {
    let page = std::fs::read_to_string(code.join("ui").join("dist").join("index.html")).ok()?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
    let mut made = page;
    for quote in ['"', '\''] {
        let pattern = Regex::new(&format!(r"\b(src|href)={quote}\./([^\x22\x27]+){quote}")).unwrap();
        made = pattern.replace_all(&made, format!("${{1}}={quote}{base}/${{2}}?v={stamp}{quote}").as_str()).into_owned();
    }
    Some(made)
}

/// The media type a file of the page is sent as, by its ending.
pub fn kind_of(path: &Path) -> &'static str {
    let ending = path.extension().and_then(|one| one.to_str()).unwrap_or("").to_ascii_lowercase();
    match ending.as_str() {
        // Windows sometimes has .js as text/plain, and a module then will not load.
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "html" | "htm" => "text/html",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/vnd.microsoft.icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "txt" => "text/plain",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        _ => "application/octet-stream",
    }
}

/// (bytes, media type) of a file of the built page, or None for what is not one of them.
pub fn file(code: &Path, path: &str) -> Option<(Vec<u8>, &'static str)> {
    // Its own parts only: a drive, another computer's folder or ".." is refused before the disk is asked.
    if path.contains(['\\', ':']) || !Path::new(path).components().all(|part| matches!(part, std::path::Component::Normal(_))) {
        return None;
    }
    let dist = code.join("ui").join("dist").canonicalize().ok()?;
    let full = dist.join(path).canonicalize().ok()?;
    if !full.starts_with(&dist) || full == dist || !full.is_file() {
        return None;
    }
    Some((std::fs::read(&full).ok()?, kind_of(&full)))
}
