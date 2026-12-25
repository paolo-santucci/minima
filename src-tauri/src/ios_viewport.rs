/* SPDX-License-Identifier: MPL-2.0 */
//! Edge-to-edge page on iOS.
//!
//! By default UIKit insets the web view's scroll view by the safe area, and
//! WebKit then lays the page out in a viewport shorter than the screen by the
//! top and bottom insets, although `viewport-fit=cover` draws it from the top
//! edge. The remainder shows as an empty strip below the page. The stylesheet
//! already keeps content clear of the insets with `env(safe-area-inset-*)`, so
//! UIKit must not apply them a second time.
use objc2::{msg_send, rc::Retained, runtime::AnyObject};
use objc2_ui_kit::{UIScrollView, UIScrollViewContentInsetAdjustmentBehavior};
use tauri::{Manager, Runtime};

/// Gives the page of the window `label` the whole screen as its viewport.
pub(crate) fn fill_screen<R: Runtime>(manager: &impl Manager<R>, label: &str) -> tauri::Result<()> {
    let webview = manager
        .get_webview_window(label)
        .ok_or(tauri::Error::WebviewNotFound)?;
    webview.with_webview(|platform| {
        let web_view = platform.inner().cast::<AnyObject>();
        // SAFETY: Tauri runs this closure on the main thread and `inner` is its
        // live WKWebView, whose `scrollView` is a non-null UIScrollView.
        let scroll_view: Retained<UIScrollView> = unsafe { msg_send![web_view, scrollView] };
        scroll_view
            .setContentInsetAdjustmentBehavior(UIScrollViewContentInsetAdjustmentBehavior::Never);
    })
}
