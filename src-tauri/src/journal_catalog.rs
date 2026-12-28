// SPDX-License-Identifier: MPL-2.0
//! The catalog facts a journal book value carries, written to the book's row.
//!
//! The materialization contract moves only title, author and file name between the
//! WebView and the store. The rest of a journal v2 value (sort names, date, series and
//! so on) is written here, by the transaction that applies the version, so an edit
//! made on another device (LIB-021) replaces what this device read from the EPUB.

use rusqlite::{params, Connection};
use serde_json::{json, Value};

/// Make the row of `book_id` say what `value` says, a book value the caller validated.
///
/// A value that says nothing beyond title, author and file name comes from a device
/// that never read the EPUB: the row is then marked unread, and the backfill fills it
/// from this device's own copy. The caller writes title, author and file name.
pub(crate) fn project(
    connection: &Connection,
    book_id: &str,
    value: &Value,
) -> rusqlite::Result<()> {
    if !is_described(value) {
        connection.execute(
            "UPDATE books SET metadata_checked = NULL WHERE id = ?1",
            [book_id],
        )?;
        return Ok(());
    }
    let text = |key: &str| value[key].as_str();
    let list = |key: &str| {
        value[key]
            .as_array()
            .filter(|items| !items.is_empty())
            .map(|_| value[key].to_string())
    };
    connection.execute(
        "UPDATE books SET
             subtitle = ?2, title_sort = ?3, authors_json = ?4, published = ?5,
             series = ?6, series_index = ?7, publisher = ?8, language = ?9,
             isbn10 = ?10, isbn13 = ?11, subjects_json = ?12, pages = ?13,
             metadata_checked = 'parsed'
         WHERE id = ?1",
        params![
            book_id,
            text("subtitle"),
            text("titleSort"),
            list("authors"),
            text("published"),
            text("series"),
            value["seriesIndex"].as_f64(),
            text("publisher"),
            text("language"),
            text("isbn10"),
            text("isbn13"),
            list("subjects"),
            value["pages"].as_i64(),
        ],
    )?;
    Ok(())
}

/// Mirrors `isDescribed` in `src/lib/sync/journal.ts`: whether a v2 value differs from
/// the neutral defaults of its own title and author. A v1 value never does.
fn is_described(value: &Value) -> bool {
    let author = &value["author"];
    let plain_authors = if author == "" {
        json!([])
    } else {
        json!([{ "name": author, "sort": author }])
    };
    let is_v2 = value.get("titleSort").is_some();
    let empty = [
        "subtitle",
        "published",
        "series",
        "seriesIndex",
        "publisher",
        "language",
        "isbn10",
        "isbn13",
        "pages",
    ]
    .iter()
    .all(|key| value[key].is_null());
    is_v2
        && !(empty
            && value["titleSort"] == value["title"]
            && value["authors"] == plain_authors
            && value["subjects"] == json!([]))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    /// One book whose columns were read from its EPUB.
    fn open() -> Connection {
        let mut connection = Connection::open_in_memory().unwrap();
        crate::content_store::migrate(&mut connection).unwrap();
        crate::catalog_schema::migrate(&mut connection).unwrap();
        connection
            .execute(
                "INSERT INTO books (id,title,author,filename,title_sort,published,series,series_index,pages,metadata_checked)
                 VALUES (?1,'T','A B','t.epub','T','1980-05-01','Epub',1.0,9,'parsed')",
                [ID],
            )
            .unwrap();
        connection
    }

    fn plain() -> Value {
        json!({
            "title": "T", "author": "A B", "filename": "t.epub", "subtitle": null, "titleSort": "T",
            "authors": [{ "name": "A B", "sort": "A B" }], "published": null, "series": null,
            "seriesIndex": null, "publisher": null, "language": null, "isbn10": null, "isbn13": null,
            "subjects": [], "pages": null
        })
    }

    type Row = (
        Option<String>,
        Option<String>,
        Option<f64>,
        Option<String>,
        Option<i64>,
        Option<String>,
    );
    fn row(connection: &Connection) -> Row {
        connection
            .query_row(
                "SELECT published, series, series_index, authors_json, pages, metadata_checked FROM books",
                [],
                |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?))
                },
            )
            .unwrap()
    }

    #[test]
    fn a_described_value_replaces_every_fact_and_is_not_read_again() {
        let connection = open();
        let mut value = plain();
        value["published"] = json!("2001");
        value["series"] = json!("Saga");
        value["seriesIndex"] = json!(2.5);
        value["authors"] = json!([{ "name": "A B", "sort": "B, A" }]);
        project(&connection, ID, &value).unwrap();
        assert_eq!(
            row(&connection),
            (
                Some("2001".into()),
                Some("Saga".into()),
                Some(2.5),
                Some(r#"[{"name":"A B","sort":"B, A"}]"#.into()),
                None,
                Some("parsed".into())
            )
        );
    }

    #[test]
    fn a_fact_removed_elsewhere_is_removed_here() {
        let connection = open();
        let mut value = plain();
        value["language"] = json!("it");
        value["authors"] = json!([]);
        project(&connection, ID, &value).unwrap();
        assert_eq!(
            row(&connection),
            (None, None, None, None, None, Some("parsed".into()))
        );
    }

    #[test]
    fn a_plain_value_leaves_the_facts_to_this_devices_own_epub() {
        for value in [
            plain(),
            json!({ "title": "T", "author": "A B", "filename": "t.epub" }),
        ] {
            let connection = open();
            project(&connection, ID, &value).unwrap();
            let after = row(&connection);
            assert_eq!(after.1.as_deref(), Some("Epub"));
            assert_eq!(after.5, None);
        }
    }

    #[test]
    fn projecting_stages_nothing_for_sync() {
        let connection = open();
        connection.execute("DELETE FROM sync_outbox", []).unwrap();
        let mut value = plain();
        value["series"] = json!("Saga");
        project(&connection, ID, &value).unwrap();
        let staged: i64 = connection
            .query_row("SELECT COUNT(*) FROM sync_outbox", [], |row| row.get(0))
            .unwrap();
        assert_eq!(staged, 0);
    }
}
