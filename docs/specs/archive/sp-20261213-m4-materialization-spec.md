> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Milestone 4 — Materialization, conflicts and content lifecycle

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 4
```

**Date**: 2026-12-13
**Authors**: sp-pm · sp-architect · sp-qa
**Approved by**: auto gate (--auto), 2026-12-14
**Status**: archived
**Archived-date**: 2026-12-14
**Plan ref**: `${docs-root}/plans/sp-20261213-m4-materialization-plan.md`

---

## 1. Context & Problem

### 1.1 Current state

The assessed baseline is `main` at `933f4fe`, with milestones 1–3 merged into the development line. Three foundations are already landed and are reused, not rebuilt: guarded highlight and book-metadata projection that preserves unseen edits; revision-bound native `IMMEDIATE` transactions that update observed versions, remove their own outbox echo and refuse stale state; and a migration-aware shared per-book reader lease. Content availability is advisory (`native` / `legacy-candidate` / `absent`), book conflicts match the complete reviewed head set, and per-device reading progress is stored in the journal.

Four gaps remain, and they are the reason this milestone exists:

- **Application is not one reviewed unit.** Book metadata and highlight state commit through separate native transactions, each advancing the journal revision, so a projection that spans both cannot be accepted or refused as a whole. The foreground outcome can only report `application: 'not-applied'`; it cannot say which publication applied, which annotation deferred, or why. That journal-only success label is correct for what it measures and must not be reinterpreted as materialization success.
- **Concurrent annotation heads dead-end.** Highlight projection defers ambiguous heads durably, but there is no annotation review that lists the alternatives, no provenance for them, and no persistence contract for an explicit resolution anchored to exactly the reviewed heads.
- **Metadata presence is mistaken for byte availability.** A native catalog row currently implies local bytes, so a book known from sync but not downloaded cannot be represented as remote-only. Selective download has primitives but no reached action; eviction and redownload are refused or absent; there is no durable evidence that a verified remote copy exists before local bytes are discarded; and global removal cannot express the removal of an ordinary live or local publication.
- **Remote reading positions are stored but never offered.** The reader always opens this device's CFI. A user who read on another device has no explicit way to resume there, and there is no guarded adoption that proves the locator resolves inside the locally available publication.

### 1.2 Who is affected, how often, what breaks

- **A reader with two or more devices** meets this on every foreground sync that brings remote changes, and on every cross-device edit of the same highlight. Today those edits accumulate as permanently deferred heads with no way to review or resolve them, so the library and reader silently stop reflecting reconciled history.
- **A reader who annotates on one device and reads on another** meets this at every hand-off. The app stores the other device's position but never presents it, so the reader always resumes at the local CFI with no explicit choice and no visibility into what the other device reported.
- **A reader managing local storage** meets this whenever space is needed. A synchronized book cannot be removed from the device without destroying its library identity, annotations and progress, because content and metadata share one durable representation. There is no explicit download for a book that exists remotely, and no way to re-fetch one that was removed, without clearing causal observations — which would discard exactly the history that makes sync safe.
- **A reader removing a book deliberately** meets this whenever they want a book gone from the synchronized library. The available conflict resolver is not an ordinary removal workflow, so the action is either unavailable or risks looking like a byte deletion. Nothing in the current UI states the difference between freeing space and recording a tombstone.
- **The system itself** carries two integrity gaps that M4 must close: a reader snapshot captured before a remote projection could be saved afterwards and overwrite applied state within the process, and a deferred projection can be misreported as applied because the outcome contract loses per-entity fidelity.

### 1.3 Scope boundary

**In scope.** Guarded application of one publication's catalog metadata and reading state in one combined native transaction committed atomically with their observed-version updates, with re-evaluation on local change and an additive outcome vocabulary that never reports a partially applied publication as applied; reader-lease deferral attempted only in an explicit foreground flow, never by a background scheduler; explicit annotation conflict review with provenance and exact-head resolution; durable content availability separate from metadata and causal status, with a migration that preserves existing bytes, rows and reading state; explicit selective download and verified offline reopen; guarded eviction backed by authoritative recoverability evidence and local-only-byte protection; a distinct guarded redownload; a separate confirmed global-removal tombstone that deletes no remote object, removes the publication from the openable library list and every open/download/redownload control while retaining cached bytes, annotations (including notes) and reading state in native storage retrievable by publication identity for a future approved restoration, keeps the tombstone record inspectable in the catalog review, and offers no user-facing access to the retained content or restoration in M4; explicit remote resume review and guarded adoption of a valid locator that preserves local pace, annotations and other-device history.

**Out of scope.** Automatic sync scheduling or background triggers; annotation re-anchoring; library search and sorting; local backup or recovery tooling; user-resettable pace or any pace reset beyond the existing navigation-jump sampling rule; DRM of any kind; remote-object deletion or garbage collection; journal compaction and history pruning; restoration of globally removed publications and any user-facing access to their retained local bytes or notes; cross-process locking or cross-process stale reader-save protection; installed-runtime, mobile-device and live-provider acceptance evidence. Each exclusion is recorded with its owning milestone or parent decision in §8.

### 1.4 Alignment

The product vision canon (`${docs-root}/canon/product-vision.md`) and the UI design canon (`${docs-root}/canon/ui-design-bible.md`) are both absent from the repository; §8 records this and §7.3 carries the single canon-absent notice. Alignment is therefore assessed against the binding product constraints in `AGENTS.md` and the parent spec: the work stays local-first with one active provider, introduces no account, backend or telemetry, performs no unsolicited network access, keeps SQLite authoritative, preserves causal history and conflicts instead of choosing winners, and gives the user the explicit choice wherever data could be discarded or replaced. No conflict with those constraints was found.

---

## 2. Functional Requirements

Every requirement below is `Must` because each is an acceptance condition of MC-01, MC-02 or MC-03; no requirement in this milestone is optional. Requirements describe observable behaviour and make no assumption about an API that does not yet exist. Requirements that rest on an explicit assumption name its §8 entry: FR-04 and FR-11 (OQ-11), FR-05 (OQ-07), FR-07 (OQ-05), FR-10 (OQ-02), FR-11 and FR-12 (OQ-09), FR-15 (OQ-03), FR-16 and FR-17 (OQ-13), FR-20 and FR-22 (OQ-04, OQ-15, OQ-24), FR-21 and FR-22 (OQ-08), FR-23, FR-24 and FR-25 (OQ-06). FR-01 states the accepted OQ-01 combined per-publication transaction directly.

FR-01 commits each publication's catalog-metadata changes, reading-state changes and observation updates together in one combined native transaction and never reports a partially applied publication as applied. FR-05's deferred reader-busy projection occurs only inside an explicit foreground flow, never in a background scheduler or automatic retry on reader close. FR-04's outcome vocabulary is additive to the M3 foreground contract, whose journal-only success label is preserved. FR-11's library labels derive from content availability and the additive materialization result, never from journal convergence or its preserved journal-only success label.

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | The system applies a validated remote journal projection for one publication only after verifying the displayed journal revision, an empty outbox, the exact expected catalog and reading-state rows and the exact causal append, and commits every catalog-metadata change, every reading-state change and their observed-version updates in one combined native transaction for that publication; if any intended change for that publication does not commit, the transaction rolls back everything and the projection reports the publication as deferred or refused and never as applied. | Must |
| FR-02 | The system records the applied remote operation as the observed version of each materialized entity in the same native transaction as that entity's state change and stages no outbox entry for that remote-applied state. | Must |
| FR-03 | When the journal revision, outbox or expected local state differs at commit time, the system writes nothing and returns a deferral reason that distinguishes stale revision, local divergence, pending capture, reader ownership and storage contention, so the caller re-reads and re-plans instead of repeating the rejected projection. | Must |
| FR-04 | The system reports an additive materialization result alongside the existing M3 foreground status that assigns each publication projection and each annotation change exactly one outcome from the closed vocabulary — applied, unchanged, deferred with a named reason from the closed deferred vocabulary, or refused with a named reason from the closed refused vocabulary — without altering or repurposing the existing foreground outcome fields, so journal convergence keeps its `Synchronized (journal only)` label and no deferred, refused or partially committed publication is labelled applied. | Must |
| FR-05 | While a publication's reader session holds the in-process shared per-book lease or its queued saves have not settled, the system defers materialization for that publication without writing, only when an explicit foreground flow attempts the projection and never from a background scheduler or automatic retry on reader close, and a reader that reopens after a remote projection loads the committed post-projection state rather than a snapshot captured before it. | Must |
| FR-06 | The library presents each highlight that has concurrent journal heads in an annotation review that lists every alternative's anchor (locator and quoted excerpt) and note text, the complete current head identifiers and the displayed journal revision, with no alternative preselected. | Must |
| FR-07 | Each annotation alternative shows provenance drawn only from existing causal facts — operation identifier, declared creation time and causal parents — and the surface labels that provenance as declared metadata that never orders, ranks or selects an alternative. | Must |
| FR-08 | A confirmed annotation review appends exactly one resolving highlight operation whose parents are exactly the reviewed head identifiers and applies only a selected displayed live alternative value or its explicit deletion — never an edited or synthesized value — while verifying the revision and expected state, updating observations and suppressing its own echo in the same native transaction. | Must |
| FR-09 | A confirmed annotation review whose journal revision or head set changed after presentation is refused without writing and requires a fresh review, and no annotation resolution is retried automatically. | Must |
| FR-10 | The system stores content availability as explicit durable state independent of catalog metadata and causal status, exposes it on every catalog entry without loading publication bytes, and migrates existing rows, bytes and reading state in a versioned transaction. | Must |
| FR-11 | The library shows a metadata-known publication whose bytes are absent as remote-only, offers opening only for content whose presence is verified, offers download only for eligible absent content, and otherwise shows a fixed unavailable or deferred label derived from content availability and the additive materialization result in FR-04 rather than from journal convergence or its preserved journal-only success label. | Must |
| FR-12 | An explicit download selection bound to the displayed journal revision and book head retrieves the bytes, verifies fingerprint and size, and installs them in one native transaction that rechecks revision, outbox and content state, after which the library reflects the installed content. | Must |
| FR-13 | A publication whose bytes were installed through selective download reopens with the network unavailable, including after an application restart, with its committed reading position and highlights. | Must |
| FR-14 | Cancelled, disconnected, contended or stale download attempts commit no catalog row and no content record and report a distinct non-success outcome that requires a fresh selection instead of an automatic retry. | Must |
| FR-15 | The system records per publication and active provider configuration the evidence that a verified remote copy of the exact fingerprint exists, invalidates that evidence when the provider configuration, destination or verification state changes, and treats missing or stale evidence as ineligible for eviction. | Must |
| FR-16 | A confirmed eviction removes only cached content bytes in one native transaction that verifies the expected catalog and content state, an empty outbox, no active reader and current recoverability evidence, while preserving metadata, annotations, reading state, observation history and journal operations and generating no tombstone or outbox echo. | Must |
| FR-17 | Eviction is refused or deferred with its distinct closed-vocabulary reason and no change when the publication is the only known copy (`only-known-copy`), recoverability evidence is missing (`not-recoverable`), recoverability evidence is stale (`evidence-stale`), pending local work or capture exists (`pending-capture`), a reader session holds the publication (`reader-busy`), or storage is contended (`contention`). | Must |
| FR-18 | For each publication row in the library, the application presents eviction and global removal as separate actions with distinct consequence copy and separate confirmations, and both controls sit outside the whole-row book-opening control. | Must |
| FR-19 | A confirmed global removal appends exactly one book tombstone against the exact reviewed current heads — requiring the exact nonempty reviewed head set for ordinary imported or captured publications, while accepting a zero-head set only as defensive native compatibility for a history-free row — in one native transaction that verifies the displayed revision, expected catalog state and empty outbox, preserves annotations and reading state, deletes no cached bytes and performs no request that deletes a remote object. | Must |
| FR-20 | A confirmed global removal removes the publication from the library's openable list and renders no open, download or redownload control for it, keeps the tombstone inspectable as a labelled record in the catalog review, retains cached bytes, annotations (including note text) and reading state in native storage retrievable by publication identity for a future approved restoration without exposing them through the library, reader or catalog review, and states in the confirmation that local data and remote objects are retained and that M4 offers no restoration or user-facing access to the retained content. | Must |
| FR-21 | A confirmed redownload for a previously observed publication whose content record is verified absent installs the bytes in one native transaction bound to the displayed journal revision and book head that verifies the expected absent-content state, expected metadata, empty outbox and reader exclusion, and preserves observations, annotations, reading state and other-device history. | Must |
| FR-22 | Redownload is offered only for content that is absent while its metadata and observed history are intact, and every other state — present content, globally removed publication, unresolved conflict or pending capture — produces a distinct refusal instead of a transfer. | Must |
| FR-23 | When more than one usable per-device reading position exists for a publication, the application presents each device session with its device identifier, a position summary showing the validated locator, the declared snapshot time labelled as declared metadata, and the complete set of current head identifiers for that device at the displayed journal revision, marks the local position as the keep-local option, and preselects none. | Must |
| FR-24 | The application validates a confirmed resume choice's selected locator syntax and resolves it against the locally available fingerprint-matched publication before one native transaction adopts only the locator while verifying the displayed revision, the selected progress operation, the expected reading state and an empty outbox. | Must |
| FR-25 | Adoption preserves local reading pace, highlights, observations and every other-device progress head, leaves the stored local pace value unchanged, and later capture publishes this device's adopted position from local-device parents rather than superseding the source operation. | Must |
| FR-26 | An adoption whose locator cannot be resolved, whose content is absent, whose revision or state changed, or which is attempted while a reader session holds the publication is reported as a distinct deferred or refused outcome with its named reason, with no durable change and no automatic retry. | Must |

### 2.1 Parent traceability

| FR | Parent FR | Milestone criterion |
|----|-----------|---------------------|
| FR-01, FR-02, FR-03, FR-04, FR-05 | FR-13 | MC-01 |
| FR-06, FR-07, FR-08, FR-09 | FR-14 | MC-01 |
| FR-10, FR-11, FR-12, FR-13, FR-14 | FR-15 | MC-02 |
| FR-15, FR-16, FR-17, FR-18, FR-19, FR-20, FR-21, FR-22 | FR-16 | MC-02 |
| FR-23, FR-24, FR-25, FR-26 | FR-17 | MC-03 |

No FR in this spec traces to a parent requirement outside FR-13–FR-17.

---

## 3. Non-Functional Requirements

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Robustness | Journal, head-set, review and transfer inputs stay inside the existing 20,000-operation, 8 MiB journal and 128-head bounds, structurally valid over-limit input is refused as `journal-limit`, and malformed input is refused as `invalid-request` without a partial write. | Vitest journal-limit tests and Rust lib limit tests: 100% of structurally valid over-limit inputs are refused as `journal-limit` and 100% of malformed inputs are refused as `invalid-request` with 0 committed rows; the 20,000-operation, 8 MiB and 128-head bounds remain unchanged. |
| NFR-02 | Data integrity | Every M4 mutation commits each intended row, observation and journal change atomically with the entity it belongs to and leaves that entity's database state unchanged when its transaction fails. | Rust lib tests with an injected SQLite trigger failure and Vitest fake-storage failure tests: 0 partially committed entities; after every failure the observed-version, content and catalog rows for each entity equal the pre-attempt snapshot. |
| NFR-03 | Reliability | No committed annotation, reading position or observation is lost across store reopen, forced statement failure, contention or a refused review. | Rust lib store-reopen, forced-failure and lock-contention tests plus Vitest contention tests: 0 lost committed rows; 100% of refusals leave state identical. |
| NFR-04 | Migration safety | The content-availability migration upgrades existing rows, bytes and reading state and tolerates interruption. | Rust lib tests: reopening an already-v2 store changes 0 rows; a migration interrupted by a forced SQLite failure leaves 0 partially migrated publications and the previous schema readable, the next run migrates the retained v1 rows and commits version 2, and only a subsequent rerun on the already-v2 store changes 0 rows. |
| NFR-05 | Memory / Performance | Catalog listing and lifecycle eligibility never load publication BLOB bytes, and each lifecycle action loads at most one publication body. | Vitest repository-port spy counts record 0 publication-body reads from catalog listing or eligibility and ≤1 per lifecycle action; Rust lib tests confirm the library catalog query returns metadata and leaves stored publication bytes unchanged, and each lifecycle mutation accepts at most one publication body. |
| NFR-06 | Accessibility | Annotation review, resume review and lifecycle controls are keyboard reachable, expose an accessible name and outcome announcement, and return focus to the invoking control. | Playwright Chromium and WebKit: 100% of new panels have an accessible name and a `role="status"` outcome region, pass keyboard open, confirm, cancel and Escape dismissal, return focus to the trigger, contain 0 nested interactive controls, and show the `src/style.css` `button:focus-visible` outline on the focused button. |
| NFR-07 | Observability | Every M4 failure shown to the user is a categorized, sanitized message drawn from the closed status vocabulary. | Vitest formatter assertions with sentinel inputs and Playwright rendered-copy assertions: 0 raw provider bodies, SQL fragments, filesystem paths or note text appear; 100% of outcomes display a message mapped to a named reason. |
| NFR-08 | Maintainability | Projection, eligibility, review and adoption decisions stay in pure domain code independent of Svelte, Tauri, SQLite and provider SDKs, while durable authorization stays in native SQLite transactions. | Vitest source-import assertions over new domain modules report 0 runtime imports from Svelte, Tauri, SQLite or provider SDKs; Rust lib tests cover every new native mutation path. |
| NFR-09 | Consent / Privacy | No listing, review or eligibility surface performs a provider request, and a transfer starts only after an explicit confirmation in the same flow. | Vitest fake provider adapters and Playwright `page.route` interception: 0 provider requests are issued by listing, review or eligibility; 100% of tested transfers issue their provider request only after the explicit confirmation control is activated. |

---

## 4. Architecture Overview

### 4.1 Components involved

UI canon is absent; the artifact's single notice remains in §7.3. Names below are implementation components, not invented canon IDs. Use Svelte 5 and existing `src/style.css` conventions.

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| `src/lib/sync/materialization-contract.ts` | New | Platform-free shared request, review, availability and outcome types (§5). |
| `book-materialization.ts`, `materialization.ts`, `persistent.ts` | Existing | Pure projection, document validation and additive `SyncStorage` ports; plan all annotations before one commit. |
| `src/lib/sync/annotation-review.ts` | New | Complete alternatives, factual provenance and exact-head resolution plan. |
| `src/lib/sync/resume-review.ts` | New | Device progress candidates and explicit locator-only adoption plan. |
| `src/lib/sync/content-lifecycle.ts` | New | Pure eligibility and confirmation plans for download, redownload, eviction and removal. |
| `catalog-availability.ts`, `remote-catalog.ts` | Existing | Independent causal/availability axes, tombstone summaries, lifecycle action matrix. |
| `src/lib/sync/materialization-session.ts` | New | Injected application orchestration: migration/capture, explicit gate lifetime, validation, commit and refresh. Features do not call peer features. |
| `storage.ts`, `selected-book.ts`, `inactive-highlights.ts`, `reader-session.ts` | Existing | Shared migration-aware reader gate, composition and queued-save settlement. |
| `src/lib/engine.ts` | Existing | Isolated, offline CFI syntax/target resolution using the pinned engine; resource cleanup, not `goTo()` success inference. |
| `native-repository.ts`, `native-library.ts`, `native-state.ts` | Existing | Runtime-validated typed IPC; native failures never fall back to IndexedDB. |
| `src-tauri/src/content_store.rs`, `content_schema_v2.sql` | New | Common versioned schema migration, independent content records and recoverability evidence. |
| `src-tauri/src/materialization_store.rs` | New | Authoritative combined projection and review/lifecycle/adoption transactions borrowing the sync connection; each method visibly begins/ends its own transaction. |
| `src-tauri/src/reader_lease.rs` | New | Shared native per-book reader/mutation admission registry with opaque paired leases; in-process only. |
| `sync_store.rs`, `sync_schema.sql`, `reading_store.rs`, `library_store.rs` | Existing | Common migration entry, separated bytes, retained-data internal reads, hidden-removal access checks and typed touched boundaries. |
| `sync_provider.rs`, `sync_provider_schema.sql`, `sync_http.rs` | Existing | Native configuration/verification epoch, authorized immutable reads and native-origin recoverability evidence. |
| `src-tauri/src/lib.rs` | Existing | Additive command registration and one managed lease registry shared by all reached reader/M4 commands. |
| `App.svelte`, `RemoteCatalog.svelte`, `SyncStatus.svelte`, `src/style.css` | Existing | App composition above reader/library branch, independent materialization results, distinct confirmations and focus lifecycle. |
| `src/AnnotationReview.svelte`, `src/ResumeReview.svelte` | New | Transient presentation-only panels with injected load/confirm/cancel callbacks. |

This table defines responsibility/file ownership, not parallel permissions. The planner serializes shared-file edits (`persistent.ts`, `native-repository.ts`, `App.svelte`, `lib.rs`, schema entry points); tests are owned with their module. Domain owners define plans, native owners implement durable guards, adapters serialize, and App alone wires features. Changes to these boundaries are documented in `docs/sync.md`, `docs/architecture.md` and `docs/reading-core.md` in the implementation change set.

### 4.2 Component interactions

```mermaid
sequenceDiagram
    participant App as App / materialization-session
    participant Gate as reader_lease
    participant Plan as Pure projector
    participant Store as materialization_store
    participant DB as SQLite
    App->>Gate: acquire inactive-book mutation lease
    alt reader or mutation owns book
        Gate-->>App: reader-busy / contention
    else acquired
        App->>Store: canonical snapshot after migration and capture
        Store-->>App: revision, rows, heads, observations
        App->>Plan: plan publication and all annotations
        Plan-->>App: guarded changes or deferral
        App->>Store: apply_sync_publication(input)
        Store->>DB: BEGIN IMMEDIATE; check revision, outbox, rows, causal facts
        alt any guard fails
            Store->>DB: ROLLBACK
            Store-->>App: deferred / refused
        else guards hold
            Store->>DB: metadata, state, observations; suppress own echo
            Store->>DB: advance revision; COMMIT
            Store-->>App: applied and committed revision
        end
        App->>Gate: release in finally after work settles
    end
    App->>App: refresh and announce independent materialization result
```

```mermaid
sequenceDiagram
    participant UI as ResumeReview
    participant App as App / materialization-session
    participant Native as Native stores / lease
    participant Engine as Isolated locator validator
    UI->>App: explicit choice at revision R
    App->>Native: mutation lease; re-read state and verified content
    Native-->>App: expected snapshot and immutable bytes
    App->>Engine: resolve exact selected CFI against bytes
    Engine-->>App: resolved target / invalid / unavailable
    App->>Engine: destroy in finally
    alt target resolved and not cancelled
        App->>Native: adopt_sync_resume(selection, expected, lease)
        Native-->>App: guarded locator-only outcome
    else invalid or cancelled
        App->>App: no durable mutation
    end
    App->>Native: release mutation lease after settlement
    App->>Native: new reader lease; read committed state afresh
    Note over App,Native: Open only after adoption or explicit keep-local choice
```

### 4.3 Data flow

1. **OQ-01 decision: accept combined publication atomicity.** One new native transaction commits metadata, the entire intended annotation projection in the reading snapshot and their observations together. If any annotation is ambiguous/divergent, defer the whole publication before writing. There are no per-highlight partial commits. Existing two boolean CAS commands remain compatible, but M4 orchestration does not compose them as a publication commit. Remote progress never silently replaces CFI or pace.
2. Explicit foreground reconciliation can run this projection stage after merge and bounded capture, within the user-started flow. Reader-busy deferral is an attempt inside that explicit foreground flow only: references to “background materialization” do not authorize a scheduler, automatic retry on reader close or unsolicited work. It never implicitly downloads, resolves conflicts, adopts progress, evicts or removes. Migration-staged snapshots settle/capture before a revision-bound review; an empty outbox alone is not proof capture ran. Acceptance of OQ-01 makes step 1 the single M4 policy, not an optional optimization or separate-per-entity alternative.
3. Initial download installs bytes for a sole live unobserved book head. Redownload requires retained metadata/observations and verified absent content instead. Both transfer and preflight outside write transactions, then recheck guards at installation. No observations are cleared. First installation observes only the chosen book; redownload preserves all observations.
4. Recoverability is proof of a hash/size-verified remote immutable body in the current native provider configuration/verification epoch, not journal convergence or an upload acknowledgement. Imports need an explicit verify-copy action or a later explicitly authorized verified remote read before eviction becomes eligible.
5. Eviction removes bytes only. Confirmed global removal appends a book tombstone and hides the publication, retaining bytes, notes and progress. Remote tombstone projection follows the same retention/access policy. A later live projection cannot restore a hidden identity in M4. Crate-private native reads by identity retain data for future approved restoration; reached opening/state/export boundaries deny hidden content.
6. Resume review is inactive-reader, migration-first and network-free. Resolve the exact CFI against local fingerprint-matched bytes in an isolated engine document before CAS. DOM resolution belongs to the trusted application engine boundary; SQLite authorizes the selected stored CFI, rows, generation and lease, not DOM semantics. There is no caller-supplied `valid: true` bypass.
7. Resume adoption appends **no immediate operation**, changes no observation and copies only CFI. Its ordinary state trigger deliberately stages a snapshot for later capture, which publishes this device's progress using only its local observed parent. Unchanged CFI is a no-op. Stored local pace is preserved; new reader sampling starts fresh under the existing navigation-jump rule.
8. The reader acquires both shared JS gate and native reader lease before migration/state reads, invalidates callbacks on close, waits for queued saves including failures and then releases both explicitly. M4 mutations use the same JS gate plus native mutation lease. Logical leases may span validation/transfer; synchronous mutexes and SQL transactions never span network, DOM work or `await`. Reopening reads committed state after acquiring a new lease. No cross-process reader-save guarantee is added.

---

## 5. API / Contracts / Data Model

### 5.1 New or changed API endpoints

Contract-first: these are additive Tauri commands, not HTTP endpoints. New commands use `{input: Request}`; serde fields use camelCase and variants kebab-case. Preserve existing M3 commands/envelopes/boolean CAS results. All types below live in `materialization-contract.ts`, mirrored by Rust serde types; implementation follows this contract.

```ts
// Existing BookMetadata, ReadingState, Highlight and Operation shapes remain unchanged.
type Availability =
  | { kind: 'present'; generation: number; byteLength: number }
  | { kind: 'absent'; generation: number };
type Expected = {
  metadata: BookMetadata | null; state: ReadingState | null;
  content: Availability | null; removed: boolean;
};
type Guard = {
  bookId: string; revision: number; expected: Expected; leaseId: string;
};
type DeferredReason =
  | 'stale-revision' | 'local-divergence' | 'pending-capture'
  | 'reader-busy' | 'contention' | 'annotation-conflict';
type RefusedReason =
  | 'stale-review' | 'invalid-selection' | 'invalid-locator'
  | 'content-absent' | 'already-present' | 'removed' | 'book-conflict'
  | 'not-recoverable' | 'evidence-stale' | 'only-known-copy'
  | 'unavailable' | 'cancelled' | 'offline' | 'unsupported-content'
  | 'journal-limit';
type Outcome =
  | { kind: 'applied'; revision: number }
  | { kind: 'unchanged'; revision: number }
  | { kind: 'deferred'; reason: DeferredReason }
  | { kind: 'refused'; reason: RefusedReason };
type EntityResult = { entityKey: string; outcome: Outcome };
type PublicationResult = {
  bookId: string; outcome: Outcome; entities: EntityResult[];
};
type MaterializationReport = {
  reviewedRevision: number; publications: PublicationResult[];
};
type BookReview = {
  bookId: string; revision: number; heads: string[]; expected: Expected;
};
type AnnotationReview = BookReview & {
  highlightId: string; highlightHeads: string[];
  alternatives: {
    operationId: string; value: Highlight | null;
    provenance: { parents: string[]; declaredCreatedAt: string | null };
  }[];
};
type ResumeReview = BookReview & {
  localDeviceId: string; localCfi: string | null;
  candidates: {
    deviceId: string; operationId: string; deviceHeads: string[];
    cfi: string; declaredReadAt: string;
  }[];
};
type ProjectRequest = Guard & (
  | { kind: 'live'; bookHeadId: string;
      highlightHeads: { highlightId: string; operationId: string }[];
      nextMetadata: BookMetadata; nextState: ReadingState | null }
  | { kind: 'tombstone'; bookHeadId: string }
);
type AnnotationRequest = Guard & {
  bookHeads: string[]; highlightId: string; reviewedHeads: string[];
  resolution: { operationId: string; value: Highlight | null };
};
type InstallRequest = Guard & { bookHeadId: string; encoded: string };
type VerifyRequest = {
  bookId: string; revision: number; bookHeadId: string; runId: string;
};
type EvictRequest = Guard & { evidenceId: string };
type RemoveRequest = Guard & { reviewedHeads: string[]; operationId: string };
type AdoptRequest = Guard & {
  deviceId: string; progressId: string; deviceHeads: string[]; cfi: string;
};
type LeaseReply =
  | { kind: 'acquired'; leaseId: string }
  | { kind: 'deferred'; reason: 'reader-busy' | 'contention' };
type CatalogItem = {
  metadata: BookMetadata; content: Availability; removed: boolean;
  recoverability:
    | { kind: 'verified'; evidenceId: string }
    | { kind: 'missing' | 'stale' };
};
```

Fingerprint = lowercase 64-hex; operation/device/lease IDs = UUID. `VerifyRequest.runId` is the opaque existing foreground admission handle, not a UUID or caller-created credential; validate it using the existing foreground target rules and bind it to the invoking caller. Revisions/generations are nonnegative safe integers checked natively against `2^53-1`; overflow fails closed. Head sets contain unique UUIDs, at most 128, compared including cardinality; never truncate. Missing content row on an unknown identity is distinct from verified absence. Compare expected rows semantically, not JSON serialization bytes; absent reading state differs from a default state.

| Command | Full request (`input`) | Successful response | Normal non-success |
|---------|------------------------|---------------------|--------------------|
| `acquire_book_lease` | `{bookId: string, mode: 'reader' \| 'mutation'}` | `LeaseReply` | Reader ownership vs mutation contention. |
| `release_book_lease` | `{bookId: string, leaseId: string}` | `{released: boolean}` | False on duplicate release; foreign token is invalid-request. |
| `write_leased_reading_state` | `{leaseId: string, state: ReadingState}` | `{saved: true}` | Fixed typed refusal for hidden publication or bad/expired reader lease. |
| `read_publication_v2` | `{bookId: string}` | Raw bounded binary IPC response (`ArrayBuffer` in TypeScript) | Typed unavailable/removed read rejection; never exposes retained hidden bytes. |
| `read_reading_state_v2` | `{bookId: string}` | `ReadingState \| null` | Typed read rejection for hidden identity; null means genuine missing state. |
| `list_materialization_catalog` | `{}` | `{revision: number, pendingCapture: boolean, items: CatalogItem[]}` | Typed read failure; no BLOBs or notes. |
| `apply_sync_publication` | `ProjectRequest` | `PublicationResult` | Named outcome for each intended entity; all-or-nothing. |
| `resolve_sync_annotation` | `AnnotationRequest` | `Outcome` | Stale review, removed/conflicted book, divergence, pending capture, reader busy, contention, journal limit. |
| `install_sync_content` | `InstallRequest` | `Outcome` | Stale revision/selection, already present, conflict, removed, pending capture, unsupported content. |
| `redownload_sync_content` | `InstallRequest` | `Outcome` | Same plus invalid-selection for missing observed metadata/history. |
| `verify_sync_recoverability` | `VerifyRequest` | `Outcome` | Explicit authorized bounded read; offline, cancelled, unavailable, stale review, pending capture, contention; provider failures typed below. |
| `evict_sync_content` | `EvictRequest` | `Outcome` | Only known copy, not recoverable, stale evidence, pending capture, stale revision, divergence, reader busy, contention. |
| `remove_sync_publication` | `RemoveRequest` | `Outcome` | Stale exact-head review, pending capture, divergence, reader busy, contention, journal limit. |
| `adopt_sync_resume` | `AdoptRequest` | `Outcome` | Stale review, invalid locator/selection, absent content, removed/conflict, pending capture, divergence, reader busy, contention. |

Every command is restricted to the trusted application window, never publication frames. `release` follows settled operations, not merely cancellation intent. The leased reading write uses the existing local-state staging semantics and requires a **reader**, not mutation, token. M4 reader composition uses it instead of the old unconditional whole-state write; old internal APIs are not claimed as cross-process protection.

The leased write checks visibility and saves/stages state in one local transaction, not a check followed by an unguarded upsert. Legacy import/migration/write entries also check hidden identity inside their owning transaction and cannot unhide it. Lease tokens are native-generated UUIDs scoped to the invoking application window and book; the registry admits one reader or mutation owner per book and releases window-owned tokens only after admitted work settles on window teardown. No arbitrary renderer-supplied token creates ownership.

**Review ports.** `loadAnnotationReview(bookId: string, highlightId: string): Promise<AnnotationReview | Outcome>` and `loadResumeReview(bookId: string): Promise<ResumeReview | Outcome>` are application ports composed over existing sync snapshot/canonical reads, not extra persisted review tables or provider calls. Canonical migration and bounded capture settle first, followed by a fresh snapshot; pending capture defers. Native commit always rechecks. Annotation alternatives include all heads, including deletions; a tombstone has null declared creation time because no such fact exists. Show operation ID, causal parents and live value's existing `createdAt` as declared metadata, never infer an editing device. Expose note/anchor/quote only for nonremoved publications.

Resume candidates retain each usable head even if a device has several. `deviceHeads` contains that device's complete current head set including unusable heads; exclude null/tombstoned CFI from candidates, not from reviewed head facts. Label current local CFI keep-local and present declared `readAt`, device ID, operation/head IDs and validated locator, with no preselection. Listing validates syntax and labels unresolved targets unusable; full target resolution precedes adoption.

**Typed errors for every endpoint.** `Result<Response, SyncError>` retains M3's `{code: SyncErrorCode, message: string}` and existing fixed code/message taxonomy unchanged. Malformed structures, non-journal IPC size violations and invalid leases map to `invalid-request`; a structurally valid head array with 129+ entries or an append exceeding 20,000 operations/8 MiB maps instead to `refused/journal-limit`, never `invalid-request`. SQL/decoding/poisoned-lock failures map to `storage-error`; unavailable platform to `runtime-unavailable`; untrusted caller to `caller-authorization-rejected`; existing provider failures retain their fixed categories. Hidden legacy read/write/export access returns a fixed `invalid-request` message, never retained content. SQLite busy/locked in a mutation is normal `deferred/contention`. Expected lifecycle conditions use `Outcome`, not exceptions, booleans or `null`. Adapters reject unknown variants/codes as sanitized storage-error. Transfer cancellation/offline before installation produces the same refused vocabulary in orchestration and never calls install afterwards.

**Deterministic precedence (first failed check wins).** Check caller authorization, runtime support, then structural validity/IDs/duplicate heads/non-journal IPC bounds, then journal limits, then lease validity/admission (`reader-busy` before mutation `contention`). Acquire the transaction next; busy/locked yields contention before any unread guards. Within it check: revision; pending outbox/capture; expected rows; visibility; exact reviewed heads/selected operation; action eligibility; append capacity. A revision mismatch is `stale-review` for annotation/removal/adoption/verification confirmations and `stale-revision` for projection/install/redownload/eviction. Current-revision row mismatch is `local-divergence`; changed reviewed heads are `stale-review`; a selected value/ID not belonging to otherwise current reviewed facts is `invalid-selection`. Live-book conflict is `book-conflict`, except ambiguous highlight heads during projection yield `deferred/annotation-conflict` for the whole publication. “Head contention” is descriptive copy only, never a reason/code; QA's head-contention reference means `annotation-conflict`. Installation eligibility checks removed/conflict before already-present; adoption checks removed/conflict, absent content, then locator validity. Eviction checks present content, then the evidence rules in §5.2. Failures encountered while obtaining facts (SQL, transport, decoding) retain their typed category; do not infer later guards from unavailable facts. Transfer checkpoints check cancellation, current provider scope, deadline, then transport result; the final evidence transaction repeats durable guards. A committed result always takes precedence over later cancellation or refresh failure.

**Fixed user copy for the closed Outcome reasons** (no interpolated provider/SQL/path/note data):

| Reason | Copy |
|--------|------|
| `stale-revision` | Library changed. Review again. |
| `local-divergence` | Local changes differ. Review again. |
| `pending-capture` | Local changes need capture. Start a fresh action. |
| `reader-busy` | Close the reader and start a fresh action. |
| `contention` | Storage is busy. Start a fresh action. |
| `annotation-conflict` | Annotation alternatives need review. |
| `stale-review` | This review is out of date. Review again. |
| `invalid-selection` | Choose a displayed value or its deletion. Review again. |
| `invalid-locator` | This reading position cannot be opened. |
| `content-absent` | Download this book before continuing. |
| `already-present` | This book is already on this device. |
| `removed` | This book was removed globally. Restoration is unavailable. |
| `book-conflict` | Book alternatives need review. |
| `not-recoverable` | No verified remote copy is recorded. Keep the local copy. |
| `evidence-stale` | Remote-copy verification is out of date. Verify again. |
| `only-known-copy` | This may be the only copy. Keep it on this device. |
| `unavailable` | This action is unavailable. |
| `cancelled` | Action cancelled. Nothing was committed. |
| `offline` | Connection unavailable. Start a fresh action when connected. |
| `unsupported-content` | This publication is unsupported or protected. |
| `journal-limit` | Journal capacity reached. Nothing was changed. |

For `invalid-selection`, non-annotation actions use the fixed copy “This selection is invalid. Review again.” Applied/unchanged render “Applied.” / “Already up to date.” Typed errors use existing fixed M3 messages, not new Outcome variants.

**Native transaction semantics (implementation follows the above shapes).**

1. Validate structures/limits first; require matching live mutation lease; start `IMMEDIATE`; compare displayed revision, global empty outbox and expected metadata/state/content/visibility. Validate causal facts against the stored document, not a caller replacement document. All guards precede writes. An error rolls back rows, observations, operations, outbox and revision together. Guard failure writes nothing. Remove only `(kind, bookId)` echoes generated by this transaction after proving the global outbox empty. No lock/transaction spans transfer or engine work.
2. Live projection verifies sole live book head, selected highlight values against stored sole heads, and local row values equal their previously observed values (or genuine absence for never-observed entities). `highlightHeads` covers **every** changed/unobserved highlight; native refuses an omitted conflicting/divergent entity rather than accepting a partial plan. Check unchanged local CFI/WPM and unrelated journal/observations. Write metadata and the entire intended reading snapshot, compute corresponding observations, suppress echoes, advance revision once. If any intended entity defers, all projection writes are refused/deferred; unchanged entities are permitted only when already equal to their applied observations. No remote progress operation is materialized by this command.
3. Tombstone projection verifies sole selected book tombstone and guarded observed/local correspondence, sets `removed`, observes that book head, retains all bytes/state and advances revision once. For a remote-only identity, persist its last known metadata from its causal live ancestor (not arbitrary caller metadata); if none exists, retain a journal-only tombstone summary without inventing content. An already hidden identity cannot be live-projected in M4. Conflicting heads remain reviewable, not automatically hidden or restored.
4. Annotation confirmation verifies sole live book, exact book heads, exact complete highlight heads (2–128), revision and expected state. Native constructs exactly one highlight operation with fresh supplied UUID and parents exactly equal to reviewed heads. Resolution is restricted to a displayed live value (semantic equality of all Highlight fields with a current reviewed alternative) or its explicit deletion (`null`); deletion is permitted even if no head is already deleted. Edited text, anchor, quote, timestamp or any synthesized value is `refused/invalid-selection`; there is no editor or automatic re-anchoring. The fresh `resolution.operationId` identifies the new operation, not the chosen alternative. Update only that highlight, observe the new operation, preserve unrelated facts and CFI/WPM, suppress its state echo, advance revision once. Enforce existing 20,000-operation/8 MiB/128-parent graph limits before append.
5. Installation verifies bounded base64/body (≤50 MiB), SHA-256, sole live selected head and expected content before commit. EPUB/rights preflight uses the existing immutable-publication validation boundary before installation; native hash/size checks remain authoritative. Initial installation requires no book observation and verified absence (or expected null unknown identity), creates metadata/content and observes only the chosen book atomically. Redownload requires existing matching metadata, intact observed book history and absent expected content generation; installs content only, changes no state/history/observation. Both recheck revision, outbox, lease and rows after transfer. Do not relax old initial-download eligibility or clear observations.
6. Confirmed removal accepts 0–128 exact current book heads. Ordinary imported publications settle bounded capture before review and therefore have a book head: they require the exact nonempty reviewed set, one for ordinary live history or several for conflict history. Zero-head acceptance is defensive native compatibility only for a native metadata row with genuinely no book history or observation and no pending capture/outbox; it is not a reached post-capture import workflow, UI choice or permission to bypass capture. Test it only with a deliberately constructed legacy/native compatibility fixture, never by erasing normal captured history. Native constructs exactly one null book operation, observes it, sets removed and advances revision atomically. Preserve bytes, state, annotations and other observations; no provider request or highlight/progress tombstones. An already removed record returns unchanged only on a fresh matching review; stale replay is refused. The existing 2–128-head conflict resolver remains unchanged.
7. Resume adoption checks exact selected device-head set and progress head identity, non-null stored CFI equal to request, bounded valid syntax, live metadata, present content generation and expected local state. Copy only CFI, preserve WPM/highlights/observations/operations, and **keep** the normal state-trigger snapshot for later capture. Advance local journal revision once to invalidate reviews, even though operations/observations are unchanged. Genuine absent state uses `emptyState(bookId)` (225 WPM) only after migration; unchanged CFI returns unchanged without staging. Next capture parents this device's observed progress, never the source head.

**Engine port** (platform-free signature consumed by application composition; concrete implementation in `engine.ts` owns DOM/EPUB resources):

```ts
type LocatorResolution =
  | { kind: 'resolved'; cfi: string }
  | { kind: 'invalid' }
  | { kind: 'unavailable' };
interface LocatorValidator {
  resolveLocator(bytes: ArrayBuffer, cfi: string): Promise<LocatorResolution>;
  destroy(): void;
}
```

Under the mutation lease, read at most one body, verify its fingerprint/generation, resolve CFI package/spine path and DOM target/range, check offsets and assertions against that spine document, and deny external resources/network. Unsupported/unresolvable CFI refuses, never falls back to section start. `goTo()` completion alone is not target proof. Destroy the validator in `finally` before lease release; native trusts only this application-engine seam for DOM resolution and still checks selected stored CFI, syntax and durable authorization.

`list_library` retains its existing `BookMetadata[]` shape, but returns only present nonremoved publications. The additive catalog command exposes absent metadata. Existing `read_publication`, `read_reading_state`, write/migration and export entries also deny removed publications, using fixed sanitized errors without changing their legacy string-rejection shapes. Reached M4 adapters use the additive v2 reads and typed leased write; crate-private identity reads remain lossless. This explicit versioned boundary avoids silently changing an old error shape. Browser preview remains local and does not invoke M4 native commands.

### 5.2 Data model changes

Journal and local document remain version 1; no new provider protocol or synced availability/credentials/preferences. `~ list_library` eligibility is intentionally narrowed to openable present/nonremoved entries (behavior change); metadata-known absent and tombstone review consumers move to the additive catalog plus existing causal catalog. Existing response fields are not removed. The only removed storage field is the internal BLOB column below; it is migrated, not discarded.

```text
books
  id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, filename TEXT NOT NULL
+ removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1))
- data BLOB NOT NULL
  BREAKING internal SQL/storage layout; no public BookMetadata field removed.

publication_content
+ book_id TEXT PRIMARY KEY (same fingerprint as books.id)
+ generation INTEGER NOT NULL CHECK(generation >= 0)
+ status TEXT NOT NULL CHECK(status IN ('present','absent'))
+ origin TEXT NOT NULL CHECK(origin IN ('import','download'))
+ byte_length INTEGER NULL
+ data BLOB NULL
  CHECK present => nonnull data, byte_length = length(data), 0 < byte_length <= 52428800
  CHECK absent => data IS NULL AND byte_length IS NULL

content_recoverability
+ evidence_id TEXT PRIMARY KEY (native UUID)
+ book_id TEXT NOT NULL UNIQUE
+ configuration_id TEXT NOT NULL
+ verification_epoch INTEGER NOT NULL
+ fingerprint TEXT NOT NULL CHECK(fingerprint = book_id)
+ byte_length INTEGER NOT NULL
+ verified_at TEXT NOT NULL (audit time, not TTL or ordering authority)

sync_provider
+ content_verification_epoch INTEGER NOT NULL DEFAULT 0

sync_migrations
+ version 2: content split / removed visibility / changed triggers
```

Metadata-only projection creates explicit absent content with origin download; metadata never implies bytes. Existing bytes backfill as origin import, conservatively protecting them until verification. Initial import/download sets origin at its owning boundary; eviction retains origin, redownload sets it to download. Missing evidence plus import origin determines the distinct only-known-copy reason, without trusting a frontend flag. Every install/eviction increments generation, including absent→present→absent ABA cycles. `legacy-candidate` stays an advisory legacy-key overlay, never native verified presence/open permission; explicit download still requires verified native absence. No duplicate BLOB remains after migration.

**Versioned transaction.** Common `content_store::migrate(&mut Connection)` runs from library, reading and sync openers before serving requests. Create prerequisites as needed and run one `IMMEDIATE` transaction, not nested or competing migrations. Fresh stores create latest tables and perform the existing version-1 seed once. A v1 upgrade drops the four named sync triggers, rebuilds `books` without data, copies exact metadata/identities and each BLOB once to present/generation-0 content, validates hash/length and aborts without data loss on corruption. Derive initial removed visibility from existing sole observed tombstone facts. Preserve reading rows, journal, observations and outbox unchanged; do not reseed acknowledged work or reset AUTOINCREMENT sequence/pending sequence numbers.

Explicitly drop/recreate `sync_book_insert`, `sync_book_update`, `sync_state_insert`, `sync_state_update` using latest bodies: `IF NOT EXISTS` does not replace changed trigger bodies. Metadata triggers stage metadata only, not content/visibility changes; state triggers retain current semantics. Content/evidence have no outbox triggers. Install latest triggers before recording version 2 and committing. Provider initializer adds its epoch column compatibly on fresh/old provider rows, on the same database, before evidence paths are enabled; absent provider row/column never grants recoverability.

**Migration: forward-only; backfill: yes; startup pause: local bounded copy/hash, no network.** Old binaries cannot represent absent content, so rollback to an older binary after upgrade is unsupported. SQLite transactional DDL rolls back schema/data/version together on failure/interruption; the previous v1 schema remains readable. The next run actually migrates the retained v1 rows and commits version 2; it is not a zero-row run. Only a subsequent already-v2 reopen/rerun changes zero rows/sequence. No half-migrated store is served. Cover upgrade/reopen, bytes/state preservation, acknowledged vs pending outbox, changed triggers and injected migration failure.

**Evidence authority and invalidation.** Existing stores share `minima.sqlite3`; eviction reads `sync_provider` identity/epoch/active verification in the **same IMMEDIATE transaction** as content deletion, so another SQLite connection cannot change provider configuration between guard and commit. No cached frontend/native configuration object grants eviction.

Scope is the never-reused native configuration identity (binding provider/account/destination) plus monotonic content verification epoch. Successful authorized native immutable-body read plus exact SHA-256/size verification may upsert evidence only if that configuration remains active, approved and verified at commit. A caller cannot supply proof or mint evidence via boolean/metadata. Upload alone is insufficient: use an explicit readback to grant eviction. Connect/disconnect/switch/replacement, destination change, verification loss/failure increment the epoch or replace configuration identity atomically. Missing/corrupt remote object invalidates its evidence. Late old-session reads cannot recreate current proof. Historical evidence is stale regardless of timestamp.

`verify_sync_recoverability` uses the existing trusted native transport policy, credentials and approved destination; no caller URL/header/scope. It performs transfer/validation outside locks, then one short conditional evidence transaction; it installs no local body. The same native recording seam can consume a verified immutable read during a user-confirmed transfer, but never a frontend assertion. Evidence is last verified remote-copy knowledge, not a promise that an external actor cannot later delete the remote object.

**Verification cancellation seam (no new endpoint).** Explicit verify-copy acquires an existing foreground ticket through `acquire_sync_session`, passes its `runId` in `VerifyRequest`, and routes cancellation through the existing `cancel_sync_run` / injected `ForegroundCancellation.cancel({runId})` port. Before admission resolves, use its existing request-ID cancellation convention. This is a standalone user-started flow, mutually exclusive with manual synchronization; it does not mark the journal synchronized. Finalize through `finish_sync_run` with `deferred` on completed verification (no journal-success record), `cancelled` on cancellation, or `failed` on error, only after work settles. A completed evidence commit remains `applied` independently of that non-journal finalization.

The native verification implementation adds crate-private ticket inspection/admission for this work, not a new IPC cancellation command. Mirror `sync_verify::probe_with`'s injected sender and monotonic clock convention, using a publication-sized bounded immutable-read sender rather than its 64 KiB probe reply bound; mirror `sync_http`'s post-await session-generation validation. Inject a cancellation predicate backed by that caller's admitted ticket. Check cancellation before dispatch, after every awaited send/body validation, and at final evidence admission; deadline is 60 seconds total with 10-second connect bound, with an injected clock for tests. Cancellation is cooperative: do not promise to abort an in-flight HTTP request or release ownership early. Timeout is the existing typed `timed-out` error; known offline at the owning boundary is `refused/offline`, other transport failures retain fixed provider errors.

At final evidence admission, hold the short foreground ticket guard through the synchronous evidence transaction, checking cancellation before writes and commit; acquire in ticket-then-SQLite order, never in reverse and never across `await`. This orders cancel against commit: cancellation recorded first prevents evidence writes (`refused/cancelled`); commit first stands even if cancel/close arrives later. A stale/unknown/foreign run uses existing typed foreground rejection rules, not a new Outcome reason. Disconnect/switch invalidates session/configuration/epoch; a late sender success then returns existing `stale-session` (or `stale-review` if the durable review guard changed) and writes no evidence. Deterministic tests pause the injected sender, record cancellation/disconnect or advance the clock, then release it and assert zero evidence changes; a post-commit cancel test asserts retained evidence and applied result. UI dismissal only invalidates callbacks and requests cancellation; it never certifies rollback.

Transfer installation remains a separate seam: its injected application cancellation/flow generation is checked before invoking install/redownload, after transfer and preflight; once the synchronous native install is dispatched, panel cancellation cannot revoke that commit. Locator resolution similarly needs no cancellation method on `LocatorValidator`: await the bounded owned work, check the flow token before adoption dispatch and destroy in `finally`. Never suppress a committed success or release a lease while admitted work remains unsettled.

Eviction checks evidence ID, exact fingerprint/length, current provider identity/epoch/verification, expected present content generation/metadata/state, empty outbox, revision and lease. After the earlier §5.1 guards, classify evidence in this exact order: an existing row with a different supplied ID, fingerprint/length, configuration, epoch or inactive/unverified provider is `evidence-stale` (including imported origin); no evidence row with import origin is `only-known-copy`; no evidence row otherwise is `not-recoverable`; only an exact current row grants eviction. A known missing/corrupt remote object removes its evidence, whereas scope/epoch changes retain a stale row. Thus stale evidence is never collapsed into `not-recoverable` or `only-known-copy`; friendly copy is fixed in §5.1. Protect all imported content with no current proof identically; no empty-outbox shortcut. Eviction changes only content to absent, preserves evidence as a last-verified remote fact, and generates no journal/tombstone/outbox change. Recoverability labels are derived from these current comparisons, not a durable UI flag.

### 5.3 Events / Messages (if applicable)

No new persisted event bus, automatic scheduler or provider messages. Coordinator returns `MaterializationReport`; optional `materialization?: MaterializationReport` on the foreground view is additive, absence means not evaluated. Preserve M3's nine states, three outcome fields, `application: 'not-applied'`, configuration-scoped completion and `Synchronized (journal only)`. Display M4 in a separate labelled region, not by repurposing any existing row.

Acquire/release native reader/mutation tokens through the shared registry. A reader token cannot authorize mutation and a mutation token cannot save reader state; command admission holds a short registry guard through its synchronous transaction so release cannot race admitted work. Lifetime spans await only as a logical token, never a held mutex. Process exit drops the registry; no durable/cross-process lease is claimed.

Order mutations per fingerprint. Reports carry reviewed/committed revision; discard late UI refreshes using current flow generation. Confirm consumes its review before awaiting, cancel invalidates it, and stale/contended confirmations never auto-retry. UUID uniqueness, revision/head checks and content generation prevent duplicate appends/installations. If commit succeeds but refresh fails, show committed outcome plus fixed refresh error and reread; never repeat the mutation. Cancellation before installation prevents commit; after native commit it cannot claim rollback.

Catalog/annotation/resume panels focus their named section after `tick()`, announce through scoped `role="status"`, allow Escape/cancel before submission and restore the trigger. If the trigger disappears, focus surviving labelled row/result or library heading. Closing invalidates callbacks, not committed work; reader opening defers while its book's mutation lease is held. Pending confirmation disables duplicates. Eviction/removal controls are sibling buttons outside `button.book`, with distinct consequence copy and confirmations. Removed records expose no open/download/redownload, annotation-body or resume surface and state that retained local data/remote objects remain, with no M4 restoration/access.

---

## 6. Edge Cases, Spec Impact & Help Impact

### 6.1 Edge Cases

No canon state IDs exist to quote (OQ-14); UI assertions use feature-intrinsic states and existing focus styling rather than fabricated canon vocabulary.

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | Empty library, no conflicts or no usable remote progress | Named empty review/status, no confirmation or inferred choice; keep-local/cancel stays available, zero provider requests. |
| EC-02 | Storage/decoder failure, unknown IPC variant or poisoned lock | Fixed typed storage error, no IndexedDB fallback, no raw SQL/path/provider body/note in diagnostics. |
| EC-03 | Revision changes, pending capture appears or local row differs before commit | Whole publication writes nothing; distinguish stale revision, pending capture and local divergence. Fresh action rereads/replans. |
| EC-04 | One annotation conflicts while other metadata/highlights could apply | Defer whole publication, enumerate affected entities, no partial commits or applied publication label. Explicit annotation resolution is independent. |
| EC-05 | Reader active, queued save pending or mutation holds lease | Reader-busy/contended before mutation; release reader only after queued saves settle, invalidate callbacks, reread committed snapshot on open. |
| EC-06 | Stale annotation review, partial/duplicate head set, new concurrent head or reused UUID | Refuse without append/state/observation changes; no auto-retry, all alternatives required. |
| EC-07 | Deleted alternative or misleading declared time | Show deletion; null creation-time fact for tombstone, never infer editing device or select/rank by timestamp/UUID. |
| EC-08 | >128 reviewed heads or append exceeds 20,000 operations/8 MiB | Refuse journal-limit without truncation/pruning/loss; preserve durable alternatives. |
| EC-09 | Injected failure after row, observation, echo deletion or revision statement | Roll back entire owning transaction including outbox; observation never advances alone; reopen proves prior state. |
| EC-10 | Migration interrupted, trigger already exists, or reopen after acknowledgement | Failed attempt leaves v1 schema/data readable; next run migrates retained rows to v2, only later already-v2 rerun changes zero rows. Latest triggers explicitly replaced once; no reseed, sequence regression, duplicate bytes or changed reading state. |
| EC-11 | Metadata-only identity or legacy candidate | Explicit absent content; legacy candidate never grants Open. Live unobserved absent offers Download, observed absent Redownload; tombstone/conflict/capture suppress transfer. |
| EC-12 | Transfer cancelled, offline, corrupt, protected or stale during preflight | No installation/observations; named non-success and fresh confirmation. Single bounded body only; no automatic retry/fetch. |
| EC-13 | Concurrent downloads/redownloads or absent→present→absent ABA | Generation and expected-row CAS reject loser; never overwrite bytes or clear history. |
| EC-14 | Download committed, restart, network unavailable | Open reads native verified bytes and committed annotations/position offline. |
| EC-15 | Local-only import, empty outbox but no remote proof | Eviction refuses only-known-copy; no byte removal or implicit upload/verification request. |
| EC-16 | Provider switched, destination replaced, verification lost or late old-scope evidence arrives | Identity/epoch invalidates evidence; stale completion cannot mint proof; refuse eviction without deletion. |
| EC-17 | Another connection changes provider/content during eviction | Shared-database IMMEDIATE transaction and content CAS serialize; contention writes nothing, frontend flags do not authorize. |
| EC-18 | Explicit eviction succeeds | Only bytes become absent; metadata, state, annotations, observations, operations and outbox remain identical. |
| EC-19 | Single live head/local import confirmed for removal | Capture import before review and require exact nonempty heads; zero-head path is defensive native compatibility only (§5.1), not a post-capture fixture. Dedicated tombstone command, not conflict resolver; preserve bytes/notes/progress, no provider DELETE. |
| EC-20 | Globally removed book after restart, forged opening/state/export or later live projection | No user access/restoration; internal native identity reads retain exact rows. Catalog shows tombstone metadata only, fixed removed refusal at touched access boundaries. |
| EC-21 | CFI malformed, outside spine/DOM, invalid offset/assertion or resolver unavailable | No adoption or section-start fallback/fetch; destroy validator and distinguish invalid-locator/unavailable. |
| EC-22 | Resume selection/head/state/content changes after validation | Native exact selection/revision/generation CAS refuses without change; old target proof cannot authorize different CFI. |
| EC-23 | Remote pace differs, local state absent or CFI unchanged | Copy only CFI, preserve pace (225 only for genuine canonical absence); unchanged CFI no-op. No immediate operation; later capture parents this device only. |
| EC-24 | Multiple heads per device, null/tombstoned progress or one usable position | Preserve complete head facts, exclude unusable candidates, no preselection or mandatory remote-choice panel when not needed; keep-local never writes. |
| EC-25 | Panel dismisses, initiating row vanishes or reader transition starts during await | Consume review, invalidate late callbacks, settle work/leases, focus surviving result/heading; no reopen/retry by late completion. |
| EC-26 | Keyboard pending/error/cancel states | Named panel/status, focus-visible buttons, no nested controls, Escape/cancel and focus return; distinguish cancellation intent from committed success. |
| EC-27 | M3 journal success with M4 deferral, or commit then refresh failure | Preserve journal-only label and original three outcomes; independent M4 result, never applied by inference or mutation replay. |

### 6.2 Spec Impact

The trigger fires: user-visible projection/reviews, lifecycle, tombstone access policy and explicit resume change, with additive typed IPC. However `docs/canon/spec/` has no slices, hence no legal domain/heading anchor or verbatim old claim. **No `spec-deltas` are fabricated.** The gap and claims to reconcile at bootstrap are recorded in §8. Validator **NOT VALIDATED — exit 2** on 2026-12-14 (PyYAML unavailable; canon directory also absent); this is neither a pass nor an assertion that the trigger did not fire.

Help Impact evaluated immediately afterwards: no existing user-facing help/onboarding/FAQ/tutorial/release-notes pages document these behaviors. `help-root` is undeclared, so discovery falls back to `docs/help/`, which is absent. Engineering/design documents are not help pages; §6.3 is omitted because its artifact-driven trigger does not fire.

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

Use grouped, table-driven scenarios, not one implementation test per acceptance row. Pure TypeScript and injected orchestration run in Vitest; native units run in Rust library tests. DOM/engine/component assertions belong in Playwright, not a nonexistent Vitest DOM harness. Test descriptions below are planned evidence, not executed results.

- [ ] `materialization-contract.ts / native serde types` — Round-trip every §5.1 request and outcome using camelCase/kebab-case and the `{input}` envelope; reject invalid fingerprints/UUIDs, negative/fractional/unsafe revisions or generations, duplicate heads and malformed structures as typed `invalid-request` without echoing sentinel note/path/SQL/provider text. Test valid 128 versus structurally valid 129 heads (`refused/journal-limit`) and `2^53-1` versus overflow. Table-test first-failure precedence from §5.1, including malformed over-limit arrays before journal limits; accept only the closed enum, including `annotation-conflict` and distinct `not-recoverable` / `evidence-stale` (NFR-01/07).
- [ ] `book-materialization.ts / materialization.ts` — Plan metadata plus two sole-head annotations and their observations as one publication, retaining local CFI/WPM; already observed equal values produce unchanged. Ambiguous annotation heads yield whole-publication `deferred/annotation-conflict`; divergent or omitted changed annotations also prevent the entire plan under §5.1 guards, name affected entities and advance no observation. A sole book tombstone retains data; competing heads and a later live head cannot silently restore hidden content (FR-01/02/03/20; EC-03/04/20).
- [ ] `persistent.ts` — Strengthen fake storage to hold actual canonical rows and compare expected values semantically, including absent versus default state; matching guards commit all changes/observations and suppress only owned echoes. Inject changed revision, row, pending capture and storage failure; every failed attempt leaves the complete snapshot identical and requires a newly read plan (FR-01/02/03; EC-02/03/09).
- [ ] `materialization-contract.ts / foreground status composition` — For applied, unchanged and each named deferred/refused reason, emit one result per intended entity and a publication result consistent with all its entities. Preserve M3's nine states, three outcome fields, journal-only label and optional-not-evaluated semantics; reject unknown variants and never infer applied from convergence or successful transfer (FR-04; EC-27).
- [ ] `annotation-review.ts` — With live and deleted concurrent heads, return all identifiers, anchors/quotes/notes, exact book/highlight head sets and revision, with no chosen alternative; a sole head produces no conflict. Provenance uses only operation ID, causal parents and declared creation time (null for deletion), never inferred device/trusted edit time or preferred timestamp/UUID. Test reordered inputs, forged/duplicate/partial heads and stale review without append/retry (FR-06/07/08/09; EC-01/06/07).
- [ ] `annotation-review.ts resolution planning` — Selecting a displayed live value (all Highlight fields semantically equal) or its explicit deletion creates one fresh operation with exactly the complete reviewed parents, including deletion when no head is already deleted. Edited text, anchor, quote or timestamp matching no reviewed live value is `refused/invalid-selection` with no append/state change; no editing workflow exists. Reject reused operation IDs, wrong publication/highlight and missing parent; structurally valid 129 parents, 20,001 operations or more than 8 MiB return `refused/journal-limit` without pruning. Valid boundary fixtures remain accepted (FR-08/09; EC-06/08; NFR-01).
- [ ] `catalog-availability.ts / remote-catalog.ts` — Cross product present/absent/unknown/legacy-candidate, live/conflict/tombstone, observed/unobserved and pending capture. Present nonremoved content alone can open; eligible unobserved absence downloads; eligible observed absence redownloads; hidden/conflicted/pending states suppress transfers with fixed reasons. Empty catalog and read failure grant no permission, body reads or provider requests (FR-10/11/13/22; EC-01/02/11).
- [ ] `content-lifecycle.ts` — Produce distinct eviction and global-removal confirmation plans with retained-data consequences and sibling-control intent; valid current evidence permits byte-only eviction, while local import without evidence is only-known-copy, other missing proof is not-recoverable and wrong identity/epoch is evidence-stale. Table-test pending work/capture, active reader, absent/already-present, removed/conflict and stale expected state; no failure starts transfer or implicit verification (FR-15/16/17/18/19/20/21/22; EC-15/16/18).
- [ ] `selected-book.ts / materialization-session.ts transfer orchestration` — Explicit confirmation retrieves one bounded body, validates fingerprint/size/EPUB/rights and chooses initial install versus redownload without clearing observations. With controlled promises, the existing injected application cancellation/flow generation is checked after transfer/preflight and before install/redownload dispatch; cancel/offline/timeout/preflight failure or stale selection before dispatch never invokes installation or automatic retry. Count ≤1 body per action and zero before confirmation; cancellation after synchronous native dispatch cannot revoke a committed install or report rollback, and ownership remains held until settlement (FR-12/14/21/22; EC-12/13/25; NFR-05/09).
- [ ] `materialization-session.ts / storage.ts` — Assert gate → migration → settled bounded capture → fresh review snapshot → mutation → refresh ordering. An empty outbox before migration/capture is insufficient; capture failure or pending capture defers. Commit-success/refresh-failure keeps the committed outcome and rereads only, never replays mutation; consumed review/flow generations invalidate late callbacks (FR-03/04/05/09/14/26; EC-02/03/25/27).
- [ ] `reader-session.ts / inactive-highlights.ts` — Acquire JS gate and native reader lease before canonical reads; invalidate old callbacks and retain ownership until queued successful and rejected saves settle. A held reader or unsettled save blocks mutation; reopening after mutation takes a fresh lease and committed snapshot, never an old closure. Acquisition/read/save failure follows paired cleanup without premature release (FR-05/26; EC-05).
- [ ] `resume-review.ts` — Retain all usable heads per device and complete head facts including unusable heads; expose device ID, CFI, declared readAt, revision and keep-local without selection or timestamp/distance ranking. Zero/one usable position avoids a mandatory remote-choice panel; null/tombstoned/malformed CFI is not an invented candidate. Keep-local/cancel plans no write or request (FR-23; EC-01/24).
- [ ] `resume-review.ts / materialization-session.ts adoption planning` — Valid resolved selection copies only its exact stored CFI, preserves local WPM/highlights/history/observations and stages ordinary later capture rather than immediate progress append. Unchanged CFI is no-op; canonical absence alone permits 225 WPM. Resolver invalid/unavailable, absent/mismatched bytes, changed head/state/generation/revision and active reader prevent adoption. Cancel via the existing application flow token while resolveLocator is pending, await owned work, check that token before adoption dispatch and destroy in finally before lease release; no invented validator cancellation method, retry or fetch (FR-24/25/26; EC-21/22/23).
- [ ] `native-repository.ts / native-library.ts / native-state.ts` — Validate every successful and rejected §5.1 reply, including raw bounded ArrayBuffer, nullable state, catalog, lease and report. Unknown codes/variants, corrupt binary/JSON and missing required fields become fixed storage-error; native rejection never touches IndexedDB. Body-read spies prove zero reads for catalog/eligibility and at most one for an action (FR-10/11/13; EC-02; NFR-05/07).
- [ ] `reader_lease.rs` — Native-generated scoped token admits one reader or mutation per book, permits independent books and returns reader-busy versus contention. Forged, expired, wrong-book/window/mode tokens fail; duplicate release returns false, foreign release is invalid-request. Admission/release and window teardown cannot free ownership before admitted work settles; poisoned lock yields sanitized storage-error (FR-05/17/26; EC-02/05).
- [ ] `content_store.rs evidence policy / sync_provider.rs` — Exact hash/size-verified native read in the current approved configuration/epoch can mint evidence; upload acknowledgement, journal convergence, caller boolean or audit timestamp cannot. Switch/disconnect/destination replacement/verification loss or corrupt/missing object invalidates proof, including late old-epoch completion; no evidence creation installs a local body (FR-15/17; EC-15/16).
- [ ] `resume-review.ts capture composition / domain dependency boundaries` — Capture after successful adoption parents only this device's observed progress, preserving source and all other-device heads and stored local pace; no capture for unchanged CFI and no adoption-derived operation after refusal. Import assertions for pure planners reject runtime Svelte/Tauri/SQLite/provider-SDK dependencies, using a deliberately forbidden fixture to prove the check detects violations (FR-25; EC-23; NFR-08).

### 7.2 Integration tests

For every command below, pair adapter serialization/response-validation fixtures with Rust handler/store tests: success must match §5.1 exactly, malformed input/untrusted caller must produce the existing fixed `{code,message}` rejection, and expected non-success must use the declared outcome shape. These are repository-level boundaries, not claims of installed Tauri IPC. Use temporary on-disk databases, separate connections, injected sender failures and controlled promises/barriers; no sleeps, real credentials or live providers.

- [ ] `acquire_book_lease / release_book_lease + reader_lease` — Acquire reader and mutation leases separately, release successfully and reacquire. Table-test reader-busy, mutation contention, duplicate/foreign/cross-window release and wrong-mode tokens; hold admitted work across teardown/release and prove no replacement owner enters until settlement. Publication-frame calls are authorization-rejected (EC-05).
- [ ] `write_leased_reading_state + reading_store` — Valid reader lease saves/stages state and returns `{saved:true}`; mutation/expired/foreign token and hidden publication refuse without row/outbox changes. Trigger failure rolls back save and staging together; delayed failed save must settle before lease release and mutation admission (FR-05; EC-05/09).
- [ ] `read_publication_v2 / read_reading_state_v2 + library_store/reading_store` — Installed live publication returns exact binary bytes and committed state; genuine missing state returns null. Absent bytes, hidden identity, decoding/SQL failure and untrusted caller produce §5.1 typed rejection, not empty book/default state or IndexedDB fallback. After close/reopen with provider sender disabled, read installed bytes/position/highlights successfully with zero provider calls (FR-13; EC-02/14/20).
- [ ] `list_materialization_catalog / list_library + content_store` — Empty, present, absent and removed fixtures yield exact revision/pendingCapture/CatalogItem envelopes; old list_library retains BookMetadata[] shape and contains only present/nonremoved entries. Trace catalog SQL and repository reads to prove no BLOB selection or notes; corrupt rows/storage failure reject safely instead of granting actions. Journal-only tombstones without metadata remain in the existing causal review, not fabricated CatalogItems (FR-10/11; EC-01/02/11; NFR-05).
- [ ] `apply_sync_publication + materialization_store live transaction` — Apply changed metadata and two annotations (including deletion) together; observations advance to their exact stored operations, own echoes disappear and revision advances once, CFI/WPM/unrelated rows stay equal. Replay after fresh read is unchanged. Changed revision/expected rows/outbox, omitted annotation, ambiguous head or caller-forged payload writes nothing and names the reason; no partial entity may be called applied (FR-01/02/03/04; EC-03/04).
- [ ] `apply_sync_publication tombstone + hidden-access boundaries` — Sole remote tombstone hides local and remote-only identities while retaining exact bytes/notes/state/observations except the intended book observation; last causal live metadata supplies remote-only metadata. Ancestorless tombstone remains journal-only. Conflict, forged metadata and later live projection cannot hide/restore implicitly. Reopen and verify crate-private identity reads succeed while reached old/v2 read/write/migration/export access rejects safely (FR-20; EC-20).
- [ ] `resolve_sync_annotation + materialization_store` — Review H1/H2, choose the displayed live value or its explicit deletion (also when neither head is deleted), commit one fresh highlight operation with exactly those parents and atomic value/observation/echo/revision updates. Preserve unrelated highlights, CFI/WPM and device heads. With otherwise current guards, an edited text/anchor/quote/timestamp matching no reviewed live alternative returns `refused/invalid-selection` and leaves the full snapshot unchanged. Added/replaced/omitted/duplicate head, changed book/revision/state, reused UUID, pending capture, removed/conflicted book or journal limit returns the §5.1 named outcome/typed error without append or automatic retry; valid over-limit input is `refused/journal-limit` (FR-06/07/08/09; EC-06/07/08).
- [ ] `install_sync_content + selected-book preflight` — Explicit live unobserved head selection transfers/preflights outside SQL, then installs one ≤50 MiB hash/size-matched EPUB and observes only that book atomically. Wrong hash/length, malformed base64, zero/over-limit body, protected/unsupported EPUB, already-present, conflict, removed, new outbox/revision/row or foreign lease leaves prior rows/history intact; initial install still refuses observed absence (FR-12/14; EC-11/12).
- [ ] `redownload_sync_content + content_store` — Evict → reopen → redownload at fresh displayed revision/head → offline reopen preserves exact metadata, notes/position, all observations and device histories while only content/generation changes. Missing metadata/history, present/removed/conflicted/pending capture and stale expected absence refuse without clearing observations or starting an ineligible transfer (FR-21/22; EC-11/14).
- [ ] `install_sync_content / redownload_sync_content concurrency` — Two contenders use the same snapshot; first commits, second loses through authoritative lease/CAS. Also use separate native connections with fresh valid admissions to change revision/content and exercise absent→present→absent ABA; old generation never authorizes overwrite, duplicate install or history reset. Busy/locked yields deferred/contention and no write (EC-13).
- [ ] `verify_sync_recoverability + sync_provider/sync_http` — Explicit confirmation acquires the existing `acquire_sync_session` ticket and sends its caller-bound `runId`; injected trusted native sender verifies exact immutable fingerprint/length and current configuration to mint evidence only, without installation. Cancel pending admission by the existing request-ID convention and admitted work through `cancel_sync_run` / `ForegroundCancellation.cancel({runId})`; pause sender/validation and cancel before final evidence admission, then release the reply: `refused/cancelled`, zero evidence writes, ownership held until settlement. Inject clock expiry at the 60-second total deadline for typed `timed-out`, known offline for `refused/offline`, and disconnect/switch for typed `stale-session` (or `stale-review` when the durable review guard changed); corrupt/missing bodies and fixed provider errors grant no proof. Prove ticket-then-SQLite admission orders cancel-before-write versus commit-before-cancel: committed evidence and applied result stand. Finish settled work with existing `finish_sync_run`: completed verification uses `deferred` without journal success, cancellation `cancelled`, error `failed`; manual sync cannot overlap. Assert production TLS, no redirects, 10-second connect bound and no locks across await; do not weaken HTTPS-only policy for a plain-HTTP fixture (FR-15; EC-12/16; NFR-09).
- [ ] `evict_sync_content + provider/content CAS` — Current evidence, matching rows/generation, inactive reader and empty outbox remove only data and increment generation, preserving metadata/state/notes/history/journal/outbox. Table-test only-known-copy, not-recoverable, evidence-stale, pending capture, reader-busy and changed rows/revision; each removes nothing. Separate-connection provider switch/content change and held IMMEDIATE lock prove transactional authority, no stale frontend eligibility shortcut (FR-16/17; EC-15/16/17/18).
- [ ] `remove_sync_publication + book tombstone append` — Exercise imported local identity after bounded capture, ordinary single live head and complete multihead review; dedicated command appends exactly one tombstone with exact parents/observation and hides, retaining all bytes/notes/state and other history. Ordinary imports require exact nonempty reviewed heads; empty/partial sets refuse without change. Separately construct a history-free legacy/native metadata fixture with no book observation, capture or outbox: zero-head removal appends one parentless tombstone solely as defensive native compatibility, never a UI/post-capture workflow or erased-history fixture. Fresh already-removed review is unchanged; stale replay, reused UUID, divergence/outbox/lease/limit failure makes no change (`journal-limit` for valid over-limit heads/append). Sender spy proves zero provider requests including DELETE; existing multihead resolver remains unchanged (FR-18/19/20; EC-19/20).
- [ ] `adopt_sync_resume + materialization_store/capture` — After local exact-target validation, adopt only selected stored CFI under mutation lease, advance revision once, preserve WPM/highlights/operations/observations and retain state-trigger capture. Subsequent capture emits local-device parents only; canonical absent state uses 225 after migration, unchanged CFI produces no staging. Change selected device head set/operation/CFI, state, generation, visibility, revision or outbox after validation: refuse with no mutation/retry; caller `valid:true` cannot replace the trusted engine seam (FR-23/24/25/26; EC-22/23/24).
- [ ] `content_store::migrate + all store openers` — Open fresh/v1/v2 databases through library, reading and sync entry points; preserve byte hashes, identities, reading rows, journal/observations, acknowledged and pending sequences. Copy each BLOB once to generation-0 content, remove old BLOB column, replace all four changed triggers and seed v1 only once; subsequent v2 reopen changes zero rows/sequence. Corrupt source hash/length or injected DDL/copy/trigger/version failure rolls schema/data/version back and leaves v1 readable; after removing the injected fault, the next run actually migrates retained v1 rows and commits version 2, and only a later already-v2 rerun changes zero rows/sequence (FR-10; EC-10; NFR-04).
- [ ] `materialization_store all mutations + failure/contention matrix` — For projection, annotation, install, redownload, eviction, removal, adoption, evidence persistence and leased save, inject failures after each reachable row/observation/append/echo/revision statement and compare full logical database snapshots before/after reopen. Assert zero partial commits; SQLite busy/locked is contention for mutations, other SQL/decoding/poisoned-lock errors are sanitized storage-error. Semantic expected equality accepts reordered serialization but distinguishes null/default state (EC-02/09/17; NFR-02/03/08).
- [ ] `App / materialization-session / reader-session composition` — Controlled awaits prove migration/capture settles before review, both gates precede reads, queued saves including rejection settle before release, and new reader reads post-projection/adoption state. Cancel/dismiss, disappearing row, provider change or reader transition invalidates callbacks and never reopens/replays; committed mutation plus failed refresh shows committed outcome with refresh error and rereads only. Assert no SQL transaction or synchronous registry lock held during sender/engine await (FR-05/09/14/26; EC-05/25/27).
- [ ] `engine.ts LocatorValidator + ResumeReview (Playwright Chromium/WebKit)` — Real pinned-engine EPUB fixtures resolve valid point/range CFI offline; malformed/package/spine/DOM/offset/assertion-invalid or unavailable resolver never adopts, falls back to section start or fetches. Spy destroy/resource teardown on success, failure and cancellation before mutation lease release; pending validation blocks opening and stale validation cannot authorize a different locator. Preserve local stored pace and start a fresh navigation-jump sample (FR-24/25/26; EC-21/22/23).
- [ ] `RemoteCatalog / AnnotationReview / ResumeReview / App lifecycle controls (Playwright Chromium/WebKit)` — Group named empty, choice, pending, failure and completion states: revision/head/provenance/locator display, no preselection, keep-local, sibling non-nested open/evict/remove controls and distinct confirmations. Keyboard open/confirm/cancel/Escape, disabled duplicate confirm, scoped status announcements and existing focus-visible outline must pass for every panel. Restore trigger or surviving result/heading when removed; late completion never restores a dismissed panel. Removed records expose no bytes/notes/resume/open/download/redownload. Observe IPC plus page routes: zero transfers until explicit confirmation and zero requests for listing/review/eligibility/removal (FR-06/07/11/18/20/23; EC-01/07/24/25/26; NFR-06/09).
- [ ] `native-repository / lib.rs registration / strict E2E IPC mocks / SyncStatus` — Cover all 14 additive command success/error envelopes, trusted-window rejection and legacy M3 boolean/string contracts without silently replacing shapes. Extend strict invoke switches for reached commands; unknown names still throw. Inject sentinel provider body, SQL, sensitive path and note into failures/unknown replies: adapters/rendered diagnostics expose none. Render applied/unchanged/deferred/refused M4 independently of all original M3 rows and journal-only success; commit-then-refresh failure never repeats a command (FR-04; EC-02/27; NFR-07).

**Verification and audit.** Run focused Vitest suites then `npm test`, `npm run check`, production build, Chromium/WebKit Playwright and `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`; use existing tooling/evidence scripts for import/registration/evidence checks. Pre-existing rustfmt drift in four untouched files is not an M4 whole-tree formatting gate; check touched Rust files without unrelated rewrites. NFR-01 is covered by boundary/limit fixtures; NFR-02/03 by rollback, contention and reopen; NFR-04 by migration; NFR-05 by body spies/SQL trace; NFR-06 by both browser engines; NFR-07 by reason/sentinel checks; NFR-08 by import assertions/native mutation matrix; NFR-09 by provider/IPC/route spies. Browser reload plus native store reopen are complementary evidence, not installed-runtime restart proof. No source tests were executed in this documentation-only QA pass.

Coverage model: FR-01–26 each map to a unit group above and at least two acceptance rows below; all 14 §5.1 commands have success/error integration coverage. EC-01–27 are explicitly referenced above. §6.2 is neither edited nor test-targeted. OQ-27–32 are resolved and incorporated into these groups; OQ-33 remains canon-deferred. This status is **review**, not operator approval.

### 7.3 Acceptance tests

<!-- OWNER: sp-pm (initial draft), sp-qa (enrichment).
     Map each FR to at least one acceptance test.
     "Existing tests affected" lists tests that must break or be updated
     because the FR changes existing behaviour. Leave blank for net-new behaviour. -->

<!-- CANON ABSENT — no ${docs-root}/canon/ui-design-bible.md found.
     Ask the project owner to establish the UI canon to enable compliance gating. -->

UI-visible FRs in this spec: FR-04, FR-05, FR-06, FR-07, FR-09, FR-10, FR-11, FR-12, FR-13, FR-14, FR-16, FR-17, FR-18, FR-19, FR-20, FR-21, FR-22, FR-23, FR-24 and FR-26. Because the canon file is absent, their rows assert feature-intrinsic behaviour against the existing surfaces — `src/RemoteCatalog.svelte` (catalog availability, annotation review, lifecycle controls and confirmations), `src/SyncStatus.svelte` (outcome rows and named reasons), `src/App.svelte` (`section.library`, `button.book` whole-row control, `section.reader` and the existing `role="alert"` notice) and the shared `src/style.css` `button:focus-visible`/`button:disabled` rules — rather than canon tokens; canon compliance stays advisory until the bible exists.

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | A validated projection for one publication with one book head and two unambiguous highlight heads, no reader session and no pending outbox | The guarded application runs | Every metadata and reading-state change is committed together with its observed-version update in one combined native transaction for the publication, a post-commit read returns every intended change, and the publication projection is reported applied exactly once | `src-tauri/src/sync_store.rs` per-type apply tests; `src/lib/sync/persistent.test.ts` fake-storage contract |
| FR-01 | The same projection where the expected local value of the second highlight changed between planning and commit | The guarded application runs | The combined publication transaction rolls back, no metadata or reading-state change commits and no observation advances, the publication projection is reported deferred with reason `local-divergence` and the changed highlight named, and it is never reported applied | `src/lib/sync/persistent.test.ts`; `src-tauri/src/sync_store.rs` |
| FR-02 | A remote tombstone for one highlight that is currently materialized | The projection commits | The highlight is removed from reading state in the same transaction that records the tombstone as observed, the tombstone remains in the journal, and the outbox contains no entry attributable to the projection | `src/lib/sync/materialization.test.ts`; `src-tauri/src/sync_store.rs` echo tests |
| FR-02 | A projection whose observation already equals the applied operation | The projection is attempted again | No state write, observed-version change or duplicate outbox entry occurs, and reading state is byte-identical | `src-tauri/src/sync_store.rs` |
| FR-02 | A projection transaction is forced to abort after writing reading state | The native transaction drops on the forced SQLite failure | The reading-state write, observed-version update and echo removal are all rolled back, and no outbox entry attributable to the projection remains | `src-tauri/src/sync_store.rs` forced-failure pattern |
| FR-03 | A projection planned at revision R | The journal revision is R+1 at commit because a new head arrived | The transaction returns stale revision, writes nothing, and a re-plan over the new revision yields a fresh projection instead of reusing the reviewed one | `src/lib/sync/persistent.test.ts` revision-guard tests |
| FR-03 | A projection planned while reading state was S | A reader save changes reading state to S′ before commit | The outcome is local divergence, no row changes, and the queued save remains the committed state | `src/lib/sync/inactive-highlights.test.ts` |
| FR-03 | A projection planned while a local edit sits in the outbox | The commit runs | The outcome names pending capture, writes nothing, and the staged edit and its outbox entry remain unchanged | `src-tauri/src/sync_store.rs` outbox-guard tests |
| FR-04 | A run where publication A's projection applies completely and an ambiguous highlight head in publication C makes C's whole projection defer with `annotation-conflict` | `src/SyncStatus.svelte` renders the result | The journal row still reads `Synchronized (journal only)`, the materialization rows report A as applied only after its observed version advanced and report C as deferred with the named `annotation-conflict` reason, and no publication with an uncommitted intended change is reported applied | `src/lib/sync/foreground-status.test.ts`; `e2e/foreground-sync.spec.ts` |
| FR-04 | A run where every entity defers | `src/SyncStatus.svelte` renders the result | It reports zero applied, lists each deferred entity with its named reason, and presents no status or label derived from journal convergence as reading-state application | `e2e/foreground-sync.spec.ts` |
| FR-04 | A materialization result composed with the existing M3 foreground outcome | The status formatter builds the rows rendered by `src/SyncStatus.svelte` | The existing `Journal`, `Book files` and `Reading state` rows remain with the journal row still reading `Synchronized (journal only)`, the new per-entity rows are additive, and the existing `application: 'not-applied'` value and journal-only label are unchanged | `src/lib/sync/foreground-status.test.ts` (fixed `application: 'not-applied'`) |
| FR-05 | A publication open in the reader with queued saves unsettled | An explicit foreground materialization attempt targets that publication | The materializer defers with reason `reader-busy`, performs no native write and leaves the outbox unchanged, and no background scheduler or automatic retry on reader close is started | `src/lib/sync/inactive-highlights.test.ts` |
| FR-05 | A publication that was open when a remote projection committed | The reader opens the publication again in `src/App.svelte` `section.reader` | The reader loads the committed post-projection state, not the snapshot captured before the projection | `e2e/reader.spec.ts` |
| FR-06 | A publication with two concurrent highlight heads | The annotation review opens in `src/RemoteCatalog.svelte` | Both alternatives list anchor (locator and quoted excerpt), note text, all current head identifiers and the displayed journal revision; no alternative is preselected and no radio or button carries a chosen state | `e2e/catalog-conflict.spec.ts` (book-only review today) |
| FR-06 | A publication whose highlight has one head and no contention | The annotation review opens in `src/RemoteCatalog.svelte` | That highlight is absent from the review and no resolution control is rendered | `e2e/catalog-conflict.spec.ts` |
| FR-07 | Two alternatives whose operations share a declared creation timestamp | The annotation review renders in `src/RemoteCatalog.svelte` | Each alternative shows its operation identifier, declared creation time and causal parents, labelled as declared metadata, with no ordering, badge or recommendation derived from them | — |
| FR-07 | A review with two alternatives where one arrived later | The annotation review renders in `src/RemoteCatalog.svelte` and the user tabs to the first focusable control | Alternatives are ordered deterministically by operation identifier, no alternative is preselected from arrival order or timestamp, focus starts on the annotation review section (`tabindex="-1"`, matching `src/SyncSettings.svelte`) rather than an alternative control, and the first focused `button` shows the `src/style.css` `button:focus-visible` outline | — |
| FR-08 | A confirmed review at revision R over heads H1 and H2, selecting the displayed live H2 value | Resolution commits | Exactly one highlight operation is appended with parents H1 and H2, reading state shows H2's live value, the observed version equals the new operation and the outbox has no echo | `src-tauri/src/sync_store.rs` highlight-apply tests |
| FR-08 | A review over reviewed heads where no current alternative is a deletion | Deletion is explicitly selected and confirmed | Exactly one highlight operation is appended with parents equal to the reviewed heads, the highlight is removed from reading state, the observed version equals the new operation and the outbox has no echo | Rust materialization-store tests |
| FR-08 | A confirmation whose proposed highlight value has edited text, anchor, quote or timestamp that matches no reviewed live alternative and is not its deletion | Resolution is submitted | It is refused with reason `invalid-selection`, appends no operation, changes no highlight value and leaves reading state unchanged | `src-tauri/src/sync_store.rs`; Rust materialization-store tests |
| FR-08 | A confirmation over heads H1 and H2 whose parent list omits a reviewed head | Resolution is submitted | The transaction refuses it, appends no operation and leaves reading state unchanged | `src-tauri/src/sync_store.rs` |
| FR-09 | An annotation review presented at revision R | A third head arrives and the user confirms the old review | The confirmation is refused as stale without writing and `src/RemoteCatalog.svelte` requires a fresh review | `src/lib/sync/book-conflict.test.ts` stale-review pattern |
| FR-09 | A stale confirmation was refused | The user activates Cancel and reopens the annotation review in `src/RemoteCatalog.svelte` | The new review is bound to the new revision and head set, and no operation was appended between refusal and reopening | `src/lib/sync/journal.test.ts` |
| FR-10 | An upgraded database with existing book rows, bytes and reading state | The availability migration runs | Every publication is recorded content-present with bytes and reading state intact, and catalog entries expose causal status and content availability as separate fields | `src/lib/sync/catalog-availability.test.ts`; `src/lib/sync/catalog-presentation.test.ts`; `src-tauri/src/library_store.rs` list tests |
| FR-10 | A publication whose content record is absent | The catalog lists it and `src/RemoteCatalog.svelte` renders the row | The entry returns metadata and availability without selecting publication BLOB bytes, and the row renders availability independently of causal status | `src-tauri/src/sync_store.rs` snapshot tests; `src/lib/sync/catalog-presentation.test.ts` |
| FR-10 | The availability migration is interrupted by a forced SQLite failure after its versioned schema change starts | The store is reopened and the migration is run again | No publication is partially migrated, existing rows, bytes and reading state remain readable from the previous schema, the next run migrates the retained v1 rows and commits version 2, and only a subsequent rerun on the already-v2 store changes zero rows | `src-tauri/src/library_store.rs`; `src-tauri/src/sync_store.rs` migration tests |
| FR-11 | A remote-only publication: metadata known, content record absent | The row renders in `src/RemoteCatalog.svelte` | The row shows a remote-only availability label, exposes Download as its own `button` with the `src/style.css` `button:focus-visible` outline, and renders no Open control | `src/lib/sync/catalog-presentation.test.ts`; `e2e/catalog-conflict.spec.ts` |
| FR-11 | A publication whose content is present but whose causal status is tombstone or conflict | The row renders in `src/RemoteCatalog.svelte` | Availability and causal status appear as two independent labels and neither is derived from the other | `src/lib/sync/catalog-presentation.test.ts` |
| FR-11 | A metadata-known publication whose content is absent and whose observed history is ineligible | The row renders in `src/RemoteCatalog.svelte` | No Download or Open control is rendered, and a fixed unavailable label derived from the additive materialization result names the reason without offering a transfer or borrowing the journal-only success label | `src/lib/sync/catalog-availability.test.ts` eligibility predicate; `src/lib/sync/catalog-presentation.test.ts` |
| FR-12 | A live remote-only publication and a download selection bound to displayed revision R | The download completes and commits | Fingerprint and size match the reviewed selection, content availability becomes present, and `src/RemoteCatalog.svelte` and `src/App.svelte` `section.library` refresh so the row becomes openable through the existing `button.book` control | `src/lib/sync/selected-book.test.ts`; `src-tauri/src/sync_store.rs` insert-guard tests |
| FR-12 | Downloaded bytes whose fingerprint does not match the reviewed publication | Installation is attempted | No catalog row and no content record are created, and `src/RemoteCatalog.svelte` reports the mismatch without automatic retry | `src/lib/sync/selected-book.test.ts` |
| FR-13 | A publication installed through selective download, with all provider routes unavailable | The native store is reopened and, after a Playwright reload with provider routes blocked, the publication is opened from `src/App.svelte` `section.library` | It renders in `src/App.svelte` `section.reader` from locally stored bytes with its committed reading position and highlights, and 0 provider requests are made | `src-tauri/src/reading_store.rs` reopen tests; `e2e/reader.spec.ts` |
| FR-13 | A publication whose content record is absent, with the network unavailable | The user activates its row in `src/App.svelte` `section.library` | The application reports unavailable content in the existing `role="alert"` notice and never fabricates an empty or partial reading surface or starts a provider request | `e2e/reader.spec.ts` |
| FR-14 | An in-flight download of a large publication | The user cancels from the download control in `src/RemoteCatalog.svelte` | The transfer stops, no catalog row or content record commits, and the outcome in `src/SyncStatus.svelte` reads cancelled with a fresh selection required and no automatic retry | `src/lib/sync/selected-book.test.ts` deferral cases; `e2e/catalog-conflict.spec.ts`; `e2e/foreground-sync.spec.ts` |
| FR-14 | A download selection bound to revision R | The journal revision changes before commit | The commit is refused as stale, no content record or catalog row remains, and `src/SyncStatus.svelte` does not report the transfer as installed | `src/lib/sync/selected-book.test.ts`; `src-tauri/src/sync_store.rs` |
| FR-15 | A publication whose bytes were verified and synchronized under provider configuration P | Eviction eligibility is evaluated | The content record carries recoverability evidence scoped to P and the publication is eligible | — |
| FR-15 | Recoverability evidence recorded under provider configuration P | The active provider, destination or verification state changes | The evidence is invalidated and the publication is not eviction-eligible until a verified copy is confirmed again | — |
| FR-16 | An eviction-eligible publication with committed annotations and reading progress | A confirmed eviction commits from `src/RemoteCatalog.svelte` | Only cached content bytes are removed; metadata, highlights, position, observations and journal operations are unchanged, `src/RemoteCatalog.svelte` shows content absent, and no tombstone or outbox entry is created | `src-tauri/src/sync_store.rs` apply/insert guards |
| FR-16 | A confirmed eviction | A pending outbox entry is found at commit | The transaction refuses, removes nothing, and reports pending local work with no bytes removed | `src-tauri/src/sync_store.rs` |
| FR-17 | A publication imported locally and never synchronized | Eviction is requested from its `src/RemoteCatalog.svelte` row | It is refused with reason `only-known-copy`, no bytes are removed, and the fixed reason is shown with no confirm control | — |
| FR-17 | A publication with an active reader session and valid recoverability evidence | Eviction is requested from `src/RemoteCatalog.svelte` | It is deferred with reason `reader-busy`, no bytes are removed, and `src/SyncStatus.svelte` shows the named reason | `src/lib/sync/inactive-highlights.test.ts` reader-busy cases |
| FR-17 | A downloaded publication whose recoverability evidence is absent | Eviction is requested from `src/RemoteCatalog.svelte` | It is refused with reason `not-recoverable`, no bytes are removed, the fixed reason is shown in `src/RemoteCatalog.svelte`, and no transfer or provider request starts | — |
| FR-17 | A publication whose recoverability evidence was recorded under a different provider configuration or verification epoch | Eviction is requested from `src/RemoteCatalog.svelte` | It is refused with reason `evidence-stale`, no bytes are removed, the fixed reason is shown in `src/RemoteCatalog.svelte`, and no transfer or provider request starts | — |
| FR-18 | A library row whose content is present and whose causal status is live | The library renders the row in `src/App.svelte` `section.library` and its entry in `src/RemoteCatalog.svelte` | Remove downloaded copy and Remove from synchronized library appear as distinct `button` controls with distinct consequence copy, each rendered outside the whole-row `button.book` opening control, focused through the `src/style.css` `button:focus-visible` outline and not nested inside the opening control; no Download or Redownload control appears while content is present and live | `e2e/catalog-conflict.spec.ts` row controls |
| FR-18 | The global removal action | The user activates it in `src/RemoteCatalog.svelte` | A confirmation states the tombstone scope, non-deletion of remote objects and retention of local data, and activating Cancel leaves the library and journal unchanged and returns focus to the invoking control | `e2e/catalog-conflict.spec.ts` |
| FR-18 | The eviction action | The user activates Remove downloaded copy in `src/RemoteCatalog.svelte` | A separate confirmation states that only cached bytes are removed and metadata, annotations and reading state remain, and activating Cancel leaves bytes and library unchanged | `e2e/catalog-conflict.spec.ts` |
| FR-19 | A live publication whose complete current head set was reviewed at revision R | Global removal is confirmed in `src/RemoteCatalog.svelte` | Exactly one book tombstone is appended with parents equal to the reviewed heads, the observed version is updated, and no local byte deletion or provider delete request occurs | `src-tauri/src/book_conflict.rs` remote-only resolver tests (2–128 competing heads) stay unchanged; the new tombstone path is not that resolver |
| FR-19 | A global removal confirmation presented before a new head arrived | The transaction runs after the new head | It is refused as stale, no tombstone is appended, and `src/RemoteCatalog.svelte` requires a fresh review | `src/lib/sync/book-conflict.test.ts` |
| FR-19 | An ordinary imported publication whose bounded capture produced a live book head | Global removal is confirmed with an empty or partial reviewed head set | Removal is refused with no tombstone and no durable change, requiring the exact nonempty reviewed heads; zero-head acceptance remains defensive native compatibility for a deliberately constructed history-free row only | Rust materialization-store tests |
| FR-19 | A global removal review whose structurally valid head set contains 129 distinct heads | Removal is confirmed | It is refused as `journal-limit` with no tombstone, truncation or state change | Rust materialization-store limit tests |
| FR-20 | A confirmed global removal | It commits and the library renders | `src/App.svelte` `section.library` lists no openable row for the publication and `src/RemoteCatalog.svelte` shows a labelled tombstone record with no open, download or redownload control and exposes no note text or publication bytes, while native store reads by publication identity still return the cached bytes, annotation rows including note text and reading-state row unchanged | `e2e/catalog-conflict.spec.ts`; `src-tauri/src/reading_store.rs`; `src-tauri/src/library_store.rs` list tests |
| FR-20 | A publication removed globally and a store reopen | The native store is reopened and queried by publication identity | Bytes, annotation rows including note text and reading state are still present and byte-identical, and `list_library` excludes the publication | `src-tauri/src/library_store.rs`; `src-tauri/src/reading_store.rs` |
| FR-20 | The global removal confirmation surface | It is shown in `src/RemoteCatalog.svelte` | Copy states local bytes, annotations and progress are retained, remote objects are untouched, and M4 offers no restoration or user-facing access to the retained content; the confirm control names global removal rather than eviction, sits outside `button.book`, and carries the `src/style.css` `button:focus-visible` outline | `e2e/catalog-conflict.spec.ts` |
| FR-21 | An evicted publication with intact metadata, observations and annotations | A confirmed redownload from `src/RemoteCatalog.svelte` for the same book head completes | Bytes are installed and content availability becomes present, metadata observations, other-device progress heads, highlights and reading position are unchanged, and `src/App.svelte` `section.library` exposes the openable `button.book` control | `src/lib/sync/book-materialization.test.ts` (`previously-observed-absence` deferral); `src/lib/sync/catalog-availability.test.ts` |
| FR-21 | An evicted publication and a redownload selection bound to the displayed revision and head | The revision changes before commit | The installation defers without clearing observations, content remains absent, and `src/RemoteCatalog.svelte` reports no installed state or automatic retry | `src-tauri/src/sync_store.rs` |
| FR-22 | A publication whose content is present | Redownload is requested from `src/RemoteCatalog.svelte` | No Redownload control is offered, no transfer starts, and the outcome reads already present | `src/lib/sync/catalog-availability.test.ts` eligibility predicate |
| FR-22 | A publication whose content is absent and whose identity has no verified remote object | Redownload is requested from `src/RemoteCatalog.svelte` | It is refused as unavailable in `src/RemoteCatalog.svelte` with no transfer and no observation change | `src/lib/sync/catalog-availability.test.ts` |
| FR-22 | A globally removed publication or a pending-capture snapshot | Redownload is requested from its `src/RemoteCatalog.svelte` row | No Redownload control is offered and the named reason reads removed or pending capture with no transfer; removed rows stay without open, download or redownload controls | `src/lib/sync/catalog-availability.test.ts` |
| FR-23 | A publication with progress heads from two other devices plus this device and content present | The resume review opens from the `src/App.svelte` `section.library` open-book flow | Each device session lists its device identifier, a position summary showing the validated locator, the declared snapshot time labelled as declared metadata and the complete set of current head identifiers for that device at the displayed journal revision; the local position is marked keep-local, no session is preselected, and the first focused control carries the `src/style.css` `button:focus-visible` outline | `e2e/reader.spec.ts` (opens at local CFI today) |
| FR-23 | The same publication, where one device holds a null position and another holds a tombstone | The resume review renders in the `src/App.svelte` `section.library` open-book flow | Neither session is listed and no fallback position is invented | — |
| FR-24 | A confirmed resume review at revision R, with content present and a locator that resolves in the locally available publication | Adoption is submitted from the resume review in the `src/App.svelte` `section.library` open-book flow | Only the local CFI changes; the selected progress operation is verified as the reviewed head, local pace, highlights, observations and every other-device head are unchanged, and reopening the book in `src/App.svelte` `section.reader` starts from the adopted locator | `src-tauri/src/reading_store.rs` state-write tests; `e2e/reader.spec.ts` fixture locator |
| FR-24 | A selected locator that does not resolve inside the locally available publication | Adoption is submitted from the resume review in the `src/App.svelte` `section.library` open-book flow | It is refused as invalid, no durable change occurs, the resume review shows the named reason, and no network request is made to fetch another copy | `src-tauri/src/reading_store.rs`; `e2e/reader.spec.ts` |
| FR-25 | Adoption of another device's CFI while local pace is P | The next capture runs | The emitted progress operation is scoped to this device, keeps pace P unchanged, and names this device's previously observed progress operation as its parent | `src/lib/sync/journal.test.ts` progress-scoping tests |
| FR-25 | Adoption of another device's position | Adoption commits | The source device's head and every other device head remain unchanged, and no resolving operation is appended against them | `src/lib/sync/journal.test.ts` |
| FR-26 | A resume confirmation while the reader holds the publication | Adoption is submitted from the resume review | The outcome is deferred with reason reader ownership, the local CFI is unchanged, `src/SyncStatus.svelte` shows the named reason, and no retry occurs when the reader closes | `src/lib/sync/inactive-highlights.test.ts` deferral matrix |
| FR-26 | A resume confirmation whose journal revision is stale | Adoption is submitted from the resume review | The outcome is refused as stale review, `src/SyncStatus.svelte` requires a fresh review, the resume review offers no write, and no write occurs | `src/lib/sync/book-conflict.test.ts` stale-review pattern |
| FR-26 | A resume confirmation whose content record is absent | Adoption is submitted from the resume review | The outcome is refused as content absent with the named reason, no durable change occurs, and no automatic download or retry starts | `src/lib/sync/catalog-availability.test.ts`; `src-tauri/src/reading_store.rs` |
| FR-01 | A publication projection with metadata and two intended annotation changes | The second annotation diverges or a later SQL statement fails | The entire combined publication transaction rolls back metadata, state, observations, echoes and revision; no entity commits and the publication is not applied | `src/lib/sync/persistent.test.ts`; Rust materialization-store tests |
| FR-03 | Current revision, equal canonical expected rows, settled capture and an inactive reader | A fresh projection is confirmed | All guards pass and the combined publication applies; no stale rejected plan was automatically retried | `src/lib/sync/persistent.test.ts` |
| FR-07 | One concurrent alternative is deleted and another has a misleading future declared creation time | Annotation review renders | Deletion is explicit with null creation-time fact; no editing device, trusted edit time, recommendation or preselection is inferred from UUID/time | `e2e/catalog-conflict.spec.ts` |
| FR-09 | A stale review was consumed and a fresh review includes the complete new head set | The user explicitly confirms that new review | Exactly one resolution uses the new parents/revision; the old confirmation was never retried | Rust materialization-store tests |
| FR-14 | A cancelled attempt installed nothing and the user opens a fresh eligible review | The user explicitly confirms a new download which completes | Only the new selection installs once; cancellation did not schedule a retry | `src/lib/sync/selected-book.test.ts` |
| FR-17 | Previously ineligible content now has current native verified proof, settled capture and no reader | The user explicitly confirms eviction from a new review | Only bytes become absent, all retained rows remain and no implicit transfer was used to bypass the earlier refusal | Rust materialization-store tests |
| FR-20 | A globally removed identity still has retained bytes and note text after reopen | Forged reader/state/export access or a later live projection targets it | Access/restoration is refused with fixed safe messages, no user-visible retained data appears and internal identity reads still preserve the exact data | Rust library/reading/materialization tests; `e2e/catalog-conflict.spec.ts` |
| FR-22 | Content is verified absent with intact metadata and observations, live sole head and no pending capture | A fresh catalog row is shown and redownload explicitly confirmed | Redownload alone is offered as the transfer path and installs while preserving history; Open is unavailable until installation commits | `src/lib/sync/catalog-availability.test.ts`; `e2e/catalog-conflict.spec.ts` |
| FR-25 | A selected remote CFI differs from local CFI and local pace is 310 WPM | Adoption fails its final guard or SQL transaction | Local CFI, 310 WPM, highlights, observations, operations and outbox equal their pre-attempt snapshot; no adoption-derived progress is later captured | Rust materialization-store/capture tests |
| FR-26 | Present matching bytes, resolved stored CFI, current revision/head/state and an inactive reader | The user confirms adoption | The guarded adoption succeeds once and the reader opens from freshly committed CFI; no rejected selection is retried | `e2e/reader.spec.ts`; Rust materialization-store tests |

---

## 8. Open Questions

<!-- All agents may append to this section. No agent removes another's entries.
     Mark resolved items with [RESOLVED] and the resolution, do not delete them. -->

- [x] **OQ-01 [RESOLVED]** — [ASSUMED] Projection granularity is a decision, not a precondition of FR-01. FR-01 requires each metadata or reading-state change to commit atomically with its observation and forbids reporting a partially applied publication as applied; the existing separate per-entity native transactions satisfy it. If OQ-01 is accepted, FR-01 additionally requires the combined transaction for one publication's catalog metadata, reading state and observed-version updates; if it is not, per-entity transactions remain the contract. *Defensible default:* the parent requirement says "in one transaction", the assessment records book and highlight application as currently separate and asks the spec to decide, and per-highlight partial commits must never be reported as full application. Per-highlight partial commit is therefore not an acceptable M4 outcome. *Resolution (2026-12-14): Accepted — one combined per-publication native transaction is the sole M4 policy and the per-entity alternative is removed.*
- [ ] **OQ-02** — [ASSUMED] Content availability is persisted in a fingerprint-keyed durable content record, independent of the catalog metadata row and of causal status, added by a versioned transactional migration that preserves existing rows, bytes and reading state. *Defensible default:* parent `DAT-002`, parent OQ-18 and both the catalog and native-store reviews reject a parallel catalog table and require existing bytes to survive the upgrade.
- [ ] **OQ-03** — [ASSUMED] Recoverability evidence is durable, scoped to the active provider configuration and destination, written only after a verified remote copy of the exact fingerprint is confirmed, and invalidated when provider configuration, destination or verification state changes. *Defensible default:* the native review states that "no pending outbox" is not proof of a remote copy, and parent §5.3 forbids treating an empty outbox as evidence.
- [ ] **OQ-04** — [ASSUMED] Global removal records the tombstone, removes the publication from the library's openable list and renders no open, download or redownload control for it, retains its cached bytes, annotations (including note text) and reading state in native storage for a future approved restoration, keeps the tombstone inspectable as a labelled record in the catalog review without exposing retained note text or publication bytes, deletes no remote object and offers no restoration path or user-facing access to the retained content in M4. The retained bytes, annotations and reading state stay retrievable by publication identity through the native stores but are not reachable from the library while the removal stands; the confirmation states this. This is the assumption submitted to the owner approval that parent §3.3 requires for global-removal restoration rules; accepting this spec at Gate 2 approves it for M4, and any later restoration work needs a new decision. *Defensible default:* parent OQ-07 records that no restoration is promised and remote-object GC is a non-goal, while deleting local bytes on a tombstone would destroy data with no approved recovery path.
- [ ] **OQ-05** — [ASSUMED] Annotation provenance is the operation identifier, the declared creation time and the causal parents already stored, presented as declared metadata that never orders or selects alternatives; no versioned protocol change is made in M4. *Defensible default:* highlight operations carry no editing-device identity or trusted edit time, and the materialization review asks for existing causal facts or an explicit protocol change rather than inferred attribution.
- [ ] **OQ-06** — [ASSUMED] Remote resume adopts only the locator, preserves local pace, highlights, observations and every other-device head, appends no resolving operation against another device, and relies on the existing capture path to publish this device's later position from local-device parents. Adoption is a navigation jump under the existing pace-sampling rule, so the forward-reading sample restarts, but the stored pace value is preserved and is not reset or re-defaulted; no user-facing pace reset is added (OQ-20). This is the resume selection policy submitted to the owner approval required by parent §3.3. *Defensible default:* the reading review offers exactly this as the lower-risk model and forbids any policy that erases unseen heads.
- [ ] **OQ-07** — [ASSUMED] M4 claims no cross-process locking or cross-process stale reader-save protection: it uses the in-process shared per-book lease, defers while queued saves are unsettled and re-reads committed state on open. The lease is in-process only; no OS-level lock or cross-process reader exclusion is claimed, and SQLite CAS stays authoritative. *Defensible default:* the native review asks for an explicit decision and states SQLite CAS remains authoritative; the reader-session save guard belongs to the milestone that owns parent FR-18 (M5).
- [ ] **OQ-08** — [ASSUMED] Redownload is a distinct native operation bound to the displayed review, revision and expected absence; observations are never cleared to make a download eligible. *Defensible default:* the catalog and native reviews show that the initial-download path deliberately refuses previously observed absences, and clearing observations would discard causal history.
- [ ] **OQ-09** — [ASSUMED] Selective download is offered only for content whose availability is verified as absent while the publication is live and unobserved; a legacy candidate remains advisory and requires an explicit download rather than opening. *Defensible default:* the catalog review states a legacy key is a candidate, not verified bytes.
- [ ] **OQ-10** — [ASSUMED] M4 acceptance evidence is repository-level automated tests only (Vitest, Rust tests, Chromium/WebKit browser E2E). Installed-runtime, physical-device and live-provider evidence remain with M6 and are never claimed by this milestone. *Defensible default:* the consolidated assessment states this explicitly and parent FR-22 assigns live evidence to the release phase.
- [ ] **OQ-11** — [ASSUMED] The application outcome for M4 uses a closed discriminated vocabulary — applied, unchanged, deferred with a named reason, refused with a named reason — surfaced as a materialization result separate from journal-only status claims. The result is additive: the existing three-row foreground status and the `Synchronized (journal only)` journal label remain, and the current application field is not silently repurposed. *Defensible default:* the UI review requires separate materialization outcomes and forbids inferring downloads or resolutions from journal convergence.
- [ ] **OQ-12** — [ASSUMED] The M4 lifecycle actions apply to publications already known locally or through the journal; importing new publications and choosing a first download destination remain outside this milestone. *Defensible default:* the milestone brief and parent FR-15 scope download of known metadata, not import.
- [ ] **OQ-13** — [ASSUMED] Eviction is available for a publication whose content is present and whose registered recoverability evidence is current; an eviction of content that was obtained by direct import but never verified remotely remains refused until a verified copy exists. *Defensible default:* the native review requires local-only bytes to be protected and gives no authority to discard the only copy.
- [ ] **OQ-14** — [ASSUMED] Both canons are absent — `${docs-root}/canon/product-vision.md` and `${docs-root}/canon/ui-design-bible.md`. Alignment is therefore asserted against `AGENTS.md` and parent §2/§5.3, and UI rows fall back to feature-intrinsic assertions against existing `src/style.css` conventions. *Defensible default:* neither canon exists in the repository; inventing one is forbidden by the canon skills and canon bootstrap is separate owner-directed work.
- [ ] **OQ-15** — [ASSUMED] Global removal retains the locally cached bytes indefinitely when they exist, because no local garbage collection or restoration policy is approved; the bytes, annotation rows including note text and reading state remain retrievable by publication identity through the native stores for a future approved restoration but are not reachable from the library, reader or catalog review in M4, and the confirmation copy states both retention and that limitation. *Defensible default:* deleting bytes on a tombstone would destroy data with no approved recovery path, and parent §3.3 leaves restoration rules to the owner.
- [ ] **OQ-16** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Automatic synchronization scheduling and background, connectivity or local-change triggers (`SYN-028`) stay disabled; M4 exercises explicit foreground user actions only. Owning scope: parent §3.2 and a separate approval.
- [ ] **OQ-17** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Annotation re-anchoring (`ANN-006`) is not addressed; unresolvable annotations are reported, never silently moved.
- [ ] **OQ-18** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Library search and sorting (`LIB-007`) are not added; catalog changes are limited to availability, lifecycle actions and reviews.
- [ ] **OQ-19** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Local backup and recovery tooling (`DAT-005`) is not added; the no-loss guarantees cover committed data only.
- [ ] **OQ-20** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] User-resettable pace (`TIME-004`) is not added; the landed pace computation, 225 default and 60–800 bounds stay unchanged, adoption preserves the stored pace value without resetting it, and no pace-reset control or default reset is introduced. Adoption only avoids contaminating a sample under the existing navigation-jump rule.
- [ ] **OQ-21** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] DRM, Readium LCP and Adobe DRM (`DRM-001`–`DRM-003`) remain fail-closed and out of scope; no protected publication reaches materialization or transfer.
- [ ] **OQ-22** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Remote-object deletion, garbage collection, resumable/streaming transfer and durable upload manifests are excluded by parent §2 Non-Goal 5; global removal performs no provider delete request.
- [ ] **OQ-23** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Journal compaction, pruning and retention policy remain unapproved (parent OQ-08); over-limit conditions are refused as recoverable capacity conditions and are not resolved here.
- [ ] **OQ-24** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Restoration of a globally removed publication is not implemented, pending the owner decision recorded in parent §3.3 ("explicit resume selection policy and global-removal restoration rules"). *Blocking precondition:* no restoration UI or automatic re-materialization may be specified before that approval.
- [ ] **OQ-25** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Restoring legacy IndexedDB-only imports and browser-preview data migration are unchanged; M4 operates on the native store and the native-journal flow.
- [ ] **OQ-26** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Installed-runtime, mobile signing/device and authorized live-provider acceptance evidence belong to M6 (parent FR-22). No M4 claim may assert them.
- [ ] **Canon gap (architect, §6.2)** — `docs/canon/spec/` has no slices/anchors. At owner-directed bootstrap reconcile M4 combined publication atomicity, exact-head annotation review/provenance, separated availability, verified provider-scoped eviction, observation-preserving redownload, retained-but-inaccessible tombstones and explicit locator-only resume/later capture. No legal `spec-deltas` can be authored now; validator not run / NOT VALIDATED.
- [x] **OQ-27 [RESOLVED]** — Combined per-publication atomicity and explicit-foreground-only reader deferral are accepted; §§7.1–7.3 test whole-publication rollback with no scheduler or reader-close retry.
- [x] **OQ-28 [RESOLVED]** — Test displayed live values and explicit deletion only; unmatched edited/synthesized values return `invalid-selection` without writing, with no editing workflow.
- [x] **OQ-29 [RESOLVED]** — Tests follow §5.1 first-failure precedence: valid over-limit input is `journal-limit`, ambiguous annotation projection is `annotation-conflict`, and missing/stale evidence retains distinct `not-recoverable` / `evidence-stale` reasons.
- [x] **OQ-30 [RESOLVED]** — Tests reuse existing acquire/cancel/finish foreground ports, caller-bound `runId`, injected sender/clock/ticket predicate and application flow token; pre-admission cancellation prevents evidence writes, committed success stands, and no validator cancellation method is added.
- [x] **OQ-31 [RESOLVED]** — Zero-head removal is tested only with a deliberately constructed history-free native compatibility fixture; ordinary imports settle capture and require exact nonempty reviewed heads.
- [x] **OQ-32 [RESOLVED]** — Interruption tests retain readable v1 state, actually migrate its rows and commit v2 on the next run, then assert zero changed rows only on a subsequent already-v2 rerun.
- [ ] **OQ-33** — [CANON-DEFERRED] `docs/canon/ui-design-bible.md` is absent, independently confirmed during QA. After owner-directed `/ui-canon-bootstrap`, revisit every UI-visible FR enumerated atop §7.3 and add real component/state/token/anchor compliance assertions; for this review use the single existing canon-absent notice and feature-intrinsic tests only.

### Architect resolution addendum — 2026-12-14

These append-only decisions resolve the questions above without rewriting their history. They supersede the earlier conditional alternatives; PM/QA retain ownership of §§1–3 and 7.x and reconcile their now-stale conditional/test wording on their next pass.

- [x] **OQ-27 / OQ-01 [RESOLVED]** — Accept OQ-01: one combined per-publication transaction is the sole M4 policy (§4.3/§5.1), with whole-publication rollback/deferral; reader-busy attempts occur only inside explicit foreground flows, never a scheduler or automatic reader-close retry. PM/QA should remove the superseded per-entity option and conditional approval wording in their sections.
- [x] **OQ-28 [RESOLVED]** — No edited annotation values: accept only semantic equality with a displayed live alternative or its explicit deletion (§5.1); the FR-08 negative row stands. QA's “editing gated by OQ-28” references now mean refusal tests, not permission to implement editing.
- [x] **OQ-29 [RESOLVED]** — §5.1 defines first-failure precedence and fixed copy: structurally valid 129+ heads → `journal-limit`; projection head conflict → `annotation-conflict` (no `head-contention` enum); existing stale proof → `evidence-stale`, absent proof → `only-known-copy` for import origin or otherwise `not-recoverable` (§5.2). QA should update the old reason names/groupings without changing the closed vocabulary.
- [x] **OQ-30 [RESOLVED]** — `VerifyRequest` now includes the existing foreground `runId`; §5.2 specifies existing acquire/cancel/finish ports, injected sender/clock/ticket predicate, bounded cooperative checks and serialized final evidence admission. Cancellation recorded before admission prevents evidence writes; committed verification stands. No new endpoint or locator cancellation method; QA can control late replies, disconnect, deadlines and post-commit cancellation deterministically.
- [x] **OQ-31 [RESOLVED]** — Zero-head removal is defensive native compatibility only; ordinary imports settle capture and require exact nonempty reviewed heads (§5.1/EC-19). QA must use a deliberately constructed history-free native compatibility row, not invent a zero-head post-capture import.
- [x] **OQ-32 [RESOLVED]** — Failed migration leaves v1 readable; the next run migrates retained rows and commits v2; only a later already-v2 rerun is zero-row idempotent (§5.2/EC-10). QA should reconcile the initial FR-10 interruption row accordingly.
- [ ] **OQ-33 [ACKNOWLEDGED — CANON-DEFERRED]** — No canon work or new UI assertions are introduced; owner-directed bootstrap remains the prerequisite.
- **Contract review checkpoint** — All 14 new §5.1 commands remain listed; `VerifyRequest` and the command row agree, and existing foreground lifecycle commands are reused rather than counted as new endpoints. No source, Git or live-provider work was performed. Spec Impact validator was attempted and returned exit 2 (missing PyYAML), so it is NOT VALIDATED; the prior “not run” gap entry is historical, not current validation evidence.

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
