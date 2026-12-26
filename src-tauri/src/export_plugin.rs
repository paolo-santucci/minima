// SPDX-License-Identifier: MPL-2.0
//! The Rust end of `mobile/kotlin/ExportPlugin.kt`, the Android code of the export.
//!
//! No capability allows its commands, so only this crate can call it.

use crate::obsidian_file::{NoteFileCode, NoteFileError};
use serde::{de::DeserializeOwned, Serialize};
use tauri::plugin::mobile::PluginInvokeError;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, Runtime};

pub(crate) struct ExportPlugin<R: Runtime>(PluginHandle<R>);

/// Register the plugin; [ExportPlugin::of] finds it from then on.
pub(crate) fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("mobile-export")
        .setup(|app, api| {
            let handle =
                api.register_android_plugin("io.github.paolosantucci.minima", "ExportPlugin")?;
            app.manage(ExportPlugin(handle));
            Ok(())
        })
        .build()
}

impl<R: Runtime> Clone for ExportPlugin<R> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<R: Runtime> ExportPlugin<R> {
    pub(crate) fn of(manager: &impl Manager<R>) -> Self {
        manager.state::<Self>().inner().clone()
    }

    /// Run a command and wait for it. Blocks, so never call it on the main thread.
    pub(crate) fn call<T: DeserializeOwned>(
        &self,
        command: &str,
        payload: impl Serialize,
    ) -> Result<T, NoteFileError> {
        self.0.run_mobile_plugin(command, payload).map_err(failure)
    }

    /// The same for a command that waits for the user.
    pub(crate) async fn ask<T: DeserializeOwned>(
        &self,
        command: &str,
        payload: impl Serialize,
    ) -> Result<T, NoteFileError> {
        self.0
            .run_mobile_plugin_async(command, payload)
            .await
            .map_err(failure)
    }
}

/// The category the plugin gave; every other failure is `io`.
fn failure(error: PluginInvokeError) -> NoteFileError {
    let code = match error {
        PluginInvokeError::InvokeRejected(response) => response.code,
        _ => None,
    };
    NoteFileError::new(match code.as_deref() {
        Some("denied") => NoteFileCode::Denied,
        Some("unavailable") => NoteFileCode::Unavailable,
        _ => NoteFileCode::Io,
    })
}
