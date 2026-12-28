// SPDX-License-Identifier: MPL-2.0
//! Backfill of the catalog metadata columns from the stored EPUBs (LIB-003).
//!
//! Catalog schema v3 added nullable columns to `books`, v4 the
//! `metadata_checked` marker and v5 `metadata_parser_version`. Books imported earlier, or projected from a sync
//! journal and downloaded since, have all of them NULL. Each call of
//! `backfill_catalog_metadata` looks at a bounded number of books whose bytes are
//! stored locally and that still need a look (see below), parses the package
//! document through [`crate::epub_metadata`] and records the outcome together
//! with the parser generation ([`PARSER_VERSION`]):
//!
//! - parsed: the metadata columns are filled and the marker becomes `parsed`;
//! - unreadable (not a supported archive, no package document, refused XML): the
//!   columns stay NULL and the marker becomes `failed`; it never fails the batch.
//!
//! A book needs a look when its marker is NULL, or when it is `failed` and was
//! judged by an older parser generation (a NULL generation counts as 1). A parser
//! fix therefore reaches the books it used to refuse, once per generation: a book
//! that still fails is re-marked `failed` with the current generation and is not
//! retried again until the constant is raised. Raise [`PARSER_VERSION`] only when
//! a parser change can turn a failure into a success.
//!
//! The archive goes through the importer's own preflight ([`validate_epub`]) and
//! its bounded entry reader before any XML is parsed, with the inflated sizes of
//! LIB-009: 64 KiB for `container.xml` and 1 MiB for the OPF.
//!
//! What the reader edited (`metadata_edit.rs`) or another device sent
//! (`journal_catalog.rs`) is marked `parsed`, so no backfill overwrites it.
//!
//! `title`, `author` and `filename` are never written. The outbox triggers
//! watch only those three columns, so a backfill stages nothing and cannot echo
//! to another device: this is a device-local cache of facts derived from
//! immutable bytes (the book id is their SHA-256), so two devices converge on
//! the same values without exchanging them.
//!
//! The module owns its own SQLite connection, like the other stores, so a batch
//! of up to 32 inflations never holds the library or reading locks.

use crate::epub_metadata::{count_page_list, parse_container, parse_package, PackageMetadata};
use crate::epub_preflight::{read_entry, validate_epub};
use crate::reader_lease::{BookLeaseRegistry, WindowId};
use crate::sync_http::{SyncError, SyncErrorCode};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Manager;

/// Generation of the metadata parser. 1 is the implicit generation of every row
/// written before schema v5; 2 accepts a `<!DOCTYPE>` without expanding it.
const PARSER_VERSION: u32 = 2;
/// Books looked at per call when the caller names no limit.
const DEFAULT_LIMIT: u32 = 8;
/// Largest batch: each book may inflate up to 50 MiB of archive in memory.
const MAX_LIMIT: u32 = 32;
/// Candidates fetched per call. It only has to exceed `MAX_LIMIT` by the number of
/// books that can be skipped for a live lease, which is one per window.
const SCAN_WINDOW: usize = 256;

const CONTAINER_PATH: &str = "META-INF/container.xml";
/// LIB-009 bounds for the inflated container and package documents.
const MAX_CONTAINER_BYTES: usize = 64 * 1024;
const MAX_PACKAGE_BYTES: usize = 1024 * 1024;
/// A navigation document with a long page list is larger than an OPF; the
/// spec bounds only the two above, so this one is the importer-sized default.
const MAX_NAV_BYTES: usize = 4 * 1024 * 1024;

/// The books that need a look, as a SQL condition over `books`: never checked, or
/// failed under an older parser generation. `$version` names the parameter that
/// carries [`PARSER_VERSION`]; one definition serves the selection, the count and
/// the guarded writes, so they cannot disagree.
macro_rules! needs_check {
    ($version:literal) => {
        concat!(
            "(metadata_checked IS NULL OR (metadata_checked = 'failed' ",
            "AND COALESCE(metadata_parser_version, 1) < ",
            $version,
            "))"
        )
    };
}

const CANDIDATES_SELECT: &str = concat!(
    "SELECT books.id
     FROM books JOIN publication_content c ON c.book_id = books.id
     WHERE books.removed = 0 AND c.status = 'present' AND ",
    needs_check!("?1"),
    " ORDER BY books.id LIMIT ?2"
);
const ONE_CANDIDATE_SELECT: &str = concat!(
    "SELECT 1
     FROM books JOIN publication_content c ON c.book_id = books.id
     WHERE books.id = ?1 AND books.removed = 0 AND c.status = 'present' AND ",
    needs_check!("?2")
);
const REMAINING_SELECT: &str = concat!(
    "SELECT COUNT(*)
     FROM books JOIN publication_content c ON c.book_id = books.id
     WHERE books.removed = 0 AND c.status = 'present' AND ",
    needs_check!("?1")
);
const CONTENT_SELECT: &str =
    "SELECT data FROM publication_content WHERE book_id = ?1 AND status = 'present'";
/// Both updates are guarded by the same condition as the selection, so a call
/// that lost a race to a concurrent one changes nothing and is not counted.
const PARSED_UPDATE: &str = concat!(
    "UPDATE books SET
         subtitle = ?2, title_sort = ?3, authors_json = ?4, published = ?5,
         series = ?6, series_index = ?7, publisher = ?8, language = ?9,
         isbn10 = ?10, isbn13 = ?11, subjects_json = ?12, pages = ?13,
         metadata_checked = 'parsed', metadata_parser_version = ?14
     WHERE id = ?1 AND ",
    needs_check!("?14")
);
const FAILED_UPDATE: &str = concat!(
    "UPDATE books SET metadata_checked = 'failed', metadata_parser_version = ?2
     WHERE id = ?1 AND ",
    needs_check!("?2")
);

/// Wire result: `{ "updated": n, "remaining": n, "failed": n }`.
///
/// `remaining` counts every stored, visible book still unchecked after the call,
/// including those skipped this round for a live lease or beyond the limit. A
/// caller loops while `updated + failed` is positive and `remaining` is not zero.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct BackfillReport {
    updated: u32,
    remaining: u32,
    failed: u32,
}

pub(crate) struct CatalogBackfill(Connection);
pub(crate) type ManagedBackfill = Mutex<CatalogBackfill>;

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

/// `None` means the default, and any value is held to `1..=MAX_LIMIT`.
fn clamp_limit(limit: Option<u32>) -> usize {
    let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    usize::try_from(limit).unwrap_or(1)
}

impl CatalogBackfill {
    /// Open the shared database. The columns and the marker are created by the
    /// catalog migration that `LibraryStore::open` runs first.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        let connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        Ok(Self(connection))
    }

    /// Check up to `limit` books that need a look (default 8, at most 32), in id order.
    ///
    /// A book owned by a reader or a mutation is left for a later call. That
    /// check is a courtesy, not a lock: the bytes behind an id never change and
    /// the columns written here are not reading state, so a lease acquired right
    /// after the check cannot be harmed.
    ///
    /// # Errors
    ///
    /// Returns `storage-error` when SQLite fails or the lease registry is
    /// poisoned. Books handled before the failure keep their outcome. An
    /// unreadable EPUB is never an error: it is counted in `failed`.
    pub(crate) fn run(
        &mut self,
        registry: &BookLeaseRegistry,
        limit: Option<u32>,
    ) -> Result<BackfillReport, SyncError> {
        let limit = clamp_limit(limit);
        let mut report = BackfillReport::default();
        let mut handled = 0;
        for id in self.candidates()? {
            if handled == limit {
                break;
            }
            if registry.is_owned(&id)? {
                continue;
            }
            // Evicted since the listing: nothing to read, and not an outcome.
            let Some(bytes) = self.read_bytes(&id)? else {
                continue;
            };
            let extracted = extract(&bytes);
            // Release up to 50 MiB before the next book is read.
            drop(bytes);
            if self.record(&id, extracted.as_ref())? {
                handled += 1;
                match extracted {
                    Some(_) => report.updated += 1,
                    None => report.failed += 1,
                }
            }
        }
        report.remaining = self.remaining()?;
        Ok(report)
    }

    /// Check one stored book now if it still needs a look, leased or not: an
    /// export asks while the reader holds the lease, and see [`Self::run`] for why
    /// the columns written here cannot harm its owner. A no-op for a book that was
    /// already checked or whose bytes are not stored.
    pub(crate) fn check_one(&self, id: &str) -> Result<(), SyncError> {
        let pending = self
            .0
            .query_row(
                ONE_CANDIDATE_SELECT,
                params![id, PARSER_VERSION],
                |_| Ok(()),
            )
            .optional()
            .map_err(|_| storage_error())?;
        if pending.is_none() {
            return Ok(());
        }
        let Some(bytes) = self.read_bytes(id)? else {
            return Ok(());
        };
        self.record(id, extract(&bytes).as_ref()).map(|_| ())
    }

    /// The connection, for reads of the columns this store fills.
    pub(crate) fn connection(&self) -> &Connection {
        &self.0
    }

    /// The same connection, for the transaction that edits those columns.
    pub(crate) fn connection_mut(&mut self) -> &mut Connection {
        &mut self.0
    }

    fn candidates(&self) -> Result<Vec<String>, SyncError> {
        let mut statement = self
            .0
            .prepare(CANDIDATES_SELECT)
            .map_err(|_| storage_error())?;
        let window = i64::try_from(SCAN_WINDOW).map_err(|_| storage_error())?;
        let rows = statement
            .query_map(params![PARSER_VERSION, window], |row| row.get(0))
            .map_err(|_| storage_error())?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|_| storage_error())
    }

    fn read_bytes(&self, id: &str) -> Result<Option<Vec<u8>>, SyncError> {
        self.0
            .query_row(CONTENT_SELECT, [id], |row| row.get(0))
            .optional()
            .map_err(|_| storage_error())
    }

    fn remaining(&self) -> Result<u32, SyncError> {
        let count: i64 = self
            .0
            .query_row(REMAINING_SELECT, [PARSER_VERSION], |row| row.get(0))
            .map_err(|_| storage_error())?;
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    /// Write one book's outcome and the parser generation in one statement, and
    /// report whether this call is the one that wrote it. A concurrent call that
    /// got there first wrote the same values, so losing the race is not an error
    /// and is not counted.
    fn record(&self, id: &str, extracted: Option<&PackageMetadata>) -> Result<bool, SyncError> {
        let changed = match extracted {
            None => self.0.execute(FAILED_UPDATE, params![id, PARSER_VERSION]),
            Some(metadata) => self.0.execute(
                PARSED_UPDATE,
                params![
                    id,
                    metadata.subtitle,
                    metadata.title_sort,
                    authors_json(metadata),
                    metadata.published,
                    metadata.series,
                    metadata.series_index,
                    metadata.publisher,
                    metadata.language,
                    metadata.isbn10,
                    metadata.isbn13,
                    subjects_json(metadata),
                    metadata.pages,
                    PARSER_VERSION,
                ],
            ),
        };
        changed.map(|rows| rows == 1).map_err(|_| storage_error())
    }
}

/// `[{"name":…,"sort":…}]`, or NULL when the EPUB names no author.
fn authors_json(metadata: &PackageMetadata) -> Option<String> {
    let authors: Vec<_> = metadata
        .authors
        .iter()
        .map(|author| serde_json::json!({ "name": author.name, "sort": author.sort }))
        .collect();
    (!authors.is_empty()).then(|| serde_json::Value::Array(authors).to_string())
}

/// A JSON array of strings, or NULL when the EPUB declares no subject.
fn subjects_json(metadata: &PackageMetadata) -> Option<String> {
    (!metadata.subjects.is_empty()).then(|| serde_json::json!(metadata.subjects).to_string())
}

/// Read the package metadata of one stored EPUB, or `None` when it cannot be
/// read. The archive is preflighted first, so no entry of an archive that the
/// importer would refuse is ever inflated.
///
/// The page count is the package's own declaration, else the navigation
/// document's page list. A navigation document that is missing, too large or
/// refused only leaves the page count empty: the rest of the metadata stands.
fn extract(bytes: &[u8]) -> Option<PackageMetadata> {
    validate_epub(bytes).ok()?;
    let container = read_entry(bytes, CONTAINER_PATH, MAX_CONTAINER_BYTES).ok()??;
    let package_path = parse_container(std::str::from_utf8(&container).ok()?).ok()?;
    let package = read_entry(bytes, &package_path, MAX_PACKAGE_BYTES).ok()??;
    let mut metadata = parse_package(std::str::from_utf8(&package).ok()?, &package_path).ok()?;
    if metadata.pages.is_none() {
        metadata.pages = metadata
            .nav_path
            .as_deref()
            .and_then(|nav_path| read_entry(bytes, nav_path, MAX_NAV_BYTES).ok().flatten())
            .and_then(|nav| {
                count_page_list(std::str::from_utf8(&nav).ok()?)
                    .ok()
                    .flatten()
            });
    }
    Some(metadata)
}

/// Command core, testable without a WebView.
///
/// The store lock is held for the whole batch on purpose: it serializes
/// backfills over one connection and nothing else waits on it.
pub(crate) fn backfill_for(
    store: &ManagedBackfill,
    registry: &BookLeaseRegistry,
    window: &WindowId,
    limit: Option<u32>,
) -> Result<BackfillReport, SyncError> {
    if !window.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    store
        .lock()
        .map_err(|_| storage_error())?
        .run(registry, limit)
}

/// Fill the catalog metadata of stored books, a bounded batch per call.
///
/// Runs on the blocking pool: it reads and inflates up to 32 archives and may
/// wait on SQLite.
#[tauri::command]
pub(crate) async fn backfill_catalog_metadata<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    limit: Option<u32>,
) -> Result<BackfillReport, SyncError> {
    let window = WindowId::from_webview(&webview);
    tauri::async_runtime::spawn_blocking(move || {
        let store = webview.state::<ManagedBackfill>();
        let registry = webview.state::<Arc<BookLeaseRegistry>>();
        backfill_for(store.inner(), registry.inner(), &window, limit)
    })
    .await
    .map_err(|_| storage_error())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub_preflight::test_support::{deflated, stored, zip, TestEntry};
    use crate::library_store::{BookMetadata, LibraryStore};
    use crate::reader_lease::LeaseMode;
    use sha2::{Digest, Sha256};

    const CONTAINER: &str = r#"<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#;
    const NAV: &str = r#"<html><body><nav epub:type="page-list"><ol><li><a>1</a></li><li><a>2</a></li><li><a>3</a></li></ol></nav></body></html>"#;

    fn package(title: &str) -> String {
        format!(
            r##"<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title id="t1">{title}</dc:title><dc:creator id="c1">Italo Calvino</dc:creator><meta refines="#c1" property="file-as">Calvino, Italo</meta><dc:date>2001-05</dc:date><dc:publisher>Einaudi</dc:publisher><dc:language>it</dc:language><dc:identifier>urn:isbn:9780306406157</dc:identifier><dc:subject>Fiction</dc:subject><dc:subject>Essays</dc:subject><meta id="s" property="belongs-to-collection">Cosmicomics</meta><meta refines="#s" property="collection-type">series</meta><meta refines="#s" property="group-position">3</meta></metadata><manifest><item id="n" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest></package>"##
        )
    }

    fn epub_of(opf: &str) -> Vec<u8> {
        zip(&entries_of(opf), b"")
    }

    fn entries_of(opf: &str) -> Vec<TestEntry> {
        vec![
            stored("mimetype", b"application/epub+zip"),
            deflated("META-INF/container.xml", CONTAINER.as_bytes()),
            deflated("OEBPS/content.opf", opf.as_bytes()),
            deflated("OEBPS/nav.xhtml", NAV.as_bytes()),
        ]
    }

    /// A valid archive whose container names no package document.
    fn unreadable_epub(label: &str) -> Vec<u8> {
        zip(
            &[
                stored("mimetype", b"application/epub+zip"),
                deflated("META-INF/container.xml", b"<container/>"),
                stored("OEBPS/label.txt", label.as_bytes()),
            ],
            b"",
        )
    }

    struct Fixture {
        _dir: tempfile::TempDir,
        path: std::path::PathBuf,
        library: LibraryStore,
        backfill: CatalogBackfill,
        registry: BookLeaseRegistry,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let library = LibraryStore::open(&path).unwrap();
        let backfill = CatalogBackfill::open(&path).unwrap();
        Fixture {
            _dir: dir,
            path,
            library,
            backfill,
            registry: BookLeaseRegistry::new(),
        }
    }

    impl Fixture {
        fn import(&mut self, bytes: &[u8]) -> String {
            let id = format!("{:x}", Sha256::digest(bytes));
            let book = BookMetadata {
                id: id.clone(),
                title: "Stored title".into(),
                author: "Stored author".into(),
                filename: "stored.epub".into(),
            };
            self.library.insert_if_missing(&book, bytes).unwrap();
            id
        }

        fn sql(&self) -> Connection {
            Connection::open(&self.path).unwrap()
        }

        fn run(&mut self, limit: Option<u32>) -> BackfillReport {
            self.backfill.run(&self.registry, limit).unwrap()
        }

        fn marker(&self, id: &str) -> Option<String> {
            self.sql()
                .query_row(
                    "SELECT metadata_checked FROM books WHERE id=?1",
                    [id],
                    |r| r.get(0),
                )
                .unwrap()
        }

        fn clear_outbox(&self) {
            self.sql().execute("DELETE FROM sync_outbox", []).unwrap();
        }

        fn outbox_rows(&self) -> i64 {
            self.sql()
                .query_row("SELECT COUNT(*) FROM sync_outbox", [], |r| r.get(0))
                .unwrap()
        }
    }

    fn report(updated: u32, remaining: u32, failed: u32) -> BackfillReport {
        BackfillReport {
            updated,
            remaining,
            failed,
        }
    }

    type Columns = (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<f64>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<i64>,
    );

    fn columns(fixture: &Fixture, id: &str) -> Columns {
        fixture
            .sql()
            .query_row(
                "SELECT title_sort, authors_json, published, series, series_index, publisher,
                        language, isbn13, subjects_json, subtitle, pages FROM books WHERE id=?1",
                [id],
                |r| {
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
                        r.get(9)?,
                        r.get(10)?,
                    ))
                },
            )
            .unwrap()
    }

    #[test]
    fn limit_defaults_to_eight_and_is_held_between_one_and_thirty_two() {
        assert_eq!(clamp_limit(None), 8);
        assert_eq!(clamp_limit(Some(0)), 1);
        assert_eq!(clamp_limit(Some(5)), 5);
        assert_eq!(clamp_limit(Some(32)), 32);
        assert_eq!(clamp_limit(Some(u32::MAX)), 32);
    }

    #[test]
    fn a_parsable_epub_fills_every_column_and_is_marked_parsed() {
        let mut f = fixture();
        let id = f.import(&epub_of(&package("Le cosmicomiche")));

        assert_eq!(f.run(None), report(1, 0, 0));

        let (
            title_sort,
            authors,
            published,
            series,
            index,
            publisher,
            language,
            isbn13,
            subjects,
            subtitle,
            pages,
        ) = columns(&f, &id);
        assert_eq!(title_sort.as_deref(), Some("Le cosmicomiche"));
        assert_eq!(
            authors.as_deref(),
            Some(r#"[{"name":"Italo Calvino","sort":"Calvino, Italo"}]"#)
        );
        assert_eq!(published.as_deref(), Some("2001-05"));
        assert_eq!(series.as_deref(), Some("Cosmicomics"));
        assert_eq!(index, Some(3.0));
        assert_eq!(publisher.as_deref(), Some("Einaudi"));
        assert_eq!(language.as_deref(), Some("it"));
        assert_eq!(isbn13.as_deref(), Some("9780306406157"));
        assert_eq!(subjects.as_deref(), Some(r#"["Fiction","Essays"]"#));
        assert_eq!(subtitle, None);
        // The package declares no count, so the navigation page list supplies it.
        assert_eq!(pages, Some(3));
        assert_eq!(f.marker(&id).as_deref(), Some("parsed"));
    }

    #[test]
    fn an_unreadable_epub_is_marked_failed_keeps_null_columns_and_spares_the_batch() {
        let mut f = fixture();
        let bad = f.import(&unreadable_epub("bad"));
        let good = f.import(&epub_of(&package("Good")));

        assert_eq!(f.run(None), report(1, 0, 1));

        assert_eq!(f.marker(&bad).as_deref(), Some("failed"));
        assert_eq!(
            columns(&f, &bad),
            (None, None, None, None, None, None, None, None, None, None, None)
        );
        assert_eq!(f.marker(&good).as_deref(), Some("parsed"));
    }

    #[test]
    fn archives_the_importer_refuses_are_failed_without_reading_their_package() {
        let mut f = fixture();
        // Structurally fine, but it declares a rights file: protected, never read.
        let mut entries = entries_of(&package("Locked"));
        entries.push(stored("META-INF/rights.xml", b"x"));
        // Not a ZIP at all.
        let garbage = f.import(b"this is not an archive");
        let protected = f.import(&zip(&entries, b""));
        // A package document that declares more than the 1 MiB LIB-009 bound.
        let huge = format!(
            "{}<!-- {} -->",
            package("Huge"),
            "x".repeat(MAX_PACKAGE_BYTES)
        );
        let oversized = f.import(&epub_of(&huge));

        assert_eq!(f.run(None), report(0, 0, 3));
        for id in [garbage, protected, oversized] {
            assert_eq!(f.marker(&id).as_deref(), Some("failed"));
        }
    }

    #[test]
    fn title_author_and_filename_are_never_overwritten() {
        let mut f = fixture();
        let id = f.import(&epub_of(&package("The EPUB title")));

        f.run(None);

        let row: (String, String, String) = f
            .sql()
            .query_row(
                "SELECT title, author, filename FROM books WHERE id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            row,
            (
                "Stored title".to_owned(),
                "Stored author".to_owned(),
                "stored.epub".to_owned()
            )
        );
    }

    #[test]
    fn a_backfill_stages_nothing_in_the_outbox() {
        let mut f = fixture();
        f.import(&epub_of(&package("A")));
        f.import(&unreadable_epub("b"));
        // The imports staged their own rows; only what the backfill adds counts.
        f.clear_outbox();

        assert_eq!(f.run(None), report(1, 0, 1));

        assert_eq!(f.outbox_rows(), 0);
    }

    #[test]
    fn a_batch_never_exceeds_the_limit_and_later_calls_finish_the_rest() {
        let mut f = fixture();
        for label in ["a", "b", "c"] {
            f.import(&unreadable_epub(label));
        }

        assert_eq!(f.run(Some(2)), report(0, 1, 2));
        assert_eq!(f.run(Some(2)), report(0, 0, 1));
    }

    #[test]
    fn a_book_with_a_live_lease_is_skipped_and_counted_then_done_once_free() {
        let mut f = fixture();
        let owned = f.import(&epub_of(&package("Owned")));
        let free = f.import(&unreadable_epub("free"));
        let window = WindowId::from_parts("main", Some("tauri://localhost/index.html"));
        let token = match f
            .registry
            .acquire(&window, &owned, LeaseMode::Reader)
            .unwrap()
        {
            crate::reader_lease::LeaseReply::Acquired { lease_id } => lease_id,
            other => panic!("expected a lease, got {other:?}"),
        };

        assert_eq!(f.run(None), report(0, 1, 1));
        assert_eq!(f.marker(&owned), None);
        assert_eq!(f.marker(&free).as_deref(), Some("failed"));

        f.registry.release(&window, &owned, &token).unwrap();
        assert_eq!(f.run(None), report(1, 0, 0));
        assert_eq!(f.marker(&owned).as_deref(), Some("parsed"));
    }

    #[test]
    fn leased_books_first_in_id_order_do_not_starve_the_ones_behind_them() {
        let mut f = fixture();
        let mut ids: Vec<String> = ["a", "b", "c", "d"]
            .into_iter()
            .map(|label| f.import(&unreadable_epub(label)))
            .collect();
        ids.sort();
        let window = WindowId::from_parts("main", Some("tauri://localhost/index.html"));
        for owned in &ids[..2] {
            f.registry
                .acquire(&window, owned, LeaseMode::Mutation)
                .unwrap();
        }

        // Candidates come in id order, so both leased books sit in front of the limit.
        assert_eq!(f.run(Some(2)), report(0, 2, 2));
        assert_eq!(f.marker(&ids[0]), None);
        assert_eq!(f.marker(&ids[3]).as_deref(), Some("failed"));
    }

    #[test]
    fn a_second_run_changes_nothing_and_never_retries_a_failure() {
        let mut f = fixture();
        let good = f.import(&epub_of(&package("Good")));
        let bad = f.import(&unreadable_epub("bad"));
        assert_eq!(f.run(None), report(1, 0, 1));
        let before = (columns(&f, &good), columns(&f, &bad));

        assert_eq!(f.run(None), report(0, 0, 0));

        assert_eq!((columns(&f, &good), columns(&f, &bad)), before);
        assert_eq!(f.marker(&bad).as_deref(), Some("failed"));
    }

    #[test]
    fn evicted_and_removed_books_are_not_candidates() {
        let mut f = fixture();
        let evicted = f.import(&epub_of(&package("Evicted")));
        let removed = f.import(&unreadable_epub("removed"));
        let conn = f.sql();
        conn.execute(
            "UPDATE publication_content SET status='absent', data=NULL, byte_length=NULL WHERE book_id=?1",
            [&evicted],
        )
        .unwrap();
        conn.execute("UPDATE books SET removed=1 WHERE id=?1", [&removed])
            .unwrap();

        assert_eq!(f.run(None), report(0, 0, 0));
        assert_eq!(f.marker(&evicted), None);
        assert_eq!(f.marker(&removed), None);
    }

    #[test]
    fn a_book_whose_bytes_arrive_later_is_picked_up_then() {
        let mut f = fixture();
        let bytes = epub_of(&package("Late"));
        let id = f.import(&bytes);
        f.sql()
            .execute(
                "UPDATE publication_content SET status='absent', data=NULL, byte_length=NULL WHERE book_id=?1",
                [&id],
            )
            .unwrap();
        assert_eq!(f.run(None), report(0, 0, 0));

        f.sql()
            .execute(
                "UPDATE publication_content SET status='present', data=?2, byte_length=?3 WHERE book_id=?1",
                params![id, bytes, i64::try_from(bytes.len()).unwrap()],
            )
            .unwrap();

        assert_eq!(f.run(None), report(1, 0, 0));
    }

    #[test]
    fn an_untrusted_window_is_refused_before_any_work() {
        let mut f = fixture();
        let id = f.import(&epub_of(&package("A")));
        let store: ManagedBackfill = Mutex::new(CatalogBackfill::open(&f.path).unwrap());
        let foreign = WindowId::from_parts("main", Some("https://example.com/"));

        let refused = backfill_for(&store, &f.registry, &foreign, None).unwrap_err();

        assert_eq!(
            serde_json::to_value(refused).unwrap()["code"],
            "caller-authorization-rejected"
        );
        assert_eq!(f.marker(&id), None);
        let trusted = WindowId::from_parts("main", Some("tauri://localhost/index.html"));
        assert_eq!(
            backfill_for(&store, &f.registry, &trusted, None).unwrap(),
            report(1, 0, 0)
        );
    }

    /// Sets a row to what a pre-v5 or older-generation run would have left.
    fn set_marker(f: &Fixture, id: &str, marker: &str, version: Option<i64>) {
        f.sql()
            .execute(
                "UPDATE books SET metadata_checked=?2, metadata_parser_version=?3 WHERE id=?1",
                params![id, marker, version],
            )
            .unwrap();
    }

    fn generation(f: &Fixture, id: &str) -> Option<i64> {
        f.sql()
            .query_row(
                "SELECT metadata_parser_version FROM books WHERE id=?1",
                [id],
                |r| r.get(0),
            )
            .unwrap()
    }

    #[test]
    fn a_failed_row_from_generation_one_is_retried_once_and_can_succeed() {
        let mut f = fixture();
        let id = f.import(&epub_of(&package("Was refused")));
        set_marker(&f, &id, "failed", None);

        assert_eq!(f.run(None), report(1, 0, 0));

        assert_eq!(f.marker(&id).as_deref(), Some("parsed"));
        assert_eq!(generation(&f, &id), Some(i64::from(PARSER_VERSION)));
        assert_eq!(columns(&f, &id).0.as_deref(), Some("Was refused"));
        assert_eq!(f.run(None), report(0, 0, 0));
    }

    #[test]
    fn a_retried_book_that_still_fails_is_marked_with_the_new_generation_and_not_retried() {
        let mut f = fixture();
        let id = f.import(&unreadable_epub("still bad"));
        set_marker(&f, &id, "failed", Some(1));

        assert_eq!(f.run(None), report(0, 0, 1));

        assert_eq!(f.marker(&id).as_deref(), Some("failed"));
        assert_eq!(generation(&f, &id), Some(i64::from(PARSER_VERSION)));
        assert_eq!(f.run(None), report(0, 0, 0));
    }

    #[test]
    fn rows_that_need_no_retry_are_left_alone() {
        let mut f = fixture();
        let parsed_old = f.import(&epub_of(&package("Parsed long ago")));
        let failed_current = f.import(&unreadable_epub("current"));
        let failed_newer = f.import(&unreadable_epub("newer"));
        set_marker(&f, &parsed_old, "parsed", None);
        set_marker(
            &f,
            &failed_current,
            "failed",
            Some(i64::from(PARSER_VERSION)),
        );
        set_marker(
            &f,
            &failed_newer,
            "failed",
            Some(i64::from(PARSER_VERSION) + 1),
        );

        assert_eq!(f.run(None), report(0, 0, 0));

        assert_eq!(columns(&f, &parsed_old).0, None);
        assert_eq!(
            generation(&f, &failed_newer),
            Some(i64::from(PARSER_VERSION) + 1)
        );
    }

    #[test]
    fn retry_candidates_are_counted_as_remaining() {
        let mut f = fixture();
        let first = f.import(&unreadable_epub("one"));
        let second = f.import(&unreadable_epub("two"));
        set_marker(&f, &first, "failed", None);
        set_marker(&f, &second, "failed", Some(1));

        assert_eq!(f.run(Some(1)), report(0, 1, 1));
        assert_eq!(f.run(Some(1)), report(0, 0, 1));
    }

    #[test]
    fn losing_the_race_for_a_row_writes_nothing_and_is_not_counted() {
        let mut f = fixture();
        let good = f.import(&epub_of(&package("Raced")));
        let bad = f.import(&unreadable_epub("raced"));
        let parsed = parse_for_test(&f, &good);

        assert!(f.backfill.record(&good, Some(&parsed)).unwrap());
        assert!(!f.backfill.record(&good, Some(&parsed)).unwrap());
        assert!(!f.backfill.record(&good, None).unwrap());
        assert_eq!(f.marker(&good).as_deref(), Some("parsed"));

        assert!(f.backfill.record(&bad, None).unwrap());
        assert!(!f.backfill.record(&bad, None).unwrap());
        assert!(!f.backfill.record(&bad, Some(&parsed)).unwrap());
        assert_eq!(f.marker(&bad).as_deref(), Some("failed"));
        assert_eq!(columns(&f, &bad).0, None);
    }

    fn parse_for_test(f: &Fixture, id: &str) -> PackageMetadata {
        let bytes: Vec<u8> = f
            .sql()
            .query_row(
                "SELECT data FROM publication_content WHERE book_id=?1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        extract(&bytes).unwrap()
    }

    #[test]
    fn a_package_with_a_doctype_is_read_by_the_backfill() {
        let mut f = fixture();
        let opf = format!(
            "<!DOCTYPE package [<!ENTITY t \"Expanded\">]>{}",
            package("&t;")
        );
        let id = f.import(&epub_of(&opf));

        assert_eq!(f.run(None), report(1, 0, 0));

        assert_eq!(columns(&f, &id).0.as_deref(), Some("&t;"));
    }

    #[test]
    fn check_one_fills_a_leased_book_and_leaves_the_others() {
        let mut fixture = fixture();
        let open = fixture.import(&epub_of(&package("Open")));
        let other = fixture.import(&epub_of(&package("Other")));
        let broken = fixture.import(&unreadable_epub("x"));
        fixture.backfill.check_one(&open).unwrap();
        fixture.backfill.check_one(&broken).unwrap();
        fixture.backfill.check_one("unknown").unwrap();
        assert_eq!(fixture.marker(&open).as_deref(), Some("parsed"));
        assert_eq!(fixture.marker(&other), None);
        assert_eq!(fixture.marker(&broken).as_deref(), Some("failed"));
    }

    #[test]
    fn the_details_of_a_book_never_looked_at_are_complete() {
        let mut fixture = fixture();
        let id = fixture.import(&epub_of(&package("Open")));
        let details = crate::book_details::details(&fixture.backfill, &id).unwrap();
        assert_eq!(
            serde_json::to_value(details).unwrap(),
            serde_json::json!({
                "title": "Stored title", "author": "Stored author", "titleSort": "Open", "subtitle": null,
                "authors": [{ "name": "Italo Calvino", "sort": "Calvino, Italo" }],
                "published": "2001-05", "publisher": "Einaudi", "language": "it",
                "series": "Cosmicomics", "seriesIndex": 3.0,
                "isbn10": "0306406152", "isbn13": "9780306406157",
                "subjects": ["Fiction", "Essays"], "pages": 3
            })
        );
        let error = crate::book_details::details(&fixture.backfill, "unknown").unwrap_err();
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
    }
}
