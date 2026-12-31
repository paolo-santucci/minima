/* SPDX-License-Identifier: MPL-2.0 */
mod book_conflict;
mod book_details;
mod bounded_xml;
mod catalog_backfill;
mod catalog_schema;
mod cloud_objects;
mod content_store;
mod cover_object_store;
mod cover_objects;
mod cover_thumbnails;
mod epub_metadata;
mod epub_preflight;
#[cfg(target_os = "android")]
mod export_plugin;
mod feedback;
mod highlight_clear;
mod highlight_link;
#[cfg(target_os = "ios")]
mod ios_sheets;
#[cfg(target_os = "ios")]
mod ios_viewport;
mod ipc_support;
mod journal_catalog;
mod library_replacement;
mod library_store;
mod local_import;
mod materialization_commands;
mod materialization_store;
mod metadata_edit;
mod note_share;
mod object_download;
mod obsidian_file;
mod reader_lease;
mod reading_marks;
mod reading_store;
mod remote_transfer;
mod restore_publication;
mod settings_store;
mod status_bar;
mod support;
mod sync_auth;
mod sync_cancel;
mod sync_foreground;
mod sync_http;
mod sync_provider;
mod sync_secret;
mod sync_store;
mod sync_verify;
mod vault;
#[cfg(target_os = "android")]
mod vault_android;
#[cfg(desktop)]
mod vault_desktop;
#[cfg(any(target_os = "android", test))]
mod vault_documents;
#[cfg(not(target_os = "android"))]
mod vault_files;
#[cfg(target_os = "ios")]
mod vault_ios;
mod vault_port;
use book_details::read_book_details;
use catalog_backfill::{backfill_catalog_metadata, CatalogBackfill};
use cloud_objects::delete_cloud_book;
use cover_object_store::CoverObjectStore;
use cover_objects::{download_cover_object, upload_cover_object};
use cover_thumbnails::{read_cover_thumbnail, write_cover_thumbnail, CoverStore};
use feedback::open_feedback_email;
use highlight_clear::{clear_book_highlights, HighlightClearStore};
use highlight_link::{take_highlight_link, OpenedLink};
use library_replacement::{replace_sync_library, LibraryReplacementStore};
use library_store::{list_library, read_publication, read_publication_v2, LibraryStore};
use local_import::import_local_publication;
use materialization_commands::{
    adopt_sync_resume, apply_sync_publication, evict_sync_content, install_sync_content,
    redownload_sync_content, remove_sync_publication, resolve_sync_annotation,
    restore_sync_publication,
};
use metadata_edit::edit_book_metadata;
use note_share::share_note;
use object_download::{cancel_remote_download, download_remote_object};
use obsidian_file::{
    choose_obsidian_note, supports_obsidian_file_export, write_obsidian_note, ExportSession,
};
use reader_lease::{acquire_book_lease, release_book_lease, BookLeaseRegistry, WindowId};
use reading_marks::{list_reading_marks, ReadingMarksStore};
use reading_store::{read_reading_state_v2, write_leased_reading_state, ReadingStore};
use remote_transfer::RemoteTransfers;
use settings_store::{settings_load, settings_reset, settings_save, SettingsStore};
use status_bar::set_status_bar_hidden;
use std::path::Path;
use std::sync::{Arc, Mutex};
use support::open_support_page;
use sync_auth::NativeTokenSender;
use sync_foreground::{
    acquire_sync_session, cancel_sync_run, finish_sync_run, SyncForegroundState,
};
use sync_http::{
    sync_provider_binary, sync_provider_request, verify_sync_recoverability, RecoverabilityState,
    SyncRequestState, SyncSessionCounter,
};
use sync_provider::{
    cancel_sync_connect, connect_sync_provider, disconnect_sync_provider, platform_seams,
    read_sync_settings, reauthorize_sync_provider, AuthorizationFlow, PlatformCallback,
    ProbeFactory, ProviderLifecycle, SetupSeams, SyncProviderStore, SyncSettingsState,
    SystemBrowser,
};
use sync_secret::SecretStore;
use sync_store::{
    apply_sync_book_metadata, apply_sync_highlights, commit_sync_snapshot, insert_sync_book,
    list_materialization_catalog, read_sync_snapshot, resolve_sync_book_conflict,
    resolve_sync_remote_book_conflict, SyncStore,
};
use tauri::{webview::PageLoadEvent, Manager};
use vault::{
    choose_vault_folder, choose_vault_subfolder, create_vault_note, create_vault_quote,
    find_vault_note, list_vault_folders, read_vault, write_vault_cover, VaultStore,
};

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
    recoverability: Arc<RecoverabilityState>,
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
    let recoverability = Arc::new(
        RecoverabilityState::open(db, Arc::clone(&foreground))
            .map_err(|_| "the recoverability store could not be opened")?,
    );
    Ok(NativeState {
        recoverability,
        session,
        secrets,
        requests,
        settings,
        lifecycle,
        foreground,
    })
}

/// Register every state a command resolves at run time; a missing entry would
/// only surface when that command is invoked.
///
/// The one lease registry created here is what makes reader saves and
/// materialization of a book mutually exclusive.
fn manage_state<M, Run, P, F>(
    app: &M,
    db: &Path,
    state: NativeState<P, F>,
) -> Result<(), Box<dyn std::error::Error>>
where
    M: Manager<Run>,
    Run: tauri::Runtime,
    P: ProbeFactory + Send + Sync + 'static,
    F: AuthorizationFlow + Send + Sync + 'static,
{
    app.manage(Mutex::new(ReadingStore::open(db)?));
    app.manage(Mutex::new(ReadingMarksStore::open(db)?));
    app.manage(Mutex::new(HighlightClearStore::open(db)?));
    app.manage(Mutex::new(LibraryReplacementStore::open(db)?));
    app.manage(Mutex::new(LibraryStore::open(db)?));
    app.manage(Mutex::new(SettingsStore::open(db)?));
    app.manage(Mutex::new(CatalogBackfill::open(db)?));
    app.manage(Mutex::new(VaultStore::open(
        db,
        vault::platform::host(app, db),
    )?));
    app.manage(RemoteTransfers::default());
    app.manage(Mutex::new(CoverStore::open(db)?));
    app.manage(Mutex::new(CoverObjectStore::open(db)?));
    app.manage(Mutex::new(SyncStore::open(db)?));
    app.manage(materialization_commands::open(db)?);
    app.manage(Arc::new(BookLeaseRegistry::new()));
    app.manage(state.session);
    app.manage(state.secrets);
    app.manage(state.requests);
    app.manage(state.settings);
    app.manage(state.lifecycle);
    app.manage(Arc::clone(&state.foreground));
    app.manage(state.recoverability);
    Ok(())
}

/// Revoke the leases held by one webview's current document.
///
/// Never waits: a book with a transaction in flight is freed when it settles.
fn release_webview_leases<M, R>(manager: &M, label: &str)
where
    M: Manager<R>,
    R: tauri::Runtime,
{
    let owner = WindowId::from_parts(label, None);
    // Setup may still be migrating: nothing can be leased before the registry
    // is managed, so there is nothing to revoke.
    let Some(registry) = manager.try_state::<Arc<BookLeaseRegistry>>() else {
        return;
    };
    // A poisoned registry already refuses every later admission.
    let _ = registry.teardown_window(&owner);
}

/// The `id` of the Flatpak manifest. It is not the Tauri identifier, which cannot hold an
/// underscore; on the session bus a sandbox may own only names under this id.
#[cfg(target_os = "linux")]
const FLATPAK_ID: &str = "io.github.paolo_santucci.minima";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_dialog::init());
    // A link opened on Linux starts the application again: the new process hands its arguments to
    // the running one and ends here, before it opens the database.
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(
        tauri_plugin_single_instance::Builder::new()
            .dbus_id(FLATPAK_ID)
            .callback(|app, arguments, _| {
                highlight_link::open(app, arguments);
                if let Some(window) = app.get_webview_window("main") {
                    // The desktop decides whether a window may come to the front.
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(export_plugin::init());
    builder
        .manage(ExportSession::default())
        // Managed before setup: a link can start the application.
        .manage(OpenedLink::default())
        .setup(|app| {
            #[cfg(target_os = "linux")]
            highlight_link::open(app.handle(), std::env::args());
            #[cfg(target_os = "ios")]
            ios_viewport::fill_screen(app, "main")?;
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = dir.join("minima.sqlite3");
            // The token client is built here but sends nothing; a missing
            // credential backend still starts the application.
            #[cfg(desktop)]
            let browser = SystemBrowser;
            #[cfg(mobile)]
            let browser = SystemBrowser(app.handle().clone());
            let callback = Arc::new(PlatformCallback::default());
            // The event loop below hands opened links to the pending flow.
            #[cfg(mobile)]
            app.manage(Arc::clone(&callback));
            let seams = platform_seams(browser, callback)
                .map_err(|_| "the token exchange client could not be built")?;
            let state = native_state(&db, Arc::new(SecretStore::platform()), seams)?;
            manage_state(app, &db, state)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_library,
            read_publication,
            import_local_publication,
            choose_obsidian_note,
            write_obsidian_note,
            supports_obsidian_file_export,
            share_note,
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
            sync_provider_binary,
            acquire_book_lease,
            release_book_lease,
            write_leased_reading_state,
            read_publication_v2,
            read_reading_state_v2,
            list_materialization_catalog,
            apply_sync_publication,
            resolve_sync_annotation,
            install_sync_content,
            redownload_sync_content,
            verify_sync_recoverability,
            evict_sync_content,
            remove_sync_publication,
            restore_sync_publication,
            adopt_sync_resume,
            read_cover_thumbnail,
            write_cover_thumbnail,
            settings_load,
            settings_save,
            settings_reset,
            backfill_catalog_metadata,
            list_reading_marks,
            clear_book_highlights,
            download_remote_object,
            cancel_remote_download,
            upload_cover_object,
            download_cover_object,
            delete_cloud_book,
            replace_sync_library,
            read_vault,
            choose_vault_folder,
            choose_vault_subfolder,
            list_vault_folders,
            find_vault_note,
            create_vault_note,
            create_vault_quote,
            write_vault_cover,
            read_book_details,
            edit_book_metadata,
            set_status_bar_hidden,
            take_highlight_link,
            open_feedback_email,
            open_support_page
        ])
        // Lease tokens belong to one document: revoke them when the webview
        // loads a new one (a reload reuses the window) or the window goes away.
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                release_webview_leases(webview, webview.label());
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                release_webview_leases(window, window.label());
            }
        })
        .build(tauri::generate_context!())
        .expect("error building Minima")
        .run(|_app, _event| {
            // Links on Android and iOS: to a highlight, or the provider callback.
            // Setup may not have finished when the application is started by a
            // link; no authorization can be waiting then, so a callback is dropped.
            #[cfg(mobile)]
            if let tauri::RunEvent::Opened { urls } = _event {
                highlight_link::open(_app, urls.iter().map(|url| url.to_string()));
                if let Some(callback) = _app.try_state::<Arc<PlatformCallback>>() {
                    for url in &urls {
                        callback.deliver(url.as_str());
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    //! Composition-root tests for the provider-scoped state bundle.
    //!
    //! The tests build the same bundle `run()` manages, with an injected
    //! in-memory credential backend, so the real gate order runs without a
    //! session bus, provider server or WebView. The M4 handlers are also driven
    //! on Tauri's mock runtime; the compiled production list is asserted against
    //! this file's own source.

    use super::*;
    use crate::sync_auth::{AccessTokenCache, SystemClock};
    use crate::sync_http::{ReadBody, ReadReply, Request, SyncErrorCode};
    use crate::sync_provider::fake::{self, ScriptedFlow, ScriptedProbes};
    use crate::sync_provider::{
        ConnectInput, DisclosureConsent, DisclosureInput, ProviderKind, ReauthorizeInput,
        WebdavCredential, DISCLOSURE_CATEGORIES, DISCLOSURE_VERSION,
    };
    use crate::sync_secret::fake::FakeBackend;
    use crate::sync_secret::{
        BackendError, CredentialAddress, ProviderKey, SecretBackend, SecretOutcome,
    };
    use std::collections::BTreeSet;
    use std::time::Duration;
    use tauri::Manager;

    const DAV: &str = "https://dav.example.test/books";
    /// The exact arguments the TypeScript adapter sends, pinned on that side by
    /// `src/lib/sync/native-wire.test.ts`.
    const M4_FIXTURES: &str = include_str!("m4_wire_fixtures.json");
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
            "url": format!("{DAV}/minima-journal-v2.json"),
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
            platform_seams(SystemBrowser, Arc::default()).expect("production seams build"),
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
        // Each M4 command is one exact list entry, beside the legacy ones.
        let entries: Vec<&str> = handlers
            .split_once('[')
            .expect("handler list opens")
            .1
            .split(',')
            .map(str::trim)
            .collect();
        let fixtures: serde_json::Value = serde_json::from_str(M4_FIXTURES).expect("fixtures");
        let m4 = fixtures.as_object().expect("fixture object");
        assert_eq!(m4.len(), 15);
        for command in m4.keys().map(String::as_str).chain([
            "list_library",
            "read_publication",
            "import_local_publication",
        ]) {
            let count = entries
                .iter()
                .filter(|entry| entry.rsplit("::").next() == Some(command))
                .count();
            assert_eq!(
                count, 1,
                "handler must be registered exactly once: {command}"
            );
        }
        assert!(production.contains("mod local_import;"));
        assert!(!handlers.contains("sync_http_request"));
        assert!(!handlers.contains("sync_binary_request"));
        // The foreground ticket state is managed by the composition root; the
        // same source scan proves the managed bundle carries it.
        assert!(production.contains("app.manage(Arc::clone(&state.foreground))"));
    }

    /// Command names listed in the production `generate_handler!` macro.
    fn registered_commands() -> Vec<&'static str> {
        const SOURCE: &str = include_str!("lib.rs");
        let production = &SOURCE[..SOURCE.find("#[cfg(test)]").expect("test module")];
        let (_, list) = production
            .split_once("tauri::generate_handler![")
            .expect("handler macro present");
        list[..list.find(']').expect("handler list closes")]
            .split(',')
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
            .collect()
    }

    #[test]
    fn handler_list_excludes_legacy_migration_commands() {
        let handlers = registered_commands();
        assert!(!handlers.contains(&"migrate_reading_state"));
        assert!(!handlers.contains(&"import_publication"));
        assert!(!handlers.contains(&"read_reading_state"));
        assert!(!handlers.contains(&"write_reading_state"));
    }

    /// Once an AppManifest exists, a registered command it does not list is
    /// rejected for every window, so the two lists must match.
    #[test]
    fn build_manifest_lists_every_registered_command() {
        const BUILD: &str = include_str!("../build.rs");
        let (_, declaration) = BUILD
            .split_once("const COMMANDS: &[&str] = &[")
            .expect("COMMANDS declaration");
        let manifest: Vec<&str> = declaration[..declaration.find("];").expect("list closes")]
            .split(',')
            .map(|entry| entry.trim().trim_matches('"'))
            .filter(|entry| !entry.is_empty())
            .collect();
        let handlers = registered_commands();

        assert_eq!(manifest.len(), 67);
        assert_eq!(handlers.len(), 67);
        assert_eq!(
            manifest.into_iter().collect::<BTreeSet<_>>(),
            handlers.into_iter().collect::<BTreeSet<_>>()
        );
    }

    /// Unit-level check of the compiled capability on the mock runtime, unlike
    /// `mock_context`, which carries no ACL. It is not installed-app evidence.
    #[test]
    fn app_acl_allows_main_and_rejects_other_windows() {
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![supports_obsidian_file_export])
            .build(tauri::generate_context!(test = true))
            .expect("app with the compiled capability");
        let window = |label: &str| {
            tauri::WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .expect("webview")
        };
        let arguments = serde_json::json!({});

        assert_eq!(
            invoke(&window("main"), "supports_obsidian_file_export", &arguments),
            Ok(serde_json::json!(cfg!(desktop)))
        );
        let rejection = invoke(
            &window("secondary"),
            "supports_obsidian_file_export",
            &arguments,
        )
        .expect_err("the capability names only the main window");
        assert!(
            rejection.to_string().contains("not allowed"),
            "rejected by something other than the ACL: {rejection}"
        );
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
            "disclosureVersion": 4,
            "categories": [
                "library-metadata",
                "highlights-and-notes",
                "per-device-progress",
                "referenced-epub-files",
                "book-covers"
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
            platform_seams(SystemBrowser, Arc::default()).expect("production seams build"),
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
                "INSERT INTO books (id, title, author, filename, removed) VALUES ('b1','T','A','b.epub', 0)",
                [],
            )
            .expect("book row");
        connection
            .execute(
                "INSERT INTO publication_content (book_id, generation, status, origin, byte_length, data) VALUES ('b1', 0, 'present', 'import', 1, x'00')",
                [],
            )
            .expect("content row");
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
        let tables = [
            "books",
            "publication_content",
            "reading_states",
            "sync_document",
            "sync_outbox",
        ];
        let before = tables.map(count);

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

        let after = tables.map(count);
        assert_eq!(before, after);
        assert_eq!(before[0], 1, "the fixture row is observable");
    }
    #[test]
    fn cover_thumbnails_round_trip_through_ipc_with_their_wire_names() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            unavailable_secrets(),
            ScriptedProbes::new(Vec::new()),
            ScriptedFlow::new(Vec::new()),
        );
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                read_cover_thumbnail,
                write_cover_thumbnail
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("webview");
        let id = "a".repeat(64);
        rusqlite::Connection::open(&db)
            .expect("connection")
            .execute(
                "INSERT INTO books (id, title, author, filename, removed)
                 VALUES (?1, 'Title', 'Author', 'book.epub', 0)",
                [&id],
            )
            .expect("book row");
        let thumbnail = serde_json::json!({ "mime": "image/jpeg", "encoded": "/9j/4AAQ" });

        assert_eq!(
            invoke(
                &main,
                "read_cover_thumbnail",
                &serde_json::json!({ "bookId": id })
            ),
            Ok(serde_json::Value::Null)
        );
        assert_eq!(
            invoke(
                &main,
                "write_cover_thumbnail",
                &serde_json::json!({ "bookId": id, "thumbnail": thumbnail }),
            ),
            Ok(serde_json::Value::Null)
        );
        assert_eq!(
            invoke(
                &main,
                "read_cover_thumbnail",
                &serde_json::json!({ "bookId": id })
            ),
            Ok(thumbnail)
        );
        assert_eq!(
            invoke(
                &main,
                "write_cover_thumbnail",
                &serde_json::json!({ "bookId": id, "thumbnail": { "mime": "image/gif", "encoded": "R0lG" } }),
            ),
            Err(serde_json::json!("invalid-image"))
        );
    }

    #[test]
    fn settings_round_trip_through_ipc_with_their_wire_names() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            unavailable_secrets(),
            ScriptedProbes::new(Vec::new()),
            ScriptedFlow::new(Vec::new()),
        );
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                settings_load,
                settings_save,
                settings_reset
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("webview");
        let entry = serde_json::json!({ "key": "quote.folder", "value": "\"Quotes\"" });

        assert_eq!(
            invoke(&main, "settings_save", &entry),
            Ok(serde_json::Value::Null)
        );
        assert_eq!(
            invoke(&main, "settings_load", &serde_json::json!({})),
            Ok(serde_json::json!([entry]))
        );
        assert_eq!(
            invoke(
                &main,
                "settings_save",
                &serde_json::json!({ "key": "quote.folder", "value": "\"../x\"" })
            ),
            Err(serde_json::json!("invalid-request"))
        );
        assert_eq!(
            invoke(
                &main,
                "settings_reset",
                &serde_json::json!({ "key": "quote.folder" })
            ),
            Ok(serde_json::Value::Null)
        );
        assert_eq!(
            invoke(&main, "settings_load", &serde_json::json!({})),
            Ok(serde_json::json!([]))
        );
    }

    #[test]
    fn backfill_runs_through_ipc_with_its_wire_names_and_the_managed_registry() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            unavailable_secrets(),
            ScriptedProbes::new(Vec::new()),
            ScriptedFlow::new(Vec::new()),
        );
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![backfill_catalog_metadata])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        // A valid archive with no package document: unreadable, so it is counted
        // as failed rather than failing the call.
        let bytes = crate::epub_preflight::test_support::minimal_epub("backfill");
        let book = library_store::BookMetadata {
            id: format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(&bytes)),
            title: "T".into(),
            author: "A".into(),
            filename: "t.epub".into(),
        };
        LibraryStore::open(&db)
            .expect("library")
            .insert_if_missing(&book, &bytes)
            .expect("seeded");
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("webview");

        assert_eq!(
            invoke(
                &main,
                "backfill_catalog_metadata",
                &serde_json::json!({ "limit": 4 })
            ),
            Ok(serde_json::json!({ "updated": 0, "remaining": 0, "failed": 1 }))
        );
        assert_eq!(
            invoke(&main, "backfill_catalog_metadata", &serde_json::json!({})),
            Ok(serde_json::json!({ "updated": 0, "remaining": 0, "failed": 0 }))
        );
    }

    #[test]
    fn download_remote_object_runs_through_ipc_with_its_wire_names_and_gates() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            Arc::new(SecretStore::with_backend(
                FakeBackend::new() as Arc<dyn SecretBackend>,
                Duration::from_millis(100),
            )),
            ScriptedProbes::new(fake::webdav_connect_script()),
            ScriptedFlow::new(Vec::new()),
        );
        let lifecycle = Arc::clone(&state.lifecycle);
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                download_remote_object,
                cancel_remote_download
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("webview");
        let disclosure: DisclosureInput = serde_json::from_value(serde_json::json!({
            "destination": DAV,
            "disclosureVersion": 4,
            "categories": [
                "library-metadata",
                "highlights-and-notes",
                "per-device-progress",
                "referenced-epub-files",
                "book-covers"
            ]
        }))
        .expect("disclosure shape");
        let provider = tauri::async_runtime::block_on(
            lifecycle.connect_disclosed(webdav_connect(), Some(disclosure)),
        )
        .expect("an approved WebDAV folder");
        let requests = app.state::<SyncRequestState>();
        let (session, destination) = (provider.session, provider.destination.as_str());
        let download = |session: u64, kind: &str, destination: &str, book: &str, transfer: &str| {
            serde_json::json!({
                "kind": kind, "session": session, "destination": destination,
                "bookId": book, "transfer": transfer
            })
        };
        let book = "a".repeat(64);

        // The gates answer before the slot is taken or a provider reached.
        let error = invoke(
            &main,
            "download_remote_object",
            &download(0, "webdav", destination, &book, "transfer-1"),
        )
        .expect_err("stale generation");
        assert_eq!(error["code"], "stale-session");
        let error = invoke(
            &main,
            "download_remote_object",
            &download(session, "dropbox", "/Books", &book, "transfer-1"),
        )
        .expect_err("no approved folder");
        assert_eq!(error["code"], "unapproved");
        let error = invoke(
            &main,
            "download_remote_object",
            &download(
                session,
                "webdav",
                "https://dav.example.test/other",
                &book,
                "transfer-1",
            ),
        )
        .expect_err("another folder");
        assert_eq!(error["code"], "destination-mismatch");

        // A download, end to end through the gated transport with its reply scripted.
        requests.script_object_read(Ok(ReadReply {
            status: 200,
            body: ReadBody::Read(b"0123456789".to_vec()),
        }));
        assert_eq!(
            invoke(
                &main,
                "download_remote_object",
                &download(session, "webdav", destination, &book, "transfer-1")
            ),
            Ok(serde_json::json!({
                "status": "downloaded",
                "size": 10,
                "sha256": "84d89877f0d4041efb6bf91a16f0248f2fd573e6af05c19f96bedb9f882f7882",
                "bytes": STANDARD.encode(b"0123456789")
            }))
        );
        // A folder without the object answers `missing`; the slot was freed.
        requests.script_object_read(Ok(ReadReply {
            status: 404,
            body: ReadBody::Skipped,
        }));
        assert_eq!(
            invoke(
                &main,
                "download_remote_object",
                &download(session, "webdav", destination, &book, "transfer-2")
            ),
            Ok(serde_json::json!({ "status": "missing" }))
        );
        // A malformed id never reaches the provider.
        let error = invoke(
            &main,
            "download_remote_object",
            &download(session, "webdav", destination, "not-a-hash", "transfer-3"),
        )
        .expect_err("a malformed book id");
        assert_eq!(error["code"], "invalid-request");
        // Nothing runs, so there is nothing to cancel.
        assert_eq!(
            invoke(
                &main,
                "cancel_remote_download",
                &serde_json::json!({ "transfer": "transfer-1" })
            ),
            Ok(serde_json::json!({ "status": "not-running" }))
        );
    }

    /// The object download and its cancel trust the main window only, and their
    /// rejection carries a code and a fixed message.
    #[test]
    fn transfer_commands_reject_an_untrusted_window() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            unavailable_secrets(),
            ScriptedProbes::new(Vec::new()),
            ScriptedFlow::new(Vec::new()),
        );
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                download_remote_object,
                cancel_remote_download
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        let other = tauri::WebviewWindowBuilder::new(&app, "secondary", Default::default())
            .build()
            .expect("webview");

        let book = "a".repeat(64);
        let object = serde_json::json!({
            "kind": "webdav", "session": 1, "destination": DAV, "bookId": book,
            "transfer": "transfer-1"
        });
        for (command, args) in [
            ("download_remote_object", object),
            (
                "cancel_remote_download",
                serde_json::json!({ "transfer": "transfer-1" }),
            ),
        ] {
            let rejected = invoke(&other, command, &args).expect_err("untrusted window");
            assert_eq!(
                rejected["code"], "caller-authorization-rejected",
                "{command}"
            );
            let fields: BTreeSet<&str> = rejected
                .as_object()
                .expect("an error object")
                .keys()
                .map(String::as_str)
                .collect();
            assert_eq!(fields, BTreeSet::from(["code", "message"]), "{command}");
        }
    }

    #[test]
    fn cover_commands_run_through_ipc_with_their_wire_names_gates_and_replies() {
        use crate::sync_http::BinaryResponse;
        use base64::Engine as _;
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            Arc::new(SecretStore::with_backend(
                FakeBackend::new() as Arc<dyn SecretBackend>,
                Duration::from_millis(100),
            )),
            ScriptedProbes::new(fake::webdav_connect_script()),
            ScriptedFlow::new(Vec::new()),
        );
        let lifecycle = Arc::clone(&state.lifecycle);
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                upload_cover_object,
                download_cover_object,
                write_cover_thumbnail,
                read_cover_thumbnail
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("webview");
        let disclosure: DisclosureInput = serde_json::from_value(serde_json::json!({
            "destination": DAV,
            "disclosureVersion": 4,
            "categories": [
                "library-metadata",
                "highlights-and-notes",
                "per-device-progress",
                "referenced-epub-files",
                "book-covers"
            ]
        }))
        .expect("disclosure shape");
        let provider = tauri::async_runtime::block_on(
            lifecycle.connect_disclosed(webdav_connect(), Some(disclosure)),
        )
        .expect("an approved WebDAV folder");
        let requests = app.state::<SyncRequestState>();
        let (session, destination) = (provider.session, provider.destination.as_str());
        let args = |session: u64, kind: &str, destination: &str, book: &str| {
            serde_json::json!({
                "kind": kind, "session": session, "destination": destination, "bookId": book
            })
        };
        let (held, bare, gone) = ("a".repeat(64), "b".repeat(64), "c".repeat(64));
        let (absent, unlisted, failing) = ("d".repeat(64), "e".repeat(64), "f".repeat(64));
        {
            let catalog = rusqlite::Connection::open(&db).expect("catalog");
            for id in [&held, &bare, &absent, &failing] {
                catalog
                    .execute(
                        "INSERT INTO books (id, title, author, filename) VALUES (?1,'T','A','f.epub')",
                        [id],
                    )
                    .expect("book");
            }
            catalog
                .execute(
                    "INSERT INTO books (id, title, author, filename, removed) VALUES (?1,'T','A','f.epub',1)",
                    [&gone],
                )
                .expect("removed book");
        }
        let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];

        for command in ["upload_cover_object", "download_cover_object"] {
            // The gates answer before the store or a provider is reached.
            let error = invoke(&main, command, &args(0, "webdav", destination, &held))
                .expect_err("stale generation");
            assert_eq!(error["code"], "stale-session", "{command}");
            let error = invoke(&main, command, &args(session, "dropbox", "/Books", &held))
                .expect_err("no approved folder");
            assert_eq!(error["code"], "unapproved", "{command}");
            let error = invoke(
                &main,
                command,
                &args(session, "webdav", "https://dav.example.test/other", &held),
            )
            .expect_err("another folder");
            assert_eq!(error["code"], "destination-mismatch", "{command}");
            // A malformed id never reaches the store or the provider.
            let error = invoke(
                &main,
                command,
                &args(session, "webdav", destination, "nope"),
            )
            .expect_err("a malformed book id");
            assert_eq!(error["code"], "invalid-request", "{command}");
        }

        // Upload: no thumbnail, a created object, then the recorded object (no network).
        assert_eq!(
            invoke(
                &main,
                "upload_cover_object",
                &args(session, "webdav", destination, &held)
            ),
            Ok(serde_json::json!({ "status": "no-thumbnail" }))
        );
        assert_eq!(
            invoke(
                &main,
                "write_cover_thumbnail",
                &serde_json::json!({
                    "bookId": held,
                    "thumbnail": { "mime": "image/jpeg", "encoded": base64::engine::general_purpose::STANDARD.encode(jpeg) }
                })
            ),
            Ok(serde_json::Value::Null)
        );
        requests.script_binary(Ok(BinaryResponse {
            status: 201,
            encoded: String::new(),
        }));
        assert_eq!(
            invoke(
                &main,
                "upload_cover_object",
                &args(session, "webdav", destination, &held)
            ),
            Ok(serde_json::json!({ "status": "uploaded" }))
        );
        assert_eq!(
            invoke(
                &main,
                "upload_cover_object",
                &args(session, "webdav", destination, &held)
            ),
            Ok(serde_json::json!({ "status": "present" }))
        );
        // A provider failure is a typed error and records nothing.
        invoke(
            &main,
            "write_cover_thumbnail",
            &serde_json::json!({
                "bookId": failing,
                "thumbnail": { "mime": "image/jpeg", "encoded": base64::engine::general_purpose::STANDARD.encode(jpeg) }
            }),
        )
        .expect("a thumbnail");
        requests.script_binary(Ok(BinaryResponse {
            status: 500,
            encoded: String::new(),
        }));
        let failed = invoke(
            &main,
            "upload_cover_object",
            &args(session, "webdav", destination, &failing),
        )
        .expect_err("a server error");
        assert_eq!(failed["code"], "provider-request-failed");

        // Download: held, not projected, stored, missing then not due.
        let download = |book: &str| {
            invoke(
                &main,
                "download_cover_object",
                &args(session, "webdav", destination, book),
            )
        };
        assert_eq!(download(&held), Ok(serde_json::json!({ "status": "held" })));
        assert_eq!(
            download(&gone),
            Ok(serde_json::json!({ "status": "not-projected" }))
        );
        assert_eq!(
            download(&unlisted),
            Ok(serde_json::json!({ "status": "not-projected" }))
        );
        requests.script_object_read(Ok(ReadReply {
            status: 200,
            body: ReadBody::Read(jpeg.to_vec()),
        }));
        assert_eq!(
            download(&bare),
            Ok(serde_json::json!({ "status": "stored" }))
        );
        assert_eq!(download(&bare), Ok(serde_json::json!({ "status": "held" })));
        requests.script_object_read(Ok(ReadReply {
            status: 404,
            body: ReadBody::Skipped,
        }));
        assert_eq!(
            download(&absent),
            Ok(serde_json::json!({ "status": "missing" }))
        );
        assert_eq!(
            download(&absent),
            Ok(serde_json::json!({ "status": "not-due" }))
        );
        assert_eq!(
            invoke(
                &main,
                "read_cover_thumbnail",
                &serde_json::json!({ "bookId": bare })
            ),
            Ok(
                serde_json::json!({ "mime": "image/jpeg", "encoded": base64::engine::general_purpose::STANDARD.encode(jpeg) })
            )
        );
    }

    /// The cover commands trust the main window only, and their rejection carries a
    /// code and a fixed message.
    #[test]
    fn cover_commands_reject_an_untrusted_window() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            unavailable_secrets(),
            ScriptedProbes::new(Vec::new()),
            ScriptedFlow::new(Vec::new()),
        );
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                upload_cover_object,
                download_cover_object
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        let other = tauri::WebviewWindowBuilder::new(&app, "secondary", Default::default())
            .build()
            .expect("webview");
        let args = serde_json::json!({
            "kind": "webdav", "session": 1, "destination": DAV, "bookId": "a".repeat(64)
        });
        for command in ["upload_cover_object", "download_cover_object"] {
            let rejected = invoke(&other, command, &args).expect_err("untrusted window");
            assert_eq!(
                rejected["code"], "caller-authorization-rejected",
                "{command}"
            );
            let fields: BTreeSet<&str> = rejected
                .as_object()
                .expect("an error object")
                .keys()
                .map(String::as_str)
                .collect();
            assert_eq!(fields, BTreeSet::from(["code", "message"]), "{command}");
        }
    }

    /// Invoke one registered command and return its JSON reply, or the JSON
    /// rejection value.
    fn invoke(
        webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
        command: &str,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, serde_json::Value> {
        let url = if cfg!(any(windows, target_os = "android")) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        tauri::test::get_ipc_response(
            webview,
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: url.parse().expect("app url"),
                body: tauri::ipc::InvokeBody::Json(args.clone()),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize().expect("JSON reply"))
    }

    #[test]
    fn the_adapter_payloads_reach_every_m4_handler_with_its_managed_state() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            unavailable_secrets(),
            ScriptedProbes::new(Vec::new()),
            ScriptedFlow::new(Vec::new()),
        );
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                acquire_book_lease,
                release_book_lease,
                write_leased_reading_state,
                read_publication_v2,
                read_reading_state_v2,
                list_materialization_catalog,
                apply_sync_publication,
                resolve_sync_annotation,
                install_sync_content,
                redownload_sync_content,
                verify_sync_recoverability,
                evict_sync_content,
                remove_sync_publication,
                restore_sync_publication,
                adopt_sync_resume
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        let window = |label: &str| {
            tauri::WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .expect("webview")
        };
        let main = window("main");
        // Reader saves require a visible catalog row for the fixture identity.
        let connection = rusqlite::Connection::open(&db).expect("connection");
        connection
            .execute(
                "INSERT INTO books (id, title, author, filename, removed)
                 VALUES (?1, 'Title', 'Author', 'book.epub', 0)",
                ["a".repeat(64)],
            )
            .expect("book row");
        assert!(
            crate::content_store::create_absent_content(&connection, &"a".repeat(64)).is_ok(),
            "content row"
        );
        let fixtures: serde_json::Value = serde_json::from_str(M4_FIXTURES).expect("fixtures");
        // Lease tokens are native-generated, so the pinned placeholder is the
        // only value replaced.
        let leased = |command: &str, lease: &serde_json::Value| {
            let mut args = fixtures[command].clone();
            args["input"]["leaseId"] = lease.clone();
            args
        };
        let call = |command: &str| invoke(&main, command, &fixtures[command]);

        let reader = call("acquire_book_lease").expect("reader lease");
        assert_eq!(reader["kind"], "acquired");
        assert_eq!(
            invoke(
                &main,
                "write_leased_reading_state",
                &leased("write_leased_reading_state", &reader["leaseId"]),
            ),
            Ok(serde_json::json!({ "saved": true }))
        );
        assert_eq!(
            call("read_reading_state_v2"),
            Ok(fixtures["write_leased_reading_state"]["input"]["state"].clone())
        );

        // One registry: the reader blocks a mutation of the same book, and its
        // token authorizes no mutation command.
        let mut mutation = fixtures["acquire_book_lease"].clone();
        mutation["input"]["mode"] = "mutation".into();
        assert_eq!(
            invoke(&main, "acquire_book_lease", &mutation),
            Ok(serde_json::json!({ "kind": "deferred", "reason": "reader-busy" }))
        );
        let rejected = invoke(
            &main,
            "evict_sync_content",
            &leased("evict_sync_content", &reader["leaseId"]),
        )
        .expect_err("a reader token cannot mutate");
        assert_eq!(rejected["code"], "invalid-request");

        assert_eq!(
            invoke(
                &main,
                "release_book_lease",
                &leased("release_book_lease", &reader["leaseId"]),
            ),
            Ok(serde_json::json!({ "released": true }))
        );
        let owner = invoke(&main, "acquire_book_lease", &mutation).expect("mutation lease");

        // Every mutation reaches its guarded transaction and returns that
        // command's own closed outcome: the fixtures review revision 7 while
        // the store is at 0, and "AAAA" is not the fingerprinted EPUB.
        let stale = serde_json::json!({ "kind": "deferred", "reason": "stale-revision" });
        let stale_review = serde_json::json!({ "kind": "refused", "reason": "stale-review" });
        let unsupported = serde_json::json!({ "kind": "refused", "reason": "unsupported-content" });
        let mutate = |command: &str| {
            invoke(&main, command, &leased(command, &owner["leaseId"]))
                .unwrap_or_else(|error| panic!("{command}: {error}"))
        };
        assert_eq!(mutate("apply_sync_publication")["outcome"], stale);
        assert_eq!(mutate("resolve_sync_annotation"), stale_review);
        assert_eq!(mutate("install_sync_content"), unsupported);
        assert_eq!(mutate("redownload_sync_content"), unsupported);
        assert_eq!(mutate("evict_sync_content"), stale);
        assert_eq!(mutate("remove_sync_publication"), stale_review);
        // Restore checks the staged outbox before the revision, and the reader
        // save above staged one; the stale-review case has its own test below.
        assert_eq!(
            mutate("restore_sync_publication"),
            serde_json::json!({ "kind": "deferred", "reason": "pending-capture" })
        );
        assert_eq!(mutate("adopt_sync_resume"), stale_review);

        let catalog = call("list_materialization_catalog").expect("catalog");
        assert_eq!(catalog["revision"], 0);
        let missing = call("read_publication_v2").expect_err("no cached bytes");
        assert!(missing["code"].is_string(), "{missing}");
        // No run is admitted; a typed rejection proves the arguments decoded
        // and the verification state resolved.
        let unadmitted = call("verify_sync_recoverability").expect_err("no admitted run");
        assert!(unadmitted["code"].is_string(), "{unadmitted}");

        let other = window("secondary");
        let commands = fixtures.as_object().expect("fixture object");
        assert_eq!(commands.len(), 15);
        for (command, args) in commands {
            let rejected =
                invoke(&other, command, args).expect_err("only the application window is trusted");
            assert_eq!(
                rejected["code"], "caller-authorization-rejected",
                "{command}"
            );
        }
    }

    /// A clean store reviewed at revision 7 refuses the restore as stale and
    /// writes nothing; an untrusted window never reaches the transaction.
    #[test]
    fn restore_sync_publication_refuses_a_stale_review_on_a_clean_store() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            unavailable_secrets(),
            ScriptedProbes::new(Vec::new()),
            ScriptedFlow::new(Vec::new()),
        );
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                acquire_book_lease,
                restore_sync_publication
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        let window = |label: &str| {
            tauri::WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .expect("webview")
        };
        let main = window("main");
        // Restore reads the stored journal before comparing revisions, so the
        // clean store holds an empty one at revision 0.
        let connection = rusqlite::Connection::open(&db).expect("connection");
        connection
            .execute(
                "UPDATE sync_document SET revision = 0, document = ?1 WHERE singleton = 1",
                [serde_json::json!({
                    "version": 1,
                    "deviceId": "00000000-0000-4000-8000-000000000999",
                    "journal": { "version": 1, "operations": [] },
                    "observed": {}
                })
                .to_string()],
            )
            .expect("empty journal");
        let fixtures: serde_json::Value = serde_json::from_str(M4_FIXTURES).expect("fixtures");
        let mut mutation = fixtures["acquire_book_lease"].clone();
        mutation["input"]["mode"] = "mutation".into();
        let owner = invoke(&main, "acquire_book_lease", &mutation).expect("mutation lease");
        let mut args = fixtures["restore_sync_publication"].clone();
        args["input"]["leaseId"] = owner["leaseId"].clone();

        assert_eq!(
            invoke(&main, "restore_sync_publication", &args),
            Ok(serde_json::json!({ "kind": "refused", "reason": "stale-review" }))
        );
        let rejected = invoke(
            &window("secondary"),
            "restore_sync_publication",
            &fixtures["restore_sync_publication"],
        )
        .expect_err("only the application window is trusted");
        assert_eq!(rejected["code"], "caller-authorization-rejected");
    }

    #[test]
    fn a_page_load_frees_the_previous_documents_leases() {
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![acquire_book_lease])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        app.manage(Arc::new(BookLeaseRegistry::new()));
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("webview");
        let fixtures: serde_json::Value = serde_json::from_str(M4_FIXTURES).expect("fixtures");
        let acquire = || {
            invoke(&main, "acquire_book_lease", &fixtures["acquire_book_lease"])
                .expect("lease reply")["kind"]
                .clone()
        };
        assert_eq!(acquire(), "acquired");
        assert_eq!(acquire(), "deferred", "the live document still owns it");

        release_webview_leases(&app, "main");

        assert_eq!(acquire(), "acquired");
        // The hook itself only fires in a real WebView, so its wiring is read
        // from the production source.
        const SOURCE: &str = include_str!("lib.rs");
        let production = &SOURCE[..SOURCE.find("#[cfg(test)]").expect("test module")];
        assert!(production.contains(".on_page_load("));
        assert!(production.contains("PageLoadEvent::Started"));
    }

    /// Setup runs migrations before it manages state; a page load or a window
    /// teardown can reach the hooks first.
    #[test]
    fn releasing_leases_before_state_is_managed_does_nothing() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");

        release_webview_leases(&app, "main");
    }

    /// Dispatch one command as the WebView does and report whether the
    /// dispatching thread came back without waiting for the command's work.
    fn dispatch(
        webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
        command: &str,
        args: serde_json::Value,
    ) -> (bool, std::sync::mpsc::Receiver<()>) {
        let url = if cfg!(any(windows, target_os = "android")) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        let request = tauri::webview::InvokeRequest {
            cmd: command.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: url.parse().expect("app url"),
            body: tauri::ipc::InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_string(),
        };
        let webview = webview.clone();
        let (returned_tx, returned_rx) = std::sync::mpsc::channel();
        let (replied_tx, replied_rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            webview.on_message(
                request,
                Box::new(move |_window, _cmd, _response, _callback, _error| {
                    let _ = replied_tx.send(());
                }),
            );
            let _ = returned_tx.send(());
        });
        let returned = returned_rx.recv_timeout(Duration::from_secs(2)).is_ok();
        (returned, replied_rx)
    }

    #[test]
    fn commands_that_wait_on_admitted_work_leave_the_dispatch_thread_free() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("minima.sqlite3");
        let state = assembled(
            &db,
            unavailable_secrets(),
            ScriptedProbes::new(Vec::new()),
            ScriptedFlow::new(Vec::new()),
        );
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                acquire_book_lease,
                release_book_lease,
                write_leased_reading_state,
                read_publication_v2,
                read_reading_state_v2
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        manage_state(&app, &db, state).expect("managed state");
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("webview");
        let fixtures: serde_json::Value = serde_json::from_str(M4_FIXTURES).expect("fixtures");
        let lease = invoke(&main, "acquire_book_lease", &fixtures["acquire_book_lease"])
            .expect("lease reply")["leaseId"]
            .clone();
        let leased = |command: &str| {
            let mut args = fixtures[command].clone();
            args["input"]["leaseId"] = lease.clone();
            args
        };
        let settled = |replied: std::sync::mpsc::Receiver<()>| {
            replied
                .recv_timeout(Duration::from_secs(5))
                .expect("command settles");
        };

        let reading = app.state::<Mutex<ReadingStore>>();
        let library = app.state::<Mutex<LibraryStore>>();
        for (command, args) in [
            (
                "write_leased_reading_state",
                leased("write_leased_reading_state"),
            ),
            (
                "read_reading_state_v2",
                fixtures["read_reading_state_v2"].clone(),
            ),
            (
                "read_publication_v2",
                fixtures["read_publication_v2"].clone(),
            ),
        ] {
            let reading_guard = reading.lock().expect("reading store");
            let library_guard = library.lock().expect("library store");
            let (returned, replied) = dispatch(&main, command, args);
            drop((reading_guard, library_guard));
            assert!(returned, "{command} blocked the dispatch thread");
            settled(replied);
        }

        let registry = app.state::<Arc<BookLeaseRegistry>>();
        let owner = WindowId::from_webview(&main);
        let book = fixtures["acquire_book_lease"]["input"]["bookId"]
            .as_str()
            .expect("book id");
        let admission = registry
            .admit_reader(&owner, book, lease.as_str().expect("lease id"))
            .expect("admission");
        let (returned, replied) =
            dispatch(&main, "release_book_lease", leased("release_book_lease"));
        drop(admission);
        assert!(returned, "release_book_lease blocked the dispatch thread");
        settled(replied);
    }
}
