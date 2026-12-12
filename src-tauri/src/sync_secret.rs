/* SPDX-License-Identifier: MPL-2.0 */

//! Fail-closed platform credential storage for synchronization.
//!
//! [`SecretStore`] is the single port that persists synchronization credentials.
//! It stores one versioned envelope per provider key in the operating system's
//! credential backend: Secret Service on Linux, the Keychain on Apple targets,
//! and a fail-closed `Unavailable` backend everywhere else. No path in this
//! module falls back to a plaintext file, SQLite, the environment or the
//! frontend, and no credential value is ever formatted, logged or returned
//! outside a [`SecretCredential`].
//!
//! Backend calls are blocking and are isolated from the caller: each port call
//! runs the backend operation on a dedicated thread and waits at most the
//! store's `wait_bound`. Call the port from a blocking pool (for example
//! `tauri::async_runtime::spawn_blocking`), never on the UI thread, and never
//! while holding a provider-store guard: the port takes only its own handle.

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
/// The port is keyed by provider kind, not by credential kind: one entry
/// belongs to Dropbox and one to WebDAV. The envelope records which credential
/// shape (refresh token, Basic, Bearer) that entry holds, and a shape that does
/// not belong to the key is rejected as malformed.
///
/// TASK-05 wires the crate's provider kind into this key at the composition
/// root; this module stays independent of the provider store and holds no
/// state about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProviderKey {
    Dropbox,
    Webdav,
}

impl ProviderKey {
    /// Keyring account attribute for this provider. It identifies an entry and
    /// is never a credential value.
    fn account(self) -> &'static str {
        match self {
            Self::Dropbox => "sync-provider-dropbox",
            Self::Webdav => "sync-provider-webdav",
        }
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
    fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError>;
    /// Create or replace the envelope stored under `account`.
    fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError>;
    /// Remove the envelope stored under `account`; absence is success.
    fn erase(&self, account: &str) -> Result<(), BackendError>;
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

/// Fail-closed credential port.
pub(crate) struct SecretStore {
    backend: Arc<dyn SecretBackend>,
    wait_bound: Duration,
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
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "ios")))]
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
            #[cfg(test)]
            loads: std::sync::atomic::AtomicUsize::new(0),
        }
    }

    /// Persist `credential` for `key`, replacing an existing entry.
    ///
    /// # Errors
    ///
    /// Returns [`SecretOutcome::Malformed`] without touching the backend when
    /// the credential does not belong to `key` or its envelope would exceed
    /// the size bound. Returns the backend's distinct `Unavailable`, `Denied`
    /// or `BackendFailure` outcome, or `BackendFailure` when the call exceeds
    /// the wait bound.
    ///
    /// # Blocking
    ///
    /// Blocks the calling thread for at most the store's wait bound. Call it
    /// from a blocking pool and never while holding a provider-store guard.
    pub(crate) fn store(&self, key: ProviderKey, credential: &SecretCredential) -> SecretOutcome {
        let Some(payload) = encode(key, credential) else {
            return SecretOutcome::Malformed;
        };
        let backend = Arc::clone(&self.backend);
        let account = key.account();
        match bounded(self.wait_bound, move || backend.write(account, &payload)) {
            Some(Ok(())) => SecretOutcome::Stored,
            Some(Err(error)) => error.outcome(),
            None => SecretOutcome::BackendFailure,
        }
    }

    /// Load the credential stored for `key`.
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
    pub(crate) fn load(&self, key: ProviderKey) -> SecretOutcome {
        #[cfg(test)]
        self.loads
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let backend = Arc::clone(&self.backend);
        let account = key.account();
        match bounded(self.wait_bound, move || backend.read(account)) {
            Some(Ok(Some(payload))) => match decode(key, &payload) {
                Some(credential) => SecretOutcome::Loaded(credential),
                None => SecretOutcome::Malformed,
            },
            Some(Ok(None)) => SecretOutcome::Absent,
            Some(Err(error)) => error.outcome(),
            None => SecretOutcome::BackendFailure,
        }
    }

    /// Remove the credential stored for `key`; absence is success.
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
    pub(crate) fn delete(&self, key: ProviderKey) -> SecretOutcome {
        let backend = Arc::clone(&self.backend);
        let account = key.account();
        match bounded(self.wait_bound, move || backend.erase(account)) {
            Some(Ok(())) => SecretOutcome::Deleted,
            Some(Err(error)) => error.outcome(),
            None => SecretOutcome::BackendFailure,
        }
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
        match bounded(self.wait_bound, move || backend.probe()) {
            Some(Ok(())) => SecretAvailability::Available,
            Some(Err(_)) | None => SecretAvailability::Unavailable,
        }
    }

    /// Report whether `key` has an entry and, if so, its non-secret shape.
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
    pub(crate) fn presence(&self, key: ProviderKey) -> SecretPresence {
        let backend = Arc::clone(&self.backend);
        let account = key.account();
        match bounded(self.wait_bound, move || backend.read(account)) {
            Some(Ok(Some(payload))) => SecretPresence::Present(shape(key, &payload)),
            Some(Ok(None)) => SecretPresence::Absent,
            Some(Err(BackendError::Unavailable)) => SecretPresence::Unavailable,
            Some(Err(BackendError::Denied)) => SecretPresence::Denied,
            Some(Err(BackendError::Failure)) | None => SecretPresence::BackendFailure,
        }
    }
}

impl fmt::Debug for SecretStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SecretStore")
            .field("backend", &self.backend.label())
            .finish_non_exhaustive()
    }
}

/// Run one backend operation on a dedicated thread and wait at most `wait`.
///
/// The port never holds a lock across this call, so a stalled backend (a
/// locked keyring, a hung daemon) cannot block an unrelated path. When the
/// wait expires the operation is abandoned; the backend call may still finish
/// afterwards, which is why a timed-out `store` is reported as a failure and
/// compensated by the caller's compare-and-swap rather than treated as
/// committed.
fn bounded<T: Send + 'static>(
    wait: Duration,
    task: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let (sender, receiver) = std::sync::mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("minima-secret-store".to_string())
        .spawn(move || {
            let _ = sender.send(task());
        });
    if spawned.is_err() {
        return None;
    }
    receiver.recv_timeout(wait).ok()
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

/// Fail-closed backend for targets without a credential implementation.
#[cfg(any(
    test,
    not(any(target_os = "linux", target_os = "macos", target_os = "ios"))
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
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
    use std::time::Duration;

    pub(crate) struct FakeBackend {
        entries: Mutex<HashMap<String, Vec<u8>>>,
        failure: Mutex<Option<BackendError>>,
        delay: Mutex<Option<Duration>>,
        reads: AtomicUsize,
        writes: AtomicUsize,
        erases: AtomicUsize,
        probes: AtomicUsize,
    }

    impl FakeBackend {
        pub(crate) fn new() -> Arc<Self> {
            Arc::new(Self {
                entries: Mutex::new(HashMap::new()),
                failure: Mutex::new(None),
                delay: Mutex::new(None),
                reads: AtomicUsize::new(0),
                writes: AtomicUsize::new(0),
                erases: AtomicUsize::new(0),
                probes: AtomicUsize::new(0),
            })
        }

        pub(crate) fn failing(error: BackendError) -> Arc<Self> {
            let backend = Self::new();
            *lock(&backend.failure) = Some(error);
            backend
        }

        pub(crate) fn blocking(delay: Duration) -> Arc<Self> {
            let backend = Self::new();
            *lock(&backend.delay) = Some(delay);
            backend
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

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            self.writes.fetch_add(1, Ordering::Relaxed);
            self.stalled();
            if let Some(error) = *lock(&self.failure) {
                return Err(error);
            }
            lock(&self.entries).insert(account.to_string(), secret.to_vec());
            Ok(())
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            self.erases.fetch_add(1, Ordering::Relaxed);
            self.stalled();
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
    fn round_trip_is_keyed_by_provider() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));
        let refresh = SecretCredential::DropboxRefreshToken(REFRESH.to_string());

        assert_eq!(store.load(ProviderKey::Dropbox), SecretOutcome::Absent);
        assert_eq!(
            store.store(ProviderKey::Dropbox, &refresh),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.load(ProviderKey::Dropbox),
            SecretOutcome::Loaded(refresh.clone())
        );
        assert_eq!(store.load(ProviderKey::Webdav), SecretOutcome::Absent);

        let basic = SecretCredential::WebdavBasic {
            username: USER.to_string(),
            password: PASSWORD.to_string(),
        };
        assert_eq!(
            store.store(ProviderKey::Webdav, &basic),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.load(ProviderKey::Webdav),
            SecretOutcome::Loaded(basic)
        );
        assert_eq!(
            store.load(ProviderKey::Dropbox),
            SecretOutcome::Loaded(refresh)
        );

        let bearer = SecretCredential::WebdavBearer(BEARER.to_string());
        assert_eq!(
            store.store(ProviderKey::Webdav, &bearer),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.load(ProviderKey::Webdav),
            SecretOutcome::Loaded(bearer)
        );

        assert_eq!(store.delete(ProviderKey::Webdav), SecretOutcome::Deleted);
        assert_eq!(store.load(ProviderKey::Webdav), SecretOutcome::Absent);
        // Deleting an absent entry is success, not an error.
        assert_eq!(store.delete(ProviderKey::Webdav), SecretOutcome::Deleted);
    }

    #[test]
    fn availability_and_presence_never_decode_a_credential() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));

        assert_eq!(store.availability(), SecretAvailability::Available);
        assert_eq!(store.presence(ProviderKey::Dropbox), SecretPresence::Absent);
        assert_eq!(backend.reads(), 1, "presence reads the entry, no decode");
        assert_eq!(backend.probes(), 1, "availability probes reachability only");

        let refresh = SecretCredential::DropboxRefreshToken(REFRESH.to_string());
        assert_eq!(
            store.store(ProviderKey::Dropbox, &refresh),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.presence(ProviderKey::Dropbox),
            SecretPresence::Present(Some(SecretShape::DropboxRefreshToken))
        );
        assert_eq!(store.presence(ProviderKey::Webdav), SecretPresence::Absent);

        let bearer = SecretCredential::WebdavBearer(BEARER.to_string());
        assert_eq!(
            store.store(ProviderKey::Webdav, &bearer),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.presence(ProviderKey::Webdav),
            SecretPresence::Present(Some(SecretShape::WebdavBearer))
        );

        let basic = SecretCredential::WebdavBasic {
            username: USER.to_string(),
            password: PASSWORD.to_string(),
        };
        assert_eq!(
            store.store(ProviderKey::Webdav, &basic),
            SecretOutcome::Stored
        );
        assert_eq!(
            store.presence(ProviderKey::Webdav),
            SecretPresence::Present(Some(SecretShape::WebdavBasic))
        );
        assert_eq!(store.loads(), 0, "presence never decodes a credential");
    }

    #[test]
    fn unavailable_backend_reports_unavailable_presence_and_availability() {
        let store = store(FakeBackend::failing(BackendError::Unavailable));
        assert_eq!(store.availability(), SecretAvailability::Unavailable);
        assert_eq!(
            store.presence(ProviderKey::Dropbox),
            SecretPresence::Unavailable
        );
    }

    #[test]
    fn malformed_envelope_is_present_without_a_shape_or_value() {
        let backend = FakeBackend::new();
        backend.insert_raw(ProviderKey::Dropbox.account(), vec![ENVELOPE_VERSION, 0x09]);
        let store = store(backend);
        assert_eq!(
            store.presence(ProviderKey::Dropbox),
            SecretPresence::Present(None)
        );
    }

    #[test]
    fn credential_kind_must_match_the_provider_key() {
        let store = store(FakeBackend::new());
        let mismatches = [
            (
                ProviderKey::Webdav,
                SecretCredential::DropboxRefreshToken(REFRESH.to_string()),
            ),
            (
                ProviderKey::Dropbox,
                SecretCredential::WebdavBearer(BEARER.to_string()),
            ),
        ];
        for (key, credential) in mismatches {
            assert_eq!(classify(store.store(key, &credential)), "malformed");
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
            let credential = SecretCredential::DropboxRefreshToken(REFRESH.to_string());
            assert_eq!(
                classify(store.store(ProviderKey::Dropbox, &credential)),
                expected
            );
            assert_eq!(classify(store.load(ProviderKey::Dropbox)), expected);
            assert_eq!(classify(store.delete(ProviderKey::Dropbox)), expected);
        }

        // An empty healthy backend reports absence, which is distinct from every
        // failure outcome, on both the load and the delete path.
        let store = store(FakeBackend::new());
        assert_eq!(classify(store.load(ProviderKey::Dropbox)), "absent");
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
            backend.insert_raw(ProviderKey::Dropbox.account(), payload);
            let outcome = store(backend).load(ProviderKey::Dropbox);
            let outcome_debug = format!("{outcome:?}");
            assert!(!outcome_debug.contains("SENTINEL"));
            assert_eq!(classify(outcome), "malformed");
        }
    }

    #[test]
    fn stored_payload_has_an_explicit_version_prefix() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));
        let credential = SecretCredential::DropboxRefreshToken(REFRESH.to_string());
        assert_eq!(
            store.store(ProviderKey::Dropbox, &credential),
            SecretOutcome::Stored
        );
        let raw = backend.raw(ProviderKey::Dropbox.account());
        assert_eq!(raw.first().copied(), Some(ENVELOPE_VERSION));
        assert!(raw.len() > 2);
        assert!(raw.len() < 64 * 1024);
    }

    #[test]
    fn oversize_credential_is_rejected_before_the_backend() {
        let backend = FakeBackend::new();
        let store = store(Arc::clone(&backend));
        let token = "x".repeat(64 * 1024);
        let outcome = store.store(ProviderKey::Webdav, &SecretCredential::WebdavBearer(token));
        assert_eq!(classify(outcome), "malformed");
        assert!(backend.raw(ProviderKey::Webdav.account()).is_empty());
    }

    #[test]
    fn platform_selects_the_compiled_backend() {
        let described = format!("{:?}", SecretStore::platform());
        #[cfg(target_os = "linux")]
        assert!(described.contains("secret-service"));
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        assert!(described.contains("apple-keychain"));
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "ios")))]
        assert!(described.contains("unavailable"));
    }

    #[test]
    fn targets_without_an_implementation_fail_closed() {
        let store = SecretStore::with_backend(Arc::new(UnavailableBackend), SHORT_WAIT);
        let credential = SecretCredential::DropboxRefreshToken(REFRESH.to_string());
        assert_eq!(
            classify(store.store(ProviderKey::Dropbox, &credential)),
            "unavailable"
        );
        assert_eq!(classify(store.load(ProviderKey::Dropbox)), "unavailable");
        assert_eq!(classify(store.delete(ProviderKey::Dropbox)), "unavailable");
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
        let outcome = store.load(ProviderKey::Dropbox);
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
        let outcome = store.load(ProviderKey::Dropbox);
        let elapsed = started.elapsed();
        let _ = ticker.join();

        assert_eq!(classify(outcome), "backend-failure");
        assert!(progressed.load(Ordering::SeqCst));
        assert!(elapsed < Duration::from_secs(1), "waited {elapsed:?}");
    }

    /// Compile-time shape: a credential call takes only the secret handle and a
    /// provider key, so no provider-store guard can be passed into it.
    #[test]
    fn credential_calls_take_only_the_secret_handle() {
        let load: fn(&SecretStore, ProviderKey) -> SecretOutcome = SecretStore::load;
        let store = SecretStore::fake();
        let _ = load(&store, ProviderKey::Dropbox);
    }

    #[test]
    fn credentials_never_appear_in_debug_output() {
        let store = SecretStore::fake();
        let cases = [
            (
                ProviderKey::Dropbox,
                SecretCredential::DropboxRefreshToken(REFRESH.to_string()),
                REFRESH,
            ),
            (
                ProviderKey::Webdav,
                SecretCredential::WebdavBasic {
                    username: USER.to_string(),
                    password: PASSWORD.to_string(),
                },
                PASSWORD,
            ),
            (
                ProviderKey::Webdav,
                SecretCredential::WebdavBearer(BEARER.to_string()),
                BEARER,
            ),
        ];
        let mut rendered = String::new();
        for (key, credential, sentinel) in cases {
            let credential_debug = format!("{credential:?}");
            assert!(!credential_debug.contains(sentinel));
            rendered.push_str(&credential_debug);

            assert_eq!(store.store(key, &credential), SecretOutcome::Stored);
            let outcome_debug = format!("{:?}", store.load(key));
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
        assert!(production.contains(
            "#[cfg(not(any(target_os = \"linux\", target_os = \"macos\", target_os = \"ios\")))]"
        ));
    }
}
