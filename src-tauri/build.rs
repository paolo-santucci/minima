/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
/// Every command registered in `generate_handler!`; the AppManifest generates one
/// allow/deny permission per entry and the capability grants each `allow-*` to
/// window "main". Drift is caught by scripts/native-config.test.mjs (NFR-02).
const COMMANDS: &[&str] = &[
    "list_library",
    "read_publication",
    "import_local_publication",
    "choose_obsidian_note",
    "write_obsidian_note",
    "supports_obsidian_file_export",
    "share_note",
    "read_sync_snapshot",
    "commit_sync_snapshot",
    "apply_sync_highlights",
    "apply_sync_book_metadata",
    "resolve_sync_book_conflict",
    "resolve_sync_remote_book_conflict",
    "insert_sync_book",
    "read_sync_settings",
    "connect_sync_provider",
    "reauthorize_sync_provider",
    "cancel_sync_connect",
    "disconnect_sync_provider",
    "acquire_sync_session",
    "cancel_sync_run",
    "finish_sync_run",
    "sync_provider_request",
    "sync_provider_binary",
    "acquire_book_lease",
    "release_book_lease",
    "write_leased_reading_state",
    "read_publication_v2",
    "read_reading_state_v2",
    "list_materialization_catalog",
    "apply_sync_publication",
    "resolve_sync_annotation",
    "install_sync_content",
    "redownload_sync_content",
    "verify_sync_recoverability",
    "evict_sync_content",
    "remove_sync_publication",
    "restore_sync_publication",
    "adopt_sync_resume",
    "read_cover_thumbnail",
    "write_cover_thumbnail",
    "settings_load",
    "settings_save",
    "settings_reset",
    "backfill_catalog_metadata",
    "list_reading_marks",
    "clear_book_highlights",
    "download_remote_object",
    "cancel_remote_download",
    "upload_cover_object",
    "download_cover_object",
    "delete_cloud_book",
    "replace_sync_library",
    "read_vault",
    "choose_vault_folder",
    "choose_vault_subfolder",
    "list_vault_folders",
    "find_vault_note",
    "create_vault_note",
    "create_vault_quote",
    "write_vault_cover",
    "read_book_details",
    "edit_book_metadata",
    "set_status_bar_hidden",
    "take_highlight_link",
    "open_feedback_email",
    "open_support_page",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri build"); // same failure behavior as tauri_build::build()
}
