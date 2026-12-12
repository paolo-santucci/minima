/* SPDX-License-Identifier: MPL-2.0 */
mod book_conflict;
mod library_store;
mod obsidian_file;
mod reading_store;
mod sync_auth;
mod sync_http;
mod sync_provider;
mod sync_secret;
mod sync_store;
mod sync_verify;
use library_store::{import_publication, list_library, read_publication, LibraryStore};
use obsidian_file::{
    choose_obsidian_note, supports_obsidian_file_export, write_obsidian_note, ExportSession,
};
use reading_store::{migrate_reading_state, read_reading_state, write_reading_state, ReadingStore};
use std::path::Path;
use std::sync::{Arc, Mutex};
use sync_http::{
    sync_provider_binary, sync_provider_request, SyncRequestState, SyncSessionCounter,
};
use sync_provider::{read_sync_settings, SyncProviderStore, SyncSettingsState};
use sync_secret::SecretStore;
use sync_store::{
    apply_sync_book_metadata, apply_sync_highlights, commit_sync_snapshot, insert_sync_book,
    read_sync_snapshot, resolve_sync_book_conflict, resolve_sync_remote_book_conflict, SyncStore,
};
use tauri::Manager;

/// Non-secret native state shared by the provider-scoped commands.
///
/// `secrets` is the credential port handle, not a credential: no token, refresh
/// token or keyring identifier is stored here, and nothing in this bundle is
/// serialized into a response. The request state owns its own provider-store
/// connection and a clone of the session counter.
struct NativeState {
    session: SyncSessionCounter,
    secrets: Arc<SecretStore>,
    requests: SyncRequestState,
    settings: Arc<SyncSettingsState>,
}

/// Construct the provider-scoped state from the database path and an explicit
/// credential port.
///
/// The caller chooses the secret backend, so startup cannot fail because a
/// platform credential backend is missing: `SecretStore::platform()` returns the
/// fail-closed form and the failure surfaces at command time. Construction does
/// no provider, credential or network I/O.
fn native_state(
    db: &Path,
    secrets: Arc<SecretStore>,
) -> Result<NativeState, Box<dyn std::error::Error>> {
    // Generation 1 is the first valid JavaScript-safe session; approval,
    // activation and disconnect advance it (TASK-18).
    let session = SyncSessionCounter::new(1);
    let requests = SyncRequestState::new(
        SyncProviderStore::open(db)?,
        Arc::clone(&secrets),
        session.clone(),
    )?;
    // The settings reader owns its own connection to the same database, so it
    // never shares a guard with the request path.
    let settings = Arc::new(SyncSettingsState::new(
        SyncProviderStore::open(db)?,
        Arc::clone(&secrets),
    ));
    Ok(NativeState {
        session,
        secrets,
        requests,
        settings,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    builder
        .manage(ExportSession::default())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = dir.join("minima.sqlite3");
            app.manage(Mutex::new(ReadingStore::open(&db)?));
            app.manage(Mutex::new(LibraryStore::open(&db)?));
            app.manage(Mutex::new(SyncStore::open(&db)?));
            let state = native_state(&db, Arc::new(SecretStore::platform()))?;
            app.manage(state.session);
            app.manage(state.secrets);
            app.manage(state.requests);
            app.manage(state.settings);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_reading_state,
            write_reading_state,
            migrate_reading_state,
            list_library,
            read_publication,
            import_publication,
            choose_obsidian_note,
            write_obsidian_note,
            supports_obsidian_file_export,
            read_sync_snapshot,
            commit_sync_snapshot,
            apply_sync_highlights,
            apply_sync_book_metadata,
            resolve_sync_book_conflict,
            resolve_sync_remote_book_conflict,
            insert_sync_book,
            read_sync_settings,
            sync_provider_request,
            sync_provider_binary
        ])
        .run(tauri::generate_context!())
        .expect("error running Minima");
}

#[cfg(test)]
mod tests {
    //! Composition-root tests for the provider-scoped state bundle.
    //!
    //! The tests build the same bundle `run()` manages, with an injected
    //! in-memory credential backend, so the real gate order runs without a
    //! session bus, provider server or WebView. `tauri::test` is not enabled for
    //! this crate (the manifest belongs to TASK-06), so the tests call the
    //! command cores that the registered commands delegate to, and assert the
    //! single compiled handler list against this file's own source.

    use super::*;
    use crate::sync_http::{Request, SyncErrorCode};
    use crate::sync_provider::ProviderKind;
    use crate::sync_secret::fake::FakeBackend;
    use crate::sync_secret::{BackendError, ProviderKey, SecretBackend, SecretOutcome};
    use std::time::Duration;

    const DAV: &str = "https://dav.example.test/books";

    /// A failing backend makes any credential load observable: a stale-session
    /// request that loaded one would fail with a secure-storage code instead of
    /// `StaleSession`.
    fn unavailable_secrets() -> Arc<SecretStore> {
        Arc::new(SecretStore::with_backend(
            FakeBackend::failing(BackendError::Unavailable) as Arc<dyn SecretBackend>,
            Duration::from_millis(100),
        ))
    }

    fn journal_get() -> Request {
        serde_json::from_value(serde_json::json!({
            "method": "GET",
            "url": format!("{DAV}/minima-journal-v1.json"),
            "headers": {},
            "body": null
        }))
        .expect("request shape")
    }

    #[test]
    fn provider_scoped_commands_reject_a_stale_generation_without_provider_io() {
        // The provider store is empty and the credential backend fails, so any
        // provider read would resolve to `Unapproved` and any credential load to
        // `SecureStorageUnavailable`. `StaleSession` therefore proves the
        // generation gate ran first and touched neither.
        let state = native_state(Path::new(":memory:"), unavailable_secrets()).expect("state");
        let request = journal_get();

        let Err(text) = tauri::async_runtime::block_on(state.requests.provider_request(
            ProviderKind::Webdav,
            0,
            DAV,
            &request,
        )) else {
            panic!("stale text request must not resolve");
        };
        assert_eq!(text.code, SyncErrorCode::StaleSession);

        let Err(binary) = tauri::async_runtime::block_on(state.requests.provider_binary(
            ProviderKind::Webdav,
            0,
            DAV,
            &request,
        )) else {
            panic!("stale binary request must not resolve");
        };
        assert_eq!(binary.code, SyncErrorCode::StaleSession);
    }

    #[test]
    fn handler_list_contains_only_the_provider_scoped_transport() {
        const SOURCE: &str = include_str!("lib.rs");
        // Inspect only the production half: this test body also names the
        // macro and the removed commands, so the whole file would match
        // itself.
        let production = &SOURCE[..SOURCE.find("#[cfg(test)]").expect("test module")];
        assert_eq!(production.matches("tauri::generate_handler![").count(), 1);
        let start = production
            .find("tauri::generate_handler![")
            .expect("handler macro present");
        let rest = &production[start..];
        let end = rest.find(']').expect("handler list closes");
        let handlers = &rest[..end];

        assert!(handlers.contains("sync_provider_request"));
        assert!(handlers.contains("sync_provider_binary"));
        assert!(handlers.contains("read_sync_settings"));
        assert!(!handlers.contains("sync_http_request"));
        assert!(!handlers.contains("sync_binary_request"));
    }

    #[test]
    fn startup_succeeds_while_every_credential_backend_is_unavailable() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        {
            let mut store = SyncProviderStore::open(&db).expect("provider store");
            assert!(store
                .approve(ProviderKind::Webdav, DAV, None, None)
                .expect("approve"));
            let approved = store.snapshot().expect("snapshot").remove(0);
            assert!(store
                .record_verification_success(&approved)
                .expect("verify"));
        }

        let secrets = unavailable_secrets();
        let state = native_state(&db, Arc::clone(&secrets)).expect("startup survives");

        assert_eq!(
            state.secrets.load(ProviderKey::Webdav),
            SecretOutcome::Unavailable
        );
        let snapshot = serde_json::to_value(state.settings.snapshot().expect("settings snapshot"))
            .expect("snapshot serializes");
        assert_eq!(snapshot["secureStorage"], "unavailable");
        assert_eq!(snapshot["provider"]["kind"], "webdav");
        assert_eq!(snapshot["provider"]["credentialPresent"], false);
        let Err(error) = tauri::async_runtime::block_on(state.requests.provider_request(
            ProviderKind::Webdav,
            state.session.current(),
            DAV,
            &journal_get(),
        )) else {
            panic!("an unavailable backend must not resolve a request");
        };
        assert_eq!(error.code, SyncErrorCode::SecureStorageUnavailable);
    }
}
