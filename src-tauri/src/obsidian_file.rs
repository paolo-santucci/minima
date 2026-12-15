/* SPDX-License-Identifier: MPL-2.0 */
use serde::Serialize;
#[cfg(desktop)]
use std::sync::Mutex;
use tauri::{AppHandle, State};

#[derive(Serialize)]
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
        fs,
        io::{Read, Write},
        path::Path,
    };
    use tauri_plugin_dialog::DialogExt;

    const MAX_NOTE_BYTES: usize = 8 * 1024 * 1024;
    fn read_note(path: &Path) -> Result<Option<String>, String> {
        match fs::symlink_metadata(path) {
            Ok(meta) if !meta.file_type().is_file() => {
                return Err("Select a regular Markdown file, not a symlink".into())
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        }
        let mut content = String::new();
        fs::File::open(path)
            .map_err(|e| e.to_string())?
            .take((MAX_NOTE_BYTES + 1) as u64)
            .read_to_string(&mut content)
            .map_err(|e| e.to_string())?;
        if content.len() > MAX_NOTE_BYTES {
            return Err("Markdown note exceeds 8 MiB".into());
        }
        Ok(Some(content))
    }

    fn replace_note(path: &Path, original: &Option<String>, content: &str) -> Result<(), String> {
        if content.len() > MAX_NOTE_BYTES {
            return Err("Markdown note exceeds 8 MiB".into());
        }
        let parent = path.parent().ok_or("Missing note directory")?;
        let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        file.write_all(content.as_bytes())
            .map_err(|e| e.to_string())?;
        if original.is_some() {
            let permissions = fs::metadata(path).map_err(|e| e.to_string())?.permissions();
            file.as_file()
                .set_permissions(permissions)
                .map_err(|e| e.to_string())?;
        }
        file.as_file().sync_all().map_err(|e| e.to_string())?;
        if &read_note(path)? != original {
            return Err("Note changed since selection; export again".into());
        }
        if original.is_none() {
            file.persist_noclobber(path)
                .map_err(|e| e.error.to_string())?;
        } else {
            file.persist(path).map_err(|e| e.error.to_string())?;
        }
        Ok(())
    }

    pub async fn choose(
        app: AppHandle,
        filename: String,
        session: State<'_, ExportSession>,
    ) -> Result<Option<NoteSelection>, String> {
        if filename.len() > 255
            || filename.contains('/')
            || filename.contains('\\')
            || !filename.ends_with(".md")
        {
            return Err("Invalid note filename".into());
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
        let path = chosen.into_path().map_err(|e| e.to_string())?;
        if path.extension().and_then(|x| x.to_str()) != Some("md") {
            return Err("Select a .md file".into());
        }
        let original = read_note(&path)?;
        let token = session
            .sequence
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            .to_string();
        let filename = path
            .file_name()
            .ok_or("Missing filename")?
            .to_string_lossy()
            .into_owned();
        *session
            .pending
            .lock()
            .map_err(|_| "Export session unavailable")? = Some(Pending {
            token: token.clone(),
            path,
            original: original.clone(),
        });
        Ok(Some(NoteSelection {
            token,
            content: original,
            filename,
        }))
    }

    pub fn write(
        token: String,
        content: String,
        session: State<'_, ExportSession>,
    ) -> Result<(), String> {
        let mut guard = session
            .pending
            .lock()
            .map_err(|_| "Export session unavailable")?;
        if guard.as_ref().map(|p| p.token.as_str()) != Some(token.as_str()) {
            return Err("Export selection expired".into());
        }
        let pending = guard.take().ok_or("Missing note selection")?;
        replace_note(&pending.path, &pending.original, &content)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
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
) -> Result<Option<NoteSelection>, String> {
    #[cfg(desktop)]
    {
        desktop::choose(app, filename, session).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, filename, session);
        Err("Direct vault saving is not supported on mobile yet; export a Markdown copy.".into())
    }
}

#[tauri::command]
pub fn write_obsidian_note(
    token: String,
    content: String,
    session: State<'_, ExportSession>,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        desktop::write(token, content, session)
    }
    #[cfg(not(desktop))]
    {
        let _ = (token, content, session);
        Err("Direct vault saving is not supported on mobile yet.".into())
    }
}
