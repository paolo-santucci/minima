// SPDX-License-Identifier: MPL-2.0
//! The Ko-fi page of minima, opened in the browser of the device.
//!
//! The address is decided here, so the page can open no other. A donation
//! unlocks nothing and minima does not learn of it.

use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

/// `src/lib/support.ts` shows the same address, without the scheme.
const PAGE: &str = "https://ko-fi.com/D1D31YPYRX";

/// Open the page.
///
/// # Errors
///
/// `unavailable` when it is known that nothing opened it.
#[tauri::command]
pub(crate) async fn open_support_page<R: Runtime>(app: AppHandle<R>) -> Result<(), &'static str> {
    app.opener()
        .open_url(PAGE, None::<&str>)
        .map_err(|_| "unavailable")
}

#[cfg(test)]
mod tests {
    use super::PAGE;

    #[test]
    fn the_page_shows_the_address_that_opens() {
        let shown = PAGE.strip_prefix("https://").expect("a secure address");
        let page = include_str!("../../src/lib/support.ts");
        assert!(page.contains(&format!("SUPPORT_ADDRESS = '{shown}'")));
    }
}
