/* SPDX-License-Identifier: MPL-2.0 */
mod book_conflict;
mod library_store;
mod obsidian_file;
mod reading_store;
mod sync_auth;
mod sync_foreground;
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
use sync_auth::NativeTokenSender;
use sync_foreground::{
    acquire_sync_session, cancel_sync_run, finish_sync_run, SyncForegroundState,
};
use sync_http::{
    sync_provider_binary, sync_provider_request, SyncRequestState, SyncSessionCounter,
};
use sync_provider::{
    cancel_sync_connect, connect_sync_provider, disconnect_sync_provider, platform_seams,
    read_sync_settings, reauthorize_sync_provider, AuthorizationFlow, ProbeFactory,
    ProviderLifecycle, SetupSeams, SyncProviderStore, SyncSettingsState,
};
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
/// serialized into a response. The request state, the settings reader, the
/// lifecycle and the foreground ticket table each own their own provider-store
/// connection, so no guard is ever shared between them; all four share one
/// session counter, and the settings reader and foreground state share one
/// admission watermark.
struct NativeState<P: ProbeFactory, F: AuthorizationFlow> {
    session: SyncSessionCounter,
    secrets: Arc<SecretStore>,
    requests: SyncRequestState,
    settings: Arc<SyncSettingsState>,
    lifecycle: Arc<ProviderLifecycle<P, F>>,
    foreground: Arc<SyncForegroundState>,
}

/// Construct the provider-scoped state from the database path, an explicit
/// credential port and the setup seams.
///
/// The caller chooses the secret backend, so startup cannot fail because a
/// platform credential backend is missing: `SecretStore::platform()` returns the
/// fail-closed form and the failure surfaces at command time. Construction does
/// no provider, credential or network I/O.
fn native_state<P, F>(
    db: &Path,
    secrets: Arc<SecretStore>,
    seams: SetupSeams<P, F>,
) -> Result<NativeState<P, F>, Box<dyn std::error::Error>>
where
    P: ProbeFactory,
    F: AuthorizationFlow,
{
    // Generation 1 is the first valid JavaScript-safe session; approval,
    // activation and disconnect advance it.
    let session = SyncSessionCounter::new(1);
    // The request gate shares the lifecycle's access-token cache, so a connect
    // seeds a live token, and a reauthorize or disconnect clears it for both
    // paths. Its own bounded token client refreshes an absent or expired entry.
    let requests = SyncRequestState::new(
        SyncProviderStore::open(db)?,
        Arc::clone(&secrets),
        session.clone(),
        Arc::clone(&seams.tokens),
        Arc::new(
            NativeTokenSender::new().map_err(|_| "the token exchange client could not be built")?,
        ),
    )?;
    // The settings reader owns its own connection to the same database, so it
    // never shares a guard with the request path.
    let settings = Arc::new(SyncSettingsState::new(
        SyncProviderStore::open(db)?,
        Arc::clone(&secrets),
    ));
    let lifecycle = Arc::new(ProviderLifecycle::new(
        SyncProviderStore::open(db)?,
        Arc::clone(&secrets),
        session.clone(),
        seams,
    ));
    // The ticket table reads the same database, sees the same process
    // generation and asks the same credential port for presence. It shares the
    // settings reader's admission watermark, so a reservation and
    // `read_sync_settings` cannot disagree about the next free correlation.
    let foreground = Arc::new(SyncForegroundState::new(
        SyncProviderStore::open(db)?,
        Arc::clone(&secrets),
        session.clone(),
        settings.admission_watermark(),
    ));
    Ok(NativeState {
        session,
        secrets,
        requests,
        settings,
        lifecycle,
        foreground,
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
            // The token client is built here but sends nothing; a missing
            // credential backend still starts the application.
            let seams =
                platform_seams().map_err(|_| "the token exchange client could not be built")?;
            let state = native_state(&db, Arc::new(SecretStore::platform()), seams)?;
            app.manage(state.session);
            app.manage(state.secrets);
            app.manage(state.requests);
            app.manage(state.settings);
            app.manage(state.lifecycle);
            app.manage(Arc::clone(&state.foreground));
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
            connect_sync_provider,
            reauthorize_sync_provider,
            cancel_sync_connect,
            disconnect_sync_provider,
            acquire_sync_session,
            cancel_sync_run,
            finish_sync_run,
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
    use crate::sync_auth::{AccessTokenCache, SystemClock};
    use crate::sync_http::{Request, SyncErrorCode};
    use crate::sync_provider::fake::{self, ScriptedFlow, ScriptedProbes};
    use crate::sync_provider::{
        ConnectInput, DisclosureConsent, DisclosureInput, ProviderKind, ReauthorizeInput,
        WebdavCredential, DISCLOSURE_CATEGORIES, DISCLOSURE_VERSION,
    };
    use crate::sync_secret::fake::FakeBackend;
    use crate::sync_secret::{
        BackendError, CredentialAddress, ProviderKey, SecretBackend, SecretOutcome,
    };
    use std::time::Duration;

    const DAV: &str = "https://dav.example.test/books";
    const DAV_PASSWORD: &str = "SENTINEL-PASSWORD";

    /// Resolve the credential address the current row publishes.
    fn current_grant_address(db: &Path, kind: ProviderKind) -> CredentialAddress {
        let store = SyncProviderStore::open(db).expect("provider store");
        let row = store
            .snapshot()
            .expect("snapshot")
            .into_iter()
            .find(|row| row.kind == kind)
            .expect("provider row");
        let key = match kind {
            ProviderKind::Dropbox => ProviderKey::Dropbox,
            ProviderKind::Webdav => ProviderKey::Webdav,
        };
        CredentialAddress::new(key, row.grant_id.as_deref().expect("grant id"))
            .expect("valid credential address")
    }

    /// Build the managed bundle over injected setup seams.
    fn assembled<P, F>(
        db: &Path,
        secrets: Arc<SecretStore>,
        probes: P,
        flow: F,
    ) -> NativeState<P, F>
    where
        P: ProbeFactory,
        F: AuthorizationFlow,
    {
        native_state(
            db,
            secrets,
            SetupSeams {
                tokens: Arc::new(AccessTokenCache::new(Arc::new(SystemClock))),
                probes: Arc::new(probes),
                flow: Arc::new(flow),
            },
        )
        .expect("state")
    }

    fn webdav_connect() -> ConnectInput {
        ConnectInput::Webdav {
            destination: DAV.to_string(),
            credential: WebdavCredential::Basic {
                username: "reader".to_string(),
                password: DAV_PASSWORD.to_string(),
            },
        }
    }

    fn webdav_reauthorize() -> ReauthorizeInput {
        ReauthorizeInput::Webdav {
            credential: WebdavCredential::Bearer {
                token: "SENTINEL-NEW-BEARER".to_string(),
            },
        }
    }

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
        let state = native_state(
            Path::new(":memory:"),
            unavailable_secrets(),
            platform_seams().expect("production seams build"),
        )
        .expect("state");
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
    fn handler_list_registers_the_provider_and_foreground_commands_exactly_once() {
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
        for command in [
            "connect_sync_provider",
            "reauthorize_sync_provider",
            "cancel_sync_connect",
            "disconnect_sync_provider",
        ] {
            assert!(handlers.contains(command), "missing handler: {command}");
        }
        for command in ["acquire_sync_session", "cancel_sync_run", "finish_sync_run"] {
            assert_eq!(
                handlers.matches(command).count(),
                1,
                "foreground handler must be registered exactly once: {command}"
            );
        }
        assert!(!handlers.contains("sync_http_request"));
        assert!(!handlers.contains("sync_binary_request"));
        // The foreground ticket state is managed by the composition root; the
        // same source scan proves the managed bundle carries it.
        assert!(production.contains("app.manage(Arc::clone(&state.foreground))"));
    }

    #[test]
    fn native_state_shares_the_generation_watermark_and_store_with_foreground() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let backend = FakeBackend::new();
        let secrets: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
            Arc::clone(&backend) as Arc<dyn SecretBackend>,
            Duration::from_millis(100),
        ));
        let state = assembled(
            &db,
            Arc::clone(&secrets),
            ScriptedProbes::new(fake::webdav_connect_script()),
            ScriptedFlow::new(Vec::new()),
        );
        let disclosure: DisclosureInput = serde_json::from_value(serde_json::json!({
            "destination": DAV,
            "disclosureVersion": 1,
            "categories": [
                "library-metadata",
                "highlights-and-notes",
                "per-device-progress",
                "referenced-epub-files"
            ]
        }))
        .expect("disclosure shape");
        tauri::async_runtime::block_on(
            state
                .lifecycle
                .connect_disclosed(webdav_connect(), Some(disclosure)),
        )
        .expect("a consented connect activates");

        // Advance the shared generation so a foreground state holding its own
        // counter would answer with a different number.
        let advanced = state.session.advance();
        let caller =
            crate::sync_foreground::CallerIdentity::from_parts("main", Some("tauri://localhost"));
        let run = state
            .foreground
            .acquire(&caller, "1")
            .expect("the consented configuration admits one run");
        let run = serde_json::to_value(run).expect("run serializes");
        assert_eq!(run["provider"]["session"], serde_json::json!(advanced));
        assert_eq!(run["scope"]["destination"], serde_json::json!(DAV));

        // The reservation advanced the settings reader's own watermark: the
        // two surfaces share one mark over the same native library.
        let settings =
            serde_json::to_value(state.settings.snapshot().expect("settings")).expect("snapshot");
        assert_eq!(settings["admissionWatermark"], "1");
    }

    #[test]
    fn startup_succeeds_while_every_credential_backend_is_unavailable() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        {
            let mut store = SyncProviderStore::open(&db).expect("provider store");
            // Publication approval (disclosure) is part of transport authority,
            // so the row is approved, consented and verified like a real setup.
            let grant = store.allocate_grant_id().expect("grant id");
            let consent = DisclosureConsent {
                destination: DAV.to_string(),
                disclosure_version: DISCLOSURE_VERSION,
                categories: DISCLOSURE_CATEGORIES,
            };
            assert!(store
                .approve_grant_disclosed_owned(
                    ProviderKind::Webdav,
                    DAV,
                    None,
                    &grant,
                    Some(&consent),
                    None,
                )
                .expect("approve")
                .is_some());
            let approved = store.snapshot().expect("snapshot").remove(0);
            assert!(store
                .record_verification_success(&approved)
                .expect("verify"));
        }

        let secrets = unavailable_secrets();
        let state = native_state(
            &db,
            Arc::clone(&secrets),
            platform_seams().expect("production seams build"),
        )
        .expect("startup survives");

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

    #[test]
    fn a_failed_verification_blocks_requests_without_loading_a_credential() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let backend = FakeBackend::new();
        let secrets: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
            Arc::clone(&backend) as Arc<dyn SecretBackend>,
            Duration::from_millis(100),
        ));
        // The folder check passes, the probe readback carries a weak validator.
        let probes = ScriptedProbes::new(vec![
            fake::ok(fake::reply(207)),
            fake::ok(fake::reply(201)),
            fake::ok(fake::read_reply("minima-probe-create", "W/\"weak\"")),
            fake::ok(fake::reply(204)),
        ]);
        let state = assembled(
            &db,
            Arc::clone(&secrets),
            probes,
            ScriptedFlow::new(Vec::new()),
        );

        let failure = tauri::async_runtime::block_on(state.lifecycle.connect(webdav_connect()))
            .expect_err("a weak validator must not activate");
        assert_eq!(failure.code, SyncErrorCode::VerificationFailed);

        // The row records the failure and the current generation is unchanged,
        // so the request gate fails on the state before resolving anything.
        let reads = backend.reads();
        let Err(error) = tauri::async_runtime::block_on(state.requests.provider_request(
            ProviderKind::Webdav,
            state.session.current(),
            DAV,
            &journal_get(),
        )) else {
            panic!("a failed provider must stay closed");
        };
        assert_eq!(error.code, SyncErrorCode::VerificationFailed);
        assert_eq!(backend.reads(), reads, "the gate runs before the load");
    }

    #[test]
    fn reauthorize_invalidates_the_previous_generation_without_provider_io() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let backend = FakeBackend::new();
        let secrets: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
            Arc::clone(&backend) as Arc<dyn SecretBackend>,
            Duration::from_millis(100),
        ));
        // One connect and one reauthorize each run a folder check and a probe.
        let mut script = fake::webdav_connect_script();
        script.extend(fake::webdav_connect_script());
        let state = assembled(
            &db,
            Arc::clone(&secrets),
            ScriptedProbes::new(script),
            ScriptedFlow::new(Vec::new()),
        );

        let activated = tauri::async_runtime::block_on(state.lifecycle.connect(webdav_connect()))
            .expect("connect");
        let reauthorized =
            tauri::async_runtime::block_on(state.lifecycle.reauthorize(webdav_reauthorize()))
                .expect("reauthorize");
        assert_ne!(reauthorized.session, activated.session);
        assert_eq!(reauthorized.session, state.session.current());

        let reads = backend.reads();
        let Err(error) = tauri::async_runtime::block_on(state.requests.provider_request(
            ProviderKind::Webdav,
            activated.session,
            DAV,
            &journal_get(),
        )) else {
            panic!("the pre-reauthorize generation must not resolve");
        };
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_eq!(backend.reads(), reads);
    }

    #[test]
    fn disconnect_invalidates_the_previous_generation_without_provider_io() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let backend = FakeBackend::new();
        let secrets: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
            Arc::clone(&backend) as Arc<dyn SecretBackend>,
            Duration::from_millis(100),
        ));
        let state = assembled(
            &db,
            Arc::clone(&secrets),
            ScriptedProbes::new(fake::webdav_connect_script()),
            ScriptedFlow::new(Vec::new()),
        );

        let session = tauri::async_runtime::block_on(state.lifecycle.connect(webdav_connect()))
            .expect("connect");
        assert_eq!(session.session, state.session.current());
        let address = current_grant_address(&db, ProviderKind::Webdav);
        assert_eq!(
            secrets.load(&address),
            SecretOutcome::Loaded(crate::sync_secret::SecretCredential::WebdavBasic {
                username: "reader".to_string(),
                password: DAV_PASSWORD.to_string(),
            })
        );

        tauri::async_runtime::block_on(state.lifecycle.disconnect(ProviderKind::Webdav))
            .expect("disconnect");
        assert_ne!(state.session.current(), session.session);
        assert_eq!(
            secrets.load(&address),
            SecretOutcome::Absent,
            "the credential is deleted"
        );

        // The pre-disconnect generation is inert and touches no credential.
        let reads = backend.reads();
        let Err(error) = tauri::async_runtime::block_on(state.requests.provider_request(
            ProviderKind::Webdav,
            session.session,
            DAV,
            &journal_get(),
        )) else {
            panic!("a revoked session must not resolve");
        };
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_eq!(backend.reads(), reads);

        let snapshot = serde_json::to_value(state.settings.snapshot().expect("snapshot"))
            .expect("snapshot serializes");
        assert_eq!(snapshot["provider"]["verification"], "unverified");
        assert_eq!(snapshot["provider"]["active"], false);
        assert_eq!(snapshot["provider"]["credentialPresent"], false);
    }

    #[test]
    fn disconnect_leaves_library_reading_and_note_rows_untouched() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        // The real stores create the shared tables, so the counts below are the
        // library, reading-state and journal rows a disconnect must not touch.
        {
            let _reading = ReadingStore::open(&db).expect("reading store");
            let _library = LibraryStore::open(&db).expect("library store");
            let _sync = SyncStore::open(&db).expect("sync store");
        }
        let connection = rusqlite::Connection::open(&db).expect("connection");
        connection
            .execute(
                "INSERT INTO books (id, title, author, filename, data) VALUES ('b1','T','A','b.epub', x'00')",
                [],
            )
            .expect("book row");
        connection
            .execute(
                "INSERT INTO reading_states (book_id, payload) VALUES ('b1','{}')",
                [],
            )
            .expect("reading row");
        let count = |table: &str| -> i64 {
            connection
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .expect("count")
        };
        let before = ["books", "reading_states", "sync_document", "sync_outbox"].map(count);

        let backend = FakeBackend::new();
        let secrets: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
            Arc::clone(&backend) as Arc<dyn SecretBackend>,
            Duration::from_millis(100),
        ));
        let state = assembled(
            &db,
            secrets,
            ScriptedProbes::new(fake::webdav_connect_script()),
            ScriptedFlow::new(Vec::new()),
        );
        tauri::async_runtime::block_on(state.lifecycle.connect(webdav_connect())).expect("connect");
        tauri::async_runtime::block_on(state.lifecycle.disconnect(ProviderKind::Webdav))
            .expect("disconnect");

        let after = ["books", "reading_states", "sync_document", "sync_outbox"].map(count);
        assert_eq!(before, after);
        assert_eq!(before[0], 1, "the fixture row is observable");
    }
}
