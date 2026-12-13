//! What the server reads of the add-ons, as nyxdiffusion/addons.py reads them: which are on,
//! and the files of one kind in them. Installing, checking and switching them is
//! addon_store.rs.

use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

pub(crate) const MANIFEST: &str = "nyxdiffusion-addon.json";
pub(crate) const STATE: &str = "addons.json";
pub(crate) const MAX_MANIFEST: u64 = 64 * 1024;
pub(crate) const API: i64 = 1;

pub(crate) static ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z0-9][a-z0-9-]{1,62}$").unwrap());

/// Whether a path is a link or a junction, not a plain file or folder (or is not there).
pub fn linked(path: &Path) -> bool {
    let Ok(info) = std::fs::symlink_metadata(path) else { return true };
    if info.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE: u32 = 0x400; // FILE_ATTRIBUTE_REPARSE_POINT
        if info.file_attributes() & REPARSE != 0 {
            return true;
        }
    }
    false
}

/// A text of a manifest as the add-on code reads it: runs of white space made one space, cut.
pub(crate) fn text(value: Option<&Value>, limit: usize) -> String {
    match value.and_then(Value::as_str) {
        Some(given) => given.split(crate::py::is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ").chars().take(limit).collect(),
        None => String::new(),
    }
}

/// The name of an add-on as its manifest gives it, when the manifest is one the add-on code
/// would take; None otherwise.
fn manifest_name(folder: &Path) -> Option<String> {
    let path = folder.join(MANIFEST);
    if !path.is_file() || std::fs::metadata(&path).ok()?.len() > MAX_MANIFEST {
        return None;
    }
    let raw = std::fs::read_to_string(&path).ok()?;
    let given: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    let given = given.as_object()?;
    if !given.get("id").and_then(Value::as_str).is_some_and(|id| ID.is_match(id)) {
        return None;
    }
    if !given.get("api").and_then(Value::as_i64).is_some_and(|api| api <= API) {
        return None;
    }
    let name = text(given.get("name"), 80);
    if name.is_empty() {
        return None;
    }
    if let Some(Value::Array(asked)) = given.get("permissions") {
        if asked.iter().any(|one| one.as_str() != Some("code")) {
            return None;
        }
    }
    Some(name)
}

/// The add-ons of a data folder.
pub struct Addons {
    folder: PathBuf,
    state: PathBuf,
}

/// A file of an add-on that is on: where it is, the add-on's id, the add-on's name.
pub struct AddonFile {
    pub path: PathBuf,
    pub id: String,
    pub label: String,
}

impl Addons {
    pub fn of(data: &Path) -> Addons {
        Addons { folder: data.join("addons"), state: data.join(STATE) }
    }

    fn listed(&self, key: &str) -> Vec<String> {
        let Ok(raw) = std::fs::read_to_string(&self.state) else { return Vec::new() };
        let Ok(given) = serde_json::from_str::<Value>(&raw) else { return Vec::new() };
        match given.get(key) {
            Some(Value::Array(items)) => items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect(),
            _ => Vec::new(),
        }
    }

    /// The ids of the add-ons that are on and here, by name.
    pub fn on(&self) -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(&self.folder) else { return Vec::new() };
        let (wanted, removed) = (self.listed("on"), self.listed("remove"));
        let mut found: Vec<String> = entries
            .flatten()
            .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
            .filter(|name| ID.is_match(name) && !removed.contains(name))
            .filter(|name| self.folder.join(name).is_dir() && !linked(&self.folder.join(name)))
            .collect();
        found.sort();
        found.retain(|name| wanted.contains(name));
        found
    }

    /// The files of one kind (its folder in an add-on) ending in `ending`, in the add-ons that
    /// are on: only those, never anything else.
    pub fn files(&self, kind: &str, ending: &str) -> Vec<AddonFile> {
        let mut found = Vec::new();
        for id in self.on() {
            let folder = self.folder.join(&id).join(kind);
            if !folder.is_dir() || linked(&folder) {
                continue;
            }
            let label = manifest_name(&self.folder.join(&id)).unwrap_or_else(|| id.clone());
            let Ok(entries) = std::fs::read_dir(&folder) else { continue };
            let mut names: Vec<String> = entries.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_string)).collect();
            names.sort_by_key(|name| name.to_lowercase());
            for name in names {
                let path = folder.join(&name);
                if name.to_lowercase().ends_with(ending) && path.is_file() && !linked(&path) {
                    found.push(AddonFile { path, id: id.clone(), label: label.clone() });
                }
            }
        }
        found
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// An add-on folder in `data` with a manifest of `name`, switched on when `on`.
    pub fn make(data: &Path, id: &str, name: &str, on: bool) -> PathBuf {
        let folder = data.join("addons").join(id);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(MANIFEST), serde_json::json!({"id": id, "api": 1, "name": name}).to_string()).unwrap();
        if on {
            let state = data.join(STATE);
            let mut listed: Vec<String> = std::fs::read_to_string(&state)
                .ok()
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .and_then(|given| given.get("on").cloned())
                .and_then(|on| serde_json::from_value(on).ok())
                .unwrap_or_default();
            listed.push(id.to_string());
            std::fs::write(state, serde_json::json!({"version": 1, "on": listed}).to_string()).unwrap();
        }
        folder
    }

    #[test]
    fn only_the_files_of_addons_that_are_on() {
        let data = crate::tests::scratch("addons");
        let calm = make(&data, "calm-things", "  Calm   things ", true);
        let off = make(&data, "off-pack", "Off", false);
        for folder in [&calm, &off] {
            std::fs::create_dir_all(folder.join("themes")).unwrap();
            std::fs::write(folder.join("themes").join("Dusk.JSON"), "{}").unwrap();
            std::fs::write(folder.join("themes").join("notes.txt"), "x").unwrap();
        }
        let found = Addons::of(&data).files("themes", ".json");
        let listed: Vec<_> = found.iter().map(|one| (one.id.as_str(), one.label.as_str(), one.path.file_name().unwrap().to_str().unwrap())).collect();
        assert_eq!(listed, [("calm-things", "Calm things", "Dusk.JSON")]);
        // A manifest the add-on code would refuse: the add-on is named by its id.
        std::fs::write(calm.join(MANIFEST), r#"{"id": "calm-things", "api": 9, "name": "Calm"}"#).unwrap();
        assert_eq!(Addons::of(&data).files("themes", ".json")[0].label, "calm-things");
        let _ = std::fs::remove_dir_all(data);
    }
}
