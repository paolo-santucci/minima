/* SPDX-License-Identifier: MPL-2.0 */

//! Fail-closed platform credential storage for synchronization.
//!
//! [`SecretStore`] is the single port that persists synchronization credentials.
//! It stores one versioned envelope per [`CredentialAddress`] in the operating
//! system's credential backend: Secret Service on Linux, the Keychain on Apple
//! targets, the Keystore on Android, and a fail-closed `Unavailable` backend
//! everywhere else. Each setup
//! attempt uses a never-reused address, so a late or timed-out backend call can
//! only touch the entry it was given. The legacy provider-wide account is
//! retained for retirement of pre-address credentials, never as a request
//! fallback. No path in this module falls back to a plaintext file, SQLite, the
//! environment or the frontend, and no credential value is ever formatted,
//! logged or returned outside a [`SecretCredential`].
//!
//! Backend calls are blocking and are isolated from the caller: each port call
//! runs the backend operation on a dedicated thread and waits at most the
//! store's `wait_bound`. Call the port from a blocking pool (for example
//! `tauri::async_runtime::spawn_blocking`), never on the UI thread, and never
//! while holding a provider-store guard: the port takes only its own handle.

use std::collections::HashSet;
use std::fmt;
use std::sync::Arc;
use std::time::Duration;

/// Default upper bound for one backend call. A keyring prompt can take a
/// while, so the bound is generous but finite; tests inject a shorter one.
const DEFAULT_WAIT_BOUND: Duration = Duration::from_secs(10);

/// First byte of every stored payload; any other value is `Malformed`.
const ENVELOPE_VERSION: u8 = 1;

/// Largest accepted envelope. 64 KiB itself is already malformed, so a stored
/// value never reaches the size an attacker would use to exhaust memory.
const MAX_ENVELOPE_LEN: usize = 64 * 1024;

const TAG_DROPBOX_REFRESH: u8 = 1;
const TAG_WEBDAV_BASIC: u8 = 2;
const TAG_WEBDAV_BEARER: u8 = 3;

/// Keyring service attribute shared by every minima credential.
const KEYRING_SERVICE: &str = "minima";

/// Provider key that owns a credential entry.
///
/// This is the *legacy* provider-wide account name written before grant-scoped
/// addresses existed. It is read for diagnostics and deleted during retirement
/// of an upgraded row; request paths resolve a [`CredentialAddress`] instead.
///
/// TASK-05 wires the crate's provider kind into this key at the composition
/// root; this module stays independent of the provider store and holds no
/// state about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum ProviderKey {
    Dropbox,
    Webdav,
}

impl ProviderKey {
    /// Stable short name for a credential address account.
    fn slug(self) -> &'static str {
        match self {
            Self::Dropbox => "dropbox",
            Self::Webdav => "webdav",
        }
    }

    /// Keyring account attribute for the legacy provider-wide entry. It
    /// identifies an entry and is never a credential value.
    pub(crate) fn account(self) -> &'static str {
        match self {
            Self::Dropbox => "sync-provider-dropbox",
            Self::Webdav => "sync-provider-webdav",
        }
    }
}

/// Largest accepted opaque address id. The provider schema stores a 32-hex
/// grant id; the bound keeps a future id form within a keyring account name.
const MAX_ADDRESS_ID: usize = 128;

/// A never-reused credential address: the provider kind plus an opaque attempt
/// id. Request paths load only the address recorded on the current native
/// grant, so one attempt can never read or overwrite another attempt's entry.
///
/// The address is native-only. It is never serialized and never crosses IPC.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct CredentialAddress {
    key: ProviderKey,
    id: String,
}

impl CredentialAddress {
    /// Build an address from a durable grant id.
    ///
    /// Returns `None` for an empty, oversized or non-ASCII-alphanumeric id, so
    /// a corrupted provider row fails closed instead of addressing an
    /// unexpected keyring entry.
    pub(crate) fn new(key: ProviderKey, id: &str) -> Option<Self> {
        let valid = !id.is_empty()
            && id.len() <= MAX_ADDRESS_ID
            && id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
        valid.then(|| Self {
            key,
            id: id.to_owned(),
        })
    }

    /// The provider kind whose envelope shape this entry owns.
    pub(crate) fn key(&self) -> ProviderKey {
        self.key
    }

    /// The opaque attempt id, for durable bookkeeping only.
    pub(crate) fn id(&self) -> &str {
        &self.id
    }

    /// Keyring account attribute. It is derived from the never-reused id, so
    /// two attempts for the same provider never share an entry.
    pub(crate) fn account(&self) -> String {
        format!("sync-credential-{}-{}", self.key.slug(), self.id)
    }
}

/// A keyring entry a read or delete may address.
///
/// [`ProviderKey`] is the legacy provider-wide entry: it is read only for
/// diagnostics and deleted only during retirement. [`CredentialAddress`] is the
/// attempt-scoped entry every setup and request uses.
pub(crate) trait SecretTarget {
    /// Account attribute of the entry.
    fn account(&self) -> String;
    /// Provider kind whose envelope shape the entry must match.
    fn key(&self) -> ProviderKey;
}

impl SecretTarget for ProviderKey {
    fn account(&self) -> String {
        ProviderKey::account(*self).to_owned()
    }

    fn key(&self) -> ProviderKey {
        *self
    }
}

impl SecretTarget for &CredentialAddress {
    fn account(&self) -> String {
        (*self).account()
    }

    fn key(&self) -> ProviderKey {
        (*self).key()
    }
}

/// A credential value held only in native memory.
///
/// `Debug` is redacted: the value never appears in a log line or an error.
/// The type deliberately implements neither `Display` nor `Serialize`, so it
/// cannot cross IPC or be rendered into a response by accident.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum SecretCredential {
    /// Dropbox OAuth refresh token.
    DropboxRefreshToken(String),
    /// WebDAV Basic credential.
    WebdavBasic { username: String, password: String },
    /// WebDAV Bearer token.
    WebdavBearer(String),
}

impl fmt::Debug for SecretCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DropboxRefreshToken(_) => f.write_str("DropboxRefreshToken(<redacted>)"),
            Self::WebdavBasic { .. } => f.write_str("WebdavBasic(<redacted>)"),
            Self::WebdavBearer(_) => f.write_str("WebdavBearer(<redacted>)"),
        }
    }
}

/// Discriminated result of a [`SecretStore`] call.
///
/// `Absent` is a successful empty lookup, distinct from every failure. The
/// caller maps `Unavailable`, `Denied` and `BackendFailure` to
/// `secure-storage-unavailable`, `secure-storage-denied` and
/// `secure-storage-error`, and `Malformed` to `reauthorization-required`.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum SecretOutcome {
    /// `store` persisted the credential.
    Stored,
    /// `delete` removed the entry, or no entry existed.
    Deleted,
    /// `load` returned the stored credential.
    Loaded(SecretCredential),
    /// `load` found no entry for the key.
    Absent,
    /// No credential backend is reachable on this platform or session.
    Unavailable,
    /// The backend refused access, for example a dismissed unlock prompt.
    Denied,
    /// The backend failed for any other reason, or a call exceeded its bound.
    BackendFailure,
    /// The stored envelope has an unknown version, a mismatched credential
    /// shape, a truncated field or an oversized payload. The bytes are never
    /// echoed, logged or returned.
    Malformed,
}

impl fmt::Debug for SecretOutcome {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Stored => f.write_str("Stored"),
            Self::Deleted => f.write_str("Deleted"),
            Self::Loaded(_) => f.write_str("Loaded(<redacted>)"),
            Self::Absent => f.write_str("Absent"),
            Self::Unavailable => f.write_str("Unavailable"),
            Self::Denied => f.write_str("Denied"),
            Self::BackendFailure => f.write_str("BackendFailure"),
            Self::Malformed => f.write_str("Malformed"),
        }
    }
}

/// Internal failure vocabulary of a credential backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BackendError {
    Unavailable,
    Denied,
    Failure,
}

impl BackendError {
    fn outcome(self) -> SecretOutcome {
        match self {
            Self::Unavailable => SecretOutcome::Unavailable,
            Self::Denied => SecretOutcome::Denied,
            Self::Failure => SecretOutcome::BackendFailure,
        }
    }
}

/// Blocking platform backend. Every implementation is invoked through
/// [`SecretStore`], which bounds the call; implementations must not panic on
/// runtime failures. A missing entry is `Ok(None)` on `read` and success on
/// `erase`, never an error.
pub(crate) trait SecretBackend: Send + Sync {
    /// Read the envelope stored under `account`.
    ///
    /// This is the interactive path: a locked entry may be unlocked (and a
    /// platform may prompt). Foreground acquisition never calls it.
    fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError>;
    /// Create or replace the envelope stored under `account`.
    fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError>;
    /// Remove the envelope stored under `account`; absence is success.
    fn erase(&self, account: &str) -> Result<(), BackendError>;
    /// Whether [`Self::peek`] can answer without any user interaction.
    ///
    /// The default fails closed: a backend that cannot prove a prompt-free read
    /// is never used for noninteractive acquisition, and the caller reports the
    /// fixed `runtime-unavailable` gate instead of asking the platform.
    fn supports_noninteractive_read(&self) -> bool {
        false
    }
    /// Read an envelope only when no interaction is required.
    ///
    /// Unlike [`Self::read`], this must never unlock, prompt or start an
    /// interactive session: an entry that needs an unlock is reported as
    /// [`BackendError::Denied`] so acquisition fails closed. The default fails
    /// closed because a backend without a proven prompt-free read cannot answer
    /// presence truthfully.
    fn peek(&self, _account: &str) -> Result<Option<Vec<u8>>, BackendError> {
        Err(BackendError::Denied)
    }
    /// Whether the backend can currently serve a request.
    ///
    /// The default fails closed, so a backend that does not implement a
    /// reachability check is never reported available. Implementations that
    /// can detect a missing session or daemon override it.
    fn probe(&self) -> Result<(), BackendError> {
        Err(BackendError::Unavailable)
    }
    /// Stable backend identifier used only for diagnostics and tests. It
    /// describes the backend, never a stored credential.
    fn label(&self) -> &'static str;
}

/// Whether the credential backend can currently serve a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SecretAvailability {
    Available,
    Unavailable,
}

/// Non-secret shape of a stored credential.
///
/// It is read from the envelope version and tag only, so answering a settings
/// query never decodes a credential value. It identifies the authentication
/// mode; it is not a secret.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SecretShape {
    DropboxRefreshToken,
    WebdavBasic,
    WebdavBearer,
}

/// Result of checking whether an entry exists for a key, without decoding it.
///
/// `Present(None)` means an entry exists whose envelope metadata is not a
/// recognised shape; the entry is present but unusable and a later `load`
/// reports `Malformed`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SecretPresence {
    Present(Option<SecretShape>),
    Absent,
    Unavailable,
    Denied,
    BackendFailure,
}

/// Credential accounts with a backend call still running after its bounded
/// wait expired. The address stays tracked until the real backend operation
/// settles, so cleanup never removes bookkeeping while a late write or delete
/// could still land.
type InFlight = Arc<std::sync::Mutex<HashSet<String>>>;

/// Fail-closed credential port.
pub(crate) struct SecretStore {
    backend: Arc<dyn SecretBackend>,
    wait_bound: Duration,
    in_flight: InFlight,
    #[cfg(test)]
    loads: std::sync::atomic::AtomicUsize,
}

impl SecretStore {
    /// The backend compiled for this target, or the fail-closed
    /// `Unavailable` backend on targets without an implementation.
    ///
    /// Construction never fails and never touches the backend: a missing
    /// session bus or daemon surfaces as [`SecretOutcome::Unavailable`] on the
    /// first call, so the application still starts without a credential
    /// backend.
    pub(crate) fn platform() -> Self {
        #[cfg(target_os = "linux")]
        let backend: Arc<dyn SecretBackend> = Arc::new(linux::SecretServiceBackend);
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        let backend: Arc<dyn SecretBackend> = Arc::new(apple::AppleKeychainBackend);
        #[cfg(target_os = "android")]
        let backend: Arc<dyn SecretBackend> = Arc::new(android::AndroidKeystoreBackend);
        #[cfg(not(any(
            target_os = "linux",
            target_os = "macos",
            target_os = "ios",
            target_os = "android"
        )))]
        let backend: Arc<dyn SecretBackend> = Arc::new(unavailable::UnavailableBackend);
        Self::with_backend(backend, DEFAULT_WAIT_BOUND)
    }

    /// Build a port over an injected backend with an explicit call bound.
    ///
    /// # Errors
    ///
    /// Construction is infallible; backend failures appear as failing
    /// outcomes on [`Self::store`], [`Self::load`] and [`Self::delete`].
    pub(crate) fn with_backend(backend: Arc<dyn SecretBackend>, wait_bound: Duration) -> Self {
        Self {
            backend,
            wait_bound,
            in_flight: Arc::new(std::sync::Mutex::new(HashSet::new())),
            #[cfg(test)]
            loads: std::sync::atomic::AtomicUsize::new(0),
        }
    }

    /// Persist `credential` for one attempt's `address`, replacing an existing
    /// entry at that address. A different attempt always has a different
    /// address, so this call can never overwrite another grant.
    ///
    /// # Errors
    ///
    /// Returns [`SecretOutcome::Malformed`] without touching the backend when
    /// the credential does not belong to the address's provider kind or its
    /// envelope would exceed the size bound. Returns the backend's distinct
    /// `Unavailable`, `Denied` or `BackendFailure` outcome, or `BackendFailure`
    /// when the call exceeds the wait bound.
    ///
    /// # Blocking
    ///
    /// Blocks the calling thread for at most the store's wait bound. Call it
    /// from a blocking pool and never while holding a provider-store guard.
    pub(crate) fn store(
        &self,
        address: &CredentialAddress,
        credential: &SecretCredential,
    ) -> SecretOutcome {
        let Some(payload) = encode(address.key(), credential) else {
            return SecretOutcome::Malformed;
        };
        let backend = Arc::clone(&self.backend);
        let account = address.account();
        let write_account = account.clone();
        match self.run_bounded(account, move || backend.write(&write_account, &payload)) {
            Some(Ok(())) => SecretOutcome::Stored,
            Some(Err(error)) => error.outcome(),
            None => SecretOutcome::BackendFailure,
        }
    }

    /// Load the credential stored for `target`.
    ///
    /// # Errors
    ///
    /// Returns [`SecretOutcome::Absent`] when no entry exists (a successful
    /// empty lookup), [`SecretOutcome::Malformed`] when the stored envelope is
    /// unreadable or belongs to another credential shape, and the backend's
    /// distinct `Unavailable`, `Denied` or `BackendFailure` outcome. Malformed
    /// bytes are never echoed in the outcome.
    ///
    /// # Blocking
    ///
    /// Blocks the calling thread for at most the store's wait bound. Call it
    /// from a blocking pool and never while holding a provider-store guard.
    pub(crate) fn load<T: SecretTarget>(&self, target: T) -> SecretOutcome {
        #[cfg(test)]
        self.loads
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let backend = Arc::clone(&self.backend);
        let account = target.account();
        let key = target.key();
        let read_account = account.clone();
        match self.run_bounded(account, move || backend.read(&read_account)) {
            Some(Ok(Some(payload))) => match decode(key, &payload) {
                Some(credential) => SecretOutcome::Loaded(credential),
                None => SecretOutcome::Malformed,
            },
            Some(Ok(None)) => SecretOutcome::Absent,
            Some(Err(error)) => error.outcome(),
            None => SecretOutcome::BackendFailure,
        }
    }

    /// Remove the credential stored for `target`; absence is success.
    ///
    /// A [`CredentialAddress`] deletes one attempt's entry. A [`ProviderKey`]
    /// deletes the legacy provider-wide entry and is intended only for the
    /// retirement of a credential written before address isolation.
    ///
    /// # Errors
    ///
    /// Returns the backend's distinct `Unavailable`, `Denied` or
    /// `BackendFailure` outcome, or `BackendFailure` when the call exceeds the
    /// wait bound.
    ///
    /// # Blocking
    ///
    /// Blocks the calling thread for at most the store's wait bound. Call it
    /// from a blocking pool and never while holding a provider-store guard.
    pub(crate) fn delete<T: SecretTarget>(&self, target: T) -> SecretOutcome {
        let backend = Arc::clone(&self.backend);
        let account = target.account();
        let erase_account = account.clone();
        match self.run_bounded(account, move || backend.erase(&erase_account)) {
            Some(Ok(())) => SecretOutcome::Deleted,
            Some(Err(error)) => error.outcome(),
            None => SecretOutcome::BackendFailure,
        }
    }

    /// Whether a backend mutation for `address` is still running after its
    /// bounded wait expired.
    ///
    /// A retry must not delete or forget an address while this is true: the
    /// late operation could recreate the entry after the bookkeeping was
    /// removed. The flag clears when the real backend call returns.
    pub(crate) fn mutation_in_flight(&self, address: &CredentialAddress) -> bool {
        self.in_flight
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains(&address.account())
    }

    /// Report whether the credential backend can currently serve a request.
    ///
    /// This is a reachability check, not a credential read: no entry and no
    /// value is touched. A missing or timed-out backend is `Unavailable`.
    ///
    /// # Blocking
    ///
    /// Blocks the calling thread for at most the store's wait bound. Call it
    /// from a blocking pool and never while holding a provider-store guard.
    pub(crate) fn availability(&self) -> SecretAvailability {
        let backend = Arc::clone(&self.backend);
        match self.run_bounded(String::from("minima-probe"), move || backend.probe()) {
            Some(Ok(())) => SecretAvailability::Available,
            Some(Err(_)) | None => SecretAvailability::Unavailable,
        }
    }

    /// Report whether `target` has an entry and, if so, its non-secret shape.
    ///
    /// No credential value is decoded: the presence answer comes from the
    /// envelope version and tag, and the bytes are dropped. A malformed
    /// envelope is reported as present without a shape; a later [`Self::load`]
    /// reports it as `Malformed`.
    ///
    /// # Blocking
    ///
    /// Blocks the calling thread for at most the store's wait bound. Call it
    /// from a blocking pool and never while holding a provider-store guard.
    pub(crate) fn presence<T: SecretTarget>(&self, target: T) -> SecretPresence {
        let backend = Arc::clone(&self.backend);
        let account = target.account();
        let key = target.key();
        let read_account = account.clone();
        match self.run_bounded(account, move || backend.read(&read_account)) {
            Some(Ok(Some(payload))) => SecretPresence::Present(shape(key, &payload)),
            Some(Ok(None)) => SecretPresence::Absent,
            Some(Err(BackendError::Unavailable)) => SecretPresence::Unavailable,
            Some(Err(BackendError::Denied)) => SecretPresence::Denied,
            Some(Err(BackendError::Failure)) | None => SecretPresence::BackendFailure,
        }
    }

    /// Whether this runtime can answer credential presence without prompting.
    ///
    /// Foreground acquisition evaluates this gate before it reads the provider
    /// row or touches the credential backend: an unsupported runtime reports
    /// the fixed `runtime-unavailable` code and performs no local work.
    pub(crate) fn noninteractive_presence_supported(&self) -> bool {
        self.backend.supports_noninteractive_read()
    }

    /// Report whether `target` has an entry using a prompt-free backend read.
    ///
    /// This is the port foreground acquisition uses. It never unlocks, never
    /// prompts and never decodes a credential: an entry that requires an unlock
    /// is [`SecretPresence::Denied`], so the caller fails closed instead of
    /// asking the user (EC-02, EC-04). Normal setup and request paths keep the
    /// interactive [`Self::load`] and [`Self::presence`] calls unchanged.
    ///
    /// # Blocking
    ///
    /// Blocks the calling thread for at most the store's wait bound. Call it
    /// from a blocking pool and never while holding a provider-store guard.
    pub(crate) fn presence_noninteractive<T: SecretTarget>(&self, target: T) -> SecretPresence {
        let backend = Arc::clone(&self.backend);
        let account = target.account();
        let key = target.key();
        let read_account = account.clone();
        match self.run_bounded(account, move || backend.peek(&read_account)) {
            Some(Ok(Some(payload))) => SecretPresence::Present(shape(key, &payload)),
            Some(Ok(None)) => SecretPresence::Absent,
            Some(Err(BackendError::Unavailable)) => SecretPresence::Unavailable,
            Some(Err(BackendError::Denied)) => SecretPresence::Denied,
            Some(Err(BackendError::Failure)) | None => SecretPresence::BackendFailure,
        }
    }

    /// Run one backend operation on a dedicated thread and wait at most the
    /// store's bound, tracking the account until the real call settles.
    ///
    /// The port never holds a lock across this call, so a stalled backend (a
    /// locked keyring, a hung daemon) cannot block an unrelated path. When the
    /// wait expires the operation is abandoned for the caller but remains in
    /// `in_flight` until the thread returns, which is why a timed-out `store`
    /// is reported as a failure and its address is retained for settlement
    /// rather than treated as committed or already deleted.
    fn run_bounded<T: Send + 'static>(
        &self,
        account: String,
        task: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let (sender, receiver) = std::sync::mpsc::channel();
        {
            let mut active = self
                .in_flight
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            active.insert(account.clone());
        }
        let registry = Arc::clone(&self.in_flight);
        let settled_account = account.clone();
        let spawned = std::thread::Builder::new()
            .name("minima-secret-store".to_string())
            .spawn(move || {
                let _settled = Settled {
                    registry,
                    account: settled_account,
                };
                let _ = sender.send(task());
            });
        if spawned.is_err() {
            self.in_flight
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&account);
            return None;
        }
        receiver.recv_timeout(self.wait_bound).ok()
    }
}

/// Clear the in-flight marker when the backend thread actually returns,
/// including after the caller's wait bound expired.
struct Settled {
    registry: InFlight,
    account: String,
}

impl Drop for Settled {
    fn drop(&mut self) {
        self.registry
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&self.account);
    }
}

impl fmt::Debug for SecretStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SecretStore")
            .field("backend", &self.backend.label())
            .finish_non_exhaustive()
    }
}

/// Encode a credential into the versioned envelope for `key`.
///
/// Layout: `[version][tag][u16-le length][utf-8 field]...`. A credential whose
/// shape does not belong to `key`, or whose envelope would reach the size
/// bound, returns `None` and never reaches the backend.
fn encode(key: ProviderKey, credential: &SecretCredential) -> Option<Vec<u8>> {
    let mut payload = Vec::with_capacity(64);
    payload.push(ENVELOPE_VERSION);
    match (key, credential) {
        (ProviderKey::Dropbox, SecretCredential::DropboxRefreshToken(token)) => {
            payload.push(TAG_DROPBOX_REFRESH);
            append_field(&mut payload, token)?;
        }
        (ProviderKey::Webdav, SecretCredential::WebdavBasic { username, password }) => {
            payload.push(TAG_WEBDAV_BASIC);
            append_field(&mut payload, username)?;
            append_field(&mut payload, password)?;
        }
        (ProviderKey::Webdav, SecretCredential::WebdavBearer(token)) => {
            payload.push(TAG_WEBDAV_BEARER);
            append_field(&mut payload, token)?;
        }
        _ => return None,
    }
    if payload.len() >= MAX_ENVELOPE_LEN {
        return None;
    }
    Some(payload)
}

fn append_field(payload: &mut Vec<u8>, field: &str) -> Option<()> {
    let length = u16::try_from(field.len()).ok()?;
    payload.extend_from_slice(&length.to_le_bytes());
    payload.extend_from_slice(field.as_bytes());
    Some(())
}

/// Decode an envelope for `key`; any structural problem is `None`.
///
/// The parser bounds the input before reading, never indexes past a checked
/// length, requires the tag to match the key and rejects trailing bytes. The
/// caller maps `None` to [`SecretOutcome::Malformed`] without echoing bytes.
fn decode(key: ProviderKey, payload: &[u8]) -> Option<SecretCredential> {
    if payload.len() >= MAX_ENVELOPE_LEN {
        return None;
    }
    let (version, rest) = payload.split_first()?;
    if *version != ENVELOPE_VERSION {
        return None;
    }
    let (tag, mut rest) = rest.split_first()?;
    let credential = match (key, *tag) {
        (ProviderKey::Dropbox, TAG_DROPBOX_REFRESH) => {
            SecretCredential::DropboxRefreshToken(take_field(&mut rest)?.to_string())
        }
        (ProviderKey::Webdav, TAG_WEBDAV_BASIC) => SecretCredential::WebdavBasic {
            username: take_field(&mut rest)?.to_string(),
            password: take_field(&mut rest)?.to_string(),
        },
        (ProviderKey::Webdav, TAG_WEBDAV_BEARER) => {
            SecretCredential::WebdavBearer(take_field(&mut rest)?.to_string())
        }
        _ => return None,
    };
    if !rest.is_empty() {
        return None;
    }
    Some(credential)
}

fn take_field<'a>(rest: &mut &'a [u8]) -> Option<&'a str> {
    if rest.len() < 2 {
        return None;
    }
    let length = usize::from(u16::from_le_bytes([rest[0], rest[1]]));
    *rest = &rest[2..];
    if rest.len() < length {
        return None;
    }
    let (field, tail) = rest.split_at(length);
    *rest = tail;
    std::str::from_utf8(field).ok()
}

/// Read only the envelope version and tag for `key`.
///
/// This is the metadata half of [`decode`]: it never copies or validates the
/// credential fields, so a settings query can answer presence and auth mode
/// without decoding a credential. Version, tag and key must agree with
/// [`encode`]; anything else is `None`.
fn shape(key: ProviderKey, payload: &[u8]) -> Option<SecretShape> {
    if payload.len() >= MAX_ENVELOPE_LEN {
        return None;
    }
    let (version, rest) = payload.split_first()?;
    if *version != ENVELOPE_VERSION {
        return None;
    }
    let tag = *rest.first()?;
    match (key, tag) {
        (ProviderKey::Dropbox, TAG_DROPBOX_REFRESH) => Some(SecretShape::DropboxRefreshToken),
        (ProviderKey::Webdav, TAG_WEBDAV_BASIC) => Some(SecretShape::WebdavBasic),
        (ProviderKey::Webdav, TAG_WEBDAV_BEARER) => Some(SecretShape::WebdavBearer),
        _ => None,
    }
}

/// Linux Secret Service backend.
#[cfg(target_os = "linux")]
mod linux {
    use super::{BackendError, SecretBackend};
    use secret_service::blocking::SecretService;
    use secret_service::{EncryptionType, Error};
    use std::collections::HashMap;

    const CONTENT_TYPE: &str = "application/octet-stream";

    pub(super) struct SecretServiceBackend;

    /// Opens a Secret Service session for one operation. Any connection or
    /// session failure means the backend cannot serve requests right now, so
    /// it maps to `Unavailable` and the caller fails closed.
    fn connect() -> Result<SecretService<'static>, BackendError> {
        SecretService::connect(EncryptionType::Dh).map_err(|_| BackendError::Unavailable)
    }

    fn attributes(account: &str) -> HashMap<&str, &str> {
        HashMap::from([("service", super::KEYRING_SERVICE), ("account", account)])
    }

    /// Map a Secret Service error raised after a session exists. A locked
    /// object or a dismissed prompt is a denial; everything else is a backend
    /// failure.
    pub(super) fn classify_operation_error(error: Error) -> BackendError {
        match error {
            Error::Unavailable => BackendError::Unavailable,
            Error::Locked | Error::Prompt | Error::PromptDisconnected => BackendError::Denied,
            _ => BackendError::Failure,
        }
    }

    impl SecretBackend for SecretServiceBackend {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            let service = connect()?;
            let found = service
                .search_items(attributes(account))
                .map_err(classify_operation_error)?;
            if let Some(item) = found.unlocked.first() {
                return item
                    .get_secret()
                    .map(Some)
                    .map_err(classify_operation_error);
            }
            if let Some(item) = found.locked.first() {
                item.unlock().map_err(classify_operation_error)?;
                return item
                    .get_secret()
                    .map(Some)
                    .map_err(classify_operation_error);
            }
            Ok(None)
        }

        fn supports_noninteractive_read(&self) -> bool {
            // Search and GetSecret are plain D-Bus calls. Only `unlock` can
            // prompt, and the noninteractive path never calls it.
            true
        }

        fn peek(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            let service = connect()?;
            let found = service
                .search_items(attributes(account))
                .map_err(classify_operation_error)?;
            // `search_items` already partitions by lock state without unlocking.
            // An entry that is not already unlocked would require an interactive
            // unlock, so presence fails closed instead of prompting (EC-02).
            if let Some(item) = found.unlocked.first() {
                return item
                    .get_secret()
                    .map(Some)
                    .map_err(classify_operation_error);
            }
            if found.locked.first().is_some() {
                return Err(BackendError::Denied);
            }
            Ok(None)
        }

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            let service = connect()?;
            let collection = service
                .get_default_collection()
                .map_err(classify_operation_error)?;
            collection
                .create_item(
                    "minima synchronization credential",
                    attributes(account),
                    secret,
                    true,
                    CONTENT_TYPE,
                )
                .map(|_| ())
                .map_err(classify_operation_error)
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            let service = connect()?;
            let found = service
                .search_items(attributes(account))
                .map_err(classify_operation_error)?;
            for item in found.unlocked.iter().chain(found.locked.iter()) {
                item.delete().map_err(classify_operation_error)?;
            }
            Ok(())
        }

        fn probe(&self) -> Result<(), BackendError> {
            // Opening a session is the reachability check: no item is searched
            // and no secret is read.
            connect().map(|_| ())
        }

        fn label(&self) -> &'static str {
            "secret-service"
        }
    }
}

/// Apple Keychain backend, compiled only for Apple targets.
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod apple {
    use super::{BackendError, SecretBackend};
    use security_framework::base::Error as KeychainError;
    use security_framework::passwords::{
        delete_generic_password, generic_password, set_generic_password, PasswordOptions,
    };

    const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
    const ERR_SEC_AUTH_FAILED: i32 = -25293;
    const ERR_SEC_INTERACTION_NOT_ALLOWED: i32 = -25308;

    pub(super) struct AppleKeychainBackend;

    fn classify(error: KeychainError) -> BackendError {
        match error.code() {
            ERR_SEC_AUTH_FAILED | ERR_SEC_INTERACTION_NOT_ALLOWED => BackendError::Denied,
            _ => BackendError::Failure,
        }
    }

    impl SecretBackend for AppleKeychainBackend {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            match generic_password(PasswordOptions::new_generic_password(
                super::KEYRING_SERVICE,
                account,
            )) {
                Ok(secret) => Ok(Some(secret)),
                Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(None),
                Err(error) => Err(classify(error)),
            }
        }

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            set_generic_password(super::KEYRING_SERVICE, account, secret).map_err(classify)
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            match delete_generic_password(super::KEYRING_SERVICE, account) {
                Ok(()) => Ok(()),
                Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(()),
                Err(error) => Err(classify(error)),
            }
        }

        fn supports_noninteractive_read(&self) -> bool {
            // iOS never asks before an application reads its own item without
            // access control, and `peek` skips any other item. The macOS login
            // keychain can ask for its password whatever the query says, so
            // there acquisition stays disabled (`runtime-unavailable`).
            cfg!(target_os = "ios")
        }

        #[cfg(target_os = "ios")]
        fn peek(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            use security_framework::item::{ItemClass, ItemSearchOptions, SearchResult};

            let found = ItemSearchOptions::new()
                .class(ItemClass::generic_password())
                .service(super::KEYRING_SERVICE)
                .account(account)
                .load_data(true)
                .skip_authenticated_items(true)
                .search();
            match found {
                Ok(items) => Ok(items.into_iter().find_map(|item| match item {
                    SearchResult::Data(secret) => Some(secret),
                    _ => None,
                })),
                Err(error) if error.code() == ERR_SEC_ITEM_NOT_FOUND => Ok(None),
                Err(error) => Err(classify(error)),
            }
        }

        fn probe(&self) -> Result<(), BackendError> {
            // The system Keychain is present on every Apple target; a locked
            // or refused item surfaces on the item operation, not here.
            Ok(())
        }

        fn label(&self) -> &'static str {
            "apple-keychain"
        }
    }
}

/// Android backend: a private preferences file whose values are encrypted with a
/// key that never leaves the Android Keystore.
///
/// The key asks for no user authentication, so no call can show a prompt.
#[cfg(target_os = "android")]
mod android {
    use super::{BackendError, SecretBackend};
    use android_native_keyring_store::Store;
    use keyring_core::{api::CredentialStoreApi, Entry, Error};
    use std::collections::HashMap;
    use std::sync::Arc;

    pub(super) struct AndroidKeystoreBackend;

    fn classify(error: Error) -> BackendError {
        match error {
            Error::NoStorageAccess(_) => BackendError::Denied,
            _ => BackendError::Failure,
        }
    }

    /// Open the store, creating its file and key on first use.
    ///
    /// A device backup restores the file but never the Keystore key. Such a
    /// store can no longer be decrypted by anyone, so it is deleted and started
    /// again; the provider then reports a missing credential and the user
    /// reconnects. `Store::delete` refuses a file it cannot identify, which
    /// keeps any other damage a failure.
    fn open() -> Result<Arc<Store>, BackendError> {
        let configuration = HashMap::from([("name", super::KEYRING_SERVICE)]);
        match Store::new_with_configuration(&configuration) {
            Err(Error::BadStoreFormat(_)) => {
                Store::delete(&configuration).map_err(classify)?;
                Store::new_with_configuration(&configuration).map_err(classify)
            }
            opened => opened.map_err(classify),
        }
    }

    fn entry(account: &str) -> Result<Entry, BackendError> {
        open()?
            .build(super::KEYRING_SERVICE, account, None)
            .map_err(classify)
    }

    impl SecretBackend for AndroidKeystoreBackend {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            match entry(account)?.get_secret() {
                Ok(secret) => Ok(Some(secret)),
                Err(Error::NoEntry) => Ok(None),
                // The entry exists but does not decrypt. An empty envelope is
                // `Malformed` for the port, which asks the user to reconnect.
                Err(Error::BadDataFormat(..)) => Ok(Some(Vec::new())),
                Err(error) => Err(classify(error)),
            }
        }

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            entry(account)?.set_secret(secret).map_err(classify)
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            match entry(account)?.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => Ok(()),
                Err(error) => Err(classify(error)),
            }
        }

        fn supports_noninteractive_read(&self) -> bool {
            true
        }

        fn peek(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.read(account)
        }

        fn probe(&self) -> Result<(), BackendError> {
            // Opening proves both halves, the file and the Keystore key.
            open().map(|_| ())
        }

        fn label(&self) -> &'static str {
            "android-keystore"
        }
    }
}

/// Fail-closed backend for targets without a credential implementation.
#[cfg(any(
    test,
    not(any(
        target_os = "linux",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    ))
))]
mod unavailable {
    use super::{BackendError, SecretBackend};

    pub(super) struct UnavailableBackend;

    impl SecretBackend for UnavailableBackend {
        fn read(&self, _account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            Err(BackendError::Unavailable)
        }

        fn write(&self, _account: &str, _secret: &[u8]) -> Result<(), BackendError> {
            Err(BackendError::Unavailable)
        }

        fn erase(&self, _account: &str) -> Result<(), BackendError> {
            Err(BackendError::Unavailable)
        }

        fn probe(&self) -> Result<(), BackendError> {
            Err(BackendError::Unavailable)
        }

        fn label(&self) -> &'static str {
            "unavailable"
        }
    }
}

#[cfg(test)]
impl SecretStore {
    /// Test constructor: an isolated in-memory backend and a short call bound.
    pub(crate) fn fake() -> Self {
        Self::with_backend(fake::FakeBackend::new(), Duration::from_millis(100))
    }

    /// Number of credential loads attempted. A settings read must never bump
    /// this; presence and availability do not decode a credential.
    pub(crate) fn loads(&self) -> usize {
        self.loads.load(std::sync::atomic::Ordering::Relaxed)
    }
}

/// In-memory backend for tests; never compiled into a production binary.
#[cfg(test)]
pub(crate) mod fake {
    use super::{BackendError, SecretBackend};
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
    use std::time::Duration;

    pub(crate) struct FakeBackend {
        entries: Mutex<HashMap<String, Vec<u8>>>,
        failure: Mutex<Option<BackendError>>,
        delay: Mutex<Option<Duration>>,
        gate: Mutex<Option<Arc<Gate>>>,
        reads: AtomicUsize,
        peeks: AtomicUsize,
        writes: AtomicUsize,
        erases: AtomicUsize,
        probes: AtomicUsize,
        /// Simulates an entry that only the interactive `read` can unlock.
        locked: AtomicBool,
    }

    /// Backend operation a [`Gate`] pauses.
    #[derive(Clone, Copy, PartialEq, Eq)]
    pub(crate) enum GateOperation {
        Write,
        Erase,
        Any,
    }

    /// One-shot barrier in front of a fake backend operation.
    ///
    /// It lets a test hold a real backend call past the secret store's wait
    /// bound, install a replacement, and then release the late call. The
    /// account `"*"` matches any address.
    pub(crate) struct Gate {
        account: String,
        operation: GateOperation,
        active: AtomicBool,
        entered_signal: std::sync::mpsc::Sender<()>,
        entered_wait: Mutex<std::sync::mpsc::Receiver<()>>,
        release_wait: Mutex<std::sync::mpsc::Receiver<()>>,
    }

    impl Gate {
        fn new(
            account: &str,
            operation: GateOperation,
        ) -> (Arc<Self>, std::sync::mpsc::Sender<()>) {
            let (entered_signal, entered_wait) = std::sync::mpsc::channel();
            let (release_signal, release_wait) = std::sync::mpsc::channel();
            (
                Arc::new(Self {
                    account: account.to_string(),
                    operation,
                    active: AtomicBool::new(true),
                    entered_signal,
                    entered_wait: Mutex::new(entered_wait),
                    release_wait: Mutex::new(release_wait),
                }),
                release_signal,
            )
        }

        fn matches(&self, account: &str, operation: GateOperation) -> bool {
            (self.account == "*" || self.account == account)
                && (self.operation == GateOperation::Any || self.operation == operation)
                && self.active.swap(false, Ordering::SeqCst)
        }

        /// Block until the gated backend operation starts.
        pub(crate) fn wait_started(&self) {
            let _ = lock(&self.entered_wait).recv();
        }
    }

    impl FakeBackend {
        pub(crate) fn new() -> Arc<Self> {
            Arc::new(Self {
                entries: Mutex::new(HashMap::new()),
                failure: Mutex::new(None),
                delay: Mutex::new(None),
                gate: Mutex::new(None),
                reads: AtomicUsize::new(0),
                peeks: AtomicUsize::new(0),
                writes: AtomicUsize::new(0),
                erases: AtomicUsize::new(0),
                probes: AtomicUsize::new(0),
                locked: AtomicBool::new(false),
            })
        }

        pub(crate) fn failing(error: BackendError) -> Arc<Self> {
            let backend = Self::new();
            *lock(&backend.failure) = Some(error);
            backend
        }

        /// A backend whose single entry needs the interactive unlock path.
        ///
        /// `read` (or a real setup prompt) can still unlock it; the
        /// noninteractive `peek` reports `Denied`.
        pub(crate) fn locked() -> Arc<Self> {
            let backend = Self::new();
            backend.locked.store(true, Ordering::SeqCst);
            backend
        }

        pub(crate) fn blocking(delay: Duration) -> Arc<Self> {
            let backend = Self::new();
            *lock(&backend.delay) = Some(delay);
            backend
        }

        /// Pause the first matching operation. Returns the release handle; the
        /// gate is already installed on the backend.
        pub(crate) fn gate(
            &self,
            account: &str,
            operation: GateOperation,
        ) -> (Arc<Gate>, std::sync::mpsc::Sender<()>) {
            let (gate, release) = Gate::new(account, operation);
            *lock(&self.gate) = Some(Arc::clone(&gate));
            (gate, release)
        }

        fn pass_gate(&self, account: &str, operation: GateOperation) {
            let gate = lock(&self.gate).clone();
            if let Some(gate) = gate {
                if gate.matches(account, operation) {
                    let _ = gate.entered_signal.send(());
                    let _ = lock(&gate.release_wait).recv();
                }
            }
        }

        pub(crate) fn insert_raw(&self, account: &str, payload: Vec<u8>) {
            lock(&self.entries).insert(account.to_string(), payload);
        }

        pub(crate) fn raw(&self, account: &str) -> Vec<u8> {
            lock(&self.entries)
                .get(account)
                .cloned()
                .unwrap_or_default()
        }

        /// Number of `read` calls, each of which is what a credential load
        /// performs before decoding.
        pub(crate) fn reads(&self) -> usize {
            self.reads.load(Ordering::Relaxed)
        }

        /// Number of prompt-free `peek` calls (foreground presence).
        pub(crate) fn peeks(&self) -> usize {
            self.peeks.load(Ordering::Relaxed)
        }

        pub(crate) fn writes(&self) -> usize {
            self.writes.load(Ordering::Relaxed)
        }

        pub(crate) fn erases(&self) -> usize {
            self.erases.load(Ordering::Relaxed)
        }

        /// Number of reachability probes; a probe never reads an entry.
        pub(crate) fn probes(&self) -> usize {
            self.probes.load(Ordering::Relaxed)
        }

        fn stalled(&self) {
            if let Some(delay) = *lock(&self.delay) {
                std::thread::sleep(delay);
            }
        }
    }

    fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
        mutex.lock().unwrap_or_else(PoisonError::into_inner)
    }

    impl SecretBackend for FakeBackend {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.reads.fetch_add(1, Ordering::Relaxed);
            self.stalled();
            if let Some(error) = *lock(&self.failure) {
                return Err(error);
            }
            Ok(lock(&self.entries).get(account).cloned())
        }

        /// The fake backend models a platform with a prompt-free read, so tests
        /// can exercise acquisition without the capability gate.
        fn supports_noninteractive_read(&self) -> bool {
            true
        }

        fn peek(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.peeks.fetch_add(1, Ordering::Relaxed);
            if self.locked.load(Ordering::SeqCst) {
                // A real platform would have to unlock (and might prompt); the
                // noninteractive path reports the denial instead.
                return Err(BackendError::Denied);
            }
            if let Some(error) = *lock(&self.failure) {
                return Err(error);
            }
            Ok(lock(&self.entries).get(account).cloned())
        }

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            self.writes.fetch_add(1, Ordering::Relaxed);
            self.stalled();
            self.pass_gate(account, GateOperation::Write);
            if let Some(error) = *lock(&self.failure) {
                return Err(error);
            }
            lock(&self.entries).insert(account.to_string(), secret.to_vec());
            Ok(())
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            self.erases.fetch_add(1, Ordering::Relaxed);
            self.stalled();
            self.pass_gate(account, GateOperation::Erase);
            if let Some(error) = *lock(&self.failure) {
                return Err(error);
            }
            lock(&self.entries).remove(account);
            Ok(())
        }

        fn probe(&self) -> Result<(), BackendError> {
            // Availability is a reachability answer, so it never waits on the
            // simulated stalled operation: a blocked load must not block an
            // unrelated status read.
            self.probes.fetch_add(1, Ordering::Relaxed);
            match *lock(&self.failure) {
                Some(error) => Err(error),
                None => Ok(()),
            }
        }

        fn label(&self) -> &'static str {
            "fake"
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakeBackend;
    use super::fake::GateOperation;
    #[cfg(target_os = "linux")]
    use super::linux::classify_operation_error;
    use super::unavailable::UnavailableBackend;
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread;
    use std::time::{Duration, Instant};

    const REFRESH: &str = "SENTINEL-REFRESH";
    const PASSWORD: &str = "SENTINEL-PASSWORD";
    const BEARER: &str = "SENTINEL-BEARER";
    const USER: &str = "reader";
    const SHORT_WAIT: Duration = Duration::from_millis(100);

    fn store(backend: Arc<FakeBackend>) -> SecretStore {
        SecretStore::with_backend(backend, SHORT_WAIT)
    }

    fn address(key: ProviderKey, id: &str) -> CredentialAddress {
        CredentialAddress::new(key, id).expect("valid credential address")
    }

    /// Exhaustively maps an outcome to a coarse label. The match has no
    /// wildcard arm, so a new outcome forces every test to classify it too.
    fn classify(outcome: SecretOutcome) -> &'static str {
        match outcome {
            SecretOutcome::Stored => "stored",
            SecretOutcome::Deleted => "deleted",
            SecretOutcome::Loaded(_) => "loaded",
            SecretOutcome::Absent => "absent",
            SecretOutcome::Unavailable => "unavailable",
            SecretOutcome::Denied => "denied",
            SecretOutcome::BackendFailure => "backend-failure",
            SecretOutcome::Malformed => "malformed",
        }
    }

    #[test]
    fn round_trip_is_keyed_by_attempt_address() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));
        let dropbox = address(ProviderKey::Dropbox, "attempt-dropbox");
        let webdav = address(ProviderKey::Webdav, "attempt-webdav");
        let refresh = SecretCredential::DropboxRefreshToken(REFRESH.to_string());

        assert_eq!(store.load(&dropbox), SecretOutcome::Absent);
        assert_eq!(store.store(&dropbox, &refresh), SecretOutcome::Stored);
        assert_eq!(store.load(&dropbox), SecretOutcome::Loaded(refresh.clone()));
        assert_eq!(store.load(&webdav), SecretOutcome::Absent);

        let basic = SecretCredential::WebdavBasic {
            username: USER.to_string(),
            password: PASSWORD.to_string(),
        };
        assert_eq!(store.store(&webdav, &basic), SecretOutcome::Stored);
        assert_eq!(store.load(&webdav), SecretOutcome::Loaded(basic));
        assert_eq!(store.load(&dropbox), SecretOutcome::Loaded(refresh.clone()));

        let bearer = SecretCredential::WebdavBearer(BEARER.to_string());
        assert_eq!(store.store(&webdav, &bearer), SecretOutcome::Stored);
        assert_eq!(store.load(&webdav), SecretOutcome::Loaded(bearer));

        assert_eq!(store.delete(&webdav), SecretOutcome::Deleted);
        assert_eq!(store.load(&webdav), SecretOutcome::Absent);
        // Deleting an absent entry is success, not an error.
        assert_eq!(store.delete(&webdav), SecretOutcome::Deleted);
        // The other attempt's entry is untouched.
        assert_eq!(store.load(&dropbox), SecretOutcome::Loaded(refresh));
    }

    #[test]
    fn two_addresses_for_one_provider_are_isolated() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));
        let first = address(ProviderKey::Webdav, "grant-a");
        let second = address(ProviderKey::Webdav, "grant-b");

        assert_eq!(
            store.store(&first, &SecretCredential::WebdavBearer("a".into())),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.store(&second, &SecretCredential::WebdavBearer("b".into())),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.load(&first),
            SecretOutcome::Loaded(SecretCredential::WebdavBearer("a".into()))
        );
        assert_eq!(
            store.load(&second),
            SecretOutcome::Loaded(SecretCredential::WebdavBearer("b".into()))
        );
        assert_eq!(store.delete(&first), SecretOutcome::Deleted);
        assert_eq!(store.load(&first), SecretOutcome::Absent);
        assert_eq!(
            store.load(&second),
            SecretOutcome::Loaded(SecretCredential::WebdavBearer("b".into()))
        );
    }

    #[test]
    fn legacy_provider_account_is_a_separate_retirement_entry() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));
        let attempt = address(ProviderKey::Webdav, "grant-live");
        let legacy = ProviderKey::Webdav;

        backend.insert_raw(legacy.account(), vec![ENVELOPE_VERSION]);
        assert_eq!(
            store.store(&attempt, &SecretCredential::WebdavBearer("live".into())),
            SecretOutcome::Stored
        );
        // The legacy entry is never a fallback for the attempt address.
        assert_eq!(
            store.load(&attempt),
            SecretOutcome::Loaded(SecretCredential::WebdavBearer("live".into()))
        );
        assert_eq!(store.load(legacy), SecretOutcome::Malformed);

        assert_eq!(store.delete(legacy), SecretOutcome::Deleted);
        assert_eq!(
            store.load(&attempt),
            SecretOutcome::Loaded(SecretCredential::WebdavBearer("live".into()))
        );
    }

    #[test]
    fn availability_and_presence_never_decode_a_credential() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));
        let dropbox = address(ProviderKey::Dropbox, "presence-dropbox");
        let webdav = address(ProviderKey::Webdav, "presence-webdav");

        assert_eq!(store.availability(), SecretAvailability::Available);
        assert_eq!(store.presence(&dropbox), SecretPresence::Absent);
        assert_eq!(backend.reads(), 1, "presence reads the entry, no decode");
        assert_eq!(backend.probes(), 1, "availability probes reachability only");

        let refresh = SecretCredential::DropboxRefreshToken(REFRESH.to_string());
        assert_eq!(store.store(&dropbox, &refresh), SecretOutcome::Stored);
        assert_eq!(
            store.presence(&dropbox),
            SecretPresence::Present(Some(SecretShape::DropboxRefreshToken))
        );
        assert_eq!(store.presence(&webdav), SecretPresence::Absent);

        let bearer = SecretCredential::WebdavBearer(BEARER.to_string());
        assert_eq!(store.store(&webdav, &bearer), SecretOutcome::Stored);
        assert_eq!(
            store.presence(&webdav),
            SecretPresence::Present(Some(SecretShape::WebdavBearer))
        );

        let basic = SecretCredential::WebdavBasic {
            username: USER.to_string(),
            password: PASSWORD.to_string(),
        };
        assert_eq!(store.store(&webdav, &basic), SecretOutcome::Stored);
        assert_eq!(
            store.presence(&webdav),
            SecretPresence::Present(Some(SecretShape::WebdavBasic))
        );
        assert_eq!(store.loads(), 0, "presence never decodes a credential");
    }

    #[test]
    fn unavailable_backend_reports_unavailable_presence_and_availability() {
        let store = store(FakeBackend::failing(BackendError::Unavailable));
        let dropbox = address(ProviderKey::Dropbox, "unavailable");
        assert_eq!(store.availability(), SecretAvailability::Unavailable);
        assert_eq!(store.presence(&dropbox), SecretPresence::Unavailable);
    }

    #[test]
    fn malformed_envelope_is_present_without_a_shape_or_value() {
        let backend = FakeBackend::new();
        let dropbox = address(ProviderKey::Dropbox, "malformed");
        backend.insert_raw(&dropbox.account(), vec![ENVELOPE_VERSION, 0x09]);
        let store = store(backend);
        assert_eq!(store.presence(&dropbox), SecretPresence::Present(None));
    }

    #[test]
    fn noninteractive_presence_never_uses_the_prompting_read() {
        let backend = FakeBackend::new();
        let dropbox = address(ProviderKey::Dropbox, "noninteractive-dropbox");
        let store = store(Arc::clone(&backend));

        assert!(store.noninteractive_presence_supported());
        assert_eq!(
            store.presence_noninteractive(&dropbox),
            SecretPresence::Absent
        );
        assert_eq!(
            store.store(
                &dropbox,
                &SecretCredential::DropboxRefreshToken(REFRESH.to_string())
            ),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.presence_noninteractive(&dropbox),
            SecretPresence::Present(Some(SecretShape::DropboxRefreshToken))
        );

        assert_eq!(backend.peeks(), 2);
        assert_eq!(
            backend.reads(),
            0,
            "foreground acquisition never uses the unlock-capable read"
        );
        assert_eq!(store.loads(), 0, "presence never decodes a credential");
    }

    #[test]
    fn locked_entry_reports_denied_without_reading_or_prompting() {
        let backend = FakeBackend::locked();
        let webdav = address(ProviderKey::Webdav, "locked-entry");
        backend.insert_raw(
            &webdav.account(),
            vec![ENVELOPE_VERSION, TAG_WEBDAV_BEARER, 0, 0],
        );
        let store = store(Arc::clone(&backend));

        assert_eq!(
            store.presence_noninteractive(&webdav),
            SecretPresence::Denied,
            "an entry that needs an unlock is never unlocked by acquisition"
        );
        assert_eq!(backend.peeks(), 1);
        assert_eq!(backend.reads(), 0);
    }

    #[test]
    fn noninteractive_capability_fails_closed_without_a_prompt_free_read() {
        let store = store(FakeBackend::new());
        assert!(store.noninteractive_presence_supported());

        // The fail-closed backend has no prompt-free read; the gate is closed
        // and the port denies instead of asking the platform.
        let unsupported =
            SecretStore::with_backend(Arc::new(super::unavailable::UnavailableBackend), SHORT_WAIT);
        let dropbox = address(ProviderKey::Dropbox, "unsupported-runtime");
        assert!(!unsupported.noninteractive_presence_supported());
        assert_eq!(
            unsupported.presence_noninteractive(&dropbox),
            SecretPresence::Denied
        );
    }

    #[test]
    fn credential_kind_must_match_the_provider_key() {
        let store = store(FakeBackend::new());
        let mismatches = [
            (
                address(ProviderKey::Webdav, "mismatch-webdav"),
                SecretCredential::DropboxRefreshToken(REFRESH.to_string()),
            ),
            (
                address(ProviderKey::Dropbox, "mismatch-dropbox"),
                SecretCredential::WebdavBearer(BEARER.to_string()),
            ),
        ];
        for (address, credential) in mismatches {
            assert_eq!(classify(store.store(&address, &credential)), "malformed");
        }
    }

    #[test]
    fn outcome_taxonomy_is_typed_per_operation() {
        for (error, expected) in [
            (BackendError::Unavailable, "unavailable"),
            (BackendError::Denied, "denied"),
            (BackendError::Failure, "backend-failure"),
        ] {
            let store = store(FakeBackend::failing(error));
            let address = address(ProviderKey::Dropbox, "taxonomy");
            let credential = SecretCredential::DropboxRefreshToken(REFRESH.to_string());
            assert_eq!(classify(store.store(&address, &credential)), expected);
            assert_eq!(classify(store.load(&address)), expected);
            assert_eq!(classify(store.delete(&address)), expected);
        }

        // An empty healthy backend reports absence, which is distinct from every
        // failure outcome, on both the load and the delete path.
        let store = store(FakeBackend::new());
        assert_eq!(
            classify(store.load(&address(ProviderKey::Dropbox, "absent"))),
            "absent"
        );
    }

    #[test]
    fn malformed_envelopes_are_typed_without_echoing_bytes() {
        let payloads: Vec<Vec<u8>> = vec![
            vec![0x02, 0x01, 0x03, 0x00, b'a', b'b', b'c'],
            vec![0x01],
            vec![0x01, 0x01, 0x05, 0x00, b'a'],
            vec![0x01, 0x09, 0x00, 0x00],
            vec![
                0x01, 0x01, 0x0f, 0x00, b'S', b'E', b'N', b'T', b'I', b'N', b'E', b'L', b'-', b'R',
            ],
            vec![0u8; 64 * 1024],
        ];
        for payload in payloads {
            let backend = FakeBackend::new();
            let address = address(ProviderKey::Dropbox, "malformed-bytes");
            backend.insert_raw(&address.account(), payload);
            let outcome = store(backend).load(&address);
            let outcome_debug = format!("{outcome:?}");
            assert!(!outcome_debug.contains("SENTINEL"));
            assert_eq!(classify(outcome), "malformed");
        }
    }

    #[test]
    fn stored_payload_has_an_explicit_version_prefix() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));
        let address = address(ProviderKey::Dropbox, "versioned");
        let credential = SecretCredential::DropboxRefreshToken(REFRESH.to_string());
        assert_eq!(store.store(&address, &credential), SecretOutcome::Stored);
        let raw = backend.raw(&address.account());
        assert_eq!(raw.first().copied(), Some(ENVELOPE_VERSION));
        assert!(raw.len() > 2);
        assert!(raw.len() < 64 * 1024);
    }

    #[test]
    fn oversize_credential_is_rejected_before_the_backend() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));
        let address = address(ProviderKey::Webdav, "oversize");
        let token = "x".repeat(64 * 1024);
        let outcome = store.store(&address, &SecretCredential::WebdavBearer(token));
        assert_eq!(classify(outcome), "malformed");
        assert!(backend.raw(&address.account()).is_empty());
    }

    #[test]
    fn platform_selects_the_compiled_backend() {
        let described = format!("{:?}", SecretStore::platform());
        #[cfg(target_os = "linux")]
        assert!(described.contains("secret-service"));
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        assert!(described.contains("apple-keychain"));
        #[cfg(target_os = "android")]
        assert!(described.contains("android-keystore"));
    }

    #[test]
    fn targets_without_an_implementation_fail_closed() {
        let store = SecretStore::with_backend(Arc::new(UnavailableBackend), SHORT_WAIT);
        let address = address(ProviderKey::Dropbox, "unavailable-target");
        let credential = SecretCredential::DropboxRefreshToken(REFRESH.to_string());
        assert_eq!(classify(store.store(&address, &credential)), "unavailable");
        assert_eq!(classify(store.load(&address)), "unavailable");
        assert_eq!(classify(store.delete(&address)), "unavailable");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn secret_service_errors_map_to_typed_backend_errors() {
        use secret_service::Error;
        assert_eq!(
            classify_operation_error(Error::Unavailable),
            BackendError::Unavailable
        );
        assert_eq!(
            classify_operation_error(Error::Locked),
            BackendError::Denied
        );
        assert_eq!(
            classify_operation_error(Error::Prompt),
            BackendError::Denied
        );
        assert_eq!(
            classify_operation_error(Error::PromptDisconnected),
            BackendError::Denied
        );
        assert_eq!(
            classify_operation_error(Error::NoResult),
            BackendError::Failure
        );
        assert_eq!(
            classify_operation_error(Error::Crypto("no key")),
            BackendError::Failure
        );
    }

    /// The container has no session bus. On a developer machine with a keyring
    /// the same call may reach an empty store. Either way it must stay typed,
    /// bounded and panic-free: no test here requires a live daemon.
    #[cfg(target_os = "linux")]
    #[test]
    fn real_backend_without_a_daemon_returns_a_typed_outcome() {
        let store = SecretStore::platform();
        let started = Instant::now();
        let outcome = store.load(&address(ProviderKey::Dropbox, "real-backend"));
        assert!(started.elapsed() < Duration::from_secs(30));
        assert!(
            matches!(
                outcome,
                SecretOutcome::Unavailable | SecretOutcome::Absent | SecretOutcome::Denied
            ),
            "unexpected {outcome:?}"
        );
    }

    #[test]
    fn stalled_backend_is_bounded_and_does_not_block_other_work() {
        let store =
            SecretStore::with_backend(FakeBackend::blocking(Duration::from_secs(10)), SHORT_WAIT);
        let progressed = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&progressed);
        let ticker = thread::spawn(move || {
            thread::sleep(Duration::from_millis(10));
            flag.store(true, Ordering::SeqCst);
        });

        let started = Instant::now();
        let stalled = address(ProviderKey::Dropbox, "stalled");
        let outcome = store.load(&stalled);
        let elapsed = started.elapsed();
        let _ = ticker.join();

        assert_eq!(classify(outcome), "backend-failure");
        assert!(progressed.load(Ordering::SeqCst));
        assert!(elapsed < Duration::from_secs(1), "waited {elapsed:?}");
        assert!(
            store.mutation_in_flight(&stalled),
            "an abandoned backend call stays tracked until it settles"
        );
    }

    #[test]
    fn a_timed_out_store_only_touches_its_own_address_after_settlement() {
        let backend = FakeBackend::new();
        let store = Arc::new(store(Arc::clone(&backend)));
        let first = address(ProviderKey::Webdav, "late-store-a");
        let second = address(ProviderKey::Webdav, "replacement-b");
        let (gate, release) = backend.gate(&first.account(), GateOperation::Write);

        let worker = {
            let store = Arc::clone(&store);
            let first = first.clone();
            thread::spawn(move || {
                store.store(&first, &SecretCredential::WebdavBearer("late".into()))
            })
        };
        gate.wait_started();
        assert_eq!(classify(worker.join().expect("worker")), "backend-failure");
        assert!(
            store.mutation_in_flight(&first),
            "the abandoned write is still running"
        );

        assert_eq!(
            store.store(&second, &SecretCredential::WebdavBearer("b".into())),
            SecretOutcome::Stored
        );
        release.send(()).expect("release the late write");
        wait_for_settlement(&store, &first);

        assert_eq!(
            store.load(&first),
            SecretOutcome::Loaded(SecretCredential::WebdavBearer("late".into()))
        );
        assert_eq!(
            store.load(&second),
            SecretOutcome::Loaded(SecretCredential::WebdavBearer("b".into()))
        );
        assert_eq!(store.delete(&first), SecretOutcome::Deleted);
        assert_eq!(
            store.load(&second),
            SecretOutcome::Loaded(SecretCredential::WebdavBearer("b".into()))
        );
    }

    #[test]
    fn a_timed_out_delete_only_removes_its_own_address_after_settlement() {
        let backend = FakeBackend::new();
        let store = Arc::new(store(Arc::clone(&backend)));
        let first = address(ProviderKey::Webdav, "late-delete-a");
        let second = address(ProviderKey::Webdav, "replacement-b");
        assert_eq!(
            store.store(&first, &SecretCredential::WebdavBearer("a".into())),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.store(&second, &SecretCredential::WebdavBearer("b".into())),
            SecretOutcome::Stored
        );

        let (gate, release) = backend.gate(&first.account(), GateOperation::Erase);
        let worker = {
            let store = Arc::clone(&store);
            let first = first.clone();
            thread::spawn(move || store.delete(&first))
        };
        gate.wait_started();
        assert_eq!(classify(worker.join().expect("worker")), "backend-failure");
        assert!(store.mutation_in_flight(&first));

        release.send(()).expect("release the late delete");
        wait_for_settlement(&store, &first);

        assert_eq!(store.load(&first), SecretOutcome::Absent);
        assert_eq!(
            store.load(&second),
            SecretOutcome::Loaded(SecretCredential::WebdavBearer("b".into()))
        );
    }

    #[test]
    fn an_address_rejects_a_malformed_grant_id() {
        assert!(CredentialAddress::new(ProviderKey::Dropbox, "").is_none());
        assert!(CredentialAddress::new(ProviderKey::Dropbox, "../escape").is_none());
        assert!(CredentialAddress::new(ProviderKey::Dropbox, &"a".repeat(129)).is_none());
        assert!(CredentialAddress::new(ProviderKey::Dropbox, "0123456789abcdef").is_some());
    }

    /// Wait until the abandoned backend call reports settlement, bounded so a
    /// bug fails instead of hanging the suite.
    fn wait_for_settlement(store: &SecretStore, address: &CredentialAddress) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while store.mutation_in_flight(address) {
            assert!(Instant::now() < deadline, "backend call never settled");
            thread::sleep(Duration::from_millis(5));
        }
    }

    /// Compile-time shape: a credential call takes only the secret handle and a
    /// target address, so no provider-store guard can be passed into it.
    #[test]
    fn credential_calls_take_only_the_secret_handle() {
        let load = |store: &SecretStore, address: &CredentialAddress| store.load(address);
        let store = SecretStore::fake();
        let address = address(ProviderKey::Dropbox, "shape");
        let _ = load(&store, &address);
    }

    #[test]
    fn credentials_never_appear_in_debug_output() {
        let store = SecretStore::fake();
        let cases = [
            (
                address(ProviderKey::Dropbox, "debug-dropbox"),
                SecretCredential::DropboxRefreshToken(REFRESH.to_string()),
                REFRESH,
            ),
            (
                address(ProviderKey::Webdav, "debug-basic"),
                SecretCredential::WebdavBasic {
                    username: USER.to_string(),
                    password: PASSWORD.to_string(),
                },
                PASSWORD,
            ),
            (
                address(ProviderKey::Webdav, "debug-bearer"),
                SecretCredential::WebdavBearer(BEARER.to_string()),
                BEARER,
            ),
        ];
        let mut rendered = String::new();
        for (address, credential, sentinel) in cases {
            let credential_debug = format!("{credential:?}");
            assert!(!credential_debug.contains(sentinel));
            rendered.push_str(&credential_debug);

            assert_eq!(store.store(&address, &credential), SecretOutcome::Stored);
            let outcome_debug = format!("{:?}", store.load(&address));
            assert!(!outcome_debug.contains(sentinel));
            rendered.push_str(&outcome_debug);
        }
        rendered.push_str(&format!("{:?}", SecretStore::fake()));
        assert!(!rendered.contains(REFRESH));
        assert!(!rendered.contains(PASSWORD));
        assert!(!rendered.contains(BEARER));
    }

    #[test]
    fn module_has_no_plaintext_credential_fallback() {
        const SOURCE: &str = include_str!("sync_secret.rs");
        // The production module now contains cfg(test) items (the load
        // counter), so split at the test module itself, not at the first
        // cfg(test) attribute.
        let production = match SOURCE.split_once("\n#[cfg(test)]\nmod tests") {
            Some((production, _)) => production,
            None => SOURCE,
        };
        for forbidden in [
            "std::fs",
            "std::env",
            "rusqlite",
            "OpenOptions",
            "File::open",
            "include_bytes!",
        ] {
            assert!(
                !production.contains(forbidden),
                "a credential path must not reference {forbidden}"
            );
        }
        assert!(production.contains("#[cfg(any(target_os = \"macos\", target_os = \"ios\"))]"));
        assert!(production.contains("mod apple"));
        assert!(production.contains("#[cfg(target_os = \"android\")]\nmod android"));
    }
}
