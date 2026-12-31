#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod explorer;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(explorer::Explorer::default())
        .invoke_handler(tauri::generate_handler![
            explorer::choose_scan_root,
            explorer::prepare_rescan,
            explorer::start_scan,
            explorer::get_scan_status,
            explorer::cancel_scan,
            explorer::get_children,
            explorer::get_directories,
            explorer::get_node_details,
            explorer::query_index,
            explorer::get_file_types,
            explorer::get_changes,
            explorer::get_directory_trail,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run FileScape");
}
