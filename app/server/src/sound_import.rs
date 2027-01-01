//! A sound from outside taken into the library (POST /sounds/import): any file the bundled
//! ffmpeg reads (a song, a voice recorded on a phone, the sound of a film) kept as a .flac with
//! a picture of its loudness, as the Audio station keeps the sounds it makes
//! (nyxdiffusion/audio.py `waveform`), on a sheet of its own.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use regex::Regex;
use serde_json::{json, Value};

use crate::film;
use crate::pictures::Pixels;

/// The largest file taken in.
pub const MAX_SOUND: usize = 256 * 1024 * 1024;
/// Said of a file with no sound ffmpeg can read.
pub const NOT_SOUND: &str = "That file has no sound that can be read.";
/// The rate the loudness picture is read at: enough for a picture 1024 wide.
pub const READ_RATE: u32 = 8000;

/// ffmpeg's arguments that write the first sound of `input` as a .flac, pictures left out.
pub fn flac_arguments(input: &Path, out: &Path) -> Vec<String> {
    let mut arguments: Vec<String> = ["-v", "error", "-y"].iter().chain(&crate::film::FROM_OUTSIDE).chain(&["-i"]).map(|one| one.to_string()).collect();
    arguments.push(input.to_string_lossy().into_owned());
    arguments.extend(["-vn", "-map", "0:a:0", "-c:a", "flac"].iter().map(|one| one.to_string()));
    arguments.push(out.to_string_lossy().into_owned());
    arguments
}

/// ffmpeg's arguments that read a sound as 16-bit samples, the channels mixed, at READ_RATE.
pub fn samples_arguments(sound: &Path) -> Vec<String> {
    let mut arguments: Vec<String> = ["-v", "error"].iter().chain(&crate::film::FROM_OUTSIDE).chain(&["-i"]).map(|one| one.to_string()).collect();
    arguments.push(sound.to_string_lossy().into_owned());
    arguments.extend(["-f", "s16le", "-ac", "1", "-ar", &READ_RATE.to_string(), "-"].iter().map(|one| one.to_string()));
    arguments
}

/// (rate, channels) of the first sound in what `ffmpeg -i` says of a file; None without one.
pub fn stream_of(said: &str) -> Option<(u32, u32)> {
    let found = Regex::new(r"Audio: [^,\n]+, (\d+) Hz, ([^,\n]+)").expect("a fixed pattern").captures(said)?;
    let rate: u32 = found[1].parse().ok()?;
    let layout = found[2].trim();
    let channels = match layout {
        "mono" => 1,
        "stereo" => 2,
        "2.1" | "3.0" => 3,
        "quad" | "4.0" => 4,
        "5.0" | "5.0(side)" => 5,
        "5.1" | "5.1(side)" => 6,
        "7.1" => 8,
        other => other.split_whitespace().next().and_then(|count| count.parse().ok()).unwrap_or(2),
    };
    Some((rate, channels))
}

/// The picture of a sound: its loudness over time, a bar as high as the loudest sample of each
/// column, around the middle (as nyxdiffusion/audio.py `waveform` draws it).
pub fn waveform(samples: &[i16], width: u32, height: u32) -> Pixels {
    let (w, h) = (width as usize, height as usize);
    let mut data = vec![0u8; w * h * 3];
    let paint = |data: &mut Vec<u8>, x: usize, y: usize, colour: [u8; 3]| {
        if x < w && y < h {
            let at = (y * w + x) * 3;
            data[at..at + 3].copy_from_slice(&colour);
        }
    };
    for x in 0..w {
        for y in 0..h {
            paint(&mut data, x, y, [24, 24, 28]);
        }
    }
    let middle = h as f64 / 2.0;
    for x in 0..w {
        paint(&mut data, x, middle as usize, [60, 60, 68]);
    }
    let peak = samples.iter().map(|one| (*one as i32).unsigned_abs()).max().unwrap_or(0).max(1) as f64;
    if !samples.is_empty() {
        for x in 0..w {
            // The samples split into `width` columns as numpy's array_split splits them.
            let (start, end) = (x * samples.len() / w, (x + 1) * samples.len() / w);
            if start >= end {
                continue;
            }
            let loudest = samples[start..end].iter().map(|one| (*one as i32).unsigned_abs()).max().unwrap_or(0) as f64;
            let reach = loudest / peak * (middle - 8.0);
            let (top, bottom) = ((middle - reach).round().max(0.0) as usize, (middle + reach.max(1.0)).round() as usize);
            for y in top..=bottom.min(h - 1) {
                paint(&mut data, x, y, [214, 214, 224]);
            }
        }
    }
    Pixels { width, height, channels: 3, data }
}

/// A file's sound written as a .flac at `out`, with its picture and what the library keeps of
/// it ({"seconds", "rate", "channels"}). The error said to the page, or NOT_SOUND.
pub fn take_in(ffmpeg: &Path, data: &[u8], out: &Path) -> Result<(Pixels, Value), String> {
    let given = std::env::temp_dir().join(format!("nyxd-sound-{}", crate::library::token()));
    std::fs::write(&given, data).map_err(|error| error.to_string())?;
    let done = convert(ffmpeg, &given, out);
    let _ = std::fs::remove_file(&given);
    if done.is_err() {
        let _ = std::fs::remove_file(out);
    }
    done
}

fn convert(ffmpeg: &Path, given: &Path, out: &Path) -> Result<(Pixels, Value), String> {
    let written = film::finished(film::quiet(&mut Command::new(ffmpeg)).args(film::TOLD).args(flac_arguments(given, out)).stdin(Stdio::null())).map_err(|error| error.to_string())?;
    if !written.status.success() || !out.is_file() {
        return Err(NOT_SOUND.into());
    }
    let said = film::finished(film::quiet(&mut Command::new(ffmpeg)).args(["-hide_banner", "-i"]).arg(out).stdin(Stdio::null())).map_err(|error| error.to_string())?;
    let (rate, channels) = stream_of(&String::from_utf8_lossy(&said.stderr)).ok_or(NOT_SOUND)?;
    let read = film::finished(film::quiet(&mut Command::new(ffmpeg)).args(samples_arguments(out)).stdin(Stdio::null())).map_err(|error| error.to_string())?;
    if !read.status.success() {
        return Err(NOT_SOUND.into());
    }
    let samples: Vec<i16> = read.stdout.as_chunks::<2>().0.iter().map(|pair| i16::from_le_bytes(*pair)).collect();
    if samples.is_empty() {
        return Err(NOT_SOUND.into());
    }
    let seconds = (samples.len() as f64 / READ_RATE as f64 * 100.0).round() / 100.0;
    Ok((waveform(&samples, 1024, 256), json!({"seconds": seconds, "rate": rate, "channels": channels})))
}

/// The words an imported sound stands by: its file's name without the ending.
pub fn words_of(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let stem = match base.rfind('.') {
        Some(at) if at > 0 => &base[..at],
        _ => base,
    };
    stem.chars().take(200).collect()
}

/// Where a sound being taken in is written before the library keeps it.
pub fn making_path(data: &Path) -> PathBuf {
    data.join("images").join(format!("{}.making.flac", crate::library::token()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stream_is_read_from_what_ffmpeg_says() {
        let said = "Input #0, flac, from 'x.flac':\n  Duration: 00:00:02.00\n  Stream #0:0: Audio: flac, 48000 Hz, stereo, s16\n";
        assert_eq!(stream_of(said), Some((48000, 2)));
        assert_eq!(stream_of("Stream #0:0: Audio: flac, 16000 Hz, mono, s16"), Some((16000, 1)));
        assert_eq!(stream_of("Stream #0:1(und): Audio: aac (LC), 44100 Hz, 5.1, fltp"), Some((44100, 6)));
        assert_eq!(stream_of("Stream #0:0: Audio: flac, 22050 Hz, 3 channels, s16"), Some((22050, 3)));
        assert_eq!(stream_of("Stream #0:0: Video: h264, yuv420p, 640x480"), None);
        assert_eq!(stream_of(""), None);
    }

    #[test]
    fn the_picture_of_a_sound() {
        let silent = waveform(&[], 16, 16);
        assert_eq!((silent.width, silent.height, silent.data.len()), (16, 16, 16 * 16 * 3));
        assert_eq!(&silent.data[0..3], &[24, 24, 28]);
        assert_eq!(&silent.data[(8 * 16) * 3..(8 * 16) * 3 + 3], &[60, 60, 68]); // the middle line
        // Loud at the end, quiet at the start: the last column reaches the top margin, the first
        // only the middle.
        let samples: Vec<i16> = (0..1600).map(|at| ((at * 20) as i16) * if at % 2 == 0 { 1 } else { -1 }).collect();
        let picture = waveform(&samples, 16, 64);
        let at = |x: usize, y: usize| &picture.data[(y * 16 + x) * 3..(y * 16 + x) * 3 + 3];
        assert_eq!(at(15, 32 - 24), &[214, 214, 224]);
        assert_eq!(at(15, 32 + 24), &[214, 214, 224]);
        assert_eq!(at(15, 2), &[24, 24, 28]);
        assert_eq!(at(0, 32 - 4), &[24, 24, 28]);
        assert_eq!(at(0, 32), &[214, 214, 224]);
        // The loudest is measured either way from the middle: a sound below it only reaches the
        // margin too, no higher.
        let low = waveform(&[-20000; 64], 4, 64);
        let at = |x: usize, y: usize| &low.data[(y * 4 + x) * 3..(y * 4 + x) * 3 + 3];
        assert_eq!(at(0, 8), &[214, 214, 224]);
        assert_eq!(at(0, 7), &[24, 24, 28]);
    }

    #[test]
    fn the_words_of_a_file() {
        assert_eq!(words_of("my voice.m4a"), "my voice");
        assert_eq!(words_of("C:\\sounds\\song.final.mp3"), "song.final");
        assert_eq!(words_of(".hidden"), ".hidden");
        assert_eq!(words_of("plain"), "plain");
        assert_eq!(words_of(&"a".repeat(300)).len(), 200);
    }

    fn ffmpeg() -> PathBuf {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..");
        crate::film::find(&repo).expect("app/ffmpeg is missing: run `node app/scripts/ffmpeg.mjs` first")
    }

    /// A file ffmpeg writes from its own sources: `source` an lavfi graph, `ending` the format.
    fn made(source: &str, extra: &[&str], ending: &str) -> Vec<u8> {
        let out = std::env::temp_dir().join(format!("nyxd-sound-test-{}.{ending}", crate::library::token()));
        let mut command = Command::new(ffmpeg());
        command.args(["-v", "error", "-y", "-f", "lavfi", "-i", source]).args(extra).arg(&out);
        assert!(command.status().unwrap().success());
        let data = std::fs::read(&out).unwrap();
        let _ = std::fs::remove_file(&out);
        data
    }

    #[test]
    fn a_sound_is_taken_in_from_any_file_ffmpeg_reads() {
        let out = std::env::temp_dir().join(format!("nyxd-sound-test-{}.flac", crate::library::token()));
        // The samples of a file, left and right in turn.
        let heard = |file: &Path| Command::new(ffmpeg()).args(["-v", "error", "-i"]).arg(file).args(["-f", "s16le", "-ac", "2", "-"]).output().unwrap().stdout;
        // A wav: two seconds, 22050 Hz, one tone on the left and another on the right.
        let wav = made("aevalsrc=0.6*sin(2*PI*440*t)|0.3*sin(2*PI*880*t):s=22050:d=2", &["-c:a", "pcm_s16le"], "wav");
        let (picture, about) = take_in(&ffmpeg(), &wav, &out).unwrap();
        // Kept without loss: every sample, each on its own side.
        let given = out.with_extension("given.wav");
        std::fs::write(&given, &wav).unwrap();
        let (before, after) = (heard(&given), heard(&out));
        let _ = std::fs::remove_file(&given);
        assert_eq!(after.len(), 2 * 22050 * 2 * 2);
        assert!(after == before, "the sound kept is not the one given");
        let loudest = |side: usize| after.as_chunks::<4>().0.iter().map(|both| i16::from_le_bytes([both[side * 2], both[side * 2 + 1]]).unsigned_abs()).max().unwrap();
        assert!((19000..20000).contains(&loudest(0)) && (9500..10000).contains(&loudest(1)), "{} {}", loudest(0), loudest(1));
        assert_eq!(about, json!({"seconds": 2.0, "rate": 22050, "channels": 2}));
        assert_eq!((picture.width, picture.height), (1024, 256));
        assert_eq!(&std::fs::read(&out).unwrap()[..4], b"fLaC");
        let _ = std::fs::remove_file(&out);
        // The length to a hundredth of a second.
        let short = made("sine=sample_rate=8000:duration=0.4567", &[], "wav");
        assert_eq!(take_in(&ffmpeg(), &short, &out).unwrap().1["seconds"], json!(0.46));
        let _ = std::fs::remove_file(&out);
        // A sound of no length: written by ffmpeg, then refused, and its .flac taken away.
        let empty = made("anullsrc=sample_rate=8000:channel_layout=mono", &["-t", "0"], "wav");
        assert_eq!(take_in(&ffmpeg(), &empty, &out).unwrap_err(), NOT_SOUND);
        assert!(!out.exists());
        // A film with sound: its sound, the pictures left out.
        let film = made("testsrc=size=64x64:rate=8:duration=1", &["-f", "lavfi", "-i", "sine=duration=1", "-shortest", "-c:v", "libopenh264", "-pix_fmt", "yuv420p", "-c:a", "aac"], "mp4");
        let (_, about) = take_in(&ffmpeg(), &film, &out).unwrap();
        assert_eq!(about["channels"], json!(1));
        assert!((about["seconds"].as_f64().unwrap() - 1.0).abs() < 0.1, "{about}");
        let _ = std::fs::remove_file(&out);
        // A film without sound, a picture and plain bytes: refused, nothing left behind.
        let silent = made("testsrc=size=64x64:rate=8:duration=1", &["-c:v", "libopenh264", "-pix_fmt", "yuv420p"], "mp4");
        for data in [silent, b"not a sound at all".to_vec(), made("color=c=red:size=8x8", &["-frames:v", "1"], "png")] {
            assert_eq!(take_in(&ffmpeg(), &data, &out).unwrap_err(), NOT_SOUND);
            assert!(!out.exists());
        }
        // [SAFE-032] A list of other files: what it named was opened.
        let other = std::env::temp_dir().join(format!("nyxd-other-{}.mp4", crate::library::token()));
        std::fs::write(&other, &film).unwrap();
        for (name, list) in crate::film::lists::lists_of(&other.file_name().unwrap().to_string_lossy()) {
            assert_eq!(take_in(&ffmpeg(), list.as_bytes(), &out).unwrap_err(), NOT_SOUND, "{name}");
        }
        let _ = std::fs::remove_file(&other);
    }

    #[test]
    fn the_arguments_for_ffmpeg() {
        let made = flac_arguments(Path::new("in"), Path::new("out.flac"));
        let [told, kinds] = crate::film::FROM_OUTSIDE;
        assert_eq!(made, ["-v", "error", "-y", told, kinds, "-i", "in", "-vn", "-map", "0:a:0", "-c:a", "flac", "out.flac"]);
        let read = samples_arguments(Path::new("s.flac"));
        assert_eq!(read, ["-v", "error", told, kinds, "-i", "s.flac", "-f", "s16le", "-ac", "1", "-ar", "8000", "-"]);
    }
}
