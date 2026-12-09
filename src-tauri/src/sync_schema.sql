-- SPDX-License-Identifier: MPL-2.0
CREATE TABLE IF NOT EXISTS sync_document (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    revision INTEGER NOT NULL,
    document TEXT
);
INSERT OR IGNORE INTO sync_document VALUES (1, 0, NULL);

CREATE TABLE IF NOT EXISTS sync_outbox (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('book','state')),
    book_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    UNIQUE(kind, book_id)
);
CREATE TABLE IF NOT EXISTS sync_migrations (version INTEGER PRIMARY KEY);

-- Seed the existing library once, without reintroducing acknowledged records on restart.
INSERT INTO sync_outbox(kind, book_id, payload, captured_at)
SELECT 'book', id, json_object('id',id,'title',title,'author',author,'filename',filename),
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM books WHERE NOT EXISTS (SELECT 1 FROM sync_migrations WHERE version=1);
INSERT INTO sync_outbox(kind, book_id, payload, captured_at)
SELECT 'state', book_id, payload, strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM reading_states WHERE NOT EXISTS (SELECT 1 FROM sync_migrations WHERE version=1);
INSERT OR IGNORE INTO sync_migrations VALUES(1);

CREATE TRIGGER IF NOT EXISTS sync_book_insert AFTER INSERT ON books
BEGIN
    DELETE FROM sync_outbox WHERE kind='book' AND book_id=NEW.id;
    INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
    VALUES('book',NEW.id,json_object('id',NEW.id,'title',NEW.title,'author',NEW.author,'filename',NEW.filename),
        strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS sync_state_insert AFTER INSERT ON reading_states
BEGIN
    DELETE FROM sync_outbox WHERE kind='state' AND book_id=NEW.book_id;
    INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
    VALUES('state',NEW.book_id,NEW.payload,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS sync_state_update AFTER UPDATE OF payload ON reading_states
WHEN OLD.payload <> NEW.payload
BEGIN
    DELETE FROM sync_outbox WHERE kind='state' AND book_id=NEW.book_id;
    INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
    VALUES('state',NEW.book_id,NEW.payload,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

-- Metadata changes must stage local edits; remote application removes its own
-- echo inside the same guarded transaction.
CREATE TRIGGER IF NOT EXISTS sync_book_update AFTER UPDATE OF title,author,filename ON books
WHEN OLD.title <> NEW.title OR OLD.author <> NEW.author OR OLD.filename <> NEW.filename
BEGIN
    DELETE FROM sync_outbox WHERE kind='book' AND book_id=NEW.id;
    INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
    VALUES('book',NEW.id,json_object('id',NEW.id,'title',NEW.title,'author',NEW.author,'filename',NEW.filename),
        strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
