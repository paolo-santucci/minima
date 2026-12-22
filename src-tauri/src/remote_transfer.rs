// SPDX-License-Identifier: MPL-2.0
//! The one download slot of a book's minima copy (spec §5.1, §5.3): who holds it, how
//! a transfer is cancelled and how its progress is reported.
//!
//! This module owns admission only; what is transferred is
//! [`crate::object_download`]'s job. A transfer holds up to 50 MiB, again as base64
//! (see that module), so there is one slot and no queue: a second request is
//! `contention`.
//!
//! Cancelling drops the future given to [`Transfer::run`], which closes the HTTP
//! body stream. [`Transfer::commit`] is the point of no return: after it a cancel
//! answers `not-running`, before it a cancelled transfer returns nothing.
//!
//! The mutex is never held across an `await` or while a future is polled.

use crate::sync_http::{SyncError, SyncErrorCode};
use serde::Serialize;
use std::future::{poll_fn, Future};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Poll, Waker};
use std::time::{Duration, Instant};

/// The shortest time between two progress messages while bytes arrive.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum CancelStatus {
    Cancelling,
    NotRunning,
}

/// The reply of `cancel_remote_download`.
#[derive(Debug, Clone, Copy, Serialize)]
pub(crate) struct CancelReply {
    status: CancelStatus,
}

/// The transfer that holds the slot.
struct Holder {
    ticket: u64,
    id: String,
    cancelled: bool,
    committed: bool,
    waker: Option<Waker>,
}

#[derive(Default)]
struct Slot {
    tickets: u64,
    holder: Option<Holder>,
}

/// A poisoned lock guards only bookkeeping that every method leaves consistent.
fn locked(slot: &Mutex<Slot>) -> MutexGuard<'_, Slot> {
    slot.lock().unwrap_or_else(PoisonError::into_inner)
}

fn cancelled() -> SyncError {
    SyncError::new(SyncErrorCode::Cancelled)
}

/// A transfer id is 8 to 64 ASCII letters, digits or dashes.
fn validate_id(id: &str) -> Result<(), SyncError> {
    let shaped =
        (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if shaped {
        Ok(())
    } else {
        Err(SyncError::new(SyncErrorCode::InvalidRequest))
    }
}

/// The managed slot.
#[derive(Default)]
pub(crate) struct RemoteTransfers {
    slot: Arc<Mutex<Slot>>,
}

impl RemoteTransfers {
    /// Take the slot for the transfer named `id`. The returned guard gives it up when
    /// dropped.
    ///
    /// # Errors
    ///
    /// `invalid-request` for a malformed id, `contention` when the slot is busy.
    pub(crate) fn admit(&self, id: &str) -> Result<Transfer, SyncError> {
        validate_id(id)?;
        let mut slot = locked(&self.slot);
        if slot.holder.is_some() {
            return Err(SyncError::new(SyncErrorCode::Contention));
        }
        slot.tickets += 1;
        let ticket = slot.tickets;
        slot.holder = Some(Holder {
            ticket,
            id: id.to_owned(),
            cancelled: false,
            committed: false,
            waker: None,
        });
        Ok(Transfer {
            slot: Arc::clone(&self.slot),
            ticket,
        })
    }

    /// Cancel the transfer named `id`, if it can still be stopped. Idempotent.
    ///
    /// # Errors
    ///
    /// `invalid-request` for a malformed id.
    pub(crate) fn cancel(&self, id: &str) -> Result<CancelReply, SyncError> {
        validate_id(id)?;
        let mut slot = locked(&self.slot);
        let status = match slot
            .holder
            .as_mut()
            .filter(|holder| holder.id == id && !holder.committed)
        {
            Some(holder) => {
                holder.cancelled = true;
                if let Some(waker) = holder.waker.take() {
                    waker.wake();
                }
                CancelStatus::Cancelling
            }
            None => CancelStatus::NotRunning,
        };
        Ok(CancelReply { status })
    }
}

/// The slot, held. Dropping it frees the slot.
pub(crate) struct Transfer {
    slot: Arc<Mutex<Slot>>,
    ticket: u64,
}

impl Transfer {
    /// Run `work` until it ends or the transfer is cancelled; a cancel drops it.
    ///
    /// # Errors
    ///
    /// `cancelled`, otherwise those of `work`.
    pub(crate) async fn run<T>(
        &self,
        work: impl Future<Output = Result<T, SyncError>>,
    ) -> Result<T, SyncError> {
        let mut work = std::pin::pin!(work);
        poll_fn(|context| {
            {
                let mut slot = locked(&self.slot);
                if let Some(holder) = slot
                    .holder
                    .as_mut()
                    .filter(|holder| holder.ticket == self.ticket)
                {
                    if holder.cancelled && !holder.committed {
                        return Poll::Ready(Err(cancelled()));
                    }
                    holder.waker = Some(context.waker().clone());
                };
            }
            work.as_mut().poll(context)
        })
        .await
    }

    /// Make the result final: from here a cancel answers `not-running`.
    ///
    /// # Errors
    ///
    /// `cancelled` when a cancel arrived first.
    pub(crate) fn commit(&self) -> Result<(), SyncError> {
        let mut slot = locked(&self.slot);
        if let Some(holder) = slot
            .holder
            .as_mut()
            .filter(|holder| holder.ticket == self.ticket)
        {
            if holder.cancelled {
                return Err(cancelled());
            }
            holder.committed = true;
        }
        Ok(())
    }
}

impl Drop for Transfer {
    fn drop(&mut self) {
        let mut slot = locked(&self.slot);
        if slot
            .holder
            .as_ref()
            .is_some_and(|holder| holder.ticket == self.ticket)
        {
            slot.holder = None;
        }
    }
}

/// How far a transfer is (spec §5.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub(crate) struct TransferProgress {
    pub(crate) received: u64,
    pub(crate) total: Option<u64>,
}

type Sender = Box<dyn Fn(TransferProgress) + Send + Sync>;
type Clock = Box<dyn Fn() -> Instant + Send + Sync>;

/// The progress messages of one transfer: a first one with `received = 0`, then at
/// most one per 250 ms, never decreasing and never complete, then one with
/// `received = total` from [`Self::finish`].
pub(crate) struct Progress {
    sender: Sender,
    clock: Clock,
    /// When the last message went out; `None` before the first.
    last: Mutex<Option<(Instant, u64)>>,
}

impl Progress {
    pub(crate) fn new(
        sender: impl Fn(TransferProgress) + Send + Sync + 'static,
        clock: impl Fn() -> Instant + Send + Sync + 'static,
    ) -> Self {
        Self {
            sender: Box::new(sender),
            clock: Box::new(clock),
            last: Mutex::new(None),
        }
    }

    /// Note that `received` bytes have arrived. The total is the `declared`
    /// Content-Length, else unknown.
    pub(crate) fn observe(&self, received: u64, total: Option<u64>) {
        let now = (self.clock)();
        let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        let (at, sent) = *last.get_or_insert_with(|| {
            (self.sender)(TransferProgress { received: 0, total });
            (now, 0)
        });
        let complete = total.is_some_and(|total| received >= total);
        if received > sent && !complete && now.duration_since(at) >= PROGRESS_INTERVAL {
            (self.sender)(TransferProgress { received, total });
            *last = Some((now, received));
        }
    }

    /// Report the whole transfer of `size` bytes.
    pub(crate) fn finish(&self, size: u64) {
        let total = Some(size);
        let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        if last.is_none() {
            (self.sender)(TransferProgress { received: 0, total });
        }
        (self.sender)(TransferProgress {
            received: size,
            total,
        });
        *last = Some(((self.clock)(), size));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_http::SyncErrorCode;
    use std::future::pending;

    const OPEN: &str = "open-0001";

    fn refused(transfers: &RemoteTransfers, id: &str) -> SyncErrorCode {
        transfers.admit(id).err().expect("refused").code
    }

    fn status(transfers: &RemoteTransfers, id: &str) -> serde_json::Value {
        serde_json::to_value(transfers.cancel(id).unwrap()).unwrap()
    }

    #[test]
    fn one_slot_refuses_a_second_holder_until_the_first_is_dropped() {
        let transfers = RemoteTransfers::default();
        let holder = transfers.admit(OPEN).unwrap();
        assert_eq!(refused(&transfers, "open-0002"), SyncErrorCode::Contention);
        drop(holder);
        drop(transfers.admit("open-0002").unwrap());
    }

    #[test]
    fn cancel_reaches_only_the_active_uncommitted_transfer() {
        let transfers = RemoteTransfers::default();
        assert_eq!(status(&transfers, OPEN)["status"], "not-running");
        let open = transfers.admit(OPEN).unwrap();
        assert_eq!(status(&transfers, "open-0002")["status"], "not-running");
        assert_eq!(status(&transfers, OPEN)["status"], "cancelling");
        assert_eq!(status(&transfers, OPEN)["status"], "cancelling");
        assert_eq!(open.commit().unwrap_err().code, SyncErrorCode::Cancelled);
        drop(open);
        assert_eq!(status(&transfers, OPEN)["status"], "not-running");
        let done = transfers.admit(OPEN).unwrap();
        done.commit().unwrap();
        assert_eq!(status(&transfers, OPEN)["status"], "not-running");
    }

    #[test]
    fn a_cancel_drops_the_running_work() {
        let transfers = RemoteTransfers::default();
        let open = transfers.admit(OPEN).unwrap();
        let mut work = Box::pin(open.run(pending::<Result<(), SyncError>>()));
        let waker = std::task::Waker::noop();
        let mut context = std::task::Context::from_waker(waker);
        assert!(work.as_mut().poll(&mut context).is_pending());
        transfers.cancel(OPEN).unwrap();
        match work.as_mut().poll(&mut context) {
            Poll::Ready(Err(error)) => assert_eq!(error.code, SyncErrorCode::Cancelled),
            _ => panic!("the cancelled transfer ends"),
        }
    }

    #[test]
    fn malformed_ids_are_invalid_requests() {
        let transfers = RemoteTransfers::default();
        let long = "a".repeat(65);
        for id in ["", "seven77", "has/slash-1", "ünicode-12", long.as_str()] {
            assert_eq!(
                refused(&transfers, id),
                SyncErrorCode::InvalidRequest,
                "{id}"
            );
            assert_eq!(
                transfers.cancel(id).unwrap_err().code,
                SyncErrorCode::InvalidRequest
            );
        }
    }

    type Sent = Arc<Mutex<Vec<(u64, Option<u64>)>>>;

    fn progress() -> (Progress, Sent, Arc<Mutex<Instant>>) {
        let sent: Sent = Arc::default();
        let now = Arc::new(Mutex::new(Instant::now()));
        let (log, clock) = (Arc::clone(&sent), Arc::clone(&now));
        let progress = Progress::new(
            move |message: TransferProgress| {
                log.lock().unwrap().push((message.received, message.total));
            },
            move || *clock.lock().unwrap(),
        );
        (progress, sent, now)
    }

    fn advance(now: &Mutex<Instant>, millis: u64) {
        *now.lock().unwrap() += Duration::from_millis(millis);
    }

    #[test]
    fn progress_starts_at_zero_is_throttled_and_completes_only_when_finished() {
        let (progress, sent, now) = progress();
        progress.observe(0, Some(30));
        advance(&now, 100);
        progress.observe(10, Some(30));
        advance(&now, 150);
        progress.observe(20, Some(30));
        advance(&now, 250);
        progress.observe(30, Some(30));
        assert_eq!(*sent.lock().unwrap(), [(0, Some(30)), (20, Some(30))]);
        progress.finish(30);
        assert_eq!(sent.lock().unwrap().last(), Some(&(30, Some(30))));
        assert_eq!(sent.lock().unwrap().len(), 3);
    }

    #[test]
    fn progress_total_is_the_declared_length_or_none() {
        for (declared, total) in [(Some(40), Some(40)), (None, None)] {
            let (progress, sent, now) = progress();
            progress.observe(0, declared);
            advance(&now, 250);
            progress.observe(10, declared);
            assert_eq!(*sent.lock().unwrap(), [(0, total), (10, total)]);
        }
    }

    #[test]
    fn progress_of_an_unobserved_read_still_starts_at_zero() {
        let (progress, sent, _) = progress();
        progress.finish(5);
        assert_eq!(*sent.lock().unwrap(), [(0, Some(5)), (5, Some(5))]);
    }
}
