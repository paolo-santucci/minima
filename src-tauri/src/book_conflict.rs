/* SPDX-License-Identifier: MPL-2.0 */
use serde_json::Value;
use std::collections::HashSet;

/// Explicit payload intent at the native transaction boundary.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResolutionChoice {
    Live,
    Deletion,
}

/// Validate a single explicit resolution without permitting any other
/// journal mutation. The caller separately guards revision, outbox, catalog
/// row and observed mapping in the same SQLite transaction.
pub(super) fn valid_resolution(
    original: &Value,
    proposed: &Value,
    book_id: &str,
    candidate: &Value,
    selected_id: &str,
    choice: ResolutionChoice,
) -> bool {
    let Some(candidate_id) = candidate.as_str() else {
        return false;
    };
    if candidate_id.len() != 36
        || !candidate_id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
            }
        })
    {
        return false;
    }
    let Some(operations) = original["journal"]["operations"].as_array() else {
        return false;
    };
    if operations
        .iter()
        .any(|op| op["id"].as_str() == Some(candidate_id))
    {
        return false;
    }
    let mut stripped = proposed.clone();
    let Some(next_ops) = stripped["journal"]["operations"].as_array_mut() else {
        return false;
    };
    let Some(index) = next_ops
        .iter()
        .position(|op| op["id"].as_str() == Some(candidate_id))
    else {
        return false;
    };
    let added = next_ops.remove(index);
    if &stripped != original
        || added["kind"] != "book"
        || added["bookId"].as_str() != Some(book_id)
        || added.as_object().map(|o| o.len()) != Some(5)
    {
        return false;
    }
    let Some(value) = added.get("value") else {
        return false;
    };
    if !match choice {
        ResolutionChoice::Live => value.is_object(),
        ResolutionChoice::Deletion => value.is_null(),
    } {
        return false;
    }
    let Some(parents) = added["parents"].as_array() else {
        return false;
    };
    let book_ops: Vec<_> = operations
        .iter()
        .filter(|op| op["kind"] == "book" && op["bookId"].as_str() == Some(book_id))
        .collect();
    let superseded: HashSet<_> = book_ops
        .iter()
        .filter_map(|op| op["parents"].as_array())
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let heads: HashSet<_> = book_ops
        .iter()
        .filter_map(|op| op["id"].as_str())
        .filter(|id| !superseded.contains(id))
        .collect();
    if !(2..=128).contains(&heads.len()) || parents.len() != heads.len() {
        return false;
    }
    let reviewed: HashSet<_> = parents.iter().filter_map(Value::as_str).collect();
    if reviewed != heads || !heads.contains(selected_id) {
        return false;
    }
    book_ops
        .iter()
        .any(|op| op["id"].as_str() == Some(selected_id) && op.get("value") == Some(value))
}
