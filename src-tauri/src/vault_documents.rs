// SPDX-License-Identifier: MPL-2.0
//! The Obsidian vault as a tree of documents (OBS-007, OBS-009, OBS-011, OBS-015):
//! Android's Storage Access Framework, which has ids and names but no paths.
//!
//! The rules are those of `vault_files.rs`. Two of them need another mechanism here:
//!
//! - A provider numbers a taken name by itself and never replaces a document, but in
//!   its own style. The folder is listed first, so names are numbered as elsewhere.
//!   Shared storage ignores case, so names are compared without it.
//! - A document cannot be replaced by renaming another over it: it is truncated and
//!   written again. A [Recovery] copy of the note is kept in the app's own storage
//!   until the write is complete, so an interrupted one is undone, not lost.

use crate::obsidian_file::{note_text, NoteFileCode, NoteFileError, NoteTarget, MAX_NOTE_BYTES};
use crate::settings_store::is_safe_relative_path;
use crate::vault_port::{
    cover_extension, is_safe_stem, listed_folders, numbered_names, CreatedFile, Found, OpenVault,
    VaultFile, VaultFileKind, MAX_COVER_BYTES, MAX_NEW_FILE_BYTES, MAX_SCANNED_ENTRIES,
    MAX_SCANNED_NOTES,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Bytes asked for in one call while searching; one document is always read.
const SEARCH_BATCH_BYTES: usize = 1024 * 1024;
/// Keeps any name as it is: a provider appends its own extension to other types.
const FILE_TYPE: &str = "application/octet-stream";

fn failure(code: NoteFileCode) -> NoteFileError {
    NoteFileError::new(code)
}

/// One document or folder of the tree.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub(crate) struct Entry {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) folder: bool,
}

/// The granted tree. Ids come from the provider, which refuses one outside the tree.
/// Every method answers `denied` when access was withdrawn.
pub(crate) trait DocumentTree: Send + Sync {
    /// The granted folder's id.
    fn root(&self) -> &str;
    /// `None` when there is no such document.
    fn entry(&self, id: &str) -> Result<Option<Entry>, NoteFileError>;
    fn list(&self, folder: &str) -> Result<Vec<Entry>, NoteFileError>;
    /// The first `limit` bytes of each document, `None` for one that cannot be read.
    fn read(&self, ids: &[&str], limit: usize) -> Result<Vec<Option<Vec<u8>>>, NoteFileError>;
    fn create_folder(&self, parent: &str, name: &str) -> Result<Entry, NoteFileError>;
    /// Create an empty document. The provider may give it another name, never another's.
    fn create(&self, parent: &str, name: &str, mime_type: &str) -> Result<Entry, NoteFileError>;
    /// Replace the content in place. A failure can leave any beginning of `bytes`.
    fn write(&self, id: &str, bytes: &[u8]) -> Result<(), NoteFileError>;
    fn delete(&self, id: &str) -> Result<(), NoteFileError>;
}

/// The note as it was before a write in progress, and what is being written.
#[derive(Serialize, Deserialize)]
struct Kept {
    id: String,
    original: String,
    replacement: String,
}

/// The file in the app's own storage that holds a [Kept] note. One write runs at a time.
#[derive(Clone)]
pub(crate) struct Recovery(PathBuf);

impl Recovery {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self(path)
    }

    fn keep(&self, kept: &Kept) -> std::io::Result<()> {
        let partial = self.0.with_extension("partial");
        let mut file = std::fs::File::create(&partial)?;
        file.write_all(&serde_json::to_vec(kept)?)?;
        file.sync_all()?;
        std::fs::rename(&partial, &self.0)
    }

    /// Put back the note of a write that did not finish. Only a proper beginning of
    /// what was being written counts as unfinished: any other content is somebody's
    /// edit and stays. The copy is kept while the note cannot be reached.
    fn undo_unfinished(&self, tree: &dyn DocumentTree) {
        let Ok(stored) = std::fs::read(&self.0) else {
            return; // the usual case: no write was interrupted
        };
        if let Ok(kept) = serde_json::from_slice::<Kept>(&stored) {
            let current = tree.read(&[&kept.id], MAX_NOTE_BYTES + 1);
            let current = current
                .ok()
                .and_then(|bytes| bytes.into_iter().next().flatten());
            if current.is_none() && tree.entry(&kept.id) != Ok(None) {
                return; // the note is there but cannot be read now
            }
            let replacement = kept.replacement.as_bytes();
            let unfinished = current
                .is_some_and(|now| now.len() < replacement.len() && replacement.starts_with(&now));
            if unfinished && tree.write(&kept.id, kept.original.as_bytes()).is_err() {
                return;
            }
        }
        self.forget();
    }

    fn forget(&self) {
        // A copy that cannot be removed is harmless: its note is complete, so it undoes nothing.
        let _ = std::fs::remove_file(&self.0);
    }
}

/// An existing note of the tree.
struct DocumentNote {
    tree: Arc<dyn DocumentTree>,
    id: String,
    recovery: Recovery,
}

impl NoteTarget for DocumentNote {
    fn read(&self) -> Result<Option<String>, NoteFileError> {
        let bytes = self.tree.read(&[&self.id], MAX_NOTE_BYTES + 1)?;
        bytes
            .into_iter()
            .next()
            .flatten()
            .map(note_text)
            .transpose()
    }

    fn replace(&self, original: &Option<String>, content: &str) -> Result<(), NoteFileError> {
        if content.len() > MAX_NOTE_BYTES {
            return Err(failure(NoteFileCode::TooLarge));
        }
        let Some(current) = self.read()?.filter(|now| Some(now) == original.as_ref()) else {
            return Err(failure(NoteFileCode::Changed));
        };
        if current == content {
            return Ok(());
        }
        self.recovery
            .keep(&Kept {
                id: self.id.clone(),
                original: current,
                replacement: content.to_owned(),
            })
            .map_err(|_| failure(NoteFileCode::Io))?;
        let written = self.tree.write(&self.id, content.as_bytes());
        if written.is_err() {
            self.recovery.undo_unfinished(self.tree.as_ref());
            return written;
        }
        self.recovery.forget();
        Ok(())
    }
}

/// The vault as an open tree.
pub(crate) struct DocumentVault {
    tree: Arc<dyn DocumentTree>,
    recovery: Recovery,
}

/// A folder of the vault and its path, in the names the provider has for it.
struct Folder {
    id: String,
    path: String,
}

impl DocumentVault {
    /// Also undoes a write that was interrupted, before anything reads the note.
    ///
    /// # Errors
    ///
    /// `denied` when the folder is gone or access was withdrawn.
    pub(crate) fn open(
        tree: Arc<dyn DocumentTree>,
        recovery: Recovery,
    ) -> Result<Self, NoteFileError> {
        let root = tree.entry(tree.root())?;
        if !root.is_some_and(|root| root.folder) {
            return Err(failure(NoteFileCode::Denied));
        }
        recovery.undo_unfinished(tree.as_ref());
        Ok(Self { tree, recovery })
    }

    /// Walk a vault-relative folder one name at a time. A missing folder is created
    /// when `create` is set and is `None` otherwise.
    fn folder(&self, relative: &str, create: bool) -> Result<Option<Folder>, NoteFileError> {
        if !is_safe_relative_path(relative) {
            return Err(failure(NoteFileCode::InvalidSelection));
        }
        let mut folder = Folder {
            id: self.tree.root().to_owned(),
            path: String::new(),
        };
        for segment in relative.split('/').filter(|segment| !segment.is_empty()) {
            let next = match named(self.tree.list(&folder.id)?, segment) {
                Some(entry) if entry.folder => entry,
                Some(_) => return Err(failure(NoteFileCode::InvalidSelection)),
                None if create => self.tree.create_folder(&folder.id, segment)?,
                None => return Ok(None),
            };
            folder.path = joined(&folder.path, &next.name);
            folder.id = next.id;
        }
        Ok(Some(folder))
    }

    /// The same for a write, which needs the folder.
    fn folder_for_write(&self, relative: &str) -> Result<Folder, NoteFileError> {
        self.folder(relative, true)?
            .ok_or(failure(NoteFileCode::Io))
    }

    fn file(&self, entry: Entry) -> VaultFile {
        VaultFile {
            place: Some(entry.id.clone()),
            name: entry.name,
            target: Box::new(DocumentNote {
                tree: Arc::clone(&self.tree),
                id: entry.id,
                recovery: self.recovery.clone(),
            }),
        }
    }

    /// Create a document and fill it. One that cannot be filled, or that the provider
    /// gave a name of another kind, is removed again: it is the one created here.
    fn write_new(
        &self,
        folder: &Folder,
        name: &str,
        extension: &str,
        bytes: &[u8],
    ) -> Result<Entry, NoteFileError> {
        let entry = self.tree.create(&folder.id, name, FILE_TYPE)?;
        let written = if has_extension(&entry.name, extension) {
            self.tree.write(&entry.id, bytes)
        } else {
            Err(failure(NoteFileCode::Changed))
        };
        if let Err(error) = written {
            let _ = self.tree.delete(&entry.id); // the write error is the one to report
            return Err(error);
        }
        Ok(entry)
    }
}

impl OpenVault for DocumentVault {
    /// A place is a document id. The provider refuses one that is not in this tree.
    fn remembered(&self, place: &str, kind: VaultFileKind, book_id: &str) -> Option<VaultFile> {
        let entry = self.tree.entry(place).ok()??;
        let start = self.tree.read(&[place], kind.search_bytes()).ok()?;
        let is_the_books = !entry.folder
            && has_extension(&entry.name, kind.extension())
            && kind.names_book(start.first()?.as_ref()?, book_id);
        is_the_books.then(|| self.file(entry))
    }

    /// Names starting with a dot are skipped: they hold Obsidian's configuration and
    /// its trash. A folder that cannot be listed is skipped, but withdrawn access ends
    /// the search. It stops at the second match and at the bounds of `vault_port.rs`.
    fn find(
        &self,
        folder: &str,
        kind: VaultFileKind,
        book_id: &str,
    ) -> Result<Found, NoteFileError> {
        let Some(folder) = self.folder(folder, false)? else {
            return Ok(Found::None);
        };
        let batch = (SEARCH_BATCH_BYTES / kind.search_bytes()).max(1);
        let mut pending = VecDeque::from([folder.id]);
        let mut found = None;
        let (mut notes, mut entries) = (0, 0);
        while let Some(directory) = pending.pop_front() {
            let listing = match self.tree.list(&directory) {
                Err(error) if error == failure(NoteFileCode::Denied) => return Err(error),
                listing => listing.unwrap_or_default(),
            };
            entries += listing.len();
            let (folders, files): (Vec<_>, Vec<_>) = listing
                .into_iter()
                .filter(|entry| !entry.name.starts_with('.'))
                .partition(|entry| entry.folder);
            pending.extend(folders.into_iter().map(|entry| entry.id));
            let files: Vec<_> = files
                .into_iter()
                .filter(|entry| has_extension(&entry.name, kind.extension()))
                .take(MAX_SCANNED_NOTES - notes)
                .collect();
            notes += files.len();
            for files in files.chunks(batch) {
                let ids: Vec<_> = files.iter().map(|entry| entry.id.as_str()).collect();
                let starts = self.tree.read(&ids, kind.search_bytes())?;
                for (entry, start) in files.iter().zip(starts) {
                    if !start.is_some_and(|start| kind.names_book(&start, book_id)) {
                        continue;
                    }
                    if found.replace(entry.clone()).is_some() {
                        return Ok(Found::Several);
                    }
                }
            }
            if entries >= MAX_SCANNED_ENTRIES || notes >= MAX_SCANNED_NOTES {
                break;
            }
        }
        Ok(found.map_or(Found::None, |entry| Found::One(self.file(entry))))
    }

    fn folders(&self, folder: &str) -> Result<Vec<String>, NoteFileError> {
        let Some(folder) = self.folder(folder, false)? else {
            return Ok(Vec::new());
        };
        let entries = self.tree.list(&folder.id)?.into_iter();
        Ok(listed_folders(
            entries.filter(|entry| entry.folder).map(|entry| entry.name),
        ))
    }

    fn create(
        &self,
        folder: &str,
        stem: &str,
        kind: VaultFileKind,
        content: &str,
    ) -> Result<CreatedFile, NoteFileError> {
        if !is_safe_stem(stem) {
            return Err(failure(NoteFileCode::InvalidSelection));
        }
        if content.len() > MAX_NEW_FILE_BYTES {
            return Err(failure(NoteFileCode::TooLarge));
        }
        let folder = self.folder_for_write(folder)?;
        let taken: HashSet<_> = self
            .tree
            .list(&folder.id)?
            .into_iter()
            .map(|entry| entry.name.to_lowercase())
            .collect();
        let name = numbered_names(stem, kind)
            .find(|name| !taken.contains(&name.to_lowercase()))
            .ok_or(failure(NoteFileCode::Changed))?;
        let entry = self.write_new(&folder, &name, kind.extension(), content.as_bytes())?;
        Ok(CreatedFile {
            place: Some(entry.id),
            name: entry.name,
        })
    }

    fn write_cover(&self, folder: &str, stem: &str, bytes: &[u8]) -> Result<String, NoteFileError> {
        if bytes.len() > MAX_COVER_BYTES {
            return Err(failure(NoteFileCode::TooLarge));
        }
        let extension = cover_extension(bytes)
            .filter(|_| is_safe_stem(stem))
            .ok_or(failure(NoteFileCode::InvalidSelection))?;
        let folder = self.folder_for_write(folder)?;
        let name = format!("{stem}.{extension}");
        let entry = match named(self.tree.list(&folder.id)?, &name) {
            Some(entry) if entry.folder => return Err(failure(NoteFileCode::InvalidSelection)),
            Some(entry) => entry, // the user may have replaced it
            None => self.write_new(&folder, &name, extension, bytes)?,
        };
        Ok(joined(&folder.path, &entry.name))
    }
}

/// The entry with this name, or else one that differs only in case, which shared
/// storage treats as the same.
fn named(entries: Vec<Entry>, name: &str) -> Option<Entry> {
    let lowercase = name.to_lowercase();
    let mut close = None;
    for entry in entries {
        if entry.name == name {
            return Some(entry);
        }
        if entry.name.to_lowercase() == lowercase {
            close = Some(entry);
        }
    }
    close
}

/// A folder of the device's storage as a path inside another, by their document ids:
/// `primary:Documents/Vault` and `primary:Documents/Vault/Notes`. `None` elsewhere.
pub(crate) fn path_inside(root: &str, folder: &str) -> Option<String> {
    let rest = folder.strip_prefix(root)?;
    let inside = rest.is_empty() || root.ends_with(':') || rest.starts_with('/');
    Some(rest.trim_start_matches('/').to_owned())
        .filter(|path| inside && is_safe_relative_path(path))
}

fn has_extension(name: &str, extension: &str) -> bool {
    Path::new(name)
        .extension()
        .is_some_and(|ext| ext == extension)
}

fn joined(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        name.to_owned()
    } else {
        format!("{folder}/{name}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::obsidian_file::ExportSession;
    use std::sync::Mutex;

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 1];
    const NOTE: VaultFileKind = VaultFileKind::Note;

    #[derive(Clone)]
    struct Node {
        parent: String,
        entry: Entry,
        bytes: Vec<u8>,
    }

    /// A provider in memory. Ids are numbers, so nothing can mistake one for a path.
    #[derive(Default)]
    struct FakeTree {
        nodes: Mutex<Vec<Node>>,
        /// The next write stops after this many bytes and fails.
        tear_after: Mutex<Option<usize>>,
        /// Writes fail without touching anything.
        read_only: Mutex<bool>,
        withdrawn: Mutex<bool>,
        /// The name the provider insists on for the next document.
        renames_to: Mutex<Option<String>>,
    }

    impl FakeTree {
        fn add(&self, parent: &str, name: &str, folder: bool, bytes: &[u8]) -> Entry {
            let mut nodes = self.nodes.lock().unwrap();
            let entry = Entry {
                id: format!("#{}", nodes.len() + 1),
                name: name.into(),
                folder,
            };
            nodes.push(Node {
                parent: parent.into(),
                entry: entry.clone(),
                bytes: bytes.into(),
            });
            entry
        }

        fn put(&self, path: &str, content: &str) -> String {
            let (folders, name) = path.rsplit_once('/').unwrap_or(("", path));
            let mut parent = "root".to_owned();
            for segment in folders.split('/').filter(|segment| !segment.is_empty()) {
                parent = match named(self.list(&parent).unwrap(), segment) {
                    Some(entry) => entry.id,
                    None => self.add(&parent, segment, true, b"").id,
                };
            }
            self.add(&parent, name, false, content.as_bytes()).id
        }

        fn text(&self, id: &str) -> String {
            let nodes = self.nodes.lock().unwrap();
            let node = nodes.iter().find(|node| node.entry.id == id).unwrap();
            String::from_utf8(node.bytes.clone()).unwrap()
        }

        fn names(&self) -> Vec<String> {
            let nodes = self.nodes.lock().unwrap();
            nodes.iter().map(|node| node.entry.name.clone()).collect()
        }

        fn check(&self) -> Result<(), NoteFileError> {
            match *self.withdrawn.lock().unwrap() {
                true => Err(failure(NoteFileCode::Denied)),
                false => Ok(()),
            }
        }
    }

    impl DocumentTree for FakeTree {
        fn root(&self) -> &str {
            "root"
        }
        fn entry(&self, id: &str) -> Result<Option<Entry>, NoteFileError> {
            self.check()?;
            if id == "root" {
                let (id, name) = (id.to_owned(), "Reading".to_owned());
                return Ok(Some(Entry {
                    id,
                    name,
                    folder: true,
                }));
            }
            let nodes = self.nodes.lock().unwrap();
            Ok(nodes
                .iter()
                .find(|node| node.entry.id == id)
                .map(|node| node.entry.clone()))
        }
        fn list(&self, folder: &str) -> Result<Vec<Entry>, NoteFileError> {
            self.check()?;
            let nodes = self.nodes.lock().unwrap();
            Ok(nodes
                .iter()
                .filter(|node| node.parent == folder)
                .map(|node| node.entry.clone())
                .collect())
        }
        fn read(&self, ids: &[&str], limit: usize) -> Result<Vec<Option<Vec<u8>>>, NoteFileError> {
            self.check()?;
            let nodes = self.nodes.lock().unwrap();
            Ok(ids
                .iter()
                .map(|id| {
                    let node = nodes.iter().find(|node| node.entry.id == *id)?;
                    Some(node.bytes[..node.bytes.len().min(limit)].to_vec())
                })
                .collect())
        }
        fn create_folder(&self, parent: &str, name: &str) -> Result<Entry, NoteFileError> {
            self.check()?;
            Ok(self.add(parent, name, true, b""))
        }
        fn create(&self, parent: &str, name: &str, _: &str) -> Result<Entry, NoteFileError> {
            self.check()?;
            let renamed = self.renames_to.lock().unwrap().take();
            Ok(self.add(parent, renamed.as_deref().unwrap_or(name), false, b""))
        }
        fn write(&self, id: &str, bytes: &[u8]) -> Result<(), NoteFileError> {
            self.check()?;
            if *self.read_only.lock().unwrap() {
                return Err(failure(NoteFileCode::Io));
            }
            let torn = self.tear_after.lock().unwrap().take();
            let mut nodes = self.nodes.lock().unwrap();
            let node = nodes.iter_mut().find(|node| node.entry.id == id).unwrap();
            node.bytes = bytes[..torn.unwrap_or(bytes.len())].to_vec();
            torn.map_or(Ok(()), |_| Err(failure(NoteFileCode::Io)))
        }
        fn delete(&self, id: &str) -> Result<(), NoteFileError> {
            self.nodes
                .lock()
                .unwrap()
                .retain(|node| node.entry.id != id);
            Ok(())
        }
    }

    struct Fixture {
        dir: tempfile::TempDir,
        tree: Arc<FakeTree>,
    }

    impl Fixture {
        fn new() -> Self {
            Self {
                dir: tempfile::tempdir().unwrap(),
                tree: Arc::default(),
            }
        }

        fn recovery(&self) -> PathBuf {
            self.dir.path().join("vault-recovery.json")
        }

        fn try_open(&self) -> Result<DocumentVault, NoteFileError> {
            DocumentVault::open(self.tree.clone(), Recovery::new(self.recovery()))
        }

        fn open(&self) -> DocumentVault {
            self.try_open()
                .unwrap_or_else(|error| panic!("the vault does not open: {error:?}"))
        }

        /// The id of the one note found from the vault's root.
        fn found(&self, folder: &str) -> Option<String> {
            match self.open().find(folder, NOTE, ID).unwrap() {
                Found::One(file) => file.place,
                Found::None => None,
                Found::Several => panic!("several notes"),
            }
        }

        /// Find the book's note and write it, as two exports steps do.
        fn update(&self, content: &str) -> Result<(), NoteFileError> {
            let Found::One(file) = self.open().find("", NOTE, ID)? else {
                panic!("no single note");
            };
            let session = ExportSession::default();
            let selection = serde_json::to_value(session.offer(file.target, file.name)?).unwrap();
            session.write_selected(selection["token"].as_str().unwrap(), content)
        }
    }

    fn body(text: &str) -> String {
        format!("---\nminima_id: \"{ID}\"\n---\n{text}")
    }

    #[test]
    fn a_picked_folder_is_placed_inside_the_vault_by_its_id() {
        let vault = "primary:Documents/Vault";
        for (root, folder, path) in [
            (
                vault,
                "primary:Documents/Vault/Books/Notes",
                Some("Books/Notes"),
            ),
            (vault, vault, Some("")),
            ("1A2B-3C4D:", "1A2B-3C4D:Notes", Some("Notes")),
            (vault, "primary:Documents/Vault 2", None),
            (vault, "primary:Documents", None),
            (vault, "1A2B-3C4D:Documents/Vault/Notes", None),
        ] {
            assert_eq!(path_inside(root, folder).as_deref(), path, "{folder}");
        }
    }

    #[test]
    fn lists_the_folders_of_one_level() {
        let vault = Fixture::new();
        vault.tree.put("Books/Notes/a.md", "");
        vault.tree.put("Books/b.md", "");
        vault.tree.put(".obsidian/app.json", "");
        let open = vault.open();
        assert_eq!(open.folders("").unwrap(), ["Books"]);
        assert_eq!(open.folders("books").unwrap(), ["Notes"]);
        assert!(open.folders("Missing").unwrap().is_empty());
        assert_eq!(
            open.folders("../x").unwrap_err(),
            failure(NoteFileCode::InvalidSelection)
        );
    }

    #[test]
    fn a_vault_without_access_is_denied() {
        let fixture = Fixture::new();
        *fixture.tree.withdrawn.lock().unwrap() = true;
        assert_eq!(
            fixture.try_open().err(),
            Some(failure(NoteFileCode::Denied))
        );
    }

    #[test]
    fn finds_one_note_in_a_subfolder_and_reports_two() {
        let fixture = Fixture::new();
        fixture.tree.put("Notes/other.md", "nothing");
        fixture.tree.put(".trash/old.md", &body("deleted"));
        fixture.tree.put("Notes/list.txt", &body("not a note"));
        assert_eq!(fixture.found("Notes"), None);
        assert_eq!(fixture.found("Missing"), None);
        assert!(!fixture.tree.names().contains(&"Missing".to_owned()));
        let id = fixture.tree.put("Notes/2026/mine.md", &body("x"));
        assert_eq!(fixture.found("Notes"), Some(id));
        fixture.tree.put("Notes/copy.md", &body("y"));
        assert!(matches!(
            fixture.open().find("Notes", NOTE, ID),
            Ok(Found::Several)
        ));
    }

    #[test]
    fn a_note_past_the_first_batch_is_found() {
        let fixture = Fixture::new();
        for index in 0..200 {
            fixture.tree.put(&format!("{index}.md"), "other");
        }
        let id = fixture.tree.put("mine.md", &body("x"));
        assert_eq!(fixture.found(""), Some(id));
    }

    #[test]
    fn a_canvas_is_found_by_its_centre_card() {
        let fixture = Fixture::new();
        let id = fixture
            .tree
            .put("Emma.canvas", &format!(r#"{{"id":"minima:book:{ID}:01"}}"#));
        let found = fixture.open().find("", VaultFileKind::Canvas, ID);
        assert!(matches!(found, Ok(Found::One(file)) if file.place == Some(id)));
    }

    #[test]
    fn a_remembered_note_must_still_be_the_books_note() {
        let fixture = Fixture::new();
        let mine = fixture.tree.put("mine.md", &body("x"));
        let other = fixture.tree.put("other.md", "nothing");
        let vault = fixture.open();
        assert!(vault.remembered(&mine, NOTE, ID).is_some());
        for place in [other.as_str(), "root", "#99"] {
            assert!(vault.remembered(place, NOTE, ID).is_none());
        }
    }

    #[test]
    fn a_new_note_gets_its_folders_and_a_free_name_whatever_the_case() {
        let fixture = Fixture::new();
        let first = fixture.tree.put("Books/emma.MD", "mine");
        let vault = fixture.open();
        let created = vault.create("books/Notes", "Emma", NOTE, "one").unwrap();
        assert_eq!(created.name, "Emma.md");
        assert_eq!(fixture.tree.text(&created.place.unwrap()), "one");
        let created = vault.create("books", "Emma", NOTE, "two").unwrap();
        assert_eq!(created.name, "Emma (2).md");
        assert_eq!(fixture.tree.text(&first), "mine");
        let folders = fixture.tree.names();
        assert!(folders.contains(&"Notes".into()) && !folders.contains(&"books".into()));
    }

    #[test]
    fn unsafe_names_folders_and_sizes_are_refused() {
        let fixture = Fixture::new();
        fixture.tree.put("file", "x");
        let vault = fixture.open();
        let invalid = Err(failure(NoteFileCode::InvalidSelection));
        for (folder, stem) in [("", ".hidden"), ("", "a/b"), ("../x", "a"), ("file", "a")] {
            assert_eq!(vault.create(folder, stem, NOTE, "x"), invalid);
        }
        let large = "a".repeat(MAX_NEW_FILE_BYTES + 1);
        assert_eq!(
            vault.create("", "a", NOTE, &large),
            Err(failure(NoteFileCode::TooLarge))
        );
        assert_eq!(fixture.tree.names(), ["file"]);
    }

    #[test]
    fn a_new_note_that_cannot_be_kept_leaves_nothing() {
        let fixture = Fixture::new();
        let vault = fixture.open();
        *fixture.tree.tear_after.lock().unwrap() = Some(1);
        assert_eq!(
            vault.create("", "Emma", NOTE, "one"),
            Err(failure(NoteFileCode::Io))
        );
        *fixture.tree.renames_to.lock().unwrap() = Some("Emma.md (1)".into());
        assert_eq!(
            vault.create("", "Emma", NOTE, "one"),
            Err(failure(NoteFileCode::Changed))
        );
        assert!(fixture.tree.names().is_empty());
    }

    #[test]
    fn a_cover_is_written_once_and_an_existing_file_is_kept() {
        let fixture = Fixture::new();
        let vault = fixture.open();
        let path = vault.write_cover("Books/Covers", "Emma", JPEG);
        assert_eq!(path, Ok("Books/Covers/Emma.jpg".into()));
        let count = fixture.tree.names().len();
        let again = vault.write_cover("books/covers", "Emma", &[JPEG, b"new"].concat());
        assert_eq!(again, Ok("Books/Covers/Emma.jpg".into()));
        assert_eq!(fixture.tree.names().len(), count);
        assert_eq!(
            vault.write_cover("", "Emma", b"<svg/>"),
            Err(failure(NoteFileCode::InvalidSelection))
        );
    }

    #[test]
    fn an_update_replaces_the_note_and_keeps_no_copy() {
        let fixture = Fixture::new();
        let id = fixture.tree.put("Emma.md", &body("one"));
        fixture.update(&body("two")).unwrap();
        assert_eq!(fixture.tree.text(&id), body("two"));
        assert!(!fixture.recovery().exists());
    }

    #[test]
    fn a_note_changed_or_removed_after_it_was_read_is_left_alone() {
        let fixture = Fixture::new();
        let id = fixture.tree.put("Emma.md", &body("one"));
        let Ok(Found::One(file)) = fixture.open().find("", NOTE, ID) else {
            panic!("no note");
        };
        let original = file.target.read().unwrap();
        fixture.tree.write(&id, b"edited").unwrap();
        let changed = Err(failure(NoteFileCode::Changed));
        assert_eq!(file.target.replace(&original, "mine"), changed);
        assert_eq!(fixture.tree.text(&id), "edited");
        fixture.tree.delete(&id).unwrap();
        assert_eq!(file.target.replace(&original, "mine"), changed);
    }

    #[test]
    fn a_failed_update_puts_the_note_back_at_once() {
        let fixture = Fixture::new();
        let id = fixture.tree.put("Emma.md", &body("one"));
        *fixture.tree.tear_after.lock().unwrap() = Some(9);
        assert_eq!(fixture.update(&body("two")), Err(failure(NoteFileCode::Io)));
        assert_eq!(fixture.tree.text(&id), body("one"));
        assert!(!fixture.recovery().exists());
    }

    /// The app was closed during the write: only the copy knows the whole note.
    #[test]
    fn an_interrupted_update_is_undone_when_the_vault_opens_again() {
        let fixture = Fixture::new();
        let id = fixture.tree.put("Emma.md", &body("one"));
        let interrupted = |now: &str| {
            Recovery::new(fixture.recovery())
                .keep(&Kept {
                    id: id.clone(),
                    original: body("one"),
                    replacement: body("two"),
                })
                .unwrap();
            fixture.tree.write(&id, now.as_bytes()).unwrap();
        };
        for (now, then) in [
            (String::new(), body("one")),
            (body("t"), body("one")),
            (body("two"), body("two")),
            (body("mine"), body("mine")),
        ] {
            interrupted(&now);
            fixture.open();
            assert_eq!(fixture.tree.text(&id), then);
            assert!(!fixture.recovery().exists());
        }

        interrupted("");
        *fixture.tree.read_only.lock().unwrap() = true;
        fixture.open();
        assert!(fixture.recovery().exists(), "kept until it can be undone");
    }
}
