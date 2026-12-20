// SPDX-License-Identifier: MPL-2.0
//! Persistence of remote discovery (LIB-008): the `remote_files` listing and the
//! `discovery_state` cursor, collection ETags and sweep marker.
//!
//! All SQL for the two tables, and for `remote_thumbnails` (the device-local cover
//! thumbnail of a listed file), lives here, on this module's own SQLite connection
//! (like [`crate::catalog_backfill`]), so a listing never waits on the library or
//! reading locks. Both tables are device-local caches: no outbox trigger watches
//! them, so nothing written here is journalled, staged or synchronized.
//!
//! # Transactions
//!
//! Every write function takes a `&Transaction` that the caller opened with
//! [`RemoteFilesStore::begin`], so the compiler refuses a write outside one and the
//! caller decides what is atomic: for Dropbox a page's rows and its cursor commit
//! together, so a crash can never leave a cursor that is ahead of the rows it covers.
//! The read functions take a `&Connection` (a transaction derefs to one).
//!
//! # Identity
//!
//! A row is identified by provider, path and revision. A changed revision at the
//! same path is a different file (LIB-002): the new row is added and the old one
//! is retired by the same rule as a file that disappears. An old row that was
//! never linked to a SHA-256 (`fingerprint` NULL) can have no annotations and is
//! deleted; a linked one keeps its row with the status `no-remote-copy`, so the
//! link and everything attached to it survive the provider dropping the path.

use crate::sync_http::MAX_PUBLICATION_BYTES;
use crate::sync_provider::ProviderKind;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;
use std::path::Path;
use std::time::Duration;

/// The statuses a caller may filter by; the schema's CHECK is the authority.
pub(crate) const STATUSES: [&str; 5] = [
    "pending",
    "ready",
    "unsupported",
    "failed",
    "no-remote-copy",
];

/// Wire form of one listed file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoteFileRow {
    pub(crate) path: String,
    /// Empty for an `unsupported` file: it has no provisional identity.
    pub(crate) revision: String,
    pub(crate) size: i64,
    pub(crate) status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) fingerprint: Option<String>,
}

/// One file as a provider listed it, already path-checked by the caller.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ListedFile {
    pub(crate) path: String,
    /// Dropbox `rev` or a WebDAV strong ETag. `None` records the file as
    /// `unsupported` (a weak or missing ETag): no provisional identity.
    pub(crate) revision: Option<String>,
    pub(crate) size: i64,
    /// Dropbox `id`.
    pub(crate) file_id: Option<String>,
}

/// What an upsert did to the listing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Upsert {
    /// A path not listed before.
    Added,
    /// A new revision of a listed path.
    Changed,
    /// The same revision again.
    Unchanged,
}

/// The persisted listing progress of one provider.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct DiscoveryState {
    /// What the progress below belongs to; see [`bind_scope`].
    pub(crate) scope: Option<String>,
    pub(crate) cursor: Option<String>,
    /// Set while a full listing (a Dropbox full listing or a WebDAV walk) is in
    /// progress: the marker its rows are stamped with.
    pub(crate) relist_marker: Option<String>,
    /// The collection ETags of the last complete WebDAV walk.
    pub(crate) collection_etags_json: Option<String>,
    /// The WebDAV walk in progress, owned by `remote_discovery`.
    pub(crate) walk_json: Option<String>,
    /// Days since the last walk that listed every collection itself, with no
    /// subtree skipped on an unchanged ETag; `None` if there never was one. This
    /// (not the time of the last walk) is what bounds how long saved collection
    /// ETags are trusted: a walk that only ever skips measures cadence, not
    /// verification. A time in the future reads as negative, which is stale.
    pub(crate) verification_age_days: Option<f64>,
}

/// What a read of one listed file may rely on; see [`find_readable`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Readable {
    /// A listed file of this revision that is `pending`, `ready` or `failed`, of
    /// this size. A `failed` row is readable because reading it is the retry.
    File { size: i64 },
    /// The path is listed with an identity, but not this revision.
    RevisionChanged,
    /// No such path, a listing made under another scope, or this revision is
    /// `unsupported` or has no remote copy.
    Unlisted,
}

/// What recording a file's extracted metadata did; see [`record_metadata`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Recorded {
    Stored,
    /// The path is listed, but not with this revision.
    RevisionChanged,
    /// No such path, a listing made under another scope, or the row has no remote copy.
    NotRecordable,
}

/// A page of the listing: after a path, optionally of one status.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ListQuery<'a> {
    pub(crate) kind: ProviderKind,
    pub(crate) status: Option<&'a str>,
    pub(crate) after_path: Option<&'a str>,
    pub(crate) limit: usize,
}

pub(crate) struct RemoteFilesStore(Connection);

/// The stored provider name, the same strings as the IPC representation.
fn key(kind: ProviderKind) -> &'static str {
    match kind {
        ProviderKind::Dropbox => "dropbox",
        ProviderKind::Webdav => "webdav",
    }
}

impl RemoteFilesStore {
    /// Open the shared database. The tables are created by the catalog migration
    /// that `LibraryStore::open` runs first.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        Ok(Self(connection))
    }

    /// Start an `IMMEDIATE` write transaction. The caller commits it; dropping it
    /// rolls everything back.
    pub(crate) fn begin(&mut self) -> rusqlite::Result<Transaction<'_>> {
        self.0
            .transaction_with_behavior(TransactionBehavior::Immediate)
    }

    /// A read-only view for the functions below that only read.
    pub(crate) fn connection(&self) -> &Connection {
        &self.0
    }

    /// A page of rows ordered by path then revision, after `after_path`.
    ///
    /// The page never splits a path: when its last path has more revisions, they
    /// are appended, so a caller that continues after the last returned path
    /// misses nothing. A page can therefore exceed `limit` by the other
    /// revisions of one path.
    ///
    /// # Errors
    ///
    /// Returns the SQLite error.
    pub(crate) fn list(&self, query: &ListQuery<'_>) -> rusqlite::Result<Vec<RemoteFileRow>> {
        let limit = i64::try_from(query.limit).unwrap_or(i64::MAX);
        let mut statement = self.0.prepare(
            "SELECT path, revision, size, status, fingerprint FROM remote_files
             WHERE provider = ?1 AND (?2 IS NULL OR status = ?2) AND (?3 IS NULL OR path > ?3)
             ORDER BY path, revision LIMIT ?4",
        )?;
        let mut rows = statement
            .query_map(
                params![key(query.kind), query.status, query.after_path, limit],
                row_of,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let Some(last) = rows.last().cloned() else {
            return Ok(rows);
        };
        let mut rest = self.0.prepare(
            "SELECT path, revision, size, status, fingerprint FROM remote_files
             WHERE provider = ?1 AND path = ?2 AND revision > ?3
               AND (?4 IS NULL OR status = ?4)
             ORDER BY revision",
        )?;
        let more = rest
            .query_map(
                params![key(query.kind), last.path, last.revision, query.status],
                row_of,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows.extend(more);
        Ok(rows)
    }

    #[cfg(test)]
    pub(crate) fn memory() -> Self {
        let mut connection = Connection::open_in_memory().expect("memory database");
        crate::content_store::migrate(&mut connection).expect("content schema");
        crate::catalog_schema::migrate(&mut connection).expect("catalog schema");
        Self(connection)
    }
}

fn row_of(row: &rusqlite::Row<'_>) -> rusqlite::Result<RemoteFileRow> {
    Ok(RemoteFileRow {
        path: row.get(0)?,
        revision: row.get(1)?,
        size: row.get(2)?,
        status: row.get(3)?,
        fingerprint: row.get(4)?,
    })
}

/// A fresh sweep marker: a UTC timestamp plus random bytes. Markers are only ever
/// compared for equality, so two listings in the same millisecond still differ.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn new_marker(connection: &Connection) -> rusqlite::Result<String> {
    connection.query_row(
        "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') || '-' || hex(randomblob(6))",
        [],
        |row| row.get(0),
    )
}

/// Whether a listed size can ever be read: a 0-byte file is no EPUB and one over
/// the 50 MiB publication limit is refused by the download, so neither is offered
/// as pending work (a row that never leaves `pending` would also never stop being
/// counted as extraction still to do).
fn readable_size(size: i64) -> bool {
    (1..=MAX_PUBLICATION_BYTES as i64).contains(&size)
}

/// Record one listed file, stamped with `marker`, and retire the other revisions
/// of its path (see the module docs).
///
/// # Errors
///
/// Returns the SQLite error. Nothing is committed here.
pub(crate) fn upsert_listed(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    file: &ListedFile,
    marker: &str,
) -> rusqlite::Result<Upsert> {
    let provider = key(kind);
    let revision = file.revision.as_deref().unwrap_or("");
    let existing: Option<(String, Option<String>)> = connection
        .query_row(
            "SELECT status, fingerprint FROM remote_files
             WHERE provider = ?1 AND path = ?2 AND revision = ?3",
            params![provider, file.path, revision],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let outcome = match existing {
        Some((status, fingerprint)) => {
            // The remote copy came back: a linked file is ready again.
            let status = match (status.as_str(), fingerprint) {
                ("no-remote-copy", Some(_)) => "ready".to_owned(),
                ("no-remote-copy", None) => "pending".to_owned(),
                ("pending", _) if !readable_size(file.size) => "unsupported".to_owned(),
                _ => status,
            };
            connection.execute(
                "UPDATE remote_files SET size = ?4, provider_file_id = ?5, status = ?6, seen_at = ?7,
                        downloaded_sha256 = CASE WHEN size <> ?4 THEN NULL ELSE downloaded_sha256 END
                 WHERE provider = ?1 AND path = ?2 AND revision = ?3",
                params![provider, file.path, revision, file.size, file.file_id, status, marker],
            )?;
            Upsert::Unchanged
        }
        None => {
            let others: i64 = connection.query_row(
                "SELECT COUNT(*) FROM remote_files WHERE provider = ?1 AND path = ?2",
                params![provider, file.path],
                |row| row.get(0),
            )?;
            let status = if file.revision.is_some() && readable_size(file.size) {
                "pending"
            } else {
                "unsupported"
            };
            connection.execute(
                "INSERT INTO remote_files
                     (provider, path, revision, size, provider_file_id, status, seen_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    provider,
                    file.path,
                    revision,
                    file.size,
                    file.file_id,
                    status,
                    marker
                ],
            )?;
            if others == 0 {
                Upsert::Added
            } else {
                Upsert::Changed
            }
        }
    };
    connection.execute(
        "DELETE FROM remote_files
         WHERE provider = ?1 AND path = ?2 AND revision <> ?3 AND fingerprint IS NULL",
        params![provider, file.path, revision],
    )?;
    if file.revision.is_none() {
        // The path is still listed, only its revision can no longer be told (a
        // strong ETag turned weak or vanished): a linked row is the same file and
        // keeps its status, so it must not look unseen to the sweep.
        connection.execute(
            "UPDATE remote_files SET seen_at = ?3
             WHERE provider = ?1 AND path = ?2 AND revision <> ''",
            params![provider, file.path, marker],
        )?;
        return Ok(outcome);
    }
    connection.execute(
        "UPDATE remote_files SET status = 'no-remote-copy'
         WHERE provider = ?1 AND path = ?2 AND revision <> ?3
           AND fingerprint IS NOT NULL AND status <> 'no-remote-copy'",
        params![provider, file.path, revision],
    )?;
    Ok(outcome)
}

/// Whether the saved listing of `kind` was made under `scope`, the hash of the
/// folder and grant the caller is now approved for (see [`bind_scope`]). Only the
/// listing of the approved folder is an allowlist for it: Dropbox confinement lives
/// in the listing plus this check, not in the request policy.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn scope_is_current(
    connection: &Connection,
    kind: ProviderKind,
    scope: &str,
) -> rusqlite::Result<bool> {
    connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM discovery_state WHERE provider = ?1 AND scope = ?2)",
        params![key(kind), scope],
        |row| row.get(0),
    )
}

/// Whether the listing holds `path` at `revision` as a file a read may name, and
/// of what size. A caller can only read what discovery listed under the approved
/// `scope`, never an arbitrary path: the listing is the allowlist.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn find_readable(
    connection: &Connection,
    kind: ProviderKind,
    scope: &str,
    path: &str,
    revision: &str,
) -> rusqlite::Result<Readable> {
    if !scope_is_current(connection, kind, scope)? {
        return Ok(Readable::Unlisted);
    }
    let row: Option<(i64, String)> = connection
        .query_row(
            "SELECT size, status FROM remote_files
             WHERE provider = ?1 AND path = ?2 AND revision = ?3",
            params![key(kind), path, revision],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((size, status)) = row {
        return Ok(match status.as_str() {
            "pending" | "ready" | "failed" => Readable::File { size },
            _ => Readable::Unlisted,
        });
    }
    let listed: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM remote_files
                       WHERE provider = ?1 AND path = ?2 AND revision <> ''
                         AND status <> 'no-remote-copy')",
        params![key(kind), path],
        |row| row.get(0),
    )?;
    Ok(if listed {
        Readable::RevisionChanged
    } else {
        Readable::Unlisted
    })
}

/// Retire one revision of one path the provider reported gone, by the same rule
/// as a file that disappears from a listing: an unlinked row is deleted, a linked
/// one keeps its link and becomes `no-remote-copy`. Returns whether a row changed.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn retire_revision(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    path: &str,
    revision: &str,
) -> rusqlite::Result<bool> {
    let deleted = connection.execute(
        "DELETE FROM remote_files
         WHERE provider = ?1 AND path = ?2 AND revision = ?3 AND fingerprint IS NULL",
        params![key(kind), path, revision],
    )?;
    let kept = connection.execute(
        "UPDATE remote_files SET status = 'no-remote-copy'
         WHERE provider = ?1 AND path = ?2 AND revision = ?3
           AND fingerprint IS NOT NULL AND status <> 'no-remote-copy'",
        params![key(kind), path, revision],
    )?;
    Ok(deleted + kept > 0)
}

/// Store the outcome of extracting one listed file: its status, its catalog
/// metadata (`None` clears it) and its thumbnail (`mime` and bytes; `None` removes
/// the one held). The caller has validated every value.
///
/// Only a row of the listing made under `scope` is written, and a row with no
/// remote copy is never rewritten. A `failed` or `unsupported` row may be
/// overwritten for the same revision: only the WebView writes those statuses, and a
/// retry (a better parser, a transient fault) must be able to replace them.
/// Nothing here is journalled.
///
/// # Errors
///
/// Returns the SQLite error, including a CHECK failure for invalid JSON.
pub(crate) fn record_metadata(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    scope: &str,
    path: &str,
    revision: &str,
    status: &str,
    metadata_json: Option<&str>,
    thumbnail: Option<(&str, &[u8])>,
) -> rusqlite::Result<Recorded> {
    if !scope_is_current(connection, kind, scope)? {
        return Ok(Recorded::NotRecordable);
    }
    match find_row_status(connection, kind, path, revision)? {
        None => {
            return Ok(
                match find_readable(connection, kind, scope, path, revision)? {
                    Readable::RevisionChanged => Recorded::RevisionChanged,
                    _ => Recorded::NotRecordable,
                },
            )
        }
        Some(current) if current == "no-remote-copy" => return Ok(Recorded::NotRecordable),
        Some(_) => {}
    }
    connection.execute(
        "UPDATE remote_files SET status = ?4, metadata_json = ?5
         WHERE provider = ?1 AND path = ?2 AND revision = ?3",
        params![key(kind), path, revision, status, metadata_json],
    )?;
    connection.execute(
        "DELETE FROM remote_thumbnails WHERE provider = ?1 AND path = ?2 AND revision = ?3",
        params![key(kind), path, revision],
    )?;
    if let Some((mime, bytes)) = thumbnail {
        connection.execute(
            "INSERT INTO remote_thumbnails (provider, path, revision, mime, bytes)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![key(kind), path, revision, mime, bytes],
        )?;
    }
    Ok(Recorded::Stored)
}

/// What linking a listed file to a catalog book did; see [`link_fingerprint`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Linked {
    /// The row now carries the book's SHA-256.
    Linked,
    /// The row already carried exactly this SHA-256; nothing was written.
    AlreadyLinked,
    /// No live catalog book has this SHA-256 (none, or it was removed).
    NoCatalogBook,
    /// Native never downloaded this revision, so there is no hash to attest.
    NotDownloaded,
    /// The SHA-256 offered is not the one native computed over the download.
    HashMismatch,
    /// The path is listed, but not with this revision.
    RevisionChanged,
    /// No such row, or the row has no remote copy any more.
    Gone,
    /// The row may not be linked as asked: a listing made under another scope, an
    /// `unsupported` row, a row linked to a different SHA-256, or a stored book
    /// whose byte length is not the listed size.
    NotLinkable,
}

/// Link the listed file `(kind, path, revision)` to the catalog book whose id is
/// `sha256`: the row's `fingerprint` is set so that the file keeps its identity
/// (and `no-remote-copy`, not deletion, if the provider drops it later).
///
/// The hash is attested, not trusted: it must equal `downloaded_sha256`, the hash
/// native computed over the bytes it downloaded for exactly this revision (see
/// [`record_download_hash`]). A revision never downloaded is
/// [`Linked::NotDownloaded`], and a changed revision is a different row with no
/// recorded hash, so it cannot inherit an older download's attestation.
///
/// This writes one device-local column and nothing else: no `books` row is created
/// or changed, no outbox entry is staged and no bytes move; publishing the book's
/// `sources` is the journal layer's job. The caller owns the transaction, so the
/// row check, the book check and the write are one unit.
///
/// Only a book that is not removed counts, and when its bytes are stored their
/// length must equal the listed size (a file of another size cannot have this
/// hash). A book whose bytes were evicted is linked all the same: the catalog row
/// is the identity, not the cache. The same SHA-256 may be linked from several
/// paths. Linking again with the same SHA-256 is a no-op ([`Linked::AlreadyLinked`]),
/// checked before the book, so a retry after a lost reply is stable.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn link_fingerprint(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    scope: &str,
    path: &str,
    revision: &str,
    sha256: &str,
) -> rusqlite::Result<Linked> {
    if !scope_is_current(connection, kind, scope)? {
        return Ok(Linked::NotLinkable);
    }
    let row: Option<(i64, String, Option<String>, Option<String>)> = connection
        .query_row(
            "SELECT size, status, fingerprint, downloaded_sha256 FROM remote_files
             WHERE provider = ?1 AND path = ?2 AND revision = ?3",
            params![key(kind), path, revision],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some((size, status, fingerprint, downloaded)) = row else {
        return Ok(match find_readable(connection, kind, scope, path, revision)? {
            Readable::RevisionChanged => Linked::RevisionChanged,
            _ => Linked::Gone,
        });
    };
    match (status.as_str(), fingerprint.as_deref()) {
        ("no-remote-copy", _) => return Ok(Linked::Gone),
        ("unsupported", _) => return Ok(Linked::NotLinkable),
        (_, Some(linked)) if linked == sha256 => return Ok(Linked::AlreadyLinked),
        (_, Some(_)) => return Ok(Linked::NotLinkable),
        (_, None) => {}
    }
    match downloaded.as_deref() {
        None => return Ok(Linked::NotDownloaded),
        Some(attested) if attested != sha256 => return Ok(Linked::HashMismatch),
        Some(_) => {}
    }
    // `removed` is a logical deletion; absent bytes are only an evicted cache.
    let book: Option<(i64, Option<i64>)> = connection
        .query_row(
            "SELECT books.removed,
                    (SELECT byte_length FROM publication_content c
                     WHERE c.book_id = books.id AND c.status = 'present')
             FROM books WHERE books.id = ?1",
            params![sha256],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match book {
        None | Some((1, _)) => return Ok(Linked::NoCatalogBook),
        Some((_, Some(stored))) if stored != size => return Ok(Linked::NotLinkable),
        Some(_) => {}
    }
    connection.execute(
        "UPDATE remote_files SET fingerprint = ?4
         WHERE provider = ?1 AND path = ?2 AND revision = ?3",
        params![key(kind), path, revision, sha256],
    )?;
    Ok(Linked::Linked)
}

/// Record the SHA-256 that native computed over the bytes it just downloaded for the
/// listed file `(kind, path, revision)`, replacing any earlier one. This is the only
/// writer of `downloaded_sha256`: [`link_fingerprint`] accepts no other hash. Returns
/// whether a row took it; `false` means the listing no longer holds that revision
/// as a readable file of `scope` (it was retired or replaced during the transfer).
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn record_download_hash(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    scope: &str,
    path: &str,
    revision: &str,
    sha256: &str,
) -> rusqlite::Result<bool> {
    if !matches!(
        find_readable(connection, kind, scope, path, revision)?,
        Readable::File { .. }
    ) {
        return Ok(false);
    }
    let updated = connection.execute(
        "UPDATE remote_files SET downloaded_sha256 = ?4
         WHERE provider = ?1 AND path = ?2 AND revision = ?3",
        params![key(kind), path, revision, sha256],
    )?;
    Ok(updated > 0)
}

fn find_row_status(
    connection: &Connection,
    kind: ProviderKind,
    path: &str,
    revision: &str,
) -> rusqlite::Result<Option<String>> {
    connection
        .query_row(
            "SELECT status FROM remote_files WHERE provider = ?1 AND path = ?2 AND revision = ?3",
            params![key(kind), path, revision],
            |row| row.get(0),
        )
        .optional()
}

/// Record whether ranged reads of the provider's approved folder were proven
/// (`Some(true)`) or refuted (`Some(false)`) by the connection probe (DAV-005), or
/// forget the answer (`None`: unknown, the state before any probe). It replaces any
/// earlier answer and is not part of the scope-bound progress: a changed folder or
/// account always runs a new probe, which writes it again.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn record_range_support(
    connection: &Connection,
    kind: ProviderKind,
    supported: Option<bool>,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO discovery_state (provider, range_supported) VALUES (?1, ?2)
         ON CONFLICT(provider) DO UPDATE SET range_supported = excluded.range_supported",
        params![key(kind), supported],
    )?;
    Ok(())
}

/// What the probe recorded about ranged reads; `None` if it never ran for this
/// provider (or ran before schema version 7).
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn load_range_support(
    connection: &Connection,
    kind: ProviderKind,
) -> rusqlite::Result<Option<bool>> {
    Ok(connection
        .query_row(
            "SELECT range_supported FROM discovery_state WHERE provider = ?1",
            [key(kind)],
            |row| row.get::<_, Option<bool>>(0),
        )
        .optional()?
        .flatten())
}

/// Stamp the rows at `prefix` and every row under it with `marker` without
/// listing them again: an unchanged WebDAV collection is skipped, one that could not
/// be read is skipped, and a file the listing could not record is left as it was,
/// and none of their rows may look unseen. `prefix` is a path, never empty (the
/// folder itself is always listed). The range is on the raw path bytes, so no LIKE
/// wildcard in a name can widen it.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn touch_subtree(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    prefix: &str,
    marker: &str,
) -> rusqlite::Result<()> {
    connection.execute(
        "UPDATE remote_files SET seen_at = ?3
         WHERE provider = ?1 AND (path = ?2 OR (path >= ?2 || '/' AND path < ?2 || '0'))",
        params![key(kind), prefix, marker],
    )?;
    Ok(())
}

/// Retire every row of the provider that a complete listing did not stamp with
/// `marker`. Returns how many rows were deleted or marked `no-remote-copy`.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn retire_unseen(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    marker: &str,
) -> rusqlite::Result<u32> {
    let deleted = connection.execute(
        "DELETE FROM remote_files
         WHERE provider = ?1 AND seen_at <> ?2 AND fingerprint IS NULL",
        params![key(kind), marker],
    )?;
    let kept = connection.execute(
        "UPDATE remote_files SET status = 'no-remote-copy'
         WHERE provider = ?1 AND seen_at <> ?2
           AND fingerprint IS NOT NULL AND status <> 'no-remote-copy'",
        params![key(kind), marker],
    )?;
    Ok(u32::try_from(deleted + kept).unwrap_or(u32::MAX))
}

/// Fold a path for the case-insensitive comparison Dropbox paths need.
///
/// Done in Rust, never with SQLite's `lower`: the bundled SQLite folds ASCII only
/// (`lower('ÉDITION')` stays `Édition`), so a comparison made in SQL would miss
/// every non-ASCII name and a deletion would silently not apply. The fold is
/// per character (so it does not depend on the position in the word) and treats
/// the final sigma as the ordinary one, because Dropbox's own lower-casing and
/// Rust's word-final rule disagree about `Σ`.
pub(crate) fn fold_case(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|c| if c == 'ς' { 'σ' } else { c })
        .collect()
}

/// Retire the rows at the given paths, or under them when one was a folder, that
/// a provider reported deleted. Dropbox paths are case-insensitive, so the match
/// is: `deleted` holds paths as Dropbox lower-cased them, and each row's path is
/// folded with [`fold_case`] in Rust before it is compared (see there for why not
/// in SQL). Same rule as [`retire_unseen`]. Returns how many rows were deleted or
/// marked `no-remote-copy`.
///
/// The rows are loaded once and sorted by folded path, so a page of many deleted
/// entries costs one pass over the table plus a binary search each.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn retire_paths(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    deleted: &[String],
) -> rusqlite::Result<u32> {
    if deleted.is_empty() {
        return Ok(0);
    }
    let paths: Vec<String> = {
        let mut statement =
            connection.prepare("SELECT DISTINCT path FROM remote_files WHERE provider = ?1")?;
        let rows = statement.query_map([key(kind)], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut folded: Vec<(String, &String)> =
        paths.iter().map(|path| (fold_case(path), path)).collect();
    folded.sort();
    let mut matched: Vec<&String> = Vec::new();
    for target in deleted {
        let target = fold_case(target);
        let under = format!("{target}/");
        let start = folded.partition_point(|(key, _)| key.as_str() < target.as_str());
        let exact = folded[start..]
            .iter()
            .take_while(|(key, _)| *key == target)
            .map(|(_, path)| *path);
        matched.extend(exact);
        let start = folded.partition_point(|(key, _)| key.as_str() < under.as_str());
        let below = folded[start..]
            .iter()
            .take_while(|(key, _)| key.starts_with(&under))
            .map(|(_, path)| *path);
        matched.extend(below);
    }
    matched.sort();
    matched.dedup();
    let mut retired = 0usize;
    for path in matched {
        retired += connection.execute(
            "DELETE FROM remote_files
             WHERE provider = ?1 AND path = ?2 AND fingerprint IS NULL",
            params![key(kind), path],
        )?;
        retired += connection.execute(
            "UPDATE remote_files SET status = 'no-remote-copy'
             WHERE provider = ?1 AND path = ?2
               AND fingerprint IS NOT NULL AND status <> 'no-remote-copy'",
            params![key(kind), path],
        )?;
    }
    Ok(u32::try_from(retired).unwrap_or(u32::MAX))
}

/// Retire every row of the provider, by the same rule: the approved folder
/// itself was reported deleted, so nothing under it exists any more. Returns how
/// many rows were deleted or marked.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn retire_all(
    connection: &Transaction<'_>,
    kind: ProviderKind,
) -> rusqlite::Result<u32> {
    let deleted = connection.execute(
        "DELETE FROM remote_files WHERE provider = ?1 AND fingerprint IS NULL",
        [key(kind)],
    )?;
    let kept = connection.execute(
        "UPDATE remote_files SET status = 'no-remote-copy'
         WHERE provider = ?1 AND fingerprint IS NOT NULL AND status <> 'no-remote-copy'",
        [key(kind)],
    )?;
    Ok(u32::try_from(deleted + kept).unwrap_or(u32::MAX))
}

/// How many distinct paths count against the library bound (LIB-008).
///
/// With `stamped` (a listing that will sweep) only the paths that listing has
/// stamped count: a row it has not reached yet is about to be retired if the
/// listing does not see it, so counting it would make a library with renamed files
/// look larger than it is and stop a listing that would have fit. Without it (an
/// incremental update, which retires nothing by itself) every path still held
/// counts. A `no-remote-copy` row is not a live EPUB either way, and several
/// revisions of one path are one EPUB.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn count_epubs(
    connection: &Connection,
    kind: ProviderKind,
    stamped: Option<&str>,
) -> rusqlite::Result<u32> {
    let count: i64 = connection.query_row(
        "SELECT COUNT(DISTINCT path) FROM remote_files
         WHERE provider = ?1 AND status <> 'no-remote-copy' AND (?2 IS NULL OR seen_at = ?2)",
        params![key(kind), stamped],
        |row| row.get(0),
    )?;
    Ok(u32::try_from(count).unwrap_or(u32::MAX))
}

/// Files listed but not yet read for metadata: pending and never linked.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn count_pending(connection: &Connection, kind: ProviderKind) -> rusqlite::Result<u32> {
    let count: i64 = connection.query_row(
        "SELECT COUNT(*) FROM remote_files
         WHERE provider = ?1 AND status = 'pending' AND fingerprint IS NULL",
        [key(kind)],
        |row| row.get(0),
    )?;
    Ok(u32::try_from(count).unwrap_or(u32::MAX))
}

/// The persisted progress of a provider; a provider never listed has none.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn load_state(
    connection: &Connection,
    kind: ProviderKind,
) -> rusqlite::Result<DiscoveryState> {
    let state = connection
        .query_row(
            "SELECT scope, dropbox_cursor, relist_marker, collection_etags_json, walk_json,
                    julianday('now') - julianday(last_full_verification_at)
             FROM discovery_state WHERE provider = ?1",
            [key(kind)],
            |row| {
                Ok(DiscoveryState {
                    scope: row.get(0)?,
                    cursor: row.get(1)?,
                    relist_marker: row.get(2)?,
                    collection_etags_json: row.get(3)?,
                    walk_json: row.get(4)?,
                    verification_age_days: row.get(5)?,
                })
            },
        )
        .optional()?;
    Ok(state.unwrap_or_default())
}

/// Bind the saved progress to `scope` (a hash of the destination and the
/// approved grant). Progress saved under another scope, or under none, is
/// discarded in full: cursor, marker, walk, collection ETags and the time of the
/// last listing. The next run is then a full listing that ends in a sweep, which
/// is how a changed folder or a changed account drops what the old one listed.
///
/// Every call starts a run, so it also marks the listing incomplete (only
/// [`mark_listing_complete`] can say otherwise) and drops the object
/// confirmations of every other scope of the provider.
///
/// Call it first in the run's own transaction. When the scope changes, every row
/// of the provider is retired in the same transaction by the rule of a vanished
/// file ([`retire_all`]: unlinked rows deleted, linked rows kept as
/// `no-remote-copy`, thumbnails removed by their triggers), because the old folder's
/// rows must not stay readable under the new one while the relisting is still
/// running. The relisting restores what the new folder still holds. The count of
/// retired rows is returned so the run can report them as removed.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn bind_scope(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    scope: &str,
) -> rusqlite::Result<u32> {
    let previous: Option<Option<String>> = connection
        .query_row(
            "SELECT scope FROM discovery_state WHERE provider = ?1",
            [key(kind)],
            |row| row.get(0),
        )
        .optional()?;
    let changed = previous.is_some_and(|saved| saved.as_deref() != Some(scope));
    connection.execute(
        "INSERT INTO discovery_state (provider, scope) VALUES (?1, ?2)
         ON CONFLICT(provider) DO UPDATE SET
             dropbox_cursor = NULL, relist_marker = NULL, collection_etags_json = NULL,
             walk_json = NULL, last_listing_at = NULL, last_full_verification_at = NULL,
             scope = excluded.scope
         WHERE scope IS NOT excluded.scope",
        params![key(kind), scope],
    )?;
    connection.execute(
        "UPDATE discovery_state SET listing_complete = 0 WHERE provider = ?1",
        [key(kind)],
    )?;
    connection.execute(
        "DELETE FROM remote_object_confirmations WHERE provider = ?1 AND scope <> ?2",
        params![key(kind), scope],
    )?;
    if changed {
        return retire_all(connection, kind);
    }
    Ok(0)
}

/// Persist the Dropbox cursor and the full-listing marker (`None` clears each).
/// Call it in the transaction that applied the cursor's page.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn save_cursor(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    cursor: Option<&str>,
    relist_marker: Option<&str>,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO discovery_state (provider, dropbox_cursor, relist_marker)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(provider) DO UPDATE SET
             dropbox_cursor = excluded.dropbox_cursor, relist_marker = excluded.relist_marker",
        params![key(kind), cursor, relist_marker],
    )?;
    Ok(())
}

/// Persist the WebDAV walk in progress: its marker and its state (a JSON object
/// owned by the caller).
///
/// # Errors
///
/// Returns the SQLite error, including a CHECK failure for invalid JSON.
pub(crate) fn save_walk(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    marker: &str,
    walk_json: &str,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO discovery_state (provider, relist_marker, walk_json) VALUES (?1, ?2, ?3)
         ON CONFLICT(provider) DO UPDATE SET
             relist_marker = excluded.relist_marker, walk_json = excluded.walk_json",
        params![key(kind), marker, walk_json],
    )?;
    Ok(())
}

/// Record the end of a complete WebDAV walk: the collection ETags that now stand
/// for fully listed subtrees, the time, and no walk in progress.
///
/// `verified` says the walk listed every collection itself (nothing was skipped
/// as unchanged, unreadable or unrecordable): only then does the time of the last
/// full verification advance, and that time is what limits how long the ETags are
/// trusted.
///
/// # Errors
///
/// Returns the SQLite error, including a CHECK failure for invalid JSON.
pub(crate) fn finish_walk(
    connection: &Transaction<'_>,
    kind: ProviderKind,
    collection_etags_json: &str,
    verified: bool,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO discovery_state
             (provider, collection_etags_json, last_listing_at, last_full_verification_at,
              relist_marker, walk_json)
         VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                 CASE WHEN ?3 THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END, NULL, NULL)
         ON CONFLICT(provider) DO UPDATE SET
             collection_etags_json = excluded.collection_etags_json,
             last_listing_at = excluded.last_listing_at,
             last_full_verification_at = CASE WHEN ?3 THEN excluded.last_full_verification_at
                                              ELSE last_full_verification_at END,
             relist_marker = NULL, walk_json = NULL",
        params![key(kind), collection_etags_json, verified],
    )?;
    Ok(())
}

/// Record the end of a complete Dropbox listing: the time, and no full listing in
/// progress.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn finish_listing(
    connection: &Transaction<'_>,
    kind: ProviderKind,
) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO discovery_state (provider, last_listing_at, relist_marker)
         VALUES (?1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL)
         ON CONFLICT(provider) DO UPDATE SET
             last_listing_at = excluded.last_listing_at, relist_marker = NULL",
        [key(kind)],
    )?;
    Ok(())
}

/// Record that the run that just ended listed everything. Call it only for a run
/// that reports a complete listing: until the next [`bind_scope`], a file that is
/// not listed may then be read as absent from the provider.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn mark_listing_complete(
    connection: &Transaction<'_>,
    kind: ProviderKind,
) -> rusqlite::Result<()> {
    connection.execute(
        "UPDATE discovery_state SET listing_complete = 1 WHERE provider = ?1",
        [key(kind)],
    )?;
    Ok(())
}

/// Forget the listing in progress (cursor, marker and walk) but keep the scope,
/// the collection ETags and the time of the last complete listing. The next run
/// starts a fresh full listing. Used when a bound stopped a listing in a way that
/// resuming from the same place could only repeat.
///
/// # Errors
///
/// Returns the SQLite error.
pub(crate) fn abandon_progress(
    connection: &Transaction<'_>,
    kind: ProviderKind,
) -> rusqlite::Result<()> {
    connection.execute(
        "UPDATE discovery_state
         SET dropbox_cursor = NULL, relist_marker = NULL, walk_json = NULL
         WHERE provider = ?1",
        [key(kind)],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const D: ProviderKind = ProviderKind::Dropbox;
    const W: ProviderKind = ProviderKind::Webdav;

    fn listed(path: &str, revision: Option<&str>) -> ListedFile {
        ListedFile {
            path: path.to_owned(),
            revision: revision.map(str::to_owned),
            size: 10,
            file_id: Some("id:1".to_owned()),
        }
    }

    fn rows(store: &RemoteFilesStore, kind: ProviderKind) -> Vec<(String, String, String)> {
        store
            .list(&ListQuery {
                kind,
                status: None,
                after_path: None,
                limit: 200,
            })
            .unwrap()
            .into_iter()
            .map(|row| (row.path, row.revision, row.status))
            .collect()
    }

    fn link(store: &RemoteFilesStore, path: &str, revision: &str) {
        store
            .connection()
            .execute(
                "UPDATE remote_files SET fingerprint = ?3, status = 'ready'
                 WHERE path = ?1 AND revision = ?2",
                params![path, revision, "f".repeat(64)],
            )
            .unwrap();
    }

    fn outbox_len(store: &RemoteFilesStore) -> i64 {
        store
            .connection()
            .query_row("SELECT COUNT(*) FROM sync_outbox", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn a_new_path_is_added_the_same_revision_is_unchanged_and_nothing_is_staged() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        let file = listed("A/b.epub", Some("r1"));
        assert_eq!(upsert_listed(&tx, D, &file, "m1").unwrap(), Upsert::Added);
        assert_eq!(
            upsert_listed(&tx, D, &file, "m2").unwrap(),
            Upsert::Unchanged
        );
        tx.commit().unwrap();
        assert_eq!(
            rows(&store, D),
            [("A/b.epub".into(), "r1".into(), "pending".into())]
        );
        assert!(rows(&store, W).is_empty(), "providers are separate");
        assert_eq!(outbox_len(&store), 0);
    }

    #[test]
    fn a_changed_revision_is_a_new_row_and_an_unlinked_old_one_is_retired() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        upsert_listed(&tx, D, &listed("a.epub", Some("r1")), "m1").unwrap();
        let outcome = upsert_listed(&tx, D, &listed("a.epub", Some("r2")), "m1").unwrap();
        tx.commit().unwrap();
        assert_eq!(outcome, Upsert::Changed);
        assert_eq!(
            rows(&store, D),
            [("a.epub".into(), "r2".into(), "pending".into())]
        );
    }

    #[test]
    fn a_changed_revision_keeps_a_linked_old_row_as_no_remote_copy() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        upsert_listed(&tx, D, &listed("a.epub", Some("r1")), "m1").unwrap();
        tx.commit().unwrap();
        link(&store, "a.epub", "r1");
        let tx = store.begin().unwrap();
        assert_eq!(
            upsert_listed(&tx, D, &listed("a.epub", Some("r2")), "m2").unwrap(),
            Upsert::Changed
        );
        tx.commit().unwrap();
        assert_eq!(
            rows(&store, D),
            [
                ("a.epub".into(), "r1".into(), "no-remote-copy".into()),
                ("a.epub".into(), "r2".into(), "pending".into())
            ]
        );
        let fingerprint: Option<String> = store
            .connection()
            .query_row(
                "SELECT fingerprint FROM remote_files WHERE revision='r1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(fingerprint, Some("f".repeat(64)), "the link survives");
    }

    #[test]
    fn a_file_without_a_strong_revision_is_unsupported_and_has_no_identity() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        upsert_listed(&tx, W, &listed("w.epub", None), "m1").unwrap();
        tx.commit().unwrap();
        assert_eq!(
            rows(&store, W),
            [("w.epub".into(), "".into(), "unsupported".into())]
        );
        assert_eq!(count_pending(store.connection(), W).unwrap(), 0);
    }

    #[test]
    fn unseen_rows_are_retired_by_the_disappearance_rule() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        for path in ["keep.epub", "gone.epub", "linked-gone.epub"] {
            upsert_listed(&tx, D, &listed(path, Some("r")), "old").unwrap();
        }
        upsert_listed(&tx, W, &listed("other.epub", Some("\"e\"")), "old").unwrap();
        tx.commit().unwrap();
        link(&store, "linked-gone.epub", "r");

        let tx = store.begin().unwrap();
        upsert_listed(&tx, D, &listed("keep.epub", Some("r")), "new").unwrap();
        assert_eq!(retire_unseen(&tx, D, "new").unwrap(), 2);
        tx.commit().unwrap();

        assert_eq!(
            rows(&store, D),
            [
                ("keep.epub".into(), "r".into(), "pending".into()),
                (
                    "linked-gone.epub".into(),
                    "r".into(),
                    "no-remote-copy".into()
                )
            ]
        );
        assert_eq!(rows(&store, W).len(), 1, "another provider is untouched");
        // Retiring again changes nothing: the kept row is already marked.
        let tx = store.begin().unwrap();
        assert_eq!(retire_unseen(&tx, D, "new").unwrap(), 0);
        tx.commit().unwrap();
        assert_eq!(count_epubs(store.connection(), D, None).unwrap(), 1);
    }

    #[test]
    fn the_bound_counts_distinct_live_paths_and_only_the_stamped_ones_when_sweeping() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        for path in ["a.epub", "b.epub", "c.epub", "d.epub"] {
            upsert_listed(&tx, D, &listed(path, Some("r")), "old").unwrap();
        }
        tx.commit().unwrap();
        link(&store, "d.epub", "r");
        let tx = store.begin().unwrap();
        retire_unseen(&tx, D, "x").unwrap();
        // d.epub is now no-remote-copy; list a (new revision) and e under "new".
        upsert_listed(&tx, D, &listed("e.epub", Some("r")), "new").unwrap();
        tx.commit().unwrap();
        assert_eq!(count_epubs(store.connection(), D, None).unwrap(), 1);
        let tx = store.begin().unwrap();
        for path in ["a.epub", "b.epub", "c.epub"] {
            upsert_listed(&tx, D, &listed(path, Some("r")), "old2").unwrap();
        }
        upsert_listed(&tx, D, &listed("a.epub", Some("r2")), "old2").unwrap();
        tx.commit().unwrap();
        assert_eq!(count_epubs(store.connection(), D, None).unwrap(), 4);
        assert_eq!(
            count_epubs(store.connection(), D, Some("old2")).unwrap(),
            3,
            "the row the sweep is about to retire (e.epub) does not count"
        );
        assert_eq!(count_epubs(store.connection(), D, Some("none")).unwrap(), 0);
    }

    #[test]
    fn a_strong_etag_turning_weak_keeps_the_linked_row_and_adds_only_the_unsupported_entry() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        upsert_listed(&tx, W, &listed("a.epub", Some("\"e1\"")), "m1").unwrap();
        upsert_listed(&tx, W, &listed("b.epub", Some("\"e2\"")), "m1").unwrap();
        tx.commit().unwrap();
        link(&store, "a.epub", "\"e1\"");

        let tx = store.begin().unwrap();
        upsert_listed(&tx, W, &listed("a.epub", None), "m2").unwrap();
        upsert_listed(&tx, W, &listed("b.epub", None), "m2").unwrap();
        assert_eq!(
            retire_unseen(&tx, W, "m2").unwrap(),
            0,
            "both paths were listed"
        );
        tx.commit().unwrap();

        assert_eq!(
            rows(&store, W),
            [
                ("a.epub".into(), "".into(), "unsupported".into()),
                ("a.epub".into(), "\"e1\"".into(), "ready".into()),
                ("b.epub".into(), "".into(), "unsupported".into()),
            ],
            "the linked row stays ready; the unlinked pending row is replaced"
        );
    }

    #[test]
    fn a_returning_remote_copy_restores_the_status() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        upsert_listed(&tx, D, &listed("a.epub", Some("r1")), "m1").unwrap();
        tx.commit().unwrap();
        link(&store, "a.epub", "r1");
        let tx = store.begin().unwrap();
        retire_unseen(&tx, D, "m2").unwrap();
        tx.commit().unwrap();
        assert_eq!(rows(&store, D)[0].2, "no-remote-copy");
        let tx = store.begin().unwrap();
        upsert_listed(&tx, D, &listed("a.epub", Some("r1")), "m3").unwrap();
        tx.commit().unwrap();
        assert_eq!(rows(&store, D)[0].2, "ready");
    }

    #[test]
    fn touching_a_subtree_protects_only_its_own_rows() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        for path in [
            "a/x.epub",
            "a/b/y.epub",
            "a_/z.epub",
            "ab/w.epub",
            "a%/v.epub",
        ] {
            upsert_listed(&tx, W, &listed(path, Some("\"e\"")), "old").unwrap();
        }
        touch_subtree(&tx, W, "a", "new").unwrap();
        assert_eq!(retire_unseen(&tx, W, "new").unwrap(), 3);
        tx.commit().unwrap();
        assert_eq!(
            rows(&store, W)
                .into_iter()
                .map(|row| row.0)
                .collect::<Vec<_>>(),
            ["a/b/y.epub", "a/x.epub"]
        );
    }

    #[test]
    fn a_deleted_path_or_folder_is_retired_ignoring_ascii_case() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        for path in [
            "Dir/a.epub",
            "Dir/Sub/b.epub",
            "Directory/c.epub",
            "dir.epub",
        ] {
            upsert_listed(&tx, D, &listed(path, Some("r")), "m").unwrap();
        }
        assert_eq!(retire_paths(&tx, D, &["dir".to_owned()]).unwrap(), 2);
        assert_eq!(retire_paths(&tx, D, &["dir.epub".to_owned()]).unwrap(), 1);
        tx.commit().unwrap();
        assert_eq!(
            rows(&store, D),
            [("Directory/c.epub".into(), "r".into(), "pending".into())]
        );
    }

    #[test]
    fn state_round_trips_and_an_uncommitted_page_leaves_no_cursor() {
        let mut store = RemoteFilesStore::memory();
        assert_eq!(
            load_state(store.connection(), D).unwrap(),
            DiscoveryState::default()
        );
        let tx = store.begin().unwrap();
        upsert_listed(&tx, D, &listed("a.epub", Some("r")), "m").unwrap();
        save_cursor(&tx, D, Some("cursor-1"), Some("m")).unwrap();
        drop(tx);
        assert!(rows(&store, D).is_empty(), "the rows rolled back");
        assert_eq!(load_state(store.connection(), D).unwrap().cursor, None);

        let tx = store.begin().unwrap();
        upsert_listed(&tx, D, &listed("a.epub", Some("r")), "m").unwrap();
        save_cursor(&tx, D, Some("cursor-1"), Some("m")).unwrap();
        finish_walk(&tx, W, "{\"a\":\"\\\"1\\\"\"}", true).unwrap();
        tx.commit().unwrap();
        let state = load_state(store.connection(), D).unwrap();
        assert_eq!(state.cursor.as_deref(), Some("cursor-1"));
        assert_eq!(state.relist_marker.as_deref(), Some("m"));
        let dav = load_state(store.connection(), W).unwrap();
        assert!(dav.collection_etags_json.is_some() && dav.cursor.is_none());

        let tx = store.begin().unwrap();
        finish_listing(&tx, D).unwrap();
        save_cursor(&tx, D, Some("cursor-2"), None).unwrap();
        tx.commit().unwrap();
        let state = load_state(store.connection(), D).unwrap();
        assert_eq!(
            (state.cursor.as_deref(), state.relist_marker),
            (Some("cursor-2"), None)
        );
        let at: Option<String> = store
            .connection()
            .query_row(
                "SELECT last_listing_at FROM discovery_state WHERE provider='dropbox'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(at.is_some());
    }

    #[test]
    fn progress_belongs_to_one_scope_and_a_different_one_discards_it() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        bind_scope(&tx, D, "scope-a").unwrap();
        save_cursor(&tx, D, Some("cursor"), Some("marker")).unwrap();
        save_walk(&tx, D, "marker", "{\"queue\":[]}").unwrap();
        finish_walk(&tx, D, "{}", true).unwrap();
        save_walk(&tx, D, "marker2", "{\"queue\":[]}").unwrap();
        tx.commit().unwrap();
        let tx = store.begin().unwrap();
        bind_scope(&tx, D, "scope-a").unwrap();
        tx.commit().unwrap();
        let kept = load_state(store.connection(), D).unwrap();
        assert_eq!(kept.scope.as_deref(), Some("scope-a"));
        assert_eq!(kept.cursor.as_deref(), Some("cursor"));
        assert_eq!(kept.relist_marker.as_deref(), Some("marker2"));
        assert!(kept.walk_json.is_some() && kept.collection_etags_json.is_some());
        assert!(kept
            .verification_age_days
            .is_some_and(|days| (0.0..1.0).contains(&days)));

        let tx = store.begin().unwrap();
        bind_scope(&tx, D, "scope-b").unwrap();
        tx.commit().unwrap();
        let reset = load_state(store.connection(), D).unwrap();
        assert_eq!(
            reset,
            DiscoveryState {
                scope: Some("scope-b".to_owned()),
                ..DiscoveryState::default()
            }
        );
        assert_eq!(
            load_state(store.connection(), W).unwrap(),
            DiscoveryState::default(),
            "another provider is untouched"
        );
    }

    #[test]
    fn abandoning_a_listing_keeps_the_scope_the_etags_and_the_last_listing_time() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        bind_scope(&tx, W, "s").unwrap();
        finish_walk(&tx, W, "{\"a\":\"x\"}", true).unwrap();
        save_walk(&tx, W, "m", "{}").unwrap();
        abandon_progress(&tx, W).unwrap();
        tx.commit().unwrap();
        let state = load_state(store.connection(), W).unwrap();
        assert_eq!(
            (state.relist_marker, state.walk_json, state.cursor),
            (None, None, None)
        );
        assert_eq!(state.scope.as_deref(), Some("s"));
        assert!(state.collection_etags_json.is_some() && state.verification_age_days.is_some());
    }

    #[test]
    fn markers_differ_even_when_taken_together() {
        let store = RemoteFilesStore::memory();
        let first = new_marker(store.connection()).unwrap();
        let second = new_marker(store.connection()).unwrap();
        assert_ne!(first, second);
    }

    #[test]
    fn listing_pages_by_path_never_split_a_path_and_filter_by_status() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        for path in ["a.epub", "b.epub", "c.epub", "d.epub"] {
            upsert_listed(&tx, D, &listed(path, Some("r1")), "m").unwrap();
        }
        tx.commit().unwrap();
        link(&store, "b.epub", "r1");
        // A second, retired revision of b makes b a two-row path.
        store
            .connection()
            .execute(
                "INSERT INTO remote_files(provider,path,revision,size,status,fingerprint,seen_at)
                 VALUES ('dropbox','b.epub','r0',1,'no-remote-copy',?1,'m')",
                [&"e".repeat(64)],
            )
            .unwrap();
        let page = |after: Option<&str>, status: Option<&str>, limit| {
            store
                .list(&ListQuery {
                    kind: D,
                    status,
                    after_path: after,
                    limit,
                })
                .unwrap()
                .into_iter()
                .map(|row| format!("{}@{}", row.path, row.revision))
                .collect::<Vec<_>>()
        };
        assert_eq!(page(None, None, 2), ["a.epub@r1", "b.epub@r0", "b.epub@r1"]);
        assert_eq!(page(Some("b.epub"), None, 2), ["c.epub@r1", "d.epub@r1"]);
        assert_eq!(page(Some("d.epub"), None, 2), Vec::<String>::new());
        assert_eq!(page(None, Some("ready"), 5), ["b.epub@r1"]);
        assert_eq!(page(None, Some("no-remote-copy"), 1), ["b.epub@r0"]);
        let fingerprint = store
            .list(&ListQuery {
                kind: D,
                status: Some("ready"),
                after_path: None,
                limit: 1,
            })
            .unwrap();
        let wire = serde_json::to_value(&fingerprint[0]).unwrap();
        assert_eq!(wire["fingerprint"], "f".repeat(64));
        let unlinked = serde_json::to_value(
            &store
                .list(&ListQuery {
                    kind: D,
                    status: Some("pending"),
                    after_path: None,
                    limit: 1,
                })
                .unwrap()[0],
        )
        .unwrap();
        assert!(unlinked.get("fingerprint").is_none(), "absent, not null");
    }

    #[test]
    fn non_ascii_deletions_match_where_sqlite_lower_would_miss() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        for path in [
            "ÉDITION/a.epub",
            "Édition.epub",
            "ΟΔΟΣ/b.epub",
            "ΟΔΟΣ.epub",
            "ΣΊΣΥΦΟΣ.epub",
            "Straße.epub",
            "keep/c.epub",
        ] {
            upsert_listed(&tx, D, &listed(path, Some("r")), "m").unwrap();
        }
        // Dropbox hands over its own lower-casing: with a final sigma, or without.
        let deleted = [
            "édition".to_owned(),
            "οδος".to_owned(),
            "οδοσ.epub".to_owned(),
            "σίσυφος.epub".to_owned(),
            "straße.epub".to_owned(),
        ];
        assert_eq!(retire_paths(&tx, D, &deleted).unwrap(), 5);
        tx.commit().unwrap();
        assert_eq!(
            rows(&store, D),
            [
                ("keep/c.epub".into(), "r".into(), "pending".into()),
                ("Édition.epub".into(), "r".into(), "pending".into())
            ],
            "a file named like the folder but with an extension is another path"
        );
        assert_eq!(fold_case("ΟΔΟΣ"), fold_case("οδος"));
        assert_eq!(fold_case("ÉDITION"), "édition");
    }

    #[test]
    fn a_linked_row_under_a_deleted_non_ascii_folder_is_kept_without_remote_copy() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        upsert_listed(&tx, D, &listed("Ünï/a.epub", Some("r1")), "m").unwrap();
        upsert_listed(&tx, D, &listed("Ünï/b.epub", Some("r2")), "m").unwrap();
        tx.commit().unwrap();
        link(&store, "Ünï/a.epub", "r1");
        let tx = store.begin().unwrap();
        assert_eq!(retire_paths(&tx, D, &["ünï".to_owned()]).unwrap(), 2);
        tx.commit().unwrap();
        assert_eq!(
            rows(&store, D),
            [("Ünï/a.epub".into(), "r1".into(), "no-remote-copy".into())]
        );
    }

    #[test]
    fn retiring_everything_follows_the_same_rule_and_spares_the_other_provider() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        upsert_listed(&tx, D, &listed("a.epub", Some("r1")), "m").unwrap();
        upsert_listed(&tx, D, &listed("b.epub", Some("r2")), "m").unwrap();
        upsert_listed(&tx, W, &listed("w.epub", Some("\"e\"")), "m").unwrap();
        tx.commit().unwrap();
        link(&store, "a.epub", "r1");
        let tx = store.begin().unwrap();
        assert_eq!(retire_all(&tx, D).unwrap(), 2);
        tx.commit().unwrap();
        assert_eq!(
            rows(&store, D),
            [("a.epub".into(), "r1".into(), "no-remote-copy".into())]
        );
        assert_eq!(rows(&store, W).len(), 1);
    }

    #[test]
    fn only_a_verified_walk_advances_the_verification_time() {
        let mut store = RemoteFilesStore::memory();
        let at = |store: &RemoteFilesStore| -> Option<String> {
            store
                .connection()
                .query_row(
                    "SELECT last_full_verification_at FROM discovery_state WHERE provider='webdav'",
                    [],
                    |row| row.get(0),
                )
                .unwrap()
        };
        let tx = store.begin().unwrap();
        finish_walk(&tx, W, "{}", false).unwrap();
        tx.commit().unwrap();
        assert_eq!(
            at(&store),
            None,
            "an unverified first walk never verified anything"
        );
        assert_eq!(
            load_state(store.connection(), W)
                .unwrap()
                .verification_age_days,
            None
        );

        store
            .connection()
            .execute(
                "UPDATE discovery_state SET last_full_verification_at =
                     strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 days')",
                [],
            )
            .unwrap();
        let before = at(&store);
        let tx = store.begin().unwrap();
        finish_walk(&tx, W, "{}", false).unwrap();
        tx.commit().unwrap();
        assert_eq!(at(&store), before, "a walk that skipped keeps the old time");
        let age = load_state(store.connection(), W)
            .unwrap()
            .verification_age_days
            .unwrap();
        assert!((2.9..3.1).contains(&age), "{age}");

        let tx = store.begin().unwrap();
        finish_walk(&tx, W, "{}", true).unwrap();
        tx.commit().unwrap();
        assert_ne!(at(&store), before);
        let age = load_state(store.connection(), W)
            .unwrap()
            .verification_age_days
            .unwrap();
        assert!((0.0..0.1).contains(&age), "{age}");
    }

    #[test]
    fn touching_a_path_protects_that_exact_row_too() {
        let mut store = RemoteFilesStore::memory();
        let tx = store.begin().unwrap();
        upsert_listed(&tx, W, &listed("A/x.epub", Some("\"1\"")), "old").unwrap();
        upsert_listed(&tx, W, &listed("A/x.epub.bak.epub", Some("\"2\"")), "old").unwrap();
        touch_subtree(&tx, W, "A/x.epub", "new").unwrap();
        assert_eq!(retire_unseen(&tx, W, "new").unwrap(), 1);
        tx.commit().unwrap();
        assert_eq!(
            rows(&store, W),
            [("A/x.epub".into(), "\"1\"".into(), "pending".into())]
        );
    }

    fn put(
        store: &mut RemoteFilesStore,
        kind: ProviderKind,
        path: &str,
        revision: &str,
        size: i64,
    ) {
        let transaction = store.begin().unwrap();
        let file = ListedFile {
            path: path.to_owned(),
            revision: Some(revision.to_owned()),
            size,
            file_id: None,
        };
        upsert_listed(&transaction, kind, &file, "m").unwrap();
        transaction.commit().unwrap();
    }

    #[test]
    fn find_readable_answers_only_for_a_listed_pending_or_ready_revision() {
        let mut store = RemoteFilesStore::memory();
        let kind = ProviderKind::Dropbox;
        put(&mut store, kind, "a.epub", "r1", 7);
        put(&mut store, kind, "b.epub", "r1", 8);
        put(&mut store, kind, "c.epub", "r1", 9);
        for (path, status) in [("b.epub", "ready"), ("c.epub", "failed")] {
            store
                .connection()
                .execute(
                    "UPDATE remote_files SET status = ?2 WHERE path = ?1",
                    [path, status],
                )
                .unwrap();
        }
        let transaction = store.begin().unwrap();
        let weak = ListedFile {
            path: "weak.epub".to_owned(),
            revision: None,
            size: 1,
            file_id: None,
        };
        upsert_listed(&transaction, kind, &weak, "m").unwrap();
        bind_scope(&transaction, kind, "s").unwrap();
        bind_scope(&transaction, ProviderKind::Webdav, "s").unwrap();
        transaction.commit().unwrap();
        let find = |kind, path, revision| {
            find_readable(store.connection(), kind, "s", path, revision).unwrap()
        };
        assert_eq!(find(kind, "a.epub", "r1"), Readable::File { size: 7 });
        assert_eq!(find(kind, "b.epub", "r1"), Readable::File { size: 8 });
        // A failed row is readable: reading it is the retry.
        assert_eq!(find(kind, "c.epub", "r1"), Readable::File { size: 9 });
        assert_eq!(find(kind, "a.epub", "r2"), Readable::RevisionChanged);
        assert_eq!(find(kind, "zzz.epub", "r1"), Readable::Unlisted);
        assert_eq!(
            find(ProviderKind::Webdav, "a.epub", "r1"),
            Readable::Unlisted
        );
        // A file that was listed without an identity is not "another revision" of anything.
        assert_eq!(find(kind, "weak.epub", "r1"), Readable::Unlisted);
        assert_eq!(find(kind, "weak.epub", ""), Readable::Unlisted);
        // A revision the provider dropped is not offered, nor does it count as listed.
        store
            .connection()
            .execute(
                "UPDATE remote_files SET status = 'no-remote-copy' WHERE path = 'a.epub'",
                [],
            )
            .unwrap();
        assert_eq!(find(kind, "a.epub", "r1"), Readable::Unlisted);
        assert_eq!(find(kind, "a.epub", "r2"), Readable::Unlisted);
    }

    #[test]
    fn a_scope_change_retires_the_old_listing_and_nothing_stays_readable_or_recordable() {
        let mut store = RemoteFilesStore::memory();
        let kind = ProviderKind::Dropbox;
        let tx = store.begin().unwrap();
        assert_eq!(
            bind_scope(&tx, kind, "scope-a").unwrap(),
            0,
            "the first binding retires nothing"
        );
        tx.commit().unwrap();
        put(&mut store, kind, "a.epub", "r1", 7);
        put(&mut store, kind, "linked.epub", "r1", 8);
        store
            .connection()
            .execute(
                "UPDATE remote_files SET fingerprint = ?1 WHERE path = 'linked.epub'",
                [&"f".repeat(64)],
            )
            .unwrap();
        let tx = store.begin().unwrap();
        for path in ["a.epub", "linked.epub"] {
            assert_eq!(
                record_metadata(
                    &tx,
                    kind,
                    "scope-a",
                    path,
                    "r1",
                    "ready",
                    Some("{}"),
                    Some(("image/png", &[1, 2]))
                )
                .unwrap(),
                Recorded::Stored
            );
        }
        tx.commit().unwrap();
        let thumbnails = |store: &RemoteFilesStore| -> i64 {
            store
                .connection()
                .query_row("SELECT COUNT(*) FROM remote_thumbnails", [], |row| {
                    row.get(0)
                })
                .unwrap()
        };
        assert_eq!(thumbnails(&store), 2);
        let readable = |store: &RemoteFilesStore, scope| {
            find_readable(store.connection(), kind, scope, "a.epub", "r1").unwrap()
        };
        assert_eq!(readable(&store, "scope-a"), Readable::File { size: 7 });

        // The same scope again changes nothing; another one retires the provider's rows.
        let tx = store.begin().unwrap();
        assert_eq!(bind_scope(&tx, kind, "scope-a").unwrap(), 0);
        assert_eq!(bind_scope(&tx, kind, "scope-b").unwrap(), 2);
        tx.commit().unwrap();

        assert_eq!(
            rows(&store, kind),
            vec![(
                "linked.epub".to_owned(),
                "r1".to_owned(),
                "no-remote-copy".to_owned()
            )],
            "unlinked rows are deleted, linked ones are kept without a remote copy"
        );
        assert_eq!(thumbnails(&store), 0, "thumbnails follow their rows");
        for scope in ["scope-a", "scope-b"] {
            assert_eq!(readable(&store, scope), Readable::Unlisted, "{scope}");
        }
        // And a stale caller of the old scope cannot record into what is listed next.
        put(&mut store, kind, "a.epub", "r1", 7);
        assert_eq!(readable(&store, "scope-b"), Readable::File { size: 7 });
        assert_eq!(readable(&store, "scope-a"), Readable::Unlisted);
        let tx = store.begin().unwrap();
        assert_eq!(
            record_metadata(
                &tx,
                kind,
                "scope-a",
                "a.epub",
                "r1",
                "ready",
                Some("{}"),
                None
            )
            .unwrap(),
            Recorded::NotRecordable
        );
        assert_eq!(
            record_metadata(
                &tx,
                kind,
                "scope-b",
                "a.epub",
                "r1",
                "ready",
                Some("{}"),
                None
            )
            .unwrap(),
            Recorded::Stored
        );
        tx.commit().unwrap();
        assert_eq!(outbox_len(&store), 0);
    }

    #[test]
    fn a_zero_byte_or_oversize_epub_is_listed_as_unsupported_never_pending() {
        let mut store = RemoteFilesStore::memory();
        let kind = ProviderKind::Dropbox;
        let limit = i64::try_from(MAX_PUBLICATION_BYTES).unwrap();
        for (path, size) in [
            ("zero.epub", 0),
            ("one.epub", 1),
            ("max.epub", limit),
            ("over.epub", limit + 1),
        ] {
            put(&mut store, kind, path, "r1", size);
        }
        assert_eq!(
            rows(&store, kind)
                .into_iter()
                .map(|row| (row.0, row.2))
                .collect::<Vec<_>>(),
            vec![
                ("max.epub".to_owned(), "pending".to_owned()),
                ("one.epub".to_owned(), "pending".to_owned()),
                ("over.epub".to_owned(), "unsupported".to_owned()),
                ("zero.epub".to_owned(), "unsupported".to_owned()),
            ]
        );
        assert_eq!(count_pending(store.connection(), kind).unwrap(), 2);
        // A size that changes under the same revision is judged again while pending.
        put(&mut store, kind, "one.epub", "r1", 0);
        assert_eq!(count_pending(store.connection(), kind).unwrap(), 1);
    }

    #[test]
    fn retiring_one_revision_follows_the_rule_of_a_vanished_file_and_spares_the_rest() {
        let mut store = RemoteFilesStore::memory();
        let kind = ProviderKind::Webdav;
        put(&mut store, kind, "a.epub", "\"e1\"", 1);
        put(&mut store, kind, "b.epub", "\"e1\"", 1);
        put(&mut store, kind, "c.epub", "\"e1\"", 1);
        store
            .connection()
            .execute(
                "UPDATE remote_files SET fingerprint = ?1 WHERE path = 'b.epub'",
                [&"f".repeat(64)],
            )
            .unwrap();
        let transaction = store.begin().unwrap();
        assert!(retire_revision(&transaction, kind, "a.epub", "\"e1\"").unwrap());
        assert!(retire_revision(&transaction, kind, "b.epub", "\"e1\"").unwrap());
        assert!(!retire_revision(&transaction, kind, "a.epub", "\"e1\"").unwrap());
        assert!(!retire_revision(&transaction, kind, "c.epub", "\"other\"").unwrap());
        transaction.commit().unwrap();
        assert_eq!(
            rows(&store, kind),
            vec![
                (
                    "b.epub".to_owned(),
                    "\"e1\"".to_owned(),
                    "no-remote-copy".to_owned()
                ),
                (
                    "c.epub".to_owned(),
                    "\"e1\"".to_owned(),
                    "pending".to_owned()
                ),
            ]
        );
    }

    #[test]
    fn range_support_is_per_provider_and_survives_a_change_of_scope() {
        let mut store = RemoteFilesStore::memory();
        let load =
            |store: &RemoteFilesStore, kind| load_range_support(store.connection(), kind).unwrap();
        assert_eq!(load(&store, ProviderKind::Webdav), None);

        record_range_support(store.connection(), ProviderKind::Webdav, Some(true)).unwrap();
        assert_eq!(load(&store, ProviderKind::Webdav), Some(true));
        assert_eq!(load(&store, ProviderKind::Dropbox), None);
        record_range_support(store.connection(), ProviderKind::Webdav, Some(false)).unwrap();
        assert_eq!(load(&store, ProviderKind::Webdav), Some(false));

        // The listing's own progress rewrites its row around the answer, and a new
        // scope discards that progress: the answer belongs to the probe, not to it.
        let transaction = store.begin().unwrap();
        bind_scope(&transaction, ProviderKind::Webdav, "scope-1").unwrap();
        save_walk(&transaction, ProviderKind::Webdav, "m", "{}").unwrap();
        finish_walk(&transaction, ProviderKind::Webdav, "{}", true).unwrap();
        bind_scope(&transaction, ProviderKind::Webdav, "scope-2").unwrap();
        abandon_progress(&transaction, ProviderKind::Webdav).unwrap();
        transaction.commit().unwrap();
        assert_eq!(load(&store, ProviderKind::Webdav), Some(false));
        assert_eq!(
            load_state(store.connection(), ProviderKind::Webdav)
                .unwrap()
                .scope,
            Some("scope-2".to_owned())
        );
        assert_eq!(outbox_len(&store), 0);
    }

    #[test]
    fn binding_a_scope_drops_the_confirmations_of_other_scopes_only() {
        let mut store = RemoteFilesStore::memory();
        let (a, b) = ("a".repeat(64), "b".repeat(64));
        for scope in [&a, &b] {
            store
                .connection()
                .execute(
                    "INSERT INTO remote_object_confirmations VALUES ('dropbox', ?1, ?2, 't')",
                    params![scope, "c".repeat(64)],
                )
                .unwrap();
        }
        let tx = store.begin().unwrap();
        bind_scope(&tx, D, &b).unwrap();
        tx.commit().unwrap();

        let kept: Vec<String> = store
            .connection()
            .prepare("SELECT scope FROM remote_object_confirmations")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(kept, [b]);
    }
}
