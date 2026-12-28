/* SPDX-License-Identifier: MPL-2.0 */
use crate::book_conflict::{valid_resolution, ResolutionChoice};
use crate::content_store::{
    self, ContentAvailability, ContentOrigin, ContentWriteError, Recoverability,
};
use crate::journal_catalog;
use crate::library_store::{BookMetadata, MAX_BOOK_BYTES};
use crate::materialization_store::{is_v1_book_value, is_v2_book_value};
use crate::reader_lease::WindowId;
use crate::reading_store::{encode, ReadingState};
use crate::sync_http::{SyncError, SyncErrorCode};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::State;

const MAX_DOCUMENT_BYTES: usize = 12 * 1024 * 1024;
const MAX_PENDING_BYTES: usize = 8 * 1024 * 1024;
/// Largest revision or generation that round-trips through a JavaScript number.
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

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

/// Content availability exposed on one materialization catalog entry.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum CatalogAvailability {
    Present {
        generation: i64,
        #[serde(rename = "byteLength")]
        byte_length: i64,
    },
    Absent {
        generation: i64,
    },
}

/// Provider-scoped recoverability label derived from current evidence and scope.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum CatalogRecoverability {
    Verified {
        #[serde(rename = "evidenceId")]
        evidence_id: String,
    },
    Missing,
    Stale,
}

/// One catalog entry with independent metadata, availability and visibility.
#[derive(Debug, PartialEq, Serialize)]
pub struct CatalogItem {
    metadata: BookMetadata,
    content: CatalogAvailability,
    /// Retained across eviction: an absent `import` was the only known copy.
    origin: ContentOrigin,
    removed: bool,
    recoverability: CatalogRecoverability,
}

/// Materialization catalog snapshot; never contains publication bytes or notes.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogReply {
    revision: i64,
    pending_capture: bool,
    items: Vec<CatalogItem>,
}

pub struct SyncStore(Connection);
pub type ManagedSyncStore = Mutex<SyncStore>;

impl SyncStore {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::initialize(Connection::open(path)?)
    }

    fn initialize(mut connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(Duration::from_secs(5))?;
        // The versioned content migration creates or upgrades the shared schema
        // (including sync tables/triggers) before this store serves requests.
        content_store::migrate(&mut connection)?;
        crate::catalog_schema::migrate(&mut connection)?;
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
                        || state.fraction != next.fraction
                }
                None => {
                    next.cfi.is_some() || next.words_per_minute != 225 || next.fraction.is_some()
                }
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
        let current: Option<(bool, Option<String>)> = tx
            .query_row(
                "SELECT b.removed, s.payload FROM books b
                 LEFT JOIN reading_states s ON b.id=s.book_id WHERE b.id=?1",
                [&next.id],
                |row| Ok((row.get::<_, i64>(0)? != 0, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let current_payload = match current {
            None => return Ok(false),
            Some((true, _)) => return Err(invalid_request()),
            Some((false, payload)) => payload,
        };
        match (current_payload, expected) {
            (Some(payload), Some(state)) => {
                let persisted = ReadingState::from_stored(&payload).map_err(|_| storage_error())?;
                if &persisted != state {
                    return Ok(false);
                }
            }
            (None, None) => {}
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
        let pending: bool = tx
            .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
                row.get(0)
            })
            .map_err(db_error)?;
        if actual_revision != revision || pending {
            return Ok(false);
        }
        let removed: Option<bool> = tx
            .query_row("SELECT removed FROM books WHERE id=?1", [book_id], |row| {
                row.get::<_, i64>(0).map(|value| value != 0)
            })
            .optional()
            .map_err(db_error)?;
        if removed == Some(true) {
            return Err(invalid_request());
        }
        if removed.is_some() {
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
        let current: Option<(BookMetadata, bool)> = tx
            .query_row(
                "SELECT id,title,author,filename,removed FROM books WHERE id=?1",
                [&next.id],
                |row| {
                    Ok((
                        BookMetadata {
                            id: row.get(0)?,
                            title: row.get(1)?,
                            author: row.get(2)?,
                            filename: row.get(3)?,
                        },
                        row.get::<_, i64>(4)? != 0,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        if current.as_ref().is_some_and(|(_, removed)| *removed) {
            return Err(invalid_request());
        }
        let current = current.map(|(metadata, _)| metadata);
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
            // A download changes observations only. A book the journal has never seen
            // may also author its one root operation, in this same transaction.
            None => {
                original == proposed
                    || (bytes.is_some()
                        && authors_only_root(&original, &proposed, &next.id, &candidate))
            }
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
        if heads.next().is_some()
            || head["id"] != candidate
            || !book_value_matches(&head["value"], next)
        {
            return Err(invalid_request());
        }
        if let Some(expected) = expected {
            let previous = previous
                .as_ref()
                .and_then(|v| v.as_str())
                .ok_or_else(storage_error)?;
            if !book_ops.iter().any(|op| {
                op["id"].as_str() == Some(previous) && book_value_matches(&op["value"], expected)
            }) {
                return Err(invalid_request());
            }
            journal_catalog::project(&tx, &next.id, &head["value"]).map_err(db_error)?;
            tx.execute(
                "UPDATE books SET title=?1,author=?2,filename=?3 WHERE id=?4",
                params![&next.title, &next.author, &next.filename, &next.id],
            )
            .map_err(db_error)?;
            if content_store::read_expected_content(&tx, &next.id)
                .map_err(db_error)?
                .is_none()
            {
                content_store::create_absent_content(&tx, &next.id).map_err(content_write_error)?;
            }
        } else if let Some(bytes) = bytes {
            if previous.is_some() {
                return Ok(false);
            }
            if content_store::read_expected_content(&tx, &next.id)
                .map_err(db_error)?
                .is_some()
            {
                return Ok(false);
            }
            tx.execute(
                "INSERT INTO books (id,title,author,filename) VALUES (?1,?2,?3,?4)",
                params![&next.id, &next.title, &next.author, &next.filename],
            )
            .map_err(db_error)?;
            journal_catalog::project(&tx, &next.id, &head["value"]).map_err(db_error)?;
            content_store::install_content(&tx, &next.id, None, bytes, ContentOrigin::Import)
                .map_err(content_write_error)?;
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

    /// List catalog metadata, content availability, visibility and
    /// provider-scoped recoverability without selecting publication BLOBs or
    /// reading-state note text. Journal-only tombstones without a metadata row
    /// are intentionally absent.
    fn list_catalog(&mut self) -> Result<CatalogReply, SyncError> {
        let tx = self.0.transaction().map_err(db_error)?;
        let revision: i64 = tx
            .query_row(
                "SELECT revision FROM sync_document WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !(0..=MAX_SAFE_INTEGER).contains(&revision) {
            return Err(storage_error());
        }
        let pending_capture: bool = tx
            .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
                row.get(0)
            })
            .map_err(db_error)?;
        let rows: Vec<(BookMetadata, bool)> = {
            let mut statement = tx
                .prepare(
                    "SELECT id, title, author, filename, removed
                     FROM books ORDER BY title COLLATE NOCASE, id",
                )
                .map_err(db_error)?;
            let mapped = statement
                .query_map([], |row| {
                    Ok((
                        BookMetadata {
                            id: row.get(0)?,
                            title: row.get(1)?,
                            author: row.get(2)?,
                            filename: row.get(3)?,
                        },
                        row.get::<_, i64>(4)? != 0,
                    ))
                })
                .map_err(db_error)?;
            mapped
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db_error)?
        };
        let mut items = Vec::with_capacity(rows.len());
        for (metadata, removed) in rows {
            metadata.validate().map_err(|_| storage_error())?;
            let content = content_store::read_content_state(&tx, &metadata.id)
                .map_err(db_error)?
                .ok_or_else(storage_error)?;
            let recoverability = content_store::classify_recoverability(&tx, &metadata.id, None)
                .map_err(db_error)?;
            items.push(CatalogItem {
                metadata,
                content: catalog_availability(content.availability)?,
                origin: content.origin,
                removed,
                recoverability: catalog_recoverability(recoverability)?,
            });
        }
        tx.commit().map_err(db_error)?;
        Ok(CatalogReply {
            revision,
            pending_capture,
            items,
        })
    }
}

fn content_write_error(error: ContentWriteError) -> SyncError {
    match error {
        ContentWriteError::InvalidContent => invalid_request(),
        _ => storage_error(),
    }
}

fn catalog_availability(
    availability: ContentAvailability,
) -> Result<CatalogAvailability, SyncError> {
    match availability {
        ContentAvailability::Present {
            generation,
            byte_length,
        } => {
            let max_bytes = i64::try_from(MAX_BOOK_BYTES).map_err(|_| storage_error())?;
            if !(0..=MAX_SAFE_INTEGER).contains(&generation)
                || !(1..=max_bytes).contains(&byte_length)
            {
                return Err(storage_error());
            }
            Ok(CatalogAvailability::Present {
                generation,
                byte_length,
            })
        }
        ContentAvailability::Absent { generation } => {
            if !(0..=MAX_SAFE_INTEGER).contains(&generation) {
                return Err(storage_error());
            }
            Ok(CatalogAvailability::Absent { generation })
        }
    }
}

fn valid_uuid(raw: &str) -> bool {
    raw.len() == 36
        && raw.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte),
        })
}

fn catalog_recoverability(
    recoverability: Recoverability,
) -> Result<CatalogRecoverability, SyncError> {
    match recoverability {
        Recoverability::Verified { evidence_id } => {
            if !valid_uuid(&evidence_id) {
                return Err(storage_error());
            }
            Ok(CatalogRecoverability::Verified { evidence_id })
        }
        Recoverability::EvidenceStale => Ok(CatalogRecoverability::Stale),
        Recoverability::OnlyKnownCopy | Recoverability::NotRecoverable => {
            Ok(CatalogRecoverability::Missing)
        }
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

fn catalog_command(
    input: &serde_json::Value,
    store: &mut SyncStore,
) -> Result<CatalogReply, SyncError> {
    if !input.as_object().is_some_and(|object| object.is_empty()) {
        return Err(invalid_request());
    }
    store.list_catalog()
}

/// List the materialization catalog without loading publication BLOBs or notes.
///
/// Only the trusted application window may read it.
#[tauri::command]
pub(crate) fn list_materialization_catalog<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    input: serde_json::Value,
    store: State<'_, ManagedSyncStore>,
) -> Result<CatalogReply, SyncError> {
    if !WindowId::from_webview(&webview).is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    let mut guard = store.lock().map_err(|_| storage_error())?;
    catalog_command(&input, &mut guard)
}

/// Whether `proposed` is `original` plus exactly one parentless book operation,
/// named `candidate`, for a book with no operation yet. Every other field and
/// operation must be unchanged; the caller checks the operation's value.
fn authors_only_root(
    original: &serde_json::Value,
    proposed: &serde_json::Value,
    book_id: &str,
    candidate: &serde_json::Value,
) -> bool {
    let is_this_book = |op: &serde_json::Value| op["kind"] == "book" && op["bookId"] == book_id;
    let mut rest = proposed.clone();
    let Some(operations) = rest["journal"]["operations"].as_array_mut() else {
        return false;
    };
    let Some(index) = operations.iter().position(|op| op["id"] == *candidate) else {
        return false;
    };
    let added = operations.remove(index);
    is_this_book(&added)
        && added["parents"].as_array().is_some_and(Vec::is_empty)
        && !operations.iter().any(is_this_book)
        && !operations.iter().any(|op| op["id"] == *candidate)
        && rest == *original
}

/// Whether a journal book value carries exactly this catalog record.
///
/// A v1 value has the three catalog keys; a v2 value carries the fifteen keys
/// of the enriched record (and may still carry the ignored `sources`), of which
/// only title, author and filename belong to the catalog row. Any other key set
/// is a malformed value. The key rule is the one the journal decoder applies.
fn book_value_matches(value: &serde_json::Value, record: &BookMetadata) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    (is_v1_book_value(object) || is_v2_book_value(object))
        && object.get("title").and_then(|v| v.as_str()) == Some(record.title.as_str())
        && object.get("author").and_then(|v| v.as_str()) == Some(record.author.as_str())
        && object.get("filename").and_then(|v| v.as_str()) == Some(record.filename.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    const DOC: &str = r#"{"version":1,"journal":{"version":1,"operations":[]}}"#;
    const LEGACY_BYTES: &[u8] = b"legacy publication bytes";
    const MAX_SAFE: i64 = 9_007_199_254_740_991;

    fn sha_hex(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    fn insert_present_book(
        connection: &Connection,
        id: &str,
        title: &str,
        author: &str,
        filename: &str,
        bytes: &[u8],
    ) {
        connection
            .execute(
                "INSERT INTO books (id,title,author,filename) VALUES (?1,?2,?3,?4)",
                params![id, title, author, filename],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO publication_content
                 (book_id, generation, status, origin, byte_length, data)
                 VALUES (?1, 0, 'present', 'import', ?2, ?3)",
                params![id, i64::try_from(bytes.len()).unwrap(), bytes],
            )
            .unwrap();
    }

    fn legacy_connection() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT, author TEXT, filename TEXT, data BLOB);
                 CREATE TABLE reading_states (book_id TEXT PRIMARY KEY, payload TEXT NOT NULL);",
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO books (id,title,author,filename,data)
                 VALUES (?1,'Title','Author','book.epub',?2)",
                params![sha_hex(LEGACY_BYTES), LEGACY_BYTES],
            )
            .unwrap();
        connection
    }

    fn store() -> SyncStore {
        SyncStore::initialize(legacy_connection()).unwrap()
    }

    fn fresh_store() -> SyncStore {
        SyncStore::initialize(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn insert_evidence(
        connection: &Connection,
        evidence_id: &str,
        book_id: &str,
        configuration_id: &str,
        epoch: i64,
        byte_length: i64,
    ) {
        connection
            .execute(
                "INSERT INTO content_recoverability
                 (evidence_id, book_id, configuration_id, verification_epoch,
                  fingerprint, byte_length, verified_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, '2026-12-14T00:00:00Z')",
                params![
                    evidence_id,
                    book_id,
                    configuration_id,
                    epoch,
                    book_id,
                    byte_length
                ],
            )
            .unwrap();
    }

    fn set_provider(
        connection: &Connection,
        configuration_id: &str,
        epoch: i64,
        active: i64,
        verification: &str,
    ) {
        connection.execute("DELETE FROM sync_provider", []).unwrap();
        connection
            .execute(
                "INSERT INTO sync_provider
                 (kind, destination, approved_at, verification, active,
                  configuration_id, content_verification_epoch)
                 VALUES ('webdav', '/minima', '2026-12-14T00:00:00Z', ?1, ?2, ?3, ?4)",
                params![verification, active, configuration_id, epoch],
            )
            .unwrap();
    }

    #[test]
    fn backfills_existing_data_and_acknowledges_only_once() {
        let mut store = store();
        let id = sha_hex(LEGACY_BYTES);
        let columns: Vec<String> = store
            .0
            .prepare("SELECT name FROM pragma_table_info('books')")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(!columns.iter().any(|column| column == "data"));
        let content: (String, String, i64, i64, Vec<u8>) = store
            .0
            .query_row(
                "SELECT status, origin, generation, byte_length, data
                 FROM publication_content WHERE book_id=?1",
                [&id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(content.0, "present");
        assert_eq!(content.1, "import");
        assert_eq!(content.2, 0);
        assert_eq!(content.3, i64::try_from(LEGACY_BYTES.len()).unwrap());
        assert_eq!(content.4, LEGACY_BYTES);
        let migrated: bool = store
            .0
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sync_migrations WHERE version=2)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(migrated);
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
        insert_present_book(&store.0, &id, "Title", "Author", "a.epub", &[0]);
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
    fn highlight_application_pins_the_fraction() {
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
        insert_present_book(&store.0, &id, "Title", "Author", "c.epub", &[0]);
        let state = |fraction: serde_json::Value| -> ReadingState {
            let mut value = serde_json::json!({
                "id": id, "cfi": null, "highlights": [], "wordsPerMinute": 225
            });
            if !fraction.is_null() {
                value["fraction"] = fraction;
            }
            serde_json::from_value(value).unwrap()
        };
        let expected = state(serde_json::json!(0.5));
        store
            .0
            .execute(
                "INSERT INTO reading_states VALUES (?1,?2)",
                params![&id, encode(&expected).unwrap()],
            )
            .unwrap();
        let base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[]},"observed":{}}).to_string();
        // One staged snapshot for the book, one for its state.
        for _ in 0..2 {
            let pending = store.read(true).unwrap();
            assert!(store
                .commit(
                    pending.revision,
                    &base,
                    Some(pending.pending.unwrap().sequence)
                )
                .unwrap());
        }
        let mut proposed: serde_json::Value = serde_json::from_str(&base).unwrap();
        proposed["observed"][format!("{}/highlight/h", id)] = serde_json::json!("remote-version");
        let proposed = proposed.to_string();
        let revision = store.read(true).unwrap().revision;
        for next in [
            state(serde_json::json!(0.6)),
            state(serde_json::Value::Null),
        ] {
            assert!(store
                .apply_highlights(revision, &proposed, Some(&expected), &next)
                .is_err());
        }
        assert!(store
            .apply_highlights(revision, &proposed, None, &expected)
            .is_err());
        let unchanged = store.read(true).unwrap();
        assert_eq!(unchanged.revision, revision);
        assert_eq!(unchanged.document.as_deref(), Some(base.as_str()));
        assert!(unchanged.pending.is_none());
        let payload: String = store
            .0
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id=?1",
                [&id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(payload, encode(&expected).unwrap());
        assert!(store
            .apply_highlights(revision, &proposed, Some(&expected), &expected)
            .unwrap());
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
        insert_present_book(&store.0, &id, "Title", "Author", "b.epub", &[0]);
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
        insert_present_book(&store.0, &id, "Title", "Author", "a.epub", &[1, 2]);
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
        let title: String = store
            .0
            .query_row("SELECT title FROM books WHERE id=?1", [&id], |r| r.get(0))
            .unwrap();
        let bytes: Vec<u8> = store
            .0
            .query_row(
                "SELECT data FROM publication_content WHERE book_id=?1",
                [&id],
                |r| r.get(0),
            )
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
        insert_present_book(&store.0, &id, "Title", "Author", "a.epub", &[1, 2]);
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
        let title: String = store
            .0
            .query_row("SELECT title FROM books WHERE id=?1", [&id], |r| r.get(0))
            .unwrap();
        let bytes: Vec<u8> = store
            .0
            .query_row(
                "SELECT data FROM publication_content WHERE book_id=?1",
                [&id],
                |r| r.get(0),
            )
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
        insert_present_book(&store.0, &id, "Local", "Author", "a.epub", &[0]);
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
        let stored: (String, String, i64, Vec<u8>) = store
            .0
            .query_row(
                "SELECT status, origin, generation, data
                 FROM publication_content WHERE book_id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(stored.0, "present");
        assert_eq!(stored.1, "import");
        assert_eq!(stored.2, 0);
        assert_eq!(stored.3, bytes);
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
    fn a_never_journalled_book_is_authored_and_inserted_in_one_transaction() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        let bytes = b"discovered bytes";
        let id = sha_hex(bytes);
        let next = BookMetadata {
            id: id.clone(),
            title: "Found".into(),
            author: "Author".into(),
            filename: "a.epub".into(),
        };
        let value = serde_json::json!({"title":"Found","author":"Author","filename":"a.epub"});
        let base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":2,"operations":[
            {"id":"other","kind":"book","bookId":"0".repeat(64),"parents":[],"value":null}
        ]},"observed":{}});
        assert!(store
            .commit(
                initial.revision,
                &base.to_string(),
                Some(initial.pending.unwrap().sequence)
            )
            .unwrap());
        let revision = store.read(true).unwrap().revision;
        let root = serde_json::json!(
            {"id":"new","kind":"book","bookId":id,"parents":[],"value":value});
        let mut proposed = base.clone();
        proposed["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(root.clone());
        proposed["observed"][format!("{id}/book")] = serde_json::json!("new");

        // Anything beyond exactly one root operation for this book is refused.
        let mut rewritten = proposed.clone();
        rewritten["journal"]["operations"][0]["id"] = serde_json::json!("forged");
        let mut dropped = proposed.clone();
        dropped["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .remove(0);
        let mut parented = proposed.clone();
        parented["journal"]["operations"][1]["parents"] = serde_json::json!(["other"]);
        let mut extra = proposed.clone();
        extra["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!(
                {"id":"more","kind":"book","bookId":"1".repeat(64),"parents":[],"value":null}));
        let mut moved = proposed.clone();
        moved["deviceId"] = serde_json::json!("another");
        let mut reused = proposed.clone();
        reused["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .insert(0, root.clone());
        reused["journal"]["operations"][1]["id"] = serde_json::json!("new");
        for document in [rewritten, dropped, parented, extra, moved, reused] {
            assert!(store
                .apply_book(
                    revision,
                    &document.to_string(),
                    None,
                    &next,
                    Some(bytes),
                    None
                )
                .is_err());
        }

        let document = proposed.to_string();
        assert!(store
            .apply_book(revision, &document, None, &next, Some(bytes), None)
            .unwrap());
        let after = store.read(true).unwrap();
        assert_eq!(after.document.as_deref(), Some(document.as_str()));
        assert!(after.pending.is_none());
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
        let mut store = SyncStore::initialize(connection).unwrap();
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN EXCLUSIVE").unwrap();
        store.0.busy_timeout(Duration::ZERO).unwrap();

        let read_error = store.read(true).err().expect("locked read must fail");
        assert_eq!(read_error, typed(SyncErrorCode::StorageError));
        assert_eq!(store.commit(0, DOC, None).err().unwrap(), read_error);
        assert_eq!(store.read(true).err().unwrap(), read_error);
        assert_eq!(
            store.list_catalog().err().unwrap(),
            typed(SyncErrorCode::StorageError)
        );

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

    #[test]
    fn empty_catalog_returns_named_envelope() {
        let mut store = fresh_store();
        let catalog = store.list_catalog().unwrap();
        assert_eq!(
            serde_json::to_value(catalog).unwrap(),
            serde_json::json!({"revision": 0, "pendingCapture": false, "items": []})
        );
        assert!(catalog_command(&serde_json::json!({}), &mut store).is_ok());
        for invalid in [serde_json::json!([]), serde_json::json!({"extra": true})] {
            assert_eq!(
                catalog_command(&invalid, &mut store).err().unwrap(),
                typed(SyncErrorCode::InvalidRequest)
            );
        }
    }

    #[test]
    fn catalog_lists_present_absent_removed_without_blobs_or_notes() {
        let mut store = fresh_store();
        store
            .0
            .execute_batch(include_str!("sync_provider_schema.sql"))
            .unwrap();
        let config = "c".repeat(32);
        set_provider(&store.0, &config, 3, 1, "verified");

        let present_bytes = b"present publication bytes";
        let present_id = sha_hex(present_bytes);
        insert_present_book(
            &store.0,
            &present_id,
            "Present Book",
            "Author",
            "present.epub",
            present_bytes,
        );
        store
            .0
            .execute(
                "UPDATE publication_content
                 SET generation = 1, origin = 'download' WHERE book_id = ?1",
                [&present_id],
            )
            .unwrap();
        insert_evidence(
            &store.0,
            "11111111-1111-4111-8111-111111111111",
            &present_id,
            &config,
            3,
            i64::try_from(present_bytes.len()).unwrap(),
        );

        let absent_id = "b".repeat(64);
        store
            .0
            .execute(
                "INSERT INTO books (id,title,author,filename)
                 VALUES (?1,'Absent Book','Author','absent.epub')",
                [&absent_id],
            )
            .unwrap();
        store
            .0
            .execute(
                "INSERT INTO publication_content
                 (book_id, generation, status, origin, byte_length, data)
                 VALUES (?1, 2, 'absent', 'download', NULL, NULL)",
                [&absent_id],
            )
            .unwrap();

        let removed_bytes = b"removed publication bytes";
        let removed_id = sha_hex(removed_bytes);
        insert_present_book(
            &store.0,
            &removed_id,
            "Removed Book",
            "Author",
            "removed.epub",
            removed_bytes,
        );
        store
            .0
            .execute("UPDATE books SET removed = 1 WHERE id = ?1", [&removed_id])
            .unwrap();
        insert_evidence(
            &store.0,
            "22222222-2222-4222-8222-222222222222",
            &removed_id,
            &config,
            2,
            i64::try_from(removed_bytes.len()).unwrap(),
        );

        let note_payload = serde_json::json!({
            "id": removed_id, "cfi": null, "wordsPerMinute": 225,
            "highlights": [{
                "id": "h", "cfi": "epubcfi(/6/2)", "section": 0, "chapter": "One",
                "offset": 0, "text": "Quote", "note": "SENTINEL-NOTE", "createdAt": "2026-12-14"
            }]
        })
        .to_string();
        store
            .0
            .execute(
                "INSERT INTO reading_states (book_id,payload) VALUES (?1,?2)",
                params![&removed_id, &note_payload],
            )
            .unwrap();
        store.0.execute("DELETE FROM sync_outbox", []).unwrap();

        let tombstone_only_id = "d".repeat(64);
        let document = serde_json::json!({
            "version": 1, "deviceId": "device",
            "journal": {"version": 1, "operations": [{
                "id": "remote-tombstone", "kind": "book", "bookId": tombstone_only_id,
                "parents": [], "value": null
            }]},
            "observed": {}
        })
        .to_string();
        store
            .0
            .execute(
                "UPDATE sync_document SET revision = 7, document = ?1 WHERE singleton = 1",
                [&document],
            )
            .unwrap();

        // Prove the catalog never selects publication bytes or note rows:
        // hide the BLOB column behind a metadata-only view and rename the
        // reading table while retaining both records for assertions.
        store
            .0
            .execute_batch(
                "ALTER TABLE publication_content RENAME TO publication_content_retained;
                 CREATE VIEW publication_content AS
                 SELECT book_id, generation, status, origin, byte_length
                 FROM publication_content_retained;
                 ALTER TABLE reading_states RENAME TO reading_states_retained;",
            )
            .unwrap();

        let catalog = store.list_catalog().unwrap();
        let serialized = serde_json::to_string(&catalog).unwrap();
        assert_eq!(
            serde_json::to_value(&catalog).unwrap(),
            serde_json::json!({
                "revision": 7,
                "pendingCapture": false,
                "items": [
                    {
                        "metadata": {
                            "id": absent_id,
                            "title": "Absent Book",
                            "author": "Author",
                            "filename": "absent.epub"
                        },
                        "content": {"kind": "absent", "generation": 2},
                        "origin": "download",
                        "removed": false,
                        "recoverability": {"kind": "missing"}
                    },
                    {
                        "metadata": {
                            "id": present_id,
                            "title": "Present Book",
                            "author": "Author",
                            "filename": "present.epub"
                        },
                        "content": {
                            "kind": "present",
                            "generation": 1,
                            "byteLength": present_bytes.len()
                        },
                        "origin": "download",
                        "removed": false,
                        "recoverability": {
                            "kind": "verified",
                            "evidenceId": "11111111-1111-4111-8111-111111111111"
                        }
                    },
                    {
                        "metadata": {
                            "id": removed_id,
                            "title": "Removed Book",
                            "author": "Author",
                            "filename": "removed.epub"
                        },
                        "content": {
                            "kind": "present",
                            "generation": 0,
                            "byteLength": removed_bytes.len()
                        },
                        "origin": "import",
                        "removed": true,
                        "recoverability": {"kind": "stale"}
                    }
                ]
            })
        );
        assert!(!serialized.contains("SENTINEL-NOTE"));
        assert!(!serialized.contains("publication bytes"));
        assert!(!serialized.contains(&tombstone_only_id));

        let retained: Vec<u8> = store
            .0
            .query_row(
                "SELECT data FROM publication_content_retained WHERE book_id = ?1",
                [&removed_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retained, removed_bytes);
        let retained_note: String = store
            .0
            .query_row(
                "SELECT payload FROM reading_states_retained WHERE book_id = ?1",
                [&removed_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retained_note, note_payload);

        store
            .0
            .execute(
                "UPDATE sync_provider SET content_verification_epoch = 4 WHERE kind = 'webdav'",
                [],
            )
            .unwrap();
        let advanced = serde_json::to_value(store.list_catalog().unwrap()).unwrap();
        assert_eq!(
            advanced["items"][1]["recoverability"],
            serde_json::json!({"kind": "stale"})
        );
        assert_eq!(
            advanced["items"][0]["recoverability"],
            serde_json::json!({"kind": "missing"})
        );
        assert_eq!(
            advanced["items"][2]["recoverability"],
            serde_json::json!({"kind": "stale"})
        );
    }

    #[test]
    fn catalog_recoverability_matches_current_provider_scope_and_epoch() {
        let mut store = fresh_store();
        store
            .0
            .execute_batch(include_str!("sync_provider_schema.sql"))
            .unwrap();
        let config = "a".repeat(32);
        let other = "b".repeat(32);
        let bytes = b"scope publication";
        let id = sha_hex(bytes);
        let length = i64::try_from(bytes.len()).unwrap();
        insert_present_book(&store.0, &id, "Scope Book", "Author", "scope.epub", bytes);
        store
            .0
            .execute(
                "UPDATE publication_content SET origin = 'download' WHERE book_id = ?1",
                [&id],
            )
            .unwrap();
        store.0.execute("DELETE FROM sync_outbox", []).unwrap();
        set_provider(&store.0, &config, 5, 1, "verified");

        let recoverability = |store: &mut SyncStore| -> serde_json::Value {
            serde_json::to_value(store.list_catalog().unwrap()).unwrap()["items"][0]
                ["recoverability"]
                .clone()
        };

        // No evidence row: download and import origins both map to missing.
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "missing"})
        );
        store
            .0
            .execute(
                "UPDATE publication_content SET origin = 'import' WHERE book_id = ?1",
                [&id],
            )
            .unwrap();
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "missing"})
        );

        let evidence_id = "33333333-3333-4333-8333-333333333333";
        insert_evidence(&store.0, evidence_id, &id, &config, 5, length);
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "verified", "evidenceId": evidence_id})
        );

        set_provider(&store.0, &config, 5, 0, "unverified");
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "stale"})
        );
        set_provider(&store.0, &other, 5, 1, "verified");
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "stale"})
        );
        set_provider(&store.0, &config, 6, 1, "verified");
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "stale"})
        );
        set_provider(&store.0, &config, 5, 1, "verified");
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "verified", "evidenceId": evidence_id})
        );

        store
            .0
            .execute(
                "UPDATE content_recoverability SET byte_length = ?1 WHERE book_id = ?2",
                params![length + 1, &id],
            )
            .unwrap();
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "stale"})
        );

        store.0.execute("DELETE FROM sync_provider", []).unwrap();
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "stale"})
        );
        store
            .0
            .execute("DELETE FROM content_recoverability", [])
            .unwrap();
        assert_eq!(
            recoverability(&mut store),
            serde_json::json!({"kind": "missing"})
        );

        // A corrupt non-UUID evidence id fails closed as typed storage error.
        set_provider(&store.0, &config, 5, 1, "verified");
        insert_evidence(&store.0, "corrupt-evidence", &id, &config, 5, length);
        assert_eq!(
            store.list_catalog().err().unwrap(),
            typed(SyncErrorCode::StorageError)
        );
    }

    #[test]
    fn catalog_reports_pending_capture_and_rejects_corrupt_storage() {
        let mut store = fresh_store();
        let bytes = b"pending book";
        let id = sha_hex(bytes);
        insert_present_book(&store.0, &id, "Pending", "Author", "pending.epub", bytes);
        let pending = serde_json::to_value(store.list_catalog().unwrap()).unwrap();
        assert_eq!(pending["pendingCapture"], true);

        let missing_id = "e".repeat(64);
        store
            .0
            .execute(
                "INSERT INTO books (id,title,author,filename)
                 VALUES (?1,'SENTINEL-MISSING','Author','missing.epub')",
                [&missing_id],
            )
            .unwrap();
        let error = store
            .list_catalog()
            .err()
            .expect("missing content row must fail");
        assert_eq!(error, typed(SyncErrorCode::StorageError));
        let serialized = serde_json::to_string(&error).unwrap();
        assert_eq!(
            serialized,
            r#"{"code":"storage-error","message":"The synchronization state could not be stored."}"#
        );
        for leaked in ["publication_content", "SENTINEL-MISSING", "SELECT"] {
            assert!(!serialized.contains(leaked));
        }

        let mut corrupt = fresh_store();
        let bytes = b"corrupt revision";
        let id = sha_hex(bytes);
        insert_present_book(&corrupt.0, &id, "Corrupt", "Author", "corrupt.epub", bytes);
        corrupt
            .0
            .execute(
                "UPDATE sync_document SET revision = -1 WHERE singleton = 1",
                [],
            )
            .unwrap();
        assert_eq!(
            corrupt.list_catalog().err().unwrap(),
            typed(SyncErrorCode::StorageError)
        );

        let mut bad_state = fresh_store();
        insert_present_book(&bad_state.0, &id, "Bad State", "Author", "bad.epub", bytes);
        bad_state
            .0
            .execute_batch(
                "PRAGMA ignore_check_constraints = ON;
                 UPDATE publication_content
                 SET status = 'present', byte_length = NULL, data = NULL
                 WHERE book_id = (SELECT id FROM books LIMIT 1);",
            )
            .unwrap();
        assert_eq!(
            bad_state.list_catalog().err().unwrap(),
            typed(SyncErrorCode::StorageError)
        );
    }

    #[test]
    fn legacy_sync_paths_deny_removed_identities_with_fixed_invalid_request() {
        let mut store = fresh_store();
        let bytes = b"hidden book bytes";
        let id = sha_hex(bytes);
        insert_present_book(&store.0, &id, "Hidden", "Author", "hidden.epub", bytes);
        store
            .0
            .execute("UPDATE books SET removed = 1 WHERE id = ?1", [&id])
            .unwrap();
        store.0.execute("DELETE FROM sync_outbox", []).unwrap();
        let base = serde_json::json!({
            "version": 1, "deviceId": "device",
            "journal": {"version": 1, "operations": []}, "observed": {}
        });
        assert!(store.commit(0, &base.to_string(), None).unwrap());
        let revision = store.read(true).unwrap().revision;
        let invalid = typed(SyncErrorCode::InvalidRequest);
        let expected = BookMetadata {
            id: id.clone(),
            title: "Hidden".into(),
            author: "Author".into(),
            filename: "hidden.epub".into(),
        };
        let state: ReadingState = serde_json::from_value(serde_json::json!({
            "id": id, "cfi": null, "highlights": [], "wordsPerMinute": 225
        }))
        .unwrap();
        let mut proposed = base.clone();
        proposed["observed"][format!("{}/highlight/h", id)] = serde_json::json!("remote");
        let highlight_error = store
            .apply_highlights(revision, &proposed.to_string(), None, &state)
            .err()
            .expect("removed highlight write must fail");
        assert_eq!(highlight_error, invalid);
        assert_eq!(
            serde_json::to_string(&highlight_error).unwrap(),
            r#"{"code":"invalid-request","message":"The synchronization request is not permitted."}"#
        );
        assert_eq!(
            store
                .apply_book(revision, &DOC, Some(&expected), &expected, None, None)
                .err()
                .unwrap(),
            invalid
        );
        assert_eq!(
            store
                .apply_book(revision, &DOC, None, &expected, Some(bytes), None)
                .err()
                .unwrap(),
            invalid
        );
        assert_eq!(
            store
                .resolve_remote_book(revision, &DOC, &id, "old", "new", ResolutionChoice::Live)
                .err()
                .unwrap(),
            invalid
        );
        let states: i64 = store
            .0
            .query_row(
                "SELECT COUNT(*) FROM reading_states WHERE book_id = ?1",
                [&id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(states, 0);
        let (title, stored): (String, Vec<u8>) = store
            .0
            .query_row(
                "SELECT b.title, c.data FROM books b
                 JOIN publication_content c ON c.book_id = b.id WHERE b.id = ?1",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(title, "Hidden");
        assert_eq!(stored, bytes);
        let after = store.read(true).unwrap();
        assert_eq!(after.revision, revision);
        assert!(after.pending.is_none());
    }

    #[test]
    fn legacy_metadata_update_writes_metadata_only_absence_when_content_missing() {
        let mut store = fresh_store();
        let id = "c".repeat(64);
        store
            .0
            .execute(
                "INSERT INTO books (id,title,author,filename)
                 VALUES (?1,'Title','Author','a.epub')",
                [&id],
            )
            .unwrap();
        store.0.execute("DELETE FROM sync_outbox", []).unwrap();
        let expected = BookMetadata {
            id: id.clone(),
            title: "Title".into(),
            author: "Author".into(),
            filename: "a.epub".into(),
        };
        let mut next = expected.clone();
        next.title = "Remote".into();
        let key = format!("{}/book", id);
        let base = serde_json::json!({
            "version": 1, "deviceId": "device",
            "journal": {"version": 1, "operations": [
                {"id":"old","kind":"book","bookId":id,"parents":[],"value":{"title":"Title","author":"Author","filename":"a.epub"}},
                {"id":"new","kind":"book","bookId":id,"parents":["old"],"value":{"title":"Remote","author":"Author","filename":"a.epub"}}
            ]},
            "observed": {key.clone(): "old"}
        });
        let mut proposed = base.clone();
        proposed["observed"][&key] = serde_json::json!("new");
        assert!(store.commit(0, &base.to_string(), None).unwrap());
        let revision = store.read(true).unwrap().revision;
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
        let title: String = store
            .0
            .query_row("SELECT title FROM books WHERE id = ?1", [&id], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "Remote");
        let content: (String, String, i64, Option<i64>, Option<Vec<u8>>) = store
            .0
            .query_row(
                "SELECT status, origin, generation, byte_length, data
                 FROM publication_content WHERE book_id = ?1",
                [&id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(content, ("absent".into(), "download".into(), 0, None, None));
    }

    #[test]
    fn catalog_item_envelope_uses_safe_integer_bounds() {
        let mut store = fresh_store();
        let bytes = b"bound book";
        let id = sha_hex(bytes);
        insert_present_book(&store.0, &id, "Bound", "Author", "bound.epub", bytes);
        store
            .0
            .execute(
                "UPDATE publication_content SET generation = ?1 WHERE book_id = ?2",
                params![MAX_SAFE + 1, &id],
            )
            .unwrap();
        assert_eq!(
            store.list_catalog().err().unwrap(),
            typed(SyncErrorCode::StorageError)
        );
    }

    #[test]
    fn remote_metadata_accepts_the_enriched_v2_book_value_and_checks_only_catalog_fields() {
        // The v2 book value comes from the shared fixture the TypeScript encoder wrote.
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("journal_v2_fixture.json")).unwrap();
        let enriched = |title: &str| {
            let mut value =
                serde_json::from_str::<serde_json::Value>(fixture["encoded"].as_str().unwrap())
                    .unwrap()["operations"][0]["value"]
                    .clone();
            value["title"] = serde_json::json!(title);
            value["author"] = serde_json::json!("Author");
            value["filename"] = serde_json::json!("a.epub");
            value
        };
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
        insert_present_book(&store.0, &id, "Title", "Author", "a.epub", &[1, 2]);
        let key = format!("{}/book", id);
        let mut base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":2,"operations":[
            {"id":"old","kind":"book","bookId":id,"parents":[],"value":enriched("Title")},
            {"id":"new","kind":"book","bookId":id,"parents":["old"],"value":enriched("Remote")}
        ]},"observed":{}});
        base["observed"][&key] = serde_json::json!("old");
        let mut proposed = base.clone();
        proposed["observed"][&key] = serde_json::json!("new");
        let pending = store.read(true).unwrap();
        assert!(store
            .commit(
                pending.revision,
                &base.to_string(),
                Some(pending.pending.unwrap().sequence)
            )
            .unwrap());
        let revision = store.read(true).unwrap().revision;
        let mut wrong = next.clone();
        wrong.title = "Wrong".into();
        assert!(store
            .apply_book(
                revision,
                &proposed.to_string(),
                Some(&expected),
                &wrong,
                None,
                None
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
            .unwrap());
        let title: String = store
            .0
            .query_row("SELECT title FROM books WHERE id=?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(title, "Remote");
    }

    #[test]
    fn book_value_matches_accepts_a_v2_value_with_or_without_sources_only() {
        let record = BookMetadata {
            id: "c".repeat(64),
            title: "Title".into(),
            author: "Author".into(),
            filename: "a.epub".into(),
        };
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("journal_v2_fixture.json")).unwrap();
        let mut value =
            serde_json::from_str::<serde_json::Value>(fixture["encoded"].as_str().unwrap())
                .unwrap()["operations"][0]["value"]
                .clone();
        value["title"] = serde_json::json!("Title");
        value["author"] = serde_json::json!("Author");
        value["filename"] = serde_json::json!("a.epub");
        assert!(book_value_matches(&value, &record), "without sources");
        value["sources"] = serde_json::json!([]);
        assert!(book_value_matches(&value, &record), "with sources");
        value["extra"] = serde_json::json!(1);
        assert!(!book_value_matches(&value, &record), "unknown key");
        value.as_object_mut().unwrap().remove("extra");
        value.as_object_mut().unwrap().remove("pages");
        assert!(!book_value_matches(&value, &record), "missing key");
    }
}
