-- SPDX-License-Identifier: MPL-2.0
-- Additive provider configuration and consent record. Credentials never live
-- here; the Dropbox app key is a public client identifier only.
CREATE TABLE IF NOT EXISTS sync_provider (
    kind TEXT PRIMARY KEY CHECK (kind IN ('dropbox','webdav')),
    destination TEXT NOT NULL CHECK (length(destination) BETWEEN 1 AND 4096),
    approved_at TEXT NOT NULL,
    verification TEXT NOT NULL CHECK (verification IN ('unverified','verified','failed')),
    active INTEGER NOT NULL CHECK (active IN (0,1)),
    app_key TEXT CHECK (kind <> 'dropbox' OR (app_key IS NOT NULL AND length(app_key) BETWEEN 1 AND 256)),
    CHECK (active = 0 OR verification = 'verified')
);

-- Atomic activation guard: at most one provider row may be active.
CREATE UNIQUE INDEX IF NOT EXISTS sync_provider_one_active ON sync_provider(active) WHERE active = 1;
