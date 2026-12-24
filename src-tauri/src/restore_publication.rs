/* SPDX-License-Identifier: MPL-2.0 */
//! Guarded native restore of a removed sync publication.
//!
//! This module owns one append-only restore transaction: it never deletes or
//! rewrites a journal operation, never writes catalog metadata columns, never
//! stages an outbox echo and never contacts a sync provider. A retired row
//! returns to visibility (`books.removed = 1 -> 0`); a journal-only tombstone
//! gains a live head without creating any local row.

use crate::content_store;
use crate::library_store::BookMetadata;
use crate::materialization_store::{
    content_matches_expected, head_set_matches, invalid_request, is_busy_or_locked, is_uuid,
    is_v1_book_value, is_v2_book_value, next_revision, parse_book_payload, parse_document,
    read_local_state, reading_states_match, storage_error, validate_book_metadata,
    validate_guard_fields, validate_head_ids, DeferredReason, DocumentParseError, Expected,
    Outcome, ParsedDocument, ProjectionFailure, RefusedReason, StoredKind, MAX_HEAD_SET,
    MAX_JOURNAL_BYTES, MAX_JOURNAL_OPERATIONS,
};
use crate::reader_lease::{BookLeaseRegistry, WindowId};
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};

/// Confirmed restore of one displayed tombstone head set.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RestoreRequest {
    pub(crate) book_id: String,
    pub(crate) revision: i64,
    pub(crate) expected: Expected,
    pub(crate) lease_id: String,
    pub(crate) reviewed_heads: Vec<String>,
    pub(crate) operation_id: String,
}

struct RestoreTxAction {
    outcome: Outcome,
    commit: bool,
}

/// Restore one removed publication or journal-only tombstone.
///
/// The caller must hold the live mutation lease identified by the request.
/// Structure and head limits precede lease admission. Inside one `IMMEDIATE`
/// transaction the stored journal remains the causal authority: pending capture,
/// parseability, operation-id idempotency, revision CAS, expected local rows,
/// exact reviewed tombstone heads, value derivation, limits and a post-write
/// document parse are checked before any commit. No provider request, remote
/// deletion, metadata write or outbox echo occurs on any path.
///
/// # Errors
///
/// Returns typed synchronization errors for malformed input, invalid leases,
/// untrusted callers and storage or decoding failures. Expected review, limit
/// and contention conditions use [`Outcome`] values rather than errors.
pub(crate) fn restore_sync_publication(
    connection: &mut Connection,
    leases: &BookLeaseRegistry,
    window: &WindowId,
    request: RestoreRequest,
) -> Result<Outcome, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    validate_restore_request(&request)?;
    if request.reviewed_heads.len() > MAX_HEAD_SET {
        return Ok(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        });
    }
    let _admission = leases.admit_mutation(window, &request.book_id, &request.lease_id)?;
    let transaction = match connection.transaction_with_behavior(TransactionBehavior::Immediate) {
        Ok(transaction) => transaction,
        Err(error) if is_busy_or_locked(&error) => {
            return Ok(Outcome::Deferred {
                reason: DeferredReason::Contention,
            });
        }
        Err(_) => return Err(storage_error()),
    };
    let action = match run_restore(&transaction, &request) {
        Ok(action) => action,
        Err(ProjectionFailure::Sqlite(error)) if is_busy_or_locked(&error) => {
            let _ = transaction.rollback();
            return Ok(Outcome::Deferred {
                reason: DeferredReason::Contention,
            });
        }
        Err(failure) => {
            let _ = transaction.rollback();
            return Err(failure.into_error());
        }
    };
    if action.commit {
        match transaction.commit() {
            Ok(()) => Ok(action.outcome),
            Err(error) if is_busy_or_locked(&error) => Ok(Outcome::Deferred {
                reason: DeferredReason::Contention,
            }),
            Err(_) => Err(storage_error()),
        }
    } else {
        transaction.rollback().map_err(|_| storage_error())?;
        Ok(action.outcome)
    }
}

fn restore_stop(outcome: Outcome) -> RestoreTxAction {
    RestoreTxAction {
        outcome,
        commit: false,
    }
}

fn validate_restored_value(
    value: &Value,
    book_id: &str,
    journal_version: u8,
) -> Result<BookMetadata, ProjectionFailure> {
    let object = value.as_object().ok_or(ProjectionFailure::Corrupt)?;
    let v1_shape = is_v1_book_value(object);
    let v2_shape = is_v2_book_value(object);
    match journal_version {
        1 if v1_shape && !v2_shape => {}
        2 if v2_shape && !v1_shape && object.len() == 15 && !object.contains_key("sources") => {}
        _ => return Err(ProjectionFailure::Corrupt),
    }
    let metadata = parse_book_payload(value, book_id)
        .map_err(|_| ProjectionFailure::Corrupt)?
        .ok_or(ProjectionFailure::Corrupt)?;
    validate_book_metadata(&metadata, book_id).map_err(|_| ProjectionFailure::Corrupt)?;
    Ok(metadata)
}

fn synthesize_book_value(
    metadata: &BookMetadata,
    journal_version: u8,
) -> Result<Value, ProjectionFailure> {
    match journal_version {
        1 => Ok(serde_json::json!({
            "title": metadata.title,
            "author": metadata.author,
            "filename": metadata.filename
        })),
        2 => {
            let authors = if metadata.author.is_empty() {
                serde_json::json!([])
            } else {
                serde_json::json!([{ "name": metadata.author, "sort": metadata.author }])
            };
            Ok(serde_json::json!({
                "title": metadata.title,
                "author": metadata.author,
                "filename": metadata.filename,
                "subtitle": null,
                "titleSort": metadata.title,
                "authors": authors,
                "published": null,
                "series": null,
                "seriesIndex": null,
                "publisher": null,
                "language": null,
                "isbn10": null,
                "isbn13": null,
                "subjects": [],
                "pages": null
            }))
        }
        _ => Err(ProjectionFailure::Corrupt),
    }
}

fn book_key(book_id: &str) -> String {
    format!("{book_id}/book")
}

fn replace_observed(
    mut document: Value,
    observed: &BTreeMap<String, String>,
) -> Result<Value, ProjectionFailure> {
    let object = document.as_object_mut().ok_or(ProjectionFailure::Corrupt)?;
    let mut map = Map::new();
    for (key, value) in observed {
        map.insert(key.clone(), Value::String(value.clone()));
    }
    object.insert("observed".to_owned(), Value::Object(map));
    Ok(document)
}

fn normalized_ancestor_value(
    value: &Value,
    journal_version: u8,
) -> Result<Value, ProjectionFailure> {
    let object = value.as_object().ok_or(ProjectionFailure::Corrupt)?;
    let mut normalized = Map::new();
    match journal_version {
        1 => {
            if !is_v1_book_value(object) {
                return Err(ProjectionFailure::Corrupt);
            }
            for key in ["title", "author", "filename"] {
                normalized.insert(
                    key.to_owned(),
                    object.get(key).cloned().ok_or(ProjectionFailure::Corrupt)?,
                );
            }
        }
        2 => {
            if !is_v2_book_value(object) {
                return Err(ProjectionFailure::Corrupt);
            }
            for (key, field) in object {
                if key != "sources" {
                    normalized.insert(key.clone(), field.clone());
                }
            }
        }
        _ => return Err(ProjectionFailure::Corrupt),
    }
    Ok(Value::Object(normalized))
}

fn nearest_live_ancestor_value(
    document: &ParsedDocument,
    heads: &[usize],
    book_id: &str,
) -> Result<Option<Value>, ProjectionFailure> {
    let mut queue = VecDeque::new();
    let mut distances = HashMap::new();
    for &head_index in heads {
        let head = document
            .operations
            .get(head_index)
            .ok_or(ProjectionFailure::Corrupt)?;
        for parent in &head.parents {
            let &parent_index = document
                .by_id
                .get(parent)
                .ok_or(ProjectionFailure::Corrupt)?;
            if !distances.contains_key(&parent_index) {
                distances.insert(parent_index, 1usize);
                queue.push_back(parent_index);
            }
        }
    }
    let mut best_distance: Option<usize> = None;
    let mut candidates: Vec<Value> = Vec::new();
    while let Some(index) = queue.pop_front() {
        let distance = *distances.get(&index).unwrap_or(&usize::MAX);
        if best_distance.is_some_and(|best| distance > best) {
            continue;
        }
        let operation = document
            .operations
            .get(index)
            .ok_or(ProjectionFailure::Corrupt)?;
        if operation.kind != StoredKind::Book || operation.book_id != book_id {
            continue;
        }
        if let Some(value) = operation.value.as_ref() {
            let normalized = normalized_ancestor_value(value, document.journal_version)?;
            validate_restored_value(&normalized, book_id, document.journal_version)?;
            match best_distance {
                None => {
                    best_distance = Some(distance);
                    candidates.clear();
                    candidates.push(normalized);
                }
                Some(best) if distance < best => {
                    best_distance = Some(distance);
                    candidates.clear();
                    candidates.push(normalized);
                }
                Some(best) if distance == best => candidates.push(normalized),
                _ => {}
            }
            continue;
        }
        if best_distance.is_some_and(|best| distance >= best) {
            continue;
        }
        for parent in &operation.parents {
            let &parent_index = document
                .by_id
                .get(parent)
                .ok_or(ProjectionFailure::Corrupt)?;
            if !distances.contains_key(&parent_index) {
                distances.insert(parent_index, distance + 1);
                queue.push_back(parent_index);
            }
        }
    }
    if candidates.is_empty() {
        return Ok(None);
    }
    let first = &candidates[0];
    if candidates.iter().all(|candidate| candidate == first) {
        Ok(Some(first.clone()))
    } else {
        Ok(None)
    }
}

fn validate_restore_request(request: &RestoreRequest) -> Result<(), SyncError> {
    if !is_uuid(&request.lease_id) || !is_uuid(&request.operation_id) {
        return Err(invalid_request());
    }
    validate_guard_fields(&request.book_id, request.revision, &request.expected)?;
    validate_head_ids(&request.reviewed_heads)
}

fn run_restore(
    transaction: &Transaction<'_>,
    request: &RestoreRequest,
) -> Result<RestoreTxAction, ProjectionFailure> {
    let row: Option<(i64, Option<String>)> = transaction
        .query_row(
            "SELECT revision,document FROM sync_document WHERE singleton=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(ProjectionFailure::Sqlite)?;
    let Some((stored_revision, raw_document)) = row else {
        return Err(ProjectionFailure::Corrupt);
    };
    let pending: bool = transaction
        .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
            row.get(0)
        })
        .map_err(ProjectionFailure::Sqlite)?;
    if pending {
        return Ok(restore_stop(Outcome::Deferred {
            reason: DeferredReason::PendingCapture,
        }));
    }
    let document = match parse_document(raw_document.as_deref()) {
        Ok(document) => document,
        Err(DocumentParseError::Missing) => {
            return Ok(restore_stop(Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            }));
        }
        Err(DocumentParseError::Limit) => {
            return Ok(restore_stop(Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            }));
        }
        Err(DocumentParseError::Corrupt) => return Err(ProjectionFailure::Corrupt),
    };
    let key = book_key(&request.book_id);
    if let Some(&index) = document.by_id.get(&request.operation_id) {
        let operation = document
            .operations
            .get(index)
            .ok_or(ProjectionFailure::Corrupt)?;
        let live_book = operation.kind == StoredKind::Book
            && operation.book_id == request.book_id
            && operation.value.is_some();
        let observed_sole_head = document.observed.get(&key).map(String::as_str)
            == Some(request.operation_id.as_str())
            && document
                .heads
                .get(&key)
                .is_some_and(|heads| heads.len() == 1 && heads[0] == index);
        let row_allows_unchanged =
            match content_store::read_book_record(transaction, &request.book_id)
                .map_err(ProjectionFailure::Sqlite)?
            {
                Some(record) => !record.removed,
                None => true,
            };
        let outcome = if live_book && observed_sole_head && row_allows_unchanged {
            Outcome::Unchanged {
                revision: stored_revision,
            }
        } else {
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection,
            }
        };
        return Ok(restore_stop(outcome));
    }
    if stored_revision != request.revision {
        return Ok(restore_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    let actual_book = content_store::read_book_record(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_content = content_store::read_expected_content(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_state = read_local_state(transaction, &request.book_id)?;
    let state_matches =
        reading_states_match(actual_state.as_ref(), request.expected.state.as_ref())?;
    let content_matches =
        content_matches_expected(actual_content, request.expected.content.as_ref());
    match (actual_book.as_ref(), request.expected.metadata.as_ref()) {
        (Some(book), Some(expected_metadata)) => {
            if &book.metadata != expected_metadata || !state_matches || !content_matches {
                return Ok(restore_stop(Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                }));
            }
            if book.removed != request.expected.removed {
                if !book.removed && request.expected.removed {
                    return Ok(restore_stop(Outcome::Unchanged {
                        revision: stored_revision,
                    }));
                }
                return Ok(restore_stop(Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                }));
            }
        }
        (None, None) => {
            if request.expected.state.is_some()
                || request.expected.content.is_some()
                || request.expected.removed
            {
                return Ok(restore_stop(Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                }));
            }
            if !state_matches || !content_matches {
                return Ok(restore_stop(Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                }));
            }
        }
        _ => {
            return Ok(restore_stop(Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            }));
        }
    }
    let book_heads = document.heads.get(&key).cloned().unwrap_or_default();
    if !head_set_matches(&document, &book_heads, &request.reviewed_heads) {
        return Ok(restore_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    for &index in &book_heads {
        let head = document
            .operations
            .get(index)
            .ok_or(ProjectionFailure::Corrupt)?;
        if head.kind != StoredKind::Book || head.book_id != request.book_id {
            return Err(ProjectionFailure::Corrupt);
        }
        if head.value.is_some() {
            return Ok(restore_stop(Outcome::Refused {
                reason: RefusedReason::StaleReview,
            }));
        }
    }
    if book_heads.is_empty()
        && (document.observed.contains_key(&key)
            || !actual_book.as_ref().is_some_and(|book| book.removed))
    {
        return Ok(restore_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    let ancestor_value = nearest_live_ancestor_value(&document, &book_heads, &request.book_id)?;
    let restored_value = match ancestor_value {
        Some(value) => {
            let metadata =
                validate_restored_value(&value, &request.book_id, document.journal_version)?;
            if let Some(book) = actual_book.as_ref() {
                if book.metadata != metadata {
                    return Ok(restore_stop(Outcome::Deferred {
                        reason: DeferredReason::LocalDivergence,
                    }));
                }
            }
            value
        }
        None => {
            let Some(book) = actual_book.as_ref() else {
                return Ok(restore_stop(Outcome::Refused {
                    reason: RefusedReason::Unavailable,
                }));
            };
            let value = synthesize_book_value(&book.metadata, document.journal_version)?;
            validate_restored_value(&value, &request.book_id, document.journal_version)?;
            value
        }
    };
    if document.operations.len() >= MAX_JOURNAL_OPERATIONS {
        return Ok(restore_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    }
    let Some(new_revision) = next_revision(request.revision) else {
        return Ok(restore_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    };
    let new_operation = serde_json::json!({
        "id": &request.operation_id,
        "kind": "book",
        "bookId": &request.book_id,
        "parents": &request.reviewed_heads,
        "value": restored_value
    });
    let mut updated_value = document.value.clone();
    updated_value
        .pointer_mut("/journal/operations")
        .and_then(Value::as_array_mut)
        .ok_or(ProjectionFailure::Corrupt)?
        .push(new_operation);
    let mut observed = document.observed.clone();
    observed.insert(key, request.operation_id.clone());
    let updated_value = replace_observed(updated_value, &observed)?;
    let updated_document =
        serde_json::to_string(&updated_value).map_err(|_| ProjectionFailure::Corrupt)?;
    if updated_document.len() > MAX_JOURNAL_BYTES {
        return Ok(restore_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    }
    if parse_document(Some(&updated_document)).is_err() {
        return Err(ProjectionFailure::Corrupt);
    }
    if actual_book.is_some() {
        let changed = transaction
            .execute(
                "UPDATE books SET removed=0 WHERE id=?1 AND removed=1",
                [&request.book_id],
            )
            .map_err(ProjectionFailure::Sqlite)?;
        if changed != 1 {
            return Err(ProjectionFailure::Corrupt);
        }
    }
    let changed = transaction
        .execute(
            "UPDATE sync_document SET revision=?1, document=?2
             WHERE singleton=1 AND revision=?3",
            params![new_revision, &updated_document, request.revision],
        )
        .map_err(ProjectionFailure::Sqlite)?;
    if changed != 1 {
        return Err(ProjectionFailure::Corrupt);
    }
    Ok(RestoreTxAction {
        outcome: Outcome::Applied {
            revision: new_revision,
        },
        commit: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::materialization_store::{Availability, MAX_SAFE_REVISION};
    use crate::reader_lease::{LeaseMode, LeaseReply};
    use crate::reading_store::{encode, ReadingState};
    use rusqlite::params;
    use serde_json::json;
    use sha2::{Digest, Sha256};
    use std::path::Path;

    const REVISION: i64 = 7;
    const WPM: u32 = 280;
    const CFI: &str = "epubcfi(/6/4)";

    fn uuid(n: u64) -> String {
        format!("00000000-0000-4000-8000-{n:012}")
    }

    fn book_id(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    fn metadata(id: &str, title: &str, filename: &str) -> BookMetadata {
        BookMetadata {
            id: id.to_owned(),
            title: title.to_owned(),
            author: "Author".to_owned(),
            filename: filename.to_owned(),
        }
    }

    fn highlight(id: &str, note: &str) -> Value {
        json!({
            "id": id,
            "cfi": "epubcfi(/6/2)",
            "section": 0,
            "chapter": "One",
            "offset": 0,
            "text": "Quote",
            "note": note,
            "createdAt": "2026-12-08"
        })
    }

    fn reading_state(
        id: &str,
        cfi: Option<&str>,
        wpm: u32,
        highlights: Vec<Value>,
    ) -> ReadingState {
        serde_json::from_value(json!({
            "id": id,
            "cfi": cfi,
            "highlights": highlights,
            "wordsPerMinute": wpm
        }))
        .expect("reading state fixture")
    }

    fn book_op(id: &str, book: &str, parents: &[String], value: Option<Value>) -> Value {
        json!({
            "id": id,
            "kind": "book",
            "bookId": book,
            "parents": parents,
            "value": value
        })
    }

    fn book_value(meta: &BookMetadata) -> Value {
        json!({
            "title": meta.title,
            "author": meta.author,
            "filename": meta.filename
        })
    }

    fn v2_book_value(meta: &BookMetadata) -> Value {
        json!({
            "title": meta.title,
            "author": meta.author,
            "filename": meta.filename,
            "subtitle": null,
            "titleSort": meta.title,
            "authors": [{ "name": meta.author, "sort": meta.author }],
            "published": null,
            "series": null,
            "seriesIndex": null,
            "publisher": null,
            "language": null,
            "isbn10": null,
            "isbn13": null,
            "subjects": [],
            "pages": null
        })
    }

    fn enriched_v2_book_value(meta: &BookMetadata) -> Value {
        let mut value = v2_book_value(meta);
        let object = value.as_object_mut().unwrap();
        object.insert("subtitle".to_owned(), json!("A subtitle"));
        object.insert("published".to_owned(), json!("2026-01-02"));
        object.insert("series".to_owned(), json!("Series"));
        object.insert("seriesIndex".to_owned(), json!(1.5));
        object.insert("publisher".to_owned(), json!("Publisher"));
        object.insert("language".to_owned(), json!("en"));
        object.insert("subjects".to_owned(), json!(["Fiction"]));
        object.insert("pages".to_owned(), json!(123));
        value
    }

    fn v2_book_value_with_sources(meta: &BookMetadata) -> Value {
        let mut value = v2_book_value(meta);
        value
            .as_object_mut()
            .unwrap()
            .insert("sources".to_owned(), json!(["legacy"]));
        value
    }

    fn highlight_op(
        id: &str,
        book: &str,
        highlight_id: &str,
        parents: &[String],
        value: Option<Value>,
    ) -> Value {
        json!({
            "id": id,
            "kind": "highlight",
            "bookId": book,
            "highlightId": highlight_id,
            "parents": parents,
            "value": value
        })
    }

    fn document_version(
        version: u64,
        operations: Vec<Value>,
        observed: BTreeMap<String, String>,
    ) -> Value {
        let mut observed_object = Map::new();
        for (key, value) in observed {
            observed_object.insert(key, json!(value));
        }
        json!({
            "version": 1,
            "deviceId": uuid(999),
            "journal": { "version": version, "operations": operations },
            "observed": observed_object
        })
    }

    fn open_db() -> Connection {
        let mut connection = Connection::open_in_memory().expect("in-memory database");
        content_store::migrate(&mut connection).expect("migrate");
        connection
    }

    fn open_db_at(path: &Path) -> Connection {
        let mut connection = Connection::open(path).expect("file database");
        content_store::migrate(&mut connection).expect("migrate");
        connection
    }

    fn clear_outbox(connection: &Connection) {
        connection.execute("DELETE FROM sync_outbox", []).unwrap();
    }

    fn insert_book(connection: &Connection, meta: &BookMetadata, removed: bool) {
        connection
            .execute(
                "INSERT INTO books (id,title,author,filename,removed)
                 VALUES (?1,?2,?3,?4,?5)",
                params![
                    &meta.id,
                    &meta.title,
                    &meta.author,
                    &meta.filename,
                    i64::from(removed)
                ],
            )
            .unwrap();
    }

    fn insert_content_present(connection: &Connection, id: &str, bytes: &[u8]) {
        connection
            .execute(
                "INSERT INTO publication_content
                 (book_id,generation,status,origin,byte_length,data)
                 VALUES (?1,1,'present','import',?2,?3)",
                params![id, bytes.len() as i64, bytes],
            )
            .unwrap();
    }

    fn insert_state(connection: &Connection, state: &ReadingState) {
        connection
            .execute(
                "INSERT INTO reading_states (book_id,payload) VALUES (?1,?2)",
                params![&state.id, encode(state).unwrap()],
            )
            .unwrap();
    }

    fn insert_recoverability(connection: &Connection, id: &str, bytes: &[u8]) {
        connection
            .execute(
                "INSERT INTO content_recoverability
                 (evidence_id,book_id,configuration_id,verification_epoch,fingerprint,
                  byte_length,verified_at)
                 VALUES (?1,?2,?3,1,?2,?4,'2026-12-23T00:00:00Z')",
                params![uuid(70), id, uuid(71), bytes.len() as i64],
            )
            .unwrap();
    }

    fn set_document_value(connection: &Connection, revision: i64, document: &Value) {
        connection
            .execute(
                "UPDATE sync_document SET revision=?1, document=?2 WHERE singleton=1",
                params![revision, document.to_string()],
            )
            .unwrap();
    }

    fn set_document_raw(connection: &Connection, revision: i64, document: Option<&str>) {
        connection
            .execute(
                "UPDATE sync_document SET revision=?1, document=?2 WHERE singleton=1",
                params![revision, document],
            )
            .unwrap();
    }

    fn stored_document(connection: &Connection) -> Option<String> {
        connection
            .query_row(
                "SELECT document FROM sync_document WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .optional()
            .unwrap()
            .flatten()
    }

    fn stored_value(connection: &Connection) -> Value {
        serde_json::from_str(stored_document(connection).as_deref().unwrap()).unwrap()
    }

    fn observed_map(entries: &[(&str, &str)]) -> BTreeMap<String, String> {
        entries
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect()
    }

    fn acquire_mutation(registry: &BookLeaseRegistry, window: &WindowId, id: &str) -> String {
        match registry.acquire(window, id, LeaseMode::Mutation).unwrap() {
            LeaseReply::Acquired { lease_id } => lease_id,
            LeaseReply::Deferred { .. } => panic!("mutation lease unexpectedly deferred"),
        }
    }

    fn main_window() -> WindowId {
        WindowId::from_parts("main", Some("tauri://localhost/index.html"))
    }

    #[derive(Debug, PartialEq, Eq)]
    struct Snapshot {
        books: Vec<(String, String, String, String, i64)>,
        content: Vec<(String, i64, String, String, Option<i64>, Option<Vec<u8>>)>,
        states: Vec<(String, String)>,
        recoverability: Vec<(String, String, String, i64, String, i64, String)>,
        revision: Option<i64>,
        document: Option<String>,
        outbox: Vec<(i64, String, String, String, String)>,
    }

    fn snapshot(connection: &Connection) -> Snapshot {
        let books = {
            let mut statement = connection
                .prepare("SELECT id,title,author,filename,removed FROM books ORDER BY id")
                .unwrap();
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                })
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        let content = {
            let mut statement = connection
                .prepare(
                    "SELECT book_id,generation,status,origin,byte_length,data
                     FROM publication_content ORDER BY book_id",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                })
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        let states = {
            let mut statement = connection
                .prepare("SELECT book_id,payload FROM reading_states ORDER BY book_id")
                .unwrap();
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        let recoverability = {
            let mut statement = connection
                .prepare(
                    "SELECT evidence_id,book_id,configuration_id,verification_epoch,
                            fingerprint,byte_length,verified_at
                     FROM content_recoverability ORDER BY evidence_id",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                    ))
                })
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        let document_row: Option<(i64, Option<String>)> = connection
            .query_row(
                "SELECT revision,document FROM sync_document WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .unwrap();
        let (revision, document) = match document_row {
            Some((revision, document)) => (Some(revision), document),
            None => (None, None),
        };
        let outbox = {
            let mut statement = connection
                .prepare(
                    "SELECT sequence,kind,book_id,payload,captured_at
                     FROM sync_outbox ORDER BY sequence",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                })
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        Snapshot {
            books,
            content,
            states,
            recoverability,
            revision,
            document,
            outbox,
        }
    }

    struct RetainedCase {
        connection: Connection,
        registry: BookLeaseRegistry,
        window: WindowId,
        lease_id: String,
        id: String,
        bytes: Vec<u8>,
        metadata: BookMetadata,
        book_key: String,
        highlight_key: String,
        head: String,
        operation_id: String,
        expected: Expected,
    }

    impl RetainedCase {
        fn request(&self) -> RestoreRequest {
            RestoreRequest {
                book_id: self.id.clone(),
                revision: REVISION,
                expected: self.expected.clone(),
                lease_id: self.lease_id.clone(),
                reviewed_heads: vec![self.head.clone()],
                operation_id: self.operation_id.clone(),
            }
        }

        fn assert_unchanged(&mut self, request: RestoreRequest, expected: Outcome, label: &str) {
            let before = snapshot(&self.connection);
            let outcome = restore_sync_publication(
                &mut self.connection,
                &self.registry,
                &self.window,
                request,
            )
            .unwrap();
            assert_eq!(outcome, expected, "{label}");
            assert_eq!(snapshot(&self.connection), before, "{label}");
        }

        fn assert_error(&mut self, request: RestoreRequest, code: SyncErrorCode, label: &str) {
            let before = snapshot(&self.connection);
            let error = restore_sync_publication(
                &mut self.connection,
                &self.registry,
                &self.window,
                request,
            )
            .expect_err(label);
            assert_eq!(error.code, code, "{label}");
            assert_eq!(snapshot(&self.connection), before, "{label}");
        }
    }

    fn retained_case_on(connection: Connection) -> RetainedCase {
        let bytes = b"restore publication bytes".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "Restorable", "restorable.epub");
        let highlight_id = uuid(100);
        let state = reading_state(
            &id,
            Some(CFI),
            WPM,
            vec![highlight(&highlight_id, "Kept note")],
        );
        let book_key = format!("{id}/book");
        let highlight_key = format!("{id}/highlight/{highlight_id}");
        let head = uuid(3);
        insert_book(&connection, &meta, true);
        insert_content_present(&connection, &id, &bytes);
        insert_state(&connection, &state);
        insert_recoverability(&connection, &id, &bytes);
        clear_outbox(&connection);
        let doc = document_version(
            2,
            vec![
                book_op(&uuid(1), &id, &[], Some(v2_book_value(&meta))),
                highlight_op(
                    &uuid(2),
                    &id,
                    &highlight_id,
                    &[],
                    Some(highlight(&highlight_id, "Kept note")),
                ),
                book_op(&head, &id, &[uuid(1)], None),
            ],
            observed_map(&[(&book_key, &head), (&highlight_key, &uuid(2))]),
        );
        set_document_value(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let expected = Expected {
            metadata: Some(meta.clone()),
            state: Some(state.clone()),
            content: Some(Availability::Present {
                generation: 1,
                byte_length: bytes.len() as i64,
            }),
            removed: true,
        };
        RetainedCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            bytes,
            metadata: meta,
            book_key,
            highlight_key,
            head,
            operation_id: uuid(20),
            expected,
        }
    }

    fn retained_case() -> RetainedCase {
        retained_case_on(open_db())
    }

    struct JournalCase {
        connection: Connection,
        registry: BookLeaseRegistry,
        window: WindowId,
        lease_id: String,
        id: String,
        head: String,
        operation_id: String,
    }

    impl JournalCase {
        fn request(&self) -> RestoreRequest {
            RestoreRequest {
                book_id: self.id.clone(),
                revision: REVISION,
                expected: Expected {
                    metadata: None,
                    state: None,
                    content: None,
                    removed: false,
                },
                lease_id: self.lease_id.clone(),
                reviewed_heads: vec![self.head.clone()],
                operation_id: self.operation_id.clone(),
            }
        }

        fn assert_unchanged(&mut self, request: RestoreRequest, expected: Outcome, label: &str) {
            let before = snapshot(&self.connection);
            let outcome = restore_sync_publication(
                &mut self.connection,
                &self.registry,
                &self.window,
                request,
            )
            .unwrap();
            assert_eq!(outcome, expected, "{label}");
            assert_eq!(snapshot(&self.connection), before, "{label}");
        }
    }

    fn journal_case_on(
        connection: Connection,
        doc: &Value,
        revision: i64,
        head: String,
    ) -> JournalCase {
        let bytes = b"journal only restore bytes".to_vec();
        let id = book_id(&bytes);
        clear_outbox(&connection);
        set_document_value(&connection, revision, doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        JournalCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            head,
            operation_id: uuid(20),
        }
    }

    #[test]
    fn retained_restore_appends_live_descendant_and_clears_removed() {
        let mut case = retained_case();
        let before_doc = stored_value(&case.connection);
        let original_operations = before_doc["journal"]["operations"]
            .as_array()
            .unwrap()
            .clone();
        let before = snapshot(&case.connection);
        assert_eq!(before.books[0].4, 1);
        let request = case.request();
        let outcome =
            restore_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            outcome,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );

        let after = snapshot(&case.connection);
        assert_eq!(after.books.len(), 1);
        assert_eq!(after.books[0].4, 0, "removed flips 1 -> 0");
        assert_eq!(
            (
                &after.books[0].0,
                &after.books[0].1,
                &after.books[0].2,
                &after.books[0].3
            ),
            (
                &before.books[0].0,
                &before.books[0].1,
                &before.books[0].2,
                &before.books[0].3
            ),
            "metadata columns unchanged"
        );
        assert_eq!(after.content, before.content, "bytes unchanged");
        assert_eq!(
            after.states, before.states,
            "annotations and state unchanged"
        );
        assert_eq!(
            after.recoverability, before.recoverability,
            "recoverability unchanged"
        );
        assert_eq!(after.outbox, before.outbox, "no outbox echo staged");
        assert!(after.outbox.is_empty());
        assert_eq!(after.revision, Some(REVISION + 1));
        let raw = after.document.as_deref().unwrap();
        let parsed = parse_document(Some(raw))
            .ok()
            .expect("restored document parses");
        assert_eq!(parsed.journal_version, 2);
        let stored: Value = serde_json::from_str(raw).unwrap();
        let operations = stored["journal"]["operations"].as_array().unwrap();
        assert_eq!(operations.len(), original_operations.len() + 1);
        assert_eq!(
            &operations[..original_operations.len()],
            &original_operations[..],
            "existing operations are neither deleted nor rewritten"
        );
        let appended = operations.last().unwrap();
        assert_eq!(
            appended,
            &json!({
                "id": case.operation_id,
                "kind": "book",
                "bookId": case.id,
                "parents": [case.head],
                "value": v2_book_value(&case.metadata)
            })
        );
        assert_eq!(stored["observed"][&case.book_key], json!(case.operation_id));
        assert_eq!(
            stored["observed"][&case.highlight_key],
            json!(uuid(2)),
            "other observations unchanged"
        );
    }

    #[test]
    fn repeated_operation_id_is_unchanged_and_collisions_are_refused() {
        let mut case = retained_case();
        let request = case.request();
        assert_eq!(
            restore_sync_publication(
                &mut case.connection,
                &case.registry,
                &case.window,
                request.clone()
            )
            .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let after_applied = snapshot(&case.connection);
        let repeat =
            restore_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            repeat,
            Outcome::Unchanged {
                revision: REVISION + 1
            },
            "same operationId returns stored revision"
        );
        assert_eq!(
            snapshot(&case.connection),
            after_applied,
            "repeat writes nothing"
        );

        for colliding in [uuid(3), uuid(1), uuid(2)] {
            let mut fresh = retained_case();
            let mut request = fresh.request();
            request.operation_id = colliding.clone();
            fresh.assert_unchanged(
                request,
                Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                },
                &format!("colliding operation id {colliding}"),
            );
        }

        // An operation id that is the observed live head while the row is
        // removed again is a collision, not an idempotent replay.
        let mut fresh = retained_case();
        let request = fresh.request();
        assert_eq!(
            restore_sync_publication(
                &mut fresh.connection,
                &fresh.registry,
                &fresh.window,
                request.clone()
            )
            .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        fresh
            .connection
            .execute("UPDATE books SET removed=1 WHERE id=?1", [&fresh.id])
            .unwrap();
        fresh.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection,
            },
            "live head with removed row",
        );
    }

    #[test]
    fn restore_refuses_stale_revision_heads_and_expected_rows_without_writes() {
        // Stale revision.
        let mut case = retained_case();
        let mut request = case.request();
        request.revision = REVISION - 1;
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "stale revision",
        );

        // Reviewed head set mismatch.
        let mut case = retained_case();
        let mut request = case.request();
        request.reviewed_heads = vec![uuid(777)];
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "unknown reviewed head",
        );
        let mut case = retained_case();
        let mut request = case.request();
        request.reviewed_heads = vec![case.head.clone(), uuid(99)];
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "extra reviewed head",
        );
        let mut case = retained_case();
        let mut request = case.request();
        request.reviewed_heads = Vec::new();
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "missing reviewed head",
        );

        // A live current head is not a tombstone.
        let mut case = retained_case();
        let doc = document_version(
            2,
            vec![book_op(
                &uuid(1),
                &case.id,
                &[],
                Some(v2_book_value(&case.metadata)),
            )],
            observed_map(&[(&case.book_key, &uuid(1))]),
        );
        set_document_value(&case.connection, REVISION, &doc);
        let mut request = case.request();
        request.reviewed_heads = vec![uuid(1)];
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "live reviewed head",
        );

        // Empty heads with an observation are stale.
        let mut case = retained_case();
        let highlight_key = case.highlight_key.clone();
        let doc = document_version(
            2,
            vec![highlight_op(
                &uuid(2),
                &case.id,
                &uuid(100),
                &[],
                Some(highlight(&uuid(100), "Kept note")),
            )],
            observed_map(&[(&highlight_key, &uuid(2)), (&case.book_key, &uuid(3))]),
        );
        set_document_value(&case.connection, REVISION, &doc);
        let mut request = case.request();
        request.reviewed_heads = Vec::new();
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "empty heads with observation",
        );

        // Expected row/state/content/visibility mismatches defer as local divergence.
        let mut case = retained_case();
        let mut request = case.request();
        request.expected.metadata = Some(metadata(&case.id, "Changed", "changed.epub"));
        case.assert_unchanged(
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed metadata",
        );
        let mut case = retained_case();
        let mut request = case.request();
        request.expected.state = Some(reading_state(&case.id, Some(CFI), WPM + 1, Vec::new()));
        case.assert_unchanged(
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed state",
        );
        let mut case = retained_case();
        let mut request = case.request();
        request.expected.content = Some(Availability::Present {
            generation: 2,
            byte_length: case.bytes.len() as i64,
        });
        case.assert_unchanged(
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed content",
        );
        let mut case = retained_case();
        let mut request = case.request();
        request.expected.removed = false;
        case.assert_unchanged(
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed removed expectation",
        );
        let mut case = retained_case();
        let mut request = case.request();
        request.expected.metadata = None;
        request.expected.state = None;
        request.expected.content = None;
        request.expected.removed = false;
        case.assert_unchanged(
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "journal-only expectation against retained row",
        );

        // Already unremoved matching row returns unchanged.
        let mut case = retained_case();
        case.connection
            .execute("UPDATE books SET removed=0 WHERE id=?1", [&case.id])
            .unwrap();
        let request = case.request();
        case.assert_unchanged(
            request,
            Outcome::Unchanged { revision: REVISION },
            "already unremoved row",
        );
    }

    #[test]
    fn restore_guards_pending_capture_missing_and_corrupt_documents() {
        // Non-empty outbox defers pending-capture.
        let mut case = retained_case();
        case.connection
            .execute(
                "INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
                 VALUES ('state',?1,'{}','now')",
                [case.id.clone()],
            )
            .unwrap();
        let request = case.request();
        case.assert_unchanged(
            request,
            Outcome::Deferred {
                reason: DeferredReason::PendingCapture,
            },
            "pending capture",
        );

        // Missing sync_document row is storage-error.
        let mut case = retained_case();
        case.connection
            .execute("DELETE FROM sync_document", [])
            .unwrap();
        let request = case.request();
        case.assert_error(request, SyncErrorCode::StorageError, "missing document row");

        // NULL document is parse Missing -> deferred local-divergence.
        let mut case = retained_case();
        set_document_raw(&case.connection, REVISION, None);
        let request = case.request();
        case.assert_unchanged(
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "missing stored document",
        );

        // Corrupt document is storage-error.
        let mut case = retained_case();
        set_document_raw(&case.connection, REVISION, Some("not json"));
        let request = case.request();
        case.assert_error(request, SyncErrorCode::StorageError, "corrupt document");
    }

    #[test]
    fn restore_rejects_untrusted_window_malformed_requests_and_bad_leases() {
        let mut case = retained_case();
        let before = snapshot(&case.connection);
        let valid = case.request();
        let untrusted = WindowId::from_parts("publication", Some("tauri://localhost/index.html"));
        let error = restore_sync_publication(
            &mut case.connection,
            &case.registry,
            &untrusted,
            valid.clone(),
        )
        .expect_err("untrusted window rejected");
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);
        assert_eq!(snapshot(&case.connection), before);

        // Forged lease token is invalid-request.
        let mut forged = valid.clone();
        forged.lease_id = uuid(77);
        case.assert_error(forged, SyncErrorCode::InvalidRequest, "forged lease");

        // Reader lease blocks mutation acquisition and cannot authorize restore.
        case.registry
            .release(&case.window, &case.id, &case.lease_id)
            .unwrap();
        let reader_lease = match case
            .registry
            .acquire(&case.window, &case.id, LeaseMode::Reader)
            .unwrap()
        {
            LeaseReply::Acquired { lease_id } => lease_id,
            LeaseReply::Deferred { .. } => panic!("reader lease unexpectedly deferred"),
        };
        assert_eq!(
            case.registry
                .acquire(&case.window, &case.id, LeaseMode::Mutation)
                .unwrap(),
            LeaseReply::Deferred {
                reason: crate::reader_lease::LeaseDeferredReason::ReaderBusy
            }
        );
        let mut reader_request = valid.clone();
        reader_request.lease_id = reader_lease;
        case.assert_error(
            reader_request,
            SyncErrorCode::InvalidRequest,
            "reader token rejected",
        );

        // Malformed structure is invalid-request before lease admission.
        let mut case = retained_case();
        let malformed_requests: Vec<RestoreRequest> = {
            let mut cases = Vec::new();
            let mut request = valid.clone();
            request.book_id = "A".repeat(64);
            cases.push(request);
            let mut request = valid.clone();
            request.lease_id = "not-a-uuid".to_owned();
            cases.push(request);
            let mut request = valid.clone();
            request.operation_id = "not-a-uuid".to_owned();
            cases.push(request);
            let mut request = valid.clone();
            request.revision = -1;
            cases.push(request);
            let mut request = valid.clone();
            request.revision = MAX_SAFE_REVISION + 1;
            cases.push(request);
            let mut request = valid.clone();
            request.expected.metadata = Some(metadata(&book_id(b"other"), "Other", "b.epub"));
            cases.push(request);
            let mut request = valid.clone();
            request.expected.state = Some(reading_state(
                &book_id(b"other"),
                Some(CFI),
                WPM,
                Vec::new(),
            ));
            cases.push(request);
            let mut request = valid.clone();
            request.expected.content = Some(Availability::Present {
                generation: 1,
                byte_length: 0,
            });
            cases.push(request);
            let mut request = valid.clone();
            request.reviewed_heads = vec![
                valid.reviewed_heads[0].clone(),
                valid.reviewed_heads[0].clone(),
            ];
            cases.push(request);
            let mut request = valid.clone();
            request.reviewed_heads = vec!["not-a-uuid".to_owned()];
            cases.push(request);
            cases
        };
        for request in malformed_requests {
            case.assert_error(request, SyncErrorCode::InvalidRequest, "malformed request");
        }

        // 129 heads is journal-limit; malformed head outranks the limit.
        let mut over_limit = valid.clone();
        over_limit.reviewed_heads = (0..129u64).map(|index| uuid(1_000 + index)).collect();
        case.assert_unchanged(
            over_limit,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "129 reviewed heads",
        );
        let mut malformed_over_limit = valid.clone();
        malformed_over_limit.reviewed_heads = (0..128u64)
            .map(|index| uuid(2_000 + index))
            .chain(std::iter::once("bad".to_owned()))
            .collect();
        case.assert_error(
            malformed_over_limit,
            SyncErrorCode::InvalidRequest,
            "malformed head outranks limit",
        );
    }

    #[test]
    fn restore_accepts_zero_and_one_hundred_twenty_eight_heads_and_refuses_129() {
        // Zero-head compatibility: retained removed row, no current head, no observation.
        let mut case = retained_case();
        let highlight_key = case.highlight_key.clone();
        let doc = document_version(
            2,
            vec![highlight_op(
                &uuid(2),
                &case.id,
                &uuid(100),
                &[],
                Some(highlight(&uuid(100), "Kept note")),
            )],
            observed_map(&[(&highlight_key, &uuid(2))]),
        );
        set_document_value(&case.connection, REVISION, &doc);
        let mut request = case.request();
        request.reviewed_heads = Vec::new();
        assert_eq!(
            restore_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let stored = stored_value(&case.connection);
        let appended = stored["journal"]["operations"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        assert_eq!(appended["parents"], json!([]));
        assert_eq!(appended["value"], v2_book_value(&case.metadata));
        assert!(parse_document(stored_document(&case.connection).as_deref()).is_ok());
        assert_eq!(snapshot(&case.connection).books[0].4, 0);

        // 128 reviewed tombstone heads are accepted; 129 were refused above.
        let mut case = retained_case();
        let root = uuid(1);
        let mut operations = vec![book_op(
            &root,
            &case.id,
            &[],
            Some(v2_book_value(&case.metadata)),
        )];
        let mut heads = Vec::new();
        for index in 0..128u64 {
            let head = uuid(3_000 + index);
            heads.push(head.clone());
            operations.push(book_op(&head, &case.id, &[root.clone()], None));
        }
        let doc = document_version(2, operations, observed_map(&[(&case.book_key, &heads[0])]));
        set_document_value(&case.connection, REVISION, &doc);
        let mut request = case.request();
        request.reviewed_heads = heads.clone();
        assert_eq!(
            restore_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let stored = stored_value(&case.connection);
        let appended = stored["journal"]["operations"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        assert_eq!(appended["parents"], json!(heads));
        assert_eq!(appended["value"], v2_book_value(&case.metadata));
        assert!(parse_document(stored_document(&case.connection).as_deref()).is_ok());
    }

    #[test]
    fn journal_only_restore_copies_unique_v2_ancestor_without_creating_local_rows() {
        let bytes = b"journal only restore bytes".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "Journal Book", "journal.epub");
        let book_key = format!("{id}/book");
        let head = uuid(3);
        let doc = document_version(
            2,
            vec![
                book_op(&uuid(1), &id, &[], Some(v2_book_value_with_sources(&meta))),
                book_op(&head, &id, &[uuid(1)], None),
            ],
            observed_map(&[(&book_key, &head)]),
        );
        let mut case = journal_case_on(open_db(), &doc, REVISION, head.clone());
        let before = snapshot(&case.connection);
        assert!(before.books.is_empty());
        assert!(before.content.is_empty());
        assert!(before.states.is_empty());
        let request = case.request();
        let outcome = restore_sync_publication(
            &mut case.connection,
            &case.registry,
            &case.window,
            request.clone(),
        )
        .unwrap();
        assert_eq!(
            outcome,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let after = snapshot(&case.connection);
        assert!(after.books.is_empty(), "no books row created");
        assert!(after.content.is_empty(), "no content row created");
        assert!(after.states.is_empty(), "no state row created");
        assert!(after.recoverability.is_empty());
        assert!(after.outbox.is_empty());
        let raw = after.document.as_deref().unwrap();
        let parsed = parse_document(Some(raw))
            .ok()
            .expect("journal-only restored document parses");
        assert_eq!(parsed.journal_version, 2);
        let stored: Value = serde_json::from_str(raw).unwrap();
        let appended = stored["journal"]["operations"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        let value = appended["value"].as_object().unwrap();
        assert_eq!(value.len(), 15, "exact v2 key count");
        assert!(!value.contains_key("sources"), "legacy sources dropped");
        assert_eq!(appended["value"], v2_book_value(&meta));
        assert_eq!(stored["observed"][&book_key], json!(case.operation_id));

        // Repeating the same operation id is unchanged with zero writes.
        let repeat =
            restore_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            repeat,
            Outcome::Unchanged {
                revision: REVISION + 1
            }
        );
        assert_eq!(snapshot(&case.connection), after);
    }

    #[test]
    fn journal_only_restore_uses_v1_three_key_value() {
        let bytes = b"journal only restore bytes".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "Journal Book", "journal.epub");
        let book_key = format!("{id}/book");
        let head = uuid(3);
        let doc = document_version(
            1,
            vec![
                book_op(&uuid(1), &id, &[], Some(book_value(&meta))),
                book_op(&head, &id, &[uuid(1)], None),
            ],
            observed_map(&[(&book_key, &head)]),
        );
        let mut case = journal_case_on(open_db(), &doc, REVISION, head);
        let request = case.request();
        let outcome =
            restore_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            outcome,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let raw = stored_document(&case.connection).unwrap();
        let parsed = parse_document(Some(&raw))
            .ok()
            .expect("v1 restored document parses");
        assert_eq!(parsed.journal_version, 1);
        let stored: Value = serde_json::from_str(&raw).unwrap();
        let appended = stored["journal"]["operations"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        let value = appended["value"].as_object().unwrap();
        assert_eq!(value.len(), 3);
        assert_eq!(appended["value"], book_value(&meta));
        assert!(snapshot(&case.connection).books.is_empty());
        assert!(snapshot(&case.connection).content.is_empty());
        assert!(snapshot(&case.connection).states.is_empty());
    }

    #[test]
    fn journal_only_restore_refuses_missing_or_conflicting_ancestor() {
        // No ancestor at all.
        let bytes = b"journal only restore bytes".to_vec();
        let id = book_id(&bytes);
        let book_key = format!("{id}/book");
        let head = uuid(3);
        let doc = document_version(
            2,
            vec![book_op(&head, &id, &[], None)],
            observed_map(&[(&book_key, &head)]),
        );
        let mut case = journal_case_on(open_db(), &doc, REVISION, head.clone());
        let request = case.request();
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::Unavailable,
            },
            "no ancestor",
        );

        // A retained-row expectation against a journal-only identity diverges.
        let mut case = journal_case_on(open_db(), &doc, REVISION, head.clone());
        let mut request = case.request();
        request.expected.metadata = Some(metadata(&case.id, "Row", "row.epub"));
        case.assert_unchanged(
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "retained expectation without row",
        );

        // Conflicting nearest live ancestors.
        let meta_a = metadata(&id, "First", "first.epub");
        let meta_b = metadata(&id, "Second", "second.epub");
        let doc = document_version(
            2,
            vec![
                book_op(&uuid(1), &id, &[], Some(v2_book_value(&meta_a))),
                book_op(&uuid(2), &id, &[], Some(v2_book_value(&meta_b))),
                book_op(&head, &id, &[uuid(1), uuid(2)], None),
            ],
            observed_map(&[(&book_key, &head)]),
        );
        let mut case = journal_case_on(open_db(), &doc, REVISION, head.clone());
        let request = case.request();
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::Unavailable,
            },
            "conflicting ancestors",
        );

        // Empty heads without a retained row are stale-review.
        let doc = document_version(2, vec![], observed_map(&[]));
        let mut case = journal_case_on(open_db(), &doc, REVISION, head);
        let mut request = case.request();
        request.reviewed_heads = Vec::new();
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "journal-only empty heads",
        );
    }

    #[test]
    fn retained_restore_checks_ancestor_metadata_and_synthesizes_defaults() {
        // Ancestor metadata mismatch defers as local divergence.
        let mut case = retained_case();
        let other = metadata(&case.id, "Ancestor", "ancestor.epub");
        let doc = document_version(
            2,
            vec![
                book_op(&uuid(1), &case.id, &[], Some(v2_book_value(&other))),
                book_op(&case.head.clone(), &case.id, &[uuid(1)], None),
            ],
            observed_map(&[(&case.book_key, &case.head)]),
        );
        set_document_value(&case.connection, REVISION, &doc);
        let request = case.request();
        case.assert_unchanged(
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "ancestor metadata mismatch",
        );

        // Matching enriched ancestor value is copied in full.
        let mut case = retained_case();
        let enriched = enriched_v2_book_value(&case.metadata);
        let doc = document_version(
            2,
            vec![
                book_op(&uuid(1), &case.id, &[], Some(enriched.clone())),
                book_op(&case.head.clone(), &case.id, &[uuid(1)], None),
            ],
            observed_map(&[(&case.book_key, &case.head)]),
        );
        set_document_value(&case.connection, REVISION, &doc);
        let request = case.request();
        assert_eq!(
            restore_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let stored = stored_value(&case.connection);
        let appended = stored["journal"]["operations"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        assert_eq!(appended["value"], enriched, "full ancestor value copied");

        // Conflicting ancestors synthesize defaults from the retained row.
        let mut case = retained_case();
        let meta_a = metadata(&case.id, "First", "first.epub");
        let meta_b = metadata(&case.id, "Second", "second.epub");
        let doc = document_version(
            2,
            vec![
                book_op(&uuid(1), &case.id, &[], Some(v2_book_value(&meta_a))),
                book_op(&uuid(2), &case.id, &[], Some(v2_book_value(&meta_b))),
                book_op(&case.head.clone(), &case.id, &[uuid(1), uuid(2)], None),
            ],
            observed_map(&[(&case.book_key, &case.head)]),
        );
        set_document_value(&case.connection, REVISION, &doc);
        let request = case.request();
        assert_eq!(
            restore_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let stored = stored_value(&case.connection);
        let appended = stored["journal"]["operations"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        assert_eq!(
            appended["value"],
            v2_book_value(&case.metadata),
            "defaults mirror withBookDefaults"
        );

        // Empty author synthesizes an empty authors array.
        let empty_author = BookMetadata {
            id: uuid(900),
            title: "Empty".to_owned(),
            author: String::new(),
            filename: "empty.epub".to_owned(),
        };
        let value = synthesize_book_value(&empty_author, 2).unwrap();
        assert_eq!(value["titleSort"], json!("Empty"));
        assert_eq!(value["authors"], json!([]));
        assert_eq!(value["subjects"], json!([]));
    }

    #[test]
    fn malformed_candidate_values_are_storage_errors_and_never_commit() {
        let bytes = b"restore publication bytes".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "Restorable", "restorable.epub");

        // Version mismatch and invalid shapes are rejected before commit.
        assert!(validate_restored_value(&book_value(&meta), &id, 2).is_err());
        assert!(validate_restored_value(&v2_book_value(&meta), &id, 1).is_err());
        let mut invalid_pages = v2_book_value(&meta);
        invalid_pages["pages"] = json!(-1);
        assert!(validate_restored_value(&invalid_pages, &id, 2).is_err());
        let mut missing_key = v2_book_value(&meta);
        missing_key.as_object_mut().unwrap().remove("subtitle");
        assert!(validate_restored_value(&missing_key, &id, 2).is_err());
        let mut too_long = v2_book_value(&meta);
        too_long["title"] = json!("x".repeat(5000));
        assert!(validate_restored_value(&too_long, &id, 2).is_err());
        assert!(validate_restored_value(&v2_book_value(&meta), &id, 2).is_ok());

        // A malformed stored candidate fails parse as storage-error with zero writes.
        let mut case = retained_case();
        let mut malformed = v2_book_value(&case.metadata);
        malformed["pages"] = json!(-1);
        let doc = document_version(
            2,
            vec![
                book_op(&uuid(1), &case.id, &[], Some(malformed)),
                book_op(&case.head.clone(), &case.id, &[uuid(1)], None),
            ],
            observed_map(&[(&case.book_key, &case.head)]),
        );
        set_document_value(&case.connection, REVISION, &doc);
        let request = case.request();
        case.assert_error(
            request,
            SyncErrorCode::StorageError,
            "malformed stored candidate",
        );

        // A v1 value inside a v2 journal is corrupt storage too.
        let mut case = retained_case();
        let doc = document_version(
            2,
            vec![
                book_op(&uuid(1), &case.id, &[], Some(book_value(&case.metadata))),
                book_op(&case.head.clone(), &case.id, &[uuid(1)], None),
            ],
            observed_map(&[(&case.book_key, &case.head)]),
        );
        set_document_value(&case.connection, REVISION, &doc);
        let request = case.request();
        case.assert_error(
            request,
            SyncErrorCode::StorageError,
            "version-mismatched stored value",
        );
    }

    #[test]
    fn restore_enforces_operation_byte_and_revision_limits_without_writes() {
        // 20,000 stored operations refuse the append.
        let mut case = retained_case();
        let mut doc = stored_value(&case.connection);
        {
            let operations = doc["journal"]["operations"].as_array_mut().unwrap();
            let extra = MAX_JOURNAL_OPERATIONS - operations.len();
            let filler = json!({
                "title": "T",
                "author": "",
                "filename": "f.epub",
                "subtitle": null,
                "titleSort": "T",
                "authors": [],
                "published": null,
                "series": null,
                "seriesIndex": null,
                "publisher": null,
                "language": null,
                "isbn10": null,
                "isbn13": null,
                "subjects": [],
                "pages": null
            });
            for index in 0..extra {
                let other_book = format!("{:064x}", 0x1000_0000_0000_0000u64 + index as u64);
                operations.push(book_op(
                    &uuid(5_000 + index as u64),
                    &other_book,
                    &[],
                    Some(filler.clone()),
                ));
            }
            assert_eq!(operations.len(), MAX_JOURNAL_OPERATIONS);
        }
        set_document_value(&case.connection, REVISION, &doc);
        clear_outbox(&case.connection);
        let request = case.request();
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "operation ceiling",
        );

        // Appending past the 8 MiB document bound is refused.
        let mut case = retained_case();
        let mut doc = stored_value(&case.connection);
        let base_len = serde_json::to_string(&doc).unwrap().len();
        let padding_len = MAX_JOURNAL_BYTES - base_len - 64;
        doc.as_object_mut()
            .unwrap()
            .insert("padding".to_owned(), Value::String("x".repeat(padding_len)));
        let raw = serde_json::to_string(&doc).unwrap();
        assert!(raw.len() <= MAX_JOURNAL_BYTES);
        assert!(raw.len() > MAX_JOURNAL_BYTES - 512);
        set_document_raw(&case.connection, REVISION, Some(&raw));
        clear_outbox(&case.connection);
        let request = case.request();
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "byte ceiling",
        );

        // Appending from the maximum safe revision is refused.
        let mut case = retained_case();
        case.connection
            .execute(
                "UPDATE sync_document SET revision=?1 WHERE singleton=1",
                [MAX_SAFE_REVISION],
            )
            .unwrap();
        let mut request = case.request();
        request.revision = MAX_SAFE_REVISION;
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "revision overflow",
        );

        // The revision one below the maximum still commits at the limit.
        let mut case = retained_case();
        case.connection
            .execute(
                "UPDATE sync_document SET revision=?1 WHERE singleton=1",
                [MAX_SAFE_REVISION - 1],
            )
            .unwrap();
        let mut request = case.request();
        request.revision = MAX_SAFE_REVISION - 1;
        assert_eq!(
            restore_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Applied {
                revision: MAX_SAFE_REVISION
            }
        );
        assert!(parse_document(stored_document(&case.connection).as_deref()).is_ok());

        // A stored document over the parse byte limit is refused as journal-limit.
        let mut case = retained_case();
        let mut doc = stored_value(&case.connection);
        let base_len = serde_json::to_string(&doc).unwrap().len();
        doc.as_object_mut().unwrap().insert(
            "padding".to_owned(),
            Value::String("x".repeat(MAX_JOURNAL_BYTES - base_len + 1)),
        );
        let raw = serde_json::to_string(&doc).unwrap();
        assert!(raw.len() > MAX_JOURNAL_BYTES);
        set_document_raw(&case.connection, REVISION, Some(&raw));
        clear_outbox(&case.connection);
        let request = case.request();
        case.assert_unchanged(
            request,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "oversized stored document",
        );
    }

    #[test]
    fn restore_reports_contention_and_rolls_back_injected_failure() {
        // Held IMMEDIATE lock yields contention with no change.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = retained_case_on(open_db_at(&path));
        case.connection
            .busy_timeout(std::time::Duration::ZERO)
            .unwrap();
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            restore_sync_publication(
                &mut case.connection,
                &case.registry,
                &case.window,
                request.clone()
            )
            .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::Contention
            }
        );
        assert_eq!(snapshot(&case.connection), before);
        blocker.execute_batch("ROLLBACK").unwrap();

        // Injected failure after the book UPDATE rolls back visibility, observation and revision.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = retained_case_on(open_db_at(&path));
        let before = snapshot(&case.connection);
        let request = case.request();
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_sync_document
                 BEFORE UPDATE ON sync_document
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error = restore_sync_publication(
            &mut case.connection,
            &case.registry,
            &case.window,
            request.clone(),
        )
        .expect_err("injected failure must not report applied");
        assert_eq!(error.code, SyncErrorCode::StorageError);
        assert_eq!(snapshot(&case.connection), before);
        drop(case.connection);
        let reopened = Connection::open(&path).unwrap();
        assert_eq!(snapshot(&reopened), before);
        reopened
            .execute_batch("DROP TRIGGER reject_sync_document")
            .unwrap();
        drop(reopened);
        let mut reopened = Connection::open(&path).unwrap();
        assert_eq!(
            restore_sync_publication(&mut reopened, &case.registry, &case.window, request).unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
    }

    #[test]
    fn restore_request_deserializes_camel_case_and_rejects_unknown_or_missing_fields() {
        let id = book_id(b"restore serde");
        let expected = json!({
            "metadata": null,
            "state": null,
            "content": null,
            "removed": false
        });
        let value = json!({
            "bookId": id,
            "revision": 7,
            "expected": expected,
            "leaseId": uuid(1),
            "reviewedHeads": [uuid(3), uuid(4)],
            "operationId": uuid(5)
        });
        let request: RestoreRequest = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(request.book_id, id);
        assert_eq!(request.revision, 7);
        assert_eq!(request.reviewed_heads, vec![uuid(3), uuid(4)]);
        assert_eq!(request.operation_id, uuid(5));

        let mut unknown = value.clone();
        unknown["providerScope"] = json!("stale");
        assert!(serde_json::from_value::<RestoreRequest>(unknown).is_err());

        let mut missing = value.clone();
        missing.as_object_mut().unwrap().remove("operationId");
        assert!(serde_json::from_value::<RestoreRequest>(missing).is_err());

        let mut missing_heads = value;
        missing_heads
            .as_object_mut()
            .unwrap()
            .remove("reviewedHeads");
        assert!(serde_json::from_value::<RestoreRequest>(missing_heads).is_err());
    }
}
