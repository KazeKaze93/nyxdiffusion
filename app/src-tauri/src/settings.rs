//! settings.toml in the root: which ComfyUI runs as the engine, on which port, and where the
//! models are. The one place where folders are resolved; the engine is given what it says.

use serde::{Deserialize, Serialize};
use std::path::Path;

pub const DEFAULT_PORT: u16 = 8190;
pub const OWN: &str = "own";
pub const COMFYUI: &str = "comfyui";

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct Settings {
    pub engine: EngineSettings,
    pub models: ModelSettings,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct EngineSettings {
    /// "own": NyxDiffusion's own engine (nyxdiffusion/engine.py) on the copy of ComfyUI's core
    /// the app ships. "comfyui": the whole of that ComfyUI started with NyxDiffusion's page
    /// (nyxdiffusion/standalone.py), as before the own engine.
    pub kind: String,
    /// The ComfyUI folder (the one with main.py) whose Python runs the engine and whose models
    /// it uses.
    pub comfyui: String,
    /// The port the page is served on. The page keeps its own small settings per address, so a
    /// fixed port keeps them; a taken one is replaced by a free one for that run.
    pub port: u16,
}

impl Default for EngineSettings {
    fn default() -> Self {
        EngineSettings { kind: OWN.to_string(), comfyui: String::new(), port: DEFAULT_PORT }
    }
}

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct ModelSettings {
    /// "comfyui": the models that ComfyUI has, as it has them. "stability-matrix": also the
    /// folder in `root`, laid out as Stability Matrix's shared models.
    pub layout: String,
    pub root: String,
}

pub fn load(path: &Path) -> Option<Settings> {
    let text = std::fs::read_to_string(path).ok()?;
    toml::from_str(&text).ok()
}

pub fn save(path: &Path, settings: &Settings) -> Result<(), String> {
    let text = toml::to_string_pretty(settings).map_err(|error| error.to_string())?;
    let head = "# NyxDiffusion's settings. The app writes this file; it can be edited while the app is closed.\n";
    std::fs::write(path, format!("{head}{text}")).map_err(|error| error.to_string())
}
