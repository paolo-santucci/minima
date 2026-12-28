// SPDX-License-Identifier: MPL-2.0
//! Reduces this device's library to a chosen set of books, together with the sync
//! document that describes it (LIB-019): the local half of starting the cloud over
//! and of rejoining a cloud that was started over.
//!
//! With `source: "device"` the kept books stay as they are, highlights included. With
//! `source: "cloud"` the document came from the cloud and wins: a kept book takes its
//! title, author and file name from it, its highlights are emptied for the projection
//! to fill again, and edits that were never captured are dropped. Either way a book
//! that is not kept leaves the device with its bytes and reading state, and what was
//! known about the objects in the folder is forgotten.
//!
//! Everything is one `IMMEDIATE` transaction under the displayed revision, and it is
//! refused while any book is open or being changed.

use crate::content_store;
use crate::journal_catalog;
use crate::materialization_store::{
    book_key, is_fingerprint, parse_book_payload, parse_document, ParsedDocument,
};
use crate::reader_lease::{BookLeaseRegistry, WindowId};
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::{
    params, Connection, ErrorCode, OptionalExtension, Transaction, TransactionBehavior,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::{path::Path, sync::Arc, sync::Mutex, time::Duration};
use tauri::{Manager, State};

const MAX_DOCUMENT_BYTES: usize = 12 * 1024 * 1024;
const MAX_KEPT_BOOKS: usize = 20_000;
const MAX_SAFE_REVISION: i64 = (1_i64 << 53) - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ReplacementSource {
    Device,
    Cloud,
}

/// The `replace_sync_library` request.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReplaceLibraryInput {
    revision: i64,
    document: String,
    keep: Vec<String>,
    source: ReplacementSource,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "lowercase")]
pub(crate) enum ReplaceLibraryReply {
    Applied { revision: i64 },
    Deferred { reason: DeferredReason },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum DeferredReason {
    StaleRevision,
    PendingCapture,
    LocalDivergence,
    ReaderBusy,
    Contention,
}

enum Failure {
    Command(SyncError),
    Sqlite(rusqlite::Error),
}

impl From<SyncError> for Failure {
    fn from(error: SyncError) -> Self {
        Self::Command(error)
    }
}

impl From<rusqlite::Error> for Failure {
    fn from(error: rusqlite::Error) -> Self {
        Self::Sqlite(error)
    }
}

pub(crate) struct LibraryReplacementStore(Connection);

impl LibraryReplacementStore {
    /// # Errors
    ///
    /// Returns the SQLite error when the database cannot be opened or migrated.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let mut connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        content_store::migrate(&mut connection)?;
        crate::catalog_schema::migrate(&mut connection)?;
        Ok(Self(connection))
    }

    /// Compare and write in one transaction; an early return rolls everything back.
    fn apply(
        &mut self,
        input: &ReplaceLibraryInput,
        proposed: &ParsedDocument,
    ) -> Result<ReplaceLibraryReply, Failure> {
        let transaction = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let revision: i64 = transaction.query_row(
            "SELECT revision FROM sync_document WHERE singleton = 1",
            [],
            |row| row.get(0),
        )?;
        if revision != input.revision {
            return Ok(deferred(DeferredReason::StaleRevision));
        }
        let pending: bool =
            transaction.query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
                row.get(0)
            })?;
        if pending && input.source == ReplacementSource::Device {
            return Ok(deferred(DeferredReason::PendingCapture));
        }
        for book_id in &input.keep {
            let present: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM books b JOIN publication_content c ON c.book_id = b.id
                 WHERE b.id = ?1 AND b.removed = 0 AND c.status = 'present')",
                [book_id],
                |row| row.get(0),
            )?;
            if !present {
                return Ok(deferred(DeferredReason::LocalDivergence));
            }
            if input.source == ReplacementSource::Cloud {
                take_from_cloud(&transaction, proposed, book_id)?;
            }
        }
        let keep = json!(input.keep).to_string();
        drop_other_books(&transaction, &keep, proposed)?;
        transaction.execute(
            "UPDATE sync_document SET revision = revision + 1, document = ?1 WHERE singleton = 1",
            [&input.document],
        )?;
        transaction.commit()?;
        Ok(ReplaceLibraryReply::Applied {
            revision: revision + 1,
        })
    }
}

/// Give a kept row the catalog record of the document and empty its highlights.
fn take_from_cloud(
    transaction: &Transaction<'_>,
    proposed: &ParsedDocument,
    book_id: &str,
) -> Result<(), Failure> {
    let head = match proposed.heads.get(&book_key(book_id)).map(Vec::as_slice) {
        Some([only]) => &proposed.operations[*only],
        _ => return Err(invalid_request().into()),
    };
    let value = head.value.as_ref().ok_or_else(invalid_request)?;
    let book = parse_book_payload(value, book_id)
        .ok()
        .flatten()
        .ok_or_else(invalid_request)?;
    journal_catalog::project(transaction, book_id, value)?;
    transaction.execute(
        "UPDATE books SET title = ?1, author = ?2, filename = ?3 WHERE id = ?4",
        params![book.title, book.author, book.filename, book_id],
    )?;
    let payload: Option<String> = transaction
        .query_row(
            "SELECT payload FROM reading_states WHERE book_id = ?1",
            [book_id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(payload) = payload {
        let mut state: Value = serde_json::from_str(&payload).map_err(|_| storage_error())?;
        state["highlights"] = json!([]);
        transaction.execute(
            "UPDATE reading_states SET payload = ?1 WHERE book_id = ?2",
            params![state.to_string(), book_id],
        )?;
    }
    Ok(())
}

fn drop_other_books(
    transaction: &Transaction<'_>,
    keep: &str,
    proposed: &ParsedDocument,
) -> rusqlite::Result<()> {
    for (table, column) in [
        ("books", "id"),
        ("publication_content", "book_id"),
        ("reading_states", "book_id"),
        ("note_destinations", "book_id"),
    ] {
        transaction.execute(
            &format!("DELETE FROM {table} WHERE {column} NOT IN (SELECT value FROM json_each(?1))"),
            [keep],
        )?;
    }
    // A cloud card shows the thumbnail this device already has.
    let known: BTreeSet<&str> = proposed
        .operations
        .iter()
        .map(|operation| operation.book_id.as_str())
        .collect();
    transaction.execute(
        "DELETE FROM cover_thumbnails WHERE book_id NOT IN (SELECT value FROM json_each(?1))",
        [json!(known).to_string()],
    )?;
    transaction.execute_batch(
        "DELETE FROM content_recoverability; DELETE FROM cover_objects; DELETE FROM sync_outbox;",
    )
}

fn deferred(reason: DeferredReason) -> ReplaceLibraryReply {
    ReplaceLibraryReply::Deferred { reason }
}

/// Command core for `replace_sync_library`, testable without a WebView.
///
/// # Errors
///
/// `caller-authorization-rejected`, `invalid-request` or `storage-error`; none of them
/// writes anything.
fn replace_sync_library_for(
    leases: &BookLeaseRegistry,
    store: &Mutex<LibraryReplacementStore>,
    window: &WindowId,
    input: &ReplaceLibraryInput,
) -> Result<ReplaceLibraryReply, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    let distinct: BTreeSet<&str> = input.keep.iter().map(String::as_str).collect();
    if !(0..MAX_SAFE_REVISION).contains(&input.revision)
        || input.document.len() > MAX_DOCUMENT_BYTES
        || input.keep.len() > MAX_KEPT_BOOKS
        || distinct.len() != input.keep.len()
        || !distinct.iter().all(|id| is_fingerprint(id))
    {
        return Err(invalid_request());
    }
    let proposed = parse_document(Some(&input.document)).map_err(|_| invalid_request())?;
    // A kept row without an observed version could never be projected again.
    if proposed.journal_version != 2
        || !distinct
            .iter()
            .all(|id| proposed.observed.contains_key(&book_key(id)))
    {
        return Err(invalid_request());
    }
    if leases.any_owned()? {
        return Ok(deferred(DeferredReason::ReaderBusy));
    }
    let mut store = store.lock().map_err(|_| storage_error())?;
    match store.apply(input, &proposed) {
        Ok(reply) => Ok(reply),
        Err(Failure::Command(error)) => Err(error),
        Err(Failure::Sqlite(error))
            if matches!(
                error.sqlite_error_code(),
                Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
            ) =>
        {
            Ok(deferred(DeferredReason::Contention))
        }
        Err(Failure::Sqlite(_)) => Err(storage_error()),
    }
}

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

/// Runs on the blocking pool: the transaction may wait on SQLite.
#[tauri::command]
pub(crate) async fn replace_sync_library<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: ReplaceLibraryInput,
) -> Result<ReplaceLibraryReply, SyncError> {
    let window = WindowId::from_webview(&webview);
    let leases = Arc::clone(leases.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let store = webview.state::<Mutex<LibraryReplacementStore>>();
        replace_sync_library_for(&leases, store.inner(), &window, &input)
    })
    .await
    .map_err(|_| storage_error())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reader_lease::LeaseMode;

    const KEPT: char = 'a';
    const OTHER: char = 'b';
    const REMOVED: char = 'c';

    fn id(c: char) -> String {
        c.to_string().repeat(64)
    }

    struct Case {
        _dir: tempfile::TempDir,
        store: Mutex<LibraryReplacementStore>,
        leases: BookLeaseRegistry,
        window: WindowId,
    }

    impl Case {
        /// Two books on the shelf and a removed one, each with bytes, a state and a cover.
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("minima.sqlite3");
            let store = LibraryReplacementStore::open(&path).unwrap();
            store
                .0
                .execute_batch(crate::cover_thumbnails::SCHEMA)
                .unwrap();
            for (book, removed) in [(id(KEPT), 0), (id(OTHER), 0), (id(REMOVED), 1)] {
                let state = json!({"id": book, "cfi": "here", "highlights": [{"id": "h"}], "wordsPerMinute": 225});
                store.0.execute("INSERT INTO books(id,title,author,filename,removed) VALUES (?1,'Mine','A','f.epub',?2)", params![book, removed]).unwrap();
                store.0.execute("INSERT INTO publication_content VALUES (?1,1,'present','import',3,x'010203')", [&book]).unwrap();
                store
                    .0
                    .execute(
                        "INSERT INTO reading_states VALUES (?1,?2)",
                        [&book, &state.to_string()],
                    )
                    .unwrap();
                store
                    .0
                    .execute(
                        "INSERT INTO cover_thumbnails(book_id,mime,bytes) VALUES (?1,'image/png',x'01')",
                        [&book],
                    )
                    .unwrap();
            }
            store.0.execute("DELETE FROM sync_outbox", []).unwrap();
            Self {
                _dir: dir,
                store: Mutex::new(store),
                leases: BookLeaseRegistry::new(),
                window: WindowId::from_parts("main", Some("tauri://localhost")),
            }
        }

        fn run(&self, input: Value) -> Result<Value, SyncErrorCode> {
            let input: ReplaceLibraryInput = serde_json::from_value(input).expect("wire shape");
            replace_sync_library_for(&self.leases, &self.store, &self.window, &input)
                .map(|reply| serde_json::to_value(reply).unwrap())
                .map_err(|error| error.code)
        }

        fn text(&self, sql: &str) -> String {
            self.store
                .lock()
                .unwrap()
                .0
                .query_row(sql, [], |row| row.get(0))
                .unwrap()
        }

        fn ids(&self, table: &str, column: &str) -> String {
            self.text(&format!(
                "SELECT coalesce(group_concat(substr({column},1,1),''),'') FROM (SELECT {column} FROM {table} ORDER BY {column})"
            ))
        }

        fn sql(&self, sql: &str) {
            self.store.lock().unwrap().0.execute_batch(sql).unwrap();
        }
    }

    /// A document that knows the kept book under a new title.
    fn document(value: Value) -> String {
        let head = "00000000-0000-4000-8000-000000000001";
        json!({
            "version": 1,
            "deviceId": "00000000-0000-4000-8000-0000000000ff",
            "epoch": "00000000-0000-4000-8000-0000000000ee",
            "journal": {"version": 2, "operations": [
                {"id": head, "kind": "book", "bookId": id(KEPT), "parents": [], "value": value}
            ]},
            "observed": {format!("{}/book", id(KEPT)): head},
        })
        .to_string()
    }

    fn titled() -> Value {
        json!({"title": "Theirs", "author": "A", "filename": "f.epub", "subtitle": null,
            "titleSort": "Theirs", "authors": [{"name": "A", "sort": "A"}], "published": null,
            "series": null, "seriesIndex": null, "publisher": null, "language": null,
            "isbn10": null, "isbn13": null, "subjects": [], "pages": null})
    }

    fn request(source: &str) -> Value {
        json!({"revision": 0, "document": document(titled()), "keep": [id(KEPT)], "source": source})
    }

    fn applied() -> Value {
        json!({"outcome": "applied", "revision": 1})
    }

    #[test]
    fn a_device_replacement_leaves_the_kept_book_as_it_is_and_drops_the_rest() {
        let case = Case::new();
        assert_eq!(case.run(request("device")), Ok(applied()));
        for (table, column) in [
            ("books", "id"),
            ("publication_content", "book_id"),
            ("reading_states", "book_id"),
            ("cover_thumbnails", "book_id"),
        ] {
            assert_eq!(case.ids(table, column), "a", "{table}");
        }
        assert_eq!(case.text("SELECT title FROM books"), "Mine");
        assert!(case
            .text("SELECT payload FROM reading_states")
            .contains("\"id\":\"h\""));
        assert_eq!(
            case.text("SELECT document FROM sync_document"),
            document(titled())
        );
        assert_eq!(case.ids("sync_outbox", "book_id"), "");
    }

    #[test]
    fn a_cloud_replacement_takes_the_record_empties_the_highlights_and_drops_local_edits() {
        let case = Case::new();
        case.sql("UPDATE books SET title = 'Edited' WHERE title = 'Mine' AND removed = 0");
        assert_eq!(case.run(request("cloud")), Ok(applied()));
        assert_eq!(case.ids("books", "id"), "a");
        assert_eq!(case.text("SELECT title FROM books"), "Theirs");
        let state: Value =
            serde_json::from_str(&case.text("SELECT payload FROM reading_states")).unwrap();
        assert_eq!(state["highlights"], json!([]));
        assert_eq!(state["cfi"], "here", "the reading position stays");
        assert_eq!(case.ids("sync_outbox", "book_id"), "", "no echo is staged");
    }

    #[test]
    fn a_cloud_replacement_takes_the_series_edited_on_another_device() {
        let case = Case::new();
        case.sql("UPDATE books SET series = 'Mine', metadata_checked = 'parsed'");
        let mut value = titled();
        value["series"] = json!("Theirs");
        let mut input = request("cloud");
        input["document"] = document(value).into();
        assert_eq!(case.run(input), Ok(applied()));
        assert_eq!(case.text("SELECT series FROM books"), "Theirs");
    }

    #[test]
    fn nothing_is_written_when_a_guard_defers() {
        let stale = |mut input: Value| {
            input["revision"] = 7.into();
            input
        };
        let absent = |mut input: Value| {
            input["keep"] = json!([id(REMOVED)]);
            input["document"] = document(titled()).replace(&id(KEPT), &id(REMOVED)).into();
            input
        };
        let case = Case::new();
        let defers = |input: Value, reason: &str| {
            assert_eq!(
                case.run(input),
                Ok(json!({"outcome": "deferred", "reason": reason}))
            );
            assert_eq!(case.ids("books", "id"), "abc", "{reason}");
        };
        defers(stale(request("device")), "stale-revision");
        defers(absent(request("device")), "local-divergence");
        case.sql("UPDATE books SET title = 'Edited' WHERE removed = 1");
        defers(request("device"), "pending-capture");
        case.leases
            .acquire(&case.window, &id(OTHER), LeaseMode::Reader)
            .unwrap();
        defers(request("cloud"), "reader-busy");
    }

    #[test]
    fn a_malformed_request_or_an_untrusted_window_is_refused() {
        let mut case = Case::new();
        let with = |field: &str, value: Value| {
            let mut input = request("cloud");
            input[field] = value;
            input
        };
        for input in [
            with("keep", json!(["nope"])),
            with("keep", json!([id(KEPT), id(KEPT)])),
            // Not observed in the document.
            with("keep", json!([id(OTHER)])),
            with("document", json!("{}")),
            with("revision", json!(-1)),
            // The document says the kept book was removed.
            with("document", document(Value::Null).into()),
        ] {
            assert_eq!(case.run(input), Err(SyncErrorCode::InvalidRequest));
        }
        case.window = WindowId::from_parts("other", Some("tauri://localhost"));
        assert_eq!(
            case.run(request("cloud")),
            Err(SyncErrorCode::CallerAuthorizationRejected)
        );
        assert_eq!(case.ids("books", "id"), "abc");
    }
}
