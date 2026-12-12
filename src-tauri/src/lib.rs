/* SPDX-License-Identifier: MPL-2.0 */
mod reading_store;
mod library_store;
mod obsidian_file;
mod sync_store;
mod book_conflict;
mod sync_http;
use sync_http::{SyncHttp, sync_http_request, sync_binary_request};
use sync_store::{SyncStore, read_sync_snapshot, commit_sync_snapshot, apply_sync_highlights, apply_sync_book_metadata, resolve_sync_book_conflict, resolve_sync_remote_book_conflict, insert_sync_book};
use obsidian_file::{ExportSession, choose_obsidian_note, write_obsidian_note, supports_obsidian_file_export};
use library_store::{LibraryStore, list_library, read_publication, import_publication};
use reading_store::{ReadingStore, read_reading_state, write_reading_state, migrate_reading_state};
use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_dialog::init());
    builder.manage(ExportSession::default())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = dir.join("minima.sqlite3");
            app.manage(Mutex::new(ReadingStore::open(&db)?));
            app.manage(Mutex::new(LibraryStore::open(&db)?));
            app.manage(Mutex::new(SyncStore::open(&db)?));
            app.manage(SyncHttp::new()?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![read_reading_state, write_reading_state, migrate_reading_state, list_library, read_publication, import_publication, choose_obsidian_note, write_obsidian_note, supports_obsidian_file_export, read_sync_snapshot, commit_sync_snapshot, apply_sync_highlights, apply_sync_book_metadata, resolve_sync_book_conflict, resolve_sync_remote_book_conflict, insert_sync_book, sync_http_request, sync_binary_request])
        .run(tauri::generate_context!())
        .expect("error running Minima");
}
