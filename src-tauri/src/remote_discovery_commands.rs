// SPDX-License-Identifier: MPL-2.0
//! The Tauri commands of remote discovery (LIB-008): `discover_remote_files` and
//! `list_remote_files`, and the state they share.
//!
//! The command layer only authenticates the caller, resolves what the run belongs
//! to and hands over to [`crate::remote_discovery`], which owns the listing. Like
//! `materialization_commands.rs` it holds no listing logic of its own. Nothing
//! calls either command yet: the sync cycle and the UI do not use them, and
//! production activation waits for the owner's consent decision.

use crate::ipc_support::{require_trusted, storage};
use crate::remote_discovery::{
    discover, is_safe_remote_path, range_reads, DiscoveryLimits, DiscoveryReport, ListingPort,
    SharedStore,
};
use crate::remote_files_store::{ListQuery, RemoteFileRow, RemoteFilesStore, STATUSES};
use crate::sync_http::{NativeReply, NativeRequest, SyncError, SyncErrorCode, SyncRequestState};
use crate::sync_provider::ProviderKind;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use tauri::async_runtime::spawn_blocking;
use tauri::Manager;

const DEFAULT_LIST_LIMIT: u32 = 50;
const MAX_LIST_LIMIT: u32 = 200;

/// The managed state of the discovery commands: this module's own store
/// connection and a single-flight flag.
///
/// A second run while one is in flight is refused with `contention`: two runs
/// would stamp and sweep the same rows with different markers.
pub(crate) struct RemoteDiscovery {
    store: SharedStore,
    in_flight: Arc<AtomicBool>,
    /// Admits one whole-file download at a time (see [`Self::begin_download`]).
    download_in_flight: Arc<AtomicBool>,
}

/// Clears the single-flight flag when the run ends. The run is a spawned task that
/// owns this guard, not the command future: if the WebView goes away and drops the
/// command future, the task still finishes the transaction it is in, and only then
/// is a new run admitted. Otherwise an orphan commit could land after a newer run
/// had begun and overwrite its `seen_at` stamps, which that run's sweep would read
/// as rows it did not see.
pub(crate) struct Flight(Arc<AtomicBool>);

impl Drop for Flight {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl RemoteDiscovery {
    /// Open this module's connection to the shared database.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        Ok(Self {
            store: Arc::new(Mutex::new(RemoteFilesStore::open(path)?)),
            in_flight: Arc::new(AtomicBool::new(false)),
            download_in_flight: Arc::new(AtomicBool::new(false)),
        })
    }

    /// The connection that holds the listing, for the commands that read what
    /// discovery recorded (see `remote_read_commands`).
    pub(crate) fn store(&self) -> SharedStore {
        Arc::clone(&self.store)
    }

    /// Admit one whole-file download. A download holds up to 50 MiB in memory and
    /// again as its base64 form (see `remote_read_commands`), so a second one while
    /// one is in flight is refused with `contention` instead of queued. The guard is
    /// held by the command's own future: unlike a discovery run there is no write
    /// to finish, so dropping the command releases the permit with the request.
    pub(crate) fn begin_download(&self) -> Result<Flight, SyncError> {
        self.download_in_flight
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map(|_| Flight(Arc::clone(&self.download_in_flight)))
            .map_err(|_| SyncError::new(SyncErrorCode::Contention))
    }

    fn begin(&self) -> Result<Flight, SyncError> {
        self.in_flight
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map(|_| Flight(Arc::clone(&self.in_flight)))
            .map_err(|_| SyncError::new(SyncErrorCode::Contention))
    }
}

/// The production port: the approved provider, through the gated transport.
struct NativePort<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
}

impl<R: tauri::Runtime> ListingPort for NativePort<R> {
    async fn send(&self, request: &NativeRequest, limit: usize) -> Result<NativeReply, SyncError> {
        self.app
            .state::<SyncRequestState>()
            .native_send(self.kind, self.session, &self.destination, request, limit)
            .await
    }
}

/// List the approved folder once and record the EPUBs found (LIB-008).
///
/// The caller names a provider kind, a session generation and the approved
/// folder; native code resolves the row, the credential and the endpoints, like
/// `sync_provider_request`, but the requests are the discovery builders', never
/// the caller's. Nothing calls this command yet.
///
/// The run is a spawned task that owns the single-flight guard (see [`Flight`]),
/// so it ends only when its last transaction has, even if the caller goes away.
///
/// # Errors
///
/// See [`discover`]; plus `caller-authorization-rejected` for an untrusted
/// window, `contention` while another run is in flight and the gate codes
/// (`stale-session`, `unapproved`, `destination-mismatch`, ...) in their order.
#[tauri::command]
pub(crate) async fn discover_remote_files<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<DiscoveryReport, SyncError> {
    require_trusted(&webview)?;
    let flight = discovery.begin()?;
    // The gates run once here, before anything is read or written, and again in
    // front of every request.
    let scope = requests.approved_scope(kind, session, &destination)?;
    let store = Arc::clone(&discovery.store);
    let run = spawn_owning(flight, async move {
        let port = NativePort {
            app,
            kind,
            session,
            destination: destination.clone(),
        };
        let report = discover(
            &port,
            &store,
            kind,
            &scope,
            &destination,
            &DiscoveryLimits::PRODUCTION,
        )
        .await?;
        let range_reads = range_reads(&store, kind).await?;
        Ok::<_, SyncError>(report.with_range_reads(range_reads))
    });
    run.await.map_err(storage)?
}

/// A page of the listing, ordered by path (see [`RemoteFilesStore::list`]).
///
/// # Errors
///
/// `invalid-request` for a limit outside 1 to 200 or an unknown status,
/// `invalid-remote-path` for an `after_path` that fails the path rules and
/// `storage-error`.
fn list_for(
    store: &Mutex<RemoteFilesStore>,
    provider: ProviderKind,
    status: Option<&str>,
    after_path: Option<&str>,
    limit: Option<u32>,
) -> Result<Vec<RemoteFileRow>, SyncError> {
    let limit = limit.unwrap_or(DEFAULT_LIST_LIMIT);
    if !(1..=MAX_LIST_LIMIT).contains(&limit) {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    if status.is_some_and(|status| !STATUSES.contains(&status)) {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    if after_path.is_some_and(|path| !is_safe_remote_path(path)) {
        return Err(SyncError::new(SyncErrorCode::InvalidRemotePath));
    }
    let query = ListQuery {
        kind: provider,
        status,
        after_path,
        limit: usize::try_from(limit).unwrap_or(1),
    };
    // A poisoned lock guards only a connection handle (see `SharedStore`).
    store
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .list(&query)
        .map_err(storage)
}

/// Run `work` as a spawned task that owns the single-flight guard.
///
/// The guard moves into the task, so it is released when the work (its last
/// transaction included) has ended, not when the caller's future is dropped. The
/// returned handle may be dropped without stopping the task.
fn spawn_owning<T: Send + 'static>(
    flight: Flight,
    work: impl std::future::Future<Output = T> + Send + 'static,
) -> tauri::async_runtime::JoinHandle<T> {
    tauri::async_runtime::spawn(async move {
        let _flight = flight;
        work.await
    })
}

/// Page through the recorded remote files of one provider.
///
/// # Errors
///
/// See [`list_for`]; plus `caller-authorization-rejected` for an untrusted
/// window.
#[tauri::command]
pub(crate) async fn list_remote_files<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    provider: ProviderKind,
    status: Option<String>,
    after_path: Option<String>,
    limit: Option<u32>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<Vec<RemoteFileRow>, SyncError> {
    require_trusted(&webview)?;
    let store = Arc::clone(&discovery.store);
    spawn_blocking(move || {
        list_for(
            &store,
            provider,
            status.as_deref(),
            after_path.as_deref(),
            limit,
        )
    })
    .await
    .map_err(storage)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_files_store::ListedFile;

    fn seeded() -> Mutex<RemoteFilesStore> {
        let mut store = RemoteFilesStore::memory();
        let transaction = store.begin().unwrap();
        for (path, revision) in [
            ("Sub/B.EPUB", "r2"),
            ("Sub/Deep/c.epub", "r4"),
            ("a.epub", "r1"),
        ] {
            let file = ListedFile {
                path: path.to_owned(),
                revision: Some(revision.to_owned()),
                size: 20,
                file_id: None,
            };
            crate::remote_files_store::upsert_listed(
                &transaction,
                ProviderKind::Dropbox,
                &file,
                "m",
            )
            .unwrap();
        }
        transaction.commit().unwrap();
        Mutex::new(store)
    }

    #[test]
    fn one_download_at_a_time_and_a_released_permit_admits_the_next() {
        let dir = tempfile::tempdir().expect("tempdir");
        let state = RemoteDiscovery::open(&dir.path().join("minima.sqlite3")).expect("store");
        let first = state
            .begin_download()
            .expect("the first download is admitted");
        let busy = state.begin_download().err().expect("a second one is not");
        assert_eq!(busy.code, SyncErrorCode::Contention);
        // Discovery has its own permit: a download does not block a listing run.
        assert!(state.begin().is_ok());
        drop(first);
        assert!(state.begin_download().is_ok());
    }

    #[test]
    fn listing_validates_its_arguments_and_pages_by_path() {
        let store = seeded();
        let page_of = |status: Option<&str>, after: Option<&str>, limit: Option<u32>| {
            list_for(&store, ProviderKind::Dropbox, status, after, limit)
        };
        let paths = |rows: Vec<RemoteFileRow>| -> Vec<String> {
            rows.into_iter().map(|row| row.path).collect()
        };
        let first = page_of(None, None, Some(2)).unwrap();
        assert_eq!(
            first.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(),
            ["Sub/B.EPUB", "Sub/Deep/c.epub"]
        );
        let second = page_of(None, Some("Sub/Deep/c.epub"), Some(2)).unwrap();
        assert_eq!(paths(second), ["a.epub"]);
        assert_eq!(page_of(Some("ready"), None, None).unwrap(), vec![]);
        assert_eq!(page_of(None, None, None).unwrap().len(), 3);
        assert_eq!(
            list_for(&store, ProviderKind::Webdav, None, None, None).unwrap(),
            vec![]
        );
        assert_eq!(page_of(None, None, Some(MAX_LIST_LIMIT)).unwrap().len(), 3);

        for limit in [0, MAX_LIST_LIMIT + 1] {
            assert_eq!(
                page_of(None, None, Some(limit)).unwrap_err().code,
                SyncErrorCode::InvalidRequest
            );
        }
        assert_eq!(
            page_of(Some("weird"), None, None).unwrap_err().code,
            SyncErrorCode::InvalidRequest
        );
        for after in ["", "/abs", "a/../b", "a\\b", "a//b"] {
            assert_eq!(
                page_of(None, Some(after), None).unwrap_err().code,
                SyncErrorCode::InvalidRemotePath,
                "{after:?}"
            );
        }
        let wire = serde_json::to_value(&first[0]).unwrap();
        assert_eq!(
            wire,
            serde_json::json!({ "path": "Sub/B.EPUB", "revision": "r2", "size": 20, "status": "pending" })
        );
    }

    #[test]
    fn a_dropped_command_future_leaves_the_run_in_flight_until_its_work_ends() {
        let state = RemoteDiscovery {
            download_in_flight: Arc::new(AtomicBool::new(false)),
            store: Arc::new(seeded()),
            in_flight: Arc::new(AtomicBool::new(false)),
        };
        let (release, gate) = std::sync::mpsc::channel::<()>();
        let task = spawn_owning(state.begin().unwrap(), async move {
            // The work waits on the blocking pool, as a transaction does.
            let _ = spawn_blocking(move || gate.recv()).await;
            7
        });
        drop(task);
        assert_eq!(
            state.begin().err().map(|e| e.code),
            Some(SyncErrorCode::Contention),
            "no second run while the first one's work is still going"
        );

        release.send(()).unwrap();
        let admitted = (0..500).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(10));
            state.begin().is_ok()
        });
        assert!(admitted, "the guard is released when the work ends");
    }

    #[test]
    fn one_run_at_a_time() {
        let state = RemoteDiscovery {
            download_in_flight: Arc::new(AtomicBool::new(false)),
            store: Arc::new(seeded()),
            in_flight: Arc::new(AtomicBool::new(false)),
        };
        let first = state.begin().unwrap();
        assert_eq!(
            state.begin().err().map(|e| e.code),
            Some(SyncErrorCode::Contention)
        );
        drop(first);
        assert!(state.begin().is_ok());
    }
}
