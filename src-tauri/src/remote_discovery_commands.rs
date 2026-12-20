// SPDX-License-Identifier: MPL-2.0
//! The Tauri commands of remote discovery (LIB-008): `discover_remote_files`,
//! `cancel_remote_discovery` and `list_remote_files`, and the state they share.
//!
//! The command layer only authenticates the caller, resolves what the run belongs
//! to and hands over to [`crate::remote_discovery`], which owns the listing. Like
//! `materialization_commands.rs` it holds no listing logic of its own.
//! "Synchronize now" lists and cancels the listing, and the catalogue run that
//! follows pages the rows.

use crate::ipc_support::{require_trusted, storage};
use crate::remote_discovery::{
    discover, is_safe_remote_path, range_reads, DiscoveryLimits, DiscoveryReport, ListingPort,
    SharedStore,
};
use crate::remote_files_store::{ListQuery, RemoteFileRow, RemoteFilesStore, STATUSES};
use crate::sync_http::{NativeReply, NativeRequest, SyncError, SyncErrorCode, SyncRequestState};
use crate::sync_provider::ProviderKind;
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use tauri::async_runtime::spawn_blocking;
use tauri::Manager;

const DEFAULT_LIST_LIMIT: u32 = 50;
const MAX_LIST_LIMIT: u32 = 200;

/// The states of a single-flight permit (see [`Flight`]). One value, so that a
/// cancel can only ever reach the run that holds the permit.
const IDLE: u8 = 0;
const RUNNING: u8 = 1;
const CANCELLING: u8 = 2;

/// The managed state of the discovery commands: this module's own store
/// connection and a single-flight permit.
///
/// A second run while one is in flight is refused with `contention`: two runs
/// would stamp and sweep the same rows with different markers.
pub(crate) struct RemoteDiscovery {
    store: SharedStore,
    in_flight: Arc<AtomicU8>,
}

/// Clears the single-flight permit when the run ends. The run is a spawned task that
/// owns this guard, not the command future: if the WebView goes away and drops the
/// command future, the task still finishes the transaction it is in, and only then
/// is a new run admitted. Otherwise an orphan commit could land after a newer run
/// had begun and overwrite its `seen_at` stamps, which that run's sweep would read
/// as rows it did not see.
pub(crate) struct Flight(Arc<AtomicU8>);

impl Flight {
    /// Take `permit` if it is idle, else refuse with `contention`.
    fn take(permit: &Arc<AtomicU8>) -> Result<Self, SyncError> {
        permit
            .compare_exchange(IDLE, RUNNING, Ordering::Acquire, Ordering::Relaxed)
            .map(|_| Self(Arc::clone(permit)))
            .map_err(|_| SyncError::new(SyncErrorCode::Contention))
    }

    /// The view through which the run that holds this permit learns of a cancel.
    fn cancellation(&self) -> Cancellation {
        Cancellation(Arc::clone(&self.0))
    }
}

impl Drop for Flight {
    fn drop(&mut self) {
        self.0.store(IDLE, Ordering::Release);
    }
}

/// Whether the run in flight was asked to stop.
struct Cancellation(Arc<AtomicU8>);

impl Cancellation {
    fn is_requested(&self) -> bool {
        self.0.load(Ordering::Acquire) == CANCELLING
    }
}

/// What `cancel_remote_discovery` found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum CancelStatus {
    Cancelling,
    NotRunning,
}

/// The reply of `cancel_remote_discovery`.
#[derive(Debug, Clone, Copy, Serialize)]
pub(crate) struct CancelReply {
    status: CancelStatus,
}

impl RemoteDiscovery {
    /// Open this module's connection to the shared database.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        Ok(Self {
            store: Arc::new(Mutex::new(RemoteFilesStore::open(path)?)),
            in_flight: Arc::new(AtomicU8::new(IDLE)),
        })
    }

    /// The connection that holds the listing, for the commands that read what
    /// discovery recorded (see `remote_read_commands`).
    pub(crate) fn store(&self) -> SharedStore {
        Arc::clone(&self.store)
    }

    fn begin(&self) -> Result<Flight, SyncError> {
        Flight::take(&self.in_flight)
    }

    /// Ask the run in flight to stop before its next provider request. It keeps
    /// its permit until it has ended, so this never admits a second run.
    fn cancel(&self) -> CancelReply {
        let running = match self.in_flight.compare_exchange(
            RUNNING,
            CANCELLING,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => true,
            Err(current) => current == CANCELLING,
        };
        CancelReply {
            status: if running {
                CancelStatus::Cancelling
            } else {
                CancelStatus::NotRunning
            },
        }
    }
}

/// The production port: the approved provider, through the gated transport.
struct NativePort<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    cancellation: Cancellation,
}

impl<R: tauri::Runtime> ListingPort for NativePort<R> {
    async fn send(&self, request: &NativeRequest, limit: usize) -> Result<NativeReply, SyncError> {
        self.app
            .state::<SyncRequestState>()
            .native_send(self.kind, self.session, &self.destination, request, limit)
            .await
    }

    fn cancelled(&self) -> bool {
        self.cancellation.is_requested()
    }
}

/// List the approved folder once and record the EPUBs found (LIB-008).
///
/// The caller names a provider kind, a session generation and the approved
/// folder; native code resolves the row, the credential and the endpoints, like
/// `sync_provider_request`, but the requests are the discovery builders', never
/// the caller's. "Synchronize now" calls it before publishing the journal.
///
/// The run is a spawned task that owns the single-flight guard (see [`Flight`]),
/// so it ends only when its last transaction has, even if the caller goes away.
///
/// # Errors
///
/// See [`discover`]; plus `caller-authorization-rejected` for an untrusted
/// window, `contention` while another run is in flight and the gate codes
/// (`stale-session`, `unapproved`, `destination-mismatch`, ...) in their order;
/// `cancelled` after [`cancel_remote_discovery`].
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
    let cancellation = flight.cancellation();
    let run = spawn_owning(flight, async move {
        let port = NativePort {
            app,
            kind,
            session,
            destination: destination.clone(),
            cancellation,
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

/// Stop the listing run in flight, if any. It ends before its next provider
/// request, keeps what it already recorded and rejects with `cancelled`;
/// calling this again, or with nothing running, changes nothing.
///
/// # Errors
///
/// `caller-authorization-rejected` for an untrusted window.
#[tauri::command]
pub(crate) async fn cancel_remote_discovery<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<CancelReply, SyncError> {
    require_trusted(&webview)?;
    Ok(discovery.cancel())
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
            store: Arc::new(seeded()),
            in_flight: Arc::new(AtomicU8::new(IDLE)),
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
            store: Arc::new(seeded()),
            in_flight: Arc::new(AtomicU8::new(IDLE)),
        };
        let first = state.begin().unwrap();
        assert_eq!(
            state.begin().err().map(|e| e.code),
            Some(SyncErrorCode::Contention)
        );
        drop(first);
        assert!(state.begin().is_ok());
    }

    #[test]
    fn cancelling_stops_only_a_running_run_and_the_next_one_is_admitted() {
        let dir = tempfile::tempdir().expect("tempdir");
        let state = RemoteDiscovery::open(&dir.path().join("minima.sqlite3")).expect("store");
        let reply = |state: &RemoteDiscovery| serde_json::to_value(state.cancel()).unwrap();
        assert_eq!(
            reply(&state),
            serde_json::json!({ "status": "not-running" })
        );

        let flight = state.begin().unwrap();
        let cancellation = flight.cancellation();
        assert!(!cancellation.is_requested());
        assert_eq!(reply(&state), serde_json::json!({ "status": "cancelling" }));
        assert_eq!(reply(&state), serde_json::json!({ "status": "cancelling" }));
        assert!(cancellation.is_requested());
        assert_eq!(
            state.begin().err().map(|e| e.code),
            Some(SyncErrorCode::Contention),
            "a cancelled run holds its flight until it has ended"
        );

        drop(flight);
        assert_eq!(
            reply(&state),
            serde_json::json!({ "status": "not-running" })
        );
        let next = state.begin().expect("a new run is admitted");
        assert!(!next.cancellation().is_requested());
    }
}
