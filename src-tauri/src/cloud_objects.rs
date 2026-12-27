// SPDX-License-Identifier: MPL-2.0
//! Permanent deletion of a book's objects in the sync folder (LIB-018): the command
//! `delete_cloud_book` and the protocol it runs.
//!
//! This is the one place where minima deletes something it shares with other devices.
//! It is reached only from a cleanup the user confirmed; `Remove from library` never
//! comes here (OD-3). Native code names both objects from the book id, the cover
//! `minima-cover-v1-<id>` and the EPUB `minima-book-v1-<id>.epub`, and never lists the
//! folder (D18). An object that is already gone is not a failure, so an interrupted
//! cleanup can be repeated.
//!
//! What this device recorded about the objects goes with them: the cover row, and the
//! recoverability evidence that would let the only local copy be evicted.

use crate::cover_object_store::ManagedCoverObjects;
use crate::ipc_support::{require_trusted, storage};
use crate::materialization_store::is_fingerprint;
use crate::sync_http::{ObjectClass, ObjectReply, SyncError, SyncErrorCode, SyncRequestState};
use crate::sync_provider::ProviderKind;
use serde::Serialize;
use serde_json::Value;
use std::future::Future;
use tauri::Manager;

/// What became of the EPUB object of the book.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub(crate) enum CloudDeletion {
    Deleted,
    /// The folder did not hold it.
    Missing,
}

/// The provider side: delete one object of a book in the approved folder.
pub(crate) trait DeletePort {
    fn delete_object(
        &self,
        class: ObjectClass,
        book_id: &str,
    ) -> impl Future<Output = Result<ObjectReply, SyncError>> + Send;
}

/// Whether a Dropbox `409` body says there was nothing at the path. `delete_v2` names it
/// `path_lookup`, unlike the content endpoints, which say `path`.
fn dropbox_nothing_to_delete(detail: &[u8]) -> bool {
    let Ok(reply) = serde_json::from_slice::<Value>(detail) else {
        return false;
    };
    let error = &reply["error"];
    error[".tag"] == "path_lookup" && error["path_lookup"][".tag"] == "not_found"
}

fn outcome(kind: ProviderKind, reply: &ObjectReply) -> Result<CloudDeletion, SyncError> {
    match (kind, reply.status) {
        (ProviderKind::Webdav, 200 | 204) | (ProviderKind::Dropbox, 200) => {
            Ok(CloudDeletion::Deleted)
        }
        (ProviderKind::Webdav, 404 | 410) => Ok(CloudDeletion::Missing),
        (ProviderKind::Dropbox, 409) if dropbox_nothing_to_delete(&reply.detail) => {
            Ok(CloudDeletion::Missing)
        }
        _ => Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)),
    }
}

/// Delete the cover, then the EPUB, then forget what this device recorded about them.
/// The EPUB goes last, so its answer means that nothing of the book is left.
///
/// # Errors
///
/// `invalid-request` for a malformed id, `provider-request-failed` for any other status
/// (a WebDAV 202 only promises the deletion), `storage-error` and the transport's own.
pub(crate) async fn delete_book<P: DeletePort>(
    port: &P,
    store: &ManagedCoverObjects,
    kind: ProviderKind,
    scope: &str,
    book_id: &str,
) -> Result<CloudDeletion, SyncError> {
    if !is_fingerprint(book_id) {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    let cover = port.delete_object(ObjectClass::Cover, book_id).await?;
    outcome(kind, &cover)?;
    let book = port.delete_object(ObjectClass::Book, book_id).await?;
    let deletion = outcome(kind, &book)?;
    store
        .lock()
        .map_err(storage)?
        .forget_book(kind, scope, book_id)
        .map_err(storage)?;
    Ok(deletion)
}

struct NativePort<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
}

impl<R: tauri::Runtime> DeletePort for NativePort<R> {
    async fn delete_object(
        &self,
        class: ObjectClass,
        book_id: &str,
    ) -> Result<ObjectReply, SyncError> {
        self.app
            .state::<SyncRequestState>()
            .object_delete(self.kind, self.session, &self.destination, class, book_id)
            .await
    }
}

/// Delete the objects of a book from the approved folder, for every device.
/// `{ status: "deleted" | "missing" }`; see [`delete_book`].
///
/// # Errors
///
/// See [`delete_book`]; plus `caller-authorization-rejected` and the gate codes, which
/// answer before the provider is touched.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the wire shape is flat named arguments
pub(crate) async fn delete_cloud_book<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    app: tauri::AppHandle<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    book_id: String,
    requests: tauri::State<'_, SyncRequestState>,
    store: tauri::State<'_, ManagedCoverObjects>,
) -> Result<CloudDeletion, SyncError> {
    require_trusted(&webview)?;
    requests.ensure_approved(kind, session, &destination)?;
    let scope = destination.clone();
    let port = NativePort {
        app,
        kind,
        session,
        destination,
    };
    delete_book(&port, store.inner(), kind, &scope, &book_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cover_object_store::{CoverObjectStore, CoverState};
    use rusqlite::Connection;
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use tauri::async_runtime::block_on;
    use ProviderKind::{Dropbox, Webdav};

    const SCOPE: &str = "https://dav.example.test/books";
    const GONE: &str = r#"{"error":{".tag":"path_lookup","path_lookup":{".tag":"not_found"}}}"#;

    struct Scripted {
        replies: Mutex<VecDeque<(u16, &'static str)>>,
        calls: Mutex<Vec<ObjectClass>>,
    }

    impl DeletePort for Scripted {
        async fn delete_object(
            &self,
            class: ObjectClass,
            _: &str,
        ) -> Result<ObjectReply, SyncError> {
            self.calls.lock().unwrap().push(class);
            let (status, detail) = self.replies.lock().unwrap().pop_front().expect("a reply");
            Ok(ObjectReply {
                status,
                detail: detail.as_bytes().to_vec(),
            })
        }
    }

    fn port(replies: [(u16, &'static str); 2]) -> Scripted {
        Scripted {
            replies: Mutex::new(replies.into()),
            calls: Mutex::new(Vec::new()),
        }
    }

    fn id() -> String {
        "a".repeat(64)
    }

    fn store() -> ManagedCoverObjects {
        let mut connection = Connection::open_in_memory().unwrap();
        crate::content_store::migrate(&mut connection).unwrap();
        crate::catalog_schema::migrate(&mut connection).unwrap();
        connection
            .execute(
                "INSERT INTO content_recoverability VALUES ('e', ?1, 'c', 1, ?1, 3, 'now')",
                [id()],
            )
            .unwrap();
        let store = CoverObjectStore::initialize(connection).unwrap();
        store
            .record(Webdav, SCOPE, &id(), CoverState::Present, "now")
            .unwrap();
        Mutex::new(store)
    }

    fn evidence(store: &ManagedCoverObjects) -> i64 {
        store
            .lock()
            .unwrap()
            .connection()
            .query_row("SELECT count(*) FROM content_recoverability", [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    #[test]
    fn deletes_the_cover_then_the_book_and_forgets_both() {
        let (port, store) = (port([(204, ""), (204, "")]), store());
        let reply = block_on(delete_book(&port, &store, Webdav, SCOPE, &id()));
        assert_eq!(reply.unwrap(), CloudDeletion::Deleted);
        assert_eq!(
            *port.calls.lock().unwrap(),
            [ObjectClass::Cover, ObjectClass::Book]
        );
        assert_eq!(
            store.lock().unwrap().state(Webdav, SCOPE, &id()).unwrap(),
            None
        );
        assert_eq!(evidence(&store), 0);
    }

    #[test]
    fn an_object_already_gone_is_no_failure() {
        for (kind, replies) in [
            (Webdav, [(404, ""), (404, "")]),
            (Dropbox, [(409, GONE), (409, GONE)]),
        ] {
            let reply = block_on(delete_book(&port(replies), &store(), kind, SCOPE, &id()));
            assert_eq!(reply.unwrap(), CloudDeletion::Missing);
        }
    }

    #[test]
    fn any_other_reply_fails_and_keeps_the_records() {
        for (kind, replies) in [
            (Webdav, [(204, ""), (500, "")]),
            (Webdav, [(204, ""), (202, "")]),
            (Webdav, [(204, ""), (423, "")]),
            (
                Dropbox,
                [(200, ""), (409, r#"{"error":{".tag":"path_write"}}"#)],
            ),
            (Dropbox, [(200, ""), (409, "not json")]),
        ] {
            let store = store();
            let reply = block_on(delete_book(&port(replies), &store, kind, SCOPE, &id()));
            assert_eq!(
                reply.unwrap_err().code,
                SyncErrorCode::ProviderRequestFailed
            );
            assert_eq!(evidence(&store), 1);
        }
    }

    #[test]
    fn a_malformed_id_reaches_no_provider() {
        let port = port([(204, ""), (204, "")]);
        for bad in ["", "../x", &"A".repeat(64)] {
            let reply = block_on(delete_book(&port, &store(), Webdav, SCOPE, bad));
            assert_eq!(reply.unwrap_err().code, SyncErrorCode::InvalidRequest);
        }
        assert!(port.calls.lock().unwrap().is_empty());
    }
}
