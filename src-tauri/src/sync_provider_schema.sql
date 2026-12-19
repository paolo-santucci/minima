-- SPDX-License-Identifier: MPL-2.0
-- Additive provider configuration and consent record. Credentials never live
-- here; the Dropbox app key is a public client identifier only.
--
-- `attempt_revision` is the durable attempt-ownership token: every lifecycle
-- transition compare-and-swaps on it and reserves the next value, so a stale
-- setup, compensation or disconnect can never write a row it no longer owns.
-- `grant_id` names the native credential owner, `configuration_id` a separate
-- public scope, and the consent/completion columns stay NULL until their
-- owning lifecycle records them. `content_verification_epoch` is the monotonic
-- content-recoverability scope epoch: every configuration or verification
-- transition advances it atomically, and pre-epoch rows migrate at 0.
CREATE TABLE IF NOT EXISTS sync_provider (
    kind TEXT PRIMARY KEY CHECK (kind IN ('dropbox','webdav')),
    destination TEXT NOT NULL CHECK (length(destination) BETWEEN 1 AND 4096),
    approved_at TEXT NOT NULL,
    verification TEXT NOT NULL CHECK (verification IN ('unverified','verified','failed')),
    active INTEGER NOT NULL CHECK (active IN (0,1)),
    app_key TEXT CHECK (kind <> 'dropbox' OR (app_key IS NOT NULL AND length(app_key) BETWEEN 1 AND 256)),
    attempt_revision INTEGER NOT NULL DEFAULT 0 CHECK (attempt_revision >= 0),
    grant_id TEXT CHECK (grant_id IS NULL OR length(grant_id) = 32),
    configuration_id TEXT CHECK (configuration_id IS NULL OR length(configuration_id) = 32),
    consent_version INTEGER CHECK (consent_version IS NULL OR consent_version >= 1),
    consent_destination TEXT CHECK (consent_destination IS NULL OR length(consent_destination) BETWEEN 1 AND 4096),
    consent_categories TEXT,
    journal_completed_at TEXT CHECK (journal_completed_at IS NULL OR length(journal_completed_at) BETWEEN 1 AND 64),
    content_verification_epoch INTEGER NOT NULL DEFAULT 0 CHECK (content_verification_epoch >= 0),
    CHECK (active = 0 OR verification = 'verified')
);

-- Atomic activation guard: at most one provider row may be active.
CREATE UNIQUE INDEX IF NOT EXISTS sync_provider_one_active ON sync_provider(active) WHERE active = 1;

-- Native-only cleanup bookkeeping for retired credential addresses. No
-- credential value or address ever crosses IPC; cleanup retries touch only
-- these rows and never reactivate a provider.
--
-- `cleanup_eligible` distinguishes a reservation owned by an attempt that may
-- still mutate the backend (0) from an address whose ownership is gone and
-- whose cleanup may be retried (1). Cleanup selects only eligible rows, so an
-- unrelated connection can never delete another attempt's reservation.
CREATE TABLE IF NOT EXISTS sync_retired_credential (
    credential_id TEXT PRIMARY KEY CHECK (length(credential_id) BETWEEN 1 AND 256),
    kind TEXT NOT NULL CHECK (kind IN ('dropbox','webdav')),
    cleanup_eligible INTEGER NOT NULL DEFAULT 0 CHECK (cleanup_eligible IN (0,1)),
    owner_id TEXT CHECK (owner_id IS NULL OR length(owner_id) BETWEEN 1 AND 128)
);
