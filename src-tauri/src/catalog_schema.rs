/* SPDX-License-Identifier: MPL-2.0 */
//! Catalog schema versions 3 to 10: richer book metadata, device-local tables and
//! the metadata-backfill marker and parser generation.
//!
//! Adds nullable metadata columns to `books` (subtitle, sort keys, authors,
//! publication date, series, publisher, language, ISBNs, subjects, pages) and
//! the device-local tables `remote_files`, `discovery_state`, `settings` and
//! `note_destinations`. None of them is synchronized: the outbox triggers keep
//! staging only the four fields they staged before, so this migration neither
//! creates echo nor changes what a sync cycle captures. Version 10 drops the tables
//! of remote discovery again (see below); `settings` and `note_destinations` stay.
//!
//! Each migration runs after [`crate::content_store::migrate`] in its own
//! `IMMEDIATE` transaction and is recorded in `sync_migrations`. New columns stay
//! NULL until [`crate::catalog_backfill`] fills them from the stored EPUB, so
//! existing rows, bytes, outbox sequences and triggers are untouched here.
//!
//! Version 4 adds one more nullable column, `books.metadata_checked`, the
//! backfill's own marker. It cannot be derived from the metadata columns: a
//! book whose EPUB declares nothing, or cannot be parsed, leaves them all NULL
//! and would be retried forever. NULL means "not yet looked at"; `parsed` and
//! `failed` record the outcome. Like the other new columns it is invisible to
//! the outbox triggers, which watch only `title`, `author` and `filename`.
//!
//! Version 5 adds the nullable integer `books.metadata_parser_version`: the
//! generation of the metadata parser that wrote the marker. A `failed` row from an
//! older generation is retried once by the backfill, so a parser fix reaches books
//! that were refused before it; NULL (every row written before this version) reads
//! as generation 1.
//!
//! Version 6 serves remote discovery: `remote_files` is rebuilt with the revision in
//! its primary key and the status `no-remote-copy`, and `discovery_state` gains the
//! nullable `relist_marker`, `scope`, `last_full_verification_at` and `walk_json` (see
//! `catalog_schema_v6.sql`).
//! Existing rows are copied.
//!
//! Version 7 serves remote reads: the device-local `remote_thumbnails` table (the
//! cover thumbnail of a discovered file, keyed like its `remote_files` row, deleted
//! with that row by triggers) and the nullable `discovery_state.range_supported`
//! (whether the WebDAV folder answered the probe's ranged read with a matching
//! `206`; NULL means unknown). Neither is synchronized or staged to the outbox.
//!
//! Version 8 adds the nullable `remote_files.downloaded_sha256`: the hash native
//! computed over a downloaded revision, the only one a link may name (see
//! `catalog_schema_v8.sql`). Device-local, like the rest of the table.
//!
//! Version 9 adds the nullable `discovery_state.listing_complete` (whether the last
//! run of the bound scope is known to have listed everything; NULL or 0 means it is
//! not) and the device-local `remote_object_confirmations` table (see
//! `catalog_schema_v9.sql`).
//!
//! Version 10 withdraws remote discovery (the sync folder is minima's own storage,
//! which minima never lists): it drops the `remote_thumbnails` triggers and the
//! tables `remote_thumbnails`, `remote_object_confirmations`, `discovery_state` and
//! `remote_files`, and creates the device-local `cover_objects` table of cover
//! objects (see `catalog_schema_v10.sql`). Versions 6 to 9 are still applied first
//! on a database that has not reached them, so the shape each of them left is what
//! version 10 drops.

use rusqlite::{Connection, Transaction, TransactionBehavior};

const SCHEMA_VERSION_3: i64 = 3;
const SCHEMA_VERSION_4: i64 = 4;
const SCHEMA_VERSION_5: i64 = 5;
const SCHEMA_VERSION_6: i64 = 6;
const SCHEMA_VERSION_7: i64 = 7;
const SCHEMA_VERSION_8: i64 = 8;
const SCHEMA_VERSION_9: i64 = 9;
const SCHEMA_VERSION_10: i64 = 10;

/// Catalog columns appended to `books`. All are nullable: a book imported
/// before this version, or whose EPUB declares nothing, simply has no value.
const BOOK_COLUMNS: [(&str, &str); 12] = [
    ("subtitle", "TEXT"),
    ("title_sort", "TEXT"),
    ("authors_json", "TEXT"),
    ("published", "TEXT"),
    ("series", "TEXT"),
    ("series_index", "REAL"),
    ("publisher", "TEXT"),
    ("language", "TEXT"),
    ("isbn10", "TEXT"),
    ("isbn13", "TEXT"),
    ("subjects_json", "TEXT"),
    ("pages", "INTEGER"),
];

/// Columns version 6 adds to `discovery_state`, all nullable: the marker and the
/// persisted walk of a listing in progress, the scope (destination and grant) the
/// saved progress belongs to, and the time of the last walk that listed every
/// collection itself. Added one by one, each only if absent.
const DISCOVERY_COLUMNS: [(&str, &str); 4] = [
    ("relist_marker", "TEXT NULL"),
    ("scope", "TEXT NULL"),
    ("last_full_verification_at", "TEXT NULL"),
    (
        "walk_json",
        "TEXT NULL CHECK(walk_json IS NULL OR json_valid(walk_json))",
    ),
];

/// Columns version 7 adds to `discovery_state`: whether ranged reads of the
/// approved folder were proven by the connection probe (1), refuted (0) or never
/// probed (NULL).
const DISCOVERY_COLUMNS_V7: [(&str, &str); 1] = [(
    "range_supported",
    "INTEGER NULL CHECK(range_supported IS NULL OR range_supported IN (0,1))",
)];

/// The column version 9 adds to `discovery_state`: 1 only while the listing of the
/// bound scope is known to be complete.
const DISCOVERY_COLUMNS_V9: [(&str, &str); 1] = [(
    "listing_complete",
    "INTEGER NULL CHECK(listing_complete IN (0,1))",
)];

/// Bring the shared database to catalog schema version 10.
///
/// Requires the content schema v2 tables, so call it after
/// [`crate::content_store::migrate`]. A database already at version 10 is not
/// modified. Each version commits on its own: an error rolls that version back
/// and a later run retries it, leaving the earlier one in place.
///
/// # Errors
///
/// Returns the SQLite error when a statement is rejected, for example when
/// `books` does not exist because the content migration did not run.
pub(crate) fn migrate(connection: &mut Connection) -> rusqlite::Result<()> {
    migrate_v3(connection)?;
    migrate_v4(connection)?;
    migrate_v5(connection)?;
    migrate_v6(connection)?;
    migrate_v7(connection)?;
    migrate_v8(connection)?;
    migrate_v9(connection)?;
    migrate_v10(connection)
}

fn migrate_v3(connection: &mut Connection) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_recorded(&transaction, SCHEMA_VERSION_3)? {
        transaction.commit()?;
        return Ok(());
    }
    for (name, sql_type) in BOOK_COLUMNS {
        // Guard each column so a retry after a partial manual change still converges.
        if !books_has_column(&transaction, name)? {
            transaction
                .execute_batch(&format!("ALTER TABLE books ADD COLUMN {name} {sql_type}"))?;
        }
    }
    transaction.execute_batch(include_str!("catalog_schema_v3.sql"))?;
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION_3],
    )?;
    transaction.commit()
}

fn migrate_v4(connection: &mut Connection) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_recorded(&transaction, SCHEMA_VERSION_4)? {
        transaction.commit()?;
        return Ok(());
    }
    if !books_has_column(&transaction, "metadata_checked")? {
        transaction.execute_batch(
            "ALTER TABLE books ADD COLUMN metadata_checked TEXT NULL
             CHECK(metadata_checked IS NULL OR metadata_checked IN ('parsed','failed'))",
        )?;
    }
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION_4],
    )?;
    transaction.commit()
}

fn migrate_v5(connection: &mut Connection) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_recorded(&transaction, SCHEMA_VERSION_5)? {
        transaction.commit()?;
        return Ok(());
    }
    if !books_has_column(&transaction, "metadata_parser_version")? {
        transaction
            .execute_batch("ALTER TABLE books ADD COLUMN metadata_parser_version INTEGER NULL")?;
    }
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION_5],
    )?;
    transaction.commit()
}

fn migrate_v6(connection: &mut Connection) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_recorded(&transaction, SCHEMA_VERSION_6)? {
        transaction.commit()?;
        return Ok(());
    }
    transaction.execute_batch(include_str!("catalog_schema_v6.sql"))?;
    add_missing_discovery_columns(&transaction, &DISCOVERY_COLUMNS)?;
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION_6],
    )?;
    transaction.commit()
}

fn migrate_v7(connection: &mut Connection) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_recorded(&transaction, SCHEMA_VERSION_7)? {
        transaction.commit()?;
        return Ok(());
    }
    transaction.execute_batch(include_str!("catalog_schema_v7.sql"))?;
    add_missing_discovery_columns(&transaction, &DISCOVERY_COLUMNS_V7)?;
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION_7],
    )?;
    transaction.commit()
}

/// Version 8: `remote_files.downloaded_sha256`, the hash native computed over the
/// bytes it downloaded for that revision; NULL means never downloaded. Device-local
/// like the rest of the table (dropped again by version 10). Added only if absent,
/// so a retry converges.
fn migrate_v8(connection: &mut Connection) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_recorded(&transaction, SCHEMA_VERSION_8)? {
        transaction.commit()?;
        return Ok(());
    }
    let present: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('remote_files')
                       WHERE name = 'downloaded_sha256')",
        [],
        |row| row.get(0),
    )?;
    if !present {
        transaction.execute_batch(include_str!("catalog_schema_v8.sql"))?;
    }
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION_8],
    )?;
    transaction.commit()
}

fn migrate_v9(connection: &mut Connection) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_recorded(&transaction, SCHEMA_VERSION_9)? {
        transaction.commit()?;
        return Ok(());
    }
    transaction.execute_batch(include_str!("catalog_schema_v9.sql"))?;
    add_missing_discovery_columns(&transaction, &DISCOVERY_COLUMNS_V9)?;
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION_9],
    )?;
    transaction.commit()
}

/// Version 10: drop the remote-discovery tables, create `cover_objects`. Every
/// statement is idempotent, so a retry converges; the whole version is one
/// transaction, so a failure leaves version 9 as it was.
fn migrate_v10(connection: &mut Connection) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_recorded(&transaction, SCHEMA_VERSION_10)? {
        transaction.commit()?;
        return Ok(());
    }
    transaction.execute_batch(include_str!("catalog_schema_v10.sql"))?;
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION_10],
    )?;
    transaction.commit()
}

/// Add each column of `columns` to `discovery_state` unless it is already there
/// (SQLite has no `ADD COLUMN IF NOT EXISTS`), so a retry converges.
fn add_missing_discovery_columns(
    transaction: &Transaction<'_>,
    columns: &[(&str, &str)],
) -> rusqlite::Result<()> {
    for (name, definition) in columns {
        let present: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('discovery_state') WHERE name = ?1)",
            [name],
            |row| row.get(0),
        )?;
        if !present {
            transaction.execute_batch(&format!(
                "ALTER TABLE discovery_state ADD COLUMN {name} {definition}"
            ))?;
        }
    }
    Ok(())
}

fn is_recorded(transaction: &Transaction<'_>, version: i64) -> rusqlite::Result<bool> {
    transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM sync_migrations WHERE version = ?1)",
        [version],
        |row| row.get(0),
    )
}

fn books_has_column(transaction: &Transaction<'_>, name: &str) -> rusqlite::Result<bool> {
    transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('books') WHERE name = ?1)",
        [name],
        |row| row.get(0),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content_store;

    fn migrated() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        migrate(&mut conn).unwrap();
        conn
    }

    /// Every version before the one that withdrew remote discovery: the shape a
    /// database has when it reaches version 10.
    fn migrate_through_v9(conn: &mut Connection) -> rusqlite::Result<()> {
        migrate_v3(conn)?;
        migrate_v4(conn)?;
        migrate_v5(conn)?;
        migrate_v6(conn)?;
        migrate_v7(conn)?;
        migrate_v8(conn)?;
        migrate_v9(conn)
    }

    fn migrated_through_v9() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        migrate_through_v9(&mut conn).unwrap();
        conn
    }

    fn names(conn: &Connection, sql: &str) -> Vec<String> {
        let mut statement = conn.prepare(sql).unwrap();
        let rows = statement.query_map([], |row| row.get(0)).unwrap();
        rows.collect::<rusqlite::Result<_>>().unwrap()
    }

    fn versions(conn: &Connection) -> Vec<i64> {
        let mut statement = conn
            .prepare("SELECT version FROM sync_migrations ORDER BY version")
            .unwrap();
        let rows = statement.query_map([], |row| row.get(0)).unwrap();
        rows.collect::<rusqlite::Result<_>>().unwrap()
    }

    fn outbox(conn: &Connection) -> Vec<(i64, String, String)> {
        let mut statement = conn
            .prepare("SELECT sequence, kind, payload FROM sync_outbox ORDER BY sequence")
            .unwrap();
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap();
        rows.collect::<rusqlite::Result<_>>().unwrap()
    }

    #[test]
    fn adds_nullable_columns_and_the_device_local_tables_that_stay_and_records_versions_3_to_10() {
        let conn = migrated();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        let columns = names(&conn, "SELECT name FROM pragma_table_info('books')");
        assert_eq!(
            columns,
            [
                "id",
                "title",
                "author",
                "filename",
                "removed",
                "subtitle",
                "title_sort",
                "authors_json",
                "published",
                "series",
                "series_index",
                "publisher",
                "language",
                "isbn10",
                "isbn13",
                "subjects_json",
                "pages",
                "metadata_checked",
                "metadata_parser_version"
            ]
        );
        for table in ["settings", "note_destinations", "cover_objects"] {
            let found = names(
                &conn,
                &format!("SELECT name FROM sqlite_master WHERE type='table' AND name='{table}'"),
            );
            assert_eq!(found, [table], "missing table {table}");
        }
    }

    #[test]
    fn preserves_rows_and_leaves_the_outbox_untouched() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        let id = "a".repeat(64);
        conn.execute(
            "INSERT INTO books(id,title,author,filename) VALUES (?1,'T','A','t.epub')",
            [&id],
        )
        .unwrap();
        let before = outbox(&conn);
        assert_eq!(before.len(), 1);

        migrate(&mut conn).unwrap();

        assert_eq!(outbox(&conn), before);
        let row: (String, Option<String>, Option<i64>) = conn
            .query_row(
                "SELECT title, series, pages FROM books WHERE id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(row, ("T".to_owned(), None, None));
    }

    #[test]
    fn new_tables_stage_nothing_and_book_triggers_keep_their_four_fields() {
        let conn = migrated_through_v9();
        conn.execute_batch(
            "INSERT INTO settings(key,value) VALUES ('quote.folder','\"Quotes\"');
             INSERT INTO note_destinations(book_id,kind,path) VALUES ('b','note','Books/T.md');
             INSERT INTO discovery_state(provider) VALUES ('dropbox');
             INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('dropbox','A/b.epub','r1',10,'pending','2026-12-18T00:00:00Z');",
        )
        .unwrap();
        assert!(outbox(&conn).is_empty());

        let id = "b".repeat(64);
        conn.execute(
            "INSERT INTO books(id,title,author,filename,series,pages) VALUES (?1,'T','A','t.epub','S',9)",
            [&id],
        )
        .unwrap();
        let staged = outbox(&conn);
        assert_eq!(staged.len(), 1);
        let payload: serde_json::Value = serde_json::from_str(&staged[0].2).unwrap();
        let mut keys: Vec<_> = payload.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["author", "filename", "id", "title"]);
    }

    #[test]
    fn constraints_reject_bad_values() {
        let conn = migrated_through_v9();
        let bad = [
            "INSERT INTO settings(key,value) VALUES ('k','not json')",
            "INSERT INTO settings(key,value) VALUES ('','1')",
            "INSERT INTO note_destinations(book_id,kind,path) VALUES ('b','other','p')",
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at) VALUES ('d','p','r',1,'weird','t')",
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at) VALUES ('d','p','r',-1,'pending','t')",
            "INSERT INTO remote_files(provider,path,revision,size,status,fingerprint,seen_at) VALUES ('d','p','r',1,'ready','short','t')",
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at) VALUES ('d','q','r',1,'gone','t')",
        ];
        for statement in bad {
            assert!(
                conn.execute(statement, []).is_err(),
                "accepted: {statement}"
            );
        }
    }

    #[test]
    fn rerun_changes_nothing_and_a_failure_rolls_back_then_retries() {
        let mut conn = migrated();
        conn.execute("INSERT INTO settings(key,value) VALUES ('k','1')", [])
            .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

        let mut failing = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut failing).unwrap();
        failing
            .execute_batch(
                "CREATE TRIGGER inject_v3_failure BEFORE INSERT ON sync_migrations
                 WHEN NEW.version = 3
                 BEGIN SELECT RAISE(ABORT, 'injected migration failure'); END;",
            )
            .unwrap();
        assert!(migrate(&mut failing).is_err());
        assert_eq!(versions(&failing), vec![1, 2]);
        let columns = names(&failing, "SELECT name FROM pragma_table_info('books')");
        assert!(
            !columns.contains(&"series".to_owned()),
            "column survived rollback"
        );

        failing
            .execute_batch("DROP TRIGGER inject_v3_failure")
            .unwrap();
        migrate(&mut failing).unwrap();
        assert_eq!(versions(&failing), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    }

    #[test]
    fn a_failing_version_4_rolls_back_alone_then_retries() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER inject_v4_failure BEFORE INSERT ON sync_migrations
             WHEN NEW.version = 4
             BEGIN SELECT RAISE(ABORT, 'injected migration failure'); END;",
        )
        .unwrap();
        assert!(migrate(&mut conn).is_err());
        assert_eq!(versions(&conn), vec![1, 2, 3]);
        let columns = names(&conn, "SELECT name FROM pragma_table_info('books')");
        assert!(columns.contains(&"pages".to_owned()), "version 3 was lost");
        assert!(
            !columns.contains(&"metadata_checked".to_owned()),
            "column survived rollback"
        );

        conn.execute_batch("DROP TRIGGER inject_v4_failure")
            .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    }

    #[test]
    fn version_4_keeps_rows_and_stages_nothing_and_bounds_the_marker() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        migrate_v3(&mut conn).unwrap();
        let id = "c".repeat(64);
        conn.execute(
            "INSERT INTO books(id,title,author,filename) VALUES (?1,'T','A','t.epub')",
            [&id],
        )
        .unwrap();
        let before = outbox(&conn);

        migrate(&mut conn).unwrap();

        assert_eq!(outbox(&conn), before);
        let marker: Option<String> = conn
            .query_row(
                "SELECT metadata_checked FROM books WHERE id=?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(marker, None);
        for ok in ["parsed", "failed"] {
            conn.execute(
                "UPDATE books SET metadata_checked=?2 WHERE id=?1",
                [&id, ok],
            )
            .unwrap();
        }
        assert!(conn
            .execute(
                "UPDATE books SET metadata_checked='other' WHERE id=?1",
                [&id]
            )
            .is_err());
        assert_eq!(outbox(&conn), before);
    }

    #[test]
    fn a_failing_version_5_rolls_back_alone_then_retries() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER inject_v5_failure BEFORE INSERT ON sync_migrations
             WHEN NEW.version = 5
             BEGIN SELECT RAISE(ABORT, 'injected migration failure'); END;",
        )
        .unwrap();
        assert!(migrate(&mut conn).is_err());
        assert_eq!(versions(&conn), vec![1, 2, 3, 4]);
        let columns = names(&conn, "SELECT name FROM pragma_table_info('books')");
        assert!(
            columns.contains(&"metadata_checked".to_owned()),
            "version 4 was lost"
        );
        assert!(
            !columns.contains(&"metadata_parser_version".to_owned()),
            "column survived rollback"
        );

        conn.execute_batch("DROP TRIGGER inject_v5_failure")
            .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    }

    #[test]
    fn version_5_keeps_existing_rows_with_a_null_generation_and_stages_nothing() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        migrate_v3(&mut conn).unwrap();
        migrate_v4(&mut conn).unwrap();
        let id = "d".repeat(64);
        conn.execute(
            "INSERT INTO books(id,title,author,filename) VALUES (?1,'T','A','t.epub')",
            [&id],
        )
        .unwrap();
        conn.execute(
            "UPDATE books SET metadata_checked='failed' WHERE id=?1",
            [&id],
        )
        .unwrap();
        let before = outbox(&conn);

        migrate(&mut conn).unwrap();
        migrate(&mut conn).unwrap();

        assert_eq!(outbox(&conn), before);
        let row: (Option<String>, Option<i64>) = conn
            .query_row(
                "SELECT metadata_checked, metadata_parser_version FROM books WHERE id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(row, (Some("failed".to_owned()), None));
        conn.execute(
            "UPDATE books SET metadata_parser_version=2 WHERE id=?1",
            [&id],
        )
        .unwrap();
        assert_eq!(outbox(&conn), before);
    }

    #[test]
    fn a_failing_version_6_rolls_back_alone_then_retries() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER inject_v6_failure BEFORE INSERT ON sync_migrations
             WHEN NEW.version = 6
             BEGIN SELECT RAISE(ABORT, 'injected migration failure'); END;",
        )
        .unwrap();
        assert!(migrate(&mut conn).is_err());
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5]);
        let state = names(
            &conn,
            "SELECT name FROM pragma_table_info('discovery_state')",
        );
        for added in [
            "relist_marker",
            "scope",
            "last_full_verification_at",
            "walk_json",
        ] {
            assert!(
                !state.contains(&added.to_owned()),
                "{added} survived rollback"
            );
        }
        let tables = names(
            &conn,
            "SELECT name FROM sqlite_master WHERE name LIKE 'remote_files%' ORDER BY name",
        );
        assert_eq!(tables, ["remote_files"], "the rebuild left a stray table");
        let primary_key = names(
            &conn,
            "SELECT name FROM pragma_table_info('remote_files') WHERE pk > 0 ORDER BY pk",
        );
        assert_eq!(
            primary_key,
            ["provider", "path"],
            "the old table was not restored"
        );

        conn.execute_batch("DROP TRIGGER inject_v6_failure")
            .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    }

    #[test]
    fn version_6_keeps_every_column_of_every_row_and_adds_the_key_status_and_columns() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        migrate_v3(&mut conn).unwrap();
        migrate_v4(&mut conn).unwrap();
        migrate_v5(&mut conn).unwrap();
        let fingerprint = "f".repeat(64);
        conn.execute(
            "INSERT INTO remote_files
                 (provider,path,revision,size,provider_file_id,metadata_json,status,fingerprint,seen_at)
             VALUES ('dropbox','A/linked.epub','r0',99,'id:7','{\"title\":\"T\"}','ready',?1,'t0')",
            [&fingerprint],
        )
        .unwrap();
        conn.execute_batch(
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('dropbox','A/b.epub','r1',10,'pending','t1');
             INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('webdav','w.epub','',0,'unsupported','t3');
             INSERT INTO discovery_state(provider,dropbox_cursor,collection_etags_json,last_listing_at)
             VALUES ('dropbox','cur','{\"A\":\"\\\"e\\\"\"}','2026-12-01T00:00:00.000Z');",
        )
        .unwrap();
        let before = outbox(&conn);
        let snapshot = |conn: &Connection| -> Vec<(
            String,
            String,
            String,
            i64,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
            String,
        )> {
            let mut statement = conn
                .prepare(
                    "SELECT provider,path,revision,size,provider_file_id,metadata_json,status,fingerprint,seen_at
                     FROM remote_files ORDER BY provider,path,revision",
                )
                .unwrap();
            let rows = statement
                .query_map([], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                    ))
                })
                .unwrap();
            rows.collect::<rusqlite::Result<_>>().unwrap()
        };
        let old = snapshot(&conn);
        assert_eq!(old.len(), 3);

        migrate_through_v9(&mut conn).unwrap();
        migrate_through_v9(&mut conn).unwrap();

        assert_eq!(snapshot(&conn), old, "every column of every row survives");
        let all = snapshot(&conn);
        let linked = all.iter().find(|row| row.1 == "A/linked.epub").unwrap();
        assert_eq!(linked.4.as_deref(), Some("id:7"));
        assert_eq!(linked.5.as_deref(), Some("{\"title\":\"T\"}"));
        assert_eq!(linked.6, "ready");
        assert_eq!(linked.7.as_deref(), Some(fingerprint.as_str()));
        let primary_key = names(
            &conn,
            "SELECT name FROM pragma_table_info('remote_files') WHERE pk > 0 ORDER BY pk",
        );
        assert_eq!(primary_key, ["provider", "path", "revision"]);
        conn.execute(
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('dropbox','A/b.epub','r2',11,'no-remote-copy','t2')",
            [],
        )
        .unwrap();
        let state: (
            String,
            String,
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT dropbox_cursor, collection_etags_json, last_listing_at,
                        relist_marker, scope, walk_json, last_full_verification_at
                 FROM discovery_state WHERE provider='dropbox'",
                [],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(state.0, "cur");
        assert_eq!(state.2, "2026-12-01T00:00:00.000Z");
        assert_eq!(
            (state.3, state.4, state.5, state.6),
            (None, None, None, None)
        );
        assert!(conn
            .execute(
                "UPDATE discovery_state SET walk_json = 'not json' WHERE provider='dropbox'",
                []
            )
            .is_err());
        assert_eq!(outbox(&conn), before);
    }

    #[test]
    fn a_failing_version_7_rolls_back_alone_then_retries() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER inject_v7_failure BEFORE INSERT ON sync_migrations
             WHEN NEW.version = 7
             BEGIN SELECT RAISE(ABORT, 'injected migration failure'); END;",
        )
        .unwrap();
        assert!(migrate(&mut conn).is_err());
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6]);
        let state = names(
            &conn,
            "SELECT name FROM pragma_table_info('discovery_state')",
        );
        assert!(
            !state.contains(&"range_supported".to_owned()),
            "column survived rollback"
        );
        let leftovers = names(
            &conn,
            "SELECT name FROM sqlite_master WHERE name LIKE 'remote_thumbnails%'",
        );
        assert!(leftovers.is_empty(), "{leftovers:?} survived rollback");

        conn.execute_batch("DROP TRIGGER inject_v7_failure")
            .unwrap();
        migrate(&mut conn).unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    }

    #[test]
    fn version_8_adds_the_nullable_download_hash_and_converges_on_retry() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        for step in [migrate_v3, migrate_v4, migrate_v5, migrate_v6, migrate_v7] {
            step(&mut conn).unwrap();
        }
        conn.execute_batch(
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('webdav','a.epub','\"e1\"',10,'pending','t1');",
        )
        .unwrap();
        migrate_v8(&mut conn).unwrap();
        let held: Option<String> = conn
            .query_row("SELECT downloaded_sha256 FROM remote_files", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(held, None, "existing rows have never been downloaded");
        assert!(conn
            .execute("UPDATE remote_files SET downloaded_sha256 = 'short'", [])
            .is_err());
        conn.execute(
            "UPDATE remote_files SET downloaded_sha256 = ?1",
            ["a".repeat(64)],
        )
        .unwrap();
        // A column left by an interrupted earlier attempt does not fail a retry.
        conn.execute("DELETE FROM sync_migrations WHERE version = 8", [])
            .unwrap();
        migrate_v8(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8]);
    }

    #[test]
    fn version_7_keeps_existing_rows_and_leaves_range_support_unknown() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        migrate_v3(&mut conn).unwrap();
        migrate_v4(&mut conn).unwrap();
        migrate_v5(&mut conn).unwrap();
        migrate_v6(&mut conn).unwrap();
        conn.execute_batch(
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('webdav','a.epub','\"e1\"',10,'pending','t1');
             INSERT INTO discovery_state(provider,dropbox_cursor) VALUES ('webdav','cur');",
        )
        .unwrap();
        let before = outbox(&conn);

        migrate_through_v9(&mut conn).unwrap();
        migrate_through_v9(&mut conn).unwrap();

        let row: (String, String, Option<i64>) = conn
            .query_row(
                "SELECT f.path, s.dropbox_cursor, s.range_supported
                 FROM remote_files f JOIN discovery_state s ON s.provider = f.provider",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(row, ("a.epub".to_owned(), "cur".to_owned(), None));
        for value in [0, 1] {
            conn.execute(
                "UPDATE discovery_state SET range_supported = ?1 WHERE provider = 'webdav'",
                [value],
            )
            .unwrap();
        }
        assert!(conn
            .execute(
                "UPDATE discovery_state SET range_supported = 2 WHERE provider = 'webdav'",
                []
            )
            .is_err());
        assert_eq!(outbox(&conn), before, "nothing was staged");
    }

    #[test]
    fn a_thumbnail_follows_its_remote_row_and_is_never_staged() {
        let conn = migrated_through_v9();
        conn.execute_batch(
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('dropbox','A/b.epub','r1',10,'ready','t1'),
                    ('dropbox','A/b.epub','r0',10,'ready','t0'),
                    ('dropbox','A/c.epub','r1',10,'ready','t1');
             INSERT INTO remote_thumbnails(provider,path,revision,mime,bytes)
             VALUES ('dropbox','A/b.epub','r1','image/jpeg',x'FFD8FF'),
                    ('dropbox','A/b.epub','r0','image/jpeg',x'FFD8FF'),
                    ('dropbox','A/c.epub','r1','image/png',x'89504E470D0A1A0A');",
        )
        .unwrap();
        let count = |conn: &Connection| -> i64 {
            conn.query_row("SELECT COUNT(*) FROM remote_thumbnails", [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(count(&conn), 3);
        // A row the provider no longer lists, whether deleted or kept as
        // no-remote-copy, takes only its own thumbnail with it.
        conn.execute(
            "DELETE FROM remote_files WHERE path='A/b.epub' AND revision='r0'",
            [],
        )
        .unwrap();
        assert_eq!(count(&conn), 2);
        conn.execute(
            "UPDATE remote_files SET status='no-remote-copy' WHERE path='A/b.epub'",
            [],
        )
        .unwrap();
        assert_eq!(count(&conn), 1);
        // An unrelated status change keeps it.
        conn.execute(
            "UPDATE remote_files SET status='failed' WHERE path='A/c.epub'",
            [],
        )
        .unwrap();
        assert_eq!(count(&conn), 1);
        for bad in [
            "INSERT INTO remote_thumbnails VALUES ('d','p','',  'image/jpeg', x'FF')",
            "INSERT INTO remote_thumbnails VALUES ('d','p','r', 'text/html', x'FF')",
            "INSERT INTO remote_thumbnails VALUES ('d','p','r', 'image/png', x'')",
        ] {
            assert!(conn.execute(bad, []).is_err(), "accepted: {bad}");
        }
        assert!(outbox(&conn).is_empty());
    }

    #[test]
    fn version_9_keeps_a_populated_v8_database_and_reopening_changes_nothing() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        for step in [
            migrate_v3, migrate_v4, migrate_v5, migrate_v6, migrate_v7, migrate_v8,
        ] {
            step(&mut conn).unwrap();
        }
        conn.execute_batch(
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('webdav','a.epub','\"e1\"',10,'pending','t1');
             INSERT INTO discovery_state(provider,scope,dropbox_cursor)
             VALUES ('webdav','s','cur');",
        )
        .unwrap();
        let before = outbox(&conn);

        migrate_through_v9(&mut conn).unwrap();
        migrate_through_v9(&mut conn).unwrap();

        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9]);
        let row: (String, String, Option<i64>) = conn
            .query_row(
                "SELECT f.path, s.dropbox_cursor, s.listing_complete
                 FROM remote_files f JOIN discovery_state s ON s.provider = f.provider",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(row, ("a.epub".to_owned(), "cur".to_owned(), None));
        let confirmations: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM remote_object_confirmations",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(confirmations, 0);
        assert!(conn
            .execute("UPDATE discovery_state SET listing_complete = 2", [])
            .is_err());
        conn.execute(
            "INSERT INTO remote_object_confirmations VALUES ('webdav', ?1, ?2, 't')",
            ["a".repeat(64), "b".repeat(64)],
        )
        .unwrap();
        assert_eq!(outbox(&conn), before, "no trigger watches the new table");
    }

    #[test]
    fn a_failing_version_9_leaves_version_8_then_retries() {
        let mut conn = Connection::open_in_memory().unwrap();
        content_store::migrate(&mut conn).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER inject_v9_failure BEFORE INSERT ON sync_migrations
             WHEN NEW.version = 9
             BEGIN SELECT RAISE(ABORT, 'injected migration failure'); END;",
        )
        .unwrap();
        assert!(migrate(&mut conn).is_err());
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8]);
        let left = names(
            &conn,
            "SELECT name FROM sqlite_master WHERE name = 'remote_object_confirmations'
             UNION ALL
             SELECT name FROM pragma_table_info('discovery_state') WHERE name = 'listing_complete'",
        );
        assert!(left.is_empty(), "{left:?} survived rollback");

        conn.execute_batch("DROP TRIGGER inject_v9_failure")
            .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    }

    /// A version 9 database as a development build left it: every kind of row the
    /// migration must keep, and a row in each table it drops.
    fn populated_v9() -> Connection {
        let conn = migrated_through_v9();
        let (first, second) = ("a".repeat(64), "b".repeat(64));
        conn.execute_batch(include_str!("cover_thumbnail_schema.sql"))
            .unwrap();
        for id in [&first, &second] {
            conn.execute(
                "INSERT INTO books(id,title,author,filename,series,pages)
                 VALUES (?1,'T','A','t.epub','S',9)",
                [id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO publication_content(book_id,generation,status,origin,byte_length,data)
                 VALUES (?1,1,'present','import',3,x'504B03')",
                [id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO cover_thumbnails(book_id,mime,bytes) VALUES (?1,'image/png',x'89504E47')",
                [id],
            )
            .unwrap();
        }
        let state = serde_json::json!({
            "position": { "cfi": "epubcfi(/6/4!/4/2)", "progress": 0.25 },
            "highlights": [{ "id": "h1", "cfi": "epubcfi(/6/4!/4/2,/1:0,/1:5)", "text": "kept" }]
        });
        conn.execute(
            "INSERT INTO reading_states(book_id,payload) VALUES (?1,?2)",
            [&first, &state.to_string()],
        )
        .unwrap();
        conn.execute_batch(
            "INSERT INTO settings(key,value) VALUES ('quote.folder','\"Quotes\"');
             INSERT INTO note_destinations(book_id,kind,path) VALUES ('b','note','Books/T.md');
             INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('dropbox','A/b.epub','r1',10,'ready','t1');
             INSERT INTO discovery_state(provider,scope,dropbox_cursor) VALUES ('dropbox','s','cur');
             INSERT INTO remote_thumbnails(provider,path,revision,mime,bytes)
             VALUES ('dropbox','A/b.epub','r1','image/jpeg',x'FFD8FF');",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO remote_object_confirmations VALUES ('dropbox', ?1, ?2, 't')",
            [&"c".repeat(64), &first],
        )
        .unwrap();
        // Leave a non-empty outbox, as an unsynchronized library does.
        assert!(!outbox(&conn).is_empty());
        conn
    }

    const DROPPED_TABLES: [&str; 4] = [
        "remote_thumbnails",
        "remote_object_confirmations",
        "discovery_state",
        "remote_files",
    ];

    /// Every row of every table that version 10 keeps, as SQLite values, in rowid
    /// order. Equality is byte equality of each value.
    fn kept_rows(conn: &Connection) -> Vec<(String, Vec<Vec<rusqlite::types::Value>>)> {
        let tables = names(
            conn,
            "SELECT name FROM sqlite_master WHERE type = 'table'
             AND name NOT LIKE 'sqlite_%' ORDER BY name",
        );
        tables
            .into_iter()
            // The version record is asserted on its own; it is what the migration writes.
            .filter(|table| {
                !DROPPED_TABLES.contains(&table.as_str())
                    && table != "cover_objects"
                    && table != "sync_migrations"
            })
            .map(|table| {
                let mut statement = conn
                    .prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))
                    .unwrap();
                let width = statement.column_count();
                let rows = statement
                    .query_map([], |row| (0..width).map(|index| row.get(index)).collect())
                    .unwrap()
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .unwrap();
                (table, rows)
            })
            .collect()
    }

    fn kept_triggers(conn: &Connection) -> Vec<String> {
        names(
            conn,
            "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
        )
    }

    #[test]
    fn version_10_drops_the_discovery_tables_keeps_every_other_row_and_stages_nothing() {
        let mut conn = populated_v9();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9]);
        let (rows_before, outbox_before) = (kept_rows(&conn), outbox(&conn));
        let triggers_before = kept_triggers(&conn);
        assert!(triggers_before.contains(&"remote_thumbnails_row_deleted".to_owned()));
        assert!(triggers_before.contains(&"remote_thumbnails_row_retired".to_owned()));

        migrate(&mut conn).unwrap();

        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert_eq!(
            kept_rows(&conn),
            rows_before,
            "every other row is byte-identical"
        );
        assert_eq!(outbox(&conn), outbox_before, "the outbox is unchanged");
        let gone = names(
            &conn,
            "SELECT name FROM sqlite_master WHERE name LIKE 'remote\\_%' ESCAPE '\\'
                OR name = 'discovery_state'",
        );
        assert!(gone.is_empty(), "{gone:?} survived version 10");
        let triggers_after = kept_triggers(&conn);
        let expected: Vec<String> = triggers_before
            .into_iter()
            .filter(|name| !name.starts_with("remote_thumbnails_row_"))
            .collect();
        assert_eq!(triggers_after, expected, "only the two triggers are gone");

        // A second run changes nothing.
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert_eq!(kept_rows(&conn), rows_before);
        assert_eq!(outbox(&conn), outbox_before);
    }

    #[test]
    fn cover_objects_hold_one_state_per_book_and_scope_and_stage_nothing() {
        let conn = migrated();
        let columns = names(&conn, "SELECT name FROM pragma_table_info('cover_objects')");
        assert_eq!(
            columns,
            ["provider", "scope", "book_id", "state", "checked_at"]
        );
        let primary_key = names(
            &conn,
            "SELECT name FROM pragma_table_info('cover_objects') WHERE pk > 0 ORDER BY pk",
        );
        assert_eq!(primary_key, ["provider", "scope", "book_id"]);
        let book = "a".repeat(64);
        for state in ["present", "missing"] {
            conn.execute(
                "INSERT OR REPLACE INTO cover_objects VALUES ('webdav', 'scope-1', ?1, ?2, 't')",
                [&book, state],
            )
            .unwrap();
        }
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM cover_objects", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1, "one row per provider, scope and book");
        for bad in [
            "INSERT INTO cover_objects VALUES ('webdav','scope-1','short','present','t')",
            "INSERT INTO cover_objects VALUES ('webdav','','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','present','t')",
            "INSERT INTO cover_objects VALUES ('webdav','scope-2','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','gone','t')",
        ] {
            assert!(conn.execute(bad, []).is_err(), "accepted: {bad}");
        }
        assert!(outbox(&conn).is_empty(), "no trigger watches the table");
    }

    #[test]
    fn a_failing_version_10_leaves_version_9_intact_then_retries() {
        let mut conn = populated_v9();
        let rows_before = kept_rows(&conn);
        let outbox_before = outbox(&conn);
        let dropped_before: Vec<_> = DROPPED_TABLES
            .iter()
            .map(|table| {
                let count: i64 = conn
                    .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                    .unwrap();
                (table.to_string(), count)
            })
            .collect();
        conn.execute_batch(
            "CREATE TRIGGER inject_v10_failure BEFORE INSERT ON sync_migrations
             WHEN NEW.version = 10
             BEGIN SELECT RAISE(ABORT, 'injected migration failure'); END;",
        )
        .unwrap();

        assert!(migrate(&mut conn).is_err());

        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9]);
        assert_eq!(kept_rows(&conn), rows_before);
        assert_eq!(outbox(&conn), outbox_before);
        for (table, count) in &dropped_before {
            let now: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap_or_else(|error| panic!("{table} was lost with the rollback: {error}"));
            assert_eq!(now, *count, "{table} rows");
        }
        assert!(kept_triggers(&conn).contains(&"remote_thumbnails_row_retired".to_owned()));
        let created = names(
            &conn,
            "SELECT name FROM sqlite_master WHERE name = 'cover_objects'",
        );
        assert!(created.is_empty(), "cover_objects survived the rollback");

        conn.execute_batch("DROP TRIGGER inject_v10_failure")
            .unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert_eq!(kept_rows(&conn), rows_before);
        assert_eq!(outbox(&conn), outbox_before);
    }
}
