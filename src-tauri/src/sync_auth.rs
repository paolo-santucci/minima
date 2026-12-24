/* SPDX-License-Identifier: MPL-2.0 */

//! Dropbox authorization shell and host-independent core.
//!
//! [`core`] holds the portable half of the authorization-code flow: PKCE S256
//! generation, the authorization-URL and token-exchange builders, callback
//! parsing, single-use state and token-response parsing. It depends only on
//! portable crates, so it unit-tests in `cargo test --lib` on Linux without a
//! platform shell, listener, browser or host API.
//!
//! This module is the desktop shell around that core: a pre-bound
//! `127.0.0.1:53682` loopback listener, a single-pending-flow registry, the
//! external browser launch and cancellation. The mobile `minima://oauth`
//! adapter is compiled only for mobile targets; desktop registers no deep-link
//! scheme or plugin.
//!
//! It also owns the two native-only halves of the token lifecycle. The
//! [`TokenSender`] port carries one POST to the fixed
//! [`core::TOKEN_ENDPOINT`] with no client secret, HTTPS only, redirects
//! disabled, a [`core::MAX_TOKEN_REPLY`] reply bound and 10 s connect / 60 s
//! total timeouts. [`AccessTokenCache`] keeps the Dropbox access token in
//! native process memory only: it is never serialized, logged or persisted,
//! and a failed refresh leaves it empty.

pub(crate) mod core;

use crate::sync_auth::core::{
    exchange_form, parse_callback, parse_token_response, PendingFlow, TokenError, TokenResponse,
    MAX_TOKEN_REPLY, TOKEN_ENDPOINT,
};
use serde::Deserialize;
use std::fmt;
use std::future::Future;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// Fixed desktop callback address. The listener binds this exact endpoint so
/// the redirect constant in [`core`] and the server cannot drift apart.
pub(crate) const LOOPBACK_ADDR: &str = "127.0.0.1:53682";

/// Upper bound for one accepted callback request line, CRLF excluded.
const MAX_REQUEST_LINE: usize = 8 * 1024;

/// Upper bound for waiting for the browser callback after a successful bind.
pub(crate) const CALLBACK_TIMEOUT: Duration = Duration::from_secs(300);

/// Polling interval for the non-blocking accept/read loop. It bounds cancel
/// latency without busy-waiting for the whole callback timeout.
const WAIT_POLL: Duration = Duration::from_millis(10);

const ACCEPTED_BODY: &str = "Authorization received. You can close this tab.";
const REJECTED_BODY: &str = "The authorization callback was rejected.";

/// Monotonic time source for the callback deadline.
///
/// Production wiring passes [`SystemClock`]. Tests pass a manual clock so a
/// 300 s timeout is exercised without sleeping.
pub(crate) trait MonotonicClock: Send + Sync {
    /// Current monotonic instant.
    fn now(&self) -> Instant;
}

/// Production [`MonotonicClock`] backed by [`Instant::now`].
pub(crate) struct SystemClock;

impl MonotonicClock for SystemClock {
    fn now(&self) -> Instant {
        Instant::now()
    }
}

/// Connect timeout for the token endpoint.
const TOKEN_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Total budget for one token-endpoint request and its reply.
const TOKEN_BUDGET: Duration = Duration::from_secs(60);

/// Bounded reply produced by a [`TokenSender`].
///
/// The body may contain a token, so it is deliberately redacted from `Debug`.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct TokenReply {
    status: u16,
    body: Vec<u8>,
}

impl fmt::Debug for TokenReply {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("TokenReply")
            .field("status", &self.status)
            .field("body", &"<redacted>")
            .finish()
    }
}

/// Bounded transport for the fixed token endpoint.
///
/// This is deliberately narrower than the provider transport in
/// [`crate::sync_http`]: an implementation sends exactly one POST to the given
/// endpoint with the given form body, never follows a redirect, never bounds
/// less than [`MAX_TOKEN_REPLY`] bytes, and maps a connection, TLS, timeout or
/// reply-read failure to [`ExchangeError::Transport`]. It never adds a client
/// secret or any other parameter.
pub(crate) trait TokenSender {
    fn post(
        &self,
        endpoint: &str,
        form: String,
    ) -> impl Future<Output = Result<TokenReply, ExchangeError>> + Send;
}

/// Sanitized outcome of a token-endpoint call. No variant carries reply text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ExchangeError {
    /// 400/401/403 on refresh, 401/403 on exchange, or a missing token.
    ReauthorizationRequired,
    /// The endpoint answered with a redirect status.
    Redirected,
    /// The endpoint URL was not HTTPS; nothing was sent.
    NonHttpsEndpoint,
    /// The reply body exceeded [`MAX_TOKEN_REPLY`].
    ReplyTooLarge,
    /// The reply was not the expected JSON object.
    Malformed,
    /// The endpoint answered with an unexpected status.
    UnexpectedStatus,
    /// Connection, TLS, timeout or reply-read failure before a status existed.
    Transport,
}

impl From<TokenError> for ExchangeError {
    fn from(error: TokenError) -> Self {
        match error {
            TokenError::ReauthorizationRequired => Self::ReauthorizationRequired,
            TokenError::Redirected => Self::Redirected,
            TokenError::NonHttpsEndpoint => Self::NonHttpsEndpoint,
            TokenError::ReplyTooLarge => Self::ReplyTooLarge,
            TokenError::Malformed => Self::Malformed,
            TokenError::UnexpectedStatus => Self::UnexpectedStatus,
        }
    }
}

/// Production token-endpoint sender.
///
/// One `reqwest` client with redirects disabled, HTTPS only, a 10 s connect
/// timeout, a 60 s total budget and a [`MAX_TOKEN_REPLY`] body bound. It holds
/// no credential or token and keeps nothing across requests.
pub(crate) struct NativeTokenSender {
    client: reqwest::Client,
}

impl NativeTokenSender {
    /// Build the bounded client.
    ///
    /// No network I/O happens here; the client is constructed once and reused
    /// for the exchange and every later refresh.
    ///
    /// # Errors
    ///
    /// Returns [`ExchangeError::Transport`] when the HTTP client cannot be
    /// constructed.
    pub(crate) fn new() -> Result<Self, ExchangeError> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(TOKEN_CONNECT_TIMEOUT)
            .timeout(TOKEN_BUDGET)
            .https_only(true)
            .build()
            .map_err(|_| ExchangeError::Transport)?;
        Ok(Self { client })
    }
}

impl fmt::Debug for NativeTokenSender {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("NativeTokenSender(<redacted>)")
    }
}

impl TokenSender for NativeTokenSender {
    async fn post(&self, endpoint: &str, form: String) -> Result<TokenReply, ExchangeError> {
        let mut response = self
            .client
            .post(endpoint)
            .header(
                reqwest::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded",
            )
            .body(form)
            .send()
            .await
            .map_err(|_| ExchangeError::Transport)?;
        let status = response.status().as_u16();
        if response
            .content_length()
            .is_some_and(|length| length > MAX_TOKEN_REPLY as u64)
        {
            return Err(ExchangeError::ReplyTooLarge);
        }

        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| ExchangeError::Transport)?
        {
            if chunk.len() > MAX_TOKEN_REPLY.saturating_sub(body.len()) {
                return Err(ExchangeError::ReplyTooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        Ok(TokenReply { status, body })
    }
}

/// POST one form body to a token endpoint after enforcing HTTPS.
///
/// Kept separate from [`exchange`] so the shared guard also covers the refresh
/// grant and is testable with a deliberately non-HTTPS endpoint.
async fn post_token_form<S: TokenSender + Sync>(
    sender: &S,
    endpoint: &str,
    form: String,
) -> Result<TokenReply, ExchangeError> {
    if !endpoint.starts_with("https://") {
        return Err(ExchangeError::NonHttpsEndpoint);
    }
    sender.post(endpoint, form).await
}

/// Exchange one authorization code for a token pair.
///
/// Exactly one POST goes to the fixed [`TOKEN_ENDPOINT`] with the code, the
/// pending code verifier and the shared redirect URI from
/// [`core::exchange_form`]; no client secret is sent. The reply is parsed by
/// [`parse_token_response`], so 401/403 map to
/// [`ExchangeError::ReauthorizationRequired`], redirects, oversized and
/// malformed replies map to their sanitized variants, and no reply text is
/// returned.
///
/// # Errors
///
/// Returns the bounded [`ExchangeError`] for a rejected reply, a non-HTTPS
/// endpoint or a transport failure.
pub(crate) async fn exchange<S: TokenSender + Sync>(
    sender: &S,
    app_key: &str,
    code: &str,
    verifier: &str,
) -> Result<TokenResponse, ExchangeError> {
    let form = exchange_form(app_key, code, verifier);
    let reply = post_token_form(sender, TOKEN_ENDPOINT, form).await?;
    parse_token_response(reply.status, TOKEN_ENDPOINT, &reply.body).map_err(ExchangeError::from)
}

/// Access token and lifetime obtained from a refresh grant.
///
/// Never `Debug`; the fields leave the type only into the cache or one caller.
struct RefreshedAccessToken {
    access_token: String,
    expires_in: Option<u64>,
}

/// A refresh grant reply. Dropbox omits the refresh token because the stored
/// one is not rotated.
#[derive(Deserialize)]
struct RawRefreshedAccessToken {
    access_token: Option<String>,
    expires_in: Option<u64>,
}

/// Refresh the access token from the stored refresh token.
async fn refresh<S: TokenSender + Sync>(
    sender: &S,
    app_key: &str,
    refresh_token: &str,
) -> Result<RefreshedAccessToken, ExchangeError> {
    let form = refresh_form(app_key, refresh_token);
    let reply = post_token_form(sender, TOKEN_ENDPOINT, form).await?;
    parse_refresh_response(reply.status, &reply.body)
}

/// Build the `application/x-www-form-urlencoded` refresh-grant body.
///
/// It carries the stored refresh token and the public app key only; no client
/// secret exists on any path.
fn refresh_form(app_key: &str, refresh_token: &str) -> String {
    format!(
        "grant_type=refresh_token&refresh_token={}&client_id={}",
        form_encode(refresh_token),
        form_encode(app_key)
    )
}

/// Percent-encode one form value.
///
/// Mirrors the private encoder in [`core`] (unreserved bytes plus `:` and `/`
/// stay literal) because that helper is not exported and this task may not
/// change the core module.
fn form_encode(value: &str) -> String {
    const HEX_UPPER: &[u8; 16] = b"0123456789ABCDEF";
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b':' | b'/' => {
                encoded.push(char::from(byte));
            }
            _ => {
                encoded.push('%');
                encoded.push(char::from(HEX_UPPER[usize::from(byte >> 4)]));
                encoded.push(char::from(HEX_UPPER[usize::from(byte & 0x0f)]));
            }
        }
    }
    encoded
}

/// Parse one bounded refresh-grant reply.
///
/// A 400 answer means the refresh token was revoked or is invalid, which
/// requires a new authorization; 401/403 are already mapped by
/// [`parse_token_response`]. A 2xx reply without `refresh_token` is the normal
/// Dropbox refresh shape, so the shared parser's missing-refresh rejection is
/// reinterpreted for that one branch and a missing access token still fails.
fn parse_refresh_response(status: u16, body: &[u8]) -> Result<RefreshedAccessToken, ExchangeError> {
    if status == 400 {
        return Err(ExchangeError::ReauthorizationRequired);
    }
    match parse_token_response(status, TOKEN_ENDPOINT, body) {
        Ok(response) => Ok(RefreshedAccessToken {
            access_token: response.access_token().to_owned(),
            expires_in: response.expires_in(),
        }),
        Err(TokenError::ReauthorizationRequired) if (200..=299).contains(&status) => {
            let raw: RawRefreshedAccessToken =
                serde_json::from_slice(body).map_err(|_| ExchangeError::Malformed)?;
            let access_token = raw
                .access_token
                .filter(|value| !value.is_empty())
                .ok_or(ExchangeError::ReauthorizationRequired)?;
            Ok(RefreshedAccessToken {
                access_token,
                expires_in: raw.expires_in,
            })
        }
        Err(error) => Err(ExchangeError::from(error)),
    }
}

/// In-memory Dropbox access-token cache with an injected clock.
///
/// The token lives in native process memory only. The cache has no
/// serialization, file, SQLite or IPC path, and [`fmt::Debug`] is redacted. A
/// live token is reused; an absent or expired token is refreshed exactly once
/// per call from the stored refresh token.
///
/// Every mutation is keyed by the durable native grant id. [`Self::access_token`]
/// receives the grant the request gate resolved from the provider row; a
/// refreshed token is committed, and a failed refresh clears the slot, only
/// while that grant still owns the slot. [`Self::store`] installs a token only
/// when it cannot displace a different grant, while [`Self::seed`] is reserved
/// for a lifecycle that revalidated the grant under the provider lock. A
/// refresh or completion started under grant A can therefore neither seed nor
/// clear the slot installed for grant B (FR-31, EC-17).
///
/// The mutex guards the grant key and slot together and is never held across an
/// `.await`. Two concurrent resolutions for the same grant can each refresh;
/// the last accepted result wins and both callers receive a token.
pub(crate) struct AccessTokenCache {
    clock: Arc<dyn MonotonicClock>,
    state: Mutex<CacheState>,
}

struct CacheState {
    /// The native grant whose token is cached. A token is returned only for
    /// this exact grant id, never for a process-local epoch.
    grant: Option<String>,
    /// Monotonic invalidation token for in-flight refreshes. It is not the
    /// grant association; it only ensures a refresh captured before a
    /// clear/replacement cannot commit afterwards.
    generation: u64,
    entry: Option<CachedAccessToken>,
}

struct CachedAccessToken {
    token: String,
    expires_at: Instant,
}

impl AccessTokenCache {
    /// Build an empty cache with an explicit clock.
    pub(crate) fn new(clock: Arc<dyn MonotonicClock>) -> Self {
        Self {
            clock,
            state: Mutex::new(CacheState {
                grant: None,
                generation: 0,
                entry: None,
            }),
        }
    }

    /// Cache a token produced by a completed authorization-code exchange.
    ///
    /// The token is attached to `grant`. This guarded form installs only when
    /// the slot is empty or already belongs to that same grant, so a late
    /// lifecycle completion cannot displace a different, newer grant.
    pub(crate) fn store(&self, grant: &str, response: &TokenResponse) {
        self.install(
            grant,
            response.access_token().to_owned(),
            response.expires_in(),
            false,
        );
    }

    /// Install a token for a grant whose native ownership was revalidated
    /// atomically by the caller (under the provider-store lock).
    ///
    /// This is the only path that may replace a different grant's slot; the
    /// caller must not call it from a stale lifecycle.
    pub(crate) fn seed(&self, grant: &str, response: &TokenResponse) {
        self.install(
            grant,
            response.access_token().to_owned(),
            response.expires_in(),
            true,
        );
    }

    /// Return a live access token for `grant`, refreshing once when absent or
    /// expired.
    ///
    /// Only a slot belonging to exactly `grant` is read or committed. A late
    /// success or failure for a replaced grant therefore cannot seed or clear
    /// the replacement's entry.
    ///
    /// # Errors
    ///
    /// Returns [`ExchangeError::ReauthorizationRequired`] when the refresh
    /// grant answers 400/401/403 and the other bounded [`ExchangeError`]
    /// variants for redirects, oversized or malformed replies and transport
    /// failures. The slot is cleared after a failure only when it belongs to
    /// `grant`.
    pub(crate) async fn access_token<S: TokenSender + Sync>(
        &self,
        grant: &str,
        sender: &S,
        app_key: &str,
        refresh_token: &str,
    ) -> Result<String, ExchangeError> {
        let generation = {
            let state = self.lock();
            if state.grant.as_deref() == Some(grant) {
                if let Some(entry) = state.entry.as_ref() {
                    if entry.expires_at > self.clock.now() {
                        return Ok(entry.token.clone());
                    }
                }
            }
            state.generation
        };
        let refreshed = match refresh(sender, app_key, refresh_token).await {
            Ok(refreshed) => refreshed,
            Err(error) => {
                self.clear_slot(grant, generation);
                return Err(error);
            }
        };
        self.commit(grant, &refreshed, generation);
        Ok(refreshed.access_token)
    }

    /// Retire one grant's cached token.
    ///
    /// A stale disconnect or reauthorization clears only the grant it owned;
    /// a replacement grant's cached entry is untouched. The generation bump
    /// also rejects a refresh captured before the retirement.
    pub(crate) fn clear(&self, grant: &str) {
        let mut state = self.lock();
        state.generation = state.generation.wrapping_add(1);
        if state.grant.as_deref() == Some(grant) {
            state.grant = None;
            state.entry = None;
        }
    }

    /// Test-only view of the live token cached for a grant.
    #[cfg(test)]
    pub(crate) fn cached_token(&self, grant: &str) -> Option<String> {
        self.live_token(grant)
    }

    /// Lock the grant key and slot together so check-and-mutate is one critical
    /// section. The guard never crosses an `await`.
    fn lock(&self) -> MutexGuard<'_, CacheState> {
        match self.state.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// Clone the cached token only for the matching grant and while it is live.
    fn live_token(&self, grant: &str) -> Option<String> {
        let state = self.lock();
        if state.grant.as_deref() != Some(grant) {
            return None;
        }
        let entry = state.entry.as_ref()?;
        (entry.expires_at > self.clock.now()).then(|| entry.token.clone())
    }

    /// Install a token under `grant`.
    ///
    /// `replace` is true only for an atomically revalidated adoption; the
    /// guarded form refuses to displace a different grant.
    fn install(&self, grant: &str, access_token: String, expires_in: Option<u64>, replace: bool) {
        let expires_at = self.expiry(expires_in);
        let mut state = self.lock();
        if !replace
            && state
                .grant
                .as_deref()
                .is_some_and(|current| current != grant)
        {
            return;
        }
        state.generation = state.generation.wrapping_add(1);
        match expires_at {
            Some(expires_at) => {
                state.grant = Some(grant.to_owned());
                state.entry = Some(CachedAccessToken {
                    token: access_token,
                    expires_at,
                });
            }
            None => {
                // Without a reported lifetime the token cannot be reused safely;
                // drop only this grant's slot.
                if state.grant.as_deref() == Some(grant) {
                    state.grant = None;
                    state.entry = None;
                }
            }
        }
    }

    /// Store a refreshed token only while the requesting grant still owns the
    /// slot and no retirement/replacement invalidated the resolution.
    fn commit(&self, grant: &str, refreshed: &RefreshedAccessToken, generation: u64) {
        let expires_at = self.expiry(refreshed.expires_in);
        let mut state = self.lock();
        if state.generation != generation {
            return;
        }
        match expires_at {
            Some(expires_at) => {
                state.grant = Some(grant.to_owned());
                state.entry = Some(CachedAccessToken {
                    token: refreshed.access_token.clone(),
                    expires_at,
                });
            }
            None => {
                if state.grant.as_deref() == Some(grant) || state.grant.is_none() {
                    state.entry = None;
                }
            }
        }
    }

    /// Drop the slot after a failed refresh, but only for its own grant and
    /// only while the captured resolution is still current.
    fn clear_slot(&self, grant: &str, generation: u64) {
        let mut state = self.lock();
        if state.generation != generation {
            return;
        }
        if state.grant.as_deref() == Some(grant) || state.grant.is_none() {
            state.entry = None;
        }
    }

    /// Convert a reported lifetime into an absolute expiry on the cache clock.
    fn expiry(&self, expires_in: Option<u64>) -> Option<Instant> {
        expires_in.and_then(|seconds| self.clock.now().checked_add(Duration::from_secs(seconds)))
    }
}

impl fmt::Debug for AccessTokenCache {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("AccessTokenCache(<redacted>)")
    }
}

/// Why a flow could not start. No variant carries a token or a verifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BeginError {
    /// One flow is already pending, for either provider kind.
    AuthorizationInProgress,
    /// `127.0.0.1:53682` could not be bound; the browser was not opened.
    PortUnavailable,
    /// The browser launcher returned an error after the bind succeeded.
    LaunchFailed,
    /// The operating system entropy source failed while generating PKCE.
    Entropy,
}

/// Result of one completed authorization attempt.
///
/// `Completed` holds whatever the injected exchanger returned. That value is
/// deliberately redacted from `Debug`, so even an accidental log line cannot
/// print a token produced by the exchange. `Denied`, `Cancelled` and `TimedOut`
/// are the sanitized terminal outcomes for the remaining paths.
#[derive(PartialEq, Eq)]
pub(crate) enum AuthOutcome<R> {
    /// The callback matched the pending state and the exchanger ran once.
    Completed(R),
    /// The callback was rejected, wrong, duplicated or the provider denied it.
    Denied,
    /// An explicit cancel resolved the pending invocation.
    Cancelled,
    /// No callback arrived within [`CALLBACK_TIMEOUT`].
    TimedOut,
}

impl<R> fmt::Debug for AuthOutcome<R> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Completed(_) => formatter.write_str("Completed(<redacted>)"),
            Self::Denied => formatter.write_str("Denied"),
            Self::Cancelled => formatter.write_str("Cancelled"),
            Self::TimedOut => formatter.write_str("TimedOut"),
        }
    }
}

/// Single-pending-flow registry shared by every connect action.
///
/// The registry is provider-kind agnostic on purpose: at most one authorization
/// may be pending across Dropbox and WebDAV, which is stronger than the
/// per-kind rule and matches EC-09. The lock protects only this slot; it is
/// never held across the browser launch, the accept loop or the exchange.
pub(crate) struct FlowRegistry {
    clock: Arc<dyn MonotonicClock>,
    pending: Mutex<Option<Registration>>,
}

struct Registration {
    cancel: Arc<AtomicBool>,
}

impl Default for FlowRegistry {
    /// Registry backed by the production [`SystemClock`].
    ///
    /// Explicit construction with [`FlowRegistry::new`] stays available so
    /// tests can inject a manual clock; production wiring can use this default.
    fn default() -> Self {
        Self::new(Arc::new(SystemClock))
    }
}

impl FlowRegistry {
    /// Build a registry with an explicit clock.
    pub(crate) fn new(clock: Arc<dyn MonotonicClock>) -> Self {
        Self {
            clock,
            pending: Mutex::new(None),
        }
    }

    /// Take the single pending-flow slot and bind the loopback listener,
    /// without opening the browser.
    ///
    /// Reserving first is what makes the gate (EC-09) precede the caller's
    /// other setup work, while [`PendingAuthorization::launch`] lets the caller
    /// open the browser only once that work succeeded. The returned handle owns
    /// the listener, the pending verifier and the registration; dropping it
    /// without calling [`PendingAuthorization::wait`] still releases all three.
    ///
    /// # Errors
    ///
    /// Returns [`BeginError::AuthorizationInProgress`] when a flow is already
    /// pending, [`BeginError::PortUnavailable`] when the fixed port cannot be
    /// bound and [`BeginError::Entropy`] when PKCE generation fails.
    pub(crate) fn reserve(
        self: &Arc<Self>,
        app_key: &str,
    ) -> Result<PendingAuthorization, BeginError> {
        let mut slot = match self.pending.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if slot.is_some() {
            return Err(BeginError::AuthorizationInProgress);
        }

        let listener = TcpListener::bind(LOOPBACK_ADDR).map_err(|_| BeginError::PortUnavailable)?;
        listener
            .set_nonblocking(true)
            .map_err(|_| BeginError::PortUnavailable)?;
        let pkce = core::pkce().map_err(|_| BeginError::Entropy)?;
        let flow = PendingFlow::begin(pkce);
        let url = flow.authorization_url(app_key);
        let cancel = Arc::new(AtomicBool::new(false));
        *slot = Some(Registration {
            cancel: Arc::clone(&cancel),
        });
        // The slot lock is not held past the registration: a launcher may call
        // back into the registry (for example an injected test launcher
        // delivering the callback).
        drop(slot);

        Ok(PendingAuthorization {
            registry: Arc::clone(self),
            listener,
            flow,
            url,
            cancel,
            start: self.clock.now(),
            clock: Arc::clone(&self.clock),
        })
    }

    /// Whether one authorization is currently pending.
    ///
    /// WebDAV connect uses this gate even though it does not open a browser, so
    /// a second connect of either kind is rejected with the same code.
    pub(crate) fn is_pending(&self) -> bool {
        match self.pending.lock() {
            Ok(guard) => guard.is_some(),
            Err(poisoned) => poisoned.into_inner().is_some(),
        }
    }

    /// Resolve the pending flow as cancelled.
    ///
    /// Returns `true` when a flow was pending and the cancel flag was set; the
    /// waiting invocation observes it, closes the listener and drops the
    /// verifier. Returns `false` and performs no I/O when nothing is pending.
    pub(crate) fn cancel(&self) -> bool {
        let guard = match self.pending.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        match guard.as_ref() {
            Some(registration) => {
                registration.cancel.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        }
    }

    /// Clear the slot when `cancel` still identifies the registered flow.
    ///
    /// A newer flow may have replaced the slot after a cancel; the identity
    /// check prevents an old handle from clearing it.
    fn finish(&self, cancel: &Arc<AtomicBool>) {
        let mut slot = match self.pending.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if slot
            .as_ref()
            .is_some_and(|registration| Arc::ptr_eq(&registration.cancel, cancel))
        {
            *slot = None;
        }
    }
}

/// One bound loopback flow waiting for its browser callback.
///
/// The type owns the listener, the single-use pending verifier and the
/// registry slot. Every exit path (success, denial, cancel, timeout, a dropped
/// handle or a launcher failure) releases all three before the value is gone.
pub(crate) struct PendingAuthorization {
    registry: Arc<FlowRegistry>,
    listener: TcpListener,
    flow: PendingFlow,
    url: String,
    cancel: Arc<AtomicBool>,
    start: Instant,
    clock: Arc<dyn MonotonicClock>,
}

impl PendingAuthorization {
    /// Open the authorization URL once through `launch`.
    ///
    /// The listener is already live, so a callback cannot outrun the server.
    /// No registry lock is held while `launch` runs. On failure the handle
    /// stays owned by the caller, which drops it to release the slot, the
    /// listener and the verifier.
    ///
    /// # Errors
    ///
    /// Returns [`BeginError::LaunchFailed`] when the launcher fails.
    pub(crate) fn launch(
        &self,
        launch: impl FnOnce(&str) -> Result<(), ()>,
    ) -> Result<(), BeginError> {
        launch(&self.url).map_err(|()| BeginError::LaunchFailed)
    }

    /// Wait for at most one callback and run `exchange` at most once.
    ///
    /// On a matching callback the verifier is consumed from the pending flow
    /// and moved into `exchange`; the shell keeps no copy afterwards. A second
    /// connection is never parsed, so a duplicated callback cannot cause a
    /// second exchange. The listener and the registry slot are released before
    /// this method returns.
    pub(crate) fn wait<R>(mut self, exchange: impl FnOnce(&str, String) -> R) -> AuthOutcome<R> {
        let outcome = self.wait_inner(exchange);
        self.registry.finish(&self.cancel);
        outcome
    }

    fn wait_inner<R>(&mut self, exchange: impl FnOnce(&str, String) -> R) -> AuthOutcome<R> {
        let stream = match self.accept_one() {
            Ok(stream) => stream,
            Err(stop) => return stop.into_outcome(),
        };
        self.complete(stream, exchange)
    }

    /// Accept exactly one connection, honouring cancel and the deadline.
    fn accept_one(&mut self) -> Result<TcpStream, Stop> {
        loop {
            if self.cancel.load(Ordering::SeqCst) {
                return Err(Stop::Cancelled);
            }
            if self.clock.now().saturating_duration_since(self.start) >= CALLBACK_TIMEOUT {
                return Err(Stop::TimedOut);
            }
            match self.listener.accept() {
                Ok((stream, _)) => return Ok(stream),
                Err(error) if error.kind() == ErrorKind::WouldBlock => thread::sleep(WAIT_POLL),
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(_) => return Err(Stop::Denied),
            }
        }
    }

    fn complete<R>(
        &mut self,
        mut stream: TcpStream,
        exchange: impl FnOnce(&str, String) -> R,
    ) -> AuthOutcome<R> {
        if stream.set_nonblocking(true).is_err() {
            return AuthOutcome::Denied;
        }
        let target = match self.read_request_line(&mut stream) {
            Ok(target) => target,
            Err(stop) => return stop.into_outcome(),
        };
        let callback = match parse_callback(&target, false) {
            Ok(callback) => callback,
            Err(_) => {
                respond(&mut stream, "400 Bad Request", REJECTED_BODY);
                return AuthOutcome::Denied;
            }
        };
        let verifier = match self.flow.consume(callback.state()) {
            Some(verifier) => verifier,
            None => {
                respond(&mut stream, "400 Bad Request", REJECTED_BODY);
                return AuthOutcome::Denied;
            }
        };
        respond(&mut stream, "200 OK", ACCEPTED_BODY);
        AuthOutcome::Completed(exchange(callback.code(), verifier))
    }

    /// Read at most one request line, bounded by [`MAX_REQUEST_LINE`].
    ///
    /// The stream is non-blocking and every iteration re-checks cancel and the
    /// deadline, so a silent or slow client cannot pin the flow past the bound.
    fn read_request_line(&self, stream: &mut TcpStream) -> Result<String, Stop> {
        let mut line = Vec::with_capacity(256);
        let mut chunk = [0u8; 1024];
        loop {
            if self.cancel.load(Ordering::SeqCst) {
                return Err(Stop::Cancelled);
            }
            if self.clock.now().saturating_duration_since(self.start) >= CALLBACK_TIMEOUT {
                return Err(Stop::TimedOut);
            }
            match stream.read(&mut chunk) {
                Ok(0) => return Err(Stop::Denied),
                Ok(read) => {
                    if let Some(end) = chunk[..read].iter().position(|byte| *byte == b'\n') {
                        line.extend_from_slice(&chunk[..end]);
                        return finish_request_line(line);
                    }
                    line.extend_from_slice(&chunk[..read]);
                    if line.len() > MAX_REQUEST_LINE {
                        return Err(Stop::Denied);
                    }
                }
                Err(error) if error.kind() == ErrorKind::WouldBlock => thread::sleep(WAIT_POLL),
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(_) => return Err(Stop::Denied),
            }
        }
    }
}

impl Drop for PendingAuthorization {
    fn drop(&mut self) {
        self.registry.finish(&self.cancel);
    }
}

/// Internal terminal reason while waiting; mapped to [`AuthOutcome`].
enum Stop {
    Denied,
    Cancelled,
    TimedOut,
}

impl Stop {
    fn into_outcome<R>(self) -> AuthOutcome<R> {
        match self {
            Self::Denied => AuthOutcome::Denied,
            Self::Cancelled => AuthOutcome::Cancelled,
            Self::TimedOut => AuthOutcome::TimedOut,
        }
    }
}

/// Accept only a well-formed `GET <target> HTTP/x` request line.
fn finish_request_line(mut line: Vec<u8>) -> Result<String, Stop> {
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    if line.len() > MAX_REQUEST_LINE {
        return Err(Stop::Denied);
    }
    let line = String::from_utf8(line).map_err(|_| Stop::Denied)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().ok_or(Stop::Denied)?;
    let target = parts.next().ok_or(Stop::Denied)?;
    if method != "GET" || !target.starts_with('/') || parts.next().is_none() {
        return Err(Stop::Denied);
    }
    Ok(target.to_string())
}

/// Write one small, constant response and close the connection.
///
/// Errors are ignored: the browser may have closed first and the outcome must
/// not depend on it. The bodies are native constants and never echo a callback
/// value, code or verifier.
fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

/// Mobile `minima://oauth` callback adapter.
///
/// Authored for the mobile shell and compiled only for Android and iOS; desktop
/// builds register no deep-link scheme, plugin or handler. Mobile platform
/// wiring (plist, manifest, idempotent merge) is a separate task, so this module
/// is recorded as authored-not-compiled in the desktop workspace.
#[cfg(any(target_os = "android", target_os = "ios"))]
pub(crate) mod mobile {
    use super::core::{parse_callback, CallbackError, CallbackParams, CALLBACK_PATH, REDIRECT_URI};

    /// Parse one `minima://oauth?...` URL delivered by the operating system.
    ///
    /// The custom scheme and host are stripped and the shared `/callback`
    /// target is rebuilt, so mobile and desktop accept exactly the same
    /// code/state and error rules.
    ///
    /// # Errors
    ///
    /// Returns the same [`CallbackError`] variants as [`parse_callback`] for a
    /// wrong scheme, host, path, query or provider error.
    pub(crate) fn parse_deep_link(url: &str) -> Result<CallbackParams, CallbackError> {
        let query = match url.strip_prefix(REDIRECT_URI) {
            Some("") => "",
            Some(rest) => rest.strip_prefix('?').ok_or(CallbackError::WrongPath)?,
            None => return Err(CallbackError::WrongPath),
        };
        let target = if query.is_empty() {
            CALLBACK_PATH.to_string()
        } else {
            format!("{CALLBACK_PATH}?{query}")
        };
        parse_callback(&target, false)
    }
}

#[cfg(test)]
mod tests {
    use super::core::{
        exchange_form, parse_token_response, MAX_TOKEN_REPLY, REDIRECT_URI, TOKEN_ENDPOINT,
    };
    use super::{
        exchange, post_token_form, AccessTokenCache, AuthOutcome, BeginError, ExchangeError,
        FlowRegistry, MonotonicClock, NativeTokenSender, TokenReply, TokenSender, CALLBACK_TIMEOUT,
        LOOPBACK_ADDR, TOKEN_BUDGET, TOKEN_CONNECT_TIMEOUT,
    };
    use std::collections::VecDeque;
    use std::future::Future;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex, MutexGuard};
    use std::thread;
    use std::time::{Duration, Instant};
    use tauri::async_runtime::block_on;

    const APP_KEY: &str = "test-app-key";

    /// The listener is fixed to 53682, so tests that bind it must not overlap.
    static PORT_LOCK: Mutex<()> = Mutex::new(());

    fn port_guard() -> MutexGuard<'static, ()> {
        match PORT_LOCK.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// Deterministic clock whose offset the test advances explicitly.
    #[derive(Default)]
    struct ManualClock {
        offset_ms: AtomicU64,
    }

    impl ManualClock {
        fn advance(&self, amount: Duration) {
            self.offset_ms
                .fetch_add(amount.as_millis() as u64, Ordering::SeqCst);
        }
    }

    impl MonotonicClock for ManualClock {
        fn now(&self) -> Instant {
            Instant::now() + Duration::from_millis(self.offset_ms.load(Ordering::SeqCst))
        }
    }

    fn flow_registry(clock: Arc<ManualClock>) -> Arc<FlowRegistry> {
        Arc::new(FlowRegistry::new(clock))
    }

    /// Reserve then launch in one step, the shape these listener tests drive.
    trait BeginAndLaunch {
        fn begin(
            &self,
            app_key: &str,
            launch: impl FnOnce(&str) -> Result<(), ()>,
        ) -> Result<super::PendingAuthorization, BeginError>;
    }

    impl BeginAndLaunch for Arc<FlowRegistry> {
        fn begin(
            &self,
            app_key: &str,
            launch: impl FnOnce(&str) -> Result<(), ()>,
        ) -> Result<super::PendingAuthorization, BeginError> {
            let pending = self.reserve(app_key)?;
            pending.launch(launch)?;
            Ok(pending)
        }
    }

    fn authorization_state(url: &str) -> String {
        url.split_once("state=")
            .expect("authorization URL carries state")
            .1
            .to_string()
    }

    fn callback_request(code: &str, state: &str) -> String {
        format!("GET /callback?code={code}&state={state} HTTP/1.1\r\nHost: 127.0.0.1:53682\r\n\r\n")
    }

    /// Open one loopback connection, write the request and close the client.
    fn deliver_raw(request: &str) -> Result<(), ()> {
        let mut stream = TcpStream::connect(LOOPBACK_ADDR).map_err(|_| ())?;
        stream.write_all(request.as_bytes()).map_err(|_| ())?;
        Ok(())
    }

    fn deliver(url: &str, code: &str) -> Result<(), ()> {
        deliver_raw(&callback_request(code, &authorization_state(url)))
    }

    #[test]
    fn bind_precedes_launch_and_failure_skips_the_browser() {
        let _port = port_guard();

        // Occupied port: the bind fails before any launch.
        let occupied = TcpListener::bind(LOOPBACK_ADDR).unwrap();
        let launches = Arc::new(AtomicUsize::new(0));
        let registry = flow_registry(Arc::new(ManualClock::default()));
        let counter = Arc::clone(&launches);
        let failed = registry.begin(APP_KEY, move |_| {
            counter.fetch_add(1, Ordering::SeqCst);
            Ok(())
        });
        assert!(matches!(failed, Err(BeginError::PortUnavailable)));
        assert_eq!(launches.load(Ordering::SeqCst), 0);
        drop(occupied);

        // Free port: exactly one launch, and the listener is already live.
        let connected = Arc::new(AtomicBool::new(false));
        let launcher_connected = Arc::clone(&connected);
        let counter = Arc::clone(&launches);
        let registry = flow_registry(Arc::new(ManualClock::default()));
        let flow = registry
            .begin(APP_KEY, move |url| {
                let mut stream = TcpStream::connect(LOOPBACK_ADDR).map_err(|_| ())?;
                launcher_connected.store(true, Ordering::SeqCst);
                counter.fetch_add(1, Ordering::SeqCst);
                let state = authorization_state(url);
                stream
                    .write_all(callback_request("accepted", &state).as_bytes())
                    .map_err(|_| ())
            })
            .unwrap();
        let outcome = flow.wait(|code, verifier| {
            assert!(!verifier.is_empty());
            code.to_string()
        });
        assert!(matches!(outcome, AuthOutcome::Completed(ref code) if code == "accepted"));
        assert!(connected.load(Ordering::SeqCst));
        assert_eq!(launches.load(Ordering::SeqCst), 1);
        assert!(!registry.is_pending());
    }

    #[test]
    fn accepts_only_the_first_connection() {
        let _port = port_guard();
        let registry = flow_registry(Arc::new(ManualClock::default()));
        let second_slot: Arc<Mutex<Option<TcpStream>>> = Arc::new(Mutex::new(None));
        let slot = Arc::clone(&second_slot);
        let flow = registry
            .begin(APP_KEY, move |url| {
                let state = authorization_state(url);
                let mut first = TcpStream::connect(LOOPBACK_ADDR).map_err(|_| ())?;
                first
                    .write_all(callback_request("first", &state).as_bytes())
                    .map_err(|_| ())?;
                let mut second = TcpStream::connect(LOOPBACK_ADDR).map_err(|_| ())?;
                second
                    .write_all(callback_request("second", &state).as_bytes())
                    .map_err(|_| ())?;
                *slot.lock().map_err(|_| ())? = Some(second);
                Ok(())
            })
            .unwrap();
        let outcome = flow.wait(|code, _| code.to_string());
        assert!(matches!(outcome, AuthOutcome::Completed(ref code) if code == "first"));

        let mut second = second_slot.lock().unwrap().take().unwrap();
        second
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        let mut byte = [0u8; 1];
        let served = second.read(&mut byte);
        assert!(
            matches!(served, Ok(0) | Err(_)),
            "the second connection must be closed unparsed: {served:?}"
        );
    }

    #[test]
    fn timeout_closes_the_listener_and_drops_the_flow() {
        let _port = port_guard();
        let clock = Arc::new(ManualClock::default());
        let registry = flow_registry(Arc::clone(&clock));
        let advance = Arc::clone(&clock);
        let flow = registry
            .begin(APP_KEY, move |_| {
                advance.advance(CALLBACK_TIMEOUT + Duration::from_secs(1));
                Ok(())
            })
            .unwrap();
        let exchanges = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&exchanges);
        let outcome = flow.wait(move |_, _| {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        assert!(matches!(outcome, AuthOutcome::TimedOut));
        assert_eq!(exchanges.load(Ordering::SeqCst), 0);
        assert!(!registry.is_pending());
        TcpListener::bind(LOOPBACK_ADDR).unwrap();
    }

    #[test]
    fn cancel_resolves_cancelled_and_releases_the_listener() {
        let _port = port_guard();
        let registry = flow_registry(Arc::new(ManualClock::default()));
        let flow = registry.begin(APP_KEY, |_| Ok(())).unwrap();

        let cancelling = Arc::clone(&registry);
        let called = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&called);
        let handle = thread::spawn(move || flag.store(cancelling.cancel(), Ordering::SeqCst));

        let exchanges = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&exchanges);
        let outcome = flow.wait(move |_, _| {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        handle.join().unwrap();

        assert!(matches!(outcome, AuthOutcome::Cancelled));
        assert!(called.load(Ordering::SeqCst));
        assert_eq!(exchanges.load(Ordering::SeqCst), 0);
        assert!(!registry.is_pending());
        TcpListener::bind(LOOPBACK_ADDR).unwrap();
    }

    #[test]
    fn only_one_flow_may_be_pending() {
        let _port = port_guard();
        let registry = flow_registry(Arc::new(ManualClock::default()));
        let flow = registry
            .begin(APP_KEY, |url| deliver(url, "first-code"))
            .unwrap();

        let second = registry.begin(APP_KEY, |_| Ok(()));
        assert!(matches!(second, Err(BeginError::AuthorizationInProgress)));
        assert!(registry.is_pending());

        let outcome = flow.wait(|code, _| code.to_string());
        assert!(matches!(outcome, AuthOutcome::Completed(ref code) if code == "first-code"));
        assert!(!registry.is_pending());
        assert!(!registry.cancel());
        TcpListener::bind(LOOPBACK_ADDR).unwrap();
    }

    #[test]
    fn duplicate_callback_exchanges_exactly_once() {
        let _port = port_guard();
        let registry = flow_registry(Arc::new(ManualClock::default()));
        let flow = registry
            .begin(APP_KEY, |url| {
                let state = authorization_state(url);
                deliver_raw(&callback_request("same-code", &state))?;
                deliver_raw(&callback_request("same-code", &state))
            })
            .unwrap();
        let exchanges = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&exchanges);
        let outcome = flow.wait(move |code, verifier| {
            counter.fetch_add(1, Ordering::SeqCst);
            (code.to_string(), verifier.len())
        });
        assert!(
            matches!(&outcome, AuthOutcome::Completed((code, len)) if code == "same-code" && *len > 0)
        );
        assert_eq!(exchanges.load(Ordering::SeqCst), 1);
        assert_eq!(
            format!("{outcome:?}"),
            "Completed(<redacted>)",
            "the exchange result must stay out of Debug output"
        );
    }

    #[test]
    fn wrong_state_is_denied_without_an_exchange() {
        let _port = port_guard();
        let registry = flow_registry(Arc::new(ManualClock::default()));
        let flow = registry
            .begin(APP_KEY, |url| {
                let wrong = format!("{}x", authorization_state(url));
                deliver_raw(&callback_request("code", &wrong))
            })
            .unwrap();
        let exchanges = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&exchanges);
        let outcome = flow.wait(move |_, _| {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        assert!(matches!(outcome, AuthOutcome::Denied));
        assert_eq!(exchanges.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn oversized_request_line_is_denied_without_an_exchange() {
        let _port = port_guard();
        let registry = flow_registry(Arc::new(ManualClock::default()));
        let flow = registry
            .begin(APP_KEY, |_url| {
                let request = format!("GET /callback?state={} HTTP/1.1\r\n\r\n", "a".repeat(9000));
                deliver_raw(&request)
            })
            .unwrap();
        let exchanges = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&exchanges);
        let outcome = flow.wait(move |_, _| {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        assert!(matches!(outcome, AuthOutcome::Denied));
        assert_eq!(exchanges.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn mobile_adapter_is_cfg_gated_and_desktop_registers_no_deep_link() {
        let source = include_str!("sync_auth.rs");
        let production = source
            .split_once("\n#[cfg(test)]\nmod tests")
            .map(|(production, _)| production)
            .unwrap_or(source);

        assert!(
            production.contains(
                "#[cfg(any(target_os = \"android\", target_os = \"ios\"))]\npub(crate) mod mobile {"
            ),
            "the minima:// adapter must be declared exactly under mobile cfg"
        );
        for forbidden in [
            "tauri_plugin_deep_link",
            "register_uri_scheme",
            "register_all",
            "on_open_url",
            "single_instance",
        ] {
            assert!(
                !production.contains(forbidden),
                "desktop must not register a deep-link handler: {forbidden}"
            );
        }
        assert!(!cfg!(any(target_os = "android", target_os = "ios")));
    }

    // -----------------------------------------------------------------
    // TASK-17: bounded token exchange and in-memory access-token cache
    // -----------------------------------------------------------------

    const ACCESS_SENTINEL: &str = "sl.ACCESS_SENTINEL";
    const REFRESH_SENTINEL: &str = "REFRESH_SENTINEL";
    const GRANT_A: &str = "grant-a";
    const GRANT_B: &str = "grant-b";

    fn code_exchange_body(expires_in: u64) -> Vec<u8> {
        format!(
            concat!(
                r#"{{"access_token":"{}","refresh_token":"{}","#,
                r#""expires_in":{},"token_type":"bearer"}}"#
            ),
            ACCESS_SENTINEL, REFRESH_SENTINEL, expires_in
        )
        .into_bytes()
    }

    /// Dropbox omits the refresh token from a refresh reply, so the helper can
    /// reproduce both the real shape and a reply carrying a new refresh token.
    fn refresh_body(access_token: &str, expires_in: Option<u64>) -> Vec<u8> {
        let lifetime = expires_in
            .map(|seconds| format!(r#","expires_in":{seconds}"#))
            .unwrap_or_default();
        format!(r#"{{"access_token":"{access_token}"{lifetime},"token_type":"bearer"}}"#)
            .into_bytes()
    }

    fn ok_reply(status: u16, body: Vec<u8>) -> Result<TokenReply, ExchangeError> {
        Ok(TokenReply { status, body })
    }

    /// Recording token-endpoint fixture. Each call records the endpoint and
    /// form body and yields the next scripted reply.
    struct FixtureTokenSender {
        requests: Mutex<Vec<(String, String)>>,
        replies: Mutex<VecDeque<Result<TokenReply, ExchangeError>>>,
    }

    impl FixtureTokenSender {
        fn new(replies: Vec<Result<TokenReply, ExchangeError>>) -> Self {
            Self {
                requests: Mutex::new(Vec::new()),
                replies: Mutex::new(replies.into()),
            }
        }

        fn calls(&self) -> usize {
            self.requests.lock().unwrap().len()
        }

        fn request(&self, index: usize) -> (String, String) {
            self.requests.lock().unwrap()[index].clone()
        }
    }

    impl TokenSender for FixtureTokenSender {
        fn post(
            &self,
            endpoint: &str,
            form: String,
        ) -> impl Future<Output = Result<TokenReply, ExchangeError>> + Send {
            let reply = {
                let mut requests = self.requests.lock().unwrap();
                requests.push((endpoint.to_owned(), form));
                self.replies
                    .lock()
                    .unwrap()
                    .pop_front()
                    .unwrap_or(Err(ExchangeError::Transport))
            };
            std::future::ready(reply)
        }
    }

    /// Token sender that pauses one refresh between request and reply.
    ///
    /// A test installs or retires a grant while the refresh is in flight, then
    /// releases the scripted reply. That ordering is the only way to prove a
    /// late success cannot seed and a late failure cannot clear the cache slot
    /// of the replacement grant.
    struct GatedTokenSender {
        calls: AtomicUsize,
        entered: std::sync::mpsc::Sender<()>,
        release: Mutex<std::sync::mpsc::Receiver<()>>,
        reply: Mutex<Result<TokenReply, ExchangeError>>,
    }

    impl GatedTokenSender {
        fn new(
            reply: Result<TokenReply, ExchangeError>,
        ) -> (
            Arc<Self>,
            std::sync::mpsc::Receiver<()>,
            std::sync::mpsc::Sender<()>,
        ) {
            let (entered, entered_events) = std::sync::mpsc::channel();
            let (release, release_events) = std::sync::mpsc::channel();
            let sender = Arc::new(Self {
                calls: AtomicUsize::new(0),
                entered,
                release: Mutex::new(release_events),
                reply: Mutex::new(reply),
            });
            (sender, entered_events, release)
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::Relaxed)
        }
    }

    impl TokenSender for GatedTokenSender {
        fn post(
            &self,
            _endpoint: &str,
            _form: String,
        ) -> impl Future<Output = Result<TokenReply, ExchangeError>> + Send {
            self.calls.fetch_add(1, Ordering::Relaxed);
            let _ = self.entered.send(());
            // A dropped release channel means the test has finished with the
            // gate; the scripted reply then repeats instead of blocking.
            let _ = self.release.lock().unwrap().recv();
            let reply = self.reply.lock().unwrap().clone();
            std::future::ready(reply)
        }
    }

    /// Parse the value a completed exchange or refresh would store.
    fn token_response(access_token: &str) -> crate::sync_auth::core::TokenResponse {
        let body = format!(
            r#"{{"access_token":"{access_token}","refresh_token":"REFRESH_SENTINEL","expires_in":60,"token_type":"bearer"}}"#
        );
        parse_token_response(200, TOKEN_ENDPOINT, body.as_bytes())
            .expect("the fixture reply parses")
    }

    /// Start one cache resolution for grant A.
    fn start_refresh(
        cache: &Arc<AccessTokenCache>,
        sender: &Arc<GatedTokenSender>,
    ) -> thread::JoinHandle<Result<String, ExchangeError>> {
        let cache = Arc::clone(cache);
        let sender = Arc::clone(sender);
        thread::spawn(move || {
            block_on(cache.access_token(GRANT_A, &*sender, "app-key", "refresh-a"))
        })
    }

    #[test]
    fn a_late_seed_cannot_replace_the_current_grant_token() {
        let clock = Arc::new(ManualClock::default());
        let sender = FixtureTokenSender::new(Vec::new());
        let cache = AccessTokenCache::new(clock);

        cache.store(GRANT_B, &token_response("sl.grant-b"));
        // A stale lifecycle completion for grant A lands after B installed.
        cache.store(GRANT_A, &token_response("sl.grant-a"));

        assert_eq!(
            block_on(cache.access_token(GRANT_B, &sender, "app-key", "refresh-b")),
            Ok("sl.grant-b".to_owned()),
            "the replacement grant must keep its token"
        );
        assert_eq!(sender.calls(), 0);
    }

    #[test]
    fn an_old_clear_cannot_clear_the_replacement_grant_token() {
        let clock = Arc::new(ManualClock::default());
        let sender = FixtureTokenSender::new(Vec::new());
        let cache = AccessTokenCache::new(clock);

        cache.store(GRANT_B, &token_response("sl.grant-b"));
        // A late disconnect for the previous grant must not clear B.
        cache.clear(GRANT_A);

        assert_eq!(
            block_on(cache.access_token(GRANT_B, &sender, "app-key", "refresh-b")),
            Ok("sl.grant-b".to_owned()),
            "the replacement grant token survives a stale clear"
        );
        assert_eq!(sender.calls(), 0);
    }

    #[test]
    fn a_late_refresh_success_cannot_seed_the_replacement_grant() {
        let (sender, entered, release) =
            GatedTokenSender::new(ok_reply(200, refresh_body("sl.grant-a", Some(60))));
        let cache = Arc::new(AccessTokenCache::new(Arc::new(ManualClock::default())));
        let worker = start_refresh(&cache, &sender);

        entered
            .recv_timeout(Duration::from_secs(5))
            .expect("refresh A has started");
        // Disconnect and reauthorize install grant B before A's reply lands.
        cache.clear(GRANT_A);
        cache.store(GRANT_B, &token_response("sl.grant-b"));
        release.send(()).expect("release refresh A");
        drop(release);

        assert_eq!(worker.join().unwrap(), Ok("sl.grant-a".to_owned()));
        assert_eq!(sender.calls(), 1);
        // B's live token is reused; A's late success changed nothing.
        assert_eq!(
            block_on(cache.access_token(GRANT_B, &*sender, "app-key", "refresh-b")),
            Ok("sl.grant-b".to_owned())
        );
        assert_eq!(sender.calls(), 1, "the replacement token is reused");
    }

    #[test]
    fn a_late_refresh_failure_cannot_clear_the_replacement_grant() {
        let (sender, entered, release) = GatedTokenSender::new(Err(ExchangeError::Transport));
        let cache = Arc::new(AccessTokenCache::new(Arc::new(ManualClock::default())));
        let worker = start_refresh(&cache, &sender);

        entered
            .recv_timeout(Duration::from_secs(5))
            .expect("refresh A has started");
        cache.clear(GRANT_A);
        cache.store(GRANT_B, &token_response("sl.grant-b"));
        release.send(()).expect("release refresh A");
        drop(release);

        assert_eq!(worker.join().unwrap(), Err(ExchangeError::Transport));
        assert_eq!(
            block_on(cache.access_token(GRANT_B, &*sender, "app-key", "refresh-b")),
            Ok("sl.grant-b".to_owned())
        );
        assert_eq!(
            sender.calls(),
            1,
            "the replacement token survives A's late failure"
        );
    }

    #[test]
    fn installing_a_new_grant_rejects_an_older_in_flight_refresh() {
        let (sender, entered, release) =
            GatedTokenSender::new(ok_reply(200, refresh_body("sl.grant-a", Some(60))));
        let cache = Arc::new(AccessTokenCache::new(Arc::new(ManualClock::default())));
        let worker = start_refresh(&cache, &sender);

        entered
            .recv_timeout(Duration::from_secs(5))
            .expect("refresh A has started");
        // A connect over an existing row installs B without an explicit clear.
        cache.store(GRANT_B, &token_response("sl.grant-b"));
        release.send(()).expect("release refresh A");
        drop(release);

        assert_eq!(worker.join().unwrap(), Ok("sl.grant-a".to_owned()));
        assert_eq!(
            block_on(cache.access_token(GRANT_B, &*sender, "app-key", "refresh-b")),
            Ok("sl.grant-b".to_owned())
        );
        assert_eq!(sender.calls(), 1);
    }

    #[test]
    fn retirement_invalidates_an_in_flight_refresh_before_replacement() {
        let (sender, entered, release) =
            GatedTokenSender::new(ok_reply(200, refresh_body("sl.grant-a", Some(60))));
        let cache = Arc::new(AccessTokenCache::new(Arc::new(ManualClock::default())));
        let worker = start_refresh(&cache, &sender);

        entered
            .recv_timeout(Duration::from_secs(5))
            .expect("refresh A has started");
        // Disconnect retires the only grant and installs nothing.
        cache.clear(GRANT_A);
        release.send(()).expect("release refresh A");
        drop(release);

        assert_eq!(worker.join().unwrap(), Ok("sl.grant-a".to_owned()));
        assert_eq!(
            block_on(cache.access_token(GRANT_A, &*sender, "app-key", "refresh-c")),
            Ok("sl.grant-a".to_owned())
        );
        assert_eq!(
            sender.calls(),
            2,
            "a retired cache is empty, so the next request refreshes"
        );
    }

    #[test]
    fn exchange_posts_code_and_verifier_once_to_the_fixed_endpoint() {
        let sender = FixtureTokenSender::new(vec![ok_reply(200, code_exchange_body(14_400))]);

        let response = match block_on(exchange(&sender, "app-key", "the-code", "the-verifier")) {
            Ok(response) => response,
            Err(error) => panic!("valid exchange rejected: {error:?}"),
        };

        assert_eq!(sender.calls(), 1, "exactly one POST per exchange");
        let (endpoint, form) = sender.request(0);
        assert_eq!(endpoint, TOKEN_ENDPOINT);
        assert_eq!(TOKEN_ENDPOINT, "https://api.dropboxapi.com/oauth2/token");
        assert!(form.contains("grant_type=authorization_code"));
        assert!(form.contains("code=the-code"));
        assert!(form.contains("code_verifier=the-verifier"));
        assert!(form.contains("client_id=app-key"));
        assert!(form.contains(&format!("redirect_uri={REDIRECT_URI}")));
        assert!(!form.contains("client_secret"));
        assert_eq!(response.access_token(), ACCESS_SENTINEL);
        assert_eq!(response.refresh_token(), REFRESH_SENTINEL);
        assert_eq!(response.expires_in(), Some(14_400));
    }

    #[test]
    fn exchange_maps_401_and_403_to_reauthorization_required() {
        for status in [401u16, 403] {
            let sender = FixtureTokenSender::new(vec![ok_reply(status, code_exchange_body(60))]);
            let error = match block_on(exchange(&sender, "app-key", "code", "verifier")) {
                Ok(_) => panic!("status {status} must be rejected"),
                Err(error) => error,
            };
            assert_eq!(error, ExchangeError::ReauthorizationRequired);
            assert!(
                !format!("{error:?}").contains(ACCESS_SENTINEL),
                "the sanitized error must not echo the reply body"
            );
        }
    }

    #[test]
    fn exchange_bounds_redirects_oversized_and_malformed_replies() {
        let redirected = FixtureTokenSender::new(vec![ok_reply(302, code_exchange_body(60))]);
        assert_eq!(
            block_on(exchange(&redirected, "app-key", "code", "verifier")).err(),
            Some(ExchangeError::Redirected)
        );

        let oversized =
            FixtureTokenSender::new(vec![ok_reply(200, vec![b'a'; MAX_TOKEN_REPLY + 1])]);
        let error = match block_on(exchange(&oversized, "app-key", "code", "verifier")) {
            Ok(_) => panic!("an oversized reply must be rejected"),
            Err(error) => error,
        };
        assert_eq!(error, ExchangeError::ReplyTooLarge);
        assert!(!format!("{error:?}").contains("aaaa"));

        let malformed = FixtureTokenSender::new(vec![ok_reply(
            200,
            format!("not-json {ACCESS_SENTINEL}").into_bytes(),
        )]);
        let error = match block_on(exchange(&malformed, "app-key", "code", "verifier")) {
            Ok(_) => panic!("a malformed reply must be rejected"),
            Err(error) => error,
        };
        assert_eq!(error, ExchangeError::Malformed);
        assert!(!format!("{error:?}").contains(ACCESS_SENTINEL));
    }

    #[test]
    fn exchange_maps_transport_failure_and_refuses_a_non_https_endpoint() {
        let failing = FixtureTokenSender::new(vec![Err(ExchangeError::Transport)]);
        assert_eq!(
            block_on(exchange(&failing, "app-key", "code", "verifier")).err(),
            Some(ExchangeError::Transport)
        );
        assert_eq!(format!("{:?}", ExchangeError::Transport), "Transport");

        let sender = FixtureTokenSender::new(vec![ok_reply(200, code_exchange_body(60))]);
        let form = exchange_form("app-key", "code", "verifier");
        assert_eq!(
            block_on(post_token_form(
                &sender,
                "http://api.dropboxapi.com/oauth2/token",
                form,
            )),
            Err(ExchangeError::NonHttpsEndpoint)
        );
        assert_eq!(
            sender.calls(),
            0,
            "a non-HTTPS endpoint is rejected before any send"
        );
    }

    #[test]
    fn token_client_bounds_match_the_requirement() {
        assert_eq!(TOKEN_CONNECT_TIMEOUT, Duration::from_secs(10));
        assert_eq!(TOKEN_BUDGET, Duration::from_secs(60));
        assert!(
            NativeTokenSender::new().is_ok(),
            "the production client accepts the bounded policy"
        );
    }

    #[test]
    fn cache_reuses_a_live_token_and_refreshes_once_after_expiry() {
        let clock = Arc::new(ManualClock::default());
        let sender = FixtureTokenSender::new(vec![
            ok_reply(200, refresh_body("sl.first", Some(60))),
            ok_reply(200, refresh_body("sl.second", Some(60))),
        ]);
        let cache = AccessTokenCache::new(clock.clone());

        assert_eq!(
            block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)),
            Ok("sl.first".to_owned())
        );
        assert_eq!(sender.calls(), 1);
        let (endpoint, form) = sender.request(0);
        assert_eq!(endpoint, TOKEN_ENDPOINT);
        assert!(form.contains("grant_type=refresh_token"));
        assert!(form.contains(&format!("refresh_token={REFRESH_SENTINEL}")));
        assert!(form.contains("client_id=app-key"));
        assert!(!form.contains("client_secret"));

        assert_eq!(
            block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)),
            Ok("sl.first".to_owned())
        );
        assert_eq!(sender.calls(), 1, "a live token is reused");

        clock.advance(Duration::from_secs(61));
        assert_eq!(
            block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)),
            Ok("sl.second".to_owned())
        );
        assert_eq!(sender.calls(), 2, "an expired token refreshes exactly once");
    }

    #[test]
    fn refresh_failure_requires_reauthorization_and_leaves_the_cache_empty() {
        for status in [400u16, 401] {
            let clock = Arc::new(ManualClock::default());
            let sender = FixtureTokenSender::new(vec![
                ok_reply(status, refresh_body("sl.revoked", Some(60))),
                ok_reply(200, refresh_body("sl.fresh", Some(60))),
            ]);
            let cache = AccessTokenCache::new(clock);

            let error =
                match block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)) {
                    Ok(_) => panic!("status {status} must require reauthorization"),
                    Err(error) => error,
                };
            assert_eq!(error, ExchangeError::ReauthorizationRequired);

            // A failed refresh caches nothing: the next resolution posts again.
            assert_eq!(
                block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)),
                Ok("sl.fresh".to_owned())
            );
            assert_eq!(sender.calls(), 2);
        }
    }

    #[test]
    fn cache_accepts_the_exchanged_token_and_clear_forces_a_refresh() {
        let clock = Arc::new(ManualClock::default());
        let sender = FixtureTokenSender::new(vec![
            ok_reply(200, code_exchange_body(14_400)),
            ok_reply(200, refresh_body("sl.after-clear", Some(60))),
        ]);
        let cache = AccessTokenCache::new(clock);

        let response = match block_on(exchange(&sender, "app-key", "code", "verifier")) {
            Ok(response) => response,
            Err(error) => panic!("valid exchange rejected: {error:?}"),
        };
        cache.store(GRANT_A, &response);
        assert_eq!(
            block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)),
            Ok(ACCESS_SENTINEL.to_owned())
        );
        assert_eq!(sender.calls(), 1, "the exchanged token is reused");

        cache.clear(GRANT_A);
        assert_eq!(
            block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)),
            Ok("sl.after-clear".to_owned())
        );
        assert_eq!(sender.calls(), 2, "a cleared cache refreshes again");
    }

    #[test]
    fn a_token_without_a_reported_lifetime_is_used_once_and_not_cached() {
        let clock = Arc::new(ManualClock::default());
        let sender = FixtureTokenSender::new(vec![
            ok_reply(200, refresh_body("sl.no-lifetime", None)),
            ok_reply(200, refresh_body("sl.next", Some(60))),
        ]);
        let cache = AccessTokenCache::new(clock);

        assert_eq!(
            block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)),
            Ok("sl.no-lifetime".to_owned())
        );
        assert_eq!(
            block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)),
            Ok("sl.next".to_owned())
        );
        assert_eq!(sender.calls(), 2, "an unbound token is never retained");
    }

    #[test]
    fn token_reply_and_cache_never_render_a_token_in_debug() {
        let body = refresh_body("sl.debug-sentinel", Some(60));
        let reply = TokenReply {
            status: 200,
            body: body.clone(),
        };
        assert!(!format!("{reply:?}").contains("sl.debug-sentinel"));

        let clock = Arc::new(ManualClock::default());
        let sender = FixtureTokenSender::new(vec![ok_reply(200, body)]);
        let cache = AccessTokenCache::new(clock);
        assert!(
            block_on(cache.access_token(GRANT_A, &sender, "app-key", REFRESH_SENTINEL)).is_ok()
        );
        assert!(!format!("{cache:?}").contains("sl.debug-sentinel"));
    }

    #[test]
    fn access_token_cache_has_no_persistence_or_serialization_path() {
        let source = include_str!("sync_auth.rs");
        let production = source
            .split_once("\n#[cfg(test)]\nmod tests")
            .map(|(production, _)| production)
            .unwrap_or(source);

        assert!(production.contains("struct AccessTokenCache"));
        assert!(
            production.contains("fn access_token"),
            "the cache exposes the resolve entry point"
        );
        for forbidden in [
            "std::fs",
            "std::path",
            "File::",
            "rusqlite",
            "serde_json::to_",
            "derive(Serialize",
            "impl Serialize",
            "tauri::ipc",
            "println!",
            "eprintln!",
            "dbg!",
            "tracing::",
            "log::",
        ] {
            assert!(
                !production.contains(forbidden),
                "the access token must not gain a persistence, serialization or logging path: {forbidden}"
            );
        }
    }
}
