/* SPDX-License-Identifier: MPL-2.0 */
//! Transactional content schema v2 migration.
//!
//! Version 1 stored publication bytes inside `books.data`. Version 2 separates
//! catalog metadata (`books`, including global visibility) from explicit content
//! availability (`publication_content`) and provider-scoped recoverability
//! evidence (`content_recoverability`). Migration runs in one `IMMEDIATE`
//! transaction so an interrupted or failed upgrade leaves the readable v1
//! schema untouched and a later run migrates the retained rows.

use crate::library_store::{BookMetadata, MAX_BOOK_BYTES};
use crate::reading_store::validate_id;
use crate::sync_provider::{
    content_scope_admits_evidence, content_verification_scope, ContentVerificationScope,
    Verification,
};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fmt;

const SCHEMA_VERSION: i64 = 2;
const TRIGGER_MARKER: &str = "-- LATEST_TRIGGERS_MARKER";
/// Upper bound for generations crossing IPC as JavaScript safe integers.
const MAX_SAFE_GENERATION: i64 = (1_i64 << 53) - 1;

const CONTENT_STATE_SELECT: &str = "SELECT generation, status, origin, byte_length
     FROM publication_content WHERE book_id = ?1";
const EXPECTED_CONTENT_SELECT: &str = "SELECT generation, status, byte_length
     FROM publication_content WHERE book_id = ?1";
const BOOK_RECORD_SELECT: &str =
    "SELECT id, title, author, filename, removed FROM books WHERE id = ?1";
const EVIDENCE_SELECT: &str =
    "SELECT evidence_id, configuration_id, verification_epoch, fingerprint, byte_length
     FROM content_recoverability WHERE book_id = ?1";

const DROP_SYNC_TRIGGERS: &str = "
DROP TRIGGER IF EXISTS sync_book_insert;
DROP TRIGGER IF EXISTS sync_book_update;
DROP TRIGGER IF EXISTS sync_state_insert;
DROP TRIGGER IF EXISTS sync_state_update;
";

// The existing version-1 seed, guarded so an already-seeded or acknowledged
// library is never reseeded. `INSERT OR IGNORE` also preserves an already
// pending outbox row instead of replacing it if prerequisites were created late.
const SEED_VERSION_ONE: &str = "
INSERT OR IGNORE INTO sync_outbox(kind, book_id, payload, captured_at)
SELECT 'book', id, json_object('id',id,'title',title,'author',author,'filename',filename),
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM books WHERE NOT EXISTS (SELECT 1 FROM sync_migrations WHERE version=1);
INSERT OR IGNORE INTO sync_outbox(kind, book_id, payload, captured_at)
SELECT 'state', book_id, payload, strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM reading_states WHERE NOT EXISTS (SELECT 1 FROM sync_migrations WHERE version=1);
INSERT OR IGNORE INTO sync_migrations(version) VALUES (1);
";

/// Typed migration failure for the content schema v2 transaction.
///
/// Display messages are fixed and never interpolate SQL, paths or publication
/// text. The SQLite source remains available through [`std::error::Error::source`].
#[derive(Debug)]
pub(crate) enum MigrationError {
    Sqlite(rusqlite::Error),
    CorruptPublication(PublicationDefect),
    InvalidSchema,
}

impl fmt::Display for MigrationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sqlite(_) => formatter.write_str("Content storage migration failed"),
            Self::CorruptPublication(defect) => formatter.write_str(match defect {
                PublicationDefect::Unreadable => "Stored publication content is unreadable",
                PublicationDefect::Size => "Stored publication content has an invalid size",
                PublicationDefect::Fingerprint => {
                    "Stored publication content does not match its identity"
                }
            }),
            Self::InvalidSchema => formatter.write_str("Content schema definition is invalid"),
        }
    }
}

impl std::error::Error for MigrationError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Sqlite(error) => Some(error),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for MigrationError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Sqlite(error)
    }
}

impl From<MigrationError> for rusqlite::Error {
    fn from(error: MigrationError) -> Self {
        match error {
            MigrationError::Sqlite(error) => error,
            other => rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ERROR),
                Some(other.to_string()),
            ),
        }
    }
}

/// Catalog metadata of one version-1 row. Publication bytes are deliberately
/// absent: the copy loads them one book at a time.
struct LegacyBook {
    id: String,
    title: String,
    author: String,
    filename: String,
}

/// Why a retained publication could not be carried into version 2.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PublicationDefect {
    /// The column does not hold bytes.
    Unreadable,
    /// Empty, or larger than the publication limit.
    Size,
    /// The bytes do not hash to the publication identity.
    Fingerprint,
}

/// Migrate the shared SQLite database to content schema version 2.
///
/// Fresh databases create the latest tables and record the existing version-1
/// seed once. A version-1 database is rebuilt in one `IMMEDIATE` transaction:
/// each publication BLOB is validated and copied exactly once to present
/// generation-0 content with `origin = 'import'`; metadata, reading state,
/// journal, observations and outbox rows/sequences are preserved; initial
/// `removed` visibility is derived only from sole observed book tombstones. All
/// four outbox triggers are explicitly dropped and recreated from the latest
/// bodies before version 2 is recorded. Already-version-2 stores change no rows
/// or sequences.
///
/// # Errors
///
/// Returns [`MigrationError::CorruptPublication`] with its category when a
/// retained publication's stored bytes are unreadable, out of size bounds or do
/// not match its fingerprint, or
/// [`MigrationError::Sqlite`] when SQLite rejects the transactional schema/data
/// statements. Every error rolls the transaction back. An unrecognized stored
/// journal document contributes no initial removal facts, so the content split
/// never blocks on journal shape and visibility fails open for review rather
/// than hiding local content.
pub(crate) fn migrate(connection: &mut Connection) -> Result<(), MigrationError> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_content_v2(&transaction)? {
        transaction.commit()?;
        return Ok(());
    }

    let (schema_sql, trigger_sql) = schema_sections()?;
    let books_exist = table_exists(&transaction, "books")?;
    let legacy = if books_exist && books_has_data_column(&transaction)? {
        let books = load_legacy_books(&transaction)?;
        let document = read_journal_document(&transaction)?;
        let removed = derive_removed_books(document.as_deref(), &books);
        Some((books, removed))
    } else {
        None
    };

    if legacy.is_some() {
        transaction.execute_batch(DROP_SYNC_TRIGGERS)?;
        transaction.execute_batch("ALTER TABLE books RENAME TO books_legacy_v1")?;
    }
    transaction.execute_batch(schema_sql)?;
    if let Some((books, removed)) = legacy {
        copy_legacy_books(&transaction, &books, &removed)?;
        transaction.execute_batch("DROP TABLE books_legacy_v1")?;
    }
    add_content_verification_epoch(&transaction)?;
    transaction.execute_batch(SEED_VERSION_ONE)?;
    // Replace every named trigger explicitly: CREATE TRIGGER IF NOT EXISTS
    // would retain an older body and SQLite drops table triggers on rebuild.
    transaction.execute_batch(DROP_SYNC_TRIGGERS)?;
    transaction.execute_batch(trigger_sql)?;
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION],
    )?;
    transaction.commit()?;
    Ok(())
}

fn schema_sections() -> Result<(&'static str, &'static str), MigrationError> {
    include_str!("content_schema_v2.sql")
        .split_once(TRIGGER_MARKER)
        .ok_or(MigrationError::InvalidSchema)
}

fn is_content_v2(transaction: &Transaction<'_>) -> rusqlite::Result<bool> {
    if !table_exists(transaction, "sync_migrations")? {
        return Ok(false);
    }
    transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM sync_migrations WHERE version = ?1)",
        [SCHEMA_VERSION],
        |row| row.get(0),
    )
}

fn table_exists(transaction: &Transaction<'_>, name: &str) -> rusqlite::Result<bool> {
    transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        [name],
        |row| row.get(0),
    )
}

fn books_has_data_column(transaction: &Transaction<'_>) -> rusqlite::Result<bool> {
    let columns: Vec<String> = {
        let mut statement = transaction.prepare("SELECT name FROM pragma_table_info('books')")?;
        let rows = statement.query_map([], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    Ok(columns.iter().any(|column| column == "data"))
}

fn load_legacy_books(transaction: &Transaction<'_>) -> rusqlite::Result<Vec<LegacyBook>> {
    let mut statement =
        transaction.prepare("SELECT id, title, author, filename FROM books ORDER BY id")?;
    let rows = statement.query_map([], |row| {
        Ok(LegacyBook {
            id: row.get(0)?,
            title: row.get(1)?,
            author: row.get(2)?,
            filename: row.get(3)?,
        })
    })?;
    rows.collect()
}

fn validate_legacy_bytes(book_id: &str, bytes: &[u8]) -> Result<(), MigrationError> {
    if bytes.is_empty() || bytes.len() > MAX_BOOK_BYTES {
        return Err(MigrationError::CorruptPublication(PublicationDefect::Size));
    }
    if format!("{:x}", Sha256::digest(bytes)) != book_id {
        return Err(MigrationError::CorruptPublication(
            PublicationDefect::Fingerprint,
        ));
    }
    Ok(())
}

fn read_journal_document(transaction: &Transaction<'_>) -> rusqlite::Result<Option<String>> {
    if !table_exists(transaction, "sync_document")? {
        return Ok(None);
    }
    let document: Option<Option<String>> = transaction
        .query_row(
            "SELECT document FROM sync_document WHERE singleton = 1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    Ok(document.flatten())
}

/// Derive initial `removed` only from a sole observed book tombstone head.
///
/// A competing live and tombstone head remains visible for review, and an
/// unobserved tombstone never hides local rows. An unrecognized stored document
/// yields no initial removal facts rather than failing the content split.
fn derive_removed_books(document: Option<&str>, books: &[LegacyBook]) -> HashSet<String> {
    document
        .and_then(|document| derive_removed_facts(document, books))
        .unwrap_or_default()
}

fn derive_removed_facts(document: &str, books: &[LegacyBook]) -> Option<HashSet<String>> {
    let value: Value = serde_json::from_str(document).ok()?;
    let operations = value
        .pointer("/journal/operations")
        .and_then(Value::as_array)?;
    let observed = value.get("observed").and_then(Value::as_object)?;

    let mut superseded = HashSet::new();
    let mut parsed = Vec::with_capacity(operations.len());
    for operation in operations {
        let object = operation.as_object()?;
        let id = object.get("id").and_then(Value::as_str)?.to_owned();
        let kind = object.get("kind").and_then(Value::as_str)?.to_owned();
        let book_id = object.get("bookId").and_then(Value::as_str)?.to_owned();
        let parents = object.get("parents").and_then(Value::as_array)?;
        for parent in parents {
            superseded.insert(parent.as_str()?.to_owned());
        }
        let tombstone = match object.get("value")? {
            Value::Null => true,
            Value::Object(_) => false,
            _ => return None,
        };
        parsed.push((id, kind, book_id, tombstone));
    }

    let mut heads: HashMap<String, Vec<(String, bool)>> = HashMap::new();
    for (id, kind, book_id, tombstone) in parsed {
        if kind == "book" && !superseded.contains(&id) {
            heads.entry(book_id).or_default().push((id, tombstone));
        }
    }

    let mut removed = HashSet::new();
    for book in books {
        let key = format!("{}/book", book.id);
        let Some(observed_id) = observed.get(key.as_str()).and_then(Value::as_str) else {
            continue;
        };
        let Some(candidates) = heads.get(&book.id) else {
            continue;
        };
        if candidates.len() == 1 && candidates[0].0 == observed_id && candidates[0].1 {
            removed.insert(book.id.clone());
        }
    }
    Some(removed)
}

fn copy_legacy_books(
    transaction: &Transaction<'_>,
    books: &[LegacyBook],
    removed: &HashSet<String>,
) -> Result<(), MigrationError> {
    let mut insert_book = transaction.prepare(
        "INSERT INTO books (id, title, author, filename, removed)
         VALUES (?1, ?2, ?3, ?4, ?5)",
    )?;
    let mut insert_content = transaction.prepare(
        "INSERT INTO publication_content
         (book_id, generation, status, origin, byte_length, data)
         VALUES (?1, 0, 'present', 'import', ?2, ?3)",
    )?;
    let mut select_data = transaction.prepare("SELECT data FROM books_legacy_v1 WHERE id = ?1")?;
    // One row at a time: its bytes are borrowed from the cursor, checked, copied
    // and released before the next row is read. Any failure rolls back all.
    for book in books {
        let mut rows = select_data.query([&book.id])?;
        let row = rows.next()?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
        let bytes = row
            .get_ref(0)?
            .as_blob()
            .map_err(|_| MigrationError::CorruptPublication(PublicationDefect::Unreadable))?;
        validate_legacy_bytes(&book.id, bytes)?;
        let byte_length = i64::try_from(bytes.len())
            .map_err(|_| MigrationError::CorruptPublication(PublicationDefect::Size))?;
        let removed_flag = i64::from(removed.contains(&book.id));
        insert_book.execute(params![
            &book.id,
            &book.title,
            &book.author,
            &book.filename,
            removed_flag
        ])?;
        insert_content.execute(params![&book.id, byte_length, bytes])?;
    }
    Ok(())
}

fn add_content_verification_epoch(transaction: &Transaction<'_>) -> rusqlite::Result<()> {
    if !table_exists(transaction, "sync_provider")? {
        return Ok(());
    }
    let columns: Vec<String> = {
        let mut statement =
            transaction.prepare("SELECT name FROM pragma_table_info('sync_provider')")?;
        let rows = statement.query_map([], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    if !columns
        .iter()
        .any(|column| column == "content_verification_epoch")
    {
        transaction.execute_batch(
            "ALTER TABLE sync_provider
             ADD COLUMN content_verification_epoch INTEGER NOT NULL DEFAULT 0",
        )?;
    }
    Ok(())
}

/// Origin of publication bytes retained across eviction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ContentOrigin {
    Import,
    Download,
}

impl ContentOrigin {
    fn as_str(self) -> &'static str {
        match self {
            Self::Import => "import",
            Self::Download => "download",
        }
    }
}

impl FromSql for ContentOrigin {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value.as_str()? {
            "import" => Ok(Self::Import),
            "download" => Ok(Self::Download),
            _ => Err(FromSqlError::InvalidType),
        }
    }
}

/// Content availability independent of catalog metadata and causal status.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ContentAvailability {
    Present { generation: i64, byte_length: i64 },
    Absent { generation: i64 },
}

/// Availability plus the origin retained across eviction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ContentState {
    pub(crate) availability: ContentAvailability,
    pub(crate) origin: ContentOrigin,
}

/// Expected catalog metadata and global visibility of one publication.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct BookRecord {
    pub(crate) metadata: BookMetadata,
    pub(crate) removed: bool,
}

/// Verified immutable remote-body facts offered for evidence recording.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct VerifiedRemoteCopy<'a> {
    pub(crate) evidence_id: &'a str,
    pub(crate) book_id: &'a str,
    pub(crate) fingerprint: &'a str,
    pub(crate) byte_length: i64,
}

/// Provider-scoped recoverability classification.
///
/// `Verified` grants eviction only for an exact current evidence row; stale
/// rows are never collapsed into missing or only-known-copy outcomes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Recoverability {
    Verified { evidence_id: String },
    EvidenceStale,
    OnlyKnownCopy,
    NotRecoverable,
}

/// Content mutation failure with a fixed, data-free message.
#[derive(Debug)]
pub(crate) enum ContentWriteError {
    Sqlite(rusqlite::Error),
    InvalidContent,
    AlreadyPresent,
    NotPresent,
    ContentConflict,
    GenerationOverflow,
}

impl fmt::Display for ContentWriteError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sqlite(_) => formatter.write_str("Content storage operation failed"),
            Self::InvalidContent => formatter.write_str("Publication content is invalid"),
            Self::AlreadyPresent => formatter.write_str("Publication content is already present"),
            Self::NotPresent => formatter.write_str("Publication content is not present"),
            Self::ContentConflict => formatter.write_str("Publication content changed"),
            Self::GenerationOverflow => {
                formatter.write_str("Publication content generation overflow")
            }
        }
    }
}

impl std::error::Error for ContentWriteError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Sqlite(error) => Some(error),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for ContentWriteError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Sqlite(error)
    }
}

fn content_availability_from_columns(
    generation: i64,
    status: &str,
    byte_length: Option<i64>,
) -> rusqlite::Result<ContentAvailability> {
    match (status, byte_length) {
        ("present", Some(byte_length)) => Ok(ContentAvailability::Present {
            generation,
            byte_length,
        }),
        ("absent", None) => Ok(ContentAvailability::Absent { generation }),
        _ => Err(rusqlite::Error::InvalidColumnType(
            1,
            "publication_content row".to_owned(),
            rusqlite::types::Type::Text,
        )),
    }
}

/// Read content availability and origin without selecting the publication BLOB.
///
/// Pass the caller's connection or transaction so eligibility and guard checks
/// observe the same durable state as the surrounding operation.
///
/// # Errors
///
/// Returns the underlying SQLite error, or a column-type error when a stored row
/// violates the content availability shape.
pub(crate) fn read_content_state(
    connection: &Connection,
    book_id: &str,
) -> rusqlite::Result<Option<ContentState>> {
    connection
        .query_row(CONTENT_STATE_SELECT, [book_id], |row| {
            let generation: i64 = row.get(0)?;
            let status: String = row.get(1)?;
            let origin: ContentOrigin = row.get(2)?;
            let byte_length: Option<i64> = row.get(3)?;
            Ok(ContentState {
                availability: content_availability_from_columns(generation, &status, byte_length)?,
                origin,
            })
        })
        .optional()
}

/// Read the expected availability row, distinguishing an unknown identity
/// (`None`) from explicit absence.
///
/// # Errors
///
/// Returns the underlying SQLite error when the read fails.
pub(crate) fn read_expected_content(
    connection: &Connection,
    book_id: &str,
) -> rusqlite::Result<Option<ContentAvailability>> {
    connection
        .query_row(EXPECTED_CONTENT_SELECT, [book_id], |row| {
            let generation: i64 = row.get(0)?;
            let status: String = row.get(1)?;
            let byte_length: Option<i64> = row.get(2)?;
            content_availability_from_columns(generation, &status, byte_length)
        })
        .optional()
}

/// Read expected metadata and `removed` visibility without selecting any body
/// or reading-state notes.
///
/// # Errors
///
/// Returns the underlying SQLite error when the read fails.
pub(crate) fn read_book_record(
    connection: &Connection,
    book_id: &str,
) -> rusqlite::Result<Option<BookRecord>> {
    connection
        .query_row(BOOK_RECORD_SELECT, [book_id], |row| {
            Ok(BookRecord {
                metadata: BookMetadata {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    author: row.get(2)?,
                    filename: row.get(3)?,
                },
                removed: row.get(4)?,
            })
        })
        .optional()
}

fn validate_content_bytes(book_id: &str, bytes: &[u8]) -> Result<(), ContentWriteError> {
    if validate_id(book_id).is_err()
        || bytes.is_empty()
        || bytes.len() > MAX_BOOK_BYTES
        || format!("{:x}", Sha256::digest(bytes)) != book_id
    {
        return Err(ContentWriteError::InvalidContent);
    }
    Ok(())
}

fn next_generation(current: i64) -> Result<i64, ContentWriteError> {
    match current.checked_add(1) {
        Some(next) if next <= MAX_SAFE_GENERATION => Ok(next),
        _ => Err(ContentWriteError::GenerationOverflow),
    }
}

/// Create explicit absent content for a metadata-only projection.
///
/// Metadata never implies bytes: the new row starts at generation 0 with
/// `origin = 'download'`. An existing content row is never overwritten.
///
/// # Errors
///
/// Returns [`ContentWriteError::InvalidContent`] for a malformed fingerprint,
/// [`ContentWriteError::ContentConflict`] when a content row already exists, or
/// [`ContentWriteError::Sqlite`] when the insert fails.
pub(crate) fn create_absent_content(
    connection: &Connection,
    book_id: &str,
) -> Result<ContentAvailability, ContentWriteError> {
    if validate_id(book_id).is_err() {
        return Err(ContentWriteError::InvalidContent);
    }
    if read_expected_content(connection, book_id)?.is_some() {
        return Err(ContentWriteError::ContentConflict);
    }
    let inserted = connection.execute(
        "INSERT INTO publication_content
         (book_id, generation, status, origin, byte_length, data)
         VALUES (?1, 0, 'absent', 'download', NULL, NULL)
         ON CONFLICT(book_id) DO NOTHING",
        [book_id],
    )?;
    if inserted != 1 {
        return Err(ContentWriteError::ContentConflict);
    }
    Ok(ContentAvailability::Absent { generation: 0 })
}

/// Install present publication bytes at an exact expected content state.
///
/// An unknown identity (`expected = None`) creates generation 0. Installing
/// over expected explicit absence increments the generation and sets the origin
/// supplied by the owning import/download boundary. An existing present row is
/// refused with [`ContentWriteError::AlreadyPresent`].
///
/// # Errors
///
/// Returns [`ContentWriteError::InvalidContent`] when the fingerprint does not
/// match the bounded immutable bytes, [`ContentWriteError::AlreadyPresent`] or
/// [`ContentWriteError::ContentConflict`] when the expected row does not match,
/// [`ContentWriteError::GenerationOverflow`] when the generation would exceed
/// the safe integer range, or [`ContentWriteError::Sqlite`] on storage failure.
pub(crate) fn install_content(
    connection: &Connection,
    book_id: &str,
    expected: Option<ContentAvailability>,
    bytes: &[u8],
    origin: ContentOrigin,
) -> Result<ContentAvailability, ContentWriteError> {
    validate_content_bytes(book_id, bytes)?;
    let byte_length = i64::try_from(bytes.len()).map_err(|_| ContentWriteError::InvalidContent)?;
    let actual = read_expected_content(connection, book_id)?;
    match (expected, actual) {
        (None, None) => {
            connection.execute(
                "INSERT INTO publication_content
                 (book_id, generation, status, origin, byte_length, data)
                 VALUES (?1, 0, 'present', ?2, ?3, ?4)",
                params![book_id, origin.as_str(), byte_length, bytes],
            )?;
            Ok(ContentAvailability::Present {
                generation: 0,
                byte_length,
            })
        }
        (None, Some(ContentAvailability::Present { .. }))
        | (Some(ContentAvailability::Present { .. }), _)
        | (Some(ContentAvailability::Absent { .. }), Some(ContentAvailability::Present { .. })) => {
            Err(ContentWriteError::AlreadyPresent)
        }
        (
            Some(ContentAvailability::Absent {
                generation: expected_generation,
            }),
            Some(ContentAvailability::Absent { generation }),
        ) if expected_generation == generation => {
            let next = next_generation(generation)?;
            let updated = connection.execute(
                "UPDATE publication_content
                 SET generation = ?2, status = 'present', origin = ?3,
                     byte_length = ?4, data = ?5
                 WHERE book_id = ?1 AND status = 'absent' AND generation = ?6",
                params![
                    book_id,
                    next,
                    origin.as_str(),
                    byte_length,
                    bytes,
                    expected_generation
                ],
            )?;
            if updated != 1 {
                return Err(ContentWriteError::ContentConflict);
            }
            Ok(ContentAvailability::Present {
                generation: next,
                byte_length,
            })
        }
        (None, Some(ContentAvailability::Absent { .. })) | (Some(_), _) => {
            Err(ContentWriteError::ContentConflict)
        }
    }
}

/// Mark present content absent on eviction while retaining origin and evidence.
///
/// Only the bytes and byte length are cleared; the generation increments so an
/// old snapshot can never authorize a later overwrite (including ABA cycles).
///
/// # Errors
///
/// Returns [`ContentWriteError::InvalidContent`] for a malformed fingerprint,
/// [`ContentWriteError::NotPresent`] when no present row exists,
/// [`ContentWriteError::ContentConflict`] when the generation differs,
/// [`ContentWriteError::GenerationOverflow`] on generation overflow, or
/// [`ContentWriteError::Sqlite`] on storage failure.
pub(crate) fn evict_content(
    connection: &Connection,
    book_id: &str,
    expected_generation: i64,
) -> Result<ContentAvailability, ContentWriteError> {
    if validate_id(book_id).is_err() {
        return Err(ContentWriteError::InvalidContent);
    }
    let actual = read_content_state(connection, book_id)?;
    let current_generation = match actual {
        Some(ContentState {
            availability: ContentAvailability::Present { generation, .. },
            ..
        }) => generation,
        Some(ContentState {
            availability: ContentAvailability::Absent { .. },
            ..
        })
        | None => return Err(ContentWriteError::NotPresent),
    };
    if current_generation != expected_generation {
        return Err(ContentWriteError::ContentConflict);
    }
    let next = next_generation(current_generation)?;
    let updated = connection.execute(
        "UPDATE publication_content
         SET status = 'absent', generation = ?2, byte_length = NULL, data = NULL
         WHERE book_id = ?1 AND status = 'present' AND generation = ?3",
        params![book_id, next, expected_generation],
    )?;
    if updated != 1 {
        return Err(ContentWriteError::ContentConflict);
    }
    Ok(ContentAvailability::Absent { generation: next })
}

fn valid_evidence_id(evidence_id: &str) -> bool {
    !evidence_id.is_empty()
        && evidence_id.len() <= 128
        && evidence_id.bytes().all(|byte| byte.is_ascii_graphic())
}

/// Record last-verified remote-copy evidence only for an exact current scope.
///
/// The observed provider scope must still be the active, approved and verified
/// configuration/epoch read from the same connection or transaction. The
/// fingerprint must equal the publication identity and the length must match
/// present local content (or the valid publication size range when absent).
/// Returns `false` without writing when any guard fails.
///
/// # Errors
///
/// Returns the underlying SQLite error when a read or the conditional upsert
/// fails.
pub(crate) fn record_content_evidence(
    connection: &Connection,
    observed_scope: &ContentVerificationScope,
    copy: &VerifiedRemoteCopy<'_>,
) -> rusqlite::Result<bool> {
    if !valid_evidence_id(copy.evidence_id)
        || validate_id(copy.book_id).is_err()
        || validate_id(copy.fingerprint).is_err()
        || copy.fingerprint != copy.book_id
        || copy.byte_length <= 0
        || copy.byte_length > MAX_BOOK_BYTES as i64
    {
        return Ok(false);
    }
    if !content_scope_admits_evidence(connection, observed_scope)? {
        return Ok(false);
    }
    if let Some(ContentState {
        availability: ContentAvailability::Present { byte_length, .. },
        ..
    }) = read_content_state(connection, copy.book_id)?
    {
        if byte_length != copy.byte_length {
            return Ok(false);
        }
    }
    let owner: Option<String> = connection
        .query_row(
            "SELECT book_id FROM content_recoverability WHERE evidence_id = ?1",
            [copy.evidence_id],
            |row| row.get(0),
        )
        .optional()?;
    if owner.is_some_and(|owner| owner != copy.book_id) {
        return Ok(false);
    }
    connection.execute(
        "INSERT INTO content_recoverability
         (evidence_id, book_id, configuration_id, verification_epoch,
          fingerprint, byte_length, verified_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(book_id) DO UPDATE SET
            evidence_id = excluded.evidence_id,
            configuration_id = excluded.configuration_id,
            verification_epoch = excluded.verification_epoch,
            fingerprint = excluded.fingerprint,
            byte_length = excluded.byte_length,
            verified_at = excluded.verified_at",
        params![
            copy.evidence_id,
            copy.book_id,
            observed_scope.configuration_id,
            observed_scope.verification_epoch,
            copy.fingerprint,
            copy.byte_length
        ],
    )?;
    Ok(true)
}

/// Classify recoverability in the exact contract order.
///
/// An existing evidence row that does not exactly match the supplied evidence
/// id (when given), fingerprint, content length, and current active/approved/
/// verified provider configuration/epoch is `EvidenceStale`, including imported
/// content. Only without an evidence row does origin select `OnlyKnownCopy`
/// (import) or `NotRecoverable`. Classification is read-only and never deletes
/// stale rows; missing/corrupt remote invalidation uses
/// [`invalidate_content_evidence`].
///
/// # Errors
///
/// Returns the underlying SQLite error when a read fails.
pub(crate) fn classify_recoverability(
    connection: &Connection,
    book_id: &str,
    expected_evidence_id: Option<&str>,
) -> rusqlite::Result<Recoverability> {
    let evidence = connection
        .query_row(EVIDENCE_SELECT, [book_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .optional()?;
    let Some((evidence_id, configuration_id, verification_epoch, fingerprint, byte_length)) =
        evidence
    else {
        let content = read_content_state(connection, book_id)?;
        return Ok(match content.map(|state| state.origin) {
            Some(ContentOrigin::Import) => Recoverability::OnlyKnownCopy,
            Some(ContentOrigin::Download) | None => Recoverability::NotRecoverable,
        });
    };

    let content = read_content_state(connection, book_id)?;
    let length_matches = match content.map(|state| state.availability) {
        Some(ContentAvailability::Present {
            byte_length: local_length,
            ..
        }) => byte_length == local_length,
        Some(ContentAvailability::Absent { .. }) | None => {
            byte_length > 0 && byte_length <= MAX_BOOK_BYTES as i64
        }
    };
    let id_matches = expected_evidence_id.map_or(true, |expected| evidence_id.as_str() == expected);
    let scope_matches = content_verification_scope(connection)?.is_some_and(|current| {
        current.active
            && current.verification == Verification::Verified
            && !current.approved_at.is_empty()
            && !current.configuration_id.is_empty()
            && current.configuration_id == configuration_id
            && current.verification_epoch == verification_epoch
    });
    if id_matches && length_matches && fingerprint == book_id && scope_matches {
        Ok(Recoverability::Verified { evidence_id })
    } else {
        Ok(Recoverability::EvidenceStale)
    }
}

/// Remove recoverability evidence after a known missing or corrupt remote
/// object. Scope/epoch changes deliberately retain their stale row instead.
///
/// # Errors
///
/// Returns the underlying SQLite error when the delete fails.
pub(crate) fn invalidate_content_evidence(
    connection: &Connection,
    book_id: &str,
) -> rusqlite::Result<bool> {
    let deleted = connection.execute(
        "DELETE FROM content_recoverability WHERE book_id = ?1",
        [book_id],
    )?;
    Ok(deleted > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{params, Connection, OptionalExtension};
    use serde_json::json;
    use sha2::{Digest, Sha256};

    #[derive(Debug, Clone)]
    struct FixtureBook {
        id: String,
        title: String,
        author: String,
        filename: String,
        bytes: Vec<u8>,
    }

    struct Fixture {
        book_a: FixtureBook,
        book_b: FixtureBook,
        reading_payload: String,
        revision: i64,
        document: String,
    }

    #[derive(Debug, PartialEq, Eq)]
    struct V1Snapshot {
        books: Vec<(String, String, String, String, Vec<u8>)>,
        reading: Vec<(String, String)>,
        document: (i64, Option<String>),
        outbox: Vec<(i64, String, String, String, String)>,
        sequence: Option<i64>,
        migrations: Vec<i64>,
        triggers: Vec<(String, String)>,
    }

    #[derive(Debug, PartialEq, Eq)]
    struct V2Snapshot {
        books: Vec<(String, String, String, String, i64)>,
        content: Vec<(String, i64, String, String, Option<i64>, Option<Vec<u8>>)>,
        reading: Vec<(String, String)>,
        document: (i64, Option<String>),
        outbox: Vec<(i64, String, String, String, String)>,
        sequence: Option<i64>,
        migrations: Vec<i64>,
        triggers: Vec<(String, String)>,
    }

    fn sha_hex(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    fn create_v1_tables(conn: &Connection) {
        conn.execute_batch(
            "CREATE TABLE books (
                id TEXT PRIMARY KEY NOT NULL,
                title TEXT NOT NULL,
                author TEXT NOT NULL,
                filename TEXT NOT NULL,
                data BLOB NOT NULL
            );
            CREATE TABLE reading_states (
                book_id TEXT NOT NULL PRIMARY KEY,
                payload TEXT NOT NULL
            );",
        )
        .unwrap();
    }

    fn insert_v1_book(conn: &Connection, book: &FixtureBook) {
        conn.execute(
            "INSERT INTO books (id, title, author, filename, data) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                &book.id,
                &book.title,
                &book.author,
                &book.filename,
                book.bytes.as_slice()
            ],
        )
        .unwrap();
    }

    fn build_v1_fixture(conn: &Connection) -> Fixture {
        create_v1_tables(conn);
        let book_a = FixtureBook {
            id: sha_hex(b"alpha publication bytes"),
            title: "Alpha".into(),
            author: "Author A".into(),
            filename: "alpha.epub".into(),
            bytes: b"alpha publication bytes".to_vec(),
        };
        let book_b = FixtureBook {
            id: sha_hex(b"beta publication bytes"),
            title: "Beta".into(),
            author: "Author B".into(),
            filename: "beta.epub".into(),
            bytes: b"beta publication bytes".to_vec(),
        };
        insert_v1_book(conn, &book_a);
        insert_v1_book(conn, &book_b);
        let reading_payload = serde_json::json!({
            "id": book_a.id,
            "cfi": "epubcfi(/6/2!/4/2)",
            "highlights": [],
            "wordsPerMinute": 225
        })
        .to_string();
        conn.execute(
            "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)",
            params![&book_a.id, &reading_payload],
        )
        .unwrap();
        conn.execute_batch(include_str!("sync_schema.sql")).unwrap();

        // Acknowledge one seeded snapshot like an acknowledged outbox sequence.
        let acknowledged: i64 = conn
            .query_row(
                "SELECT sequence FROM sync_outbox WHERE kind = 'book' AND book_id = ?1",
                [&book_a.id],
                |row| row.get(0),
            )
            .unwrap();
        conn.execute(
            "DELETE FROM sync_outbox WHERE sequence = ?1",
            [acknowledged],
        )
        .unwrap();

        let mut observed = serde_json::Map::new();
        observed.insert(
            format!("{}/book", book_a.id),
            json!("00000000-0000-4000-8000-000000000001"),
        );
        observed.insert(
            format!("{}/book", book_b.id),
            json!("00000000-0000-4000-8000-000000000002"),
        );
        let document = json!({
            "version": 1,
            "deviceId": "device",
            "journal": {
                "version": 1,
                "operations": [
                    {
                        "id": "00000000-0000-4000-8000-000000000001",
                        "kind": "book",
                        "bookId": book_a.id,
                        "parents": [],
                        "value": {
                            "title": book_a.title,
                            "author": book_a.author,
                            "filename": book_a.filename
                        }
                    },
                    {
                        "id": "00000000-0000-4000-8000-000000000002",
                        "kind": "book",
                        "bookId": book_b.id,
                        "parents": [],
                        "value": null
                    }
                ]
            },
            "observed": observed
        })
        .to_string();
        let revision = 7;
        conn.execute(
            "UPDATE sync_document SET revision = ?1, document = ?2 WHERE singleton = 1",
            params![revision, &document],
        )
        .unwrap();
        Fixture {
            book_a,
            book_b,
            reading_payload,
            revision,
            document,
        }
    }

    fn has_table(conn: &Connection, name: &str) -> bool {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            [name],
            |row| row.get(0),
        )
        .unwrap()
    }

    fn column_names(conn: &Connection, table: &str) -> Vec<String> {
        let mut statement = conn
            .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
            .unwrap();
        let rows = statement.query_map([], |row| row.get(0)).unwrap();
        rows.collect::<rusqlite::Result<Vec<String>>>().unwrap()
    }

    fn versions(conn: &Connection) -> Vec<i64> {
        let mut statement = conn
            .prepare("SELECT version FROM sync_migrations ORDER BY version")
            .unwrap();
        let rows = statement.query_map([], |row| row.get(0)).unwrap();
        rows.collect::<rusqlite::Result<Vec<i64>>>().unwrap()
    }

    fn outbox_rows(conn: &Connection) -> Vec<(i64, String, String, String, String)> {
        let mut statement = conn
            .prepare(
                "SELECT sequence, kind, book_id, payload, captured_at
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
    }

    fn reading_rows(conn: &Connection) -> Vec<(String, String)> {
        let mut statement = conn
            .prepare("SELECT book_id, payload FROM reading_states ORDER BY book_id")
            .unwrap();
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    }

    fn document_row(conn: &Connection) -> (i64, Option<String>) {
        conn.query_row(
            "SELECT revision, document FROM sync_document WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
    }

    fn sequence(conn: &Connection, table: &str) -> Option<i64> {
        conn.query_row(
            "SELECT seq FROM sqlite_sequence WHERE name = ?1",
            [table],
            |row| row.get(0),
        )
        .optional()
        .unwrap()
    }

    fn triggers(conn: &Connection) -> Vec<(String, String)> {
        let mut statement = conn
            .prepare(
                "SELECT name, sql FROM sqlite_master
                 WHERE type = 'trigger' ORDER BY name",
            )
            .unwrap();
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    }

    fn trigger_sql(conn: &Connection, name: &str) -> Option<String> {
        conn.query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?1",
            [name],
            |row| row.get(0),
        )
        .optional()
        .unwrap()
    }

    fn content_rows(
        conn: &Connection,
    ) -> Vec<(String, i64, String, String, Option<i64>, Option<Vec<u8>>)> {
        let mut statement = conn
            .prepare(
                "SELECT book_id, generation, status, origin, byte_length, data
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
    }

    fn v1_snapshot(conn: &Connection) -> V1Snapshot {
        let books = {
            let mut statement = conn
                .prepare("SELECT id, title, author, filename, data FROM books ORDER BY id")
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
        V1Snapshot {
            books,
            reading: reading_rows(conn),
            document: document_row(conn),
            outbox: outbox_rows(conn),
            sequence: sequence(conn, "sync_outbox"),
            migrations: versions(conn),
            triggers: triggers(conn),
        }
    }

    fn v2_book_rows(conn: &Connection) -> Vec<(String, String, String, String, i64)> {
        let mut statement = conn
            .prepare(
                "SELECT id, title, author, filename, removed
                 FROM books ORDER BY id",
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
    }

    fn v2_snapshot(conn: &Connection) -> V2Snapshot {
        V2Snapshot {
            books: v2_book_rows(conn),
            content: content_rows(conn),
            reading: reading_rows(conn),
            document: document_row(conn),
            outbox: outbox_rows(conn),
            sequence: sequence(conn, "sync_outbox"),
            migrations: versions(conn),
            triggers: triggers(conn),
        }
    }

    fn assert_triggers_latest(conn: &Connection) {
        for name in [
            "sync_book_insert",
            "sync_book_update",
            "sync_state_insert",
            "sync_state_update",
        ] {
            let sql = trigger_sql(conn, name).unwrap_or_else(|| panic!("missing trigger {name}"));
            assert!(!sql.contains("data"), "{name} must not stage content data");
            assert!(!sql.contains("removed"), "{name} must not stage visibility");
            assert!(
                sql.contains("INSERT INTO sync_outbox"),
                "{name} must stage its snapshot"
            );
        }
        let book_update = trigger_sql(conn, "sync_book_update").unwrap();
        assert!(
            book_update.contains("UPDATE OF title,author,filename"),
            "metadata update trigger must remain metadata-only: {book_update}"
        );
        for name in ["sync_state_insert", "sync_state_update"] {
            let sql = trigger_sql(conn, name).unwrap();
            assert!(
                sql.contains("NEW.payload"),
                "{name} must stage the reading-state payload"
            );
        }
        let state_update = trigger_sql(conn, "sync_state_update").unwrap();
        assert!(state_update.contains("UPDATE OF payload ON reading_states"));
        assert!(state_update.contains("OLD.payload <> NEW.payload"));
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'trigger'
                   AND tbl_name IN ('publication_content', 'content_recoverability')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
    }

    fn assert_v2_rerun_changes_nothing(conn: &mut Connection) {
        let before = v2_snapshot(conn);
        let changes = conn.total_changes();
        migrate(conn).unwrap();
        assert_eq!(conn.total_changes(), changes);
        assert_eq!(v2_snapshot(conn), before);
    }

    #[test]
    fn migrates_v1_fixture_and_preserves_rows_bytes_and_sequences() {
        let mut conn = Connection::open_in_memory().unwrap();
        let fixture = build_v1_fixture(&conn);
        let outbox_before = outbox_rows(&conn);
        let sequence_before = sequence(&conn, "sync_outbox");
        let reading_before = reading_rows(&conn);
        let document_before = document_row(&conn);
        assert!(!outbox_before.is_empty());
        assert!(sequence_before.is_some());

        migrate(&mut conn).unwrap();

        assert_eq!(versions(&conn), vec![1, 2]);
        assert_eq!(
            column_names(&conn, "books"),
            vec!["id", "title", "author", "filename", "removed"]
        );
        assert_eq!(
            column_names(&conn, "publication_content"),
            vec![
                "book_id",
                "generation",
                "status",
                "origin",
                "byte_length",
                "data"
            ]
        );
        assert_eq!(
            column_names(&conn, "content_recoverability"),
            vec![
                "evidence_id",
                "book_id",
                "configuration_id",
                "verification_epoch",
                "fingerprint",
                "byte_length",
                "verified_at"
            ]
        );

        let content = content_rows(&conn);
        assert_eq!(content.len(), 2);
        let row_a = content
            .iter()
            .find(|row| row.0 == fixture.book_a.id)
            .unwrap();
        assert_eq!(row_a.1, 0);
        assert_eq!(row_a.2, "present");
        assert_eq!(row_a.3, "import");
        assert_eq!(row_a.4, Some(fixture.book_a.bytes.len() as i64));
        assert_eq!(row_a.5.as_deref(), Some(fixture.book_a.bytes.as_slice()));
        let row_b = content
            .iter()
            .find(|row| row.0 == fixture.book_b.id)
            .unwrap();
        assert_eq!(row_b.1, 0);
        assert_eq!(row_b.2, "present");
        assert_eq!(row_b.3, "import");
        assert_eq!(row_b.4, Some(fixture.book_b.bytes.len() as i64));
        assert_eq!(row_b.5.as_deref(), Some(fixture.book_b.bytes.as_slice()));

        let books = v2_book_rows(&conn);
        assert_eq!(books.len(), 2);
        let book_a = books.iter().find(|row| row.0 == fixture.book_a.id).unwrap();
        assert_eq!(
            book_a,
            &(
                fixture.book_a.id.clone(),
                fixture.book_a.title.clone(),
                fixture.book_a.author.clone(),
                fixture.book_a.filename.clone(),
                0
            )
        );
        let book_b = books.iter().find(|row| row.0 == fixture.book_b.id).unwrap();
        assert_eq!(
            book_b,
            &(
                fixture.book_b.id.clone(),
                fixture.book_b.title.clone(),
                fixture.book_b.author.clone(),
                fixture.book_b.filename.clone(),
                1
            )
        );

        assert_eq!(reading_rows(&conn), reading_before);
        assert_eq!(document_row(&conn), document_before);
        assert_eq!(
            document_before,
            (fixture.revision, Some(fixture.document.clone()))
        );
        assert_eq!(
            reading_before,
            vec![(fixture.book_a.id.clone(), fixture.reading_payload.clone())]
        );
        assert_eq!(outbox_rows(&conn), outbox_before);
        assert_eq!(sequence(&conn, "sync_outbox"), sequence_before);
        assert_triggers_latest(&conn);

        assert_v2_rerun_changes_nothing(&mut conn);

        // Visibility and content changes never stage outbox work.
        let outbox_before_mutations = outbox_rows(&conn);
        conn.execute(
            "UPDATE books SET removed = 1 WHERE id = ?1",
            [&fixture.book_a.id],
        )
        .unwrap();
        assert_eq!(outbox_rows(&conn), outbox_before_mutations);
        conn.execute(
            "UPDATE publication_content
             SET status = 'absent', data = NULL, byte_length = NULL
             WHERE book_id = ?1",
            [&fixture.book_a.id],
        )
        .unwrap();
        assert_eq!(outbox_rows(&conn), outbox_before_mutations);

        // Metadata changes still stage a metadata snapshot.
        conn.execute(
            "UPDATE books SET title = 'Alpha revised' WHERE id = ?1",
            [&fixture.book_a.id],
        )
        .unwrap();
        let outbox_after = outbox_rows(&conn);
        assert_eq!(outbox_after.len(), outbox_before_mutations.len() + 1);
        let staged = outbox_after
            .iter()
            .find(|row| row.1 == "book" && row.2 == fixture.book_a.id)
            .unwrap();
        let payload: serde_json::Value = serde_json::from_str(&staged.3).unwrap();
        assert_eq!(payload["title"], "Alpha revised");
    }

    #[test]
    fn migration_replaces_all_four_stale_trigger_bodies() {
        let mut conn = Connection::open_in_memory().unwrap();
        let _fixture = build_v1_fixture(&conn);
        conn.execute_batch(
            "DROP TRIGGER sync_book_insert;
             CREATE TRIGGER sync_book_insert AFTER INSERT ON books
             BEGIN SELECT NEW.data; END;
             DROP TRIGGER sync_book_update;
             CREATE TRIGGER sync_book_update AFTER UPDATE ON books
             BEGIN SELECT NEW.data; END;
             DROP TRIGGER sync_state_insert;
             CREATE TRIGGER sync_state_insert AFTER INSERT ON reading_states
             BEGIN SELECT 1; END;
             DROP TRIGGER sync_state_update;
             CREATE TRIGGER sync_state_update AFTER UPDATE ON reading_states
             BEGIN SELECT 1; END;",
        )
        .unwrap();

        migrate(&mut conn).unwrap();

        assert_triggers_latest(&conn);
        let all = triggers(&conn);
        assert_eq!(all.len(), 4);
        assert!(all
            .iter()
            .all(|(_, sql)| !sql.contains("SELECT NEW.data") && !sql.contains("SELECT 1")));
    }

    #[test]
    fn corrupt_hash_rolls_back_and_next_clean_run_migrates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let fixture = {
            let conn = Connection::open(&path).unwrap();
            build_v1_fixture(&conn)
        };
        {
            let mut conn = Connection::open(&path).unwrap();
            conn.execute(
                "UPDATE books SET data = ?1 WHERE id = ?2",
                params![
                    b"corrupted publication bytes".as_slice(),
                    &fixture.book_b.id
                ],
            )
            .unwrap();
            let snapshot = v1_snapshot(&conn);
            let error = migrate(&mut conn).unwrap_err();
            assert!(matches!(
                error,
                MigrationError::CorruptPublication(PublicationDefect::Fingerprint)
            ));
            assert_eq!(v1_snapshot(&conn), snapshot);
            assert!(!has_table(&conn, "publication_content"));
            assert!(!has_table(&conn, "content_recoverability"));
            assert_eq!(versions(&conn), vec![1]);
        }

        let mut conn = Connection::open(&path).unwrap();
        let data: Vec<u8> = conn
            .query_row(
                "SELECT data FROM books WHERE id = ?1",
                [&fixture.book_b.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(data, b"corrupted publication bytes");
        conn.execute(
            "UPDATE books SET data = ?1 WHERE id = ?2",
            params![fixture.book_b.bytes.as_slice(), &fixture.book_b.id],
        )
        .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2]);
        assert_eq!(content_rows(&conn).len(), 2);
        assert_v2_rerun_changes_nothing(&mut conn);
    }

    #[test]
    fn corrupt_length_rolls_back_without_loss() {
        let mut conn = Connection::open_in_memory().unwrap();
        let fixture = build_v1_fixture(&conn);
        let empty_id = sha_hex(b"");
        conn.execute(
            "UPDATE books SET id = ?1, data = ?2 WHERE id = ?3",
            params![&empty_id, b"".as_slice(), &fixture.book_b.id],
        )
        .unwrap();
        let snapshot = v1_snapshot(&conn);
        let error = migrate(&mut conn).unwrap_err();
        assert!(matches!(
            error,
            MigrationError::CorruptPublication(PublicationDefect::Size)
        ));
        assert_eq!(v1_snapshot(&conn), snapshot);
        assert!(!has_table(&conn, "publication_content"));
        assert_eq!(versions(&conn), vec![1]);

        conn.execute(
            "UPDATE books SET id = ?1, data = ?2 WHERE id = ?3",
            params![
                &fixture.book_b.id,
                fixture.book_b.bytes.as_slice(),
                &empty_id
            ],
        )
        .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2]);
        assert_eq!(content_rows(&conn).len(), 2);
        assert_v2_rerun_changes_nothing(&mut conn);
    }

    #[test]
    fn a_corrupt_row_names_its_failure_category_without_content_or_identity() {
        for (corruption, expected) in [
            (
                "data = x'00'",
                "Stored publication content does not match its identity",
            ),
            (
                "data = x''",
                "Stored publication content has an invalid size",
            ),
            (
                "data = 'private text'",
                "Stored publication content is unreadable",
            ),
        ] {
            let mut conn = Connection::open_in_memory().unwrap();
            let fixture = build_v1_fixture(&conn);
            conn.execute(
                &format!("UPDATE books SET {corruption} WHERE id = ?1"),
                [&fixture.book_b.id],
            )
            .unwrap();

            let error = migrate(&mut conn).unwrap_err();

            assert_eq!(error.to_string(), expected, "{corruption}");
            assert!(!has_table(&conn, "publication_content"));
            assert_eq!(versions(&conn), vec![1]);
        }
    }

    #[test]
    fn injected_failure_after_copy_rolls_back_and_next_run_migrates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let fixture = {
            let conn = Connection::open(&path).unwrap();
            build_v1_fixture(&conn)
        };
        let mut conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER inject_v2_failure BEFORE INSERT ON sync_migrations
             WHEN NEW.version = 2
             BEGIN
                 SELECT RAISE(ABORT, 'injected migration failure');
             END;",
        )
        .unwrap();
        let snapshot = v1_snapshot(&conn);
        let error = migrate(&mut conn).unwrap_err();
        assert!(matches!(error, MigrationError::Sqlite(_)));
        assert_eq!(v1_snapshot(&conn), snapshot);
        assert!(!has_table(&conn, "publication_content"));
        assert_eq!(versions(&conn), vec![1]);
        drop(conn);

        let mut conn = Connection::open(&path).unwrap();
        conn.execute_batch("DROP TRIGGER inject_v2_failure")
            .unwrap();
        let bytes: Vec<u8> = conn
            .query_row(
                "SELECT data FROM books WHERE id = ?1",
                [&fixture.book_a.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(bytes, fixture.book_a.bytes);
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2]);
        let content = content_rows(&conn);
        assert_eq!(content.len(), 2);
        assert_eq!(
            content
                .iter()
                .find(|row| row.0 == fixture.book_a.id)
                .unwrap()
                .5
                .as_deref(),
            Some(fixture.book_a.bytes.as_slice())
        );
        assert_triggers_latest(&conn);
        assert_v2_rerun_changes_nothing(&mut conn);
    }

    #[test]
    fn fresh_database_migrates_to_v2_schema_and_seeds_once() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        for table in [
            "books",
            "reading_states",
            "publication_content",
            "content_recoverability",
            "sync_document",
            "sync_outbox",
            "sync_migrations",
        ] {
            assert!(has_table(&conn, table), "missing table {table}");
        }
        assert!(!has_table(&conn, "sync_provider"));
        assert_eq!(versions(&conn), vec![1, 2]);
        assert_eq!(
            column_names(&conn, "books"),
            vec!["id", "title", "author", "filename", "removed"]
        );
        assert_eq!(
            column_names(&conn, "publication_content"),
            vec![
                "book_id",
                "generation",
                "status",
                "origin",
                "byte_length",
                "data"
            ]
        );
        assert_eq!(document_row(&conn), (0, None));
        assert!(outbox_rows(&conn).is_empty());
        assert!(content_rows(&conn).is_empty());
        assert_triggers_latest(&conn);
        assert_v2_rerun_changes_nothing(&mut conn);

        let id = sha_hex(b"fresh publication");
        assert!(conn
            .execute(
                "INSERT INTO publication_content
                 (book_id, generation, status, origin, byte_length, data)
                 VALUES (?1, 0, 'present', 'import', NULL, X'00')",
                [&id],
            )
            .is_err());
        assert!(conn
            .execute(
                "INSERT INTO publication_content
                 (book_id, generation, status, origin, byte_length, data)
                 VALUES (?1, 0, 'absent', 'import', 1, X'00')",
                [&id],
            )
            .is_err());
        conn.execute(
            "INSERT INTO books (id, title, author, filename)
             VALUES (?1, 'Fresh', 'Author', 'fresh.epub')",
            [&id],
        )
        .unwrap();
        let after_insert = outbox_rows(&conn);
        assert_eq!(after_insert.len(), 1);
        assert_eq!(after_insert[0].1, "book");
        let changes = conn.total_changes();
        migrate(&mut conn).unwrap();
        assert_eq!(conn.total_changes(), changes);
        assert_eq!(outbox_rows(&conn), after_insert);
        assert_eq!(versions(&conn), vec![1, 2]);
    }

    #[test]
    fn unrecognized_journal_shape_does_not_block_or_hide_rows() {
        let mut conn = Connection::open_in_memory().unwrap();
        let fixture = build_v1_fixture(&conn);
        conn.execute(
            "UPDATE sync_document SET document = '{\"version\":1}' WHERE singleton = 1",
            [],
        )
        .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2]);
        let removed: Vec<i64> = {
            let mut statement = conn
                .prepare("SELECT removed FROM books ORDER BY id")
                .unwrap();
            let rows = statement.query_map([], |row| row.get(0)).unwrap();
            rows.collect::<rusqlite::Result<_>>().unwrap()
        };
        assert_eq!(removed, vec![0, 0]);
        assert_eq!(
            document_row(&conn),
            (fixture.revision, Some("{\"version\":1}".to_owned()))
        );
        assert_eq!(content_rows(&conn).len(), 2);
    }

    #[test]
    fn library_only_v1_seeds_initial_outbox_once() {
        let mut conn = Connection::open_in_memory().unwrap();
        create_v1_tables(&conn);
        let book = FixtureBook {
            id: sha_hex(b"library only bytes"),
            title: "Library Only".into(),
            author: "Author".into(),
            filename: "library.epub".into(),
            bytes: b"library only bytes".to_vec(),
        };
        insert_v1_book(&conn, &book);
        let reading_payload = serde_json::json!({
            "id": book.id,
            "cfi": null,
            "highlights": [],
            "wordsPerMinute": 225
        })
        .to_string();
        conn.execute(
            "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)",
            params![&book.id, &reading_payload],
        )
        .unwrap();

        migrate(&mut conn).unwrap();

        assert_eq!(versions(&conn), vec![1, 2]);
        let outbox = outbox_rows(&conn);
        assert_eq!(outbox.len(), 2);
        assert!(outbox.iter().any(|row| row.1 == "book" && row.2 == book.id));
        assert!(outbox
            .iter()
            .any(|row| row.1 == "state" && row.2 == book.id && row.3 == reading_payload));
        assert_eq!(sequence(&conn, "sync_outbox"), Some(2));
        let content = content_rows(&conn);
        assert_eq!(content.len(), 1);
        assert_eq!(content[0].0, book.id);
        assert_eq!(content[0].2, "present");
        assert_eq!(content[0].3, "import");
        assert_eq!(content[0].5.as_deref(), Some(book.bytes.as_slice()));
        assert_eq!(
            reading_rows(&conn),
            vec![(book.id.clone(), reading_payload)]
        );
        assert_triggers_latest(&conn);
        assert_v2_rerun_changes_nothing(&mut conn);
    }

    #[test]
    fn adds_provider_verification_epoch_without_touching_provider_rows() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE sync_provider (
                kind TEXT PRIMARY KEY,
                destination TEXT NOT NULL,
                approved_at TEXT NOT NULL,
                verification TEXT NOT NULL,
                active INTEGER NOT NULL,
                app_key TEXT
            );
            INSERT INTO sync_provider
            VALUES ('webdav', 'https://example.test/minima', '2026-12-01',
                    'verified', 1, NULL);",
        )
        .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(
            column_names(&conn, "sync_provider"),
            vec![
                "kind",
                "destination",
                "approved_at",
                "verification",
                "active",
                "app_key",
                "content_verification_epoch"
            ]
        );
        let row: (String, String, String, String, i64, Option<String>, i64) = conn
            .query_row(
                "SELECT kind, destination, approved_at, verification, active,
                        app_key, content_verification_epoch
                 FROM sync_provider WHERE kind = 'webdav'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(
            row,
            (
                "webdav".to_owned(),
                "https://example.test/minima".to_owned(),
                "2026-12-01".to_owned(),
                "verified".to_owned(),
                1,
                None,
                0
            )
        );
        assert_v2_rerun_changes_nothing(&mut conn);
    }

    fn migrated_v2_connection() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        conn.execute_batch(include_str!("sync_provider_schema.sql"))
            .unwrap();
        conn
    }

    fn set_provider(
        conn: &Connection,
        configuration_id: &str,
        epoch: i64,
        active: bool,
        verification: &str,
    ) {
        conn.execute("DELETE FROM sync_provider", []).unwrap();
        conn.execute(
            "INSERT INTO sync_provider
             (kind, destination, approved_at, verification, active, app_key,
              attempt_revision, grant_id, configuration_id, consent_version,
              consent_destination, consent_categories, journal_completed_at,
              content_verification_epoch)
             VALUES ('webdav', 'https://example.test/minima',
                     '2026-12-14T00:00:00.000Z', ?1, ?2, NULL, 0, NULL, ?3,
                     NULL, NULL, NULL, NULL, ?4)",
            params![verification, i64::from(active), configuration_id, epoch],
        )
        .unwrap();
    }

    fn current_scope(conn: &Connection) -> crate::sync_provider::ContentVerificationScope {
        crate::sync_provider::content_verification_scope(conn)
            .unwrap()
            .unwrap()
    }

    fn insert_book_row(conn: &Connection, id: &str, title: &str, removed: bool) {
        conn.execute(
            "INSERT INTO books (id, title, author, filename, removed)
             VALUES (?1, ?2, 'Author', 'book.epub', ?3)",
            params![id, title, i64::from(removed)],
        )
        .unwrap();
    }

    fn insert_present_content(conn: &Connection, id: &str, origin: &str, bytes: &[u8]) {
        conn.execute(
            "INSERT INTO publication_content
             (book_id, generation, status, origin, byte_length, data)
             VALUES (?1, 0, 'present', ?2, ?3, ?4)",
            params![id, origin, bytes.len() as i64, bytes],
        )
        .unwrap();
    }

    fn insert_book_with_content(conn: &Connection, id: &str, origin: &str, bytes: &[u8]) {
        insert_book_row(conn, id, "Title", false);
        insert_present_content(conn, id, origin, bytes);
    }

    fn full_content_snapshot(
        conn: &Connection,
        book_id: &str,
    ) -> Option<(i64, String, String, Option<i64>, Option<Vec<u8>>)> {
        conn.query_row(
            "SELECT generation, status, origin, byte_length, data
             FROM publication_content WHERE book_id = ?1",
            [book_id],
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
        .optional()
        .unwrap()
    }

    fn evidence_snapshot(
        conn: &Connection,
    ) -> Vec<(String, String, String, i64, String, i64, String)> {
        let mut statement = conn
            .prepare(
                "SELECT evidence_id, book_id, configuration_id, verification_epoch,
                        fingerprint, byte_length, verified_at
                 FROM content_recoverability ORDER BY book_id",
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

    fn insert_evidence(
        conn: &Connection,
        evidence_id: &str,
        book_id: &str,
        configuration_id: &str,
        epoch: i64,
        fingerprint: &str,
        byte_length: i64,
    ) {
        conn.execute(
            "INSERT INTO content_recoverability
             (evidence_id, book_id, configuration_id, verification_epoch,
              fingerprint, byte_length, verified_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '2026-12-14T00:00:00.000Z')",
            params![
                evidence_id,
                book_id,
                configuration_id,
                epoch,
                fingerprint,
                byte_length
            ],
        )
        .unwrap();
    }

    fn verified_copy<'a>(
        evidence_id: &'a str,
        book_id: &'a str,
        byte_length: i64,
    ) -> VerifiedRemoteCopy<'a> {
        VerifiedRemoteCopy {
            evidence_id,
            book_id,
            fingerprint: book_id,
            byte_length,
        }
    }

    #[test]
    fn content_generations_origins_and_expected_states_across_install_and_eviction() {
        let mut conn = Connection::open_in_memory().unwrap();
        let fixture = build_v1_fixture(&conn);
        migrate(&mut conn).unwrap();
        conn.execute_batch(include_str!("sync_provider_schema.sql"))
            .unwrap();

        let id = fixture.book_a.id.clone();
        let bytes = fixture.book_a.bytes.clone();
        let len = bytes.len() as i64;
        assert_eq!(
            read_content_state(&conn, &id).unwrap(),
            Some(ContentState {
                availability: ContentAvailability::Present {
                    generation: 0,
                    byte_length: len,
                },
                origin: ContentOrigin::Import,
            })
        );
        assert_eq!(
            read_expected_content(&conn, &id).unwrap(),
            Some(ContentAvailability::Present {
                generation: 0,
                byte_length: len,
            })
        );
        let book_b = read_book_record(&conn, &fixture.book_b.id)
            .unwrap()
            .unwrap();
        assert_eq!(book_b.metadata.title, fixture.book_b.title);
        assert_eq!(book_b.metadata.filename, fixture.book_b.filename);
        assert!(book_b.removed);
        assert_eq!(
            read_book_record(&conn, "f".repeat(64).as_str()).unwrap(),
            None
        );

        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::OnlyKnownCopy
        );

        // Wrong expected generation leaves the row untouched.
        let before = full_content_snapshot(&conn, &id);
        assert!(matches!(
            evict_content(&conn, &id, 1),
            Err(ContentWriteError::ContentConflict)
        ));
        assert_eq!(full_content_snapshot(&conn, &id), before);

        assert_eq!(
            evict_content(&conn, &id, 0).unwrap(),
            ContentAvailability::Absent { generation: 1 }
        );
        assert_eq!(
            read_content_state(&conn, &id).unwrap(),
            Some(ContentState {
                availability: ContentAvailability::Absent { generation: 1 },
                origin: ContentOrigin::Import,
            })
        );
        assert_eq!(
            full_content_snapshot(&conn, &id),
            Some((1, "absent".to_owned(), "import".to_owned(), None, None))
        );
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::OnlyKnownCopy
        );
        assert!(matches!(
            evict_content(&conn, &id, 1),
            Err(ContentWriteError::NotPresent)
        ));

        assert_eq!(
            install_content(
                &conn,
                &id,
                Some(ContentAvailability::Absent { generation: 1 }),
                &bytes,
                ContentOrigin::Download,
            )
            .unwrap(),
            ContentAvailability::Present {
                generation: 2,
                byte_length: len,
            }
        );
        assert_eq!(
            read_content_state(&conn, &id).unwrap(),
            Some(ContentState {
                availability: ContentAvailability::Present {
                    generation: 2,
                    byte_length: len,
                },
                origin: ContentOrigin::Download,
            })
        );
        assert_eq!(
            full_content_snapshot(&conn, &id).unwrap().4,
            Some(bytes.clone())
        );
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::NotRecoverable
        );

        assert!(matches!(
            install_content(&conn, &id, None, &bytes, ContentOrigin::Download),
            Err(ContentWriteError::AlreadyPresent)
        ));
        assert!(matches!(
            install_content(
                &conn,
                &id,
                Some(ContentAvailability::Present {
                    generation: 2,
                    byte_length: len
                }),
                &bytes,
                ContentOrigin::Download,
            ),
            Err(ContentWriteError::AlreadyPresent)
        ));
        assert!(matches!(
            install_content(
                &conn,
                &id,
                Some(ContentAvailability::Absent { generation: 0 }),
                &bytes,
                ContentOrigin::Download,
            ),
            Err(ContentWriteError::AlreadyPresent)
        ));
        assert!(matches!(
            install_content(&conn, &id, None, b"wrong hash", ContentOrigin::Download),
            Err(ContentWriteError::InvalidContent)
        ));
        assert!(matches!(
            install_content(&conn, &id, None, b"", ContentOrigin::Download),
            Err(ContentWriteError::InvalidContent)
        ));

        // Metadata-only projection creates explicit absent download content.
        let absent_bytes = b"metadata only publication";
        let absent_id = sha_hex(absent_bytes);
        insert_book_row(&conn, &absent_id, "Metadata Only", false);
        assert_eq!(
            create_absent_content(&conn, &absent_id).unwrap(),
            ContentAvailability::Absent { generation: 0 }
        );
        assert_eq!(
            read_content_state(&conn, &absent_id).unwrap(),
            Some(ContentState {
                availability: ContentAvailability::Absent { generation: 0 },
                origin: ContentOrigin::Download,
            })
        );
        assert_eq!(
            full_content_snapshot(&conn, &absent_id),
            Some((0, "absent".to_owned(), "download".to_owned(), None, None))
        );
        assert!(matches!(
            create_absent_content(&conn, &absent_id),
            Err(ContentWriteError::ContentConflict)
        ));
        assert_eq!(
            install_content(
                &conn,
                &absent_id,
                Some(ContentAvailability::Absent { generation: 0 }),
                absent_bytes,
                ContentOrigin::Import,
            )
            .unwrap(),
            ContentAvailability::Present {
                generation: 1,
                byte_length: absent_bytes.len() as i64,
            }
        );
        assert_eq!(
            read_content_state(&conn, &absent_id)
                .unwrap()
                .unwrap()
                .origin,
            ContentOrigin::Import
        );
        assert_eq!(
            evict_content(&conn, &absent_id, 1).unwrap(),
            ContentAvailability::Absent { generation: 2 }
        );
        assert_eq!(
            read_content_state(&conn, &absent_id).unwrap(),
            Some(ContentState {
                availability: ContentAvailability::Absent { generation: 2 },
                origin: ContentOrigin::Import,
            })
        );

        // Initial install on an unknown identity creates generation 0.
        let fresh_bytes = b"initial unknown download";
        let fresh_id = sha_hex(fresh_bytes);
        assert_eq!(
            install_content(&conn, &fresh_id, None, fresh_bytes, ContentOrigin::Download).unwrap(),
            ContentAvailability::Present {
                generation: 0,
                byte_length: fresh_bytes.len() as i64,
            }
        );
        assert_eq!(
            read_content_state(&conn, &fresh_id).unwrap(),
            Some(ContentState {
                availability: ContentAvailability::Present {
                    generation: 0,
                    byte_length: fresh_bytes.len() as i64,
                },
                origin: ContentOrigin::Download,
            })
        );
        assert!(matches!(
            create_absent_content(&conn, &fresh_id),
            Err(ContentWriteError::ContentConflict)
        ));
        let missing_id = sha_hex(b"never stored bytes");
        assert!(matches!(
            install_content(
                &conn,
                &missing_id,
                Some(ContentAvailability::Absent { generation: 0 }),
                b"never stored bytes",
                ContentOrigin::Download,
            ),
            Err(ContentWriteError::ContentConflict)
        ));
        assert!(matches!(
            evict_content(&conn, &missing_id, 0),
            Err(ContentWriteError::NotPresent)
        ));
    }

    #[test]
    fn recoverability_classification_table_matches_exact_order() {
        let conn = migrated_v2_connection();
        let config = "0123456789abcdef0123456789abcdef";
        let epoch = 7;
        set_provider(&conn, config, epoch, true, "verified");
        let bytes = b"classification bytes";
        let id = sha_hex(bytes);
        let len = bytes.len() as i64;
        insert_book_with_content(&conn, &id, "download", bytes);

        insert_evidence(&conn, "ev-exact", &id, config, epoch, &id, len);
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::Verified {
                evidence_id: "ev-exact".to_owned()
            }
        );
        assert_eq!(
            classify_recoverability(&conn, &id, Some("ev-exact")).unwrap(),
            Recoverability::Verified {
                evidence_id: "ev-exact".to_owned()
            }
        );
        assert_eq!(
            classify_recoverability(&conn, &id, Some("ev-other")).unwrap(),
            Recoverability::EvidenceStale
        );

        for (column, value) in [
            ("configuration_id", "'fedcba9876543210fedcba9876543210'"),
            ("verification_epoch", "6"),
            ("byte_length", "999"),
        ] {
            conn.execute("DELETE FROM content_recoverability", [])
                .unwrap();
            insert_evidence(&conn, "ev-exact", &id, config, epoch, &id, len);
            conn.execute(
                &format!("UPDATE content_recoverability SET {column} = {value}"),
                [],
            )
            .unwrap();
            assert_eq!(
                classify_recoverability(&conn, &id, None).unwrap(),
                Recoverability::EvidenceStale,
                "mismatched {column} must classify as evidence-stale"
            );
            assert_eq!(evidence_snapshot(&conn).len(), 1);
        }

        // Inactive/unverified or failed provider leaves the row stale, not deleted.
        conn.execute("DELETE FROM content_recoverability", [])
            .unwrap();
        insert_evidence(&conn, "ev-exact", &id, config, epoch, &id, len);
        for (active, verification) in [(false, "unverified"), (false, "failed")] {
            set_provider(&conn, config, epoch, active, verification);
            assert_eq!(
                classify_recoverability(&conn, &id, None).unwrap(),
                Recoverability::EvidenceStale
            );
            assert_eq!(evidence_snapshot(&conn).len(), 1);
        }
        conn.execute("DELETE FROM sync_provider", []).unwrap();
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::EvidenceStale
        );
        assert_eq!(evidence_snapshot(&conn).len(), 1);

        set_provider(&conn, config, epoch, true, "verified");
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::Verified {
                evidence_id: "ev-exact".to_owned()
            }
        );

        // Missing evidence row classification depends on origin, including import.
        conn.execute("DELETE FROM content_recoverability", [])
            .unwrap();
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::NotRecoverable
        );
        conn.execute(
            "UPDATE publication_content SET origin = 'import' WHERE book_id = ?1",
            [&id],
        )
        .unwrap();
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::OnlyKnownCopy
        );

        // Stale evidence on imported content is still evidence-stale, never only-known-copy.
        insert_evidence(&conn, "ev-old", &id, config, epoch - 1, &id, len);
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::EvidenceStale
        );
        assert_eq!(evidence_snapshot(&conn).len(), 1);

        // Absent content validates evidence length range instead of local length.
        conn.execute(
            "UPDATE publication_content
             SET status = 'absent', byte_length = NULL, data = NULL
             WHERE book_id = ?1",
            [&id],
        )
        .unwrap();
        conn.execute("DELETE FROM content_recoverability", [])
            .unwrap();
        insert_evidence(&conn, "ev-valid-absent", &id, config, epoch, &id, 123);
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::Verified {
                evidence_id: "ev-valid-absent".to_owned()
            }
        );
        for bad_length in [0, MAX_BOOK_BYTES as i64 + 1] {
            conn.execute(
                "UPDATE content_recoverability SET byte_length = ?1",
                [bad_length],
            )
            .unwrap();
            assert_eq!(
                classify_recoverability(&conn, &id, None).unwrap(),
                Recoverability::EvidenceStale
            );
        }

        // Missing content row with no evidence is not-recoverable.
        conn.execute("DELETE FROM publication_content", []).unwrap();
        conn.execute("DELETE FROM content_recoverability", [])
            .unwrap();
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::NotRecoverable
        );
    }

    #[test]
    fn recording_evidence_requires_current_scope_and_exact_facts() {
        let mut conn = migrated_v2_connection();
        let config = "0123456789abcdef0123456789abcdef";
        let epoch = 7;
        set_provider(&conn, config, epoch, true, "verified");
        let bytes = b"evidence bytes";
        let id = sha_hex(bytes);
        let len = bytes.len() as i64;
        insert_book_with_content(&conn, &id, "download", bytes);

        let scope = current_scope(&conn);
        assert!(record_content_evidence(&conn, &scope, &verified_copy("ev-1", &id, len)).unwrap());
        let rows = evidence_snapshot(&conn);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, "ev-1");
        assert_eq!(rows[0].1, id);
        assert_eq!(rows[0].2, config);
        assert_eq!(rows[0].3, epoch);
        assert_eq!(rows[0].4, id);
        assert_eq!(rows[0].5, len);
        assert!(!rows[0].6.is_empty());
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::Verified {
                evidence_id: "ev-1".to_owned()
            }
        );

        // Stale observed scopes and malformed facts write nothing.
        let mut old_epoch = scope.clone();
        old_epoch.verification_epoch = epoch - 1;
        let mut old_config = scope.clone();
        old_config.configuration_id = "fedcba9876543210fedcba9876543210".into();
        let mut inactive = scope.clone();
        inactive.active = false;
        inactive.verification = crate::sync_provider::Verification::Unverified;
        let mut unapproved = scope.clone();
        unapproved.approved_at.clear();

        let other_id = sha_hex(b"other book bytes");
        let other_len = b"other book bytes".len() as i64;
        let baseline = evidence_snapshot(&conn);
        for bad_scope in [&old_epoch, &old_config, &inactive, &unapproved] {
            assert!(
                !record_content_evidence(&conn, bad_scope, &verified_copy("ev-2", &id, len))
                    .unwrap()
            );
            assert_eq!(evidence_snapshot(&conn), baseline);
        }

        let other_fingerprint = sha_hex(b"different bytes");
        for bad_copy in [
            verified_copy("ev-2", &id, 0),
            verified_copy("ev-2", &id, len + 1),
            verified_copy("ev-2", &id, MAX_BOOK_BYTES as i64 + 1),
            verified_copy("", &id, len),
            VerifiedRemoteCopy {
                evidence_id: "ev-2",
                book_id: &id,
                fingerprint: &other_fingerprint,
                byte_length: len,
            },
            VerifiedRemoteCopy {
                evidence_id: "ev-2",
                book_id: "not-a-fingerprint",
                fingerprint: "not-a-fingerprint",
                byte_length: len,
            },
        ] {
            assert!(!record_content_evidence(&conn, &scope, &bad_copy).unwrap());
            assert_eq!(evidence_snapshot(&conn), baseline);
        }

        // An evidence id owned by another book cannot be reused.
        insert_book_with_content(&conn, &other_id, "download", b"other book bytes");
        assert!(record_content_evidence(
            &conn,
            &scope,
            &verified_copy("ev-shared", &other_id, other_len)
        )
        .unwrap());
        let shared_baseline = evidence_snapshot(&conn);
        assert!(
            !record_content_evidence(&conn, &scope, &verified_copy("ev-shared", &id, len)).unwrap()
        );
        assert_eq!(evidence_snapshot(&conn), shared_baseline);

        // A matching current record replaces this book's row in place.
        assert!(record_content_evidence(&conn, &scope, &verified_copy("ev-3", &id, len)).unwrap());
        let rows = evidence_snapshot(&conn);
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows.iter().find(|row| row.1 == id).unwrap().0,
            "ev-3".to_owned()
        );

        // The provider scope is read inside the caller's transaction.
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        tx.execute(
            "UPDATE sync_provider SET content_verification_epoch = ?1",
            [epoch + 1],
        )
        .unwrap();
        let tx_old_scope = scope.clone();
        let tx_new_scope = current_scope(&tx);
        assert_eq!(tx_new_scope.verification_epoch, epoch + 1);
        assert!(!record_content_evidence(
            &tx,
            &tx_old_scope,
            &verified_copy("ev-stale-in-tx", &id, len)
        )
        .unwrap());
        assert!(record_content_evidence(
            &tx,
            &tx_new_scope,
            &verified_copy("ev-current-in-tx", &id, len)
        )
        .unwrap());
        assert_eq!(
            classify_recoverability(&tx, &id, None).unwrap(),
            Recoverability::Verified {
                evidence_id: "ev-current-in-tx".to_owned()
            }
        );
        tx.commit().unwrap();
        assert_eq!(
            classify_recoverability(&conn, &id, None).unwrap(),
            Recoverability::Verified {
                evidence_id: "ev-current-in-tx".to_owned()
            }
        );
    }

    #[test]
    fn remote_object_invalidation_removes_evidence_without_touching_other_rows() {
        let conn = migrated_v2_connection();
        let config = "0123456789abcdef0123456789abcdef";
        let epoch = 3;
        set_provider(&conn, config, epoch, true, "verified");
        let scope = current_scope(&conn);

        let import_bytes = b"imported bytes";
        let import_id = sha_hex(import_bytes);
        insert_book_with_content(&conn, &import_id, "import", import_bytes);
        assert!(record_content_evidence(
            &conn,
            &scope,
            &verified_copy("ev-import", &import_id, import_bytes.len() as i64)
        )
        .unwrap());

        let download_bytes = b"downloaded bytes";
        let download_id = sha_hex(download_bytes);
        insert_book_with_content(&conn, &download_id, "download", download_bytes);
        assert!(record_content_evidence(
            &conn,
            &scope,
            &verified_copy("ev-download", &download_id, download_bytes.len() as i64)
        )
        .unwrap());

        assert!(invalidate_content_evidence(&conn, &import_id).unwrap());
        let rows = evidence_snapshot(&conn);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].1, download_id);
        assert_eq!(
            classify_recoverability(&conn, &import_id, None).unwrap(),
            Recoverability::OnlyKnownCopy
        );
        assert!(!invalidate_content_evidence(&conn, &import_id).unwrap());

        // A scope/epoch change retains a stale row until invalidation removes it.
        set_provider(&conn, config, epoch + 1, true, "verified");
        assert_eq!(
            classify_recoverability(&conn, &download_id, None).unwrap(),
            Recoverability::EvidenceStale
        );
        assert_eq!(evidence_snapshot(&conn).len(), 1);
        assert!(invalidate_content_evidence(&conn, &download_id).unwrap());
        assert!(evidence_snapshot(&conn).is_empty());
        assert_eq!(
            classify_recoverability(&conn, &download_id, None).unwrap(),
            Recoverability::NotRecoverable
        );
        assert!(!invalidate_content_evidence(&conn, &download_id).unwrap());
    }

    #[test]
    fn availability_expected_metadata_and_recoverability_helpers_never_read_blob_or_notes() {
        let conn = migrated_v2_connection();
        // Remove the BLOB column entirely: any helper that selects
        // publication_content.data would fail at prepare/query time.
        conn.execute_batch(
            "DROP TABLE publication_content;
             CREATE TABLE publication_content (
                 book_id TEXT PRIMARY KEY NOT NULL,
                 generation INTEGER NOT NULL CHECK(generation >= 0),
                 status TEXT NOT NULL CHECK(status IN ('present','absent')),
                 origin TEXT NOT NULL CHECK(origin IN ('import','download')),
                 byte_length INTEGER NULL
             );",
        )
        .unwrap();
        let bytes = b"blob-free row";
        let id = sha_hex(bytes);
        let len = bytes.len() as i64;
        insert_book_row(&conn, &id, "No Blob", false);
        conn.execute(
            "INSERT INTO publication_content
             (book_id, generation, status, origin, byte_length)
             VALUES (?1, 0, 'present', 'download', ?2)",
            params![&id, len],
        )
        .unwrap();
        let sentinel = "SENTINEL-NOTE-TEXT";
        conn.execute(
            "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)",
            params![&id, format!("{{\"note\":\"{sentinel}\"}}")],
        )
        .unwrap();
        set_provider(
            &conn,
            "0123456789abcdef0123456789abcdef",
            4,
            true,
            "verified",
        );

        let state = read_content_state(&conn, &id).unwrap().unwrap();
        assert_eq!(
            state.availability,
            ContentAvailability::Present {
                generation: 0,
                byte_length: len,
            }
        );
        let expected = read_expected_content(&conn, &id).unwrap().unwrap();
        assert_eq!(expected, state.availability);
        let record = read_book_record(&conn, &id).unwrap().unwrap();
        assert_eq!(record.metadata.title, "No Blob");
        assert!(!record.removed);

        let scope = current_scope(&conn);
        assert!(
            record_content_evidence(&conn, &scope, &verified_copy("ev-noblob", &id, len)).unwrap()
        );
        let recoverability = classify_recoverability(&conn, &id, None).unwrap();
        assert_eq!(
            recoverability,
            Recoverability::Verified {
                evidence_id: "ev-noblob".to_owned()
            }
        );
        assert!(!format!("{state:?}{expected:?}{record:?}{recoverability:?}").contains(sentinel));

        for sql in [
            CONTENT_STATE_SELECT,
            EXPECTED_CONTENT_SELECT,
            BOOK_RECORD_SELECT,
            EVIDENCE_SELECT,
        ] {
            let lower = sql.to_ascii_lowercase();
            assert!(!lower.contains("data"), "helper selected data: {sql}");
            assert!(!lower.contains("note"), "helper selected note: {sql}");
            assert!(!lower.contains("payload"), "helper selected payload: {sql}");
            assert!(
                !lower.contains("reading_states"),
                "helper selected reading state: {sql}"
            );
        }
    }

    #[test]
    fn journal_v2_document_with_finished_marker_still_derives_removed_books() {
        // Shared fixture written by the TypeScript encoder; a book tombstone is
        // appended after the enriched book value and the finished marker.
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("journal_v2_fixture.json")).unwrap();
        let id = fixture["bookId"].as_str().unwrap().to_owned();
        let mut journal: serde_json::Value =
            serde_json::from_str(fixture["encoded"].as_str().unwrap()).unwrap();
        let book_op = journal["operations"][0]["id"].clone();
        let tombstone = "00000000-0000-4000-8000-000000000009";
        journal["operations"].as_array_mut().unwrap().push(json!({
            "id": tombstone, "kind": "book", "bookId": id, "parents": [book_op], "value": null
        }));
        let document = json!({
            "version": 1,
            "deviceId": "device",
            "journal": journal,
            "observed": { format!("{id}/book"): tombstone }
        })
        .to_string();
        let books = vec![LegacyBook {
            id: id.clone(),
            title: "Il nome della rosa".into(),
            author: "Umberto Eco".into(),
            filename: "rosa.epub".into(),
        }];
        assert_eq!(
            derive_removed_books(Some(&document), &books),
            HashSet::from([id])
        );
    }
}
