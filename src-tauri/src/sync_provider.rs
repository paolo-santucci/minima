/* SPDX-License-Identifier: MPL-2.0 */
use crate::sync_http::{SyncError, SyncErrorCode};
use crate::sync_secret::{
    ProviderKey, SecretAvailability, SecretPresence, SecretShape, SecretStore,
};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Serialize, Serializer};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// Sync provider kind; the database stores exactly these two values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProviderKind {
    Dropbox,
    Webdav,
}

impl ProviderKind {
    fn as_str(self) -> &'static str {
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
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SyncProviderRow {
    pub(crate) kind: ProviderKind,
    pub(crate) destination: String,
    pub(crate) approved_at: String,
    pub(crate) verification: Verification,
    pub(crate) active: bool,
    pub(crate) app_key: Option<String>,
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

    fn initialize(mut connection: Connection) -> rusqlite::Result<Self> {
        connection.busy_timeout(BUSY_TIMEOUT)?;
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(include_str!("sync_provider_schema.sql"))?;
        tx.commit()?;
        Ok(Self(connection))
    }

    /// Read every configured provider row in stable kind order.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the read fails.
    pub(crate) fn snapshot(&self) -> rusqlite::Result<Vec<SyncProviderRow>> {
        let mut statement = self.0.prepare(
            "SELECT kind, destination, approved_at, verification, active, app_key
             FROM sync_provider ORDER BY kind",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(SyncProviderRow {
                kind: row.get(0)?,
                destination: row.get(1)?,
                approved_at: row.get(2)?,
                verification: row.get(3)?,
                active: row.get(4)?,
                app_key: row.get(5)?,
            })
        })?;
        rows.collect()
    }

    /// Approve a provider destination, resetting verification to unverified
    /// and deactivating the row in the same transaction.
    ///
    /// `expected` is the exact prior row the caller observed, or `None` when
    /// the kind is expected to be absent. A mismatch returns `Ok(false)` and
    /// writes nothing.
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
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = match expected {
            None => tx.execute(
                "INSERT INTO sync_provider (kind, destination, approved_at, verification, active, app_key)
                 VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'unverified', 0, ?3)
                 ON CONFLICT(kind) DO NOTHING",
                params![kind.as_str(), destination, app_key],
            )?,
            Some(expected) => {
                if expected.kind != kind {
                    return Ok(false);
                }
                tx.execute(
                    "UPDATE sync_provider
                     SET destination = ?2, approved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                         verification = 'unverified', active = 0, app_key = ?3
                     WHERE kind = ?1 AND destination = ?4 AND approved_at = ?5
                       AND verification = ?6 AND active = ?7 AND app_key IS ?8",
                    params![
                        kind.as_str(),
                        destination,
                        app_key,
                        expected.destination,
                        expected.approved_at,
                        expected.verification.as_str(),
                        expected.active,
                        expected.app_key.as_deref(),
                    ],
                )?
            }
        };
        if changed != 1 {
            return Ok(false);
        }
        tx.commit()?;
        Ok(true)
    }

    /// Record a successful verification probe and activate the provider.
    ///
    /// Returns `Ok(false)` when `expected` no longer matches the stored row.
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
        self.cas_transition(expected, Verification::Verified, true)
    }

    /// Record a failed verification probe and deactivate the provider.
    ///
    /// Returns `Ok(false)` when `expected` no longer matches the stored row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn record_verification_failure(
        &mut self,
        expected: &SyncProviderRow,
    ) -> rusqlite::Result<bool> {
        self.cas_transition(expected, Verification::Failed, false)
    }

    /// Disconnect the provider, resetting verification and clearing `active`.
    ///
    /// Returns `Ok(false)` when `expected` no longer matches the stored row.
    ///
    /// # Errors
    ///
    /// Returns the underlying SQLite error when the transaction fails; the
    /// transaction is rolled back before returning.
    pub(crate) fn disconnect(&mut self, expected: &SyncProviderRow) -> rusqlite::Result<bool> {
        self.cas_transition(expected, Verification::Unverified, false)
    }

    fn cas_transition(
        &mut self,
        expected: &SyncProviderRow,
        verification: Verification,
        active: bool,
    ) -> rusqlite::Result<bool> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE sync_provider SET verification = ?2, active = ?3
             WHERE kind = ?1 AND destination = ?4 AND approved_at = ?5
               AND verification = ?6 AND active = ?7 AND app_key IS ?8",
            params![
                expected.kind.as_str(),
                verification.as_str(),
                active,
                expected.destination,
                expected.approved_at,
                expected.verification.as_str(),
                expected.active,
                expected.app_key.as_deref(),
            ],
        )?;
        if changed != 1 {
            return Ok(false);
        }
        tx.commit()?;
        Ok(true)
    }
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
    #[serde(serialize_with = "serialize_kind")]
    kind: ProviderKind,
    destination: String,
    verification: Verification,
    active: bool,
    app_key: Option<String>,
    webdav_auth_mode: Option<WebdavAuthMode>,
    credential_present: bool,
}

/// Credential-free settings snapshot returned by `read_sync_settings`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncSettingsSnapshot {
    secure_storage: SecureStorage,
    provider: Option<ProviderRecord>,
}

/// Serialize the provider kind with the same lowercase strings the schema and
/// the frontend contract use.
fn serialize_kind<S: Serializer>(kind: &ProviderKind, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(kind.as_str())
}

/// Native state behind `read_sync_settings`.
///
/// It owns the provider store connection and the credential-port handle. It
/// holds no credential and performs no provider I/O.
pub(crate) struct SyncSettingsState {
    provider: Mutex<SyncProviderStore>,
    secrets: Arc<SecretStore>,
}

impl SyncSettingsState {
    /// Build the settings state from explicit dependencies. Construction does
    /// no provider, credential or network I/O.
    pub(crate) fn new(provider: SyncProviderStore, secrets: Arc<SecretStore>) -> Self {
        Self {
            provider: Mutex::new(provider),
            secrets,
        }
    }

    /// Read the provider row under one short lock, release it, then answer
    /// credential availability and presence outside the guard.
    ///
    /// The provider read happens first so a storage failure returns
    /// `storage-error` without touching the credential backend. The backend is
    /// probed, never loaded: presence and WebDAV auth mode come from envelope
    /// metadata, and a missing backend reports `secureStorage: unavailable`
    /// instead of failing the command.
    ///
    /// # Errors
    ///
    /// Returns `storage-error` when the provider row cannot be read.
    pub(crate) fn snapshot(&self) -> Result<SyncSettingsSnapshot, SyncError> {
        let rows = {
            let guard = self.provider.lock().map_err(|_| storage_error())?;
            guard.snapshot().map_err(|_| storage_error())?
        };
        let selected = selected_row(rows);
        match selected {
            Some(row) => {
                let presence = self.secrets.presence(secret_key(row.kind));
                let provider = provider_record(&row, presence);
                let storage = if reachable(presence) {
                    SecureStorage::Available
                } else {
                    SecureStorage::Unavailable
                };
                Ok(SyncSettingsSnapshot {
                    secure_storage: storage,
                    provider: Some(provider),
                })
            }
            None => {
                let storage = match self.secrets.availability() {
                    SecretAvailability::Available => SecureStorage::Available,
                    SecretAvailability::Unavailable => SecureStorage::Unavailable,
                };
                Ok(SyncSettingsSnapshot {
                    secure_storage: storage,
                    provider: None,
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
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || state.snapshot())
        .await
        .map_err(|_| storage_error())?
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

fn secret_key(kind: ProviderKind) -> ProviderKey {
    match kind {
        ProviderKind::Dropbox => ProviderKey::Dropbox,
        ProviderKind::Webdav => ProviderKey::Webdav,
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_http::SyncErrorCode;
    use crate::sync_secret::{
        fake::FakeBackend, BackendError, SecretCredential, SecretOutcome, SecretStore,
    };
    use rusqlite::{params, Connection};
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::Duration;

    const DROPBOX_KEY: &str = "public-client-key";
    const OLD_APPROVAL: &str = "2000-01-01T00:00:00.000Z";
    const SHORT_WAIT: Duration = Duration::from_millis(100);
    const SENTINEL_TOKEN: &str = "SENTINEL-BEARER";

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

        let mut mismatched = updated.clone();
        mismatched.verification = Verification::Failed;
        let before = snapshot(&mut store);
        assert!(!store
            .approve(
                ProviderKind::Dropbox,
                "/Apps/third",
                Some("third-key"),
                Some(&mismatched)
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
                "app_key"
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

    #[test]
    fn read_on_a_fresh_database_returns_no_provider_and_loads_no_credential() {
        let backend = FakeBackend::new();
        let secrets = fake_secrets(Arc::clone(&backend));
        let state = settings(store(), Arc::clone(&secrets));

        let snapshot = state.snapshot().expect("empty snapshot");

        assert_eq!(
            serialized(&snapshot),
            serde_json::json!({ "secureStorage": "available", "provider": null })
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
        assert_eq!(
            secrets.store(
                crate::sync_secret::ProviderKey::Webdav,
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
                }
            })
        );
        // Presence is decided from envelope metadata: one read, never a load.
        assert_eq!(backend.reads(), 1);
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
        assert_eq!(backend.reads(), 1, "presence read, never a credential load");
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
}
