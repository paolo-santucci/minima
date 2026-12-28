// SPDX-License-Identifier: MPL-2.0
//! The iOS status bar, hidden while a book is read (UI design bible, section 2).
//!
//! Android hides its bars through `mobile/kotlin/SystemBars.kt` and Linux has
//! none, so the command does nothing there.

use tauri::{Runtime, WebviewWindow};

/// Hides the status bar over the page, or shows it again.
///
/// # Errors
///
/// On iOS, when the window has no web view any more.
#[tauri::command]
pub(crate) fn set_status_bar_hidden<R: Runtime>(
    window: WebviewWindow<R>,
    hidden: bool,
) -> tauri::Result<()> {
    platform::set_hidden(&window, hidden)
}

#[cfg(not(target_os = "ios"))]
mod platform {
    use super::*;

    pub(super) fn set_hidden<R: Runtime>(_: &WebviewWindow<R>, _: bool) -> tauri::Result<()> {
        Ok(())
    }
}

#[cfg(target_os = "ios")]
mod platform {
    use super::*;
    use objc2::{msg_send, runtime::AnyObject};

    pub(super) fn set_hidden<R: Runtime>(
        window: &WebviewWindow<R>,
        hidden: bool,
    ) -> tauri::Result<()> {
        window.with_webview(move |platform| {
            let controller = platform.view_controller().cast::<AnyObject>();
            // SAFETY: Tauri runs this closure on the main thread and the view
            // controller is the live one of tao, whose class declares this
            // setter; it also asks UIKit to read the new value.
            let () = unsafe { msg_send![controller, setPrefersStatusBarHidden: hidden] };
        })
    }
}
