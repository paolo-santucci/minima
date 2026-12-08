/* SPDX-License-Identifier: MPL-2.0 */
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::State;

const MAX_DOCUMENT_BYTES: usize = 12 * 1024 * 1024;
const MAX_PENDING_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSnapshot {
    sequence: i64,
    kind: String,
    book_id: String,
    payload: String,
    captured_at: String,
}

#[derive(Debug, Serialize)]
pub struct SyncSnapshot {
    revision: i64,
    document: Option<String>,
    pending: Option<PendingSnapshot>,
}

pub struct SyncStore(Connection);
pub type ManagedSyncStore = Mutex<SyncStore>;

impl SyncStore {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::initialize(Connection::open(path)?)
    }

    fn initialize(mut connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(Duration::from_secs(5))?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(include_str!("sync_schema.sql"))?;
        tx.commit()?;
        Ok(Self(connection))
    }

    fn read(&mut self, include_pending: bool) -> rusqlite::Result<SyncSnapshot> {
        let tx = self.0.transaction()?;
        let (revision, document) = tx.query_row(
            "SELECT revision, document FROM sync_document WHERE singleton = 1", [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let pending = if include_pending {
            tx.query_row(
                "SELECT sequence, kind, book_id, payload, captured_at FROM sync_outbox ORDER BY sequence LIMIT 1", [],
                |row| Ok(PendingSnapshot {
                    sequence: row.get(0)?, kind: row.get(1)?, book_id: row.get(2)?,
                    payload: row.get(3)?, captured_at: row.get(4)?,
                }),
            ).optional()?
        } else { None };
        tx.commit()?;
        Ok(SyncSnapshot { revision, document, pending })
    }

    fn commit(&mut self, revision: i64, document: &str, acknowledge: Option<i64>) -> Result<bool, String> {
        if revision < 0 || revision >= 9_007_199_254_740_991 || acknowledge.is_some_and(|n| n <= 0) ||
            document.len() > MAX_DOCUMENT_BYTES {
            return Err("Invalid sync snapshot".into());
        }
        let value: serde_json::Value = serde_json::from_str(document).map_err(|_| "Invalid sync JSON".to_string())?;
        if value.get("version").and_then(|v| v.as_u64()) != Some(1) {
            return Err("Unsupported sync storage version".into());
        }
        let tx = self.0.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db_error)?;
        let changed = tx.execute(
            "UPDATE sync_document SET revision = revision + 1, document = ?1 WHERE singleton = 1 AND revision = ?2",
            params![document, revision],
        ).map_err(db_error)?;
        if changed != 1 { return Ok(false); }
        if let Some(sequence) = acknowledge {
            // A newer coalesced outbox row must not be acknowledged by an older reader.
            tx.execute("DELETE FROM sync_outbox WHERE sequence = ?1", [sequence]).map_err(db_error)?;
        }
        tx.commit().map_err(db_error)?;
        Ok(true)
    }
}

fn db_error(error: rusqlite::Error) -> String { error.to_string() }

#[tauri::command]
pub fn read_sync_snapshot(include_pending: bool, store: State<'_, ManagedSyncStore>) -> Result<SyncSnapshot, String> {
    let mut store = store.lock().map_err(|_| "Sync store unavailable".to_string())?;
    let result = store.read(include_pending).map_err(db_error)?;
    if result.pending.as_ref().is_some_and(|p| p.payload.len() > MAX_PENDING_BYTES) {
        return Err("Pending sync data exceeds limit; local data is retained".into());
    }
    Ok(result)
}

#[tauri::command]
pub fn commit_sync_snapshot(revision: i64, document: String, acknowledge: Option<i64>, store: State<'_, ManagedSyncStore>) -> Result<bool, String> {
    store.lock().map_err(|_| "Sync store unavailable".to_string())?.commit(revision, &document, acknowledge)
}

#[cfg(test)]
mod tests {
    use super::*;
    const DOC: &str = r#"{"version":1,"journal":{"version":1,"operations":[]}}"#;

    fn store() -> SyncStore {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(
            "CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT, author TEXT, filename TEXT, data BLOB);
             CREATE TABLE reading_states (book_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
             INSERT INTO books VALUES ('book','Title','Author','book.epub',X'00');"
        ).unwrap();
        SyncStore::initialize(connection).unwrap()
    }

    #[test]
    fn backfills_existing_data_and_acknowledges_only_once() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        let pending = initial.pending.unwrap();
        assert_eq!(pending.kind, "book");
        assert!(!pending.payload.contains("data"));
        assert!(store.commit(initial.revision, DOC, Some(pending.sequence)).unwrap());
        assert!(!store.commit(initial.revision, DOC, None).unwrap());
        assert!(store.read(true).unwrap().pending.is_none());
        let mut reopened = SyncStore::initialize(store.0).unwrap();
        assert!(reopened.read(true).unwrap().pending.is_none());
    }

    #[test]
    fn captures_state_with_transaction_and_preserves_newer_outbox_row() {
        let mut store = store();
        let first = store.read(true).unwrap();
        store.commit(first.revision, DOC, Some(first.pending.unwrap().sequence)).unwrap();
        store.0.execute("INSERT INTO reading_states VALUES ('book','first')", []).unwrap();
        let snapshot = store.read(true).unwrap();
        let pending = snapshot.pending.unwrap();
        store.0.execute("UPDATE reading_states SET payload = 'second' WHERE book_id = 'book'", []).unwrap();
        assert!(store.commit(snapshot.revision, DOC, Some(pending.sequence)).unwrap());
        let newest = store.read(true).unwrap().pending.unwrap();
        assert_eq!(newest.payload, "second");
        assert!(newest.sequence > pending.sequence);
        {
            let tx = store.0.transaction().unwrap();
            tx.execute("UPDATE reading_states SET payload = 'rolled back' WHERE book_id = 'book'", []).unwrap();
        }
        assert_eq!(store.read(true).unwrap().pending.unwrap().payload, "second");
    }

    #[test]
    fn failed_commit_does_not_consume_pending_data() {
        let mut store = store();
        let snapshot = store.read(true).unwrap();
        let seq = snapshot.pending.unwrap().sequence;
        assert!(store.commit(snapshot.revision, "invalid", Some(seq)).is_err());
        assert_eq!(store.read(true).unwrap().pending.unwrap().sequence, seq);
    }
}
