// SPDX-License-Identifier: MPL-2.0
//! The system share sheet with a rendered note, as text and as a `.md` file
//! (OBS-008, OBS-014). Android and iOS only: desktop has a save dialog instead.

use crate::obsidian_file::{NoteFileCode, NoteFileError, MAX_NOTE_BYTES};
use crate::vault_port::is_safe_stem;
use serde::Deserialize;
use tauri::AppHandle;

#[derive(Debug, Deserialize)]
pub(crate) struct SharedNote {
    stem: String,
    content: String,
}

impl SharedNote {
    /// The file's name and text, once they are known to be safe to write.
    fn into_file(self) -> Result<(String, String), NoteFileError> {
        if !is_safe_stem(&self.stem) {
            return Err(NoteFileError::new(NoteFileCode::InvalidSelection));
        }
        if self.content.len() > MAX_NOTE_BYTES {
            return Err(NoteFileError::new(NoteFileCode::TooLarge));
        }
        Ok((format!("{}.md", self.stem), self.content))
    }
}

/// Open the share sheet and return: Android never tells what the user did with it, so
/// nothing is reported on iOS either. `unavailable` on desktop.
#[tauri::command]
pub(crate) async fn share_note(app: AppHandle, note: SharedNote) -> Result<(), NoteFileError> {
    let (filename, content) = note.into_file()?;
    platform::share(&app, filename, content).await
}

#[cfg(desktop)]
mod platform {
    use super::*;

    pub(super) async fn share(_: &AppHandle, _: String, _: String) -> Result<(), NoteFileError> {
        Err(NoteFileError::new(NoteFileCode::Unavailable))
    }
}

#[cfg(target_os = "android")]
mod platform {
    use super::*;
    use crate::export_plugin::ExportPlugin;

    pub(super) async fn share(
        app: &AppHandle,
        filename: String,
        content: String,
    ) -> Result<(), NoteFileError> {
        ExportPlugin::of(app)
            .ask(
                "share",
                serde_json::json!({ "filename": filename, "content": content }),
            )
            .await
    }
}

#[cfg(target_os = "ios")]
use crate::ios_sheets as platform;

#[cfg(test)]
mod tests {
    use super::*;

    fn file(stem: &str, content: &str) -> Result<(String, String), NoteFileError> {
        SharedNote {
            stem: stem.into(),
            content: content.into(),
        }
        .into_file()
    }

    #[test]
    fn a_shared_note_is_a_markdown_file_with_a_safe_name() {
        assert_eq!(file("Emma", "# x"), Ok(("Emma.md".into(), "# x".into())));
        for stem in ["", "..", "a/b", ".x"] {
            assert_eq!(
                file(stem, "x"),
                Err(NoteFileError::new(NoteFileCode::InvalidSelection))
            );
        }
        assert_eq!(
            file("Emma", &"a".repeat(MAX_NOTE_BYTES + 1)),
            Err(NoteFileError::new(NoteFileCode::TooLarge))
        );
    }
}
