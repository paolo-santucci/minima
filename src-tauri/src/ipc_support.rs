// SPDX-License-Identifier: MPL-2.0
//! Two small helpers every remote-file command layer needs: the trusted-window
//! check and the fixed storage error. They are shared here so the layers that read
//! and record a discovered file do not import each other's command module.

use crate::reader_lease::WindowId;
use crate::sync_http::{SyncError, SyncErrorCode};

/// Map any storage or task failure to the fixed `storage-error`; the cause is
/// never forwarded (it may name a path).
pub(crate) fn storage<E>(_: E) -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

/// Accept only the application's own window.
///
/// # Errors
///
/// `caller-authorization-rejected`.
pub(crate) fn require_trusted<R: tauri::Runtime>(
    webview: &tauri::WebviewWindow<R>,
) -> Result<(), SyncError> {
    if WindowId::from_webview(webview).is_trusted() {
        Ok(())
    } else {
        Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected))
    }
}
