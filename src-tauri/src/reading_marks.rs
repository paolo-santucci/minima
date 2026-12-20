// SPDX-License-Identifier: MPL-2.0
//! Read-only reading marks for the shelf: one item per listed book that has a
//! reading state, so progress can be drawn without loading publication bytes or
//! the sync document.
//!
//! The store owns its connection and mutex, so a slow marks read never holds up
//! the library listing.

use crate::content_store;
use crate::ipc_support::storage;
use crate::reading_store::ReadingState;
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::Connection;
use serde::{de::IgnoredAny, Deserialize, Serialize};
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::Manager;

/// "Listed" is the same predicate `list_library` applies.
const MARKS_SELECT: &str = "SELECT b.id, s.payload
     FROM reading_states s
     JOIN books b ON b.id = s.book_id
     JOIN publication_content c ON c.book_id = b.id
     WHERE b.removed = 0 AND c.status = 'present'
     ORDER BY b.id";

/// What the shelf needs to know about one book's stored reading state.
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadingMarkItem {
    book_id: String,
    positioned: bool,
    fraction: Option<f64>,
    highlights: usize,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct ReadingMarksReply {
    items: Vec<ReadingMarkItem>,
}

/// Counts highlights without materializing their text or notes.
#[derive(Deserialize)]
struct HighlightCount {
    highlights: Vec<IgnoredAny>,
}

pub(crate) struct ReadingMarksStore(Connection);

impl ReadingMarksStore {
    /// # Errors
    ///
    /// Returns the SQLite error when the database cannot be opened or migrated.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let mut connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        content_store::migrate(&mut connection)?;
        Ok(Self(connection))
    }

    /// One statement, hence one consistent read snapshot. A malformed payload
    /// yields a neutral item and never fails its neighbours.
    fn list(&self) -> rusqlite::Result<Vec<ReadingMarkItem>> {
        let mut statement = self.0.prepare(MARKS_SELECT)?;
        let rows = statement.query_map([], |row| {
            let mut item = ReadingMarkItem {
                book_id: row.get(0)?,
                ..ReadingMarkItem::default()
            };
            if let Ok(payload) = row.get_ref(1)?.as_str() {
                if let (Ok(state), Ok(count)) = (
                    ReadingState::from_stored(payload),
                    serde_json::from_str::<HighlightCount>(payload),
                ) {
                    item.positioned = state.cfi.is_some();
                    item.fraction = state.fraction;
                    item.highlights = count.highlights.len();
                }
            }
            Ok(item)
        })?;
        rows.collect()
    }
}

/// Command core for `list_reading_marks`, testable without a WebView.
///
/// # Errors
///
/// `runtime-unavailable` without a store, `storage-error` on a SQLite failure.
fn list_reading_marks_for(
    store: Option<&Mutex<ReadingMarksStore>>,
) -> Result<ReadingMarksReply, SyncError> {
    let store = store.ok_or_else(|| SyncError::new(SyncErrorCode::RuntimeUnavailable))?;
    let items = store.lock().map_err(storage)?.list().map_err(storage)?;
    Ok(ReadingMarksReply { items })
}

/// Runs on the blocking pool: it decodes every stored state and may wait on
/// SQLite.
#[tauri::command]
pub(crate) async fn list_reading_marks<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<ReadingMarksReply, SyncError> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.try_state::<Mutex<ReadingMarksStore>>();
        list_reading_marks_for(store.as_ref().map(|state| state.inner()))
    })
    .await
    .map_err(storage)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(digit: char) -> String {
        digit.to_string().repeat(64)
    }

    fn store() -> Mutex<ReadingMarksStore> {
        Mutex::new(ReadingMarksStore::open(Path::new(":memory:")).expect("store"))
    }

    fn payload(book: &str, cfi: &str, highlights: usize, extra: &str) -> String {
        let highlight = r#"{"id":"h","cfi":"c","section":0,"chapter":"One","offset":0,"text":"t","note":"","createdAt":"2026-12-19"}"#;
        let highlights = vec![highlight; highlights].join(",");
        format!(
            r#"{{"id":"{book}","cfi":{cfi},"highlights":[{highlights}],"wordsPerMinute":225{extra}}}"#
        )
    }

    fn add_book(store: &Mutex<ReadingMarksStore>, book: &str, removed: bool, state: Option<&str>) {
        let store = store.lock().unwrap();
        store
            .0
            .execute(
                "INSERT INTO books (id, title, author, filename, removed)
                 VALUES (?1, 't', 'a', 'f.epub', ?2)",
                rusqlite::params![book, removed],
            )
            .unwrap();
        store
            .0
            .execute(
                "INSERT INTO publication_content
                     (book_id, generation, status, origin, byte_length, data)
                 VALUES (?1, 0, 'present', 'import', 1, x'00')",
                [book],
            )
            .unwrap();
        if let Some(state) = state {
            store
                .0
                .execute(
                    "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)",
                    [book, state],
                )
                .unwrap();
        }
    }

    fn item(
        book: String,
        positioned: bool,
        fraction: Option<f64>,
        highlights: usize,
    ) -> ReadingMarkItem {
        ReadingMarkItem {
            book_id: book,
            positioned,
            fraction,
            highlights,
        }
    }

    #[test]
    fn lists_one_item_per_listed_book_with_a_state() {
        let store = store();
        let (read, unread, gone, untouched) = (id('a'), id('b'), id('c'), id('d'));
        add_book(
            &store,
            &read,
            false,
            Some(&payload(
                &read,
                r#""epubcfi(/6/2)""#,
                2,
                r#","fraction":0.42"#,
            )),
        );
        add_book(
            &store,
            &unread,
            false,
            Some(&payload(&unread, "null", 0, "")),
        );
        add_book(&store, &gone, true, Some(&payload(&gone, "null", 1, "")));
        add_book(&store, &untouched, false, None);

        let reply = list_reading_marks_for(Some(&store)).unwrap();

        assert_eq!(
            reply.items,
            vec![
                item(read, true, Some(0.42), 2),
                item(unread, false, None, 0)
            ]
        );
        let wire = serde_json::to_value(&reply).unwrap();
        assert_eq!(
            wire["items"][1],
            serde_json::json!({"bookId": id('b'), "positioned": false, "fraction": null, "highlights": 0})
        );
    }

    #[test]
    fn an_empty_library_lists_nothing() {
        assert_eq!(
            list_reading_marks_for(Some(&store())).unwrap().items,
            vec![]
        );
    }

    #[test]
    fn malformed_values_read_as_neutral_beside_healthy_books() {
        let store = store();
        let (broken, odd_fraction, healthy) = (id('a'), id('b'), id('c'));
        add_book(&store, &broken, false, Some("not json"));
        add_book(
            &store,
            &odd_fraction,
            false,
            Some(&payload(&odd_fraction, r#""x""#, 1, r#","fraction":2"#)),
        );
        add_book(
            &store,
            &healthy,
            false,
            Some(&payload(&healthy, r#""x""#, 0, r#","fraction":1"#)),
        );

        assert_eq!(
            list_reading_marks_for(Some(&store)).unwrap().items,
            vec![
                item(broken, false, None, 0),
                item(odd_fraction, true, None, 1),
                item(healthy, true, Some(1.0), 0),
            ]
        );
    }

    #[test]
    fn a_missing_store_and_a_failing_query_have_fixed_errors() {
        let missing = list_reading_marks_for(None).unwrap_err();
        assert_eq!(missing.code, SyncErrorCode::RuntimeUnavailable);

        let store = store();
        store
            .lock()
            .unwrap()
            .0
            .execute_batch("DROP TABLE reading_states")
            .unwrap();
        let failing = list_reading_marks_for(Some(&store)).unwrap_err();
        assert_eq!(failing.code, SyncErrorCode::StorageError);
    }

    #[test]
    fn reads_neither_publication_bytes_nor_the_sync_document_and_writes_nothing() {
        let store = store();
        let book = id('a');
        add_book(&store, &book, false, Some(&payload(&book, "null", 0, "")));
        // Without these, any reference to the bytes or the document would fail.
        store
            .lock()
            .unwrap()
            .0
            .execute_batch(
                "DROP TABLE sync_document;
                 DROP TABLE publication_content;
                 CREATE TABLE publication_content (book_id TEXT, status TEXT);
                 INSERT INTO publication_content SELECT id, 'present' FROM books;",
            )
            .unwrap();
        let changes = || store.lock().unwrap().0.total_changes();
        let before = changes();

        let reply = list_reading_marks_for(Some(&store)).unwrap();

        assert_eq!(reply.items, vec![item(book, false, None, 0)]);
        assert_eq!(changes(), before);
    }
}
