// SPDX-License-Identifier: MPL-2.0
//! The device-local record of cover objects (LIB-016) and the thumbnail it feeds.
//!
//! `cover_objects` says, per destination scope, whether the cover object of a book
//! is known to be at the provider (`present`) or was asked for and not found
//! (`missing`, with the time, so the provider is asked again at most once a day).
//! It is never synced, no outbox trigger watches it, and a disconnect or a switch of
//! provider or destination clears the rows of the old scope (see [`clear_scope`] and
//! [`retain_scope`], which run inside the provider transactions).
//!
//! The store also reads the thumbnail to upload and inserts a downloaded one. A
//! downloaded thumbnail never replaces one this device made itself (`cover_thumbnails`
//! is a cache that each device fills from the EPUB it holds), and it is only kept for
//! a book the catalog still lists or a live journal book without a catalog row yet.

use crate::cover_thumbnails;
use crate::materialization_store;
use crate::sync_provider::ProviderKind;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

/// How long a `missing` answer holds before the provider is asked again.
const MISSING_RECHECK: &str = "-1 day";

/// What the provider is known to hold for one book.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CoverState {
    Present,
    Missing,
}

impl CoverState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Present => "present",
            Self::Missing => "missing",
        }
    }
}

/// Why a download of a cover does not need the provider, or that it does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DownloadGate {
    /// This device already has a thumbnail for the book.
    Held,
    /// The book is removed, or is neither visible in the catalog nor live in the journal.
    NotProjected,
    /// The provider answered `missing` less than a day ago.
    NotDue,
    /// Ask the provider.
    Proceed,
}

/// What became of a downloaded thumbnail.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stored {
    /// Inserted; the book had no thumbnail.
    Inserted,
    /// The book got a thumbnail of its own while the download ran; it is kept.
    Held,
    /// The book became removed or stopped being listed while the download ran; nothing is kept.
    NotProjected,
}

pub(crate) struct CoverObjectStore(Connection);
pub(crate) type ManagedCoverObjects = Mutex<CoverObjectStore>;

impl CoverObjectStore {
    /// Open the shared database. The `cover_objects` table belongs to catalog schema
    /// version 10 and the `books` table to the content schema, both applied by the
    /// stores opened before this one; the thumbnail table is applied here too.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::initialize(Connection::open(path)?)
    }

    pub(crate) fn initialize(connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch(cover_thumbnails::SCHEMA)?;
        Ok(Self(connection))
    }

    /// The connection, for tests that arrange rows the store has no reason to write.
    #[cfg(test)]
    pub(crate) fn connection(&self) -> &Connection {
        &self.0
    }

    /// The current time in the format of `checked_at`.
    pub(crate) fn now(&self) -> rusqlite::Result<String> {
        self.0
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |row| {
                row.get(0)
            })
    }

    /// What the scope is known to hold for `book_id`.
    pub(crate) fn state(
        &self,
        kind: ProviderKind,
        scope: &str,
        book_id: &str,
    ) -> rusqlite::Result<Option<CoverState>> {
        let state: Option<String> = self
            .0
            .query_row(
                "SELECT state FROM cover_objects
                 WHERE provider = ?1 AND scope = ?2 AND book_id = ?3",
                params![kind.as_str(), scope, book_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(state.and_then(|state| match state.as_str() {
            "present" => Some(CoverState::Present),
            "missing" => Some(CoverState::Missing),
            _ => None,
        }))
    }

    /// Record what the provider answered, replacing the earlier answer.
    pub(crate) fn record(
        &self,
        kind: ProviderKind,
        scope: &str,
        book_id: &str,
        state: CoverState,
        now: &str,
    ) -> rusqlite::Result<()> {
        record_in(&self.0, kind, scope, book_id, state, now)
    }

    /// Forget what is recorded about the objects of a book that were deleted from the
    /// scope: the cover, and the proof that the EPUB can be downloaded again.
    pub(crate) fn forget_book(
        &mut self,
        kind: ProviderKind,
        scope: &str,
        book_id: &str,
    ) -> rusqlite::Result<()> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "DELETE FROM cover_objects WHERE provider = ?1 AND scope = ?2 AND book_id = ?3",
            params![kind.as_str(), scope, book_id],
        )?;
        tx.execute(
            "DELETE FROM content_recoverability WHERE book_id = ?1",
            [book_id],
        )?;
        tx.commit()
    }

    /// The thumbnail this device holds for `book_id`: its content type and bytes.
    pub(crate) fn thumbnail(&self, book_id: &str) -> rusqlite::Result<Option<(String, Vec<u8>)>> {
        self.0
            .query_row(
                "SELECT mime, bytes FROM cover_thumbnails WHERE book_id = ?1",
                [book_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
    }

    /// Whether a download needs the provider, in the order the contract names the
    /// reasons: a thumbnail already held, a book removed or listed by neither the
    /// catalog nor the live journal, a `missing` answer younger than a day.
    pub(crate) fn download_gate(
        &self,
        kind: ProviderKind,
        scope: &str,
        book_id: &str,
        now: &str,
    ) -> rusqlite::Result<DownloadGate> {
        let exists = |sql: &str, params: &[&dyn rusqlite::ToSql]| -> rusqlite::Result<bool> {
            Ok(self
                .0
                .query_row(sql, params, |_| Ok(()))
                .optional()?
                .is_some())
        };
        if exists(
            "SELECT 1 FROM cover_thumbnails WHERE book_id = ?1",
            &[&book_id],
        )? {
            return Ok(DownloadGate::Held);
        }
        if !cover_book_listed(&self.0, book_id)? {
            return Ok(DownloadGate::NotProjected);
        }
        let recently_missing = exists(
            "SELECT 1 FROM cover_objects
             WHERE provider = ?1 AND scope = ?2 AND book_id = ?3 AND state = 'missing'
               AND checked_at > strftime('%Y-%m-%dT%H:%M:%fZ', ?4, ?5)",
            &[&kind.as_str(), &scope, &book_id, &now, &MISSING_RECHECK],
        )?;
        Ok(if recently_missing {
            DownloadGate::NotDue
        } else {
            DownloadGate::Proceed
        })
    }

    /// Keep a downloaded thumbnail only if the book still has none and is still
    /// visible in the catalog or live in the journal, and note that the scope holds
    /// the object, in one transaction.
    ///
    /// The insert never replaces: `write_cover_thumbnail` is the only upsert, for the
    /// thumbnail this device made. The object is recorded `present` unless the book
    /// stopped being listed, since the provider does hold it either way.
    pub(crate) fn store_downloaded(
        &mut self,
        kind: ProviderKind,
        scope: &str,
        book_id: &str,
        mime: &str,
        bytes: &[u8],
        now: &str,
    ) -> rusqlite::Result<Stored> {
        // Immediate: this transaction reads and then writes, so it takes the write lock
        // up front and waits on the busy timeout instead of failing at the upgrade.
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !cover_book_listed(&tx, book_id)? {
            return Ok(Stored::NotProjected);
        }
        let inserted = tx.execute(
            "INSERT INTO cover_thumbnails (book_id, mime, bytes) VALUES (?1, ?2, ?3)
             ON CONFLICT(book_id) DO NOTHING",
            params![book_id, mime, bytes],
        )?;
        record_in(&tx, kind, scope, book_id, CoverState::Present, now)?;
        tx.commit()?;
        Ok(if inserted == 1 {
            Stored::Inserted
        } else {
            Stored::Held
        })
    }
}

/// Whether a cover may be kept for `book_id`: an unremoved catalog row, or a
/// live sole-head book in the stored journal (a cloud card this device does not
/// hold yet). A removed row always wins; an unreadable or absent journal never
/// authorizes a cloud book.
fn cover_book_listed(connection: &Connection, book_id: &str) -> rusqlite::Result<bool> {
    let removed: Option<i64> = connection
        .query_row(
            "SELECT removed FROM books WHERE id = ?1",
            [book_id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(removed) = removed {
        return Ok(removed == 0);
    }
    let document: Option<String> = connection
        .query_row(
            "SELECT document FROM sync_document WHERE singleton = 1",
            [],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    Ok(materialization_store::live_journal_book(
        document.as_deref(),
        book_id,
    ))
}

fn record_in(
    connection: &Connection,
    kind: ProviderKind,
    scope: &str,
    book_id: &str,
    state: CoverState,
    now: &str,
) -> rusqlite::Result<()> {
    connection
        .execute(
            "INSERT INTO cover_objects (provider, scope, book_id, state, checked_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(provider, scope, book_id)
             DO UPDATE SET state = excluded.state, checked_at = excluded.checked_at",
            params![kind.as_str(), scope, book_id, state.as_str(), now],
        )
        .map(|_| ())
}

fn table_exists(connection: &Connection) -> rusqlite::Result<bool> {
    Ok(connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cover_objects'",
            [],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// Delete the rows of one scope, on the connection (usually a transaction) that
/// ends the configuration they belong to (a disconnect).
///
/// A database where the table does not exist yet has no rows to delete: the
/// provider store opens before the catalog migration has run.
pub(crate) fn clear_scope(
    connection: &Connection,
    kind: ProviderKind,
    scope: &str,
) -> rusqlite::Result<()> {
    if !table_exists(connection)? {
        return Ok(());
    }
    connection
        .execute(
            "DELETE FROM cover_objects WHERE provider = ?1 AND scope = ?2",
            params![kind.as_str(), scope],
        )
        .map(|_| ())
}

/// Delete the rows of every scope except one, inside the transaction that approves
/// that scope as the configuration: a switch of provider or destination leaves no
/// row of the old one, and an approval of the same scope leaves its rows.
pub(crate) fn retain_scope(
    connection: &Connection,
    kind: ProviderKind,
    scope: &str,
) -> rusqlite::Result<()> {
    if !table_exists(connection)? {
        return Ok(());
    }
    connection
        .execute(
            "DELETE FROM cover_objects WHERE NOT (provider = ?1 AND scope = ?2)",
            params![kind.as_str(), scope],
        )
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ProviderKind::{Dropbox, Webdav};

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const GONE: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const SCOPE: &str = "https://dav.example.test/books";
    const JPEG: [u8; 5] = [0xFF, 0xD8, 0xFF, 0xE0, 7];
    const NOW: &str = "2026-12-22T10:00:00.000Z";

    fn store() -> CoverObjectStore {
        let mut connection = Connection::open_in_memory().unwrap();
        crate::content_store::migrate(&mut connection).unwrap();
        crate::catalog_schema::migrate(&mut connection).unwrap();
        for (id, removed) in [(ID, 0), (GONE, 1)] {
            connection
                .execute(
                    "INSERT INTO books (id, title, author, filename, removed)
                     VALUES (?1,'T','A','f.epub',?2)",
                    params![id, removed],
                )
                .unwrap();
        }
        CoverObjectStore::initialize(connection).unwrap()
    }

    fn rows(store: &CoverObjectStore) -> Vec<(String, String)> {
        let mut statement = store
            .0
            .prepare("SELECT provider, scope FROM cover_objects ORDER BY provider, scope")
            .unwrap();
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    fn set_journal(store: &CoverObjectStore, book_id: &str, live: bool) {
        let value = if live {
            serde_json::json!({"title": "Cloud", "author": "A", "filename": "cloud.epub"})
        } else {
            serde_json::Value::Null
        };
        let document = serde_json::json!({
            "version": 1,
            "journal": {"version": 1, "operations": [{
                "id": "00000000-0000-4000-8000-000000000001",
                "kind": "book",
                "bookId": book_id,
                "parents": [],
                "value": value,
            }]},
            "observed": {},
        });
        store
            .0
            .execute(
                "UPDATE sync_document SET document = ?1 WHERE singleton = 1",
                [document.to_string()],
            )
            .unwrap();
    }

    #[test]
    fn an_answer_is_kept_per_provider_scope_and_book_and_replaced_by_the_next() {
        let store = store();
        assert_eq!(store.state(Webdav, SCOPE, ID).unwrap(), None);
        store
            .record(Webdav, SCOPE, ID, CoverState::Missing, NOW)
            .unwrap();
        assert_eq!(
            store.state(Webdav, SCOPE, ID).unwrap(),
            Some(CoverState::Missing)
        );
        assert_eq!(store.state(Dropbox, SCOPE, ID).unwrap(), None);
        assert_eq!(store.state(Webdav, "/other", ID).unwrap(), None);
        store
            .record(Webdav, SCOPE, ID, CoverState::Present, NOW)
            .unwrap();
        assert_eq!(
            store.state(Webdav, SCOPE, ID).unwrap(),
            Some(CoverState::Present)
        );
        assert_eq!(rows(&store).len(), 1);
    }

    #[test]
    fn a_missing_answer_is_not_due_for_a_day_and_only_for_that_scope() {
        let store = store();
        store
            .record(
                Webdav,
                SCOPE,
                ID,
                CoverState::Missing,
                "2026-12-21T10:00:01.000Z",
            )
            .unwrap();
        let gate = |kind, scope, now| store.download_gate(kind, scope, ID, now).unwrap();
        // NOW is one second under a day after the answer: not due.
        assert_eq!(gate(Webdav, SCOPE, NOW), DownloadGate::NotDue);
        // One second later the answer is exactly a day old: asked again.
        assert_eq!(
            gate(Webdav, SCOPE, "2026-12-22T10:00:01.000Z"),
            DownloadGate::Proceed
        );
        assert_eq!(
            gate(Webdav, SCOPE, "2026-12-22T10:00:02.000Z"),
            DownloadGate::Proceed
        );
        assert_eq!(gate(Webdav, "/other", NOW), DownloadGate::Proceed);
        assert_eq!(gate(Dropbox, SCOPE, NOW), DownloadGate::Proceed);
        // A present answer never defers a download: the object is there to read.
        store
            .record(Webdav, SCOPE, ID, CoverState::Present, NOW)
            .unwrap();
        assert_eq!(gate(Webdav, SCOPE, NOW), DownloadGate::Proceed);
    }

    #[test]
    fn the_gate_names_a_held_thumbnail_before_an_unlisted_book_before_a_recent_miss() {
        let store = store();
        assert_eq!(
            store.download_gate(Webdav, SCOPE, GONE, NOW).unwrap(),
            DownloadGate::NotProjected
        );
        let unknown = "c".repeat(64);
        assert_eq!(
            store.download_gate(Webdav, SCOPE, &unknown, NOW).unwrap(),
            DownloadGate::NotProjected
        );
        store
            .record(Webdav, SCOPE, ID, CoverState::Missing, NOW)
            .unwrap();
        store
            .0
            .execute(
                "INSERT INTO cover_thumbnails (book_id, mime, bytes) VALUES (?1,'image/jpeg',?2)",
                params![ID, &JPEG[..]],
            )
            .unwrap();
        assert_eq!(
            store.download_gate(Webdav, SCOPE, ID, NOW).unwrap(),
            DownloadGate::Held
        );
        // A thumbnail held for a book the catalog dropped is still "held" first.
        store
            .0
            .execute(
                "INSERT INTO cover_thumbnails (book_id, mime, bytes) VALUES (?1,'image/jpeg',?2)",
                params![GONE, &JPEG[..]],
            )
            .unwrap();
        assert_eq!(
            store.download_gate(Webdav, SCOPE, GONE, NOW).unwrap(),
            DownloadGate::Held
        );
    }

    #[test]
    fn a_downloaded_thumbnail_is_inserted_once_and_never_replaces_one_the_device_made() {
        let mut store = store();
        let stored = store
            .store_downloaded(Webdav, SCOPE, ID, "image/jpeg", &JPEG, NOW)
            .unwrap();
        assert_eq!(stored, Stored::Inserted);
        assert_eq!(
            store.thumbnail(ID).unwrap(),
            Some(("image/jpeg".to_owned(), JPEG.to_vec()))
        );
        assert_eq!(
            store.state(Webdav, SCOPE, ID).unwrap(),
            Some(CoverState::Present)
        );
        let other = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1];
        let again = store
            .store_downloaded(Webdav, SCOPE, ID, "image/png", &other, NOW)
            .unwrap();
        assert_eq!(again, Stored::Held);
        assert_eq!(
            store.thumbnail(ID).unwrap(),
            Some(("image/jpeg".to_owned(), JPEG.to_vec())),
            "the first thumbnail is kept"
        );
    }

    #[test]
    fn a_downloaded_thumbnail_for_an_unlisted_book_keeps_nothing() {
        let mut store = store();
        for id in [GONE, &"c".repeat(64)] {
            let stored = store
                .store_downloaded(Webdav, SCOPE, id, "image/jpeg", &JPEG, NOW)
                .unwrap();
            assert_eq!(stored, Stored::NotProjected);
            assert_eq!(store.thumbnail(id).unwrap(), None);
            assert_eq!(store.state(Webdav, SCOPE, id).unwrap(), None);
        }
    }

    #[test]
    fn a_live_journal_book_without_a_catalog_row_can_store_a_cover() {
        let cloud = "c".repeat(64);
        let mut store = store();
        assert_eq!(
            store.download_gate(Webdav, SCOPE, &cloud, NOW).unwrap(),
            DownloadGate::NotProjected
        );
        set_journal(&store, &cloud, true);
        assert_eq!(
            store.download_gate(Webdav, SCOPE, &cloud, NOW).unwrap(),
            DownloadGate::Proceed
        );
        assert_eq!(
            store
                .store_downloaded(Webdav, SCOPE, &cloud, "image/jpeg", &JPEG, NOW)
                .unwrap(),
            Stored::Inserted
        );
        assert_eq!(
            store.thumbnail(&cloud).unwrap(),
            Some(("image/jpeg".to_owned(), JPEG.to_vec()))
        );
        assert_eq!(
            store.state(Webdav, SCOPE, &cloud).unwrap(),
            Some(CoverState::Present)
        );
    }

    #[test]
    fn a_tombstone_malformed_journal_or_removed_row_never_authorizes_a_cover() {
        let cloud = "c".repeat(64);
        let tombstone = store();
        set_journal(&tombstone, &cloud, false);
        assert_eq!(
            tombstone.download_gate(Webdav, SCOPE, &cloud, NOW).unwrap(),
            DownloadGate::NotProjected
        );
        let mut malformed = store();
        malformed
            .0
            .execute(
                "UPDATE sync_document SET document = 'not json' WHERE singleton = 1",
                [],
            )
            .unwrap();
        assert_eq!(
            malformed.download_gate(Webdav, SCOPE, &cloud, NOW).unwrap(),
            DownloadGate::NotProjected
        );
        assert_eq!(
            malformed
                .store_downloaded(Webdav, SCOPE, &cloud, "image/jpeg", &JPEG, NOW)
                .unwrap(),
            Stored::NotProjected
        );
        let removed = store();
        removed
            .0
            .execute(
                "INSERT INTO books (id, title, author, filename, removed)
                 VALUES (?1,'T','A','f.epub',1)",
                [&cloud],
            )
            .unwrap();
        set_journal(&removed, &cloud, true);
        assert_eq!(
            removed.download_gate(Webdav, SCOPE, &cloud, NOW).unwrap(),
            DownloadGate::NotProjected
        );
    }

    #[test]
    fn a_stored_download_is_one_transaction_and_stages_nothing_for_sync() {
        let mut store = store();
        let outbox = |store: &CoverObjectStore| -> i64 {
            store
                .0
                .query_row("SELECT count(*) FROM sync_outbox", [], |r| r.get(0))
                .unwrap()
        };
        let before = outbox(&store);
        store
            .store_downloaded(Webdav, SCOPE, ID, "image/jpeg", &JPEG, NOW)
            .unwrap();
        assert_eq!(outbox(&store), before);
        // The mime check of the table refuses a format it does not know; nothing of
        // the transaction stays, so no `present` row is left without its thumbnail.
        let fresh = "d".repeat(64);
        store
            .0
            .execute(
                "INSERT INTO books (id, title, author, filename) VALUES (?1,'T','A','f')",
                [&fresh],
            )
            .unwrap();
        assert!(store
            .store_downloaded(Webdav, SCOPE, &fresh, "image/gif", &JPEG, NOW)
            .is_err());
        assert_eq!(store.state(Webdav, SCOPE, &fresh).unwrap(), None);
    }

    #[test]
    fn clearing_a_scope_deletes_only_its_rows_and_tolerates_a_missing_table() {
        let store = store();
        for (kind, scope) in [(Webdav, SCOPE), (Webdav, "/b"), (Dropbox, SCOPE)] {
            store
                .record(kind, scope, ID, CoverState::Present, NOW)
                .unwrap();
        }
        clear_scope(&store.0, Webdav, SCOPE).unwrap();
        assert_eq!(
            rows(&store),
            [
                ("dropbox".to_owned(), SCOPE.to_owned()),
                ("webdav".to_owned(), "/b".to_owned())
            ]
        );
        let bare = Connection::open_in_memory().unwrap();
        clear_scope(&bare, Webdav, SCOPE).unwrap();
        retain_scope(&bare, Webdav, SCOPE).unwrap();
    }

    #[test]
    fn retaining_a_scope_deletes_every_other_scope() {
        let store = store();
        for (kind, scope) in [(Webdav, SCOPE), (Webdav, "/b"), (Dropbox, SCOPE)] {
            store
                .record(kind, scope, ID, CoverState::Present, NOW)
                .unwrap();
        }
        retain_scope(&store.0, Webdav, SCOPE).unwrap();
        assert_eq!(rows(&store), [("webdav".to_owned(), SCOPE.to_owned())]);
    }

    #[test]
    fn a_stored_download_waits_for_a_writer_instead_of_failing_at_the_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.db");
        {
            let mut connection = Connection::open(&path).unwrap();
            crate::content_store::migrate(&mut connection).unwrap();
            crate::catalog_schema::migrate(&mut connection).unwrap();
            connection
                .execute(
                    "INSERT INTO books (id, title, author, filename) VALUES (?1,'T','A','f')",
                    [ID],
                )
                .unwrap();
        }
        let mut store = CoverObjectStore::open(&path).unwrap();
        let writer = Connection::open(&path).unwrap();
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            writer.execute_batch("COMMIT").unwrap();
        });
        let stored = store
            .store_downloaded(Webdav, SCOPE, ID, "image/jpeg", &JPEG, NOW)
            .unwrap();
        release.join().unwrap();
        assert_eq!(stored, Stored::Inserted);
    }

    #[test]
    fn opening_twice_keeps_the_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.db");
        {
            let mut connection = Connection::open(&path).unwrap();
            crate::content_store::migrate(&mut connection).unwrap();
            crate::catalog_schema::migrate(&mut connection).unwrap();
        }
        let first = CoverObjectStore::open(&path).unwrap();
        first
            .record(Webdav, SCOPE, ID, CoverState::Present, NOW)
            .unwrap();
        drop(first);
        let second = CoverObjectStore::open(&path).unwrap();
        assert_eq!(
            second.state(Webdav, SCOPE, ID).unwrap(),
            Some(CoverState::Present)
        );
        assert!(second.now().unwrap().ends_with('Z'));
    }
}
