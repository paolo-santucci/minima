-- SPDX-License-Identifier: MPL-2.0
-- Catalog schema version 8: the attested download hash.
--
-- `remote_files.downloaded_sha256` is the SHA-256 that native computed over the
-- bytes it downloaded for exactly this (provider, path, revision) row. It is the only
-- hash `link_remote_file` accepts, so the WebView cannot name a hash native never
-- saw. A new revision is a new row and starts with NULL. Device-local: nothing here
-- is journalled, staged to the outbox or synchronized.
ALTER TABLE remote_files ADD COLUMN downloaded_sha256 TEXT NULL
    CHECK(downloaded_sha256 IS NULL OR length(downloaded_sha256) = 64);
