/* SPDX-License-Identifier: MPL-2.0 */
use crate::content_store;
use crate::reader_lease::{BookLeaseRegistry, WindowId};
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::{Manager, State};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Highlight {
    id: String,
    cfi: String,
    section: u32,
    chapter: String,
    offset: u32,
    text: String,
    note: String,
    created_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingState {
    pub(crate) id: String,
    pub(crate) cfi: Option<String>,
    highlights: Vec<Highlight>,
    pub(crate) words_per_minute: u32,
    /// Fraction of the publication read, `0..=1` with at most three decimals;
    /// absent when unknown. Omitted when `None`, so states written before it
    /// existed keep their exact bytes.
    ///
    /// Decoding drops any non-number but keeps an invalid number, so that
    /// [`encode`] can reject it on a write path. Stored payloads must therefore
    /// be read through [`ReadingState::from_stored`].
    #[serde(
        default,
        deserialize_with = "number_or_absent",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) fraction: Option<f64>,
}

impl ReadingState {
    /// Decode a persisted payload. A malformed fraction reads as absent, so it
    /// never hides or blocks a book.
    ///
    /// # Errors
    ///
    /// Returns the decoding error when any other part of the payload is invalid.
    pub(crate) fn from_stored(payload: &str) -> serde_json::Result<Self> {
        let mut state: Self = serde_json::from_str(payload)?;
        state.fraction = state.fraction.filter(|value| is_fraction(*value));
        Ok(state)
    }
}

fn number_or_absent<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<f64>, D::Error> {
    Ok(serde_json::Value::deserialize(deserializer)?.as_f64())
}

fn is_fraction(value: f64) -> bool {
    (0.0..=1.0).contains(&value) && (value * 1000.0).round() / 1000.0 == value
}

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

fn caller_authorization_rejected() -> SyncError {
    SyncError::new(SyncErrorCode::CallerAuthorizationRejected)
}

pub(crate) fn validate_id(id: &str) -> Result<(), String> {
    if id.len() == 64
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        Ok(())
    } else {
        Err("Invalid publication fingerprint".into())
    }
}

pub(crate) fn encode(state: &ReadingState) -> Result<String, String> {
    validate_id(&state.id)?;
    if !(60..=800).contains(&state.words_per_minute) {
        return Err("Invalid reading speed".into());
    }
    if state.fraction.is_some_and(|value| !is_fraction(value)) {
        return Err("Invalid reading fraction".into());
    }
    let payload = serde_json::to_string(state).map_err(|e| e.to_string())?;
    if payload.len() > 8 * 1024 * 1024 {
        return Err("Reading state exceeds 8 MiB".into());
    }
    Ok(payload)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadReadingStateInput {
    book_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WriteLeasedReadingStateInput {
    lease_id: String,
    state: ReadingState,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct WriteLeasedStateReply {
    saved: bool,
}

fn book_removed(connection: &Connection, id: &str) -> rusqlite::Result<Option<bool>> {
    connection
        .query_row("SELECT removed FROM books WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()
}

pub struct ReadingStore(Connection);

impl ReadingStore {
    pub fn open(path: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let connection = Connection::open(path)?;
        Ok(Self::initialize(connection)?)
    }

    fn initialize(mut connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        content_store::migrate(&mut connection)?;
        Ok(Self(connection))
    }

    fn read_reading_state_v2(&mut self, id: &str) -> Result<Option<ReadingState>, SyncError> {
        if validate_id(id).is_err() {
            return Err(invalid_request());
        }
        let tx = self.0.transaction().map_err(|_| storage_error())?;
        if book_removed(&tx, id).map_err(|_| storage_error())? == Some(true) {
            return Err(invalid_request());
        }
        let payload: Option<String> = tx
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| storage_error())?;
        tx.commit().map_err(|_| storage_error())?;
        payload
            .map(|value| ReadingState::from_stored(&value).map_err(|_| storage_error()))
            .transpose()
    }

    /// Read retained state and annotation notes by identity regardless of
    /// visibility. Crate-private only: never exposed through any IPC boundary.
    pub(crate) fn read_retained_state(&self, id: &str) -> Result<Option<ReadingState>, SyncError> {
        if validate_id(id).is_err() {
            return Err(invalid_request());
        }
        let payload: Option<String> = self
            .0
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| storage_error())?;
        payload
            .map(|value| ReadingState::from_stored(&value).map_err(|_| storage_error()))
            .transpose()
    }

    fn save_leased_payload(&mut self, book_id: &str, payload: &str) -> Result<(), SyncError> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| storage_error())?;
        match book_removed(&tx, book_id).map_err(|_| storage_error())? {
            Some(false) => {}
            Some(true) | None => return Err(invalid_request()),
        }
        tx.execute(
            "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)
             ON CONFLICT(book_id) DO UPDATE SET payload = excluded.payload",
            params![book_id, payload],
        )
        .map_err(|_| storage_error())?;
        tx.commit().map_err(|_| storage_error())?;
        Ok(())
    }
}

pub type ManagedReadingStore = Mutex<ReadingStore>;

/// Command core for `read_reading_state_v2`, testable without a WebView.
pub(crate) fn read_reading_state_v2_for(
    store: &ManagedReadingStore,
    window: &WindowId,
    input: ReadReadingStateInput,
) -> Result<Option<ReadingState>, SyncError> {
    if !window.is_trusted() {
        return Err(caller_authorization_rejected());
    }
    let mut store = store.lock().map_err(|_| storage_error())?;
    store.read_reading_state_v2(&input.book_id)
}

/// Runs on the blocking pool: a leased write may hold the store while SQLite
/// waits.
#[tauri::command]
pub(crate) async fn read_reading_state_v2<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    input: ReadReadingStateInput,
) -> Result<Option<ReadingState>, SyncError> {
    let window = WindowId::from_webview(&webview);
    tauri::async_runtime::spawn_blocking(move || {
        let store = webview.state::<ManagedReadingStore>();
        read_reading_state_v2_for(store.inner(), &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

/// Command core for `write_leased_reading_state`, testable without a WebView.
///
/// The reader admission guard is held across the synchronous local transaction
/// so the book stays owned until this save settles, even if release or teardown
/// is requested meanwhile.
pub(crate) fn write_leased_reading_state_for(
    registry: &BookLeaseRegistry,
    store: &ManagedReadingStore,
    window: &WindowId,
    input: WriteLeasedReadingStateInput,
) -> Result<WriteLeasedStateReply, SyncError> {
    if !window.is_trusted() {
        return Err(caller_authorization_rejected());
    }
    let payload = encode(&input.state).map_err(|_| invalid_request())?;
    let _admission = registry.admit_reader(window, &input.state.id, &input.lease_id)?;
    let mut store = store.lock().map_err(|_| storage_error())?;
    store.save_leased_payload(&input.state.id, &payload)?;
    Ok(WriteLeasedStateReply { saved: true })
}

#[tauri::command]
pub(crate) async fn write_leased_reading_state<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    registry: State<'_, Arc<BookLeaseRegistry>>,
    input: WriteLeasedReadingStateInput,
) -> Result<WriteLeasedStateReply, SyncError> {
    let window = WindowId::from_webview(&webview);
    let registry = Arc::clone(registry.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let store = webview.state::<ManagedReadingStore>();
        write_leased_reading_state_for(&registry, store.inner(), &window, input)
    })
    .await
    .map_err(|_| storage_error())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library_store::{BookMetadata, LibraryStore};
    use crate::reader_lease::{BookLeaseRegistry, LeaseMode, LeaseReply, WindowId};
    use crate::sync_http::{SyncError, SyncErrorCode};
    use rusqlite::{params, OptionalExtension};
    use sha2::{Digest, Sha256};
    use std::sync::Mutex;

    fn store() -> ReadingStore {
        ReadingStore::initialize(Connection::open_in_memory().unwrap()).unwrap()
    }
    fn state() -> ReadingState {
        ReadingState {
            id: "a".repeat(64),
            cfi: Some("epubcfi(/6/2)".into()),
            highlights: vec![Highlight {
                id: "highlight".into(),
                cfi: "epubcfi(/6/2)".into(),
                section: 0,
                chapter: "Chapter".into(),
                offset: 2,
                text: "Quoted passage".into(),
                note: "Personal note".into(),
                created_at: "2026-12-08".into(),
            }],
            words_per_minute: 225,
            fraction: None,
        }
    }

    #[test]
    fn fraction_round_trips_and_absence_keeps_the_pre_slice_bytes() {
        const PRE_SLICE: &str = r#"{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","cfi":"epubcfi(/6/2)","highlights":[{"id":"highlight","cfi":"epubcfi(/6/2)","section":0,"chapter":"Chapter","offset":2,"text":"Quoted passage","note":"Personal note","createdAt":"2026-12-08"}],"wordsPerMinute":225}"#;
        assert_eq!(encode(&state()).unwrap(), PRE_SLICE);
        assert_eq!(ReadingState::from_stored(PRE_SLICE).unwrap(), state());

        let mut store = store();
        let id = "a".repeat(64);
        insert_book(&store, &id, false);
        for fraction in [0.0, 0.123, 1.0] {
            let mut value = state();
            value.fraction = Some(fraction);
            store
                .save_leased_payload(&id, &encode(&value).unwrap())
                .unwrap();
            assert_eq!(store.read_reading_state_v2(&id).unwrap(), Some(value));
        }
    }

    #[test]
    fn writes_of_an_invalid_fraction_are_rejected_without_saving() {
        let store = store();
        let id = "a".repeat(64);
        insert_book(&store, &id, false);
        let guarded = Mutex::new(store);
        let registry = BookLeaseRegistry::new();
        let window = trusted_window();
        let lease = acquire(&registry, &window, &id, LeaseMode::Reader);
        for fraction in [-0.001, 1.001, f64::NAN, f64::INFINITY, 0.1234] {
            let mut value = state();
            value.fraction = Some(fraction);
            let error = write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: lease.clone(),
                    state: value,
                },
            )
            .unwrap_err();
            assert_eq!(
                error,
                SyncError::new(SyncErrorCode::InvalidRequest),
                "{fraction}"
            );
        }
        // The same holds for a number arriving over IPC.
        for raw in ["-0.001", "1.001", "0.1234", "2"] {
            let mut json = serde_json::to_value(state()).unwrap();
            json["fraction"] = serde_json::from_str(raw).unwrap();
            let input: WriteLeasedReadingStateInput =
                serde_json::from_value(serde_json::json!({ "leaseId": lease, "state": json }))
                    .unwrap();
            assert!(
                write_leased_reading_state_for(&registry, &guarded, &window, input).is_err(),
                "{raw}"
            );
        }
        assert_eq!(reading_row(&guarded.lock().unwrap(), &id), None);
    }

    #[test]
    fn a_malformed_stored_fraction_reads_as_absent() {
        let mut store = store();
        let id = "a".repeat(64);
        insert_book(&store, &id, false);
        for raw in [r#""x""#, "null", "2", "{}", "-1", "0.1234"] {
            let payload = encode(&state()).unwrap().replace(
                r#""wordsPerMinute":225"#,
                &format!(r#""wordsPerMinute":225,"fraction":{raw}"#),
            );
            store
                .0
                .execute(
                    "INSERT OR REPLACE INTO reading_states (book_id, payload) VALUES (?1, ?2)",
                    params![&id, payload],
                )
                .unwrap();
            assert_eq!(
                store.read_reading_state_v2(&id).unwrap(),
                Some(state()),
                "{raw}"
            );
            assert_eq!(
                store.read_retained_state(&id).unwrap(),
                Some(state()),
                "{raw}"
            );
        }
    }

    fn state_for(id: &str) -> ReadingState {
        let mut value = state();
        value.id = id.to_owned();
        value
    }

    fn insert_book(store: &ReadingStore, id: &str, removed: bool) {
        store
            .0
            .execute(
                "INSERT INTO books (id, title, author, filename, removed)
                 VALUES (?1, 'Title', 'Author', 'book.epub', ?2)",
                params![id, removed],
            )
            .unwrap();
    }

    fn set_removed(store: &ReadingStore, id: &str, removed: bool) {
        store
            .0
            .execute(
                "UPDATE books SET removed = ?2 WHERE id = ?1",
                params![id, removed],
            )
            .unwrap();
    }

    fn reading_row(store: &ReadingStore, id: &str) -> Option<String> {
        store
            .0
            .query_row(
                "SELECT payload FROM reading_states WHERE book_id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .unwrap()
    }

    fn outbox_snapshot(store: &ReadingStore) -> Vec<(i64, String, String, String, String)> {
        let mut statement = store
            .0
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

    fn trusted_window() -> WindowId {
        WindowId::from_parts("main", Some("tauri://localhost/index.html"))
    }

    fn other_trusted_window() -> WindowId {
        WindowId::from_parts("main", Some("https://tauri.localhost/index.html"))
    }

    fn untrusted_window() -> WindowId {
        WindowId::from_parts("publication", Some("tauri://localhost/index.html"))
    }

    fn acquire(
        registry: &BookLeaseRegistry,
        window: &WindowId,
        book_id: &str,
        mode: LeaseMode,
    ) -> String {
        match registry.acquire(window, book_id, mode).unwrap() {
            LeaseReply::Acquired { lease_id } => lease_id,
            other => panic!("expected acquired lease, got {other:?}"),
        }
    }

    #[test]
    fn reading_opener_migrates_v1_fixture_and_preserves_state() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("minima.sqlite3");
        let data = b"legacy publication bytes";
        let id = format!("{:x}", Sha256::digest(data));
        let legacy_state = state_for(&id);
        let payload = encode(&legacy_state).unwrap();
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
                    params![&id, data.as_slice()],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)",
                    params![&id, payload],
                )
                .unwrap();
        }

        let mut store = ReadingStore::open(&db).unwrap();
        assert_eq!(
            store.read_reading_state_v2(&id).unwrap(),
            Some(legacy_state)
        );
        let mut columns = store
            .0
            .prepare("SELECT name FROM pragma_table_info('books')")
            .unwrap();
        let names: Vec<String> = columns
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(!names.contains(&"data".to_string()));
        let stored: Vec<u8> = store
            .0
            .query_row(
                "SELECT data FROM publication_content WHERE book_id = ?1",
                [&id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, data);
    }

    #[test]
    fn read_reading_state_v2_is_nullable_and_rejects_removed_or_corrupt() {
        let mut store = store();
        let present_id = "a".repeat(64);
        let removed_id = "b".repeat(64);
        let unknown_id = "c".repeat(64);
        let corrupt_id = "d".repeat(64);
        insert_book(&store, &present_id, false);
        insert_book(&store, &removed_id, true);
        insert_book(&store, &corrupt_id, false);

        let present_state = state_for(&present_id);
        assert_eq!(store.read_reading_state_v2(&present_id).unwrap(), None);
        store
            .save_leased_payload(&present_id, &encode(&present_state).unwrap())
            .unwrap();
        assert_eq!(
            store.read_reading_state_v2(&present_id).unwrap(),
            Some(present_state.clone())
        );
        assert_eq!(store.read_reading_state_v2(&unknown_id).unwrap(), None);

        let removed_state = state_for(&removed_id);
        store
            .0
            .execute(
                "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)",
                params![&removed_id, encode(&removed_state).unwrap()],
            )
            .unwrap();
        assert_eq!(
            store.read_reading_state_v2(&removed_id).unwrap_err(),
            SyncError::new(SyncErrorCode::InvalidRequest)
        );
        assert_eq!(
            store.read_retained_state(&removed_id).unwrap(),
            Some(removed_state)
        );

        store
            .0
            .execute(
                "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)",
                params![&corrupt_id, "{not valid JSON"],
            )
            .unwrap();
        assert_eq!(
            store.read_reading_state_v2(&corrupt_id).unwrap_err(),
            SyncError::new(SyncErrorCode::StorageError)
        );
        assert_eq!(
            store.read_reading_state_v2("../other").unwrap_err(),
            SyncError::new(SyncErrorCode::InvalidRequest)
        );
    }

    #[test]
    fn read_reading_state_v2_command_core_checks_trust_and_lock_poison() {
        let mut fixture = store();
        let id = "a".repeat(64);
        insert_book(&fixture, &id, false);
        let value = state_for(&id);
        fixture
            .save_leased_payload(&id, &encode(&value).unwrap())
            .unwrap();
        let locked = Mutex::new(fixture);
        let trusted = trusted_window();
        let untrusted = untrusted_window();

        assert_eq!(
            read_reading_state_v2_for(
                &locked,
                &untrusted,
                ReadReadingStateInput {
                    book_id: "not-a-fingerprint".into(),
                },
            )
            .unwrap_err(),
            SyncError::new(SyncErrorCode::CallerAuthorizationRejected)
        );
        assert_eq!(
            read_reading_state_v2_for(
                &locked,
                &trusted,
                ReadReadingStateInput {
                    book_id: id.clone()
                },
            )
            .unwrap(),
            Some(value.clone())
        );

        let mut poisoned_fixture = store();
        insert_book(&poisoned_fixture, &id, false);
        poisoned_fixture
            .save_leased_payload(&id, &encode(&value).unwrap())
            .unwrap();
        let poisoned = Mutex::new(poisoned_fixture);
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = poisoned.lock().unwrap();
            panic!("intentional poison for test");
        }));
        assert!(outcome.is_err());
        assert_eq!(
            read_reading_state_v2_for(&poisoned, &trusted, ReadReadingStateInput { book_id: id },)
                .unwrap_err(),
            SyncError::new(SyncErrorCode::StorageError)
        );
    }

    #[test]
    fn leased_write_saves_and_stages_state_with_a_valid_reader_lease() {
        let store = store();
        let id = "a".repeat(64);
        insert_book(&store, &id, false);
        let guarded = Mutex::new(store);
        let registry = BookLeaseRegistry::new();
        let window = trusted_window();
        let lease = acquire(&registry, &window, &id, LeaseMode::Reader);
        let value = state_for(&id);
        let reply = write_leased_reading_state_for(
            &registry,
            &guarded,
            &window,
            WriteLeasedReadingStateInput {
                lease_id: lease,
                state: value.clone(),
            },
        )
        .unwrap();
        assert_eq!(reply, WriteLeasedStateReply { saved: true });
        assert_eq!(
            read_reading_state_v2_for(
                &guarded,
                &window,
                ReadReadingStateInput {
                    book_id: id.clone()
                },
            )
            .unwrap(),
            Some(value.clone())
        );
        let payload: Option<String> = guarded
            .lock()
            .unwrap()
            .0
            .query_row(
                "SELECT payload FROM sync_outbox WHERE kind = 'state' AND book_id = ?1",
                [&id],
                |row| row.get(0),
            )
            .optional()
            .unwrap();
        assert_eq!(payload, Some(encode(&value).unwrap()));
    }

    #[test]
    fn leased_write_keeps_books_separate_and_enforces_speed_bounds() {
        let store = store();
        let a = "a".repeat(64);
        let b = "b".repeat(64);
        insert_book(&store, &a, false);
        insert_book(&store, &b, false);
        let guarded = Mutex::new(store);
        let registry = BookLeaseRegistry::new();
        let window = trusted_window();
        let lease_a = acquire(&registry, &window, &a, LeaseMode::Reader);
        let lease_b = acquire(&registry, &window, &b, LeaseMode::Reader);
        let state_a = state_for(&a);
        let mut state_b = state_for(&b);
        state_b.highlights[0].id = "other-highlight".into();
        let write = |lease_id: &str, state: ReadingState| {
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: lease_id.to_owned(),
                    state,
                },
            )
        };
        let read = |id: &str| {
            read_reading_state_v2_for(
                &guarded,
                &window,
                ReadReadingStateInput {
                    book_id: id.to_owned(),
                },
            )
            .unwrap()
        };
        write(&lease_a, state_a.clone()).unwrap();
        write(&lease_b, state_b.clone()).unwrap();

        for wpm in [59, 801] {
            let row_before = reading_row(&guarded.lock().unwrap(), &b);
            let mut invalid = state_b.clone();
            invalid.words_per_minute = wpm;
            assert_eq!(
                write(&lease_b, invalid).unwrap_err(),
                SyncError::new(SyncErrorCode::InvalidRequest),
                "speed {wpm}"
            );
            assert_eq!(reading_row(&guarded.lock().unwrap(), &b), row_before);
            assert_eq!(read(&a), Some(state_a.clone()));
        }
        for wpm in [60, 800] {
            let mut valid = state_b.clone();
            valid.words_per_minute = wpm;
            write(&lease_b, valid.clone()).unwrap();
            assert_eq!(read(&b), Some(valid));
            assert_eq!(read(&a), Some(state_a.clone()));
        }
    }

    #[test]
    fn leased_write_refuses_bad_tokens_foreign_windows_and_hidden_books() {
        let store = store();
        let mutation_book = "1".repeat(64);
        let expired_book = "2".repeat(64);
        let foreign_book = "3".repeat(64);
        let wrong_lease_book = "4".repeat(64);
        let wrong_state_book = "5".repeat(64);
        let untrusted_book = "6".repeat(64);
        let hidden_book = "7".repeat(64);
        let unknown_book = "8".repeat(64);
        let malformed_book = "0".repeat(64);
        let bad_state_book = "9".repeat(64);
        for id in [
            &mutation_book,
            &expired_book,
            &foreign_book,
            &wrong_lease_book,
            &wrong_state_book,
            &untrusted_book,
            &hidden_book,
            &malformed_book,
            &bad_state_book,
        ] {
            insert_book(&store, id, false);
        }
        set_removed(&store, &hidden_book, true);
        let guarded = Mutex::new(store);
        let registry = BookLeaseRegistry::new();
        let window = trusted_window();
        let other_window = other_trusted_window();
        let invalid = SyncError::new(SyncErrorCode::InvalidRequest);
        let outbox_before = outbox_snapshot(&guarded.lock().unwrap());
        let rows_before = reading_states_count(&guarded.lock().unwrap());

        let mutation_lease = acquire(&registry, &window, &mutation_book, LeaseMode::Mutation);
        assert_eq!(
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: mutation_lease,
                    state: state_for(&mutation_book),
                },
            )
            .unwrap_err(),
            invalid
        );

        let expired_lease = acquire(&registry, &window, &expired_book, LeaseMode::Reader);
        assert!(
            registry
                .release(&window, &expired_book, &expired_lease)
                .unwrap()
                .released
        );
        assert_eq!(
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: expired_lease,
                    state: state_for(&expired_book),
                },
            )
            .unwrap_err(),
            invalid
        );

        let foreign_lease = acquire(&registry, &other_window, &foreign_book, LeaseMode::Reader);
        assert_eq!(
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: foreign_lease,
                    state: state_for(&foreign_book),
                },
            )
            .unwrap_err(),
            invalid
        );

        let wrong_lease = acquire(&registry, &window, &wrong_lease_book, LeaseMode::Reader);
        assert_eq!(
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: wrong_lease,
                    state: state_for(&wrong_state_book),
                },
            )
            .unwrap_err(),
            invalid
        );

        let untrusted_lease = acquire(&registry, &window, &untrusted_book, LeaseMode::Reader);
        assert_eq!(
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &untrusted_window(),
                WriteLeasedReadingStateInput {
                    lease_id: untrusted_lease,
                    state: state_for(&untrusted_book),
                },
            )
            .unwrap_err(),
            SyncError::new(SyncErrorCode::CallerAuthorizationRejected)
        );

        let hidden_lease = acquire(&registry, &window, &hidden_book, LeaseMode::Reader);
        assert_eq!(
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: hidden_lease,
                    state: state_for(&hidden_book),
                },
            )
            .unwrap_err(),
            invalid
        );

        let unknown_lease = acquire(&registry, &window, &unknown_book, LeaseMode::Reader);
        assert_eq!(
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: unknown_lease,
                    state: state_for(&unknown_book),
                },
            )
            .unwrap_err(),
            invalid
        );

        assert_eq!(
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: "not-a-uuid".into(),
                    state: state_for(&malformed_book),
                },
            )
            .unwrap_err(),
            invalid
        );

        let bad_state_lease = acquire(&registry, &window, &bad_state_book, LeaseMode::Reader);
        let mut bad_state = state_for(&bad_state_book);
        bad_state.words_per_minute = 0;
        assert_eq!(
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: bad_state_lease,
                    state: bad_state,
                },
            )
            .unwrap_err(),
            invalid
        );

        assert_eq!(reading_states_count(&guarded.lock().unwrap()), rows_before);
        assert_eq!(outbox_snapshot(&guarded.lock().unwrap()), outbox_before);
        let hidden_still_removed: bool = guarded
            .lock()
            .unwrap()
            .0
            .query_row(
                "SELECT removed FROM books WHERE id = ?1",
                [&hidden_book],
                |row| row.get(0),
            )
            .unwrap();
        assert!(hidden_still_removed);
    }

    fn reading_states_count(store: &ReadingStore) -> i64 {
        store
            .0
            .query_row("SELECT count(*) FROM reading_states", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn leased_write_rolls_back_state_and_staging_on_trigger_failure() {
        let store = store();
        let id = "a".repeat(64);
        insert_book(&store, &id, false);
        let guarded = Mutex::new(store);
        let registry = BookLeaseRegistry::new();
        let window = trusted_window();
        let lease = acquire(&registry, &window, &id, LeaseMode::Reader);
        let first = state_for(&id);
        let before_failure_outbox = outbox_snapshot(&guarded.lock().unwrap());

        guarded
            .lock()
            .unwrap()
            .0
            .execute_batch(
                "CREATE TRIGGER fail_state_outbox BEFORE INSERT ON sync_outbox
                 BEGIN SELECT RAISE(ABORT, 'SENTINEL trigger failure'); END;",
            )
            .unwrap();
        let error = write_leased_reading_state_for(
            &registry,
            &guarded,
            &window,
            WriteLeasedReadingStateInput {
                lease_id: lease.clone(),
                state: first.clone(),
            },
        )
        .unwrap_err();
        assert_eq!(error, SyncError::new(SyncErrorCode::StorageError));
        assert!(!error.message.contains("SENTINEL"));
        assert_eq!(reading_row(&guarded.lock().unwrap(), &id), None);
        assert_eq!(
            outbox_snapshot(&guarded.lock().unwrap()),
            before_failure_outbox
        );

        guarded
            .lock()
            .unwrap()
            .0
            .execute_batch("DROP TRIGGER fail_state_outbox")
            .unwrap();
        write_leased_reading_state_for(
            &registry,
            &guarded,
            &window,
            WriteLeasedReadingStateInput {
                lease_id: lease.clone(),
                state: first.clone(),
            },
        )
        .unwrap();
        let row_before = reading_row(&guarded.lock().unwrap(), &id);
        let outbox_before = outbox_snapshot(&guarded.lock().unwrap());

        guarded
            .lock()
            .unwrap()
            .0
            .execute_batch(
                "CREATE TRIGGER fail_state_outbox BEFORE INSERT ON sync_outbox
                 BEGIN SELECT RAISE(ABORT, 'SENTINEL trigger failure'); END;",
            )
            .unwrap();
        let mut second = first.clone();
        second.cfi = Some("epubcfi(/6/4)".into());
        second.words_per_minute = 310;
        second.highlights[0].note = "Changed note".into();
        let error = write_leased_reading_state_for(
            &registry,
            &guarded,
            &window,
            WriteLeasedReadingStateInput {
                lease_id: lease.clone(),
                state: second.clone(),
            },
        )
        .unwrap_err();
        assert_eq!(error, SyncError::new(SyncErrorCode::StorageError));
        assert_eq!(reading_row(&guarded.lock().unwrap(), &id), row_before);
        assert_eq!(outbox_snapshot(&guarded.lock().unwrap()), outbox_before);

        guarded
            .lock()
            .unwrap()
            .0
            .execute_batch("DROP TRIGGER fail_state_outbox")
            .unwrap();
        write_leased_reading_state_for(
            &registry,
            &guarded,
            &window,
            WriteLeasedReadingStateInput {
                lease_id: lease,
                state: second.clone(),
            },
        )
        .unwrap();
        assert_eq!(
            read_reading_state_v2_for(&guarded, &window, ReadReadingStateInput { book_id: id },)
                .unwrap(),
            Some(second)
        );
    }

    #[test]
    fn reopened_stores_read_installed_bytes_and_committed_state() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("minima.sqlite3");
        let bytes = b"installed publication bytes";
        let id = format!("{:x}", Sha256::digest(bytes));
        let metadata = BookMetadata {
            id: id.clone(),
            title: "Installed".into(),
            author: "Author".into(),
            filename: "installed.epub".into(),
        };
        let value = state_for(&id);
        {
            let mut library = LibraryStore::open(&db).unwrap();
            library.insert_if_missing(&metadata, bytes).unwrap();
            let reading = ReadingStore::open(&db).unwrap();
            let guarded = Mutex::new(reading);
            let registry = BookLeaseRegistry::new();
            let window = trusted_window();
            let lease = acquire(&registry, &window, &id, LeaseMode::Reader);
            write_leased_reading_state_for(
                &registry,
                &guarded,
                &window,
                WriteLeasedReadingStateInput {
                    lease_id: lease,
                    state: value.clone(),
                },
            )
            .unwrap();
        }

        let library = LibraryStore::open(&db).unwrap();
        assert_eq!(library.read_publication_v2(&id).unwrap(), bytes);
        let listed: Vec<BookMetadata> = library
            .list()
            .unwrap()
            .into_iter()
            .map(|entry| entry.book)
            .collect();
        assert_eq!(listed, vec![metadata]);
        let mut reading = ReadingStore::open(&db).unwrap();
        assert_eq!(reading.read_reading_state_v2(&id).unwrap(), Some(value));
    }
}
