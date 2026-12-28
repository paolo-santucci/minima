/* SPDX-License-Identifier: MPL-2.0 */
//! Authoritative combined publication materialization transactions.
//!
//! This module owns one atomic native transaction for applying a validated
//! remote publication projection (catalog metadata, reading highlights and
//! observations) or a sole book tombstone. The stored synchronization document
//! is the causal authority: callers cannot replace its journal or observations.
//! Each operation visibly begins and ends its own `IMMEDIATE` transaction and
//! never spans network, engine or asynchronous work.

use crate::content_store::{
    self, BookRecord, ContentAvailability, ContentOrigin, ContentWriteError,
};
use crate::epub_preflight;
use crate::journal_catalog;
use crate::library_store::{BookMetadata, MAX_BOOK_BYTES};
use crate::reader_lease::{BookLeaseRegistry, WindowId};
use crate::reading_store::{encode, ReadingState};
use crate::sync_http::{SyncError, SyncErrorCode};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest as _, Sha256 as Sha256Digest};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

pub(crate) const MAX_JOURNAL_OPERATIONS: usize = 20_000;
pub(crate) const MAX_JOURNAL_BYTES: usize = 8 * 1024 * 1024;
pub(crate) const MAX_HEAD_SET: usize = 128;
const MAX_CFI_BYTES: usize = 8192;
pub(crate) const MAX_SAFE_REVISION: i64 = (1_i64 << 53) - 1;
const MAX_ENCODED_BOOK_BYTES: usize = MAX_BOOK_BYTES.div_ceil(3) * 4;

/// Explicit content availability independent of metadata and causal status.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub(crate) enum Availability {
    Present {
        generation: i64,
        #[serde(rename = "byteLength")]
        byte_length: i64,
    },
    Absent {
        generation: i64,
    },
}

/// Expected local catalog, reading-state, content and visibility rows.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Expected {
    pub(crate) metadata: Option<BookMetadata>,
    pub(crate) state: Option<ReadingState>,
    pub(crate) content: Option<Availability>,
    pub(crate) removed: bool,
}

/// Projection kind from the IPC contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ProjectKind {
    Live,
    Tombstone,
}

/// One selected highlight head in a live publication projection.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HighlightHead {
    pub(crate) highlight_id: String,
    pub(crate) operation_id: String,
}

pub(crate) fn deserialize_present_nullable<'de, D, T>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// Combined live or tombstone publication projection request.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProjectRequest {
    pub(crate) book_id: String,
    pub(crate) revision: i64,
    pub(crate) expected: Expected,
    pub(crate) lease_id: String,
    pub(crate) kind: ProjectKind,
    pub(crate) book_head_id: String,
    #[serde(default)]
    pub(crate) highlight_heads: Option<Vec<HighlightHead>>,
    #[serde(default)]
    pub(crate) next_metadata: Option<BookMetadata>,
    #[serde(default, deserialize_with = "deserialize_present_nullable")]
    pub(crate) next_state: Option<Option<ReadingState>>,
}

/// Selected displayed value or explicit deletion for one annotation resolution.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AnnotationResolution {
    pub(crate) operation_id: String,
    pub(crate) value: Value,
}

/// Exact-head annotation confirmation request bound to one review.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AnnotationRequest {
    pub(crate) book_id: String,
    pub(crate) revision: i64,
    pub(crate) expected: Expected,
    pub(crate) lease_id: String,
    pub(crate) book_heads: Vec<String>,
    pub(crate) highlight_id: String,
    pub(crate) reviewed_heads: Vec<String>,
    pub(crate) resolution: AnnotationResolution,
}

/// Explicit selective installation or redownload request bound to one review.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct InstallRequest {
    pub(crate) book_id: String,
    pub(crate) revision: i64,
    pub(crate) expected: Expected,
    pub(crate) lease_id: String,
    pub(crate) book_head_id: String,
    pub(crate) encoded: String,
}

/// Confirmed byte-only eviction bound to one current evidence row and review.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EvictRequest {
    pub(crate) book_id: String,
    pub(crate) revision: i64,
    pub(crate) expected: Expected,
    pub(crate) lease_id: String,
    pub(crate) evidence_id: String,
}

/// Confirmed global removal bound to the exact reviewed book head set.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RemoveRequest {
    pub(crate) book_id: String,
    pub(crate) revision: i64,
    pub(crate) expected: Expected,
    pub(crate) lease_id: String,
    pub(crate) reviewed_heads: Vec<String>,
    pub(crate) operation_id: String,
}

/// Confirmed locator-only resume adoption bound to one reviewed device head set.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AdoptRequest {
    pub(crate) book_id: String,
    pub(crate) revision: i64,
    pub(crate) expected: Expected,
    pub(crate) lease_id: String,
    pub(crate) device_id: String,
    pub(crate) progress_id: String,
    pub(crate) device_heads: Vec<String>,
    pub(crate) cfi: String,
}

/// Closed deferred vocabulary for one publication or entity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum DeferredReason {
    StaleRevision,
    LocalDivergence,
    PendingCapture,
    ReaderBusy,
    Contention,
    AnnotationConflict,
}

/// Closed refused vocabulary for one publication or entity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum RefusedReason {
    StaleReview,
    InvalidSelection,
    InvalidLocator,
    ContentAbsent,
    AlreadyPresent,
    Removed,
    BookConflict,
    NotRecoverable,
    EvidenceStale,
    OnlyKnownCopy,
    Unavailable,
    Cancelled,
    Offline,
    UnsupportedContent,
    JournalLimit,
}

/// Additive materialization outcome for one publication or entity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum Outcome {
    Applied { revision: i64 },
    Unchanged { revision: i64 },
    Deferred { reason: DeferredReason },
    Refused { reason: RefusedReason },
}

/// Outcome reported for one affected entity.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EntityResult {
    pub(crate) entity_key: String,
    pub(crate) outcome: Outcome,
}

/// All-or-nothing outcome for one publication projection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublicationResult {
    pub(crate) book_id: String,
    pub(crate) outcome: Outcome,
    pub(crate) entities: Vec<EntityResult>,
}

pub(crate) fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

/// Apply one combined publication projection or tombstone transaction.
///
/// The caller must hold the live mutation lease identified by the request.
/// Structure and limit validation precede lease admission; the `IMMEDIATE`
/// transaction then rechecks revision, pending capture, expected local rows and
/// causal facts against the stored synchronization document. Every guard
/// failure writes nothing and returns one named outcome for the publication and
/// each affected entity.
///
/// # Errors
///
/// Returns typed synchronization errors for malformed input, invalid leases,
/// untrusted callers and storage or decoding failures. Expected lifecycle
/// failures use [`PublicationResult`] outcomes rather than errors.
pub(crate) fn apply_sync_publication(
    connection: &mut Connection,
    leases: &BookLeaseRegistry,
    window: &WindowId,
    request: ProjectRequest,
) -> Result<PublicationResult, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    validate_request(&request)?;
    if request_exceeds_head_limit(&request) {
        let keys = request_entity_keys(&request);
        return Ok(blocked_result(
            &request.book_id,
            keys,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
        ));
    }
    let _admission = leases.admit_mutation(window, &request.book_id, &request.lease_id)?;
    let transaction = match connection.transaction_with_behavior(TransactionBehavior::Immediate) {
        Ok(transaction) => transaction,
        Err(error) if is_busy_or_locked(&error) => {
            let keys = request_entity_keys(&request);
            return Ok(blocked_result(
                &request.book_id,
                keys,
                Outcome::Deferred {
                    reason: DeferredReason::Contention,
                },
            ));
        }
        Err(_) => return Err(storage_error()),
    };
    let action = match run_projection(&transaction, &request) {
        Ok(action) => action,
        Err(ProjectionFailure::Sqlite(error)) if is_busy_or_locked(&error) => {
            let _ = transaction.rollback();
            let keys = request_entity_keys(&request);
            return Ok(blocked_result(
                &request.book_id,
                keys,
                Outcome::Deferred {
                    reason: DeferredReason::Contention,
                },
            ));
        }
        Err(failure) => {
            let _ = transaction.rollback();
            return Err(failure.into_error());
        }
    };
    if action.commit {
        match transaction.commit() {
            Ok(()) => Ok(action.result),
            Err(error) if is_busy_or_locked(&error) => {
                let keys = request_entity_keys(&request);
                Ok(blocked_result(
                    &request.book_id,
                    keys,
                    Outcome::Deferred {
                        reason: DeferredReason::Contention,
                    },
                ))
            }
            Err(_) => Err(storage_error()),
        }
    } else {
        transaction.rollback().map_err(|_| storage_error())?;
        Ok(action.result)
    }
}

pub(crate) fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

/// Whether `raw` is a publication fingerprint: 64 lowercase hexadecimal digits, the
/// book id and the form of every SHA-256 this crate stores or accepts.
pub(crate) fn is_fingerprint(raw: &str) -> bool {
    raw.len() == 64
        && raw
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn is_uuid(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    bytes.iter().enumerate().all(|(index, byte)| match index {
        8 | 13 | 18 | 23 => *byte == b'-',
        _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(byte),
    })
}

pub(crate) fn is_busy_or_locked(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(code, _)
            if matches!(
                code.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            )
    )
}

pub(crate) fn next_revision(revision: i64) -> Option<i64> {
    (revision < MAX_SAFE_REVISION).then_some(revision + 1)
}

pub(crate) fn book_key(book_id: &str) -> String {
    format!("{book_id}/book")
}

fn highlight_key(book_id: &str, highlight_id: &str) -> String {
    format!("{book_id}/highlight/{highlight_id}")
}

fn highlight_prefix(book_id: &str) -> String {
    format!("{book_id}/highlight/")
}

fn validate_availability(availability: &Availability) -> Result<(), SyncError> {
    match availability {
        Availability::Present {
            generation,
            byte_length,
        } => {
            if !(0..=MAX_SAFE_REVISION).contains(generation)
                || *byte_length <= 0
                || *byte_length > MAX_BOOK_BYTES as i64
            {
                return Err(invalid_request());
            }
        }
        Availability::Absent { generation } => {
            if !(0..=MAX_SAFE_REVISION).contains(generation) {
                return Err(invalid_request());
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_book_metadata(meta: &BookMetadata, book_id: &str) -> Result<(), SyncError> {
    if meta.id != book_id {
        return Err(invalid_request());
    }
    meta.validate().map_err(|_| invalid_request())
}

fn validate_highlight_object(
    object: &Map<String, Value>,
    expected_id: Option<&str>,
    strict_id: bool,
) -> Result<String, ()> {
    if object.len() != 8
        || ![
            "id",
            "cfi",
            "section",
            "chapter",
            "offset",
            "text",
            "note",
            "createdAt",
        ]
        .iter()
        .all(|key| object.contains_key(*key))
    {
        return Err(());
    }
    let id = object.get("id").and_then(Value::as_str).ok_or(())?;
    if let Some(expected) = expected_id {
        if id != expected {
            return Err(());
        }
    }
    if strict_id {
        if !is_uuid(id) {
            return Err(());
        }
    } else if id.is_empty() || id.len() > 128 {
        return Err(());
    }
    let cfi = object.get("cfi").and_then(Value::as_str).ok_or(())?;
    if cfi.len() > 8192 {
        return Err(());
    }
    let section = object.get("section").and_then(Value::as_u64).ok_or(())?;
    if section > u64::from(u32::MAX) {
        return Err(());
    }
    let chapter = object.get("chapter").and_then(Value::as_str).ok_or(())?;
    if chapter.len() > 4096 {
        return Err(());
    }
    let offset = object.get("offset").and_then(Value::as_u64).ok_or(())?;
    if offset > u64::from(u32::MAX) {
        return Err(());
    }
    let text = object.get("text").and_then(Value::as_str).ok_or(())?;
    if text.len() > 200_000 {
        return Err(());
    }
    let note = object.get("note").and_then(Value::as_str).ok_or(())?;
    if note.len() > 200_000 {
        return Err(());
    }
    let created_at = object.get("createdAt").and_then(Value::as_str).ok_or(())?;
    if created_at.len() > 64 {
        return Err(());
    }
    Ok(id.to_owned())
}

#[derive(Clone)]
struct StateView {
    id: String,
    cfi: Option<String>,
    words_per_minute: u32,
    fraction: Option<f64>,
    highlights: BTreeMap<String, Value>,
}

fn parse_state_value(
    value: &Value,
    expected_id: Option<&str>,
    strict_ids: bool,
) -> Result<StateView, ()> {
    let object = value.as_object().ok_or(())?;
    let id = object.get("id").and_then(Value::as_str).ok_or(())?;
    if !is_fingerprint(id) || expected_id.is_some_and(|expected| expected != id) {
        return Err(());
    }
    let cfi = match object.get("cfi") {
        Some(Value::Null) => None,
        Some(Value::String(value)) if value.len() <= 8192 => Some(value.clone()),
        _ => return Err(()),
    };
    let words_per_minute = object
        .get("wordsPerMinute")
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .filter(|value| (60..=800).contains(value))
        .ok_or(())?;
    let raw_highlights = object
        .get("highlights")
        .and_then(Value::as_array)
        .ok_or(())?;
    let mut highlights = BTreeMap::new();
    for raw in raw_highlights {
        let obj = raw.as_object().ok_or(())?;
        let id = validate_highlight_object(obj, None, strict_ids)?;
        if highlights.insert(id, raw.clone()).is_some() {
            return Err(());
        }
    }
    Ok(StateView {
        id: id.to_owned(),
        cfi,
        words_per_minute,
        // Range and precision are `encode`'s rule; absent means unknown.
        fraction: object.get("fraction").and_then(Value::as_f64),
        highlights,
    })
}

fn state_view(state: &ReadingState, strict_ids: bool) -> Result<StateView, ()> {
    let value = serde_json::to_value(state).map_err(|_| ())?;
    parse_state_value(&value, None, strict_ids)
}

fn validate_state_request(state: &ReadingState, book_id: &str) -> Result<(), SyncError> {
    let view = state_view(state, true).map_err(|_| invalid_request())?;
    if view.id != book_id {
        return Err(invalid_request());
    }
    encode(state).map_err(|_| invalid_request())?;
    Ok(())
}

#[derive(Debug)]
pub(crate) enum ProjectionFailure {
    Sqlite(rusqlite::Error),
    Corrupt,
    Invalid,
}

impl ProjectionFailure {
    pub(crate) fn into_error(self) -> SyncError {
        match self {
            Self::Sqlite(error) if is_busy_or_locked(&error) => storage_error(),
            Self::Sqlite(_) | Self::Corrupt | Self::Invalid => storage_error(),
        }
    }
}

pub(crate) fn reading_states_match(
    actual: Option<&ReadingState>,
    expected: Option<&ReadingState>,
) -> Result<bool, ProjectionFailure> {
    match (actual, expected) {
        (None, None) => Ok(true),
        (Some(actual), Some(expected)) => {
            let actual = state_view(actual, false).map_err(|_| ProjectionFailure::Corrupt)?;
            let expected = state_view(expected, true).map_err(|_| ProjectionFailure::Invalid)?;
            Ok(actual.id == expected.id
                && actual.cfi == expected.cfi
                && actual.words_per_minute == expected.words_per_minute
                && actual.fraction == expected.fraction
                && actual.highlights == expected.highlights)
        }
        _ => Ok(false),
    }
}

fn validate_request(request: &ProjectRequest) -> Result<(), SyncError> {
    if !is_fingerprint(&request.book_id)
        || !is_uuid(&request.lease_id)
        || !is_uuid(&request.book_head_id)
        || !(0..=MAX_SAFE_REVISION).contains(&request.revision)
    {
        return Err(invalid_request());
    }
    if let Some(metadata) = request.expected.metadata.as_ref() {
        validate_book_metadata(metadata, &request.book_id)?;
    }
    if let Some(state) = request.expected.state.as_ref() {
        validate_state_request(state, &request.book_id)?;
    }
    if let Some(content) = request.expected.content.as_ref() {
        validate_availability(content)?;
    }
    match request.kind {
        ProjectKind::Live => {
            let heads = request
                .highlight_heads
                .as_ref()
                .ok_or_else(invalid_request)?;
            let next_metadata = request.next_metadata.as_ref().ok_or_else(invalid_request)?;
            let next_state = request.next_state.as_ref().ok_or_else(invalid_request)?;
            validate_book_metadata(next_metadata, &request.book_id)?;
            if let Some(state) = next_state.as_ref() {
                validate_state_request(state, &request.book_id)?;
            }
            let mut highlight_ids = HashSet::new();
            let mut operation_ids = HashSet::new();
            for head in heads {
                if !is_uuid(&head.highlight_id)
                    || !is_uuid(&head.operation_id)
                    || !highlight_ids.insert(head.highlight_id.as_str())
                    || !operation_ids.insert(head.operation_id.as_str())
                {
                    return Err(invalid_request());
                }
            }
        }
        ProjectKind::Tombstone => {
            if request.highlight_heads.is_some()
                || request.next_metadata.is_some()
                || request.next_state.is_some()
            {
                return Err(invalid_request());
            }
        }
    }
    Ok(())
}

fn request_exceeds_head_limit(request: &ProjectRequest) -> bool {
    matches!(request.kind, ProjectKind::Live)
        && request
            .highlight_heads
            .as_ref()
            .is_some_and(|heads| heads.len() > MAX_HEAD_SET)
}

fn request_entity_keys(request: &ProjectRequest) -> BTreeSet<String> {
    let mut keys = BTreeSet::new();
    keys.insert(book_key(&request.book_id));
    if let Some(heads) = request.highlight_heads.as_ref() {
        for head in heads {
            keys.insert(highlight_key(&request.book_id, &head.highlight_id));
        }
    }
    keys
}

fn best_effort_entity_keys(
    raw_document: Option<&str>,
    request: &ProjectRequest,
) -> BTreeSet<String> {
    let mut keys = request_entity_keys(request);
    let Some(raw_document) = raw_document else {
        return keys;
    };
    let Ok(value) = serde_json::from_str::<Value>(raw_document) else {
        return keys;
    };
    let Some(operations) = value
        .pointer("/journal/operations")
        .and_then(Value::as_array)
    else {
        return keys;
    };
    for operation in operations {
        if operation.get("kind").and_then(Value::as_str) == Some("highlight")
            && operation.get("bookId").and_then(Value::as_str) == Some(request.book_id.as_str())
        {
            if let Some(highlight_id) = operation.get("highlightId").and_then(Value::as_str) {
                keys.insert(highlight_key(&request.book_id, highlight_id));
            }
        }
    }
    keys
}

fn parsed_entity_keys(document: &ParsedDocument, request: &ProjectRequest) -> BTreeSet<String> {
    let mut keys = request_entity_keys(request);
    keys.insert(book_key(&request.book_id));
    for operation in &document.operations {
        if operation.kind == StoredKind::Highlight && operation.book_id == request.book_id {
            if let Some(highlight_id) = operation.highlight_id.as_ref() {
                keys.insert(highlight_key(&request.book_id, highlight_id));
            }
        }
    }
    keys
}

fn blocked_result(
    book_id: &str,
    entity_keys: BTreeSet<String>,
    outcome: Outcome,
) -> PublicationResult {
    PublicationResult {
        book_id: book_id.to_owned(),
        outcome: outcome.clone(),
        entities: entity_keys
            .into_iter()
            .map(|entity_key| EntityResult {
                entity_key,
                outcome: outcome.clone(),
            })
            .collect(),
    }
}

fn pick_highlight_block(blocks: &[Outcome]) -> Option<Outcome> {
    blocks
        .iter()
        .find(|outcome| {
            matches!(
                outcome,
                Outcome::Deferred {
                    reason: DeferredReason::AnnotationConflict
                }
            )
        })
        .or_else(|| {
            blocks.iter().find(|outcome| {
                matches!(
                    outcome,
                    Outcome::Deferred {
                        reason: DeferredReason::LocalDivergence
                    }
                )
            })
        })
        .or_else(|| blocks.first())
        .cloned()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StoredKind {
    Book,
    Highlight,
    Progress,
    /// Journal v2 "finished" marker. Parsed and graph-checked so a v2 document
    /// is accepted, but never projected: no planner reads it yet.
    Finished,
}

pub(crate) struct StoredOperation {
    pub(crate) id: String,
    pub(crate) kind: StoredKind,
    pub(crate) book_id: String,
    highlight_id: Option<String>,
    pub(crate) parents: Vec<String>,
    pub(crate) value: Option<Value>,
    pub(crate) entity_key: String,
}

pub(crate) struct ParsedDocument {
    /// The document as decoded; `journal.operations` is in `operations` order.
    pub(crate) value: Value,
    /// Stored journal format version: 1 or 2.
    pub(crate) journal_version: u8,
    pub(crate) operations: Vec<StoredOperation>,
    pub(crate) by_id: HashMap<String, usize>,
    pub(crate) observed: BTreeMap<String, String>,
    pub(crate) heads: BTreeMap<String, Vec<usize>>,
}

pub(crate) enum DocumentParseError {
    Missing,
    Limit,
    Corrupt,
}

pub(crate) fn parse_book_payload(value: &Value, book_id: &str) -> Result<Option<BookMetadata>, ()> {
    if value.is_null() {
        return Ok(None);
    }
    let object = value.as_object().ok_or(())?;
    // Journal v1 stores exactly three keys; journal v2 stores the fifteen keys
    // of BOOK_V2_KEYS. `parse_document` ties the shape to the journal version.
    // Either way only the four-field catalog record is materialized: the native
    // contract is not widened by the v2 enrichment.
    let v1_shape = is_v1_book_value(object);
    let v2_shape = is_v2_book_value(object);
    if !v1_shape && !(v2_shape && validate_catalog_fields(object)) {
        return Err(());
    }
    let metadata = BookMetadata {
        id: book_id.to_owned(),
        title: object
            .get("title")
            .and_then(Value::as_str)
            .ok_or(())?
            .to_owned(),
        author: object
            .get("author")
            .and_then(Value::as_str)
            .ok_or(())?
            .to_owned(),
        filename: object
            .get("filename")
            .and_then(Value::as_str)
            .ok_or(())?
            .to_owned(),
    };
    validate_book_metadata(&metadata, book_id).map_err(|_| ())?;
    Ok(Some(metadata))
}

/// Whether a book value has the journal v1 shape: exactly title, author and
/// filename. The one place that tells v1 from v2, independent of `sources`.
pub(crate) fn is_v1_book_value(object: &Map<String, Value>) -> bool {
    object.len() == 3
        && ["title", "author", "filename"]
            .iter()
            .all(|key| object.contains_key(*key))
}

/// Whether a book value has the journal v2 key set: every key of
/// [`BOOK_V2_KEYS`] and nothing else, except that a development build also wrote
/// `sources`. That key is ignored, so it may be present or absent. Key shape
/// only: the field bounds are `validate_catalog_fields`.
pub(crate) fn is_v2_book_value(object: &Map<String, Value>) -> bool {
    object
        .keys()
        .all(|key| key == "sources" || BOOK_V2_KEYS.contains(&key.as_str()))
        && BOOK_V2_KEYS.iter().all(|key| object.contains_key(*key))
}

/// The keys every journal v2 book value must carry. `sources`, which a
/// development build wrote, is tolerated but neither required nor read.
const BOOK_V2_KEYS: [&str; 15] = [
    "title",
    "author",
    "filename",
    "subtitle",
    "titleSort",
    "authors",
    "published",
    "series",
    "seriesIndex",
    "publisher",
    "language",
    "isbn10",
    "isbn13",
    "subjects",
    "pages",
];

/// Bounds of a v2 book value, mirroring `validBook` in `src/lib/sync/journal.ts`.
/// Strings that TypeScript bounds by `.length` are counted in UTF-16 units here.
const MAX_V2_TEXT_UNITS: usize = 4096;
const MAX_V2_SMALL_BYTES: usize = 1024;
const MAX_V2_AUTHORS: usize = 32;
const MAX_V2_SUBJECTS: usize = 32;
const MAX_V2_SERIES_INDEX: f64 = 1e6;
const MAX_V2_PAGES: u64 = 10_000_000;

/// The shapes of the enrichment fields that every v2 book value and every
/// discovered file's metadata share (everything of `validBook` but `filename`).
fn validate_catalog_fields(object: &Map<String, Value>) -> bool {
    let text = |value: &Value| {
        value
            .as_str()
            .is_some_and(|s| s.encode_utf16().count() <= MAX_V2_TEXT_UNITS)
    };
    let small = is_small_text;
    let nullable = |key: &str, check: &dyn Fn(&Value) -> bool| {
        object
            .get(key)
            .is_some_and(|value| value.is_null() || check(value))
    };
    let isbn = |value: &Value, digits: usize, check_digit_x: bool| {
        value.as_str().is_some_and(|s| {
            let bytes = s.as_bytes();
            bytes.len() == digits
                && bytes[..digits - 1].iter().all(u8::is_ascii_digit)
                && (bytes[digits - 1].is_ascii_digit()
                    || (check_digit_x && bytes[digits - 1] == b'X'))
        })
    };
    let authors_ok = object
        .get("authors")
        .and_then(Value::as_array)
        .is_some_and(|authors| {
            authors.len() <= MAX_V2_AUTHORS
                && authors.iter().all(|author| {
                    author.as_object().is_some_and(|a| {
                        a.len() == 2
                            && a.get("name").is_some_and(text)
                            && a.get("sort").is_some_and(text)
                    })
                })
        });
    let subjects_ok = object
        .get("subjects")
        .and_then(Value::as_array)
        .is_some_and(|subjects| subjects.len() <= MAX_V2_SUBJECTS && subjects.iter().all(small));
    object.get("titleSort").is_some_and(text)
        && nullable("subtitle", &text)
        && nullable("published", &|v| v.as_str().is_some_and(is_partial_date))
        && nullable("series", &small)
        && nullable("publisher", &small)
        && nullable("language", &small)
        && nullable("isbn10", &|v| isbn(v, 10, true))
        && nullable("isbn13", &|v| isbn(v, 13, false))
        && nullable("seriesIndex", &|v| {
            v.as_f64()
                .is_some_and(|n| n.is_finite() && (0.0..=MAX_V2_SERIES_INDEX).contains(&n))
        })
        && nullable("pages", &|v| v.as_u64().is_some_and(|n| n <= MAX_V2_PAGES))
        && authors_ok
        && subjects_ok
}

/// A JSON string of at most 1,024 bytes (a revision, a series, a subject).
fn is_small_text(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| s.len() <= MAX_V2_SMALL_BYTES)
}

/// `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, digits only.
fn is_partial_date(raw: &str) -> bool {
    let parts: Vec<&str> = raw.split('-').collect();
    parts.len() <= 3
        && parts
            .iter()
            .zip([4usize, 2, 2])
            .all(|(part, width)| part.len() == width && part.bytes().all(|b| b.is_ascii_digit()))
}

fn parse_highlight_payload(value: &Value, highlight_id: &str) -> Result<Option<Value>, ()> {
    if value.is_null() {
        return Ok(None);
    }
    let object = value.as_object().ok_or(())?;
    validate_highlight_object(object, Some(highlight_id), true)?;
    Ok(Some(value.clone()))
}

fn validate_progress_payload(value: &Value) -> Result<(), ()> {
    if value.is_null() {
        return Ok(());
    }
    let object = value.as_object().ok_or(())?;
    // Journal v1: three keys. Journal v2 adds `fraction`; `parse_document`
    // ties the shape to the journal version.
    let v1_shape = object.len() == 3
        && ["cfi", "wordsPerMinute", "readAt"]
            .iter()
            .all(|key| object.contains_key(*key));
    let v2_shape = object.len() == 4
        && ["cfi", "wordsPerMinute", "readAt", "fraction"]
            .iter()
            .all(|key| object.contains_key(*key));
    if !v1_shape && !v2_shape {
        return Err(());
    }
    match object.get("fraction") {
        None | Some(Value::Null) => {}
        Some(Value::Number(number)) => {
            // At most three decimals in 0..=1, as `validValue` requires.
            let fraction = number.as_f64().ok_or(())?;
            if !(0.0..=1.0).contains(&fraction) || (fraction * 1000.0).round() / 1000.0 != fraction
            {
                return Err(());
            }
        }
        _ => return Err(()),
    }
    match object.get("cfi") {
        Some(Value::Null) => {}
        Some(Value::String(cfi)) if cfi.len() <= 8192 => {}
        _ => return Err(()),
    }
    object
        .get("wordsPerMinute")
        .and_then(Value::as_u64)
        .filter(|value| (60..=800).contains(value))
        .ok_or(())?;
    let read_at = object.get("readAt").and_then(Value::as_str).ok_or(())?;
    if read_at.is_empty() || read_at.len() > 64 {
        return Err(());
    }
    Ok(())
}

/// Journal v2 "finished" value: a tombstone or exactly `{finishedAt}`.
fn validate_finished_payload(value: &Value) -> Result<(), ()> {
    if value.is_null() {
        return Ok(());
    }
    let object = value.as_object().ok_or(())?;
    let finished_at = object.get("finishedAt").and_then(Value::as_str).ok_or(())?;
    if object.len() != 1 || finished_at.is_empty() || finished_at.len() > 64 {
        return Err(());
    }
    Ok(())
}

/// The crate's one bounded decoder of a stored or proposed sync document.
pub(crate) fn parse_document(
    raw_document: Option<&str>,
) -> Result<ParsedDocument, DocumentParseError> {
    let Some(raw_document) = raw_document else {
        return Err(DocumentParseError::Missing);
    };
    if raw_document.len() > MAX_JOURNAL_BYTES {
        return Err(DocumentParseError::Limit);
    }
    let value: Value =
        serde_json::from_str(raw_document).map_err(|_| DocumentParseError::Corrupt)?;
    let object = value.as_object().ok_or(DocumentParseError::Corrupt)?;
    if object.get("version").and_then(Value::as_u64) != Some(1) {
        return Err(DocumentParseError::Corrupt);
    }
    let journal = object
        .get("journal")
        .and_then(Value::as_object)
        .ok_or(DocumentParseError::Corrupt)?;
    // The outer document stays at version 1; the journal inside is v1 or v2.
    let journal_version = journal
        .get("version")
        .and_then(Value::as_u64)
        .filter(|version| matches!(version, 1 | 2))
        .ok_or(DocumentParseError::Corrupt)?;
    let raw_operations = journal
        .get("operations")
        .and_then(Value::as_array)
        .ok_or(DocumentParseError::Corrupt)?;
    if raw_operations.len() > MAX_JOURNAL_OPERATIONS {
        return Err(DocumentParseError::Limit);
    }
    let raw_observed = object
        .get("observed")
        .and_then(Value::as_object)
        .ok_or(DocumentParseError::Corrupt)?;
    let mut observed = BTreeMap::new();
    for (key, value) in raw_observed {
        let value = value.as_str().ok_or(DocumentParseError::Corrupt)?;
        observed.insert(key.clone(), value.to_owned());
    }

    let mut operations = Vec::with_capacity(raw_operations.len());
    let mut by_id = HashMap::with_capacity(raw_operations.len());
    for raw in raw_operations {
        let operation = raw.as_object().ok_or(DocumentParseError::Corrupt)?;
        let id = operation
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| is_uuid(id))
            .ok_or(DocumentParseError::Corrupt)?
            .to_owned();
        if by_id.contains_key(&id) {
            return Err(DocumentParseError::Corrupt);
        }
        let kind_raw = operation
            .get("kind")
            .and_then(Value::as_str)
            .ok_or(DocumentParseError::Corrupt)?;
        let kind = match kind_raw {
            "book" => StoredKind::Book,
            "highlight" => StoredKind::Highlight,
            "progress" => StoredKind::Progress,
            "finished" if journal_version == 2 => StoredKind::Finished,
            _ => return Err(DocumentParseError::Corrupt),
        };
        let book_id = operation
            .get("bookId")
            .and_then(Value::as_str)
            .filter(|book_id| is_fingerprint(book_id))
            .ok_or(DocumentParseError::Corrupt)?
            .to_owned();
        let highlight_id = match kind {
            StoredKind::Highlight => Some(
                operation
                    .get("highlightId")
                    .and_then(Value::as_str)
                    .filter(|id| is_uuid(id))
                    .ok_or(DocumentParseError::Corrupt)?
                    .to_owned(),
            ),
            _ => None,
        };
        let device_id = match kind {
            StoredKind::Progress => Some(
                operation
                    .get("deviceId")
                    .and_then(Value::as_str)
                    .filter(|id| is_uuid(id))
                    .ok_or(DocumentParseError::Corrupt)?,
            ),
            _ => None,
        };
        let expected_keys: &[&str] = match kind {
            StoredKind::Book | StoredKind::Finished => {
                &["id", "kind", "bookId", "parents", "value"]
            }
            StoredKind::Highlight => &["id", "kind", "bookId", "highlightId", "parents", "value"],
            StoredKind::Progress => &["id", "kind", "bookId", "deviceId", "parents", "value"],
        };
        if operation.len() != expected_keys.len()
            || !expected_keys.iter().all(|key| operation.contains_key(*key))
        {
            return Err(DocumentParseError::Corrupt);
        }
        let raw_parents = operation
            .get("parents")
            .and_then(Value::as_array)
            .ok_or(DocumentParseError::Corrupt)?;
        let mut parents = Vec::with_capacity(raw_parents.len());
        let mut seen_parents = HashSet::new();
        for parent in raw_parents {
            let parent = parent
                .as_str()
                .filter(|parent| is_uuid(parent))
                .ok_or(DocumentParseError::Corrupt)?;
            if !seen_parents.insert(parent) {
                return Err(DocumentParseError::Corrupt);
            }
            parents.push(parent.to_owned());
        }
        if parents.len() > MAX_HEAD_SET {
            return Err(DocumentParseError::Limit);
        }
        let raw_value = operation.get("value").ok_or(DocumentParseError::Corrupt)?;
        let value = match raw_value {
            Value::Null => None,
            Value::Object(_) => Some(raw_value.clone()),
            _ => return Err(DocumentParseError::Corrupt),
        };
        match kind {
            StoredKind::Book => {
                if let Some(value) = &value {
                    parse_book_payload(value, &book_id).map_err(|_| DocumentParseError::Corrupt)?;
                    // v1 documents carry only v1 values and v2 documents only v2;
                    // parse_book_payload accepted the value, so it is one or the other.
                    let is_v2_value = value.as_object().is_some_and(|o| !is_v1_book_value(o));
                    if is_v2_value != (journal_version == 2) {
                        return Err(DocumentParseError::Corrupt);
                    }
                }
            }
            StoredKind::Highlight => {
                let highlight_id = highlight_id.as_deref().ok_or(DocumentParseError::Corrupt)?;
                if let Some(value) = &value {
                    parse_highlight_payload(value, highlight_id)
                        .map_err(|_| DocumentParseError::Corrupt)?;
                }
            }
            StoredKind::Progress => {
                if let Some(value) = &value {
                    validate_progress_payload(value).map_err(|_| DocumentParseError::Corrupt)?;
                    let is_v2_value = value.as_object().is_some_and(|o| o.len() == 4);
                    if is_v2_value != (journal_version == 2) {
                        return Err(DocumentParseError::Corrupt);
                    }
                }
            }
            StoredKind::Finished => {
                if let Some(value) = &value {
                    validate_finished_payload(value).map_err(|_| DocumentParseError::Corrupt)?;
                }
            }
        }
        let entity_key = match kind {
            StoredKind::Book => book_key(&book_id),
            StoredKind::Highlight => highlight_key(&book_id, highlight_id.as_deref().unwrap_or("")),
            StoredKind::Progress => {
                format!("{book_id}/progress/{}", device_id.unwrap_or(""))
            }
            StoredKind::Finished => format!("{book_id}/finished"),
        };
        let index = operations.len();
        by_id.insert(id.clone(), index);
        operations.push(StoredOperation {
            id,
            kind,
            book_id,
            highlight_id,
            parents,
            value,
            entity_key,
        });
    }

    let mut children = vec![Vec::new(); operations.len()];
    let mut indegree = vec![0usize; operations.len()];
    for (index, operation) in operations.iter().enumerate() {
        indegree[index] = operation.parents.len();
        for parent in &operation.parents {
            let parent_index = *by_id.get(parent).ok_or(DocumentParseError::Corrupt)?;
            if operations[parent_index].entity_key != operation.entity_key {
                return Err(DocumentParseError::Corrupt);
            }
            children[parent_index].push(index);
        }
    }
    let mut queue: VecDeque<usize> = operations
        .iter()
        .enumerate()
        .filter(|(_, operation)| operation.parents.is_empty())
        .map(|(index, _)| index)
        .collect();
    let mut processed = 0usize;
    while let Some(index) = queue.pop_front() {
        processed += 1;
        for &child in &children[index] {
            indegree[child] -= 1;
            if indegree[child] == 0 {
                queue.push_back(child);
            }
        }
    }
    if processed != operations.len() {
        return Err(DocumentParseError::Corrupt);
    }

    let superseded: HashSet<&str> = operations
        .iter()
        .flat_map(|operation| operation.parents.iter().map(String::as_str))
        .collect();
    let mut heads: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (index, operation) in operations.iter().enumerate() {
        if !superseded.contains(operation.id.as_str()) {
            heads
                .entry(operation.entity_key.clone())
                .or_default()
                .push(index);
        }
    }
    if heads.values().any(|indices| indices.len() > MAX_HEAD_SET) {
        return Err(DocumentParseError::Limit);
    }
    Ok(ParsedDocument {
        value,
        journal_version: journal_version as u8,
        operations,
        by_id,
        observed,
        heads,
    })
}

/// Whether the stored journal lists `book_id` as a live, unconflicted book:
/// exactly one book head with non-null metadata. A missing, unreadable or
/// over-limit document lists no book, so callers fail closed.
pub(crate) fn live_journal_book(raw_document: Option<&str>, book_id: &str) -> bool {
    let Ok(document) = parse_document(raw_document) else {
        return false;
    };
    let Some(indices) = document.heads.get(&book_key(book_id)) else {
        return false;
    };
    let [index] = indices.as_slice() else {
        return false;
    };
    let operation = &document.operations[*index];
    operation.kind == StoredKind::Book && operation.book_id == book_id && operation.value.is_some()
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

pub(crate) fn book_matches_expected(actual: Option<&BookRecord>, expected: &Expected) -> bool {
    match (actual, expected.metadata.as_ref()) {
        (None, None) => !expected.removed,
        (Some(actual), Some(expected_metadata)) => {
            actual.metadata == *expected_metadata && actual.removed == expected.removed
        }
        _ => false,
    }
}

pub(crate) fn content_matches_expected(
    actual: Option<ContentAvailability>,
    expected: Option<&Availability>,
) -> bool {
    match (actual, expected) {
        (None, None) => true,
        (
            Some(ContentAvailability::Present {
                generation,
                byte_length,
            }),
            Some(Availability::Present {
                generation: expected_generation,
                byte_length: expected_byte_length,
            }),
        ) => generation == *expected_generation && byte_length == *expected_byte_length,
        (
            Some(ContentAvailability::Absent { generation }),
            Some(Availability::Absent {
                generation: expected_generation,
            }),
        ) => generation == *expected_generation,
        _ => false,
    }
}

pub(crate) fn read_local_state(
    transaction: &Transaction<'_>,
    book_id: &str,
) -> Result<Option<ReadingState>, ProjectionFailure> {
    let payload: Option<String> = transaction
        .query_row(
            "SELECT payload FROM reading_states WHERE book_id=?1",
            [book_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(ProjectionFailure::Sqlite)?;
    match payload {
        None => Ok(None),
        Some(payload) => ReadingState::from_stored(&payload)
            .map(Some)
            .map_err(|_| ProjectionFailure::Corrupt),
    }
}

#[derive(Debug, Clone)]
enum BookWrite {
    Update { metadata: BookMetadata },
    Restore,
    InsertLive { metadata: BookMetadata },
    SetRemoved,
    InsertRemoved { metadata: BookMetadata },
}

struct ApplyWrites {
    new_revision: i64,
    book_write: Option<BookWrite>,
    /// The journal value behind `book_write`; none for a removal.
    catalog: Option<Value>,
    create_absent_content: bool,
    state_payload: Option<String>,
    document: String,
}

enum ProjectionDecision {
    Stop(PublicationResult),
    Apply {
        result: PublicationResult,
        writes: ApplyWrites,
    },
}

struct TxAction {
    result: PublicationResult,
    commit: bool,
}

fn entity_outcomes(
    entity_keys: &BTreeSet<String>,
    book_key: &str,
    highlight_prefix: &str,
    book_changed: bool,
    changed_highlights: &HashSet<String>,
    revision: i64,
) -> Vec<EntityResult> {
    entity_keys
        .iter()
        .map(|key| {
            let changed = if key == book_key {
                book_changed
            } else if let Some(highlight_id) = key.strip_prefix(highlight_prefix) {
                changed_highlights.contains(highlight_id)
            } else {
                false
            };
            let outcome = if changed {
                Outcome::Applied { revision }
            } else {
                Outcome::Unchanged { revision }
            };
            EntityResult {
                entity_key: key.clone(),
                outcome,
            }
        })
        .collect()
}

fn is_causal_descendant(
    document: &ParsedDocument,
    head_index: usize,
    ancestor_id: &str,
) -> Result<bool, ProjectionFailure> {
    let mut seen = HashSet::new();
    let mut pending = VecDeque::new();
    for parent in &document.operations[head_index].parents {
        if parent == ancestor_id {
            return Ok(true);
        }
        let &index = document
            .by_id
            .get(parent)
            .ok_or(ProjectionFailure::Corrupt)?;
        if seen.insert(index) {
            pending.push_back(index);
        }
    }
    while let Some(index) = pending.pop_front() {
        for parent in &document.operations[index].parents {
            if parent == ancestor_id {
                return Ok(true);
            }
            let &parent_index = document
                .by_id
                .get(parent)
                .ok_or(ProjectionFailure::Corrupt)?;
            if seen.insert(parent_index) {
                pending.push_back(parent_index);
            }
        }
    }
    Ok(false)
}

fn plan_live(
    request: &ProjectRequest,
    document: &ParsedDocument,
    entity_keys: &BTreeSet<String>,
) -> Result<ProjectionDecision, ProjectionFailure> {
    let book_key = book_key(&request.book_id);
    let book_heads = document.heads.get(&book_key).cloned().unwrap_or_default();
    if book_heads.len() > 1 {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Refused {
                reason: RefusedReason::BookConflict,
            },
        )));
    }
    let Some(&head_index) = book_heads.first() else {
        let outcome = if request.expected.removed {
            Outcome::Refused {
                reason: RefusedReason::Removed,
            }
        } else {
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            }
        };
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            outcome,
        )));
    };
    let head = &document.operations[head_index];
    if head.id != request.book_head_id {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection,
            },
        )));
    }
    let Some(head_metadata_value) = head.value.as_ref() else {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Refused {
                reason: RefusedReason::Removed,
            },
        )));
    };
    let head_metadata = parse_book_payload(head_metadata_value, &request.book_id)
        .map_err(|_| ProjectionFailure::Corrupt)?
        .ok_or(ProjectionFailure::Corrupt)?;
    let next_metadata = request
        .next_metadata
        .as_ref()
        .ok_or(ProjectionFailure::Invalid)?;

    let book_changed = if request.expected.removed {
        let Some(previous_id) = document.observed.get(&book_key) else {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Refused {
                    reason: RefusedReason::Removed,
                },
            )));
        };
        let Some(&previous_index) = document.by_id.get(previous_id) else {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Refused {
                    reason: RefusedReason::Removed,
                },
            )));
        };
        let previous = &document.operations[previous_index];
        if previous.kind != StoredKind::Book
            || previous.book_id != request.book_id
            || previous.value.is_some()
        {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Refused {
                    reason: RefusedReason::Removed,
                },
            )));
        }
        if !is_causal_descendant(document, head_index, &previous.id)? {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Refused {
                    reason: RefusedReason::Removed,
                },
            )));
        }
        if request.expected.metadata.as_ref() != Some(&head_metadata)
            || next_metadata != &head_metadata
        {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                },
            )));
        }
        if let Some(ancestor_value) =
            last_causal_live_ancestor_value(document, previous_index, &request.book_id)?
        {
            let ancestor_metadata = parse_book_payload(&ancestor_value, &request.book_id)
                .map_err(|_| ProjectionFailure::Corrupt)?
                .ok_or(ProjectionFailure::Corrupt)?;
            if ancestor_metadata != head_metadata {
                return Ok(ProjectionDecision::Stop(blocked_result(
                    &request.book_id,
                    entity_keys.clone(),
                    Outcome::Deferred {
                        reason: DeferredReason::LocalDivergence,
                    },
                )));
            }
        }
        true
    } else {
        if next_metadata != &head_metadata {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                },
            )));
        }
        match document.observed.get(&book_key) {
            Some(previous_id) => {
                let Some(&previous_index) = document.by_id.get(previous_id) else {
                    return Ok(ProjectionDecision::Stop(blocked_result(
                        &request.book_id,
                        entity_keys.clone(),
                        Outcome::Deferred {
                            reason: DeferredReason::LocalDivergence,
                        },
                    )));
                };
                let previous = &document.operations[previous_index];
                if previous.kind != StoredKind::Book || previous.book_id != request.book_id {
                    return Ok(ProjectionDecision::Stop(blocked_result(
                        &request.book_id,
                        entity_keys.clone(),
                        Outcome::Deferred {
                            reason: DeferredReason::LocalDivergence,
                        },
                    )));
                }
                let Some(previous_value) = previous.value.as_ref() else {
                    return Ok(ProjectionDecision::Stop(blocked_result(
                        &request.book_id,
                        entity_keys.clone(),
                        Outcome::Refused {
                            reason: RefusedReason::Removed,
                        },
                    )));
                };
                let previous_metadata = parse_book_payload(previous_value, &request.book_id)
                    .map_err(|_| ProjectionFailure::Corrupt)?
                    .ok_or(ProjectionFailure::Corrupt)?;
                if request.expected.metadata.as_ref() != Some(&previous_metadata) {
                    return Ok(ProjectionDecision::Stop(blocked_result(
                        &request.book_id,
                        entity_keys.clone(),
                        Outcome::Deferred {
                            reason: DeferredReason::LocalDivergence,
                        },
                    )));
                }
                previous.id != head.id
            }
            None => {
                if request.expected.metadata.is_some() {
                    return Ok(ProjectionDecision::Stop(blocked_result(
                        &request.book_id,
                        entity_keys.clone(),
                        Outcome::Deferred {
                            reason: DeferredReason::LocalDivergence,
                        },
                    )));
                }
                true
            }
        }
    };

    let local_view = match request.expected.state.as_ref() {
        Some(state) => Some(state_view(state, true).map_err(|_| ProjectionFailure::Invalid)?),
        None => None,
    };
    let local_highlights = local_view
        .as_ref()
        .map(|view| view.highlights.clone())
        .unwrap_or_default();
    let base_cfi = local_view.as_ref().and_then(|view| view.cfi.clone());
    let base_wpm = local_view
        .as_ref()
        .map(|view| view.words_per_minute)
        .unwrap_or(225);
    let base_fraction = local_view.as_ref().and_then(|view| view.fraction);
    let selection: HashMap<&str, &str> = request
        .highlight_heads
        .as_ref()
        .ok_or(ProjectionFailure::Invalid)?
        .iter()
        .map(|head| (head.highlight_id.as_str(), head.operation_id.as_str()))
        .collect();
    let prefix = highlight_prefix(&request.book_id);
    let highlight_head_keys: Vec<(String, Vec<usize>)> = document
        .heads
        .iter()
        .filter(|(key, _)| key.starts_with(&prefix))
        .map(|(key, indices)| (key.clone(), indices.clone()))
        .collect();
    if highlight_head_keys
        .iter()
        .any(|(_, indices)| indices.len() > 1)
    {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Deferred {
                reason: DeferredReason::AnnotationConflict,
            },
        )));
    }

    let mut blocks = Vec::new();
    let mut seen_selected = HashSet::new();
    let mut changed_ids = HashSet::new();
    let mut changed_heads: Vec<(String, Option<Value>)> = Vec::new();
    let mut observed_updates: Vec<(String, String)> = Vec::new();
    for (key, indices) in &highlight_head_keys {
        let Some(&head_index) = indices.first() else {
            continue;
        };
        let head = &document.operations[head_index];
        let highlight_id = head
            .highlight_id
            .as_ref()
            .ok_or(ProjectionFailure::Corrupt)?
            .clone();
        let selected_operation = selection.get(highlight_id.as_str()).copied();
        if let Some(selected_operation) = selected_operation {
            seen_selected.insert(highlight_id.clone());
            if selected_operation != head.id {
                blocks.push(Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                });
                continue;
            }
        }
        let previous_value = match document.observed.get(key) {
            Some(previous_id) => {
                let Some(&previous_index) = document.by_id.get(previous_id) else {
                    blocks.push(Outcome::Deferred {
                        reason: DeferredReason::LocalDivergence,
                    });
                    continue;
                };
                let previous = &document.operations[previous_index];
                if previous.kind != StoredKind::Highlight
                    || previous.book_id != request.book_id
                    || previous.highlight_id.as_deref() != Some(highlight_id.as_str())
                {
                    blocks.push(Outcome::Deferred {
                        reason: DeferredReason::LocalDivergence,
                    });
                    continue;
                }
                previous.value.clone()
            }
            None => None,
        };
        let local_value = local_highlights.get(&highlight_id).cloned();
        if local_value != previous_value {
            blocks.push(Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            });
            continue;
        }
        let changed = document.observed.get(key).map(String::as_str) != Some(head.id.as_str());
        if changed && selected_operation.is_none() {
            blocks.push(Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            });
            continue;
        }
        if changed {
            changed_ids.insert(highlight_id.clone());
            changed_heads.push((highlight_id.clone(), head.value.clone()));
            observed_updates.push((key.clone(), head.id.clone()));
        }
    }
    if let Some(block) = pick_highlight_block(&blocks) {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            block,
        )));
    }
    for selected_id in selection.keys() {
        if !seen_selected.contains(*selected_id) {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                },
            )));
        }
    }

    let next_state_slot = request
        .next_state
        .as_ref()
        .ok_or(ProjectionFailure::Invalid)?;
    let next_view = match next_state_slot.as_ref() {
        Some(state) => Some(state_view(state, true).map_err(|_| ProjectionFailure::Invalid)?),
        None => None,
    };
    if let Some(next_view) = next_view.as_ref() {
        if next_view.cfi != base_cfi
            || next_view.words_per_minute != base_wpm
            || next_view.fraction != base_fraction
        {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                },
            )));
        }
        for (highlight_id, head_value) in &changed_heads {
            match head_value {
                Some(head_value) => {
                    if next_view.highlights.get(highlight_id) != Some(head_value) {
                        return Ok(ProjectionDecision::Stop(blocked_result(
                            &request.book_id,
                            entity_keys.clone(),
                            Outcome::Refused {
                                reason: RefusedReason::InvalidSelection,
                            },
                        )));
                    }
                }
                None => {
                    if next_view.highlights.contains_key(highlight_id) {
                        return Ok(ProjectionDecision::Stop(blocked_result(
                            &request.book_id,
                            entity_keys.clone(),
                            Outcome::Refused {
                                reason: RefusedReason::InvalidSelection,
                            },
                        )));
                    }
                }
            }
        }
        let mut intended = local_highlights.clone();
        for (highlight_id, head_value) in &changed_heads {
            match head_value {
                Some(value) => {
                    intended.insert(highlight_id.clone(), value.clone());
                }
                None => {
                    intended.remove(highlight_id);
                }
            }
        }
        if next_view.highlights != intended {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                },
            )));
        }
        if local_view.is_none() && changed_ids.is_empty() {
            return Ok(ProjectionDecision::Stop(blocked_result(
                &request.book_id,
                entity_keys.clone(),
                Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                },
            )));
        }
    } else if local_view.is_some() || !changed_ids.is_empty() {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
        )));
    }

    let any_applied = book_changed || !changed_ids.is_empty();
    let prefix = highlight_prefix(&request.book_id);
    if !any_applied {
        let entities = entity_outcomes(
            entity_keys,
            &book_key,
            &prefix,
            false,
            &changed_ids,
            request.revision,
        );
        return Ok(ProjectionDecision::Stop(PublicationResult {
            book_id: request.book_id.clone(),
            outcome: Outcome::Unchanged {
                revision: request.revision,
            },
            entities,
        }));
    }
    let Some(new_revision) = next_revision(request.revision) else {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
        )));
    };
    let mut observed = document.observed.clone();
    if book_changed {
        observed.insert(book_key.clone(), head.id.clone());
    }
    for (key, operation_id) in observed_updates {
        observed.insert(key, operation_id);
    }
    let updated_value = replace_observed(document.value.clone(), &observed)?;
    let updated_document =
        serde_json::to_string(&updated_value).map_err(|_| ProjectionFailure::Corrupt)?;
    if updated_document.len() > MAX_JOURNAL_BYTES {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
        )));
    }
    let book_write = if book_changed {
        if request.expected.removed {
            Some(BookWrite::Restore)
        } else if request.expected.metadata.is_some() {
            Some(BookWrite::Update {
                metadata: next_metadata.clone(),
            })
        } else {
            Some(BookWrite::InsertLive {
                metadata: next_metadata.clone(),
            })
        }
    } else {
        None
    };
    let state_payload = match next_state_slot.as_ref() {
        Some(next_state) => {
            let changed = !reading_states_match(request.expected.state.as_ref(), Some(next_state))?;
            if changed {
                Some(encode(next_state).map_err(|_| ProjectionFailure::Invalid)?)
            } else {
                None
            }
        }
        None => None,
    };
    let entities = entity_outcomes(
        entity_keys,
        &book_key,
        &prefix,
        book_changed,
        &changed_ids,
        new_revision,
    );
    Ok(ProjectionDecision::Apply {
        result: PublicationResult {
            book_id: request.book_id.clone(),
            outcome: Outcome::Applied {
                revision: new_revision,
            },
            entities,
        },
        writes: ApplyWrites {
            new_revision,
            book_write,
            catalog: book_changed.then(|| head_metadata_value.clone()),
            create_absent_content: !request.expected.removed && request.expected.content.is_none(),
            state_payload,
            document: updated_document,
        },
    })
}

/// Full stored value of the unique nearest causal live book ancestor of
/// `head_index`, with the ignored legacy `sources` key removed.
///
/// Returns `None` when no live ancestor exists or the nearest candidates
/// disagree on the full value. The returned value keeps the stored journal
/// version's shape (journal v1: three keys; journal v2: the fifteen v2 book
/// keys in `BOOK_V2_KEYS`).
pub(crate) fn last_causal_live_ancestor_value(
    document: &ParsedDocument,
    head_index: usize,
    book_id: &str,
) -> Result<Option<Value>, ProjectionFailure> {
    let head = &document.operations[head_index];
    let mut queue = VecDeque::new();
    let mut distances = HashMap::new();
    for parent in &head.parents {
        let Some(&parent_index) = document.by_id.get(parent) else {
            return Err(ProjectionFailure::Corrupt);
        };
        distances.insert(parent_index, 1usize);
        queue.push_back(parent_index);
    }
    let mut best_distance: Option<usize> = None;
    let mut candidates: Vec<Value> = Vec::new();
    while let Some(index) = queue.pop_front() {
        let distance = *distances.get(&index).unwrap_or(&usize::MAX);
        if best_distance.is_some_and(|best| distance > best) {
            continue;
        }
        let operation = &document.operations[index];
        if operation.kind != StoredKind::Book || operation.book_id != book_id {
            continue;
        }
        if let Some(value) = operation.value.as_ref() {
            let mut value = value.clone();
            if let Some(object) = value.as_object_mut() {
                object.remove("sources");
            }
            parse_book_payload(&value, book_id)
                .map_err(|_| ProjectionFailure::Corrupt)?
                .ok_or(ProjectionFailure::Corrupt)?;
            match best_distance {
                None => {
                    best_distance = Some(distance);
                    candidates.push(value);
                }
                Some(best) if distance < best => {
                    best_distance = Some(distance);
                    candidates.clear();
                    candidates.push(value);
                }
                Some(best) if distance == best => candidates.push(value),
                _ => {}
            }
            continue;
        }
        if best_distance.is_some_and(|best| distance >= best) {
            continue;
        }
        for parent in &operation.parents {
            let Some(&parent_index) = document.by_id.get(parent) else {
                return Err(ProjectionFailure::Corrupt);
            };
            if !distances.contains_key(&parent_index) {
                distances.insert(parent_index, distance + 1);
                queue.push_back(parent_index);
            }
        }
    }
    if candidates.is_empty() {
        return Ok(None);
    }
    let first = candidates[0].clone();
    if candidates.iter().all(|candidate| candidate == &first) {
        Ok(Some(first))
    } else {
        Ok(None)
    }
}

fn plan_tombstone(
    request: &ProjectRequest,
    document: &ParsedDocument,
    entity_keys: &BTreeSet<String>,
) -> Result<ProjectionDecision, ProjectionFailure> {
    let book_key = book_key(&request.book_id);
    let book_heads = document.heads.get(&book_key).cloned().unwrap_or_default();
    if book_heads.len() > 1 {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Refused {
                reason: RefusedReason::BookConflict,
            },
        )));
    }
    let Some(&head_index) = book_heads.first() else {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
        )));
    };
    let head = &document.operations[head_index];
    if head.id != request.book_head_id || head.value.is_some() {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection,
            },
        )));
    }

    let mut persist_metadata: Option<BookMetadata> = None;
    match document.observed.get(&book_key) {
        Some(previous_id) => {
            let Some(&previous_index) = document.by_id.get(previous_id) else {
                return Ok(ProjectionDecision::Stop(blocked_result(
                    &request.book_id,
                    entity_keys.clone(),
                    Outcome::Deferred {
                        reason: DeferredReason::LocalDivergence,
                    },
                )));
            };
            let previous = &document.operations[previous_index];
            if previous.kind != StoredKind::Book || previous.book_id != request.book_id {
                return Ok(ProjectionDecision::Stop(blocked_result(
                    &request.book_id,
                    entity_keys.clone(),
                    Outcome::Deferred {
                        reason: DeferredReason::LocalDivergence,
                    },
                )));
            }
            if let Some(previous_value) = previous.value.as_ref() {
                let previous_metadata = parse_book_payload(previous_value, &request.book_id)
                    .map_err(|_| ProjectionFailure::Corrupt)?
                    .ok_or(ProjectionFailure::Corrupt)?;
                if request.expected.removed
                    || request.expected.metadata.as_ref() != Some(&previous_metadata)
                {
                    return Ok(ProjectionDecision::Stop(blocked_result(
                        &request.book_id,
                        entity_keys.clone(),
                        Outcome::Deferred {
                            reason: DeferredReason::LocalDivergence,
                        },
                    )));
                }
            }
            if previous.id == head.id
                && (request.expected.removed || request.expected.metadata.is_none())
            {
                return Ok(ProjectionDecision::Stop(PublicationResult {
                    book_id: request.book_id.clone(),
                    outcome: Outcome::Unchanged {
                        revision: request.revision,
                    },
                    entities: vec![EntityResult {
                        entity_key: book_key,
                        outcome: Outcome::Unchanged {
                            revision: request.revision,
                        },
                    }],
                }));
            }
        }
        None => {
            if request.expected.metadata.is_some() {
                return Ok(ProjectionDecision::Stop(blocked_result(
                    &request.book_id,
                    entity_keys.clone(),
                    Outcome::Deferred {
                        reason: DeferredReason::LocalDivergence,
                    },
                )));
            }
            persist_metadata =
                match last_causal_live_ancestor_value(document, head_index, &request.book_id)? {
                    Some(value) => parse_book_payload(&value, &request.book_id)
                        .map_err(|_| ProjectionFailure::Corrupt)?,
                    None => None,
                };
        }
    }

    let Some(new_revision) = next_revision(request.revision) else {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
        )));
    };
    let mut observed = document.observed.clone();
    observed.insert(book_key.clone(), head.id.clone());
    let updated_value = replace_observed(document.value.clone(), &observed)?;
    let updated_document =
        serde_json::to_string(&updated_value).map_err(|_| ProjectionFailure::Corrupt)?;
    if updated_document.len() > MAX_JOURNAL_BYTES {
        return Ok(ProjectionDecision::Stop(blocked_result(
            &request.book_id,
            entity_keys.clone(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
        )));
    }
    let (book_write, create_absent_content) = if request.expected.metadata.is_some() {
        (Some(BookWrite::SetRemoved), false)
    } else if let Some(metadata) = persist_metadata {
        (
            Some(BookWrite::InsertRemoved { metadata }),
            request.expected.content.is_none(),
        )
    } else {
        (None, false)
    };
    Ok(ProjectionDecision::Apply {
        result: PublicationResult {
            book_id: request.book_id.clone(),
            outcome: Outcome::Applied {
                revision: new_revision,
            },
            entities: vec![EntityResult {
                entity_key: book_key,
                outcome: Outcome::Applied {
                    revision: new_revision,
                },
            }],
        },
        writes: ApplyWrites {
            new_revision,
            book_write,
            catalog: None,
            create_absent_content,
            state_payload: None,
            document: updated_document,
        },
    })
}

fn execute_apply(
    transaction: &Transaction<'_>,
    request: &ProjectRequest,
    writes: &ApplyWrites,
) -> Result<(), ProjectionFailure> {
    let book_id = &request.book_id;
    if let Some(write) = writes.book_write.as_ref() {
        let changed = match write {
            BookWrite::Update { metadata } => transaction
                .execute(
                    "UPDATE books SET title=?2,author=?3,filename=?4
                     WHERE id=?1 AND removed=0",
                    params![
                        book_id,
                        &metadata.title,
                        &metadata.author,
                        &metadata.filename
                    ],
                )
                .map_err(ProjectionFailure::Sqlite)?,
            BookWrite::Restore => transaction
                .execute(
                    "UPDATE books SET removed=0 WHERE id=?1 AND removed=1",
                    [book_id],
                )
                .map_err(ProjectionFailure::Sqlite)?,
            BookWrite::InsertLive { metadata } => transaction
                .execute(
                    "INSERT INTO books (id,title,author,filename,removed)
                     VALUES (?1,?2,?3,?4,0)",
                    params![
                        book_id,
                        &metadata.title,
                        &metadata.author,
                        &metadata.filename
                    ],
                )
                .map_err(ProjectionFailure::Sqlite)?,
            BookWrite::SetRemoved => transaction
                .execute("UPDATE books SET removed=1 WHERE id=?1", [book_id])
                .map_err(ProjectionFailure::Sqlite)?,
            BookWrite::InsertRemoved { metadata } => transaction
                .execute(
                    "INSERT INTO books (id,title,author,filename,removed)
                     VALUES (?1,?2,?3,?4,1)",
                    params![
                        book_id,
                        &metadata.title,
                        &metadata.author,
                        &metadata.filename
                    ],
                )
                .map_err(ProjectionFailure::Sqlite)?,
        };
        if changed != 1 {
            return Err(ProjectionFailure::Corrupt);
        }
    }
    if let Some(value) = writes.catalog.as_ref() {
        journal_catalog::project(transaction, book_id, value).map_err(ProjectionFailure::Sqlite)?;
    }
    if writes.create_absent_content {
        match content_store::create_absent_content(transaction, book_id) {
            Ok(_) => {}
            Err(ContentWriteError::Sqlite(error)) => {
                return Err(ProjectionFailure::Sqlite(error));
            }
            Err(_) => return Err(ProjectionFailure::Corrupt),
        }
    }
    if let Some(payload) = writes.state_payload.as_ref() {
        let changed = transaction
            .execute(
                "INSERT INTO reading_states (book_id,payload) VALUES (?1,?2)
                 ON CONFLICT(book_id) DO UPDATE SET payload=excluded.payload",
                params![book_id, payload],
            )
            .map_err(ProjectionFailure::Sqlite)?;
        if changed != 1 {
            return Err(ProjectionFailure::Corrupt);
        }
    }
    transaction
        .execute(
            "DELETE FROM sync_outbox WHERE book_id=?1 AND kind='book'",
            [book_id],
        )
        .map_err(ProjectionFailure::Sqlite)?;
    transaction
        .execute(
            "DELETE FROM sync_outbox WHERE book_id=?1 AND kind='state'",
            [book_id],
        )
        .map_err(ProjectionFailure::Sqlite)?;
    let changed = transaction
        .execute(
            "UPDATE sync_document SET revision=?1, document=?2
             WHERE singleton=1 AND revision=?3",
            params![writes.new_revision, &writes.document, request.revision],
        )
        .map_err(ProjectionFailure::Sqlite)?;
    if changed != 1 {
        return Err(ProjectionFailure::Corrupt);
    }
    Ok(())
}

fn run_projection(
    transaction: &Transaction<'_>,
    request: &ProjectRequest,
) -> Result<TxAction, ProjectionFailure> {
    let row: Option<(i64, Option<String>)> = transaction
        .query_row(
            "SELECT revision,document FROM sync_document WHERE singleton=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(ProjectionFailure::Sqlite)?;
    let Some((actual_revision, raw_document)) = row else {
        return Err(ProjectionFailure::Corrupt);
    };
    if actual_revision != request.revision {
        let keys = best_effort_entity_keys(raw_document.as_deref(), request);
        return Ok(TxAction {
            result: blocked_result(
                &request.book_id,
                keys,
                Outcome::Deferred {
                    reason: DeferredReason::StaleRevision,
                },
            ),
            commit: false,
        });
    }
    let pending: bool = transaction
        .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
            row.get(0)
        })
        .map_err(ProjectionFailure::Sqlite)?;
    if pending {
        let keys = best_effort_entity_keys(raw_document.as_deref(), request);
        return Ok(TxAction {
            result: blocked_result(
                &request.book_id,
                keys,
                Outcome::Deferred {
                    reason: DeferredReason::PendingCapture,
                },
            ),
            commit: false,
        });
    }
    let actual_book = content_store::read_book_record(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_content = content_store::read_expected_content(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_state = read_local_state(transaction, &request.book_id)?;
    let expected_rows_match = book_matches_expected(actual_book.as_ref(), &request.expected)
        && content_matches_expected(actual_content, request.expected.content.as_ref());
    let state_matches =
        reading_states_match(actual_state.as_ref(), request.expected.state.as_ref())?;
    if !expected_rows_match || !state_matches {
        let keys = best_effort_entity_keys(raw_document.as_deref(), request);
        return Ok(TxAction {
            result: blocked_result(
                &request.book_id,
                keys,
                Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                },
            ),
            commit: false,
        });
    }

    let document = match parse_document(raw_document.as_deref()) {
        Ok(document) => document,
        Err(DocumentParseError::Missing) => {
            let keys = request_entity_keys(request);
            return Ok(TxAction {
                result: blocked_result(
                    &request.book_id,
                    keys,
                    Outcome::Deferred {
                        reason: DeferredReason::LocalDivergence,
                    },
                ),
                commit: false,
            });
        }
        Err(DocumentParseError::Limit) => {
            let keys = best_effort_entity_keys(raw_document.as_deref(), request);
            return Ok(TxAction {
                result: blocked_result(
                    &request.book_id,
                    keys,
                    Outcome::Refused {
                        reason: RefusedReason::JournalLimit,
                    },
                ),
                commit: false,
            });
        }
        Err(DocumentParseError::Corrupt) => return Err(ProjectionFailure::Corrupt),
    };
    let entity_keys = parsed_entity_keys(&document, request);
    let decision = match request.kind {
        ProjectKind::Live => plan_live(request, &document, &entity_keys)?,
        ProjectKind::Tombstone => plan_tombstone(request, &document, &entity_keys)?,
    };
    match decision {
        ProjectionDecision::Stop(result) => Ok(TxAction {
            result,
            commit: false,
        }),
        ProjectionDecision::Apply { result, writes } => {
            execute_apply(transaction, request, &writes)?;
            Ok(TxAction {
                result,
                commit: true,
            })
        }
    }
}

pub(crate) fn validate_head_ids(heads: &[String]) -> Result<(), SyncError> {
    let mut seen = HashSet::new();
    for head in heads {
        if !is_uuid(head) || !seen.insert(head.as_str()) {
            return Err(invalid_request());
        }
    }
    Ok(())
}

fn validate_annotation_request(request: &AnnotationRequest) -> Result<(), SyncError> {
    if !is_fingerprint(&request.book_id)
        || !is_uuid(&request.lease_id)
        || !is_uuid(&request.highlight_id)
        || !is_uuid(&request.resolution.operation_id)
        || !(0..=MAX_SAFE_REVISION).contains(&request.revision)
    {
        return Err(invalid_request());
    }
    validate_head_ids(&request.book_heads)?;
    validate_head_ids(&request.reviewed_heads)?;
    if let Some(metadata) = request.expected.metadata.as_ref() {
        validate_book_metadata(metadata, &request.book_id)?;
    }
    if let Some(state) = request.expected.state.as_ref() {
        validate_state_request(state, &request.book_id)?;
    }
    if let Some(content) = request.expected.content.as_ref() {
        validate_availability(content)?;
    }
    match &request.resolution.value {
        Value::Null => {}
        Value::Object(object) => {
            validate_highlight_object(object, None, true).map_err(|_| invalid_request())?;
        }
        _ => return Err(invalid_request()),
    }
    Ok(())
}

pub(crate) fn validate_guard_fields(
    book_id: &str,
    revision: i64,
    expected: &Expected,
) -> Result<(), SyncError> {
    if !is_fingerprint(book_id) || !(0..=MAX_SAFE_REVISION).contains(&revision) {
        return Err(invalid_request());
    }
    if let Some(metadata) = expected.metadata.as_ref() {
        validate_book_metadata(metadata, book_id)?;
    }
    if let Some(state) = expected.state.as_ref() {
        validate_state_request(state, book_id)?;
    }
    if let Some(content) = expected.content.as_ref() {
        validate_availability(content)?;
    }
    Ok(())
}

fn validate_evict_request(request: &EvictRequest) -> Result<(), SyncError> {
    if !is_uuid(&request.lease_id) || !is_uuid(&request.evidence_id) {
        return Err(invalid_request());
    }
    validate_guard_fields(&request.book_id, request.revision, &request.expected)
}

fn validate_remove_request(request: &RemoveRequest) -> Result<(), SyncError> {
    if !is_uuid(&request.lease_id) || !is_uuid(&request.operation_id) {
        return Err(invalid_request());
    }
    validate_guard_fields(&request.book_id, request.revision, &request.expected)?;
    validate_head_ids(&request.reviewed_heads)
}

pub(crate) fn head_set_matches(
    document: &ParsedDocument,
    indices: &[usize],
    requested: &[String],
) -> bool {
    if indices.len() != requested.len() {
        return false;
    }
    let requested: HashSet<&str> = requested.iter().map(String::as_str).collect();
    indices.iter().all(|&index| {
        document
            .operations
            .get(index)
            .is_some_and(|operation| requested.contains(operation.id.as_str()))
    })
}

fn highlights_semantically_equal(left: &Value, right: &Value) -> bool {
    const FIELDS: [&str; 8] = [
        "id",
        "cfi",
        "section",
        "chapter",
        "offset",
        "text",
        "note",
        "createdAt",
    ];
    let (Some(left), Some(right)) = (left.as_object(), right.as_object()) else {
        return false;
    };
    left.len() == FIELDS.len()
        && right.len() == FIELDS.len()
        && FIELDS
            .iter()
            .all(|field| left.get(*field).is_some() && left.get(*field) == right.get(*field))
}

fn updated_state_payload(
    state: &ReadingState,
    highlight_id: &str,
    selected: Option<&Value>,
) -> Result<String, ProjectionFailure> {
    let mut value = serde_json::to_value(state).map_err(|_| ProjectionFailure::Corrupt)?;
    {
        let object = value.as_object_mut().ok_or(ProjectionFailure::Corrupt)?;
        let highlights = object
            .get_mut("highlights")
            .and_then(Value::as_array_mut)
            .ok_or(ProjectionFailure::Corrupt)?;
        let existing = highlights.iter().position(|item| {
            item.as_object()
                .and_then(|object| object.get("id"))
                .and_then(Value::as_str)
                == Some(highlight_id)
        });
        match (existing, selected) {
            (Some(index), Some(selected)) => highlights[index] = selected.clone(),
            (None, Some(selected)) => highlights.push(selected.clone()),
            (Some(index), None) => {
                highlights.remove(index);
            }
            (None, None) => {}
        }
    }
    let updated: ReadingState =
        serde_json::from_value(value).map_err(|_| ProjectionFailure::Corrupt)?;
    encode(&updated).map_err(|_| ProjectionFailure::Invalid)
}

fn new_state_payload(book_id: &str, value: &Value) -> Result<String, ProjectionFailure> {
    let raw = serde_json::json!({
        "id": book_id,
        "cfi": Value::Null,
        "highlights": [value.clone()],
        "wordsPerMinute": 225
    });
    let state: ReadingState =
        serde_json::from_value(raw).map_err(|_| ProjectionFailure::Corrupt)?;
    encode(&state).map_err(|_| ProjectionFailure::Invalid)
}

struct AnnotationTxAction {
    outcome: Outcome,
    commit: bool,
}

fn annotation_stop(outcome: Outcome) -> AnnotationTxAction {
    AnnotationTxAction {
        outcome,
        commit: false,
    }
}

/// Resolve one reviewed annotation conflict by appending exactly one
/// exact-parent highlight operation.
///
/// The caller must hold the live mutation lease identified by the request.
/// Structure and request head limits precede lease admission. Inside one
/// `IMMEDIATE` transaction the stored journal remains the causal authority:
/// revision, pending capture, expected rows, visibility, exact book and
/// highlight head sets and either a displayed live value or explicit deletion
/// are verified before any write. Only the reviewed highlight, its observation
/// and the revision change; its state echo is removed before commit.
///
/// # Errors
///
/// Returns typed synchronization errors for malformed input, invalid leases,
/// untrusted callers and storage or decoding failures. Expected review, limit
/// and contention failures use [`Outcome`] values rather than errors.
pub(crate) fn resolve_sync_annotation(
    connection: &mut Connection,
    leases: &BookLeaseRegistry,
    window: &WindowId,
    request: AnnotationRequest,
) -> Result<Outcome, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    validate_annotation_request(&request)?;
    if request.book_heads.len() > MAX_HEAD_SET || request.reviewed_heads.len() > MAX_HEAD_SET {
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
    let action = match run_annotation_resolution(&transaction, &request) {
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

fn run_annotation_resolution(
    transaction: &Transaction<'_>,
    request: &AnnotationRequest,
) -> Result<AnnotationTxAction, ProjectionFailure> {
    let row: Option<(i64, Option<String>)> = transaction
        .query_row(
            "SELECT revision,document FROM sync_document WHERE singleton=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(ProjectionFailure::Sqlite)?;
    let Some((actual_revision, raw_document)) = row else {
        return Err(ProjectionFailure::Corrupt);
    };
    if actual_revision != request.revision {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    let pending: bool = transaction
        .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
            row.get(0)
        })
        .map_err(ProjectionFailure::Sqlite)?;
    if pending {
        return Ok(annotation_stop(Outcome::Deferred {
            reason: DeferredReason::PendingCapture,
        }));
    }
    let actual_book = content_store::read_book_record(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_content = content_store::read_expected_content(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_state = read_local_state(transaction, &request.book_id)?;
    let expected_rows_match = book_matches_expected(actual_book.as_ref(), &request.expected)
        && content_matches_expected(actual_content, request.expected.content.as_ref());
    let state_matches =
        reading_states_match(actual_state.as_ref(), request.expected.state.as_ref())?;
    if !expected_rows_match || !state_matches {
        return Ok(annotation_stop(Outcome::Deferred {
            reason: DeferredReason::LocalDivergence,
        }));
    }
    let document = match parse_document(raw_document.as_deref()) {
        Ok(document) => document,
        Err(DocumentParseError::Missing) => {
            return Ok(annotation_stop(Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            }));
        }
        Err(DocumentParseError::Limit) => {
            return Ok(annotation_stop(Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            }));
        }
        Err(DocumentParseError::Corrupt) => return Err(ProjectionFailure::Corrupt),
    };
    if request.expected.removed || actual_book.as_ref().is_some_and(|book| book.removed) {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::Removed,
        }));
    }

    let book_heads = document
        .heads
        .get(&book_key(&request.book_id))
        .cloned()
        .unwrap_or_default();
    if !head_set_matches(&document, &book_heads, &request.book_heads) {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    if book_heads.len() > 1 {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::BookConflict,
        }));
    }
    if book_heads.len() != 1 {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    let book_head = document
        .operations
        .get(book_heads[0])
        .ok_or(ProjectionFailure::Corrupt)?;
    if book_head.kind != StoredKind::Book || book_head.book_id != request.book_id {
        return Err(ProjectionFailure::Corrupt);
    }
    if book_head.value.is_none() {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::Removed,
        }));
    }

    let highlight_entity_key = highlight_key(&request.book_id, &request.highlight_id);
    let highlight_heads = document
        .heads
        .get(&highlight_entity_key)
        .cloned()
        .unwrap_or_default();
    if !head_set_matches(&document, &highlight_heads, &request.reviewed_heads) {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    if highlight_heads.len() > MAX_HEAD_SET {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    }
    if highlight_heads.len() < 2 {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    for &index in &highlight_heads {
        let head = document
            .operations
            .get(index)
            .ok_or(ProjectionFailure::Corrupt)?;
        if head.kind != StoredKind::Highlight
            || head.book_id != request.book_id
            || head.highlight_id.as_deref() != Some(request.highlight_id.as_str())
        {
            return Err(ProjectionFailure::Corrupt);
        }
    }
    if document
        .by_id
        .contains_key(&request.resolution.operation_id)
    {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::InvalidSelection,
        }));
    }
    let selected_value = match &request.resolution.value {
        Value::Null => None,
        Value::Object(_) => {
            let mut matched = None;
            for &index in &highlight_heads {
                let head = document
                    .operations
                    .get(index)
                    .ok_or(ProjectionFailure::Corrupt)?;
                if let Some(head_value) = head.value.as_ref() {
                    if highlights_semantically_equal(head_value, &request.resolution.value) {
                        matched = Some(head_value.clone());
                        break;
                    }
                }
            }
            match matched {
                Some(value) => Some(value),
                None => {
                    return Ok(annotation_stop(Outcome::Refused {
                        reason: RefusedReason::InvalidSelection,
                    }));
                }
            }
        }
        _ => return Err(ProjectionFailure::Invalid),
    };

    let Some(new_revision) = next_revision(request.revision) else {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    };
    if document.operations.len() >= MAX_JOURNAL_OPERATIONS {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    }
    let new_operation = serde_json::json!({
        "id": &request.resolution.operation_id,
        "kind": "highlight",
        "bookId": &request.book_id,
        "highlightId": &request.highlight_id,
        "parents": &request.reviewed_heads,
        "value": selected_value.clone().unwrap_or(Value::Null)
    });
    let mut updated_value = document.value.clone();
    updated_value
        .pointer_mut("/journal/operations")
        .and_then(Value::as_array_mut)
        .ok_or(ProjectionFailure::Corrupt)?
        .push(new_operation);
    let mut observed = document.observed.clone();
    observed.insert(
        highlight_entity_key,
        request.resolution.operation_id.clone(),
    );
    let updated_value = replace_observed(updated_value, &observed)?;
    let updated_document =
        serde_json::to_string(&updated_value).map_err(|_| ProjectionFailure::Corrupt)?;
    if updated_document.len() > MAX_JOURNAL_BYTES {
        return Ok(annotation_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    }

    let state_payload = match request.expected.state.as_ref() {
        Some(state) => Some(updated_state_payload(
            state,
            &request.highlight_id,
            selected_value.as_ref(),
        )?),
        None => match selected_value.as_ref() {
            Some(value) => Some(new_state_payload(&request.book_id, value)?),
            None => None,
        },
    };
    if let Some(payload) = state_payload.as_ref() {
        let changed = transaction
            .execute(
                "INSERT INTO reading_states (book_id,payload) VALUES (?1,?2)
                 ON CONFLICT(book_id) DO UPDATE SET payload=excluded.payload",
                params![&request.book_id, payload],
            )
            .map_err(ProjectionFailure::Sqlite)?;
        if changed != 1 {
            return Err(ProjectionFailure::Corrupt);
        }
    }
    transaction
        .execute(
            "DELETE FROM sync_outbox WHERE book_id=?1 AND kind='state'",
            [&request.book_id],
        )
        .map_err(ProjectionFailure::Sqlite)?;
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
    Ok(AnnotationTxAction {
        outcome: Outcome::Applied {
            revision: new_revision,
        },
        commit: true,
    })
}

fn decode_install_body(encoded: &str) -> Result<Vec<u8>, SyncError> {
    if encoded.is_empty() || encoded.len() > MAX_ENCODED_BOOK_BYTES || encoded.len() % 4 != 0 {
        return Err(invalid_request());
    }
    let bytes = BASE64_STANDARD
        .decode(encoded)
        .map_err(|_| invalid_request())?;
    if bytes.is_empty() || bytes.len() > MAX_BOOK_BYTES {
        return Err(invalid_request());
    }
    Ok(bytes)
}

fn validate_install_request(request: &InstallRequest) -> Result<Vec<u8>, SyncError> {
    if !is_fingerprint(&request.book_id)
        || !is_uuid(&request.lease_id)
        || !is_uuid(&request.book_head_id)
        || !(0..=MAX_SAFE_REVISION).contains(&request.revision)
    {
        return Err(invalid_request());
    }
    if let Some(metadata) = request.expected.metadata.as_ref() {
        validate_book_metadata(metadata, &request.book_id)?;
    }
    if let Some(state) = request.expected.state.as_ref() {
        validate_state_request(state, &request.book_id)?;
    }
    if let Some(content) = request.expected.content.as_ref() {
        validate_availability(content)?;
    }
    decode_install_body(&request.encoded)
}

fn content_matches_identity(book_id: &str, bytes: &[u8]) -> bool {
    !bytes.is_empty()
        && bytes.len() <= MAX_BOOK_BYTES
        && format!("{:x}", Sha256Digest::digest(bytes)) == book_id
}

fn expected_content_value(availability: Option<&Availability>) -> Option<ContentAvailability> {
    availability.map(|availability| match availability {
        Availability::Present {
            generation,
            byte_length,
        } => ContentAvailability::Present {
            generation: *generation,
            byte_length: *byte_length,
        },
        Availability::Absent { generation } => ContentAvailability::Absent {
            generation: *generation,
        },
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ContentInstallMode {
    Initial,
    Redownload,
}

struct ContentTxAction {
    outcome: Outcome,
    commit: bool,
}

fn content_stop(outcome: Outcome) -> ContentTxAction {
    ContentTxAction {
        outcome,
        commit: false,
    }
}

fn install_content_bytes(
    transaction: &Transaction<'_>,
    request: &InstallRequest,
    bytes: &[u8],
    expected: Option<ContentAvailability>,
) -> Result<Option<ContentTxAction>, ProjectionFailure> {
    match content_store::install_content(
        transaction,
        &request.book_id,
        expected,
        bytes,
        ContentOrigin::Download,
    ) {
        Ok(_) => Ok(None),
        Err(ContentWriteError::Sqlite(error)) => Err(ProjectionFailure::Sqlite(error)),
        Err(ContentWriteError::AlreadyPresent) => Ok(Some(content_stop(Outcome::Refused {
            reason: RefusedReason::AlreadyPresent,
        }))),
        Err(ContentWriteError::ContentConflict) => Ok(Some(content_stop(Outcome::Deferred {
            reason: DeferredReason::LocalDivergence,
        }))),
        Err(ContentWriteError::GenerationOverflow) => Ok(Some(content_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }))),
        Err(ContentWriteError::InvalidContent) => Ok(Some(content_stop(Outcome::Refused {
            reason: RefusedReason::UnsupportedContent,
        }))),
        Err(ContentWriteError::NotPresent) => Ok(Some(content_stop(Outcome::Refused {
            reason: RefusedReason::InvalidSelection,
        }))),
    }
}

fn run_content_install(
    transaction: &Transaction<'_>,
    request: &InstallRequest,
    bytes: &[u8],
    mode: ContentInstallMode,
) -> Result<ContentTxAction, ProjectionFailure> {
    let row: Option<(i64, Option<String>)> = transaction
        .query_row(
            "SELECT revision,document FROM sync_document WHERE singleton=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(ProjectionFailure::Sqlite)?;
    let Some((actual_revision, raw_document)) = row else {
        return Err(ProjectionFailure::Corrupt);
    };
    if actual_revision != request.revision {
        return Ok(content_stop(Outcome::Deferred {
            reason: DeferredReason::StaleRevision,
        }));
    }
    let pending: bool = transaction
        .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
            row.get(0)
        })
        .map_err(ProjectionFailure::Sqlite)?;
    if pending {
        return Ok(content_stop(Outcome::Deferred {
            reason: DeferredReason::PendingCapture,
        }));
    }
    let actual_book = content_store::read_book_record(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_content = content_store::read_expected_content(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_state = read_local_state(transaction, &request.book_id)?;
    let expected_rows_match = book_matches_expected(actual_book.as_ref(), &request.expected)
        && content_matches_expected(actual_content, request.expected.content.as_ref());
    let state_matches =
        reading_states_match(actual_state.as_ref(), request.expected.state.as_ref())?;
    if !expected_rows_match || !state_matches {
        return Ok(content_stop(Outcome::Deferred {
            reason: DeferredReason::LocalDivergence,
        }));
    }

    let document = match parse_document(raw_document.as_deref()) {
        Ok(document) => document,
        Err(DocumentParseError::Missing) => {
            return Ok(content_stop(Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            }));
        }
        Err(DocumentParseError::Limit) => {
            return Ok(content_stop(Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            }));
        }
        Err(DocumentParseError::Corrupt) => return Err(ProjectionFailure::Corrupt),
    };
    if request.expected.removed || actual_book.as_ref().is_some_and(|book| book.removed) {
        return Ok(content_stop(Outcome::Refused {
            reason: RefusedReason::Removed,
        }));
    }

    let book_key = book_key(&request.book_id);
    let book_heads = document.heads.get(&book_key).cloned().unwrap_or_default();
    if book_heads.len() > 1 {
        return Ok(content_stop(Outcome::Refused {
            reason: RefusedReason::BookConflict,
        }));
    }
    let Some(&head_index) = book_heads.first() else {
        return Ok(content_stop(Outcome::Refused {
            reason: RefusedReason::InvalidSelection,
        }));
    };
    let head = document
        .operations
        .get(head_index)
        .ok_or(ProjectionFailure::Corrupt)?;
    if head.kind != StoredKind::Book || head.book_id != request.book_id {
        return Err(ProjectionFailure::Corrupt);
    }
    if head.id != request.book_head_id {
        return Ok(content_stop(Outcome::Refused {
            reason: RefusedReason::InvalidSelection,
        }));
    }
    let Some(head_value) = head.value.as_ref() else {
        return Ok(content_stop(Outcome::Refused {
            reason: RefusedReason::Removed,
        }));
    };
    let head_metadata = parse_book_payload(head_value, &request.book_id)
        .map_err(|_| ProjectionFailure::Corrupt)?
        .ok_or(ProjectionFailure::Corrupt)?;
    if actual_content.is_some_and(|content| matches!(content, ContentAvailability::Present { .. }))
    {
        return Ok(content_stop(Outcome::Refused {
            reason: RefusedReason::AlreadyPresent,
        }));
    }

    match mode {
        ContentInstallMode::Initial => {
            // A restored journal-only book observes its sole current live head.
            // Any other existing observation is stale or unverified history.
            if let Some(observed_id) = document.observed.get(&book_key) {
                if observed_id != &head.id {
                    return Ok(content_stop(Outcome::Refused {
                        reason: RefusedReason::InvalidSelection,
                    }));
                }
            }
            if request.expected.metadata.is_some() || actual_book.is_some() {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                }));
            }
            let Some(new_revision) = next_revision(request.revision) else {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::JournalLimit,
                }));
            };
            let mut observed = document.observed.clone();
            observed.insert(book_key.clone(), request.book_head_id.clone());
            let updated_value = replace_observed(document.value.clone(), &observed)?;
            let updated_document =
                serde_json::to_string(&updated_value).map_err(|_| ProjectionFailure::Corrupt)?;
            if updated_document.len() > MAX_JOURNAL_BYTES {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::JournalLimit,
                }));
            }
            let inserted = transaction
                .execute(
                    "INSERT INTO books (id,title,author,filename,removed)
                     VALUES (?1,?2,?3,?4,0)",
                    params![
                        &request.book_id,
                        &head_metadata.title,
                        &head_metadata.author,
                        &head_metadata.filename
                    ],
                )
                .map_err(ProjectionFailure::Sqlite)?;
            if inserted != 1 {
                return Err(ProjectionFailure::Corrupt);
            }
            if let Some(value) = head.value.as_ref() {
                journal_catalog::project(transaction, &request.book_id, value)
                    .map_err(ProjectionFailure::Sqlite)?;
            }
            let expected_content = expected_content_value(request.expected.content.as_ref());
            if let Some(stop) =
                install_content_bytes(transaction, request, bytes, expected_content)?
            {
                return Ok(stop);
            }
            transaction
                .execute(
                    "DELETE FROM sync_outbox WHERE kind='book' AND book_id=?1",
                    [&request.book_id],
                )
                .map_err(ProjectionFailure::Sqlite)?;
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
            Ok(ContentTxAction {
                outcome: Outcome::Applied {
                    revision: new_revision,
                },
                commit: true,
            })
        }
        ContentInstallMode::Redownload => {
            let Some(expected_metadata) = request.expected.metadata.as_ref() else {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                }));
            };
            if actual_book.is_none() || head_metadata != *expected_metadata {
                return Ok(content_stop(Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                }));
            }
            let Some(observed_id) = document.observed.get(&book_key) else {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                }));
            };
            let Some(&observed_index) = document.by_id.get(observed_id.as_str()) else {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                }));
            };
            let observed = document
                .operations
                .get(observed_index)
                .ok_or(ProjectionFailure::Corrupt)?;
            if observed.kind != StoredKind::Book || observed.book_id != request.book_id {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                }));
            }
            let Some(observed_value) = observed.value.as_ref() else {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                }));
            };
            let observed_metadata = parse_book_payload(observed_value, &request.book_id)
                .map_err(|_| ProjectionFailure::Corrupt)?
                .ok_or(ProjectionFailure::Corrupt)?;
            if observed_metadata != *expected_metadata {
                return Ok(content_stop(Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                }));
            }
            let Some(Availability::Absent { generation }) = request.expected.content.as_ref()
            else {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::InvalidSelection,
                }));
            };
            let Some(new_revision) = next_revision(request.revision) else {
                return Ok(content_stop(Outcome::Refused {
                    reason: RefusedReason::JournalLimit,
                }));
            };
            let expected_content = Some(ContentAvailability::Absent {
                generation: *generation,
            });
            if let Some(stop) =
                install_content_bytes(transaction, request, bytes, expected_content)?
            {
                return Ok(stop);
            }
            let changed = transaction
                .execute(
                    "UPDATE sync_document SET revision=?1 WHERE singleton=1 AND revision=?2",
                    params![new_revision, request.revision],
                )
                .map_err(ProjectionFailure::Sqlite)?;
            if changed != 1 {
                return Err(ProjectionFailure::Corrupt);
            }
            Ok(ContentTxAction {
                outcome: Outcome::Applied {
                    revision: new_revision,
                },
                commit: true,
            })
        }
    }
}

fn execute_content_install(
    connection: &mut Connection,
    leases: &BookLeaseRegistry,
    window: &WindowId,
    request: InstallRequest,
    mode: ContentInstallMode,
) -> Result<Outcome, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    let bytes = validate_install_request(&request)?;
    // A matching fingerprint proves identity, not that the bytes are a
    // supported, unprotected publication. Hashing and preflight run before
    // admission so the registry guard never spans them and stalls other lease
    // calls; an invalid lease still takes precedence over the refusal.
    let supported = content_matches_identity(&request.book_id, &bytes)
        && epub_preflight::validate_epub(&bytes).is_ok();
    let _admission = leases.admit_mutation(window, &request.book_id, &request.lease_id)?;
    if !supported {
        return Ok(Outcome::Refused {
            reason: RefusedReason::UnsupportedContent,
        });
    }
    let transaction = match connection.transaction_with_behavior(TransactionBehavior::Immediate) {
        Ok(transaction) => transaction,
        Err(error) if is_busy_or_locked(&error) => {
            return Ok(Outcome::Deferred {
                reason: DeferredReason::Contention,
            });
        }
        Err(_) => return Err(storage_error()),
    };
    let action = match run_content_install(&transaction, &request, &bytes, mode) {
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

/// Install one verified publication body for an unobserved live book head.
///
/// The caller must hold the live mutation lease identified by the request.
/// Base64 size, SHA-256 fingerprint and the native EPUB/rights preflight are
/// checked before the write transaction. Inside one `IMMEDIATE` transaction
/// the stored journal is the causal authority: revision, pending capture,
/// expected catalog/content/state rows, visibility, sole live selected head,
/// absence of any prior book observation and frame/content eligibility are
/// verified before writing. Initial installation creates metadata and content
/// with origin `download` and observes only the chosen book. A previously
/// observed absence is refused here and belongs to
/// [`redownload_sync_content`].
///
/// # Errors
///
/// Returns typed synchronization errors for malformed input, invalid leases,
/// untrusted callers and storage or decoding failures. Expected lifecycle
/// failures use [`Outcome`] values rather than errors.
pub(crate) fn install_sync_content(
    connection: &mut Connection,
    leases: &BookLeaseRegistry,
    window: &WindowId,
    request: InstallRequest,
) -> Result<Outcome, SyncError> {
    execute_content_install(
        connection,
        leases,
        window,
        request,
        ContentInstallMode::Initial,
    )
}

/// Install verified publication bytes for a previously observed absent content row.
///
/// The caller must hold the live mutation lease identified by the request.
/// Base64 size, SHA-256 fingerprint and the native EPUB/rights preflight are
/// checked before the write transaction. Inside one `IMMEDIATE` transaction
/// the request verifies revision, pending capture, expected metadata/state/
/// absent-content generation rows, visibility, sole live selected head and
/// intact observed book history. Only the content row changes: bytes become
/// present with origin `download` and an incremented generation, while
/// metadata, annotations, reading state, observations, other-device history
/// and journal operations are preserved.
///
/// # Errors
///
/// Returns typed synchronization errors for malformed input, invalid leases,
/// untrusted callers and storage or decoding failures. Expected lifecycle
/// failures use [`Outcome`] values rather than errors.
pub(crate) fn redownload_sync_content(
    connection: &mut Connection,
    leases: &BookLeaseRegistry,
    window: &WindowId,
    request: InstallRequest,
) -> Result<Outcome, SyncError> {
    execute_content_install(
        connection,
        leases,
        window,
        request,
        ContentInstallMode::Redownload,
    )
}

struct LifecycleTxAction {
    outcome: Outcome,
    commit: bool,
}

fn lifecycle_stop(outcome: Outcome) -> LifecycleTxAction {
    LifecycleTxAction {
        outcome,
        commit: false,
    }
}

fn run_eviction(
    transaction: &Transaction<'_>,
    request: &EvictRequest,
) -> Result<LifecycleTxAction, ProjectionFailure> {
    let actual_revision: i64 = transaction
        .query_row(
            "SELECT revision FROM sync_document WHERE singleton=1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(ProjectionFailure::Sqlite)?
        .ok_or(ProjectionFailure::Corrupt)?;
    if actual_revision != request.revision {
        return Ok(lifecycle_stop(Outcome::Deferred {
            reason: DeferredReason::StaleRevision,
        }));
    }
    let pending: bool = transaction
        .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
            row.get(0)
        })
        .map_err(ProjectionFailure::Sqlite)?;
    if pending {
        return Ok(lifecycle_stop(Outcome::Deferred {
            reason: DeferredReason::PendingCapture,
        }));
    }
    let actual_book = content_store::read_book_record(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_content = content_store::read_expected_content(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_state = read_local_state(transaction, &request.book_id)?;
    let expected_rows_match = book_matches_expected(actual_book.as_ref(), &request.expected)
        && content_matches_expected(actual_content, request.expected.content.as_ref());
    let state_matches =
        reading_states_match(actual_state.as_ref(), request.expected.state.as_ref())?;
    if !expected_rows_match || !state_matches {
        return Ok(lifecycle_stop(Outcome::Deferred {
            reason: DeferredReason::LocalDivergence,
        }));
    }
    if request.expected.removed || actual_book.as_ref().is_some_and(|book| book.removed) {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::Removed,
        }));
    }
    let Some(ContentAvailability::Present { generation, .. }) = actual_content else {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::ContentAbsent,
        }));
    };
    let recoverability = content_store::classify_recoverability(
        transaction,
        &request.book_id,
        Some(&request.evidence_id),
    )
    .map_err(ProjectionFailure::Sqlite)?;
    match recoverability {
        content_store::Recoverability::Verified { evidence_id }
            if evidence_id == request.evidence_id => {}
        content_store::Recoverability::Verified { .. }
        | content_store::Recoverability::EvidenceStale => {
            return Ok(lifecycle_stop(Outcome::Refused {
                reason: RefusedReason::EvidenceStale,
            }));
        }
        content_store::Recoverability::OnlyKnownCopy => {
            return Ok(lifecycle_stop(Outcome::Refused {
                reason: RefusedReason::OnlyKnownCopy,
            }));
        }
        content_store::Recoverability::NotRecoverable => {
            return Ok(lifecycle_stop(Outcome::Refused {
                reason: RefusedReason::NotRecoverable,
            }));
        }
    }
    match content_store::evict_content(transaction, &request.book_id, generation) {
        Ok(_) => Ok(LifecycleTxAction {
            outcome: Outcome::Applied {
                revision: request.revision,
            },
            commit: true,
        }),
        Err(ContentWriteError::NotPresent) => Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::ContentAbsent,
        })),
        Err(ContentWriteError::ContentConflict) => Ok(lifecycle_stop(Outcome::Deferred {
            reason: DeferredReason::LocalDivergence,
        })),
        Err(ContentWriteError::GenerationOverflow) => Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        })),
        Err(ContentWriteError::InvalidContent) => Err(ProjectionFailure::Invalid),
        Err(ContentWriteError::Sqlite(error)) => Err(ProjectionFailure::Sqlite(error)),
        Err(ContentWriteError::AlreadyPresent) => Err(ProjectionFailure::Corrupt),
    }
}

/// Evict only cached publication bytes after rechecking recoverability natively.
///
/// The caller must hold the live mutation lease identified by the request.
/// Inside one `IMMEDIATE` transaction the displayed revision, global empty
/// outbox, expected catalog/state/content rows, visibility, present content and
/// exact current provider-scoped evidence are verified before any write. The
/// evidence row is read and classified in the same transaction as the byte
/// removal, so a provider switch, destination replacement, verification loss
/// or concurrent content change on another connection cannot authorize stale
/// bytes. Only content bytes become absent and the generation increments;
/// metadata, notes, reading state, origin, evidence, journal, observations and
/// outbox are preserved with no tombstone or echo.
///
/// # Errors
///
/// Returns typed synchronization errors for malformed input, invalid leases,
/// untrusted callers and storage or decoding failures. Expected lifecycle
/// conditions use [`Outcome`] values rather than errors.
pub(crate) fn evict_sync_content(
    connection: &mut Connection,
    leases: &BookLeaseRegistry,
    window: &WindowId,
    request: EvictRequest,
) -> Result<Outcome, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    validate_evict_request(&request)?;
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
    let action = match run_eviction(&transaction, &request) {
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

fn run_removal(
    transaction: &Transaction<'_>,
    request: &RemoveRequest,
) -> Result<LifecycleTxAction, ProjectionFailure> {
    let row: Option<(i64, Option<String>)> = transaction
        .query_row(
            "SELECT revision,document FROM sync_document WHERE singleton=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(ProjectionFailure::Sqlite)?;
    let Some((actual_revision, raw_document)) = row else {
        return Err(ProjectionFailure::Corrupt);
    };
    if actual_revision != request.revision {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    let pending: bool = transaction
        .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
            row.get(0)
        })
        .map_err(ProjectionFailure::Sqlite)?;
    if pending {
        return Ok(lifecycle_stop(Outcome::Deferred {
            reason: DeferredReason::PendingCapture,
        }));
    }
    let actual_book = content_store::read_book_record(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_content = content_store::read_expected_content(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_state = read_local_state(transaction, &request.book_id)?;
    let expected_rows_match = book_matches_expected(actual_book.as_ref(), &request.expected)
        && content_matches_expected(actual_content, request.expected.content.as_ref());
    let state_matches =
        reading_states_match(actual_state.as_ref(), request.expected.state.as_ref())?;
    if !expected_rows_match || !state_matches {
        return Ok(lifecycle_stop(Outcome::Deferred {
            reason: DeferredReason::LocalDivergence,
        }));
    }
    // Both guards matched, so an absent book row means a journal-only cloud
    // identity: no books, content or reading-state row exists on this device.
    let document = match parse_document(raw_document.as_deref()) {
        Ok(document) => document,
        Err(DocumentParseError::Missing) => {
            return Ok(lifecycle_stop(Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            }));
        }
        Err(DocumentParseError::Limit) => {
            return Ok(lifecycle_stop(Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            }));
        }
        Err(DocumentParseError::Corrupt) => return Err(ProjectionFailure::Corrupt),
    };
    let key = book_key(&request.book_id);
    let book_heads = document.heads.get(&key).cloned().unwrap_or_default();
    if !head_set_matches(&document, &book_heads, &request.reviewed_heads) {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    if actual_book.is_none() && book_heads.is_empty() {
        // Neither a local row nor a journal head: there is nothing to remove.
        return Ok(lifecycle_stop(Outcome::Deferred {
            reason: DeferredReason::LocalDivergence,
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
    }
    if document.by_id.contains_key(&request.operation_id) {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::InvalidSelection,
        }));
    }
    let already_removed = match &actual_book {
        Some(book) => book.removed,
        // Heads are non-empty here; every head being a null book value means
        // the identity is already globally removed.
        None => book_heads.iter().all(|&index| {
            document
                .operations
                .get(index)
                .is_some_and(|head| head.value.is_none())
        }),
    };
    if already_removed {
        return Ok(lifecycle_stop(Outcome::Unchanged {
            revision: request.revision,
        }));
    }
    if book_heads.is_empty() && document.observed.contains_key(&key) {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    let Some(new_revision) = next_revision(request.revision) else {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    };
    if document.operations.len() >= MAX_JOURNAL_OPERATIONS {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    }
    let new_operation = serde_json::json!({
        "id": &request.operation_id,
        "kind": "book",
        "bookId": &request.book_id,
        "parents": &request.reviewed_heads,
        "value": Value::Null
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
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    }
    if actual_book.is_some() {
        let changed = transaction
            .execute(
                "UPDATE books SET removed=1 WHERE id=?1 AND removed=0",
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
    Ok(LifecycleTxAction {
        outcome: Outcome::Applied {
            revision: new_revision,
        },
        commit: true,
    })
}

/// Append one confirmed book tombstone and hide the publication from the library.
///
/// The caller must hold the live mutation lease identified by the request.
/// Structure and head limits precede lease admission. Inside one `IMMEDIATE`
/// transaction the displayed revision, empty outbox, expected catalog/state/
/// content rows, visibility and exact reviewed current book head set are
/// verified before any write. Ordinary imported or captured publications
/// require the exact nonempty reviewed heads; a zero-head set is accepted only
/// as defensive native compatibility for a genuinely history-free metadata row
/// with no book observation or pending capture. Only one null book operation is
/// appended, the new operation is observed, the publication is marked removed
/// and the revision advances once. Cached bytes, annotations, reading state,
/// other observations and history are preserved, no highlight or progress
/// tombstone is created and no provider request or remote delete occurs.
///
/// A journal-only cloud identity (expected metadata, state and content all
/// null, not removed, and no `books`, content or reading-state row) is
/// removed through the same journal append, but only with a nonempty reviewed
/// set equal to the current book heads; no local row is created or changed.
/// Such an identity whose heads are all tombstones is reported unchanged.
///
/// # Errors
///
/// Returns typed synchronization errors for malformed input, invalid leases,
/// untrusted callers and storage or decoding failures. Expected review, limit,
/// visibility and contention conditions use [`Outcome`] values rather than
/// errors.
pub(crate) fn remove_sync_publication(
    connection: &mut Connection,
    leases: &BookLeaseRegistry,
    window: &WindowId,
    request: RemoveRequest,
) -> Result<Outcome, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    validate_remove_request(&request)?;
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
    let action = match run_removal(&transaction, &request) {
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

fn validate_adopt_request(request: &AdoptRequest) -> Result<(), SyncError> {
    if !is_uuid(&request.lease_id)
        || !is_uuid(&request.device_id)
        || !is_uuid(&request.progress_id)
        || request.cfi.len() > MAX_CFI_BYTES
    {
        return Err(invalid_request());
    }
    validate_guard_fields(&request.book_id, request.revision, &request.expected)?;
    validate_head_ids(&request.device_heads)
}

/// Consume one canonical CFI integer (no sign, no leading zero, JS-safe).
fn take_cfi_integer(input: &[u8]) -> Option<(i64, &[u8])> {
    let length = input
        .iter()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    let (digits, rest) = input.split_at(length);
    if length > 1 && digits.starts_with(b"0") {
        return None;
    }
    let value: i64 = std::str::from_utf8(digits).ok()?.parse().ok()?;
    (value <= MAX_SAFE_REVISION).then_some((value, rest))
}

/// Consume an optional bracketed assertion; `^` escapes the following byte.
fn skip_cfi_assertion(input: &[u8]) -> Option<&[u8]> {
    let Some(body) = input.strip_prefix(b"[") else {
        return Some(input);
    };
    let mut bytes = body.iter().enumerate();
    // Ends at the first unescaped `]`; running out of input is unterminated.
    while let Some((index, &byte)) = bytes.next() {
        match byte {
            b'^' => {
                bytes.next()?;
            }
            b']' => return body.get(index + 1..),
            b'[' | b'(' | b')' | b',' | 0..=0x1f => return None,
            _ => {}
        }
    }
    None
}

fn is_cfi_offset(input: &[u8]) -> bool {
    input
        .strip_prefix(b":")
        .and_then(take_cfi_integer)
        .and_then(|(_, rest)| skip_cfi_assertion(rest))
        .is_some_and(<[u8]>::is_empty)
}

/// `/step` runs, joined across documents by `!`, optionally ending in an offset.
fn is_cfi_path(path: &str) -> bool {
    let mut rest = path.as_bytes();
    // Each iteration consumes one step, so the walk ends with the input.
    loop {
        let Some((step, after)) = rest.strip_prefix(b"/").and_then(take_cfi_integer) else {
            return false;
        };
        let Some(after) = skip_cfi_assertion(after).filter(|_| step > 0) else {
            return false;
        };
        match after.split_first() {
            None => return true,
            Some((b'/', _)) => rest = after,
            Some((b'!', next)) => rest = next,
            Some(_) => return is_cfi_offset(after),
        }
    }
}

/// Bounded syntax check of a point or `parent,start,end` range CFI.
///
/// Target resolution against the publication is not performed here; it belongs
/// to the trusted application engine seam.
fn is_valid_cfi_syntax(cfi: &str) -> bool {
    let Some(inner) = cfi
        .strip_prefix("epubcfi(")
        .and_then(|rest| rest.strip_suffix(')'))
        .filter(|_| cfi.len() <= MAX_CFI_BYTES)
    else {
        return false;
    };
    // Split only on commas outside assertions; each part is validated below.
    let mut parts = Vec::new();
    let (mut start, mut in_assertion, mut escaped) = (0, false, false);
    for (index, byte) in inner.bytes().enumerate() {
        match byte {
            _ if escaped => escaped = false,
            b'^' => escaped = in_assertion,
            b'[' => in_assertion = true,
            b']' => in_assertion = false,
            b',' if !in_assertion => {
                parts.push(&inner[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    parts.push(&inner[start..]);
    match parts.as_slice() {
        [point] => is_cfi_path(point),
        // The engine emits an empty side when one boundary is the parent itself.
        [parent, start, end] => {
            is_cfi_path(parent)
                && !(start.is_empty() && end.is_empty())
                && [start, end]
                    .into_iter()
                    .all(|side| side.is_empty() || is_cfi_path(side))
        }
        _ => false,
    }
}

fn run_adoption(
    transaction: &Transaction<'_>,
    request: &AdoptRequest,
) -> Result<LifecycleTxAction, ProjectionFailure> {
    let row: Option<(i64, Option<String>)> = transaction
        .query_row(
            "SELECT revision,document FROM sync_document WHERE singleton=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(ProjectionFailure::Sqlite)?;
    let Some((actual_revision, raw_document)) = row else {
        return Err(ProjectionFailure::Corrupt);
    };
    if actual_revision != request.revision {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    let pending: bool = transaction
        .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
            row.get(0)
        })
        .map_err(ProjectionFailure::Sqlite)?;
    if pending {
        return Ok(lifecycle_stop(Outcome::Deferred {
            reason: DeferredReason::PendingCapture,
        }));
    }
    let actual_book = content_store::read_book_record(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_content = content_store::read_expected_content(transaction, &request.book_id)
        .map_err(ProjectionFailure::Sqlite)?;
    let actual_state = read_local_state(transaction, &request.book_id)?;
    let expected_rows_match = book_matches_expected(actual_book.as_ref(), &request.expected)
        && content_matches_expected(actual_content, request.expected.content.as_ref());
    let state_matches =
        reading_states_match(actual_state.as_ref(), request.expected.state.as_ref())?;
    if !expected_rows_match || !state_matches {
        return Ok(lifecycle_stop(Outcome::Deferred {
            reason: DeferredReason::LocalDivergence,
        }));
    }
    if request.expected.removed {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::Removed,
        }));
    }
    let document = match parse_document(raw_document.as_deref()) {
        Ok(document) => document,
        Err(DocumentParseError::Missing) => {
            return Ok(lifecycle_stop(Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            }));
        }
        Err(DocumentParseError::Limit) => {
            return Ok(lifecycle_stop(Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            }));
        }
        Err(DocumentParseError::Corrupt) => return Err(ProjectionFailure::Corrupt),
    };
    let book_heads = document
        .heads
        .get(&book_key(&request.book_id))
        .map(Vec::as_slice)
        .unwrap_or_default();
    if book_heads.len() > 1 {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::BookConflict,
        }));
    }
    // A tombstone not yet projected locally already forbids adoption.
    if book_heads.iter().any(|&index| {
        document
            .operations
            .get(index)
            .is_some_and(|operation| operation.value.is_none())
    }) {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::Removed,
        }));
    }
    if !matches!(actual_content, Some(ContentAvailability::Present { .. })) {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::ContentAbsent,
        }));
    }
    if actual_book.is_none() {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::Unavailable,
        }));
    }
    let device_heads = document
        .heads
        .get(&format!(
            "{}/progress/{}",
            request.book_id, request.device_id
        ))
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !head_set_matches(&document, device_heads, &request.device_heads) {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::StaleReview,
        }));
    }
    // Only a current head of the reviewed device may supply the locator.
    let selected = device_heads
        .iter()
        .filter_map(|&index| document.operations.get(index))
        .find(|operation| operation.id == request.progress_id)
        .and_then(|operation| operation.value.as_ref());
    let stored_cfi = selected
        .and_then(|value| value.get("cfi"))
        .and_then(Value::as_str);
    if stored_cfi != Some(request.cfi.as_str()) {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::InvalidSelection,
        }));
    }
    if !is_valid_cfi_syntax(&request.cfi) {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::InvalidLocator,
        }));
    }
    let mut next_state = match actual_state {
        Some(state) => state,
        // Canonical absence alone permits the default pace.
        None => serde_json::from_value(serde_json::json!({
            "id": &request.book_id,
            "cfi": Value::Null,
            "highlights": [],
            "wordsPerMinute": 225
        }))
        .map_err(|_| ProjectionFailure::Corrupt)?,
    };
    if next_state.cfi.as_deref() == Some(request.cfi.as_str()) {
        return Ok(lifecycle_stop(Outcome::Unchanged {
            revision: request.revision,
        }));
    }
    let Some(new_revision) = next_revision(request.revision) else {
        return Ok(lifecycle_stop(Outcome::Refused {
            reason: RefusedReason::JournalLimit,
        }));
    };
    next_state.cfi = Some(request.cfi.clone());
    // The fraction describes a position, so it follows the adopted one.
    next_state.fraction = selected
        .and_then(|value| value.get("fraction"))
        .and_then(Value::as_f64);
    let payload = encode(&next_state).map_err(|_| ProjectionFailure::Invalid)?;
    // The state trigger's snapshot is deliberately kept for the next capture.
    let changed = transaction
        .execute(
            "INSERT INTO reading_states (book_id,payload) VALUES (?1,?2)
             ON CONFLICT(book_id) DO UPDATE SET payload=excluded.payload",
            params![&request.book_id, payload],
        )
        .map_err(ProjectionFailure::Sqlite)?;
    if changed != 1 {
        return Err(ProjectionFailure::Corrupt);
    }
    // The journal is untouched; the revision bump alone invalidates open reviews.
    let changed = transaction
        .execute(
            "UPDATE sync_document SET revision=?1 WHERE singleton=1 AND revision=?2",
            params![new_revision, request.revision],
        )
        .map_err(ProjectionFailure::Sqlite)?;
    if changed != 1 {
        return Err(ProjectionFailure::Corrupt);
    }
    Ok(LifecycleTxAction {
        outcome: Outcome::Applied {
            revision: new_revision,
        },
        commit: true,
    })
}

/// Adopt one reviewed remote reading position into this device's state.
///
/// The caller must hold the live mutation lease identified by the request and
/// must already have resolved the locator against the local publication; native
/// code re-checks syntax and the stored value but accepts no validity claim.
/// Inside one `IMMEDIATE` transaction the displayed revision, empty outbox,
/// expected rows, visibility, present content, complete selected-device head set
/// and selected progress locator are verified before any write. Only the CFI
/// changes (an absent state starts at 225 WPM). The journal, observations,
/// highlights and pace are preserved, the state trigger's snapshot stays pending
/// for the next capture and the revision advances once. An equal locator is
/// reported unchanged without staging.
///
/// # Errors
///
/// Returns typed synchronization errors for malformed input, invalid leases,
/// untrusted callers and storage or decoding failures. Expected review, limit
/// and contention conditions use [`Outcome`] values rather than errors.
pub(crate) fn adopt_sync_resume(
    connection: &mut Connection,
    leases: &BookLeaseRegistry,
    window: &WindowId,
    request: AdoptRequest,
) -> Result<Outcome, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    validate_adopt_request(&request)?;
    if request.device_heads.len() > MAX_HEAD_SET {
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
    let action = match run_adoption(&transaction, &request) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content_store::{self, ContentOrigin};
    use crate::reader_lease::{LeaseMode, LeaseReply};
    use crate::reading_store::encode;
    use rusqlite::params;
    use serde_json::{json, Value};
    use sha2::{Digest, Sha256};
    use std::collections::BTreeMap;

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

    fn progress_op(
        id: &str,
        book: &str,
        device: &str,
        parents: &[String],
        cfi: &str,
        wpm: u32,
    ) -> Value {
        json!({
            "id": id,
            "kind": "progress",
            "bookId": book,
            "deviceId": device,
            "parents": parents,
            "value": {
                "cfi": cfi,
                "wordsPerMinute": wpm,
                "readAt": "2026-12-14T00:00:00Z"
            }
        })
    }

    fn document(operations: Vec<Value>, observed: BTreeMap<String, String>) -> Value {
        let mut observed_object = serde_json::Map::new();
        for (key, value) in observed {
            observed_object.insert(key, json!(value));
        }
        json!({
            "version": 1,
            "deviceId": uuid(999),
            "journal": { "version": 1, "operations": operations },
            "observed": observed_object
        })
    }

    fn open_db() -> Connection {
        let mut connection = Connection::open_in_memory().expect("in-memory database");
        content_store::migrate(&mut connection).expect("migrate");
        crate::catalog_schema::migrate(&mut connection).expect("migrate catalog");
        connection
    }

    fn open_db_at(path: &std::path::Path) -> Connection {
        let mut connection = Connection::open(path).expect("file database");
        content_store::migrate(&mut connection).expect("migrate");
        crate::catalog_schema::migrate(&mut connection).expect("migrate catalog");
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

    fn set_document(connection: &Connection, revision: i64, document: &Value) {
        connection
            .execute(
                "UPDATE sync_document SET revision=?1, document=?2 WHERE singleton=1",
                params![revision, document.to_string()],
            )
            .unwrap();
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

    #[derive(Debug, Clone, PartialEq, Eq)]
    struct Snapshot {
        books: Vec<(String, String, String, String, i64)>,
        content: Vec<(String, i64, String, String, Option<i64>, Option<Vec<u8>>)>,
        states: Vec<(String, String)>,
        revision: i64,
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
        let (revision, document): (i64, Option<String>) = connection
            .query_row(
                "SELECT revision,document FROM sync_document WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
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
            revision,
            document,
            outbox,
        }
    }

    struct LiveCase {
        connection: Connection,
        registry: BookLeaseRegistry,
        window: WindowId,
        lease_id: String,
        id: String,
        book_key: String,
        h1: String,
        h1_key: String,
        content_bytes: Vec<u8>,
        initial_metadata: BookMetadata,
        edited_metadata: BookMetadata,
        local_state: ReadingState,
        next_state: ReadingState,
        document: Value,
    }

    impl LiveCase {
        fn request(&self) -> ProjectRequest {
            ProjectRequest {
                book_id: self.id.clone(),
                revision: REVISION,
                expected: Expected {
                    metadata: Some(self.initial_metadata.clone()),
                    state: Some(self.local_state.clone()),
                    content: Some(Availability::Present {
                        generation: 1,
                        byte_length: self.content_bytes.len() as i64,
                    }),
                    removed: false,
                },
                lease_id: self.lease_id.clone(),
                kind: ProjectKind::Live,
                book_head_id: uuid(4),
                highlight_heads: Some(vec![HighlightHead {
                    highlight_id: self.h1.clone(),
                    operation_id: uuid(5),
                }]),
                next_metadata: Some(self.edited_metadata.clone()),
                next_state: Some(Some(self.next_state.clone())),
            }
        }
    }

    fn live_case_on(connection: Connection) -> LiveCase {
        let content_bytes = b"publication bytes".to_vec();
        let id = book_id(&content_bytes);
        let initial_metadata = metadata(&id, "Title", "a.epub");
        let edited_metadata = metadata(&id, "Remote", "a.epub");
        let h1 = uuid(100);
        let h1_key = format!("{id}/highlight/{h1}");
        let book_key = format!("{id}/book");
        let local_state = reading_state(&id, Some(CFI), WPM, vec![highlight(&h1, "Original one")]);
        let next_state = reading_state(&id, Some(CFI), WPM, vec![highlight(&h1, "Remote one")]);
        insert_book(&connection, &initial_metadata, false);
        insert_content_present(&connection, &id, &content_bytes);
        insert_state(&connection, &local_state);
        clear_outbox(&connection);
        let ops = vec![
            book_op(&uuid(1), &id, &[], Some(book_value(&initial_metadata))),
            highlight_op(
                &uuid(2),
                &id,
                &h1,
                &[],
                Some(highlight(&h1, "Original one")),
            ),
            book_op(
                &uuid(4),
                &id,
                &[uuid(1)],
                Some(book_value(&edited_metadata)),
            ),
            highlight_op(
                &uuid(5),
                &id,
                &h1,
                &[uuid(2)],
                Some(highlight(&h1, "Remote one")),
            ),
        ];
        let doc = document(
            ops,
            observed_map(&[(&book_key, &uuid(1)), (&h1_key, &uuid(2))]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        LiveCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            book_key,
            h1,
            h1_key,
            content_bytes,
            initial_metadata,
            edited_metadata,
            local_state,
            next_state,
            document: doc,
        }
    }

    fn live_case() -> LiveCase {
        live_case_on(open_db())
    }

    struct RemovedCase {
        connection: Connection,
        registry: BookLeaseRegistry,
        window: WindowId,
        lease_id: String,
        id: String,
        meta: BookMetadata,
        edited_meta: BookMetadata,
        state: ReadingState,
        content_bytes: Vec<u8>,
        book_key: String,
        h1: String,
        h1_key: String,
    }

    impl RemovedCase {
        fn request(&self) -> ProjectRequest {
            ProjectRequest {
                book_id: self.id.clone(),
                revision: REVISION,
                expected: Expected {
                    metadata: Some(self.meta.clone()),
                    state: Some(self.state.clone()),
                    content: Some(Availability::Present {
                        generation: 1,
                        byte_length: self.content_bytes.len() as i64,
                    }),
                    removed: true,
                },
                lease_id: self.lease_id.clone(),
                kind: ProjectKind::Live,
                book_head_id: uuid(4),
                highlight_heads: Some(vec![HighlightHead {
                    highlight_id: self.h1.clone(),
                    operation_id: uuid(2),
                }]),
                next_metadata: Some(self.meta.clone()),
                next_state: Some(Some(self.state.clone())),
            }
        }
    }

    fn removed_case_on(connection: Connection) -> RemovedCase {
        let content_bytes = b"restored publication bytes".to_vec();
        let id = book_id(&content_bytes);
        let meta = metadata(&id, "Title", "a.epub");
        let edited_meta = metadata(&id, "Remote", "a.epub");
        let h1 = uuid(100);
        let book_key = format!("{id}/book");
        let h1_key = format!("{id}/highlight/{h1}");
        let state = reading_state(&id, Some(CFI), WPM, vec![highlight(&h1, "Kept note")]);
        insert_book(&connection, &meta, true);
        insert_content_present(&connection, &id, &content_bytes);
        insert_state(&connection, &state);
        clear_outbox(&connection);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        RemovedCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            meta,
            edited_meta,
            state,
            content_bytes,
            book_key,
            h1,
            h1_key,
        }
    }

    fn removed_case() -> RemovedCase {
        removed_case_on(open_db())
    }

    fn standard_removed_document(case: &RemovedCase, head_value: Value) -> Value {
        let operations = vec![
            book_op(&uuid(1), &case.id, &[], Some(book_value(&case.meta))),
            highlight_op(
                &uuid(2),
                &case.id,
                &case.h1,
                &[],
                Some(highlight(&case.h1, "Kept note")),
            ),
            book_op(&uuid(3), &case.id, &[uuid(1)], None),
            book_op(&uuid(4), &case.id, &[uuid(3)], Some(head_value)),
        ];
        document(
            operations,
            observed_map(&[(&case.book_key, &uuid(3)), (&case.h1_key, &uuid(2))]),
        )
    }

    #[test]
    fn live_projection_commits_metadata_highlights_observations_and_suppresses_echoes() {
        let mut connection = open_db();
        let bytes = b"publication bytes".to_vec();
        let id = book_id(&bytes);
        let initial_metadata = metadata(&id, "Title", "a.epub");
        let edited_metadata = metadata(&id, "Remote", "a.epub");
        let h1 = uuid(100);
        let h2 = uuid(101);
        let h3 = uuid(102);
        let device = uuid(90);
        let book_key = format!("{id}/book");
        let h1_key = format!("{id}/highlight/{h1}");
        let h2_key = format!("{id}/highlight/{h2}");
        let h3_key = format!("{id}/highlight/{h3}");
        let progress_key = format!("{id}/progress/{device}");
        let local_state = reading_state(
            &id,
            Some(CFI),
            WPM,
            vec![
                highlight(&h1, "Original one"),
                highlight(&h2, "Original two"),
                highlight(&h3, "Unrelated three"),
            ],
        );
        let next_state = reading_state(
            &id,
            Some(CFI),
            WPM,
            vec![
                highlight(&h1, "Remote one"),
                highlight(&h3, "Unrelated three"),
            ],
        );
        insert_book(&connection, &initial_metadata, false);
        insert_content_present(&connection, &id, &bytes);
        insert_state(&connection, &local_state);
        clear_outbox(&connection);
        let operations = vec![
            book_op(&uuid(1), &id, &[], Some(book_value(&initial_metadata))),
            highlight_op(
                &uuid(2),
                &id,
                &h1,
                &[],
                Some(highlight(&h1, "Original one")),
            ),
            highlight_op(
                &uuid(3),
                &id,
                &h2,
                &[],
                Some(highlight(&h2, "Original two")),
            ),
            highlight_op(
                &uuid(8),
                &id,
                &h3,
                &[],
                Some(highlight(&h3, "Unrelated three")),
            ),
            book_op(
                &uuid(4),
                &id,
                &[uuid(1)],
                Some(book_value(&edited_metadata)),
            ),
            highlight_op(
                &uuid(5),
                &id,
                &h1,
                &[uuid(2)],
                Some(highlight(&h1, "Remote one")),
            ),
            highlight_op(&uuid(6), &id, &h2, &[uuid(3)], None),
            progress_op(&uuid(7), &id, &device, &[], "epubcfi(/6/99)", 500),
        ];
        let original_operations = operations.clone();
        let doc = document(
            operations,
            observed_map(&[
                (&book_key, &uuid(1)),
                (&h1_key, &uuid(2)),
                (&h2_key, &uuid(3)),
                (&h3_key, &uuid(8)),
                (&progress_key, &uuid(7)),
            ]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let request = ProjectRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: Some(initial_metadata.clone()),
                state: Some(local_state.clone()),
                content: Some(Availability::Present {
                    generation: 1,
                    byte_length: bytes.len() as i64,
                }),
                removed: false,
            },
            lease_id: lease_id.clone(),
            kind: ProjectKind::Live,
            book_head_id: uuid(4),
            highlight_heads: Some(vec![
                HighlightHead {
                    highlight_id: h1.clone(),
                    operation_id: uuid(5),
                },
                HighlightHead {
                    highlight_id: h2.clone(),
                    operation_id: uuid(6),
                },
            ]),
            next_metadata: Some(edited_metadata.clone()),
            next_state: Some(Some(next_state.clone())),
        };

        let result =
            apply_sync_publication(&mut connection, &registry, &window, request.clone()).unwrap();
        let applied = Outcome::Applied {
            revision: REVISION + 1,
        };
        let unchanged = Outcome::Unchanged {
            revision: REVISION + 1,
        };
        assert_eq!(
            result,
            PublicationResult {
                book_id: id.clone(),
                outcome: applied.clone(),
                entities: vec![
                    EntityResult {
                        entity_key: book_key.clone(),
                        outcome: applied.clone(),
                    },
                    EntityResult {
                        entity_key: h1_key.clone(),
                        outcome: applied.clone(),
                    },
                    EntityResult {
                        entity_key: h2_key.clone(),
                        outcome: applied.clone(),
                    },
                    EntityResult {
                        entity_key: h3_key.clone(),
                        outcome: unchanged,
                    },
                ],
            }
        );

        let record = content_store::read_book_record(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(record.metadata, edited_metadata);
        assert!(!record.removed);
        let content = content_store::read_content_state(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(
            content.availability,
            content_store::ContentAvailability::Present {
                generation: 1,
                byte_length: bytes.len() as i64,
            }
        );
        assert_eq!(content.origin, ContentOrigin::Import);
        assert_eq!(
            content_store::read_expected_content(&connection, &id)
                .unwrap()
                .unwrap(),
            content_store::ContentAvailability::Present {
                generation: 1,
                byte_length: bytes.len() as i64,
            }
        );
        let stored_payload: String = connection
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id=?1",
                [&id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            serde_json::from_str::<ReadingState>(&stored_payload).unwrap(),
            next_state
        );
        let (revision, stored_document): (i64, String) = connection
            .query_row(
                "SELECT revision,document FROM sync_document WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(revision, REVISION + 1);
        let stored_document: Value = serde_json::from_str(&stored_document).unwrap();
        assert_eq!(
            stored_document["journal"]["operations"],
            json!(original_operations)
        );
        assert_eq!(stored_document["observed"][&book_key], json!(uuid(4)));
        assert_eq!(stored_document["observed"][&h1_key], json!(uuid(5)));
        assert_eq!(stored_document["observed"][&h2_key], json!(uuid(6)));
        assert_eq!(stored_document["observed"][&h3_key], json!(uuid(8)));
        assert_eq!(stored_document["observed"][&progress_key], json!(uuid(7)));
        let outbox_count: i64 = connection
            .query_row("SELECT count(*) FROM sync_outbox", [], |row| row.get(0))
            .unwrap();
        assert_eq!(outbox_count, 0);

        // Replaying the fresh projection is unchanged and writes nothing.
        let before_replay = snapshot(&connection);
        let replay = ProjectRequest {
            revision: REVISION + 1,
            expected: Expected {
                metadata: Some(edited_metadata),
                state: Some(next_state.clone()),
                content: Some(Availability::Present {
                    generation: 1,
                    byte_length: bytes.len() as i64,
                }),
                removed: false,
            },
            highlight_heads: Some(Vec::new()),
            ..request
        };
        let replayed = apply_sync_publication(&mut connection, &registry, &window, replay).unwrap();
        assert_eq!(
            replayed.outcome,
            Outcome::Unchanged {
                revision: REVISION + 1
            }
        );
        assert!(replayed.entities.iter().all(|entity| entity.outcome
            == Outcome::Unchanged {
                revision: REVISION + 1
            }));
        assert_eq!(snapshot(&connection), before_replay);
    }

    #[test]
    fn live_projection_creates_absent_content_for_unobserved_remote_only_identity() {
        let mut connection = open_db();
        let id = book_id(b"remote only");
        let head = metadata(&id, "Remote Title", "r.epub");
        let key = format!("{id}/book");
        let doc = document(
            vec![book_op(&uuid(1), &id, &[], Some(book_value(&head)))],
            observed_map(&[]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let request = ProjectRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: None,
                state: None,
                content: None,
                removed: false,
            },
            lease_id,
            kind: ProjectKind::Live,
            book_head_id: uuid(1),
            highlight_heads: Some(Vec::new()),
            next_metadata: Some(head.clone()),
            next_state: Some(None),
        };
        let result = apply_sync_publication(&mut connection, &registry, &window, request).unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let record = content_store::read_book_record(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(record.metadata, head);
        assert!(!record.removed);
        let content = content_store::read_content_state(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(
            content.availability,
            content_store::ContentAvailability::Absent { generation: 0 }
        );
        assert_eq!(content.origin, ContentOrigin::Download);
        let (revision, stored_document): (i64, String) = connection
            .query_row(
                "SELECT revision,document FROM sync_document WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(revision, REVISION + 1);
        let stored_document: Value = serde_json::from_str(&stored_document).unwrap();
        assert_eq!(stored_document["observed"][&key], json!(uuid(1)));
        let state_count: i64 = connection
            .query_row("SELECT count(*) FROM reading_states", [], |row| row.get(0))
            .unwrap();
        assert_eq!(state_count, 0);
        let outbox_count: i64 = connection
            .query_row("SELECT count(*) FROM sync_outbox", [], |row| row.get(0))
            .unwrap();
        assert_eq!(outbox_count, 0);
    }

    #[test]
    fn guards_return_named_outcomes_without_partial_writes() {
        // Stale revision.
        let mut case = live_case();
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.revision = REVISION - 1;
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::StaleRevision
            }
        );
        assert!(result
            .entities
            .iter()
            .all(|entity| entity.outcome == result.outcome));
        assert_eq!(snapshot(&case.connection), before);

        // Pending outbox/capture.
        let mut case = live_case();
        case.connection
            .execute(
                "INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
                 VALUES ('book',?1,'{}','now')",
                [&case.id],
            )
            .unwrap();
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::PendingCapture
            }
        );
        assert!(result
            .entities
            .iter()
            .all(|entity| entity.outcome == result.outcome));
        assert_eq!(snapshot(&case.connection), before);

        // Expected metadata row mismatch.
        let mut case = live_case();
        case.connection
            .execute("UPDATE books SET title='Local' WHERE id=?1", [&case.id])
            .unwrap();
        clear_outbox(&case.connection);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Local row diverges from its previously observed value.
        let mut case = live_case();
        let local = reading_state(
            &case.id,
            Some(CFI),
            WPM,
            vec![highlight(&case.h1, "Local note")],
        );
        case.connection
            .execute(
                "UPDATE reading_states SET payload=?1 WHERE book_id=?2",
                params![encode(&local).unwrap(), &case.id],
            )
            .unwrap();
        clear_outbox(&case.connection);
        let mut request = case.request();
        request.expected.state = Some(local);
        request.next_state = Some(Some(reading_state(
            &case.id,
            Some(CFI),
            WPM,
            vec![highlight(&case.h1, "Remote one")],
        )));
        let before = snapshot(&case.connection);
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Omitted changed highlight.
        let mut case = live_case();
        let mut request = case.request();
        request.highlight_heads = Some(Vec::new());
        let before = snapshot(&case.connection);
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert!(result
            .entities
            .iter()
            .all(|entity| entity.outcome == result.outcome));
        assert_eq!(snapshot(&case.connection), before);

        // Ambiguous highlight heads.
        let mut case = live_case();
        let mut operations = case.document["journal"]["operations"]
            .as_array()
            .unwrap()
            .clone();
        operations.push(highlight_op(
            &uuid(6),
            &case.id,
            &case.h1,
            &[uuid(2)],
            Some(highlight(&case.h1, "Other head")),
        ));
        let doc = document(
            operations,
            observed_map(&[(&case.book_key, &uuid(1)), (&case.h1_key, &uuid(2))]),
        );
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::AnnotationConflict
            }
        );
        assert!(result
            .entities
            .iter()
            .all(|entity| entity.outcome == result.outcome));
        assert_eq!(snapshot(&case.connection), before);

        // Forged selected metadata and edited selected highlight value.
        let mut case = live_case();
        let mut request = case.request();
        request.next_metadata = Some(metadata(&case.id, "Forged", "a.epub"));
        let before = snapshot(&case.connection);
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        let mut case = live_case();
        let mut request = case.request();
        request.next_state = Some(Some(reading_state(
            &case.id,
            Some(CFI),
            WPM,
            vec![highlight(&case.h1, "Forged note")],
        )));
        let before = snapshot(&case.connection);
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Already hidden local identity cannot be live-projected.
        let mut case = live_case();
        case.connection
            .execute("UPDATE books SET removed=1 WHERE id=?1", [&case.id])
            .unwrap();
        let mut request = case.request();
        request.expected.removed = true;
        let before = snapshot(&case.connection);
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::Removed
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn invalid_or_wrong_mode_lease_is_typed_error_without_writes() {
        let mut case = live_case();
        let request = case.request();
        let before = snapshot(&case.connection);
        let wrong_window = WindowId::from_parts("secondary", Some("tauri://localhost/index.html"));
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &wrong_window, request);
        let error = result.expect_err("foreign window must be rejected");
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);
        assert_eq!(snapshot(&case.connection), before);

        let mut case = live_case();
        let forged = uuid(77);
        let mut request = case.request();
        request.lease_id = forged;
        let before = snapshot(&case.connection);
        let error =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .expect_err("unknown lease must be rejected");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

        // A reader token is not valid mutation admission.
        let mut connection = open_db();
        let id = book_id(b"reader owns");
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let reader_lease = match registry.acquire(&window, &id, LeaseMode::Reader).unwrap() {
            LeaseReply::Acquired { lease_id } => lease_id,
            LeaseReply::Deferred { .. } => panic!("reader lease unexpectedly deferred"),
        };
        let before = snapshot(&connection);
        let request = ProjectRequest {
            book_id: id.clone(),
            revision: 0,
            expected: Expected {
                metadata: None,
                state: None,
                content: None,
                removed: false,
            },
            lease_id: reader_lease,
            kind: ProjectKind::Tombstone,
            book_head_id: uuid(1),
            highlight_heads: None,
            next_metadata: None,
            next_state: None,
        };
        let error = apply_sync_publication(&mut connection, &registry, &window, request)
            .expect_err("reader token cannot admit mutation");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&connection), before);
    }

    #[test]
    fn tombstone_projection_retains_bytes_notes_state_and_other_observations() {
        let mut connection = open_db();
        let bytes = b"publication bytes".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "Title", "a.epub");
        let h1 = uuid(100);
        let h2 = uuid(101);
        let device = uuid(90);
        let book_key = format!("{id}/book");
        let h1_key = format!("{id}/highlight/{h1}");
        let h2_key = format!("{id}/highlight/{h2}");
        let progress_key = format!("{id}/progress/{device}");
        let state = reading_state(
            &id,
            Some(CFI),
            WPM,
            vec![highlight(&h1, "Note one"), highlight(&h2, "Note two")],
        );
        insert_book(&connection, &meta, false);
        insert_content_present(&connection, &id, &bytes);
        insert_state(&connection, &state);
        clear_outbox(&connection);
        let operations = vec![
            book_op(&uuid(1), &id, &[], Some(book_value(&meta))),
            highlight_op(&uuid(2), &id, &h1, &[], Some(highlight(&h1, "Note one"))),
            highlight_op(&uuid(3), &id, &h2, &[], Some(highlight(&h2, "Note two"))),
            progress_op(&uuid(4), &id, &device, &[], "epubcfi(/6/99)", 500),
            book_op(&uuid(9), &id, &[uuid(1)], None),
        ];
        let original_operations = operations.clone();
        let doc = document(
            operations,
            observed_map(&[
                (&book_key, &uuid(1)),
                (&h1_key, &uuid(2)),
                (&h2_key, &uuid(3)),
                (&progress_key, &uuid(4)),
            ]),
        );
        set_document(&connection, REVISION, &doc);
        let state_payload: String = connection
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id=?1",
                [&id],
                |row| row.get(0),
            )
            .unwrap();
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let request = ProjectRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: Some(meta.clone()),
                state: Some(state.clone()),
                content: Some(Availability::Present {
                    generation: 1,
                    byte_length: bytes.len() as i64,
                }),
                removed: false,
            },
            lease_id,
            kind: ProjectKind::Tombstone,
            book_head_id: uuid(9),
            highlight_heads: None,
            next_metadata: None,
            next_state: None,
        };
        let result =
            apply_sync_publication(&mut connection, &registry, &window, request.clone()).unwrap();
        assert_eq!(
            result,
            PublicationResult {
                book_id: id.clone(),
                outcome: Outcome::Applied {
                    revision: REVISION + 1
                },
                entities: vec![EntityResult {
                    entity_key: book_key.clone(),
                    outcome: Outcome::Applied {
                        revision: REVISION + 1
                    },
                }],
            }
        );
        let record = content_store::read_book_record(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(record.metadata, meta);
        assert!(record.removed);
        let content = snapshot(&connection).content;
        assert_eq!(content.len(), 1);
        assert_eq!(content[0].0, id);
        assert_eq!(content[0].1, 1);
        assert_eq!(content[0].2, "present");
        assert_eq!(content[0].3, "import");
        assert_eq!(content[0].4, Some(bytes.len() as i64));
        assert_eq!(content[0].5.as_deref(), Some(bytes.as_slice()));
        let stored_payload: String = connection
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id=?1",
                [&id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_payload, state_payload);
        let (revision, stored_document): (i64, String) = connection
            .query_row(
                "SELECT revision,document FROM sync_document WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(revision, REVISION + 1);
        let stored_document: Value = serde_json::from_str(&stored_document).unwrap();
        assert_eq!(
            stored_document["journal"]["operations"],
            json!(original_operations)
        );
        assert_eq!(stored_document["observed"][&book_key], json!(uuid(9)));
        assert_eq!(stored_document["observed"][&h1_key], json!(uuid(2)));
        assert_eq!(stored_document["observed"][&h2_key], json!(uuid(3)));
        assert_eq!(stored_document["observed"][&progress_key], json!(uuid(4)));
        let outbox_count: i64 = connection
            .query_row("SELECT count(*) FROM sync_outbox", [], |row| row.get(0))
            .unwrap();
        assert_eq!(outbox_count, 0);

        // Fresh matching review of the already hidden record is unchanged.
        let before = snapshot(&connection);
        let replay = ProjectRequest {
            revision: REVISION + 1,
            expected: Expected {
                metadata: Some(meta),
                state: Some(state),
                content: Some(Availability::Present {
                    generation: 1,
                    byte_length: bytes.len() as i64,
                }),
                removed: true,
            },
            ..request
        };
        let replayed = apply_sync_publication(&mut connection, &registry, &window, replay).unwrap();
        assert_eq!(
            replayed.outcome,
            Outcome::Unchanged {
                revision: REVISION + 1
            }
        );
        assert_eq!(snapshot(&connection), before);
    }

    #[test]
    fn tombstone_remote_only_uses_last_live_ancestor_or_stays_journal_only() {
        // Remote-only identity with a causal live ancestor persists that metadata.
        let mut connection = open_db();
        let id = book_id(b"remote tombstone");
        let meta = metadata(&id, "Ancestor", "a.epub");
        let key = format!("{id}/book");
        let doc = document(
            vec![
                book_op(&uuid(1), &id, &[], Some(book_value(&meta))),
                book_op(&uuid(9), &id, &[uuid(1)], None),
            ],
            observed_map(&[]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let request = ProjectRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: None,
                state: None,
                content: None,
                removed: false,
            },
            lease_id,
            kind: ProjectKind::Tombstone,
            book_head_id: uuid(9),
            highlight_heads: None,
            next_metadata: None,
            next_state: None,
        };
        let result = apply_sync_publication(&mut connection, &registry, &window, request).unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let record = content_store::read_book_record(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(record.metadata, meta);
        assert!(record.removed);
        let content = content_store::read_content_state(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(
            content.availability,
            content_store::ContentAvailability::Absent { generation: 0 }
        );
        assert_eq!(content.origin, ContentOrigin::Download);
        let stored_document: String = connection
            .query_row(
                "SELECT document FROM sync_document WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let stored_document: Value = serde_json::from_str(&stored_document).unwrap();
        assert_eq!(stored_document["observed"][&key], json!(uuid(9)));
        let outbox_count: i64 = connection
            .query_row("SELECT count(*) FROM sync_outbox", [], |row| row.get(0))
            .unwrap();
        assert_eq!(outbox_count, 0);

        // Ancestry-less tombstone remains journal-only and invents no local rows.
        let mut connection = open_db();
        let id = book_id(b"journal only");
        let key = format!("{id}/book");
        let doc = document(vec![book_op(&uuid(10), &id, &[], None)], observed_map(&[]));
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let request = ProjectRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: None,
                state: None,
                content: None,
                removed: false,
            },
            lease_id,
            kind: ProjectKind::Tombstone,
            book_head_id: uuid(10),
            highlight_heads: None,
            next_metadata: None,
            next_state: None,
        };
        let result = apply_sync_publication(&mut connection, &registry, &window, request).unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let books: i64 = connection
            .query_row("SELECT count(*) FROM books", [], |row| row.get(0))
            .unwrap();
        let contents: i64 = connection
            .query_row("SELECT count(*) FROM publication_content", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!((books, contents), (0, 0));
        let stored_document: String = connection
            .query_row(
                "SELECT document FROM sync_document WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let stored_document: Value = serde_json::from_str(&stored_document).unwrap();
        assert_eq!(stored_document["observed"][&key], json!(uuid(10)));
    }

    #[test]
    fn tombstone_conflict_and_later_live_projection_never_hide_or_restore() {
        // Competing live and tombstone book heads refuse without hiding.
        let mut case = live_case();
        case.connection
            .execute("UPDATE books SET title='Title' WHERE id=?1", [&case.id])
            .unwrap();
        let mut operations = case.document["journal"]["operations"]
            .as_array()
            .unwrap()
            .clone();
        operations.push(book_op(&uuid(9), &case.id, &[uuid(1)], None));
        let doc = document(
            operations,
            observed_map(&[(&case.book_key, &uuid(1)), (&case.h1_key, &uuid(2))]),
        );
        set_document(&case.connection, REVISION, &doc);
        clear_outbox(&case.connection);
        let before = snapshot(&case.connection);
        let request = ProjectRequest {
            book_id: case.id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: Some(case.initial_metadata.clone()),
                state: Some(case.local_state.clone()),
                content: Some(Availability::Present {
                    generation: 1,
                    byte_length: case.content_bytes.len() as i64,
                }),
                removed: false,
            },
            lease_id: case.lease_id.clone(),
            kind: ProjectKind::Tombstone,
            book_head_id: uuid(9),
            highlight_heads: None,
            next_metadata: None,
            next_state: None,
        };
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::BookConflict
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // A sole live descendant restores an already hidden identity only when
        // its metadata still matches the retained row and observed tombstone.
        let mut case = live_case_on(open_db());
        case.connection
            .execute("UPDATE books SET removed=1 WHERE id=?1", [&case.id])
            .unwrap();
        clear_outbox(&case.connection);
        let operations = vec![
            book_op(
                &uuid(1),
                &case.id,
                &[],
                Some(book_value(&case.initial_metadata)),
            ),
            highlight_op(
                &uuid(2),
                &case.id,
                &case.h1,
                &[],
                Some(highlight(&case.h1, "Original one")),
            ),
            book_op(&uuid(9), &case.id, &[uuid(1)], None),
            book_op(
                &uuid(10),
                &case.id,
                &[uuid(9)],
                Some(book_value(&case.initial_metadata)),
            ),
        ];
        let original_operations = operations.clone();
        let doc = document(
            operations,
            observed_map(&[(&case.book_key, &uuid(9)), (&case.h1_key, &uuid(2))]),
        );
        set_document(&case.connection, REVISION, &doc);
        clear_outbox(&case.connection);
        let before = snapshot(&case.connection);
        let request = ProjectRequest {
            book_id: case.id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: Some(case.initial_metadata.clone()),
                state: Some(case.local_state.clone()),
                content: Some(Availability::Present {
                    generation: 1,
                    byte_length: case.content_bytes.len() as i64,
                }),
                removed: true,
            },
            lease_id: case.lease_id.clone(),
            kind: ProjectKind::Live,
            book_head_id: uuid(10),
            highlight_heads: Some(Vec::new()),
            next_metadata: Some(case.initial_metadata.clone()),
            next_state: Some(Some(case.local_state.clone())),
        };
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let after = snapshot(&case.connection);
        assert_eq!(
            after.books,
            vec![(
                case.id.clone(),
                case.initial_metadata.title.clone(),
                case.initial_metadata.author.clone(),
                case.initial_metadata.filename.clone(),
                0
            )]
        );
        assert_eq!(after.content, before.content);
        assert_eq!(after.states, before.states);
        assert_eq!(after.outbox, before.outbox);
        assert_eq!(after.revision, REVISION + 1);
        let stored: Value = serde_json::from_str(after.document.as_deref().unwrap()).unwrap();
        assert_eq!(stored["journal"]["operations"], json!(original_operations));
        assert_eq!(stored["observed"][&case.book_key], json!(uuid(10)));
        assert_eq!(stored["observed"][&case.h1_key], json!(uuid(2)));
    }

    #[test]
    fn removed_verified_descendant_live_projection_restores_without_other_changes() {
        let mut case = removed_case();
        let doc = standard_removed_document(&case, book_value(&case.meta));
        let original_operations = doc["journal"]["operations"].clone();
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        assert_eq!(before.books[0].4, 1);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        assert_eq!(
            result.entities,
            vec![
                EntityResult {
                    entity_key: case.book_key.clone(),
                    outcome: Outcome::Applied {
                        revision: REVISION + 1
                    },
                },
                EntityResult {
                    entity_key: case.h1_key.clone(),
                    outcome: Outcome::Unchanged {
                        revision: REVISION + 1
                    },
                },
            ]
        );
        let after = snapshot(&case.connection);
        assert_eq!(
            after.books,
            vec![(
                case.id.clone(),
                case.meta.title.clone(),
                case.meta.author.clone(),
                case.meta.filename.clone(),
                0
            )]
        );
        assert_eq!(after.content, before.content);
        assert_eq!(after.states, before.states);
        assert!(after.outbox.is_empty());
        assert_eq!(after.revision, REVISION + 1);
        let stored: Value = serde_json::from_str(after.document.as_deref().unwrap()).unwrap();
        assert_eq!(stored["journal"]["operations"], original_operations);
        assert_eq!(stored["observed"][&case.book_key], json!(uuid(4)));
        assert_eq!(stored["observed"][&case.h1_key], json!(uuid(2)));
    }

    #[test]
    fn removed_live_projection_refuses_non_descendant_or_foreign_observed_tombstone() {
        // The observed tombstone is no longer present in the stored document.
        let mut case = removed_case();
        let mut doc = standard_removed_document(&case, book_value(&case.meta));
        doc["observed"][case.book_key.as_str()] = json!(uuid(99));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::Removed
            }
        );
        assert!(result
            .entities
            .iter()
            .all(|entity| entity.outcome == result.outcome));
        assert_eq!(snapshot(&case.connection), before);

        // The observed operation is another book's tombstone.
        let mut case = removed_case();
        let foreign_id = book_id(b"foreign book");
        let mut doc = standard_removed_document(&case, book_value(&case.meta));
        doc["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(book_op(&uuid(7), &foreign_id, &[], None));
        doc["observed"][case.book_key.as_str()] = json!(uuid(7));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::Removed
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn removed_live_projection_requires_an_observed_tombstone() {
        // No book observation at all.
        let mut case = removed_case();
        let mut doc = standard_removed_document(&case, book_value(&case.meta));
        doc["observed"]
            .as_object_mut()
            .unwrap()
            .remove(case.book_key.as_str());
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::Removed
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // The observed operation is a live book value, not a tombstone.
        let mut case = removed_case();
        let mut doc = standard_removed_document(&case, book_value(&case.meta));
        doc["observed"][case.book_key.as_str()] = json!(uuid(1));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::Removed
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn removed_live_projection_defers_for_forged_null_or_mismatched_metadata() {
        // Forged next metadata does not match the live head.
        let mut case = removed_case();
        let doc = standard_removed_document(&case, book_value(&case.meta));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.next_metadata = Some(case.edited_meta.clone());
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // The live head metadata differs from the retained row.
        let mut case = removed_case();
        let doc = standard_removed_document(&case, book_value(&case.edited_meta));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // The unique nearest live ancestor of the tombstone disagrees.
        let mut case = removed_case();
        let operations = vec![
            book_op(&uuid(1), &case.id, &[], Some(book_value(&case.edited_meta))),
            highlight_op(
                &uuid(2),
                &case.id,
                &case.h1,
                &[],
                Some(highlight(&case.h1, "Kept note")),
            ),
            book_op(&uuid(3), &case.id, &[uuid(1)], None),
            book_op(&uuid(4), &case.id, &[uuid(3)], Some(book_value(&case.meta))),
        ];
        let doc = document(
            operations,
            observed_map(&[(&case.book_key, &uuid(3)), (&case.h1_key, &uuid(2))]),
        );
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Null expected metadata cannot identify the retained row.
        let mut case = removed_case();
        let doc = standard_removed_document(&case, book_value(&case.meta));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.expected.metadata = None;
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn removed_live_projection_refuses_competing_live_and_tombstone_heads() {
        // Competing live and tombstone heads.
        let mut case = removed_case();
        let operations = vec![
            book_op(&uuid(1), &case.id, &[], Some(book_value(&case.meta))),
            highlight_op(
                &uuid(2),
                &case.id,
                &case.h1,
                &[],
                Some(highlight(&case.h1, "Kept note")),
            ),
            book_op(&uuid(3), &case.id, &[uuid(1)], None),
            book_op(&uuid(4), &case.id, &[uuid(1)], Some(book_value(&case.meta))),
        ];
        let doc = document(
            operations,
            observed_map(&[(&case.book_key, &uuid(3)), (&case.h1_key, &uuid(2))]),
        );
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::BookConflict
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Two live heads.
        let mut case = removed_case();
        let operations = vec![
            book_op(&uuid(1), &case.id, &[], Some(book_value(&case.meta))),
            highlight_op(
                &uuid(2),
                &case.id,
                &case.h1,
                &[],
                Some(highlight(&case.h1, "Kept note")),
            ),
            book_op(&uuid(4), &case.id, &[], Some(book_value(&case.meta))),
        ];
        let doc = document(
            operations,
            observed_map(&[(&case.book_key, &uuid(1)), (&case.h1_key, &uuid(2))]),
        );
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::BookConflict
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn last_causal_live_ancestor_value_returns_nearest_full_value_or_none() {
        let id = book_id(b"ancestor v2");
        let root_meta = metadata(&id, "Root", "a.epub");
        let near_meta = metadata(&id, "Nearest", "a.epub");
        let mut root = v2_book_value(&root_meta);
        let mut near = v2_book_value(&near_meta);
        root["sources"] = json!([{"path": "root.epub", "revision": "r1"}]);
        near["sources"] = json!([{"path": "near.epub", "revision": "r2"}]);
        let operations = vec![
            book_op(&uuid(1), &id, &[], Some(root)),
            book_op(&uuid(2), &id, &[uuid(1)], Some(near)),
            book_op(&uuid(3), &id, &[uuid(2)], None),
        ];
        let mut doc = document(operations, observed_map(&[]));
        doc["journal"]["version"] = json!(2);
        let parsed = parse_document(Some(&doc.to_string()))
            .ok()
            .expect("stored document must parse");
        let head_index = parsed.by_id[&uuid(3)];
        let value = last_causal_live_ancestor_value(&parsed, head_index, &id)
            .unwrap()
            .expect("unique nearest live ancestor");
        let expected = v2_book_value(&near_meta);
        assert_eq!(value, expected);
        assert!(value.get("sources").is_none());
        assert_eq!(value.as_object().unwrap().len(), 15);

        // Equal nearest values remain unique after `sources` is dropped.
        let mut left = v2_book_value(&near_meta);
        let right = v2_book_value(&near_meta);
        left["sources"] = json!([{"path": "left.epub"}]);
        let operations = vec![
            book_op(&uuid(1), &id, &[], Some(left)),
            book_op(&uuid(2), &id, &[], Some(right)),
            book_op(&uuid(3), &id, &[uuid(1), uuid(2)], None),
        ];
        let mut doc = document(operations, observed_map(&[]));
        doc["journal"]["version"] = json!(2);
        let parsed = parse_document(Some(&doc.to_string()))
            .ok()
            .expect("stored document must parse");
        let head_index = parsed.by_id[&uuid(3)];
        assert_eq!(
            last_causal_live_ancestor_value(&parsed, head_index, &id).unwrap(),
            Some(expected)
        );

        // Conflicting nearest live ancestors yield no unique value.
        let other_meta = metadata(&id, "Other", "a.epub");
        let operations = vec![
            book_op(&uuid(1), &id, &[], Some(v2_book_value(&near_meta))),
            book_op(&uuid(2), &id, &[], Some(v2_book_value(&other_meta))),
            book_op(&uuid(3), &id, &[uuid(1), uuid(2)], None),
        ];
        let mut doc = document(operations, observed_map(&[]));
        doc["journal"]["version"] = json!(2);
        let parsed = parse_document(Some(&doc.to_string()))
            .ok()
            .expect("stored document must parse");
        let head_index = parsed.by_id[&uuid(3)];
        assert_eq!(
            last_causal_live_ancestor_value(&parsed, head_index, &id).unwrap(),
            None
        );
    }

    #[test]
    fn parsed_document_records_the_stored_journal_version() {
        let id = book_id(b"journal version");
        let meta = metadata(&id, "Title", "a.epub");
        let v1 = document(
            vec![book_op(&uuid(1), &id, &[], Some(book_value(&meta)))],
            observed_map(&[]),
        );
        let parsed = parse_document(Some(&v1.to_string()))
            .ok()
            .expect("stored document must parse");
        assert_eq!(parsed.journal_version, 1);

        let mut v2 = document(
            vec![book_op(&uuid(1), &id, &[], Some(v2_book_value(&meta)))],
            observed_map(&[]),
        );
        v2["journal"]["version"] = json!(2);
        let parsed = parse_document(Some(&v2.to_string()))
            .ok()
            .expect("stored document must parse");
        assert_eq!(parsed.journal_version, 2);
    }

    #[test]
    fn injected_sqlite_failure_rolls_back_all_rows_observations_echoes_and_revision() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let connection = open_db_at(&path);
        let mut case = live_case_on(connection);
        let request = case.request();
        let before = snapshot(&case.connection);
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_sync_document
                 BEFORE UPDATE ON sync_document
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error = apply_sync_publication(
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
        let result =
            apply_sync_publication(&mut reopened, &case.registry, &case.window, request).unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
    }

    #[test]
    fn journal_limits_distinguish_over_limit_from_malformed_input() {
        let mut case = live_case();
        let before = snapshot(&case.connection);

        // Structurally valid 129-head selection is journal-limit, not invalid-request.
        let mut request = case.request();
        let mut heads = Vec::new();
        // Keep the real stored head and add 128 unique valid UUID selections.
        heads.push(HighlightHead {
            highlight_id: case.h1.clone(),
            operation_id: uuid(5),
        });
        for index in 0..128u64 {
            heads.push(HighlightHead {
                highlight_id: uuid(1_000 + index),
                operation_id: uuid(2_000 + index),
            });
        }
        request.highlight_heads = Some(heads);
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert!(result
            .entities
            .iter()
            .all(|entity| entity.outcome == result.outcome));
        assert_eq!(snapshot(&case.connection), before);

        // 128 unique selections stay inside the head limit and fail later as a
        // forged selection, not as journal-limit.
        let mut case = live_case();
        let before = snapshot(&case.connection);
        let mut request = case.request();
        let mut heads = vec![HighlightHead {
            highlight_id: case.h1.clone(),
            operation_id: uuid(5),
        }];
        for index in 0..127u64 {
            heads.push(HighlightHead {
                highlight_id: uuid(3_000 + index),
                operation_id: uuid(4_000 + index),
            });
        }
        request.highlight_heads = Some(heads);
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Duplicate head identifiers are malformed before the journal limit,
        // even when the array also exceeds the limit.
        let mut case = live_case();
        let before = snapshot(&case.connection);
        let mut request = case.request();
        let mut heads = vec![HighlightHead {
            highlight_id: case.h1.clone(),
            operation_id: uuid(5),
        }];
        for index in 0..127u64 {
            heads.push(HighlightHead {
                highlight_id: uuid(5_000 + index),
                operation_id: uuid(6_000 + index),
            });
        }
        heads.push(HighlightHead {
            highlight_id: case.h1.clone(),
            operation_id: uuid(7_000),
        });
        request.highlight_heads = Some(heads);
        let error =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .expect_err("duplicate highlights are malformed");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

        // Structurally valid stored document over the 8 MiB bound is refused.
        let mut case = live_case();
        let mut huge = serde_json::to_string(&case.document).unwrap();
        huge.push_str(&" ".repeat(MAX_JOURNAL_BYTES + 1 - huge.len()));
        case.connection
            .execute(
                "UPDATE sync_document SET document=?1 WHERE singleton=1",
                [&huge],
            )
            .unwrap();
        clear_outbox(&case.connection);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Revision overflow fails closed without writing.
        let mut case = live_case();
        case.connection
            .execute(
                "UPDATE sync_document SET revision=?1 WHERE singleton=1",
                [MAX_SAFE_REVISION],
            )
            .unwrap();
        clear_outbox(&case.connection);
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.revision = MAX_SAFE_REVISION;
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Unsafe/negative revisions are malformed input.
        let mut case = live_case();
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.revision = MAX_SAFE_REVISION + 1;
        let error =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .expect_err("unsafe revision must be rejected");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

        // A structurally valid stored document over the operation ceiling is a limit refusal.
        let mut case = live_case();
        let mut operations = vec![book_op(
            &uuid(1),
            &case.id,
            &[],
            Some(book_value(&case.initial_metadata)),
        )];
        for index in 0..20_001u64 {
            operations.push(book_op(
                &uuid(100_000 + index),
                &case.id,
                &[],
                Some(book_value(&case.initial_metadata)),
            ));
        }
        let huge = document(operations, observed_map(&[(&case.book_key, &uuid(1))]));
        set_document(&case.connection, REVISION, &huge);
        clear_outbox(&case.connection);
        let before = snapshot(&case.connection);
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn sqlite_busy_begin_reports_contention_before_reading_guards() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = live_case_on(open_db_at(&path));
        case.connection
            .busy_timeout(std::time::Duration::ZERO)
            .unwrap();
        let request = case.request();
        let before = snapshot(&case.connection);
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        blocker.execute_batch("ROLLBACK").unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::Contention
            }
        );
        assert!(result
            .entities
            .iter()
            .all(|entity| entity.outcome == result.outcome));
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn request_contract_deserializes_camel_case_and_serializes_outcomes() {
        let id = book_id(b"serde");
        let meta = metadata(&id, "Title", "a.epub");
        let state = reading_state(&id, Some(CFI), WPM, Vec::new());
        let request: ProjectRequest = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": {
                "metadata": meta,
                "state": state,
                "content": { "kind": "present", "generation": 1, "byteLength": 3 },
                "removed": false
            },
            "leaseId": uuid(1),
            "kind": "live",
            "bookHeadId": uuid(2),
            "highlightHeads": [],
            "nextMetadata": meta,
            "nextState": null
        }))
        .unwrap();
        assert_eq!(request.kind, ProjectKind::Live);
        assert_eq!(request.next_state, Some(None));
        assert_eq!(
            request.expected.content,
            Some(Availability::Present {
                generation: 1,
                byte_length: 3
            })
        );

        let tombstone: ProjectRequest = serde_json::from_value(json!({
            "bookId": id,
            "revision": 0,
            "expected": {
                "metadata": null,
                "state": null,
                "content": null,
                "removed": false
            },
            "leaseId": uuid(1),
            "kind": "tombstone",
            "bookHeadId": uuid(2)
        }))
        .unwrap();
        assert_eq!(tombstone.kind, ProjectKind::Tombstone);
        assert_eq!(tombstone.next_state, None);

        assert_eq!(
            serde_json::to_value(PublicationResult {
                book_id: id,
                outcome: Outcome::Refused {
                    reason: RefusedReason::JournalLimit
                },
                entities: vec![EntityResult {
                    entity_key: "k".to_owned(),
                    outcome: Outcome::Deferred {
                        reason: DeferredReason::AnnotationConflict
                    }
                }]
            })
            .unwrap(),
            json!({
                "bookId": book_id(b"serde"),
                "outcome": { "kind": "refused", "reason": "journal-limit" },
                "entities": [{
                    "entityKey": "k",
                    "outcome": { "kind": "deferred", "reason": "annotation-conflict" }
                }]
            })
        );
    }

    fn annotation_highlight(id: &str, note: &str, text: &str, created_at: &str) -> Value {
        json!({
            "id": id,
            "cfi": "epubcfi(/6/2!/4/2/1:0)",
            "section": 1,
            "chapter": "Chapter",
            "offset": 4,
            "text": text,
            "note": note,
            "createdAt": created_at
        })
    }

    fn stored_state(connection: &Connection, id: &str) -> ReadingState {
        let payload: String = connection
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id=?1",
                [id],
                |row| row.get(0),
            )
            .unwrap();
        serde_json::from_str(&payload).unwrap()
    }

    fn stored_document(connection: &Connection) -> (i64, Value) {
        let (revision, raw): (i64, String) = connection
            .query_row(
                "SELECT revision,document FROM sync_document WHERE singleton=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        (revision, serde_json::from_str(&raw).unwrap())
    }

    struct AnnotationCase {
        connection: Connection,
        registry: BookLeaseRegistry,
        window: WindowId,
        lease_id: String,
        id: String,
        book_key: String,
        highlight_id: String,
        highlight_key: String,
        other_highlight_id: String,
        other_highlight_key: String,
        progress_key: String,
        book_head: String,
        root: String,
        head_a: String,
        head_b: String,
        other_op: String,
        progress_id: String,
        live_a: Value,
        live_b: Value,
        other_value: Value,
        expected: Expected,
        initial_metadata: BookMetadata,
        document: Value,
    }

    impl AnnotationCase {
        fn request(&self) -> AnnotationRequest {
            AnnotationRequest {
                book_id: self.id.clone(),
                revision: REVISION,
                expected: self.expected.clone(),
                lease_id: self.lease_id.clone(),
                book_heads: vec![self.book_head.clone()],
                highlight_id: self.highlight_id.clone(),
                reviewed_heads: vec![self.head_a.clone(), self.head_b.clone()],
                resolution: AnnotationResolution {
                    operation_id: uuid(20),
                    value: self.live_b.clone(),
                },
            }
        }
    }

    fn annotation_case_on(connection: Connection) -> AnnotationCase {
        let content_bytes = b"annotation publication bytes".to_vec();
        let id = book_id(&content_bytes);
        let initial_metadata = metadata(&id, "Title", "a.epub");
        let highlight_id = uuid(100);
        let other_highlight_id = uuid(101);
        let device = uuid(90);
        let book_head = uuid(1);
        let root = uuid(2);
        let head_a = uuid(3);
        let head_b = uuid(4);
        let other_op = uuid(5);
        let progress_id = uuid(6);
        let book_key = format!("{id}/book");
        let highlight_key = format!("{id}/highlight/{highlight_id}");
        let other_highlight_key = format!("{id}/highlight/{other_highlight_id}");
        let progress_key = format!("{id}/progress/{device}");
        let live_a =
            annotation_highlight(&highlight_id, "A note", "A quote", "2026-12-13T08:00:00Z");
        let live_b =
            annotation_highlight(&highlight_id, "B note", "B quote", "2026-12-13T20:00:00Z");
        let other_value = annotation_highlight(
            &other_highlight_id,
            "Other note",
            "Other quote",
            "2026-12-12T08:00:00Z",
        );
        let local_state = reading_state(
            &id,
            Some(CFI),
            WPM,
            vec![live_a.clone(), other_value.clone()],
        );
        insert_book(&connection, &initial_metadata, false);
        insert_content_present(&connection, &id, &content_bytes);
        insert_state(&connection, &local_state);
        clear_outbox(&connection);
        let ops = vec![
            book_op(&book_head, &id, &[], Some(book_value(&initial_metadata))),
            highlight_op(
                &root,
                &id,
                &highlight_id,
                &[],
                Some(annotation_highlight(
                    &highlight_id,
                    "Root note",
                    "Root quote",
                    "2026-12-13T00:00:00Z",
                )),
            ),
            highlight_op(
                &head_a,
                &id,
                &highlight_id,
                &[root.clone()],
                Some(live_a.clone()),
            ),
            highlight_op(
                &head_b,
                &id,
                &highlight_id,
                &[root.clone()],
                Some(live_b.clone()),
            ),
            highlight_op(
                &other_op,
                &id,
                &other_highlight_id,
                &[],
                Some(other_value.clone()),
            ),
            progress_op(&progress_id, &id, &device, &[], CFI, WPM),
        ];
        let doc = document(
            ops,
            observed_map(&[
                (&book_key, &book_head),
                (&highlight_key, &root),
                (&other_highlight_key, &other_op),
                (&progress_key, &progress_id),
            ]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let expected = Expected {
            metadata: Some(initial_metadata.clone()),
            state: Some(local_state.clone()),
            content: Some(Availability::Present {
                generation: 1,
                byte_length: content_bytes.len() as i64,
            }),
            removed: false,
        };
        AnnotationCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            book_key,
            highlight_id,
            highlight_key,
            other_highlight_id,
            other_highlight_key,
            progress_key,
            book_head,
            root,
            head_a,
            head_b,
            other_op,
            progress_id,
            live_a,
            live_b,
            other_value,
            expected,
            initial_metadata,
            document: doc,
        }
    }

    fn annotation_case() -> AnnotationCase {
        annotation_case_on(open_db())
    }

    #[test]
    fn annotation_resolution_commits_exact_parents_and_preserves_unrelated_facts() {
        let mut case = annotation_case();
        let before = snapshot(&case.connection);
        let before_ops = case.document["journal"]["operations"]
            .as_array()
            .unwrap()
            .clone();
        let request = case.request();
        let result =
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );

        let (revision, updated) = stored_document(&case.connection);
        assert_eq!(revision, REVISION + 1);
        let operations = updated["journal"]["operations"].as_array().unwrap();
        assert_eq!(operations.len(), before_ops.len() + 1);
        assert_eq!(&operations[..before_ops.len()], before_ops.as_slice());
        let new_operation = operations.last().unwrap();
        assert_eq!(new_operation["id"], json!(uuid(20)));
        assert_eq!(new_operation["kind"], json!("highlight"));
        assert_eq!(new_operation["bookId"], json!(case.id));
        assert_eq!(new_operation["highlightId"], json!(case.highlight_id));
        assert_eq!(new_operation["parents"], json!([case.head_a, case.head_b]));
        assert_eq!(new_operation["value"], case.live_b);

        let observed = updated["observed"].as_object().unwrap();
        assert_eq!(observed.get(&case.highlight_key), Some(&json!(uuid(20))));
        assert_eq!(observed.get(&case.book_key), Some(&json!(case.book_head)));
        assert_eq!(
            observed.get(&case.other_highlight_key),
            Some(&json!(case.other_op))
        );
        assert_eq!(
            observed.get(&case.progress_key),
            Some(&json!(case.progress_id))
        );
        assert_eq!(observed.len(), 4);

        let expected_state = reading_state(
            &case.id,
            Some(CFI),
            WPM,
            vec![case.live_b.clone(), case.other_value.clone()],
        );
        assert_eq!(stored_state(&case.connection, &case.id), expected_state);
        let after = snapshot(&case.connection);
        assert_eq!(after.books, before.books);
        assert_eq!(after.content, before.content);
        assert!(after.outbox.is_empty());
        assert_eq!(after.revision, REVISION + 1);
        assert_ne!(after.document, before.document);
        assert!(operations
            .iter()
            .any(|operation| operation["id"] == json!(case.progress_id)));
    }

    #[test]
    fn annotation_resolution_explicit_deletion_removes_only_that_highlight() {
        let mut case = annotation_case();
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.resolution.value = Value::Null;
        let result =
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let (revision, updated) = stored_document(&case.connection);
        assert_eq!(revision, REVISION + 1);
        let operations = updated["journal"]["operations"].as_array().unwrap();
        let new_operation = operations.last().unwrap();
        assert_eq!(new_operation["id"], json!(uuid(20)));
        assert_eq!(new_operation["value"], Value::Null);
        assert_eq!(new_operation["parents"], json!([case.head_a, case.head_b]));
        let observed = updated["observed"].as_object().unwrap();
        assert_eq!(observed.get(&case.highlight_key), Some(&json!(uuid(20))));
        let expected_state =
            reading_state(&case.id, Some(CFI), WPM, vec![case.other_value.clone()]);
        assert_eq!(stored_state(&case.connection, &case.id), expected_state);
        let after = snapshot(&case.connection);
        assert_eq!(after.books, before.books);
        assert_eq!(after.content, before.content);
        assert!(after.outbox.is_empty());
    }

    #[test]
    fn annotation_resolution_refuses_edited_or_synthesized_values_without_changes() {
        let mut case = annotation_case();
        let before = snapshot(&case.connection);
        let mut edited = Vec::new();
        let mut value = case.live_a.clone();
        value["text"] = json!("Edited quoted text.");
        edited.push(value);
        let mut value = case.live_a.clone();
        value["cfi"] = json!("epubcfi(/6/6!/4/2/1:0)");
        edited.push(value);
        let mut value = case.live_a.clone();
        value["offset"] = json!(5);
        edited.push(value);
        let mut value = case.live_a.clone();
        value["createdAt"] = json!("2026-12-14T00:00:00Z");
        edited.push(value);
        let mut value = case.live_a.clone();
        value["note"] = json!("Edited note.");
        edited.push(value);
        let mut value = case.live_a.clone();
        value["id"] = json!(case.other_highlight_id);
        edited.push(value);
        edited.push(annotation_highlight(
            &case.highlight_id,
            "Synthesized note",
            "Synthesized quote",
            "2026-12-15T00:00:00Z",
        ));

        for (index, value) in edited.into_iter().enumerate() {
            let mut request = case.request();
            request.resolution.operation_id = uuid(300 + index as u64);
            request.resolution.value = value;
            let result = resolve_sync_annotation(
                &mut case.connection,
                &case.registry,
                &case.window,
                request,
            )
            .unwrap();
            assert_eq!(
                result,
                Outcome::Refused {
                    reason: RefusedReason::InvalidSelection
                }
            );
            assert_eq!(snapshot(&case.connection), before);
        }
    }

    #[test]
    fn annotation_resolution_refuses_stale_reviews_changed_heads_and_wrong_targets() {
        let mut case = annotation_case();
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.revision = REVISION - 1;
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        let mut case = annotation_case();
        let before = snapshot(&case.connection);
        for book_heads in [vec![], vec![case.head_b.clone()]] {
            let mut request = case.request();
            request.book_heads = book_heads;
            assert_eq!(
                resolve_sync_annotation(
                    &mut case.connection,
                    &case.registry,
                    &case.window,
                    request
                )
                .unwrap(),
                Outcome::Refused {
                    reason: RefusedReason::StaleReview
                }
            );
            assert_eq!(snapshot(&case.connection), before);
        }

        for reviewed_heads in [
            vec![case.head_a.clone()],
            vec![case.head_a.clone(), uuid(77)],
            vec![case.head_b.clone(), case.head_a.clone(), uuid(78)],
        ] {
            let mut request = case.request();
            request.reviewed_heads = reviewed_heads;
            assert_eq!(
                resolve_sync_annotation(
                    &mut case.connection,
                    &case.registry,
                    &case.window,
                    request
                )
                .unwrap(),
                Outcome::Refused {
                    reason: RefusedReason::StaleReview
                }
            );
            assert_eq!(snapshot(&case.connection), before);
        }

        let mut duplicate_book_heads = case.request();
        duplicate_book_heads.book_heads = vec![case.book_head.clone(), case.book_head.clone()];
        let error = resolve_sync_annotation(
            &mut case.connection,
            &case.registry,
            &case.window,
            duplicate_book_heads,
        )
        .expect_err("duplicate book heads are malformed");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

        let mut duplicate_reviewed_heads = case.request();
        duplicate_reviewed_heads.reviewed_heads = vec![case.head_a.clone(), case.head_a.clone()];
        let error = resolve_sync_annotation(
            &mut case.connection,
            &case.registry,
            &case.window,
            duplicate_reviewed_heads,
        )
        .expect_err("duplicate reviewed heads are malformed");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

        let mut wrong_highlight = case.request();
        wrong_highlight.highlight_id = case.other_highlight_id.clone();
        assert_eq!(
            resolve_sync_annotation(
                &mut case.connection,
                &case.registry,
                &case.window,
                wrong_highlight
            )
            .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        let mut reused_operation = case.request();
        reused_operation.resolution.operation_id = case.head_a.clone();
        assert_eq!(
            resolve_sync_annotation(
                &mut case.connection,
                &case.registry,
                &case.window,
                reused_operation
            )
            .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // A sole highlight head is not a reviewable conflict.
        let mut case = annotation_case();
        let mut doc = case.document.clone();
        doc["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .retain(|operation| operation["id"].as_str() != Some(case.head_b.as_str()));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.reviewed_heads = vec![case.head_a.clone()];
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // A newly arrived extra head invalidates the reviewed head set.
        let mut case = annotation_case();
        let mut doc = case.document.clone();
        doc["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(highlight_op(
                &uuid(79),
                &case.id,
                &case.highlight_id,
                &[case.root.clone()],
                Some(annotation_highlight(
                    &case.highlight_id,
                    "Extra note",
                    "Extra quote",
                    "2026-12-14T00:00:00Z",
                )),
            ));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn annotation_resolution_reports_removed_conflicted_pending_and_divergence_outcomes() {
        // Pending capture/outbox.
        let mut case = annotation_case();
        case.connection
            .execute(
                "INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
                 VALUES ('state',?1,'{}','now')",
                [&case.id],
            )
            .unwrap();
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::PendingCapture
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Changed expected state.
        let mut case = annotation_case();
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.expected.state = Some(reading_state(
            &case.id,
            Some(CFI),
            WPM,
            vec![case.live_b.clone(), case.other_value.clone()],
        ));
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Actual local state changed after review.
        let mut case = annotation_case();
        let changed_state = reading_state(
            &case.id,
            Some(CFI),
            WPM,
            vec![case.live_b.clone(), case.other_value.clone()],
        );
        case.connection
            .execute(
                "UPDATE reading_states SET payload=?1 WHERE book_id=?2",
                params![encode(&changed_state).unwrap(), &case.id],
            )
            .unwrap();
        clear_outbox(&case.connection);
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Removed local publication.
        let mut case = annotation_case();
        case.connection
            .execute("UPDATE books SET removed=1 WHERE id=?1", [&case.id])
            .unwrap();
        let mut request = case.request();
        request.expected.removed = true;
        let before = snapshot(&case.connection);
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::Removed
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Journal book tombstone head.
        let mut case = annotation_case();
        let mut doc = case.document.clone();
        for operation in doc["journal"]["operations"].as_array_mut().unwrap() {
            if operation["id"].as_str() == Some(case.book_head.as_str()) {
                operation["value"] = Value::Null;
            }
        }
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::Removed
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Conflicted book heads.
        let mut case = annotation_case();
        let competing_book_head = uuid(80);
        let mut doc = case.document.clone();
        doc["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(book_op(
                &competing_book_head,
                &case.id,
                &[],
                Some(book_value(&case.initial_metadata)),
            ));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.book_heads = vec![case.book_head.clone(), competing_book_head];
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::BookConflict
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Partial book review of a conflicted book is stale before conflict.
        let mut case = annotation_case();
        let mut doc = case.document.clone();
        doc["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(book_op(
                &uuid(81),
                &case.id,
                &[],
                Some(book_value(&case.initial_metadata)),
            ));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn annotation_resolution_enforces_parent_operation_byte_and_revision_limits() {
        let mut case = annotation_case();
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.reviewed_heads = (0..129u64).map(|index| uuid(1_000 + index)).collect();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        let mut request = case.request();
        request.book_heads = (0..129u64).map(|index| uuid(2_000 + index)).collect();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // 128 reviewed parents are accepted.
        let mut case = annotation_case();
        let mut doc = case.document.clone();
        let mut reviewed_heads = vec![case.head_a.clone(), case.head_b.clone()];
        for index in 0..126u64 {
            let operation_id = uuid(3_000 + index);
            doc["journal"]["operations"]
                .as_array_mut()
                .unwrap()
                .push(highlight_op(
                    &operation_id,
                    &case.id,
                    &case.highlight_id,
                    &[case.root.clone()],
                    Some(annotation_highlight(
                        &case.highlight_id,
                        &format!("Note {index}"),
                        &format!("Quote {index}"),
                        "2026-12-14T00:00:00Z",
                    )),
                ));
            reviewed_heads.push(operation_id);
        }
        set_document(&case.connection, REVISION, &doc);
        let mut request = case.request();
        request.reviewed_heads = reviewed_heads.clone();
        request.resolution.value = Value::Null;
        let result =
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let (_, updated) = stored_document(&case.connection);
        let new_operation = updated["journal"]["operations"]
            .as_array()
            .unwrap()
            .last()
            .unwrap();
        assert_eq!(new_operation["parents"], json!(reviewed_heads));

        // 129 stored heads exceed the graph limit.
        let mut case = annotation_case();
        let mut doc = case.document.clone();
        for index in 0..127u64 {
            doc["journal"]["operations"]
                .as_array_mut()
                .unwrap()
                .push(highlight_op(
                    &uuid(4_000 + index),
                    &case.id,
                    &case.highlight_id,
                    &[case.root.clone()],
                    Some(annotation_highlight(
                        &case.highlight_id,
                        &format!("Extra {index}"),
                        &format!("Extra quote {index}"),
                        "2026-12-14T00:00:00Z",
                    )),
                ));
        }
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Appending over 20,000 operations is refused.
        let mut case = annotation_case();
        let mut doc = case.document.clone();
        let operations = doc["journal"]["operations"].as_array_mut().unwrap();
        let extra = MAX_JOURNAL_OPERATIONS - operations.len();
        for index in 0..extra {
            let other_book = format!("{:064x}", 0x1000_0000_0000_0000u64 + index as u64);
            operations.push(book_op(
                &uuid(5_000 + index as u64),
                &other_book,
                &[],
                Some(json!({"title":"T","author":"A","filename":"a.epub"})),
            ));
        }
        assert_eq!(
            doc["journal"]["operations"].as_array().unwrap().len(),
            MAX_JOURNAL_OPERATIONS
        );
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Appending over 8 MiB is refused.
        let mut case = annotation_case();
        let mut doc = case.document.clone();
        let base_len = serde_json::to_string(&doc).unwrap().len();
        let padding_len = MAX_JOURNAL_BYTES - base_len - 64;
        doc.as_object_mut()
            .unwrap()
            .insert("padding".to_owned(), Value::String("x".repeat(padding_len)));
        let raw = serde_json::to_string(&doc).unwrap();
        assert!(raw.len() <= MAX_JOURNAL_BYTES);
        assert!(raw.len() > MAX_JOURNAL_BYTES - 256);
        case.connection
            .execute(
                "UPDATE sync_document SET document=?1 WHERE singleton=1",
                [&raw],
            )
            .unwrap();
        clear_outbox(&case.connection);
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Revision overflow fails closed.
        let mut case = annotation_case();
        case.connection
            .execute(
                "UPDATE sync_document SET revision=?1 WHERE singleton=1",
                [MAX_SAFE_REVISION],
            )
            .unwrap();
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.revision = MAX_SAFE_REVISION;
        assert_eq!(
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::JournalLimit
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn annotation_resolution_validates_structure_and_leases_before_mutation() {
        let mut case = annotation_case();
        let before = snapshot(&case.connection);
        let untrusted = WindowId::from_parts("publication", Some("tauri://localhost/index.html"));
        let request = case.request();
        let error =
            resolve_sync_annotation(&mut case.connection, &case.registry, &untrusted, request)
                .expect_err("untrusted caller must be rejected");
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);
        assert_eq!(snapshot(&case.connection), before);

        let mut request = case.request();
        request.lease_id = uuid(77);
        let error =
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .expect_err("forged lease must be rejected");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

        let malformed_requests: Vec<AnnotationRequest> = {
            let mut cases = Vec::new();
            let mut request = case.request();
            request.book_id = "A".repeat(64);
            cases.push(request);
            let mut request = case.request();
            request.revision = -1;
            cases.push(request);
            let mut request = case.request();
            request.highlight_id = "not-a-uuid".to_owned();
            cases.push(request);
            let mut request = case.request();
            request.resolution.operation_id = "not-a-uuid".to_owned();
            cases.push(request);
            let mut request = case.request();
            request.resolution.value = json!("edited");
            cases.push(request);
            let mut request = case.request();
            request.resolution.value = json!({"id": case.highlight_id});
            cases.push(request);
            let mut request = case.request();
            request.reviewed_heads = vec![case.head_a.clone(), case.head_a.clone()];
            cases.push(request);
            let mut request = case.request();
            request.expected.metadata = Some(metadata(&book_id(b"other"), "Other", "b.epub"));
            cases.push(request);
            cases
        };
        for request in malformed_requests {
            let error = resolve_sync_annotation(
                &mut case.connection,
                &case.registry,
                &case.window,
                request,
            )
            .expect_err("malformed request must be rejected");
            assert_eq!(error.code, SyncErrorCode::InvalidRequest);
            assert_eq!(snapshot(&case.connection), before);
        }

        // A reader token cannot admit a mutation.
        let mut case = annotation_case();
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
        let mut request = case.request();
        request.lease_id = reader_lease;
        let before = snapshot(&case.connection);
        let error =
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .expect_err("reader token cannot admit mutation");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn annotation_resolution_reports_sqlite_contention_without_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = annotation_case_on(open_db_at(&path));
        case.connection
            .busy_timeout(std::time::Duration::ZERO)
            .unwrap();
        let before = snapshot(&case.connection);
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let request = case.request();
        let result =
            resolve_sync_annotation(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        blocker.execute_batch("ROLLBACK").unwrap();
        assert_eq!(
            result,
            Outcome::Deferred {
                reason: DeferredReason::Contention
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn annotation_resolution_state_failure_rolls_back_and_never_retries() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = annotation_case_on(open_db_at(&path));
        let request = case.request();
        let before = snapshot(&case.connection);
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_state_write
                 BEFORE UPDATE ON reading_states
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error = resolve_sync_annotation(
            &mut case.connection,
            &case.registry,
            &case.window,
            request.clone(),
        )
        .expect_err("injected state failure must not report applied");
        assert_eq!(error.code, SyncErrorCode::StorageError);
        assert_eq!(snapshot(&case.connection), before);
        drop(case.connection);
        let reopened = Connection::open(&path).unwrap();
        assert_eq!(snapshot(&reopened), before);
        reopened
            .execute_batch("DROP TRIGGER reject_state_write")
            .unwrap();
        drop(reopened);
        let mut reopened = Connection::open(&path).unwrap();
        let result =
            resolve_sync_annotation(&mut reopened, &case.registry, &case.window, request).unwrap();
        assert_eq!(
            result,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
    }

    #[test]
    fn annotation_resolution_document_failure_rolls_back_and_never_retries() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = annotation_case_on(open_db_at(&path));
        let request = case.request();
        let before = snapshot(&case.connection);
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_sync_document
                 BEFORE UPDATE ON sync_document
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error = resolve_sync_annotation(
            &mut case.connection,
            &case.registry,
            &case.window,
            request.clone(),
        )
        .expect_err("injected document failure must not report applied");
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
        let result =
            resolve_sync_annotation(&mut reopened, &case.registry, &case.window, request).unwrap();
        assert_eq!(
            result,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
    }

    #[test]
    fn annotation_request_contract_deserializes_camel_case_and_requires_resolution_value() {
        let id = book_id(b"annotation serde");
        let meta = metadata(&id, "Title", "a.epub");
        let state = reading_state(&id, Some(CFI), WPM, Vec::new());
        let highlight_id = uuid(100);
        let value = annotation_highlight(&highlight_id, "Note", "Quote", "2026-12-13T10:00:00Z");
        let request: AnnotationRequest = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": {
                "metadata": meta,
                "state": state,
                "content": { "kind": "present", "generation": 1, "byteLength": 3 },
                "removed": false
            },
            "leaseId": uuid(1),
            "bookHeads": [uuid(2)],
            "highlightId": highlight_id,
            "reviewedHeads": [uuid(3), uuid(4)],
            "resolution": { "operationId": uuid(5), "value": value }
        }))
        .unwrap();
        assert_eq!(request.book_heads, vec![uuid(2)]);
        assert_eq!(request.reviewed_heads, vec![uuid(3), uuid(4)]);
        assert_eq!(request.resolution.operation_id, uuid(5));
        assert_eq!(request.resolution.value, value);

        let deletion: AnnotationRequest = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": {
                "metadata": meta,
                "state": state,
                "content": { "kind": "present", "generation": 1, "byteLength": 3 },
                "removed": false
            },
            "leaseId": uuid(1),
            "bookHeads": [uuid(2)],
            "highlightId": highlight_id,
            "reviewedHeads": [uuid(3), uuid(4)],
            "resolution": { "operationId": uuid(5), "value": null }
        }))
        .unwrap();
        assert_eq!(deletion.resolution.value, Value::Null);

        let missing_value: Result<AnnotationRequest, _> = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": {
                "metadata": meta,
                "state": state,
                "content": { "kind": "present", "generation": 1, "byteLength": 3 },
                "removed": false
            },
            "leaseId": uuid(1),
            "bookHeads": [uuid(2)],
            "highlightId": highlight_id,
            "reviewedHeads": [uuid(3), uuid(4)],
            "resolution": { "operationId": uuid(5) }
        }));
        assert!(missing_value.is_err());
    }

    use crate::epub_preflight::test_support::{epub_entries, minimal_epub, zip};

    /// Bytes that match their own fingerprint but are not a readable publication.
    fn hostile_bodies() -> [Vec<u8>; 3] {
        let mut encrypted = epub_entries();
        encrypted[1].flags = 1;
        [
            b"downloadable publication bytes".to_vec(),
            zip(&encrypted, b""),
            zip(&epub_entries()[..1], b""),
        ]
    }

    #[test]
    fn content_install_refuses_fingerprint_matching_non_epub_bytes_without_writes() {
        for bytes in hostile_bodies() {
            for redownload in [false, true] {
                // Every guard matches, so only the preflight can stop the write.
                let (mut case, install): (_, fn(_, _, _, _) -> _) = if redownload {
                    (
                        evicted_redownload_case_with(open_db(), bytes.clone()),
                        redownload_sync_content,
                    )
                } else {
                    (
                        initial_install_case_with(open_db(), bytes.clone()),
                        install_sync_content,
                    )
                };
                let request = case.request(None);
                let before = snapshot(&case.connection);
                assert_eq!(
                    install(&mut case.connection, &case.registry, &case.window, request).unwrap(),
                    Outcome::Refused {
                        reason: RefusedReason::UnsupportedContent
                    }
                );
                assert_eq!(snapshot(&case.connection), before);
            }
        }
    }

    fn encode_body(bytes: &[u8]) -> String {
        use base64::{engine::general_purpose::STANDARD, Engine};
        STANDARD.encode(bytes)
    }

    struct InstallCase {
        connection: Connection,
        registry: BookLeaseRegistry,
        window: WindowId,
        lease_id: String,
        id: String,
        bytes: Vec<u8>,
        metadata: BookMetadata,
        head_id: String,
        book_key: String,
        document: Value,
        expected: Expected,
    }

    impl InstallCase {
        fn request(&self, encoded: Option<String>) -> InstallRequest {
            InstallRequest {
                book_id: self.id.clone(),
                revision: REVISION,
                expected: self.expected.clone(),
                lease_id: self.lease_id.clone(),
                book_head_id: self.head_id.clone(),
                encoded: encoded.unwrap_or_else(|| encode_body(&self.bytes)),
            }
        }
    }

    fn initial_install_case_on(connection: Connection) -> InstallCase {
        initial_install_case_with(connection, minimal_epub("downloadable publication"))
    }

    fn initial_install_case_with(connection: Connection, bytes: Vec<u8>) -> InstallCase {
        let id = book_id(&bytes);
        let meta = metadata(&id, "Downloaded", "downloaded.epub");
        let head_id = uuid(1);
        let book_key = format!("{id}/book");
        let device = uuid(90);
        let progress_id = uuid(2);
        let progress_key = format!("{id}/progress/{device}");
        let doc = document(
            vec![
                book_op(&head_id, &id, &[], Some(book_value(&meta))),
                progress_op(&progress_id, &id, &device, &[], CFI, WPM),
            ],
            observed_map(&[(&progress_key, &progress_id)]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        InstallCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            bytes,
            metadata: meta,
            head_id,
            book_key,
            document: doc,
            expected: Expected {
                metadata: None,
                state: None,
                content: None,
                removed: false,
            },
        }
    }

    fn evicted_redownload_case_on(connection: Connection) -> InstallCase {
        evicted_redownload_case_with(connection, minimal_epub("redownload publication"))
    }

    fn evicted_redownload_case_with(connection: Connection, bytes: Vec<u8>) -> InstallCase {
        let id = book_id(&bytes);
        let meta = metadata(&id, "Evicted Book", "evicted.epub");
        let head_id = uuid(1);
        let h1 = uuid(100);
        let h2 = uuid(101);
        let h1_op = uuid(3);
        let h2_op = uuid(4);
        let device = uuid(90);
        let other_device = uuid(91);
        let progress_id = uuid(5);
        let other_progress_id = uuid(6);
        let book_key = format!("{id}/book");
        let h1_key = format!("{id}/highlight/{h1}");
        let h2_key = format!("{id}/highlight/{h2}");
        let progress_key = format!("{id}/progress/{device}");
        let other_progress_key = format!("{id}/progress/{other_device}");
        let state = reading_state(
            &id,
            Some(CFI),
            WPM,
            vec![highlight(&h1, "Note one"), highlight(&h2, "Note two")],
        );
        insert_book(&connection, &meta, false);
        insert_content_present(&connection, &id, &bytes);
        insert_state(&connection, &state);
        clear_outbox(&connection);
        let doc = document(
            vec![
                book_op(&head_id, &id, &[], Some(book_value(&meta))),
                highlight_op(&h1_op, &id, &h1, &[], Some(highlight(&h1, "Note one"))),
                highlight_op(&h2_op, &id, &h2, &[], Some(highlight(&h2, "Note two"))),
                progress_op(&progress_id, &id, &device, &[], CFI, WPM),
                progress_op(
                    &other_progress_id,
                    &id,
                    &other_device,
                    &[],
                    "epubcfi(/6/8)",
                    300,
                ),
            ],
            observed_map(&[
                (&book_key, &head_id),
                (&h1_key, &h1_op),
                (&h2_key, &h2_op),
                (&progress_key, &progress_id),
                (&other_progress_key, &other_progress_id),
            ]),
        );
        set_document(&connection, REVISION, &doc);
        let evicted = content_store::evict_content(&connection, &id, 1).expect("evict content");
        assert_eq!(
            evicted,
            content_store::ContentAvailability::Absent { generation: 2 }
        );
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        InstallCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            bytes,
            metadata: meta.clone(),
            head_id,
            book_key,
            document: doc,
            expected: Expected {
                metadata: Some(meta),
                state: Some(state),
                content: Some(Availability::Absent { generation: 2 }),
                removed: false,
            },
        }
    }

    /// Rewrites the stored journal as v2, the newest version of the book in a series.
    fn store_with_series(connection: &Connection, document: &Value, series: &str) {
        let mut document = document.clone();
        document["journal"]["version"] = 2.into();
        let operations = document["journal"]["operations"].as_array_mut().unwrap();
        for operation in operations {
            if operation["kind"] == "progress" {
                operation["value"]["fraction"] = Value::Null;
            }
            if operation["kind"] == "book" && operation["value"].is_object() {
                let meta = BookMetadata {
                    id: operation["bookId"].as_str().unwrap().to_owned(),
                    title: operation["value"]["title"].as_str().unwrap().to_owned(),
                    author: operation["value"]["author"].as_str().unwrap().to_owned(),
                    filename: operation["value"]["filename"].as_str().unwrap().to_owned(),
                };
                operation["value"] = v2_book_value(&meta);
                operation["value"]["series"] = series.into();
            }
        }
        set_document(connection, REVISION, &document);
    }

    fn stored_series(connection: &Connection, id: &str) -> (Option<String>, Option<String>) {
        connection
            .query_row(
                "SELECT series, metadata_checked FROM books WHERE id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
    }

    #[test]
    fn a_projected_version_brings_the_series_edited_on_another_device() {
        let mut case = live_case();
        store_with_series(&case.connection, &case.document, "Saga");
        let request = case.request();
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert!(matches!(result.outcome, Outcome::Applied { .. }));
        assert_eq!(
            stored_series(&case.connection, &case.id),
            (Some("Saga".into()), Some("parsed".into()))
        );
    }

    #[test]
    fn a_downloaded_book_starts_with_the_series_of_the_journal() {
        let mut case = initial_install_case_on(open_db());
        store_with_series(&case.connection, &case.document, "Saga");
        let request = case.request(None);
        let result =
            install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert!(matches!(result, Outcome::Applied { .. }));
        assert_eq!(
            stored_series(&case.connection, &case.id),
            (Some("Saga".into()), Some("parsed".into()))
        );
    }

    #[test]
    fn install_content_creates_metadata_and_observes_only_selected_book() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = initial_install_case_on(open_db_at(&path));
        let original_operations = case.document["journal"]["operations"].clone();
        let progress_key = case.document["observed"]
            .as_object()
            .unwrap()
            .keys()
            .next()
            .unwrap()
            .clone();
        let progress_id = case.document["observed"][&progress_key].clone();
        let request = case.request(None);
        let result =
            install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );

        let record = content_store::read_book_record(&case.connection, &case.id)
            .unwrap()
            .unwrap();
        assert_eq!(record.metadata, case.metadata);
        assert!(!record.removed);
        let content = content_store::read_content_state(&case.connection, &case.id)
            .unwrap()
            .unwrap();
        assert_eq!(
            content.availability,
            content_store::ContentAvailability::Present {
                generation: 0,
                byte_length: case.bytes.len() as i64
            }
        );
        assert_eq!(content.origin, ContentOrigin::Download);
        let stored_bytes: Vec<u8> = case
            .connection
            .query_row(
                "SELECT data FROM publication_content WHERE book_id=?1",
                [&case.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_bytes, case.bytes);

        let (revision, stored) = stored_document(&case.connection);
        assert_eq!(revision, REVISION + 1);
        assert_eq!(stored["journal"]["operations"], original_operations);
        assert_eq!(stored["observed"][&case.book_key], json!(case.head_id));
        assert_eq!(stored["observed"][&progress_key], progress_id);
        assert_eq!(stored["observed"].as_object().unwrap().len(), 2);
        let state_count: i64 = case
            .connection
            .query_row("SELECT count(*) FROM reading_states", [], |row| row.get(0))
            .unwrap();
        assert_eq!(state_count, 0);
        let outbox_count: i64 = case
            .connection
            .query_row("SELECT count(*) FROM sync_outbox", [], |row| row.get(0))
            .unwrap();
        assert_eq!(outbox_count, 0);

        let id = case.id.clone();
        let bytes = case.bytes.clone();
        drop(case.connection);
        let library = crate::library_store::LibraryStore::open(&path).unwrap();
        assert_eq!(library.read_publication_v2(&id).unwrap(), bytes);
    }

    #[test]
    fn initial_install_accepts_verified_native_absence_without_observation() {
        let mut connection = open_db();
        let bytes = minimal_epub("explicit absent identity");
        let id = book_id(&bytes);
        let meta = metadata(&id, "Absent Row", "absent.epub");
        let head_id = uuid(1);
        let key = format!("{id}/book");
        connection
            .execute(
                "INSERT INTO publication_content
                 (book_id,generation,status,origin,byte_length,data)
                 VALUES (?1,2,'absent','download',NULL,NULL)",
                [&id],
            )
            .unwrap();
        let doc = document(
            vec![book_op(&head_id, &id, &[], Some(book_value(&meta)))],
            observed_map(&[]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let request = InstallRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: None,
                state: None,
                content: Some(Availability::Absent { generation: 2 }),
                removed: false,
            },
            lease_id,
            book_head_id: head_id.clone(),
            encoded: encode_body(&bytes),
        };
        let result = install_sync_content(&mut connection, &registry, &window, request).unwrap();
        assert_eq!(
            result,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let content = content_store::read_content_state(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(
            content.availability,
            content_store::ContentAvailability::Present {
                generation: 3,
                byte_length: bytes.len() as i64
            }
        );
        assert_eq!(content.origin, ContentOrigin::Download);
        let (_, stored) = stored_document(&connection);
        assert_eq!(stored["observed"][&key], json!(head_id));
    }

    #[test]
    fn initial_install_accepts_restored_journal_only_observed_live_head() {
        let bytes = minimal_epub("restored journal only");
        let id = book_id(&bytes);
        let meta = metadata(&id, "Restored", "restored.epub");
        let ancestor_id = uuid(1);
        let tombstone_id = uuid(9);
        let restored_head = uuid(10);
        let key = format!("{id}/book");
        let build_doc = |observed_id: &str| {
            document(
                vec![
                    book_op(&ancestor_id, &id, &[], Some(book_value(&meta))),
                    book_op(&tombstone_id, &id, &[ancestor_id.clone()], None),
                    book_op(
                        &restored_head,
                        &id,
                        &[tombstone_id.clone()],
                        Some(book_value(&meta)),
                    ),
                ],
                observed_map(&[(&key, observed_id)]),
            )
        };
        let request = |lease_id: String| InstallRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: None,
                state: None,
                content: None,
                removed: false,
            },
            lease_id,
            book_head_id: restored_head.clone(),
            encoded: encode_body(&bytes),
        };

        // A restored journal-only identity observes its sole current live head.
        let mut connection = open_db();
        let doc = build_doc(&restored_head);
        set_document(&connection, REVISION, &doc);
        let books: i64 = connection
            .query_row("SELECT count(*) FROM books", [], |row| row.get(0))
            .unwrap();
        let content: i64 = connection
            .query_row("SELECT count(*) FROM publication_content", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!((books, content), (0, 0));
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let result =
            install_sync_content(&mut connection, &registry, &window, request(lease_id)).unwrap();
        assert_eq!(
            result,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let record = content_store::read_book_record(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(record.metadata, meta);
        assert!(!record.removed);
        let content = content_store::read_content_state(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(
            content.availability,
            content_store::ContentAvailability::Present {
                generation: 0,
                byte_length: bytes.len() as i64
            }
        );
        assert_eq!(content.origin, ContentOrigin::Download);
        let (revision, stored) = stored_document(&connection);
        assert_eq!(revision, REVISION + 1);
        assert_eq!(stored["observed"][&key], json!(restored_head));
        let states: i64 = connection
            .query_row("SELECT count(*) FROM reading_states", [], |row| row.get(0))
            .unwrap();
        let outbox: i64 = connection
            .query_row("SELECT count(*) FROM sync_outbox", [], |row| row.get(0))
            .unwrap();
        assert_eq!((states, outbox), (0, 0));

        // A stale or unknown observed identifier stays refused without writes.
        for observed in [tombstone_id.clone(), uuid(777)] {
            let mut connection = open_db();
            let doc = build_doc(&observed);
            set_document(&connection, REVISION, &doc);
            let registry = BookLeaseRegistry::new();
            let window = main_window();
            let lease_id = acquire_mutation(&registry, &window, &id);
            let before = snapshot(&connection);
            let result =
                install_sync_content(&mut connection, &registry, &window, request(lease_id))
                    .unwrap();
            assert_eq!(
                result,
                Outcome::Refused {
                    reason: RefusedReason::InvalidSelection
                }
            );
            assert_eq!(snapshot(&connection), before);
        }
    }

    #[test]
    fn install_content_refuses_invalid_bodies_hashes_and_structure_without_writes() {
        let mut case = initial_install_case_on(open_db());
        let before = snapshot(&case.connection);

        let wrong_hash = case.request(Some(encode_body(b"different publication bytes")));
        assert_eq!(
            install_sync_content(
                &mut case.connection,
                &case.registry,
                &case.window,
                wrong_hash
            )
            .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::UnsupportedContent
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        for encoded in ["".to_owned(), "not base64!".to_owned(), "AAAA=".to_owned()] {
            let request = case.request(Some(encoded));
            let error =
                install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                    .expect_err("malformed or zero body is invalid-request");
            assert_eq!(error.code, SyncErrorCode::InvalidRequest);
            assert_eq!(snapshot(&case.connection), before);
        }
        let oversized = "A".repeat(MAX_BOOK_BYTES.div_ceil(3) * 4 + 4);
        let request = case.request(Some(oversized));
        let error =
            install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .expect_err("over-limit body is invalid-request");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

        let valid = case.request(None);
        let malformed_requests = {
            let mut cases = Vec::new();
            let mut request = valid.clone();
            request.book_id = "A".repeat(64);
            cases.push(request);
            let mut request = valid.clone();
            request.lease_id = "not-a-uuid".to_owned();
            cases.push(request);
            let mut request = valid.clone();
            request.book_head_id = "not-a-uuid".to_owned();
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
            request.expected.content = Some(Availability::Absent { generation: -1 });
            cases.push(request);
            let mut request = valid.clone();
            request.expected.content = Some(Availability::Absent {
                generation: MAX_SAFE_REVISION + 1,
            });
            cases.push(request);
            let mut request = valid.clone();
            request.expected.content = Some(Availability::Present {
                generation: 1,
                byte_length: 0,
            });
            cases.push(request);
            let mut request = valid.clone();
            request.expected.content = Some(Availability::Present {
                generation: 1,
                byte_length: MAX_BOOK_BYTES as i64 + 1,
            });
            cases.push(request);
            cases
        };
        for request in malformed_requests {
            let error =
                install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                    .expect_err("malformed request is invalid-request");
            assert_eq!(error.code, SyncErrorCode::InvalidRequest);
            assert_eq!(snapshot(&case.connection), before);
        }

        let untrusted = WindowId::from_parts("publication", Some("tauri://localhost/index.html"));
        let error = install_sync_content(
            &mut case.connection,
            &case.registry,
            &untrusted,
            valid.clone(),
        )
        .expect_err("untrusted caller must be rejected");
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);
        assert_eq!(snapshot(&case.connection), before);

        let mut forged = valid.clone();
        forged.lease_id = uuid(77);
        let error =
            install_sync_content(&mut case.connection, &case.registry, &case.window, forged)
                .expect_err("forged lease must be rejected");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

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
        let mut reader_request = valid;
        reader_request.lease_id = reader_lease;
        let error = install_sync_content(
            &mut case.connection,
            &case.registry,
            &case.window,
            reader_request,
        )
        .expect_err("reader token cannot admit mutation");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn install_content_refuses_ineligible_guards_without_writes() {
        // Stale revision.
        let mut case = initial_install_case_on(open_db());
        let before = snapshot(&case.connection);
        let mut request = case.request(None);
        request.revision = REVISION - 1;
        assert_eq!(
            install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::StaleRevision
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Pending capture.
        let mut case = initial_install_case_on(open_db());
        case.connection
            .execute(
                "INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
                 VALUES ('book',?1,'{}','now')",
                [&case.id],
            )
            .unwrap();
        let before = snapshot(&case.connection);
        let request = case.request(None);
        assert_eq!(
            install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::PendingCapture
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Expected metadata row mismatch.
        let mut case = initial_install_case_on(open_db());
        let before = snapshot(&case.connection);
        let mut request = case.request(None);
        request.expected.metadata = Some(metadata(&case.id, "Local", "local.epub"));
        assert_eq!(
            install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Wrong selected book head.
        let mut case = initial_install_case_on(open_db());
        let before = snapshot(&case.connection);
        let mut request = case.request(None);
        request.book_head_id = uuid(999);
        assert_eq!(
            install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Removed visibility is checked before already-present.
        let mut connection = open_db();
        let bytes = minimal_epub("removed publication");
        let id = book_id(&bytes);
        let meta = metadata(&id, "Removed", "removed.epub");
        let head = uuid(1);
        insert_book(&connection, &meta, true);
        insert_content_present(&connection, &id, &bytes);
        clear_outbox(&connection);
        let doc = document(
            vec![book_op(&head, &id, &[], Some(book_value(&meta)))],
            observed_map(&[(&format!("{id}/book"), &head)]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let before = snapshot(&connection);
        let request = InstallRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: Some(meta),
                state: None,
                content: Some(Availability::Present {
                    generation: 1,
                    byte_length: bytes.len() as i64,
                }),
                removed: true,
            },
            lease_id,
            book_head_id: head,
            encoded: encode_body(&bytes),
        };
        assert_eq!(
            install_sync_content(&mut connection, &registry, &window, request).unwrap(),
            Outcome::Refused {
                reason: RefusedReason::Removed
            }
        );
        assert_eq!(snapshot(&connection), before);

        // Conflicted heads are checked before already-present.
        let mut connection = open_db();
        let bytes = minimal_epub("conflicted publication");
        let id = book_id(&bytes);
        let meta = metadata(&id, "Conflict", "conflict.epub");
        let head = uuid(1);
        let competing_head = uuid(2);
        insert_book(&connection, &meta, false);
        insert_content_present(&connection, &id, &bytes);
        clear_outbox(&connection);
        let doc = document(
            vec![
                book_op(&head, &id, &[], Some(book_value(&meta))),
                book_op(
                    &competing_head,
                    &id,
                    &[],
                    Some(book_value(&metadata(&id, "Other", "other.epub"))),
                ),
            ],
            observed_map(&[(&format!("{id}/book"), &head)]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let before = snapshot(&connection);
        let request = InstallRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: Expected {
                metadata: Some(meta),
                state: None,
                content: Some(Availability::Present {
                    generation: 1,
                    byte_length: bytes.len() as i64,
                }),
                removed: false,
            },
            lease_id,
            book_head_id: head,
            encoded: encode_body(&bytes),
        };
        assert_eq!(
            install_sync_content(&mut connection, &registry, &window, request).unwrap(),
            Outcome::Refused {
                reason: RefusedReason::BookConflict
            }
        );
        assert_eq!(snapshot(&connection), before);

        // Already-present content refuses both install and redownload.
        let mut connection = open_db();
        let bytes = minimal_epub("present publication");
        let id = book_id(&bytes);
        let meta = metadata(&id, "Present", "present.epub");
        let state = reading_state(&id, Some(CFI), WPM, Vec::new());
        let head = uuid(1);
        insert_book(&connection, &meta, false);
        insert_content_present(&connection, &id, &bytes);
        insert_state(&connection, &state);
        clear_outbox(&connection);
        let doc = document(
            vec![book_op(&head, &id, &[], Some(book_value(&meta)))],
            observed_map(&[(&format!("{id}/book"), &head)]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let expected = Expected {
            metadata: Some(meta),
            state: Some(state),
            content: Some(Availability::Present {
                generation: 1,
                byte_length: bytes.len() as i64,
            }),
            removed: false,
        };
        let request = InstallRequest {
            book_id: id.clone(),
            revision: REVISION,
            expected: expected.clone(),
            lease_id: lease_id.clone(),
            book_head_id: head.clone(),
            encoded: encode_body(&bytes),
        };
        let before = snapshot(&connection);
        assert_eq!(
            install_sync_content(&mut connection, &registry, &window, request).unwrap(),
            Outcome::Refused {
                reason: RefusedReason::AlreadyPresent
            }
        );
        assert_eq!(snapshot(&connection), before);
        let redownload = InstallRequest {
            book_id: id,
            revision: REVISION,
            expected,
            lease_id,
            book_head_id: head,
            encoded: encode_body(&bytes),
        };
        assert_eq!(
            redownload_sync_content(&mut connection, &registry, &window, redownload).unwrap(),
            Outcome::Refused {
                reason: RefusedReason::AlreadyPresent
            }
        );
        assert_eq!(snapshot(&connection), before);
    }

    #[test]
    fn redownload_refuses_missing_history_metadata_and_changed_rows_without_writes() {
        // Initial install refuses a previously observed absence.
        let mut case = evicted_redownload_case_on(open_db());
        let before = snapshot(&case.connection);
        let request = case.request(None);
        assert_eq!(
            install_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Redownload refuses an unknown identity with no metadata/history.
        let mut case = initial_install_case_on(open_db());
        let before = snapshot(&case.connection);
        let request = case.request(None);
        assert_eq!(
            redownload_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Missing or invalid observed book history.
        for observed_value in [None, Some(uuid(777))] {
            let mut case = evicted_redownload_case_on(open_db());
            let mut doc = case.document.clone();
            match observed_value {
                None => {
                    doc["observed"]
                        .as_object_mut()
                        .unwrap()
                        .remove(&case.book_key);
                }
                Some(value) => {
                    doc["observed"][&case.book_key] = json!(value);
                }
            }
            set_document(&case.connection, REVISION, &doc);
            let before = snapshot(&case.connection);
            let request = case.request(None);
            assert_eq!(
                redownload_sync_content(
                    &mut case.connection,
                    &case.registry,
                    &case.window,
                    request
                )
                .unwrap(),
                Outcome::Refused {
                    reason: RefusedReason::InvalidSelection
                }
            );
            assert_eq!(snapshot(&case.connection), before);
        }

        // Local metadata differs from the selected live remote head.
        let mut case = evicted_redownload_case_on(open_db());
        let mut doc = case.document.clone();
        doc["journal"]["operations"][0]["value"]["title"] = json!("Remote Retitled");
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request(None);
        assert_eq!(
            redownload_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        // Stale expected absent generation and expected reading state.
        for (content, state_changed) in [
            (Some(Availability::Absent { generation: 1 }), false),
            (None, false),
            (Some(Availability::Absent { generation: 2 }), true),
        ] {
            let mut case = evicted_redownload_case_on(open_db());
            let before = snapshot(&case.connection);
            let mut request = case.request(None);
            request.expected.content = content;
            if state_changed {
                request.expected.state = Some(reading_state(
                    &case.id,
                    Some("epubcfi(/6/99)"),
                    WPM,
                    Vec::new(),
                ));
            }
            assert_eq!(
                redownload_sync_content(
                    &mut case.connection,
                    &case.registry,
                    &case.window,
                    request
                )
                .unwrap(),
                Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence
                }
            );
            assert_eq!(snapshot(&case.connection), before);
        }

        // Pending capture, removed, conflicted, stale revision and wrong head.
        let mut case = evicted_redownload_case_on(open_db());
        case.connection
            .execute(
                "INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
                 VALUES ('state',?1,'{}','now')",
                [&case.id],
            )
            .unwrap();
        let before = snapshot(&case.connection);
        let request = case.request(None);
        assert_eq!(
            redownload_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::PendingCapture
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        let mut case = evicted_redownload_case_on(open_db());
        let before = snapshot(&case.connection);
        let mut request = case.request(None);
        request.revision = REVISION - 1;
        assert_eq!(
            redownload_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::StaleRevision
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        let mut case = evicted_redownload_case_on(open_db());
        let before = snapshot(&case.connection);
        let mut request = case.request(None);
        request.book_head_id = uuid(999);
        assert_eq!(
            redownload_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        let mut case = evicted_redownload_case_on(open_db());
        case.connection
            .execute("UPDATE books SET removed=1 WHERE id=?1", [&case.id])
            .unwrap();
        let before = snapshot(&case.connection);
        let mut request = case.request(None);
        request.expected.removed = true;
        assert_eq!(
            redownload_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::Removed
            }
        );
        assert_eq!(snapshot(&case.connection), before);

        let mut case = evicted_redownload_case_on(open_db());
        let mut doc = case.document.clone();
        doc["journal"]["operations"]
            .as_array_mut()
            .unwrap()
            .push(book_op(
                &uuid(50),
                &case.id,
                &[],
                Some(book_value(&case.metadata)),
            ));
        set_document(&case.connection, REVISION, &doc);
        let before = snapshot(&case.connection);
        let request = case.request(None);
        assert_eq!(
            redownload_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::BookConflict
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn redownload_install_preserves_history_and_reopens_offline() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = evicted_redownload_case_on(open_db_at(&path));
        let id = case.id.clone();
        let bytes = case.bytes.clone();
        let metadata = case.metadata.clone();
        let state_before = stored_state(&case.connection, &id);
        let request = case.request(None);
        drop(case.connection);

        let mut connection = open_db_at(&path);
        let before = snapshot(&connection);
        let result =
            redownload_sync_content(&mut connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result,
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let after = snapshot(&connection);
        assert_eq!(after.books, before.books);
        assert_eq!(after.states, before.states);
        assert_eq!(after.document, before.document);
        assert_eq!(after.revision, REVISION + 1);
        assert!(after.outbox.is_empty());
        assert_eq!(after.content.len(), 1);
        let (content_id, generation, status, origin, byte_length, data) = &after.content[0];
        assert_eq!(content_id, &id);
        assert_eq!(*generation, 3);
        assert_eq!(status, "present");
        assert_eq!(origin, "download");
        assert_eq!(*byte_length, Some(bytes.len() as i64));
        assert_eq!(data.as_deref(), Some(bytes.as_slice()));
        assert_eq!(stored_state(&connection, &id), state_before);

        let record = content_store::read_book_record(&connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(record.metadata, metadata);
        assert!(!record.removed);
        let (_, stored) = stored_document(&connection);
        assert_eq!(
            stored["journal"]["operations"],
            case.document["journal"]["operations"]
        );
        assert_eq!(stored["observed"], case.document["observed"]);
        let observed = stored["observed"].as_object().unwrap();
        assert_eq!(observed.len(), 5);

        drop(connection);
        let library = crate::library_store::LibraryStore::open(&path).unwrap();
        assert_eq!(library.read_publication_v2(&id).unwrap(), bytes);
        let reopened = Connection::open(&path).unwrap();
        assert_eq!(stored_state(&reopened, &id), state_before);
    }

    #[test]
    fn content_install_contention_competitors_and_aba_never_overwrite_history() {
        // Two initial-install contenders with independent native leases.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut first = initial_install_case_on(open_db_at(&path));
        let id = first.id.clone();
        let mut second_connection = open_db_at(&path);
        let second_registry = BookLeaseRegistry::new();
        let second_window = main_window();
        let second_lease = acquire_mutation(&second_registry, &second_window, &id);
        let request = first.request(None);
        let mut second_request = request.clone();
        second_request.lease_id = second_lease;
        assert_eq!(
            install_sync_content(
                &mut first.connection,
                &first.registry,
                &first.window,
                request
            )
            .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let after_first = snapshot(&first.connection);
        assert_eq!(
            install_sync_content(
                &mut second_connection,
                &second_registry,
                &second_window,
                second_request
            )
            .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::StaleRevision
            }
        );
        assert_eq!(snapshot(&second_connection), after_first);

        // Redownload contender, ABA generation and history preservation.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = evicted_redownload_case_on(open_db_at(&path));
        let id = case.id.clone();
        let mut second_connection = open_db_at(&path);
        let second_registry = BookLeaseRegistry::new();
        let second_window = main_window();
        let second_lease = acquire_mutation(&second_registry, &second_window, &id);
        let request = case.request(None);
        let mut second_request = request.clone();
        second_request.lease_id = second_lease;
        assert_eq!(
            redownload_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let after_first = snapshot(&case.connection);
        assert_eq!(
            redownload_sync_content(
                &mut second_connection,
                &second_registry,
                &second_window,
                second_request.clone()
            )
            .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::StaleRevision
            }
        );
        assert_eq!(snapshot(&second_connection), after_first);

        let mut stale_generation = second_request.clone();
        stale_generation.revision = REVISION + 1;
        assert_eq!(
            redownload_sync_content(
                &mut second_connection,
                &second_registry,
                &second_window,
                stale_generation
            )
            .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&second_connection), after_first);

        // Evict the just-installed generation to create an absent->present->absent cycle.
        let evicted = content_store::evict_content(&second_connection, &id, 3).unwrap();
        assert_eq!(
            evicted,
            content_store::ContentAvailability::Absent { generation: 4 }
        );
        let after_evict = snapshot(&second_connection);
        let mut old_generation = second_request;
        old_generation.revision = REVISION + 1;
        let second_lease_id = old_generation.lease_id.clone();
        assert_eq!(
            redownload_sync_content(
                &mut second_connection,
                &second_registry,
                &second_window,
                old_generation
            )
            .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&second_connection), after_evict);

        let mut fresh_generation = case.request(None);
        fresh_generation.revision = REVISION + 1;
        fresh_generation.lease_id = second_lease_id;
        fresh_generation.expected.content = Some(Availability::Absent { generation: 4 });
        assert_eq!(
            redownload_sync_content(
                &mut second_connection,
                &second_registry,
                &second_window,
                fresh_generation
            )
            .unwrap(),
            Outcome::Applied {
                revision: REVISION + 2
            }
        );
        let content = content_store::read_content_state(&second_connection, &id)
            .unwrap()
            .unwrap();
        assert_eq!(
            content.availability,
            content_store::ContentAvailability::Present {
                generation: 5,
                byte_length: case.bytes.len() as i64
            }
        );
        assert_eq!(content.origin, ContentOrigin::Download);
        let (revision, stored) = stored_document(&second_connection);
        assert_eq!(revision, REVISION + 2);
        assert_eq!(stored["observed"], case.document["observed"]);
    }

    #[test]
    fn content_install_reports_contention_and_rolls_back_injected_failures() {
        // SQLite contention before any guard read.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = evicted_redownload_case_on(open_db_at(&path));
        case.connection
            .busy_timeout(std::time::Duration::ZERO)
            .unwrap();
        let before = snapshot(&case.connection);
        let request = case.request(None);
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(
            redownload_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::Contention
            }
        );
        blocker.execute_batch("ROLLBACK").unwrap();
        assert_eq!(snapshot(&case.connection), before);

        // Initial install rolls back catalog, content, observations, outbox and revision.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = initial_install_case_on(open_db_at(&path));
        let request = case.request(None);
        let before = snapshot(&case.connection);
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_sync_document
                 BEFORE UPDATE ON sync_document
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error = install_sync_content(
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
            install_sync_content(&mut reopened, &case.registry, &case.window, request).unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );

        // Redownload rolls back content update, generation and revision.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = evicted_redownload_case_on(open_db_at(&path));
        let request = case.request(None);
        let before = snapshot(&case.connection);
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_sync_document
                 BEFORE UPDATE ON sync_document
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error = redownload_sync_content(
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
            redownload_sync_content(&mut reopened, &case.registry, &case.window, request).unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
    }

    #[test]
    fn install_request_deserializes_camel_case_and_requires_encoded_body() {
        let id = book_id(b"install serde");
        let request: InstallRequest = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": {
                "metadata": null,
                "state": null,
                "content": { "kind": "absent", "generation": 2 },
                "removed": false
            },
            "leaseId": uuid(1),
            "bookHeadId": uuid(2),
            "encoded": "AAAA"
        }))
        .unwrap();
        assert_eq!(request.book_id, id);
        assert_eq!(
            request.expected.content,
            Some(Availability::Absent { generation: 2 })
        );
        assert_eq!(request.book_head_id, uuid(2));
        assert_eq!(request.encoded, "AAAA");

        let missing_encoded: Result<InstallRequest, _> = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": {
                "metadata": null,
                "state": null,
                "content": null,
                "removed": false
            },
            "leaseId": uuid(1),
            "bookHeadId": uuid(2)
        }));
        assert!(missing_encoded.is_err());
    }

    const PROVIDER_CONFIG: &str = "0123456789abcdef0123456789abcdef";
    const PROVIDER_EPOCH: i64 = 7;

    fn open_provider_db() -> Connection {
        let connection = open_db();
        connection
            .execute_batch(include_str!("sync_provider_schema.sql"))
            .unwrap();
        connection
    }

    fn open_provider_db_at(path: &std::path::Path) -> Connection {
        let connection = open_db_at(path);
        connection
            .execute_batch(include_str!("sync_provider_schema.sql"))
            .unwrap();
        connection
    }

    fn set_provider_row(
        connection: &Connection,
        config: &str,
        epoch: i64,
        active: bool,
        verification: &str,
    ) {
        connection.execute("DELETE FROM sync_provider", []).unwrap();
        connection
            .execute(
                "INSERT INTO sync_provider
                 (kind,destination,approved_at,verification,active,
                  configuration_id,content_verification_epoch)
                 VALUES ('webdav','https://example.invalid/minima',
                         '2026-12-14T00:00:00.000Z',?1,?2,?3,?4)",
                params![verification, i64::from(active), config, epoch],
            )
            .unwrap();
    }

    fn insert_evidence_row(
        connection: &Connection,
        evidence_id: &str,
        book: &str,
        config: &str,
        epoch: i64,
        byte_length: i64,
    ) {
        connection
            .execute(
                "INSERT INTO content_recoverability
                 (evidence_id,book_id,configuration_id,verification_epoch,
                  fingerprint,byte_length,verified_at)
                 VALUES (?1,?2,?3,?4,?2,?5,'2026-12-14T00:00:00.000Z')",
                params![evidence_id, book, config, epoch, byte_length],
            )
            .unwrap();
    }

    type EvidenceRow = (String, String, String, i64, String, i64, String);

    fn evidence_snapshot(connection: &Connection) -> Vec<EvidenceRow> {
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
    }

    struct EvictionCase {
        connection: Connection,
        registry: BookLeaseRegistry,
        window: WindowId,
        lease_id: String,
        id: String,
        bytes: Vec<u8>,
        metadata: BookMetadata,
        state: ReadingState,
        evidence_id: String,
        expected: Expected,
    }

    impl EvictionCase {
        fn request(&self) -> EvictRequest {
            EvictRequest {
                book_id: self.id.clone(),
                revision: REVISION,
                expected: self.expected.clone(),
                lease_id: self.lease_id.clone(),
                evidence_id: self.evidence_id.clone(),
            }
        }
    }

    fn eviction_case_on(connection: Connection) -> EvictionCase {
        let bytes = b"eviction publication bytes".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "Evictable", "evictable.epub");
        let highlight_id = uuid(100);
        let device = uuid(90);
        let state = reading_state(
            &id,
            Some(CFI),
            WPM,
            vec![highlight(&highlight_id, "Eviction note")],
        );
        let book_head = uuid(1);
        let highlight_op_id = uuid(2);
        let progress_id = uuid(3);
        let book_key = format!("{id}/book");
        let highlight_key = format!("{id}/highlight/{highlight_id}");
        let progress_key = format!("{id}/progress/{device}");
        insert_book(&connection, &meta, false);
        insert_content_present(&connection, &id, &bytes);
        insert_state(&connection, &state);
        clear_outbox(&connection);
        let doc = document(
            vec![
                book_op(&book_head, &id, &[], Some(book_value(&meta))),
                highlight_op(
                    &highlight_op_id,
                    &id,
                    &highlight_id,
                    &[],
                    Some(highlight(&highlight_id, "Eviction note")),
                ),
                progress_op(&progress_id, &id, &device, &[], CFI, WPM),
            ],
            observed_map(&[
                (&book_key, &book_head),
                (&highlight_key, &highlight_op_id),
                (&progress_key, &progress_id),
            ]),
        );
        set_document(&connection, REVISION, &doc);
        set_provider_row(
            &connection,
            PROVIDER_CONFIG,
            PROVIDER_EPOCH,
            true,
            "verified",
        );
        let evidence_id = uuid(200);
        insert_evidence_row(
            &connection,
            &evidence_id,
            &id,
            PROVIDER_CONFIG,
            PROVIDER_EPOCH,
            bytes.len() as i64,
        );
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
            removed: false,
        };
        EvictionCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            bytes,
            metadata: meta,
            state,
            evidence_id,
            expected,
        }
    }

    fn eviction_case() -> EvictionCase {
        eviction_case_on(open_provider_db())
    }

    fn assert_eviction_unchanged(
        case: &mut EvictionCase,
        request: EvictRequest,
        expected_outcome: Outcome,
        label: &str,
    ) {
        let before = snapshot(&case.connection);
        let before_evidence = evidence_snapshot(&case.connection);
        let outcome =
            evict_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(outcome, expected_outcome, "{label}");
        assert_eq!(snapshot(&case.connection), before, "{label}");
        assert_eq!(
            evidence_snapshot(&case.connection),
            before_evidence,
            "{label}"
        );
    }

    #[test]
    fn eviction_removes_only_cached_bytes_and_preserves_all_retained_facts() {
        let mut case = eviction_case();
        let before = snapshot(&case.connection);
        let before_evidence = evidence_snapshot(&case.connection);
        let request = case.request();
        let outcome =
            evict_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(outcome, Outcome::Applied { revision: REVISION });
        let after = snapshot(&case.connection);
        assert_eq!(after.books, before.books);
        assert_eq!(after.states, before.states);
        assert_eq!(after.revision, before.revision);
        assert_eq!(after.document, before.document);
        assert_eq!(after.outbox, before.outbox);
        assert_eq!(
            evidence_snapshot(&case.connection),
            before_evidence,
            "eviction must retain last-verified evidence"
        );
        assert_eq!(after.content.len(), 1);
        let row = &after.content[0];
        assert_eq!(row.0, case.id);
        assert_eq!(row.1, 2);
        assert_eq!(row.2, "absent");
        assert_eq!(row.3, "import");
        assert_eq!(row.4, None);
        assert_eq!(row.5, None);
        let state = content_store::read_content_state(&case.connection, &case.id)
            .unwrap()
            .unwrap();
        assert_eq!(
            state.availability,
            content_store::ContentAvailability::Absent { generation: 2 }
        );
        assert_eq!(state.origin, ContentOrigin::Import);
        assert_eq!(
            case.metadata,
            metadata(&case.id, "Evictable", "evictable.epub")
        );
        assert_eq!(case.state.id, case.id);
    }

    #[test]
    fn eviction_refuses_missing_stale_evidence_and_pending_capture_without_changes() {
        // No evidence on imported content is only-known-copy.
        let mut case = eviction_case();
        case.connection
            .execute("DELETE FROM content_recoverability", [])
            .unwrap();
        let request = case.request();
        assert_eviction_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::OnlyKnownCopy,
            },
            "imported without evidence",
        );

        // No evidence on downloaded content is not-recoverable.
        let mut case = eviction_case();
        case.connection
            .execute(
                "UPDATE publication_content SET origin='download' WHERE book_id=?1",
                [&case.id],
            )
            .unwrap();
        case.connection
            .execute("DELETE FROM content_recoverability", [])
            .unwrap();
        let request = case.request();
        assert_eviction_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::NotRecoverable,
            },
            "download without evidence",
        );

        // Existing rows that do not match exactly are evidence-stale.
        let stale_mutations: Vec<(&str, Box<dyn Fn(&Connection)>)> = vec![
            (
                "wrong evidence id",
                Box::new(|connection| {
                    connection
                        .execute(
                            "UPDATE content_recoverability SET evidence_id=?1",
                            [uuid(201)],
                        )
                        .unwrap();
                }),
            ),
            (
                "wrong configuration",
                Box::new(|connection| {
                    connection
                        .execute(
                            "UPDATE content_recoverability
                             SET configuration_id='fedcba9876543210fedcba9876543210'",
                            [],
                        )
                        .unwrap();
                }),
            ),
            (
                "wrong epoch",
                Box::new(|connection| {
                    connection
                        .execute(
                            "UPDATE content_recoverability SET verification_epoch=?1",
                            [PROVIDER_EPOCH + 1],
                        )
                        .unwrap();
                }),
            ),
            (
                "wrong byte length",
                Box::new(|connection| {
                    connection
                        .execute(
                            "UPDATE content_recoverability SET byte_length=byte_length+1",
                            [],
                        )
                        .unwrap();
                }),
            ),
            (
                "inactive provider",
                Box::new(|connection| {
                    set_provider_row(
                        connection,
                        PROVIDER_CONFIG,
                        PROVIDER_EPOCH,
                        false,
                        "verified",
                    );
                }),
            ),
            (
                "failed provider",
                Box::new(|connection| {
                    set_provider_row(connection, PROVIDER_CONFIG, PROVIDER_EPOCH, false, "failed");
                }),
            ),
            (
                "missing provider",
                Box::new(|connection| {
                    connection.execute("DELETE FROM sync_provider", []).unwrap();
                }),
            ),
        ];
        for (label, mutate) in stale_mutations {
            let mut case = eviction_case();
            mutate(&case.connection);
            let request = case.request();
            assert_eviction_unchanged(
                &mut case,
                request,
                Outcome::Refused {
                    reason: RefusedReason::EvidenceStale,
                },
                label,
            );
        }

        // Stale evidence on imported content stays evidence-stale, not only-known-copy.
        let mut case = eviction_case();
        case.connection
            .execute(
                "UPDATE content_recoverability
                 SET configuration_id='fedcba9876543210fedcba9876543210'",
                [],
            )
            .unwrap();
        let request = case.request();
        assert_eviction_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::EvidenceStale,
            },
            "stale evidence on import",
        );

        // Pending outbox capture defers with no change.
        let mut case = eviction_case();
        case.connection
            .execute(
                "INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
                 VALUES ('book',?1,'{}','now')",
                ["f".repeat(64)],
            )
            .unwrap();
        let request = case.request();
        assert_eviction_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::PendingCapture,
            },
            "pending capture",
        );
    }

    #[test]
    fn eviction_refuses_changed_rows_revision_removed_absent_and_reader_use_without_changes() {
        // Revision mismatch is stale-revision.
        let mut case = eviction_case();
        let mut request = case.request();
        request.revision = REVISION - 1;
        assert_eviction_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::StaleRevision,
            },
            "stale revision",
        );

        let mut case = eviction_case();
        let mut request = case.request();
        request.expected.metadata = Some(metadata(&case.id, "Changed", "changed.epub"));
        assert_eviction_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed metadata",
        );

        let mut case = eviction_case();
        let mut request = case.request();
        request.expected.state = Some(reading_state(&case.id, Some(CFI), WPM + 1, Vec::new()));
        assert_eviction_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed state",
        );

        for content in [
            Availability::Present {
                generation: 9,
                byte_length: case.bytes.len() as i64,
            },
            Availability::Present {
                generation: 1,
                byte_length: case.bytes.len() as i64 + 1,
            },
            Availability::Absent { generation: 1 },
        ] {
            let mut case = eviction_case();
            let mut request = case.request();
            request.expected.content = Some(content);
            assert_eviction_unchanged(
                &mut case,
                request,
                Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                },
                "changed content",
            );
        }
        {
            let mut case = eviction_case();
            let mut request = case.request();
            request.expected.content = None;
            assert_eviction_unchanged(
                &mut case,
                request,
                Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                },
                "missing expected content",
            );
        }
        {
            let mut case = eviction_case();
            let mut request = case.request();
            request.expected.removed = true;
            assert_eviction_unchanged(
                &mut case,
                request,
                Outcome::Deferred {
                    reason: DeferredReason::LocalDivergence,
                },
                "removed divergence",
            );
        }

        // A matching removed row is refused as removed.
        let mut case = eviction_case();
        case.connection
            .execute("UPDATE books SET removed=1 WHERE id=?1", [&case.id])
            .unwrap();
        let mut request = case.request();
        request.expected.removed = true;
        assert_eviction_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::Removed,
            },
            "removed row",
        );

        // Matching absent content is refused without touching evidence.
        let mut case = eviction_case();
        case.connection
            .execute(
                "UPDATE publication_content
                 SET status='absent',generation=2,byte_length=NULL,data=NULL
                 WHERE book_id=?1",
                [&case.id],
            )
            .unwrap();
        let mut request = case.request();
        request.expected.content = Some(Availability::Absent { generation: 2 });
        assert_eviction_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::ContentAbsent,
            },
            "absent content",
        );

        // Active reader ownership blocks mutation admission and mutation use.
        let mut case = eviction_case();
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
        let before = snapshot(&case.connection);
        let before_evidence = evidence_snapshot(&case.connection);
        let mut request = case.request();
        request.lease_id = reader_lease;
        let error = evict_sync_content(&mut case.connection, &case.registry, &case.window, request)
            .expect_err("reader token cannot authorize eviction");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);
        assert_eq!(evidence_snapshot(&case.connection), before_evidence);
    }

    #[test]
    fn eviction_authorizes_in_the_same_transaction_across_provider_scope_and_contention() {
        // A second connection changes the provider configuration/epoch/destination.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = eviction_case_on(open_provider_db_at(&path));
        let other = Connection::open(&path).unwrap();
        other.execute("DELETE FROM sync_provider", []).unwrap();
        other
            .execute(
                "INSERT INTO sync_provider
                 (kind,destination,approved_at,verification,active,
                  configuration_id,content_verification_epoch)
                 VALUES ('webdav','https://example.invalid/other',
                         '2026-12-14T00:00:00.000Z','verified',1,
                         'fedcba9876543210fedcba9876543210',?1)",
                [PROVIDER_EPOCH + 1],
            )
            .unwrap();
        let before = snapshot(&case.connection);
        let before_evidence = evidence_snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            evict_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::EvidenceStale
            }
        );
        assert_eq!(snapshot(&case.connection), before);
        assert_eq!(evidence_snapshot(&case.connection), before_evidence);

        // A held IMMEDIATE lock yields contention before any guard reads or writes.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = eviction_case_on(open_provider_db_at(&path));
        case.connection
            .busy_timeout(std::time::Duration::ZERO)
            .unwrap();
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
        let before = snapshot(&case.connection);
        let before_evidence = evidence_snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            evict_sync_content(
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
        assert_eq!(evidence_snapshot(&case.connection), before_evidence);
        blocker.execute_batch("ROLLBACK").unwrap();

        // A second connection changing the content generation invalidates the review.
        let other = Connection::open(&path).unwrap();
        assert_eq!(
            content_store::evict_content(&other, &case.id, 1).unwrap(),
            content_store::ContentAvailability::Absent { generation: 2 }
        );
        let after_change = snapshot(&case.connection);
        assert_eq!(
            evict_sync_content(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), after_change);
    }

    #[test]
    fn eviction_rolls_back_injected_failure_and_retries_from_clean_state() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = eviction_case_on(open_provider_db_at(&path));
        let before = snapshot(&case.connection);
        let before_evidence = evidence_snapshot(&case.connection);
        let request = case.request();
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_publication_content
                 BEFORE UPDATE ON publication_content
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error = evict_sync_content(
            &mut case.connection,
            &case.registry,
            &case.window,
            request.clone(),
        )
        .expect_err("injected failure must not report applied");
        assert_eq!(error.code, SyncErrorCode::StorageError);
        assert_eq!(snapshot(&case.connection), before);
        assert_eq!(evidence_snapshot(&case.connection), before_evidence);
        drop(case.connection);
        let reopened = Connection::open(&path).unwrap();
        assert_eq!(snapshot(&reopened), before);
        assert_eq!(evidence_snapshot(&reopened), before_evidence);
        reopened
            .execute_batch("DROP TRIGGER reject_publication_content")
            .unwrap();
        drop(reopened);
        let mut reopened = Connection::open(&path).unwrap();
        assert_eq!(
            evict_sync_content(&mut reopened, &case.registry, &case.window, request).unwrap(),
            Outcome::Applied { revision: REVISION }
        );
    }

    struct RemovalCase {
        connection: Connection,
        registry: BookLeaseRegistry,
        window: WindowId,
        lease_id: String,
        id: String,
        bytes: Vec<u8>,
        metadata: BookMetadata,
        state: ReadingState,
        book_key: String,
        heads: Vec<String>,
        operation_id: String,
        expected: Expected,
    }

    impl RemovalCase {
        fn request(&self) -> RemoveRequest {
            RemoveRequest {
                book_id: self.id.clone(),
                revision: REVISION,
                expected: self.expected.clone(),
                lease_id: self.lease_id.clone(),
                reviewed_heads: self.heads.clone(),
                operation_id: self.operation_id.clone(),
            }
        }
    }

    fn removal_case_on(connection: Connection, multihead: bool) -> RemovalCase {
        let bytes = b"removal publication bytes".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "Removable", "removable.epub");
        let highlight_id = uuid(100);
        let device = uuid(90);
        let other_device = uuid(91);
        let state = reading_state(
            &id,
            Some(CFI),
            WPM,
            vec![highlight(&highlight_id, "Removal note")],
        );
        let book_key = format!("{id}/book");
        let highlight_key = format!("{id}/highlight/{highlight_id}");
        let progress_key = format!("{id}/progress/{device}");
        let other_progress_key = format!("{id}/progress/{other_device}");
        let (observed_book, heads, mut operations) = if multihead {
            let root = uuid(1);
            let head_a = uuid(2);
            let head_b = uuid(3);
            (
                root.clone(),
                vec![head_a.clone(), head_b.clone()],
                vec![
                    book_op(&root, &id, &[], Some(book_value(&meta))),
                    book_op(&head_a, &id, &[root.clone()], Some(book_value(&meta))),
                    book_op(&head_b, &id, &[root.clone()], Some(book_value(&meta))),
                ],
            )
        } else {
            let head = uuid(1);
            (
                head.clone(),
                vec![head.clone()],
                vec![book_op(&head, &id, &[], Some(book_value(&meta)))],
            )
        };
        operations.push(highlight_op(
            &uuid(4),
            &id,
            &highlight_id,
            &[],
            Some(highlight(&highlight_id, "Removal note")),
        ));
        operations.push(progress_op(&uuid(5), &id, &device, &[], CFI, WPM));
        operations.push(progress_op(
            &uuid(6),
            &id,
            &other_device,
            &[],
            "epubcfi(/6/8)",
            300,
        ));
        insert_book(&connection, &meta, false);
        insert_content_present(&connection, &id, &bytes);
        insert_state(&connection, &state);
        clear_outbox(&connection);
        let doc = document(
            operations,
            observed_map(&[
                (&book_key, &observed_book),
                (&highlight_key, &uuid(4)),
                (&progress_key, &uuid(5)),
                (&other_progress_key, &uuid(6)),
            ]),
        );
        set_document(&connection, REVISION, &doc);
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
            removed: false,
        };
        RemovalCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            bytes,
            metadata: meta,
            state,
            book_key,
            heads,
            operation_id: uuid(20),
            expected,
        }
    }

    fn removal_case() -> RemovalCase {
        removal_case_on(open_db(), false)
    }

    fn history_free_removal_case_on(connection: Connection) -> RemovalCase {
        let bytes = b"history free publication bytes".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "History Free", "history-free.epub");
        let highlight_id = uuid(100);
        let state = reading_state(
            &id,
            Some(CFI),
            WPM,
            vec![highlight(&highlight_id, "Local note")],
        );
        insert_book(&connection, &meta, false);
        insert_content_present(&connection, &id, &bytes);
        insert_state(&connection, &state);
        clear_outbox(&connection);
        let doc = document(vec![], observed_map(&[]));
        set_document(&connection, REVISION, &doc);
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
            removed: false,
        };
        let book_key = format!("{id}/book");
        RemovalCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            bytes,
            metadata: meta,
            state,
            book_key,
            heads: Vec::new(),
            operation_id: uuid(30),
            expected,
        }
    }

    fn assert_removal_unchanged(
        case: &mut RemovalCase,
        request: RemoveRequest,
        expected_outcome: Outcome,
        label: &str,
    ) {
        let before = snapshot(&case.connection);
        let outcome =
            remove_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(outcome, expected_outcome, "{label}");
        assert_eq!(snapshot(&case.connection), before, "{label}");
    }

    #[test]
    fn removal_appends_one_exact_parent_tombstone_and_retains_hidden_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = removal_case_on(open_db_at(&path), false);
        let before = snapshot(&case.connection);
        let before_document: Value =
            serde_json::from_str(before.document.as_deref().unwrap()).unwrap();
        let before_ops = before_document["journal"]["operations"]
            .as_array()
            .unwrap()
            .clone();
        let before_observed = before_document["observed"].as_object().unwrap().clone();
        let request = case.request();
        let outcome = remove_sync_publication(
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
        assert_eq!(after.content, before.content);
        assert_eq!(after.states, before.states);
        assert_eq!(after.outbox, before.outbox);
        assert!(after.outbox.is_empty());
        assert_eq!(after.revision, REVISION + 1);
        let books = connection_books(&case.connection);
        assert_eq!(books.len(), 1);
        let record = content_store::read_book_record(&case.connection, &case.id)
            .unwrap()
            .unwrap();
        assert_eq!(record.metadata, case.metadata);
        assert!(record.removed);
        let (_, updated) = stored_document(&case.connection);
        let operations = updated["journal"]["operations"].as_array().unwrap();
        assert_eq!(operations.len(), before_ops.len() + 1);
        assert_eq!(&operations[..before_ops.len()], before_ops.as_slice());
        let new_operation = operations.last().unwrap();
        assert_eq!(new_operation["id"], json!(case.operation_id));
        assert_eq!(new_operation["kind"], json!("book"));
        assert_eq!(new_operation["bookId"], json!(case.id));
        assert_eq!(new_operation["parents"], json!([case.heads[0]]));
        assert_eq!(new_operation["value"], Value::Null);
        let observed = updated["observed"].as_object().unwrap();
        assert_eq!(
            observed.get(&case.book_key),
            Some(&json!(case.operation_id))
        );
        for (key, value) in &before_observed {
            if key != &case.book_key {
                assert_eq!(observed.get(key), Some(value));
            }
        }
        assert_eq!(observed.len(), before_observed.len());
        assert!(!operations
            .iter()
            .skip(before_ops.len())
            .any(|operation| operation["kind"] != json!("book")));

        // Reopen: retained internal rows are byte-identical while public reads deny access.
        drop(case.connection);
        let reopened = Connection::open(&path).unwrap();
        assert_eq!(snapshot(&reopened), after);
        let library = crate::library_store::LibraryStore::open(&path).unwrap();
        assert!(library.list().unwrap().is_empty());
        let library_error = library
            .read_publication_v2(&case.id)
            .expect_err("hidden publication must not be readable");
        assert_eq!(library_error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(
            library.read_retained_publication(&case.id).unwrap(),
            Some(case.bytes.clone())
        );
        let managed =
            std::sync::Mutex::new(crate::reading_store::ReadingStore::open(&path).unwrap());
        let input: crate::reading_store::ReadReadingStateInput =
            serde_json::from_value(json!({ "bookId": case.id })).unwrap();
        let state_error =
            crate::reading_store::read_reading_state_v2_for(&managed, &main_window(), input)
                .expect_err("hidden reading state must not be readable");
        assert_eq!(state_error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(
            managed
                .lock()
                .unwrap()
                .read_retained_state(&case.id)
                .unwrap(),
            Some(case.state.clone())
        );
    }

    fn connection_books(connection: &Connection) -> Vec<(String, String, String, String, i64)> {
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
    }

    #[test]
    fn removal_requires_exact_reviewed_heads_and_accepts_complete_multihead_review() {
        // Ordinary imported/captured single live head: empty/partial heads refuse.
        let mut case = removal_case();
        let head = case.heads[0].clone();
        let mut request = case.request();
        request.reviewed_heads = Vec::new();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "empty heads on captured import",
        );
        let mut request = case.request();
        request.reviewed_heads = vec![uuid(77)];
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "forged head",
        );
        let mut request = case.request();
        request.reviewed_heads = vec![head.clone(), uuid(78)];
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "extra head",
        );

        // Complete multihead review appends one tombstone with exact parents.
        let mut case = removal_case_on(open_db(), true);
        let heads = case.heads.clone();
        let before = snapshot(&case.connection);
        let mut partial = case.request();
        partial.reviewed_heads = vec![heads[0].clone()];
        assert_removal_unchanged(
            &mut case,
            partial,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "partial multihead",
        );
        let request = case.request();
        assert_eq!(
            remove_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let after = snapshot(&case.connection);
        assert_eq!(after.content, before.content);
        assert_eq!(after.states, before.states);
        let (_, updated) = stored_document(&case.connection);
        let new_operation = updated["journal"]["operations"]
            .as_array()
            .unwrap()
            .last()
            .unwrap();
        assert_eq!(new_operation["parents"], json!(heads));
        assert_eq!(new_operation["value"], Value::Null);
        assert_eq!(
            updated["observed"][&case.book_key],
            json!(case.operation_id)
        );
    }

    #[test]
    fn removal_accepts_history_free_zero_heads_once_and_handles_fresh_repeats() {
        let mut case = history_free_removal_case_on(open_db());
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            remove_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        let after = snapshot(&case.connection);
        assert_eq!(after.content, before.content);
        assert_eq!(after.states, before.states);
        let (_, updated) = stored_document(&case.connection);
        let operations = updated["journal"]["operations"].as_array().unwrap();
        assert_eq!(operations.len(), 1);
        assert_eq!(operations[0]["parents"], json!([]));
        assert_eq!(operations[0]["value"], Value::Null);
        assert_eq!(
            updated["observed"][&case.book_key],
            json!(case.operation_id)
        );
        assert!(
            content_store::read_book_record(&case.connection, &case.id)
                .unwrap()
                .unwrap()
                .removed
        );

        // Fresh already-removed matching review is unchanged.
        let mut fresh = case.request();
        fresh.revision = REVISION + 1;
        fresh.expected.removed = true;
        fresh.reviewed_heads = vec![case.operation_id.clone()];
        fresh.operation_id = uuid(31);
        assert_removal_unchanged(
            &mut case,
            fresh,
            Outcome::Unchanged {
                revision: REVISION + 1,
            },
            "fresh already-removed review",
        );

        // Zero-head compatibility is accepted once; a later zero-head review is stale.
        let mut zero_again = case.request();
        zero_again.revision = REVISION + 1;
        zero_again.expected.removed = true;
        zero_again.reviewed_heads = Vec::new();
        zero_again.operation_id = uuid(32);
        assert_removal_unchanged(
            &mut case,
            zero_again,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "second zero-head review",
        );

        // An observation without a head cannot authorize zero-head compatibility.
        let mut observed_case = history_free_removal_case_on(open_db());
        let observed_doc = document(vec![], observed_map(&[(&observed_case.book_key, &uuid(1))]));
        set_document(&observed_case.connection, REVISION, &observed_doc);
        let before = snapshot(&observed_case.connection);
        let request = observed_case.request();
        assert_eq!(
            remove_sync_publication(
                &mut observed_case.connection,
                &observed_case.registry,
                &observed_case.window,
                request
            )
            .unwrap(),
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert_eq!(snapshot(&observed_case.connection), before);
    }

    #[test]
    fn removal_refuses_stale_replays_row_changes_and_guards_without_changes() {
        // Stale revision replay is stale-review.
        let mut case = removal_case();
        let mut request = case.request();
        request.revision = REVISION - 1;
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "stale revision",
        );

        // Pending outbox capture defers.
        let mut case = removal_case();
        case.connection
            .execute(
                "INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
                 VALUES ('state',?1,'{}','now')",
                [case.id.clone()],
            )
            .unwrap();
        let request = case.request();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::PendingCapture,
            },
            "pending capture",
        );

        // Expected row changes defer as local divergence.
        let mut case = removal_case();
        let mut request = case.request();
        request.expected.metadata = Some(metadata(&case.id, "Changed", "changed.epub"));
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed metadata",
        );
        let mut case = removal_case();
        let mut request = case.request();
        request.expected.state = Some(reading_state(&case.id, Some(CFI), WPM + 1, Vec::new()));
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed state",
        );
        let mut case = removal_case();
        let mut request = case.request();
        request.expected.content = Some(Availability::Present {
            generation: 2,
            byte_length: case.bytes.len() as i64,
        });
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed content",
        );
        let mut case = removal_case();
        let mut request = case.request();
        request.expected.removed = true;
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence,
            },
            "changed visibility",
        );

        // Reused operation id refuses as invalid-selection.
        let mut case = removal_case();
        let mut request = case.request();
        request.operation_id = case.heads[0].clone();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection,
            },
            "reused operation id",
        );

        // A fresh matching review replays stale after the first commit.
        let mut case = removal_case();
        let original = case.request();
        assert_eq!(
            remove_sync_publication(
                &mut case.connection,
                &case.registry,
                &case.window,
                original.clone()
            )
            .unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        assert_removal_unchanged(
            &mut case,
            original,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "original replay",
        );
        let mut current_revision_stale = case.request();
        current_revision_stale.revision = REVISION + 1;
        current_revision_stale.reviewed_heads = vec![case.heads[0].clone()];
        current_revision_stale.operation_id = uuid(41);
        current_revision_stale.expected.removed = true;
        assert_removal_unchanged(
            &mut case,
            current_revision_stale,
            Outcome::Refused {
                reason: RefusedReason::StaleReview,
            },
            "old heads at current revision",
        );

        // Fresh already-removed matching review is unchanged.
        let mut fresh = case.request();
        fresh.revision = REVISION + 1;
        fresh.expected.removed = true;
        fresh.reviewed_heads = vec![case.operation_id.clone()];
        fresh.operation_id = uuid(42);
        assert_removal_unchanged(
            &mut case,
            fresh,
            Outcome::Unchanged {
                revision: REVISION + 1,
            },
            "fresh matching removed review",
        );
    }

    #[test]
    fn removal_validates_structure_leases_and_head_limits_before_mutation() {
        let mut case = removal_case();
        let before = snapshot(&case.connection);
        let valid = case.request();
        let untrusted = WindowId::from_parts("publication", Some("tauri://localhost/index.html"));
        let error = remove_sync_publication(
            &mut case.connection,
            &case.registry,
            &untrusted,
            valid.clone(),
        )
        .expect_err("untrusted caller must be rejected");
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);
        assert_eq!(snapshot(&case.connection), before);

        let mut forged = valid.clone();
        forged.lease_id = uuid(77);
        let error =
            remove_sync_publication(&mut case.connection, &case.registry, &case.window, forged)
                .expect_err("forged lease must be rejected");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

        let malformed_requests: Vec<RemoveRequest> = {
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
            request.reviewed_heads = vec![case.heads[0].clone(), case.heads[0].clone()];
            cases.push(request);
            let mut request = valid.clone();
            request.reviewed_heads = vec!["not-a-uuid".to_owned()];
            cases.push(request);
            cases
        };
        for request in malformed_requests {
            let error = remove_sync_publication(
                &mut case.connection,
                &case.registry,
                &case.window,
                request,
            )
            .expect_err("malformed request must be rejected");
            assert_eq!(error.code, SyncErrorCode::InvalidRequest);
            assert_eq!(snapshot(&case.connection), before);
        }

        // Structurally valid 129 heads is journal-limit, not invalid-request.
        let mut over_limit = valid.clone();
        over_limit.reviewed_heads = (0..129u64).map(|index| uuid(1_000 + index)).collect();
        assert_removal_unchanged(
            &mut case,
            over_limit,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "129 reviewed heads",
        );
        // A malformed head still wins over the journal limit.
        let mut malformed_over_limit = valid.clone();
        malformed_over_limit.reviewed_heads = (0..128u64)
            .map(|index| uuid(2_000 + index))
            .chain(std::iter::once("bad".to_owned()))
            .collect();
        let error = remove_sync_publication(
            &mut case.connection,
            &case.registry,
            &case.window,
            malformed_over_limit,
        )
        .expect_err("malformed head outranks limit");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);

        // Active reader ownership defers new mutation acquisition and rejects reader tokens.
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
        let mut reader_request = valid;
        reader_request.lease_id = reader_lease;
        let error = remove_sync_publication(
            &mut case.connection,
            &case.registry,
            &case.window,
            reader_request,
        )
        .expect_err("reader token cannot authorize removal");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn removal_enforces_operation_byte_and_revision_limits_without_writes() {
        // Appending at the 20,000-operation ceiling is refused.
        let mut case = removal_case();
        let mut doc: Value =
            serde_json::from_str(snapshot(&case.connection).document.as_deref().unwrap()).unwrap();
        {
            let operations = doc["journal"]["operations"].as_array_mut().unwrap();
            let extra = MAX_JOURNAL_OPERATIONS - operations.len();
            for index in 0..extra {
                let other_book = format!("{:064x}", 0x1000_0000_0000_0000u64 + index as u64);
                operations.push(book_op(
                    &uuid(5_000 + index as u64),
                    &other_book,
                    &[],
                    Some(json!({"title":"T","author":"A","filename":"a.epub"})),
                ));
            }
            assert_eq!(operations.len(), MAX_JOURNAL_OPERATIONS);
        }
        set_document(&case.connection, REVISION, &doc);
        clear_outbox(&case.connection);
        let request = case.request();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "operation ceiling",
        );

        // Appending past the 8 MiB document bound is refused.
        let mut case = removal_case();
        let mut doc: Value =
            serde_json::from_str(snapshot(&case.connection).document.as_deref().unwrap()).unwrap();
        let base_len = serde_json::to_string(&doc).unwrap().len();
        let padding_len = MAX_JOURNAL_BYTES - base_len - 64;
        doc.as_object_mut()
            .unwrap()
            .insert("padding".to_owned(), Value::String("x".repeat(padding_len)));
        let raw = serde_json::to_string(&doc).unwrap();
        assert!(raw.len() <= MAX_JOURNAL_BYTES);
        assert!(raw.len() > MAX_JOURNAL_BYTES - 256);
        case.connection
            .execute(
                "UPDATE sync_document SET document=?1 WHERE singleton=1",
                [&raw],
            )
            .unwrap();
        clear_outbox(&case.connection);
        let request = case.request();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "byte ceiling",
        );

        // Revision overflow fails closed.
        let mut case = removal_case();
        case.connection
            .execute(
                "UPDATE sync_document SET revision=?1 WHERE singleton=1",
                [MAX_SAFE_REVISION],
            )
            .unwrap();
        let mut request = case.request();
        request.revision = MAX_SAFE_REVISION;
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "revision overflow",
        );
    }

    #[test]
    fn removal_reports_contention_and_rolls_back_injected_failure() {
        // Held IMMEDIATE lock yields contention with no change.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = removal_case_on(open_db_at(&path), false);
        case.connection
            .busy_timeout(std::time::Duration::ZERO)
            .unwrap();
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            remove_sync_publication(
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
        let mut case = removal_case_on(open_db_at(&path), false);
        let before = snapshot(&case.connection);
        let request = case.request();
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_sync_document
                 BEFORE UPDATE ON sync_document
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error = remove_sync_publication(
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
            remove_sync_publication(&mut reopened, &case.registry, &case.window, request).unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
    }

    /// A live cloud identity: journal book heads and a progress observation, but
    /// no `books`, `publication_content` or `reading_states` row on this device.
    fn journal_only_removal_case_on(
        connection: Connection,
        shape: JournalOnlyShape,
    ) -> RemovalCase {
        let bytes = b"journal only publication".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "Cloud", "cloud.epub");
        let other_device = uuid(91);
        let book_key = format!("{id}/book");
        let progress_key = format!("{id}/progress/{other_device}");
        let root = uuid(1);
        let (observed_book, heads, mut operations) = match shape {
            JournalOnlyShape::SingleLive => (
                root.clone(),
                vec![root.clone()],
                vec![book_op(&root, &id, &[], Some(book_value(&meta)))],
            ),
            JournalOnlyShape::MultiLive => (
                root.clone(),
                vec![uuid(2), uuid(3)],
                vec![
                    book_op(&root, &id, &[], Some(book_value(&meta))),
                    book_op(&uuid(2), &id, &[root.clone()], Some(book_value(&meta))),
                    book_op(&uuid(3), &id, &[root.clone()], Some(book_value(&meta))),
                ],
            ),
            JournalOnlyShape::AllTombstone => (
                uuid(2),
                vec![uuid(2)],
                vec![
                    book_op(&root, &id, &[], Some(book_value(&meta))),
                    book_op(&uuid(2), &id, &[root.clone()], None),
                ],
            ),
        };
        operations.push(progress_op(
            &uuid(6),
            &id,
            &other_device,
            &[],
            "epubcfi(/6/8)",
            300,
        ));
        clear_outbox(&connection);
        let doc = document(
            operations,
            observed_map(&[(&book_key, &observed_book), (&progress_key, &uuid(6))]),
        );
        set_document(&connection, REVISION, &doc);
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        let expected = Expected {
            metadata: None,
            state: None,
            content: None,
            removed: false,
        };
        RemovalCase {
            connection,
            registry,
            window,
            lease_id,
            id,
            bytes,
            metadata: meta,
            state: reading_state(&book_id(b"unused"), None, WPM, Vec::new()),
            book_key,
            heads,
            operation_id: uuid(20),
            expected,
        }
    }

    #[derive(Clone, Copy)]
    enum JournalOnlyShape {
        SingleLive,
        MultiLive,
        AllTombstone,
    }

    #[test]
    fn journal_only_removal_appends_one_null_book_operation_and_creates_no_local_rows() {
        for shape in [JournalOnlyShape::SingleLive, JournalOnlyShape::MultiLive] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("minima.sqlite3");
            let mut case = journal_only_removal_case_on(open_db_at(&path), shape);
            let before = snapshot(&case.connection);
            assert!(
                before.books.is_empty() && before.content.is_empty() && before.states.is_empty()
            );
            let before_document: Value =
                serde_json::from_str(before.document.as_deref().unwrap()).unwrap();
            let before_ops = before_document["journal"]["operations"]
                .as_array()
                .unwrap()
                .clone();
            let before_observed = before_document["observed"].as_object().unwrap().clone();
            let request = case.request();
            let outcome = remove_sync_publication(
                &mut case.connection,
                &case.registry,
                &case.window,
                request,
            )
            .unwrap();
            assert_eq!(
                outcome,
                Outcome::Applied {
                    revision: REVISION + 1
                }
            );
            let after = snapshot(&case.connection);
            assert!(after.books.is_empty(), "no books row");
            assert!(after.content.is_empty(), "no content row");
            assert!(after.states.is_empty(), "no reading state row");
            assert!(after.outbox.is_empty(), "no outbox row");
            assert_eq!(after.revision, REVISION + 1);
            let (_, updated) = stored_document(&case.connection);
            let operations = updated["journal"]["operations"].as_array().unwrap();
            assert_eq!(operations.len(), before_ops.len() + 1);
            assert_eq!(&operations[..before_ops.len()], before_ops.as_slice());
            let appended = operations.last().unwrap();
            assert_eq!(appended["id"], json!(case.operation_id));
            assert_eq!(appended["kind"], json!("book"));
            assert_eq!(appended["bookId"], json!(case.id));
            assert_eq!(appended["parents"], json!(case.heads));
            assert_eq!(appended["value"], Value::Null);
            let observed = updated["observed"].as_object().unwrap();
            assert_eq!(
                observed.get(&case.book_key),
                Some(&json!(case.operation_id))
            );
            assert_eq!(observed.len(), before_observed.len());
            for (key, value) in &before_observed {
                if key != &case.book_key {
                    assert_eq!(observed.get(key), Some(value));
                }
            }
            // The database differs from the starting point only by the journal
            // document and its revision.
            let mut expected_after = before.clone();
            expected_after.revision = after.revision;
            expected_after.document = after.document.clone();
            assert_eq!(after, expected_after);
            drop(case.connection);
            assert_eq!(snapshot(&Connection::open(&path).unwrap()), after);
        }
    }

    #[test]
    fn journal_only_removal_of_an_all_tombstone_identity_is_unchanged() {
        let mut case = journal_only_removal_case_on(open_db(), JournalOnlyShape::AllTombstone);
        let request = case.request();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Unchanged { revision: REVISION },
            "all-tombstone identity",
        );
    }

    #[test]
    fn journal_only_removal_refusals_and_deferrals_write_nothing() {
        let stale = Outcome::Refused {
            reason: RefusedReason::StaleReview,
        };
        let new_case = || journal_only_removal_case_on(open_db(), JournalOnlyShape::SingleLive);

        let mut case = new_case();
        let mut request = case.request();
        request.revision = REVISION - 1;
        assert_removal_unchanged(&mut case, request, stale, "stale revision");

        let mut case = new_case();
        let mut request = case.request();
        request.reviewed_heads = Vec::new();
        assert_removal_unchanged(&mut case, request, stale, "empty reviewed heads");

        let mut case = new_case();
        let mut request = case.request();
        request.reviewed_heads = vec![uuid(77)];
        assert_removal_unchanged(&mut case, request, stale, "moved head set");

        let mut case = journal_only_removal_case_on(open_db(), JournalOnlyShape::MultiLive);
        let mut request = case.request();
        request.reviewed_heads.truncate(1);
        assert_removal_unchanged(&mut case, request, stale, "partial multi-head review");

        let mut case = new_case();
        case.connection
            .execute(
                "INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
                 VALUES ('state',?1,'{}','now')",
                [case.id.clone()],
            )
            .unwrap();
        let request = case.request();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Deferred {
                reason: DeferredReason::PendingCapture,
            },
            "pending capture",
        );

        let diverged = Outcome::Deferred {
            reason: DeferredReason::LocalDivergence,
        };
        let mut case = new_case();
        let mut request = case.request();
        request.expected.metadata = Some(case.metadata.clone());
        assert_removal_unchanged(&mut case, request, diverged, "expected metadata mismatch");

        let mut case = new_case();
        let mut request = case.request();
        request.expected.removed = true;
        assert_removal_unchanged(&mut case, request, diverged, "expected removed mismatch");

        // A local row appeared since review: the identity is no longer journal-only.
        let mut case = new_case();
        insert_book(&case.connection, &case.metadata, false);
        clear_outbox(&case.connection);
        let request = case.request();
        assert_removal_unchanged(&mut case, request, diverged, "local row appeared");

        let mut case = new_case();
        let mut request = case.request();
        request.operation_id = case.heads[0].clone();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::InvalidSelection,
            },
            "colliding operation id",
        );

        let mut case = new_case();
        let mut request = case.request();
        request.reviewed_heads = (0..129u64).map(|index| uuid(1_000 + index)).collect();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "129 reviewed heads",
        );

        let mut case = new_case();
        let mut doc: Value =
            serde_json::from_str(snapshot(&case.connection).document.as_deref().unwrap()).unwrap();
        {
            let operations = doc["journal"]["operations"].as_array_mut().unwrap();
            let extra = MAX_JOURNAL_OPERATIONS - operations.len();
            for index in 0..extra {
                let other_book = format!("{:064x}", 0x1000_0000_0000_0000u64 + index as u64);
                operations.push(book_op(
                    &uuid(5_000 + index as u64),
                    &other_book,
                    &[],
                    Some(json!({"title":"T","author":"A","filename":"a.epub"})),
                ));
            }
        }
        set_document(&case.connection, REVISION, &doc);
        clear_outbox(&case.connection);
        let request = case.request();
        assert_removal_unchanged(
            &mut case,
            request,
            Outcome::Refused {
                reason: RefusedReason::JournalLimit,
            },
            "operation ceiling",
        );

        // A reader lease cannot authorize removal.
        let mut case = new_case();
        let before = snapshot(&case.connection);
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
        let mut request = case.request();
        request.lease_id = reader_lease;
        let error =
            remove_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .expect_err("reader token cannot authorize removal");
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn journal_only_removal_rolls_back_and_reports_contention() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case =
            journal_only_removal_case_on(open_db_at(&path), JournalOnlyShape::SingleLive);
        case.connection
            .busy_timeout(std::time::Duration::ZERO)
            .unwrap();
        let before = snapshot(&case.connection);
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
        let request = case.request();
        assert_eq!(
            remove_sync_publication(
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
        blocker.execute_batch("ROLLBACK").unwrap();
        assert_eq!(snapshot(&case.connection), before);
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_sync_document
                 BEFORE UPDATE ON sync_document
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error =
            remove_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .expect_err("injected failure must not report applied");
        assert_eq!(error.code, SyncErrorCode::StorageError);
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn eviction_and_removal_requests_deserialize_camel_case_and_reject_unknown_fields() {
        let id = book_id(b"lifecycle serde");
        let expected = json!({
            "metadata": null,
            "state": null,
            "content": { "kind": "present", "generation": 1, "byteLength": 1024 },
            "removed": false
        });
        let evict: EvictRequest = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": expected,
            "leaseId": uuid(1),
            "evidenceId": uuid(2)
        }))
        .unwrap();
        assert_eq!(evict.book_id, id);
        assert_eq!(evict.evidence_id, uuid(2));
        assert_eq!(
            evict.expected.content,
            Some(Availability::Present {
                generation: 1,
                byte_length: 1024
            })
        );
        let remove: RemoveRequest = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": expected,
            "leaseId": uuid(1),
            "reviewedHeads": [uuid(3), uuid(4)],
            "operationId": uuid(5)
        }))
        .unwrap();
        assert_eq!(remove.book_id, id);
        assert_eq!(remove.reviewed_heads, vec![uuid(3), uuid(4)]);
        assert_eq!(remove.operation_id, uuid(5));
        let unknown_evict: Result<EvictRequest, _> = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": expected,
            "leaseId": uuid(1),
            "evidenceId": uuid(2),
            "providerScope": "stale"
        }));
        assert!(unknown_evict.is_err());
        let missing_remove: Result<RemoveRequest, _> = serde_json::from_value(json!({
            "bookId": id,
            "revision": 7,
            "expected": expected,
            "leaseId": uuid(1),
            "operationId": uuid(5)
        }));
        assert!(missing_remove.is_err());
    }

    const LOCAL_CFI: &str = "epubcfi(/6/4!/4/2/1:0)";
    const REMOTE_CFI: &str = "epubcfi(/6/4!/4/2,/1:5,/3:2)";

    struct AdoptCase {
        connection: Connection,
        registry: BookLeaseRegistry,
        window: WindowId,
        lease_id: String,
        id: String,
        meta: BookMetadata,
        local_state: ReadingState,
        content_length: i64,
    }

    impl AdoptCase {
        fn request(&self) -> AdoptRequest {
            AdoptRequest {
                book_id: self.id.clone(),
                revision: REVISION,
                expected: Expected {
                    metadata: Some(self.meta.clone()),
                    state: Some(self.local_state.clone()),
                    content: Some(Availability::Present {
                        generation: 1,
                        byte_length: self.content_length,
                    }),
                    removed: false,
                },
                lease_id: self.lease_id.clone(),
                device_id: uuid(200),
                progress_id: uuid(11),
                device_heads: vec![uuid(11), uuid(12)],
                cfi: REMOTE_CFI.to_owned(),
            }
        }

        fn adopt(&mut self, request: AdoptRequest) -> Result<Outcome, SyncError> {
            adopt_sync_resume(&mut self.connection, &self.registry, &self.window, request)
        }
    }

    /// Local device 201 at `LOCAL_CFI`; device 200 holds two heads (one with a
    /// null locator) and device 202 one further head.
    fn adopt_operations(id: &str, meta: &BookMetadata, remote_cfi: &str) -> Vec<Value> {
        let mut null_head = progress_op(&uuid(12), id, &uuid(200), &[uuid(10)], remote_cfi, 400);
        null_head["value"]["cfi"] = Value::Null;
        vec![
            book_op(&uuid(1), id, &[], Some(book_value(meta))),
            progress_op(&uuid(10), id, &uuid(200), &[], LOCAL_CFI, 400),
            progress_op(&uuid(11), id, &uuid(200), &[uuid(10)], remote_cfi, 400),
            null_head,
            progress_op(&uuid(13), id, &uuid(201), &[], LOCAL_CFI, WPM),
            progress_op(&uuid(14), id, &uuid(202), &[], "epubcfi(/6/8)", 500),
        ]
    }

    fn adopt_document(id: &str, operations: Vec<Value>) -> Value {
        let book_key = format!("{id}/book");
        let local_key = format!("{id}/progress/{}", uuid(201));
        document(
            operations,
            observed_map(&[(&book_key, &uuid(1)), (&local_key, &uuid(13))]),
        )
    }

    fn adopt_case_on(connection: Connection) -> AdoptCase {
        let bytes = b"resume publication".to_vec();
        let id = book_id(&bytes);
        let meta = metadata(&id, "Title", "a.epub");
        let local_state = reading_state(
            &id,
            Some(LOCAL_CFI),
            WPM,
            vec![highlight(&uuid(100), "Kept note")],
        );
        insert_book(&connection, &meta, false);
        insert_content_present(&connection, &id, &bytes);
        insert_state(&connection, &local_state);
        clear_outbox(&connection);
        set_document(
            &connection,
            REVISION,
            &adopt_document(&id, adopt_operations(&id, &meta, REMOTE_CFI)),
        );
        let registry = BookLeaseRegistry::new();
        let window = main_window();
        let lease_id = acquire_mutation(&registry, &window, &id);
        AdoptCase {
            connection,
            registry,
            window,
            lease_id,
            content_length: bytes.len() as i64,
            id,
            meta,
            local_state,
        }
    }

    fn adopt_case() -> AdoptCase {
        adopt_case_on(open_db())
    }

    /// The adopt fixture as a v2 journal whose selected head carries `remote`.
    fn adopt_case_with_fraction(
        local: Option<f64>,
        remote: Option<f64>,
    ) -> (AdoptCase, AdoptRequest) {
        let mut case = adopt_case();
        case.local_state.fraction = local;
        insert_state_payload(&case.connection, &case.local_state);
        clear_outbox(&case.connection);
        let mut operations = adopt_operations(&case.id, &case.meta, REMOTE_CFI);
        for operation in &mut operations {
            if operation["kind"] == "progress" {
                operation["value"]["fraction"] = match remote {
                    Some(fraction) if operation["id"] == uuid(11).as_str() => json!(fraction),
                    _ => Value::Null,
                };
            } else {
                operation["value"] = json!({
                    "title": case.meta.title, "author": case.meta.author,
                    "filename": case.meta.filename, "subtitle": null, "titleSort": "",
                    "authors": [], "published": null, "series": null, "seriesIndex": null,
                    "publisher": null, "language": null, "isbn10": null, "isbn13": null,
                    "subjects": [], "pages": null
                });
            }
        }
        let mut document = adopt_document(&case.id, operations);
        document["journal"]["version"] = json!(2);
        set_document(&case.connection, REVISION, &document);
        let request = case.request();
        (case, request)
    }

    fn insert_state_payload(connection: &Connection, state: &ReadingState) {
        connection
            .execute(
                "UPDATE reading_states SET payload=?1 WHERE book_id=?2",
                params![encode(state).unwrap(), &state.id],
            )
            .unwrap();
    }

    #[test]
    fn adoption_takes_the_fraction_of_the_adopted_progress_or_removes_it() {
        for (local, remote) in [(Some(0.2), Some(0.7)), (Some(0.2), None), (None, Some(0.7))] {
            let (mut case, request) = adopt_case_with_fraction(local, remote);
            assert_eq!(
                case.adopt(request).unwrap(),
                Outcome::Applied {
                    revision: REVISION + 1
                }
            );
            assert_eq!(stored_state(&case.connection, &case.id).fraction, remote);
        }
    }

    #[test]
    fn states_differing_only_in_fraction_do_not_match() {
        let base = reading_state(&book_id(b"fraction"), Some(LOCAL_CFI), WPM, vec![]);
        let mut read = base.clone();
        read.fraction = Some(0.5);
        let mut further = base.clone();
        further.fraction = Some(0.6);
        for (actual, expected) in [(&base, &read), (&read, &base), (&read, &further)] {
            assert!(matches!(
                reading_states_match(Some(actual), Some(expected)),
                Ok(false)
            ));
        }
        assert!(matches!(
            reading_states_match(Some(&read), Some(&read)),
            Ok(true)
        ));
    }

    #[test]
    fn live_projection_defers_a_next_state_that_changes_the_fraction() {
        let mut case = live_case();
        let mut request = case.request();
        let mut next = case.next_state.clone();
        next.fraction = Some(0.5);
        request.next_state = Some(Some(next));
        let before = snapshot(&case.connection);
        let result =
            apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                .unwrap();
        assert_eq!(
            result.outcome,
            Outcome::Deferred {
                reason: DeferredReason::LocalDivergence
            }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    fn assert_adopted_only_cfi(case: &AdoptCase, before: &Snapshot) {
        let after = snapshot(&case.connection);
        assert_eq!(after.books, before.books);
        assert_eq!(after.content, before.content);
        assert_eq!(after.document, before.document);
        assert_eq!(after.revision, REVISION + 1);
        let mut wanted = case.local_state.clone();
        wanted.cfi = Some(REMOTE_CFI.to_owned());
        assert_eq!(stored_state(&case.connection, &case.id), wanted);
        assert_eq!(after.outbox.len(), 1);
        assert_eq!(after.outbox[0].1, "state");
        assert_eq!(after.outbox[0].2, case.id);
        assert_eq!(after.outbox[0].3, after.states[0].1);
    }

    #[test]
    fn adoption_copies_only_the_cfi_and_keeps_the_snapshot_for_capture() {
        let mut case = adopt_case();
        let before = snapshot(&case.connection);
        let request = case.request();
        assert_eq!(
            case.adopt(request.clone()).unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        assert_adopted_only_cfi(&case, &before);

        // The same confirmation is now stale and is never replayed.
        let adopted = snapshot(&case.connection);
        assert_eq!(
            case.adopt(request).unwrap(),
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert_eq!(snapshot(&case.connection), adopted);
    }

    #[test]
    fn adoption_of_the_current_cfi_is_unchanged_without_staging() {
        let mut case = adopt_case();
        let operations = adopt_operations(&case.id, &case.meta, LOCAL_CFI);
        set_document(
            &case.connection,
            REVISION,
            &adopt_document(&case.id, operations),
        );
        let before = snapshot(&case.connection);
        let mut request = case.request();
        request.cfi = LOCAL_CFI.to_owned();
        assert_eq!(
            case.adopt(request).unwrap(),
            Outcome::Unchanged { revision: REVISION }
        );
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn adoption_into_canonical_absent_state_uses_the_default_pace() {
        let mut case = adopt_case();
        case.connection
            .execute("DELETE FROM reading_states", [])
            .unwrap();
        clear_outbox(&case.connection);
        let mut request = case.request();
        request.expected.state = None;
        assert_eq!(
            case.adopt(request).unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        assert_eq!(
            stored_state(&case.connection, &case.id),
            reading_state(&case.id, Some(REMOTE_CFI), 225, vec![])
        );
        assert_eq!(snapshot(&case.connection).outbox.len(), 1);
    }

    #[test]
    fn adoption_refuses_changed_or_ineligible_facts_without_writes() {
        type Arrange = fn(&mut AdoptCase, &mut AdoptRequest);
        fn refused(reason: RefusedReason) -> Outcome {
            Outcome::Refused { reason }
        }
        fn deferred(reason: DeferredReason) -> Outcome {
            Outcome::Deferred { reason }
        }
        fn sql(case: &AdoptCase, statement: &str) {
            case.connection.execute_batch(statement).unwrap();
            clear_outbox(&case.connection);
        }
        fn replace_operations(case: &AdoptCase, operations: Vec<Value>) {
            set_document(
                &case.connection,
                REVISION,
                &adopt_document(&case.id, operations),
            );
        }
        fn push_operation(case: &AdoptCase, operation: Value) {
            let mut operations = adopt_operations(&case.id, &case.meta, REMOTE_CFI);
            operations.push(operation);
            replace_operations(case, operations);
        }

        let table: Vec<(&str, Arrange, Outcome)> = vec![
            (
                "revision",
                |_, request| request.revision -= 1,
                refused(RefusedReason::StaleReview),
            ),
            (
                "pending capture",
                |case, _| {
                    case.connection
                        .execute_batch("UPDATE books SET title='Edited'")
                        .unwrap()
                },
                deferred(DeferredReason::PendingCapture),
            ),
            (
                "local cfi",
                |case, _| {
                    sql(
                        case,
                        "UPDATE reading_states SET payload=replace(payload,'/1:0','/1:1')",
                    )
                },
                deferred(DeferredReason::LocalDivergence),
            ),
            (
                "content generation",
                |case, _| sql(case, "UPDATE publication_content SET generation=2"),
                deferred(DeferredReason::LocalDivergence),
            ),
            (
                "content evicted after review",
                |case, _| {
                    sql(
                        case,
                        "UPDATE publication_content
                         SET status='absent',data=NULL,byte_length=NULL",
                    )
                },
                deferred(DeferredReason::LocalDivergence),
            ),
            (
                "content absent",
                |case, request| {
                    sql(
                        case,
                        "UPDATE publication_content
                         SET status='absent',data=NULL,byte_length=NULL",
                    );
                    request.expected.content = Some(Availability::Absent { generation: 1 });
                },
                refused(RefusedReason::ContentAbsent),
            ),
            (
                "visibility changed after review",
                |case, _| sql(case, "UPDATE books SET removed=1"),
                deferred(DeferredReason::LocalDivergence),
            ),
            (
                "removed",
                |case, request| {
                    sql(case, "UPDATE books SET removed=1");
                    request.expected.removed = true;
                },
                refused(RefusedReason::Removed),
            ),
            (
                "unprojected tombstone",
                |case, _| push_operation(case, book_op(&uuid(20), &case.id, &[uuid(1)], None)),
                refused(RefusedReason::Removed),
            ),
            (
                "book conflict",
                |case, _| {
                    let value = Some(book_value(&case.meta));
                    push_operation(case, book_op(&uuid(20), &case.id, &[], value))
                },
                refused(RefusedReason::BookConflict),
            ),
            (
                "unknown publication",
                |case, request| {
                    sql(
                        case,
                        "DELETE FROM reading_states;
                         DELETE FROM publication_content;
                         DELETE FROM books",
                    );
                    request.expected = Expected {
                        metadata: None,
                        state: None,
                        content: None,
                        removed: false,
                    };
                },
                refused(RefusedReason::ContentAbsent),
            ),
            (
                "device head advanced",
                |case, _| {
                    let operation = progress_op(
                        &uuid(20),
                        &case.id,
                        &uuid(200),
                        &[uuid(11)],
                        REMOTE_CFI,
                        400,
                    );
                    push_operation(case, operation)
                },
                refused(RefusedReason::StaleReview),
            ),
            (
                "partial device head set",
                |_, request| request.device_heads = vec![uuid(11)],
                refused(RefusedReason::StaleReview),
            ),
            (
                "unknown device",
                |_, request| {
                    request.device_id = uuid(299);
                    request.device_heads = vec![];
                },
                refused(RefusedReason::InvalidSelection),
            ),
            (
                "superseded progress",
                |_, request| request.progress_id = uuid(10),
                refused(RefusedReason::InvalidSelection),
            ),
            (
                "other device progress",
                |_, request| request.progress_id = uuid(14),
                refused(RefusedReason::InvalidSelection),
            ),
            (
                "null locator head",
                |_, request| request.progress_id = uuid(12),
                refused(RefusedReason::InvalidSelection),
            ),
            (
                "locator differs from the stored one",
                |_, request| request.cfi = "epubcfi(/6/8)".to_owned(),
                refused(RefusedReason::InvalidSelection),
            ),
            (
                "stored locator is malformed",
                |case, request| {
                    let operations = adopt_operations(&case.id, &case.meta, "epubcfi(/6/4!/)");
                    replace_operations(case, operations);
                    request.cfi = "epubcfi(/6/4!/)".to_owned();
                },
                refused(RefusedReason::InvalidLocator),
            ),
            (
                "revision exhausted",
                |case, request| {
                    case.connection
                        .execute("UPDATE sync_document SET revision=?1", [MAX_SAFE_REVISION])
                        .unwrap();
                    request.revision = MAX_SAFE_REVISION;
                },
                refused(RefusedReason::JournalLimit),
            ),
            (
                "too many device heads",
                |_, request| request.device_heads = (0..129).map(|n| uuid(500 + n)).collect(),
                refused(RefusedReason::JournalLimit),
            ),
        ];
        for (name, arrange, expected) in table {
            let mut case = adopt_case();
            let mut request = case.request();
            arrange(&mut case, &mut request);
            let before = snapshot(&case.connection);
            assert_eq!(case.adopt(request).unwrap(), expected, "{name}");
            assert_eq!(snapshot(&case.connection), before, "{name}");
        }
    }

    #[test]
    fn adoption_validates_caller_structure_and_lease_before_mutation() {
        type Mutate = fn(&mut AdoptRequest);
        let mut case = adopt_case();
        let before = snapshot(&case.connection);
        let malformed: [Mutate; 8] = [
            |request| request.book_id = "nope".to_owned(),
            |request| request.revision = -1,
            |request| request.device_id = "nope".to_owned(),
            |request| request.progress_id = "nope".to_owned(),
            |request| request.device_heads = vec!["nope".to_owned()],
            |request| request.device_heads = vec![uuid(11), uuid(11)],
            |request| request.cfi = "x".repeat(8193),
            |request| request.lease_id = uuid(999),
        ];
        for mutate in malformed {
            let mut request = case.request();
            mutate(&mut request);
            let error = case.adopt(request).expect_err("must be rejected");
            assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        }
        let request = case.request();
        let untrusted = WindowId::from_parts("main", Some("https://example.invalid/"));
        let error = adopt_sync_resume(
            &mut case.connection,
            &case.registry,
            &untrusted,
            request.clone(),
        )
        .expect_err("untrusted caller");
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);

        // An active reader defers lease admission and its token cannot adopt.
        case.registry
            .release(&case.window, &case.id, &case.lease_id)
            .unwrap();
        let LeaseReply::Acquired { lease_id } = case
            .registry
            .acquire(&case.window, &case.id, LeaseMode::Reader)
            .unwrap()
        else {
            panic!("reader lease unexpectedly deferred");
        };
        assert!(matches!(
            case.registry
                .acquire(&case.window, &case.id, LeaseMode::Mutation)
                .unwrap(),
            LeaseReply::Deferred { .. }
        ));
        for stale in [request.lease_id.clone(), lease_id] {
            let mut request = request.clone();
            request.lease_id = stale;
            let error = case.adopt(request).expect_err("no mutation lease");
            assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        }
        assert_eq!(snapshot(&case.connection), before);
    }

    #[test]
    fn adoption_reports_contention_and_rolls_back_injected_failure() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut case = adopt_case_on(open_db_at(&path));
        case.connection
            .busy_timeout(std::time::Duration::ZERO)
            .unwrap();
        let before = snapshot(&case.connection);
        let request = case.request();
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE").unwrap();
        assert_eq!(
            case.adopt(request.clone()).unwrap(),
            Outcome::Deferred {
                reason: DeferredReason::Contention
            }
        );
        blocker.execute_batch("ROLLBACK").unwrap();
        assert_eq!(snapshot(&case.connection), before);

        // Fires after the CFI write, its staged snapshot and the revision bump.
        case.connection
            .execute_batch(
                "CREATE TRIGGER reject_adoption AFTER UPDATE ON sync_document
                 BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .unwrap();
        let error = case
            .adopt(request.clone())
            .expect_err("injected failure must not report applied");
        assert_eq!(error.code, SyncErrorCode::StorageError);
        drop(case.connection);
        case.connection = Connection::open(&path).unwrap();
        assert_eq!(snapshot(&case.connection), before);
        case.connection
            .execute_batch("DROP TRIGGER reject_adoption")
            .unwrap();
        assert_eq!(
            case.adopt(request).unwrap(),
            Outcome::Applied {
                revision: REVISION + 1
            }
        );
        assert_adopted_only_cfi(&case, &before);
    }

    #[test]
    fn adoption_request_deserializes_camel_case_and_rejects_caller_validity_claims() {
        let id = book_id(b"resume serde");
        let mut input = json!({
            "bookId": id,
            "revision": 7,
            "expected": { "metadata": null, "state": null, "content": null, "removed": false },
            "leaseId": uuid(1),
            "deviceId": uuid(2),
            "progressId": uuid(3),
            "deviceHeads": [uuid(3)],
            "cfi": REMOTE_CFI
        });
        let request: AdoptRequest = serde_json::from_value(input.clone()).unwrap();
        assert_eq!(request.device_heads, vec![uuid(3)]);
        input["valid"] = json!(true);
        assert!(serde_json::from_value::<AdoptRequest>(input).is_err());
    }

    #[test]
    fn cfi_syntax_accepts_points_and_three_part_ranges_only() {
        for valid in [
            "epubcfi(/6/4)",
            "epubcfi(/6/4!/4/2/1:0)",
            "epubcfi(/6/4[chap^]01]!/4/2/1:12)",
            "epubcfi(/6/4!/4/2,/1:0,/3:5)",
            "epubcfi(/6/4!/4/2,,/1:5)",
        ] {
            assert!(is_valid_cfi_syntax(valid), "{valid}");
        }
        for invalid in [
            "",
            "/6/4",
            "epubcfi()",
            "epubcfi(/6/4",
            "epubcfi(/6/4) extra",
            "epubcfi(/6/4!/)",
            "epubcfi(/06/4)",
            "epubcfi(/0)",
            "epubcfi(/6/4!4)",
            "epubcfi(/6/4!/4/2/1:)",
            "epubcfi(/6/4!/4/2/1:01)",
            "epubcfi(/6/4!/4/2/1:0/2)",
            "epubcfi(/6/4[unclosed!/4/2)",
            "epubcfi(/6/4[a(b)]!/4)",
            "epubcfi(/6/4^)",
            "epubcfi(/6/4,/2)",
            "epubcfi(/6/4!/4/2/1,:0,:10)",
            "epubcfi(/6/4!/4/2/1,,:10)",
            "epubcfi(/6/4,,)",
            "epubcfi(,/2,/4)",
            "epubcfi(/6/4,/2,/4,/6)",
            "epubcfi(/6/99999999999999999999)",
        ] {
            assert!(!is_valid_cfi_syntax(invalid), "{invalid}");
        }
        let oversized = format!("epubcfi(/6/4[{}])", "a".repeat(8192));
        assert!(!is_valid_cfi_syntax(&oversized));
    }

    // ---- Journal format v2 ------------------------------------------------

    /// Written by the TypeScript encoder; `src/lib/sync/journal.test.ts` asserts
    /// `encodeJournal` still produces exactly these bytes, so the two languages
    /// cannot drift apart silently.
    const JOURNAL_V2_FIXTURE: &str = include_str!("journal_v2_fixture.json");

    fn v2_fixture() -> (String, Value) {
        let fixture: Value = serde_json::from_str(JOURNAL_V2_FIXTURE).unwrap();
        let book_id = fixture["bookId"].as_str().unwrap().to_owned();
        let journal = serde_json::from_str(fixture["encoded"].as_str().unwrap()).unwrap();
        (book_id, journal)
    }

    fn v2_stored_document(journal: &Value) -> String {
        json!({
            "version": 1,
            "deviceId": uuid(999),
            "journal": journal,
            "observed": {}
        })
        .to_string()
    }

    fn is_corrupt(journal: &Value) -> bool {
        matches!(
            parse_document(Some(&v2_stored_document(journal))),
            Err(DocumentParseError::Corrupt)
        )
    }

    fn op_value(journal: &mut Value, index: usize) -> &mut Map<String, Value> {
        journal["operations"][index]["value"]
            .as_object_mut()
            .unwrap()
    }

    #[test]
    fn journal_v2_document_written_by_the_typescript_encoder_parses() {
        let (id, journal) = v2_fixture();
        let Ok(parsed) = parse_document(Some(&v2_stored_document(&journal))) else {
            panic!("the shared v2 fixture must parse");
        };
        let kinds: Vec<StoredKind> = parsed.operations.iter().map(|op| op.kind).collect();
        assert_eq!(
            kinds,
            [
                StoredKind::Book,
                StoredKind::Highlight,
                StoredKind::Progress,
                StoredKind::Finished
            ]
        );
        assert!(parsed.heads.contains_key(&format!("{id}/finished")));
        // Only the four-field catalog record is materialized from a v2 book.
        let book = parse_book_payload(parsed.operations[0].value.as_ref().unwrap(), &id)
            .unwrap()
            .unwrap();
        assert_eq!(
            book,
            BookMetadata {
                id,
                title: "Il nome della rosa".into(),
                author: "Umberto Eco".into(),
                filename: "rosa.epub".into(),
            }
        );
    }

    #[test]
    fn journal_v2_with_sources_and_a_merge_operation_decodes_and_reencodes_unchanged() {
        let fixture: Value = serde_json::from_str(JOURNAL_V2_FIXTURE).unwrap();
        let encoded = fixture["withSources"].as_str().unwrap();
        let journal: Value = serde_json::from_str(encoded).unwrap();
        assert_eq!(serde_json::to_string(&journal).unwrap(), encoded);
        let operations = journal["operations"].as_array().unwrap();
        let merges: Vec<&Value> = operations
            .iter()
            .filter(|op| op["parents"].as_array().unwrap().len() == 2)
            .collect();
        assert_eq!(merges.len(), 1);
        assert_eq!(merges[0]["value"]["sources"].as_array().unwrap().len(), 3);
        assert!(
            operations
                .iter()
                .filter(|op| op["kind"] == "book")
                .all(|op| op["value"].get("sources").is_some()),
            "every book value of this fixture still carries sources"
        );

        let Ok(parsed) = parse_document(Some(&v2_stored_document(&journal))) else {
            panic!("a merged v2 journal must parse");
        };
        let id = fixture["bookId"].as_str().unwrap();
        assert_eq!(parsed.operations.len(), operations.len());
        assert_eq!(
            parsed.heads[&format!("{id}/book")].len(),
            1,
            "the merge is the only book head"
        );
        // The key is ignored: the materialized record is the four catalog fields.
        let head = &parsed.heads[&format!("{id}/book")][0];
        let book = parse_book_payload(parsed.operations[*head].value.as_ref().unwrap(), id)
            .unwrap()
            .unwrap();
        assert_eq!(book.title, "Il nome della rosa");
        assert_eq!(book.filename, "rosa.epub");
    }

    #[test]
    fn a_v2_book_value_with_or_without_sources_is_the_same_v2_shape() {
        let (id, journal) = v2_fixture();
        let without = &journal["operations"][0]["value"];
        assert!(
            without.get("sources").is_none(),
            "the fixture omits sources"
        );
        let mut with = without.clone();
        with["sources"] = json!([{"path": "a.epub", "revision": "r", "size": 1}]);
        assert_eq!(
            parse_book_payload(without, &id).unwrap(),
            parse_book_payload(&with, &id).unwrap()
        );
        // Either form is refused in a v1 journal, and v1's three keys in a v2 one.
        for value in [without, &with] {
            let mut v1 = journal.clone();
            v1["version"] = json!(1);
            v1["operations"] = json!([{ "kind": "book", "value": value, "bookId": id,
                "id": uuid(1), "parents": [] }]);
            assert!(is_corrupt(&v1), "v2 value in a v1 journal");
        }
    }

    #[test]
    fn journal_v1_documents_keep_parsing_with_their_exact_shapes() {
        let id = "a".repeat(64);
        let meta = metadata(&id, "Title", "a.epub");
        let operations = vec![
            book_op(&uuid(1), &id, &[], Some(book_value(&meta))),
            progress_op(&uuid(2), &id, &uuid(50), &[], CFI, WPM),
        ];
        let doc = document(operations, BTreeMap::new());
        assert!(parse_document(Some(&doc.to_string())).is_ok());

        // A v1 journal never carries v2 shapes or the finished kind.
        let (_, v2) = v2_fixture();
        for (label, index) in [("v2 book value", 0), ("finished kind", 3)] {
            let mut journal = v2.clone();
            journal["version"] = json!(1);
            journal["operations"] = json!([v2["operations"][index].clone()]);
            assert!(is_corrupt(&journal), "{label} in a v1 journal");
        }
        let mut v1_values_in_v2 = doc["journal"].clone();
        v1_values_in_v2["version"] = json!(2);
        assert!(is_corrupt(&v1_values_in_v2), "3-key values in a v2 journal");
    }

    #[test]
    fn journal_versions_other_than_one_and_two_are_corrupt() {
        let (_, mut journal) = v2_fixture();
        for version in [json!(0), json!(3), json!("2"), Value::Null] {
            journal["version"] = version;
            assert!(is_corrupt(&journal));
        }
    }

    #[test]
    fn malformed_journal_v2_shapes_are_corrupt() {
        let (_, journal) = v2_fixture();
        assert!(!is_corrupt(&journal));
        let long = "x".repeat(1025);
        let many = |n: usize, item: Value| Value::Array(vec![item; n]);
        let cases: Vec<(&str, Box<dyn Fn(&mut Value)>)> = vec![
            (
                "missing book key",
                Box::new(|j| {
                    op_value(j, 0).remove("pages");
                }),
            ),
            (
                "extra book key",
                Box::new(|j| {
                    op_value(j, 0).insert("extra".into(), json!(1));
                }),
            ),
            (
                "titleSort type",
                Box::new(|j| {
                    op_value(j, 0)["titleSort"] = json!(5);
                }),
            ),
            (
                "subtitle type",
                Box::new(|j| {
                    op_value(j, 0)["subtitle"] = json!(5);
                }),
            ),
            (
                "isbn10 length",
                Box::new(|j| {
                    op_value(j, 0)["isbn10"] = json!("12345678901");
                }),
            ),
            (
                "isbn10 lowercase x",
                Box::new(|j| {
                    op_value(j, 0)["isbn10"] = json!("123456789x");
                }),
            ),
            (
                "isbn13 digits",
                Box::new(|j| {
                    op_value(j, 0)["isbn13"] = json!("123456789012X");
                }),
            ),
            (
                "published month",
                Box::new(|j| {
                    op_value(j, 0)["published"] = json!("1980-1");
                }),
            ),
            (
                "published compact",
                Box::new(|j| {
                    op_value(j, 0)["published"] = json!("19800101");
                }),
            ),
            (
                "published four parts",
                Box::new(|j| {
                    op_value(j, 0)["published"] = json!("1980-01-01-01");
                }),
            ),
            (
                "series type",
                Box::new(|j| {
                    op_value(j, 0)["series"] = json!(5);
                }),
            ),
            (
                "language bytes",
                Box::new(move |j| {
                    op_value(j, 0)["language"] = json!("x".repeat(1025));
                }),
            ),
            (
                "seriesIndex range",
                Box::new(|j| {
                    op_value(j, 0)["seriesIndex"] = json!(2_000_000.0);
                }),
            ),
            (
                "seriesIndex type",
                Box::new(|j| {
                    op_value(j, 0)["seriesIndex"] = json!("1");
                }),
            ),
            (
                "pages negative",
                Box::new(|j| {
                    op_value(j, 0)["pages"] = json!(-1);
                }),
            ),
            (
                "pages fraction",
                Box::new(|j| {
                    op_value(j, 0)["pages"] = json!(1.5);
                }),
            ),
            (
                "pages bound",
                Box::new(|j| {
                    op_value(j, 0)["pages"] = json!(10_000_001);
                }),
            ),
            (
                "authors count",
                Box::new(move |j| {
                    op_value(j, 0)["authors"] = many(33, json!({"name":"a","sort":"a"}));
                }),
            ),
            (
                "author extra key",
                Box::new(|j| {
                    op_value(j, 0)["authors"] = json!([{"name":"a","sort":"a","x":1}]);
                }),
            ),
            (
                "author name type",
                Box::new(|j| {
                    op_value(j, 0)["authors"] = json!([{"name":1,"sort":"a"}]);
                }),
            ),
            (
                "subjects type",
                Box::new(|j| {
                    op_value(j, 0)["subjects"] = json!([1]);
                }),
            ),
            (
                "subjects bytes",
                Box::new(move |j| {
                    op_value(j, 0)["subjects"] = json!([long.clone()]);
                }),
            ),
            (
                "book value not an object",
                Box::new(|j| {
                    j["operations"][0]["value"] = json!("x");
                }),
            ),
            (
                "progress without fraction",
                Box::new(|j| {
                    op_value(j, 2).remove("fraction");
                }),
            ),
            (
                "progress fraction above one",
                Box::new(|j| {
                    op_value(j, 2)["fraction"] = json!(1.5);
                }),
            ),
            (
                "progress fraction negative",
                Box::new(|j| {
                    op_value(j, 2)["fraction"] = json!(-0.1);
                }),
            ),
            (
                "progress fraction four decimals",
                Box::new(|j| {
                    op_value(j, 2)["fraction"] = json!(0.4251);
                }),
            ),
            (
                "progress fraction string",
                Box::new(|j| {
                    op_value(j, 2)["fraction"] = json!("0.5");
                }),
            ),
            (
                "progress extra key",
                Box::new(|j| {
                    op_value(j, 2).insert("extra".into(), json!(1));
                }),
            ),
            (
                "finished empty",
                Box::new(|j| {
                    op_value(j, 3)["finishedAt"] = json!("");
                }),
            ),
            (
                "finished too long",
                Box::new(|j| {
                    op_value(j, 3)["finishedAt"] = json!("x".repeat(65));
                }),
            ),
            (
                "finished type",
                Box::new(|j| {
                    op_value(j, 3)["finishedAt"] = json!(5);
                }),
            ),
            (
                "finished missing field",
                Box::new(|j| {
                    op_value(j, 3).clear();
                }),
            ),
            (
                "finished extra key",
                Box::new(|j| {
                    op_value(j, 3).insert("extra".into(), json!(1));
                }),
            ),
            (
                "finished string value",
                Box::new(|j| {
                    j["operations"][3]["value"] = json!("done");
                }),
            ),
            (
                "finished device id",
                Box::new(|j| {
                    j["operations"][3]["deviceId"] = json!(uuid(50));
                }),
            ),
            (
                "finished missing book id",
                Box::new(|j| {
                    j["operations"][3].as_object_mut().unwrap().remove("bookId");
                }),
            ),
            (
                "finished parent of another entity",
                Box::new(|j| {
                    j["operations"][3]["parents"] = json!([uuid(1)]);
                }),
            ),
            (
                "unknown kind",
                Box::new(|j| {
                    j["operations"][3]["kind"] = json!("archived");
                }),
            ),
        ];
        for (label, mutate) in cases {
            let mut mutated = journal.clone();
            mutate(&mut mutated);
            assert!(is_corrupt(&mutated), "{label}");
        }
    }

    #[test]
    fn well_formed_journal_v2_variants_are_accepted() {
        let (id, journal) = v2_fixture();
        let variants: Vec<(&str, Box<dyn Fn(&mut Value)>)> = vec![
            (
                "finished tombstone",
                Box::new(|j| j["operations"][3]["value"] = Value::Null),
            ),
            (
                "null fraction",
                Box::new(|j| {
                    op_value(j, 2)["fraction"] = Value::Null;
                }),
            ),
            (
                "whole fraction",
                Box::new(|j| {
                    op_value(j, 2)["fraction"] = json!(1);
                }),
            ),
            (
                "year-month date",
                Box::new(|j| {
                    op_value(j, 0)["published"] = json!("1980-05");
                }),
            ),
            (
                "full date",
                Box::new(|j| {
                    op_value(j, 0)["published"] = json!("1980-05-17");
                }),
            ),
            (
                "x check digit",
                Box::new(|j| {
                    op_value(j, 0)["isbn10"] = json!("080442957X");
                }),
            ),
            (
                "all optional fields null",
                Box::new(|j| {
                    for key in [
                        "subtitle",
                        "published",
                        "series",
                        "seriesIndex",
                        "publisher",
                        "language",
                        "isbn10",
                        "isbn13",
                        "pages",
                    ] {
                        op_value(j, 0)[key] = Value::Null;
                    }
                    op_value(j, 0)["authors"] = json!([]);
                    op_value(j, 0)["subjects"] = json!([]);
                }),
            ),
            // `sources` is ignored when present: a development build wrote it,
            // nothing writes it now, and its contents are never validated.
            (
                "sources key with an empty list",
                Box::new(|j| {
                    op_value(j, 0).insert("sources".into(), json!([]));
                }),
            ),
            (
                "sources key with entries a validator would refuse",
                Box::new(|j| {
                    op_value(j, 0).insert(
                        "sources".into(),
                        json!([{"path":"../a","revision":"","size":-1,"x":1}]),
                    );
                }),
            ),
            (
                "sources key of any type",
                Box::new(|j| {
                    op_value(j, 0).insert("sources".into(), json!("not a list"));
                }),
            ),
        ];
        for (label, mutate) in variants {
            let mut mutated = journal.clone();
            mutate(&mut mutated);
            assert!(
                parse_document(Some(&v2_stored_document(&mutated))).is_ok(),
                "{label}"
            );
        }
        assert!(!id.is_empty());
    }

    #[test]
    fn a_finished_operation_in_a_v2_journal_changes_no_local_row_and_is_not_an_error() {
        // The same remote change is applied from a v1 journal and from a v2
        // journal that also carries a finished marker: the outcome and every
        // local row must be identical.
        let (_, fixture) = v2_fixture();
        let enriched = fixture["operations"][0]["value"].clone();
        let run = |as_v2: bool| {
            let mut case = live_case();
            if as_v2 {
                let mut doc = case.document.clone();
                doc["journal"]["version"] = json!(2);
                for op in doc["journal"]["operations"].as_array_mut().unwrap() {
                    if op["kind"] == "book" && op["value"].is_object() {
                        let mut value = enriched.clone();
                        for key in ["title", "author", "filename"] {
                            value[key] = op["value"][key].clone();
                        }
                        op["value"] = value;
                    }
                }
                doc["journal"]["operations"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({
                        "id": uuid(60),
                        "kind": "finished",
                        "bookId": case.id,
                        "parents": [],
                        "value": { "finishedAt": "2026-12-18T10:00:00Z" }
                    }));
                set_document(&case.connection, REVISION, &doc);
            }
            let request = case.request();
            let result =
                apply_sync_publication(&mut case.connection, &case.registry, &case.window, request)
                    .unwrap();
            (result.outcome, snapshot(&case.connection))
        };
        let (v1_outcome, v1_rows) = run(false);
        let (v2_outcome, v2_rows) = run(true);
        assert!(matches!(v1_outcome, Outcome::Applied { .. }));
        assert_eq!(v2_outcome, v1_outcome);
        assert_eq!(v2_rows.books, v1_rows.books);
        assert_eq!(v2_rows.content, v1_rows.content);
        assert_eq!(v2_rows.states, v1_rows.states);
        assert_eq!(v2_rows.outbox, v1_rows.outbox);
    }
}
