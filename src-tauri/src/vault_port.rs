// SPDX-License-Identifier: MPL-2.0
//! What the vault commands ask of a platform, and the rules every platform keeps.
//!
//! Desktop and iOS reach the vault through paths (`vault_files.rs`), Android through
//! the documents of the Storage Access Framework (`vault_documents.rs`). `vault.rs`
//! knows only the traits here, so the grant, the settings and the remembered places
//! work the same everywhere.

use crate::obsidian_file::{NoteFileError, NoteTarget};
use crate::settings_store::is_safe_relative_path;
use serde::Deserialize;

/// Bounds of the search for a book's note (OBS-015).
pub(crate) const MAX_SCANNED_NOTES: usize = 5_000;
/// Directory entries of any kind, so a vault full of attachments stays bounded too.
pub(crate) const MAX_SCANNED_ENTRIES: usize = 100_000;
/// Names tried as `name`, `name (2)`, `name (3)`…
pub(crate) const MAX_NAME_ATTEMPTS: u32 = 1_000;
pub(crate) const MAX_STEM_BYTES: usize = 120;
pub(crate) const MAX_NEW_FILE_BYTES: usize = 8 * 1024 * 1024;
pub(crate) const MAX_COVER_BYTES: usize = 5 * 1024 * 1024;
/// Folders suggested for one level of the vault.
const MAX_LISTED_FOLDERS: usize = 1_000;
const MAX_HEAD_BYTES: usize = 16 * 1024;

/// The two files a book has in the vault (OBS-012, OBS-015). Each has its own
/// folder, covers folder and remembered place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum VaultFileKind {
    Note,
    Canvas,
}

impl VaultFileKind {
    pub(crate) fn extension(self) -> &'static str {
        match self {
            Self::Note => "md",
            Self::Canvas => "canvas",
        }
    }

    /// How much of a file [Self::names_book] needs. A note names its book in its
    /// frontmatter. A canvas names it in the id of its centre card, which may be
    /// anywhere in the file, so all of it is read.
    pub(crate) fn search_bytes(self) -> usize {
        match self {
            Self::Note => MAX_HEAD_BYTES,
            Self::Canvas => MAX_NEW_FILE_BYTES,
        }
    }

    /// Whether the start of a file says it is the note or canvas of `book_id`.
    pub(crate) fn names_book(self, start: &[u8], book_id: &str) -> bool {
        let text = String::from_utf8_lossy(start);
        match self {
            Self::Note => claims_book(&text, book_id),
            Self::Canvas => text.contains(&format!("\"minima:book:{book_id}:")),
        }
    }
}

/// A note or canvas found in the vault, ready for one guarded write.
pub(crate) struct VaultFile {
    /// Where to look for it first next time; `None` when that cannot be stored.
    pub(crate) place: Option<String>,
    pub(crate) name: String,
    pub(crate) target: Box<dyn NoteTarget>,
}

/// The files of one book found in a folder.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Found<T = VaultFile> {
    None,
    One(T),
    Several,
}

/// A file just created: its [VaultFile::place] and its name.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct CreatedFile {
    pub(crate) place: Option<String>,
    pub(crate) name: String,
}

/// The granted folder, open for one operation. Folders are safe paths relative to
/// it; a missing one is created on the first write, never by a search.
pub(crate) trait OpenVault {
    /// The file at a stored place, if it still is the book's. Anything else means
    /// "look for it", never an error.
    fn remembered(&self, place: &str, kind: VaultFileKind, book_id: &str) -> Option<VaultFile>;

    /// Search a folder and its subfolders (OBS-015).
    fn find(
        &self,
        folder: &str,
        kind: VaultFileKind,
        book_id: &str,
    ) -> Result<Found, NoteFileError>;

    /// The names of the folders directly inside `folder`, as [listed_folders] keeps
    /// them. A missing folder has none.
    fn folders(&self, folder: &str) -> Result<Vec<String>, NoteFileError>;

    /// Create `<stem>.<extension>`, numbered when the name is taken. Never replaces a file.
    fn create(
        &self,
        folder: &str,
        stem: &str,
        kind: VaultFileKind,
        content: &str,
    ) -> Result<CreatedFile, NoteFileError>;

    /// Write a cover, or keep the file that has its name; returns its vault-relative path.
    fn write_cover(&self, folder: &str, stem: &str, bytes: &[u8]) -> Result<String, NoteFileError>;
}

/// How a platform keeps a folder grant and opens it again. A grant is text only its
/// own host reads; it is stored on this device and never crosses the IPC boundary.
pub(crate) trait VaultHost: Send {
    /// # Errors
    ///
    /// `denied` when the folder is gone or access was withdrawn: the user has to
    /// choose it again, and nothing is created in its place.
    fn open(&self, grant: &str) -> Result<Box<dyn OpenVault>, NoteFileError>;

    /// The folder's display name.
    fn name(&self, grant: &str) -> String;

    /// A folder chosen with the system picker can be placed inside the vault.
    fn picks_inside(&self, grant: &str) -> bool;

    /// A picked folder as a path inside the vault; `invalid-selection` elsewhere.
    fn relative(&self, grant: &str, picked: &str) -> Result<String, NoteFileError>;

    /// A replacement for a grant that opens but is ageing, to be stored in its place.
    fn renewed(&self, _grant: &str) -> Option<String> {
        None
    }

    /// `grant` was stored: access to any earlier folder is no longer needed.
    fn stored(&self, _grant: &str) {}
}

/// Whether the YAML frontmatter at the start of a note holds
/// `minima_id: <book_id>`, quoted or not (Obsidian may rewrite the quotes).
///
/// A single-quote note carries the same `minima_id` and also a
/// `minima_highlight`: it is about the book but is not the book's note.
fn claims_book(head: &str, book_id: &str) -> bool {
    let mut lines = head.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return false;
    }
    let mut claimed = false;
    for line in lines.take_while(|line| line.trim_end() != "---") {
        match line.split_once(':') {
            Some(("minima_highlight", _)) => return false,
            Some(("minima_id", value)) => {
                claimed = value.trim().trim_matches(['"', '\'']) == book_id;
            }
            _ => {}
        }
    }
    claimed
}

/// One file name without its extension, already sanitized by the caller. It is
/// checked again because it crosses the IPC boundary.
pub(crate) fn is_safe_stem(stem: &str) -> bool {
    !stem.is_empty()
        && stem.len() <= MAX_STEM_BYTES
        && !stem.starts_with('.')
        && !stem.contains('/')
        && is_safe_relative_path(stem)
}

/// `<stem>.<extension>`, then `<stem> (2).<extension>` and so on (OBS-001).
pub(crate) fn numbered_names(
    stem: &str,
    kind: VaultFileKind,
) -> impl Iterator<Item = String> + use<'_> {
    let extension = kind.extension();
    (1..=MAX_NAME_ATTEMPTS).map(move |attempt| match attempt {
        1 => format!("{stem}.{extension}"),
        _ => format!("{stem} ({attempt}).{extension}"),
    })
}

/// The folders to suggest among those of one level, in order: not the hidden ones, which
/// hold Obsidian's configuration and its trash, nor a name the settings would refuse.
pub(crate) fn listed_folders(names: impl Iterator<Item = String>) -> Vec<String> {
    let mut names: Vec<_> = names
        .filter(|name| {
            !name.is_empty()
                && !name.starts_with('.')
                && !name.contains('/')
                && is_safe_relative_path(name)
        })
        .collect();
    names.sort_unstable();
    names.truncate(MAX_LISTED_FOLDERS);
    names
}

/// The extension of an image, from its first bytes (OBS-011).
pub(crate) fn cover_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("png")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn note(id: &str) -> String {
        format!("---\ntitle: \"x\"\nminima_id: \"{id}\"\n---\nbody")
    }

    #[test]
    fn frontmatter_identity_is_read_quoted_or_bare_and_only_from_the_frontmatter() {
        for value in [ID.to_owned(), format!("\"{ID}\""), format!("'{ID}'")] {
            assert!(claims_book(&format!("---\nminima_id: {value}\n---\n"), ID));
        }
        assert!(claims_book(
            &format!("\u{feff}---\r\nminima_id: {ID}\r\n---\r\n"),
            ID
        ));
        assert!(!claims_book(&note(OTHER), ID));
        assert!(!claims_book(&format!("minima_id: {ID}"), ID));
        assert!(!claims_book(
            &format!("---\na: b\n---\nminima_id: {ID}"),
            ID
        ));
    }

    #[test]
    fn hidden_and_unusable_folders_are_not_listed() {
        let names = ["b", ".obsidian", "", "a:b", "end.", "a/b", "A b"];
        assert_eq!(
            listed_folders(names.into_iter().map(str::to_owned)),
            ["A b", "b"]
        );
    }

    #[test]
    fn a_quote_note_is_not_the_note_of_its_book() {
        let quote = format!("---\nminima_id: \"{ID}\"\nminima_highlight: \"h\"\n---\n");
        assert!(!claims_book(&quote, ID));
    }
}
