/* SPDX-License-Identifier: MPL-2.0 */
//! Catalog schema versions 3 to 6: richer book metadata, device-local tables and
//! the metadata-backfill marker and parser generation.
//!
//! Adds nullable metadata columns to `books` (subtitle, sort keys, authors,
//! publication date, series, publisher, language, ISBNs, subjects, pages) and
//! the device-local tables `remote_files`, `discovery_state`, `settings` and
//! `note_destinations`. None of them is synchronized: the outbox triggers keep
//! staging only the four fields they staged before, so this migration neither
//! creates echo nor changes what a sync cycle captures.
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

use rusqlite::{Connection, Transaction, TransactionBehavior};

const SCHEMA_VERSION_3: i64 = 3;
const SCHEMA_VERSION_4: i64 = 4;
const SCHEMA_VERSION_5: i64 = 5;
const SCHEMA_VERSION_6: i64 = 6;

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

/// Bring the shared database to catalog schema version 6.
///
/// Requires the content schema v2 tables, so call it after
/// [`crate::content_store::migrate`]. A database already at version 6 is not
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
    migrate_v6(connection)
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
    for (name, definition) in DISCOVERY_COLUMNS {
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
    transaction.execute(
        "INSERT INTO sync_migrations(version) VALUES (?1)",
        [SCHEMA_VERSION_6],
    )?;
    transaction.commit()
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
    fn adds_nullable_columns_and_device_local_tables_and_records_versions_3_to_6() {
        let conn = migrated();
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6]);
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
        for table in [
            "remote_files",
            "discovery_state",
            "settings",
            "note_destinations",
        ] {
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
        let conn = migrated();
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
        let conn = migrated();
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
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6]);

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
        assert_eq!(versions(&failing), vec![1, 2, 3, 4, 5, 6]);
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
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6]);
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
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6]);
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
        assert_eq!(versions(&conn), vec![1, 2, 3, 4, 5, 6]);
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

        migrate(&mut conn).unwrap();
        migrate(&mut conn).unwrap();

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
}
