/* SPDX-License-Identifier: MPL-2.0 */

//! Mobile `minima://oauth` callback transport.
//!
//! On Android and iOS the operating system hands the provider callback to the
//! application as an opened URL, so no listener is bound. [`DeepLinkInbox`] is
//! the hand-over point: the application event loop delivers every opened URL
//! and the single pending authorization, if there is one, reads it from its
//! [`DeepLinkReceiver`]. The module is host-independent, so the desktop test
//! suite covers it although only mobile builds use it.
//!
//! Any application may open a `minima://` link. A link that is not a callback
//! for the pending state is therefore skipped, not treated as an answer, and a
//! link that arrives while nothing is pending is dropped. No URL is logged,
//! because a callback carries the authorization code.

use super::core::{
    parse_callback, CallbackError, CallbackParams, PendingFlow, CALLBACK_PATH,
    DEEP_LINK_REDIRECT_URI,
};
use super::{BeginError, CallbackChannel, CallbackSource, Granted, Stop, WaitBound, WAIT_POLL};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, PoisonError};

/// Hands opened URLs from the application event loop to the pending flow.
#[derive(Default)]
pub(crate) struct DeepLinkInbox {
    /// Sender of the newest receiver. A flow that ended leaves a disconnected
    /// sender behind, which drops later links exactly like an empty slot.
    waiting: Mutex<Option<Sender<String>>>,
}

impl DeepLinkInbox {
    /// Deliver one URL the operating system opened the application with.
    ///
    /// Never blocks: it is called from the event loop.
    pub(crate) fn deliver(&self, url: &str) {
        let waiting = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(sender) = waiting.as_ref() {
            // A failed send means the flow is over; its late callback is void.
            let _ = sender.send(url.to_owned());
        }
    }
}

impl CallbackChannel for DeepLinkInbox {
    type Source = DeepLinkReceiver;

    fn open(&self) -> Result<Self::Source, BeginError> {
        let (sender, receiver) = channel();
        *self.waiting.lock().unwrap_or_else(PoisonError::into_inner) = Some(sender);
        Ok(DeepLinkReceiver(receiver))
    }
}

/// URLs opened since the pending flow began.
pub(crate) struct DeepLinkReceiver(Receiver<String>);

impl CallbackSource for DeepLinkReceiver {
    fn receive(&mut self, flow: &mut PendingFlow, bound: &WaitBound) -> Result<Granted, Stop> {
        loop {
            bound.check()?;
            let url = match self.0.recv_timeout(WAIT_POLL) {
                Ok(url) => url,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return Err(Stop::Denied),
            };
            match parse_deep_link(&url) {
                Ok(callback) => {
                    if let Some(verifier) = flow.consume(callback.state()) {
                        return Ok(Granted {
                            code: callback.code().to_owned(),
                            verifier,
                        });
                    }
                }
                Err(CallbackError::AuthorizationDenied | CallbackError::AuthorizationError) => {
                    return Err(Stop::Denied);
                }
                Err(_) => {}
            }
        }
    }
}

/// Parse one `minima://oauth?...` URL delivered by the operating system.
///
/// The custom scheme and host are stripped and the shared `/callback` target is
/// rebuilt, so mobile and desktop accept exactly the same code, state and error
/// rules. One `/` after the host is accepted: URL normalizers may add it.
///
/// # Errors
///
/// Returns the same [`CallbackError`] variants as [`parse_callback`] for a
/// wrong scheme, host, path, query or provider error.
fn parse_deep_link(url: &str) -> Result<CallbackParams, CallbackError> {
    let rest = url
        .strip_prefix(DEEP_LINK_REDIRECT_URI)
        .ok_or(CallbackError::WrongPath)?;
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    if !rest.is_empty() && !rest.starts_with('?') {
        return Err(CallbackError::WrongPath);
    }
    parse_callback(&format!("{CALLBACK_PATH}{rest}"), false)
}

#[cfg(test)]
mod tests {
    use super::super::{AuthOutcome, FlowRegistry, PendingAuthorization, SystemClock};
    use super::*;
    use std::sync::Arc;

    struct Setup {
        inbox: DeepLinkInbox,
        registry: Arc<FlowRegistry>,
    }

    impl Setup {
        fn new() -> Self {
            Self {
                inbox: DeepLinkInbox::default(),
                registry: Arc::new(FlowRegistry::new(Arc::new(SystemClock))),
            }
        }

        /// Reserve a flow and return it with the state its URL carries.
        fn begin(&self) -> (PendingAuthorization<DeepLinkReceiver>, String) {
            let pending = self.registry.reserve("app-key", &self.inbox).unwrap();
            let mut state = String::new();
            pending
                .launch(|url| {
                    state = url.split_once("state=").ok_or(())?.1.to_owned();
                    Ok(())
                })
                .unwrap();
            (pending, state)
        }
    }

    fn code_of(outcome: AuthOutcome<String>) -> String {
        match outcome {
            AuthOutcome::Completed(code) => code,
            other => panic!("expected a completed flow, got {other:?}"),
        }
    }

    #[test]
    fn a_matching_link_completes_the_flow_and_releases_the_slot() {
        let setup = Setup::new();
        let (pending, state) = setup.begin();
        setup
            .inbox
            .deliver(&format!("minima://oauth?code=granted&state={state}"));

        let outcome = pending.wait(|code, verifier| {
            assert!(!verifier.is_empty());
            code.to_owned()
        });

        assert_eq!(code_of(outcome), "granted");
        assert!(!setup.registry.is_pending());
    }

    #[test]
    fn foreign_and_stale_links_do_not_end_the_wait() {
        let setup = Setup::new();
        let (pending, state) = setup.begin();
        for foreign in [
            "minima://oauth?code=stolen&state=another-state",
            "minima://oauth",
            "minima://oauthx?code=c&state=s",
            "minima://other?code=c&state=s",
            "content://media/external/file/1",
        ] {
            setup.inbox.deliver(foreign);
        }
        setup
            .inbox
            .deliver(&format!("minima://oauth/?code=granted&state={state}"));

        assert_eq!(code_of(pending.wait(|code, _| code.to_owned())), "granted");
    }

    #[test]
    fn a_provider_denial_ends_the_wait() {
        let setup = Setup::new();
        let (pending, state) = setup.begin();
        setup
            .inbox
            .deliver(&format!("minima://oauth?error=access_denied&state={state}"));

        assert!(matches!(pending.wait(|_, _| ()), AuthOutcome::Denied));
        assert!(!setup.registry.is_pending());
    }

    #[test]
    fn cancel_ends_the_wait() {
        let setup = Setup::new();
        let (pending, _) = setup.begin();
        assert!(setup.registry.cancel());

        assert!(matches!(pending.wait(|_, _| ()), AuthOutcome::Cancelled));
    }

    #[test]
    fn a_link_without_a_pending_flow_never_reaches_the_next_one() {
        let setup = Setup::new();
        setup.inbox.deliver("minima://oauth?error=access_denied");
        let (ended, _) = setup.begin();
        drop(ended);
        setup.inbox.deliver("minima://oauth?error=access_denied");

        let (pending, state) = setup.begin();
        setup
            .inbox
            .deliver(&format!("minima://oauth?code=granted&state={state}"));

        assert_eq!(code_of(pending.wait(|code, _| code.to_owned())), "granted");
    }
}
