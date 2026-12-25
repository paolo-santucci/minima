/* SPDX-License-Identifier: MPL-2.0 */
//! Native Markdown note file layer for the Obsidian export.
//!
//! The dialog is the only part that needs a running app. Selection, the token
//! registry and the atomic write are path-based methods on [ExportSession] so
//! unit tests exercise them against a temp directory.
//!
//! Failures cross the IPC boundary as [NoteFileError], a category code only:
//! never a path, an OS message or note content.
use serde::Serialize;
#[cfg(desktop)]
use std::sync::Mutex;
use tauri::{AppHandle, State};

/// Failure category returned to the WebView, serialized as `{"code":"<kebab>"}`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NoteFileCode {
    /// Not a desktop build.
    Unavailable,
    /// Bad suggested filename, non-.md choice, symlink or non-regular file.
    InvalidSelection,
    /// Permission denied or read-only filesystem.
    Denied,
    /// Note or content over 8 MiB.
    TooLarge,
    /// Existing note is not valid UTF-8.
    InvalidEncoding,
    /// Destination differs from selection time, or the create-only target now exists.
    Changed,
    /// Token unknown, already consumed or superseded.
    Expired,
    /// Any other I/O failure.
    Io,
}

/// Error payload of the note commands; carries the category and nothing else.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct NoteFileError {
    code: NoteFileCode,
}

impl NoteFileError {
    pub(crate) const fn new(code: NoteFileCode) -> Self {
        Self { code }
    }

    /// Maps an I/O error to a category, discarding its OS message and path.
    pub(crate) fn from_io(error: &std::io::Error) -> Self {
        match error.kind() {
            std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => {
                Self::new(NoteFileCode::Denied)
            }
            _ => Self::new(NoteFileCode::Io),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct NoteSelection {
    token: String,
    content: Option<String>,
    filename: String,
}

#[derive(Default)]
pub struct ExportSession {
    #[cfg(desktop)]
    pending: Mutex<Option<Pending>>,
    #[cfg(desktop)]
    sequence: std::sync::atomic::AtomicU64,
}

#[cfg(desktop)]
struct Pending {
    token: String,
    path: std::path::PathBuf,
    original: Option<String>,
}

#[cfg(desktop)]
mod desktop {
    use super::*;
    use std::{
        fs, io,
        io::{Read, Write},
        path::{Path, PathBuf},
    };
    use tauri_plugin_dialog::DialogExt;
    use tempfile::NamedTempFile;

    const MAX_NOTE_BYTES: usize = 8 * 1024 * 1024;

    fn err(code: NoteFileCode) -> NoteFileError {
        NoteFileError::new(code)
    }

    /// Reads the note at `path`; `None` when it does not exist yet.
    fn read_note(path: &Path) -> Result<Option<String>, NoteFileError> {
        match fs::symlink_metadata(path) {
            Ok(meta) if !meta.file_type().is_file() => {
                return Err(err(NoteFileCode::InvalidSelection))
            }
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(NoteFileError::from_io(&e)),
        }
        let mut bytes = Vec::new();
        fs::File::open(path)
            .map_err(|e| NoteFileError::from_io(&e))?
            .take((MAX_NOTE_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|e| NoteFileError::from_io(&e))?;
        if bytes.len() > MAX_NOTE_BYTES {
            return Err(err(NoteFileCode::TooLarge));
        }
        String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| err(NoteFileCode::InvalidEncoding))
    }

    /// Default persist step: create-only when the note did not exist at
    /// selection time, replacing otherwise. The temp file is removed by drop on
    /// failure.
    fn persist_temp(temp: NamedTempFile, path: &Path, create_only: bool) -> io::Result<()> {
        if create_only {
            temp.persist_noclobber(path)
                .map(|_| ())
                .map_err(|e| e.error)
        } else {
            temp.persist(path).map(|_| ()).map_err(|e| e.error)
        }
    }

    /// Atomically replaces the note after verifying it still matches `original`.
    /// `persist` is the final rename step, injectable so tests can fail it.
    fn replace_note_with(
        path: &Path,
        original: &Option<String>,
        content: &str,
        persist: impl FnOnce(NamedTempFile, &Path, bool) -> io::Result<()>,
    ) -> Result<(), NoteFileError> {
        if content.len() > MAX_NOTE_BYTES {
            return Err(err(NoteFileCode::TooLarge));
        }
        let parent = path.parent().ok_or(err(NoteFileCode::InvalidSelection))?;
        let mut temp = NamedTempFile::new_in(parent).map_err(|e| NoteFileError::from_io(&e))?;
        temp.write_all(content.as_bytes())
            .map_err(|e| NoteFileError::from_io(&e))?;
        if original.is_some() {
            let permissions = fs::metadata(path)
                .map_err(|e| NoteFileError::from_io(&e))?
                .permissions();
            temp.as_file()
                .set_permissions(permissions)
                .map_err(|e| NoteFileError::from_io(&e))?;
        }
        temp.as_file()
            .sync_all()
            .map_err(|e| NoteFileError::from_io(&e))?;
        let current = read_note(path)?;
        if &current != original {
            return Err(err(NoteFileCode::Changed));
        }
        if current.as_deref() == Some(content) {
            return Ok(());
        }
        persist(temp, path, original.is_none()).map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                err(NoteFileCode::Changed)
            } else {
                NoteFileError::from_io(&e)
            }
        })
    }

    fn replace_note(
        path: &Path,
        original: &Option<String>,
        content: &str,
    ) -> Result<(), NoteFileError> {
        replace_note_with(path, original, content, persist_temp)
    }

    impl ExportSession {
        /// Selects a Markdown note, the only kind of file the save dialog offers.
        pub(crate) fn select(&self, path: PathBuf) -> Result<NoteSelection, NoteFileError> {
            self.select_kind(path, "md")
        }

        /// Validates the chosen path, snapshots its content and registers a
        /// fresh token; any earlier token becomes `expired`.
        pub(crate) fn select_kind(
            &self,
            path: PathBuf,
            extension: &str,
        ) -> Result<NoteSelection, NoteFileError> {
            if path.extension().and_then(|x| x.to_str()) != Some(extension) {
                return Err(err(NoteFileCode::InvalidSelection));
            }
            let filename = path
                .file_name()
                .ok_or(err(NoteFileCode::InvalidSelection))?
                .to_string_lossy()
                .into_owned();
            let original = read_note(&path)?;
            let token = self
                .sequence
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                .to_string();
            let mut pending = self.pending.lock().map_err(|_| err(NoteFileCode::Io))?;
            *pending = Some(Pending {
                token: token.clone(),
                path,
                original: original.clone(),
            });
            Ok(NoteSelection {
                token,
                content: original,
                filename,
            })
        }

        /// Consumes the matching token, then writes. The token is spent whether
        /// the write succeeds or fails; a non-matching token leaves the current
        /// selection untouched.
        pub(crate) fn write_selected(
            &self,
            token: &str,
            content: &str,
        ) -> Result<(), NoteFileError> {
            self.write_selected_with(token, content, persist_temp)
        }

        fn write_selected_with(
            &self,
            token: &str,
            content: &str,
            persist: impl FnOnce(NamedTempFile, &Path, bool) -> io::Result<()>,
        ) -> Result<(), NoteFileError> {
            let pending = {
                let mut guard = self.pending.lock().map_err(|_| err(NoteFileCode::Io))?;
                match guard.as_ref() {
                    Some(p) if p.token == token => guard.take(),
                    _ => None,
                }
            }
            .ok_or(err(NoteFileCode::Expired))?;
            replace_note_with(&pending.path, &pending.original, content, persist)
        }
    }

    pub async fn choose(
        app: AppHandle,
        filename: String,
        session: State<'_, ExportSession>,
    ) -> Result<Option<NoteSelection>, NoteFileError> {
        if filename.len() > 255
            || filename.contains('/')
            || filename.contains('\\')
            || !filename.ends_with(".md")
        {
            return Err(err(NoteFileCode::InvalidSelection));
        }
        let chosen = app
            .dialog()
            .file()
            .add_filter("Markdown", &["md"])
            .set_file_name(filename)
            .blocking_save_file();
        let Some(chosen) = chosen else {
            return Ok(None);
        };
        let path = chosen.into_path().map_err(|_| err(NoteFileCode::Io))?;
        session.select(path).map(Some)
    }

    pub fn write(
        token: String,
        content: String,
        session: State<'_, ExportSession>,
    ) -> Result<(), NoteFileError> {
        session.write_selected(&token, &content)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::unix::fs::{symlink, PermissionsExt};

        fn code(result: Result<(), NoteFileError>) -> NoteFileCode {
            result.unwrap_err().code
        }

        fn select_ok(session: &ExportSession, path: &Path) -> NoteSelection {
            session.select(path.to_path_buf()).unwrap()
        }

        fn dir_entries(dir: &Path) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(dir)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        }

        #[test]
        fn create_update_and_refuse_stale_write() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("book.md");
            replace_note(&path, &None, "first").unwrap();
            assert_eq!(read_note(&path).unwrap().as_deref(), Some("first"));
            assert!(replace_note(&path, &None, "collision").is_err());
            replace_note(&path, &Some("first".into()), "second").unwrap();
            assert!(replace_note(&path, &Some("first".into()), "lost edit").is_err());
            assert_eq!(read_note(&path).unwrap().as_deref(), Some("second"));
        }

        #[test]
        fn rewrites_preserve_bytes_outside_region_and_identical_write_is_noop() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("book.md");
            let head = "---\r\ntitle: x\r\n---\r\nuser above\r\n";
            let tail = "\r\nuser below\r\n";
            let first = format!("{head}<!-- m:start -->\r\none\r\n<!-- m:end -->{tail}");
            fs::write(&path, &first).unwrap();
            let session = ExportSession::default();

            let second = first.replace("one", "two");
            let sel = select_ok(&session, &path);
            session.write_selected(&sel.token, &second).unwrap();
            let on_disk = fs::read_to_string(&path).unwrap();
            assert!(on_disk.starts_with(head) && on_disk.ends_with(tail));
            assert_eq!(on_disk, second);

            let modified = fs::metadata(&path).unwrap().modified().unwrap();
            let sel = select_ok(&session, &path);
            session.write_selected(&sel.token, &second).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), second);
            assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), modified);
            assert_eq!(dir_entries(dir.path()), ["book.md"]);
        }

        #[test]
        fn destination_modified_after_selection_is_changed_and_cleaned_up() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("book.md");
            fs::write(&path, "original").unwrap();
            let session = ExportSession::default();
            let sel = select_ok(&session, &path);
            fs::write(&path, "edited meanwhile").unwrap();
            assert_eq!(
                code(session.write_selected(&sel.token, "mine")),
                NoteFileCode::Changed
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), "edited meanwhile");
            assert_eq!(dir_entries(dir.path()), ["book.md"]);
        }

        #[test]
        fn create_only_target_appearing_meanwhile_is_changed() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("new.md");
            let session = ExportSession::default();
            let sel = select_ok(&session, &path);
            assert!(sel.content.is_none());
            fs::write(&path, "appeared").unwrap();
            assert_eq!(
                code(session.write_selected(&sel.token, "mine")),
                NoteFileCode::Changed
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), "appeared");
            assert_eq!(dir_entries(dir.path()), ["new.md"]);
        }

        #[test]
        fn create_only_race_at_persist_step_is_changed() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("new.md");
            let session = ExportSession::default();
            let sel = select_ok(&session, &path);
            let racing = |temp: NamedTempFile, target: &Path, create_only: bool| {
                fs::write(target, "raced").unwrap();
                persist_temp(temp, target, create_only)
            };
            assert_eq!(
                code(session.write_selected_with(&sel.token, "mine", racing)),
                NoteFileCode::Changed
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), "raced");
            assert_eq!(dir_entries(dir.path()), ["new.md"]);
        }

        #[test]
        fn token_is_single_use_and_superseded_tokens_expire() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("book.md");
            let session = ExportSession::default();
            let first = select_ok(&session, &path);
            session.write_selected(&first.token, "one").unwrap();
            assert_eq!(
                code(session.write_selected(&first.token, "again")),
                NoteFileCode::Expired
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), "one");

            let old = select_ok(&session, &path);
            let newer = select_ok(&session, &path);
            assert_eq!(
                code(session.write_selected(&old.token, "stale")),
                NoteFileCode::Expired
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), "one");
            session.write_selected(&newer.token, "two").unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        }

        #[test]
        fn failed_write_still_consumes_token() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("book.md");
            fs::write(&path, "a").unwrap();
            let session = ExportSession::default();
            let sel = select_ok(&session, &path);
            fs::write(&path, "b").unwrap();
            assert_eq!(
                code(session.write_selected(&sel.token, "c")),
                NoteFileCode::Changed
            );
            assert_eq!(
                code(session.write_selected(&sel.token, "c")),
                NoteFileCode::Expired
            );
        }

        #[test]
        fn read_only_directory_is_denied_and_destination_untouched() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("book.md");
            fs::write(&path, "keep").unwrap();
            let session = ExportSession::default();
            let sel = select_ok(&session, &path);
            fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o555)).unwrap();
            let writable = fs::File::create(dir.path().join("probe")).is_ok();
            let result = session.write_selected(&sel.token, "new");
            fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755)).unwrap();
            if writable {
                return; // privileged runner: permission bits are not enforced
            }
            assert_eq!(code(result), NoteFileCode::Denied);
            assert_eq!(fs::read(&path).unwrap(), b"keep");
        }

        #[test]
        fn invalid_selections_are_refused() {
            let dir = tempfile::tempdir().unwrap();
            let session = ExportSession::default();
            let real = dir.path().join("real.md");
            fs::write(&real, "x").unwrap();
            let link = dir.path().join("link.md");
            symlink(&real, &link).unwrap();
            let txt = dir.path().join("note.txt");
            fs::write(&txt, "x").unwrap();
            let folder = dir.path().join("folder.md");
            fs::create_dir(&folder).unwrap();
            for path in [link, txt, folder] {
                assert_eq!(
                    session.select(path).unwrap_err().code,
                    NoteFileCode::InvalidSelection
                );
            }
        }

        #[test]
        fn oversize_and_invalid_utf8_are_categorized() {
            let dir = tempfile::tempdir().unwrap();
            let session = ExportSession::default();
            let big = dir.path().join("big.md");
            fs::write(&big, vec![b'a'; MAX_NOTE_BYTES + 1]).unwrap();
            assert_eq!(
                session.select(big).unwrap_err().code,
                NoteFileCode::TooLarge
            );
            let bad = dir.path().join("bad.md");
            fs::write(&bad, [0xff, 0xfe, 0x41]).unwrap();
            assert_eq!(
                session.select(bad).unwrap_err().code,
                NoteFileCode::InvalidEncoding
            );

            let path = dir.path().join("ok.md");
            let sel = select_ok(&session, &path);
            let oversize = "a".repeat(MAX_NOTE_BYTES + 1);
            assert_eq!(
                code(session.write_selected(&sel.token, &oversize)),
                NoteFileCode::TooLarge
            );
            assert!(!path.exists());
        }

        #[test]
        fn injected_persist_failure_leaves_no_partial_file_and_no_leak() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("book.md");
            fs::write(&path, "original").unwrap();
            let session = ExportSession::default();
            let sel = select_ok(&session, &path);
            let failing = |_temp: NamedTempFile, target: &Path, _: bool| {
                Err(io::Error::other(format!("boom at {}", target.display())))
            };
            let error = session
                .write_selected_with(&sel.token, "new", failing)
                .unwrap_err();
            assert_eq!(error.code, NoteFileCode::Io);
            assert_eq!(fs::read_to_string(&path).unwrap(), "original");
            assert_eq!(dir_entries(dir.path()), ["book.md"]);
            let json = serde_json::to_string(&error).unwrap();
            assert_eq!(json, r#"{"code":"io"}"#);
            assert!(!json.contains(dir.path().to_str().unwrap()) && !json.contains("boom"));
        }

        #[test]
        fn every_code_serializes_as_bare_kebab_code() {
            let expected = [
                (NoteFileCode::Unavailable, "unavailable"),
                (NoteFileCode::InvalidSelection, "invalid-selection"),
                (NoteFileCode::Denied, "denied"),
                (NoteFileCode::TooLarge, "too-large"),
                (NoteFileCode::InvalidEncoding, "invalid-encoding"),
                (NoteFileCode::Changed, "changed"),
                (NoteFileCode::Expired, "expired"),
                (NoteFileCode::Io, "io"),
            ];
            for (code, name) in expected {
                let json = serde_json::to_string(&NoteFileError::new(code)).unwrap();
                assert_eq!(json, format!(r#"{{"code":"{name}"}}"#));
            }
        }
    }
}

#[tauri::command]
pub fn supports_obsidian_file_export() -> bool {
    cfg!(desktop)
}

#[tauri::command]
pub async fn choose_obsidian_note(
    app: AppHandle,
    filename: String,
    session: State<'_, ExportSession>,
) -> Result<Option<NoteSelection>, NoteFileError> {
    #[cfg(desktop)]
    {
        desktop::choose(app, filename, session).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, filename, session);
        Err(NoteFileError::new(NoteFileCode::Unavailable))
    }
}

#[tauri::command]
pub fn write_obsidian_note(
    token: String,
    content: String,
    session: State<'_, ExportSession>,
) -> Result<(), NoteFileError> {
    #[cfg(desktop)]
    {
        desktop::write(token, content, session)
    }
    #[cfg(not(desktop))]
    {
        let _ = (token, content, session);
        Err(NoteFileError::new(NoteFileCode::Unavailable))
    }
}

#[cfg(test)]
mod tests {
    /// The mobile branch cannot compile on the desktop test host, so the
    /// source is scanned: both commands must answer `unavailable` there.
    #[test]
    fn mobile_branches_return_unavailable() {
        let source = include_str!("obsidian_file.rs");
        let mobile = source.split("#[cfg(not(desktop))]").skip(1);
        let unavailable = mobile
            .filter(|b| b.contains("Err(NoteFileError::new(NoteFileCode::Unavailable))"))
            .count();
        assert!(unavailable >= 2);
    }
}
