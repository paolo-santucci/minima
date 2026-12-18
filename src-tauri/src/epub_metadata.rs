// SPDX-License-Identifier: MPL-2.0
//! Catalog metadata from an EPUB's container and package documents
//! (spec LIB-003, LIB-009).
//!
//! This is the native twin of `src/lib/epub-package.ts` and `src/lib/isbn.ts`: the
//! same extraction rules over the same bounded reader, so both runtimes derive the
//! same catalog row from the same bytes. The module is pure: callers inflate the ZIP
//! entries (LIB-009 bounds the inflated sizes: 64 KiB for `container.xml`, 1 MiB for the
//! OPF) and hand over text; nothing here touches I/O.
//!
//! The XML is untrusted. The reader below is deliberately small. It refuses every
//! `<!` construct other than comments and CDATA, so there is no DTD, no entity
//! definition and no external reference to resolve; only the five predefined entities
//! and numeric character references are decoded, and unknown entities stay as text.
//! Depth, element count, field size, author count and subject count are bounded.
//! Every extracted value is plain text.

use std::fmt;

const MAX_DEPTH: usize = 64;
const MAX_NODES: usize = 20_000;
const MAX_FIELD_BYTES: usize = 1024;
const MAX_AUTHORS: usize = 32;
const MAX_SUBJECTS: usize = 32;
const MAX_ENTITY_BYTES: usize = 32;
const MAX_PAGES_DIGITS: usize = 7;

/// Why a document was refused. None of the variants carries document text, so an
/// error is safe to log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MetadataError {
    /// Not well-formed XML (unbalanced tags, unterminated construct, missing name).
    Malformed,
    /// A DTD, entity declaration or any other `<!` construct besides comments and CDATA.
    DeclarationNotAllowed,
    /// Element nesting exceeds the bound.
    TooDeep,
    /// More elements than the bound.
    TooManyElements,
    /// `container.xml` names no usable package document.
    NoPackageDocument,
    /// The document has no `package` element.
    NotAPackage,
}

impl fmt::Display for MetadataError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Malformed => "Malformed XML",
            Self::DeclarationNotAllowed => "XML declarations are not allowed",
            Self::TooDeep => "XML is nested too deeply",
            Self::TooManyElements => "XML has too many elements",
            Self::NoPackageDocument => "The EPUB names no package document",
            Self::NotAPackage => "Not a package document",
        })
    }
}

impl std::error::Error for MetadataError {}

/// One author: the display name and the name to sort by.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Author {
    pub name: String,
    pub sort: String,
}

/// The catalog fields of LIB-003 that a package document can provide.
#[derive(Debug, Clone, PartialEq)]
pub struct PackageMetadata {
    pub title: String,
    pub subtitle: Option<String>,
    pub title_sort: String,
    pub authors: Vec<Author>,
    /// `YYYY`, `YYYY-MM` or `YYYY-MM-DD`.
    pub published: Option<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub publisher: Option<String>,
    pub language: Option<String>,
    pub isbn10: Option<String>,
    pub isbn13: Option<String>,
    pub subjects: Vec<String>,
    /// The page count the package declares (`schema:numberOfPages`). The page-list
    /// fallback needs the navigation document: see [`count_page_list`] and
    /// [`PackageMetadata::nav_path`].
    pub pages: Option<u32>,
    /// Cover image path inside the ZIP, relative to its root. `None` when the package
    /// declares none or the href would leave the ZIP root.
    pub cover_path: Option<String>,
    /// Navigation document path inside the ZIP (EPUB 3 nav, else the EPUB 2 NCX), for
    /// the caller to inflate and pass to [`count_page_list`].
    pub nav_path: Option<String>,
}

#[derive(Default)]
struct Node {
    name: String,
    attrs: Vec<(String, String)>,
    children: Vec<Node>,
    text: String,
}

/// Replaces the five predefined entities and numeric references; anything else,
/// including an out-of-range code point, stays as written.
fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        // The window keeps a run of bare '&' linear; the longest sensible reference is far shorter.
        let semi = rest.bytes().take(MAX_ENTITY_BYTES).position(|b| b == b';');
        let decoded = semi.and_then(|semi| decode_entity(&rest[1..semi]).map(|c| (c, semi)));
        match decoded {
            Some((c, semi)) => {
                out.push(c);
                rest = &rest[semi + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn decode_entity(body: &str) -> Option<char> {
    match body {
        "lt" => return Some('<'),
        "gt" => return Some('>'),
        "amp" => return Some('&'),
        "quot" => return Some('"'),
        "apos" => return Some('\''),
        _ => {}
    }
    let code = if let Some(hex) = body.strip_prefix("#x") {
        if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        u32::from_str_radix(hex, 16).ok()?
    } else {
        let dec = body.strip_prefix('#')?;
        if dec.is_empty() || !dec.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        dec.parse::<u32>().ok()?
    };
    // char::from_u32 already refuses surrogates and values above 0x10FFFF.
    if code == 0 {
        None
    } else {
        char::from_u32(code)
    }
}

/// Attributes of one start tag. A pair that is not `name="value"` or `name='value'`
/// is skipped rather than rejected, as in the TypeScript reader.
fn parse_attrs(mut rest: &str) -> Vec<(String, String)> {
    let is_delimiter = |c: char| c.is_whitespace() || matches!(c, '=' | '/' | '>');
    let mut attrs = Vec::new();
    while let Some(start) = rest.find(|c: char| !is_delimiter(c)) {
        rest = &rest[start..];
        let key_end = rest.find(is_delimiter).unwrap_or(rest.len());
        let key = &rest[..key_end];
        let Some(after_eq) = rest[key_end..].trim_start().strip_prefix('=') else {
            rest = &rest[key_end..];
            continue;
        };
        let after_eq = after_eq.trim_start();
        let Some(quote) = after_eq.chars().next().filter(|c| matches!(c, '"' | '\'')) else {
            rest = after_eq;
            continue;
        };
        let value_area = &after_eq[1..];
        let Some(close) = value_area.find(quote) else {
            rest = value_area;
            continue;
        };
        attrs.push((key.to_owned(), decode_entities(&value_area[..close])));
        rest = &value_area[close + 1..];
    }
    attrs
}

/// Builds the element tree. Positions found with `find` always follow an ASCII
/// delimiter, so every slice below is on a character boundary.
fn parse_xml(xml: &str) -> Result<Node, MetadataError> {
    let bytes = xml.as_bytes();
    let mut stack = vec![Node {
        name: "#root".to_owned(),
        ..Node::default()
    }];
    let mut nodes = 0usize;
    let mut i = 0usize;
    while i < xml.len() {
        let lt = xml[i..].find('<').map(|p| p + i);
        let text_end = lt.unwrap_or(xml.len());
        let Some(current) = stack.last_mut() else {
            return Err(MetadataError::Malformed);
        };
        current.text.push_str(&decode_entities(&xml[i..text_end]));
        let Some(lt) = lt else { break };
        let Some(current) = stack.last_mut() else {
            return Err(MetadataError::Malformed);
        };
        let tail = &xml[lt..];
        if tail.starts_with("<!--") {
            i = lt + 4 + tail[4..].find("-->").ok_or(MetadataError::Malformed)? + 3;
        } else if tail.starts_with("<![CDATA[") {
            let len = tail[9..].find("]]>").ok_or(MetadataError::Malformed)?;
            current.text.push_str(&tail[9..9 + len]);
            i = lt + 9 + len + 3;
        } else if tail.starts_with("<?") {
            i = lt + 2 + tail[2..].find("?>").ok_or(MetadataError::Malformed)? + 2;
        } else if tail.starts_with("<!") {
            return Err(MetadataError::DeclarationNotAllowed);
        } else if tail.starts_with("</") {
            let end = tail.find('>').ok_or(MetadataError::Malformed)?;
            let closes_current = tail[2..end].trim() == current.name;
            if stack.len() < 2 || !closes_current {
                return Err(MetadataError::Malformed);
            }
            let Some(closed) = stack.pop() else {
                return Err(MetadataError::Malformed);
            };
            let Some(parent) = stack.last_mut() else {
                return Err(MetadataError::Malformed);
            };
            parent.children.push(closed);
            i = lt + end + 1;
        } else {
            // Scan to the closing '>' outside quoted attribute values.
            let mut end = lt + 1;
            let mut quote = 0u8;
            while end < bytes.len() {
                let c = bytes[end];
                if quote != 0 {
                    if c == quote {
                        quote = 0;
                    }
                } else if c == b'"' || c == b'\'' {
                    quote = c;
                } else if c == b'>' {
                    break;
                }
                end += 1;
            }
            if end >= bytes.len() {
                return Err(MetadataError::Malformed);
            }
            let self_closing = bytes[end - 1] == b'/';
            let inner = &xml[lt + 1..if self_closing { end - 1 } else { end }];
            let name_len = inner
                .find(|c: char| c.is_whitespace() || matches!(c, '/' | '>'))
                .unwrap_or(inner.len());
            if name_len == 0 {
                return Err(MetadataError::Malformed);
            }
            nodes += 1;
            if nodes > MAX_NODES {
                return Err(MetadataError::TooManyElements);
            }
            let node = Node {
                name: inner[..name_len].to_owned(),
                attrs: parse_attrs(&inner[name_len..]),
                ..Node::default()
            };
            if self_closing {
                current.children.push(node);
            } else {
                stack.push(node);
                if stack.len() > MAX_DEPTH {
                    return Err(MetadataError::TooDeep);
                }
            }
            i = end + 1;
        }
    }
    match (stack.pop(), stack.is_empty()) {
        (Some(root), true) => Ok(root),
        _ => Err(MetadataError::Malformed),
    }
}

/// The part of a qualified name after its first colon.
fn local(name: &str) -> &str {
    name.split_once(':').map_or(name, |(_, rest)| rest)
}

/// An attribute by its local name, so `opf:file-as` and `file-as` both match.
fn attr<'a>(node: &'a Node, name: &str) -> Option<&'a str> {
    node.attrs
        .iter()
        .find(|(key, _)| local(key) == name)
        .map(|(_, value)| value.as_str())
}

/// Descendants with the given local name, in document order.
fn all<'a>(node: &'a Node, name: &str) -> Vec<&'a Node> {
    let mut found = Vec::new();
    for child in &node.children {
        if local(&child.name) == name {
            found.push(child);
        }
        found.extend(all(child, name));
    }
    found
}

fn truncate_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// Control characters become spaces, whitespace collapses, and the result is clipped
/// to `MAX_FIELD_BYTES` on a character boundary.
fn clean(text: &str) -> String {
    let spaced: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_utf8(&collapsed, MAX_FIELD_BYTES).to_owned()
}

/// "Umberto Eco" becomes "Eco, Umberto": the last whitespace-separated token leads.
fn derive_sort_name(name: &str) -> String {
    let parts: Vec<&str> = name.split_whitespace().collect();
    match parts.split_last() {
        Some((last, first)) if !first.is_empty() => format!("{last}, {}", first.join(" ")),
        _ => name.to_owned(),
    }
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'%' {
            out.push(bytes[i]);
            i += 1;
            continue;
        }
        let hex = text.get(i + 1..i + 3)?;
        out.push(u8::from_str_radix(hex, 16).ok()?);
        i += 3;
    }
    String::from_utf8(out).ok()
}

fn has_url_scheme(text: &str) -> bool {
    let Some((scheme, _)) = text.split_once(':') else {
        return false;
    };
    let mut chars = scheme.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
}

/// Resolves a manifest href against the package document, refusing paths that leave
/// the ZIP root, absolute paths, backslashes, URL schemes and control characters.
fn resolve_in_zip(opf_path: &str, href: &str) -> Option<String> {
    let before_fragment = href.split('#').next().unwrap_or("");
    let decoded = percent_decode(before_fragment)?;
    if decoded.is_empty()
        || decoded.starts_with('/')
        || decoded.contains('\\')
        || decoded.chars().any(char::is_control)
        || has_url_scheme(&decoded)
    {
        return None;
    }
    let mut parts: Vec<&str> = opf_path.split('/').collect();
    parts.pop();
    for part in decoded.split('/') {
        match part {
            ".." => {
                parts.pop()?;
            }
            "." | "" => {}
            other => parts.push(other),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Finds the package document path in `META-INF/container.xml`.
///
/// # Errors
/// The XML is refused, or it names no rootfile with a path that stays inside the ZIP.
pub fn parse_container(xml: &str) -> Result<String, MetadataError> {
    let root = parse_xml(xml)?;
    all(&root, "rootfile")
        .into_iter()
        .find_map(|node| attr(node, "full-path").filter(|path| !path.is_empty()))
        .and_then(|path| resolve_in_zip("x", path))
        .ok_or(MetadataError::NoPackageDocument)
}

/// Normalizes a declared date to `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Anything after
/// the date (a time, a zone) is ignored.
fn normalize_date(raw: &str) -> Option<String> {
    let digits_at = |from: usize, len: usize| {
        raw.get(from..from + len)
            .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
    };
    let year = digits_at(0, 4)?;
    let Some(month) = raw.get(4..5).filter(|s| *s == "-").and(digits_at(5, 2)) else {
        return Some(year.to_owned());
    };
    let Some(day) = raw.get(7..8).filter(|s| *s == "-").and(digits_at(8, 2)) else {
        return Some(format!("{year}-{month}"));
    };
    Some(format!("{year}-{month}-{day}"))
}

/// ISBN recognition (LIB-003): validation, the 978-prefix conversion between the two
/// forms, and picking the first valid ISBN-10 and ISBN-13 from the identifiers.
mod isbn {
    /// Strips "urn:isbn:", hyphens and spaces and upper-cases a final x.
    fn normalize(raw: &str) -> String {
        let without_urn = match raw.get(..9) {
            Some(prefix) if prefix.eq_ignore_ascii_case("urn:isbn:") => &raw[9..],
            _ => raw,
        };
        without_urn
            .chars()
            .filter(|c| *c != '-' && !c.is_whitespace())
            .collect::<String>()
            .to_uppercase()
    }

    fn digit(byte: u8) -> u32 {
        u32::from(byte - b'0')
    }

    fn check10(first9: &[u8]) -> char {
        let sum: u32 = first9
            .iter()
            .enumerate()
            .map(|(i, b)| (10 - i as u32) * digit(*b))
            .sum();
        match (11 - sum % 11) % 11 {
            10 => 'X',
            n => char::from(b'0' + n as u8),
        }
    }

    fn check13(first12: &[u8]) -> char {
        let sum: u32 = first12
            .iter()
            .enumerate()
            .map(|(i, b)| if i % 2 == 0 { digit(*b) } else { 3 * digit(*b) })
            .sum();
        char::from(b'0' + ((10 - sum % 10) % 10) as u8)
    }

    fn is_valid10(value: &str) -> bool {
        let b = value.as_bytes();
        b.len() == 10
            && b[..9].iter().all(u8::is_ascii_digit)
            && (b[9].is_ascii_digit() || b[9] == b'X')
            && check10(&b[..9]) == char::from(b[9])
    }

    fn is_valid13(value: &str) -> bool {
        let b = value.as_bytes();
        b.len() == 13 && b.iter().all(u8::is_ascii_digit) && check13(&b[..12]) == char::from(b[12])
    }

    /// Every valid ISBN-10 has a 978 ISBN-13.
    fn to13(isbn10: &str) -> String {
        let first12 = format!("978{}", &isbn10[..9]);
        let check = check13(first12.as_bytes());
        format!("{first12}{check}")
    }

    /// A 979 ISBN-13 has no ISBN-10; the result is `None` for it.
    fn to10(isbn13: &str) -> Option<String> {
        let first9 = isbn13.strip_prefix("978")?.get(..9)?;
        Some(format!("{first9}{}", check10(first9.as_bytes())))
    }

    /// Picks the first identifier that validates as an ISBN-13 and the first that
    /// validates as an ISBN-10, then derives a missing form when the rules allow.
    pub(super) fn pick(identifiers: &[String]) -> (Option<String>, Option<String>) {
        let normalized: Vec<String> = identifiers.iter().map(|id| normalize(id)).collect();
        let mut isbn10 = normalized.iter().find(|v| is_valid10(v)).cloned();
        let mut isbn13 = normalized.iter().find(|v| is_valid13(v)).cloned();
        if isbn10.is_none() {
            isbn10 = isbn13.as_deref().and_then(to10);
        }
        if isbn13.is_none() {
            isbn13 = isbn10.as_deref().map(to13);
        }
        (isbn10, isbn13)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn normalizes_urn_prefixes_hyphens_and_spaces() {
            assert_eq!(normalize("urn:isbn:978-88-452-0000-x"), "978884520000X");
            assert_eq!(normalize("URN:ISBN:0 306 40615 2"), "0306406152");
            assert_eq!(normalize("é"), "É");
        }

        #[test]
        fn validates_check_digits_including_x() {
            assert!(is_valid13("9780306406157"));
            assert!(!is_valid13("9780306406158"));
            assert!(is_valid10("0306406152"));
            assert!(is_valid10("080442957X"));
            assert!(!is_valid10("0306406153"));
            assert!(!is_valid10("03064061X2"));
            assert!(!is_valid13("97803064061é7"));
        }

        #[test]
        fn converts_between_forms_only_where_the_rules_allow() {
            assert_eq!(to13("0306406152"), "9780306406157");
            assert_eq!(to10("9780306406157").as_deref(), Some("0306406152"));
            assert_eq!(to10("9791032305690"), None);
        }

        #[test]
        fn picks_the_first_valid_of_each_form_and_derives_the_missing_one() {
            let ids = |list: &[&str]| list.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
            let some = |s: &str| Some(s.to_owned());
            assert_eq!(
                pick(&ids(&[
                    "uuid:1234",
                    "urn:isbn:978-0-306-40615-7",
                    "0306406152"
                ])),
                (some("0306406152"), some("9780306406157"))
            );
            assert_eq!(
                pick(&ids(&["0-8044-2957-X"])),
                (some("080442957X"), some("9780804429573"))
            );
            assert_eq!(
                pick(&ids(&["9791032305690"])),
                (None, some("9791032305690"))
            );
            assert_eq!(pick(&ids(&["not an isbn", "123"])), (None, None));
        }
    }
}

/// Extracts catalog metadata from a package document (OPF), for EPUB 2, EPUB 3 and
/// Calibre-written files.
///
/// `opf_path` is the document's own path in the ZIP; it anchors the cover and
/// navigation hrefs.
///
/// # Errors
/// The XML is refused (see [`MetadataError`]) or has no `package` element.
pub fn parse_package(xml: &str, opf_path: &str) -> Result<PackageMetadata, MetadataError> {
    let root = parse_xml(xml)?;
    let pkg = *all(&root, "package")
        .first()
        .ok_or(MetadataError::NotAPackage)?;
    let metas = all(pkg, "meta");
    let text = |node: &Node| clean(&node.text);
    let refinements = |id: Option<&str>, property: &str| -> Vec<String> {
        let Some(id) = id else { return Vec::new() };
        let target = format!("#{id}");
        metas
            .iter()
            .filter(|m| {
                attr(m, "refines") == Some(target.as_str()) && attr(m, "property") == Some(property)
            })
            .map(|m| text(m))
            .filter(|t| !t.is_empty())
            .collect()
    };
    let calibre = |name: &str| {
        clean(
            metas
                .iter()
                .find(|m| attr(m, "name") == Some(name))
                .and_then(|m| attr(m, "content"))
                .unwrap_or(""),
        )
    };
    let elements = |name: &str| -> Vec<&Node> {
        all(pkg, name)
            .into_iter()
            .filter(|n| !text(n).is_empty())
            .collect()
    };

    let titles = elements("title");
    let is_subtitle = |n: &Node| {
        refinements(attr(n, "id"), "title-type")
            .iter()
            .any(|t| t == "subtitle")
    };
    let main = titles
        .iter()
        .copied()
        .find(|n| !is_subtitle(n))
        .or_else(|| titles.first().copied());
    let title = main.map(text).unwrap_or_default();
    let subtitle = titles
        .iter()
        .copied()
        .find(|n| main.is_none_or(|m| !std::ptr::eq(m, *n)) && is_subtitle(n))
        .map(text);
    let main_sort = main.map(|n| {
        refinements(attr(n, "id"), "file-as")
            .into_iter()
            .next()
            .unwrap_or_else(|| clean(attr(n, "file-as").unwrap_or("")))
    });
    let title_sort = [
        calibre("calibre:title_sort"),
        main_sort.unwrap_or_default(),
        title.clone(),
    ]
    .into_iter()
    .find(|candidate| !candidate.is_empty())
    .unwrap_or_default();

    let authors = elements("creator")
        .into_iter()
        .take(MAX_AUTHORS)
        .map(|n| {
            let name = text(n);
            let sort = refinements(attr(n, "id"), "file-as")
                .into_iter()
                .next()
                .unwrap_or_else(|| {
                    let declared = clean(attr(n, "file-as").unwrap_or(""));
                    if declared.is_empty() {
                        derive_sort_name(&name)
                    } else {
                        declared
                    }
                });
            Author { name, sort }
        })
        .collect();

    let dates = elements("date");
    let date = dates
        .iter()
        .copied()
        .find(|n| attr(n, "event") == Some("publication"))
        .or_else(|| dates.first().copied());
    let published = date.and_then(|n| normalize_date(&text(n)));

    let collection = metas.iter().copied().find(|m| {
        attr(m, "property") == Some("belongs-to-collection")
            && refinements(attr(m, "id"), "collection-type")
                .iter()
                .any(|t| t == "series")
    });
    let series = match collection {
        Some(c) => text(c),
        None => calibre("calibre:series"),
    };
    let index_text = match collection {
        Some(c) => refinements(attr(c, "id"), "group-position")
            .into_iter()
            .next()
            .unwrap_or_default(),
        None => calibre("calibre:series_index"),
    };
    let series_index = index_text.parse::<f64>().ok().filter(|n| n.is_finite());

    let identifiers: Vec<String> = elements("identifier").into_iter().map(text).collect();
    let (isbn10, isbn13) = isbn::pick(&identifiers);
    let mut subjects: Vec<String> = Vec::new();
    for subject in elements("subject").into_iter().map(text) {
        if subjects.len() == MAX_SUBJECTS {
            break;
        }
        if !subjects.contains(&subject) {
            subjects.push(subject);
        }
    }
    let pages = metas
        .iter()
        .find(|m| attr(m, "property") == Some("schema:numberOfPages"))
        .map(|m| text(m))
        .filter(|t| {
            (1..=MAX_PAGES_DIGITS).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit())
        })
        .and_then(|t| t.parse().ok());

    let manifest = all(pkg, "item");
    let has_property = |item: &Node, wanted: &str| {
        attr(item, "properties")
            .unwrap_or("")
            .split_whitespace()
            .any(|p| p == wanted)
    };
    let cover_id = metas
        .iter()
        .find(|m| attr(m, "name") == Some("cover"))
        .and_then(|m| attr(m, "content"));
    let cover = manifest
        .iter()
        .copied()
        .find(|i| has_property(i, "cover-image"))
        .or_else(|| {
            manifest
                .iter()
                .copied()
                .find(|i| cover_id.is_some() && attr(i, "id") == cover_id)
        });
    let nav = manifest
        .iter()
        .copied()
        .find(|i| has_property(i, "nav"))
        .or_else(|| {
            manifest
                .iter()
                .copied()
                .find(|i| attr(i, "media-type") == Some("application/x-dtbncx+xml"))
        });
    let href = |item: Option<&Node>| {
        item.and_then(|i| attr(i, "href"))
            .filter(|h| !h.is_empty())
            .and_then(|h| resolve_in_zip(opf_path, h))
    };

    Ok(PackageMetadata {
        title,
        subtitle,
        title_sort,
        authors,
        published,
        series: Some(series).filter(|s| !s.is_empty()),
        series_index,
        publisher: elements("publisher").first().map(|n| text(n)),
        language: elements("language").first().map(|n| text(n)),
        isbn10,
        isbn13,
        subjects,
        pages,
        cover_path: href(cover),
        nav_path: href(nav),
    })
}

/// Counts the entries of the navigation document's page list (EPUB 3 `page-list` nav
/// or EPUB 2 NCX `pageList`), the fallback for LIB-003 "pages". `Ok(None)` when it
/// has none. The caller supplies the document, so this stays free of I/O.
///
/// # Errors
/// The XML is refused (see [`MetadataError`]).
pub fn count_page_list(nav_xml: &str) -> Result<Option<u32>, MetadataError> {
    let root = parse_xml(nav_xml)?;
    let page_list_nav = all(&root, "nav").into_iter().find(|n| {
        attr(n, "type")
            .unwrap_or("")
            .split_whitespace()
            .any(|t| t == "page-list")
    });
    let count = match page_list_nav {
        Some(nav) => all(nav, "a").len(),
        None => all(&root, "pageList")
            .first()
            .map_or(0, |list| all(list, "pageTarget").len()),
    };
    Ok(u32::try_from(count).ok().filter(|n| *n > 0))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CALIBRE: &str = r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><dc:title>Il nome della rosa</dc:title><dc:creator opf:file-as="Eco, Umberto" opf:role="aut">Umberto Eco</dc:creator><dc:creator>Second Writer</dc:creator><dc:date opf:event="modification">2020-01-01T00:00:00+00:00</dc:date><dc:date opf:event="publication">1980-10-03T10:00:00</dc:date><dc:publisher>Bompiani &amp; Co</dc:publisher><dc:language>it</dc:language><dc:identifier opf:scheme="uuid">urn:uuid:1234</dc:identifier><dc:identifier opf:scheme="ISBN">978-0-306-40615-7</dc:identifier><dc:subject>Giallo</dc:subject><dc:subject>Storia</dc:subject><dc:subject>Giallo</dc:subject><meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="1.5"/><meta name="calibre:title_sort" content="Nome della rosa, Il"/><meta name="cover" content="cover-img"/></metadata><manifest><item id="cover-img" href="../Images/cover%201.jpg" media-type="image/jpeg"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest></package>"#;

    const EPUB3: &str = r##"<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title id="t1">Main &#x41;</dc:title><dc:title id="t2">The subtitle</dc:title><meta refines="#t2" property="title-type">subtitle</meta><meta refines="#t1" property="file-as">Main A, The</meta><dc:creator id="c1">Italo Calvino</dc:creator><meta refines="#c1" property="file-as">Calvino, I.</meta><dc:creator>Cher</dc:creator><dc:date>2001-05</dc:date><meta id="s" property="belongs-to-collection">Cosmicomics</meta><meta refines="#s" property="collection-type">series</meta><meta refines="#s" property="group-position">3</meta><meta property="schema:numberOfPages">256</meta></metadata><manifest><item id="c" href="img/c.png" properties="cover-image" media-type="image/png"/><item id="n" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest></package>"##;

    fn s(value: &str) -> Option<String> {
        Some(value.to_owned())
    }

    #[test]
    fn container_returns_the_package_path_and_rejects_missing_or_escaping_paths() {
        let ok = r#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#;
        assert_eq!(parse_container(ok).as_deref(), Ok("OEBPS/content.opf"));
        assert_eq!(
            parse_container("<container/>"),
            Err(MetadataError::NoPackageDocument)
        );
        assert_eq!(
            parse_container(r#"<container><rootfile full-path="../x.opf"/></container>"#),
            Err(MetadataError::NoPackageDocument)
        );
        assert_eq!(
            parse_container(r#"<container><rootfile full-path="/abs.opf"/></container>"#),
            Err(MetadataError::NoPackageDocument)
        );
    }

    #[test]
    fn reads_a_calibre_style_epub2_package() {
        let m = parse_package(CALIBRE, "OEBPS/content.opf").unwrap();
        assert_eq!(m.title, "Il nome della rosa");
        assert_eq!(m.subtitle, None);
        assert_eq!(m.title_sort, "Nome della rosa, Il");
        assert_eq!(m.published, s("1980-10-03"));
        assert_eq!(m.series, s("Saga"));
        assert_eq!(m.series_index, Some(1.5));
        assert_eq!(m.publisher, s("Bompiani & Co"));
        assert_eq!(m.language, s("it"));
        assert_eq!(m.isbn10, s("0306406152"));
        assert_eq!(m.isbn13, s("9780306406157"));
        assert_eq!(m.subjects, vec!["Giallo", "Storia"]);
        assert_eq!(m.pages, None);
        assert_eq!(m.cover_path, s("Images/cover 1.jpg"));
        assert_eq!(m.nav_path, s("OEBPS/toc.ncx"));
        assert_eq!(
            m.authors,
            vec![
                Author {
                    name: "Umberto Eco".into(),
                    sort: "Eco, Umberto".into()
                },
                Author {
                    name: "Second Writer".into(),
                    sort: "Writer, Second".into()
                },
            ]
        );
    }

    #[test]
    fn reads_an_epub3_package_with_refinements_series_collection_and_declared_pages() {
        let m = parse_package(EPUB3, "content.opf").unwrap();
        assert_eq!(m.title, "Main A");
        assert_eq!(m.subtitle, s("The subtitle"));
        assert_eq!(m.title_sort, "Main A, The");
        assert_eq!(m.published, s("2001-05"));
        assert_eq!(m.series, s("Cosmicomics"));
        assert_eq!(m.series_index, Some(3.0));
        assert_eq!(m.pages, Some(256));
        assert_eq!(m.cover_path, s("img/c.png"));
        assert_eq!(m.nav_path, s("nav.xhtml"));
        assert_eq!(
            m.authors,
            vec![
                Author {
                    name: "Italo Calvino".into(),
                    sort: "Calvino, I.".into()
                },
                Author {
                    name: "Cher".into(),
                    sort: "Cher".into()
                },
            ]
        );
    }

    #[test]
    fn keeps_missing_fields_none_and_the_title_as_its_own_sort_key() {
        let m = parse_package(
            "<package><metadata><dc:title>Solo</dc:title></metadata></package>",
            "a.opf",
        )
        .unwrap();
        assert_eq!(m.title, "Solo");
        assert_eq!(m.title_sort, "Solo");
        assert!(m.authors.is_empty());
        assert_eq!(
            (m.published, m.series, m.isbn13, m.cover_path),
            (None, None, None, None)
        );
    }

    #[test]
    fn refuses_dtds_and_entity_declarations() {
        let doctype = r#"<!DOCTYPE package [<!ENTITY x "y">]><package/>"#;
        assert_eq!(
            parse_package(doctype, "a.opf").unwrap_err(),
            MetadataError::DeclarationNotAllowed
        );
        let nested = "<package><metadata><!ENTITY x 'y'></metadata></package>";
        assert_eq!(
            parse_package(nested, "a.opf").unwrap_err(),
            MetadataError::DeclarationNotAllowed
        );
        assert_eq!(
            parse_container("<!DOCTYPE c><container/>").unwrap_err(),
            MetadataError::DeclarationNotAllowed
        );
        assert_eq!(
            count_page_list("<!DOCTYPE c><ncx/>").unwrap_err(),
            MetadataError::DeclarationNotAllowed
        );
    }

    #[test]
    fn refuses_malformed_xml_and_non_package_documents() {
        for bad in [
            "<package><metadata/></package",
            "<a><b></a></b>",
            "<a>",
            "</a>",
            "<>",
            "<a b=\"x></a>",
            "<!-- open",
            "<![CDATA[ x",
        ] {
            assert_eq!(
                parse_package(bad, "a.opf").unwrap_err(),
                MetadataError::Malformed,
                "{bad}"
            );
        }
        assert_eq!(
            parse_package("<other/>", "a.opf").unwrap_err(),
            MetadataError::NotAPackage
        );
    }

    #[test]
    fn a_cover_that_leaves_the_zip_root_becomes_none() {
        let escaping = r#"<package><manifest><item id="c" href="../../x.png" properties="cover-image"/></manifest></package>"#;
        assert_eq!(parse_package(escaping, "a/b.opf").unwrap().cover_path, None);
        for href in [
            "/x.png",
            "http://e/x.png",
            "a%5Cb.png",
            "%2Fx.png",
            "%zz.png",
            "%FF.png",
            "..",
            "x%00.png",
            "",
        ] {
            let xml = format!(
                r#"<package><manifest><item href="{href}" properties="cover-image"/></manifest></package>"#
            );
            assert_eq!(
                parse_package(&xml, "a.opf").unwrap().cover_path,
                None,
                "{href}"
            );
        }
        let inside = r#"<package><manifest><item href="./../i/c.png#frag" properties="cover-image"/></manifest></package>"#;
        assert_eq!(
            parse_package(inside, "a/b/c.opf").unwrap().cover_path,
            s("a/i/c.png")
        );
    }

    #[test]
    fn leaves_unknown_entities_undecoded_and_bounds_field_length() {
        let xml = format!(
            "<package><metadata><dc:title>A &foo; {}</dc:title></metadata></package>",
            "x".repeat(3000)
        );
        let m = parse_package(&xml, "a.opf").unwrap();
        assert!(m.title.starts_with("A &foo; "));
        assert!(m.title.len() <= 1024);
    }

    #[test]
    fn clips_on_a_character_boundary() {
        let xml = format!(
            "<package><metadata><dc:title>{}</dc:title></metadata></package>",
            "è".repeat(1000)
        );
        let m = parse_package(&xml, "a.opf").unwrap();
        assert_eq!(m.title.len(), 1024);
        assert!(m.title.chars().all(|c| c == 'è'));
    }

    #[test]
    fn decodes_numeric_references_and_keeps_invalid_ones() {
        let xml = "<package><metadata><dc:title>&#65;&#x42;&#0;&#xD800;&#x110000;&#99999999999;&lt;&gt;&quot;&apos;&amp;&amp</dc:title></metadata></package>";
        let m = parse_package(xml, "a.opf").unwrap();
        assert_eq!(m.title, "AB&#0;&#xD800;&#x110000;&#99999999999;<>\"'&&amp");
    }

    #[test]
    fn reads_cdata_skips_comments_and_processing_instructions() {
        let xml = "<?xml version=\"1.0\"?><package><!-- c <b> --><metadata><dc:title><![CDATA[A <b> & B]]></dc:title></metadata></package>";
        assert_eq!(parse_package(xml, "a.opf").unwrap().title, "A <b> & B");
    }

    #[test]
    fn collapses_whitespace_and_control_characters() {
        let xml =
            "<package><metadata><dc:title>\n  A\u{0007}\tB   C </dc:title></metadata></package>";
        assert_eq!(parse_package(xml, "a.opf").unwrap().title, "A B C");
    }

    #[test]
    fn accepts_single_quoted_attributes_and_namespace_prefixes() {
        let xml = "<opf:package><opf:metadata><dc:title>T</dc:title><dc:creator opf:file-as='Doe, J'>Jane Doe</dc:creator></opf:metadata></opf:package>";
        let m = parse_package(xml, "a.opf").unwrap();
        assert_eq!(
            m.authors,
            vec![Author {
                name: "Jane Doe".into(),
                sort: "Doe, J".into()
            }]
        );
    }

    #[test]
    fn falls_back_to_the_first_date_and_normalizes_it() {
        let date = |d: &str| {
            parse_package(
                &format!("<package><metadata><dc:date>{d}</dc:date></metadata></package>"),
                "a.opf",
            )
            .unwrap()
            .published
        };
        assert_eq!(date("1999"), s("1999"));
        assert_eq!(date("1999-7"), s("1999"));
        assert_eq!(date("1999-07-4"), s("1999-07"));
        assert_eq!(date("1999-07-04T01:02:03Z"), s("1999-07-04"));
        assert_eq!(date("19x9"), None);
        assert_eq!(date("sometime"), None);
    }

    #[test]
    fn bounds_authors_and_subjects() {
        let creators: String = (0..40)
            .map(|i| format!("<dc:creator>Author{i}</dc:creator>"))
            .collect();
        let subjects: String = (0..40)
            .map(|i| format!("<dc:subject>S{i}</dc:subject>"))
            .collect();
        let m = parse_package(
            &format!("<package><metadata>{creators}{subjects}</metadata></package>"),
            "a.opf",
        )
        .unwrap();
        assert_eq!(m.authors.len(), 32);
        assert_eq!(m.subjects.len(), 32);
        assert_eq!(m.subjects[31], "S31");
    }

    #[test]
    fn bounds_depth_and_element_count() {
        let deep = format!("{}{}", "<a>".repeat(70), "</a>".repeat(70));
        assert_eq!(
            parse_package(&deep, "a.opf").unwrap_err(),
            MetadataError::TooDeep
        );
        let shallow = format!(
            "<package>{}{}</package>",
            "<a>".repeat(60),
            "</a>".repeat(60)
        );
        assert!(parse_package(&shallow, "a.opf").is_ok());
        let wide = format!("<package>{}</package>", "<a/>".repeat(20_000));
        assert_eq!(
            parse_package(&wide, "a.opf").unwrap_err(),
            MetadataError::TooManyElements
        );
        let ok = format!("<package>{}</package>", "<a/>".repeat(19_999));
        assert!(parse_package(&ok, "a.opf").is_ok());
    }

    #[test]
    fn reads_series_index_only_when_numeric_and_finite() {
        let index = |v: &str| {
            let xml = format!(
                r#"<package><metadata><meta name="calibre:series" content="S"/><meta name="calibre:series_index" content="{v}"/></metadata></package>"#
            );
            parse_package(&xml, "a.opf").unwrap().series_index
        };
        assert_eq!(index("2"), Some(2.0));
        assert_eq!(index("inf"), None);
        assert_eq!(index("NaN"), None);
        assert_eq!(index("two"), None);
        assert_eq!(index(""), None);
    }

    #[test]
    fn declared_pages_must_be_one_to_seven_digits() {
        let pages = |v: &str| {
            parse_package(&format!(r#"<package><metadata><meta property="schema:numberOfPages">{v}</meta></metadata></package>"#), "a.opf").unwrap().pages
        };
        assert_eq!(pages("1234567"), Some(1_234_567));
        assert_eq!(pages("12345678"), None);
        assert_eq!(pages("12 pages"), None);
        assert_eq!(pages("-3"), None);
    }

    #[test]
    fn counts_page_list_entries_and_page_targets_else_none() {
        let nav3 = r#"<html><body><nav epub:type="toc"><ol><li><a href="a">A</a></li></ol></nav><nav epub:type="page-list"><ol><li><a>1</a></li><li><a>2</a></li></ol></nav></body></html>"#;
        assert_eq!(count_page_list(nav3), Ok(Some(2)));
        assert_eq!(
            count_page_list(
                "<ncx><pageList><pageTarget/><pageTarget/><pageTarget/></pageList></ncx>"
            ),
            Ok(Some(3))
        );
        assert_eq!(count_page_list("<ncx><navMap/></ncx>"), Ok(None));
        assert_eq!(
            count_page_list("<nav epub:type=\"page-list\"></nav>"),
            Ok(None)
        );
    }
}
