//! A film of the library written as a GIF or a WebM to be saved: how far it is can be asked, it can
//! be stopped, and the file goes to the page from the disk, never whole through memory.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use crate::film_import::{run, Take, STOPPED};

const SIDE: u32 = 480;
const FPS: u32 = 15;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Gif,
    Webm,
}

impl Kind {
    pub fn of(name: &str) -> Option<Kind> {
        match name {
            "gif" => Some(Kind::Gif),
            "webm" => Some(Kind::Webm),
            _ => None,
        }
    }

    pub fn ending(self) -> &'static str {
        if self == Kind::Gif { "gif" } else { "webm" }
    }

    pub fn media(self) -> &'static str {
        if self == Kind::Gif { "image/gif" } else { "video/webm" }
    }

    fn failed(self) -> &'static str {
        if self == Kind::Gif { "The GIF could not be made." } else { "The WebM could not be made." }
    }
}

const TOLD: [&str; 7] = ["-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y"];

/// The two runs a GIF takes: its palette, then the pictures in it. In one run ffmpeg holds every
/// picture in memory until the palette is ready, gigabytes of a long film. The first run gives the
/// pictures to nowhere as well: by them it says how far it is.
fn gif_runs(film: &Path, guessed: bool, palette: &Path, out: &Path) -> [Vec<String>; 2] {
    let words = |path: &Path| path.to_string_lossy().into_owned();
    let small = format!("fps={FPS},{}", crate::film::small(SIDE, guessed));
    let told = || TOLD.map(String::from).to_vec();
    let (mut first, mut second) = (told(), told());
    for run in [&mut first, &mut second] {
        run.extend(crate::film::FROM_OUTSIDE.map(String::from));
    }
    first.extend(["-i".into(), words(film), "-filter_complex".into(), format!("[0:v]{small},split[a][b];[a]palettegen=max_colors=128[p]")]);
    first.extend(["-map".into(), "[p]".into(), "-frames:v".into(), "1".into(), "-update".into(), "1".into(), words(palette)]);
    first.extend(["-map", "[b]", "-f", "null", "-"].map(String::from));
    second.extend(["-i".into(), words(film), "-i".into(), words(palette), "-filter_complex".into(), format!("[0:v]{small}[b];[b][1:v]paletteuse=dither=bayer")]);
    second.extend(["-loop".into(), "0".into(), "-f".into(), "gif".into(), words(out)]);
    [first, second]
}

/// `film`, `long` seconds of it, its colours BT.709 without its saying so when `guessed`, written to `out`; the error is said to the page.
pub fn make(ffmpeg: &Path, film: &Path, guessed: bool, kind: Kind, long: Option<f64>, out: &Path, take: &Take) -> Result<(), String> {
    let palette = out.with_extension("png");
    let ran = |args: Vec<String>, share: (f64, f64)| match run(ffmpeg, args, long, take, share) {
        Ok((_, true)) => Ok(()),
        Ok((_, false)) => Err(kind.failed().to_string()),
        Err(why) => Err(why),
    };
    let done = match kind {
        Kind::Gif => {
            let [first, second] = gif_runs(film, guessed, &palette, out);
            ran(first, (0.0, 0.4)).and_then(|()| ran(second, (0.4, 1.0)))
        }
        Kind::Webm => {
            let mut args = TOLD.map(String::from).to_vec();
            args.extend(crate::cutting::webm_arguments(film, out));
            ran(args, (0.0, 1.0))
        }
    };
    let _ = std::fs::remove_file(&palette);
    let done = done.and_then(|()| if out.is_file() { Ok(()) } else { Err(kind.failed().into()) }).and_then(|()| if take.keep() { Ok(()) } else { Err(STOPPED.into()) });
    if done.is_err() {
        let _ = std::fs::remove_file(out);
    }
    done
}

/// A file that is deleted when this is dropped.
pub struct Gone(pub PathBuf);

impl Drop for Gone {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// The files made and not fetched yet, by the token their page gave them; of many the last ones.
#[derive(Default)]
pub struct Made(Mutex<VecDeque<(String, Kind, Gone)>>);

const WAITING: usize = 4;

impl Made {
    fn all(&self) -> std::sync::MutexGuard<'_, VecDeque<(String, Kind, Gone)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn put(&self, token: &str, kind: Kind, file: Gone) {
        let mut all = self.all();
        all.push_back((token.to_string(), kind, file));
        if all.len() > WAITING {
            all.pop_front();
        }
    }

    /// The file, for one fetching.
    pub fn take(&self, token: &str) -> Option<(Kind, Gone)> {
        let mut all = self.all();
        let at = all.iter().position(|one| one.0 == token)?;
        all.remove(at).map(|(_, kind, file)| (kind, file))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::atomic::Ordering;

    fn film(folder: &Path, seconds: u32) -> (PathBuf, PathBuf) {
        let ffmpeg = crate::film::find(&Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..")).expect("app/ffmpeg is missing: run `node app/scripts/ffmpeg.mjs` first");
        std::fs::create_dir_all(folder).unwrap();
        let film = folder.join("film.mp4");
        let made = Command::new(&ffmpeg)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", &format!("testsrc=s=640x360:r=24:d={seconds}"), "-c:v", "libopenh264", "-pix_fmt", "yuv420p"])
            .arg(&film)
            .status()
            .unwrap();
        assert!(made.success());
        (ffmpeg, film)
    }

    /// [VIDEO-193] Both files are whole, and how far each is can be told.
    #[test]
    fn safe_035_every_film_is_read_as_a_film() {
        // [SAFE-035] The kinds a film may be stand right before it, in both runs of a GIF.
        let [told, kinds] = crate::film::FROM_OUTSIDE;
        for run in gif_runs(Path::new("film.mp4"), false, Path::new("palette.png"), Path::new("out.gif")) {
            let at = run.iter().position(|one| one == "film.mp4").unwrap();
            assert_eq!(run[at - 3..at], [told, kinds, "-i"]);
        }
    }

    #[test]
    fn a_gif_and_a_webm_are_made_and_told_of() {
        let folder = std::env::temp_dir().join(format!("nyxd-save-{}", crate::library::token()));
        let (ffmpeg, film) = film(&folder, 2);
        for (kind, start) in [(Kind::Gif, &b"GIF89a"[..]), (Kind::Webm, &[0x1a, 0x45, 0xdf, 0xa3][..])] {
            let out = folder.join(format!("out.{}", kind.ending()));
            let take = Take::default();
            make(&ffmpeg, &film, false, kind, Some(2.0), &out, &take).unwrap();
            assert!(std::fs::read(&out).unwrap().starts_with(start));
            assert!(take.written.load(Ordering::Relaxed) > 900, "{kind:?}: {}", take.written.load(Ordering::Relaxed));
            let none = folder.join("none");
            assert_eq!(make(&ffmpeg, &folder.join("gone.mp4"), false, kind, Some(2.0), &none, &Take::default()), Err(kind.failed().to_string()));
        }
        let gif = std::fs::read(folder.join("out.gif")).unwrap();
        assert_eq!((u16::from_le_bytes([gif[6], gif[7]]), u16::from_le_bytes([gif[8], gif[9]])), (480, 270));
        assert!(gif.windows(11).any(|part| part == b"NETSCAPE2.0"));
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 3, "the palette is still there");
        let _ = std::fs::remove_dir_all(&folder);
    }

    /// [VIDEO-193] Stopped on the way: at once, and nothing of it stays.
    #[test]
    fn it_is_stopped_and_leaves_nothing() {
        let folder = std::env::temp_dir().join(format!("nyxd-save-{}", crate::library::token()));
        let (ffmpeg, film) = film(&folder, 60);
        for kind in [Kind::Gif, Kind::Webm] {
            let take = Take::default();
            let out = folder.join(format!("out.{}", kind.ending()));
            let done = std::thread::scope(|scope| {
                let work = scope.spawn(|| make(&ffmpeg, &film, false, kind, Some(60.0), &out, &take));
                while take.written.load(Ordering::Relaxed) == 0 && !work.is_finished() {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                assert!(take.stop(), "{kind:?} was over before it was stopped");
                work.join().unwrap()
            });
            assert_eq!(done, Err(STOPPED.to_string()));
            assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        }
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn a_file_made_is_fetched_once_and_old_ones_go() {
        let folder = std::env::temp_dir().join(format!("nyxd-save-{}", crate::library::token()));
        std::fs::create_dir_all(&folder).unwrap();
        let made = Made::default();
        for number in 0..=WAITING {
            let file = folder.join(number.to_string());
            std::fs::write(&file, b"x").unwrap();
            made.put(&number.to_string(), Kind::Gif, Gone(file));
        }
        assert!(made.take("0").is_none() && !folder.join("0").exists());
        let (_, file) = made.take("1").unwrap();
        assert!(folder.join("1").exists() && made.take("1").is_none());
        drop(file);
        assert!(!folder.join("1").exists());
        drop(made);
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&folder);
    }
}
