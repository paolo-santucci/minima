// SPDX-License-Identifier: MPL-2.0
//! Links to a highlight, `minima://highlight/<book>/<highlight>` (OBS-017), which exported notes carry.
//!
//! The system may open the application with a link before its page has loaded, so the link waits in
//! [`OpenedLink`] until the page takes it. A link only names what to show; any application may open
//! one, so it carries nothing else and anything malformed is dropped. No link is logged.

use crate::materialization_store::{is_fingerprint, is_uuid};
use serde::Serialize;
use std::sync::{Mutex, PoisonError};
use tauri::{AppHandle, Manager, Runtime, State};

/// The contract with `src/lib/highlight-link.ts`, which writes the links.
const PREFIX: &str = "minima://highlight/";
/// The window event of a new link, listened to in `src/lib/highlight-link.ts`.
const ANNOUNCE: &str = "window.dispatchEvent(new Event('minima-highlight-link'))";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HighlightLink {
    book_id: String,
    highlight_id: String,
}

/// The last link opened and not yet taken by the page.
#[derive(Default)]
pub(crate) struct OpenedLink(Mutex<Option<HighlightLink>>);

/// Keep the link among what the system opened the application with, if there is one, and tell the
/// page. A page that is still loading asks by itself.
pub(crate) fn open<R: Runtime>(app: &AppHandle<R>, opened: impl IntoIterator<Item = String>) {
    let Some(link) = opened.into_iter().filter_map(|url| parse(&url)).last() else {
        return;
    };
    *app.state::<OpenedLink>()
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some(link);
    if let Some(window) = app.get_webview_window("main") {
        // A window that is going away has no page to tell.
        let _ = window.eval(ANNOUNCE);
    }
}

/// The link the application was opened with, once.
#[tauri::command]
pub(crate) fn take_highlight_link(opened: State<'_, OpenedLink>) -> Option<HighlightLink> {
    opened
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
}

/// One `/` at the end is accepted: URL normalizers may add it.
fn parse(url: &str) -> Option<HighlightLink> {
    let rest = url.strip_prefix(PREFIX)?;
    let (book_id, highlight_id) = rest.strip_suffix('/').unwrap_or(rest).split_once('/')?;
    (is_fingerprint(book_id) && is_uuid(highlight_id)).then(|| HighlightLink {
        book_id: book_id.to_owned(),
        highlight_id: highlight_id.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const UUID: &str = "11111111-2222-4333-8444-555555555555";

    fn link() -> String {
        format!("{PREFIX}{}/{UUID}", "a".repeat(64))
    }

    #[test]
    fn a_link_names_a_book_and_a_highlight() {
        let expected = Some(HighlightLink {
            book_id: "a".repeat(64),
            highlight_id: UUID.to_owned(),
        });
        assert_eq!(parse(&link()), expected);
        assert_eq!(parse(&(link() + "/")), expected);
    }

    #[test]
    fn anything_else_is_dropped() {
        for foreign in [
            "minima".to_owned(),
            "minima://oauth?code=c&state=s".to_owned(),
            PREFIX.to_owned(),
            format!("{PREFIX}{}", "a".repeat(64)),
            format!("{PREFIX}short/{UUID}"),
            format!("{PREFIX}{}/not-a-uuid", "a".repeat(64)),
            link() + "/more",
            link() + "?x=1",
        ] {
            assert_eq!(parse(&foreign), None, "{foreign}");
        }
    }

    #[test]
    fn the_page_takes_the_last_link_once() {
        let app = tauri::test::mock_app();
        app.manage(OpenedLink::default());
        let newer = link().replace(&"a".repeat(64), &"b".repeat(64));
        open(app.handle(), ["minima".to_owned(), link(), newer.clone()]);
        assert_eq!(take_highlight_link(app.state()), parse(&newer));
        assert_eq!(take_highlight_link(app.state()), None);
    }

    #[test]
    fn a_foreign_link_does_not_replace_a_waiting_one() {
        let app = tauri::test::mock_app();
        app.manage(OpenedLink::default());
        open(app.handle(), [link()]);
        open(app.handle(), ["minima://oauth?code=c".to_owned()]);
        assert_eq!(take_highlight_link(app.state()), parse(&link()));
    }
}
