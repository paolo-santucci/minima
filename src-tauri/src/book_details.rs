// SPDX-License-Identifier: MPL-2.0
//! The catalog facts of one book, for the placeholders of an export template
//! (OBS-010) and for what a sync tells the other devices about a held book. `list_library` returns only what the grid draws; this reads the
//! rest for a single book when one of them asks for it.

use crate::catalog_backfill::{CatalogBackfill, ManagedBackfill};
use crate::library_store::{
    catalog_authors, catalog_text, is_publication_date, CatalogAuthor, MAX_CATALOG_NAME_BYTES,
    MAX_CATALOG_TEXT_BYTES,
};
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::{types::ValueRef, Connection, OptionalExtension};
use serde::Serialize;
use tauri::Manager;

/// Every field but the first two is `None` or empty when the EPUB declares no
/// such value, or when the cached column is out of bounds.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookDetails {
    pub(crate) title: String,
    pub(crate) author: String,
    pub(crate) title_sort: Option<String>,
    pub(crate) subtitle: Option<String>,
    pub(crate) authors: Option<Vec<CatalogAuthor>>,
    pub(crate) published: Option<String>,
    pub(crate) publisher: Option<String>,
    pub(crate) language: Option<String>,
    pub(crate) series: Option<String>,
    pub(crate) series_index: Option<f64>,
    pub(crate) isbn10: Option<String>,
    pub(crate) isbn13: Option<String>,
    pub(crate) subjects: Vec<String>,
    pub(crate) pages: Option<u32>,
}

const DETAILS_SELECT: &str = "SELECT title, author, subtitle, authors_json, published, publisher,
        language, series, series_index, isbn10, isbn13, subjects_json, pages, title_sort
     FROM books WHERE id = ?1 AND removed = 0";

/// Fill the metadata of a book that was never looked at (one imported moments
/// ago and still open is skipped by the background fill), then read it.
///
/// # Errors
///
/// `storage-error` when SQLite fails; `invalid-request` for an unknown or removed book.
pub(crate) fn details(store: &CatalogBackfill, book_id: &str) -> Result<BookDetails, SyncError> {
    store.check_one(book_id)?;
    read_details(store.connection(), book_id)
}

/// The stored facts of one book, inside the caller's transaction if it has one.
///
/// # Errors
///
/// As [`details`].
pub(crate) fn read_details(
    connection: &Connection,
    book_id: &str,
) -> Result<BookDetails, SyncError> {
    connection
        .query_row(DETAILS_SELECT, [book_id], |row| {
            let text = |index| -> rusqlite::Result<Option<String>> {
                Ok(catalog_text(row.get_ref(index)?, MAX_CATALOG_NAME_BYTES).map(str::to_owned))
            };
            Ok(BookDetails {
                title: row.get(0)?,
                author: row.get(1)?,
                title_sort: catalog_text(row.get_ref(13)?, MAX_CATALOG_TEXT_BYTES)
                    .map(str::to_owned),
                subtitle: text(2)?,
                authors: catalog_authors(row.get_ref(3)?),
                published: text(4)?.filter(|date| is_publication_date(date)),
                publisher: text(5)?,
                language: text(6)?,
                series: text(7)?,
                series_index: match row.get_ref(8)? {
                    ValueRef::Real(index) => Some(index),
                    ValueRef::Integer(index) => Some(index as f64),
                    _ => None,
                }
                .filter(|index| index.is_finite()),
                isbn10: text(9)?,
                isbn13: text(10)?,
                subjects: row
                    .get_ref(11)?
                    .as_str()
                    .ok()
                    .and_then(|json| serde_json::from_str(json).ok())
                    .unwrap_or_default(),
                pages: match row.get_ref(12)? {
                    ValueRef::Integer(pages) => u32::try_from(pages).ok(),
                    _ => None,
                },
            })
        })
        .optional()
        .map_err(|_| SyncError::new(SyncErrorCode::StorageError))?
        .ok_or(SyncError::new(SyncErrorCode::InvalidRequest))
}

/// Runs on the blocking pool: the first look at a book inflates its archive.
#[tauri::command]
pub(crate) async fn read_book_details<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    book_id: String,
) -> Result<BookDetails, SyncError> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = webview.state::<ManagedBackfill>();
        let store = store
            .lock()
            .map_err(|_| SyncError::new(SyncErrorCode::StorageError))?;
        details(&store, &book_id)
    })
    .await
    .map_err(|_| SyncError::new(SyncErrorCode::StorageError))?
}
