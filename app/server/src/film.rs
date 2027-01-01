//! Films written by the ffmpeg shipped with the app (app/ffmpeg.json: an LGPL build, fetched by
//! app/scripts/ffmpeg.mjs): frames of 8-bit RGB piped in raw, out as MP4 (OpenH264), WebM (VP9)
//! or a looping GIF with its own palette.

use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

use crate::pictures::Pixels;

pub const FFMPEG: &str = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
pub const NO_FFMPEG: &str = "The app's ffmpeg is missing, so no video can be saved. Install NyxDiffusion again.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Mp4,
    Webm,
    Gif,
}

impl Format {
    pub fn parse(text: &str) -> Option<Format> {
        match text {
            "mp4" => Some(Format::Mp4),
            "webm" => Some(Format::Webm),
            "gif" => Some(Format::Gif),
            _ => None,
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Format::Mp4 => "mp4",
            Format::Webm => "webm",
            Format::Gif => "gif",
        }
    }
}

/// Frames a second as a film keeps them: 23.976 is 24000/1001. Rounded to a whole number a picture
/// comes twice every 42 seconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rate(u32, u32);

impl Rate {
    pub fn of(fps: f64) -> Rate {
        let near = (fps * 1.001).round();
        if (near / 1.001 - fps).abs() < 0.01 && (fps - fps.round()).abs() > 0.001 {
            Rate(near as u32 * 1000, 1001)
        } else if (fps - fps.round()).abs() <= 0.001 {
            Rate(fps.round() as u32, 1)
        } else {
            Rate((fps * 1000.0).round() as u32, 1000)
        }
    }

    pub fn value(self) -> f64 {
        f64::from(self.0) / f64::from(self.1)
    }

    /// As ffmpeg is told it.
    pub fn told(self) -> String {
        if self.1 == 1 { self.0.to_string() } else { format!("{}/{}", self.0, self.1) }
    }

    /// As the library keeps it: 24, 23.976.
    pub fn wire(self) -> serde_json::Value {
        if self.1 == 1 { self.0.into() } else { ((self.value() * 1000.0).round() / 1000.0).into() }
    }
}

impl From<u32> for Rate {
    fn from(fps: u32) -> Rate {
        Rate(fps, 1)
    }
}

/// The colours of every film written here are BT.709, and the film says so, as the engine's do.
/// Left to itself ffmpeg writes BT.601 and says nothing, and a player takes a film of 720 lines or
/// more for BT.709. To `scale`, then after it.
pub const TO_709: &str = "out_color_matrix=bt709:out_range=tv";
pub const SAYS_709: &str = "format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1:range=tv";

/// Whether the film ffmpeg describes in `said` doesn't tell its colours and is BT.709 to a player,
/// by its 720 lines or more. ffmpeg takes every such film for BT.601.
pub fn guessed_709(said: &str) -> bool {
    static PICTURES: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r": Video: .*?, yuv\w+(?:\(([^)]*)\))?, \d+x(\d+)").expect("a fixed pattern"));
    let Some(found) = said.lines().filter(|line| !line.contains("(attached pic)")).find_map(|line| PICTURES.captures(line)) else { return false };
    let matrix = |word: &str| ["bt709", "bt470bg", "smpte170m", "smpte240m", "fcc", "ycgco", "bt2020nc", "bt2020c"].contains(&word.split('/').next().unwrap_or(""));
    let told = found.get(1).is_some_and(|words| words.as_str().split(", ").any(matrix));
    !told && found[2].parse::<u32>().is_ok_and(|lines| lines >= 720)
}

/// The app's ffmpeg: ffmpeg/bin beside the code once installed, app/ffmpeg/bin of the
/// repository while developing.
pub fn find(code: &Path) -> Option<PathBuf> {
    [code.join("ffmpeg").join("bin").join(FFMPEG), code.join("app").join("ffmpeg").join("bin").join(FFMPEG)]
        .into_iter()
        .find(|path| path.is_file())
}

/// ffmpeg's arguments for frames of `size` at `fps` into `out`.
pub fn arguments(format: Format, size: (u32, u32), fps: Rate, out: &Path) -> Vec<String> {
    let mut args: Vec<String> = ["-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24"].map(String::from).to_vec();
    args.extend(["-s".into(), format!("{}x{}", size.0, size.1), "-r".into(), fps.told(), "-i".into(), "-".into()]);
    // 4:2:0 colour needs an even width and height: a last row or column repeated.
    let even = "pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:color=black,fillborders=right=1:bottom=1:mode=smear".to_string();
    let coloured = format!("{even},scale={TO_709},{SAYS_709}");
    match format {
        Format::Mp4 => {
            let rate = (size.0 as u64 * size.1 as u64 * fps.value().round() as u64 / 5).max(500_000);
            args.extend(["-vf".into(), coloured, "-c:v".into(), "libopenh264".into(), "-b:v".into(), rate.to_string()]);
            args.extend(["-pix_fmt", "yuv420p", "-movflags", "+faststart", "-f", "mp4"].map(String::from));
        }
        Format::Webm => {
            args.extend(["-vf".into(), coloured]);
            args.extend(["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", "-pix_fmt", "yuv420p", "-f", "webm"].map(String::from));
        }
        Format::Gif => {
            args.extend(["-vf", "split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4", "-loop", "0", "-f", "gif"].map(String::from));
        }
    }
    args.push(out.to_string_lossy().into_owned());
    args
}

/// The Windows job object of every ffmpeg started here. The system closes it when the app ends,
/// however it ends, and that ends what is in it.
#[cfg(windows)]
fn job() -> windows_sys::Win32::Foundation::HANDLE {
    use windows_sys::Win32::System::JobObjects as jobs;
    static JOB: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *JOB.get_or_init(|| unsafe {
        let job = jobs::CreateJobObjectW(std::ptr::null(), std::ptr::null());
        let mut limits: jobs::JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = jobs::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        jobs::SetInformationJobObject(job, jobs::JobObjectExtendedLimitInformation, (&raw const limits).cast(), std::mem::size_of_val(&limits) as u32);
        job as usize
    }) as _
}

/// A started ffmpeg that ends with the app: one left running holds its files in the app's folder,
/// and an update then cannot put the new ones there.
#[cfg(windows)]
fn held(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    unsafe { windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(job(), child.as_raw_handle() as _) };
}

#[cfg(not(windows))]
fn held(_child: &Child) {}

/// What ffmpeg is told to say how far it is, line by line on its output; for a run that writes a file.
pub(crate) const TOLD: [&str; 3] = ["-nostats", "-progress", "pipe:1"];

/// So many seconds without any move, and an ffmpeg is taken for stuck. A long film is slow by
/// right: only the lack of a move counts, never the whole time.
pub(crate) const QUIET: u32 = 120;
pub const STALLED: &str = "ffmpeg got stuck on this file: nothing moved for 2 minutes, so it was ended.";

/// Why ffmpeg gave nothing, in words.
pub(crate) fn not_run(error: &std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::TimedOut { STALLED.into() } else { format!("ffmpeg could not start: {error}") }
}

#[derive(Default)]
struct Watched {
    /// Goes up with every move that is seen from here.
    moves: AtomicU64,
    /// The bytes that came through its pipes: its reports come on when it is stuck, and are no move.
    piped: AtomicU64,
    /// Off while ffmpeg waits for us.
    awaited: AtomicBool,
    stalled: AtomicBool,
    over: Mutex<bool>,
    bell: Condvar,
}

/// An ffmpeg watched until this is dropped, and ended when it is stuck. A move is a number of its
/// report that changed, data that came or was taken, or what it reads and writes on the disk.
pub(crate) struct Watch {
    state: Arc<Watched>,
    last: [Vec<u8>; 3],
}

impl Watch {
    pub(crate) fn over(child: &Child, quiet: u32) -> std::io::Result<Watch> {
        let state = Arc::new(Watched { awaited: AtomicBool::new(true), ..Default::default() });
        let (seen, process) = (state.clone(), Process::of(child)?);
        std::thread::spawn(move || {
            let (mut still, mut moves, mut disk) = (0, 0, 0);
            let mut over = seen.over.lock().unwrap_or_else(PoisonError::into_inner);
            while !*over {
                // Seconds counted one by one: a computer that slept has not let them pass.
                over = seen.bell.wait_timeout(over, Duration::from_secs(1)).unwrap_or_else(PoisonError::into_inner).0;
                let now = (seen.moves.load(Ordering::Relaxed), process.bytes().saturating_sub(seen.piped.load(Ordering::Relaxed)));
                // A report may be counted a moment before it is read here.
                if now.0 != moves || now.1 > disk + 4096 || !seen.awaited.load(Ordering::Relaxed) {
                    (still, moves, disk) = (0, now.0, now.1.max(disk));
                } else {
                    still += 1;
                }
                if still >= quiet && !*over {
                    seen.stalled.store(true, Ordering::SeqCst);
                    process.end();
                    return;
                }
            }
        });
        Ok(Watch { state, last: Default::default() })
    }

    pub(crate) fn moved(&self, bytes: usize) {
        self.state.piped.fetch_add(bytes as u64, Ordering::Relaxed);
        self.state.moves.fetch_add(1, Ordering::Relaxed);
    }

    /// A line of its report.
    pub(crate) fn told(&mut self, line: &[u8]) {
        self.state.piped.fetch_add(line.len() as u64, Ordering::Relaxed);
        for (key, last) in [&b"frame="[..], b"out_time_us=", b"total_size="].into_iter().zip(&mut self.last) {
            if line.starts_with(key) && line != &last[..] {
                *last = line.to_vec();
                self.state.moves.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    /// Whether ffmpeg is waited for now, or has to wait for us.
    fn awaited(&self, awaited: bool) {
        self.state.awaited.store(awaited, Ordering::Relaxed);
        self.state.moves.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn stalled(&self) -> bool {
        self.state.stalled.load(Ordering::SeqCst)
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        *self.state.over.lock().unwrap_or_else(PoisonError::into_inner) = true;
        self.state.bell.notify_all();
    }
}

/// A started process as its watch knows it.
struct Process(#[cfg(windows)] std::os::windows::io::OwnedHandle, #[cfg(not(windows))] u32);

impl Process {
    #[cfg(windows)]
    fn of(child: &Child) -> std::io::Result<Process> {
        use std::os::windows::io::AsHandle;
        Ok(Process(child.as_handle().try_clone_to_owned()?))
    }

    #[cfg(not(windows))]
    fn of(child: &Child) -> std::io::Result<Process> {
        Ok(Process(child.id()))
    }

    /// The bytes it read and wrote so far; 0 where the system does not tell.
    #[cfg(windows)]
    fn bytes(&self) -> u64 {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::Threading::{GetProcessIoCounters, IO_COUNTERS};
        let mut count: IO_COUNTERS = unsafe { std::mem::zeroed() };
        // SAFETY: the handle is our own, the structure the one the call fills.
        if unsafe { GetProcessIoCounters(self.0.as_raw_handle() as _, &mut count) } == 0 { 0 } else { count.ReadTransferCount.saturating_add(count.WriteTransferCount) }
    }

    #[cfg(not(windows))]
    fn bytes(&self) -> u64 {
        let said = std::fs::read_to_string(format!("/proc/{}/io", self.0)).unwrap_or_default();
        said.lines().filter_map(|line| line.strip_prefix("rchar: ").or(line.strip_prefix("wchar: "))?.parse::<u64>().ok()).sum()
    }

    #[cfg(windows)]
    fn end(&self) {
        use std::os::windows::io::AsRawHandle;
        // SAFETY: the handle is our own.
        unsafe { windows_sys::Win32::System::Threading::TerminateProcess(self.0.as_raw_handle() as _, 1) };
    }

    #[cfg(not(windows))]
    fn end(&self) {
        let _ = Command::new("kill").args(["-9", &self.0.to_string()]).status();
    }
}

/// The command run to its end (`held`), what it wrote kept; of a run with TOLD its report is not.
/// One that is stuck is ended: an error of the kind TimedOut.
pub(crate) fn finished(command: &mut Command) -> std::io::Result<Output> {
    finished_within(command, QUIET)
}

fn finished_within(command: &mut Command, quiet: u32) -> std::io::Result<Output> {
    let told = command.get_args().any(|one| one == "-progress");
    let mut child = started(command)?;
    let mut watch = Watch::over(&child, quiet)?;
    let (out, wrong) = (child.stdout.take(), child.stderr.take());
    let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
    let state = watch.state.clone();
    std::thread::scope(|scope| {
        let state = state.clone();
        let said = &mut stderr;
        scope.spawn(move || {
            let mut part = [0u8; 4096];
            let Some(mut wrong) = wrong else { return };
            while let Ok(count @ 1..) = wrong.read(&mut part) {
                said.extend_from_slice(&part[..count]);
                state.piped.fetch_add(count as u64, Ordering::Relaxed);
                state.moves.fetch_add(1, Ordering::Relaxed);
            }
        });
        let Some(out) = out else { return };
        let mut out = std::io::BufReader::with_capacity(1 << 16, out);
        let mut line = Vec::new();
        while told && matches!(out.read_until(b'\n', &mut line), Ok(1..)) {
            watch.told(&line);
            line.clear();
        }
        while let Ok(part @ [_, ..]) = out.fill_buf() {
            let count = part.len();
            stdout.extend_from_slice(part);
            out.consume(count);
            watch.moved(count);
        }
    });
    let status = child.wait()?;
    if watch.stalled() {
        return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, STALLED));
    }
    Ok(Output { status, stdout, stderr })
}

/// The command started (`held`), what it says to be read by the caller.
pub(crate) fn started(command: &mut Command) -> std::io::Result<Child> {
    let child = command.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    held(&child);
    Ok(child)
}

/// What ffmpeg is told before a file that came from outside: which kinds of file it may take it for.
/// Before one of the library too.
/// The same list as KINDS of nyxdiffusion/films_in.py.
/// Those that only name other files (playlists of every sort) are not among them: ffmpeg would go
/// and open what they name, wherever that is.
pub(crate) const FROM_OUTSIDE: [&str; 2] = ["-format_whitelist", "\
aac,ac3,ac4,aea,aiff,alaw,amr,amrnb,amrwb,ape,apng,asf,ast,au,av1,avi,avs2,avs3,bink,binka,bmp_pipe,caf,cavsvideo,cdg,cine,\
dds_pipe,dhav,dirac,dnxhd,dsf,dts,dtshd,dv,eac3,evc,exr_pipe,flac,flic,flv,g722,g726,gif,gif_pipe,gsm,gxf,h261,h263,h264,\
hdr_pipe,hevc,iamf,iff,ivf,j2k_pipe,jpeg_pipe,jpegls_pipe,jpegxl_anim,jpegxl_pipe,kux,lc3,libgme,libopenmpt,live_flv,loas,\
m4v,matroska,mjpeg,mjpeg_2000,mlp,mov,mp3,mpc,mpc8,mpeg,mpegts,mpegvideo,mulaw,mxf,nsv,nut,nuv,obu,ogg,oma,osq,pam_pipe,pgm_pipe,\
png_pipe,ppm_pipe,psd_pipe,qcp,qoa,qoi_pipe,rm,roq,sbc,shn,smk,sol,sox,spdif,svs,swf,tak,tiff_pipe,truehd,tta,vc1,vc1test,\
vivo,voc,vqf,vvc,w64,wav,webp_anim,webp_pipe,wsaud,wtv,wv,xa,xwma,yuv4mpegpipe"];

/// The same before a clip of an edit: films of the library are of these kinds. There are up to 50 of
/// them in one command, and the whole list before each is longer than Windows lets a command be.
pub(crate) const FROM_LIBRARY: [&str; 2] = ["-format_whitelist", "mov,matroska"];

pub(crate) fn quiet(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: no console flashes up from the app.
        command.creation_flags(0x0800_0000);
    }
    command
}

/// The frames, all of `size` and RGB, written as a film of `format` at `fps` frames a second.
pub fn write(ffmpeg: &Path, frames: impl IntoIterator<Item = Pixels>, size: (u32, u32), fps: impl Into<Rate>, format: Format, out: &Path) -> Result<usize, String> {
    let fps = fps.into();
    if size.0 == 0 || size.1 == 0 || !(1.0..=120.0).contains(&fps.value()) {
        return Err("A video needs a size and 1 to 120 frames a second.".into());
    }
    if !ffmpeg.is_file() {
        return Err(NO_FFMPEG.into());
    }
    let mut child = quiet(&mut Command::new(ffmpeg))
        .args(arguments(format, size, fps, out))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| not_run(&error))?;
    held(&child);
    let watch = Watch::over(&child, QUIET).map_err(|error| not_run(&error))?;
    watch.awaited(false);
    let mut count = 0;
    let mut wrong = None;
    {
        let mut input = child.stdin.take().ok_or("ffmpeg took no frames.")?;
        for frame in frames {
            if (frame.width, frame.height) != size || frame.channels != 3 {
                wrong = Some(format!("Frame {} is {}x{} with {} channels, not {}x{} RGB.", count + 1, frame.width, frame.height, frame.channels, size.0, size.1));
                break;
            }
            watch.awaited(true);
            let taken = input.write_all(&frame.data);
            watch.awaited(false);
            if taken.is_err() {
                break;
            }
            count += 1;
        }
    }
    watch.awaited(true);
    let done = child.wait_with_output().map_err(|error| format!("ffmpeg did not finish: {error}"))?;
    if watch.stalled() {
        let _ = std::fs::remove_file(out);
        return Err(STALLED.into());
    }
    if let Some(sentence) = wrong {
        let _ = std::fs::remove_file(out);
        return Err(sentence);
    }
    if count == 0 {
        let _ = std::fs::remove_file(out);
        return Err("A video needs at least one frame.".into());
    }
    if !done.status.success() {
        let _ = std::fs::remove_file(out);
        let said = String::from_utf8_lossy(&done.stderr);
        return Err(format!("ffmpeg could not write the film: {}", said.lines().last().unwrap_or("no reason given").trim()));
    }
    Ok(count)
}

/// A film's frames streamed as RGB of `size`, one by one, so a long film is never held whole:
/// `filter` runs first (a scale, `reverse`), then the frames are cropped to `size` (a film of
/// odd size is padded to even). ffmpeg is stopped when the stream is dropped.
pub struct Frames {
    child: Child,
    out: std::process::ChildStdout,
    size: (u32, u32),
    watch: Watch,
}

thread_local! {
    static CUT_OFF: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Whether frames read on this thread ended since the last asking because ffmpeg was stuck: the
/// stream itself only ends, as at the film's end.
pub fn cut_off() -> bool {
    CUT_OFF.take()
}

impl Frames {
    pub fn open(ffmpeg: &Path, film: &Path, filter: &str, size: (u32, u32)) -> Result<Frames, String> {
        if size.0 == 0 || size.1 == 0 {
            return Err("A video needs a size.".into());
        }
        let graph = if filter.is_empty() { String::new() } else { format!("{filter},") };
        let mut child = quiet(&mut Command::new(ffmpeg))
            .args(["-hide_banner", "-loglevel", "error"])
            .args(FROM_OUTSIDE)
            .arg("-i")
            .arg(film)
            .args(["-vf", &format!("{graph}format=rgb24,crop={}:{}:0:0", size.0, size.1), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| not_run(&error))?;
        held(&child);
        let watch = Watch::over(&child, QUIET).map_err(|error| not_run(&error))?;
        watch.awaited(false);
        let out = child.stdout.take().ok_or("ffmpeg gave no frames.")?;
        Ok(Frames { child, out, size, watch })
    }
}

impl Iterator for Frames {
    type Item = Pixels;
    fn next(&mut self) -> Option<Pixels> {
        let mut data = vec![0u8; (self.size.0 * self.size.1 * 3) as usize];
        self.watch.awaited(true);
        let whole = self.out.read_exact(&mut data);
        self.watch.awaited(false);
        if self.watch.stalled() {
            CUT_OFF.set(true);
        }
        whole.ok()?;
        Some(Pixels::new(self.size.0, self.size.1, 3, data))
    }
}

impl Drop for Frames {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The scale of a GIF's pictures: `side` on the long one at most. `guessed`: the film is BT.709
/// without its saying so (`guessed_709`).
pub fn small(side: u32, guessed: bool) -> String {
    let read = if guessed { ":in_color_matrix=bt709" } else { "" };
    format!("scale='if(gte(iw,ih),min({side},iw),-2)':'if(gte(iw,ih),-2,min({side},ih))':flags=lanczos{read}")
}

/// ffmpeg's arguments for a looping GIF of `film`: `side` pixels on its long side at most (never
/// larger than the film), `fps` frames a second, the first `seconds` only when given, in a
/// palette worked out from the film itself. `guessed`: as in `small`.
pub fn gif_arguments(film: &Path, out: &Path, side: u32, fps: u32, seconds: Option<u32>, guessed: bool) -> Vec<String> {
    let scale = small(side, guessed);
    let graph = format!("fps={fps},{scale},split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer");
    let mut args: Vec<String> = ["-hide_banner", "-loglevel", "error", "-y"].into_iter().chain(TOLD).map(String::from).collect();
    if let Some(seconds) = seconds {
        args.extend(["-t".into(), seconds.to_string()]);
    }
    args.extend(FROM_OUTSIDE.map(String::from));
    args.extend(["-i".into(), film.to_string_lossy().into_owned(), "-vf".into(), graph, "-loop".into(), "0".into(), out.to_string_lossy().into_owned()]);
    args
}

/// A GIF of `film` made into `out` (see `gif_arguments`).
pub fn gif(ffmpeg: &Path, film: &Path, out: &Path, side: u32, fps: u32, seconds: Option<u32>, guessed: bool) -> Result<(), String> {
    let done = finished(quiet(&mut Command::new(ffmpeg)).args(gif_arguments(film, out, side, fps, seconds, guessed)).stdin(Stdio::null()));
    match done {
        Ok(done) if done.status.success() && out.is_file() => Ok(()),
        done => {
            let _ = std::fs::remove_file(out);
            Err(done.err().map_or("The GIF could not be made.".into(), |error| not_run(&error)))
        }
    }
}

/// A film's frames read back as RGB of `size` (for checks).
pub fn read(ffmpeg: &Path, film: &Path, size: (u32, u32)) -> Result<Vec<Vec<u8>>, String> {
    let done = finished(quiet(&mut Command::new(ffmpeg))
        .args(["-hide_banner", "-loglevel", "error"])
        .args(FROM_OUTSIDE)
        .arg("-i")
        .arg(film)
        .args(["-vf", &format!("format=rgb24,crop={}:{}:0:0", size.0, size.1), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
        .stdin(Stdio::null()))
        .map_err(|error| not_run(&error))?;
    if !done.status.success() {
        return Err(String::from_utf8_lossy(&done.stderr).trim().to_string());
    }
    let frame = (size.0 * size.1 * 3) as usize;
    Ok(done.stdout.chunks(frame).filter(|chunk| chunk.len() == frame).map(<[u8]>::to_vec).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ffmpeg() -> PathBuf {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..");
        find(&repo).expect("app/ffmpeg is missing: run `node app/scripts/ffmpeg.mjs` first")
    }

    #[cfg(windows)]
    #[test]
    fn shell_020_ffmpeg_ends_with_the_app() {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::*;
        let mut child = quiet(&mut Command::new(ffmpeg())).args(["-loglevel", "error", "-re", "-f", "lavfi", "-i", "color=s=16x16", "-f", "null", "-"]).stdin(Stdio::null()).spawn().unwrap();
        held(&child);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        let mut inside = 0;
        unsafe {
            IsProcessInJob(child.as_raw_handle() as _, job(), &mut inside);
            QueryInformationJobObject(job(), JobObjectExtendedLimitInformation, (&raw mut limits).cast(), std::mem::size_of_val(&limits) as u32, std::ptr::null_mut());
        }
        assert_ne!(inside, 0, "in the job the system closes with the app");
        assert_ne!(limits.BasicLimitInformation.LimitFlags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 0);
        child.kill().unwrap();
        child.wait().unwrap();
    }

    /// Silence with a beep of a 24th of a second in it, one channel.
    pub const BEEP: &str = "aevalsrc='if(between(t,1,1.0416667),0.5*sin(2*PI*1000*(t-1)),0)':s=48000:d=2";

    /// A grey field with a red square that moves right by 4 pixels a frame.
    fn frames(w: u32, h: u32, count: usize) -> Vec<Pixels> {
        (0..count)
            .map(|i| {
                let mut data = vec![90u8; (w * h * 3) as usize];
                for y in 8..24.min(h as usize) {
                    for x in (4 * i)..(4 * i + 16).min(w as usize) {
                        let at = (y * w as usize + x) * 3;
                        data[at..at + 3].copy_from_slice(&[230, 20, 20]);
                    }
                }
                Pixels::new(w, h, 3, data)
            })
            .collect()
    }

    fn scratch(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("nyxd-film-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        folder.join(name)
    }

    /// [VIDEO-208] Stuck is an ffmpeg that does nothing, however long; a slow one goes on past the time.
    #[test]
    fn video_208_a_stuck_ffmpeg_is_ended_and_a_slow_one_is_not() {
        let run = |args: &[&str], most: u32| finished_within(quiet(&mut Command::new(ffmpeg())).args(args).stdin(Stdio::null()), most);
        // The default way of AAC never ends on this sound: its reports come on, the numbers in them stand.
        let stuck = ["-loglevel", "error", "-nostats", "-progress", "pipe:1", "-f", "lavfi", "-i", BEEP, "-c:a", "aac", "-b:a", "192k", "-f", "null", "-"];
        let began = std::time::Instant::now();
        let error = run(&stuck, 3).unwrap_err();
        assert_eq!((error.kind(), not_run(&error).as_str()), (std::io::ErrorKind::TimedOut, STALLED));
        assert!(began.elapsed().as_secs() < 30);
        // Without reports: nothing comes, nothing is read.
        assert!(run(&["-loglevel", "error", "-f", "lavfi", "-i", BEEP, "-c:a", "aac", "-b:a", "192k", "-f", "null", "-"], 3).is_err());
        // Six seconds at the pace they play, two of them allowed without a move.
        for slow in [&["-loglevel", "error", "-nostats", "-progress", "pipe:1", "-re", "-f", "lavfi", "-i", "color=s=16x16:d=6", "-f", "null", "-"][..], &["-loglevel", "error", "-re", "-f", "lavfi", "-i", "color=s=640x360:d=6", "-f", "rawvideo", "-"]] {
            let done = run(slow, 2).unwrap();
            assert!(done.status.success());
            assert_eq!(done.stdout.is_empty(), slow.contains(&"-progress"));
        }
    }

    #[test]
    fn formats_written_and_read_back() {
        let ffmpeg = ffmpeg();
        for (format, magic, odd) in [(Format::Mp4, &b"ftyp"[..], (63, 47)), (Format::Webm, &[0x1A, 0x45, 0xDF, 0xA3][..], (64, 48)), (Format::Gif, &b"GIF89a"[..], (63, 47))] {
            for size in [(64u32, 48u32), odd] {
                let out = scratch(&format!("film-{}x{}.{}", size.0, size.1, format.extension()));
                assert_eq!(write(&ffmpeg, frames(size.0, size.1, 12), size, 12, format, &out), Ok(12), "{format:?}");
                let bytes = std::fs::read(&out).unwrap();
                let at = if format == Format::Mp4 { 4 } else { 0 };
                assert_eq!(&bytes[at..at + magic.len()], magic, "{format:?}");
                let back = read(&ffmpeg, &out, size).unwrap();
                assert_eq!(back.len(), 12, "{format:?} {size:?}");
                // The square is red and moves; the field stays grey (within the codec's loss).
                for (i, frame) in back.iter().enumerate() {
                    let px = |x: usize, y: usize| &frame[(y * size.0 as usize + x) * 3..(y * size.0 as usize + x) * 3 + 3];
                    let red = px(4 * i + 8, 16);
                    assert!(red[0] > 160 && red[1] < 90 && red[2] < 90, "{format:?} frame {i}: {red:?}");
                    let grey = px(size.0 as usize - 3, size.1 as usize - 3);
                    assert!(grey.iter().all(|v| (*v as i32 - 90).abs() < 25), "{format:?} frame {i}: {grey:?}");
                }
                std::fs::remove_file(&out).unwrap();
            }
        }
    }

    #[test]
    fn video_205_a_rate_is_kept_as_it_is() {
        for (fps, told, wire) in [(24.0, "24", 24.0), (23.976, "24000/1001", 23.976), (23.98, "24000/1001", 23.976), (29.97, "30000/1001", 29.97), (59.94, "60000/1001", 59.94), (12.5, "12500/1000", 12.5), (16.0, "16", 16.0), (120.0, "120", 120.0)] {
            let rate = Rate::of(fps);
            assert_eq!((rate.told().as_str(), rate.wire().as_f64()), (told, Some(wire)));
            assert!((rate.value() - wire).abs() < 0.001);
        }
        assert_eq!(Rate::of(24.0), 24.into());
    }

    #[test]
    fn video_200_what_a_film_says_of_its_colours() {
        let said = |pixels: &str, size: &str| guessed_709(&format!("  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), {pixels}, {size} [SAR 1:1 DAR 16:9], 96 kb/s, 24 fps\n"));
        for (pixels, size, guessed) in [
            ("yuv420p(progressive)", "1920x1080", true),
            ("yuv420p", "1280x720", true),
            ("yuv420p(tv, progressive)", "720x1280", true),
            ("yuv420p(tv, unknown/bt709/bt709, progressive)", "1280x720", true),
            ("yuv420p(progressive)", "1080x608", false),
            ("yuv420p(tv, bt709, progressive)", "1920x1080", false),
            ("yuv420p(tv, bt709/bt709/iec61966-2-1, progressive)", "1920x1080", false),
            ("yuvj420p(pc, bt470bg/unknown/unknown, progressive)", "1920x1080", false),
        ] {
            assert_eq!(said(pixels, size), guessed, "{pixels} {size}");
        }
        assert!(!guessed_709("  Stream #0:0: Audio: flac, 48000 Hz\n  Stream #0:1: Video: mjpeg, yuvj420p(pc), 1000x1000 (attached pic)\n"));
        assert!(!guessed_709(""));
    }

    #[test]
    fn safe_035_a_list_in_the_library_is_not_a_film() {
        // [SAFE-035] A film of the library is read as strictly as one brought in.
        let ffmpeg = ffmpeg();
        let film = scratch("listed.mp4");
        write(&ffmpeg, frames(64, 64, 12), (64, 64), 12, Format::Mp4, &film).unwrap();
        let out = scratch("from-a-list");
        let made = |args: Vec<String>, out: &Path| {
            let _ = std::fs::remove_file(out);
            finished(quiet(&mut Command::new(&ffmpeg)).args(args).stdin(Stdio::null())).unwrap().status.success()
        };
        let ways = |source: &Path| {
            let [gif_out, webm] = ["gif", "webm"].map(|kind| out.with_extension(kind));
            let mut open = Vec::new();
            if gif(&ffmpeg, source, &gif_out, 32, 12, None, false).is_ok() {
                open.push("gif");
            }
            if Frames::open(&ffmpeg, source, "", (64, 64)).unwrap().next().is_some() {
                open.push("frames");
            }
            if read(&ffmpeg, source, (64, 64)).is_ok_and(|frames| !frames.is_empty()) {
                open.push("read");
            }
            if made(crate::cutting::webm_arguments(source, &webm), &webm) {
                open.push("webm");
            }
            open
        };
        assert_eq!(ways(&film), ["gif", "frames", "read", "webm"]);
        for (name, list) in lists::lists_of("listed.mp4") {
            let source = scratch(name);
            std::fs::write(&source, list).unwrap();
            assert_eq!(ways(&source), Vec::<&str>::new(), "{name}");
        }
    }

    #[test]
    fn refusals() {
        let ffmpeg = ffmpeg();
        let out = scratch("refused.mp4");
        assert_eq!(write(Path::new("nowhere/ffmpeg.exe"), frames(32, 32, 2), (32, 32), 12, Format::Mp4, &out), Err(NO_FFMPEG.into()));
        assert!(write(&ffmpeg, frames(32, 32, 2), (32, 32), 0, Format::Mp4, &out).is_err());
        assert!(write(&ffmpeg, frames(32, 32, 2), (32, 32), 121, Format::Mp4, &out).is_err());
        assert!(write(&ffmpeg, frames(32, 32, 2), (0, 32), 12, Format::Mp4, &out).is_err());
        assert_eq!(write(&ffmpeg, Vec::new(), (32, 32), 12, Format::Mp4, &out), Err("A video needs at least one frame.".into()));
        let mut mixed = frames(32, 32, 3);
        mixed[1] = Pixels::new(16, 16, 3, vec![0; 16 * 16 * 3]);
        assert_eq!(write(&ffmpeg, mixed, (32, 32), 12, Format::Mp4, &out), Err("Frame 2 is 16x16 with 3 channels, not 32x32 RGB.".into()));
        assert!(!out.exists());
        let alpha = vec![Pixels::new(32, 32, 4, vec![0; 32 * 32 * 4])];
        assert_eq!(write(&ffmpeg, alpha, (32, 32), 12, Format::Gif, &out), Err("Frame 1 is 32x32 with 4 channels, not 32x32 RGB.".into()));
        assert_eq!(Format::parse("webm"), Some(Format::Webm));
        assert_eq!(Format::parse("MP4"), None);
        assert_eq!(Format::parse("mov"), None);
    }
}

#[cfg(test)]
pub(crate) mod lists {
    /// Lists of two sorts that name another film beside them, under the name of a film.
    pub fn lists_of(other: &str) -> [(&'static str, String); 2] {
        let dash = format!(r#"<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" mediaPresentationDuration="PT1S" minBufferTime="PT1S"><Period id="0" duration="PT1S"><AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="1" bandwidth="100000" codecs="avc1.42E01E" width="64" height="64"><BaseURL>{other}</BaseURL></Representation></AdaptationSet></Period></MPD>"#);
        [("dash.mp4", dash), ("concat.mp4", format!("ffconcat version 1.0\nfile {other}\n"))]
    }
}
