-- SPDX-License-Identifier: MPL-2.0
-- Catalog schema version 7: remote reads.
--
-- `remote_thumbnails` holds the cover thumbnail that this device made for a
-- discovered, not yet downloaded file (LIB-009 step 5). It is keyed like the
-- `remote_files` row it describes (provider, path, revision), so a changed
-- revision is a different file with its own thumbnail. It is a device-local cache:
-- nothing here is journalled, staged to the outbox or synchronized, and losing it
-- only means a typographic cover until the file is read again.
--
-- A thumbnail belongs to a listed file: the triggers below delete it when its row
-- is deleted (a superseded or removed revision that was never linked) and when its
-- row is kept as `no-remote-copy` (a linked revision the provider dropped), so no
-- code path that retires a row has to remember its thumbnail.
--
-- `discovery_state.range_supported` is added by the migration code when absent.
CREATE TABLE IF NOT EXISTS remote_thumbnails (
    provider TEXT NOT NULL,
    path TEXT NOT NULL CHECK(length(path) > 0 AND length(CAST(path AS BLOB)) <= 1024),
    revision TEXT NOT NULL CHECK(revision <> ''),
    mime TEXT NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp')),
    bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 262144),
    PRIMARY KEY (provider, path, revision)
);

CREATE TRIGGER IF NOT EXISTS remote_thumbnails_row_deleted
AFTER DELETE ON remote_files
BEGIN
    DELETE FROM remote_thumbnails
    WHERE provider = OLD.provider AND path = OLD.path AND revision = OLD.revision;
END;

CREATE TRIGGER IF NOT EXISTS remote_thumbnails_row_retired
AFTER UPDATE OF status ON remote_files
WHEN NEW.status = 'no-remote-copy'
BEGIN
    DELETE FROM remote_thumbnails
    WHERE provider = NEW.provider AND path = NEW.path AND revision = NEW.revision;
END;
