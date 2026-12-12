/* SPDX-License-Identifier: MPL-2.0 */
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use tauri::State;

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
}

pub(crate) fn validate_id(id: &str) -> Result<(), String> {
    if id.len() == 64 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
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
    let payload = serde_json::to_string(state).map_err(|e| e.to_string())?;
    if payload.len() > 8 * 1024 * 1024 {
        return Err("Reading state exceeds 8 MiB".into());
    }
    Ok(payload)
}

pub struct ReadingStore(Connection);

impl ReadingStore {
    pub fn open(path: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let connection = Connection::open(path)?;
        Ok(Self::initialize(connection)?)
    }

    fn initialize(connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS reading_states (
                book_id TEXT NOT NULL PRIMARY KEY,
                payload TEXT NOT NULL
            );"
        )?;
        Ok(Self(connection))
    }

    fn get(&self, id: &str) -> Result<Option<ReadingState>, String> {
        validate_id(id)?;
        let payload: Option<String> = self.0.query_row(
            "SELECT payload FROM reading_states WHERE book_id = ?1",
            [id],
            |row| row.get(0),
        ).optional().map_err(|e| e.to_string())?;
        payload.map(|value| serde_json::from_str(&value).map_err(|e| e.to_string())).transpose()
    }

    fn save(&self, state: &ReadingState) -> Result<(), String> {
        let payload = encode(state)?;
        self.0.execute(
            "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)
             ON CONFLICT(book_id) DO UPDATE SET payload = excluded.payload",
            params![&state.id, payload],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn import_if_missing(&self, state: &ReadingState) -> Result<ReadingState, String> {
        let payload = encode(state)?;
        self.0.execute(
            "INSERT INTO reading_states (book_id, payload) VALUES (?1, ?2)
             ON CONFLICT(book_id) DO NOTHING",
            params![&state.id, payload],
        ).map_err(|e| e.to_string())?;
        self.get(&state.id)?.ok_or_else(|| "Reading state missing after migration".into())
    }
}

pub type ManagedReadingStore = Mutex<ReadingStore>;

#[tauri::command]
pub fn read_reading_state(id: String, store: State<'_, ManagedReadingStore>) -> Result<Option<ReadingState>, String> {
    store.lock().map_err(|_| "Reading store lock poisoned".to_string())?.get(&id)
}

#[tauri::command]
pub fn write_reading_state(state: ReadingState, store: State<'_, ManagedReadingStore>) -> Result<(), String> {
    store.lock().map_err(|_| "Reading store lock poisoned".to_string())?.save(&state)
}

#[tauri::command]
pub fn migrate_reading_state(state: ReadingState, store: State<'_, ManagedReadingStore>) -> Result<ReadingState, String> {
    store.lock().map_err(|_| "Reading store lock poisoned".to_string())?.import_if_missing(&state)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn store() -> ReadingStore {
        ReadingStore::initialize(Connection::open_in_memory().unwrap()).unwrap()
    }
    fn state() -> ReadingState {
        ReadingState {
            id: "a".repeat(64),
            cfi: Some("epubcfi(/6/2)".into()),
            highlights: vec![Highlight {
                id: "highlight".into(), cfi: "epubcfi(/6/2)".into(), section: 0,
                chapter: "Chapter".into(), offset: 2, text: "Quoted passage".into(),
                note: "Personal note".into(), created_at: "2026-12-08".into(),
            }],
            words_per_minute: 225,
        }
    }

    #[test]
    fn missing_state_and_round_trip() {
        let store = store();
        let state = state();
        assert_eq!(store.get(&state.id).unwrap(), None);
        store.save(&state).unwrap();
        assert_eq!(store.get(&state.id).unwrap(), Some(state));
    }

    #[test]
    fn migration_preserves_existing_state_and_is_idempotent() {
        let store = store();
        let original = state();
        assert_eq!(store.import_if_missing(&original).unwrap(), original);
        let mut updated = original.clone();
        updated.words_per_minute = 250;
        updated.highlights[0].note = "New note".into();
        store.save(&updated).unwrap();
        assert_eq!(store.import_if_missing(&original).unwrap(), updated);
        assert_eq!(store.get(&original.id).unwrap(), Some(updated));
    }

    #[test]
    fn validates_input_and_keeps_other_books_separate() {
        let store = store();
        let original = state();
        store.save(&original).unwrap();
        let mut other = original.clone();
        other.id = "b".repeat(64);
        other.highlights.clear();
        store.save(&other).unwrap();
        assert_eq!(store.get(&original.id).unwrap(), Some(original.clone()));
        other.words_per_minute = 0;
        assert!(store.save(&other).is_err());
        assert!(store.get("../other").is_err());
        assert_eq!(store.get(&other.id).unwrap().unwrap().words_per_minute, 225);
    }
}
