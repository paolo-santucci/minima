// SPDX-License-Identifier: MPL-2.0
//! Native import of a user-selected local EPUB.
//!
//! This is its own module because it composes the catalog store with the
//! structural preflight: `library_store` cannot depend on `epub_preflight`
//! without a cycle (the preflight reads `MAX_BOOK_BYTES` from the store).
//! The legacy `import_publication` migration command is deliberately not routed
//! through here, so a refused legacy row can never hide the whole library.

use crate::epub_preflight::{validate_epub, Rejection};
use crate::library_store::{
    hidden_access_message, BookMetadata, InsertOutcome, ManagedLibrary, MAX_BOOK_BYTES,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::Manager;

/// Largest accepted base64 text, checked before any decoding allocates.
const MAX_ENCODED_LEN: usize = MAX_BOOK_BYTES.div_ceil(3) * 4;

/// Wire result of a successful import: `{ "status": "imported" | "duplicate" }`.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct LocalImportResponse {
    status: LocalImportStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum LocalImportStatus {
    /// The row or its content was absent and is now present.
    Imported,
    /// Row and content were already present; nothing was written.
    Duplicate,
}

/// Why a local import was refused. Carries no path, byte or OS message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum ImportErrorCode {
    TooLarge,
    InvalidEncoding,
    InvalidMetadata,
    IdentityMismatch,
    Malformed,
    Protected,
    UnsafePath,
    Limits,
    NotEpub,
    Removed,
    StorageError,
}

/// Wire error of `import_local_publication`: `{ "code": "<kebab-case>" }`.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct PublicationImportError {
    code: ImportErrorCode,
}

impl From<ImportErrorCode> for PublicationImportError {
    fn from(code: ImportErrorCode) -> Self {
        Self { code }
    }
}

impl From<Rejection> for ImportErrorCode {
    fn from(rejection: Rejection) -> Self {
        match rejection {
            Rejection::Malformed => Self::Malformed,
            Rejection::Protected => Self::Protected,
            Rejection::UnsafePath => Self::UnsafePath,
            Rejection::Limits => Self::Limits,
            Rejection::NotEpub => Self::NotEpub,
        }
    }
}

/// Command core, testable without a WebView.
///
/// Checks run cheapest first and nothing is written before the final insert:
/// size bound, base64 decode, metadata, SHA-256 identity, EPUB preflight. The
/// library lock is taken only for the insert, so decoding, hashing and
/// preflight of up to 50 MiB never block other library users.
pub(crate) fn import_local_publication_for(
    store: &ManagedLibrary,
    book: &BookMetadata,
    encoded: &str,
) -> Result<LocalImportResponse, PublicationImportError> {
    if encoded.len() > MAX_ENCODED_LEN {
        return Err(ImportErrorCode::TooLarge.into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| ImportErrorCode::InvalidEncoding)?;
    if bytes.len() > MAX_BOOK_BYTES {
        return Err(ImportErrorCode::TooLarge.into());
    }
    book.validate()
        .map_err(|_| ImportErrorCode::InvalidMetadata)?;
    if format!("{:x}", Sha256::digest(&bytes)) != book.id {
        return Err(ImportErrorCode::IdentityMismatch.into());
    }
    validate_epub(&bytes).map_err(ImportErrorCode::from)?;

    let outcome = store
        .lock()
        .map_err(|_| ImportErrorCode::StorageError)?
        .insert_if_missing(book, &bytes);
    match outcome {
        Ok(InsertOutcome::Inserted) => Ok(LocalImportResponse {
            status: LocalImportStatus::Imported,
        }),
        Ok(InsertOutcome::AlreadyPresent) => Ok(LocalImportResponse {
            status: LocalImportStatus::Duplicate,
        }),
        // The store reports a removed identity with one fixed message; every
        // other failure is a storage failure whose text must not leak.
        Err(message) if message == hidden_access_message() => Err(ImportErrorCode::Removed.into()),
        Err(_) => Err(ImportErrorCode::StorageError.into()),
    }
}

/// Runs on the blocking pool: it decodes, hashes and preflights up to 50 MiB
/// and may wait on SQLite.
#[tauri::command]
pub(crate) async fn import_local_publication<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    book: BookMetadata,
    encoded: String,
) -> Result<LocalImportResponse, PublicationImportError> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = webview.state::<ManagedLibrary>();
        import_local_publication_for(store.inner(), &book, &encoded)
    })
    .await
    .map_err(|_| ImportErrorCode::StorageError)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub_preflight::test_support::{deflated, epub_entries, minimal_epub, stored, zip};
    use crate::library_store::LibraryStore;
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};

    fn metadata(bytes: &[u8]) -> BookMetadata {
        BookMetadata {
            id: format!("{:x}", Sha256::digest(bytes)),
            title: "Title".into(),
            author: "Author".into(),
            filename: "book.epub".into(),
        }
    }

    fn database() -> (tempfile::TempDir, PathBuf, ManagedLibrary) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let store = Mutex::new(LibraryStore::open(&path).unwrap());
        (dir, path, store)
    }

    fn import(
        store: &ManagedLibrary,
        bytes: &[u8],
    ) -> Result<LocalImportResponse, PublicationImportError> {
        import_local_publication_for(store, &metadata(bytes), &STANDARD.encode(bytes))
    }

    fn count(path: &Path, table: &str) -> i64 {
        Connection::open(path)
            .unwrap()
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    fn code(error: PublicationImportError) -> serde_json::Value {
        serde_json::to_value(error).unwrap()
    }

    fn refused(code_name: &str) -> serde_json::Value {
        serde_json::json!({ "code": code_name })
    }

    fn assert_nothing_stored(path: &Path) {
        assert_eq!(count(path, "books"), 0);
        assert_eq!(count(path, "publication_content"), 0);
    }

    #[test]
    fn pre_decode_and_identity_checks_refuse_with_zero_rows() {
        let (_dir, path, store) = database();
        let bytes = minimal_epub("a");
        let book = metadata(&bytes);
        let good = STANDARD.encode(&bytes);
        let mut bad_metadata = book.clone();
        bad_metadata.filename = "book.pdf".into();
        let mut wrong_identity = book.clone();
        wrong_identity.id = format!("{:x}", Sha256::digest(b"other"));
        let oversize = "A".repeat(MAX_ENCODED_LEN + 4);
        // Decodes to MAX_BOOK_BYTES + 1 bytes: the encoded length is in bounds.
        let decoded_oversize = STANDARD.encode(vec![0u8; MAX_BOOK_BYTES + 1]);

        for (name, book, encoded, expected) in [
            ("oversize encoded", &book, oversize.as_str(), "too-large"),
            (
                "oversize decoded",
                &book,
                decoded_oversize.as_str(),
                "too-large",
            ),
            ("bad base64", &book, "not base64!!", "invalid-encoding"),
            (
                "bad metadata",
                &bad_metadata,
                good.as_str(),
                "invalid-metadata",
            ),
            (
                "wrong identity",
                &wrong_identity,
                good.as_str(),
                "identity-mismatch",
            ),
        ] {
            let error = import_local_publication_for(&store, book, encoded).unwrap_err();
            assert_eq!(code(error), refused(expected), "{name}");
        }
        assert_nothing_stored(&path);
    }

    #[test]
    fn oversize_encoded_text_is_refused_before_decoding() {
        let (_dir, _path, store) = database();
        let bytes = minimal_epub("a");
        // Not valid base64 either: only a size check run first yields too-large.
        let encoded = "!".repeat(MAX_ENCODED_LEN + 1);
        let error = import_local_publication_for(&store, &metadata(&bytes), &encoded).unwrap_err();
        assert_eq!(code(error), refused("too-large"));
    }

    #[test]
    fn each_preflight_rejection_maps_to_its_code_with_zero_rows() {
        let (_dir, path, store) = database();
        let mut declared_mismatch = epub_entries();
        let mut entry = deflated("OEBPS/a.txt", b"hello");
        entry.expanded = 99;
        declared_mismatch.push(entry);
        let mut traversal = epub_entries();
        traversal.push(stored("../evil.txt", b"x"));
        let mut encrypted = epub_entries();
        encrypted[1].flags = 1;
        let too_many: Vec<_> = (0..5001)
            .map(|n| stored(&format!("OEBPS/{n}.txt"), b""))
            .collect();
        let mut limits = epub_entries();
        limits.extend(too_many);

        for (name, archive, expected) in [
            (
                "declared size mismatch",
                zip(&declared_mismatch, b""),
                "malformed",
            ),
            ("garbage", b"not a zip at all".to_vec(), "malformed"),
            ("traversal", zip(&traversal, b""), "unsafe-path"),
            ("encrypted", zip(&encrypted, b""), "protected"),
            ("entry count", zip(&limits, b""), "limits"),
            ("no mimetype", zip(&epub_entries()[1..], b""), "not-epub"),
        ] {
            let error = import(&store, &archive).unwrap_err();
            assert_eq!(code(error), refused(expected), "{name}");
        }
        assert_nothing_stored(&path);
    }

    #[test]
    fn valid_epub_is_imported_once_and_a_repeat_is_a_duplicate() {
        let (_dir, path, store) = database();
        let bytes = minimal_epub("a");

        let first = import(&store, &bytes).unwrap();
        assert_eq!(
            serde_json::to_value(&first).unwrap(),
            serde_json::json!({ "status": "imported" })
        );
        assert_eq!(
            (count(&path, "books"), count(&path, "publication_content")),
            (1, 1)
        );
        assert_eq!(count(&path, "reading_states"), 0);

        Connection::open(&path)
            .unwrap()
            .execute(
                "INSERT INTO reading_states (book_id, payload) VALUES (?1, 'kept')",
                [metadata(&bytes).id],
            )
            .unwrap();
        let second = import(&store, &bytes).unwrap();
        assert_eq!(
            serde_json::to_value(&second).unwrap(),
            serde_json::json!({ "status": "duplicate" })
        );
        assert_eq!(
            (count(&path, "books"), count(&path, "publication_content")),
            (1, 1)
        );
        let payload: String = Connection::open(&path)
            .unwrap()
            .query_row("SELECT payload FROM reading_states", [], |row| row.get(0))
            .unwrap();
        assert_eq!(payload, "kept");
    }

    #[test]
    fn evicted_content_is_imported_again_and_a_removed_identity_is_refused() {
        let (_dir, path, store) = database();
        let bytes = minimal_epub("a");
        let id = metadata(&bytes).id;
        import(&store, &bytes).unwrap();
        let connection = Connection::open(&path).unwrap();
        crate::content_store::evict_content(&connection, &id, 0).unwrap();

        assert_eq!(
            import(&store, &bytes).unwrap().status,
            LocalImportStatus::Imported
        );
        assert_eq!(count(&path, "books"), 1);

        connection
            .execute("UPDATE books SET removed = 1 WHERE id = ?1", [&id])
            .unwrap();
        let error = import(&store, &bytes).unwrap_err();
        assert_eq!(code(error), refused("removed"));
    }

    #[test]
    fn concurrent_imports_of_the_same_bytes_give_one_imported_and_one_duplicate() {
        let (_dir, path, first) = database();
        let second = Mutex::new(LibraryStore::open(&path).unwrap());
        let (first, second) = (Arc::new(first), Arc::new(second));
        let bytes = Arc::new(minimal_epub("a"));
        let barrier = Arc::new(std::sync::Barrier::new(2));

        let handles: Vec<_> = [first, second]
            .into_iter()
            .map(|store| {
                let (bytes, barrier) = (Arc::clone(&bytes), Arc::clone(&barrier));
                std::thread::spawn(move || {
                    barrier.wait();
                    import(&store, &bytes).unwrap().status
                })
            })
            .collect();
        let mut statuses: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        statuses.sort_by_key(|status| *status as u8);

        assert_eq!(
            statuses,
            [LocalImportStatus::Imported, LocalImportStatus::Duplicate]
        );
        assert_eq!(count(&path, "books"), 1);
    }

    #[test]
    fn a_locked_database_reports_storage_error_without_a_path() {
        let (dir, path, store) = database();
        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE").unwrap();

        // Waits out the store's 5 s busy timeout.
        let error = import(&store, &minimal_epub("a")).unwrap_err();
        let payload = serde_json::to_string(&error).unwrap();

        assert_eq!(payload, r#"{"code":"storage-error"}"#);
        assert!(!payload.contains(dir.path().to_str().unwrap()));
        blocker.execute_batch("ROLLBACK").unwrap();
        assert_nothing_stored(&path);
    }

    #[test]
    fn a_poisoned_library_lock_reports_storage_error() {
        let (_dir, _path, store) = database();
        let store = Arc::new(store);
        let poisoner = Arc::clone(&store);
        let _ = std::thread::spawn(move || {
            let _guard = poisoner.lock().unwrap();
            panic!("intentional poison for test");
        })
        .join();

        let error = import(&store, &minimal_epub("a")).unwrap_err();
        assert_eq!(code(error), refused("storage-error"));
    }
}
