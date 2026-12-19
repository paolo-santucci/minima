// SPDX-License-Identifier: MPL-2.0
//! Dropbox listing: the native request builders and the pure reading of a page.
//!
//! `files/list_folder` with `recursive: true`, continued with
//! `files/list_folder/continue`. Nothing here touches I/O or the store; the driver
//! in `remote_discovery.rs` sends the requests and records the result.
//!
//! # Case
//!
//! Dropbox paths are case-insensitive. The folder prefix is matched on the
//! case-folded forms (`fold_case`, in Rust: SQLite's `lower` folds ASCII only, so
//! a comparison there would miss every non-ASCII name). A file's recorded path keeps its display case
//! (`path_display`), but a `deleted` entry may carry no display path at all, so
//! its path is taken from `path_lower` and matched case-insensitively against the
//! rows. A case-only rename (`Foo.epub` to `foo.epub`) reaches the listing as a
//! changed file at the same lower-case path; the row under the old display case
//! stays until the next full listing retires it. That limitation is accepted: it
//! costs one stale duplicate, never a lost link.

use super::paths::{depth_of, is_discoverable_epub_path, MAX_SAFE_SIZE};
use crate::remote_files_store::{fold_case, ListedFile};
use crate::sync_http::{
    valid_revision, NativeRequest, SyncError, SyncErrorCode, DROPBOX_LIST_FOLDER,
    DROPBOX_LIST_FOLDER_CONTINUE,
};
use serde::Deserialize;
use std::collections::BTreeMap;

/// Entries asked of Dropbox per page.
pub(super) const PAGE_LIMIT: u32 = 2000;
/// The largest reply read for one page.
pub(super) const MAX_PAGE_BYTES: usize = 8 * 1024 * 1024;
pub(super) const MAX_CURSOR_BYTES: usize = 8192;
const MAX_FILE_ID_BYTES: usize = 256;

fn json_request(url: &str, body: serde_json::Value) -> NativeRequest {
    let mut headers = BTreeMap::new();
    headers.insert("content-type".to_string(), "application/json".to_string());
    NativeRequest {
        method: "POST".to_string(),
        url: url.to_string(),
        headers,
        body: Some(body.to_string()),
    }
}

/// `files/list_folder`, recursive, without deleted entries or non-downloadable
/// files. `destination` is the canonical Dropbox folder; the root is `""`.
pub(super) fn list_folder(destination: &str) -> NativeRequest {
    let path = if destination == "/" { "" } else { destination };
    json_request(
        DROPBOX_LIST_FOLDER,
        serde_json::json!({
            "path": path,
            "recursive": true,
            "include_deleted": false,
            "include_non_downloadable_files": false,
            "limit": PAGE_LIMIT,
        }),
    )
}

pub(super) fn list_continue(cursor: &str) -> NativeRequest {
    json_request(
        DROPBOX_LIST_FOLDER_CONTINUE,
        serde_json::json!({ "cursor": cursor }),
    )
}

#[derive(Debug, Deserialize)]
pub(super) struct Entry {
    #[serde(rename = ".tag")]
    pub(super) tag: String,
    path_lower: Option<String>,
    path_display: Option<String>,
    id: Option<String>,
    rev: Option<String>,
    size: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub(super) struct Page {
    pub(super) entries: Vec<Entry>,
    pub(super) cursor: String,
    pub(super) has_more: bool,
}

/// Read one page.
///
/// # Errors
///
/// `provider-request-failed` for a body that is not a page or whose cursor is
/// empty or over 8,192 bytes.
pub(super) fn parse_page(body: &[u8]) -> Result<Page, SyncError> {
    let failed = || SyncError::new(SyncErrorCode::ProviderRequestFailed);
    let page: Page = serde_json::from_slice(body).map_err(|_| failed())?;
    if page.cursor.is_empty() || page.cursor.len() > MAX_CURSOR_BYTES {
        return Err(failed());
    }
    Ok(page)
}

/// A `409` whose error tag is `reset`: the cursor is no longer valid.
pub(super) fn is_reset(body: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .is_some_and(|value| value["error"][".tag"] == "reset")
}

/// The path of a file entry relative to the approved folder, in its display case.
///
/// The folder prefix is matched on the lower-cased forms, then the relative path
/// is taken from `path_display`. `None` for an entry outside the folder, at the
/// folder itself, or missing either path.
pub(super) fn relative(destination: &str, entry: &Entry) -> Option<String> {
    let lower = fold_case(entry.path_lower.as_deref()?);
    let display = entry.path_display.as_deref()?;
    let prefix = if destination == "/" { "" } else { destination };
    let prefix_folded = fold_case(prefix);
    lower.strip_prefix(&prefix_folded)?.strip_prefix('/')?;
    let skip = prefix.chars().count();
    let shown: String = display.chars().take(skip).collect();
    let rest: String = display.chars().skip(skip).collect();
    let relative = rest.strip_prefix('/')?;
    (fold_case(&shown) == prefix_folded && !relative.is_empty()).then(|| relative.to_owned())
}

/// The lower-case path of an entry relative to the approved folder, for a
/// `deleted` entry: it needs no display path, and the rows are matched ignoring
/// case.
pub(super) fn relative_lower(destination: &str, entry: &Entry) -> Option<String> {
    let lower = fold_case(entry.path_lower.as_deref()?);
    let prefix = if destination == "/" { "" } else { destination };
    let relative = lower.strip_prefix(&fold_case(prefix))?.strip_prefix('/')?;
    (!relative.is_empty()).then(|| relative.to_owned())
}

/// Whether an entry names the approved folder itself. A `deleted` entry for it
/// means everything the listing recorded under it is gone. (Never true for the
/// account root, which cannot be deleted.)
pub(super) fn is_folder_itself(destination: &str, entry: &Entry) -> bool {
    destination != "/"
        && entry
            .path_lower
            .as_deref()
            .is_some_and(|lower| fold_case(lower) == fold_case(destination))
}

/// Whether a file entry that [`relative`] could not place under the folder might
/// be an EPUB of the folder: it lies under the folder by its lower-case path (or has
/// none to tell), and its name ends in `.epub` (or is unknown). Such an entry was
/// dropped by accident rather than by rule, so a listing that sweeps must not take
/// its absence for a deletion. An entry outside the folder is not the folder's.
pub(super) fn is_unplaced_epub(destination: &str, entry: &Entry) -> bool {
    entry.tag == "file"
        && (entry.path_lower.is_none() || relative_lower(destination, entry).is_some())
        && entry
            .path_display
            .as_deref()
            .or(entry.path_lower.as_deref())
            .is_none_or(|path| path.to_lowercase().ends_with(".epub"))
}

/// What a file entry becomes in the listing.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Listed {
    /// Not recorded, by rule: not a file, not a discoverable EPUB (another type,
    /// a hidden name, Minima's own object, an unsafe path).
    Skipped,
    /// An EPUB that cannot be recorded for a reason of the entry's data (a size
    /// outside 0 to 2^53-1). The path may be recorded already, so it must not look
    /// deleted: the caller counts it and refuses to sweep.
    Unrecordable,
    /// Left out because it is deeper than the bound.
    TooDeep,
    File(ListedFile),
}

/// Decide what a file entry becomes. A missing or odd revision records the file as
/// unsupported (no revision, no provisional identity).
pub(super) fn listed_file(entry: &Entry, relative: String, max_depth: usize) -> Listed {
    if entry.tag != "file" || !is_discoverable_epub_path(&relative) {
        return Listed::Skipped;
    }
    if depth_of(&relative) > max_depth {
        return Listed::TooDeep;
    }
    let Some(size) = entry.size.filter(|size| (0..=MAX_SAFE_SIZE).contains(size)) else {
        return Listed::Unrecordable;
    };
    Listed::File(ListedFile {
        path: relative,
        revision: entry.rev.clone().filter(|rev| valid_revision(rev)),
        size,
        file_id: entry.id.clone().filter(|id| id.len() <= MAX_FILE_ID_BYTES),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_discovery::fixtures::{file, tagged};

    fn entry(value: serde_json::Value) -> Entry {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn builders_make_posts_with_a_json_body_only() {
        let list = list_folder("/Books");
        assert_eq!(
            (list.method.as_str(), list.url.as_str()),
            ("POST", DROPBOX_LIST_FOLDER)
        );
        let body: serde_json::Value = serde_json::from_str(list.body.as_ref().unwrap()).unwrap();
        assert_eq!(body["path"], "/Books");
        assert_eq!(body["recursive"], true);
        assert_eq!(body["include_deleted"], false);
        assert_eq!(body["limit"], PAGE_LIMIT);
        let root: serde_json::Value =
            serde_json::from_str(list_folder("/").body.as_ref().unwrap()).unwrap();
        assert_eq!(root["path"], "");
        let next = list_continue("cursor-1");
        assert_eq!(next.url, DROPBOX_LIST_FOLDER_CONTINUE);
        assert_eq!(next.body.as_deref(), Some(r#"{"cursor":"cursor-1"}"#));
        for request in [&list, &next] {
            assert_eq!(request.headers.keys().collect::<Vec<_>>(), ["content-type"]);
        }
    }

    #[test]
    fn a_page_needs_a_usable_cursor() {
        let good = br#"{"entries":[],"cursor":"c","has_more":false}"#;
        assert!(parse_page(good).is_ok());
        for bad in [
            &b""[..],
            br#"{"entries":[],"cursor":"","has_more":false}"#,
            br#"{"entries":[]}"#,
            b"not json",
        ] {
            assert_eq!(
                parse_page(bad).err().map(|e| e.code),
                Some(SyncErrorCode::ProviderRequestFailed)
            );
        }
        let long = serde_json::json!({"entries": [], "cursor": "x".repeat(MAX_CURSOR_BYTES + 1), "has_more": false});
        assert!(parse_page(long.to_string().as_bytes()).is_err());
    }

    #[test]
    fn a_reset_is_a_409_error_tag_and_nothing_else() {
        assert!(is_reset(
            br#"{"error_summary":"reset/..","error":{".tag":"reset"}}"#
        ));
        assert!(!is_reset(br#"{"error":{".tag":"path"}}"#));
        assert!(!is_reset(b"reset"));
    }

    #[test]
    fn relative_paths_keep_the_display_case_and_refuse_outside_the_folder() {
        let inside = entry(file("/Books/Sub/B.EPUB", "r", 1));
        assert_eq!(relative("/Books", &inside).as_deref(), Some("Sub/B.EPUB"));
        assert_eq!(relative("/books", &inside).as_deref(), Some("Sub/B.EPUB"));
        assert_eq!(relative("/", &inside).as_deref(), Some("Books/Sub/B.EPUB"));
        assert_eq!(relative("/Other", &inside), None);
        assert_eq!(
            relative("/Book", &inside),
            None,
            "a prefix of a name is not a folder"
        );
        assert_eq!(relative("/Books", &entry(tagged("folder", "/Books"))), None);
        let no_display =
            entry(serde_json::json!({".tag": "deleted", "path_lower": "/books/a.epub"}));
        assert_eq!(relative("/Books", &no_display), None);
        assert_eq!(
            relative_lower("/Books", &no_display).as_deref(),
            Some("a.epub")
        );
        assert_eq!(relative_lower("/Other", &no_display), None);
        assert_eq!(
            relative_lower("/Books", &entry(tagged("deleted", "/Books"))),
            None
        );
    }

    #[test]
    fn a_file_entry_is_recorded_only_when_it_is_a_usable_epub() {
        let at =
            |value: serde_json::Value, path: &str| listed_file(&entry(value), path.to_owned(), 16);
        let Listed::File(listed) = at(file("/B/a.epub", "r1", 5), "a.epub") else {
            panic!("a usable EPUB is recorded");
        };
        assert_eq!((listed.revision.as_deref(), listed.size), (Some("r1"), 5));
        assert_eq!(at(file("/B/a.txt", "r1", 5), "a.txt"), Listed::Skipped);
        assert_eq!(at(tagged("folder", "/B/a.epub"), "a.epub"), Listed::Skipped);
        assert_eq!(
            at(file("/B/a.epub", "r1", -1), "a.epub"),
            Listed::Unrecordable
        );
        let sizeless = serde_json::json!({
            ".tag": "file", "path_lower": "/b/a.epub", "path_display": "/B/a.epub", "rev": "r"
        });
        assert_eq!(
            at(sizeless, "a.epub"),
            Listed::Unrecordable,
            "no size cannot be recorded"
        );
        let huge = file("/B/a.epub", "r1", MAX_SAFE_SIZE + 1);
        assert_eq!(at(huge, "a.epub"), Listed::Unrecordable);
        assert_eq!(
            at(file("/B/.a.epub", "r1", -1), ".a.epub"),
            Listed::Skipped,
            "a hidden name is by rule"
        );
        let Listed::File(odd) = at(file("/B/a.epub", "bad rev!", 5), "a.epub") else {
            panic!("an odd revision is still listed");
        };
        assert_eq!(odd.revision, None, "an odd revision is unsupported");
        let deep = listed_file(
            &entry(file("/B/a/b/c.epub", "r", 1)),
            "a/b/c.epub".to_owned(),
            2,
        );
        assert_eq!(deep, Listed::TooDeep);
    }

    #[test]
    fn non_ascii_folders_match_whatever_the_case_of_either_side() {
        let inside = entry(file("/Édition/Çà/b.epub", "r", 1));
        assert_eq!(relative("/Édition", &inside).as_deref(), Some("Çà/b.epub"));
        assert_eq!(relative("/ÉDITION", &inside).as_deref(), Some("Çà/b.epub"));
        assert_eq!(relative("/édition", &inside).as_deref(), Some("Çà/b.epub"));
        let sigma = entry(serde_json::json!({
            ".tag": "deleted", "path_lower": "/οδος/a.epub"
        }));
        assert_eq!(relative_lower("/ΟΔΟΣ", &sigma).as_deref(), Some("a.epub"));
        assert_eq!(relative_lower("/οδοσ", &sigma).as_deref(), Some("a.epub"));
    }

    #[test]
    fn the_folder_itself_is_recognised_in_any_case_but_never_the_root() {
        let gone = entry(tagged("deleted", "/Books"));
        assert!(is_folder_itself("/Books", &gone));
        assert!(is_folder_itself("/BOOKS", &gone));
        assert!(!is_folder_itself("/Books/Sub", &gone));
        assert!(!is_folder_itself("/", &gone));
        assert!(!is_folder_itself(
            "/Books",
            &entry(tagged("deleted", "/Books/a.epub"))
        ));
        assert!(!is_folder_itself(
            "/Books",
            &entry(serde_json::json!({".tag": "deleted"}))
        ));
    }

    #[test]
    fn a_file_that_could_not_be_placed_is_unplaced_only_if_it_might_be_an_epub() {
        let no_paths = entry(serde_json::json!({".tag": "file", "rev": "r", "size": 1}));
        assert!(
            is_unplaced_epub("/x", &no_paths),
            "no path: the name is unknown"
        );
        let epub = entry(serde_json::json!({".tag": "file", "path_lower": "/x/a.epub"}));
        assert!(
            is_unplaced_epub("/x", &epub),
            "no display path to record it under"
        );
        let outside = entry(serde_json::json!({".tag": "file", "path_lower": "/y/a.epub"}));
        assert!(
            !is_unplaced_epub("/x", &outside),
            "another folder's file is not ours"
        );
        let other = entry(serde_json::json!({
            ".tag": "file", "path_lower": "/x/a.txt", "path_display": "/x/a.txt"
        }));
        assert!(!is_unplaced_epub("/x", &other));
        assert!(!is_unplaced_epub(
            "/x",
            &entry(tagged("folder", "/x/a.epub"))
        ));
        assert!(!is_unplaced_epub(
            "/x",
            &entry(tagged("deleted", "/x/a.epub"))
        ));
    }
}
