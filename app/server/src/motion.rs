//! Motion, a tool of Fix (ROADMAP 6c, iteration 31): a looping film made from one still with no
//! model. Camera moves over the picture cut into layers by its depth map (push in, orbit,
//! sway), or a plain pan and zoom over it when there is no depth. Each layer's hidden part, the
//! part a nearer layer covers, is filled from what lies behind it by a push-pull fill, so a
//! moving near layer uncovers a likely background and not a hole.

use serde_json::{json, Map, Value};

use crate::cv::{self, Mat};
use crate::pictures::Pixels;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Move {
    Push,
    Orbit,
    Sway,
    Zoom,
    Pan,
    /// Parts painted on the picture flow or sway; the rest stays still.
    Paint,
}

impl Move {
    fn parse(text: &str) -> Option<Move> {
        match text {
            "push" => Some(Move::Push),
            "orbit" => Some(Move::Orbit),
            "sway" => Some(Move::Sway),
            "zoom" => Some(Move::Zoom),
            "pan" => Some(Move::Pan),
            "paint" => Some(Move::Paint),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Move::Push => "push",
            Move::Orbit => "orbit",
            Move::Sway => "sway",
            Move::Zoom => "zoom",
            Move::Pan => "pan",
            Move::Paint => "paint",
        }
    }

    /// Whether the move parts the picture by depth.
    pub fn by_depth(self) -> bool {
        matches!(self, Move::Push | Move::Orbit | Move::Sway)
    }
}

/// A film's settings, checked.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    pub moving: Move,
    /// 0..1
    pub strength: f32,
    /// The depth that stays still, 0 (far) to 1 (near).
    pub focus: f32,
    pub seconds: u32,
    pub fps: u32,
    /// The long side: 720, 1080, or 0 for the picture's own (up to 1920).
    pub size: u32,
    /// Particles over the film, how many (0..1), and whether they pass behind what is nearer
    /// than the focus.
    pub overlay: Overlay,
    pub amount: f32,
    pub behind: bool,
    /// Light or water over the painted area (or the whole picture), and how strong (0..1).
    pub light: Light,
    pub glow: f32,
    /// How a painted part moves on its own, and how much (0..1).
    pub part: Part,
    pub swing: f32,
    /// The eyes painted over close now and then (`blink`), and once a loop look aside (`glance`):
    /// each from a frame the model repainted (see /motion/eyes).
    pub blink: bool,
    pub glance: bool,
    /// The picture's seed: the particles are the same in a preview and its Keep. Not sent by
    /// the page: the server sets it from the version.
    pub seed: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Overlay {
    None,
    Snow,
    Rain,
    Petals,
    Embers,
    Dust,
}

impl Overlay {
    fn parse(text: &str) -> Option<Overlay> {
        match text {
            "none" => Some(Overlay::None),
            "snow" => Some(Overlay::Snow),
            "rain" => Some(Overlay::Rain),
            "petals" => Some(Overlay::Petals),
            "embers" => Some(Overlay::Embers),
            "dust" => Some(Overlay::Dust),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Overlay::None => "none",
            Overlay::Snow => "snow",
            Overlay::Rain => "rain",
            Overlay::Petals => "petals",
            Overlay::Embers => "embers",
            Overlay::Dust => "dust",
        }
    }

    /// How many particles at full amount, whatever the film's size.
    fn most(self) -> usize {
        match self {
            Overlay::None => 0,
            Overlay::Snow => 400,
            Overlay::Rain => 600,
            Overlay::Petals => 90,
            Overlay::Embers => 160,
            Overlay::Dust => 260,
        }
    }
}

/// Light or water moving over a part of the picture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Light {
    None,
    /// Waves that bend what is under them.
    Ripples,
    /// The bright network light makes at the bottom of shallow water.
    Caustics,
    /// Rays from the brightest place, shimmering.
    Rays,
    /// A bright band that sweeps across, as on metal or glass.
    Shine,
    /// Sparkles that twinkle on the bright places.
    Glitter,
}

impl Light {
    fn parse(text: &str) -> Option<Light> {
        match text {
            "none" => Some(Light::None),
            "ripples" => Some(Light::Ripples),
            "caustics" => Some(Light::Caustics),
            "rays" => Some(Light::Rays),
            "shine" => Some(Light::Shine),
            "glitter" => Some(Light::Glitter),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Light::None => "none",
            Light::Ripples => "ripples",
            Light::Caustics => "caustics",
            Light::Rays => "rays",
            Light::Shine => "shine",
            Light::Glitter => "glitter",
        }
    }
}

/// How a painted part moves on its own: cut out, its place filled from around it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    None,
    /// Back and forth from where it is held: where its first stroke starts.
    Sway,
    /// Grows and shrinks a little.
    Pulse,
    /// Shakes fast in place.
    Shake,
    /// Turns round its middle.
    Spin,
}

impl Part {
    fn parse(text: &str) -> Option<Part> {
        match text {
            "none" => Some(Part::None),
            "sway" => Some(Part::Sway),
            "pulse" => Some(Part::Pulse),
            "shake" => Some(Part::Shake),
            "spin" => Some(Part::Spin),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Part::None => "none",
            Part::Sway => "sway",
            Part::Pulse => "pulse",
            Part::Shake => "shake",
            Part::Spin => "spin",
        }
    }
}

pub const LONGEST: u32 = 1920;
pub const NO_DEPTH: &str = "The depth of this picture is not worked out: there is no depth reader on this computer. Zoom and Pan need none.";

fn number(given: &Map<String, Value>, key: &str, fallback: f64, low: f64, high: f64, why: &str) -> Result<f64, String> {
    match given.get(key) {
        None => Ok(fallback),
        Some(value) => value.as_f64().filter(|v| v.is_finite() && (low..=high).contains(v)).ok_or_else(|| why.to_string()),
    }
}

/// The settings a page sent, checked: {move, strength 0–100, focus 0–100, seconds 2–12, fps 24
/// or 30, size 720, 1080 or 0}; what is left out takes its default.
pub fn clean(value: Option<&Value>) -> Result<Settings, String> {
    let empty = Map::new();
    let given = match value {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(given)) => given,
        Some(_) => return Err("The motion's settings are not readable.".into()),
    };
    let moving = match given.get("move") {
        None => Move::Push,
        Some(value) => value.as_str().and_then(Move::parse).ok_or("The move is one of push, orbit, sway, zoom, pan and paint.")?,
    };
    let strength = number(given, "strength", 50.0, 0.0, 100.0, "The strength is 0 to 100.")?;
    let focus = number(given, "focus", 70.0, 0.0, 100.0, "The focus is 0 to 100.")?;
    let seconds = number(given, "seconds", 6.0, 2.0, 12.0, "A film from a still is 2 to 12 seconds long.")?;
    if seconds.fract() != 0.0 {
        return Err("A film from a still is 2 to 12 seconds long.".into());
    }
    let fps = number(given, "fps", 24.0, 24.0, 30.0, "A film from a still has 24 or 30 frames a second.")?;
    if fps != 24.0 && fps != 30.0 {
        return Err("A film from a still has 24 or 30 frames a second.".into());
    }
    let size = number(given, "size", 1080.0, 0.0, 1080.0, "The film's size is 720, 1080 or the picture's own.")?;
    if ![0.0, 720.0, 1080.0].contains(&size) {
        return Err("The film's size is 720, 1080 or the picture's own.".into());
    }
    let overlay = match given.get("overlay") {
        None => Overlay::None,
        Some(value) => value.as_str().and_then(Overlay::parse).ok_or("The particles are one of none, snow, rain, petals, embers and dust.")?,
    };
    let amount = number(given, "amount", 50.0, 0.0, 100.0, "How many particles is 0 to 100.")?;
    let behind = match given.get("place").map(|value| value.as_str()) {
        None | Some(Some("front")) => false,
        Some(Some("behind")) => true,
        Some(_) => return Err("The particles go in front or behind.".into()),
    };
    let light = match given.get("light") {
        None => Light::None,
        Some(value) => value.as_str().and_then(Light::parse).ok_or("The light is one of none, ripples, caustics, rays, shine and glitter.")?,
    };
    let glow = number(given, "glow", 50.0, 0.0, 100.0, "The light's strength is 0 to 100.")?;
    let part = match given.get("part") {
        None => Part::None,
        Some(value) => value.as_str().and_then(Part::parse).ok_or("The part's move is one of none, sway, pulse, shake and spin.")?,
    };
    let swing = number(given, "swing", 50.0, 0.0, 100.0, "How much the part moves is 0 to 100.")?;
    let switch = |key: &str, why: &str| match given.get(key) {
        None => Ok(false),
        Some(Value::Bool(on)) => Ok(*on),
        Some(_) => Err(why.to_string()),
    };
    let blink = switch("blink", "Blinking is on or off.")?;
    let glance = switch("glance", "Looking aside is on or off.")?;
    Ok(Settings {
        moving,
        strength: (strength / 100.0) as f32,
        focus: (focus / 100.0) as f32,
        seconds: seconds as u32,
        fps: fps as u32,
        size: size as u32,
        overlay,
        amount: (amount / 100.0) as f32,
        behind,
        light,
        glow: (glow / 100.0) as f32,
        part,
        swing: (swing / 100.0) as f32,
        blink,
        glance,
        seed: 0,
    })
}

impl Settings {
    /// As kept in a film's params.
    pub fn wire(&self) -> Value {
        json!({"move": self.moving.name(), "strength": (self.strength * 100.0).round(), "focus": (self.focus * 100.0).round(),
               "seconds": self.seconds, "fps": self.fps, "size": self.size, "overlay": self.overlay.name(),
               "amount": (self.amount * 100.0).round(), "place": if self.behind { "behind" } else { "front" },
               "light": self.light.name(), "glow": (self.glow * 100.0).round(),
               "part": self.part.name(), "swing": (self.swing * 100.0).round(),
               "blink": self.blink, "glance": self.glance})
    }

    pub fn frames(&self) -> usize {
        (self.seconds * self.fps) as usize
    }
}

/// The film's size for a picture of `width` × `height` with its long side at `long` (0: the
/// picture's own up to LONGEST), never larger than the picture.
pub fn film_size(width: u32, height: u32, long: u32) -> (u32, u32) {
    let own = width.max(height).max(1);
    let wanted = if long == 0 { own.min(LONGEST) } else { long.min(own) };
    let scale = f64::from(wanted) / f64::from(own);
    ((f64::from(width) * scale).round().max(2.0) as u32, (f64::from(height) * scale).round().max(2.0) as u32)
}

/// How many layers a picture is cut into by depth.
const LAYERS: usize = 8;
/// How far a layer's edge fades, in depth.
const EDGE: f32 = 0.02;

/// Holes filled from what is around them (push-pull): `known` 0..1 says how much each pixel is
/// to be kept; the rest comes from the pyramid of the known pixels, averaged ever coarser and
/// drawn back up, so a hole takes the colours of its rim and blends to the far side.
pub fn fill(values: &Mat, known: &[f32]) -> Mat {
    let c = values.c;
    // Each level: premultiplied values and weights.
    let mut levels: Vec<(Mat, Vec<f32>)> = Vec::new();
    let mut sums = Mat { w: values.w, h: values.h, c, data: values.data.iter().enumerate().map(|(i, v)| v * known[i / c]).collect() };
    let mut weights = known.to_vec();
    loop {
        let (w, h) = (sums.w, sums.h);
        levels.push((sums.clone(), weights.clone()));
        if w <= 1 && h <= 1 {
            break;
        }
        let (nw, nh) = (w.div_ceil(2), h.div_ceil(2));
        let mut next = Mat::new(nw, nh, c);
        let mut next_weights = vec![0.0f32; nw * nh];
        for y in 0..nh {
            for x in 0..nw {
                let mut count = 0.0;
                for (sx, sy) in [(2 * x, 2 * y), (2 * x + 1, 2 * y), (2 * x, 2 * y + 1), (2 * x + 1, 2 * y + 1)] {
                    if sx < w && sy < h {
                        count += 1.0;
                        next_weights[y * nw + x] += weights[sy * w + sx];
                        for k in 0..c {
                            next.data[(y * nw + x) * c + k] += sums.data[(sy * w + sx) * c + k];
                        }
                    }
                }
                next_weights[y * nw + x] /= count;
                for k in 0..c {
                    next.data[(y * nw + x) * c + k] /= count;
                }
            }
        }
        sums = next;
        weights = next_weights;
    }
    // Back up: at each level the known share kept, the rest from the coarser level.
    let mut above: Option<Mat> = None;
    for (sums, weights) in levels.into_iter().rev() {
        let mut out = Mat::new(sums.w, sums.h, c);
        for i in 0..sums.w * sums.h {
            let weight = weights[i];
            let share = weight.min(1.0);
            let (x, y) = (i % sums.w, i / sums.w);
            for k in 0..c {
                let own = if weight > 1e-6 { sums.data[i * c + k] / weight } else { 0.0 };
                let coarse = match &above {
                    Some(up) => sample_up(up, x, y, sums.w, sums.h, k),
                    None => own,
                };
                out.data[i * c + k] = own * share + coarse * (1.0 - share);
            }
        }
        above = Some(out);
    }
    above.expect("a pyramid has a level")
}

/// The coarser level read at a finer level's pixel, bilinear between cell centres.
fn sample_up(up: &Mat, x: usize, y: usize, w: usize, h: usize, k: usize) -> f32 {
    let fx = ((x as f32 + 0.5) * up.w as f32 / w as f32 - 0.5).clamp(0.0, (up.w - 1) as f32);
    let fy = ((y as f32 + 0.5) * up.h as f32 / h as f32 - 0.5).clamp(0.0, (up.h - 1) as f32);
    bilinear(up, fx, fy, k)
}

fn bilinear(m: &Mat, x: f32, y: f32, k: usize) -> f32 {
    let x = x.clamp(0.0, (m.w - 1) as f32);
    let y = y.clamp(0.0, (m.h - 1) as f32);
    let (x0, y0) = (x.floor() as usize, y.floor() as usize);
    let (x1, y1) = ((x0 + 1).min(m.w - 1), (y0 + 1).min(m.h - 1));
    let (ax, ay) = (x - x0 as f32, y - y0 as f32);
    let at = |xx: usize, yy: usize| m.data[(yy * m.w + xx) * m.c + k];
    let top = at(x0, y0) + (at(x1, y0) - at(x0, y0)) * ax;
    let bottom = at(x0, y1) + (at(x1, y1) - at(x0, y1)) * ax;
    top + (bottom - top) * ay
}

/// One layer: its colours and depth (4 channels; hidden parts filled) and how much of it shows.
struct Layer {
    plate: Mat,
    alpha: Option<Mat>,
    /// The lower edge of its depth band (−∞ for the farthest).
    low: f32,
}

/// One particle: where it starts in its span (0..1), its depth (near 1), its size, its phase
/// and how many whole wraps of the span it travels in one loop.
#[derive(Clone, Copy, Debug)]
struct Particle {
    x: f32,
    y: f32,
    depth: f32,
    size: f32,
    phase: f32,
    wraps_x: f32,
    wraps_y: f32,
    turn: f32,
}

/// A small, fixed random stream (xorshift64*): the same seed, the same particles everywhere.
struct Stream(u64);

impl Stream {
    fn new(seed: u64, overlay: Overlay) -> Stream {
        Stream(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (overlay as u64 + 1).wrapping_mul(0xD1B5_4A32_D192_ED03) | 1)
    }

    /// 0..1
    fn next(&mut self) -> f32 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        (self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 40) as f32 / (1u64 << 24) as f32
    }
}

/// The particles of a film: positions in a span a little larger than the frame, so they come
/// in and go out past its edges; each travels whole wraps in a loop, so the loop has no seam.
fn particles(settings: &Settings) -> Vec<Particle> {
    let count = (settings.overlay.most() as f32 * settings.amount).round() as usize;
    let mut stream = Stream::new(settings.seed, settings.overlay);
    (0..count)
        .map(|_| {
            let (x, y, depth, size, phase, spin) = (stream.next(), stream.next(), stream.next(), stream.next(), stream.next(), stream.next());
            let near = (depth * 2.0).round(); // 0, 1 or 2: nearer ones travel further
            let (wraps_x, wraps_y) = match settings.overlay {
                Overlay::Snow => (0.0, 1.0 + near),
                Overlay::Rain => (1.0, 5.0 + 2.0 * near),
                Overlay::Petals => (1.0, 1.0 + near),
                Overlay::Embers => (0.0, -(1.0 + near)),
                Overlay::Dust | Overlay::None => (0.0, 0.0),
            };
            Particle { x, y, depth, size, phase, wraps_x, wraps_y, turn: if spin < 0.5 { -1.0 } else { 1.0 } }
        })
        .collect()
}

/// How far past the frame a particle may reach out of sight: its size, its streak and its sway,
/// in shares of the long side.
const REACH: f32 = 0.06;
/// The widest sway of a particle, in shares of the long side.
const SWAY: f32 = 0.02;

/// How far the particles' span reaches past the frame across and down, in pixels: far enough
/// that a particle wraps round only where it cannot be seen, however far it goes in a frame.
/// With m the margin, k the wraps in a loop of n frames and s the reach, a step is
/// k (side + 2m) / n, and m ≥ step + s gives m = (k side / n + s) / (1 − 2k / n).
fn margins(particles: &[Particle], w: f32, h: f32, frames: usize) -> (f32, f32) {
    let n = frames.max(1) as f32;
    // The sway (up to SWAY of the long side) can carry a particle back towards the frame.
    let reach = (REACH + SWAY) * w.max(h);
    let most = |pick: fn(&Particle) -> f32| particles.iter().map(|one| pick(one).abs()).fold(0.0, f32::max).min(n / 4.0);
    let margin = |k: f32, side: f32| (k * side / n + reach) / (1.0 - 2.0 * k / n);
    (margin(most(|one| one.wraps_x), w), margin(most(|one| one.wraps_y), h))
}


/// How far a flowing part moves in a second at full strength, and how far a swaying part goes
/// each way, in shares of the long side.
const FLOW: f32 = 0.03;
const SWAYING: f32 = 0.015;

/// The paint's motion at one frame: see Filming::paint_at.
struct PaintAt {
    flows: [(f32, f32); 2],
    sway: f32,
}

/// What a painted stroke does to the part under it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    /// Flows on along the stroke (Move::Paint).
    Flow,
    /// Sways back and forth along it (Move::Paint).
    Sway,
    /// Marks where the light or water is, and which way it goes (any move).
    Area,
    /// Marks the part that moves on its own (any move).
    Part,
    /// Marks the eyes that blink and look aside (any move).
    Eyes,
}

impl How {
    fn name(self) -> &'static str {
        match self {
            How::Flow => "flow",
            How::Sway => "sway",
            How::Area => "area",
            How::Part => "part",
            How::Eyes => "eyes",
        }
    }
}

/// A stroke painted on the picture: the part under it flows on along it, sways back and forth
/// along it, or carries the light. Its width is a share of the picture's long side, its points
/// shares of its width and height.
#[derive(Clone, Debug, PartialEq)]
pub struct Stroke {
    pub how: How,
    pub width: f32,
    pub points: Vec<(f32, f32)>,
}

pub const MOST_STROKES: usize = 64;
pub const MOST_POINTS: usize = 400;
pub const NO_PAINT: &str = "Paint where the picture moves first.";
const NO_HOW: &str = "A painted stroke flows, sways, or marks where the light is, the part that moves or the eyes.";
pub const NO_EYES: &str = "Paint over the eyes first.";
pub const NO_CLOSED: &str = "Make the closed eyes first.";
pub const NO_ASIDE: &str = "Make the eyes that look aside first.";
pub const NO_PART: &str = "Paint the part that moves first.";

/// The strokes a page sent, checked: [{how: flow, sway or area, width 1–30 (percent of the long side),
/// points: [[x, y], …] 2 to 400 of them, each 0 to 1}], at most 64.
pub fn strokes(value: Option<&Value>) -> Result<Vec<Stroke>, String> {
    let list = match value {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(list)) => list,
        Some(_) => return Err("The painted strokes are not readable.".into()),
    };
    if list.len() > MOST_STROKES {
        return Err("Paint at most 64 strokes.".into());
    }
    list.iter()
        .map(|one| {
            let one = one.as_object().ok_or("The painted strokes are not readable.")?;
            let how = match one.get("how").and_then(Value::as_str) {
                Some("flow") => How::Flow,
                Some("sway") => How::Sway,
                Some("area") => How::Area,
                Some("part") => How::Part,
                Some("eyes") => How::Eyes,
                _ => return Err(NO_HOW.to_string()),
            };
            let width = one.get("width").and_then(Value::as_f64).filter(|w| (1.0..=30.0).contains(w)).ok_or("A painted stroke is 1 to 30 wide.")?;
            let points = one.get("points").and_then(Value::as_array).ok_or("A painted stroke has 2 to 400 points inside the picture.")?;
            let inside = |value: &Value| value.as_f64().filter(|v| (0.0..=1.0).contains(v)).map(|v| v as f32);
            let points = points
                .iter()
                .map(|point| match point.as_array().map(Vec::as_slice) {
                    Some([x, y]) => Some((inside(x)?, inside(y)?)),
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()
                .filter(|points| (2..=MOST_POINTS).contains(&points.len()))
                .ok_or("A painted stroke has 2 to 400 points inside the picture.")?;
            Ok(Stroke { how, width: width as f32 / 100.0, points })
        })
        .collect()
}

/// As kept in a film's params.
pub fn strokes_wire(strokes: &[Stroke]) -> Value {
    Value::Array(
        strokes
            .iter()
            .map(|one| {
                let short = |v: f32| (f64::from(v) * 1e4).round() / 1e4;
                let points: Vec<Value> = one.points.iter().map(|(x, y)| json!([short(*x), short(*y)])).collect();
                json!({"how": one.how.name(), "width": (f64::from(one.width) * 1000.0).round() / 10.0, "points": points})
            })
            .collect(),
    )
}

/// Each pixel's motion from the strokes, as [flow x, flow y, sway x, sway y, area x, area y,
/// area]: for each kind, the strokes' directions where they reach, averaged by how near each
/// is, times how much the nearest covers the pixel: all of it within half the brush's radius,
/// none past its edge; and for the light's area how much it covers the pixel.
pub fn field(strokes: &[Stroke], w: usize, h: usize) -> Mat {
    let long = w.max(h) as f32;
    // Per kind: the weighed sum of directions, the largest weight.
    let mut sums = vec![[0.0f32; 6]; w * h];
    let mut most = vec![[0.0f32; 3]; w * h];
    for stroke in strokes {
        let kind = match stroke.how {
            How::Flow => 0,
            How::Sway => 1,
            How::Area => 2,
            How::Part | How::Eyes => continue,
        };
        let r = (stroke.width * long / 2.0).max(0.5);
        let points: Vec<(f32, f32)> = stroke.points.iter().map(|(x, y)| (x * w as f32, y * h as f32)).collect();
        for pair in points.windows(2) {
            let ((ax, ay), (bx, by)) = (pair[0], pair[1]);
            let (dx, dy) = (bx - ax, by - ay);
            let length = (dx * dx + dy * dy).sqrt();
            if length < 1e-4 {
                continue;
            }
            let (ux, uy) = (dx / length, dy / length);
            let x0 = (ax.min(bx) - r).floor().max(0.0) as usize;
            let x1 = ((ax.max(bx) + r).ceil().max(0.0) as usize).min(w);
            let y0 = (ay.min(by) - r).floor().max(0.0) as usize;
            let y1 = ((ay.max(by) + r).ceil().max(0.0) as usize).min(h);
            for y in y0..y1 {
                for x in x0..x1 {
                    let (px, py) = (x as f32 + 0.5 - ax, y as f32 + 0.5 - ay);
                    let along = (px * ux + py * uy).clamp(0.0, length);
                    let (ex, ey) = (px - along * ux, py - along * uy);
                    let d = (ex * ex + ey * ey).sqrt();
                    let t = ((r - d) / (0.5 * r)).clamp(0.0, 1.0);
                    let weight = t * t * (3.0 - 2.0 * t);
                    if weight <= 0.0 {
                        continue;
                    }
                    let at = y * w + x;
                    sums[at][kind * 2] += weight * ux;
                    sums[at][kind * 2 + 1] += weight * uy;
                    most[at][kind] = most[at][kind].max(weight);
                }
            }
        }
    }
    let mut out = Mat::new(w, h, FIELD);
    for (at, (sum, most)) in sums.iter().zip(&most).enumerate() {
        for kind in 0..3 {
            let (vx, vy) = (sum[kind * 2], sum[kind * 2 + 1]);
            let norm = (vx * vx + vy * vy).sqrt();
            if norm > 1e-6 {
                out.data[at * FIELD + kind * 2] = vx / norm * most[kind];
                out.data[at * FIELD + kind * 2 + 1] = vy / norm * most[kind];
            }
        }
        out.data[at * FIELD + 6] = most[2];
    }
    out
}

/// A picture with its painted part cut out: the picture with the part's place filled from
/// around it, and the part (colour and cover, 0..1, at the picture's size).
pub fn cut_out(picture: &Pixels, strokes: &[Stroke]) -> (Pixels, Mat) {
    let (w, h) = (picture.width as usize, picture.height as usize);
    let marked: Vec<Stroke> = strokes.iter().filter(|one| one.how == How::Part).map(|one| Stroke { how: How::Area, ..one.clone() }).collect();
    let cover = field(&marked, w, h);
    let mut values = Mat::new(w, h, 3);
    let mut known = vec![0.0f32; w * h];
    let mut part = Mat::new(w, h, 4);
    for i in 0..w * h {
        let m = cover.data[i * FIELD + 6];
        for k in 0..3 {
            let v = f32::from(picture.data[i * picture.channels + k]) / 255.0;
            values.data[i * 3 + k] = v;
            part.data[i * 4 + k] = v;
        }
        // The soft rim counts as the part too, as much as the back lost it: the part covers all
        // that was filled, so a still part shows the picture as it was.
        part.data[i * 4 + 3] = (3.0 * m).min(1.0);
        known[i] = (1.0 - 3.0 * m).max(0.0);
    }
    let back = fill(&values, &known);
    let data = back.data.iter().map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8).collect();
    (Pixels::new(w as u32, h as u32, 3, data), part)
}

/// An eyes' frame toned to the picture it was repainted from: on the soft rim of the painted
/// eyes, mostly skin round them, the frame's shift in colour from the picture is measured, spread
/// smoothly over the painted place and taken off. The repainted skin then meets the picture's with
/// no lighter or darker patch, and the lids' own lines, which change sharply, stay.
pub fn toned(frame: &Pixels, picture: &Pixels, strokes: &[Stroke]) -> Pixels {
    let (w, h) = (picture.width as usize, picture.height as usize);
    let marked: Vec<Stroke> = strokes.iter().filter(|one| one.how == How::Eyes).map(|one| Stroke { how: How::Area, ..one.clone() }).collect();
    if marked.is_empty() || (frame.width, frame.height) != (picture.width, picture.height) {
        return frame.clone();
    }
    let cover = field(&marked, w, h);
    let long = w.max(h) as f32;
    let reach = marked.iter().map(|one| one.width * long / 2.0).fold(0.0f32, f32::max).max(2.0);
    let (mut shift, mut weight) = (Mat::new(w, h, 3), Mat::new(w, h, 1));
    for i in 0..w * h {
        let m = cover.data[i * FIELD + 6];
        if m > 0.05 && m < 0.5 {
            weight.data[i] = 1.0;
            for k in 0..3 {
                shift.data[i * 3 + k] = f32::from(frame.data[i * frame.channels + k]) - f32::from(picture.data[i * picture.channels + k]);
            }
        }
    }
    let (shift, weight) = (cv::gaussian(&shift, f64::from(reach)), cv::gaussian(&weight, f64::from(reach)));
    let mut out = frame.clone();
    for i in 0..w * h {
        if cover.data[i * FIELD + 6] <= 0.0 || weight.data[i] < 1e-3 {
            continue;
        }
        for k in 0..3 {
            let value = f32::from(frame.data[i * frame.channels + k]) - shift.data[i * 3 + k] / weight.data[i];
            out.data[i * frame.channels + k] = value.round().clamp(0.0, 255.0) as u8;
        }
    }
    out
}

/// The part that moves on its own, at the film's size: colour and cover, where it turns from and
/// its depth to the focus.
struct Cut {
    sprite: Mat,
    pivot: (f32, f32),
    relative: f32,
}

/// The eyes' other frames at the film's size, each colour and cover (where the eyes were
/// painted), and their depth to the focus.
struct Eyes {
    closed: Option<Mat>,
    aside: Option<Mat>,
    relative: f32,
}

/// A blink, in seconds: the lids close fast, stay shut a moment and open a little slower.
const CLOSING: f32 = 0.08;
const SHUT: f32 = 0.05;
const OPENING: f32 = 0.12;
/// About how often the eyes blink, in seconds (a whole number of times per loop).
const BLINKS_EVERY: f32 = 3.0;
/// How long the eyes look aside, at most, in seconds, and how fast they turn there and back.
const ASIDE: f32 = 1.2;
const GLANCE: f32 = 0.04;

/// The part's motion at one frame: turned by `angle` and scaled by `scale` round the pivot, then
/// moved by (dx, dy).
#[derive(Clone, Copy, Debug, PartialEq)]
struct PartAt {
    angle: f32,
    scale: f32,
    dx: f32,
    dy: f32,
}

/// The channels of a stroke field: see field().
pub const FIELD: usize = 7;

/// How far a part sways at full strength (radians, about 12°), how much it grows when it
/// pulses, how far it shakes (a share of the long side).
const SWING: f32 = 0.21;
const PULSE: f32 = 0.08;
const SHAKE: f32 = 0.006;

/// How far ripples bend the picture at full strength, in shares of the long side.
const RIPPLE: f32 = 0.008;
/// Three waves: across and down the area's way (waves per long side), how many times each
/// goes by in a cycle, and how much it counts.
const WAVES: [(f32, f32, f32, f32); 3] = [(30.0, 4.0, 2.0, 1.0), (19.0, -7.0, 1.0, 0.7), (43.0, 11.0, 3.0, 0.4)];

/// The light made ready: where the rays come from and their tint, the way the shine sweeps and
/// how far the area reaches that way, and the glitter's sparkles.
struct Lit {
    origin: (f32, f32),
    tint: [f32; 3],
    along: (f32, f32),
    extent: (f32, f32),
    sparkles: Vec<Sparkle>,
}

#[derive(Clone, Copy, Debug)]
struct Sparkle {
    x: f32,
    y: f32,
    phase: f32,
    /// How many times it twinkles in the film: whole, so the loop has no seam.
    twinkles: f32,
    size: f32,
    /// Its depth to the focus, for the camera.
    relative: f32,
}

/// The light's time at one frame: `wave` goes round once a cycle (about 2 s), `slow` once in
/// about 6 s, `sweep` is where the shine's band is (None while it rests).
struct LightAt {
    wave: f32,
    slow: f32,
    sweep: Option<f32>,
}

/// What the light does at one place: where the picture is read from (moved by water), how much
/// light is added and in what colour, mixed with the picture's own by `share`.
struct Shining {
    offset: (f32, f32),
    add: f32,
    tint: [f32; 3],
    share: f32,
}

fn luma(c: &[f32]) -> f32 {
    0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]
}

/// The ripples' slope at (u, v) (long sides, along and across the area's way), along and across.
fn ripple(u: f32, v: f32, wave: f32) -> (f32, f32) {
    let tau = std::f32::consts::TAU;
    let (mut su, mut sv) = (0.0, 0.0);
    for (fu, fv, k, a) in WAVES {
        let c = a * (tau * (fu * u + fv * v) - k * wave).cos();
        let n = (fu * fu + fv * fv).sqrt();
        su += c * fu / n;
        sv += c * fv / n;
    }
    (su / 2.1, sv / 2.1)
}

/// The caustic network's brightness at (u, v) (long sides), 0..1: a tileable pattern of sines
/// fed back into themselves (after David Hoskins), each turn at a whole multiple of `slow`.
fn caustic(u: f32, v: f32, slow: f32) -> f32 {
    let tau = std::f32::consts::TAU;
    let (px, py) = ((u * 5.0).rem_euclid(1.0) * tau - 250.0, (v * 5.0).rem_euclid(1.0) * tau - 250.0);
    let (mut ix, mut iy, mut c) = (px, py, 1.0f32);
    let inten = 0.005;
    for k in [-2.0f32, -1.0, 1.0, 2.0, 1.0] {
        let t = 23.0 + slow * k;
        let (nx, ny) = (px + (t - ix).cos() + (t + iy).sin(), py + (t - iy).sin() + (t + ix).cos());
        ix = nx;
        iy = ny;
        let (a, b) = (px / ((ix + t).sin() / inten), py / ((iy + t).cos() / inten));
        c += 1.0 / (a * a + b * b).sqrt().max(1e-6);
    }
    c /= 5.0;
    (1.17 - c.powf(1.4)).abs().powi(8).min(1.0)
}

/// A still made ready to be filmed at one size.
pub struct Filming {
    settings: Settings,
    w: usize,
    h: usize,
    layers: Vec<Layer>,
    overscan: f32,
    particles: Vec<Particle>,
    margins: (f32, f32),
    /// The painted parts' motion: per pixel, where it flows and where it sways (each a direction
    /// times how much the pixel moves, 0 to 1), as [flow x, flow y, sway x, sway y].
    painted: Option<Mat>,
    /// The light, when there is one (needs `painted` for its area).
    lit: Option<Lit>,
    /// The depth read per pixel (by-depth moves): where a sparkle sits.
    depth: Option<Vec<f32>>,
    /// The part that moves on its own (see cut_out and with_part).
    cut: Option<Cut>,
    /// The eyes' other frames (see with_eyes).
    eyes: Option<Eyes>,
}

/// The lower edges of the depth bands, evenly spaced, the first open below: a band no pixel
/// falls in is left out (its layer would show nothing).
fn bands(depth: &[f32]) -> Vec<f32> {
    let mut used = [false; LAYERS];
    for d in depth {
        used[((d * LAYERS as f32) as usize).min(LAYERS - 1)] = true;
    }
    let mut edges = vec![f32::NEG_INFINITY];
    for (k, used) in used.iter().enumerate().skip(1) {
        if *used {
            edges.push(k as f32 / LAYERS as f32);
        }
    }
    edges
}

impl Filming {
    /// `picture` (RGB) and its depth map (any size, near bright; None for a plain move) made
    /// ready at `size`.
    pub fn new(picture: &Pixels, depth: Option<&Mat>, settings: Settings, size: (u32, u32)) -> Result<Filming, String> {
        if settings.moving.by_depth() && depth.is_none() {
            return Err(NO_DEPTH.into());
        }
        let (w, h) = (size.0 as usize, size.1 as usize);
        let source = Mat { w: picture.width as usize, h: picture.height as usize, c: 3, data: picture.data.iter().map(|v| f32::from(*v) / 255.0).collect() };
        let rgb = if (source.w, source.h) == (w, h) { source } else { cv::resize_area(&source, w, h) };
        let amp = Filming::amplitude(settings, w, h);
        let overscan = 1.0 + 2.0 * amp.0.max(amp.1);
        let mut kept = None;
        let layers = match depth.filter(|_| settings.moving.by_depth()) {
            None => {
                let mut plate = Mat::new(w, h, 4);
                for i in 0..w * h {
                    plate.data[i * 4..i * 4 + 3].copy_from_slice(&rgb.data[i * 3..i * 3 + 3]);
                    plate.data[i * 4 + 3] = settings.focus + 1.0;
                }
                vec![Layer { plate, alpha: None, low: f32::NEG_INFINITY }]
            }
            Some(depth) => {
                let sized = cv::resize_linear(depth, w, h);
                let soft = cv::gaussian(&sized, (w.max(h) as f64 / 600.0).max(0.6));
                let edges = bands(&soft.data);
                kept = Some(soft.data.clone());
                let mut layers = Vec::new();
                for (j, low) in edges.iter().enumerate() {
                    let high = edges.get(j + 1).copied().unwrap_or(f32::INFINITY);
                    let mut values = Mat::new(w, h, 4);
                    let mut known = vec![0.0f32; w * h];
                    for i in 0..w * h {
                        values.data[i * 4..i * 4 + 3].copy_from_slice(&rgb.data[i * 3..i * 3 + 3]);
                        values.data[i * 4 + 3] = soft.data[i];
                        // Kept: this band and all behind it; what is nearer is filled from them.
                        known[i] = (((high - soft.data[i]) / EDGE) + 0.5).clamp(0.0, 1.0);
                    }
                    let mut plate = if j + 1 < edges.len() { fill(&values, &known) } else { values };
                    for i in 0..w * h {
                        let d = plate.data[i * 4 + 3];
                        plate.data[i * 4 + 3] = d.clamp(if j == 0 { 0.0 } else { *low }, high.min(1.0));
                    }
                    let alpha = (j > 0).then(|| Mat { w, h, c: 1, data: soft.data.iter().map(|d| (((d - low) / EDGE) + 0.5).clamp(0.0, 1.0)).collect() });
                    layers.push(Layer { plate, alpha, low: *low });
                }
                layers
            }
        };
        let particles = particles(&settings);
        let margins = margins(&particles, w as f32, h as f32, settings.frames());
        Ok(Filming { settings, w, h, layers, overscan, particles, margins, painted: None, lit: None, depth: kept, cut: None, eyes: None })
    }

    /// The largest shift across and down, in shares of the width and the height.
    fn amplitude(settings: Settings, w: usize, h: usize) -> (f32, f32) {
        let reach = if settings.moving.by_depth() { settings.focus.max(1.0 - settings.focus) } else { 1.0 };
        let across = match settings.moving {
            Move::Orbit | Move::Sway => 0.04 * settings.strength * reach,
            Move::Pan => 0.05 * settings.strength,
            Move::Push | Move::Zoom | Move::Paint => 0.0,
        };
        let down = if settings.moving == Move::Orbit { across * 0.4 * w as f32 / h as f32 } else { 0.0 };
        (across, down)
    }

    pub fn count(&self) -> usize {
        self.settings.frames()
    }

    /// The camera at frame `i`: (across, down, in), each −1..1 (in 0..1).
    fn camera(&self, i: usize) -> (f32, f32, f32) {
        let phase = std::f32::consts::TAU * i as f32 / self.count().max(1) as f32;
        match self.settings.moving {
            Move::Orbit => (phase.sin(), phase.cos(), 0.0),
            Move::Sway | Move::Pan => (phase.sin(), 0.0, 0.0),
            Move::Push | Move::Zoom => (0.0, 0.0, (1.0 - phase.cos()) / 2.0),
            Move::Paint => (0.0, 0.0, 0.0),
        }
    }

    /// Where a point of the picture at `relative` depth (to the focus) lands: (scale, dx, dy).
    fn placed(&self, camera: (f32, f32, f32), relative: f32) -> (f32, f32, f32) {
        let s = self.settings.strength;
        let (w, h) = (self.w as f32, self.h as f32);
        let amp = Filming::amplitude(self.settings, self.w, self.h);
        let push = match self.settings.moving {
            Move::Push => 0.12 * s * camera.2 * (relative + 1.0),
            Move::Zoom => 0.15 * s * camera.2,
            _ => 0.0,
        };
        // The farthest depth from the focus moves by the whole amplitude.
        let reach = self.settings.focus.max(1.0 - self.settings.focus).max(1e-3);
        let share = if self.settings.moving.by_depth() { relative / reach } else { 1.0 };
        (self.overscan * (1.0 + push), camera.0 * amp.0 * w * share, camera.1 * amp.1 * h * share)
    }

    /// Where a particle is in frame `i`, in pixels: in its span, which reaches the margins past the
    /// frame so a particle comes in and wraps round out of sight, then moved by the camera by
    /// its own depth, as the picture is.
    fn position(&self, one: &Particle, i: usize) -> (f32, f32) {
        let (w, h) = (self.w as f32, self.h as f32);
        let long = w.max(h);
        let t = i as f32 / self.count().max(1) as f32;
        let tau = std::f32::consts::TAU;
        let (mx, my) = self.margins;
        let (span_w, span_h) = (w + 2.0 * mx, h + 2.0 * my);
        let (mut x, mut y) = ((one.x + one.wraps_x * t).rem_euclid(1.0) * span_w, (one.y + one.wraps_y * t).rem_euclid(1.0) * span_h);
        let sway = match self.settings.overlay {
            Overlay::Snow => 0.010,
            Overlay::Petals | Overlay::Dust => SWAY,
            Overlay::Embers => 0.008,
            _ => 0.0,
        } * long;
        x += sway * (tau * (t + one.phase)).sin();
        if self.settings.overlay == Overlay::Dust {
            y += sway * (tau * (t + one.phase * 1.7)).cos();
        }
        x -= mx;
        y -= my;
        let relative = if self.settings.moving.by_depth() { one.depth - self.settings.focus } else { 1.0 };
        let (scale, dx, dy) = self.placed(self.camera(i), relative);
        let (cx, cy) = (w / 2.0, h / 2.0);
        (cx + (x - cx) * scale + dx, cy + (y - cy) * scale + dy)
    }

    /// The particles of frame `i` drawn on a clear sheet: premultiplied colour and cover.
    fn sprinkled(&self, i: usize) -> Option<Mat> {
        if self.particles.is_empty() {
            return None;
        }
        let (w, h) = (self.w as f32, self.h as f32);
        let long = w.max(h);
        let t = i as f32 / self.count().max(1) as f32;
        let tau = std::f32::consts::TAU;
        let (span_w, span_h) = (w + 2.0 * self.margins.0, h + 2.0 * self.margins.1);
        let mut sheet = Mat::new(self.w, self.h, 4);
        for one in &self.particles {
            let (x, y) = self.position(one, i);
            let grow = 0.5 + one.depth;
            let (colour, alpha, shape) = match self.settings.overlay {
                Overlay::Snow => ([0.97, 0.98, 1.0], 0.75 + 0.25 * one.depth, Shape::Disc((0.0015 + 0.0025 * one.size) * long * grow)),
                Overlay::Rain => {
                    let length = 0.03 * long * grow;
                    let (vx, vy) = (one.wraps_x * span_w, one.wraps_y * span_h);
                    let norm = (vx * vx + vy * vy).sqrt().max(1e-3);
                    ([0.80, 0.85, 0.95], 0.45 + 0.2 * one.depth, Shape::Streak(vx / norm * length, vy / norm * length, 0.0012 * long))
                }
                Overlay::Petals => ([1.0, 0.72, 0.80], 0.9, Shape::Leaf(0.006 * long * grow, 0.003 * long * grow, tau * (one.turn * t + one.phase))),
                Overlay::Embers => ([1.0, 0.55, 0.15], 0.7 + 0.3 * (tau * (2.0 * t + one.phase)).sin(), Shape::Glow((0.003 + 0.003 * one.size) * long * grow)),
                Overlay::Dust => ([1.0, 0.95, 0.85], 0.55 + 0.3 * (tau * (t + one.phase)).sin(), Shape::Disc((0.0015 + 0.0015 * one.size) * long)),
                Overlay::None => continue,
            };
            draw(&mut sheet, x, y, colour, alpha.clamp(0.0, 1.0), shape);
        }
        Some(sheet)
    }

    /// The painted strokes made ready: the film's parts under them flow or sway (Move::Paint),
    /// and the light is where the area strokes are (the whole picture when there are none).
    pub fn painted(mut self, strokes: &[Stroke]) -> Filming {
        let paint = self.settings.moving == Move::Paint;
        let light = self.settings.light != Light::None;
        if !paint && !light {
            return self;
        }
        let kept: Vec<Stroke> = strokes.iter().filter(|one| match one.how {
            How::Area => light,
            How::Part | How::Eyes => false,
            How::Flow | How::Sway => paint,
        }).cloned().collect();
        let mut field = field(&kept, self.w, self.h);
        if light {
            let whole = !kept.iter().any(|one| one.how == How::Area);
            if whole {
                for at in 0..self.w * self.h {
                    field.data[at * FIELD + 4] = 1.0;
                    field.data[at * FIELD + 6] = 1.0;
                }
            }
            self.lit = Some(self.lighting(&field, whole));
        }
        self.painted = Some(field);
        self
    }

    /// The light made ready over `field`'s area.
    fn lighting(&self, field: &Mat, whole: bool) -> Lit {
        let (w, h) = (self.w, self.h);
        let long = w.max(h) as f32;
        let rgb = &self.layers[self.layers.len() - 1].plate;
        // The area's way, on the whole; a whole picture's shine goes a little downhill.
        let (mut ax, mut ay) = (0.0f32, 0.0f32);
        for at in 0..w * h {
            ax += field.data[at * FIELD + 4];
            ay += field.data[at * FIELD + 5];
        }
        let norm = (ax * ax + ay * ay).sqrt();
        let along = if whole { (0.94, 0.34) } else if norm > 1e-3 { (ax / norm, ay / norm) } else { (1.0, 0.0) };
        let mut extent = (f32::INFINITY, f32::NEG_INFINITY);
        for y in 0..h {
            for x in 0..w {
                if field.data[(y * w + x) * FIELD + 6] > 0.05 {
                    let s = (x as f32 + 0.5) * along.0 + (y as f32 + 0.5) * along.1;
                    extent = (extent.0.min(s), extent.1.max(s));
                }
            }
        }
        if extent.0 > extent.1 {
            extent = (0.0, 1.0);
        }
        // The rays' origin: the brightest block of the area.
        let step = ((long / 200.0) as usize).max(1);
        let (mut best, mut origin, mut tint) = (-1.0f32, (w as f32 / 2.0, h as f32 / 2.0), [1.0f32; 3]);
        for by in (0..h).step_by(step) {
            for bx in (0..w).step_by(step) {
                let (mut lum, mut cover, mut colour, mut n) = (0.0, 0.0, [0.0f32; 3], 0.0);
                for y in by..(by + step).min(h) {
                    for x in bx..(bx + step).min(w) {
                        let at = y * w + x;
                        let c = &rgb.data[at * 4..at * 4 + 3];
                        lum += luma(c);
                        cover += field.data[at * FIELD + 6];
                        for k in 0..3 {
                            colour[k] += c[k];
                        }
                        n += 1.0;
                    }
                }
                let score = lum / n * cover / n;
                if score > best {
                    best = score;
                    origin = ((bx as f32 + (step as f32).min((w - bx) as f32) / 2.0), (by as f32 + (step as f32).min((h - by) as f32) / 2.0));
                    let top = colour.iter().fold(1e-3f32, |a, b| a.max(*b));
                    tint = colour.map(|c| 0.5 + 0.5 * c / top);
                }
            }
        }
        let sparkles = if self.settings.light == Light::Glitter { self.sparkles(field, rgb) } else { Vec::new() };
        Lit { origin, tint, along, extent, sparkles }
    }

    /// The glitter's sparkles: on the area's bright places, the brighter the likelier.
    fn sparkles(&self, field: &Mat, rgb: &Mat) -> Vec<Sparkle> {
        let (w, h) = (self.w, self.h);
        let grid = ((w.max(h) as f32 / 400.0) as usize).max(1);
        // Bright is as bright as the area's brightest goes.
        let mut top = 0.0f32;
        for at in 0..w * h {
            if field.data[at * FIELD + 6] > 0.05 {
                top = top.max(luma(&rgb.data[at * 4..at * 4 + 3]));
            }
        }
        let mut places = Vec::new();
        let mut total = 0.0f32;
        for y in (0..h).step_by(grid) {
            for x in (0..w).step_by(grid) {
                let at = y * w + x;
                // Only what is bright: the brighter, the likelier.
                let weight = field.data[at * FIELD + 6] * (luma(&rgb.data[at * 4..at * 4 + 3]) - 0.6 * top).max(0.0).powi(2);
                if weight > 1e-4 {
                    total += weight;
                    places.push((x, y, total));
                }
            }
        }
        if places.is_empty() {
            return Vec::new();
        }
        let cycles = (self.settings.seconds as f32 / 2.0).round().max(1.0);
        let mut stream = Stream(self.settings.seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ 0xA076_1D64_78BD_642F | 1);
        let count = (30.0 + 220.0 * self.settings.glow).round() as usize;
        (0..count)
            .map(|_| {
                let pick = stream.next() * total;
                let (x, y, _) = places[places.partition_point(|place| place.2 < pick).min(places.len() - 1)];
                let (x, y) = (x as f32 + stream.next() * grid as f32, y as f32 + stream.next() * grid as f32);
                let relative = match &self.depth {
                    Some(depth) if self.settings.moving.by_depth() => depth[(y as usize).min(h - 1) * w + (x as usize).min(w - 1)] - self.settings.focus,
                    _ => 1.0,
                };
                Sparkle { x, y, phase: stream.next(), twinkles: cycles * (1.0 + (stream.next() * 3.0).floor().min(2.0)), size: stream.next(), relative }
            })
            .collect()
    }

    /// The part cut out by cut_out() made ready to move (when the settings have a part's move):
    /// at the film's size, swaying from `held` (shares of the width and height: where its first
    /// stroke starts; its middle when None) and turning or growing round its middle.
    pub fn with_part(mut self, part: &Mat, held: Option<(f32, f32)>) -> Filming {
        if self.settings.part == Part::None {
            return self;
        }
        let (w, h) = (self.w, self.h);
        let sprite = if (part.w, part.h) == (w, h) { part.clone() } else { cv::resize_area(part, w, h) };
        let (mut sx, mut sy, mut total) = (0.0f32, 0.0f32, 0.0f32);
        for y in 0..h {
            for x in 0..w {
                let a = sprite.data[(y * w + x) * 4 + 3];
                sx += a * (x as f32 + 0.5);
                sy += a * (y as f32 + 0.5);
                total += a;
            }
        }
        if total <= 1e-3 {
            return self;
        }
        let centre = (sx / total, sy / total);
        let pivot = match held {
            Some((x, y)) if self.settings.part == Part::Sway => (x * w as f32, y * h as f32),
            _ => centre,
        };
        let relative = match &self.depth {
            Some(depth) if self.settings.moving.by_depth() => depth[(centre.1 as usize).min(h - 1) * w + (centre.0 as usize).min(w - 1)] - self.settings.focus,
            _ => 1.0,
        };
        self.cut = Some(Cut { sprite, pivot, relative });
        self
    }

    /// The eyes' other frames made ready: `closed` and `aside` are the source picture with the
    /// eyes repainted (closed, looking aside), shown where the eye strokes are, as the settings
    /// ask (blink, glance).
    pub fn with_eyes(mut self, strokes: &[Stroke], closed: Option<&Pixels>, aside: Option<&Pixels>) -> Filming {
        let marked: Vec<Stroke> = strokes.iter().filter(|one| one.how == How::Eyes).map(|one| Stroke { how: How::Area, ..one.clone() }).collect();
        let (closed, aside) = (closed.filter(|_| self.settings.blink), aside.filter(|_| self.settings.glance));
        if marked.is_empty() || (closed.is_none() && aside.is_none()) {
            return self;
        }
        let (w, h) = (self.w, self.h);
        let cover = field(&marked, w, h);
        let (mut sx, mut sy, mut total) = (0.0f32, 0.0f32, 0.0f32);
        let mut alpha = vec![0.0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let a = (2.0 * cover.data[(y * w + x) * FIELD + 6]).min(1.0);
                alpha[y * w + x] = a;
                sx += a * (x as f32 + 0.5);
                sy += a * (y as f32 + 0.5);
                total += a;
            }
        }
        if total <= 1e-3 {
            return self;
        }
        let sprite = |picture: &Pixels| {
            let mut colour = Mat::new(picture.width as usize, picture.height as usize, 3);
            for (i, value) in colour.data.iter_mut().enumerate() {
                *value = f32::from(picture.data[(i / 3) * picture.channels + i % 3]) / 255.0;
            }
            let colour = if (colour.w, colour.h) == (w, h) { colour } else { cv::resize_area(&colour, w, h) };
            let mut out = Mat::new(w, h, 4);
            for i in 0..w * h {
                out.data[i * 4..i * 4 + 3].copy_from_slice(&colour.data[i * 3..i * 3 + 3]);
                out.data[i * 4 + 3] = alpha[i];
            }
            out
        };
        let centre = (sx / total, sy / total);
        let relative = match &self.depth {
            Some(depth) if self.settings.moving.by_depth() => depth[(centre.1 as usize).min(h - 1) * w + (centre.0 as usize).min(w - 1)] - self.settings.focus,
            _ => 1.0,
        };
        self.eyes = Some(Eyes { closed: closed.map(sprite), aside: aside.map(sprite), relative });
        self
    }

    /// How shut the eyes are at frame `i` (0 open, 1 closed) and how far they look aside (0 or
    /// 1, with a quick turn): a whole number of blinks a loop, and one look aside in its second
    /// half, so the loop has no seam.
    fn eyes_at(&self, i: usize) -> (f32, f32) {
        let s = &self.settings;
        let count = self.count();
        let seconds = s.seconds as f32;
        let t = (i % count) as f32 / count as f32 * seconds;
        let blinks = (seconds / BLINKS_EVERY).round().max(1.0);
        let every = seconds / blinks;
        let phase = (t - 0.35 * every).rem_euclid(every);
        let ease = |x: f32| x * x * (3.0 - 2.0 * x);
        let shut = if phase < CLOSING {
            ease(phase / CLOSING)
        } else if phase < CLOSING + SHUT {
            1.0
        } else if phase < CLOSING + SHUT + OPENING {
            ease(1.0 - (phase - CLOSING - SHUT) / OPENING)
        } else {
            0.0
        };
        let (start, long) = (0.6 * seconds, ASIDE.min(0.25 * seconds));
        let aside = ((t - start) / GLANCE).clamp(0.0, 1.0).min(((start + long - t) / GLANCE).clamp(0.0, 1.0));
        (shut, aside)
    }

    /// The part's motion at frame `i`: a whole number of swings, pulses, shakes and turns in the
    /// film, so the loop has no seam.
    fn part_at(&self, i: usize) -> PartAt {
        let s = &self.settings;
        let tau = std::f32::consts::TAU;
        let count = self.count().max(1);
        let t = (i % count) as f32 / count as f32;
        let cycles = (s.seconds as f32 / 2.0).round().max(1.0);
        let long = self.w.max(self.h) as f32;
        let still = PartAt { angle: 0.0, scale: 1.0, dx: 0.0, dy: 0.0 };
        match s.part {
            Part::None => still,
            Part::Sway => PartAt { angle: SWING * s.swing * (tau * cycles * t).sin(), ..still },
            Part::Pulse => PartAt { scale: 1.0 + PULSE * s.swing * (0.5 - 0.5 * (tau * cycles * t).cos()), ..still },
            Part::Shake => PartAt { dx: SHAKE * s.swing * long * (tau * 6.0 * cycles * t).sin(), dy: SHAKE * s.swing * long * (tau * 9.0 * cycles * t + 1.0).sin(), ..still },
            Part::Spin => PartAt { angle: tau * t * cycles * (2.0 * s.swing).round().max(1.0), ..still },
        }
    }

    /// The light's time at frame `i`.
    fn light_at(&self, i: usize) -> LightAt {
        let s = &self.settings;
        let tau = std::f32::consts::TAU;
        // The frame after the last is the first, exactly.
        let count = self.count().max(1);
        let t = (i % count) as f32 / count as f32;
        let cycles = (s.seconds as f32 / 2.0).round().max(1.0);
        let phase = (t * cycles).fract();
        LightAt { wave: tau * cycles * t, slow: tau * (s.seconds as f32 / 6.0).round().max(1.0) * t, sweep: (phase < 0.4).then(|| -0.15 + 1.3 * phase / 0.4) }
    }

    /// What the light does where the picture is read at `q` (film pixels).
    fn shining(&self, lit: &Lit, at: &LightAt, q: (f32, f32)) -> Option<Shining> {
        let field = self.painted.as_ref()?;
        let (w, h) = (self.w, self.h);
        let long = w.max(h) as f32;
        let index = ((q.1 + 0.5).floor().clamp(0.0, h as f32 - 1.0) as usize * w + (q.0 + 0.5).floor().clamp(0.0, w as f32 - 1.0) as usize) * FIELD;
        let cover = field.data[index + 6];
        if cover <= 0.0 {
            return None;
        }
        let glow = self.settings.glow;
        let (dx, dy) = (field.data[index + 4], field.data[index + 5]);
        let norm = (dx * dx + dy * dy).sqrt();
        let (ux, uy) = if norm > 1e-4 { (dx / norm, dy / norm) } else { (1.0, 0.0) };
        let (px, py) = (q.0 + 0.5, q.1 + 0.5);
        let (u, v) = ((px * ux + py * uy) / long, (-px * uy + py * ux) / long);
        let bend = |slope: (f32, f32), amount: f32| {
            let reach = RIPPLE * glow * long * cover * amount;
            ((slope.0 * ux - slope.1 * uy) * reach, (slope.0 * uy + slope.1 * ux) * reach)
        };
        Some(match self.settings.light {
            Light::Ripples => {
                let slope = ripple(u, v, at.wave);
                Shining { offset: bend(slope, 1.0), add: 0.12 * glow * cover * slope.0.max(0.0), tint: [1.0; 3], share: 0.0 }
            }
            Light::Caustics => {
                let slope = ripple(u, v, at.wave);
                Shining { offset: bend(slope, 0.35), add: 1.4 * glow * cover * caustic(u, v, at.slow), tint: [1.0; 3], share: 0.4 }
            }
            Light::Rays => {
                let (rx, ry) = (px - lit.origin.0, py - lit.origin.1);
                let (r, angle) = ((rx * rx + ry * ry).sqrt() / long, ry.atan2(rx));
                let mut s = 0.0;
                for (k, turns, start, weight) in [(7.0f32, 1.0f32, 0.3f32, 0.5f32), (13.0, -1.0, 1.7, 0.3), (23.0, 2.0, 4.1, 0.2)] {
                    s += weight * (0.5 + 0.5 * (k * angle + start + turns * at.slow).sin());
                }
                Shining { offset: (0.0, 0.0), add: 0.7 * glow * cover * s.powi(3) * (-r / 0.6).exp(), tint: lit.tint, share: 0.0 }
            }
            Light::Shine => {
                let add = match at.sweep {
                    None => 0.0,
                    Some(band) => {
                        let s = (px * lit.along.0 + py * lit.along.1 - lit.extent.0) / (lit.extent.1 - lit.extent.0).max(1.0);
                        0.9 * glow * cover * (-((s - band) / 0.07).powi(2)).exp()
                    }
                };
                Shining { offset: (0.0, 0.0), add, tint: [1.0; 3], share: -1.0 }
            }
            Light::Glitter | Light::None => return None,
        })
    }

    /// The glitter of frame `i` drawn on a clear sheet.
    fn glittered(&self, i: usize, camera: (f32, f32, f32)) -> Option<Mat> {
        let lit = self.lit.as_ref().filter(|lit| !lit.sparkles.is_empty())?;
        let long = self.w.max(self.h) as f32;
        let count = self.count().max(1);
        let t = (i % count) as f32 / count as f32;
        let (cx, cy) = (self.w as f32 / 2.0, self.h as f32 / 2.0);
        let mut sheet = Mat::new(self.w, self.h, 4);
        for one in &lit.sparkles {
            let bright = (std::f32::consts::TAU * (one.twinkles * t + one.phase)).sin().max(0.0).powi(4) * self.settings.glow.sqrt();
            if bright < 0.02 {
                continue;
            }
            let (scale, dx, dy) = self.placed(camera, one.relative);
            let (x, y) = (cx + (one.x - cx) * scale + dx, cy + (one.y - cy) * scale + dy);
            let colour = [1.0, 0.97, 0.9];
            let arm = (0.008 + 0.014 * one.size) * long * bright;
            for (ax, ay) in [(arm, 0.0), (-arm, 0.0), (0.0, arm), (0.0, -arm)] {
                draw(&mut sheet, x, y, colour, bright, Shape::Streak(ax, ay, (0.0012 * long).max(1.0)));
            }
            draw(&mut sheet, x, y, colour, bright, Shape::Glow((0.002 + 0.002 * one.size) * long));
        }
        Some(sheet)
    }

    /// The paint's motion at frame `i`: two samples, each an offset and a weight, for every pixel
    /// to scale by its own field. A flowing part moves on along its stroke by `reach` over a
    /// cycle, seen twice half a cycle apart and blended, each sample weighed most at the middle
    /// of its run: at the start of a cycle the one sample that was faded out jumps back. A swaying
    /// part goes back and forth once a cycle. The film is a whole number of cycles of about 2 s.
    fn paint_at(&self, i: usize) -> Option<PaintAt> {
        self.painted.as_ref()?;
        if self.settings.moving != Move::Paint {
            return None;
        }
        let s = &self.settings;
        let long = self.w.max(self.h) as f32;
        let cycles = (s.seconds as f32 / 2.0).round().max(1.0);
        let phase = (i as f32 / self.count().max(1) as f32 * cycles).fract();
        let reach = FLOW * s.strength * long * s.seconds as f32 / cycles;
        let second = (phase + 0.5).fract();
        let weight = 1.0 - (2.0 * phase - 1.0).abs();
        Some(PaintAt {
            flows: [(reach * (phase - 0.5), weight), (reach * (second - 0.5), 1.0 - weight)],
            sway: SWAYING * s.strength * long * (std::f32::consts::TAU * phase).sin(),
        })
    }

    /// Frame `i` of the film.
    pub fn frame(&self, i: usize) -> Pixels {
        let paint = self.paint_at(i);
        let camera = self.camera(i);
        let sheet = self.sprinkled(i);
        let light_at = self.light_at(i);
        let lit = self.lit.as_ref().map(|lit| (lit, &light_at));
        let glitter = self.glittered(i, camera);
        // The moving part: where a screen point comes from in it, undoing the camera (by the
        // part's depth) and the part's own motion.
        let part = self.cut.as_ref().map(|cut| {
            let at = self.part_at(i);
            let (scale, dx, dy) = self.placed(camera, cut.relative);
            let (sin, cos) = (-at.angle).sin_cos();
            (cut, at, scale, dx, dy, sin, cos)
        });
        // The eyes' other frames: how much each shows now, and where, by their depth.
        let eyes = self.eyes.as_ref().map(|eyes| {
            let (shut, aside) = self.eyes_at(i);
            let (scale, dx, dy) = self.placed(camera, eyes.relative);
            (eyes, shut, aside, scale, dx, dy)
        });
        // Where the particles go among the layers: after all of them, or behind: after the last
        // layer not nearer than the focus.
        let after = if self.settings.behind {
            self.layers.iter().rposition(|layer| layer.low <= self.settings.focus).unwrap_or(0)
        } else {
            self.layers.len() - 1
        };
        let (w, h) = (self.w, self.h);
        let (cx, cy) = (w as f32 / 2.0, h as f32 / 2.0);
        let by_depth = self.settings.moving.by_depth();
        let focus = self.settings.focus;
        let mut out = vec![0.0f32; w * h * 3];
        cv::by_rows(&mut out, w * 3, |y, row| {
            for x in 0..w {
                let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
                let mut colour = [0.0f32; 3];
                for (j, layer) in self.layers.iter().enumerate() {
                    // Where in the layer this pixel comes from, by the layer's depth read here: a
                    // layer's depth is held inside its band, so one reading is near enough.
                    let relative = if by_depth { bilinear(&layer.plate, px - 0.5, py - 0.5, 3) - focus } else { 1.0 };
                    let (scale, dx, dy) = self.placed(camera, relative);
                    let q = ((px - cx - dx) / scale + cx - 0.5, (py - cy - dy) / scale + cy - 0.5);
                    let a = match &layer.alpha {
                        None => 1.0,
                        Some(alpha) => bilinear(alpha, q.0, q.1, 0),
                    };
                    if j == 0 || a > 0.0 {
                        // A painted part is read from back along its stroke (see paint_at).
                        let taps = match (&paint, &self.painted) {
                            (Some(paint), Some(field)) => {
                                let at = (y * w + x) * FIELD;
                                let (fx, fy, sx, sy) = (field.data[at], field.data[at + 1], field.data[at + 2], field.data[at + 3]);
                                let (ox, oy) = (sx * paint.sway, sy * paint.sway);
                                paint.flows.map(|(along, weight)| (ox + fx * along, oy + fy * along, weight))
                            }
                            _ => [(0.0, 0.0, 1.0), (0.0, 0.0, 0.0)],
                        };
                        let shine = lit.and_then(|(lit, at)| self.shining(lit, at, q));
                        let (rx, ry) = shine.as_ref().map_or((0.0, 0.0), |shine| shine.offset);
                        let mut new = [0.0f32; 3];
                        for (k, value) in new.iter_mut().enumerate() {
                            *value = taps.iter().filter(|tap| tap.2 > 0.0).map(|(ox, oy, weight)| weight * bilinear(&layer.plate, q.0 - ox - rx, q.1 - oy - ry, k)).sum::<f32>();
                        }
                        if let Some(shine) = shine.filter(|shine| shine.add > 0.0) {
                            // Light is added as a screen: what is bright already takes less of it.
                            // A shine (share −1) shows most on bright parts, as on a polished one.
                            let base = new;
                            let add = if shine.share < 0.0 { shine.add * (0.4 + 0.6 * luma(&base)) } else { shine.add };
                            for (k, value) in new.iter_mut().enumerate() {
                                let tint = shine.tint[k] * (1.0 - shine.share.max(0.0)) + base[k] * shine.share.max(0.0);
                                *value += add * tint * (1.0 - *value).max(0.0);
                            }
                        }
                        for (value, new) in colour.iter_mut().zip(new) {
                            *value = *value * (1.0 - a) + new * a;
                        }
                    }
                    if j == after {
                        if let Some(sheet) = &sheet {
                            let at = (y * w + x) * 4;
                            let cover = sheet.data[at + 3];
                            for (k, value) in colour.iter_mut().enumerate() {
                                *value = *value * (1.0 - cover) + sheet.data[at + k];
                            }
                        }
                    }
                }
                if let Some((cut, at, scale, dx, dy, sin, cos)) = &part {
                    let q = ((px - cx - dx) / scale + cx, (py - cy - dy) / scale + cy);
                    let (rx, ry) = ((q.0 - cut.pivot.0 - at.dx) / at.scale, (q.1 - cut.pivot.1 - at.dy) / at.scale);
                    let s = (cut.pivot.0 + rx * cos - ry * sin - 0.5, cut.pivot.1 + rx * sin + ry * cos - 0.5);
                    if s.0 > -1.0 && s.1 > -1.0 && s.0 < w as f32 && s.1 < h as f32 {
                        // Past the edge the part has no cover.
                        let edge = (s.0 + 1.0).min(w as f32 - s.0).min(s.1 + 1.0).min(h as f32 - s.1).min(1.0);
                        let a = bilinear(&cut.sprite, s.0, s.1, 3) * edge;
                        if a > 0.0 {
                            for (k, value) in colour.iter_mut().enumerate() {
                                *value = *value * (1.0 - a) + bilinear(&cut.sprite, s.0, s.1, k) * a;
                            }
                        }
                    }
                }
                if let Some((eyes, shut, aside, scale, dx, dy)) = &eyes {
                    let q = ((px - cx - dx) / scale + cx - 0.5, (py - cy - dy) / scale + cy - 0.5);
                    for (frame, weight) in [(&eyes.aside, *aside), (&eyes.closed, *shut)] {
                        if let Some(frame) = frame.as_ref().filter(|_| weight > 0.0) {
                            let a = bilinear(frame, q.0, q.1, 3) * weight;
                            if a > 0.0 {
                                for (k, value) in colour.iter_mut().enumerate() {
                                    *value = *value * (1.0 - a) + bilinear(frame, q.0, q.1, k) * a;
                                }
                            }
                        }
                    }
                }
                if let Some(glitter) = &glitter {
                    let at = (y * w + x) * 4;
                    let cover = glitter.data[at + 3];
                    for (k, value) in colour.iter_mut().enumerate() {
                        *value = *value * (1.0 - cover) + glitter.data[at + k];
                    }
                }
                row[x * 3..x * 3 + 3].copy_from_slice(&colour);
            }
        });
        Pixels::new(w as u32, h as u32, 3, out.iter().map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8).collect())
    }
}

/// How a particle is drawn, in pixels.
#[derive(Clone, Copy, Debug)]
enum Shape {
    /// A soft round flake or mote of this radius.
    Disc(f32),
    /// A short line along (dx, dy), this wide: a raindrop as the shutter sees it.
    Streak(f32, f32, f32),
    /// An ellipse of these half-axes turned by this angle: a petal.
    Leaf(f32, f32, f32),
    /// A bright point with a halo around it: an ember.
    Glow(f32),
}

/// A particle laid over the sheet (premultiplied "over"). One smaller than a pixel is drawn a
/// pixel wide and fainter by its lost area, so a small preview weighs as its Keep.
fn draw(sheet: &mut Mat, x: f32, y: f32, colour: [f32; 3], alpha: f32, shape: Shape) {
    let small = |r: f32| (r / 0.6).clamp(0.0, 1.0);
    let alpha = alpha * match shape {
        Shape::Disc(r) | Shape::Glow(r) => small(r).powi(2),
        Shape::Streak(_, _, width) => width.min(1.0),
        Shape::Leaf(a, b, _) => small(a) * small(b),
    };
    let reach = match shape {
        Shape::Disc(r) => r.max(0.6) + 1.0,
        Shape::Streak(dx, dy, width) => dx.abs().max(dy.abs()) + width + 1.0,
        Shape::Leaf(a, b, _) => a.max(b).max(0.6) + 1.0,
        Shape::Glow(r) => 3.0 * r.max(0.6) + 1.0,
    };
    let (x0, x1) = ((x - reach).floor().max(0.0) as i64, (x + reach).ceil().min(sheet.w as f32 - 1.0) as i64);
    let (y0, y1) = ((y - reach).floor().max(0.0) as i64, (y + reach).ceil().min(sheet.h as f32 - 1.0) as i64);
    for py in y0..=y1 {
        for px in x0..=x1 {
            let (u, v) = (px as f32 + 0.5 - x, py as f32 + 0.5 - y);
            let cover = match shape {
                Shape::Disc(r) => {
                    // A soft edge centred on the radius: its weight goes with its area at any size.
                    let r = r.max(0.6);
                    let soft = (0.6 * r).max(1.0);
                    let d = (u * u + v * v).sqrt();
                    ((r + soft / 2.0 - d) / soft).clamp(0.0, 1.0)
                }
                Shape::Streak(dx, dy, width) => {
                    // The distance to the segment from (x, y) back along (dx, dy).
                    let length = dx * dx + dy * dy;
                    let along = if length > 0.0 { (-(u * dx + v * dy) / length).clamp(0.0, 1.0) } else { 0.0 };
                    let (ex, ey) = (u + along * dx, v + along * dy);
                    let d = (ex * ex + ey * ey).sqrt();
                    (width.max(1.0) / 2.0 + 0.5 - d).clamp(0.0, 1.0) * (1.0 - along * 0.6)
                }
                Shape::Leaf(a, b, angle) => {
                    let (sin, cos) = angle.sin_cos();
                    let (s, t) = (u * cos + v * sin, -u * sin + v * cos);
                    let d = ((s / a.max(0.6)).powi(2) + (t / b.max(0.6)).powi(2)).sqrt();
                    ((1.0 - d) * a.max(0.6) + 0.5).clamp(0.0, 1.0)
                }
                Shape::Glow(r) => {
                    let r = r.max(0.6);
                    let d = (u * u + v * v).sqrt() / r;
                    ((-d * d * 1.5).exp() + 0.35 * (-d * 0.8).exp() * (d < 3.0) as u8 as f32).min(1.0)
                }
            } * alpha;
            if cover <= 0.0 {
                continue;
            }
            let at = (py as usize * sheet.w + px as usize) * 4;
            for k in 0..3 {
                sheet.data[at + k] = sheet.data[at + k] * (1.0 - cover) + colour[k] * cover;
            }
            sheet.data[at + 3] += cover * (1.0 - sheet.data[at + 3]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A picture: a far grey-blue field with a near red square in the middle; its depth map.
    fn scene(w: u32, h: u32) -> (Pixels, Mat) {
        let mut data = vec![0u8; (w * h * 3) as usize];
        let mut depth = Mat::new(w as usize, h as usize, 1);
        for y in 0..h as usize {
            for x in 0..w as usize {
                let inside = (w as usize / 3..2 * w as usize / 3).contains(&x) && (h as usize / 3..2 * h as usize / 3).contains(&y);
                let at = (y * w as usize + x) * 3;
                let shade = (x * 160 / w as usize) as u8;
                data[at..at + 3].copy_from_slice(&if inside { [220, 30, 30] } else { [40 + shade / 2, 90, 140 + shade / 3] });
                depth.data[y * w as usize + x] = if inside { 0.9 } else { 0.1 };
            }
        }
        (Pixels::new(w, h, 3, data), depth)
    }

    fn settings(moving: &str, strength: f64, focus: f64) -> Settings {
        clean(Some(&json!({"move": moving, "strength": strength, "focus": focus, "seconds": 2, "fps": 24}))).unwrap()
    }

    fn red_centre(frame: &Pixels) -> (f32, f32) {
        let (mut sx, mut sy, mut n) = (0.0, 0.0, 0.0);
        for y in 0..frame.height as usize {
            for x in 0..frame.width as usize {
                let p = &frame.data[(y * frame.width as usize + x) * 3..][..3];
                if p[0] > 160 && p[1] < 80 {
                    sx += x as f32;
                    sy += y as f32;
                    n += 1.0;
                }
            }
        }
        (sx / n, sy / n)
    }

    fn differ(a: &Pixels, b: &Pixels) -> f64 {
        a.data.iter().zip(&b.data).map(|(x, y)| (f64::from(*x) - f64::from(*y)).abs()).sum::<f64>() / a.data.len() as f64
    }

    #[test]
    fn settings_checked() {
        let base = clean(None).unwrap();
        assert_eq!((base.moving, base.strength, base.focus, base.seconds, base.fps, base.size), (Move::Push, 0.5, 0.7, 6, 24, 1080));
        assert_eq!(clean(Some(&json!({}))).unwrap(), base);
        assert_eq!(clean(Some(&json!({"move": "orbit", "fps": 30, "size": 0}))).unwrap().fps, 30);
        for (bad, why) in [
            (json!({"move": "spin"}), "The move is one of push, orbit, sway, zoom, pan and paint."),
            (json!({"move": 3}), "The move is one of push, orbit, sway, zoom, pan and paint."),
            (json!({"strength": 101}), "The strength is 0 to 100."),
            (json!({"strength": "50"}), "The strength is 0 to 100."),
            (json!({"focus": -1}), "The focus is 0 to 100."),
            (json!({"seconds": 1}), "A film from a still is 2 to 12 seconds long."),
            (json!({"seconds": 13}), "A film from a still is 2 to 12 seconds long."),
            (json!({"seconds": 2.5}), "A film from a still is 2 to 12 seconds long."),
            (json!({"fps": 25}), "A film from a still has 24 or 30 frames a second."),
            (json!({"size": 900}), "The film's size is 720, 1080 or the picture's own."),
            (json!({"size": 1920}), "The film's size is 720, 1080 or the picture's own."),
        ] {
            assert_eq!(clean(Some(&bad)), Err(why.to_string()), "{bad}");
        }
        assert_eq!(clean(Some(&json!([1]))), Err("The motion's settings are not readable.".into()));
        assert_eq!(settings("sway", 40.0, 30.0).wire(), json!({"move": "sway", "strength": 40.0, "focus": 30.0, "seconds": 2, "fps": 24, "size": 1080,
                                                             "overlay": "none", "amount": 50.0, "place": "front", "light": "none", "glow": 50.0, "part": "none", "swing": 50.0, "blink": false, "glance": false}));
        let rain = clean(Some(&json!({"overlay": "rain", "amount": 20, "place": "behind"}))).unwrap();
        assert_eq!((rain.overlay, rain.amount, rain.behind, rain.seed), (Overlay::Rain, 0.2, true, 0));
        assert_eq!(rain.wire()["place"], json!("behind"));
        assert!(!clean(Some(&json!({"place": "front"}))).unwrap().behind);
        for (bad, why) in [
            (json!({"overlay": "hail"}), "The particles are one of none, snow, rain, petals, embers and dust."),
            (json!({"overlay": true}), "The particles are one of none, snow, rain, petals, embers and dust."),
            (json!({"amount": -1}), "How many particles is 0 to 100."),
            (json!({"place": "middle"}), "The particles go in front or behind."),
            (json!({"place": 1}), "The particles go in front or behind."),
        ] {
            assert_eq!(clean(Some(&bad)), Err(why.to_string()), "{bad}");
        }
        assert_eq!(base.frames(), 144);
        assert_eq!((base.light, base.glow), (Light::None, 0.5));
        for name in ["none", "ripples", "caustics", "rays", "shine", "glitter"] {
            let read = clean(Some(&json!({"light": name, "glow": 80}))).unwrap();
            assert_eq!((read.light.name(), read.glow, read.wire()["light"].clone(), read.wire()["glow"].clone()), (name, 0.8, json!(name), json!(80.0)));
        }
        for (bad, why) in [
            (json!({"light": "fog"}), "The light is one of none, ripples, caustics, rays, shine and glitter."),
            (json!({"light": 2}), "The light is one of none, ripples, caustics, rays, shine and glitter."),
            (json!({"glow": 101}), "The light's strength is 0 to 100."),
            (json!({"glow": -0.5}), "The light's strength is 0 to 100."),
        ] {
            assert_eq!(clean(Some(&bad)), Err(why.to_string()), "{bad}");
        }
    }

    #[test]
    fn part_settings_checked() {
        let base = clean(None).unwrap();
        assert_eq!((base.part, base.swing), (Part::None, 0.5));
        for name in ["none", "sway", "pulse", "shake", "spin"] {
            let read = clean(Some(&json!({"part": name, "swing": 30}))).unwrap();
            assert_eq!((read.part.name(), read.swing, read.wire()["part"].clone(), read.wire()["swing"].clone()), (name, 0.3, json!(name), json!(30.0)));
        }
        for (bad, why) in [
            (json!({"part": "hop"}), "The part's move is one of none, sway, pulse, shake and spin."),
            (json!({"part": null}), "The part's move is one of none, sway, pulse, shake and spin."),
            (json!({"swing": 100.5}), "How much the part moves is 0 to 100."),
            (json!({"swing": "a"}), "How much the part moves is 0 to 100."),
        ] {
            assert_eq!(clean(Some(&bad)), Err(why.to_string()), "{bad}");
        }
        let read = strokes(Some(&json!([{"how": "part", "width": 4, "points": [[0, 0], [1, 1]]}]))).unwrap();
        assert_eq!((read[0].how, strokes_wire(&read)[0]["how"].clone()), (How::Part, json!("part")));
        // Part strokes make no flow, sway or light.
        assert!(field(&read, 50, 50).data.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn eyes_settings_checked() {
        let base = clean(None).unwrap();
        assert_eq!((base.blink, base.glance), (false, false));
        let read = clean(Some(&json!({"blink": true, "glance": true}))).unwrap();
        assert_eq!((read.blink, read.glance, read.wire()["blink"].clone(), read.wire()["glance"].clone()), (true, true, json!(true), json!(true)));
        for (bad, why) in [
            (json!({"blink": 1}), "Blinking is on or off."),
            (json!({"blink": null}), "Blinking is on or off."),
            (json!({"glance": "yes"}), "Looking aside is on or off."),
        ] {
            assert_eq!(clean(Some(&bad)), Err(why.to_string()), "{bad}");
        }
        let read = strokes(Some(&json!([{"how": "eyes", "width": 4, "points": [[0, 0], [1, 1]]}]))).unwrap();
        assert_eq!((read[0].how, strokes_wire(&read)[0]["how"].clone()), (How::Eyes, json!("eyes")));
        // Eye strokes make no flow, sway or light, and are no part.
        assert!(field(&read, 50, 50).data.iter().all(|v| *v == 0.0));
        let (back, part) = cut_out(&Pixels::new(50, 50, 3, vec![90; 50 * 50 * 3]), &read);
        assert!(back.data.iter().all(|v| *v == 90) && part.data.chunks(4).all(|p| p[3] == 0.0));
    }

    /// Grey, with the eyes' frame red at x 100–140, y 70–90 of 240 × 160; an eye stroke over it.
    fn eyed(blink: bool, glance: bool, seconds: u32, moving: &str) -> Filming {
        let picture = Pixels::new(240, 160, 3, vec![100u8; 240 * 160 * 3]);
        let mut data = picture.data.clone();
        for y in 70..90 {
            for x in 100..140 {
                data[(y * 240 + x) * 3..][..3].copy_from_slice(&[220, 30, 30]);
            }
        }
        let other = Pixels::new(240, 160, 3, data);
        let mut settings = clean(Some(&json!({"move": moving, "strength": 100, "seconds": seconds, "fps": 24, "blink": blink, "glance": glance}))).unwrap();
        settings.seed = 1;
        let eyes = vec![Stroke { how: How::Eyes, width: 0.15, points: vec![(105.0 / 240.0, 0.5), (135.0 / 240.0, 0.5)] }];
        Filming::new(&picture, None, settings, (240, 160)).unwrap().with_eyes(&eyes, Some(&other), Some(&other))
    }

    #[test]
    fn eyes_blink_a_whole_number_of_times_and_look_aside_once() {
        // Two seconds: one blink, shut at 0.78–0.83 s; looking aside 1.2–1.7 s.
        let film = eyed(true, true, 2, "zoom");
        let at = |i: usize| film.eyes_at(i);
        assert_eq!(at(0), (0.0, 0.0));
        assert_eq!(at(19).0, 1.0);
        // The lids close in 0.08 s and open in 0.12 s, eased: at 24 frames a second the closing
        // has one frame between open and shut, the opening two, then open.
        let near = |a: f32, b: f32| (a - b).abs() < 0.01;
        assert!(at(17).0 < 0.05 && near(at(18).0, 0.684) && near(at(21).0, 0.684) && near(at(22).0, 0.188) && at(23).0 == 0.0, "{:?}", (17..24).map(|i| at(i).0).collect::<Vec<_>>());
        assert_eq!(at(34), (0.0, 1.0));
        assert_eq!(at(48), at(0));
        // Closing takes about 0.08 s, opening 0.12 s: shut for at most 0.25 s, never in steps.
        let shut: Vec<f32> = (0..48).map(|i| at(i).0).collect();
        assert!(shut.iter().filter(|v| **v > 0.0).count() <= 6, "{shut:?}");
        assert!(shut.iter().filter(|v| **v > 0.0 && **v < 1.0).count() >= 2, "{shut:?}");
        let aside: Vec<usize> = (0..48).filter(|&i| at(i).1 > 0.0).collect();
        assert_eq!((aside[0], *aside.last().unwrap()), (29, 40));
        // The eyes turn aside in 0.04 s: a fifth of the way on the first frame, all the way on the next.
        assert!(near(at(29).1, 0.208) && at(30).1 == 1.0, "{:?}", (at(29), at(30)));
        // Past the end of the loop the film goes round again.
        assert_eq!((at(48 + 19), at(48 + 34)), (at(19), at(34)));
        // Six seconds: two blinks a loop, the look aside at most 1.2 s.
        let long = eyed(true, true, 6, "zoom");
        let shut: Vec<f32> = (0..144).map(|i| long.eyes_at(i).0).collect();
        let starts = (0..144).filter(|&i| shut[i] > 0.0 && shut[(i + 143) % 144] == 0.0).count();
        assert_eq!(starts, 2);
        assert!((0..144).filter(|&i| long.eyes_at(i).1 > 0.0).count() <= 30);
    }

    #[test]
    fn eyes_show_their_frames_only_where_painted_and_when_asked() {
        let film = eyed(true, true, 2, "zoom");
        let red = |frame: &Pixels| reds(frame).len();
        // Open: the picture; shut and aside: the red frame where the eyes are, nothing else.
        assert_eq!(red(&film.frame(0)), 0);
        let shut = film.frame(19);
        // The painted cover counts double: the whole red frame shows, its rim too, as the picture
        // with it would through the same camera.
        let mut data = vec![100u8; 240 * 160 * 3];
        for y in 70..90 {
            for x in 100..140 {
                data[(y * 240 + x) * 3..][..3].copy_from_slice(&[220, 30, 30]);
            }
        }
        let same = clean(Some(&json!({"move": "zoom", "strength": 100, "seconds": 2, "fps": 24}))).unwrap();
        let plain = Filming::new(&Pixels::new(240, 160, 3, data), None, same, (240, 160)).unwrap();
        assert_eq!(red(&shut), red(&plain.frame(19)));
        assert!(reds(&shut).iter().all(|&(x, y)| (96..144).contains(&x) && (66..94).contains(&y)));
        assert!(red(&film.frame(34)) > 600);
        // Half-way through closing: some of it.
        let half = (0..48).find(|&i| { let v = film.eyes_at(i).0; v > 0.2 && v < 0.8 }).unwrap();
        let mid = film.frame(half).data[(80 * 240 + 120) * 3] as f32;
        assert!(mid > 110.0 && mid < 210.0, "{mid}");
        // Asked for neither: the frames are not used.
        let neither = eyed(false, false, 2, "zoom");
        assert!(neither.eyes.is_none() && red(&neither.frame(19)) == 0);
        // Blink only: no look aside.
        let blinking = eyed(true, false, 2, "zoom");
        assert!(red(&blinking.frame(34)) == 0 && red(&blinking.frame(19)) > 600);
        // No eye stroke: nothing.
        let picture = Pixels::new(240, 160, 3, vec![100u8; 240 * 160 * 3]);
        let unpainted = Filming::new(&picture, None, clean(Some(&json!({"move": "zoom", "seconds": 2, "blink": true}))).unwrap(), (240, 160)).unwrap().with_eyes(&[], Some(&picture), None);
        assert!(unpainted.eyes.is_none());
    }

    #[test]
    fn a_blink_while_looking_aside_shows_the_closed_eyes() {
        // Six seconds: the second blink (shut at about 4.15 s) falls in the look aside (3.6–4.8 s).
        let grey = Pixels::new(240, 160, 3, vec![100u8; 240 * 160 * 3]);
        let painted = |colour: [u8; 3]| {
            let mut data = grey.data.clone();
            for y in 70..90 {
                for x in 100..140 {
                    data[(y * 240 + x) * 3..][..3].copy_from_slice(&colour);
                }
            }
            Pixels::new(240, 160, 3, data)
        };
        let (closed, aside) = (painted([220, 30, 30]), painted([30, 30, 220]));
        let settings = clean(Some(&json!({"move": "zoom", "strength": 0, "seconds": 6, "fps": 24, "blink": true, "glance": true}))).unwrap();
        let eyes = vec![Stroke { how: How::Eyes, width: 0.15, points: vec![(105.0 / 240.0, 0.5), (135.0 / 240.0, 0.5)] }];
        let film = Filming::new(&grey, None, settings, (240, 160)).unwrap().with_eyes(&eyes, Some(&closed), Some(&aside));
        let both = (0..144).find(|&i| film.eyes_at(i) == (1.0, 1.0)).expect("a blink in the look aside");
        let middle = |i: usize| film.frame(i).data[(80 * 240 + 120) * 3..][..3].to_vec();
        assert_eq!(middle(both), vec![220, 30, 30]);
        let aside_only = (0..144).find(|&i| film.eyes_at(i) == (0.0, 1.0)).unwrap();
        assert_eq!(middle(aside_only), vec![30, 30, 220]);
    }

    #[test]
    fn the_eyes_soft_rim_shows_twice_its_cover() {
        // A thin eye stroke: the red frame's top rows lie in its soft rim, where the frame shows
        // at twice the painted cover (at most all of it), so a blink never shows a pale ring.
        let grey = Pixels::new(240, 160, 3, vec![100u8; 240 * 160 * 3]);
        let mut data = grey.data.clone();
        for y in 60..100 {
            for x in 100..140 {
                data[(y * 240 + x) * 3..][..3].copy_from_slice(&[220, 30, 30]);
            }
        }
        let closed = Pixels::new(240, 160, 3, data);
        let settings = clean(Some(&json!({"move": "zoom", "strength": 0, "seconds": 2, "fps": 24, "blink": true}))).unwrap();
        let eyes = vec![Stroke { how: How::Eyes, width: 0.08, points: vec![(105.0 / 240.0, 0.5), (135.0 / 240.0, 0.5)] }];
        let marked = vec![Stroke { how: How::Area, ..eyes[0].clone() }];
        let cover = field(&marked, 240, 160);
        let film = Filming::new(&grey, None, settings, (240, 160)).unwrap().with_eyes(&eyes, Some(&closed), None);
        let shut = film.frame(19);
        let mut rim = 0;
        for y in 60..100usize {
            let m = cover.data[(y * 240 + 120) * FIELD + 6];
            if m > 0.05 && m < 0.45 {
                let a = (2.0 * m).min(1.0);
                let expected = 100.0 * (1.0 - a) + 220.0 * a;
                let got = f32::from(shut.data[(y * 240 + 120) * 3]);
                assert!((got - expected).abs() < 2.0, "row {y}: cover {m}, {got} for {expected}");
                rim += 1;
            }
        }
        assert!(rim >= 2, "{rim} rows in the rim");
    }

    #[test]
    fn the_eyes_frame_is_toned_to_the_picture() {
        // The model lightened the skin round the eye by 30 and drew a dark lid line: the skin is
        // back to the picture's, the line stays as much darker than it.
        let picture = Pixels::new(240, 160, 3, vec![100u8; 240 * 160 * 3]);
        let mut data = vec![130u8; 240 * 160 * 3];
        for y in 79..82 {
            for x in 105..135 {
                data[(y * 240 + x) * 3..][..3].copy_from_slice(&[40, 40, 40]);
            }
        }
        let frame = Pixels::new(240, 160, 3, data);
        let eyes = vec![Stroke { how: How::Eyes, width: 0.15, points: vec![(105.0 / 240.0, 0.5), (135.0 / 240.0, 0.5)] }];
        let out = toned(&frame, &picture, &eyes);
        let at = |x: usize, y: usize| i32::from(out.data[(y * 240 + x) * 3]);
        assert!((at(120, 70) - 100).abs() <= 3 && (at(95, 80) - 100).abs() <= 3, "{} {}", at(120, 70), at(95, 80));
        assert!((at(120, 80) - 10).abs() <= 4, "{}", at(120, 80));
        // Outside the painted eyes nothing changes (it never shows); no eye strokes or another
        // size: the frame as it was.
        assert_eq!(at(10, 10), 130);
        assert_eq!(toned(&frame, &picture, &[]), frame);
        assert_eq!(toned(&Pixels::new(10, 10, 3, vec![1; 300]), &picture, &eyes), Pixels::new(10, 10, 3, vec![1; 300]));
    }

    #[test]
    fn eyes_ride_with_the_camera() {
        // Panning: the shut eyes sit where the same frame of the picture with them would be.
        let film = eyed(true, false, 2, "pan");
        let mut data = vec![100u8; 240 * 160 * 3];
        for y in 70..90 {
            for x in 100..140 {
                data[(y * 240 + x) * 3..][..3].copy_from_slice(&[220, 30, 30]);
            }
        }
        let settings = clean(Some(&json!({"move": "pan", "strength": 100, "seconds": 2, "fps": 24}))).unwrap();
        let plain = Filming::new(&Pixels::new(240, 160, 3, data), None, settings, (240, 160)).unwrap();
        let (a, b) = (red_centre(&film.frame(19)), red_centre(&plain.frame(19)));
        assert!((a.0 - b.0).abs() < 0.6 && (a.1 - b.1).abs() < 0.6, "{a:?} {b:?}");
        assert!((a.0 - 119.5).abs() > 3.0 || (a.1 - 79.5).abs() > 3.0, "{a:?}");
    }

    /// Grey with a red bar at x 80–160, y 60–100 of 240 × 160; a part stroke over the bar.
    fn barred() -> (Pixels, Vec<Stroke>) {
        let mut data = vec![100u8; 240 * 160 * 3];
        for y in 60..100 {
            for x in 80..160 {
                data[(y * 240 + x) * 3..][..3].copy_from_slice(&[220, 30, 30]);
            }
        }
        (Pixels::new(240, 160, 3, data), vec![Stroke { how: How::Part, width: 0.3, points: vec![(100.0 / 240.0, 0.5), (140.0 / 240.0, 0.5)] }])
    }

    fn moving(part: &str, swing: f64) -> Filming {
        let (picture, strokes) = barred();
        let mut settings = lighted("none", 0.0, 1);
        settings.part = Part::parse(part).unwrap();
        settings.swing = swing as f32;
        let (back, sprite) = cut_out(&picture, &strokes);
        Filming::new(&back, None, settings, (240, 160)).unwrap().painted(&strokes).with_part(&sprite, Some(strokes[0].points[0]))
    }

    fn reds(frame: &Pixels) -> Vec<(usize, usize)> {
        (0..160).flat_map(|y| (0..240).map(move |x| (x, y))).filter(|(x, y)| {
            let p = &frame.data[(y * 240 + x) * 3..][..3];
            p[0] > 160 && p[1] < 90
        }).collect()
    }

    #[test]
    fn a_cut_out_part_leaves_its_place_filled() {
        let (picture, strokes) = barred();
        let (back, sprite) = cut_out(&picture, &strokes);
        // No red left behind: the bar's place is the grey around it.
        assert!(reds(&back).is_empty());
        assert!(back.data[(80 * 240 + 120) * 3..][..3].iter().all(|v| v.abs_diff(100) <= 2));
        // Far from the stroke, the picture as it was.
        assert_eq!(back.data[(5 * 240 + 5) * 3..][..3], [100, 100, 100]);
        // The part: all of the bar, nothing far away.
        assert_eq!(sprite.data[(80 * 240 + 120) * 4 + 3], 1.0);
        assert!((sprite.data[(80 * 240 + 120) * 4] - 220.0 / 255.0).abs() < 1e-6);
        assert_eq!(sprite.data[(5 * 240 + 5) * 4 + 3], 0.0);
        // With no part strokes, nothing is cut.
        let (same, empty) = cut_out(&picture, &[]);
        assert_eq!(same, picture);
        assert!(empty.data.chunks(4).all(|p| p[3] == 0.0));
    }

    #[test]
    fn each_part_move_loops_and_keeps_the_rest_still() {
        let (picture, _) = barred();
        for part in ["sway", "pulse", "shake", "spin"] {
            let filming = moving(part, 1.0);
            assert_eq!(filming.frame(48), filming.frame(0), "{part}");
            for i in [0, 7, 19, 33] {
                let frame = filming.frame(i);
                // Far from the part the picture never changes.
                for (x, y) in [(5, 5), (235, 155), (5, 155), (235, 5)] {
                    assert_eq!(frame.data[(y * 240 + x) * 3..][..3], picture.data[(y * 240 + x) * 3..][..3], "{part} {i}");
                }
                // The bar is all there: never cut or doubled (a turned bar has soft edges).
                let n = reds(&frame).len() as f32;
                assert!((2600.0..=4200.0).contains(&n), "{part} {i} {n}");
            }
        }
        // No part's move: nothing is made; nothing painted: nothing moves.
        assert!(moving("none", 1.0).cut.is_none());
        let mut settings = lighted("none", 0.0, 1);
        settings.part = Part::Pulse;
        let empty = Filming::new(&picture, None, settings, (240, 160)).unwrap().with_part(&Mat::new(240, 160, 4), None);
        assert!(empty.cut.is_none());
    }

    #[test]
    fn sway_swings_from_the_top_pulse_grows_shake_stays_near_spin_turns() {
        // Sway: still at the start; a quarter cycle in, the bottom swings far, the top little.
        let sway = moving("sway", 1.0);
        assert_eq!(reds(&sway.frame(0)), reds(&barred().0));
        assert!((sway.part_at(12).angle - 0.21).abs() < 1e-6, "a full swing is 0.21 rad");
        // It turns from where its stroke starts, the bar's left end: the right end swings up and
        // down by about its distance times sin(angle), the left end stays.
        let pivot = sway.cut.as_ref().unwrap().pivot;
        assert_eq!(pivot, (100.0, 80.0));
        let ends = |frame: &Pixels| {
            let red = reds(frame);
            let rows = |near: &dyn Fn(usize) -> bool| {
                let ys: Vec<usize> = red.iter().filter(|p| near(p.0)).map(|p| p.1).collect();
                ys.iter().sum::<usize>() as f32 / ys.len().max(1) as f32
            };
            (rows(&|x| (90..96).contains(&x)), rows(&|x| x >= 150))
        };
        let (left, right) = ends(&sway.frame(12));
        // A full swing turns it about 0.21 rad (12 degrees) each way.
        let expected = 50.0 * 0.21f32.sin();
        assert!((left - 79.5).abs() < 2.0 && ((right - 79.5).abs() - expected).abs() < 0.35 * expected, "{left} {right} {expected}");
        // A positive angle turns it clockwise on the screen: the right end goes down first.
        assert!(right > 79.5 + 0.5 * expected, "{right}");
        let (_, back) = ends(&sway.frame(36));
        assert!(((back - 79.5) + (right - 79.5)).abs() < 1.5, "{back} {right}");
        // Pulse and spin go round the middle, whatever the stroke.
        assert!((moving("pulse", 1.0).cut.as_ref().unwrap().pivot.0 - 120.0).abs() < 1.0);
        // Pulse: largest half-way, as it was at the start and end.
        let pulse = moving("pulse", 1.0);
        let (start, middle) = (reds(&pulse.frame(0)).len(), reds(&pulse.frame(24)).len());
        assert!(middle as f32 > start as f32 * 1.12, "{start} {middle}");
        assert_eq!(pulse.part_at(24).scale, 1.0 + PULSE);
        // Shake: never further than its reach.
        let shake = moving("shake", 1.0);
        for i in 0..48 {
            let at = shake.part_at(i);
            assert!(at.dx.abs() <= 1.441 && at.dy.abs() <= 1.441, "a full shake is 0.6 % of the long side");
        }
        let most = (0..48).map(|i| shake.part_at(i).dx.abs()).fold(0.0f32, f32::max);
        assert!(most > 1.3, "{most}");
        // It shakes 6 times a cycle across and 9 times up and down, so it never retraces a line.
        let turns = |of: &dyn Fn(PartAt) -> f32| (0..48).filter(|&i| of(shake.part_at(i)).signum() != of(shake.part_at(i + 1)).signum()).count();
        assert_eq!((turns(&|at| at.dx), turns(&|at| at.dy)), (12, 18));
        // Spin: a quarter turn a quarter of the way at half strength; full strength turns twice.
        let spin = moving("spin", 0.5);
        assert!((spin.part_at(12).angle - std::f32::consts::FRAC_PI_2).abs() < 1e-5);
        let quarter = reds(&spin.frame(12));
        let (w, h) = (quarter.iter().map(|p| p.0).max().unwrap() - quarter.iter().map(|p| p.0).min().unwrap(),
                      quarter.iter().map(|p| p.1).max().unwrap() - quarter.iter().map(|p| p.1).min().unwrap());
        assert!(h > w, "{w} {h}");
        assert!((moving("spin", 1.0).part_at(12).angle - std::f32::consts::PI).abs() < 1e-5);
        // Turns per loop are the nearest whole number: 70 % is still one turn, 80 % two.
        assert!((moving("spin", 0.7).part_at(12).angle - std::f32::consts::FRAC_PI_2).abs() < 1e-5);
        assert!((moving("spin", 0.8).part_at(12).angle - std::f32::consts::PI).abs() < 1e-5);
        // Six seconds: three swings.
        let mut long = lighted("none", 0.0, 1);
        long.seconds = 6;
        long.part = Part::Sway;
        long.swing = 1.0;
        let (picture, strokes) = barred();
        let (back, sprite) = cut_out(&picture, &strokes);
        let six = Filming::new(&back, None, long, (240, 160)).unwrap().with_part(&sprite, None);
        assert!((six.part_at(48 + 12).angle - SWING).abs() < 1e-5);
    }

    #[test]
    fn a_part_rides_with_the_camera() {
        let (picture, strokes) = barred();
        let mut settings = lighted("none", 0.0, 1);
        settings.moving = Move::Pan;
        settings.strength = 1.0;
        settings.part = Part::Pulse;
        settings.swing = 0.0;
        let (back, sprite) = cut_out(&picture, &strokes);
        let with = Filming::new(&back, None, settings, (240, 160)).unwrap().with_part(&sprite, None);
        let plain = Filming::new(&picture, None, Settings { part: Part::None, ..settings }, (240, 160)).unwrap();
        // A part that does not move itself goes with the picture as if never cut.
        let (a, b) = (red_centre(&with.frame(12)), red_centre(&plain.frame(12)));
        assert!((a.0 - b.0).abs() < 0.6 && (a.1 - b.1).abs() < 0.6, "{a:?} {b:?}");
        assert!((a.0 - 120.0).abs() > 5.0);
    }

    /// A still film (zoom at no strength) with a light.
    fn lighted(light: &str, glow: f64, seed: u64) -> Settings {
        let mut settings = clean(Some(&json!({"move": "zoom", "strength": 0, "seconds": 2, "fps": 24, "light": light, "glow": glow}))).unwrap();
        settings.seed = seed;
        settings
    }

    fn area(width: f32, points: &[(f32, f32)]) -> Stroke {
        Stroke { how: How::Area, width, points: points.to_vec() }
    }

    /// Over the left part of a 240 × 160 scene.
    fn left() -> Vec<Stroke> {
        vec![area(0.3, &[(0.05, 0.5), (0.35, 0.5)])]
    }

    #[test]
    fn area_strokes_are_read_and_kept() {
        let read = strokes(Some(&json!([{"how": "area", "width": 10, "points": [[0, 0], [1, 1]]}]))).unwrap();
        assert_eq!(read, vec![area(0.1, &[(0.0, 0.0), (1.0, 1.0)])]);
        assert_eq!(strokes_wire(&read)[0]["how"], json!("area"));
        // Its own channels: the way and how much it covers; flow and sway stay empty.
        let field = field(&[area(0.2, &[(0.1, 0.5), (0.9, 0.5)])], 200, 100);
        assert_eq!(field.data[(50 * 200 + 100) * FIELD..][..FIELD], [0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0]);
        assert_eq!(field.data[(5 * 200 + 100) * FIELD + 6], 0.0);
    }

    #[test]
    fn each_light_moves_only_its_area_and_loops() {
        let (picture, _) = scene(240, 160);
        let still = Filming::new(&picture, None, lighted("none", 50.0, 1), (240, 160)).unwrap().frame(0);
        for light in ["ripples", "caustics", "rays", "shine", "glitter"] {
            let filming = Filming::new(&picture, None, lighted(light, 100.0, 7), (240, 160)).unwrap().painted(&left());
            assert_eq!(filming.frame(48), filming.frame(0), "{light}");
            let frames: Vec<Pixels> = (0..48).step_by(3).map(|i| filming.frame(i)).collect();
            // Something changes inside the area over the film.
            let most = frames.iter().map(|frame| differ(frame, &still)).fold(0.0, f64::max);
            assert!(most > 0.3, "{light} {most}");
            let moving = frames.windows(2).map(|pair| changed(&pair[0], &pair[1])).max().unwrap();
            assert!(moving > 30, "{light} {moving}");
            // Far from it, nothing ever does.
            for frame in &frames {
                for (x, y) in [(200, 80), (230, 10), (150, 150), (60, 5), (60, 155)] {
                    let at = (y * 240 + x) * 3;
                    assert_eq!(frame.data[at..at + 3], still.data[at..at + 3], "{light} {x} {y}");
                }
            }
            // No strength, no light.
            let none = Filming::new(&picture, None, lighted(light, 0.0, 7), (240, 160)).unwrap().painted(&left());
            assert_eq!(none.frame(10), still, "{light}");
        }
    }

    #[test]
    fn with_no_area_the_light_is_everywhere() {
        let (picture, _) = scene(240, 160);
        let still = Filming::new(&picture, None, lighted("none", 50.0, 1), (240, 160)).unwrap().frame(0);
        let filming = Filming::new(&picture, None, lighted("ripples", 100.0, 1), (240, 160)).unwrap().painted(&[]);
        let frame = filming.frame(5);
        let corners = [(5usize, 5usize), (234, 5), (5, 154), (234, 154), (120, 80)];
        let moved = corners.iter().filter(|(x, y)| (0..3).any(|k| frame.data[(y * 240 + x) * 3 + k] != still.data[(y * 240 + x) * 3 + k])).count();
        assert!(moved >= 3, "{moved}");
        assert!(filming.lit.as_ref().unwrap().along.1 > 0.0);
        // Flow and sway strokes do nothing with another move; with no light nothing is made.
        let plain = Filming::new(&picture, None, lighted("none", 50.0, 1), (240, 160)).unwrap().painted(&[stroke(true, 0.2, &[(0.1, 0.5), (0.9, 0.5)])]);
        assert!(plain.painted.is_none() && plain.lit.is_none());
        let flowing = Filming::new(&picture, None, lighted("shine", 50.0, 1), (240, 160)).unwrap().painted(&[stroke(true, 0.2, &[(0.1, 0.5), (0.9, 0.5)])]);
        assert!(flowing.paint_at(5).is_none());
        assert!(flowing.painted.as_ref().unwrap().data.chunks(FIELD).all(|one| one[0] == 0.0 && one[6] == 1.0));
    }

    /// A dark picture with a bright patch at x 150–170, y 30–50 of 240 × 160.
    fn patched() -> Pixels {
        let mut data = vec![30u8; 240 * 160 * 3];
        for y in 30..50 {
            for x in 150..170 {
                data[(y * 240 + x) * 3..][..3].copy_from_slice(&[250, 240, 200]);
            }
        }
        Pixels::new(240, 160, 3, data)
    }

    #[test]
    fn rays_come_from_the_brightest_place_and_glitter_sits_on_bright_places() {
        let rays = Filming::new(&patched(), None, lighted("rays", 80.0, 1), (240, 160)).unwrap().painted(&[]);
        let lit = rays.lit.as_ref().unwrap();
        assert!((148.0..=172.0).contains(&lit.origin.0) && (28.0..=52.0).contains(&lit.origin.1), "{:?}", lit.origin);
        assert!(lit.tint[2] < lit.tint[0], "{:?}", lit.tint);
        // Brighter near the origin than far from it, on average over the film.
        let near_far = |frame: &Pixels| {
            let mean = |x0: usize, y0: usize| (y0..y0 + 10).flat_map(|y| (x0..x0 + 10).map(move |x| (y, x))).map(|(y, x)| f64::from(frame.data[(y * 240 + x) * 3])).sum::<f64>() / 100.0;
            (mean(175, 55), mean(10, 140))
        };
        let (mut near, mut far) = (0.0, 0.0);
        for i in (0..48).step_by(4) {
            let (n, f) = near_far(&rays.frame(i));
            near += n;
            far += f;
        }
        assert!(near > far + 12.0 * 12.0, "{near} {far}");
        // Glitter: on the patch, the same for a seed, elsewhere for another.
        let glitter = |seed| Filming::new(&patched(), None, lighted("glitter", 50.0, seed), (240, 160)).unwrap().painted(&[]);
        let one = glitter(5);
        let sparkles = &one.lit.as_ref().unwrap().sparkles;
        assert_eq!(sparkles.len(), 140);
        assert!(sparkles.iter().all(|s| (150.0..171.0).contains(&s.x) && (30.0..51.0).contains(&s.y)));
        assert!(sparkles.iter().all(|s| [1.0, 2.0, 3.0].contains(&s.twinkles)));
        assert_eq!(glitter(5).frame(9), one.frame(9));
        assert_ne!(glitter(6).frame(9), one.frame(9));
        // A picture with nothing bright in the area has no sparkles.
        let dark = Filming::new(&Pixels::new(240, 160, 3, vec![0; 240 * 160 * 3]), None, lighted("glitter", 50.0, 5), (240, 160)).unwrap().painted(&[]);
        assert!(dark.lit.as_ref().unwrap().sparkles.is_empty() && dark.glittered(3, (0.0, 0.0, 0.0)).is_none());
    }

    #[test]
    fn the_shine_sweeps_along_the_area_then_rests() {
        let flat = Pixels::new(240, 160, 3, vec![120; 240 * 160 * 3]);
        let filming = Filming::new(&flat, None, lighted("shine", 100.0, 1), (240, 160)).unwrap().painted(&[area(0.3, &[(0.1, 0.5), (0.9, 0.5)])]);
        assert_eq!(filming.lit.as_ref().unwrap().along, (1.0, 0.0));
        let brightest = |i: usize| {
            let frame = filming.frame(i);
            (0..240).max_by_key(|x| frame.data[(80 * 240 + x) * 3]).unwrap()
        };
        // 48 frames a cycle: the band goes left to right over the first 40 %.
        let (a, b, c) = (brightest(4), brightest(9), brightest(14));
        assert!(a < b && b < c && c - a > 60, "{a} {b} {c}");
        // Then it rests: the picture as it is.
        for i in [20, 30, 47] {
            assert!(filming.frame(i).data.iter().all(|v| *v == 120), "{i}");
        }
        // Light is added as a screen: on a bright picture the band stays short of white.
        let bright = Filming::new(&Pixels::new(240, 160, 3, vec![200; 240 * 160 * 3]), None, lighted("shine", 50.0, 1), (240, 160)).unwrap()
            .painted(&[area(0.3, &[(0.1, 0.5), (0.9, 0.5)])]);
        let peak = *bright.frame(9).data.iter().max().unwrap();
        assert!((210..=232).contains(&peak), "{peak}");
        // The band goes the area's way: painted downwards, it sweeps down.
        let down = Filming::new(&flat, None, lighted("shine", 100.0, 1), (240, 160)).unwrap().painted(&[area(0.3, &[(0.5, 0.05), (0.5, 0.95)])]);
        assert_eq!(down.lit.as_ref().unwrap().along, (0.0, 1.0));
        let lowest = |i: usize| {
            let frame = down.frame(i);
            (0..160).max_by_key(|y| frame.data[(y * 240 + 120) * 3]).unwrap()
        };
        assert!(lowest(4) + 40 < lowest(14), "{} {}", lowest(4), lowest(14));
    }

    #[test]
    fn ripples_move_where_the_picture_is_read_by_up_to_their_reach() {
        let (picture, _) = scene(240, 160);
        let filming = Filming::new(&picture, None, lighted("ripples", 100.0, 1), (240, 160)).unwrap().painted(&[]);
        let (lit, at) = (filming.lit.as_ref().unwrap(), filming.light_at(7));
        let mut most = 0.0f32;
        for y in (0..160).step_by(4) {
            for x in (0..240).step_by(4) {
                let shine = filming.shining(lit, &at, (x as f32, y as f32)).unwrap();
                most = most.max((shine.offset.0 * shine.offset.0 + shine.offset.1 * shine.offset.1).sqrt());
            }
        }
        // RIPPLE of the long side at full strength: 1.92 pixels at most.
        assert!((0.9..=1.92).contains(&most), "{most}");
    }

    #[test]
    fn ripples_bend_the_picture_and_go_with_any_move() {
        let (picture, depth) = scene(240, 160);
        let mut settings = lighted("ripples", 100.0, 1);
        settings.moving = Move::Push;
        settings.strength = 0.5;
        let filming = Filming::new(&picture, Some(&depth), settings, (240, 160)).unwrap().painted(&left());
        assert_eq!(filming.frame(48), filming.frame(0));
        let plain = Filming::new(&picture, Some(&depth), Settings { light: Light::None, ..settings }, (240, 160)).unwrap();
        // The ripples change the pushed frames in the area only.
        let (a, b) = (filming.frame(20), plain.frame(20));
        assert!(changed(&a, &b) > 100);
        let at = (80 * 240 + 220) * 3;
        assert_eq!(a.data[at..at + 3], b.data[at..at + 3]);
        // A ripple slope is of whole waves: the same a cycle later.
        let (a, b) = (ripple(0.3, 0.2, 1.0), ripple(0.3, 0.2, 1.0 + std::f32::consts::TAU));
        assert!((a.0 - b.0).abs() < 1e-4 && (a.1 - b.1).abs() < 1e-4);
        assert!((caustic(0.3, 0.2, 0.5) - caustic(0.3, 0.2, 0.5 + std::f32::consts::TAU)).abs() < 1e-3);
        assert!((0.0..=1.0).contains(&caustic(0.11, 0.42, 2.0)));
    }

    #[test]
    fn film_sizes() {
        assert_eq!(film_size(1024, 1536, 1080), (720, 1080));
        assert_eq!(film_size(1536, 1024, 720), (720, 480));
        assert_eq!(film_size(512, 512, 1080), (512, 512));
        assert_eq!(film_size(4000, 3000, 0), (1920, 1440));
        assert_eq!(film_size(800, 600, 0), (800, 600));
    }

    #[test]
    fn fill_keeps_known_and_fills_holes_from_the_rim() {
        let mut values = Mat::new(32, 32, 1);
        let mut known = vec![1.0f32; 32 * 32];
        for y in 0..32 {
            for x in 0..32 {
                values.data[y * 32 + x] = if x < 16 { 0.2 } else { 0.8 };
                if (8..24).contains(&x) && (8..24).contains(&y) {
                    known[y * 32 + x] = 0.0;
                    values.data[y * 32 + x] = 5.0; // what is hidden must not leak in
                }
            }
        }
        let filled = fill(&values, &known);
        for y in 0..32 {
            for x in 0..32 {
                let v = filled.data[y * 32 + x];
                if known[y * 32 + x] == 1.0 {
                    assert!((v - values.data[y * 32 + x]).abs() < 1e-5);
                } else {
                    assert!((0.2..=0.8).contains(&v), "{x},{y}: {v}");
                }
            }
        }
        // The left of the hole leans to its left rim, the right to its right.
        assert!(filled.data[16 * 32 + 9] < 0.45 && filled.data[16 * 32 + 22] > 0.55);
        // A single known pixel fills everything with its value; an odd size works.
        let mut one = vec![0.0f32; 7 * 5];
        one[12] = 1.0;
        let all = fill(&Mat::filled(7, 5, 2, 0.6), &one);
        assert!(all.data.iter().all(|v| (v - 0.6).abs() < 1e-5));
    }

    #[test]
    fn strength_zero_is_the_picture_still() {
        let (picture, depth) = scene(96, 64);
        for moving in ["push", "orbit", "sway", "zoom", "pan"] {
            let filming = Filming::new(&picture, Some(&depth), settings(moving, 0.0, 70.0), (96, 64)).unwrap();
            for i in [0, 11, 30] {
                assert!(differ(&filming.frame(i), &picture) < 0.6, "{moving} {i}: {}", differ(&filming.frame(i), &picture));
            }
        }
    }

    #[test]
    fn films_loop_and_move() {
        let (picture, depth) = scene(96, 64);
        for moving in ["push", "orbit", "sway", "zoom", "pan"] {
            let filming = Filming::new(&picture, Some(&depth), settings(moving, 100.0, 70.0), (96, 64)).unwrap();
            assert_eq!(filming.count(), 48);
            let first = filming.frame(0);
            // The frame after the last is the first: the loop has no seam.
            let step = differ(&filming.frame(47), &first);
            let far = (1..48).map(|i| differ(&filming.frame(i), &first)).fold(0.0, f64::max);
            assert!(far > 3.0 * step && far > 1.0, "{moving}: half-way {far}, last {step}");
        }
    }

    #[test]
    fn near_and_far_move_apart_by_depth() {
        let (picture, depth) = scene(120, 80);
        // Focus on the near square: it stays, the far field slides.
        let filming = Filming::new(&picture, Some(&depth), settings("sway", 100.0, 90.0), (120, 80)).unwrap();
        let (a, b) = (filming.frame(0), filming.frame(12)); // a quarter: the camera at its side
        let (ra, rb) = (red_centre(&a), red_centre(&b));
        assert!((ra.0 - rb.0).abs() < 1.0, "the near square moved: {ra:?} {rb:?}");
        let column = |f: &Pixels, x: usize| f.data[(40 * 120 + x) * 3] as i32;
        let moved = (0..30).map(|x| (column(&a, x) - column(&b, x)).abs()).sum::<i32>();
        assert!(moved > 30, "the far field did not move: {moved}");
        // Orbit goes round: up and down as well as across.
        let orbit = Filming::new(&picture, Some(&depth), settings("orbit", 100.0, 10.0), (120, 80)).unwrap();
        assert!((red_centre(&orbit.frame(0)).1 - red_centre(&orbit.frame(24)).1).abs() > 0.8);
        // Focus far: now the square moves and the field stays.
        let filming = Filming::new(&picture, Some(&depth), settings("sway", 100.0, 10.0), (120, 80)).unwrap();
        let (a, b) = (filming.frame(0), filming.frame(12));
        assert!((red_centre(&a).0 - red_centre(&b).0).abs() > 2.0);
        let still = (0..30).map(|x| (column(&a, x) - column(&b, x)).abs()).sum::<i32>();
        assert!(still < moved / 3, "{still} {moved}");
        // The red square never leaves a hole of black behind it: the gap is filled.
        for i in 0..filming.count() {
            let frame = filming.frame(i);
            assert!(frame.data.chunks(3).all(|p| p.iter().map(|v| u32::from(*v)).sum::<u32>() > 60), "frame {i}");
        }
    }

    fn stroke(flows: bool, width: f32, points: &[(f32, f32)]) -> Stroke {
        Stroke { how: if flows { How::Flow } else { How::Sway }, width, points: points.to_vec() }
    }

    #[test]
    fn strokes_checked() {
        assert_eq!(strokes(None).unwrap(), Vec::new());
        let given = json!([{"how": "flow", "width": 12.5, "points": [[0.1, 0.2], [0.3, 0.4]]}, {"how": "sway", "width": 1, "points": [[0, 0], [1, 1], [0.5, 0.5]]}]);
        let read = strokes(Some(&given)).unwrap();
        assert_eq!(read, vec![stroke(true, 0.125, &[(0.1, 0.2), (0.3, 0.4)]), stroke(false, 0.01, &[(0.0, 0.0), (1.0, 1.0), (0.5, 0.5)])]);
        assert_eq!(strokes(Some(&strokes_wire(&read))).unwrap(), read);
        let line = |n: usize| json!([{"how": "flow", "width": 5, "points": vec![[0.5, 0.5]; n]}]);
        assert_eq!(strokes(Some(&line(400))).unwrap()[0].points.len(), 400);
        assert_eq!(strokes(Some(&Value::Array(vec![line(2)[0].clone(); 64]))).unwrap().len(), 64);
        for (given, why) in [
            (json!({"how": "flow"}), "The painted strokes are not readable."),
            (json!([3]), "The painted strokes are not readable."),
            (Value::Array(vec![line(2)[0].clone(); 65]), "Paint at most 64 strokes."),
            (json!([{"how": "spin", "width": 5, "points": [[0, 0], [1, 1]]}]), NO_HOW),
            (json!([{"width": 5, "points": [[0, 0], [1, 1]]}]), NO_HOW),
            (json!([{"how": "flow", "width": 0.5, "points": [[0, 0], [1, 1]]}]), "A painted stroke is 1 to 30 wide."),
            (json!([{"how": "flow", "width": 31, "points": [[0, 0], [1, 1]]}]), "A painted stroke is 1 to 30 wide."),
            (json!([{"how": "flow", "points": [[0, 0], [1, 1]]}]), "A painted stroke is 1 to 30 wide."),
            (json!([{"how": "flow", "width": 5, "points": [[0, 0]]}]), "A painted stroke has 2 to 400 points inside the picture."),
            (line(401), "A painted stroke has 2 to 400 points inside the picture."),
            (json!([{"how": "flow", "width": 5, "points": [[0, 0], [1.1, 1]]}]), "A painted stroke has 2 to 400 points inside the picture."),
            (json!([{"how": "flow", "width": 5, "points": [[0, 0], [-0.1, 1]]}]), "A painted stroke has 2 to 400 points inside the picture."),
            (json!([{"how": "flow", "width": 5, "points": [[0, 0], [1]]}]), "A painted stroke has 2 to 400 points inside the picture."),
            (json!([{"how": "flow", "width": 5, "points": "here"}]), "A painted stroke has 2 to 400 points inside the picture."),
        ] {
            assert_eq!(strokes(Some(&given)).unwrap_err(), why, "{given}");
        }
    }

    #[test]
    fn the_field_follows_the_strokes_and_fades_at_the_brush_edge() {
        // A stroke right along the middle, 20 % wide on a 200 × 100 picture: a radius of 20.
        let field = field(&[stroke(true, 0.2, &[(0.1, 0.5), (0.9, 0.5)])], 200, 100);
        let at = |x: usize, y: usize| field.data[(y * 200 + x) * FIELD..][..4].to_vec();
        assert_eq!(at(100, 50), vec![1.0, 0.0, 0.0, 0.0]);
        // Fully within half the radius, fading to none at the edge (a smoothstep).
        assert_eq!(at(100, 59), vec![1.0, 0.0, 0.0, 0.0]);
        // Row 65's centre is 15.5 from the stroke: t = (20 − 15.5) / 10 = 0.45, smoothstep 0.425.
        let edge = at(100, 65)[0];
        assert!((edge - 0.425_25).abs() < 1e-3, "{edge}");
        assert_eq!(at(100, 71), vec![0.0; 4]);
        // Past its ends the brush is round; far from it, nothing.
        assert!(at(12, 50)[0] > 0.99 && at(1, 50)[0] < 0.5);
        assert_eq!(at(100, 5), vec![0.0; 4]);
        // A sway stroke goes to the sway channels, a stroke going left points left.
        let field = super::field(&[stroke(false, 0.2, &[(0.5, 0.1), (0.5, 0.9)]), stroke(true, 0.2, &[(0.9, 0.2), (0.1, 0.2)])], 200, 100);
        let at = |x: usize, y: usize| field.data[(y * 200 + x) * FIELD..][..4].to_vec();
        assert_eq!(at(100, 80), vec![0.0, 0.0, 0.0, 1.0]);
        assert_eq!(at(150, 20), vec![-1.0, 0.0, 0.0, 0.0]);
        // Two strokes the same way over a pixel do not add up past 1; opposite ones cancel.
        let same = super::field(&vec![stroke(true, 0.2, &[(0.1, 0.5), (0.9, 0.5)]); 2], 200, 100);
        assert_eq!(same.data[(50 * 200 + 100) * FIELD], 1.0);
        let opposite = super::field(&[stroke(true, 0.2, &[(0.1, 0.5), (0.9, 0.5)]), stroke(true, 0.2, &[(0.9, 0.5), (0.1, 0.5)])], 200, 100);
        assert_eq!(opposite.data[(50 * 200 + 100) * FIELD..][..2], [0.0, 0.0]);
        // A bend: each pixel takes the nearer segment's way more.
        let bend = super::field(&[stroke(true, 0.1, &[(0.1, 0.5), (0.5, 0.5), (0.5, 0.95)])], 200, 100);
        let (along, down) = (bend.data[(50 * 200 + 40) * FIELD], bend.data[(80 * 200 + 100) * FIELD + 1]);
        assert!(along > 0.99 && down > 0.99, "{along} {down}");
        // A stroke of one place moves nothing.
        assert!(super::field(&[stroke(true, 0.2, &[(0.5, 0.5), (0.5, 0.5)])], 200, 100).data.iter().all(|v| *v == 0.0));
    }

    /// A grey picture with a white dot at (100, 50).
    fn dotted() -> Pixels {
        let mut data = vec![60u8; 200 * 100 * 3];
        for y in 48..53 {
            for x in 98..103 {
                data[(y * 200 + x) * 3..][..3].copy_from_slice(&[255, 255, 255]);
            }
        }
        Pixels::new(200, 100, 3, data)
    }

    /// The middle of the brightest columns and of the brightest rows of a frame: where the
    /// heavier copy of the dot is.
    fn brightest(frame: &Pixels) -> (usize, usize) {
        // Brightness over the grey ground only: the ground would drown the dot's two copies.
        let value = |x: usize, y: usize| u32::from(frame.data[(y * 200 + x) * 3].saturating_sub(60));
        let middle = |sums: Vec<u32>| {
            let top = *sums.iter().max().unwrap();
            let near: Vec<usize> = (0..sums.len()).filter(|k| sums[*k] * 100 >= top * 97).collect();
            (near.iter().sum::<usize>() as f32 / near.len() as f32).round() as usize
        };
        (middle((0..200).map(|x| (0..100).map(|y| value(x, y)).sum()).collect()), middle((0..100).map(|y| (0..200).map(|x| value(x, y)).sum()).collect()))
    }

    #[test]
    fn a_painted_part_flows_along_its_stroke_and_the_rest_stays_still() {
        let filming = Filming::new(&dotted(), None, settings("paint", 100.0, 50.0), (200, 100)).unwrap()
            .painted(&[stroke(true, 0.3, &[(0.1, 0.5), (0.9, 0.5)])]);
        // 2 s: one cycle of 48 frames; at full strength 12 pixels a cycle. Before the cycle's
        // middle the heavier copy of the dot is behind where it was, after it ahead.
        let (early, late) = (brightest(&filming.frame(14)).0, brightest(&filming.frame(34)).0);
        assert!((96..=99).contains(&early) && (101..=104).contains(&late) && (4..=6).contains(&(late - early)), "{early} {late}");
        // A loop: the frame after the last is the first.
        assert_eq!(filming.frame(48), filming.frame(0));
        // No step jumps, round the cycle's start included: the copy that comes back is faded out.
        let steps: Vec<f64> = (0..48).map(|i| differ(&filming.frame(i), &filming.frame((i + 1) % 48))).collect();
        let mut sorted = steps.clone();
        sorted.sort_by(f64::total_cmp);
        assert!(steps.iter().all(|step| *step < 2.5 * sorted[24]), "{steps:?}");
        // What is not painted never moves.
        let base = dotted();
        for i in [0, 7, 14, 30, 47] {
            let frame = filming.frame(i);
            for (x, y) in [(5, 5), (100, 5), (195, 95), (100, 95)] {
                let at = (y * 200 + x) * 3;
                assert_eq!(frame.data[at..at + 3], base.data[at..at + 3], "{i} {x} {y}");
            }
        }
        // No strength, no motion; another move takes no paint.
        let still = Filming::new(&dotted(), None, settings("paint", 0.0, 50.0), (200, 100)).unwrap().painted(&[stroke(true, 0.3, &[(0.1, 0.5), (0.9, 0.5)])]);
        assert_eq!(still.frame(14), still.frame(34));
        let zoom = Filming::new(&dotted(), None, settings("zoom", 0.0, 50.0), (200, 100)).unwrap().painted(&[stroke(true, 0.3, &[(0.1, 0.5), (0.9, 0.5)])]);
        assert!(zoom.painted.is_none());
    }

    #[test]
    fn a_swaying_part_goes_back_and_forth() {
        let filming = Filming::new(&dotted(), None, settings("paint", 100.0, 50.0), (200, 100)).unwrap()
            .painted(&[stroke(false, 0.3, &[(0.5, 0.2), (0.5, 0.8)])]);
        // 3 pixels each way along the stroke (down), a quarter and three quarters into the cycle.
        let rows: Vec<usize> = [0, 12, 24, 36].iter().map(|i| brightest(&filming.frame(*i)).1).collect();
        assert_eq!(rows, vec![50, 53, 50, 47]);
        // Longer films sway once every 2 s or so: 6 s, three times.
        let mut long = settings("paint", 100.0, 50.0);
        long.seconds = 6;
        let filming = Filming::new(&dotted(), None, long, (200, 100)).unwrap().painted(&[stroke(false, 0.3, &[(0.5, 0.2), (0.5, 0.8)])]);
        assert_eq!(brightest(&filming.frame(12)).1, 53);
        assert_eq!(brightest(&filming.frame(48 + 12)).1, 53);
        assert_eq!(brightest(&filming.frame(48 + 36)).1, 47);
    }

    fn with(moving: &str, overlay: &str, amount: f64, place: &str, seed: u64) -> Settings {
        let mut settings = clean(Some(&json!({"move": moving, "strength": 0, "focus": 50, "seconds": 2, "fps": 24,
                                               "overlay": overlay, "amount": amount, "place": place}))).unwrap();
        settings.seed = seed;
        settings
    }

    fn changed(a: &Pixels, b: &Pixels) -> usize {
        a.data.chunks(3).zip(b.data.chunks(3)).filter(|(p, q)| p.iter().zip(q.iter()).any(|(x, y)| x.abs_diff(*y) > 6)).count()
    }

    #[test]
    fn particles_fall_and_loop() {
        let (picture, depth) = scene(320, 240);
        let size = (320, 240);
        let still = Filming::new(&picture, Some(&depth), with("sway", "none", 100.0, "front", 1), size).unwrap().frame(3);
        // None, or none of them, draws nothing.
        assert_eq!(Filming::new(&picture, Some(&depth), with("sway", "snow", 0.0, "front", 1), size).unwrap().frame(3), still);
        for overlay in ["snow", "rain", "petals", "embers", "dust"] {
            let filming = Filming::new(&picture, Some(&depth), with("sway", overlay, 100.0, "front", 7), size).unwrap();
            let (first, later) = (filming.frame(0), filming.frame(10));
            assert!(changed(&first, &still) > 40, "{overlay}: {}", changed(&first, &still));
            // They move from frame to frame, and the frame after the last is the first.
            assert!(changed(&first, &later) > 20, "{overlay}");
            assert!(differ(&filming.frame(filming.count()), &first) < 0.05, "{overlay}");
            // The same seed, the same particles; another seed, others.
            assert_eq!(Filming::new(&picture, Some(&depth), with("sway", overlay, 100.0, "front", 7), size).unwrap().frame(4), filming.frame(4));
            assert_ne!(Filming::new(&picture, Some(&depth), with("sway", overlay, 100.0, "front", 8), size).unwrap().frame(4), filming.frame(4));
        }
        // More of them, more of the frame covered.
        let few = Filming::new(&picture, Some(&depth), with("zoom", "snow", 20.0, "front", 7), size).unwrap().frame(0);
        let many = Filming::new(&picture, Some(&depth), with("zoom", "snow", 100.0, "front", 7), size).unwrap().frame(0);
        assert!(changed(&many, &still) > 2 * changed(&few, &still));
    }

    #[test]
    fn rain_falls_fast_and_embers_rise() {
        // A dark field so the particles show: where the bright ones are, frame to frame.
        let picture = Pixels::new(100, 100, 3, vec![10; 100 * 100 * 3]);
        let centre = |overlay: &str, i: usize| {
            let filming = Filming::new(&picture, None, with("zoom", overlay, 10.0, "front", 3), (100, 100)).unwrap();
            filming.particles.iter().map(|one| (one.y + one.wraps_y * i as f32 / filming.count() as f32).rem_euclid(1.0)).collect::<Vec<_>>()
        };
        let (rain0, rain1) = (centre("rain", 0), centre("rain", 1));
        let fallen = rain0.iter().zip(&rain1).map(|(a, b)| (b - a).rem_euclid(1.0)).sum::<f32>() / rain0.len() as f32;
        let (ember0, ember1) = (centre("embers", 0), centre("embers", 1));
        let risen = ember0.iter().zip(&ember1).map(|(a, b)| (a - b).rem_euclid(1.0)).sum::<f32>() / ember0.len() as f32;
        assert!(fallen > 0.1 && fallen < 0.3, "{fallen}");
        assert!(risen > 0.02 && risen < 0.06, "{risen}");
        // Seen in the frames: rain is drawn, and slanted streaks are longer than wide.
        let filming = Filming::new(&picture, None, with("zoom", "rain", 100.0, "front", 3), (100, 100)).unwrap();
        assert!(changed(&filming.frame(0), &picture) > 300);
    }

    #[test]
    fn behind_passes_behind_what_is_near() {
        let (picture, depth) = scene(150, 120);
        let still = Filming::new(&picture, Some(&depth), with("sway", "none", 100.0, "front", 1), (150, 120)).unwrap().frame(0);
        let inside = |frame: &Pixels| {
            (40..80).flat_map(|y| (50..100).map(move |x| (x, y))).filter(|(x, y)| {
                let at = (y * 150 + x) * 3;
                (0..3).any(|k| frame.data[at + k].abs_diff(still.data[at + k]) > 6)
            }).count()
        };
        let behind = Filming::new(&picture, Some(&depth), with("sway", "snow", 100.0, "behind", 5), (150, 120)).unwrap().frame(0);
        let front = Filming::new(&picture, Some(&depth), with("sway", "snow", 100.0, "front", 5), (150, 120)).unwrap().frame(0);
        // Behind: none on the near square, but on the field around it.
        assert_eq!(inside(&behind), 0);
        assert!(changed(&behind, &still) > 40);
        assert!(inside(&front) > 20);
        // A plain move has no depth: behind is in front.
        let plain_behind = Filming::new(&picture, Some(&depth), with("zoom", "snow", 100.0, "behind", 5), (150, 120)).unwrap().frame(0);
        let plain_front = Filming::new(&picture, Some(&depth), with("zoom", "snow", 100.0, "front", 5), (150, 120)).unwrap().frame(0);
        assert_eq!(plain_behind, plain_front);
    }

    #[test]
    fn particles_scale_with_the_film() {
        // A preview and its Keep show the same particles at their sizes: the share of the frame
        // they cover stays near the same.
        let flat = |side: u32| Pixels::new(side, side, 3, vec![20; (side * side * 3) as usize]);
        for overlay in ["snow", "rain", "dust"] {
            let share = |side: u32| differ(&Filming::new(&flat(side), None, with("zoom", overlay, 100.0, "front", 9), (side, side)).unwrap().frame(0), &flat(side));
            let (small, large) = (share(160), share(960));
            assert!((small / large - 1.0).abs() < 0.2, "{overlay}: {small} {large}");
        }
    }

    #[test]
    fn particles_come_in_out_of_sight_and_ride_the_camera() {
        let (picture, depth) = scene(200, 150);
        for overlay in ["snow", "rain", "petals", "embers"] {
            let filming = Filming::new(&picture, Some(&depth), with("sway", overlay, 100.0, "front", 4), (200, 150)).unwrap();
            for one in &filming.particles {
                for i in 0..filming.count() {
                    let (a, b) = (filming.position(one, i), filming.position(one, i + 1));
                    // A jump is a wrap: it happens out of sight, past the edges.
                    if (a.1 - b.1).abs() > 75.0 || (a.0 - b.0).abs() > 100.0 {
                        // Past an edge by more than a particle reaches (REACH of the long side).
                        let out = |p: (f32, f32)| p.0 < -11.9 || p.0 > 211.9 || p.1 < -11.9 || p.1 > 161.9;
                        assert!(out(a) && out(b), "{overlay}: {a:?} -> {b:?}");
                    }
                }
            }
        }
        // The camera carries a near particle further than a far one (focus on the far).
        let mut swaying = with("sway", "none", 100.0, "front", 4);
        swaying.strength = 1.0;
        swaying.focus = 0.0;
        let filming = Filming::new(&picture, Some(&depth), swaying, (200, 150)).unwrap();
        let at = |depth: f32| Particle { x: 0.5, y: 0.5, depth, size: 0.5, phase: 0.0, wraps_x: 0.0, wraps_y: 0.0, turn: 1.0 };
        let shift = |depth: f32| (filming.position(&at(depth), 12).0 - filming.position(&at(depth), 0).0).abs();
        assert!(shift(1.0) > 4.0 && shift(1.0) > 4.0 * shift(0.1), "{} {}", shift(1.0), shift(0.1));
    }

    #[test]
    fn particles_lie_over_the_picture_never_add_to_it() {
        // On a mid grey, a crowd of flakes never shines past their own colour: each is laid over
        // what is under it, and where they overlap their cover adds up, so nothing shows twice.
        let grey = Pixels::new(300, 300, 3, vec![128; 300 * 300 * 3]);
        for (overlay, most) in [("snow", [248, 250, 255]), ("rain", [205, 218, 243]), ("embers", [255, 141, 128])] {
            let filming = Filming::new(&grey, None, with("zoom", overlay, 100.0, "front", 2), (300, 300)).unwrap();
            for i in [0, 9, 20] {
                let frame = filming.frame(i);
                for (k, most) in most.iter().enumerate() {
                    let top = frame.data.iter().skip(k).step_by(3).max().unwrap();
                    assert!(i32::from(*top) <= (*most).max(128) + 1, "{overlay} {i} channel {k}: {top}");
                }
            }
        }
    }

    #[test]
    fn large_flakes_have_soft_edges() {
        let mut sheet = Mat::new(40, 40, 4);
        draw(&mut sheet, 20.0, 20.0, [1.0; 3], 1.0, Shape::Disc(6.0));
        let partial = sheet.data.chunks(4).filter(|p| p[3] > 0.05 && p[3] < 0.95).count();
        let full = sheet.data.chunks(4).filter(|p| p[3] >= 0.95).count();
        assert!(partial > 80 && full > 40, "{partial} {full}");
        // Its weight is its area.
        let weight: f32 = sheet.data.chunks(4).map(|p| p[3]).sum();
        assert!((weight / (std::f32::consts::PI * 36.0) - 1.0).abs() < 0.1, "{weight}");
    }

    #[test]
    fn no_frame_reads_past_the_picture() {
        // The frame is overscanned so far that no move at full strength reaches past an edge.
        let (picture, depth) = scene(120, 80);
        for moving in ["push", "orbit", "sway", "zoom", "pan"] {
            for focus in [0.0, 50.0, 100.0] {
                let filming = Filming::new(&picture, Some(&depth), settings(moving, 100.0, focus), (120, 80)).unwrap();
                for i in 0..filming.count() {
                    for d in [0.0f32, 1.0] {
                        let relative = if filming.settings.moving.by_depth() { d - filming.settings.focus } else { 1.0 };
                        let (scale, dx, dy) = filming.placed(filming.camera(i), relative);
                        for (px, py) in [(0.0, 0.0), (120.0, 80.0), (0.0, 80.0), (120.0, 0.0)] {
                            let q = ((px - 60.0 - dx) / scale + 60.0, (py - 40.0 - dy) / scale + 40.0);
                            assert!((-0.01..=120.01).contains(&q.0) && (-0.01..=80.01).contains(&q.1), "{moving} {focus} {i}: {q:?}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn soft_layer_edges_blend_back_to_the_picture() {
        // A depth ramp crosses every band with soft edges: still, the layers add up to the picture.
        let (w, h) = (96usize, 32usize);
        let data: Vec<u8> = (0..w * h).flat_map(|i| { let x = (i % w) as u8; [x * 2, 200 - x, 40 + x] }).collect();
        let picture = Pixels::new(w as u32, h as u32, 3, data);
        let depth = Mat { w, h, c: 1, data: (0..w * h).map(|i| (i % w) as f32 / (w - 1) as f32).collect() };
        let filming = Filming::new(&picture, Some(&depth), settings("sway", 0.0, 50.0), (w as u32, h as u32)).unwrap();
        let frame = filming.frame(5);
        let worst = frame.data.iter().zip(&picture.data).map(|(a, b)| (i32::from(*a) - i32::from(*b)).abs()).max().unwrap();
        assert!(worst <= 3, "{worst}");
    }

    #[test]
    fn depth_inside_a_layer_still_moves_smoothly() {
        // Depth rises left to right (a floor, a wall); two thin dark lines lie in one depth band
        // (0.25..0.375). Each pixel moves by its own depth, not the layer as a block: the line
        // farther right moves further.
        let (w, h) = (512usize, 8usize);
        let data: Vec<u8> = (0..w * h).flat_map(|i| if [135, 180].contains(&(i % w)) { [10, 10, 10] } else { [200, 190, 180] }).collect();
        let picture = Pixels::new(w as u32, h as u32, 3, data);
        let depth = Mat { w, h, c: 1, data: (0..w * h).map(|i| (i % w) as f32 / (w - 1) as f32).collect() };
        let filming = Filming::new(&picture, Some(&depth), settings("sway", 100.0, 0.0), (w as u32, h as u32)).unwrap();
        let line = |frame: &Pixels, around: usize| {
            let (mut sum, mut weight) = (0.0f32, 0.0f32);
            for x in around - 12..around + 12 {
                let dark = 200.0 - f32::from(frame.data[(4 * w + x) * 3]);
                sum += x as f32 * dark.max(0.0);
                weight += dark.max(0.0);
            }
            sum / weight
        };
        let (a, b) = (filming.frame(0), filming.frame(12));
        let (near, far) = ((line(&b, 135) - line(&a, 135)).abs(), (line(&b, 180) - line(&a, 180)).abs());
        assert!(far > near + 1.0, "{near} {far}");
    }

    #[test]
    fn push_grows_the_near_more_than_the_far() {
        let (picture, depth) = scene(120, 80);
        let filming = Filming::new(&picture, Some(&depth), settings("push", 100.0, 0.0), (120, 80)).unwrap();
        let share = |f: &Pixels| f.data.chunks(3).filter(|p| p[0] > 160 && p[1] < 80).count();
        let (start, deep) = (share(&filming.frame(0)), share(&filming.frame(24)));
        // The far field grows by 1.13 at most, the near square by 1.23: its area by more than 1.4.
        assert!(deep as f32 > start as f32 * 1.4, "{start} -> {deep}");
    }

    #[test]
    fn plain_moves_need_no_depth_and_depth_moves_do() {
        let (picture, _) = scene(64, 48);
        assert!(Filming::new(&picture, None, settings("zoom", 50.0, 70.0), (64, 48)).is_ok());
        assert!(Filming::new(&picture, None, settings("pan", 50.0, 70.0), (32, 24)).is_ok());
        for moving in ["push", "orbit", "sway"] {
            assert_eq!(Filming::new(&picture, None, settings(moving, 50.0, 70.0), (64, 48)).err(), Some(NO_DEPTH.to_string()));
        }
        // Zoom in: the middle grows, still centred.
        let (picture, depth) = scene(120, 80);
        let filming = Filming::new(&picture, Some(&depth), settings("zoom", 100.0, 70.0), (60, 40)).unwrap();
        let (a, b) = (filming.frame(0), filming.frame(24));
        assert_eq!((a.width, a.height), (60, 40));
        let (ca, cb) = (red_centre(&a), red_centre(&b));
        assert!((ca.0 - cb.0).abs() < 1.0 && (ca.1 - cb.1).abs() < 1.0);
    }
}
