// SPDX-License-Identifier: MPL-2.0
//! Device-local cover thumbnails for the library grid (LIB-003).
//!
//! The WebView makes a small image from the EPUB cover and hands it here; the
//! store only validates and keeps it. Thumbnails are a per-device cache: no
//! sync trigger, outbox or export ever reads this table.

use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

/// Largest stored thumbnail. A 360 px tall JPEG is a few tens of KiB.
pub(crate) const MAX_THUMBNAIL_BYTES: usize = 256 * 1024;
const MAX_ENCODED_LEN: usize = MAX_THUMBNAIL_BYTES.div_ceil(3) * 4;

/// Image formats a WebView canvas can produce, with their leading bytes.
const FORMATS: &[(&str, &[u8])] = &[
    ("image/jpeg", &[0xFF, 0xD8, 0xFF]),
    (
        "image/png",
        &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
    ),
    ("image/webp", b"RIFF"),
];

/// The DDL of the thumbnail table, idempotent, for every store that reads or writes it.
pub(crate) const SCHEMA: &str = include_str!("cover_thumbnail_schema.sql");

/// The format of `bytes` by the same rule as [`decode_image`]: non-empty, at most
/// [`MAX_THUMBNAIL_BYTES`] and starting with the magic bytes of a format a
/// thumbnail may have. `None` for anything else.
pub(crate) fn sniff_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.is_empty() || bytes.len() > MAX_THUMBNAIL_BYTES {
        return None;
    }
    FORMATS
        .iter()
        .find(|(_, magic)| bytes.starts_with(magic))
        .map(|(mime, _)| *mime)
}

/// Wire form of one thumbnail, both ways: `{ mime, encoded }` (base64).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CoverThumbnail {
    pub(crate) mime: String,
    pub(crate) encoded: String,
}

/// Why a thumbnail was refused. Carries no bytes or SQLite text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum CoverErrorCode {
    InvalidBook,
    InvalidImage,
    StorageError,
}

pub(crate) struct CoverStore(Connection);
pub(crate) type ManagedCovers = Mutex<CoverStore>;

impl CoverStore {
    /// Open the shared database and apply the additive thumbnail table.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::initialize(Connection::open(path)?)
    }

    fn initialize(connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch(SCHEMA)?;
        Ok(Self(connection))
    }

    /// The thumbnail of a book that is not globally removed, if this device holds
    /// one. A cloud card can have a thumbnail before it has a catalog row.
    pub(crate) fn read(&self, book_id: &str) -> Result<Option<CoverThumbnail>, CoverErrorCode> {
        if !is_book_id(book_id) {
            return Err(CoverErrorCode::InvalidBook);
        }
        self.0
            .query_row(
                "SELECT c.mime, c.bytes FROM cover_thumbnails c
                 WHERE c.book_id = ?1
                   AND NOT EXISTS (
                     SELECT 1 FROM books b WHERE b.id = c.book_id AND b.removed = 1
                   )",
                [book_id],
                |row| {
                    Ok(CoverThumbnail {
                        mime: row.get(0)?,
                        encoded: STANDARD.encode(row.get::<_, Vec<u8>>(1)?),
                    })
                },
            )
            .optional()
            .map_err(|_| CoverErrorCode::StorageError)
    }

    /// Store or replace the thumbnail of a visible catalog book.
    pub(crate) fn write(
        &self,
        book_id: &str,
        thumbnail: &CoverThumbnail,
    ) -> Result<(), CoverErrorCode> {
        if !is_book_id(book_id) {
            return Err(CoverErrorCode::InvalidBook);
        }
        let bytes = decode_image(thumbnail)?;
        let visible: Option<i64> = self
            .0
            .query_row(
                "SELECT 1 FROM books WHERE id = ?1 AND removed = 0",
                [book_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| CoverErrorCode::StorageError)?;
        if visible.is_none() {
            return Err(CoverErrorCode::InvalidBook);
        }
        self.0
            .execute(
                "INSERT INTO cover_thumbnails (book_id, mime, bytes) VALUES (?1, ?2, ?3)
                 ON CONFLICT(book_id) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes",
                params![book_id, thumbnail.mime, bytes],
            )
            .map(|_| ())
            .map_err(|_| CoverErrorCode::StorageError)
    }
}

fn is_book_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Size-bound, decode and check that the bytes are the format they claim.
pub(crate) fn decode_image(thumbnail: &CoverThumbnail) -> Result<Vec<u8>, CoverErrorCode> {
    let magic = FORMATS
        .iter()
        .find(|(mime, _)| *mime == thumbnail.mime)
        .map(|(_, magic)| *magic)
        .ok_or(CoverErrorCode::InvalidImage)?;
    if thumbnail.encoded.len() > MAX_ENCODED_LEN {
        return Err(CoverErrorCode::InvalidImage);
    }
    let bytes = STANDARD
        .decode(&thumbnail.encoded)
        .map_err(|_| CoverErrorCode::InvalidImage)?;
    if bytes.is_empty() || bytes.len() > MAX_THUMBNAIL_BYTES || !bytes.starts_with(magic) {
        return Err(CoverErrorCode::InvalidImage);
    }
    Ok(bytes)
}

fn locked(store: &ManagedCovers) -> Result<std::sync::MutexGuard<'_, CoverStore>, CoverErrorCode> {
    store.lock().map_err(|_| CoverErrorCode::StorageError)
}

#[tauri::command]
pub(crate) fn read_cover_thumbnail(
    book_id: String,
    store: State<'_, ManagedCovers>,
) -> Result<Option<CoverThumbnail>, CoverErrorCode> {
    locked(store.inner())?.read(&book_id)
}

#[tauri::command]
pub(crate) fn write_cover_thumbnail(
    book_id: String,
    thumbnail: CoverThumbnail,
    store: State<'_, ManagedCovers>,
) -> Result<(), CoverErrorCode> {
    locked(store.inner())?.write(&book_id, &thumbnail)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn store_with(books: &[(&str, i64)]) -> CoverStore {
        let mut connection = Connection::open_in_memory().unwrap();
        crate::content_store::migrate(&mut connection).unwrap();
        for (id, removed) in books {
            connection
                .execute(
                    "INSERT INTO books (id, title, author, filename, removed) VALUES (?1,'T','A','f.epub',?2)",
                    params![id, removed],
                )
                .unwrap();
        }
        CoverStore::initialize(connection).unwrap()
    }

    fn jpeg(extra: usize) -> CoverThumbnail {
        let mut bytes = vec![0xFF, 0xD8, 0xFF, 0xE0];
        bytes.resize(4 + extra, 7);
        CoverThumbnail {
            mime: "image/jpeg".into(),
            encoded: STANDARD.encode(bytes),
        }
    }

    #[test]
    fn a_written_thumbnail_reads_back_and_a_second_write_replaces_it() {
        let store = store_with(&[(ID, 0)]);
        assert_eq!(store.read(ID), Ok(None));
        store.write(ID, &jpeg(10)).unwrap();
        assert_eq!(store.read(ID), Ok(Some(jpeg(10))));
        store.write(ID, &jpeg(20)).unwrap();
        assert_eq!(store.read(ID), Ok(Some(jpeg(20))));
    }

    #[test]
    fn only_visible_catalog_books_have_thumbnails() {
        let store = store_with(&[(ID, 0), (OTHER, 1)]);
        assert_eq!(
            store.write(OTHER, &jpeg(1)),
            Err(CoverErrorCode::InvalidBook)
        );
        let unknown = "c".repeat(64);
        assert_eq!(
            store.write(&unknown, &jpeg(1)),
            Err(CoverErrorCode::InvalidBook)
        );
        store.write(ID, &jpeg(1)).unwrap();
        store
            .0
            .execute("UPDATE books SET removed = 1 WHERE id = ?1", [ID])
            .unwrap();
        assert_eq!(store.read(ID), Ok(None));
    }

    #[test]
    fn a_cloud_thumbnail_reads_without_a_catalog_row_and_a_removed_book_hides_it() {
        let store = store_with(&[]);
        let bytes = [0xFFu8, 0xD8, 0xFF, 0xE0, 7];
        store
            .0
            .execute(
                "INSERT INTO cover_thumbnails (book_id, mime, bytes) VALUES (?1, 'image/jpeg', ?2)",
                params![ID, bytes.as_slice()],
            )
            .unwrap();
        let expected = CoverThumbnail {
            mime: "image/jpeg".into(),
            encoded: STANDARD.encode(bytes),
        };
        assert_eq!(store.read(ID), Ok(Some(expected)));
        store
            .0
            .execute(
                "INSERT INTO books (id, title, author, filename, removed) VALUES (?1,'T','A','f.epub',1)",
                [ID],
            )
            .unwrap();
        assert_eq!(store.read(ID), Ok(None));
    }

    #[test]
    fn malformed_ids_are_refused_before_any_query() {
        let store = store_with(&[]);
        for id in ["", "ABC", &"A".repeat(64), &"a".repeat(63), "../etc/passwd"] {
            assert_eq!(store.read(id), Err(CoverErrorCode::InvalidBook), "{id}");
            assert_eq!(
                store.write(id, &jpeg(1)),
                Err(CoverErrorCode::InvalidBook),
                "{id}"
            );
        }
    }

    #[test]
    fn images_must_be_small_well_encoded_and_what_they_claim() {
        let store = store_with(&[(ID, 0)]);
        let png = CoverThumbnail {
            mime: "image/png".into(),
            ..jpeg(1)
        };
        let gif = CoverThumbnail {
            mime: "image/gif".into(),
            ..jpeg(1)
        };
        let garbage = CoverThumbnail {
            mime: "image/jpeg".into(),
            encoded: "not base64!!".into(),
        };
        let empty = CoverThumbnail {
            mime: "image/jpeg".into(),
            encoded: String::new(),
        };
        let huge = jpeg(MAX_THUMBNAIL_BYTES);
        for bad in [png, gif, garbage, empty, huge] {
            assert_eq!(
                store.write(ID, &bad),
                Err(CoverErrorCode::InvalidImage),
                "{}",
                bad.mime
            );
        }
        assert_eq!(store.read(ID), Ok(None));
        store.write(ID, &jpeg(MAX_THUMBNAIL_BYTES - 4)).unwrap();
    }

    #[test]
    fn sniffing_names_the_format_by_the_same_rule_as_decoding() {
        let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 1];
        let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 9];
        assert_eq!(sniff_mime(&jpeg), Some("image/jpeg"));
        assert_eq!(sniff_mime(&png), Some("image/png"));
        assert_eq!(sniff_mime(b"RIFF....WEBP"), Some("image/webp"));
        assert_eq!(sniff_mime(b""), None);
        assert_eq!(sniff_mime(b"GIF89a"), None);
        let mut huge = vec![0xFF, 0xD8, 0xFF];
        huge.resize(MAX_THUMBNAIL_BYTES + 1, 0);
        assert_eq!(sniff_mime(&huge), None);
        huge.truncate(MAX_THUMBNAIL_BYTES);
        assert_eq!(sniff_mime(&huge), Some("image/jpeg"));
    }

    #[test]
    fn opening_twice_keeps_the_table_and_its_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.db");
        {
            let mut connection = Connection::open(&path).unwrap();
            crate::content_store::migrate(&mut connection).unwrap();
            connection
                .execute(
                    "INSERT INTO books (id, title, author, filename) VALUES (?1,'T','A','f')",
                    [ID],
                )
                .unwrap();
        }
        CoverStore::open(&path)
            .unwrap()
            .write(ID, &jpeg(3))
            .unwrap();
        assert_eq!(CoverStore::open(&path).unwrap().read(ID), Ok(Some(jpeg(3))));
    }

    #[test]
    fn no_sync_trigger_or_outbox_ever_sees_a_thumbnail() {
        let store = store_with(&[(ID, 0)]);
        let before: i64 = store
            .0
            .query_row("SELECT count(*) FROM sync_outbox", [], |r| r.get(0))
            .unwrap();
        store.write(ID, &jpeg(5)).unwrap();
        let after: i64 = store
            .0
            .query_row("SELECT count(*) FROM sync_outbox", [], |r| r.get(0))
            .unwrap();
        assert_eq!(before, after);
        let triggers: i64 = store
            .0
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'cover_thumbnails'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(triggers, 0);
    }
}
