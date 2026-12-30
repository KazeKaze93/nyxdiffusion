//! Which picture or video a file saved from here is of. At every export and download the checksum
//! of the finished file is kept in `saved.db` of the data folder, beside the library, with the id
//! of the version it was made from, its name, how it was made and when. The same file given back
//! later leads to its version. The file itself is not marked, and nothing leaves this computer.
//!
//! - A file changed by a byte (saved again by another program, cut, sent through a messenger) is
//!   another file, and is not found. Neither is one saved before this was kept.
//! - The version may be deleted since: the row stays, as a deletion can be undone, and the page
//!   says that the picture is gone.
//! - The folder is moved with the library, and the ids stay the same.
//! - A file taken straight out of the library's folder is told by its own name, then its bytes.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub const FILE: &str = "saved.db";
/// The longest name kept.
const MOST_NAME: usize = 200;

/// A file saved from here.
#[derive(Clone, Debug, PartialEq)]
pub struct Saved {
    pub id: String,
    pub name: String,
    /// How it was made: {"kind": "download" | "export" | …} and the settings of the export.
    pub how: Value,
    /// Seconds since 1970; none for a file of the library's own folder.
    pub at: Option<f64>,
}

pub fn sha_of(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

pub fn hex(digest: &[u8]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// What a checksum looks like: 64 digits.
pub fn sha_ok(sha: &str) -> bool {
    sha.len() == 64 && sha.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn connect(data: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(data.join(FILE))?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS files (sha TEXT NOT NULL, id TEXT NOT NULL, size INTEGER NOT NULL, name TEXT NOT NULL,
             how TEXT NOT NULL, at REAL NOT NULL, PRIMARY KEY (sha, id));
         CREATE INDEX IF NOT EXISTS sizes ON files (size);",
    )?;
    Ok(db)
}

/// The list, made when it is not there; one that cannot be read is put aside, never deleted.
fn open(data: &Path) -> rusqlite::Result<Connection> {
    match connect(data) {
        Err(rusqlite::Error::SqliteFailure(why, _)) if matches!(why.code, rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt) => {
            let aside = data.join(format!("{FILE}.damaged-{}", crate::library::token()));
            std::fs::rename(data.join(FILE), aside).map_err(|_| rusqlite::Error::InvalidQuery)?;
            connect(data)
        }
        other => other,
    }
}

/// Keep that the file of these bytes was made from the version `id`. The file is saved whether
/// this can be kept or not.
pub fn keep(data: &Path, sha: &str, size: u64, id: &str, name: &str, how: &Value) -> bool {
    let name: String = name.chars().take(MOST_NAME).collect();
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |now| now.as_secs_f64());
    open(data)
        .and_then(|db| db.execute("INSERT OR REPLACE INTO files (sha, id, size, name, how, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", params![sha, id, size as i64, name, how.to_string(), at]))
        .is_ok()
}

/// The picture a file of the library's own folder is named by: `<id>.png`, `<id>.mp4`, also after
/// Windows numbered a copy of it.
fn id_in(name: &str) -> Option<&str> {
    let id = name.get(..32)?;
    let end = name.as_bytes().get(32)?;
    (id.bytes().all(|byte| byte.is_ascii_hexdigit()) && !end.is_ascii_alphanumeric()).then_some(id)
}

/// Whether a file of this size and name can be one saved from here: only then is it read whole.
pub fn maybe(data: &Path, size: u64, name: &str) -> bool {
    id_in(name).is_some()
        || (data.join(FILE).is_file()
            && open(data).and_then(|db| db.query_row("SELECT 1 FROM files WHERE size = ?1 LIMIT 1", [size as i64], |_| Ok(())).optional()).ok().flatten().is_some())
}

/// What the file of this checksum was made from, the version that is still there (`has`) before
/// others, the last saved first.
pub fn find(data: &Path, sha: &str, name: &str, has: impl Fn(&str) -> bool) -> Option<Saved> {
    let mut rows: Vec<Saved> = if data.join(FILE).is_file() {
        open(data)
            .and_then(|db| {
                let mut asked = db.prepare("SELECT id, name, how, at FROM files WHERE sha = ?1 ORDER BY at DESC")?;
                let rows = asked.query_map([sha], |row| {
                    Ok(Saved { id: row.get(0)?, name: row.get(1)?, how: serde_json::from_str(&row.get::<_, String>(2)?).unwrap_or(json!({})), at: Some(row.get(3)?) })
                })?;
                rows.collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    if let Some(at) = rows.iter().position(|row| has(&row.id)) {
        return Some(rows.swap_remove(at));
    }
    // A copy of the library's own file.
    let own = id_in(name).filter(|id| has(id)).filter(|id| {
        ["png", "mp4"].iter().any(|ending| crate::hashes::sha256_of(&data.join("images").join(format!("{id}.{ending}"))).is_ok_and(|own| own == sha))
    });
    if let Some(id) = own {
        return Some(Saved { id: id.to_string(), name: name.to_string(), how: json!({"kind": "library"}), at: None });
    }
    rows.into_iter().next()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> std::path::PathBuf {
        let folder = std::env::temp_dir().join(format!("nyxd-saved-{}", crate::new_id()));
        std::fs::create_dir_all(folder.join("images")).unwrap();
        folder
    }

    #[test]
    fn export_020_a_file_leads_to_the_version_that_is_still_there() {
        let data = folder();
        let (sha, how) = (sha_of(b"a file"), json!({"kind": "export", "format": "jpeg"}));
        // Nothing kept yet: nothing is found, and looking makes no file.
        assert_eq!(find(&data, &sha, "a.jpg", |_| true), None);
        assert!(!maybe(&data, 6, "a.jpg") && !data.join(FILE).exists());
        assert!(keep(&data, &sha, 6, "one", "a.jpg", &how) && keep(&data, &sha, 6, "two", "b.jpg", &how));
        assert!(maybe(&data, 6, "x.jpg") && !maybe(&data, 7, "x.jpg"));
        assert_eq!(find(&data, &sha, "x.jpg", |_| true).unwrap().id, "two");
        assert_eq!(find(&data, &sha, "x.jpg", |id| id == "one").unwrap().id, "one");
        // Both deleted: what is known is told still.
        let gone = find(&data, &sha, "x.jpg", |_| false).unwrap();
        assert_eq!((gone.name.as_str(), &gone.how), ("b.jpg", &how));
        assert_eq!(find(&data, &sha_of(b"a filf"), "a.jpg", |_| true), None);
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn export_021_a_damaged_list_is_put_aside_and_a_new_one_begun() {
        let data = folder();
        std::fs::write(data.join(FILE), "not a database at all ".repeat(100)).unwrap();
        assert!(keep(&data, &sha_of(b"x"), 1, "one", "x.png", &json!({})));
        assert!(find(&data, &sha_of(b"x"), "", |_| true).is_some());
        assert_eq!(std::fs::read_dir(&data).unwrap().filter(|entry| entry.as_ref().unwrap().file_name().to_string_lossy().contains("damaged")).count(), 1);
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn a_file_of_the_library_is_told_by_its_name_and_its_bytes() {
        let data = folder();
        let id = "0123456789abcdef0123456789abcdef";
        std::fs::write(data.join("images").join(format!("{id}.png")), b"picture").unwrap();
        for name in [format!("{id}.png"), format!("{id} (2).png")] {
            assert!(maybe(&data, 7, &name));
            assert_eq!(find(&data, &sha_of(b"picture"), &name, |_| true).unwrap().id, id);
            assert_eq!(find(&data, &sha_of(b"another"), &name, |_| true), None);
        }
        for name in ["é".repeat(20), format!("{id}0.png"), id.to_string(), "../../x".into()] {
            assert_eq!(id_in(&name), None, "{name}");
        }
        std::fs::remove_dir_all(data).unwrap();
    }
}
