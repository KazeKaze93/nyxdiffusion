//! What is already on this machine: ComfyUI installs, a Stability Matrix models folder, and the
//! data of NyxDiffusion's earlier name (NyxxWorks) inside reForge or ComfyUI.

use std::path::{Path, PathBuf};

pub fn is_comfyui(folder: &Path) -> bool {
    folder.join("main.py").is_file() && folder.join("comfy").is_dir()
}

/// ComfyUI's own Python: its venv, or the portable build's.
pub fn find_python(comfyui: &Path) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    for venv in ["venv", ".venv"] {
        candidates.push(comfyui.join(venv).join("Scripts").join("python.exe"));
        candidates.push(comfyui.join(venv).join("bin").join("python"));
    }
    if let Some(parent) = comfyui.parent() {
        candidates.push(parent.join("python_embeded").join("python.exe"));
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// Stability Matrix's data folder, from the pointer it keeps in the roaming app data.
pub fn stability_matrix() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    let text = std::fs::read_to_string(PathBuf::from(appdata).join("StabilityMatrix").join("library.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let path = PathBuf::from(value.get("LibraryPath")?.as_str()?);
    path.is_dir().then_some(path)
}

fn push(found: &mut Vec<String>, path: PathBuf) {
    let text = path.to_string_lossy().trim_end_matches(['\\', '/']).to_string();
    if !found.iter().any(|known| known.eq_ignore_ascii_case(&text)) {
        found.push(text);
    }
}

/// ComfyUI folders: Stability Matrix's packages, then those beside the app or a few levels up.
pub fn comfyui_folders(code: &Path) -> Vec<String> {
    let mut found = Vec::new();
    if let Some(library) = stability_matrix() {
        if let Ok(entries) = std::fs::read_dir(library.join("Packages")) {
            for entry in entries.flatten() {
                for folder in [entry.path(), entry.path().join("ComfyUI")] {
                    if is_comfyui(&folder) {
                        push(&mut found, folder);
                    }
                }
            }
        }
    }
    let mut folder = code.to_path_buf();
    for _ in 0..4 {
        match folder.parent() {
            Some(parent) => folder = parent.to_path_buf(),
            None => break,
        }
        for name in ["ComfyUI", "ComfyUI_windows_portable"] {
            for candidate in [folder.join(name), folder.join(name).join("ComfyUI")] {
                if is_comfyui(&candidate) {
                    push(&mut found, candidate);
                }
            }
        }
    }
    // On Linux ComfyUI is most often cloned into the home folder.
    if !cfg!(windows) {
        if let Some(home) = std::env::var_os("HOME").filter(|home| !home.is_empty()) {
            let home = PathBuf::from(home);
            for candidate in [home.join("ComfyUI"), home.join("comfy").join("ComfyUI")] {
                if is_comfyui(&candidate) {
                    push(&mut found, candidate);
                }
            }
        }
    }
    found
}

/// Folders of models laid out as Stability Matrix lays them out.
pub fn model_folders() -> Vec<String> {
    let mut found = Vec::new();
    if let Some(library) = stability_matrix() {
        let models = library.join("Models");
        if models.join("StableDiffusion").is_dir() || models.join("Lora").is_dir() {
            push(&mut found, models);
        }
    }
    found
}

/// The data folders of NyxxWorks (the earlier name) installed as an extension of reForge or a
/// node pack of ComfyUI in Stability Matrix's packages: those that hold a library.
pub fn old_data() -> Vec<String> {
    let mut found = Vec::new();
    let Some(library) = stability_matrix() else { return found };
    let Ok(entries) = std::fs::read_dir(library.join("Packages")) else { return found };
    for entry in entries.flatten() {
        for place in ["extensions", "custom_nodes"] {
            let data = entry.path().join(place).join("nyxxworks").join("data");
            if data.join("index.json").is_file() {
                push(&mut found, data);
            }
        }
    }
    found
}

/// Copy a library folder into another, file by file. What the launcher wrote for itself there
/// is left behind; nothing is moved or deleted. Returns how many files were copied.
pub fn copy_library(from: &Path, to: &Path) -> Result<usize, String> {
    const SKIP: [&str; 4] = ["standalone.json", "standalone_paths.yaml", "models_paths.yaml", "nodes"];
    let mut copied = 0;
    let mut stack = vec![(from.to_path_buf(), to.to_path_buf())];
    while let Some((source, target)) = stack.pop() {
        std::fs::create_dir_all(&target).map_err(|error| format!("{}: {error}", target.display()))?;
        let entries = std::fs::read_dir(&source).map_err(|error| format!("{}: {error}", source.display()))?;
        for entry in entries.flatten() {
            let name = entry.file_name();
            if source == from && SKIP.iter().any(|skip| name.to_string_lossy().eq_ignore_ascii_case(skip)) {
                continue;
            }
            let kind = entry.file_type().map_err(|error| error.to_string())?;
            if kind.is_dir() {
                stack.push((entry.path(), target.join(&name)));
            } else if kind.is_file() {
                std::fs::copy(entry.path(), target.join(&name))
                    .map_err(|error| format!("{}: {error}", entry.path().display()))?;
                copied += 1;
            }
        }
    }
    Ok(copied)
}

/// Whether a library folder already holds a library.
pub fn has_library(folder: &Path) -> bool {
    folder.join("index.json").is_file()
}
