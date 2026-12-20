// SPDX-License-Identifier: MPL-2.0
//! The Tauri commands of the shelf: `list_remote_shelf`, `read_remote_thumbnail` and
//! `match_listed_sources`, which are local, and `record_remote_object`, which is gated.
//!
//! The layer authenticates the caller, resolves the scope and hands over to
//! [`crate::remote_shelf`]. The local commands take no session, load no credential
//! and make no request, so the shelf works offline: their scope comes from the
//! stored configuration.

use crate::cover_thumbnails::CoverThumbnail;
use crate::ipc_support::{require_trusted, storage};
use crate::remote_discovery_commands::RemoteDiscovery;
use crate::remote_shelf::{
    confirm_object, list_page, match_sources, read_thumbnail, BookSources, FileKey, ShelfPage,
    SourceMatch,
};
use crate::sync_http::{SyncError, SyncRequestState};
use crate::sync_provider::ProviderKind;
use std::sync::PoisonError;
use tauri::async_runtime::spawn_blocking;

/// A page of the current listing for the shelf (see [`list_page`]). Local.
///
/// # Errors
///
/// `caller-authorization-rejected`, `invalid-request`, `invalid-remote-path` and
/// `storage-error`.
#[tauri::command]
pub(crate) async fn list_remote_shelf<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    provider: ProviderKind,
    after: Option<FileKey>,
    limit: Option<u32>,
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<ShelfPage, SyncError> {
    require_trusted(&webview)?;
    let scope = requests.configured_scope(provider)?;
    let store = discovery.store();
    spawn_blocking(move || {
        let store = store.lock().unwrap_or_else(PoisonError::into_inner);
        list_page(
            store.connection(),
            provider,
            scope.as_deref(),
            after.as_ref(),
            limit,
        )
    })
    .await
    .map_err(storage)?
}

/// The stored thumbnail of a listed file, or `null` (see [`read_thumbnail`]). Local.
///
/// # Errors
///
/// `caller-authorization-rejected`, `invalid-remote-path`, `invalid-request` and
/// `storage-error`.
#[tauri::command]
pub(crate) async fn read_remote_thumbnail<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    provider: ProviderKind,
    path: String,
    revision: String,
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<Option<CoverThumbnail>, SyncError> {
    require_trusted(&webview)?;
    let scope = requests.configured_scope(provider)?;
    let store = discovery.store();
    spawn_blocking(move || {
        let store = store.lock().unwrap_or_else(PoisonError::into_inner);
        read_thumbnail(
            store.connection(),
            provider,
            scope.as_deref(),
            &path,
            &revision,
        )
    })
    .await
    .map_err(storage)?
}

/// The presence of each book's sources in the current listing (see
/// [`match_sources`]). Local.
///
/// # Errors
///
/// `caller-authorization-rejected`, `invalid-request`, `invalid-remote-path` and
/// `storage-error`.
#[tauri::command]
pub(crate) async fn match_listed_sources<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    provider: ProviderKind,
    books: Vec<BookSources>,
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<Vec<SourceMatch>, SyncError> {
    require_trusted(&webview)?;
    let scope = requests.configured_scope(provider)?;
    let store = discovery.store();
    spawn_blocking(move || {
        let store = store.lock().unwrap_or_else(PoisonError::into_inner);
        match_sources(store.connection(), provider, scope.as_deref(), &books)
    })
    .await
    .map_err(storage)?
}

/// Record that the minima copy of a book is at the approved folder. It makes no
/// request: the caller has just verified or uploaded the object.
///
/// # Errors
///
/// `caller-authorization-rejected`, the gate codes in their order, then
/// `invalid-request` and `storage-error`.
#[tauri::command]
pub(crate) async fn record_remote_object<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    book_id: String,
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<(), SyncError> {
    require_trusted(&webview)?;
    let scope = requests.approved_scope(kind, session, &destination)?;
    let store = discovery.store();
    spawn_blocking(move || {
        let mut store = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = store.begin().map_err(storage)?;
        confirm_object(&transaction, kind, &scope, &book_id)?;
        transaction.commit().map_err(storage)
    })
    .await
    .map_err(storage)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library_store::LibraryStore;
    use crate::remote_discovery_commands::RemoteDiscovery;
    use crate::sync_auth::{AccessTokenCache, NativeTokenSender, SystemClock};
    use crate::sync_http::{SyncRequestState, SyncSessionCounter};
    use crate::sync_provider::{
        DisclosureConsent, ProviderKind, SyncProviderStore, DISCLOSURE_CATEGORIES,
        DISCLOSURE_VERSION,
    };
    use crate::sync_secret::fake::FakeBackend;
    use crate::sync_secret::{SecretBackend, SecretStore};
    use serde_json::{json, Value};
    use std::path::Path;
    use std::sync::Arc;
    use std::time::Duration;
    use tauri::test::MockRuntime;
    use tauri::Manager;

    const DAV: &str = "https://dav.example.test/Books";

    struct Fixture {
        _dir: tempfile::TempDir,
        app: tauri::App<MockRuntime>,
        main: tauri::WebviewWindow<MockRuntime>,
        database: rusqlite::Connection,
        keyring: Arc<FakeBackend>,
    }

    /// An app holding the four commands over one approved, verified, active row.
    fn fixture(kind: ProviderKind, destination: &str) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        LibraryStore::open(&path).unwrap();
        approve(&path, kind, destination);
        let keyring = FakeBackend::new();
        let secrets = SecretStore::with_backend(
            Arc::clone(&keyring) as Arc<dyn SecretBackend>,
            Duration::from_millis(100),
        );
        let requests = SyncRequestState::new(
            SyncProviderStore::open(&path).unwrap(),
            Arc::new(secrets),
            SyncSessionCounter::new(1),
            Arc::new(AccessTokenCache::new(Arc::new(SystemClock))),
            Arc::new(NativeTokenSender::new().unwrap()),
        )
        .unwrap();
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                list_remote_shelf,
                read_remote_thumbnail,
                match_listed_sources,
                record_remote_object
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.manage(requests);
        app.manage(RemoteDiscovery::open(&path).unwrap());
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        Fixture {
            database: rusqlite::Connection::open(&path).unwrap(),
            _dir: dir,
            keyring,
            app,
            main,
        }
    }

    fn approve(path: &Path, kind: ProviderKind, destination: &str) {
        let mut store = SyncProviderStore::open(path).unwrap();
        let grant = store.allocate_grant_id().unwrap();
        let consent = DisclosureConsent {
            destination: destination.to_owned(),
            disclosure_version: DISCLOSURE_VERSION,
            categories: DISCLOSURE_CATEGORIES,
        };
        let app_key = matches!(kind, ProviderKind::Dropbox).then_some("public-client-key");
        let approved = store
            .approve_grant_disclosed_owned(kind, destination, app_key, &grant, Some(&consent), None)
            .unwrap()
            .expect("approved row");
        assert!(store.record_verification_success(&approved).unwrap());
    }

    fn invoke(
        webview: &tauri::WebviewWindow<MockRuntime>,
        command: &str,
        args: &Value,
    ) -> Result<Value, Value> {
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
                url: url.parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(args.clone()),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize().unwrap())
    }

    /// The arguments exactly as `remote-library.ts` sends them.
    fn local_calls(provider: &str) -> [(&'static str, Value); 3] {
        let book = "a".repeat(64);
        [
            (
                "list_remote_shelf",
                json!({ "provider": provider, "after": null }),
            ),
            (
                "read_remote_thumbnail",
                json!({ "provider": provider, "path": "a.epub", "revision": "r" }),
            ),
            (
                "match_listed_sources",
                json!({ "provider": provider,
                        "books": [{ "bookId": book, "sources": [{ "path": "a.epub", "revision": "r" }] }] }),
            ),
        ]
    }

    #[test]
    fn the_local_reads_see_the_listing_of_the_stored_row_and_only_that_one() {
        for (kind, name, destination) in [
            (ProviderKind::Dropbox, "dropbox", "/Books"),
            (ProviderKind::Webdav, "webdav", DAV),
        ] {
            let f = fixture(kind, destination);
            let requests = f.app.state::<SyncRequestState>();
            let scope = requests.approved_scope(kind, 1, destination).unwrap();
            assert_eq!(
                requests.configured_scope(kind),
                Ok(Some(scope.clone())),
                "{name}"
            );
            f.database
                .execute(
                    "INSERT INTO discovery_state(provider, scope, listing_complete) VALUES (?1, ?2, 1)",
                    [name, scope.as_str()],
                )
                .unwrap();
            f.database
                .execute(
                    "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
                     VALUES (?1,'a.epub','r',10,'ready','t')",
                    [name],
                )
                .unwrap();
            let [(list, listed), (cover, covered), (find, found)] = local_calls(name);
            let page = invoke(&f.main, list, &listed).unwrap();
            assert_eq!(page["scope"], "current", "{name}");
            assert_eq!(page["rows"][0]["path"], "a.epub");
            assert_eq!(invoke(&f.main, cover, &covered).unwrap(), Value::Null);
            assert_eq!(
                invoke(&f.main, find, &found).unwrap(),
                json!([{ "bookId": "a".repeat(64), "presence": "listed",
                         "rows": [{ "path": "a.epub", "revision": "r" }], "objectConfirmed": false }])
            );
            // Disconnected: the rows are still stored but no longer shown.
            f.database
                .execute(
                    "UPDATE sync_provider SET active = 0, verification = 'unverified'",
                    [],
                )
                .unwrap();
            assert_eq!(requests.configured_scope(kind), Ok(None));
            assert_eq!(
                invoke(&f.main, list, &listed).unwrap()["scope"],
                "not-current"
            );
            assert_eq!(
                invoke(&f.main, find, &found).unwrap()[0]["presence"],
                "unknown"
            );
            assert_eq!(f.keyring.reads(), 0, "local reads load no credential");
        }
    }

    #[test]
    fn a_confirmation_passes_the_gates_before_it_writes() {
        let f = fixture(ProviderKind::Webdav, DAV);
        let record = |kind: &str, session: u64, destination: &str, book: &str| {
            invoke(
                &f.main,
                "record_remote_object",
                &json!({ "kind": kind, "session": session, "destination": destination, "bookId": book }),
            )
        };
        let count = |table: &str| -> i64 {
            f.database
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap()
        };
        let book = "a".repeat(64);
        for (result, code) in [
            (record("webdav", 2, DAV, &book), "stale-session"),
            (record("dropbox", 1, "/Books", &book), "unapproved"),
            (
                record("webdav", 1, "https://dav.example.test/x", &book),
                "destination-mismatch",
            ),
            (record("webdav", 1, DAV, "nope"), "invalid-request"),
        ] {
            assert_eq!(result.unwrap_err()["code"], code);
        }
        assert_eq!(count("remote_object_confirmations"), 0);
        let outbox = count("sync_outbox");
        for _ in 0..2 {
            assert_eq!(record("webdav", 1, DAV, &book), Ok(Value::Null));
        }
        assert_eq!(count("remote_object_confirmations"), 1);
        assert_eq!(count("sync_outbox"), outbox);
        let [_, _, (find, found)] = local_calls("webdav");
        assert_eq!(
            invoke(&f.main, find, &found).unwrap()[0]["objectConfirmed"],
            true
        );
    }

    #[test]
    fn another_window_is_refused_by_every_command() {
        let f = fixture(ProviderKind::Webdav, DAV);
        let other = tauri::WebviewWindowBuilder::new(&f.app, "other", Default::default())
            .build()
            .unwrap();
        let record = (
            "record_remote_object",
            json!({ "kind": "webdav", "session": 1, "destination": DAV, "bookId": "a".repeat(64) }),
        );
        for (command, args) in local_calls("webdav").into_iter().chain([record]) {
            assert_eq!(
                invoke(&other, command, &args).unwrap_err()["code"],
                "caller-authorization-rejected",
                "{command}"
            );
        }
    }
}
