// SPDX-License-Identifier: MPL-2.0
//! File operations inside the Obsidian vault folder the user granted
//! (OBS-007, OBS-009, OBS-011, OBS-015), on the platforms that reach it through
//! paths: desktop and iOS.
//!
//! Every function takes the granted root and paths relative to it, and resolves
//! symbolic links before it reads or writes, so nothing outside the vault is
//! reached. Failures are [NoteFileError] categories: never a path or OS text.
//!
//! New files are created with `create_new`, which cannot replace an existing
//! file on any file system, including the document portal of a Flatpak where an
//! atomic no-replace rename may be missing. Updates of an existing note go through
//! `ExportSession`, the guarded write of the save dialog.

use crate::obsidian_file::{NoteFileCode, NoteFileError, PathNote};
use crate::settings_store::is_safe_relative_path;
use crate::vault_port::{
    cover_extension, is_safe_stem, listed_folders, numbered_names, CreatedFile, Found, OpenVault,
    VaultFile, VaultFileKind, MAX_COVER_BYTES, MAX_NEW_FILE_BYTES, MAX_SCANNED_ENTRIES,
    MAX_SCANNED_NOTES,
};
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Component, Path, PathBuf};

fn invalid() -> NoteFileError {
    NoteFileError::new(NoteFileCode::InvalidSelection)
}

/// The vault as an open folder. Everything it does stays under the canonical root.
pub(crate) struct FolderVault {
    root: PathBuf,
}

impl FolderVault {
    /// See [open_root].
    pub(crate) fn open(root: &Path) -> Result<Self, NoteFileError> {
        open_root(root).map(|root| Self { root })
    }

    /// A folder as a path inside the vault; `invalid-selection` elsewhere.
    pub(crate) fn relative(&self, folder: &Path) -> Result<String, NoteFileError> {
        relative_to(&self.root, &open_root(folder)?).ok_or_else(invalid)
    }

    fn file(&self, path: PathBuf) -> VaultFile {
        VaultFile {
            place: relative_to(&self.root, &path),
            name: file_name(&path),
            target: Box::new(PathNote::new(path)),
        }
    }

    /// A folder for a write, created when it is missing.
    fn folder(&self, relative: &str) -> Result<PathBuf, NoteFileError> {
        resolve_folder(&self.root, relative, true)?.ok_or(NoteFileError::new(NoteFileCode::Io))
    }
}

impl OpenVault for FolderVault {
    /// A place is the path of the file relative to the vault.
    fn remembered(&self, place: &str, kind: VaultFileKind, book_id: &str) -> Option<VaultFile> {
        remembered_file(&self.root, place, kind, book_id).map(|path| self.file(path))
    }

    fn find(
        &self,
        folder: &str,
        kind: VaultFileKind,
        book_id: &str,
    ) -> Result<Found, NoteFileError> {
        let Some(folder) = resolve_folder(&self.root, folder, false)? else {
            return Ok(Found::None);
        };
        Ok(match find_files(&folder, kind, book_id) {
            Found::None => Found::None,
            Found::One(path) => Found::One(self.file(path)),
            Found::Several => Found::Several,
        })
    }

    fn folders(&self, folder: &str) -> Result<Vec<String>, NoteFileError> {
        resolve_folder(&self.root, folder, false)?
            .map_or(Ok(Vec::new()), |folder| subfolders(&self.root, &folder))
    }

    fn create(
        &self,
        folder: &str,
        stem: &str,
        kind: VaultFileKind,
        content: &str,
    ) -> Result<CreatedFile, NoteFileError> {
        let path = create_file(&self.folder(folder)?, stem, kind, content)?;
        Ok(CreatedFile {
            place: relative_to(&self.root, &path),
            name: file_name(&path),
        })
    }

    fn write_cover(&self, folder: &str, stem: &str, bytes: &[u8]) -> Result<String, NoteFileError> {
        let path = write_cover(&self.folder(folder)?, stem, bytes)?;
        relative_to(&self.root, &path).ok_or(NoteFileError::new(NoteFileCode::Io))
    }
}

/// The last segment of a path, for display.
pub(crate) fn file_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or(path.as_os_str())
        .to_string_lossy()
        .into_owned()
}

/// The canonical vault root.
///
/// # Errors
///
/// `denied` when the granted folder no longer exists or cannot be entered: the
/// user has to choose it again, and nothing is created in its place.
fn open_root(root: &Path) -> Result<PathBuf, NoteFileError> {
    let canonical = fs::canonicalize(root).map_err(|_| NoteFileError::new(NoteFileCode::Denied))?;
    if canonical.is_dir() {
        Ok(canonical)
    } else {
        Err(NoteFileError::new(NoteFileCode::Denied))
    }
}

/// Resolve a vault-relative folder under a canonical `root`, one segment at a
/// time so that a link leading out of the vault is refused before anything is
/// created behind it. A missing folder is created when `create` is set and is
/// `None` otherwise.
fn resolve_folder(
    root: &Path,
    relative: &str,
    create: bool,
) -> Result<Option<PathBuf>, NoteFileError> {
    if !is_safe_relative_path(relative) {
        return Err(invalid());
    }
    let mut folder = root.to_path_buf();
    for segment in relative.split('/').filter(|segment| !segment.is_empty()) {
        let next = folder.join(segment);
        match fs::metadata(&next) {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err(invalid()),
            Err(e) if e.kind() == ErrorKind::NotFound && !create => return Ok(None),
            Err(e) if e.kind() == ErrorKind::NotFound => {
                fs::create_dir(&next).map_err(|e| NoteFileError::from_io(&e))?;
            }
            Err(e) => return Err(NoteFileError::from_io(&e)),
        }
        folder = fs::canonicalize(&next).map_err(|e| NoteFileError::from_io(&e))?;
        if !folder.starts_with(root) {
            return Err(invalid());
        }
    }
    Ok(Some(folder))
}

/// `path` relative to the canonical `root`, with `/` separators, or `None` when
/// it lies elsewhere or is not UTF-8.
fn relative_to(root: &Path, path: &Path) -> Option<String> {
    let segments: Option<Vec<&str>> = path
        .strip_prefix(root)
        .ok()?
        .components()
        .map(|component| match component {
            Component::Normal(name) => name.to_str(),
            _ => None,
        })
        .collect();
    segments.map(|segments| segments.join("/"))
}

/// The folders directly inside `folder`. A link counts when it leads to a folder of the
/// vault, as [resolve_folder] would follow it.
fn subfolders(root: &Path, folder: &Path) -> Result<Vec<String>, NoteFileError> {
    let entries = fs::read_dir(folder).map_err(|e| NoteFileError::from_io(&e))?;
    let is_folder = |entry: &fs::DirEntry| {
        entry.file_type().is_ok_and(|kind| {
            kind.is_dir()
                || kind.is_symlink()
                    && fs::canonicalize(entry.path())
                        .is_ok_and(|target| target.starts_with(root) && target.is_dir())
        })
    };
    let names = entries
        .flatten()
        .take(MAX_SCANNED_ENTRIES)
        .filter(is_folder)
        .filter_map(|entry| entry.file_name().into_string().ok());
    Ok(listed_folders(names))
}

/// The remembered note or canvas, if it is still a regular file inside the vault that
/// claims `book_id`. Anything else means "look for it", never an error.
fn remembered_file(
    root: &Path,
    relative: &str,
    kind: VaultFileKind,
    book_id: &str,
) -> Option<PathBuf> {
    let relative = Path::new(relative);
    if !relative
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
    {
        return None;
    }
    let path = root.join(relative);
    let is_file = fs::symlink_metadata(&path).ok()?.file_type().is_file();
    let canonical = fs::canonicalize(&path).ok()?;
    (is_file && canonical.starts_with(root) && file_claims_book(&canonical, kind, book_id))
        .then_some(canonical)
}

/// Search `folder` and its subfolders for the notes, or the canvases, that claim `book_id`.
///
/// Links are not followed and names starting with a dot are skipped: they hold
/// Obsidian's configuration and its trash, where a deleted note must not count.
/// Unreadable entries are skipped. The search stops at the second match and at
/// the bounds above; past them a note counts as not found.
fn find_files(folder: &Path, wanted: VaultFileKind, book_id: &str) -> Found<PathBuf> {
    let mut pending = VecDeque::from([folder.to_path_buf()]);
    let mut found = None;
    let (mut notes, mut entries) = (0, 0);
    while let Some(directory) = pending.pop_front() {
        let Ok(listing) = fs::read_dir(&directory) else {
            continue;
        };
        for entry in listing.flatten() {
            entries += 1;
            if entries > MAX_SCANNED_ENTRIES || notes >= MAX_SCANNED_NOTES {
                return found.map_or(Found::None, Found::One);
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            if kind.is_dir() {
                pending.push_back(path);
            } else if kind.is_file()
                && path
                    .extension()
                    .is_some_and(|ext| ext == wanted.extension())
            {
                notes += 1;
                if !file_claims_book(&path, wanted, book_id) {
                    continue;
                }
                if found.is_some() {
                    return Found::Several;
                }
                found = Some(path);
            }
        }
    }
    found.map_or(Found::None, Found::One)
}

fn file_claims_book(path: &Path, kind: VaultFileKind, book_id: &str) -> bool {
    let mut start = Vec::new();
    fs::File::open(path)
        .and_then(|file| {
            file.take(kind.search_bytes() as u64)
                .read_to_end(&mut start)
        })
        .is_ok_and(|_| kind.names_book(&start, book_id))
}

/// Create a new file and write `bytes`; `AlreadyExists` leaves the existing file
/// alone. A failed write removes the file this call created.
fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    if written.is_err() {
        // Only the file created above is removed, and the write error is the one to report.
        let _ = fs::remove_file(path);
    }
    written
}

/// Create a file named `<stem>.<extension>`, or `<stem> (2).<extension>` and so on when the name
/// is taken (OBS-001). Never replaces a file.
fn create_file(
    folder: &Path,
    stem: &str,
    kind: VaultFileKind,
    content: &str,
) -> Result<PathBuf, NoteFileError> {
    if !is_safe_stem(stem) {
        return Err(invalid());
    }
    if content.len() > MAX_NEW_FILE_BYTES {
        return Err(NoteFileError::new(NoteFileCode::TooLarge));
    }
    for name in numbered_names(stem, kind) {
        let path = folder.join(name);
        match write_new(&path, content.as_bytes()) {
            Ok(()) => return Ok(path),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(NoteFileError::from_io(&e)),
        }
    }
    Err(NoteFileError::new(NoteFileCode::Changed))
}

/// Write a cover as `<stem>.<ext>` and return its path. A file that already has
/// that name is kept, whatever it holds: the user may have replaced it.
fn write_cover(folder: &Path, stem: &str, bytes: &[u8]) -> Result<PathBuf, NoteFileError> {
    if bytes.len() > MAX_COVER_BYTES {
        return Err(NoteFileError::new(NoteFileCode::TooLarge));
    }
    let extension = cover_extension(bytes)
        .filter(|_| is_safe_stem(stem))
        .ok_or_else(invalid)?;
    let path = folder.join(format!("{stem}.{extension}"));
    match write_new(&path, bytes) {
        Ok(()) => Ok(path),
        Err(e) if e.kind() == ErrorKind::AlreadyExists && path.is_file() => Ok(path),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Err(invalid()),
        Err(e) => Err(NoteFileError::from_io(&e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault_port::MAX_STEM_BYTES;
    use std::os::unix::fs::symlink;

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 1];

    fn vault() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = open_root(dir.path()).unwrap();
        (dir, root)
    }

    fn note(id: &str) -> String {
        format!("---\ntitle: \"x\"\nminima_id: \"{id}\"\n---\nbody")
    }

    fn put(root: &Path, relative: &str, content: &str) -> PathBuf {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, content).unwrap();
        path
    }

    #[test]
    fn lists_the_folders_of_one_level_and_links_that_stay_inside() {
        let (_dir, root) = vault();
        let outside = tempfile::tempdir().unwrap();
        put(&root, "Books/Notes/a.md", "");
        put(&root, "Books/Covers/a.jpg", "");
        put(&root, "Books/b.md", "");
        put(&root, ".obsidian/app.json", "");
        symlink(root.join("Books"), root.join("Linked")).unwrap();
        symlink(outside.path(), root.join("Outside")).unwrap();
        let vault = FolderVault { root };
        assert_eq!(vault.folders("").unwrap(), ["Books", "Linked"]);
        assert_eq!(vault.folders("Books").unwrap(), ["Covers", "Notes"]);
        assert!(vault.folders("Missing").unwrap().is_empty());
        assert_eq!(vault.folders("../x").unwrap_err(), invalid());
        assert_eq!(vault.folders("Outside").unwrap_err(), invalid());
    }

    #[test]
    fn a_missing_root_is_denied_and_not_created() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone");
        assert_eq!(
            open_root(&gone).unwrap_err(),
            NoteFileError::new(NoteFileCode::Denied)
        );
        assert!(!gone.exists());
    }

    #[test]
    fn folders_are_created_only_when_asked_and_never_outside_the_vault() {
        let (_dir, root) = vault();
        assert_eq!(resolve_folder(&root, "", false), Ok(Some(root.clone())));
        assert_eq!(resolve_folder(&root, "Books/Notes", false), Ok(None));
        assert!(!root.join("Books").exists());
        assert_eq!(
            resolve_folder(&root, "Books/Notes", true),
            Ok(Some(root.join("Books/Notes")))
        );
        for unsafe_path in ["../x", "/etc", "a//b", "a/./b", "a\\b"] {
            assert_eq!(resolve_folder(&root, unsafe_path, true), Err(invalid()));
        }

        let outside = tempfile::tempdir().unwrap();
        symlink(outside.path(), root.join("link")).unwrap();
        assert_eq!(resolve_folder(&root, "link/new", true), Err(invalid()));
        assert!(!outside.path().join("new").exists());
        put(&root, "file", "x");
        assert_eq!(resolve_folder(&root, "file", true), Err(invalid()));
    }

    #[test]
    fn finds_one_note_in_a_subfolder_and_reports_two() {
        let (_dir, root) = vault();
        put(&root, "other.md", &note(OTHER));
        put(&root, "list.txt", &note(ID));
        assert_eq!(find_files(&root, VaultFileKind::Note, ID), Found::None);
        let moved = put(&root, "Read/2026/mine.md", &note(ID));
        assert_eq!(
            find_files(&root, VaultFileKind::Note, ID),
            Found::One(moved)
        );
        put(&root, "copy.md", &note(ID));
        assert_eq!(find_files(&root, VaultFileKind::Note, ID), Found::Several);
    }

    #[test]
    fn the_search_skips_hidden_folders_and_links() {
        let (_dir, root) = vault();
        put(&root, ".trash/old.md", &note(ID));
        let outside = tempfile::tempdir().unwrap();
        let target = put(outside.path(), "elsewhere.md", &note(ID));
        symlink(&target, root.join("link.md")).unwrap();
        symlink(outside.path(), root.join("linked")).unwrap();
        assert_eq!(find_files(&root, VaultFileKind::Note, ID), Found::None);
    }

    #[test]
    fn identity_past_the_read_bound_is_not_seen() {
        let (_dir, root) = vault();
        let filler = "x: y\n".repeat(4_000);
        put(
            &root,
            "long.md",
            &format!("---\n{filler}minima_id: {ID}\n---\n"),
        );
        assert_eq!(find_files(&root, VaultFileKind::Note, ID), Found::None);
    }

    #[test]
    fn a_remembered_note_must_still_be_the_books_note_inside_the_vault() {
        let (_dir, root) = vault();
        let path = put(&root, "Notes/a.md", &note(ID));
        assert_eq!(
            remembered_file(&root, "Notes/a.md", VaultFileKind::Note, ID),
            Some(path)
        );
        assert_eq!(
            remembered_file(&root, "Notes/a.md", VaultFileKind::Note, OTHER),
            None
        );
        assert_eq!(
            remembered_file(&root, "Notes/gone.md", VaultFileKind::Note, ID),
            None
        );
        let outside = tempfile::tempdir().unwrap();
        let target = put(outside.path(), "b.md", &note(ID));
        symlink(&target, root.join("b.md")).unwrap();
        assert_eq!(
            remembered_file(&root, "b.md", VaultFileKind::Note, ID),
            None
        );
        assert_eq!(
            remembered_file(&root, "../b.md", VaultFileKind::Note, ID),
            None
        );
        assert_eq!(
            remembered_file(&root, target.to_str().unwrap(), VaultFileKind::Note, ID),
            None
        );
    }

    #[test]
    fn a_taken_name_gets_a_number_and_the_file_is_untouched() {
        let (_dir, root) = vault();
        let first = create_file(&root, "Emma - Jane Austen", VaultFileKind::Note, "one").unwrap();
        let second = create_file(&root, "Emma - Jane Austen", VaultFileKind::Note, "two").unwrap();
        let third = create_file(&root, "Emma - Jane Austen", VaultFileKind::Note, "three").unwrap();
        assert_eq!(first, root.join("Emma - Jane Austen.md"));
        assert_eq!(second, root.join("Emma - Jane Austen (2).md"));
        assert_eq!(third, root.join("Emma - Jane Austen (3).md"));
        assert_eq!(fs::read_to_string(first).unwrap(), "one");
    }

    #[test]
    fn unsafe_names_and_oversized_notes_are_refused() {
        let (_dir, root) = vault();
        let long = "a".repeat(MAX_STEM_BYTES + 1);
        for stem in ["", ".hidden", "a/b", "..", "a:b", "end.", long.as_str()] {
            assert_eq!(
                create_file(&root, stem, VaultFileKind::Note, "x"),
                Err(invalid())
            );
            assert_eq!(write_cover(&root, stem, JPEG), Err(invalid()));
        }
        assert_eq!(
            create_file(
                &root,
                "big",
                VaultFileKind::Note,
                &"a".repeat(MAX_NEW_FILE_BYTES + 1)
            ),
            Err(NoteFileError::new(NoteFileCode::TooLarge))
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
    }

    #[test]
    fn a_cover_is_named_by_its_bytes_and_an_existing_file_is_kept() {
        let (_dir, root) = vault();
        let webp = b"RIFF\x04\x00\x00\x00WEBP";
        let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        for (bytes, name) in [
            (JPEG, "c.jpg"),
            (&png, "c.png"),
            (b"GIF89a", "c.gif"),
            (webp, "c.webp"),
        ] {
            assert_eq!(write_cover(&root, "c", bytes), Ok(root.join(name)));
        }
        fs::write(root.join("c.jpg"), "mine").unwrap();
        assert_eq!(write_cover(&root, "c", JPEG), Ok(root.join("c.jpg")));
        assert_eq!(fs::read(root.join("c.jpg")).unwrap(), b"mine");

        assert_eq!(write_cover(&root, "d", b"<svg/>"), Err(invalid()));
        assert_eq!(write_cover(&root, "d", b"RIFF1234WAVE"), Err(invalid()));
        let mut large = JPEG.to_vec();
        large.resize(MAX_COVER_BYTES + 1, 0);
        assert_eq!(
            write_cover(&root, "d", &large),
            Err(NoteFileError::new(NoteFileCode::TooLarge))
        );
    }

    #[test]
    fn relative_paths_use_slashes_and_stay_inside() {
        let root = Path::new("/vault");
        assert_eq!(
            relative_to(root, Path::new("/vault/A/b.md")).as_deref(),
            Some("A/b.md")
        );
        assert_eq!(relative_to(root, root).as_deref(), Some(""));
        assert_eq!(relative_to(root, Path::new("/vaults/b.md")), None);
    }
}
