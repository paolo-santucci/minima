// SPDX-License-Identifier: MPL-2.0
//! The download of a book's minima copy from the sync folder (LIB-012): the two
//! Tauri commands of the one download slot, `download_remote_object` and
//! `cancel_remote_download`, and the read they run.
//!
//! The folder is minima's own storage (D18): native code names the object from the
//! book id, reads it by that name and never lists the folder. This layer
//! authenticates the caller, passes the session gates and takes the slot (see
//! [`crate::remote_transfer`]); the transport is the gated
//! [`crate::sync_http::SyncRequestState::object_read`]. No reader lease is taken: a
//! read changes nothing a reader sees, and the WebView installs the bytes under the
//! lease itself, after it has checked that their hash equals the book id.
//!
//! # Memory and the IPC cost of a download
//!
//! A download is bounded at 50 MiB, and it exists three times at its peak: the bytes
//! read from the provider, their base64 form (about 4/3 of that, 67 MiB) and the
//! serialized JSON reply the IPC layer builds from it (about the same again),
//! roughly 185 MiB at the limit. That is why one download holds the slot at a time.
//! The base64 text is also what the WebView must decode again. Replacing it by a raw
//! binary reply is an open point; the wire is unchanged here.

use crate::ipc_support::{require_trusted, storage};
use crate::remote_transfer::{CancelReply, Progress, RemoteTransfers, Transfer, TransferProgress};
use crate::sync_http::{ReadBody, ReadReply, SyncError, SyncErrorCode, SyncRequestState};
use crate::sync_provider::ProviderKind;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::future::Future;
use std::sync::Arc;
use std::time::Instant;
use tauri::async_runtime::spawn_blocking;
use tauri::ipc::{Channel, JavaScriptChannelId};
use tauri::Manager;

/// A downloaded object: its exact size, its SHA-256 (lower-case hex, computed natively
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

/// Whether a Dropbox `409` body says the path was not found:
/// `{"error":{".tag":"path","path":{".tag":"not_found"}}}`. Any other conflict is
/// not evidence that the object is missing.
pub(crate) fn dropbox_path_not_found(detail: &[u8]) -> bool {
    let Ok(Value::Object(reply)) = serde_json::from_slice::<Value>(detail) else {
        return false;
    };
    fn tag(value: Option<&Value>) -> Option<&str> {
        value.and_then(|v| v.get(".tag")).and_then(Value::as_str)
    }
    let error = reply.get("error");
    tag(error) == Some("path") && tag(error.and_then(|e| e.get("path"))) == Some("not_found")
}

/// Reads the minima copy of a book from the approved folder.
pub(crate) trait ObjectPort {
    /// The whole object of `book_id`, at most 50 MiB. The implementation builds the
    /// object's name; the caller has validated the id.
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

/// Download the minima copy of a book inside the held slot. The WebView verifies that
/// the hash equals the book id.
///
/// A 404, or a Dropbox `path/not_found` conflict, is `Missing`: minima neither lists
/// nor repairs (OD-4).
///
/// # Errors
///
/// `invalid-request` for an id that is not 64 lower-case hex digits, `cancelled`,
/// `reauthorization-required` for a Dropbox 403, `provider-request-failed` for a body
/// over 50 MiB or any other unexpected status, and the port's own.
pub(crate) async fn transfer_object<P: ObjectPort>(
    port: &P,
    kind: ProviderKind,
    book_id: &str,
    transfer: &Transfer,
    progress: Option<&Progress>,
) -> Result<ObjectDownload, SyncError> {
    let hex = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
    if book_id.len() != 64 || !book_id.bytes().all(hex) {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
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
                (404, _) => Ok(None),
                (409, _) if kind == ProviderKind::Dropbox && missing_path => Ok(None),
                (403, _) if kind == ProviderKind::Dropbox => {
                    Err(SyncError::new(SyncErrorCode::ReauthorizationRequired))
                }
                _ => Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)),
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

/// The production port: the approved provider, through the gated transport.
struct NativePort<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    /// Told the bytes as they arrive; `None` when nobody watches.
    progress: Option<Arc<Progress>>,
}

impl<R: tauri::Runtime> ObjectPort for NativePort<R> {
    async fn read_object(&self, book_id: &str) -> Result<ReadReply, SyncError> {
        let sink = self
            .progress
            .as_deref()
            .map(|progress| move |received, declared| progress.observe(received, declared));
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

/// Download the minima copy of a book from the approved folder, under the slot. Native
/// code names the object from `book_id`; the WebView verifies that the returned hash
/// equals the id. `{ status: "missing" }` means the folder holds no copy.
///
/// The request passes the gates of every provider request before the slot is taken, so
/// a stale session or an unapproved folder is refused without contending for it.
///
/// # Errors
///
/// See [`transfer_object`]; plus `caller-authorization-rejected`, the gate codes
/// (`stale-session`, `unapproved`, `destination-mismatch`, ...), and `contention` or
/// `invalid-request` from the slot.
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
    requests.ensure_approved(kind, session, &destination)?;
    let slot = transfers.admit(&transfer)?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tauri::async_runtime::block_on;

    const SENTINEL: &str = "tok-SECRET-body";

    fn book_id() -> String {
        "a".repeat(64)
    }

    fn reply(status: u16, body: ReadBody) -> Result<ReadReply, SyncError> {
        Ok(ReadReply { status, body })
    }

    fn whole(bytes: &[u8]) -> Result<ReadReply, SyncError> {
        reply(200, ReadBody::Read(bytes.to_vec()))
    }

    fn head(status: u16) -> Result<ReadReply, SyncError> {
        reply(status, ReadBody::Skipped)
    }

    fn conflict(body: &str) -> Result<ReadReply, SyncError> {
        reply(409, ReadBody::Detail(body.as_bytes().to_vec()))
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
    }

    impl ObjectPort for HookPort {
        async fn read_object(&self, _: &str) -> Result<ReadReply, SyncError> {
            (self.entered)();
            let reply = self.reply.lock().unwrap().take();
            match reply {
                Some(reply) => reply,
                None => std::future::pending().await,
            }
        }
    }

    fn open_transfer(transfers: &RemoteTransfers) -> Transfer {
        transfers.admit("open-0001").expect("the slot is free")
    }

    fn code<T: std::fmt::Debug>(result: Result<T, SyncError>) -> SyncErrorCode {
        result.unwrap_err().code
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
    fn downloaded_bytes_are_described_with_their_own_size_and_hash() {
        // SHA-256 of "abc" and of the empty input are published test vectors.
        assert_eq!(
            serde_json::to_value(describe(b"abc")).unwrap(),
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
        assert_eq!(
            code(object(Webdav, &book_id(), reply(200, ReadBody::OverLimit))),
            SyncErrorCode::ProviderRequestFailed
        );
        assert_eq!(
            code(object(Webdav, &book_id(), head(200))),
            SyncErrorCode::ProviderRequestFailed
        );
        for (kind, reply, expected) in [
            (Webdav, head(500), SyncErrorCode::ProviderRequestFailed),
            (Webdav, head(403), SyncErrorCode::ProviderRequestFailed),
            (Webdav, head(412), SyncErrorCode::ProviderRequestFailed),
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
    fn a_failure_of_the_port_passes_through_and_echoes_no_body() {
        let failed = object(
            ProviderKind::Webdav,
            &book_id(),
            Err(SyncError::new(SyncErrorCode::Offline)),
        );
        assert_eq!(code(failed), SyncErrorCode::Offline);
        let hostile = object(
            ProviderKind::Webdav,
            &book_id(),
            reply(500, ReadBody::Detail(SENTINEL.as_bytes().to_vec())),
        )
        .unwrap_err();
        let wire = serde_json::to_string(&hostile).unwrap();
        for secret in [SENTINEL, "Bearer"] {
            assert!(!wire.contains(secret), "{wire} leaks {secret}");
        }
    }

    #[test]
    fn a_cancelled_object_transfer_returns_nothing_and_frees_the_slot() {
        let transfers = Arc::new(RemoteTransfers::default());
        let cancel = Arc::clone(&transfers);
        let port = HookPort::silent(move || {
            let reply = serde_json::to_value(cancel.cancel("open-0001").unwrap()).unwrap();
            assert_eq!(reply["status"], "cancelling");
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
        drop(transfer);
        drop(open_transfer(&transfers));
    }

    #[test]
    fn a_whole_download_reports_its_size_when_it_is_done() {
        type Sent = Vec<(u64, Option<u64>)>;
        let sent: Arc<Mutex<Sent>> = Arc::default();
        let log = Arc::clone(&sent);
        let progress = Progress::new(
            move |p| log.lock().unwrap().push((p.received, p.total)),
            Instant::now,
        );
        let transfers = RemoteTransfers::default();
        let transfer = open_transfer(&transfers);
        let port = HookPort::answering(whole(b"abc"));
        block_on(transfer_object(
            &port,
            ProviderKind::Webdav,
            &book_id(),
            &transfer,
            Some(&progress),
        ))
        .unwrap();
        assert_eq!(sent.lock().unwrap().last(), Some(&(3, Some(3))));
    }
}
