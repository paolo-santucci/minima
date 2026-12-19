// SPDX-License-Identifier: MPL-2.0
//! Linking a listed remote file to a catalog book (LIB-002, spec §6.1 and §7).
//!
//! After a discovered file was downloaded (`download_remote_file`), the WebView names
//! the SHA-256 it got. This module's one job is to decide whether the
//! `remote_files` row may carry that hash as its `fingerprint`: the row must be a
//! listed, linkable file of the approved scope at exactly the revision that was
//! downloaded, the hash must be the one native itself computed over that download
//! and recorded on the row (`downloaded_sha256`), and a live catalog book must have
//! that SHA-256 for its id. The WebView therefore cannot link a file to a hash native
//! never saw; a revision that was never downloaded, or that changed since (a
//! different row), cannot be linked. The rules
//! and the SQL are in [`crate::remote_files_store::link_fingerprint`]; here are the
//! request checks, the transaction and the IPC command.
//!
//! Linking writes one device-local column. It creates no book, stages nothing to the
//! outbox, moves no bytes and holds no reader lease: the book already exists (the
//! journal layer creates it and publishes its `sources`), and the `remote_files`
//! row is not something a reader sees. A SHA-256 with no live catalog book is the
//! ordinary reply `{ "status": "no-catalog-book" }`, not an error, so that the caller
//! can create the book first and link again; `not-downloaded` and `hash-mismatch`
//! are replies of the same kind. Nothing calls this command yet.

use crate::ipc_support::{require_trusted, storage};
use crate::materialization_store::is_fingerprint;
use crate::remote_discovery::{validate_identity, SharedStore};
use crate::remote_discovery_commands::RemoteDiscovery;
use crate::remote_files_store::{link_fingerprint, Linked};
use crate::sync_http::{SyncError, SyncErrorCode, SyncRequestState};
use crate::sync_provider::ProviderKind;
use serde::Serialize;
use std::sync::{Arc, PoisonError};
use tauri::async_runtime::spawn_blocking;

/// The reply of `link_remote_file`: the outcomes a caller acts on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub(crate) enum LinkReply {
    Linked,
    /// The row already carried this SHA-256; a retry is a no-op.
    AlreadyLinked,
    /// No live catalog book has this SHA-256; nothing was written.
    NoCatalogBook,
    /// Native never downloaded this revision, so there is nothing to attest.
    NotDownloaded,
    /// The hash is not the one native computed over this revision's download.
    HashMismatch,
}

/// One link request as the WebView reports it.
#[derive(Debug)]
pub(crate) struct LinkRequest<'a> {
    pub(crate) kind: ProviderKind,
    /// The approved scope; a row of a listing made under another one is not linked.
    pub(crate) scope: &'a str,
    pub(crate) path: &'a str,
    pub(crate) revision: &'a str,
    /// Lowercase hexadecimal SHA-256, the book id.
    pub(crate) sha256: &'a str,
}

/// Validate and apply one link.
///
/// # Errors
///
/// `invalid-remote-path` or `invalid-request` for a malformed path, revision or
/// SHA-256 (the reply `not-downloaded` or `hash-mismatch` when the hash is well
/// formed but not the one native computed over this revision's download), a row of another scope or without identity (`unsupported`), a row
/// already linked to a different SHA-256, or a stored book whose size is not the
/// listed one; `revision-changed` when the path is now listed under another
/// revision; `remote-file-gone` when no such row exists or it has no remote copy;
/// `storage-error`. Nothing is written on an error or on `no-catalog-book`.
pub(crate) async fn link(
    store: &SharedStore,
    request: &LinkRequest<'_>,
) -> Result<LinkReply, SyncError> {
    validate_identity(request.kind, request.path, request.revision)?;
    let hex = request.sha256;
    if !is_fingerprint(hex) {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    let store = Arc::clone(store);
    let (kind, scope, path, revision, sha256) = (
        request.kind,
        request.scope.to_owned(),
        request.path.to_owned(),
        request.revision.to_owned(),
        hex.to_owned(),
    );
    let linked = spawn_blocking(move || {
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin()?;
        let linked = link_fingerprint(&transaction, kind, &scope, &path, &revision, &sha256)?;
        if linked == Linked::Linked {
            transaction.commit()?;
        }
        Ok::<_, rusqlite::Error>(linked)
    })
    .await
    .map_err(storage)?
    .map_err(storage)?;
    match linked {
        Linked::Linked => Ok(LinkReply::Linked),
        Linked::AlreadyLinked => Ok(LinkReply::AlreadyLinked),
        Linked::NoCatalogBook => Ok(LinkReply::NoCatalogBook),
        Linked::NotDownloaded => Ok(LinkReply::NotDownloaded),
        Linked::HashMismatch => Ok(LinkReply::HashMismatch),
        Linked::RevisionChanged => Err(SyncError::new(SyncErrorCode::RevisionChanged)),
        Linked::Gone => Err(SyncError::new(SyncErrorCode::RemoteFileGone)),
        Linked::NotLinkable => Err(SyncError::new(SyncErrorCode::InvalidRequest)),
    }
}

/// Link a listed remote file, downloaded and hashed by the caller, to the catalog
/// book with that SHA-256. It takes the same `kind`, `session` and `destination`
/// as the reads and passes the same gates; the row must belong to the listing of
/// the folder the caller is approved for now. Nothing is synchronized and no
/// provider request is made. Nothing calls this command yet.
///
/// # Errors
///
/// See [`link`]; plus `caller-authorization-rejected` for an untrusted window and
/// the gate codes in their order.
#[tauri::command]
pub(crate) async fn link_remote_file<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    kind: ProviderKind,
    session: u64,
    destination: String,
    path: String,
    revision: String,
    sha256: String,
    requests: tauri::State<'_, SyncRequestState>,
    discovery: tauri::State<'_, RemoteDiscovery>,
) -> Result<LinkReply, SyncError> {
    require_trusted(&webview)?;
    let scope = requests.approved_scope(kind, session, &destination)?;
    let request = LinkRequest {
        kind,
        scope: &scope,
        path: &path,
        revision: &revision,
        sha256: &sha256,
    };
    link(&discovery.store(), &request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_files_store::{
        record_download_hash, upsert_listed, ListedFile, RemoteFilesStore,
    };
    use std::sync::Mutex;
    use tauri::async_runtime::block_on;

    const SCOPE: &str = "scope-a";
    const BOOK: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    /// A listing of 10-byte files under `SCOPE`, and a catalog holding `BOOK` with its
    /// 10 bytes stored and `OTHER` removed.
    fn fixture() -> SharedStore {
        let mut store = RemoteFilesStore::memory();
        let transaction = store.begin().unwrap();
        for (path, revision) in [
            ("A/b.epub", Some("r1")),
            ("A/copy.epub", Some("r1")),
            ("weak.epub", None),
            ("gone.epub", Some("r4")),
            ("fresh.epub", Some("r1")),
        ] {
            let file = ListedFile {
                path: path.to_owned(),
                revision: revision.map(str::to_owned),
                size: 10,
                file_id: None,
            };
            upsert_listed(&transaction, ProviderKind::Dropbox, &file, "m").unwrap();
        }
        transaction.commit().unwrap();
        let connection = store.connection();
        connection
            .execute(
                "UPDATE remote_files SET status = 'no-remote-copy' WHERE path = 'gone.epub'",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO discovery_state (provider, scope) VALUES ('dropbox', ?1), ('webdav', ?1)",
                [SCOPE],
            )
            .unwrap();
        for (id, removed) in [(BOOK, 0), (OTHER, 1)] {
            connection
                .execute(
                    "INSERT INTO books (id, title, author, filename, removed)
                     VALUES (?1, 't', 'a', 'f.epub', ?2)",
                    rusqlite::params![id, removed],
                )
                .unwrap();
        }
        connection
            .execute(
                "INSERT INTO publication_content (book_id, generation, status, origin, byte_length, data)
                 VALUES (?1, 1, 'present', 'download', 10, zeroblob(10))",
                [BOOK],
            )
            .unwrap();
        let store = Arc::new(Mutex::new(store));
        // Native downloaded both copies of the book.
        for path in ["A/b.epub", "A/copy.epub"] {
            assert!(attest(&store, SCOPE, path, "r1", BOOK));
        }
        store
    }

    /// What `download_remote_file` does after a download: record native's own hash.
    fn attest(store: &SharedStore, scope: &str, path: &str, revision: &str, sha256: &str) -> bool {
        let mut guard = store.lock().unwrap();
        let transaction = guard.begin().unwrap();
        let recorded = record_download_hash(
            &transaction,
            ProviderKind::Dropbox,
            scope,
            path,
            revision,
            sha256,
        )
        .unwrap();
        transaction.commit().unwrap();
        recorded
    }

    fn attempt(
        store: &SharedStore,
        path: &str,
        revision: &str,
        sha256: &str,
    ) -> Result<LinkReply, SyncError> {
        attempt_in(store, SCOPE, path, revision, sha256)
    }

    fn attempt_in(
        store: &SharedStore,
        scope: &str,
        path: &str,
        revision: &str,
        sha256: &str,
    ) -> Result<LinkReply, SyncError> {
        block_on(link(
            store,
            &LinkRequest {
                kind: ProviderKind::Dropbox,
                scope,
                path,
                revision,
                sha256,
            },
        ))
    }

    fn code(result: Result<LinkReply, SyncError>) -> SyncErrorCode {
        result.expect_err("a refusal").code
    }

    fn fingerprint(store: &SharedStore, path: &str) -> Option<String> {
        store
            .lock()
            .unwrap()
            .connection()
            .query_row(
                "SELECT fingerprint FROM remote_files WHERE path = ?1",
                [path],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn count(store: &SharedStore, table: &str) -> i64 {
        store
            .lock()
            .unwrap()
            .connection()
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    #[test]
    fn a_listed_file_is_linked_to_the_catalog_book_and_nothing_else_changes() {
        let store = fixture();
        let (books, staged) = (count(&store, "books"), count(&store, "sync_outbox"));
        assert_eq!(
            attempt(&store, "A/b.epub", "r1", BOOK),
            Ok(LinkReply::Linked)
        );
        assert_eq!(fingerprint(&store, "A/b.epub").as_deref(), Some(BOOK));
        assert_eq!(count(&store, "books"), books, "no book is created");
        assert_eq!(count(&store, "sync_outbox"), staged, "nothing is staged");
        let status: String = store
            .lock()
            .unwrap()
            .connection()
            .query_row(
                "SELECT status FROM remote_files WHERE path = 'A/b.epub'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            status, "pending",
            "extraction state is not linking's business"
        );
    }

    #[test]
    fn linking_again_is_a_no_op_and_another_path_may_carry_the_same_book() {
        let store = fixture();
        assert_eq!(
            attempt(&store, "A/b.epub", "r1", BOOK),
            Ok(LinkReply::Linked)
        );
        assert_eq!(
            attempt(&store, "A/b.epub", "r1", BOOK),
            Ok(LinkReply::AlreadyLinked)
        );
        assert_eq!(
            attempt(&store, "A/copy.epub", "r1", BOOK),
            Ok(LinkReply::Linked)
        );
        assert_eq!(fingerprint(&store, "A/copy.epub").as_deref(), Some(BOOK));
    }

    #[test]
    fn a_row_linked_to_another_hash_is_never_relinked() {
        let store = fixture();
        attempt(&store, "A/b.epub", "r1", BOOK).unwrap();
        let second = "c".repeat(64);
        store
            .lock()
            .unwrap()
            .connection()
            .execute(
                "INSERT INTO books (id, title, author, filename) VALUES (?1, 't', 'a', 'f')",
                [&second],
            )
            .unwrap();
        assert_eq!(
            code(attempt(&store, "A/b.epub", "r1", &second)),
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(fingerprint(&store, "A/b.epub").as_deref(), Some(BOOK));
    }

    #[test]
    fn a_hash_with_no_live_catalog_book_is_an_outcome_that_writes_nothing() {
        let store = fixture();
        let unknown = "d".repeat(64);
        assert!(attest(&store, SCOPE, "A/b.epub", "r1", &unknown));
        assert_eq!(
            attempt(&store, "A/b.epub", "r1", &unknown),
            Ok(LinkReply::NoCatalogBook)
        );
        assert!(attest(&store, SCOPE, "A/b.epub", "r1", OTHER));
        assert_eq!(
            attempt(&store, "A/b.epub", "r1", OTHER),
            Ok(LinkReply::NoCatalogBook)
        );
        assert_eq!(fingerprint(&store, "A/b.epub"), None);
    }

    #[test]
    fn a_book_whose_bytes_were_evicted_is_still_the_identity_to_link() {
        let store = fixture();
        store
            .lock()
            .unwrap()
            .connection()
            .execute(
                "UPDATE publication_content SET status = 'absent', data = NULL, byte_length = NULL",
                [],
            )
            .unwrap();
        assert_eq!(
            attempt(&store, "A/b.epub", "r1", BOOK),
            Ok(LinkReply::Linked)
        );
    }

    #[test]
    fn stored_bytes_of_another_length_cannot_be_the_listed_file() {
        let store = fixture();
        store
            .lock()
            .unwrap()
            .connection()
            .execute(
                "UPDATE publication_content SET data = zeroblob(11), byte_length = 11",
                [],
            )
            .unwrap();
        assert_eq!(
            code(attempt(&store, "A/b.epub", "r1", BOOK)),
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(fingerprint(&store, "A/b.epub"), None);
    }

    #[test]
    fn a_changed_revision_and_a_missing_or_dropped_row_are_refused_with_their_codes() {
        let store = fixture();
        for (path, revision, expected) in [
            ("A/b.epub", "r9", SyncErrorCode::RevisionChanged),
            ("A/none.epub", "r1", SyncErrorCode::RemoteFileGone),
            ("gone.epub", "r4", SyncErrorCode::RemoteFileGone),
            ("gone.epub", "r5", SyncErrorCode::RemoteFileGone),
            ("../a.epub", "r1", SyncErrorCode::InvalidRemotePath),
            ("A/b.epub", "", SyncErrorCode::InvalidRequest),
            ("weak.epub", "r1", SyncErrorCode::RemoteFileGone),
        ] {
            assert_eq!(
                code(attempt(&store, path, revision, BOOK)),
                expected,
                "{path} {revision}"
            );
        }
        assert_eq!(fingerprint(&store, "A/b.epub"), None);
    }

    #[test]
    fn a_malformed_hash_and_a_foreign_scope_are_invalid_requests() {
        let store = fixture();
        for sha in [
            "",
            "aa",
            &BOOK.to_uppercase(),
            &"g".repeat(64),
            &format!("{BOOK}a"),
        ] {
            assert_eq!(
                code(attempt(&store, "A/b.epub", "r1", sha)),
                SyncErrorCode::InvalidRequest,
                "{sha}"
            );
        }
        assert_eq!(
            code(attempt_in(&store, "scope-b", "A/b.epub", "r1", BOOK)),
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(fingerprint(&store, "A/b.epub"), None);
    }

    #[test]
    fn a_linked_file_the_provider_drops_keeps_its_link() {
        use crate::remote_files_store::retire_revision;
        let store = fixture();
        attempt(&store, "A/b.epub", "r1", BOOK).unwrap();
        let mut guard = store.lock().unwrap();
        let transaction = guard.begin().unwrap();
        assert!(retire_revision(&transaction, ProviderKind::Dropbox, "A/b.epub", "r1").unwrap());
        transaction.commit().unwrap();
        let (status, linked): (String, Option<String>) = guard
            .connection()
            .query_row(
                "SELECT status, fingerprint FROM remote_files WHERE path = 'A/b.epub'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            (status.as_str(), linked.as_deref()),
            ("no-remote-copy", Some(BOOK))
        );
    }

    #[test]
    fn a_revision_native_never_downloaded_cannot_be_linked() {
        let store = fixture();
        assert_eq!(
            attempt(&store, "fresh.epub", "r1", BOOK),
            Ok(LinkReply::NotDownloaded)
        );
        assert_eq!(fingerprint(&store, "fresh.epub"), None);
    }

    #[test]
    fn only_the_hash_native_computed_can_be_linked() {
        let store = fixture();
        assert_eq!(
            attempt(&store, "A/b.epub", "r1", OTHER),
            Ok(LinkReply::HashMismatch)
        );
        assert_eq!(fingerprint(&store, "A/b.epub"), None);
        // A later download replaces the attested hash: the earlier one is stale.
        assert!(attest(&store, SCOPE, "A/b.epub", "r1", OTHER));
        assert_eq!(
            attempt(&store, "A/b.epub", "r1", BOOK),
            Ok(LinkReply::HashMismatch)
        );
    }

    #[test]
    fn a_changed_revision_inherits_no_attestation() {
        let store = fixture();
        {
            let mut guard = store.lock().unwrap();
            let transaction = guard.begin().unwrap();
            let file = ListedFile {
                path: "A/b.epub".to_owned(),
                revision: Some("r2".to_owned()),
                size: 10,
                file_id: None,
            };
            upsert_listed(&transaction, ProviderKind::Dropbox, &file, "m2").unwrap();
            transaction.commit().unwrap();
        }
        assert_eq!(
            code(attempt(&store, "A/b.epub", "r1", BOOK)),
            SyncErrorCode::RevisionChanged
        );
        assert_eq!(
            attempt(&store, "A/b.epub", "r2", BOOK),
            Ok(LinkReply::NotDownloaded)
        );
    }

    #[test]
    fn the_same_revision_listed_with_another_size_drops_its_attestation() {
        let store = fixture();
        let mut guard = store.lock().unwrap();
        let transaction = guard.begin().unwrap();
        let mut file = ListedFile {
            path: "A/b.epub".to_owned(),
            revision: Some("r1".to_owned()),
            size: 10,
            file_id: None,
        };
        upsert_listed(&transaction, ProviderKind::Dropbox, &file, "m2").unwrap();
        let held = |transaction: &rusqlite::Transaction<'_>| -> Option<String> {
            transaction
                .query_row(
                    "SELECT downloaded_sha256 FROM remote_files WHERE path = 'A/b.epub'",
                    [],
                    |row| row.get(0),
                )
                .unwrap()
        };
        assert_eq!(
            held(&transaction).as_deref(),
            Some(BOOK),
            "same size keeps it"
        );
        file.size = 11;
        upsert_listed(&transaction, ProviderKind::Dropbox, &file, "m3").unwrap();
        assert_eq!(held(&transaction), None);
    }

    #[test]
    fn a_hash_is_recorded_only_on_a_readable_row_of_the_current_scope() {
        let store = fixture();
        for (scope, path, revision) in [
            ("scope-b", "A/b.epub", "r1"),
            (SCOPE, "A/b.epub", "r9"),
            (SCOPE, "A/none.epub", "r1"),
            (SCOPE, "gone.epub", "r4"),
        ] {
            assert!(
                !attest(&store, scope, path, revision, OTHER),
                "{scope} {path} {revision}"
            );
        }
        assert_eq!(
            attempt(&store, "A/b.epub", "r1", BOOK),
            Ok(LinkReply::Linked),
            "the earlier attestation is untouched"
        );
    }

    #[test]
    fn the_reply_has_the_status_wire_form() {
        for (reply, status) in [
            (LinkReply::Linked, "linked"),
            (LinkReply::AlreadyLinked, "already-linked"),
            (LinkReply::NoCatalogBook, "no-catalog-book"),
            (LinkReply::NotDownloaded, "not-downloaded"),
            (LinkReply::HashMismatch, "hash-mismatch"),
        ] {
            assert_eq!(
                serde_json::to_value(reply).unwrap(),
                serde_json::json!({ "status": status })
            );
        }
    }
}
