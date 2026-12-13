/* SPDX-License-Identifier: MPL-2.0 */
use crate::book_conflict::{valid_resolution, ResolutionChoice};
use crate::library_store::{BookMetadata, MAX_BOOK_BYTES};
use crate::reading_store::{encode, ReadingState};
use crate::sync_http::{SyncError, SyncErrorCode};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::State;

const MAX_DOCUMENT_BYTES: usize = 12 * 1024 * 1024;
const MAX_PENDING_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSnapshot {
    sequence: i64,
    kind: String,
    book_id: String,
    payload: String,
    captured_at: String,
}

#[derive(Debug, Serialize)]
pub struct SyncSnapshot {
    revision: i64,
    document: Option<String>,
    pending: Option<PendingSnapshot>,
}

pub struct SyncStore(Connection);
pub type ManagedSyncStore = Mutex<SyncStore>;

impl SyncStore {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::initialize(Connection::open(path)?)
    }

    fn initialize(mut connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(Duration::from_secs(5))?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(include_str!("sync_schema.sql"))?;
        tx.commit()?;
        Ok(Self(connection))
    }

    fn read(&mut self, include_pending: bool) -> Result<SyncSnapshot, SyncError> {
        let tx = self.0.transaction().map_err(db_error)?;
        let (revision, document) = tx
            .query_row(
                "SELECT revision, document FROM sync_document WHERE singleton = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        let pending = if include_pending {
            tx.query_row(
                "SELECT sequence, kind, book_id, payload, captured_at FROM sync_outbox ORDER BY sequence LIMIT 1", [],
                |row| Ok(PendingSnapshot {
                    sequence: row.get(0)?, kind: row.get(1)?, book_id: row.get(2)?,
                    payload: row.get(3)?, captured_at: row.get(4)?,
                }),
            ).optional().map_err(db_error)?
        } else {
            None
        };
        tx.commit().map_err(db_error)?;
        // The transport bound is enforced for every caller, including the IPC
        // command, so an oversized pending payload can never cross the boundary.
        if pending
            .as_ref()
            .is_some_and(|p| p.payload.len() > MAX_PENDING_BYTES)
        {
            return Err(invalid_request());
        }
        Ok(SyncSnapshot {
            revision,
            document,
            pending,
        })
    }

    fn commit(
        &mut self,
        revision: i64,
        document: &str,
        acknowledge: Option<i64>,
    ) -> Result<bool, SyncError> {
        if revision < 0
            || revision >= 9_007_199_254_740_991
            || acknowledge.is_some_and(|n| n <= 0)
            || document.len() > MAX_DOCUMENT_BYTES
        {
            return Err(invalid_request());
        }
        let value: serde_json::Value =
            serde_json::from_str(document).map_err(|_| invalid_request())?;
        if value.get("version").and_then(|v| v.as_u64()) != Some(1) {
            return Err(invalid_request());
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = tx.execute(
            "UPDATE sync_document SET revision = revision + 1, document = ?1 WHERE singleton = 1 AND revision = ?2",
            params![document, revision],
        ).map_err(db_error)?;
        if changed != 1 {
            return Ok(false);
        }
        if let Some(sequence) = acknowledge {
            // A newer coalesced outbox row must not be acknowledged by an older reader.
            tx.execute("DELETE FROM sync_outbox WHERE sequence = ?1", [sequence])
                .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(true)
    }
    /// Apply a projected highlight state to a local book, optionally creating a missing state.
    /// No pending local edits may exist, and both revision and reader state
    /// must still match. The trigger-generated echo is removed inside the
    /// same write transaction, before any other connection can insert work.
    fn apply_highlights(
        &mut self,
        revision: i64,
        document: &str,
        expected: Option<&ReadingState>,
        next: &ReadingState,
    ) -> Result<bool, SyncError> {
        if revision < 0
            || revision >= 9_007_199_254_740_991
            || document.len() > MAX_DOCUMENT_BYTES
            || match expected {
                Some(state) => {
                    state.id != next.id
                        || state.cfi != next.cfi
                        || state.words_per_minute != next.words_per_minute
                }
                None => next.cfi.is_some() || next.words_per_minute != 225,
            }
        {
            return Err(invalid_request());
        }
        if let Some(state) = expected {
            encode(state).map_err(|_| invalid_request())?;
        }
        let payload = encode(next).map_err(|_| invalid_request())?;
        let mut proposed: serde_json::Value =
            serde_json::from_str(document).map_err(|_| invalid_request())?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let (actual_revision, original): (i64, Option<String>) = tx
            .query_row(
                "SELECT revision, document FROM sync_document WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        let pending: bool = tx
            .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
                row.get(0)
            })
            .map_err(db_error)?;
        if actual_revision != revision || pending {
            return Ok(false);
        }
        let current: Option<Option<String>> = tx.query_row(
            "SELECT s.payload FROM books b LEFT JOIN reading_states s ON b.id=s.book_id WHERE b.id=?1",
            [&next.id], |row| row.get(0)).optional().map_err(db_error)?;
        match (current, expected) {
            (Some(Some(payload)), Some(state)) => {
                let persisted: ReadingState =
                    serde_json::from_str(&payload).map_err(|_| storage_error())?;
                if &persisted != state {
                    return Ok(false);
                }
            }
            (Some(None), None) => {}
            _ => return Ok(false),
        }
        let Some(original) = original else {
            return Ok(false);
        };
        let mut original: serde_json::Value =
            serde_json::from_str(&original).map_err(|_| storage_error())?;
        // Only observed highlight versions may change; never replace the journal
        // or device identity through this specialized path.
        let old_observed = original
            .as_object_mut()
            .and_then(|o| o.remove("observed"))
            .ok_or_else(storage_error)?;
        let new_observed = proposed
            .as_object_mut()
            .and_then(|o| o.remove("observed"))
            .ok_or_else(invalid_request)?;
        let old = old_observed.as_object().ok_or_else(storage_error)?;
        let new = new_observed.as_object().ok_or_else(invalid_request)?;
        let prefix = format!("{}/highlight/", next.id);
        if original != proposed
            || original.get("version").and_then(|v| v.as_u64()) != Some(1)
            || old.keys().any(|key| !new.contains_key(key))
            || new.iter().any(|(key, value)| {
                old.get(key) != Some(value) && (!key.starts_with(&prefix) || !value.is_string())
            })
            || old == new
        {
            return Err(invalid_request());
        }
        tx.execute(
            "INSERT INTO reading_states (book_id,payload) VALUES (?2,?1)
            ON CONFLICT(book_id) DO UPDATE SET payload=excluded.payload",
            params![payload, &next.id],
        )
        .map_err(db_error)?;
        tx.execute(
            "DELETE FROM sync_outbox WHERE kind='state' AND book_id=?1",
            [&next.id],
        )
        .map_err(db_error)?;
        tx.execute(
            "UPDATE sync_document SET revision=revision+1, document=?1 WHERE singleton=1",
            [document],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(true)
    }
    /// Resolve a conflict with explicit payload intent for an unobserved remote-only publication.
    /// No local catalog or observation changes are permitted. The caller must
    /// exclude active readers and legacy copies before invoking this boundary.
    fn resolve_remote_book(
        &mut self,
        revision: i64,
        document: &str,
        book_id: &str,
        candidate_id: &str,
        selected_id: &str,
        choice: ResolutionChoice,
    ) -> Result<bool, SyncError> {
        if revision < 0
            || revision >= 9_007_199_254_740_991
            || document.len() > MAX_DOCUMENT_BYTES
            || book_id.len() != 64
            || !book_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(invalid_request());
        }
        let proposed: serde_json::Value =
            serde_json::from_str(document).map_err(|_| invalid_request())?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let (actual_revision, original): (i64, Option<String>) = tx
            .query_row(
                "SELECT revision, document FROM sync_document WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        let blocked: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_outbox) OR EXISTS(SELECT 1 FROM books WHERE id=?1)",
            [book_id], |row| row.get(0)).map_err(db_error)?;
        if actual_revision != revision || blocked {
            return Ok(false);
        }
        let Some(original) = original else {
            return Ok(false);
        };
        let original: serde_json::Value =
            serde_json::from_str(&original).map_err(|_| storage_error())?;
        let observed = original["observed"].as_object().ok_or_else(storage_error)?;
        if observed.contains_key(&format!("{}/book", book_id)) {
            return Ok(false);
        }
        if original["version"].as_u64() != Some(1)
            || !valid_resolution(
                &original,
                &proposed,
                book_id,
                &serde_json::json!(candidate_id),
                selected_id,
                choice,
            )
        {
            return Err(invalid_request());
        }
        tx.execute(
            "UPDATE sync_document SET revision=revision+1, document=?1 WHERE singleton=1",
            [document],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(true)
    }

    /// Apply a causal book head to an existing row or insert a selected,
    /// previously unobserved publication. The caller must preflight EPUB format
    /// and rights before passing downloaded bytes; native storage rechecks identity.
    /// A concurrent import or a previously observed absence must never be replaced.
    fn apply_book(
        &mut self,
        revision: i64,
        document: &str,
        expected: Option<&BookMetadata>,
        next: &BookMetadata,
        bytes: Option<&[u8]>,
        selected_id: Option<&str>,
    ) -> Result<bool, SyncError> {
        next.validate().map_err(|_| invalid_request())?;
        match (expected, bytes) {
            (Some(expected), None) => {
                expected.validate().map_err(|_| invalid_request())?;
                if expected.id != next.id {
                    return Err(invalid_request());
                }
            }
            (None, Some(bytes)) => next.validate_bytes(bytes).map_err(|_| invalid_request())?,
            _ => return Err(invalid_request()),
        }
        if revision < 0 || revision >= 9_007_199_254_740_991 || document.len() > MAX_DOCUMENT_BYTES
        {
            return Err(invalid_request());
        }
        let mut proposed: serde_json::Value =
            serde_json::from_str(document).map_err(|_| invalid_request())?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let (actual_revision, original): (i64, Option<String>) = tx
            .query_row(
                "SELECT revision, document FROM sync_document WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        let pending: bool = tx
            .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
                row.get(0)
            })
            .map_err(db_error)?;
        if actual_revision != revision || pending {
            return Ok(false);
        }
        let current = tx
            .query_row(
                "SELECT id,title,author,filename FROM books WHERE id=?1",
                [&next.id],
                |row| {
                    Ok(BookMetadata {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        author: row.get(2)?,
                        filename: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)?;
        if current.as_ref() != expected {
            return Ok(false);
        }
        let Some(original) = original else {
            return Ok(false);
        };
        let mut original: serde_json::Value =
            serde_json::from_str(&original).map_err(|_| storage_error())?;
        let mut old = original
            .as_object_mut()
            .and_then(|o| o.remove("observed"))
            .ok_or_else(storage_error)?;
        let mut new = proposed
            .as_object_mut()
            .and_then(|o| o.remove("observed"))
            .ok_or_else(invalid_request)?;
        let key = format!("{}/book", next.id);
        let previous = old.as_object_mut().and_then(|o| o.remove(&key));
        let candidate = new
            .as_object_mut()
            .and_then(|o| o.remove(&key))
            .ok_or_else(invalid_request)?;
        let valid_history = match selected_id {
            Some(selected) => {
                expected.is_some()
                    && valid_resolution(
                        &original,
                        &proposed,
                        &next.id,
                        &candidate,
                        selected,
                        ResolutionChoice::Live,
                    )
            }
            None => original == proposed,
        };
        if !valid_history
            || old != new
            || !old.is_object()
            || original.get("version").and_then(|v| v.as_u64()) != Some(1)
            || !candidate.is_string()
            || previous.as_ref() == Some(&candidate)
        {
            return Err(invalid_request());
        }
        let operations = proposed["journal"]["operations"]
            .as_array()
            .ok_or_else(invalid_request)?;
        // Inspect only this publication's book history. Other entities cannot
        // supersede its head or authorize a catalog mutation.
        let book_ops: Vec<_> = operations
            .iter()
            .filter(|op| op["kind"] == "book" && op["bookId"].as_str() == Some(next.id.as_str()))
            .collect();
        let superseded: std::collections::HashSet<&str> = book_ops
            .iter()
            .filter_map(|op| op["parents"].as_array())
            .flatten()
            .filter_map(|parent| parent.as_str())
            .collect();
        let mut heads = book_ops
            .iter()
            .copied()
            .filter(|op| op["id"].as_str().is_some_and(|id| !superseded.contains(id)));
        let head = heads.next().ok_or_else(invalid_request)?;
        let next_value =
            serde_json::json!({"title":next.title,"author":next.author,"filename":next.filename});
        if heads.next().is_some() || head["id"] != candidate || head["value"] != next_value {
            return Err(invalid_request());
        }
        if let Some(expected) = expected {
            let previous = previous
                .as_ref()
                .and_then(|v| v.as_str())
                .ok_or_else(storage_error)?;
            let expected_value = serde_json::json!({"title":expected.title,"author":expected.author,"filename":expected.filename});
            if !book_ops
                .iter()
                .any(|op| op["id"].as_str() == Some(previous) && op["value"] == expected_value)
            {
                return Err(invalid_request());
            }
            tx.execute(
                "UPDATE books SET title=?1,author=?2,filename=?3 WHERE id=?4",
                params![&next.title, &next.author, &next.filename, &next.id],
            )
            .map_err(db_error)?;
        } else if let Some(bytes) = bytes {
            if previous.is_some() {
                return Ok(false);
            }
            tx.execute(
                "INSERT INTO books (id,title,author,filename,data) VALUES (?1,?2,?3,?4,?5)",
                params![&next.id, &next.title, &next.author, &next.filename, bytes],
            )
            .map_err(db_error)?;
        }
        // The empty-outbox guard and write transaction ensure only our own echo
        // can exist here, including when metadata changes are staged by a trigger.
        tx.execute(
            "DELETE FROM sync_outbox WHERE kind='book' AND book_id=?1",
            [&next.id],
        )
        .map_err(db_error)?;
        tx.execute(
            "UPDATE sync_document SET revision=revision+1, document=?1 WHERE singleton=1",
            [document],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(true)
    }
}

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

/// Collapse every database diagnostic into one fixed code. The raw rusqlite
/// message can contain SQL, schema and file names and must never cross IPC.
fn db_error(_: rusqlite::Error) -> SyncError {
    storage_error()
}

#[tauri::command]
pub fn read_sync_snapshot(
    include_pending: bool,
    store: State<'_, ManagedSyncStore>,
) -> Result<SyncSnapshot, SyncError> {
    store
        .lock()
        .map_err(|_| storage_error())?
        .read(include_pending)
}

#[tauri::command]
pub fn commit_sync_snapshot(
    revision: i64,
    document: String,
    acknowledge: Option<i64>,
    store: State<'_, ManagedSyncStore>,
) -> Result<bool, SyncError> {
    store
        .lock()
        .map_err(|_| storage_error())?
        .commit(revision, &document, acknowledge)
}

#[tauri::command]
pub fn apply_sync_highlights(
    revision: i64,
    document: String,
    expected: Option<ReadingState>,
    next: ReadingState,
    store: State<'_, ManagedSyncStore>,
) -> Result<bool, SyncError> {
    store.lock().map_err(|_| storage_error())?.apply_highlights(
        revision,
        &document,
        expected.as_ref(),
        &next,
    )
}

#[tauri::command]
pub fn apply_sync_book_metadata(
    revision: i64,
    document: String,
    expected: BookMetadata,
    next: BookMetadata,
    store: State<'_, ManagedSyncStore>,
) -> Result<bool, SyncError> {
    store.lock().map_err(|_| storage_error())?.apply_book(
        revision,
        &document,
        Some(&expected),
        &next,
        None,
        None,
    )
}

/// Explicit live conflict resolution for an existing catalog row. The same
/// atomic transaction verifies the exact append and selected causal head.
#[tauri::command]
pub fn resolve_sync_book_conflict(
    revision: i64,
    document: String,
    expected: BookMetadata,
    next: BookMetadata,
    selected_id: String,
    store: State<'_, ManagedSyncStore>,
) -> Result<bool, SyncError> {
    store.lock().map_err(|_| storage_error())?.apply_book(
        revision,
        &document,
        Some(&expected),
        &next,
        None,
        Some(&selected_id),
    )
}

/// Journal-only resolution; never inserts or changes a local catalog row.
#[tauri::command]
pub fn resolve_sync_remote_book_conflict(
    revision: i64,
    document: String,
    book_id: String,
    candidate_id: String,
    selected_id: String,
    choice: ResolutionChoice,
    store: State<'_, ManagedSyncStore>,
) -> Result<bool, SyncError> {
    store
        .lock()
        .map_err(|_| storage_error())?
        .resolve_remote_book(
            revision,
            &document,
            &book_id,
            &candidate_id,
            &selected_id,
            choice,
        )
}

/// Accept only bounded binary IPC; the shared transaction verifies the digest
/// before acquiring its SQLite write transaction.
#[tauri::command]
pub fn insert_sync_book(
    revision: i64,
    document: String,
    next: BookMetadata,
    encoded: String,
    store: State<'_, ManagedSyncStore>,
) -> Result<bool, SyncError> {
    if encoded.len() > MAX_BOOK_BYTES.div_ceil(3) * 4 {
        return Err(invalid_request());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid_request())?;
    store.lock().map_err(|_| storage_error())?.apply_book(
        revision,
        &document,
        None,
        &next,
        Some(&bytes),
        None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    const DOC: &str = r#"{"version":1,"journal":{"version":1,"operations":[]}}"#;

    fn store() -> SyncStore {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(
            "CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT, author TEXT, filename TEXT, data BLOB);
             CREATE TABLE reading_states (book_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
             INSERT INTO books VALUES ('book','Title','Author','book.epub',X'00');"
        ).unwrap();
        SyncStore::initialize(connection).unwrap()
    }

    #[test]
    fn backfills_existing_data_and_acknowledges_only_once() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        let pending = initial.pending.unwrap();
        assert_eq!(pending.kind, "book");
        assert!(!pending.payload.contains("data"));
        assert!(store
            .commit(initial.revision, DOC, Some(pending.sequence))
            .unwrap());
        assert!(!store.commit(initial.revision, DOC, None).unwrap());
        assert!(store.read(true).unwrap().pending.is_none());
        let mut reopened = SyncStore::initialize(store.0).unwrap();
        assert!(reopened.read(true).unwrap().pending.is_none());
    }

    #[test]
    fn captures_state_with_transaction_and_preserves_newer_outbox_row() {
        let mut store = store();
        let first = store.read(true).unwrap();
        store
            .commit(first.revision, DOC, Some(first.pending.unwrap().sequence))
            .unwrap();
        store
            .0
            .execute("INSERT INTO reading_states VALUES ('book','first')", [])
            .unwrap();
        let snapshot = store.read(true).unwrap();
        let pending = snapshot.pending.unwrap();
        store
            .0
            .execute(
                "UPDATE reading_states SET payload = 'second' WHERE book_id = 'book'",
                [],
            )
            .unwrap();
        assert!(store
            .commit(snapshot.revision, DOC, Some(pending.sequence))
            .unwrap());
        let newest = store.read(true).unwrap().pending.unwrap();
        assert_eq!(newest.payload, "second");
        assert!(newest.sequence > pending.sequence);
        {
            let tx = store.0.transaction().unwrap();
            tx.execute(
                "UPDATE reading_states SET payload = 'rolled back' WHERE book_id = 'book'",
                [],
            )
            .unwrap();
        }
        assert_eq!(store.read(true).unwrap().pending.unwrap().payload, "second");
    }

    #[test]
    fn remote_highlights_commit_atomically_and_do_not_echo() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        store
            .commit(
                initial.revision,
                DOC,
                Some(initial.pending.unwrap().sequence),
            )
            .unwrap();
        let id = "a".repeat(64);
        store
            .0
            .execute(
                "INSERT INTO books VALUES (?1,'Title','Author','a.epub',X'00')",
                [&id],
            )
            .unwrap();
        let expected: ReadingState = serde_json::from_value(serde_json::json!({
            "id": id, "cfi": "epubcfi(/6/2)", "highlights": [], "wordsPerMinute": 225
        }))
        .unwrap();
        let mut next_json = serde_json::to_value(&expected).unwrap();
        next_json["highlights"] = serde_json::json!([{
            "id":"h", "cfi":"epubcfi(/6/2)", "section":0, "chapter":"One",
            "offset":0, "text":"Quote", "note":"Remote", "createdAt":"2026-12-09"
        }]);
        let next: ReadingState = serde_json::from_value(next_json).unwrap();
        store
            .0
            .execute(
                "INSERT INTO reading_states VALUES (?1,?2)",
                params![&id, encode(&expected).unwrap()],
            )
            .unwrap();
        let base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[]},"observed":{}}).to_string();
        let mut proposed: serde_json::Value = serde_json::from_str(&base).unwrap();
        proposed["observed"][format!("{}/highlight/h", id)] = serde_json::json!("remote-version");
        let proposed = proposed.to_string();
        let pending = store.read(true).unwrap();
        assert!(!store
            .apply_highlights(pending.revision, &proposed, Some(&expected), &next)
            .unwrap());
        for _ in 0..2 {
            let snapshot = store.read(true).unwrap();
            assert!(store
                .commit(
                    snapshot.revision,
                    &base,
                    Some(snapshot.pending.unwrap().sequence)
                )
                .unwrap());
        }
        let revision = store.read(true).unwrap().revision;
        assert!(!store
            .apply_highlights(revision - 1, &proposed, Some(&expected), &next)
            .unwrap());
        assert!(!store
            .apply_highlights(revision, &proposed, Some(&next), &next)
            .unwrap());
        let mut wrong = next.clone();
        wrong.words_per_minute = 300;
        assert!(store
            .apply_highlights(revision, &proposed, Some(&expected), &wrong)
            .is_err());
        assert_eq!(store.read(true).unwrap().revision, revision);
        // Force failure after writing the reader state and removing the echo.
        // Dropping the failed transaction must roll all of those writes back.
        store.0.execute_batch("CREATE TRIGGER reject_sync_document BEFORE UPDATE ON sync_document BEGIN SELECT RAISE(ABORT, 'test rollback'); END;").unwrap();
        assert!(store
            .apply_highlights(revision, &proposed, Some(&expected), &next)
            .is_err());
        let rollback = store.read(true).unwrap();
        assert_eq!(rollback.revision, revision);
        assert_eq!(rollback.document.as_deref(), Some(base.as_str()));
        assert!(rollback.pending.is_none());
        let payload: String = store
            .0
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id=?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<ReadingState>(&payload).unwrap(),
            expected
        );
        store
            .0
            .execute_batch("DROP TRIGGER reject_sync_document")
            .unwrap();
        assert!(store
            .apply_highlights(revision, &proposed, Some(&expected), &next)
            .unwrap());
        let after = store.read(true).unwrap();
        assert_eq!(after.revision, revision + 1);
        assert_eq!(after.document.as_deref(), Some(proposed.as_str()));
        assert!(after.pending.is_none());
        let stored: String = store
            .0
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id=?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(serde_json::from_str::<ReadingState>(&stored).unwrap(), next);
        assert!(!store
            .apply_highlights(revision, &proposed, Some(&expected), &next)
            .unwrap());
        // Ordinary local edits still stage a new snapshot after remote application.
        store
            .0
            .execute(
                "UPDATE reading_states SET payload=?1 WHERE book_id=?2",
                params![encode(&expected).unwrap(), &id],
            )
            .unwrap();
        assert!(store.read(true).unwrap().pending.is_some());
    }

    #[test]
    fn remote_highlights_create_only_a_missing_state_without_echo() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        store
            .commit(
                initial.revision,
                DOC,
                Some(initial.pending.unwrap().sequence),
            )
            .unwrap();
        let id = "b".repeat(64);
        let next: ReadingState = serde_json::from_value(serde_json::json!({
            "id": id, "cfi": null, "wordsPerMinute": 225, "highlights": [{
                "id":"h", "cfi":"epubcfi(/6/2)", "section":0, "chapter":"One",
                "offset":0, "text":"Quote", "note":"Remote", "createdAt":"2026-12-09"
            }]
        }))
        .unwrap();
        let base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[]},"observed":{}}).to_string();
        let mut proposed: serde_json::Value = serde_json::from_str(&base).unwrap();
        proposed["observed"][format!("{}/highlight/h", id)] = serde_json::json!("remote-version");
        let proposed = proposed.to_string();
        let revision = store.read(true).unwrap().revision;
        assert!(store.commit(revision, &base, None).unwrap());
        assert!(!store
            .apply_highlights(revision + 1, &proposed, None, &next)
            .unwrap());
        store
            .0
            .execute(
                "INSERT INTO books VALUES (?1,'Title','Author','b.epub',X'00')",
                [&id],
            )
            .unwrap();
        let pending = store.read(true).unwrap();
        assert!(!store
            .apply_highlights(pending.revision, &proposed, None, &next)
            .unwrap());
        assert!(store
            .commit(
                pending.revision,
                &base,
                Some(pending.pending.unwrap().sequence)
            )
            .unwrap());
        let revision = store.read(true).unwrap().revision;
        let mut invalid = next.clone();
        invalid.cfi = Some("epubcfi(/6/4)".into());
        assert!(store
            .apply_highlights(revision, &proposed, None, &invalid)
            .is_err());
        assert!(store
            .apply_highlights(revision, &proposed, None, &next)
            .unwrap());
        let stored: String = store
            .0
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id=?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(serde_json::from_str::<ReadingState>(&stored).unwrap(), next);
        let after = store.read(true).unwrap();
        assert!(after.pending.is_none());
        assert_eq!(after.revision, revision + 1);
        assert!(!store
            .apply_highlights(after.revision, &proposed, None, &next)
            .unwrap());
    }

    #[test]
    fn remote_metadata_guards_catalog_and_preserves_bytes_and_local_edits() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        store
            .commit(
                initial.revision,
                DOC,
                Some(initial.pending.unwrap().sequence),
            )
            .unwrap();
        let id = "c".repeat(64);
        let expected = BookMetadata {
            id: id.clone(),
            title: "Title".into(),
            author: "Author".into(),
            filename: "a.epub".into(),
        };
        let mut next = expected.clone();
        next.title = "Remote".into();
        store
            .0
            .execute(
                "INSERT INTO books VALUES (?1,'Title','Author','a.epub',X'0102')",
                [&id],
            )
            .unwrap();
        let key = format!("{}/book", id);
        let mut base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[
            {"id":"old","kind":"book","bookId":id,"parents":[],"value":{"title":"Title","author":"Author","filename":"a.epub"}},
            {"id":"new","kind":"book","bookId":id,"parents":["old"],"value":{"title":"Remote","author":"Author","filename":"a.epub"}}
        ]},"observed":{}});
        base["observed"][&key] = serde_json::json!("old");
        let mut proposed = base.clone();
        proposed["observed"][&key] = serde_json::json!("new");
        let pending = store.read(true).unwrap();
        assert!(!store
            .apply_book(
                pending.revision,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                None
            )
            .unwrap());
        assert!(store
            .commit(
                pending.revision,
                &base.to_string(),
                Some(pending.pending.unwrap().sequence)
            )
            .unwrap());
        let revision = store.read(true).unwrap().revision;
        assert!(!store
            .apply_book(
                revision - 1,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                None
            )
            .unwrap());
        assert!(!store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&next),
                &next,
                None,
                None
            )
            .unwrap());
        let mut invalid = next.clone();
        invalid.title = "Wrong".into();
        assert!(store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&expected),
                &invalid,
                None,
                None
            )
            .is_err());
        store.0.execute_batch("CREATE TRIGGER reject_sync_document BEFORE UPDATE ON sync_document BEGIN SELECT RAISE(ABORT, 'test rollback'); END;").unwrap();
        assert!(store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                None
            )
            .is_err());
        let title: String = store
            .0
            .query_row("SELECT title FROM books WHERE id=?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(title, "Title");
        assert!(store.read(true).unwrap().pending.is_none());
        assert_eq!(store.read(true).unwrap().revision, revision);
        store
            .0
            .execute_batch("DROP TRIGGER reject_sync_document")
            .unwrap();
        assert!(store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                None
            )
            .unwrap());
        let (title, bytes): (String, Vec<u8>) = store
            .0
            .query_row("SELECT title,data FROM books WHERE id=?1", [&id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(title, "Remote");
        assert_eq!(bytes, vec![1, 2]);
        let after = store.read(true).unwrap();
        assert_eq!(after.revision, revision + 1);
        assert_eq!(
            after.document.as_deref(),
            Some(proposed.to_string().as_str())
        );
        assert!(after.pending.is_none());
        assert!(!store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                None
            )
            .unwrap());
        store
            .0
            .execute("UPDATE books SET title='Local' WHERE id=?1", [&id])
            .unwrap();
        assert_eq!(store.read(true).unwrap().pending.unwrap().kind, "book");
    }

    #[test]
    fn explicit_book_conflict_resolution_is_atomic_and_rejects_partial_review() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        store
            .commit(
                initial.revision,
                DOC,
                Some(initial.pending.unwrap().sequence),
            )
            .unwrap();
        let id = "c".repeat(64);
        let expected = BookMetadata {
            id: id.clone(),
            title: "Title".into(),
            author: "Author".into(),
            filename: "a.epub".into(),
        };
        let mut next = expected.clone();
        next.title = "Remote".into();
        store
            .0
            .execute(
                "INSERT INTO books VALUES (?1,'Title','Author','a.epub',X'0102')",
                [&id],
            )
            .unwrap();
        let key = format!("{}/book", id);
        let new_id = "00000000-0000-4000-8000-000000000003";
        let mut base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[
            {"id":"old","kind":"book","bookId":id,"parents":[],"value":{"title":"Title","author":"Author","filename":"a.epub"}},
            {"id":"remote","kind":"book","bookId":id,"parents":["old"],"value":{"title":"Remote","author":"Author","filename":"a.epub"}},
            {"id":"deleted","kind":"book","bookId":id,"parents":["old"],"value":null}
        ]},"observed":{}});
        base["observed"][&key] = serde_json::json!("old");
        let mut proposed = base.clone();
        proposed["observed"][&key] = serde_json::json!(new_id);
        proposed["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "id":new_id,"kind":"book","bookId":id,"parents":["deleted","remote"],
                "value":{"title":"Remote","author":"Author","filename":"a.epub"}
            }));
        let pending = store.read(true).unwrap();
        assert!(!store
            .apply_book(
                pending.revision,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                Some("remote")
            )
            .unwrap());
        assert!(store
            .commit(
                pending.revision,
                &base.to_string(),
                Some(pending.pending.unwrap().sequence)
            )
            .unwrap());
        let revision = store.read(true).unwrap().revision;
        let mut incomplete = proposed.clone();
        incomplete["journal"]["operations"][3]["parents"] = serde_json::json!(["remote"]);
        assert!(store
            .apply_book(
                revision,
                &incomplete.to_string(),
                Some(&expected),
                &next,
                None,
                Some("remote")
            )
            .is_err());
        assert!(store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                Some("deleted")
            )
            .is_err());
        assert!(store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                None
            )
            .is_err());
        assert!(!store
            .apply_book(
                revision - 1,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                Some("remote")
            )
            .unwrap());
        store.0.execute_batch("CREATE TRIGGER reject_sync_document BEFORE UPDATE ON sync_document BEGIN SELECT RAISE(ABORT, 'test rollback'); END;").unwrap();
        assert!(store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                Some("remote")
            )
            .is_err());
        let title: String = store
            .0
            .query_row("SELECT title FROM books WHERE id=?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(title, "Title");
        assert!(store.read(true).unwrap().pending.is_none());
        assert_eq!(store.read(true).unwrap().revision, revision);
        store
            .0
            .execute_batch("DROP TRIGGER reject_sync_document")
            .unwrap();
        assert!(store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&expected),
                &next,
                None,
                Some("remote")
            )
            .unwrap());
        let (title, bytes): (String, Vec<u8>) = store
            .0
            .query_row("SELECT title,data FROM books WHERE id=?1", [&id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(title, "Remote");
        assert_eq!(bytes, vec![1, 2]);
        let after = store.read(true).unwrap();
        assert_eq!(after.revision, revision + 1);
        assert_eq!(
            after.document.as_deref(),
            Some(proposed.to_string().as_str())
        );
        assert!(after.pending.is_none());
    }

    #[test]
    fn remote_only_resolution_preserves_absence_and_observations() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        let id = "d".repeat(64);
        let new_id = "00000000-0000-4000-8000-000000000003";
        let base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[
            {"id":"remote","kind":"book","bookId":id,"parents":[],"value":{"title":"Remote","author":"Author","filename":"a.epub"}},
            {"id":"deleted","kind":"book","bookId":id,"parents":[],"value":null}
        ]},"observed":{}});
        let mut proposed = base.clone();
        proposed["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "id":new_id,"kind":"book","bookId":id,"parents":["deleted","remote"],
                "value":{"title":"Remote","author":"Author","filename":"a.epub"}
            }));
        let document = proposed.to_string();
        assert!(!store
            .resolve_remote_book(
                initial.revision,
                &document,
                &id,
                new_id,
                "remote",
                ResolutionChoice::Live
            )
            .unwrap());
        assert!(store
            .commit(
                initial.revision,
                &base.to_string(),
                Some(initial.pending.unwrap().sequence)
            )
            .unwrap());
        let revision = store.read(true).unwrap().revision;
        assert!(!store
            .resolve_remote_book(
                revision - 1,
                &document,
                &id,
                new_id,
                "remote",
                ResolutionChoice::Live
            )
            .unwrap());
        assert!(store
            .resolve_remote_book(
                revision,
                &document,
                &id,
                new_id,
                "deleted",
                ResolutionChoice::Live
            )
            .is_err());
        let mut incomplete = proposed.clone();
        incomplete["journal"]["operations"][2]["parents"] = serde_json::json!(["remote"]);
        assert!(store
            .resolve_remote_book(
                revision,
                &incomplete.to_string(),
                &id,
                new_id,
                "remote",
                ResolutionChoice::Live
            )
            .is_err());
        let mut observed = proposed.clone();
        observed["observed"][format!("{}/book", id)] = serde_json::json!(new_id);
        assert!(store
            .resolve_remote_book(
                revision,
                &observed.to_string(),
                &id,
                new_id,
                "remote",
                ResolutionChoice::Live
            )
            .is_err());
        store.0.execute_batch("CREATE TRIGGER reject_sync_document BEFORE UPDATE ON sync_document BEGIN SELECT RAISE(ABORT, 'test rollback'); END;").unwrap();
        assert!(store
            .resolve_remote_book(
                revision,
                &document,
                &id,
                new_id,
                "remote",
                ResolutionChoice::Live
            )
            .is_err());
        assert_eq!(store.read(true).unwrap().revision, revision);
        store
            .0
            .execute_batch("DROP TRIGGER reject_sync_document")
            .unwrap();
        assert!(store
            .resolve_remote_book(
                revision,
                &document,
                &id,
                new_id,
                "remote",
                ResolutionChoice::Live
            )
            .unwrap());
        let exists: bool = store
            .0
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM books WHERE id=?1)",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!exists);
        let after = store.read(true).unwrap();
        assert_eq!(after.revision, revision + 1);
        assert_eq!(after.document.as_deref(), Some(document.as_str()));
        assert!(after.pending.is_none());
        assert!(!store
            .resolve_remote_book(
                revision,
                &document,
                &id,
                new_id,
                "remote",
                ResolutionChoice::Live
            )
            .unwrap());

        // A concurrent import may have been captured already; absence is still mandatory.
        store
            .0
            .execute(
                "INSERT INTO books VALUES (?1,'Local','Author','a.epub',X'00')",
                [&id],
            )
            .unwrap();
        let pending = store.read(true).unwrap();
        assert!(store
            .commit(
                pending.revision,
                &base.to_string(),
                Some(pending.pending.unwrap().sequence)
            )
            .unwrap());
        let current = store.read(true).unwrap();
        assert!(!store
            .resolve_remote_book(
                current.revision,
                &document,
                &id,
                new_id,
                "remote",
                ResolutionChoice::Live
            )
            .unwrap());
        assert_eq!(store.read(true).unwrap().revision, current.revision);
    }

    #[test]
    fn remote_only_tombstone_requires_explicit_deletion_and_exact_history() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        let id = "e".repeat(64);
        let candidate = "00000000-0000-4000-8000-000000000003";
        let base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[
            {"id":"live","kind":"book","bookId":id,"parents":[],"value":{"title":"Remote","author":"Author","filename":"a.epub"}},
            {"id":"deleted","kind":"book","bookId":id,"parents":[],"value":null}
        ]},"observed":{}});
        assert!(store
            .commit(
                initial.revision,
                &base.to_string(),
                Some(initial.pending.unwrap().sequence)
            )
            .unwrap());
        let revision = store.read(true).unwrap().revision;
        let mut proposed = base.clone();
        proposed["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "id":candidate,"kind":"book","bookId":id,"parents":["live","deleted"],"value":null
            }));
        let document = proposed.to_string();
        assert!(store
            .resolve_remote_book(
                revision,
                &document,
                &id,
                candidate,
                "deleted",
                ResolutionChoice::Live
            )
            .is_err());
        assert!(store
            .resolve_remote_book(
                revision,
                &document,
                &id,
                candidate,
                "live",
                ResolutionChoice::Deletion
            )
            .is_err());
        assert!(!store
            .resolve_remote_book(
                revision - 1,
                &document,
                &id,
                candidate,
                "deleted",
                ResolutionChoice::Deletion
            )
            .unwrap());
        let mut incomplete = proposed.clone();
        incomplete["journal"]["operations"][2]["parents"] = serde_json::json!(["deleted"]);
        assert!(store
            .resolve_remote_book(
                revision,
                &incomplete.to_string(),
                &id,
                candidate,
                "deleted",
                ResolutionChoice::Deletion
            )
            .is_err());
        let mut missing = proposed.clone();
        let added = missing["journal"]["operations"][2].as_object_mut().unwrap();
        added.remove("value");
        added.insert("unrelated".into(), serde_json::Value::Null);
        assert!(store
            .resolve_remote_book(
                revision,
                &missing.to_string(),
                &id,
                candidate,
                "deleted",
                ResolutionChoice::Deletion
            )
            .is_err());
        let mut observed = proposed.clone();
        observed["observed"][format!("{}/book", id)] = serde_json::json!(candidate);
        assert!(store
            .resolve_remote_book(
                revision,
                &observed.to_string(),
                &id,
                candidate,
                "deleted",
                ResolutionChoice::Deletion
            )
            .is_err());
        assert_eq!(
            store.read(true).unwrap().document.as_deref(),
            Some(base.to_string().as_str())
        );
        assert!(store
            .resolve_remote_book(
                revision,
                &document,
                &id,
                candidate,
                "deleted",
                ResolutionChoice::Deletion
            )
            .unwrap());
        let after = store.read(true).unwrap();
        assert_eq!(after.revision, revision + 1);
        assert_eq!(after.document.as_deref(), Some(document.as_str()));
        assert!(after.pending.is_none());
        let exists: bool = store
            .0
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM books WHERE id=?1)",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!exists);
    }

    #[test]
    fn selected_remote_book_insertion_is_atomic_and_never_replaces_local_bytes() {
        use sha2::{Digest, Sha256};
        let mut store = store();
        let initial = store.read(true).unwrap();
        let bytes = b"fixture bytes";
        let id = format!("{:x}", Sha256::digest(bytes));
        let next = BookMetadata {
            id: id.clone(),
            title: "Remote".into(),
            author: "Author".into(),
            filename: "a.epub".into(),
        };
        let key = format!("{}/book", id);
        let base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[
            {"id":"remote","kind":"book","bookId":id,"parents":[],"value":{"title":"Remote","author":"Author","filename":"a.epub"}}
        ]},"observed":{}});
        let mut proposed = base.clone();
        proposed["observed"][&key] = serde_json::json!("remote");
        let document = proposed.to_string();
        assert!(!store
            .apply_book(initial.revision, &document, None, &next, Some(bytes), None)
            .unwrap());
        assert!(store
            .commit(
                initial.revision,
                &base.to_string(),
                Some(initial.pending.unwrap().sequence)
            )
            .unwrap());
        let revision = store.read(true).unwrap().revision;
        assert!(!store
            .apply_book(revision - 1, &document, None, &next, Some(bytes), None)
            .unwrap());
        assert!(store
            .apply_book(revision, &document, None, &next, Some(b"wrong"), None)
            .is_err());
        let mut invalid = next.clone();
        invalid.title = "Wrong".into();
        assert!(store
            .apply_book(revision, &document, None, &invalid, Some(bytes), None)
            .is_err());
        store.0.execute_batch("CREATE TRIGGER reject_sync_document BEFORE UPDATE ON sync_document BEGIN SELECT RAISE(ABORT, 'test rollback'); END;").unwrap();
        assert!(store
            .apply_book(revision, &document, None, &next, Some(bytes), None)
            .is_err());
        let exists: bool = store
            .0
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM books WHERE id=?1)",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!exists);
        assert!(store.read(true).unwrap().pending.is_none());
        assert_eq!(store.read(true).unwrap().revision, revision);
        store
            .0
            .execute_batch("DROP TRIGGER reject_sync_document")
            .unwrap();
        assert!(store
            .apply_book(revision, &document, None, &next, Some(bytes), None)
            .unwrap());
        let stored: Vec<u8> = store
            .0
            .query_row("SELECT data FROM books WHERE id=?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(stored, bytes);
        let after = store.read(true).unwrap();
        assert_eq!(after.revision, revision + 1);
        assert_eq!(after.document.as_deref(), Some(document.as_str()));
        assert!(after.pending.is_none());
        assert!(!store
            .apply_book(after.revision, &document, None, &next, Some(bytes), None)
            .unwrap());
        // A missing catalog row with an existing observation is not permission
        // to undo a deliberate eviction.
        store
            .0
            .execute("DELETE FROM books WHERE id=?1", [&id])
            .unwrap();
        assert!(store
            .apply_book(after.revision, &document, None, &next, Some(bytes), None)
            .is_err());
        assert!(store.read(true).unwrap().pending.is_none());
    }

    #[test]
    fn failed_commit_does_not_consume_pending_data() {
        let mut store = store();
        let snapshot = store.read(true).unwrap();
        let seq = snapshot.pending.unwrap().sequence;
        assert!(store
            .commit(snapshot.revision, "invalid", Some(seq))
            .is_err());
        assert_eq!(store.read(true).unwrap().pending.unwrap().sequence, seq);
    }

    fn typed(code: SyncErrorCode) -> SyncError {
        SyncError::new(code)
    }

    #[test]
    fn locked_database_failures_are_fixed_typed_and_sanitized() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sync.sqlite");
        let connection = Connection::open(&path).unwrap();
        connection.execute_batch(
            "CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT, author TEXT, filename TEXT, data BLOB);
             CREATE TABLE reading_states (book_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
             INSERT INTO books VALUES ('book','Title','Author','book.epub',X'00');"
        ).unwrap();
        let mut store = SyncStore::initialize(connection).unwrap();
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN EXCLUSIVE").unwrap();
        store.0.busy_timeout(Duration::ZERO).unwrap();

        let read_error = store.read(true).err().expect("locked read must fail");
        assert_eq!(read_error, typed(SyncErrorCode::StorageError));
        assert_eq!(store.commit(0, DOC, None).err().unwrap(), read_error);
        assert_eq!(store.read(true).err().unwrap(), read_error);

        let serialized = serde_json::to_string(&read_error).unwrap();
        assert_eq!(
            serialized,
            r#"{"code":"storage-error","message":"The synchronization state could not be stored."}"#
        );
        for leaked in [
            "SELECT",
            "sync_document",
            "sqlite",
            "locked",
            path.to_str().unwrap(),
        ] {
            assert!(
                !serialized.contains(leaked),
                "leaked {leaked}: {serialized}"
            );
        }

        blocker.execute_batch("ROLLBACK").unwrap();
        drop(blocker);
        assert!(store.read(true).is_ok());
    }

    #[test]
    fn malformed_or_oversized_commits_are_invalid_requests_and_leave_rows_untouched() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        let sequence = initial.pending.as_ref().unwrap().sequence;
        let oversized = "x".repeat(MAX_DOCUMENT_BYTES + 1);
        let first = store
            .commit(-1, DOC, None)
            .err()
            .expect("negative revision");
        for error in [
            first,
            store
                .commit(9_007_199_254_740_991, DOC, None)
                .err()
                .unwrap(),
            store.commit(initial.revision, DOC, Some(0)).err().unwrap(),
            store
                .commit(initial.revision, "not json", None)
                .err()
                .unwrap(),
            store
                .commit(initial.revision, r#"{"version":2}"#, None)
                .err()
                .unwrap(),
            store
                .commit(initial.revision, &oversized, None)
                .err()
                .unwrap(),
        ] {
            assert_eq!(error, typed(SyncErrorCode::InvalidRequest));
        }
        assert_eq!(store.commit(-1, DOC, None).err().unwrap(), first);

        let unchanged = store.read(true).unwrap();
        assert_eq!(unchanged.revision, initial.revision);
        assert_eq!(unchanged.document, initial.document);
        assert_eq!(unchanged.pending.unwrap().sequence, sequence);
    }

    #[test]
    fn pending_transport_bound_fails_as_invalid_request() {
        let mut store = store();
        let sequence = store.read(true).unwrap().pending.unwrap().sequence;
        store
            .0
            .execute(
                "UPDATE sync_outbox SET payload=?1 WHERE sequence=?2",
                params!["x".repeat(MAX_PENDING_BYTES), sequence],
            )
            .unwrap();
        assert!(store.read(true).is_ok());
        store
            .0
            .execute(
                "UPDATE sync_outbox SET payload=?1 WHERE sequence=?2",
                params!["x".repeat(MAX_PENDING_BYTES + 1), sequence],
            )
            .unwrap();
        let error = store.read(true).err().expect("oversized pending must fail");
        assert_eq!(error, typed(SyncErrorCode::InvalidRequest));
        // The journal itself remains readable without the oversized pending row.
        assert!(store.read(false).is_ok());
    }

    #[test]
    fn cas_false_and_successful_shapes_are_unchanged() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        let json = serde_json::to_value(&initial).unwrap();
        assert!(json.get("revision").is_some());
        assert!(json.get("document").is_some());
        let pending = json["pending"].as_object().unwrap();
        for key in ["sequence", "kind", "bookId", "payload", "capturedAt"] {
            assert!(pending.contains_key(key), "missing {key}");
        }

        let sequence = initial.pending.as_ref().unwrap().sequence;
        assert!(store.commit(initial.revision, DOC, Some(sequence)).unwrap());
        assert!(!store.commit(initial.revision, DOC, None).unwrap());

        let after = store.read(true).unwrap();
        assert_eq!(after.revision, initial.revision + 1);
        assert_eq!(after.document.as_deref(), Some(DOC));
        assert!(after.pending.is_none());
    }

    #[test]
    fn projection_invalid_requests_are_typed() {
        let mut store = store();
        let state: ReadingState = serde_json::from_value(serde_json::json!({
            "id": "a".repeat(64), "cfi": null, "highlights": [], "wordsPerMinute": 225
        }))
        .unwrap();
        let invalid = typed(SyncErrorCode::InvalidRequest);
        assert_eq!(
            store.apply_highlights(-1, DOC, None, &state).err().unwrap(),
            invalid
        );
        let mut unbounded = state.clone();
        unbounded.id = "short".into();
        assert_eq!(
            store
                .apply_highlights(0, DOC, None, &unbounded)
                .err()
                .unwrap(),
            invalid
        );
        let book = BookMetadata {
            id: "short".into(),
            title: "Title".into(),
            author: "Author".into(),
            filename: "a.epub".into(),
        };
        assert_eq!(
            store
                .apply_book(0, DOC, None, &book, None, None)
                .err()
                .unwrap(),
            invalid
        );
        assert_eq!(
            store
                .resolve_remote_book(0, DOC, "short", "a", "b", ResolutionChoice::Live)
                .err()
                .unwrap(),
            invalid
        );
    }
}
