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

use std::collections::HashMap;
use std::fmt;

const MAX_DEPTH: usize = 64;
const MAX_NODES: usize = 20_000;
const MAX_FIELD_BYTES: usize = 1024;
const MAX_AUTHORS: usize = 32;
const MAX_SUBJECTS: usize = 32;
const MAX_ENTITY_BYTES: usize = 32;
const MAX_PAGES_DIGITS: usize = 7;
/// Titles and collections examined, and refinements kept per (target, property).
/// A package declares a handful; the bound keeps a hostile one linear.
const MAX_CANDIDATES: usize = 8;

/// Why a document was refused. None of the variants carries document text, so an
/// error is safe to log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MetadataError {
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
pub(crate) struct Author {
    pub(crate) name: String,
    pub(crate) sort: String,
}

/// The catalog fields of LIB-003 that a package document can provide.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PackageMetadata {
    pub(crate) subtitle: Option<String>,
    /// The sort key of the title: the declared one, else the title itself. `None`
    /// when the package declares no title, so the column stays NULL. The title
    /// proper is not a field: the catalog keeps the title it was imported with.
    pub(crate) title_sort: Option<String>,
    pub(crate) authors: Vec<Author>,
    /// `YYYY`, `YYYY-MM` or `YYYY-MM-DD`.
    pub(crate) published: Option<String>,
    pub(crate) series: Option<String>,
    pub(crate) series_index: Option<f64>,
    pub(crate) publisher: Option<String>,
    pub(crate) language: Option<String>,
    pub(crate) isbn10: Option<String>,
    pub(crate) isbn13: Option<String>,
    pub(crate) subjects: Vec<String>,
    /// The page count the package declares (`schema:numberOfPages`). The page-list
    /// fallback needs the navigation document: see [`count_page_list`] and
    /// [`PackageMetadata::nav_path`].
    pub(crate) pages: Option<u32>,
    /// Cover image path inside the ZIP, relative to its root. `None` when the package
    /// declares none or the href would leave the ZIP root.
    // The TypeScript twin exposes `coverPath`; the cover work reads it next, so it
    // stays even though the backfill does not write it.
    #[allow(dead_code)]
    pub(crate) cover_path: Option<String>,
    /// Navigation document path inside the ZIP (EPUB 3 nav, else the EPUB 2 NCX), for
    /// the caller to inflate and pass to [`count_page_list`].
    pub(crate) nav_path: Option<String>,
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
    let mut stack = vec![Node {
        name: "#root".to_owned(),
        ..Node::default()
    }];
    let mut nodes = 0usize;
    let mut i = 0usize;
    while i < xml.len() {
        let at_prolog = stack.len() == 1 && nodes == 0;
        let lt = xml[i..].find('<').map(|p| p + i);
        let text_end = lt.unwrap_or(xml.len());
        let current = stack.last_mut().ok_or(MetadataError::Malformed)?;
        current.text.push_str(&decode_entities(&xml[i..text_end]));
        let Some(lt) = lt else { break };
        let tail = &xml[lt..];
        if tail.starts_with("<!--") {
            i = lt + end_of(tail, 4, "-->")?;
        } else if tail.starts_with("<![CDATA[") {
            let content_end = tail[9..].find("]]>").ok_or(MetadataError::Malformed)? + 9;
            current.text.push_str(&tail[9..content_end]);
            i = lt + content_end + 3;
        } else if tail.starts_with("<?") {
            i = lt + end_of(tail, 2, "?>")?;
        } else if tail.starts_with("<!DOCTYPE") && at_prolog {
            i = lt + skip_doctype(tail)?;
        } else if tail.starts_with("<!") {
            return Err(MetadataError::DeclarationNotAllowed);
        } else if tail.starts_with("</") {
            let end = tail.find('>').ok_or(MetadataError::Malformed)?;
            close_element(&mut stack, &tail[2..end])?;
            i = lt + end + 1;
        } else {
            let tag = scan_start_tag(tail)?;
            nodes += 1;
            if nodes > MAX_NODES {
                return Err(MetadataError::TooManyElements);
            }
            if tag.self_closing {
                current.children.push(tag.node);
            } else {
                stack.push(tag.node);
                if stack.len() > MAX_DEPTH {
                    return Err(MetadataError::TooDeep);
                }
            }
            i = lt + tag.len;
        }
    }
    match (stack.pop(), stack.is_empty()) {
        (Some(root), true) => Ok(root),
        _ => Err(MetadataError::Malformed),
    }
}

/// Offset in `tail` just past the first `terminator` found at or after `from`.
fn end_of(tail: &str, from: usize, terminator: &str) -> Result<usize, MetadataError> {
    let found = tail[from..]
        .find(terminator)
        .ok_or(MetadataError::Malformed)?;
    Ok(from + found + terminator.len())
}

/// Length of the `<!DOCTYPE ...>` at the start of `tail`, so the caller can step
/// over it. The declaration is skipped, never interpreted: no entity, element or
/// attribute-list declaration inside its bracketed internal subset is defined, and
/// no external identifier is followed, so `&name;` for a declared entity stays
/// text. Quoted strings (where a `>` or `]` is data) and comments or processing
/// instructions inside the subset are stepped over as units.
fn skip_doctype(tail: &str) -> Result<usize, MetadataError> {
    let bytes = tail.as_bytes();
    let mut i = "<!DOCTYPE".len();
    let mut quote = 0u8;
    let mut in_subset = false;
    while i < bytes.len() {
        let c = bytes[i];
        if quote != 0 {
            if c == quote {
                quote = 0;
            }
        } else if in_subset && bytes[i..].starts_with(b"<!--") {
            i += end_of(&tail[i..], 4, "-->")?;
            continue;
        } else if in_subset && bytes[i..].starts_with(b"<?") {
            i += end_of(&tail[i..], 2, "?>")?;
            continue;
        } else {
            match c {
                b'"' | b'\'' => quote = c,
                b'[' => in_subset = true,
                b']' => in_subset = false,
                b'>' if !in_subset => return Ok(i + 1),
                _ => {}
            }
        }
        i += 1;
    }
    Err(MetadataError::Malformed)
}

/// Pops the open element when `name` (the text of an end tag) closes it.
fn close_element(stack: &mut Vec<Node>, name: &str) -> Result<(), MetadataError> {
    let closes_current = stack.last().is_some_and(|open| open.name == name.trim());
    if stack.len() < 2 || !closes_current {
        return Err(MetadataError::Malformed);
    }
    let closed = stack.pop().ok_or(MetadataError::Malformed)?;
    let parent = stack.last_mut().ok_or(MetadataError::Malformed)?;
    parent.children.push(closed);
    Ok(())
}

/// A scanned start tag: the element (without children), the byte length of the tag
/// including both angle brackets, and whether it closes itself.
struct StartTag {
    node: Node,
    len: usize,
    self_closing: bool,
}

/// Scans the start tag at the beginning of `tail` up to its closing `>`, which
/// is the first one outside quoted attribute values.
fn scan_start_tag(tail: &str) -> Result<StartTag, MetadataError> {
    let bytes = tail.as_bytes();
    let mut end = 1;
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
    let inner = &tail[1..if self_closing { end - 1 } else { end }];
    let name_len = inner
        .find(|c: char| c.is_whitespace() || matches!(c, '/' | '>'))
        .unwrap_or(inner.len());
    if name_len == 0 {
        return Err(MetadataError::Malformed);
    }
    let node = Node {
        name: inner[..name_len].to_owned(),
        attrs: parse_attrs(&inner[name_len..]),
        ..Node::default()
    };
    Ok(StartTag {
        node,
        len: end + 1,
        self_closing,
    })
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

/// Invisible Unicode format characters (category Cf) that can reorder or hide text:
/// zero-width and directional marks U+200B-200F, bidirectional embeddings and
/// overrides U+202A-202E, the word joiner U+2060 and isolates U+2066-2069, and the
/// byte order mark U+FEFF. The zero-width joiner U+200D is among them: emoji
/// sequences in a title are out of scope, a spoofed display name is not.
fn is_format_char(c: char) -> bool {
    matches!(
        c,
        '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'
            | '\u{2066}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

/// Control characters become spaces, format characters are dropped, whitespace
/// collapses, and the result is clipped to `MAX_FIELD_BYTES` on a character
/// boundary.
fn clean(text: &str) -> String {
    let spaced: String = text
        .chars()
        .filter(|c| !is_format_char(*c))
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
pub(crate) fn parse_container(xml: &str) -> Result<String, MetadataError> {
    let root = parse_xml(xml)?;
    all(&root, "rootfile")
        .into_iter()
        .find_map(|node| attr(node, "full-path").filter(|path| !path.is_empty()))
        .and_then(normalize_zip_path)
        .ok_or(MetadataError::NoPackageDocument)
}

/// A `full-path` is a ZIP entry name, not a URL: it is neither percent-decoded
/// nor cut at `#`, so `a%20b.opf` and `a#b.opf` name exactly those entries. It
/// is only normalized (empty and "." segments dropped) and refused when absolute,
/// when it contains a backslash or control character, or when any segment is "..".
fn normalize_zip_path(path: &str) -> Option<String> {
    if path.starts_with('/') || path.contains('\\') || path.chars().any(char::is_control) {
        return None;
    }
    let segments: Vec<&str> = path
        .split('/')
        .filter(|segment| !matches!(*segment, "" | "."))
        .collect();
    let escapes = segments.contains(&"..");
    (!segments.is_empty() && !escapes).then(|| segments.join("/"))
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

    /// Check value of the first nine digits, weighted 10 down to 2: 0 to 9, or 10
    /// for the check character "X".
    fn check10(first9: &[u8]) -> u32 {
        let sum: u32 = first9
            .iter()
            .zip((2..=10u32).rev())
            .map(|(b, weight)| weight * digit(*b))
            .sum();
        (11 - sum % 11) % 11
    }

    /// Check digit of the first twelve digits, weighted 1 and 3 alternately.
    fn check13(first12: &[u8]) -> u32 {
        let sum: u32 = first12
            .iter()
            .zip([1u32, 3].into_iter().cycle())
            .map(|(b, weight)| weight * digit(*b))
            .sum();
        (10 - sum % 10) % 10
    }

    fn is_valid10(value: &str) -> bool {
        let b = value.as_bytes();
        let last = match b.get(9) {
            Some(b'X') => 10,
            Some(d) if d.is_ascii_digit() => digit(*d),
            _ => return false,
        };
        b.len() == 10 && b[..9].iter().all(u8::is_ascii_digit) && check10(&b[..9]) == last
    }

    fn is_valid13(value: &str) -> bool {
        let b = value.as_bytes();
        b.len() == 13 && b.iter().all(u8::is_ascii_digit) && check13(&b[..12]) == digit(b[12])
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
        // 10 is the check character "X"; from_digit refuses it.
        let check = char::from_digit(check10(first9.as_bytes()), 10).unwrap_or('X');
        Some(format!("{first9}{check}"))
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

/// Refinements of the element with `id` for `property`, in document order; empty
/// when the element has no id or no such refinement.
fn refinement_values<'a>(index: &'a Refinements, id: Option<&str>, property: &str) -> &'a [String] {
    id.and_then(|id| index.get(id))
        .and_then(|by_property| by_property.get(property))
        .map_or(&[], Vec::as_slice)
}

/// Refinement texts by refined element id, then property.
type Refinements<'n> = HashMap<&'n str, HashMap<&'n str, Vec<String>>>;

/// Extracts catalog metadata from a package document (OPF), for EPUB 2, EPUB 3 and
/// Calibre-written files.
///
/// `opf_path` is the document's own path in the ZIP; it anchors the cover and
/// navigation hrefs.
///
/// # Errors
/// The XML is refused (see [`MetadataError`]) or has no `package` element.
pub(crate) fn parse_package(xml: &str, opf_path: &str) -> Result<PackageMetadata, MetadataError> {
    let root = parse_xml(xml)?;
    let pkg = *all(&root, "package")
        .first()
        .ok_or(MetadataError::NotAPackage)?;
    let metas = all(pkg, "meta");
    let text = |node: &Node| clean(&node.text);
    // EPUB 3 refinements, indexed once by (refined id, property) so a lookup does
    // not rescan every meta element.
    let mut refinements: Refinements = HashMap::new();
    for meta in &metas {
        let target = attr(meta, "refines").and_then(|refines| refines.strip_prefix('#'));
        let (Some(target), Some(property)) = (target, attr(meta, "property")) else {
            continue;
        };
        let value = text(meta);
        let bucket = refinements
            .entry(target)
            .or_default()
            .entry(property)
            .or_default();
        if !value.is_empty() && bucket.len() < MAX_CANDIDATES {
            bucket.push(value);
        }
    }
    let refined = |id: Option<&str>, property: &str| refinement_values(&refinements, id, property);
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

    let mut titles = elements("title");
    titles.truncate(MAX_CANDIDATES);
    let is_subtitle = |n: &Node| {
        refined(attr(n, "id"), "title-type")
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
        refined(attr(n, "id"), "file-as")
            .first()
            .cloned()
            .unwrap_or_else(|| clean(attr(n, "file-as").unwrap_or("")))
    });
    let title_sort = [
        calibre("calibre:title_sort"),
        main_sort.unwrap_or_default(),
        title,
    ]
    .into_iter()
    .find(|candidate| !candidate.is_empty());

    let authors = elements("creator")
        .into_iter()
        .take(MAX_AUTHORS)
        .map(|n| {
            let name = text(n);
            let sort = refined(attr(n, "id"), "file-as")
                .first()
                .cloned()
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

    let collection = metas
        .iter()
        .copied()
        .filter(|m| attr(m, "property") == Some("belongs-to-collection"))
        .take(MAX_CANDIDATES)
        .find(|c| {
            refined(attr(c, "id"), "collection-type")
                .iter()
                .any(|t| t == "series")
        });
    let series = match collection {
        Some(c) => text(c),
        None => calibre("calibre:series"),
    };
    let index_text = match collection {
        Some(c) => refined(attr(c, "id"), "group-position")
            .first()
            .cloned()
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
        .and_then(|t| t.parse().ok())
        .filter(|pages| *pages > 0);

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
pub(crate) fn count_page_list(nav_xml: &str) -> Result<Option<u32>, MetadataError> {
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

    /// The cleaned title of a package that declares no other sort key.
    fn title_of(xml: &str) -> String {
        parse_package(xml, "a.opf").unwrap().title_sort.unwrap()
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
        assert_eq!(m.subtitle, None);
        assert_eq!(m.title_sort, s("Nome della rosa, Il"));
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
        assert_eq!(m.subtitle, s("The subtitle"));
        assert_eq!(m.title_sort, s("Main A, The"));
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
        assert_eq!(m.title_sort, s("Solo"));
        assert!(m.authors.is_empty());
        assert_eq!(
            (m.published, m.series, m.isbn13, m.cover_path),
            (None, None, None, None)
        );
    }

    const NCX_DOCTYPE: &str = r#"<?xml version="1.0"?><!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd"><ncx><pageList><pageTarget/><pageTarget/></pageList></ncx>"#;

    #[test]
    fn a_doctype_is_skipped_in_the_ncx_the_opf_and_the_container() {
        assert_eq!(count_page_list(NCX_DOCTYPE), Ok(Some(2)));
        let opf = r#"<!DOCTYPE package PUBLIC "-//x//y" "z.dtd"><package><metadata><dc:title>With doctype</dc:title></metadata></package>"#;
        assert_eq!(title_of(opf), "With doctype");
        let container =
            r#"<!DOCTYPE container><container><rootfile full-path="a.opf"/></container>"#;
        assert_eq!(parse_container(container).as_deref(), Ok("a.opf"));
    }

    #[test]
    fn a_doctype_internal_subset_is_skipped_and_its_entities_are_not_expanded() {
        let opf = r#"<!DOCTYPE package [
            <!-- a ] and a > in a comment -->
            <!ENTITY t "Expanded">
            <!ENTITY gt2 "a > b ]">
            <!ELEMENT package ANY>
            <!ATTLIST package x CDATA "y">
            <?pi with a ] and a quote ' ?>
        ]><package><metadata><dc:title>&t; and &gt2;</dc:title></metadata></package>"#;
        assert_eq!(title_of(opf), "&t; and &gt2;");
    }

    #[test]
    fn an_unterminated_or_misplaced_doctype_is_refused() {
        for truncated in [
            "<!DOCTYPE package",
            "<!DOCTYPE package [<!ENTITY x 'y'>",
            "<!DOCTYPE package [<!ENTITY x 'y>]>",
            "<!DOCTYPE package [<!-- open ]>",
            "<!DOCTYPE package \"open>",
        ] {
            assert_eq!(
                parse_package(truncated, "a.opf").unwrap_err(),
                MetadataError::Malformed,
                "{truncated}"
            );
        }
        let after_root = "<package/><!DOCTYPE package>";
        let inside = "<package><!DOCTYPE package></package>";
        let after_element = "<?xml version=\"1.0\"?><package/><!DOCTYPE p>";
        for misplaced in [after_root, inside, after_element] {
            assert_eq!(
                parse_package(misplaced, "a.opf").unwrap_err(),
                MetadataError::DeclarationNotAllowed,
                "{misplaced}"
            );
        }
    }

    #[test]
    fn every_other_declaration_is_still_refused() {
        for xml in [
            "<!ENTITY x 'y'><package/>",
            "<!ELEMENT a ANY><package/>",
            "<!ATTLIST a b CDATA 'c'><package/>",
            "<package><metadata><!ENTITY x 'y'></metadata></package>",
            "<package><!ELEMENT a ANY></package>",
            "<!doctype package><package/>",
        ] {
            assert_eq!(
                parse_package(xml, "a.opf").unwrap_err(),
                MetadataError::DeclarationNotAllowed,
                "{xml}"
            );
        }
        assert_eq!(
            parse_container("<!ENTITY x 'y'><container/>").unwrap_err(),
            MetadataError::DeclarationNotAllowed
        );
    }

    #[test]
    fn a_hostile_package_with_thousands_of_refinements_is_read_in_linear_time() {
        let titles: String = (0..9_900)
            .map(|i| format!(r##"<dc:title id="t{i}">Title {i}</dc:title><meta refines="#t{i}" property="title-type">subtitle</meta>"##))
            .collect();
        let same_target: String = (0..30)
            .map(|_| r##"<meta refines="#t0" property="file-as">sort</meta>"##)
            .collect();
        let xml = format!("<package><metadata>{titles}{same_target}</metadata></package>");
        let started = std::time::Instant::now();

        let m = parse_package(&xml, "a.opf").unwrap();

        assert!(
            started.elapsed() < std::time::Duration::from_secs(2),
            "took {:?}",
            started.elapsed()
        );
        // Every title is a subtitle, so the first stands in as the main one.
        assert_eq!(m.title_sort, s("sort"));
    }

    #[test]
    fn refinements_pick_the_same_fields_as_a_plain_scan_would() {
        let xml = r##"<package><metadata>
            <dc:title id="a">Plain</dc:title>
            <dc:title id="b">Sub</dc:title>
            <dc:title id="c">Another sub</dc:title>
            <meta refines="#b" property="title-type">subtitle</meta>
            <meta refines="#c" property="title-type">subtitle</meta>
            <meta refines="#a" property="file-as">First sort</meta>
            <meta refines="#a" property="file-as">Second sort</meta>
            <meta refines="a" property="file-as">No hash</meta>
            <meta id="k1" property="belongs-to-collection">Not a series</meta>
            <meta refines="#k1" property="collection-type">set</meta>
            <meta id="k2" property="belongs-to-collection">The series</meta>
            <meta refines="#k2" property="collection-type">series</meta>
            <meta refines="#k2" property="group-position">2</meta>
        </metadata></package>"##;
        let m = parse_package(xml, "a.opf").unwrap();
        assert_eq!(m.subtitle, s("Sub"));
        assert_eq!(m.title_sort, s("First sort"));
        assert_eq!((m.series, m.series_index), (s("The series"), Some(2.0)));
    }

    #[test]
    fn only_the_first_eight_titles_and_collections_are_considered() {
        let subtitles: String = (0..9)
            .map(|i| format!(r##"<dc:title id="s{i}">S{i}</dc:title><meta refines="#s{i}" property="title-type">subtitle</meta>"##))
            .collect();
        let main_ninth =
            format!("<package><metadata>{subtitles}<dc:title>Main</dc:title></metadata></package>");
        // The main title is the tenth: beyond the bound, the first title stands in.
        assert_eq!(title_of(&main_ninth), "S0");
        let late_series = format!(
            r##"<package><metadata>{}<meta id="z" property="belongs-to-collection">Late</meta><meta refines="#z" property="collection-type">series</meta></metadata></package>"##,
            r##"<meta property="belongs-to-collection">x</meta>"##.repeat(8)
        );
        assert_eq!(parse_package(&late_series, "a.opf").unwrap().series, None);
    }

    #[test]
    fn empty_sort_and_zero_pages_are_absent_not_empty_or_zero() {
        let no_title = parse_package("<package><metadata/></package>", "a.opf").unwrap();
        assert_eq!(no_title.title_sort, None);
        let zero = |v: &str| {
            parse_package(&format!(r#"<package><metadata><meta property="schema:numberOfPages">{v}</meta></metadata></package>"#), "a.opf").unwrap().pages
        };
        assert_eq!(zero("0"), None);
        assert_eq!(zero("0000"), None);
        assert_eq!(zero("7"), Some(7));
    }

    #[test]
    fn invisible_format_characters_are_dropped_from_every_text_field() {
        let xml = "<package><metadata><dc:title>A&#x202E;B&#x200B;C&#xFEFF;D&#x2066;E&#x2069;F&#x2060;G&#x200F;H</dc:title><dc:creator>Eve&#x202A;&#x202D;</dc:creator></metadata></package>";
        let m = parse_package(xml, "a.opf").unwrap();
        assert_eq!(m.title_sort, s("ABCDEFGH"));
        assert_eq!(m.authors[0].name, "Eve");
        // Whitespace around a dropped mark still separates words.
        assert_eq!(
            title_of("<package><metadata><dc:title>a &#x200B; b</dc:title></metadata></package>"),
            "a b"
        );
    }

    #[test]
    fn a_container_path_is_normalized_but_not_decoded_or_cut() {
        let container = |path: &str| {
            parse_container(&format!(
                r#"<container><rootfile full-path="{path}"/></container>"#
            ))
        };
        assert_eq!(
            container("OEBPS/a%20b.opf").as_deref(),
            Ok("OEBPS/a%20b.opf")
        );
        assert_eq!(container("a#b.opf").as_deref(), Ok("a#b.opf"));
        assert_eq!(container("./x//y.opf").as_deref(), Ok("x/y.opf"));
        for refused in [
            "a/../b.opf",
            "..",
            "/abs.opf",
            "a\\b.opf",
            "a&#1;b.opf",
            ".",
            "./",
        ] {
            assert_eq!(
                container(refused),
                Err(MetadataError::NoPackageDocument),
                "{refused}"
            );
        }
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
        let title = m.title_sort.unwrap();
        assert!(title.starts_with("A &foo; "));
        assert!(title.len() <= 1024);
    }

    #[test]
    fn clips_on_a_character_boundary() {
        let xml = format!(
            "<package><metadata><dc:title>{}</dc:title></metadata></package>",
            "è".repeat(1000)
        );
        let m = parse_package(&xml, "a.opf").unwrap();
        let title = m.title_sort.unwrap();
        assert_eq!(title.len(), 1024);
        assert!(title.chars().all(|c| c == 'è'));
    }

    #[test]
    fn decodes_numeric_references_and_keeps_invalid_ones() {
        let xml = "<package><metadata><dc:title>&#65;&#x42;&#0;&#xD800;&#x110000;&#99999999999;&lt;&gt;&quot;&apos;&amp;&amp</dc:title></metadata></package>";
        let m = parse_package(xml, "a.opf").unwrap();
        assert_eq!(
            m.title_sort.unwrap(),
            "AB&#0;&#xD800;&#x110000;&#99999999999;<>\"'&&amp"
        );
    }

    #[test]
    fn reads_cdata_skips_comments_and_processing_instructions() {
        let xml = "<?xml version=\"1.0\"?><package><!-- c <b> --><metadata><dc:title><![CDATA[A <b> & B]]></dc:title></metadata></package>";
        assert_eq!(title_of(xml), "A <b> & B");
    }

    #[test]
    fn collapses_whitespace_and_control_characters() {
        let xml =
            "<package><metadata><dc:title>\n  A\u{0007}\tB   C </dc:title></metadata></package>";
        assert_eq!(title_of(xml), "A B C");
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
