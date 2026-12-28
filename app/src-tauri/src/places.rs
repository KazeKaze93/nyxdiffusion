//! Where everything is. The app is portable, as ComfyUI and reForge are: what it makes and keeps
//! lives beside it, in one root folder.
//!
//! - code: the Python package, the page and the rest the engine loads (the repository while
//!   developing, the install folder once installed);
//! - root: settings.toml and the folders below (NYXDIFFUSION_ROOT names another one). On
//!   Linux the install folder cannot be written (an AppImage is mounted read-only, a .deb puts
//!   it under /usr), so the root is $XDG_DATA_HOME/NyxDiffusion, ~/.local/share by default;
//! - library: `Library` of the root, or the folder it was moved to.

use std::path::{Path, PathBuf};

pub struct Places {
    pub root: PathBuf,
    pub code: PathBuf,
    pub library: PathBuf,
    /// The library was moved, and is not where it was moved to (nyxd_server::moving): nothing is
    /// started or made then; `library` is the place it is missing from.
    pub gone: bool,
    pub engine: PathBuf,
    pub logs: PathBuf,
    pub settings: PathBuf,
}

/// A path without Windows' verbatim prefix (\\?\C:\... or \\?\UNC\server\...), which Tauri's
/// resource folder carries: Python, ComfyUI and a junction to it do not take that form.
fn plain(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path
    }
}

/// Where in the resource folder the code lies. The build puts the resources beside the program it
/// makes, and without the `.exe` the program `nyxdiffusion` and the package's folder are one name.
pub const CODE: &str = if cfg!(target_os = "linux") { "code" } else { "" };
/// The name of the uv the app ships, in uv/.
pub const UV: &str = if cfg!(windows) { "uv.exe" } else { "uv" };
/// The lock of the own Python for this system: Windows and Linux each have their own.
pub const PYTHON_LOCK: &str = if cfg!(windows) { "python.lock" } else { "python-linux.lock" };
/// The same packages with torch for the processor alone.
pub const PYTHON_CPU_LOCK: &str = if cfg!(windows) { "python-cpu.lock" } else { "python-cpu-linux.lock" };

/// $XDG_DATA_HOME/NyxDiffusion, or ~/.local/share/NyxDiffusion when it is not set (or not an
/// absolute path, which the XDG rules say to ignore).
fn data_home(xdg: Option<std::ffi::OsString>, home: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let base = match xdg.map(PathBuf::from) {
        Some(path) if path.is_absolute() => path,
        _ => PathBuf::from(home.filter(|home| !home.is_empty())?).join(".local").join("share"),
    };
    Some(base.join("NyxDiffusion"))
}

impl Places {
    pub fn find(resource_dir: Option<PathBuf>) -> Places {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf))
            .unwrap_or_else(|| PathBuf::from("."));
        let code = if cfg!(debug_assertions) {
            // app/src-tauri -> the repository
            let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
            manifest
                .parent()
                .and_then(Path::parent)
                .map(Path::to_path_buf)
                .unwrap_or(manifest)
        } else {
            resource_dir.map(|folder| if CODE.is_empty() { plain(folder) } else { plain(folder).join(CODE) }).unwrap_or_else(|| exe_dir.clone())
        };
        let root = match std::env::var_os("NYXDIFFUSION_ROOT") {
            Some(value) if !value.is_empty() => PathBuf::from(value),
            _ if cfg!(debug_assertions) => code.clone(),
            _ if cfg!(windows) => exe_dir,
            _ => data_home(std::env::var_os("XDG_DATA_HOME"), std::env::var_os("HOME")).unwrap_or(exe_dir),
        };
        let (library, gone) = match nyxd_server::moving::find(&root) {
            nyxd_server::moving::Found::Here(folder) => (folder, false),
            nyxd_server::moving::Found::Gone(folder) => (folder.unwrap_or_else(|| root.join("Library")), true),
        };
        Places {
            library,
            gone,
            engine: root.join("Engine"),
            logs: root.join("Logs"),
            settings: root.join("settings.toml"),
            code,
            root,
        }
    }

    pub fn make(&self) {
        for folder in [&self.library, &self.engine, &self.logs].into_iter().skip(self.gone.into()) {
            let _ = std::fs::create_dir_all(folder);
        }
    }

    /// The folder for models offered to somebody who has none: beside the library's usual place,
    /// where neither an update nor the uninstaller deletes anything.
    pub fn new_models(&self) -> PathBuf {
        self.root.join("Models")
    }

    /// Packs of cards put in by hand.
    pub fn styles(&self) -> PathBuf {
        self.library.join("styles")
    }

    /// Where the models of the tools and a copy of the Style Grid's folder are kept.
    pub fn tool_folders(&self) -> crate::detect::ToolFolders {
        crate::detect::ToolFolders {
            preprocessors: self.engine.join("preprocessors"),
            textfix: self.engine.join("textfix"),
            style_grid: self.library.join("style_grid"),
            model_paths: self.engine.join("extra_model_paths.yaml"),
        }
    }

    pub fn own_engine(&self) -> PathBuf {
        self.code.join("nyxdiffusion").join("engine.py")
    }

    /// The copy of ComfyUI's core the own engine runs on: core/ beside the code once installed
    /// (app/scripts/core.mjs makes it), Engine/comfyui of the repository while developing.
    pub fn core(&self) -> Option<PathBuf> {
        [self.code.join("core"), self.code.join("Engine").join("comfyui")]
            .into_iter()
            .find(|folder| folder.join("nodes.py").is_file() && folder.join("comfy").is_dir())
    }

    /// The uv the app ships: uv/ beside the code once installed (app/scripts/uv.mjs puts it
    /// there for the build), app/uv of the repository while developing.
    pub fn uv(&self) -> Option<PathBuf> {
        [self.code.join("uv").join(UV), self.code.join("app").join("uv").join(UV)]
            .into_iter()
            .find(|path| path.is_file())
    }

    /// The lock of the own Python's packages (app/python): for the graphics card or for the
    /// processor.
    pub fn python_lock(&self, processor: bool) -> Option<PathBuf> {
        let name = if processor { PYTHON_CPU_LOCK } else { PYTHON_LOCK };
        [self.code.join(name), self.code.join("app").join("python").join(name)]
            .into_iter()
            .find(|path| path.is_file())
    }

    pub fn engine_log(&self) -> PathBuf {
        self.logs.join("engine.log")
    }

    pub fn pictures(&self) -> PathBuf {
        self.library.join("images")
    }

    /// One line in Logs/shell.log: what the shell itself did, for when something goes wrong.
    pub fn note(&self, what: &str) {
        use std::io::Write;
        let seconds = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|time| time.as_secs())
            .unwrap_or(0);
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.logs.join("shell.log"))
        {
            let _ = writeln!(file, "{seconds} {what}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_locks_are_in_the_repository_and_differ() {
        let code = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..");
        let texts: Vec<String> = [PYTHON_LOCK, PYTHON_CPU_LOCK].iter().map(|name| std::fs::read_to_string(code.join("app").join("python").join(name)).unwrap()).collect();
        assert!(texts[0].contains("+cu") && !texts[0].contains("+cpu"));
        assert!(texts[1].contains("+cpu") && !texts[1].contains("+cu1"));
    }

    /// [LINUX-002] The Linux list of what is shipped replaces the Windows one name by name: what is
    /// added to one must be in the other, and there nothing may lie beside the program itself, whose
    /// name the package's folder has.
    #[test]
    fn linux_ships_what_windows_does_in_a_folder_of_its_own() {
        let read = |name: &str| -> serde_json::Map<String, serde_json::Value> {
            let text = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(name)).unwrap();
            serde_json::from_str::<serde_json::Value>(&text).unwrap()["bundle"]["resources"].as_object().unwrap().clone()
        };
        let (windows, linux) = (read("tauri.conf.json"), read("tauri.linux.conf.json"));
        for (from, to) in &windows {
            let there = linux.get(from).unwrap_or_else(|| panic!("{from} is not in the Linux list"));
            assert!(there.is_null() || there.as_str() == Some(&format!("code/{}", to.as_str().unwrap())), "{from}: {there}");
        }
        for (from, to) in linux.iter().filter(|(_, to)| !to.is_null()) {
            assert!(to.as_str().unwrap().starts_with("code/"), "{from}: {to}");
        }
        let shipped = |name: &str| linux.values().any(|to| to.as_str() == Some(&format!("code/{name}")));
        assert!(shipped("uv/uv") && shipped("python-linux.lock") && shipped("python-cpu-linux.lock"));
    }

    #[test]
    fn data_home_follows_xdg() {
        let home = std::env::temp_dir().join("home-of-someone");
        let xdg = std::env::temp_dir().join("xdg-data");
        assert_eq!(data_home(None, Some(home.clone().into())), Some(home.join(".local").join("share").join("NyxDiffusion")));
        assert_eq!(data_home(Some(xdg.clone().into()), Some(home.clone().into())), Some(xdg.join("NyxDiffusion")));
        // A relative XDG_DATA_HOME is ignored, as the XDG rules say.
        assert_eq!(data_home(Some("relative".into()), Some(home.clone().into())), Some(home.join(".local").join("share").join("NyxDiffusion")));
        assert_eq!(data_home(None, None), None);
        assert_eq!(data_home(None, Some("".into())), None);
    }
}
