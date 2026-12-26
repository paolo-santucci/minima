// SPDX-License-Identifier: MPL-2.0
//! The vault grant on iOS: a security-scoped bookmark of a folder chosen in Files.
//!
//! Between two calls of [ScopedFolder::open] and its drop the folder is an ordinary
//! path, so `vault_files.rs` does the work.

use crate::ios_sheets::pick_folder;
use crate::obsidian_file::{NoteFileCode, NoteFileError};
use crate::vault_files::FolderVault;
use crate::vault_port::{OpenVault, VaultHost};
use base64::{engine::general_purpose::STANDARD, Engine};
use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::Message;
use objc2_foundation::{
    NSData, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions, NSURL,
};
use serde::{Deserialize, Serialize};
use std::cell::Cell;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

fn denied() -> NoteFileError {
    NoteFileError::new(NoteFileCode::Denied)
}

/// What the database stores, as JSON.
#[derive(Serialize, Deserialize)]
struct Grant {
    name: String,
    /// Base64. Opaque, and it follows a folder that is moved or renamed.
    bookmark: String,
}

/// A bookmark's folder, and whether the system wants the bookmark made again.
struct Resolved {
    url: Retained<NSURL>,
    stale: bool,
}

fn resolve(grant: &str) -> Result<Resolved, NoteFileError> {
    let grant: Grant = serde_json::from_str(grant).map_err(|_| denied())?;
    let bookmark = STANDARD.decode(grant.bookmark).map_err(|_| denied())?;
    let mut stale = Bool::NO;
    // SAFETY: `stale` outlives the call.
    let url = unsafe {
        NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
            &NSData::with_bytes(&bookmark),
            NSURLBookmarkResolutionOptions::empty(),
            None,
            &mut stale,
        )
    }
    .map_err(|_| denied())?;
    Ok(Resolved {
        url,
        stale: stale.as_bool(),
    })
}

/// A folder outside the app's own storage, readable and writable until it is dropped.
struct ScopedFolder {
    url: Retained<NSURL>,
    /// Only a scope that was really opened may be closed.
    scoped: bool,
}

impl ScopedFolder {
    fn open(url: Retained<NSURL>) -> Self {
        // SAFETY: balanced in `drop`. `false` means the URL needs no scope or has
        // lost it; the first file operation tells which.
        let scoped = unsafe { url.startAccessingSecurityScopedResource() };
        Self { url, scoped }
    }

    fn path(&self) -> Result<PathBuf, NoteFileError> {
        self.url
            .path()
            .map(|path| PathBuf::from(path.to_string()))
            .ok_or(denied())
    }

    /// The grant that opens this folder again after a restart.
    fn grant(&self) -> Result<String, NoteFileError> {
        let bookmark = self
            .url
            .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
                NSURLBookmarkCreationOptions::empty(),
                None,
                None,
            )
            .map_err(|_| denied())?;
        serde_json::to_string(&Grant {
            name: crate::vault_files::file_name(&self.path()?),
            bookmark: STANDARD.encode(bookmark.to_vec()),
        })
        .map_err(|_| NoteFileError::new(NoteFileCode::Io))
    }
}

impl Drop for ScopedFolder {
    fn drop(&mut self) {
        if self.scoped {
            // SAFETY: closes the scope `open` started, once.
            unsafe { self.url.stopAccessingSecurityScopedResource() };
        }
    }
}

/// The grant of a folder the picker just returned.
pub(crate) fn granted_folder(url: &NSURL) -> Result<String, NoteFileError> {
    ScopedFolder::open(url.retain()).grant()
}

struct IosHost {
    /// The folder of the last [VaultHost::open]. It stays open for the guarded write
    /// that follows a search; the next open replaces it.
    current: Cell<Option<ScopedFolder>>,
}

/// The host of this platform, which needs neither the app nor its data.
pub(crate) fn host<R: Runtime>(_manager: &impl Manager<R>, _db: &Path) -> Box<dyn VaultHost> {
    Box::new(IosHost {
        current: Cell::new(None),
    })
}

impl IosHost {
    fn folder(&self, grant: &str) -> Result<FolderVault, NoteFileError> {
        let folder = ScopedFolder::open(resolve(grant)?.url);
        let vault = FolderVault::open(&folder.path()?)?;
        self.current.set(Some(folder));
        Ok(vault)
    }
}

impl VaultHost for IosHost {
    fn open(&self, grant: &str) -> Result<Box<dyn OpenVault>, NoteFileError> {
        Ok(Box::new(self.folder(grant)?))
    }

    fn name(&self, grant: &str) -> String {
        serde_json::from_str(grant).map_or(String::new(), |grant: Grant| grant.name)
    }

    fn picks_inside(&self, _grant: &str) -> bool {
        true
    }

    fn relative(&self, grant: &str, picked: &str) -> Result<String, NoteFileError> {
        let vault = self.folder(grant)?;
        let picked = ScopedFolder::open(resolve(picked)?.url);
        vault.relative(&picked.path()?)
    }

    fn renewed(&self, grant: &str) -> Option<String> {
        let resolved = resolve(grant).ok().filter(|resolved| resolved.stale)?;
        ScopedFolder::open(resolved.url).grant().ok()
    }
}

/// Open the system folder picker, starting at the grant `start` when it is given.
/// Returns the grant of the chosen folder, `None` when cancelled.
pub(crate) async fn pick(
    app: &AppHandle,
    start: Option<String>,
) -> Result<Option<String>, NoteFileError> {
    let start = start.as_deref().map(resolve).transpose()?;
    pick_folder(app, start.map(|start| start.url)).await
}
