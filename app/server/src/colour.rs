//! Fix's Colour (ROADMAP 369, colouring old photos): a black and white photo coloured by the
//! engine's DDColor (nyxdiffusion/colour.py, POST /worker/colour), then mixed with the photo by
//! the strength chosen here: 0 leaves it as it was, 1 is the model's colours, up to 1.5 pushes
//! them further. The photo's alpha is kept.
//!
//! The engine's answer for the last version and model asked for is kept in memory, so moving
//! the strength does not ask the graphics card again.
//!
//! Two more ways (`way`), for line art, need no colouring model (lineart.rs): `strokes`, a few
//! strokes of colour that fill the areas they are in; and `picture`, the colours of a variant
//! an edit model made of this picture after another one, laid under the picture's own lines.

use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use crate::lineart::Scribbles;
use crate::pictures::Pixels;

pub const STRENGTH: (f64, f64) = (0.0, 1.5);
pub const USUAL_STRENGTH: f64 = 1.0;
pub const NO_MODEL: &str =
    "There is no colouring model on disk: put a DDColor file (ddcolor_modelscope.pth) in the models' colorization folder.";
pub const NO_STRENGTH: &str = "The strength of the colours is from 0 to 1.5.";

/// What was asked: the model's file (empty: the engine's first) and the strength.
#[derive(Clone, Debug, PartialEq)]
pub struct Colour {
    pub model: String,
    pub strength: f64,
}

impl Colour {
    pub fn wire(&self) -> Value {
        json!({"model": self.model, "strength": self.strength})
    }
}

/// Where the colours come from.
#[derive(Clone, Debug, PartialEq)]
pub enum Way {
    Model,
    Strokes(Scribbles),
    /// A variant of this picture, and whether the picture's own lines are drawn over it.
    Picture { variant: String, lines: bool },
}

pub const NO_WAY: &str = "Colorize works by model, strokes or picture.";
pub const NO_OWN_LINES: &str = "Keeping the lines is on or off.";
pub const NO_VARIANT: &str = "That variant is no longer there. Make the variants again.";

/// The way of the settings sent as `colour`; the model's when it is not said.
pub fn way(given: Option<&Value>) -> Result<Way, &'static str> {
    let Some(given) = given.and_then(Value::as_object) else { return Ok(Way::Model) };
    match given.get("way") {
        None | Some(Value::Null) => Ok(Way::Model),
        Some(way) => match way.as_str() {
            Some("model") => Ok(Way::Model),
            Some("strokes") => Scribbles::clean(given).map(Way::Strokes),
            Some("picture") => {
                let lines = match given.get("own_lines") {
                    None | Some(Value::Null) => true,
                    Some(value) => value.as_bool().ok_or(NO_OWN_LINES)?,
                };
                let variant = given.get("variant").and_then(Value::as_str).filter(|id| !id.is_empty()).ok_or(NO_VARIANT)?;
                Ok(Way::Picture { variant: variant.to_string(), lines })
            }
            _ => Err(NO_WAY),
        },
    }
}

/// The settings sent as `colour`: {model, strength}, each optional.
pub fn clean(given: Option<&Value>) -> Result<Colour, &'static str> {
    let empty = Map::new();
    let given = match given {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(given)) => given,
        Some(_) => return Err(NO_STRENGTH),
    };
    let model = match given.get("model") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(name)) if name.len() <= 260 && !name.contains(['/', '\\']) => name.clone(),
        Some(_) => return Err("There is no such colouring model."),
    };
    let strength = match given.get("strength") {
        None | Some(Value::Null) => USUAL_STRENGTH,
        Some(value) => match value.as_f64() {
            Some(strength) if strength.is_finite() && (STRENGTH.0..=STRENGTH.1).contains(&strength) && !value.is_boolean() => strength,
            _ => return Err(NO_STRENGTH),
        },
    };
    Ok(Colour { model, strength })
}

/// The photo mixed with its coloured copy: photo + (coloured − photo) × strength, per channel,
/// rounded and held to 0..255. The two are the same size, three channels each.
pub fn mixed(photo: &Pixels, coloured: &Pixels, strength: f64) -> Pixels {
    debug_assert_eq!((photo.width, photo.height, photo.channels), (coloured.width, coloured.height, 3));
    let data = photo
        .data
        .iter()
        .zip(&coloured.data)
        .map(|(&own, &made)| {
            let own = f64::from(own);
            (own + (f64::from(made) - own) * strength).round().clamp(0.0, 255.0) as u8
        })
        .collect();
    Pixels::new(photo.width, photo.height, 3, data)
}

/// The engine's coloured copy of the last (version, model) asked for.
type Kept = Option<(String, String, Arc<Pixels>)>;
static KEPT: Mutex<Kept> = Mutex::new(None);

pub fn kept(source: &str, model: &str) -> Option<Arc<Pixels>> {
    let kept = KEPT.lock().ok()?;
    kept.as_ref().filter(|(id, name, _)| id == source && name == model).map(|(_, _, picture)| picture.clone())
}

pub fn keep(source: &str, model: &str, picture: Arc<Pixels>) {
    if let Ok(mut kept) = KEPT.lock() {
        *kept = Some((source.to_string(), model.to_string(), picture));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_settings_are_cleaned() {
        assert_eq!(clean(None), Ok(Colour { model: String::new(), strength: 1.0 }));
        assert_eq!(clean(Some(&json!({"model": "ddcolor_modelscope.pth", "strength": 0.4}))), Ok(Colour { model: "ddcolor_modelscope.pth".into(), strength: 0.4 }));
        assert_eq!(clean(Some(&json!({"strength": 0}))).map(|c| c.strength), Ok(0.0));
        assert_eq!(clean(Some(&json!({"strength": 1.5}))).map(|c| c.strength), Ok(1.5));
        for wrong in [json!({"strength": 1.51}), json!({"strength": -0.01}), json!({"strength": "1"}), json!({"strength": true}), json!(3)] {
            assert_eq!(clean(Some(&wrong)), Err(NO_STRENGTH), "{wrong}");
        }
        for wrong in [json!({"model": "../x.pth"}), json!({"model": "a\\b.pth"}), json!({"model": 3}), json!({"model": "x".repeat(261)})] {
            assert_eq!(clean(Some(&wrong)), Err("There is no such colouring model."), "{wrong}");
        }
        assert_eq!(clean(Some(&json!({"model": null, "strength": null}))), Ok(Colour { model: String::new(), strength: 1.0 }));
        assert_eq!(Colour { model: "m".into(), strength: 0.5 }.wire(), json!({"model": "m", "strength": 0.5}));
    }

    #[test]
    fn the_ways_are_cleaned() {
        assert_eq!(way(None), Ok(Way::Model));
        assert_eq!(way(Some(&json!({"strength": 1}))), Ok(Way::Model));
        assert_eq!(way(Some(&json!({"way": "model"}))), Ok(Way::Model));
        assert!(matches!(way(Some(&json!({"way": "strokes", "gap": 3}))), Ok(Way::Strokes(made)) if made.gap == 3.0));
        assert_eq!(way(Some(&json!({"way": "strokes", "gap": 99}))), Err(crate::lineart::NO_GAP));
        assert_eq!(way(Some(&json!({"way": "picture", "variant": "v1"}))), Ok(Way::Picture { variant: "v1".into(), lines: true }));
        assert_eq!(way(Some(&json!({"way": "picture", "variant": "v1", "own_lines": false}))), Ok(Way::Picture { variant: "v1".into(), lines: false }));
        assert_eq!(way(Some(&json!({"way": "picture", "variant": "v1", "own_lines": 1}))), Err(NO_OWN_LINES));
        assert_eq!(way(Some(&json!({"way": "picture"}))), Err(NO_VARIANT));
        for wrong in [json!("flood"), json!(3), json!(true)] {
            assert_eq!(way(Some(&json!({"way": wrong}))), Err(NO_WAY));
        }
    }

    #[test]
    fn the_mix_goes_from_the_photo_to_the_colours_and_past_them() {
        let photo = Pixels::new(2, 1, 3, vec![100, 100, 100, 0, 255, 10]);
        let coloured = Pixels::new(2, 1, 3, vec![160, 100, 40, 255, 0, 11]);
        assert_eq!(mixed(&photo, &coloured, 0.0).data, photo.data);
        assert_eq!(mixed(&photo, &coloured, 1.0).data, coloured.data);
        assert_eq!(mixed(&photo, &coloured, 0.5).data, vec![130, 100, 70, 128, 128, 11]);
        // Past the colours, held to 0..255.
        assert_eq!(mixed(&photo, &coloured, 1.5).data, vec![190, 100, 10, 255, 0, 12]);
        let made = mixed(&photo, &coloured, 0.25);
        assert_eq!((made.width, made.height, made.channels), (2, 1, 3));
    }

    #[test]
    fn only_the_last_asked_for_is_kept() {
        let one = Arc::new(Pixels::new(1, 1, 3, vec![1, 2, 3]));
        keep("v1", "a.pth", one.clone());
        assert_eq!(kept("v1", "a.pth").map(|p| p.data.clone()), Some(vec![1, 2, 3]));
        assert!(kept("v1", "b.pth").is_none() && kept("v2", "a.pth").is_none());
        keep("v2", "a.pth", Arc::new(Pixels::new(1, 1, 3, vec![4, 5, 6])));
        assert!(kept("v1", "a.pth").is_none());
        assert_eq!(kept("v2", "a.pth").map(|p| p.data.clone()), Some(vec![4, 5, 6]));
    }
}
