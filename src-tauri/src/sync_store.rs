/* SPDX-License-Identifier: MPL-2.0 */
use crate::reading_store::{encode, ReadingState};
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
    /// Apply a projected highlight state to a local book, optionally creating a missing state.
    /// No pending local edits may exist, and both revision and reader state
    /// must still match. The trigger-generated echo is removed inside the
    /// same write transaction, before any other connection can insert work.
    fn apply_highlights(&mut self, revision: i64, document: &str,
        expected: Option<&ReadingState>, next: &ReadingState) -> Result<bool, String> {
        if revision < 0 || revision >= 9_007_199_254_740_991 ||
            document.len() > MAX_DOCUMENT_BYTES || match expected {
                Some(state) => state.id != next.id || state.cfi != next.cfi ||
                    state.words_per_minute != next.words_per_minute,
                None => next.cfi.is_some() || next.words_per_minute != 225,
            } {
            return Err("Invalid highlight projection".into());
        }
        if let Some(state) = expected { encode(state)?; }
        let payload = encode(next)?;
        let mut proposed: serde_json::Value = serde_json::from_str(document)
            .map_err(|_| "Invalid sync JSON".to_string())?;
        let tx = self.0.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db_error)?;
        let (actual_revision, original): (i64, Option<String>) = tx.query_row(
            "SELECT revision, document FROM sync_document WHERE singleton=1", [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).map_err(db_error)?;
        let pending: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [],
            |row| row.get(0)).map_err(db_error)?;
        if actual_revision != revision || pending { return Ok(false); }
        let current: Option<Option<String>> = tx.query_row(
            "SELECT s.payload FROM books b LEFT JOIN reading_states s ON b.id=s.book_id WHERE b.id=?1",
            [&next.id], |row| row.get(0)).optional().map_err(db_error)?;
        match (current, expected) {
            (Some(Some(payload)), Some(state)) => {
                let persisted: ReadingState = serde_json::from_str(&payload).map_err(|e| e.to_string())?;
                if &persisted != state { return Ok(false); }
            }
            (Some(None), None) => {}
            _ => return Ok(false),
        }
        let Some(original) = original else { return Ok(false); };
        let mut original: serde_json::Value = serde_json::from_str(&original)
            .map_err(|_| "Invalid stored sync JSON".to_string())?;
        // Only observed highlight versions may change; never replace the journal
        // or device identity through this specialized path.
        let old_observed = original.as_object_mut().and_then(|o| o.remove("observed"))
            .ok_or("Missing stored observed versions")?;
        let new_observed = proposed.as_object_mut().and_then(|o| o.remove("observed"))
            .ok_or("Missing proposed observed versions")?;
        let old = old_observed.as_object().ok_or("Invalid stored observed versions")?;
        let new = new_observed.as_object().ok_or("Invalid proposed observed versions")?;
        let prefix = format!("{}/highlight/", next.id);
        if original != proposed || original.get("version").and_then(|v| v.as_u64()) != Some(1) ||
            old.keys().any(|key| !new.contains_key(key)) ||
            new.iter().any(|(key, value)| old.get(key) != Some(value) &&
                (!key.starts_with(&prefix) || !value.is_string())) || old == new {
            return Err("Invalid observed highlight update".into());
        }
        tx.execute("INSERT INTO reading_states (book_id,payload) VALUES (?2,?1)
            ON CONFLICT(book_id) DO UPDATE SET payload=excluded.payload",
            params![payload, &next.id]).map_err(db_error)?;
        tx.execute("DELETE FROM sync_outbox WHERE kind='state' AND book_id=?1",
            [&next.id]).map_err(db_error)?;
        tx.execute("UPDATE sync_document SET revision=revision+1, document=?1 WHERE singleton=1",
            [document]).map_err(db_error)?;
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

#[tauri::command]
pub fn apply_sync_highlights(revision: i64, document: String, expected: Option<ReadingState>,
    next: ReadingState, store: State<'_, ManagedSyncStore>) -> Result<bool, String> {
    store.lock().map_err(|_| "Sync store unavailable".to_string())?
        .apply_highlights(revision, &document, expected.as_ref(), &next)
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
    fn remote_highlights_commit_atomically_and_do_not_echo() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        store.commit(initial.revision, DOC, Some(initial.pending.unwrap().sequence)).unwrap();
        let id = "a".repeat(64);
        store.0.execute("INSERT INTO books VALUES (?1,'Title','Author','a.epub',X'00')", [&id]).unwrap();
        let expected: ReadingState = serde_json::from_value(serde_json::json!({
            "id": id, "cfi": "epubcfi(/6/2)", "highlights": [], "wordsPerMinute": 225
        })).unwrap();
        let mut next_json = serde_json::to_value(&expected).unwrap();
        next_json["highlights"] = serde_json::json!([{
            "id":"h", "cfi":"epubcfi(/6/2)", "section":0, "chapter":"One",
            "offset":0, "text":"Quote", "note":"Remote", "createdAt":"2026-12-09"
        }]);
        let next: ReadingState = serde_json::from_value(next_json).unwrap();
        store.0.execute("INSERT INTO reading_states VALUES (?1,?2)", params![&id,encode(&expected).unwrap()]).unwrap();
        let base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[]},"observed":{}}).to_string();
        let mut proposed: serde_json::Value = serde_json::from_str(&base).unwrap();
        proposed["observed"][format!("{}/highlight/h", id)] = serde_json::json!("remote-version");
        let proposed = proposed.to_string();
        let pending = store.read(true).unwrap();
        assert!(!store.apply_highlights(pending.revision, &proposed, Some(&expected), &next).unwrap());
        for _ in 0..2 {
            let snapshot = store.read(true).unwrap();
            assert!(store.commit(snapshot.revision, &base, Some(snapshot.pending.unwrap().sequence)).unwrap());
        }
        let revision = store.read(true).unwrap().revision;
        assert!(!store.apply_highlights(revision-1, &proposed, Some(&expected), &next).unwrap());
        assert!(!store.apply_highlights(revision, &proposed, Some(&next), &next).unwrap());
        let mut wrong = next.clone();
        wrong.words_per_minute = 300;
        assert!(store.apply_highlights(revision, &proposed, Some(&expected), &wrong).is_err());
        assert_eq!(store.read(true).unwrap().revision, revision);
        // Force failure after writing the reader state and removing the echo.
        // Dropping the failed transaction must roll all of those writes back.
        store.0.execute_batch("CREATE TRIGGER reject_sync_document BEFORE UPDATE ON sync_document BEGIN SELECT RAISE(ABORT, 'test rollback'); END;").unwrap();
        assert!(store.apply_highlights(revision, &proposed, Some(&expected), &next).is_err());
        let rollback = store.read(true).unwrap();
        assert_eq!(rollback.revision, revision);
        assert_eq!(rollback.document.as_deref(), Some(base.as_str()));
        assert!(rollback.pending.is_none());
        let payload: String = store.0.query_row("SELECT payload FROM reading_states WHERE book_id=?1",
            [&id], |r| r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<ReadingState>(&payload).unwrap(), expected);
        store.0.execute_batch("DROP TRIGGER reject_sync_document").unwrap();
        assert!(store.apply_highlights(revision, &proposed, Some(&expected), &next).unwrap());
        let after = store.read(true).unwrap();
        assert_eq!(after.revision, revision+1);
        assert_eq!(after.document.as_deref(), Some(proposed.as_str()));
        assert!(after.pending.is_none());
        let stored: String = store.0.query_row("SELECT payload FROM reading_states WHERE book_id=?1",
            [&id], |r| r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<ReadingState>(&stored).unwrap(), next);
        assert!(!store.apply_highlights(revision, &proposed, Some(&expected), &next).unwrap());
        // Ordinary local edits still stage a new snapshot after remote application.
        store.0.execute("UPDATE reading_states SET payload=?1 WHERE book_id=?2",
            params![encode(&expected).unwrap(), &id]).unwrap();
        assert!(store.read(true).unwrap().pending.is_some());
    }

    #[test]
    fn remote_highlights_create_only_a_missing_state_without_echo() {
        let mut store = store();
        let initial = store.read(true).unwrap();
        store.commit(initial.revision, DOC, Some(initial.pending.unwrap().sequence)).unwrap();
        let id = "b".repeat(64);
        let next: ReadingState = serde_json::from_value(serde_json::json!({
            "id": id, "cfi": null, "wordsPerMinute": 225, "highlights": [{
                "id":"h", "cfi":"epubcfi(/6/2)", "section":0, "chapter":"One",
                "offset":0, "text":"Quote", "note":"Remote", "createdAt":"2026-12-09"
            }]
        })).unwrap();
        let base = serde_json::json!({"version":1,"deviceId":"device","journal":{"version":1,"operations":[]},"observed":{}}).to_string();
        let mut proposed: serde_json::Value = serde_json::from_str(&base).unwrap();
        proposed["observed"][format!("{}/highlight/h", id)] = serde_json::json!("remote-version");
        let proposed = proposed.to_string();
        let revision = store.read(true).unwrap().revision;
        assert!(store.commit(revision, &base, None).unwrap());
        assert!(!store.apply_highlights(revision+1, &proposed, None, &next).unwrap());
        store.0.execute("INSERT INTO books VALUES (?1,'Title','Author','b.epub',X'00')", [&id]).unwrap();
        let pending = store.read(true).unwrap();
        assert!(!store.apply_highlights(pending.revision, &proposed, None, &next).unwrap());
        assert!(store.commit(pending.revision, &base, Some(pending.pending.unwrap().sequence)).unwrap());
        let revision = store.read(true).unwrap().revision;
        let mut invalid = next.clone();
        invalid.cfi = Some("epubcfi(/6/4)".into());
        assert!(store.apply_highlights(revision, &proposed, None, &invalid).is_err());
        assert!(store.apply_highlights(revision, &proposed, None, &next).unwrap());
        let stored: String = store.0.query_row("SELECT payload FROM reading_states WHERE book_id=?1",
            [&id], |r| r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<ReadingState>(&stored).unwrap(), next);
        let after = store.read(true).unwrap();
        assert!(after.pending.is_none());
        assert_eq!(after.revision, revision+1);
        assert!(!store.apply_highlights(after.revision, &proposed, None, &next).unwrap());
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
