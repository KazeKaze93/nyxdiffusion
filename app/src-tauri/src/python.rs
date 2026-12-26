//! NyxDiffusion's own Python, in Engine/python: made with the uv the app ships, from the lock
//! the app ships (python.lock), on the first start that needs it, and again only when that lock
//! changes: python-cpu.lock takes its place where the engine runs on the processor
//! (Settings::on_processor), so a change of that makes the venv again. Every package is at the version of the lock, so a ComfyUI's node packs cannot
//! change what the engine runs on.
//!
//! - interpreters/: the Python uv downloads (PYTHON_VERSION);
//! - cache/: what uv downloaded, so a stopped install goes on from there;
//! - venv/: the environment the engine runs in; venv/nyxdiffusion.lock is a copy of the lock
//!   it was made from, written last, so a venv without it is not finished.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use crate::job::Job;

pub const PYTHON_VERSION: &str = "3.12.12";
/// What the first install downloads, said before it starts (the setup page, splash.js, says the
/// same sizes in its own words).
pub const DOWNLOAD_SIZE: &str = "about 3–4 GB";
/// The same with torch for the processor alone.
pub const DOWNLOAD_SIZE_CPU: &str = "about 500 MB";

pub fn download_size(processor: bool) -> &'static str {
    if processor {
        DOWNLOAD_SIZE_CPU
    } else {
        DOWNLOAD_SIZE
    }
}

/// Takes out of a command the variables a Python or a uv installed elsewhere may have left in
/// the user's environment (PYTHONPATH, PYTHONHOME, UV_INDEX_URL, VIRTUAL_ENV, ...): with them the
/// engine would load someone else's modules, or uv would install from somewhere else.
pub fn clean_environment(command: &mut Command) {
    for (name, _) in std::env::vars_os() {
        let upper = name.to_string_lossy().to_ascii_uppercase();
        if upper.starts_with("PYTHON") || upper.starts_with("UV_") || upper == "VIRTUAL_ENV" || upper == "CONDA_PREFIX" {
            command.env_remove(&name);
        }
    }
    command.env("PYTHONNOUSERSITE", "1");
}

pub struct OwnPython {
    folder: PathBuf,
}

impl OwnPython {
    pub fn new(engine: &Path) -> OwnPython {
        OwnPython { folder: engine.join("python") }
    }

    pub fn venv(&self) -> PathBuf {
        self.folder.join("venv")
    }

    pub fn python(&self) -> PathBuf {
        if cfg!(windows) {
            self.venv().join("Scripts").join("python.exe")
        } else {
            self.venv().join("bin").join("python")
        }
    }

    fn stamp(&self) -> PathBuf {
        self.venv().join("nyxdiffusion.lock")
    }

    /// Whether the venv is there and was made from this lock.
    pub fn is_ready(&self, lock: &Path) -> bool {
        let (Ok(wanted), Ok(made)) = (std::fs::read(lock), std::fs::read(self.stamp())) else { return false };
        self.has_interpreter() && wanted == made
    }

    /// Whether the venv's own python can start: the interpreter it was made from (`home` in
    /// pyvenv.cfg, a whole path) is where it was. It is not after the app's folder was moved.
    fn has_interpreter(&self) -> bool {
        let config = std::fs::read_to_string(self.venv().join("pyvenv.cfg")).unwrap_or_default();
        let home = config.lines().find_map(|line| line.split_once('=').filter(|(name, _)| name.trim() == "home").map(|(_, home)| home.trim()));
        self.python().is_file() && home.is_some_and(|home| Path::new(home).is_dir())
    }

    /// Make the venv from the lock: the interpreter, the venv, then every package of the lock
    /// (packages the lock does not name are taken out). Each line uv writes goes to `say`; each
    /// process is put in `job`, so stopping the engine stops the install too.
    pub fn make(&self, uv: &Path, lock: &Path, job: Option<&Arc<Job>>, say: &(dyn Fn(String) + Sync)) -> Result<(), String> {
        std::fs::create_dir_all(&self.folder).map_err(|error| format!("{}: {error}", self.folder.display()))?;
        let _ = std::fs::remove_file(self.stamp());
        let venv_python = self.python();
        if !self.has_interpreter() {
            // Only into interpreters/: no python3.12.exe in ~/.local/bin, no entry in the registry.
            self.uv(uv, job, say, &["python", "install", PYTHON_VERSION, "--no-bin", "--no-registry"])?;
            let venv = self.venv();
            let venv = venv.to_string_lossy();
            self.uv(uv, job, say, &["venv", &venv, "--clear", "--python", PYTHON_VERSION, "--python-preference", "only-managed"])?;
        }
        let lock_text = lock.to_string_lossy();
        let python_text = venv_python.to_string_lossy();
        // The lock names the torch index next to PyPI; a package is taken from where its
        // locked version and hash are.
        self.uv(uv, job, say, &["pip", "sync", &lock_text, "--python", &python_text, "--index-strategy", "unsafe-best-match"])?;
        std::fs::copy(lock, self.stamp()).map_err(|error| format!("{}: {error}", self.stamp().display()))?;
        Ok(())
    }

    fn uv(&self, uv: &Path, job: Option<&Arc<Job>>, say: &(dyn Fn(String) + Sync), args: &[&str]) -> Result<(), String> {
        say(format!("uv {}", args.join(" ")));
        let mut command = Command::new(uv);
        clean_environment(&mut command);
        command
            .args(args)
            .arg("--no-config")
            .env("UV_PYTHON_INSTALL_DIR", self.folder.join("interpreters"))
            .env("UV_CACHE_DIR", self.folder.join("cache"))
            .env("UV_NO_PROGRESS", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        crate::job::own_group(&mut command);
        let mut child = command.spawn().map_err(|error| format!("uv could not be started: {error}"))?;
        if let Some(job) = job {
            job.add(&child);
        }
        std::thread::scope(|scope| {
            for stream in [child.stdout.take().map(|out| Box::new(out) as Box<dyn Read + Send>),
                           child.stderr.take().map(|err| Box::new(err) as Box<dyn Read + Send>)]
                .into_iter()
                .flatten()
            {
                scope.spawn(move || {
                    for line in BufReader::new(stream).lines().map_while(Result::ok) {
                        let line = line.trim_end().to_string();
                        if !line.is_empty() {
                            say(line);
                        }
                    }
                });
            }
        });
        let status = child.wait().map_err(|error| format!("uv: {error}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("Installing NyxDiffusion's Python stopped at \"uv {}\" ({status}). The lines above say why; starting again goes on from there.", args[0]))
        }
    }
}

/// Whether this machine has an NVIDIA graphics card (gpu.rs). Without one the own Python is made
/// with torch for the processor alone.
pub fn has_nvidia() -> bool {
    crate::gpu::nvidia(&crate::gpu::cards()).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ready_only_with_the_same_lock() {
        let root = std::env::temp_dir().join(format!("nyxd-python-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let own = OwnPython::new(&root);
        let lock = root.join("python.lock");
        std::fs::create_dir_all(own.python().parent().unwrap()).unwrap();
        std::fs::write(&lock, "torch==1\n").unwrap();
        assert!(!own.is_ready(&lock), "no python yet");
        std::fs::write(own.python(), "").unwrap();
        std::fs::write(own.venv().join("pyvenv.cfg"), format!("home = {}\nuv = 0.12.5\n", root.display())).unwrap();
        assert!(!own.is_ready(&lock), "no stamp: an install that did not finish");
        std::fs::copy(&lock, own.stamp()).unwrap();
        assert!(own.is_ready(&lock));
        std::fs::write(&lock, "torch==2\n").unwrap();
        assert!(!own.is_ready(&lock), "a changed lock makes it again");
        std::fs::copy(&lock, own.stamp()).unwrap();
        assert!(own.is_ready(&lock));
        // [SHELL-005] The app's folder moved: the venv still names the interpreter at the old place.
        std::fs::write(own.venv().join("pyvenv.cfg"), format!("home = {}\n", root.join("moved away").display())).unwrap();
        assert!(!own.is_ready(&lock), "its python cannot start");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_foreign_python_environment_is_left_out() {
        std::env::set_var("PYTHONPATH", "C:/elsewhere");
        std::env::set_var("uv_index_url", "https://example.invalid/simple");
        std::env::set_var("NYXD_UNRELATED", "kept");
        let mut command = Command::new("python");
        clean_environment(&mut command);
        let set: Vec<(String, Option<String>)> = command
            .get_envs()
            .map(|(name, value)| (name.to_string_lossy().to_ascii_uppercase(), value.map(|v| v.to_string_lossy().into_owned())))
            .collect();
        assert!(set.contains(&("PYTHONPATH".into(), None)));
        assert!(set.contains(&("UV_INDEX_URL".into(), None)));
        assert!(set.contains(&("PYTHONNOUSERSITE".into(), Some("1".into()))));
        assert!(!set.iter().any(|(name, _)| name == "NYXD_UNRELATED"));
        std::env::remove_var("PYTHONPATH");
        std::env::remove_var("uv_index_url");
        std::env::remove_var("NYXD_UNRELATED");
    }
}
