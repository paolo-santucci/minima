/* SPDX-License-Identifier: MPL-2.0 */
mod reading_store;
use reading_store::{ReadingStore, read_reading_state, write_reading_state, migrate_reading_state};
use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let store = ReadingStore::open(&dir.join("minima.sqlite3"))?;
            app.manage(Mutex::new(store));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![read_reading_state, write_reading_state, migrate_reading_state])
        .run(tauri::generate_context!())
        .expect("error running Minima");
}
