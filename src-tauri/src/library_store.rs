/* SPDX-License-Identifier: MPL-2.0 */
use crate::reading_store::validate_id;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::{ipc::Response, State};

pub(crate) const MAX_BOOK_BYTES: usize = 50 * 1024 * 1024;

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
        if self.title.len() > 4096 || self.author.len() > 4096 || self.filename.len() > 1024 ||
            !self.filename.to_ascii_lowercase().ends_with(".epub") {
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

pub struct LibraryStore(Connection);
pub type ManagedLibrary = Mutex<LibraryStore>;

impl LibraryStore {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::initialize(Connection::open(path)?)
    }

    fn initialize(connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS books (
                id TEXT PRIMARY KEY NOT NULL,
                title TEXT NOT NULL,
                author TEXT NOT NULL,
                filename TEXT NOT NULL,
                data BLOB NOT NULL
            );"
        )?;
        Ok(Self(connection))
    }

    fn list(&self) -> Result<Vec<BookMetadata>, String> {
        let mut statement = self.0.prepare(
            "SELECT id, title, author, filename FROM books ORDER BY title COLLATE NOCASE, id"
        ).map_err(|e| e.to_string())?;
        let rows = statement.query_map([], |row| Ok(BookMetadata {
            id: row.get(0)?, title: row.get(1)?, author: row.get(2)?, filename: row.get(3)?,
        })).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
    }

    fn read(&self, id: &str) -> Result<Vec<u8>, String> {
        validate_id(id)?;
        self.0.query_row("SELECT data FROM books WHERE id = ?1", [id], |row| row.get(0))
            .optional().map_err(|e| e.to_string())?.ok_or_else(|| "Publication not found".into())
    }

    fn insert_if_missing(&self, book: &BookMetadata, bytes: &[u8]) -> Result<(), String> {
        book.validate()?;
        book.validate_bytes(bytes)?;
        self.0.execute(
            "INSERT INTO books (id, title, author, filename, data) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO NOTHING",
            params![&book.id, &book.title, &book.author, &book.filename, bytes],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[tauri::command]
pub fn list_library(store: State<'_, ManagedLibrary>) -> Result<Vec<BookMetadata>, String> {
    store.lock().map_err(|_| "Library lock poisoned".to_string())?.list()
}

#[tauri::command]
pub fn read_publication(id: String, store: State<'_, ManagedLibrary>) -> Result<Response, String> {
    let bytes = store.lock().map_err(|_| "Library lock poisoned".to_string())?.read(&id)?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn import_publication(book: BookMetadata, encoded: String, store: State<'_, ManagedLibrary>) -> Result<(), String> {
    if encoded.len() > MAX_BOOK_BYTES.div_ceil(3) * 4 {
        return Err("Publication exceeds 50 MiB".into());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| "Invalid publication encoding".to_string())?;
    store.lock().map_err(|_| "Library lock poisoned".to_string())?.insert_if_missing(&book, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn book(bytes: &[u8]) -> BookMetadata {
        BookMetadata { id: format!("{:x}", Sha256::digest(bytes)), title: "Test".into(),
            author: "Author".into(), filename: "test.epub".into() }
    }

    #[test]
    fn catalog_and_publication_round_trip() {
        let store = LibraryStore::initialize(Connection::open_in_memory().unwrap()).unwrap();
        let data = b"publication bytes";
        let book = book(data);
        assert!(store.list().unwrap().is_empty());
        store.insert_if_missing(&book, data).unwrap();
        assert_eq!(store.list().unwrap(), vec![book.clone()]);
        assert_eq!(store.read(&book.id).unwrap(), data);
    }

    #[test]
    fn repeated_import_does_not_replace_catalog_entry() {
        let store = LibraryStore::initialize(Connection::open_in_memory().unwrap()).unwrap();
        let data = b"same publication";
        let original = book(data);
        store.insert_if_missing(&original, data).unwrap();
        let mut duplicate = original.clone();
        duplicate.title = "Another title".into();
        store.insert_if_missing(&duplicate, data).unwrap();
        assert_eq!(store.list().unwrap(), vec![original]);
    }

    #[test]
    fn rejects_wrong_fingerprint_and_invalid_metadata() {
        let store = LibraryStore::initialize(Connection::open_in_memory().unwrap()).unwrap();
        let mut entry = book(b"publication");
        assert!(store.insert_if_missing(&entry, b"different").is_err());
        entry.filename = "book.pdf".into();
        assert!(store.insert_if_missing(&entry, b"publication").is_err());
        assert!(store.read("../book").is_err());
        assert!(store.list().unwrap().is_empty());
    }
}
