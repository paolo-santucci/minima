-- SPDX-License-Identifier: MPL-2.0
-- The Obsidian vault folder granted on this device (OBS-009). One row at most.
-- Device-local: no outbox trigger watches it and it is never synchronized.
CREATE TABLE IF NOT EXISTS vault_grant (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    path TEXT NOT NULL CHECK(length(path) > 0)
);
