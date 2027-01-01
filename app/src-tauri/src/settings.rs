//! settings.toml in the root: the port of the engine and where the models are. The one place
//! where folders are resolved; the engine is given what it says.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const DEFAULT_PORT: u16 = 8190;
pub const STABILITY_MATRIX: &str = "stability-matrix";
pub const COMFYUI: &str = "comfyui";
pub const WEBUI: &str = "webui";
/// `engine.device`: the engine always runs on the processor. Anything else: on the NVIDIA card
/// where there is one, on the processor where there is none.
pub const PROCESSOR: &str = "processor";
pub const AUTO: &str = "auto";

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
    /// Whether to look for a new version a little after the start and once a day (src/update.rs).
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
    /// What the engine runs on: "auto" or "processor".
    pub device: String,
    /// From a settings file of a version that ran on a ComfyUI install: that install (see
    /// `migrated`). Kept in the file until what it had is copied, never written anew.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub comfyui: String,
}

impl Default for EngineSettings {
    fn default() -> Self {
        EngineSettings { port: DEFAULT_PORT, device: AUTO.into(), comfyui: String::new() }
    }
}

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct ModelSettings {
    /// How `root` is laid out: "stability-matrix" (StableDiffusion, Lora, ...), "comfyui"
    /// (ComfyUI's models/: checkpoints, loras, ...) or "webui" (the models/ of A1111, Forge or
    /// reForge: Stable-diffusion, Lora, ...).
    pub layout: String,
    /// The folder of models.
    pub root: String,
}

impl Settings {
    /// Whether the engine runs on the processor: asked for, or no NVIDIA card in this machine.
    pub fn on_processor(&self, nvidia: bool) -> bool {
        !nvidia || self.engine.device.trim().eq_ignore_ascii_case(PROCESSOR)
    }

    /// Whether the models folder is set and there.
    pub fn has_models(&self) -> bool {
        [STABILITY_MATRIX, COMFYUI, WEBUI].contains(&self.models.layout.as_str())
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
        if ![STABILITY_MATRIX, WEBUI].contains(&self.models.layout.as_str()) || self.models.root.is_empty() {
            self.models.layout = COMFYUI.into();
            self.models.root = PathBuf::from(&install).join("models").to_string_lossy().into_owned();
        }
        (self, Some(PathBuf::from(install)))
    }
}

/// The settings; None when there are none or they cannot be read. A file edited into something
/// that is not TOML is kept beside as settings.toml.damaged, before the next save takes its place.
pub fn load(path: &Path) -> Option<Settings> {
    let raw = read(path).ok()?;
    let text = String::from_utf8_lossy(&raw);
    match toml::from_str(text.trim_start_matches('\u{feff}')) {
        Ok(settings) => Some(settings),
        Err(_) => {
            let _ = std::fs::write(beside(path, "damaged"), &raw);
            None
        }
    }
}

/// The file as it is; one another program holds is mostly free a moment later.
fn read(path: &Path) -> std::io::Result<Vec<u8>> {
    let end = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        match std::fs::read(path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound && std::time::Instant::now() < end => std::thread::sleep(std::time::Duration::from_millis(20)),
            done => return done,
        }
    }
}

/// Whether the file is there and another program lets nobody read it now: what is in it is whole, and
/// nobody writes over it, the set-up page neither.
pub fn is_held(path: &Path) -> bool {
    read(path).is_err_and(|error| error.kind() != std::io::ErrorKind::NotFound)
}

fn beside(path: &Path, more: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{more}"));
    path.with_file_name(name)
}

/// Whether the file is there but cannot be read as settings: then nothing may be written over it
/// by the way, only by the set-up page.
pub fn is_damaged(path: &Path) -> bool {
    path.exists() && load(path).is_none()
}

pub fn save(path: &Path, settings: &Settings) -> Result<(), String> {
    let text = toml::to_string_pretty(settings).map_err(|error| error.to_string())?;
    let head = "# NyxDiffusion's settings. The app writes this file; it can be edited while the app is closed.\n";
    // Whole beside it first: a write that stops half way leaves the old file.
    let fresh = beside(path, "tmp");
    // On the disk before it takes the old one's place, or a power cut leaves an empty file.
    let written = std::fs::File::create(&fresh).and_then(|mut file| {
        std::io::Write::write_all(&mut file, format!("{head}{text}").as_bytes())?;
        file.sync_all()
    });
    written.and_then(|()| std::fs::rename(&fresh, path)).map_err(|error| {
        let _ = std::fs::remove_file(&fresh);
        error.to_string()
    })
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
    fn every_layout_the_setup_writes_is_enough_to_start() {
        let root = std::env::temp_dir().to_string_lossy().into_owned();
        for (layout, enough) in [(STABILITY_MATRIX, true), (COMFYUI, true), (WEBUI, true), ("", false), ("other", false)] {
            let settings = Settings { models: ModelSettings { layout: layout.into(), root: root.clone() }, ..Settings::default() };
            assert_eq!(settings.has_models(), enough, "{layout}");
        }
    }

    #[test]
    fn shell_002_a_settings_file_that_cannot_be_read_is_kept_beside() {
        let dir = std::env::temp_dir().join(format!("nyxd-settings-damaged-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.toml");
        assert!(!is_damaged(&path), "none yet");
        // A Windows path written by hand in double quotes is not TOML.
        let typed = "[engine]\nport = 8200\n[models]\nroot = \"D:\\Models\"\n";
        std::fs::write(&path, typed).unwrap();
        assert!(load(&path).is_none() && is_damaged(&path));
        save(&path, &Settings::default()).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("settings.toml.damaged")).unwrap(), typed);
        assert!(!is_damaged(&path) && !dir.join("settings.toml.tmp").exists());
        // The mark Notepad puts before a file is no damage.
        std::fs::write(&path, "\u{feff}[engine]\nport = 8200\n").unwrap();
        assert_eq!(load(&path).unwrap().engine.port, 8200);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shell_003_the_old_install_stays_in_the_file_until_it_is_copied() {
        let old: Settings = toml::from_str("[engine]\ncomfyui = 'D:/ComfyUI'\n").unwrap();
        let written = toml::to_string_pretty(&old).unwrap();
        let again: Settings = toml::from_str(&written).unwrap();
        assert_eq!(again.migrated().1, Some(PathBuf::from("D:/ComfyUI")), "{written}");
    }

    #[test]
    fn the_processor_when_asked_for_or_when_there_is_no_card() {
        // A file from before the choice, and any word not known: the card where there is one.
        for text in ["[engine]\nport = 8190\n", "", "[engine]\ndevice = 'auto'\n", "[engine]\ndevice = 'gpu?'\n"] {
            let settings: Settings = toml::from_str(text).unwrap();
            assert!(!settings.on_processor(true), "{text}");
            assert!(settings.on_processor(false), "{text}");
        }
        let asked: Settings = toml::from_str("[engine]\ndevice = ' Processor'\n").unwrap();
        assert!(asked.on_processor(true) && asked.on_processor(false));
        assert!(toml::to_string_pretty(&Settings::default()).unwrap().contains("device = \"auto\""));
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
