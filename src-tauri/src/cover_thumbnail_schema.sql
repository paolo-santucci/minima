-- SPDX-License-Identifier: MPL-2.0
-- Device-local cover thumbnails (LIB-003). A thumbnail is a cache: each device
-- makes its own from the EPUB it holds, so this table is never synced, never
-- exported and never read by the catalog list (LIB-004). Losing it only means
-- the library shows typographic covers until the books are opened again.
CREATE TABLE IF NOT EXISTS cover_thumbnails (
    book_id TEXT PRIMARY KEY NOT NULL CHECK (length(book_id) = 64),
    mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
    bytes BLOB NOT NULL CHECK (length(bytes) BETWEEN 1 AND 262144)
);
