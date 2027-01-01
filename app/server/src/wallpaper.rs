//! A Wallpaper Engine video wallpaper made from a film: a zip holding one folder with the film,
//! its `project.json` and a looping preview, as Wallpaper Engine's own video wallpapers are laid
//! out. Unpacked into Wallpaper Engine's `projects/myprojects`, it shows among the wallpapers
//! with its title and preview (opened with "Open from file" it would show only the file's name).

use std::io::Write;
use std::path::Path;

use serde_json::{json, Value};

/// The name of the film inside the package.
pub const FILM: &str = "film.mp4";
/// The name of the preview inside the package.
pub const PREVIEW: &str = "preview.gif";
/// The longest side of the preview, in pixels, and the most seconds of the film it shows.
const PREVIEW_SIDE: u32 = 320;
const PREVIEW_SECONDS: u32 = 4;

/// The wallpaper's title: the first words of the prompt the film was made from, cut at a word
/// before 60 characters, or a plain name when there is none.
pub fn title(params: &serde_json::Map<String, Value>) -> String {
    static LORA: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let lora = LORA.get_or_init(|| regex::Regex::new(r"(?i)<(?:lora|lyco):[^>]*>").unwrap());
    let prompt = lora.replace_all(params.get("prompt").and_then(Value::as_str).unwrap_or(""), ",");
    let words = prompt.split(|c: char| c.is_whitespace() || c == ',').filter(|word| !word.is_empty());
    let mut title = String::new();
    for word in words {
        if title.chars().count() + word.chars().count() + 1 > 60 {
            break;
        }
        if !title.is_empty() {
            title.push(' ');
        }
        title.push_str(word);
    }
    if title.is_empty() {
        "NyxDiffusion film".into()
    } else {
        title
    }
}

/// The `project.json` of a video wallpaper, with the keys Wallpaper Engine's own have.
pub fn project(title: &str) -> Value {
    json!({
        "description": "Made with NyxDiffusion.",
        "file": FILM,
        "preview": PREVIEW,
        "tags": [],
        "title": title,
        "type": "video",
        "version": 0,
    })
}

/// The arguments that make the preview: the first seconds of the film, small, at 12 frames a
/// second, in a palette worked out from the film itself.
pub fn preview_arguments(film: &Path, out: &Path) -> Vec<String> {
    crate::film::gif_arguments(film, out, PREVIEW_SIDE, 12, Some(PREVIEW_SECONDS), false)
}

/// The package of `film` as zip bytes: one folder, `folder`, with the film as it is, its project
/// file and its preview. `guessed`: its colours are BT.709 without its saying so.
pub fn package(ffmpeg: &Path, film: &Path, guessed: bool, title: &str, folder: &str, scratch: &Path) -> Result<Vec<u8>, String> {
    let failed = |_| "The wallpaper could not be made.".to_string();
    let preview = scratch.join(format!("nyxd-wallpaper-{}.gif", crate::library::token()));
    let gif = match crate::film::gif(ffmpeg, film, &preview, PREVIEW_SIDE, 12, Some(PREVIEW_SECONDS), guessed) {
        Ok(()) => std::fs::read(&preview).map_err(failed),
        Err(why) if why == crate::film::STALLED => Err(why),
        Err(_) => Err("The wallpaper's preview could not be made.".to_string()),
    };
    let _ = std::fs::remove_file(&preview);
    let gif = gif?;
    let movie = std::fs::read(film).map_err(failed)?;
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let text = serde_json::to_vec_pretty(&project(title)).map_err(|error| error.to_string())?;
    for (name, data) in [("project.json", &text), (FILM, &movie), (PREVIEW, &gif)] {
        zip.start_file(format!("{folder}/{name}"), stored).map_err(|error| error.to_string())?;
        zip.write_all(data).map_err(|error| error.to_string())?;
    }
    Ok(zip.finish().map_err(|error| error.to_string())?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(prompt: &str) -> serde_json::Map<String, Value> {
        json!({"prompt": prompt}).as_object().unwrap().clone()
    }

    #[test]
    fn the_title_is_the_first_words_of_the_prompt() {
        assert_eq!(title(&params("a lighthouse, sunset,  calm sea")), "a lighthouse sunset calm sea");
        let long = title(&params(&"lighthouse ".repeat(20)));
        assert!(long.chars().count() <= 60 && long.ends_with("lighthouse"), "{long}");
        assert_eq!(long.split(' ').count(), 5);
        assert_eq!(title(&params("  ,, ")), "NyxDiffusion film");
        assert_eq!(title(&params("<lora:Soft Look:0.8>, a lighthouse<LORA:x>")), "a lighthouse", "[VIDEO-086] its LoRAs are no words of a title");
        assert_eq!(title(&serde_json::Map::new()), "NyxDiffusion film");
        // A single word longer than the limit leaves the plain name, not a cut word.
        assert_eq!(title(&params(&"x".repeat(80))), "NyxDiffusion film");
        // Exactly 60 characters are kept whole.
        let sixty = format!("{} abcde", ["abcdefghij"; 5].join(" "));
        assert_eq!(sixty.chars().count(), 60);
        assert_eq!(title(&params(&format!("{sixty} more"))), sixty);
        // Characters, not bytes, count.
        assert_eq!(title(&params(&"маяк ".repeat(20))).chars().count(), 59);
    }

    #[test]
    fn the_project_is_a_video_wallpaper() {
        let project = project("Lighthouse");
        assert_eq!(project["type"], "video");
        assert_eq!(project["file"], FILM);
        assert_eq!(project["preview"], PREVIEW);
        assert_eq!(project["title"], "Lighthouse");
    }

    #[test]
    fn the_preview_is_short_small_and_loops() {
        let arguments = preview_arguments(Path::new("in.mp4"), Path::new("out.gif"));
        let at = |key: &str| arguments[arguments.iter().position(|one| one == key).unwrap() + 1].clone();
        assert_eq!(at("-t"), "4");
        assert_eq!(at("-i"), "in.mp4");
        assert_eq!(at("-loop"), "0");
        assert!(at("-vf").contains("if(gte(iw,ih),min(320,iw),-2)") && at("-vf").contains("palettegen"));
        assert_eq!(arguments.last().unwrap(), "out.gif");
        // -t before -i: it cuts what is read, not only what is written.
        assert!(arguments.iter().position(|one| one == "-t") < arguments.iter().position(|one| one == "-i"));
    }
}
