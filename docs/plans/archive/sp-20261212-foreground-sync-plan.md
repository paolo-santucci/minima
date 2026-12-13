> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Foreground synchronization session and truthful status

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_plan: docs/plans/lp-20261212-implement-minima-specification-plan.md
parent_milestone: 3
```

**Date**: 2026-12-12
**Author**: sp-planner
**Status**: archived
**Archived-date**: 2026-12-13
**Spec ref**: [Foreground synchronization spec](../../specs/archive/sp-20261212-foreground-sync-spec.md)

---

## 1. Context

This plan implements LP milestone 3 (`docs/plans/lp-20261212-implement-minima-specification-plan.md` §6, "Foreground orchestration and status"), parent `FR-10`, `FR-11`, `FR-12` and `FR-25`, against the approved current spec: §4 architecture, §5 contracts/data model, §6 edge cases/canon gap and the resolved §8 items OQ-20–OQ-23. The assessed baseline is `feature/m2-native-trust-boundary` at `c74b098` (draft PR #5); M2 landed the native provider session, secure credential storage, PKCE/WebDAV authorization and a setup panel, but nothing in the application owns a foreground run. The plan adds one application-owned session above the library/reader branch, a bounded capture drain, mandatory immutable preparation at the reached composition, restart acquisition without prompting or traffic, a typed native foreground ticket, three separate outcomes with configuration-scoped completion, a nine-state library status surface, disclosure consent/switch semantics, and the two native ownership fixes that must land before any production path is enabled. M4 materialization/eviction, M6 installed/live evidence, automatic scheduling and any live provider probe or release work are out of scope.

The baseline recorded by the spec is 185 Vitest tests, 175 Rust library tests, 28 Chromium/WebKit browser tests, 205 tooling tests and a passing evidence validator. Whole-tree `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` reports **80 pre-existing difference hunks**; those are baseline debt and are not to be cleaned in this plan. Only Rust files changed by a task must be `rustfmt`-clean, and no unrelated formatting, formatter configuration or lint policy may change. No task may run a live provider, use a real credential, execute `scripts/` provider probes, modify CI/release workflows or invent an evidence tier.

Wave 1 contains the two native ownership blockers identified by spec §1.1: durable attempt ownership that prevents a stale setup/compensation from undoing disconnect (`TASK-01`) and grant-scoped Dropbox cache mutation (`TASK-02`). `TASK-05` also lands the typed journal-store failure boundary. Grant-specific credential addresses, consent and completion semantics follow before any foreground wiring (`TASK-06`, `TASK-09`).

**Plan-level assumptions**

- `[ASSUMED]` No UI canon exists at `docs/canon/ui-design-bible.md` (OQ-01, OQ-18). UI tasks carry an advisory canon-absence criterion and trace only to the existing `SyncSettings.svelte`, `RemoteCatalog.svelte` and `src/style.css` conventions.
- `[ASSUMED]` The spec's architecture-set capture budget is **8 batches of 128 snapshots per explicit action** (OQ-03) and cancellation semantics are immediate intent plus cooperative checkpoints (OQ-04); both are treated as approved for this plan.
- `[ASSUMED]` FR-36's "same commit" is satisfied by the milestone change set: code tasks commit independently, then `TASK-16` lands the documentation before milestone completion. If the operator requires literal single-commit atomicity, squash the code and documentation commits at integration.
- `[ASSUMED]` `TASK-17` records the real 40-hex code commit supplied by the orchestrator after verification. If that SHA is unavailable, the evidence task stays blocked; no SHA, tier or claim is fabricated.
- `[ASSUMED]` FR-06, FR-21, FR-25, FR-32 and FR-33 include behavior already present in durable staging, the native provider record and browser preview. Their tasks add the missing orchestration and regression coverage rather than replacing those mechanisms.

> **⚠️ Spec gaps**: none blocking. The unresolved `[ASSUMED]` items above are plan assumptions, not missing requirement detail.

---

## 2. Dependency Graph

```mermaid
graph TD
    T01["TASK-01"] --> T06["TASK-06"]
    T01 --> T09["TASK-09"]
    T02["TASK-02"] --> T11["TASK-11"]
    T03["TASK-03"] --> T07["TASK-07"]
    T03 --> T08["TASK-08"]
    T04["TASK-04"] --> T10["TASK-10"]
    T04 --> T14["TASK-14"]
    T05["TASK-05"] --> T12["TASK-12"]
    T06 --> T09
    T06 --> T11
    T07 --> T10
    T08 --> T12
    T09 --> T11
    T09 --> T13["TASK-13"]
    T10 --> T14
    T11 --> T12
    T11 --> T13
    T12 --> T14
    T12 --> T15["TASK-15"]
    T14 --> T15
    T13 --> T16["TASK-16"]
    T15 --> T16
    T16 --> T17["TASK-17"]
```

---

## 3. Execution Waves

### Wave 1 — Blocking native ownership and pure protocol foundations

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Durable attempt ownership, grant/config identity and additive provider schema | ✓ | — |
| TASK-02 | Grant-scoped Dropbox cache plus `offline`/`journal-contention` taxonomy | ✓ | — |
| TASK-03 | Cooperative control and reconcile typing in `SyncEngine` | ✓ | — |
| TASK-04 | Pure foreground status mapping and fixed messages | ✓ | — |
| TASK-05 | Typed journal-store IPC failures | ✓ | — |

### Wave 2 — Credential isolation, drain and preparation

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-06 | Grant-scoped credential addresses and retired cleanup | ✓ | TASK-01 |
| TASK-07 | Bounded capture drain, progress and deferral in the coordinator | ✓ | TASK-03 |
| TASK-08 | Publication checkpoints and verified-scope reporting | ✓ | TASK-03 |

### Wave 3 — Consent/completion and application session owner

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-09 | Disclosure consent, eligibility snapshot and scoped completion persistence | ✓ | TASK-01, TASK-06 |
| TASK-10 | Pure injected-port foreground session owner | ✓ | TASK-03, TASK-04, TASK-07 |

### Wave 4 — Native foreground ticket

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-11 | `sync_foreground.rs`: acquisition, cancellation, finalization and watermark | — | TASK-02, TASK-06, TASK-09 |

### Wave 5 — Adapters and IPC registration

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-12 | Runtime-validated native adapters and inert composition | ✓ | TASK-05, TASK-08, TASK-11 |
| TASK-13 | Tauri handler registration and shared foreground state | ✓ | TASK-09, TASK-11 |

### Wave 6 — Library status and App-owned run

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-14 | App-owned session, status surface and reader/library separation | — | TASK-04, TASK-10, TASK-12 |

### Wave 7 — Settings lifecycle and disclosure

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-15 | Retained-row labels, consent/switch flow, focus and live announcements | — | TASK-12, TASK-14 |
| TASK-15A | Keep the library startup settings read noninteractive | ✓ | TASK-11, TASK-14 |

### Wave 8 — Engineering documentation

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-16 | `docs/sync.md`, architecture/development notes and docs-policy assertions | — | TASK-13, TASK-15 |

### Wave 9 — Verification evidence

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-17 | Full verification run, post-verification register rows and report | — | TASK-16 |

### File ownership and serialization

No two tasks in the same wave write the same production file. Rust files are serialized across waves because they share contracts or handler wiring:

- `sync_provider_schema.sql`: `TASK-01` only.
- `sync_provider.rs`: `TASK-01` → `TASK-06` → `TASK-09` → `TASK-11` (only additive watermark/read lines in TASK-11).
- `sync_http.rs`: `TASK-02` → `TASK-06` (current-grant key resolution) → `TASK-11` (`RuntimeUnavailable` only).
- `sync_secret.rs`: `TASK-06` only (TASK-01 allocates opaque row identities but does not change the secret API).
- `lib.rs`: `TASK-11` (`mod sync_foreground;` only) → `TASK-13` (handlers/state).
- TypeScript: `engine.ts` TASK-03; `coordinator.ts` TASK-07; `publications.ts` TASK-08; `foreground-status.ts` TASK-04; `foreground-session.ts` TASK-10; the four adapter modules plus `settings.ts` TASK-12; `App.svelte`/`SyncStatus.svelte`/`src/style.css` TASK-14 then App wiring only in TASK-15; `SyncSettings.svelte` TASK-15.
- Tests are colocated with their module; each task owns only its module's test file(s). E2E files are split: `e2e/foreground-sync.spec.ts` (TASK-14) and `e2e/sync-settings.spec.ts` (TASK-15). Existing `e2e/reader.spec.ts` and `e2e/catalog-conflict.spec.ts` are run as regressions but are not edited.
- No `test-writer-fixer` task is emitted: every task's single agent writes the failing test and the implementation that makes it pass. `test-writer-fixer` remains available only for a separately authorised, test-file-only repair task, which this plan does not include.

### Wave-end gates

Run once after every task in the wave is `[x]`; a red gate blocks the next wave.

- Wave 1: `npm run check`; `npm test -- src/lib/sync`; `npm run build`; `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`; `rustfmt --edition 2021 --check` on every changed Rust file.
- Wave 2: the same set, scoped to the changed suites.
- Wave 3: the same set, plus `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib` (the new module must compile through `lib.rs`).
- Wave 4: `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`; `rustfmt --edition 2021 --check` on the new/changed Rust files.
- Wave 5: `npm run check`; `npm test`; `npm run build`; `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`.
- Wave 6: `npm run check`; `npm run build`; `npx playwright test e2e/foreground-sync.spec.ts e2e/reader.spec.ts e2e/catalog-conflict.spec.ts`.
- Wave 7: `npm run check`; `npm run build`; `npx playwright test e2e/sync-settings.spec.ts e2e/foreground-sync.spec.ts`.
- Wave 8: `node --test scripts/docs-policy.test.mjs`; `npm run test:tooling`.
- Wave 9: the full final command set in TASK-17.

### FR traceability

| FR | Tasks | FR | Tasks |
|----|-------|----|-------|
| FR-01 | TASK-10, TASK-14 | FR-20 | TASK-14 |
| FR-02 | TASK-10, TASK-11 | FR-21 | TASK-04, TASK-14 |
| FR-03 | TASK-07 | FR-22 | TASK-10, TASK-14, TASK-15 |
| FR-04 | TASK-07, TASK-12 | FR-23 | TASK-04, TASK-12, TASK-15 |
| FR-05 | TASK-07 | FR-24 | TASK-10, TASK-14 |
| FR-06 | TASK-07 | FR-25 | TASK-04, TASK-12, TASK-14, TASK-15 |
| FR-07 | TASK-10 | FR-26 | TASK-10, TASK-11, TASK-13, TASK-14 |
| FR-08 | TASK-03, TASK-10 | FR-27 | TASK-01, TASK-06, TASK-09, TASK-11 |
| FR-09 | TASK-03, TASK-08, TASK-12 | FR-28 | TASK-15 |
| FR-10 | TASK-03, TASK-04, TASK-08, TASK-14 | FR-29 | TASK-09, TASK-15 |
| FR-11 | TASK-06, TASK-09, TASK-10, TASK-11 | FR-30 | TASK-01, TASK-06 |
| FR-12 | TASK-11, TASK-12, TASK-13 | FR-31 | TASK-02 |
| FR-13 | TASK-02, TASK-10, TASK-11, TASK-13 | FR-32 | TASK-09, TASK-15 |
| FR-14 | TASK-04, TASK-14, TASK-15 | FR-33 | TASK-07, TASK-11 |
| FR-15 | TASK-04, TASK-09, TASK-15 | FR-34 | TASK-09, TASK-15 |
| FR-16 | TASK-04, TASK-09, TASK-15 | FR-35 | TASK-02, TASK-05, TASK-11, TASK-12 |
| FR-17 | TASK-04, TASK-12, TASK-14 | FR-36 | TASK-16 |
| FR-18 | TASK-04, TASK-14 | FR-37 | TASK-17 |
| FR-19 | TASK-04, TASK-08, TASK-14 | FR-23 | TASK-04, TASK-12, TASK-14, TASK-15 |

NFR coverage is carried by each task's `Spec refs`: NFR-01 through NFR-09 are each referenced by at least one task, with NFR-07 (module responsibility, import boundaries, complexity, rustfmt) enforced as a cross-cutting conformance rule.

---

## 4. Tasks

### TASK-01 — Durable attempt ownership and additive provider schema

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-27, FR-30, NFR-01, NFR-04, NFR-07
**Files in scope**: `src-tauri/src/sync_provider_schema.sql`, `src-tauri/src/sync_provider.rs` (including its `#[cfg(test)]` module). No `lib.rs`, `sync_secret.rs`, `sync_auth.rs`, `sync_http.rs` or `sync_foreground.rs`.
**Agent**: rust-engineer
**Tech context**: rusqlite additive migration, parameterized SQLite CAS, durable lifecycle ownership; no async/network work in this task.

**Description**: Extend the native provider schema with `attempt_revision INTEGER NOT NULL DEFAULT 0` (checked increment), `grant_id`, `configuration_id`, `consent_version`, `consent_destination`, `consent_categories`, `journal_completed_at`, and a native-only `sync_retired_credential` table. Replace exact-row lifecycle compare-and-swap with kind + `attempt_revision` ownership on every setup, verification, activation, failure-write, restore/compensation and disconnect transition. Disconnect/revoke must increment the revision even when the visible row fields are identical. Allocate opaque `grant_id` and `configuration_id` at approval. The migration must be additive, idempotent, preserve M2 provider flags/destination/local data and staged sequences, and must not grant consent, completion or a legacy credential fallback. Keep the existing kind-scoped credential access unchanged in this task; consent validation, completion timestamps and foreground commands belong to TASK-09/TASK-11.

**Test to write first** (TDD):

```
sync_provider.rs tests:
- Open an M2-shaped database, migrate, assert new columns/table exist, provider
  flags and destination are preserved and grant/disclosure/completion are absent;
  run initialize() twice and assert it is idempotent.
- Insert an inactive/unverified WebDAV row. Pause verification on a barrier,
  call disconnect (writing the same visible active/verification values), release
  verification: activation CAS must fail; final row active=0, verification !=
  verified, attempt_revision advanced by disconnect.
- Failed reauthorization compensation resumes after revoke: restore() must not
  re-activate, restore consent/completion or reuse the revoked grant.
- Set attempt_revision to i64::MAX and attempt a transition: checked increment
  fails with the fixed storage error; no wrap, no partial row.
- Assert every lifecycle transition expects the reserved revision and a row
  written by a different revision cannot win.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib sync_provider` passes
- [ ] No `std::sync` guard is held across an `await` (the task adds none); transaction/guard is dropped before returning
- [ ] Changed Rust files pass `rustfmt --edition 2021 --check`; no unrelated reformat
- [ ] Schema migration preserves every pre-existing provider and separate local table row

---

### TASK-02 — Grant-scoped Dropbox cache and provider taxonomy additions

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-13, FR-31, FR-35, NFR-01, NFR-04, NFR-07
**Files in scope**: `src-tauri/src/sync_auth.rs`, `src-tauri/src/sync_http.rs` (including their `#[cfg(test)]` modules), plus matching fixed-code entries in `src/lib/sync/provider-session.ts` and `src/lib/sync/settings.ts` and code-count expectations in their colocated tests. No `sync_provider.rs`, `sync_secret.rs`, `sync_store.rs` or `sync_foreground.rs`.
**Agent**: rust-engineer
**Tech context**: Rust async token cache with a short critical section, barrier-controlled native tests, generation/authority rechecks around network I/O.

**Description**: Bind every `AccessTokenCache` write and clear to the actual native grant that requested the refresh. A refresh continuation must carry the grant identity; success inserts only into that grant's still-current slot; failure clears only that slot. Retirement invalidates grant A before grant B is installed. Keep the existing pre- and post-I/O generation checks in `sync_http.rs`: rejecting an old response is not sufficient to undo a cache mutation. Add the fixed `offline` code only for a classified connection failure and `journal-contention` for exhausted conditional-write attempts; the latter must be distinct from the settings `contention` code. Unknown failures stay `provider-request-failed`.

**Test to write first** (TDD):

```
sync_auth.rs / sync_http.rs barrier tests:
- Start refresh A, pause on a barrier, disconnect/reauthorize to install B,
  release A's success: B's cached token bytes are unchanged; the next B request
  uses B's token.
- Release A's late failure instead: B's cached token is not cleared.
- Release A's response after B and route it through sync_provider_request:
  the post-I/O authority check rejects it even if a cache mutation was attempted.
- Classified connection refusal maps to code "offline"; unknown failure maps
  to "provider-request-failed". Rust and TypeScript IPC-code parity stays green;
  TASK-03 owns the engine's four-CAS "journal-contention" result.
- No cache lock is held across refresh/network await.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib sync_auth` and `... --lib sync_http` pass
- [ ] Cache check-and-mutate is atomic in the short critical section; no network await under the lock
- [ ] Changed Rust files pass `rustfmt --edition 2021 --check`; no unrelated reformat

---

### TASK-03 — Cooperative control and reconcile typing in `SyncEngine`

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-08, FR-10, FR-11, NFR-03, NFR-07
**Files in scope**: `src/lib/sync/engine.ts`, `src/lib/sync/engine.test.ts`.
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript protocol layer; no Svelte/Tauri/SQLite imports; existing four-attempt compare-and-swap engine.

**Description**: Export a pure `CycleControl` contract (`checkpoint(): void` throwing a private cancellation sentinel) and extend `synchronize(control?: CycleControl)` with a checkpoint before the first read and after every awaited operation, including each read, merge, preparation and CAS attempt. Extend `PublicationPreparation.beforePublish(remote, merged, control?)` and its return contract with an optional `PreparationOutcome` (`{verifiedObjects:number; scope:'new-references-only'}`); normalize a `void` result to a zero-object, new-references-only outcome. Preserve stable operation IDs and the existing four-attempt bound. A possibly committed conditional write must be reconciled by a fresh read/merge on retry, never replayed as an unconditional overwrite. Exhausted CAS attempts must reject with an exported `JournalContentionError` whose code is `'journal-contention'`, not a generic message or settings contention. Do not edit `coordinator.ts` or `publications.ts`.

**Test to write first** (TDD):

```
engine.test.ts:
- A control that throws the sentinel at checkpoint k: k=1 -> provider.read
  count 0; after read -> merge count 0; after merge -> CAS count 0; before
  each retry read -> no next stage starts.
- Reply-loss retry: the first CAS reports false after the provider claims the
  operation committed; the second attempt reads/merges first, preserves the
  same operation IDs and writes conditionally.
- Four conditional-write conflicts reject with error.code ===
  'journal-contention'; an unknown provider failure is not relabelled.
- A fake preparation returns {verifiedObjects:2, scope:'new-references-only'};
  the engine result carries preparation with those values; a void preparation
  normalizes to {verifiedObjects:0, scope:'new-references-only'}.
- beforePublish receives the same control instance and its sentinel stops the
  next stage.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/engine.test.ts` and `npm run check` pass
- [ ] No UI text, provider text or Tauri import enters `engine.ts`
- [ ] SyncCycle discriminants are not redefined by this task; the engine only adds optional control and result detail

---

### TASK-04 — Pure foreground status mapping and fixed messages

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-14, FR-15, FR-16, FR-17, FR-18, FR-19, FR-21, FR-23, FR-25, NFR-01, NFR-05, NFR-06, NFR-07
**Files in scope**: `src/lib/sync/foreground-status.ts` (new), `src/lib/sync/foreground-status.test.ts` (new).
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript domain mapping; no Svelte, Tauri, SQLite, provider SDK or DOM imports.

**Description**: Implement the pure eligibility/outcome-to-state mapping for the nine states `disabled`, `authorizing`, `idle`, `pending`, `synchronizing`, `offline`, `needs authorization`, `conflict` and `error`. Include distinct disabled reasons for absent setup, retained inactive, unverified, verification-failed, missing credential, missing consent/preparation, unavailable secure storage and unsupported runtime. Provide fixed foreground messages (including `capture-budget`, `foreground-cancelled`, `offline`, `journal-contention`, `runtime-unavailable`) as one actionable sentence each. Provide formatting for the three outcomes (journal convergence, content availability and reader-state application), a last-success label containing destination and current configuration scope, the explicit scope phrase "journal synchronized; book files and reading state not verified", local-retention copy that does not promise concurrent edits are unchanged, and cancellation detail that does not create a tenth state. Reject unknown outcomes into `error`. Do not import `provider-session.ts` at runtime, and do not read the book-opening busy flag.

**Test to write first** (TDD):

```
foreground-status.test.ts, table-driven:
- {secureStorage:'unavailable', provider:null} -> disabled with
  secure-storage-unavailable.
- Retained inactive -> disabled/inactive; unverified -> disabled/unverified;
  verification failed -> disabled/verification-failed; eligible active +
  credential + consent + preparation -> idle.
- Authorization underway -> authorizing; missing credential -> needs
  authorization; admitted/cancelling -> synchronizing with cancel-pending
  detail; deferred/known pending -> pending; offline code -> offline;
  journal-contention -> conflict; unknown outcome -> error.
- formatOutcome(reconciled, journal='converged', content='not-checked',
  application='not-applied') returns three separately labelled rows and reader
  state reads as not applied.
- A valid historical completion label contains destination, current
  configuration scope and "journal synchronized; book files and reading state
  not verified"; a completion from a replacement scope returns no current
  success.
- Inject SQL, HTML, private-path, note, keyring and token sentinels into raw
  reasons; none survives formatting; all known reasons are fixed strings.
- A source/import assertion finds no Svelte, Tauri, provider, SQLite or DOM
  import in the module.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/foreground-status.test.ts` and `npm run check` pass
- [ ] Nine states map exactly; no tenth state and no success inferred from another outcome
- [ ] Module is pure (type-only structural contracts, no runtime platform imports)

---

### TASK-05 — Typed journal-store IPC failures

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-35, NFR-01, NFR-07
**Files in scope**: `src-tauri/src/sync_store.rs` (including its `#[cfg(test)]` module). No `lib.rs`, `sync_http.rs` or other Rust files.
**Agent**: rust-engineer
**Tech context**: rusqlite error translation, Serde IPC boundary, existing sync-store command shapes.

**Description**: Replace raw `String` failures from registered sync-store commands (`read_sync_snapshot`, `commit_sync_snapshot` and the highlight/book/conflict commands) with the typed `SyncError` contract: `storage-error` for database failures and `invalid-request` for malformed or oversized input. Preserve every successful shape and keep a boolean CAS `false` as `Ok(false)`, not an error. Fixed messages must contain no SQL, path, file name or raw database text. Keep the existing 8 MiB transport and 12 MiB stored-document bounds and transaction semantics.

**Test to write first** (TDD):

```
sync_store.rs tests:
- A locked/temporarily unavailable database makes read and commit reject with
  exactly {code:'storage-error', message:<fixed>}; the serialized value contains
  no SQL text or path.
- A malformed or over-limit document/revision/acknowledgement rejects with
  {code:'invalid-request'}, and no partial row is written.
- CAS false remains a successful `false`.
- Successful read/commit/highlight/book/conflict shapes are unchanged.
- Repeating the same failing call returns the same fixed code and message.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib sync_store` passes
- [ ] Changed Rust file passes `rustfmt --edition 2021 --check`; no unrelated reformat
- [ ] No command name, success shape or CAS contract changes

---

### TASK-06 — Grant-scoped credential addresses and retired cleanup

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-27, FR-30, NFR-01, NFR-04, NFR-07
**Files in scope**: `src-tauri/src/sync_secret.rs`, `src-tauri/src/sync_provider.rs`, `src-tauri/src/sync_http.rs`, `src-tauri/src/sync_auth.rs` for native grant-keyed cache use, `src-tauri/src/sync_provider_schema.sql` for durable pending-versus-retired cleanup ownership, and the affected credential-address assertion in `src-tauri/src/lib.rs` tests. No consent/completion semantics or IPC registration.
**Agent**: rust-engineer
**Tech context**: OS keyring address isolation, blocking backend threads with a finite wait bound, durable retired-address bookkeeping, rusqlite transactions.

**Description**: Replace the provider-wide credential address with a never-reused address unique to each attempt/grant. Carry that address into the blocking backend thread for store/delete; publish the grant pointer only after the credential write succeeds and activation CAS wins. Cleanup deletes only the attempt/retired entry and never "the current provider key". Record unresolved/retired addresses durably before losing their owning pointer; bound unresolved cleanup to 32 entries per library and refuse further setup with fixed `secure-storage-error` at capacity rather than evicting an unresolved entry. A timed-out thread may later create an orphan old entry but cannot overwrite/delete the replacement or activate a row. Keep a provider-wide access path only for legacy retirement, never as a request fallback. Resolve the current native grant's address before dispatch of `sync_provider_request`/`sync_provider_binary`; recheck after awaits before returning a usable result. Do not expose addresses to the frontend.

**Test to write first** (TDD):

```
sync_secret.rs / sync_provider.rs / sync_http.rs tests:
- Attempt A allocates address A; replacement B allocates address B. Pause A's
  backend store/delete past the reported timeout, install B, release A: only
  A's bytes change; B's pointer and credential bytes survive.
- A timed-out delete finishes late: it deletes only A's address; B is untouched
  and the provider row remains inactive until a valid setup wins.
- Record 32 unresolved retired addresses; the next setup returns fixed
  secure-storage-error without dropping an entry. A safe cleanup retry deletes
  only a retired address and initiates no HTTP.
- sync_provider_request for current grant B loads B's address; a kind-only
  legacy fallback cannot satisfy a request for a replaced grant.
- No store guard spans credential I/O; a row CAS around a shared account is not
  used as the credential target.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib sync_secret`, `... --lib sync_provider` and `... --lib sync_http` pass
- [ ] Retired cleanup never reactivates a row or initiates provider traffic
- [ ] Changed Rust files pass `rustfmt --edition 2021 --check`; no unrelated reformat

---

### TASK-07 — Bounded capture drain, progress and deferral

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-03, FR-04, FR-05, FR-06, FR-33, NFR-02, NFR-03, NFR-07
**Files in scope**: `src/lib/sync/coordinator.ts`, `src/lib/sync/coordinator.test.ts`, and the `capture` method and its tests in `src/lib/sync/persistent.ts` and `src/lib/sync/persistent.test.ts`.
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript protocol layer; existing 128-snapshot capture and `SyncEngine`; no provider I/O before the outbox drains.

**Description**: Replace the single 128-snapshot capture with a bounded drain of at most eight batches of 128 per explicit action. Report foreground progress after every batch through `CycleControl.onCapture({batches, captured, pending})`. Stop when capture reports `pending:false`; if the eighth batch still reports pending, return a deferral outcome that reports the captured count and a remaining-work indicator without an exhaustive remaining count. Issue no provider request while capture reports pending. Check the control before each capture and after each awaited operation. Preserve the per-instance admission guard through settlement, including capture failure paths; keep acknowledged sequences durable and never acknowledge beyond the captured sequence. Extend `SyncCycle` with progress/preparation detail while preserving its `deferred`/`reconciled` discriminants. Do not edit `engine.ts` or `publications.ts`.

**Test to write first** (TDD):

```
coordinator.test.ts:
- 300 staged snapshots -> onCapture calls 128, 256, 300; provider.read count is
  0 until pending=false, then exactly 1; cycle is reconciled with captured 300.
- Continuing edits -> exactly 8 batches, captured <= 1024, pending true,
  deferred outcome, provider.read count 0, remaining-work indicator true, no
  exhaustive remaining count.
- A capture failure after two committed batches leaves progress at 256, throws
  the underlying error without advancing acknowledgements and performs zero
  provider calls.
- A control sentinel before batch 2 stops before the next capture and performs
  zero provider calls.
- Overlapping run() rejects or coalesces without a second capture; the guard is
  released only after settlement.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/coordinator.test.ts` and `npm run check` pass
- [ ] At most eight batches, at most 1024 captured per action; no unbounded loop
- [ ] No provider request occurs while capture reports pending

---

### TASK-08 — Publication checkpoints and verified-scope reporting

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-09, FR-10, FR-19, NFR-03, NFR-07
**Files in scope**: `src/lib/sync/publications.ts`, `src/lib/sync/publications.test.ts`.
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript immutable-object preparation over an injected local/remote source; existing 50 MiB bound and create-only upload contract.

**Description**: Extend `PublicationTransfer.beforePublish(remote, merged, control?)` with cooperative checkpoints before and after each publication read/create operation, and return a `PreparationOutcome` scoped to the newly referenced objects: the aggregate verified count and `scope:'new-references-only'`. Zero newly referenced objects is vacuous preparation, not proof that all remote content is available. A missing or corrupt competing object, invalid identity/rights or failed transfer must throw before any journal write and leave staged work untouched; no overwrite of an immutable object. Do not edit `engine.ts` or `coordinator.ts`.

**Test to write first** (TDD):

```
publications.test.ts:
- Merged journal with one new publication: local.read and remote.create are each
  called once, before the journal CAS; outcome is {verifiedObjects:1,
  scope:'new-references-only'}.
- No new references: zero remote object calls and a vacuous zero-object outcome.
- Missing/corrupt competing object or failed create: throws a typed preparation
  error; no journal write is attempted; local staged data is unchanged.
- A control sentinel between two object operations prevents the next read/create.
- An object over the existing 50 MiB bound is rejected with the existing
  validation error; no overwrite path exists.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/publications.test.ts` and `npm run check` pass
- [ ] Verified count is aggregate only; no object IDs or personal text cross the API
- [ ] Journal convergence is not inferred from content preparation or reader-state application

---

### TASK-09 — Disclosure consent, eligibility snapshot and scoped completion persistence

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: TASK-01, TASK-06
**Spec refs**: FR-11, FR-15, FR-16, FR-27, FR-29, FR-32, FR-34, NFR-01, NFR-04, NFR-06, NFR-07
**Files in scope**: `src-tauri/src/sync_provider.rs` (consent validation, reauthorize/disconnect semantics, `read_sync_settings` consent/completion fields, candidate/presence/completion store methods and tests). No schema, secret, HTTP or `lib.rs` changes.
**Agent**: rust-engineer
**Tech context**: Tauri command inputs, Serde camelCase, rusqlite transactional authority checks, provider-store CAS.

**Description**: Extend connect input with optional `consent:{destination, disclosureVersion:1, categories}` using the exact category tuple `['library-metadata','highlights-and-notes','per-device-progress','referenced-epub-files']`; native validates the exact disclosure/version and canonical destination equality. Omission preserves old setup compatibility but cannot enable foreground publication. Reauthorization keeps destination-bound consent only if it already exists and destination/categories are unchanged; successful credential replacement creates a new configuration identity with no inherited completion. Legacy initial opt-in requires explicit disconnect followed by a fresh connect carrying disclosure. Disconnect/revoke clears consent, completion and the credential pointer while preserving local books, reading states, highlights and notes. `read_sync_settings` adds optional `consent` and filtered `lastSuccess` (current grant/destination only). Add the provider-store candidate/presence accessor and the transactional completion method used by the foreground finalizer: only current active/verified/consented ownership with matching revision/grant/destination may write the native UTC timestamp; no-upload convergence is eligible; failure, deferral, cancellation and stale ownership are not.

**Test to write first** (TDD):

```
sync_provider.rs tests:
- Connect with the exact consent tuple and canonical destination stores consent
  and exposes it through read_sync_settings; wrong version, missing/extra/
  reordered category or mismatched destination rejects with a fixed error and
  activates nothing.
- Disconnect with identical visible row values clears consent/completion and
  the credential pointer, increments attempt revision and preserves all local
  library/reader rows.
- Reauthorize with unchanged consent and destination preserves consent but
  installs a new configuration_id and null completion; a legacy row with no
  consent stays null until explicit disconnect + fresh consented connect.
- read_sync_settings filters lastSuccess to the current configuration and
  destination; absent values are null/absent, never inherited.
- complete_journal succeeds for a current active/verified/consented row with
  matching revision/grant/destination, including a no-upload reconcile; stale
  revision, revoked grant, cancelled ticket or failed state writes no timestamp.
- Repeated completion for the same scope returns one value; no duplicate row.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib sync_provider` passes
- [ ] Consent/version/category/destination validation is exact; no inferred approval from `approved_at`
- [ ] Changed Rust file passes `rustfmt --edition 2021 --check`; no unrelated reformat

---

### TASK-10 — Pure injected-port foreground session owner

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: TASK-03, TASK-04, TASK-07
**Spec refs**: FR-01, FR-02, FR-07, FR-08, FR-13, FR-22, FR-24, FR-26, NFR-02, NFR-03, NFR-04, NFR-08
**Files in scope**: `src/lib/sync/foreground-session.ts` (new), `src/lib/sync/foreground-session.test.ts` (new).
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript single-flight orchestration over injected acquire/cancel/finish ports and a cycle factory; no Svelte/Tauri/provider runtime imports.

**Description**: Implement one application-owned session per library with an injected acquisition port, cancellation port, finish port and cycle factory. `start()` coalesces duplicate calls onto the same promise and performs exactly one acquisition and one cycle. `cancel()` records synchronous intent, refuses to start any later stage at the next checkpoint, requests native cancellation and reports `cancelled` only after cooperative settlement; a native cancellation failure becomes a fixed error and keeps admission until settlement. A late-acquired ticket after cancellation is cancelled/finalized without executing a cycle. `dispose()` invalidates observers/run tokens, cancels and awaits settlement; old completions cannot write state. Assemble `ForegroundOutcome` with separate journal/content/application outcomes, capture progress, a fixed reason and the scoped last-success value. Map `journal-contention` to conflict, classified unreachable-provider to offline and unknown outcomes to error. Preserve the reader/catalog: no action materializes, downloads, evicts, removes or resolves anything.

**Test to write first** (TDD):

```
foreground-session.test.ts with barrier-controlled ports:
- Two start() calls return the same promise; acquire and cycle each run once.
- Cancel while acquisition is barrier-paused: a late valid ticket is
  cancelled/finished without a cycle; acquire/cancel/finish order is native
  cancel before finish; no later stage starts.
- Cancel while a cycle awaits: intent is visible immediately, the in-flight
  operation settles, no success is written and the terminal result is cancelled.
- Native cancel rejection maps to its fixed error; admission remains held while
  unresolved and is released only after settlement.
- dispose() invalidates observers, cancels, awaits settlement and ignores a
  late completion; a stale settings/run callback after replacement cannot write.
- A 3-batch run reports progress 128/256/300; outcome rows are journal,
  content and application, with application always not-applied.
- Cycle rejection with journal-contention maps to conflict, not settings
  contention; unknown rejection maps to error; neither advances last success.
- Source/import assertion finds no Svelte, Tauri, SQLite or provider runtime
  import in the module.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/foreground-session.test.ts` and `npm run check` pass
- [ ] Duplicate start produces one acquisition and one cycle; admission is released only after settlement
- [ ] No success is reported for requested, failed, deferred, cancelled or stale work
- [ ] Module is pure; ports are injected, not imported from Tauri/provider modules

---

### TASK-11 — Native foreground ticket, acquisition, cancellation and finalization

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: no
**Depends on**: TASK-02, TASK-06, TASK-09
**Spec refs**: FR-02, FR-11, FR-12, FR-13, FR-26, FR-27, FR-35, NFR-01, NFR-03, NFR-04, NFR-07
**Files in scope**: `src-tauri/src/sync_foreground.rs` (new, including tests); `src-tauri/src/lib.rs` (only the `mod sync_foreground;` declaration); `src-tauri/src/sync_http.rs` and `src/lib/sync/{provider-session,settings}{,.test}.ts` (only the `runtime-unavailable` code, fixed messages and test parity); `src-tauri/src/sync_provider.rs` (only the admission watermark field in `SyncSettingsState` and the `read_sync_settings` `admissionWatermark` output); `src-tauri/src/sync_secret.rs` (noninteractive credential presence and tests).
**Agent**: rust-engineer
**Tech context**: Tauri command/state, in-memory ticket map with bounded retention, SQLite transactional finalization, process-local admission correlation and high-water mark.

**Description**: Add the native foreground ticket module. `acquire_sync_session({requestId})` validates a canonical positive decimal `requestId` (≤20 digits, checked `u64`, above the watermark), binds the reservation to the originating trusted IPC caller and library, coalesces the same ID while acquiring, returns the same still-authoritative ticket while active, returns `contention` for a different ID during active admission, and returns `stale-session` for terminal/older IDs. It returns `AcquiredRun {requestId, runId, provider, scope, lastSuccess}` using the persisted approved/verified/active/consented configuration and a stored credential, with no prompt, refresh, capture or HTTP. `cancel_sync_run` accepts `{runId}` or `{requestId}`, records cancellation intent without releasing admission, and returns false for unknown/already-terminal targets. `finish_sync_run` is idempotent for a retained terminal ticket, transactionally checks current ownership and uncancelled state, writes the completion timestamp only for a reconciled terminal and returns `stale` for invalid ownership or `cancelled` for a cancelled ticket. On transaction failure/timeout, roll back, terminally fail the ticket, record fixed `storage-error`, release native admission and never retry the timestamp write. Restart invalidates tickets and resets process-local correlation. Add `admissionWatermark` to `read_sync_settings` from the same process-local watermark shared with the foreground state. Do not register handlers in `lib.rs`; TASK-13 owns registration.

**Test to write first** (TDD):

```
sync_foreground.rs tests with temp SQLite + fake SecretStore:
- Eligible persisted configuration -> exact AcquiredRun; requestId echoed;
  runId 1..128 ASCII; provider session carries the current generation; scope
  carries the current configuration identity/destination; lastSuccess filtered
  to that scope; zero prompt/refresh/capture/http counters.
- Same requestId while acquiring coalesces one ticket; a different ID during
  active admission returns contention; a new ID after settlement reserves a new
  ticket; an ID at/below the watermark other than the retained active ID returns
  stale-session; restart resets correlation and invalidates tickets.
- read_sync_settings reports admissionWatermark "0" initially and the advanced
  value after a reservation.
- cancel unknown -> false; cancel active -> intent true, admission retained.
- finish reconciled -> timestamp; duplicate finish -> same timestamp.
  Finish-before-cancel returns reconciled, then cancel returns false.
  Cancel-before-finish returns cancelled and writes no timestamp.
- Revoke/reauthorize between engine completion and finish -> stale, no timestamp.
- Inject transaction failure: storage-error, ticket terminal, admission
  released, no partial timestamp; repeated finish returns the same error.
- Malformed finish target/terminal -> invalid-request; no guard is held across
  credential I/O.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib sync_foreground` passes; the wave-end full `cargo test --locked ... --lib` passes (the `mod` line must compile the crate)
- [ ] Acquisition makes zero provider requests and never prompts; unsupported runtime/persisted ineligibility fails with the fixed code
- [ ] Only a native-accepted reconciled finalization advances durable completion; cancellation/failure/staleness does not
- [ ] At most one active ticket and one retained terminal ticket per library
- [ ] Changed Rust files pass `rustfmt --edition 2021 --check`; no unrelated reformat

---

### TASK-12 — Runtime-validated native adapters and inert composition

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: TASK-05, TASK-08, TASK-11
**Spec refs**: FR-04, FR-09, FR-12, FR-17, FR-23, FR-25, FR-29, FR-35, NFR-01, NFR-08
**Files in scope**: `src/lib/sync/provider-session.ts`, `src/lib/sync/native-repository.ts`, `src/lib/sync/native-http.ts`, `src/lib/sync/native-coordinator.ts`, `src/lib/sync/settings.ts`, and their test files (`provider-session.test.ts`, `native-http.test.ts`, `native-coordinator.test.ts`, `settings.test.ts`).
**Agent**: typescript-engineer
**Tech context**: Typed Tauri IPC boundary, runtime decoders for success and error shapes, fail-closed browser preview; no UI.

**Description**: Add the IPC types and runtime decoders for `AcquireInput`, `AcquiredRun`, `RunTarget`, `FinishInput`, `FinishResult`, consent/disclosure and `lastSuccess`/`admissionWatermark`, preserving the existing `ProviderSession` and transport request shapes. Validate successful native shapes as well as errors: reject null/missing/wrong types, unknown discriminants/codes, unsafe session integers, empty/non-ASCII/129-character IDs, overlong timestamps or messages, and fail closed with a fixed generic failure. Normalize journal-store rejections from the new typed `SyncError` instead of treating them as strings. Add `offline`, `journal-contention` and `runtime-unavailable` to the TS taxonomy and fixed messages (the closed union becomes 28 codes; update the existing 25-code assertion). Compose the acquired provider session with the mandatory `PublicationTransfer` in `native-coordinator.ts`; never derive provider scope or credentials from settings. Construction, preview and adapter creation must invoke zero commands except an explicit user action; progress never crosses IPC.

**Test to write first** (TDD):

```
provider-session.test.ts / native-http.test.ts / native-coordinator.test.ts /
settings.test.ts:
- Decode valid AcquiredRun/FinishResult/cancel/snapshot shapes byte-for-byte,
  including 1- and 128-character IDs and a 64-character timestamp.
- Reject null/missing/wrong fields, unknown codes/discriminants, unsafe session
  integers, empty/129-character IDs, overlong timestamps/messages and malicious
  returned messages with the fixed generic failure; never trust returned text.
- Journal-store rejection {code:'storage-error',message:...} normalizes to the
  typed SyncError; a raw string does not escape.
- Browser preview invokes zero sync commands, including settings/acquisition;
  adapter construction performs no IPC and no provider traffic.
- nativeSyncCoordinator composes the acquired session with the mandatory
  preparation transfer and does not read a settings-derived credential/scope.
- SYNC_ERROR_CODES has 28 unique entries including offline, journal-contention
  and runtime-unavailable; every code has a fixed message.
- Application progress updates invoke no IPC command.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/provider-session.test.ts src/lib/sync/native-http.test.ts src/lib/sync/native-coordinator.test.ts src/lib/sync/settings.test.ts` and `npm run check` pass
- [ ] Unknown native code or shape fails closed; 28-code union and fixed messages agree with the Rust taxonomy
- [ ] No new caller/scoped transport is introduced; no credential or scope is derived from settings
- [ ] No progress IPC and no automatic provider execution

---

### TASK-13 — Tauri handler registration and shared foreground state

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes
**Depends on**: TASK-09, TASK-11
**Spec refs**: FR-12, FR-13, FR-26, FR-35, NFR-07
**Files in scope**: `src-tauri/src/lib.rs` (handler list, shared state construction and tests), the existing registered transport command boundary in `src-tauri/src/sync_http.rs` and its tests, and the `connect_sync_provider` parameter binding in `src-tauri/src/sync_provider.rs` to preserve the established IPC envelope.
**Agent**: tauri-expert
**Tech context**: Tauri 2 `generate_handler!`, managed state, shared `SyncSessionCounter`/`SyncSettingsState`/`SecretStore`; existing handler-list test at the bottom of `lib.rs`.

**Description**: Register `acquire_sync_session`, `cancel_sync_run` and `finish_sync_run` exactly once in the production handler list and manage the foreground state. Construct it with the same `SyncSessionCounter` used by the native transport and lifecycle, the same `Arc<SecretStore>`, the same `SyncSettingsState`/provider-store authority and the same admission watermark. Do not add private request transports, do not wire materialization/download/eviction and do not expose provider credentials, scope or the native generation beyond the `AcquiredRun` contract. Extend the existing handler-list test to assert each command appears once and that the removed caller-scoped transport remains absent.

**Test to write first** (TDD):

```
lib.rs tests:
- The production generate_handler! list contains acquire_sync_session,
  cancel_sync_run and finish_sync_run exactly once; the macro appears once.
- No caller-scoped transport or request command is reintroduced.
- Constructing the production state shares one session counter between request
  state, lifecycle and foreground; the foreground state is managed.
- The handler-list test fails before registration and passes after it.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib` passes
- [ ] No materialization, download, eviction, removal or resume wiring is added
- [ ] Changed Rust file passes `rustfmt --edition 2021 --check`; no unrelated reformat

---

### TASK-14 — App-owned session, status surface and reader/library separation

**Wave**: 6
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: no
**Depends on**: TASK-04, TASK-10, TASK-12
**Spec refs**: FR-01, FR-10, FR-14, FR-15, FR-16, FR-17, FR-18, FR-19, FR-20, FR-21, FR-22, FR-23, FR-24, FR-25, NFR-02, NFR-05, NFR-06
**Files in scope**: `src/App.svelte`, `src/SyncStatus.svelte` (new), `src/style.css`, `e2e/foreground-sync.spec.ts` (new), and the native mock in `e2e/catalog-conflict.spec.ts` only if a library settings read is newly expected. Do not edit `SyncSettings.svelte`, `e2e/sync-settings.spec.ts` or `e2e/reader.spec.ts`.
**Agent**: ui-designer
**Tech context**: Svelte 5 runes, existing library section/reader branch, scoped live region, Playwright strict native mocks; UI canon absent.

**Description**: Construct one foreground session per library above the library/reader branch in `src/App.svelte`, so opening a book or closing/reopening the settings panel neither destroys nor restarts the run and reopening observes the same snapshot/outcome. Pass immutable state snapshots and explicit start/cancel actions to the library surface. Add `src/SyncStatus.svelte` rendering the nine states, distinct disabled reasons, three separately labelled outcomes (journal, content, application not applied), destination/configuration-scoped last-success time, cancellation-pending detail and fixed sanitized reasons. Keep all synchronization controls/status in the library; the reader must contain no synchronization surface. Synchronization availability must not be derived from the existing book-opening busy flag. Closing the settings surface must not cancel the run; focus returns to its trigger and each status change is announced through a panel-scoped `role="status"` region. Browser preview must invoke zero synchronization commands. Do not materialize, download, evict, remove, resume or auto-resolve anything; preserve the advisory catalog, selected book and any open conflict review.

**Test to write first** (TDD):

```
e2e/foreground-sync.spec.ts with strict native mocks:
- Seed an eligible configuration, credential, consent and preparation; start a
  multi-batch run, duplicate the start, open a book, return, close and reopen
  settings: one acquire/run sequence, same progress/status and no second run.
- Reader DOM contains no sync control/status while the library status remains
  observable; book opening is not blocked and a busy import does not change the
  sync action's enabled state.
- An error/offline/conflict outcome renders exactly one state; a reconciled
  outcome renders three separate rows with application "not applied" and a
  scoped last-success label containing destination and configuration.
- A late completion after a replacement/switch cannot update the current status.
- Unknown mock commands throw; browser preview invokes zero sync commands.
- Sentinels (token, keyring ID, private path, HTML, note text) never appear in
  status text, DOM or browser persistence.
- The advisory catalog, selected book and an open conflict review are unchanged
  after success and failure; no M4 call is observed.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm run check`, `npm run build` and `npx playwright test e2e/foreground-sync.spec.ts e2e/reader.spec.ts e2e/catalog-conflict.spec.ts` pass
- [ ] One session per library survives reader open and panel close/reopen; the reader has no sync surface
- [ ] Status and availability are independent of the book-opening busy flag
- [ ] UI compliance — CANON ABSENT at plan time (`docs/canon/ui-design-bible.md` does not exist); this criterion is advisory. The implementation traces to `SyncSettings.svelte`, `RemoteCatalog.svelte` and `src/style.css` conventions and records any uncovered case with a `<!-- CANON GAP: ... -->` comment.

---

### TASK-15 — Settings lifecycle, retained-row labels and disclosure/switch flow

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: no
**Depends on**: TASK-12, TASK-14
**Spec refs**: FR-14, FR-15, FR-16, FR-17, FR-18, FR-19, FR-22, FR-23, FR-25, FR-27, FR-28, FR-29, FR-32, FR-34, NFR-05
**Files in scope**: `src/SyncSettings.svelte`, `src/App.svelte` (wiring of settings actions only), `e2e/sync-settings.spec.ts`. No other production/test files.
**Agent**: ui-designer
**Tech context**: Svelte 5 setup panel, retained native provider rows, disclosure consent, Playwright strict native mocks; UI canon absent.

**Description**: Make the settings surface emit explicit lifecycle actions to the App-owned session instead of owning a run or discarding the session handle. Replace "connected" for a retained inactive row with a distinct inactive/disconnected label; distinguish disabled, unverified, verification-failed and verified-active configurations. Present provider/destination switching as an explicit action that discloses the new destination and the exact categories the next synchronization may send before confirmation; decline preserves the former setup and writes nothing, confirmation is a disconnect followed by a freshly consented connect (not an in-place mutation). Send consent only through the connect input, never infer it during reauthorization, and never start synchronization on connect/reauthorize/consent. Use the foreground action disabled reason from the App state, keep provider authorization cancellation separate from foreground cancellation, return focus to the trigger on close and announce state changes through the scoped live region. Update the E2E native mock to model the native retained inactive row instead of deleting it.

**Test to write first** (TDD):

```
e2e/sync-settings.spec.ts:
- Mock disconnect returns a retained inactive row (not deletion); the UI shows
  inactive/disconnected, never "connected".
- Mock unverified and verification-failed rows render distinct disabled reasons;
  a verified active row renders as active.
- Switch: the confirmation names the new destination and the exact four
  categories; decline sends no command and preserves the former setup; confirm
  sends disconnect then a connect carrying disclosureVersion 1/categories and a
  new destination.
- Reauthorization with missing legacy consent cannot enable foreground
  publication; the action stays disabled until explicit disconnect + fresh
  consented connect.
- Panel close returns focus to the trigger; each state change updates the
  scoped role="status" region; no keyboard trap.
- Authorization cancel is not offered as foreground cancellation; foreground
  cancellation remains available only while a run is admitted.
- No command is sent at startup, on panel open, on book open, on connect,
  reauthorize or consent.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm run check`, `npm run build` and `npx playwright test e2e/sync-settings.spec.ts e2e/foreground-sync.spec.ts` pass
- [ ] A retained inactive/unverified/failed row is never described as connected
- [ ] Destination change requires recorded disclosure before any upload of existing journal history
- [ ] UI compliance — CANON ABSENT at plan time (`docs/canon/ui-design-bible.md` does not exist); this criterion is advisory. The implementation traces to the existing settings/catalog/stylesheet conventions and records any uncovered case with a `<!-- CANON GAP: ... -->` comment.

---

### TASK-15A — Noninteractive settings snapshot

**Wave**: 7  
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: yes  
**Depends on**: TASK-11, TASK-14  
**Spec refs**: FR-23, FR-25, NFR-08  
**Files in scope**: `src-tauri/src/sync_provider.rs` and its colocated tests.  
**Agent**: rust-engineer  
**Tech context**: SQLite-backed settings snapshot and existing prompt-free SecretStore port.

**Description**: The library now reads settings at startup. Make that descriptive read use the noninteractive presence port and fail closed for absent or unsupported backends; do not unlock the keyring or alter explicit setup/reauthorization.

**Test to write first** (TDD): Read a persisted configuration with a locked fake credential; retain its descriptive row while proving zero interactive reads and reporting it unavailable.

**Acceptance criteria**:
- [ ] Red-to-green regression, locked Rust library suite passes.
- [ ] Native startup settings read cannot prompt or start provider traffic, and existing snapshot shape remains compatible.

### TASK-16 — Engineering documentation and docs-policy assertions

**Wave**: 8
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: no
**Depends on**: TASK-13, TASK-15
**Spec refs**: FR-36, NFR-09
**Files in scope**: `docs/sync.md`, `docs/architecture.md`, `docs/development.md`, `scripts/docs-policy.test.mjs` (documentation assertions only). No source, test-fixture or evidence-register changes.
**Agent**: tauri-expert
**Tech context**: Engineering documentation for Tauri IPC, native ownership and synchronization validation levels; existing `scripts/docs-policy.test.mjs` policy suite.

**Description**: Document the application-owned foreground session, the nine displayed states, inert restart acquisition, cooperative cancellation and storage-failure retirement, disclosure consent/switch, the three separate outcomes, configuration/destination-scoped completion and the M4/M6 exclusions. Distinguish reached/wired manual runtime behavior from verified production behavior and make no installed, live-provider or production claim beyond observed evidence. Update the closed error-code count from 25 to the new 28-code taxonomy (including `offline`, `journal-contention`, `runtime-unavailable`). Update `docs/architecture.md`'s native trust-boundary module list with `sync_foreground.rs`, `foreground-session.ts` and the provider-store ownership, and `docs/development.md`'s synchronization validation levels with the deterministic M3 checks and the owner-gated/unverified lanes. Remove any stale "no session exists" statement.

**Test to write first** (TDD):

```
scripts/docs-policy.test.mjs (write assertions first, then make them pass):
- docs/sync.md names foreground-session.ts, acquire_sync_session,
  cancel_sync_run, finish_sync_run, the nine states, cooperative cancellation,
  disclosure consent/switch, configuration-scoped completion, M4/M6 exclusions
  and the 28-code taxonomy.
- docs/architecture.md lists sync_foreground.rs and foreground-session.ts and
  states that the provider store remains the configuration authority.
- docs/development.md separates wired/deterministic validation from
  installed/live lanes and lists the M3 commands.
- No assertion accepts an installed/live claim that deterministic tests cannot
  support; stale "session absent" text fails the checklist.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `node --test scripts/docs-policy.test.mjs` and `npm run test:tooling` pass
- [ ] Documentation is updated in the same milestone change set as the code (see plan assumption)
- [ ] No installed, native-smoke, live-provider or release claim is introduced

---

### TASK-17 — Full verification and post-verification evidence binding

**Wave**: 9
**Status**: archived
**Archived-date**: 2026-12-13
**Parallel**: no
**Depends on**: TASK-16
**Spec refs**: FR-37, NFR-09
**Files in scope**: `docs/evidence/register.json`, `docs/evidence/README.md` (M3 summary and taxonomy clarification), `scripts/check-evidence.test.mjs` (M3 policy assertions only), `docs/evidence/reports/m3-foreground-sync.md` (new verification report). No source or test changes outside the evidence tooling test.
**Agent**: tauri-expert
**Tech context**: Evidence register schema/tiers, `scripts/check-evidence.mjs`, Linux/browser deterministic verification, post-verification commit binding.

**Description**: Run the complete deterministic verification set after the documentation task, record the actual commands/results and the real 40-hex commit supplied by the orchestrator for the verified code commit, and add only `landed-component` or `product-wiring` M3 rows with `provider: "n/a"` and a reached path. No `verified-release` row, no installed/native-smoke/live-provider claim, no invented SHA and no synthetic pass. Use `linux-library` or `browser-simulation` environments consistent with what actually ran. If the code commit SHA is not available, leave the task blocked rather than fabricating it. The validator must exit 0, and the report must name the baseline formatting debt (80 pre-existing hunks) and the fact that it was not cleaned.

**Test to write first** (TDD):

```
scripts/check-evidence.test.mjs (write assertions first):
- At least one M3 foreground record exists with tier in
  {landed-component, product-wiring}, provider "n/a", a 40-hex commit, a
  non-empty reachedPath naming the new modules and a disposition consistent with
  the executed environment.
- No M3 record has tier "verified-release", environment "release",
  provider "dropbox"/"webdav" or an installed-native-smoke claim.
- A synthetic record claiming verified-release for M3 fails the assertion.
Then add the real rows/report and run the validator; the test must pass only
with allowed tiers and the real commit.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm run check` passes
- [ ] `npm test` passes
- [ ] `npm run build` passes
- [ ] `npm run test:tooling` passes
- [ ] `npm run check:evidence` exits 0
- [ ] `npx playwright test` passes (Chromium/WebKit; install browsers first only if the environment lacks them)
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib` passes
- [ ] `rustfmt --edition 2021 --check` passes on every Rust file changed by TASK-01, TASK-02, TASK-05, TASK-06, TASK-09, TASK-11 and TASK-13; the 80 pre-existing whole-tree hunks are reported, not cleaned
- [ ] Every M3 register row is `landed-component`/`product-wiring`, `provider: "n/a"`, names a reached path and records only the real verified code commit
- [ ] No installed, native-smoke, live-provider or release evidence is claimed

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. Run the wave-end gate from §3 after every wave. A red gate blocks the next wave; do not mark tasks complete on a scoped test alone when the gate fails.
8. Rust files listed in §3 are serialized across waves. No two same-wave tasks may write the same production file, and shared provider-store methods are added only by the task that owns the current wave.
9. No live provider, real credential, provider probe script, network destination, release workflow, CI permission or evidence-validation bypass may be introduced or executed. Use fake stores, scripted providers and injected senders.
10. Preserve the baseline formatting debt: do not reformat unrelated Rust or TypeScript, do not change formatter/linter configuration and do not claim whole-tree `cargo fmt -- --check` as green. Only changed Rust files must pass `rustfmt --edition 2021 --check`.
11. Evidence truthfulness is mandatory: no invented commit SHA, no `verified-release` row, no installed/native-smoke/live-provider claim, and no tier substitution. If the verified commit is unavailable, the evidence task is blocked.
12. UI canon is absent at plan time. The advisory canon criterion on TASK-14/TASK-15 carries the `CANON GAP` notice; no component/token/anchor may be invented.
13. FR-36 documentation lands in the milestone change set before completion; if the operator requires literal single-commit atomicity, squash code and documentation at integration.
14. NFR-07 is reviewed for every changed module: one responsibility per module, no prohibited import in the pure session/status modules, aggregate cyclomatic complexity ≤500 per changed handwritten source file with an available analyzer (report if measurement is unavailable), and no unrelated helper/layer expansion.

---

## 6. Plan Changes

<!-- Append-only log. One line per change, structured format.
     If this SP derives from a LP, deviations that affect downstream
     milestones must be flagged with [LP-IMPACT] for propagation. -->

<!-- - YYYY-MM-DD | TASK-XX | added/removed/changed | reason | [LP-IMPACT] if applicable -->
- 2026-12-12 | TASK-02 | Keep additive IPC code and message parity in the same wave; native transport classifies connectivity, while TASK-03 owns journal CAS exhaustion.
- 2026-12-12 | TASK-03 | Preserve the result shape when preparation supplied no evidence; only an explicit preparation result contributes content coverage.
- 2026-12-12 | TASK-05 | Format touched Rust code only. The 47 remaining rustfmt hunks in `sync_store.rs` cover unchanged baseline lines; whole-file formatting would reformat unrelated code.
- 2026-12-12 | TASK-07 | Pass the optional cooperative checkpoint into each capture batch so cancellation between native reads and commits stops the next snapshot; preserve the existing no-control callers and exact-sequence acknowledgements.
- 2026-12-12 | TASK-07 | Expose progress through the controlled foreground path while preserving the original result shape for existing no-control callers.
- 2026-12-12 | TASK-08 | Foreground owner consumes the aggregate `PreparationError` count and maps codes through its closed status taxonomy. A raw provider message is never passed through as status.
- 2026-12-12 | TASK-06 | Extend scope for actual grant-keyed token caching, durable pending-versus-retired cleanup ownership, and the existing composition regression that reads the migrated keyring address.
- 2026-12-12 | TASK-11 | Update fixed `runtime-unavailable` code parity in both languages in the same wave so the native parity test stays green.
- 2026-12-13 | TASK-13 | Verify explicit disclosure in the native registered transport path as well as foreground acquisition. Legacy-compatible setup alone must not permit provider data requests (FR-29/34).
- 2026-12-13 | Wave 3 | Verified 229 Rust and 255 frontend tests. The store records the latest distinct success; retained ticket idempotency is TASK-11. The owner rejects contradictory terminal replies and success for a different scope.
- 2026-12-13 | TASK-11 | Use the native noninteractive presence seam and apply runtime and trusted-caller eligibility before access; TypeScript cannot enforce these native boundaries.
- 2026-12-13 | Wave 4 | Verified 261 Rust and 255 frontend tests. Native acquisition restricts caller, generation and runtime; prompt-free presence is implemented on Linux and unsupported runtimes remain disabled.
- 2026-12-13 | Wave 5 | Preserve the existing `{input: …}` envelope for connect with additive disclosure; align the Rust parameter name rather than breaking callers. Rejection codes are mapped to fixed messages even if the native reply carries other text.
- 2026-12-13 | Wave 5 | Verified 265 Rust and 281 frontend tests. The three foreground commands are registered once; transport independently checks persisted consent, and native adapter construction is inert.
- 2026-12-13 | TASK-15A | Library startup now reads settings, so use the existing prompt-free native presence port for the descriptive snapshot as well as acquisition.
- 2026-12-13 | Wave 6 | Verified 48 Chromium/WebKit tests with two workers, including the same gated run through a reader transition. Svelte checks, 281 frontend tests and build passed.
- 2026-12-13 | Wave 7 | Verified 70 Chromium/WebKit tests and 268 Rust tests. Confirmed switches settle the previous run before revocation; failed switches refresh native state and clear submitted credentials. Startup settings are noninteractive.
- 2026-12-13 | Wave 8 | Verified 210 tooling tests; engineering documentation describes reached behavior without claiming installed or live-provider acceptance. TASK-17 also owns the evidence README M3 summary.
- 2026-12-13 | Wave 9 | Evidence bound to local code commit `1da5bad`: 268 Rust, 281 frontend, 70 browser and 212 tooling tests passed, with 23 records accepted by the evidence validator. No installed or live-provider result is claimed.
- 2026-12-12 | Wave 2 | TASK-07 and TASK-08 scoped checks passed; 233 frontend tests and 215 Rust library tests passed. Conformance stopped at TASK-06 after its retry: `approve_inner`/`revoke_owned` can promote an already reserved, in-flight credential when moving a row's grant pointer. Another process can then delete the old account and discard bookkeeping using only its own `mutation_in_flight` registry; a late write from the first process can leave an untracked retired credential. Keep reservations pending across pointer moves until the owning attempt proves settlement; add a two-connection/backend-barrier regression before proceeding. No Wave 3 work, commit, push or live request.
- 2026-12-12 | Wave 2 | Completed on resume. Pointer moves now preserve pending cleanup ownership, and deletion requires durable eligibility. The cross-process regression passed, together with all 217 Rust library tests and 233 frontend tests. The original failing regression was not weakened.
- 2026-12-12 | Wave 1 | Verified 200 Rust library tests, 221 frontend tests, Svelte diagnostics, production build, 205 tooling tests and the evidence validator. Native compare-and-swap returns the reserved row; late text/binary replies cannot advance stale work. Scope checked against the baseline. No release evidence claimed.
