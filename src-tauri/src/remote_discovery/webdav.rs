// SPDX-License-Identifier: MPL-2.0
//! WebDAV listing: the native `PROPFIND` builder and the pure reading of a
//! multistatus.
//!
//! Nothing here touches I/O or the store. The reading is the trust boundary of a
//! listing: a reply is untrusted, so an href is kept only if, once decoded, it lies
//! strictly under the approved folder on the same origin, and a reply that does
//! not even name the collection that was asked for is refused as a whole. The
//! driver in `remote_discovery.rs` relies on both to never sweep on a reply it
//! could not read.

use super::paths::{is_control, is_discoverable_epub_path, parent_of, MAX_SAFE_SIZE};
use crate::bounded_xml::{all, local, parse_xml, Node, XmlError, XmlLimits};
use crate::remote_files_store::ListedFile;
use crate::sync_http::{strong_etag, NativeRequest, SyncError, SyncErrorCode};
use reqwest::Url;
use std::collections::BTreeMap;

/// LIB-008 / DAV-005: the multistatus of one collection.
pub(super) const MAX_MULTISTATUS_BYTES: usize = 4 * 1024 * 1024;
const MAX_HREF_BYTES: usize = 2048;
const MAX_ETAG_BYTES: usize = 256;
/// A multistatus has about ten elements per entry; the bound keeps a hostile
/// reply linear in its size, far below the 4 MiB byte bound.
pub(super) const MULTISTATUS_XML: XmlLimits = XmlLimits {
    max_depth: 32,
    max_nodes: 120_000,
};
const PROPFIND_BODY: &str = r#"<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><getetag/><getcontentlength/><resourcetype/></prop></propfind>"#;

/// `PROPFIND` `Depth: 1` of one collection, addressed by its path relative to the
/// approved folder (`""` is the folder itself). Each segment is percent-encoded and
/// the URL ends in a slash, since redirects are never followed.
///
/// # Errors
///
/// `invalid-destination` if the folder is not a hierarchical URL.
pub(super) fn propfind(destination: &str, collection: &str) -> Result<NativeRequest, SyncError> {
    let invalid = || SyncError::new(SyncErrorCode::InvalidDestination);
    let mut url = Url::parse(destination).map_err(|_| invalid())?;
    {
        let mut segments = url.path_segments_mut().map_err(|_| invalid())?;
        segments.pop_if_empty();
        if !collection.is_empty() {
            segments.extend(collection.split('/'));
        }
        segments.push("");
    }
    let mut headers = BTreeMap::new();
    headers.insert("depth".to_string(), "1".to_string());
    headers.insert("content-type".to_string(), "application/xml".to_string());
    Ok(NativeRequest {
        method: "PROPFIND".to_string(),
        url: url.to_string(),
        headers,
        body: Some(PROPFIND_BODY.to_string()),
    })
}

/// What a multistatus `href` resolved to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Href {
    /// The approved folder itself.
    Folder,
    /// A path strictly under the folder, percent-decoded.
    Path {
        relative: String,
        trailing_slash: bool,
    },
}

/// Strict percent-decoding: every `%` needs two hex digits (either case) and the
/// result must be UTF-8. (The standard parsers accept a leading sign inside the
/// escape.)
fn percent_decode_strict(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let hex = |byte: u8| (byte as char).to_digit(16).map(|digit| digit as u8);
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let high = hex(*bytes.get(i + 1)?)?;
            let low = hex(*bytes.get(i + 2)?)?;
            out.push(high << 4 | low);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A decoded path segment that names exactly one directory entry.
fn is_clean_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && !segment.contains(['/', '\\'])
        && !segment.chars().any(is_control)
}

/// The path part of an href, so the checks below never look at a host name.
fn href_path(href: &str) -> &str {
    if let Some(rest) = href.strip_prefix("//") {
        return rest.find('/').map_or("", |index| &rest[index..]);
    }
    if let Some((scheme, rest)) = href.split_once("://") {
        let is_scheme = !scheme.is_empty()
            && scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'));
        if is_scheme {
            return rest.find('/').map_or("", |index| &rest[index..]);
        }
    }
    href
}

/// Check the segments of the href as the server wrote them, before the URL
/// parser resolves anything: a dot segment, an empty segment (other than the
/// trailing one of a collection), an encoded slash or backslash and an encoded
/// control character are refused here, because resolving would hide them.
fn href_segments_are_clean(href: &str) -> bool {
    let path = href_path(href);
    let mut segments: Vec<&str> = path.split('/').collect();
    if path.starts_with('/') {
        segments.remove(0);
    }
    let last = segments.len().saturating_sub(1);
    segments.iter().enumerate().all(|(index, segment)| {
        if segment.is_empty() {
            return index == last;
        }
        percent_decode_strict(segment).is_some_and(|decoded| is_clean_segment(&decoded))
    })
}

/// The decoded segments of a URL path and whether it ends in a slash. `None` if
/// any segment is empty, a dot segment, holds a separator or control character, or
/// does not decode.
fn decoded_segments(path: &str) -> Option<(Vec<String>, bool)> {
    let trailing_slash = path.len() > 1 && path.ends_with('/');
    let body = path.trim_matches('/');
    if body.is_empty() {
        return Some((Vec::new(), trailing_slash));
    }
    let mut segments = Vec::new();
    for segment in body.split('/') {
        let decoded = percent_decode_strict(segment)?;
        if !is_clean_segment(&decoded) {
            return None;
        }
        segments.push(decoded);
    }
    Some((segments, trailing_slash))
}

/// Resolve a multistatus `href` against the URL that was requested.
///
/// The result is a path relative to `folder`, strictly under it, or the folder
/// itself. Everything else is `None`: another host, port or scheme, a path outside
/// the folder, a query or fragment, a dot or empty segment, a backslash, an
/// encoded slash or control character, bad percent-encoding, or a value over
/// 2,048 bytes. `request_url` is only the base for a relative href.
///
/// The folder prefix is compared on the decoded segments, not on the escaped
/// text: servers differ in which characters they escape (`%28` or `(`) and in the
/// case of the hex digits (`%c3%a0` or `%C3%A0`), and an escaped comparison would
/// reject every entry of such a server.
pub(super) fn normalize_href(raw: &str, request_url: &Url, folder: &Url) -> Option<Href> {
    let href = raw.trim();
    let hostile = |c: char| c.is_control() || matches!(c, '\\' | '?' | '#');
    if href.is_empty() || href.len() > MAX_HREF_BYTES || href.chars().any(hostile) {
        return None;
    }
    if !href_segments_are_clean(href) {
        return None;
    }
    let resolved = request_url.join(href).ok()?;
    let same_origin = resolved.scheme() == "https"
        && resolved.host_str() == folder.host_str()
        && resolved.port_or_known_default() == folder.port_or_known_default()
        && resolved.username().is_empty()
        && resolved.password().is_none()
        && resolved.query().is_none()
        && resolved.fragment().is_none();
    if !same_origin {
        return None;
    }
    let (base, _) = decoded_segments(folder.path())?;
    let (target, trailing_slash) = decoded_segments(resolved.path())?;
    let rest = target.strip_prefix(base.as_slice())?;
    if rest.is_empty() {
        return Some(Href::Folder);
    }
    Some(Href::Path {
        relative: rest.join("/"),
        trailing_slash,
    })
}

/// One direct child of a listed collection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct DavEntry {
    pub(super) relative: String,
    pub(super) is_collection: bool,
    pub(super) etag: Option<String>,
    pub(super) size: Option<i64>,
}

/// A parsed multistatus: the collection's own ETag and its direct children.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Listing {
    pub(super) own_etag: Option<String>,
    pub(super) entries: Vec<DavEntry>,
    /// Responses whose href was refused (another host, outside the folder, a
    /// hostile segment). A listing with refused responses and no accepted entry
    /// is not trusted to describe the collection.
    pub(super) rejected: u32,
    /// Direct children the server answered for with a failure status of their own
    /// (a 403 or 404 on one entry of an otherwise good reply). They are in the
    /// collection and cannot be read, so they must not look deleted. Hidden
    /// (dot-prefixed) names are left out: discovery never lists them.
    pub(super) unreadable: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ListingError {
    /// Not a usable multistatus document, or one that does not name the
    /// collection that was asked for.
    Malformed,
    /// The document exceeds the element or depth bound: the collection is too large.
    TooLarge,
}

fn children<'a>(node: &'a Node, name: &'a str) -> impl Iterator<Item = &'a Node> {
    node.children
        .iter()
        .filter(move |child| local(&child.name) == name)
}

/// The numeric code of a `status` element such as `HTTP/1.1 200 OK`.
fn status_code(node: &Node) -> Option<u16> {
    children(node, "status")
        .next()
        .and_then(|status| status.text.split_whitespace().nth(1)?.parse().ok())
}

fn is_success(code: u16) -> bool {
    (200..300).contains(&code)
}

/// Parse the multistatus of `collection` (`""` is the folder).
///
/// The response that names the collection itself yields its ETag and is
/// required: a reply that omits it (a proxy that rewrote the base path, or a
/// document of another collection) cannot be trusted to list this one, whatever
/// else it contains. A response whose href does not resolve strictly under the
/// folder is counted in [`Listing::rejected`] and dropped, and so is one that is not
/// a direct child of the collection. Properties come only from `propstat` blocks
/// with a 2xx status, so a `404` block never reads as an empty property.
///
/// # Errors
///
/// `Malformed` for a document that is not a multistatus or does not name the
/// collection; `TooLarge` for one over the element or depth bound.
pub(super) fn parse_multistatus(
    body: &[u8],
    request_url: &Url,
    folder: &Url,
    collection: &str,
) -> Result<Listing, ListingError> {
    let text = std::str::from_utf8(body).map_err(|_| ListingError::Malformed)?;
    let root = parse_xml(text, MULTISTATUS_XML).map_err(|error| match error {
        XmlError::TooDeep | XmlError::TooManyElements => ListingError::TooLarge,
        XmlError::Malformed | XmlError::DeclarationNotAllowed => ListingError::Malformed,
    })?;
    if all(&root, "multistatus").is_empty() {
        return Err(ListingError::Malformed);
    }
    let mut listing = Listing::default();
    let mut own_seen = false;
    for response in all(&root, "response") {
        let Some(href) = children(response, "href").next() else {
            continue;
        };
        let resolved = normalize_href(&href.text, request_url, folder);
        if status_code(response).is_some_and(|code| !is_success(code)) {
            if let Some(Href::Path { relative, .. }) = resolved {
                if parent_of(&relative) == collection && !is_hidden_collection(&relative) {
                    listing.unreadable.push(relative);
                }
            }
            continue;
        }
        let props: Vec<&Node> = children(response, "propstat")
            .filter(|propstat| status_code(propstat).is_some_and(is_success))
            .flat_map(|propstat| children(propstat, "prop"))
            .collect();
        let text_of = |name: &str| {
            props
                .iter()
                .flat_map(|prop| children(prop, name))
                .map(|node| node.text.trim())
                .find(|text| !text.is_empty())
                .map(str::to_owned)
        };
        let etag = text_of("getetag").filter(|etag| etag.len() <= MAX_ETAG_BYTES);
        let collection_type = props
            .iter()
            .flat_map(|prop| children(prop, "resourcetype"))
            .any(|kind| children(kind, "collection").next().is_some());
        let size = text_of("getcontentlength")
            .filter(|digits| digits.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|digits| digits.parse::<i64>().ok())
            .filter(|size| *size <= MAX_SAFE_SIZE);
        let Some(resolved) = resolved else {
            listing.rejected += 1;
            continue;
        };
        match resolved {
            Href::Folder if collection.is_empty() => {
                own_seen = true;
                listing.own_etag = etag;
            }
            Href::Path { relative, .. } if relative == collection => {
                own_seen = true;
                listing.own_etag = etag;
            }
            Href::Path {
                relative,
                trailing_slash,
            } if parent_of(&relative) == collection => listing.entries.push(DavEntry {
                relative,
                is_collection: collection_type || trailing_slash,
                etag,
                size,
            }),
            _ => {}
        }
    }
    if !own_seen {
        return Err(ListingError::Malformed);
    }
    Ok(listing)
}

/// Whether a collection is not walked: a dot-prefixed name, which discovery never
/// lists (LIB-008), so no request is spent on it.
pub(super) fn is_hidden_collection(relative: &str) -> bool {
    relative
        .rsplit('/')
        .next()
        .is_some_and(|name| name.starts_with('.'))
}

/// What a listing's files become.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Recorded {
    pub(super) files: Vec<ListedFile>,
    /// EPUBs that cannot be recorded for lack of a readable size (no
    /// `getcontentlength`, or one that is not a number or exceeds 2^53-1), and
    /// children the server answered for with a failure. Their rows, if any, must
    /// not look deleted.
    pub(super) unrecordable: Vec<String>,
}

/// The files of a listing that are recorded: discoverable EPUBs with a readable
/// size. A strong ETag is the revision; a weak or missing one records the file as
/// unsupported (no revision, no provisional identity). A file with no valid
/// `getcontentlength` is not recorded and is reported in [`Recorded::unrecordable`]
/// (as is every unreadable child) so the caller keeps whatever it held for the
/// path instead of treating the path as gone.
pub(super) fn listed_files(listing: &Listing) -> Recorded {
    let mut recorded = Recorded {
        unrecordable: listing.unreadable.clone(),
        ..Recorded::default()
    };
    for entry in listing
        .entries
        .iter()
        .filter(|entry| !entry.is_collection && is_discoverable_epub_path(&entry.relative))
    {
        let Some(size) = entry.size else {
            recorded.unrecordable.push(entry.relative.clone());
            continue;
        };
        recorded.files.push(ListedFile {
            path: entry.relative.clone(),
            revision: entry
                .etag
                .clone()
                .filter(|etag| strong_etag(etag) && etag.len() <= MAX_ETAG_BYTES),
            size,
            file_id: None,
        });
    }
    recorded
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_discovery::fixtures::{
        dav_collection, dav_file, multistatus, reply_text, strong, DAV, ROOT,
    };

    fn href(raw: &str) -> Option<Href> {
        let folder = Url::parse(DAV).unwrap();
        normalize_href(raw, &Url::parse(ROOT).unwrap(), &folder)
    }

    fn at(folder: &str, raw: &str) -> Option<Href> {
        let folder = Url::parse(folder).unwrap();
        let base = Url::parse(&format!("{}/", folder.as_str().trim_end_matches('/'))).unwrap();
        normalize_href(raw, &base, &folder)
    }

    fn path(relative: &str) -> Option<Href> {
        Some(Href::Path {
            relative: relative.to_owned(),
            trailing_slash: false,
        })
    }

    #[test]
    fn hrefs_resolve_strictly_under_the_folder_and_are_percent_decoded() {
        assert_eq!(href("/books/a.epub"), path("a.epub"));
        assert_eq!(
            href("https://dav.example.test/books/a.epub"),
            path("a.epub")
        );
        assert_eq!(
            href("https://DAV.example.test:443/books/a.epub"),
            path("a.epub")
        );
        assert_eq!(href("a.epub"), path("a.epub"));
        assert_eq!(href(" /books/a.epub \n"), path("a.epub"));
        assert_eq!(
            href("/books/Calibre/Au%20thor/b%C3%A9.epub"),
            path("Calibre/Au thor/bé.epub")
        );
        assert_eq!(href("/books/a%2520b.epub"), path("a%20b.epub"));
        assert_eq!(
            href("/books/sub/"),
            Some(Href::Path {
                relative: "sub".to_owned(),
                trailing_slash: true
            })
        );
        for folder in ["/books", "/books/", "https://dav.example.test/books/"] {
            assert_eq!(href(folder), Some(Href::Folder), "{folder}");
        }
    }

    #[test]
    fn the_folder_prefix_is_compared_decoded_whatever_the_server_escapes() {
        // The approved folder is written one way, the server answers another.
        let cases = [
            ("https://dav.example.test/My%20Books", "/My Books/a.epub"),
            ("https://dav.example.test/My%20Books", "/My%20Books/a.epub"),
            (
                "https://dav.example.test/Libri%20(EPUB)",
                "/Libri%20%28EPUB%29/a.epub",
            ),
            (
                "https://dav.example.test/Libri%20%28EPUB%29",
                "/Libri%20(EPUB)/a.epub",
            ),
            ("https://dav.example.test/L%27%C3%A0", "/L'%c3%a0/a.epub"),
            ("https://dav.example.test/L%27%c3%a0", "/L%27%C3%A0/a.epub"),
            ("https://dav.example.test/l%C3%A0", "/là/a.epub"),
        ];
        for (folder, raw) in cases {
            assert_eq!(at(folder, raw), path("a.epub"), "{folder} vs {raw}");
        }
        assert_eq!(
            at("https://dav.example.test/My%20Books", "/My%20books/a.epub"),
            None
        );
        assert_eq!(
            at("https://dav.example.test/L%C3%A0", "/L%C3%A1/a.epub"),
            None
        );
        assert_eq!(
            at("https://dav.example.test/My%20Books", "/My%20Books/"),
            Some(Href::Folder)
        );
    }

    #[test]
    fn hostile_hrefs_are_refused() {
        let hostile = [
            "",
            "   ",
            "/books/%2e%2e/secret.epub",
            "/books/%2E%2E/secret.epub",
            "/books/%2e%2E/secret.epub",
            "/books/../secret.epub",
            "/books/./a.epub",
            "./a.epub",
            "../a.epub",
            "/books/a/../b.epub",
            "/books//a.epub",
            "/books/a//b.epub",
            "//a.epub",
            "///a.epub",
            "//evil.example.test/books/a.epub",
            "/books/a%2Fb.epub",
            "/books/a%2fb.epub",
            "/books/a%5Cb.epub",
            "/books/a\\b.epub",
            "/books/a%00b.epub",
            "/books/a%0Ab.epub",
            "/books/a%7Fb.epub",
            "/books/%ZZ.epub",
            "/books/%FF.epub",
            "/books/a%2.epub",
            "/books/a%+f.epub",
            "https://evil.example.test/books/a.epub",
            "https://dav.example.test:8443/books/a.epub",
            "http://dav.example.test/books/a.epub",
            "https://user@dav.example.test/books/a.epub",
            "ftp://dav.example.test/books/a.epub",
            "mailto:x@example.test",
            "javascript:alert(1)",
            "/other/a.epub",
            "/books-evil/a.epub",
            "/a.epub",
            "/books/a.epub?x=1",
            "/books/a.epub#frag",
        ];
        for raw in hostile {
            assert_eq!(href(raw), None, "{raw:?}");
        }
        assert_eq!(
            href(&format!("/books/{}", "a".repeat(MAX_HREF_BYTES))),
            None
        );
    }

    #[test]
    fn a_proxy_rewritten_base_or_another_host_never_resolves() {
        assert_eq!(href("/remote.php/dav/files/u/books/a.epub"), None);
        assert_eq!(href("https://cdn.example.test/books/a.epub"), None);
        assert_eq!(
            href("https://dav.example.test.evil.test/books/a.epub"),
            None
        );
    }

    #[test]
    fn a_folder_at_the_host_root_and_a_dot_in_a_name_resolve() {
        let folder = Url::parse("https://dav.example.test").unwrap();
        let base = Url::parse("https://dav.example.test/").unwrap();
        assert_eq!(normalize_href("/a.epub", &base, &folder), path("a.epub"));
        assert_eq!(normalize_href("/", &base, &folder), Some(Href::Folder));
        assert_eq!(href("/books/a..b.epub"), path("a..b.epub"));
        assert_eq!(href("/books/.hidden.epub"), path(".hidden.epub"));
    }

    fn parse(body: &str, collection: &str) -> Result<Listing, ListingError> {
        let folder = Url::parse(DAV).unwrap();
        let request = propfind(DAV, collection).unwrap();
        parse_multistatus(
            body.as_bytes(),
            &Url::parse(&request.url).unwrap(),
            &folder,
            collection,
        )
    }

    #[test]
    fn a_multistatus_is_read_whatever_its_namespace_prefix() {
        for prefix in ["D:", "d:", "ns0:", ""] {
            let body = reply_text(multistatus(
                prefix,
                &[
                    dav_collection(prefix, "/books/", Some("&quot;root&quot;")),
                    dav_file(prefix, "/books/a.epub", Some(&strong("e1")), "42"),
                    dav_collection(prefix, "/books/Sub%20Dir/", Some(&strong("s1"))),
                ],
            ));
            let listing = parse(&body, "").unwrap();
            assert_eq!(listing.own_etag.as_deref(), Some("\"root\""), "{prefix}");
            assert_eq!(listing.rejected, 0);
            assert_eq!(
                listing.entries,
                vec![
                    DavEntry {
                        relative: "a.epub".into(),
                        is_collection: false,
                        etag: Some("\"e1\"".into()),
                        size: Some(42)
                    },
                    DavEntry {
                        relative: "Sub Dir".into(),
                        is_collection: true,
                        etag: Some("\"s1\"".into()),
                        size: None
                    },
                ],
                "{prefix}"
            );
        }
    }

    #[test]
    fn a_subcollection_listing_finds_its_own_etag_and_only_its_direct_children() {
        let body = reply_text(multistatus(
            "D:",
            &[
                dav_collection("D:", "/books/A/", Some(&strong("a2"))),
                dav_file("D:", "/books/A/b.epub", Some(&strong("e1")), "1"),
                dav_file("D:", "/books/A/B/deeper.epub", Some(&strong("e2")), "1"),
                dav_file("D:", "/books/top.epub", Some(&strong("e3")), "1"),
            ],
        ));
        let listing = parse(&body, "A").unwrap();
        assert_eq!(listing.own_etag.as_deref(), Some("\"a2\""));
        let names: Vec<_> = listing
            .entries
            .iter()
            .map(|e| e.relative.as_str())
            .collect();
        assert_eq!(names, ["A/b.epub"]);
        assert_eq!(listing.rejected, 0, "a nested entry is not a refused one");
    }

    #[test]
    fn a_reply_that_does_not_name_the_collection_is_refused_whatever_it_lists() {
        // The root's own response is missing; so is a subcollection's.
        let no_own = reply_text(multistatus(
            "D:",
            &[dav_file("D:", "/books/a.epub", Some(&strong("e1")), "1")],
        ));
        assert_eq!(parse(&no_own, "").err(), Some(ListingError::Malformed));
        assert_eq!(parse(&no_own, "A").err(), Some(ListingError::Malformed));
        let empty = reply_text(multistatus("D:", &[]));
        assert_eq!(parse(&empty, "").err(), Some(ListingError::Malformed));
        // The own response is a failed propstat only: still not named.
        let failed = "<D:multistatus xmlns:D=\"DAV:\"><D:response><D:href>/books/</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response></D:multistatus>";
        assert_eq!(parse(failed, "").err(), Some(ListingError::Malformed));
        // A proxy that rewrote the base path: every href is refused, the own one too.
        let rewritten = reply_text(multistatus(
            "D:",
            &[
                dav_collection("D:", "/dav/books/", Some(&strong("r"))),
                dav_file("D:", "/dav/books/a.epub", Some(&strong("e1")), "1"),
            ],
        ));
        assert_eq!(parse(&rewritten, "").err(), Some(ListingError::Malformed));
    }

    #[test]
    fn refused_children_are_counted_not_listed() {
        let body = reply_text(multistatus(
            "D:",
            &[
                dav_collection("D:", "/books/", None),
                dav_file("D:", "/books/%2e%2e/evil.epub", Some(&strong("e")), "1"),
                dav_file(
                    "D:",
                    "https://evil.example.test/books/x.epub",
                    Some(&strong("e")),
                    "1",
                ),
                dav_file("D:", "/books//dbl.epub", Some(&strong("e")), "1"),
            ],
        ));
        let listing = parse(&body, "").unwrap();
        assert_eq!((listing.entries.len(), listing.rejected), (0, 3));
    }

    #[test]
    fn only_successful_properties_are_read_and_failed_responses_are_dropped() {
        let body = r#"<D:multistatus xmlns:D="DAV:">
            <D:response><D:href>/books/</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
            <D:response><D:href>/books/a.epub</D:href>
              <D:propstat><D:prop><D:getetag>&quot;e1&quot;</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
              <D:propstat><D:prop><D:getcontentlength/></D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>
            </D:response>
            <D:response><D:href>/books/b.epub</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>
            <D:response><D:href>/books/c.epub</D:href>
              <D:propstat><D:prop><D:getetag>&quot;hidden&quot;</D:getetag><D:getcontentlength>12x</D:getcontentlength></D:prop><D:status>HTTP/1.1 403 Forbidden</D:status></D:propstat>
            </D:response>
            <D:response><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
            <D:response><D:href>/books/d.epub</D:href>
              <D:propstat><D:prop><D:getcontentlength>12x</D:getcontentlength></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
            </D:response>
          </D:multistatus>"#;
        let listing = parse(body, "").unwrap();
        let summary: Vec<_> = listing
            .entries
            .iter()
            .map(|e| (e.relative.as_str(), e.etag.as_deref(), e.size))
            .collect();
        assert_eq!(
            summary,
            [
                ("a.epub", Some("\"e1\""), None),
                ("c.epub", None, None),
                ("d.epub", None, None)
            ]
        );
    }

    #[test]
    fn a_doctype_is_never_expanded_and_malformed_or_foreign_documents_are_refused() {
        let doctype = r#"<?xml version="1.0"?><!DOCTYPE m [<!ENTITY big "AAAA">]><D:multistatus xmlns:D="DAV:"><D:response><D:href>/books/</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response><D:response><D:href>/books/&big;.epub</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>"#;
        let listing = parse(doctype, "").unwrap();
        assert_eq!(listing.entries.len(), 1);
        assert_eq!(listing.entries[0].relative, "&big;.epub");
        for body in [
            "",
            "<a>",
            "<D:multistatus xmlns:D=\"DAV:\"><D:response></D:multistatus>",
            "<html><body>not dav</body></html>",
            "<D:multistatus xmlns:D=\"DAV:\"><!ENTITY x 'y'></D:multistatus>",
        ] {
            assert_eq!(
                parse(body, "").err(),
                Some(ListingError::Malformed),
                "{body:?}"
            );
        }
        let invalid_utf8 = [b'<', 0xff, 0xfe];
        let folder = Url::parse(DAV).unwrap();
        let url = Url::parse(ROOT).unwrap();
        assert_eq!(
            parse_multistatus(&invalid_utf8, &url, &folder, "").err(),
            Some(ListingError::Malformed)
        );
    }

    #[test]
    fn an_oversized_element_tree_is_a_bound_not_a_crash() {
        let wide = format!(
            "<D:multistatus xmlns:D=\"DAV:\">{}</D:multistatus>",
            "<a/>".repeat(MULTISTATUS_XML.max_nodes + 1)
        );
        assert_eq!(parse(&wide, "").err(), Some(ListingError::TooLarge));
        let deep = format!(
            "<D:multistatus xmlns:D=\"DAV:\">{}{}</D:multistatus>",
            "<a>".repeat(MULTISTATUS_XML.max_depth + 1),
            "</a>".repeat(MULTISTATUS_XML.max_depth + 1)
        );
        assert_eq!(parse(&deep, "").err(), Some(ListingError::TooLarge));
    }

    #[test]
    fn the_propfind_builder_encodes_each_segment_and_asks_depth_one_only() {
        let request = propfind(DAV, "A/B C").unwrap();
        assert_eq!(request.method, "PROPFIND");
        assert_eq!(request.url, "https://dav.example.test/books/A/B%20C/");
        assert_eq!(request.headers.get("depth").map(String::as_str), Some("1"));
        assert_eq!(propfind(DAV, "").unwrap().url, ROOT);
        assert_eq!(
            propfind("https://dav.example.test", "").unwrap().url,
            "https://dav.example.test/"
        );
        for name in request.headers.keys() {
            assert!(matches!(name.as_str(), "content-type" | "depth"), "{name}");
        }
    }

    #[test]
    fn hidden_collections_and_unsized_or_weak_files_are_decided_here() {
        assert!(is_hidden_collection(".git") && is_hidden_collection("A/.cache"));
        assert!(!is_hidden_collection("A/b.d") && !is_hidden_collection("A"));
        let entry = |relative: &str, etag: Option<&str>, size: Option<i64>| DavEntry {
            relative: relative.to_owned(),
            is_collection: false,
            etag: etag.map(str::to_owned),
            size,
        };
        let listing = Listing {
            unreadable: vec!["gone.epub".to_owned()],
            entries: vec![
                entry("a.epub", Some("\"e\""), Some(5)),
                entry("weak.epub", Some("W/\"e\""), Some(5)),
                entry("none.epub", None, Some(5)),
                entry("nosize.epub", Some("\"e\""), None),
                entry("notes.txt", Some("\"e\""), Some(5)),
                entry(".hidden.epub", Some("\"e\""), Some(5)),
                DavEntry {
                    is_collection: true,
                    ..entry("dir.epub", Some("\"e\""), None)
                },
            ],
            ..Listing::default()
        };
        let recorded = listed_files(&listing);
        assert_eq!(
            recorded.unrecordable,
            ["gone.epub", "nosize.epub"],
            "an unreadable child and an EPUB without a size are never taken for deleted"
        );
        let summary: Vec<_> = recorded
            .files
            .iter()
            .map(|file| (file.path.as_str(), file.revision.as_deref(), file.size))
            .collect();
        assert_eq!(
            summary,
            [
                ("a.epub", Some("\"e\""), 5),
                ("weak.epub", None, 5),
                ("none.epub", None, 5)
            ]
        );
    }
}
