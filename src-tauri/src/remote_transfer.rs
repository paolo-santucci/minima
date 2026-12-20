// SPDX-License-Identifier: MPL-2.0
//! The one download slot of the remote files (spec §5.1, §5.3): who holds it, how a
//! transfer is cancelled and how its progress is reported.
//!
//! This module owns admission only; what is transferred is
//! [`crate::remote_read`]'s job. A transfer holds up to 50 MiB, again as base64
//! (see `remote_read_commands`), so there is one slot and no queue: a second
//! request is `contention`. The exception is an `open` meeting an `extraction`:
//! the extraction is cancelled and the open takes the slot as soon as the
//! extraction's [`Transfer`] is dropped.
//!
//! Cancelling drops the future given to [`Transfer::run`], which closes the HTTP
//! body stream. [`Transfer::commit`] is the point of no return: after it a cancel
//! answers `not-running`, before it a cancelled transfer records nothing.
//!
//! The mutex is never held across an `await` or while a future is polled.

use crate::sync_http::{SyncError, SyncErrorCode};
use serde::{Deserialize, Serialize};
use std::future::{poll_fn, Future};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Poll, Waker};
use std::time::{Duration, Instant};

/// The shortest time between two progress messages while bytes arrive.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

/// Why a transfer wants the slot. An `open` (a tap) pre-empts an `extraction`
/// (reading titles).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Purpose {
    Open,
    #[default]
    Extraction,
}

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

/// One transfer that holds, or waits for, the slot.
struct Entry {
    ticket: u64,
    id: Option<String>,
    purpose: Purpose,
    cancelled: bool,
    committed: bool,
    waker: Option<Waker>,
}

impl Entry {
    fn cancel(&mut self) {
        self.cancelled = true;
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
    }
}

#[derive(Default)]
struct Slot {
    tickets: u64,
    holder: Option<Entry>,
    /// The `open` that waits for a pre-empted extraction to end.
    queued: Option<Entry>,
}

impl Slot {
    fn entries(&mut self) -> impl Iterator<Item = &mut Entry> {
        self.holder.iter_mut().chain(self.queued.iter_mut())
    }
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
    /// Take the slot. Waits only when an `open` pre-empts an `extraction`.
    ///
    /// # Errors
    ///
    /// `invalid-request` for a malformed or already active id, `contention` when
    /// the slot is busy, `cancelled` when the wait was cancelled.
    pub(crate) async fn admit(
        &self,
        purpose: Purpose,
        id: Option<&str>,
    ) -> Result<Transfer, SyncError> {
        if let Some(id) = id {
            validate_id(id)?;
        }
        let transfer = self.enter(purpose, id)?;
        poll_fn(|context| {
            let mut slot = locked(&transfer.slot);
            let slot = &mut *slot;
            if let Some(entry) = slot.queued.as_mut() {
                if entry.ticket == transfer.ticket {
                    if entry.cancelled {
                        return Poll::Ready(Err(cancelled()));
                    }
                    entry.waker = Some(context.waker().clone());
                    return Poll::Pending;
                }
            }
            Poll::Ready(Ok(()))
        })
        .await?;
        Ok(transfer)
    }

    /// Become the holder, or the queued `open` behind an extraction. The returned
    /// guard gives the position up when dropped.
    fn enter(&self, purpose: Purpose, id: Option<&str>) -> Result<Transfer, SyncError> {
        let mut slot = locked(&self.slot);
        if id.is_some() && slot.entries().any(|entry| entry.id.as_deref() == id) {
            return Err(SyncError::new(SyncErrorCode::InvalidRequest));
        }
        slot.tickets += 1;
        let entry = Entry {
            ticket: slot.tickets,
            id: id.map(str::to_owned),
            purpose,
            cancelled: false,
            committed: false,
            waker: None,
        };
        let ticket = entry.ticket;
        let queue_is_free = slot.queued.is_none();
        match slot.holder.as_mut() {
            None => slot.holder = Some(entry),
            Some(holder)
                if purpose == Purpose::Open
                    && holder.purpose == Purpose::Extraction
                    && queue_is_free =>
            {
                holder.cancel();
                slot.queued = Some(entry);
            }
            Some(_) => return Err(SyncError::new(SyncErrorCode::Contention)),
        }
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
        let target = slot
            .entries()
            .find(|entry| entry.id.as_deref() == Some(id) && !entry.committed);
        let status = match target {
            Some(entry) => {
                entry.cancel();
                CancelStatus::Cancelling
            }
            None => CancelStatus::NotRunning,
        };
        Ok(CancelReply { status })
    }
}

/// The slot, held. Dropping it frees the slot and admits a queued `open`.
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
                if let Some(entry) = slot.entries().find(|entry| entry.ticket == self.ticket) {
                    if entry.cancelled && !entry.committed {
                        return Poll::Ready(Err(cancelled()));
                    }
                    entry.waker = Some(context.waker().clone());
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
        if let Some(entry) = slot.entries().find(|entry| entry.ticket == self.ticket) {
            if entry.cancelled {
                return Err(cancelled());
            }
            entry.committed = true;
        }
        Ok(())
    }
}

impl Drop for Transfer {
    fn drop(&mut self) {
        let mut slot = locked(&self.slot);
        let slot = &mut *slot;
        if slot
            .holder
            .as_ref()
            .is_some_and(|e| e.ticket == self.ticket)
        {
            slot.holder = slot.queued.take();
            if let Some(waker) = slot.holder.as_mut().and_then(|e| e.waker.take()) {
                waker.wake();
            }
        } else if slot
            .queued
            .as_ref()
            .is_some_and(|e| e.ticket == self.ticket)
        {
            slot.queued = None;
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
/// `received = total` from [`Self::finish`], which only a whole read calls.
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
    /// Content-Length, else the `listed` size, else unknown.
    pub(crate) fn observe(&self, received: u64, declared: Option<u64>, listed: Option<u64>) {
        let total = declared.or(listed);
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
    use std::future::{pending, Future};
    use std::pin::pin;
    use std::sync::Arc;
    use std::task::{Context, Poll, Wake, Waker};

    struct Idle;
    impl Wake for Idle {
        fn wake(self: Arc<Self>) {}
    }

    fn poll_once<F: Future + Unpin>(future: &mut F) -> Poll<F::Output> {
        let waker = Waker::from(Arc::new(Idle));
        std::pin::Pin::new(future).poll(&mut Context::from_waker(&waker))
    }

    fn admitted(transfers: &RemoteTransfers, purpose: Purpose, id: Option<&str>) -> Transfer {
        match poll_once(&mut pin!(transfers.admit(purpose, id))) {
            Poll::Ready(Ok(transfer)) => transfer,
            _ => panic!("admitted at once"),
        }
    }

    fn refused(transfers: &RemoteTransfers, purpose: Purpose, id: Option<&str>) -> SyncErrorCode {
        match poll_once(&mut pin!(transfers.admit(purpose, id))) {
            Poll::Ready(Err(error)) => error.code,
            _ => panic!("refused at once"),
        }
    }

    fn status(transfers: &RemoteTransfers, id: &str) -> serde_json::Value {
        serde_json::to_value(transfers.cancel(id).unwrap()).unwrap()
    }

    #[test]
    fn one_slot_refuses_a_second_holder_and_any_extraction() {
        use Purpose::{Extraction, Open};
        for (held, wanted) in [(Open, Open), (Open, Extraction), (Extraction, Extraction)] {
            let transfers = RemoteTransfers::default();
            let holder = admitted(&transfers, held, None);
            assert_eq!(refused(&transfers, wanted, None), SyncErrorCode::Contention);
            drop(holder);
            drop(admitted(&transfers, wanted, None));
        }
    }

    #[test]
    fn an_open_preempts_an_extraction_and_reserves_the_slot() {
        let transfers = RemoteTransfers::default();
        let extraction = admitted(&transfers, Purpose::Extraction, Some("extract-1"));
        let mut read = Box::pin(extraction.run(pending::<Result<(), SyncError>>()));
        assert!(poll_once(&mut read).is_pending());

        let mut open = Box::pin(transfers.admit(Purpose::Open, Some("open-0001")));
        assert!(poll_once(&mut open).is_pending(), "waits for the slot");
        match poll_once(&mut read) {
            Poll::Ready(Err(error)) => assert_eq!(error.code, SyncErrorCode::Cancelled),
            _ => panic!("the extraction is cancelled"),
        }
        assert_eq!(
            refused(&transfers, Purpose::Extraction, None),
            SyncErrorCode::Contention
        );
        assert_eq!(
            refused(&transfers, Purpose::Open, None),
            SyncErrorCode::Contention
        );

        drop(read);
        drop(extraction);
        let open = match poll_once(&mut open) {
            Poll::Ready(Ok(transfer)) => transfer,
            _ => panic!("the open is admitted once the extraction has ended"),
        };
        assert!(open.commit().is_ok());
    }

    #[test]
    fn a_queued_open_can_be_cancelled_or_dropped_without_holding_the_slot() {
        let transfers = RemoteTransfers::default();
        let extraction = admitted(&transfers, Purpose::Extraction, None);
        let mut open = Box::pin(transfers.admit(Purpose::Open, Some("open-0001")));
        assert!(poll_once(&mut open).is_pending());
        assert_eq!(status(&transfers, "open-0001")["status"], "cancelling");
        match poll_once(&mut open) {
            Poll::Ready(Err(error)) => assert_eq!(error.code, SyncErrorCode::Cancelled),
            _ => panic!("the queued open is cancelled"),
        }
        drop(open);
        let mut again = Box::pin(transfers.admit(Purpose::Open, Some("open-0002")));
        assert!(poll_once(&mut again).is_pending());
        drop(again);
        drop(extraction);
        drop(admitted(&transfers, Purpose::Extraction, None));
    }

    #[test]
    fn cancel_reaches_only_the_active_uncommitted_transfer() {
        let transfers = RemoteTransfers::default();
        assert_eq!(status(&transfers, "open-0001")["status"], "not-running");
        let open = admitted(&transfers, Purpose::Open, Some("open-0001"));
        assert_eq!(status(&transfers, "open-0002")["status"], "not-running");
        assert_eq!(status(&transfers, "open-0001")["status"], "cancelling");
        assert_eq!(status(&transfers, "open-0001")["status"], "cancelling");
        assert_eq!(open.commit().unwrap_err().code, SyncErrorCode::Cancelled);
        drop(open);
        assert_eq!(status(&transfers, "open-0001")["status"], "not-running");
        let done = admitted(&transfers, Purpose::Open, Some("open-0001"));
        done.commit().unwrap();
        assert_eq!(status(&transfers, "open-0001")["status"], "not-running");
    }

    #[test]
    fn malformed_and_active_ids_are_invalid_requests() {
        let transfers = RemoteTransfers::default();
        let long = "a".repeat(65);
        for id in ["", "seven77", "has/slash-1", "ünicode-12", long.as_str()] {
            assert_eq!(
                refused(&transfers, Purpose::Open, Some(id)),
                SyncErrorCode::InvalidRequest,
                "{id}"
            );
            assert_eq!(
                transfers.cancel(id).unwrap_err().code,
                SyncErrorCode::InvalidRequest
            );
        }
        let _holder = admitted(
            &transfers,
            Purpose::Extraction,
            Some("a".repeat(64).as_str()),
        );
        for purpose in [Purpose::Open, Purpose::Extraction] {
            assert_eq!(
                refused(&transfers, purpose, Some("a".repeat(64).as_str())),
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
        progress.observe(0, Some(30), None);
        advance(&now, 100);
        progress.observe(10, Some(30), None);
        advance(&now, 150);
        progress.observe(20, Some(30), None);
        advance(&now, 250);
        progress.observe(30, Some(30), None);
        assert_eq!(*sent.lock().unwrap(), [(0, Some(30)), (20, Some(30))]);
        progress.finish(30);
        assert_eq!(sent.lock().unwrap().last(), Some(&(30, Some(30))));
        assert_eq!(sent.lock().unwrap().len(), 3);
    }

    #[test]
    fn progress_total_is_the_declared_length_else_the_listed_size_else_none() {
        for (declared, listed, total) in [
            (Some(40), Some(30), Some(40)),
            (None, Some(30), Some(30)),
            (None, None, None),
        ] {
            let (progress, sent, now) = progress();
            progress.observe(0, declared, listed);
            advance(&now, 250);
            progress.observe(10, declared, listed);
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
