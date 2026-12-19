// SPDX-License-Identifier: MPL-2.0
//! The path rules of remote discovery (LIB-008), pure and shared by both providers.
//!
//! A path is kept only if it is relative to the approved folder, has no empty, `.` or
//! `..` segment, no backslash or control character and at most 1,024 UTF-8 bytes.
//! The same table of cases (`remote_path_cases.json`) runs through the TypeScript
//! twin in `src/lib/safe-path.ts`. A path only addresses a file inside the
//! authorized folder, never a local path.

use crate::sync_http::{strong_etag, valid_revision, SyncError, SyncErrorCode};
use crate::sync_provider::ProviderKind;

/// Longest path, in UTF-8 bytes, that is recorded.
pub(super) const MAX_PATH_BYTES: usize = 1024;

/// Largest integer that survives a round trip through a JavaScript number.
pub(super) const MAX_SAFE_SIZE: i64 = (1 << 53) - 1;

pub(super) fn is_control(c: char) -> bool {
    matches!(c, '\x00'..='\x1f' | '\x7f')
}

/// Whether a provider path may be kept: relative to the folder, no empty, `.` or
/// `..` segment, no backslash or control character, at most 1,024 UTF-8 bytes.
///
/// The twin of `isSafeRemotePath` in `src/lib/safe-path.ts`; only C0 and DEL are
/// control characters on both sides, which the shared case table pins.
pub(crate) fn is_safe_remote_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= MAX_PATH_BYTES
        && !path.contains('\\')
        && !path.chars().any(is_control)
        && path
            .split('/')
            .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

/// Whether `path` and `revision` can name a listed file of `kind`: a safe relative
/// path, and a revision of the shape that provider lists (a Dropbox `rev`, a WebDAV
/// strong ETag). A read or a recording names a file by these two and nothing else.
///
/// # Errors
///
/// `invalid-remote-path` or `invalid-request`.
pub(crate) fn validate_identity(
    kind: ProviderKind,
    path: &str,
    revision: &str,
) -> Result<(), SyncError> {
    if !is_safe_remote_path(path) {
        return Err(SyncError::new(SyncErrorCode::InvalidRemotePath));
    }
    let shaped = match kind {
        ProviderKind::Dropbox => valid_revision(revision),
        ProviderKind::Webdav => strong_etag(revision),
    };
    if shaped {
        Ok(())
    } else {
        Err(SyncError::new(SyncErrorCode::InvalidRequest))
    }
}

/// Whether discovery considers a path: a safe path ending in `.epub` (any case),
/// with no dot-prefixed segment, that is not one of Minima's own objects.
///
/// The twin of `isDiscoverableEpubPath`.
pub(super) fn is_discoverable_epub_path(path: &str) -> bool {
    if !is_safe_remote_path(path) || path.split('/').any(|segment| segment.starts_with('.')) {
        return false;
    }
    let name = path.rsplit('/').next().unwrap_or(path);
    name.to_ascii_lowercase().ends_with(".epub") && !is_own_object(name)
}

/// `minima-journal-v<N>.json` and `minima-book-v1-<64 lowercase hex>.epub`.
fn is_own_object(name: &str) -> bool {
    let journal = name
        .strip_prefix("minima-journal-v")
        .and_then(|rest| rest.strip_suffix(".json"))
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()));
    let book = name
        .strip_prefix("minima-book-v1-")
        .and_then(|rest| rest.strip_suffix(".epub"))
        .is_some_and(|hex| {
            hex.len() == 64 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        });
    journal || book
}

/// Levels below the folder: `a.epub` is 1, `A/a.epub` is 2.
pub(super) fn depth_of(path: &str) -> usize {
    path.split('/').count()
}

/// The collection a path lies in; `""` for the folder itself.
pub(super) fn parent_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_rules_match_the_table_shared_with_the_typescript_twin() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../remote_path_cases.json")).unwrap();
        assert!(cases.len() > 30);
        for case in cases {
            let path = case["path"].as_str().unwrap();
            assert_eq!(is_safe_remote_path(path), case["safe"], "safe: {path:?}");
            assert_eq!(
                is_discoverable_epub_path(path),
                case["discoverable"],
                "discoverable: {path:?}"
            );
        }
    }

    #[test]
    fn depth_and_parent_follow_the_slashes() {
        assert_eq!((depth_of("a.epub"), depth_of("A/B/a.epub")), (1, 3));
        assert_eq!((parent_of("a.epub"), parent_of("A/B/a.epub")), ("", "A/B"));
    }
}
