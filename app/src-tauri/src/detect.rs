//! What is already on this machine: folders of models, ComfyUI installs (whose Style Grid packs
//! and tool models can be copied once), and the data of NyxDiffusion's earlier name (NyxxWorks)
//! inside reForge or ComfyUI.

use std::path::{Path, PathBuf};

pub fn is_comfyui(folder: &Path) -> bool {
    folder.join("main.py").is_file() && folder.join("comfy").is_dir()
}

/// How a folder of models is laid out: "stability-matrix" (StableDiffusion, Lora, ...) or
/// "comfyui" (checkpoints, loras, diffusion_models, ...); None when it is neither.
pub fn model_layout(folder: &Path) -> Option<&'static str> {
    if ["StableDiffusion", "Lora", "DiffusionModels"].iter().any(|name| folder.join(name).is_dir()) {
        Some("stability-matrix")
    } else if ["checkpoints", "loras", "diffusion_models", "unet"].iter().any(|name| folder.join(name).is_dir()) {
        Some("comfyui")
    } else {
        None
    }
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

/// Folders of models: Stability Matrix's shared one, then the models/ of each ComfyUI found.
pub fn model_folders(comfyui: &[String]) -> Vec<String> {
    let mut found = Vec::new();
    if let Some(library) = stability_matrix() {
        let models = library.join("Models");
        if model_layout(&models).is_some() {
            push(&mut found, models);
        }
    }
    for folder in comfyui {
        let models = PathBuf::from(folder).join("models");
        if model_layout(&models).is_some() {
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
            if has_library(&data) {
                push(&mut found, data);
            }
        }
    }
    found
}

/// Copy a library folder into another, file by file. What the launcher wrote for itself there
/// is left behind; nothing is moved or deleted. Returns how many files were copied.
pub fn copy_library(from: &Path, to: &Path) -> Result<usize, String> {
    const SKIP: [&str; 4] = ["standalone.json", "standalone_paths.yaml", "models_paths.yaml", "nodes"];  // what an earlier launcher wrote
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

/// Copy a folder into another, file by file, leaving every file the target has already.
/// Returns how many files were copied; a source that is not there copies nothing.
pub fn copy_missing(from: &Path, to: &Path) -> Result<usize, String> {
    if !from.is_dir() {
        return Ok(0);
    }
    let mut copied = 0;
    let mut stack = vec![(from.to_path_buf(), to.to_path_buf())];
    while let Some((source, target)) = stack.pop() {
        std::fs::create_dir_all(&target).map_err(|error| format!("{}: {error}", target.display()))?;
        let entries = std::fs::read_dir(&source).map_err(|error| format!("{}: {error}", source.display()))?;
        for entry in entries.flatten() {
            let kind = entry.file_type().map_err(|error| error.to_string())?;
            let into = target.join(entry.file_name());
            if kind.is_dir() {
                stack.push((entry.path(), into));
            } else if kind.is_file() && !into.exists() {
                std::fs::copy(entry.path(), &into).map_err(|error| format!("{}: {error}", entry.path().display()))?;
                copied += 1;
            }
        }
    }
    Ok(copied)
}

/// Where NyxDiffusion keeps what it once took from a ComfyUI install.
pub struct ToolFolders {
    /// The ControlNet preprocessors' models (comfyui_controlnet_aux's ckpts).
    pub preprocessors: PathBuf,
    /// The text tool's detector models (sd-text-fix's models).
    pub textfix: PathBuf,
    /// A copy of the ComfyUI Style Grid's folder: packs, imports/, thumbnails/, samples/.
    pub style_grid: PathBuf,
    /// A copy of ComfyUI's extra_model_paths.yaml: the folders of models it lists besides its
    /// own models/ (all of them, in a ComfyUI of Stability Matrix).
    pub model_paths: PathBuf,
}

/// Copy from a ComfyUI install what NyxDiffusion used to read in it: its extra_model_paths.yaml,
/// the preprocessors' models, the text tool's models, and the Style Grid's packs and thumbnails (from ComfyUI's user folder,
/// and the packs an older Style Grid kept in its own folder). Nothing there is changed, and no
/// file NyxDiffusion has already is replaced. Returns how many files were copied.
pub fn copy_from_comfyui(comfyui: &Path, to: &ToolFolders) -> Result<usize, String> {
    let nodes = comfyui.join("custom_nodes");
    let grid = nodes.join("sd-comfyui-style-organizer");
    let pairs = [
        (nodes.join("comfyui_controlnet_aux").join("ckpts"), to.preprocessors.clone()),
        (nodes.join("sd-text-fix").join("models"), to.textfix.clone()),
        (comfyui.join("user").join("style_grid"), to.style_grid.clone()),
        (grid.join("data"), to.style_grid.clone()),
        (grid.join("imports"), to.style_grid.join("imports")),
        (grid.join("samples"), to.style_grid.join("samples")),
    ];
    let mut copied = 0;
    let listed = comfyui.join("extra_model_paths.yaml");
    if listed.is_file() && !to.model_paths.exists() {
        if let Some(parent) = to.model_paths.parent() {
            std::fs::create_dir_all(parent).map_err(|error| format!("{}: {error}", parent.display()))?;
        }
        std::fs::copy(&listed, &to.model_paths).map_err(|error| format!("{}: {error}", listed.display()))?;
        copied += 1;
    }
    for (from, into) in pairs {
        copied += copy_missing(&from, &into)?;
    }
    Ok(copied)
}

/// Whether a library folder already holds a library: its database (library.db), or the
/// index.json a library was kept in before (the engine moves that into the database).
pub fn has_library(folder: &Path) -> bool {
    ["library.db", "index.json"].iter().any(|name| folder.join(name).is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("nyxd-detect-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn layouts_are_told_by_their_folders() {
        let root = scratch("layout");
        assert_eq!(model_layout(&root), None);
        std::fs::create_dir_all(root.join("loras")).unwrap();
        assert_eq!(model_layout(&root), Some("comfyui"));
        std::fs::create_dir_all(root.join("StableDiffusion")).unwrap();
        assert_eq!(model_layout(&root), Some("stability-matrix"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_library_is_told_by_its_database_or_its_old_index() {
        let root = scratch("library");
        assert!(!has_library(&root), "an empty folder");
        std::fs::create_dir_all(root.join("library.db")).unwrap();
        assert!(!has_library(&root), "a folder by that name is not a database");
        std::fs::remove_dir(root.join("library.db")).unwrap();
        std::fs::write(root.join("index.json.bak"), "{}").unwrap();
        std::fs::write(root.join("library.db-wal"), "").unwrap();
        assert!(!has_library(&root), "what is left beside a library is not one");
        std::fs::write(root.join("index.json"), "{}").unwrap();
        assert!(has_library(&root));
        std::fs::remove_file(root.join("index.json")).unwrap();
        std::fs::write(root.join("library.db"), "").unwrap();
        assert!(has_library(&root));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn what_comfyui_had_is_copied_once_without_replacing() {
        let root = scratch("copy");
        let comfyui = root.join("ComfyUI");
        let ckpts = comfyui.join("custom_nodes").join("comfyui_controlnet_aux").join("ckpts").join("yzd-v");
        std::fs::create_dir_all(&ckpts).unwrap();
        std::fs::write(ckpts.join("dw.onnx"), "model").unwrap();
        let user = comfyui.join("user").join("style_grid");
        std::fs::create_dir_all(user.join("thumbnails")).unwrap();
        std::fs::write(user.join("pack.csv"), "theirs").unwrap();
        std::fs::write(user.join("thumbnails").join("a.webp"), "picture").unwrap();
        std::fs::write(comfyui.join("extra_model_paths.yaml"), "a: {}").unwrap();
        let to = ToolFolders { preprocessors: root.join("Engine").join("preprocessors"), textfix: root.join("Engine").join("textfix"),
                               style_grid: root.join("Library").join("style_grid"), model_paths: root.join("Engine").join("extra_model_paths.yaml") };
        std::fs::create_dir_all(&to.style_grid).unwrap();
        std::fs::write(to.style_grid.join("pack.csv"), "mine").unwrap();
        assert_eq!(copy_from_comfyui(&comfyui, &to).unwrap(), 3);
        assert!(to.model_paths.is_file(), "the folders of models it lists come along");
        assert!(to.preprocessors.join("yzd-v").join("dw.onnx").is_file());
        assert!(to.style_grid.join("thumbnails").join("a.webp").is_file());
        assert_eq!(std::fs::read_to_string(to.style_grid.join("pack.csv")).unwrap(), "mine", "a file there already is kept");
        assert_eq!(copy_from_comfyui(&comfyui, &to).unwrap(), 0, "a second time copies nothing");
        assert!(user.join("pack.csv").is_file(), "nothing is taken from ComfyUI");
        let _ = std::fs::remove_dir_all(&root);
    }
}
