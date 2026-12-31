//! NyxDiffusion's own Python, in Engine/python: made with the uv the app ships, from the lock
//! the app ships (python.lock), on the first start that needs it, and again only when that lock
//! changes: python-cpu.lock takes its place where the engine runs on the processor
//! (Settings::on_processor), so a change of that makes the venv again. Every package is at the version of the lock, so a ComfyUI's node packs cannot
//! change what the engine runs on.
//!
//! - interpreters/: the Python uv downloads (PYTHON_VERSION);
//! - cache/: what uv downloaded, so a stopped install goes on from there;
//! - venv/: the environment the engine runs in; venv/nyxdiffusion.lock is a copy of the lock
//!   it was made from, written last, so a venv without it is not finished;
//! - venv-new/, venv-old/: a new one is made beside the one in use and takes its place whole, so
//!   an install that fails leaves the engine what it ran on. uv links the files of both to those
//!   in cache/, so the second one takes room only for the packages that are new.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::job::Job;

pub const PYTHON_VERSION: &str = "3.12.12";
/// What the first install downloads, said before it starts (the setup page, splash.js, says the
/// same sizes in its own words).
pub const DOWNLOAD_SIZE: &str = "about 3 GB";
/// The same with torch for the processor alone.
pub const DOWNLOAD_SIZE_CPU: &str = "about 500 MB";
/// A changed lock with the same torch, which is nearly all of the download.
pub const DOWNLOAD_SIZE_FEW: &str = "up to 1 GB";
const GB: u64 = 1 << 30;
const MB: u64 = 1 << 20;

/// How much of the packages came. uv says the size of each larger one as its download begins and
/// its name once it is there, and unpacks it into cache/ while it comes; between the two lines the
/// bytes it has written tell how far it is. PyTorch alone is three quarters of all.
#[derive(Default)]
struct Arriving {
    sizes: HashMap<String, u64>,
    there: u64,
}

/// What came over the net for a byte uv wrote, in hundredths: 60 to 70 all along a whole install
/// (2.6 GB came, 4.3 GB were written; 2026-12-28, uv 0.12.5, python.lock).
const CAME_OF_WRITTEN: u64 = 60;

impl Arriving {
    /// A line of uv's: "Downloading torch (1.9GiB)", " Downloaded torch".
    fn line(&mut self, line: &str) {
        let line = line.trim();
        if let Some((name, size)) = line.strip_prefix("Downloading ").and_then(|rest| rest.rsplit_once(" (")) {
            if let Some(size) = size_of(size.trim_end_matches(')')) {
                self.sizes.insert(name.to_string(), size);
            }
        } else if let Some(size) = line.strip_prefix("Downloaded ").and_then(|name| self.sizes.get(name.trim())) {
            self.there += size;
        }
    }

    /// The bytes that came and all that come, once uv has written `written`: never less than the
    /// packages that are there, never all while one is still on its way.
    fn of(&self, written: u64) -> (u64, u64) {
        let all: u64 = self.sizes.values().sum();
        let most = if self.there < all { all - (all - self.there).div_ceil(100) } else { all };
        ((written / 100 * CAME_OF_WRITTEN).max(self.there).min(most), all)
    }
}

/// "1.9GiB" in bytes, as uv writes sizes.
fn size_of(said: &str) -> Option<u64> {
    let at = said.find(|c: char| !c.is_ascii_digit() && c != '.')?;
    let unit = match &said[at..] {
        "B" => 1,
        "KiB" => 1 << 10,
        "MiB" => MB,
        "GiB" => GB,
        _ => return None,
    };
    said[..at].parse::<f64>().ok().map(|number| (number * unit as f64) as u64)
}

/// Everything a running process has written, as the system counts it; None where it does not say.
#[cfg(windows)]
fn written_by(child: &Child) -> Option<u64> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Threading::{GetProcessIoCounters, IO_COUNTERS};
    // SAFETY: the handle is the child's own, open while `child` lives; the struct is plain numbers.
    unsafe {
        let mut counted: IO_COUNTERS = std::mem::zeroed();
        (GetProcessIoCounters(child.as_raw_handle() as _, &mut counted) != 0).then_some(counted.WriteTransferCount)
    }
}

#[cfg(not(windows))]
fn written_by(child: &Child) -> Option<u64> {
    let told = std::fs::read_to_string(format!("/proc/{}/io", child.id())).ok()?;
    told.lines().find_map(|line| line.strip_prefix("write_bytes: "))?.trim().parse().ok()
}

/// The torch a lock names, with its build ("2.14.1+cu130").
fn torch_of(lock: &str) -> Option<&str> {
    lock.lines().find_map(|line| line.strip_prefix("torch==")).and_then(|rest| rest.split_whitespace().next())
}

/// Whether packages of this lock run on the processor alone.
pub fn for_processor(lock: &str) -> bool {
    torch_of(lock).is_some_and(|torch| torch.ends_with("+cpu"))
}

/// What the packages of `lock` still need: the size of the download as it is said, and the room
/// on the disk with some to spare (measured: 4.7 GB with torch for the card, all told).
fn needs(lock: &str, kept: Option<&str>) -> (&'static str, u64) {
    if kept.is_some_and(|kept| torch_of(kept) == torch_of(lock)) {
        (DOWNLOAD_SIZE_FEW, 2 * GB)
    } else if for_processor(lock) {
        (DOWNLOAD_SIZE_CPU, 3 * GB)
    } else {
        (DOWNLOAD_SIZE, 7 * GB)
    }
}

/// Why there is no room for the packages, or None: `here` of them were downloaded before.
fn no_room(needed: u64, here: u64, free: u64) -> Option<String> {
    let (missing, shown) = (needed.saturating_sub(here), |bytes: u64| format!("{:.1}", bytes as f64 / GB as f64));
    (free < missing).then(|| format!("The Python packages need {} GB of free space, and the disk has {} GB.", shown(missing), shown(free)))
}

/// Everything the files of a folder take.
fn weight(folder: &Path) -> u64 {
    let entries = std::fs::read_dir(folder).into_iter().flatten().flatten();
    entries.map(|entry| match entry.metadata() {
        Ok(about) if about.is_dir() => weight(&entry.path()),
        Ok(about) if about.is_file() => about.len(),
        _ => 0,
    }).sum()
}

fn python_in(venv: &Path) -> PathBuf {
    if cfg!(windows) {
        venv.join("Scripts").join("python.exe")
    } else {
        venv.join("bin").join("python")
    }
}

/// Whether a venv's own python can start: the interpreter it was made from (`home` in
/// pyvenv.cfg, a whole path) is where it was. It is not after the app's folder was moved.
fn has_interpreter(venv: &Path) -> bool {
    let config = std::fs::read_to_string(venv.join("pyvenv.cfg")).unwrap_or_default();
    let home = config.lines().find_map(|line| line.split_once('=').filter(|(name, _)| name.trim() == "home").map(|(_, home)| home.trim()));
    python_in(venv).is_file() && home.is_some_and(|home| Path::new(home).is_dir())
}

fn stamp_of(venv: &Path) -> PathBuf {
    venv.join("nyxdiffusion.lock")
}

/// The lock a finished venv that can start was made from; None for any other.
fn made_from(venv: &Path) -> Option<String> {
    has_interpreter(venv).then(|| std::fs::read_to_string(stamp_of(venv)).ok()).flatten()
}

/// A folder given another name: tried for a while, since on Windows a virus scanner may hold
/// files just written.
fn rename(from: &Path, to: &Path) -> Result<(), String> {
    let mut tries = 0;
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(error) if tries == 20 => return Err(format!("{}: {error}", from.display())),
            Err(_) => tries += 1,
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

/// The variables a key of Civitai or Hugging Face may be given in (civitai.rs, hf.rs of the server).
const KEYS: [&str; 2] = ["CIVITAI_API_KEY", "HF_TOKEN"];

/// Takes out of a command the variables a Python or a uv installed elsewhere may have left in
/// the user's environment (PYTHONPATH, PYTHONHOME, UV_INDEX_URL, VIRTUAL_ENV, ...): with them the
/// engine would load someone else's modules, or uv would install from somewhere else. The keys of
/// Civitai and Hugging Face go too: only the program's own server asks those sites.
pub fn clean_environment(command: &mut Command) {
    for (name, _) in std::env::vars_os() {
        let upper = name.to_string_lossy().to_ascii_uppercase();
        if upper.starts_with("PYTHON") || upper.starts_with("UV_") || upper == "VIRTUAL_ENV" || upper == "CONDA_PREFIX" || KEYS.contains(&upper.as_str()) {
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
        python_in(&self.venv())
    }

    fn fresh(&self) -> PathBuf {
        self.folder.join("venv-new")
    }

    fn before(&self) -> PathBuf {
        self.folder.join("venv-old")
    }

    /// Whether the venv is there and was made from this lock.
    pub fn is_ready(&self, lock: &Path) -> bool {
        std::fs::read_to_string(lock).is_ok_and(|wanted| made_from(&self.venv()) == Some(wanted))
    }

    /// The lock of the venv the engine can run on now, whichever it is; None when there is none.
    /// One that was taken aside for a new one, which then did not come in, is put back first.
    pub fn whole(&self) -> Option<String> {
        if !self.venv().exists() && made_from(&self.before()).is_some() {
            let _ = rename(&self.before(), &self.venv());
        }
        made_from(&self.venv())
    }

    /// The size of the download the lock asks for, as it is said before it starts.
    pub fn download_size(&self, lock: &Path) -> &'static str {
        needs(&std::fs::read_to_string(lock).unwrap_or_default(), self.linked().as_deref()).0
    }

    /// The lock of the venv in use, where what it was made of is still in cache/ to link from.
    fn linked(&self) -> Option<String> {
        self.whole().filter(|_| self.folder.join("cache").is_dir())
    }

    /// Make the venv from the lock: the interpreter, a new venv beside the one in use, every
    /// package of the lock into it, then the one takes the other's place. Whatever fails, the one
    /// in use stays. Each line uv writes goes to `say`, and
    /// every second how many bytes of the packages came, and of how many, to `came`; each process is put in `job`, so stopping
    /// the engine stops the install too.
    pub fn make(&self, uv: &Path, lock: &Path, job: Option<&Arc<Job>>, say: &(dyn Fn(String) + Sync), came: &(dyn Fn(u64, u64) + Sync)) -> Result<(), String> {
        std::fs::create_dir_all(&self.folder).map_err(|error| format!("{}: {error}", self.folder.display()))?;
        let wanted = std::fs::read_to_string(lock).map_err(|error| format!("{}: {error}", lock.display()))?;
        let fresh = self.fresh();
        // A finished one that could not take its place the last time only has to do that.
        if made_from(&fresh).as_ref() != Some(&wanted) {
            let kept = self.linked();
            let (_, needed) = needs(&wanted, kept.as_deref());
            if let Some(free) = nyxd_server::storage::free_space(&self.folder).filter(|free| *free < needed) {
                // A first install that was stopped goes on from what it has downloaded.
                let here = if kept.is_none() { weight(&self.folder.join("cache")) } else { 0 };
                if let Some(why) = no_room(needed, here, free) {
                    return Err(why);
                }
            }
            // What a download that was cut off had unpacked: uv begins such a package anew, and
            // would leave gigabytes lying here.
            for left in std::fs::read_dir(self.folder.join("cache")).into_iter().flatten().flatten() {
                if left.file_name().to_string_lossy().starts_with(".tmp") && left.file_type().is_ok_and(|kind| kind.is_dir()) {
                    let _ = std::fs::remove_dir_all(left.path());
                }
            }
            // Only into interpreters/: no python3.12.exe in ~/.local/bin, no entry in the registry.
            self.uv(uv, job, say, came, &["python", "install", PYTHON_VERSION, "--no-bin", "--no-registry"])?;
            // Its programs find their Python beside them (--relocatable): it is renamed below.
            let path = fresh.to_string_lossy();
            self.uv(uv, job, say, came, &["venv", &path, "--clear", "--relocatable", "--python", PYTHON_VERSION, "--python-preference", "only-managed"])?;
            let lock_text = lock.to_string_lossy();
            let python = python_in(&fresh);
            let python_text = python.to_string_lossy();
            // The lock names the torch index next to PyPI; a package is taken from where its
            // locked version and hash are.
            self.uv(uv, job, say, came, &["pip", "sync", &lock_text, "--python", &python_text, "--index-strategy", "unsafe-best-match"])?;
            std::fs::write(stamp_of(&fresh), &wanted).map_err(|error| format!("{}: {error}", stamp_of(&fresh).display()))?;
        }
        self.swap()
    }

    /// The new venv in the place of the one in use, which goes; back again when it does not work.
    fn swap(&self) -> Result<(), String> {
        let (venv, fresh, before) = (self.venv(), self.fresh(), self.before());
        if venv.exists() {
            let _ = std::fs::remove_dir_all(&before);
            rename(&venv, &before)?;
        }
        if let Err(error) = rename(&fresh, &venv) {
            let _ = rename(&before, &venv);
            return Err(error);
        }
        // Tens of thousands of files: the start does not wait for them.
        std::thread::spawn(move || std::fs::remove_dir_all(before));
        Ok(())
    }

    fn uv(&self, uv: &Path, job: Option<&Arc<Job>>, say: &(dyn Fn(String) + Sync), came: &(dyn Fn(u64, u64) + Sync), args: &[&str]) -> Result<(), String> {
        say(format!("uv {}", args.join(" ")));
        let mut command = Command::new(uv);
        clean_environment(&mut command);
        // uv knows the usual variables; the proxy of Windows or of Settings is told to it there.
        let proxy = nyxd_server::proxy::variables(&nyxd_server::proxy::way());
        for (name, _) in &proxy {
            command.env_remove(name);
        }
        command
            .args(args)
            .arg("--no-config")
            .env("UV_PYTHON_INSTALL_DIR", self.folder.join("interpreters"))
            .env("UV_CACHE_DIR", self.folder.join("cache"))
            .env("UV_NO_PROGRESS", "1")
            .envs(proxy.iter().filter_map(|(name, value)| Some((name, value.as_ref()?))))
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
        let mut child = command.spawn().map_err(|error| format!("The uv tool could not be started: {error}."))?;
        if let Some(job) = job {
            job.add(&child);
        }
        let arriving = Mutex::new(Arriving::default());
        let status = std::thread::scope(|scope| {
            for stream in [child.stdout.take().map(|out| Box::new(out) as Box<dyn Read + Send>),
                           child.stderr.take().map(|err| Box::new(err) as Box<dyn Read + Send>)]
                .into_iter()
                .flatten()
            {
                let arriving = &arriving;
                scope.spawn(move || {
                    for line in BufReader::new(stream).lines().map_while(Result::ok) {
                        let line = nyxd_server::proxy::without_password(line.trim_end());
                        if !line.is_empty() {
                            arriving.lock().unwrap().line(&line);
                            say(line);
                        }
                    }
                });
            }
            let mut told = (0, 0);
            loop {
                if let Some(status) = child.try_wait()? {
                    return Ok(status);
                }
                let now = arriving.lock().unwrap().of(written_by(&child).unwrap_or(0));
                if now.1 > 0 && now != told {
                    came(now.0, now.1);
                    told = now;
                }
                std::thread::sleep(Duration::from_millis(if told.1 > 0 { 1000 } else { 100 }));
            }
        })
        .map_err(|error: std::io::Error| format!("uv: {error}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("Installing NyxDiffusion's Python stopped at uv {} ({status}). See the lines above for the reason, then start again to resume.", args[0]))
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
        std::fs::copy(&lock, stamp_of(&own.venv())).unwrap();
        assert!(own.is_ready(&lock));
        std::fs::write(&lock, "torch==2\n").unwrap();
        assert!(!own.is_ready(&lock), "a changed lock makes it again");
        std::fs::copy(&lock, stamp_of(&own.venv())).unwrap();
        assert!(own.is_ready(&lock));
        // [SHELL-005] The app's folder moved: the venv still names the interpreter at the old place.
        std::fs::write(own.venv().join("pyvenv.cfg"), format!("home = {}\n", root.join("moved away").display())).unwrap();
        assert!(!own.is_ready(&lock), "its python cannot start");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A folder with a venv made from `lock`, and a stand-in for uv: it makes the venv it is told
    /// to and does the packages, unless `fails` is a word of its command.
    fn made(name: &str, lock: &str, fails: &str) -> (PathBuf, OwnPython, PathBuf) {
        let root = std::env::temp_dir().join(format!("nyxd-python-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let own = OwnPython::new(&root);
        venv_at(&own.venv(), &root, Some(lock));
        std::fs::create_dir_all(root.join("python").join("cache")).unwrap();
        let config = root.join("pyvenv.cfg");
        std::fs::write(&config, format!("home = {}\n", root.display())).unwrap();
        let uv = root.join(if cfg!(windows) { "uv.cmd" } else { "uv" });
        #[cfg(windows)]
        std::fs::write(&uv, format!("@echo off\r\nif \"%1\"==\"{fails}\" (echo no net& exit /b 2)\r\nif not \"%1\"==\"venv\" exit /b 0\r\nmkdir \"%~2\\Scripts\"\r\necho new> \"%~2\\Scripts\\python.exe\"\r\ncopy /y \"{}\" \"%~2\\pyvenv.cfg\" >nul\r\n", config.display())).unwrap();
        #[cfg(not(windows))]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::write(&uv, format!("#!/bin/sh\n[ \"$1\" = \"{fails}\" ] && echo no net && exit 2\n[ \"$1\" = venv ] || exit 0\nmkdir -p \"$2/bin\"\necho new > \"$2/bin/python\"\ncp '{}' \"$2/pyvenv.cfg\"\n", config.display())).unwrap();
            std::fs::set_permissions(&uv, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        (root, own, uv)
    }

    fn venv_at(venv: &Path, home: &Path, lock: Option<&str>) {
        std::fs::create_dir_all(python_in(venv).parent().unwrap()).unwrap();
        std::fs::write(python_in(venv), "old").unwrap();
        std::fs::write(venv.join("pyvenv.cfg"), format!("home = {}\n", home.display())).unwrap();
        if let Some(lock) = lock {
            std::fs::write(stamp_of(venv), lock).unwrap();
        }
    }

    #[test]
    fn shell_017_new_packages_that_do_not_arrive_leave_the_python_in_use() {
        for (at, fails) in ["python", "venv", "pip"].into_iter().enumerate() {
            let (root, own, uv) = made(&format!("fails{at}"), "torch==1\n", fails);
            let lock = root.join("python.lock");
            std::fs::write(&lock, "torch==1\nnumpy==2\n").unwrap();
            assert!(!own.is_ready(&lock));
            assert!(own.make(&uv, &lock, None, &|_| (), &|_, _| ()).is_err(), "{fails}");
            assert_eq!(own.whole().as_deref(), Some("torch==1\n"), "{fails}: what the engine ran on is whole");
            assert_eq!(std::fs::read_to_string(own.python()).unwrap(), "old");
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn a_new_venv_takes_the_place_of_the_old_one_whole() {
        let (root, own, uv) = made("swap", "torch==1\n", "none");
        let lock = root.join("python.lock");
        std::fs::write(&lock, "torch==1\nnumpy==2\n").unwrap();
        own.make(&uv, &lock, None, &|_| (), &|_, _| ()).unwrap();
        assert!(own.is_ready(&lock) && !own.fresh().exists());
        assert_eq!(std::fs::read_to_string(own.python()).unwrap().trim(), "new");
        // Stopped between the two renames: the old one is put back, and a finished new one only
        // takes its place, with no uv.
        std::fs::write(&lock, "torch==3\n").unwrap();
        while own.before().exists() {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        venv_at(&own.fresh(), &root, Some("torch==3\n"));
        std::fs::rename(own.venv(), own.before()).unwrap();
        assert_eq!(own.whole().as_deref(), Some("torch==1\nnumpy==2\n"));
        own.make(Path::new("no-uv"), &lock, None, &|_| (), &|_, _| ()).unwrap();
        assert!(own.is_ready(&lock));
        // One cut off in the middle has no stamp, and is not run on.
        std::fs::remove_file(stamp_of(&own.venv())).unwrap();
        assert_eq!(own.whole(), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn what_a_changed_lock_needs() {
        let (card, processor) = ("a==1\ntorch==2.14.1+cu130 \\\n", "torch==2.14.1+cpu \\\ntorchvision==1\n");
        assert_eq!((torch_of(card), torch_of("torchvision==1\n")), (Some("2.14.1+cu130"), None));
        assert!(for_processor(processor) && !for_processor(card) && !for_processor(""));
        assert_eq!(needs(card, None).0, DOWNLOAD_SIZE);
        assert_eq!(needs(processor, None).0, DOWNLOAD_SIZE_CPU);
        assert_eq!(needs(card, Some(processor)).0, DOWNLOAD_SIZE);
        assert_eq!(needs(card, Some("torch==2.14.1+cu130 \\\nnumpy==1\n")).0, DOWNLOAD_SIZE_FEW);
        assert_eq!(no_room(7 * GB, 0, 7 * GB), None);
        assert_eq!(no_room(7 * GB, 4 * GB, 3 * GB), None, "the rest of a stopped install");
        assert_eq!(no_room(7 * GB, 0, GB / 2).unwrap(), "The Python packages need 7.0 GB of free space, and the disk has 0.5 GB.");
    }

    #[test]
    fn shell_029_what_came_is_told_in_bytes() {
        let mut arriving = Arriving::default();
        assert_eq!(arriving.of(9 * GB), (0, 0), "before uv says what comes nothing is told");
        for line in ["Resolved 98 packages in 3.68s", "Downloading torch (1.9GiB)", "Downloading numpy (12.0MiB)", "Downloading odd (soon)", " Downloaded tiny"] {
            arriving.line(line);
        }
        let all = size_of("1.9GiB").unwrap() + 12 * MB;
        assert_eq!(arriving.of(0), (0, all));
        assert_eq!(arriving.of(1000 * MB).0 / MB, 600, "while PyTorch comes the count goes on");
        assert!(arriving.of(1100 * MB).0 > arriving.of(1000 * MB).0);
        let nearly = arriving.of(9 * GB).0;
        assert!(nearly < all && nearly > all / 100 * 98, "never all while one is on its way");
        arriving.line(" Downloaded torch");
        assert_eq!(arriving.of(0).0, size_of("1.9GiB").unwrap(), "never less than what is there");
        arriving.line(" Downloaded numpy");
        assert_eq!(arriving.of(0), (all, all));
        assert_eq!((size_of("806.0KiB"), size_of("7B"), size_of("GiB"), size_of("5"), size_of("1.2.3MiB")), (Some(806 << 10), Some(7), None, None, None));
    }

    #[test]
    fn shell_030_what_a_process_wrote_is_counted() {
        let file = std::env::temp_dir().join(format!("nyxd-written-{}", std::process::id()));
        let shown = file.to_string_lossy();
        let mut command = if cfg!(windows) { Command::new("powershell") } else { Command::new("sh") };
        let script = if cfg!(windows) { format!("[IO.File]::WriteAllBytes('{shown}', [byte[]]::new(3MB)); Start-Sleep 20") } else { format!("head -c 3145728 /dev/zero > '{shown}'; exec sleep 20") };
        let mut child = command.args([if cfg!(windows) { "-Command" } else { "-c" }, &script]).spawn().unwrap();
        let there = (0..150).any(|_| {
            std::thread::sleep(Duration::from_millis(100));
            // On Linux what a child of the process wrote is its own until it has ended.
            written_by(&child).is_some_and(|bytes| bytes >= 3 * MB)
        });
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_file(&file);
        assert!(there);
    }

    #[test]
    fn what_a_cut_off_download_left_goes() {
        let (root, own, uv) = made("left", "torch==1\n", "none");
        let cache = root.join("python").join("cache");
        std::fs::create_dir_all(cache.join(".tmpAb12").join("torch")).unwrap();
        std::fs::create_dir_all(cache.join("archive-v0")).unwrap();
        let lock = root.join("python.lock");
        std::fs::write(&lock, "torch==1\nnumpy==2\n").unwrap();
        own.make(&uv, &lock, None, &|_| (), &|_, _| ()).unwrap();
        assert!(!cache.join(".tmpAb12").exists() && cache.join("archive-v0").is_dir());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_key_is_not_passed_to_the_engine_nor_to_uv() {
        // [MODEL-034] Only the program's own server asks the sites; an add-on would find it there.
        for name in KEYS {
            std::env::set_var(name, "made-up");
        }
        let mut command = Command::new("python");
        clean_environment(&mut command);
        let gone: Vec<String> = command.get_envs().filter(|(_, value)| value.is_none()).map(|(name, _)| name.to_string_lossy().to_ascii_uppercase()).collect();
        for name in KEYS {
            std::env::remove_var(name);
            assert!(gone.iter().any(|one| one == name), "{name}");
        }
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
