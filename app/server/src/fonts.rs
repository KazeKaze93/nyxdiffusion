//! The fonts Letter draws with, by the names its list gives them (the vendored lettering
//! tool's fonts.list_fonts, with the add-ons' fonts as web.hook_addon_fonts adds them): the
//! server answers GET /letter/font with a font's file, so it must name each file as the engine
//! does. A name is the font's family and style as FreeType reads them for Pillow's getname().

use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The endings of font files (`EXTENSIONS`).
const EXTENSIONS: [&str; 3] = [".ttf", ".otf", ".ttc"];

/// Display name -> file name in the system font folder (`SYSTEM_FONTS`).
const SYSTEM_FONTS: [(&str, &str); 21] = [
    ("Comic Sans MS Bold", "comicbd.ttf"),
    ("Comic Sans MS", "comic.ttf"),
    ("Ink Free", "Inkfree.ttf"),
    ("Segoe Print Bold", "segoeprb.ttf"),
    ("Segoe Print", "segoepr.ttf"),
    ("Segoe Script Bold", "segoescb.ttf"),
    ("MV Boli", "mvboli.ttf"),
    ("Impact", "impact.ttf"),
    ("Arial Black", "ariblk.ttf"),
    // With many scripts (`MANY_LETTERS` of letter_fonts.py): a whole path stands for itself.
    ("Microsoft YaHei Bold", "msyhbd.ttc"),
    ("Microsoft YaHei", "msyh.ttc"),
    ("Yu Gothic Bold", "YuGothB.ttc"),
    ("Malgun Gothic Bold", "malgunbd.ttf"),
    ("Segoe UI Symbol", "seguisym.ttf"),
    ("Noto Sans CJK Bold", "opentype/noto/NotoSansCJK-Bold.ttc"),
    ("Noto Sans CJK Bold", "noto-cjk/NotoSansCJK-Bold.ttc"),
    ("Noto Sans CJK Bold", "google-noto-sans-cjk-fonts/NotoSansCJK-Bold.ttc"),
    ("WenQuanYi Zen Hei", "truetype/wqy/wqy-zenhei.ttc"),
    ("PingFang", "/System/Library/Fonts/PingFang.ttc"),
    ("Hiragino Sans GB", "/System/Library/Fonts/Hiragino Sans GB.ttc"),
    ("Arial Unicode MS", "Arial Unicode.ttf"),
];

/// The name ids FreeType reads a face's family and style from.
const FONT_FAMILY: u16 = 1;
const FONT_SUBFAMILY: u16 = 2;
const TYPOGRAPHIC_FAMILY: u16 = 16;
const TYPOGRAPHIC_SUBFAMILY: u16 = 17;
const WWS_FAMILY: u16 = 21;
const WWS_SUBFAMILY: u16 = 22;

/// One name of a face as FreeType's tt_face_get_name picks and converts it: a Windows name in
/// English first (or the only Windows one), then a Macintosh one in English or Roman, then a
/// Unicode one; every character outside printable ASCII becomes "?". None when the face has
/// no such name.
fn name_of(face: &ttf_parser::Face, wanted: u16) -> Option<String> {
    let records: Vec<ttf_parser::name::Name> = face.names().into_iter().collect();
    let (mut found_win, mut found_unicode, mut apple_english, mut apple_roman) = (None, None, None, None);
    let mut is_english = false;
    for (at, record) in records.iter().enumerate() {
        if record.name_id != wanted || record.name.is_empty() {
            continue;
        }
        match record.platform_id {
            ttf_parser::PlatformId::Unicode | ttf_parser::PlatformId::Iso => found_unicode = Some(at),
            ttf_parser::PlatformId::Macintosh => {
                if record.language_id == 0 {
                    apple_english = Some(at);
                } else if record.encoding_id == 0 {
                    apple_roman = Some(at);
                }
            }
            ttf_parser::PlatformId::Windows
                if (found_win.is_none() || record.language_id & 0x3ff == 0x009) && matches!(record.encoding_id, 0 | 1 | 10) =>
            {
                is_english = record.language_id & 0x3ff == 0x009;
                found_win = Some(at);
            }
            _ => {}
        }
    }
    let found_apple = apple_english.or(apple_roman);
    let (at, wide) = match (found_win, found_apple, found_unicode) {
        (Some(at), apple, _) if !(apple.is_some() && !is_english) => (at, true),
        (_, Some(at), _) => (at, false),
        (_, None, Some(at)) => (at, true),
        _ => return None,
    };
    let bytes = records[at].name;
    let mut text = String::new();
    if wide {
        for pair in bytes.as_chunks::<2>().0 {
            let code = u16::from_be_bytes([pair[0], pair[1]]);
            if code == 0 {
                break;
            }
            text.push(if (32..=127).contains(&code) { code as u8 as char } else { '?' });
        }
    } else {
        for &code in bytes {
            if code == 0 {
                break;
            }
            text.push(if (32..=127).contains(&code) { code as char } else { '?' });
        }
    }
    Some(text)
}

/// The family and style FreeType gives a face (sfobjs.c sfnt_load_face): a WWS-conformant font
/// (OS/2 fsSelection bit 8) is named by its typographic names first, any other by its WWS
/// names, then its typographic ones, then the plain ones.
fn family_and_style(face: &ttf_parser::Face) -> (Option<String>, Option<String>) {
    // FreeType takes an OS/2 table of at least its first version's 78 bytes; fsSelection is at 62.
    let os2 = face.raw_face().table(ttf_parser::Tag::from_bytes(b"OS/2")).filter(|table| table.len() >= 78);
    let wws_conformant = os2.is_some_and(|table| u16::from_be_bytes([table[62], table[63]]) & 256 != 0);
    let first = |ids: &[u16]| ids.iter().find_map(|id| name_of(face, *id));
    if wws_conformant {
        (first(&[TYPOGRAPHIC_FAMILY, FONT_FAMILY]), first(&[TYPOGRAPHIC_SUBFAMILY, FONT_SUBFAMILY]))
    } else {
        (first(&[WWS_FAMILY, TYPOGRAPHIC_FAMILY, FONT_FAMILY]), first(&[WWS_SUBFAMILY, TYPOGRAPHIC_SUBFAMILY, FONT_SUBFAMILY]))
    }
}

/// `_display_name`: "Family Style", the family alone for a regular style, the file's name for a
/// font with no family, None for a file that is no font.
pub fn display_name(path: &Path) -> Option<String> {
    let data = std::fs::read(path).ok()?;
    let face = ttf_parser::Face::parse(&data, 0).ok()?;
    let (family, style) = family_and_style(&face);
    match family.filter(|family| !family.is_empty()) {
        None => Some(path.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default()),
        Some(family) => match style.filter(|style| !style.is_empty() && style.to_lowercase() != "regular") {
            Some(style) => Some(format!("{family} {style}")),
            None => Some(family),
        },
    }
}

/// `_scan`: the fonts of a folder by file name, each under a name not listed yet.
fn scan(folder: &Path, fonts: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    let mut names: Vec<String> = entries.flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    for name in names {
        if !EXTENSIONS.iter().any(|ending| name.to_lowercase().ends_with(ending)) {
            continue;
        }
        let path = folder.join(&name);
        if let Some(display) = display_name(&path) {
            if !fonts.iter().any(|(known, _)| *known == display) {
                fonts.push((display, path));
            }
        }
    }
}

/// `_system_dirs`: the folders system fonts are in, those that are here.
fn system_dirs() -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Some(windir) = std::env::var_os("WINDIR").filter(|value| !value.is_empty()) {
        found.push(PathBuf::from(windir).join("Fonts"));
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    for folder in ["/usr/share/fonts", "/usr/local/share/fonts", "/Library/Fonts"] {
        found.push(PathBuf::from(folder));
    }
    if let Some(home) = home {
        found.push(home.join(".fonts"));
        found.push(home.join("Library").join("Fonts"));
    }
    found.retain(|folder| folder.is_dir());
    found
}

/// When a folder was changed last, or None when it is not there: the fonts are read again only
/// when one of their folders changed, as the engine's lru_cache keyed by these times does.
fn changed(folder: &Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(folder).ok().filter(std::fs::Metadata::is_dir).and_then(|meta| meta.modified().ok())
}

type Stamp = Vec<(PathBuf, Option<std::time::SystemTime>)>;

/// The fonts last listed, and the folders' times they were listed at.
static LISTED: std::sync::Mutex<Option<(Stamp, HashMap<String, PathBuf>)>> = std::sync::Mutex::new(None);

/// Display name -> path, as Letter lists them: the fonts dropped into `fonts` of NyxDiffusion's
/// code, then the bundled ones, then the known system ones, then those of the add-ons that are
/// on (`addon_font_folders`) under names not listed yet. Read again when a folder changed.
pub fn list_fonts(code: &Path, addon_font_folders: &[PathBuf]) -> HashMap<String, PathBuf> {
    let user = code.join("fonts");
    let mut stamp: Stamp = vec![(user.clone(), changed(&user)), (user.join("bundled"), changed(&user.join("bundled")))];
    stamp.extend(addon_font_folders.iter().map(|folder| (folder.clone(), changed(folder))));
    let mut listed = LISTED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((known, fonts)) = listed.as_ref() {
        if *known == stamp {
            return fonts.clone();
        }
    }
    let fonts = read_fonts(code, addon_font_folders);
    *listed = Some((stamp, fonts.clone()));
    fonts
}

fn read_fonts(code: &Path, addon_font_folders: &[PathBuf]) -> HashMap<String, PathBuf> {
    let mut fonts: Vec<(String, PathBuf)> = Vec::new();
    let user = code.join("fonts");
    scan(&user, &mut fonts);
    scan(&user.join("bundled"), &mut fonts);
    for folder in system_dirs() {
        for (display, file) in SYSTEM_FONTS {
            let path = folder.join(file);
            if !fonts.iter().any(|(known, _)| known == display) && path.is_file() {
                fonts.push((display.to_string(), path));
            }
        }
    }
    let mut added: Vec<(String, PathBuf)> = Vec::new();
    for folder in addon_font_folders {
        scan(folder, &mut added);
    }
    for (display, path) in added {
        if !fonts.iter().any(|(known, _)| *known == display) {
            fonts.push((display, path));
        }
    }
    fonts.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_that_is_no_font_has_no_name() {
        let folder = std::env::temp_dir().join(format!("nyxd-fonts-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("broken.ttf");
        std::fs::write(&path, b"not a font").unwrap();
        assert_eq!(display_name(&path), None);
        let mut found = Vec::new();
        scan(&folder, &mut found);
        assert!(found.is_empty());
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
