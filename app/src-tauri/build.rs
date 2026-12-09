fn main() {
    // The app's own commands, so that capabilities can allow them one by one: the page the
    // engine serves (a remote origin to Tauri) may only call page_state.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "setup_info",
            "save_setup",
            "start_engine",
            "engine_status",
            "open_log",
            "page_state",
        ]),
    ))
    .expect("failed to run the Tauri build script");
}
