-- SPDX-License-Identifier: MPL-2.0
-- Catalog schema version 9: remote object confirmations.
--
-- A row says that, under one discovery scope (provider kind, destination and
-- grant), the content-addressed object of a book is known to exist at the
-- provider. Device-local: no outbox trigger watches it, and binding the listing
-- to another scope deletes the rows of the old one.
--
-- `discovery_state.listing_complete` is added by the migration code when absent.
CREATE TABLE IF NOT EXISTS remote_object_confirmations (
    provider TEXT NOT NULL,
    scope TEXT NOT NULL CHECK(length(scope) = 64),
    book_id TEXT NOT NULL CHECK(length(book_id) = 64),
    confirmed_at TEXT NOT NULL,
    PRIMARY KEY (provider, scope, book_id)
);
