//! The lock file every program of NyxDiffusion holds while it writes a file they share (the
//! library's database, looks.json): a file made only if it is not there, as
//! nyxdiffusion/shared.py's Guard makes it.

use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime};

/// Seconds after which a lock left by a program that died is taken over (on Windows one that lives keeps
/// the file open and nobody can take it away, so the wait need not be long; elsewhere it is told by the
/// system's own lock on the file, `alive`, and this is for a disk that has none), and how long to wait for
/// another program: as nyxdiffusion/shared.py. After that a write is refused (`Held::write`).
const STALE: Duration = Duration::from_secs(if cfg!(windows) { 2 } else { 15 });
pub const PATIENCE: Duration = Duration::from_secs(10);
/// What was made in a long work and would be lost waits longer.
pub const LONG: Duration = Duration::from_secs(60);
/// On Windows a lock file another program is just taking away cannot be made for that moment
/// (access denied): it is tried again for this long before the folder is taken as one that
/// cannot be written to. Going on without the lock there lost writes (tests/test_looks_rust.py), and
/// so did adding up refusals that came apart from each other during one long wait.
const DENIED: Duration = Duration::from_secs(1);

/// A lock held until it is dropped. None: there was nothing to guard with. The file is kept open:
/// Windows then lets nobody take it away while its program lives, however long that holds it. One left
/// by a program that died is open in none.
/// The second: there was no folder to make it in.
pub struct Held(Option<(PathBuf, Option<std::fs::File>)>, bool);

/// The lock file made, only if it is not there, and open so that others cannot delete it.
fn made(path: &std::path::Path) -> std::io::Result<Option<std::fs::File>> {
    let mut how = std::fs::OpenOptions::new();
    how.write(true).create_new(true);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::share_mode(&mut how, 1 | 2); // reading and writing, not deleting
    let file = how.open(path)?;
    // The system lets go of this lock when its program ends, however it ends. Another may have looked at the
    // file before it was locked, and taken it for one left behind: then it is made anew.
    #[cfg(unix)]
    if matches!(file.try_lock(), Err(std::fs::TryLockError::WouldBlock)) || !own(path, &file) {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    Ok(Some(file))
}

/// Whether the program that made a lock file lives: Some(false) once the file was taken away here, None where
/// it cannot be told and its age has to do.
#[cfg(unix)]
fn alive(path: &std::path::Path) -> Option<bool> {
    let file = std::fs::File::open(path).ok()?;
    match file.try_lock() {
        Ok(()) => {
            (!own(path, &file) || std::fs::remove_file(path).is_ok()).then_some(false)
        }
        Err(std::fs::TryLockError::WouldBlock) => Some(true),
        Err(std::fs::TryLockError::Error(_)) => None,
    }
}
#[cfg(not(unix))]
fn alive(_path: &std::path::Path) -> Option<bool> {
    None
}

/// Elsewhere than on Windows a lock held long may have been taken over: then it is another's.
#[cfg(unix)]
fn own(path: &std::path::Path, file: &std::fs::File) -> bool {
    use std::os::unix::fs::MetadataExt;
    matches!((std::fs::metadata(path), file.metadata()), (Ok(there), Ok(held)) if there.ino() == held.ino() && there.dev() == held.dev())
}
#[cfg(not(unix))]
fn own(_path: &std::path::Path, _file: &std::fs::File) -> bool {
    true
}

impl Held {
    pub fn take(path: PathBuf) -> Held {
        Held::take_within(path, PATIENCE)
    }

    pub fn take_within(path: PathBuf, patience: Duration) -> Held {
        let lock = path.clone();
        Held::take_with(path, patience, move || made(&lock))
    }

    /// Whether there is a lock: without one another program's change would be lost by a write.
    pub fn sure(&self) -> bool {
        self.0.is_some()
    }

    /// The file this lock is for written whole (`py::write_whole`), refused without the lock.
    pub fn write(&self, path: &std::path::Path, text: &str) -> std::io::Result<()> {
        // The first thing kept there: the lock could not be made without its folder.
        let first = path.parent().filter(|_| self.1).map(|folder| {
            let _ = std::fs::create_dir_all(folder);
            let mut lock = path.as_os_str().to_owned();
            lock.push(".lock");
            Held::take(PathBuf::from(lock))
        });
        if !first.as_ref().unwrap_or(self).sure() {
            return Err(std::io::Error::new(std::io::ErrorKind::WouldBlock, "another program holds it"));
        }
        crate::py::write_whole(path, text)
    }

    /// `make` makes the lock file, only if it is not there.
    fn take_with(path: PathBuf, patience: Duration, mut make: impl FnMut() -> std::io::Result<Option<std::fs::File>>) -> Held {
        let end = Instant::now() + patience;
        let mut denied: Option<Instant> = None;
        loop {
            match make() {
                Ok(file) => return Held(Some((path, file)), false),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    denied = None; // it can be made here: the next refusal is counted anew
                    let lives = alive(&path);
                    if lives == Some(false) && Instant::now() <= end {
                        continue;
                    }
                    let stale = std::fs::metadata(&path)
                        .and_then(|meta| meta.modified())
                        .ok()
                        .and_then(|when| SystemTime::now().duration_since(when).ok())
                        .is_some_and(|age| age > STALE);
                    // One that cannot be taken away is held by a program that lives: waited for.
                    if stale && lives.is_none() && std::fs::remove_file(&path).is_ok() {
                        continue;
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                    if denied.get_or_insert_with(Instant::now).elapsed() > DENIED {
                        return Held(None, false); // the folder cannot be written to: nothing to guard with
                    }
                }
                Err(error) => return Held(None, error.kind() == std::io::ErrorKind::NotFound), // the folder cannot be written to: nothing to guard with
            }
            if Instant::now() > end {
                return Held(None, false); // the page is not to hang
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        if let Some((path, file)) = self.0.take() {
            let own = file.as_ref().is_none_or(|file| own(&path, file));
            // On Windows a file that is open cannot be deleted. Elsewhere it goes before the lock on it, or the
            // next one finds a file nobody holds.
            let kept = if cfg!(windows) { drop(file); None } else { file };
            if own {
                let _ = std::fs::remove_file(path);
            }
            drop(kept);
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
            assert!(started.elapsed() < PATIENCE, "taken over at once, not waited for");
            // Held now: another taker waits until it is let go.
            let (started, begun) = std::sync::mpsc::channel();
            let other = std::thread::spawn({
                let path = path.clone();
                move || {
                    let waited = Instant::now();
                    started.send(()).unwrap();
                    let _again = Held::take(path);
                    waited.elapsed()
                }
            });
            // On a busy computer the thread may start late: count from when it does.
            begun.recv().unwrap();
            std::thread::sleep(Duration::from_millis(150));
            drop(held);
            assert!(other.join().unwrap() >= Duration::from_millis(100));
        }
        assert!(!path.exists(), "let go when done");
        let _ = std::fs::remove_dir_all(folder);
    }

    /// [STORAGE-013] A program that held the lock longer than STALE lost it to the next one, and on
    /// letting go took away that one's: three could write at once.
    #[test]
    fn a_lock_held_long_by_a_program_that_lives_is_not_taken_from_it() {
        let folder = crate::tests::scratch("lock-long");
        let path = folder.join("library.db.lock");
        let held = Held::take(path.clone());
        let old = SystemTime::now() - Duration::from_secs(60);
        held.0.as_ref().unwrap().1.as_ref().unwrap().set_modified(old).unwrap();
        {
            let (done, taken) = std::sync::mpsc::channel();
            let other = std::thread::spawn({
                let path = path.clone();
                move || {
                    let again = Held::take(path);
                    done.send(()).unwrap();
                    again.0.is_some()
                }
            });
            assert!(taken.recv_timeout(Duration::from_millis(300)).is_err(), "waited for");
            drop(held);
            assert!(other.join().unwrap(), "taken once let go");
        }
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(folder);
    }

    /// [STORAGE-051] Outside Windows a lock left by a program that died was waited out: fifteen seconds, longer than
    /// a write waits, so the first ones after the next start were refused.
    #[cfg(unix)]
    #[test]
    fn a_lock_just_left_by_a_program_that_died_holds_nobody_up() {
        let folder = crate::tests::scratch("lock-died");
        let path = folder.join("library.db.lock");
        std::fs::write(&path, "").unwrap();
        let started = Instant::now();
        assert!(Held::take(path.clone()).0.is_some());
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(!path.exists());
        // Many at once over one left behind: never two of them in it.
        std::fs::write(&path, "").unwrap();
        let inside = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| for _ in 0..40 {
                    let held = Held::take(path.clone());
                    assert!(held.sure());
                    assert_eq!(inside.fetch_add(1, std::sync::atomic::Ordering::SeqCst), 0);
                    std::thread::yield_now();
                    inside.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                });
            }
        });
        let _ = std::fs::remove_dir_all(folder);
    }

    /// [STORAGE-002] Under load the lock is seen being taken away more than once while it is waited for. Each
    /// time is counted by itself: together they do not make a folder that cannot be written to.
    #[test]
    fn refusals_apart_from_each_other_do_not_add_up() {
        let folder = crate::tests::scratch("lock-refused-twice");
        let started = Instant::now();
        let mut refused = 0;
        let held = Held::take_with(folder.join("settings.json.lock"), PATIENCE, || {
            if refused == 0 || (refused == 1 && started.elapsed() > DENIED + Duration::from_millis(200)) {
                refused += 1;
                return Err(std::io::ErrorKind::PermissionDenied.into());
            }
            if refused == 1 { Err(std::io::ErrorKind::AlreadyExists.into()) } else { Ok(None) }
        });
        assert!(held.0.is_some(), "waited for, not gone round");
        assert_eq!(refused, 2);
        let _ = std::fs::remove_dir_all(folder);
    }

    /// A lock file another program is taking away (on Windows: deleted while still open, so it
    /// cannot be made again for that moment) is waited for, never gone round.
    #[cfg(windows)]
    #[test]
    fn a_lock_being_taken_away_is_waited_for() {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_ALL: u32 = 1 | 2 | 4;
        let folder = crate::tests::scratch("lock-going");
        let path = folder.join("looks.json.lock");
        // As when one program deletes the lock while another still has it open to read its age:
        // the name stays, marked for deletion, until the last handle is closed.
        const FILE_FLAG_DELETE_ON_CLOSE: u32 = 0x0400_0000;
        let deleting = || {
            let going = std::fs::OpenOptions::new().write(true).create(true).share_mode(FILE_SHARE_ALL).open(&path).unwrap();
            drop(std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_ALL).custom_flags(FILE_FLAG_DELETE_ON_CLOSE).access_mode(0x0001_0000).open(&path).unwrap());
            going
        };
        let going = deleting();
        let refused = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|error| error.kind());
        assert_eq!(refused.err(), Some(std::io::ErrorKind::PermissionDenied), "the moment this is about");
        let letting = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            drop(going);
        });
        let started = Instant::now();
        let held = Held::take(path.clone());
        assert!(held.0.is_some(), "taken once the other let go");
        assert!(started.elapsed() >= Duration::from_millis(150));
        letting.join().unwrap();
        drop(held);
        // A file that stays in the way longer is given up on after DENIED, not after PATIENCE.
        let going = deleting();
        let started = Instant::now();
        assert!(Held::take(path.clone()).0.is_none());
        assert!(started.elapsed() >= DENIED && started.elapsed() < Duration::from_secs(3));
        drop(going);
        let _ = std::fs::remove_dir_all(folder);
    }
}
