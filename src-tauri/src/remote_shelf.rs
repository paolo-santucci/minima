// SPDX-License-Identifier: MPL-2.0
//! The shelf read model over what discovery recorded: a bounded page of listed
//! files, one stored thumbnail, the presence of a book's recorded sources in the
//! current listing and the confirmations of minima copies.
//!
//! [`crate::remote_files_store`] owns how the listing changes; this module owns how
//! it is shown. Every function takes the caller's connection and `scope`, the hash of
//! the folder and grant configured now: rows of a listing made under another one are
//! never returned. Each read is one statement, so it is one snapshot, and none of
//! them names a table that holds book bytes.

use crate::cover_thumbnails::CoverThumbnail;
use crate::ipc_support::storage;
use crate::materialization_store::is_fingerprint;
use crate::remote_discovery::is_safe_remote_path;
use crate::remote_files_store::fold_case;
use crate::sync_http::{SyncError, SyncErrorCode};
use crate::sync_provider::ProviderKind;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};

const MAX_PAGE_ROWS: u32 = 500;
/// The largest serialized reply of one shelf page.
const MAX_REPLY_BYTES: usize = 4 * 1024 * 1024;
/// Room for everything of a page that is not a row; the longest part is the cursor,
/// a path of 1024 bytes that JSON may escape sixfold.
const ENVELOPE_BYTES: usize = 16 * 1024;
const MAX_BOOKS: usize = 500;
const MAX_SOURCES: usize = 16;

/// The stored provider name, the same strings as the IPC representation.
fn stored(kind: ProviderKind) -> &'static str {
    match kind {
        ProviderKind::Dropbox => "dropbox",
        ProviderKind::Webdav => "webdav",
    }
}

/// The identity of a listed file, as a cursor, a recorded source and a matched row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct FileKey {
    pub(crate) path: String,
    pub(crate) revision: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ShelfScope {
    Current,
    NotCurrent,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct ShelfRow {
    pub(crate) path: String,
    pub(crate) revision: String,
    pub(crate) size: i64,
    pub(crate) status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) fingerprint: Option<String>,
    /// The hash native computed when this revision was downloaded, linked or not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) downloaded: Option<String>,
    /// Only for `ready` rows, as `record_remote_metadata` stored it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) metadata: Option<Value>,
    pub(crate) thumbnail: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShelfPage {
    pub(crate) scope: ShelfScope,
    pub(crate) rows: Vec<ShelfRow>,
    /// Files still to catalogue; counted on the first page only.
    pub(crate) unread: u32,
    pub(crate) listing_complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) next: Option<FileKey>,
}

/// One book and the sources its journal value records.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookSources {
    pub(crate) book_id: String,
    pub(crate) sources: Vec<FileKey>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Presence {
    Listed,
    Absent,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceMatch {
    pub(crate) book_id: String,
    pub(crate) presence: Presence,
    pub(crate) rows: Vec<FileKey>,
    pub(crate) object_confirmed: bool,
}

/// A page of the live rows of the current listing, ordered by path and revision.
///
/// # Errors
///
/// `invalid-request` for a limit outside 1 to 500, `invalid-remote-path` for a cursor
/// path that fails the path rules and `storage-error`.
pub(crate) fn list_page(
    connection: &Connection,
    kind: ProviderKind,
    scope: Option<&str>,
    after: Option<&FileKey>,
    limit: Option<u32>,
) -> Result<ShelfPage, SyncError> {
    let limit = limit.unwrap_or(MAX_PAGE_ROWS);
    if !(1..=MAX_PAGE_ROWS).contains(&limit) {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    if after.is_some_and(|key| !is_safe_remote_path(&key.path)) {
        return Err(SyncError::new(SyncErrorCode::InvalidRemotePath));
    }
    let mut page = ShelfPage {
        scope: ShelfScope::NotCurrent,
        rows: Vec::new(),
        unread: 0,
        listing_complete: false,
        next: None,
    };
    let Some(scope) = scope else {
        return Ok(page);
    };
    // No result row means the listing is of another scope; one row without a path
    // means the current listing has nothing (more) to show. One row beyond the
    // limit is asked for, to know whether a next page exists.
    let mut statement = connection
        .prepare(
            "SELECT s.listing_complete IS 1,
                    CASE WHEN ?3 IS NULL THEN
                        (SELECT COUNT(*) FROM remote_files
                         WHERE provider = ?1 AND fingerprint IS NULL
                           AND status IN ('pending', 'failed') AND revision <> '')
                    ELSE 0 END,
                    f.path, f.revision, f.size, f.status, f.fingerprint,
                    CASE WHEN f.status = 'ready' THEN f.metadata_json END,
                    EXISTS(SELECT 1 FROM remote_thumbnails t
                           WHERE t.provider = f.provider AND t.path = f.path
                             AND t.revision = f.revision),
                    f.downloaded_sha256
             FROM discovery_state s
             LEFT JOIN remote_files f
               ON f.provider = s.provider
              AND (f.status IN ('ready', 'unsupported')
                   OR (f.status IN ('pending', 'failed') AND f.fingerprint IS NOT NULL))
              AND (?3 IS NULL OR (f.path, f.revision) > (?3, ?4))
             WHERE s.provider = ?1 AND s.scope = ?2
             ORDER BY f.path, f.revision LIMIT ?5",
        )
        .map_err(storage)?;
    let mut found = statement
        .query(params![
            stored(kind),
            scope,
            after.map(|key| &key.path),
            after.map(|key| &key.revision),
            limit + 1
        ])
        .map_err(storage)?;
    let mut bytes = ENVELOPE_BYTES;
    while let Some(record) = found.next().map_err(storage)? {
        page.scope = ShelfScope::Current;
        page.listing_complete = record.get(0).map_err(storage)?;
        page.unread = record.get(1).map_err(storage)?;
        let Some(path) = record.get::<_, Option<String>>(2).map_err(storage)? else {
            break;
        };
        let metadata: Option<String> = record.get(7).map_err(storage)?;
        let row = ShelfRow {
            path,
            revision: record.get(3).map_err(storage)?,
            size: record.get(4).map_err(storage)?,
            status: record.get(5).map_err(storage)?,
            fingerprint: record.get(6).map_err(storage)?,
            metadata: metadata
                .map(|json| serde_json::from_str(&json))
                .transpose()
                .map_err(storage)?,
            thumbnail: record.get(8).map_err(storage)?,
            downloaded: record.get(9).map_err(storage)?,
        };
        // The row and the comma that precedes it.
        bytes += serde_json::to_vec(&row).map_err(storage)?.len() + 1;
        // A first row is always sent, so that a walk cannot stall on it.
        let full =
            page.rows.len() == limit as usize || (bytes > MAX_REPLY_BYTES && !page.rows.is_empty());
        if full {
            page.next = page.rows.last().map(|last| FileKey {
                path: last.path.clone(),
                revision: last.revision.clone(),
            });
            break;
        }
        page.rows.push(row);
    }
    Ok(page)
}

/// The stored thumbnail of one live row of the current listing, if any.
///
/// # Errors
///
/// `invalid-remote-path`, `invalid-request` for an empty revision and `storage-error`.
pub(crate) fn read_thumbnail(
    connection: &Connection,
    kind: ProviderKind,
    scope: Option<&str>,
    path: &str,
    revision: &str,
) -> Result<Option<CoverThumbnail>, SyncError> {
    if !is_safe_remote_path(path) {
        return Err(SyncError::new(SyncErrorCode::InvalidRemotePath));
    }
    if revision.is_empty() {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    let Some(scope) = scope else {
        return Ok(None);
    };
    connection
        .query_row(
            "SELECT t.mime, t.bytes
             FROM discovery_state s
             JOIN remote_files f ON f.provider = s.provider
             JOIN remote_thumbnails t
               ON t.provider = f.provider AND t.path = f.path AND t.revision = f.revision
             WHERE s.provider = ?1 AND s.scope = ?2 AND f.path = ?3 AND f.revision = ?4
               AND f.status <> 'no-remote-copy'",
            params![stored(kind), scope, path, revision],
            |row| {
                Ok(CoverThumbnail {
                    mime: row.get(0)?,
                    encoded: STANDARD.encode(row.get::<_, Vec<u8>>(1)?),
                })
            },
        )
        .optional()
        .map_err(storage)
}

/// Whether each book's file is in the current listing, in the order asked.
///
/// # Errors
///
/// `invalid-request` for a count, a fingerprint, a number of sources or a repeated
/// book outside the contract, `invalid-remote-path` and `storage-error`.
pub(crate) fn match_sources(
    connection: &Connection,
    kind: ProviderKind,
    scope: Option<&str>,
    books: &[BookSources],
) -> Result<Vec<SourceMatch>, SyncError> {
    if !(1..=MAX_BOOKS).contains(&books.len()) {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    let mut asked = HashSet::with_capacity(books.len());
    for book in books {
        if !is_fingerprint(&book.book_id)
            || book.sources.len() > MAX_SOURCES
            || !asked.insert(book.book_id.as_str())
        {
            return Err(SyncError::new(SyncErrorCode::InvalidRequest));
        }
        if book
            .sources
            .iter()
            .any(|source| !is_safe_remote_path(&source.path))
        {
            return Err(SyncError::new(SyncErrorCode::InvalidRemotePath));
        }
    }
    // Dropbox paths ignore case; the fold is Rust's (see `fold_case`).
    let fold = |path: &str| match kind {
        ProviderKind::Dropbox => fold_case(path),
        ProviderKind::Webdav => path.to_owned(),
    };
    let mut complete = false;
    let mut files: Vec<FileKey> = Vec::new();
    let mut by_source: HashMap<(String, String), Vec<usize>> = HashMap::new();
    let mut by_fingerprint: HashMap<String, Vec<usize>> = HashMap::new();
    let mut confirmed: HashSet<String> = HashSet::new();
    if let Some(scope) = scope {
        // One statement: the listing's completeness, its live rows and the
        // confirmations, told apart by the first column.
        let mut statement = connection
            .prepare(
                "SELECT 'state' AS kind, NULL AS a, NULL AS b,
                        CASE WHEN listing_complete = 1 THEN 'complete' END AS c
                 FROM discovery_state WHERE provider = ?1 AND scope = ?2
                 UNION ALL
                 SELECT 'file', path, revision, fingerprint FROM remote_files
                 WHERE provider = ?1 AND status <> 'no-remote-copy' AND revision <> ''
                   AND EXISTS(SELECT 1 FROM discovery_state WHERE provider = ?1 AND scope = ?2)
                 UNION ALL
                 SELECT 'confirmed', book_id, NULL, NULL FROM remote_object_confirmations
                 WHERE provider = ?1 AND scope = ?2
                 ORDER BY 1, 2, 3",
            )
            .map_err(storage)?;
        let mut found = statement
            .query(params![stored(kind), scope])
            .map_err(storage)?;
        while let Some(record) = found.next().map_err(storage)? {
            let tag: String = record.get(0).map_err(storage)?;
            match tag.as_str() {
                "state" => {
                    complete = record
                        .get::<_, Option<String>>(3)
                        .map_err(storage)?
                        .is_some();
                }
                "file" => {
                    let file = FileKey {
                        path: record.get(1).map_err(storage)?,
                        revision: record.get(2).map_err(storage)?,
                    };
                    let source = (fold(&file.path), file.revision.clone());
                    by_source.entry(source).or_default().push(files.len());
                    if let Some(print) = record.get::<_, Option<String>>(3).map_err(storage)? {
                        by_fingerprint.entry(print).or_default().push(files.len());
                    }
                    files.push(file);
                }
                _ => {
                    confirmed.insert(record.get(1).map_err(storage)?);
                }
            }
        }
    }
    let matches = books.iter().map(|book| {
        // A set of row positions: each row once, in the order of the listing.
        let mut rows = BTreeSet::new();
        for source in &book.sources {
            let source = (fold(&source.path), source.revision.clone());
            rows.extend(by_source.get(&source).into_iter().flatten());
        }
        rows.extend(by_fingerprint.get(&book.book_id).into_iter().flatten());
        let presence = if !rows.is_empty() {
            Presence::Listed
        } else if complete {
            Presence::Absent
        } else {
            Presence::Unknown
        };
        SourceMatch {
            book_id: book.book_id.clone(),
            presence,
            rows: rows.iter().map(|&at: &usize| files[at].clone()).collect(),
            object_confirmed: confirmed.contains(&book.book_id),
        }
    });
    Ok(matches.collect())
}

/// Record that the minima copy of `book_id` exists under `scope`. Device-local:
/// nothing watches the table, so nothing is staged.
///
/// # Errors
///
/// `invalid-request` for a malformed book id and `storage-error`.
pub(crate) fn confirm_object(
    transaction: &Transaction<'_>,
    kind: ProviderKind,
    scope: &str,
    book_id: &str,
) -> Result<(), SyncError> {
    if !is_fingerprint(book_id) {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    transaction
        .execute(
            "INSERT INTO remote_object_confirmations (provider, scope, book_id, confirmed_at)
             VALUES (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ON CONFLICT(provider, scope, book_id) DO UPDATE SET
                 confirmed_at = excluded.confirmed_at",
            params![stored(kind), scope, book_id],
        )
        .map_err(storage)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library_store::LibraryStore;
    use crate::remote_files_store::{
        bind_scope, mark_listing_complete, upsert_listed, ListedFile, RemoteFilesStore,
    };
    use crate::remote_metadata::{record, Recording};
    use serde_json::json;
    use std::path::Path;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    const D: ProviderKind = ProviderKind::Dropbox;
    const W: ProviderKind = ProviderKind::Webdav;
    const SCOPE: &str = "ssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssss";
    const OTHER: &str = "oooooooooooooooooooooooooooooooooooooooooooooooooooooooooooooooo";

    fn open(path: &Path) -> RemoteFilesStore {
        LibraryStore::open(path).expect("migrated database");
        RemoteFilesStore::open(path).expect("store")
    }

    fn database() -> (tempfile::TempDir, RemoteFilesStore) {
        let dir = tempfile::tempdir().expect("tempdir");
        let store = open(&dir.path().join("minima.sqlite3"));
        (dir, store)
    }

    fn list(store: &mut RemoteFilesStore, kind: ProviderKind, files: &[(&str, Option<&str>)]) {
        let transaction = store.begin().unwrap();
        bind_scope(&transaction, kind, SCOPE).unwrap();
        for (path, revision) in files {
            let file = ListedFile {
                path: (*path).to_owned(),
                revision: revision.map(str::to_owned),
                size: 10,
                file_id: None,
            };
            upsert_listed(&transaction, kind, &file, "m").unwrap();
        }
        transaction.commit().unwrap();
    }

    fn sql(store: &RemoteFilesStore, statement: &str) {
        store.connection().execute_batch(statement).unwrap();
    }

    fn complete(store: &mut RemoteFilesStore, kind: ProviderKind) {
        let transaction = store.begin().unwrap();
        mark_listing_complete(&transaction, kind).unwrap();
        transaction.commit().unwrap();
    }

    fn metadata() -> Value {
        json!({
            "title": "T", "author": "A", "subtitle": null, "titleSort": "T",
            "authors": [{ "name": "A", "sort": "A" }], "published": null, "series": null,
            "seriesIndex": null, "publisher": null, "language": "en", "isbn10": null,
            "isbn13": null, "subjects": [], "pages": null
        })
    }

    fn page(store: &RemoteFilesStore, kind: ProviderKind) -> ShelfPage {
        list_page(store.connection(), kind, Some(SCOPE), None, None).unwrap()
    }

    fn key_of(path: &str, revision: &str) -> FileKey {
        FileKey {
            path: path.to_owned(),
            revision: revision.to_owned(),
        }
    }

    fn book(id: char, sources: &[(&str, &str)]) -> BookSources {
        BookSources {
            book_id: id.to_string().repeat(64),
            sources: sources.iter().map(|(p, r)| key_of(p, r)).collect(),
        }
    }

    fn matched(
        store: &RemoteFilesStore,
        kind: ProviderKind,
        books: &[BookSources],
    ) -> Vec<SourceMatch> {
        match_sources(store.connection(), kind, Some(SCOPE), books).unwrap()
    }

    fn presences(matches: &[SourceMatch]) -> Vec<Presence> {
        matches.iter().map(|found| found.presence).collect()
    }

    #[test]
    fn recorded_metadata_thumbnail_and_presence_are_read_back_after_a_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut store = open(&path);
        list(&mut store, D, &[("A/b.epub", Some("r1"))]);
        let shared = Arc::new(Mutex::new(store));
        let value = metadata();
        let image = CoverThumbnail {
            mime: "image/jpeg".to_owned(),
            encoded: STANDARD.encode([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0xFF, 0xD9]),
        };
        tauri::async_runtime::block_on(record(
            &shared,
            &Recording {
                kind: D,
                scope: SCOPE,
                path: "A/b.epub",
                revision: "r1",
                status: "ready",
                metadata: Some(&value),
                thumbnail: Some(&image),
            },
        ))
        .unwrap();
        drop(shared);

        let store = open(&path);
        let read = page(&store, D);
        assert_eq!(read.scope, ShelfScope::Current);
        assert_eq!(
            serde_json::to_value(&read).unwrap(),
            json!({
                "scope": "current", "unread": 0, "listingComplete": false,
                "rows": [{
                    "path": "A/b.epub", "revision": "r1", "size": 10, "status": "ready",
                    "metadata": value, "thumbnail": true
                }]
            })
        );
        let thumbnail = |scope, revision| {
            read_thumbnail(store.connection(), D, scope, "A/b.epub", revision).unwrap()
        };
        assert_eq!(thumbnail(Some(SCOPE), "r1"), Some(image));
        assert_eq!(thumbnail(Some(SCOPE), "r2"), None);
        assert_eq!(thumbnail(Some(OTHER), "r1"), None);
        assert_eq!(thumbnail(None, "r1"), None);
        assert_eq!(
            matched(&store, D, &[book('a', &[("a/B.EPUB", "r1")])]),
            vec![SourceMatch {
                book_id: "a".repeat(64),
                presence: Presence::Listed,
                rows: vec![key_of("A/b.epub", "r1")],
                object_confirmed: false,
            }]
        );
    }

    #[test]
    fn a_thumbnail_read_refuses_a_bad_identity() {
        let (_dir, store) = database();
        let refused = |path, revision| {
            read_thumbnail(store.connection(), D, Some(SCOPE), path, revision)
                .unwrap_err()
                .code
        };
        assert_eq!(refused("../a.epub", "r1"), SyncErrorCode::InvalidRemotePath);
        assert_eq!(refused("a.epub", ""), SyncErrorCode::InvalidRequest);
    }

    /// Follow the cursors to the end, returning the pages.
    fn walk(store: &RemoteFilesStore, limit: Option<u32>) -> Vec<ShelfPage> {
        let mut pages: Vec<ShelfPage> = Vec::new();
        let mut after = None;
        loop {
            let read =
                list_page(store.connection(), D, Some(SCOPE), after.as_ref(), limit).unwrap();
            after = read.next.clone();
            pages.push(read);
            if after.is_none() {
                return pages;
            }
        }
    }

    fn paths(pages: &[ShelfPage]) -> Vec<String> {
        pages
            .iter()
            .flat_map(|page| page.rows.iter().map(|row| row.path.clone()))
            .collect()
    }

    fn numbered(count: usize) -> Vec<String> {
        (0..count).map(|n| format!("{n:05}.epub")).collect()
    }

    #[test]
    fn many_rows_page_without_a_gap_or_a_repeat() {
        let (_dir, mut store) = database();
        let names = numbered(1201);
        let files: Vec<_> = names.iter().map(|n| (n.as_str(), Some("r"))).collect();
        list(&mut store, D, &files);
        sql(&store, "UPDATE remote_files SET status = 'ready'");
        let pages = walk(&store, None);
        let sizes: Vec<_> = pages.iter().map(|page| page.rows.len()).collect();
        assert_eq!(sizes, [500, 500, 201]);
        assert_eq!(paths(&pages), names);
        // A full last page has nothing after it.
        assert_eq!(walk(&store, Some(400)).len(), 4);
        sql(&store, "DELETE FROM remote_files WHERE path = '01200.epub'");
        assert_eq!(walk(&store, Some(400)).len(), 3);
    }

    #[test]
    fn a_page_stops_before_the_reply_bound_and_continues() {
        let (_dir, mut store) = database();
        let names = numbered(400);
        let files: Vec<_> = names.iter().map(|n| (n.as_str(), Some("r"))).collect();
        list(&mut store, D, &files);
        let large = json!({ "title": "x".repeat(20_000) }).to_string();
        store
            .connection()
            .execute(
                "UPDATE remote_files SET status = 'ready', metadata_json = ?1",
                [large],
            )
            .unwrap();
        let pages = walk(&store, None);
        assert!(pages.len() > 1);
        for page in &pages {
            let bytes = serde_json::to_vec(page).unwrap().len();
            assert!(bytes <= MAX_REPLY_BYTES, "{bytes}");
        }
        assert!(serde_json::to_vec(&pages[0]).unwrap().len() > MAX_REPLY_BYTES - 64 * 1024);
        assert_eq!(paths(&pages), names);
    }

    #[test]
    fn a_limit_or_a_cursor_outside_the_contract_is_refused() {
        let (_dir, store) = database();
        let refused = |after: Option<&FileKey>, limit| {
            list_page(store.connection(), D, None, after, limit)
                .unwrap_err()
                .code
        };
        for limit in [0, 501] {
            assert_eq!(refused(None, Some(limit)), SyncErrorCode::InvalidRequest);
        }
        assert_eq!(
            refused(Some(&key_of("../a", "r")), None),
            SyncErrorCode::InvalidRemotePath
        );
    }

    #[test]
    fn another_provider_folder_or_grant_reads_nothing() {
        let (_dir, mut store) = database();
        list(&mut store, D, &[("a.epub", Some("r")), ("b.epub", None)]);
        complete(&mut store, D);
        for (kind, scope) in [(W, Some(SCOPE)), (D, Some(OTHER)), (D, None)] {
            let read = list_page(store.connection(), kind, scope, None, None).unwrap();
            assert_eq!(
                serde_json::to_value(&read).unwrap(),
                json!({ "scope": "not-current", "rows": [], "unread": 0, "listingComplete": false })
            );
            let found = match_sources(
                store.connection(),
                kind,
                scope,
                &[book('a', &[("a.epub", "r")])],
            )
            .unwrap();
            assert_eq!(presences(&found), [Presence::Unknown]);
        }
        assert!(page(&store, D).listing_complete);
    }

    #[test]
    fn only_linked_rows_show_while_unread_and_the_first_page_counts_the_rest() {
        let (_dir, mut store) = database();
        list(
            &mut store,
            D,
            &[
                ("a-pending.epub", Some("r")),
                ("b-failed.epub", Some("r")),
                ("c-linked-pending.epub", Some("r")),
                ("d-linked-failed.epub", Some("r")),
                ("e-gone.epub", Some("r")),
                ("f-ready.epub", Some("r")),
                ("g-weak.epub", None),
            ],
        );
        sql(
            &store,
            &format!(
                "UPDATE remote_files SET status = 'failed' WHERE path LIKE '%failed%';
                 UPDATE remote_files SET fingerprint = '{}' WHERE path LIKE '%linked%' OR path = 'e-gone.epub';
                 UPDATE remote_files SET status = 'no-remote-copy' WHERE path = 'e-gone.epub';
                 UPDATE remote_files SET status = 'ready', metadata_json = '{{}}' WHERE path = 'f-ready.epub';
                 UPDATE remote_files SET metadata_json = '{{}}' WHERE path = 'd-linked-failed.epub';",
                "a".repeat(64)
            ),
        );
        let first = list_page(store.connection(), D, Some(SCOPE), None, Some(2)).unwrap();
        assert_eq!(first.unread, 2);
        let second = list_page(
            store.connection(),
            D,
            Some(SCOPE),
            first.next.as_ref(),
            Some(2),
        )
        .unwrap();
        assert_eq!(second.unread, 0);
        assert_eq!(
            paths(&[first.clone(), second.clone()]),
            [
                "c-linked-pending.epub",
                "d-linked-failed.epub",
                "f-ready.epub",
                "g-weak.epub"
            ]
        );
        assert_eq!(
            first.rows[1].metadata, None,
            "metadata is for ready rows only"
        );
        assert_eq!(first.rows[0].fingerprint, Some("a".repeat(64)));
        assert_eq!(first.rows[0].downloaded, None);
        sql(
            &store,
            &format!(
                "UPDATE remote_files SET downloaded_sha256 = '{}' WHERE path = 'f-ready.epub'",
                "b".repeat(64)
            ),
        );
        let reread = list_page(store.connection(), D, Some(SCOPE), None, None).unwrap();
        assert_eq!(reread.rows[2].downloaded, Some("b".repeat(64)));
        assert_eq!(second.rows[1].revision, "");
        // A cursor on a row without a revision continues after it.
        let after = key_of("g-weak.epub", "");
        let rest = list_page(store.connection(), D, Some(SCOPE), Some(&after), None).unwrap();
        assert!(rest.rows.is_empty() && rest.next.is_none());
    }

    #[test]
    fn a_source_matches_by_the_provider_path_rule_or_by_fingerprint() {
        let (_dir, mut store) = database();
        list(&mut store, D, &[("Books/Été.epub", Some("r1"))]);
        list(&mut store, W, &[("Books/a.epub", Some("\"e\""))]);
        sql(
            &store,
            &format!(
                "UPDATE remote_files SET fingerprint = '{}' WHERE provider = 'dropbox'",
                "f".repeat(64)
            ),
        );
        let dropbox = matched(
            &store,
            D,
            &[
                book('a', &[("books/ÉTÉ.epub", "r1")]),
                book('b', &[("Books/Été.epub", "r0")]),
                book('f', &[]),
            ],
        );
        assert_eq!(
            presences(&dropbox),
            [Presence::Listed, Presence::Unknown, Presence::Listed]
        );
        assert_eq!(dropbox[2].rows, [key_of("Books/Été.epub", "r1")]);
        let webdav = matched(
            &store,
            W,
            &[
                book('a', &[("books/a.epub", "\"e\"")]),
                book('b', &[("Books/a.epub", "\"e\"")]),
            ],
        );
        assert_eq!(presences(&webdav), [Presence::Unknown, Presence::Listed]);
    }

    #[test]
    fn absence_needs_a_complete_listing() {
        let (_dir, mut store) = database();
        list(&mut store, D, &[("a.epub", Some("r"))]);
        sql(
            &store,
            &format!(
                "UPDATE remote_files SET status = 'no-remote-copy', fingerprint = '{}'",
                "a".repeat(64)
            ),
        );
        let books = [book('a', &[("a.epub", "r")])];
        assert_eq!(presences(&matched(&store, D, &books)), [Presence::Unknown]);
        complete(&mut store, D);
        let found = matched(&store, D, &books);
        assert_eq!(presences(&found), [Presence::Absent]);
        assert!(found[0].rows.is_empty());
    }

    #[test]
    fn a_match_request_outside_the_contract_is_refused() {
        let (_dir, store) = database();
        let refused = |books: &[BookSources]| {
            match_sources(store.connection(), D, Some(SCOPE), books)
                .unwrap_err()
                .code
        };
        let many: Vec<_> = (0..501)
            .map(|n| BookSources {
                book_id: format!("{n:064x}"),
                sources: Vec::new(),
            })
            .collect();
        for books in [
            &[][..],
            &many,
            &[book('g', &[])],
            &[book('a', &[("x", "r"); 17])],
            &[book('a', &[]), book('a', &[])],
        ] {
            assert_eq!(refused(books), SyncErrorCode::InvalidRequest);
        }
        assert_eq!(
            refused(&[book('a', &[("/x", "r")])]),
            SyncErrorCode::InvalidRemotePath
        );
        assert!(match_sources(store.connection(), D, Some(SCOPE), &many[..500]).is_ok());
    }

    #[test]
    fn a_confirmation_is_idempotent_and_belongs_to_one_provider_and_scope() {
        let (_dir, mut store) = database();
        list(&mut store, D, &[]);
        for _ in 0..2 {
            let transaction = store.begin().unwrap();
            confirm_object(&transaction, D, SCOPE, &"a".repeat(64)).unwrap();
            transaction.commit().unwrap();
        }
        let rows: i64 = store
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM remote_object_confirmations",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(rows, 1);
        let confirmed = |kind, scope| {
            match_sources(store.connection(), kind, scope, &[book('a', &[])]).unwrap()[0]
                .object_confirmed
        };
        assert!(confirmed(D, Some(SCOPE)));
        assert!(!confirmed(D, Some(OTHER)));
        assert!(!confirmed(W, Some(SCOPE)));
        assert!(!confirmed(D, None));
        let transaction = store.begin().unwrap();
        assert_eq!(
            confirm_object(&transaction, D, SCOPE, "nope")
                .unwrap_err()
                .code,
            SyncErrorCode::InvalidRequest
        );
    }

    /// NFR-07, the native part: every page and every match of 2,000 books.
    #[test]
    #[ignore = "timing measurement, run by hand"]
    fn timing_of_the_shelf_reads_over_2000_books() {
        let (_dir, mut store) = database();
        let names = numbered(2000);
        let files: Vec<_> = names.iter().map(|n| (n.as_str(), Some("r"))).collect();
        list(&mut store, D, &files);
        complete(&mut store, D);
        store
            .connection()
            .execute(
                "UPDATE remote_files SET status = 'ready', metadata_json = ?1",
                [metadata().to_string()],
            )
            .unwrap();
        sql(
            &store,
            "UPDATE remote_files SET fingerprint = printf('%064x', rowid) WHERE rowid % 2 = 0;
             INSERT INTO remote_thumbnails (provider, path, revision, mime, bytes)
             SELECT provider, path, revision, 'image/jpeg', zeroblob(30000) FROM remote_files",
        );
        let books: Vec<_> = names
            .iter()
            .enumerate()
            .map(|(n, name)| BookSources {
                book_id: format!("{n:064x}"),
                sources: vec![key_of(name, "r")],
            })
            .collect();
        let mut runs: Vec<_> = (0..30)
            .map(|_| {
                let start = Instant::now();
                let rows: usize = walk(&store, None).iter().map(|p| p.rows.len()).sum();
                assert_eq!(rows, 2000);
                for chunk in books.chunks(500) {
                    assert_eq!(matched(&store, D, chunk).len(), 500);
                }
                start.elapsed()
            })
            .collect();
        runs.sort();
        println!(
            "shelf reads, 2000 books, 30 runs: median {:?}, p95 {:?}",
            runs[15], runs[28]
        );
    }
}
