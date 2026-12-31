/* SPDX-License-Identifier: MPL-2.0 */
use crate::sync_auth::core::TokenResponse;
use crate::sync_auth::{
    exchange, AccessTokenCache, AuthOutcome, BeginError, CallbackChannel, CallbackSource,
    ExchangeError, FlowRegistry, NativeTokenSender, SystemClock, TokenSender,
};
use crate::sync_cancel::{SetupAttempt, SetupAttempts};
use crate::sync_foreground::AdmissionWatermark;
use crate::sync_http::{validate_destination, SyncError, SyncErrorCode, SyncSessionCounter};
use crate::sync_secret::{
    CredentialAddress, ProviderKey, SecretAvailability, SecretCredential, SecretOutcome,
    SecretPresence, SecretShape, SecretStore,
};
use crate::sync_verify::{
    check_folder_with, probe_with, NativeProbeSender, ProbeEntropyError, ProbeSender,
};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// Maximum unresolved/retired credential addresses retained per library.
///
/// At capacity a new setup is refused with the fixed secure-storage error
/// rather than evicting an entry whose backend mutation may still settle.
const MAX_RETIRED_CREDENTIALS: i64 = 32;

/// Sync provider kind; the database stores exactly these two values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProviderKind {
    Dropbox,
    Webdav,
}

impl ProviderKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Dropbox => "dropbox",
            Self::Webdav => "webdav",
        }
    }
}

impl FromSql for ProviderKind {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value.as_str()? {
            "dropbox" => Ok(Self::Dropbox),
            "webdav" => Ok(Self::Webdav),
            // The kind CHECK constraint makes this unreachable for rows written
            // through this store or its schema.
            _ => Err(FromSqlError::InvalidType),
        }
    }
}

/// Persisted verification state. `Verified` and `active` are coupled by the
/// table CHECK: an active provider is always verified.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Verification {
    Unverified,
    Verified,
    Failed,
}

impl Verification {
    fn as_str(self) -> &'static str {
        match self {
            Self::Unverified => "unverified",
            Self::Verified => "verified",
            Self::Failed => "failed",
        }
    }
}

impl FromSql for Verification {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value.as_str()? {
            "unverified" => Ok(Self::Unverified),
            "verified" => Ok(Self::Verified),
            "failed" => Ok(Self::Failed),
            _ => Err(FromSqlError::InvalidType),
        }
    }
}

/// Non-secret provider configuration and consent record. No credential value
/// is represented here; credentials belong to the secret-store port.
///
/// `attempt_revision` is the ownership token every transition compare-and-swaps
/// on. `grant_id` identifies the native credential owner, `configuration_id`
/// the public configuration scope, and the consent/completion columns stay
/// absent until their owning lifecycle records them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SyncProviderRow {
    pub(crate) kind: ProviderKind,
    pub(crate) destination: String,
    pub(crate) approved_at: String,
    pub(crate) verification: Verification,
    pub(crate) active: bool,
    pub(crate) app_key: Option<String>,
    pub(crate) attempt_revision: i64,
    pub(crate) grant_id: Option<String>,
    pub(crate) configuration_id: Option<String>,
    pub(crate) consent_version: Option<i64>,
    pub(crate) consent_destination: Option<String>,
    pub(crate) consent_categories: Option<String>,
    pub(crate) journal_completed_at: Option<String>,
    pub(crate) content_verification_epoch: i64,
}

/// The provider row columns in the order [`provider_row`] maps. The same list
/// feeds `SELECT` and `RETURNING`, so a transition returns exactly the row it
/// wrote instead of observing the table again afterwards.
const PROVIDER_ROW_COLUMNS: &str = "kind, destination, approved_at, verification, active, app_key,
     attempt_revision, grant_id, configuration_id, consent_version,
     consent_destination, consent_categories, journal_completed_at,
     content_verification_epoch";

/// Map one selected/RETURNING provider row.
fn provider_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SyncProviderRow> {
    Ok(SyncProviderRow {
        kind: row.get(0)?,
        destination: row.get(1)?,
        approved_at: row.get(2)?,
        verification: row.get(3)?,
        active: row.get(4)?,
        app_key: row.get(5)?,
        attempt_revision: row.get(6)?,
        grant_id: row.get(7)?,
        configuration_id: row.get(8)?,
        consent_version: row.get(9)?,
        consent_destination: row.get(10)?,
        consent_categories: row.get(11)?,
        journal_completed_at: row.get(12)?,
        content_verification_epoch: row.get(13)?,
    })
}

/// The exact provider scope under which remote-copy recoverability evidence is
/// current.
///
/// Evidence is valid only while both the never-reused `configuration_id` and
/// the monotonic `verification_epoch` match the active, approved and verified
/// provider row. There is no constructor from a caller boolean: the scope is
/// read from native provider state, and any configuration or verification
/// transition advances the epoch or replaces the identity atomically.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ContentVerificationScope {
    pub(crate) kind: ProviderKind,
    pub(crate) configuration_id: String,
    pub(crate) verification_epoch: i64,
    pub(crate) active: bool,
    pub(crate) verification: Verification,
    pub(crate) approved_at: String,
    pub(crate) destination: String,
}

impl ContentVerificationScope {
    /// Whether this snapshot itself carries the active, verified, approved
    /// shape required for evidence.
    fn is_eligible(&self) -> bool {
        self.active
            && self.verification == Verification::Verified
            && !self.approved_at.is_empty()
            && !self.configuration_id.is_empty()
    }
}

/// Read the current approved, verified and active provider scope on
/// `connection`.
///
/// Pass the same connection or transaction that will write evidence so another
/// SQLite connection cannot change provider configuration between the guard
/// and the commit. An absent row, an inactive/unverified row, an M2 row
/// without a configuration identity, or an empty approval yields `None`, so
/// absent provider state can never grant recoverability.
///
/// # Errors
///
/// Returns the underlying SQLite error when the read fails.
pub(crate) fn content_verification_scope(
    connection: &Connection,
) -> rusqlite::Result<Option<ContentVerificationScope>> {
    connection
        .query_row(
            "SELECT kind, configuration_id, content_verification_epoch, active,
                    verification, approved_at, destination
             FROM sync_provider
             WHERE active = 1 AND verification = 'verified'
               AND configuration_id IS NOT NULL AND approved_at <> ''
             ORDER BY kind
             LIMIT 1",
            [],
            |row| {
                Ok(ContentVerificationScope {
                    kind: row.get(0)?,
                    configuration_id: row.get(1)?,
                    verification_epoch: row.get(2)?,
                    active: row.get(3)?,
                    verification: row.get(4)?,
                    approved_at: row.get(5)?,
                    destination: row.get(6)?,
                })
            },
        )
        .optional()
}

/// Whether `observed` is still the exact current active, approved and verified
/// provider scope.
///
/// This is the late-evidence admission guard: a snapshot captured before a
/// configuration or verification transition can never match afterwards, even
/// when the visible provider destination is unchanged. Call it on the same
/// connection or transaction as the evidence write. Journal completion and
/// upload acknowledgements never alter the scope, and a caller boolean cannot
/// mint a matching snapshot.
///
/// # Errors
///
/// Returns the underlying SQLite error when the read fails.
pub(crate) fn content_scope_admits_evidence(
    connection: &Connection,
    observed: &ContentVerificationScope,
) -> rusqlite::Result<bool> {
    if !observed.is_eligible() {
        return Ok(false);
    }
    Ok(content_verification_scope(connection)?.as_ref() == Some(observed))
}

// --- Disclosure consent and scoped journal completion ----------------------

/// The only disclosure version this build can record.
///
/// Version 4 replaces the fifth category of version 3, `remote-library-discovery`,
/// with `book-covers`: the folder is minima's own storage and is no longer
/// listed, but a book's cover thumbnail is now uploaded beside its journal entry.
/// Earlier approval does not carry over. There is no migration: a row recorded
/// under an earlier version reads as no consent, and the next connect records
/// this one. The provider table pins no upper bound, so it accepts this as is.
pub(crate) const DISCLOSURE_VERSION: u8 = 4;

/// The categories a synchronized run may send, in their only accepted order.
///
/// The order is part of the contract: a reordered or resized tuple is a
/// different disclosure, not an acceptable equivalent.
///
/// `book-covers` discloses that minima uploads each book's cover thumbnail to
/// the sync folder so that another device can show it before the book arrives.
pub(crate) const DISCLOSURE_CATEGORIES: [&str; 5] = [
    "library-metadata",
    "highlights-and-notes",
    "per-device-progress",
    "referenced-epub-files",
    "book-covers",
];

/// Canonical serialized form stored in `consent_categories`.
///
/// The column keeps the disclosed tuple verbatim; a value that is not exactly
/// this text is treated as absent, so tampered or truncated state can never
/// enable publication. The `disclosure_categories_json_matches_the_tuple` test
/// proves the literal and [`DISCLOSURE_CATEGORIES`] cannot drift apart.
const DISCLOSURE_CATEGORIES_JSON: &str = r#"["library-metadata","highlights-and-notes","per-device-progress","referenced-epub-files","book-covers"]"#;

/// Recorded destination-bound disclosure consent. No credential is represented.
///
/// The field names and camelCase serialization match the `consent` shape in
/// `src/lib/sync/provider-session.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DisclosureConsent {
    pub(crate) destination: String,
    pub(crate) disclosure_version: u8,
    pub(crate) categories: [&'static str; 5],
}

/// The public configuration identity a completion belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncScope {
    pub(crate) configuration_id: String,
    pub(crate) kind: ProviderKind,
    pub(crate) destination: String,
}

/// Native journal completion scoped to the configuration it converged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JournalSuccess {
    pub(crate) scope: SyncScope,
    pub(crate) completed_at: String,
}

/// The one configuration a foreground run may use.
///
/// It is read from a single snapshot, so the scope, credential address and
/// completion agree with each other; a later lifecycle transition changes the
/// row's attempt revision and makes a stale finalization fail.
pub(crate) struct ForegroundCandidate {
    pub(crate) row: SyncProviderRow,
    pub(crate) address: CredentialAddress,
    pub(crate) scope: SyncScope,
    pub(crate) last_success: Option<JournalSuccess>,
}

impl ForegroundCandidate {
    /// The ownership a foreground ticket carries into finalization.
    pub(crate) fn ownership(&self) -> Option<CompletionOwnership<'_>> {
        Some(CompletionOwnership {
            kind: self.row.kind,
            attempt_revision: self.row.attempt_revision,
            grant_id: self.row.grant_id.as_deref()?,
            configuration_id: self.row.configuration_id.as_deref()?,
            destination: &self.row.destination,
        })
    }
}

/// The linearized ownership that may write a journal completion.
///
/// `attempt_revision` is the durable attempt token, so a disconnect,
/// reauthorization or replacement that intervened after acquisition makes the
/// comparison fail and writes nothing.
#[derive(Debug, Clone, Copy)]
pub(crate) struct CompletionOwnership<'a> {
    pub(crate) kind: ProviderKind,
    pub(crate) attempt_revision: i64,
    pub(crate) grant_id: &'a str,
    pub(crate) configuration_id: &'a str,
    pub(crate) destination: &'a str,
}

/// The consent recorded on a row, or `None` when any part is absent or not the
/// exact accepted disclosure.
///
/// Version, canonical destination equality and the exact category tuple are all
/// re-validated on read: consent is never inferred from `approved_at`, a grant
/// or a merely equal destination string.
pub(crate) fn stored_consent(row: &SyncProviderRow) -> Option<DisclosureConsent> {
    if row.consent_version != Some(i64::from(DISCLOSURE_VERSION)) {
        return None;
    }
    if row.consent_destination.as_deref() != Some(row.destination.as_str()) {
        return None;
    }
    if row.consent_categories.as_deref() != Some(DISCLOSURE_CATEGORIES_JSON) {
        return None;
    }
    Some(DisclosureConsent {
        destination: row.destination.clone(),
        disclosure_version: DISCLOSURE_VERSION,
        categories: DISCLOSURE_CATEGORIES,
    })
}

/// The completion to show for a row, filtered to its current configuration.
///
/// A retained inactive or unverified row, an M2 row without a configuration
/// identity, or a row whose consent is not current has no last success, even if
/// a completion text survived somewhere. A replacement grant never inherits
/// one because activation clears it and rotates the identity.
pub(crate) fn current_journal_success(row: &SyncProviderRow) -> Option<JournalSuccess> {
    if !row.active || row.verification != Verification::Verified {
        return None;
    }
    let configuration_id = row.configuration_id.clone()?;
    let completed_at = row.journal_completed_at.clone()?;
    stored_consent(row)?;
    Some(JournalSuccess {
        scope: SyncScope {
            configuration_id,
            kind: row.kind,
            destination: row.destination.clone(),
        },
        completed_at,
    })
}

/// Owns its own connection to `minima.sqlite3` for provider configuration.
/// Every transition runs in one IMMEDIATE transaction and never spans an
/// `await`, network call or credential access.
pub(crate) struct SyncProviderStore(Connection);

impl SyncProviderStore {
    /// Open the shared database and apply the additive provider DDL.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the database cannot be opened
    /// or the schema transaction fails.
    pub(crate) fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::initialize(Connection::open(path)?)
    }

    /// Apply the additive provider schema inside one IMMEDIATE transaction.
    ///
    /// A fresh database is created with every current column; an M2 database
    /// keeps its table and only gains the missing columns and the retired
    /// credential table. Column-presence detection makes a repeated or
    /// interrupted migration idempotent without version bookkeeping that could
    /// desynchronise from the table itself.
    fn initialize(mut connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(BUSY_TIMEOUT)?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(include_str!("sync_provider_schema.sql"))?;
        add_provider_columns(&tx)?;
        add_retired_columns(&tx)?;
        tx.commit()?;
        Ok(Self(connection))
    }

    /// Read every configured provider row in stable kind order.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the read fails.
    pub(crate) fn snapshot(&self) -> rusqlite::Result<Vec<SyncProviderRow>> {
        let sql = format!("SELECT {PROVIDER_ROW_COLUMNS} FROM sync_provider ORDER BY kind");
        let mut statement = self.0.prepare(&sql)?;
        let rows = statement.query_map([], provider_row)?;
        rows.collect()
    }

    /// Read the current approved, verified and active provider scope.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the read fails.
    pub(crate) fn content_verification_scope(
        &self,
    ) -> rusqlite::Result<Option<ContentVerificationScope>> {
        content_verification_scope(&self.0)
    }

    /// Whether an observed provider scope still admits recoverability evidence.
    ///
    /// For an evidence transaction opened on the caller's own connection, call
    /// [`content_scope_admits_evidence`] with that connection or transaction
    /// instead so the guard and write share one transaction.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the read fails.
    pub(crate) fn content_scope_admits_evidence(
        &self,
        observed: &ContentVerificationScope,
    ) -> rusqlite::Result<bool> {
        content_scope_admits_evidence(&self.0, observed)
    }

    /// The single configuration a foreground run may acquire, if one is
    /// eligible.
    ///
    /// Eligibility is native state only: active, verified, validly disclosed
    /// consent for the stored destination and a published credential address.
    /// The scope, address and completion come from one snapshot, so they agree
    /// with each other. Credential *presence* is asked of the secret-store port
    /// afterwards; this read touches no credential and no provider.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the read fails.
    pub(crate) fn foreground_candidate(&self) -> rusqlite::Result<Option<ForegroundCandidate>> {
        let mut candidate = None;
        for row in self.snapshot()? {
            if !row.active || row.verification != Verification::Verified {
                continue;
            }
            let Some(configuration_id) = row.configuration_id.clone() else {
                continue;
            };
            if stored_consent(&row).is_none() {
                continue;
            }
            let Some(address) = secret_address(&row) else {
                continue;
            };
            candidate = Some(ForegroundCandidate {
                scope: SyncScope {
                    configuration_id,
                    kind: row.kind,
                    destination: row.destination.clone(),
                },
                last_success: current_journal_success(&row),
                address,
                row,
            });
        }
        Ok(candidate)
    }

    /// Record the latest journal completion for the ownership that converged.
    ///
    /// The transition succeeds only for the current attempt of an active,
    /// verified, consented configuration whose grant, destination and public
    /// configuration identity all still match `ownership`. A disconnect,
    /// reauthorization, failed state or stale ticket therefore writes nothing.
    /// A no-upload reconcile is eligible: convergence is a property of the
    /// journal, not of an upload.
    ///
    /// Each accepted completion records a new native UTC time for its
    /// configuration, so `lastSuccess` is the latest successful reconcile
    /// (FR-11), not the first one ever observed. Idempotency of a duplicate
    /// finalization belongs to the foreground ticket, which retains its
    /// original terminal result and does not call this method again; the store
    /// itself never inserts a second row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the statement fails; a single
    /// statement that writes no row rolls back on its own.
    pub(crate) fn complete_journal(
        &mut self,
        ownership: &CompletionOwnership<'_>,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        let sql = format!(
            "UPDATE sync_provider
             SET journal_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE kind = ?1 AND attempt_revision = ?2 AND grant_id = ?3
               AND configuration_id = ?4 AND destination = ?5
               AND active = 1 AND verification = 'verified'
               AND consent_version = ?6 AND consent_destination = ?5
             RETURNING {PROVIDER_ROW_COLUMNS}"
        );
        self.0
            .query_row(
                &sql,
                params![
                    ownership.kind.as_str(),
                    ownership.attempt_revision,
                    ownership.grant_id,
                    ownership.configuration_id,
                    ownership.destination,
                    i64::from(DISCLOSURE_VERSION),
                ],
                provider_row,
            )
            .optional()
    }

    /// Approve a provider destination, resetting verification to unverified
    /// and deactivating the row in the same transaction.
    ///
    /// `expected` is the row the caller observed, or `None` when the kind is
    /// expected to be absent. Ownership is the durable `attempt_revision`, so a
    /// row written by another attempt no longer matches even when the visible
    /// fields are identical. Approval reserves the next revision and allocates
    /// a fresh grant and configuration identity; it never grants consent or a
    /// completion. A mismatch returns `Ok(false)` and writes nothing.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn approve(
        &mut self,
        kind: ProviderKind,
        destination: &str,
        app_key: Option<&str>,
        expected: Option<&SyncProviderRow>,
    ) -> rusqlite::Result<bool> {
        self.approve_owned(kind, destination, app_key, expected)
            .map(|row| row.is_some())
    }

    /// Approve a provider destination and return exactly the row this attempt
    /// wrote, or `Ok(None)` when the compare-and-swap wrote nothing.
    ///
    /// The transition and the returned row are the same statement, so no
    /// separate read can adopt a newer attempt that ran in between. Callers
    /// must retain this row's revision for their later verification,
    /// activation, failure write or compensation.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn approve_owned(
        &mut self,
        kind: ProviderKind,
        destination: &str,
        app_key: Option<&str>,
        expected: Option<&SyncProviderRow>,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        self.approve_inner(kind, destination, app_key, None, None, expected)
    }

    /// Approve a destination with a pre-reserved credential address, returning
    /// exactly the row this attempt wrote.
    ///
    /// The address is allocated and durably reserved by the caller before any
    /// external setup work, so the returned row and the retired-address
    /// bookkeeping commit together. Replacing an owned row retires its previous
    /// grant address in the same transaction as the overwrite, so the old
    /// credential can never become an untracked orphan.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn approve_grant_owned(
        &mut self,
        kind: ProviderKind,
        destination: &str,
        app_key: Option<&str>,
        grant_id: &str,
        expected: Option<&SyncProviderRow>,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        self.approve_inner(kind, destination, app_key, Some(grant_id), None, expected)
    }

    /// Approve a destination with a pre-reserved credential address and record
    /// the disclosed consent in the same transaction.
    ///
    /// `consent` is the already-validated disclosure: its destination equals
    /// the canonical `destination` the row stores. Passing `None` keeps the
    /// legacy setup flow valid but leaves the new configuration without
    /// publication approval.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn approve_grant_disclosed_owned(
        &mut self,
        kind: ProviderKind,
        destination: &str,
        app_key: Option<&str>,
        grant_id: &str,
        consent: Option<&DisclosureConsent>,
        expected: Option<&SyncProviderRow>,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        self.approve_inner(
            kind,
            destination,
            app_key,
            Some(grant_id),
            consent,
            expected,
        )
    }

    fn approve_inner(
        &mut self,
        kind: ProviderKind,
        destination: &str,
        app_key: Option<&str>,
        grant: Option<&str>,
        consent: Option<&DisclosureConsent>,
        expected: Option<&SyncProviderRow>,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        if let Some(expected) = expected {
            if expected.kind != kind {
                return Ok(None);
            }
        }
        // A new configuration identity is never created with inherited
        // approval: the stored columns come from this call's disclosure.
        let consent_version = consent.map(|_| i64::from(DISCLOSURE_VERSION));
        let consent_destination = consent.map(|consent| consent.destination.as_str());
        let consent_categories = consent.map(|_| DISCLOSURE_CATEGORIES_JSON);
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Losing the old pointer without recording it would leave its
        // credential untracked. A live credential is recorded eligible; an
        // existing pending row is preserved, because a separate process may
        // still be writing it and only that owner can prove settlement.
        if let (Some(expected), Some(new)) = (expected, grant) {
            if let Some(old) = expected.grant_id.as_deref() {
                if old != new {
                    tx.execute(
                        "INSERT INTO sync_retired_credential
                            (credential_id, kind, cleanup_eligible)
                         VALUES (?1, ?2, 1)
                         ON CONFLICT(credential_id) DO NOTHING",
                        params![old, kind.as_str()],
                    )?;
                }
            }
        }
        let row = match (expected, grant) {
            (None, None) => {
                let sql = format!(
                    "INSERT INTO sync_provider
                     (kind, destination, approved_at, verification, active, app_key,
                      attempt_revision, grant_id, configuration_id,
                      consent_version, consent_destination, consent_categories)
                     VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'unverified', 0, ?3,
                             0, lower(hex(randomblob(16))), lower(hex(randomblob(16))),
                             ?4, ?5, ?6)
                     ON CONFLICT(kind) DO NOTHING
                     RETURNING {PROVIDER_ROW_COLUMNS}"
                );
                tx.query_row(
                    &sql,
                    params![
                        kind.as_str(),
                        destination,
                        app_key,
                        consent_version,
                        consent_destination,
                        consent_categories,
                    ],
                    provider_row,
                )
                .optional()?
            }
            (None, Some(grant)) => {
                let sql = format!(
                    "INSERT INTO sync_provider
                     (kind, destination, approved_at, verification, active, app_key,
                      attempt_revision, grant_id, configuration_id,
                      consent_version, consent_destination, consent_categories)
                     VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'unverified', 0, ?3,
                             0, ?4, lower(hex(randomblob(16))), ?5, ?6, ?7)
                     ON CONFLICT(kind) DO NOTHING
                     RETURNING {PROVIDER_ROW_COLUMNS}"
                );
                tx.query_row(
                    &sql,
                    params![
                        kind.as_str(),
                        destination,
                        app_key,
                        grant,
                        consent_version,
                        consent_destination,
                        consent_categories,
                    ],
                    provider_row,
                )
                .optional()?
            }
            (Some(expected), None) => {
                let next = next_revision(expected)?;
                let next_epoch = next_epoch(expected)?;
                // The credential pointer, configuration identity, consent,
                // completion and verification epoch all belong to the replaced
                // configuration, so a new approval never inherits them.
                let sql = format!(
                    "UPDATE sync_provider
                     SET destination = ?2, approved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                         verification = 'unverified', active = 0, app_key = ?3,
                         attempt_revision = ?4,
                         grant_id = lower(hex(randomblob(16))),
                         configuration_id = lower(hex(randomblob(16))),
                         consent_version = ?5, consent_destination = ?6,
                         consent_categories = ?7, journal_completed_at = NULL,
                         content_verification_epoch = ?8
                     WHERE kind = ?1 AND attempt_revision = ?9
                     RETURNING {PROVIDER_ROW_COLUMNS}"
                );
                tx.query_row(
                    &sql,
                    params![
                        kind.as_str(),
                        destination,
                        app_key,
                        next,
                        consent_version,
                        consent_destination,
                        consent_categories,
                        next_epoch,
                        expected.attempt_revision,
                    ],
                    provider_row,
                )
                .optional()?
            }
            (Some(expected), Some(grant)) => {
                let next = next_revision(expected)?;
                let next_epoch = next_epoch(expected)?;
                let sql = format!(
                    "UPDATE sync_provider
                     SET destination = ?2, approved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                         verification = 'unverified', active = 0, app_key = ?3,
                         attempt_revision = ?4, grant_id = ?5,
                         configuration_id = lower(hex(randomblob(16))),
                         consent_version = ?6, consent_destination = ?7,
                         consent_categories = ?8, journal_completed_at = NULL,
                         content_verification_epoch = ?9
                     WHERE kind = ?1 AND attempt_revision = ?10
                     RETURNING {PROVIDER_ROW_COLUMNS}"
                );
                tx.query_row(
                    &sql,
                    params![
                        kind.as_str(),
                        destination,
                        app_key,
                        next,
                        grant,
                        consent_version,
                        consent_destination,
                        consent_categories,
                        next_epoch,
                        expected.attempt_revision,
                    ],
                    provider_row,
                )
                .optional()?
            }
        };
        if row.is_none() {
            return Ok(None);
        }
        // A new configuration keeps the cover-object rows of its own scope and no
        // other: a switch of provider or destination leaves none of the old one.
        crate::cover_object_store::retain_scope(&tx, kind, destination)?;
        tx.commit()?;
        Ok(row)
    }

    /// Allocate a fresh opaque grant/credential id.
    ///
    /// A 128-bit random value is checked against the live grant and every
    /// retired address, so an id is never reused for a new backend mutation.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the value cannot be read.
    pub(crate) fn allocate_grant_id(&mut self) -> rusqlite::Result<String> {
        for _ in 0..8 {
            let id: String = self
                .0
                .query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))?;
            let used: bool = self.0.query_row(
                "SELECT EXISTS(SELECT 1 FROM sync_retired_credential WHERE credential_id = ?1)
                     OR EXISTS(SELECT 1 FROM sync_provider WHERE grant_id = ?1)",
                [&id],
                |row| row.get(0),
            )?;
            if !used {
                return Ok(id);
            }
        }
        Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ERROR),
            Some("credential address collision".to_owned()),
        ))
    }

    /// Durably reserve an address as pending before any fallible credential
    /// mutation.
    ///
    /// A pending row is not cleanup-eligible: an unrelated connection cannot
    /// select or delete it. Returns `Ok(false)` without inserting when the
    /// library already holds [`MAX_RETIRED_CREDENTIALS`] pending or retired
    /// addresses. The refusal never evicts an entry whose ownership or
    /// deletion may still be unsettled.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails.
    pub(crate) fn reserve_credential(
        &mut self,
        kind: ProviderKind,
        credential_id: &str,
        owner_id: &str,
    ) -> rusqlite::Result<bool> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let count: i64 =
            tx.query_row("SELECT count(*) FROM sync_retired_credential", [], |row| {
                row.get(0)
            })?;
        if count >= MAX_RETIRED_CREDENTIALS {
            return Ok(false);
        }
        tx.execute(
            "INSERT OR IGNORE INTO sync_retired_credential
                (credential_id, kind, cleanup_eligible, owner_id)
             VALUES (?1, ?2, 0, ?3)",
            params![credential_id, kind.as_str(), owner_id],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Promote an owned reservation to cleanup-eligible.
    ///
    /// `owner_id` must match the token recorded at reservation time, so an
    /// unrelated connection cannot promote an address it does not own. Only the
    /// attempt that owns the address calls this, after it has proven the
    /// backend mutation settled (or succeeded) and the address will never be
    /// published. Returns whether a pending row was promoted.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the update fails.
    pub(crate) fn promote_credential(
        &mut self,
        credential_id: &str,
        owner_id: &str,
    ) -> rusqlite::Result<bool> {
        let changed = self.0.execute(
            "UPDATE sync_retired_credential
             SET cleanup_eligible = 1, owner_id = NULL
             WHERE credential_id = ?1 AND cleanup_eligible = 0 AND owner_id = ?2",
            params![credential_id, owner_id],
        )?;
        Ok(changed > 0)
    }

    /// Delete a pending reservation that never reached the backend.
    ///
    /// The owner token must match, so it cannot remove an address an unrelated
    /// attempt reserved.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the delete fails.
    pub(crate) fn abandon_pending_credential(
        &mut self,
        credential_id: &str,
        owner_id: &str,
    ) -> rusqlite::Result<()> {
        self.0.execute(
            "DELETE FROM sync_retired_credential
             WHERE credential_id = ?1 AND cleanup_eligible = 0 AND owner_id = ?2",
            params![credential_id, owner_id],
        )?;
        Ok(())
    }

    /// The cleanup state of an address, or `None` when no ledger row exists.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the read fails.
    pub(crate) fn credential_state(
        &mut self,
        credential_id: &str,
    ) -> rusqlite::Result<Option<bool>> {
        self.0
            .query_row(
                "SELECT cleanup_eligible FROM sync_retired_credential
                 WHERE credential_id = ?1",
                [credential_id],
                |row| row.get::<_, bool>(0),
            )
            .optional()
    }

    /// Forget a retired address after its cleanup delete succeeded.
    ///
    /// Guarded by `cleanup_eligible = 1`, so a still-pending reservation is
    /// never dropped by an unrelated path.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the delete fails.
    pub(crate) fn release_retired_credential(
        &mut self,
        credential_id: &str,
    ) -> rusqlite::Result<()> {
        self.0.execute(
            "DELETE FROM sync_retired_credential
             WHERE credential_id = ?1 AND cleanup_eligible = 1",
            [credential_id],
        )?;
        Ok(())
    }

    /// Every cleanup-eligible address, for a retry that performs no provider
    /// traffic. Pending reservations are excluded in SQL.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the read fails.
    pub(crate) fn retired_credentials(&mut self) -> rusqlite::Result<Vec<(String, ProviderKind)>> {
        let mut statement = self.0.prepare(
            "SELECT credential_id, kind FROM sync_retired_credential
             WHERE cleanup_eligible = 1 ORDER BY credential_id",
        )?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect()
    }

    /// Publish a credential address by activating the row it belongs to.
    ///
    /// The transaction retires the previous grant address (when it differs),
    /// writes `verified, active` with the new `grant_id`, and removes the new
    /// address's pending reservation. An existing pending row for the previous
    /// grant is preserved for its owner to settle; a live credential is
    /// recorded eligible. The credential write therefore becomes authoritative
    /// only when this compare-and-swap wins; a lost race changes nothing and
    /// leaves the reservation for owner settlement.
    ///
    /// Returns `Ok(None)` when the expected attempt revision no longer owns the
    /// row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails, for
    /// example the single-active index violation; the transaction is rolled
    /// back before returning.
    pub(crate) fn activate_grant_owned(
        &mut self,
        expected: &SyncProviderRow,
        grant_id: &str,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        self.activate_inner(expected, grant_id, false)
    }

    /// Publish a replacement credential and rotate the public configuration
    /// identity in the same transition.
    ///
    /// Reauthorization keeps the destination-bound consent it already has, but
    /// the replacement is a new configuration: it receives a fresh
    /// `configuration_id` and starts without a journal completion, so a success
    /// recorded for the previous grant can never be attributed to it. A row
    /// that never held consent keeps none; reauthorization cannot invent it.
    ///
    /// Returns `Ok(None)` when the expected attempt revision no longer owns the
    /// row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails, for
    /// example the single-active index violation; the transaction is rolled
    /// back before returning.
    pub(crate) fn activate_replacement_owned(
        &mut self,
        expected: &SyncProviderRow,
        grant_id: &str,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        self.activate_inner(expected, grant_id, true)
    }

    fn activate_inner(
        &mut self,
        expected: &SyncProviderRow,
        grant_id: &str,
        replacement: bool,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        let next = next_revision(expected)?;
        let next_epoch = next_epoch(expected)?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(old) = expected.grant_id.as_deref() {
            if old != grant_id {
                tx.execute(
                    "INSERT INTO sync_retired_credential
                        (credential_id, kind, cleanup_eligible)
                     VALUES (?1, ?2, 1)
                     ON CONFLICT(credential_id) DO NOTHING",
                    params![old, expected.kind.as_str()],
                )?;
            }
        }
        let sql = if replacement {
            format!(
                "UPDATE sync_provider
                 SET verification = 'verified', active = 1, attempt_revision = ?2, grant_id = ?3,
                     configuration_id = lower(hex(randomblob(16))),
                     journal_completed_at = NULL, content_verification_epoch = ?5
                 WHERE kind = ?1 AND attempt_revision = ?4
                 RETURNING {PROVIDER_ROW_COLUMNS}"
            )
        } else {
            format!(
                "UPDATE sync_provider
                 SET verification = 'verified', active = 1, attempt_revision = ?2, grant_id = ?3,
                     content_verification_epoch = ?5
                 WHERE kind = ?1 AND attempt_revision = ?4
                 RETURNING {PROVIDER_ROW_COLUMNS}"
            )
        };
        let row = tx
            .query_row(
                &sql,
                params![
                    expected.kind.as_str(),
                    next,
                    grant_id,
                    expected.attempt_revision,
                    next_epoch,
                ],
                provider_row,
            )
            .optional()?;
        let Some(row) = row else {
            return Ok(None);
        };
        tx.execute(
            "DELETE FROM sync_retired_credential
             WHERE credential_id = ?1 AND cleanup_eligible = 0",
            [grant_id],
        )?;
        tx.commit()?;
        Ok(Some(row))
    }

    /// Revoke the row and retire its credential address atomically.
    ///
    /// The previous grant address is recorded before the row clears it, so a
    /// later cleanup can delete exactly that entry. A live credential is
    /// recorded eligible; an existing pending row is preserved because another
    /// process may still be writing it, so this transition must not claim
    /// deletion. Clears grant, consent and completion and advances the revision
    /// even when the visible row fields are unchanged.
    ///
    /// Returns `Ok(None)` when the expected attempt revision no longer owns the
    /// row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn revoke_owned(
        &mut self,
        expected: &SyncProviderRow,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        self.revoke_inner(expected, true)
    }

    /// Revoke a row whose observed grant is a still-pending reservation.
    ///
    /// A reservation that was never published is owned by the attempt that
    /// made it: that attempt abandons it when its setup fails, or promotes it
    /// when a write outlived its bounded wait. Revocation therefore clears the
    /// pointer without recording the address eligible, so it can never claim a
    /// deletion its owner has not settled. The revocation itself is otherwise
    /// identical, including the revision advance.
    ///
    /// Returns `Ok(None)` when the expected attempt revision no longer owns the
    /// row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn revoke_unpublished_owned(
        &mut self,
        expected: &SyncProviderRow,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        self.revoke_inner(expected, false)
    }

    fn revoke_inner(
        &mut self,
        expected: &SyncProviderRow,
        retire_grant: bool,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        let next = next_revision(expected)?;
        let next_epoch = next_epoch(expected)?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(grant) = expected.grant_id.as_deref() {
            if retire_grant {
                tx.execute(
                    "INSERT INTO sync_retired_credential
                        (credential_id, kind, cleanup_eligible)
                     VALUES (?1, ?2, 1)
                     ON CONFLICT(credential_id) DO NOTHING",
                    params![grant, expected.kind.as_str()],
                )?;
            }
        }
        let sql = format!(
            "UPDATE sync_provider
             SET verification = 'unverified', active = 0, attempt_revision = ?2,
                 grant_id = NULL, consent_version = NULL,
                 consent_destination = NULL, consent_categories = NULL,
                 journal_completed_at = NULL, content_verification_epoch = ?4
             WHERE kind = ?1 AND attempt_revision = ?3
             RETURNING {PROVIDER_ROW_COLUMNS}"
        );
        let row = tx
            .query_row(
                &sql,
                params![
                    expected.kind.as_str(),
                    next,
                    expected.attempt_revision,
                    next_epoch,
                ],
                provider_row,
            )
            .optional()?;
        if row.is_none() {
            return Ok(None);
        }
        crate::cover_object_store::clear_scope(&tx, expected.kind, &expected.destination)?;
        tx.commit()?;
        Ok(row)
    }

    /// Record a successful verification probe and activate the provider.
    ///
    /// Returns `Ok(false)` when the expected attempt revision no longer owns
    /// the row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails, for
    /// example when another provider already holds the single active slot;
    /// the transaction is rolled back before returning.
    pub(crate) fn record_verification_success(
        &mut self,
        expected: &SyncProviderRow,
    ) -> rusqlite::Result<bool> {
        self.cas_transition(expected, Verification::Verified, true, false)
    }

    /// Record a failed verification probe and deactivate the provider.
    ///
    /// Returns `Ok(false)` when the expected attempt revision no longer owns
    /// the row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn record_verification_failure(
        &mut self,
        expected: &SyncProviderRow,
    ) -> rusqlite::Result<bool> {
        self.cas_transition(expected, Verification::Failed, false, false)
    }

    /// Disconnect the provider, resetting verification, clearing `active` and
    /// revoking the grant, consent and completion.
    ///
    /// The revision advances even when the visible verification/active pair is
    /// already unverified/inactive, so a setup that paused on exactly those
    /// values cannot later activate. Returns `Ok(false)` when the expected
    /// attempt revision no longer owns the row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn disconnect(&mut self, expected: &SyncProviderRow) -> rusqlite::Result<bool> {
        self.cas_transition(expected, Verification::Unverified, false, true)
    }

    /// Deactivate the row for a credential replacement without revoking the
    /// configuration.
    ///
    /// Reauthorization deactivates by reserving the next attempt revision while
    /// keeping the grant owner and destination-bound consent, so a failed
    /// attempt can be compensated and a successful one replaces them through
    /// the credential lifecycle. Returns `Ok(false)` when the expected attempt
    /// revision no longer owns the row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn deactivate(&mut self, expected: &SyncProviderRow) -> rusqlite::Result<bool> {
        self.deactivate_owned(expected).map(|row| row.is_some())
    }

    /// Deactivate and return exactly the row this attempt wrote, or `Ok(None)`
    /// when the compare-and-swap wrote nothing.
    ///
    /// Reauthorization uses the returned revision as its compensation anchor,
    /// so a disconnect that revokes the row afterwards can never be mistaken
    /// for this attempt's deactivation.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn deactivate_owned(
        &mut self,
        expected: &SyncProviderRow,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        self.cas_transition_owned(expected, Verification::Unverified, false, false)
    }

    /// Compare-and-swap on `kind` and the observed attempt revision, reporting
    /// only whether it wrote.
    fn cas_transition(
        &mut self,
        expected: &SyncProviderRow,
        verification: Verification,
        active: bool,
        clear_authority: bool,
    ) -> rusqlite::Result<bool> {
        self.cas_transition_owned(expected, verification, active, clear_authority)
            .map(|row| row.is_some())
    }

    /// Compare-and-swap on `kind` and the observed attempt revision, returning
    /// the exact written row through `RETURNING`.
    ///
    /// `clear_authority` selects the revoke transition: it also clears the
    /// grant, consent and completion so no stale compensation can revive them.
    /// Returning the written row keeps the reserved revision with the caller
    /// instead of re-reading a row a newer attempt may own.
    fn cas_transition_owned(
        &mut self,
        expected: &SyncProviderRow,
        verification: Verification,
        active: bool,
        clear_authority: bool,
    ) -> rusqlite::Result<Option<SyncProviderRow>> {
        let next = next_revision(expected)?;
        let next_epoch = next_epoch(expected)?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let sql = if clear_authority {
            format!(
                "UPDATE sync_provider
                 SET verification = ?2, active = ?3, attempt_revision = ?4,
                     grant_id = NULL, consent_version = NULL,
                     consent_destination = NULL, consent_categories = NULL,
                     journal_completed_at = NULL, content_verification_epoch = ?6
                 WHERE kind = ?1 AND attempt_revision = ?5
                 RETURNING {PROVIDER_ROW_COLUMNS}"
            )
        } else {
            format!(
                "UPDATE sync_provider
                 SET verification = ?2, active = ?3, attempt_revision = ?4,
                     content_verification_epoch = ?6
                 WHERE kind = ?1 AND attempt_revision = ?5
                 RETURNING {PROVIDER_ROW_COLUMNS}"
            )
        };
        let row = tx
            .query_row(
                &sql,
                params![
                    expected.kind.as_str(),
                    verification.as_str(),
                    active,
                    next,
                    expected.attempt_revision,
                    next_epoch,
                ],
                provider_row,
            )
            .optional()?;
        if row.is_none() {
            return Ok(None);
        }
        if clear_authority {
            crate::cover_object_store::clear_scope(&tx, expected.kind, &expected.destination)?;
        }
        tx.commit()?;
        Ok(row)
    }
}

/// Columns added after the M2 schema, in table order. The definitions are
/// intentionally identical to the fresh-table DDL so a migrated database and a
/// new one have the same shape.
const ADDED_PROVIDER_COLUMNS: &[(&str, &str)] = &[
    (
        "attempt_revision",
        "INTEGER NOT NULL DEFAULT 0 CHECK (attempt_revision >= 0)",
    ),
    (
        "grant_id",
        "TEXT CHECK (grant_id IS NULL OR length(grant_id) = 32)",
    ),
    (
        "configuration_id",
        "TEXT CHECK (configuration_id IS NULL OR length(configuration_id) = 32)",
    ),
    (
        "consent_version",
        "INTEGER CHECK (consent_version IS NULL OR consent_version >= 1)",
    ),
    (
        "consent_destination",
        "TEXT CHECK (consent_destination IS NULL OR length(consent_destination) BETWEEN 1 AND 4096)",
    ),
    ("consent_categories", "TEXT"),
    (
        "journal_completed_at",
        "TEXT CHECK (journal_completed_at IS NULL OR length(journal_completed_at) BETWEEN 1 AND 64)",
    ),
    (
        "content_verification_epoch",
        "INTEGER NOT NULL DEFAULT 0 CHECK (content_verification_epoch >= 0)",
    ),
];

/// Add every missing post-M2 column to an existing `sync_provider` table.
///
/// `CREATE TABLE IF NOT EXISTS` cannot add columns, so an M2 database is
/// upgraded with `ALTER TABLE ADD COLUMN` guarded by the live column list.
/// Repeating the migration, or resuming after an interrupted one, changes
/// nothing because an already-present column is skipped.
fn add_provider_columns(tx: &rusqlite::Transaction<'_>) -> rusqlite::Result<()> {
    let existing: Vec<String> = {
        let mut statement = tx.prepare("SELECT name FROM pragma_table_info('sync_provider')")?;
        let names = statement
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        names
    };
    for (name, definition) in ADDED_PROVIDER_COLUMNS {
        if existing.iter().any(|present| present == name) {
            continue;
        }
        // Both halves come from this module's constant list, never from input,
        // so identifier interpolation cannot inject SQL.
        tx.execute_batch(&format!(
            "ALTER TABLE sync_provider ADD COLUMN {name} {definition}"
        ))?;
    }
    Ok(())
}

/// Add the pending/eligible marker to an existing retired-credential table.
///
/// The same column-presence detection used for `sync_provider` keeps a repeated
/// or interrupted migration idempotent. A row written before the marker existed
/// defaults to pending, so no cleanup can claim an unsettled address.
fn add_retired_columns(tx: &rusqlite::Transaction<'_>) -> rusqlite::Result<()> {
    let existing: Vec<String> = {
        let mut statement =
            tx.prepare("SELECT name FROM pragma_table_info('sync_retired_credential')")?;
        let names = statement
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        names
    };
    if !existing.iter().any(|present| present == "cleanup_eligible") {
        tx.execute_batch(
            "ALTER TABLE sync_retired_credential
             ADD COLUMN cleanup_eligible INTEGER NOT NULL DEFAULT 0
             CHECK (cleanup_eligible IN (0,1))",
        )?;
    }
    if !existing.iter().any(|present| present == "owner_id") {
        tx.execute_batch(
            "ALTER TABLE sync_retired_credential
             ADD COLUMN owner_id TEXT
             CHECK (owner_id IS NULL OR length(owner_id) BETWEEN 1 AND 128)",
        )?;
    }
    Ok(())
}

/// The revision a transition reserves for itself, or a local storage failure
/// when the durable attempt counter cannot advance.
///
/// The check runs before any statement, so an exhausted counter writes
/// nothing and can never wrap to a value another attempt still owns.
fn next_revision(expected: &SyncProviderRow) -> rusqlite::Result<i64> {
    expected.attempt_revision.checked_add(1).ok_or_else(|| {
        rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ERROR),
            Some("provider attempt revision overflow".to_owned()),
        )
    })
}

/// The content verification epoch a scope-changing transition reserves for
/// itself, or a local storage failure when the counter cannot advance.
///
/// Checked before any statement, so an exhausted epoch writes nothing and can
/// never wrap to an old scope's value.
fn next_epoch(expected: &SyncProviderRow) -> rusqlite::Result<i64> {
    expected
        .content_verification_epoch
        .checked_add(1)
        .ok_or_else(|| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ERROR),
                Some("provider content verification epoch overflow".to_owned()),
            )
        })
}

/// Availability of the platform credential backend as the settings surface
/// reports it. No backend failure is ever raised as a command error.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum SecureStorage {
    Available,
    Unavailable,
}

/// WebDAV authentication mode derived from stored envelope metadata. It names
/// the mode only; no credential value is represented.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum WebdavAuthMode {
    Basic,
    Bearer,
}

/// Credential-free provider configuration for the transient settings surface.
///
/// The field names and camelCase serialization match `ProviderRecord` in
/// `src/lib/sync/provider-session.ts`. `app_key` is the non-secret Dropbox
/// public-client identifier, and `credential_present` is a boolean: no
/// credential value crosses IPC.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderRecord {
    kind: ProviderKind,
    destination: String,
    verification: Verification,
    active: bool,
    app_key: Option<String>,
    webdav_auth_mode: Option<WebdavAuthMode>,
    credential_present: bool,
}

/// Credential-free settings snapshot returned by `read_sync_settings`.
///
/// `consent` and `last_success` are additive: absent means the current
/// configuration has no foreground publication approval and no journal
/// completion. Neither is ever inferred or inherited.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncSettingsSnapshot {
    secure_storage: SecureStorage,
    provider: Option<ProviderRecord>,
    consent: Option<DisclosureConsent>,
    last_success: Option<JournalSuccess>,
    /// Highest foreground admission correlation this process reserved, as a
    /// canonical decimal string. `"0"` means no run has been admitted yet.
    admission_watermark: String,
}

/// Native state behind `read_sync_settings`.
///
/// It owns the provider store connection and the credential-port handle. It
/// holds no credential and performs no provider I/O. It also owns the
/// process-local admission watermark the foreground ticket table shares, so a
/// settings read and a reservation can never disagree about the next free
/// correlation.
pub(crate) struct SyncSettingsState {
    provider: Mutex<SyncProviderStore>,
    secrets: Arc<SecretStore>,
    admission_watermark: Arc<AdmissionWatermark>,
}

impl SyncSettingsState {
    /// Build the settings state from explicit dependencies. Construction does
    /// no provider, credential or network I/O.
    pub(crate) fn new(provider: SyncProviderStore, secrets: Arc<SecretStore>) -> Self {
        Self {
            provider: Mutex::new(provider),
            secrets,
            admission_watermark: AdmissionWatermark::new(),
        }
    }

    /// The process-local admission high-water mark.
    ///
    /// The foreground ticket state is constructed with this exact handle, so
    /// `admissionWatermark` describes the same admissions the ticket table
    /// enforces.
    pub(crate) fn admission_watermark(&self) -> Arc<AdmissionWatermark> {
        Arc::clone(&self.admission_watermark)
    }

    /// Read the provider row under one short lock, release it, then answer
    /// credential availability and presence outside the guard.
    ///
    /// The provider read happens first so a storage failure returns
    /// `storage-error` without touching the credential backend. The backend is
    /// then answered prompt-free, never loaded: presence and WebDAV auth mode
    /// come from envelope metadata, and this startup read never unlocks or
    /// prompts (TASK-15A). A runtime without a prompt-free read is reported as
    /// unavailable storage and is never asked; a missing backend reports
    /// `secureStorage: unavailable` instead of failing the command.
    ///
    /// # Errors
    ///
    /// Returns `storage-error` when the provider row cannot be read.
    pub(crate) fn snapshot(&self) -> Result<SyncSettingsSnapshot, SyncError> {
        let admission_watermark = self.admission_watermark.current().to_string();
        let rows = {
            let guard = self.provider.lock().map_err(|_| storage_error())?;
            guard.snapshot().map_err(|_| storage_error())?
        };
        let selected = selected_row(rows);
        let (consent, last_success) = match &selected {
            Some(row) => (stored_consent(row), current_journal_success(row)),
            None => (None, None),
        };
        // The startup settings read must not start provider traffic, unlock a
        // keyring or prompt. An unsupported runtime cannot answer presence
        // truthfully, so it fails closed without touching the backend at all.
        let prompt_free = self.secrets.noninteractive_presence_supported();
        match selected {
            Some(row) => {
                // Only the current grant address is consulted. A row without a
                // grant (an un-reapproved M2 row) has no foreground credential,
                // so it reports absent instead of probing the legacy
                // provider-wide entry, which is reserved for retirement.
                let presence = if !prompt_free {
                    SecretPresence::Unavailable
                } else {
                    match secret_address(&row) {
                        Some(address) => self.secrets.presence_noninteractive(&address),
                        None => SecretPresence::Absent,
                    }
                };
                let provider = provider_record(&row, presence);
                let storage = if reachable(presence) {
                    SecureStorage::Available
                } else {
                    SecureStorage::Unavailable
                };
                Ok(SyncSettingsSnapshot {
                    secure_storage: storage,
                    provider: Some(provider),
                    consent,
                    last_success,
                    admission_watermark,
                })
            }
            None => {
                let storage = if prompt_free {
                    match self.secrets.availability() {
                        SecretAvailability::Available => SecureStorage::Available,
                        SecretAvailability::Unavailable => SecureStorage::Unavailable,
                    }
                } else {
                    SecureStorage::Unavailable
                };
                Ok(SyncSettingsSnapshot {
                    secure_storage: storage,
                    provider: None,
                    consent: None,
                    last_success: None,
                    admission_watermark,
                })
            }
        }
    }
}

/// Read the credential-free synchronization settings snapshot.
#[tauri::command]
pub(crate) async fn read_sync_settings(
    state: tauri::State<'_, Arc<SyncSettingsState>>,
) -> Result<SyncSettingsSnapshot, SyncError> {
    // The port and a locked SQLite read both block, so the whole snapshot runs
    // on the blocking pool. No guard is held across the await.
    current_snapshot(Arc::clone(state.inner())).await
}

/// The provider the panel represents: the active row when one exists,
/// otherwise the most recently approved row.
///
/// M2 permits one active provider and no switch UX, so two inactive rows can
/// only come from consecutive setups; the newer approval is the relevant one.
fn selected_row(rows: Vec<SyncProviderRow>) -> Option<SyncProviderRow> {
    rows.iter().find(|row| row.active).cloned().or_else(|| {
        rows.into_iter().max_by(|left, right| {
            left.approved_at
                .cmp(&right.approved_at)
                .then_with(|| left.kind.as_str().cmp(right.kind.as_str()))
        })
    })
}

fn provider_key(kind: ProviderKind) -> ProviderKey {
    match kind {
        ProviderKind::Dropbox => ProviderKey::Dropbox,
        ProviderKind::Webdav => ProviderKey::Webdav,
    }
}

/// Resolve the credential address recorded on a provider row.
///
/// `None` means the row has no grant (an M2 row before explicit re-setup) or a
/// corrupted id; both fail closed and never fall back to the legacy
/// provider-wide entry.
fn secret_address(row: &SyncProviderRow) -> Option<CredentialAddress> {
    let id = row.grant_id.as_deref()?;
    CredentialAddress::new(provider_key(row.kind), id)
}

/// Whether the credential backend answered at all. `Present` and `Absent` are
/// successful answers; every failure outcome reports unavailable storage.
fn reachable(presence: SecretPresence) -> bool {
    matches!(
        presence,
        SecretPresence::Present(_) | SecretPresence::Absent
    )
}

fn provider_record(row: &SyncProviderRow, presence: SecretPresence) -> ProviderRecord {
    let (credential_present, auth_mode) = match presence {
        SecretPresence::Present(shape) => (
            true,
            match (row.kind, shape) {
                (ProviderKind::Webdav, Some(SecretShape::WebdavBasic)) => {
                    Some(WebdavAuthMode::Basic)
                }
                (ProviderKind::Webdav, Some(SecretShape::WebdavBearer)) => {
                    Some(WebdavAuthMode::Bearer)
                }
                _ => None,
            },
        ),
        SecretPresence::Absent
        | SecretPresence::Unavailable
        | SecretPresence::Denied
        | SecretPresence::BackendFailure => (false, None),
    };
    ProviderRecord {
        kind: row.kind,
        destination: row.destination.clone(),
        verification: row.verification,
        active: row.active,
        app_key: row.app_key.clone(),
        webdav_auth_mode: auth_mode,
        credential_present,
    }
}

/// Map any provider-store failure to the static storage error. The message is
/// native-authored, so a path, provider name or keyring identifier is never
/// interpolated.
fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

// --- TASK-18: provider lifecycle --------------------------------------------

/// Maximum Dropbox app key length; the provider schema enforces the same bound.
const MAX_APP_KEY: usize = 256;

/// Maximum WebDAV password or bearer-token length, in Unicode code points.
/// Mirrors the client-side bound in `src/lib/sync/settings.ts`.
const MAX_CREDENTIAL: usize = 8192;

/// Setup input for `connect_sync_provider`.
///
/// The WebDAV credential is transient: it is used for one folder check, one
/// probe and one secret-store write, and is never part of a response. The type
/// implements neither `Debug` nor `Serialize`, so a password or token cannot be
/// formatted into a log line or a response by accident.
///
/// Disclosure consent is not part of this internal body; the IPC boundary
/// attaches it through [`ConnectRequest`], so the legacy setup call sites and
/// their constructors stay valid.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum ConnectInput {
    Dropbox {
        destination: String,
        #[serde(rename = "appKey")]
        app_key: String,
    },
    Webdav {
        destination: String,
        credential: WebdavCredential,
    },
}

/// The disclosure a caller proposes when it connects a provider.
///
/// Native validates it against the canonical destination and the only accepted
/// version/category tuple; an omitted disclosure stays a valid legacy setup but
/// cannot enable foreground publication.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DisclosureInput {
    destination: String,
    disclosure_version: u8,
    categories: Vec<String>,
}

/// The value of the `connect_sync_provider` `input` argument.
///
/// The invoke envelope stays `{input: …}`: this object is that `input` value.
/// It flattens [`ConnectInput`] and adds the optional disclosure, so a panel
/// that sends no `consent` keeps the pre-disclosure invoke shape.
#[derive(Deserialize)]
pub(crate) struct ConnectRequest {
    #[serde(flatten)]
    input: ConnectInput,
    #[serde(default)]
    consent: Option<DisclosureInput>,
}

impl ConnectRequest {
    /// Split the invoke object into its setup body and proposed disclosure.
    pub(crate) fn into_parts(self) -> (ConnectInput, Option<DisclosureInput>) {
        (self.input, self.consent)
    }
}

/// Validate a proposed disclosure against the canonical destination.
///
/// The exact version and category tuple are required in order: a missing,
/// extra or reordered category is a different disclosure and is rejected rather
/// than normalized. A destination that differs from the canonical row value
/// cannot carry approval to that folder.
fn validate_disclosure(
    input: DisclosureInput,
    canonical: &str,
) -> Result<DisclosureConsent, SyncError> {
    if input.destination != canonical {
        return Err(SyncError::new(SyncErrorCode::InvalidDestination));
    }
    let exact = input.disclosure_version == DISCLOSURE_VERSION
        && input.categories.len() == DISCLOSURE_CATEGORIES.len()
        && input
            .categories
            .iter()
            .zip(DISCLOSURE_CATEGORIES)
            .all(|(given, accepted)| given == accepted);
    if !exact {
        return Err(SyncError::new(SyncErrorCode::InvalidRequest));
    }
    Ok(DisclosureConsent {
        destination: canonical.to_owned(),
        disclosure_version: DISCLOSURE_VERSION,
        categories: DISCLOSURE_CATEGORIES,
    })
}

/// Setup input for `reauthorize_sync_provider`. It carries no destination: the
/// approved folder is native state, not a caller choice.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum ReauthorizeInput {
    Dropbox,
    Webdav { credential: WebdavCredential },
}

/// The WebDAV credential a setup supplies on its single transit.
#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub(crate) enum WebdavCredential {
    Basic { username: String, password: String },
    Bearer { token: String },
}

/// Non-secret handle for the provider-scoped request commands.
///
/// It carries the native session generation and the canonical destination
/// only; no credential is represented. The field names match
/// `ProviderSession` in `src/lib/sync/provider-session.ts`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderSession {
    pub(crate) kind: ProviderKind,
    pub(crate) session: u64,
    pub(crate) destination: String,
}

/// Result of `cancel_sync_connect`.
#[derive(Debug, Serialize)]
pub(crate) struct CancelOutcome {
    pub(crate) cancelled: bool,
}

/// Builds the probe transport for one setup attempt.
///
/// The production factory returns [`NativeProbeSender`], so the probe always
/// binds the credential resolved by native code. Tests substitute a scripted
/// transport, which keeps `cargo test --lib` free of provider traffic.
pub(crate) trait ProbeFactory: Send + Sync {
    type Sender: ProbeSender + Send + Sync + 'static;

    /// Build a sender authenticated with `credential`.
    ///
    /// # Errors
    ///
    /// Returns the typed error the probe transport reports for a credential
    /// shape the provider kind does not permit.
    fn sender(
        &self,
        kind: ProviderKind,
        credential: &SecretCredential,
    ) -> Result<Self::Sender, SyncError>;
}

/// Production probe factory.
pub(crate) struct NativeProbes;

impl ProbeFactory for NativeProbes {
    type Sender = NativeProbeSender;

    fn sender(
        &self,
        kind: ProviderKind,
        credential: &SecretCredential,
    ) -> Result<Self::Sender, SyncError> {
        NativeProbeSender::new(kind, credential)
    }
}

/// One pending authorization, waiting for its single callback.
///
/// `wait` is blocking because it drives the callback channel; the lifecycle
/// calls it on the blocking pool, never on an async worker.
pub(crate) trait PendingFlow: Send + 'static {
    /// Wait for at most one callback and exchange it at most once.
    fn wait(self) -> AuthOutcome<Result<TokenResponse, ExchangeError>>;
}

/// Opens the authorization in the user's browser.
pub(crate) trait BrowserLauncher: Send + Sync {
    /// Open `url`; `Err(())` reports that no browser could be started.
    fn open(&self, url: &str) -> Result<(), ()>;
}

/// Production launcher: the external system browser.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) struct SystemBrowser;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
impl BrowserLauncher for SystemBrowser {
    fn open(&self, url: &str) -> Result<(), ()> {
        tauri_plugin_opener::open_url(url, None::<&str>).map_err(|_| ())
    }
}

/// Production launcher: the default browser, reached through the opener plugin
/// because only an application context can start another application on mobile.
#[cfg(any(target_os = "android", target_os = "ios"))]
pub(crate) struct SystemBrowser(pub(crate) tauri::AppHandle);

#[cfg(any(target_os = "android", target_os = "ios"))]
impl BrowserLauncher for SystemBrowser {
    fn open(&self, url: &str) -> Result<(), ()> {
        use tauri_plugin_opener::OpenerExt;
        self.0.opener().open_url(url, None::<&str>).map_err(|_| ())
    }
}

/// The way the provider callback reaches this platform.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) type PlatformCallback = crate::sync_auth::loopback::Loopback;
#[cfg(any(target_os = "android", target_os = "ios"))]
pub(crate) type PlatformCallback = crate::sync_auth::deep_link::DeepLinkInbox;

/// The single-pending-flow registry plus the bounded token exchange.
///
/// The production implementation opens the callback channel on `begin`, opens
/// the browser on a later `launch` and exchanges the callback once. It exists as a
/// seam so the lifecycle and its gates are unit-tested without a listener or a
/// browser; the listener, callback parsing and exchange bounds are covered by
/// their own module tests.
pub(crate) trait AuthorizationFlow: Send + Sync {
    type Pending: PendingFlow;

    /// Refuse a second flow, take the pending slot and open the callback
    /// channel, without opening the browser.
    ///
    /// Dropping the returned handle releases the slot and the channel.
    ///
    /// # Errors
    ///
    /// Returns the typed reason the flow could not start. A refused flow
    /// consumes nothing and writes nothing.
    fn begin(&self, app_key: &str) -> Result<Self::Pending, BeginError>;

    /// Open the authorization in the browser for a flow `begin` returned.
    ///
    /// The lifecycle calls this only after its own setup writes succeeded, so
    /// a failed approval never opens a browser. The caller drops `pending` on
    /// failure.
    ///
    /// # Errors
    ///
    /// Returns [`BeginError::LaunchFailed`] when no browser could be started.
    fn launch(&self, pending: &Self::Pending) -> Result<(), BeginError>;

    /// Whether one authorization is currently pending.
    fn is_pending(&self) -> bool;

    /// Resolve the pending authorization as cancelled; `false` and no I/O when
    /// nothing is pending.
    fn cancel(&self) -> bool;
}

/// Production authorization flow: one callback channel, the system browser and
/// one token exchange.
pub(crate) struct BrowserFlow<T, L, C> {
    registry: Arc<FlowRegistry>,
    sender: Arc<T>,
    launcher: L,
    callback: Arc<C>,
}

impl<T, L, C> AuthorizationFlow for BrowserFlow<T, L, C>
where
    T: TokenSender + Send + Sync + 'static,
    L: BrowserLauncher,
    C: CallbackChannel + Send + Sync,
    C::Source: 'static,
{
    type Pending = BrowserPending<T, C::Source>;

    fn begin(&self, app_key: &str) -> Result<Self::Pending, BeginError> {
        let pending = self.registry.reserve(app_key, &*self.callback)?;
        Ok(BrowserPending {
            pending,
            sender: Arc::clone(&self.sender),
            app_key: app_key.to_string(),
        })
    }

    fn launch(&self, pending: &Self::Pending) -> Result<(), BeginError> {
        pending.pending.launch(|url| self.launcher.open(url))
    }

    fn is_pending(&self) -> bool {
        self.registry.is_pending()
    }

    fn cancel(&self) -> bool {
        self.registry.cancel()
    }
}

/// One reserved flow that owns the callback source and the pending verifier.
pub(crate) struct BrowserPending<T, S> {
    pending: crate::sync_auth::PendingAuthorization<S>,
    sender: Arc<T>,
    app_key: String,
}

impl<T, S> PendingFlow for BrowserPending<T, S>
where
    T: TokenSender + Send + Sync + 'static,
    S: CallbackSource + 'static,
{
    fn wait(self) -> AuthOutcome<Result<TokenResponse, ExchangeError>> {
        let Self {
            pending,
            sender,
            app_key,
        } = self;
        let cancel = pending.cancel_signal();
        let outcome = pending.wait(|code, verifier| {
            // The flow body runs on the blocking pool, so the one exchange can
            // drive its own future without occupying an async worker.
            tauri::async_runtime::block_on(
                cancel.run(exchange(&*sender, &app_key, code, &verifier)),
            )
        });
        match outcome {
            AuthOutcome::Completed(Some(exchanged)) => AuthOutcome::Completed(exchanged),
            AuthOutcome::Completed(None) | AuthOutcome::Cancelled => AuthOutcome::Cancelled,
            AuthOutcome::Denied => AuthOutcome::Denied,
            AuthOutcome::TimedOut => AuthOutcome::TimedOut,
        }
    }
}

/// Injected composition seams of the setup commands.
pub(crate) struct SetupSeams<P, F> {
    pub(crate) tokens: Arc<AccessTokenCache>,
    pub(crate) probes: Arc<P>,
    pub(crate) flow: Arc<F>,
}

/// The authorization flow the application manages on this platform.
pub(crate) type PlatformFlow = BrowserFlow<NativeTokenSender, SystemBrowser, PlatformCallback>;

/// Build the seams the application manages.
///
/// Construction performs no I/O: the token client is built but no request is
/// sent, and the callback channel opens only when an authorization starts.
///
/// # Errors
///
/// Returns the token-client construction error when the TLS backend cannot be
/// initialised.
pub(crate) fn platform_seams(
    browser: SystemBrowser,
    callback: Arc<PlatformCallback>,
) -> Result<SetupSeams<NativeProbes, PlatformFlow>, ExchangeError> {
    Ok(SetupSeams {
        tokens: Arc::new(AccessTokenCache::new(Arc::new(SystemClock))),
        probes: Arc::new(NativeProbes),
        flow: Arc::new(BrowserFlow {
            registry: Arc::new(FlowRegistry::default()),
            sender: Arc::new(NativeTokenSender::new()?),
            launcher: browser,
            callback,
        }),
    })
}

/// Native provider setup: approval, authorization, verification and session
/// generation behind the four lifecycle commands.
///
/// One provider-store connection is used for every transition, always under a
/// short lock that is released before any `await`, `spawn_blocking`, loopback
/// wait, network call or credential call. The session counter is shared with
/// the request gate, so an activation or a disconnect invalidates the previous
/// generation for both.
pub(crate) struct ProviderLifecycle<P, F> {
    provider: Mutex<SyncProviderStore>,
    secrets: Arc<SecretStore>,
    session: SyncSessionCounter,
    seams: SetupSeams<P, F>,
    /// The setups a cancel can still stop, whatever they are waiting for.
    attempts: SetupAttempts,
    /// Pending addresses this process reserved but whose backend write
    /// outlived the bounded wait, with their owner tokens. Only this process
    /// can prove their writer settled; cleanup promotes them once
    /// `mutation_in_flight` is false. Another process never learns this map and
    /// therefore can never claim the rows.
    deferred: Mutex<HashMap<String, (CredentialAddress, String)>>,
}

impl<P, F> ProviderLifecycle<P, F>
where
    P: ProbeFactory,
    F: AuthorizationFlow,
{
    /// Build the lifecycle from explicit dependencies. Construction performs no
    /// store, credential, network or provider I/O.
    pub(crate) fn new(
        provider: SyncProviderStore,
        secrets: Arc<SecretStore>,
        session: SyncSessionCounter,
        seams: SetupSeams<P, F>,
    ) -> Self {
        Self {
            provider: Mutex::new(provider),
            secrets,
            session,
            seams,
            attempts: SetupAttempts::default(),
            deferred: Mutex::new(HashMap::new()),
        }
    }

    /// Cancel the setup under way, whether it waits for the browser, the token
    /// exchange, the provider or the credential store.
    ///
    /// Idempotent and free of I/O when no setup is running. The attempt is
    /// cancelled before the flow, so a flow that begins in between is stopped by
    /// [`Self::launch_flow`].
    pub(crate) fn cancel(&self) -> bool {
        let attempt = self.attempts.cancel();
        let flow = self.seams.flow.cancel();
        attempt || flow
    }

    /// Approve, authorize and verify one provider, then activate it.
    ///
    /// The attempt's credential address is reserved durably before any external
    /// setup work; invalid input still returns before any store, credential or
    /// network call.
    ///
    /// # Errors
    ///
    /// Returns the first failing gate: the destination or app-key policy, the
    /// credential shape, `secure-storage-error` when no cleanup slot is free,
    /// `authorization-in-progress`, `port-unavailable` and the other flow
    /// codes, `contention`, the authorization and exchange outcomes, the
    /// verification outcome, the secure-storage code of a failed credential
    /// write, or `contention` when another provider already holds the single
    /// active slot.
    pub(crate) async fn connect(&self, input: ConnectInput) -> Result<ProviderSession, SyncError> {
        self.connect_disclosed(input, None).await
    }

    /// Approve, authorize and verify one provider with an optional disclosure.
    ///
    /// The disclosure is validated against the canonical destination before any
    /// credential reservation or external work, so a wrong version, category
    /// tuple or destination activates nothing and leaves no row behind.
    ///
    /// # Errors
    ///
    /// Returns `invalid-destination` when the disclosed destination is not the
    /// canonical folder, `invalid-request` when the version or category tuple is
    /// not the exact disclosure, plus every error of [`Self::connect`].
    pub(crate) async fn connect_disclosed(
        &self,
        input: ConnectInput,
        consent: Option<DisclosureInput>,
    ) -> Result<ProviderSession, SyncError> {
        let attempt = self.attempts.begin();
        match input {
            ConnectInput::Dropbox {
                destination,
                app_key,
            } => {
                self.connect_dropbox(&attempt, &destination, &app_key, consent)
                    .await
            }
            ConnectInput::Webdav {
                destination,
                credential,
            } => {
                self.connect_webdav(&attempt, &destination, &credential, consent)
                    .await
            }
        }
    }

    /// Replace the credential of an approved provider, all or nothing.
    ///
    /// The row is deactivated by CAS first, the new credential is proven in
    /// native memory, and only then is it committed and its fresh address
    /// published by the activation CAS. Every failure before publication
    /// restores the previous verification and active values, so a failed or
    /// cancelled reauthorization keeps the previous credential usable.
    ///
    /// # Errors
    ///
    /// Returns `unapproved` when no row exists for the kind, plus the same
    /// codes as [`Self::connect`].
    pub(crate) async fn reauthorize(
        &self,
        input: ReauthorizeInput,
    ) -> Result<ProviderSession, SyncError> {
        let attempt = self.attempts.begin();
        match input {
            ReauthorizeInput::Dropbox => self.reauthorize_dropbox(&attempt).await,
            ReauthorizeInput::Webdav { credential } => {
                self.reauthorize_webdav(&attempt, &credential).await
            }
        }
    }

    /// Revoke the provider, delete its credential and invalidate the session.
    ///
    /// The pending flow is cancelled first; the revocation CAS retires the
    /// grant address atomically before the row clears it, and only then does
    /// the keyring delete run. A delete failure leaves an inert, tracked orphan
    /// and an already-invalid generation. Library, reading-state and note rows
    /// are owned by other stores and are never touched here.
    ///
    /// # Errors
    ///
    /// Returns `contention` when the revocation loses its compare-and-swap,
    /// `secure-storage-*` when the credential backend fails a delete, and
    /// `storage-error` when the provider row cannot be read or written.
    pub(crate) async fn disconnect(&self, kind: ProviderKind) -> Result<(), SyncError> {
        // Observe the row and its reservation state *before* cancelling: a
        // cancelled setup is released by the cancellation and may abandon its
        // pending reservation before this call revokes. A reservation that is
        // still pending belongs to that writer, so revocation clears the
        // pointer without claiming its deletion; a published grant is retired
        // here as before.
        let observed = match self.current_row(kind) {
            Ok(observed) => observed,
            Err(error) => {
                // A row that cannot be read still has a pending authorization
                // to resolve; nothing is revoked.
                self.seams.flow.cancel();
                return Err(error);
            }
        };
        let unpublished = observed
            .as_ref()
            .and_then(|row| row.grant_id.as_deref())
            .is_some_and(|grant| self.cleanup_eligible(grant) == Some(false));
        // Resolve the pending authorization so it never completes against the
        // state this call revokes. A continuation that already left the wait is
        // defeated by the revision advance below, never by this cancel.
        self.seams.flow.cancel();
        let mut retired_grant = None;
        let mut retire_legacy = observed.is_none();
        if let Some(row) = &observed {
            retired_grant = row.grant_id.clone();
            retire_legacy = row.grant_id.is_none();
            if unpublished {
                self.revoke_unpublished(row)?;
            } else {
                self.revoke(row)?;
            }
        }
        // Revocation and generation advance precede the delete: a failing
        // keyring delete must not leave a generation that still authorises the
        // credential it failed to remove.
        self.session.advance();
        if let Some(grant) = retired_grant.as_deref() {
            self.seams.tokens.clear(grant);
        }
        let mut failure = None;
        if let Some(grant) = retired_grant {
            if let Some(address) = CredentialAddress::new(provider_key(kind), &grant) {
                if !self.retire_address(&address).await {
                    // A pending reservation remains owned by a writer that may
                    // still settle; it is tracked, not deleted. A missing row
                    // means the owner abandoned before any write (or a prior
                    // cleanup removed it). Only an eligible row whose delete
                    // failed is reported as a secure-storage failure.
                    match self.cleanup_eligible(&grant) {
                        // Pending: an owner that may still write is responsible
                        // for promotion/deletion. Missing: the reservation was
                        // abandoned before any write or already cleaned, so no
                        // credential remains to delete.
                        Some(false) | None => {}
                        Some(true) => {
                            failure = Some(SyncError::new(SyncErrorCode::SecureStorageError));
                        }
                    }
                }
            }
        }
        // The legacy provider-wide entry is retired only here and only for a
        // row that never received a grant address.
        if retire_legacy {
            if !matches!(self.delete_legacy(kind).await, SecretOutcome::Deleted) {
                failure.get_or_insert(SyncError::new(SyncErrorCode::SecureStorageError));
            }
        }
        let _ = self.cleanup_retired().await;
        match failure {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Retry deletion of every retired address whose backend mutation has
    /// settled. Performs no provider traffic and never reactivates a row.
    ///
    /// Failures keep their bookkeeping; an address with a late mutation still
    /// in flight is skipped until it settles.
    pub(crate) async fn cleanup_retired(&self) -> usize {
        let mut removed = 0;
        // First, owner-settled reservations whose writer outlived the bounded
        // wait. Only this process knows their owner tokens; promotion succeeds
        // only after `mutation_in_flight` is false, so no future write can race
        // the delete.
        let deferred = self
            .deferred
            .lock()
            .map(|deferred| deferred.clone())
            .unwrap_or_default();
        for (id, (address, owner)) in deferred {
            if self.secrets.mutation_in_flight(&address) {
                continue;
            }
            let _ = self.promote_address(&address, &owner);
            if self.retire_address(&address).await {
                self.forget_deferred(&id);
                removed += 1;
            } else if self.cleanup_eligible(&id).is_none() {
                // The row was already claimed/removed; nothing is left to own.
                self.forget_deferred(&id);
            }
        }

        let entries = {
            let mut guard = match self.provider.lock() {
                Ok(guard) => guard,
                Err(_) => return removed,
            };
            // The SQL selects only cleanup-eligible rows; a pending
            // reservation owned by any connection is invisible here.
            guard.retired_credentials().unwrap_or_default()
        };
        for (id, kind) in entries {
            let Some(address) = CredentialAddress::new(provider_key(kind), &id) else {
                continue;
            };
            if self.retire_address(&address).await {
                removed += 1;
            }
        }
        removed
    }

    async fn connect_dropbox(
        &self,
        attempt: &SetupAttempt,
        destination: &str,
        app_key: &str,
        consent: Option<DisclosureInput>,
    ) -> Result<ProviderSession, SyncError> {
        let canonical = validate_destination(ProviderKind::Dropbox, destination)?;
        validate_app_key(app_key)?;
        // The disclosure is checked before the durable reservation, so invalid
        // input performs no store or credential work.
        let consent = consent
            .map(|input| validate_disclosure(input, &canonical))
            .transpose()?;
        let (address, owner) = self.reserve_address(ProviderKind::Dropbox)?;
        // The flow registry slot is the single-pending-flow gate, so it is
        // taken before the approval CAS: a second setup is then rejected before
        // it can overwrite the row the pending flow is about to activate
        // (EC-09), and the first flow still completes.
        let pending = match self.begin_flow(app_key) {
            Ok(pending) => pending,
            Err(error) => {
                self.abandon_address(&address, &owner);
                return Err(error);
            }
        };
        // Every early return below drops `pending`, which releases the slot and
        // the listener; no browser has been opened by then.
        let observed = match self.current_row(ProviderKind::Dropbox) {
            Ok(observed) => observed,
            Err(error) => {
                self.abandon_address(&address, &owner);
                return Err(error);
            }
        };
        let previous_grant = observed.as_ref().and_then(|row| row.grant_id.clone());
        let approved = match self.approve_grant(
            ProviderKind::Dropbox,
            &canonical,
            Some(app_key),
            &address,
            consent.as_ref(),
            observed.as_ref(),
        ) {
            Ok(approved) => approved,
            Err(error) => {
                self.abandon_address(&address, &owner);
                return Err(error);
            }
        };
        // The browser opens only now: the approval row exists and this attempt
        // owns it, so the user is never sent to authorize a setup that already
        // failed locally.
        if let Err(error) = self.launch_flow(attempt, &pending) {
            self.abandon_address(&address, &owner);
            return Err(error);
        }
        let response = match self.complete_flow(pending).await {
            Ok(response) => response,
            Err(error) => {
                // No credential mutation has run yet.
                self.abandon_address(&address, &owner);
                return Err(error);
            }
        };

        // The probe authenticates with the short-lived access token, which the
        // token layer supplies in the Dropbox credential slot and which never
        // leaves native memory.
        let access = SecretCredential::DropboxRefreshToken(response.access_token().to_owned());
        if let Err(error) = self
            .probe(attempt, ProviderKind::Dropbox, &canonical, &access)
            .await
        {
            self.note_refusal(&approved, &error);
            self.abandon_address(&address, &owner);
            return Err(error);
        }
        let outcome = self
            .store_secret(
                &address,
                SecretCredential::DropboxRefreshToken(response.refresh_token().to_owned()),
            )
            .await;
        if outcome != SecretOutcome::Stored {
            let _persisted = self.record_failure(&approved);
            self.handle_failed_store(&address, &owner, &outcome);
            return Err(secret_error(outcome));
        }
        let session = match attempt
            .settle()
            .and_then(|()| self.activate(&approved, address.id()))
        {
            Ok(session) => session,
            Err(error) => {
                let _retired = self.promote_and_retire(&address, &owner).await;
                return Err(error);
            }
        };
        self.adopted(&address, observed.as_ref(), ProviderKind::Dropbox)
            .await;
        // The exchanged token is the first live token for this grant. Clear the
        // previous grant's slot and seed only after the row is revalidated under
        // the provider lock, so a stale lifecycle cannot install a token for a
        // replaced grant.
        if let Some(old) = previous_grant {
            self.seams.tokens.clear(&old);
        }
        let _seeded = self.seed_token(ProviderKind::Dropbox, address.id(), &response);
        Ok(ProviderSession {
            kind: ProviderKind::Dropbox,
            session,
            destination: canonical,
        })
    }

    async fn connect_webdav(
        &self,
        attempt: &SetupAttempt,
        destination: &str,
        credential: &WebdavCredential,
        consent: Option<DisclosureInput>,
    ) -> Result<ProviderSession, SyncError> {
        let canonical = validate_destination(ProviderKind::Webdav, destination)?;
        let transient = webdav_credential(credential)?;
        // The disclosure is checked before the durable reservation, so invalid
        // input performs no store or external work.
        let consent = consent
            .map(|input| validate_disclosure(input, &canonical))
            .transpose()?;
        // WebDAV opens no browser, but it checks the same registry gate so a
        // connect of either kind is refused while one flow is pending (EC-09).
        if self.seams.flow.is_pending() {
            return Err(SyncError::new(SyncErrorCode::AuthorizationInProgress));
        }
        let (address, owner) = self.reserve_address(ProviderKind::Webdav)?;
        let observed = match self.current_row(ProviderKind::Webdav) {
            Ok(observed) => observed,
            Err(error) => {
                self.abandon_address(&address, &owner);
                return Err(error);
            }
        };
        // Setup ownership is reserved before the folder check, the first
        // external provider call of this flow.
        let approved = match self.approve_grant(
            ProviderKind::Webdav,
            &canonical,
            None,
            &address,
            consent.as_ref(),
            observed.as_ref(),
        ) {
            Ok(approved) => approved,
            Err(error) => {
                self.abandon_address(&address, &owner);
                return Err(error);
            }
        };
        if let Err(error) = self.check_folder(attempt, &canonical, &transient).await {
            self.note_refusal(&approved, &error);
            self.abandon_address(&address, &owner);
            return Err(error);
        }
        let outcome = self.store_secret(&address, transient.clone()).await;
        if outcome != SecretOutcome::Stored {
            let _persisted = self.record_failure(&approved);
            self.handle_failed_store(&address, &owner, &outcome);
            return Err(secret_error(outcome));
        }
        if let Err(error) = self
            .probe(attempt, ProviderKind::Webdav, &canonical, &transient)
            .await
        {
            self.note_refusal(&approved, &error);
            // The setup can never use this credential, so it is promoted and
            // removed once its write has settled; a bounded timeout keeps the
            // pending reservation and is not claimable by unrelated cleanup.
            let _retired = self.promote_and_retire(&address, &owner).await;
            return Err(error);
        }
        let session = match attempt
            .settle()
            .and_then(|()| self.activate(&approved, address.id()))
        {
            Ok(session) => session,
            Err(error) => {
                let _retired = self.promote_and_retire(&address, &owner).await;
                return Err(error);
            }
        };
        self.adopted(&address, observed.as_ref(), ProviderKind::Webdav)
            .await;
        Ok(ProviderSession {
            kind: ProviderKind::Webdav,
            session,
            destination: canonical,
        })
    }

    async fn reauthorize_dropbox(
        &self,
        attempt: &SetupAttempt,
    ) -> Result<ProviderSession, SyncError> {
        let previous = self.expect_row(ProviderKind::Dropbox)?;
        let app_key = previous.app_key.clone().ok_or_else(unapproved)?;
        validate_app_key(&app_key)?;
        let canonical = validate_destination(ProviderKind::Dropbox, &previous.destination)?;

        let (address, owner) = self.reserve_address(ProviderKind::Dropbox)?;
        let pending = match self.begin_flow(&app_key) {
            Ok(pending) => pending,
            Err(error) => {
                self.abandon_address(&address, &owner);
                return Err(error);
            }
        };
        let current = match self.deactivate(&previous) {
            Ok(current) => current,
            Err(error) => {
                self.abandon_address(&address, &owner);
                return Err(error);
            }
        };
        if let Err(error) = self.launch_flow(attempt, &pending) {
            self.abandon_address(&address, &owner);
            return Err(self.compensated(&previous, &current, error));
        }
        let response = match self.complete_flow(pending).await {
            Ok(response) => response,
            Err(error) => {
                self.abandon_address(&address, &owner);
                return Err(self.compensated(&previous, &current, error));
            }
        };
        let access = SecretCredential::DropboxRefreshToken(response.access_token().to_owned());
        if let Err(error) = self
            .probe(attempt, ProviderKind::Dropbox, &canonical, &access)
            .await
        {
            self.abandon_address(&address, &owner);
            return Err(self.compensated(&previous, &current, error));
        }
        let outcome = self
            .store_secret(
                &address,
                SecretCredential::DropboxRefreshToken(response.refresh_token().to_owned()),
            )
            .await;
        if outcome != SecretOutcome::Stored {
            self.handle_failed_store(&address, &owner, &outcome);
            return Err(self.compensated(&previous, &current, secret_error(outcome)));
        }
        let session = match attempt
            .settle()
            .and_then(|()| self.activate_replacement(&current, address.id()))
        {
            Ok(session) => session,
            Err(error) => {
                let _retired = self.promote_and_retire(&address, &owner).await;
                return Err(self.compensated(&previous, &current, error));
            }
        };
        self.adopted(&address, Some(&previous), ProviderKind::Dropbox)
            .await;
        // A credential change must never reuse a token minted for the previous
        // grant. Clearing is keyed to the old grant, and seeding revalidates
        // the new grant under the provider lock.
        if let Some(old) = previous.grant_id.as_deref() {
            self.seams.tokens.clear(old);
        }
        let _seeded = self.seed_token(ProviderKind::Dropbox, address.id(), &response);
        Ok(ProviderSession {
            kind: ProviderKind::Dropbox,
            session,
            destination: canonical,
        })
    }

    async fn reauthorize_webdav(
        &self,
        attempt: &SetupAttempt,
        credential: &WebdavCredential,
    ) -> Result<ProviderSession, SyncError> {
        let previous = self.expect_row(ProviderKind::Webdav)?;
        let canonical = validate_destination(ProviderKind::Webdav, &previous.destination)?;
        let transient = webdav_credential(credential)?;
        if self.seams.flow.is_pending() {
            return Err(SyncError::new(SyncErrorCode::AuthorizationInProgress));
        }

        let (address, owner) = self.reserve_address(ProviderKind::Webdav)?;
        let current = match self.deactivate(&previous) {
            Ok(current) => current,
            Err(error) => {
                self.abandon_address(&address, &owner);
                return Err(error);
            }
        };
        if let Err(error) = self.check_folder(attempt, &canonical, &transient).await {
            self.abandon_address(&address, &owner);
            return Err(self.compensated(&previous, &current, error));
        }
        if let Err(error) = self
            .probe(attempt, ProviderKind::Webdav, &canonical, &transient)
            .await
        {
            self.abandon_address(&address, &owner);
            return Err(self.compensated(&previous, &current, error));
        }
        let outcome = self.store_secret(&address, transient).await;
        if outcome != SecretOutcome::Stored {
            self.handle_failed_store(&address, &owner, &outcome);
            return Err(self.compensated(&previous, &current, secret_error(outcome)));
        }
        let session = match attempt
            .settle()
            .and_then(|()| self.activate_replacement(&current, address.id()))
        {
            Ok(session) => session,
            Err(error) => {
                let _retired = self.promote_and_retire(&address, &owner).await;
                return Err(self.compensated(&previous, &current, error));
            }
        };
        self.adopted(&address, Some(&previous), ProviderKind::Webdav)
            .await;
        Ok(ProviderSession {
            kind: ProviderKind::Webdav,
            session,
            destination: canonical,
        })
    }

    /// Restore the pre-reauthorize row pair after a failed attempt and hand back
    /// the original error.
    ///
    /// The restore is best effort by design: the attempt already failed, the
    /// row is inactive and unverified, and a second storage failure can only
    /// leave the provider disabled rather than grant access.
    fn compensated(
        &self,
        previous: &SyncProviderRow,
        current: &SyncProviderRow,
        error: SyncError,
    ) -> SyncError {
        let _restored = self.restore(previous, current);
        error
    }

    /// Take the registry slot and bind the listener; the browser stays closed.
    /// The slot is held until the returned handle is waited on or dropped.
    ///
    /// The slot is the single-pending-flow gate, so callers take it before
    /// their own durable writes and call [`Self::launch_flow`] only after those
    /// writes succeeded. The bounded 300 s callback wait and the exchange run on
    /// the blocking pool in [`Self::complete_flow`].
    fn begin_flow(&self, app_key: &str) -> Result<F::Pending, SyncError> {
        self.seams.flow.begin(app_key).map_err(begin_error)
    }

    /// Open the browser for a flow `begin_flow` returned, unless the user has
    /// cancelled the setup meanwhile. On failure the caller drops `pending`,
    /// which releases the slot and the listener.
    fn launch_flow(&self, attempt: &SetupAttempt, pending: &F::Pending) -> Result<(), SyncError> {
        attempt.check()?;
        self.seams.flow.launch(pending).map_err(begin_error)
    }

    /// Wait for the single callback on the blocking pool and map its outcome.
    async fn complete_flow(&self, pending: F::Pending) -> Result<TokenResponse, SyncError> {
        let outcome = tauri::async_runtime::spawn_blocking(move || pending.wait())
            .await
            .map_err(|_| SyncError::new(SyncErrorCode::ProviderRequestFailed))?;
        match outcome {
            AuthOutcome::Completed(Ok(response)) => Ok(response),
            AuthOutcome::Completed(Err(error)) => Err(exchange_error(error)),
            AuthOutcome::Denied => Err(SyncError::new(SyncErrorCode::AuthorizationDenied)),
            AuthOutcome::Cancelled => Err(SyncError::new(SyncErrorCode::Cancelled)),
            AuthOutcome::TimedOut => Err(SyncError::new(SyncErrorCode::TimedOut)),
        }
    }

    /// Run the authenticated folder check with the transient credential.
    async fn check_folder(
        &self,
        attempt: &SetupAttempt,
        destination: &str,
        credential: &SecretCredential,
    ) -> Result<(), SyncError> {
        let sender = self.seams.probes.sender(ProviderKind::Webdav, credential)?;
        let destination = destination.to_owned();
        attempt
            .wait_for(async move { check_folder_with(&destination, &sender).await })
            .await
    }

    /// Run the conditional-semantics probe with the credential in memory.
    async fn probe(
        &self,
        attempt: &SetupAttempt,
        kind: ProviderKind,
        destination: &str,
        credential: &SecretCredential,
    ) -> Result<(), SyncError> {
        let sender = self.seams.probes.sender(kind, credential)?;
        let destination = destination.to_owned();
        attempt
            .wait_for(async move {
                probe_with(kind, &destination, &sender, Instant::now, |entropy| {
                    getrandom::fill(entropy).map_err(|_| ProbeEntropyError)
                })
                .await
            })
            .await
    }

    /// One short provider-store read; the guard is released before returning.
    fn current_row(&self, kind: ProviderKind) -> Result<Option<SyncProviderRow>, SyncError> {
        let guard = self.provider.lock().map_err(|_| storage_error())?;
        let rows = guard.snapshot().map_err(|_| storage_error())?;
        Ok(rows.into_iter().find(|row| row.kind == kind))
    }

    fn expect_row(&self, kind: ProviderKind) -> Result<SyncProviderRow, SyncError> {
        self.current_row(kind)?.ok_or_else(unapproved)
    }

    /// Compare-and-swap the approval to `unverified, inactive` with the
    /// reserved address, returning the exact row this attempt now owns.
    ///
    /// The row comes from the approval transaction itself, so a disconnect or a
    /// competing setup that runs immediately afterwards cannot be adopted as
    /// this attempt's row. Replacing an owned row retires its previous address
    /// in the same transaction.
    fn approve_grant(
        &self,
        kind: ProviderKind,
        destination: &str,
        app_key: Option<&str>,
        address: &CredentialAddress,
        consent: Option<&DisclosureConsent>,
        observed: Option<&SyncProviderRow>,
    ) -> Result<SyncProviderRow, SyncError> {
        let approved = {
            let mut guard = self.provider.lock().map_err(|_| storage_error())?;
            guard
                .approve_grant_disclosed_owned(
                    kind,
                    destination,
                    app_key,
                    address.id(),
                    consent,
                    observed,
                )
                .map_err(|_| storage_error())?
        };
        approved.ok_or_else(contention)
    }

    /// Reserve the next attempt revision for a credential replacement while
    /// keeping the grant, consent and completion until the replacement wins.
    ///
    /// This is the transition `reauthorize` uses before any external work;
    /// [`Self::revoke`] is the destructive disconnect. The returned row carries
    /// the revision this attempt reserved, never a newer row read afterwards.
    fn deactivate(&self, expected: &SyncProviderRow) -> Result<SyncProviderRow, SyncError> {
        let deactivated = {
            let mut guard = self.provider.lock().map_err(|_| storage_error())?;
            guard
                .deactivate_owned(expected)
                .map_err(|_| storage_error())?
        };
        deactivated.ok_or_else(contention)
    }

    /// Publish `grant_id` by activating the row and return the new generation.
    ///
    /// The activation transaction also removes the address's reservation, so
    /// the credential becomes authoritative and no longer cleanup-eligible in
    /// the same commit.
    fn activate(&self, expected: &SyncProviderRow, grant_id: &str) -> Result<u64, SyncError> {
        let activated = {
            let mut guard = self.provider.lock().map_err(|_| storage_error())?;
            guard.activate_grant_owned(expected, grant_id)
        };
        self.committed(activated)
    }

    /// Publish a replacement credential, rotating the configuration identity.
    ///
    /// The consent recorded for the unchanged destination survives; the new
    /// configuration starts without a completion, so no success is inherited
    /// from the replaced grant.
    fn activate_replacement(
        &self,
        expected: &SyncProviderRow,
        grant_id: &str,
    ) -> Result<u64, SyncError> {
        let activated = {
            let mut guard = self.provider.lock().map_err(|_| storage_error())?;
            guard.activate_replacement_owned(expected, grant_id)
        };
        self.committed(activated)
    }

    /// Map one activation transaction to its session generation.
    fn committed(
        &self,
        activated: rusqlite::Result<Option<SyncProviderRow>>,
    ) -> Result<u64, SyncError> {
        match activated {
            Ok(Some(_)) => Ok(self.session.advance()),
            Ok(None) => Err(contention()),
            Err(error) if is_constraint_violation(&error) => Err(contention()),
            Err(_) => Err(storage_error()),
        }
    }

    /// Seed the shared access-token cache only while `grant_id` is still the
    /// active, verified row for `kind`.
    ///
    /// The provider lock is held for the read and the cache insert, and no
    /// await occurs in between. This makes the ownership check and the seeding
    /// one native critical section: a lifecycle whose grant was replaced or
    /// revoked cannot install an obsolete token, even if its SQLite transition
    /// and completion overlap. Lock order is provider-store then cache; no path
    /// takes the cache lock and then the store lock.
    fn seed_token(&self, kind: ProviderKind, grant_id: &str, response: &TokenResponse) -> bool {
        let guard = match self.provider.lock() {
            Ok(guard) => guard,
            Err(_) => return false,
        };
        let rows = match guard.snapshot() {
            Ok(rows) => rows,
            Err(_) => return false,
        };
        let current = rows
            .into_iter()
            .find(|row| row.kind == kind)
            .is_some_and(|row| {
                row.active
                    && row.verification == Verification::Verified
                    && row.grant_id.as_deref() == Some(grant_id)
            });
        if current {
            self.seams.tokens.seed(grant_id, response);
        }
        current
    }

    /// Persist that the provider refused the setup. A cancelled one was not
    /// refused: its row stays unverified and inactive, as approved.
    fn note_refusal(&self, expected: &SyncProviderRow, error: &SyncError) {
        if error.code != SyncErrorCode::Cancelled {
            let _persisted = self.record_failure(expected);
        }
    }

    /// Persist `failed, inactive` in one transaction. The session generation is
    /// untouched: a failed verification issues no session.
    fn record_failure(&self, expected: &SyncProviderRow) -> Result<(), SyncError> {
        let mut guard = self.provider.lock().map_err(|_| storage_error())?;
        cas_outcome(guard.record_verification_failure(expected))
    }

    /// Compare-and-swap the row back to its pre-reauthorize pair, without
    /// touching the session generation.
    fn restore(
        &self,
        previous: &SyncProviderRow,
        current: &SyncProviderRow,
    ) -> Result<(), SyncError> {
        let mut guard = self.provider.lock().map_err(|_| storage_error())?;
        match previous.verification {
            Verification::Verified => cas_outcome(guard.record_verification_success(current)),
            Verification::Failed => cas_outcome(guard.record_verification_failure(current)),
            // Approval and deactivation already leave an unverified row in the
            // same state it had before, so there is nothing to restore.
            Verification::Unverified => Ok(()),
        }
    }

    /// Compare-and-swap the row to `unverified, inactive`, retiring its grant
    /// address atomically.
    fn revoke(&self, expected: &SyncProviderRow) -> Result<(), SyncError> {
        self.revoke_with(expected, true)
    }

    /// Revoke a configuration whose grant is a still-pending reservation: the
    /// pointer is cleared, but the address is left for its writer to settle.
    fn revoke_unpublished(&self, expected: &SyncProviderRow) -> Result<(), SyncError> {
        self.revoke_with(expected, false)
    }

    fn revoke_with(&self, expected: &SyncProviderRow, retire_grant: bool) -> Result<(), SyncError> {
        let revoked = {
            let mut guard = self.provider.lock().map_err(|_| storage_error())?;
            if retire_grant {
                guard.revoke_owned(expected)
            } else {
                guard.revoke_unpublished_owned(expected)
            }
        };
        match revoked {
            Ok(Some(_)) => Ok(()),
            Ok(None) => Err(contention()),
            Err(error) if is_constraint_violation(&error) => Err(contention()),
            Err(_) => Err(storage_error()),
        }
    }

    /// Reserve a fresh address and owner token durably before any backend
    /// mutation.
    ///
    /// A library at the pending/retired bound refuses the setup here, before an
    /// approval can replace an existing configuration.
    fn reserve_address(
        &self,
        kind: ProviderKind,
    ) -> Result<(CredentialAddress, String), SyncError> {
        let (id, owner) = {
            let mut guard = self.provider.lock().map_err(|_| storage_error())?;
            let id = guard.allocate_grant_id().map_err(|_| storage_error())?;
            let owner = guard.allocate_grant_id().map_err(|_| storage_error())?;
            if !guard
                .reserve_credential(kind, &id, &owner)
                .map_err(|_| storage_error())?
            {
                return Err(SyncError::new(SyncErrorCode::SecureStorageError));
            }
            (id, owner)
        };
        let address = CredentialAddress::new(provider_key(kind), &id).ok_or_else(storage_error)?;
        Ok((address, owner))
    }

    /// Forget a pending address that never reached the backend.
    fn abandon_address(&self, address: &CredentialAddress, owner: &str) {
        if let Ok(mut guard) = self.provider.lock() {
            let _ = guard.abandon_pending_credential(address.id(), owner);
        }
        self.forget_deferred(address.id());
    }

    /// Keep or drop a reservation after a non-successful store.
    ///
    /// A definite refusal (`Unavailable`, `Denied`, `Malformed`) performed no
    /// write, so the pending row can go. Every other failure — in particular
    /// [`SecretOutcome::BackendFailure`], which the port also reports when the
    /// bounded wait expires — may still have written the credential, even when
    /// `mutation_in_flight` is already false because the backend call settled
    /// between the timeout and this check. Such an address stays pending and
    /// non-cleanable: this process remembers the reservation and its owner
    /// token, and a later cleanup promotes it only after the backend call has
    /// actually settled. Deleting a never-written address during that cleanup
    /// is a harmless no-op; abandoning a written one would orphan its
    /// credential forever. Another process can never promote the row because it
    /// does not know the token.
    fn handle_failed_store(
        &self,
        address: &CredentialAddress,
        owner: &str,
        outcome: &SecretOutcome,
    ) {
        let definite_refusal = matches!(
            *outcome,
            SecretOutcome::Unavailable | SecretOutcome::Denied | SecretOutcome::Malformed
        );
        if definite_refusal {
            self.abandon_address(address, owner);
        } else if let Ok(mut deferred) = self.deferred.lock() {
            deferred.insert(address.id().to_owned(), (address.clone(), owner.to_owned()));
        }
    }

    /// Finish a successful adoption: the activation transaction already
    /// removed the reservation and retired the previous grant. Delete that
    /// previous credential and any legacy provider-wide entry.
    async fn adopted(
        &self,
        address: &CredentialAddress,
        observed: Option<&SyncProviderRow>,
        kind: ProviderKind,
    ) {
        match observed.and_then(|row| row.grant_id.as_deref()) {
            Some(previous) if previous != address.id() => {
                if let Some(old) = CredentialAddress::new(provider_key(kind), previous) {
                    let _ = self.retire_address(&old).await;
                }
            }
            None => {
                // No previous grant: the row was written before address
                // isolation, so its provider-wide entry is legacy.
                if observed.is_some() {
                    let _ = self.delete_legacy(kind).await;
                }
            }
            _ => {}
        }
    }

    /// Promote an owned address to cleanup-eligible, then delete it. Used after
    /// a credential was written but could not be published.
    async fn promote_and_retire(&self, address: &CredentialAddress, owner: &str) -> bool {
        let promoted = self.promote_address(address, owner);
        let retired = self.retire_address(address).await;
        if retired {
            self.forget_deferred(address.id());
        }
        promoted || retired
    }

    fn promote_address(&self, address: &CredentialAddress, owner: &str) -> bool {
        if let Ok(mut guard) = self.provider.lock() {
            return guard
                .promote_credential(address.id(), owner)
                .unwrap_or(false);
        }
        false
    }

    fn forget_deferred(&self, id: &str) {
        if let Ok(mut deferred) = self.deferred.lock() {
            deferred.remove(id);
        }
    }

    fn cleanup_eligible(&self, id: &str) -> Option<bool> {
        if let Ok(mut guard) = self.provider.lock() {
            return guard.credential_state(id).ok().flatten();
        }
        None
    }

    fn release_retired(&self, id: &str) {
        if let Ok(mut guard) = self.provider.lock() {
            let _ = guard.release_retired_credential(id);
        }
    }

    /// Delete a cleanup-eligible address once its backend mutation has settled,
    /// then forget the bookkeeping. A pending row, or an address with no ledger
    /// row, is never deleted here: positive eligibility or owner settlement is
    /// required first, so no future writer can be racing the delete.
    async fn retire_address(&self, address: &CredentialAddress) -> bool {
        if self.secrets.mutation_in_flight(address) {
            return false;
        }
        if self.cleanup_eligible(address.id()) != Some(true) {
            return false;
        }
        match self.delete_secret(address).await {
            SecretOutcome::Deleted => {
                self.release_retired(address.id());
                true
            }
            _ => false,
        }
    }

    /// Commit one credential on the blocking pool, with no store guard held.
    async fn store_secret(
        &self,
        address: &CredentialAddress,
        credential: SecretCredential,
    ) -> SecretOutcome {
        let secrets = Arc::clone(&self.secrets);
        let address = address.clone();
        tauri::async_runtime::spawn_blocking(move || secrets.store(&address, &credential))
            .await
            .unwrap_or(SecretOutcome::BackendFailure)
    }

    /// Delete one credential on the blocking pool. An absent entry is success.
    async fn delete_secret(&self, address: &CredentialAddress) -> SecretOutcome {
        let secrets = Arc::clone(&self.secrets);
        let address = address.clone();
        tauri::async_runtime::spawn_blocking(move || secrets.delete(&address))
            .await
            .unwrap_or(SecretOutcome::BackendFailure)
    }

    /// Delete the legacy provider-wide entry during retirement.
    async fn delete_legacy(&self, kind: ProviderKind) -> SecretOutcome {
        let secrets = Arc::clone(&self.secrets);
        let key = provider_key(kind);
        tauri::async_runtime::spawn_blocking(move || secrets.delete(key))
            .await
            .unwrap_or(SecretOutcome::BackendFailure)
    }
}

/// Map a credential-port outcome that did not complete its operation.
///
/// `Unavailable` and `Denied` keep their distinct codes so the panel can act on
/// them; a malformed envelope, a backend failure or a success variant that
/// reaches this helper all fail closed as `secure-storage-error`.
fn secret_error(outcome: SecretOutcome) -> SyncError {
    match outcome {
        SecretOutcome::Unavailable => SyncError::new(SyncErrorCode::SecureStorageUnavailable),
        SecretOutcome::Denied => SyncError::new(SyncErrorCode::SecureStorageDenied),
        SecretOutcome::Stored
        | SecretOutcome::Deleted
        | SecretOutcome::Loaded(_)
        | SecretOutcome::Absent
        | SecretOutcome::BackendFailure
        | SecretOutcome::Malformed => SyncError::new(SyncErrorCode::SecureStorageError),
    }
}

fn contention() -> SyncError {
    SyncError::new(SyncErrorCode::Contention)
}

fn unapproved() -> SyncError {
    SyncError::new(SyncErrorCode::Unapproved)
}

/// Map one compare-and-swap result.
///
/// A lost compare-and-swap and the single-active index violation both mean the
/// transition wrote nothing, so both report `contention`; any other SQLite
/// failure is `storage-error` and has already been rolled back.
fn cas_outcome(result: rusqlite::Result<bool>) -> Result<(), SyncError> {
    match result {
        Ok(true) => Ok(()),
        Ok(false) => Err(contention()),
        Err(error) if is_constraint_violation(&error) => Err(contention()),
        Err(_) => Err(storage_error()),
    }
}

fn is_constraint_violation(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(failure, _)
            if failure.code == rusqlite::ErrorCode::ConstraintViolation
    )
}

/// Map a refused flow start to its typed code.
fn begin_error(error: BeginError) -> SyncError {
    let code = match error {
        BeginError::AuthorizationInProgress => SyncErrorCode::AuthorizationInProgress,
        BeginError::PortUnavailable => SyncErrorCode::PortUnavailable,
        // The closed taxonomy has no separate launch-failure code; a flow the
        // browser never received cannot complete, so it reports the denial.
        BeginError::LaunchFailed => SyncErrorCode::AuthorizationDenied,
        BeginError::Entropy => SyncErrorCode::ProviderRequestFailed,
    };
    SyncError::new(code)
}

/// Map one bounded exchange rejection to the connect taxonomy.
fn exchange_error(error: ExchangeError) -> SyncError {
    let code = match error {
        ExchangeError::ReauthorizationRequired => SyncErrorCode::ReauthorizationRequired,
        ExchangeError::Redirected
        | ExchangeError::NonHttpsEndpoint
        | ExchangeError::ReplyTooLarge
        | ExchangeError::Malformed
        | ExchangeError::UnexpectedStatus
        | ExchangeError::Transport => SyncErrorCode::ProviderRequestFailed,
    };
    SyncError::new(code)
}

/// Validate the non-secret Dropbox app key a connect supplies.
fn validate_app_key(app_key: &str) -> Result<(), SyncError> {
    let valid = !app_key.is_empty()
        && app_key.chars().count() <= MAX_APP_KEY
        && !app_key.chars().any(char::is_control)
        && app_key == app_key.trim();
    if valid {
        Ok(())
    } else {
        Err(SyncError::new(SyncErrorCode::InvalidAppKey))
    }
}

/// Validate the transient WebDAV credential at the IPC boundary and convert it
/// to the credential the port and the probe consume.
///
/// The rules mirror `validateWebdavCredential` in `src/lib/sync/settings.ts` and
/// the scheme rules of `authorization_header`: a Basic user name is non-empty
/// and contains no colon, a password may be empty, and no field carries a
/// control character or surrounding whitespace.
fn webdav_credential(input: &WebdavCredential) -> Result<SecretCredential, SyncError> {
    let credential = match input {
        WebdavCredential::Basic { username, password }
            if usable_field(username)
                && !username.is_empty()
                && !username.contains(':')
                && usable_field(password) =>
        {
            SecretCredential::WebdavBasic {
                username: username.clone(),
                password: password.clone(),
            }
        }
        WebdavCredential::Bearer { token } if usable_field(token) && !token.is_empty() => {
            SecretCredential::WebdavBearer(token.clone())
        }
        _ => return Err(SyncError::new(SyncErrorCode::InvalidCredential)),
    };
    Ok(credential)
}

fn usable_field(value: &str) -> bool {
    value.chars().count() <= MAX_CREDENTIAL
        && !value.chars().any(char::is_control)
        && value == value.trim()
}

/// Answer the credential-free settings snapshot on the blocking pool: both the
/// provider read and the credential-presence probe block.
async fn current_snapshot(
    settings: Arc<SyncSettingsState>,
) -> Result<SyncSettingsSnapshot, SyncError> {
    tauri::async_runtime::spawn_blocking(move || settings.snapshot())
        .await
        .map_err(|_| storage_error())?
}

/// The lifecycle the application manages.
pub(crate) type NativeLifecycle = ProviderLifecycle<NativeProbes, PlatformFlow>;

/// Cancel the provider setup under way, whatever it is waiting for.
#[tauri::command]
pub(crate) fn cancel_sync_connect(state: tauri::State<'_, Arc<NativeLifecycle>>) -> CancelOutcome {
    CancelOutcome {
        cancelled: state.cancel(),
    }
}

/// Approve, authorize, verify and activate one provider.
///
/// The optional disclosure is validated before any setup work; omitting it
/// keeps the legacy invoke shape but records no foreground publication
/// approval. The command keeps the established `{input: …}` invoke envelope:
/// the argument is named `input`, and the optional `consent` field travels
/// inside that same object.
#[tauri::command]
pub(crate) async fn connect_sync_provider(
    state: tauri::State<'_, Arc<NativeLifecycle>>,
    input: ConnectRequest,
) -> Result<ProviderSession, SyncError> {
    let lifecycle = Arc::clone(state.inner());
    let (input, consent) = input.into_parts();
    lifecycle.connect_disclosed(input, consent).await
}

/// Replace the credential of the approved provider without committing anything
/// unless authorization and verification both succeed.
#[tauri::command]
pub(crate) async fn reauthorize_sync_provider(
    state: tauri::State<'_, Arc<NativeLifecycle>>,
    input: ReauthorizeInput,
) -> Result<ProviderSession, SyncError> {
    let lifecycle = Arc::clone(state.inner());
    lifecycle.reauthorize(input).await
}

/// Revoke the provider and return the credential-free settings snapshot.
#[tauri::command]
pub(crate) async fn disconnect_sync_provider(
    state: tauri::State<'_, Arc<NativeLifecycle>>,
    settings: tauri::State<'_, Arc<SyncSettingsState>>,
    kind: ProviderKind,
) -> Result<SyncSettingsSnapshot, SyncError> {
    let lifecycle = Arc::clone(state.inner());
    lifecycle.disconnect(kind).await?;
    current_snapshot(Arc::clone(settings.inner())).await
}

#[cfg(test)]
pub(crate) mod fake {
    //! Injected seams for the provider setup tests.
    //!
    //! A scripted authorization flow and a scripted probe transport stand in
    //! for the loopback listener, the browser and the provider, so a setup test
    //! opens no socket, launches no browser and reaches no provider. The
    //! production seams are `BrowserFlow`, `NativeProbes` and
    //! `NativeTokenSender`.

    use super::*;
    use crate::sync_auth::core::{parse_token_response, TOKEN_ENDPOINT};
    use crate::sync_http::NativeRequest;
    use crate::sync_secret::fake::FakeBackend;
    use crate::sync_secret::{SecretBackend, SecretStore};
    use crate::sync_verify::{ProbeReply, ProbeSender};
    use std::collections::{BTreeMap, VecDeque};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::Duration;
    use tempfile::TempDir;

    /// Drive one lifecycle future to completion, exactly as a Tauri command
    /// handler does through the shared runtime.
    pub(crate) fn block<F: std::future::Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    /// Probe payload `sync_verify` writes in its create phase. It is a private
    /// wire constant there, so the fixture repeats it: a drift fails the probe
    /// loudly instead of silently weakening the assertion.
    const PROBE_CREATE_BODY: &str = "minima-probe-create";

    /// Strong validator the scripted readback returns.
    const ETAG: &str = "\"probe-v1\"";

    /// One-shot rendezvous used to hold a flow or a probe request until the
    /// test that needs the interleaving releases it.
    pub(crate) struct Gate {
        state: Mutex<GateState>,
        released: Condvar,
    }

    #[derive(Default)]
    struct GateState {
        started: bool,
        released: bool,
    }

    impl Gate {
        pub(crate) fn new() -> Arc<Self> {
            Arc::new(Self {
                state: Mutex::new(GateState::default()),
                released: Condvar::new(),
            })
        }

        /// Block until the gate is released, announcing that it was reached.
        fn enter(&self) {
            let mut state = self.state.lock().unwrap();
            state.started = true;
            self.released.notify_all();
            while !state.released {
                state = self.released.wait(state).unwrap();
            }
        }

        /// Block until some thread has entered the gate.
        pub(crate) fn wait_started(&self) {
            let mut state = self.state.lock().unwrap();
            while !state.started {
                state = self.released.wait(state).unwrap();
            }
        }

        /// Release every thread waiting at the gate; later entrants pass at once.
        pub(crate) fn release(&self) {
            let mut state = self.state.lock().unwrap();
            state.released = true;
            self.released.notify_all();
        }
    }

    /// Scripted probe transport, shared by every sender the factory hands out.
    #[derive(Clone)]
    pub(crate) struct ScriptedProbes(Arc<ProbeState>);

    struct ProbeState {
        script: Mutex<VecDeque<Result<ProbeReply, SyncError>>>,
        requests: Mutex<Vec<NativeRequest>>,
        calls: Mutex<Vec<(ProviderKind, SecretCredential)>>,
        gate: Option<Arc<Gate>>,
        /// 1-based request number the gate holds; ignored when `gate` is None.
        gate_after: usize,
        gated: AtomicBool,
    }

    impl ScriptedProbes {
        pub(crate) fn new(script: Vec<Result<ProbeReply, SyncError>>) -> Self {
            Self(Arc::new(ProbeState {
                script: Mutex::new(script.into()),
                requests: Mutex::new(Vec::new()),
                calls: Mutex::new(Vec::new()),
                gate: None,
                gate_after: 1,
                gated: AtomicBool::new(false),
            }))
        }

        /// A transport whose first request blocks until `gate` is released.
        pub(crate) fn gated(script: Vec<Result<ProbeReply, SyncError>>, gate: Arc<Gate>) -> Self {
            Self::gated_after(script, gate, 1)
        }

        /// A transport that blocks on the `after`-th request (1-based) until
        /// `gate` is released, letting earlier requests such as a folder check
        /// complete first.
        pub(crate) fn gated_after(
            script: Vec<Result<ProbeReply, SyncError>>,
            gate: Arc<Gate>,
            after: usize,
        ) -> Self {
            Self(Arc::new(ProbeState {
                script: Mutex::new(script.into()),
                requests: Mutex::new(Vec::new()),
                calls: Mutex::new(Vec::new()),
                gate: Some(gate),
                gate_after: after,
                gated: AtomicBool::new(false),
            }))
        }

        pub(crate) fn requests(&self) -> Vec<NativeRequest> {
            self.0.requests.lock().unwrap().clone()
        }

        pub(crate) fn calls(&self) -> Vec<(ProviderKind, SecretCredential)> {
            self.0.calls.lock().unwrap().clone()
        }

        /// Cleanup attempts observed so far.
        pub(crate) fn cleanup_count(&self) -> usize {
            self.requests()
                .iter()
                .filter(|request| {
                    request.method == "DELETE" || request.url.ends_with("files/delete_v2")
                })
                .count()
        }
    }

    impl ProbeState {
        fn next(&self, request: NativeRequest) -> Result<ProbeReply, SyncError> {
            let position = {
                let mut requests = self.requests.lock().unwrap();
                requests.push(request);
                requests.len()
            };
            if let Some(gate) = &self.gate {
                if position == self.gate_after && !self.gated.swap(true, Ordering::SeqCst) {
                    gate.enter();
                }
            }
            self.script
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)))
        }
    }

    impl ProbeFactory for ScriptedProbes {
        type Sender = ScriptedSender;

        fn sender(
            &self,
            kind: ProviderKind,
            credential: &SecretCredential,
        ) -> Result<Self::Sender, SyncError> {
            self.0
                .calls
                .lock()
                .unwrap()
                .push((kind, credential.clone()));
            Ok(ScriptedSender(Arc::clone(&self.0)))
        }
    }

    /// One sender handed out by [`ScriptedProbes`].
    pub(crate) struct ScriptedSender(Arc<ProbeState>);

    impl ProbeSender for ScriptedSender {
        async fn send(&self, request: NativeRequest) -> Result<ProbeReply, SyncError> {
            self.0.next(request)
        }
    }

    /// Probe reply with the given status and no interesting header or body.
    pub(crate) fn reply(status: u16) -> ProbeReply {
        ProbeReply {
            status,
            headers: BTreeMap::new(),
            body: Vec::new(),
        }
    }

    /// WebDAV readback reply carrying a body and an entity tag.
    pub(crate) fn read_reply(body: &str, etag: &str) -> ProbeReply {
        let mut reply = reply(200);
        reply.headers.insert("etag".to_string(), etag.to_string());
        reply.body = body.as_bytes().to_vec();
        reply
    }

    /// Dropbox `files/upload` reply: the revision is in the JSON body.
    pub(crate) fn upload_reply(rev: &str) -> ProbeReply {
        let mut reply = reply(200);
        reply.body = format!("{{\"rev\":\"{rev}\"}}").into_bytes();
        reply
    }

    /// Dropbox `files/download` reply: the created body, with its revision in
    /// the `Dropbox-API-Result` header.
    pub(crate) fn dropbox_read_reply(body: &str, rev: &str) -> ProbeReply {
        let mut reply = reply(200);
        reply.headers.insert(
            "dropbox-api-result".to_string(),
            format!("{{\"rev\":\"{rev}\"}}"),
        );
        reply.body = body.as_bytes().to_vec();
        reply
    }

    /// Dropbox conflict reply for a superseded revision.
    pub(crate) fn conflict_reply() -> ProbeReply {
        let mut reply = reply(409);
        reply.body = br#"{"error_summary":"path/conflict/file/...","error":{".tag":"path","path":{".tag":"conflict"}}}"#.to_vec();
        reply
    }

    pub(crate) fn ok(reply: ProbeReply) -> Result<ProbeReply, SyncError> {
        Ok(reply)
    }

    pub(crate) fn failure(code: SyncErrorCode) -> Result<ProbeReply, SyncError> {
        Err(SyncError::new(code))
    }

    /// Folder check followed by a successful WebDAV probe.
    pub(crate) fn webdav_connect_script() -> Vec<Result<ProbeReply, SyncError>> {
        vec![
            ok(reply(207)),
            ok(reply(201)),
            ok(read_reply(PROBE_CREATE_BODY, ETAG)),
            ok(reply(204)),
            ok(reply(412)),
            ok(reply(204)),
        ]
    }

    /// Successful Dropbox probe.
    pub(crate) fn dropbox_probe_script() -> Vec<Result<ProbeReply, SyncError>> {
        vec![
            ok(upload_reply("rev1")),
            ok(dropbox_read_reply(PROBE_CREATE_BODY, "rev1")),
            ok(upload_reply("rev2")),
            ok(conflict_reply()),
            ok(reply(200)),
        ]
    }

    /// Build one token pair from a JSON reply through the crate-visible parser,
    /// so the scripted flow hands the lifecycle the same type the exchange does.
    fn token_response(access: &str, refresh: &str) -> TokenResponse {
        let body = format!(
            r#"{{"access_token":"{access}","refresh_token":"{refresh}","expires_in":14400,"token_type":"bearer"}}"#
        );
        parse_token_response(200, TOKEN_ENDPOINT, body.as_bytes())
            .expect("scripted token reply parses")
    }

    /// One scripted authorization outcome.
    pub(crate) enum FlowStep {
        /// Deliver one callback and exchange it into this pair.
        Granted {
            access: &'static str,
            refresh: &'static str,
        },
        /// Deliver one callback whose exchange is rejected.
        Rejected(ExchangeError),
        /// The provider denied the authorization.
        Denied,
        /// The user cancelled the flow.
        Cancelled,
        /// No callback arrived before the bound.
        TimedOut,
        /// The flow could not start at all.
        Refused(BeginError),
        /// The listener bound but the browser could not be opened.
        LaunchFails,
    }

    /// Scripted authorization flow: no listener, no browser, no provider.
    #[derive(Clone)]
    pub(crate) struct ScriptedFlow(Arc<FlowState>);

    struct FlowState {
        steps: Mutex<VecDeque<FlowStep>>,
        gate: Option<Arc<Gate>>,
        pending: AtomicBool,
        cancelled: AtomicBool,
        begins: AtomicUsize,
        launches: AtomicUsize,
        cancels: AtomicUsize,
    }

    impl ScriptedFlow {
        pub(crate) fn new(steps: Vec<FlowStep>) -> Self {
            Self(Arc::new(FlowState {
                steps: Mutex::new(steps.into()),
                gate: None,
                pending: AtomicBool::new(false),
                cancelled: AtomicBool::new(false),
                begins: AtomicUsize::new(0),
                launches: AtomicUsize::new(0),
                cancels: AtomicUsize::new(0),
            }))
        }

        /// A flow whose single callback waits at `gate` before resolving.
        pub(crate) fn gated(steps: Vec<FlowStep>, gate: Arc<Gate>) -> Self {
            Self(Arc::new(FlowState {
                steps: Mutex::new(steps.into()),
                gate: Some(gate),
                pending: AtomicBool::new(false),
                cancelled: AtomicBool::new(false),
                begins: AtomicUsize::new(0),
                launches: AtomicUsize::new(0),
                cancels: AtomicUsize::new(0),
            }))
        }

        pub(crate) fn begins(&self) -> usize {
            self.0.begins.load(Ordering::SeqCst)
        }

        /// How many times the scripted browser was opened.
        pub(crate) fn launches(&self) -> usize {
            self.0.launches.load(Ordering::SeqCst)
        }

        pub(crate) fn cancels(&self) -> usize {
            self.0.cancels.load(Ordering::SeqCst)
        }

        pub(crate) fn is_pending(&self) -> bool {
            self.0.pending.load(Ordering::SeqCst)
        }
    }

    impl AuthorizationFlow for ScriptedFlow {
        type Pending = ScriptedPending;

        fn begin(&self, _app_key: &str) -> Result<Self::Pending, BeginError> {
            // Mirror the registry's single-pending-flow gate: a second begin is
            // refused and consumes nothing (EC-09).
            if self.0.pending.load(Ordering::SeqCst) {
                return Err(BeginError::AuthorizationInProgress);
            }
            self.0.begins.fetch_add(1, Ordering::SeqCst);
            let step = self
                .0
                .steps
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(FlowStep::Denied);
            if let FlowStep::Refused(error) = step {
                return Err(error);
            }
            self.0.pending.store(true, Ordering::SeqCst);
            Ok(ScriptedPending {
                state: Arc::clone(&self.0),
                step,
            })
        }

        fn launch(&self, pending: &Self::Pending) -> Result<(), BeginError> {
            self.0.launches.fetch_add(1, Ordering::SeqCst);
            match pending.step {
                FlowStep::LaunchFails => Err(BeginError::LaunchFailed),
                _ => Ok(()),
            }
        }

        fn is_pending(&self) -> bool {
            self.0.pending.load(Ordering::SeqCst)
        }

        fn cancel(&self) -> bool {
            self.0.cancels.fetch_add(1, Ordering::SeqCst);
            let pending = self.0.pending.load(Ordering::SeqCst);
            if pending {
                self.0.cancelled.store(true, Ordering::SeqCst);
                if let Some(gate) = &self.0.gate {
                    gate.release();
                }
            }
            pending
        }
    }

    /// One pending scripted authorization.
    pub(crate) struct ScriptedPending {
        state: Arc<FlowState>,
        step: FlowStep,
    }

    impl PendingFlow for ScriptedPending {
        fn wait(self) -> AuthOutcome<Result<TokenResponse, ExchangeError>> {
            if let Some(gate) = &self.state.gate {
                gate.enter();
            }
            self.state.pending.store(false, Ordering::SeqCst);
            if self.state.cancelled.load(Ordering::SeqCst) {
                return AuthOutcome::Cancelled;
            }
            match &self.step {
                FlowStep::Granted { access, refresh } => {
                    AuthOutcome::Completed(Ok(token_response(access, refresh)))
                }
                FlowStep::Rejected(error) => AuthOutcome::Completed(Err(*error)),
                // `begin` refuses a `Refused` step and `launch` a `LaunchFails` one,
                // so neither reaches a wait.
                FlowStep::Denied | FlowStep::Refused(_) | FlowStep::LaunchFails => {
                    AuthOutcome::Denied
                }
                FlowStep::Cancelled => AuthOutcome::Cancelled,
                FlowStep::TimedOut => AuthOutcome::TimedOut,
            }
        }
    }

    impl Drop for ScriptedPending {
        fn drop(&mut self) {
            self.state.pending.store(false, Ordering::SeqCst);
        }
    }

    /// Lifecycle built on the scripted seams.
    pub(crate) type TestLifecycle = ProviderLifecycle<ScriptedProbes, ScriptedFlow>;

    /// One test scenario: a database file, a credential backend and the seams.
    pub(crate) struct TestSetup {
        _dir: TempDir,
        pub(crate) path: PathBuf,
        pub(crate) lifecycle: Arc<TestLifecycle>,
        pub(crate) session: SyncSessionCounter,
        pub(crate) secrets: Arc<SecretStore>,
        pub(crate) probes: ScriptedProbes,
        pub(crate) flow: ScriptedFlow,
    }

    impl TestSetup {
        /// A second lifecycle over the same database and credential backend,
        /// standing in for a second process.
        pub(crate) fn second(&self, probes: ScriptedProbes, flow: ScriptedFlow) -> TestLifecycle {
            ProviderLifecycle::new(
                SyncProviderStore::open(&self.path).expect("provider store"),
                Arc::clone(&self.secrets),
                SyncSessionCounter::new(1),
                SetupSeams {
                    tokens: Arc::new(AccessTokenCache::new(Arc::new(
                        crate::sync_auth::SystemClock,
                    ))),
                    probes: Arc::new(probes),
                    flow: Arc::new(flow),
                },
            )
        }
    }

    /// Build a scenario with an isolated in-memory credential backend.
    pub(crate) fn setup(
        name: &str,
        probes: ScriptedProbes,
        flow: ScriptedFlow,
        backend: Arc<dyn SecretBackend>,
    ) -> TestSetup {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(format!("minima-{name}.sqlite3"));
        let secrets = Arc::new(SecretStore::with_backend(
            backend,
            Duration::from_millis(100),
        ));
        let session = SyncSessionCounter::new(1);
        let lifecycle = Arc::new(ProviderLifecycle::new(
            SyncProviderStore::open(&path).expect("provider store"),
            Arc::clone(&secrets),
            session.clone(),
            SetupSeams {
                tokens: Arc::new(AccessTokenCache::new(Arc::new(
                    crate::sync_auth::SystemClock,
                ))),
                probes: Arc::new(probes.clone()),
                flow: Arc::new(flow.clone()),
            },
        ));
        TestSetup {
            _dir: dir,
            path,
            lifecycle,
            session,
            secrets,
            probes,
            flow,
        }
    }

    /// Scenario with a plain recording backend.
    pub(crate) fn plain(
        name: &str,
        probes: ScriptedProbes,
        flow: ScriptedFlow,
    ) -> (TestSetup, Arc<FakeBackend>) {
        let backend = FakeBackend::new();
        let shared: Arc<dyn SecretBackend> = Arc::clone(&backend) as Arc<dyn SecretBackend>;
        let setup = setup(name, probes, flow, shared);
        (setup, backend)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_auth::{NativeTokenSender, SystemClock};
    use crate::sync_foreground::{CallerIdentity, SyncForegroundState};
    use crate::sync_http::{Request, SyncErrorCode, SyncRequestState};
    use crate::sync_secret::{
        fake::{FakeBackend, GateOperation},
        BackendError, CredentialAddress, SecretCredential, SecretOutcome, SecretStore,
    };
    use rusqlite::{params, Connection};
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    const DROPBOX_KEY: &str = "public-client-key";
    const OLD_APPROVAL: &str = "2000-01-01T00:00:00.000Z";
    const SHORT_WAIT: Duration = Duration::from_millis(100);
    const SENTINEL_TOKEN: &str = "SENTINEL-BEARER";

    /// The exact M2 provider DDL, frozen here so the migration test proves the
    /// additive upgrade of a database an older binary could have written.
    const M2_PROVIDER_SCHEMA: &str = "
        CREATE TABLE sync_provider (
            kind TEXT PRIMARY KEY CHECK (kind IN ('dropbox','webdav')),
            destination TEXT NOT NULL CHECK (length(destination) BETWEEN 1 AND 4096),
            approved_at TEXT NOT NULL,
            verification TEXT NOT NULL CHECK (verification IN ('unverified','verified','failed')),
            active INTEGER NOT NULL CHECK (active IN (0,1)),
            app_key TEXT CHECK (kind <> 'dropbox' OR (app_key IS NOT NULL AND length(app_key) BETWEEN 1 AND 256)),
            CHECK (active = 0 OR verification = 'verified')
        );
        CREATE UNIQUE INDEX sync_provider_one_active ON sync_provider(active) WHERE active = 1;
    ";

    /// The M3 provider DDL before `content_verification_epoch` existed, frozen
    /// so the pre-epoch migration test proves every existing row, flag,
    /// pointer, consent and completion value survives untouched.
    const M3_PROVIDER_SCHEMA_WITHOUT_EPOCH: &str = "
        CREATE TABLE sync_provider (
            kind TEXT PRIMARY KEY CHECK (kind IN ('dropbox','webdav')),
            destination TEXT NOT NULL CHECK (length(destination) BETWEEN 1 AND 4096),
            approved_at TEXT NOT NULL,
            verification TEXT NOT NULL CHECK (verification IN ('unverified','verified','failed')),
            active INTEGER NOT NULL CHECK (active IN (0,1)),
            app_key TEXT CHECK (kind <> 'dropbox' OR (app_key IS NOT NULL AND length(app_key) BETWEEN 1 AND 256)),
            attempt_revision INTEGER NOT NULL DEFAULT 0 CHECK (attempt_revision >= 0),
            grant_id TEXT CHECK (grant_id IS NULL OR length(grant_id) = 32),
            configuration_id TEXT CHECK (configuration_id IS NULL OR length(configuration_id) = 32),
            consent_version INTEGER CHECK (consent_version IS NULL OR consent_version = 1),
            consent_destination TEXT CHECK (consent_destination IS NULL OR length(consent_destination) BETWEEN 1 AND 4096),
            consent_categories TEXT,
            journal_completed_at TEXT CHECK (journal_completed_at IS NULL OR length(journal_completed_at) BETWEEN 1 AND 64),
            CHECK (active = 0 OR verification = 'verified')
        );
        CREATE UNIQUE INDEX sync_provider_one_active ON sync_provider(active) WHERE active = 1;
        CREATE TABLE sync_retired_credential (
            credential_id TEXT PRIMARY KEY CHECK (length(credential_id) BETWEEN 1 AND 256),
            kind TEXT NOT NULL CHECK (kind IN ('dropbox','webdav')),
            cleanup_eligible INTEGER NOT NULL DEFAULT 0 CHECK (cleanup_eligible IN (0,1)),
            owner_id TEXT CHECK (owner_id IS NULL OR length(owner_id) BETWEEN 1 AND 128)
        );
    ";

    fn store() -> SyncProviderStore {
        SyncProviderStore::initialize(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn temp_path(name: &str) -> PathBuf {
        let mut path = std::env::temp_dir();
        path.push(format!(
            "minima-sync-provider-{}-{name}.sqlite3",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        path
    }

    fn insert_raw(
        store: &SyncProviderStore,
        kind: &str,
        destination: &str,
        verification: &str,
        active: i64,
        app_key: Option<&str>,
    ) -> rusqlite::Result<usize> {
        store.0.execute(
            "INSERT INTO sync_provider (kind,destination,approved_at,verification,active,app_key)
             VALUES (?1,?2,?3,?4,?5,?6)",
            params![
                kind,
                destination,
                OLD_APPROVAL,
                verification,
                active,
                app_key
            ],
        )
    }

    fn snapshot(store: &mut SyncProviderStore) -> Vec<SyncProviderRow> {
        store.snapshot().unwrap()
    }

    fn one(store: &mut SyncProviderStore) -> SyncProviderRow {
        let mut rows = snapshot(store);
        assert_eq!(rows.len(), 1);
        rows.remove(0)
    }

    fn column_names(store: &SyncProviderStore) -> Vec<String> {
        let mut statement = store
            .0
            .prepare("SELECT name FROM pragma_table_info('sync_provider') ORDER BY cid")
            .unwrap();
        statement
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    #[test]
    fn schema_is_additive_idempotent_and_indexed() {
        let path = temp_path("schema");
        let store = SyncProviderStore::open(&path).unwrap();
        let table: i64 = store
            .0
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='sync_provider'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(table, 1);
        let index: i64 = store.0.query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='index' AND name='sync_provider_one_active'", [], |row| row.get(0),
        ).unwrap();
        assert_eq!(index, 1);
        drop(store);
        let mut reopened = SyncProviderStore::open(&path).unwrap();
        assert!(snapshot(&mut reopened).is_empty());
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn migrates_an_m2_database_additively_and_idempotently() {
        let path = temp_path("migration");
        {
            let connection = Connection::open(&path).unwrap();
            connection.execute_batch(M2_PROVIDER_SCHEMA).unwrap();
            connection
                .execute(
                    "INSERT INTO sync_provider
                     (kind,destination,approved_at,verification,active,app_key)
                     VALUES ('webdav','https://example.com/dav',?1,'verified',1,NULL)",
                    [OLD_APPROVAL],
                )
                .unwrap();
            // A separate local table stands in for reader data that the
            // provider migration must not touch.
            connection
                .execute_batch(
                    "CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT NOT NULL);
                     INSERT INTO books VALUES ('book-1','Kept');",
                )
                .unwrap();
        }

        let mut store = SyncProviderStore::open(&path).unwrap();
        let names = column_names(&store);
        for added in [
            "attempt_revision",
            "grant_id",
            "configuration_id",
            "consent_version",
            "consent_destination",
            "consent_categories",
            "journal_completed_at",
            "content_verification_epoch",
        ] {
            assert!(
                names.iter().any(|name| name == added),
                "migration did not add {added}"
            );
        }
        let retired: i64 = store
            .0
            .query_row(
                "SELECT count(*) FROM sqlite_master
                 WHERE type='table' AND name='sync_retired_credential'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retired, 1);

        let migrated = one(&mut store);
        // M2 provider flags, destination and approval are preserved.
        assert_eq!(migrated.kind, ProviderKind::Webdav);
        assert_eq!(migrated.destination, "https://example.com/dav");
        assert_eq!(migrated.approved_at, OLD_APPROVAL);
        assert_eq!(migrated.verification, Verification::Verified);
        assert!(migrated.active);
        // Only the revision is backfilled; identity, consent and completion
        // are absent and cannot publish.
        assert_eq!(migrated.attempt_revision, 0);
        assert_eq!(migrated.grant_id, None);
        assert_eq!(migrated.configuration_id, None);
        assert_eq!(migrated.consent_version, None);
        assert_eq!(migrated.consent_destination, None);
        assert_eq!(migrated.consent_categories, None);
        assert_eq!(migrated.journal_completed_at, None);
        assert_eq!(migrated.content_verification_epoch, 0);
        let title: String = store
            .0
            .query_row("SELECT title FROM books WHERE id='book-1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "Kept");

        store
            .0
            .execute(
                "INSERT INTO sync_retired_credential (credential_id,kind)
                 VALUES ('cred-1','webdav')",
                [],
            )
            .unwrap();
        assert!(store
            .0
            .execute(
                "INSERT INTO sync_retired_credential (credential_id,kind)
                 VALUES ('cred-2','ftp')",
                [],
            )
            .is_err());
        drop(store);

        // Applying the migration again is idempotent: same columns, same row,
        // same cleanup bookkeeping.
        let mut reopened = SyncProviderStore::open(&path).unwrap();
        assert_eq!(column_names(&reopened), names);
        assert_eq!(one(&mut reopened).attempt_revision, 0);
        let retired_rows: i64 = reopened
            .0
            .query_row("SELECT count(*) FROM sync_retired_credential", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(retired_rows, 1);
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn rejects_unknown_kind_verification_and_active_states() {
        let store = store();
        assert!(insert_raw(&store, "ftp", "/root", "unverified", 0, None).is_err());
        assert!(insert_raw(
            &store,
            "webdav",
            "https://example.com/dav",
            "unknown",
            0,
            None
        )
        .is_err());
        assert!(insert_raw(
            &store,
            "webdav",
            "https://example.com/dav",
            "unverified",
            2,
            None
        )
        .is_err());
        assert!(insert_raw(
            &store,
            "webdav",
            "https://example.com/dav",
            "failed",
            1,
            None
        )
        .is_err());
        assert!(insert_raw(&store, "dropbox", "/", "unverified", 0, None).is_err());
        assert!(insert_raw(&store, "webdav", "", "unverified", 0, None).is_err());
        let rows: i64 = store
            .0
            .query_row("SELECT count(*) FROM sync_provider", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn rejects_a_second_active_provider() {
        let store = store();
        insert_raw(&store, "dropbox", "/", "verified", 1, Some(DROPBOX_KEY)).unwrap();
        assert!(insert_raw(
            &store,
            "webdav",
            "https://example.com/dav",
            "verified",
            1,
            None
        )
        .is_err());
        let active: i64 = store
            .0
            .query_row(
                "SELECT count(*) FROM sync_provider WHERE active = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(active, 1);
    }

    #[test]
    fn approval_refreshes_timestamp_and_resets_state() {
        let mut store = store();
        assert!(store
            .approve(
                ProviderKind::Dropbox,
                "/Apps/minima",
                Some(DROPBOX_KEY),
                None
            )
            .unwrap());
        let created = one(&mut store);
        assert_eq!(created.kind, ProviderKind::Dropbox);
        assert_eq!(created.destination, "/Apps/minima");
        assert_eq!(created.verification, Verification::Unverified);
        assert!(!created.active);
        assert_eq!(created.app_key.as_deref(), Some(DROPBOX_KEY));
        assert!(created.approved_at.ends_with('Z'));

        store
            .0
            .execute("UPDATE sync_provider SET approved_at = ?1", [OLD_APPROVAL])
            .unwrap();
        let expected = one(&mut store);
        assert!(store
            .approve(
                ProviderKind::Dropbox,
                "/Apps/other",
                Some("next-key"),
                Some(&expected)
            )
            .unwrap());
        let updated = one(&mut store);
        assert_ne!(updated.approved_at, OLD_APPROVAL);
        assert_eq!(updated.destination, "/Apps/other");
        assert_eq!(updated.app_key.as_deref(), Some("next-key"));
        assert_eq!(updated.verification, Verification::Unverified);
        assert!(!updated.active);

        // Approval reserves the next attempt revision and allocates a fresh
        // credential/configuration identity for the new setup.
        assert_ne!(created.grant_id, updated.grant_id);
        assert_ne!(created.configuration_id, updated.configuration_id);
        assert_eq!(created.attempt_revision, 0);
        assert_eq!(updated.attempt_revision, created.attempt_revision + 1);

        // A row written by another attempt no longer matches, even though the
        // visible fields are identical: ownership is the revision.
        let mut stale = updated.clone();
        stale.attempt_revision += 1;
        let before = snapshot(&mut store);
        assert!(!store
            .approve(
                ProviderKind::Dropbox,
                "/Apps/third",
                Some("third-key"),
                Some(&stale)
            )
            .unwrap());
        assert_eq!(snapshot(&mut store), before);
    }

    #[test]
    fn verification_and_disconnect_are_compare_and_swap() {
        let mut store = store();
        assert!(store
            .approve(ProviderKind::Webdav, "https://example.com/dav", None, None)
            .unwrap());
        let unverified = one(&mut store);

        assert!(store.record_verification_success(&unverified).unwrap());
        let verified = one(&mut store);
        assert_eq!(verified.verification, Verification::Verified);
        assert!(verified.active);

        let before = snapshot(&mut store);
        assert!(!store.record_verification_failure(&unverified).unwrap());
        assert_eq!(snapshot(&mut store), before);

        assert!(store.disconnect(&verified).unwrap());
        let disconnected = one(&mut store);
        assert_eq!(disconnected.verification, Verification::Unverified);
        assert!(!disconnected.active);

        let before = snapshot(&mut store);
        assert!(!store.record_verification_success(&verified).unwrap());
        assert_eq!(snapshot(&mut store), before);

        assert!(store.record_verification_failure(&disconnected).unwrap());
        let failed = one(&mut store);
        assert_eq!(failed.verification, Verification::Failed);
        assert!(!failed.active);

        let before = snapshot(&mut store);
        assert!(!store.disconnect(&unverified).unwrap());
        assert_eq!(snapshot(&mut store), before);

        assert!(store.disconnect(&failed).unwrap());
    }

    #[test]
    fn stale_snapshot_approvals_across_connections_have_one_winner() {
        let path = temp_path("contention");
        let mut first = SyncProviderStore::open(&path).unwrap();
        let mut second = SyncProviderStore::open(&path).unwrap();
        assert!(first
            .approve(
                ProviderKind::Dropbox,
                "/Apps/minima",
                Some(DROPBOX_KEY),
                None
            )
            .unwrap());
        let stale = one(&mut first);
        let competing = stale.clone();

        assert!(first
            .approve(
                ProviderKind::Dropbox,
                "/Apps/first",
                Some("first-key"),
                Some(&stale)
            )
            .unwrap());
        assert!(!second
            .approve(
                ProviderKind::Dropbox,
                "/Apps/second",
                Some("second-key"),
                Some(&competing)
            )
            .unwrap());

        let row = one(&mut second);
        assert_eq!(row.destination, "/Apps/first");
        let active: i64 = second
            .0
            .query_row(
                "SELECT count(*) FROM sync_provider WHERE active = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(active <= 1);
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn approval_returns_the_owned_row_and_never_adopts_a_later_attempt() {
        let mut store = store();
        let approved = store
            .approve_owned(ProviderKind::Webdav, DAV, None, None)
            .unwrap()
            .expect("the first approval inserts a row");
        assert_eq!(approved.attempt_revision, 0);
        assert!(approved.grant_id.is_some());
        // A competing setup that also observed an absent row writes nothing.
        assert!(store
            .approve_owned(ProviderKind::Webdav, DAV, None, None)
            .unwrap()
            .is_none());

        // A disconnect immediately after approval reserves the next attempt.
        assert!(store.disconnect(&approved).unwrap());
        let revoked = one(&mut store);
        assert_eq!(revoked.attempt_revision, approved.attempt_revision + 1);
        assert!(!revoked.active);

        // The setup keeps the row it reserved; a separate read would have
        // adopted `revoked` and could activate it. The reserved row cannot.
        let before = snapshot(&mut store);
        assert!(!store.record_verification_success(&approved).unwrap());
        assert_eq!(snapshot(&mut store), before);

        // Updating an existing row also returns exactly its successor revision.
        let observed = revoked;
        let approved = store
            .approve_owned(ProviderKind::Webdav, DAV, None, Some(&observed))
            .unwrap()
            .expect("an owned update writes");
        assert_eq!(approved.attempt_revision, observed.attempt_revision + 1);
        assert!(store.record_verification_success(&approved).unwrap());
    }

    #[test]
    fn deactivation_returns_the_row_it_reserved_not_a_later_one() {
        let mut store = store();
        assert!(store
            .approve(ProviderKind::Webdav, DAV, None, None)
            .unwrap());
        let observed = one(&mut store);
        let deactivated = store
            .deactivate_owned(&observed)
            .unwrap()
            .expect("deactivation writes");
        assert_eq!(deactivated.attempt_revision, observed.attempt_revision + 1);

        // A revoke straight afterwards owns a later attempt.
        assert!(store.disconnect(&deactivated).unwrap());
        let revoked = one(&mut store);
        assert_eq!(revoked.attempt_revision, deactivated.attempt_revision + 1);

        // The deactivated row is stale, so it cannot be re-read as the
        // successor or used to restore the revoked configuration.
        assert!(store.deactivate_owned(&deactivated).unwrap().is_none());
        assert!(!store.record_verification_success(&deactivated).unwrap());
        assert_eq!(one(&mut store).attempt_revision, revoked.attempt_revision);
    }

    #[test]
    fn attempt_revision_ownership_defeats_a_disconnect_with_identical_values() {
        let mut store = store();
        insert_raw(&store, "webdav", DAV, "unverified", 0, None).unwrap();
        let paused = one(&mut store);

        // A disconnect writes the same visible verification/active pair the
        // paused setup holds, so only the revision can distinguish them.
        assert!(store.disconnect(&paused).unwrap());
        let revoked = one(&mut store);
        assert_eq!(revoked.verification, Verification::Unverified);
        assert!(!revoked.active);
        assert_eq!(revoked.attempt_revision, paused.attempt_revision + 1);

        let before = snapshot(&mut store);
        assert!(!store.record_verification_success(&paused).unwrap());
        assert!(!store.record_verification_failure(&paused).unwrap());
        assert!(!store
            .approve(ProviderKind::Webdav, DAV, None, Some(&paused))
            .unwrap());
        assert_eq!(snapshot(&mut store), before);
    }

    #[test]
    fn a_pending_reservation_is_invisible_to_unrelated_cleanup() {
        let path = temp_path("pending-cleanup");
        let mut owner = SyncProviderStore::open(&path).unwrap();
        let mut other = SyncProviderStore::open(&path).unwrap();
        let id = owner.allocate_grant_id().unwrap();
        let owner_id = "owner-credential";
        assert!(owner
            .reserve_credential(ProviderKind::Webdav, &id, owner_id)
            .unwrap());

        // A pending reservation belongs to an attempt that may still write.
        // An unrelated connection must not select it, promote it, or delete it.
        assert!(owner.retired_credentials().unwrap().is_empty());
        assert!(
            other.retired_credentials().unwrap().is_empty(),
            "pending reservations are not cleanup-eligible"
        );
        other
            .release_retired_credential(&id)
            .expect("cleanup delete is a no-op");
        assert!(!other
            .promote_credential(&id, "other-owner")
            .expect("wrong owner cannot promote"));
        other
            .abandon_pending_credential(&id, "other-owner")
            .expect("wrong owner cannot abandon");
        let pending: i64 = other
            .0
            .query_row("SELECT count(*) FROM sync_retired_credential", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(pending, 1, "the pending reservation survives");

        // Only the owner promotes; after that the address is cleanable.
        assert!(owner
            .promote_credential(&id, owner_id)
            .expect("owner promotes"));
        assert_eq!(other.retired_credentials().unwrap().len(), 1);
        other
            .release_retired_credential(&id)
            .expect("cleanup deletes an eligible row");
        assert!(other.retired_credentials().unwrap().is_empty());
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn pointer_moves_preserve_a_pending_reservation_for_its_owner() {
        // Approval that replaces a grant with a pending reservation must keep it
        // pending, never promote it for immediate deletion.
        let mut provider = store();
        let first = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let second = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        assert!(provider
            .reserve_credential(ProviderKind::Webdav, first, "owner-a")
            .unwrap());
        let approved = provider
            .approve_grant_owned(ProviderKind::Webdav, DAV, None, first, None)
            .unwrap()
            .expect("approval writes");
        assert!(provider
            .reserve_credential(ProviderKind::Webdav, second, "owner-b")
            .unwrap());
        assert!(provider
            .approve_grant_owned(ProviderKind::Webdav, DAV, None, second, Some(&approved))
            .unwrap()
            .is_some());
        assert_eq!(
            provider.credential_state(first).unwrap(),
            Some(false),
            "approval preserved the pending reservation"
        );

        // Activation that retires a pending previous grant must preserve it too.
        let mut provider = store();
        assert!(provider
            .reserve_credential(ProviderKind::Webdav, first, "owner-a")
            .unwrap());
        let approved = provider
            .approve_grant_owned(ProviderKind::Webdav, DAV, None, first, None)
            .unwrap()
            .expect("approval writes");
        let active = {
            assert!(provider.record_verification_success(&approved).unwrap());
            one(&mut provider)
        };
        let deactivated = provider
            .deactivate_owned(&active)
            .unwrap()
            .expect("reauthorization reserves a revision");
        assert!(provider
            .reserve_credential(ProviderKind::Webdav, second, "owner-b")
            .unwrap());
        assert!(provider
            .activate_grant_owned(&deactivated, second)
            .unwrap()
            .is_some());
        assert_eq!(
            provider.credential_state(first).unwrap(),
            Some(false),
            "activation preserved the pending reservation"
        );
        assert_eq!(
            provider.credential_state(second).unwrap(),
            None,
            "the published reservation was removed"
        );
    }

    #[test]
    fn retired_bookkeeping_gains_the_pending_marker_additively() {
        let path = temp_path("retired-migration");
        {
            let connection = Connection::open(&path).unwrap();
            connection
                .execute_batch(
                    "CREATE TABLE sync_retired_credential (
                         credential_id TEXT PRIMARY KEY,
                         kind TEXT NOT NULL
                     );
                     INSERT INTO sync_retired_credential (credential_id, kind)
                     VALUES ('old-cred','webdav');",
                )
                .unwrap();
        }
        let mut store = SyncProviderStore::open(&path).unwrap();
        let columns: Vec<String> = {
            let mut statement = store
                .0
                .prepare("SELECT name FROM pragma_table_info('sync_retired_credential')")
                .unwrap();
            statement
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        };
        assert!(columns.iter().any(|name| name == "cleanup_eligible"));
        assert!(columns.iter().any(|name| name == "owner_id"));
        // A pre-marker row starts pending with no owner token, so no connection
        // can claim or promote it: it fails closed rather than being cleaned.
        assert!(store.retired_credentials().unwrap().is_empty());
        assert!(!store.promote_credential("old-cred", "any-owner").unwrap());
        store
            .0
            .execute(
                "UPDATE sync_retired_credential SET owner_id = 'legacy-owner'
                 WHERE credential_id = 'old-cred'",
                [],
            )
            .unwrap();
        assert!(store
            .promote_credential("old-cred", "legacy-owner")
            .unwrap());
        assert_eq!(store.retired_credentials().unwrap().len(), 1);
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_newer_attempt_revision_invalidates_every_stale_transition() {
        let mut store = store();
        assert!(store
            .approve(ProviderKind::Webdav, DAV, None, None)
            .unwrap());
        let stale = one(&mut store);
        // Another attempt reserved the next revision without changing any
        // visible field.
        store
            .0
            .execute(
                "UPDATE sync_provider SET attempt_revision = attempt_revision + 1",
                [],
            )
            .unwrap();
        let reserved = one(&mut store);
        assert_eq!(reserved.attempt_revision, stale.attempt_revision + 1);

        let before = snapshot(&mut store);
        assert!(!store
            .approve(ProviderKind::Webdav, DAV, None, Some(&stale))
            .unwrap());
        assert!(!store.record_verification_success(&stale).unwrap());
        assert!(!store.record_verification_failure(&stale).unwrap());
        assert!(!store.deactivate(&stale).unwrap());
        assert!(!store.disconnect(&stale).unwrap());
        assert_eq!(snapshot(&mut store), before);

        // The attempt that owns the reserved revision still completes.
        assert!(store.record_verification_success(&reserved).unwrap());
        let active = one(&mut store);
        assert_eq!(active.verification, Verification::Verified);
        assert!(active.active);
    }

    #[test]
    fn compensation_after_revoke_cannot_restore_authority() {
        let mut store = store();
        assert!(store
            .approve(ProviderKind::Webdav, DAV, None, None)
            .unwrap());
        let approved = one(&mut store);
        assert!(store.record_verification_success(&approved).unwrap());
        let active = one(&mut store);
        let grant = active.grant_id.clone();
        let configuration = active.configuration_id.clone();
        assert!(grant.is_some(), "approval allocates a grant identity");
        assert!(
            configuration.is_some(),
            "approval allocates a configuration identity"
        );
        store
            .0
            .execute(
                "UPDATE sync_provider
                 SET consent_version = 4, consent_destination = destination,
                     consent_categories = '[\"book\",\"state\"]',
                     journal_completed_at = ?1",
                [OLD_APPROVAL],
            )
            .unwrap();
        let consented = one(&mut store);

        // Reauthorization deactivation only reserves a fresh attempt; the
        // credential owner and consent stay until the replacement succeeds.
        let deactivated = store
            .deactivate_owned(&consented)
            .unwrap()
            .expect("reauthorization reserves a revision");
        assert_eq!(deactivated.attempt_revision, consented.attempt_revision + 1);
        assert_eq!(deactivated.grant_id, grant);
        assert_eq!(deactivated.configuration_id, configuration);
        assert_eq!(deactivated.consent_version, Some(4));
        assert_eq!(deactivated.consent_destination.as_deref(), Some(DAV));
        assert_eq!(
            deactivated.journal_completed_at.as_deref(),
            Some(OLD_APPROVAL)
        );

        // Revocation, by contrast, revokes the grant and clears consent and
        // completion while advancing the attempt.
        assert!(store.disconnect(&deactivated).unwrap());
        let revoked = one(&mut store);
        assert_eq!(revoked.attempt_revision, deactivated.attempt_revision + 1);
        assert_eq!(revoked.grant_id, None);
        assert_eq!(revoked.consent_version, None);
        assert_eq!(revoked.consent_destination, None);
        assert_eq!(revoked.consent_categories, None);
        assert_eq!(revoked.journal_completed_at, None);

        // A stale compensation that tries to restore `verified, active` from
        // the deactivated row cannot win, and cannot revive the grant.
        assert!(!store.record_verification_success(&deactivated).unwrap());
        let settled = one(&mut store);
        assert_eq!(settled.verification, Verification::Unverified);
        assert!(!settled.active);
        assert_eq!(settled.grant_id, None);
        assert_eq!(settled.consent_version, None);
        assert_eq!(settled.journal_completed_at, None);
        assert_eq!(settled.attempt_revision, revoked.attempt_revision);
    }

    #[test]
    fn attempt_revision_overflow_is_a_storage_error_without_a_write() {
        let mut store = store();
        assert!(store
            .approve(ProviderKind::Webdav, DAV, None, None)
            .unwrap());
        store
            .0
            .execute("UPDATE sync_provider SET attempt_revision = ?1", [i64::MAX])
            .unwrap();
        let exhausted = one(&mut store);

        let before = snapshot(&mut store);
        let error = cas_outcome(store.disconnect(&exhausted))
            .expect_err("an exhausted attempt counter cannot wrap");
        assert_eq!(error.code, SyncErrorCode::StorageError);
        assert_eq!(snapshot(&mut store), before);
        assert_eq!(one(&mut store).attempt_revision, i64::MAX);

        // The connection stays usable and a reset attempt still transitions.
        store
            .0
            .execute("UPDATE sync_provider SET attempt_revision = 0", [])
            .unwrap();
        let reset = one(&mut store);
        assert!(store.disconnect(&reset).unwrap());
        assert_eq!(one(&mut store).verification, Verification::Unverified);
    }

    #[test]
    fn injected_failure_rolls_back_and_connection_is_reusable() {
        let mut store = store();
        assert!(store
            .approve(ProviderKind::Webdav, "https://example.com/dav", None, None)
            .unwrap());
        let expected = one(&mut store);
        store
            .0
            .execute_batch(
                "CREATE TEMP TRIGGER inject_provider_failure AFTER UPDATE ON sync_provider
             BEGIN SELECT RAISE(ABORT, 'injected'); END;",
            )
            .unwrap();
        let before = snapshot(&mut store);
        assert!(store.disconnect(&expected).is_err());
        assert_eq!(snapshot(&mut store), before);

        store
            .0
            .execute_batch("DROP TRIGGER inject_provider_failure")
            .unwrap();
        assert!(store.disconnect(&expected).unwrap());
        assert_eq!(one(&mut store).verification, Verification::Unverified);
    }

    #[test]
    fn snapshot_carries_no_secret_material() {
        let mut store = store();
        store
            .approve(
                ProviderKind::Dropbox,
                "/Apps/minima",
                Some(DROPBOX_KEY),
                None,
            )
            .unwrap();
        let columns = column_names(&store);
        assert_eq!(
            columns,
            vec![
                "kind",
                "destination",
                "approved_at",
                "verification",
                "active",
                "app_key",
                "attempt_revision",
                "grant_id",
                "configuration_id",
                "consent_version",
                "consent_destination",
                "consent_categories",
                "journal_completed_at",
                "content_verification_epoch"
            ]
        );
        let forbidden = [
            "secret",
            "token",
            "credential",
            "password",
            "refresh",
            "access",
        ];
        for column in &columns {
            for word in forbidden {
                assert!(
                    !column.to_ascii_lowercase().contains(word),
                    "column {column} leaks {word}"
                );
            }
        }
        let debug = format!("{:?}", snapshot(&mut store)).to_ascii_lowercase();
        for word in forbidden {
            assert!(!debug.contains(word), "snapshot debug leaks {word}");
        }
    }

    // --- TASK-16: read_sync_settings -------------------------------------

    fn fake_secrets(backend: Arc<FakeBackend>) -> Arc<SecretStore> {
        Arc::new(SecretStore::with_backend(backend, SHORT_WAIT))
    }

    fn settings(provider: SyncProviderStore, secrets: Arc<SecretStore>) -> SyncSettingsState {
        SyncSettingsState::new(provider, secrets)
    }

    fn serialized(snapshot: &SyncSettingsSnapshot) -> serde_json::Value {
        serde_json::to_value(snapshot).expect("snapshot serializes")
    }

    /// A backend that cannot answer presence without interacting, modelling a
    /// platform without a prompt-free keyring read.
    ///
    /// It delegates the ordinary operations to a [`FakeBackend`] so a test can
    /// persist a real description, but keeps the trait's fail-closed
    /// capability and `peek` defaults: a startup snapshot must never ask it.
    struct UnsupportedBackend {
        inner: Arc<FakeBackend>,
    }

    impl UnsupportedBackend {
        fn new(inner: Arc<FakeBackend>) -> Self {
            Self { inner }
        }
    }

    impl SecretBackend for UnsupportedBackend {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.inner.read(account)
        }

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            self.inner.write(account, secret)
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            self.inner.erase(account)
        }

        fn probe(&self) -> Result<(), BackendError> {
            self.inner.probe()
        }

        fn label(&self) -> &'static str {
            "unsupported-test"
        }
    }

    #[test]
    fn read_retains_a_locked_row_without_an_interactive_read() {
        let backend = FakeBackend::locked();
        let secrets = fake_secrets(Arc::clone(&backend));
        let mut provider = store();
        provider
            .approve(ProviderKind::Webdav, "https://example.com/dav", None, None)
            .unwrap();
        let address = grant_address(&provider.snapshot().unwrap().remove(0));
        assert_eq!(
            secrets.store(
                &address,
                &SecretCredential::WebdavBearer(SENTINEL_TOKEN.to_string())
            ),
            SecretOutcome::Stored
        );
        let state = settings(provider, Arc::clone(&secrets));

        let value = serialized(&state.snapshot().unwrap());

        // A locked entry cannot be answered prompt-free, so the snapshot fails
        // closed to unavailable storage while still describing the row.
        assert_eq!(value["secureStorage"], "unavailable");
        assert_eq!(value["provider"]["kind"], "webdav");
        assert_eq!(value["provider"]["destination"], "https://example.com/dav");
        assert_eq!(value["provider"]["credentialPresent"], false);
        assert!(value["provider"]["webdavAuthMode"].is_null());
        assert_eq!(backend.reads(), 0, "startup never unlocks or prompts");
        assert_eq!(backend.peeks(), 1, "one prompt-free presence answer");
        assert_eq!(secrets.loads(), 0);
    }

    #[test]
    fn read_without_a_prompt_free_backend_fails_closed_and_keeps_the_row() {
        let backend = FakeBackend::new();
        let secrets: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
            Arc::new(UnsupportedBackend::new(Arc::clone(&backend))),
            SHORT_WAIT,
        ));
        let mut provider = store();
        provider
            .approve(
                ProviderKind::Dropbox,
                "/Apps/minima",
                Some(DROPBOX_KEY),
                None,
            )
            .unwrap();
        let address = grant_address(&provider.snapshot().unwrap().remove(0));
        assert_eq!(
            secrets.store(
                &address,
                &SecretCredential::DropboxRefreshToken("refresh".to_string())
            ),
            SecretOutcome::Stored
        );
        let state = settings(provider, Arc::clone(&secrets));

        let value = serialized(&state.snapshot().unwrap());

        assert_eq!(value["secureStorage"], "unavailable");
        assert_eq!(value["provider"]["kind"], "dropbox");
        assert_eq!(value["provider"]["appKey"], DROPBOX_KEY);
        assert_eq!(value["provider"]["credentialPresent"], false);
        assert!(value["provider"]["webdavAuthMode"].is_null());
        assert_eq!(backend.reads(), 0);
        assert_eq!(backend.peeks(), 0, "an unsupported backend is never asked");
        assert_eq!(backend.probes(), 0);
        assert_eq!(backend.writes(), 1, "only the fixture write happened");
    }

    #[test]
    fn read_without_a_prompt_free_backend_reports_unavailable_storage() {
        let backend = FakeBackend::new();
        let secrets: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
            Arc::new(UnsupportedBackend::new(Arc::clone(&backend))),
            SHORT_WAIT,
        ));
        let state = settings(store(), secrets);

        let value = serialized(&state.snapshot().unwrap());

        assert_eq!(value["secureStorage"], "unavailable");
        assert!(value["provider"].is_null());
        assert_eq!(backend.probes(), 0);
        assert_eq!(backend.reads(), 0);
        assert_eq!(backend.peeks(), 0);
    }

    #[test]
    fn read_on_a_fresh_database_returns_no_provider_and_loads_no_credential() {
        let backend = FakeBackend::new();
        let secrets = fake_secrets(Arc::clone(&backend));
        let state = settings(store(), Arc::clone(&secrets));

        let snapshot = state.snapshot().expect("empty snapshot");

        assert_eq!(
            serialized(&snapshot),
            serde_json::json!({
                "secureStorage": "available",
                "provider": null,
                "consent": null,
                "lastSuccess": null,
                "admissionWatermark": "0"
            })
        );
        assert_eq!(secrets.loads(), 0, "no credential load");
        assert_eq!(backend.reads(), 0, "no credential load or presence read");
        assert_eq!(backend.writes(), 0);
        assert_eq!(backend.erases(), 0);
        assert_eq!(backend.probes(), 1, "one reachability probe");
    }

    #[test]
    fn read_without_a_credential_backend_still_answers_ok() {
        let secrets: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
            FakeBackend::failing(BackendError::Unavailable),
            SHORT_WAIT,
        ));
        let state = settings(store(), secrets);

        let snapshot = state.snapshot().expect("a missing backend is not an error");

        let value = serialized(&snapshot);
        assert_eq!(value["secureStorage"], "unavailable");
        assert!(value["provider"].is_null());
    }

    #[test]
    fn read_on_a_locked_database_reports_storage_error_without_credential_access() {
        let path = temp_path("settings-locked");
        let provider = SyncProviderStore::open(&path).unwrap();
        // Fail fast instead of waiting the production five-second bound.
        provider.0.busy_timeout(Duration::from_millis(50)).unwrap();
        let backend = FakeBackend::new();
        let state = settings(provider, fake_secrets(Arc::clone(&backend)));

        let blocker = Connection::open(&path).unwrap();
        blocker.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let result = state.snapshot();
        blocker.execute_batch("ROLLBACK").unwrap();
        drop(blocker);
        std::fs::remove_file(&path).unwrap();

        let Err(error) = result else {
            panic!("a locked database must not answer");
        };
        assert_eq!(error.code, SyncErrorCode::StorageError);
        assert_eq!(backend.probes(), 0);
        assert_eq!(backend.reads(), 0);
        assert_eq!(backend.writes(), 0);
    }

    #[test]
    fn read_reports_the_webdav_record_without_any_credential_value() {
        let backend = FakeBackend::new();
        let secrets = fake_secrets(Arc::clone(&backend));
        let mut provider = store();
        provider
            .approve(ProviderKind::Webdav, "https://example.com/dav", None, None)
            .unwrap();
        let address = grant_address(&provider.snapshot().unwrap().remove(0));
        assert_eq!(
            secrets.store(
                &address,
                &SecretCredential::WebdavBearer(SENTINEL_TOKEN.to_string())
            ),
            SecretOutcome::Stored
        );
        let state = settings(provider, Arc::clone(&secrets));

        let value = serialized(&state.snapshot().unwrap());

        assert_eq!(
            value,
            serde_json::json!({
                "secureStorage": "available",
                "provider": {
                    "kind": "webdav",
                    "destination": "https://example.com/dav",
                    "verification": "unverified",
                    "active": false,
                    "appKey": null,
                    "webdavAuthMode": "bearer",
                    "credentialPresent": true
                },
                "consent": null,
                "lastSuccess": null,
                "admissionWatermark": "0"
            })
        );
        // Presence is decided from envelope metadata: one prompt-free peek,
        // never an unlock-capable read or a credential load.
        assert_eq!(backend.peeks(), 1);
        assert_eq!(backend.reads(), 0);
        assert_eq!(backend.probes(), 0);
        assert_eq!(secrets.loads(), 0, "presence never loads the credential");
        let text = value.to_string();
        assert!(
            !text.contains(SENTINEL_TOKEN),
            "snapshot leaks the bearer token"
        );
        assert!(!text.contains("SENTINEL-PASSWORD"));
    }

    #[test]
    fn read_reports_the_dropbox_app_key_but_no_credential() {
        let backend = FakeBackend::new();
        let secrets = fake_secrets(Arc::clone(&backend));
        let mut provider = store();
        provider
            .approve(
                ProviderKind::Dropbox,
                "/Apps/minima",
                Some(DROPBOX_KEY),
                None,
            )
            .unwrap();
        let state = settings(provider, Arc::clone(&secrets));

        let value = serialized(&state.snapshot().unwrap());

        assert_eq!(value["provider"]["kind"], "dropbox");
        assert_eq!(value["provider"]["appKey"], DROPBOX_KEY);
        assert!(value["provider"]["webdavAuthMode"].is_null());
        assert_eq!(value["provider"]["credentialPresent"], false);
        assert_eq!(
            backend.peeks(),
            1,
            "prompt-free presence, never a credential read"
        );
        assert_eq!(backend.reads(), 0);
        assert_eq!(secrets.loads(), 0);
    }

    #[test]
    fn read_prefers_the_active_row_over_an_inactive_sibling() {
        let mut provider = store();
        provider
            .approve(ProviderKind::Webdav, "https://example.com/dav", None, None)
            .unwrap();
        insert_raw(
            &provider,
            "dropbox",
            "/Apps/minima",
            "verified",
            1,
            Some(DROPBOX_KEY),
        )
        .unwrap();
        let state = settings(provider, fake_secrets(FakeBackend::new()));

        let value = serialized(&state.snapshot().unwrap());

        assert_eq!(value["provider"]["kind"], "dropbox");
        assert_eq!(value["provider"]["active"], true);
    }

    // --- TASK-18: provider lifecycle commands ----------------------------

    use crate::sync_auth::{BeginError, ExchangeError};
    use crate::sync_secret::SecretBackend;
    use std::path::Path;

    const DAV: &str = "https://dav.example.test/books";
    const DROPBOX_FOLDER: &str = "/Apps/minima";
    const APP_KEY: &str = "public-client-key";
    const ACCESS: &str = "sl.ACCESS_SENTINEL";
    const REFRESH: &str = "REFRESH_SENTINEL";
    const OLD_BEARER: &str = "SENTINEL-OLD-BEARER";
    const NEW_BEARER: &str = "SENTINEL-NEW-BEARER";
    const PROVIDER_PASSWORD: &str = "SENTINEL-PASSWORD";

    fn basic_credential(password: &str) -> SecretCredential {
        SecretCredential::WebdavBasic {
            username: "reader".to_string(),
            password: password.to_string(),
        }
    }

    fn dav_input(destination: &str, password: &str) -> ConnectInput {
        ConnectInput::Webdav {
            destination: destination.to_string(),
            credential: WebdavCredential::Basic {
                username: "reader".to_string(),
                password: password.to_string(),
            },
        }
    }

    fn dav_reauthorize(password: &str) -> ReauthorizeInput {
        ReauthorizeInput::Webdav {
            credential: WebdavCredential::Basic {
                username: "reader".to_string(),
                password: password.to_string(),
            },
        }
    }

    fn rows(path: &Path) -> Vec<SyncProviderRow> {
        SyncProviderStore::open(path)
            .expect("provider store")
            .snapshot()
            .expect("snapshot")
    }

    fn row(path: &Path, kind: ProviderKind) -> SyncProviderRow {
        rows(path)
            .into_iter()
            .find(|row| row.kind == kind)
            .expect("provider row")
    }

    /// Seed a provider exactly as a completed setup leaves it.
    fn seed_verified(path: &Path, kind: ProviderKind, destination: &str, app_key: Option<&str>) {
        let mut store = SyncProviderStore::open(path).expect("provider store");
        assert!(store
            .approve(kind, destination, app_key, None)
            .expect("approve"));
        let approved = store
            .snapshot()
            .expect("snapshot")
            .into_iter()
            .find(|row| row.kind == kind)
            .expect("approved row");
        assert!(store
            .record_verification_success(&approved)
            .expect("verify"));
    }

    /// Resolve the credential address the row currently publishes.
    fn grant_address(row: &SyncProviderRow) -> CredentialAddress {
        CredentialAddress::new(
            provider_key(row.kind),
            row.grant_id.as_deref().expect("a grant id"),
        )
        .expect("a valid grant address")
    }

    /// Resolve the address of the current row for `kind` from a fresh read.
    fn stored_address(path: &Path, kind: ProviderKind) -> CredentialAddress {
        let store = SyncProviderStore::open(path).expect("provider store");
        let row = store
            .snapshot()
            .expect("snapshot")
            .into_iter()
            .find(|row| row.kind == kind)
            .expect("provider row");
        grant_address(&row)
    }

    /// Store `credential` at the row's current grant address and return it.
    fn seed_secret(
        setup: &fake::TestSetup,
        kind: ProviderKind,
        credential: &SecretCredential,
    ) -> CredentialAddress {
        let address = stored_address(&setup.path, kind);
        assert_eq!(
            setup.secrets.store(&address, credential),
            SecretOutcome::Stored
        );
        address
    }

    #[test]
    fn a_probe_that_accepts_the_stale_write_fails_the_connection() {
        let mut script = fake::webdav_connect_script();
        script[4] = fake::ok(fake::reply(204));
        let (setup, _backend) = fake::plain(
            "stale-write-accepted",
            fake::ScriptedProbes::new(script),
            fake::ScriptedFlow::new(Vec::new()),
        );
        fake::block(
            setup
                .lifecycle
                .connect(dav_input(&format!("{DAV}/"), PROVIDER_PASSWORD)),
        )
        .expect_err("an accepted stale write fails the verification");
    }

    #[test]
    fn connect_webdav_proves_the_folder_commits_one_credential_and_activates() {
        let probes = fake::ScriptedProbes::new(fake::webdav_connect_script());
        let (setup, backend) = fake::plain(
            "connect-webdav",
            probes,
            fake::ScriptedFlow::new(Vec::new()),
        );
        let generation = setup.session.current();

        let session = fake::block(
            setup
                .lifecycle
                .connect(dav_input(&format!("{DAV}/"), PROVIDER_PASSWORD)),
        )
        .expect("a 207 folder activates");

        // The canonical destination is returned, never the caller spelling.
        assert_eq!(session.kind, ProviderKind::Webdav);
        assert_eq!(session.destination, DAV);
        assert_eq!(session.session, generation + 1);

        // The folder check runs first, on the canonical destination.
        let requests = setup.probes.requests();
        assert_eq!(requests[0].method, "PROPFIND");
        assert_eq!(requests[0].url, DAV);
        assert_eq!(
            requests[0].headers.get("depth").map(String::as_str),
            Some("0")
        );

        // The transient credential reaches the folder check and the probe and
        // is stored exactly once.
        let calls = setup.probes.calls();
        assert_eq!(calls.len(), 2);
        assert!(calls
            .iter()
            .all(|(kind, credential)| *kind == ProviderKind::Webdav
                && *credential == basic_credential(PROVIDER_PASSWORD)));
        assert_eq!(backend.writes(), 1);
        let address = stored_address(&setup.path, ProviderKind::Webdav);
        assert_eq!(
            setup.secrets.load(&address),
            SecretOutcome::Loaded(basic_credential(PROVIDER_PASSWORD))
        );

        let stored = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(stored.destination, DAV);
        assert_eq!(stored.verification, Verification::Verified);
        assert!(stored.active);

        let text = serde_json::to_value(&session)
            .expect("session serializes")
            .to_string();
        assert!(!text.contains(PROVIDER_PASSWORD));
        assert!(!text.contains("reader"));
    }

    #[test]
    fn connect_webdav_maps_folder_rejections_to_a_failed_row_without_a_credential() {
        for status in [401u16, 403] {
            let probes = fake::ScriptedProbes::new(vec![fake::ok(fake::reply(status))]);
            let (setup, backend) = fake::plain(
                &format!("connect-webdav-{status}"),
                probes,
                fake::ScriptedFlow::new(Vec::new()),
            );

            let error = fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
                .expect_err("a rejected credential must not activate");

            assert_eq!(error.code, SyncErrorCode::ReauthorizationRequired);
            let stored = row(&setup.path, ProviderKind::Webdav);
            assert_eq!(stored.verification, Verification::Failed);
            assert!(!stored.active);
            assert!(stored.grant_id.is_some());
            assert_eq!(backend.writes(), 0);
            assert_eq!(backend.erases(), 0);
            assert_eq!(setup.session.current(), 1);
        }
    }

    #[test]
    fn connect_webdav_maps_unusable_folders_and_transport_failures() {
        for status in [404u16, 200, 301] {
            let probes = fake::ScriptedProbes::new(vec![fake::ok(fake::reply(status))]);
            let (setup, backend) = fake::plain(
                &format!("connect-webdav-status-{status}"),
                probes,
                fake::ScriptedFlow::new(Vec::new()),
            );

            let error = fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
                .expect_err("only 207 proves a collection");

            assert_eq!(error.code, SyncErrorCode::WebdavFolderUnusable);
            let stored = row(&setup.path, ProviderKind::Webdav);
            assert_eq!(stored.verification, Verification::Failed);
            assert!(!stored.active);
            assert_eq!(backend.writes(), 0);
        }

        let probes =
            fake::ScriptedProbes::new(vec![fake::failure(SyncErrorCode::ProviderRequestFailed)]);
        let (setup, backend) = fake::plain(
            "connect-webdav-transport",
            probes,
            fake::ScriptedFlow::new(Vec::new()),
        );
        let error = fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            .expect_err("a transport failure proves nothing");
        assert_eq!(error.code, SyncErrorCode::ProviderRequestFailed);
        let stored = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(stored.verification, Verification::Failed);
        assert!(!stored.active);
        assert_eq!(backend.writes(), 0);
    }

    #[test]
    fn connect_webdav_verification_failure_persists_failed_and_commits_no_credential() {
        // The folder check succeeds, the probe readback carries a weak
        // validator, and the cleanup delete is still attempted.
        let probes = fake::ScriptedProbes::new(vec![
            fake::ok(fake::reply(207)),
            fake::ok(fake::reply(201)),
            fake::ok(fake::read_reply("minima-probe-create", "W/\"weak\"")),
            fake::ok(fake::reply(204)),
        ]);
        let (setup, backend) = fake::plain(
            "connect-webdav-verification",
            probes,
            fake::ScriptedFlow::new(Vec::new()),
        );
        let generation = setup.session.current();

        let error = fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            .expect_err("a weak validator is not conditional semantics");

        assert_eq!(error.code, SyncErrorCode::VerificationFailed);
        let stored = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(stored.verification, Verification::Failed);
        assert!(!stored.active);
        assert_eq!(setup.probes.cleanup_count(), 1);
        // A failed setup commits no secret and issues no session.
        assert_eq!(backend.erases(), 1);
        let address = grant_address(&stored);
        assert_eq!(setup.secrets.load(&address), SecretOutcome::Absent);
        assert_eq!(setup.session.current(), generation);
    }

    #[test]
    fn connect_dropbox_commits_only_the_refresh_token_after_verification() {
        let probes = fake::ScriptedProbes::new(fake::dropbox_probe_script());
        let (setup, backend) = fake::plain(
            "connect-dropbox",
            probes,
            fake::ScriptedFlow::new(vec![fake::FlowStep::Granted {
                access: ACCESS,
                refresh: REFRESH,
            }]),
        );
        let generation = setup.session.current();

        let session = fake::block(setup.lifecycle.connect(ConnectInput::Dropbox {
            destination: DROPBOX_FOLDER.to_string(),
            app_key: APP_KEY.to_string(),
        }))
        .expect("a verified grant activates");

        assert_eq!(session.kind, ProviderKind::Dropbox);
        assert_eq!(session.destination, DROPBOX_FOLDER);
        assert_eq!(session.session, generation + 1);
        assert_eq!(setup.flow.begins(), 1, "exactly one authorization flow");
        assert_eq!(setup.flow.launches(), 1, "the browser opens exactly once");
        assert!(!setup.flow.is_pending(), "the flow slot is released");

        // The probe authenticates with the short-lived access token.
        let calls = setup.probes.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, ProviderKind::Dropbox);
        assert_eq!(
            calls[0].1,
            SecretCredential::DropboxRefreshToken(ACCESS.to_string())
        );

        // Only the refresh token is committed; the access token never leaves
        // native memory. The address is the never-reused grant address.
        let activated = row(&setup.path, ProviderKind::Dropbox);
        let address = grant_address(&activated);
        let stored = setup.secrets.load(&address);
        assert_eq!(
            stored,
            SecretOutcome::Loaded(SecretCredential::DropboxRefreshToken(REFRESH.to_string()))
        );
        assert_eq!(backend.writes(), 1);
        // The keyring account name is native-only; the fixture repeats it here
        // to assert on the stored bytes without exposing it through the port.
        let raw = backend.raw(&address.account());
        let rendered = String::from_utf8_lossy(&raw);
        assert!(rendered.contains(REFRESH));
        assert!(!rendered.contains(ACCESS));

        let row = row(&setup.path, ProviderKind::Dropbox);
        assert_eq!(row.app_key.as_deref(), Some(APP_KEY));
        assert_eq!(row.verification, Verification::Verified);
        assert!(row.active);

        let text = serde_json::to_value(&session)
            .expect("session serializes")
            .to_string();
        assert!(!text.contains(ACCESS));
        assert!(!text.contains(REFRESH));
    }

    #[test]
    fn connect_dropbox_maps_denial_cancellation_timeout_and_token_rejections() {
        let cases = [
            (fake::FlowStep::Denied, SyncErrorCode::AuthorizationDenied),
            (fake::FlowStep::Cancelled, SyncErrorCode::Cancelled),
            (fake::FlowStep::TimedOut, SyncErrorCode::TimedOut),
            (
                fake::FlowStep::Rejected(ExchangeError::ReauthorizationRequired),
                SyncErrorCode::ReauthorizationRequired,
            ),
            (
                fake::FlowStep::Rejected(ExchangeError::ReplyTooLarge),
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                fake::FlowStep::Rejected(ExchangeError::Transport),
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                fake::FlowStep::Refused(BeginError::PortUnavailable),
                SyncErrorCode::PortUnavailable,
            ),
            (
                fake::FlowStep::Refused(BeginError::AuthorizationInProgress),
                SyncErrorCode::AuthorizationInProgress,
            ),
        ];
        for (index, (step, expected)) in cases.into_iter().enumerate() {
            let refused = matches!(step, fake::FlowStep::Refused(_));
            let probes = fake::ScriptedProbes::new(Vec::new());
            let (setup, backend) = fake::plain(
                &format!("connect-dropbox-{index}"),
                probes,
                fake::ScriptedFlow::new(vec![step]),
            );

            let error = fake::block(setup.lifecycle.connect(ConnectInput::Dropbox {
                destination: DROPBOX_FOLDER.to_string(),
                app_key: APP_KEY.to_string(),
            }))
            .expect_err("an incomplete authorization must not activate");

            assert_eq!(error.code, expected);
            assert_eq!(backend.writes(), 0, "no credential is committed");
            assert!(setup.probes.calls().is_empty(), "no probe runs");
            if refused {
                // A refused flow never reaches the approval, so it writes no row.
                assert!(rows(&setup.path).is_empty());
            } else {
                let stored = row(&setup.path, ProviderKind::Dropbox);
                assert_eq!(stored.verification, Verification::Unverified);
                assert!(!stored.active);
            }
            assert_eq!(setup.session.current(), 1);
            assert!(!setup.flow.is_pending());
        }
    }

    #[test]
    fn connect_dropbox_with_a_failed_approval_opens_no_browser() {
        let (setup, backend) = fake::plain(
            "connect-dropbox-approval-fails",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(vec![fake::FlowStep::Granted {
                access: ACCESS,
                refresh: REFRESH,
            }]),
        );
        // A trigger makes the approval insert fail the way a storage fault
        // would, after the address was reserved and the flow slot taken.
        Connection::open(&setup.path)
            .expect("second connection")
            .execute_batch(
                "CREATE TRIGGER refuse_approval BEFORE INSERT ON sync_provider
                 BEGIN SELECT RAISE(ABORT, 'refused'); END;",
            )
            .expect("trigger");

        let error = fake::block(setup.lifecycle.connect(ConnectInput::Dropbox {
            destination: DROPBOX_FOLDER.to_string(),
            app_key: APP_KEY.to_string(),
        }))
        .expect_err("a failed approval must not continue");

        assert_eq!(error.code, SyncErrorCode::StorageError);
        assert_eq!(setup.flow.launches(), 0, "no browser before the approval");
        assert!(!setup.flow.is_pending(), "the flow slot is released");
        assert!(rows(&setup.path).is_empty());
        assert_eq!(backend.writes(), 0);
        let reservations: i64 = Connection::open(&setup.path)
            .expect("second connection")
            .query_row("SELECT count(*) FROM sync_retired_credential", [], |row| {
                row.get(0)
            })
            .expect("ledger count");
        assert_eq!(reservations, 0, "the reservation is abandoned");
    }

    #[test]
    fn connect_dropbox_launch_failure_releases_the_slot_and_the_reservation() {
        let (setup, backend) = fake::plain(
            "connect-dropbox-launch-fails",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(vec![fake::FlowStep::LaunchFails]),
        );

        let error = fake::block(setup.lifecycle.connect(ConnectInput::Dropbox {
            destination: DROPBOX_FOLDER.to_string(),
            app_key: APP_KEY.to_string(),
        }))
        .expect_err("a browser that cannot open ends the setup");

        assert_eq!(error.code, SyncErrorCode::AuthorizationDenied);
        assert_eq!(setup.flow.launches(), 1);
        assert!(!setup.flow.is_pending(), "the flow slot is released");
        assert!(!row(&setup.path, ProviderKind::Dropbox).active);
        assert_eq!(backend.writes(), 0);
    }

    #[test]
    fn reauthorize_dropbox_launch_failure_restores_the_previous_row() {
        let (setup, _backend) = fake::plain(
            "reauthorize-dropbox-launch-fails",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(vec![fake::FlowStep::LaunchFails]),
        );
        seed_verified(
            &setup.path,
            ProviderKind::Dropbox,
            DROPBOX_FOLDER,
            Some(APP_KEY),
        );
        let address = seed_secret(
            &setup,
            ProviderKind::Dropbox,
            &SecretCredential::DropboxRefreshToken(REFRESH.to_string()),
        );

        let error = fake::block(setup.lifecycle.reauthorize(ReauthorizeInput::Dropbox))
            .expect_err("a browser that cannot open ends the reauthorization");

        assert_eq!(error.code, SyncErrorCode::AuthorizationDenied);
        assert!(!setup.flow.is_pending(), "the flow slot is released");
        let restored = row(&setup.path, ProviderKind::Dropbox);
        assert_eq!(restored.verification, Verification::Verified);
        assert!(restored.active);
        assert_eq!(grant_address(&restored), address);
        assert_eq!(
            setup.secrets.load(&address),
            SecretOutcome::Loaded(SecretCredential::DropboxRefreshToken(REFRESH.to_string()))
        );
    }

    #[test]
    fn connect_rejects_invalid_setup_input_without_any_io() {
        let cases = [
            (
                ConnectInput::Webdav {
                    destination: "http://dav.example.test/books".to_string(),
                    credential: WebdavCredential::Bearer {
                        token: NEW_BEARER.to_string(),
                    },
                },
                SyncErrorCode::InvalidDestination,
            ),
            (
                ConnectInput::Webdav {
                    destination: DAV.to_string(),
                    credential: WebdavCredential::Bearer {
                        token: String::new(),
                    },
                },
                SyncErrorCode::InvalidCredential,
            ),
            (
                ConnectInput::Webdav {
                    destination: DAV.to_string(),
                    credential: WebdavCredential::Basic {
                        username: String::new(),
                        password: PROVIDER_PASSWORD.to_string(),
                    },
                },
                SyncErrorCode::InvalidCredential,
            ),
            (
                ConnectInput::Dropbox {
                    destination: DROPBOX_FOLDER.to_string(),
                    app_key: String::new(),
                },
                SyncErrorCode::InvalidAppKey,
            ),
            (
                ConnectInput::Dropbox {
                    destination: "Apps/minima".to_string(),
                    app_key: APP_KEY.to_string(),
                },
                SyncErrorCode::InvalidDestination,
            ),
        ];
        for (index, (input, expected)) in cases.into_iter().enumerate() {
            let probes = fake::ScriptedProbes::new(Vec::new());
            let (setup, backend) = fake::plain(
                &format!("connect-invalid-{index}"),
                probes,
                fake::ScriptedFlow::new(Vec::new()),
            );

            let error = fake::block(setup.lifecycle.connect(input)).expect_err("invalid input");
            assert_eq!(error.code, expected);
            assert!(rows(&setup.path).is_empty());
            assert_eq!(backend.reads(), 0);
            assert_eq!(backend.writes(), 0);
            assert_eq!(backend.erases(), 0);
            assert_eq!(setup.probes.calls().len(), 0);
            assert_eq!(setup.flow.begins(), 0);
        }
    }

    #[test]
    fn connect_while_a_flow_is_pending_is_rejected_and_the_first_flow_completes() {
        let gate = fake::Gate::new();
        let flow = fake::ScriptedFlow::gated(
            vec![fake::FlowStep::Granted {
                access: ACCESS,
                refresh: REFRESH,
            }],
            Arc::clone(&gate),
        );
        let (setup, backend) = fake::plain(
            "connect-pending",
            fake::ScriptedProbes::new(fake::dropbox_probe_script()),
            flow.clone(),
        );

        let first = {
            let lifecycle = Arc::clone(&setup.lifecycle);
            std::thread::spawn(move || {
                fake::block(lifecycle.connect(ConnectInput::Dropbox {
                    destination: DROPBOX_FOLDER.to_string(),
                    app_key: APP_KEY.to_string(),
                }))
            })
        };
        gate.wait_started();

        // The same lifecycle owns the pending flow, so the second setup sees
        // the registry gate without touching the store.
        let second = fake::block(setup.lifecycle.connect(ConnectInput::Dropbox {
            destination: DROPBOX_FOLDER.to_string(),
            app_key: APP_KEY.to_string(),
        }))
        .expect_err("a second setup is refused while one flow is pending");
        assert_eq!(second.code, SyncErrorCode::AuthorizationInProgress);
        assert_eq!(backend.writes(), 0, "the refusal wrote nothing");
        assert_eq!(flow.launches(), 1, "the refused setup opened no browser");

        gate.release();
        let session = first.join().expect("thread").expect("first flow completes");
        assert_eq!(session.destination, DROPBOX_FOLDER);
        assert_eq!(flow.begins(), 1);
    }

    #[test]
    fn reauthorize_webdav_replaces_the_credential_and_advances_the_generation() {
        // Reauthorize runs the same folder check and probe as a connect.
        let (setup, backend) = fake::plain(
            "reauthorize-webdav",
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
        );
        seed_verified(&setup.path, ProviderKind::Webdav, DAV, None);
        let previous_address =
            seed_secret(&setup, ProviderKind::Webdav, &basic_credential(OLD_BEARER));
        let writes = backend.writes();
        let generation = setup.session.current();

        let session = fake::block(setup.lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)))
            .expect("a proven credential is installed");

        assert_eq!(session.session, generation + 1);
        assert_eq!(session.destination, DAV);
        let row = row(&setup.path, ProviderKind::Webdav);
        let address = grant_address(&row);
        assert_ne!(address, previous_address);
        assert_eq!(
            setup.secrets.load(&address),
            SecretOutcome::Loaded(basic_credential(NEW_BEARER))
        );
        assert_eq!(setup.secrets.load(&previous_address), SecretOutcome::Absent);
        assert_eq!(backend.writes(), writes + 1);
        assert_eq!(row.verification, Verification::Verified);
        assert!(row.active);
    }

    #[test]
    fn reauthorize_failure_keeps_the_previous_credential_and_row_state() {
        let (setup, _backend) = fake::plain(
            "reauthorize-failure",
            fake::ScriptedProbes::new(vec![fake::ok(fake::reply(401))]),
            fake::ScriptedFlow::new(Vec::new()),
        );
        seed_verified(&setup.path, ProviderKind::Webdav, DAV, None);
        let address = seed_secret(&setup, ProviderKind::Webdav, &basic_credential(OLD_BEARER));
        let generation = setup.session.current();

        let error = fake::block(setup.lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)))
            .expect_err("a rejected credential must not replace the stored one");

        assert_eq!(error.code, SyncErrorCode::ReauthorizationRequired);
        assert_eq!(
            setup.secrets.load(&address),
            SecretOutcome::Loaded(basic_credential(OLD_BEARER))
        );
        let row = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(row.verification, Verification::Verified);
        assert!(row.active);
        assert_eq!(grant_address(&row), address);
        assert_eq!(setup.session.current(), generation);
    }

    #[test]
    fn reauthorize_credential_write_failure_compensates_the_row() {
        let backend = FakeBackend::new();
        let write_failing: Arc<dyn SecretBackend> = Arc::new(WriteFailingBackend {
            inner: Arc::clone(&backend),
        });
        let setup = fake::setup(
            "reauthorize-write-failure",
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
            write_failing,
        );
        seed_verified(&setup.path, ProviderKind::Webdav, DAV, None);
        let address = stored_address(&setup.path, ProviderKind::Webdav);
        // Seed through a plain store over the same backend: the injected
        // backend refuses every write, which is the failure under test.
        {
            let seeding: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
                Arc::clone(&backend) as Arc<dyn SecretBackend>,
                Duration::from_millis(100),
            ));
            assert_eq!(
                seeding.store(&address, &basic_credential(OLD_BEARER)),
                SecretOutcome::Stored
            );
        }
        let generation = setup.session.current();

        let error = fake::block(setup.lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)))
            .expect_err("a refused write must not activate");

        assert_eq!(error.code, SyncErrorCode::SecureStorageError);
        // The compensation CAS restored the pre-reauthorize pair and the
        // previous credential is still the stored one.
        let row = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(row.verification, Verification::Verified);
        assert!(row.active);
        assert_eq!(grant_address(&row), address);
        assert_eq!(
            setup.secrets.load(&address),
            SecretOutcome::Loaded(basic_credential(OLD_BEARER))
        );
        assert_eq!(setup.session.current(), generation);
        assert_eq!(backend.writes(), 1, "only the seeded write succeeded");
    }

    #[test]
    fn cancel_resolves_a_pending_flow_and_is_a_no_op_otherwise() {
        let (setup, backend) = fake::plain(
            "cancel-none",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(Vec::new()),
        );

        assert!(!setup.lifecycle.cancel());
        assert_eq!(setup.flow.cancels(), 1);
        assert_eq!(backend.reads(), 0);
        assert_eq!(backend.writes(), 0);
        assert_eq!(backend.erases(), 0);
        assert_eq!(backend.probes(), 0);
        assert!(rows(&setup.path).is_empty());

        // With a pending flow the cancel resolves the waiting invocation.
        let gate = fake::Gate::new();
        let (setup, backend) = fake::plain(
            "cancel-pending",
            fake::ScriptedProbes::new(fake::dropbox_probe_script()),
            fake::ScriptedFlow::gated(
                vec![fake::FlowStep::Granted {
                    access: ACCESS,
                    refresh: REFRESH,
                }],
                Arc::clone(&gate),
            ),
        );
        let pending = {
            let lifecycle = Arc::clone(&setup.lifecycle);
            std::thread::spawn(move || {
                fake::block(lifecycle.connect(ConnectInput::Dropbox {
                    destination: DROPBOX_FOLDER.to_string(),
                    app_key: APP_KEY.to_string(),
                }))
            })
        };
        gate.wait_started();

        assert!(setup.lifecycle.cancel());
        assert_eq!(setup.flow.cancels(), 1);

        let error = pending.join().expect("thread").expect_err("cancelled flow");
        assert_eq!(error.code, SyncErrorCode::Cancelled);
        assert_eq!(backend.writes(), 0);
        assert_eq!(setup.session.current(), 1);
    }

    /// Run `connect` on its own thread and hand back its result as it arrives, so
    /// a test can require it to end while the provider still holds its reply.
    fn connect_apart(
        setup: &fake::TestSetup,
        input: ConnectInput,
    ) -> std::sync::mpsc::Receiver<Result<ProviderSession, SyncError>> {
        let (done, result) = std::sync::mpsc::channel();
        let lifecycle = Arc::clone(&setup.lifecycle);
        std::thread::spawn(move || {
            let _ = done.send(fake::block(lifecycle.connect(input)));
        });
        result
    }

    /// More than a cancelled setup may take, far less than a silent provider does.
    const PROMPTLY: Duration = Duration::from_secs(5);

    #[test]
    fn cancel_ends_a_setup_whose_provider_does_not_answer() {
        let dropbox = || ConnectInput::Dropbox {
            destination: DROPBOX_FOLDER.to_string(),
            app_key: APP_KEY.to_string(),
        };
        let granted = || {
            vec![fake::FlowStep::Granted {
                access: ACCESS,
                refresh: REFRESH,
            }]
        };
        // The request that hangs: the Dropbox verification, the WebDAV folder
        // check and the WebDAV verification.
        let cases = [
            (
                "dropbox-probe",
                dropbox(),
                granted(),
                fake::dropbox_probe_script(),
                1,
            ),
            (
                "webdav-folder",
                dav_input(DAV, PROVIDER_PASSWORD),
                Vec::new(),
                fake::webdav_connect_script(),
                1,
            ),
            (
                "webdav-probe",
                dav_input(DAV, PROVIDER_PASSWORD),
                Vec::new(),
                fake::webdav_connect_script(),
                2,
            ),
        ];
        for (name, input, steps, script, held) in cases {
            let gate = fake::Gate::new();
            let (setup, _backend) = fake::plain(
                &format!("cancel-{name}"),
                fake::ScriptedProbes::gated_after(script, Arc::clone(&gate), held),
                fake::ScriptedFlow::new(steps),
            );
            let result = connect_apart(&setup, input);
            gate.wait_started();

            let cancelled = setup.lifecycle.cancel();
            let ended = result.recv_timeout(PROMPTLY);
            gate.release();

            assert!(cancelled, "{name}: the setup was still running");
            let error = ended
                .unwrap_or_else(|_| panic!("{name}: the setup ends without the provider"))
                .expect_err("a cancelled setup");
            assert_eq!(error.code, SyncErrorCode::Cancelled, "{name}");
            let stored = rows(&setup.path).remove(0);
            assert_eq!(stored.verification, Verification::Unverified, "{name}");
            assert!(!stored.active, "{name}");
            assert_eq!(
                setup.secrets.load(&grant_address(&stored)),
                SecretOutcome::Absent,
                "{name}"
            );
            assert_eq!(setup.session.current(), 1, "{name}");
            assert!(
                !setup.lifecycle.cancel(),
                "{name}: nothing is left to cancel"
            );
        }
    }

    #[test]
    fn a_cancelled_verification_still_removes_its_probe_object() {
        let gate = fake::Gate::new();
        let (setup, _backend) = fake::plain(
            "cancel-probe-cleanup",
            fake::ScriptedProbes::gated_after(fake::webdav_connect_script(), Arc::clone(&gate), 2),
            fake::ScriptedFlow::new(Vec::new()),
        );
        let result = connect_apart(&setup, dav_input(DAV, PROVIDER_PASSWORD));
        gate.wait_started();
        assert!(setup.lifecycle.cancel());
        assert!(result
            .recv_timeout(PROMPTLY)
            .expect("a prompt end")
            .is_err());

        gate.release();

        let started = Instant::now();
        while setup.probes.cleanup_count() == 0 && started.elapsed() < PROMPTLY {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(setup.probes.cleanup_count(), 1);
    }

    #[test]
    fn a_cancelled_reauthorization_keeps_the_previous_credential() {
        let gate = fake::Gate::new();
        let (setup, _backend) = fake::plain(
            "cancel-reauthorize",
            fake::ScriptedProbes::gated(fake::webdav_connect_script(), Arc::clone(&gate)),
            fake::ScriptedFlow::new(Vec::new()),
        );
        seed_verified(&setup.path, ProviderKind::Webdav, DAV, None);
        let address = seed_secret(&setup, ProviderKind::Webdav, &basic_credential(OLD_BEARER));
        let (done, result) = std::sync::mpsc::channel();
        let lifecycle = Arc::clone(&setup.lifecycle);
        std::thread::spawn(move || {
            let _ = done.send(fake::block(
                lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)),
            ));
        });
        gate.wait_started();

        let cancelled = setup.lifecycle.cancel();
        let ended = result.recv_timeout(PROMPTLY);
        gate.release();

        assert!(cancelled);
        let error = ended.expect("a prompt end").expect_err("cancelled");
        assert_eq!(error.code, SyncErrorCode::Cancelled);
        let stored = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(stored.verification, Verification::Verified);
        assert!(stored.active);
        assert_eq!(
            setup.secrets.load(&address),
            SecretOutcome::Loaded(basic_credential(OLD_BEARER))
        );
    }

    #[test]
    fn a_cancel_during_the_credential_write_activates_nothing() {
        let backend = FakeBackend::new();
        let cancelling = Arc::new(CancellingBackend {
            inner: Arc::clone(&backend),
            lifecycle: std::sync::OnceLock::new(),
        });
        let setup = fake::setup(
            "cancel-store",
            fake::ScriptedProbes::new(fake::dropbox_probe_script()),
            fake::ScriptedFlow::new(vec![fake::FlowStep::Granted {
                access: ACCESS,
                refresh: REFRESH,
            }]),
            Arc::clone(&cancelling) as Arc<dyn SecretBackend>,
        );
        let _ = cancelling.lifecycle.set(Arc::clone(&setup.lifecycle));

        let error = fake::block(setup.lifecycle.connect(ConnectInput::Dropbox {
            destination: DROPBOX_FOLDER.to_string(),
            app_key: APP_KEY.to_string(),
        }))
        .expect_err("a cancelled setup");

        assert_eq!(error.code, SyncErrorCode::Cancelled);
        let stored = row(&setup.path, ProviderKind::Dropbox);
        assert!(!stored.active);
        assert_eq!(backend.writes(), 1);
        assert_eq!(
            setup.secrets.load(&grant_address(&stored)),
            SecretOutcome::Absent,
            "the written credential is removed"
        );
    }

    /// Token endpoint that accepts the request and never answers.
    struct SilentTokenEndpoint(std::sync::mpsc::Sender<()>);

    impl TokenSender for SilentTokenEndpoint {
        async fn post(
            &self,
            _endpoint: &str,
            _form: String,
        ) -> Result<crate::sync_auth::TokenReply, ExchangeError> {
            let _ = self.0.send(());
            std::future::pending().await
        }
    }

    /// Browser that grants every authorization at once.
    struct GrantingBrowser(Arc<crate::sync_auth::deep_link::DeepLinkInbox>);

    impl BrowserLauncher for GrantingBrowser {
        fn open(&self, url: &str) -> Result<(), ()> {
            let (_, state) = url.split_once("state=").ok_or(())?;
            self.0
                .deliver(&format!("minima://oauth?code=granted&state={state}"));
            Ok(())
        }
    }

    #[test]
    fn cancel_ends_a_token_exchange_that_gets_no_answer() {
        let (asked, exchange_started) = std::sync::mpsc::channel();
        let callback = Arc::new(crate::sync_auth::deep_link::DeepLinkInbox::default());
        let flow = BrowserFlow {
            registry: Arc::new(FlowRegistry::default()),
            sender: Arc::new(SilentTokenEndpoint(asked)),
            launcher: GrantingBrowser(Arc::clone(&callback)),
            callback,
        };
        let pending = flow.begin(APP_KEY).expect("a reserved flow");
        flow.launch(&pending).expect("an open browser");
        let (done, outcome) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = done.send(pending.wait());
        });
        exchange_started
            .recv_timeout(PROMPTLY)
            .expect("the exchange starts");

        assert!(flow.cancel());

        let outcome = outcome.recv_timeout(PROMPTLY).expect("a prompt end");
        assert!(matches!(outcome, AuthOutcome::Cancelled));
        assert!(!flow.is_pending(), "a new sign-in can start");
    }

    #[test]
    fn disconnect_cancels_a_pending_flow_then_revokes_without_erasing() {
        let gate = fake::Gate::new();
        let (setup, backend) = fake::plain(
            "disconnect-pending",
            fake::ScriptedProbes::new(fake::dropbox_probe_script()),
            fake::ScriptedFlow::gated(
                vec![fake::FlowStep::Granted {
                    access: ACCESS,
                    refresh: REFRESH,
                }],
                Arc::clone(&gate),
            ),
        );
        let pending = {
            let lifecycle = Arc::clone(&setup.lifecycle);
            std::thread::spawn(move || {
                fake::block(lifecycle.connect(ConnectInput::Dropbox {
                    destination: DROPBOX_FOLDER.to_string(),
                    app_key: APP_KEY.to_string(),
                }))
            })
        };
        gate.wait_started();
        let address = grant_address(&row(&setup.path, ProviderKind::Dropbox));

        fake::block(setup.lifecycle.disconnect(ProviderKind::Dropbox)).expect("disconnect");

        let error = pending.join().expect("thread").expect_err("cancelled flow");
        assert_eq!(error.code, SyncErrorCode::Cancelled);
        assert_eq!(setup.flow.cancels(), 1);
        assert_eq!(
            backend.erases(),
            0,
            "no credential was written, so nothing is erased"
        );
        assert_eq!(setup.secrets.load(&address), SecretOutcome::Absent);
        let stored = row(&setup.path, ProviderKind::Dropbox);
        assert_eq!(stored.verification, Verification::Unverified);
        assert!(!stored.active);
        assert_eq!(setup.session.current(), 2);
    }

    #[test]
    fn disconnect_commits_revocation_before_a_failing_keyring_delete() {
        let backend = FakeBackend::new();
        let erase_failing: Arc<dyn SecretBackend> = Arc::new(EraseFailingBackend {
            inner: Arc::clone(&backend),
        });
        let setup = fake::setup(
            "disconnect-erase-failure",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(Vec::new()),
            erase_failing,
        );
        seed_verified(&setup.path, ProviderKind::Webdav, DAV, None);
        let address = seed_secret(&setup, ProviderKind::Webdav, &basic_credential(OLD_BEARER));
        let generation = setup.session.current();

        let error = fake::block(setup.lifecycle.disconnect(ProviderKind::Webdav))
            .expect_err("a refused delete is reported");

        assert_eq!(error.code, SyncErrorCode::SecureStorageError);
        // Revocation was committed first, so the orphan entry is inert and the
        // previous session is already invalid.
        let stored = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(stored.verification, Verification::Unverified);
        assert!(!stored.active);
        assert_eq!(setup.session.current(), generation + 1);
        assert_eq!(
            setup.secrets.load(&address),
            SecretOutcome::Loaded(basic_credential(OLD_BEARER))
        );
    }

    #[test]
    fn disconnect_during_paused_verification_defeats_stale_activation() {
        let gate = fake::Gate::new();
        // Request 1 is the folder check; request 2 starts the verification
        // probe, holding the setup with an approved, unverified row.
        let (setup, _backend) = fake::plain(
            "disconnect-during-verification",
            fake::ScriptedProbes::gated_after(fake::webdav_connect_script(), Arc::clone(&gate), 2),
            fake::ScriptedFlow::new(Vec::new()),
        );
        let connect = {
            let lifecycle = Arc::clone(&setup.lifecycle);
            std::thread::spawn(move || {
                fake::block(lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            })
        };
        gate.wait_started();

        let paused = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(paused.verification, Verification::Unverified);
        assert!(!paused.active);

        fake::block(setup.lifecycle.disconnect(ProviderKind::Webdav)).expect("disconnect");
        let revoked = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(revoked.verification, Verification::Unverified);
        assert!(!revoked.active);
        assert_eq!(revoked.attempt_revision, paused.attempt_revision + 1);

        gate.release();
        let error = connect
            .join()
            .expect("thread")
            .expect_err("the resumed setup must not activate a revoked configuration");
        assert_eq!(error.code, SyncErrorCode::Contention);

        let settled = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(settled.verification, Verification::Unverified);
        assert!(!settled.active);
        assert_eq!(settled.attempt_revision, revoked.attempt_revision);
    }

    #[test]
    fn lifecycle_approval_owns_its_revision_across_a_racing_disconnect() {
        let (setup, _backend) = fake::plain(
            "approval-owned",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(Vec::new()),
        );
        let (address, _owner) = setup
            .lifecycle
            .reserve_address(ProviderKind::Webdav)
            .expect("a reserved address");
        let approved = setup
            .lifecycle
            .approve_grant(ProviderKind::Webdav, DAV, None, &address, None, None)
            .expect("approval owns a fresh row");
        assert_eq!(approved.attempt_revision, 0);

        // A disconnect between approval and verification reserves the next
        // attempt. The setup must keep its own row, not re-read this one.
        setup.lifecycle.revoke(&approved).expect("disconnect");
        let revoked = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(revoked.attempt_revision, approved.attempt_revision + 1);
        assert!(!revoked.active);

        let error = setup
            .lifecycle
            .activate(&approved, address.id())
            .expect_err("a revoked configuration cannot be activated");
        assert_eq!(error.code, SyncErrorCode::Contention);
        let settled = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(settled.verification, Verification::Unverified);
        assert!(!settled.active);
        assert_eq!(settled.attempt_revision, revoked.attempt_revision);
        assert_eq!(setup.session.current(), 1);
    }

    #[test]
    fn stale_compensation_cannot_restore_a_revoked_configuration() {
        let (setup, _backend) = fake::plain(
            "stale-compensation",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(Vec::new()),
        );
        seed_verified(&setup.path, ProviderKind::Webdav, DAV, None);
        {
            let store = SyncProviderStore::open(&setup.path).unwrap();
            store
                .0
                .execute(
                    "UPDATE sync_provider
                     SET consent_version = 4, consent_destination = destination,
                         consent_categories = '[\"book\"]',
                         journal_completed_at = ?1",
                    [OLD_APPROVAL],
                )
                .unwrap();
        }
        let previous = row(&setup.path, ProviderKind::Webdav);
        let current = setup.lifecycle.deactivate(&previous).expect("deactivate");
        setup.lifecycle.revoke(&current).expect("revoke");
        let revoked = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(revoked.verification, Verification::Unverified);
        assert!(!revoked.active);
        assert_eq!(revoked.grant_id, None);

        let error = setup
            .lifecycle
            .restore(&previous, &current)
            .expect_err("a stale compensation cannot restore revoked authority");
        assert_eq!(error.code, SyncErrorCode::Contention);
        let settled = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(settled.verification, Verification::Unverified);
        assert!(!settled.active);
        assert_eq!(settled.grant_id, None);
        assert_eq!(settled.consent_version, None);
        assert_eq!(settled.consent_destination, None);
        assert_eq!(settled.journal_completed_at, None);
        assert_eq!(settled.attempt_revision, revoked.attempt_revision);
        assert_eq!(setup.session.current(), 1);
    }

    #[test]
    fn approval_contention_across_two_lifecycles_has_one_winner() {
        let gate = fake::Gate::new();
        let (setup, backend) = fake::plain(
            "approval-contention",
            fake::ScriptedProbes::gated(fake::webdav_connect_script(), Arc::clone(&gate)),
            fake::ScriptedFlow::new(Vec::new()),
        );
        let competitor = Arc::new(setup.second(
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
        ));

        // The first setup reads the absent row and blocks in its folder check,
        // so both lifecycles observe the same prior state.
        let first = {
            let lifecycle = Arc::clone(&setup.lifecycle);
            std::thread::spawn(move || {
                fake::block(lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            })
        };
        gate.wait_started();

        let winner = fake::block(competitor.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            .expect("the first approval wins");
        assert_eq!(winner.destination, DAV);

        gate.release();
        let loser = first
            .join()
            .expect("thread")
            .expect_err("the stale approval loses");
        assert_eq!(loser.code, SyncErrorCode::Contention);

        let active: i64 = {
            let store = SyncProviderStore::open(&setup.path).expect("provider store");
            store
                .0
                .query_row(
                    "SELECT count(*) FROM sync_provider WHERE active = 1",
                    [],
                    |row| row.get(0),
                )
                .expect("count")
        };
        assert_eq!(active, 1);
        assert_eq!(backend.reads(), 0);
    }

    #[test]
    fn activation_while_another_provider_is_active_is_contention() {
        let probes = fake::ScriptedProbes::new(fake::webdav_connect_script());
        let (setup, _backend) = fake::plain(
            "activation-contention",
            probes,
            fake::ScriptedFlow::new(Vec::new()),
        );
        seed_verified(
            &setup.path,
            ProviderKind::Dropbox,
            DROPBOX_FOLDER,
            Some(APP_KEY),
        );
        let generation = setup.session.current();

        let error = fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            .expect_err("only one provider may be active");

        assert_eq!(error.code, SyncErrorCode::Contention);
        let contender = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(contender.verification, Verification::Unverified);
        assert!(!contender.active);
        let incumbent = row(&setup.path, ProviderKind::Dropbox);
        assert_eq!(incumbent.verification, Verification::Verified);
        assert!(incumbent.active);
        assert_eq!(setup.session.current(), generation);
    }

    #[test]
    fn session_generation_advances_only_on_activation_and_disconnect() {
        // One connect and one reauthorize each run a folder check and a probe.
        let mut script = fake::webdav_connect_script();
        script.extend(fake::webdav_connect_script());
        let (setup, _backend) = fake::plain(
            "generation",
            fake::ScriptedProbes::new(script),
            fake::ScriptedFlow::new(Vec::new()),
        );
        assert_eq!(setup.session.current(), 1);

        let activated = fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            .expect("activation");
        assert_eq!(activated.session, 2);
        assert_eq!(setup.session.current(), 2);

        let reauthorized = fake::block(setup.lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)))
            .expect("reauthorization");
        assert_eq!(reauthorized.session, 3);
        assert_eq!(setup.session.current(), 3);

        fake::block(setup.lifecycle.disconnect(ProviderKind::Webdav)).expect("disconnect");
        assert_eq!(setup.session.current(), 4);
    }

    #[test]
    fn setup_inputs_accept_the_frontend_invoke_shapes() {
        // These are the exact argument objects `provider-session.ts` sends.
        let dropbox: ConnectRequest = serde_json::from_value(serde_json::json!({
            "kind": "dropbox",
            "destination": DROPBOX_FOLDER,
            "appKey": APP_KEY,
        }))
        .expect("dropbox connect shape");
        let (dropbox, consent) = dropbox.into_parts();
        assert!(consent.is_none(), "omitting the disclosure stays valid");
        match dropbox {
            ConnectInput::Dropbox {
                destination,
                app_key,
            } => {
                assert_eq!(destination, DROPBOX_FOLDER);
                assert_eq!(app_key, APP_KEY);
            }
            ConnectInput::Webdav { .. } => panic!("wrong variant"),
        }

        let webdav: ConnectRequest = serde_json::from_value(serde_json::json!({
            "kind": "webdav",
            "destination": DAV,
            "credential": { "mode": "basic", "username": "reader", "password": PROVIDER_PASSWORD },
            "consent": {
                "destination": DAV,
                "disclosureVersion": 4,
                "categories": DISCLOSURE_CATEGORIES,
            },
        }))
        .expect("webdav connect shape with disclosure");
        let (webdav, consent) = webdav.into_parts();
        let consent = consent.expect("the disclosure is decoded");
        assert_eq!(consent.destination, DAV);
        assert_eq!(consent.disclosure_version, 4);
        assert_eq!(consent.categories, DISCLOSURE_CATEGORIES);
        match webdav {
            ConnectInput::Webdav { credential, .. } => {
                assert!(matches!(credential, WebdavCredential::Basic { .. }));
            }
            ConnectInput::Dropbox { .. } => panic!("wrong variant"),
        }

        let dropbox: ReauthorizeInput =
            serde_json::from_value(serde_json::json!({ "kind": "dropbox" }))
                .expect("dropbox reauthorize shape");
        assert!(matches!(dropbox, ReauthorizeInput::Dropbox));

        let bearer: ReauthorizeInput = serde_json::from_value(serde_json::json!({
            "kind": "webdav",
            "credential": { "mode": "bearer", "token": NEW_BEARER },
        }))
        .expect("webdav reauthorize shape");
        match bearer {
            ReauthorizeInput::Webdav { credential } => {
                assert!(matches!(credential, WebdavCredential::Bearer { .. }))
            }
            ReauthorizeInput::Dropbox => panic!("wrong variant"),
        }

        // An unknown kind is a rejected invoke, never a guessed provider.
        assert!(serde_json::from_value::<ConnectRequest>(serde_json::json!({
            "kind": "s3",
            "destination": DAV,
            "credential": { "mode": "bearer", "token": NEW_BEARER },
        }))
        .is_err());
    }

    /// Backend whose writes fail while the previous entry stays readable.
    struct WriteFailingBackend {
        inner: Arc<FakeBackend>,
    }

    impl SecretBackend for WriteFailingBackend {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.inner.read(account)
        }

        fn write(&self, _account: &str, _secret: &[u8]) -> Result<(), BackendError> {
            Err(BackendError::Failure)
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            self.inner.erase(account)
        }

        fn probe(&self) -> Result<(), BackendError> {
            self.inner.probe()
        }

        fn label(&self) -> &'static str {
            "write-failing"
        }
    }

    fn wait_for_secret_settlement(store: &SecretStore, address: &CredentialAddress) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while store.mutation_in_flight(address) {
            assert!(Instant::now() < deadline, "backend call never settled");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn token(access: &str) -> crate::sync_auth::core::TokenResponse {
        let body = format!(
            r#"{{"access_token":"{access}","refresh_token":"refresh","expires_in":60,"token_type":"bearer"}}"#
        );
        crate::sync_auth::core::parse_token_response(
            200,
            crate::sync_auth::core::TOKEN_ENDPOINT,
            body.as_bytes(),
        )
        .expect("a valid token fixture")
    }

    #[test]
    fn a_stale_lifecycle_cannot_seed_a_replaced_grant_token() {
        let backend = FakeBackend::new();
        let shared: Arc<dyn SecretBackend> = Arc::clone(&backend) as Arc<dyn SecretBackend>;
        let setup = fake::setup(
            "stale-seed",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(Vec::new()),
            shared,
        );
        let mut store = SyncProviderStore::open(&setup.path).expect("provider store");
        assert!(store
            .approve(ProviderKind::Dropbox, DROPBOX_FOLDER, Some(APP_KEY), None)
            .unwrap());
        let approved = store.snapshot().unwrap().remove(0);
        assert!(store.record_verification_success(&approved).unwrap());
        let first = store.snapshot().unwrap().remove(0);
        let grant_a = first.grant_id.clone().expect("grant A");

        assert!(setup
            .lifecycle
            .seed_token(ProviderKind::Dropbox, &grant_a, &token("sl.ACTIVE")));
        assert_eq!(
            setup.lifecycle.seams.tokens.cached_token(&grant_a),
            Some("sl.ACTIVE".to_owned())
        );

        // A replacement installs grant B while the old lifecycle still exists.
        assert!(store
            .approve(
                ProviderKind::Dropbox,
                DROPBOX_FOLDER,
                Some(APP_KEY),
                Some(&first)
            )
            .unwrap());
        let deactivated = store.snapshot().unwrap().remove(0);
        assert!(store.record_verification_success(&deactivated).unwrap());
        let second = store.snapshot().unwrap().remove(0);
        let grant_b = second.grant_id.clone().expect("grant B");
        assert_ne!(grant_a, grant_b);

        // The stale completion for A is refused and cannot overwrite its own
        // cached token, let alone B's slot.
        assert!(!setup
            .lifecycle
            .seed_token(ProviderKind::Dropbox, &grant_a, &token("sl.STALE")));
        assert_eq!(
            setup.lifecycle.seams.tokens.cached_token(&grant_a),
            Some("sl.ACTIVE".to_owned())
        );
        assert!(setup.lifecycle.seed_token(
            ProviderKind::Dropbox,
            &grant_b,
            &token("sl.REPLACEMENT")
        ));
        assert_eq!(
            setup.lifecycle.seams.tokens.cached_token(&grant_b),
            Some("sl.REPLACEMENT".to_owned())
        );
    }

    #[test]
    fn a_late_store_for_attempt_a_cannot_damage_replacement_b() {
        let backend = FakeBackend::new();
        let shared: Arc<dyn SecretBackend> = Arc::clone(&backend) as Arc<dyn SecretBackend>;
        let setup = fake::setup(
            "late-store",
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
            shared,
        );
        let (gate, release) = backend.gate("*", GateOperation::Write);

        let first = {
            let lifecycle = Arc::clone(&setup.lifecycle);
            std::thread::spawn(move || {
                fake::block(lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            })
        };
        gate.wait_started();
        let error = first
            .join()
            .expect("thread")
            .expect_err("the bounded store reports failure");
        assert_eq!(error.code, SyncErrorCode::SecureStorageError);

        let failed = row(&setup.path, ProviderKind::Webdav);
        let address_a = grant_address(&failed);
        assert_eq!(failed.verification, Verification::Failed);
        assert!(
            backend.raw(&address_a.account()).is_empty(),
            "the late write is still gated"
        );

        // The lifecycle's store guard is free while the backend thread holds
        // the credential write.
        let started = Instant::now();
        assert!(setup
            .lifecycle
            .current_row(ProviderKind::Webdav)
            .expect("short read")
            .is_some());
        assert!(started.elapsed() < Duration::from_millis(50));

        // A replacement installs its own address while A is still late.
        let second = setup.second(
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
        );
        fake::block(second.connect(dav_input(DAV, NEW_BEARER))).expect("replacement activates");
        let active = row(&setup.path, ProviderKind::Webdav);
        let address_b = grant_address(&active);
        assert_ne!(address_a, address_b, "attempt addresses are never reused");
        assert_eq!(active.verification, Verification::Verified);
        assert!(active.active);
        assert_eq!(
            setup.secrets.load(&address_b),
            SecretOutcome::Loaded(basic_credential(NEW_BEARER))
        );
        assert!(setup.secrets.mutation_in_flight(&address_a));

        release.send(()).expect("release the late write");
        wait_for_secret_settlement(&setup.secrets, &address_a);

        // Only A's bytes changed; B's credential and pointer survive, and the
        // late entry stays tracked for cleanup.
        assert_eq!(
            setup.secrets.load(&address_b),
            SecretOutcome::Loaded(basic_credential(NEW_BEARER))
        );
        assert_eq!(
            setup.secrets.load(&address_a),
            SecretOutcome::Loaded(basic_credential(PROVIDER_PASSWORD))
        );

        // The port keeps an account in its in-flight registry until the
        // worker thread that served it exits, so the `load` above can leave a
        // short-lived marker behind after returning. Cleanup refuses to delete
        // an address whose marker is set, so wait for that read to settle
        // before asserting that the tracked reservation is removed now.
        wait_for_secret_settlement(&setup.secrets, &address_a);

        fake::block(setup.lifecycle.cleanup_retired());
        assert_eq!(setup.secrets.load(&address_a), SecretOutcome::Absent);
        assert_eq!(
            setup.secrets.load(&address_b),
            SecretOutcome::Loaded(basic_credential(NEW_BEARER))
        );
    }

    #[test]
    fn a_timed_out_store_that_settles_before_the_check_is_still_cleaned() {
        let backend = FakeBackend::new();
        let shared: Arc<dyn SecretBackend> = Arc::clone(&backend) as Arc<dyn SecretBackend>;
        let setup = fake::setup(
            "settled-timeout",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(Vec::new()),
            shared,
        );
        // Reserve exactly what a setup attempt reserves before any backend
        // mutation: a pending, non-cleanable address with its owner token.
        let (address, owner) = setup
            .lifecycle
            .reserve_address(ProviderKind::Webdav)
            .expect("a free cleanup slot");
        assert_eq!(setup.lifecycle.cleanup_eligible(address.id()), Some(false));

        // The bounded wait expires while the gated backend write is still
        // running, then the write lands and settles before the failure is
        // handled. That is the interleaving in which the port reports
        // `BackendFailure` while `mutation_in_flight` is already false because
        // the writer finished inside the post-timeout window.
        let (gate, release) = backend.gate("*", GateOperation::Write);
        let secrets = Arc::clone(&setup.secrets);
        let write_address = address.clone();
        let timed_out = std::thread::spawn(move || {
            secrets.store(&write_address, &basic_credential(PROVIDER_PASSWORD))
        });
        gate.wait_started();
        assert_eq!(
            timed_out.join().expect("store thread"),
            SecretOutcome::BackendFailure,
            "the bounded wait reports a timeout"
        );
        release.send(()).expect("release the late write");
        wait_for_secret_settlement(&setup.secrets, &address);
        assert_eq!(
            setup.secrets.load(&address),
            SecretOutcome::Loaded(basic_credential(PROVIDER_PASSWORD)),
            "the timed-out write still landed"
        );
        // This read registers a marker too; settle it before cleanup decides.
        wait_for_secret_settlement(&setup.secrets, &address);

        // A timed-out store can have written, so the failure must keep the
        // reservation owned instead of deleting its ledger row. With an
        // abandoned row neither this process nor a later run could ever find
        // the credential again.
        setup
            .lifecycle
            .handle_failed_store(&address, &owner, &SecretOutcome::BackendFailure);
        assert_eq!(
            setup.lifecycle.cleanup_eligible(address.id()),
            Some(false),
            "a timed-out store keeps its reservation until its writer settles"
        );

        // Once settled, cleanup promotes the owned reservation and deletes the
        // entry the late write may have produced.
        assert_eq!(fake::block(setup.lifecycle.cleanup_retired()), 1);
        assert_eq!(setup.secrets.load(&address), SecretOutcome::Absent);
        assert_eq!(setup.lifecycle.cleanup_eligible(address.id()), None);
    }

    #[test]
    fn disconnect_keeps_a_pending_credential_tracked_until_its_writer_settles() {
        let directory = tempfile::tempdir().expect("tempdir");
        let path = directory.path().join("shared-library.sqlite3");
        let backend = FakeBackend::new();
        let lifecycle = |probes| {
            ProviderLifecycle::new(
                SyncProviderStore::open(&path).expect("provider store"),
                // Each lifecycle has its own mutation registry, as it would
                // in a separate process. Only SQLite and the keyring are shared.
                Arc::new(SecretStore::with_backend(
                    backend.clone(),
                    Duration::from_secs(10),
                )),
                SyncSessionCounter::new(1),
                SetupSeams {
                    tokens: Arc::new(AccessTokenCache::new(Arc::new(
                        crate::sync_auth::SystemClock,
                    ))),
                    probes: Arc::new(probes),
                    flow: Arc::new(fake::ScriptedFlow::new(Vec::new())),
                },
            )
        };
        let writer = lifecycle(fake::ScriptedProbes::new(fake::webdav_connect_script()));
        let revoker = lifecycle(fake::ScriptedProbes::new(Vec::new()));
        let (gate, release) = backend.gate("*", GateOperation::Write);
        let connect = std::thread::spawn(move || {
            fake::block(writer.connect(dav_input(DAV, PROVIDER_PASSWORD)))
        });
        gate.wait_started();

        let address = grant_address(&row(&path, ProviderKind::Webdav));
        let ledger = Connection::open(&path).expect("ledger connection");
        let cleanup_state = || {
            ledger
                .query_row(
                    "SELECT cleanup_eligible FROM sync_retired_credential WHERE credential_id = ?1",
                    [address.id()],
                    |row| row.get::<_, bool>(0),
                )
                .optional()
                .expect("read cleanup record")
        };
        let before_disconnect = cleanup_state();
        let erases_before = backend.erases();
        let _disconnect = fake::block(revoker.disconnect(ProviderKind::Webdav));
        fake::block(revoker.cleanup_retired());
        let revoked_while_pending = row(&path, ProviderKind::Webdav);
        let while_write_is_pending = cleanup_state();
        let erases_while_pending = backend.erases() - erases_before;

        // Release and join before asserting against the recorded interleaving,
        // so a regression failure cannot leave the credential worker blocked.
        release.send(()).expect("release credential write");
        let connect_result = connect.join().expect("connect thread");
        fake::block(revoker.cleanup_retired());

        assert_eq!(before_disconnect, Some(false), "setup reserves the address");
        assert!(!revoked_while_pending.active);
        assert_eq!(revoked_while_pending.grant_id, None);
        assert_eq!(
            while_write_is_pending,
            Some(false),
            "disconnect must retain the reservation until the writer settles"
        );
        assert_eq!(erases_while_pending, 0, "cleanup must not race the write");
        assert!(connect_result.is_err(), "revoked setup cannot activate");
        assert!(!row(&path, ProviderKind::Webdav).active);
        assert!(backend.raw(&address.account()).is_empty());
        assert_eq!(cleanup_state(), None, "settled credential was removed");
    }

    #[test]
    fn a_late_delete_for_revoked_a_never_touches_replacement_b() {
        let backend = FakeBackend::new();
        let shared: Arc<dyn SecretBackend> = Arc::clone(&backend) as Arc<dyn SecretBackend>;
        let setup = fake::setup(
            "late-delete",
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
            shared,
        );
        fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            .expect("initial setup");
        let active = row(&setup.path, ProviderKind::Webdav);
        let address_a = grant_address(&active);
        assert_eq!(
            setup.secrets.load(&address_a),
            SecretOutcome::Loaded(basic_credential(PROVIDER_PASSWORD))
        );

        let (gate, release) = backend.gate(&address_a.account(), GateOperation::Erase);
        let disconnect = {
            let lifecycle = Arc::clone(&setup.lifecycle);
            std::thread::spawn(move || fake::block(lifecycle.disconnect(ProviderKind::Webdav)))
        };
        gate.wait_started();
        let error = disconnect
            .join()
            .expect("thread")
            .expect_err("the bounded delete reports failure");
        assert_eq!(error.code, SyncErrorCode::SecureStorageError);

        let revoked = row(&setup.path, ProviderKind::Webdav);
        assert!(!revoked.active);
        assert_eq!(revoked.grant_id, None);

        let second = setup.second(
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
        );
        fake::block(second.connect(dav_input(DAV, NEW_BEARER))).expect("replacement activates");
        let replacement = row(&setup.path, ProviderKind::Webdav);
        let address_b = grant_address(&replacement);
        assert_ne!(address_a, address_b);
        assert_eq!(
            setup.secrets.load(&address_b),
            SecretOutcome::Loaded(basic_credential(NEW_BEARER))
        );

        release.send(()).expect("release the late delete");
        wait_for_secret_settlement(&setup.secrets, &address_a);

        // The late delete removed only the revoked attempt's entry.
        assert_eq!(setup.secrets.load(&address_a), SecretOutcome::Absent);
        assert_eq!(
            setup.secrets.load(&address_b),
            SecretOutcome::Loaded(basic_credential(NEW_BEARER))
        );
        let settled = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(settled.verification, Verification::Verified);
        assert!(settled.active);
    }

    #[test]
    fn retired_cleanup_is_bounded_and_refuses_new_setups_at_capacity() {
        let backend = FakeBackend::new();
        let shared: Arc<dyn SecretBackend> = Arc::clone(&backend) as Arc<dyn SecretBackend>;
        let setup = fake::setup(
            "capacity",
            fake::ScriptedProbes::new(Vec::new()),
            fake::ScriptedFlow::new(Vec::new()),
            shared,
        );
        {
            let mut store = SyncProviderStore::open(&setup.path).expect("provider store");
            // 31 cleanup-eligible addresses plus one still-pending reservation
            // fill the bound. The pending row counts but is never cleanable.
            for _ in 0..31 {
                let id = store.allocate_grant_id().expect("id");
                let owner = store.allocate_grant_id().expect("owner");
                assert!(store
                    .reserve_credential(ProviderKind::Webdav, &id, &owner)
                    .expect("reserve"));
                assert!(store.promote_credential(&id, &owner).expect("promote"));
            }
            let pending_id = store.allocate_grant_id().expect("id");
            let pending_owner = store.allocate_grant_id().expect("owner");
            assert!(store
                .reserve_credential(ProviderKind::Webdav, &pending_id, &pending_owner)
                .expect("reserve"));
            let id = store.allocate_grant_id().expect("id");
            let owner = store.allocate_grant_id().expect("owner");
            assert!(
                !store
                    .reserve_credential(ProviderKind::Webdav, &id, &owner)
                    .expect("capacity check"),
                "the bound is enforced without eviction"
            );
            assert_eq!(
                store.retired_credentials().expect("retired").len(),
                31,
                "the pending reservation is not cleanup-eligible"
            );
            let total: i64 = store
                .0
                .query_row("SELECT count(*) FROM sync_retired_credential", [], |row| {
                    row.get(0)
                })
                .expect("count");
            assert_eq!(total, 32, "a refused reservation drops no entry");
            assert!(store
                .promote_credential(&pending_id, &pending_owner)
                .expect("promote pending"));
            assert_eq!(store.retired_credentials().expect("retired").len(), 32);
            assert!(!store
                .promote_credential(&pending_id, &pending_owner)
                .expect("already eligible"));
        }

        let error = fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            .expect_err("a full cleanup table refuses a new setup");
        assert_eq!(error.code, SyncErrorCode::SecureStorageError);
        assert!(rows(&setup.path).is_empty(), "no row was approved");
        assert_eq!(backend.writes(), 0);
        assert_eq!(
            setup.probes.requests().len(),
            0,
            "refusal does no provider I/O"
        );

        let removed = fake::block(setup.lifecycle.cleanup_retired());
        assert_eq!(removed, 32);
        let mut store = SyncProviderStore::open(&setup.path).expect("provider store");
        assert!(store.retired_credentials().expect("retired").is_empty());
        assert_eq!(
            setup.probes.requests().len(),
            0,
            "cleanup does no provider I/O"
        );
    }

    /// Backend during whose write the user taps Cancel.
    struct CancellingBackend {
        inner: Arc<FakeBackend>,
        lifecycle: std::sync::OnceLock<Arc<fake::TestLifecycle>>,
    }

    impl SecretBackend for CancellingBackend {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.inner.read(account)
        }

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            if let Some(lifecycle) = self.lifecycle.get() {
                lifecycle.cancel();
            }
            self.inner.write(account, secret)
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            self.inner.erase(account)
        }

        fn probe(&self) -> Result<(), BackendError> {
            self.inner.probe()
        }

        fn label(&self) -> &'static str {
            "cancelling"
        }
    }

    /// Backend whose deletes fail after the revocation was committed.
    struct EraseFailingBackend {
        inner: Arc<FakeBackend>,
    }

    impl SecretBackend for EraseFailingBackend {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.inner.read(account)
        }

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            self.inner.write(account, secret)
        }

        fn erase(&self, _account: &str) -> Result<(), BackendError> {
            Err(BackendError::Failure)
        }

        fn probe(&self) -> Result<(), BackendError> {
            self.inner.probe()
        }

        fn label(&self) -> &'static str {
            "erase-failing"
        }
    }

    // --- TASK-09: disclosure consent and scoped completion ------------------

    /// The disclosure a panel sends after the operator approved the categories.
    fn disclosure(destination: &str) -> DisclosureInput {
        DisclosureInput {
            destination: destination.to_string(),
            disclosure_version: DISCLOSURE_VERSION,
            categories: DISCLOSURE_CATEGORIES
                .iter()
                .map(|category| (*category).to_string())
                .collect(),
        }
    }

    fn expected_consent(destination: &str) -> DisclosureConsent {
        DisclosureConsent {
            destination: destination.to_string(),
            disclosure_version: DISCLOSURE_VERSION,
            categories: DISCLOSURE_CATEGORIES,
        }
    }

    /// An active, verified WebDAV row that carries the exact disclosure.
    fn consented_active(store: &mut SyncProviderStore) -> SyncProviderRow {
        let grant = store.allocate_grant_id().expect("grant id");
        let consent = expected_consent(DAV);
        let approved = store
            .approve_grant_disclosed_owned(
                ProviderKind::Webdav,
                DAV,
                None,
                &grant,
                Some(&consent),
                None,
            )
            .expect("approve")
            .expect("a fresh kind is approved");
        assert!(store
            .record_verification_success(&approved)
            .expect("verify"));
        one(store)
    }

    /// The linearized ownership a foreground ticket holds for finalization.
    fn ownership(row: &SyncProviderRow) -> CompletionOwnership<'_> {
        CompletionOwnership {
            kind: row.kind,
            attempt_revision: row.attempt_revision,
            grant_id: row.grant_id.as_deref().expect("a grant id"),
            configuration_id: row.configuration_id.as_deref().expect("a configuration id"),
            destination: &row.destination,
        }
    }

    fn read_state(setup: &fake::TestSetup) -> serde_json::Value {
        let state = SyncSettingsState::new(
            SyncProviderStore::open(&setup.path).expect("provider store"),
            Arc::clone(&setup.secrets),
        );
        serialized(&state.snapshot().expect("snapshot"))
    }

    #[test]
    fn disclosure_categories_json_matches_the_tuple() {
        assert_eq!(
            serde_json::to_string(&DISCLOSURE_CATEGORIES).expect("categories serialize"),
            DISCLOSURE_CATEGORIES_JSON
        );
    }

    #[test]
    fn stored_consent_accepts_only_the_exact_v4_tuple() {
        let mut provider = store();
        let consented = consented_active(&mut provider);
        assert_eq!(
            stored_consent(&consented),
            Some(expected_consent(DAV)),
            "the v4 five-tuple is accepted"
        );
        assert_eq!(consented.consent_version, Some(4));

        // The schema CHECK keeps a v1 row from ever being written, so the
        // stored shapes are exercised on clones of the row as read back.
        let v1_tuple = r#"["library-metadata","highlights-and-notes","per-device-progress","referenced-epub-files"]"#;
        let v3_tuple = r#"["library-metadata","highlights-and-notes","per-device-progress","referenced-epub-files","remote-library-discovery"]"#;
        let reordered = r#"["highlights-and-notes","library-metadata","per-device-progress","referenced-epub-files","book-covers"]"#;
        let extra = r#"["library-metadata","highlights-and-notes","per-device-progress","referenced-epub-files","book-covers","book-files"]"#;
        let cases = [
            ("v1 version, v2 tuple", Some(1), DISCLOSURE_CATEGORIES_JSON),
            ("v1 version, v1 tuple", Some(1), v1_tuple),
            (
                "v2 version, current tuple",
                Some(2),
                DISCLOSURE_CATEGORIES_JSON,
            ),
            // A version 3 row is the previous disclosure: it reads as no consent
            // even though its tuple is a well-formed five-tuple.
            ("v3 version, v3 tuple", Some(3), v3_tuple),
            (
                "v3 version, current tuple",
                Some(3),
                DISCLOSURE_CATEGORIES_JSON,
            ),
            ("v4 version, v3 tuple", Some(4), v3_tuple),
            ("v4 version, 4-tuple", Some(4), v1_tuple),
            ("v4 version, reordered", Some(4), reordered),
            ("v4 version, extra category", Some(4), extra),
            ("no version", None, DISCLOSURE_CATEGORIES_JSON),
        ];
        for (label, version, categories) in cases {
            let mut row = consented.clone();
            row.consent_version = version;
            row.consent_categories = Some(categories.to_string());
            assert_eq!(stored_consent(&row), None, "{label}");
        }
    }

    #[test]
    fn a_stored_v3_consent_authorizes_nothing_until_a_v4_connect() {
        let mut script = fake::webdav_connect_script();
        script.extend(fake::webdav_connect_script());
        let (setup, backend) = fake::plain(
            "consent-v3",
            fake::ScriptedProbes::new(script),
            fake::ScriptedFlow::new(Vec::new()),
        );
        fake::block(
            setup
                .lifecycle
                .connect_disclosed(dav_input(DAV, PROVIDER_PASSWORD), Some(disclosure(DAV))),
        )
        .expect("disclosed connect");

        // The row exactly as a version 3 build left it, completion included.
        let mut provider = SyncProviderStore::open(&setup.path).expect("provider store");
        let connected = row(&setup.path, ProviderKind::Webdav);
        assert!(provider
            .complete_journal(&ownership(&connected))
            .expect("complete")
            .is_some());
        provider
            .0
            .execute("UPDATE sync_provider SET consent_version = 3", [])
            .expect("the schema stores a version 3 row");
        let stored = row(&setup.path, ProviderKind::Webdav);
        assert!(stored.active);
        assert_eq!(stored.verification, Verification::Verified);
        assert_eq!(stored_consent(&stored), None);
        assert!(provider.foreground_candidate().expect("read").is_none());
        let value = read_state(&setup);
        assert!(value["consent"].is_null());
        assert!(value["lastSuccess"].is_null());

        let reads = backend.reads();
        let foreground = SyncForegroundState::new(
            SyncProviderStore::open(&setup.path).expect("provider store"),
            Arc::clone(&setup.secrets),
            setup.session.clone(),
            AdmissionWatermark::new(),
        );
        let caller = CallerIdentity::from_parts("main", Some("tauri://localhost/index.html"));
        let refused = foreground
            .acquire(&caller, "1")
            .err()
            .expect("no admission");
        assert_eq!(refused.code, SyncErrorCode::Unapproved);

        let requests = SyncRequestState::new(
            SyncProviderStore::open(&setup.path).expect("provider store"),
            Arc::clone(&setup.secrets),
            setup.session.clone(),
            Arc::new(AccessTokenCache::new(Arc::new(SystemClock))),
            Arc::new(NativeTokenSender::new().expect("token sender")),
        )
        .expect("request state");
        let session = setup.session.current();
        let request: Request = serde_json::from_value(serde_json::json!({
            "method": "GET",
            "url": format!("{DAV}/minima-journal-v2.json"),
            "headers": {},
        }))
        .expect("request shape");
        // The gate answers before the credential load and therefore before any
        // provider request.
        let gated = requests.ensure_approved(ProviderKind::Webdav, session, DAV);
        assert_eq!(
            gated.expect_err("no approval").code,
            SyncErrorCode::Unapproved
        );
        let text =
            fake::block(requests.provider_request(ProviderKind::Webdav, session, DAV, &request));
        assert_eq!(
            text.err().expect("no text dispatch").code,
            SyncErrorCode::Unapproved
        );
        let binary =
            fake::block(requests.provider_binary(ProviderKind::Webdav, session, DAV, &request));
        assert_eq!(
            binary.err().expect("no binary dispatch").code,
            SyncErrorCode::Unapproved
        );
        assert_eq!(backend.reads(), reads, "no credential load");

        // The same database, on the current schema, takes a version 4 connect.
        fake::block(setup.lifecycle.disconnect(ProviderKind::Webdav)).expect("disconnect");
        fake::block(
            setup
                .lifecycle
                .connect_disclosed(dav_input(DAV, PROVIDER_PASSWORD), Some(disclosure(DAV))),
        )
        .expect("version 4 connect");
        let replaced = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(replaced.consent_version, Some(4));
        assert!(stored_consent(&replaced).is_some());
    }

    #[test]
    fn connect_with_the_exact_disclosure_records_consent_and_exposes_it() {
        let (setup, _backend) = fake::plain(
            "connect-consent",
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
        );

        // The caller spells the destination non-canonically; consent matches
        // the canonical destination the row stores.
        let session = fake::block(setup.lifecycle.connect_disclosed(
            dav_input(&format!("{DAV}/"), PROVIDER_PASSWORD),
            Some(disclosure(DAV)),
        ))
        .expect("a disclosed connect activates");

        assert_eq!(session.destination, DAV);
        let stored = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(stored.consent_version, Some(4));
        assert_eq!(stored.consent_destination.as_deref(), Some(DAV));
        assert_eq!(
            stored.consent_categories.as_deref(),
            Some(DISCLOSURE_CATEGORIES_JSON)
        );
        assert_eq!(stored.journal_completed_at, None);

        let value = read_state(&setup);
        assert_eq!(value["consent"]["destination"], DAV);
        assert_eq!(value["consent"]["disclosureVersion"], 4);
        assert_eq!(
            value["consent"]["categories"].to_string(),
            DISCLOSURE_CATEGORIES_JSON
        );
        assert!(value["lastSuccess"].is_null());
    }

    #[test]
    fn connect_rejects_a_disclosure_that_is_not_exact_and_activates_nothing() {
        let missing = vec![
            "library-metadata".to_string(),
            "highlights-and-notes".to_string(),
            "per-device-progress".to_string(),
            "referenced-epub-files".to_string(),
        ];
        let v1_tuple = missing.clone();
        let extra = DISCLOSURE_CATEGORIES
            .iter()
            .map(|category| (*category).to_string())
            .chain(std::iter::once("book-files".to_string()))
            .collect();
        let reordered = vec![
            "highlights-and-notes".to_string(),
            "library-metadata".to_string(),
            "per-device-progress".to_string(),
            "referenced-epub-files".to_string(),
            "book-covers".to_string(),
        ];
        // Five entries, so the length check alone cannot reject it.
        let duplicated = vec![
            "library-metadata".to_string(),
            "library-metadata".to_string(),
            "per-device-progress".to_string(),
            "referenced-epub-files".to_string(),
            "book-covers".to_string(),
        ];
        let v3_tuple: Vec<String> = [
            "library-metadata",
            "highlights-and-notes",
            "per-device-progress",
            "referenced-epub-files",
            "remote-library-discovery",
        ]
        .iter()
        .map(|category| (*category).to_string())
        .collect();
        let exact = || disclosure(DAV).categories;
        let cases: Vec<(DisclosureInput, SyncErrorCode)> = vec![
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 0,
                    categories: exact(),
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 1,
                    categories: exact(),
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 1,
                    categories: v1_tuple.clone(),
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 2,
                    categories: v1_tuple,
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 2,
                    categories: exact(),
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 5,
                    categories: exact(),
                },
                SyncErrorCode::InvalidRequest,
            ),
            // Version 3 with its own five-tuple is the previous disclosure.
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 3,
                    categories: v3_tuple.clone(),
                },
                SyncErrorCode::InvalidRequest,
            ),
            // The version 3 tuple under the current version is not exact either.
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 4,
                    categories: v3_tuple,
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 3,
                    categories: exact(),
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 4,
                    categories: missing,
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 4,
                    categories: extra,
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 4,
                    categories: reordered,
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: DAV.to_string(),
                    disclosure_version: 4,
                    categories: duplicated,
                },
                SyncErrorCode::InvalidRequest,
            ),
            (
                DisclosureInput {
                    destination: format!("{DAV}/elsewhere"),
                    disclosure_version: 4,
                    categories: exact(),
                },
                SyncErrorCode::InvalidDestination,
            ),
        ];

        for (index, (input, expected)) in cases.into_iter().enumerate() {
            let (setup, backend) = fake::plain(
                &format!("consent-reject-{index}"),
                fake::ScriptedProbes::new(fake::webdav_connect_script()),
                fake::ScriptedFlow::new(Vec::new()),
            );
            let generation = setup.session.current();

            let error = fake::block(
                setup
                    .lifecycle
                    .connect_disclosed(dav_input(DAV, PROVIDER_PASSWORD), Some(input)),
            )
            .expect_err("a non-exact disclosure cannot enable publication");

            assert_eq!(error.code, expected, "case {index}");
            assert!(rows(&setup.path).is_empty(), "case {index}: no row");
            assert_eq!(
                setup.probes.requests().len(),
                0,
                "case {index}: no provider I/O"
            );
            assert_eq!(backend.writes(), 0, "case {index}: no credential write");
            assert_eq!(setup.session.current(), generation);
        }
    }

    #[test]
    fn a_connect_without_disclosure_clears_the_replaced_configuration_consent() {
        let mut script = fake::webdav_connect_script();
        script.extend(fake::webdav_connect_script());
        script.extend(fake::webdav_connect_script());
        let (setup, _backend) = fake::plain(
            "connect-consent-replace",
            fake::ScriptedProbes::new(script),
            fake::ScriptedFlow::new(Vec::new()),
        );
        fake::block(
            setup
                .lifecycle
                .connect_disclosed(dav_input(DAV, PROVIDER_PASSWORD), Some(disclosure(DAV))),
        )
        .expect("disclosed connect");
        let consented = row(&setup.path, ProviderKind::Webdav);
        {
            let mut store = SyncProviderStore::open(&setup.path).expect("provider store");
            assert!(store
                .complete_journal(&ownership(&consented))
                .expect("complete")
                .is_some());
        }

        // Omitting the disclosure keeps the old setup flow working, but the new
        // configuration identity inherits neither approval nor completion.
        fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            .expect("legacy-shaped connect still activates");

        let replaced = row(&setup.path, ProviderKind::Webdav);
        assert_ne!(replaced.configuration_id, consented.configuration_id);
        assert_eq!(replaced.consent_version, None);
        assert_eq!(replaced.consent_destination, None);
        assert_eq!(replaced.consent_categories, None);
        assert_eq!(replaced.journal_completed_at, None);
        let value = read_state(&setup);
        assert!(value["consent"].is_null());
        assert!(value["lastSuccess"].is_null());

        // Approving the disclosure on the next connect records it again for
        // the replacement configuration, still without a completion.
        fake::block(
            setup
                .lifecycle
                .connect_disclosed(dav_input(DAV, PROVIDER_PASSWORD), Some(disclosure(DAV))),
        )
        .expect("disclosed replacement connect");
        let redisclosed = row(&setup.path, ProviderKind::Webdav);
        assert_ne!(redisclosed.configuration_id, replaced.configuration_id);
        assert_eq!(redisclosed.consent_version, Some(4));
        assert_eq!(redisclosed.consent_destination.as_deref(), Some(DAV));
        assert_eq!(redisclosed.journal_completed_at, None);
        let value = read_state(&setup);
        assert_eq!(value["consent"]["destination"], DAV);
        assert!(value["lastSuccess"].is_null());
    }

    #[test]
    fn disconnect_clears_consent_and_completion_without_touching_local_rows() {
        let (setup, _backend) = fake::plain(
            "disconnect-consent",
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
        );
        fake::block(
            setup
                .lifecycle
                .connect_disclosed(dav_input(DAV, PROVIDER_PASSWORD), Some(disclosure(DAV))),
        )
        .expect("disclosed connect");
        let active = row(&setup.path, ProviderKind::Webdav);
        {
            let mut store = SyncProviderStore::open(&setup.path).expect("provider store");
            assert!(store
                .complete_journal(&ownership(&active))
                .expect("complete")
                .is_some());
            // A local table stands in for books, reading states, highlights
            // and notes owned by other stores.
            store
                .0
                .execute_batch(
                    "CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT NOT NULL);
                     INSERT INTO books VALUES ('book-1','Kept');",
                )
                .expect("local rows");
        }
        let generation = setup.session.current();

        fake::block(setup.lifecycle.disconnect(ProviderKind::Webdav)).expect("disconnect");

        let revoked = row(&setup.path, ProviderKind::Webdav);
        // The approved destination survives as a retained, inactive record.
        assert_eq!(revoked.destination, DAV);
        assert_eq!(revoked.verification, Verification::Unverified);
        assert!(!revoked.active);
        assert_eq!(revoked.grant_id, None);
        assert_eq!(revoked.consent_version, None);
        assert_eq!(revoked.consent_destination, None);
        assert_eq!(revoked.consent_categories, None);
        assert_eq!(revoked.journal_completed_at, None);
        assert_eq!(revoked.attempt_revision, active.attempt_revision + 1);
        assert_ne!(setup.session.current(), generation);

        let store = SyncProviderStore::open(&setup.path).expect("provider store");
        let title: String = store
            .0
            .query_row("SELECT title FROM books WHERE id = 'book-1'", [], |row| {
                row.get(0)
            })
            .expect("the local row survives revocation");
        assert_eq!(title, "Kept");
        let value = read_state(&setup);
        assert!(value["consent"].is_null());
        assert!(value["lastSuccess"].is_null());
    }

    #[test]
    fn reauthorization_keeps_consent_but_rotates_the_configuration_and_drops_completion() {
        let mut script = fake::webdav_connect_script();
        script.extend(fake::webdav_connect_script());
        let (setup, _backend) = fake::plain(
            "reauth-consent",
            fake::ScriptedProbes::new(script),
            fake::ScriptedFlow::new(Vec::new()),
        );
        fake::block(
            setup
                .lifecycle
                .connect_disclosed(dav_input(DAV, PROVIDER_PASSWORD), Some(disclosure(DAV))),
        )
        .expect("disclosed connect");
        let previous = row(&setup.path, ProviderKind::Webdav);
        {
            let mut store = SyncProviderStore::open(&setup.path).expect("provider store");
            assert!(store
                .complete_journal(&ownership(&previous))
                .expect("complete")
                .is_some());
        }

        fake::block(setup.lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)))
            .expect("reauthorization installs a proven credential");

        let replaced = row(&setup.path, ProviderKind::Webdav);
        assert_ne!(replaced.grant_id, previous.grant_id);
        assert_ne!(replaced.configuration_id, previous.configuration_id);
        assert_eq!(replaced.consent_version, Some(4));
        assert_eq!(replaced.consent_destination.as_deref(), Some(DAV));
        assert_eq!(
            replaced.consent_categories.as_deref(),
            Some(DISCLOSURE_CATEGORIES_JSON)
        );
        assert_eq!(replaced.journal_completed_at, None);
        assert_eq!(replaced.verification, Verification::Verified);
        assert!(replaced.active);

        let value = read_state(&setup);
        assert_eq!(value["consent"]["destination"], DAV);
        assert!(value["lastSuccess"].is_null());
    }

    #[test]
    fn reauthorization_cannot_invent_missing_consent_but_a_disclosed_connect_can() {
        let mut script = fake::webdav_connect_script();
        script.extend(fake::webdav_connect_script());
        let (setup, _backend) = fake::plain(
            "legacy-consent",
            fake::ScriptedProbes::new(script),
            fake::ScriptedFlow::new(Vec::new()),
        );
        {
            // The exact M2 shape: active and verified, but no grant,
            // configuration identity, consent or completion.
            let store = SyncProviderStore::open(&setup.path).expect("provider store");
            insert_raw(&store, "webdav", DAV, "verified", 1, None).expect("legacy row");
        }
        let legacy = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(legacy.configuration_id, None);
        assert_eq!(legacy.consent_version, None);

        fake::block(setup.lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)))
            .expect("reauthorization");

        let replaced = row(&setup.path, ProviderKind::Webdav);
        assert_ne!(replaced.grant_id, legacy.grant_id);
        assert!(replaced.configuration_id.is_some());
        assert_eq!(replaced.consent_version, None);
        assert_eq!(replaced.journal_completed_at, None);
        let value = read_state(&setup);
        assert!(value["consent"].is_null());
        assert!(value["lastSuccess"].is_null());

        // The only way to establish the initial disclosure is a fresh,
        // explicitly consented connect after a disconnect.
        fake::block(setup.lifecycle.disconnect(ProviderKind::Webdav)).expect("disconnect");
        fake::block(
            setup
                .lifecycle
                .connect_disclosed(dav_input(DAV, PROVIDER_PASSWORD), Some(disclosure(DAV))),
        )
        .expect("disclosed connect");
        let consented = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(consented.consent_version, Some(4));
        assert_eq!(consented.consent_destination.as_deref(), Some(DAV));
    }

    #[test]
    fn read_sync_settings_scopes_consent_and_completion_to_the_current_configuration() {
        // A fresh database exposes neither approval nor completion.
        let fresh = settings(store(), fake_secrets(FakeBackend::new()));
        let value = serialized(&fresh.snapshot().expect("snapshot"));
        assert!(value["consent"].is_null());
        assert!(value["lastSuccess"].is_null());

        // A completed, consented configuration exposes both, scoped.
        let mut provider = store();
        let active = consented_active(&mut provider);
        let completed = provider
            .complete_journal(&ownership(&active))
            .expect("complete")
            .expect("current ownership completes");
        let completed_at = completed.journal_completed_at.clone().expect("timestamp");
        let state = settings(provider, fake_secrets(FakeBackend::new()));
        let value = serialized(&state.snapshot().expect("snapshot"));
        assert_eq!(value["consent"]["destination"], DAV);
        assert_eq!(value["consent"]["disclosureVersion"], 4);
        assert_eq!(
            value["consent"]["categories"].to_string(),
            DISCLOSURE_CATEGORIES_JSON
        );
        assert_eq!(value["lastSuccess"]["completedAt"], completed_at);
        assert_eq!(
            value["lastSuccess"]["scope"]["configurationId"].as_str(),
            active.configuration_id.as_deref()
        );
        assert_eq!(value["lastSuccess"]["scope"]["kind"], "webdav");
        assert_eq!(value["lastSuccess"]["scope"]["destination"], DAV);

        // A verified configuration that never completed a reconcile exposes
        // consent but no success time.
        let mut uncompleted = store();
        let approved = {
            let grant = uncompleted.allocate_grant_id().expect("grant id");
            let consent = expected_consent(DAV);
            uncompleted
                .approve_grant_disclosed_owned(
                    ProviderKind::Webdav,
                    DAV,
                    None,
                    &grant,
                    Some(&consent),
                    None,
                )
                .expect("approve")
                .expect("fresh approval")
        };
        assert!(uncompleted
            .record_verification_success(&approved)
            .expect("verify"));
        let state = settings(uncompleted, fake_secrets(FakeBackend::new()));
        let value = serialized(&state.snapshot().expect("snapshot"));
        assert_eq!(value["consent"]["destination"], DAV);
        assert!(value["lastSuccess"].is_null());

        // A failed, retained configuration keeps the disclosure it recorded;
        // only activity, eligibility and completion are gone. Exposing the
        // recorded consent is native state, not an enablement decision.
        let mut failed = store();
        let active = consented_active(&mut failed);
        assert!(failed.record_verification_failure(&active).expect("fail"));
        let state = settings(failed, fake_secrets(FakeBackend::new()));
        let value = serialized(&state.snapshot().expect("snapshot"));
        assert_eq!(value["provider"]["verification"], "failed");
        assert_eq!(value["provider"]["active"], false);
        assert_eq!(value["consent"]["destination"], DAV);
        assert!(value["lastSuccess"].is_null());

        // Revocation clears both, so nothing is inherited by a later setup.
        let mut revoked = store();
        let active = consented_active(&mut revoked);
        assert!(revoked
            .complete_journal(&ownership(&active))
            .expect("complete")
            .is_some());
        let current = one(&mut revoked);
        assert!(revoked.disconnect(&current).expect("revoke"));
        let state = settings(revoked, fake_secrets(FakeBackend::new()));
        let value = serialized(&state.snapshot().expect("snapshot"));
        assert!(value["consent"].is_null());
        assert!(value["lastSuccess"].is_null());
    }

    #[test]
    fn completion_requires_current_consented_ownership() {
        let mut store = store();
        let active = consented_active(&mut store);

        // A no-upload reconcile is eligible: completion is a property of the
        // ownership that converged, not of an upload.
        let first = store
            .complete_journal(&ownership(&active))
            .expect("complete")
            .expect("current ownership completes");
        let completed_at = first.journal_completed_at.clone().expect("timestamp");
        assert!(completed_at.len() <= 64);
        assert!(completed_at.ends_with('Z'));

        // Stale revision, grant, configuration or destination writes nothing.
        let mut stale = active.clone();
        stale.attempt_revision += 1;
        let wrong_grant = CompletionOwnership {
            grant_id: "ffffffffffffffffffffffffffffffff",
            ..ownership(&active)
        };
        let wrong_configuration = CompletionOwnership {
            configuration_id: "ffffffffffffffffffffffffffffffff",
            ..ownership(&active)
        };
        let wrong_destination = CompletionOwnership {
            destination: "/elsewhere",
            ..ownership(&active)
        };
        let before = snapshot(&mut store);
        assert!(store
            .complete_journal(&ownership(&stale))
            .expect("stale")
            .is_none());
        assert!(store
            .complete_journal(&wrong_grant)
            .expect("grant")
            .is_none());
        assert!(store
            .complete_journal(&wrong_configuration)
            .expect("configuration")
            .is_none());
        assert!(store
            .complete_journal(&wrong_destination)
            .expect("destination")
            .is_none());
        assert_eq!(snapshot(&mut store), before);

        // Revocation invalidates the ticket's ownership.
        let current = one(&mut store);
        assert!(store.disconnect(&current).expect("revoke"));
        assert!(store
            .complete_journal(&ownership(&active))
            .expect("revoked")
            .is_none());
    }

    #[test]
    fn an_accepted_completion_advances_the_recorded_time_without_a_duplicate_row() {
        let mut store = store();
        let active = consented_active(&mut store);
        // Seed the completion a previous successful run of this same
        // configuration left behind, so advancement is deterministic without a
        // sleep.
        store
            .0
            .execute(
                "UPDATE sync_provider SET journal_completed_at = ?1",
                [OLD_APPROVAL],
            )
            .expect("seed an earlier completion");
        let seeded = one(&mut store);
        assert_eq!(seeded.journal_completed_at.as_deref(), Some(OLD_APPROVAL));

        // FR-11 records the latest successful journal completion, so the next
        // accepted reconcile replaces the earlier time for this configuration.
        let completed = store
            .complete_journal(&ownership(&seeded))
            .expect("complete")
            .expect("current ownership completes");
        let advanced = completed.journal_completed_at.clone().expect("timestamp");
        assert_ne!(advanced.as_str(), OLD_APPROVAL);
        assert!(advanced.len() <= 64);
        assert!(advanced.ends_with('Z'));
        assert_eq!(completed.attempt_revision, seeded.attempt_revision);
        assert_eq!(completed.configuration_id, seeded.configuration_id);

        let persisted = one(&mut store);
        assert_eq!(persisted.journal_completed_at, Some(advanced.clone()));
        assert_eq!(
            snapshot(&mut store).len(),
            1,
            "completion never inserts a second row"
        );

        // A stale ticket writes neither an advancement nor an older value.
        let mut stale = seeded.clone();
        stale.attempt_revision += 1;
        assert!(store
            .complete_journal(&ownership(&stale))
            .expect("stale")
            .is_none());
        assert_eq!(one(&mut store).journal_completed_at, Some(advanced));
    }

    #[test]
    fn completion_is_refused_without_consent_or_activity() {
        let mut provider = store();
        let grant = provider.allocate_grant_id().expect("grant id");
        let approved = provider
            .approve_grant_owned(ProviderKind::Webdav, DAV, None, &grant, None)
            .expect("approve")
            .expect("fresh approval");
        let unverified = one(&mut provider);
        assert!(provider
            .complete_journal(&ownership(&unverified))
            .expect("unverified")
            .is_none());

        // Verified but never disclosed: approval is not inferred.
        assert!(provider
            .record_verification_success(&approved)
            .expect("verify"));
        let active = one(&mut provider);
        assert_eq!(active.consent_version, None);
        assert!(provider
            .complete_journal(&ownership(&active))
            .expect("unconsented")
            .is_none());
        assert_eq!(one(&mut provider).journal_completed_at, None);

        // A failed verification keeps the consent it already had, but a failed
        // configuration can never complete.
        let mut failed = store();
        let active = consented_active(&mut failed);
        assert!(failed.record_verification_failure(&active).expect("fail"));
        let failed_row = one(&mut failed);
        assert_eq!(failed_row.verification, Verification::Failed);
        assert!(!failed_row.active);
        assert_eq!(failed_row.consent_version, Some(4));
        assert!(failed
            .complete_journal(&ownership(&failed_row))
            .expect("failed")
            .is_none());
    }

    #[test]
    fn foreground_candidate_is_the_active_verified_consented_configuration() {
        let empty = store();
        assert!(empty.foreground_candidate().expect("candidate").is_none());

        // A verified configuration without disclosure is not publishable.
        let mut unconsented = store();
        assert!(unconsented
            .approve(ProviderKind::Webdav, DAV, None, None)
            .expect("approve"));
        let approved = one(&mut unconsented);
        assert!(unconsented
            .record_verification_success(&approved)
            .expect("verify"));
        assert!(unconsented
            .foreground_candidate()
            .expect("candidate")
            .is_none());

        // A consented active row exposes its scope, credential address and a
        // completion scoped to that configuration.
        let mut provider = store();
        let active = consented_active(&mut provider);
        let candidate = provider
            .foreground_candidate()
            .expect("candidate")
            .expect("eligible");
        assert_eq!(
            candidate.scope.configuration_id,
            active.configuration_id.clone().expect("configuration id")
        );
        assert_eq!(candidate.scope.kind, ProviderKind::Webdav);
        assert_eq!(candidate.scope.destination, DAV);
        assert_eq!(candidate.row.attempt_revision, active.attempt_revision);
        assert_eq!(
            candidate.address.id(),
            active.grant_id.as_deref().expect("grant id")
        );
        assert!(candidate.last_success.is_none());

        let completed = provider
            .complete_journal(&candidate.ownership().expect("ownership"))
            .expect("complete")
            .expect("current ownership completes");
        let refreshed = provider
            .foreground_candidate()
            .expect("candidate")
            .expect("eligible");
        assert_eq!(
            refreshed
                .last_success
                .expect("scoped completion")
                .completed_at,
            completed.journal_completed_at.expect("timestamp")
        );

        // Reauthorization deactivation removes eligibility until the
        // replacement wins its activation CAS.
        assert!(provider
            .deactivate_owned(&active)
            .expect("reserve")
            .is_some());
        assert!(provider
            .foreground_candidate()
            .expect("candidate")
            .is_none());

        // A retained M2 row has consent-free, grant-free shape and is refused.
        let legacy = store();
        insert_raw(&legacy, "webdav", DAV, "verified", 1, None).expect("legacy row");
        assert!(legacy.foreground_candidate().expect("candidate").is_none());
    }

    // --- TASK-02: content verification epoch and configuration invalidation ---

    const LEGACY_GRANT: &str = "11111111111111111111111111111111";
    const LEGACY_CONFIGURATION: &str = "22222222222222222222222222222222";
    const OTHER_GRANT: &str = "33333333333333333333333333333333";
    const OTHER_CONFIGURATION: &str = "44444444444444444444444444444444";

    fn approve_and_verify(
        store: &mut SyncProviderStore,
        kind: ProviderKind,
        destination: &str,
        app_key: Option<&str>,
    ) -> SyncProviderRow {
        assert!(store
            .approve(kind, destination, app_key, None)
            .expect("approve"));
        let approved = snapshot(store)
            .into_iter()
            .find(|row| row.kind == kind)
            .expect("approved row");
        assert!(store
            .record_verification_success(&approved)
            .expect("verify"));
        snapshot(store)
            .into_iter()
            .find(|row| row.kind == kind && row.active)
            .expect("active row")
    }

    fn active_content_scope(
        store: &mut SyncProviderStore,
        kind: ProviderKind,
        destination: &str,
        app_key: Option<&str>,
    ) -> ContentVerificationScope {
        approve_and_verify(store, kind, destination, app_key);
        store
            .content_verification_scope()
            .expect("scope read")
            .expect("active verified scope")
    }

    /// The categories a version-1 build recorded, before discovery existed.
    const V1_CATEGORIES_JSON: &str = r#"["library-metadata","highlights-and-notes","per-device-progress","referenced-epub-files"]"#;

    #[test]
    fn a_legacy_check_rejects_later_consent_while_a_fresh_table_accepts_later_versions() {
        // An existing table keeps the CHECK it was created with, and SQLite
        // cannot alter a CHECK in place. There is no rebuild step (the owner
        // decided there are no users to migrate), so a developer database
        // created by a version-1 build must be deleted: recording a later
        // consent there fails with a constraint error instead of storing it.
        let path = temp_path("legacy-check");
        let legacy = Connection::open(&path).expect("open legacy database");
        legacy
            .execute_batch(M3_PROVIDER_SCHEMA_WITHOUT_EPOCH)
            .expect("legacy schema");
        legacy
            .execute(
                "INSERT INTO sync_provider
                 (kind,destination,approved_at,verification,active,attempt_revision,
                  grant_id,configuration_id)
                 VALUES ('webdav',?1,?2,'verified',1,7,?3,?4)",
                params![DAV, OLD_APPROVAL, LEGACY_GRANT, LEGACY_CONFIGURATION],
            )
            .expect("legacy row without consent");
        let rejected = legacy
            .execute(
                "UPDATE sync_provider SET consent_version = ?1, consent_destination = destination,
                 consent_categories = ?2",
                params![i64::from(DISCLOSURE_VERSION), DISCLOSURE_CATEGORIES_JSON],
            )
            .expect_err("the pinned legacy CHECK refuses a later consent version");
        assert!(
            rejected.to_string().contains("CHECK constraint failed"),
            "{rejected}"
        );

        // A fresh table pins no version: exactness lives in stored_consent.
        let mut provider = store();
        let consented = consented_active(&mut provider);
        assert!(stored_consent(&consented).is_some());
        for future in [5_i64, 6] {
            provider
                .0
                .execute("UPDATE sync_provider SET consent_version = ?1", [future])
                .expect("a fresh table stores a later version");
            assert_eq!(stored_consent(&one(&mut provider)), None, "v{future}");
        }
        assert!(provider
            .0
            .execute("UPDATE sync_provider SET consent_version = 0", [])
            .is_err());
    }

    #[test]
    fn migrates_a_pre_epoch_provider_schema_additively_preserving_rows() {
        let path = temp_path("pre-epoch-migration");
        {
            let connection = Connection::open(&path).expect("open legacy database");
            connection
                .execute_batch(M3_PROVIDER_SCHEMA_WITHOUT_EPOCH)
                .expect("legacy schema");
            connection
                .execute(
                    "INSERT INTO sync_provider
                     (kind,destination,approved_at,verification,active,app_key,
                      attempt_revision,grant_id,configuration_id,consent_version,
                      consent_destination,consent_categories,journal_completed_at)
                     VALUES ('webdav',?1,?2,'verified',1,NULL,
                             7,?3,?4,1,?1,?5,?2)",
                    params![
                        DAV,
                        OLD_APPROVAL,
                        LEGACY_GRANT,
                        LEGACY_CONFIGURATION,
                        V1_CATEGORIES_JSON,
                    ],
                )
                .expect("legacy active row");
            connection
                .execute(
                    "INSERT INTO sync_provider
                     (kind,destination,approved_at,verification,active,app_key,
                      attempt_revision,grant_id,configuration_id)
                     VALUES ('dropbox',?1,?2,'failed',0,'legacy-key',
                             3,?3,?4)",
                    params![
                        DROPBOX_FOLDER,
                        OLD_APPROVAL,
                        OTHER_GRANT,
                        OTHER_CONFIGURATION
                    ],
                )
                .expect("legacy inactive row");
        }

        let mut migrated = SyncProviderStore::open(&path).expect("migrated store");
        let names = column_names(&migrated);
        assert!(
            names
                .iter()
                .any(|name| name == "content_verification_epoch"),
            "migration did not add the verification epoch column"
        );
        assert_eq!(
            names,
            column_names(&store()),
            "migrated and fresh provider tables must have the same column order"
        );

        let rows = snapshot(&mut migrated);
        assert_eq!(rows.len(), 2);
        let legacy_webdav = rows
            .iter()
            .find(|row| row.kind == ProviderKind::Webdav)
            .expect("webdav row")
            .clone();
        assert_eq!(legacy_webdav.destination, DAV);
        assert_eq!(legacy_webdav.approved_at, OLD_APPROVAL);
        assert_eq!(legacy_webdav.verification, Verification::Verified);
        assert!(legacy_webdav.active);
        assert_eq!(legacy_webdav.app_key, None);
        assert_eq!(legacy_webdav.attempt_revision, 7);
        assert_eq!(legacy_webdav.grant_id.as_deref(), Some(LEGACY_GRANT));
        assert_eq!(
            legacy_webdav.configuration_id.as_deref(),
            Some(LEGACY_CONFIGURATION)
        );
        assert_eq!(legacy_webdav.consent_version, Some(1));
        assert_eq!(legacy_webdav.consent_destination.as_deref(), Some(DAV));
        assert_eq!(
            legacy_webdav.consent_categories.as_deref(),
            Some(V1_CATEGORIES_JSON)
        );
        assert_eq!(
            stored_consent(&legacy_webdav),
            None,
            "a v1 consent survives as data but never authorizes"
        );
        assert_eq!(
            legacy_webdav.journal_completed_at.as_deref(),
            Some(OLD_APPROVAL)
        );
        assert_eq!(legacy_webdav.content_verification_epoch, 0);

        let legacy_dropbox = rows
            .iter()
            .find(|row| row.kind == ProviderKind::Dropbox)
            .expect("dropbox row")
            .clone();
        assert_eq!(legacy_dropbox.destination, DROPBOX_FOLDER);
        assert_eq!(legacy_dropbox.approved_at, OLD_APPROVAL);
        assert_eq!(legacy_dropbox.verification, Verification::Failed);
        assert!(!legacy_dropbox.active);
        assert_eq!(legacy_dropbox.app_key.as_deref(), Some("legacy-key"));
        assert_eq!(legacy_dropbox.attempt_revision, 3);
        assert_eq!(legacy_dropbox.grant_id.as_deref(), Some(OTHER_GRANT));
        assert_eq!(
            legacy_dropbox.configuration_id.as_deref(),
            Some(OTHER_CONFIGURATION)
        );
        assert_eq!(legacy_dropbox.consent_version, None);
        assert_eq!(legacy_dropbox.consent_destination, None);
        assert_eq!(legacy_dropbox.consent_categories, None);
        assert_eq!(legacy_dropbox.journal_completed_at, None);
        assert_eq!(legacy_dropbox.content_verification_epoch, 0);

        let scope = migrated
            .content_verification_scope()
            .expect("scope read")
            .expect("active legacy scope");
        assert_eq!(scope.kind, ProviderKind::Webdav);
        assert_eq!(scope.configuration_id, LEGACY_CONFIGURATION);
        assert_eq!(scope.verification_epoch, 0);
        assert!(scope.active);
        assert_eq!(scope.verification, Verification::Verified);
        assert_eq!(scope.approved_at, OLD_APPROVAL);
        assert_eq!(scope.destination, DAV);
        assert!(migrated
            .content_scope_admits_evidence(&scope)
            .expect("admission"));
        drop(migrated);

        let mut reopened = SyncProviderStore::open(&path).expect("reopen migrated store");
        assert_eq!(column_names(&reopened), names);
        assert_eq!(snapshot(&mut reopened), rows);
        std::fs::remove_file(&path).expect("remove file");
    }

    #[test]
    fn connect_activation_captures_configuration_identity_and_epoch() {
        let (setup, _backend) = fake::plain(
            "content-scope-connect",
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
        );
        let session = fake::block(setup.lifecycle.connect(dav_input(DAV, PROVIDER_PASSWORD)))
            .expect("connect activates");
        assert_eq!(session.kind, ProviderKind::Webdav);

        let mut provider = SyncProviderStore::open(&setup.path).expect("provider store");
        let row = one(&mut provider);
        let scope = provider
            .content_verification_scope()
            .expect("scope read")
            .expect("active verified provider");
        assert_eq!(scope.kind, ProviderKind::Webdav);
        assert_eq!(
            scope.configuration_id,
            row.configuration_id.clone().expect("configuration id")
        );
        assert_eq!(scope.verification_epoch, row.content_verification_epoch);
        assert_eq!(scope.verification_epoch, 1);
        assert!(scope.active);
        assert_eq!(scope.verification, Verification::Verified);
        assert_eq!(scope.approved_at, row.approved_at);
        assert_eq!(scope.destination, DAV);
        assert!(provider
            .content_scope_admits_evidence(&scope)
            .expect("admission"));
    }

    #[test]
    fn reauthorization_invalidates_the_previous_content_scope() {
        let mut store = store();
        let previous = active_content_scope(&mut store, ProviderKind::Webdav, DAV, None);
        let active = one(&mut store);

        let deactivated = store
            .deactivate_owned(&active)
            .expect("deactivate")
            .expect("reserved attempt");
        assert_eq!(deactivated.configuration_id, active.configuration_id);
        assert!(deactivated.content_verification_epoch > active.content_verification_epoch);
        assert!(store.content_verification_scope().expect("scope").is_none());
        assert!(!store
            .content_scope_admits_evidence(&previous)
            .expect("admission"));

        let grant = store.allocate_grant_id().expect("grant id");
        let replacement = store
            .activate_replacement_owned(&deactivated, &grant)
            .expect("activate replacement")
            .expect("replacement wins");
        assert_ne!(replacement.configuration_id, active.configuration_id);
        assert!(replacement.content_verification_epoch > deactivated.content_verification_epoch);
        let current = store
            .content_verification_scope()
            .expect("scope")
            .expect("replacement scope");
        assert_eq!(
            Some(current.configuration_id.clone()),
            replacement.configuration_id
        );
        assert_eq!(
            current.verification_epoch,
            replacement.content_verification_epoch
        );
        assert_ne!(current, previous);
        assert!(!store
            .content_scope_admits_evidence(&previous)
            .expect("admission"));
        assert!(store
            .content_scope_admits_evidence(&current)
            .expect("admission"));
    }

    #[test]
    fn disconnect_advances_the_epoch_and_invalidates_the_previous_content_scope() {
        let mut store = store();
        let previous = active_content_scope(&mut store, ProviderKind::Webdav, DAV, None);
        let active = one(&mut store);

        assert!(store.disconnect(&active).expect("disconnect"));
        let disconnected = one(&mut store);
        assert!(!disconnected.active);
        assert!(disconnected.content_verification_epoch > active.content_verification_epoch);
        assert!(store.content_verification_scope().expect("scope").is_none());
        assert!(!store
            .content_scope_admits_evidence(&previous)
            .expect("admission"));
    }

    #[test]
    fn revocation_advances_the_epoch_and_invalidates_the_previous_content_scope() {
        let mut store = store();
        let previous = active_content_scope(&mut store, ProviderKind::Webdav, DAV, None);
        let active = one(&mut store);

        let revoked = store
            .revoke_owned(&active)
            .expect("revoke")
            .expect("owned row");
        assert_eq!(revoked.configuration_id, active.configuration_id);
        assert!(revoked.content_verification_epoch > active.content_verification_epoch);
        assert!(store.content_verification_scope().expect("scope").is_none());
        assert!(!store
            .content_scope_admits_evidence(&previous)
            .expect("admission"));
    }

    #[test]
    fn provider_switch_invalidates_the_previous_content_scope() {
        let mut store = store();
        let previous = active_content_scope(
            &mut store,
            ProviderKind::Dropbox,
            DROPBOX_FOLDER,
            Some(DROPBOX_KEY),
        );
        let old_active = snapshot(&mut store)
            .into_iter()
            .find(|row| row.kind == ProviderKind::Dropbox)
            .expect("dropbox row");
        assert!(store
            .disconnect(&old_active)
            .expect("disconnect old provider"));

        let current = active_content_scope(&mut store, ProviderKind::Webdav, DAV, None);
        let rows = snapshot(&mut store);
        assert_eq!(rows.len(), 2);
        let active = rows.iter().find(|row| row.active).expect("active row");
        assert_eq!(active.kind, ProviderKind::Webdav);
        let switched_off = rows
            .iter()
            .find(|row| row.kind == ProviderKind::Dropbox)
            .expect("dropbox row");
        assert!(switched_off.content_verification_epoch > old_active.content_verification_epoch);
        assert_ne!(current.kind, previous.kind);
        assert_ne!(current.configuration_id, previous.configuration_id);
        assert_ne!(current, previous);
        assert!(!store
            .content_scope_admits_evidence(&previous)
            .expect("admission"));
        assert!(store
            .content_scope_admits_evidence(&current)
            .expect("admission"));
    }

    #[test]
    fn destination_replacement_invalidates_the_previous_content_scope() {
        let mut store = store();
        let previous = active_content_scope(&mut store, ProviderKind::Webdav, DAV, None);
        let active = one(&mut store);
        let replaced_destination = "https://dav.example.test/replaced";

        let approved = store
            .approve_owned(
                ProviderKind::Webdav,
                replaced_destination,
                None,
                Some(&active),
            )
            .expect("replace destination")
            .expect("owned row");
        assert_ne!(approved.configuration_id, active.configuration_id);
        assert!(approved.content_verification_epoch > active.content_verification_epoch);
        assert!(!approved.active);
        assert!(store.content_verification_scope().expect("scope").is_none());
        assert!(!store
            .content_scope_admits_evidence(&previous)
            .expect("admission"));

        assert!(store
            .record_verification_success(&approved)
            .expect("verify replacement"));
        let current = store
            .content_verification_scope()
            .expect("scope")
            .expect("replacement scope");
        assert_eq!(current.destination, replaced_destination);
        assert_ne!(current.configuration_id, previous.configuration_id);
        assert!(current.verification_epoch > previous.verification_epoch);
        assert!(store
            .content_scope_admits_evidence(&current)
            .expect("admission"));
        assert!(!store
            .content_scope_admits_evidence(&previous)
            .expect("admission"));
    }

    #[test]
    fn verification_failure_invalidates_the_previous_content_scope() {
        let mut store = store();
        let previous = active_content_scope(&mut store, ProviderKind::Webdav, DAV, None);
        let active = one(&mut store);

        assert!(store
            .record_verification_failure(&active)
            .expect("verification failure"));
        let failed = one(&mut store);
        assert_eq!(failed.verification, Verification::Failed);
        assert!(!failed.active);
        assert_eq!(failed.configuration_id, active.configuration_id);
        assert!(failed.content_verification_epoch > active.content_verification_epoch);
        assert!(store.content_verification_scope().expect("scope").is_none());
        assert!(!store
            .content_scope_admits_evidence(&previous)
            .expect("admission"));

        // Re-verifying the same configuration receives a new epoch, so the
        // evidence recorded before the verification loss stays stale.
        assert!(store
            .record_verification_success(&failed)
            .expect("re-verify"));
        let recovered = one(&mut store);
        assert_eq!(recovered.configuration_id, active.configuration_id);
        assert!(recovered.content_verification_epoch > failed.content_verification_epoch);
        let current = store
            .content_verification_scope()
            .expect("scope")
            .expect("recovered scope");
        assert!(store
            .content_scope_admits_evidence(&current)
            .expect("admission"));
        assert!(!store
            .content_scope_admits_evidence(&previous)
            .expect("admission"));
    }

    #[test]
    fn late_old_scope_evidence_admission_is_rejected_as_stale() {
        let path = temp_path("content-scope-late-evidence");
        let mut provider = SyncProviderStore::open(&path).expect("provider store");
        let stale = active_content_scope(&mut provider, ProviderKind::Webdav, DAV, None);
        let active = one(&mut provider);
        assert!(provider
            .record_verification_failure(&active)
            .expect("verification failure"));

        let mut observer = Connection::open(&path).expect("observer connection");
        observer
            .busy_timeout(Duration::from_secs(5))
            .expect("busy timeout");
        {
            let tx = observer
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .expect("immediate transaction");
            assert!(content_verification_scope(&tx).expect("scope").is_none());
            assert!(!content_scope_admits_evidence(&tx, &stale).expect("admission"));
            tx.commit().expect("commit observer");
        }

        let failed = one(&mut provider);
        assert!(provider
            .record_verification_success(&failed)
            .expect("re-verify"));
        let current = provider
            .content_verification_scope()
            .expect("scope")
            .expect("current verified scope");
        assert_ne!(current, stale);
        assert!(current.verification_epoch > stale.verification_epoch);

        {
            let tx = observer
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .expect("immediate transaction");
            assert_eq!(
                content_verification_scope(&tx).expect("scope"),
                Some(current.clone())
            );
            assert!(content_scope_admits_evidence(&tx, &current).expect("admission"));
            assert!(!content_scope_admits_evidence(&tx, &stale).expect("admission"));

            let mut wrong_epoch = current.clone();
            wrong_epoch.verification_epoch = stale.verification_epoch;
            let mut wrong_configuration = current.clone();
            wrong_configuration.configuration_id = "ffffffffffffffffffffffffffffffff".to_string();
            let mut wrong_active = current.clone();
            wrong_active.active = false;
            let mut wrong_verification = current.clone();
            wrong_verification.verification = Verification::Failed;
            let mut wrong_destination = current.clone();
            wrong_destination.destination = format!("{DAV}/other");
            let mut wrong_approval = current.clone();
            wrong_approval.approved_at = OLD_APPROVAL.to_string();
            let mut wrong_kind = current.clone();
            wrong_kind.kind = ProviderKind::Dropbox;
            for candidate in [
                wrong_epoch,
                wrong_configuration,
                wrong_active,
                wrong_verification,
                wrong_destination,
                wrong_approval,
                wrong_kind,
            ] {
                assert!(
                    !content_scope_admits_evidence(&tx, &candidate).expect("admission"),
                    "a mismatched scope must not admit evidence"
                );
            }
            tx.commit().expect("commit observer");
        }
        drop(observer);
        std::fs::remove_file(&path).expect("remove file");
    }

    #[test]
    fn verification_epoch_overflow_is_a_storage_error_without_a_write() {
        let mut store = store();
        approve_and_verify(&mut store, ProviderKind::Webdav, DAV, None);
        store
            .0
            .execute(
                "UPDATE sync_provider SET content_verification_epoch = ?1",
                [i64::MAX],
            )
            .expect("seed exhausted epoch");
        let exhausted = one(&mut store);
        let before = snapshot(&mut store);

        let error = cas_outcome(store.disconnect(&exhausted))
            .expect_err("an exhausted verification epoch cannot wrap");
        assert_eq!(error.code, SyncErrorCode::StorageError);
        assert_eq!(snapshot(&mut store), before);
        assert_eq!(one(&mut store).content_verification_epoch, i64::MAX);

        store
            .0
            .execute(
                "UPDATE sync_provider SET content_verification_epoch = 0",
                [],
            )
            .expect("reset epoch");
        let reset = one(&mut store);
        assert!(store.disconnect(&reset).expect("disconnect"));
        assert_eq!(one(&mut store).verification, Verification::Unverified);
    }

    #[test]
    fn journal_completion_cannot_mint_or_change_content_scope() {
        let mut provider = store();
        let active = consented_active(&mut provider);
        let scope = provider
            .content_verification_scope()
            .expect("scope")
            .expect("active consented scope");
        let completed = provider
            .complete_journal(&ownership(&active))
            .expect("complete")
            .expect("current ownership completes");
        assert_eq!(completed.configuration_id, active.configuration_id);
        assert_eq!(
            completed.content_verification_epoch,
            active.content_verification_epoch
        );
        let after = provider
            .content_verification_scope()
            .expect("scope")
            .expect("scope remains current");
        assert_eq!(after, scope);
        assert!(provider
            .content_scope_admits_evidence(&scope)
            .expect("admission"));

        // An approved but unverified row has no current scope, and journal
        // completion writes nothing and cannot create one.
        let mut unverified = store();
        assert!(unverified
            .approve(ProviderKind::Webdav, DAV, None, None)
            .expect("approve"));
        let approved = one(&mut unverified);
        assert!(unverified
            .complete_journal(&ownership(&approved))
            .expect("unconsented completion")
            .is_none());
        assert_eq!(
            one(&mut unverified).content_verification_epoch,
            approved.content_verification_epoch
        );
        assert!(unverified
            .content_verification_scope()
            .expect("scope")
            .is_none());

        // The production half exposes only scope reads/admission; it cannot
        // write evidence from an upload acknowledgement, journal completion or
        // caller-supplied boolean.
        const SOURCE: &str = include_str!("sync_provider.rs");
        let (production, _) = SOURCE
            .split_once("\n#[cfg(test)]\npub(crate) mod fake")
            .expect("production half boundary");
        for forbidden in [
            "content_recoverability",
            "evidence_id",
            "record_evidence",
            "grant_evidence",
            "admit_evidence(connection: &Connection, verified: bool",
        ] {
            assert!(
                !production.contains(forbidden),
                "sync_provider.rs production half references {forbidden}"
            );
        }
        assert!(production.contains("fn content_scope_admits_evidence"));
        assert!(production.contains("content_verification_epoch"));
    }

    // ------------------------------------------------------------------
    // Cover objects follow the configuration they were found in (LIB-016)
    // ------------------------------------------------------------------

    const COVER_BOOK: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    /// A provider store on a database the catalog migration has already run on, as in
    /// production.
    fn store_on_migrated_catalog() -> SyncProviderStore {
        let mut connection = Connection::open_in_memory().unwrap();
        crate::content_store::migrate(&mut connection).unwrap();
        crate::catalog_schema::migrate(&mut connection).unwrap();
        SyncProviderStore::initialize(connection).unwrap()
    }

    /// One cover row for each of three scopes. An approval keeps the rows of its own
    /// scope only, so a test seeds them after the approval it starts from.
    fn seed_cover_rows(store: &SyncProviderStore) {
        for (provider, scope) in [
            ("webdav", DAV),
            ("webdav", "https://other.example.test/b"),
            ("dropbox", "/Books"),
        ] {
            store
                .0
                .execute(
                    "INSERT INTO cover_objects VALUES (?1, ?2, ?3, 'present', 't')",
                    params![provider, scope, COVER_BOOK],
                )
                .unwrap();
        }
    }

    fn cover_scopes(store: &SyncProviderStore) -> Vec<(String, String)> {
        let mut statement = store
            .0
            .prepare("SELECT provider, scope FROM cover_objects ORDER BY provider, scope")
            .unwrap();
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    fn scope(provider: &str, scope: &str) -> (String, String) {
        (provider.to_owned(), scope.to_owned())
    }

    #[test]
    fn every_revocation_clears_the_cover_rows_of_the_revoked_scope_only() {
        for transition in 0..3 {
            let mut store = store_on_migrated_catalog();
            let active = consented_active(&mut store);
            seed_cover_rows(&store);
            match transition {
                0 => assert!(store.revoke_owned(&active).unwrap().is_some()),
                1 => assert!(store.revoke_unpublished_owned(&active).unwrap().is_some()),
                _ => assert!(store.disconnect(&active).unwrap()),
            }
            assert_eq!(
                cover_scopes(&store),
                [
                    scope("dropbox", "/Books"),
                    scope("webdav", "https://other.example.test/b")
                ],
                "transition {transition}"
            );
        }
    }

    #[test]
    fn a_revocation_that_lost_its_compare_and_swap_clears_nothing() {
        let mut store = store_on_migrated_catalog();
        let active = consented_active(&mut store);
        seed_cover_rows(&store);
        let mut stale = active.clone();
        stale.attempt_revision += 5;
        assert!(store.revoke_owned(&stale).unwrap().is_none());
        assert_eq!(cover_scopes(&store).len(), 3);
    }

    #[test]
    fn reauthorizing_keeps_the_cover_rows_of_its_scope() {
        let mut store = store_on_migrated_catalog();
        let active = consented_active(&mut store);
        seed_cover_rows(&store);
        let deactivated = store
            .deactivate_owned(&active)
            .unwrap()
            .expect("deactivated");
        let grant = store.allocate_grant_id().unwrap();
        store
            .activate_replacement_owned(&deactivated, &grant)
            .unwrap()
            .expect("replaced");
        assert_eq!(cover_scopes(&store).len(), 3);
    }

    #[test]
    fn approving_a_new_destination_or_provider_clears_every_other_scope() {
        let consent = expected_consent(DAV);
        // The same scope approved again keeps its rows and drops the others.
        let mut store = store_on_migrated_catalog();
        let active = consented_active(&mut store);
        seed_cover_rows(&store);
        let grant = store.allocate_grant_id().unwrap();
        store
            .approve_grant_disclosed_owned(
                ProviderKind::Webdav,
                DAV,
                None,
                &grant,
                Some(&consent),
                Some(&active),
            )
            .unwrap()
            .expect("approved");
        assert_eq!(cover_scopes(&store), [scope("webdav", DAV)]);

        // Another destination of the same provider leaves no row of the old one.
        let mut store = store_on_migrated_catalog();
        let active = consented_active(&mut store);
        seed_cover_rows(&store);
        let grant = store.allocate_grant_id().unwrap();
        let next = "https://other.example.test/b";
        store
            .approve_grant_disclosed_owned(
                ProviderKind::Webdav,
                next,
                None,
                &grant,
                Some(&expected_consent(next)),
                Some(&active),
            )
            .unwrap()
            .expect("approved");
        assert_eq!(cover_scopes(&store), [scope("webdav", next)]);

        // Another provider leaves none of the first one's.
        let mut store = store_on_migrated_catalog();
        seed_cover_rows(&store);
        let grant = store.allocate_grant_id().unwrap();
        store
            .approve_grant_disclosed_owned(
                ProviderKind::Dropbox,
                "/Books",
                Some("app-key"),
                &grant,
                Some(&expected_consent("/Books")),
                None,
            )
            .unwrap()
            .expect("approved");
        assert_eq!(cover_scopes(&store), [scope("dropbox", "/Books")]);
    }

    #[test]
    fn a_failed_approval_keeps_the_cover_rows() {
        let mut store = store_on_migrated_catalog();
        let active = consented_active(&mut store);
        seed_cover_rows(&store);
        let mut stale = active.clone();
        stale.attempt_revision += 5;
        let grant = store.allocate_grant_id().unwrap();
        let next = "https://other.example.test/b";
        assert!(store
            .approve_grant_disclosed_owned(
                ProviderKind::Webdav,
                next,
                None,
                &grant,
                Some(&expected_consent(next)),
                Some(&stale),
            )
            .unwrap()
            .is_none());
        assert_eq!(cover_scopes(&store).len(), 3);
    }

    #[test]
    fn a_disconnect_through_the_lifecycle_clears_its_scope_and_a_bare_database_still_works() {
        let (setup, _backend) = fake::plain(
            "disconnect-covers",
            fake::ScriptedProbes::new(fake::webdav_connect_script()),
            fake::ScriptedFlow::new(Vec::new()),
        );
        fake::block(
            setup
                .lifecycle
                .connect_disclosed(dav_input(DAV, PROVIDER_PASSWORD), Some(disclosure(DAV))),
        )
        .expect("disclosed connect");
        {
            let mut connection = Connection::open(&setup.path).unwrap();
            crate::content_store::migrate(&mut connection).unwrap();
            crate::catalog_schema::migrate(&mut connection).unwrap();
            connection
                .execute(
                    "INSERT INTO cover_objects VALUES ('webdav', ?1, ?2, 'present', 't')",
                    params![DAV, COVER_BOOK],
                )
                .unwrap();
        }
        fake::block(setup.lifecycle.disconnect(ProviderKind::Webdav)).expect("disconnect");
        let store = SyncProviderStore::open(&setup.path).expect("provider store");
        assert!(cover_scopes(&store).is_empty());
    }
}
