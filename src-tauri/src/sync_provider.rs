/* SPDX-License-Identifier: MPL-2.0 */
use crate::sync_auth::core::TokenResponse;
use crate::sync_auth::{
    exchange, AccessTokenCache, AuthOutcome, BeginError, ExchangeError, FlowRegistry,
    NativeTokenSender, SystemClock, TokenSender,
};
use crate::sync_http::{validate_destination, SyncError, SyncErrorCode, SyncSessionCounter};
use crate::sync_secret::{
    ProviderKey, SecretAvailability, SecretCredential, SecretOutcome, SecretPresence, SecretShape,
    SecretStore,
};
use crate::sync_verify::{
    check_folder_with, probe_with, NativeProbeSender, ProbeEntropyError, ProbeSender,
};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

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
    type Sender: ProbeSender + Sync;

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
/// `wait` is blocking because it drives the loopback listener; the lifecycle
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

/// Production launcher: the external system browser on desktop.
pub(crate) struct SystemBrowser;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
impl BrowserLauncher for SystemBrowser {
    fn open(&self, url: &str) -> Result<(), ()> {
        tauri_plugin_opener::open_url(url, None::<&str>).map_err(|_| ())
    }
}

/// Mobile shells deliver the callback through the `minima://` adapter, which
/// is authored but not wired in M2 (TASK-14). Until then a mobile setup cannot
/// complete, so it reports the typed denial instead of opening anything.
#[cfg(any(target_os = "android", target_os = "ios"))]
impl BrowserLauncher for SystemBrowser {
    fn open(&self, _url: &str) -> Result<(), ()> {
        Err(())
    }
}

/// The single-pending-flow registry plus the bounded token exchange.
///
/// The production implementation binds `127.0.0.1:53682`, opens the browser
/// after a successful bind and exchanges the callback once. It exists as a
/// seam so the lifecycle and its gates are unit-tested without a listener or a
/// browser; the listener, callback parsing and exchange bounds are covered by
/// their own module tests.
pub(crate) trait AuthorizationFlow: Send + Sync {
    type Pending: PendingFlow;

    /// Refuse a second flow, bind the listener, launch the browser.
    ///
    /// # Errors
    ///
    /// Returns the typed reason the flow could not start. A refused flow
    /// consumes nothing and writes nothing.
    fn begin(&self, app_key: &str) -> Result<Self::Pending, BeginError>;

    /// Whether one authorization is currently pending.
    fn is_pending(&self) -> bool;

    /// Resolve the pending authorization as cancelled; `false` and no I/O when
    /// nothing is pending.
    fn cancel(&self) -> bool;
}

/// Desktop authorization flow: loopback listener, system browser, one exchange.
pub(crate) struct LoopbackFlow<T, L> {
    registry: Arc<FlowRegistry>,
    sender: Arc<T>,
    launcher: Arc<L>,
}

impl<T, L> LoopbackFlow<T, L> {
    pub(crate) fn new(registry: Arc<FlowRegistry>, sender: Arc<T>, launcher: Arc<L>) -> Self {
        Self {
            registry,
            sender,
            launcher,
        }
    }
}

impl<T, L> AuthorizationFlow for LoopbackFlow<T, L>
where
    T: TokenSender + Send + Sync + 'static,
    L: BrowserLauncher,
{
    type Pending = LoopbackPending<T>;

    fn begin(&self, app_key: &str) -> Result<Self::Pending, BeginError> {
        let pending = self
            .registry
            .begin(app_key, |url| self.launcher.open(url))?;
        Ok(LoopbackPending {
            pending,
            sender: Arc::clone(&self.sender),
            app_key: app_key.to_string(),
        })
    }

    fn is_pending(&self) -> bool {
        self.registry.is_pending()
    }

    fn cancel(&self) -> bool {
        self.registry.cancel()
    }
}

/// One bound loopback flow that owns the listener and the pending verifier.
pub(crate) struct LoopbackPending<T> {
    pending: crate::sync_auth::PendingAuthorization,
    sender: Arc<T>,
    app_key: String,
}

impl<T> PendingFlow for LoopbackPending<T>
where
    T: TokenSender + Send + Sync + 'static,
{
    fn wait(self) -> AuthOutcome<Result<TokenResponse, ExchangeError>> {
        let Self {
            pending,
            sender,
            app_key,
        } = self;
        pending.wait(|code, verifier| {
            // The flow body runs on the blocking pool, so the one exchange can
            // drive its own future without occupying an async worker.
            tauri::async_runtime::block_on(exchange(&*sender, &app_key, code, &verifier))
        })
    }
}

/// Injected composition seams of the setup commands.
pub(crate) struct SetupSeams<P, F> {
    pub(crate) tokens: Arc<AccessTokenCache>,
    pub(crate) probes: Arc<P>,
    pub(crate) flow: Arc<F>,
}

/// Build the seams the desktop application manages.
///
/// Every seam is constructed here and none performs I/O: the token client is
/// built but no request is sent, and the flow registry binds its port only when
/// an authorization starts.
///
/// # Errors
///
/// Returns the token-client construction error when the TLS backend cannot be
/// initialised.
pub(crate) fn platform_seams(
) -> Result<SetupSeams<NativeProbes, LoopbackFlow<NativeTokenSender, SystemBrowser>>, ExchangeError>
{
    Ok(SetupSeams {
        tokens: Arc::new(AccessTokenCache::new(Arc::new(SystemClock))),
        probes: Arc::new(NativeProbes),
        flow: Arc::new(LoopbackFlow::new(
            Arc::new(FlowRegistry::default()),
            Arc::new(NativeTokenSender::new()?),
            Arc::new(SystemBrowser),
        )),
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
        }
    }

    /// Resolve the single pending authorization as cancelled.
    ///
    /// Idempotent and free of I/O when no flow is pending.
    pub(crate) fn cancel(&self) -> bool {
        self.seams.flow.cancel()
    }

    /// Approve, authorize and verify one provider, then activate it.
    ///
    /// # Errors
    ///
    /// Returns the first failing gate: the destination or app-key policy, the
    /// credential shape, `authorization-in-progress`, `port-unavailable` and
    /// the other flow codes, `contention`, the authorization and exchange
    /// outcomes, the verification outcome, the secure-storage code of a failed
    /// credential write, or `contention` when another provider already holds
    /// the single active slot.
    pub(crate) async fn connect(&self, input: ConnectInput) -> Result<ProviderSession, SyncError> {
        match input {
            ConnectInput::Dropbox {
                destination,
                app_key,
            } => self.connect_dropbox(&destination, &app_key).await,
            ConnectInput::Webdav {
                destination,
                credential,
            } => self.connect_webdav(&destination, &credential).await,
        }
    }

    /// Replace the credential of an approved provider, all or nothing.
    ///
    /// The row is deactivated by CAS first, the new credential is proven in
    /// native memory, and only then is it committed and the row reactivated.
    /// Every failure before the commit restores the previous verification and
    /// active values, so a failed or cancelled reauthorization keeps the
    /// previous credential usable.
    ///
    /// # Errors
    ///
    /// Returns `unapproved` when no row exists for the kind, plus the same
    /// codes as [`Self::connect`].
    pub(crate) async fn reauthorize(
        &self,
        input: ReauthorizeInput,
    ) -> Result<ProviderSession, SyncError> {
        match input {
            ReauthorizeInput::Dropbox => self.reauthorize_dropbox().await,
            ReauthorizeInput::Webdav { credential } => self.reauthorize_webdav(&credential).await,
        }
    }

    /// Revoke the provider, delete its credential and invalidate the session.
    ///
    /// The pending flow is cancelled first; the revocation CAS is committed
    /// before the keyring delete, so a delete failure leaves an inert orphan
    /// and an already-invalid generation. Library, reading-state and note rows
    /// are owned by other stores and are never touched here.
    ///
    /// # Errors
    ///
    /// Returns `contention` when the revocation loses its compare-and-swap,
    /// `secure-storage-*` when the credential backend fails the delete, and
    /// `storage-error` when the provider row cannot be read or written.
    pub(crate) async fn disconnect(&self, kind: ProviderKind) -> Result<(), SyncError> {
        // Resolve a pending authorization first, so it can never complete
        // against the state this call is revoking.
        self.seams.flow.cancel();
        let observed = self.current_row(kind)?;
        if let Some(row) = &observed {
            self.revoke(row)?;
        }
        // Revocation and generation advance precede the delete: a failing
        // keyring delete must not leave a generation that still authorises the
        // credential it failed to remove.
        self.session.advance();
        self.seams.tokens.clear();
        self.delete_secret(kind.into()).await
    }

    async fn connect_dropbox(
        &self,
        destination: &str,
        app_key: &str,
    ) -> Result<ProviderSession, SyncError> {
        let canonical = validate_destination(ProviderKind::Dropbox, destination)?;
        validate_app_key(app_key)?;
        // The flow registry slot is the single-pending-flow gate, so it is
        // taken before the approval CAS: a second setup is then rejected before
        // it can overwrite the row the pending flow is about to activate
        // (EC-09), and the first flow still completes.
        let pending = self.begin_flow(app_key)?;
        let observed = self.current_row(ProviderKind::Dropbox)?;
        if !self.approve(
            ProviderKind::Dropbox,
            &canonical,
            Some(app_key),
            observed.as_ref(),
        )? {
            return Err(contention());
        }
        let approved = self.expect_row(ProviderKind::Dropbox)?;
        let response = self.complete_flow(pending).await?;

        // The probe authenticates with the short-lived access token, which the
        // token layer supplies in the Dropbox credential slot and which never
        // leaves native memory.
        let access = SecretCredential::DropboxRefreshToken(response.access_token().to_owned());
        if let Err(error) = self.probe(ProviderKind::Dropbox, &canonical, &access).await {
            // Nothing was committed before the probe, so only the row's
            // verification state has to record the failure.
            let _persisted = self.record_failure(&approved);
            return Err(error);
        }
        self.store_secret(
            ProviderKey::Dropbox,
            SecretCredential::DropboxRefreshToken(response.refresh_token().to_owned()),
        )
        .await?;
        let session = self.activate(&approved)?;
        // The exchanged token is the first live token for this grant; keeping
        // it means the first request does not refresh it again.
        self.seams.tokens.store(&response);
        Ok(ProviderSession {
            kind: ProviderKind::Dropbox,
            session,
            destination: canonical,
        })
    }

    async fn connect_webdav(
        &self,
        destination: &str,
        credential: &WebdavCredential,
    ) -> Result<ProviderSession, SyncError> {
        let canonical = validate_destination(ProviderKind::Webdav, destination)?;
        let transient = webdav_credential(credential)?;
        // WebDAV opens no browser, but it checks the same registry gate so a
        // connect of either kind is refused while one flow is pending (EC-09).
        if self.seams.flow.is_pending() {
            return Err(SyncError::new(SyncErrorCode::AuthorizationInProgress));
        }
        let observed = self.current_row(ProviderKind::Webdav)?;
        // Prove the folder with the transient credential before anything is
        // written, so a rejected or unusable folder leaves no row and no
        // credential behind.
        self.check_folder(&canonical, &transient).await?;
        if !self.approve(ProviderKind::Webdav, &canonical, None, observed.as_ref())? {
            return Err(contention());
        }
        let approved = self.expect_row(ProviderKind::Webdav)?;
        self.store_secret(ProviderKey::Webdav, transient.clone())
            .await?;
        if let Err(error) = self
            .probe(ProviderKind::Webdav, &canonical, &transient)
            .await
        {
            let _persisted = self.record_failure(&approved);
            // The setup can never use this credential, so it is removed: a
            // failed connect commits no secret.
            let _removed = self.delete_secret(ProviderKey::Webdav).await;
            return Err(error);
        }
        let session = self.activate(&approved)?;
        Ok(ProviderSession {
            kind: ProviderKind::Webdav,
            session,
            destination: canonical,
        })
    }

    async fn reauthorize_dropbox(&self) -> Result<ProviderSession, SyncError> {
        let previous = self.expect_row(ProviderKind::Dropbox)?;
        let app_key = previous.app_key.clone().ok_or_else(unapproved)?;
        validate_app_key(&app_key)?;
        let canonical = validate_destination(ProviderKind::Dropbox, &previous.destination)?;

        let pending = self.begin_flow(&app_key)?;
        let current = self.deactivate(&previous)?;
        let response = match self.complete_flow(pending).await {
            Ok(response) => response,
            Err(error) => return Err(self.compensated(&previous, &current, error)),
        };
        let access = SecretCredential::DropboxRefreshToken(response.access_token().to_owned());
        if let Err(error) = self.probe(ProviderKind::Dropbox, &canonical, &access).await {
            return Err(self.compensated(&previous, &current, error));
        }
        if let Err(error) = self
            .store_secret(
                ProviderKey::Dropbox,
                SecretCredential::DropboxRefreshToken(response.refresh_token().to_owned()),
            )
            .await
        {
            return Err(self.compensated(&previous, &current, error));
        }
        let session = self.activate(&current)?;
        // A credential change must never reuse a token minted for the previous
        // grant.
        self.seams.tokens.clear();
        self.seams.tokens.store(&response);
        Ok(ProviderSession {
            kind: ProviderKind::Dropbox,
            session,
            destination: canonical,
        })
    }

    async fn reauthorize_webdav(
        &self,
        credential: &WebdavCredential,
    ) -> Result<ProviderSession, SyncError> {
        let previous = self.expect_row(ProviderKind::Webdav)?;
        let canonical = validate_destination(ProviderKind::Webdav, &previous.destination)?;
        let transient = webdav_credential(credential)?;
        if self.seams.flow.is_pending() {
            return Err(SyncError::new(SyncErrorCode::AuthorizationInProgress));
        }

        let current = self.deactivate(&previous)?;
        if let Err(error) = self.check_folder(&canonical, &transient).await {
            return Err(self.compensated(&previous, &current, error));
        }
        if let Err(error) = self
            .probe(ProviderKind::Webdav, &canonical, &transient)
            .await
        {
            return Err(self.compensated(&previous, &current, error));
        }
        if let Err(error) = self.store_secret(ProviderKey::Webdav, transient).await {
            return Err(self.compensated(&previous, &current, error));
        }
        let session = self.activate(&current)?;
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

    /// Bind the flow and open the browser. The registry slot is held until the
    /// returned handle is waited on or dropped.
    ///
    /// This is the short half of the flow — one listener bind and one process
    /// launch; the bounded 300 s callback wait and the exchange run on the
    /// blocking pool in [`Self::complete_flow`].
    fn begin_flow(&self, app_key: &str) -> Result<F::Pending, SyncError> {
        self.seams.flow.begin(app_key).map_err(begin_error)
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
        destination: &str,
        credential: &SecretCredential,
    ) -> Result<(), SyncError> {
        let sender = self.seams.probes.sender(ProviderKind::Webdav, credential)?;
        check_folder_with(destination, &sender).await
    }

    /// Run the conditional-semantics probe with the credential in memory.
    async fn probe(
        &self,
        kind: ProviderKind,
        destination: &str,
        credential: &SecretCredential,
    ) -> Result<(), SyncError> {
        let sender = self.seams.probes.sender(kind, credential)?;
        probe_with(kind, destination, &sender, Instant::now, |entropy| {
            getrandom::fill(entropy).map_err(|_| ProbeEntropyError)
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

    /// Compare-and-swap the approval to `unverified, inactive`.
    fn approve(
        &self,
        kind: ProviderKind,
        destination: &str,
        app_key: Option<&str>,
        observed: Option<&SyncProviderRow>,
    ) -> Result<bool, SyncError> {
        let mut guard = self.provider.lock().map_err(|_| storage_error())?;
        guard
            .approve(kind, destination, app_key, observed)
            .map_err(|_| storage_error())
    }

    /// Compare-and-swap the row to `unverified, inactive` while the credential
    /// is replaced. This is the transition `disconnect` uses as well.
    fn deactivate(&self, expected: &SyncProviderRow) -> Result<SyncProviderRow, SyncError> {
        {
            let mut guard = self.provider.lock().map_err(|_| storage_error())?;
            cas_outcome(guard.disconnect(expected))?;
        }
        self.expect_row(expected.kind)
    }

    /// Compare-and-swap to `verified, active` and return the new generation.
    fn activate(&self, expected: &SyncProviderRow) -> Result<u64, SyncError> {
        {
            let mut guard = self.provider.lock().map_err(|_| storage_error())?;
            cas_outcome(guard.record_verification_success(expected))?;
        }
        Ok(self.session.advance())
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

    /// Compare-and-swap the row to `unverified, inactive`.
    fn revoke(&self, expected: &SyncProviderRow) -> Result<(), SyncError> {
        let mut guard = self.provider.lock().map_err(|_| storage_error())?;
        cas_outcome(guard.disconnect(expected))
    }

    /// Commit one credential on the blocking pool, with no store guard held.
    async fn store_secret(
        &self,
        key: ProviderKey,
        credential: SecretCredential,
    ) -> Result<(), SyncError> {
        let secrets = Arc::clone(&self.secrets);
        let outcome = tauri::async_runtime::spawn_blocking(move || secrets.store(key, &credential))
            .await
            .map_err(|_| SyncError::new(SyncErrorCode::SecureStorageError))?;
        match outcome {
            SecretOutcome::Stored => Ok(()),
            // Any other outcome means nothing was committed.
            other => Err(secret_error(other)),
        }
    }

    /// Delete one credential on the blocking pool. An absent entry is success.
    async fn delete_secret(&self, key: ProviderKey) -> Result<(), SyncError> {
        let secrets = Arc::clone(&self.secrets);
        let outcome = tauri::async_runtime::spawn_blocking(move || secrets.delete(key))
            .await
            .map_err(|_| SyncError::new(SyncErrorCode::SecureStorageError))?;
        match outcome {
            SecretOutcome::Deleted => Ok(()),
            other => Err(secret_error(other)),
        }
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

/// The lifecycle the desktop application manages.
pub(crate) type NativeLifecycle =
    ProviderLifecycle<NativeProbes, LoopbackFlow<NativeTokenSender, SystemBrowser>>;

/// Approve, authorize, verify and activate one provider.
#[tauri::command]
pub(crate) async fn connect_sync_provider(
    state: tauri::State<'_, Arc<NativeLifecycle>>,
    input: ConnectInput,
) -> Result<ProviderSession, SyncError> {
    let lifecycle = Arc::clone(state.inner());
    lifecycle.connect(input).await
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

/// Resolve the single pending authorization as cancelled.
#[tauri::command]
pub(crate) fn cancel_sync_connect(state: tauri::State<'_, Arc<NativeLifecycle>>) -> CancelOutcome {
    CancelOutcome {
        cancelled: state.cancel(),
    }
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
    //! production seams are `LoopbackFlow`, `NativeProbes` and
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
        gated: AtomicBool,
    }

    impl ScriptedProbes {
        pub(crate) fn new(script: Vec<Result<ProbeReply, SyncError>>) -> Self {
            Self(Arc::new(ProbeState {
                script: Mutex::new(script.into()),
                requests: Mutex::new(Vec::new()),
                calls: Mutex::new(Vec::new()),
                gate: None,
                gated: AtomicBool::new(false),
            }))
        }

        /// A transport whose first request blocks until `gate` is released.
        pub(crate) fn gated(script: Vec<Result<ProbeReply, SyncError>>, gate: Arc<Gate>) -> Self {
            Self(Arc::new(ProbeState {
                script: Mutex::new(script.into()),
                requests: Mutex::new(Vec::new()),
                calls: Mutex::new(Vec::new()),
                gate: Some(gate),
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
            self.requests.lock().unwrap().push(request);
            if let Some(gate) = &self.gate {
                if !self.gated.swap(true, Ordering::SeqCst) {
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

    /// Dropbox reply carrying a revision.
    pub(crate) fn rev_reply(status: u16, rev: &str) -> ProbeReply {
        let mut reply = reply(status);
        reply.headers.insert(
            "dropbox-api-result".to_string(),
            format!("{{\"rev\":\"{rev}\"}}"),
        );
        reply
    }

    /// Dropbox readback reply carrying the created body and its revision.
    pub(crate) fn dropbox_read_reply(body: &str, rev: &str) -> ProbeReply {
        let mut reply = rev_reply(200, rev);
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
            ok(rev_reply(200, "rev1")),
            ok(dropbox_read_reply(PROBE_CREATE_BODY, "rev1")),
            ok(rev_reply(200, "rev2")),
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
                cancels: AtomicUsize::new(0),
            }))
        }

        pub(crate) fn begins(&self) -> usize {
            self.0.begins.load(Ordering::SeqCst)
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
                // `begin` refuses a `Refused` step, so it never reaches a wait.
                FlowStep::Denied | FlowStep::Refused(_) => AuthOutcome::Denied,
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

    // --- TASK-18: provider lifecycle commands ----------------------------

    use crate::sync_auth::{BeginError, ExchangeError};
    use crate::sync_secret::{ProviderKey, SecretBackend};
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
        assert_eq!(
            setup.secrets.load(ProviderKey::Webdav),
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
    fn connect_webdav_maps_folder_rejections_without_persisting() {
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
            assert!(rows(&setup.path).is_empty());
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
            assert!(rows(&setup.path).is_empty());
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
        assert!(rows(&setup.path).is_empty());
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
        assert_eq!(
            setup.secrets.load(ProviderKey::Webdav),
            SecretOutcome::Absent
        );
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
        // native memory.
        let stored = setup.secrets.load(ProviderKey::Dropbox);
        assert_eq!(
            stored,
            SecretOutcome::Loaded(SecretCredential::DropboxRefreshToken(REFRESH.to_string()))
        );
        assert_eq!(backend.writes(), 1);
        // The keyring account name is native-only; the fixture repeats it here
        // to assert on the stored bytes without exposing it through the port.
        let raw = backend.raw("sync-provider-dropbox");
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
        assert_eq!(
            setup
                .secrets
                .store(ProviderKey::Webdav, &basic_credential(OLD_BEARER)),
            SecretOutcome::Stored
        );
        let writes = backend.writes();
        let generation = setup.session.current();

        let session = fake::block(setup.lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)))
            .expect("a proven credential is installed");

        assert_eq!(session.session, generation + 1);
        assert_eq!(session.destination, DAV);
        assert_eq!(
            setup.secrets.load(ProviderKey::Webdav),
            SecretOutcome::Loaded(basic_credential(NEW_BEARER))
        );
        assert_eq!(backend.writes(), writes + 1);
        let row = row(&setup.path, ProviderKind::Webdav);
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
        assert_eq!(
            setup
                .secrets
                .store(ProviderKey::Webdav, &basic_credential(OLD_BEARER)),
            SecretOutcome::Stored
        );
        let generation = setup.session.current();

        let error = fake::block(setup.lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)))
            .expect_err("a rejected credential must not replace the stored one");

        assert_eq!(error.code, SyncErrorCode::ReauthorizationRequired);
        assert_eq!(
            setup.secrets.load(ProviderKey::Webdav),
            SecretOutcome::Loaded(basic_credential(OLD_BEARER))
        );
        let row = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(row.verification, Verification::Verified);
        assert!(row.active);
        assert_eq!(setup.session.current(), generation);
    }

    #[test]
    fn reauthorize_credential_write_failure_compensates_the_row() {
        let backend = FakeBackend::new();
        // Seed through a plain store over the same backend: the injected
        // backend refuses every write, which is the failure under test.
        {
            let seeding: Arc<SecretStore> = Arc::new(SecretStore::with_backend(
                Arc::clone(&backend) as Arc<dyn SecretBackend>,
                Duration::from_millis(100),
            ));
            assert_eq!(
                seeding.store(ProviderKey::Webdav, &basic_credential(OLD_BEARER)),
                SecretOutcome::Stored
            );
        }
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
        let generation = setup.session.current();

        let error = fake::block(setup.lifecycle.reauthorize(dav_reauthorize(NEW_BEARER)))
            .expect_err("a refused write must not activate");

        assert_eq!(error.code, SyncErrorCode::SecureStorageError);
        // The compensation CAS restored the pre-reauthorize pair and the
        // previous credential is still the stored one.
        let row = row(&setup.path, ProviderKind::Webdav);
        assert_eq!(row.verification, Verification::Verified);
        assert!(row.active);
        assert_eq!(
            setup.secrets.load(ProviderKey::Webdav),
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

    #[test]
    fn disconnect_cancels_a_pending_flow_then_revokes_and_deletes() {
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

        fake::block(setup.lifecycle.disconnect(ProviderKind::Dropbox)).expect("disconnect");

        let error = pending.join().expect("thread").expect_err("cancelled flow");
        assert_eq!(error.code, SyncErrorCode::Cancelled);
        assert_eq!(setup.flow.cancels(), 1);
        assert_eq!(backend.erases(), 1);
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
        assert_eq!(
            setup
                .secrets
                .store(ProviderKey::Webdav, &basic_credential(OLD_BEARER)),
            SecretOutcome::Stored
        );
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
            setup.secrets.load(ProviderKey::Webdav),
            SecretOutcome::Loaded(basic_credential(OLD_BEARER))
        );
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
        let dropbox: ConnectInput = serde_json::from_value(serde_json::json!({
            "kind": "dropbox",
            "destination": DROPBOX_FOLDER,
            "appKey": APP_KEY,
        }))
        .expect("dropbox connect shape");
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

        let webdav: ConnectInput = serde_json::from_value(serde_json::json!({
            "kind": "webdav",
            "destination": DAV,
            "credential": { "mode": "basic", "username": "reader", "password": PROVIDER_PASSWORD },
        }))
        .expect("webdav connect shape");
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
        assert!(serde_json::from_value::<ConnectInput>(serde_json::json!({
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
}
