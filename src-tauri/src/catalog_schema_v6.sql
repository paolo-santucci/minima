-- SPDX-License-Identifier: MPL-2.0
-- Catalog schema version 6: remote discovery listing.
--
-- `remote_files` is rebuilt (SQLite cannot change a primary key or a CHECK in
-- place) for two reasons. A changed revision at the same path is a different
-- file (LIB-002), so the revision joins the primary key and the old row can stay
-- while the new one is added. And a file that was downloaded (fingerprint set)
-- but is no longer listed keeps its row with the status 'no-remote-copy': the
-- link to its SHA-256 and its annotations must not be lost because the provider
-- stopped listing the path. Rows are copied unchanged.
--
-- discovery_state gains four nullable columns, added by the migration code when
-- absent (SQLite has no ADD COLUMN IF NOT EXISTS):
--   relist_marker  the sweep marker of a full listing in progress (a Dropbox full
--                  listing, or a WebDAV walk). An interrupted listing resumes from
--                  the persisted cursor or walk; the marker says that the listing
--                  is still a full one, at whose end rows not seen may be treated
--                  as gone.
--   walk_json      the WebDAV walk in progress: the queue of collections still to
--                  list, the collection ETags found so far and the flags raised.
--   last_full_verification_at
--                  the time of the last WebDAV walk that listed every collection
--                  itself (skipped none as unchanged). Saved collection ETags are
--                  trusted for a bounded time after it, not after the last walk,
--                  because a walk that only skips would otherwise keep renewing them.
--   scope          a hash of the destination and the approved grant the saved
--                  progress (cursor, ETags, walk) belongs to. Progress saved for
--                  another scope is discarded, so a changed folder or account
--                  starts a full listing that sweeps.
--
-- Neither table is journalled or staged to the outbox.
DROP TABLE IF EXISTS remote_files_v6;
CREATE TABLE remote_files_v6 (
    provider TEXT NOT NULL,
    path TEXT NOT NULL CHECK(length(path) > 0 AND length(CAST(path AS BLOB)) <= 1024),
    revision TEXT NOT NULL,
    size INTEGER NOT NULL CHECK(size >= 0),
    provider_file_id TEXT NULL,
    metadata_json TEXT NULL CHECK(metadata_json IS NULL OR json_valid(metadata_json)),
    status TEXT NOT NULL CHECK(status IN ('pending','ready','unsupported','failed','no-remote-copy')),
    fingerprint TEXT NULL CHECK(fingerprint IS NULL OR length(fingerprint) = 64),
    seen_at TEXT NOT NULL,
    PRIMARY KEY (provider, path, revision)
);
INSERT INTO remote_files_v6
    (provider, path, revision, size, provider_file_id, metadata_json, status, fingerprint, seen_at)
SELECT provider, path, revision, size, provider_file_id, metadata_json, status, fingerprint, seen_at
FROM remote_files;
DROP TABLE remote_files;
ALTER TABLE remote_files_v6 RENAME TO remote_files;
