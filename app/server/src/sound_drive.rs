//! A film that moves to its music: the beats and the loudness of a sound found from its samples,
//! and what they do to each frame (a zoom, a flash, the colours apart), handed to ffmpeg as
//! commands by the time of each frame.
//!
//! The music starts with the film and has no offset, so its times are the film's.

use std::f64::consts::PI;
use std::path::Path;
use std::process::{Command, Stdio};

use crate::sound_import::{samples_arguments, NOT_SOUND, READ_RATE};

/// Values a second the sound is looked at with.
const HOPS: usize = 100;
/// The slowest and the fastest beat looked for, beats a minute.
const SLOWEST: f64 = 55.0;
const FASTEST: f64 = 200.0;
/// How alike the sound must be to itself one beat later for a beat to be called clear, 0 to 1.
const CLEAR: f64 = 0.25;
/// The least a beat rises over what is around it, in decibels of the three bands together.
const HEARD: f64 = 3.0;
/// Below this a passage is silence, against the sound's loud passages, in decibels.
const SILENT: f64 = -45.0;
/// The most flashes in any second: more, and the light can bring on a seizure in people with
/// photosensitive epilepsy (WCAG 2.3.1). It holds at every strength.
pub const MOST_FLASHES: usize = 3;
/// Two flashes stand at least this far apart, in seconds: a hair over a third.
const FLASH_GAP: f64 = 0.36;
/// The most a flash lifts the picture towards white.
const FLASH: f64 = 0.35;
/// The most the picture is enlarged by.
const ZOOM: f64 = 0.12;
/// The farthest red and blue stand apart, each from its place, as a share of the width.
const SPLIT: f64 = 0.012;
/// The frames a second of a preview with an effect: at 12 a pulse is one frame or none.
pub const PREVIEW_FPS: u32 = 24;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Zoom,
    Flash,
    Split,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Follows {
    Beat,
    Loudness,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Effect {
    pub kind: Kind,
    pub follows: Follows,
    /// 0 to 1.
    pub strength: f64,
}

/// The samples of a sound as ffmpeg reads them: one channel at READ_RATE.
pub fn samples(ffmpeg: &Path, sound: &Path) -> Result<Vec<i16>, String> {
    let read = crate::film::finished(crate::film::quiet(&mut Command::new(ffmpeg)).args(samples_arguments(sound)).stdin(Stdio::null())).map_err(|error| error.to_string())?;
    if !read.status.success() || read.stdout.len() < 2 {
        return Err(NOT_SOUND.into());
    }
    Ok(read.stdout.as_chunks::<2>().0.iter().map(|pair| i16::from_le_bytes(*pair)).collect())
}

/// How loud each hop of the sound is, in decibels.
fn levels(samples: &[f64]) -> Vec<f64> {
    let hop = READ_RATE as usize / HOPS;
    samples
        .chunks(hop)
        .map(|part| 10.0 * (part.iter().map(|one| one * one).sum::<f64>() / part.len() as f64 + 1e-10).log10())
        .collect()
}

/// The value a share of the sorted list lies under.
fn share(values: &[f64], at: f64) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    sorted.get(((sorted.len().max(1) - 1) as f64 * at).round() as usize).copied().unwrap_or(0.0)
}

fn unit(samples: &[i16]) -> Vec<f64> {
    samples.iter().map(|one| f64::from(*one) / 32768.0).collect()
}

/// The mean of each value and its neighbours, `reach` to either side.
fn smooth(values: &[f64], reach: usize) -> Vec<f64> {
    let mut sums = vec![0.0];
    for value in values {
        sums.push(sums[sums.len() - 1] + value);
    }
    (0..values.len())
        .map(|at| {
            let (from, to) = (at.saturating_sub(reach), (at + reach + 1).min(values.len()));
            (sums[to] - sums[from]) / (to - from) as f64
        })
        .collect()
}

/// The sound's loudness at each hop, 0 at its quiet passages and 1 at its loud ones. All 0 for a
/// sound that is as loud all the way: there is nothing to follow.
pub fn loudness(samples: &[i16]) -> Vec<f64> {
    let levels = smooth(&levels(&unit(samples)), 4);
    let loud = share(&levels, 0.95);
    let quiet = share(&levels, 0.10).max(loud - 30.0);
    if loud < -70.0 || loud - quiet < 3.0 {
        return vec![0.0; levels.len()];
    }
    levels.iter().map(|level| ((level - quiet) / (loud - quiet)).clamp(0.0, 1.0)).collect()
}

/// A filter of two poles and two zeros: what lies under (`low`) or over a frequency.
fn passed(samples: &[f64], hertz: f64, low: bool) -> Vec<f64> {
    let turn = 2.0 * PI * hertz / f64::from(READ_RATE);
    let (cos, alpha) = (turn.cos(), turn.sin() / std::f64::consts::SQRT_2);
    let a0 = 1.0 + alpha;
    let (b0, b1) = if low { ((1.0 - cos) / 2.0 / a0, (1.0 - cos) / a0) } else { ((1.0 + cos) / 2.0 / a0, -(1.0 + cos) / a0) };
    let (a1, a2) = (-2.0 * cos / a0, (1.0 - alpha) / a0);
    let (mut x1, mut x2, mut y1, mut y2) = (0.0, 0.0, 0.0, 0.0);
    samples
        .iter()
        .map(|x| {
            let y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
            (x2, x1, y2, y1) = (x1, *x, y1, y);
            y
        })
        .collect()
}

/// How suddenly the sound gets louder at each hop: the low notes, where a beat mostly is, count
/// twice, the middle and the high ones once.
fn rises(samples: &[f64]) -> Vec<f64> {
    let low = passed(samples, 150.0, true);
    let high = passed(samples, 2000.0, false);
    let middle: Vec<f64> = passed(&passed(samples, 150.0, false), 2000.0, true);
    let mut total = Vec::new();
    for (band, weight) in [(low, 2.0), (middle, 1.0), (high, 1.0)] {
        let levels = levels(&band);
        let floor = share(&levels, 0.98) - 40.0; // what is far under the loud part is no beat
        let levels: Vec<f64> = levels.iter().map(|level| level.max(floor)).collect();
        total.resize(levels.len(), 0.0);
        for at in 0..levels.len() {
            // Against the 30 ms before: a beat is louder than all of them.
            let before = levels[at.saturating_sub(3)..at].iter().copied().fold(f64::MIN, f64::max);
            if at > 0 {
                total[at] += weight * (levels[at] - before).max(0.0);
            }
        }
    }
    // Every part of the sound against its own surroundings.
    let around = smooth(&total, HOPS / 2);
    total.iter().zip(around).map(|(value, mean)| (value - mean).max(0.0)).collect()
}

/// How alike the rises are to themselves `lag` hops later, 0 to 1.
fn alike(rises: &[f64], lag: usize) -> f64 {
    let own: f64 = rises.iter().map(|one| one * one).sum();
    if own <= 0.0 || lag >= rises.len() {
        return 0.0;
    }
    rises.iter().zip(&rises[lag..]).map(|(one, later)| one * later).sum::<f64>() / own * rises.len() as f64 / (rises.len() - lag) as f64
}

/// The times of the sound's beats in seconds, or None when no clear beat is heard. The tempo is
/// the distance the sound repeats itself at; the beats are the row of rises that keeps to it best
/// (D. Ellis, Beat Tracking by Dynamic Programming, 2007).
pub fn beats(samples: &[i16]) -> Option<Vec<f64>> {
    let samples = unit(samples);
    let levels = smooth(&levels(&samples), 10);
    if samples.len() < READ_RATE as usize * 2 || share(&levels, 0.95) < -70.0 {
        return None;
    }
    // Blurred a little: a drummer is never on the hop.
    let rises = smooth(&smooth(&rises(&samples), 1), 1);
    // An even hum trembles in step with itself, but it has no rise one would hear.
    if share(&rises, 0.98) < HEARD {
        return None;
    }
    let (short, long) = ((60.0 / FASTEST * HOPS as f64) as usize, (60.0 / SLOWEST * HOPS as f64) as usize);
    let (mut period, mut best) = (0, 0.0);
    for lag in short..=long {
        // Of a tempo, its half and its double the one nearest 120 a minute is meant.
        let octaves = (lag as f64 / (HOPS as f64 / 2.0)).log2();
        let score = alike(&rises, lag) * (-0.5 * (octaves / 0.9).powi(2)).exp();
        if score > best {
            (period, best) = (lag, score);
        }
    }
    if period == 0 || alike(&rises, period) < CLEAR {
        return None;
    }
    let typical = (rises.iter().map(|one| one * one).sum::<f64>() / rises.len() as f64).sqrt();
    let mut scores: Vec<f64> = Vec::with_capacity(rises.len());
    let mut from: Vec<Option<usize>> = Vec::with_capacity(rises.len());
    for (at, rise) in rises.iter().enumerate() {
        let mut found = (None, 0.0);
        for back in period / 2..=period * 2 {
            let Some(earlier) = at.checked_sub(back.max(1)) else { break };
            let score = scores[earlier] - 100.0 * (back as f64 / period as f64).ln().powi(2);
            if score > found.1 {
                found = (Some(earlier), score);
            }
        }
        scores.push(rise / typical + found.1);
        from.push(found.0);
    }
    let start = scores.len().saturating_sub(period);
    let mut at = (start..scores.len()).max_by(|one, other| scores[*one].total_cmp(&scores[*other]));
    let mut found = Vec::new();
    while let Some(hop) = at {
        found.push(hop);
        at = from[hop];
    }
    found.reverse();
    // No beats are kept up through silence, before the music and after it.
    let loud = share(&levels, 0.95);
    let times: Vec<f64> = found.into_iter().filter(|hop| levels[*hop] > loud + SILENT).map(|hop| hop as f64 / HOPS as f64).collect();
    (times.len() >= 4).then_some(times)
}

/// The most flashes in any one second of a row of lifts towards white, `fps` a second: a flash
/// is a rise of more than a hundredth and the fall after it, however slow.
pub fn flashes(lifts: &[f64], fps: f64) -> usize {
    let (mut rising, mut edge, mut top) = (false, 0.0, 0);
    let mut peaks = Vec::new();
    for (at, lift) in lifts.iter().chain(std::iter::once(&0.0)).enumerate() {
        if rising && edge - lift > 0.01 {
            peaks.push(top as f64 / fps);
            (rising, edge) = (false, *lift);
        } else if !rising && lift - edge > 0.01 {
            (rising, edge, top) = (true, *lift, at);
        } else if rising && *lift > edge {
            (edge, top) = (*lift, at);
        } else if !rising && *lift < edge {
            edge = *lift;
        }
    }
    (0..peaks.len()).map(|first| peaks[first..].iter().take_while(|peak| **peak < peaks[first] + 1.0 - 1e-9).count()).max().unwrap_or(0)
}

/// What the effect does at each of `frames` frames, 0 to 1 of its strongest. `fade`: the seconds
/// the music fades out over at the end of the film: the effect goes with it. After the sound's
/// end nothing happens. None: a beat was asked for and there is no clear one.
pub fn drive(effect: &Effect, samples: &[i16], frames: usize, fps: f64, fade: f64) -> Option<Vec<f64>> {
    let mut row = vec![0.0; frames];
    match effect.follows {
        Follows::Beat => {
            let mut last = f64::MIN;
            // A flash lingers, so that it is light and not a flicker; the others are gone sooner.
            let falls = if effect.kind == Kind::Flash { 0.16 } else { 0.12 };
            for beat in beats(samples)? {
                if effect.kind == Kind::Flash && beat - last < FLASH_GAP {
                    continue;
                }
                last = beat;
                let first = (beat * fps).round() as usize;
                for (step, value) in row.iter_mut().skip(first).enumerate() {
                    let left = (-(step as f64) / fps / falls).exp();
                    if left < 0.02 {
                        break;
                    }
                    *value = left.max(if effect.kind == Kind::Flash { 0.0 } else { *value });
                }
            }
        }
        Follows::Loudness => {
            // Slow enough that light swells and never flickers: what is quicker than the span is evened out.
            // Loud and quiet are those of the part the film plays.
            let heard = ((frames as f64 / fps + 1.0) * f64::from(READ_RATE)) as usize;
            let mut loud = loudness(&samples[..heard.min(samples.len())]);
            for reach in if effect.kind == Kind::Flash { vec![HOPS / 3, HOPS / 3] } else { vec![HOPS / 12] } {
                loud = smooth(&loud, reach);
            }
            for (at, value) in row.iter_mut().enumerate() {
                *value = loud.get((at as f64 / fps * HOPS as f64).round() as usize).copied().unwrap_or(0.0);
            }
        }
    }
    let ends = frames as f64 / fps;
    for (at, value) in row.iter_mut().enumerate() {
        let left = ends - at as f64 / fps;
        *value *= effect.strength * if fade > 0.0 { (left / fade).min(1.0) } else { 1.0 };
    }
    if effect.kind == Kind::Flash {
        // Whatever the sound, the limit holds: should the row still blink too often, it is evened out.
        for _ in 0..100 {
            if flashes(&row.iter().map(|value| value * FLASH).collect::<Vec<_>>(), fps) <= MOST_FLASHES {
                return Some(row);
            }
            row = smooth(&row, (fps / 6.0).ceil() as usize);
        }
        return Some(vec![0.0; frames]);
    }
    Some(row)
}

/// The part of the graph that carries out the commands of `name`: from [`from`] to [`to`].
pub fn filter(kind: Kind, size: (u32, u32), name: &str, from: &str, to: &str) -> String {
    let (w, h) = size;
    let work = match kind {
        // Enlarged, then cut in its middle: in full colour the cut may stand on any pixel.
        Kind::Zoom => format!("format=yuv444p,scale@fx=w={w}:h={h}:eval=frame:flags=bicubic,crop@fx={w}:{h}:0:0:exact=1"),
        Kind::Flash => "format=gbrp,colorlevels@fx=romin=0:gomin=0:bomin=0".into(),
        Kind::Split => "format=gbrp,rgbashift@fx=rh=0:bh=0".into(),
    };
    format!("[{from}]sendcmd=f={name},{work},setsar=1,format=yuv420p[{to}]")
}

/// The commands for each frame whose value is not that of the frame before.
pub fn commands(kind: Kind, size: (u32, u32), row: &[f64], fps: f64) -> String {
    let (w, h) = size;
    let mut said = String::new();
    let mut last = String::new();
    for (at, value) in row.iter().enumerate() {
        let wanted = match kind {
            Kind::Zoom => {
                // Even steps on each side: the middle of the picture stays where it is.
                let past = |whole: u32| (f64::from(whole) * ZOOM * value / 2.0).round() as u32;
                let (x, y) = (past(w), past(h));
                format!("scale@fx w {}, scale@fx h {}, crop@fx x {x}, crop@fx y {y}", w + 2 * x, h + 2 * y)
            }
            Kind::Flash => {
                let lift = value * FLASH;
                format!("colorlevels@fx romin {lift:.3}, colorlevels@fx gomin {lift:.3}, colorlevels@fx bomin {lift:.3}")
            }
            Kind::Split => {
                let by = (f64::from(w) * SPLIT * value).round() as i32;
                format!("rgbashift@fx rh {by}, rgbashift@fx bh {}", -by)
            }
        };
        if wanted != last {
            // Half a frame early: the frame itself is then past the time, however it is rounded.
            said.push_str(&format!("{:.4} {wanted};\n", ((at as f64 - 0.5) / fps).max(0.0)));
            last = wanted;
        }
    }
    said
}

#[cfg(test)]
pub mod tests {
    use super::*;

    const RATE: f64 = READ_RATE as f64;

    /// A drum of `bpm` for `seconds`, its first beat at `first`; 0 beats: an even low hum.
    pub fn clicks(bpm: f64, seconds: f64, first: f64) -> Vec<i16> {
        (0..(seconds * RATE) as usize)
            .map(|n| {
                let t = n as f64 / RATE;
                if bpm == 0.0 {
                    return ((2.0 * PI * 110.0 * t).sin() * 8000.0) as i16;
                }
                let since = if t < first { 9.0 } else { (t - first) % (60.0 / bpm) };
                ((2.0 * PI * 90.0 * since).sin() * (-since * 25.0).exp() * 24000.0) as i16
            })
            .collect()
    }

    /// The samples as a WAV file.
    pub fn wav(samples: &[i16]) -> Vec<u8> {
        let size = samples.len() as u32 * 2;
        let mut out = b"RIFF".to_vec();
        out.extend((36 + size).to_le_bytes());
        out.extend(b"WAVEfmt ");
        out.extend(16u32.to_le_bytes());
        out.extend(1u16.to_le_bytes());
        out.extend(1u16.to_le_bytes());
        out.extend(READ_RATE.to_le_bytes());
        out.extend((READ_RATE * 2).to_le_bytes());
        out.extend(2u16.to_le_bytes());
        out.extend(16u16.to_le_bytes());
        out.extend(b"data");
        out.extend(size.to_le_bytes());
        out.extend(samples.iter().flat_map(|one| one.to_le_bytes()));
        out
    }

    /// Noise that is the same on every run.
    fn noise(seconds: f64, loud: f64) -> Vec<i16> {
        let mut state = 0x2545_f491_4f6c_dd1du64;
        (0..(seconds * RATE) as usize)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                ((state as i64 as f64 / i64::MAX as f64) * loud) as i16
            })
            .collect()
    }

    const FLASHING: Effect = Effect { kind: Kind::Flash, follows: Follows::Beat, strength: 1.0 };

    #[test]
    fn beats_are_found_where_they_are() {
        for bpm in [70.0, 90.0, 120.0, 128.0, 150.0] {
            let mut sound = clicks(bpm, 20.0, 0.4);
            // Over a quiet hiss, as in any recording.
            sound.iter_mut().zip(noise(20.0, 600.0)).for_each(|(one, hiss)| *one = one.saturating_add(hiss));
            let found = beats(&sound).unwrap_or_else(|| panic!("{bpm}: none"));
            let gap = 60.0 / bpm;
            let near = found.iter().filter(|beat| { let off = (*beat - 0.4).rem_euclid(gap); off.min(gap - off) < 0.04 }).count();
            assert!(near * 10 >= found.len() * 9, "{bpm}: {near} of {} at their place: {found:?}", found.len());
            let wanted = (19.6 / gap) as usize;
            assert!(found.len().abs_diff(wanted) <= 2, "{bpm}: {} of {wanted}", found.len());
        }
    }

    #[test]
    fn a_very_fast_beat_is_kept_or_halved_and_stays_in_step() {
        let found = beats(&clicks(174.0, 20.0, 0.4)).unwrap();
        let gap = 60.0 / 174.0;
        assert!(found.iter().all(|beat| { let off = (beat - 0.4).rem_euclid(gap); off.min(gap - off) < 0.04 }), "{found:?}");
    }

    #[test]
    fn no_beat_is_made_up() {
        assert_eq!(beats(&[]), None);
        assert_eq!(beats(&vec![0; 80_000]), None);
        assert_eq!(beats(&clicks(0.0, 10.0, 0.0)), None);
        assert_eq!(beats(&noise(15.0, 9000.0)), None);
        assert_eq!(beats(&clicks(120.0, 1.0, 0.0)), None);
    }

    #[test]
    fn no_beats_before_the_music_nor_after_it() {
        let mut sound = vec![0; 5 * READ_RATE as usize];
        sound.extend(clicks(120.0, 10.0, 0.0));
        sound.extend(vec![0; 5 * READ_RATE as usize]);
        let found = beats(&sound).unwrap();
        assert!(found[0] > 4.8 && found[found.len() - 1] < 15.3, "{found:?}");
    }

    #[test]
    fn loudness_goes_from_the_quiet_of_the_sound_to_its_loud() {
        let mut sound = noise(3.0, 500.0);
        sound.extend(noise(3.0, 16000.0));
        let found = loudness(&sound);
        assert!(found[150] < 0.1 && found[450] > 0.9, "{} {}", found[150], found[450]);
        assert!(loudness(&noise(5.0, 9000.0)).iter().all(|one| *one == 0.0));
        assert!(loudness(&vec![0; 40_000]).iter().all(|one| *one == 0.0));
        assert!(loudness(&[]).is_empty());
    }

    #[test]
    fn flashes_are_counted_in_any_second() {
        let blink = |every: usize| (0..96).map(|n| if n % every == 0 { 0.3 } else { 0.0 }).collect::<Vec<f64>>();
        assert_eq!(flashes(&blink(4), 24.0), 6);
        assert_eq!(flashes(&blink(8), 24.0), 3);
        assert_eq!(flashes(&vec![0.3; 96], 24.0), 1);
        assert_eq!(flashes(&[], 24.0), 0);
        assert_eq!(flashes(&(0..96).map(|n| (n % 2) as f64 * 0.005).collect::<Vec<_>>(), 24.0), 0);
    }

    #[test]
    fn never_more_than_three_flashes_a_second() {
        for fps in [10.0, 12.0, 23.976, 24.0, 30.0, 60.0] {
            for bpm in [60.0, 120.0, 174.0, 180.0, 199.0] {
                let row = drive(&FLASHING, &clicks(bpm, 12.0, 0.1), (10.0 * fps) as usize, fps, 0.0).unwrap();
                let lifts: Vec<f64> = row.iter().map(|value| value * FLASH).collect();
                assert!(flashes(&lifts, fps) <= MOST_FLASHES, "{bpm} at {fps}: {}", flashes(&lifts, fps));
                assert!(lifts.iter().all(|lift| (0.0..=FLASH).contains(lift)));
                assert!(row.iter().any(|value| *value > 0.3), "{bpm} at {fps}: nothing left of it");
            }
            // Loud and silent in turn, up to twelve times a second.
            for times in [1.0, 2.0, 4.0, 6.0, 12.0] {
                let sound: Vec<i16> = noise(12.0, 20000.0).iter().enumerate().map(|(n, one)| if (n as f64 / RATE * times).fract() < 0.5 { *one } else { 0 }).collect();
                let row = drive(&Effect { follows: Follows::Loudness, ..FLASHING }, &sound, (10.0 * fps) as usize, fps, 0.0).unwrap();
                assert!(flashes(&row.iter().map(|value| value * FLASH).collect::<Vec<_>>(), fps) <= MOST_FLASHES, "{times} at {fps}");
            }
        }
    }

    #[test]
    fn strength_the_fade_and_the_end_of_the_music() {
        let sound = clicks(120.0, 6.0, 0.25);
        let peak = |row: &[f64], from: usize, to: usize| row[from..to].iter().copied().fold(0.0, f64::max);
        let zoom = Effect { kind: Kind::Zoom, ..FLASHING };
        let whole = drive(&zoom, &sound, 240, 24.0, 0.0).unwrap();
        assert!(peak(&whole, 0, 140) > 0.95 && peak(&whole, 160, 240) < 0.05);
        let half = drive(&Effect { strength: 0.5, ..zoom }, &sound, 240, 24.0, 0.0).unwrap();
        assert!((peak(&half, 0, 140) - peak(&whole, 0, 140) / 2.0).abs() < 1e-9);
        assert!(drive(&Effect { strength: 0.0, ..zoom }, &sound, 240, 24.0, 0.0).unwrap().iter().all(|value| *value == 0.0));
        // The film ends at 5 s, the music fades over its last 2.
        let faded = drive(&zoom, &sound, 120, 24.0, 2.0).unwrap();
        assert!(peak(&faded, 0, 70) > 0.95 && peak(&faded, 106, 120) < 0.35);
        assert_eq!(drive(&zoom, &clicks(0.0, 6.0, 0.0), 24, 24.0, 0.0), None);
    }

    #[test]
    fn a_command_only_where_the_picture_changes() {
        let said = commands(Kind::Zoom, (100, 50), &[0.0, 0.0, 1.0, 0.0], 10.0);
        assert_eq!(said, "0.0000 scale@fx w 100, scale@fx h 50, crop@fx x 0, crop@fx y 0;\n0.1500 scale@fx w 112, scale@fx h 56, crop@fx x 6, crop@fx y 3;\n0.2500 scale@fx w 100, scale@fx h 50, crop@fx x 0, crop@fx y 0;\n");
        assert_eq!(commands(Kind::Split, (1000, 500), &[1.0], 10.0), "0.0000 rgbashift@fx rh 12, rgbashift@fx bh -12;\n");
    }
}
