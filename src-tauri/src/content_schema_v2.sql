-- SPDX-License-Identifier: MPL-2.0
-- Content storage schema version 2 (M4 materialization).
--
-- `books` retains catalog metadata and global visibility only. Publication bytes
-- live in `publication_content` keyed by the same SHA-256 fingerprint, so a
-- catalog row can exist without loading or retaining bytes. `content_recoverability`
-- records last-verified remote-copy evidence scoped to a provider configuration
-- and verification epoch.

CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    filename TEXT NOT NULL,
    removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1))
);

CREATE TABLE IF NOT EXISTS reading_states (
    book_id TEXT NOT NULL PRIMARY KEY,
    payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS publication_content (
    book_id TEXT PRIMARY KEY NOT NULL,
    generation INTEGER NOT NULL CHECK(generation >= 0),
    status TEXT NOT NULL CHECK(status IN ('present','absent')),
    origin TEXT NOT NULL CHECK(origin IN ('import','download')),
    byte_length INTEGER NULL,
    data BLOB NULL,
    CHECK (
        (status = 'present'
            AND data IS NOT NULL
            AND byte_length IS NOT NULL
            AND byte_length = length(data)
            AND byte_length > 0
            AND byte_length <= 52428800)
        OR
        (status = 'absent' AND data IS NULL AND byte_length IS NULL)
    )
);

CREATE TABLE IF NOT EXISTS content_recoverability (
    evidence_id TEXT PRIMARY KEY NOT NULL,
    book_id TEXT NOT NULL UNIQUE,
    configuration_id TEXT NOT NULL,
    verification_epoch INTEGER NOT NULL,
    fingerprint TEXT NOT NULL CHECK(fingerprint = book_id),
    byte_length INTEGER NOT NULL,
    verified_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_document (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    revision INTEGER NOT NULL,
    document TEXT
);
INSERT OR IGNORE INTO sync_document(singleton, revision, document) VALUES (1, 0, NULL);

CREATE TABLE IF NOT EXISTS sync_outbox (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('book','state')),
    book_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    UNIQUE(kind, book_id)
);

CREATE TABLE IF NOT EXISTS sync_migrations (version INTEGER PRIMARY KEY);

-- LATEST_TRIGGERS_MARKER
-- Latest outbox triggers. Metadata triggers stage metadata only (never
-- visibility or content changes); state triggers retain their existing
-- snapshot semantics. Content and evidence changes have no outbox triggers.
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
CREATE TRIGGER IF NOT EXISTS sync_book_update AFTER UPDATE OF title,author,filename ON books
WHEN OLD.title <> NEW.title OR OLD.author <> NEW.author OR OLD.filename <> NEW.filename
BEGIN
    DELETE FROM sync_outbox WHERE kind='book' AND book_id=NEW.id;
    INSERT INTO sync_outbox(kind,book_id,payload,captured_at)
    VALUES('book',NEW.id,json_object('id',NEW.id,'title',NEW.title,'author',NEW.author,'filename',NEW.filename),
        strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
