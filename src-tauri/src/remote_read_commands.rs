// SPDX-License-Identifier: MPL-2.0
//! The Tauri commands that read a discovered file and record what was extracted
//! from it (LIB-009): `read_remote_range`, `download_remote_file` and
//! `record_remote_metadata`; and those of the download slot (spec §5.1):
//! `download_remote_object` and `cancel_remote_download`.
//!
//! Like [`crate::remote_discovery_commands`] this layer authenticates the caller,
//! passes the session gates and hands over: [`crate::remote_read`] owns the reads and
//! [`crate::remote_metadata`] the recording. The commands share the listing's own store
//! connection, since the listing is what they are allowed to read. No reader lease
//! is taken: a read changes nothing a reader sees. The catalogue run after
//! "Synchronize now" reads and records, and a tap on a cloud card uses the slot.
//!
//! # Memory and the IPC cost of a download
//!
//! A whole-file download is bounded by spec §5.2 at 50 MiB, and it exists three
//! times at its peak: the bytes read from the provider (allocated once, at the
//! recorded size), their base64 form (about 4/3 of that, 67 MiB) and the serialized
//! JSON reply the IPC layer builds from it (about the same again), roughly 185 MiB
//! at the limit. That is why one whole download holds the slot at a time (see
//! [`crate::remote_transfer`]) and why a ranged read, at most 5 MiB, is
//! the normal path. The base64 text is also what the WebView must decode again.
//! Replacing it by a raw binary reply is an open point for the slice that wires
//! these commands to TypeScript; the wire is unchanged here.

use crate::cover_thumbnails::CoverThumbnail;
use crate::ipc_support::require_trusted;
use crate::remote_discovery_commands::RemoteDiscovery;
use crate::remote_metadata::{record, Recording};
use crate::remote_read::{
    read_range, transfer_file, transfer_object, DownloadedFile, ObjectDownload, ObjectPort,
    RangeRead, ReadPort, Target,
};
use crate::remote_transfer::{CancelReply, Progress, Purpose, RemoteTransfers, TransferProgress};
use crate::sync_http::{
    NativeRequest, ReadMode, ReadReply, SyncError, SyncErrorCode, SyncRequestState,
};
use crate::sync_provider::ProviderKind;
use serde_json::Value;
use std::sync::Arc;
use std::time::Instant;
use tauri::ipc::{Channel, JavaScriptChannelId};
use tauri::Manager;

/// The production port: the approved provider, through the gated transport.
struct NativePort<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    /// Told the bytes of a whole download; `None` when nobody watches.
    progress: Option<Arc<Progress>>,
}

impl<R: tauri::Runtime> ReadPort for NativePort<R> {
    async fn read(
        &self,
        request: &NativeRequest,
        mode: ReadMode<'_>,
        limit: usize,
    ) -> Result<ReadReply, SyncError> {
        // A whole read is limited to the listed size: the total when the reply
        // declares none.
        let listed = match mode {
            ReadMode::Whole => u64::try_from(limit).ok(),
            ReadMode::Range { .. } => None,
        };
        let sink = self
            .progress
            .as_deref()
            .map(|progress| move |received, declared| progress.observe(received, declared, listed));
        self.app
            .state::<SyncRequestState>()
            .native_read(
                self.kind,
                self.session,
                &self.destination,
                request,
                mode,
                limit,
                sink.as_ref().map(|sink| sink as _),
            )
            .await
    }

    fn ensure_current(&self) -> Result<(), SyncError> {
        self.app
            .state::<SyncRequestState>()
            .ensure_current(self.session)
    }
}

impl<R: tauri::Runtime> ObjectPort for NativePort<R> {
    async fn read_object(&self, book_id: &str) -> Result<ReadReply, SyncError> {
        let sink = self
            .progress
            .as_deref()
            .map(|progress| move |received, declared| progress.observe(received, declared, None));
        self.app
            .state::<SyncRequestState>()
            .object_read(
                self.kind,
                self.session,
                &self.destination,
                book_id,
                sink.as_ref().map(|sink| sink as _),
            )
            .await
    }
}

/// The progress of one transfer, sent to the WebView's channel. A message that
/// cannot be delivered (the page is gone) does not fail the transfer.
fn channel_progress<R: tauri::Runtime>(
    webview: &tauri::WebviewWindow<R>,
    channel: JavaScriptChannelId,
) -> Arc<Progress> {
    let channel: Channel<TransferProgress> = channel.channel_on(webview.as_ref().clone());
    Arc::new(Progress::new(
        move |message| match channel.send(message) {
            Ok(()) => {}
            Err(_page_gone) => {}
        },
        Instant::now,
    ))
}

/// Read `length` bytes at `offset` of a listed file with one ranged request.
///
/// The caller names a provider kind, a session generation and the approved
/// folder, and a path and revision that `list_remote_files` returned; native code
/// resolves the row, the credential and the endpoint, and the request is the
/// builder's, never the caller's. `{ status: "whole-body" }` means the server
/// ignored the range: nothing was read and the caller falls back to
/// `download_remote_file`. Title and cover extraction calls it.
///
/// # Errors
///
/// See [`read_range`]; plus `caller-authorization-rejected` for an untrusted
/// window and the gate codes (`stale-session`, `unapproved`,
/// `destination-mismatch`, ...) in their order, which run before the listing is read.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the wire shape is flat named arguments
pub(crate) async fn read_remote_range<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    path: String,
    revision: String,
    offset: u64,
    length: u64,
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<RangeRead, SyncError> {
    require_trusted(&webview)?;
    let scope = requests.approved_scope(kind, session, &destination)?;
    let port = NativePort {
        app,
        kind,
        session,
        destination: destination.clone(),
        progress: None,
    };
    let target = Target {
        kind,
        destination: &destination,
        scope: &scope,
        path: &path,
        revision: &revision,
    };
    read_range(&port, &discovery.store(), &target, offset, length).await
}

/// Download one listed file whole, at most `max_bytes` (at most 50 MiB), and return
/// its size, its SHA-256 (hex, computed natively over exactly the returned bytes)
/// and the bytes (base64). The hash is also recorded on the listed row, and
/// `link_remote_file` accepts no other. It serves both the transient extraction
/// fallback and the first open of a remote-only book.
///
/// The download holds the one slot under `purpose` (default `extraction`), can be
/// cancelled by its `transfer` id and reports to `progress`, which needs that id.
///
/// # Errors
///
/// See [`transfer_file`]; plus `caller-authorization-rejected`, the gate codes,
/// `contention` and `invalid-request` from the slot.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the wire shape is flat named arguments
pub(crate) async fn download_remote_file<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    path: String,
    revision: String,
    max_bytes: u64,
    purpose: Option<Purpose>,
    transfer: Option<String>,
    progress: Option<JavaScriptChannelId>,
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
    transfers: tauri::State<'_, RemoteTransfers>,
) -> Result<DownloadedFile, SyncError> {
    require_trusted(&webview)?;
    let scope = requests.approved_scope(kind, session, &destination)?;
    if progress.is_some() && transfer.is_none() {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    // Held until the reply is built.
    let slot = transfers
        .admit(purpose.unwrap_or_default(), transfer.as_deref())
        .await?;
    let progress = progress.map(|channel| channel_progress(&webview, channel));
    let port = NativePort {
        app,
        kind,
        session,
        destination: destination.clone(),
        progress: progress.clone(),
    };
    let target = Target {
        kind,
        destination: &destination,
        scope: &scope,
        path: &path,
        revision: &revision,
    };
    transfer_file(
        &port,
        &discovery.store(),
        &target,
        max_bytes,
        &slot,
        progress.as_deref(),
    )
    .await
}

/// Download the minima copy of a book from the approved folder, under the slot as an
/// `open`. Native code names the object from `book_id`; no listed row is needed or
/// written, and the WebView verifies that the returned hash equals the id.
/// `{ status: "missing" }` means the folder holds no copy.
///
/// # Errors
///
/// See [`transfer_object`]; plus `caller-authorization-rejected`, the gate codes,
/// `contention` and `invalid-request` from the slot.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the wire shape is flat named arguments
pub(crate) async fn download_remote_object<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    book_id: String,
    transfer: String,
    progress: Option<JavaScriptChannelId>,
    requests: tauri::State<'_, SyncRequestState>,
    transfers: tauri::State<'_, RemoteTransfers>,
) -> Result<ObjectDownload, SyncError> {
    require_trusted(&webview)?;
    // The same gates as the other reads, before the slot is taken.
    requests.approved_scope(kind, session, &destination)?;
    let slot = transfers.admit(Purpose::Open, Some(&transfer)).await?;
    let progress = progress.map(|channel| channel_progress(&webview, channel));
    let port = NativePort {
        app,
        kind,
        session,
        destination,
        progress: progress.clone(),
    };
    transfer_object(&port, kind, &book_id, &slot, progress.as_deref()).await
}

/// Cancel the active download named `transfer`: its command rejects `cancelled` and
/// the slot is free once it has ended. `not-running` when there is nothing to stop.
///
/// # Errors
///
/// `caller-authorization-rejected`, `invalid-request` for a malformed id.
#[tauri::command]
pub(crate) fn cancel_remote_download<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    transfer: String,
    transfers: tauri::State<'_, RemoteTransfers>,
) -> Result<CancelReply, SyncError> {
    require_trusted(&webview)?;
    transfers.cancel(&transfer)
}

/// Store what the WebView extracted from a listed file: its status (`ready`,
/// `unsupported` or `failed`), its catalog metadata and its cover thumbnail.
/// Every field is validated again natively, and the row must belong to the
/// listing of the folder the caller is approved for now. It takes the same
/// `kind`, `session` and `destination` as the reads and passes the same gates.
/// Nothing is synchronized. The catalogue run calls it once per extracted file.
///
/// # Errors
///
/// See [`record`]; plus `caller-authorization-rejected` for an untrusted window and
/// the gate codes in their order.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the wire shape is flat named arguments
pub(crate) async fn record_remote_metadata<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    path: String,
    revision: String,
    status: String,
    metadata: Option<Value>,
    thumbnail: Option<CoverThumbnail>,
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<(), SyncError> {
    require_trusted(&webview)?;
    let scope = requests.approved_scope(kind, session, &destination)?;
    let recording = Recording {
        kind,
        scope: &scope,
        path: &path,
        revision: &revision,
        status: &status,
        metadata: metadata.as_ref(),
        thumbnail: thumbnail.as_ref(),
    };
    record(&discovery.store(), &recording).await
}
