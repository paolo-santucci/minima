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

pub(crate) mod core;

use crate::sync_auth::core::{parse_callback, PendingFlow};
use std::fmt;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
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

    /// Bind the loopback listener, then launch the external browser once.
    ///
    /// The listener is live before `launch` runs. A bind or entropy failure
    /// happens before the launch, so no browser window opens without a server.
    /// The returned handle owns the listener, the pending verifier and the
    /// registration; dropping it without calling [`PendingAuthorization::wait`]
    /// still releases all three.
    ///
    /// # Errors
    ///
    /// Returns [`BeginError::AuthorizationInProgress`] when a flow is already
    /// pending, [`BeginError::PortUnavailable`] when the fixed port cannot be
    /// bound, [`BeginError::Entropy`] when PKCE generation fails, and
    /// [`BeginError::LaunchFailed`] when the injected launcher fails.
    pub(crate) fn begin(
        self: &Arc<Self>,
        app_key: &str,
        launch: impl FnOnce(&str) -> Result<(), ()>,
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
        // Release the slot before launching: a launcher may call back into the
        // registry (for example an injected test launcher delivering the
        // callback), and no lock is held across that work.
        drop(slot);

        let pending = PendingAuthorization {
            registry: Arc::clone(self),
            listener,
            flow,
            cancel,
            start: self.clock.now(),
            clock: Arc::clone(&self.clock),
        };
        if launch(&url).is_err() {
            // `pending` drops here, clearing the registration and the listener.
            return Err(BeginError::LaunchFailed);
        }
        Ok(pending)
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
    cancel: Arc<AtomicBool>,
    start: Instant,
    clock: Arc<dyn MonotonicClock>,
}

impl PendingAuthorization {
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
    use super::{AuthOutcome, BeginError, FlowRegistry, MonotonicClock};
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex, MutexGuard};
    use std::thread;
    use std::time::{Duration, Instant};

    use super::{CALLBACK_TIMEOUT, LOOPBACK_ADDR};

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
            .split_once("#[cfg(test)]")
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
}
