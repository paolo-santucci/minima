// SPDX-License-Identifier: MPL-2.0
//! Cancellation of a provider setup: one [`CancelSignal`] for each thing the user can
//! stop, and the [`SetupAttempts`] that `cancel_sync_connect` reaches.
//!
//! A setup waits for the browser, for the token endpoint, for the provider and for the
//! credential store. A cancel has to count in every one of those steps, not in the first
//! alone: the page that shows them offers nothing but Cancel. Only the credential write,
//! which is short and bounded, is left to end before the setup stops.
//!
//! No mutex here is held across an `await` or while a future is polled.

use crate::sync_http::{SyncError, SyncErrorCode};
use std::future::{poll_fn, Future};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Poll, Waker};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Running,
    Cancelled,
    /// The result is final: a cancel comes too late.
    Settled,
}

struct State {
    phase: Phase,
    waker: Option<Waker>,
}

/// A poisoned lock guards only bookkeeping that every method leaves consistent.
fn locked<T>(state: &Mutex<T>) -> MutexGuard<'_, T> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The user's wish to stop one piece of work.
pub(crate) struct CancelSignal(Mutex<State>);

impl Default for CancelSignal {
    fn default() -> Self {
        Self(Mutex::new(State {
            phase: Phase::Running,
            waker: None,
        }))
    }
}

impl CancelSignal {
    /// Ask the work to stop. Returns `false` when its result is already final.
    pub(crate) fn cancel(&self) -> bool {
        let mut state = locked(&self.0);
        if state.phase == Phase::Settled {
            return false;
        }
        state.phase = Phase::Cancelled;
        if let Some(waker) = state.waker.take() {
            waker.wake();
        }
        true
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        locked(&self.0).phase == Phase::Cancelled
    }

    /// Make the result final. Returns `false` when a cancel arrived first.
    fn settle(&self) -> bool {
        let mut state = locked(&self.0);
        if state.phase == Phase::Cancelled {
            return false;
        }
        state.phase = Phase::Settled;
        true
    }

    /// Run `work` until it ends, or drop it and return `None` on a cancel.
    pub(crate) async fn run<T>(&self, work: impl Future<Output = T>) -> Option<T> {
        let mut work = std::pin::pin!(work);
        poll_fn(|context| {
            {
                let mut state = locked(&self.0);
                if state.phase == Phase::Cancelled {
                    return Poll::Ready(None);
                }
                state.waker = Some(context.waker().clone());
            }
            work.as_mut().poll(context).map(Some)
        })
        .await
    }
}

/// The setups under way. Usually one; the provider row decides between two.
#[derive(Default)]
pub(crate) struct SetupAttempts {
    running: Arc<Mutex<Vec<Arc<CancelSignal>>>>,
}

impl SetupAttempts {
    /// Register one setup until the returned guard is dropped.
    pub(crate) fn begin(&self) -> SetupAttempt {
        let signal = Arc::new(CancelSignal::default());
        locked(&self.running).push(Arc::clone(&signal));
        SetupAttempt {
            running: Arc::clone(&self.running),
            signal,
        }
    }

    /// Cancel every setup that can still be stopped; `false` when there is none.
    pub(crate) fn cancel(&self) -> bool {
        locked(&self.running)
            .iter()
            .fold(false, |stopped, signal| signal.cancel() || stopped)
    }
}

/// One setup under way.
pub(crate) struct SetupAttempt {
    running: Arc<Mutex<Vec<Arc<CancelSignal>>>>,
    signal: Arc<CancelSignal>,
}

impl SetupAttempt {
    /// # Errors
    ///
    /// `cancelled` when the user stopped the setup.
    pub(crate) fn check(&self) -> Result<(), SyncError> {
        if self.signal.is_cancelled() {
            Err(cancelled())
        } else {
            Ok(())
        }
    }

    /// Make the setup final: from here a cancel answers that nothing was stopped.
    ///
    /// # Errors
    ///
    /// `cancelled` when a cancel arrived first.
    pub(crate) fn settle(&self) -> Result<(), SyncError> {
        if self.signal.settle() {
            Ok(())
        } else {
            Err(cancelled())
        }
    }

    /// Wait for provider work that runs as its own task. A cancel ends the wait, not
    /// the work: a verification still deletes the object it created in the folder.
    ///
    /// # Errors
    ///
    /// `cancelled`, otherwise those of `work`.
    pub(crate) async fn wait_for<T: Send + 'static>(
        &self,
        work: impl Future<Output = Result<T, SyncError>> + Send + 'static,
    ) -> Result<T, SyncError> {
        self.check()?;
        match self.signal.run(tauri::async_runtime::spawn(work)).await {
            Some(Ok(result)) => result,
            Some(Err(_)) => Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)),
            None => Err(cancelled()),
        }
    }
}

impl Drop for SetupAttempt {
    fn drop(&mut self) {
        locked(&self.running).retain(|signal| !Arc::ptr_eq(signal, &self.signal));
    }
}

fn cancelled() -> SyncError {
    SyncError::new(SyncErrorCode::Cancelled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::pending;

    #[test]
    fn a_cancel_wakes_and_drops_the_running_work() {
        let signal = Arc::new(CancelSignal::default());
        let (started, running) = std::sync::mpsc::channel();
        let (done, ended) = std::sync::mpsc::channel();
        let worker = Arc::clone(&signal);
        std::thread::spawn(move || {
            let _ = done.send(tauri::async_runtime::block_on(worker.run(async move {
                let _ = started.send(());
                pending::<()>().await
            })));
        });
        running.recv().unwrap();

        assert!(signal.cancel());

        let ended = ended.recv_timeout(std::time::Duration::from_secs(5));
        assert_eq!(ended, Ok(None));
    }

    #[test]
    fn work_that_ends_first_keeps_its_result() {
        let signal = CancelSignal::default();
        let result = tauri::async_runtime::block_on(signal.run(async { 7 }));
        assert_eq!(result, Some(7));
    }

    #[test]
    fn the_first_of_cancel_and_settle_wins() {
        let attempts = SetupAttempts::default();

        let cancelled = attempts.begin();
        assert!(attempts.cancel());
        assert_eq!(
            cancelled.settle().unwrap_err().code,
            SyncErrorCode::Cancelled
        );
        drop(cancelled);

        let settled = attempts.begin();
        settled.settle().unwrap();
        assert!(!attempts.cancel());
        assert!(settled.check().is_ok());
    }

    #[test]
    fn a_cancel_does_not_reach_the_next_setup() {
        let attempts = SetupAttempts::default();
        assert!(!attempts.cancel());
        let first = attempts.begin();
        assert!(attempts.cancel());
        drop(first);

        assert!(attempts.begin().check().is_ok());
        assert!(!attempts.cancel());
    }
}
