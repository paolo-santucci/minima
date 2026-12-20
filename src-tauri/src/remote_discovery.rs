// SPDX-License-Identifier: MPL-2.0
//! Remote discovery (LIB-008): listing the approved remote folder for EPUBs and
//! recording them in [`crate::remote_files_store`].
//!
//! This is the one place that knows how a provider lists a folder. It builds the
//! listing requests natively (the [`NativeRequest`]s are crate-private values that
//! are never deserialised from IPC), sends them through the same gates as every
//! other provider request ([`SyncRequestState::native_send`]: session generation,
//! approved row, destination, consent, one credential load), reads the reply with a
//! per-call byte limit and records what it found. The WebView can only start a run
//! and page through the result; it never sees a token, a header or a raw reply.
//!
//! The pure parts live in submodules: `paths` (the path rules), `dropbox` and
//! `webdav` (request builders and reply reading). The commands that expose this to
//! the WebView are in `remote_discovery_commands.rs`. This file is the driver: it
//! decides what to request next, and each store transaction is one function whose
//! body shows its own lock, transaction and commit. SQLite and XML work runs on
//! the blocking pool, never on the async runtime.
//!
//! Nothing here is called by the sync cycle yet: the commands exist, are tested
//! and are registered, and production activation waits for the owner's consent
//! decision.
//!
//! # What is recorded
//!
//! Every regular file whose name ends in `.epub` (any case), except names that
//! start with a dot and Minima's own journal and `minima-book-v1-*` objects, at a
//! path that passes `paths::is_safe_remote_path`. The revision is the Dropbox `rev`
//! or a WebDAV strong ETag. A WebDAV file with a weak or missing ETag is recorded
//! as `unsupported` with no provisional identity.
//!
//! # What cannot be recorded is never read as deleted
//!
//! Some entries are dropped by rule (another file type, a hidden name, Minima's
//! own objects, an unsafe path). Others cannot be recorded for a reason of their
//! data: an EPUB with no readable size, a Dropbox file entry with no path to place
//! it, a WebDAV child the server answered for with a failure of its own. They are
//! counted, and a path whose entry was dropped this way keeps whatever row it had:
//! a WebDAV walk stamps the path (and everything under it) as seen, ends as
//! `partial` and promotes no ETag; a Dropbox full listing that meets one stops
//! being a sweep from that page on (the cursor is saved without the marker, so a
//! resumed run is incremental too) and ends as `partial`. (A Dropbox file entry
//! that has no paths at all counts as unrecordable too: its name is unknown, so
//! it may be an EPUB.) The rule "file entries were seen but none recorded" is
//! covered by this counting rather than stated separately.
//!
//! # Case
//!
//! Dropbox paths are case-insensitive, so deletions and the folder prefix are
//! compared in Rust on case-folded paths (`remote_files_store::fold_case`), never
//! with SQLite's `lower`, which folds ASCII only and would miss every non-ASCII
//! name. A `deleted` entry for the approved folder itself retires every row of the
//! provider by the usual rule. A case-only rename reaches the listing as a changed
//! file and leaves one stale duplicate row until the next full listing: accepted,
//! because it can lose no link.
//!
//! # Scope
//!
//! Saved progress (a Dropbox cursor, WebDAV collection ETags, a walk in progress)
//! belongs to one destination and one approved grant ([`SyncRequestState::approved_scope`]).
//! A run under another scope discards it and lists in full, and a full listing ends
//! in a sweep: that is how a changed folder or account drops what the old one
//! listed.
//!
//! # Bounds (LIB-008)
//!
//! At most 16 levels below the folder, 50,000 listed entries, 10,000 EPUBs and 4 MiB
//! of multistatus per collection.
//!
//! - The **EPUB bound** is the library size. It counts distinct paths, and during a
//!   listing that will sweep only the paths that listing has stamped: a renamed
//!   file's old row is about to be retired and does not count. Crossing it rolls
//!   back the page or collection that crossed it, keeps everything before it,
//!   forgets the listing in progress (resuming from the same point could only
//!   repeat the verdict, and a library that later shrinks must be able to pass) and
//!   ends the run with the `library-too-large` notice. An incremental Dropbox
//!   update is judged at the end of its listing instead, because a rename arrives
//!   as two entries that may sit on different pages.
//! - The **entry bound** and the request cap are **per run**: they stop a run, not
//!   a library. The listing is resumable (a Dropbox cursor, a persisted WebDAV
//!   walk), so the next run continues and a large library converges over several
//!   runs. The entry bound ends the run as `bound-reached` with the notice; the
//!   request cap and the wall-time budget end it as `partial`. The entry count is
//!   not persisted with the cursor: a run's count starts at zero.
//! - A **multistatus** over its byte or element bound: for the folder itself it
//!   ends the run like the EPUB bound; for a collection below it, the collection is
//!   left as it was (its rows stay, no ETag is promoted), the walk goes on and ends
//!   as `partial` with the `library-too-large` notice.
//! - A single reply (a Dropbox page, a WebDAV collection) that is over the entry
//!   bound on its own, as the first of a run, is applied anyway and the run stops
//!   after it: refusing it would leave the cursor or queue in place and every later
//!   run would meet it again.
//! - The saved walk and the saved ETag map are bounded too: at most 10,000 queued
//!   collections and 20,000 ETags, and 8 MiB of JSON. A walk over the bytes is saved
//!   without its ETags (and promotes none); a saved walk or ETag map that is over a
//!   bound or does not parse is dropped, never trusted, and the walk starts over from
//!   the folder with a full sweep.
//! - A **file or collection deeper than 16 levels** is left out and raises the
//!   notice, but the rest of the listing completes: one deep branch must not hide
//!   every other book for ever.
//!
//! # Dropbox
//!
//! `files/list_folder` with `recursive: true`, continued page by page with
//! `list_folder/continue`. A page's rows and its cursor are written in one
//! transaction, so an interrupted run resumes after the last page that was fully
//! recorded. A cursor with no full listing in progress is an incremental update:
//! it adds and changes files, and applies `deleted` entries (before the same page's
//! files, so a file that is deleted and re-added within a page survives). A full
//! listing (the first, or the restart after a `reset` error) stamps every row it
//! sees with a marker and, when it ends, retires the rows it did not see.
//!
//! # WebDAV
//!
//! `PROPFIND` with `Depth: 1`, breadth first, over a persisted walk: the queue of
//! collections still to list, the collection ETags found so far and the flags
//! raised live in `discovery_state`, so a run that ends early (time, requests, an
//! error) is resumed by the next one and the walk converges. Rows are stamped with
//! the walk's marker; only when the queue is empty are the unseen rows retired and
//! the collected ETags promoted to the saved ones. The walk is saved after 32
//! collections, after 1 MiB of replies or after 5 seconds, whichever comes first,
//! and at every exit; time comes from [`ListingPort::now`], so tests inject it.
//!
//! - A reply must name the collection that was asked for; a reply that does not
//!   (a proxy that rewrote the base path) is `provider-request-failed` before
//!   anything is recorded, swept or saved.
//! - A collection below the folder that answers 403, 404 or 423, or whose
//!   listing had entries but every one was refused, is skipped: its rows are
//!   stamped so they stay, its ETag is not saved, and the walk goes on and ends as
//!   `partial`. The folder itself failing is an error (404 is
//!   `webdav-folder-unusable`, 403 is `reauthorization-required`).
//! - An unchanged collection ETag skips that collection and everything below it
//!   (its rows are stamped as seen). That is sound only on servers that change a
//!   collection's ETag when anything below it changes (Nextcloud and ownCloud do; a
//!   plain `mod_dav` does not), which is why the skip never applies to the folder
//!   itself and is limited in time. The limit is seven days from the last walk
//!   that listed *every* collection itself (`last_full_verification_at`), not from
//!   the last walk: a walk that only skips would otherwise renew the trust for ever.
//!   A time in the future counts as stale. The skip is also off for the next walk
//!   after one that skipped a collection, or that saw more than 20,000 ETags.

mod dropbox;
#[cfg(test)]
mod fixtures;
mod paths;
mod webdav;

pub(crate) use paths::{is_safe_remote_path, validate_identity};

use crate::ipc_support::storage;
use crate::remote_files_store::{
    abandon_progress, bind_scope, count_epubs, count_pending, finish_listing, finish_walk,
    load_range_support, load_state, mark_listing_complete, new_marker, record_range_support,
    retire_all, retire_paths, retire_unseen, save_cursor, save_walk, touch_subtree, upsert_listed,
    ListedFile, RemoteFilesStore, Upsert,
};
use crate::sync_http::{NativeReply, NativeRequest, SyncError, SyncErrorCode};
use crate::sync_provider::ProviderKind;
use reqwest::Url;
use rusqlite::Transaction;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::future::Future;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use webdav::ListingError;

const MAX_DEPTH: usize = 16;
const MAX_ENTRIES: u32 = 50_000;
const MAX_EPUBS: u32 = 10_000;
/// Requests in one run. Entries are bounded too; this stops a server that keeps
/// answering with empty pages.
const MAX_REQUESTS: u32 = 10_000;
/// Collections waiting in a persisted walk; the walk is rewritten on every
/// checkpoint, so its size is bounded.
const MAX_QUEUED: usize = 10_000;
/// Collection ETags kept by a walk or saved by a completed one. Past it a walk
/// stops recording them and saves none (its next walk lists everything again).
const MAX_ETAGS: usize = 20_000;
/// The largest persisted walk, and the largest saved ETag map, that is written or
/// read back. A larger one is dropped, never trusted.
const MAX_WALK_BYTES: usize = 8 * 1024 * 1024;
/// A running walk is saved after this many collections, after this many bytes of
/// replies or after this long, whichever comes first, besides when a run ends.
const CHECKPOINT_EVERY: u32 = 32;
const CHECKPOINT_BYTES: usize = 1024 * 1024;
const CHECKPOINT_INTERVAL: Duration = Duration::from_secs(5);
/// Saved collection ETags are trusted this many days after the last walk that
/// listed every collection itself (a walk that only skips renews nothing).
const ETAG_MAX_AGE_DAYS: f64 = 7.0;

/// The store as the driver holds it: one connection behind a lock, shared with the
/// blocking pool. The lock is taken inside each transaction function and never
/// held across a request.
///
/// A poisoned lock is recovered with `PoisonError::into_inner` at every use. What
/// the lock guards is a connection handle: a transaction that was open when a
/// thread unwound is rolled back when its guard drops, so a poisoned lock never
/// guards a half-applied write, and refusing it would only make one panic end
/// discovery for the rest of the process.
pub(crate) type SharedStore = Arc<Mutex<RemoteFilesStore>>;

fn provider_failed() -> SyncError {
    SyncError::new(SyncErrorCode::ProviderRequestFailed)
}

fn cancelled() -> SyncError {
    SyncError::new(SyncErrorCode::Cancelled)
}

/// The bounds of one run. Production uses [`PRODUCTION`]; tests shrink them.
#[derive(Debug, Clone, Copy)]
pub(crate) struct DiscoveryLimits {
    pub(crate) budget: Duration,
    pub(crate) max_depth: usize,
    pub(crate) max_entries: u32,
    pub(crate) max_epubs: u32,
    pub(crate) max_requests: u32,
}

impl DiscoveryLimits {
    pub(crate) const PRODUCTION: Self = Self {
        budget: Duration::from_secs(90),
        max_depth: MAX_DEPTH,
        max_entries: MAX_ENTRIES,
        max_epubs: MAX_EPUBS,
        max_requests: MAX_REQUESTS,
    };
}

/// How a run ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum DiscoveryStatus {
    /// The listing finished and nothing was left out.
    Complete,
    /// The run stopped early (time, requests) or a collection could not be read;
    /// the next run resumes or retries.
    Partial,
    /// A bound of LIB-008 was reached; see [`DiscoveryReport::notice`].
    BoundReached,
}

/// What one run found. The counts are rows, not requests.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiscoveryReport {
    status: DiscoveryStatus,
    added: u32,
    changed: u32,
    removed: u32,
    /// Listed files that still wait for their metadata.
    pending_extraction: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    notice: Option<SyncErrorCode>,
    /// Whether ranged reads of the folder work (DAV-005), so the extraction can
    /// skip straight to the transient full download when they do not. Absent
    /// while unknown. Filled by [`with_range_reads`](Self::with_range_reads), not by
    /// the listing, which has nothing to say about it.
    #[serde(skip_serializing_if = "Option::is_none")]
    range_reads: Option<bool>,
}

impl DiscoveryReport {
    /// The report with what the connection probe recorded about ranged reads.
    pub(crate) fn with_range_reads(self, range_reads: Option<bool>) -> Self {
        Self {
            range_reads,
            ..self
        }
    }
}

/// Where a provider's listing stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stop {
    /// The listing is finished.
    Complete,
    /// The wall-time budget or the request cap ended the run; it resumes.
    Paused,
    /// The per-run entry bound ended the run; it resumes.
    EntryCap,
    /// The library bound or a multistatus bound ended the run; the listing in
    /// progress was forgotten.
    TooLarge,
}

/// Row changes of one transaction, added to the run only once it commits.
#[derive(Debug, Default, Clone, Copy)]
struct Tally {
    added: u32,
    changed: u32,
    removed: u32,
}

impl Tally {
    fn record(&mut self, outcome: Upsert) {
        match outcome {
            Upsert::Added => self.added += 1,
            Upsert::Changed => self.changed += 1,
            Upsert::Unchanged => {}
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Admit {
    Go,
    OutOfTime,
    OutOfRequests,
}

/// The counters and bounds of one run.
struct Run<'a> {
    limits: &'a DiscoveryLimits,
    started: Instant,
    requests: u32,
    entries: u32,
    total: Tally,
    /// A file or collection was left out because it is deeper than the bound.
    too_deep: bool,
    /// A collection or file could not be read or recorded and was left as it was.
    skipped: bool,
    /// A collection below the folder was over the multistatus bound and was left
    /// as it was.
    oversize: bool,
}

/// Whether the entries of one reply fit the run's entry bound.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EntryFit {
    Fits,
    /// Over the bound with earlier work already done in this run: stop before it
    /// and let the next run do it.
    Exceeds,
    /// Over the bound on its own, as the first reply of the run. It is applied
    /// anyway and the run stops after it: refusing it would leave the cursor in
    /// place and make every later run meet the same reply.
    ExceedsAlone,
}

impl<'a> Run<'a> {
    fn new(limits: &'a DiscoveryLimits, now: Instant) -> Self {
        Self {
            limits,
            started: now,
            requests: 0,
            entries: 0,
            total: Tally::default(),
            too_deep: false,
            skipped: false,
            oversize: false,
        }
    }

    /// Whether another request may be sent: the request cap and the wall-time
    /// budget are both checked before every one. `now` is the port's clock.
    fn admit(&mut self, now: Instant) -> Admit {
        if self.requests >= self.limits.max_requests {
            return Admit::OutOfRequests;
        }
        if now.saturating_duration_since(self.started) >= self.limits.budget {
            return Admit::OutOfTime;
        }
        self.requests += 1;
        Admit::Go
    }

    /// Count listed entries against the per-run bound.
    fn count_entries(&mut self, listed: usize) -> EntryFit {
        let before = self.entries;
        self.entries = before.saturating_add(u32::try_from(listed).unwrap_or(u32::MAX));
        match (self.entries <= self.limits.max_entries, before) {
            (true, _) => EntryFit::Fits,
            (false, 0) => EntryFit::ExceedsAlone,
            (false, _) => EntryFit::Exceeds,
        }
    }

    fn commit(&mut self, tally: Tally) {
        self.total.added += tally.added;
        self.total.changed += tally.changed;
        self.total.removed += tally.removed;
    }
}

/// Where listing requests go. The production port is the native transport; a
/// test injects a scripted one, so no run needs a network.
pub(crate) trait ListingPort {
    /// Send one native request, reading at most `limit` bytes of the reply.
    ///
    /// An implementation re-checks the session generation around the request, so
    /// a disconnect or a cancellation ends the run with `stale-session`.
    fn send(
        &self,
        request: &NativeRequest,
        limit: usize,
    ) -> impl Future<Output = Result<NativeReply, SyncError>> + Send;

    /// Whether the user asked this run to stop. Asked before every request, so a
    /// cancelled run sends no further one; what it already received is committed.
    fn cancelled(&self) -> bool {
        false
    }

    /// The current time, for the wall-time budget and the walk's checkpoints. A
    /// test injects a virtual clock so no budget depends on the machine's speed.
    fn now(&self) -> Instant {
        Instant::now()
    }
}

/// List the approved folder and record the EPUBs found.
///
/// `scope` names what saved progress belongs to (see the module docs) and
/// `destination` is the canonical folder of the approved row. The store lock is
/// taken only inside each transaction function and is never held across a request.
///
/// # Errors
///
/// Returns the port's error (`stale-session`, `reauthorization-required`, the
/// provider and transport codes), `provider-request-failed` for a reply that is
/// not a listing, `webdav-folder-unusable` for a missing folder and
/// `storage-error`; `cancelled` once [`ListingPort::cancelled`] says so. Rows
/// committed before the error stay, and a Dropbox cursor stays in step with them.
///
/// The listing is marked complete only by a run that returns a `complete` report:
/// binding the scope at its start marked it incomplete, so every other way out
/// leaves it so.
pub(crate) async fn discover<P: ListingPort>(
    port: &P,
    store: &SharedStore,
    kind: ProviderKind,
    scope: &str,
    destination: &str,
    limits: &DiscoveryLimits,
) -> Result<DiscoveryReport, SyncError> {
    let mut run = Run::new(limits, port.now());
    let stop = match kind {
        ProviderKind::Dropbox => {
            discover_dropbox(port, store, scope, destination, &mut run).await?
        }
        ProviderKind::Webdav => discover_webdav(port, store, scope, destination, &mut run).await?,
    };
    let pending_extraction = pending_count(store, kind).await?;
    let status = match stop {
        Stop::Paused => DiscoveryStatus::Partial,
        Stop::EntryCap | Stop::TooLarge => DiscoveryStatus::BoundReached,
        Stop::Complete if run.too_deep => DiscoveryStatus::BoundReached,
        Stop::Complete if run.skipped => DiscoveryStatus::Partial,
        Stop::Complete => DiscoveryStatus::Complete,
    };
    // A cancel that arrived during the last request found nothing left to stop;
    // the run is still rejected and its listing is not marked complete.
    if port.cancelled() {
        return Err(cancelled());
    }
    if status == DiscoveryStatus::Complete {
        record_complete_listing(store, kind).await?;
    }
    let bounded = matches!(stop, Stop::EntryCap | Stop::TooLarge) || run.too_deep || run.oversize;
    Ok(DiscoveryReport {
        status,
        added: run.total.added,
        changed: run.total.changed,
        removed: run.total.removed,
        pending_extraction,
        notice: bounded.then_some(SyncErrorCode::LibraryTooLarge),
        range_reads: None,
    })
}

// ---------------------------------------------------------------------------
// Dropbox
// ---------------------------------------------------------------------------

/// Where a Dropbox run starts.
struct DropboxStart {
    cursor: Option<String>,
    /// The marker of the full listing in progress; `None` for an incremental update.
    full: Option<String>,
    /// The marker rows are stamped with.
    stamp: String,
    /// Rows retired because the scope changed (see [`bind_scope`]).
    rebound: u32,
}

/// One Dropbox page to record, with what its transaction needs.
struct PageCommit {
    destination: String,
    entries: Vec<dropbox::Entry>,
    cursor: String,
    finished: bool,
    full: Option<String>,
    stamp: String,
    max_depth: usize,
    max_epubs: u32,
}

enum PageOutcome {
    Committed {
        tally: Tally,
        too_deep: bool,
        /// File entries that could not be recorded (see [`PageApplied`]). A full
        /// listing that met one is no longer a sweep: the page was saved with its
        /// cursor but without the marker.
        unrecordable: u32,
        /// An incremental update ended over the library bound.
        over_bound: bool,
    },
    /// A listing that will sweep crossed the library bound; the page was rolled back.
    OverBound,
}

async fn discover_dropbox<P: ListingPort>(
    port: &P,
    store: &SharedStore,
    scope: &str,
    destination: &str,
    run: &mut Run<'_>,
) -> Result<Stop, SyncError> {
    let DropboxStart {
        mut cursor,
        mut full,
        mut stamp,
        rebound,
    } = begin_dropbox_run(store, scope).await?;
    run.commit(Tally {
        removed: rebound,
        ..Tally::default()
    });
    let mut request = match &cursor {
        Some(cursor) => dropbox::list_continue(cursor),
        None => dropbox::list_folder(destination),
    };
    let mut reset_used = false;
    loop {
        if port.cancelled() {
            return Err(cancelled());
        }
        if run.admit(port.now()) != Admit::Go {
            return Ok(Stop::Paused);
        }
        let reply = port.send(&request, dropbox::MAX_PAGE_BYTES).await?;
        if reply.over_limit {
            return Err(provider_failed());
        }
        if reply.status == 409 && cursor.is_some() && dropbox::is_reset(&reply.body) {
            // The cursor expired: forget it and list from scratch, once. A second
            // reset in one run is a provider fault, not something to loop on.
            if reset_used {
                return Err(provider_failed());
            }
            reset_used = true;
            let marker = restart_full_listing(store).await?;
            cursor = None;
            full = Some(marker.clone());
            stamp = marker;
            request = dropbox::list_folder(destination);
            continue;
        }
        match reply.status {
            200 => {}
            403 => return Err(SyncError::new(SyncErrorCode::ReauthorizationRequired)),
            _ => return Err(provider_failed()),
        }
        let page = read_dropbox_page(reply.body).await?;
        let fit = run.count_entries(page.entries.len());
        if fit == EntryFit::Exceeds {
            return Ok(Stop::EntryCap);
        }
        let finished = !page.has_more;
        let next_cursor = page.cursor.clone();
        let outcome = commit_dropbox_page(
            store,
            PageCommit {
                destination: destination.to_owned(),
                entries: page.entries,
                cursor: page.cursor,
                finished,
                full: full.clone(),
                stamp: stamp.clone(),
                max_depth: run.limits.max_depth,
                max_epubs: run.limits.max_epubs,
            },
        )
        .await?;
        let PageOutcome::Committed {
            tally,
            too_deep,
            unrecordable,
            over_bound,
        } = outcome
        else {
            // The page that crossed the bound is rolled back and the earlier pages
            // stay. Resuming from this cursor could only meet the same page again,
            // so the listing in progress is forgotten and the next run starts over.
            abandon_listing(store, ProviderKind::Dropbox).await?;
            return Ok(Stop::TooLarge);
        };
        run.commit(tally);
        run.too_deep |= too_deep;
        if unrecordable > 0 {
            // From here the listing only adds and changes: an entry that could not
            // be recorded must not be taken for a deletion by a sweep at the end.
            full = None;
            run.skipped = true;
        }
        if finished {
            return Ok(if over_bound {
                Stop::TooLarge
            } else {
                Stop::Complete
            });
        }
        if fit == EntryFit::ExceedsAlone {
            // This reply was larger than a whole run may list; it is recorded and
            // its cursor saved, so the next run goes on after it.
            return Ok(Stop::EntryCap);
        }
        request = dropbox::list_continue(&next_cursor);
        cursor = Some(next_cursor);
    }
}

/// Bind the saved progress to the scope and decide where to resume. A cursor with
/// a marker is a full listing in progress; a cursor alone is an incremental
/// update; neither starts a full listing.
async fn begin_dropbox_run(store: &SharedStore, scope: &str) -> Result<DropboxStart, SyncError> {
    let store = Arc::clone(store);
    let scope = scope.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let kind = ProviderKind::Dropbox;
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        let rebound = bind_scope(&transaction, kind, &scope).map_err(storage)?;
        let saved = load_state(&transaction, kind).map_err(storage)?;
        let start = match (saved.cursor, saved.relist_marker) {
            (Some(cursor), Some(marker)) => DropboxStart {
                cursor: Some(cursor),
                full: Some(marker.clone()),
                stamp: marker,
                rebound,
            },
            (Some(cursor), None) => DropboxStart {
                cursor: Some(cursor),
                full: None,
                stamp: new_marker(&transaction).map_err(storage)?,
                rebound,
            },
            (None, _) => {
                let marker = new_marker(&transaction).map_err(storage)?;
                DropboxStart {
                    cursor: None,
                    full: Some(marker.clone()),
                    stamp: marker,
                    rebound,
                }
            }
        };
        transaction.commit().map_err(storage)?;
        Ok(start)
    })
    .await
    .map_err(storage)?
}

/// Forget an expired cursor and start a full listing under a new marker.
async fn restart_full_listing(store: &SharedStore) -> Result<String, SyncError> {
    let store = Arc::clone(store);
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        save_cursor(&transaction, ProviderKind::Dropbox, None, None).map_err(storage)?;
        let marker = new_marker(&transaction).map_err(storage)?;
        transaction.commit().map_err(storage)?;
        Ok(marker)
    })
    .await
    .map_err(storage)?
}

async fn read_dropbox_page(body: Vec<u8>) -> Result<dropbox::Page, SyncError> {
    tauri::async_runtime::spawn_blocking(move || dropbox::parse_page(&body))
        .await
        .map_err(storage)?
}

/// Record one Dropbox page and its cursor in one transaction.
///
/// A listing that will sweep (`full`) is checked against the library bound here,
/// on the paths it has stamped; crossing it drops the transaction, which rolls the
/// page back with its cursor. An incremental update is only judged at its end.
async fn commit_dropbox_page(
    store: &SharedStore,
    page: PageCommit,
) -> Result<PageOutcome, SyncError> {
    let store = Arc::clone(store);
    tauri::async_runtime::spawn_blocking(move || {
        let kind = ProviderKind::Dropbox;
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        let PageApplied {
            mut tally,
            too_deep,
            unrecordable,
        } = apply_dropbox_page(
            &transaction,
            &page.destination,
            &page.entries,
            &page.stamp,
            page.max_depth,
        )
        .map_err(storage)?;
        let live = count_epubs(&transaction, kind, page.full.as_deref()).map_err(storage)?;
        let over_bound = live > page.max_epubs;
        if over_bound && page.full.is_some() {
            return Ok(PageOutcome::OverBound);
        }
        // A full listing that met an entry it could not record stops being a
        // sweep, here and in the saved state: without the marker the rest of it,
        // and any run that resumes it, is an incremental update.
        let sweeping = page.full.as_deref().filter(|_| unrecordable == 0);
        if page.finished {
            if sweeping.is_some() {
                tally.removed += retire_unseen(&transaction, kind, &page.stamp).map_err(storage)?;
            }
            finish_listing(&transaction, kind).map_err(storage)?;
            save_cursor(&transaction, kind, Some(&page.cursor), None).map_err(storage)?;
        } else {
            save_cursor(&transaction, kind, Some(&page.cursor), sweeping).map_err(storage)?;
        }
        transaction.commit().map_err(storage)?;
        Ok(PageOutcome::Committed {
            tally,
            too_deep,
            unrecordable,
            over_bound,
        })
    })
    .await
    .map_err(storage)?
}

/// What one Dropbox page did.
struct PageApplied {
    tally: Tally,
    too_deep: bool,
    /// File entries that could be an EPUB but were not recorded for a reason of
    /// their data, not by rule: no path to place them, or a size that cannot be
    /// stored. A path that is dropped this way must never look deleted.
    unrecordable: u32,
}

/// Apply one page inside the caller's transaction: `deleted` entries first, then
/// files. Folders and every other tag are ignored; entries outside the approved
/// folder or failing the path rules are dropped by rule, never recorded.
///
/// Deletions come first so that a path that is deleted and listed again in the
/// same page (a rename back, a replaced file) ends up present, whichever order the
/// provider sent them in, and so that no row upserted by this page is retired by
/// it. A `deleted` entry carries no display path, so it is matched on the
/// case-folded path (see `fold_case`), ignoring case. A `deleted` entry for the
/// approved folder itself retires every row of the provider.
fn apply_dropbox_page(
    transaction: &Transaction<'_>,
    destination: &str,
    entries: &[dropbox::Entry],
    stamp: &str,
    max_depth: usize,
) -> rusqlite::Result<PageApplied> {
    let kind = ProviderKind::Dropbox;
    let mut applied = PageApplied {
        tally: Tally::default(),
        too_deep: false,
        unrecordable: 0,
    };
    let mut gone = Vec::new();
    for entry in entries.iter().filter(|entry| entry.tag == "deleted") {
        if dropbox::is_folder_itself(destination, entry) {
            applied.tally.removed += retire_all(transaction, kind)?;
        } else if let Some(relative) = dropbox::relative_lower(destination, entry) {
            if is_safe_remote_path(&relative) {
                gone.push(relative);
            }
        }
    }
    applied.tally.removed += retire_paths(transaction, kind, &gone)?;
    for entry in entries.iter().filter(|entry| entry.tag == "file") {
        let Some(relative) = dropbox::relative(destination, entry) else {
            applied.unrecordable += u32::from(dropbox::is_unplaced_epub(destination, entry));
            continue;
        };
        match dropbox::listed_file(entry, relative, max_depth) {
            dropbox::Listed::Skipped => {}
            dropbox::Listed::TooDeep => applied.too_deep = true,
            dropbox::Listed::Unrecordable => applied.unrecordable += 1,
            dropbox::Listed::File(file) => {
                applied
                    .tally
                    .record(upsert_listed(transaction, kind, &file, stamp)?);
            }
        }
    }
    Ok(applied)
}

// ---------------------------------------------------------------------------
// WebDAV
// ---------------------------------------------------------------------------

/// A collection waiting to be listed. `etag` is the one its parent's listing
/// reported, which is what is compared with the saved one.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Queued {
    path: String,
    depth: usize,
    etag: Option<String>,
}

/// The walk in progress, persisted in `discovery_state.walk_json`. The collection
/// at the front of the queue is the next one to list, so a run that ends anywhere
/// leaves a queue that resumes exactly there. Everything in it is bounded, and a
/// saved walk that is over a bound or does not parse is dropped, not trusted
/// ([`trusted_walk`]).
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct Walk {
    queue: VecDeque<Queued>,
    /// ETags of the collections whose whole subtree was listed in this walk. They
    /// replace the saved ones only when the walk completes.
    etags: BTreeMap<String, String>,
    /// Something below the folder was left as it was: a collection that could not
    /// be read or was too large, or entries that could not be recorded.
    #[serde(default)]
    skipped: bool,
    /// A collection was skipped for being over the multistatus bound.
    #[serde(default)]
    oversize: bool,
    /// A collection was left out for being deeper than the bound.
    #[serde(default)]
    too_deep: bool,
    /// A collection was not listed because its ETag was unchanged. Such a walk
    /// verified less than everything, so it does not renew the trust in the ETags.
    #[serde(default)]
    skipped_unchanged: bool,
    /// More ETags than `MAX_ETAGS` (or than fit the saved walk): none is promoted.
    #[serde(default)]
    etag_overflow: bool,
    /// Collections listed in this walk.
    #[serde(default)]
    listed: u32,
}

impl Walk {
    fn starting_at_the_folder() -> Self {
        Self {
            queue: VecDeque::from([Queued {
                path: String::new(),
                depth: 0,
                etag: None,
            }]),
            ..Self::default()
        }
    }

    /// Remember the ETag of a collection whose subtree has been listed. Past the
    /// bound recording stops and no ETag will be promoted at the end.
    fn record_etag(&mut self, path: String, etag: String) {
        if self.etag_overflow {
            return;
        }
        if self.etags.len() >= MAX_ETAGS && !self.etags.contains_key(&path) {
            self.etags.clear();
            self.etag_overflow = true;
            return;
        }
        self.etags.insert(path, etag);
    }
}

/// A saved walk that may be resumed, or `None` if it is not to be trusted: over
/// the byte bound, not parseable, a queue or ETag map over its bound, or a queued
/// collection whose path or depth does not agree with the path rules.
fn trusted_walk(json: &str) -> Option<Walk> {
    if json.len() > MAX_WALK_BYTES {
        return None;
    }
    let walk: Walk = serde_json::from_str(json).ok()?;
    let sound = walk.queue.len() <= MAX_QUEUED
        && walk.etags.len() <= MAX_ETAGS
        && walk.queue.iter().all(|queued| {
            if queued.path.is_empty() {
                return queued.depth == 0;
            }
            is_safe_remote_path(&queued.path)
                && queued.depth > 0
                && queued.depth < MAX_DEPTH
                && queued.path.split('/').count() == queued.depth
        });
    sound.then_some(walk)
}

/// Saved collection ETags, or none if the map is over its bound or malformed.
fn trusted_etags(json: &str) -> Option<BTreeMap<String, String>> {
    if json.len() > MAX_WALK_BYTES {
        return None;
    }
    let etags: BTreeMap<String, String> = serde_json::from_str(json).ok()?;
    (etags.len() <= MAX_ETAGS && etags.keys().all(|path| is_safe_remote_path(path)))
        .then_some(etags)
}

/// Where a WebDAV run starts: the walk (resumed or new), its marker and the saved
/// ETags that may skip an unchanged collection.
struct WebdavStart {
    marker: String,
    walk: Walk,
    saved_etags: BTreeMap<String, String>,
    /// Rows retired because the scope changed (see [`bind_scope`]).
    rebound: u32,
}

async fn discover_webdav<P: ListingPort>(
    port: &P,
    store: &SharedStore,
    scope: &str,
    destination: &str,
    run: &mut Run<'_>,
) -> Result<Stop, SyncError> {
    let kind = ProviderKind::Webdav;
    let folder =
        Url::parse(destination).map_err(|_| SyncError::new(SyncErrorCode::InvalidDestination))?;
    let WebdavStart {
        marker,
        mut walk,
        saved_etags,
        rebound,
    } = begin_webdav_walk(store, scope).await?;
    run.commit(Tally {
        removed: rebound,
        ..Tally::default()
    });
    let env = WalkEnv {
        destination,
        folder: &folder,
        marker: &marker,
        saved: &saved_etags,
    };
    let outcome = walk_collections(port, store, &env, run, &mut walk).await;
    run.too_deep |= walk.too_deep;
    run.skipped |= walk.skipped;
    run.oversize |= walk.oversize;
    match outcome {
        Ok(Stop::Complete) => {
            // Only now is it known which rows were not seen, and only now is an
            // ETag a promise that its whole subtree was listed.
            let removed = finish_webdav_walk(store, &marker, &walk).await?;
            run.commit(Tally {
                removed,
                ..Tally::default()
            });
            Ok(Stop::Complete)
        }
        Ok(Stop::TooLarge) => {
            abandon_listing(store, kind).await?;
            Ok(Stop::TooLarge)
        }
        Ok(stop) => {
            if !save_walk_progress(store, &marker, &mut walk).await? {
                abandon_listing(store, kind).await?;
                return Ok(Stop::TooLarge);
            }
            Ok(stop)
        }
        Err(error) => {
            // The walk is saved so the next run resumes it, but the caller needs
            // this run's own error, so a failure to save is not allowed to replace
            // it: the worst case is that the walk starts over.
            let _best_effort = save_walk_progress(store, &marker, &mut walk).await;
            Err(error)
        }
    }
}

/// What a walk reads but never changes.
struct WalkEnv<'a> {
    destination: &'a str,
    folder: &'a Url,
    marker: &'a str,
    /// Saved collection ETags that may skip an unchanged collection.
    saved: &'a BTreeMap<String, String>,
}

/// List the queued collections one by one until the queue is empty or the run ends.
///
/// The collection being listed stays at the front of the queue until its rows are
/// committed, so every exit, including an error, leaves a queue that resumes at
/// the right place. The walk is saved after `CHECKPOINT_EVERY` collections, after
/// `CHECKPOINT_BYTES` of replies or after `CHECKPOINT_INTERVAL`, whichever comes
/// first, so a crash loses little of a walk that is slow or that reads large replies.
///
/// What cannot be listed is left as it was, never read as deleted: a collection
/// below the folder that answers 403, 404 or 423, is over the multistatus bound or
/// lists only refused entries is skipped whole, and an entry that is unreadable or
/// has no readable size keeps the rows at its own path. Either way the walk ends as
/// partial and promotes no ETag.
async fn walk_collections<P: ListingPort>(
    port: &P,
    store: &SharedStore,
    env: &WalkEnv<'_>,
    run: &mut Run<'_>,
    walk: &mut Walk,
) -> Result<Stop, SyncError> {
    let WalkEnv {
        destination,
        folder,
        marker,
        saved,
    } = *env;
    let mut since_save = 0u32;
    let mut bytes_since_save = 0usize;
    let mut last_save = port.now();
    while let Some(next) = walk.queue.front().cloned() {
        let unchanged =
            next.depth > 0 && next.etag.is_some() && saved.get(&next.path) == next.etag.as_ref();
        if unchanged {
            keep_subtree(store, &[next.path.clone()], marker).await?;
            for (path, etag) in carried_etags(saved, &next.path) {
                walk.record_etag(path, etag);
            }
            walk.skipped_unchanged = true;
            walk.queue.pop_front();
            continue;
        }
        if port.cancelled() {
            return Err(cancelled());
        }
        if run.admit(port.now()) != Admit::Go {
            return Ok(Stop::Paused);
        }
        let request = webdav::propfind(destination, &next.path)?;
        let request_url =
            Url::parse(&request.url).map_err(|_| SyncError::new(SyncErrorCode::InvalidRequest))?;
        let reply = port.send(&request, webdav::MAX_MULTISTATUS_BYTES).await?;
        let reply_bytes = reply.body.len();
        if !reply.over_limit {
            match (reply.status, next.depth) {
                (207, _) => {}
                // A collection below the folder that cannot be read says nothing
                // about the credential or the folder: leave its rows as they are
                // and go on.
                (403 | 404 | 423, 1..) => {
                    keep_subtree(store, &[next.path.clone()], marker).await?;
                    walk.skipped = true;
                    walk.queue.pop_front();
                    continue;
                }
                (403, 0) => return Err(SyncError::new(SyncErrorCode::ReauthorizationRequired)),
                (404, 0) => return Err(SyncError::new(SyncErrorCode::WebdavFolderUnusable)),
                _ => return Err(provider_failed()),
            }
        }
        let listing = if reply.over_limit {
            Err(ListingError::TooLarge)
        } else {
            read_listing(reply.body, request_url, folder.clone(), &next.path).await?
        };
        let listing = match listing {
            Ok(listing) => listing,
            Err(ListingError::Malformed) => return Err(provider_failed()),
            // The folder itself too large to read ends the run (nothing below it
            // can be reached). A collection below it is left as it was, with the
            // notice, and the walk goes on with the others.
            Err(ListingError::TooLarge) if next.depth == 0 => return Ok(Stop::TooLarge),
            Err(ListingError::TooLarge) => {
                keep_subtree(store, &[next.path.clone()], marker).await?;
                walk.skipped = true;
                walk.oversize = true;
                walk.queue.pop_front();
                continue;
            }
        };
        // A listing whose every entry was refused is not trusted to describe the
        // collection: nothing in it may be recorded, swept or saved as an ETag.
        if listing.entries.is_empty() && listing.unreadable.is_empty() && listing.rejected > 0 {
            if next.depth == 0 {
                return Err(provider_failed());
            }
            keep_subtree(store, &[next.path.clone()], marker).await?;
            walk.skipped = true;
            walk.queue.pop_front();
            continue;
        }
        // The collection itself counts as one entry.
        let fit = run.count_entries(listing.entries.len() + 1);
        if fit == EntryFit::Exceeds {
            return Ok(Stop::EntryCap);
        }
        let recorded = webdav::listed_files(&listing);
        let complete = recorded.unrecordable.is_empty();
        if !complete {
            walk.skipped = true;
        }
        let Some(tally) = commit_collection(
            store,
            recorded.files,
            &recorded.unrecordable,
            marker,
            run.limits.max_epubs,
        )
        .await?
        else {
            return Ok(Stop::TooLarge);
        };
        run.commit(tally);
        walk.queue.pop_front();
        if next.depth > 0 && complete {
            if let Some(etag) = listing.own_etag.or(next.etag) {
                walk.record_etag(next.path.clone(), etag);
            }
        }
        for entry in listing
            .entries
            .into_iter()
            .filter(|entry| entry.is_collection && !webdav::is_hidden_collection(&entry.relative))
        {
            // A collection at depth d lists files that are d + 1 levels deep.
            if next.depth + 1 >= run.limits.max_depth {
                walk.too_deep = true;
                continue;
            }
            if walk.queue.len() >= MAX_QUEUED {
                return Ok(Stop::TooLarge);
            }
            walk.queue.push_back(Queued {
                path: entry.relative,
                depth: next.depth + 1,
                etag: entry.etag,
            });
        }
        walk.listed += 1;
        since_save += 1;
        bytes_since_save = bytes_since_save.saturating_add(reply_bytes);
        let now = port.now();
        if since_save >= CHECKPOINT_EVERY
            || bytes_since_save >= CHECKPOINT_BYTES
            || now.saturating_duration_since(last_save) >= CHECKPOINT_INTERVAL
        {
            if !save_walk_progress(store, marker, walk).await? {
                return Ok(Stop::TooLarge);
            }
            (since_save, bytes_since_save, last_save) = (0, 0, now);
        }
        if fit == EntryFit::ExceedsAlone {
            // This collection alone was larger than a whole run may list; it is
            // recorded and the walk saved at the next collection, so the next run
            // goes on after it.
            return Ok(Stop::EntryCap);
        }
    }
    Ok(Stop::Complete)
}

/// The saved ETag of a skipped collection and of every collection below it:
/// their subtrees were fully listed by the walk that saved them.
fn carried_etags(saved: &BTreeMap<String, String>, path: &str) -> Vec<(String, String)> {
    let below = format!("{path}/");
    saved
        .iter()
        .filter(|(key, _)| key.as_str() == path || key.starts_with(&below))
        .map(|(key, etag)| (key.clone(), etag.clone()))
        .collect()
}

async fn read_listing(
    body: Vec<u8>,
    request_url: Url,
    folder: Url,
    collection: &str,
) -> Result<Result<webdav::Listing, ListingError>, SyncError> {
    let collection = collection.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        webdav::parse_multistatus(&body, &request_url, &folder, &collection)
    })
    .await
    .map_err(storage)
}

/// Bind the saved progress to the scope and choose the walk: the one in progress
/// if it is trusted ([`trusted_walk`]), else a new one from the folder.
///
/// Saved ETags skip an unchanged collection only if the last walk that listed
/// every collection itself was at most seven days ago (a time in the future is as
/// stale as an old one), and they are ignored with a walk that was found damaged:
/// whatever wrote one may have written the other.
async fn begin_webdav_walk(store: &SharedStore, scope: &str) -> Result<WebdavStart, SyncError> {
    let store = Arc::clone(store);
    let scope = scope.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let kind = ProviderKind::Webdav;
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        let rebound = bind_scope(&transaction, kind, &scope).map_err(storage)?;
        let saved = load_state(&transaction, kind).map_err(storage)?;
        let fresh = saved
            .verification_age_days
            .is_some_and(|days| (0.0..=ETAG_MAX_AGE_DAYS).contains(&days));
        let mut saved_etags = saved
            .collection_etags_json
            .as_deref()
            .filter(|_| fresh)
            .and_then(trusted_etags)
            .unwrap_or_default();
        let in_progress = saved.relist_marker.zip(saved.walk_json);
        let damaged = in_progress.is_some()
            && in_progress
                .as_ref()
                .and_then(|(_, json)| trusted_walk(json))
                .is_none();
        if damaged {
            saved_etags.clear();
        }
        let resumed = in_progress.and_then(|(marker, json)| Some((marker, trusted_walk(&json)?)));
        let (marker, walk) = match resumed {
            Some(resumed) => resumed,
            None => (
                new_marker(&transaction).map_err(storage)?,
                Walk::starting_at_the_folder(),
            ),
        };
        transaction.commit().map_err(storage)?;
        Ok(WebdavStart {
            marker,
            walk,
            saved_etags,
            rebound,
        })
    })
    .await
    .map_err(storage)?
}

/// Stamp every row at or under these paths as seen without listing them: the
/// collection is unchanged, or could not be read, or the entry could not be
/// recorded, and either way its rows must stay.
async fn keep_subtree(
    store: &SharedStore,
    paths: &[String],
    marker: &str,
) -> Result<(), SyncError> {
    let store = Arc::clone(store);
    let paths = paths.to_vec();
    let marker = marker.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        for path in &paths {
            touch_subtree(&transaction, ProviderKind::Webdav, path, &marker).map_err(storage)?;
        }
        transaction.commit().map_err(storage)
    })
    .await
    .map_err(storage)?
}

/// Record the files of one listed collection and keep the rows at the paths that
/// could not be recorded (\`keep\`), in one transaction. \`None\` means the library
/// bound was crossed: the transaction is dropped, so the collection's rows are
/// rolled back.
async fn commit_collection(
    store: &SharedStore,
    files: Vec<ListedFile>,
    keep: &[String],
    marker: &str,
    max_epubs: u32,
) -> Result<Option<Tally>, SyncError> {
    let store = Arc::clone(store);
    let keep = keep.to_vec();
    let marker = marker.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let kind = ProviderKind::Webdav;
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        let mut tally = Tally::default();
        for file in &files {
            tally.record(upsert_listed(&transaction, kind, file, &marker).map_err(storage)?);
        }
        for path in &keep {
            touch_subtree(&transaction, kind, path, &marker).map_err(storage)?;
        }
        // A walk always ends in a sweep, so only what it has stamped counts.
        let live = count_epubs(&transaction, kind, Some(&marker)).map_err(storage)?;
        if live > max_epubs {
            return Ok(None);
        }
        transaction.commit().map_err(storage)?;
        Ok(Some(tally))
    })
    .await
    .map_err(storage)?
}

/// Save the walk so the next run resumes it. A walk over the byte bound is saved
/// without its ETags (and promotes none); if even the queue does not fit, nothing
/// is saved and the answer is \`false\`: the caller ends the run as too large.
async fn save_walk_progress(
    store: &SharedStore,
    marker: &str,
    walk: &mut Walk,
) -> Result<bool, SyncError> {
    let mut json = serde_json::to_string(walk).map_err(storage)?;
    if json.len() > MAX_WALK_BYTES {
        walk.etags.clear();
        walk.etag_overflow = true;
        json = serde_json::to_string(walk).map_err(storage)?;
    }
    if json.len() > MAX_WALK_BYTES {
        return Ok(false);
    }
    let store = Arc::clone(store);
    let marker = marker.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        save_walk(&transaction, ProviderKind::Webdav, &marker, &json).map_err(storage)?;
        transaction.commit().map_err(storage)?;
        Ok(true)
    })
    .await
    .map_err(storage)?
}

/// End a complete walk: retire what it did not see, and promote its ETags (none
/// if something was skipped or there were too many, so the next walk lists
/// everything again and retries it). The time of the last full verification
/// advances only if no collection was skipped, whether for being unchanged,
/// unreadable or unrecordable. Returns how many rows were retired.
async fn finish_webdav_walk(
    store: &SharedStore,
    marker: &str,
    walk: &Walk,
) -> Result<u32, SyncError> {
    let promoted = !walk.skipped && !walk.etag_overflow;
    let etags = if promoted {
        walk.etags.clone()
    } else {
        BTreeMap::new()
    };
    let verified = !walk.skipped && !walk.skipped_unchanged;
    let json = serde_json::to_string(&etags).map_err(storage)?;
    let store = Arc::clone(store);
    let marker = marker.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let kind = ProviderKind::Webdav;
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        let removed = retire_unseen(&transaction, kind, &marker).map_err(storage)?;
        finish_walk(&transaction, kind, &json, verified).map_err(storage)?;
        transaction.commit().map_err(storage)?;
        Ok(removed)
    })
    .await
    .map_err(storage)?
}

// ---------------------------------------------------------------------------
// Shared transactions
// ---------------------------------------------------------------------------

/// Mark the listing of the bound scope complete (see [`mark_listing_complete`]).
async fn record_complete_listing(store: &SharedStore, kind: ProviderKind) -> Result<(), SyncError> {
    let store = Arc::clone(store);
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        mark_listing_complete(&transaction, kind).map_err(storage)?;
        transaction.commit().map_err(storage)
    })
    .await
    .map_err(storage)?
}

/// Forget the listing in progress; the next run starts a full one.
async fn abandon_listing(store: &SharedStore, kind: ProviderKind) -> Result<(), SyncError> {
    let store = Arc::clone(store);
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        let transaction = guard.begin().map_err(storage)?;
        abandon_progress(&transaction, kind).map_err(storage)?;
        transaction.commit().map_err(storage)
    })
    .await
    .map_err(storage)?
}

/// Listed files that still wait for their metadata.
/// Whether ranged reads of the provider's folder work: Dropbox is assumed to
/// (from its documentation; it is not probed), WebDAV as the connection probe found
/// (`None` if it never recorded an answer).
///
/// # Errors
///
/// `storage-error`.
pub(crate) async fn range_reads(
    store: &SharedStore,
    kind: ProviderKind,
) -> Result<Option<bool>, SyncError> {
    if kind == ProviderKind::Dropbox {
        return Ok(Some(true));
    }
    let store = Arc::clone(store);
    tauri::async_runtime::spawn_blocking(move || {
        let guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        load_range_support(guard.connection(), kind).map_err(storage)
    })
    .await
    .map_err(storage)?
}

/// Store what the connection probe learned about ranged reads (`None` forgets
/// it). The listing's own connection writes it, so the answer sits beside the
/// listing it governs.
///
/// # Errors
///
/// `storage-error`.
pub(crate) async fn set_range_reads(
    store: &SharedStore,
    kind: ProviderKind,
    reads: Option<bool>,
) -> Result<(), SyncError> {
    let store = Arc::clone(store);
    tauri::async_runtime::spawn_blocking(move || {
        let guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        record_range_support(guard.connection(), kind, reads).map_err(storage)
    })
    .await
    .map_err(storage)?
}

async fn pending_count(store: &SharedStore, kind: ProviderKind) -> Result<u32, SyncError> {
    let store = Arc::clone(store);
    tauri::async_runtime::spawn_blocking(move || {
        let guard = store.lock().unwrap_or_else(PoisonError::into_inner);
        count_pending(guard.connection(), kind).map_err(storage)
    })
    .await
    .map_err(storage)?
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::*;
    use crate::remote_files_store::{ListQuery, RemoteFileRow};
    use crate::sync_http::{DROPBOX_LIST_FOLDER, DROPBOX_LIST_FOLDER_CONTINUE};
    use std::collections::HashMap;

    const D: ProviderKind = ProviderKind::Dropbox;
    const W: ProviderKind = ProviderKind::Webdav;
    const SCOPE: &str = "scope-a";

    fn block_on<F: Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    // ---- scripted transport ------------------------------------------------

    /// Replies from a queue (Dropbox) or by URL (WebDAV), recording every
    /// request. An unscripted request panics, so "not requested" is asserted by
    /// simply not scripting it.
    ///
    /// Time is virtual: every request advances the port's clock by `delay`, and
    /// the driver reads that clock through [`ListingPort::now`], so a budget or a
    /// checkpoint interval never depends on how fast the machine is.
    struct FakePort {
        sent: Mutex<Vec<NativeRequest>>,
        queue: Mutex<VecDeque<Result<NativeReply, SyncError>>>,
        routes: Mutex<HashMap<String, Result<NativeReply, SyncError>>>,
        delay: Duration,
        /// The run is cancelled once this many requests have been sent.
        cancel_after: Option<usize>,
        origin: Instant,
        elapsed: Mutex<Duration>,
    }

    impl Default for FakePort {
        fn default() -> Self {
            Self {
                sent: Mutex::default(),
                queue: Mutex::default(),
                routes: Mutex::default(),
                delay: Duration::ZERO,
                cancel_after: None,
                origin: Instant::now(),
                elapsed: Mutex::default(),
            }
        }
    }

    impl FakePort {
        fn queued(replies: Vec<Result<NativeReply, SyncError>>) -> Self {
            Self {
                queue: Mutex::new(replies.into()),
                ..Self::default()
            }
        }

        fn routed(routes: Vec<(&str, NativeReply)>) -> Self {
            let port = Self::default();
            for (url, reply) in routes {
                port.routes
                    .lock()
                    .unwrap()
                    .insert(url.to_owned(), Ok(reply));
            }
            port
        }

        fn route_error(self, url: &str, error: SyncError) -> Self {
            self.routes
                .lock()
                .unwrap()
                .insert(url.to_owned(), Err(error));
            self
        }

        fn urls(&self) -> Vec<String> {
            self.sent
                .lock()
                .unwrap()
                .iter()
                .map(|r| r.url.clone())
                .collect()
        }

        fn requests(&self) -> Vec<NativeRequest> {
            self.sent.lock().unwrap().clone()
        }
    }

    impl ListingPort for FakePort {
        fn send(
            &self,
            request: &NativeRequest,
            limit: usize,
        ) -> impl Future<Output = Result<NativeReply, SyncError>> + Send {
            self.sent.lock().unwrap().push(request.clone());
            *self.elapsed.lock().unwrap() += self.delay;
            let routed = self.routes.lock().unwrap().get(&request.url).cloned();
            let result = match routed {
                Some(result) => result,
                None if self.routes.lock().unwrap().is_empty() => self
                    .queue
                    .lock()
                    .unwrap()
                    .pop_front()
                    .expect("unscripted request"),
                None => panic!("unscripted request to {}", request.url),
            };
            std::future::ready(result.map(|reply| {
                if reply.body.len() > limit {
                    NativeReply {
                        body: Vec::new(),
                        over_limit: true,
                        ..reply
                    }
                } else {
                    reply
                }
            }))
        }

        fn now(&self) -> Instant {
            self.origin + *self.elapsed.lock().unwrap()
        }

        fn cancelled(&self) -> bool {
            self.cancel_after
                .is_some_and(|after| self.sent.lock().unwrap().len() >= after)
        }
    }

    // ---- store helpers -----------------------------------------------------

    fn fresh() -> SharedStore {
        Arc::new(Mutex::new(RemoteFilesStore::memory()))
    }

    fn limits() -> DiscoveryLimits {
        DiscoveryLimits {
            budget: Duration::from_secs(60),
            ..DiscoveryLimits::PRODUCTION
        }
    }

    fn listed(store: &SharedStore, kind: ProviderKind) -> Vec<RemoteFileRow> {
        store
            .lock()
            .unwrap()
            .list(&ListQuery {
                kind,
                status: None,
                after_path: None,
                limit: 500,
            })
            .unwrap()
    }

    fn rows(store: &SharedStore, kind: ProviderKind) -> Vec<(String, String, String)> {
        listed(store, kind)
            .into_iter()
            .map(|row| (row.path, row.revision, row.status))
            .collect()
    }

    fn row(path: &str, revision: &str, status: &str) -> (String, String, String) {
        (path.to_owned(), revision.to_owned(), status.to_owned())
    }

    fn sql(store: &SharedStore, statement: &str) {
        store
            .lock()
            .unwrap()
            .connection()
            .execute_batch(statement)
            .unwrap();
    }

    fn state(store: &SharedStore, kind: ProviderKind) -> crate::remote_files_store::DiscoveryState {
        load_state(store.lock().unwrap().connection(), kind).unwrap()
    }

    fn link(store: &SharedStore, path: &str) {
        sql(
            store,
            &format!(
                "UPDATE remote_files SET fingerprint = '{}', status = 'ready' WHERE path = '{path}'",
                "f".repeat(64)
            ),
        );
    }

    fn run_in(
        port: &FakePort,
        store: &SharedStore,
        kind: ProviderKind,
        scope: &str,
        destination: &str,
        limits: &DiscoveryLimits,
    ) -> Result<DiscoveryReport, SyncError> {
        block_on(discover(port, store, kind, scope, destination, limits))
    }

    fn run(
        port: &FakePort,
        store: &SharedStore,
        kind: ProviderKind,
        limits: &DiscoveryLimits,
    ) -> Result<DiscoveryReport, SyncError> {
        let destination = if kind == D { BOOKS } else { DAV };
        run_in(port, store, kind, SCOPE, destination, limits)
    }

    fn report(
        status: DiscoveryStatus,
        counts: (u32, u32, u32),
        pending: u32,
        notice: Option<SyncErrorCode>,
    ) -> DiscoveryReport {
        DiscoveryReport {
            status,
            added: counts.0,
            changed: counts.1,
            removed: counts.2,
            pending_extraction: pending,
            notice,
            range_reads: None,
        }
    }

    fn outbox_len(store: &SharedStore) -> i64 {
        store
            .lock()
            .unwrap()
            .connection()
            .query_row("SELECT COUNT(*) FROM sync_outbox", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn the_range_answer_is_dropbox_always_and_webdav_as_probed() {
        let store = fresh();
        assert_eq!(
            block_on(range_reads(&store, ProviderKind::Dropbox)).unwrap(),
            Some(true)
        );
        assert_eq!(
            block_on(range_reads(&store, ProviderKind::Webdav)).unwrap(),
            None
        );
        crate::remote_files_store::record_range_support(
            store.lock().unwrap().connection(),
            ProviderKind::Webdav,
            Some(false),
        )
        .unwrap();
        assert_eq!(
            block_on(range_reads(&store, ProviderKind::Webdav)).unwrap(),
            Some(false)
        );
        let wire = serde_json::to_value(
            report(DiscoveryStatus::Complete, (0, 0, 0), 0, None).with_range_reads(Some(false)),
        )
        .unwrap();
        assert_eq!(wire["rangeReads"], false);
    }

    #[test]
    fn reports_serialize_with_their_wire_names() {
        let full = report(
            DiscoveryStatus::BoundReached,
            (1, 2, 3),
            4,
            Some(SyncErrorCode::LibraryTooLarge),
        );
        assert_eq!(
            serde_json::to_value(&full).unwrap(),
            serde_json::json!({
                "status": "bound-reached", "added": 1, "changed": 2, "removed": 3,
                "pendingExtraction": 4, "notice": "library-too-large"
            })
        );
        let plain = report(DiscoveryStatus::Complete, (0, 0, 0), 0, None);
        assert_eq!(
            serde_json::to_value(&plain).unwrap(),
            serde_json::json!({ "status": "complete", "added": 0, "changed": 0, "removed": 0, "pendingExtraction": 0 })
        );
    }

    // ---- Dropbox -----------------------------------------------------------

    fn full_listing() -> FakePort {
        FakePort::queued(vec![
            Ok(page(
                vec![
                    file("/Books/a.epub", "r1", 10),
                    file("/Books/Sub/B.EPUB", "r2", 20),
                    file("/Books/notes.txt", "r3", 1),
                    tagged("folder", "/Books/Sub"),
                ],
                "c1",
                true,
            )),
            Ok(page(
                vec![file("/Books/Sub/Deep/c.epub", "r4", 30)],
                "c2",
                false,
            )),
        ])
    }

    #[test]
    fn a_dropbox_full_listing_pages_records_epubs_and_persists_the_cursor() {
        let store = fresh();
        let port = full_listing();

        let result = run(&port, &store, D, &limits()).unwrap();

        assert_eq!(
            result,
            report(DiscoveryStatus::Complete, (3, 0, 0), 3, None)
        );
        let requests = port.requests();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].url, DROPBOX_LIST_FOLDER);
        let first: serde_json::Value =
            serde_json::from_str(requests[0].body.as_ref().unwrap()).unwrap();
        assert_eq!(
            (first["path"].as_str(), first["recursive"].as_bool()),
            (Some("/Books"), Some(true))
        );
        assert_eq!(requests[1].url, DROPBOX_LIST_FOLDER_CONTINUE);
        assert_eq!(requests[1].body.as_deref(), Some(r#"{"cursor":"c1"}"#));
        for request in &requests {
            assert!(!request.headers.contains_key("authorization"));
        }
        assert_eq!(
            rows(&store, D),
            [
                row("Sub/B.EPUB", "r2", "pending"),
                row("Sub/Deep/c.epub", "r4", "pending"),
                row("a.epub", "r1", "pending"),
            ]
        );
        let saved = state(&store, D);
        assert_eq!(
            (
                saved.cursor.as_deref(),
                saved.relist_marker,
                saved.scope.as_deref()
            ),
            (Some("c2"), None, Some(SCOPE))
        );
        assert_eq!(
            outbox_len(&store),
            0,
            "discovery never stages an outbox row"
        );
    }

    #[test]
    fn the_next_dropbox_run_continues_from_the_cursor_and_applies_changes_and_deletions() {
        let store = fresh();
        run(&full_listing(), &store, D, &limits()).unwrap();
        let port = FakePort::queued(vec![Ok(page(
            vec![
                file("/Books/a.epub", "r1b", 11),
                file("/Books/new.epub", "r9", 5),
                deleted("/Books/Sub/B.EPUB"),
                tagged("folder", "/Books/Other"),
            ],
            "c3",
            false,
        ))]);

        let result = run(&port, &store, D, &limits()).unwrap();

        assert_eq!(
            result,
            report(DiscoveryStatus::Complete, (1, 1, 1), 3, None)
        );
        assert_eq!(port.requests()[0].url, DROPBOX_LIST_FOLDER_CONTINUE);
        assert_eq!(
            port.requests()[0].body.as_deref(),
            Some(r#"{"cursor":"c2"}"#)
        );
        assert_eq!(
            rows(&store, D),
            [
                row("Sub/Deep/c.epub", "r4", "pending"),
                row("a.epub", "r1b", "pending"),
                row("new.epub", "r9", "pending"),
            ]
        );
        assert_eq!(state(&store, D).cursor.as_deref(), Some("c3"));
    }

    #[test]
    fn a_deleted_entry_needs_no_display_path_and_a_folder_deletion_takes_its_files() {
        let store = fresh();
        run(&full_listing(), &store, D, &limits()).unwrap();
        // Only path_lower, mixed-case rows: the display case of the row is "B.EPUB".
        let port = FakePort::queued(vec![Ok(page(vec![deleted("/Books/sub")], "c3", false))]);

        let result = run(&port, &store, D, &limits()).unwrap();

        assert_eq!(result.removed, 2);
        assert_eq!(rows(&store, D), [row("a.epub", "r1", "pending")]);
    }

    #[test]
    fn deletions_apply_before_the_files_of_the_same_page_whatever_their_order() {
        for deleted_first in [true, false] {
            let store = fresh();
            run(&full_listing(), &store, D, &limits()).unwrap();
            link(&store, "a.epub");
            let mut entries = vec![
                file("/Books/a.epub", "r1", 10),
                file("/Books/new.epub", "r9", 5),
            ];
            let gone = deleted("/Books/a.epub");
            if deleted_first {
                entries.insert(0, gone);
            } else {
                entries.push(gone);
            }
            let port = FakePort::queued(vec![Ok(page(entries, "c3", false))]);

            run(&port, &store, D, &limits()).unwrap();

            assert_eq!(
                rows(&store, D)
                    .into_iter()
                    .filter(|r| r.0 == "a.epub" || r.0 == "new.epub")
                    .collect::<Vec<_>>(),
                [
                    row("a.epub", "r1", "ready"),
                    row("new.epub", "r9", "pending")
                ],
                "deleted first: {deleted_first}"
            );
        }
    }

    #[test]
    fn a_reset_clears_the_cursor_and_a_full_relist_retires_what_it_did_not_see() {
        let store = fresh();
        run(&full_listing(), &store, D, &limits()).unwrap();
        link(&store, "a.epub");
        let port = FakePort::queued(vec![
            Ok(reset()),
            Ok(page(vec![file("/Books/Sub/B.EPUB", "r2", 20)], "n1", false)),
        ]);

        let result = run(&port, &store, D, &limits()).unwrap();

        assert_eq!(
            port.urls(),
            [DROPBOX_LIST_FOLDER_CONTINUE, DROPBOX_LIST_FOLDER]
        );
        // c.epub was never linked: deleted. a.epub was linked: kept, no remote copy.
        assert_eq!(result.removed, 2);
        assert_eq!(
            rows(&store, D),
            [
                row("Sub/B.EPUB", "r2", "pending"),
                row("a.epub", "r1", "no-remote-copy")
            ]
        );
        let saved = state(&store, D);
        assert_eq!(
            (saved.cursor.as_deref(), saved.relist_marker),
            (Some("n1"), None)
        );
    }

    #[test]
    fn a_second_reset_in_one_run_is_a_provider_failure_not_a_loop() {
        let store = fresh();
        run(&full_listing(), &store, D, &limits()).unwrap();
        let port = FakePort::queued(vec![
            Ok(reset()),
            Ok(page(vec![file("/Books/x.epub", "r", 1)], "n1", true)),
            Ok(reset()),
        ]);

        let error = run(&port, &store, D, &limits()).unwrap_err();

        assert_eq!(error.code, SyncErrorCode::ProviderRequestFailed);
        assert_eq!(port.urls().len(), 3);
    }

    #[test]
    fn a_changed_folder_or_account_discards_the_cursor_and_relists_with_a_sweep() {
        for (scope, destination) in [("scope-b", "/Books/EPUB"), ("scope-b", "/Books")] {
            let store = fresh();
            run(&full_listing(), &store, D, &limits()).unwrap();
            let port = FakePort::queued(vec![Ok(page(
                vec![file(&format!("{destination}/z.epub"), "z1", 1)],
                "n1",
                false,
            ))]);

            let result = run_in(&port, &store, D, scope, destination, &limits()).unwrap();

            let requests = port.requests();
            assert_eq!(requests.len(), 1);
            assert_eq!(
                requests[0].url, DROPBOX_LIST_FOLDER,
                "a cursor of another scope is never continued ({destination})"
            );
            let body: serde_json::Value =
                serde_json::from_str(requests[0].body.as_ref().unwrap()).unwrap();
            assert_eq!(body["path"], destination);
            assert_eq!(
                result.removed, 3,
                "the rows the old folder listed are swept"
            );
            assert_eq!(rows(&store, D), [row("z.epub", "z1", "pending")]);
            assert_eq!(state(&store, D).scope.as_deref(), Some(scope));
        }
    }

    #[test]
    fn a_run_that_fails_under_a_new_scope_leaves_nothing_of_the_old_one_readable() {
        let store = fresh();
        run(&full_listing(), &store, D, &limits()).unwrap();
        let listed = rows(&store, D);
        assert!(!listed.is_empty());
        let readable = |scope: &str| {
            let guard = store.lock().unwrap();
            crate::remote_files_store::find_readable(
                guard.connection(),
                D,
                scope,
                &listed[0].0,
                &listed[0].1,
            )
            .unwrap()
        };
        assert!(matches!(
            readable(SCOPE),
            crate::remote_files_store::Readable::File { .. }
        ));

        let offline = FakePort::queued(vec![Err(SyncError::new(SyncErrorCode::Offline))]);
        let error = run_in(&offline, &store, D, "scope-b", "/Books", &limits()).unwrap_err();

        assert_eq!(error.code, SyncErrorCode::Offline);
        assert!(
            rows(&store, D).is_empty(),
            "the old folder's rows are retired at once"
        );
        for scope in [SCOPE, "scope-b"] {
            assert_eq!(
                readable(scope),
                crate::remote_files_store::Readable::Unlisted,
                "{scope}"
            );
        }
    }

    #[test]
    fn a_page_and_its_cursor_commit_together_and_an_interrupted_full_listing_resumes() {
        let store = fresh();
        sql(
            &store,
            "CREATE TRIGGER fail_cursor BEFORE UPDATE ON discovery_state
             WHEN NEW.dropbox_cursor = 'c2' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
        );

        let error = run(&full_listing(), &store, D, &limits()).unwrap_err();

        assert_eq!(error.code, SyncErrorCode::StorageError);
        // Page one is committed with its cursor; page two rolled back whole.
        assert_eq!(
            rows(&store, D),
            [
                row("Sub/B.EPUB", "r2", "pending"),
                row("a.epub", "r1", "pending")
            ]
        );
        let saved = state(&store, D);
        assert_eq!(saved.cursor.as_deref(), Some("c1"));
        assert!(
            saved.relist_marker.is_some(),
            "the full listing is still in progress"
        );

        sql(&store, "DROP TRIGGER fail_cursor");
        let port = FakePort::queued(vec![Ok(page(
            vec![file("/Books/Sub/Deep/c.epub", "r4", 30)],
            "c2",
            false,
        ))]);
        let result = run(&port, &store, D, &limits()).unwrap();

        assert_eq!(
            port.requests()[0].body.as_deref(),
            Some(r#"{"cursor":"c1"}"#)
        );
        assert_eq!(
            result.removed, 0,
            "page one's rows carry the resumed marker"
        );
        assert_eq!(rows(&store, D).len(), 3);
        assert_eq!(state(&store, D).relist_marker, None);
    }

    #[test]
    fn invalid_dropbox_entries_are_dropped_and_a_missing_revision_is_unsupported() {
        let store = fresh();
        let own = format!("/Books/minima-book-v1-{}.epub", "a".repeat(64));
        let port = FakePort::queued(vec![Ok(page(
            vec![
                file("/Books/ok.epub", "r1", 1),
                file("/books/lower.epub", "r2", 2),
                file("/Other/x.epub", "r3", 3),
                file("/Books/.hidden.epub", "r4", 4),
                file("/Books/.d/x.epub", "r5", 5),
                file(&own, "r6", 6),
                file("/Books/a//b.epub", "r7", 7),
                file("/Books/x.epub.bak", "r8", 8),
                file("/Books/neg.epub", "r9", -1),
                file("/Books/norev.epub", "bad rev!", 9),
                file("/Books/UPPER.EPUB", "rA", 10),
                tagged("folder", "/Books/dir.epub"),
                serde_json::json!({ ".tag": "file", "path_lower": "/books/nodisplay.epub" }),
            ],
            "c",
            false,
        ))]);

        run(&port, &store, D, &limits()).unwrap();

        assert_eq!(
            rows(&store, D),
            [
                row("UPPER.EPUB", "rA", "pending"),
                row("lower.epub", "r2", "pending"),
                row("norev.epub", "", "unsupported"),
                row("ok.epub", "r1", "pending"),
            ]
        );
    }

    #[test]
    fn a_dropbox_root_destination_lists_paths_from_the_top() {
        let store = fresh();
        let port = FakePort::queued(vec![Ok(page(vec![file("/a/b.epub", "r", 1)], "c", false))]);
        run_in(&port, &store, D, SCOPE, "/", &limits()).unwrap();
        assert_eq!(rows(&store, D), [row("a/b.epub", "r", "pending")]);
    }

    fn seeded_ten(store: &SharedStore) {
        let entries = (0..10)
            .map(|n| file(&format!("/Books/f{n}.epub"), "r", 1))
            .collect();
        let port = FakePort::queued(vec![Ok(page(entries, "c0", false))]);
        let ten = DiscoveryLimits {
            max_epubs: 10,
            ..limits()
        };
        assert_eq!(
            run(&port, store, D, &ten).unwrap().status,
            DiscoveryStatus::Complete
        );
    }

    #[test]
    fn renamed_files_do_not_push_a_full_relist_over_the_library_bound() {
        // The old names are still in the table while the new ones arrive; only
        // the paths this listing has stamped count against the bound.
        let store = fresh();
        seeded_ten(&store);
        let page_one: Vec<_> = ["g0", "g1", "f0", "f1", "f2", "f3"]
            .iter()
            .map(|n| file(&format!("/Books/{n}.epub"), "r", 1))
            .collect();
        let page_two: Vec<_> = ["f4", "f5", "f6", "f7"]
            .iter()
            .map(|n| file(&format!("/Books/{n}.epub"), "r", 1))
            .collect();
        let port = FakePort::queued(vec![
            Ok(reset()),
            Ok(page(page_one, "n1", true)),
            Ok(page(page_two, "n2", false)),
        ]);
        let ten = DiscoveryLimits {
            max_epubs: 10,
            ..limits()
        };

        let result = run(&port, &store, D, &ten).unwrap();

        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_eq!(result.removed, 2, "f8 and f9 are retired at the end");
        assert_eq!(rows(&store, D).len(), 10);
    }

    #[test]
    fn renamed_files_arriving_as_two_entries_on_two_pages_do_not_trip_an_incremental_update() {
        let store = fresh();
        seeded_ten(&store);
        let port = FakePort::queued(vec![
            Ok(page(
                vec![
                    file("/Books/g0.epub", "r", 1),
                    file("/Books/g1.epub", "r", 1),
                ],
                "c1",
                true,
            )),
            Ok(page(
                vec![deleted("/Books/f8.epub"), deleted("/Books/f9.epub")],
                "c2",
                false,
            )),
        ]);
        let ten = DiscoveryLimits {
            max_epubs: 10,
            ..limits()
        };

        let result = run(&port, &store, D, &ten).unwrap();

        assert_eq!(
            result,
            report(DiscoveryStatus::Complete, (2, 0, 2), 10, None)
        );
    }

    #[test]
    fn crossing_the_library_bound_keeps_earlier_pages_and_forgets_the_listing_so_it_is_never_stuck()
    {
        let store = fresh();
        let port = FakePort::queued(vec![
            Ok(page(
                vec![
                    file("/Books/a.epub", "r1", 1),
                    file("/Books/b.epub", "r2", 1),
                ],
                "c1",
                true,
            )),
            Ok(page(vec![file("/Books/c.epub", "r3", 1)], "c2", true)),
        ]);
        let tight = DiscoveryLimits {
            max_epubs: 2,
            ..limits()
        };

        let result = run(&port, &store, D, &tight).unwrap();

        assert_eq!(result.status, DiscoveryStatus::BoundReached);
        assert_eq!(result.notice, Some(SyncErrorCode::LibraryTooLarge));
        assert_eq!(
            rows(&store, D).len(),
            2,
            "the page that crossed rolled back"
        );
        let saved = state(&store, D);
        assert_eq!((saved.cursor, saved.relist_marker), (None, None));

        // The next run starts a full listing instead of meeting the same page.
        let port = FakePort::queued(vec![Ok(page(
            vec![file("/Books/a.epub", "r1", 1)],
            "d1",
            false,
        ))]);
        let result = run(&port, &store, D, &tight).unwrap();
        assert_eq!(port.requests()[0].url, DROPBOX_LIST_FOLDER);
        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_eq!(
            rows(&store, D),
            [row("a.epub", "r1", "pending")],
            "the library shrank and passes"
        );
    }

    #[test]
    fn the_entry_bound_is_per_run_and_the_listing_resumes_and_converges() {
        let store = fresh();
        let first = FakePort::queued(vec![
            Ok(page(
                vec![file("/Books/a.epub", "r1", 1), tagged("folder", "/Books/x")],
                "c1",
                true,
            )),
            Ok(page(
                vec![file("/Books/b.epub", "r2", 1), tagged("folder", "/Books/y")],
                "c2",
                false,
            )),
        ]);
        let tight = DiscoveryLimits {
            max_entries: 3,
            ..limits()
        };

        let result = run(&first, &store, D, &tight).unwrap();

        assert_eq!(result.status, DiscoveryStatus::BoundReached);
        assert_eq!(result.notice, Some(SyncErrorCode::LibraryTooLarge));
        assert_eq!(rows(&store, D), [row("a.epub", "r1", "pending")]);
        assert_eq!(
            state(&store, D).cursor.as_deref(),
            Some("c1"),
            "the cursor stays for the next run"
        );

        let second = FakePort::queued(vec![Ok(page(
            vec![file("/Books/b.epub", "r2", 1), tagged("folder", "/Books/y")],
            "c2",
            false,
        ))]);
        let result = run(&second, &store, D, &tight).unwrap();
        assert_eq!(
            second.requests()[0].body.as_deref(),
            Some(r#"{"cursor":"c1"}"#)
        );
        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_eq!(rows(&store, D).len(), 2);
    }

    #[test]
    fn the_request_cap_pauses_a_run_as_partial_and_the_next_run_continues() {
        let store = fresh();
        let port = FakePort::queued(vec![
            Ok(page(vec![], "c1", true)),
            Ok(page(vec![], "c2", true)),
            Ok(page(vec![], "c3", true)),
        ]);
        let tight = DiscoveryLimits {
            max_requests: 2,
            ..limits()
        };

        let result = run(&port, &store, D, &tight).unwrap();

        assert_eq!(port.urls().len(), 2);
        assert_eq!(result.status, DiscoveryStatus::Partial);
        assert_eq!(result.notice, None);
        assert_eq!(state(&store, D).cursor.as_deref(), Some("c2"));
    }

    #[test]
    fn a_file_deeper_than_the_bound_is_left_out_but_the_listing_completes() {
        let store = fresh();
        let port = FakePort::queued(vec![Ok(page(
            vec![
                file("/Books/a/b/c.epub", "r1", 1),
                file("/Books/a/b/c/d.epub", "r2", 1),
                file("/Books/top.epub", "r3", 1),
            ],
            "c1",
            false,
        ))]);
        let tight = DiscoveryLimits {
            max_depth: 3,
            ..limits()
        };

        let result = run(&port, &store, D, &tight).unwrap();

        assert_eq!(
            result,
            report(
                DiscoveryStatus::BoundReached,
                (2, 0, 0),
                2,
                Some(SyncErrorCode::LibraryTooLarge)
            )
        );
        assert_eq!(
            state(&store, D).cursor.as_deref(),
            Some("c1"),
            "the cursor still advances"
        );
    }

    #[test]
    fn the_wall_time_budget_ends_a_dropbox_run_as_partial_and_the_next_run_resumes() {
        let store = fresh();
        let port = full_listing();
        let none = DiscoveryLimits {
            budget: Duration::ZERO,
            ..limits()
        };
        let result = run(&port, &store, D, &none).unwrap();
        assert_eq!(result, report(DiscoveryStatus::Partial, (0, 0, 0), 0, None));
        assert!(port.urls().is_empty());

        let mut slow = full_listing();
        slow.delay = Duration::from_millis(60);
        let short = DiscoveryLimits {
            budget: Duration::from_millis(30),
            ..limits()
        };
        let result = run(&slow, &store, D, &short).unwrap();
        assert_eq!(result.status, DiscoveryStatus::Partial);
        assert_eq!(result.notice, None);
        assert_eq!(slow.urls().len(), 1);
        assert_eq!(state(&store, D).cursor.as_deref(), Some("c1"));

        let rest = FakePort::queued(vec![Ok(page(
            vec![file("/Books/Sub/Deep/c.epub", "r4", 30)],
            "c2",
            false,
        ))]);
        let result = run(&rest, &store, D, &limits()).unwrap();
        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_eq!(rows(&store, D).len(), 3);
    }

    #[test]
    fn dropbox_failures_are_fixed_codes_that_never_echo_the_reply() {
        let store = fresh();
        let sentinel = "SENTINEL-TOKEN-123";
        let cases: Vec<(Result<NativeReply, SyncError>, SyncErrorCode)> = vec![
            (Ok(reply(500, sentinel)), SyncErrorCode::ProviderRequestFailed),
            (Ok(reply(409, sentinel)), SyncErrorCode::ProviderRequestFailed),
            (Ok(reply(200, sentinel)), SyncErrorCode::ProviderRequestFailed),
            (
                Ok(reply(200, r#"{"entries":[],"cursor":"","has_more":false}"#)),
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                Ok(reply(
                    200,
                    &serde_json::json!({"entries": [], "cursor": "x".repeat(dropbox::MAX_CURSOR_BYTES + 1), "has_more": false}).to_string(),
                )),
                SyncErrorCode::ProviderRequestFailed,
            ),
            (
                Ok(NativeReply { status: 200, body: vec![], over_limit: true }),
                SyncErrorCode::ProviderRequestFailed,
            ),
            (Ok(reply(403, sentinel)), SyncErrorCode::ReauthorizationRequired),
            (Err(SyncError::new(SyncErrorCode::StaleSession)), SyncErrorCode::StaleSession),
            (
                Err(SyncError::new(SyncErrorCode::ReauthorizationRequired)),
                SyncErrorCode::ReauthorizationRequired,
            ),
            (Err(SyncError::new(SyncErrorCode::Offline)), SyncErrorCode::Offline),
        ];
        for (scripted, code) in cases {
            let port = FakePort::queued(vec![scripted]);
            let error = run(&port, &store, D, &limits()).unwrap_err();
            assert_eq!(error.code, code);
            let wire = serde_json::to_string(&error).unwrap();
            assert!(
                !wire.contains(sentinel) && !wire.contains("Books"),
                "{wire}"
            );
        }
        assert!(rows(&store, D).is_empty());
        assert_eq!(state(&store, D).cursor, None);
    }

    #[test]
    fn the_dropbox_cursor_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("minima.sqlite3");
        {
            let mut connection = rusqlite::Connection::open(&db).unwrap();
            crate::content_store::migrate(&mut connection).unwrap();
            crate::catalog_schema::migrate(&mut connection).unwrap();
        }
        let first: SharedStore = Arc::new(Mutex::new(RemoteFilesStore::open(&db).unwrap()));
        let one_page = DiscoveryLimits {
            max_requests: 1,
            ..limits()
        };
        let result = run(&full_listing(), &first, D, &one_page).unwrap();
        assert_eq!(result.status, DiscoveryStatus::Partial);
        drop(first);

        let second: SharedStore = Arc::new(Mutex::new(RemoteFilesStore::open(&db).unwrap()));
        let port = FakePort::queued(vec![Ok(page(
            vec![file("/Books/Sub/Deep/c.epub", "r4", 30)],
            "c2",
            false,
        ))]);
        let result = run(&port, &second, D, &limits()).unwrap();
        assert_eq!(
            port.requests()[0].body.as_deref(),
            Some(r#"{"cursor":"c1"}"#)
        );
        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_eq!(rows(&second, D).len(), 3);
    }

    // ---- WebDAV ------------------------------------------------------------

    const A: &str = "https://dav.example.test/books/A/";
    const E: &str = "https://dav.example.test/books/E/";
    const BC: &str = "https://dav.example.test/books/A/B%20C/";

    fn tree() -> FakePort {
        FakePort::routed(vec![
            (
                ROOT,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/", Some(&strong("root"))),
                        dav_file("D:", "/books/r.epub", Some(&strong("e1")), "5"),
                        dav_collection("D:", "/books/A/", Some(&strong("ea"))),
                        dav_collection("D:", "/books/E/", Some(&strong("ee"))),
                    ],
                ),
            ),
            (
                A,
                multistatus(
                    "d:",
                    &[
                        dav_collection("d:", "/books/A/", Some(&strong("ea"))),
                        dav_file("d:", "/books/A/b.epub", Some(&strong("e2")), "7"),
                        dav_file("d:", "/books/A/c.txt", Some(&strong("e3")), "1"),
                        dav_collection("d:", "/books/A/B%20C/", Some(&strong("eb"))),
                    ],
                ),
            ),
            (
                BC,
                multistatus(
                    "",
                    &[
                        dav_collection("", "/books/A/B%20C/", Some(&strong("eb"))),
                        dav_file("", "/books/A/B%20C/d.epub", Some(&strong("e4")), "9"),
                    ],
                ),
            ),
            (
                E,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/E/", Some(&strong("ee"))),
                        dav_file("D:", "/books/E/e.epub", Some(&strong("e5")), "3"),
                    ],
                ),
            ),
        ])
    }

    fn only_root(extra: Vec<String>) -> FakePort {
        let mut parts = vec![dav_collection("D:", "/books/", None)];
        parts.extend(extra);
        FakePort::routed(vec![(ROOT, multistatus("D:", &parts))])
    }

    fn etags(store: &SharedStore) -> BTreeMap<String, String> {
        serde_json::from_str(&state(store, W).collection_etags_json.unwrap()).unwrap()
    }

    #[test]
    fn a_webdav_walk_is_breadth_first_and_records_strong_etags_as_revisions() {
        let store = fresh();
        let port = tree();

        let result = run(&port, &store, W, &limits()).unwrap();

        assert_eq!(
            result,
            report(DiscoveryStatus::Complete, (4, 0, 0), 4, None)
        );
        assert_eq!(port.urls(), [ROOT, A, E, BC]);
        for request in port.requests() {
            assert_eq!(request.method, "PROPFIND");
            assert_eq!(request.headers.get("depth").map(String::as_str), Some("1"));
            assert!(!request.headers.contains_key("authorization"));
            assert!(request.body.as_deref().unwrap().contains("<getetag/>"));
        }
        assert_eq!(
            rows(&store, W),
            [
                row("A/B C/d.epub", "\"e4\"", "pending"),
                row("A/b.epub", "\"e2\"", "pending"),
                row("E/e.epub", "\"e5\"", "pending"),
                row("r.epub", "\"e1\"", "pending"),
            ]
        );
        assert_eq!(
            etags(&store).into_iter().collect::<Vec<_>>(),
            [
                ("A".to_owned(), "\"ea\"".to_owned()),
                ("A/B C".to_owned(), "\"eb\"".to_owned()),
                ("E".to_owned(), "\"ee\"".to_owned()),
            ]
        );
        let saved = state(&store, W);
        assert_eq!((saved.walk_json, saved.relist_marker), (None, None));
        assert!(rows(&store, D).is_empty(), "providers are separate");
        assert_eq!(outbox_len(&store), 0);
    }

    #[test]
    fn a_weak_missing_or_sizeless_file_is_unsupported_or_left_out() {
        let store = fresh();
        let port = only_root(vec![
            dav_file("D:", "/books/weak.epub", Some("W/&quot;w&quot;"), "1"),
            dav_file("D:", "/books/none.epub", None, "1"),
            dav_file("D:", "/books/strong.epub", Some(&strong("s")), "1"),
            dav_file("D:", "/books/odd.epub", Some("unquoted"), "1"),
            dav_file("D:", "/books/nosize.epub", Some(&strong("n")), ""),
            dav_file("D:", "/books/badsize.epub", Some(&strong("b")), "12x"),
        ]);

        let result = run(&port, &store, W, &limits()).unwrap();

        assert_eq!(result.pending_extraction, 1);
        assert_eq!(
            rows(&store, W),
            [
                row("none.epub", "", "unsupported"),
                row("odd.epub", "", "unsupported"),
                row("strong.epub", "\"s\"", "pending"),
                row("weak.epub", "", "unsupported"),
            ]
        );
    }

    #[test]
    fn a_strong_etag_turning_weak_keeps_the_linked_row() {
        let store = fresh();
        run(
            &only_root(vec![dav_file(
                "D:",
                "/books/a.epub",
                Some(&strong("e1")),
                "1",
            )]),
            &store,
            W,
            &limits(),
        )
        .unwrap();
        link(&store, "a.epub");

        let port = only_root(vec![dav_file(
            "D:",
            "/books/a.epub",
            Some("W/&quot;e2&quot;"),
            "1",
        )]);
        let result = run(&port, &store, W, &limits()).unwrap();

        assert_eq!(result.removed, 0);
        assert_eq!(
            rows(&store, W),
            [
                row("a.epub", "", "unsupported"),
                row("a.epub", "\"e1\"", "ready")
            ]
        );
    }

    #[test]
    fn an_unchanged_collection_etag_skips_its_subtree_and_keeps_its_rows() {
        let store = fresh();
        run(&tree(), &store, W, &limits()).unwrap();

        // Same ETags everywhere: only the folder itself is listed.
        let port = FakePort::routed(vec![(
            ROOT,
            tree().routes.lock().unwrap()[ROOT].clone().unwrap(),
        )]);
        let result = run(&port, &store, W, &limits()).unwrap();
        assert_eq!(port.urls(), [ROOT]);
        assert_eq!(
            result,
            report(DiscoveryStatus::Complete, (0, 0, 0), 4, None)
        );
        assert_eq!(rows(&store, W).len(), 4);
        assert_eq!(
            etags(&store).len(),
            3,
            "the skipped subtree's ETags are carried"
        );

        // A changed: it is listed again, its unchanged child B is not, and the
        // file A no longer lists is retired while B's file survives.
        let port = FakePort::routed(vec![
            (
                ROOT,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/", None),
                        dav_file("D:", "/books/r.epub", Some(&strong("e1")), "5"),
                        dav_collection("D:", "/books/A/", Some(&strong("ea2"))),
                        dav_collection("D:", "/books/E/", Some(&strong("ee"))),
                    ],
                ),
            ),
            (
                A,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/A/", Some(&strong("ea2"))),
                        dav_collection("D:", "/books/A/B%20C/", Some(&strong("eb"))),
                    ],
                ),
            ),
        ]);
        let result = run(&port, &store, W, &limits()).unwrap();
        assert_eq!(port.urls(), [ROOT, A]);
        assert_eq!(result.removed, 1);
        assert_eq!(
            rows(&store, W),
            [
                row("A/B C/d.epub", "\"e4\"", "pending"),
                row("E/e.epub", "\"e5\"", "pending"),
                row("r.epub", "\"e1\"", "pending"),
            ]
        );
        let saved = etags(&store);
        assert_eq!(saved.get("A").map(String::as_str), Some("\"ea2\""));
        assert!(saved.contains_key("A/B C") && saved.contains_key("E"));
    }

    #[test]
    fn saved_etags_older_than_seven_days_are_ignored() {
        let store = fresh();
        run(&tree(), &store, W, &limits()).unwrap();
        sql(
            &store,
            "UPDATE discovery_state SET last_full_verification_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days')",
        );
        let port = tree();

        run(&port, &store, W, &limits()).unwrap();

        assert_eq!(
            port.urls(),
            [ROOT, A, E, BC],
            "nothing is skipped on stale ETags"
        );

        // Fresh again: the walk that just completed refreshed the time.
        let again = FakePort::routed(vec![(
            ROOT,
            tree().routes.lock().unwrap()[ROOT].clone().unwrap(),
        )]);
        run(&again, &store, W, &limits()).unwrap();
        assert_eq!(again.urls(), [ROOT]);
    }

    #[test]
    fn a_collection_without_an_etag_is_never_skipped() {
        let store = fresh();
        let listing = |own: Option<&str>| {
            FakePort::routed(vec![
                (
                    ROOT,
                    multistatus(
                        "D:",
                        &[
                            dav_collection("D:", "/books/", None),
                            dav_collection("D:", "/books/A/", own),
                        ],
                    ),
                ),
                (
                    A,
                    multistatus(
                        "D:",
                        &[
                            dav_collection("D:", "/books/A/", own),
                            dav_file("D:", "/books/A/a.epub", Some(&strong("e")), "1"),
                        ],
                    ),
                ),
            ])
        };
        run(&listing(None), &store, W, &limits()).unwrap();
        let again = listing(None);
        run(&again, &store, W, &limits()).unwrap();
        assert_eq!(again.urls().len(), 2);
    }

    #[test]
    fn dot_prefixed_collections_cost_no_request() {
        let store = fresh();
        let port = only_root(vec![
            dav_collection("D:", "/books/.git/", Some(&strong("g"))),
            dav_collection("D:", "/books/.Trash/", None),
        ]);
        run(&port, &store, W, &limits()).unwrap();
        assert_eq!(port.urls(), [ROOT]);
    }

    #[test]
    fn a_complete_walk_retires_what_disappeared_by_the_disappearance_rules() {
        let store = fresh();
        run(&tree(), &store, W, &limits()).unwrap();
        link(&store, "r.epub");

        let result = run(&only_root(vec![]), &store, W, &limits()).unwrap();

        assert_eq!(result.removed, 4);
        assert_eq!(rows(&store, W), [row("r.epub", "\"e1\"", "no-remote-copy")]);
        assert_eq!(
            state(&store, W).collection_etags_json.as_deref(),
            Some("{}")
        );
    }

    #[test]
    fn a_changed_etag_at_the_same_path_is_a_changed_file() {
        let store = fresh();
        let one = |etag: &str| {
            only_root(vec![dav_file(
                "D:",
                "/books/a.epub",
                Some(&strong(etag)),
                "1",
            )])
        };
        run(&one("v1"), &store, W, &limits()).unwrap();
        let result = run(&one("v2"), &store, W, &limits()).unwrap();
        assert_eq!(
            result,
            report(DiscoveryStatus::Complete, (0, 1, 0), 1, None)
        );
        assert_eq!(rows(&store, W), [row("a.epub", "\"v2\"", "pending")]);
    }

    #[test]
    fn hostile_entries_in_a_listing_are_never_recorded() {
        let store = fresh();
        let mut parts = Vec::new();
        for href in [
            "/books/%2e%2e/evil.epub",
            "https://evil.example.test/books/x.epub",
            "/books//dbl.epub",
            "/books/sub/../up.epub",
            "/other/x.epub",
            "/books/enc%2Fslash.epub",
            "/books/A/nested.epub",
            "/books/.hidden.epub",
            "/books/notes.txt",
        ] {
            parts.push(dav_file("D:", href, Some(&strong("e")), "1"));
        }
        parts.push(dav_file("D:", "/books/ok.epub", Some(&strong("e")), "1"));

        run(&only_root(parts), &store, W, &limits()).unwrap();

        assert_eq!(rows(&store, W), [row("ok.epub", "\"e\"", "pending")]);
    }

    #[test]
    fn a_reply_that_does_not_name_the_collection_changes_nothing_and_sweeps_nothing() {
        let store = fresh();
        run(&tree(), &store, W, &limits()).unwrap();
        let before = rows(&store, W);
        let saved = etags(&store);
        sql(
            &store,
            "UPDATE discovery_state SET last_full_verification_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days')",
        );
        let replies = [
            // A 207 with no responses at all.
            multistatus("D:", &[]),
            // A proxy that rewrote the base path: nothing resolves, the own response included.
            multistatus(
                "D:",
                &[
                    dav_collection("D:", "/remote.php/dav/books/", Some(&strong("x"))),
                    dav_file(
                        "D:",
                        "/remote.php/dav/books/a.epub",
                        Some(&strong("e")),
                        "1",
                    ),
                ],
            ),
            // Another host entirely.
            multistatus(
                "D:",
                &[
                    dav_collection("D:", "https://cdn.example.test/books/", None),
                    dav_file(
                        "D:",
                        "https://cdn.example.test/books/a.epub",
                        Some(&strong("e")),
                        "1",
                    ),
                ],
            ),
            // The own response is there but every child is refused.
            multistatus(
                "D:",
                &[
                    dav_collection("D:", "/books/", None),
                    dav_file("D:", "/books/%2e%2e/a.epub", Some(&strong("e")), "1"),
                ],
            ),
        ];
        for scripted in replies {
            let port = FakePort::routed(vec![(ROOT, scripted)]);
            let error = run(&port, &store, W, &limits()).unwrap_err();
            assert_eq!(error.code, SyncErrorCode::ProviderRequestFailed);
            assert_eq!(rows(&store, W), before, "nothing was swept");
            assert_eq!(etags(&store), saved, "no ETag was saved");
        }
    }

    #[test]
    fn servers_that_escape_the_folder_differently_still_list() {
        let cases = [
            (
                "https://dav.example.test/My%20Books",
                "/My Books/",
                "/My Books/a.epub",
            ),
            (
                "https://dav.example.test/My%20Books",
                "/My%20Books/",
                "/My%20Books/a.epub",
            ),
            (
                "https://dav.example.test/Libri%20(EPUB)",
                "/Libri%20%28EPUB%29/",
                "/Libri%20%28EPUB%29/a.epub",
            ),
            (
                "https://dav.example.test/Caf%C3%A9",
                "/Caf%c3%a9/",
                "/Caf%c3%a9/a.epub",
            ),
            (
                "https://dav.example.test/Caf%c3%a9",
                "/Caf%C3%A9/",
                "/Caf%C3%A9/a.epub",
            ),
        ];
        for (destination, own, child) in cases {
            let store = fresh();
            let url = webdav::propfind(destination, "").unwrap().url;
            let port = FakePort::routed(vec![(
                &url,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", own, None),
                        dav_file("D:", child, Some(&strong("e")), "1"),
                    ],
                ),
            )]);

            let result = run_in(&port, &store, W, SCOPE, destination, &limits()).unwrap();

            assert_eq!(result.added, 1, "{destination} vs {child}");
            assert_eq!(rows(&store, W), [row("a.epub", "\"e\"", "pending")]);
        }
    }

    #[test]
    fn an_unreadable_collection_below_the_folder_is_skipped_and_its_rows_stay() {
        for status in [403, 404, 423] {
            let store = fresh();
            run(&tree(), &store, W, &limits()).unwrap();
            let before = rows(&store, W);
            // A's own ETag changed, so it is listed again, and now cannot be read.
            let port = FakePort::routed(vec![
                (
                    ROOT,
                    multistatus(
                        "D:",
                        &[
                            dav_collection("D:", "/books/", None),
                            dav_file("D:", "/books/r.epub", Some(&strong("e1")), "5"),
                            dav_collection("D:", "/books/A/", Some(&strong("ea-new"))),
                            dav_collection("D:", "/books/E/", Some(&strong("ee"))),
                        ],
                    ),
                ),
                (A, reply(status, "forbidden")),
            ]);

            let result = run(&port, &store, W, &limits()).unwrap();

            assert_eq!(result.status, DiscoveryStatus::Partial, "{status}");
            assert_eq!(result.removed, 0, "{status}");
            assert_eq!(
                rows(&store, W),
                before,
                "{status}: the rows of the unread subtree stay"
            );
            assert_eq!(
                state(&store, W).collection_etags_json.as_deref(),
                Some("{}"),
                "{status}: no ETag is promoted after a skip, so the next walk retries"
            );
        }
    }

    #[test]
    fn the_folder_itself_failing_is_an_error_with_the_right_code() {
        let store = fresh();
        let sentinel = "SENTINEL-PASSWORD";
        let body = format!("<html>{sentinel}</html>");
        let cases = [
            (reply(404, &body), SyncErrorCode::WebdavFolderUnusable),
            (reply(403, &body), SyncErrorCode::ReauthorizationRequired),
            (reply(423, &body), SyncErrorCode::ProviderRequestFailed),
            (reply(500, &body), SyncErrorCode::ProviderRequestFailed),
            (reply(200, &body), SyncErrorCode::ProviderRequestFailed),
            (reply(207, &body), SyncErrorCode::ProviderRequestFailed),
            (
                reply(207, "<D:multistatus"),
                SyncErrorCode::ProviderRequestFailed,
            ),
        ];
        for (scripted, code) in cases {
            let port = FakePort::routed(vec![(ROOT, scripted)]);
            let error = run(&port, &store, W, &limits()).unwrap_err();
            assert_eq!(error.code, code);
            assert!(!serde_json::to_string(&error).unwrap().contains(sentinel));
        }
        // A server error below the folder is a provider failure, not a skip.
        let port = FakePort::routed(vec![
            (
                ROOT,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/", None),
                        dav_collection("D:", "/books/A/", None),
                    ],
                ),
            ),
            (A, reply(500, "")),
        ]);
        let error = run(&port, &store, W, &limits()).unwrap_err();
        assert_eq!(error.code, SyncErrorCode::ProviderRequestFailed);
    }

    #[test]
    fn a_listing_below_the_folder_with_only_refused_children_is_skipped_not_swept() {
        let store = fresh();
        run(&tree(), &store, W, &limits()).unwrap();
        let before = rows(&store, W);
        sql(
            &store,
            "UPDATE discovery_state SET last_full_verification_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days')",
        );
        let port = FakePort::routed(vec![
            (
                ROOT,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/", None),
                        dav_file("D:", "/books/r.epub", Some(&strong("e1")), "5"),
                        dav_collection("D:", "/books/A/", None),
                        dav_collection("D:", "/books/E/", None),
                    ],
                ),
            ),
            (
                A,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/A/", Some(&strong("ea"))),
                        dav_file("D:", "/books/A/%2e%2e/x.epub", Some(&strong("e")), "1"),
                    ],
                ),
            ),
            (
                E,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/E/", None),
                        dav_file("D:", "/books/E/e.epub", Some(&strong("e5")), "3"),
                    ],
                ),
            ),
        ]);

        let result = run(&port, &store, W, &limits()).unwrap();

        assert_eq!(result.status, DiscoveryStatus::Partial);
        assert_eq!(result.removed, 0);
        assert_eq!(
            rows(&store, W),
            before,
            "the rows under the untrusted listing stay"
        );
        assert_eq!(
            state(&store, W).collection_etags_json.as_deref(),
            Some("{}")
        );
    }

    #[test]
    fn the_library_and_entry_bounds_of_a_walk_keep_what_was_found() {
        let root = |extra: Vec<String>| {
            let mut parts = vec![
                dav_collection("D:", "/books/", None),
                dav_file("D:", "/books/a.epub", Some(&strong("e1")), "1"),
                dav_collection("D:", "/books/A/", Some(&strong("ea"))),
            ];
            parts.extend(extra);
            multistatus("D:", &parts)
        };
        let seed = |store: &SharedStore| {
            sql(
                store,
                "INSERT INTO remote_files(provider,path,revision,size,status,seen_at) VALUES
                 ('webdav','old.epub','\"o\"',1,'pending','earlier'),
                 ('webdav','A/kept.epub','\"k\"',1,'pending','earlier')",
            );
        };
        // A collection below the folder over the multistatus byte bound is left as
        // it was, with the notice; the walk goes on and ends as partial.
        let store = fresh();
        seed(&store);
        let port = FakePort::routed(vec![
            (ROOT, root(vec![])),
            (
                A,
                NativeReply {
                    status: 207,
                    body: vec![],
                    over_limit: true,
                },
            ),
        ]);
        let result = run(&port, &store, W, &limits()).unwrap();
        assert_eq!(
            result,
            report(
                DiscoveryStatus::Partial,
                (1, 0, 1),
                2,
                Some(SyncErrorCode::LibraryTooLarge)
            )
        );
        assert_eq!(
            rows(&store, W),
            [
                row("A/kept.epub", "\"k\"", "pending"),
                row("a.epub", "\"e1\"", "pending")
            ],
            "the rows under the oversized collection stay; the unseen one is swept"
        );
        let saved = state(&store, W);
        assert_eq!(
            (saved.collection_etags_json.as_deref(), saved.walk_json),
            (Some("{}"), None),
            "no ETag is promoted after a skip"
        );

        // A reply that is too wide to read counts as the same.
        let store = fresh();
        seed(&store);
        let wide = FakePort::routed(vec![
            (ROOT, root(vec![])),
            (
                A,
                reply(
                    207,
                    &format!(
                        "<D:multistatus xmlns:D=\"DAV:\">{}</D:multistatus>",
                        "<a/>".repeat(webdav::MULTISTATUS_XML.max_nodes + 1)
                    ),
                ),
            ),
        ]);
        let result = run(&wide, &store, W, &limits()).unwrap();
        assert_eq!(result.status, DiscoveryStatus::Partial);
        assert_eq!(result.notice, Some(SyncErrorCode::LibraryTooLarge));
        assert_eq!(rows(&store, W).len(), 2);

        // The folder itself over the bound ends the run and forgets the walk.
        let store = fresh();
        seed(&store);
        let port = FakePort::routed(vec![(
            ROOT,
            NativeReply {
                status: 207,
                body: vec![],
                over_limit: true,
            },
        )]);
        let result = run(&port, &store, W, &limits()).unwrap();
        assert_eq!(result.status, DiscoveryStatus::BoundReached);
        assert_eq!(rows(&store, W).len(), 2, "nothing is swept");
        assert_eq!(state(&store, W).walk_json, None);

        // The EPUB bound rolls back the collection that crosses it.
        let store = fresh();
        let port = FakePort::routed(vec![
            (ROOT, root(vec![])),
            (
                A,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/A/", None),
                        dav_file("D:", "/books/A/b.epub", Some(&strong("e2")), "1"),
                    ],
                ),
            ),
        ]);
        let tight = DiscoveryLimits {
            max_epubs: 1,
            ..limits()
        };
        let result = run(&port, &store, W, &tight).unwrap();
        assert_eq!(result.status, DiscoveryStatus::BoundReached);
        assert_eq!(rows(&store, W), [row("a.epub", "\"e1\"", "pending")]);
        assert_eq!(state(&store, W).walk_json, None, "the walk was forgotten");
    }

    #[test]
    fn a_collection_larger_than_a_whole_run_is_listed_alone_and_the_walk_converges() {
        // The entry bound is per run. The folder alone (3 entries counting itself)
        // is over a bound of 2, yet it is applied as the first listing of its run,
        // so every run makes progress and the walk cannot meet the same collection
        // for ever.
        let store = fresh();
        let tight = DiscoveryLimits {
            max_entries: 2,
            ..limits()
        };
        let root = multistatus(
            "D:",
            &[
                dav_collection("D:", "/books/", None),
                dav_file("D:", "/books/a.epub", Some(&strong("e1")), "1"),
                dav_collection("D:", "/books/A/", Some(&strong("ea"))),
            ],
        );
        let a = multistatus(
            "D:",
            &[
                dav_collection("D:", "/books/A/", Some(&strong("ea"))),
                dav_file("D:", "/books/A/b.epub", Some(&strong("e2")), "1"),
            ],
        );
        let first = FakePort::routed(vec![(ROOT, root.clone()), (A, a.clone())]);
        let result = run(&first, &store, W, &tight).unwrap();
        assert_eq!(result.status, DiscoveryStatus::BoundReached);
        assert_eq!(result.notice, Some(SyncErrorCode::LibraryTooLarge));
        assert_eq!(
            first.urls(),
            [ROOT],
            "the run stopped after the first listing"
        );
        assert_eq!(rows(&store, W), [row("a.epub", "\"e1\"", "pending")]);
        let saved = state(&store, W);
        assert!(saved.walk_json.is_some() && saved.relist_marker.is_some());

        let second = FakePort::routed(vec![(ROOT, root), (A, a)]);
        let result = run(&second, &store, W, &tight).unwrap();
        assert_eq!(
            second.urls(),
            [A],
            "the walk resumed at the next collection"
        );
        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_eq!(rows(&store, W).len(), 2);
    }

    #[test]
    fn a_collection_deeper_than_the_bound_is_not_listed_but_the_walk_completes() {
        let store = fresh();
        let port = FakePort::routed(vec![
            (
                ROOT,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/", None),
                        dav_collection("D:", "/books/A/", None),
                    ],
                ),
            ),
            (
                A,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/A/", None),
                        dav_file("D:", "/books/A/a.epub", Some(&strong("e")), "1"),
                        dav_collection("D:", "/books/A/B/", None),
                    ],
                ),
            ),
        ]);
        let tight = DiscoveryLimits {
            max_depth: 2,
            ..limits()
        };

        let result = run(&port, &store, W, &tight).unwrap();

        assert_eq!(port.urls(), [ROOT, A]);
        assert_eq!(result.status, DiscoveryStatus::BoundReached);
        assert_eq!(result.notice, Some(SyncErrorCode::LibraryTooLarge));
        assert_eq!(rows(&store, W), [row("A/a.epub", "\"e\"", "pending")]);
        assert!(
            state(&store, W).collection_etags_json.is_some(),
            "the walk completed"
        );
    }

    #[test]
    fn a_walk_longer_than_one_run_converges_resumes_the_same_walk_and_sweeps_only_at_the_end() {
        let store = fresh();
        sql(
            &store,
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('webdav','gone/old.epub','\"o\"',1,'pending','earlier')",
        );
        // One request per run stands for a wall-time budget that is always short.
        let one_request = DiscoveryLimits {
            max_requests: 1,
            ..limits()
        };
        let mut statuses = Vec::new();
        let mut markers = Vec::new();
        for _ in 0..8 {
            let port = tree();
            let result = run(&port, &store, W, &one_request).unwrap();
            statuses.push(result.status);
            markers.push(state(&store, W).relist_marker);
            if result.status == DiscoveryStatus::Complete {
                assert_eq!(
                    result.removed, 1,
                    "the old row is swept by the run that completes"
                );
                break;
            }
            assert!(
                rows(&store, W).iter().any(|r| r.0 == "gone/old.epub"),
                "an interrupted walk never deletes"
            );
        }
        assert_eq!(
            statuses,
            [
                DiscoveryStatus::Partial,
                DiscoveryStatus::Partial,
                DiscoveryStatus::Partial,
                DiscoveryStatus::Complete
            ]
        );
        assert!(
            markers[..3].iter().all(|m| m.is_some() && *m == markers[0]),
            "every run resumed the same walk: {markers:?}"
        );
        assert_eq!(
            rows(&store, W).len(),
            4,
            "all four files, and not the old row"
        );
        assert_eq!(etags(&store).len(), 3);
        assert_eq!(state(&store, W).walk_json, None);
    }

    #[test]
    fn a_walk_checkpoints_while_it_runs() {
        let store = fresh();
        // Forty collections under the folder, each holding one file.
        let mut routes = vec![(
            ROOT.to_owned(),
            multistatus(
                "D:",
                &std::iter::once(dav_collection("D:", "/books/", None))
                    .chain((0..40).map(|n| dav_collection("D:", &format!("/books/c{n:02}/"), None)))
                    .collect::<Vec<_>>(),
            ),
        )];
        for n in 0..40 {
            routes.push((
                format!("https://dav.example.test/books/c{n:02}/"),
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", &format!("/books/c{n:02}/"), None),
                        dav_file(
                            "D:",
                            &format!("/books/c{n:02}/f.epub"),
                            Some(&strong("e")),
                            "1",
                        ),
                    ],
                ),
            ));
        }
        let port = FakePort::default();
        for (url, scripted) in routes {
            port.routes.lock().unwrap().insert(url, Ok(scripted));
        }
        // The folder and 33 collections, then paused: past the checkpoint at 32.
        let cap = DiscoveryLimits {
            max_requests: 34,
            ..limits()
        };
        let result = run(&port, &store, W, &cap).unwrap();
        assert_eq!(result.status, DiscoveryStatus::Partial);
        let saved: Walk = serde_json::from_str(&state(&store, W).walk_json.unwrap()).unwrap();
        assert_eq!(
            saved.queue.len(),
            40 - 33,
            "the walk was saved with its queue"
        );
        assert_eq!(saved.listed, 34);

        // A crash after the checkpoint: the save that would follow it fails, and
        // the checkpoint is what a restart finds.
        let store = fresh();
        sql(
            &store,
            "CREATE TRIGGER fail_save BEFORE UPDATE ON discovery_state
             WHEN NEW.walk_json LIKE '%\"listed\":34%' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
        );
        let error = run(&port, &store, W, &cap).unwrap_err();
        assert_eq!(error.code, SyncErrorCode::StorageError);
        let kept: Walk = serde_json::from_str(&state(&store, W).walk_json.unwrap()).unwrap();
        assert_eq!(kept.listed, 32, "the checkpoint survived");
        assert_eq!(kept.queue.len(), 40 - 31);
    }

    #[test]
    fn a_walk_in_progress_belongs_to_one_scope_and_destination() {
        let store = fresh();
        let one_request = DiscoveryLimits {
            max_requests: 1,
            ..limits()
        };
        run(&tree(), &store, W, &one_request).unwrap();
        let first_marker = state(&store, W).relist_marker.unwrap();
        assert_eq!(rows(&store, W).len(), 1);

        // Another account (the same folder): the walk starts over from the folder.
        let port = tree();
        let result = run_in(&port, &store, W, "scope-b", DAV, &limits()).unwrap();
        assert_eq!(port.urls(), [ROOT, A, E, BC]);
        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_ne!(first_marker, "", "a marker was assigned");
        assert_eq!(state(&store, W).scope.as_deref(), Some("scope-b"));

        // Another folder: what the first folder listed is swept by the full walk.
        let other = "https://dav.example.test/other";
        let port = FakePort::routed(vec![(
            "https://dav.example.test/other/",
            multistatus(
                "D:",
                &[
                    dav_collection("D:", "/other/", None),
                    dav_file("D:", "/other/z.epub", Some(&strong("z")), "1"),
                ],
            ),
        )]);
        let result = run_in(&port, &store, W, "scope-c", other, &limits()).unwrap();
        assert_eq!(result.removed, 4);
        assert_eq!(rows(&store, W), [row("z.epub", "\"z\"", "pending")]);
        assert!(
            state(&store, W).collection_etags_json.as_deref() == Some("{}"),
            "the old folder's ETags did not survive"
        );
    }

    #[test]
    fn a_failure_mid_walk_keeps_the_walk_and_deletes_nothing() {
        let store = fresh();
        run(&tree(), &store, W, &limits()).unwrap();
        let before = rows(&store, W);
        sql(
            &store,
            "UPDATE discovery_state SET last_full_verification_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days')",
        );
        // Cancelled (the session ended) on the second request.
        let port = FakePort::routed(vec![(
            ROOT,
            multistatus(
                "D:",
                &[
                    dav_collection("D:", "/books/", None),
                    dav_collection("D:", "/books/A/", Some(&strong("changed"))),
                ],
            ),
        )])
        .route_error(A, SyncError::new(SyncErrorCode::StaleSession));

        let error = run(&port, &store, W, &limits()).unwrap_err();

        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_eq!(rows(&store, W), before, "nothing unseen was retired");
        let saved: Walk = serde_json::from_str(&state(&store, W).walk_json.unwrap()).unwrap();
        assert_eq!(
            saved.queue.front().map(|q| q.path.as_str()),
            Some("A"),
            "it resumes at A"
        );

        // Out of time after the first listing.
        let store = fresh();
        let mut slow = tree();
        slow.delay = Duration::from_millis(60);
        let short = DiscoveryLimits {
            budget: Duration::from_millis(30),
            ..limits()
        };
        let result = run(&slow, &store, W, &short).unwrap();
        assert_eq!(result.status, DiscoveryStatus::Partial);
        assert_eq!(slow.urls().len(), 1);
        assert!(state(&store, W).walk_json.is_some());
    }

    #[test]
    fn a_webdav_restart_resumes_the_persisted_walk() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("minima.sqlite3");
        {
            let mut connection = rusqlite::Connection::open(&db).unwrap();
            crate::content_store::migrate(&mut connection).unwrap();
            crate::catalog_schema::migrate(&mut connection).unwrap();
        }
        let first: SharedStore = Arc::new(Mutex::new(RemoteFilesStore::open(&db).unwrap()));
        let one_request = DiscoveryLimits {
            max_requests: 1,
            ..limits()
        };
        run(&tree(), &first, W, &one_request).unwrap();
        drop(first);

        let second: SharedStore = Arc::new(Mutex::new(RemoteFilesStore::open(&db).unwrap()));
        let port = tree();
        let result = run(&port, &second, W, &limits()).unwrap();
        assert_eq!(port.urls(), [A, E, BC], "the folder is not listed again");
        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_eq!(rows(&second, W).len(), 4);
    }

    // ---- review fixes: case folding, trust window, unrecordable entries ----

    fn verification(store: &SharedStore) -> Option<String> {
        store
            .lock()
            .unwrap()
            .connection()
            .query_row(
                "SELECT last_full_verification_at FROM discovery_state WHERE provider = 'webdav'",
                [],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn only_the_folder_of_tree() -> FakePort {
        FakePort::routed(vec![(
            ROOT,
            tree().routes.lock().unwrap()[ROOT].clone().unwrap(),
        )])
    }

    fn padded(scripted: NativeReply, bytes: usize) -> NativeReply {
        let text =
            reply_text(scripted).replacen("?>", &format!("?><!--{}-->", "x".repeat(bytes)), 1);
        reply(207, &text)
    }

    #[test]
    fn non_ascii_deletions_apply_to_what_a_full_listing_recorded() {
        let store = fresh();
        let port = FakePort::queued(vec![Ok(page(
            vec![
                file("/Libri/ÉCOLE/Ä.epub", "r1", 1),
                file("/Libri/ΟΔΟΣ.epub", "r2", 1),
                file("/Libri/keep.epub", "r3", 1),
            ],
            "c1",
            false,
        ))]);
        run_in(&port, &store, D, SCOPE, "/Libri", &limits()).unwrap();
        assert_eq!(rows(&store, D).len(), 3);

        // A deleted entry carries only the lower-case path.
        let port = FakePort::queued(vec![Ok(page(
            vec![deleted("/Libri/école"), deleted("/Libri/ΟΔΟΣ.epub")],
            "c2",
            false,
        ))]);
        let result = run_in(&port, &store, D, SCOPE, "/Libri", &limits()).unwrap();

        assert_eq!(result.removed, 2);
        assert_eq!(rows(&store, D), [row("keep.epub", "r3", "pending")]);
    }

    #[test]
    fn a_deleted_approved_folder_retires_every_row_by_the_usual_rule() {
        for shown in ["/Books", "/BOOKS"] {
            let store = fresh();
            run(&full_listing(), &store, D, &limits()).unwrap();
            link(&store, "a.epub");
            let port = FakePort::queued(vec![Ok(page(vec![deleted(shown)], "c3", false))]);

            let result = run(&port, &store, D, &limits()).unwrap();

            assert_eq!(result.removed, 3, "{shown}");
            assert_eq!(rows(&store, D), [row("a.epub", "r1", "no-remote-copy")]);
        }
    }

    #[test]
    fn a_dropbox_entry_that_cannot_be_recorded_is_never_taken_for_deleted() {
        let no_display = serde_json::json!({
            ".tag": "file", "path_lower": "/books/a.epub", "rev": "r9", "size": 1
        });
        let no_size = serde_json::json!({
            ".tag": "file", "path_lower": "/books/a.epub", "path_display": "/Books/a.epub", "rev": "r9"
        });
        for bad in [no_display, no_size, file("/Books/a.epub", "r9", -1)] {
            let store = fresh();
            run(&full_listing(), &store, D, &limits()).unwrap();
            // A reset forces a full relist, which meets the bad entry and one good one.
            let port = FakePort::queued(vec![
                Ok(reset()),
                Ok(page(
                    vec![
                        bad.clone(),
                        file("/Books/Sub/B.EPUB", "r2", 20),
                        file("/Other/outside.epub", "r", 1),
                    ],
                    "n1",
                    false,
                )),
            ]);

            let result = run(&port, &store, D, &limits()).unwrap();

            assert_eq!(result.status, DiscoveryStatus::Partial, "{bad}");
            assert_eq!(result.removed, 0, "{bad}: nothing is swept");
            assert_eq!(rows(&store, D).len(), 3, "{bad}");
            assert!(rows(&store, D).contains(&row("a.epub", "r1", "pending")));
            let saved = state(&store, D);
            assert_eq!(
                (saved.cursor.as_deref(), saved.relist_marker),
                (Some("n1"), None)
            );
        }
    }

    #[test]
    fn an_epub_outside_the_folder_does_not_stop_a_sweep() {
        let store = fresh();
        run(&full_listing(), &store, D, &limits()).unwrap();
        let port = FakePort::queued(vec![
            Ok(reset()),
            Ok(page(
                vec![
                    file("/Books/a.epub", "r1", 10),
                    file("/Other/outside.epub", "r", 1),
                ],
                "n1",
                false,
            )),
        ]);
        let result = run(&port, &store, D, &limits()).unwrap();
        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_eq!(result.removed, 2);
    }

    #[test]
    fn a_full_listing_that_met_an_unrecordable_entry_stays_incremental_across_pages_and_runs() {
        let store = fresh();
        run(&full_listing(), &store, D, &limits()).unwrap();
        let bad = file("/Books/a.epub", "r9", -1);
        let first = FakePort::queued(vec![
            Ok(reset()),
            Ok(page(
                vec![bad, file("/Books/Sub/B.EPUB", "r2", 20)],
                "n1",
                true,
            )),
        ]);
        let two_requests = DiscoveryLimits {
            max_requests: 2,
            ..limits()
        };

        let result = run(&first, &store, D, &two_requests).unwrap();

        assert_eq!(result.status, DiscoveryStatus::Partial);
        let saved = state(&store, D);
        assert_eq!(
            (saved.cursor.as_deref(), saved.relist_marker),
            (Some("n1"), None),
            "the saved listing is no longer a sweep"
        );

        // The next run continues the same listing, and its last page sweeps nothing.
        let second = FakePort::queued(vec![Ok(page(
            vec![file("/Books/new.epub", "r5", 1)],
            "n2",
            false,
        ))]);
        let result = run(&second, &store, D, &limits()).unwrap();
        assert_eq!(
            second.requests()[0].body.as_deref(),
            Some(r#"{"cursor":"n1"}"#)
        );
        assert_eq!(result.removed, 0);
        assert_eq!(
            rows(&store, D),
            [
                row("Sub/B.EPUB", "r2", "pending"),
                row("Sub/Deep/c.epub", "r4", "pending"),
                row("a.epub", "r1", "pending"),
                row("new.epub", "r5", "pending"),
            ]
        );
    }

    #[test]
    fn a_dropbox_page_larger_than_a_whole_run_is_applied_alone_so_the_listing_converges() {
        let store = fresh();
        let tight = DiscoveryLimits {
            max_entries: 2,
            ..limits()
        };
        let first = FakePort::queued(vec![Ok(page(
            vec![
                file("/Books/a.epub", "r1", 1),
                file("/Books/b.epub", "r2", 1),
                tagged("folder", "/Books/x"),
                tagged("folder", "/Books/y"),
            ],
            "c1",
            true,
        ))]);

        let result = run(&first, &store, D, &tight).unwrap();

        assert_eq!(result.status, DiscoveryStatus::BoundReached);
        assert_eq!(result.notice, Some(SyncErrorCode::LibraryTooLarge));
        assert_eq!(
            rows(&store, D).len(),
            2,
            "the page was applied, not refused"
        );
        assert_eq!(
            state(&store, D).cursor.as_deref(),
            Some("c1"),
            "its cursor advanced"
        );

        let second = FakePort::queued(vec![Ok(page(
            vec![file("/Books/c.epub", "r3", 1)],
            "c2",
            false,
        ))]);
        let result = run(&second, &store, D, &tight).unwrap();
        assert_eq!(
            second.requests()[0].body.as_deref(),
            Some(r#"{"cursor":"c1"}"#)
        );
        assert_eq!(result.status, DiscoveryStatus::Complete);
        assert_eq!(rows(&store, D).len(), 3);
    }

    #[test]
    fn a_poisoned_store_lock_does_not_end_discovery() {
        let store = fresh();
        let held = Arc::clone(&store);
        let _ = std::thread::spawn(move || {
            let _guard = held.lock().unwrap();
            panic!("poison the lock on purpose");
        })
        .join();
        assert!(store.is_poisoned());

        let result = run(&full_listing(), &store, D, &limits()).unwrap();

        assert_eq!(result.status, DiscoveryStatus::Complete);
        store.clear_poison();
        assert_eq!(rows(&store, D).len(), 3);
    }

    #[test]
    fn walks_that_only_skip_never_renew_the_trust_in_the_etags() {
        let store = fresh();
        run(&tree(), &store, W, &limits()).unwrap();
        assert!(
            verification(&store).is_some(),
            "the first walk listed everything"
        );
        sql(
            &store,
            "UPDATE discovery_state SET last_full_verification_at =
                 strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 days')",
        );
        let verified_at = verification(&store);

        // Daily walks: the folder is listed and every collection is skipped unchanged.
        for _ in 0..3 {
            let port = only_the_folder_of_tree();
            run(&port, &store, W, &limits()).unwrap();
            assert_eq!(port.urls(), [ROOT]);
        }
        assert_eq!(
            verification(&store),
            verified_at,
            "skipping verifies nothing"
        );

        // Eight days after the last verification the ETags are not trusted: the
        // next walk lists every collection and renews the time.
        sql(
            &store,
            "UPDATE discovery_state SET last_full_verification_at =
                 strftime('%Y-%m-%dT%H:%M:%fZ','now','-8 days')",
        );
        let port = tree();
        run(&port, &store, W, &limits()).unwrap();
        assert_eq!(port.urls(), [ROOT, A, E, BC]);
        let age = state(&store, W).verification_age_days.unwrap();
        assert!((0.0..0.1).contains(&age), "{age}");

        // And the ETags are trusted again, since they were just verified.
        let again = only_the_folder_of_tree();
        run(&again, &store, W, &limits()).unwrap();
        assert_eq!(again.urls(), [ROOT]);
    }

    #[test]
    fn a_verification_time_in_the_future_or_never_is_stale() {
        for time in ["strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 days')", "NULL"] {
            let store = fresh();
            run(&tree(), &store, W, &limits()).unwrap();
            sql(
                &store,
                &format!("UPDATE discovery_state SET last_full_verification_at = {time}"),
            );
            let port = tree();
            run(&port, &store, W, &limits()).unwrap();
            assert_eq!(port.urls(), [ROOT, A, E, BC], "{time}");
        }
    }

    /// A (changed ETag, so it is listed again) with one entry in its place, over a
    /// store that already holds what tree() lists plus a row that is really gone.
    fn after_a_good_walk_a_lists(entry: String) -> (SharedStore, FakePort) {
        let store = fresh();
        run(&tree(), &store, W, &limits()).unwrap();
        sql(
            &store,
            "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
             VALUES ('webdav','A/gone.epub','\"g\"',1,'pending','earlier')",
        );
        let port = FakePort::routed(vec![
            (
                ROOT,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/", None),
                        dav_file("D:", "/books/r.epub", Some(&strong("e1")), "5"),
                        dav_collection("D:", "/books/A/", Some(&strong("ea2"))),
                        dav_collection("D:", "/books/E/", Some(&strong("ee"))),
                    ],
                ),
            ),
            (
                A,
                multistatus(
                    "D:",
                    &[
                        dav_collection("D:", "/books/A/", Some(&strong("ea2"))),
                        entry,
                        dav_collection("D:", "/books/A/B%20C/", Some(&strong("eb"))),
                    ],
                ),
            ),
        ]);
        (store, port)
    }

    #[test]
    fn an_entry_that_cannot_be_recorded_keeps_its_rows_and_the_walk_ends_partial() {
        let entries = [
            (
                "an own failure status",
                dav_failed("D:", "/books/A/b.epub", 403),
            ),
            (
                "a refused propstat",
                dav_without_properties("D:", "/books/A/b.epub"),
            ),
            (
                "no size",
                dav_file("D:", "/books/A/b.epub", Some(&strong("e2")), ""),
            ),
            (
                "an unreadable size",
                dav_file("D:", "/books/A/b.epub", Some(&strong("e2")), "12x"),
            ),
            (
                "a size over 2^53",
                dav_file(
                    "D:",
                    "/books/A/b.epub",
                    Some(&strong("e2")),
                    "9007199254740993",
                ),
            ),
        ];
        for (label, entry) in entries {
            let (store, port) = after_a_good_walk_a_lists(entry);

            let result = run(&port, &store, W, &limits()).unwrap();

            assert_eq!(result.status, DiscoveryStatus::Partial, "{label}");
            assert_eq!(
                result.removed, 1,
                "{label}: only what is really gone is retired"
            );
            let held = rows(&store, W);
            assert!(
                held.contains(&row("A/b.epub", "\"e2\"", "pending")),
                "{label}: {held:?}"
            );
            assert!(!held.iter().any(|r| r.0 == "A/gone.epub"), "{label}");
            assert_eq!(
                state(&store, W).collection_etags_json.as_deref(),
                Some("{}"),
                "{label}: no ETag is promoted"
            );
        }
    }

    #[test]
    fn an_unreadable_collection_entry_keeps_everything_under_it() {
        let (store, port) = after_a_good_walk_a_lists(dav_failed("D:", "/books/A/B%20C/", 403));

        let result = run(&port, &store, W, &limits()).unwrap();

        assert_eq!(result.status, DiscoveryStatus::Partial);
        let held = rows(&store, W);
        assert!(
            held.contains(&row("A/B C/d.epub", "\"e4\"", "pending")),
            "{held:?}"
        );
    }

    #[test]
    fn an_entry_the_walk_never_lists_does_not_make_it_partial() {
        let (store, port) = after_a_good_walk_a_lists(dav_failed("D:", "/books/A/.hidden", 403));
        let result = run(&port, &store, W, &limits()).unwrap();
        assert_eq!(result.status, DiscoveryStatus::Complete);
    }

    #[test]
    fn an_oversized_collection_does_not_end_the_walk() {
        let store = fresh();
        let mut port = tree();
        port.routes.lock().unwrap().insert(
            A.to_owned(),
            Ok(NativeReply {
                status: 207,
                body: vec![],
                over_limit: true,
            }),
        );
        let result = run(&port, &store, W, &limits()).unwrap();
        assert_eq!(result.status, DiscoveryStatus::Partial);
        assert_eq!(result.notice, Some(SyncErrorCode::LibraryTooLarge));
        assert_eq!(
            port.urls(),
            [ROOT, A, E],
            "the other collection was still listed"
        );
        assert!(rows(&store, W).contains(&row("E/e.epub", "\"e5\"", "pending")));
    }

    fn walk_of(queue: Vec<Queued>) -> Walk {
        Walk {
            queue: queue.into(),
            ..Walk::default()
        }
    }

    fn queued(path: &str, depth: usize) -> Queued {
        Queued {
            path: path.to_owned(),
            depth,
            etag: None,
        }
    }

    #[test]
    fn a_saved_walk_is_trusted_only_within_its_bounds() {
        let json = |walk: &Walk| serde_json::to_string(walk).unwrap();
        let good = walk_of(vec![queued("", 0)]);
        assert!(trusted_walk(&json(&good)).is_some());
        assert!(trusted_walk(&json(&walk_of(vec![queued("A/B", 2), queued("C", 1)]))).is_some());

        let many = walk_of(vec![queued("A", 1); MAX_QUEUED + 1]);
        let mut crowded = Walk::default();
        for n in 0..=MAX_ETAGS {
            crowded.etags.insert(format!("c{n}"), "e".to_owned());
        }
        let padding = format!(
            "{{\"queue\":[],\"etags\":{{}},\"pad\":\"{}\"}}",
            "x".repeat(MAX_WALK_BYTES)
        );
        for (label, bad) in [
            ("not json", "not json".to_owned()),
            ("over the byte bound", padding),
            ("too many queued", json(&many)),
            ("too many ETags", json(&crowded)),
            ("an unsafe path", json(&walk_of(vec![queued("../x", 1)]))),
            ("an absolute path", json(&walk_of(vec![queued("/x", 1)]))),
            (
                "a depth that disagrees",
                json(&walk_of(vec![queued("A/B", 1)])),
            ),
            ("a root with a path", json(&walk_of(vec![queued("A", 0)]))),
            (
                "a path with depth 0 missing",
                json(&walk_of(vec![queued("", 1)])),
            ),
            (
                "a depth at the bound",
                json(&walk_of(vec![queued(
                    "a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p",
                    16,
                )])),
            ),
        ] {
            assert!(trusted_walk(&bad).is_none(), "{label}");
        }
        let etags = |n: usize| -> String {
            serde_json::to_string(
                &(0..n)
                    .map(|i| (format!("c{i}"), "e".to_owned()))
                    .collect::<BTreeMap<_, _>>(),
            )
            .unwrap()
        };
        assert!(trusted_etags(&etags(MAX_ETAGS)).is_some());
        assert!(trusted_etags(&etags(MAX_ETAGS + 1)).is_none());
        assert!(trusted_etags(r#"{"../x":"e"}"#).is_none());
        assert!(trusted_etags("[]").is_none());
    }

    #[test]
    fn a_walk_that_records_too_many_etags_stops_recording_and_promotes_none() {
        let mut walk = Walk::default();
        for n in 0..MAX_ETAGS {
            walk.record_etag(format!("c{n}"), "e".to_owned());
        }
        assert_eq!((walk.etags.len(), walk.etag_overflow), (MAX_ETAGS, false));
        walk.record_etag("c0".to_owned(), "changed".to_owned());
        assert!(
            !walk.etag_overflow,
            "replacing a known collection is not growth"
        );
        walk.record_etag("one-more".to_owned(), "e".to_owned());
        assert!(walk.etag_overflow && walk.etags.is_empty());
        walk.record_etag("later".to_owned(), "e".to_owned());
        assert!(
            walk.etags.is_empty(),
            "nothing is recorded after the overflow"
        );

        let store = fresh();
        let removed = block_on(finish_webdav_walk(&store, "m", &walk)).unwrap();
        assert_eq!(removed, 0);
        assert_eq!(
            state(&store, W).collection_etags_json.as_deref(),
            Some("{}")
        );
    }

    #[test]
    fn a_walk_over_the_byte_bound_is_saved_without_its_etags_or_not_at_all() {
        let store = fresh();
        let mut heavy_etags = Walk::default();
        for n in 0..MAX_ETAGS {
            heavy_etags
                .etags
                .insert(format!("{n:0>500}"), "e".to_owned());
        }
        assert!(block_on(save_walk_progress(&store, "m", &mut heavy_etags)).unwrap());
        assert!(heavy_etags.etag_overflow && heavy_etags.etags.is_empty());
        let saved = state(&store, W).walk_json.unwrap();
        assert!(saved.len() <= MAX_WALK_BYTES);
        assert!(trusted_walk(&saved).is_some());

        let store = fresh();
        let long = "x".repeat(1000);
        let mut heavy_queue = walk_of(vec![queued(&long, 1); 9000]);
        assert!(!block_on(save_walk_progress(&store, "m", &mut heavy_queue)).unwrap());
        assert_eq!(state(&store, W).walk_json, None, "nothing was saved");
    }

    #[test]
    fn a_damaged_saved_walk_is_dropped_with_the_saved_etags_and_the_walk_starts_over() {
        for damage in [
            r#"{"queue":[{"path":"../x","depth":1,"etag":null}],"etags":{}}"#,
            r#"{"queue":"nope"}"#,
        ] {
            let store = fresh();
            run(&tree(), &store, W, &limits()).unwrap();
            sql(
                &store,
                &format!(
                    "UPDATE discovery_state SET relist_marker = 'old', walk_json = '{damage}'"
                ),
            );
            sql(
                &store,
                "INSERT INTO remote_files(provider,path,revision,size,status,seen_at)
                 VALUES ('webdav','stale.epub','\"s\"',1,'pending','old')",
            );
            let port = tree();

            let result = run(&port, &store, W, &limits()).unwrap();

            assert_eq!(
                port.urls(),
                [ROOT, A, E, BC],
                "{damage}: listed in full, no skips"
            );
            assert_eq!(result.status, DiscoveryStatus::Complete);
            assert_eq!(result.removed, 1, "the new walk ends in a full sweep");
            assert_eq!(rows(&store, W).len(), 4);
        }
    }

    #[test]
    fn a_walk_is_saved_when_the_time_since_the_last_save_runs_out() {
        let store = fresh();
        let mut port = tree();
        port.delay = Duration::from_secs(3);
        // The exit save of the third collection fails, so what is saved is the
        // checkpoint taken after the second (6 s after the start, 5 s apart).
        sql(
            &store,
            "CREATE TRIGGER fail_exit BEFORE UPDATE ON discovery_state
             WHEN NEW.walk_json LIKE '%\"listed\":3%' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
        );
        let three = DiscoveryLimits {
            max_requests: 3,
            ..limits()
        };

        let error = run(&port, &store, W, &three).unwrap_err();

        assert_eq!(error.code, SyncErrorCode::StorageError);
        let kept: Walk = serde_json::from_str(&state(&store, W).walk_json.unwrap()).unwrap();
        assert_eq!(kept.listed, 2);
    }

    #[test]
    fn a_walk_is_saved_when_enough_bytes_were_read_since_the_last_save() {
        let store = fresh();
        let big = tree();
        {
            let mut routes = big.routes.lock().unwrap();
            for url in [ROOT, A] {
                let scripted = routes[url].clone().unwrap();
                routes.insert(url.to_owned(), Ok(padded(scripted, 600_000)));
            }
        }
        sql(
            &store,
            "CREATE TRIGGER fail_exit BEFORE UPDATE ON discovery_state
             WHEN NEW.walk_json LIKE '%\"listed\":3%' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
        );
        let three = DiscoveryLimits {
            max_requests: 3,
            ..limits()
        };

        let error = run(&big, &store, W, &three).unwrap_err();

        assert_eq!(error.code, SyncErrorCode::StorageError);
        let kept: Walk = serde_json::from_str(&state(&store, W).walk_json.unwrap()).unwrap();
        assert_eq!(
            kept.listed, 2,
            "1.2 MB of replies is past the byte checkpoint"
        );
    }

    // ---- completeness -------------------------------------------------------

    fn listing_complete(store: &SharedStore, kind: ProviderKind) -> Option<bool> {
        let provider = if kind == D { "dropbox" } else { "webdav" };
        store
            .lock()
            .unwrap()
            .connection()
            .query_row(
                "SELECT listing_complete FROM discovery_state WHERE provider = ?1",
                [provider],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn one_page(more: bool) -> Result<NativeReply, SyncError> {
        Ok(page(vec![file("/Books/a.epub", "r1", 10)], "c1", more))
    }

    #[test]
    fn only_a_complete_run_marks_the_listing_complete() {
        let store = fresh();
        let port = FakePort::queued(vec![one_page(false)]);
        run(&port, &store, D, &limits()).unwrap();
        assert_eq!(listing_complete(&store, D), Some(true));

        let store = fresh();
        run(&tree(), &store, W, &limits()).unwrap();
        assert_eq!(listing_complete(&store, W), Some(true));
    }

    #[test]
    fn a_partial_bounded_or_failed_run_leaves_the_listing_incomplete() {
        let request_cap = DiscoveryLimits {
            max_requests: 1,
            ..limits()
        };
        let entry_cap = DiscoveryLimits {
            max_entries: 0,
            ..limits()
        };
        let offline = || Err(SyncError::new(SyncErrorCode::ProviderRequestFailed));
        for (label, replies, bounds) in [
            ("partial", vec![one_page(true)], request_cap),
            ("bound reached", vec![one_page(true)], entry_cap),
            (
                "error after page 1",
                vec![one_page(true), offline()],
                limits(),
            ),
        ] {
            let store = fresh();
            let port = FakePort::queued(replies);
            let _outcome = run(&port, &store, D, &bounds);
            assert_eq!(listing_complete(&store, D), Some(false), "{label}");
        }
    }

    #[test]
    fn a_failed_run_after_a_complete_one_leaves_the_listing_incomplete() {
        let store = fresh();
        run(
            &FakePort::queued(vec![one_page(false)]),
            &store,
            D,
            &limits(),
        )
        .unwrap();
        let port = FakePort::queued(vec![Err(SyncError::new(
            SyncErrorCode::ProviderRequestFailed,
        ))]);
        assert!(run(&port, &store, D, &limits()).is_err());
        assert_eq!(listing_complete(&store, D), Some(false));
    }

    // ---- cancellation -------------------------------------------------------

    #[test]
    fn a_cancelled_dropbox_run_keeps_its_page_and_sends_nothing_more() {
        let store = fresh();
        let port = FakePort {
            cancel_after: Some(1),
            ..FakePort::queued(vec![one_page(true)])
        };

        let error = run(&port, &store, D, &limits()).unwrap_err();

        assert_eq!(error.code, SyncErrorCode::Cancelled);
        assert_eq!(port.urls(), [DROPBOX_LIST_FOLDER]);
        assert_eq!(rows(&store, D), [row("a.epub", "r1", "pending")]);
        assert_eq!(state(&store, D).cursor.as_deref(), Some("c1"));
        assert_eq!(listing_complete(&store, D), Some(false));
    }

    #[test]
    fn a_cancel_during_the_last_request_still_leaves_the_listing_incomplete() {
        let store = fresh();
        let port = FakePort {
            cancel_after: Some(1),
            ..FakePort::queued(vec![one_page(false)])
        };

        let error = run(&port, &store, D, &limits()).unwrap_err();

        assert_eq!(error.code, SyncErrorCode::Cancelled);
        assert_eq!(state(&store, D).cursor.as_deref(), Some("c1"));
        assert_eq!(listing_complete(&store, D), Some(false));
    }

    #[test]
    fn a_cancelled_webdav_walk_is_saved_and_resumes() {
        let store = fresh();
        let port = FakePort {
            cancel_after: Some(1),
            ..tree()
        };

        let error = run(&port, &store, W, &limits()).unwrap_err();

        assert_eq!(error.code, SyncErrorCode::Cancelled);
        assert_eq!(port.urls(), [ROOT]);
        assert!(!rows(&store, W).is_empty());
        assert!(state(&store, W).walk_json.is_some());
        assert_eq!(listing_complete(&store, W), Some(false));

        let resumed = tree();
        run(&resumed, &store, W, &limits()).unwrap();
        assert!(!resumed.urls().contains(&ROOT.to_owned()));
        assert_eq!(listing_complete(&store, W), Some(true));
    }
}
