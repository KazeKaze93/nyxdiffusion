//! Where everything is. The app is portable, as ComfyUI and reForge are: what it makes and keeps
//! lives beside it, in one root folder.
//!
//! - code: the Python package, the page and the rest the engine loads (the repository while
//!   developing, the install folder once installed);
//! - root: settings.toml and the folders below (NYXDIFFUSION_ROOT names another one).

use std::path::{Path, PathBuf};

pub struct Places {
    pub root: PathBuf,
    pub code: PathBuf,
    pub library: PathBuf,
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
            resource_dir.map(plain).unwrap_or_else(|| exe_dir.clone())
        };
        let root = match std::env::var_os("NYXDIFFUSION_ROOT") {
            Some(value) if !value.is_empty() => PathBuf::from(value),
            _ if cfg!(debug_assertions) => code.clone(),
            _ => exe_dir,
        };
        Places {
            library: root.join("Library"),
            engine: root.join("Engine"),
            logs: root.join("Logs"),
            settings: root.join("settings.toml"),
            code,
            root,
        }
    }

    pub fn make(&self) {
        for folder in [&self.library, &self.engine, &self.logs] {
            let _ = std::fs::create_dir_all(folder);
        }
    }

    pub fn standalone(&self) -> PathBuf {
        self.code.join("nyxdiffusion").join("standalone.py")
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
        [self.code.join("uv").join("uv.exe"), self.code.join("app").join("uv").join("uv.exe")]
            .into_iter()
            .find(|path| path.is_file())
    }

    /// The lock of the own Python's packages (app/python/python.lock).
    pub fn python_lock(&self) -> Option<PathBuf> {
        [self.code.join("python.lock"), self.code.join("app").join("python").join("python.lock")]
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
