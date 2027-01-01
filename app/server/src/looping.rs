//! Seamless loops made from a film, for avatars and previews: the film's last frames blended
//! into its first at the end that matches them best, or the film played forward and back.
//!
//! A blended loop of `length` frames with a blend of `k` starts at frame k of the film: frames
//! k .. length go out as they are, then each frame j < k of the film's head is laid over the
//! frame `length + j` of its tail, more of the head as j grows. The last frame out is then all
//! but the film's frame k - 1, and the first is frame k: the loop has no seam. Only the head's
//! k frames are held while the film streams through.

use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{json, Value};

use crate::cutting;

use crate::film::{self, Rate};
use crate::pictures::Pixels;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    Blend,
    Bounce,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    pub how: How,
    /// Seconds of the blend, 0.2 to 2.
    pub blend: f32,
    /// Whether the end is the one that matches the start best, not the film's own.
    pub trim: bool,
}

pub const TOO_SHORT: &str = "This video is too short to loop with a blend that long.";
pub const ALREADY: &str = "This video already loops.";

/// The settings asked, checked; what is not given takes its usual value.
pub fn clean(given: Option<&Value>) -> Result<Settings, String> {
    let empty = serde_json::Map::new();
    let given = match given {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(given)) => given,
        Some(_) => return Err("Loop settings: method, blend and trim.".into()),
    };
    let how = match given.get("how").map(Value::as_str) {
        None | Some(Some("blend")) => How::Blend,
        Some(Some("bounce")) => How::Bounce,
        _ => return Err("A loop is made by blend or by bounce.".into()),
    };
    let blend = match given.get("blend") {
        None => 0.5,
        Some(value) => match value.as_f64() {
            Some(seconds) if (0.2..=2.0).contains(&seconds) => seconds as f32,
            _ => return Err("The blend is 0.2 to 2 seconds.".into()),
        },
    };
    let trim = match given.get("trim") {
        None => true,
        Some(Value::Bool(trim)) => *trim,
        Some(_) => return Err("Trim is true or false.".into()),
    };
    Ok(Settings { how, blend, trim })
}

impl Settings {
    pub fn wire(&self) -> Value {
        json!({"how": if self.how == How::Blend { "blend" } else { "bounce" }, "blend": self.blend, "trim": self.trim})
    }
}

/// How a blended loop is cut: its length in frames and how many of them are blended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cut {
    pub length: usize,
    pub blend: usize,
}

/// How far apart two small frames are: the mean difference of their values, 0 to 255.
fn apart(a: &[u8], b: &[u8]) -> f32 {
    a.iter().zip(b).map(|(x, y)| (i32::from(*x) - i32::from(*y)).unsigned_abs()).sum::<u32>() as f32 / a.len().max(1) as f32
}

/// The cut of a blended loop of the film whose small frames are `small`, at `fps`. The loop
/// keeps at least half the film; with `trim`, its end is the one whose tail looks most like
/// the head it is blended into (a longer loop wins a near tie), else the film's own end.
pub fn cut(small: &[Vec<u8>], fps: impl Into<Rate>, settings: &Settings) -> Result<Cut, String> {
    let count = small.len();
    let blend = ((f64::from(settings.blend) * fps.into().value()).round() as usize).max(1);
    let shortest = (2 * blend).max(count.div_ceil(2));
    if count < blend + shortest {
        return Err(TOO_SHORT.into());
    }
    let longest = count - blend;
    if !settings.trim {
        return Ok(Cut { length: longest, blend });
    }
    let cost = |length: usize| {
        let seam = (0..blend).map(|j| apart(&small[length + j], &small[j])).sum::<f32>() / blend as f32;
        // A shorter loop must be clearly better: a tenth more for the shortest.
        seam * (1.0 + 0.1 * (longest - length) as f32 / longest as f32)
    };
    let length = (shortest..=longest).min_by(|a, b| cost(*a).total_cmp(&cost(*b)).then(b.cmp(a))).unwrap_or(longest);
    Ok(Cut { length, blend })
}

/// Frame `tail` with frame `head` laid over it by `share` (0 to 1).
fn mix(tail: &Pixels, head: &Pixels, share: f32) -> Pixels {
    let data = tail.data.iter().zip(&head.data).map(|(t, h)| (f32::from(*t) + (f32::from(*h) - f32::from(*t)) * share).round() as u8).collect();
    Pixels::new(tail.width, tail.height, tail.channels, data)
}

/// The frames of a blended loop, from the film's frames as they stream: see the module's note.
pub fn blended(film: impl Iterator<Item = Pixels>, cut: Cut) -> impl Iterator<Item = Pixels> {
    let mut head: Vec<Pixels> = Vec::with_capacity(cut.blend);
    film.take(cut.length + cut.blend).enumerate().filter_map(move |(i, frame)| {
        if i < cut.blend {
            head.push(frame);
            None
        } else if i < cut.length {
            Some(frame)
        } else {
            let j = i - cut.length;
            // Smooth in and out: the blend's middle moves fastest.
            let x = (j + 1) as f32 / (cut.blend + 1) as f32;
            Some(mix(&frame, &head[j], x * x * (3.0 - 2.0 * x)))
        }
    })
}

/// The sound of `film` put under the blended loop at `pictures`, cut and blended as its frames were.
pub fn sounded(ffmpeg: &Path, film: &Path, cut: Cut, fps: Rate, pictures: &Path) -> Result<(), String> {
    let at = |frames: usize| cutting::trimmed(frames as f64 / fps.value());
    let (head, end) = (at(cut.blend), at(cut.length + cut.blend));
    let graph = format!(
        "[1:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration={end},asplit[a][b];\
         [a]atrim=start={head},asetpts=PTS-STARTPTS[body];[b]atrim=duration={head}[head];[body][head]acrossfade=d={head}[aout]"
    );
    let out = pictures.with_extension("sound.mp4");
    let done = film::finished(
        film::quiet(&mut Command::new(ffmpeg))
            .args(film::TOLD)
            .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
            .arg(pictures)
            .args(film::FROM_LIBRARY)
            .arg("-i")
            .arg(film)
            .args(["-filter_complex", &graph, "-map", "0:v", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-f", "mp4"])
            .arg(&out)
            .stdin(Stdio::null()),
    );
    let stuck = done.as_ref().is_err_and(|error| error.kind() == std::io::ErrorKind::TimedOut);
    let whole = done.is_ok_and(|done| done.status.success()) && std::fs::rename(&out, pictures).is_ok();
    if !whole {
        let _ = std::fs::remove_file(&out);
        return Err(if stuck { film::STALLED } else { "The sound of the loop could not be written." }.into());
    }
    Ok(())
}

/// The frames of a loop played forward and back: the film, then the film reversed without its
/// last and first frames, which would show twice at the turns.
pub fn bounced(forward: impl Iterator<Item = Pixels>, backward: impl Iterator<Item = Pixels>) -> impl Iterator<Item = Pixels> {
    let mut back = backward.skip(1).peekable();
    forward.chain(std::iter::from_fn(move || {
        let frame = back.next()?;
        // The film's first frame is the last one back: left out.
        back.peek().is_some().then_some(frame)
    }))
}

/// The parts a film of `count` frames is read backwards in, the last first: (from, to). Reading
/// backwards holds a whole part in memory, so a part is `most` frames.
pub fn parts_back(count: usize, most: usize) -> Vec<(usize, usize)> {
    let most = most.max(1);
    (0..count.div_ceil(most)).map(|at| (count - at * most).saturating_sub(most)..count - at * most).map(|part| (part.start, part.end)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_023_a_long_film_is_read_backwards_in_parts() {
        assert_eq!(parts_back(10, 4), [(6, 10), (2, 6), (0, 2)]);
        assert_eq!(parts_back(4, 4), [(0, 4)]);
        assert_eq!(parts_back(0, 4), []);
        assert_eq!(parts_back(2, 0), [(1, 2), (0, 1)]);
    }

    /// A film whose frame i is all of value `values[i]`.
    fn film(values: &[u8]) -> Vec<Pixels> {
        values.iter().map(|value| Pixels::new(2, 1, 3, vec![*value; 6])).collect()
    }

    fn values(frames: impl Iterator<Item = Pixels>) -> Vec<u8> {
        frames.map(|frame| frame.data[0]).collect()
    }

    fn small(values: &[u8]) -> Vec<Vec<u8>> {
        values.iter().map(|value| vec![*value; 4]).collect()
    }

    #[test]
    fn settings_checked() {
        assert_eq!(clean(None).unwrap(), Settings { how: How::Blend, blend: 0.5, trim: true });
        let given = json!({"how": "bounce", "blend": 2, "trim": false});
        assert_eq!(clean(Some(&given)).unwrap(), Settings { how: How::Bounce, blend: 2.0, trim: false });
        assert_eq!(clean(Some(&json!({"blend": 0.2}))).unwrap().blend, 0.2);
        for (given, why) in [
            (json!({"how": "spin"}), "A loop is made by blend or by bounce."),
            (json!({"how": 3}), "A loop is made by blend or by bounce."),
            (json!({"blend": 0.1}), "The blend is 0.2 to 2 seconds."),
            (json!({"blend": 2.5}), "The blend is 0.2 to 2 seconds."),
            (json!({"blend": "1"}), "The blend is 0.2 to 2 seconds."),
            (json!({"trim": "yes"}), "Trim is true or false."),
            (json!([1]), "Loop settings: method, blend and trim."),
        ] {
            assert_eq!(clean(Some(&given)).unwrap_err(), why, "{given}");
        }
        assert_eq!(Settings { how: How::Bounce, blend: 1.0, trim: false }.wire(), json!({"how": "bounce", "blend": 1.0, "trim": false}));
    }

    #[test]
    fn the_cut_is_where_the_tail_meets_the_head() {
        // A film that comes back to its start at frame 14 and drifts away after.
        let values: Vec<u8> = (0..20).map(|i| [10, 20, 30, 40, 50, 60, 70, 80, 70, 60, 50, 40, 30, 20, 10, 20, 30, 40, 90, 99][i]).collect();
        let settings = Settings { how: How::Blend, blend: 0.1, trim: true };
        // fps 20 and 0.1 s: a blend of 2 frames.
        assert_eq!(cut(&small(&values), 20u32, &settings).unwrap(), Cut { length: 14, blend: 2 });
        // Without trim the film's own end.
        assert_eq!(cut(&small(&values), 20u32, &Settings { trim: false, ..settings }).unwrap(), Cut { length: 18, blend: 2 });
        // A still film: every end is as good, and the longest wins.
        assert_eq!(cut(&small(&[50; 30]), 10, &Settings { blend: 0.5, ..settings }).unwrap(), Cut { length: 25, blend: 5 });
        // At least half the film is kept, even when an earlier end matches better.
        let early: Vec<u8> = (0..20).map(|i| if i == 4 || i == 5 { 0 } else { 10 * i as u8 }).collect();
        assert!(cut(&small(&early), 20u32, &settings).unwrap().length >= 10);
    }

    #[test]
    fn a_near_tie_goes_to_the_longer_loop_but_a_clear_win_to_the_shorter() {
        // Ends at 12 and 18 equally good: the longer wins.
        let mut values = vec![200u8; 22];
        values[0] = 0;
        values[1] = 0;
        values[12] = 2;
        values[13] = 2;
        values[18] = 2;
        values[19] = 2;
        let settings = Settings { how: How::Blend, blend: 0.1, trim: true };
        assert_eq!(cut(&small(&values), 20u32, &settings).unwrap().length, 18);
        // A little better at 12 (2 %; the shorter pays 4 %, the longer 1 %): still the longer.
        values[12] = 98;
        values[13] = 98;
        values[18] = 100;
        values[19] = 100;
        assert_eq!(cut(&small(&values), 20u32, &settings).unwrap().length, 18);
        // Clearly better at 12: the shorter wins.
        values[18] = 150;
        values[19] = 150;
        assert_eq!(cut(&small(&values), 20u32, &settings).unwrap().length, 12);
    }

    #[test]
    fn too_short_a_film_is_refused() {
        let settings = Settings { how: How::Blend, blend: 0.5, trim: true };
        // fps 10: a blend of 5 needs 5 + 10 frames.
        assert_eq!(cut(&small(&[1; 14]), 10, &settings).unwrap_err(), TOO_SHORT);
        assert!(cut(&small(&[1; 15]), 10, &settings).is_ok());
        assert_eq!(cut(&small(&[]), 10u32, &settings).unwrap_err(), TOO_SHORT);
        // The blend is a frame at least.
        assert_eq!(cut(&small(&[1; 4]), 1, &Settings { blend: 0.2, ..settings }).unwrap(), Cut { length: 3, blend: 1 });
    }

    #[test]
    fn a_blended_loop_has_no_seam() {
        // A ramp: each frame 10 more than the last.
        let ramp: Vec<u8> = (0..20).map(|i| 10 * i as u8).collect();
        let out = values(blended(film(&ramp).into_iter(), Cut { length: 12, blend: 4 }));
        assert_eq!(out.len(), 12);
        // Frames 4 .. 12 as they are, then the tail 12 .. 16 laid under the head 0 .. 4.
        assert_eq!(&out[..8], &[40, 50, 60, 70, 80, 90, 100, 110]);
        let x = |j: f32| { let x = (j + 1.0) / 5.0; x * x * (3.0 - 2.0 * x) };
        for j in 0..4 {
            let (tail, head) = (120.0 + 10.0 * j as f32, 10.0 * j as f32);
            assert_eq!(out[8 + j], (tail + (head - tail) * x(j as f32)).round() as u8, "{j}");
        }
        // The blend runs from the tail towards the head: from near 120 down to near 30.
        assert!(out[8] > 100 && out[11] < 50, "{out:?}");
        // Round the loop's end, the step is no larger than the film's own steps would be blended.
        let steps: Vec<i32> = (0..12).map(|i| i32::from(out[(i + 1) % 12]) - i32::from(out[i])).collect();
        assert!(steps.iter().all(|step| step.abs() <= 40), "{steps:?}");
        // A film shorter than it needs gives what it has, never a frame twice.
        assert_eq!(values(blended(film(&ramp[..10]).into_iter(), Cut { length: 12, blend: 4 })), vec![40, 50, 60, 70, 80, 90]);
    }

    #[test]
    fn a_bounce_turns_without_a_frame_twice() {
        let frames = film(&[1, 2, 3, 4]);
        let back: Vec<Pixels> = frames.iter().rev().cloned().collect();
        assert_eq!(values(bounced(frames.into_iter(), back.into_iter())), vec![1, 2, 3, 4, 3, 2]);
        let two = film(&[1, 2]);
        let back: Vec<Pixels> = two.iter().rev().cloned().collect();
        assert_eq!(values(bounced(two.into_iter(), back.into_iter())), vec![1, 2]);
        assert!(values(bounced(film(&[]).into_iter(), film(&[]).into_iter())).is_empty());
    }
}
