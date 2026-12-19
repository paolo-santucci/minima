// SPDX-License-Identifier: MPL-2.0
//! The Tauri commands that read a discovered file and record what was extracted
//! from it (LIB-009): `read_remote_range`, `download_remote_file` and
//! `record_remote_metadata`.
//!
//! Like [`crate::remote_discovery_commands`] this layer authenticates the caller,
//! passes the session gates and hands over: [`crate::remote_read`] owns the reads and
//! [`crate::remote_metadata`] the recording. The commands share the listing's own store
//! connection, since the listing is what they are allowed to read. No reader lease
//! is taken: a read changes nothing a reader sees. Nothing calls these commands
//! yet; the sync cycle and the UI do not use them.
//!
//! # Memory and the IPC cost of a download
//!
//! A whole-file download is bounded by spec §5.2 at 50 MiB, and it exists three
//! times at its peak: the bytes read from the provider (allocated once, at the
//! recorded size), their base64 form (about 4/3 of that, 67 MiB) and the serialized
//! JSON reply the IPC layer builds from it (about the same again), roughly 185 MiB
//! at the limit. That is why `download_remote_file` admits one download at a time
//! (a second is `contention`, not queued) and why a ranged read, at most 5 MiB, is
//! the normal path. The base64 text is also what the WebView must decode again.
//! Replacing it by a raw binary reply is an open point for the slice that wires
//! these commands to TypeScript; the wire is unchanged here.

use crate::cover_thumbnails::CoverThumbnail;
use crate::ipc_support::require_trusted;
use crate::remote_discovery_commands::RemoteDiscovery;
use crate::remote_metadata::{record, Recording};
use crate::remote_read::{
    describe_and_attest, download, read_range, DownloadedFile, RangeRead, ReadPort, Target,
};
use crate::sync_http::{NativeRequest, ReadMode, ReadReply, SyncError, SyncRequestState};
use crate::sync_provider::ProviderKind;
use serde_json::Value;
use tauri::Manager;

/// The production port: the approved provider, through the gated transport.
struct NativePort<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
}

impl<R: tauri::Runtime> ReadPort for NativePort<R> {
    async fn read(
        &self,
        request: &NativeRequest,
        mode: ReadMode<'_>,
        limit: usize,
    ) -> Result<ReadReply, SyncError> {
        self.app
            .state::<SyncRequestState>()
            .native_read(
                self.kind,
                self.session,
                &self.destination,
                request,
                mode,
                limit,
            )
            .await
    }

    fn ensure_current(&self) -> Result<(), SyncError> {
        self.app
            .state::<SyncRequestState>()
            .ensure_current(self.session)
    }
}

/// Read `length` bytes at `offset` of a listed file with one ranged request.
///
/// The caller names a provider kind, a session generation and the approved
/// folder, and a path and revision that `list_remote_files` returned; native code
/// resolves the row, the credential and the endpoint, and the request is the
/// builder's, never the caller's. `{ status: "whole-body" }` means the server
/// ignored the range: nothing was read and the caller falls back to
/// `download_remote_file`. Nothing calls this command yet.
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
/// fallback and the first open of a remote-only book. Nothing calls this command yet.
///
/// # Errors
///
/// See [`download`]; plus `caller-authorization-rejected`, the gate codes, and
/// `storage-error`.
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
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<DownloadedFile, SyncError> {
    require_trusted(&webview)?;
    let scope = requests.approved_scope(kind, session, &destination)?;
    // One download at a time (see the module docs); held until the reply is built.
    let _permit = discovery.begin_download()?;
    let port = NativePort {
        app,
        kind,
        session,
        destination: destination.clone(),
    };
    let target = Target {
        kind,
        destination: &destination,
        scope: &scope,
        path: &path,
        revision: &revision,
    };
    let store = discovery.store();
    let bytes = download(&port, &store, &target, max_bytes).await?;
    // Hashing and encoding up to 50 MiB run on the blocking pool; the hash is then
    // recorded on the row, which is what lets `link_remote_file` attest it.
    describe_and_attest(&store, &target, bytes).await
}

/// Store what the WebView extracted from a listed file: its status (`ready`,
/// `unsupported` or `failed`), its catalog metadata and its cover thumbnail.
/// Every field is validated again natively, and the row must belong to the
/// listing of the folder the caller is approved for now. It takes the same
/// `kind`, `session` and `destination` as the reads and passes the same gates.
/// Nothing is synchronized. Nothing calls this command yet.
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
