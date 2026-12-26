#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""seed.py <locale> <database>: the sample library as a first-version database.

The application migrates it on its first start, with the same code that upgrades
a reader's own library, so the schema here never has to follow the current one.
"""
import base64
import json
import pathlib
import sqlite3
import sys

locale, target = sys.argv[1], pathlib.Path(sys.argv[2])
books = json.loads((pathlib.Path(__file__).parent / "seed" / f"{locale}.json").read_text("utf-8"))
target.unlink(missing_ok=True)
with sqlite3.connect(target) as db:
    db.executescript("""
        CREATE TABLE books (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL,
            filename TEXT NOT NULL, data BLOB NOT NULL);
        CREATE TABLE reading_states (book_id TEXT NOT NULL PRIMARY KEY, payload TEXT NOT NULL);
        CREATE TABLE cover_thumbnails (book_id TEXT PRIMARY KEY NOT NULL CHECK (length(book_id) = 64),
            mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
            bytes BLOB NOT NULL CHECK (length(bytes) BETWEEN 1 AND 262144));
    """)
    for book in books:
        db.execute("INSERT INTO books VALUES (?,?,?,?,?)",
                   (book["id"], book["title"], book["author"], book["filename"], base64.b64decode(book["data"])))
        db.execute("INSERT INTO cover_thumbnails VALUES (?,'image/jpeg',?)", (book["id"], base64.b64decode(book["cover"])))
        if book["state"]:
            db.execute("INSERT INTO reading_states VALUES (?,?)",
                       (book["id"], json.dumps(book["state"], ensure_ascii=False, separators=(",", ":"))))
db.close()
