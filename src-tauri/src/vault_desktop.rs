// SPDX-License-Identifier: MPL-2.0
//! The vault grant on desktop: the path of a folder chosen in the system dialog.

use crate::obsidian_file::{NoteFileCode, NoteFileError};
use crate::vault_files::{file_name, FolderVault};
use crate::vault_port::{OpenVault, VaultHost};
use std::path::Path;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

/// A grant is the folder's path.
pub(crate) struct DesktopHost;

/// The host of this platform, which needs neither the app nor its data.
pub(crate) fn host<R: Runtime>(_manager: &impl Manager<R>, _db: &Path) -> Box<dyn VaultHost> {
    Box::new(DesktopHost)
}

impl VaultHost for DesktopHost {
    fn open(&self, grant: &str) -> Result<Box<dyn OpenVault>, NoteFileError> {
        Ok(Box::new(FolderVault::open(Path::new(grant))?))
    }

    fn name(&self, grant: &str) -> String {
        file_name(Path::new(grant))
    }

    /// A Flatpak portal gives each chosen folder a path of its own, so a folder
    /// chosen there cannot be placed inside the vault.
    fn picks_inside(&self, grant: &str) -> bool {
        !is_portal_path(Path::new(grant))
    }

    fn relative(&self, grant: &str, picked: &str) -> Result<String, NoteFileError> {
        FolderVault::open(Path::new(grant))?.relative(Path::new(picked))
    }
}

/// `/run/user/<uid>/doc/<id>/<name>`: a folder shared through the document portal.
fn is_portal_path(path: &Path) -> bool {
    path.strip_prefix("/run/user")
        .ok()
        .and_then(|rest| rest.components().nth(1))
        .is_some_and(|component| component.as_os_str() == "doc")
}

/// Open the system folder picker, starting at `start` when it is given. `None`
/// when cancelled; `invalid-selection` for a path that is not UTF-8.
pub(crate) async fn pick(
    app: &AppHandle,
    start: Option<String>,
) -> Result<Option<String>, NoteFileError> {
    let mut dialog = app.dialog().file();
    if let Some(start) = start {
        dialog = dialog.set_directory(start);
    }
    let io = || NoteFileError::new(NoteFileCode::Io);
    let Some(picked) = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .map_err(|_| io())?
    else {
        return Ok(None);
    };
    picked
        .into_path()
        .map_err(|_| io())?
        .into_os_string()
        .into_string()
        .map(Some)
        .map_err(|_| NoteFileError::new(NoteFileCode::InvalidSelection))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portal_paths_offer_no_inner_folder_picker() {
        assert!(!DesktopHost.picks_inside("/run/user/1000/doc/ab12/Reading"));
        assert!(DesktopHost.picks_inside("/home/doc/Reading"));
        assert!(DesktopHost.picks_inside("/run/user/1000/other/doc"));
    }
}
