/* SPDX-License-Identifier: MPL-2.0 */
use crate::content_store::{self, ContentAvailability, ContentOrigin};
use crate::reader_lease::WindowId;
use crate::reading_store::validate_id;
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::{ipc::Response, Manager, State};

pub(crate) const MAX_BOOK_BYTES: usize = 50 * 1024 * 1024;

const LIBRARY_LIST_SELECT: &str = "SELECT b.id, b.title, b.author, b.filename,
            b.title_sort, b.authors_json, b.published, b.series, b.series_index, b.language
     FROM books b JOIN publication_content c ON c.book_id = b.id
     WHERE b.removed = 0 AND c.status = 'present'
     ORDER BY b.title COLLATE NOCASE, b.id";
const PUBLIC_CONTENT_SELECT: &str = "SELECT b.removed, c.status, c.byte_length, c.data
     FROM books b LEFT JOIN publication_content c ON c.book_id = b.id
     WHERE b.id = ?1";
const RETAINED_CONTENT_SELECT: &str =
    "SELECT status, byte_length, data FROM publication_content WHERE book_id = ?1";

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

fn caller_authorization_rejected() -> SyncError {
    SyncError::new(SyncErrorCode::CallerAuthorizationRejected)
}

/// The fixed refusal for a globally removed identity; callers that need to
/// tell it from a storage failure compare against it.
pub(crate) fn hidden_access_message() -> String {
    invalid_request().message.to_owned()
}

/// What [`LibraryStore::insert_if_missing`] changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum InsertOutcome {
    /// The catalog row or its content was absent and is now present.
    Inserted,
    /// Row and content were already present; nothing was written.
    AlreadyPresent,
}

/// Longest title or author, in bytes. The one bound, shared with the metadata of a
/// discovered file (`materialization_store::validate_remote_catalog_metadata`).
pub(crate) const MAX_CATALOG_TEXT_BYTES: usize = 4096;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BookMetadata {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) author: String,
    pub(crate) filename: String,
}

impl BookMetadata {
    /// Apply the same metadata limits to imports and remote catalog updates.
    pub(crate) fn validate(&self) -> Result<(), String> {
        validate_id(&self.id)?;
        if self.title.len() > MAX_CATALOG_TEXT_BYTES
            || self.author.len() > MAX_CATALOG_TEXT_BYTES
            || self.filename.len() > 1024
            || !self.filename.to_ascii_lowercase().ends_with(".epub")
        {
            return Err("Invalid publication metadata".into());
        }
        Ok(())
    }

    /// Check immutable bytes against the catalog identity before persistence.
    pub(crate) fn validate_bytes(&self, bytes: &[u8]) -> Result<(), String> {
        if bytes.is_empty() || bytes.len() > MAX_BOOK_BYTES {
            return Err("Invalid publication size".into());
        }
        if format!("{:x}", Sha256::digest(bytes)) != self.id {
            return Err("Publication fingerprint mismatch".into());
        }
        Ok(())
    }
}

/// Longest stored series name, author name or author sort key, in bytes.
const MAX_CATALOG_NAME_BYTES: usize = 1024;
const MAX_CATALOG_AUTHORS: usize = 32;
/// Longest stored language tag, in bytes.
const MAX_LANGUAGE_BYTES: usize = 35;

/// One author as stored in `books.authors_json`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogAuthor {
    pub(crate) name: String,
    pub(crate) sort: String,
}

/// One library row as the grid reads it. Separate from [`BookMetadata`], which stays
/// the import payload, journal value and compare-and-swap row.
///
/// Every enriched field is a device-local cache of the EPUB's own metadata. It is
/// `None` when the column is NULL or does not hold a value within its bounds, so
/// one bad cache entry never hides a book or fails the listing.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryEntry {
    #[serde(flatten)]
    pub(crate) book: BookMetadata,
    pub(crate) title_sort: Option<String>,
    pub(crate) authors: Option<Vec<CatalogAuthor>>,
    /// `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, as stored.
    pub(crate) published: Option<String>,
    pub(crate) series: Option<String>,
    pub(crate) series_index: Option<f64>,
    pub(crate) language: Option<String>,
}

/// A stored value as non-blank UTF-8 text of at most `max_bytes`; any other
/// SQLite type, invalid UTF-8 or an out-of-bounds length reads as absent.
fn catalog_text(value: ValueRef<'_>, max_bytes: usize) -> Option<&str> {
    value
        .as_str()
        .ok()
        .filter(|text| text.len() <= max_bytes && !text.trim().is_empty())
}

/// All or nothing: a partial author list would misattribute the book.
fn catalog_authors(value: ValueRef<'_>) -> Option<Vec<CatalogAuthor>> {
    let authors: Vec<CatalogAuthor> = serde_json::from_str(value.as_str().ok()?).ok()?;
    let bounded = |text: &str| text.len() <= MAX_CATALOG_NAME_BYTES && !text.trim().is_empty();
    ((1..=MAX_CATALOG_AUTHORS).contains(&authors.len())
        && authors
            .iter()
            .all(|author| bounded(&author.name) && bounded(&author.sort)))
    .then_some(authors)
}

/// The shape `YYYY(-MM(-DD)?)?` only; calendar validity is not checked.
fn is_publication_date(text: &str) -> bool {
    matches!(text.len(), 4 | 7 | 10)
        && text.bytes().enumerate().all(|(position, byte)| {
            if position == 4 || position == 7 {
                byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadPublicationInput {
    book_id: String,
}

fn book_removed(connection: &Connection, id: &str) -> rusqlite::Result<Option<bool>> {
    connection
        .query_row("SELECT removed FROM books WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()
}

fn stored_bytes_are_valid(id: &str, bytes: &[u8], byte_length: i64) -> bool {
    i64::try_from(bytes.len()).ok() == Some(byte_length)
        && !bytes.is_empty()
        && bytes.len() <= MAX_BOOK_BYTES
        && format!("{:x}", Sha256::digest(bytes)) == id
}

pub struct LibraryStore(Connection);
pub type ManagedLibrary = Mutex<LibraryStore>;

impl LibraryStore {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::initialize(Connection::open(path)?)
    }

    fn initialize(connection: Connection) -> rusqlite::Result<Self> {
        let mut connection = connection;
        connection.busy_timeout(Duration::from_secs(5))?;
        content_store::migrate(&mut connection)?;
        crate::catalog_schema::migrate(&mut connection)?;
        Ok(Self(connection))
    }

    /// Present, non-removed books with their cached enriched metadata.
    ///
    /// # Errors
    ///
    /// Returns the SQLite message when the query or an identity column fails. A
    /// malformed enriched column is not an error: that field reads as `None`.
    pub(crate) fn list(&self) -> Result<Vec<LibraryEntry>, String> {
        let mut statement = self
            .0
            .prepare(LIBRARY_LIST_SELECT)
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok(LibraryEntry {
                    book: BookMetadata {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        author: row.get(2)?,
                        filename: row.get(3)?,
                    },
                    title_sort: catalog_text(row.get_ref(4)?, MAX_CATALOG_TEXT_BYTES)
                        .map(str::to_owned),
                    authors: catalog_authors(row.get_ref(5)?),
                    published: row
                        .get_ref(6)?
                        .as_str()
                        .ok()
                        .filter(|text| is_publication_date(text))
                        .map(str::to_owned),
                    series: catalog_text(row.get_ref(7)?, MAX_CATALOG_NAME_BYTES)
                        .map(str::to_owned),
                    series_index: match row.get_ref(8)? {
                        ValueRef::Real(index) => Some(index),
                        ValueRef::Integer(index) => Some(index as f64),
                        ValueRef::Null | ValueRef::Text(_) | ValueRef::Blob(_) => None,
                    }
                    .filter(|index| index.is_finite()),
                    language: catalog_text(row.get_ref(9)?, MAX_LANGUAGE_BYTES)
                        .filter(|tag| {
                            tag.bytes()
                                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                        })
                        .map(str::to_owned),
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())
    }

    fn read(&self, id: &str) -> Result<Vec<u8>, String> {
        validate_id(id)?;
        let row: Option<(bool, Option<String>, Option<i64>, Option<Vec<u8>>)> = self
            .0
            .query_row(PUBLIC_CONTENT_SELECT, [id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .optional()
            .map_err(|e| e.to_string())?;
        let (removed, status, byte_length, data) =
            row.ok_or_else(|| "Publication not found".to_string())?;
        if removed {
            return Err(hidden_access_message());
        }
        match status.as_deref() {
            Some("present") => match (byte_length, data) {
                (Some(length), Some(bytes)) if stored_bytes_are_valid(id, &bytes, length) => {
                    Ok(bytes)
                }
                _ => Err("Stored publication content is corrupt".to_string()),
            },
            Some("absent") | None => Err("Publication not found".into()),
            Some(_) => Err("Stored publication content is corrupt".to_string()),
        }
    }

    pub(crate) fn read_publication_v2(&self, id: &str) -> Result<Vec<u8>, SyncError> {
        if validate_id(id).is_err() {
            return Err(invalid_request());
        }
        let row: Option<(bool, Option<String>, Option<i64>, Option<Vec<u8>>)> = self
            .0
            .query_row(PUBLIC_CONTENT_SELECT, [id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .optional()
            .map_err(|_| storage_error())?;
        let Some((removed, status, byte_length, data)) = row else {
            return Err(invalid_request());
        };
        if removed {
            return Err(invalid_request());
        }
        match status.as_deref() {
            Some("present") => match (byte_length, data) {
                (Some(length), Some(bytes)) if stored_bytes_are_valid(id, &bytes, length) => {
                    Ok(bytes)
                }
                _ => Err(storage_error()),
            },
            Some("absent") | None => Err(invalid_request()),
            Some(_) => Err(storage_error()),
        }
    }

    /// Read retained bytes by publication identity regardless of visibility.
    ///
    /// Crate-private only: this exists so a future approved restoration can
    /// recover bytes for a removed identity without exposing them through any
    /// library, catalog, reader or legacy IPC path.
    pub(crate) fn read_retained_publication(&self, id: &str) -> Result<Option<Vec<u8>>, SyncError> {
        if validate_id(id).is_err() {
            return Err(invalid_request());
        }
        let row: Option<(String, Option<i64>, Option<Vec<u8>>)> = self
            .0
            .query_row(RETAINED_CONTENT_SELECT, [id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .optional()
            .map_err(|_| storage_error())?;
        let Some((status, byte_length, data)) = row else {
            return Ok(None);
        };
        match status.as_str() {
            "present" => match (byte_length, data) {
                (Some(length), Some(bytes)) if stored_bytes_are_valid(id, &bytes, length) => {
                    Ok(Some(bytes))
                }
                _ => Err(storage_error()),
            },
            "absent" => Ok(None),
            _ => Err(storage_error()),
        }
    }

    /// Import a publication without replacing anything already retained.
    ///
    /// A new identity gets its catalog row and bytes. A known identity whose
    /// bytes were evicted gets only its bytes back, as an imported copy: the
    /// generation advances while metadata, reading state and sync history stay
    /// untouched and nothing is staged for sync. Present content is kept and
    /// reported as [`InsertOutcome::AlreadyPresent`].
    ///
    /// # Errors
    ///
    /// Rejects invalid metadata or bytes, a globally removed identity and
    /// storage failures, writing nothing.
    pub(crate) fn insert_if_missing(
        &mut self,
        book: &BookMetadata,
        bytes: &[u8],
    ) -> Result<InsertOutcome, String> {
        book.validate()?;
        book.validate_bytes(bytes)?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let mut outcome = InsertOutcome::AlreadyPresent;
        match book_removed(&tx, &book.id).map_err(|e| e.to_string())? {
            Some(true) => return Err(hidden_access_message()),
            Some(false) => {}
            None => {
                tx.execute(
                    "INSERT INTO books (id, title, author, filename) VALUES (?1, ?2, ?3, ?4)",
                    params![&book.id, &book.title, &book.author, &book.filename],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        let content =
            content_store::read_expected_content(&tx, &book.id).map_err(|e| e.to_string())?;
        if !matches!(content, Some(ContentAvailability::Present { .. })) {
            content_store::install_content(&tx, &book.id, content, bytes, ContentOrigin::Import)
                .map_err(|e| e.to_string())?;
            outcome = InsertOutcome::Inserted;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(outcome)
    }
}

#[tauri::command]
pub fn list_library(store: State<'_, ManagedLibrary>) -> Result<Vec<LibraryEntry>, String> {
    store
        .lock()
        .map_err(|_| "Library lock poisoned".to_string())?
        .list()
}

#[tauri::command]
pub fn read_publication(id: String, store: State<'_, ManagedLibrary>) -> Result<Response, String> {
    let bytes = store
        .lock()
        .map_err(|_| "Library lock poisoned".to_string())?
        .read(&id)?;
    Ok(Response::new(bytes))
}

/// Command core for `read_publication_v2`, testable without a WebView.
pub(crate) fn read_publication_v2_for(
    store: &ManagedLibrary,
    window: &WindowId,
    input: ReadPublicationInput,
) -> Result<Vec<u8>, SyncError> {
    if !window.is_trusted() {
        return Err(caller_authorization_rejected());
    }
    store
        .lock()
        .map_err(|_| storage_error())?
        .read_publication_v2(&input.book_id)
}

/// Runs on the blocking pool: it reads up to 50 MiB and may wait on SQLite.
#[tauri::command]
pub(crate) async fn read_publication_v2<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    input: ReadPublicationInput,
) -> Result<Response, SyncError> {
    let window = WindowId::from_webview(&webview);
    tauri::async_runtime::spawn_blocking(move || {
        let store = webview.state::<ManagedLibrary>();
        read_publication_v2_for(store.inner(), &window, input).map(Response::new)
    })
    .await
    .map_err(|_| SyncError::new(SyncErrorCode::StorageError))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content_store::{ContentState, Recoverability};
    use crate::reader_lease::WindowId;
    use crate::sync_http::{SyncError, SyncErrorCode};
    use std::sync::Mutex;

    fn book(bytes: &[u8]) -> BookMetadata {
        BookMetadata {
            id: format!("{:x}", Sha256::digest(bytes)),
            title: "Test".into(),
            author: "Author".into(),
            filename: "test.epub".into(),
        }
    }

    fn store() -> LibraryStore {
        LibraryStore::initialize(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn trusted_window() -> WindowId {
        WindowId::from_parts("main", Some("tauri://localhost/index.html"))
    }

    fn set_removed(store: &LibraryStore, id: &str, removed: bool) {
        store
            .0
            .execute(
                "UPDATE books SET removed = ?2 WHERE id = ?1",
                rusqlite::params![id, i64::from(removed)],
            )
            .unwrap();
    }

    fn set_absent(store: &LibraryStore, id: &str) {
        store
            .0
            .execute(
                "UPDATE publication_content
                 SET generation = 1, status = 'absent', byte_length = NULL, data = NULL
                 WHERE book_id = ?1",
                [id],
            )
            .unwrap();
    }

    fn corrupt_content(store: &LibraryStore, id: &str) {
        store
            .0
            .execute(
                "UPDATE publication_content SET data = ?2, byte_length = 1 WHERE book_id = ?1",
                rusqlite::params![id, vec![0_u8]],
            )
            .unwrap();
    }

    fn delete_content(store: &LibraryStore, id: &str) {
        store
            .0
            .execute("DELETE FROM publication_content WHERE book_id = ?1", [id])
            .unwrap();
    }

    fn insert_absent_metadata(store: &LibraryStore, id: &str, title: &str) {
        store
            .0
            .execute(
                "INSERT INTO books (id, title, author, filename, removed)
                 VALUES (?1, ?2, 'Author', 'test.epub', 0)",
                rusqlite::params![id, title],
            )
            .unwrap();
        store
            .0
            .execute(
                "INSERT INTO publication_content
                 (book_id, generation, status, origin, byte_length, data)
                 VALUES (?1, 0, 'absent', 'download', NULL, NULL)",
                [id],
            )
            .unwrap();
    }

    fn outbox_rows(store: &LibraryStore) -> Vec<(String, String, String)> {
        let mut statement = store
            .0
            .prepare("SELECT kind, book_id, payload FROM sync_outbox ORDER BY sequence")
            .unwrap();
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    }

    fn columns(store: &LibraryStore, table: &str) -> Vec<String> {
        let mut statement = store
            .0
            .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
            .unwrap();
        let rows = statement.query_map([], |row| row.get(0)).unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    }

    #[test]
    fn catalog_and_publication_round_trip() {
        let mut store = store();
        let data = b"publication bytes";
        let book = book(data);
        assert!(store.list().unwrap().is_empty());
        store.insert_if_missing(&book, data).unwrap();
        assert_eq!(listed_books(&store), vec![book.clone()]);
        assert_eq!(store.read(&book.id).unwrap(), data);
    }

    #[test]
    fn repeated_import_does_not_replace_catalog_entry() {
        let mut store = store();
        let data = b"same publication";
        let original = book(data);
        store.insert_if_missing(&original, data).unwrap();
        let mut duplicate = original.clone();
        duplicate.title = "Another title".into();
        store.insert_if_missing(&duplicate, data).unwrap();
        assert_eq!(listed_books(&store), vec![original]);
    }

    fn content_state(store: &LibraryStore, id: &str) -> ContentState {
        content_store::read_content_state(&store.0, id)
            .unwrap()
            .unwrap()
    }

    fn retained_rows(store: &LibraryStore) -> (String, i64, Option<String>) {
        let state = store
            .0
            .query_row("SELECT payload FROM reading_states", [], |row| row.get(0))
            .unwrap();
        let (revision, document) = store
            .0
            .query_row(
                "SELECT revision, document FROM sync_document WHERE singleton = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        (state, revision, document)
    }

    #[test]
    fn importing_an_evicted_publication_restores_bytes_and_keeps_retained_data() {
        let mut store = store();
        let data = b"evicted publication";
        let original = book(data);
        store.insert_if_missing(&original, data).unwrap();
        store
            .0
            .execute(
                "INSERT INTO reading_states (book_id, payload) VALUES (?1, 'notes')",
                [&original.id],
            )
            .unwrap();
        store
            .0
            .execute_batch(
                "UPDATE sync_document SET revision = 7, document = 'history';
                 DELETE FROM sync_outbox;",
            )
            .unwrap();
        content_store::evict_content(&store.0, &original.id, 0).unwrap();
        let retained = retained_rows(&store);
        let mut renamed = original.clone();
        renamed.title = "Another title".into();

        store.insert_if_missing(&renamed, data).unwrap();

        assert_eq!(store.read(&original.id).unwrap(), data);
        assert_eq!(listed_books(&store), vec![original.clone()]);
        let restored = ContentState {
            availability: ContentAvailability::Present {
                generation: 2,
                byte_length: data.len() as i64,
            },
            origin: ContentOrigin::Import,
        };
        assert_eq!(content_state(&store, &original.id), restored);
        assert_eq!(retained_rows(&store), retained);
        assert!(outbox_rows(&store).is_empty());

        store.insert_if_missing(&original, data).unwrap();
        assert_eq!(content_state(&store, &original.id), restored);
    }

    #[test]
    fn importing_an_absent_download_makes_it_the_only_known_copy() {
        let mut store = store();
        let data = b"remote publication";
        let entry = book(data);
        insert_absent_metadata(&store, &entry.id, "Remote");
        let outbox = outbox_rows(&store);

        store.insert_if_missing(&entry, data).unwrap();

        assert_eq!(store.read(&entry.id).unwrap(), data);
        assert_eq!(
            content_state(&store, &entry.id),
            ContentState {
                availability: ContentAvailability::Present {
                    generation: 1,
                    byte_length: data.len() as i64,
                },
                origin: ContentOrigin::Import,
            }
        );
        assert_eq!(
            content_store::classify_recoverability(&store.0, &entry.id, None).unwrap(),
            Recoverability::OnlyKnownCopy
        );
        assert_eq!(outbox_rows(&store), outbox);
    }

    #[test]
    fn importing_a_removed_and_evicted_publication_is_rejected_without_writes() {
        let mut store = store();
        let data = b"removed publication";
        let entry = book(data);
        store.insert_if_missing(&entry, data).unwrap();
        content_store::evict_content(&store.0, &entry.id, 0).unwrap();
        set_removed(&store, &entry.id, true);
        let before = content_state(&store, &entry.id);

        assert_eq!(
            store.insert_if_missing(&entry, data),
            Err(hidden_access_message())
        );
        assert_eq!(content_state(&store, &entry.id), before);
    }

    #[test]
    fn insert_if_missing_reports_inserted_then_already_present() {
        let mut store = store();
        let data = b"outcome publication";
        let entry = book(data);

        assert_eq!(
            store.insert_if_missing(&entry, data),
            Ok(InsertOutcome::Inserted)
        );
        assert_eq!(
            store.insert_if_missing(&entry, data),
            Ok(InsertOutcome::AlreadyPresent)
        );
        content_store::evict_content(&store.0, &entry.id, 0).unwrap();
        assert_eq!(
            store.insert_if_missing(&entry, data),
            Ok(InsertOutcome::Inserted)
        );
    }

    #[test]
    fn rejects_wrong_fingerprint_and_invalid_metadata() {
        let mut store = store();
        let mut entry = book(b"publication");
        assert!(store.insert_if_missing(&entry, b"different").is_err());
        entry.filename = "book.pdf".into();
        assert!(store.insert_if_missing(&entry, b"publication").is_err());
        assert!(store.read("../book").is_err());
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn opening_a_v1_fixture_migrates_and_reads_separated_content() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("minima.sqlite3");
        let data = b"legacy publication bytes";
        let id = format!("{:x}", Sha256::digest(data));
        {
            let connection = Connection::open(&db).unwrap();
            connection
                .execute_batch(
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
            connection
                .execute(
                    "INSERT INTO books (id, title, author, filename, data)
                     VALUES (?1, 'Legacy', 'Author', 'legacy.epub', ?2)",
                    rusqlite::params![&id, data.as_slice()],
                )
                .unwrap();
        }

        let store = LibraryStore::open(&db).unwrap();
        assert!(!columns(&store, "books").contains(&"data".to_string()));
        let (generation, status, origin, byte_length): (i64, String, String, i64) = store
            .0
            .query_row(
                "SELECT generation, status, origin, byte_length
                 FROM publication_content WHERE book_id = ?1",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(generation, 0);
        assert_eq!(status, "present");
        assert_eq!(origin, "import");
        assert_eq!(byte_length, i64::try_from(data.len()).unwrap());
        assert_eq!(store.read_publication_v2(&id).unwrap(), data);
        assert_eq!(store.list().unwrap().len(), 1);
    }

    #[test]
    fn list_library_returns_only_present_nonremoved_metadata() {
        let mut store = store();
        let present = book(b"present publication");
        let removed = book(b"removed publication");
        let absent_id = format!("{:064x}", 7_u64);
        store
            .insert_if_missing(&present, b"present publication")
            .unwrap();
        store
            .insert_if_missing(&removed, b"removed publication")
            .unwrap();
        set_removed(&store, &removed.id, true);
        insert_absent_metadata(&store, &absent_id, "Absent");
        assert_eq!(listed_books(&store), vec![present]);
    }

    #[test]
    fn list_library_never_selects_or_changes_publication_blob() {
        let mut store = store();
        let data = b"blob sentinel publication bytes";
        let entry = book(data);
        store.insert_if_missing(&entry, data).unwrap();
        let before = store.read_retained_publication(&entry.id).unwrap();
        assert_eq!(before.as_deref(), Some(&data[..]));

        assert_eq!(listed_books(&store), vec![entry.clone()]);
        assert_eq!(store.read_retained_publication(&entry.id).unwrap(), before);
        assert!(!LIBRARY_LIST_SELECT.contains("data"));
        assert!(!LIBRARY_LIST_SELECT.to_ascii_lowercase().contains("blob"));

        // Prove at runtime that listing does not select publication_content.data:
        // the query still succeeds when that column does not exist.
        store
            .0
            .execute_batch(
                "DROP TABLE publication_content;
                 CREATE TABLE publication_content (
                    book_id TEXT PRIMARY KEY NOT NULL,
                    generation INTEGER NOT NULL,
                    status TEXT NOT NULL,
                    origin TEXT NOT NULL,
                    byte_length INTEGER NULL
                 );",
            )
            .unwrap();
        store
            .0
            .execute(
                "INSERT INTO publication_content
                 (book_id, generation, status, origin, byte_length)
                 VALUES (?1, 0, 'present', 'import', 1)",
                [&entry.id],
            )
            .unwrap();
        assert_eq!(listed_books(&store), vec![entry]);
    }

    fn listed_books(store: &LibraryStore) -> Vec<BookMetadata> {
        store
            .list()
            .unwrap()
            .into_iter()
            .map(|entry| entry.book)
            .collect()
    }

    fn enriched_store(data: &[u8]) -> (LibraryStore, BookMetadata) {
        let mut store = store();
        let entry = book(data);
        store.insert_if_missing(&entry, data).unwrap();
        (store, entry)
    }

    /// Set one enriched column of one row from a SQL literal, so the stored type is exact.
    fn set_column(store: &LibraryStore, id: &str, column: &str, literal: &str) {
        let sql = format!("UPDATE books SET {column} = {literal} WHERE id = ?1");
        assert_eq!(store.0.execute(&sql, [id]).unwrap(), 1);
    }

    fn quoted(text: &str) -> String {
        format!("'{}'", text.replace('\'', "''"))
    }

    fn authors_literal(count: usize, name: &str, sort: &str) -> String {
        let author = serde_json::json!({ "name": name, "sort": sort });
        quoted(&serde_json::Value::Array(vec![author; count]).to_string())
    }

    const FILLED: [(&str, &str); 6] = [
        ("title_sort", "'Test, The'"),
        (
            "authors_json",
            r#"'[{"name":"Italo Calvino","sort":"Calvino, Italo"}]'"#,
        ),
        ("published", "'0101-01-01'"),
        ("series", "'Cosmicomics'"),
        ("series_index", "2.5"),
        ("language", "'it-IT'"),
    ];

    fn filled_entry(book: BookMetadata) -> LibraryEntry {
        LibraryEntry {
            book,
            title_sort: Some("Test, The".into()),
            authors: Some(vec![CatalogAuthor {
                name: "Italo Calvino".into(),
                sort: "Calvino, Italo".into(),
            }]),
            published: Some("0101-01-01".into()),
            series: Some("Cosmicomics".into()),
            series_index: Some(2.5),
            language: Some("it-IT".into()),
        }
    }

    fn empty_entry(book: BookMetadata) -> LibraryEntry {
        LibraryEntry {
            book,
            title_sort: None,
            authors: None,
            published: None,
            series: None,
            series_index: None,
            language: None,
        }
    }

    #[test]
    fn list_library_returns_every_filled_enriched_column_unchanged() {
        let (store, entry) = enriched_store(b"filled publication");
        for (column, literal) in FILLED {
            set_column(&store, &entry.id, column, literal);
        }
        assert_eq!(store.list().unwrap(), vec![filled_entry(entry)]);
    }

    #[test]
    fn list_library_lists_a_row_with_null_enriched_columns() {
        let (store, entry) = enriched_store(b"bare publication");
        assert_eq!(store.list().unwrap(), vec![empty_entry(entry.clone())]);
        set_column(&store, &entry.id, "metadata_checked", "'failed'");
        assert_eq!(store.list().unwrap(), vec![empty_entry(entry)]);
    }

    #[test]
    fn list_library_nulls_only_the_corrupt_enriched_column() {
        let long = "x".repeat(1025);
        let cases: Vec<(&str, String)> = vec![
            ("title_sort", "'   '".into()),
            ("title_sort", quoted(&"x".repeat(4097))),
            ("title_sort", "x'00'".into()),
            ("title_sort", "CAST(x'ff' AS TEXT)".into()),
            ("authors_json", "'not json'".into()),
            ("authors_json", "'[]'".into()),
            ("authors_json", "'{}'".into()),
            ("authors_json", r#"'[{"name":"A"}]'"#.into()),
            (
                "authors_json",
                r#"'[{"name":"A","sort":"A"},{"name":" ","sort":"B"}]'"#.into(),
            ),
            ("authors_json", authors_literal(33, "A", "A")),
            ("authors_json", authors_literal(1, &long, "A")),
            ("authors_json", authors_literal(1, "A", &long)),
            ("authors_json", "x'00'".into()),
            ("authors_json", "CAST(x'ff' AS TEXT)".into()),
            ("published", "'1813-13-99x'".into()),
            ("published", "'813'".into()),
            ("published", "'1813-1'".into()),
            ("published", "'1813/01'".into()),
            ("published", "'1813-01-01-01'".into()),
            ("published", "x'00'".into()),
            ("published", "CAST(x'ff' AS TEXT)".into()),
            ("series", "''".into()),
            ("series", quoted(&long)),
            ("series", "x'00'".into()),
            ("series", "CAST(x'ff' AS TEXT)".into()),
            ("series_index", "9e999".into()),
            ("series_index", "'first'".into()),
            ("series_index", "x'00'".into()),
            ("language", "''".into()),
            ("language", "'en US'".into()),
            ("language", "'en<'".into()),
            ("language", quoted(&"a".repeat(36))),
            ("language", "x'00'".into()),
            ("language", "CAST(x'ff' AS TEXT)".into()),
        ];
        for (corrupted, literal) in cases {
            let (mut store, entry) = enriched_store(b"corrupt publication");
            let good_data: &[u8] = b"good publication";
            let mut good = book(good_data);
            good.title = "Zulu".into();
            store.insert_if_missing(&good, good_data).unwrap();
            for (column, value) in FILLED {
                set_column(&store, &entry.id, column, value);
                set_column(&store, &good.id, column, value);
            }
            set_column(&store, &entry.id, corrupted, &literal);

            let mut expected = filled_entry(entry);
            match corrupted {
                "title_sort" => expected.title_sort = None,
                "authors_json" => expected.authors = None,
                "published" => expected.published = None,
                "series" => expected.series = None,
                "series_index" => expected.series_index = None,
                "language" => expected.language = None,
                other => panic!("unknown column {other}"),
            }
            assert_eq!(
                store.list().unwrap(),
                vec![expected, filled_entry(good)],
                "{corrupted} = {literal}"
            );
        }
    }

    #[test]
    fn list_library_accepts_enriched_values_at_their_exact_limits() {
        let (store, entry) = enriched_store(b"limit publication");
        let title_sort = "t".repeat(4096);
        let name = "n".repeat(1024);
        let series = "s".repeat(1024);
        let language = "a".repeat(35);
        set_column(&store, &entry.id, "title_sort", &quoted(&title_sort));
        set_column(
            &store,
            &entry.id,
            "authors_json",
            &authors_literal(32, &name, &name),
        );
        set_column(&store, &entry.id, "series", &quoted(&series));
        set_column(&store, &entry.id, "language", &quoted(&language));
        let author = CatalogAuthor {
            name: name.clone(),
            sort: name,
        };
        let expected = LibraryEntry {
            title_sort: Some(title_sort),
            authors: Some(vec![author; 32]),
            series: Some(series),
            language: Some(language),
            ..empty_entry(entry.clone())
        };
        assert_eq!(store.list().unwrap(), vec![expected]);

        for published in ["1813", "1813-01"] {
            set_column(&store, &entry.id, "published", &quoted(published));
            assert_eq!(
                store.list().unwrap()[0].published.as_deref(),
                Some(published)
            );
        }
    }

    #[test]
    fn library_entry_serializes_flat_camel_case_keys_with_explicit_nulls() {
        let entry = BookMetadata {
            id: "id".into(),
            title: "Title".into(),
            author: "Author".into(),
            filename: "book.epub".into(),
        };
        assert_eq!(
            serde_json::to_value(filled_entry(entry.clone())).unwrap(),
            serde_json::json!({
                "id": "id",
                "title": "Title",
                "author": "Author",
                "filename": "book.epub",
                "titleSort": "Test, The",
                "authors": [{ "name": "Italo Calvino", "sort": "Calvino, Italo" }],
                "published": "0101-01-01",
                "series": "Cosmicomics",
                "seriesIndex": 2.5,
                "language": "it-IT",
            })
        );
        assert_eq!(
            serde_json::to_value(empty_entry(entry)).unwrap(),
            serde_json::json!({
                "id": "id",
                "title": "Title",
                "author": "Author",
                "filename": "book.epub",
                "titleSort": null,
                "authors": null,
                "published": null,
                "series": null,
                "seriesIndex": null,
                "language": null,
            })
        );
    }

    #[test]
    fn list_library_returns_backfilled_epub_metadata_without_staging() {
        use crate::catalog_backfill::CatalogBackfill;
        use crate::epub_preflight::test_support::{stored, zip};
        use crate::reader_lease::BookLeaseRegistry;

        const CONTAINER: &str = r#"<?xml version="1.0"?><container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#;
        const PACKAGE: &str = r##"<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title id="t">The Test</dc:title><meta refines="#t" property="file-as">Test, The</meta><dc:creator id="c">Italo Calvino</dc:creator><meta refines="#c" property="file-as">Calvino, Italo</meta><dc:date>2001-05</dc:date><dc:language>it</dc:language><meta id="s" property="belongs-to-collection">Cosmicomics</meta><meta refines="#s" property="collection-type">series</meta><meta refines="#s" property="group-position">3</meta></metadata><manifest/></package>"##;
        let epub = |label: &str| {
            zip(
                &[
                    stored("mimetype", b"application/epub+zip"),
                    stored("META-INF/container.xml", CONTAINER.as_bytes()),
                    stored("content.opf", PACKAGE.as_bytes()),
                    stored("label.txt", label.as_bytes()),
                ],
                b"",
            )
        };
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut library = LibraryStore::open(&path).unwrap();
        let [listed, removed, absent] = ["listed", "removed", "absent"].map(|label| {
            let data = epub(label);
            let entry = book(&data);
            library.insert_if_missing(&entry, &data).unwrap();
            entry
        });
        CatalogBackfill::open(&path)
            .unwrap()
            .run(&BookLeaseRegistry::new(), None)
            .unwrap();
        set_removed(&library, &removed.id, true);
        set_absent(&library, &absent.id);
        let before = outbox_rows(&library);

        assert_eq!(
            library.list().unwrap(),
            vec![LibraryEntry {
                title_sort: Some("Test, The".into()),
                authors: Some(vec![CatalogAuthor {
                    name: "Italo Calvino".into(),
                    sort: "Calvino, Italo".into(),
                }]),
                published: Some("2001-05".into()),
                series: Some("Cosmicomics".into()),
                series_index: Some(3.0),
                language: Some("it".into()),
                ..empty_entry(listed)
            }]
        );
        assert_eq!(outbox_rows(&library), before);
    }

    #[test]
    fn read_publication_v2_returns_exact_bytes_and_typed_rejections() {
        let mut store = store();
        let present = book(b"present bytes");
        let removed = book(b"removed bytes");
        let absent = book(b"absent bytes");
        let corrupt = book(b"corrupt bytes");
        let missing_content = book(b"missing content bytes");
        store.insert_if_missing(&present, b"present bytes").unwrap();
        store.insert_if_missing(&removed, b"removed bytes").unwrap();
        set_removed(&store, &removed.id, true);
        store.insert_if_missing(&absent, b"absent bytes").unwrap();
        set_absent(&store, &absent.id);
        store.insert_if_missing(&corrupt, b"corrupt bytes").unwrap();
        corrupt_content(&store, &corrupt.id);
        store
            .insert_if_missing(&missing_content, b"missing content bytes")
            .unwrap();
        delete_content(&store, &missing_content.id);

        assert_eq!(
            store.read_publication_v2(&present.id).unwrap(),
            b"present bytes"
        );
        let invalid = SyncError::new(SyncErrorCode::InvalidRequest);
        let storage = SyncError::new(SyncErrorCode::StorageError);
        for id in [
            removed.id.clone(),
            absent.id.clone(),
            missing_content.id.clone(),
            format!("{:064x}", 99_u64),
            "not-a-fingerprint".into(),
        ] {
            assert_eq!(store.read_publication_v2(&id).unwrap_err(), invalid);
        }
        assert_eq!(store.read_publication_v2(&corrupt.id).unwrap_err(), storage);

        let broken = LibraryStore::initialize(Connection::open_in_memory().unwrap()).unwrap();
        broken
            .0
            .execute_batch("DROP TABLE publication_content")
            .unwrap();
        assert_eq!(
            broken.read_publication_v2(&present.id).unwrap_err(),
            storage
        );
    }

    #[test]
    fn removed_identity_reads_retain_bytes_while_public_and_legacy_paths_deny() {
        let mut store = store();
        let data = b"retained secret publication bytes";
        let mut entry = book(data);
        entry.title = "SENTINEL title".into();
        store.insert_if_missing(&entry, data).unwrap();
        set_removed(&store, &entry.id, true);
        let outbox_before = outbox_rows(&store);

        assert_eq!(
            store.read_retained_publication(&entry.id).unwrap(),
            Some(data.to_vec())
        );
        assert_eq!(
            store.read_publication_v2(&entry.id).unwrap_err(),
            SyncError::new(SyncErrorCode::InvalidRequest)
        );
        let fixed = SyncError::new(SyncErrorCode::InvalidRequest).message;
        assert_eq!(store.read(&entry.id).unwrap_err(), fixed);
        assert!(!store.read(&entry.id).unwrap_err().contains("SENTINEL"));

        let duplicate = entry.clone();
        assert_eq!(
            store.insert_if_missing(&duplicate, data).unwrap_err(),
            fixed
        );
        assert_eq!(outbox_rows(&store), outbox_before);
        let still_removed: bool = store
            .0
            .query_row(
                "SELECT removed FROM books WHERE id = ?1",
                [&entry.id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(still_removed);
        assert_eq!(
            store.read_retained_publication(&entry.id).unwrap(),
            Some(data.to_vec())
        );
        assert_eq!(listed_books(&store), Vec::<BookMetadata>::new());
    }

    #[test]
    fn read_publication_v2_command_core_checks_trust_and_lock_poison() {
        let mut fixture = store();
        let data = b"trusted bytes";
        let entry = book(data);
        fixture.insert_if_missing(&entry, data).unwrap();
        let locked = Mutex::new(fixture);
        let trusted = trusted_window();
        let untrusted = WindowId::from_parts("publication", Some("tauri://localhost/index.html"));
        let input = |id: &str| ReadPublicationInput {
            book_id: id.to_owned(),
        };

        assert_eq!(
            read_publication_v2_for(&locked, &untrusted, input("not-a-fingerprint")).unwrap_err(),
            SyncError::new(SyncErrorCode::CallerAuthorizationRejected)
        );
        assert_eq!(
            read_publication_v2_for(&locked, &trusted, input(&entry.id)).unwrap(),
            data
        );

        let mut poisoned_fixture = store();
        poisoned_fixture.insert_if_missing(&entry, data).unwrap();
        let poisoned = Mutex::new(poisoned_fixture);
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = poisoned.lock().unwrap();
            panic!("intentional poison for test");
        }));
        assert!(outcome.is_err());
        assert_eq!(
            read_publication_v2_for(&poisoned, &trusted, input(&entry.id)).unwrap_err(),
            SyncError::new(SyncErrorCode::StorageError)
        );
    }
}
