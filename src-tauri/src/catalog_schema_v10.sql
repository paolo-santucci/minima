-- SPDX-License-Identifier: MPL-2.0
-- Catalog schema version 10: remote discovery withdrawn, cover objects added.
--
-- The sync folder is minima's own storage (D18): minima never lists it and never
-- reads a file it did not write, so what discovery kept per listed file goes. The
-- two triggers are dropped before the tables they watch. Versions 3 to 9 are
-- applied migrations and stay as they are; a database created at any of them
-- reaches this one.
--
-- `cover_objects` records, per destination scope, whether the cover object of a
-- book is known to be at the provider (`present`) or was asked for and found
-- missing (`missing`, with the time, so it is asked again at most once a week).
-- Device-local: no outbox trigger watches it, and disconnecting or switching the
-- destination clears the rows of the old scope.
DROP TRIGGER IF EXISTS remote_thumbnails_row_deleted;
DROP TRIGGER IF EXISTS remote_thumbnails_row_retired;
DROP TABLE IF EXISTS remote_thumbnails;
DROP TABLE IF EXISTS remote_object_confirmations;
DROP TABLE IF EXISTS discovery_state;
DROP TABLE IF EXISTS remote_files;
CREATE TABLE IF NOT EXISTS cover_objects (
    provider TEXT NOT NULL,
    scope TEXT NOT NULL CHECK(length(scope) > 0),
    book_id TEXT NOT NULL CHECK(length(book_id) = 64),
    state TEXT NOT NULL CHECK(state IN ('present','missing')),
    checked_at TEXT NOT NULL,
    PRIMARY KEY (provider, scope, book_id)
);
