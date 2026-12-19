-- SPDX-License-Identifier: MPL-2.0
-- Catalog schema version 3 (library, export and settings delta).
--
-- Every table below is a device-local cache or preference: none has an outbox
-- trigger, none is journalled and none is synchronized (spec section 7). The
-- nullable catalog columns on `books` are appended by the migration code
-- (SQLite cannot ADD COLUMN IF NOT EXISTS), not by this file.

-- Files discovered in the remote folder that are not yet linked to a SHA-256
-- identity. The path is an address inside the authorized folder, never a local
-- path. `fingerprint` is set when the first download links the file.
CREATE TABLE IF NOT EXISTS remote_files (
    provider TEXT NOT NULL,
    path TEXT NOT NULL CHECK(length(path) > 0 AND length(CAST(path AS BLOB)) <= 1024),
    revision TEXT NOT NULL,
    size INTEGER NOT NULL CHECK(size >= 0),
    provider_file_id TEXT NULL,
    metadata_json TEXT NULL CHECK(metadata_json IS NULL OR json_valid(metadata_json)),
    status TEXT NOT NULL CHECK(status IN ('pending','ready','unsupported','failed')),
    fingerprint TEXT NULL CHECK(fingerprint IS NULL OR length(fingerprint) = 64),
    seen_at TEXT NOT NULL,
    PRIMARY KEY (provider, path)
);

-- Listing progress per provider: the Dropbox cursor, the WebDAV collection
-- ETags and the time of the last complete listing.
CREATE TABLE IF NOT EXISTS discovery_state (
    provider TEXT PRIMARY KEY NOT NULL,
    dropbox_cursor TEXT NULL,
    collection_etags_json TEXT NULL CHECK(collection_etags_json IS NULL OR json_valid(collection_etags_json)),
    last_listing_at TEXT NULL
);

-- Device-local preferences: JSON values by key, never synchronized.
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL CHECK(length(key) > 0),
    value TEXT NOT NULL CHECK(json_valid(value))
);

-- Where this device last wrote a book's note or canvas, so the next export
-- can find it without scanning (OBS-015, step 1). A relative vault path.
CREATE TABLE IF NOT EXISTS note_destinations (
    book_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('note','canvas')),
    path TEXT NOT NULL CHECK(length(path) > 0),
    PRIMARY KEY (book_id, kind)
);
