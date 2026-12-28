// SPDX-License-Identifier: MPL-2.0
//! The reader's edit of a book's title, authors, year, series and number (LIB-021).
//!
//! The EPUB is never changed: its bytes are the book's identity. The edit goes to the
//! catalog row, which is marked read so that no backfill undoes it, and to the outbox
//! in the same transaction. The trigger on `books` stages only title, author and file
//! name, so the row staged here also carries the whole description.

use crate::book_details::{read_details, BookDetails};
use crate::catalog_backfill::{CatalogBackfill, ManagedBackfill};
use crate::epub_metadata::{clean, derive_sort_name};
use crate::library_store::{
    is_publication_date, CatalogAuthor, MAX_CATALOG_AUTHORS, MAX_CATALOG_NAME_BYTES,
    MAX_CATALOG_TEXT_BYTES,
};
use crate::materialization_store::deserialize_present_nullable;
use crate::reader_lease::{BookLeaseRegistry, WindowId};
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::{params, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{Manager, State};

/// The journal's bound for a series position.
const MAX_SERIES_INDEX: f64 = 1e6;

/// The fields the reader changed. An absent field keeps its value, so a version that
/// arrived while the form was open loses nothing the reader did not touch; a `null`
/// one is cleared.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MetadataChanges {
    title: Option<String>,
    /// Names in reading order, one per author.
    authors: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_present_nullable")]
    published: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_present_nullable")]
    series: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_present_nullable")]
    series_index: Option<Option<f64>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EditMetadataInput {
    lease_id: String,
    book_id: String,
    changes: MetadataChanges,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "lowercase")]
pub(crate) enum EditMetadataReply {
    Applied,
    /// The book already said so; nothing was written or staged.
    Unchanged,
}

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

/// One line of text within `max_bytes`, or a refusal: a name is never cut short.
fn line(text: &str, max_bytes: usize) -> Result<String, SyncError> {
    if text.len() > max_bytes {
        return Err(invalid_request());
    }
    Some(clean(text))
        .filter(|text| !text.is_empty())
        .ok_or_else(invalid_request)
}

/// `before` with the changes applied. A name the book already had keeps its sort name.
fn edited(before: &BookDetails, changes: &MetadataChanges) -> Result<BookDetails, SyncError> {
    let mut after = before.clone();
    if let Some(title) = &changes.title {
        after.title = line(title, MAX_CATALOG_TEXT_BYTES)?;
        if after.title != before.title {
            after.title_sort = Some(after.title.clone());
        }
    }
    if let Some(names) = &changes.authors {
        if names.len() > MAX_CATALOG_AUTHORS {
            return Err(invalid_request());
        }
        let known = before.authors.as_deref().unwrap_or_default();
        let authors = names
            .iter()
            .map(|name| {
                let name = line(name, MAX_CATALOG_NAME_BYTES)?;
                let sort = known
                    .iter()
                    .find(|author| author.name == name)
                    .map_or_else(|| derive_sort_name(&name), |author| author.sort.clone());
                Ok(CatalogAuthor { name, sort })
            })
            .collect::<Result<Vec<_>, SyncError>>()?;
        // The import joins the names the same way.
        after.author = authors
            .iter()
            .map(|author| author.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        if after.author.len() > MAX_CATALOG_TEXT_BYTES {
            return Err(invalid_request());
        }
        after.authors = Some(authors).filter(|authors| !authors.is_empty());
    }
    if let Some(published) = &changes.published {
        if published
            .as_deref()
            .is_some_and(|date| !is_publication_date(date))
        {
            return Err(invalid_request());
        }
        after.published = published.clone();
    }
    if let Some(series) = &changes.series {
        after.series = series
            .as_deref()
            .map(|name| line(name, MAX_CATALOG_NAME_BYTES))
            .transpose()?;
    }
    if let Some(index) = changes.series_index {
        if index.is_some_and(|index| !(0.0..=MAX_SERIES_INDEX).contains(&index)) {
            return Err(invalid_request());
        }
        after.series_index = index;
    }
    if after.series.is_none() {
        after.series_index = None;
    }
    Ok(after)
}

/// Write the row and stage it for the next capture.
fn write(transaction: &Transaction<'_>, id: &str, after: &BookDetails) -> Result<(), SyncError> {
    let authors = after
        .authors
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| storage_error())?;
    let filename: String = transaction
        .query_row("SELECT filename FROM books WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .map_err(|_| storage_error())?;
    transaction
        .execute(
            "UPDATE books SET title = ?2, author = ?3, title_sort = ?4, authors_json = ?5,
                 published = ?6, series = ?7, series_index = ?8, metadata_checked = 'parsed'
             WHERE id = ?1",
            params![
                id,
                after.title,
                after.author,
                after.title_sort,
                authors,
                after.published,
                after.series,
                after.series_index
            ],
        )
        .map_err(|_| storage_error())?;
    let payload = serde_json::json!({
        "id": id, "title": after.title, "author": after.author, "filename": filename,
        "description": after,
    });
    // After the update, whose trigger may have staged the row without the description.
    transaction
        .execute(
            "DELETE FROM sync_outbox WHERE kind = 'book' AND book_id = ?1",
            [id],
        )
        .and_then(|_| {
            transaction.execute(
                "INSERT INTO sync_outbox(kind, book_id, payload, captured_at)
                 VALUES ('book', ?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                params![id, payload.to_string()],
            )
        })
        .map(|_| ())
        .map_err(|_| storage_error())
}

fn edit(
    store: &mut CatalogBackfill,
    id: &str,
    changes: &MetadataChanges,
) -> Result<EditMetadataReply, SyncError> {
    // The first look at the EPUB comes before the edit, or it would never come.
    store.check_one(id)?;
    let transaction = store
        .connection_mut()
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| storage_error())?;
    let before = read_details(&transaction, id)?;
    let after = edited(&before, changes)?;
    if after == before {
        return Ok(EditMetadataReply::Unchanged);
    }
    write(&transaction, id, &after)?;
    transaction.commit().map_err(|_| storage_error())?;
    Ok(EditMetadataReply::Applied)
}

/// Command core, testable without a WebView. The mutation admission is held across the
/// whole transaction.
///
/// # Errors
///
/// `caller-authorization-rejected`, `stale-session` for a lease that is not live,
/// `invalid-request` for a value out of its bounds or an unknown or removed book, and
/// `storage-error`; none of them writes the edit.
fn edit_book_metadata_for(
    leases: &BookLeaseRegistry,
    store: &ManagedBackfill,
    window: &WindowId,
    input: &EditMetadataInput,
) -> Result<EditMetadataReply, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    let _admission = leases
        .admit_mutation(window, &input.book_id, &input.lease_id)
        .map_err(|error| match error.code {
            SyncErrorCode::InvalidRequest => SyncError::new(SyncErrorCode::StaleSession),
            _ => error,
        })?;
    let mut store = store.lock().map_err(|_| storage_error())?;
    edit(&mut store, &input.book_id, &input.changes)
}

/// Runs on the blocking pool: the first look at a book inflates its archive.
#[tauri::command]
pub(crate) async fn edit_book_metadata<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    leases: State<'_, Arc<BookLeaseRegistry>>,
    input: EditMetadataInput,
) -> Result<EditMetadataReply, SyncError> {
    let window = WindowId::from_webview(&webview);
    let leases = Arc::clone(leases.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let store = webview.state::<ManagedBackfill>();
        edit_book_metadata_for(&leases, store.inner(), &window, &input)
    })
    .await
    .map_err(|_| storage_error())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reader_lease::{LeaseMode, LeaseReply};
    use rusqlite::Connection;
    use serde_json::{json, Value};
    use std::sync::Mutex;

    const TRUSTED_URL: &str = "tauri://localhost";

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    struct Case {
        _dir: tempfile::TempDir,
        connection: Connection,
        store: ManagedBackfill,
    }

    impl Case {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("minima.sqlite3");
            let mut connection = Connection::open(&path).unwrap();
            crate::content_store::migrate(&mut connection).unwrap();
            crate::catalog_schema::migrate(&mut connection).unwrap();
            connection
                .execute(
                    r#"INSERT INTO books (id,title,author,filename,title_sort,authors_json,published,series,series_index,language,pages,metadata_checked)
                       VALUES (?1,'Il nome','Umberto Eco, Ann Lee','n.epub','Nome, Il',
                       '[{"name":"Umberto Eco","sort":"ECO"},{"name":"Ann Lee","sort":"Lee, Ann"}]',
                       '1980-05-01','Saga',1.0,'it',500,'parsed')"#,
                    [ID],
                )
                .unwrap();
            connection.execute("DELETE FROM sync_outbox", []).unwrap();
            let store = Mutex::new(CatalogBackfill::open(&path).unwrap());
            Self {
                _dir: dir,
                connection,
                store,
            }
        }

        fn edit(&self, changes: Value) -> Result<EditMetadataReply, SyncErrorCode> {
            let changes = serde_json::from_value(changes).unwrap();
            edit(&mut self.store.lock().unwrap(), ID, &changes).map_err(|error| error.code)
        }

        fn details(&self) -> Value {
            serde_json::to_value(read_details(&self.connection, ID).unwrap()).unwrap()
        }

        fn staged(&self) -> Vec<Value> {
            let mut statement = self
                .connection
                .prepare("SELECT payload FROM sync_outbox WHERE kind='book'")
                .unwrap();
            let rows = statement
                .query_map([], |row| row.get::<_, String>(0))
                .unwrap();
            rows.map(|row| serde_json::from_str(&row.unwrap()).unwrap())
                .collect()
        }
    }

    #[test]
    fn writes_every_field_and_stages_the_whole_description_once() {
        let case = Case::new();
        let reply = case.edit(json!({
            "title": " Il  nome della rosa ", "authors": ["Umberto Eco", "Ursula K. Le Guin", "Lee, Bo"],
            "published": "1981", "series": "Gialli", "seriesIndex": 2.5
        }));
        assert_eq!(reply, Ok(EditMetadataReply::Applied));
        let details = case.details();
        assert_eq!(details["title"], "Il nome della rosa");
        assert_eq!(details["titleSort"], "Il nome della rosa");
        assert_eq!(details["author"], "Umberto Eco, Ursula K. Le Guin, Lee, Bo");
        assert_eq!(
            details["authors"],
            json!([
                { "name": "Umberto Eco", "sort": "ECO" },
                { "name": "Ursula K. Le Guin", "sort": "Guin, Ursula K. Le" },
                { "name": "Lee, Bo", "sort": "Lee, Bo" }
            ])
        );
        assert_eq!(details["published"], "1981");
        assert_eq!(details["series"], "Gialli");
        assert_eq!(details["seriesIndex"], 2.5);
        assert_eq!(details["pages"], 500, "an untouched fact stays");
        assert_eq!(
            case.staged(),
            vec![json!({
                "id": ID, "title": "Il nome della rosa", "author": details["author"],
                "filename": "n.epub", "description": details
            })]
        );
    }

    #[test]
    fn a_change_the_trigger_does_not_watch_is_staged_too() {
        let case = Case::new();
        assert_eq!(
            case.edit(json!({ "seriesIndex": 3 })),
            Ok(EditMetadataReply::Applied)
        );
        assert_eq!(case.details()["titleSort"], "Nome, Il");
        assert_eq!(case.staged()[0]["description"]["seriesIndex"], 3.0);
    }

    #[test]
    fn null_clears_a_field_and_a_book_without_series_has_no_number() {
        let case = Case::new();
        case.edit(json!({ "published": null, "series": null, "authors": [] }))
            .unwrap();
        let details = case.details();
        for key in ["published", "series", "seriesIndex", "authors"] {
            assert_eq!(details[key], Value::Null, "{key}");
        }
        assert_eq!(details["author"], "");
    }

    #[test]
    fn an_edit_that_changes_nothing_stages_nothing() {
        let case = Case::new();
        for changes in [json!({}), json!({ "title": "Il nome", "series": "Saga" })] {
            assert_eq!(case.edit(changes), Ok(EditMetadataReply::Unchanged));
        }
        assert!(case.staged().is_empty());
    }

    #[test]
    fn refuses_values_out_of_bounds_and_writes_nothing() {
        let case = Case::new();
        let before = case.details();
        for changes in [
            json!({ "title": "  " }),
            json!({ "title": "x".repeat(4097) }),
            json!({ "authors": [""] }),
            json!({ "authors": vec!["A"; 33] }),
            json!({ "authors": ["x".repeat(1025)] }),
            json!({ "published": "81" }),
            json!({ "series": " " }),
            json!({ "seriesIndex": -1 }),
            json!({ "seriesIndex": 1e7 }),
        ] {
            assert_eq!(
                case.edit(changes.clone()),
                Err(SyncErrorCode::InvalidRequest),
                "{changes}"
            );
        }
        assert_eq!(case.details(), before);
        assert!(case.staged().is_empty());
    }

    #[test]
    fn refuses_a_removed_book() {
        let case = Case::new();
        case.connection
            .execute("UPDATE books SET removed = 1", [])
            .unwrap();
        assert_eq!(
            case.edit(json!({ "title": "X" })),
            Err(SyncErrorCode::InvalidRequest)
        );
    }

    #[test]
    fn a_book_never_read_is_marked_so_that_no_backfill_undoes_the_edit() {
        let case = Case::new();
        case.connection
            .execute("UPDATE books SET metadata_checked = NULL", [])
            .unwrap();
        case.edit(json!({ "series": "Mine" })).unwrap();
        let marker: Option<String> = case
            .connection
            .query_row("SELECT metadata_checked FROM books", [], |row| row.get(0))
            .unwrap();
        assert_eq!(marker.as_deref(), Some("parsed"));
    }

    #[test]
    fn needs_the_live_mutation_lease_of_a_trusted_window() {
        let case = Case::new();
        let leases = BookLeaseRegistry::new();
        let window = WindowId::from_parts("main", Some(TRUSTED_URL));
        let input = |lease_id: &str| EditMetadataInput {
            lease_id: lease_id.to_owned(),
            book_id: ID.to_owned(),
            changes: serde_json::from_value(json!({ "title": "X" })).unwrap(),
        };
        let run = |window: &WindowId, lease: &str| {
            edit_book_metadata_for(&leases, &case.store, window, &input(lease))
                .map_err(|error| error.code)
        };
        let unknown = "00000000-0000-4000-8000-000000000001";
        assert_eq!(run(&window, unknown), Err(SyncErrorCode::StaleSession));
        let stranger = WindowId::from_parts("publication", Some(TRUSTED_URL));
        assert_eq!(
            run(&stranger, unknown),
            Err(SyncErrorCode::CallerAuthorizationRejected)
        );
        assert!(case.staged().is_empty());
        let LeaseReply::Acquired { lease_id: lease } =
            leases.acquire(&window, ID, LeaseMode::Mutation).unwrap()
        else {
            panic!("the lease is free");
        };
        assert_eq!(run(&window, &lease), Ok(EditMetadataReply::Applied));
    }
}
