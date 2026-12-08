/* SPDX-License-Identifier: MPL-2.0 */
mod reading_store;
mod library_store;
use library_store::{LibraryStore, list_library, read_publication, import_publication};
use reading_store::{ReadingStore, read_reading_state, write_reading_state, migrate_reading_state};
use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = dir.join("minima.sqlite3");
            app.manage(Mutex::new(ReadingStore::open(&db)?));
            app.manage(Mutex::new(LibraryStore::open(&db)?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![read_reading_state, write_reading_state, migrate_reading_state, list_library, read_publication, import_publication])
        .run(tauri::generate_context!())
        .expect("error running Minima");
}
