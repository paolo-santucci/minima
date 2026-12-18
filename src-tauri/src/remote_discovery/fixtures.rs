// SPDX-License-Identifier: MPL-2.0
//! Reply builders shared by the tests of the discovery modules.

use crate::sync_http::NativeReply;

pub(crate) const DAV: &str = "https://dav.example.test/books";
pub(crate) const ROOT: &str = "https://dav.example.test/books/";
pub(crate) const BOOKS: &str = "/Books";

pub(crate) fn reply(status: u16, body: &str) -> NativeReply {
    NativeReply {
        status,
        body: body.as_bytes().to_vec(),
        over_limit: false,
    }
}

pub(crate) fn reply_text(reply: NativeReply) -> String {
    String::from_utf8(reply.body).unwrap()
}

pub(crate) fn file(display: &str, rev: &str, size: i64) -> serde_json::Value {
    serde_json::json!({
        ".tag": "file", "name": "n", "id": "id:1", "rev": rev, "size": size,
        "path_lower": display.to_lowercase(), "path_display": display,
    })
}

pub(crate) fn tagged(tag: &str, display: &str) -> serde_json::Value {
    serde_json::json!({
        ".tag": tag, "name": "n",
        "path_lower": display.to_lowercase(), "path_display": display,
    })
}

/// A deleted entry as Dropbox sends it: no display path.
pub(crate) fn deleted(lower: &str) -> serde_json::Value {
    serde_json::json!({ ".tag": "deleted", "name": "n", "path_lower": lower.to_lowercase() })
}

pub(crate) fn page(entries: Vec<serde_json::Value>, cursor: &str, has_more: bool) -> NativeReply {
    reply(
        200,
        &serde_json::json!({ "entries": entries, "cursor": cursor, "has_more": has_more })
            .to_string(),
    )
}

pub(crate) fn reset() -> NativeReply {
    reply(
        409,
        r#"{"error_summary":"reset/..","error":{".tag":"reset"}}"#,
    )
}

fn etag_xml(prefix: &str, etag: Option<&str>) -> String {
    etag.map_or(String::new(), |etag| {
        format!("<{prefix}getetag>{etag}</{prefix}getetag>")
    })
}

/// A file response; `size` is the text of `getcontentlength` (empty omits it).
pub(crate) fn dav_file(prefix: &str, href: &str, etag: Option<&str>, size: &str) -> String {
    let length = if size.is_empty() {
        String::new()
    } else {
        format!("<{prefix}getcontentlength>{size}</{prefix}getcontentlength>")
    };
    format!(
        "<{p}response><{p}href>{href}</{p}href><{p}propstat><{p}prop>{e}{length}<{p}resourcetype/></{p}prop><{p}status>HTTP/1.1 200 OK</{p}status></{p}propstat></{p}response>",
        p = prefix,
        e = etag_xml(prefix, etag)
    )
}

pub(crate) fn dav_collection(prefix: &str, href: &str, etag: Option<&str>) -> String {
    format!(
        "<{p}response><{p}href>{href}</{p}href><{p}propstat><{p}prop>{e}<{p}resourcetype><{p}collection/></{p}resourcetype></{p}prop><{p}status>HTTP/1.1 200 OK</{p}status></{p}propstat></{p}response>",
        p = prefix,
        e = etag_xml(prefix, etag)
    )
}

pub(crate) fn multistatus(prefix: &str, parts: &[String]) -> NativeReply {
    let namespace = if prefix.is_empty() {
        "xmlns=\"DAV:\"".to_owned()
    } else {
        format!("xmlns:{}=\"DAV:\"", prefix.trim_end_matches(':'))
    };
    reply(
        207,
        &format!(
            "<?xml version=\"1.0\"?><{p}multistatus {namespace}>{}</{p}multistatus>",
            parts.concat(),
            p = prefix
        ),
    )
}

pub(crate) fn strong(name: &str) -> String {
    format!("&quot;{name}&quot;")
}

/// A child the server answered for with a failure status of its own.
pub(crate) fn dav_failed(prefix: &str, href: &str, status: u16) -> String {
    format!(
        "<{p}response><{p}href>{href}</{p}href><{p}status>HTTP/1.1 {status} X</{p}status></{p}response>",
        p = prefix
    )
}

/// A child whose properties were all refused: the response is fine, but its only
/// `propstat` is a 404, so no size, ETag or type can be read.
pub(crate) fn dav_without_properties(prefix: &str, href: &str) -> String {
    format!(
        "<{p}response><{p}href>{href}</{p}href><{p}propstat><{p}prop><{p}getcontentlength/></{p}prop><{p}status>HTTP/1.1 404 Not Found</{p}status></{p}propstat></{p}response>",
        p = prefix
    )
}
