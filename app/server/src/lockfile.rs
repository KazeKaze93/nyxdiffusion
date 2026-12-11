//! The lock file every program of NyxDiffusion holds while it writes a file they share (the
//! library's database, looks.json): a file made only if it is not there, as
//! nyxdiffusion/shared.py's Guard makes it.

use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime};

/// Seconds after which a lock left by a program that died is taken over, and how long to wait
/// for another program before going on regardless: as nyxdiffusion/shared.py.
const STALE: Duration = Duration::from_secs(15);
const PATIENCE: Duration = Duration::from_secs(10);

/// A lock held until it is dropped. None: there was nothing to guard with.
pub struct Held(Option<PathBuf>);

impl Held {
    pub fn take(path: PathBuf) -> Held {
        let end = Instant::now() + PATIENCE;
        loop {
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(_) => return Held(Some(path)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    let stale = std::fs::metadata(&path)
                        .and_then(|meta| meta.modified())
                        .ok()
                        .and_then(|when| SystemTime::now().duration_since(when).ok())
                        .is_some_and(|age| age > STALE);
                    if stale {
                        let _ = std::fs::remove_file(&path);
                        continue;
                    }
                }
                Err(_) => return Held(None), // the folder cannot be written to: nothing to guard with
            }
            if Instant::now() > end {
                return Held(None); // better to go on than to hang the page
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        if let Some(path) = &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lock_left_behind_is_taken_over_and_one_held_is_waited_for() {
        let folder = crate::tests::scratch("lock");
        let path = folder.join("library.db.lock");
        std::fs::write(&path, "").unwrap();
        let old = SystemTime::now() - Duration::from_secs(60);
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
        let started = Instant::now();
        {
            let held = Held::take(path.clone());
            assert!(held.0.is_some());
            assert!(started.elapsed() < Duration::from_secs(1));
            // Held now: another taker waits until it is let go.
            let other = std::thread::spawn({
                let path = path.clone();
                move || {
                    let waited = Instant::now();
                    let _again = Held::take(path);
                    waited.elapsed()
                }
            });
            std::thread::sleep(Duration::from_millis(150));
            drop(held);
            assert!(other.join().unwrap() >= Duration::from_millis(100));
        }
        assert!(!path.exists(), "let go when done");
        let _ = std::fs::remove_dir_all(folder);
    }
}
