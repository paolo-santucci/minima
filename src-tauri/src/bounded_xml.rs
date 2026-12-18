// SPDX-License-Identifier: MPL-2.0
//! A small, bounded reader for untrusted XML, shared by the EPUB package reader
//! ([`crate::epub_metadata`]) and the WebDAV multistatus reader
//! ([`crate::remote_discovery`]).
//!
//! The reader is deliberately small. It refuses every `<!` construct other than
//! comments and CDATA, so there is no DTD, no entity definition and no external
//! reference to resolve; only the five predefined entities and numeric character
//! references are decoded, and unknown entities stay as text. A leading
//! `<!DOCTYPE` is stepped over without being interpreted. Depth and element count
//! are bounded by the caller's [`XmlLimits`]; the caller bounds the document size
//! before handing the text over.

use std::fmt;

const MAX_ENTITY_BYTES: usize = 32;

/// Bounds a caller chooses for one document.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct XmlLimits {
    pub(crate) max_depth: usize,
    pub(crate) max_nodes: usize,
}

/// Why a document was refused. No variant carries document text, so an error is
/// safe to log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum XmlError {
    /// Not well-formed XML (unbalanced tags, unterminated construct, missing name).
    Malformed,
    /// A DTD, entity declaration or any other `<!` construct besides comments and CDATA.
    DeclarationNotAllowed,
    /// Element nesting exceeds the bound.
    TooDeep,
    /// More elements than the bound.
    TooManyElements,
}

impl fmt::Display for XmlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Malformed => "Malformed XML",
            Self::DeclarationNotAllowed => "XML declarations are not allowed",
            Self::TooDeep => "XML is nested too deeply",
            Self::TooManyElements => "XML has too many elements",
        })
    }
}

impl std::error::Error for XmlError {}

/// One element of the parsed tree. `name` keeps its prefix as written, `text` is the
/// decoded character data of the element's own text nodes, concatenated.
#[derive(Default)]
pub(crate) struct Node {
    pub(crate) name: String,
    pub(crate) attrs: Vec<(String, String)>,
    pub(crate) children: Vec<Node>,
    pub(crate) text: String,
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
pub(crate) fn parse_xml(xml: &str, limits: XmlLimits) -> Result<Node, XmlError> {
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
        let current = stack.last_mut().ok_or(XmlError::Malformed)?;
        current.text.push_str(&decode_entities(&xml[i..text_end]));
        let Some(lt) = lt else { break };
        let tail = &xml[lt..];
        if tail.starts_with("<!--") {
            i = lt + end_of(tail, 4, "-->")?;
        } else if tail.starts_with("<![CDATA[") {
            let content_end = tail[9..].find("]]>").ok_or(XmlError::Malformed)? + 9;
            current.text.push_str(&tail[9..content_end]);
            i = lt + content_end + 3;
        } else if tail.starts_with("<?") {
            i = lt + end_of(tail, 2, "?>")?;
        } else if tail.starts_with("<!DOCTYPE") && at_prolog {
            i = lt + skip_doctype(tail)?;
        } else if tail.starts_with("<!") {
            return Err(XmlError::DeclarationNotAllowed);
        } else if tail.starts_with("</") {
            let end = tail.find('>').ok_or(XmlError::Malformed)?;
            close_element(&mut stack, &tail[2..end])?;
            i = lt + end + 1;
        } else {
            let tag = scan_start_tag(tail)?;
            nodes += 1;
            if nodes > limits.max_nodes {
                return Err(XmlError::TooManyElements);
            }
            if tag.self_closing {
                current.children.push(tag.node);
            } else {
                stack.push(tag.node);
                if stack.len() > limits.max_depth {
                    return Err(XmlError::TooDeep);
                }
            }
            i = lt + tag.len;
        }
    }
    match (stack.pop(), stack.is_empty()) {
        (Some(root), true) => Ok(root),
        _ => Err(XmlError::Malformed),
    }
}

/// Offset in `tail` just past the first `terminator` found at or after `from`.
fn end_of(tail: &str, from: usize, terminator: &str) -> Result<usize, XmlError> {
    let found = tail[from..].find(terminator).ok_or(XmlError::Malformed)?;
    Ok(from + found + terminator.len())
}

/// Length of the `<!DOCTYPE ...>` at the start of `tail`, so the caller can step
/// over it. The declaration is skipped, never interpreted: no entity, element or
/// attribute-list declaration inside its bracketed internal subset is defined, and
/// no external identifier is followed, so `&name;` for a declared entity stays
/// text. Quoted strings (where a `>` or `]` is data) and comments or processing
/// instructions inside the subset are stepped over as units.
fn skip_doctype(tail: &str) -> Result<usize, XmlError> {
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
    Err(XmlError::Malformed)
}

/// Pops the open element when `name` (the text of an end tag) closes it.
fn close_element(stack: &mut Vec<Node>, name: &str) -> Result<(), XmlError> {
    let closes_current = stack.last().is_some_and(|open| open.name == name.trim());
    if stack.len() < 2 || !closes_current {
        return Err(XmlError::Malformed);
    }
    let closed = stack.pop().ok_or(XmlError::Malformed)?;
    let parent = stack.last_mut().ok_or(XmlError::Malformed)?;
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
fn scan_start_tag(tail: &str) -> Result<StartTag, XmlError> {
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
        return Err(XmlError::Malformed);
    }
    let self_closing = bytes[end - 1] == b'/';
    let inner = &tail[1..if self_closing { end - 1 } else { end }];
    let name_len = inner
        .find(|c: char| c.is_whitespace() || matches!(c, '/' | '>'))
        .unwrap_or(inner.len());
    if name_len == 0 {
        return Err(XmlError::Malformed);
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
pub(crate) fn local(name: &str) -> &str {
    name.split_once(':').map_or(name, |(_, rest)| rest)
}

/// An attribute by its local name, so `opf:file-as` and `file-as` both match.
pub(crate) fn attr<'a>(node: &'a Node, name: &str) -> Option<&'a str> {
    node.attrs
        .iter()
        .find(|(key, _)| local(key) == name)
        .map(|(_, value)| value.as_str())
}

/// Descendants with the given local name, in document order.
pub(crate) fn all<'a>(node: &'a Node, name: &str) -> Vec<&'a Node> {
    let mut found = Vec::new();
    for child in &node.children {
        if local(&child.name) == name {
            found.push(child);
        }
        found.extend(all(child, name));
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: XmlLimits = XmlLimits {
        max_depth: 8,
        max_nodes: 64,
    };

    fn names(node: &Node) -> Vec<&str> {
        node.children
            .iter()
            .map(|child| child.name.as_str())
            .collect()
    }

    #[test]
    fn a_doctype_is_stepped_over_and_its_entities_stay_text() {
        let xml = r#"<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "boom">]><a>&x;</a>"#;
        let root = parse_xml(xml, LIMITS).unwrap();
        assert_eq!(root.children[0].text, "&x;");
    }

    #[test]
    fn other_declarations_and_a_late_doctype_are_refused() {
        assert_eq!(
            parse_xml("<a><!ENTITY x 'y'></a>", LIMITS).err(),
            Some(XmlError::DeclarationNotAllowed)
        );
        assert_eq!(
            parse_xml("<a/><!DOCTYPE a>", LIMITS).err(),
            Some(XmlError::DeclarationNotAllowed)
        );
    }

    #[test]
    fn the_caller_bounds_depth_and_element_count() {
        let deep = "<a>".repeat(9) + &"</a>".repeat(9);
        assert_eq!(parse_xml(&deep, LIMITS).err(), Some(XmlError::TooDeep));
        let wide = format!("<r>{}</r>", "<a/>".repeat(64));
        assert_eq!(
            parse_xml(&wide, LIMITS).err(),
            Some(XmlError::TooManyElements)
        );
        let roomy = XmlLimits {
            max_nodes: 100,
            ..LIMITS
        };
        assert!(parse_xml(&wide, roomy).is_ok());
    }

    #[test]
    fn prefixes_are_kept_and_matched_by_local_name() {
        let xml = r#"<D:multistatus xmlns:D="DAV:"><D:response a:b="1"><d:href>x</d:href></D:response><response/></D:multistatus>"#;
        let root = parse_xml(xml, LIMITS).unwrap();
        assert_eq!(names(&root), ["D:multistatus"]);
        assert_eq!(all(&root, "response").len(), 2);
        let response = all(&root, "response")[0];
        assert_eq!(attr(response, "b"), Some("1"));
        assert_eq!(all(&root, "href")[0].text, "x");
    }

    #[test]
    fn malformed_documents_are_refused() {
        for xml in [
            "<a>",
            "<a></b>",
            "</a>",
            "<a",
            "<>",
            "<a><![CDATA[x</a>",
            "<!-- x",
        ] {
            assert_eq!(
                parse_xml(xml, LIMITS).err(),
                Some(XmlError::Malformed),
                "{xml}"
            );
        }
    }
}
