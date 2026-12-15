//! settings.toml in the root: the port of the engine and where the models are. The one place
//! where folders are resolved; the engine is given what it says.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const DEFAULT_PORT: u16 = 8190;
pub const STABILITY_MATRIX: &str = "stability-matrix";
pub const COMFYUI: &str = "comfyui";

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct Settings {
    pub engine: EngineSettings,
    pub models: ModelSettings,
    pub updates: UpdateSettings,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct UpdateSettings {
    /// Whether to look for a new version a little after the start (src/update.rs).
    pub look: bool,
}

impl Default for UpdateSettings {
    fn default() -> Self {
        UpdateSettings { look: true }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct EngineSettings {
    /// The port the page is served on. The page keeps its own small settings per address, so a
    /// fixed port keeps them; a taken one is replaced by a free one for that run.
    pub port: u16,
    /// Only read, from a settings file of a version that ran on a ComfyUI install: that install
    /// (see `migrated`). Never written.
    #[serde(skip_serializing)]
    pub comfyui: String,
}

impl Default for EngineSettings {
    fn default() -> Self {
        EngineSettings { port: DEFAULT_PORT, comfyui: String::new() }
    }
}

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct ModelSettings {
    /// How `root` is laid out: "stability-matrix" (StableDiffusion, Lora, ...) or "comfyui"
    /// (ComfyUI's models/: checkpoints, loras, ...).
    pub layout: String,
    /// The folder of models.
    pub root: String,
}

impl Settings {
    /// Whether the models folder is set and there.
    pub fn has_models(&self) -> bool {
        (self.models.layout == STABILITY_MATRIX || self.models.layout == COMFYUI)
            && !self.models.root.is_empty()
            && Path::new(&self.models.root).is_dir()
    }

    /// A settings file of a version that ran on a ComfyUI install, made into this version's:
    /// with no models folder of its own, that install's models/ is the models folder. Gives the
    /// install too, whose Style Grid and tool models are then copied once; None when the file
    /// names none.
    pub fn migrated(mut self) -> (Settings, Option<PathBuf>) {
        let install = self.engine.comfyui.trim().to_string();
        self.engine.comfyui.clear();
        if install.is_empty() {
            return (self, None);
        }
        if self.models.layout != STABILITY_MATRIX || self.models.root.is_empty() {
            self.models.layout = COMFYUI.into();
            self.models.root = PathBuf::from(&install).join("models").to_string_lossy().into_owned();
        }
        (self, Some(PathBuf::from(install)))
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_old_file_takes_its_comfyuis_models() {
        let old: Settings = toml::from_str("[engine]
kind = 'own'
python = 'comfyui'
comfyui = 'D:/ComfyUI'
port = 8191
").unwrap();
        let (new, install) = old.migrated();
        assert_eq!(install, Some(PathBuf::from("D:/ComfyUI")));
        assert_eq!((new.models.layout.as_str(), new.engine.port), (COMFYUI, 8191));
        assert_eq!(PathBuf::from(&new.models.root), PathBuf::from("D:/ComfyUI").join("models"));
        let written = toml::to_string_pretty(&new).unwrap();
        assert!(!written.contains("comfyui ="), "the install is not written back: {written}");
        // A Stability Matrix folder set beside the install stays the models folder.
        let both: Settings = toml::from_str("[engine]
comfyui = 'D:/ComfyUI'
[models]
layout = 'stability-matrix'
root = 'D:/Models'
").unwrap();
        let (kept, install) = both.migrated();
        assert_eq!((kept.models.layout.as_str(), kept.models.root.as_str()), (STABILITY_MATRIX, "D:/Models"));
        assert!(install.is_some());
        assert_eq!(Settings::default().migrated().1, None);
    }

    #[test]
    fn the_look_for_updates_is_on_unless_switched_off() {
        assert!(Settings::default().updates.look);
        // A file from before updates: on.
        let old: Settings = toml::from_str("[engine]\nport = 8190\n").unwrap();
        assert!(old.updates.look);
        let off: Settings = toml::from_str("[updates]\nlook = false\n").unwrap();
        assert!(!off.updates.look);
        let dir = std::env::temp_dir().join(format!("nyxd-settings-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.toml");
        save(&path, &off).unwrap();
        assert!(!load(&path).unwrap().updates.look);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
