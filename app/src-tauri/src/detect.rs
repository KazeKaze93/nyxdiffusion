//! What is already on this machine: folders of models, ComfyUI installs (whose Style Grid packs
//! and tool models can be copied once), and the data of NyxDiffusion's earlier name (NyxxWorks)
//! inside reForge or ComfyUI.

use std::path::{Path, PathBuf};

use nyxd_server::{moving, transfer};

use crate::places::Places;

pub fn is_comfyui(folder: &Path) -> bool {
    folder.join("main.py").is_file() && folder.join("comfy").is_dir()
}

/// A WebUI of the A1111 family (A1111, Forge, reForge): its launch script and its modules.
pub fn is_webui(folder: &Path) -> bool {
    folder.join("webui.py").is_file() && folder.join("modules").is_dir()
}

/// The Style Grid extension of a WebUI, whatever folder it was cloned into: the one in
/// extensions/ with its script, the first by name when there are several.
pub fn webui_style_grid(webui: &Path) -> Option<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(webui.join("extensions"))
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|folder| folder.join("scripts").join("style_grid.py").is_file())
        .collect();
    found.sort();
    found.into_iter().next()
}

/// What a folder offered to copy from is: "comfyui", "webui" (a WebUI with Style Grid), or None.
pub fn source_kind(folder: &Path) -> Option<&'static str> {
    if is_comfyui(folder) {
        Some("comfyui")
    } else if is_webui(folder) && webui_style_grid(folder).is_some() {
        Some("webui")
    } else {
        None
    }
}

/// How a folder of models is laid out: "webui" (the models/ of A1111, Forge or reForge),
/// "stability-matrix" (StableDiffusion, Lora, ...) or "comfyui" (checkpoints, loras,
/// diffusion_models, ...); None when it is none of them.
pub fn model_layout(folder: &Path) -> Option<&'static str> {
    if transfer::is_models(folder) && !folder.join("StableDiffusion").is_dir() {
        Some("webui")
    } else if ["StableDiffusion", "Lora", "DiffusionModels"].iter().any(|name| folder.join(name).is_dir()) {
        Some("stability-matrix")
    } else if ["checkpoints", "loras", "diffusion_models", "unet"].iter().any(|name| folder.join(name).is_dir()) {
        Some("comfyui")
    } else {
        None
    }
}

/// What a system leaves in a folder nobody has put anything into.
const LEFT_BY_SYSTEM: [&str; 3] = ["desktop.ini", "Thumbs.db", ".DS_Store"];

fn is_empty(folder: &Path) -> bool {
    std::fs::read_dir(folder).is_ok_and(|entries| entries.flatten().all(|entry| LEFT_BY_SYSTEM.iter().any(|name| entry.file_name().eq_ignore_ascii_case(name))))
}

/// The folder of models chosen on the set-up page and its layout. The models/ of a ComfyUI or a
/// WebUI is taken when the program's own folder was chosen. An empty folder, or the offered one
/// (Places::new_models), which is made here, gets ComfyUI's folders; one inside the program
/// itself does not, since an update or the uninstaller may clean it.
pub fn take_models(chosen: &Path, places: &Places) -> Result<(PathBuf, &'static str), String> {
    if !chosen.is_absolute() {
        return Err("Choose a folder.".into());
    }
    if let Some(layout) = model_layout(chosen) {
        return Ok((chosen.to_path_buf(), layout));
    }
    if is_comfyui(chosen) || is_webui(chosen) {
        let models = chosen.join("models");
        if let Some(layout) = model_layout(&models) {
            return Ok((models, layout));
        }
    }
    let offered = places.new_models();
    if !moving::same(chosen, &offered) {
        if !chosen.is_dir() {
            return Err(format!("The folder {} is not there. Choose another one.", chosen.display()));
        }
        if !is_empty(chosen) {
            return Err("No folders of models were found in this folder. Choose the models folder of Stability Matrix, ComfyUI, A1111, Forge or reForge, or an empty folder.".into());
        }
        if [&places.root, &places.code, &places.library].iter().any(|own| moving::within(chosen, own)) && !moving::within(chosen, &offered) {
            return Err("That is a folder of the program itself. Choose one outside it.".into());
        }
    }
    for kind in nyxd_server::hf::KINDS {
        std::fs::create_dir_all(chosen.join(kind)).map_err(|error| format!("Nothing can be written into the folder {}: {error}.", chosen.display()))?;
    }
    Ok((chosen.to_path_buf(), "comfyui"))
}

/// The folders of a WebUI's models by kind, written for the engine as ComfyUI's
/// extra_model_paths.yaml: before the core's own, so what is downloaded goes where the WebUI
/// reads it too.
pub fn write_webui_folders(models: &Path, file: &Path) -> Result<(), String> {
    let mut text = String::from("nyxdiffusion_models:\n  is_default: true\n");
    for (kind, folders) in transfer::model_places(models) {
        text += &format!("  {kind}: |-\n");
        // Each goes to the front of the list in turn: the last one written ends up first.
        for folder in folders.iter().rev() {
            text += &format!("    {}\n", folder.to_string_lossy().replace('\\', "/"));
        }
    }
    std::fs::write(file, text).map_err(|error| format!("The file {} could not be written: {error}.", file.display()))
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

/// WebUIs with Style Grid: Stability Matrix's packages, then those beside the app or a few
/// levels up under their usual folder names.
pub fn webui_folders(code: &Path) -> Vec<String> {
    let mut found = Vec::new();
    if let Some(library) = stability_matrix() {
        if let Ok(entries) = std::fs::read_dir(library.join("Packages")) {
            let mut folders: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).collect();
            folders.sort();
            for folder in folders {
                if source_kind(&folder) == Some("webui") {
                    push(&mut found, folder);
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
        for name in WEBUI_NAMES {
            let candidate = folder.join(name);
            if source_kind(&candidate) == Some("webui") {
                push(&mut found, candidate);
            }
        }
    }
    found
}

/// The folder names WebUIs are usually cloned or unpacked into.
const WEBUI_NAMES: [&str; 5] = ["stable-diffusion-webui", "stable-diffusion-webui-forge", "stable-diffusion-webui-reForge", "reforge", "webui"];

/// Folders of models: Stability Matrix's shared one, the models/ of each ComfyUI found and of the
/// WebUIs near the app (those of Stability Matrix lead to its shared one), then the one made here.
pub fn model_folders(comfyui: &[String], places: &Places) -> Vec<String> {
    let mut found = Vec::new();
    if let Some(library) = stability_matrix() {
        let models = library.join("Models");
        if model_layout(&models).is_some() {
            push(&mut found, models);
        }
    }
    let near = places.code.ancestors().skip(1).take(4).flat_map(|folder| WEBUI_NAMES.map(|name| folder.join(name))).filter(|folder| is_webui(folder));
    let own = places.new_models();
    for models in comfyui.iter().map(PathBuf::from).chain(near).map(|folder| folder.join("models")).chain([own]) {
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

/// Copy one file under a name of its own and give it its own only when it is whole: a copy that
/// stops half way (a full disk, the app closed) is not taken for the file later.
fn copy_whole(from: &Path, to: &Path) -> Result<(), String> {
    let mut name = to.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    let part = to.with_file_name(name);
    std::fs::copy(from, &part).and_then(|_| std::fs::rename(&part, to)).map_err(|error| {
        let _ = std::fs::remove_file(&part);
        format!("{}: {error}", from.display())
    })
}

/// Copy a library folder into another, file by file. What the launcher wrote for itself there
/// is left behind; nothing is moved or deleted. The library's own index comes last: until all of
/// it is there the folder holds no library (`has_library`), so a copy that stopped is done again.
/// Returns how many files were copied.
pub fn copy_library(from: &Path, to: &Path) -> Result<usize, String> {
    const SKIP: [&str; 4] = ["standalone.json", "standalone_paths.yaml", "models_paths.yaml", "nodes"];  // what an earlier launcher wrote
    let mut copied = 0;
    let mut last = Vec::new();
    let mut stack = vec![(from.to_path_buf(), to.to_path_buf())];
    while let Some((source, target)) = stack.pop() {
        std::fs::create_dir_all(&target).map_err(|error| format!("{}: {error}", target.display()))?;
        let entries = std::fs::read_dir(&source).map_err(|error| format!("{}: {error}", source.display()))?;
        for entry in entries.flatten() {
            let name = entry.file_name();
            if source == from && LIBRARY.iter().any(|one| name.to_string_lossy().eq_ignore_ascii_case(one)) && entry.path().is_file() {
                last.push(name);
                continue;
            }
            if source == from && SKIP.iter().any(|skip| name.to_string_lossy().eq_ignore_ascii_case(skip)) {
                continue;
            }
            let kind = entry.file_type().map_err(|error| error.to_string())?;
            if kind.is_dir() {
                stack.push((entry.path(), target.join(&name)));
            } else if kind.is_file() {
                copy_whole(&entry.path(), &target.join(&name))?;
                copied += 1;
            }
        }
    }
    for name in last {
        copy_whole(&from.join(&name), &to.join(&name))?;
        copied += 1;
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
                copy_whole(&entry.path(), &into)?;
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
        copy_whole(&listed, &to.model_paths)?;
        copied += 1;
    }
    for (from, into) in pairs {
        copied += copy_missing(&from, &into)?;
    }
    Ok(copied)
}

/// Copy from a WebUI the Style Grid's packs and thumbnails: the packs in the WebUI's own folder
/// (beside styles.csv) and in the extension's styles/, and the thumbnails of its data folder
/// (<WebUI>/style_grid, or the extension's data/ of an older Style Grid or a WebUI without a data
/// path). Nothing there is changed, and no file NyxDiffusion has already is replaced. Returns how
/// many files were copied.
pub fn copy_from_webui(webui: &Path, to: &ToolFolders) -> Result<usize, String> {
    let Some(extension) = webui_style_grid(webui) else {
        return Ok(0);
    };
    let mut copied = 0;
    std::fs::create_dir_all(&to.style_grid).map_err(|error| format!("{}: {error}", to.style_grid.display()))?;
    for folder in [webui.to_path_buf(), extension.join("styles")] {
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let is_pack = name.to_string_lossy().to_lowercase().ends_with(".csv");
            let into = to.style_grid.join(&name);
            if is_pack && entry.file_type().is_ok_and(|kind| kind.is_file()) && !into.exists() {
                copy_whole(&entry.path(), &into)?;
                copied += 1;
            }
        }
    }
    for data in [webui.join("style_grid"), extension.join("data")] {
        copied += copy_missing(&data.join("thumbnails"), &to.style_grid.join("thumbnails"))?;
    }
    Ok(copied)
}

/// Copy from a folder offered on the first start, by what it is (source_kind).
pub fn copy_from_source(source: &Path, to: &ToolFolders) -> Result<usize, String> {
    match source_kind(source) {
        Some("comfyui") => copy_from_comfyui(source, to),
        Some("webui") => copy_from_webui(source, to),
        _ => Err(NOT_A_SOURCE.into()),
    }
}

/// Said when a folder to copy from is neither.
pub const NOT_A_SOURCE: &str = "That folder is neither ComfyUI nor an A1111, Forge or reForge with Style Grid.";

/// What makes a folder a library: its database, or the index.json a library was kept in before.
const LIBRARY: [&str; 2] = ["library.db", "index.json"];

/// Whether a library folder already holds a library: its database (library.db), or the
/// index.json a library was kept in before (the engine moves that into the database).
pub fn has_library(folder: &Path) -> bool {
    LIBRARY.iter().any(|name| folder.join(name).is_file())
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

    /// A WebUI with Style Grid cloned as `extension`, a pack beside its styles.csv, one in the
    /// extension's styles/ and thumbnails in the extension's data/ and the WebUI's style_grid/.
    fn webui(root: &Path, extension: &str) -> PathBuf {
        let webui = root.join("reforge");
        std::fs::create_dir_all(webui.join("modules")).unwrap();
        std::fs::write(webui.join("webui.py"), "").unwrap();
        let grid = webui.join("extensions").join(extension);
        std::fs::create_dir_all(grid.join("scripts")).unwrap();
        std::fs::write(grid.join("scripts").join("style_grid.py"), "").unwrap();
        std::fs::create_dir_all(grid.join("styles")).unwrap();
        std::fs::create_dir_all(grid.join("samples")).unwrap();
        std::fs::create_dir_all(grid.join("data").join("thumbnails")).unwrap();
        std::fs::create_dir_all(webui.join("style_grid").join("thumbnails")).unwrap();
        std::fs::write(webui.join("styles_root.csv"), "root").unwrap();
        std::fs::write(webui.join("params.txt"), "not a pack").unwrap();
        std::fs::write(grid.join("styles").join("styles_own.csv"), "own").unwrap();
        std::fs::write(grid.join("samples").join("styles_demo.csv"), "demo").unwrap();
        std::fs::write(grid.join("data").join("thumbnails").join("aa.webp"), "").unwrap();
        std::fs::write(webui.join("style_grid").join("thumbnails").join("bb.webp"), "").unwrap();
        std::fs::write(grid.join("data").join("favorites.json"), "{}").unwrap();
        webui
    }

    fn folders_in(root: &Path) -> ToolFolders {
        ToolFolders {
            preprocessors: root.join("Engine").join("preprocessors"),
            textfix: root.join("Engine").join("textfix"),
            style_grid: root.join("Library").join("style_grid"),
            model_paths: root.join("Engine").join("extra_model_paths.yaml"),
        }
    }

    #[test]
    fn a_webui_with_style_grid_is_a_source_and_one_without_is_not() {
        let root = scratch("webui-kind");
        let webui = webui(&root, "style-grid-renamed");
        assert_eq!(source_kind(&webui), Some("webui"), "the extension is told by its script, not its folder's name");
        assert_eq!(webui_style_grid(&webui), Some(webui.join("extensions").join("style-grid-renamed")));
        std::fs::remove_file(webui.join("extensions").join("style-grid-renamed").join("scripts").join("style_grid.py")).unwrap();
        assert_eq!(source_kind(&webui), None, "a WebUI without Style Grid has nothing to give");
        std::fs::create_dir_all(webui.join("comfy")).unwrap();
        std::fs::write(webui.join("main.py"), "").unwrap();
        assert_eq!(source_kind(&webui), Some("comfyui"));
        assert_eq!(source_kind(&root.join("nowhere")), None);
        assert_eq!(copy_from_source(&root.join("nowhere"), &folders_in(&root)), Err(NOT_A_SOURCE.to_string()));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_webuis_packs_and_thumbnails_are_copied_once_without_replacing() {
        let root = scratch("webui-copy");
        let webui = webui(&root, "sd-webui-style-organizer");
        let to = folders_in(&root);
        std::fs::create_dir_all(&to.style_grid).unwrap();
        std::fs::write(to.style_grid.join("styles_own.csv"), "mine").unwrap();
        // styles_root.csv, aa.webp and bb.webp; styles_own.csv is there already.
        assert_eq!(copy_from_source(&webui, &to).unwrap(), 3);
        assert_eq!(std::fs::read_to_string(to.style_grid.join("styles_root.csv")).unwrap(), "root");
        assert_eq!(std::fs::read_to_string(to.style_grid.join("styles_own.csv")).unwrap(), "mine", "a file there already is kept");
        assert!(to.style_grid.join("thumbnails").join("aa.webp").is_file(), "an older Style Grid's data/");
        assert!(to.style_grid.join("thumbnails").join("bb.webp").is_file(), "the WebUI's style_grid/");
        for left in ["params.txt", "styles_demo.csv", "favorites.json"] {
            assert!(!to.style_grid.join(left).exists(), "{left} is not a pack of the WebUI");
        }
        assert!(!to.preprocessors.exists() && !to.model_paths.exists(), "a WebUI gives no tool models");
        assert!(webui.join("styles_root.csv").is_file(), "nothing is moved");
        assert_eq!(copy_from_source(&webui, &to).unwrap(), 0, "a second time copies nothing");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn shell_004_a_library_copied_half_way_is_not_taken_for_one() {
        let root = scratch("library-half");
        let (from, to) = (root.join("from"), root.join("to"));
        std::fs::create_dir_all(from.join("pictures")).unwrap();
        for name in ["library.db", "index.json", "library.db-wal", "pictures/a.png", "standalone.json"] {
            std::fs::write(from.join(name), "x").unwrap();
        }
        // A folder where a picture is to go: the copy stops there, as on a full disk.
        std::fs::create_dir_all(to.join("pictures").join("a.png").join("in the way")).unwrap();
        assert!(copy_library(&from, &to).is_err());
        assert!(!has_library(&to), "the next try would not go on");
        assert!(!to.join("pictures").join("a.png.part").exists());
        std::fs::remove_dir_all(to.join("pictures")).unwrap();
        assert_eq!(copy_library(&from, &to).unwrap(), 4);
        assert!(has_library(&to) && to.join("library.db-wal").is_file() && to.join("pictures").join("a.png").is_file());
        assert!(!to.join("standalone.json").exists());
        let _ = std::fs::remove_dir_all(root);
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

    fn places_in(root: &Path) -> Places {
        Places {
            root: root.to_path_buf(),
            code: root.join("code"),
            library: root.join("Library"),
            gone: false,
            engine: root.join("Engine"),
            logs: root.join("Logs"),
            settings: root.join("settings.toml"),
        }
    }

    #[test]
    fn shell_024_somebody_without_models_gets_a_folder_for_them() {
        let root = scratch("no-models");
        let app = root.join("app");
        let places = places_in(&app);
        std::fs::create_dir_all(places.library.join("empty")).unwrap();
        let offered = places.new_models();
        assert!(!offered.exists() && model_folders(&[], &places).iter().all(|folder| !Path::new(folder).starts_with(&app)));
        assert_eq!(take_models(&offered, &places), Ok((offered.clone(), "comfyui")), "made when it is agreed to");
        for kind in ["checkpoints", "loras", "vae", "embeddings", "diffusion_models", "text_encoders"] {
            assert!(offered.join(kind).is_dir(), "{kind}");
        }
        assert_eq!(take_models(&offered, &places), Ok((offered.clone(), "comfyui")), "a second time");
        assert_eq!(model_folders(&[], &places).last(), Some(&offered.to_string_lossy().into_owned()), "found from then on");
        // Any empty folder too, and one with only what the system leaves in it.
        let own = root.join("My models");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(own.join("desktop.ini"), "").unwrap();
        assert_eq!(take_models(&own, &places), Ok((own.clone(), "comfyui")));
        assert!(own.join("checkpoints").is_dir());
        // Not one with something else in it, one that is not there, or one of the program's own.
        let full = root.join("full");
        std::fs::create_dir_all(&full).unwrap();
        std::fs::write(full.join("holiday.jpg"), "").unwrap();
        for refused in [full.clone(), root.join("nowhere"), places.library.join("empty"), PathBuf::new(), PathBuf::from("Models")] {
            assert!(take_models(&refused, &places).is_err(), "{}", refused.display());
        }
        assert_eq!(std::fs::read_dir(&full).unwrap().count(), 1, "nothing is made in a folder that is refused");
        assert!(!root.join("nowhere").exists() && std::fs::read_dir(places.library.join("empty")).unwrap().next().is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn shell_025_the_models_of_a_webui_are_known_by_its_own_names() {
        let root = scratch("webui-models");
        let places = places_in(&root.join("app"));
        let webui = root.join("stable-diffusion-webui");
        let models = webui.join("models");
        for folder in ["models/Stable-diffusion", "models/Lora", "models/LyCORIS", "models/VAE", "models/ESRGAN", "embeddings", "modules"] {
            std::fs::create_dir_all(webui.join(folder)).unwrap();
        }
        assert_eq!(model_layout(&models), Some("webui"), "by its checkpoints' folder");
        std::fs::write(webui.join("webui.py"), "").unwrap();
        assert_eq!(take_models(&webui, &places), Ok((models.clone(), "webui")), "the WebUI's own folder chosen");
        let file = root.join("webui_paths.yaml");
        write_webui_folders(&models, &file).unwrap();
        let text = std::fs::read_to_string(&file).unwrap();
        let base = webui.to_string_lossy().replace('\\', "/");
        for (kind, folders) in [
            ("checkpoints", vec!["models/Stable-diffusion"]),
            ("loras", vec!["models/LyCORIS", "models/Lora"]), // the last is read first: downloads go there
            ("vae", vec!["models/VAE"]),
            ("embeddings", vec!["embeddings"]),
            ("controlnet", vec!["models/ControlNet"]), // not there yet: its usual name
            ("upscale_models", vec!["models/ESRGAN"]),
        ] {
            let lines: String = folders.iter().map(|folder| format!("    {base}/{folder}\n")).collect();
            assert!(text.contains(&format!("  {kind}: |-\n{lines}")), "{kind}: {text}");
        }
        assert!(text.starts_with("nyxdiffusion_models:\n  is_default: true\n"));
        assert_eq!(std::fs::read_dir(&models).unwrap().count(), 5, "nothing is made in the WebUI");
        // A WebUI never started has models/ without checkpoints.
        std::fs::remove_dir(models.join("Stable-diffusion")).unwrap();
        assert_eq!(model_layout(&models), Some("webui"), "by the WebUI around it");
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
