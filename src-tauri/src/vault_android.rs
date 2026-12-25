// SPDX-License-Identifier: MPL-2.0
//! The vault grant on Android: a document tree with a persisted permission.
//!
//! `vault_documents.rs` holds the rules; this file only carries its calls to the
//! system through `mobile/kotlin/ExportPlugin.kt`.

use crate::export_plugin::ExportPlugin;
use crate::obsidian_file::{NoteFileCode, NoteFileError};
use crate::vault_documents::{path_inside, DocumentTree, DocumentVault, Entry, Recovery};
use crate::vault_port::{OpenVault, VaultHost};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Manager, Runtime};

/// The provider of the device's own storage, the only one whose ids are paths.
const DEVICE_STORAGE: &str = "content://com.android.externalstorage.documents/";

/// What the picker returns and the grant stores, as JSON.
#[derive(Serialize, Deserialize)]
struct Grant {
    /// The tree's URI, which holds the permission.
    tree: String,
    /// The id of its top folder.
    root: String,
    name: String,
}

impl Grant {
    fn parse(stored: &str) -> Result<Self, NoteFileError> {
        serde_json::from_str(stored).map_err(|_| NoteFileError::new(NoteFileCode::Denied))
    }
}

struct AndroidHost<R: Runtime> {
    plugin: ExportPlugin<R>,
    recovery: Recovery,
}

/// The host of this platform. The [Recovery] copy lives beside the database `db`.
pub(crate) fn host<R: Runtime>(manager: &impl Manager<R>, db: &Path) -> Box<dyn VaultHost> {
    Box::new(AndroidHost {
        plugin: ExportPlugin::of(manager),
        recovery: Recovery::new(db.with_file_name("vault-recovery.json")),
    })
}

impl<R: Runtime> VaultHost for AndroidHost<R> {
    fn open(&self, grant: &str) -> Result<Box<dyn OpenVault>, NoteFileError> {
        let tree = PluginTree {
            plugin: self.plugin.clone(),
            grant: Grant::parse(grant)?,
        };
        let vault = DocumentVault::open(Arc::new(tree), self.recovery.clone())?;
        Ok(Box::new(vault))
    }

    fn name(&self, grant: &str) -> String {
        Grant::parse(grant).map_or(String::new(), |grant| grant.name)
    }

    fn picks_inside(&self, grant: &str) -> bool {
        Grant::parse(grant).is_ok_and(|grant| grant.tree.starts_with(DEVICE_STORAGE))
    }

    fn relative(&self, grant: &str, picked: &str) -> Result<String, NoteFileError> {
        let (vault, picked) = (Grant::parse(grant)?, Grant::parse(picked)?);
        Some(picked)
            .filter(|picked| picked.tree.starts_with(DEVICE_STORAGE))
            .and_then(|picked| path_inside(&vault.root, &picked.root))
            .ok_or(NoteFileError::new(NoteFileCode::InvalidSelection))
    }

    fn stored(&self, grant: &str) {
        if let Ok(grant) = Grant::parse(grant) {
            // Access that is not given back is harmless: nothing uses it.
            let _: Result<(), _> = self
                .plugin
                .call("releaseOthers", json!({ "tree": grant.tree }));
        }
    }
}

/// Open the system folder picker, starting at the grant `start` when it is given.
/// `None` when cancelled. Without a start the folder is a new vault, so the access
/// is made permanent; a folder inside the vault needs no access of its own.
pub(crate) async fn pick(
    app: &AppHandle,
    start: Option<String>,
) -> Result<Option<String>, NoteFileError> {
    let start = start.as_deref().map(Grant::parse).transpose()?;
    let picked: Option<Grant> = ExportPlugin::of(app)
        .ask(
            "pickFolder",
            json!({ "keep": start.is_none(), "start": start }),
        )
        .await?;
    picked
        .map(|grant| serde_json::to_string(&grant))
        .transpose()
        .map_err(|_| NoteFileError::new(NoteFileCode::Io))
}

struct PluginTree<R: Runtime> {
    plugin: ExportPlugin<R>,
    grant: Grant,
}

#[derive(Deserialize)]
struct Listing {
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Contents {
    contents: Vec<Option<String>>,
}

impl<R: Runtime> DocumentTree for PluginTree<R> {
    fn root(&self) -> &str {
        &self.grant.root
    }

    fn entry(&self, id: &str) -> Result<Option<Entry>, NoteFileError> {
        self.plugin
            .call("entry", json!({ "tree": self.grant.tree, "id": id }))
    }

    fn list(&self, folder: &str) -> Result<Vec<Entry>, NoteFileError> {
        self.plugin
            .call("list", json!({ "tree": self.grant.tree, "id": folder }))
            .map(|listing: Listing| listing.entries)
    }

    fn read(&self, ids: &[&str], limit: usize) -> Result<Vec<Option<Vec<u8>>>, NoteFileError> {
        let read: Contents = self.plugin.call(
            "read",
            json!({ "tree": self.grant.tree, "ids": ids, "limit": limit }),
        )?;
        read.contents
            .into_iter()
            .map(|content| content.map(|encoded| STANDARD.decode(encoded)).transpose())
            .collect::<Result<_, _>>()
            .map_err(|_| NoteFileError::new(NoteFileCode::Io))
    }

    fn create_folder(&self, parent: &str, name: &str) -> Result<Entry, NoteFileError> {
        self.plugin.call(
            "create",
            json!({ "tree": self.grant.tree, "parent": parent, "name": name, "folder": true }),
        )
    }

    fn create(&self, parent: &str, name: &str, mime_type: &str) -> Result<Entry, NoteFileError> {
        self.plugin.call(
            "create",
            json!({
                "tree": self.grant.tree,
                "parent": parent,
                "name": name,
                "folder": false,
                "type": mime_type,
            }),
        )
    }

    fn write(&self, id: &str, bytes: &[u8]) -> Result<(), NoteFileError> {
        let content = STANDARD.encode(bytes);
        self.plugin.call(
            "write",
            json!({ "tree": self.grant.tree, "id": id, "content": content }),
        )
    }

    fn delete(&self, id: &str) -> Result<(), NoteFileError> {
        self.plugin
            .call("delete", json!({ "tree": self.grant.tree, "id": id }))
    }
}
