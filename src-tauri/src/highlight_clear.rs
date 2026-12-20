// SPDX-License-Identifier: MPL-2.0
//! Guarded clear of one book's highlights and notes.
//!
//! The frontend plans the clear; this module accepts it only when the proposed
//! sync document is the stored one plus exactly one highlight tombstone for
//! every live highlight key of the book, and the state is still the one the
//! user was shown. State and document change in one `IMMEDIATE` transaction;
//! the outbox row staged by the state trigger is kept, as for any local edit.

use crate::content_store;
use crate::materialization_store::{is_fingerprint, parse_document, ParsedDocument, StoredKind};
use crate::reader_lease::{BookLeaseRegistry, WindowId};
use crate::reading_store::{encode, ReadingState};
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::{params, Connection, ErrorCode, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::{path::Path, sync::Arc, sync::Mutex, time::Duration};
use tauri::{Manager, State};

const MAX_DOCUMENT_BYTES: usize = 12 * 1024 * 1024;
const MAX_TOMBSTONES: usize = 20_000;
const MAX_SAFE_REVISION: i64 = (1_i64 << 53) - 1;

/// The `clear_book_highlights` request.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ClearHighlightsInput {
    lease_id: String,
    book_id: String,
    revision: i64,
    /// Required on the wire; `null` means the book has no reading state.
    #[serde(deserialize_with = "Option::deserialize")]
    expected: Option<ReadingState>,
    document: String,
    tombstones: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "outcome", rename_all = "lowercase")]
pub(crate) enum ClearHighlightsReply {
    Applied { revision: i64 },
    Deferred { reason: DeferredReason },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum DeferredReason {
    StaleRevision,
    LocalDivergence,
    Contention,
}

pub(crate) struct HighlightClearStore(Connection);

impl HighlightClearStore {
    /// # Errors
    ///
    /// Returns the SQLite error when the database cannot be opened or migrated.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let mut connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        content_store::migrate(&mut connection)?;
        Ok(Self(connection))
    }

    /// Compare and write in one transaction; dropping it on any early return
    /// rolls every write back.
    fn apply(
        &mut self,
        input: &ClearHighlightsInput,
        emptied: Option<&str>,
        proposed: &ParsedDocument,
    ) -> Result<ClearHighlightsReply, ClearFailure> {
        let transaction = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (revision, stored): (i64, Option<String>) = transaction.query_row(
            "SELECT revision, document FROM sync_document WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if revision != input.revision {
            return Ok(deferred(DeferredReason::StaleRevision));
        }
        let removed: Option<bool> = transaction
            .query_row(
                "SELECT removed FROM books WHERE id = ?1",
                [&input.book_id],
                |row| row.get(0),
            )
            .optional()?;
        if removed != Some(false) {
            return Err(invalid_request().into());
        }
        let payload: Option<String> = transaction
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id = ?1",
                [&input.book_id],
                |row| row.get(0),
            )
            .optional()?;
        let current = payload
            .map(|payload| ReadingState::from_stored(&payload).map_err(|_| storage_error()))
            .transpose()?;
        if current != input.expected {
            return Ok(deferred(DeferredReason::LocalDivergence));
        }
        // The planner stores a document before planning, so none is a bad request.
        let stored = stored.ok_or_else(invalid_request)?;
        let stored = parse_document(Some(&stored)).map_err(|_| storage_error())?;
        if !adds_only_tombstones(&stored, proposed, &input.book_id, &input.tombstones) {
            return Err(invalid_request().into());
        }
        if let Some(payload) = emptied {
            transaction.execute(
                "UPDATE reading_states SET payload = ?1 WHERE book_id = ?2",
                params![payload, &input.book_id],
            )?;
        }
        transaction.execute(
            "UPDATE sync_document SET revision = revision + 1, document = ?1 WHERE singleton = 1",
            [&input.document],
        )?;
        transaction.commit()?;
        Ok(ClearHighlightsReply::Applied {
            revision: revision + 1,
        })
    }
}

fn deferred(reason: DeferredReason) -> ClearHighlightsReply {
    ClearHighlightsReply::Deferred { reason }
}

/// Failures inside the transaction, kept apart so that contention can defer.
enum ClearFailure {
    Sqlite(rusqlite::Error),
    Command(SyncError),
}

impl From<rusqlite::Error> for ClearFailure {
    fn from(error: rusqlite::Error) -> Self {
        Self::Sqlite(error)
    }
}

impl From<SyncError> for ClearFailure {
    fn from(error: SyncError) -> Self {
        Self::Command(error)
    }
}

/// Whether `proposed` is `stored` plus exactly the listed operations, each a
/// highlight tombstone of `book_id` over all current heads of its key, together
/// covering every key of the book that has a live head, with `observed` moved
/// only for those keys to those operations.
fn adds_only_tombstones(
    stored: &ParsedDocument,
    proposed: &ParsedDocument,
    book_id: &str,
    tombstones: &[String],
) -> bool {
    // Everything except the operation list and the observed map is unchanged.
    let unchanged = |document: &ParsedDocument| {
        let mut value = document.value.clone();
        value["journal"]["operations"] = Value::Null;
        value["observed"] = Value::Null;
        value
    };
    if unchanged(stored) != unchanged(proposed)
        || proposed.operations.len() != stored.operations.len() + tombstones.len()
    {
        return false;
    }
    // `operations` is in the order of the raw array, so the index finds both.
    let raw = |document: &ParsedDocument, index: usize| {
        document.value["journal"]["operations"][index].clone()
    };
    let kept = stored
        .operations
        .iter()
        .enumerate()
        .all(|(index, operation)| {
            proposed
                .by_id
                .get(&operation.id)
                .is_some_and(|&found| raw(proposed, found) == raw(stored, index))
        });
    if !kept {
        return false;
    }
    let prefix = format!("{book_id}/highlight/");
    let mut uncovered: BTreeSet<&str> = stored
        .heads
        .iter()
        .filter(|(key, heads)| {
            key.starts_with(&prefix)
                && heads
                    .iter()
                    .any(|&head| stored.operations[head].value.is_some())
        })
        .map(|(key, _)| key.as_str())
        .collect();
    let mut observed = stored.observed.clone();
    // With the length check above, every listed id being new and present means
    // the proposed operations hold nothing else.
    for id in tombstones {
        let Some(&index) = proposed.by_id.get(id) else {
            return false;
        };
        let operation = &proposed.operations[index];
        // Removing the key rejects another book, a dead key and a second tombstone.
        if stored.by_id.contains_key(id)
            || !matches!(operation.kind, StoredKind::Highlight)
            || operation.book_id != book_id
            || operation.value.is_some()
            || !uncovered.remove(operation.entity_key.as_str())
        {
            return false;
        }
        let heads: BTreeSet<&str> = stored.heads[&operation.entity_key]
            .iter()
            .map(|&head| stored.operations[head].id.as_str())
            .collect();
        if heads != operation.parents.iter().map(String::as_str).collect() {
            return false;
        }
        observed.insert(operation.entity_key.clone(), id.clone());
    }
    uncovered.is_empty() && observed == proposed.observed
}

/// Command core for `clear_book_highlights`, testable without a WebView.
///
/// The mutation admission is held across the whole local transaction.
///
/// # Errors
///
/// `caller-authorization-rejected`, `stale-session`, `invalid-request` or
/// `storage-error`; none of them writes anything.
fn clear_book_highlights_for(
    leases: &BookLeaseRegistry,
    store: &Mutex<HighlightClearStore>,
    window: &WindowId,
    input: ClearHighlightsInput,
) -> Result<ClearHighlightsReply, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    if !is_fingerprint(&input.book_id) {
        return Err(invalid_request());
    }
    let _admission = leases
        .admit_mutation(window, &input.book_id, &input.lease_id)
        .map_err(|error| match error.code {
            SyncErrorCode::InvalidRequest => SyncError::new(SyncErrorCode::StaleSession),
            _ => error,
        })?;
    let listed: BTreeSet<&str> = input.tombstones.iter().map(String::as_str).collect();
    // Ids need no format check here: each must name a parsed operation below.
    if !(0..MAX_SAFE_REVISION).contains(&input.revision)
        || input.document.len() > MAX_DOCUMENT_BYTES
        || input.tombstones.len() > MAX_TOMBSTONES
        || listed.len() != input.tombstones.len()
    {
        return Err(invalid_request());
    }
    let emptied = match &input.expected {
        Some(expected) => {
            if expected.id != input.book_id {
                return Err(invalid_request());
            }
            encode(expected).map_err(|_| invalid_request())?;
            let mut value = serde_json::to_value(expected).map_err(|_| invalid_request())?;
            if input.tombstones.is_empty()
                && value["highlights"].as_array().is_some_and(Vec::is_empty)
            {
                return Err(invalid_request());
            }
            value["highlights"] = Value::Array(Vec::new());
            let next: ReadingState =
                serde_json::from_value(value).map_err(|_| invalid_request())?;
            Some(encode(&next).map_err(|_| invalid_request())?)
        }
        None if input.tombstones.is_empty() => return Err(invalid_request()),
        None => None,
    };
    let proposed = parse_document(Some(&input.document)).map_err(|_| invalid_request())?;
    if proposed.value["journal"]["version"].as_u64() != Some(2) {
        return Err(invalid_request());
    }
    let mut store = store.lock().map_err(|_| storage_error())?;
    match store.apply(&input, emptied.as_deref(), &proposed) {
        Ok(reply) => Ok(reply),
        Err(ClearFailure::Command(error)) => Err(error),
        Err(ClearFailure::Sqlite(error))
            if matches!(
                error.sqlite_error_code(),
                Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
            ) =>
        {
            Ok(deferred(DeferredReason::Contention))
        }
        Err(ClearFailure::Sqlite(_)) => Err(storage_error()),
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
pub(crate) async fn clear_book_highlights<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: ClearHighlightsInput,
) -> Result<ClearHighlightsReply, SyncError> {
    let window = WindowId::from_webview(&webview);
    let leases = Arc::clone(leases.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let store = webview.state::<Mutex<HighlightClearStore>>();
        clear_book_highlights_for(&leases, store.inner(), &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reader_lease::{LeaseMode, LeaseReply};
    use serde_json::json;

    const FIXTURE: &str = include_str!("highlight_clear_fixture.json");
    const TRUSTED_URL: &str = "tauri://localhost";

    struct Case {
        dir: tempfile::TempDir,
        store: Mutex<HighlightClearStore>,
        leases: BookLeaseRegistry,
        window: WindowId,
        request: Value,
        stored: String,
    }

    fn lease(leases: &BookLeaseRegistry, window: &WindowId, book: &str, mode: LeaseMode) -> String {
        match leases.acquire(window, book, mode).unwrap() {
            LeaseReply::Acquired { lease_id } => lease_id,
            LeaseReply::Deferred { .. } => panic!("lease deferred"),
        }
    }

    impl Case {
        /// The TypeScript planner's fixture, seeded as the database it was planned against.
        fn new() -> Self {
            let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
            let stored = fixture["stored"].as_str().unwrap().to_owned();
            let mut request = fixture["request"].clone();
            let dir = tempfile::tempdir().unwrap();
            let store = HighlightClearStore::open(&dir.path().join("minima.sqlite3")).unwrap();
            let book = request["bookId"].as_str().unwrap().to_owned();
            let state: ReadingState = serde_json::from_value(request["expected"].clone()).unwrap();
            store
                .0
                .execute(
                    "INSERT INTO books (id, title, author, filename) VALUES (?1, 't', 'a', 'f.epub')",
                    [&book],
                )
                .unwrap();
            store
                .0
                .execute(
                    "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)",
                    [&book, &encode(&state).unwrap()],
                )
                .unwrap();
            store
                .0
                .execute("UPDATE sync_document SET document = ?1", [&stored])
                .unwrap();
            let leases = BookLeaseRegistry::new();
            let window = WindowId::from_parts("main", Some(TRUSTED_URL));
            request["leaseId"] = lease(&leases, &window, &book, LeaseMode::Mutation).into();
            Self {
                dir,
                store: Mutex::new(store),
                leases,
                window,
                request,
                stored,
            }
        }

        fn book(&self) -> String {
            self.request["bookId"].as_str().unwrap().to_owned()
        }

        fn run(&self, request: &Value) -> Result<Value, SyncErrorCode> {
            let input = serde_json::from_value(request.clone()).expect("wire shape");
            clear_book_highlights_for(&self.leases, &self.store, &self.window, input)
                .map(|reply| serde_json::to_value(reply).unwrap())
                .map_err(|error| error.code)
        }

        fn sql(&self, sql: &str) {
            self.store.lock().unwrap().0.execute_batch(sql).unwrap();
        }

        /// Everything the command may write: state payload, document, revision and outbox.
        fn rows(&self) -> (Option<String>, String, i64, Vec<(i64, String, String)>) {
            let store = self.store.lock().unwrap();
            let payload = store
                .0
                .query_row("SELECT payload FROM reading_states", [], |row| row.get(0))
                .optional()
                .unwrap();
            let (document, revision) = store
                .0
                .query_row("SELECT document, revision FROM sync_document", [], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .unwrap();
            let outbox = store
                .0
                .prepare("SELECT sequence, kind, payload FROM sync_outbox ORDER BY sequence")
                .unwrap()
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            (payload, document, revision, outbox)
        }

        fn rejects(&self, label: &str, request: &Value, code: SyncErrorCode) {
            let before = self.rows();
            assert_eq!(self.run(request), Err(code), "{label}");
            assert_eq!(self.rows(), before, "{label} wrote");
        }

        fn defers(&self, label: &str, request: &Value, reason: &str) {
            let before = self.rows();
            let reply = json!({"outcome": "deferred", "reason": reason});
            assert_eq!(self.run(request), Ok(reply), "{label}");
            assert_eq!(self.rows(), before, "{label} wrote");
        }

        /// The request with its proposed document edited.
        fn with_document(&self, edit: impl FnOnce(&mut Value)) -> Value {
            let mut request = self.request.clone();
            let mut document: Value =
                serde_json::from_str(request["document"].as_str().unwrap()).unwrap();
            edit(&mut document);
            request["document"] = document.to_string().into();
            request
        }

        fn with(&self, field: &str, value: Value) -> Value {
            let mut request = self.request.clone();
            request[field] = value;
            request
        }
    }

    fn uuid(last: u32) -> String {
        format!("00000000-0000-4000-8000-{last:012}")
    }

    fn operations(document: &mut Value) -> &mut Vec<Value> {
        document["journal"]["operations"].as_array_mut().unwrap()
    }

    fn operation<'a>(document: &'a mut Value, id: &str) -> &'a mut Value {
        operations(document)
            .iter_mut()
            .find(|operation| operation["id"] == id)
            .unwrap()
    }

    #[test]
    fn applies_the_planned_fixture() {
        let case = Case::new();
        let (before, _, _, pending) = case.rows();
        let older = pending.iter().find(|row| row.1 == "state").unwrap();
        assert!(older.2.contains("Original"));

        assert_eq!(
            case.run(&case.request),
            Ok(json!({"outcome": "applied", "revision": 1}))
        );

        let (payload, document, revision, outbox) = case.rows();
        let before = before.unwrap();
        let start = before.find("\"highlights\":[").unwrap() + "\"highlights\":[".len();
        let end = before.find("],\"wordsPerMinute\"").unwrap();
        let emptied = format!("{}{}", &before[..start], &before[end..]);
        assert_eq!(payload.as_deref(), Some(emptied.as_str()));
        assert_eq!(document, case.request["document"].as_str().unwrap());
        assert_eq!(revision, 1);
        // The older pending row that still held the highlights is replaced.
        let states: Vec<_> = outbox.iter().filter(|row| row.1 == "state").collect();
        assert_eq!(states.len(), 1);
        assert_eq!(states[0].2, emptied);
    }

    #[test]
    fn a_book_without_a_state_gets_only_the_document() {
        let case = Case::new();
        case.sql("DELETE FROM reading_states; DELETE FROM sync_outbox;");

        let request = case.with("expected", Value::Null);
        assert_eq!(
            case.run(&request),
            Ok(json!({"outcome": "applied", "revision": 1}))
        );

        let (payload, document, revision, outbox) = case.rows();
        assert_eq!(payload, None);
        assert_eq!(document, case.request["document"].as_str().unwrap());
        assert_eq!(revision, 1);
        assert!(outbox.is_empty());
    }

    #[test]
    fn a_moved_revision_or_state_and_contention_defer() {
        let case = Case::new();
        case.defers(
            "revision",
            &case.with("revision", 1.into()),
            "stale-revision",
        );
        let mut fraction = case.request.clone();
        fraction["expected"]["fraction"] = json!(0.5);
        case.defers("fraction", &fraction, "local-divergence");
        case.defers(
            "null expected over a row",
            &case.with("expected", Value::Null),
            "local-divergence",
        );

        let other = Connection::open(case.dir.path().join("minima.sqlite3")).unwrap();
        case.store
            .lock()
            .unwrap()
            .0
            .busy_timeout(Duration::ZERO)
            .unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        let reply = case.run(&case.request);
        other.execute_batch("ROLLBACK").unwrap();
        assert_eq!(
            reply,
            Ok(json!({"outcome": "deferred", "reason": "contention"}))
        );
        assert_eq!(case.rows().2, 0);

        case.sql("DELETE FROM reading_states;");
        case.defers("expected without a row", &case.request, "local-divergence");
    }

    #[test]
    fn rejects_untrusted_callers_and_foreign_leases() {
        let mut case = Case::new();
        let book = case.book();
        let other = "b".repeat(64);
        let foreign = lease(&case.leases, &case.window, &other, LeaseMode::Mutation);
        for (label, id) in [("missing", uuid(1)), ("other book", foreign)] {
            let request = case.with("leaseId", id.into());
            case.rejects(label, &request, SyncErrorCode::StaleSession);
        }
        let held = case.request["leaseId"].as_str().unwrap().to_owned();
        case.leases.release(&case.window, &book, &held).unwrap();
        case.rejects("released", &case.request, SyncErrorCode::StaleSession);
        let reader = lease(&case.leases, &case.window, &book, LeaseMode::Reader);
        let request = case.with("leaseId", reader.into());
        case.rejects("reader", &request, SyncErrorCode::StaleSession);
        case.window = WindowId::from_parts("publication", Some(TRUSTED_URL));
        case.rejects(
            "window",
            &case.request,
            SyncErrorCode::CallerAuthorizationRejected,
        );
    }

    #[test]
    fn rejects_invalid_request_fields() {
        let case = Case::new();
        let repeated = json!([uuid(1), uuid(2), uuid(2)]);
        let mut other_state = case.request.clone();
        other_state["expected"]["id"] = "b".repeat(64).into();
        let mut slow = case.request.clone();
        slow["expected"]["wordsPerMinute"] = 1.into();
        let mut empty = case.with("tombstones", json!([]));
        empty["expected"]["highlights"] = json!([]);
        let mut nothing = case.with("tombstones", json!([]));
        nothing["expected"] = Value::Null;
        let oversized = " ".repeat(MAX_DOCUMENT_BYTES + 1);
        let too_many: Vec<String> = (0..=MAX_TOMBSTONES as u32).map(uuid).collect();
        for (label, request) in [
            ("bookId", case.with("bookId", "nope".into())),
            ("negative revision", case.with("revision", (-1).into())),
            (
                "unsafe revision",
                case.with("revision", MAX_SAFE_REVISION.into()),
            ),
            ("oversized", case.with("document", oversized.into())),
            ("not json", case.with("document", "{".into())),
            ("version", case.with_document(|d| d["version"] = 2.into())),
            (
                "journal version",
                case.with_document(|d| d["journal"]["version"] = 1.into()),
            ),
            ("duplicate ids", case.with("tombstones", repeated)),
            ("non-uuid id", case.with("tombstones", json!(["x"]))),
            ("too many ids", case.with("tombstones", json!(too_many))),
            ("state of another book", other_state),
            ("malformed state", slow),
            ("nothing to clear", empty),
            ("nothing to clear without state", nothing),
        ] {
            case.rejects(label, &request, SyncErrorCode::InvalidRequest);
        }
    }

    #[test]
    fn rejects_any_document_but_the_stored_one_plus_the_tombstones() {
        let case = Case::new();
        let extra = |kind: &str, book: String, highlight: &str, value: Value| {
            let mut request = case.with_document(|document| {
                operations(document).push(json!({
                    "id": uuid(9), "kind": kind, "bookId": book,
                    "highlightId": highlight, "parents": [], "value": value
                }));
                if kind == "finished" {
                    operations(document)
                        .last_mut()
                        .unwrap()
                        .as_object_mut()
                        .unwrap()
                        .remove("highlightId");
                }
            });
            request["tombstones"]
                .as_array_mut()
                .unwrap()
                .push(uuid(9).into());
            request
        };
        let omitted = |id: u32| {
            let mut request = case.with_document(|document| {
                operations(document).retain(|operation| operation["id"] != uuid(id));
                document["observed"]
                    .as_object_mut()
                    .unwrap()
                    .retain(|_, value| *value != uuid(id));
            });
            request["tombstones"]
                .as_array_mut()
                .unwrap()
                .retain(|listed| *listed != uuid(id));
            request
        };
        let value: Value = {
            let mut document: Value = serde_json::from_str(&case.stored).unwrap();
            operation(&mut document, &uuid(201))["value"].clone()
        };
        let key = |book: &str, highlight: u32| format!("{book}/highlight/{}", uuid(highlight));
        let (book, other) = (case.book(), "b".repeat(64));
        let mut unlisted = case.request.clone();
        unlisted["tombstones"].as_array_mut().unwrap().pop();
        for (label, request) in [
            (
                "non-highlight",
                extra("finished", book.clone(), "", Value::Null),
            ),
            (
                "non-null value",
                case.with_document(|d| operation(d, &uuid(1))["value"] = value.clone()),
            ),
            (
                "another book's key",
                extra("highlight", other.clone(), &uuid(100), Value::Null),
            ),
            (
                "key without a live head",
                extra("highlight", book.clone(), &uuid(105), Value::Null),
            ),
            (
                "missing parent",
                case.with_document(|d| operation(d, &uuid(2))["parents"] = json!([uuid(202)])),
            ),
            (
                "extra parent",
                case.with_document(|d| {
                    operation(d, &uuid(1))["parents"] = json!([uuid(201), uuid(202)])
                }),
            ),
            ("omitted live key", omitted(3)),
            ("unlisted operation", unlisted),
            (
                "listed but absent",
                case.with("tombstones", json!([uuid(1), uuid(2), uuid(3), uuid(9)])),
            ),
            (
                "observed for another key",
                case.with_document(|d| d["observed"][key(&other, 100)] = uuid(1).into()),
            ),
            (
                "observed not advanced",
                case.with_document(|d| d["observed"][key(&book, 100)] = uuid(201).into()),
            ),
            (
                "deviceId",
                case.with_document(|d| d["deviceId"] = uuid(998).into()),
            ),
            (
                "extra field",
                case.with_document(|d| d["extra"] = true.into()),
            ),
            (
                "rewritten operation",
                case.with_document(|d| operation(d, &uuid(201))["value"]["note"] = "x".into()),
            ),
            (
                "dropped operation",
                case.with_document(|d| operations(d).retain(|o| o["id"] != uuid(206))),
            ),
        ] {
            case.rejects(label, &request, SyncErrorCode::InvalidRequest);
        }
    }

    #[test]
    fn rejects_a_removed_or_unknown_book() {
        let case = Case::new();
        case.sql("UPDATE books SET removed = 1;");
        case.rejects("removed", &case.request, SyncErrorCode::InvalidRequest);
        case.sql("DELETE FROM reading_states; DELETE FROM books;");
        let request = case.with("expected", Value::Null);
        case.rejects("unknown", &request, SyncErrorCode::InvalidRequest);
    }

    #[test]
    fn a_failure_after_the_first_write_rolls_everything_back() {
        let case = Case::new();
        case.sql(
            "CREATE TEMP TRIGGER fail_document BEFORE UPDATE ON sync_document
             BEGIN SELECT RAISE(ABORT, 'forced'); END;",
        );
        case.rejects("forced", &case.request, SyncErrorCode::StorageError);
        case.sql("DROP TRIGGER fail_document;");
        assert_eq!(
            case.run(&case.request),
            Ok(json!({"outcome": "applied", "revision": 1}))
        );
    }
}
