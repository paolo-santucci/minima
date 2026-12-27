/* SPDX-License-Identifier: MPL-2.0 */
//! In-process per-book reader/mutation admission registry.
//!
//! Each publication has at most one live owner: a reader or a mutation lease.
//! A second acquisition for the same book is deferred with `reader-busy` when
//! the current owner is a reader and `contention` when it is a mutation;
//! independent books are owned independently. Lease tokens are native-generated
//! UUID v4 strings bound to the invoking application window, the book and the
//! mode. No caller-supplied token can create ownership.
//!
//! Command admission (`admit_reader`/`admit_mutation`) returns a guard that
//! counts one transaction in flight on the owner. The registry mutex is held
//! only to read or change that bookkeeping, never across the transaction, so
//! acquisitions and teardown never wait. Ownership still cannot be freed or
//! replaced before admitted work settles: release waits for it, and teardown
//! only revokes the token, leaving the last admission to free the book. The
//! guard must never be held across a network request, engine work or `await`;
//! long-lived lifetimes are carried only as the logical token by application
//! composition.
//!
//! [`BookLeaseRegistry::teardown_window`] revokes every token owned by one
//! window when its document goes away (page load or window destruction).
//! Released tokens are
//! remembered in a bounded set only to answer a duplicate release with
//! `{released:false}`; any admission with a released, torn-down, foreign,
//! wrong-book, wrong-window or wrong-mode token fails with `invalid-request`.
//!
//! This registry is in-process only. Process exit drops every token and SQLite
//! compare-and-swap guards remain authoritative for durable state; no
//! cross-process reader exclusion is claimed.

use crate::sync_http::{SyncError, SyncErrorCode};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, Condvar, Mutex};

/// Label of the sole trusted application webview, matching the M3 boundary.
const MAIN_WEBVIEW: &str = "main";
const UUID_LEN: usize = 36;
const FINGERPRINT_LEN: usize = 64;
/// Released tokens retained for duplicate-release answers; older entries age out.
const MAX_RETIRED_LEASES: usize = 4096;
const MAX_TOKEN_ATTEMPTS: usize = 8;
const HEX: &[u8; 16] = b"0123456789abcdef";

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

fn caller_authorization_rejected() -> SyncError {
    SyncError::new(SyncErrorCode::CallerAuthorizationRejected)
}

/// Identity of the application window that invoked a lease command.
///
/// The scope is derived from the actual webview label and application origin,
/// never from command input. URL path and hash navigation keep the same
/// identity. This mirrors the M3 foreground boundary; that module keeps its
/// reducer and trust check private, so the same rule is stated here for the
/// shared registry.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct WindowId {
    label: String,
    origin: Option<String>,
}

impl WindowId {
    /// Build one window identity from a label and an optional current URL.
    pub(crate) fn from_parts(label: &str, url: Option<&str>) -> Self {
        Self {
            label: label.to_owned(),
            origin: url.and_then(trusted_origin),
        }
    }

    /// Derive the identity from the webview Tauri reports as the invoker.
    pub(crate) fn from_webview<R: tauri::Runtime>(webview: &tauri::WebviewWindow<R>) -> Self {
        let url = webview.url().ok().map(|url| url.to_string());
        Self::from_parts(webview.label(), url.as_deref())
    }

    /// Whether this is the trusted main application surface, not a publication
    /// frame or another origin.
    pub(crate) fn is_trusted(&self) -> bool {
        self.label == MAIN_WEBVIEW && self.origin.is_some()
    }
}

/// Reduce `raw` to a trusted application origin.
///
/// Production webviews are served by Tauri (`tauri://localhost`, or
/// `http(s)://tauri.localhost`). A debug build also accepts the loopback dev
/// server. Every other scheme or host fails closed.
fn trusted_origin(raw: &str) -> Option<String> {
    let url = tauri::Url::parse(raw).ok()?;
    let host = url.host_str()?;
    let trusted = match url.scheme() {
        "tauri" => host.eq_ignore_ascii_case("localhost"),
        "http" | "https" => {
            host.eq_ignore_ascii_case("tauri.localhost")
                || (cfg!(debug_assertions) && matches!(host, "localhost" | "127.0.0.1" | "::1"))
        }
        _ => false,
    };
    trusted.then(|| format!("{}://{}", url.scheme(), host.to_ascii_lowercase()))
}

/// Lease admission mode. One mode admits one owner per book.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LeaseMode {
    Reader,
    Mutation,
}

impl LeaseMode {
    fn parse(raw: &str) -> Result<Self, SyncError> {
        match raw {
            "reader" => Ok(Self::Reader),
            "mutation" => Ok(Self::Mutation),
            _ => Err(invalid_request()),
        }
    }
}

/// Why an acquisition did not become the book owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum LeaseDeferredReason {
    ReaderBusy,
    Contention,
}

/// Contract reply for `acquire_book_lease`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum LeaseReply {
    Acquired {
        #[serde(rename = "leaseId")]
        lease_id: String,
    },
    Deferred {
        reason: LeaseDeferredReason,
    },
}

/// Contract reply for `release_book_lease`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub(crate) struct ReleaseReply {
    pub(crate) released: bool,
}

/// Command input for `acquire_book_lease`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcquireLeaseInput {
    pub(crate) book_id: String,
    pub(crate) mode: String,
}

/// Command input for `release_book_lease`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReleaseLeaseInput {
    pub(crate) book_id: String,
    pub(crate) lease_id: String,
}

struct OwnedLease {
    lease_id: String,
    window: WindowId,
    mode: LeaseMode,
    /// Transactions admitted under this token that have not settled yet.
    admitted: usize,
    /// Set by teardown while work is in flight: the token admits and releases
    /// nothing more, and the last admission removes the owner.
    revoked: bool,
}

struct RetiredLease {
    window: WindowId,
    book_id: String,
}

#[derive(Default)]
struct RegistryState {
    owners: BTreeMap<String, OwnedLease>,
    retired: HashMap<String, RetiredLease>,
    retired_order: VecDeque<String>,
}

impl RegistryState {
    fn token_in_use(&self, lease_id: &str) -> bool {
        self.retired.contains_key(lease_id)
            || self.owners.values().any(|owner| owner.lease_id == lease_id)
    }

    fn retire(&mut self, lease_id: String, window: WindowId, book_id: String) {
        if self.retired.contains_key(&lease_id) {
            return;
        }
        self.retired
            .insert(lease_id.clone(), RetiredLease { window, book_id });
        self.retired_order.push_back(lease_id);
        while self.retired.len() > MAX_RETIRED_LEASES {
            match self.retired_order.pop_front() {
                Some(oldest) => {
                    self.retired.remove(&oldest);
                }
                None => break,
            }
        }
    }
}

/// Shared per-book reader/mutation admission registry.
pub(crate) struct BookLeaseRegistry {
    state: Mutex<RegistryState>,
    /// Signalled whenever an admission settles.
    settled: Condvar,
}

impl BookLeaseRegistry {
    pub(crate) fn new() -> Self {
        Self {
            state: Mutex::new(RegistryState::default()),
            settled: Condvar::new(),
        }
    }

    /// Acquire one owner for a book, or report the current owner's contention.
    ///
    /// # Errors
    ///
    /// Returns `invalid-request` for a malformed book fingerprint and
    /// `storage-error` when the registry lock is poisoned or native token
    /// generation fails. No ownership is created on error.
    pub(crate) fn acquire(
        &self,
        window: &WindowId,
        book_id: &str,
        mode: LeaseMode,
    ) -> Result<LeaseReply, SyncError> {
        if !is_fingerprint(book_id) {
            return Err(invalid_request());
        }
        let mut state = self.state.lock().map_err(|_| storage_error())?;
        if let Some(owner) = state.owners.get(book_id) {
            let reason = match owner.mode {
                LeaseMode::Reader => LeaseDeferredReason::ReaderBusy,
                LeaseMode::Mutation => LeaseDeferredReason::Contention,
            };
            return Ok(LeaseReply::Deferred { reason });
        }
        let mut generated = None;
        for _ in 0..MAX_TOKEN_ATTEMPTS {
            let candidate = generate_uuid()?;
            if !state.token_in_use(&candidate) {
                generated = Some(candidate);
                break;
            }
        }
        let lease_id = match generated {
            Some(lease_id) => lease_id,
            None => return Err(storage_error()),
        };
        state.owners.insert(
            book_id.to_owned(),
            OwnedLease {
                lease_id: lease_id.clone(),
                window: window.clone(),
                mode,
                admitted: 0,
                revoked: false,
            },
        );
        Ok(LeaseReply::Acquired { lease_id })
    }

    /// Release one live lease owned by this window and book.
    ///
    /// Blocks while work admitted under the token is still running, so call it
    /// off the main thread.
    ///
    /// A token that was already released by the same window and book answers
    /// `{released:false}`. Any unknown, foreign, cross-window, wrong-book or
    /// malformed token is `invalid-request` and leaves every owner untouched.
    ///
    /// # Errors
    ///
    /// Returns `invalid-request` for invalid identifiers or foreign tokens and
    /// `storage-error` when the registry lock is poisoned.
    pub(crate) fn release(
        &self,
        window: &WindowId,
        book_id: &str,
        lease_id: &str,
    ) -> Result<ReleaseReply, SyncError> {
        if !is_fingerprint(book_id) || !is_uuid(lease_id) {
            return Err(invalid_request());
        }
        let mut state = self.state.lock().map_err(|_| storage_error())?;
        // Every pass re-reads the owner: while this call waited, a concurrent
        // release may have retired the token or a teardown revoked it. The
        // loop ends once the token is no longer a live owner with work running.
        loop {
            if let Some(retired) = state.retired.get(lease_id) {
                if retired.window == *window && retired.book_id == book_id {
                    return Ok(ReleaseReply { released: false });
                }
                return Err(invalid_request());
            }
            let in_flight = match state.owners.get(book_id) {
                Some(owner)
                    if owner.lease_id == lease_id && owner.window == *window && !owner.revoked =>
                {
                    owner.admitted
                }
                _ => return Err(invalid_request()),
            };
            if in_flight == 0 {
                break;
            }
            state = self.settled.wait(state).map_err(|_| storage_error())?;
        }
        match state.owners.remove(book_id) {
            Some(owner) => {
                state.retire(owner.lease_id, owner.window, book_id.to_owned());
                Ok(ReleaseReply { released: true })
            }
            None => Err(invalid_request()),
        }
    }

    /// Admit one synchronous reader operation.
    ///
    /// The book stays owned by this token until the returned guard is dropped,
    /// whatever release or teardown is requested meanwhile. Never hold it
    /// across `await`, network or engine work.
    ///
    /// # Errors
    ///
    /// Returns `invalid-request` unless the live token belongs to this exact
    /// window, book and reader mode, and `storage-error` when the registry lock
    /// is poisoned.
    pub(crate) fn admit_reader<'a>(
        &'a self,
        window: &WindowId,
        book_id: &str,
        lease_id: &str,
    ) -> Result<LeaseAdmission<'a>, SyncError> {
        self.admit(window, book_id, lease_id, LeaseMode::Reader)
    }

    /// Admit one synchronous mutation operation.
    ///
    /// # Errors
    ///
    /// Returns `invalid-request` unless the live token belongs to this exact
    /// window, book and mutation mode, and `storage-error` when the registry
    /// lock is poisoned.
    pub(crate) fn admit_mutation<'a>(
        &'a self,
        window: &WindowId,
        book_id: &str,
        lease_id: &str,
    ) -> Result<LeaseAdmission<'a>, SyncError> {
        self.admit(window, book_id, lease_id, LeaseMode::Mutation)
    }

    fn admit<'a>(
        &'a self,
        window: &WindowId,
        book_id: &str,
        lease_id: &str,
        required: LeaseMode,
    ) -> Result<LeaseAdmission<'a>, SyncError> {
        if !is_fingerprint(book_id) || !is_uuid(lease_id) {
            return Err(invalid_request());
        }
        let mut state = self.state.lock().map_err(|_| storage_error())?;
        match state.owners.get_mut(book_id) {
            Some(owner)
                if owner.lease_id == lease_id
                    && owner.window == *window
                    && owner.mode == required
                    && !owner.revoked =>
            {
                owner.admitted += 1;
            }
            _ => return Err(invalid_request()),
        }
        Ok(LeaseAdmission {
            registry: self,
            book_id: book_id.to_owned(),
        })
    }

    /// Whether a reader or mutation currently owns the book, including a
    /// revoked owner that still has admitted work in flight.
    ///
    /// A pure read for background maintenance that must leave an owned book
    /// alone this round. It admits nothing and creates no ownership, so the
    /// answer can be stale by the time the caller acts on it.
    ///
    /// # Errors
    ///
    /// Returns `storage-error` when the registry lock is poisoned.
    pub(crate) fn is_owned(&self, book_id: &str) -> Result<bool, SyncError> {
        let state = self.state.lock().map_err(|_| storage_error())?;
        Ok(state.owners.contains_key(book_id))
    }

    /// Whether any book is owned, for a change to the whole library.
    ///
    /// # Errors
    ///
    /// Returns `storage-error` when the registry lock is poisoned.
    pub(crate) fn any_owned(&self) -> Result<bool, SyncError> {
        let state = self.state.lock().map_err(|_| storage_error())?;
        Ok(!state.owners.is_empty())
    }

    /// Revoke every token owned by one window, without waiting.
    ///
    /// Returns the number of tokens revoked. An idle book is free on return; a
    /// book with admitted work stays owned until that work settles. Torn-down
    /// tokens expire and are not remembered as duplicate releases.
    ///
    /// # Errors
    ///
    /// Returns `storage-error` when the registry lock is poisoned.
    pub(crate) fn teardown_window(&self, window: &WindowId) -> Result<usize, SyncError> {
        let mut state = self.state.lock().map_err(|_| storage_error())?;
        let mut revoked = 0;
        // Matched by label: a destroyed or reloading window does not report
        // the URL its tokens were bound to.
        state.owners.retain(|_, owner| {
            if owner.window.label != window.label || owner.revoked {
                return true;
            }
            revoked += 1;
            owner.revoked = true;
            owner.admitted > 0
        });
        Ok(revoked)
    }
}

/// One transaction in flight under a lease; dropping it settles the work.
///
/// It holds no lock. The guard is for one synchronous transaction and must not
/// cross an `await` or external I/O.
pub(crate) struct LeaseAdmission<'a> {
    registry: &'a BookLeaseRegistry,
    book_id: String,
}

impl Drop for LeaseAdmission<'_> {
    fn drop(&mut self) {
        // A poisoned registry already refuses every later admission.
        let Ok(mut state) = self.registry.state.lock() else {
            return;
        };
        // An owner with work in flight is never removed, so this is still the
        // owner that admitted it.
        if let Some(owner) = state.owners.get_mut(&self.book_id) {
            owner.admitted -= 1;
            if owner.revoked && owner.admitted == 0 {
                state.owners.remove(&self.book_id);
            }
        }
        self.registry.settled.notify_all();
    }
}

/// Command core for `acquire_book_lease`, testable without a WebView.
///
/// # Errors
///
/// Returns `caller-authorization-rejected` for an untrusted window, and the
/// registry's `invalid-request`/`storage-error` failures.
pub(crate) fn acquire_book_lease_for(
    registry: &BookLeaseRegistry,
    window: &WindowId,
    input: AcquireLeaseInput,
) -> Result<LeaseReply, SyncError> {
    if !window.is_trusted() {
        return Err(caller_authorization_rejected());
    }
    let mode = LeaseMode::parse(&input.mode)?;
    registry.acquire(window, &input.book_id, mode)
}

/// Command core for `release_book_lease`, testable without a WebView.
///
/// # Errors
///
/// Returns `caller-authorization-rejected` for an untrusted window, and the
/// registry's `invalid-request`/`storage-error` failures.
pub(crate) fn release_book_lease_for(
    registry: &BookLeaseRegistry,
    window: &WindowId,
    input: ReleaseLeaseInput,
) -> Result<ReleaseReply, SyncError> {
    if !window.is_trusted() {
        return Err(caller_authorization_rejected());
    }
    registry.release(window, &input.book_id, &input.lease_id)
}

/// Acquire one in-process reader or mutation lease for the invoking window.
///
/// Synchronous on purpose: it never waits, and running in dispatch order means
/// an acquisition from a replaced document cannot land after the page-load
/// teardown and orphan a lease.
#[tauri::command]
pub(crate) fn acquire_book_lease<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Arc<BookLeaseRegistry>>,
    input: AcquireLeaseInput,
) -> Result<LeaseReply, SyncError> {
    let window = WindowId::from_webview(&webview);
    acquire_book_lease_for(state.inner().as_ref(), &window, input)
}

/// Release one in-process lease owned by the invoking window and book.
///
/// Runs on the blocking pool because it waits for admitted work to settle.
#[tauri::command]
pub(crate) async fn release_book_lease<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Arc<BookLeaseRegistry>>,
    input: ReleaseLeaseInput,
) -> Result<ReleaseReply, SyncError> {
    let window = WindowId::from_webview(&webview);
    let registry = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || release_book_lease_for(&registry, &window, input))
        .await
        .map_err(|_| storage_error())?
}

fn is_lower_hex(byte: u8) -> bool {
    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
}

fn is_fingerprint(raw: &str) -> bool {
    raw.len() == FINGERPRINT_LEN && raw.bytes().all(is_lower_hex)
}

fn is_uuid(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.len() != UUID_LEN {
        return false;
    }
    bytes.iter().enumerate().all(|(index, byte)| match index {
        8 | 13 | 18 | 23 => *byte == b'-',
        _ => is_lower_hex(*byte),
    })
}

/// Generate a canonical lowercase UUID v4 token from OS entropy.
fn generate_uuid() -> Result<String, SyncError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| storage_error())?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let mut out = String::with_capacity(UUID_LEN);
    for (index, byte) in bytes.iter().enumerate() {
        if matches!(index, 4 | 6 | 8 | 10) {
            out.push('-');
        }
        out.push(HEX[usize::from(*byte >> 4)] as char);
        out.push(HEX[usize::from(*byte & 0x0f)] as char);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_http::SyncErrorCode;
    use serde_json::json;
    use std::sync::{mpsc, Arc};
    use std::thread;
    use std::time::Duration;

    const WAIT_BOUND: Duration = Duration::from_secs(5);
    /// How long a call must stay pending to count as waiting.
    const SETTLE_PROBE: Duration = Duration::from_millis(200);
    const FORGED_TOKEN: &str = "00000000-0000-4000-8000-000000000000";

    fn book(hex: char) -> String {
        std::iter::repeat(hex).take(64).collect()
    }

    fn main_window() -> WindowId {
        WindowId::from_parts("main", Some("tauri://localhost/index.html"))
    }

    fn second_window() -> WindowId {
        WindowId::from_parts("secondary", Some("tauri://localhost/index.html"))
    }

    fn forged_from(real: &str) -> String {
        let mut bytes = real.as_bytes().to_vec();
        if let Some(first) = bytes.first_mut() {
            *first = if *first == b'0' { b'1' } else { b'0' };
        }
        String::from_utf8(bytes).expect("uuid text")
    }

    fn acquired_token(reply: LeaseReply) -> String {
        match reply {
            LeaseReply::Acquired { lease_id } => lease_id,
            other => panic!("expected acquired lease, got {other:?}"),
        }
    }

    fn deferred_reason(reply: LeaseReply) -> LeaseDeferredReason {
        match reply {
            LeaseReply::Deferred { reason } => reason,
            other => panic!("expected deferred lease, got {other:?}"),
        }
    }

    fn admit_error<T>(result: Result<T, SyncError>) -> SyncError {
        match result {
            Ok(_) => panic!("expected invalid lease admission"),
            Err(error) => error,
        }
    }

    fn assert_invalid(error: SyncError) {
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
    }

    #[test]
    fn acquire_release_and_precedence_for_independent_books() {
        let registry = BookLeaseRegistry::new();
        let main = main_window();
        let secondary = second_window();
        let a = book('a');
        let b = book('b');

        let reader_a = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect("acquire"),
        );
        assert!(is_uuid(&reader_a), "lease token must be a canonical UUID");
        assert_eq!(reader_a.as_bytes().get(14), Some(&b'4'));
        assert!(matches!(
            reader_a.as_bytes().get(19),
            Some(b'8' | b'9' | b'a' | b'b')
        ));

        assert_eq!(
            deferred_reason(
                registry
                    .acquire(&main, &a, LeaseMode::Reader)
                    .expect("acquire")
            ),
            LeaseDeferredReason::ReaderBusy
        );
        assert_eq!(
            deferred_reason(
                registry
                    .acquire(&main, &a, LeaseMode::Mutation)
                    .expect("acquire")
            ),
            LeaseDeferredReason::ReaderBusy
        );
        assert_eq!(
            deferred_reason(
                registry
                    .acquire(&secondary, &a, LeaseMode::Mutation)
                    .expect("acquire")
            ),
            LeaseDeferredReason::ReaderBusy
        );

        let mutation_b = acquired_token(
            registry
                .acquire(&main, &b, LeaseMode::Mutation)
                .expect("acquire"),
        );
        assert_ne!(mutation_b, reader_a);
        assert_eq!(
            deferred_reason(
                registry
                    .acquire(&secondary, &b, LeaseMode::Reader)
                    .expect("acquire")
            ),
            LeaseDeferredReason::Contention
        );
        assert_eq!(
            deferred_reason(
                registry
                    .acquire(&main, &b, LeaseMode::Mutation)
                    .expect("acquire")
            ),
            LeaseDeferredReason::Contention
        );

        assert!(
            registry
                .release(&main, &a, &reader_a)
                .expect("release")
                .released
        );
        assert!(
            !registry
                .release(&main, &a, &reader_a)
                .expect("duplicate")
                .released
        );
        assert!(
            registry
                .release(&main, &b, &mutation_b)
                .expect("release")
                .released
        );
        assert!(
            !registry
                .release(&main, &b, &mutation_b)
                .expect("duplicate")
                .released
        );

        let mutation_a = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Mutation)
                .expect("acquire"),
        );
        assert_eq!(
            deferred_reason(
                registry
                    .acquire(&main, &a, LeaseMode::Reader)
                    .expect("acquire")
            ),
            LeaseDeferredReason::Contention
        );
        assert_eq!(
            deferred_reason(
                registry
                    .acquire(&main, &a, LeaseMode::Mutation)
                    .expect("acquire")
            ),
            LeaseDeferredReason::Contention
        );
        assert!(
            registry
                .release(&main, &a, &mutation_a)
                .expect("release")
                .released
        );

        let reader_a_again = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect("acquire"),
        );
        assert_ne!(reader_a_again, reader_a);
        assert!(
            registry
                .release(&main, &a, &reader_a_again)
                .expect("release")
                .released
        );
    }

    #[test]
    fn lease_replies_and_inputs_match_contract_encoding() {
        let token = "11111111-1111-4111-8111-111111111111";
        assert_eq!(
            serde_json::to_value(LeaseReply::Acquired {
                lease_id: token.to_owned(),
            })
            .expect("serialize acquired"),
            json!({"kind": "acquired", "leaseId": token})
        );
        assert_eq!(
            serde_json::to_value(LeaseReply::Deferred {
                reason: LeaseDeferredReason::ReaderBusy,
            })
            .expect("serialize reader-busy"),
            json!({"kind": "deferred", "reason": "reader-busy"})
        );
        assert_eq!(
            serde_json::to_value(LeaseReply::Deferred {
                reason: LeaseDeferredReason::Contention,
            })
            .expect("serialize contention"),
            json!({"kind": "deferred", "reason": "contention"})
        );
        assert_eq!(
            serde_json::to_value(ReleaseReply { released: true }).expect("serialize release"),
            json!({"released": true})
        );
        assert_eq!(
            serde_json::to_value(ReleaseReply { released: false }).expect("serialize duplicate"),
            json!({"released": false})
        );

        let a = book('a');
        let acquire: AcquireLeaseInput = serde_json::from_value(json!({
            "bookId": a,
            "mode": "mutation",
        }))
        .expect("acquire input");
        assert_eq!(acquire.book_id, a);
        assert_eq!(acquire.mode, "mutation");

        let release: ReleaseLeaseInput = serde_json::from_value(json!({
            "bookId": a,
            "leaseId": token,
        }))
        .expect("release input");
        assert_eq!(release.book_id, a);
        assert_eq!(release.lease_id, token);
    }

    #[test]
    fn forged_wrong_book_wrong_window_wrong_mode_and_expired_tokens_are_invalid_request() {
        let registry = BookLeaseRegistry::new();
        let main = main_window();
        let secondary = second_window();
        let a = book('a');
        let b = book('b');
        let c = book('c');
        let d = book('d');

        let reader_a = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect("acquire"),
        );
        let forged = forged_from(&reader_a);

        assert_invalid(admit_error(registry.admit_mutation(&main, &a, &forged)));
        assert_invalid(admit_error(registry.admit_reader(&main, &b, FORGED_TOKEN)));
        assert_invalid(
            registry
                .release(&main, &b, FORGED_TOKEN)
                .expect_err("forged release"),
        );

        // A forged token fails without creating ownership or disturbing the live owner.
        let mutation_b = acquired_token(
            registry
                .acquire(&main, &b, LeaseMode::Mutation)
                .expect("acquire"),
        );
        assert_invalid(admit_error(registry.admit_reader(&main, &b, &reader_a)));
        assert_invalid(
            registry
                .release(&main, &b, &reader_a)
                .expect_err("wrong book release"),
        );
        registry
            .admit_reader(&main, &a, &reader_a)
            .expect("owner intact");
        assert_invalid(admit_error(registry.admit_reader(&main, &b, &mutation_b)));
        assert_invalid(admit_error(registry.admit_mutation(&main, &a, &reader_a)));
        assert_invalid(admit_error(registry.admit_reader(&main, &a, "NOT-A-UUID")));
        assert_invalid(admit_error(registry.admit_reader(&main, "bad", &reader_a)));

        assert_invalid(admit_error(
            registry.admit_reader(&secondary, &a, &reader_a),
        ));
        assert_invalid(
            registry
                .release(&secondary, &a, &reader_a)
                .expect_err("foreign release"),
        );
        registry
            .admit_reader(&main, &a, &reader_a)
            .expect("owner intact");

        let reader_c = acquired_token(
            registry
                .acquire(&main, &c, LeaseMode::Reader)
                .expect("acquire"),
        );
        assert!(
            registry
                .release(&main, &c, &reader_c)
                .expect("release")
                .released
        );
        assert_invalid(admit_error(registry.admit_reader(&main, &c, &reader_c)));
        assert_invalid(admit_error(registry.admit_mutation(&main, &c, &reader_c)));

        let reader_d = acquired_token(
            registry
                .acquire(&secondary, &d, LeaseMode::Reader)
                .expect("acquire"),
        );
        assert_eq!(registry.teardown_window(&secondary).expect("teardown"), 1);
        assert_invalid(admit_error(
            registry.admit_reader(&secondary, &d, &reader_d),
        ));
        assert_invalid(
            registry
                .release(&secondary, &d, &reader_d)
                .expect_err("expired release"),
        );

        assert_invalid(
            registry
                .acquire(&main, "short", LeaseMode::Reader)
                .expect_err("bad book"),
        );
        assert_invalid(
            registry
                .release(&main, &a, "not-a-uuid")
                .expect_err("bad token"),
        );
        assert_invalid(
            registry
                .release(&main, "bad", &reader_a)
                .expect_err("bad book release"),
        );
        assert_invalid(admit_error(registry.admit_reader(
            &main,
            &a,
            &reader_a.to_uppercase(),
        )));

        let e = book('e');
        assert_invalid(
            acquire_book_lease_for(
                &registry,
                &main,
                AcquireLeaseInput {
                    book_id: e.clone(),
                    mode: "owner".to_owned(),
                },
            )
            .expect_err("bad mode"),
        );
        let mutation_e = acquired_token(
            registry
                .acquire(&main, &e, LeaseMode::Mutation)
                .expect("acquire"),
        );
        assert_ne!(mutation_e, reader_a);
    }

    #[test]
    fn forged_renderer_token_never_creates_ownership() {
        let registry = BookLeaseRegistry::new();
        let main = main_window();
        let a = book('a');

        assert_invalid(admit_error(registry.admit_mutation(
            &main,
            &a,
            FORGED_TOKEN,
        )));
        assert_invalid(
            registry
                .release(&main, &a, FORGED_TOKEN)
                .expect_err("forged release"),
        );

        let input: AcquireLeaseInput = serde_json::from_value(json!({
            "bookId": a,
            "mode": "mutation",
            "leaseId": FORGED_TOKEN,
        }))
        .expect("acquire input");
        let token =
            acquired_token(acquire_book_lease_for(&registry, &main, input).expect("acquire"));
        assert!(is_uuid(&token));
        assert_ne!(token, FORGED_TOKEN);
        registry
            .admit_mutation(&main, &a, &token)
            .expect("native token owns");
    }

    #[test]
    fn trusted_window_boundary_rejects_untrusted_callers() {
        let main = main_window();
        assert!(main.is_trusted());
        assert_eq!(
            main,
            WindowId::from_parts("main", Some("tauri://localhost/#/reader"))
        );
        assert!(
            WindowId::from_parts("main", Some("http://tauri.localhost/index.html")).is_trusted()
        );
        for untrusted in [
            WindowId::from_parts("main", None),
            WindowId::from_parts("main", Some("not a url")),
            WindowId::from_parts("main", Some("file:///etc/passwd")),
            WindowId::from_parts("main", Some("https://example.invalid/app")),
            WindowId::from_parts("main", Some("https://tauri.localhost.evil.example/app")),
            WindowId::from_parts("publication", Some("tauri://localhost/index.html")),
            second_window(),
        ] {
            assert!(!untrusted.is_trusted(), "must reject {untrusted:?}");
        }
        let loopback = WindowId::from_parts("main", Some("http://localhost:1420/index.html"));
        assert_eq!(loopback.is_trusted(), cfg!(debug_assertions));

        let registry = BookLeaseRegistry::new();
        let a = book('a');
        let remote = WindowId::from_parts("main", Some("https://example.invalid/app"));
        let error = acquire_book_lease_for(
            &registry,
            &remote,
            AcquireLeaseInput {
                book_id: a.clone(),
                mode: "reader".to_owned(),
            },
        )
        .expect_err("untrusted acquire");
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);

        let token = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect("acquire"),
        );
        let error = release_book_lease_for(
            &registry,
            &remote,
            ReleaseLeaseInput {
                book_id: a.clone(),
                lease_id: token.clone(),
            },
        )
        .expect_err("untrusted release");
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);
        registry
            .admit_reader(&main, &a, &token)
            .expect("owner intact");
    }

    #[test]
    fn duplicate_release_does_not_release_a_newer_owner() {
        let registry = BookLeaseRegistry::new();
        let main = main_window();
        let secondary = second_window();
        let a = book('a');
        let b = book('b');

        let first = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect("acquire"),
        );
        assert!(
            registry
                .release(&main, &a, &first)
                .expect("release")
                .released
        );
        let second = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Mutation)
                .expect("acquire"),
        );
        assert_ne!(first, second);

        assert!(
            !registry
                .release(&main, &a, &first)
                .expect("duplicate")
                .released
        );
        registry
            .admit_mutation(&main, &a, &second)
            .expect("new owner intact");
        assert_invalid(
            registry
                .release(&main, &b, &first)
                .expect_err("wrong book duplicate"),
        );
        assert_invalid(
            registry
                .release(&secondary, &a, &first)
                .expect_err("foreign duplicate"),
        );
        registry
            .admit_mutation(&main, &a, &second)
            .expect("new owner intact");

        assert!(
            registry
                .release(&main, &a, &second)
                .expect("release")
                .released
        );
    }

    #[test]
    fn teardown_releases_only_window_owned_tokens() {
        let registry = BookLeaseRegistry::new();
        let main = main_window();
        let secondary = second_window();
        let a = book('a');
        let b = book('b');
        let c = book('c');

        let _reader_a = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect("acquire"),
        );
        let _mutation_b = acquired_token(
            registry
                .acquire(&main, &b, LeaseMode::Mutation)
                .expect("acquire"),
        );
        let reader_c = acquired_token(
            registry
                .acquire(&secondary, &c, LeaseMode::Reader)
                .expect("acquire"),
        );

        assert_eq!(registry.teardown_window(&main).expect("teardown"), 2);
        registry
            .admit_reader(&secondary, &c, &reader_c)
            .expect("other window token intact");
        let mutation_a = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Mutation)
                .expect("reacquire a"),
        );
        let reader_b = acquired_token(
            registry
                .acquire(&main, &b, LeaseMode::Reader)
                .expect("reacquire b"),
        );
        assert_eq!(
            deferred_reason(
                registry
                    .acquire(&secondary, &c, LeaseMode::Mutation)
                    .expect("acquire")
            ),
            LeaseDeferredReason::ReaderBusy
        );

        assert_eq!(
            registry
                .teardown_window(&secondary)
                .expect("teardown second"),
            1
        );
        assert_invalid(admit_error(
            registry.admit_reader(&secondary, &c, &reader_c),
        ));
        registry
            .admit_mutation(&main, &a, &mutation_a)
            .expect("main token a intact");
        registry
            .admit_reader(&main, &b, &reader_b)
            .expect("main token b intact");
        assert!(
            registry
                .release(&main, &a, &mutation_a)
                .expect("release")
                .released
        );
        assert!(
            registry
                .release(&main, &b, &reader_b)
                .expect("release")
                .released
        );
    }

    /// Run `work` on its own thread so a blocking registry fails the test
    /// instead of hanging it.
    fn spawned<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> mpsc::Receiver<T> {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let _ = tx.send(work());
        });
        rx
    }

    #[test]
    fn admitted_work_blocks_neither_the_registry_nor_competing_acquisitions() {
        let registry = Arc::new(BookLeaseRegistry::new());
        let main = main_window();
        let a = book('a');
        let token = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect("acquire"),
        );
        let admission = registry.admit_reader(&main, &a, &token).expect("admit");
        assert!(registry.state.try_lock().is_ok(), "mutex held across work");

        let competing = {
            let (registry, main, a) = (Arc::clone(&registry), main.clone(), a.clone());
            spawned(move || registry.acquire(&main, &a, LeaseMode::Mutation))
        };
        let reply = competing.recv_timeout(WAIT_BOUND).expect("never waits");
        assert_eq!(
            deferred_reason(reply.expect("acquire")),
            LeaseDeferredReason::ReaderBusy
        );
        drop(admission);
    }

    #[test]
    fn release_waits_for_admitted_work_before_freeing_the_book() {
        let registry = Arc::new(BookLeaseRegistry::new());
        let main = main_window();
        let a = book('a');
        let token = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect("acquire"),
        );
        let admission = registry.admit_reader(&main, &a, &token).expect("admit");

        let released = {
            let (registry, main) = (Arc::clone(&registry), main.clone());
            let (a, token) = (a.clone(), token.clone());
            spawned(move || registry.release(&main, &a, &token))
        };
        assert!(
            released.recv_timeout(SETTLE_PROBE).is_err(),
            "release completed before the admitted work settled"
        );

        drop(admission);
        let reply = released.recv_timeout(WAIT_BOUND).expect("release settles");
        assert!(reply.expect("release").released);
        let replacement = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Mutation)
                .expect("acquire"),
        );
        assert_ne!(replacement, token);
    }

    #[test]
    fn teardown_never_waits_and_frees_admitted_books_only_after_settlement() {
        let registry = Arc::new(BookLeaseRegistry::new());
        let main = main_window();
        let a = book('a');
        let b = book('b');
        let token_a = acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect("acquire"),
        );
        let token_b = acquired_token(
            registry
                .acquire(&main, &b, LeaseMode::Mutation)
                .expect("acquire"),
        );
        let admission = registry.admit_reader(&main, &a, &token_a).expect("admit");

        let torn_down = {
            let (registry, main) = (Arc::clone(&registry), main.clone());
            spawned(move || registry.teardown_window(&main))
        };
        let count = torn_down.recv_timeout(WAIT_BOUND).expect("never waits");
        assert_eq!(count.expect("teardown"), 2);

        // The idle book is free at once; the admitted one stays owned.
        acquired_token(
            registry
                .acquire(&main, &b, LeaseMode::Reader)
                .expect("acquire"),
        );
        assert_invalid(admit_error(registry.admit_mutation(&main, &b, &token_b)));
        assert_eq!(
            deferred_reason(
                registry
                    .acquire(&main, &a, LeaseMode::Mutation)
                    .expect("acquire")
            ),
            LeaseDeferredReason::ReaderBusy
        );
        assert_invalid(admit_error(registry.admit_reader(&main, &a, &token_a)));
        assert_invalid(
            registry
                .release(&main, &a, &token_a)
                .expect_err("revoked release"),
        );

        drop(admission);
        acquired_token(
            registry
                .acquire(&main, &a, LeaseMode::Mutation)
                .expect("acquire"),
        );
    }

    #[test]
    fn poisoned_registry_lock_maps_to_sanitized_storage_error() {
        let registry = Arc::new(BookLeaseRegistry::new());
        let main = main_window();
        let a = book('a');
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = registry.state.lock().expect("lock before poisoning");
            panic!("intentional poison for test");
        }));
        assert!(outcome.is_err());

        let expected_message = "The synchronization state could not be stored.";
        let errors = [
            registry
                .acquire(&main, &a, LeaseMode::Reader)
                .expect_err("acquire"),
            registry
                .release(&main, &a, FORGED_TOKEN)
                .expect_err("release"),
            admit_error(registry.admit_reader(&main, &a, FORGED_TOKEN)),
            admit_error(registry.admit_mutation(&main, &a, FORGED_TOKEN)),
            registry.teardown_window(&main).expect_err("teardown"),
        ];
        for error in errors {
            assert_eq!(error.code, SyncErrorCode::StorageError);
            assert_eq!(error.message, expected_message);
        }
    }

    #[test]
    fn is_owned_follows_acquire_release_and_never_creates_ownership() {
        let registry = BookLeaseRegistry::new();
        let id = book('a');
        assert!(!registry.is_owned(&id).unwrap());

        let token = acquired_token(
            registry
                .acquire(&main_window(), &id, LeaseMode::Reader)
                .unwrap(),
        );
        assert!(registry.is_owned(&id).unwrap());
        assert!(!registry.is_owned(&book('b')).unwrap());

        registry.release(&main_window(), &id, &token).unwrap();
        assert!(!registry.is_owned(&id).unwrap());
    }
}
