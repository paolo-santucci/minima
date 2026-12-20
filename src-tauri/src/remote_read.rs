// SPDX-License-Identifier: MPL-2.0
//! Reading the bytes of a discovered file (LIB-009, DAV-005): one ranged read, or
//! the whole file.
//!
//! This module owns one job: turn a file that remote discovery listed into bytes,
//! and refuse everything else. It builds the two kinds of request and reads the
//! reply head; it never names a path the listing does not hold, never sends a
//! request itself and never persists extraction results (see
//! [`crate::remote_metadata`]). The transport is the [`ReadPort`], so every branch is
//! testable without a socket, and its production implementation is the gated
//! [`crate::sync_http::SyncRequestState::native_read`].
//!
//! # What may be read
//!
//! The listing is the allowlist. A path and a revision must name a `remote_files`
//! row that is `pending` or `ready`, so the WebView cannot make native code fetch an
//! arbitrary path. The row's recorded size bounds every read: a range must lie inside
//! it and a download must be exactly it.
//!
//! # Revision pinning
//!
//! Dropbox addresses the file as `rev:<revision>`, so the bytes are those of the listed
//! revision or the call fails. WebDAV sends `If-Match` with the listed strong ETag, so a
//! file replaced since the listing answers 412 instead of serving other bytes; and
//! because a server may ignore `If-Match`, the reply's own `ETag` must equal the
//! pinned one too, or the read is `revision-changed`.
//!
//! # Scope
//!
//! A read is allowed only for a row of the listing made under the scope the caller is
//! approved for now (the hash of provider, folder and grant, see
//! [`crate::remote_files_store::bind_scope`]). Confinement of a Dropbox read to the
//! approved folder lives in the listing plus that check, not in the request policy:
//! `rev:<revision>` names a file by identity and carries no path.
//!
//! # Ranged reads
//!
//! The reply head decides, before any body byte is read (see
//! [`crate::sync_http::ReadMode`]): only a 206 whose `Content-Range` is exactly
//! `bytes <first>-<last>/<recorded size>` is read. A 200 means the server ignored the
//! range; the connection is dropped unread and the caller learns `whole-body` (LIB-009:
//! it then falls back to a transient full download). Any other 206 is
//! `range-unsupported`.

use crate::ipc_support::storage;
use crate::remote_discovery::{validate_identity, SharedStore};
use crate::remote_files_store::{find_readable, record_download_hash, retire_revision, Readable};
use crate::remote_transfer::{Progress, Transfer};
use crate::sync_http::{
    content_range_matches, NativeRequest, ReadBody, ReadMode, ReadReply, SyncError, SyncErrorCode,
    DROPBOX_DOWNLOAD, MAX_PUBLICATION_BYTES, MAX_RANGE_READ,
};
use crate::sync_provider::ProviderKind;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::Url;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::future::Future;
use std::sync::{Arc, PoisonError};
use tauri::async_runtime::spawn_blocking;

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

/// Sends one native read and returns its reply head and, if the head was the
/// expected one, its bounded body.
///
/// An implementation re-checks the session generation around the request, so a
/// disconnect ends the call with `stale-session` and a result that arrives late is
/// never returned.
pub(crate) trait ReadPort {
    fn read(
        &self,
        request: &NativeRequest,
        mode: ReadMode<'_>,
        limit: usize,
    ) -> impl Future<Output = Result<ReadReply, SyncError>> + Send;

    /// Whether the session the port was opened under is still the current one.
    /// The caller asks it again before it writes anything on the strength of a
    /// reply, so a result that outlived its session changes nothing.
    ///
    /// # Errors
    ///
    /// `stale-session`.
    fn ensure_current(&self) -> Result<(), SyncError>;
}

/// The file a read names: provider, approved folder and scope, and the listed path
/// and revision.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Target<'a> {
    pub(crate) kind: ProviderKind,
    pub(crate) destination: &'a str,
    /// The approved scope (see the module docs); a listing made under another one
    /// is not readable.
    pub(crate) scope: &'a str,
    pub(crate) path: &'a str,
    pub(crate) revision: &'a str,
}

/// The answer to a ranged read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum RangeRead {
    /// The requested bytes (base64) and the file's recorded size.
    Partial { bytes: String, total_size: u64 },
    /// The server ignored the range; nothing was read.
    WholeBody,
}

/// A downloaded file: its exact size, its SHA-256 (lower-case hex, computed natively
/// over exactly these bytes) and the bytes (base64).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadedFile {
    pub(crate) size: u64,
    pub(crate) sha256: String,
    pub(crate) bytes: String,
}

/// Name the size, hash and encoding of downloaded bytes. CPU-bound for a large
/// file: call it on the blocking pool.
fn describe(bytes: &[u8]) -> DownloadedFile {
    DownloadedFile {
        size: u64::try_from(bytes.len()).unwrap_or(u64::MAX),
        sha256: format!("{:x}", Sha256::digest(bytes)),
        bytes: STANDARD.encode(bytes),
    }
}

/// [`describe`] on the blocking pool.
async fn describe_off_thread(bytes: Vec<u8>) -> Result<DownloadedFile, SyncError> {
    spawn_blocking(move || describe(&bytes))
        .await
        .map_err(storage)
}

/// Attest a downloaded file's hash: the SHA-256 native computed is stored on the row
/// of exactly this revision, and it is the only hash `link_remote_file` will accept
/// for it. The row is written in its own transaction.
///
/// # Errors
///
/// `revision-changed` when the listing no longer holds this revision as a readable
/// file of the scope (retired or replaced while the transfer ran), `storage-error`.
/// Nothing is recorded on an error.
async fn attest(store: &SharedStore, target: &Target<'_>, sha256: &str) -> Result<(), SyncError> {
    let store = Arc::clone(store);
    let (kind, scope, path, revision, sha256) = (
        target.kind,
        target.scope.to_owned(),
        target.path.to_owned(),
        target.revision.to_owned(),
        sha256.to_owned(),
    );
    let recorded = spawn_blocking(move || {
        // A poisoned lock guards only a connection handle.
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin()?;
        let recorded = record_download_hash(&transaction, kind, &scope, &path, &revision, &sha256)?;
        transaction.commit()?;
        Ok::<_, rusqlite::Error>(recorded)
    })
    .await
    .map_err(storage)?
    .map_err(storage)?;
    if recorded {
        Ok(())
    } else {
        Err(SyncError::new(SyncErrorCode::RevisionChanged))
    }
}

/// The recorded size of the listed file, or why it may not be read. The caller has
/// validated the identity.
async fn listed_size(store: &SharedStore, target: &Target<'_>) -> Result<u64, SyncError> {
    let store = Arc::clone(store);
    let (kind, scope, path, revision) = (
        target.kind,
        target.scope.to_owned(),
        target.path.to_owned(),
        target.revision.to_owned(),
    );
    let found = spawn_blocking(move || {
        // A poisoned lock guards only a connection handle.
        let guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        find_readable(guard.connection(), kind, &scope, &path, &revision)
    })
    .await
    .map_err(storage)?
    .map_err(storage)?;
    match found {
        Readable::File { size } => u64::try_from(size).map_err(storage),
        Readable::RevisionChanged => Err(SyncError::new(SyncErrorCode::RevisionChanged)),
        Readable::Unlisted => Err(invalid_request()),
    }
}

/// Build the one request that reads the file: a range of it, or all of it.
///
/// WebDAV: `GET` of the folder URL plus the path (each segment percent-encoded)
/// with `If-Match`. Dropbox: `files/download` of `rev:<revision>`.
fn read_request(
    target: &Target<'_>,
    range: Option<(u64, u64)>,
) -> Result<NativeRequest, SyncError> {
    let mut headers = BTreeMap::new();
    if let Some((first, last)) = range {
        headers.insert("range".to_owned(), format!("bytes={first}-{last}"));
    }
    match target.kind {
        ProviderKind::Dropbox => {
            let arg = serde_json::json!({ "path": format!("rev:{}", target.revision) });
            headers.insert("dropbox-api-arg".to_owned(), arg.to_string());
            Ok(NativeRequest {
                method: "POST".to_owned(),
                url: DROPBOX_DOWNLOAD.to_owned(),
                headers,
                body: None,
            })
        }
        ProviderKind::Webdav => {
            let invalid = || SyncError::new(SyncErrorCode::InvalidDestination);
            let mut url = Url::parse(target.destination).map_err(|_| invalid())?;
            url.path_segments_mut()
                .map_err(|_| invalid())?
                .pop_if_empty()
                .extend(target.path.split('/'));
            headers.insert("if-match".to_owned(), target.revision.to_owned());
            Ok(NativeRequest {
                method: "GET".to_owned(),
                url: url.to_string(),
                headers,
                body: None,
            })
        }
    }
}

/// Whether a Dropbox `409` body says the path (here a `rev:`) was not found:
/// `{"error":{".tag":"path","path":{".tag":"not_found"}}}`. Any other conflict is
/// not evidence that the file changed.
fn dropbox_path_not_found(detail: &[u8]) -> bool {
    let Ok(Value::Object(reply)) = serde_json::from_slice::<Value>(detail) else {
        return false;
    };
    fn tag(value: Option<&Value>) -> Option<&str> {
        value.and_then(|v| v.get(".tag")).and_then(Value::as_str)
    }
    let error = reply.get("error");
    tag(error) == Some("path") && tag(error.and_then(|e| e.get("path"))) == Some("not_found")
}

/// The code of a reply that is not the one asked for. Pure: acting on it (retiring
/// a row) is the caller's, after it has checked the session again.
///
/// A 403 on one WebDAV file is not a reason to reauthorize the provider (the
/// listing treats a collection the same way); on Dropbox it is. A 416 or 412 says
/// the file is no longer what was listed; so does a Dropbox `path/not_found` 409,
/// but any other 409 is a plain failure.
fn refusal_code(kind: ProviderKind, status: u16, body: &ReadBody) -> SyncErrorCode {
    match (kind, status) {
        (_, 401) | (ProviderKind::Dropbox, 403) => SyncErrorCode::ReauthorizationRequired,
        (_, 404) => SyncErrorCode::RemoteFileGone,
        (_, 412 | 416) => SyncErrorCode::RevisionChanged,
        (ProviderKind::Dropbox, 409) if matches!(body, ReadBody::Detail(detail) if dropbox_path_not_found(detail)) => {
            SyncErrorCode::RevisionChanged
        }
        _ => SyncErrorCode::ProviderRequestFailed,
    }
}

/// A WebDAV reply must carry the strong ETag the file was listed with: a server
/// that ignores `If-Match` would otherwise serve a replacement without a 412.
/// Dropbox is pinned by `rev:` in the request itself.
fn pinned(kind: ProviderKind, revision: &str, etag: Option<&str>) -> Result<(), SyncErrorCode> {
    if kind == ProviderKind::Webdav && etag != Some(revision) {
        return Err(SyncErrorCode::RevisionChanged);
    }
    Ok(())
}

/// What a ranged reply head means.
#[derive(Debug, PartialEq, Eq)]
enum RangeHead {
    /// The exact partial reply, with its body.
    Bytes(Vec<u8>),
    /// The server ignored the range and answered the whole file; nothing was read.
    WholeBody,
}

/// Interpret the reply to a ranged read: pure, so every branch is a unit test.
///
/// A 200 is `whole-body`. A 206 must carry exactly the `Content-Range` asked for
/// (`expected`), the pinned revision and exactly `limit` bytes. Anything else is
/// the code of [`refusal_code`].
fn interpret_range_head(
    target: &Target<'_>,
    expected: &str,
    limit: usize,
    reply: ReadReply,
) -> Result<RangeHead, SyncErrorCode> {
    match reply.status {
        200 => Ok(RangeHead::WholeBody),
        206 => {
            if !content_range_matches(reply.content_range.as_deref(), expected) {
                return Err(SyncErrorCode::RangeUnsupported);
            }
            pinned(target.kind, target.revision, reply.etag.as_deref())?;
            match reply.body {
                ReadBody::Read(bytes) if bytes.len() == limit => Ok(RangeHead::Bytes(bytes)),
                _ => Err(SyncErrorCode::ProviderRequestFailed),
            }
        }
        status => Err(refusal_code(target.kind, status, &reply.body)),
    }
}

/// Retire the WebDAV row a 404 proved gone, by the rule of a file that vanishes
/// from a listing, so the listing stops offering it.
async fn retire(store: &SharedStore, target: &Target<'_>) -> Result<(), SyncError> {
    let store = Arc::clone(store);
    let (kind, path, revision) = (
        target.kind,
        target.path.to_owned(),
        target.revision.to_owned(),
    );
    spawn_blocking(move || {
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin()?;
        retire_revision(&transaction, kind, &path, &revision)?;
        transaction.commit()
    })
    .await
    .map_err(storage)?
    .map_err(storage)
}

/// Read `length` bytes of a listed file from `offset` (LIB-009).
///
/// # Errors
///
/// `invalid-remote-path`, or `invalid-request` for a malformed revision, a length of
/// 0 or over 5 MiB, a range that does not lie inside the recorded size (the sum is
/// checked, so no overflow slips through), a path that is not a listed file of the
/// approved scope or a row that is `unsupported` or has no remote copy.
/// `revision-changed` when the path is listed under another revision, when the
/// provider answers 412 or 416 (or a Dropbox `path/not_found` 409) or when a WebDAV
/// reply is not for the pinned ETag. `remote-file-gone` for a 404 (on WebDAV the row
/// is retired too, unless the session ended meanwhile, which is `stale-session`).
/// `range-unsupported` for a 206 whose `Content-Range` is not exactly what was asked
/// for. `reauthorization-required` for a 401 (or a Dropbox 403),
/// `provider-request-failed` for a body of the wrong length or any other status, and
/// the port's own codes (`stale-session`, `offline`, ...).
pub(crate) async fn read_range<P: ReadPort>(
    port: &P,
    store: &SharedStore,
    target: &Target<'_>,
    offset: u64,
    length: u64,
) -> Result<RangeRead, SyncError> {
    validate_identity(target.kind, target.path, target.revision)?;
    if length == 0 || length > u64::try_from(MAX_RANGE_READ).map_err(storage)? {
        return Err(invalid_request());
    }
    let size = listed_size(store, target).await?;
    // `last < size` is `offset + length <= size` without a sum that can wrap.
    let last = offset
        .checked_add(length - 1)
        .filter(|last| *last < size)
        .ok_or_else(invalid_request)?;
    let expected = format!("bytes {offset}-{last}/{size}");
    let request = read_request(target, Some((offset, last)))?;
    let limit = usize::try_from(length).map_err(storage)?;
    let mode = ReadMode::Range {
        content_range: &expected,
    };
    let reply = port.read(&request, mode, limit).await?;
    match interpret_range_head(target, &expected, limit, reply) {
        Ok(RangeHead::Bytes(bytes)) => Ok(RangeRead::Partial {
            bytes: STANDARD.encode(bytes),
            total_size: size,
        }),
        Ok(RangeHead::WholeBody) => Ok(RangeRead::WholeBody),
        Err(code) => {
            if code == SyncErrorCode::RemoteFileGone && target.kind == ProviderKind::Webdav {
                port.ensure_current()?;
                match retire(store, target).await {
                    Ok(()) => {}
                    // The file is gone either way: a failed write leaves the row for
                    // the next full listing to sweep and must not replace the code.
                    Err(_kept_for_the_next_sweep) => {}
                }
            }
            Err(SyncError::new(code))
        }
    }
}

/// Read the whole listed file, which must be exactly its recorded size and at most
/// `max_bytes` (spec §5.2: 50 MiB). The read stops as soon as the declared or
/// streamed size passes the recorded size.
///
/// # Errors
///
/// As [`read_range`], and `invalid-request` for a `max_bytes` of 0 or over 50 MiB, an
/// empty file, or a file larger than `max_bytes` (nothing is transferred then);
/// `revision-changed` when the body is not exactly the recorded size.
pub(crate) async fn download<P: ReadPort>(
    port: &P,
    store: &SharedStore,
    target: &Target<'_>,
    max_bytes: u64,
) -> Result<Vec<u8>, SyncError> {
    validate_identity(target.kind, target.path, target.revision)?;
    if max_bytes == 0 || max_bytes > u64::try_from(MAX_PUBLICATION_BYTES).map_err(storage)? {
        return Err(invalid_request());
    }
    let size = listed_size(store, target).await?;
    if size == 0 || size > max_bytes {
        return Err(invalid_request());
    }
    let limit = usize::try_from(size).map_err(storage)?;
    let request = read_request(target, None)?;
    let reply = port.read(&request, ReadMode::Whole, limit).await?;
    let code = match (reply.status, reply.body) {
        (200, ReadBody::Read(bytes)) => {
            match pinned(target.kind, target.revision, reply.etag.as_deref()) {
                Ok(()) if bytes.len() == limit => return Ok(bytes),
                Ok(()) => SyncErrorCode::RevisionChanged,
                Err(code) => code,
            }
        }
        (200, _) => SyncErrorCode::RevisionChanged,
        (status, body) => refusal_code(target.kind, status, &body),
    };
    if code == SyncErrorCode::RemoteFileGone && target.kind == ProviderKind::Webdav {
        port.ensure_current()?;
        match retire(store, target).await {
            Ok(()) => {}
            // See `read_range`: the code stays `remote-file-gone`.
            Err(_kept_for_the_next_sweep) => {}
        }
    }
    Err(SyncError::new(code))
}

/// [`download`] a listed file inside the held slot, then hash it and attest the hash.
///
/// A cancel drops the read and attests nothing; once the read and the hash are done
/// the transfer is committed and the row is written.
///
/// # Errors
///
/// As [`download`], `cancelled`, `revision-changed` when the listing no longer holds
/// this revision, and `storage-error`.
pub(crate) async fn transfer_file<P: ReadPort>(
    port: &P,
    store: &SharedStore,
    target: &Target<'_>,
    max_bytes: u64,
    transfer: &Transfer,
    progress: Option<&Progress>,
) -> Result<DownloadedFile, SyncError> {
    let file = transfer
        .run(async {
            let bytes = download(port, store, target, max_bytes).await?;
            describe_off_thread(bytes).await
        })
        .await?;
    transfer.commit()?;
    attest(store, target, &file.sha256).await?;
    if let Some(progress) = progress {
        progress.finish(file.size);
    }
    Ok(file)
}

/// Reads the minima copy of a book from the approved folder.
pub(crate) trait ObjectPort {
    /// The whole object of `book_id`, at most 50 MiB, as [`ReadPort::read`] does.
    /// The implementation builds the object's name; the caller has validated the id.
    fn read_object(
        &self,
        book_id: &str,
    ) -> impl Future<Output = Result<ReadReply, SyncError>> + Send;
}

/// The answer to a download of a book's minima copy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub(crate) enum ObjectDownload {
    Downloaded(DownloadedFile),
    /// The folder holds no copy of this book.
    Missing,
}

/// Download the minima copy of a book inside the held slot. No listed row is read or
/// written: the WebView verifies that the hash equals the book id.
///
/// # Errors
///
/// `invalid-request` for an id that is not 64 lower-case hex digits, `cancelled`,
/// `provider-request-failed` for a body over 50 MiB or an unexpected status, the
/// codes of [`refusal_code`] and the port's own.
pub(crate) async fn transfer_object<P: ObjectPort>(
    port: &P,
    kind: ProviderKind,
    book_id: &str,
    transfer: &Transfer,
    progress: Option<&Progress>,
) -> Result<ObjectDownload, SyncError> {
    let hex = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
    if book_id.len() != 64 || !book_id.bytes().all(hex) {
        return Err(invalid_request());
    }
    let downloaded = transfer
        .run(async {
            let reply = port.read_object(book_id).await?;
            let missing_path = matches!(
                &reply.body,
                ReadBody::Detail(detail) if dropbox_path_not_found(detail)
            );
            match (reply.status, reply.body) {
                (200, ReadBody::Read(bytes)) => describe_off_thread(bytes).await.map(Some),
                (200, _) => Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)),
                (404, _) => Ok(None),
                (409, _) if kind == ProviderKind::Dropbox && missing_path => Ok(None),
                (status, body) => Err(SyncError::new(refusal_code(kind, status, &body))),
            }
        })
        .await?;
    transfer.commit()?;
    let Some(file) = downloaded else {
        return Ok(ObjectDownload::Missing);
    };
    if let Some(progress) = progress {
        progress.finish(file.size);
    }
    Ok(ObjectDownload::Downloaded(file))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_files_store::{upsert_listed, ListedFile, RemoteFilesStore};
    use crate::remote_transfer::{Purpose, RemoteTransfers};
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use tauri::async_runtime::block_on;

    const FOLDER: &str = "/Books";
    const DAV: &str = "https://dav.example.test/books";
    const ETAG: &str = "\"e1\"";
    const SENTINEL: &str = "tok-SECRET-body";
    const SCOPE: &str = "scope-a";

    struct Call {
        request: NativeRequest,
        mode: String,
        limit: usize,
    }

    struct FakePort {
        script: Mutex<VecDeque<Result<ReadReply, SyncError>>>,
        calls: Mutex<Vec<Call>>,
        /// Set once the session has ended (see `ReadPort::ensure_current`).
        stale: std::sync::atomic::AtomicBool,
    }

    impl FakePort {
        fn new(script: Vec<Result<ReadReply, SyncError>>) -> Self {
            Self {
                script: Mutex::new(script.into()),
                calls: Mutex::new(Vec::new()),
                stale: std::sync::atomic::AtomicBool::new(false),
            }
        }

        fn ended(self) -> Self {
            self.stale.store(true, std::sync::atomic::Ordering::Relaxed);
            self
        }

        fn calls(&self) -> usize {
            self.calls.lock().unwrap().len()
        }

        fn only_call(&self) -> Call {
            let mut calls = self.calls.lock().unwrap();
            assert_eq!(calls.len(), 1, "exactly one request");
            calls.remove(0)
        }
    }

    impl ReadPort for FakePort {
        async fn read(
            &self,
            request: &NativeRequest,
            mode: ReadMode<'_>,
            limit: usize,
        ) -> Result<ReadReply, SyncError> {
            self.calls.lock().unwrap().push(Call {
                request: request.clone(),
                mode: format!("{mode:?}"),
                limit,
            });
            self.script
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)))
        }

        fn ensure_current(&self) -> Result<(), SyncError> {
            if self.stale.load(std::sync::atomic::Ordering::Relaxed) {
                Err(SyncError::new(SyncErrorCode::StaleSession))
            } else {
                Ok(())
            }
        }
    }

    fn partial(range: &str, body: &[u8]) -> Result<ReadReply, SyncError> {
        Ok(ReadReply {
            status: 206,
            content_range: Some(range.to_owned()),
            etag: None,
            body: ReadBody::Read(body.to_vec()),
        })
    }

    /// The reply as a WebDAV server that honours `If-Match` sends it.
    fn pinned_to(reply: Result<ReadReply, SyncError>, etag: &str) -> Result<ReadReply, SyncError> {
        reply.map(|reply| ReadReply {
            etag: Some(etag.to_owned()),
            ..reply
        })
    }

    fn head(status: u16) -> Result<ReadReply, SyncError> {
        Ok(ReadReply {
            status,
            content_range: None,
            etag: None,
            body: ReadBody::Skipped,
        })
    }

    fn whole(bytes: &[u8]) -> Result<ReadReply, SyncError> {
        Ok(ReadReply {
            status: 200,
            content_range: None,
            etag: None,
            body: ReadBody::Read(bytes.to_vec()),
        })
    }

    /// The listing the reads may name.
    fn listing() -> SharedStore {
        let mut store = RemoteFilesStore::memory();
        let transaction = store.begin().unwrap();
        let files = [
            (ProviderKind::Dropbox, "A/b.epub", Some("r1"), 100),
            (ProviderKind::Dropbox, "A/ready.epub", Some("r2"), 3),
            (ProviderKind::Dropbox, "weak.epub", None, 50),
            (ProviderKind::Dropbox, "failed.epub", Some("r3"), 50),
            (ProviderKind::Dropbox, "gone.epub", Some("r4"), 50),
            (ProviderKind::Dropbox, "empty.epub", Some("r5"), 0),
            (
                ProviderKind::Dropbox,
                "huge.epub",
                Some("r6"),
                60 * 1024 * 1024,
            ),
            (
                ProviderKind::Dropbox,
                "six.epub",
                Some("r7"),
                6 * 1024 * 1024,
            ),
            (ProviderKind::Webdav, "a.epub", Some(ETAG), 100),
            (
                ProviderKind::Webdav,
                "Sub Dir/é&%.epub",
                Some("\"e2\""),
                100,
            ),
        ];
        for (kind, path, revision, size) in files {
            let file = ListedFile {
                path: path.to_owned(),
                revision: revision.map(str::to_owned),
                size,
                file_id: None,
            };
            upsert_listed(&transaction, kind, &file, "m").unwrap();
        }
        transaction.commit().unwrap();
        let connection = store.connection();
        for kind in [ProviderKind::Dropbox, ProviderKind::Webdav] {
            connection
                .execute(
                    "INSERT INTO discovery_state (provider, scope) VALUES (?1, ?2)
                     ON CONFLICT(provider) DO UPDATE SET scope = excluded.scope",
                    rusqlite::params![
                        if kind == ProviderKind::Dropbox {
                            "dropbox"
                        } else {
                            "webdav"
                        },
                        SCOPE
                    ],
                )
                .unwrap();
        }
        for (path, status) in [
            ("A/ready.epub", "ready"),
            ("failed.epub", "failed"),
            ("gone.epub", "no-remote-copy"),
        ] {
            connection
                .execute(
                    "UPDATE remote_files SET status = ?2 WHERE path = ?1",
                    [path, status],
                )
                .unwrap();
        }
        Arc::new(Mutex::new(store))
    }

    fn dropbox<'a>(path: &'a str, revision: &'a str) -> Target<'a> {
        Target {
            kind: ProviderKind::Dropbox,
            destination: FOLDER,
            scope: SCOPE,
            path,
            revision,
        }
    }

    fn webdav<'a>(path: &'a str, revision: &'a str) -> Target<'a> {
        Target {
            kind: ProviderKind::Webdav,
            destination: DAV,
            scope: SCOPE,
            path,
            revision,
        }
    }

    fn range(
        port: &FakePort,
        store: &SharedStore,
        target: &Target<'_>,
        offset: u64,
        length: u64,
    ) -> Result<RangeRead, SyncError> {
        block_on(read_range(port, store, target, offset, length))
    }

    fn fetch(
        port: &FakePort,
        store: &SharedStore,
        target: &Target<'_>,
        max_bytes: u64,
    ) -> Result<Vec<u8>, SyncError> {
        block_on(download(port, store, target, max_bytes))
    }

    fn code<T: std::fmt::Debug>(result: Result<T, SyncError>) -> SyncErrorCode {
        result.unwrap_err().code
    }

    fn rows_of(store: &SharedStore) -> Vec<(String, String)> {
        let guard = store.lock().unwrap();
        let mut statement = guard
            .connection()
            .prepare("SELECT path, status FROM remote_files ORDER BY path")
            .unwrap();
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap();
        rows.collect::<rusqlite::Result<_>>().unwrap()
    }

    #[test]
    fn a_dropbox_range_pins_the_revision_and_returns_the_exact_bytes() {
        let store = listing();
        let port = FakePort::new(vec![partial("bytes 10-19/100", b"0123456789")]);

        let read = range(&port, &store, &dropbox("A/b.epub", "r1"), 10, 10).unwrap();

        assert_eq!(
            serde_json::to_value(&read).unwrap(),
            serde_json::json!({
                "status": "partial",
                "bytes": STANDARD.encode(b"0123456789"),
                "totalSize": 100
            })
        );
        let call = port.only_call();
        assert_eq!(call.request.method, "POST");
        assert_eq!(call.request.url, DROPBOX_DOWNLOAD);
        assert_eq!(
            call.request.headers,
            BTreeMap::from([
                (
                    "dropbox-api-arg".to_owned(),
                    r#"{"path":"rev:r1"}"#.to_owned()
                ),
                ("range".to_owned(), "bytes=10-19".to_owned()),
            ])
        );
        assert_eq!(call.request.body, None);
        assert_eq!(call.mode, r#"Range { content_range: "bytes 10-19/100" }"#);
        assert_eq!(call.limit, 10);
    }

    #[test]
    fn a_webdav_range_is_conditional_on_the_listed_etag_and_encodes_each_segment() {
        let store = listing();
        let port = FakePort::new(vec![pinned_to(partial("bytes 0-0/100", b"P"), "\"e2\"")]);
        range(&port, &store, &webdav("Sub Dir/é&%.epub", "\"e2\""), 0, 1).unwrap();
        let call = port.only_call();
        assert_eq!(call.request.method, "GET");
        assert_eq!(
            call.request.url,
            "https://dav.example.test/books/Sub%20Dir/%C3%A9&%25.epub"
        );
        assert_eq!(
            call.request.headers,
            BTreeMap::from([
                ("if-match".to_owned(), "\"e2\"".to_owned()),
                ("range".to_owned(), "bytes=0-0".to_owned()),
            ])
        );
        // The builder's request is inside the transport's policy, whatever the name.
        let destination = DAV;
        for target in [webdav("a.epub", ETAG), webdav("Sub Dir/é&%.epub", "\"e2\"")] {
            let request = read_request(&target, Some((0, 9))).unwrap();
            assert!(crate::sync_http::request_in_native_policy(
                ProviderKind::Webdav,
                destination,
                &request
            ));
        }
        let request = read_request(&dropbox("A/b.epub", "r1"), None).unwrap();
        assert!(crate::sync_http::request_in_native_policy(
            ProviderKind::Dropbox,
            FOLDER,
            &request
        ));
    }

    #[test]
    fn only_the_exact_partial_reply_is_accepted() {
        let store = listing();
        let target = dropbox("A/b.epub", "r1");
        // The Content-Range must be the one asked for: start, end, total, unit.
        for wrong in [
            "bytes 11-20/100",
            "bytes 10-18/100",
            "bytes 10-19/101",
            "bytes 10-19/*",
            "bytes */100",
            "items 10-19/100",
            "bytes 10-19/100/1",
            "bytes 10 - 19/100",
        ] {
            let port = FakePort::new(vec![partial(wrong, b"0123456789")]);
            assert_eq!(
                code(range(&port, &store, &target, 10, 10)),
                SyncErrorCode::RangeUnsupported,
                "{wrong}"
            );
        }
        let missing = FakePort::new(vec![Ok(ReadReply {
            status: 206,
            content_range: None,
            etag: None,
            body: ReadBody::Skipped,
        })]);
        assert_eq!(
            code(range(&missing, &store, &target, 10, 10)),
            SyncErrorCode::RangeUnsupported
        );
        // A body that is not exactly the length is a failed reply, never a short read.
        for body in [
            partial("bytes 10-19/100", b"012345678"),
            partial("bytes 10-19/100", b"01234567890"),
            Ok(ReadReply {
                status: 206,
                content_range: Some("bytes 10-19/100".to_owned()),
                etag: None,
                body: ReadBody::OverLimit,
            }),
            Ok(ReadReply {
                status: 206,
                content_range: Some("bytes 10-19/100".to_owned()),
                etag: None,
                body: ReadBody::Skipped,
            }),
        ] {
            let port = FakePort::new(vec![body]);
            assert_eq!(
                code(range(&port, &store, &target, 10, 10)),
                SyncErrorCode::ProviderRequestFailed
            );
        }
    }

    #[test]
    fn a_whole_body_answer_is_reported_without_a_byte_read() {
        let store = listing();
        let port = FakePort::new(vec![head(200)]);
        let read = range(&port, &store, &dropbox("A/b.epub", "r1"), 0, 10).unwrap();
        assert_eq!(
            serde_json::to_value(read).unwrap(),
            serde_json::json!({ "status": "whole-body" })
        );
    }

    fn conflict(body: &str) -> Result<ReadReply, SyncError> {
        Ok(ReadReply {
            status: 409,
            content_range: None,
            etag: None,
            body: ReadBody::Detail(body.as_bytes().to_vec()),
        })
    }

    #[test]
    fn error_statuses_map_to_the_fixed_taxonomy() {
        use ProviderKind::{Dropbox, Webdav};
        let cases = [
            // A range the file can no longer satisfy means it is no longer the listed one.
            (Dropbox, 416, SyncErrorCode::RevisionChanged),
            (Webdav, 416, SyncErrorCode::RevisionChanged),
            (Webdav, 412, SyncErrorCode::RevisionChanged),
            // Without the error body a 409 is not evidence of a change.
            (Dropbox, 409, SyncErrorCode::ProviderRequestFailed),
            (Webdav, 409, SyncErrorCode::ProviderRequestFailed),
            (Dropbox, 401, SyncErrorCode::ReauthorizationRequired),
            (Dropbox, 403, SyncErrorCode::ReauthorizationRequired),
            // One refused WebDAV file does not call for reauthorizing the provider.
            (Webdav, 403, SyncErrorCode::ProviderRequestFailed),
            (Dropbox, 404, SyncErrorCode::RemoteFileGone),
            (Dropbox, 429, SyncErrorCode::ProviderRequestFailed),
            (Webdav, 500, SyncErrorCode::ProviderRequestFailed),
            (Webdav, 204, SyncErrorCode::ProviderRequestFailed),
        ];
        for (kind, status, expected) in cases {
            let target = match kind {
                Dropbox => dropbox("A/b.epub", "r1"),
                Webdav => webdav("Sub Dir/é&%.epub", "\"e2\""),
            };
            let port = FakePort::new(vec![head(status)]);
            assert_eq!(
                code(range(&port, &store_of_listing(), &target, 0, 10)),
                expected,
                "{kind:?} {status}"
            );
        }
        // Whole reads have no 416 range to be unsatisfiable, but a changed size is a change.
        let store = listing();
        let port = FakePort::new(vec![head(416)]);
        assert_eq!(
            code(fetch(&port, &store, &dropbox("A/ready.epub", "r2"), 10)),
            SyncErrorCode::RevisionChanged
        );
    }

    fn store_of_listing() -> SharedStore {
        listing()
    }

    #[test]
    fn a_dropbox_conflict_is_a_changed_file_only_when_the_path_was_not_found() {
        let store = listing();
        let target = dropbox("A/b.epub", "r1");
        let cases = [
            (
                r#"{"error_summary":"path/not_found/..","error":{".tag":"path","path":{".tag":"not_found"}}}"#,
                SyncErrorCode::RevisionChanged,
            ),
            (
                r#"{"error":{".tag":"path","path":{".tag":"restricted_content"}}}"#,
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                r#"{"error":{".tag":"other"}}"#,
                SyncErrorCode::ProviderRequestFailed,
            ),
            ("not json", SyncErrorCode::ProviderRequestFailed),
            ("", SyncErrorCode::ProviderRequestFailed),
        ];
        for (body, expected) in cases {
            let port = FakePort::new(vec![conflict(body)]);
            assert_eq!(
                code(range(&port, &store, &target, 0, 10)),
                expected,
                "{body}"
            );
            let port = FakePort::new(vec![conflict(body)]);
            assert_eq!(
                code(fetch(&port, &store, &dropbox("A/ready.epub", "r2"), 3)),
                expected
            );
        }
        // A WebDAV 409 never reads as a change.
        let port = FakePort::new(vec![conflict(
            r#"{"error":{".tag":"path","path":{".tag":"not_found"}}}"#,
        )]);
        assert_eq!(
            code(range(&port, &store, &webdav("a.epub", ETAG), 0, 10)),
            SyncErrorCode::ProviderRequestFailed
        );
    }

    #[test]
    fn a_dropbox_404_does_not_retire_the_row_but_a_webdav_one_does() {
        let store = listing();
        let port = FakePort::new(vec![head(404)]);
        assert_eq!(
            code(range(&port, &store, &dropbox("A/b.epub", "r1"), 0, 10)),
            SyncErrorCode::RemoteFileGone
        );
        let port = FakePort::new(vec![head(404)]);
        assert_eq!(
            code(fetch(&port, &store, &dropbox("A/ready.epub", "r2"), 3)),
            SyncErrorCode::RemoteFileGone
        );
        let rows = rows_of(&store);
        assert!(rows.contains(&("A/b.epub".to_owned(), "pending".to_owned())));
        assert!(rows.contains(&("A/ready.epub".to_owned(), "ready".to_owned())));
        let port = FakePort::new(vec![head(404)]);
        assert_eq!(
            code(fetch(&port, &store, &webdav("a.epub", ETAG), 100)),
            SyncErrorCode::RemoteFileGone
        );
        assert!(!rows_of(&store).iter().any(|row| row.0 == "a.epub"));
    }

    #[test]
    fn a_result_that_outlived_its_session_changes_nothing_and_a_failed_retire_keeps_the_code() {
        // The session ended while the request was in flight: nothing is retired.
        let store = listing();
        let port = FakePort::new(vec![head(404)]).ended();
        assert_eq!(
            code(range(&port, &store, &webdav("a.epub", ETAG), 0, 10)),
            SyncErrorCode::StaleSession
        );
        assert!(rows_of(&store).iter().any(|row| row.0 == "a.epub"));
        let port = FakePort::new(vec![head(404)]).ended();
        assert_eq!(
            code(fetch(&port, &store, &webdav("a.epub", ETAG), 100)),
            SyncErrorCode::StaleSession
        );
        assert!(rows_of(&store).iter().any(|row| row.0 == "a.epub"));

        // A retire that cannot be written does not replace the answer.
        let store = listing();
        store
            .lock()
            .unwrap()
            .connection()
            .execute_batch(
                "CREATE TRIGGER keep BEFORE DELETE ON remote_files
                 BEGIN SELECT RAISE(ABORT, 'read only'); END;",
            )
            .unwrap();
        let port = FakePort::new(vec![head(404)]);
        assert_eq!(
            code(range(&port, &store, &webdav("a.epub", ETAG), 0, 10)),
            SyncErrorCode::RemoteFileGone
        );
        assert!(rows_of(&store).iter().any(|row| row.0 == "a.epub"));
    }

    #[test]
    fn a_webdav_reply_for_another_etag_is_a_changed_file_even_without_a_412() {
        let store = listing();
        let target = webdav("a.epub", ETAG);
        let body = vec![7; 100];
        // The server ignored If-Match and served a same-size replacement.
        for etag in [Some("\"replacement\""), Some("W/\"e1\""), None] {
            let mut ranged = partial("bytes 0-99/100", &body);
            let mut whole_file = whole(&body);
            if let (Some(etag), Ok(ranged), Ok(whole_file)) =
                (etag, ranged.as_mut(), whole_file.as_mut())
            {
                ranged.etag = Some(etag.to_owned());
                whole_file.etag = Some(etag.to_owned());
            }
            let port = FakePort::new(vec![ranged]);
            assert_eq!(
                code(range(&port, &store, &target, 0, 100)),
                SyncErrorCode::RevisionChanged,
                "{etag:?}"
            );
            let port = FakePort::new(vec![whole_file]);
            assert_eq!(
                code(fetch(&port, &store, &target, 100)),
                SyncErrorCode::RevisionChanged,
                "{etag:?}"
            );
        }
        // The pinned ETag is accepted, and Dropbox (pinned by rev:) needs no ETag.
        let port = FakePort::new(vec![pinned_to(whole(&body), ETAG)]);
        assert_eq!(fetch(&port, &store, &target, 100).unwrap(), body);
        let port = FakePort::new(vec![whole(&body)]);
        assert_eq!(
            fetch(&port, &store, &dropbox("A/b.epub", "r1"), 100).unwrap(),
            body
        );
    }

    #[test]
    fn the_content_range_unit_and_spaces_are_tolerated_but_the_numbers_are_exact() {
        let store = listing();
        let target = dropbox("A/b.epub", "r1");
        for tolerated in ["BYTES 10-19/100", " bytes 10-19/100 ", "Bytes 10-19/100"] {
            let port = FakePort::new(vec![partial(tolerated, b"0123456789")]);
            assert!(range(&port, &store, &target, 10, 10).is_ok(), "{tolerated}");
        }
        let port = FakePort::new(vec![partial("BYTES 10-19/99", b"0123456789")]);
        assert_eq!(
            code(range(&port, &store, &target, 10, 10)),
            SyncErrorCode::RangeUnsupported
        );
    }

    #[test]
    fn a_failed_row_is_readable_and_an_unsupported_one_is_not() {
        let store = listing();
        let port = FakePort::new(vec![partial("bytes 0-9/50", b"0123456789")]);
        range(&port, &store, &dropbox("failed.epub", "r3"), 0, 10).unwrap();
        let port = FakePort::new(vec![]);
        assert_eq!(
            code(range(&port, &store, &dropbox("empty.epub", "r5"), 0, 1)),
            SyncErrorCode::InvalidRequest
        );
    }

    #[test]
    fn a_listing_made_under_another_scope_is_not_readable() {
        let store = listing();
        let elsewhere = Target {
            scope: "scope-b",
            ..dropbox("A/b.epub", "r1")
        };
        let port = FakePort::new(vec![]);
        assert_eq!(
            code(range(&port, &store, &elsewhere, 0, 1)),
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(
            code(fetch(&port, &store, &elsewhere, 100)),
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(port.calls(), 0);
    }

    #[test]
    fn the_range_head_is_interpreted_without_a_port() {
        let target = dropbox("A/b.epub", "r1");
        let expected = "bytes 0-1/100";
        let head_of = |status, content_range: Option<&str>, body| ReadReply {
            status,
            content_range: content_range.map(str::to_owned),
            etag: None,
            body,
        };
        let interpret = |reply| interpret_range_head(&target, expected, 2, reply);
        assert_eq!(
            interpret(head_of(206, Some(expected), ReadBody::Read(vec![1, 2]))),
            Ok(RangeHead::Bytes(vec![1, 2]))
        );
        assert_eq!(
            interpret(head_of(200, None, ReadBody::Skipped)),
            Ok(RangeHead::WholeBody)
        );
        assert_eq!(
            interpret(head_of(206, Some("bytes 0-1/99"), ReadBody::Skipped)),
            Err(SyncErrorCode::RangeUnsupported)
        );
        assert_eq!(
            interpret(head_of(206, Some(expected), ReadBody::Read(vec![1]))),
            Err(SyncErrorCode::ProviderRequestFailed)
        );
        assert_eq!(
            interpret(head_of(404, None, ReadBody::Skipped)),
            Err(SyncErrorCode::RemoteFileGone)
        );
    }

    #[test]
    fn a_webdav_404_retires_the_listed_row_so_the_listing_stops_offering_it() {
        let store = listing();
        let port = FakePort::new(vec![head(404)]);
        assert_eq!(
            code(range(&port, &store, &webdav("a.epub", ETAG), 0, 10)),
            SyncErrorCode::RemoteFileGone
        );
        let paths: Vec<String> = rows_of(&store).into_iter().map(|row| row.0).collect();
        assert!(!paths.contains(&"a.epub".to_owned()));
        assert!(paths.contains(&"Sub Dir/é&%.epub".to_owned()));
        // The next read of it is no longer a listed file.
        let again = FakePort::new(vec![]);
        assert_eq!(
            code(range(&again, &store, &webdav("a.epub", ETAG), 0, 10)),
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(again.calls(), 0);

        // A linked row keeps its link and is reported as having no remote copy.
        let linked = listing();
        linked
            .lock()
            .unwrap()
            .connection()
            .execute(
                "UPDATE remote_files SET fingerprint = ?1 WHERE path = 'a.epub'",
                [&"f".repeat(64)],
            )
            .unwrap();
        let port = FakePort::new(vec![head(404)]);
        range(&port, &linked, &webdav("a.epub", ETAG), 0, 10).unwrap_err();
        assert!(rows_of(&linked).contains(&("a.epub".to_owned(), "no-remote-copy".to_owned())));
    }

    #[test]
    fn offsets_and_lengths_are_bounded_by_the_recorded_size_without_overflow() {
        let store = listing();
        let target = dropbox("A/b.epub", "r1");
        let invalid = [
            (0, 0),
            (0, 101),
            (1, 100),
            (100, 1),
            (101, 1),
            (u64::MAX, 1),
            (1, u64::MAX),
            (u64::MAX, u64::MAX),
            (u64::MAX - 1, 2),
            (0, u64::MAX),
        ];
        for (offset, length) in invalid {
            let port = FakePort::new(vec![]);
            assert_eq!(
                code(range(&port, &store, &target, offset, length)),
                SyncErrorCode::InvalidRequest,
                "{offset}+{length}"
            );
            assert_eq!(port.calls(), 0, "nothing is sent for {offset}+{length}");
        }
        // The last byte, and exactly the whole file, are inside.
        let port = FakePort::new(vec![partial("bytes 99-99/100", b"x")]);
        range(&port, &store, &target, 99, 1).unwrap();
        let port = FakePort::new(vec![partial("bytes 0-99/100", &[1; 100])]);
        range(&port, &store, &target, 0, 100).unwrap();
        // 5 MiB is the most one call reads, and 5 MiB + 1 is refused first.
        let six = dropbox("six.epub", "r7");
        let five = u64::try_from(MAX_RANGE_READ).unwrap();
        let port = FakePort::new(vec![partial(
            &format!("bytes 1-{}/{}", five, 6 * 1024 * 1024),
            &vec![0; MAX_RANGE_READ],
        )]);
        range(&port, &store, &six, 1, five).unwrap();
        let port = FakePort::new(vec![]);
        assert_eq!(
            code(range(&port, &store, &six, 0, five + 1)),
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(port.calls(), 0);
    }

    #[test]
    fn only_a_listed_readable_file_may_be_named() {
        let store = listing();
        let unknown_to_the_listing = [
            (dropbox("A/other.epub", "r1"), SyncErrorCode::InvalidRequest),
            (dropbox("weak.epub", ""), SyncErrorCode::InvalidRequest),
            (dropbox("empty.epub", "r5"), SyncErrorCode::InvalidRequest),
            (dropbox("huge.epub", "r6"), SyncErrorCode::InvalidRequest),
            (dropbox("gone.epub", "r4"), SyncErrorCode::InvalidRequest),
            // Another provider's file.
            (dropbox("a.epub", "r1"), SyncErrorCode::InvalidRequest),
            // Listed, but under another revision.
            (dropbox("A/b.epub", "r9"), SyncErrorCode::RevisionChanged),
            (
                webdav("a.epub", "\"other\""),
                SyncErrorCode::RevisionChanged,
            ),
            // Not shaped like anything the provider lists.
            (dropbox("A/b.epub", "r 1"), SyncErrorCode::InvalidRequest),
            (dropbox("A/b.epub", "\"r1\""), SyncErrorCode::InvalidRequest),
            (webdav("a.epub", "W/\"e1\""), SyncErrorCode::InvalidRequest),
            (webdav("a.epub", "e1"), SyncErrorCode::InvalidRequest),
            (webdav("a.epub", ""), SyncErrorCode::InvalidRequest),
            // Not a safe path.
            (
                dropbox("../etc/passwd", "r1"),
                SyncErrorCode::InvalidRemotePath,
            ),
            (dropbox("/A/b.epub", "r1"), SyncErrorCode::InvalidRemotePath),
            (dropbox("A//b.epub", "r1"), SyncErrorCode::InvalidRemotePath),
            (dropbox("A\\b.epub", "r1"), SyncErrorCode::InvalidRemotePath),
            (dropbox("", "r1"), SyncErrorCode::InvalidRemotePath),
        ];
        for (target, expected) in unknown_to_the_listing {
            let port = FakePort::new(vec![]);
            assert_eq!(
                code(range(&port, &store, &target, 0, 1)),
                expected,
                "{target:?}"
            );
            assert_eq!(
                code(fetch(&port, &store, &target, 10)),
                expected,
                "{target:?}"
            );
            assert_eq!(port.calls(), 0, "{target:?}: no request");
        }
    }

    #[test]
    fn a_download_is_exactly_the_recorded_size_and_hashed_natively() {
        let store = listing();
        let target = dropbox("A/ready.epub", "r2");
        let port = FakePort::new(vec![whole(b"abc")]);

        let bytes = fetch(&port, &store, &target, 3).unwrap();

        assert_eq!(bytes, b"abc");
        let call = port.only_call();
        assert_eq!(call.mode, "Whole");
        assert_eq!(call.limit, 3, "the read stops at the recorded size");
        assert_eq!(
            call.request.headers,
            BTreeMap::from([(
                "dropbox-api-arg".to_owned(),
                r#"{"path":"rev:r2"}"#.to_owned()
            )])
        );
        // SHA-256 of "abc" is a published test vector.
        let described = describe(&bytes);
        assert_eq!(
            serde_json::to_value(&described).unwrap(),
            serde_json::json!({
                "size": 3,
                "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                "bytes": "YWJj"
            })
        );
        assert_eq!(
            describe(b"").sha256,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    fn book_id() -> String {
        "a".repeat(64)
    }

    type Hook = Box<dyn Fn() + Send + Sync>;

    /// A port that runs a hook when asked to read, then answers or never does.
    struct HookPort {
        entered: Hook,
        reply: Mutex<Option<Result<ReadReply, SyncError>>>,
    }

    impl HookPort {
        fn answering(reply: Result<ReadReply, SyncError>) -> Self {
            Self {
                entered: Box::new(|| {}),
                reply: Mutex::new(Some(reply)),
            }
        }

        fn silent(entered: impl Fn() + Send + Sync + 'static) -> Self {
            Self {
                entered: Box::new(entered),
                reply: Mutex::new(None),
            }
        }

        async fn answer(&self) -> Result<ReadReply, SyncError> {
            (self.entered)();
            let reply = self.reply.lock().unwrap().take();
            match reply {
                Some(reply) => reply,
                None => std::future::pending().await,
            }
        }
    }

    impl ReadPort for HookPort {
        async fn read(
            &self,
            _: &NativeRequest,
            _: ReadMode<'_>,
            _: usize,
        ) -> Result<ReadReply, SyncError> {
            self.answer().await
        }

        fn ensure_current(&self) -> Result<(), SyncError> {
            Ok(())
        }
    }

    impl ObjectPort for HookPort {
        async fn read_object(&self, _: &str) -> Result<ReadReply, SyncError> {
            self.answer().await
        }
    }

    fn held_hash(store: &SharedStore) -> Option<String> {
        store
            .lock()
            .unwrap()
            .connection()
            .query_row(
                "SELECT downloaded_sha256 FROM remote_files WHERE path = 'A/ready.epub'",
                [],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn open_transfer(transfers: &RemoteTransfers) -> Transfer {
        block_on(transfers.admit(Purpose::Open, Some("open-0001"))).expect("the slot is free")
    }

    fn recorded_progress() -> (Progress, Arc<Mutex<Vec<(u64, Option<u64>)>>>) {
        let sent: Arc<Mutex<Vec<(u64, Option<u64>)>>> = Arc::default();
        let log = Arc::clone(&sent);
        let progress = Progress::new(
            move |p| log.lock().unwrap().push((p.received, p.total)),
            std::time::Instant::now,
        );
        (progress, sent)
    }

    #[test]
    fn a_cancelled_file_transfer_attests_nothing_and_frees_the_slot() {
        let store = listing();
        let transfers = Arc::new(RemoteTransfers::default());
        let cancel = Arc::clone(&transfers);
        let port = HookPort::silent(move || {
            let reply = serde_json::to_value(cancel.cancel("open-0001").unwrap()).unwrap();
            assert_eq!(reply["status"], "cancelling");
        });
        let (progress, sent) = recorded_progress();
        let transfer = open_transfer(&transfers);
        let target = dropbox("A/ready.epub", "r2");
        let result = block_on(transfer_file(
            &port,
            &store,
            &target,
            3,
            &transfer,
            Some(&progress),
        ));
        assert_eq!(code(result), SyncErrorCode::Cancelled);
        assert_eq!(held_hash(&store), None);
        assert!(sent.lock().unwrap().is_empty());
        drop(transfer);
        drop(open_transfer(&transfers));
    }

    #[test]
    fn a_completed_file_transfer_reports_the_whole_size_after_attesting() {
        let store = listing();
        let transfers = RemoteTransfers::default();
        let transfer = open_transfer(&transfers);
        let (progress, sent) = recorded_progress();
        let port = HookPort::answering(whole(b"abc"));
        let target = dropbox("A/ready.epub", "r2");
        let file = block_on(transfer_file(
            &port,
            &store,
            &target,
            3,
            &transfer,
            Some(&progress),
        ))
        .unwrap();
        assert_eq!(held_hash(&store).as_deref(), Some(file.sha256.as_str()));
        assert_eq!(*sent.lock().unwrap(), [(0, Some(3)), (3, Some(3))]);
        assert_eq!(
            serde_json::to_value(transfers.cancel("open-0001").unwrap()).unwrap()["status"],
            "not-running"
        );
    }

    #[test]
    fn a_failed_file_transfer_keeps_its_code_and_frees_the_slot() {
        for (reply, expected) in [
            (
                Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)),
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                Err(SyncError::new(SyncErrorCode::Offline)),
                SyncErrorCode::Offline,
            ),
            (
                Err(SyncError::new(SyncErrorCode::TimedOut)),
                SyncErrorCode::TimedOut,
            ),
            (head(412), SyncErrorCode::RevisionChanged),
            (head(404), SyncErrorCode::RemoteFileGone),
        ] {
            let store = listing();
            let transfers = RemoteTransfers::default();
            let transfer = open_transfer(&transfers);
            let port = HookPort::answering(reply);
            let target = dropbox("A/ready.epub", "r2");
            let result = block_on(transfer_file(&port, &store, &target, 3, &transfer, None));
            assert_eq!(code(result), expected);
            assert_eq!(held_hash(&store), None);
            drop(transfer);
            drop(open_transfer(&transfers));
        }
    }

    #[test]
    fn an_open_preempts_a_running_extraction_within_two_seconds() {
        let transfers = Arc::new(RemoteTransfers::default());
        let (entered, reading) = std::sync::mpsc::channel::<()>();
        let extraction = tauri::async_runtime::spawn({
            let transfers = Arc::clone(&transfers);
            async move {
                let store = listing();
                let transfer = transfers.admit(Purpose::Extraction, None).await?;
                let port = HookPort::silent(move || entered.send(()).unwrap());
                let target = dropbox("A/ready.epub", "r2");
                transfer_file(&port, &store, &target, 3, &transfer, None).await
            }
        });
        reading.recv().expect("the extraction is reading");
        let asked = std::time::Instant::now();
        let open = block_on(transfers.admit(Purpose::Open, Some("open-0001"))).expect("admitted");
        assert!(asked.elapsed() < std::time::Duration::from_secs(2));
        assert_eq!(
            code(block_on(extraction).expect("task")),
            SyncErrorCode::Cancelled
        );
        drop(open);
    }

    fn object(
        kind: ProviderKind,
        id: &str,
        reply: Result<ReadReply, SyncError>,
    ) -> Result<ObjectDownload, SyncError> {
        let transfers = RemoteTransfers::default();
        let transfer = open_transfer(&transfers);
        let port = HookPort::answering(reply);
        block_on(transfer_object(&port, kind, id, &transfer, None))
    }

    #[test]
    fn a_book_object_is_downloaded_or_missing() {
        use ProviderKind::{Dropbox, Webdav};
        let downloaded = object(Webdav, &book_id(), whole(b"abc")).unwrap();
        assert_eq!(
            serde_json::to_value(downloaded).unwrap(),
            serde_json::json!({
                "status": "downloaded",
                "size": 3,
                "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                "bytes": "YWJj"
            })
        );
        let not_found = r#"{"error":{".tag":"path","path":{".tag":"not_found"}}}"#;
        for (kind, reply) in [
            (Webdav, head(404)),
            (Dropbox, head(404)),
            (Dropbox, conflict(not_found)),
        ] {
            let missing = object(kind, &book_id(), reply).unwrap();
            assert_eq!(
                serde_json::to_value(missing).unwrap(),
                serde_json::json!({ "status": "missing" })
            );
        }
    }

    #[test]
    fn a_book_object_refuses_bad_ids_bad_statuses_and_over_fifty_mib() {
        use ProviderKind::{Dropbox, Webdav};
        for id in [
            "".to_owned(),
            "a".repeat(63),
            "A".repeat(64),
            format!("../{}", "a".repeat(61)),
        ] {
            let result = object(Webdav, &id, whole(b"abc"));
            assert_eq!(code(result), SyncErrorCode::InvalidRequest, "{id}");
        }
        let over = Ok(ReadReply {
            status: 200,
            content_range: None,
            etag: None,
            body: ReadBody::OverLimit,
        });
        assert_eq!(
            code(object(Webdav, &book_id(), over)),
            SyncErrorCode::ProviderRequestFailed
        );
        for (kind, reply, expected) in [
            (Webdav, head(500), SyncErrorCode::ProviderRequestFailed),
            (
                Dropbox,
                conflict("{}"),
                SyncErrorCode::ProviderRequestFailed,
            ),
            (Dropbox, head(403), SyncErrorCode::ReauthorizationRequired),
        ] {
            assert_eq!(code(object(kind, &book_id(), reply)), expected);
        }
    }

    #[test]
    fn a_cancelled_object_transfer_returns_nothing() {
        let transfers = Arc::new(RemoteTransfers::default());
        let cancel = Arc::clone(&transfers);
        let port = HookPort::silent(move || {
            cancel.cancel("open-0001").unwrap();
        });
        let transfer = open_transfer(&transfers);
        let result = block_on(transfer_object(
            &port,
            ProviderKind::Webdav,
            &book_id(),
            &transfer,
            None,
        ));
        assert_eq!(code(result), SyncErrorCode::Cancelled);
    }

    #[test]
    fn a_download_records_its_own_hash_on_the_row_and_a_retired_row_takes_none() {
        let store = listing();
        let target = dropbox("A/ready.epub", "r2");
        let held = |path: &str| -> Option<String> {
            store
                .lock()
                .unwrap()
                .connection()
                .query_row(
                    "SELECT downloaded_sha256 FROM remote_files WHERE path = ?1",
                    [path],
                    |row| row.get(0),
                )
                .unwrap()
        };
        assert_eq!(held("A/ready.epub"), None);

        let file = describe(b"abc");
        block_on(attest(&store, &target, &file.sha256)).unwrap();

        assert_eq!(
            held("A/ready.epub").as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
        assert_eq!(held("A/ready.epub").as_deref(), Some(file.sha256.as_str()));
        // A row the listing no longer holds readable is not written, and the caller
        // gets no bytes to link.
        let retired = dropbox("gone.epub", "r4");
        assert_eq!(
            block_on(attest(&store, &retired, &file.sha256))
                .unwrap_err()
                .code,
            SyncErrorCode::RevisionChanged
        );
        assert_eq!(held("gone.epub"), None);
    }

    #[test]
    fn a_download_that_is_not_the_listed_size_is_a_changed_file() {
        let store = listing();
        let target = dropbox("A/b.epub", "r1");
        for reply in [
            whole(&[0; 99]),
            whole(&[0; 101]),
            Ok(ReadReply {
                status: 200,
                content_range: None,
                etag: None,
                body: ReadBody::OverLimit,
            }),
            head(200),
        ] {
            let port = FakePort::new(vec![reply]);
            assert_eq!(
                code(fetch(&port, &store, &target, 100)),
                SyncErrorCode::RevisionChanged
            );
        }
        let port = FakePort::new(vec![whole(&[0; 100])]);
        assert_eq!(fetch(&port, &store, &target, 100).unwrap().len(), 100);
    }

    #[test]
    fn a_download_limit_is_the_smaller_of_the_callers_and_the_files() {
        let store = listing();
        let target = dropbox("A/b.epub", "r1");
        let fifty = u64::try_from(MAX_PUBLICATION_BYTES).unwrap();
        for (max, expected) in [
            (0, SyncErrorCode::InvalidRequest),
            (99, SyncErrorCode::InvalidRequest),
            (fifty + 1, SyncErrorCode::InvalidRequest),
            (u64::MAX, SyncErrorCode::InvalidRequest),
        ] {
            let port = FakePort::new(vec![]);
            assert_eq!(code(fetch(&port, &store, &target, max)), expected, "{max}");
            assert_eq!(port.calls(), 0, "nothing is sent for {max}");
        }
        // A file over spec 5.2's limit, or an empty one, is never fetched.
        for name in [dropbox("huge.epub", "r6"), dropbox("empty.epub", "r5")] {
            let port = FakePort::new(vec![]);
            assert_eq!(
                code(fetch(&port, &store, &name, fifty)),
                SyncErrorCode::InvalidRequest
            );
            assert_eq!(port.calls(), 0);
        }
        // A larger allowance still bounds the read at the file's own size.
        let port = FakePort::new(vec![whole(&[0; 100])]);
        fetch(&port, &store, &target, fifty).unwrap();
        assert_eq!(port.only_call().limit, 100);
    }

    #[test]
    fn a_webdav_download_carries_no_range_and_the_etag() {
        let store = listing();
        let port = FakePort::new(vec![pinned_to(whole(&[0; 100]), ETAG)]);
        fetch(&port, &store, &webdav("a.epub", ETAG), 100).unwrap();
        let call = port.only_call();
        assert_eq!(call.request.url, "https://dav.example.test/books/a.epub");
        assert_eq!(
            call.request.headers,
            BTreeMap::from([("if-match".to_owned(), ETAG.to_owned())])
        );
    }

    #[test]
    fn the_ports_failures_pass_through_and_no_error_echoes_a_path_a_token_or_a_body() {
        let store = listing();
        let target = dropbox("A/b.epub", "r1");
        for passed in [
            SyncErrorCode::StaleSession,
            SyncErrorCode::Offline,
            SyncErrorCode::TimedOut,
            SyncErrorCode::ReauthorizationRequired,
        ] {
            let port = FakePort::new(vec![Err(SyncError::new(passed))]);
            assert_eq!(code(range(&port, &store, &target, 0, 10)), passed);
        }
        let hostile = [
            partial("bytes 0-9/100", SENTINEL.as_bytes()),
            partial("bytes 0-9/999", b"0123456789"),
            head(404),
            head(412),
            head(416),
            head(500),
        ];
        for reply in hostile {
            let port = FakePort::new(vec![reply]);
            let error = range(&port, &store, &target, 0, 10)
                .map(|_| ())
                .unwrap_err();
            let wire = serde_json::to_string(&error).unwrap();
            for secret in [SENTINEL, "A/b.epub", "r1", "Bearer", "Books"] {
                assert!(!wire.contains(secret), "{wire} leaks {secret}");
            }
        }
    }
}
