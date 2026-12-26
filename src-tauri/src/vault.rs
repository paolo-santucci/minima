// SPDX-License-Identifier: MPL-2.0
//! The Obsidian vault grant and the commands that export into it (OBS-009).
//!
//! The user chooses the vault folder once with the system picker. The grant is
//! kept here, in a device-local table, and never crosses the IPC boundary: the
//! WebView sees the folder's display name and names a file only by a stem. The
//! folder inside the vault is read from the settings table on this side.
//!
//! What a grant is and how it opens belongs to the platform: a path on desktop
//! (`vault_desktop.rs`), a security-scoped bookmark on iOS (`vault_ios.rs`) and a
//! document tree on Android (`vault_android.rs`).

use crate::obsidian_file::{ExportSession, NoteFileCode, NoteFileError, NoteSelection};
use crate::vault_port::{Found, OpenVault, VaultFileKind, VaultHost, MAX_COVER_BYTES};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[cfg(target_os = "android")]
pub(crate) use crate::vault_android as platform;
#[cfg(desktop)]
pub(crate) use crate::vault_desktop as platform;
#[cfg(target_os = "ios")]
pub(crate) use crate::vault_ios as platform;

/// What the WebView may know about the grant.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VaultView {
    /// This platform can grant a vault folder.
    supported: bool,
    /// Last segment of the granted folder, `None` before a choice.
    name: Option<String>,
    /// The granted folder can be opened now.
    reachable: bool,
    /// See [VaultHost::picks_inside].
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
pub(crate) struct VaultStore {
    connection: Connection,
    host: Box<dyn VaultHost>,
}
type ManagedVault = Mutex<VaultStore>;

impl VaultStore {
    /// Open the shared database. `settings` and `note_destinations` come from
    /// the catalog migration that `LibraryStore::open` runs first.
    pub(crate) fn open(path: &Path, host: Box<dyn VaultHost>) -> rusqlite::Result<Self> {
        Self::initialize(Connection::open(path)?, host)
    }

    fn initialize(connection: Connection, host: Box<dyn VaultHost>) -> rusqlite::Result<Self> {
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch(include_str!("vault_schema.sql"))?;
        Ok(Self { connection, host })
    }

    fn granted(&self) -> Result<Option<String>, NoteFileError> {
        self.connection
            .query_row("SELECT path FROM vault_grant WHERE id = 1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| io())
    }

    /// Replace the grant with a folder that opens. Remembered notes stay: each is
    /// checked against the new vault before use.
    fn grant(&self, grant: &str) -> Result<(), NoteFileError> {
        self.host.open(grant)?;
        self.store_grant(grant)?;
        self.host.stored(grant);
        Ok(())
    }

    fn store_grant(&self, grant: &str) -> Result<(), NoteFileError> {
        self.connection
            .execute(
                "INSERT INTO vault_grant (id, path) VALUES (1, ?1)
                 ON CONFLICT(id) DO UPDATE SET path = excluded.path",
                [grant],
            )
            .map(|_| ())
            .map_err(|_| io())
    }

    /// The vault; `denied` when there is no grant or it no longer opens.
    fn vault(&self) -> Result<Box<dyn OpenVault>, NoteFileError> {
        let granted = self
            .granted()?
            .ok_or(NoteFileError::new(NoteFileCode::Denied))?;
        self.host.open(&granted)
    }

    /// A folder setting as text; the default of both folders is empty.
    fn folder(&self, key: &str) -> Result<String, NoteFileError> {
        let stored: Option<String> = self
            .connection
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
        self.connection
            .query_row(
                "SELECT path FROM note_destinations WHERE book_id = ?1 AND kind = ?2",
                [book_id, kind.stored()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| io())
    }

    /// A file without a place is not remembered; the next export searches again.
    fn remember(
        &self,
        kind: VaultFileKind,
        book_id: &str,
        place: Option<&str>,
    ) -> Result<(), NoteFileError> {
        let Some(place) = place else {
            return Ok(());
        };
        self.connection
            .execute(
                "INSERT INTO note_destinations (book_id, kind, path) VALUES (?1, ?2, ?3)
                 ON CONFLICT(book_id, kind) DO UPDATE SET path = excluded.path",
                params![book_id, kind.stored(), place],
            )
            .map(|_| ())
            .map_err(|_| io())
    }

    fn view(&self) -> Result<VaultView, NoteFileError> {
        let mut granted = self.granted()?;
        if let Some(renewed) = granted
            .as_deref()
            .and_then(|grant| self.host.renewed(grant))
        {
            self.store_grant(&renewed)?;
            granted = Some(renewed);
        }
        let granted = granted.as_deref();
        Ok(VaultView {
            supported: true,
            name: granted.map(|grant| self.host.name(grant)),
            reachable: granted.is_some_and(|grant| self.host.open(grant).is_ok()),
            folder_picker: granted.is_some_and(|grant| self.host.picks_inside(grant)),
        })
    }

    /// OBS-015: the remembered note or canvas first, then a bounded search of its
    /// folder. A match is registered in `session` for one guarded write.
    fn find(
        &self,
        session: &ExportSession,
        kind: VaultFileKind,
        book_id: &str,
    ) -> Result<NoteLookup, NoteFileError> {
        require_book_id(book_id)?;
        let vault = self.vault()?;
        if let Some(file) = self
            .remembered(kind, book_id)?
            .and_then(|place| vault.remembered(&place, kind, book_id))
        {
            return session.offer(file.target, file.name).map(NoteLookup::Found);
        }
        match vault.find(&self.folder(kind.folder_key())?, kind, book_id)? {
            Found::None => Ok(NoteLookup::Missing),
            Found::Several => Ok(NoteLookup::Ambiguous),
            Found::One(file) => {
                self.remember(kind, book_id, file.place.as_deref())?;
                session.offer(file.target, file.name).map(NoteLookup::Found)
            }
        }
    }

    /// The folders inside one folder of the vault, to complete a typed path.
    fn folders(&self, folder: &str) -> Result<Vec<String>, NoteFileError> {
        self.vault()?.folders(folder)
    }

    /// Create the note or canvas of a book and remember it. Returns its file name.
    fn create(&self, note: &NewVaultNote) -> Result<String, NoteFileError> {
        require_book_id(&note.book_id)?;
        let vault = self.vault()?;
        let folder = self.folder(note.kind.folder_key())?;
        let created = vault.create(&folder, &note.stem, note.kind, &note.content)?;
        self.remember(note.kind, &note.book_id, created.place.as_deref())?;
        Ok(created.name)
    }

    /// Create the note of a single quote and return its file name. It is not
    /// remembered: a quote is a snapshot no later export looks for.
    fn create_quote(&self, quote: &NewVaultQuote) -> Result<String, NoteFileError> {
        let vault = self.vault()?;
        let mut folder = self.folder(QUOTES_FOLDER)?;
        if folder.is_empty() {
            folder = self.folder(NOTES_FOLDER)?; // empty means "same as the notes" (UX-017)
        }
        vault
            .create(&folder, &quote.stem, VaultFileKind::Note, &quote.content)
            .map(|created| created.name)
    }

    /// Write a cover and return its vault-relative path.
    fn write_cover(&self, cover: &VaultCover) -> Result<String, NoteFileError> {
        if cover.encoded.len() > MAX_COVER_ENCODED {
            return Err(NoteFileError::new(NoteFileCode::TooLarge));
        }
        let covers = self.folder(cover.kind.covers_key())?;
        let bytes = STANDARD
            .decode(&cover.encoded)
            .ok()
            .filter(|_| !covers.is_empty()) // an empty folder means "export no covers"
            .ok_or(NoteFileError::new(NoteFileCode::InvalidSelection))?;
        self.vault()?.write_cover(&covers, &cover.stem, &bytes)
    }

    /// A picked folder as a path inside the vault; `invalid-selection` elsewhere.
    fn relative_folder(&self, picked: &str) -> Result<String, NoteFileError> {
        let granted = self
            .granted()?
            .ok_or(NoteFileError::new(NoteFileCode::Denied))?;
        self.host.relative(&granted, picked)
    }
}

fn require_book_id(id: &str) -> Result<(), NoteFileError> {
    let valid = id.len() == 64 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    valid
        .then_some(())
        .ok_or(NoteFileError::new(NoteFileCode::InvalidSelection))
}

/// Run `work` with the store on the blocking pool: it may wait on SQLite and
/// read thousands of files.
async fn with_store<T: Send + 'static>(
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

/// The state of the grant. Reads only; opens no dialog.
#[tauri::command]
pub(crate) async fn read_vault(app: AppHandle) -> Result<VaultView, NoteFileError> {
    with_store(app, |_, store| store.view()).await
}

/// Open the system picker and store the chosen folder. `None` when cancelled,
/// which keeps the previous grant.
#[tauri::command]
pub(crate) async fn choose_vault_folder(
    app: AppHandle,
) -> Result<Option<VaultView>, NoteFileError> {
    let Some(grant) = platform::pick(&app, None).await? else {
        return Ok(None);
    };
    with_store(app, move |_, store| {
        store.grant(&grant)?;
        store.view().map(Some)
    })
    .await
}

/// Open the system picker at the vault and return the chosen folder relative to
/// it. `None` when cancelled; `invalid-selection` for a folder elsewhere.
#[tauri::command]
pub(crate) async fn choose_vault_subfolder(
    app: AppHandle,
) -> Result<Option<String>, NoteFileError> {
    let root = with_store(app.clone(), |_, store| store.granted()).await?;
    let Some(picked) = platform::pick(&app, root).await? else {
        return Ok(None);
    };
    with_store(app, move |_, store| {
        store.relative_folder(&picked).map(Some)
    })
    .await
}

/// The names of the folders directly inside `folder`, a path relative to the vault.
#[tauri::command]
pub(crate) async fn list_vault_folders(
    app: AppHandle,
    folder: String,
) -> Result<Vec<String>, NoteFileError> {
    with_store(app, move |_, store| store.folders(&folder)).await
}

/// Find the note or canvas of a book (OBS-015).
#[tauri::command]
pub(crate) async fn find_vault_note(
    app: AppHandle,
    kind: VaultFileKind,
    book_id: String,
) -> Result<NoteLookup, NoteFileError> {
    with_store(app, move |app, store| {
        store.find(app.state::<ExportSession>().inner(), kind, &book_id)
    })
    .await
}

/// Create the note or canvas of a book in its folder; returns the file name used.
#[tauri::command]
pub(crate) async fn create_vault_note(
    app: AppHandle,
    note: NewVaultNote,
) -> Result<String, NoteFileError> {
    with_store(app, move |_, store| store.create(&note)).await
}

/// Create the note of one quote in the quotes folder; returns the file name used.
#[tauri::command]
pub(crate) async fn create_vault_quote(
    app: AppHandle,
    quote: NewVaultQuote,
) -> Result<String, NoteFileError> {
    with_store(app, move |_, store| store.create_quote(&quote)).await
}

/// Write a book's cover in the covers folder of its note or canvas; returns its vault-relative path.
#[tauri::command]
pub(crate) async fn write_vault_cover(
    app: AppHandle,
    cover: VaultCover,
) -> Result<String, NoteFileError> {
    with_store(app, move |_, store| store.write_cover(&cover)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault_desktop::DesktopHost;
    use std::fs;

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn store() -> VaultStore {
        let mut connection = Connection::open_in_memory().unwrap();
        crate::content_store::migrate(&mut connection).unwrap();
        crate::catalog_schema::migrate(&mut connection).unwrap();
        VaultStore::initialize(connection, Box::new(DesktopHost)).unwrap()
    }

    fn granted() -> (tempfile::TempDir, VaultStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = store();
        store.grant(dir.path().to_str().unwrap()).unwrap();
        (dir, store)
    }

    fn set(store: &VaultStore, key: &str, folder: &str) {
        store
            .connection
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
        store.grant(vault.to_str().unwrap()).unwrap();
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
            denied(store.folders(""));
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
        let Ok(NoteLookup::Found(selection)) = store.find(&session, VaultFileKind::Note, ID) else {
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
        assert_eq!(
            store.relative_folder(inside.to_str().unwrap()).unwrap(),
            "Books/Notes"
        );
        assert_eq!(
            store.relative_folder(dir.path().to_str().unwrap()).unwrap(),
            ""
        );
        let outside = tempfile::tempdir().unwrap();
        assert_eq!(
            store
                .relative_folder(outside.path().to_str().unwrap())
                .unwrap_err(),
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
}
