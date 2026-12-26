fn main() {
    // The app's own commands, so that capabilities can allow them one by one: the page the
    // engine serves (a remote origin to Tauri) may only call page_state, set_language, set_look, set_scale, the updater's,
    // problem_report, open_logs, pick_folder, open_folder, show_saved,
    // save_folders and save_place.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "setup_info",
            "save_setup",
            "source_kind",
            "start_engine",
            "engine_status",
            "engine_lines",
            "open_log_window",
            "problem_report",
            "open_logs",
            "pick_folder",
            "open_folder",
            "show_saved",
            "save_folders",
            "save_place",
            "save_report",
            "open_issue",
            "report_fits",
            "copy_text",
            "page_state",
            "set_language",
            "set_look",
            "set_scale",
            "look",
            "words",
            "update_state",
            "update_check",
            "update_install",
            "update_auto",
        ]),
    ))
    .expect("failed to run the Tauri build script");
}
