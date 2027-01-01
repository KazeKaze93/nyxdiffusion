//! A video from outside taken into the library (POST /videos/import): any file the bundled ffmpeg
//! reads (a phone's, a camera's, a recording of the screen) kept as an .mp4 the player and the
//! editor show, upright, on a sheet of its own. One that is such a file already is copied as it is;
//! another is written again as H.264, brought to a constant rate, one in HDR to ordinary colours.
//!
//! The file comes as a stream straight to the disk. How far it is is asked for by its token
//! (`Takes`), and it is stopped by it; the page that asked for it leaving stops it too.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU8, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

use regex::Regex;
use serde_json::{json, Value};

use crate::pictures::Pixels;
use crate::{cutting, film};

pub const EMPTY: &str = "That file is empty.";
pub const NOT_FILM: &str = "That file is not a readable video.";
pub const STILL: &str = "That file is a still picture, not a video.";
pub const STOPPED: &str = "The video was not added: it was stopped.";
pub const CUT_SHORT: &str = "The video did not come whole. Add it again.";
const DISK_FULL: &str = "The disk is full: the video was not added.";
/// Left free on the disk beside what a video takes.
const SPARE: u64 = 1 << 30;
const MOST_FPS: f64 = 120.0;

/// One video on its way: how much of it is here, how much is written, and whether it was stopped.
#[derive(Default)]
pub struct Take {
    pub came: AtomicU64,
    pub whole: AtomicU64,
    /// Of 1000; none of it before the file is here.
    pub written: AtomicU64,
    /// `OPEN`, then one of the other two for good: stopped, or too late to be.
    state: AtomicU8,
}

const OPEN: u8 = 0;
const STOPPED_HERE: u8 = 1;
const KEPT: u8 = 2;

impl Take {
    pub fn stopped(&self) -> bool {
        self.state.load(Ordering::SeqCst) == STOPPED_HERE
    }

    /// Stopped; false when it goes into the library already.
    pub fn stop(&self) -> bool {
        self.state.compare_exchange(OPEN, STOPPED_HERE, Ordering::SeqCst, Ordering::SeqCst).is_ok() || self.stopped()
    }

    /// From here on it goes into the library whatever is asked; false when it was stopped before.
    pub fn keep(&self) -> bool {
        self.state.compare_exchange(OPEN, KEPT, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }
}

/// The videos on their way, by the token their page gave them.
#[derive(Default)]
pub struct Takes(Mutex<HashMap<String, Arc<Take>>>, Mutex<VecDeque<String>>);

/// So many of those that came in are remembered, for a `Cancel` that comes behind them.
const REMEMBERED: usize = 50;

impl Takes {
    fn all(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Take>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn begin(&self, token: &str) -> Arc<Take> {
        let take = Arc::new(Take::default());
        self.all().insert(token.to_string(), take.clone());
        take
    }

    /// Stopped; false when it is in the library, or goes into it already.
    pub fn stop(&self, token: &str) -> bool {
        let all = self.all();
        match all.get(token) {
            Some(take) => take.stop(),
            None => !self.1.lock().unwrap_or_else(PoisonError::into_inner).iter().any(|one| one == token),
        }
    }

    pub fn end(&self, token: &str) {
        let mut all = self.all();
        if all.remove(token).is_some_and(|take| take.state.load(Ordering::SeqCst) == KEPT) {
            let mut kept = self.1.lock().unwrap_or_else(PoisonError::into_inner);
            kept.push_back(token.to_string());
            if kept.len() > REMEMBERED {
                kept.pop_front();
            }
        }
    }

    /// {"copied", "written"}: the shares of it that came and that are written, 0 to 1.
    pub fn told(&self, token: &str) -> Value {
        let all = self.all();
        let Some(take) = all.get(token) else { return json!({"copied": 0, "written": 0}) };
        let whole = take.whole.load(Ordering::Relaxed);
        let copied = if whole == 0 { 0.0 } else { (take.came.load(Ordering::Relaxed) as f64 / whole as f64).min(1.0) };
        json!({"copied": copied, "written": take.written.load(Ordering::Relaxed) as f64 / 1000.0})
    }
}

/// Held by the request: whatever ends it, a page that left included, the work stops and nothing
/// half-made stays.
pub struct Held {
    pub takes: Arc<Takes>,
    pub token: String,
    pub take: Arc<Take>,
    pub files: Vec<PathBuf>,
}

impl Drop for Held {
    fn drop(&mut self) {
        self.take.stop();
        self.takes.end(&self.token);
        for file in &self.files {
            let _ = std::fs::remove_file(file);
        }
    }
}

fn gb(bytes: u64) -> String {
    format!("{:.1}", bytes as f64 / f64::from(1 << 30))
}

/// The room a video of `size` bytes is asked for before a byte of it is written: the file itself and
/// what is made of it stand side by side until it is in. A .mov or .avi is often of far more bytes
/// than the video made of it, and of a beginning alone little is made: those are asked of again when read.
pub fn room_for(name: &str, size: u64, whole: bool) -> u64 {
    let ending = name.rsplit('.').next().unwrap_or_default().to_lowercase();
    if whole && ["mp4", "m4v", "mkv", "webm"].contains(&ending.as_str()) { size.saturating_mul(2) } else { size }
}

/// Why `bytes` more cannot be put into `folder`, None when they can.
pub fn no_room(folder: &Path, bytes: u64) -> Option<String> {
    let free = crate::storage::free_space(folder)?;
    let needed = bytes.saturating_add(SPARE);
    (free < needed).then(|| format!("There is not enough room for this video: it needs {} GB, and the disk has {} GB free.", gb(needed), gb(free)))
}

/// What ffmpeg says of the pictures of a file.
#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
    pub codec: String,
    pub pixels: String,
    /// As they are kept in the file, before any turn.
    pub size: (u32, u32),
    /// The turn it is shown with, in degrees.
    pub turned: i32,
    /// How wide a pixel is by its height.
    pub ratio: f64,
    pub fps: f64,
    /// Whether every frame lasts as long as another, as far as is told.
    pub steady: bool,
    pub hdr: bool,
    /// BT.709 without its saying so (film::guessed_709).
    pub guessed: bool,
    /// The sound's codec, '' without one.
    pub sound: String,
    pub mono: bool,
    pub seconds: Option<f64>,
}

static SIZE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r", (\d{1,5})x(\d{1,5})(?: \[SAR (\d+):(\d+))?").expect("a fixed pattern"));
static VIDEO: LazyLock<Regex> = LazyLock::new(|| Regex::new(r": Video: (\w+)[^,]*(?:, (\w+))?").expect("a fixed pattern"));
static SOUND: LazyLock<Regex> = LazyLock::new(|| Regex::new(r": Audio: (\w+)").expect("a fixed pattern"));
static TURN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"rotation of (-?\d+(?:\.\d+)?) degrees").expect("a fixed pattern"));

/// A number before a word of the description, `k` its thousands: "29.97 fps", "1k tbr".
fn rate(line: &str, word: &str) -> Option<f64> {
    let part = line.split(", ").find_map(|part| part.split_whitespace().collect::<Vec<_>>().windows(2).find(|pair| pair[1] == word).map(|pair| pair[0].to_string()))?;
    match part.strip_suffix('k') {
        Some(thousands) => thousands.parse::<f64>().ok().map(|number| number * 1000.0),
        None => part.parse().ok(),
    }
}

/// The first pictures in what `ffmpeg -i` says of a file; a cover of a song is none.
pub fn seen(said: &str) -> Option<Seen> {
    let mut lines = said.lines().skip_while(|line| !(line.trim_start().starts_with("Stream #") && line.contains(": Video:") && !line.contains("(attached pic)")));
    let line = lines.next()?;
    let turned = lines.take_while(|line| !line.trim_start().starts_with("Stream #")).find_map(|line| TURN.captures(line)?[1].parse::<f64>().ok()).unwrap_or(0.0);
    let found = VIDEO.captures(line)?;
    let size = SIZE.captures(line)?;
    let part = |at: usize| size.get(at).and_then(|one| one.as_str().parse::<f64>().ok()).filter(|number| *number > 0.0);
    let (told, base) = (rate(line, "fps"), rate(line, "tbr"));
    let near = |fps: &f64| (1.0..=MOST_FPS).contains(fps);
    // The base rate is the finer word; of a recording with frames of any length it is far too high.
    let fps = match (told, base) {
        (Some(fps), Some(base)) if near(&base) && base <= fps * 1.5 => base,
        (Some(fps), _) | (None, Some(fps)) => fps.clamp(1.0, MOST_FPS),
        (None, None) => 24.0,
    };
    let first_sound = said.lines().find(|line| line.trim_start().starts_with("Stream #") && line.contains(": Audio:"));
    Some(Seen {
        codec: found[1].to_string(),
        pixels: found.get(2).map_or(String::new(), |one| one.as_str().to_string()),
        size: (part(1)? as u32, part(2)? as u32),
        turned: (turned.round() as i32).rem_euclid(360),
        ratio: part(3).zip(part(4)).map_or(1.0, |(wide, tall)| wide / tall),
        fps,
        steady: told.is_some() && told == base,
        hdr: line.contains("smpte2084") || line.contains("arib-std-b67"),
        guessed: film::guessed_709(said),
        mono: first_sound.is_some_and(|line| line.contains(", mono") || line.contains(", 1 channels")),
        sound: first_sound.and_then(|line| Some(SOUND.captures(line)?[1].to_string())).unwrap_or_default(),
        seconds: cutting::probed(said).seconds,
    })
}

impl Seen {
    /// Whether the player and the editor show its pictures as they are.
    pub fn plain(&self) -> bool {
        self.codec == "h264" && self.pixels.starts_with("yuv") && self.pixels.contains("420p") && !self.pixels.contains("10") && !self.hdr
            && self.turned == 0 && (self.ratio - 1.0).abs() < 0.001 && self.steady && self.size.0.is_multiple_of(2) && self.size.1.is_multiple_of(2)
    }

    /// The size it is written with: upright, its pixels square, no larger than can be written, even;
    /// and whether it was larger.
    fn brought(&self) -> ((u32, u32), bool) {
        let (mut wide, mut tall) = (f64::from(self.size.0) * self.ratio, f64::from(self.size.1));
        if self.turned % 180 != 0 {
            (wide, tall) = (tall, wide);
        }
        // An odd side loses its last row, as 4:2:0 colour asks; with wide pixels it is scaled anyway.
        let whole = if (self.ratio - 1.0).abs() < 0.001 { 0.0 } else { 0.5 };
        let even = |side: f64, rounded: f64| ((side / 2.0 + rounded).floor() as u32 * 2).max(2);
        let size = (even(wide, whole), even(tall, whole));
        if cutting::writable(size) {
            return (size, false);
        }
        let long = wide.max(tall);
        let mut smaller = (1..=1920).rev().map(|half| f64::from(half * 2) / long).map(|share| (even(wide * share, 0.5), even(tall * share, 0.5)));
        (smaller.find(|size| cutting::writable(*size)).unwrap_or((2, 2)), true)
    }

    pub fn written(&self) -> (u32, u32) {
        self.brought().0
    }

    /// Bits a second its pictures are written with.
    fn bits(&self) -> u64 {
        let (wide, tall) = self.written();
        ((f64::from(wide) * f64::from(tall) * self.fps / 5.0) as u64).max(500_000)
    }

    /// The memory its frames take while it is written, generously: some fifty at a time, each in
    /// two bytes a colour, those of HDR in four.
    pub fn memory(&self) -> u64 {
        u64::from(self.size.0) * u64::from(self.size.1) * 3 * 50 * if self.hdr { 4 } else { 2 } / 2 + (1 << 28)
    }
}

/// A rate as ffmpeg is told it: 29.97 is 30000/1001.
fn told_rate(fps: f64) -> String {
    let told = film::Rate::of(fps).told();
    if told.ends_with("/1001") { told } else { cutting::trimmed(fps) }
}

/// ffmpeg's arguments that write the film at `given` to `out`, its first `most` seconds when given.
pub fn arguments(given: &Path, seen: &Seen, most: Option<f64>, out: &Path) -> Vec<String> {
    let mut args: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y"].map(String::from).to_vec();
    args.extend(film::FROM_OUTSIDE.map(String::from));
    args.push("-i".into());
    args.push(given.to_string_lossy().into_owned());
    args.extend(["-map", "0:V:0", "-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1"].map(String::from));
    if let Some(most) = most {
        args.extend(["-t".into(), cutting::trimmed(most)]);
    }
    // Cut at any frame the pictures are written anew: a copy ends with a whole group of them.
    if seen.plain() && most.is_none() {
        args.extend(["-c:v", "copy"].map(String::from));
        if seen.guessed {
            args.extend(["-bsf:v", "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1"].map(String::from));
        }
    } else {
        let (wide, tall) = seen.written();
        let mut graph = Vec::new();
        if seen.hdr {
            graph.push("scale=trunc(iw/2)*2:trunc(ih/2)*2,zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p".to_string());
        }
        graph.push(format!("fps={}", told_rate(seen.fps)));
        // The film is turned upright by ffmpeg itself, before these.
        let upright = if seen.turned % 180 == 0 { seen.size } else { (seen.size.1, seen.size.0) };
        if (seen.ratio - 1.0).abs() < 0.001 && upright.0 - wide.min(upright.0) < 2 && upright.1 - tall.min(upright.1) < 2 {
            graph.push(format!("crop={wide}:{tall}:0:0"));
        } else {
            graph.push(format!("scale={wide}:{tall}:flags=lanczos"));
        }
        graph.push(match (seen.guessed, seen.pixels.starts_with("yuv") || seen.hdr) {
            (true, _) => format!("setsar=1,{}", film::SAYS_709),
            (false, true) => "setsar=1,format=yuv420p".into(),
            (false, false) => format!("setsar=1,scale={},{}", film::TO_709, film::SAYS_709),
        });
        args.extend(["-vf".into(), graph.join(","), "-c:v".into(), "libopenh264".into(), "-b:v".into(), seen.bits().to_string()]);
    }
    if seen.sound == "aac" && most.is_none() {
        args.extend(["-c:a", "copy"].map(String::from));
    } else {
        args.extend(["-c:a", "aac", "-b:a", "192k"].map(String::from));
        if seen.mono {
            // At some 4 bits a sample of one channel ffmpeg's usual way of sharing them out never
            // ends: 192k at 48 kHz, 128k at 32. This one does, and at 192k it is the closer one.
            args.extend(["-aac_coder", "fast"].map(String::from));
        }
    }
    args.extend(["-movflags", "+faststart", "-f", "mp4"].map(String::from));
    args.push(out.to_string_lossy().into_owned());
    args
}

/// Bytes the system can still give to programs; None where it is not told.
fn memory_left() -> Option<u64> {
    #[cfg(windows)]
    {
        #[repr(C)]
        #[derive(Default)]
        struct Status {
            length: u32,
            load: u32,
            ram: u64,
            ram_free: u64,
            limit: u64,
            limit_free: u64,
            space: u64,
            space_free: u64,
            extended: u64,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GlobalMemoryStatusEx(status: *mut Status) -> i32;
        }
        let mut now = Status { length: std::mem::size_of::<Status>() as u32, ..Default::default() };
        // SAFETY: the structure is the one the call fills, its length said in it.
        (unsafe { GlobalMemoryStatusEx(&mut now) } != 0).then_some(now.limit_free)
    }
    #[cfg(not(windows))]
    None
}

/// What the user is told of a film that is in.
#[derive(Debug, Default, PartialEq)]
pub struct Said {
    /// The seconds of it that could be read, where that is clearly less than it says it has.
    pub short: Option<f64>,
    /// Larger than a film can be written, and so made smaller.
    pub smaller: bool,
}

/// The film at `given` written to `out`: its first frame and what the library keeps of it
/// ({"frames", "fps", "seconds", "sound"}). The error is said to the page.
pub fn take_in(ffmpeg: &Path, given: &Path, out: &Path, most: Option<f64>, take: &Take) -> Result<(Pixels, Value, Said), String> {
    let asked = film::finished(film::quiet(&mut Command::new(ffmpeg)).arg("-hide_banner").args(film::FROM_OUTSIDE).arg("-i").arg(given).stdin(Stdio::null())).map_err(|error| error.to_string())?;
    let seen = seen(&String::from_utf8_lossy(&asked.stderr)).ok_or(NOT_FILM)?;
    let long = seen.seconds.map(|seconds| most.map_or(seconds, |most| seconds.min(most)));
    let copied = seen.plain() && most.is_none();
    let bytes = if copied { std::fs::metadata(given).map_or(0, |about| about.len()) } else { ((seen.bits() + 192_000) as f64 / 8.0 * long.unwrap_or(0.0)) as u64 };
    if let Some(why) = no_room(out.parent().unwrap_or(out), bytes) {
        return Err(why);
    }
    if !copied {
        if let Some(left) = memory_left().filter(|left| *left < seen.memory()) {
            return Err(format!("There is not enough memory for a video of this size: it needs {} GB, and {} GB are free. Close other programs and add it again.", gb(seen.memory()), gb(left)));
        }
    }
    let frames = written(ffmpeg, given, &seen, most, long, out, take)?;
    if frames < 2 {
        return Err(if frames == 1 { STILL } else { NOT_FILM }.into());
    }
    let about = film::finished(film::quiet(&mut Command::new(ffmpeg)).args(["-hide_banner", "-i"]).arg(out).stdin(Stdio::null())).map_err(|error| error.to_string())?;
    let kept = self::seen(&String::from_utf8_lossy(&about.stderr)).ok_or(NOT_FILM)?;
    let cover = film::Frames::open(ffmpeg, out, "", kept.size)?.next().ok_or(NOT_FILM)?;
    let hundredth = |value: f64| (value * 100.0).round() / 100.0;
    let seconds = hundredth(frames as f64 / kept.fps);
    // An end that is damaged or never came: what could be read is kept, and said.
    let short = long.filter(|long| seconds + 1.0 < *long && seconds < long * 0.95).map(|_| seconds);
    Ok((cover, json!({"frames": frames, "fps": (kept.fps * 1000.0).round() / 1000.0, "seconds": seconds, "sound": !kept.sound.is_empty()}), Said { short, smaller: !copied && seen.brought().1 }))
}

/// ffmpeg run to its end or until it is stopped: the frames it wrote.
fn written(ffmpeg: &Path, given: &Path, seen: &Seen, most: Option<f64>, long: Option<f64>, out: &Path, take: &Take) -> Result<u64, String> {
    let (frames, whole) = run(ffmpeg, arguments(given, seen, most, out), long, take, (0.0, 1.0))?;
    if !whole || !out.is_file() {
        return Err(NOT_FILM.into());
    }
    Ok(frames)
}

/// ffmpeg with `-progress pipe:1` run to its end or until `take` is stopped: the frames it wrote and
/// whether it ended well. `share`: the part of the whole work this run is, from and to.
pub(crate) fn run(ffmpeg: &Path, args: Vec<String>, long: Option<f64>, take: &Take, share: (f64, f64)) -> Result<(u64, bool), String> {
    run_within(ffmpeg, args, long, take, share, film::QUIET)
}

fn run_within(ffmpeg: &Path, args: Vec<String>, long: Option<f64>, take: &Take, share: (f64, f64), quiet: u32) -> Result<(u64, bool), String> {
    let mut child = film::started(film::quiet(&mut Command::new(ffmpeg)).args(args).stdin(Stdio::null())).map_err(|error| film::not_run(&error))?;
    let mut watch = film::Watch::over(&child, quiet).map_err(|error| film::not_run(&error))?;
    let mut wrong = child.stderr.take().ok_or("ffmpeg gave no word.")?;
    // Read aside: a damaged film has much said of it, and a full pipe would stop ffmpeg.
    let said = std::thread::spawn(move || {
        let mut last = Vec::new();
        let mut part = [0u8; 4096];
        while let Ok(count) = wrong.read(&mut part) {
            if count == 0 {
                break;
            }
            last.extend_from_slice(&part[..count]);
            let over = last.len().saturating_sub(16384);
            last.drain(..over);
        }
        String::from_utf8_lossy(&last).into_owned()
    });
    let mut frames = 0;
    let mut out = std::io::BufReader::new(child.stdout.take().ok_or("ffmpeg gave no word.")?);
    let mut line = Vec::new();
    while matches!(out.read_until(b'\n', &mut line), Ok(1..)) {
        watch.told(&line);
        let line = String::from_utf8_lossy(&std::mem::take(&mut line)).into_owned();
        if take.stopped() {
            let _ = child.kill();
            break;
        }
        if let Some(count) = line.strip_prefix("frame=").and_then(|count| count.trim().parse().ok()) {
            frames = count;
        }
        if let (Some(at), Some(long)) = (line.strip_prefix("out_time_us=").and_then(|at| at.trim().parse::<f64>().ok()), long.filter(|long| *long > 0.0)) {
            let done = share.0 + (at / 1e6 / long).clamp(0.0, 1.0) * (share.1 - share.0);
            take.written.store((done * 1000.0) as u64, Ordering::Relaxed);
        }
    }
    let done = child.wait().map_err(|error| error.to_string())?;
    let said = said.join().unwrap_or_default();
    if take.stopped() {
        return Err(STOPPED.into());
    }
    if watch.stalled() {
        return Err(film::STALLED.into());
    }
    if said.contains("No space left on device") {
        return Err(DISK_FULL.into());
    }
    Ok((frames, done.success()))
}

/// Why a part of the file could not be put on the disk, in words.
pub fn not_written(error: &std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::StorageFull { DISK_FULL.into() } else { format!("The video could not be written to the disk: {error}.") }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ffmpeg() -> PathBuf {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..");
        film::find(&repo).expect("app/ffmpeg is missing: run `node app/scripts/ffmpeg.mjs` first")
    }

    /// A folder of one test, gone with it.
    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Folder {
            let folder = std::env::temp_dir().join(format!("nyxd-take-{}", crate::library::token()));
            std::fs::create_dir_all(&folder).unwrap();
            Folder(folder)
        }
        /// A file ffmpeg writes from its own sources.
        fn made(&self, name: &str, args: &[&str]) -> PathBuf {
            let out = self.0.join(name);
            assert!(Command::new(ffmpeg()).args(["-v", "error", "-y"]).args(args).arg(&out).status().unwrap().success(), "{name}");
            out
        }
        fn take(&self, given: &Path, most: Option<f64>) -> Result<(Pixels, Value, Said), String> {
            take_in(&ffmpeg(), given, &self.0.join("out.mp4"), most, &Take::default())
        }
        fn kept(&self) -> Seen {
            let said = Command::new(ffmpeg()).args(["-hide_banner", "-i"]).arg(self.0.join("out.mp4")).output().unwrap();
            seen(&String::from_utf8_lossy(&said.stderr)).unwrap()
        }
    }
    /// The frames of a film as the bundled ffmpeg shows them.
    fn frames(file: &Path) -> Vec<Vec<u8>> {
        let size = seen(&String::from_utf8_lossy(&Command::new(ffmpeg()).args(["-hide_banner", "-i"]).arg(file).output().unwrap().stderr)).unwrap().size;
        let raw = Command::new(ffmpeg()).args(["-v", "error", "-i"]).arg(file).args(["-map", "0:v:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).output().unwrap().stdout;
        raw.chunks((size.0 * size.1 * 3) as usize).map(<[u8]>::to_vec).collect()
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Left half red, right half blue.
    const HALVES: &str = "color=red:s=64x96:r=10:d=1[a];color=blue:s=64x96:r=10:d=1[b];[a][b]hstack";
    const H264: [&str; 6] = ["-c:v", "libopenh264", "-b:v", "2000000", "-pix_fmt", "yuv420p"];

    #[test]
    fn what_ffmpeg_says_of_a_film_is_read() {
        let phone = "Input #0, mov, from 'a.MOV':\n  Duration: 00:01:02.50, start: 0.000000, bitrate: 1 kb/s\n  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67), 1920x1080, 8000 kb/s, 29.98 fps, 30 tbr, 600 tbn (default)\n      Metadata:\n        rotate : 90\n      Side data:\n        displaymatrix: rotation of -90.00 degrees\n  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, mono, fltp\n";
        let one = seen(phone).unwrap();
        assert_eq!((one.codec.as_str(), one.size, one.turned, one.fps, one.steady, one.hdr, one.sound.as_str(), one.seconds), ("hevc", (1920, 1080), 270, 30.0, false, true, "aac", Some(62.5)));
        assert_eq!((one.written(), one.plain()), ((1080, 1920), false));
        let plain = seen("  Stream #0:0: Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1280x720 [SAR 1:1 DAR 16:9], 900 kb/s, 23.98 fps, 23.98 tbr, 24k tbn\n").unwrap();
        assert!(plain.plain(), "{plain:?}");
        assert_eq!((plain.sound.as_str(), told_rate(plain.fps).as_str()), ("", "24000/1001"));
        // Another turn, wide pixels, a rate that varies, an odd side, ten bits: written anew.
        for (from, to) in [("1280x720", "1281x720"), ("SAR 1:1", "SAR 4:3"), ("23.98 tbr", "1k tbr"), ("yuv420p(", "yuv420p10le("), ("yuv420p(", "yuv444p("), ("h264", "hevc")] {
            let line = "  Stream #0:0: Video: h264 (High), yuv420p(tv), 1280x720 [SAR 1:1 DAR 16:9], 23.98 fps, 23.98 tbr, 24k tbn\n".replace(from, to);
            assert!(!seen(&line).unwrap().plain(), "{line}");
        }
        // A recording of the screen: its base of a thousandth is no rate.
        assert_eq!(seen("  Stream #0:0: Video: vp9, yuv420p, 800x600, 27.5 fps, 1k tbr, 1k tbn\n").unwrap().fps, 27.5);
        // 8K is brought to 4K, wide pixels are made square.
        assert_eq!(seen("  Stream #0:0: Video: hevc, yuv420p, 7680x4320, 30 fps, 30 tbr\n").unwrap().written(), (3840, 2160));
        assert_eq!(seen("  Stream #0:0: Video: mpeg2video, yuv420p, 720x576 [SAR 16:15 DAR 4:3], 25 fps, 25 tbr\n").unwrap().written(), (768, 576));
        // A song with a cover has no film in it.
        assert_eq!(seen("  Stream #0:0: Audio: mp3, 44100 Hz, stereo\n  Stream #0:1: Video: mjpeg, yuvj420p, 600x600, 90k tbr (attached pic)\n"), None);
        assert_eq!(told_rate(30.0), "30");
        assert_eq!(told_rate(12.5), "12.5");
    }

    #[test]
    fn a_plain_film_is_copied_as_it_is() {
        let folder = Folder::new();
        // Every frame another: its number and a bar on its way.
        let mut args = vec!["-f", "lavfi", "-i", "testsrc=s=128x96:r=10:d=1", "-f", "lavfi", "-i", "sine=duration=1", "-shortest"];
        args.extend(H264);
        args.extend(["-c:a", "aac"]);
        let given = folder.made("plain.mkv", &args);
        let (cover, about, short) = folder.take(&given, None).unwrap();
        assert_eq!((cover.width, cover.height, short), (128, 96, Said::default()));
        assert_eq!((about["fps"].as_f64(), about["sound"].as_bool()), (Some(10.0), Some(true)));
        // Not one pixel of any frame is another: written anew they would be.
        let (before, after) = (frames(&given), frames(&folder.0.join("out.mp4")));
        assert_eq!((before.len(), after.len()), (10, 10));
        assert!(before == after, "the pictures were written anew");
        assert!(before.windows(2).all(|two| two[0] != two[1]));
        // Only its beginning, as Fix's Face asks.
        let (_, about, short) = folder.take(&given, Some(0.5)).unwrap();
        assert_eq!((about["frames"].as_u64(), short), (Some(5), Said::default()));
    }

    #[test]
    fn a_phones_film_stands_upright_and_odd_sizes_are_made_even() {
        let folder = Folder::new();
        let mut args = vec!["-f", "lavfi", "-i", HALVES];
        args.extend(H264);
        let flat = folder.made("flat.mp4", &args);
        let turned = folder.made("turned.mp4", &["-display_rotation", "90", "-i", &flat.to_string_lossy(), "-c", "copy"]);
        let (cover, about, _) = folder.take(&turned, None).unwrap();
        assert_eq!((cover.width, cover.height, about["frames"].as_u64()), (96, 128, Some(10)));
        let at = |x: usize, y: usize| &cover.data[(y * 96 + x) * 3..(y * 96 + x) * 3 + 3];
        // Turned a quarter against the clock: what was left is at the foot.
        assert!(at(48, 110)[0] > 150 && at(48, 16)[2] > 150, "{:?} {:?}", at(48, 110), at(48, 16));
        assert_eq!(folder.kept().turned, 0);
        let odd = folder.made("odd.webm", &["-f", "lavfi", "-i", "testsrc=s=65x41:r=10:d=1", "-c:v", "libvpx-vp9", "-b:v", "1M"]);
        let (cover, ..) = folder.take(&odd, None).unwrap();
        assert_eq!((cover.width, cover.height), (64, 40));
    }

    /// [VIDEO-208] A beep in silence, one channel: its sound was being written for ever.
    #[test]
    fn video_208_a_sound_aac_got_stuck_on_comes_in() {
        let folder = Folder::new();
        let beep = "aevalsrc='if(between(t,1,1.0416667),0.5*sin(2*PI*1000*(t-1)),0)':d=2:s=";
        for rate in ["48000", "44100", "32000", "24000", "16000"] {
            let mut args = vec!["-f", "lavfi", "-i", "testsrc=s=64x48:r=10:d=2", "-f", "lavfi", "-i"];
            let beep = format!("{beep}{rate}");
            args.push(&beep);
            args.extend(H264);
            args.extend(["-c:a", "pcm_s16le"]);
            let given = folder.made("beep.mkv", &args);
            let out = folder.0.join("out.mp4");
            let asked = Command::new(ffmpeg()).args(["-hide_banner", "-i"]).arg(&given).output().unwrap();
            let seen = seen(&String::from_utf8_lossy(&asked.stderr)).unwrap();
            assert!(seen.mono);
            let done = run_within(&ffmpeg(), arguments(&given, &seen, None, &out), Some(2.0), &Take::default(), (0.0, 1.0), 5);
            assert_eq!(done, Ok((20, true)), "{rate}");
        }
        // One that is stuck all the same is ended, and said.
        let stuck = ["-loglevel", "error", "-nostats", "-progress", "pipe:1", "-f", "lavfi", "-i", &format!("{beep}48000"), "-c:a", "aac", "-b:a", "192k", "-f", "null", "-"].map(String::from).to_vec();
        assert_eq!(run_within(&ffmpeg(), stuck, None, &Take::default(), (0.0, 1.0), 3), Err(film::STALLED.into()));
    }

    /// [VIDEO-209] OpenH264 writes no more than 9 437 184 pixels: such a film could not be added.
    #[test]
    fn video_209_a_film_too_large_to_be_written_is_made_smaller() {
        let of = |line: &str| seen(&format!("  Stream #0:0: Video: hevc, yuv420p, {line}, 30 fps, 30 tbr\n")).unwrap();
        for (size, written) in [("3840x2880", (3542, 2656)), ("2880x3840", (2656, 3542)), ("3840x3840", (3072, 3072)), ("3072x3072", (3072, 3072)), ("3840x2160", (3840, 2160)), ("8192x8192", (3072, 3072)), ("4000x3000", (3542, 2656)), ("4096x2160", (3840, 2026)), ("3549x2659", (3546, 2656)), ("7680x4320", (3840, 2160))] {
            let (wide, tall) = of(size).written();
            assert_eq!((wide, tall), written, "{size}");
            assert!(cutting::writable((wide, tall)));
        }
        let folder = Folder::new();
        let given = folder.made("large.mkv", &["-f", "lavfi", "-i", "testsrc=s=3840x2880:r=2:d=1", "-pix_fmt", "yuv420p", "-c:v", "ffv1"]);
        let (cover, _, said) = folder.take(&given, None).unwrap();
        assert_eq!((cover.width, cover.height, said), (3542, 2656, Said { short: None, smaller: true }));
        let given = folder.made("fits.mkv", &["-f", "lavfi", "-i", "testsrc=s=640x480:r=2:d=1", "-pix_fmt", "yuv420p", "-c:v", "ffv1"]);
        assert_eq!(folder.take(&given, None).unwrap().2, Said::default());
    }

    /// [VIDEO-210] A film of 720 lines or more that says nothing of its colours is BT.709 to a player,
    /// and was BT.601 to all that read it here. In the library it says so, copied or written anew.
    #[test]
    fn video_210_a_film_without_its_colours_gets_them() {
        let folder = Folder::new();
        let source = "color=0xE61414:s=1280x720:r=5:d=1";
        let unsaid = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=unknown:color_primaries=unknown:color_trc=unknown:range=unknown";
        let plain = folder.made("plain.mp4", &["-f", "lavfi", "-i", source, "-vf", unsaid, "-c:v", "libopenh264"]);
        let anew = folder.made("anew.mkv", &["-f", "lavfi", "-i", source, "-vf", unsaid, "-c:v", "ffv1"]);
        let rgb = folder.made("rgb.mkv", &["-f", "lavfi", "-i", source, "-pix_fmt", "bgr0", "-c:v", "ffv1"]);
        for given in [plain, anew, rgb] {
            let (cover, ..) = folder.take(&given, None).unwrap();
            let shown = frames(&folder.0.join("out.mp4"));
            for red in [&cover.data[3000..3003], &shown[4][3000..3003]] {
                assert!(red.iter().zip([230u8, 20, 20]).all(|(one, was)| one.abs_diff(was) < 10), "{given:?}: {red:?}");
            }
            assert!(!folder.kept().guessed);
        }
    }

    #[test]
    fn an_hdr_film_is_brought_to_ordinary_colours() {
        let folder = Folder::new();
        // Seven bars: four greys from dark to light, then red, green and blue.
        let bars = ["0x303030", "0x606060", "0x909090", "0xC0C0C0", "0xB02020", "0x20B020", "0x2020B0"];
        let source = bars.iter().enumerate().map(|(at, colour)| format!("color={colour}:s=32x64:r=10:d=1[b{at}];")).collect::<String>()
            + &(0..bars.len()).map(|at| format!("[b{at}]")).collect::<String>() + "hstack=inputs=7";
        let given = folder.made("hdr.webm", &["-f", "lavfi", "-i", &source, "-vf", "format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv", "-c:v", "libvpx-vp9", "-profile:v", "2", "-b:v", "1M"]);
        let said = Command::new(ffmpeg()).args(["-hide_banner", "-i"]).arg(&given).output().unwrap();
        assert!(seen(&String::from_utf8_lossy(&said.stderr)).unwrap().hdr);
        let (cover, ..) = folder.take(&given, None).unwrap();
        let frames = frames(&folder.0.join("out.mp4"));
        assert_eq!(frames.len(), 10);
        for frame in [&cover.data, &frames[0], &frames[9]] {
            let bar = |at: usize| { let from = (32 * 224 + at * 32 + 16) * 3; [0, 1, 2].map(|part| i32::from(frame[from + part])) };
            let all: Vec<_> = (0..7).map(bar).collect();
            for grey in &all[..4] {
                assert!(grey.iter().all(|one| (5..250).contains(one)) && grey.iter().max().unwrap() - grey.iter().min().unwrap() < 12, "{all:?}");
            }
            assert!(all[..4].windows(2).all(|two| two[1][1] - two[0][1] > 15), "each lighter than the one before: {all:?}");
            for (own, colour) in all[4..].iter().enumerate() {
                assert!((0..3).filter(|part| *part != own).all(|part| colour[own] - colour[part] > 40), "red, green and blue in their places: {all:?}");
            }
        }
        assert!(!folder.kept().hdr);
    }

    #[test]
    fn what_is_no_film_is_said_and_a_damaged_end_too() {
        let folder = Folder::new();
        let still = folder.made("still.png", &["-f", "lavfi", "-i", "color=red:s=64x64", "-frames:v", "1"]);
        assert_eq!(folder.take(&still, None).unwrap_err(), STILL);
        let song = folder.made("song.wav", &["-f", "lavfi", "-i", "sine=duration=1"]);
        assert_eq!(folder.take(&song, None).unwrap_err(), NOT_FILM);
        let words = folder.0.join("words.mp4");
        std::fs::write(&words, b"not a film at all").unwrap();
        assert_eq!(folder.take(&words, None).unwrap_err(), NOT_FILM);
        // [SAFE-032] A list of other files, named as a film: what it named was opened.
        folder.made("other.mp4", &["-f", "lavfi", "-i", "testsrc=s=64x64:r=10:d=1", "-c:v", "libopenh264"]);
        for (name, list) in film::lists::lists_of("other.mp4") {
            let list_of = folder.0.join(name);
            std::fs::write(&list_of, list).unwrap();
            assert_eq!(folder.take(&list_of, None).unwrap_err(), NOT_FILM, "{name}");
        }
        // The second half of the file never came.
        let whole = folder.made("whole.mkv", &["-f", "lavfi", "-i", "testsrc=s=128x96:r=10:d=8", "-c:v", "libvpx-vp9", "-b:v", "1M", "-g", "10"]);
        let bytes = std::fs::read(&whole).unwrap();
        std::fs::write(&whole, &bytes[..bytes.len() / 2]).unwrap();
        let (_, about, Said { short, .. }) = folder.take(&whole, None).unwrap();
        assert_eq!(short, about["seconds"].as_f64());
        assert!(short.unwrap() < 7.0, "{short:?}");
    }

    /// [VIDEO-192] `Cancel` as the film went into the library: the row went away, the film stayed, no word of it.
    #[test]
    fn a_film_that_is_in_cannot_be_stopped_and_that_is_said() {
        let takes = Arc::new(Takes::default());
        let held = |token: &str| {
            let take = takes.begin(token);
            Held { takes: takes.clone(), token: token.into(), take, files: Vec::new() }
        };
        let kept = held("a");
        assert!(kept.take.keep());
        assert!(!takes.stop("a") && !kept.take.stopped());
        drop(kept);
        assert!(!takes.stop("a")); // its answer is on the way still
        let left = held("b");
        assert!(takes.stop("b") && takes.stop("b"));
        assert!(!left.take.keep());
        drop(left);
        assert!(takes.stop("b") && takes.stop("never seen"));
    }

    #[test]
    fn a_film_is_stopped_and_too_large_a_one_is_refused() {
        let folder = Folder::new();
        let given = folder.made("long.webm", &["-f", "lavfi", "-i", "testsrc=s=320x240:r=30:d=20", "-c:v", "libvpx-vp9", "-b:v", "1M", "-cpu-used", "8", "-deadline", "realtime"]);
        let take = Take::default();
        take.stop();
        assert_eq!(take_in(&ffmpeg(), &given, &folder.0.join("out.mp4"), None, &take).unwrap_err(), STOPPED);
        assert!(no_room(&folder.0, 1).is_none());
        // [VIDEO-191] A video that is copied stands twice while it is added; of a beginning, or of a file that is made smaller, one is asked.
        for (name, whole, wanted) in [("a.MP4", true, 80), ("a.mkv", true, 80), ("a.mov", true, 40), ("a.mp4", false, 40), ("a", true, 40)] {
            assert_eq!(room_for(name, 40, whole), wanted, "{name}");
        }
        assert!(no_room(&folder.0, 1 << 60).unwrap().starts_with("There is not enough room for this video: it needs 1073741825.0 GB"));
        // How far it is is told by its token, and nothing once it is over.
        let takes = Arc::new(Takes::default());
        let take = takes.begin("t");
        take.whole.store(200, Ordering::Relaxed);
        take.came.store(50, Ordering::Relaxed);
        assert_eq!(takes.told("t"), json!({"copied": 0.25, "written": 0.0}));
        takes.stop("t");
        assert!(take.stopped());
        let left = folder.0.join("left");
        std::fs::write(&left, b"x").unwrap();
        drop(Held { takes: takes.clone(), token: "t".into(), take, files: vec![left.clone()] });
        assert!(!left.exists());
        assert_eq!(takes.told("t"), json!({"copied": 0, "written": 0}));
    }
}
