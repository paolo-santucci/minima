/* SPDX-License-Identifier: MPL-2.0 */
//! Native foreground admission, cancellation and journal finalization.
//!
//! The module owns one process-local ticket table per library. A ticket is
//! created by `acquire_sync_session` from the persisted active/verified/
//! consented configuration and the credential *presence* recorded for its
//! grant. Acquisition starts no provider request, no probe, no refresh and no
//! interception of a credential: it evaluates the platform capability gate,
//! reads native state, asks the prompt-free credential port whether an already
//! unlocked envelope exists, and rechecks that the same durable ownership and
//! process generation are still current afterwards. No provider-store guard is
//! held across the credential call, and no ticket lock is held across SQLite or
//! credential I/O.
//!
//! Trusted-caller binding:
//!
//! * Every command derives the caller from the actual `tauri::WebviewWindow`
//!   Tauri reports as the invoker: its label and current application origin. No
//!   command input can name a caller.
//! * Only the sole `main` webview served from the Tauri application origin is
//!   trusted. Another label, a window navigated to a remote origin, an
//!   unparseable URL and a non-application scheme all fail closed with the fixed
//!   `invalid-request` code before any store, credential or ticket work.
//! * The trusted caller is recorded on the reservation and the retained
//!   terminal, so cancellation and finalization can only target the surface
//!   that owns that library ticket.
//!
//! Ownership and ABA:
//!
//! * The admitted ticket carries the persisted [`ForegroundCandidate`] whose
//!   `attempt_revision`, `grant_id`, `configuration_id` and destination are the
//!   durable ownership. Finalization hands exactly those values to
//!   [`SyncProviderStore::complete_journal`], so a disconnect, reauthorization,
//!   replacement grant or switch that intervened after acquisition compares
//!   unequal and writes nothing.
//! * `request_id` is only admission correlation. It is a canonical positive
//!   decimal above a process-local high-water mark; the mark lives in
//!   [`AdmissionWatermark`] and is shared with `read_sync_settings`, so the two
//!   surfaces cannot disagree about the next free correlation. Restarting the
//!   process drops both the mark and every ticket.
//! * At most one admission exists. A second correlation while one is active is
//!   contention; the same correlation coalesces the in-flight acquisition or
//!   returns the same still-authoritative ticket. A retained terminal ticket
//!   answers its own duplicate finalization idempotently and nothing else.
//! * Native cancellation only records intent. Admission is released after the
//!   local work of a cancelled or failed ticket settles, never before, so a
//!   second run cannot start while the first could still write.
//! * A reconciled finalization makes the completion decision under the ticket
//!   lock, performs exactly one conditional timestamp write outside it, and
//!   retains the outcome. A transaction failure keeps the ticket terminal with
//!   the fixed `storage-error`; a repeated finalization re-reports it and never
//!   retries the write.
//!
//! The commands are registered by TASK-13; this module only exposes them.

use crate::sync_http::{SyncError, SyncErrorCode, SyncSessionCounter};
use crate::sync_provider::{
    current_journal_success, stored_consent, ContentVerificationScope, ForegroundCandidate,
    JournalSuccess, ProviderSession, SyncProviderRow, SyncProviderStore, SyncScope, Verification,
};
use crate::sync_secret::{SecretPresence, SecretStore};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

/// Longest accepted admission correlation: 20 decimal digits stay within a
/// checked `u64` and cannot be confused with a larger identifier.
const MAX_REQUEST_DIGITS: usize = 20;

/// Longest accepted opaque run id, matching the IPC contract.
const MAX_RUN_ID: usize = 128;

/// Upper bound for waiting on another thread's local settlement.
///
/// Acquisition and completion both perform bounded local work (a SQLite
/// statement, a credential call bounded by the port's own wait and one recheck).
/// A waiter that outlives this bound reports `contention` instead of blocking
/// forever; the ticket itself is not changed by the abandoned wait.
const SETTLEMENT_BOUND: Duration = Duration::from_secs(30);

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

fn stale_session() -> SyncError {
    SyncError::new(SyncErrorCode::StaleSession)
}

fn contention() -> SyncError {
    SyncError::new(SyncErrorCode::Contention)
}

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

fn unapproved() -> SyncError {
    SyncError::new(SyncErrorCode::Unapproved)
}

fn unverified() -> SyncError {
    SyncError::new(SyncErrorCode::Unverified)
}

fn verification_failed() -> SyncError {
    SyncError::new(SyncErrorCode::VerificationFailed)
}

fn inactive() -> SyncError {
    SyncError::new(SyncErrorCode::Inactive)
}

fn credential_absent() -> SyncError {
    SyncError::new(SyncErrorCode::CredentialAbsent)
}

fn secure_storage_unavailable() -> SyncError {
    SyncError::new(SyncErrorCode::SecureStorageUnavailable)
}

fn secure_storage_denied() -> SyncError {
    SyncError::new(SyncErrorCode::SecureStorageDenied)
}

fn secure_storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::SecureStorageError)
}

fn reauthorization_required() -> SyncError {
    SyncError::new(SyncErrorCode::ReauthorizationRequired)
}

/// Process-local high-water mark of admitted foreground request ids.
///
/// The settings reader and the foreground state share one instance, so
/// `read_sync_settings` reports the exact value the ticket table reserved.
/// Readers use an atomic load; advancement happens only while the ticket table
/// lock is held, which serializes a mark and the admission it describes.
pub(crate) struct AdmissionWatermark {
    value: AtomicU64,
}

impl AdmissionWatermark {
    /// A fresh mark at zero: no correlation has been admitted in this process.
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            value: AtomicU64::new(0),
        })
    }

    /// The highest correlation admitted by this process.
    pub(crate) fn current(&self) -> u64 {
        self.value.load(Ordering::SeqCst)
    }

    /// Advance to `id` when it is strictly above the mark.
    ///
    /// The caller holds the ticket-table lock, so the comparison and the store
    /// cannot interleave with another reservation. A rejected `id` (at or below
    /// the mark) never creates admission.
    fn reserve(&self, id: u64) -> bool {
        if id <= self.current() {
            return false;
        }
        self.value.store(id, Ordering::SeqCst);
        true
    }
}

/// One admitted run returned to its owner.
///
/// `request_id` is the admitted correlation echoed back; `run_id` is the native
/// ticket. `provider` carries the process generation and canonical destination
/// only, and `last_success` is the completion of *this* configuration scope.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcquiredRun {
    request_id: String,
    pub(crate) run_id: String,
    provider: ProviderSession,
    scope: SyncScope,
    last_success: Option<JournalSuccess>,
}

/// Acknowledgement of a cancellation request. It grants no terminal result.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CancelRunOutcome {
    pub(crate) cancel_requested: bool,
}

/// Result of one native finalization.
///
/// Only `reconciled` carries a completion; every other terminal is a bare
/// discriminant, so a caller can never infer success from a non-success.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "terminal", rename_all = "lowercase")]
pub(crate) enum FinishResult {
    Reconciled {
        #[serde(rename = "lastSuccess")]
        last_success: JournalSuccess,
    },
    Deferred,
    Cancelled,
    Failed,
    Stale,
}

/// Snapshot of one admitted foreground ticket authorized for verification work.
///
/// The ticket binds the verification to the trusted main webview that admitted
/// it, the process generation, and the exact provider configuration/epoch it
/// was acquired under. It carries no credential and grants no journal
/// completion.
#[derive(Debug, Clone)]
pub(crate) struct VerificationTicket {
    request_id: u64,
    run_id: String,
    session: u64,
    scope: ContentVerificationScope,
    cancelled: bool,
}

impl VerificationTicket {
    /// Process generation the ticket was admitted under.
    pub(crate) fn session(&self) -> u64 {
        self.session
    }

    /// Provider configuration scope the ticket was admitted under.
    pub(crate) fn scope(&self) -> &ContentVerificationScope {
        &self.scope
    }

    /// Whether cancellation intent was already recorded at inspection time.
    pub(crate) fn cancelled(&self) -> bool {
        self.cancelled
    }
}

/// Outcome of taking the short ticket guard for a synchronous final action.
#[derive(Debug)]
pub(crate) enum VerificationAdmission<T> {
    /// Cancellation won before the action could run; nothing was written.
    Cancelled,
    /// The action ran under the ticket guard and returned its result.
    Admitted(T),
}

/// Acquisition input: the caller-known admission correlation only.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcquireInput {
    request_id: String,
}

/// The exactly-one-key ticket selector shared by cancellation and finalization.
///
/// Both keys are optional at the boundary so a request with both or neither is
/// rejected with the fixed `invalid-request` code instead of a decoder message.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunTargetInput {
    #[serde(default)]
    pub(crate) run_id: Option<String>,
    #[serde(default)]
    pub(crate) request_id: Option<String>,
}

/// Finalization input: one target key plus the terminal the owner reached.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FinishInput {
    #[serde(flatten)]
    pub(crate) target: RunTargetInput,
    #[serde(default)]
    pub(crate) terminal: Option<String>,
}

/// A validated ticket selector.
#[derive(Debug, Clone, PartialEq, Eq)]
enum TargetKey {
    RunId(String),
    RequestId(u64),
}

impl TargetKey {
    fn matches(&self, request_id: u64, run_id: &str) -> bool {
        match self {
            Self::RunId(expected) => expected == run_id,
            Self::RequestId(expected) => *expected == request_id,
        }
    }
}

/// The terminal a finalization request reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FinishTerminal {
    Reconciled,
    Deferred,
    Cancelled,
    Failed,
}

impl FinishTerminal {
    /// The reply of a terminal that writes no completion, or `None` when the
    /// reconcile must go through the ownership-checked completion path.
    fn closed_result(self) -> Option<FinishResult> {
        match self {
            Self::Reconciled => None,
            Self::Deferred => Some(FinishResult::Deferred),
            Self::Cancelled => Some(FinishResult::Cancelled),
            Self::Failed => Some(FinishResult::Failed),
        }
    }
}

/// Label of the single application webview that may own library tickets.
const MAIN_WEBVIEW: &str = "main";

fn runtime_unavailable() -> SyncError {
    SyncError::new(SyncErrorCode::RuntimeUnavailable)
}

/// Identity of the IPC surface that invoked a foreground command.
///
/// It is derived from the actual Tauri webview that delivered the command - its
/// label and current URL - never from a command argument, so a caller cannot
/// claim to be the main surface. Only the main webview served from the Tauri
/// application origin is trusted; a navigated-away main window, a second webview
/// and an unknown label all fail closed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CallerIdentity {
    label: String,
    /// Canonical `scheme://host` of a *trusted* application origin, or `None`
    /// when the webview's URL is unknown or outside that boundary.
    origin: Option<String>,
}

impl CallerIdentity {
    /// Build the identity of one IPC surface.
    ///
    /// `url` is the webview's current URL. It is reduced to a scheme and host
    /// so hash/path navigation inside the application cannot change the bound
    /// identity, while navigation to another origin does.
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

    /// Whether this is the sole trusted main surface.
    pub(crate) fn is_trusted(&self) -> bool {
        self.label == MAIN_WEBVIEW && self.origin.is_some()
    }
}

/// Reduce `raw` to a trusted application origin.
///
/// Production webviews are served by Tauri (`tauri://localhost`, or
/// `http(s)://tauri.localhost` on Windows). A debug build also accepts the
/// loopback dev server, and nothing else: a remote origin is never trusted.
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

/// One admitted ticket whose acquisition settled.
struct ActiveTicket {
    request_id: u64,
    run_id: String,
    /// The trusted main caller that reserved this ticket.
    caller: CallerIdentity,
    /// The process generation returned in [`AcquiredRun::provider`].
    session: u64,
    /// The durable ownership finalization compares against.
    candidate: ForegroundCandidate,
    /// Cancellation intent recorded before, during or after acquisition.
    cancel_requested: bool,
}

/// The single process-local admission, in one of its three phases.
enum Admission {
    /// A reservation whose eligibility snapshot is still being taken. A
    /// correlated cancellation may mark intent; finalization waits for it.
    Acquiring {
        request_id: u64,
        run_id: String,
        caller: CallerIdentity,
        cancel_requested: bool,
    },
    /// An acquired ticket that may still be cancelled or finalized.
    Active(ActiveTicket),
    /// A reconciled finalization whose conditional write is in flight. The
    /// completion decision is already made, so cancellation is refused.
    Completing {
        request_id: u64,
        run_id: String,
        caller: CallerIdentity,
    },
}

impl Admission {
    fn request_id(&self) -> u64 {
        match self {
            Self::Acquiring { request_id, .. }
            | Self::Completing { request_id, .. }
            | Self::Active(ActiveTicket { request_id, .. }) => *request_id,
        }
    }

    fn run_id(&self) -> &str {
        match self {
            Self::Acquiring { run_id, .. }
            | Self::Completing { run_id, .. }
            | Self::Active(ActiveTicket { run_id, .. }) => run_id,
        }
    }

    fn caller(&self) -> &CallerIdentity {
        match self {
            Self::Acquiring { caller, .. }
            | Self::Completing { caller, .. }
            | Self::Active(ActiveTicket { caller, .. }) => caller,
        }
    }
}

/// A terminal ticket retained for idempotent duplicate finalization.
struct RetainedTerminal {
    request_id: u64,
    run_id: String,
    caller: CallerIdentity,
    result: RetainedResult,
}

/// The outcome a retained ticket re-reports.
#[derive(Clone)]
enum RetainedResult {
    Finished(FinishResult),
    Error(SyncError),
}

impl RetainedResult {
    fn reply(&self) -> Result<FinishResult, SyncError> {
        match self {
            Self::Finished(result) => Ok(result.clone()),
            Self::Error(error) => Err(*error),
        }
    }
}

/// The admitted and most recent terminal ticket, guarded by one short lock.
#[derive(Default)]
struct Tickets {
    admission: Option<Admission>,
    retained: Option<RetainedTerminal>,
}

/// One step of a finalization decision, taken under the ticket lock.
enum Step {
    /// Another thread is taking the same ticket's local work; wait for it.
    Wait,
    /// The ticket is already decided; re-report it.
    Reply(RetainedResult),
    /// The reconciled finalization owns the conditional timestamp write.
    Complete {
        request_id: u64,
        run_id: String,
        candidate: ForegroundCandidate,
    },
}

/// The process generation, durable ownership and ticket table behind the three
/// foreground commands.
///
/// Construction performs no store, credential, provider or network I/O. Each
/// action takes the ticket lock only for an in-memory decision and the provider
/// lock only around its own SQLite statement; a credential call or a conditional
/// write never runs under the ticket lock.
pub(crate) struct SyncForegroundState {
    provider: Mutex<SyncProviderStore>,
    secrets: Arc<SecretStore>,
    session: SyncSessionCounter,
    watermark: Arc<AdmissionWatermark>,
    tickets: Mutex<Tickets>,
    settled: Condvar,
}

impl SyncForegroundState {
    /// Build the state from the shared process generation, credential port and
    /// admission watermark.
    ///
    /// The watermark is the instance `SyncSettingsState` owns, so a settings
    /// read and a reservation observe one value.
    pub(crate) fn new(
        provider: SyncProviderStore,
        secrets: Arc<SecretStore>,
        session: SyncSessionCounter,
        watermark: Arc<AdmissionWatermark>,
    ) -> Self {
        Self {
            provider: Mutex::new(provider),
            secrets,
            session,
            watermark,
            tickets: Mutex::new(Tickets::default()),
            settled: Condvar::new(),
        }
    }

    /// Admit one foreground run, or coalesce the caller's correlation onto the
    /// admitted one.
    ///
    /// Eligibility is decided from one persisted snapshot: an active, verified,
    /// consented configuration with a published credential address whose
    /// envelope is present and whose ownership is unchanged after the presence
    /// call. The returned handle starts no provider work.
    ///
    /// # Errors
    ///
    /// * `invalid-request` for an untrusted caller or a non-canonical, zero or
    ///   overflowing correlation.
    /// * `runtime-unavailable` when this runtime has no prompt-free credential
    ///   read. The gate runs before any store, credential or provider access.
    /// * `contention` when another correlation owns the admission.
    /// * `stale-session` for a correlation at or below the watermark, or when
    ///   the process generation or durable ownership changed while eligibility
    ///   was checked.
    /// * `unapproved`, `unverified`, `verification-failed`, `inactive`,
    ///   `credential-absent`, `secure-storage-*` or `reauthorization-required`
    ///   for a persisted configuration that may not run.
    /// * `storage-error` when the provider read fails.
    pub(crate) fn acquire(
        &self,
        caller: &CallerIdentity,
        raw: &str,
    ) -> Result<AcquiredRun, SyncError> {
        // No caller value crosses IPC: identity comes from the actual webview.
        if !caller.is_trusted() {
            return Err(invalid_request());
        }
        let request_id = parse_request_id(raw)?;
        // Platform capability gate: no provider-store read and no credential
        // call happen when noninteractive presence is unsupported.
        if !self.secrets.noninteractive_presence_supported() {
            return Err(runtime_unavailable());
        }
        let generation = self.session.current();
        let mut tickets = self.lock_tickets()?;
        loop {
            enum Next {
                Reply(Result<AcquiredRun, SyncError>),
                Wait,
                Reserve,
            }
            // Decide from a borrowed view, then drop the borrow before the
            // admission is mutated.
            let next = match tickets.admission.as_ref() {
                Some(admission) if admission.request_id() == request_id => match admission {
                    Admission::Active(active) => Next::Reply(Ok(acquired(active))),
                    Admission::Acquiring { .. } => Next::Wait,
                    Admission::Completing { .. } => Next::Reply(Err(contention())),
                },
                Some(_) => Next::Reply(Err(contention())),
                None => Next::Reserve,
            };
            match next {
                Next::Reply(result) => return result,
                Next::Wait => tickets = self.wait(tickets)?,
                Next::Reserve => {
                    if !self.watermark.reserve(request_id) {
                        return Err(stale_session());
                    }
                    tickets.admission = Some(Admission::Acquiring {
                        request_id,
                        run_id: run_id_for(request_id),
                        caller: caller.clone(),
                        cancel_requested: false,
                    });
                    break;
                }
            }
        }
        // The reservation is durable in memory; eligibility runs without the
        // ticket lock, so a correlated cancel can still mark intent meanwhile.
        drop(tickets);
        let outcome = self.eligible();
        let mut tickets = self.lock_tickets()?;
        // The process generation observed before eligibility must still be the
        // current one; otherwise a lifecycle transition replaced this run while
        // its credential presence was in flight.
        if self.session.current() != generation {
            tickets.admission = None;
            drop(tickets);
            self.settled.notify_all();
            return Err(stale_session());
        }
        match outcome {
            Ok(candidate) => {
                let active = match tickets.admission.take() {
                    Some(Admission::Acquiring {
                        run_id,
                        caller,
                        cancel_requested,
                        ..
                    }) => Some(ActiveTicket {
                        request_id,
                        run_id,
                        caller,
                        session: generation,
                        candidate,
                        cancel_requested,
                    }),
                    other => {
                        tickets.admission = other;
                        None
                    }
                };
                match active {
                    Some(active) => {
                        let run = acquired(&active);
                        tickets.admission = Some(Admission::Active(active));
                        drop(tickets);
                        self.settled.notify_all();
                        Ok(run)
                    }
                    // No settlement publishes a ticket whose reservation was
                    // already replaced; the caller retries with a fresh one.
                    None => Err(stale_session()),
                }
            }
            Err(error) => {
                // An ineligible configuration leaves no ticket, and the burned
                // correlation never becomes admission again.
                tickets.admission = None;
                drop(tickets);
                self.settled.notify_all();
                Err(error)
            }
        }
    }

    /// Record cancellation intent without releasing admission.
    ///
    /// # Errors
    ///
    /// `invalid-request` for an untrusted caller or a malformed or ambiguous
    /// target.
    pub(crate) fn cancel(
        &self,
        caller: &CallerIdentity,
        input: &RunTargetInput,
    ) -> Result<CancelRunOutcome, SyncError> {
        if !caller.is_trusted() {
            return Err(invalid_request());
        }
        let target = resolve_target(input)?;
        let mut tickets = self.lock_tickets()?;
        let cancel_requested = match tickets.admission.as_mut() {
            Some(admission)
                if admission.caller() == caller
                    && target.matches(admission.request_id(), admission.run_id()) =>
            {
                match admission {
                    Admission::Active(active) => {
                        active.cancel_requested = true;
                        true
                    }
                    Admission::Acquiring {
                        cancel_requested, ..
                    } => {
                        *cancel_requested = true;
                        true
                    }
                    // The completion decision is already made; a late cancel
                    // cannot relabel a settled finalization.
                    Admission::Completing { .. } => false,
                }
            }
            // Unknown, another caller's record or a retained terminal: nothing
            // is recorded and no admission is released.
            _ => false,
        };
        Ok(CancelRunOutcome { cancel_requested })
    }

    /// Finalize the caller's admitted or retained ticket.
    ///
    /// # Errors
    ///
    /// `invalid-request` for a malformed target or terminal, `storage-error`
    /// when the completion cannot be committed. An unknown, older or
    /// invalidated ownership reports the `stale` terminal instead.
    pub(crate) fn finish(
        &self,
        caller: &CallerIdentity,
        input: &FinishInput,
    ) -> Result<FinishResult, SyncError> {
        if !caller.is_trusted() {
            return Err(invalid_request());
        }
        let target = resolve_target(&input.target)?;
        let terminal = match input.terminal.as_deref() {
            Some(raw) => parse_terminal(raw)?,
            None => return Err(invalid_request()),
        };
        let mut tickets = self.lock_tickets()?;
        loop {
            // The generation is read inside the loop: a finalize that waited for
            // another thread's settlement decides against the current authority.
            let generation = self.session.current();
            match step(&mut tickets, caller, &target, terminal, generation) {
                // Another thread is finishing this ticket's acquisition or its
                // conditional write; wait for that local work to settle rather
                // than write a second time.
                Step::Wait => tickets = self.wait(tickets)?,
                Step::Reply(result) => return result.reply(),
                Step::Complete {
                    request_id,
                    run_id,
                    candidate,
                } => {
                    drop(tickets);
                    return self.complete(caller, request_id, run_id, candidate);
                }
            }
        }
    }

    /// Commit one reconciled completion and retain its outcome.
    ///
    /// The decision was taken under the ticket lock, so cancellation can no
    /// longer win. The conditional write runs outside every lock; its result is
    /// the only thing that may advance the durable timestamp.
    fn complete(
        &self,
        caller: &CallerIdentity,
        request_id: u64,
        run_id: String,
        candidate: ForegroundCandidate,
    ) -> Result<FinishResult, SyncError> {
        let outcome = match candidate.ownership() {
            Some(ownership) => {
                let written =
                    self.provider
                        .lock()
                        .map_err(|_| storage_error())
                        .and_then(|mut guard| {
                            guard
                                .complete_journal(&ownership)
                                .map_err(|_| storage_error())
                        });
                match written {
                    Ok(Some(row)) => match current_journal_success(&row) {
                        Some(last_success) => {
                            RetainedResult::Finished(FinishResult::Reconciled { last_success })
                        }
                        // The conditional write returned a row that cannot be
                        // described as a completion; fail closed, never retry.
                        None => RetainedResult::Error(storage_error()),
                    },
                    // The ownership no longer matches: nothing was written.
                    Ok(None) => RetainedResult::Finished(FinishResult::Stale),
                    Err(error) => RetainedResult::Error(error),
                }
            }
            // A candidate always owns a grant and configuration; treat an
            // impossible half-owned row as invalid ownership, not success.
            None => RetainedResult::Finished(FinishResult::Stale),
        };
        let mut tickets = self.lock_tickets()?;
        let reply = retire(&mut tickets, caller, request_id, run_id, outcome);
        drop(tickets);
        self.settled.notify_all();
        reply.reply()
    }

    /// Whether this runtime supports a foreground verification ticket.
    pub(crate) fn verification_runtime_supported(&self) -> bool {
        self.secrets.noninteractive_presence_supported()
    }

    /// Inspect the caller's admitted ticket for verification work.
    ///
    /// The caller must be the trusted main webview that acquired the ticket
    /// and `run_id` must be the admitted run handle. A foreign caller or a
    /// malformed run handle is `invalid-request`; an unknown, retired or
    /// generation-stale ticket is `stale-session`.
    ///
    /// # Errors
    ///
    /// Returns `invalid-request`, `stale-session` or `contention` when the
    /// ticket table lock is poisoned.
    pub(crate) fn inspect_verification(
        &self,
        caller: &CallerIdentity,
        run_id: &str,
    ) -> Result<VerificationTicket, SyncError> {
        if !caller.is_trusted() {
            return Err(invalid_request());
        }
        if !valid_run_id(run_id) {
            return Err(invalid_request());
        }
        let tickets = self.lock_tickets()?;
        let Some(Admission::Active(active)) = tickets.admission.as_ref() else {
            return Err(stale_session());
        };
        if active.caller != *caller || active.run_id != run_id {
            return Err(stale_session());
        }
        if active.session != self.session.current() {
            return Err(stale_session());
        }
        Ok(VerificationTicket {
            request_id: active.request_id,
            run_id: active.run_id.clone(),
            session: active.session,
            scope: verification_scope(&active.candidate)?,
            cancelled: active.cancel_requested,
        })
    }

    /// Re-check an admitted verification ticket at a cooperative checkpoint.
    ///
    /// Returns whether cancellation intent is recorded. A retired, foreign or
    /// generation-stale ticket returns `stale-session` without touching any
    /// durable state.
    ///
    /// # Errors
    ///
    /// Returns `invalid-request`, `stale-session` or `contention`.
    pub(crate) fn check_verification(
        &self,
        caller: &CallerIdentity,
        ticket: &VerificationTicket,
    ) -> Result<bool, SyncError> {
        if !caller.is_trusted() {
            return Err(invalid_request());
        }
        let tickets = self.lock_tickets()?;
        let Some(Admission::Active(active)) = tickets.admission.as_ref() else {
            return Err(stale_session());
        };
        if active.caller != *caller
            || active.run_id != ticket.run_id
            || active.request_id != ticket.request_id
        {
            return Err(stale_session());
        }
        if active.session != self.session.current() {
            return Err(stale_session());
        }
        Ok(active.cancel_requested)
    }

    /// Run one synchronous final action while holding the short ticket guard.
    ///
    /// The ticket guard is acquired before `action`, which must open its
    /// SQLite transaction inside the closure (ticket-then-SQLite order). The
    /// closure must not call back into the foreground state and must not await.
    /// Cancellation takes the same ticket lock, so cancellation recorded first
    /// prevents the action from running while a committed action always
    /// stands even if cancellation arrives afterwards.
    ///
    /// # Errors
    ///
    /// Returns `invalid-request` for an untrusted caller, `stale-session` for
    /// an unknown, foreign, retired or generation-stale ticket, `contention`
    /// for a poisoned ticket lock, or the action's own error.
    pub(crate) fn admit_verification<T, F>(
        &self,
        caller: &CallerIdentity,
        ticket: &VerificationTicket,
        action: F,
    ) -> Result<VerificationAdmission<T>, SyncError>
    where
        F: FnOnce() -> Result<T, SyncError>,
    {
        if !caller.is_trusted() {
            return Err(invalid_request());
        }
        let tickets = self.lock_tickets()?;
        let Some(Admission::Active(active)) = tickets.admission.as_ref() else {
            return Err(stale_session());
        };
        if active.caller != *caller
            || active.run_id != ticket.run_id
            || active.request_id != ticket.request_id
        {
            return Err(stale_session());
        }
        if active.session != self.session.current() {
            return Err(stale_session());
        }
        if active.cancel_requested {
            return Ok(VerificationAdmission::Cancelled);
        }
        // Keep the ticket guard alive for the synchronous action so
        // cancellation cannot interleave between the check and the commit.
        let value = action()?;
        Ok(VerificationAdmission::Admitted(value))
    }

    /// Read the single eligible configuration, if one exists.
    fn candidate(&self) -> Result<Option<ForegroundCandidate>, SyncError> {
        let guard = self.provider.lock().map_err(|_| storage_error())?;
        guard.foreground_candidate().map_err(|_| storage_error())
    }

    /// The correlation's eligibility snapshot and credential presence.
    ///
    /// The credential call happens between two provider reads, so a grant,
    /// destination or attempt replaced while it was in flight is detected
    /// before a ticket is published.
    fn eligible(&self) -> Result<ForegroundCandidate, SyncError> {
        let Some(candidate) = self.candidate()? else {
            return Err(self.diagnose());
        };
        // The prompt-free port: no unlock, no interaction, no credential load.
        match self.secrets.presence_noninteractive(&candidate.address) {
            SecretPresence::Present(_) => {}
            SecretPresence::Absent => return Err(credential_absent()),
            SecretPresence::Unavailable => return Err(secure_storage_unavailable()),
            SecretPresence::Denied => return Err(secure_storage_denied()),
            SecretPresence::BackendFailure => return Err(secure_storage_error()),
        }
        self.revalidate(&candidate)
    }

    /// Re-check the durable ownership the ephemeral presence answer belongs to.
    ///
    /// Only the same attempt revision, grant, public configuration, destination
    /// and credential address may still be admitted; a change makes this
    /// reservation stale instead of publishing a handle for a replaced setup.
    fn revalidate(&self, snapshot: &ForegroundCandidate) -> Result<ForegroundCandidate, SyncError> {
        match self.candidate()? {
            Some(current) if same_authority(snapshot, &current) => Ok(current),
            _ => Err(stale_session()),
        }
    }

    /// Why no configuration is eligible.
    ///
    /// The decision itself belongs to [`SyncProviderStore::foreground_candidate`];
    /// this only names the persisted reason so the caller receives the fixed
    /// code instead of a generic failure.
    fn diagnose(&self) -> SyncError {
        let rows = match self.provider.lock() {
            Ok(guard) => match guard.snapshot() {
                Ok(rows) => rows,
                Err(_) => return storage_error(),
            },
            Err(_) => return storage_error(),
        };
        match representative(&rows) {
            Some(row) => ineligibility(row),
            None => unapproved(),
        }
    }

    /// Lock the ticket table, mapping an abandoned lock to `contention`.
    fn lock_tickets(&self) -> Result<MutexGuard<'_, Tickets>, SyncError> {
        self.tickets.lock().map_err(|_| contention())
    }

    /// Wait for another thread's local settlement on the ticket table.
    fn wait<'a>(
        &self,
        guard: MutexGuard<'a, Tickets>,
    ) -> Result<MutexGuard<'a, Tickets>, SyncError> {
        match self.settled.wait_timeout(guard, SETTLEMENT_BOUND) {
            Ok((guard, outcome)) if !outcome.timed_out() => Ok(guard),
            Ok(_) => Err(contention()),
            Err(_) => Err(contention()),
        }
    }
}

/// Acquire one non-secret provider session for an explicit foreground action.
///
/// The trusted caller is the actual webview Tauri reports as the invoker; no
/// command input can name or change it.
#[tauri::command]
pub(crate) async fn acquire_sync_session(
    webview: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<SyncForegroundState>>,
    input: AcquireInput,
) -> Result<AcquiredRun, SyncError> {
    let caller = CallerIdentity::from_webview(&webview);
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || state.acquire(&caller, &input.request_id))
        .await
        .map_err(|_| storage_error())?
}

/// Record cancellation intent for the caller's current admission.
#[tauri::command]
pub(crate) async fn cancel_sync_run(
    webview: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<SyncForegroundState>>,
    input: RunTargetInput,
) -> Result<CancelRunOutcome, SyncError> {
    let caller = CallerIdentity::from_webview(&webview);
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || state.cancel(&caller, &input))
        .await
        .map_err(|_| storage_error())?
}

/// Finalize the caller's admitted or retained ticket.
#[tauri::command]
pub(crate) async fn finish_sync_run(
    webview: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<SyncForegroundState>>,
    input: FinishInput,
) -> Result<FinishResult, SyncError> {
    let caller = CallerIdentity::from_webview(&webview);
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || state.finish(&caller, &input))
        .await
        .map_err(|_| storage_error())?
}

/// Parse a canonical admission correlation.
fn parse_request_id(raw: &str) -> Result<u64, SyncError> {
    let bytes = raw.as_bytes();
    let canonical = !bytes.is_empty()
        && bytes.len() <= MAX_REQUEST_DIGITS
        && bytes.first() != Some(&b'0')
        && bytes.iter().all(u8::is_ascii_digit);
    if !canonical {
        return Err(invalid_request());
    }
    // A 20-digit value may exceed `u64::MAX`; the checked parse fails closed.
    raw.parse::<u64>().map_err(|_| invalid_request())
}

/// The opaque run id of one admitted correlation.
///
/// The watermark is monotonic inside a process, so the derived value is unique
/// there; a restarted process starts from zero and has no old ticket to collide
/// with.
fn run_id_for(request_id: u64) -> String {
    format!("foreground-{request_id}")
}

/// Validate the opaque run handle format accepted at the IPC boundary.
fn valid_run_id(run_id: &str) -> bool {
    !run_id.is_empty()
        && run_id.len() <= MAX_RUN_ID
        && run_id.bytes().all(|byte| byte.is_ascii_graphic())
}

/// Validate the single target key a cancellation or finalization carries.
fn resolve_target(input: &RunTargetInput) -> Result<TargetKey, SyncError> {
    match (input.run_id.as_deref(), input.request_id.as_deref()) {
        (Some(run_id), None) if valid_run_id(run_id) => Ok(TargetKey::RunId(run_id.to_owned())),
        (Some(_), None) => Err(invalid_request()),
        (None, Some(request_id)) => Ok(TargetKey::RequestId(parse_request_id(request_id)?)),
        _ => Err(invalid_request()),
    }
}

/// Build the provider configuration scope carried by an admitted ticket.
fn verification_scope(
    candidate: &ForegroundCandidate,
) -> Result<ContentVerificationScope, SyncError> {
    let configuration_id = candidate
        .row
        .configuration_id
        .clone()
        .ok_or_else(stale_session)?;
    Ok(ContentVerificationScope {
        kind: candidate.row.kind,
        configuration_id,
        verification_epoch: candidate.row.content_verification_epoch,
        active: candidate.row.active,
        verification: candidate.row.verification,
        approved_at: candidate.row.approved_at.clone(),
        destination: candidate.row.destination.clone(),
    })
}

/// Parse the terminal the owner reached.
fn parse_terminal(raw: &str) -> Result<FinishTerminal, SyncError> {
    match raw {
        "reconciled" => Ok(FinishTerminal::Reconciled),
        "deferred" => Ok(FinishTerminal::Deferred),
        "cancelled" => Ok(FinishTerminal::Cancelled),
        "failed" => Ok(FinishTerminal::Failed),
        _ => Err(invalid_request()),
    }
}

/// Build the response of an admitted ticket.
fn acquired(active: &ActiveTicket) -> AcquiredRun {
    AcquiredRun {
        request_id: active.request_id.to_string(),
        run_id: active.run_id.clone(),
        provider: ProviderSession {
            kind: active.candidate.row.kind,
            session: active.session,
            destination: active.candidate.row.destination.clone(),
            range_reads: None,
        },
        scope: active.candidate.scope.clone(),
        last_success: active.candidate.last_success.clone(),
    }
}

/// Decide one finalization step from the admitted and retained tickets.
///
/// The decision is in-memory and taken under the ticket lock: a reconciliation
/// only becomes [`Step::Complete`] when no cancellation intent is recorded, so
/// cancellation that won before this point forbids success.
fn step(
    tickets: &mut Tickets,
    caller: &CallerIdentity,
    target: &TargetKey,
    terminal: FinishTerminal,
    generation: u64,
) -> Step {
    /// A borrow-free view of the matching admission, so the admission can be
    /// mutated once the view is decided.
    enum View {
        Wait,
        Other,
        Active {
            request_id: u64,
            run_id: String,
            cancel_requested: bool,
        },
        /// The ticket was acquired under another process generation; it is no
        /// longer authoritative and may only be retired as stale.
        Stale {
            request_id: u64,
            run_id: String,
        },
    }

    let view = match tickets.admission.as_ref() {
        Some(admission)
            if admission.caller() == caller
                && target.matches(admission.request_id(), admission.run_id()) =>
        {
            match admission {
                Admission::Acquiring { .. } | Admission::Completing { .. } => View::Wait,
                Admission::Active(active) => {
                    if active.session == generation {
                        View::Active {
                            request_id: active.request_id,
                            run_id: active.run_id.clone(),
                            cancel_requested: active.cancel_requested,
                        }
                    } else {
                        View::Stale {
                            request_id: active.request_id,
                            run_id: active.run_id.clone(),
                        }
                    }
                }
            }
        }
        _ => View::Other,
    };

    match view {
        View::Wait => Step::Wait,
        View::Stale { request_id, run_id } => Step::Reply(retire(
            tickets,
            caller,
            request_id,
            run_id,
            RetainedResult::Finished(FinishResult::Stale),
        )),
        View::Active {
            request_id,
            run_id,
            cancel_requested,
        } => {
            let effective = if cancel_requested {
                FinishTerminal::Cancelled
            } else {
                terminal
            };
            match effective.closed_result() {
                Some(result) => Step::Reply(retire(
                    tickets,
                    caller,
                    request_id,
                    run_id,
                    RetainedResult::Finished(result),
                )),
                None => match tickets.admission.take() {
                    Some(Admission::Active(active)) => {
                        tickets.admission = Some(Admission::Completing {
                            request_id,
                            run_id: run_id.clone(),
                            caller: caller.clone(),
                        });
                        Step::Complete {
                            request_id,
                            run_id,
                            candidate: active.candidate,
                        }
                    }
                    other => {
                        tickets.admission = other;
                        Step::Reply(RetainedResult::Finished(FinishResult::Stale))
                    }
                },
            }
        }
        View::Other => match tickets.retained.as_ref() {
            Some(retained)
                if retained.caller == *caller
                    && target.matches(retained.request_id, &retained.run_id) =>
            {
                Step::Reply(retained.result.clone())
            }
            // Unknown, older or another caller's correlation: nothing is
            // written and no ticket is created.
            _ => Step::Reply(RetainedResult::Finished(FinishResult::Stale)),
        },
    }
}

/// Release admission and retain the terminal outcome for duplicate replies.
///
/// Releasing only here, after any local settlement, keeps a second run from
/// starting while the first could still write. The retained record keeps the
/// trusted caller that owned it, so only that surface can replay it.
fn retire(
    tickets: &mut Tickets,
    caller: &CallerIdentity,
    request_id: u64,
    run_id: String,
    result: RetainedResult,
) -> RetainedResult {
    tickets.admission = None;
    let reply = result.clone();
    tickets.retained = Some(RetainedTerminal {
        request_id,
        run_id,
        caller: caller.clone(),
        result,
    });
    reply
}

/// Whether two eligibility snapshots describe the same durable authority.
fn same_authority(left: &ForegroundCandidate, right: &ForegroundCandidate) -> bool {
    left.row.kind == right.row.kind
        && left.row.attempt_revision == right.row.attempt_revision
        && left.row.grant_id == right.row.grant_id
        && left.row.configuration_id == right.row.configuration_id
        && left.row.destination == right.row.destination
        && left.address.account() == right.address.account()
}

/// The row a settings read would represent: the active row, else the most
/// recently approved one.
fn representative(rows: &[SyncProviderRow]) -> Option<&SyncProviderRow> {
    rows.iter().find(|row| row.active).or_else(|| {
        rows.iter()
            .max_by(|left, right| left.approved_at.cmp(&right.approved_at))
    })
}

/// The fixed reason a persisted row is not eligible for a foreground run.
fn ineligibility(row: &SyncProviderRow) -> SyncError {
    match row.verification {
        Verification::Failed => verification_failed(),
        Verification::Unverified => unverified(),
        Verification::Verified if !row.active => inactive(),
        Verification::Verified => {
            if stored_consent(row).is_none() {
                unapproved()
            } else if row.configuration_id.is_none() || row.grant_id.is_none() {
                // A consented configuration always carries both identities; a
                // half-owned row needs an explicit replacement setup.
                reauthorization_required()
            } else {
                // The published address is not addressable, so no credential
                // can be proven present.
                credential_absent()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_provider::{
        CompletionOwnership, DisclosureConsent, ProviderKind, SyncSettingsState,
        DISCLOSURE_CATEGORIES, DISCLOSURE_VERSION,
    };
    use crate::sync_secret::fake::FakeBackend;
    use crate::sync_secret::{
        BackendError, CredentialAddress, ProviderKey, SecretBackend, SecretCredential,
        SecretOutcome, SecretStore,
    };
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::AtomicUsize;
    use std::thread;
    use tempfile::TempDir;

    const BEARER: &str = "SENTINEL-BEARER";
    const DAV: &str = "https://example.com/dav";
    const WAIT_BOUND: Duration = Duration::from_secs(2);

    /// One isolated library: a database file, a credential backend, a process
    /// generation and the real settings state whose watermark the foreground
    /// state shares exactly as the composition root will wire it.
    struct Fixture {
        _dir: TempDir,
        path: PathBuf,
        backend: Arc<FakeBackend>,
        secrets: Arc<SecretStore>,
        session: SyncSessionCounter,
        settings: SyncSettingsState,
    }

    impl Fixture {
        fn new() -> Self {
            Self::with_backend(FakeBackend::new())
        }

        fn with_backend(backend: Arc<FakeBackend>) -> Self {
            let port: Arc<dyn SecretBackend> = backend.clone();
            Self::with_secret_backend(port, backend)
        }

        fn with_secret_backend(port: Arc<dyn SecretBackend>, counters: Arc<FakeBackend>) -> Self {
            let dir = tempfile::tempdir().expect("tempdir");
            let path = dir.path().join("minima-foreground.sqlite3");
            let secrets = Arc::new(SecretStore::with_backend(port, WAIT_BOUND));
            let settings = SyncSettingsState::new(
                SyncProviderStore::open(&path).expect("provider store"),
                Arc::clone(&secrets),
            );
            Self {
                _dir: dir,
                path,
                backend: counters,
                secrets,
                session: SyncSessionCounter::new(1),
                settings,
            }
        }

        fn store(&self) -> SyncProviderStore {
            SyncProviderStore::open(&self.path).expect("provider store")
        }

        fn state(&self) -> SyncForegroundState {
            SyncForegroundState::new(
                self.store(),
                Arc::clone(&self.secrets),
                self.session.clone(),
                self.settings.admission_watermark(),
            )
        }

        /// Seed an active, verified, fully disclosed configuration with a
        /// published grant and no credential envelope yet.
        fn seed_configuration(&self) -> SyncProviderRow {
            let mut store = self.store();
            let grant = store.allocate_grant_id().expect("grant id");
            let consent = DisclosureConsent {
                destination: DAV.to_owned(),
                disclosure_version: DISCLOSURE_VERSION,
                categories: DISCLOSURE_CATEGORIES,
            };
            let approved = store
                .approve_grant_disclosed_owned(
                    ProviderKind::Webdav,
                    DAV,
                    None,
                    &grant,
                    Some(&consent),
                    None,
                )
                .expect("approve")
                .expect("a fresh kind is approved");
            assert!(store
                .record_verification_success(&approved)
                .expect("verify"));
            self.row()
        }

        /// Seed the eligible configuration and publish its credential.
        fn seed_eligible(&self) -> SyncProviderRow {
            let row = self.seed_configuration();
            self.store_credential(&row);
            row
        }

        fn store_credential(&self, row: &SyncProviderRow) {
            let address = CredentialAddress::new(
                ProviderKey::Webdav,
                row.grant_id.as_deref().expect("grant id"),
            )
            .expect("address");
            assert_eq!(
                self.secrets
                    .store(&address, &SecretCredential::WebdavBearer(BEARER.to_owned())),
                SecretOutcome::Stored
            );
        }

        fn row(&self) -> SyncProviderRow {
            self.store()
                .snapshot()
                .expect("snapshot")
                .into_iter()
                .next()
                .expect("one provider row")
        }

        fn completed_at(&self) -> Option<String> {
            self.row().journal_completed_at
        }

        fn watermark(&self) -> String {
            let value = serde_json::to_value(self.settings.snapshot().expect("settings"))
                .expect("settings serialize");
            value["admissionWatermark"]
                .as_str()
                .expect("watermark string")
                .to_owned()
        }
    }

    /// The sole trusted application webview and origin.
    fn main_caller() -> CallerIdentity {
        CallerIdentity::from_parts(MAIN_WEBVIEW, Some("tauri://localhost/index.html"))
    }

    /// A main-labelled webview that navigated outside the application origin.
    fn remote_caller() -> CallerIdentity {
        CallerIdentity::from_parts(MAIN_WEBVIEW, Some("https://example.invalid/app"))
    }

    /// A second webview served from the application origin.
    fn second_webview() -> CallerIdentity {
        CallerIdentity::from_parts("secondary", Some("tauri://localhost/index.html"))
    }

    fn target_request(request_id: &str) -> RunTargetInput {
        RunTargetInput {
            run_id: None,
            request_id: Some(request_id.to_owned()),
        }
    }

    fn target_run(run_id: &str) -> RunTargetInput {
        RunTargetInput {
            run_id: Some(run_id.to_owned()),
            request_id: None,
        }
    }

    fn finish_of(target: RunTargetInput, terminal: &str) -> FinishInput {
        FinishInput {
            target,
            terminal: Some(terminal.to_owned()),
        }
    }

    fn ownership(row: &SyncProviderRow) -> CompletionOwnership<'_> {
        CompletionOwnership {
            kind: row.kind,
            attempt_revision: row.attempt_revision,
            grant_id: row.grant_id.as_deref().expect("grant"),
            configuration_id: row.configuration_id.as_deref().expect("configuration"),
            destination: &row.destination,
        }
    }

    fn run(run: &AcquiredRun) -> serde_json::Value {
        serde_json::to_value(run).expect("run serializes")
    }

    fn finish_json(result: &FinishResult) -> serde_json::Value {
        serde_json::to_value(result).expect("finish result serializes")
    }

    /// A SQLite trigger that aborts the next provider update, proving that a
    /// failed conditional write leaves the timestamp unchanged.
    fn install_abort_trigger(path: &Path) {
        Connection::open(path)
            .expect("trigger connection")
            .execute_batch(
                "CREATE TRIGGER foreground_abort AFTER UPDATE ON sync_provider
                 BEGIN SELECT RAISE(ABORT, 'injected'); END;",
            )
            .expect("trigger");
    }

    fn drop_abort_trigger(path: &Path) {
        Connection::open(path)
            .expect("trigger connection")
            .execute_batch("DROP TRIGGER foreground_abort;")
            .expect("drop trigger");
    }

    /// Credential backend that pauses its first envelope read.
    ///
    /// The acquisition test needs to hold the noninteractive presence call while
    /// another native action runs, which the shared fake backend does not gate
    /// on a read.
    struct PausableRead {
        inner: Arc<FakeBackend>,
        entered: Mutex<Option<std::sync::mpsc::Sender<()>>>,
        release: Mutex<std::sync::mpsc::Receiver<()>>,
        armed: std::sync::atomic::AtomicBool,
    }

    impl PausableRead {
        fn pair(
            inner: Arc<FakeBackend>,
        ) -> (
            Arc<Self>,
            std::sync::mpsc::Receiver<()>,
            std::sync::mpsc::Sender<()>,
        ) {
            let (entered_tx, entered_rx) = std::sync::mpsc::channel();
            let (release_tx, release_rx) = std::sync::mpsc::channel();
            (
                Arc::new(Self {
                    inner,
                    entered: Mutex::new(Some(entered_tx)),
                    release: Mutex::new(release_rx),
                    armed: std::sync::atomic::AtomicBool::new(true),
                }),
                entered_rx,
                release_tx,
            )
        }
    }

    impl SecretBackend for PausableRead {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.inner.read(account)
        }

        fn supports_noninteractive_read(&self) -> bool {
            true
        }

        fn peek(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            // Acquisition uses only this prompt-free port, so the pause must
            // hold `peek`, exactly like the platform noninteractive read.
            if self.armed.swap(false, Ordering::SeqCst) {
                if let Some(sender) = self.entered.lock().expect("entered signal").take() {
                    let _ = sender.send(());
                }
                let _ = self.release.lock().expect("release signal").recv();
            }
            self.inner.peek(account)
        }

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            self.inner.write(account, secret)
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            self.inner.erase(account)
        }

        fn probe(&self) -> Result<(), BackendError> {
            self.inner.probe()
        }

        fn label(&self) -> &'static str {
            "pausable"
        }
    }

    #[test]
    fn eligible_acquisition_returns_the_exact_run_and_starts_no_provider_work() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        let writes = fixture.backend.writes();
        let erases = fixture.backend.erases();

        let acquired = state.acquire(&main_caller(), "7").expect("acquire");

        let value = run(&acquired);
        assert_eq!(value["requestId"], "7");
        let run_id = value["runId"].as_str().expect("run id");
        assert!(!run_id.is_empty() && run_id.len() <= MAX_RUN_ID);
        assert!(run_id.bytes().all(|byte| byte.is_ascii()));
        assert_eq!(value["provider"]["kind"], "webdav");
        assert_eq!(value["provider"]["session"], fixture.session.current());
        assert_eq!(value["provider"]["destination"], DAV);
        assert_eq!(value["scope"]["kind"], "webdav");
        assert_eq!(value["scope"]["destination"], DAV);
        assert!(value["scope"]["configurationId"].is_string());
        assert!(value["lastSuccess"].is_null());

        // Presence is one prompt-free envelope read: the unlock-capable `read`
        // and the credential load are never called, so acquisition cannot
        // prompt, decode a credential or reach a provider.
        assert_eq!(fixture.secrets.loads(), 0);
        assert_eq!(fixture.backend.peeks(), 1);
        assert_eq!(fixture.backend.reads(), 0);
        assert_eq!(fixture.backend.writes(), writes);
        assert_eq!(fixture.backend.erases(), erases);
        assert_eq!(fixture.backend.probes(), 0);
        assert_eq!(fixture.watermark(), "7");
    }

    #[test]
    fn acquisition_reports_only_the_completion_of_the_acquired_scope() {
        let fixture = Fixture::new();
        let row = fixture.seed_eligible();
        fixture
            .store()
            .complete_journal(&ownership(&row))
            .expect("complete")
            .expect("current ownership");
        let completed = fixture.completed_at().expect("timestamp");

        let acquired = fixture
            .state()
            .acquire(&main_caller(), "1")
            .expect("acquire");

        let value = run(&acquired);
        assert_eq!(value["lastSuccess"]["completedAt"], completed);
        assert_eq!(
            value["lastSuccess"]["scope"]["configurationId"],
            row.configuration_id.as_deref().expect("configuration")
        );
        assert_eq!(value["lastSuccess"]["scope"]["destination"], DAV);
    }

    #[test]
    fn same_correlation_while_acquiring_coalesces_one_ticket() {
        let inner = FakeBackend::new();
        let (port, entered, release) = PausableRead::pair(Arc::clone(&inner));
        let fixture = Fixture::with_secret_backend(port, Arc::clone(&inner));
        fixture.seed_eligible();
        let state = Arc::new(fixture.state());

        let first = {
            let state = Arc::clone(&state);
            thread::spawn(move || state.acquire(&main_caller(), "3"))
        };
        entered.recv().expect("presence paused");
        let second = {
            let state = Arc::clone(&state);
            thread::spawn(move || state.acquire(&main_caller(), "3"))
        };
        release.send(()).expect("release the presence call");

        let first = first
            .join()
            .expect("first join")
            .expect("first acquisition");
        let second = second.join().expect("second join").expect("coalesced");
        assert_eq!(first.run_id, second.run_id);
        assert_eq!(first.provider.session, second.provider.session);
        // A second acquisition cycle would have asked the backend again; the
        // coalesced caller performs no presence call of its own.
        assert_eq!(inner.peeks(), 1);
        assert_eq!(inner.reads(), 0);
    }

    #[test]
    fn a_different_correlation_during_active_admission_is_contention() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();

        state.acquire(&main_caller(), "1").expect("acquire");
        let error = state
            .acquire(&main_caller(), "2")
            .expect_err("a second admission is refused");

        assert_eq!(error.code, SyncErrorCode::Contention);
        // The refused correlation was not admitted and did not move the mark.
        assert_eq!(fixture.watermark(), "1");
    }

    #[test]
    fn a_new_correlation_after_settlement_reserves_a_new_ticket() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();

        state.acquire(&main_caller(), "1").expect("first admit");
        let finished = state
            .finish(&main_caller(), &finish_of(target_request("1"), "cancelled"))
            .expect("finish");
        assert_eq!(finished, FinishResult::Cancelled);
        let second = state.acquire(&main_caller(), "2").expect("second admit");
        assert_eq!(second.request_id, "2");
        assert_eq!(fixture.watermark(), "2");
    }

    #[test]
    fn a_correlation_at_or_below_the_watermark_is_stale() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        state.acquire(&main_caller(), "4").expect("admit");
        state
            .finish(&main_caller(), &finish_of(target_request("4"), "failed"))
            .expect("finish");

        for stale in ["1", "4"] {
            let error = state
                .acquire(&main_caller(), stale)
                .expect_err("a settled correlation is never replayed");
            assert_eq!(error.code, SyncErrorCode::StaleSession, "{stale}");
        }
        assert_eq!(fixture.watermark(), "4");
    }

    #[test]
    fn a_failed_acquisition_burns_its_correlation() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        // Remove the credential so the first attempt fails after reserving.
        let row = fixture.row();
        let address =
            CredentialAddress::new(ProviderKey::Webdav, row.grant_id.as_deref().expect("grant"))
                .expect("address");
        assert_eq!(fixture.secrets.delete(&address), SecretOutcome::Deleted);
        let state = fixture.state();

        let error = state
            .acquire(&main_caller(), "5")
            .expect_err("credential is absent");
        assert_eq!(error.code, SyncErrorCode::CredentialAbsent);
        assert_eq!(fixture.watermark(), "5");

        let retried = state
            .acquire(&main_caller(), "5")
            .expect_err("the correlation is burned");
        assert_eq!(retried.code, SyncErrorCode::StaleSession);
        assert_eq!(
            state
                .finish(&main_caller(), &finish_of(target_request("5"), "failed"))
                .expect("finish"),
            FinishResult::Stale
        );
    }

    #[test]
    fn restart_invalidates_every_ticket_and_the_correlation_table() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let before = fixture.state();
        let acquired = before.acquire(&main_caller(), "9").expect("admit");

        // A restarted process shares the database, never the process-local
        // ticket table or its watermark.
        let restarted = SyncForegroundState::new(
            fixture.store(),
            Arc::clone(&fixture.secrets),
            fixture.session.clone(),
            AdmissionWatermark::new(),
        );
        assert_eq!(
            restarted
                .finish(
                    &main_caller(),
                    &finish_of(target_run(&acquired.run_id), "reconciled")
                )
                .expect("unknown ticket"),
            FinishResult::Stale
        );
        assert!(
            !restarted
                .cancel(&main_caller(), &target_run(&acquired.run_id))
                .expect("unknown ticket")
                .cancel_requested
        );
        assert_eq!(fixture.completed_at(), None);
        // The restarted process can admit the same numeric correlation again.
        assert_eq!(
            restarted
                .acquire(&main_caller(), "9")
                .expect("admit")
                .request_id,
            "9"
        );
    }

    #[test]
    fn malformed_correlations_and_targets_are_invalid_requests() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();

        for raw in ["", "0", "01", "-1", "1a", " 1", "18446744073709551616"] {
            let error = state.acquire(&main_caller(), raw).expect_err(raw);
            assert_eq!(error.code, SyncErrorCode::InvalidRequest, "{raw}");
        }
        assert_eq!(fixture.watermark(), "0");

        let both = RunTargetInput {
            run_id: Some("foreground-1".to_owned()),
            request_id: Some("1".to_owned()),
        };
        let neither = RunTargetInput::default();
        assert_eq!(
            state
                .cancel(&main_caller(), &both)
                .expect_err("both keys")
                .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(
            state
                .cancel(&main_caller(), &neither)
                .expect_err("no key")
                .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(
            state
                .finish(&main_caller(), &finish_of(target_request("1"), "unknown"))
                .expect_err("unknown terminal")
                .code,
            SyncErrorCode::InvalidRequest
        );
        let mut missing = finish_of(target_request("1"), "reconciled");
        missing.terminal = None;
        assert_eq!(
            state
                .finish(&main_caller(), &missing)
                .expect_err("missing terminal")
                .code,
            SyncErrorCode::InvalidRequest
        );
        let long_target = target_run(&"a".repeat(MAX_RUN_ID + 1));
        assert_eq!(
            state
                .cancel(&main_caller(), &long_target)
                .expect_err("oversized run id")
                .code,
            SyncErrorCode::InvalidRequest
        );
    }

    #[test]
    fn read_sync_settings_reports_the_shared_admission_watermark() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        assert_eq!(fixture.watermark(), "0");

        state.acquire(&main_caller(), "6").expect("admit");

        assert_eq!(fixture.watermark(), "6");
    }

    #[test]
    fn cancellation_records_intent_without_releasing_admission() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        let acquired = state.acquire(&main_caller(), "1").expect("admit");

        assert!(
            !state
                .cancel(&main_caller(), &target_run("unknown-run"))
                .expect("unknown")
                .cancel_requested
        );
        let first = state
            .cancel(&main_caller(), &target_request("1"))
            .expect("cancel by correlation");
        assert!(first.cancel_requested);
        // Admission is still held: the same correlation returns its ticket.
        assert_eq!(
            state
                .acquire(&main_caller(), "1")
                .expect("still admitted")
                .run_id,
            acquired.run_id
        );
    }

    #[test]
    fn cancel_before_finish_prohibits_success_and_writes_no_timestamp() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        let acquired = state.acquire(&main_caller(), "1").expect("admit");

        assert!(
            state
                .cancel(&main_caller(), &target_run(&acquired.run_id))
                .expect("cancel")
                .cancel_requested
        );

        let finished = state
            .finish(
                &main_caller(),
                &finish_of(target_request("1"), "reconciled"),
            )
            .expect("cancelled ticket");
        assert_eq!(finished, FinishResult::Cancelled);
        assert_eq!(fixture.completed_at(), None);

        // The retained terminal is idempotent and no longer cancellable.
        assert_eq!(
            state
                .finish(
                    &main_caller(),
                    &finish_of(target_run(&acquired.run_id), "reconciled")
                )
                .expect("retained"),
            FinishResult::Cancelled
        );
        assert!(
            !state
                .cancel(&main_caller(), &target_request("1"))
                .expect("terminal")
                .cancel_requested
        );
        assert_eq!(fixture.completed_at(), None);
    }

    #[test]
    fn reconciled_finish_writes_once_and_a_duplicate_replays_the_original_time() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        let acquired = state.acquire(&main_caller(), "1").expect("admit");

        let first = state
            .finish(
                &main_caller(),
                &finish_of(target_run(&acquired.run_id), "reconciled"),
            )
            .expect("reconciled");
        let FinishResult::Reconciled { last_success } = first else {
            panic!("a reconciled finish reports its completion");
        };
        assert_eq!(
            Some(last_success.completed_at.clone()),
            fixture.completed_at()
        );
        assert_eq!(last_success.scope.destination, DAV);

        // Any further write of the same timestamp would abort; a duplicate
        // finalization must answer from the retained ticket instead.
        install_abort_trigger(&fixture.path);
        let second = state
            .finish(
                &main_caller(),
                &finish_of(target_request("1"), "reconciled"),
            )
            .expect("idempotent replay");
        drop_abort_trigger(&fixture.path);
        assert_eq!(
            second,
            FinishResult::Reconciled {
                last_success: last_success.clone()
            }
        );
        assert_eq!(Some(last_success.completed_at), fixture.completed_at());
    }

    #[test]
    fn finish_before_cancel_returns_false_without_relabelling_the_completion() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        let acquired = state.acquire(&main_caller(), "1").expect("admit");
        let finished = state
            .finish(
                &main_caller(),
                &finish_of(target_request("1"), "reconciled"),
            )
            .expect("reconciled");
        let completed = fixture.completed_at().expect("timestamp");

        assert!(
            !state
                .cancel(&main_caller(), &target_run(&acquired.run_id))
                .expect("terminal")
                .cancel_requested
        );

        assert!(matches!(finished, FinishResult::Reconciled { .. }));
        assert_eq!(Some(completed), fixture.completed_at());
    }

    #[test]
    fn deferred_and_failed_terminals_write_no_completion() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();

        state.acquire(&main_caller(), "1").expect("admit");
        assert_eq!(
            state
                .finish(&main_caller(), &finish_of(target_request("1"), "deferred"))
                .expect("deferred"),
            FinishResult::Deferred
        );
        state.acquire(&main_caller(), "2").expect("admit again");
        assert_eq!(
            state
                .finish(&main_caller(), &finish_of(target_request("2"), "failed"))
                .expect("failed"),
            FinishResult::Failed
        );
        assert_eq!(fixture.completed_at(), None);
    }

    #[test]
    fn revocation_between_completion_and_finish_is_stale_and_writes_nothing() {
        let fixture = Fixture::new();
        let row = fixture.seed_eligible();
        let state = fixture.state();
        let acquired = state.acquire(&main_caller(), "1").expect("admit");

        // A disconnect through a second process-local store advances the durable
        // attempt revision and revokes the grant, consent and completion.
        assert!(fixture
            .store()
            .disconnect(&row)
            .expect("disconnect advances the revision"));

        assert_eq!(
            state
                .finish(
                    &main_caller(),
                    &finish_of(target_run(&acquired.run_id), "reconciled")
                )
                .expect("stale ownership"),
            FinishResult::Stale
        );
        assert_eq!(fixture.completed_at(), None);
        assert_eq!(
            state
                .finish(
                    &main_caller(),
                    &finish_of(target_run(&acquired.run_id), "reconciled")
                )
                .expect("retained stale"),
            FinishResult::Stale
        );
    }

    #[test]
    fn a_failed_completion_is_terminal_and_never_retries_the_timestamp() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        let acquired = state.acquire(&main_caller(), "1").expect("admit");
        install_abort_trigger(&fixture.path);

        let error = state
            .finish(
                &main_caller(),
                &finish_of(target_run(&acquired.run_id), "reconciled"),
            )
            .expect_err("the write fails");
        assert_eq!(error.code, SyncErrorCode::StorageError);
        assert_eq!(fixture.completed_at(), None);
        drop_abort_trigger(&fixture.path);

        // The retained error is re-reported and the timestamp is not retried.
        let repeated = state
            .finish(
                &main_caller(),
                &finish_of(target_request("1"), "reconciled"),
            )
            .expect_err("same retained error");
        assert_eq!(repeated.code, SyncErrorCode::StorageError);
        assert_eq!(fixture.completed_at(), None);
        // Admission was released after the failure settled.
        assert_eq!(
            state
                .acquire(&main_caller(), "2")
                .expect("new admission")
                .request_id,
            "2"
        );
    }

    #[test]
    fn authority_changed_during_credential_access_rejects_the_late_acquisition() {
        let inner = FakeBackend::new();
        let (port, entered, release) = PausableRead::pair(Arc::clone(&inner));
        let fixture = Fixture::with_secret_backend(port, Arc::clone(&inner));
        let row = fixture.seed_eligible();
        let state = Arc::new(fixture.state());

        let acquire = {
            let state = Arc::clone(&state);
            thread::spawn(move || state.acquire(&main_caller(), "1"))
        };
        entered.recv().expect("presence paused");
        // A replacement setup wins while presence is in flight.
        assert!(fixture.store().disconnect(&row).expect("disconnect"));
        release.send(()).expect("release the presence call");

        let error = acquire.join().expect("join").expect_err("stale ownership");
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_eq!(
            state
                .finish(&main_caller(), &finish_of(target_request("1"), "failed"))
                .expect("no ticket"),
            FinishResult::Stale
        );
        assert_eq!(fixture.completed_at(), None);
    }

    /// A credential port with no proven prompt-free read.
    struct UnsupportedRuntime {
        reads: AtomicUsize,
        peeks: AtomicUsize,
    }

    impl UnsupportedRuntime {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                reads: AtomicUsize::new(0),
                peeks: AtomicUsize::new(0),
            })
        }

        fn reads(&self) -> usize {
            self.reads.load(Ordering::SeqCst)
        }

        fn peeks(&self) -> usize {
            self.peeks.load(Ordering::SeqCst)
        }
    }

    impl SecretBackend for UnsupportedRuntime {
        fn read(&self, _account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            Err(BackendError::Unavailable)
        }

        fn write(&self, _account: &str, _secret: &[u8]) -> Result<(), BackendError> {
            Err(BackendError::Unavailable)
        }

        fn erase(&self, _account: &str) -> Result<(), BackendError> {
            Err(BackendError::Unavailable)
        }

        // `supports_noninteractive_read` deliberately keeps the fail-closed
        // default: this build has no prompt-free read.
        fn peek(&self, _account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.peeks.fetch_add(1, Ordering::SeqCst);
            Err(BackendError::Denied)
        }

        fn label(&self) -> &'static str {
            "unsupported-runtime"
        }
    }

    #[test]
    fn caller_trust_requires_the_main_webview_and_app_origin() {
        assert!(main_caller().is_trusted());
        assert!(!remote_caller().is_trusted());
        assert!(!second_webview().is_trusted());
        assert!(!CallerIdentity::from_parts(MAIN_WEBVIEW, None).is_trusted());
        assert!(!CallerIdentity::from_parts(MAIN_WEBVIEW, Some("not a url")).is_trusted());
        assert!(!CallerIdentity::from_parts(MAIN_WEBVIEW, Some("file:///etc/passwd")).is_trusted());
        assert!(!CallerIdentity::from_parts(
            MAIN_WEBVIEW,
            Some("https://tauri.localhost.evil.example/app")
        )
        .is_trusted());
        // The Windows production origin is the same trusted application surface.
        assert!(CallerIdentity::from_parts(
            MAIN_WEBVIEW,
            Some("http://tauri.localhost/index.html")
        )
        .is_trusted());
        // In-application path/hash navigation keeps the bound identity.
        assert_eq!(
            CallerIdentity::from_parts(MAIN_WEBVIEW, Some("tauri://localhost/#/reader")),
            CallerIdentity::from_parts(MAIN_WEBVIEW, Some("tauri://localhost/index.html"))
        );
        if cfg!(debug_assertions) {
            assert!(CallerIdentity::from_parts(
                MAIN_WEBVIEW,
                Some("http://localhost:1420/index.html")
            )
            .is_trusted());
            assert!(!CallerIdentity::from_parts(
                MAIN_WEBVIEW,
                Some("http://localhost.evil.example/index.html")
            )
            .is_trusted());
        }
    }

    #[test]
    fn untrusted_caller_cannot_acquire_cancel_or_finish() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();

        for caller in [remote_caller(), second_webview()] {
            assert_eq!(
                state.acquire(&caller, "1").expect_err("acquire").code,
                SyncErrorCode::InvalidRequest
            );
            assert_eq!(
                state
                    .cancel(&caller, &target_request("1"))
                    .expect_err("cancel")
                    .code,
                SyncErrorCode::InvalidRequest
            );
            assert_eq!(
                state
                    .finish(&caller, &finish_of(target_request("1"), "failed"))
                    .expect_err("finish")
                    .code,
                SyncErrorCode::InvalidRequest
            );
        }
        // A rejected caller performs no credential or admission work.
        assert_eq!(fixture.backend.peeks(), 0);
        assert_eq!(fixture.watermark(), "0");

        let acquired = state.acquire(&main_caller(), "1").expect("trusted");
        assert_eq!(
            state
                .cancel(&remote_caller(), &target_request("1"))
                .expect_err("untrusted surface")
                .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(
            state
                .finish(&remote_caller(), &finish_of(target_request("1"), "failed"))
                .expect_err("untrusted surface")
                .code,
            SyncErrorCode::InvalidRequest
        );
        // The trusted main surface still owns the ticket.
        assert!(
            state
                .cancel(&main_caller(), &target_run(&acquired.run_id))
                .expect("trusted cancel")
                .cancel_requested
        );
        assert_eq!(
            state
                .finish(
                    &main_caller(),
                    &finish_of(target_request("1"), "reconciled")
                )
                .expect("trusted finish"),
            FinishResult::Cancelled
        );
        assert_eq!(
            state
                .finish(
                    &remote_caller(),
                    &finish_of(target_request("1"), "reconciled")
                )
                .expect_err("untrusted surface cannot replay the terminal")
                .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(fixture.completed_at(), None);
    }

    #[test]
    fn unsupported_runtime_fails_before_any_store_or_credential_access() {
        let runtime = UnsupportedRuntime::new();
        let fixture = Fixture::with_secret_backend(runtime.clone(), FakeBackend::new());
        fixture.seed_configuration();
        let state = fixture.state();

        let error = state
            .acquire(&main_caller(), "1")
            .expect_err("no prompt-free read");
        assert_eq!(error.code, SyncErrorCode::RuntimeUnavailable);
        assert!(!error.message.is_empty());
        assert_eq!(runtime.peeks(), 0, "presence is never attempted");
        assert_eq!(runtime.reads(), 0, "the prompting read is never attempted");
        assert_eq!(fixture.watermark(), "0", "no correlation was reserved");
        assert_eq!(
            state
                .finish(&main_caller(), &finish_of(target_request("1"), "failed"))
                .expect("no ticket"),
            FinishResult::Stale
        );

        // Nothing was burned: the same correlation is refused by the gate, not
        // reported as a replay of an earlier admission.
        assert_eq!(
            state
                .acquire(&main_caller(), "1")
                .expect_err("still unsupported")
                .code,
            SyncErrorCode::RuntimeUnavailable
        );
    }

    #[test]
    fn locked_credential_entry_denies_without_a_prompt() {
        let fixture = Fixture::with_backend(FakeBackend::locked());
        fixture.seed_eligible();
        let state = fixture.state();

        let error = state
            .acquire(&main_caller(), "1")
            .expect_err("the entry needs an unlock");
        assert_eq!(error.code, SyncErrorCode::SecureStorageDenied);
        assert_eq!(fixture.backend.peeks(), 1, "one prompt-free presence read");
        assert_eq!(fixture.backend.reads(), 0, "the unlock path is never used");
        assert_eq!(fixture.watermark(), "1");
        assert_eq!(
            state
                .finish(&main_caller(), &finish_of(target_request("1"), "failed"))
                .expect("no ticket"),
            FinishResult::Stale
        );
        assert_eq!(fixture.completed_at(), None);
    }

    #[test]
    fn generation_change_during_credential_access_is_stale() {
        let inner = FakeBackend::new();
        let (port, entered, release) = PausableRead::pair(Arc::clone(&inner));
        let fixture = Fixture::with_secret_backend(port, Arc::clone(&inner));
        fixture.seed_eligible();
        let state = Arc::new(fixture.state());

        let acquire = {
            let state = Arc::clone(&state);
            thread::spawn(move || state.acquire(&main_caller(), "1"))
        };
        entered.recv().expect("presence paused");
        // The process generation advances while the prompt-free read is in
        // flight, so the reservation describes a replaced run.
        fixture.session.advance();
        release.send(()).expect("release the presence call");

        let error = acquire.join().expect("join").expect_err("stale generation");
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_eq!(
            state
                .finish(&main_caller(), &finish_of(target_request("1"), "failed"))
                .expect("no ticket"),
            FinishResult::Stale
        );
        assert_eq!(fixture.completed_at(), None);
    }

    #[test]
    fn generation_change_after_acquisition_makes_finalization_stale() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        let acquired = state.acquire(&main_caller(), "1").expect("admit");

        fixture.session.advance();

        assert_eq!(
            state
                .finish(
                    &main_caller(),
                    &finish_of(target_run(&acquired.run_id), "reconciled")
                )
                .expect("stale generation"),
            FinishResult::Stale
        );
        assert_eq!(fixture.completed_at(), None);
        // The retained stale answer is idempotent and the admission is released.
        assert_eq!(
            state
                .finish(
                    &main_caller(),
                    &finish_of(target_request("1"), "reconciled")
                )
                .expect("retained"),
            FinishResult::Stale
        );
        assert_eq!(
            state
                .acquire(&main_caller(), "2")
                .expect("new admission")
                .request_id,
            "2"
        );
    }

    #[test]
    fn persisted_ineligibility_fails_with_its_fixed_code() {
        // No provider at all.
        let empty = Fixture::new();
        assert_eq!(
            empty
                .state()
                .acquire(&main_caller(), "1")
                .expect_err("nothing set up")
                .code,
            SyncErrorCode::Unapproved
        );

        // Approved and disclosed, but never verified.
        let unverified = Fixture::new();
        {
            let mut store = unverified.store();
            let grant = store.allocate_grant_id().expect("grant");
            let consent = DisclosureConsent {
                destination: DAV.to_owned(),
                disclosure_version: DISCLOSURE_VERSION,
                categories: DISCLOSURE_CATEGORIES,
            };
            store
                .approve_grant_disclosed_owned(
                    ProviderKind::Webdav,
                    DAV,
                    None,
                    &grant,
                    Some(&consent),
                    None,
                )
                .expect("approve");
        }
        assert_eq!(
            unverified
                .state()
                .acquire(&main_caller(), "1")
                .expect_err("not verified")
                .code,
            SyncErrorCode::Unverified
        );

        // A failed verification probe deactivates and reports its own code.
        let failed = Fixture::new();
        {
            let mut store = failed.store();
            let grant = store.allocate_grant_id().expect("grant");
            let approved = store
                .approve_grant_owned(ProviderKind::Webdav, DAV, None, &grant, None)
                .expect("approve")
                .expect("fresh kind");
            assert!(store
                .record_verification_failure(&approved)
                .expect("verification failure"));
        }
        assert_eq!(
            failed
                .state()
                .acquire(&main_caller(), "1")
                .expect_err("failed probe")
                .code,
            SyncErrorCode::VerificationFailed
        );

        // An active but unverified persisting row is inactive, not connected.
        let retained = Fixture::new();
        retained.seed_eligible();
        Connection::open(&retained.path)
            .expect("update connection")
            .execute_batch("UPDATE sync_provider SET active = 0;")
            .expect("retain inactive");
        assert_eq!(
            retained
                .state()
                .acquire(&main_caller(), "1")
                .expect_err("retained inactive")
                .code,
            SyncErrorCode::Inactive
        );

        // Active and verified without the exact disclosure cannot publish.
        let consentless = Fixture::new();
        {
            let mut store = consentless.store();
            let grant = store.allocate_grant_id().expect("grant");
            let approved = store
                .approve_grant_owned(ProviderKind::Webdav, DAV, None, &grant, None)
                .expect("approve")
                .expect("fresh kind");
            assert!(store
                .record_verification_success(&approved)
                .expect("verify"));
        }
        assert_eq!(
            consentless
                .state()
                .acquire(&main_caller(), "1")
                .expect_err("no consent")
                .code,
            SyncErrorCode::Unapproved
        );

        // A published address whose envelope is missing is credential-absent.
        let missing = Fixture::new();
        {
            let mut store = missing.store();
            let grant = store.allocate_grant_id().expect("grant");
            let consent = DisclosureConsent {
                destination: DAV.to_owned(),
                disclosure_version: DISCLOSURE_VERSION,
                categories: DISCLOSURE_CATEGORIES,
            };
            let approved = store
                .approve_grant_disclosed_owned(
                    ProviderKind::Webdav,
                    DAV,
                    None,
                    &grant,
                    Some(&consent),
                    None,
                )
                .expect("approve")
                .expect("fresh kind");
            assert!(store
                .record_verification_success(&approved)
                .expect("verify"));
        }
        assert_eq!(
            missing
                .state()
                .acquire(&main_caller(), "1")
                .expect_err("no credential")
                .code,
            SyncErrorCode::CredentialAbsent
        );
    }

    #[test]
    fn unavailable_secure_storage_keeps_its_specific_code() {
        for (backend_error, expected) in [
            (
                BackendError::Unavailable,
                SyncErrorCode::SecureStorageUnavailable,
            ),
            (BackendError::Denied, SyncErrorCode::SecureStorageDenied),
            (BackendError::Failure, SyncErrorCode::SecureStorageError),
        ] {
            let backend = FakeBackend::failing(backend_error);
            let fixture = Fixture::with_backend(backend);
            fixture.seed_configuration();

            assert_eq!(
                fixture
                    .state()
                    .acquire(&main_caller(), "1")
                    .expect_err("backend failure")
                    .code,
                expected
            );
        }
    }

    #[test]
    fn finish_during_acquisition_waits_and_retires_the_late_ticket_without_a_cycle() {
        let inner = FakeBackend::new();
        let (port, entered, release) = PausableRead::pair(Arc::clone(&inner));
        let fixture = Fixture::with_secret_backend(port, Arc::clone(&inner));
        fixture.seed_eligible();
        let state = Arc::new(fixture.state());

        let acquire = {
            let state = Arc::clone(&state);
            thread::spawn(move || state.acquire(&main_caller(), "1"))
        };
        entered.recv().expect("presence paused");
        // Cancellation intent is accepted while the acquisition is unresolved.
        assert!(
            state
                .cancel(&main_caller(), &target_request("1"))
                .expect("cancel")
                .cancel_requested
        );
        let finish = {
            let state = Arc::clone(&state);
            let input = finish_of(target_request("1"), "reconciled");
            thread::spawn(move || state.finish(&main_caller(), &input))
        };
        release.send(()).expect("release the presence call");

        let ticket = acquire.join().expect("join").expect("late acquisition");
        assert_eq!(
            ticket.request_id, "1",
            "the settled ticket is the admitted one"
        );
        // The finalization waited for acquisition settlement, and the recorded
        // cancellation won over the reconcile the owner had reached.
        assert_eq!(
            finish.join().expect("join").expect("finish"),
            FinishResult::Cancelled
        );
        assert_eq!(fixture.completed_at(), None);
    }

    #[test]
    fn verification_inspection_binds_trusted_caller_admitted_run_and_session() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = fixture.state();
        let acquired = state.acquire(&main_caller(), "1").expect("admit");

        let ticket = state
            .inspect_verification(&main_caller(), &acquired.run_id)
            .expect("inspect");
        assert_eq!(ticket.session(), 1);
        assert_eq!(ticket.scope().kind, ProviderKind::Webdav);
        assert_eq!(ticket.scope().destination, DAV);
        assert!(!ticket.cancelled());
        assert!(!state
            .check_verification(&main_caller(), &ticket)
            .expect("check"));

        assert_eq!(
            state
                .inspect_verification(&main_caller(), "foreground-999")
                .expect_err("unknown run")
                .code,
            SyncErrorCode::StaleSession
        );
        assert_eq!(
            state
                .inspect_verification(&remote_caller(), &acquired.run_id)
                .expect_err("untrusted caller")
                .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(
            state
                .inspect_verification(&second_webview(), &acquired.run_id)
                .expect_err("second webview")
                .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(
            state
                .inspect_verification(&main_caller(), "bad run id")
                .expect_err("malformed run")
                .code,
            SyncErrorCode::InvalidRequest
        );

        assert!(
            state
                .cancel(&main_caller(), &target_run(&acquired.run_id))
                .expect("cancel")
                .cancel_requested
        );
        let cancelled = state
            .inspect_verification(&main_caller(), &acquired.run_id)
            .expect("still admitted");
        assert!(cancelled.cancelled());
        assert!(state
            .check_verification(&main_caller(), &cancelled)
            .expect("check"));

        fixture.session.advance();
        assert_eq!(
            state
                .inspect_verification(&main_caller(), &acquired.run_id)
                .expect_err("stale process generation")
                .code,
            SyncErrorCode::StaleSession
        );
        assert_eq!(
            state
                .check_verification(&main_caller(), &cancelled)
                .expect_err("stale process generation")
                .code,
            SyncErrorCode::StaleSession
        );
    }

    #[test]
    fn verification_admission_orders_cancel_before_action_and_commit_before_cancel() {
        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = Arc::new(fixture.state());
        let acquired = state.acquire(&main_caller(), "1").expect("admit");
        let ticket = state
            .inspect_verification(&main_caller(), &acquired.run_id)
            .expect("inspect");

        assert!(
            state
                .cancel(&main_caller(), &target_run(&acquired.run_id))
                .expect("cancel")
                .cancel_requested
        );
        let ran = std::sync::atomic::AtomicBool::new(false);
        let cancelled = state
            .admit_verification(&main_caller(), &ticket, || {
                ran.store(true, Ordering::SeqCst);
                Ok(())
            })
            .expect("admission");
        assert!(matches!(cancelled, VerificationAdmission::Cancelled));
        assert!(!ran.load(Ordering::SeqCst));

        let fixture = Fixture::new();
        fixture.seed_eligible();
        let state = Arc::new(fixture.state());
        let acquired = state.acquire(&main_caller(), "1").expect("admit");
        let ticket = state
            .inspect_verification(&main_caller(), &acquired.run_id)
            .expect("inspect");
        let run_id = acquired.run_id.clone();
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let admission_state = Arc::clone(&state);
        let admission = thread::spawn(move || {
            admission_state.admit_verification(&main_caller(), &ticket, || {
                entered_tx.send(()).expect("entered");
                release_rx.recv().expect("release");
                Ok("committed")
            })
        });
        entered_rx
            .recv_timeout(WAIT_BOUND)
            .expect("action holds the ticket guard");
        let cancel_state = Arc::clone(&state);
        let cancel_run = run_id.clone();
        let canceller = thread::spawn(move || {
            let outcome = cancel_state
                .cancel(&main_caller(), &target_run(&cancel_run))
                .expect("cancel");
            done_tx.send(()).expect("cancel settled");
            outcome
        });
        assert!(
            done_rx.recv_timeout(Duration::from_millis(100)).is_err(),
            "cancellation waits for the ticket guard while the action owns it"
        );
        release_tx.send(()).expect("release action");
        let admitted = admission
            .join()
            .expect("admission thread")
            .expect("admission");
        match admitted {
            VerificationAdmission::Admitted(value) => assert_eq!(value, "committed"),
            VerificationAdmission::Cancelled => panic!("the action already ran"),
        }
        assert!(canceller.join().expect("cancel thread").cancel_requested);
        assert!(
            done_rx.recv_timeout(WAIT_BOUND).is_ok(),
            "cancellation records intent after the committed action"
        );

        let stale_ticket = state
            .inspect_verification(&main_caller(), &run_id)
            .expect("still admitted");
        fixture.session.advance();
        assert_eq!(
            state
                .admit_verification(&main_caller(), &stale_ticket, || Ok(()))
                .expect_err("stale generation")
                .code,
            SyncErrorCode::StaleSession
        );
    }

    #[test]
    fn responses_serialize_the_documented_ipc_shapes() {
        assert_eq!(
            finish_json(&FinishResult::Cancelled),
            serde_json::json!({ "terminal": "cancelled" })
        );
        assert_eq!(
            finish_json(&FinishResult::Stale),
            serde_json::json!({ "terminal": "stale" })
        );
        let reconciled = FinishResult::Reconciled {
            last_success: JournalSuccess {
                scope: SyncScope {
                    configuration_id: "configuration".to_owned(),
                    kind: ProviderKind::Webdav,
                    destination: DAV.to_owned(),
                },
                completed_at: "2026-01-01T00:00:00.000Z".to_owned(),
            },
        };
        let value = finish_json(&reconciled);
        assert_eq!(value["terminal"], "reconciled");
        assert_eq!(
            value["lastSuccess"]["completedAt"],
            "2026-01-01T00:00:00.000Z"
        );
        assert_eq!(
            value["lastSuccess"]["scope"]["configurationId"],
            "configuration"
        );
        assert_eq!(
            serde_json::to_value(CancelRunOutcome {
                cancel_requested: true
            })
            .expect("cancel outcome"),
            serde_json::json!({ "cancelRequested": true })
        );
    }

    #[test]
    fn production_half_has_no_provider_or_authorization_path() {
        // Split at the exact test-module sentinel so test fixtures containing
        // sentinel words cannot produce a false finding.
        const SOURCE: &str = include_str!("sync_foreground.rs");
        let production = SOURCE
            .split("\n#[cfg(test)]\nmod tests")
            .next()
            .expect("production half");
        for forbidden in [
            "AccessTokenCache",
            "NativeTokenSender",
            "ProbeSender",
            "exchange(",
            "reqwest",
            "http://",
            "https://",
            "unwrap(",
            "expect(",
            // Acquisition must never use the unlock-capable presence path.
            "secrets.presence(",
        ] {
            assert!(
                !production.contains(forbidden),
                "sync_foreground.rs production half references {forbidden}"
            );
        }
        for required in [
            "fn acquire_sync_session",
            "fn cancel_sync_run",
            "fn finish_sync_run",
            "foreground_candidate(",
            "complete_journal(",
            "noninteractive_presence_supported(",
            "presence_noninteractive(",
            "CallerIdentity::from_webview",
        ] {
            assert!(
                production.contains(required),
                "sync_foreground.rs is missing {required}"
            );
        }
        // Every command derives the trusted caller from the actual webview.
        assert_eq!(
            production.matches("webview: tauri::WebviewWindow").count(),
            3,
            "each foreground command takes the invoking webview"
        );
    }
}
