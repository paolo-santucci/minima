> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Foreground synchronization session and truthful status

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 3
```

**Date**: 2026-12-12
**Authors**: sp-pm · sp-architect · sp-qa
**Approved by**: operator, 2026-12-12 (Gate 2)
**Status**: archived
**Archived-date**: 2026-12-13
**Plan ref**: [Foreground synchronization plan](../../plans/archive/sp-20261212-foreground-sync-plan.md)

---

## 1. Context & Problem

### 1.1 Current state

The assessed baseline is branch `feature/m2-native-trust-boundary` at revision `c74b098` (draft PR #5); `main` at `60eca28` does not contain M2. M2 closed the native trust boundary: provider configuration is native-owned, credentials live in the platform `SecretStore`, the caller-scoped transport is gone, and `SyncSettings.svelte` can approve, connect, reauthorize and disconnect a single provider. The M2 assessment records repository-level evidence only — Svelte checks, production build, 185 Vitest tests, 175 Rust library tests, 28 Chromium/WebKit browser tests, 205 tooling tests and the evidence validator. No installed application has exercised synchronization, and no live provider has been contacted.

What exists is a protocol and a setup surface, not a session:

- **Nothing owns a run.** `nativeSyncCoordinator` composes a `SyncCoordinator` from a `ProviderSession`, and it is unit-tested, but no application or UI code calls it. `SyncCoordinator.run()` has only a per-instance guard: it captures at most 128 snapshots once and returns `deferred` if work remains, with no drain retry, progress or cancellation. Nothing above the panel keeps one run promise, one cancellation signal or one outcome per library.
- **The session ends with the view.** `SyncSettings.svelte` is mounted inside the library branch of `src/App.svelte`, so opening a book destroys it; the successful `ProviderSession` returned by connect or reauthorize is discarded and never reaches a coordinator. Closing the panel or opening the reader discards the only surface observing the setup, and nothing durable records the outcome.
- **Cancellation covers authorization only.** `cancel_sync_connect` resolves a pending OAuth flow. There is no cancellation path for a foreground run, and no contract that distinguishes "cancelled before dispatch" from "a request may already have committed".
- **There is no acquisition contract after restart.** `read_sync_settings` is descriptive and returns a credential-free provider record; the session generation and the authorizing session live only in process memory. After a restart the application has no command that returns a session for an already approved, verified, active configuration without prompting or starting traffic, and no rule that acquisition must not spawn network work.
- **There is no status beyond a setup snapshot.** There is no state machine, no last-success time, no separate journal, content and applied-state outcomes, no cancellation or offline reporting and no sanitized run failure channel. `SyncSettings.svelte` calls a retained inactive row "connected", and `e2e/sync-settings.spec.ts` mocks disconnect by deleting the row instead of modelling the native retained row, so inactive, unverified and failed configurations are not distinguishable in the surface.
- **Two native races block enabling.** (1) A WebDAV setup that pauses during verification and a disconnect can write identical row values; disconnect advances only the process generation, and the resumed setup's exact-row compare-and-swap can still activate the disconnected configuration. A failed reauthorization can likewise restore an obsolete active state. (2) A Dropbox refresh started under an old grant can store its late success into — or clear the replacement of — the cache that `disconnect`, `reauthorize` and `clear` manage, because `sync_http.rs` detects a stale generation only for the original request and cannot undo the cache mutation.
- **Failure text is not a contract.** The journal store passes string errors through IPC, and provider failures are surfaced by the settings panel; neither path is bounded by a typed, sanitized status contract.

The people affected are every user who configures a provider and expects a manual synchronize action it cannot currently reach; every user who closes the settings panel, opens a book or restarts while a run would be in progress; every user who disconnects or switches provider; and every reviewer of gates `G4` and `G5`. The gap is present on every foreground attempt and every status claim.

### 1.2 Problem statement

The landed coordinator, engine, immutable preparation and native session can perform a correct cycle, but the application owns neither the run nor its truth. Enabling synchronization now would produce a session that dies with its panel, stops at the first outbox larger than one capture batch, cannot be cancelled or resumed, reports no trustworthy outcome, and could be re-activated by a stale setup after disconnect or poisoned by a late Dropbox refresh. This milestone makes manual foreground synchronization application-owned and truthful: one session per library, a bounded capture drain with progress and cancellation, restart acquisition without prompting or traffic, three separate outcomes with a configuration-scoped success record, a sanitized status state machine, explicit disconnect and switch semantics, and the two native ownership fixes that must hold before any production path is enabled.

This is parent `FR-10`, `FR-11`, `FR-12` and `FR-25` and LP milestone 3 phase criteria `MC-01`–`MC-03`. It deliberately does not deliver remote materialization, selective download, eviction, global removal or resume choice (parent `FR-13`–`FR-17`, LP milestone 4), and no requirement here is evidence of installed or live behavior.

### 1.3 Opportunity

M3 is the only point where the session can be placed above both views for free: the native trust boundary just landed, `SyncSettings.svelte` is the only setup caller, and `nativeSyncCoordinator` has no production consumer yet. The existing `SyncCoordinator`, `SyncEngine` (bounded compare-and-swap, mandatory preparation hook), `PublicationTransfer`, `PersistentJournalRepository` and native session gate are reused unchanged; additions are orchestration, status and the two ownership fixes. The sanitized error union, the generation counter and the provider store already provide the vocabulary the status surface needs. The whole milestone can be exercised deterministically with scripted providers, fake credential backends, barrier-controlled native fixtures and browser mocks, so its acceptance does not depend on owner-gated accounts, folders or devices.

No product-vision canon exists at `${docs-root}/canon/product-vision.md`; alignment is assessed against the approved parent specification §2 goals and non-goals and the repository product scope in `AGENTS.md` ([ASSUMED], OQ-02). No UI design canon exists at `${docs-root}/canon/ui-design-bible.md`; the existing `SyncSettings.svelte`, `RemoteCatalog.svelte` and `src/style.css` conventions remain the design baseline ([ASSUMED], OQ-01).

### 1.4 Scope boundary

**In scope**

- One application-owned foreground session per library, created above the library/reader branch, surviving reader opens and panel close/reopen, with a single admission guard, foreground progress and a distinct cancellation path.
- A bounded capture drain across repeated batches with cancellation checkpoints and a finite per-action budget; no provider I/O while capture remains pending; deferral instead of blocking or truncating.
- Mandatory immutable publication preparation at the reached composition, and retry semantics that reconcile a possibly committed request instead of replaying or claiming a rollback.
- Three separate foreground outcomes — journal convergence, content availability and reader-state application — with a configuration-scoped last-success record, truthful scoping labels and no success for requested, failed, deferred, cancelled or stale work.
- An explicit native acquisition contract for a persisted eligible configuration that prompts nothing and starts no traffic, plus generation, active-configuration and destination authority for the whole run.
- An activation gate that keeps the production foreground action unavailable, with its reason, until every prerequisite holds.
- A library-level status surface derived from the parent state vocabulary (disabled, authorizing, idle, pending, synchronizing, offline, needs authorization, conflict, error), distinguishing disabled, inactive, unverified, failed and verified-active configurations, with sanitized actionable reasons, local-data assurance, keyboard focus and live announcements.
- Disconnect, switch and native consent revocation integration: in-flight foreground work is cancelled or settled, stale completions cannot write status, the library and reader remain intact, and a new destination requires recorded, disclosed consent before any upload of the existing journal history.
- The two native blockers: a durable attempt-ownership mechanism that distinguishes setup, compensation and disconnect transitions, and Dropbox token-cache writes and clears scoped to the native grant.
- A typed bounded run-status contract across IPC, separate from the setup snapshot and free of raw storage or provider text.
- Deterministic regression coverage for the above, documentation updates, and evidence-register rows at `product-wiring` with `provider: n/a`.

**Out of scope**

- **M4 materialization and content lifecycle.** Applying a validated projection to catalog and reading state, annotation conflict review, selective download, eviction, global removal and cross-device resume choice (parent `FR-13`–`FR-17`, LP milestone 4). M3 reports reader-state application as not performed and keeps those actions unreachable.
- **Authorized live-provider and installed-runtime evidence.** Owner-gated accounts, folders, signed installs, physical devices, Flatpak acceptance and the two-device runs belong to M6; no M3 requirement claims them.
- **Automatic or background synchronization** (`SYN-028`) and any scheduler, timer or startup sync.
- **Frame-level capability isolation of publication content** (parent `NFR-02`), owned by M5.
- **New providers, simultaneous multi-provider sync, or an in-place destination change without a new consent record.**
- **Adopting proposed performance thresholds**, new packaging, DRM, or any change to the documented 8 MiB journal and 50 MiB publication bounds.

A requirement in this document is not evidence. The session, status and consent contracts above are delivered as reached wiring verified by deterministic tests; they do not close a release gate.

---

## 2. Functional Requirements

Parent traceability: parent `FR-10` decomposes into FR-01–FR-13; parent `FR-11` into FR-14–FR-25; parent `FR-12` into FR-26–FR-31; parent `FR-25` into FR-32–FR-34. FR-35–FR-37 are the milestone deliverables that make those contracts reachable, reviewable and recorded. No FR below introduces scope outside parent `FR-10`–`FR-12` and `FR-25` or the approved milestone brief.

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | The application owns one foreground session per library that survives opening a book and closing the settings surface, so the run is neither destroyed nor restarted and reopening the library observes the same run and outcome. | Must |
| FR-02 | At most one foreground run per library is active at a time, a duplicate start is rejected or coalesced without a second capture or provider sequence, and admission is released only after the run's in-flight work settles. | Must |
| FR-03 | The session drains pending outbox snapshots in repeated bounded batches and reports foreground progress after each batch. | Must |
| FR-04 | The session issues no provider request while capture reports pending work. | Must |
| FR-05 | When the per-action drain budget is exhausted, the run ends in a deferral outcome that reports the captured count and a remaining-work indicator without requiring an exhaustive remaining count. | Must |
| FR-06 | A deferred run keeps every uncaptured snapshot and unacknowledged change durable, and a later explicit action resumes capture without discarding or duplicating earlier acknowledgements. | Must |
| FR-07 | Foreground cancellation is a distinct application-owned action from provider authorization cancellation, accepts the cancellation request immediately, is checked before each subsequent stage and after each awaited operation so no new work starts after the next checkpoint, and reports a cancelled run after cooperative completion. | Must |
| FR-08 | A provider request that may have committed before an interruption or cancellation is never treated as rolled back: retry and cancellation paths read and reconcile the provider state before any new conditional write. | Must |
| FR-09 | The reached foreground composition supplies mandatory immutable publication preparation, so a journal write does not occur unless the publication objects newly referenced by the merged journal are verified available. | Must |
| FR-10 | A completed run reports journal convergence, content availability and reader-state application as three distinct outcomes, and none is inferred from another. | Must |
| FR-11 | The last-success record is scoped to the approved provider configuration identity and destination it was completed against, advances only after a journal reconcile completes, including a no-upload convergence, is never inherited by a replacement grant or configuration at the same destination, and never advances on request acceptance, failure, deferral, cancellation or a stale completion. | Must |
| FR-12 | A native acquisition command returns a non-secret provider session for a persisted approved, verified and active configuration with a stored credential, without prompting the user and without starting provider traffic. | Must |
| FR-13 | The session generation, active configuration and approved destination remain authoritative for the whole run, and no old generation, response or completion can report success or write status after a disconnect, reauthorize or switch. | Must |
| FR-14 | The library renders synchronization status from an application-owned state machine whose states are disabled, authorizing, idle, pending, synchronizing, offline, needs authorization, conflict and error, and an outcome that matches none of them is displayed as error. | Must |
| FR-15 | The status distinguishes a disabled configuration, a retained inactive configuration, an unverified configuration, a failed configuration and a verified-active configuration, and no retained inactive row is described as connected. | Must |
| FR-16 | The status displays the last completed journal synchronization time together with its destination and an explicit scope label for the current approved configuration identity, and displays no such time after a replacement grant or for a configuration that has not completed a reconcile. | Must |
| FR-17 | A failure is displayed as one sanitized, actionable sentence drawn from the closed error taxonomy, and raw provider bodies, storage strings, paths, tokens, arbitrary application errors and authorization cancellation text are never displayed. | Must |
| FR-18 | The status states that the local library, reading state and notes are retained after a failure, deferral, cancellation, disconnect or switch, without claiming that concurrently edited local content is unchanged, and makes no equivalent claim for unverified remote content. | Must |
| FR-19 | The status surface displays journal convergence, content availability and reader-state application as three separately labelled outcomes, and displays reader-state application as not applied whenever this composition does not apply it. | Must |
| FR-20 | Synchronization controls and status stay in the library, and the reading view contains no synchronization surface. | Must |
| FR-21 | Synchronization availability is not derived from the book-opening busy flag. | Must |
| FR-22 | Closing the settings surface does not cancel a run, returns keyboard focus to its trigger, and announces status changes through a scoped live region. | Must |
| FR-23 | The explicit foreground action is displayed disabled with the matching reason unless native secure storage is available, the approved provider configuration is verified and active, a credential is present, destination consent is recorded and immutable preparation is composed. | Must |
| FR-24 | A run preserves the already shipped explicit catalog review and triggers no automatic action: the advisory catalog, an open conflict review and the selected book are not modified, closed or auto-resolved, and no materialization, download, eviction, removal or resume action is added or reached. | Must |
| FR-25 | Browser preview remains local-only with zero synchronization command calls, and an unreachable provider reports offline without blocking offline reading. | Must |
| FR-26 | Disconnect cancels or awaits foreground work and invalidates its generation before any stale completion can report success or write status. | Must |
| FR-27 | Disconnect, switch and native consent revocation perform only credential and consent cleanup and never modify, delete or rewrite books, reading states, highlights or notes. | Must |
| FR-28 | Switching provider or destination is an explicit action that discloses the new destination and the categories of data the next synchronization may send. | Must |
| FR-29 | No existing journal history is uploaded to a newly selected destination before destination approval is recorded. | Must |
| FR-30 | A durable attempt-ownership revision distinguishes setup, compensation and disconnect transitions, so a stale setup, failed reauthorization or compensation can neither activate a disconnected configuration nor overwrite or delete the replacement credential. | Must |
| FR-31 | A Dropbox token-cache write or clear is scoped to the native grant that requested it, so a late refresh success cannot seed and a late refresh failure cannot clear the cache of the replacement grant. | Must |
| FR-32 | Provider activation, destination and consent remain a reversible native setting that a restart or application update never re-enables implicitly. | Must |
| FR-33 | A restart or application update preserves locally staged changes for capture by a later explicit action. | Must |
| FR-34 | Consent records the approved destination and the disclosed categories that the next synchronization may send, and changing the destination resets approval until the new destination is approved. | Must |
| FR-35 | Values returned by native commands to the frontend use a typed, bounded contract with fixed codes and messages, including storage failures, while application-owned progress does not cross IPC, and the frontend fails closed on an unknown native code or shape. | Must |
| FR-36 | `docs/sync.md` and the affected architecture and development notes describe the application-owned session, status states, acquisition, cancellation, consent and switch semantics in the same commit, distinguish wired manual runtime behavior from verified production behavior, and make no claim beyond observed evidence. | Must |
| FR-37 | The evidence register records this milestone only as `landed-component` or `product-wiring` rows with `provider: n/a`, and no row claims an installed, native-smoke or live-provider result. | Must |

Priority key — **Must**: blocks acceptance. **Should**: included if it does not jeopardise the deadline. **Could**: deferred unless trivial.

Assumption trace for inline `[ASSUMED]` values: FR-11 (OQ-05), FR-16 (OQ-06), FR-14 (OQ-13), FR-19 (OQ-11), FR-28 (OQ-10), FR-30 (OQ-08), FR-31 (OQ-09), FR-34 (OQ-14), FR-37 (OQ-15), §7.3 canon rows (OQ-01), §1.3 vision alignment (OQ-02).

---

## 3. Non-Functional Requirements

Parent mapping: NFR-01 corresponds to parent `NFR-01`; NFR-02 and NFR-03 sharpen parent `NFR-05` and the §5.3 bounds for the foreground path; NFR-04 corresponds to parent `NFR-05`; NFR-05 corresponds to parent `NFR-06`; NFR-06 corresponds to parent `NFR-11`; NFR-07 corresponds to parent `NFR-10`; NFR-08 corresponds to parent `NFR-04`; NFR-09 derives from parent §5.3 evidence discipline. Parent `NFR-02` (publication-frame isolation) is not carried by this milestone and is recorded in §8.

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Security | No synchronization status, error, diagnostic log line, DOM node or browser persistence entry contains a credential, token, authorization header, keyring identifier, private path or personal note text; the intended journal, note and export payloads, the approved non-secret destination and the existing one-time transient WebDAV setup IPC are outside this boundary. | Redaction suite over status, error, diagnostic and browser-persistence surfaces: 0 matching credential, token, keyring or note-text substrings; 100% of displayed reasons are fixed per code; the intended journal, note, export and approved-destination content and the one-time WebDAV setup input are excluded by contract. |
| NFR-02 | Responsiveness | Admission, cancellation and status updates stay off long-held locks and block neither the library nor the reader. | 0 guards or locks held across `await`, credential or network calls; duplicate start rejected before any capture in 100% of scripted overlaps; an open-book and panel-close interaction completes in the browser regression while capture drains at least two 128-snapshot batches. |
| NFR-03 | Robustness | Capture, cancellation and retry are bounded and fail closed instead of hanging, blocking or truncating. | The existing 128-snapshot capture batch and a finite per-action batch budget set by the architecture [ASSUMED, OQ-03]; a cancellation request is accepted immediately without waiting for a stage, and cooperative cancellation starts no new work at the next checkpoint, with any in-flight provider request allowed to settle and be reconciled rather than rolled back [ASSUMED semantics, OQ-04]; the documented 8 MiB journal, 12 MiB document and 50 MiB publication bounds and the 4-attempt engine retry bound are unchanged; 0 unbounded loops. |
| NFR-04 | Reliability | Staged snapshots, acknowledged sequences, local rows and the last-success record survive failure, cancellation, restart and teardown without loss or false advancement. | 100% of injected failure, cancellation and restart cases preserve every unacknowledged snapshot and every local book, reading state and highlight row; 0 outbox acknowledgements beyond the captured sequence; 0 last-success timestamps advanced by failed, deferred, cancelled or stale runs. |
| NFR-05 | Accessibility | The synchronization surface is keyboard and screen-reader operable with labelled controls, visible focus, panel-scoped announcements and no focus trap. | 100% of sync controls have programmatic names; focus enters the surface and returns to the trigger in 100% of open/close runs; 0 keyboard traps; 100% of status changes announced through the scoped `role="status"` region. |
| NFR-06 | Observability | Every run ends in one of the nine displayed states with one closed, actionable reason, and the success record always names its destination and scope. | 100% of run outcomes map to exactly one state; 100% of errors map to the closed taxonomy with no raw text; 0 success displays without destination and scope label. |
| NFR-07 | Maintainability | Session, status and consent logic live in focused modules with narrow interfaces, and pure status/presentation code stays free of provider, Tauri, SQLite and Svelte dependencies where it is domain code. | 0 prohibited imports in the pure session/status modules; one job per new module; ≤500 aggregate cyclomatic complexity per handwritten file; 100% of changed Rust files pass `rustfmt`. |
| NFR-08 | Privacy | No telemetry, scheduler, timer or startup sync is introduced, and provider traffic occurs only for an explicit user action. | 0 provider requests at startup, restart, acquisition, panel open or book open in tests; 0 analytics dependencies; 0 background tasks that can initiate provider traffic. |
| NFR-09 | Evidence truthfulness | Claims are limited to the tier actually exercised on Linux and in the browser, and unexecuted installed, live-provider or mobile behavior is recorded as such. | 100% of M3 register rows are `product-wiring` or `landed-component` with `provider: n/a` and a reached path; 0 `verified-release` rows; evidence validator exits 0. |

---

## 4. Architecture Overview

<!-- OWNER: sp-architect. Do not modify sections 1, 2, 3, 7, 8. -->

### 4.1 Components involved

UI canon absence is already recorded in §7.3. Names below are repository components, not invented canon IDs; use existing Svelte 5, stylesheet, focus and live-region conventions.

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| `src/App.svelte` | Existing | Constructs one foreground owner per library above the library/reader branch; composes lifecycle ordering, subscriptions and teardown, not protocol or persistence. |
| `src/lib/sync/foreground-session.ts` | New | Pure injected-port single-flight owner, cancellation, progress and terminal result; independent of Svelte, Tauri and concrete providers. |
| `src/lib/sync/foreground-status.ts` | New | Pure eligibility/outcome-to-state mapping and fixed foreground messages. |
| `src/SyncSettings.svelte`, `src/SyncStatus.svelte` | Existing / New | Settings emits explicit lifecycle actions; status renders separate outcomes, scoped completion and cancellation. Neither owns a run. |
| `src/lib/sync/coordinator.ts`, `engine.ts`, `publications.ts` | Existing | Extend existing capture/reconcile/preparation algorithms with bounded drain and cooperative checkpoints; do not duplicate them in the owner. |
| `native-coordinator.ts`, `provider-session.ts`, `native-repository.ts`, `native-http.ts` in `src/lib/sync/` | Existing | Inert native composition, authoritative acquisition, runtime-validated IPC and sanitized failures. |
| `src-tauri/src/sync_provider.rs`, `sync_provider_schema.sql` | Existing | Durable attempt ownership, explicit disclosure consent and grant replacement/revocation. |
| `src-tauri/src/sync_secret.rs`, `sync_auth.rs`, `sync_http.rs` | Existing | Actual grant-specific keyring addresses, grant-owned cache mutation and pre/post-I/O authority checks. |
| `src-tauri/src/sync_foreground.rs` | New | Native foreground ticket, cancellation/finalization and scoped completion persistence using the provider store, not another configuration authority. |
| `src-tauri/src/sync_store.rs`, `lib.rs` | Existing | Typed journal IPC failures; registration/composition in `lib.rs` only. No materialization wiring. |

**File seams:** lifecycle/security work owns provider/schema/secret/auth/HTTP and colocated Rust tests. Native foreground work owns `sync_foreground.rs`, after lifecycle contracts; shared provider-store methods are integrated serially, never assigned to parallel writers. Protocol work owns coordinator/engine/publications and tests. Pure owner/status work owns the two new TS modules and tests. Native adapter work owns the four adapter modules and tests after the native contract. Presentation integration owns App/settings/status/E2E after ports; a serial integration owner edits `lib.rs`, engineering docs and evidence.

**Fail-closed enablement:** native eligibility includes persisted consent, current ownership, verified active configuration, secure-storage capability, credential presence and supported native platform/provider implementation. Verification means the existing native provider compatibility probe succeeded for this configuration, including conditional-write semantics; a failed/unverified probe cannot be replaced by mock evidence. App additionally requires immutable preparation, foreground dependencies and the applicable parent conflict-handling/security gates for this reached path. Unsupported Android credential storage/mobile Dropbox setup remains unavailable; no plaintext or environment fallback. These are runtime prerequisites, not evidence-register tier checks: missing M6 installed/live acceptance does not itself disable an otherwise eligible M3 path, and deterministic M3 wiring does not claim M6 acceptance.

### 4.2 Component interactions

```mermaid
sequenceDiagram
    participant UI as Library / SyncSettings
    participant Owner as Foreground owner
    participant Native as sync_foreground / provider store
    participant Cycle as SyncCoordinator / SyncEngine
    participant Remote as Approved provider
    UI->>Owner: explicit Synchronize
    Owner->>Owner: reserve single-flight slot
    Owner->>Native: acquire_sync_session(requestId)
    Native-->>Owner: ticket, provider session, scope, last success
    Owner->>Cycle: run(checkpoint, progress)
    loop at most 8 capture batches
        Cycle->>Cycle: capture(128), checkpoint
        Cycle-->>Owner: captured / pending
    end
    alt capture still pending
        Cycle-->>Owner: deferred, no provider I/O
    else drained
        Cycle->>Remote: read journal
        Remote-->>Cycle: snapshot / absent
        Cycle->>Cycle: persist merge; checkpoint
        Cycle->>Remote: prepare newly referenced immutable objects
        Remote-->>Cycle: verified available
        Cycle->>Remote: conditional journal write if needed
        Remote-->>Cycle: success / contention
        Cycle-->>Owner: journal result and preparation scope
    end
    Owner->>Native: finish_sync_run(ticket, terminal)
    Native-->>Owner: accepted terminal / stale / cancelled
    Owner->>Owner: publish result, release slot after settlement
    Owner-->>UI: scoped status, reader untouched
```

### 4.3 Data flow

1. Startup may read settings/completion metadata in native mode only. Construction, acquisition, panel/book opening and restart start no provider traffic, OAuth, refresh, capture or scheduler. Acquisition happens only after explicit foreground start, not as startup wiring.
2. Reserve the app slot and choose one admission correlation ID before acquisition; native authorizes the persisted current grant, not that ID, a settings snapshot or a discarded connect handle. A lost response retries the same correlation or abandons it through the correlated cancel/finish path in §5.1; never generate a second ID while ownership is unresolved. Checkpoint before each stage and after each await, including each capture, object operation and CAS retry.
3. Drain at most **8 batches of 128 snapshots per action**, stopping on `pending:false`. Report each batch. This is an internal work-count budget, not a timing SLA. Eighth batch still pending means deferral without any provider call; uncaptured snapshots stay durable.
4. Reuse read → decode → durable merge → mandatory immutable preparation → CAS, with the existing four attempts. Preparation verifies newly live references relative to the fetched journal through create-only upload/competing-object verification. No-op reconciliation proves journal convergence but not existing remote object availability.
5. Cancellation sets synchronous intent, then requests native ticket cancellation; it does not race away an in-flight call. Let bounded storage/provider calls settle and stop at the next checkpoint. Retry always reads/reconciles first: an interrupted conditional write may already have committed. Keep admission until settlement, including failure/teardown paths.
6. Only a native-accepted reconciled finalization advances durable journal completion. Failure to persist rolls back, terminally retires native admission and reports error without success; a later explicit action can acquire anew after in-flight work settles. Later local edits are outside the reconciled snapshot and remain pending. Never project to catalog/reader or change an open conflict review.
7. Disconnect/revoke advances durable ownership and native generation first, retires cache and cleans only the retired grant credential; stale results cannot finalize. App cancels/settles its run before another admission. Switch discloses destination and categories before confirmation; decline preserves the former setup. Confirmed switch is disconnect followed by separately consented connect, not in-place mutation; failure stays inactive/failed rather than restoring an obsolete grant. Neither connect nor consent starts sync.
8. Panel close and reader open unsubscribe views only. App disposal invalidates observers, requests cancellation and awaits settlement. Process death leaves staged work durable but invalidates tickets; no automatic resume or startup upload.

---

## 5. API / Contracts / Data Model

<!-- OWNER: sp-architect. -->

### 5.1 New or changed API endpoints

These are typed Tauri commands, not HTTP endpoints. Preserve `ProviderSession {kind, session, destination}` and transport request shapes. IPC types live in `provider-session.ts`, pure owner/status types in the new modules; Rust counterparts use Serde camelCase.

```ts
interface SyncScope {
  configurationId: string; // native opaque non-secret ID, 1..128 ASCII characters
  kind: ProviderKind;
  destination: string; // native canonical destination, existing bounds
}
interface JournalSuccess {
  scope: SyncScope;
  completedAt: string; // native UTC RFC3339, <=64 characters, journal-only
}
interface AcquiredRun {
  requestId: string; // echoes validated admission correlation only
  runId: string; // native opaque ticket, 1..128 ASCII characters
  provider: ProviderSession;
  scope: SyncScope;
  lastSuccess: JournalSuccess | null;
}
type DisclosureCategories = readonly [
  'library-metadata', 'highlights-and-notes',
  'per-device-progress', 'referenced-epub-files'
];
type RunTarget = {runId:string} | {requestId:string}; // exactly one key
type FinishInput = RunTarget & {
  terminal: 'reconciled' | 'deferred' | 'cancelled' | 'failed';
};
type FinishResult =
  | {terminal:'reconciled'; lastSuccess:JournalSuccess}
  | {terminal:'deferred' | 'cancelled' | 'failed' | 'stale'};

acquire_sync_session(input: {requestId:string}): Promise<AcquiredRun>;
cancel_sync_run(input: RunTarget): Promise<{cancelRequested:boolean}>;
finish_sync_run(input: FinishInput): Promise<FinishResult>;
```

**Acquisition:** no caller-chosen provider, scope, credential or generation. `requestId` is solely admission correlation, not consent or provider authority. Use a canonical positive decimal string ≤20 digits within checked `u64`, monotonically increasing for this native process/library; treat it as opaque outside the owner/adapter. Native keeps a high-water mark plus the current/most recent terminal admission, not an unbounded identifier history. `read_sync_settings` adds optional `admissionWatermark:string` (default `"0"`); an owner initializing/reinitializing chooses the next ID above it. This read starts no traffic, exposes no ticket and cannot cancel another owner. Overflow fails closed with `invalid-request`.

Native binds the reservation to the originating trusted IPC caller and library. Same ID from that caller while acquiring coalesces the existing acquisition; while active it returns the same still-authoritative ticket, never starts a second cycle. A different ID during active admission returns `contention`. IDs at/below the watermark other than the retained active ID never create admission: terminal/stale IDs return `stale-session`, including after later records replace the retained terminal. New IDs above the watermark reserve once, advance it and validate eligibility. Restart invalidates all tickets and resets this process-local correlation state. Correlation is not accepted by provider transport or as a way to resolve a different caller's run.

On lost/malformed acquisition response, the owner retains the same ID: retry acquisition once, or use `cancel_sync_run({requestId})` then `finish_sync_run({requestId,terminal:'failed'})` without decoding a provider handle. Correlated cancellation also marks an acquisition still in progress; finish waits for that acquisition's bounded local work to settle and retires it without starting a cycle. Unknown/stale correlations cannot target another record; cancel returns false, finish returns stale. Once settled, the next **explicit** action uses a fresh ID. No automatic provider execution follows a recovery reply; a valid recovered active ticket is consumed only once by the original owner. Recovery IPC failure remains an actionable error; retry the same correlation, never release unresolved ownership into a second run.

Snapshot/recheck durable attempt/grant/destination ownership around bounded, **noninteractive** credential-presence access; inability to answer without prompting fails closed. No store guard spans credential I/O. Errors: existing `unapproved`, `inactive`, `unverified`, `verification-failed`, `credential-absent`, `secure-storage-*`, `reauthorization-required`, `stale-session`, `storage-error`, `invalid-request`, plus additive `runtime-unavailable` for unsupported native implementation or unmet applicable runtime composition gate. Failed/unverified native compatibility probes retain `verification-failed`/`unverified`; unavailable secure storage retains its specific code. M6 evidence status is not a command input or runtime gate. Acquisition performs no provider HTTP, probe or refresh.

**Cancel/finalize:** ticket authority is tied to native generation and durable grant/destination, invalid after restart. Both target forms resolve only the originating caller's current/retained admission; they grant no new authority. Cancel marks intent without waiting for network work and does not release admission; unknown/already-terminal ticket returns false. Finish is idempotent for a retained terminal ticket. Reconciled finish transactionally checks current active/verified/consented ownership and uncancelled ticket, writes the native timestamp and makes the ticket terminal. A cancelled ticket finishes cancelled, invalid ownership finishes stale; neither writes success. Failures are fixed `invalid-request`, `storage-error` or `stale-session`, never raw text. Retain at most the current/most recent terminal ticket per library.

**Storage-failure retirement:** completion is attempted only after provider/capture work settles. Use the existing finite SQLite busy timeout; do not time out an independently continuing SQLite worker and release admission. Await the actual local commit/rollback result: only confirmed commit is reconciled success. On transaction failure/timeout, rollback and drop the transaction/guard before terminally marking the in-memory ticket failed, recording its fixed `storage-error` result and releasing native active admission. Repeated finish returns that same error, never retries the timestamp write. This retirement requires no successful database write. App likewise releases only after settlement; a later explicit run reads/reconciles anew.

The terminal transaction orders cancel versus completion: cancellation winning before it forbids success; cancellation after already-terminal completion returns false. App sets cancellation intent synchronously, checkpoints before dispatching finish, and orders any pending native cancellation before finish. Never render “cancelled” while finalization is unresolved. A provider-waiting cancelled run cannot submit reconciled finish. Native revocation also invalidates tickets. The ticket is a stale-completion guard, not independent proof of remote convergence: only the reached engine result permits reconciled finish. Completion persistence failure yields error and no success claim.

**Existing IPC, additive extensions:**

- `read_sync_settings` retains its fields, adding optional `consent` and `lastSuccess`; absent means no foreground publication approval/no completion. Consent shape is `null | {destination:string; disclosureVersion:1; categories:DisclosureCategories}`; completion is `JournalSuccess | null` filtered to the current grant and destination.
- Connect input adds optional `consent:{destination:string; disclosureVersion:1; categories:DisclosureCategories}`. Exact category tuple: `['library-metadata','highlights-and-notes','per-device-progress','referenced-epub-files']`. Native validates exact disclosure and canonical destination equality. Omission preserves old setup compatibility but cannot enable foreground publication. Errors use `unapproved`, `invalid-destination`, `invalid-request`.
- Reauthorization keeps destination-bound consent only if it already exists and destination/categories are unchanged; successful credential replacement always creates a new configuration identity with no inherited completion. **Legacy initial opt-in uses explicit disconnect followed by fresh connect carrying the disclosed consent**, even for the same destination; no consent field is added to reauthorization. Reauthorization alone cannot establish missing consent. Destination change uses the same fresh-consent path. Existing connect/reauthorize/disconnect/authorization-cancel successful shapes remain unchanged; their failures use the existing fixed taxonomy.
- Journal-store commands (`read_sync_snapshot`, `commit_sync_snapshot` and other sync-store commands) retain successful shapes; raw string failures become typed `SyncError`: `storage-error` for database failures, `invalid-request` for malformed/oversized input. Boolean CAS false remains contention. No progress IPC.
- Provider text/binary commands preserve allowlists/bounds and resolve current native grant before dispatch, rechecking after awaits before returning usable results. Add fixed `offline` only for classified connection failures, and `journal-contention` for exhausted engine CAS attempts, distinct from settings contention. Unknown failure remains generic error, not guessed offline/conflict.

Every native rejection is `{code:SyncErrorCode, message:string}` with a fixed per-code message ≤256 characters. Runtime-decode successful shapes as well as errors; `invoke<T>` alone is not validation. Unknown code/shape fails closed with a fixed generic failure. Render by code from a fixed dictionary, never arbitrary returned text. IDs above are unrelated to native credential addresses. Session numbers retain safe-integer validation; durable revisions never become lossy JS numbers. Keep 8 MiB transport journal, 12 MiB stored document, 50 MiB EPUB and existing destination bounds.

**Application contracts (no IPC for progress):**

```ts
type SyncDisplayState = 'disabled' | 'authorizing' | 'idle' | 'pending'
  | 'synchronizing' | 'offline' | 'needs authorization' | 'conflict' | 'error';
interface CaptureProgress {
  batches:number; captured:number; pending:boolean; cancelRequested:boolean;
}
type ContentOutcome =
  | {status:'not-checked'}
  | {status:'prepared' | 'incomplete'; verifiedObjects:number;
      scope:'new-references-only'};
interface ForegroundOutcome {
  terminal:'reconciled' | 'deferred' | 'cancelled' | 'failed' | 'stale';
  journal:'not-attempted' | 'converged' | 'incomplete';
  content:ContentOutcome;
  application:'not-applied';
  progress:CaptureProgress;
  reason:SyncErrorCode | 'capture-budget' | 'foreground-cancelled' | null;
  lastSuccess:JournalSuccess | null;
}
interface CycleControl {
  checkpoint():void; // throws private cancellation sentinel, not UI text
  onCapture(progress:{batches:number; captured:number; pending:boolean}):void;
}
interface ForegroundSession {
  start():Promise<ForegroundOutcome>; // duplicate calls coalesce same promise
  cancel():void; // synchronous intent; owner handles native cancellation errors
  dispose():Promise<void>; // invalidate observers, cancel, await settlement
}
```

Inject acquire/cancel/finish ports and the cycle factory; expose immutable state snapshots through explicit subscribe/unsubscribe, not globals. Extend existing `run(control?:CycleControl)`, `synchronize(control?:CycleControl)` and `beforePublish(remote:Journal, merged:Journal, control?:CycleControl)` with optional control for legacy callers; reached native composition always supplies it. Preserve `SyncCycle` discriminants and engine result, adding progress/preparation details. Cancellation checkpoints also cover each publication operation; report aggregate verified count, not IDs/personal text. Zero newly required objects is vacuous preparation, not verification of the full library.

**State mapping:** unavailable host/runtime, missing disclosure/preparation → disabled with reason; authorization underway → authorizing; missing/rejected credential → needs authorization; admitted/cancelling → synchronizing with cancel-pending detail; deferred/known uncaptured work → pending; classified unreachable provider → offline; journal contention or reported causal conflict → conflict without resolution; other/unknown failure → error; otherwise eligible → idle. Retained inactive, unverified and failed setups are disabled with distinct reasons, never “connected.” Cancellation adds cancelled detail to pending/idle, not a tenth state. Show prior valid success only as historical. Label it “journal synchronized; book files and reading state not verified,” with destination and current configuration scope.

### 5.2 Data model changes

```text
sync_provider (native internal schema)
+ attempt_revision INTEGER NOT NULL DEFAULT 0 (checked increment)
+ grant_id TEXT NULL (native-only actual credential ownership)
+ configuration_id TEXT NULL (separate opaque public scope)
+ consent_version INTEGER NULL (only 1 accepted)
+ consent_destination TEXT NULL (canonical, equal to row destination)
+ consent_categories TEXT NULL (bounded canonical category tuple)
+ journal_completed_at TEXT NULL (native UTC timestamp for this grant/destination)
~ lifecycle CAS: exact row comparison -> kind + attempt_revision ownership
~ credential address: provider-wide entry -> provider + unique grant entry

+ sync_retired_credential (native-only cleanup bookkeeping)
  credential_id TEXT PRIMARY KEY (opaque internal address)
  kind TEXT NOT NULL (dropbox | webdav)
```

The two `~` changes are **breaking internal contracts** for native stores/test seams, not a new public transport version. Notify lifecycle, foreground, adapter and fixture owners. Keep provider-wide secret access only for legacy retirement, never as request fallback.

Migration uses the existing native versioned, transactional/idempotent mechanism; `CREATE TABLE IF NOT EXISTS` alone cannot add columns. Backfill revisions only; preserve provider row/destination/verification/active flags, journal/outbox and all reader data. Old M2 rows have no new disclosure, grant identity or completion and cannot publish after upgrade. Establish initial disclosure only through the fresh-consented-connect path above; reauthorization may replace a grant but never invent missing consent. Do not auto-copy credentials/approve on startup or infer consent from `approved_at`, credential replacement or equal destination. Retire legacy credentials only during explicit lifecycle action; report deletion failure. No success backfill, no book/journal rewrite, no downtime beyond the local schema transaction. Automatic downgrade is unsupported because older binaries have unsafe provider-wide ownership rules; do not silently lower schema version.

**Setup ownership:** transactionally reserve fresh attempt revision before external work. Every activation, failure write and compensation expects that revision. Disconnect/revoke increments it even when visible row fields are identical, revokes grant/consent/completion and invalidates native generation. Compensation can restore an old configuration only while it still owns the attempt; restoration advances revision and never revives a revoked grant.

**Actual keyring isolation:** each attempt allocates a never-reused native credential address. Carry that address into the backend thread for store/delete; a row CAS around a shared provider account is insufficient. Publish the grant pointer only after credential write succeeds and activation CAS wins. Cleanup deletes only the attempt/retired entry, never “the current provider key.” A timed-out thread may later create an orphan **old** entry but cannot overwrite/delete the replacement or activate a row. Record unresolved/retired addresses durably before losing their owning pointer; uncertain deletion stays reported, not claimed complete. Bound unresolved cleanup to 32 entries per library: refuse further setup with fixed `secure-storage-error` at capacity rather than evict an unresolved entry. Never drop bookkeeping on an apparent delete while an earlier timed-out mutation could still finish. Identified retired cleanup may retry without provider traffic, never reactivate. Do not expose addresses to frontend.

Reserve cleanup bookkeeping durably **before launching** a fallible credential mutation; if that SQLite transaction times out/fails, launch no keyring mutation. Only remove the reservation after activation safely owns the entry, or after all earlier mutations of that retired address are known settled and deletion succeeds. A backend timeout is not settlement: keep the reservation and perform final cleanup after a native completion signal; if settlement cannot be established, retain the entry rather than claiming cleanup. No SQLite timeout rollback is treated as rollback of a keyring thread.

**Dropbox cache:** refresh continuations carry actual grant identity. Success inserts only into that still-current grant slot; failure clears only that slot. Retirement invalidates A before B is installed. Check-and-mutate atomically in the short cache critical section; no network await under its lock. Keep HTTP generation checks as well: rejecting an old response alone cannot undo a cache mutation.

### 5.3 Events / Messages (if applicable)

No new global event bus, polling or background sync. Owner progress/status snapshots carry an internal run token; App consumes only the current token. Invalidate/unsubscribe before teardown/replacement; ignore stale settings reads as well as run callbacks. Reopened views read the current snapshot.

Native invalidation remains authoritative without frontend notification. Capture acknowledgement stays sequence-specific and atomic with journal revision; completion never acknowledges an outbox entry.

---

## 6. Edge Cases, Spec Impact & Help Impact

<!-- OWNER: sp-architect for all three subsections (§6.1, §6.2, §6.3).
     sp-qa MUST cover §6.1 with tests in §7.1/§7.2 but MUST NOT modify §6.2 or §6.3.
     §6.2 is conditional — see spec-impact-trigger.md for inclusion rules.
     §6.3 is conditional — see help-impact-trigger.md for inclusion rules. -->

### 6.1 Edge Cases

States use parent vocabulary and repository components, not fictitious canon IDs; existing canon-gap acceptance remains advisory.

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | No provider / empty library or journal | Disabled without setup; eligible empty journal can converge without upload. No full-library content/application claim. |
| EC-02 | Preview / unavailable runtime, secure storage or native compatibility probe | Disabled with the specific fixed reason; preview makes zero sync IPC calls; unavailable native path makes zero provider requests. Test eligibility independently of M6 evidence tier. |
| EC-03 | Retained inactive, unverified or failed row | Distinct disabled reasons, never “connected”; opening settings cannot activate it. |
| EC-04 | Missing credential / old row lacks disclosure consent | Needs authorization for credential failure; disabled for missing consent until explicit disconnect/fresh connect with disclosure. Reauthorization cannot infer it. No startup prompt, refresh or upload; staged work survives. |
| EC-05 | Double start, reader open or panel close during run | Same promise/admission, no duplicate capture; owner survives view changes. Close returns focus, reader has no sync UI. |
| EC-06 | 300 snapshots / continuing concurrent edits | Multiple 128-sized batches with progress; stop at eight if pending, deferred without provider I/O or exhaustive count. |
| EC-07 | Capture storage failure / local CAS contention | Preserve exact sequence acknowledgements; fixed error or bounded retry. No IndexedDB fallback or lost staged edits. |
| EC-08 | Cancel while acquisition is unresolved | Set intent immediately; late acquired ticket is cancelled/finalized, not executed. Keep admission until settlement. |
| EC-09 | Cancel during capture, object transfer or journal CAS | In-flight operation settles, next checkpoint stops new work. No success write, rollback claim or premature release; retry reads/reconciles. |
| EC-10 | Timeout after provider may have committed | Fixed error, offline only if classified; never unconditional replay/overwrite. Local changes retained. |
| EC-11 | No-upload reconcile / edits after captured snapshot | Completion can advance for reconciled snapshot only; new edits stay pending, content not globally verified, application not applied. |
| EC-12 | Preparation fails / existing competing object corrupt or missing | No journal publication; no overwrite. Partial verified count is scoped, not general content success. |
| EC-13 | WebDAV setup paused; disconnect writes same visible row values | Attempt revision differs, activation fails; cleanup cannot target a replacement entry. |
| EC-14 | Failed reauthorization compensation resumes after revoke | Revision CAS fails; cannot restore old active state, consent, completion or credential pointer. |
| EC-15 | Timed-out keyring write finishes after replacement | Actual backend target is old unique entry; replacement unchanged. Orphan cleanup tracked; no false deletion claim. |
| EC-16 | Timed-out delete finishes after replacement | Deletes only old grant address, never replacement credential; cleanup failure never restores authority. |
| EC-17 | Late Dropbox refresh success or failure under A after B | Atomic grant-bound insert/clear cannot mutate B; old request also fails post-I/O authority check. |
| EC-18 | Old result/progress/settings read/finalize after switch | App token and native scope reject stale work; no success or timestamp attributed to replacement. |
| EC-19 | Cancellation races terminal transaction / duplicate finish | Cancellation winning prohibits success; already-terminal completion is not relabelled cancelled. Duplicate finish never advances time. |
| EC-20 | Success persistence fails / crash before finalization | Rollback/drop transaction, terminally fail ticket and release native admission without success; next explicit action reacquires/reconciles. No late SQLite worker can stamp success. Restart does not resume a ticket or upload. |
| EC-21 | Same path, different Dropbox account/WebDAV credentials | New grant/configuration identity, null completion until its own reconcile. Destination equality is not account identity. |
| EC-22 | Switch declined / confirmed setup fails | Decline preserves former setup without new traffic; confirmed failed switch stays inactive/failed, local data retained. |
| EC-23 | Unknown code/shape, raw SQL/provider error | Fixed generic error, no raw strings in DOM/logs/browser persistence. Never use authorization-cancel “nothing changed” text. |
| EC-24 | Advisory catalog or explicit conflict review already open | Preserve selection/review; no automatic projection, download, eviction, removal or resume action. |
| EC-25 | Native consent revoked during run | Later dispatch/finalization checks durable ownership and fails stale; local rows remain. UI cannot restore approval. |
| EC-26 | Offline/error/cancelling while reading or using keyboard | Reader stays usable; library labelled status/focus/scoped announcement remains independent of book-opening busy flag. |
| EC-27 | Acquisition reply lost/malformed after native reservation | Same caller correlation retries the same acquisition once or cancels/finishes it; no guessed handle, duplicate cycle or permanent ticket wedge. Terminal/older IDs cannot replay admission. |
| EC-28 | SQLite timeout before keyring mutation / keyring timeout after dispatch | First case launches no mutation; second retains durable address reservation until actual settlement and safe deletion. Neither can damage a replacement grant. |

### 6.2 Spec Impact — canon gap

The trigger fires: manual foreground behavior, native acquisition/finalization, disclosure consent and journal-scoped status/completion change observable behavior/contracts. `docs/canon` and spec slices are absent; there is no legal domain/anchor/verbatim quotation, so no `spec-deltas` entries are fabricated. Canon bootstrap must capture those claims and fail-closed platform gating/lifecycle ownership. Validator execution returned **exit 2, NOT VALIDATED: PyYAML unavailable**; absent canon is independently confirmed. The orchestrator must append this gap to §8; this pass intentionally changes only §§4–6.

Help Impact was evaluated immediately afterward: no existing user-facing help/onboarding/FAQ/tutorial/release-notes page documents the new foreground workflow; fallback `docs/help/` is absent. §6.3 is omitted. Engineering documentation updates required by FR-36 remain implementation work, not invented help-page deltas.

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

<!-- OWNER: sp-qa. Which units need new tests? What behaviour must be covered? -->

Use Vitest for pure TypeScript/adapter units, colocated Rust tests for native units, and `node --test` tooling checks for documentation/evidence policy. Component DOM, keyboard and focus assertions belong in Playwright, not a nonexistent Svelte DOM unit harness. U/I identifiers below are coverage groups, **not required individual test functions**; parameterize shared fixtures and reuse existing suites. The 81 PM acceptance rows remain intact.

All asynchronous schedules use explicit barriers/deferred ports, synthetic grants and tokens, an injected clock and scripted storage/provider responses; no sleeps, real keyring, accounts or live network. Check authority both before dispatch and after awaits.

- [ ] `foreground-session.ts` — **U01** (FR-01/02/13/20/21/22/24/26): duplicate `start()` returns the same promise with one acquisition/cycle; unsubscribing/reopening views preserves its snapshot. Hold admission through a paused operation and teardown, invalidate observers before disposal, ignore old run/settings callbacks after replacement, and release after settlement. Rejected acquisition/cycle must not create a second sequence or alter reader/catalog state; changing book-busy input cannot alter run eligibility.
- [ ] `foreground-session.ts` — **U02** (FR-07/08): cancel synchronously while acquisition, capture, object operation, CAS or finish dispatch is barrier-paused; on resumption cancel a late-acquired ticket without executing the cycle, await native cancellation before finish, and launch no subsequent stage. Authorization cancellation is separate. Native cancel failure maps to fixed error, never a premature cancelled/success outcome; admission remains held while work is unresolved.
- [ ] `coordinator.ts` — **U03** (FR-03–FR-06): 300 snapshots produce captures of 128, 128 and 44 with cumulative progress 128/256/300; no provider call until `pending:false`. Continuing edits yield exactly eight batches, at most 1024 captured, `pending:true`, deferral and zero provider calls. Empty capture exits; failed capture/bounded local contention retains uncaptured work and never advances acknowledgements beyond the captured sequence.
- [ ] `engine.ts` — **U04** (FR-08/10/11): reconcile a no-upload journal and a remotely committed write whose reply failed; retry starts with read/merge, preserves stable operation IDs and uses conditional writes only. Four CAS conflicts terminate with `journal-contention`, not settings contention; cancellation after each await stops the next stage. Convergence does not imply full content verification or application, and edits after the snapshot remain pending.
- [ ] `publications.ts` — **U05** (FR-09/10/19): newly live references are verified before journal CAS, with verified count scoped to `new-references-only`; no new references is vacuous preparation. Missing/corrupt competing objects, invalid identity/rights or a failed transfer prohibit journal write/overwrite and retain staged work; cancellation between object operations prevents the next operation.
- [ ] `foreground-status.ts` — **U06** (FR-14/15/21/23/25/32): table-map every §5.1 eligibility/outcome to exactly one of nine states; absent setup, retained inactive, unverified, verification-failed, missing credential, missing consent/preparation, unavailable secure storage/runtime and eligible active configurations have distinct specified reasons. Unknown outcome maps to error. Runtime readiness false remains disabled even with a verified row; no book-busy flag, timer or automatic-start side effect.
- [ ] `foreground-status.ts` — **U07** (FR-10/11/16–FR-19): fixed dictionary reasons are one actionable sentence; valid historical completion includes current configuration, destination and journal-only scope, while replacement-scope completion is suppressed. Failure/deferral/cancellation/staleness cannot manufacture a completion. Separate outcome labels always retain `application:'not-applied'`; local-retention copy never promises concurrent edits unchanged, all remote content verified or authorization-cancel “nothing changed.” Inject raw SQL, HTML, private-path, note, keyring and token sentinels and assert none survives formatting.
- [ ] `provider-session.ts`, `native-repository.ts`, `native-http.ts` — **U08** (FR-12/17/35): decode §5.1 success/error unions at runtime, preserving exact valid contracts and CAS false. Reject null/missing/wrong types, unknown discriminants/codes, unsafe session integers, empty/non-ASCII/129-character IDs and overlong timestamps/messages; accept valid boundary IDs of 1/128 ASCII characters and fixed messages of at most 256 characters. Arbitrary rejection strings or malicious returned messages become fixed generic failures, not trusted UI text. Progress never invokes IPC.
- [ ] `native-coordinator.ts` — **U09** (FR-09/12/23/25/29): construction is inert and the reached cycle composes mandatory preparation with the acquired native session, never settings-derived credentials/scope. Missing preparation, invalid/stale session or absent consent prevents provider calls. Preview invokes zero synchronization commands, including settings/acquisition; native acquisition invokes no capture, OAuth, refresh or HTTP.
- [ ] `sync_foreground.rs` — **U10** (FR-02/11/12/13/26/35): eligible acquisition reserves one bounded ticket; unrelated duplicate acquisition is contention. Valid reconcile checks uncancelled grant/destination authority and persists clock time; duplicate retained finish returns the original time. Cancel-before-finish forbids success; finish-before-cancel returns false without relabelling completion. Unknown/terminal cancellation is false; malformed finish and restart-invalid/stale tickets fail safely. Inject transaction failure and assert rollback of the timestamp, terminal failure and release of admission.
- [ ] `sync_provider.rs` — **U11** (FR-27–FR-30/32/34): exact disclosure version 1/category tuple and canonical destination equality record approval; wrong version, missing/extra/reordered categories or mismatched destination cannot enable publication. Disconnect/revoke increments attempt revision even with identical visible fields, clears authority/completion and targets only retired credentials, preserving local rows. Valid current setup activates; stale activation, failure write and compensation CAS cannot restore revoked authority. Checked revision overflow fails safely rather than wrapping.
- [ ] `sync_secret.rs` — **U12** (FR-27/30): successful current attempt stores to its unique backend address before activation; late timed-out store/delete touches only its retired address, not the replacement. Track uncertain mutation/cleanup durably and never claim deletion while a prior mutation may still finish. At 32 unresolved entries the next setup returns fixed `secure-storage-error` without dropping an entry; cleanup retry never reactivates or initiates HTTP.
- [ ] `sync_auth.rs`, `sync_http.rs` — **U13** (FR-13/31): valid current-grant refresh populates/clears only that grant's cache as appropriate. Barrier-release A's refresh success/failure after B is installed; atomic check-and-mutate leaves B unchanged and old requests fail authority recheck. Stale input rejects before credential load; no lock is held during refresh/network await.
- [ ] `sync_provider_schema.sql`, `sync_provider.rs`, `sync_store.rs` — **U14** (FR-06/27/32/33/34/35): transactional migration from M2 preserves provider flags/destination, local rows and staged sequences, backfills revision only, and leaves grant/disclosure/completion absent. Repeat migration is idempotent; injected failure rolls back, downgrade is not silently allowed, and no legacy credential fallback or automatic approval is introduced. Storage/size/parse failures yield fixed typed errors, never raw SQL.
- [ ] `docs/sync.md` and affected architecture/development notes — **U15** (FR-36): tooling assertions/review checklist find session ownership, nine states, inert acquisition, cooperative cancellation, scoped completion, consent/switch and M4/M6 exclusions. A stale “session absent” statement or unsupported installed/live claim fails the checklist; assess the implementation change set, not just this spec's prose.
- [ ] `evidence register` — **U16** (FR-37): valid M3 records require a reached path, allowed landed/product-wiring tier and `provider: n/a`; synthetic M3 rows claiming native smoke, live provider or verified release fail the M3 policy assertion. Run the existing evidence validator separately; schema validity alone is not proof of truthful tier classification.

### 7.2 Integration tests

<!-- OWNER: sp-qa. -->

- [ ] `acquire_sync_session` — **I01** (EC-01–EC-04/08): with fake noninteractive SecretStore and persisted eligible configuration, return exactly `AcquiredRun` with current scope/non-secret provider and filtered completion; zero prompt, refresh, capture or HTTP. Parameterize every §5.1 eligibility failure and credential-presence timeout, asserting fixed bounded errors and no ticket/session publication. Barrier-change grant/destination during credential access: authority recheck rejects late acquisition, while app cancellation of a valid late ticket never executes a cycle. Duplicate acquisition is contention; no store guard spans credential I/O.
- [ ] `cancel_sync_run`, `finish_sync_run` — **I02** (EC-09/18/19/25): with a real temporary SQLite provider store and scripted cycle, test valid cancel/finish shapes, malformed IDs/terminals, unknown/already-terminal cancel false, stale/restart-invalid tickets and all four requested terminals. Order cancel and finish transaction both ways: cancel wins with no success, or committed completion wins and cancel returns false. Repeat retained finish at a later clock value: same timestamp. Revoke/disconnect between engine completion and finish: stale, no timestamp.
- [ ] `finish_sync_run` completion persistence — **I03** (EC-11/19/20/21): no-upload and upload reconciliations persist only the current grant/destination time, never acknowledge another outbox row, and retain later edits. Inject disk/transaction failure before commit: fixed `storage-error`, no partial completion and UI error, not success. Restore storage and perform a **successful explicit retry**: read/reconcile before any conditional write, then persist exactly one new valid completion; no automatic retry traffic. Also lose a finish reply after commit and repeat finish to prove idempotent original completion.
- [ ] `foreground-session.ts` ↔ `sync_foreground.rs` admission recovery — **I04** (EC-27): lose acquisition response after native reservation, return a malformed acquisition success, and simulate cancellation without a known run ID. Retry acquisition or cancel/finish by the same caller-known admission correlation. Assert no guessed scope/ticket, no provider traffic from recovery, no duplicate admission and no replay after terminal settlement.
- [ ] `read_sync_settings`, connect/reauthorize/disconnect/authorization-cancel IPC — **I05** (EC-03/04/18/21/22/25/28): preserve existing successful shapes and decode additive consent/completion; old fields absent means no publication approval/success. Connect with exact disclosure succeeds; malformed disclosure/destination rejects. Reauthorize same destination produces fresh identity/null completion; switch decline preserves old setup, while confirmed failed connect stays inactive/failed. Each lifecycle point includes fake verification/keyring/storage failure or timeout with fixed error and no local-data mutation. A late mutation cannot affect the replacement grant. Authorization cancel cannot cancel a foreground run. A legacy configuration stays disabled until explicit disconnect and fresh consented connect.
- [ ] `sync_provider.rs` lifecycle ↔ native store — **I06** (EC-13/14/25): barrier-pause WebDAV verification on an inactive/unverified row, disconnect with identical visible values, then resume; durable attempt revision defeats activation. Repeat for failed reauthorization compensation after revoke, and after replacement B. No activation, completion/consent restoration, overwrite or deletion of B; successful current-attempt setup remains possible. Exercise both stale success and failure/cleanup continuations, comparing all local book/state/highlight/note rows before/after.
- [ ] `sync_secret.rs` ↔ grant-owned backend — **I07** (EC-15/16): fake actual backend threads pause A store/delete past reported timeout, install B, release A; B's actual credential bytes and pointer survive, not merely its provider row. Restart cleanup bookkeeping before retry: unresolved old address remains tracked, uncertainty is reported, successful safe retirement touches only A. Capacity and deletion failure preserve bookkeeping and inactive authority, with zero provider calls.
- [ ] `sync_auth.rs` ↔ `sync_http.rs` text/binary provider commands — **I08** (EC-10/17/18/25): for both transports, valid current grant resolves approved destination and returns unchanged bounded success shapes; A's late refresh success/failure after disconnect/reauthorize B cannot seed/clear B, and A's post-I/O result is stale. Invalid lease/generation, destination, input bounds, authorization rejection, classified connection failure and unknown timeout yield fixed taxonomy/no usable response. Test before/after credential and network awaits. Preserve allowlists, TLS-only/no-redirect policy and 10s connect/60s total builder bounds; do not weaken production TLS for fixtures.
- [ ] `sync_store.rs` journal IPC ↔ `PersistentJournalRepository` — **I09** (EC-06/07/20): exercise every registered sync-store command through its existing adapter/handler success contract, including `read_sync_snapshot`/`commit_sync_snapshot` and CAS false. Stage 300 mutations and an edit after capture: acknowledgement and journal revision commit atomically for exact captured sequence only. Inject capture/commit disk failure, contention, malformed input, 8 MiB transport/12 MiB stored-document boundaries and over-limit values; fixed `invalid-request`/`storage-error`, no lost mutation, no IndexedDB fallback.
- [ ] `nativeSyncCoordinator` ↔ `SyncCoordinator`/`SyncEngine`/`PublicationTransfer` — **I10** (EC-01/06/09–EC-12): script 300 captures, eight-batch continuing edits, empty/no-upload reconcile, successful newly referenced object preparation, corrupt/missing competing object, cancellation at every awaited stage, four remote CAS conflicts and response loss after remote commit. Assert progress/counts, zero provider I/O while pending, preparation before conditional journal write, no overwrite of immutable objects and retry read/merge before CAS. At 50 MiB EPUB bound and one byte over retain existing validation. Transport tests use injected sender responses; plain-HTTP fixtures do not establish production HTTPS success.
- [ ] `native persistence` ↔ restart/teardown — **I11** (EC-04/07/11/20/21): reopen the same temporary database at barriers after capture commit, remote commit before finish, and native completion commit before response; preserve local data and all uncaptured/unacknowledged sequences. Old tickets invalidate, scoped committed history alone survives; restart emits zero provider calls until explicit start, which reconciles remote state without duplicate operations. Transactional upgrade from M2 preserves inactive/verified flags and data but grants no new consent or legacy credential fallback. Replacing an account at the same path never inherits completion.
- [ ] `App.svelte` ↔ foreground owner/settings/status — **I12** (EC-05/08/18/26): Playwright with strict native mocks pauses a multi-batch run, duplicates start, opens a book, returns, closes/reopens settings and then disposes App. Same owner/run/progress survives views; reader usable without sync UI, book-busy independent, no implicit cancellation on panel close. Error/late result/settings responses cannot update a replacement observer; teardown cancels and holds admission through settlement. Unknown/mock commands throw; update settings and catalog fixtures together, retaining regressions that removed caller-authorized transports remain rejected.
- [ ] `SyncStatus.svelte`, `SyncSettings.svelte` — **I13** (EC-02/03/11/19/23/26): Chromium/WebKit matrix renders all nine states, retained inactive row, every disabled reason, historical/current-scope time and three outcomes. Include storage/provider/raw-string/malformed-success errors with sentinel tokens, headers, keyring IDs, private paths, HTML and note text: zero matches in status snapshots, errors, diagnostic logs, DOM and browser persistence (only NFR-01's explicit payload/setup exceptions excluded). Unknown failures are error, not guessed offline/conflict. All controls named, keyboard focus enters/returns with visible focus/no trap, each mounted status change updates scoped `role="status"`. Cancelling stays pending until finalization resolves; failure/offline never blocks reading.
- [ ] `App.svelte` lifecycle/consent ↔ shipped catalog review — **I14** (EC-02/04/22/24/25): browser preview makes zero sync IPC calls at startup, panel/book opening or attempted action; native startup/acquisition/view changes cause zero provider traffic. Explicit native action alone can sync after recorded exact destination/category consent and capability/verification gates; mock-enabled paths do not count as release evidence. Decline switch sends nothing; missing/forged consent, unsupported platform, absent preparation and native revocation fail closed; cleanup never rewrites local data. Existing advisory catalog, selected book and open conflict review survive success/error unchanged, with zero new M4 materialization/download/eviction/removal/resume calls.

**NFR verification and consistency audit**

| Target | Verification approach |
|--------|-----------------------|
| NFR-01 | U07/U08, I08/I13 sentinel redaction and fixed per-code messages; zero prohibited matches across the enumerated surfaces, applying only the stated payload exceptions. |
| NFR-02 | U01/U02 and I01/I12 barriers prove single-flight and responsive reader/panel interaction during at least two 128-snapshot batches; review every changed guard scope for zero locks across awaits/credential/network calls. |
| NFR-03 | U03/U04/U05/U08 and I08–I10 verify eight batches ×128, four CAS attempts, checkpoints and unchanged 8/12/50 MiB bounds at/beyond limits; review loops for finite exits. No numeric cancellation SLA invented. |
| NFR-04 | U10–U14 and I02/I03/I06/I07/I09/I11 compare durable sequences, local rows and scoped completion across every injected failure/restart; zero false acknowledgements or timestamp advancement. |
| NFR-05 | I12/I13 browser keyboard/name/focus/live-region assertions for every control/status transition. Device screen-reader proof remains M6, not inferred from browser tests. |
| NFR-06 | U06/U07 exhaustively map taxonomy/outcomes; I13 asserts exactly one displayed state and no success without destination/configuration/journal scope. Prior valid completion may remain historical after failure, never current-run success. |
| NFR-07 | Import-boundary tooling/review over the two pure modules; one-responsibility review, aggregate complexity ≤500 per changed handwritten source file using an available consistent analyzer (report unavailable measurement), changed Rust files pass rustfmt. Baseline whole-tree format debt is not new-file compliance. |
| NFR-08 | U09, I01/I11/I14 zero request counters on construction/startup/restart/acquisition/view changes; dependency/diff review finds zero analytics additions or background traffic initiators. |
| NFR-09 | U15/U16 plus existing evidence validator exit 0 and manual reached-path/claim review; 100% of M3 rows allowed tier with `provider: n/a`, zero verified-release claims. |

Coverage audit: U01–U16 cover FR-01–FR-37 (documentation/evidence FRs use tooling policy checks); all 37 have at least two acceptance rows. EC mapping: 01→I01/I10; 02→I01/I13/I14; 03→I01/I05/I13; 04→I01/I05/I11/I14; 05→I12; 06→I09/I10; 07→I09/I11; 08→I01/I12; 09→I02/I10; 10→I08/I10; 11→I03/I10/I13; 12→I10; 13/14→I06; 15/16→I07; 17→I08; 18→I02/I05/I08/I12; 19→I02/I03/I13; 20→I03/I09/I11; 21→I03/I05/I11; 22→I05/I14; 23→I13; 24→I14; 25→I02/I05/I06/I08/I14; 26→I12/I13; 27→I04; 28→I05. All new commands and changed lifecycle/store/text/binary IPC families in §5.1 have success/error integration scenarios; no tests target §6.2 canon deltas. M4 remains unreachable and M6 evidence remains separate.

### 7.3 Acceptance tests

<!-- OWNER: sp-pm (initial draft), sp-qa (enrichment).
     Map each FR to at least one acceptance test.
     "Existing tests affected" lists tests that must break or be updated
     because the FR changes existing behaviour. Leave blank for net-new behaviour.

     UI-visible FRs: every FR that produces, modifies, or controls a user-visible
     surface (component, screen, state, motion, layout, copy that appears on
     screen) MUST have at least one acceptance test row whose Then clause asserts
     compliance with ${docs-root}/canon/ui-design-bible.md — e.g. "Then the empty
     state renders the EmptyState component in its `idle` variant per canon
     §components.EmptyState". Use canon vocabulary (component names, state IDs,
     token IDs) rather than generic prose. sp-qa enforces this in its
     UI-compliance coverage step. If the canon file is absent, sp-qa surfaces
     the canon-absent notice instead and tests fall back to feature-intrinsic
     assertions. -->

**CANON ABSENT** — no `${docs-root}/canon/ui-design-bible.md` exists at this revision (OQ-01). No canon compliance row can be traced. The UI-visible FRs are **FR-01, FR-14–FR-28**; their rows below use feature-intrinsic assertions against the named repository surfaces (`SyncSettings.svelte`, the library section of `src/App.svelte`, the panel-scoped `role="status"` region) and must be re-traced when the canon is established. Non-UI FRs (FR-02–FR-13, FR-29–FR-37) are asserted through the session, native and IPC contracts.

Acceptance rows are assertions, not a requirement for 81 distinct test functions. Reuse the U/I scenario matrices above, including the feature-intrinsic UI assertions for progress, cancellation and consent wherever they become visible; the absent-canon deferral applies to those surfaces too. “Resumes” after restart below means a later **explicit** action, never an automatic startup run.

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | A library with a verified configuration and a completed run | The operator opens a book and returns to the library | The library shows the same run outcome and no new run is created | `src/lib/sync/native-coordinator.test.ts` |
| FR-01 | A run started and the settings surface was closed | The operator reopens the surface | The same run and destination are reported | `e2e/sync-settings.spec.ts` |
| FR-02 | A foreground run is active | A duplicate start is requested | The duplicate is rejected or coalesced and exactly one capture and provider sequence is observed | `src/lib/sync/coordinator.test.ts` |
| FR-02 | A foreground run has settled | A new start is requested | A new run is admitted and proceeds | |
| FR-03 | 300 staged snapshots exist | The run starts | It captures in repeated bounded batches and reports progress after each batch | `src/lib/sync/persistent.test.ts` |
| FR-03 | Fewer snapshots exist than one batch allows | Capture runs | It stops when no pending snapshot remains and reports the captured count instead of continuing | |
| FR-04 | Capture reports pending work | A batch ends | The provider transport observes zero calls | `src/lib/sync/coordinator.test.ts` |
| FR-04 | Capture reports no remaining work | The drain ends | The run may proceed to provider I/O | |
| FR-05 | More snapshots exist than the per-action drain budget allows | The budget is exhausted | The run ends deferred with the captured count and a remaining-work indicator, without an exhaustive remaining count | |
| FR-05 | A deferred outcome is displayed | The status is read | It never displays a completed synchronization for that action | |
| FR-06 | A run ended deferred | A later explicit action starts | The remaining snapshots are captured without discarding or duplicating earlier acknowledgements | `src/lib/sync/persistent.test.ts` |
| FR-06 | A run ended deferred | The application restarts | Every uncaptured snapshot remains staged | |
| FR-07 | A run is capturing | Foreground cancellation is requested | The request is accepted at once and reflected as cancellation pending, and no new work starts after the next checkpoint | |
| FR-07 | A run is waiting on a provider reply | Foreground cancellation is requested | The request is accepted at once, and the run reports cancelled only after the reply settles, never success | |
| FR-07 | An authorization flow is pending and no foreground run exists | The authorization cancel is used | No foreground cancellation outcome is reported | `src-tauri/src/sync_provider.rs` cancel tests |
| FR-08 | A request may have committed before cancellation | The operator retries | The run re-reads and reconciles before any new conditional write and reports no rollback | |
| FR-08 | A cancelled write later appears at the provider | The next run reconciles | The committed operations are merged locally and not replayed blindly | `src/lib/sync/engine.test.ts` |
| FR-09 | The merged journal references a new publication | Preparation verifies the immutable object | The journal conditional write proceeds | `src/lib/sync/publications.test.ts` |
| FR-09 | Preparation fails to verify an object | The run reaches publication | No journal write occurs and staged work is retained | `src/lib/sync/coordinator.test.ts` |
| FR-10 | A reconcile completed and one new object was verified | The outcomes are reported | Journal convergence, content availability and reader-state application are three separate outcomes and reader state is not labelled applied | |
| FR-10 | The journal converged with no new objects | Content availability is reported | It is scoped to the objects this run verified and does not claim all remote content is available | |
| FR-11 | A reconcile converged with no upload | The run completes | The last-success time advances for that approved configuration identity and destination | |
| FR-11 | A run failed, deferred, was cancelled or completed stale | The status is displayed | The last-success time does not advance and no success is reported | |
| FR-11 | The provider was reauthorized and the replacement grant uses the same destination | The status is displayed | No last-success time is inherited from the previous grant | |
| FR-12 | A persisted approved, verified and active configuration with a stored credential exists after restart | Acquisition runs | A non-secret session is returned with no browser prompt and zero provider requests | `src-tauri/src/lib.rs` handler-list test |
| FR-12 | The persisted configuration is unverified, inactive or credential-absent | Acquisition runs | It returns the corresponding typed reason and no session | |
| FR-13 | A run holds generation N | Disconnect advances the generation | The run cannot report success or write status | |
| FR-13 | A request carries a stale generation | It reaches the native gate | It is rejected before any credential load or provider call | `src-tauri/src/sync_http.rs` stale-generation tests |
| FR-14 | The library is in each of disabled, authorizing, idle, pending, synchronizing, offline, needs authorization, conflict and error | The state changes | The surface displays exactly the corresponding state | `e2e/sync-settings.spec.ts` |
| FR-14 | A run ends with an unclassified failure | The status renders | It displays error and never idle or a success time | |
| FR-15 | A provider was disconnected and its row is retained | The library renders the provider state | The row is displayed as inactive or disconnected, never connected | `e2e/sync-settings.spec.ts` |
| FR-15 | The retained row is unverified or failed | The status renders | It is distinguishable from disabled, from inactive and from verified-active | |
| FR-16 | A journal reconcile completed at destination D for the current configuration | The status renders | The time is displayed with D and an explicit scope label naming the journal and configuration | |
| FR-16 | No journal reconcile has completed for the current configuration | The status renders | No success time is displayed | |
| FR-16 | The grant was replaced at the same destination | The status renders | No inherited success time is displayed for the replacement grant | |
| FR-17 | A provider rejection contains a path, token or HTML body | The reason is displayed | Only the fixed sanitized sentence appears | |
| FR-17 | A journal storage failure arrives as a raw string | The reason is displayed | The generic typed reason appears and the raw string never does | `src/lib/sync/provider-session.test.ts` |
| FR-18 | A failure, deferral, cancellation, disconnect or switch occurred | The status renders | It states that the local library, reading state and notes are retained | |
| FR-18 | A reader edits a note while a run is active | The status renders | It states that local data is retained and does not claim the edited note was unchanged | |
| FR-18 | A run converged the journal but did not verify all content | The status renders | No copy claims that all data is synchronized | |
| FR-19 | A run completes | The status renders | Three outcome rows are displayed and reader-state application reads as not applied | |
| FR-19 | Only journal convergence occurred | The status renders | Content availability and applied state are not shown as converged or applied | |
| FR-20 | A run is active | The operator opens a book | The reader contains no synchronization control or status and remains usable | `e2e/reader.spec.ts` |
| FR-20 | The library renders | The surfaces are inspected | Synchronization controls and status appear only in the library section | |
| FR-21 | A book import is busy | The library renders | The synchronization action's enabled state is unchanged by the book-opening busy flag | `e2e/sync-settings.spec.ts` |
| FR-21 | A synchronization run is active | The operator opens a book | Book opening is not blocked by the run's state | |
| FR-22 | A run is active | The settings surface is closed | The run continues and its state remains observable in the library | |
| FR-22 | The surface is closed | Focus and announcements are observed | Focus returns to the trigger and each state change is announced in the scoped live region | `e2e/sync-settings.spec.ts` |
| FR-23 | Secure storage is unavailable, or the configuration is unverified or inactive, or no credential is present, or consent is absent, or preparation is not composed | The action is rendered | It is disabled with the matching reason | |
| FR-23 | Every prerequisite holds | The action is rendered | It is enabled and reaches the application-owned session | |
| FR-24 | A run converges remote book metadata | The library renders | No book is inserted, downloaded, materialized or evicted and the advisory catalog is not modified | `e2e/catalog-conflict.spec.ts` |
| FR-24 | An explicit conflict review is open | A run completes | The shipped review stays open with its selection intact and the M4 actions remain disabled | |
| FR-24 | A run completes | The operator opens the shipped catalog review | The explicit review flow is still reachable and unchanged | |
| FR-25 | The application runs in browser preview | The library renders | The synchronization surface discloses native-only and zero synchronization commands are invoked | `e2e/sync-settings.spec.ts` |
| FR-25 | The provider is unreachable | A run is attempted | The status reports offline and the reader remains usable | |
| FR-26 | A run is active | Disconnect is confirmed | The run is cancelled or settled and its generation is invalidated | |
| FR-26 | Disconnect completed | A stale run completion arrives | It cannot report success or write status | |
| FR-27 | A run is active | Disconnect is confirmed | Books, reading states, highlights and notes are not modified | `src-tauri/src/lib.rs` disconnect-retention test |
| FR-27 | A switch completed | The local library is read | Local data is not modified and only the previous provider credential and active state were removed | |
| FR-27 | Consent is revoked natively | The cleanup completes | The credential and consent are removed and no local book, reading state, highlight or note is modified | |
| FR-28 | The operator selects a different provider or destination | The switch is presented | A confirmation discloses the new destination and the categories the next synchronization may send before approval | `e2e/sync-settings.spec.ts` |
| FR-28 | The confirmation is declined | The switch ends | The previous configuration remains and no object is written to the new destination | |
| FR-29 | Destination approval is not recorded | A run is attempted | The action is unavailable and zero journal writes reach that destination | |
| FR-29 | Destination approval is recorded | The user starts synchronization | Work proceeds within the disclosed categories and no other destination is written | |
| FR-30 | A WebDAV setup is paused during verification | Disconnect completes and the setup resumes | The provider remains disconnected and its credential absent | `src-tauri/src/sync_provider.rs` lifecycle tests |
| FR-30 | A reauthorization failed before a disconnect completed | The stale compensation resumes | It cannot restore the active state or overwrite the revoked row | |
| FR-31 | A Dropbox refresh started under grant A | Reauthorize installs grant B and A's refresh succeeds late | B's next request does not use A's token | `src-tauri/src/sync_auth.rs` cache tests |
| FR-31 | The same late refresh fails | The replacement grant is in use | Its cached token is not cleared | `src-tauri/src/sync_auth.rs` cache tests |
| FR-32 | A provider was disconnected | The application restarts | Synchronization stays disabled and no provider request occurs | |
| FR-32 | An application update is installed | The application launches | No synchronization is enabled or started implicitly | |
| FR-33 | Staged snapshots exist | The application restarts | The snapshots remain and are captured only by a later explicit action | `src/lib/sync/persistent.test.ts` |
| FR-33 | A run ended deferred | The application restarts and the run resumes | No acknowledgement is lost or duplicated | |
| FR-34 | Consent was recorded for destination D1 | The destination changes to D2 | Approval resets and the action stays disabled until D2 is approved | |
| FR-34 | Consent exists | The native record is read after restart | It carries the approved destination and disclosed categories | |
| FR-35 | A journal storage failure occurs | The native outcome crosses IPC | It carries a typed code and fixed message, not the storage string | |
| FR-35 | The frontend receives an unknown native code | The status renders | It displays the generic error and no unknown text | `src/lib/sync/provider-session.test.ts` |
| FR-35 | The application-owned session reports progress | Progress is observed | The progress stays in the application session and invokes no IPC command | |
| FR-36 | `docs/sync.md` and the affected notes are read at this revision | The synchronization sections are searched | Session ownership, states, acquisition, cancellation, consent and switch are documented, wired manual runtime is distinguished from verified production, and no absence claim remains | |
| FR-36 | Architecture or development notes reference M3 | They are read | They state the wired or landed tier and make no installed, live or production claim beyond observed evidence | |
| FR-37 | The evidence register is validated | `npm run check:evidence` runs | It exits 0 and every M3 row is `product-wiring` or `landed-component` with `provider: n/a` | `docs/evidence/register.json` |
| FR-37 | A candidate M3 row would claim native smoke or a live provider | The register is reviewed | No such `verified-release` row exists | |
| FR-01 | Run A or a settings read was paused before provider replacement | Its callback arrives after replacement and reopening the library | The current owner snapshot is unchanged and no A result is attributed to the replacement | |
| FR-03 | A capture batch fails after a prior batch committed | The failure settles | Progress retains the committed captured count, uncaptured snapshots remain durable and no provider request starts | `src/lib/sync/coordinator.test.ts` |
| FR-11 | Remote reconcile completed but completion storage failed | Storage recovers and the operator explicitly retries after safe admission recovery (OQ-20) | The first action reports error with no new success; retry reads/reconciles and then persists one current-scope completion without duplicate operations | |
| FR-12 | Native reserved a ticket but the acquisition response was lost | The operator later retries through the architect-defined recovery (OQ-21) | No guessed session or background traffic occurs and native admission is recoverable for the explicit retry | |
| FR-30 | A timed-out keyring write or delete belongs to retired attempt A | Replacement B activates and A's actual backend operation finishes late | Only A's unique address is affected, B's credential and authority survive, and uncertain A cleanup remains tracked rather than falsely claimed complete | |
| FR-31 | A Dropbox refresh belongs to the still-current grant | Refresh succeeds and a request follows | That grant's refreshed token is used without changing another grant slot | `src-tauri/src/sync_auth.rs` cache tests |
| FR-33 | A crash occurs after capture or possible remote commit but before finalization | The app restarts and the operator explicitly retries | Staged durable work survives, startup makes no provider request, and retry reconciles without duplicate operation IDs or sequence acknowledgements | `src/lib/sync/persistent.test.ts` |
| FR-34 | Consent has wrong version, categories or destination | Native validates the proposed connect disclosure | It rejects with the fixed typed reason and no publication approval or upload occurs | |
| FR-35 | An IPC success contains an unsafe session integer, overlong ID or malformed completion | The adapter decodes it | It fails closed with a fixed generic failure and uses no malformed session or raw returned text | `src/lib/sync/provider-session.test.ts` |
| FR-36 | A candidate engineering note still claims no session exists or claims live acceptance from mocks | The implementation documentation checklist is applied | The stale or unsupported claim fails review and must be corrected before milestone acceptance | |

---

## 8. Open Questions

<!-- All agents may append to this section. No agent removes another's entries.
     Mark resolved items with [RESOLVED] and the resolution, do not delete them. -->

- [ ] **OQ-01** — [ASSUMED] No `${docs-root}/canon/ui-design-bible.md` exists; §7.3 carries one canon-absent notice and uses feature-intrinsic assertions against `SyncSettings.svelte`, the library section and the scoped status region. Re-trace when the canon is established.
- [ ] **OQ-02** — [ASSUMED] No `${docs-root}/canon/product-vision.md` exists; alignment is assessed against parent specification §2 goals and non-goals and the repository product scope in `AGENTS.md`. No vision conflict identified: manual, opt-in, local-first sync with one provider is the approved baseline.
- [ ] **OQ-03** — [ASSUMED] The existing capture batch is 128 snapshots. The per-action batch count is a finite budget set by the architecture in §4/§5 rather than a product threshold; this spec requires only that the budget is finite, reported and tested.
- [ ] **OQ-04** — [ASSUMED] Foreground cancellation has no numeric SLA in this milestone because the parent requires owner-approved budgets. The specified semantics are immediate acceptance of the cancellation request, no new work after the next checkpoint and a cancelled outcome only after cooperative completion; an in-flight provider request may settle and is reconciled, never rolled back. Any timing budget is architecture-proposed and owner-approved.
- [ ] **OQ-05** — [ASSUMED] The last-success record is durable native state scoped by the approved provider configuration identity and destination; its table or store representation is architect-owned.
- [ ] **OQ-06** — [ASSUMED] The last-success label reads as a journal-only scope ("journal synchronized; book files and reading state not verified") rather than a general synchronization claim.
- [ ] **OQ-07** — [ASSUMED] A switch is an explicit disconnect followed by a separate connect with its own destination disclosure and consent, not an in-place destination mutation.
- [ ] **OQ-08** — [ASSUMED] Stale setup and compensation are distinguished by a new durable attempt revision on the provider record (or an equivalent native ownership mechanism); the DDL and migration are architect-owned.
- [ ] **OQ-09** — [ASSUMED] Dropbox cache writes and clears are scoped by a native grant identity or epoch tied to the refresh-token grant; the implementation form is architect-owned.
- [ ] **OQ-10** — [ASSUMED] Consent disclosure names the categories the next synchronization may send: library metadata, highlights and notes, per-device reading progress and the EPUB files newly referenced by the journal.
- [ ] **OQ-11** — [ASSUMED] Because this milestone does not apply reader state, the third outcome is displayed as "not applied by this milestone"; content availability is scoped to the objects the run verified.
- [ ] **OQ-12** — [ASSUMED] The reading view carries no synchronization surface at all, including transient status; all synchronization status and actions remain in the library.
- [ ] **OQ-13** — [ASSUMED] Mapping of edge configurations: unavailable secure storage renders disabled with its reason; an authorization flow in progress renders authorizing; a stored credential that is missing renders needs authorization; a conditional-write conflict renders conflict.
- [ ] **OQ-14** — [ASSUMED] Consent is recorded as explicit destination-bound consent state rather than inferred from `approved_at`; the exact field is architect-owned.
- [ ] **OQ-15** — [ASSUMED] Evidence rows for this milestone use `product-wiring` with a named reached path and `provider: n/a`; no `verified-release` row is added.
- [ ] **OQ-16** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Parent `NFR-02` publication-frame isolation is not carried here; owning milestone is M5. Parent `FR-13`–`FR-17` materialization, selective download, eviction, removal and resume choice belong to M4; live-provider and installed-runtime checks belong to M6; automatic scheduling (`SYN-028`) is an approved non-goal.
- [ ] **OQ-17** — [ASSUMED] `docs/sync.md` is mandatory in this milestone; `docs/architecture.md`, `docs/development.md` and the evidence register README change only where the session, status or tier statements would otherwise be stale.
- [ ] **OQ-18** — [CANON-DEFERRED] UI compliance gating is deferred for this run; retain the single notice in §7.3 and revisit all UI-visible assertions after owner-led `/ui-canon-bootstrap`. No canon component/token/anchor is invented. Product vision canon and domain slices are also absent; OQ-02's parent/scope baseline remains the product alignment reference, not a fabricated product canon.
- [ ] **OQ-19** — [CANON-GAP] Observable contracts trigger canon impact but no legal domain/anchor/verbatim source exists. No spec-delta entries are fabricated or queued; `STATUS.yaml` currently has `pending-consolidation: []`. Bootstrap/reconcile canon before a later consolidation; do not treat absent deltas as absence of behavioral impact. Architect reports its validator returned exit 2 because PyYAML was unavailable, **not validated**; QA has not rerun it and does not test §6.2 as behavior.
- [x] **OQ-20** — [RESOLVED] A failed completion transaction rolls back without success, fails the ticket terminally and releases native admission after settlement. An explicit new run can retry.
- [x] **OQ-21** — [RESOLVED] A caller-known admission correlation permits retry of the same acquisition or correlated cancellation/finish. Native caller binding and high-water tracking prevent duplicate or replayed admission.
- [x] **OQ-22** — [RESOLVED] A legacy configuration needs explicit disconnect and fresh connect with disclosure; reauthorization cannot create legacy consent.
- [x] **OQ-23** — [RESOLVED] Native platform support and the setup compatibility probe gate runtime eligibility independently of M6 release evidence. Mock results cannot waive an unmet runtime prerequisite.

QA handoff: review status means the test strategy and coverage audit are ready, not that the four clarification gates above are resolved, tests executed, production enabled or M6 accepted. Existing OQ-03 is now concretely exercised as eight batches of 128 per §§4.3/5; cancellation remains checkpoint-based with no invented timing SLA. Zero FR/EC coverage gaps were found; recovery/legacy-consent/readiness subset execution remains gated on architect clarification, while the other deterministic work can proceed.

---

## 9. Glossary

**Conditional** — omit this section if `parent_spec` is set and its §9 covers every domain term used in this spec.

<!-- If a parent_spec exists, inherit its glossary (spec §9).
     Only add terms here that are new to THIS spec or that refine
     a parent definition for this specific context.
     Do not redefine terms from the parent — reference them. -->


| Term | Definition |
|------|------------|
| | |
