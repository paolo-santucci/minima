/* SPDX-License-Identifier: MPL-2.0 */
use crate::content_store::{self, ContentAvailability, ContentOrigin};
use crate::reader_lease::WindowId;
use crate::reading_store::validate_id;
use crate::sync_http::{SyncError, SyncErrorCode};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::{ipc::Response, Manager, State};

pub(crate) const MAX_BOOK_BYTES: usize = 50 * 1024 * 1024;

const LIBRARY_LIST_SELECT: &str = "SELECT b.id, b.title, b.author, b.filename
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
        if self.title.len() > 4096
            || self.author.len() > 4096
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
        Ok(Self(connection))
    }

    pub(crate) fn list(&self) -> Result<Vec<BookMetadata>, String> {
        let mut statement = self
            .0
            .prepare(LIBRARY_LIST_SELECT)
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok(BookMetadata {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    author: row.get(2)?,
                    filename: row.get(3)?,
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
pub fn list_library(store: State<'_, ManagedLibrary>) -> Result<Vec<BookMetadata>, String> {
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

#[tauri::command]
pub fn import_publication(
    book: BookMetadata,
    encoded: String,
    store: State<'_, ManagedLibrary>,
) -> Result<(), String> {
    if encoded.len() > MAX_BOOK_BYTES.div_ceil(3) * 4 {
        return Err("Publication exceeds 50 MiB".into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid publication encoding".to_string())?;
    let mut store = store
        .lock()
        .map_err(|_| "Library lock poisoned".to_string())?;
    store.insert_if_missing(&book, &bytes).map(|_| ())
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
        assert_eq!(store.list().unwrap(), vec![book.clone()]);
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
        assert_eq!(store.list().unwrap(), vec![original]);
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
        assert_eq!(store.list().unwrap(), vec![original.clone()]);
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
        assert_eq!(store.list().unwrap(), vec![present]);
    }

    #[test]
    fn list_library_never_selects_or_changes_publication_blob() {
        let mut store = store();
        let data = b"blob sentinel publication bytes";
        let entry = book(data);
        store.insert_if_missing(&entry, data).unwrap();
        let before = store.read_retained_publication(&entry.id).unwrap();
        assert_eq!(before.as_deref(), Some(&data[..]));

        assert_eq!(store.list().unwrap(), vec![entry.clone()]);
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
        assert_eq!(store.list().unwrap(), vec![entry]);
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
        assert_eq!(store.list().unwrap(), Vec::<BookMetadata>::new());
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
