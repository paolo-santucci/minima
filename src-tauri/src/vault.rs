// SPDX-License-Identifier: MPL-2.0
//! The Obsidian vault grant and the commands that export into it (OBS-009).
//!
//! The user chooses the vault folder once with the system picker. Its path is
//! kept here, in a device-local table, and never crosses the IPC boundary: the
//! WebView sees the folder's display name and names a file only by a stem. The
//! folder inside the vault is read from the settings table on this side.
//!
//! Mobile platforms have no folder grant yet: `read_vault` answers
//! `supported: false` there and every other command `unavailable`.

use crate::obsidian_file::{NoteFileCode, NoteFileError, NoteSelection};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

/// What the WebView may know about the grant.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VaultView {
    /// This platform can grant a vault folder.
    supported: bool,
    /// Last segment of the granted folder, `None` before a choice.
    name: Option<String>,
    /// The granted folder can be opened now.
    reachable: bool,
    /// A folder chosen with the system picker can be placed inside the vault. A
    /// Flatpak portal gives each chosen folder a path of its own, so it cannot.
    folder_picker: bool,
}

/// `{ status: "missing" | "ambiguous" }`, or `{ status: "found", token, content,
/// filename }` whose token `write_obsidian_note` accepts once.
#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub(crate) enum NoteLookup {
    Missing,
    Ambiguous,
    Found(NoteSelection),
}

/// The two files a book has in the vault (OBS-012, OBS-015). Each has its own
/// folder, covers folder and remembered place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum VaultFileKind {
    Note,
    Canvas,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NewVaultNote {
    kind: VaultFileKind,
    book_id: String,
    stem: String,
    content: String,
}

/// One highlight as a note of its own (OBS-014). It belongs to no lookup, so it names no book.
#[derive(Debug, Deserialize)]
pub(crate) struct NewVaultQuote {
    stem: String,
    content: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct VaultCover {
    /// The file that will show the cover.
    kind: VaultFileKind,
    stem: String,
    /// The image, base64.
    encoded: String,
}

#[cfg(desktop)]
impl VaultFileKind {
    pub(crate) fn extension(self) -> &'static str {
        match self {
            Self::Note => "md",
            Self::Canvas => "canvas",
        }
    }
}

#[cfg(desktop)]
pub(crate) use desktop::VaultStore;

#[cfg(desktop)]
mod desktop {
    use super::*;
    use crate::obsidian_file::ExportSession;
    use crate::vault_files::{self, Found, MAX_COVER_BYTES};
    use base64::{engine::general_purpose::STANDARD, Engine};
    use rusqlite::{params, Connection, OptionalExtension};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;

    const NOTES_FOLDER: &str = "obsidian.notesFolder";
    const COVERS_FOLDER: &str = "obsidian.coversFolder";
    const CANVAS_FOLDER: &str = "map.canvasFolder";
    const CANVAS_COVERS_FOLDER: &str = "map.coversFolder";
    const QUOTES_FOLDER: &str = "quote.folder";
    const MAX_COVER_ENCODED: usize = MAX_COVER_BYTES.div_ceil(3) * 4;

    fn io() -> NoteFileError {
        NoteFileError::new(NoteFileCode::Io)
    }

    impl VaultFileKind {
        /// Its `kind` in `note_destinations`.
        fn stored(self) -> &'static str {
            match self {
                Self::Note => "note",
                Self::Canvas => "canvas",
            }
        }

        fn folder_key(self) -> &'static str {
            match self {
                Self::Note => NOTES_FOLDER,
                Self::Canvas => CANVAS_FOLDER,
            }
        }

        fn covers_key(self) -> &'static str {
            match self {
                Self::Note => COVERS_FOLDER,
                Self::Canvas => CANVAS_COVERS_FOLDER,
            }
        }
    }

    /// The grant and the remembered note of each book. Device-local: no table
    /// read or written here has a sync trigger.
    pub(crate) struct VaultStore(Connection);
    pub(super) type ManagedVault = Mutex<VaultStore>;

    impl VaultStore {
        /// Open the shared database. `settings` and `note_destinations` come from
        /// the catalog migration that `LibraryStore::open` runs first.
        pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
            Self::initialize(Connection::open(path)?)
        }

        pub(super) fn initialize(connection: Connection) -> rusqlite::Result<Self> {
            connection.busy_timeout(Duration::from_secs(5))?;
            connection.execute_batch(include_str!("vault_schema.sql"))?;
            Ok(Self(connection))
        }

        pub(super) fn granted(&self) -> Result<Option<PathBuf>, NoteFileError> {
            self.0
                .query_row("SELECT path FROM vault_grant WHERE id = 1", [], |row| {
                    row.get::<_, String>(0)
                })
                .optional()
                .map(|path| path.map(PathBuf::from))
                .map_err(|_| io())
        }

        /// Replace the grant. Remembered notes stay: each is checked against the
        /// new vault before use.
        pub(super) fn grant(&self, root: &Path) -> Result<(), NoteFileError> {
            let path = root
                .to_str()
                .ok_or(NoteFileError::new(NoteFileCode::InvalidSelection))?;
            self.0
                .execute(
                    "INSERT INTO vault_grant (id, path) VALUES (1, ?1)
                     ON CONFLICT(id) DO UPDATE SET path = excluded.path",
                    [path],
                )
                .map(|_| ())
                .map_err(|_| io())
        }

        /// The canonical root of the grant; `denied` when there is none or it is gone.
        fn root(&self) -> Result<PathBuf, NoteFileError> {
            let granted = self
                .granted()?
                .ok_or(NoteFileError::new(NoteFileCode::Denied))?;
            vault_files::open_root(&granted)
        }

        /// A folder setting as text; the default of both folders is empty.
        fn folder(&self, key: &str) -> Result<String, NoteFileError> {
            let stored: Option<String> = self
                .0
                .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                    row.get(0)
                })
                .optional()
                .map_err(|_| io())?;
            stored.map_or(Ok(String::new()), |json| {
                serde_json::from_str(&json).map_err(|_| io())
            })
        }

        fn remembered(
            &self,
            kind: VaultFileKind,
            book_id: &str,
        ) -> Result<Option<String>, NoteFileError> {
            self.0
                .query_row(
                    "SELECT path FROM note_destinations WHERE book_id = ?1 AND kind = ?2",
                    [book_id, kind.stored()],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|_| io())
        }

        /// A path that is not UTF-8 is not remembered; the next export searches again.
        fn remember(
            &self,
            kind: VaultFileKind,
            book_id: &str,
            root: &Path,
            note: &Path,
        ) -> Result<(), NoteFileError> {
            let Some(relative) = vault_files::relative_to(root, note) else {
                return Ok(());
            };
            self.0
                .execute(
                    "INSERT INTO note_destinations (book_id, kind, path) VALUES (?1, ?2, ?3)
                     ON CONFLICT(book_id, kind) DO UPDATE SET path = excluded.path",
                    params![book_id, kind.stored(), relative],
                )
                .map(|_| ())
                .map_err(|_| io())
        }

        pub(super) fn view(&self) -> Result<VaultView, NoteFileError> {
            let granted = self.granted()?;
            Ok(VaultView {
                supported: true,
                name: granted.as_deref().map(display_name),
                reachable: granted
                    .as_deref()
                    .is_some_and(|root| vault_files::open_root(root).is_ok()),
                folder_picker: granted.as_deref().is_some_and(|root| !is_portal_path(root)),
            })
        }

        /// OBS-015: the remembered note or canvas first, then a bounded search of its
        /// folder. A match is registered in `session` for one guarded write.
        pub(super) fn find(
            &self,
            session: &ExportSession,
            kind: VaultFileKind,
            book_id: &str,
        ) -> Result<NoteLookup, NoteFileError> {
            require_book_id(book_id)?;
            let root = self.root()?;
            if let Some(note) = self
                .remembered(kind, book_id)?
                .and_then(|relative| vault_files::remembered_file(&root, &relative, kind, book_id))
            {
                return session
                    .select_kind(note, kind.extension())
                    .map(NoteLookup::Found);
            }
            let relative = self.folder(kind.folder_key())?;
            let Some(folder) = vault_files::resolve_folder(&root, &relative, false)? else {
                return Ok(NoteLookup::Missing);
            };
            match vault_files::find_files(&folder, kind, book_id) {
                Found::None => Ok(NoteLookup::Missing),
                Found::Several => Ok(NoteLookup::Ambiguous),
                Found::One(note) => {
                    self.remember(kind, book_id, &root, &note)?;
                    session
                        .select_kind(note, kind.extension())
                        .map(NoteLookup::Found)
                }
            }
        }

        /// Create the note or canvas of a book and remember it. Returns its file name.
        pub(super) fn create(&self, note: &NewVaultNote) -> Result<String, NoteFileError> {
            require_book_id(&note.book_id)?;
            let root = self.root()?;
            let relative = self.folder(note.kind.folder_key())?;
            let folder = vault_files::resolve_folder(&root, &relative, true)?.ok_or_else(io)?;
            let path = vault_files::create_file(&folder, &note.stem, note.kind, &note.content)?;
            self.remember(note.kind, &note.book_id, &root, &path)?;
            Ok(display_name(&path))
        }

        /// Create the note of a single quote and return its file name. It is not
        /// remembered: a quote is a snapshot no later export looks for.
        pub(super) fn create_quote(&self, quote: &NewVaultQuote) -> Result<String, NoteFileError> {
            let root = self.root()?;
            let mut quotes = self.folder(QUOTES_FOLDER)?;
            if quotes.is_empty() {
                quotes = self.folder(NOTES_FOLDER)?; // empty means "same as the notes" (UX-017)
            }
            let folder = vault_files::resolve_folder(&root, &quotes, true)?.ok_or_else(io)?;
            let path = vault_files::create_file(
                &folder,
                &quote.stem,
                VaultFileKind::Note,
                &quote.content,
            )?;
            Ok(display_name(&path))
        }

        /// Write a cover and return its vault-relative path.
        pub(super) fn write_cover(&self, cover: &VaultCover) -> Result<String, NoteFileError> {
            if cover.encoded.len() > MAX_COVER_ENCODED {
                return Err(NoteFileError::new(NoteFileCode::TooLarge));
            }
            let covers = self.folder(cover.kind.covers_key())?;
            let bytes = STANDARD
                .decode(&cover.encoded)
                .ok()
                .filter(|_| !covers.is_empty()) // an empty folder means "export no covers"
                .ok_or(NoteFileError::new(NoteFileCode::InvalidSelection))?;
            let root = self.root()?;
            let folder = vault_files::resolve_folder(&root, &covers, true)?.ok_or_else(io)?;
            let path = vault_files::write_cover(&folder, &cover.stem, &bytes)?;
            vault_files::relative_to(&root, &path).ok_or_else(io)
        }

        /// A picked folder as a path inside the vault; `invalid-selection` elsewhere.
        pub(super) fn relative_folder(&self, picked: &Path) -> Result<String, NoteFileError> {
            let root = self.root()?;
            let picked = vault_files::open_root(picked)?;
            vault_files::relative_to(&root, &picked)
                .ok_or(NoteFileError::new(NoteFileCode::InvalidSelection))
        }
    }

    fn require_book_id(id: &str) -> Result<(), NoteFileError> {
        let valid = id.len() == 64 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        valid
            .then_some(())
            .ok_or(NoteFileError::new(NoteFileCode::InvalidSelection))
    }

    fn display_name(path: &Path) -> String {
        path.file_name()
            .unwrap_or(path.as_os_str())
            .to_string_lossy()
            .into_owned()
    }

    /// `/run/user/<uid>/doc/<id>/<name>`: a folder shared through the document portal.
    fn is_portal_path(path: &Path) -> bool {
        path.strip_prefix("/run/user")
            .ok()
            .and_then(|rest| rest.components().nth(1))
            .is_some_and(|component| component.as_os_str() == "doc")
    }

    /// Run `work` with the store on the blocking pool: it may wait on SQLite and
    /// read thousands of files.
    pub(super) async fn with_store<T: Send + 'static>(
        app: AppHandle,
        work: impl FnOnce(&AppHandle, &VaultStore) -> Result<T, NoteFileError> + Send + 'static,
    ) -> Result<T, NoteFileError> {
        tauri::async_runtime::spawn_blocking(move || {
            let store = app.state::<ManagedVault>();
            let store = store.lock().map_err(|_| io())?;
            work(&app, &store)
        })
        .await
        .map_err(|_| io())?
    }

    /// Open the system folder picker, starting at `start` when it is given. The
    /// store is not locked while the dialog is open.
    pub(super) async fn pick(
        app: &AppHandle,
        start: Option<PathBuf>,
    ) -> Result<Option<PathBuf>, NoteFileError> {
        let mut dialog = app.dialog().file();
        if let Some(start) = start {
            dialog = dialog.set_directory(start);
        }
        tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
            .await
            .map_err(|_| io())?
            .map(|picked| picked.into_path().map_err(|_| io()))
            .transpose()
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::fs;

        const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

        fn store() -> VaultStore {
            let mut connection = Connection::open_in_memory().unwrap();
            crate::content_store::migrate(&mut connection).unwrap();
            crate::catalog_schema::migrate(&mut connection).unwrap();
            VaultStore::initialize(connection).unwrap()
        }

        fn granted() -> (tempfile::TempDir, VaultStore) {
            let dir = tempfile::tempdir().unwrap();
            let store = store();
            store.grant(dir.path()).unwrap();
            (dir, store)
        }

        fn set(store: &VaultStore, key: &str, folder: &str) {
            store
                .0
                .execute(
                    "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
                    params![key, serde_json::json!(folder).to_string()],
                )
                .unwrap();
        }

        fn new_note(content: &str) -> NewVaultNote {
            NewVaultNote {
                kind: VaultFileKind::Note,
                book_id: ID.into(),
                stem: "Emma".into(),
                content: content.into(),
            }
        }

        fn body(text: &str) -> String {
            format!("---\nminima_id: \"{ID}\"\n---\n{text}")
        }

        fn denied<T: std::fmt::Debug>(result: Result<T, NoteFileError>) {
            assert_eq!(
                result.unwrap_err(),
                NoteFileError::new(NoteFileCode::Denied)
            );
        }

        #[test]
        fn the_view_names_the_folder_and_never_its_path() {
            let store = store();
            let empty = store.view().unwrap();
            assert_eq!((empty.supported, &empty.name), (true, &None));

            let dir = tempfile::tempdir().unwrap();
            let vault = dir.path().join("Reading");
            fs::create_dir(&vault).unwrap();
            store.grant(&vault).unwrap();
            assert_eq!(
                serde_json::to_value(store.view().unwrap()).unwrap(),
                serde_json::json!({ "supported": true, "name": "Reading", "reachable": true, "folderPicker": true })
            );
            fs::remove_dir(&vault).unwrap();
            assert!(!store.view().unwrap().reachable);
        }

        #[test]
        fn without_a_reachable_vault_every_export_is_denied() {
            let session = ExportSession::default();
            let cover = VaultCover {
                kind: VaultFileKind::Note,
                stem: "c".into(),
                encoded: STANDARD.encode([0xFF, 0xD8, 0xFF]),
            };
            let none = store();
            set(&none, COVERS_FOLDER, "Covers");
            let (dir, gone) = granted();
            set(&gone, COVERS_FOLDER, "Covers");
            dir.close().unwrap();
            for store in [none, gone] {
                denied(store.find(&session, VaultFileKind::Note, ID));
                denied(store.create(&new_note("x")));
                denied(store.write_cover(&cover));
            }
        }

        #[test]
        fn a_created_note_is_found_again_and_updated_through_the_guarded_write() {
            let (dir, store) = granted();
            set(&store, NOTES_FOLDER, "Books/Notes");
            let session = ExportSession::default();
            assert!(matches!(
                store.find(&session, VaultFileKind::Note, ID),
                Ok(NoteLookup::Missing)
            ));
            assert!(
                !dir.path().join("Books").exists(),
                "a search creates nothing"
            );

            assert_eq!(store.create(&new_note(&body("one"))).unwrap(), "Emma.md");
            let Ok(NoteLookup::Found(selection)) = store.find(&session, VaultFileKind::Note, ID)
            else {
                panic!("the created note was not found");
            };
            let wire = serde_json::to_value(NoteLookup::Found(selection)).unwrap();
            assert_eq!(wire["status"], "found");
            assert_eq!(wire["content"], body("one"));
            session
                .write_selected(wire["token"].as_str().unwrap(), &body("two"))
                .unwrap();
            assert_eq!(
                fs::read_to_string(dir.path().join("Books/Notes/Emma.md")).unwrap(),
                body("two")
            );
        }

        #[test]
        fn a_moved_note_is_found_and_remembered_at_its_new_place() {
            let (dir, store) = granted();
            let session = ExportSession::default();
            store.create(&new_note(&body("x"))).unwrap();
            fs::create_dir(dir.path().join("Read")).unwrap();
            fs::rename(dir.path().join("Emma.md"), dir.path().join("Read/E.md")).unwrap();
            assert!(matches!(
                store.find(&session, VaultFileKind::Note, ID),
                Ok(NoteLookup::Found(_))
            ));
            assert_eq!(
                store
                    .remembered(VaultFileKind::Note, ID)
                    .unwrap()
                    .as_deref(),
                Some("Read/E.md")
            );
        }

        #[test]
        fn two_notes_of_one_book_are_ambiguous() {
            let (dir, store) = granted();
            fs::write(dir.path().join("a.md"), body("a")).unwrap();
            fs::write(dir.path().join("b.md"), body("b")).unwrap();
            assert!(matches!(
                store.find(&ExportSession::default(), VaultFileKind::Note, ID),
                Ok(NoteLookup::Ambiguous)
            ));
        }

        #[test]
        fn a_canvas_has_its_own_folder_covers_and_place() {
            let (dir, store) = granted();
            let session = ExportSession::default();
            set(&store, NOTES_FOLDER, "Notes");
            set(&store, CANVAS_FOLDER, "Maps");
            set(&store, CANVAS_COVERS_FOLDER, "Maps/Covers");
            store.create(&new_note(&body("x"))).unwrap();
            assert!(matches!(
                store.find(&session, VaultFileKind::Canvas, ID),
                Ok(NoteLookup::Missing)
            ));

            let content = format!(r#"{{"nodes":[{{"id":"minima:book:{ID}:0123456789abcdef"}}]}}"#);
            let canvas = NewVaultNote {
                kind: VaultFileKind::Canvas,
                stem: "Emma - Map".into(),
                ..new_note(&content)
            };
            assert_eq!(store.create(&canvas).unwrap(), "Emma - Map.canvas");
            let moved = dir.path().join("Maps/Emma.canvas");
            fs::rename(dir.path().join("Maps/Emma - Map.canvas"), &moved).unwrap();
            let Ok(NoteLookup::Found(selection)) = store.find(&session, VaultFileKind::Canvas, ID)
            else {
                panic!("the renamed canvas was not found");
            };
            let wire = serde_json::to_value(NoteLookup::Found(selection)).unwrap();
            session
                .write_selected(wire["token"].as_str().unwrap(), "{}")
                .unwrap();
            assert_eq!(fs::read_to_string(&moved).unwrap(), "{}");

            let cover = VaultCover {
                kind: VaultFileKind::Canvas,
                stem: "Emma".into(),
                encoded: STANDARD.encode([0xFF, 0xD8, 0xFF]),
            };
            assert_eq!(store.write_cover(&cover).unwrap(), "Maps/Covers/Emma.jpg");
            assert_eq!(
                store
                    .remembered(VaultFileKind::Note, ID)
                    .unwrap()
                    .as_deref(),
                Some("Notes/Emma.md")
            );
        }

        #[test]
        fn a_quote_goes_to_its_folder_or_the_notes_folder_and_never_replaces_one() {
            let (dir, store) = granted();
            let quote = |content: &str| NewVaultQuote {
                stem: "Emma - 2026-01-02".into(),
                content: content.into(),
            };
            set(&store, NOTES_FOLDER, "Notes");
            store.create_quote(&quote("one")).unwrap();
            assert!(dir.path().join("Notes/Emma - 2026-01-02.md").is_file());
            set(&store, QUOTES_FOLDER, "Quotes");
            store.create_quote(&quote("two")).unwrap();
            assert_eq!(
                store.create_quote(&quote("three")).unwrap(),
                "Emma - 2026-01-02 (2).md"
            );
            let first = dir.path().join("Quotes/Emma - 2026-01-02.md");
            assert_eq!(fs::read_to_string(first).unwrap(), "two");
        }

        #[test]
        fn a_quote_is_not_the_note_of_its_book() {
            let (_dir, store) = granted();
            let content = format!("---\nminima_id: \"{ID}\"\nminima_highlight: \"h\"\n---\n");
            let stem = "Emma".into();
            store
                .create_quote(&NewVaultQuote { stem, content })
                .unwrap();
            assert!(matches!(
                store.find(&ExportSession::default(), VaultFileKind::Note, ID),
                Ok(NoteLookup::Missing)
            ));
        }

        #[test]
        fn a_quote_without_a_vault_is_denied() {
            let quote = NewVaultQuote {
                stem: "Emma".into(),
                content: String::new(),
            };
            denied(store().create_quote(&quote));
        }

        #[test]
        fn a_cover_lands_in_its_folder_and_an_empty_setting_exports_none() {
            let (dir, store) = granted();
            let cover = VaultCover {
                kind: VaultFileKind::Note,
                stem: "Emma".into(),
                encoded: STANDARD.encode([0xFF, 0xD8, 0xFF]),
            };
            assert_eq!(
                store.write_cover(&cover).unwrap_err(),
                NoteFileError::new(NoteFileCode::InvalidSelection)
            );
            set(&store, COVERS_FOLDER, "Books/Covers");
            assert_eq!(store.write_cover(&cover).unwrap(), "Books/Covers/Emma.jpg");
            assert!(dir.path().join("Books/Covers/Emma.jpg").is_file());
        }

        #[test]
        fn a_picked_folder_must_be_inside_the_vault() {
            let (dir, store) = granted();
            let inside = dir.path().join("Books/Notes");
            fs::create_dir_all(&inside).unwrap();
            assert_eq!(store.relative_folder(&inside).unwrap(), "Books/Notes");
            assert_eq!(store.relative_folder(dir.path()).unwrap(), "");
            let outside = tempfile::tempdir().unwrap();
            assert_eq!(
                store.relative_folder(outside.path()).unwrap_err(),
                NoteFileError::new(NoteFileCode::InvalidSelection)
            );
        }

        #[test]
        fn a_malformed_book_id_is_refused() {
            let (_dir, store) = granted();
            for id in ["", "a", &"A".repeat(64), &"/".repeat(64)] {
                assert!(store
                    .find(&ExportSession::default(), VaultFileKind::Note, id)
                    .is_err());
            }
        }

        #[test]
        fn portal_paths_offer_no_inner_folder_picker() {
            assert!(is_portal_path(Path::new("/run/user/1000/doc/ab12/Reading")));
            assert!(!is_portal_path(Path::new("/home/doc/Reading")));
            assert!(!is_portal_path(Path::new("/run/user/1000/other/doc")));
        }
    }
}

/// The state of the grant. Reads only; opens no dialog.
#[tauri::command]
pub(crate) async fn read_vault(app: AppHandle) -> Result<VaultView, NoteFileError> {
    #[cfg(desktop)]
    {
        desktop::with_store(app, |_, store| store.view()).await
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(VaultView::default())
    }
}

/// Open the system picker and store the chosen folder. `None` when cancelled,
/// which keeps the previous grant.
#[tauri::command]
pub(crate) async fn choose_vault_folder(
    app: AppHandle,
) -> Result<Option<VaultView>, NoteFileError> {
    #[cfg(desktop)]
    {
        let Some(root) = desktop::pick(&app, None).await? else {
            return Ok(None);
        };
        desktop::with_store(app, move |_, store| {
            crate::vault_files::open_root(&root)?;
            store.grant(&root)?;
            store.view().map(Some)
        })
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err(NoteFileError::new(NoteFileCode::Unavailable))
    }
}

/// Open the system picker at the vault and return the chosen folder relative to
/// it. `None` when cancelled; `invalid-selection` for a folder elsewhere.
#[tauri::command]
pub(crate) async fn choose_vault_subfolder(
    app: AppHandle,
) -> Result<Option<String>, NoteFileError> {
    #[cfg(desktop)]
    {
        let root = desktop::with_store(app.clone(), |_, store| store.granted()).await?;
        let Some(picked) = desktop::pick(&app, root).await? else {
            return Ok(None);
        };
        desktop::with_store(app, move |_, store| {
            store.relative_folder(&picked).map(Some)
        })
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err(NoteFileError::new(NoteFileCode::Unavailable))
    }
}

/// Find the note or canvas of a book (OBS-015).
#[tauri::command]
pub(crate) async fn find_vault_note(
    app: AppHandle,
    kind: VaultFileKind,
    book_id: String,
) -> Result<NoteLookup, NoteFileError> {
    #[cfg(desktop)]
    {
        use tauri::Manager;
        desktop::with_store(app, move |app, store| {
            store.find(
                app.state::<crate::obsidian_file::ExportSession>().inner(),
                kind,
                &book_id,
            )
        })
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, kind, book_id);
        Err(NoteFileError::new(NoteFileCode::Unavailable))
    }
}

/// Create the note or canvas of a book in its folder; returns the file name used.
#[tauri::command]
pub(crate) async fn create_vault_note(
    app: AppHandle,
    note: NewVaultNote,
) -> Result<String, NoteFileError> {
    #[cfg(desktop)]
    {
        desktop::with_store(app, move |_, store| store.create(&note)).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, note);
        Err(NoteFileError::new(NoteFileCode::Unavailable))
    }
}

/// Create the note of one quote in the quotes folder; returns the file name used.
#[tauri::command]
pub(crate) async fn create_vault_quote(
    app: AppHandle,
    quote: NewVaultQuote,
) -> Result<String, NoteFileError> {
    #[cfg(desktop)]
    {
        desktop::with_store(app, move |_, store| store.create_quote(&quote)).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, quote);
        Err(NoteFileError::new(NoteFileCode::Unavailable))
    }
}

/// Write a book's cover in the covers folder of its note or canvas; returns its vault-relative path.
#[tauri::command]
pub(crate) async fn write_vault_cover(
    app: AppHandle,
    cover: VaultCover,
) -> Result<String, NoteFileError> {
    #[cfg(desktop)]
    {
        desktop::with_store(app, move |_, store| store.write_cover(&cover)).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, cover);
        Err(NoteFileError::new(NoteFileCode::Unavailable))
    }
}
