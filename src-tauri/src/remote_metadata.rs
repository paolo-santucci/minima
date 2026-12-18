// SPDX-License-Identifier: MPL-2.0
//! Storing what was extracted from a discovered file (LIB-003, LIB-009).
//!
//! The WebView reads a file's ZIP index, package document and cover through
//! [`crate::remote_read`] and hands the result here. This module's one job is to
//! decide whether that result may be stored: every field is re-validated natively
//! with the bounds of a materialized book (the single rule in
//! [`crate::materialization_store::validate_remote_catalog_metadata`]) and the
//! thumbnail by the rule of [`crate::cover_thumbnails`], because the WebView is not a
//! trusted writer. The row is rewritten only if it still has the revision the
//! extraction read, so a result for a replaced file never lands on its successor.
//!
//! Nothing here is journalled or synchronized: the metadata lives in the device-local
//! `remote_files.metadata_json` and the thumbnail in `remote_thumbnails`.

use crate::cover_thumbnails::{decode_image, CoverThumbnail};
use crate::ipc_support::storage;
use crate::materialization_store::validate_remote_catalog_metadata;
use crate::remote_discovery::{validate_identity, SharedStore};
use crate::remote_files_store::{record_metadata, Recorded};
use crate::sync_http::{SyncError, SyncErrorCode};
use crate::sync_provider::ProviderKind;
use serde_json::Value;
use std::sync::{Arc, PoisonError};
use tauri::async_runtime::spawn_blocking;

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

/// One extraction result as the WebView reports it.
#[derive(Debug)]
pub(crate) struct Recording<'a> {
    pub(crate) kind: ProviderKind,
    /// The approved scope; a row of a listing made under another one is not written.
    pub(crate) scope: &'a str,
    pub(crate) path: &'a str,
    pub(crate) revision: &'a str,
    /// `ready`, `unsupported` or `failed`.
    pub(crate) status: &'a str,
    pub(crate) metadata: Option<&'a Value>,
    pub(crate) thumbnail: Option<&'a CoverThumbnail>,
}

/// What a valid recording stores: the serialized metadata and the decoded thumbnail.
struct Validated<'a> {
    metadata_json: Option<String>,
    thumbnail: Option<(&'a str, Vec<u8>)>,
}

fn validate<'a>(recording: &Recording<'a>) -> Result<Validated<'a>, SyncError> {
    validate_identity(recording.kind, recording.path, recording.revision)?;
    match (recording.status, recording.metadata) {
        ("ready", Some(Value::Object(fields))) if validate_remote_catalog_metadata(fields) => {
            let thumbnail = recording
                .thumbnail
                .map(|image| {
                    decode_image(image)
                        .map(|bytes| (image.mime.as_str(), bytes))
                        .map_err(|_| invalid_request())
                })
                .transpose()?;
            Ok(Validated {
                metadata_json: Some(serde_json::to_string(fields).map_err(|_| invalid_request())?),
                thumbnail,
            })
        }
        ("unsupported" | "failed", None) if recording.thumbnail.is_none() => Ok(Validated {
            metadata_json: None,
            thumbnail: None,
        }),
        _ => Err(invalid_request()),
    }
}

/// Validate and store one extraction result.
///
/// # Errors
///
/// `invalid-remote-path` or `invalid-request` for a malformed identity, an unknown
/// status, metadata that breaks a bound or is present when the status is not
/// `ready` (or absent when it is), an invalid or oversize thumbnail (over 256 KiB) or
/// a row that is not a listed, recordable file of the approved scope;
/// `revision-changed` when the path is
/// now listed under another revision; `storage-error`. Nothing is written on an error.
pub(crate) async fn record(
    store: &SharedStore,
    recording: &Recording<'_>,
) -> Result<(), SyncError> {
    let Validated {
        metadata_json,
        thumbnail,
    } = validate(recording)?;
    let store = Arc::clone(store);
    let (kind, scope, path, revision, status) = (
        recording.kind,
        recording.scope.to_owned(),
        recording.path.to_owned(),
        recording.revision.to_owned(),
        recording.status.to_owned(),
    );
    let thumbnail = thumbnail.map(|(mime, bytes)| (mime.to_owned(), bytes));
    let recorded = spawn_blocking(move || {
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin()?;
        let recorded = record_metadata(
            &transaction,
            kind,
            &scope,
            &path,
            &revision,
            &status,
            metadata_json.as_deref(),
            thumbnail
                .as_ref()
                .map(|(mime, bytes)| (mime.as_str(), bytes.as_slice())),
        )?;
        transaction.commit()?;
        Ok::<_, rusqlite::Error>(recorded)
    })
    .await
    .map_err(storage)?
    .map_err(storage)?;
    match recorded {
        Recorded::Stored => Ok(()),
        Recorded::RevisionChanged => Err(SyncError::new(SyncErrorCode::RevisionChanged)),
        Recorded::NotRecordable => Err(invalid_request()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_files_store::{upsert_listed, ListedFile, RemoteFilesStore};
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use serde_json::json;
    use std::sync::Mutex;
    use tauri::async_runtime::block_on;

    fn listing() -> SharedStore {
        let mut store = RemoteFilesStore::memory();
        let transaction = store.begin().unwrap();
        for (path, revision) in [
            ("A/b.epub", Some("r1")),
            ("A/c.epub", Some("r2")),
            ("weak.epub", None),
            ("gone.epub", Some("r4")),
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
        store
            .connection()
            .execute(
                "UPDATE remote_files SET status = 'no-remote-copy' WHERE path = 'gone.epub'",
                [],
            )
            .unwrap();
        // The listing was made under the scope the commands are approved for.
        store
            .connection()
            .execute(
                "INSERT INTO discovery_state (provider, scope) VALUES ('dropbox', ?1), ('webdav', ?1)",
                [SCOPE],
            )
            .unwrap();
        Arc::new(Mutex::new(store))
    }

    const SCOPE: &str = "scope-a";

    fn metadata() -> Value {
        json!({
            "title": "T", "author": "A", "subtitle": null, "titleSort": "T",
            "authors": [{ "name": "A", "sort": "A" }],
            "published": "2020-01-02", "series": null, "seriesIndex": null,
            "publisher": "P", "language": "en", "isbn10": null, "isbn13": "9780306406157",
            "subjects": ["x"], "pages": 120
        })
    }

    fn image(bytes: &[u8]) -> CoverThumbnail {
        CoverThumbnail {
            mime: "image/jpeg".to_owned(),
            encoded: STANDARD.encode(bytes),
        }
    }

    fn jpeg() -> CoverThumbnail {
        image(&[0xFF, 0xD8, 0xFF, 1, 2, 3])
    }

    fn save(
        store: &SharedStore,
        path: &str,
        revision: &str,
        status: &str,
        metadata: Option<&Value>,
        thumbnail: Option<&CoverThumbnail>,
    ) -> Result<(), SyncError> {
        block_on(record(
            store,
            &Recording {
                kind: ProviderKind::Dropbox,
                scope: SCOPE,
                path,
                revision,
                status,
                metadata,
                thumbnail,
            },
        ))
    }

    /// (status, metadata_json, thumbnail bytes) of the row, and every thumbnail held.
    fn state(store: &SharedStore, path: &str) -> (String, Option<String>, Option<Vec<u8>>) {
        let guard = store.lock().unwrap();
        let connection = guard.connection();
        let (status, json): (String, Option<String>) = connection
            .query_row(
                "SELECT status, metadata_json FROM remote_files WHERE path = ?1",
                [path],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        let thumbnail = connection
            .query_row(
                "SELECT bytes FROM remote_thumbnails WHERE path = ?1",
                [path],
                |row| row.get(0),
            )
            .ok();
        (status, json, thumbnail)
    }

    fn outbox(store: &SharedStore) -> i64 {
        store
            .lock()
            .unwrap()
            .connection()
            .query_row("SELECT COUNT(*) FROM sync_outbox", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn a_ready_result_stores_its_metadata_and_thumbnail_locally_and_stages_nothing() {
        let store = listing();
        let value = metadata();
        save(
            &store,
            "A/b.epub",
            "r1",
            "ready",
            Some(&value),
            Some(&jpeg()),
        )
        .unwrap();

        let (status, json, thumbnail) = state(&store, "A/b.epub");
        assert_eq!(status, "ready");
        assert_eq!(
            serde_json::from_str::<Value>(&json.unwrap()).unwrap(),
            value
        );
        assert_eq!(thumbnail, Some(vec![0xFF, 0xD8, 0xFF, 1, 2, 3]));
        assert_eq!(
            state(&store, "A/c.epub").0,
            "pending",
            "no other row is touched"
        );
        assert_eq!(outbox(&store), 0);

        // A later result replaces both, and one without a cover removes the old cover.
        let mut revised = metadata();
        revised["title"] = json!("Revised");
        save(&store, "A/b.epub", "r1", "ready", Some(&revised), None).unwrap();
        let (_, json, thumbnail) = state(&store, "A/b.epub");
        assert!(json.unwrap().contains("Revised"));
        assert_eq!(thumbnail, None);
        // A failure clears what an earlier success stored.
        save(
            &store,
            "A/b.epub",
            "r1",
            "ready",
            Some(&value),
            Some(&jpeg()),
        )
        .unwrap();
        save(&store, "A/b.epub", "r1", "failed", None, None).unwrap();
        assert_eq!(state(&store, "A/b.epub"), ("failed".to_owned(), None, None));
        save(&store, "A/c.epub", "r2", "unsupported", None, None).unwrap();
        assert_eq!(state(&store, "A/c.epub").0, "unsupported");
        assert_eq!(outbox(&store), 0);
    }

    #[test]
    fn every_bound_of_a_book_is_held_natively() {
        let store = listing();
        let long = |bytes: usize| json!("x".repeat(bytes));
        let breaks: Vec<(&str, Box<dyn Fn(&mut Value)>)> = vec![
            (
                "title bytes",
                Box::new(|m| m["title"] = json!("x".repeat(4097))),
            ),
            (
                "author bytes",
                Box::new(|m| m["author"] = json!("x".repeat(4097))),
            ),
            ("title type", Box::new(|m| m["title"] = json!(7))),
            (
                "titleSort units",
                Box::new(|m| m["titleSort"] = json!("x".repeat(4097))),
            ),
            ("subtitle type", Box::new(|m| m["subtitle"] = json!(1))),
            (
                "authors count",
                Box::new(|m| {
                    m["authors"] = json!(vec![json!({ "name": "A", "sort": "A" }); 33]);
                }),
            ),
            (
                "author keys",
                Box::new(|m| m["authors"] = json!([{ "name": "A" }])),
            ),
            (
                "author extra",
                Box::new(|m| {
                    m["authors"] = json!([{ "name": "A", "sort": "A", "x": 1 }]);
                }),
            ),
            (
                "subjects count",
                Box::new(|m| m["subjects"] = json!(vec!["s"; 33])),
            ),
            (
                "subject bytes",
                Box::new(|m| m["subjects"] = json!(["x".repeat(1025)])),
            ),
            ("series bytes", Box::new(move |m| m["series"] = long(1025))),
            (
                "publisher bytes",
                Box::new(|m| m["publisher"] = json!("x".repeat(1025))),
            ),
            (
                "language bytes",
                Box::new(|m| m["language"] = json!("x".repeat(1025))),
            ),
            ("isbn10", Box::new(|m| m["isbn10"] = json!("12345"))),
            ("isbn13", Box::new(|m| m["isbn13"] = json!("97803064061X7"))),
            ("published", Box::new(|m| m["published"] = json!("2020-1"))),
            (
                "published text",
                Box::new(|m| m["published"] = json!("March 2020")),
            ),
            ("seriesIndex", Box::new(|m| m["seriesIndex"] = json!(-1))),
            (
                "seriesIndex big",
                Box::new(|m| m["seriesIndex"] = json!(1e7)),
            ),
            ("pages", Box::new(|m| m["pages"] = json!(10_000_001))),
            ("pages negative", Box::new(|m| m["pages"] = json!(-3))),
            ("pages fraction", Box::new(|m| m["pages"] = json!(1.5))),
            (
                "missing key",
                Box::new(|m| {
                    m.as_object_mut().unwrap().remove("publisher");
                }),
            ),
            (
                "filename key",
                Box::new(|m| m["filename"] = json!("a.epub")),
            ),
            ("sources key", Box::new(|m| m["sources"] = json!([]))),
            ("unknown key", Box::new(|m| m["extra"] = json!(1))),
        ];
        for (label, mutate) in breaks {
            let mut value = metadata();
            mutate(&mut value);
            assert_eq!(
                save(&store, "A/b.epub", "r1", "ready", Some(&value), None)
                    .unwrap_err()
                    .code,
                SyncErrorCode::InvalidRequest,
                "{label}"
            );
            assert_eq!(
                state(&store, "A/b.epub"),
                ("pending".to_owned(), None, None),
                "{label}: nothing was written"
            );
        }
        // The same limits are honoured at the bound, so they are not stricter than a book's.
        let mut limit = metadata();
        limit["title"] = json!("x".repeat(4096));
        limit["subjects"] = json!(vec!["s"; 32]);
        limit["authors"] = json!(vec![json!({ "name": "A", "sort": "A" }); 32]);
        limit["pages"] = json!(10_000_000);
        save(&store, "A/b.epub", "r1", "ready", Some(&limit), None).unwrap();
        for not_object in [json!(null), json!([]), json!("x")] {
            assert_eq!(
                save(&store, "A/c.epub", "r2", "ready", Some(&not_object), None)
                    .unwrap_err()
                    .code,
                SyncErrorCode::InvalidRequest
            );
        }
    }

    #[test]
    fn the_status_decides_which_parts_must_and_must_not_be_present() {
        let store = listing();
        let value = metadata();
        let cases: [(&str, Option<&Value>, Option<&CoverThumbnail>); 8] = [
            ("ready", None, None),
            ("ready", None, Some(&jpeg_static())),
            ("unsupported", Some(&value), None),
            ("failed", Some(&value), None),
            ("unsupported", None, Some(&jpeg_static())),
            ("pending", None, None),
            ("done", Some(&value), None),
            ("", None, None),
        ];
        for (status, metadata, thumbnail) in cases {
            assert_eq!(
                save(&store, "A/b.epub", "r1", status, metadata, thumbnail)
                    .unwrap_err()
                    .code,
                SyncErrorCode::InvalidRequest,
                "{status:?}"
            );
        }
        assert_eq!(state(&store, "A/b.epub").0, "pending");
    }

    fn jpeg_static() -> CoverThumbnail {
        jpeg()
    }

    #[test]
    fn a_thumbnail_is_a_small_well_formed_image_of_the_type_it_claims() {
        let store = listing();
        let value = metadata();
        let max = 256 * 1024;
        let mut at_limit = vec![0xFF, 0xD8, 0xFF];
        at_limit.resize(max, 0);
        let mut over = at_limit.clone();
        over.push(0);
        let png = CoverThumbnail {
            mime: "image/png".to_owned(),
            encoded: STANDARD.encode([0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1]),
        };
        let bad = [
            ("oversize", image(&over)),
            ("empty", image(&[])),
            (
                "not the claimed type",
                CoverThumbnail {
                    mime: "image/png".to_owned(),
                    ..jpeg()
                },
            ),
            (
                "unknown type",
                CoverThumbnail {
                    mime: "text/html".to_owned(),
                    ..jpeg()
                },
            ),
            (
                "svg",
                CoverThumbnail {
                    mime: "image/svg+xml".to_owned(),
                    ..jpeg()
                },
            ),
            (
                "bad base64",
                CoverThumbnail {
                    encoded: "!!!".to_owned(),
                    ..jpeg()
                },
            ),
            (
                "huge text",
                CoverThumbnail {
                    encoded: "A".repeat(1_000_000),
                    ..jpeg()
                },
            ),
        ];
        for (label, thumbnail) in &bad {
            assert_eq!(
                save(
                    &store,
                    "A/b.epub",
                    "r1",
                    "ready",
                    Some(&value),
                    Some(thumbnail)
                )
                .unwrap_err()
                .code,
                SyncErrorCode::InvalidRequest,
                "{label}"
            );
            assert_eq!(
                state(&store, "A/b.epub"),
                ("pending".to_owned(), None, None),
                "{label}"
            );
        }
        save(
            &store,
            "A/b.epub",
            "r1",
            "ready",
            Some(&value),
            Some(&image(&at_limit)),
        )
        .unwrap();
        assert_eq!(
            state(&store, "A/b.epub").2.map(|bytes| bytes.len()),
            Some(max)
        );
        save(&store, "A/c.epub", "r2", "ready", Some(&value), Some(&png)).unwrap();
    }

    #[test]
    fn a_result_never_lands_on_another_revision_or_a_row_that_cannot_take_it() {
        let store = listing();
        let value = metadata();
        let refusals = [
            ("A/b.epub", "r9", SyncErrorCode::RevisionChanged),
            ("A/other.epub", "r1", SyncErrorCode::InvalidRequest),
            ("weak.epub", "r1", SyncErrorCode::InvalidRequest),
            ("gone.epub", "r4", SyncErrorCode::InvalidRequest),
            ("../a.epub", "r1", SyncErrorCode::InvalidRemotePath),
            ("A/b.epub", "r 1", SyncErrorCode::InvalidRequest),
            ("A/b.epub", "", SyncErrorCode::InvalidRequest),
        ];
        for (path, revision, expected) in refusals {
            assert_eq!(
                save(&store, path, revision, "ready", Some(&value), Some(&jpeg()))
                    .unwrap_err()
                    .code,
                expected,
                "{path} {revision}"
            );
        }
        assert_eq!(state(&store, "gone.epub").0, "no-remote-copy");
        assert_eq!(outbox(&store), 0);
    }

    #[test]
    fn a_failed_or_unsupported_result_can_be_replaced_for_the_same_revision() {
        let store = listing();
        let value = metadata();
        // A read of a failed row is its retry: failed -> ready.
        save(&store, "A/b.epub", "r1", "failed", None, None).unwrap();
        save(
            &store,
            "A/b.epub",
            "r1",
            "ready",
            Some(&value),
            Some(&jpeg()),
        )
        .unwrap();
        assert_eq!(state(&store, "A/b.epub").0, "ready");
        // failed -> unsupported, unsupported -> ready (only the WebView writes either).
        save(&store, "A/c.epub", "r2", "failed", None, None).unwrap();
        save(&store, "A/c.epub", "r2", "unsupported", None, None).unwrap();
        save(&store, "A/c.epub", "r2", "ready", Some(&value), None).unwrap();
        assert_eq!(state(&store, "A/c.epub").0, "ready");
        save(&store, "A/c.epub", "r2", "failed", None, None).unwrap();
        assert_eq!(state(&store, "A/c.epub"), ("failed".to_owned(), None, None));
    }

    #[test]
    fn a_result_is_refused_unless_the_listing_is_of_the_approved_scope() {
        let store = listing();
        let value = metadata();
        let elsewhere = |kind| Recording {
            kind,
            scope: "scope-b",
            path: "A/b.epub",
            revision: "r1",
            status: "ready",
            metadata: Some(&value),
            thumbnail: None,
        };
        assert_eq!(
            block_on(record(&store, &elsewhere(ProviderKind::Dropbox)))
                .unwrap_err()
                .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(state(&store, "A/b.epub").0, "pending");
    }

    #[test]
    fn a_webdav_result_is_recorded_against_its_strong_etag() {
        let store = listing();
        let etag = "\"e1\"";
        {
            let mut guard = store.lock().unwrap();
            let transaction = guard.begin().unwrap();
            let file = ListedFile {
                path: "a.epub".to_owned(),
                revision: Some(etag.to_owned()),
                size: 10,
                file_id: None,
            };
            upsert_listed(&transaction, ProviderKind::Webdav, &file, "m").unwrap();
            transaction.commit().unwrap();
        }
        let value = metadata();
        let webdav = |revision: &'static str| Recording {
            kind: ProviderKind::Webdav,
            scope: SCOPE,
            path: "a.epub",
            revision,
            status: "ready",
            metadata: Some(&value),
            thumbnail: None,
        };
        assert_eq!(
            block_on(record(&store, &webdav("W/\"e1\"")))
                .unwrap_err()
                .code,
            SyncErrorCode::InvalidRequest,
            "a weak ETag names nothing"
        );
        assert_eq!(
            block_on(record(&store, &webdav("\"e2\"")))
                .unwrap_err()
                .code,
            SyncErrorCode::RevisionChanged
        );
        block_on(record(&store, &webdav(etag))).unwrap();
        assert_eq!(state(&store, "a.epub").0, "ready");
        assert_eq!(outbox(&store), 0);
    }

    #[test]
    fn a_thumbnail_that_cannot_be_stored_leaves_the_status_unchanged() {
        let store = listing();
        let mut guard = store.lock().unwrap();
        let transaction = guard.begin().unwrap();
        // Past the validation the schema still refuses a type it does not know, and
        // the status change made just before is rolled back with the transaction.
        let error = record_metadata(
            &transaction,
            ProviderKind::Dropbox,
            SCOPE,
            "A/b.epub",
            "r1",
            "ready",
            Some("{}"),
            Some(("image/gif", &[1, 2, 3])),
        );
        assert!(error.is_err());
        drop(transaction);
        let status: String = guard
            .connection()
            .query_row(
                "SELECT status FROM remote_files WHERE path = 'A/b.epub'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "pending");
    }

    #[test]
    fn a_superseded_or_removed_revision_takes_its_thumbnail_with_it() {
        let store = listing();
        let value = metadata();
        save(
            &store,
            "A/b.epub",
            "r1",
            "ready",
            Some(&value),
            Some(&jpeg()),
        )
        .unwrap();
        save(
            &store,
            "A/c.epub",
            "r2",
            "ready",
            Some(&value),
            Some(&jpeg()),
        )
        .unwrap();
        let thumbnails = |store: &SharedStore| -> i64 {
            store
                .lock()
                .unwrap()
                .connection()
                .query_row("SELECT COUNT(*) FROM remote_thumbnails", [], |row| {
                    row.get(0)
                })
                .unwrap()
        };
        assert_eq!(thumbnails(&store), 2);

        // The provider lists a new revision of A/b.epub: the unlinked old row is retired.
        {
            let mut guard = store.lock().unwrap();
            let transaction = guard.begin().unwrap();
            let file = ListedFile {
                path: "A/b.epub".to_owned(),
                revision: Some("r1b".to_owned()),
                size: 10,
                file_id: None,
            };
            upsert_listed(&transaction, ProviderKind::Dropbox, &file, "m2").unwrap();
            transaction.commit().unwrap();
        }
        assert_eq!(thumbnails(&store), 1);
        assert!(
            state(&store, "A/b.epub").2.is_none(),
            "the new revision has none yet"
        );

        // A linked file the provider dropped is kept, but its remote thumbnail is not.
        store
            .lock()
            .unwrap()
            .connection()
            .execute(
                "UPDATE remote_files SET fingerprint = ?1 WHERE path = 'A/c.epub'",
                [&"f".repeat(64)],
            )
            .unwrap();
        {
            let mut guard = store.lock().unwrap();
            let transaction = guard.begin().unwrap();
            crate::remote_files_store::retire_all(&transaction, ProviderKind::Dropbox).unwrap();
            transaction.commit().unwrap();
        }
        assert_eq!(thumbnails(&store), 0);
        assert_eq!(state(&store, "A/c.epub").0, "no-remote-copy");
    }
}
