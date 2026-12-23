// SPDX-License-Identifier: MPL-2.0
//! Cover objects in the sync folder (LIB-016): the two Tauri commands
//! `upload_cover_object` and `download_cover_object`, and the protocol they run.
//!
//! The folder is minima's own storage (D18): native code names the object from the
//! book id (`minima-cover-v1-<id>`), writes it create-only and reads it by that name,
//! and never lists the folder. No cover bytes cross IPC: the thumbnail is read from and
//! written to the local store here, so the WebView only says which book and hears what
//! became of it. A cover is at most 256 KiB, so neither command takes the download
//! slot of [`crate::object_download`]; the sync run calls them one at a time.
//!
//! Both commands pass the gates of every provider request (trusted window, then
//! [`crate::sync_http::SyncRequestState::ensure_approved`]: session generation, row
//! state, destination match and the stored consent) before the store or the network
//! is touched, and the transport gates each request again before it loads a credential.
//!
//! The store is never locked across an await: each step reads or writes in a short
//! scope, so a slow provider cannot hold up the catalog.

use crate::cover_object_store::{
    CoverObjectStore, CoverState, DownloadGate, ManagedCoverObjects, Stored,
};
use crate::cover_thumbnails::sniff_mime;
use crate::ipc_support::{require_trusted, storage};
use crate::object_download::dropbox_path_not_found;
use crate::sync_http::{
    CoverWriteReply, ReadBody, ReadReply, SyncError, SyncErrorCode, SyncRequestState,
};
use crate::sync_provider::ProviderKind;
use serde::Serialize;
use serde_json::Value;
use std::future::Future;
use tauri::Manager;

/// The answer to an upload of a cover.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub(crate) enum CoverUpload {
    /// The object was created by this call.
    Uploaded,
    /// The scope already holds the object: recorded earlier, or the create conflicted.
    Present,
    /// This device holds no thumbnail for the book, so there is nothing to upload.
    NoThumbnail,
}

/// The answer to a download of a cover.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub(crate) enum CoverDownload {
    /// The thumbnail was read, checked and inserted.
    Stored,
    /// This device already has a thumbnail for the book, so nothing was kept.
    Held,
    /// The book was removed, or is neither visible in the catalog nor live in the journal.
    NotProjected,
    /// The folder was found without the object less than a day ago.
    NotDue,
    /// The folder holds no cover object for the book.
    Missing,
    /// The object is not an image of a kind a thumbnail may be, or is too large.
    Invalid,
}

/// The provider side of the two commands: one create-only write and one bounded read
/// of the cover object of a book, in the approved folder.
pub(crate) trait CoverPort {
    /// Create the object of `book_id` holding `bytes`, of content type `mime`.
    fn write_object(
        &self,
        book_id: &str,
        mime: &str,
        bytes: &[u8],
    ) -> impl Future<Output = Result<CoverWriteReply, SyncError>> + Send;

    /// Read the object of `book_id`, at most 256 KiB.
    fn read_object(
        &self,
        book_id: &str,
    ) -> impl Future<Output = Result<ReadReply, SyncError>> + Send;
}

fn invalid_book_id(book_id: &str) -> Result<(), SyncError> {
    let hex = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
    if book_id.len() == 64 && book_id.bytes().all(hex) {
        Ok(())
    } else {
        Err(SyncError::new(SyncErrorCode::InvalidRequest))
    }
}

fn locked(
    store: &ManagedCoverObjects,
) -> Result<std::sync::MutexGuard<'_, CoverObjectStore>, SyncError> {
    store.lock().map_err(storage)
}

/// Whether a Dropbox `409` body says the create conflicted with an existing path.
///
/// The documented upload error is `{"error":{".tag":"path","path":{"reason":
/// {".tag":"conflict",...}}}}` with `error_summary` `path/conflict/...`; the journal
/// adapter reads the shorter `error.path[".tag"] == "conflict"`. All three are one
/// answer, and any other 409 is not evidence that the object exists.
fn dropbox_create_conflict(detail: &[u8]) -> bool {
    let Ok(Value::Object(reply)) = serde_json::from_slice::<Value>(detail) else {
        return false;
    };
    fn tag(value: Option<&Value>) -> Option<&str> {
        value.and_then(|v| v.get(".tag")).and_then(Value::as_str)
    }
    let error = reply.get("error");
    let path = error.and_then(|e| e.get("path"));
    tag(error) == Some("path")
        && (tag(path) == Some("conflict")
            || tag(path.and_then(|p| p.get("reason"))) == Some("conflict")
            || tag(error.and_then(|e| e.get("reason"))) == Some("conflict"))
        || reply
            .get("error_summary")
            .and_then(Value::as_str)
            .is_some_and(|summary| summary.starts_with("path/conflict"))
}

/// Create the cover object of a book from the thumbnail this device holds.
///
/// The order is the contract's: a malformed id, an object already known to be there
/// (no network), no thumbnail (no network), then the create-only write. Success or an
/// existing object (WebDAV 412, Dropbox 409 `path/conflict`) is recorded `present`;
/// any other failure records nothing, so the next run tries again.
///
/// # Errors
///
/// `invalid-request` for an id that is not 64 lower-case hex digits,
/// `reauthorization-required` for a 401 or 403, `provider-request-failed` for any
/// other status (including a WebDAV 409, a missing parent folder), `storage-error`,
/// and the transport's own (`offline`, `timed-out`, `stale-session`, ...).
pub(crate) async fn upload_cover<P: CoverPort>(
    port: &P,
    store: &ManagedCoverObjects,
    kind: ProviderKind,
    scope: &str,
    book_id: &str,
) -> Result<CoverUpload, SyncError> {
    invalid_book_id(book_id)?;
    let thumbnail = {
        let store = locked(store)?;
        if store.state(kind, scope, book_id).map_err(storage)? == Some(CoverState::Present) {
            return Ok(CoverUpload::Present);
        }
        store.thumbnail(book_id).map_err(storage)?
    };
    let Some((mime, bytes)) = thumbnail else {
        return Ok(CoverUpload::NoThumbnail);
    };
    let reply = port.write_object(book_id, &mime, &bytes).await?;
    let created = match (kind, reply.status) {
        (ProviderKind::Webdav, 200 | 201 | 204) | (ProviderKind::Dropbox, 200) => true,
        (ProviderKind::Webdav, 412) => false,
        (ProviderKind::Dropbox, 409) if dropbox_create_conflict(&reply.detail) => false,
        _ => return Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)),
    };
    {
        let store = locked(store)?;
        let now = store.now().map_err(storage)?;
        store
            .record(kind, scope, book_id, CoverState::Present, &now)
            .map_err(storage)?;
    }
    Ok(if created {
        CoverUpload::Uploaded
    } else {
        CoverUpload::Present
    })
}

/// Read the cover object of a book into the local thumbnail, if the device has none.
///
/// The order is the contract's: a malformed id, then the three answers that need no
/// network (a thumbnail held, a book removed or listed by neither the catalog nor
/// the live journal, a `missing` answer under a day old), then the bounded read. A 404 (or a Dropbox `path/not_found`) is
/// recorded `missing`. A body that is not an image of a thumbnail's kind, or is over
/// 256 KiB, is `invalid`: nothing is stored or recorded. A valid one is inserted only
/// if absent, never replacing a thumbnail the device made.
///
/// # Errors
///
/// As [`upload_cover`], for the read: a 403 is `reauthorization-required` for
/// Dropbox only, and any status other than 200 or the missing answers is
/// `provider-request-failed`.
pub(crate) async fn download_cover<P: CoverPort>(
    port: &P,
    store: &ManagedCoverObjects,
    kind: ProviderKind,
    scope: &str,
    book_id: &str,
) -> Result<CoverDownload, SyncError> {
    invalid_book_id(book_id)?;
    {
        let store = locked(store)?;
        let now = store.now().map_err(storage)?;
        match store
            .download_gate(kind, scope, book_id, &now)
            .map_err(storage)?
        {
            DownloadGate::Held => return Ok(CoverDownload::Held),
            DownloadGate::NotProjected => return Ok(CoverDownload::NotProjected),
            DownloadGate::NotDue => return Ok(CoverDownload::NotDue),
            DownloadGate::Proceed => {}
        }
    }
    let reply = port.read_object(book_id).await?;
    let missing_path = matches!(
        &reply.body,
        ReadBody::Detail(detail) if dropbox_path_not_found(detail)
    );
    let bytes = match (reply.status, reply.body) {
        (200, ReadBody::Read(bytes)) => bytes,
        (200, ReadBody::OverLimit) => return record_invalid(store, kind, scope, book_id),
        (404, _) => return record_missing(store, kind, scope, book_id),
        (409, _) if kind == ProviderKind::Dropbox && missing_path => {
            return record_missing(store, kind, scope, book_id)
        }
        (403, _) if kind == ProviderKind::Dropbox => {
            return Err(SyncError::new(SyncErrorCode::ReauthorizationRequired))
        }
        _ => return Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)),
    };
    let Some(mime) = sniff_mime(&bytes) else {
        return record_invalid(store, kind, scope, book_id);
    };
    let mut store = locked(store)?;
    let now = store.now().map_err(storage)?;
    let stored = store
        .store_downloaded(kind, scope, book_id, mime, &bytes, &now)
        .map_err(storage)?;
    Ok(match stored {
        Stored::Inserted => CoverDownload::Stored,
        Stored::Held => CoverDownload::Held,
        Stored::NotProjected => CoverDownload::NotProjected,
    })
}

/// An object that is not a usable image is recorded like a missing one, so it is not
/// fetched again on every run: `not-due` for a day. The state column has no third
/// value, and the reply stays `invalid`.
fn record_invalid(
    store: &ManagedCoverObjects,
    kind: ProviderKind,
    scope: &str,
    book_id: &str,
) -> Result<CoverDownload, SyncError> {
    record_missing(store, kind, scope, book_id)?;
    Ok(CoverDownload::Invalid)
}

fn record_missing(
    store: &ManagedCoverObjects,
    kind: ProviderKind,
    scope: &str,
    book_id: &str,
) -> Result<CoverDownload, SyncError> {
    let store = locked(store)?;
    let now = store.now().map_err(storage)?;
    store
        .record(kind, scope, book_id, CoverState::Missing, &now)
        .map_err(storage)?;
    Ok(CoverDownload::Missing)
}

/// The production port: the approved provider, through the gated transport.
struct NativePort<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
}

impl<R: tauri::Runtime> CoverPort for NativePort<R> {
    async fn write_object(
        &self,
        book_id: &str,
        mime: &str,
        bytes: &[u8],
    ) -> Result<CoverWriteReply, SyncError> {
        self.app
            .state::<SyncRequestState>()
            .cover_write(
                self.kind,
                self.session,
                &self.destination,
                book_id,
                mime,
                bytes,
            )
            .await
    }

    async fn read_object(&self, book_id: &str) -> Result<ReadReply, SyncError> {
        self.app
            .state::<SyncRequestState>()
            .cover_read(self.kind, self.session, &self.destination, book_id)
            .await
    }
}

/// Upload the cover of a book from this device's thumbnail to the approved folder.
/// `{ status: "uploaded" | "present" | "no-thumbnail" }`; see [`upload_cover`].
///
/// # Errors
///
/// See [`upload_cover`]; plus `caller-authorization-rejected` and the gate codes
/// (`stale-session`, `unapproved`, `destination-mismatch`, ...), which answer before
/// the store or the provider is touched.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the wire shape is flat named arguments
pub(crate) async fn upload_cover_object<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    book_id: String,
    requests: tauri::State<'_, SyncRequestState>,
    store: tauri::State<'_, ManagedCoverObjects>,
) -> Result<CoverUpload, SyncError> {
    require_trusted(&webview)?;
    requests.ensure_approved(kind, session, &destination)?;
    let scope = destination.clone();
    let port = NativePort {
        app,
        kind,
        session,
        destination,
    };
    upload_cover(&port, store.inner(), kind, &scope, &book_id).await
}

/// Download the cover of a book from the approved folder into this device's
/// thumbnail store. `{ status: "stored" | "held" | "not-projected" | "not-due" |
/// "missing" | "invalid" }`; see [`download_cover`].
///
/// # Errors
///
/// See [`download_cover`]; plus `caller-authorization-rejected` and the gate codes,
/// which answer before the store or the provider is touched.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the wire shape is flat named arguments
pub(crate) async fn download_cover_object<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    book_id: String,
    requests: tauri::State<'_, SyncRequestState>,
    store: tauri::State<'_, ManagedCoverObjects>,
) -> Result<CoverDownload, SyncError> {
    require_trusted(&webview)?;
    requests.ensure_approved(kind, session, &destination)?;
    let scope = destination.clone();
    let port = NativePort {
        app,
        kind,
        session,
        destination,
    };
    download_cover(&port, store.inner(), kind, &scope, &book_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{params, Connection};
    use std::sync::Mutex;
    use tauri::async_runtime::block_on;
    use ProviderKind::{Dropbox, Webdav};

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const GONE: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const SCOPE: &str = "https://dav.example.test/books";
    const JPEG: [u8; 6] = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2];
    const CONFLICT: &str = r#"{"error_summary":"path/conflict/file/..","error":{".tag":"path","path":{"reason":{".tag":"conflict","conflict":{".tag":"file"}},"upload_session_id":"x"}}}"#;
    const NOT_FOUND: &str = r#"{"error":{".tag":"path","path":{".tag":"not_found"}}}"#;

    type Calls = Mutex<Vec<String>>;

    /// A port that answers from a script and records what it was asked.
    struct Scripted {
        write: Mutex<Option<Result<CoverWriteReply, SyncError>>>,
        read: Mutex<Option<Result<ReadReply, SyncError>>>,
        calls: Calls,
    }

    impl Scripted {
        fn silent() -> Self {
            Self {
                write: Mutex::new(None),
                read: Mutex::new(None),
                calls: Mutex::new(Vec::new()),
            }
        }

        fn writing(status: u16, detail: &str) -> Self {
            let port = Self::silent();
            *port.write.lock().unwrap() = Some(Ok(CoverWriteReply {
                status,
                detail: detail.as_bytes().to_vec(),
            }));
            port
        }

        fn reading(status: u16, body: ReadBody) -> Self {
            let port = Self::silent();
            *port.read.lock().unwrap() = Some(Ok(ReadReply { status, body }));
            port
        }

        fn failing(error: SyncErrorCode) -> Self {
            let port = Self::silent();
            *port.write.lock().unwrap() = Some(Err(SyncError::new(error)));
            *port.read.lock().unwrap() = Some(Err(SyncError::new(error)));
            port
        }

        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl CoverPort for Scripted {
        async fn write_object(
            &self,
            book_id: &str,
            mime: &str,
            bytes: &[u8],
        ) -> Result<CoverWriteReply, SyncError> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("write {book_id} {mime} {}", bytes.len()));
            self.write
                .lock()
                .unwrap()
                .take()
                .expect("no write was expected")
        }

        async fn read_object(&self, book_id: &str) -> Result<ReadReply, SyncError> {
            self.calls.lock().unwrap().push(format!("read {book_id}"));
            self.read
                .lock()
                .unwrap()
                .take()
                .expect("no read was expected")
        }
    }

    fn open() -> ManagedCoverObjects {
        let mut connection = Connection::open_in_memory().unwrap();
        crate::content_store::migrate(&mut connection).unwrap();
        crate::catalog_schema::migrate(&mut connection).unwrap();
        for (id, removed) in [(ID, 0), (GONE, 1)] {
            connection
                .execute(
                    "INSERT INTO books (id, title, author, filename, removed)
                     VALUES (?1,'T','A','f.epub',?2)",
                    params![id, removed],
                )
                .unwrap();
        }
        Mutex::new(CoverObjectStore::initialize(connection).unwrap())
    }

    fn with_thumbnail(store: &ManagedCoverObjects, id: &str, mime: &str, bytes: &[u8]) {
        store
            .lock()
            .unwrap()
            .connection()
            .execute(
                "INSERT INTO cover_thumbnails (book_id, mime, bytes) VALUES (?1, ?2, ?3)",
                params![id, mime, bytes],
            )
            .unwrap();
    }

    fn state(store: &ManagedCoverObjects, kind: ProviderKind) -> Option<CoverState> {
        store.lock().unwrap().state(kind, SCOPE, ID).unwrap()
    }

    fn set_live_journal_book(store: &ManagedCoverObjects, book_id: &str) {
        let document = serde_json::json!({
            "version": 1,
            "journal": {"version": 1, "operations": [{
                "id": "00000000-0000-4000-8000-000000000001",
                "kind": "book",
                "bookId": book_id,
                "parents": [],
                "value": {"title": "Cloud", "author": "A", "filename": "cloud.epub"},
            }]},
            "observed": {},
        });
        store
            .lock()
            .unwrap()
            .connection()
            .execute(
                "UPDATE sync_document SET document = ?1 WHERE singleton = 1",
                [document.to_string()],
            )
            .unwrap();
    }

    fn up(
        port: &Scripted,
        store: &ManagedCoverObjects,
        kind: ProviderKind,
        id: &str,
    ) -> Result<CoverUpload, SyncError> {
        block_on(upload_cover(port, store, kind, SCOPE, id))
    }

    fn down(
        port: &Scripted,
        store: &ManagedCoverObjects,
        kind: ProviderKind,
        id: &str,
    ) -> Result<CoverDownload, SyncError> {
        block_on(download_cover(port, store, kind, SCOPE, id))
    }

    fn code<T: std::fmt::Debug>(result: Result<T, SyncError>) -> SyncErrorCode {
        result.unwrap_err().code
    }

    fn wire<T: Serialize>(reply: T) -> Value {
        serde_json::to_value(reply).unwrap()
    }

    #[test]
    fn replies_have_the_wire_shape_the_frontend_reads() {
        assert_eq!(
            wire(CoverUpload::Uploaded),
            serde_json::json!({"status":"uploaded"})
        );
        assert_eq!(
            wire(CoverUpload::Present),
            serde_json::json!({"status":"present"})
        );
        assert_eq!(
            wire(CoverUpload::NoThumbnail),
            serde_json::json!({"status":"no-thumbnail"})
        );
        for (reply, status) in [
            (CoverDownload::Stored, "stored"),
            (CoverDownload::Held, "held"),
            (CoverDownload::NotProjected, "not-projected"),
            (CoverDownload::NotDue, "not-due"),
            (CoverDownload::Missing, "missing"),
            (CoverDownload::Invalid, "invalid"),
        ] {
            assert_eq!(wire(reply), serde_json::json!({ "status": status }));
        }
    }

    #[test]
    fn a_malformed_book_id_is_refused_before_the_store_or_the_network() {
        let store = open();
        for id in ["", "ABC", &"A".repeat(64), &"a".repeat(63), "../x"] {
            let port = Scripted::silent();
            assert_eq!(
                code(up(&port, &store, Webdav, id)),
                SyncErrorCode::InvalidRequest
            );
            assert_eq!(
                code(down(&port, &store, Webdav, id)),
                SyncErrorCode::InvalidRequest
            );
            assert!(port.calls().is_empty(), "{id}");
        }
    }

    #[test]
    fn an_upload_of_a_known_present_cover_does_not_touch_the_network() {
        let store = open();
        with_thumbnail(&store, ID, "image/jpeg", &JPEG);
        store
            .lock()
            .unwrap()
            .record(
                Webdav,
                SCOPE,
                ID,
                CoverState::Present,
                "2026-12-22T10:00:00.000Z",
            )
            .unwrap();
        let port = Scripted::silent();
        assert_eq!(up(&port, &store, Webdav, ID).unwrap(), CoverUpload::Present);
        assert!(port.calls().is_empty());
    }

    #[test]
    fn an_upload_without_a_thumbnail_says_so_and_records_nothing() {
        let store = open();
        let port = Scripted::silent();
        assert_eq!(
            up(&port, &store, Webdav, ID).unwrap(),
            CoverUpload::NoThumbnail
        );
        assert!(port.calls().is_empty());
        assert_eq!(state(&store, Webdav), None);
    }

    #[test]
    fn a_created_cover_is_recorded_present_and_sent_with_its_own_type_and_size() {
        for (kind, status) in [(Webdav, 201), (Webdav, 204), (Webdav, 200), (Dropbox, 200)] {
            let store = open();
            with_thumbnail(&store, ID, "image/jpeg", &JPEG);
            let port = Scripted::writing(status, "");
            assert_eq!(up(&port, &store, kind, ID).unwrap(), CoverUpload::Uploaded);
            assert_eq!(port.calls(), [format!("write {ID} image/jpeg 6")]);
            assert_eq!(
                state(&store, kind),
                Some(CoverState::Present),
                "{kind:?} {status}"
            );
            // The next call finds it recorded and does not write again.
            let silent = Scripted::silent();
            assert_eq!(up(&silent, &store, kind, ID).unwrap(), CoverUpload::Present);
        }
    }

    #[test]
    fn a_create_conflict_means_the_object_is_there_and_is_recorded_present() {
        for (kind, status, detail) in [
            (Webdav, 412, ""),
            (Dropbox, 409, CONFLICT),
            (
                Dropbox,
                409,
                r#"{"error":{".tag":"path","path":{".tag":"conflict"}}}"#,
            ),
            (
                Dropbox,
                409,
                r#"{"error_summary":"path/conflict/folder/."}"#,
            ),
        ] {
            let store = open();
            with_thumbnail(&store, ID, "image/png", &JPEG);
            let port = Scripted::writing(status, detail);
            assert_eq!(up(&port, &store, kind, ID).unwrap(), CoverUpload::Present);
            assert_eq!(state(&store, kind), Some(CoverState::Present), "{kind:?}");
        }
    }

    #[test]
    fn the_conflict_status_of_one_provider_is_a_failure_for_the_other() {
        for (kind, status, detail) in [
            // WebDAV 409 is a missing parent collection, not an existing object.
            (Webdav, 409, CONFLICT),
            (Webdav, 500, ""),
            (Webdav, 404, ""),
            (Dropbox, 412, ""),
            // A Dropbox 409 that is not a path conflict proves nothing.
            (Dropbox, 409, NOT_FOUND),
            (Dropbox, 409, "not json"),
            (Dropbox, 409, ""),
            (Dropbox, 429, ""),
            (Dropbox, 201, ""),
        ] {
            let store = open();
            with_thumbnail(&store, ID, "image/jpeg", &JPEG);
            let port = Scripted::writing(status, detail);
            assert_eq!(
                code(up(&port, &store, kind, ID)),
                SyncErrorCode::ProviderRequestFailed,
                "{kind:?} {status}"
            );
            assert_eq!(state(&store, kind), None, "nothing is recorded");
        }
    }

    #[test]
    fn an_upload_that_fails_in_transport_reports_its_code_and_records_nothing() {
        for error in [
            SyncErrorCode::Offline,
            SyncErrorCode::ReauthorizationRequired,
            SyncErrorCode::StaleSession,
            SyncErrorCode::TimedOut,
        ] {
            let store = open();
            with_thumbnail(&store, ID, "image/jpeg", &JPEG);
            let port = Scripted::failing(error);
            assert_eq!(code(up(&port, &store, Webdav, ID)), error);
            assert_eq!(state(&store, Webdav), None);
        }
    }

    #[test]
    fn a_download_with_a_thumbnail_held_does_not_touch_the_network() {
        let store = open();
        with_thumbnail(&store, ID, "image/jpeg", &JPEG);
        let port = Scripted::silent();
        assert_eq!(
            down(&port, &store, Webdav, ID).unwrap(),
            CoverDownload::Held
        );
        assert!(port.calls().is_empty());
    }

    #[test]
    fn a_download_for_a_book_the_catalog_does_not_list_does_not_touch_the_network() {
        let store = open();
        for id in [GONE.to_owned(), "c".repeat(64)] {
            let port = Scripted::silent();
            assert_eq!(
                down(&port, &store, Webdav, &id).unwrap(),
                CoverDownload::NotProjected
            );
            assert!(port.calls().is_empty());
        }
    }

    #[test]
    fn a_download_for_a_live_journal_book_without_a_catalog_row_stores_its_cover() {
        let store = open();
        let cloud = "c".repeat(64);
        set_live_journal_book(&store, &cloud);
        let port = Scripted::reading(200, ReadBody::Read(JPEG.to_vec()));
        assert_eq!(
            down(&port, &store, Webdav, &cloud).unwrap(),
            CoverDownload::Stored
        );
        assert_eq!(port.calls(), [format!("read {cloud}")]);
        assert_eq!(
            store.lock().unwrap().thumbnail(&cloud).unwrap(),
            Some(("image/jpeg".to_owned(), JPEG.to_vec()))
        );
        let silent = Scripted::silent();
        assert_eq!(
            down(&silent, &store, Webdav, &cloud).unwrap(),
            CoverDownload::Held
        );
        assert!(silent.calls().is_empty());
    }

    #[test]
    fn a_missing_cloud_cover_is_recorded_and_not_due_for_a_day() {
        let store = open();
        let cloud = "c".repeat(64);
        set_live_journal_book(&store, &cloud);
        let port = Scripted::reading(404, ReadBody::Skipped);
        assert_eq!(
            down(&port, &store, Webdav, &cloud).unwrap(),
            CoverDownload::Missing
        );
        assert_eq!(
            store.lock().unwrap().state(Webdav, SCOPE, &cloud).unwrap(),
            Some(CoverState::Missing)
        );
        let silent = Scripted::silent();
        assert_eq!(
            down(&silent, &store, Webdav, &cloud).unwrap(),
            CoverDownload::NotDue
        );
        assert!(silent.calls().is_empty());
    }

    #[test]
    fn a_missing_cover_is_recorded_and_not_asked_again_for_a_day() {
        for (kind, status, body) in [
            (Webdav, 404, ReadBody::Skipped),
            (Dropbox, 404, ReadBody::Skipped),
            (
                Dropbox,
                409,
                ReadBody::Detail(NOT_FOUND.as_bytes().to_vec()),
            ),
        ] {
            let store = open();
            let port = Scripted::reading(status, body);
            assert_eq!(
                down(&port, &store, kind, ID).unwrap(),
                CoverDownload::Missing
            );
            assert_eq!(port.calls(), [format!("read {ID}")]);
            assert_eq!(state(&store, kind), Some(CoverState::Missing));
            // Recorded now, so a second call within the day is not due.
            let silent = Scripted::silent();
            assert_eq!(
                down(&silent, &store, kind, ID).unwrap(),
                CoverDownload::NotDue
            );
            assert!(silent.calls().is_empty());
        }
    }

    #[test]
    fn a_missing_answer_just_over_a_day_old_is_asked_again_and_just_under_is_not() {
        let age = |store: &ManagedCoverObjects, modifiers: &str| -> String {
            store
                .lock()
                .unwrap()
                .connection()
                .query_row(
                    &format!("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now',{modifiers})"),
                    [],
                    |row| row.get(0),
                )
                .unwrap()
        };
        let record = |store: &ManagedCoverObjects, at: &str| {
            store
                .lock()
                .unwrap()
                .record(Webdav, SCOPE, ID, CoverState::Missing, at)
                .unwrap();
        };
        // Just under a day old: not due, and the provider is not asked.
        let store = open();
        record(&store, &age(&store, "'-23 hours','-59 minutes'"));
        let silent = Scripted::silent();
        assert_eq!(
            down(&silent, &store, Webdav, ID).unwrap(),
            CoverDownload::NotDue
        );
        assert!(silent.calls().is_empty());
        // Just over a day old: asked again.
        let store = open();
        record(&store, &age(&store, "'-1 day','-1 minute'"));
        let port = Scripted::reading(200, ReadBody::Read(JPEG.to_vec()));
        assert_eq!(
            down(&port, &store, Webdav, ID).unwrap(),
            CoverDownload::Stored
        );
        assert_eq!(state(&store, Webdav), Some(CoverState::Present));
    }

    #[test]
    fn a_valid_image_is_stored_and_the_object_recorded_present() {
        let store = open();
        let port = Scripted::reading(200, ReadBody::Read(JPEG.to_vec()));
        assert_eq!(
            down(&port, &store, Webdav, ID).unwrap(),
            CoverDownload::Stored
        );
        assert_eq!(
            store.lock().unwrap().thumbnail(ID).unwrap(),
            Some(("image/jpeg".to_owned(), JPEG.to_vec()))
        );
        assert_eq!(state(&store, Webdav), Some(CoverState::Present));
    }

    #[test]
    fn bytes_that_are_not_a_thumbnail_are_invalid_and_recorded_missing_so_they_are_not_due() {
        for body in [
            ReadBody::Read(b"<html>not an image</html>".to_vec()),
            ReadBody::Read(Vec::new()),
            ReadBody::Read(b"GIF89a".to_vec()),
            // The transport stopped at 256 KiB.
            ReadBody::OverLimit,
        ] {
            let store = open();
            let port = Scripted::reading(200, body);
            assert_eq!(
                down(&port, &store, Webdav, ID).unwrap(),
                CoverDownload::Invalid
            );
            assert_eq!(store.lock().unwrap().thumbnail(ID).unwrap(), None);
            assert_eq!(state(&store, Webdav), Some(CoverState::Missing));
            // Not fetched again on the next run, for a day.
            let silent = Scripted::silent();
            assert_eq!(
                down(&silent, &store, Webdav, ID).unwrap(),
                CoverDownload::NotDue
            );
            assert!(silent.calls().is_empty());
        }
    }

    #[test]
    fn a_download_never_replaces_a_thumbnail_that_appeared_while_it_ran() {
        let store = open();
        // The device made its own thumbnail after the gate and before the insert.
        struct Racing<'a>(&'a ManagedCoverObjects);
        impl CoverPort for Racing<'_> {
            async fn write_object(
                &self,
                _: &str,
                _: &str,
                _: &[u8],
            ) -> Result<CoverWriteReply, SyncError> {
                unreachable!("a download never writes")
            }
            async fn read_object(&self, book_id: &str) -> Result<ReadReply, SyncError> {
                with_thumbnail(
                    self.0,
                    book_id,
                    "image/png",
                    &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
                );
                Ok(ReadReply {
                    status: 200,
                    body: ReadBody::Read(JPEG.to_vec()),
                })
            }
        }
        let reply = block_on(download_cover(&Racing(&store), &store, Webdav, SCOPE, ID)).unwrap();
        assert_eq!(reply, CoverDownload::Held);
        assert_eq!(
            store.lock().unwrap().thumbnail(ID).unwrap().unwrap().0,
            "image/png"
        );
    }

    #[test]
    fn the_other_statuses_of_a_read_are_failures_with_their_codes() {
        for (kind, status, body, expected) in [
            (
                Webdav,
                500,
                ReadBody::Skipped,
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                Webdav,
                403,
                ReadBody::Skipped,
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                Dropbox,
                403,
                ReadBody::Skipped,
                SyncErrorCode::ReauthorizationRequired,
            ),
            (
                Webdav,
                409,
                ReadBody::Detail(NOT_FOUND.as_bytes().to_vec()),
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                Dropbox,
                409,
                ReadBody::Detail(b"{}".to_vec()),
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                Webdav,
                200,
                ReadBody::Skipped,
                SyncErrorCode::ProviderRequestFailed,
            ),
        ] {
            let store = open();
            let port = Scripted::reading(status, body);
            assert_eq!(
                code(down(&port, &store, kind, ID)),
                expected,
                "{kind:?} {status}"
            );
            assert_eq!(state(&store, kind), None);
        }
        let store = open();
        let port = Scripted::failing(SyncErrorCode::Offline);
        assert_eq!(
            code(down(&port, &store, Webdav, ID)),
            SyncErrorCode::Offline
        );
    }
}
