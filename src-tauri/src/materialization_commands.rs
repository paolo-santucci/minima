/* SPDX-License-Identifier: MPL-2.0 */
//! IPC surface of the materialization transactions.
//!
//! [`crate::materialization_store`] owns the guards and SQL; this module only
//! binds each command to the invoking window, the shared lease registry and one
//! dedicated connection. Every command runs on the blocking pool: decoding,
//! hashing, preflight and busy waits stay off the main thread, and both the
//! connection guard and the transaction live entirely inside that closure, so
//! neither is ever held across an `await`.

use crate::content_store;
use crate::materialization_store::{
    self as store, AdoptRequest, AnnotationRequest, EvictRequest, InstallRequest, Outcome,
    ProjectRequest, PublicationResult, RemoveRequest,
};
use crate::reader_lease::{BookLeaseRegistry, WindowId};
use crate::restore_publication::{self, RestoreRequest};
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::Connection;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{async_runtime::spawn_blocking, Runtime, State, WebviewWindow};

/// The connection reserved for materialization transactions.
pub(crate) type ManagedMaterialization = Arc<Mutex<Connection>>;

/// Open the shared library database for materialization.
///
/// # Errors
///
/// Returns the SQLite error when the database cannot be opened or migrated.
pub(crate) fn open(path: &Path) -> rusqlite::Result<ManagedMaterialization> {
    let mut connection = Connection::open(path)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    content_store::migrate(&mut connection)?;
    crate::catalog_schema::migrate(&mut connection)?;
    Ok(Arc::new(Mutex::new(connection)))
}

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

/// Apply one combined publication projection or tombstone.
///
/// # Errors
///
/// As [`store::apply_sync_publication`]; a poisoned connection or a failed worker is
/// `storage-error`.
#[tauri::command]
pub(crate) async fn apply_sync_publication<R: Runtime>(
    webview: WebviewWindow<R>,
    connection: State<'_, ManagedMaterialization>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: ProjectRequest,
) -> Result<PublicationResult, SyncError> {
    let window = WindowId::from_webview(&webview);
    let connection = Arc::clone(connection.inner());
    let leases = Arc::clone(leases.inner());
    spawn_blocking(move || {
        let mut connection = connection.lock().map_err(|_| storage_error())?;
        store::apply_sync_publication(&mut connection, &leases, &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

/// Resolve one annotation from its exact reviewed heads.
///
/// # Errors
///
/// As [`store::resolve_sync_annotation`]; a poisoned connection or a failed worker is
/// `storage-error`.
#[tauri::command]
pub(crate) async fn resolve_sync_annotation<R: Runtime>(
    webview: WebviewWindow<R>,
    connection: State<'_, ManagedMaterialization>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: AnnotationRequest,
) -> Result<Outcome, SyncError> {
    let window = WindowId::from_webview(&webview);
    let connection = Arc::clone(connection.inner());
    let leases = Arc::clone(leases.inner());
    spawn_blocking(move || {
        let mut connection = connection.lock().map_err(|_| storage_error())?;
        store::resolve_sync_annotation(&mut connection, &leases, &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

/// Install a selectively downloaded publication body.
///
/// # Errors
///
/// As [`store::install_sync_content`]; a poisoned connection or a failed worker is
/// `storage-error`.
#[tauri::command]
pub(crate) async fn install_sync_content<R: Runtime>(
    webview: WebviewWindow<R>,
    connection: State<'_, ManagedMaterialization>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: InstallRequest,
) -> Result<Outcome, SyncError> {
    let window = WindowId::from_webview(&webview);
    let connection = Arc::clone(connection.inner());
    let leases = Arc::clone(leases.inner());
    spawn_blocking(move || {
        let mut connection = connection.lock().map_err(|_| storage_error())?;
        store::install_sync_content(&mut connection, &leases, &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

/// Restore the bytes of a previously observed publication.
///
/// # Errors
///
/// As [`store::redownload_sync_content`]; a poisoned connection or a failed worker is
/// `storage-error`.
#[tauri::command]
pub(crate) async fn redownload_sync_content<R: Runtime>(
    webview: WebviewWindow<R>,
    connection: State<'_, ManagedMaterialization>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: InstallRequest,
) -> Result<Outcome, SyncError> {
    let window = WindowId::from_webview(&webview);
    let connection = Arc::clone(connection.inner());
    let leases = Arc::clone(leases.inner());
    spawn_blocking(move || {
        let mut connection = connection.lock().map_err(|_| storage_error())?;
        store::redownload_sync_content(&mut connection, &leases, &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

/// Evict cached bytes that have a current verified remote copy.
///
/// # Errors
///
/// As [`store::evict_sync_content`]; a poisoned connection or a failed worker is
/// `storage-error`.
#[tauri::command]
pub(crate) async fn evict_sync_content<R: Runtime>(
    webview: WebviewWindow<R>,
    connection: State<'_, ManagedMaterialization>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: EvictRequest,
) -> Result<Outcome, SyncError> {
    let window = WindowId::from_webview(&webview);
    let connection = Arc::clone(connection.inner());
    let leases = Arc::clone(leases.inner());
    spawn_blocking(move || {
        let mut connection = connection.lock().map_err(|_| storage_error())?;
        store::evict_sync_content(&mut connection, &leases, &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

/// Remove a publication from every synchronized library.
///
/// # Errors
///
/// As [`store::remove_sync_publication`]; a poisoned connection or a failed worker is
/// `storage-error`.
#[tauri::command]
pub(crate) async fn remove_sync_publication<R: Runtime>(
    webview: WebviewWindow<R>,
    connection: State<'_, ManagedMaterialization>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: RemoveRequest,
) -> Result<Outcome, SyncError> {
    let window = WindowId::from_webview(&webview);
    let connection = Arc::clone(connection.inner());
    let leases = Arc::clone(leases.inner());
    spawn_blocking(move || {
        let mut connection = connection.lock().map_err(|_| storage_error())?;
        store::remove_sync_publication(&mut connection, &leases, &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

/// Restore a removed publication or journal-only tombstone.
///
/// # Errors
///
/// As [`restore_publication::restore_sync_publication`]; a poisoned connection or a
/// failed worker is `storage-error`.
#[tauri::command]
pub(crate) async fn restore_sync_publication<R: Runtime>(
    webview: WebviewWindow<R>,
    connection: State<'_, ManagedMaterialization>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: RestoreRequest,
) -> Result<Outcome, SyncError> {
    let window = WindowId::from_webview(&webview);
    let connection = Arc::clone(connection.inner());
    let leases = Arc::clone(leases.inner());
    spawn_blocking(move || {
        let mut connection = connection.lock().map_err(|_| storage_error())?;
        restore_publication::restore_sync_publication(&mut connection, &leases, &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

/// Adopt one reviewed remote reading position.
///
/// # Errors
///
/// As [`store::adopt_sync_resume`]; a poisoned connection or a failed worker is
/// `storage-error`.
#[tauri::command]
pub(crate) async fn adopt_sync_resume<R: Runtime>(
    webview: WebviewWindow<R>,
    connection: State<'_, ManagedMaterialization>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: AdoptRequest,
) -> Result<Outcome, SyncError> {
    let window = WindowId::from_webview(&webview);
    let connection = Arc::clone(connection.inner());
    let leases = Arc::clone(leases.inner());
    spawn_blocking(move || {
        let mut connection = connection.lock().map_err(|_| storage_error())?;
        store::adopt_sync_resume(&mut connection, &leases, &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}
