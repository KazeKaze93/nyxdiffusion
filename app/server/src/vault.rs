//! The keys of Civitai and Hugging Face and the password of the proxy, kept by the means of the
//! system: on Windows sealed by DPAPI for the user signed in (the seal lies in the file where the
//! plain text lay, {"sealed": …}), on Linux in the keyring of the desktop, the Secret Service (the
//! file has the number of the entry, {"keyring": …}).
//!
//! - A file of an older version is taken over once, at the start: sealed, written beside, read back
//!   and compared, and only then put in the place of the old one. Stopped anywhere before that,
//!   the old file is whole.
//! - Where the system has no such store, or it refuses, what is kept stays plain text as before,
//!   and `plain` tells the page to say so.
//! - What cannot be opened (another user, another computer, a damaged file) is `lost`: the page
//!   asks for it again. The file stays as it is until another key is given.
//! - Each seal says what it is for, and opens for nothing else.

use std::io::Write as _;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{Map, Value};

use crate::civitai::text_or;

/// The names a seal has in a file.
const SEALS: [&str; 2] = ["sealed", "keyring"];
/// How long the store is waited for at a start, and when somebody has just given a key: a locked
/// keyring asks for its password.
const AT_START: Duration = Duration::from_secs(10);
const WHEN_GIVEN: Duration = Duration::from_secs(60);

/// What a file holds of a secret.
#[derive(Clone, Default, PartialEq)]
pub(crate) struct Held {
    pub secret: String,
    /// It lies there as plain text.
    pub plain: bool,
    /// There was one, and it cannot be read here.
    pub lost: bool,
}

/// The fields of a file: None when there is none, an error for one that cannot be read.
pub(crate) fn fields(path: &Path) -> Result<Option<Map<String, Value>>, String> {
    match std::fs::read(path) {
        Ok(raw) => match serde_json::from_slice(&raw) {
            Ok(Value::Object(map)) => Ok(Some(map)),
            _ => Err("it is damaged".into()),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

/// The seal among the fields: (its name, what is in it).
pub(crate) fn seal_in(fields: &Map<String, Value>) -> Option<(&'static str, String)> {
    SEALS.into_iter().find_map(|name| Some((name, fields.get(name)?.as_str()?.to_string())))
}

/// The secret of these fields. `plain`: the field it has as plain text.
pub(crate) fn held(fields: &Map<String, Value>, purpose: &str, plain: &str) -> Held {
    let own = text_or(fields.get(plain));
    if !own.is_empty() {
        return Held { secret: own, plain: true, lost: false };
    }
    match seal_in(fields) {
        None => Held { lost: SEALS.iter().any(|name| fields.contains_key(*name)), ..Default::default() },
        Some((name, seal)) => match store::unseal(name, &seal, purpose, AT_START) {
            Ok(secret) => Held { secret, plain: false, lost: false },
            Err(_) => Held { lost: true, ..Default::default() },
        },
    }
}

/// The secret of a file, as `held`.
pub(crate) fn read(path: &Path, purpose: &str, plain: &str) -> Held {
    match fields(path) {
        Ok(Some(fields)) => held(&fields, purpose, plain),
        Ok(None) => Held::default(),
        Err(_) => Held { lost: true, ..Default::default() },
    }
}

/// One change of a file at a time.
fn alone() -> std::sync::MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(|broken| broken.into_inner())
}

/// Put the file in its place whole, or take it away for None; `right` looks at it before the one
/// kept until now goes. Then what the store had for the old one is let go.
fn replace(path: &Path, fields: Option<&Map<String, Value>>, right: impl Fn(&Map<String, Value>) -> bool) -> Result<(), String> {
    let said = |error: std::io::Error| error.to_string();
    let old = self::fields(path).ok().flatten().as_ref().and_then(seal_in);
    let fresh = path.with_extension("json.new");
    match fields {
        None => std::fs::remove_file(path).or_else(|error| if error.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(error) }).map_err(said)?,
        Some(whole) => {
            if let Some(folder) = path.parent() {
                std::fs::create_dir_all(folder).map_err(said)?;
            }
            let mut file = std::fs::File::create(&fresh).map_err(said)?;
            let written = file.write_all(Value::Object(whole.clone()).to_string().as_bytes()).and_then(|_| file.sync_all()).map_err(said);
            drop(file);
            let done = written.and_then(|_| match self::fields(&fresh)? {
                Some(back) if right(&back) => std::fs::rename(&fresh, path).map_err(said),
                _ => Err("what was written could not be read back".into()),
            });
            if done.is_err() {
                let _ = std::fs::remove_file(&fresh);
            }
            done?;
        }
    }
    if let Some((name, seal)) = old.filter(|old| fields.and_then(seal_in).as_ref() != Some(old)) {
        store::forget(name, &seal);
    }
    Ok(())
}

/// Write fields that have no new secret in them, or take the file away.
pub(crate) fn put(path: &Path, fields: Option<&Map<String, Value>>) -> Result<(), String> {
    let _turn = alone();
    replace(path, fields, |_| true)
}

/// Keep a secret with the other fields of its file: sealed, or as plain text where the store
/// does not take it.
pub(crate) fn keep(path: &Path, purpose: &str, plain: &str, mut fields: Map<String, Value>, secret: &str) -> Result<(), String> {
    let _turn = alone();
    match sealed(path, purpose, plain, &fields, secret, WHEN_GIVEN) {
        Ok(()) => Ok(()),
        Err(why) => {
            eprintln!("{}: kept as plain text, the system's store did not take it: {why}", name_of(path));
            fields.insert(plain.into(), secret.into());
            replace(path, Some(&fields), |back| held(back, purpose, plain).secret == secret)
        }
    }
}

fn sealed(path: &Path, purpose: &str, plain: &str, fields: &Map<String, Value>, secret: &str, wait: Duration) -> Result<(), String> {
    let (name, seal) = store::seal(secret, purpose, wait)?;
    let mut fields = fields.clone();
    fields.remove(plain);
    fields.insert(name.into(), seal.as_str().into());
    let done = match store::unseal(name, &seal, purpose, wait) {
        Ok(back) if back == secret => replace(path, Some(&fields), |back| held(back, purpose, plain) == Held { secret: secret.into(), plain: false, lost: false }),
        Ok(_) => Err("the store gave back something else".into()),
        Err(why) => Err(why),
    };
    if done.is_err() {
        store::forget(name, &seal);
    }
    done
}

/// Take a file of an older version over. Whatever goes wrong, it stays as it was and is used as it was.
pub(crate) fn take_over(path: &Path, purpose: &str, plain: &str) {
    let _turn = alone();
    // Left by a stop half-way: whole or not, the file in its place is the one that counts.
    let _ = std::fs::remove_file(path.with_extension("json.new"));
    let Ok(Some(fields)) = fields(path) else { return };
    let secret = text_or(fields.get(plain));
    if secret.is_empty() {
        return;
    }
    let others: Map<String, Value> = fields.into_iter().filter(|(name, _)| name != plain && !SEALS.contains(&name.as_str())).collect();
    if let Err(why) = sealed(path, purpose, plain, &others, &secret, AT_START) {
        eprintln!("{}: stays plain text, the system's store did not take it: {why}", name_of(path));
    }
}

fn name_of(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Work for the store on a thread of its own: the keyring's library must not wait inside the
/// server's runtime, and a prompt of the keyring may stay open for long. What is done only after
/// nobody waits for it any more is undone.
#[cfg(any(target_os = "linux", test))]
fn within<T: Send + 'static>(wait: Duration, work: impl FnOnce() -> Result<T, String> + Send + 'static, undo: impl FnOnce() + Send + 'static) -> Result<T, String> {
    use std::sync::{atomic::{AtomicBool, Ordering}, mpsc, Arc};
    let (tell, told) = mpsc::channel();
    // Taken by the one who is first: the work that is done, or the end of the waiting.
    let settled = Arc::new(AtomicBool::new(false));
    let first = settled.clone();
    std::thread::spawn(move || {
        let done = work();
        if !first.swap(true, Ordering::AcqRel) {
            let _ = tell.send(done);
        } else if done.is_ok() {
            undo();
        }
    });
    let late = || Err("the keyring did not answer in time".to_string());
    match told.recv_timeout(wait) {
        Ok(done) => done,
        // Done in the very moment the waiting ended: it is on its way here.
        Err(_) if settled.swap(true, Ordering::AcqRel) => told.recv().unwrap_or_else(|_| late()),
        Err(_) => late(),
    }
}

/// The store of the system, which the tests can take away.
mod store {
    use std::time::Duration;

    #[cfg(test)]
    thread_local! {
        /// Whether this test's system has none.
        pub static ABSENT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    #[cfg(test)]
    fn absent() -> bool {
        ABSENT.get()
    }

    #[cfg(not(test))]
    fn absent() -> bool {
        false
    }

    /// (the name of the seal, what goes into the file).
    pub fn seal(secret: &str, purpose: &str, wait: Duration) -> Result<(&'static str, String), String> {
        if absent() {
            return Err("there is none".into());
        }
        super::system::seal(secret, purpose, wait).map(|seal| (super::system::NAME, seal))
    }

    /// How long, in ms, the store of the tests takes to open a seal: a keyring that asks for its password.
    #[cfg(test)]
    pub static SLOW: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    pub fn unseal(name: &str, seal: &str, purpose: &str, wait: Duration) -> Result<String, String> {
        #[cfg(test)]
        std::thread::sleep(Duration::from_millis(SLOW.load(std::sync::atomic::Ordering::Relaxed)));
        if absent() || name != super::system::NAME {
            return Err("it was kept by another system".into());
        }
        super::system::unseal(seal, purpose, wait)
    }

    pub fn forget(name: &str, seal: &str) {
        if !absent() && name == super::system::NAME {
            super::system::forget(seal);
        }
    }
}

#[cfg(windows)]
mod system {
    use std::time::Duration;

    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

    pub const NAME: &str = "sealed";

    fn blob(bytes: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_ptr().cast_mut() }
    }

    fn passed(bytes: &[u8], purpose: &str, seals: bool) -> Result<Vec<u8>, String> {
        let entropy = format!("NyxDiffusion {purpose}");
        let (given, more, mut out) = (blob(bytes), blob(entropy.as_bytes()), CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() });
        // SAFETY: the blobs point at slices that outlive the call; nothing is written into them.
        let done = unsafe {
            if seals {
                CryptProtectData(&given, std::ptr::null(), &more, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
            } else {
                CryptUnprotectData(&given, std::ptr::null_mut(), &more, std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
            }
        };
        if done == 0 || out.pbData.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        // SAFETY: the system made this many bytes, and gives them over to be freed.
        unsafe {
            let found = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
            LocalFree(out.pbData.cast());
            Ok(found)
        }
    }

    pub fn seal(secret: &str, purpose: &str, _wait: Duration) -> Result<String, String> {
        passed(secret.as_bytes(), purpose, true).map(|sealed| STANDARD.encode(sealed))
    }

    pub fn unseal(seal: &str, purpose: &str, _wait: Duration) -> Result<String, String> {
        let raw = STANDARD.decode(seal).map_err(|error| error.to_string())?;
        String::from_utf8(passed(&raw, purpose, false)?).map_err(|_| "it is damaged".into())
    }

    /// The seal is all there is, and it went with the file.
    pub fn forget(_seal: &str) {}
}

#[cfg(target_os = "linux")]
mod system {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    use secret_service::blocking::SecretService;
    use secret_service::{EncryptionType, Error};

    pub const NAME: &str = "keyring";
    /// A keyring that did not answer or was not unlocked is asked again after this long.
    const AGAIN: Duration = Duration::from_secs(60);

    type Read = HashMap<(String, String), (Instant, Result<String, String>)>;

    /// What was read already: a request to a site does not wait for the keyring each time.
    fn known() -> std::sync::MutexGuard<'static, Read> {
        static KNOWN: OnceLock<Mutex<Read>> = OnceLock::new();
        KNOWN.get_or_init(Default::default).lock().unwrap_or_else(|broken| broken.into_inner())
    }

    /// Whether the user may be asked to unlock the keyring for a read: once in a run.
    static ASKED: AtomicBool = AtomicBool::new(false);

    fn within<T: Send + 'static>(wait: Duration, work: impl FnOnce() -> Result<T, Error> + Send + 'static, undo: impl FnOnce() + Send + 'static) -> Result<T, String> {
        super::within(wait, || work().map_err(|error| error.to_string()), undo)
    }

    fn attributes<'a>(id: &'a str, purpose: &'a str) -> HashMap<&'a str, &'a str> {
        HashMap::from([("application", "nyxdiffusion"), ("id", id), ("for", purpose)])
    }

    pub fn seal(secret: &str, purpose: &str, wait: Duration) -> Result<String, String> {
        let (id, secret, purpose) = (crate::new_id(), secret.to_string(), purpose.to_string());
        let (own, late) = (id.clone(), id.clone());
        within(wait, move || {
            let service = SecretService::connect(EncryptionType::Dh)?;
            // The default one alone: another may be gone when the user signs out.
            let keyring = service.get_default_collection()?;
            if keyring.is_locked()? {
                keyring.unlock()?;
            }
            keyring.create_item(&format!("NyxDiffusion: {purpose}"), attributes(&own, &purpose), secret.as_bytes(), false, "text/plain")?;
            Ok(())
        }, move || forget(&late))?;
        Ok(id)
    }

    pub fn unseal(id: &str, purpose: &str, wait: Duration) -> Result<String, String> {
        let place = (id.to_string(), purpose.to_string());
        if let Some((at, found)) = known().get(&place) {
            if found.is_ok() || at.elapsed() < AGAIN {
                return found.clone();
            }
        }
        let own = place.clone();
        let found = within(wait, move || {
            let found = (|| {
                let service = SecretService::connect(EncryptionType::Dh)?;
                let there = service.search_items(attributes(&own.0, &own.1))?;
                let item = match (there.unlocked.first(), there.locked.first()) {
                    (Some(item), _) => item,
                    (None, Some(item)) if !ASKED.swap(true, Ordering::Relaxed) => {
                        item.unlock()?;
                        item
                    }
                    (None, Some(_)) => return Err(Error::Locked),
                    (None, None) => return Err(Error::NoResult),
                };
                item.get_secret()
            })();
            // Here, not where it is waited for: a keyring unlocked late counts from then on.
            let read = found.as_ref().map(|raw| String::from_utf8_lossy(raw).into_owned()).map_err(|error| error.to_string());
            known().insert(own, (Instant::now(), read));
            found
        }, || ());
        if let Err(why) = &found {
            known().entry(place).or_insert_with(|| (Instant::now(), Err(why.clone())));
        }
        found.map(|raw| String::from_utf8_lossy(&raw).into_owned())
    }

    /// Take the entry out of the keyring, if it can be done without asking.
    pub fn forget(id: &str) {
        known().retain(|(one, _), _| one != id);
        let id = id.to_string();
        let done = within(Duration::from_secs(10), move || {
            let service = SecretService::connect(EncryptionType::Dh)?;
            for item in service.search_items(HashMap::from([("application", "nyxdiffusion"), ("id", id.as_str())]))?.unlocked {
                item.delete()?;
            }
            Ok(())
        }, || ());
        if let Err(why) = done {
            eprintln!("an old key stays in the keyring: {why}");
        }
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod system {
    use std::time::Duration;

    pub const NAME: &str = "none";
    const NONE: &str = "this system's store is not used yet";

    pub fn seal(_secret: &str, _purpose: &str, _wait: Duration) -> Result<String, String> {
        Err(NONE.into())
    }

    pub fn unseal(_seal: &str, _purpose: &str, _wait: Duration) -> Result<String, String> {
        Err(NONE.into())
    }

    pub fn forget(_seal: &str) {}
}

#[cfg(test)]
pub(crate) mod tests;
