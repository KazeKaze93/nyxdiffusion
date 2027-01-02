//! The film editor of the Video station: films of the library on a line, each trimmed and sped
//! up or slowed, joined by cuts or crossfades, with music of the Audio station, titles over a
//! time range, and a shape for Shorts and Reels (9:16), rendered by the app's ffmpeg in one
//! filter graph (trim by seeking each input, setpts, fps, scale and crop or pad, xfade, concat,
//! atempo, acrossfade, amix, afade, drawtext).
//!
//! Clip i is the film's `from` .. `to` seconds played at `speed`: it lasts (to - from) / speed
//! on the line. Its `fade` is the crossfade from the clip before (0: a cut), at most half as
//! long as each of the two clips it joins, so two fades never overlap.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{json, Map, Value};

use crate::film::{Rate, SAYS_709, TO_709};
use crate::sound_drive::{self, Effect, Follows, Kind};

pub const MOST_CLIPS: usize = 50;
pub const MOST_TITLES: usize = 300;
pub const MOST_LETTERS: usize = 200;
pub const MOST_LINES: usize = 3;
/// The longest edit, in seconds.
pub const MOST_SECONDS: f64 = 600.0;
/// The shortest a clip plays, in seconds.
pub const SHORTEST: f64 = 0.2;
/// The long side of an edit's preview.
pub const PREVIEW_SIDE: u32 = 480;
/// The long side of an edit kept, at most, and its pixels: OpenH264 writes no more.
pub const LARGEST_SIDE: u32 = 3840;
const MOST_PIXELS: u32 = 9_437_184;
/// Whether a film of `size` can be written: OpenH264 counts whole blocks of 16 pixels.
pub(crate) fn writable(size: (u32, u32)) -> bool {
    size.0.max(size.1) <= LARGEST_SIDE && size.0.next_multiple_of(16).saturating_mul(size.1.next_multiple_of(16)) <= MOST_PIXELS
}
/// The long side clips are enlarged to for another shape, at most.
const ENLARGED_SIDE: f64 = 1920.0;
/// The music and the clips' own sound together stay under this (-1 dB): a mix below it is not changed
/// at all, a louder one is held there for its moment. Cut off at the top it rattles.
const LIMITER: &str = "alimiter=limit=0.89:level=0:latency=1";
/// A sound cut in the middle of a wave clicks: this many seconds of fade at each side of a cut.
const EASED: f64 = 0.005;

pub const NOT_AN_EDIT: &str = "The edit is described by clips, music, sound, titles, shape and fit.";
pub const CLIP_COUNT: &str = "An edit has 1 to 50 clips.";
pub const TOO_LONG: &str = "An edit is at most 10 minutes long.";
pub const SOUND_SWITCH: &str = "Original video sound is on or off.";
pub const MUSIC: &str = "Choose music from the library, with volume and fade-out settings.";
pub const MUSIC_VOLUME: &str = "The music's volume is 0 to 200%.";
pub const MUSIC_FADE: &str = "The music's fade-out is 0 to 10 seconds.";
pub const EFFECT: &str = "The effect to the music is zoom, flash or split; it follows the beat or the loudness.";
pub const EFFECT_STRENGTH: &str = "The effect's strength is 0 to 100%.";
pub const NO_BEAT: &str = "No clear beat is heard in this music. Let the effect follow the loudness.";
pub const TITLE_COUNT: &str = "An edit has at most 300 titles.";
pub const PLACE: &str = "A title goes at the top, the middle or the bottom.";
pub const SIZE: &str = "A title is small, medium or large.";
pub const SHAPE: &str = "The aspect ratio is the video's own, 16:9, 9:16 or 1:1.";
pub const FIT: &str = "The video is cropped or fitted with bars.";
pub const NO_SOUND: &str = "That sound is not in the library.";

#[derive(Clone, Debug, PartialEq)]
pub struct Clip {
    pub id: String,
    pub from: f64,
    pub to: f64,
    pub speed: f64,
    pub fade: f64,
}

impl Clip {
    /// How long the clip plays on the line.
    pub fn length(&self) -> f64 {
        (self.to - self.from) / self.speed
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Music {
    pub id: String,
    /// 0 to 2: silent to twice as loud.
    pub volume: f64,
    /// Seconds of the fade-out at the film's end.
    pub fade: f64,
    /// What the picture does to it.
    pub effect: Option<Effect>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    Top,
    Middle,
    Bottom,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Size {
    Small,
    Medium,
    Large,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Title {
    pub text: String,
    pub from: f64,
    pub to: f64,
    pub place: Place,
    pub size: Size,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shape {
    /// That of the first clip.
    Film,
    Wide,
    Tall,
    Square,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fit {
    Crop,
    Bars,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Edit {
    pub clips: Vec<Clip>,
    pub music: Option<Music>,
    /// Whether the films' own sound is kept.
    pub sound: bool,
    pub titles: Vec<Title>,
    pub shape: Shape,
    pub fit: Fit,
}

/// How long clips play together, their crossfades taken off.
pub fn length(clips: &[Clip]) -> f64 {
    clips.iter().map(|clip| clip.length() - clip.fade).sum()
}

/// A number given, finite.
fn number(value: &Value) -> Option<f64> {
    value.as_f64().filter(|number| number.is_finite())
}

/// `key` of `given`: `usual` when it is not there, refused with `why` when it is not a number
/// in `range`.
fn ranged(given: &Map<String, Value>, key: &str, usual: f64, range: std::ops::RangeInclusive<f64>, why: &str) -> Result<f64, String> {
    match given.get(key) {
        None => Ok(usual),
        Some(value) => number(value).filter(|number| range.contains(number)).ok_or_else(|| why.to_string()),
    }
}

/// A word of `given` among `words`, `usual` when it is not there.
fn word<T: Copy>(given: &Map<String, Value>, key: &str, usual: T, words: &[(&str, T)], why: &str) -> Result<T, String> {
    match given.get(key) {
        None => Ok(usual),
        Some(value) => value.as_str().and_then(|text| words.iter().find(|(word, _)| *word == text)).map(|(_, found)| *found).ok_or_else(|| why.to_string()),
    }
}

const PLACES: [(&str, Place); 3] = [("top", Place::Top), ("middle", Place::Middle), ("bottom", Place::Bottom)];
const SIZES: [(&str, Size); 3] = [("small", Size::Small), ("medium", Size::Medium), ("large", Size::Large)];
const SHAPES: [(&str, Shape); 4] = [("film", Shape::Film), ("16:9", Shape::Wide), ("9:16", Shape::Tall), ("1:1", Shape::Square)];
const FITS: [(&str, Fit); 2] = [("crop", Fit::Crop), ("bars", Fit::Bars)];
const KINDS: [(&str, Kind); 3] = [("zoom", Kind::Zoom), ("flash", Kind::Flash), ("split", Kind::Split)];
const FOLLOWS: [(&str, Follows); 2] = [("beat", Follows::Beat), ("loudness", Follows::Loudness)];
/// The effect's commands for each frame, beside the graph.
const EFFECT_FILE: &str = "effect.txt";

fn name_of<T: Copy + PartialEq>(words: &[(&'static str, T)], value: T) -> &'static str {
    words.iter().find(|(_, one)| *one == value).map(|(word, _)| *word).unwrap_or_default()
}

/// Seconds as the page shows them: one decimal.
fn seconds(value: f64) -> String {
    format!("{value:.1}")
}

fn clip_of(n: usize, given: &Value) -> Result<Clip, String> {
    let given = given.as_object().ok_or_else(|| format!("Clip {n} needs a video."))?;
    let id = given.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()).ok_or_else(|| format!("Clip {n} needs a video."))?;
    let (from, to) = match (given.get("from").and_then(number), given.get("to").and_then(number)) {
        (Some(from), Some(to)) if from >= 0.0 && to > from => (from, to),
        _ => return Err(format!("Clip {n}: set a start and end in seconds. The end must follow the start.")),
    };
    let speed = ranged(given, "speed", 1.0, 0.25..=4.0, &format!("Clip {n}: the speed is 0.25 to 4 times."))?;
    let fade = ranged(given, "fade", 0.0, 0.0..=2.0, &format!("Clip {n}: a crossfade is 0 to 2 seconds."))?;
    let clip = Clip { id: id.to_string(), from, to, speed, fade: if n == 1 { 0.0 } else { fade } };
    if clip.length() < SHORTEST - 1e-9 {
        return Err(format!("Clip {n} is too short: it must play at least 0.2 seconds."));
    }
    Ok(clip)
}

fn title_of(n: usize, given: &Value, total: f64) -> Result<Title, String> {
    let empty = Map::new();
    let given = given.as_object().unwrap_or(&empty);
    let text = given.get("text").and_then(Value::as_str).unwrap_or_default().replace("\r\n", "\n").replace('\r', "\n");
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err(format!("Title {n} has no text."));
    }
    if text.chars().count() > MOST_LETTERS {
        return Err(format!("Title {n} is longer than 200 letters."));
    }
    if text.lines().count() > MOST_LINES {
        return Err(format!("Title {n} has more than 3 lines."));
    }
    // Other control characters would show as boxes.
    let text: String = text.chars().map(|c| if c.is_control() && c != '\n' { ' ' } else { c }).collect();
    let (from, to) = match (given.get("from").and_then(number), given.get("to").and_then(number)) {
        (Some(from), Some(to)) if from >= 0.0 && to > from && to <= total + 0.005 => (from, to),
        _ => return Err(format!("Title {n} must start and end inside the video, 0 to {} seconds.", seconds(total))),
    };
    let place = word(given, "place", Place::Bottom, &PLACES, PLACE)?;
    let size = word(given, "size", Size::Medium, &SIZES, SIZE)?;
    Ok(Title { text, from, to, place, size })
}

/// The edit asked, checked as far as it can be without the library: what is not given takes
/// its usual value (speed 1, a cut, the films' sound on, no music or titles, the first film's
/// shape, crop).
pub fn clean(given: Option<&Value>) -> Result<Edit, String> {
    let Some(Value::Object(given)) = given else { return Err(NOT_AN_EDIT.into()) };
    let clips = match given.get("clips") {
        Some(Value::Array(clips)) if (1..=MOST_CLIPS).contains(&clips.len()) => clips,
        _ => return Err(CLIP_COUNT.into()),
    };
    let clips = clips.iter().enumerate().map(|(i, clip)| clip_of(i + 1, clip)).collect::<Result<Vec<Clip>, String>>()?;
    for (i, pair) in clips.windows(2).enumerate() {
        let fade = pair[1].fade;
        if fade > pair[0].length() / 2.0 + 1e-9 || fade > pair[1].length() / 2.0 + 1e-9 {
            return Err(format!("Clip {}: a crossfade is at most half as long as each clip it joins.", i + 2));
        }
    }
    let total = length(&clips);
    if total > MOST_SECONDS + 1e-9 {
        return Err(TOO_LONG.into());
    }
    let sound = match given.get("sound") {
        None => true,
        Some(Value::Bool(sound)) => *sound,
        Some(_) => return Err(SOUND_SWITCH.into()),
    };
    let music = match given.get("music") {
        None | Some(Value::Null) => None,
        Some(Value::Object(music)) => {
            let id = music.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()).ok_or(MUSIC)?;
            let volume = ranged(music, "volume", 1.0, 0.0..=2.0, MUSIC_VOLUME)?;
            let fade = ranged(music, "fade", 0.0, 0.0..=10.0, MUSIC_FADE)?;
            let effect = match music.get("effect") {
                None | Some(Value::Null) => None,
                Some(Value::Object(effect)) if effect.contains_key("kind") => Some(Effect {
                    kind: word(effect, "kind", Kind::Zoom, &KINDS, EFFECT)?,
                    follows: word(effect, "follows", Follows::Beat, &FOLLOWS, EFFECT)?,
                    strength: ranged(effect, "strength", 0.5, 0.0..=1.0, EFFECT_STRENGTH)?,
                }),
                Some(_) => return Err(EFFECT.into()),
            };
            Some(Music { id: id.to_string(), volume, fade, effect })
        }
        Some(_) => return Err(MUSIC.into()),
    };
    let titles = match given.get("titles") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(titles)) if titles.len() <= MOST_TITLES => titles.iter().enumerate().map(|(i, title)| title_of(i + 1, title, total)).collect::<Result<Vec<Title>, String>>()?,
        Some(_) => return Err(TITLE_COUNT.into()),
    };
    let shape = word(given, "shape", Shape::Film, &SHAPES, SHAPE)?;
    let fit = word(given, "fit", Fit::Crop, &FITS, FIT)?;
    Ok(Edit { clips, music, sound, titles, shape, fit })
}

/// Each clip's trim checked against its film's length in seconds (`lengths`, in the clips'
/// order). One that ends a hair past it, for a length said in hundredths, holds the last picture so long:
/// shortened, every such clip would take the titles after it off their places.
pub fn inside(edit: &Edit, lengths: &[f64]) -> Result<(), String> {
    for (i, (clip, film)) in edit.clips.iter().zip(lengths).enumerate() {
        if clip.to > film + 0.05 {
            return Err(format!("Clip {}: the trim must stay inside the video, 0 to {} seconds.", i + 1, seconds(*film)));
        }
        if (clip.to.min(*film) - clip.from) / clip.speed < SHORTEST - 1e-9 {
            return Err(format!("Clip {} is too short: it must play at least 0.2 seconds.", i + 1));
        }
    }
    Ok(())
}

impl Edit {
    pub fn length(&self) -> f64 {
        length(&self.clips)
    }

    pub fn wire(&self) -> Value {
        let clips: Vec<Value> = self.clips.iter().map(|clip| json!({"id": clip.id, "from": clip.from, "to": clip.to, "speed": clip.speed, "fade": clip.fade})).collect();
        let titles: Vec<Value> = self
            .titles
            .iter()
            .map(|title| json!({"text": title.text, "from": title.from, "to": title.to, "place": name_of(&PLACES, title.place), "size": name_of(&SIZES, title.size)}))
            .collect();
        let music = self.music.as_ref().map(|music| {
            let mut said = json!({"id": music.id, "volume": music.volume, "fade": music.fade});
            if let Some(effect) = music.effect {
                said["effect"] = json!({"kind": name_of(&KINDS, effect.kind), "follows": name_of(&FOLLOWS, effect.follows), "strength": effect.strength});
            }
            said
        });
        json!({"clips": clips, "music": music, "sound": self.sound, "titles": titles, "shape": name_of(&SHAPES, self.shape), "fit": name_of(&FITS, self.fit)})
    }
}

/// The size of the edit's frames: `long` pixels on the long side, in the first film's shape
/// (`first`) or the one asked; even both ways, as 4:2:0 colour needs.
pub fn frame_size(first: (u32, u32), shape: Shape, long: u32) -> (u32, u32) {
    let even = |value: f64| ((value / 2.0).round() as u32).max(1) * 2;
    let long = f64::from(long.max(2));
    match shape {
        Shape::Film => {
            let (w, h) = (f64::from(first.0.max(1)), f64::from(first.1.max(1)));
            let scale = long / w.max(h);
            (even(w * scale), even(h * scale))
        }
        Shape::Wide => (even(long), even(long * 9.0 / 16.0)),
        Shape::Tall => (even(long * 9.0 / 16.0), even(long)),
        Shape::Square => (even(long), even(long)),
    }
}

/// The size of an edit of `films` in `shape`, `most` pixels on its long side at most: as long as the
/// longest of them, and large enough that none that fills the frame loses pixels.
pub fn edit_size(films: &[(u32, u32)], shape: Shape, most: u32) -> (u32, u32) {
    let first = films.first().copied().unwrap_or((0, 0));
    let whole = frame_size(first, shape, 10_000);
    let (wide, tall) = (f64::from(whole.0) / 10_000.0, f64::from(whole.1) / 10_000.0);
    let long = films.iter().map(|(w, h)| (f64::from(*w), f64::from(*h))).map(|(w, h)| w.max(h).min(ENLARGED_SIDE).max((w / wide).min(h / tall))).fold(64.0, f64::max);
    let long = long.min(f64::from(most)).min(f64::from(LARGEST_SIDE)).round() as u32;
    (1..=long).rev().map(|long| frame_size(first, shape, long)).find(|size| writable(*size)).unwrap_or((64, 64))
}

/// A title's letters in pixels high, by the frame's short side.
pub fn font_size(size: (u32, u32), title: Size) -> u32 {
    let short = f64::from(size.0.min(size.1));
    let share = match title {
        Size::Small => 18.0,
        Size::Medium => 12.0,
        Size::Large => 8.0,
    };
    ((short / share).round() as u32).max(8)
}

/// How wide a letter is, in hundredths of its height: a Chinese, Japanese or Korean sign (and a
/// picture sign) is as wide as it is high, any other letter is taken as 0.55 of it.
fn breadth(letter: char) -> u32 {
    match u32::from(letter) {
        0x1100..=0x115F | 0x2E80..=0xA4CF | 0xAC00..=0xD7A3 | 0xF900..=0xFAFF | 0xFE30..=0xFE4F | 0xFF01..=0xFF60 | 0xFFE0..=0xFFE6 | 0x1F300..=0x1FAFF | 0x20000..=0x3FFFD => 100,
        _ => 55,
    }
}

/// Signs that close what is before them: no line begins with one.
const CLOSING: &str = "、。，．！？：；）」』】》〉…ー";

/// `text` broken into lines that fit `width` pixels in letters `font` pixels high (breadth()):
/// at spaces where it can, inside a word too long for a line, as text without spaces is.
pub fn wrap(text: &str, width: u32, font: u32) -> String {
    let most = (width.saturating_mul(90) / font.max(1)).max(220);
    let wide = |letters: &[char]| letters.iter().map(|letter| breadth(*letter)).sum::<u32>();
    let mut lines: Vec<String> = Vec::new();
    for paragraph in text.lines() {
        let (mut line, mut used) = (String::new(), 0);
        for word in paragraph.split_whitespace() {
            let mut word: Vec<char> = word.chars().collect();
            loop {
                let gap = if used == 0 { 0 } else { breadth(' ') };
                if used + gap + wide(&word) <= most {
                    if used > 0 {
                        line.push(' ');
                    }
                    line.extend(word.iter());
                    used += gap + wide(&word);
                    break;
                }
                if used > 0 {
                    lines.push(std::mem::take(&mut line));
                    used = 0;
                    continue;
                }
                let mut cut = (1..word.len()).take_while(|cut| wide(&word[..*cut]) <= most).last().unwrap_or(1);
                if cut > 1 && CLOSING.contains(word[cut]) {
                    cut -= 1;
                }
                lines.push(word.drain(..cut).collect());
            }
        }
        lines.push(line);
    }
    lines.join("\n")
}

/// The atempo filters for `speed`: one atempo takes 0.5 to 100, so a slower one is two.
pub fn tempo(speed: f64) -> String {
    if (speed - 1.0).abs() < 1e-9 {
        String::new()
    } else if speed < 0.5 {
        format!("atempo=0.5,atempo={},", trimmed(speed / 0.5))
    } else {
        format!("atempo={},", trimmed(speed))
    }
}

/// A number for the graph: four decimals at most, no trailing zeros.
pub fn trimmed(value: f64) -> String {
    let text = format!("{value:.4}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    if text.is_empty() || text == "-0" { "0".into() } else { text.to_string() }
}

/// The one timeline of an edit, in whole frames of the finished film. The places are added up in
/// seconds and only then put on the frames: each clip rounded by itself, twenty short ones ended a
/// second away from their titles. The film, its preview, its sound, its titles and the .srt take their
/// times from here.
#[derive(Clone, Debug, PartialEq)]
pub struct Timeline {
    pub fps: Rate,
    /// Each clip's first frame and the one after its last. A crossfade is where two of them lie over one another.
    pub clips: Vec<(u32, u32)>,
    /// The same of each title.
    pub titles: Vec<(u32, u32)>,
}

impl Timeline {
    pub fn of(edit: &Edit, fps: impl Into<Rate>) -> Timeline {
        let fps = fps.into();
        // A place said to a hundred thousandth of a second falls on the same side of a half frame as the sum itself.
        let frame = |seconds: f64| (seconds * fps.value() + 0.5 + 0.001).floor().max(0.0) as u32;
        let (mut clips, mut end): (Vec<(u32, u32)>, f64) = (Vec::new(), 0.0);
        for clip in &edit.clips {
            let start = end - clip.fade;
            end = start + clip.length();
            let from = match clips.last() {
                None => 0,
                Some(before) if clip.fade == 0.0 => before.1,
                Some(before) => frame(start).clamp(before.0, before.1),
            };
            // A clip shorter than a frame of a slow film still has one.
            let least = clips.last().map_or(0, |before| before.1).max(from) + 1;
            clips.push((from, if clip.fade > 0.0 { frame(end).max(least) } else { frame(end).max(from + 1) }));
        }
        let titles = edit.titles.iter().map(|title| (frame(title.from), frame(title.to).max(frame(title.from) + 1))).collect();
        Timeline { fps, clips, titles }
    }

    /// How many frames the film has.
    pub fn frames(&self) -> u32 {
        self.clips.last().map_or(0, |clip| clip.1)
    }

    /// When frame `at` is shown.
    pub fn seconds(&self, at: u32) -> f64 {
        f64::from(at) / self.fps.value()
    }

    /// The titles as a .srt file. A moment is never said later than its frame, or a player would show the
    /// words a frame late.
    pub fn srt(&self, edit: &Edit) -> String {
        let clock = |at: u32| {
            let all = (self.seconds(at) * 1000.0 + 0.001).floor() as u64;
            format!("{:02}:{:02}:{:02},{:03}", all / 3_600_000, all / 60_000 % 60, all / 1000 % 60, all % 1000)
        };
        let mut lines: Vec<(&(u32, u32), &Title)> = self.titles.iter().zip(&edit.titles).collect();
        lines.sort_by_key(|(at, _)| **at);
        let said: Vec<String> = lines.iter().enumerate().map(|(i, (at, title))| format!("{}\n{} --> {}\n{}\n", i + 1, clock(at.0), clock(at.1), title.text)).collect();
        said.join("\n")
    }
}

/// The filter graph of an edit and whether it has sound.
#[derive(Clone, Debug, PartialEq)]
pub struct Graph {
    pub text: String,
    pub audio: bool,
}

/// Whether clip i goes on where the one before it ended: one film cut in two and played through.
fn goes_on(clips: &[Clip], i: usize) -> bool {
    let (before, clip) = (&clips[i - 1], &clips[i]);
    before.id == clip.id && before.speed == clip.speed && (before.to - clip.from).abs() < 0.001
}

/// The filter graph of `edit` at `size` and `shown` frames a second, its times those of `line`, the
/// film's: a preview of fewer frames shows at each moment what the film has there. Input i is clip i's
/// film already cut to its
/// trim (seeked with -ss and -t), `sounds[i]` whether it has sound, `guessed[i]` whether its colours
/// are BT.709 without its saying so (film::guessed_709); the music, when there is
/// one, is the input after the clips. Title k is drawn from the file `title{k}.txt` in the font
/// file `font` beside the graph (ffmpeg runs in their folder: no path is written in the graph).
pub fn graph(edit: &Edit, sounds: &[bool], guessed: &[bool], size: (u32, u32), line: &Timeline, shown: impl Into<Rate>, font: &str) -> Graph {
    let shown = shown.into();
    let (w, h) = size;
    let mut parts: Vec<String> = Vec::new();
    // The sound of a clip begins and ends with its frames in the film.
    let lengths: Vec<f64> = line.clips.iter().map(|clip| line.seconds(clip.1 - clip.0)).collect();
    let fades: Vec<f64> = (0..line.clips.len()).map(|i| if i == 0 { 0.0 } else { line.seconds(line.clips[i - 1].1 - line.clips[i].0) }).collect();
    let at = line.seconds(line.frames());
    // The pictures shown of it: the first at or after a frame of the film.
    let pictures = |frame: u32| (line.seconds(frame) * shown.value() - 0.001).ceil().max(0.0);
    let places: Vec<(f64, f64)> = line.clips.iter().map(|clip| (pictures(clip.0), pictures(clip.1))).collect();
    let fit = match edit.fit {
        Fit::Crop => ("increase", format!("crop={w}:{h}")),
        Fit::Bars => ("decrease", format!("pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black")),
    };
    // Time is counted in pictures up to the titles: in millionths of a second a crossfade came out a picture
    // longer here and there, and some lost the clips before them.
    let ticks = format!("1/({})", shown.told());
    for (i, clip) in edit.clips.iter().enumerate() {
        let read = if guessed.get(i).copied().unwrap_or(false) { "in_color_matrix=bt709:" } else { "" };
        // A picture of a slower preview may come a little after the clip began: so far into it it starts.
        let late = places[i].0 / shown.value() - line.seconds(line.clips[i].0);
        let late = if late > 0.0001 { (format!("-{late:.6}/TB"), ":start_time=0") } else { (String::new(), "") };
        // The last frame held a moment, then cut to the clip's length: each clip lasts exactly
        // what the crossfades after it were placed by.
        parts.push(format!(
            "[{i}:v]setpts=(PTS-STARTPTS)/{}{},fps={}{},scale={w}:{h}:force_original_aspect_ratio={}:{read}{TO_709},{},setsar=1,{SAYS_709},tpad=stop_mode=clone:stop_duration=1,trim=duration={},settb={ticks}[v{i}]",
            trimmed(clip.speed),
            late.0,
            shown.told(),
            late.1,
            fit.0,
            fit.1,
            trimmed((places[i].1 - places[i].0) / shown.value())
        ));
    }
    let moment = |picture: f64| format!("{:.6}", picture / shown.value());
    let mut last = "v0".to_string();
    for i in 1..edit.clips.len() {
        let made = format!("j{i}");
        let over = places[i - 1].1 - places[i].0;
        if over > 0.0 {
            parts.push(format!("[{last}][v{i}]xfade=transition=fade:duration={}:offset={}[{made}]", moment(over), moment(places[i].0)));
        } else {
            parts.push(format!("[{last}][v{i}]concat=n=2:v=1:a=0,settb={ticks}[{made}]"));
        }
        last = made;
    }
    // The clips move to the music, the titles over them stand still.
    if let Some(effect) = edit.music.as_ref().and_then(|music| music.effect) {
        parts.push(sound_drive::filter(effect.kind, size, EFFECT_FILE, &last, "fx"));
        last = "fx".into();
    }
    for (k, title) in edit.titles.iter().enumerate() {
        let letters = font_size(size, title.size);
        let y = match title.place {
            Place::Top => "h*0.06".to_string(),
            Place::Middle => "(h-text_h)/2".to_string(),
            Place::Bottom => "h*0.94-text_h".to_string(),
        };
        parts.push(format!(
            "[{last}]drawtext=fontfile={font}:textfile=title{k}.txt:expansion=none:fontsize={letters}:fontcolor=white:borderw={}:bordercolor=black@0.85:line_spacing={}:text_align=C:x=(w-text_w)/2:y={y}:enable='between(t,{},{})'[t{k}]",
            (letters / 14).max(1),
            letters / 5,
            // Half a frame before its first and its last end: the frame it ends with is the next one's.
            trimmed((line.seconds(line.titles[k].0) - 0.5 / line.fps.value()).max(0.0)),
            trimmed(line.seconds(line.titles[k].1) - 0.5 / line.fps.value())
        ));
        last = format!("t{k}");
    }
    parts.push(format!("[{last}]{SAYS_709}[vout]"));

    let own = edit.sound && sounds.iter().take(edit.clips.len()).any(|sound| *sound);
    let stereo = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";
    if own {
        for (i, clip) in edit.clips.iter().enumerate() {
            let length = trimmed(lengths[i]);
            let cut = |at: usize| at > 0 && at < edit.clips.len() && fades[at] == 0.0 && !goes_on(&edit.clips, at);
            let mut eased = if cut(i) { format!(",afade=t=in:d={EASED}") } else { String::new() };
            if cut(i + 1) {
                eased += &format!(",afade=t=out:st={}:d={EASED}", trimmed(lengths[i] - EASED));
            }
            if sounds.get(i).copied().unwrap_or(false) {
                parts.push(format!("[{i}:a]asetpts=PTS-STARTPTS,{}{stereo},apad,atrim=duration={length}{eased}[a{i}]", tempo(clip.speed)));
            } else {
                parts.push(format!("anullsrc=r=48000:cl=stereo,{stereo},atrim=duration={length}[a{i}]"));
            }
        }
        let mut last = "a0".to_string();
        for (i, fade) in fades.iter().enumerate().skip(1) {
            let made = format!("b{i}");
            if *fade > 0.0 {
                parts.push(format!("[{last}][a{i}]acrossfade=d={}[{made}]", trimmed(*fade)));
            } else {
                parts.push(format!("[{last}][a{i}]concat=n=2:v=0:a=1[{made}]"));
            }
            last = made;
        }
        parts.push(format!("[{last}]anull[own]"));
    }
    if let Some(music) = &edit.music {
        let fade = if music.fade > 0.0 {
            let fade = music.fade.min(at);
            format!(",afade=t=out:st={}:d={}", trimmed(at - fade), trimmed(fade))
        } else {
            String::new()
        };
        parts.push(format!("[{}:a]{stereo},volume={},apad,atrim=duration={}{fade}[music]", edit.clips.len(), trimmed(music.volume), trimmed(at)));
    }
    let audio = match (own, edit.music.is_some()) {
        (true, true) => {
            parts.push(format!("[own][music]amix=inputs=2:duration=first:normalize=0,{LIMITER}[aout]"));
            true
        }
        (true, false) => {
            parts.push("[own]anull[aout]".into());
            true
        }
        (false, true) => {
            let louder = edit.music.as_ref().is_some_and(|music| music.volume > 1.0);
            parts.push(format!("[music]{}[aout]", if louder { LIMITER } else { "anull" }));
            true
        }
        (false, false) => false,
    };
    Graph { text: parts.join(";\n"), audio }
}

/// Where a film is opened for a clip that begins at `from`: at the frame next to it, a hair before, so
/// that its picture and its sound begin together. Between two frames the picture began up to a frame
/// after the sound.
fn opened_at(from: f64, rate: Rate) -> f64 {
    let frame = (from * rate.value()).round() / rate.value();
    (frame * 10_000.0 + 0.001).floor() / 10_000.0
}

/// ffmpeg's arguments for an edit: each clip's film seeked to its trim, the music, the graph
/// read from `graph` (a file name in the folder ffmpeg runs in), written as an MP4 (H.264 by
/// OpenH264, AAC sound) of `size` at `fps` into `out`.
pub fn arguments(edit: &Edit, sources: &Sources, graph: &str, audio: bool, size: (u32, u32), fps: impl Into<Rate>, out: &Path) -> Vec<String> {
    let fps = fps.into();
    let mut args: Vec<String> = ["-y", "-hide_banner", "-loglevel", "error"].map(String::from).to_vec();
    for (i, (clip, film)) in edit.clips.iter().zip(&sources.films).enumerate() {
        args.extend(crate::film::FROM_LIBRARY.map(String::from));
        let from = sources.rates.get(i).map_or(clip.from, |rate| opened_at(clip.from, *rate));
        args.extend(["-ss".into(), trimmed(from), "-t".into(), trimmed(clip.to - clip.from), "-i".into(), film.to_string_lossy().into_owned()]);
    }
    if let Some(music) = &sources.music {
        args.extend(crate::film::FROM_OUTSIDE.map(String::from));
        args.extend(["-i".into(), music.to_string_lossy().into_owned()]);
    }
    args.extend(["-/filter_complex".into(), graph.into(), "-map".into(), "[vout]".into()]);
    if audio {
        args.extend(["-map", "[aout]", "-c:a", "aac", "-b:a", "160k"].map(String::from));
    }
    let rate = (u64::from(size.0) * u64::from(size.1) * fps.value().round() as u64 / 5).max(500_000);
    args.extend(["-c:v".into(), "libopenh264".into(), "-b:v".into(), rate.to_string(), "-r".into(), fps.told()]);
    args.extend(["-pix_fmt", "yuv420p", "-movflags", "+faststart", "-f", "mp4"].map(String::from));
    args.push(out.to_string_lossy().into_owned());
    args
}

/// Whether every letter of `texts` (spaces aside) has a glyph in the font `data`.
pub fn covers(data: &[u8], texts: &[&str]) -> bool {
    let Ok(face) = ttf_parser::Face::parse(data, 0) else { return false };
    texts.iter().flat_map(|text| text.chars()).filter(|c| !c.is_whitespace()).all(|c| face.glyph_index(c).is_some())
}

/// The fonts a title may be drawn in, the first that has all its letters winning: the app's
/// own PT Sans, then fonts of the system with more scripts (Chinese, Japanese, Korean).
pub fn fonts(code: &Path) -> Vec<PathBuf> {
    let mut found = vec![code.join("fonts").join("bundled").join("PTSans-Regular.ttf")];
    if let Some(windir) = std::env::var_os("WINDIR").filter(|value| !value.is_empty()) {
        let folder = PathBuf::from(windir).join("Fonts");
        found.extend(["msyh.ttc", "msgothic.ttc", "malgun.ttf", "simsun.ttc", "segoeui.ttf", "arial.ttf"].map(|name| folder.join(name)));
    }
    found.extend(
        [
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        ]
        .map(PathBuf::from),
    );
    found
}

/// The font file to draw `texts` in: the first of `candidates` there that has all their
/// letters, else the first there at all.
pub fn font_for(candidates: &[PathBuf], texts: &[&str]) -> Option<PathBuf> {
    let there: Vec<&PathBuf> = candidates.iter().filter(|path| path.is_file()).collect();
    there.iter().find(|path| std::fs::read(path).is_ok_and(|data| covers(&data, texts))).or(there.first()).map(|path| (*path).clone())
}

/// What ffmpeg says of a film: how long it plays (None when it does not say), whether it has sound
/// and whether its colours are guessed (film::guessed_709).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Probed {
    pub seconds: Option<f64>,
    pub sound: bool,
    pub guessed: bool,
}

/// What ffmpeg's description of a file (`said`, its words on stderr for `-i`) tells.
pub fn probed(said: &str) -> Probed {
    let seconds = said.lines().find_map(|line| {
        let at = line.find("Duration: ")? + 10;
        let parts: Vec<f64> = line.get(at..at + 11)?.split(':').map(str::parse).collect::<Result<_, _>>().ok()?;
        (parts.len() == 3).then(|| parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]).filter(|seconds| *seconds > 0.0)
    });
    let sound = said.lines().any(|line| line.trim_start().starts_with("Stream #") && line.contains(": Audio:"));
    Probed { seconds, sound, guessed: crate::film::guessed_709(said) }
}

/// What ffmpeg reads of the film at `path` (nothing for a film it cannot read).
pub fn probe(ffmpeg: &Path, path: &Path) -> Probed {
    match crate::film::finished(crate::film::quiet(&mut Command::new(ffmpeg)).arg("-hide_banner").args(crate::film::FROM_OUTSIDE).arg("-i").arg(path).stdin(Stdio::null())) {
        Ok(done) => probed(&String::from_utf8_lossy(&done.stderr)),
        Err(_) => Probed { seconds: None, sound: false, guessed: false },
    }
}

/// What an edit is rendered from: each clip's film, whether it has sound, its frames a second and
/// whether its colours are guessed (film::guessed_709), the music's file.
#[derive(Default)]
pub struct Sources {
    pub films: Vec<PathBuf>,
    pub sounds: Vec<bool>,
    pub rates: Vec<Rate>,
    pub guessed: Vec<bool>,
    pub music: Option<PathBuf>,
}

/// The edit rendered by `ffmpeg` into `out` as an MP4 of `size` by the times of `line`, `fps` pictures a
/// second of it (fewer in a preview), its titles drawn in
/// the font file `font`. The graph, the titles' texts and a copy of the font are written into
/// the folder `work`, removed after. Answers whether the film has sound.
#[allow(clippy::too_many_arguments)]
pub fn render(ffmpeg: &Path, work: &Path, font: Option<&Path>, edit: &Edit, sources: &Sources, size: (u32, u32), line: &Timeline, fps: impl Into<Rate>, out: &Path) -> Result<bool, String> {
    let fps = fps.into();
    if !ffmpeg.is_file() {
        return Err(crate::film::NO_FFMPEG.into());
    }
    let done = (|| {
        std::fs::create_dir_all(work).map_err(|error| error.to_string())?;
        let font_name = match font {
            Some(font) if !edit.titles.is_empty() => {
                let name = format!("font.{}", font.extension().and_then(|ending| ending.to_str()).unwrap_or("ttf"));
                std::fs::copy(font, work.join(&name)).map_err(|_| "The titles' font could not be read.".to_string())?;
                name
            }
            None if !edit.titles.is_empty() => return Err("There is no font to draw the titles in.".to_string()),
            _ => String::new(),
        };
        for (k, title) in edit.titles.iter().enumerate() {
            let text = wrap(&title.text, size.0, font_size(size, title.size));
            std::fs::write(work.join(format!("title{k}.txt")), text).map_err(|error| error.to_string())?;
        }
        let graph = graph(edit, &sources.sounds, &sources.guessed, size, line, fps, &font_name);
        std::fs::write(work.join("graph.txt"), &graph.text).map_err(|error| error.to_string())?;
        if let (Some(Music { effect: Some(effect), fade, .. }), Some(music)) = (&edit.music, &sources.music) {
            let frames = (line.seconds(line.frames()) * fps.value()).ceil() as usize + 1;
            let row = sound_drive::drive(effect, &sound_drive::samples(ffmpeg, music)?, frames, fps.value(), *fade).ok_or(NO_BEAT)?;
            std::fs::write(work.join(EFFECT_FILE), sound_drive::commands(effect.kind, size, &row, fps.value())).map_err(|error| error.to_string())?;
        }
        let args = arguments(edit, sources, "graph.txt", graph.audio, size, fps, out);
        let done = crate::film::finished(crate::film::quiet(&mut Command::new(ffmpeg))
            .args(crate::film::TOLD)
            .args(args)
            .current_dir(work)
            .stdin(Stdio::null()))
            .map_err(|error| crate::film::not_run(&error))?;
        if !done.status.success() || !out.is_file() {
            let said = String::from_utf8_lossy(&done.stderr);
            return Err(format!("ffmpeg could not write the film: {}", said.lines().last().unwrap_or("no reason given").trim()));
        }
        Ok(graph.audio)
    })();
    let _ = std::fs::remove_dir_all(work);
    if done.is_err() {
        let _ = std::fs::remove_file(out);
    }
    done
}

/// ffmpeg's arguments for a film of the library as a WebM: VP9 pictures, Opus sound.
pub fn webm_arguments(film: &Path, out: &Path) -> Vec<String> {
    let mut args: Vec<String> = ["-y", "-hide_banner", "-loglevel", "error"].into_iter().chain(crate::film::FROM_OUTSIDE).chain(["-i"]).map(String::from).collect();
    args.push(film.to_string_lossy().into_owned());
    args.extend(
        ["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", "-pix_fmt", "yuv420p", "-c:a", "libopus", "-b:a", "128k", "-f", "webm"]
            .map(String::from),
    );
    args.push(out.to_string_lossy().into_owned());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    /// As a film is made: every frame of its timeline is shown.
    fn graph(edit: &Edit, sounds: &[bool], guessed: &[bool], size: (u32, u32), fps: u32, font: &str) -> Graph {
        super::graph(edit, sounds, guessed, size, &Timeline::of(edit, fps), fps, font)
    }

    #[allow(clippy::too_many_arguments)]
    fn render(ffmpeg: &Path, work: &Path, font: Option<&Path>, edit: &Edit, sources: &Sources, size: (u32, u32), fps: u32, out: &Path) -> Result<bool, String> {
        super::render(ffmpeg, work, font, edit, sources, size, &Timeline::of(edit, fps), fps, out)
    }

    fn clip(id: &str, from: f64, to: f64, speed: f64, fade: f64) -> Value {
        json!({"id": id, "from": from, "to": to, "speed": speed, "fade": fade})
    }

    fn edit(extra: Value) -> Value {
        let mut given = json!({"clips": [clip("a", 0.0, 4.0, 1.0, 0.0), clip("b", 1.0, 3.0, 0.5, 1.0)]});
        for (key, value) in extra.as_object().unwrap() {
            given[key] = value.clone();
        }
        given
    }

    fn refused(given: Value) -> String {
        clean(Some(&given)).unwrap_err()
    }

    #[test]
    fn an_edit_with_its_usual_values() {
        let made = clean(Some(&json!({"clips": [{"id": "a", "from": 0, "to": 2}]}))).unwrap();
        assert_eq!(made.clips, vec![Clip { id: "a".into(), from: 0.0, to: 2.0, speed: 1.0, fade: 0.0 }]);
        assert_eq!((made.music.clone(), made.sound, made.titles.len(), made.shape, made.fit), (None, true, 0, Shape::Film, Fit::Crop));
        assert_eq!(made.wire(), json!({"clips": [{"id": "a", "from": 0.0, "to": 2.0, "speed": 1.0, "fade": 0.0}], "music": null, "sound": true, "titles": [], "shape": "film", "fit": "crop"}));
    }

    #[test]
    fn lengths_add_up_less_the_crossfades() {
        let made = clean(Some(&edit(json!({})))).unwrap();
        // 4 s, then 2 s at half speed (4 s), joined by a crossfade of 1 s.
        assert_eq!(made.clips[1].length(), 4.0);
        assert_eq!(made.length(), 7.0);
        // The first clip has no crossfade: there is nothing before it.
        let made = clean(Some(&json!({"clips": [clip("a", 0.0, 4.0, 1.0, 1.5)]}))).unwrap();
        assert_eq!(made.clips[0].fade, 0.0);
        assert_eq!(made.length(), 4.0);
    }

    #[test]
    fn a_whole_edit_read_and_written_back() {
        let given = edit(json!({
            "music": {"id": "m", "volume": 0.5, "fade": 2},
            "sound": false,
            "titles": [{"text": "  Hello\r\nthere ", "from": 0.5, "to": 7, "place": "top", "size": "large"}],
            "shape": "9:16",
            "fit": "bars",
        }));
        let made = clean(Some(&given)).unwrap();
        assert_eq!(made.music, Some(Music { id: "m".into(), volume: 0.5, fade: 2.0, effect: None }));
        assert_eq!(made.titles, vec![Title { text: "Hello\nthere".into(), from: 0.5, to: 7.0, place: Place::Top, size: Size::Large }]);
        assert_eq!((made.sound, made.shape, made.fit), (false, Shape::Tall, Fit::Bars));
        // What is written is read back the same.
        assert_eq!(clean(Some(&made.wire())).unwrap(), made);
        for (shape, word) in [(Shape::Film, "film"), (Shape::Wide, "16:9"), (Shape::Tall, "9:16"), (Shape::Square, "1:1")] {
            assert_eq!(clean(Some(&edit(json!({"shape": word})))).unwrap().shape, shape);
        }
        for (place, word) in [(Place::Top, "top"), (Place::Middle, "middle"), (Place::Bottom, "bottom")] {
            let title = json!([{"text": "x", "from": 0, "to": 1, "place": word}]);
            assert_eq!(clean(Some(&edit(json!({"titles": title})))).unwrap().titles[0].place, place);
        }
        for (size, word) in [(Size::Small, "small"), (Size::Medium, "medium"), (Size::Large, "large")] {
            let title = json!([{"text": "x", "from": 0, "to": 1, "size": word}]);
            assert_eq!(clean(Some(&edit(json!({"titles": title})))).unwrap().titles[0].size, size);
        }
        // A tab or another control character would show as a box: a space instead.
        let tabbed = clean(Some(&edit(json!({"titles": [{"text": "a\tb\u{7}c\nd", "from": 0, "to": 1}]})))).unwrap();
        assert_eq!(tabbed.titles[0].text, "a b c\nd");
        let title = clean(Some(&edit(json!({"titles": [{"text": "x", "from": 0, "to": 1}]})))).unwrap();
        assert_eq!((title.titles[0].place, title.titles[0].size), (Place::Bottom, Size::Medium));
        let music = clean(Some(&edit(json!({"music": {"id": "m"}})))).unwrap().music.unwrap();
        assert_eq!((music.volume, music.fade), (1.0, 0.0));
    }

    #[test]
    fn the_edges_of_every_range_are_taken() {
        // 1 and 50 clips; speeds 0.25 and 4; a crossfade of 2 s; a clip of 0.2 s.
        assert!(clean(Some(&json!({"clips": (0..50).map(|_| clip("a", 0.0, 1.0, 1.0, 0.0)).collect::<Vec<_>>()}))).is_ok());
        assert!(clean(Some(&json!({"clips": [clip("a", 0.0, 1.0, 0.25, 0.0), clip("b", 0.0, 4.0, 4.0, 0.0)]}))).is_ok());
        assert!(clean(Some(&json!({"clips": [clip("a", 0.0, 4.0, 1.0, 0.0), clip("b", 0.0, 4.0, 1.0, 2.0)]}))).is_ok());
        assert!(clean(Some(&json!({"clips": [clip("a", 0.0, 0.2, 1.0, 0.0)]}))).is_ok());
        assert!(clean(Some(&json!({"clips": [clip("a", 0.0, 0.8, 4.0, 0.0)]}))).is_ok());
        // Exactly half of each clip.
        assert!(clean(Some(&json!({"clips": [clip("a", 0.0, 2.0, 1.0, 0.0), clip("b", 0.0, 2.0, 1.0, 1.0)]}))).is_ok());
        // Ten minutes, and the music's and titles' limits.
        assert!(clean(Some(&json!({"clips": [clip("a", 0.0, 150.0, 0.25, 0.0)]}))).is_ok());
        assert!(clean(Some(&edit(json!({"music": {"id": "m", "volume": 0, "fade": 10}})))).is_ok());
        assert!(clean(Some(&edit(json!({"music": {"id": "m", "volume": 2, "fade": 0}})))).is_ok());
        let titles: Vec<Value> = (0..10).map(|_| json!({"text": "x".repeat(200), "from": 0, "to": 7})).collect();
        assert!(clean(Some(&edit(json!({"titles": titles})))).is_ok());
        assert!(clean(Some(&edit(json!({"titles": [{"text": "a\nb\nc", "from": 6.9, "to": 7.004}]})))).is_ok());
        assert!(clean(Some(&edit(json!({"titles": null, "music": null})))).is_ok());
    }

    #[test]
    fn what_is_refused_and_why() {
        let many: Vec<Value> = (0..51).map(|_| clip("a", 0.0, 1.0, 1.0, 0.0)).collect();
        for (given, why) in [
            (json!(null), NOT_AN_EDIT.to_string()),
            (json!([1, 2]), NOT_AN_EDIT.to_string()),
            (json!({}), CLIP_COUNT.to_string()),
            (json!({"clips": []}), CLIP_COUNT.to_string()),
            (json!({"clips": many}), CLIP_COUNT.to_string()),
            (json!({"clips": "a"}), CLIP_COUNT.to_string()),
            (json!({"clips": [1]}), "Clip 1 needs a video.".into()),
            (json!({"clips": [{"from": 0, "to": 1}]}), "Clip 1 needs a video.".into()),
            (json!({"clips": [{"id": "", "from": 0, "to": 1}]}), "Clip 1 needs a video.".into()),
            (json!({"clips": [{"id": 5, "from": 0, "to": 1}]}), "Clip 1 needs a video.".into()),
            (json!({"clips": [clip("a", 0.0, 1.0, 1.0, 0.0), {"id": "b", "to": 1}]}), "Clip 2: set a start and end in seconds. The end must follow the start.".into()),
            (json!({"clips": [{"id": "a", "from": "0", "to": 1}]}), "Clip 1: set a start and end in seconds. The end must follow the start.".into()),
            (json!({"clips": [clip("a", -0.1, 1.0, 1.0, 0.0)]}), "Clip 1: set a start and end in seconds. The end must follow the start.".into()),
            (json!({"clips": [clip("a", 1.0, 1.0, 1.0, 0.0)]}), "Clip 1: set a start and end in seconds. The end must follow the start.".into()),
            (json!({"clips": [clip("a", 2.0, 1.0, 1.0, 0.0)]}), "Clip 1: set a start and end in seconds. The end must follow the start.".into()),
            (json!({"clips": [clip("a", 0.0, 1.0, 0.24, 0.0)]}), "Clip 1: the speed is 0.25 to 4 times.".into()),
            (json!({"clips": [clip("a", 0.0, 1.0, 4.01, 0.0)]}), "Clip 1: the speed is 0.25 to 4 times.".into()),
            (json!({"clips": [{"id": "a", "from": 0, "to": 1, "speed": "fast"}]}), "Clip 1: the speed is 0.25 to 4 times.".into()),
            (json!({"clips": [clip("a", 0.0, 9.0, 1.0, 0.0), clip("b", 0.0, 9.0, 1.0, 2.01)]}), "Clip 2: a crossfade is 0 to 2 seconds.".into()),
            (json!({"clips": [clip("a", 0.0, 9.0, 1.0, 0.0), clip("b", 0.0, 9.0, 1.0, -0.5)]}), "Clip 2: a crossfade is 0 to 2 seconds.".into()),
            (json!({"clips": [clip("a", 0.0, 0.19, 1.0, 0.0)]}), "Clip 1 is too short: it must play at least 0.2 seconds.".into()),
            (json!({"clips": [clip("a", 0.0, 1.0, 1.0, 0.0), clip("b", 0.0, 0.79, 4.0, 0.0)]}), "Clip 2 is too short: it must play at least 0.2 seconds.".into()),
            // The fade is longer than half the clip before, or than half its own clip.
            (json!({"clips": [clip("a", 0.0, 1.0, 1.0, 0.0), clip("b", 0.0, 9.0, 1.0, 0.6)]}), "Clip 2: a crossfade is at most half as long as each clip it joins.".into()),
            (json!({"clips": [clip("a", 0.0, 9.0, 1.0, 0.0), clip("b", 0.0, 9.0, 1.0, 0.0), clip("c", 0.0, 1.0, 1.0, 0.6)]}), "Clip 3: a crossfade is at most half as long as each clip it joins.".into()),
            (json!({"clips": [clip("a", 0.0, 150.1, 0.25, 0.0)]}), TOO_LONG.into()),
            (edit(json!({"sound": "yes"})), SOUND_SWITCH.into()),
            (edit(json!({"music": "m"})), MUSIC.into()),
            (edit(json!({"music": {"volume": 1}})), MUSIC.into()),
            (edit(json!({"music": {"id": ""}})), MUSIC.into()),
            (edit(json!({"music": {"id": "m", "volume": 2.01}})), MUSIC_VOLUME.into()),
            (edit(json!({"music": {"id": "m", "volume": -0.1}})), MUSIC_VOLUME.into()),
            (edit(json!({"music": {"id": "m", "fade": 10.5}})), MUSIC_FADE.into()),
            (edit(json!({"music": {"id": "m", "fade": -1}})), MUSIC_FADE.into()),
            (edit(json!({"titles": (0..301).map(|_| json!({"text": "x", "from": 0, "to": 1})).collect::<Vec<_>>()})), TITLE_COUNT.into()),
            (edit(json!({"titles": "x"})), TITLE_COUNT.into()),
            (edit(json!({"titles": [{"text": "  \n ", "from": 0, "to": 1}]})), "Title 1 has no text.".into()),
            (edit(json!({"titles": [{"from": 0, "to": 1}]})), "Title 1 has no text.".into()),
            (edit(json!({"titles": [{"text": "x", "from": 0, "to": 1}, {"text": "y".repeat(201), "from": 0, "to": 1}]})), "Title 2 is longer than 200 letters.".into()),
            (edit(json!({"titles": [{"text": "a\nb\nc\nd", "from": 0, "to": 1}]})), "Title 1 has more than 3 lines.".into()),
            (edit(json!({"titles": [{"text": "x", "from": 0, "to": 7.1}]})), "Title 1 must start and end inside the video, 0 to 7.0 seconds.".into()),
            (edit(json!({"titles": [{"text": "x", "from": -1, "to": 1}]})), "Title 1 must start and end inside the video, 0 to 7.0 seconds.".into()),
            (edit(json!({"titles": [{"text": "x", "from": 2, "to": 2}]})), "Title 1 must start and end inside the video, 0 to 7.0 seconds.".into()),
            (edit(json!({"titles": [{"text": "x", "to": 2}]})), "Title 1 must start and end inside the video, 0 to 7.0 seconds.".into()),
            (edit(json!({"titles": [{"text": "x", "from": 0, "to": 1, "place": "left"}]})), PLACE.into()),
            (edit(json!({"titles": [{"text": "x", "from": 0, "to": 1, "size": 3}]})), SIZE.into()),
            (edit(json!({"shape": "4:3"})), SHAPE.into()),
            (edit(json!({"shape": 1})), SHAPE.into()),
            (edit(json!({"fit": "stretch"})), FIT.into()),
        ] {
            assert_eq!(refused(given.clone()), why, "{given}");
        }
    }

    #[test]
    fn trims_must_stay_inside_their_films() {
        let made = clean(Some(&edit(json!({})))).unwrap();
        assert_eq!(inside(&made, &[3.9, 5.0]), Err("Clip 1: the trim must stay inside the video, 0 to 3.9 seconds.".into()));
        assert_eq!(inside(&made, &[4.0, 2.5]), Err("Clip 2: the trim must stay inside the video, 0 to 2.5 seconds.".into()));
        // A hair past the end is taken, and the clip stays as long as it was asked for.
        assert_eq!(inside(&made, &[3.96, 3.0]), Ok(()));
        // A clip whose film is shorter than its start.
        let late = clean(Some(&json!({"clips": [clip("a", 1.95, 2.0, 0.25, 0.0)]}))).unwrap();
        assert_eq!(inside(&late, &[1.96]), Err("Clip 1 is too short: it must play at least 0.2 seconds.".into()));
    }

    #[test]
    fn frame_sizes_by_shape() {
        assert_eq!(frame_size((1280, 720), Shape::Film, 1280), (1280, 720));
        assert_eq!(frame_size((1280, 720), Shape::Film, 480), (480, 270));
        assert_eq!(frame_size((480, 640), Shape::Film, 480), (360, 480));
        assert_eq!(frame_size((641, 361), Shape::Film, 641), (642, 362));
        assert_eq!(frame_size((1280, 720), Shape::Wide, 1280), (1280, 720));
        assert_eq!(frame_size((1280, 720), Shape::Tall, 1280), (720, 1280));
        assert_eq!(frame_size((1280, 720), Shape::Tall, 1920), (1080, 1920));
        assert_eq!(frame_size((1280, 720), Shape::Square, 1000), (1000, 1000));
        assert_eq!(frame_size((0, 0), Shape::Film, 0), (2, 2));
    }

    #[test]
    fn titles_are_sized_by_the_short_side_and_wrapped() {
        assert_eq!(font_size((1080, 1920), Size::Small), 60);
        assert_eq!(font_size((1080, 1920), Size::Medium), 90);
        assert_eq!(font_size((1920, 1080), Size::Large), 135);
        assert_eq!(font_size((40, 40), Size::Small), 8);
        // 0.9 x 400 / (20 x 0.55) = 32 letters a line.
        assert_eq!(wrap("short", 400, 20), "short");
        assert_eq!(wrap("one two three four five six seven eight nine ten", 400, 20), "one two three four five six\nseven eight nine ten");
        assert_eq!(wrap("a\nb", 400, 20), "a\nb");
        assert_eq!(wrap("x".repeat(70).as_str(), 400, 20), format!("{}\n{}\n{}", "x".repeat(32), "x".repeat(32), "x".repeat(6)));
        assert_eq!(wrap("ab cdefghij", 40, 10), "ab\ncdefgh\nij");
        assert_eq!(wrap("ab  cd", 400, 20), "ab cd");
        // Exactly a line's worth stays on one line.
        assert_eq!(wrap(&format!("{} {}", "x".repeat(15), "y".repeat(16)), 400, 20), format!("{} {}", "x".repeat(15), "y".repeat(16)));
        assert_eq!(wrap(&format!("{} {}", "x".repeat(15), "y".repeat(17)), 400, 20), format!("{}\n{}", "x".repeat(15), "y".repeat(17)));
        assert_eq!(wrap("x", 1, 100), "x");
    }

    /// [VIDEO-066] Chinese, Japanese and Korean titles went past both sides of the picture.
    #[test]
    fn titles_in_signs_as_wide_as_high_fit_the_picture() {
        // 0.9 x 400 / 20 = 18 signs a line, text without spaces broken where the line ends.
        for sign in ["漢", "あ", "ア", "한"] {
            assert_eq!(wrap(sign.repeat(40).as_str(), 400, 20), format!("{}\n{}\n{}", sign.repeat(18), sign.repeat(18), sign.repeat(4)));
            assert_eq!(wrap(sign.repeat(18).as_str(), 400, 20), sign.repeat(18));
        }
        // Words of both kinds on one line, each by its own width; Korean breaks at its spaces.
        assert_eq!(wrap(&format!("{} abcdefghijkl", "漢".repeat(10)), 400, 20), format!("{} abcdefghijkl", "漢".repeat(10)));
        assert_eq!(wrap(&format!("{} abcdefghijklmn", "漢".repeat(10)), 400, 20), format!("{}\nabcdefghijklmn", "漢".repeat(10)));
        assert_eq!(wrap(&format!("{} {}", "한".repeat(10), "글".repeat(10)), 400, 20), format!("{}\n{}", "한".repeat(10), "글".repeat(10)));
        // No line begins with a full stop.
        assert_eq!(wrap(&format!("{}。{}", "漢".repeat(18), "字".repeat(3)), 400, 20), format!("{}\n漢。{}", "漢".repeat(17), "字".repeat(3)));
        assert_eq!(wrap("漢字", 1, 100), "漢字");
    }

    #[test]
    fn tempo_and_numbers() {
        assert_eq!(tempo(1.0), "");
        assert_eq!(tempo(2.0), "atempo=2,");
        assert_eq!(tempo(0.5), "atempo=0.5,");
        assert_eq!(tempo(0.25), "atempo=0.5,atempo=0.5,");
        assert_eq!(tempo(0.4), "atempo=0.5,atempo=0.8,");
        assert_eq!(tempo(4.0), "atempo=4,");
        assert_eq!(tempo(1.25), "atempo=1.25,");
        assert_eq!(tempo(0.75), "atempo=0.75,");
        assert_eq!(trimmed(1.0), "1");
        assert_eq!(trimmed(0.0), "0");
        assert_eq!(trimmed(1.23456), "1.2346");
        assert_eq!(trimmed(2.5), "2.5");
        assert_eq!(trimmed(-0.00001), "0");
    }

    #[test]
    fn the_graph_of_cuts_and_crossfades() {
        let given = json!({"clips": [clip("a", 0.0, 4.0, 1.0, 0.0), clip("b", 1.0, 3.0, 0.5, 1.0), clip("c", 0.0, 2.0, 2.0, 0.0)], "fit": "bars"});
        let made = clean(Some(&given)).unwrap();
        let graph = graph(&made, &[true, false, false], &[], (360, 640), 24u32, "");
        let lines: Vec<&str> = graph.text.split(";\n").collect();
        assert!(graph.audio);
        assert_eq!(lines[0], "[0:v]setpts=(PTS-STARTPTS)/1,fps=24,scale=360:640:force_original_aspect_ratio=decrease:out_color_matrix=bt709:out_range=tv,pad=360:640:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1:range=tv,tpad=stop_mode=clone:stop_duration=1,trim=duration=4,settb=1/(24)[v0]");
        assert!(lines[1].starts_with("[1:v]setpts=(PTS-STARTPTS)/0.5,fps=24,"), "{}", lines[1]);
        assert!(lines[1].ends_with("trim=duration=4,settb=1/(24)[v1]"));
        assert!(lines[2].ends_with("trim=duration=1,settb=1/(24)[v2]"));
        // Clip 2 fades in from 3 s (4 s less its 1 s fade); clip 3 is cut on at 7 s.
        assert_eq!(lines[3], "[v0][v1]xfade=transition=fade:duration=1.000000:offset=3.000000[j1]");
        assert_eq!(lines[4], "[j1][v2]concat=n=2:v=1:a=0,settb=1/(24)[j2]");
        assert_eq!(lines[5], "[j2]format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1:range=tv[vout]");
        // The first film's sound, silence for the others, joined the same way.
        assert_eq!(lines[6], "[0:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=4[a0]");
        assert_eq!(lines[7], "anullsrc=r=48000:cl=stereo,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=4[a1]");
        assert_eq!(lines[8], "anullsrc=r=48000:cl=stereo,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=1[a2]");
        assert_eq!(lines[9], "[a0][a1]acrossfade=d=1[b1]");
        assert_eq!(lines[10], "[b1][a2]concat=n=2:v=0:a=1[b2]");
        assert_eq!(lines[11], "[b2]anull[own]");
        assert_eq!(lines[12], "[own]anull[aout]");
        assert_eq!(lines.len(), 13);
        // A clip with sound at another speed is sped up the same.
        let graph_b = self::graph(&made, &[false, true, true], &[], (360, 640), 24u32, "");
        assert!(graph_b.text.contains("[1:a]asetpts=PTS-STARTPTS,atempo=0.5,aresample"));
        assert!(graph_b.text.contains("[2:a]asetpts=PTS-STARTPTS,atempo=2,aresample"));
        assert!(!graph_b.text.contains("crop"));
    }

    #[test]
    fn video_022_the_sound_of_a_clip_ends_with_its_last_frame() {
        // 1.03 seconds at 24 frames a second are 24.72 frames: the clips end at 24.72 and 49.44, the third
        // begins at 42.24 and ends at 66.96. So 25, 24 and 25 frames, 7 of them in the crossfade.
        let clips: Vec<Value> = (0..3).map(|at| clip("a", 0.0, 1.03, 1.0, if at == 2 { 0.3 } else { 0.0 })).collect();
        let made = graph(&clean(Some(&json!({"clips": clips}))).unwrap(), &[true, false, true], &[], (64, 64), 24u32, "f.ttf").text;
        assert_eq!((made.matches("trim=duration=1.0417").count(), made.matches("trim=duration=1,").count() + made.matches("trim=duration=1[").count(), made.matches("duration=1.03").count()), (4, 2, 0), "{made}");
        assert!(made.contains("xfade=transition=fade:duration=0.291667:offset=1.750000") && made.contains("acrossfade=d=0.2917"), "{made}");
    }

    #[test]
    fn video_219_one_timeline_in_frames_of_the_film() {
        // 20 clips of 0.3 seconds are 7.2 frames each: rounded one by one the last began at frame 140.
        let many = |count: usize, to: f64, speed: f64, fade: f64| (0..count).map(|at| clip("a", 0.0, to, speed, if at > 0 { fade } else { 0.0 })).collect::<Vec<_>>();
        let of = |clips: Vec<Value>, titles: Value, fps: Rate| Timeline::of(&clean(Some(&json!({"clips": clips, "titles": titles}))).unwrap(), fps);
        let mut clips = many(20, 0.3, 1.0, 0.0);
        clips.push(clip("b", 0.0, 1.0, 1.0, 0.0));
        let line = of(clips.clone(), json!([{"text": "x", "from": 6, "to": 6.5}, {"text": "y", "from": 6.5, "to": 6.51}]), 24.into());
        assert_eq!((line.clips[1], line.clips[2], line.clips[20], line.frames()), ((7, 14), (14, 22), (144, 168), 168));
        // A title has a frame at least, and ends where the next one begins.
        assert_eq!(line.titles, [(144, 156), (156, 157)]);
        // The .srt in the order of time, its moments cut off and never rounded up.
        let edit = clean(Some(&json!({"clips": [clip("a", 0.0, 400.0, 1.0, 0.0)], "titles": [{"text": " late ", "from": 61.5, "to": 62}, {"text": "a\r\nb", "from": 0.3, "to": 1}]}))).unwrap();
        assert_eq!(Timeline::of(&edit, 24).srt(&edit), "1\n00:00:00,291 --> 00:00:01,000\na\nb\n\n2\n00:01:01,500 --> 00:01:02,000\nlate\n");
        // Speeds, crossfades and rates that do not divide: never half a frame from the sum, two crossfades never over one another.
        for (fps, to, speed, fade) in [(24.0, 0.31, 1.0, 0.0), (23.976, 0.77, 1.75, 0.2), (29.97, 0.45, 0.75, 0.3), (60.0, 1.03, 4.0, 0.1), (16.0, 0.9, 1.5, 0.25)] {
            let fps = Rate::of(fps);
            let line = of(many(50, to, speed, fade), json!([]), fps);
            let mut at = 0.0;
            for (i, seen) in line.clips.iter().enumerate() {
                let start = if i > 0 { at - fade } else { 0.0 };
                at = start + to / speed;
                assert!((f64::from(seen.0) - start * fps.value()).abs() <= 0.502 && (f64::from(seen.1) - at * fps.value()).abs() <= 0.502, "{fps:?} {i} {seen:?}");
                assert!(i < 2 || line.clips[i - 2].1 <= seen.0, "{fps:?} {i}");
                assert!(i == 0 || fade > 0.0 || line.clips[i - 1].1 == seen.0);
            }
        }
        // A film of two frames a second: a clip has one at least.
        let slow = of(many(4, 0.2, 1.0, 0.0), json!([]), 2.into());
        assert!(slow.clips.iter().all(|clip| clip.1 > clip.0) && slow.clips.windows(2).all(|pair| pair[0].1 == pair[1].0), "{slow:?}");
        // A preview of half the frames: clip 2 begins with frame 7 of the film, shown first at frame 8, a frame into it.
        let edit = clean(Some(&json!({"clips": clips}))).unwrap();
        let text = super::graph(&edit, &[], &[], (64, 64), &Timeline::of(&edit, 24), 12, "").text;
        assert!(text.contains("[1:v]setpts=(PTS-STARTPTS)/1-0.041667/TB,fps=12:start_time=0,") && text.contains("[2:v]setpts=(PTS-STARTPTS)/1,fps=12,"), "{text}");
    }

    #[test]
    fn the_graph_of_crop_music_and_titles() {
        let given = edit(json!({
            "music": {"id": "m", "volume": 0.5, "fade": 2},
            "titles": [{"text": "Hi", "from": 0.5, "to": 3, "place": "top", "size": "small"}, {"text": "Bye", "from": 5, "to": 7, "place": "middle", "size": "large"}],
        }));
        let made = clean(Some(&given)).unwrap();
        let text = graph(&made, &[false, false], &[], (720, 1280), 30u32, "font.ttf").text;
        assert!(text.contains("scale=720:1280:force_original_aspect_ratio=increase:out_color_matrix=bt709:out_range=tv,crop=720:1280,setsar=1"), "{text}");
        assert!(text.contains("[j1]drawtext=fontfile=font.ttf:textfile=title0.txt:expansion=none:fontsize=40:fontcolor=white:borderw=2:bordercolor=black@0.85:line_spacing=8:text_align=C:x=(w-text_w)/2:y=h*0.06:enable='between(t,0.4833,2.9833)'[t0]"), "{text}");
        assert!(text.contains("[t0]drawtext=fontfile=font.ttf:textfile=title1.txt:expansion=none:fontsize=90:fontcolor=white:borderw=6:bordercolor=black@0.85:line_spacing=18:text_align=C:x=(w-text_w)/2:y=(h-text_h)/2:enable='between(t,4.9833,6.9833)'[t1]"), "{text}");
        assert!(text.contains("[t1]format=yuv420p,setparams="));
        // No film has sound: the music alone, 7 s long, fading out over its last 2.
        assert!(!text.contains("[own]"));
        assert!(text.contains("[2:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=0.5,apad,atrim=duration=7,afade=t=out:st=5:d=2[music]"), "{text}");
        assert!(text.ends_with("[music]anull[aout]"));
        let bottom = clean(Some(&edit(json!({"titles": [{"text": "x", "from": 0, "to": 1}]})))).unwrap();
        assert!(graph(&bottom, &[], &[], (100, 100), 24u32, "f.ttf").text.contains(":y=h*0.94-text_h:"));
        // With the films' sound too, the two are mixed; the fade is never longer than the film.
        let both = clean(Some(&edit(json!({"music": {"id": "m", "fade": 10}})))).unwrap();
        let mixed = graph(&both, &[true, false], &[], (720, 1280), 30u32, "");
        assert!(mixed.text.contains("volume=1,apad,atrim=duration=7,afade=t=out:st=0:d=7[music]"), "{}", mixed.text);
        assert!(mixed.text.ends_with("[own][music]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89:level=0:latency=1[aout]"));
        let flat = clean(Some(&edit(json!({"music": {"id": "m"}})))).unwrap();
        assert!(graph(&flat, &[false, false], &[], (720, 1280), 30u32, "").text.contains("atrim=duration=7[music]"));
        // The films' sound off: no sound at all without music.
        let quiet = clean(Some(&edit(json!({"sound": false})))).unwrap();
        let silent = graph(&quiet, &[true, true], &[], (720, 1280), 30u32, "");
        assert!(!silent.audio);
        assert!(!silent.text.contains(":a]"));
        assert!(!silent.text.contains("aout"));
        // On, but no film has any.
        assert!(!graph(&clean(Some(&edit(json!({})))).unwrap(), &[false, false], &[], (720, 1280), 30u32, "").audio);
    }

    #[test]
    fn the_arguments_seek_each_film_to_its_trim() {
        let made = clean(Some(&edit(json!({"music": {"id": "m"}})))).unwrap();
        let sources = Sources { films: vec![PathBuf::from("a.mp4"), PathBuf::from("b.mp4")], sounds: vec![false, false], music: Some(PathBuf::from("m.flac")), ..Default::default() };
        let args = arguments(&made, &sources, "graph.txt", true, (720, 1280), 24u32, Path::new("out.mp4"));
        // [SAFE-035] The kinds a file may be stand before each of them; the rest as it was.
        let told = crate::film::FROM_OUTSIDE.join(" ") + " ";
        let films = crate::film::FROM_LIBRARY.join(" ") + " ";
        let joined = args.join(" ");
        assert_eq!((joined.matches(&told).count(), joined.matches(&films).count()), (1, 2));
        let joined = joined.replace(&told, "").replace(&films, "");
        assert!(joined.starts_with("-y -hide_banner -loglevel error -ss 0 -t 4 -i a.mp4 -ss 1 -t 2 -i b.mp4 -i m.flac -/filter_complex graph.txt -map [vout] -map [aout] -c:a aac -b:a 160k -c:v libopenh264 -b:v 4423680 -r 24 "), "{joined}");
        assert!(joined.ends_with("-pix_fmt yuv420p -movflags +faststart -f mp4 out.mp4"));
        let silent = arguments(&made, &Sources { music: None, ..sources }, "graph.txt", false, (64, 64), 12u32, Path::new("out.mp4")).join(" ");
        assert!(!silent.contains("[aout]") && !silent.contains("m.flac"));
        assert!(silent.contains("-b:v 500000 "));
        let webm = webm_arguments(Path::new("in.mp4"), Path::new("out.webm")).join(" ").replace(&told, "");
        assert_eq!(webm, "-y -hide_banner -loglevel error -i in.mp4 -c:v libvpx-vp9 -crf 32 -b:v 0 -row-mt 1 -deadline good -cpu-used 4 -pix_fmt yuv420p -c:a libopus -b:a 128k -f webm out.webm");
    }

    #[test]
    fn video_201_fifty_clips_with_long_paths_fit_a_command() {
        // Windows takes 32 767 letters; a path without a special setting has up to 259.
        let clips: Vec<Value> = (0..MOST_CLIPS).map(|_| clip("a", 123.4567, 125.4567, 1.0, 0.0)).collect();
        let edit = clean(Some(&json!({"clips": clips, "music": {"id": "m"}}))).unwrap();
        let long = PathBuf::from(format!("C:/{}.mp4", "x".repeat(252)));
        let sources = Sources { films: vec![long.clone(); MOST_CLIPS], sounds: vec![true; MOST_CLIPS], rates: vec![24.into(); MOST_CLIPS], music: Some(long.clone()), ..Default::default() };
        let args = arguments(&edit, &sources, "graph.txt", true, (64, 64), 24u32, &long);
        let letters: usize = args.iter().map(|one| one.len() + 3).sum();
        assert!(letters < 25_000, "{letters}");
    }

    #[test]
    fn video_204_the_size_is_that_of_the_best_clip() {
        let size = |films: &[(u32, u32)], shape| edit_size(films, shape, LARGEST_SIDE);
        // A small clip first takes nothing from a large one after it; its shape stays.
        assert_eq!(size(&[(320, 180), (3840, 2160)], Shape::Film), (3840, 2160));
        assert_eq!(size(&[(1280, 720), (720, 1280)], Shape::Film), (1280, 720));
        assert_eq!(size(&[(720, 1280), (1920, 1080)], Shape::Film), (1080, 1920));
        // One film is as it was; a shape asked is as long as the film, 1920 at most, or as its own pixels fill it.
        assert_eq!(size(&[(1344, 768)], Shape::Film), (1344, 768));
        assert_eq!(size(&[(1280, 720)], Shape::Tall), (720, 1280));
        assert_eq!(size(&[(3840, 2160)], Shape::Film), (3840, 2160));
        assert_eq!(size(&[(3840, 2160)], Shape::Wide), (3840, 2160));
        assert_eq!(size(&[(3840, 2160)], Shape::Tall), (1216, 2160));
        assert_eq!(size(&[(3840, 2160)], Shape::Square), (2160, 2160));
        // OpenH264 takes no more than 3840 x 2160 and its like, and no film is wider than that.
        for (films, shape) in [([(3840, 2880), (64, 64)], Shape::Film), ([(64, 64), (3840, 3840)], Shape::Film), ([(3072, 3840), (3840, 3072)], Shape::Square), ([(7680, 4320), (64, 64)], Shape::Film)] {
            let (w, h) = size(&films, shape);
            assert!(writable((w, h)) && w.max(h) > 2800, "{films:?}: {w} x {h}");
        }
        assert_eq!(edit_size(&[(320, 180), (3840, 2160)], Shape::Film, PREVIEW_SIDE), (480, 270));
        assert_eq!(size(&[(0, 0)], Shape::Film), (64, 64));
        assert_eq!(size(&[], Shape::Wide), (64, 36));
    }

    #[test]
    fn video_206_a_clip_is_opened_at_a_frame() {
        let fps = Rate::of(23.976);
        for (from, rate, opened) in [(0.0, 24.into(), 0.0), (0.1, 24.into(), 0.0833), (0.12, 24.into(), 0.125), (0.5, 24.into(), 0.5), (1.0, fps, 1.001), (100.0, fps, 100.0165)] {
            assert_eq!(opened_at(from, rate), opened, "{from}");
        }
        // Eased where the sound is cut; not at the ends, in a crossfade, or where a film goes on.
        let clips = json!([clip("a", 0.0, 1.0, 1.0, 0.0), clip("a", 1.0, 2.0, 1.0, 0.0), clip("b", 0.0, 1.0, 1.0, 0.0), clip("b", 2.0, 3.0, 1.0, 0.5)]);
        let text = graph(&clean(Some(&json!({"clips": clips}))).unwrap(), &[true; 4], &[], (64, 64), 24u32, "").text;
        let eased: Vec<&str> = text.split(";\n").filter(|line| line.contains("afade")).map(|line| &line[line.find("afade").unwrap()..]).collect();
        assert_eq!(eased, ["afade=t=out:st=0.995:d=0.005[a1]", "afade=t=in:d=0.005[a2]"], "{text}");
    }

    fn repo() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
    }

    #[test]
    fn the_font_is_the_first_with_every_letter() {
        let pt = repo().join("fonts").join("bundled").join("PTSans-Regular.ttf");
        let data = std::fs::read(&pt).unwrap();
        assert!(covers(&data, &["Hello, world!", "Привет\nмир"]));
        assert!(!covers(&data, &["你好"]));
        assert!(!covers(b"not a font", &["a"]));
        let nowhere = PathBuf::from("nowhere/font.ttf");
        assert_eq!(font_for(&[nowhere.clone(), pt.clone()], &["Hello"]), Some(pt.clone()));
        // A font with no such letters is still the one used when there is no other.
        assert_eq!(font_for(std::slice::from_ref(&pt), &["你好"]), Some(pt.clone()));
        assert_eq!(font_for(&[nowhere], &["Hello"]), None);
        assert_eq!(fonts(&repo())[0], pt);
    }

    #[test]
    fn what_ffmpeg_says_of_a_film() {
        let said = "Input #0, mov,mp4, from 'a.mp4':\n  Duration: 01:02:03.50, start: 0.000000, bitrate: 601 kb/s\n  Stream #0:0[0x1](und): Video: h264, yuv420p\n  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz\n";
        assert_eq!(probed(said), Probed { seconds: Some(3723.5), sound: true, guessed: false });
        assert_eq!(probed("  Duration: 00:00:02.25, start: 0\n  Stream #0:0: Video: vp9\n"), Probed { seconds: Some(2.25), sound: false, guessed: false });
        // A sound named in the metadata is no sound; no duration or N/A is none.
        assert_eq!(probed("    title: Audio: none\n  Duration: N/A, bitrate: N/A\n"), Probed { seconds: None, sound: false, guessed: false });
        assert_eq!(probed("  Duration: 00:00:00.00, start\n"), Probed { seconds: None, sound: false, guessed: false });
        assert_eq!(probed("  Duration: 00:00"), Probed { seconds: None, sound: false, guessed: false });
        assert_eq!(probed(""), Probed { seconds: None, sound: false, guessed: false });
    }

    #[test]
    fn an_effect_to_the_music_read_and_written_back() {
        let with = |effect: Value| clean(Some(&edit(json!({"music": {"id": "m", "effect": effect}}))));
        let made = with(json!({"kind": "flash"})).unwrap();
        assert_eq!(made.music.as_ref().unwrap().effect, Some(Effect { kind: Kind::Flash, follows: Follows::Beat, strength: 0.5 }));
        assert_eq!(made.wire()["music"]["effect"], json!({"kind": "flash", "follows": "beat", "strength": 0.5}));
        assert_eq!(clean(Some(&made.wire())), Ok(made));
        // An edit without one is written as before it was there, and so is its graph.
        let plain = with(Value::Null).unwrap();
        assert_eq!(plain.wire()["music"], json!({"id": "m", "volume": 1.0, "fade": 0.0}));
        assert!(!graph(&plain, &[false, false], &[], (64, 64), 24u32, "").text.contains("sendcmd"));
        for wrong in [json!("zoom"), json!({}), json!({"kind": "shake"}), json!({"kind": "zoom", "follows": "words"})] {
            assert_eq!(with(wrong).unwrap_err(), EFFECT);
        }
        for strength in [-0.1, 1.1] {
            assert_eq!(with(json!({"kind": "zoom", "strength": strength})).unwrap_err(), EFFECT_STRENGTH);
        }
        // The titles stand over it: they are drawn after.
        let titled = clean(Some(&edit(json!({"music": {"id": "m", "effect": {"kind": "zoom"}}, "titles": [{"text": "x", "from": 0, "to": 1}]})))).unwrap();
        let text = graph(&titled, &[false, false], &[], (64, 64), 24u32, "f.ttf").text;
        assert!(text.find("sendcmd").unwrap() < text.find("drawtext").unwrap() && text.contains("[fx]drawtext"), "{text}");
    }

    /// A white cross on grey for `seconds`, with the music of `clicks` beats a minute, given `effect`;
    /// answers its frames as RGB, 96 x 64 at 24 a second.
    fn driven(name: &str, bpm: f64, effect: Value) -> Result<Vec<Vec<u8>>, String> {
        let film = scratch(&format!("{name}.mp4"));
        let cross = "color=c=0x606060:s=96x64:r=24:d=4,drawbox=x=46:y=0:w=4:h=64:color=white:t=fill,drawbox=x=0:y=30:w=96:h=4:color=white:t=fill";
        let run = |args: &[&str]| {
            let done = Command::new(ffmpeg()).args(["-y", "-v", "error"]).args(args).output().unwrap();
            assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
            done.stdout
        };
        run(&["-f", "lavfi", "-i", cross, "-c:v", "libopenh264", "-b:v", "3000000", "-pix_fmt", "yuv420p", &film.to_string_lossy()]);
        let music = scratch(&format!("{name}.wav"));
        std::fs::write(&music, sound_drive::tests::wav(&sound_drive::tests::clicks(bpm, 12.0, 0.25))).unwrap();
        let made = clean(Some(&json!({"clips": [clip("a", 0.0, 4.0, 1.0, 0.0)], "music": {"id": "m", "effect": effect}}))).unwrap();
        let out = scratch(&format!("{name}-out.mp4"));
        let sources = Sources { films: vec![film], sounds: vec![false], music: Some(music), ..Default::default() };
        render(&ffmpeg(), &scratch(&format!("{name}-work")), None, &made, &sources, (96, 64), 24u32, &out)?;
        Ok(run(&["-i", &out.to_string_lossy(), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).as_chunks::<{ 96 * 64 * 3 }>().0.iter().map(|frame| frame.to_vec()).collect())
    }

    #[test]
    fn safe_035_an_edit_opens_no_list() {
        // [SAFE-035] A film or a music that is a list of other files ends the edit; a film does not.
        let made = driven("whole", 120.0, json!({"kind": "flash", "strength": 1}));
        assert_eq!(made.unwrap().len(), 96);
        let edit = clean(Some(&json!({"clips": [clip("a", 0.0, 1.0, 1.0, 0.0)], "music": {"id": "m"}}))).unwrap();
        for (name, list) in crate::film::lists::lists_of("whole.mp4") {
            let source = scratch(name);
            std::fs::write(&source, list).unwrap();
            for (films, music) in [(source.clone(), scratch("whole.wav")), (scratch("whole.mp4"), source.clone())] {
                let sources = Sources { films: vec![films], sounds: vec![false], music: Some(music), ..Default::default() };
                let args = arguments(&edit, &sources, "g", false, (96, 64), 24u32, Path::new("o"));
                assert_eq!(args.iter().filter(|one| [crate::film::FROM_OUTSIDE[1], crate::film::FROM_LIBRARY[1]].contains(&one.as_str())).count(), 2);
                assert!(render(&ffmpeg(), &scratch("list-work"), None, &edit, &sources, (96, 64), 24u32, &scratch("list-out.mp4")).is_err(), "{name}");
            }
        }
    }

    /// The value of a colour at a place of a frame.
    fn at(frame: &[u8], x: usize, y: usize, colour: usize) -> i32 {
        i32::from(frame[(y * 96 + x) * 3 + colour])
    }

    #[test]
    fn the_picture_flashes_on_the_beat_and_goes_back() {
        let frames = driven("flash", 120.0, json!({"kind": "flash", "strength": 1})).unwrap();
        assert_eq!(frames.len(), 96);
        let light: Vec<i32> = frames.iter().map(|frame| at(frame, 20, 12, 1)).collect();
        // Beats at 0.25 s and each half second: frames 6, 18, 30...
        for beat in (6..90).step_by(12) {
            let near = light[beat - 1..=beat + 2].iter().max().unwrap();
            assert!(*near > 130 && *near < 175, "{beat}: {light:?}");
            assert!((light[beat - 3] - 96).abs() < 12, "{beat}: {light:?}");
        }
    }

    #[test]
    fn the_zoom_keeps_the_middle_in_its_place() {
        let frames = driven("zoom", 120.0, json!({"kind": "zoom", "strength": 1})).unwrap();
        assert_eq!(frames.len(), 96);
        let across = |frame: &Vec<u8>| {
            let lit: Vec<usize> = (0..96).filter(|x| at(frame, *x, 10, 1) > 170).collect();
            (lit.first().copied().unwrap_or(0) + lit.last().copied().unwrap_or(0), lit.len())
        };
        for (n, frame) in frames.iter().enumerate() {
            let (middle, wide) = across(frame);
            assert!((middle as i32 - 95).abs() <= 2 && wide >= 3, "{n}: {middle} {wide}");
        }
        // Moving at all: the frame of a beat is not the frame before it.
        let moved = frames[6..9].iter().map(|frame| frame.iter().zip(&frames[4]).map(|(a, b)| u32::from(a.abs_diff(*b))).sum::<u32>()).max().unwrap();
        assert!(moved > 20_000, "{moved}");
    }

    #[test]
    fn red_and_blue_part_on_the_beat() {
        let frames = driven("split", 120.0, json!({"kind": "split", "strength": 1})).unwrap();
        let apart = |frame: &Vec<u8>| (0..96).map(|x| (at(frame, x, 10, 0) - at(frame, x, 10, 2)).abs()).sum::<i32>();
        let loudest = (5..9).map(|n| apart(&frames[n])).max().unwrap();
        assert!(loudest > 3 * apart(&frames[3]) + 100, "{loudest} {}", apart(&frames[3]));
    }

    #[test]
    fn music_without_a_beat_is_refused_with_the_way_out() {
        assert_eq!(driven("none", 0.0, json!({"kind": "zoom"})).unwrap_err(), NO_BEAT);
        // Followed by its loudness, it does no more than nothing.
        assert_eq!(driven("steady", 0.0, json!({"kind": "zoom", "follows": "loudness"})).unwrap().len(), 96);
    }

    fn ffmpeg() -> PathBuf {
        crate::film::find(&repo()).expect("app/ffmpeg is missing: run `node app/scripts/ffmpeg.mjs` first")
    }

    /// In a folder of each test's own (a test runs in a thread of its name): one that ends clears its own.
    fn scratch(name: &str) -> PathBuf {
        let test = std::thread::current().name().unwrap_or("main").replace("::", "-");
        let folder = std::env::temp_dir().join(format!("nyxd-cutting-{}-{test}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        folder.join(name)
    }

    /// A film of `seconds` at `fps` whose frame i is grey `10 * i % 250`, with a tone when `tone`.
    fn film(name: &str, size: (u32, u32), fps: u32, seconds: u32, tone: bool) -> PathBuf {
        let out = scratch(name);
        let mut args: Vec<String> = ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"].map(String::from).to_vec();
        args.push(format!("color=c=black:s={}x{}:r={fps}:d={seconds},geq=lum='mod(N*10,250)':cb=128:cr=128", size.0, size.1));
        if tone {
            args.extend(["-f", "lavfi", "-i"].map(String::from));
            args.push(format!("sine=frequency=440:duration={seconds}"));
            args.extend(["-c:a", "aac"].map(String::from));
        }
        args.extend(["-c:v", "libopenh264", "-b:v", "2000000", "-pix_fmt", "yuv420p"].map(String::from));
        args.push(out.to_string_lossy().into_owned());
        let done = Command::new(ffmpeg()).args(&args).output().unwrap();
        assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
        out
    }

    fn duration(path: &Path) -> f64 {
        let done = Command::new(ffmpeg()).args(["-hide_banner", "-i"]).arg(path).output().unwrap();
        let said = String::from_utf8_lossy(&done.stderr).to_string();
        let at = said.find("Duration: ").expect("a duration") + 10;
        let parts: Vec<f64> = said[at..at + 11].split(':').map(|part| part.parse().unwrap()).collect();
        parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]
    }

    #[test]
    fn an_edit_rendered() {
        let ffmpeg = ffmpeg();
        let a = film("a.mp4", (160, 96), 20u32, 3, true);
        let b = film("b.mp4", (96, 160), 10u32, 2, false);
        let (heard, silent) = (probe(&ffmpeg, &a), probe(&ffmpeg, &b));
        assert!(heard.sound && !silent.sound);
        assert!((heard.seconds.unwrap() - 3.0).abs() < 0.05 && (silent.seconds.unwrap() - 2.0).abs() < 0.05, "{heard:?} {silent:?}");
        assert_eq!(probe(&ffmpeg, Path::new("nowhere.mp4")), Probed { seconds: None, sound: false, guessed: false });
        assert_eq!(probe(Path::new("nowhere/ffmpeg.exe"), &a), Probed { seconds: None, sound: false, guessed: false });
        let given = json!({
            "clips": [clip("a", 0.5, 2.5, 2.0, 0.0), clip("b", 0.0, 2.0, 1.0, 0.4)],
            "titles": [{"text": "Hello 100%", "from": 0.2, "to": 2.0}],
            "shape": "9:16",
        });
        let made = clean(Some(&given)).unwrap();
        inside(&made, &[3.0, 2.0]).unwrap();
        let sources = Sources { films: vec![a.clone(), b.clone()], sounds: vec![true, false], music: None, ..Default::default() };
        let out = scratch("edit.mp4");
        let font = fonts(&repo())[0].clone();
        let work = scratch("work");
        assert_eq!(render(&ffmpeg, &work, Some(&font), &made, &sources, (90, 160), 20u32, &out), Ok(true));
        assert!(!work.exists());
        // 1 s, then 2 s joined by a fade of 0.4 s: 2.6 s.
        assert!((duration(&out) - 2.6).abs() < 0.08, "{}", duration(&out));
        let frames = crate::film::read(&ffmpeg, &out, (90, 160)).unwrap();
        assert!((51..=53).contains(&frames.len()), "{}", frames.len());
        // Clip 1 plays the film's frames 10.. at twice the speed: frame 2 of the edit shows the
        // film's frame 14 (grey 140, 144 once in RGB) in the corner, where no title is.
        let corner = |frame: &Vec<u8>| frame[(150 * 90 + 2) * 3] as i32;
        assert!((corner(&frames[2]) - 144).abs() < 16, "{}", corner(&frames[2]));
        // The end is clip 2's last frame: grey 190 (203 in RGB).
        assert!((corner(frames.last().unwrap()) - 203).abs() < 16, "{}", corner(frames.last().unwrap()));
        // Without titles no font is needed; with titles and none, it is refused.
        let plain = clean(Some(&json!({"clips": [clip("b", 0.0, 1.0, 1.0, 0.0)], "sound": false}))).unwrap();
        let only_b = Sources { films: vec![b.clone()], sounds: vec![false], music: None, ..Default::default() };
        assert_eq!(render(&ffmpeg, &work, None, &plain, &only_b, (96, 160), 10u32, &out), Ok(false));
        assert_eq!(render(&ffmpeg, &work, None, &made, &sources, (90, 160), 20u32, &out), Err("There is no font to draw the titles in.".into()));
        assert!(!out.exists() && !work.exists());
        assert_eq!(render(Path::new("nowhere/ffmpeg.exe"), &work, None, &plain, &only_b, (96, 160), 10u32, &out), Err(crate::film::NO_FFMPEG.into()));
        // A film that is not there: ffmpeg's own words, nothing left behind.
        let missing = Sources { films: vec![scratch("gone.mp4")], sounds: vec![false], music: None, ..Default::default() };
        assert!(render(&ffmpeg, &work, None, &plain, &missing, (96, 160), 10u32, &out).unwrap_err().starts_with("ffmpeg could not write the film: "));
        assert!(!out.exists() && !work.exists());
        let _ = std::fs::remove_dir_all(a.parent().unwrap());
    }
}
