> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Milestone 4 — Materialization, conflicts and content lifecycle

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_plan: docs/plans/lp-20261212-implement-minima-specification-plan.md
parent_milestone: 4
```

**Date**: 2026-12-14  
**Author**: sp-planner  
**Status**: archived
**Archived-date**: 2026-12-14
**Spec ref**: [Milestone 4 — Materialization, conflicts and content lifecycle](../specs/sp-20261213-m4-materialization-spec.md)

---

## 1. Context

This SP implements LP milestone 4 (`docs/plans/lp-20261212-implement-minima-specification-plan.md` §6, "Materialization, conflicts and content lifecycle"), parent `FR-13`–`FR-17` and `MC-01`–`MC-03`, against the approved spec §1–§8 (OQ-27–OQ-32 resolved; OQ-33 canon-deferred; §6.3 Help Impact is absent, so no help-update wave is generated). The assessed baseline is `main` at `933f4fe` with M1–M3 landed. The milestone adds one combined per-publication native transaction and additive materialization outcomes, exact-head annotation review with factual provenance, an independent durable content-availability/evidence model with a versioned migration, guarded selective download/offline reopen/eviction/redownload/confirmed global removal, explicit remote resume adoption with isolated locator validation, runtime-validated IPC adapters, application-owned composition and panels with focus lifecycle, engineering documentation, and deterministic verification evidence. It preserves SQLite authority, pure-domain boundaries, the shared reader gate, M3 journal-only status, the closed error taxonomy and no unsolicited network/scheduling.

**Plan-level assumptions**

- `[ASSUMED]` `docs/canon/ui-design-bible.md` is absent at plan time (OQ-33 canon-deferred). UI tasks use existing `src/style.css` conventions; their canon criterion is advisory and a `<!-- CANON GAP: ... -->` note records any uncovered case.
- `[ASSUMED]` Whole-tree Rust formatting has pre-existing drift in four untouched files. Only Rust files changed by a task must pass `rustfmt --edition 2021 --config skip_children=true --check <file>`; no task reformats unrelated files or changes formatter configuration.
- `[ASSUMED]` `src/lib/sync/provider-session.ts` keeps its closed 28-code error union and fixed helpers unchanged; M4 adapters import it read-only. No task writes it; if implementation needs a change, add a §6 Plan Change before editing.
- `[ASSUMED]` Spec §4.1's "same change set" is satisfied by the milestone change set ordered by this plan; if literal single-commit integration is required, squash the docs/evidence changes at integration.
- `[ASSUMED]` TASK-30 records only a real 40-hex code commit supplied by the orchestrator after verification. If that SHA is unavailable or verification does not pass, TASK-30 remains blocked; no SHA, tier or pass claim is invented.
- `[ASSUMED]` `src-tauri/src/lib.rs` is serialized as four ordered edits — TASK-01 (`mod content_store;`), TASK-04 (`mod reader_lease;`), TASK-15 (`mod materialization_store;`), TASK-28 (handler registration and managed lease state) — so each new Rust module compiles and tests red→green in its own task.

**Canon notice**

<!-- CANON ABSENT — no docs/canon/ui-design-bible.md found.
     Ask the project owner to establish the UI canon to enable compliance gating. -->

> **⚠️ Spec gaps**: none blocking. The spec is implementation-ready; OQ-33 is a recorded canon deferral, not a missing requirement.

---

## 2. Dependency Graph

```mermaid
graph TD
    T01["TASK-01"] --> T05["TASK-05"]
    T02["TASK-02"] --> T05
    T01 --> T06["TASK-06"]
    T04["TASK-04"] --> T06
    T03["TASK-03"] --> T07["TASK-07"]
    T03 --> T08["TASK-08"]
    T03 --> T09["TASK-09"]
    T03 --> T10["TASK-10"]
    T03 --> T11["TASK-11"]
    T03 --> T12["TASK-12"]
    T03 --> T13["TASK-13"]
    T01 --> T14["TASK-14"]
    T02 --> T14
    T05 --> T14
    T01 --> T15["TASK-15"]
    T04 --> T15
    T05 --> T15
    T02 --> T16["TASK-16"]
    T05 --> T16
    T03 --> T17["TASK-17"]
    T07 --> T17
    T03 --> T18["TASK-18"]
    T10 --> T18
    T13 --> T18
    T15 --> T19["TASK-19"]
    T07 --> T20["TASK-20"]
    T08 --> T20
    T11 --> T20
    T17 --> T20
    T18 --> T20
    T19 --> T21["TASK-21"]
    T20 --> T22["TASK-22"]
    T10 --> T22
    T13 --> T22
    T17 --> T22
    T18 --> T22
    T21 --> T23["TASK-23"]
    T22 --> T24["TASK-24"]
    T09 --> T24
    T12 --> T24
    T13 --> T24
    T22 --> T25["TASK-25"]
    T11 --> T25
    T10 --> T25
    T18 --> T25
    T13 --> T25
    T23 --> T26["TASK-26"]
    T25 --> T27["TASK-27"]
    T24 --> T27
    T12 --> T27
    T20 --> T27
    T04 --> T28["TASK-28"]
    T06 --> T28
    T14 --> T28
    T16 --> T28
    T15 --> T28
    T19 --> T28
    T21 --> T28
    T23 --> T28
    T26 --> T28
    T06 --> T29["TASK-29"]
    T14 --> T29
    T16 --> T29
    T27 --> T29
    T26 --> T29
    T24 --> T29
    T25 --> T29
    T28 --> T30["TASK-30"]
    T29 --> T30
```

---

## 3. Execution Waves

### Wave 1 — Content/provider schema and platform-free contract

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Content schema v2 and transactional migration (`content_store.rs`, lib.rs module line) | ✓ | — |
| TASK-02 | Provider verification epoch and configuration invalidation | ✓ | — |
| TASK-03 | Shared materialization contract, runtime validators and fixed copy | ✓ | — |

### Wave 2 — Native lease/content APIs, pure domain planners, engine and typed adapters

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-04 | Native per-book reader/mutation lease registry | ✓ | — |
| TASK-05 | Content availability and recoverability store operations | ✓ | TASK-01, TASK-02 |
| TASK-07 | Pure combined publication projection planning | ✓ | TASK-03 |
| TASK-08 | Pure annotation review and exact-head resolution planning | ✓ | TASK-03 |
| TASK-09 | Pure remote resume review and locator-only adoption planning | ✓ | TASK-03 |
| TASK-10 | Pure content lifecycle and independent catalog availability | ✓ | TASK-03 |
| TASK-11 | Additive foreground materialization result formatting | ✓ | TASK-03 |
| TASK-12 | Isolated offline CFI locator validator in `engine.ts` | ✓ | TASK-03 |
| TASK-13 | Runtime-validated typed IPC adapters | ✓ | TASK-03 |

### Wave 3 — Store integration, native projection/verification, persistent ports and gate/transfer

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-06 | Library/reading store migration entry, bytes separation, v2 reads and leased write | ✓ | TASK-01, TASK-04 |
| TASK-14 | Sync store migration entry, legacy compatibility and BLOB-free catalog listing | ✓ | TASK-01, TASK-02, TASK-05 |
| TASK-15 | Native combined publication transaction and tombstone projection | ✓ | TASK-01, TASK-04, TASK-05 |
| TASK-16 | Native recoverability verification command and cancellation seam | ✓ | TASK-02, TASK-05 |
| TASK-17 | Persistent `SyncStorage` ports, repository and fake storage | ✓ | TASK-03, TASK-07 |
| TASK-18 | Reader/mutation gate integration and explicit transfer orchestration | ✓ | TASK-03, TASK-10, TASK-13 |

### Wave 4 — Native annotation resolution and session projection/review

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-19 | Native annotation resolution transaction | ✓ | TASK-15 |
| TASK-20 | Materialization-session projection and annotation-review orchestration | ✓ | TASK-07, TASK-08, TASK-11, TASK-17, TASK-18 |

### Wave 5 — Native content installation/redownload and session lifecycle

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-21 | Native content installation and redownload transactions | ✓ | TASK-19 |
| TASK-22 | Materialization-session lifecycle orchestration | ✓ | TASK-10, TASK-13, TASK-17, TASK-18, TASK-20 |

### Wave 6 — Native eviction/removal, session resume and catalog/lifecycle UI

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-23 | Native eviction and global removal transactions | ✓ | TASK-21 |
| TASK-24 | Materialization-session resume review and adoption orchestration | ✓ | TASK-09, TASK-12, TASK-13, TASK-22 |
| TASK-25 | Catalog availability, lifecycle controls, confirmations and M4 status UI | ✓ | TASK-10, TASK-11, TASK-13, TASK-18, TASK-22 |

### Wave 7 — Native resume adoption and review panels/reader UI

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-26 | Native resume adoption transaction | ✓ | TASK-23 |
| TASK-27 | Annotation/resume review panels, App wiring and reader flow | ✓ | TASK-12, TASK-20, TASK-24, TASK-25 |

### Wave 8 — Command registration and engineering documentation

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-28 | Tauri handler registration and shared managed lease registry | ✓ | TASK-04, TASK-06, TASK-14, TASK-15, TASK-16, TASK-19, TASK-21, TASK-23, TASK-26 |
| TASK-29 | Engineering documentation and docs-policy assertions | ✓ | TASK-06, TASK-14, TASK-16, TASK-24, TASK-25, TASK-26, TASK-27 |

### Wave 9 — Full deterministic verification and evidence binding

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-30 | Full verification run, post-verification M4 register rows and report | — | TASK-28, TASK-29 |

### File ownership and serialization

| Shared file | Ordered writers (waves) | Rule |
|---|---|---|
| `src-tauri/src/lib.rs` | TASK-01 (W1) → TASK-04 (W2) → TASK-15 (W3) → TASK-28 (W8) | Only module lines first three; handlers/state only TASK-28; rustfmt with `--config skip_children=true`. |
| `src-tauri/src/content_store.rs` | TASK-01 (W1) → TASK-05 (W2) | Migration/schema first; additive APIs second. |
| `src-tauri/src/materialization_store.rs` | TASK-15 (W3) → TASK-19 (W4) → TASK-21 (W5) → TASK-23 (W6) → TASK-26 (W7) | One additive slice per wave; no concurrent writers. |
| `src-tauri/src/sync_provider.rs` / `sync_provider_schema.sql` | TASK-02 (W1) only | Provider helpers consumed read-only by TASK-16/TASK-23. |
| `src-tauri/src/sync_store.rs` | TASK-14 (W3) only | Existing sync + catalog read slice; no later writer. |
| `src-tauri/src/library_store.rs`, `reading_store.rs` | TASK-06 (W3) only | Migration entry, v2 reads, leased write, hidden errors. |
| `src-tauri/src/sync_http.rs`, `sync_foreground.rs` | TASK-16 (W3) only | Verification command and ticket seam; no other writer. |
| `src-tauri/src/reader_lease.rs` | TASK-04 (W2) only | Registry + command functions; registered by TASK-28. |
| `src/lib/sync/persistent.ts` | TASK-17 (W3) only | Ports + repository/strengthened fake storage. |
| `src/lib/sync/native-repository.ts`, `src/lib/native-library.ts`, `src/lib/native-state.ts` | TASK-13 (W2) only | Typed adapters; v2 reads/leased calls. |
| `src/lib/sync/provider-session.ts` | **no writer** | Closed 28-code taxonomy and helpers preserved; imported read-only. |
| `src/lib/storage.ts` | TASK-18 (W3) → TASK-22 (W5) → TASK-24 (W6) | Gate composition, lifecycle factory, resume composition. |
| `src/lib/sync/materialization-session.ts` | TASK-20 (W4) → TASK-22 (W5) → TASK-24 (W6) | Create projection/review slice, then additive lifecycle, then resume. |
| `src/App.svelte`, `src/RemoteCatalog.svelte`, `src/style.css` | TASK-25 (W6) → TASK-27 (W7) | Lifecycle/catalog UI first; review panels/reader wiring second. |
| `src/SyncStatus.svelte` | TASK-25 (W6) only | Additive M4 rows, M3 rows unchanged. |
| `docs/sync.md`, `docs/architecture.md`, `docs/reading-core.md`, `docs/development.md`, `scripts/docs-policy.test.mjs` | TASK-29 (W8) only | Docs assertions first, then docs. |
| `docs/evidence/register.json`, `docs/evidence/README.md`, `scripts/check-evidence.test.mjs`, `docs/evidence/reports/m4-materialization.md` | TASK-30 (W9) only | Bound to orchestrator-supplied verified commit SHA. |

### Wave-end gates

After all tasks in each wave land and are merged, the orchestrator runs the narrow checks named in each task, then a shared-crate compile/test gate for the affected language (Rust `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib` filter or full lib as appropriate; `npm run check` and relevant Vitest files when TS files were touched). Full deterministic verification and browser suites run once in the final wave TASK-30; tasks do not run live providers, network probes, installs or release packaging.

### FR traceability

| FR | Primary tasks |
|---|---|
| FR-01, FR-02, FR-03 | TASK-07, TASK-15, TASK-17, TASK-20 |
| FR-04 | TASK-03, TASK-11, TASK-20, TASK-25 |
| FR-05 | TASK-04, TASK-06, TASK-18, TASK-20 |
| FR-06, FR-07, FR-08, FR-09 | TASK-08, TASK-19, TASK-20, TASK-27 |
| FR-10 | TASK-01, TASK-05, TASK-06, TASK-10, TASK-14, TASK-13 |
| FR-11 | TASK-10, TASK-13, TASK-14, TASK-25 |
| FR-12, FR-13, FR-14 | TASK-10, TASK-18, TASK-21, TASK-25 |
| FR-15 | TASK-01, TASK-02, TASK-05, TASK-10, TASK-16, TASK-22, TASK-25 |
| FR-16, FR-17 | TASK-05, TASK-10, TASK-22, TASK-23, TASK-25 |
| FR-18, FR-19, FR-20 | TASK-07, TASK-10, TASK-15, TASK-22, TASK-23, TASK-25, TASK-27 |
| FR-21, FR-22 | TASK-10, TASK-18, TASK-21, TASK-22, TASK-25 |
| FR-23, FR-24, FR-25, FR-26 | TASK-09, TASK-12, TASK-13, TASK-24, TASK-26, TASK-27 |

---

## 4. Tasks

### TASK-01 — Content schema v2 and transactional migration

**Wave**: 1  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: —  
**Spec refs**: FR-10, FR-15, NFR-02, NFR-04, NFR-05  
**Files in scope**: `src-tauri/src/content_store.rs` (new; migration/schema portion and its `#[cfg(test)]` module), `src-tauri/src/content_schema_v2.sql` (new), `src-tauri/src/lib.rs` (only add `mod content_store;`)  
**Agent**: rust-engineer  
**Tech context**: Rust `rusqlite` transactional DDL, versioned SQLite schema migration and native trigger replacement.

**Description**: Create the versioned content schema and migration entry `content_store::migrate(&mut Connection)`. Add `books.removed`, `publication_content` (`book_id` fingerprint primary key, nonnegative `generation`, `status present|absent`, `origin import|download`, nullable `byte_length`/`data` with present/absent checks and ≤50 MiB bound), `content_recoverability` (`evidence_id`, unique `book_id`, `configuration_id`, `verification_epoch`, `fingerprint`, `byte_length`, `verified_at` audit time), `sync_provider.content_verification_epoch` compatibility and `sync_migrations` version 2. Run one `IMMEDIATE` transaction: fresh stores create latest tables and run the existing v1 seed once; v1 upgrades rebuild `books` without data, copy each BLOB exactly once to present generation-0 content with origin import, preserve reading rows/journal/observations/outbox/acknowledged and pending sequences, derive initial `removed` from sole observed tombstone facts, drop and recreate all four named triggers with latest bodies (no outbox triggers for content/evidence), install latest triggers before version 2 commit, and abort without data loss on corrupt hash/length. Do not add content/evidence query APIs here; TASK-05 adds them.

**Test to write first** (TDD):
```
- Build a v1 schema database with two book BLOBs, reading_states, a journal
  document with observations, acknowledged and pending outbox rows and seeded
  sequences; run content_store::migrate. Assert PRAGMA/user_version or
  sync_migrations=2, books has no data column, publication_content has both
  rows present/generation 0/origin import with exact bytes/hash/length,
  removed is true only for the sole observed tombstone fixture, reading/journal/
  observations/outbox/sequence values are unchanged, and all four triggers
  exist with changed metadata-only trigger bodies.
- Re-run migrate on the v2 database: assert 0 changed rows and 0 sequence changes.
- Corrupt one source byte_length/hash or inject a SQLite failure after schema
  copy begins: assert the transaction rolls back, the v1 schema/data is still
  readable, the next clean run migrates retained v1 rows and commits v2, and a
  further rerun changes 0 rows/sequences.
- A fresh database migrates to the same v2 schema and seeds version-1 work once.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib content_store` passes
- [ ] Changed Rust files pass `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/content_store.rs src-tauri/src/lib.rs` with no unrelated reformat
- [ ] Migration is one `IMMEDIATE` transaction; interrupted runs leave v1 readable and the next run actually migrates retained rows; only an already-v2 rerun is zero-row
- [ ] No `books.data` column or duplicate BLOB remains; reading/journal/outbox/sequence preservation is asserted

---

### TASK-02 — Provider verification epoch and configuration invalidation

**Wave**: 1  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: —  
**Spec refs**: FR-15, NFR-02, NFR-08  
**Files in scope**: `src-tauri/src/sync_provider_schema.sql`, `src-tauri/src/sync_provider.rs` (including its `#[cfg(test)]` module)  
**Agent**: rust-engineer  
**Tech context**: Native provider lifecycle CAS, additive SQLite column migration and verification-epoch authority.

**Description**: Add `content_verification_epoch INTEGER NOT NULL DEFAULT 0` compatibly to `sync_provider` fresh and old rows. Make connect, reauthorize, disconnect, provider switch, destination replacement, verification loss/failure, revocation and corrupt/missing remote-object invalidation atomically advance the verification epoch or replace the configuration identity. Expose a crate-private current approved/verified/active provider scope accessor (configuration id, epoch, active, verification, approval, destination) for same-transaction evidence checks; no cached frontend/native configuration object grants recoverability. Upload acknowledgement, journal convergence or caller booleans cannot mint evidence. Late old-session/old-epoch reads cannot recreate proof.

**Test to write first** (TDD):
```
- Open an old provider schema without the epoch column; run initialization:
  add the column with default 0 and preserve every existing row/flag/destination.
- Connect/activate provider A, capture configuration_id and epoch. Reauthorize,
  disconnect, switch provider, replace destination and fail verification in
  separate fixtures: assert configuration identity or epoch changes and the
  previous scope cannot match the current scope.
- Insert an old-scope scope snapshot, change the provider, then assert a
  late evidence admission using the old scope is rejected as stale; the current
  verified/active/approved scope reads the exact current identity.
- Verify no method records evidence from upload acknowledgement, journal
  completion or a caller-supplied boolean.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib sync_provider` passes
- [ ] Changed Rust files pass `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/sync_provider.rs`
- [ ] Old provider rows migrate additively with epoch 0 and unchanged flags/credentials pointers/consent/completion
- [ ] Configuration/epoch invalidation is atomic on every scope-changing transition and late old-epoch proof cannot match

---

### TASK-03 — Shared materialization contract, validators and fixed copy

**Wave**: 1  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: —  
**Spec refs**: FR-04, NFR-01, NFR-07, NFR-08  
**Files in scope**: `src/lib/sync/materialization-contract.ts` (new), `src/lib/sync/materialization-contract.test.ts` (new)  
**Agent**: typescript-engineer  
**Tech context**: Platform-free TypeScript discriminated-union contract, runtime validation and closed-vocabulary copy.

**Description**: Implement every §5.1 type (`Availability`, `Expected`, `Guard`, `DeferredReason`, `RefusedReason`, `Outcome`, `EntityResult`, `PublicationResult`, `MaterializationReport`, `BookReview`, `AnnotationReview`, `ResumeReview`, `ProjectRequest`, `AnnotationRequest`, `InstallRequest`, `VerifyRequest`, `EvictRequest`, `RemoveRequest`, `AdoptRequest`, `LeaseReply`, `CatalogItem`, `LocatorResolution`, `LocatorValidator`) plus contract-faithful runtime validators/decoders and the fixed reason-copy map. Use camelCase request fields and kebab-case variants; preserve existing `BookMetadata`, `ReadingState`, `Highlight` and `Operation` shapes. Validation must distinguish structurally malformed input (`invalid-request`) from structurally valid journal/head limits (`journal-limit`), enforce fingerprints as lowercase 64-hex, UUID ids, nonnegative safe integer revisions/generations ≤ 2^53-1, unique head arrays ≤128, semantic expected-row comparison (absent state differs from default), and closed outcome/reason enums. Reject unknown variants/codes as sanitized storage-error in decoders; fixed copy must contain no interpolated provider/SQL/path/note data. Pure module only.

**Test to write first** (TDD):
```
- Round-trip every request/outcome/review/catalog/lease/locator shape through
  the contract encoder/validator; assert camelCase/kebab-case names and valid
  boundaries (128 heads, 2^53-1, lowercase 64-hex, UUIDs) are accepted.
- Reject invalid fingerprint, non-UUID ids, negative/fractional/overflow
  revision/generation, duplicate heads, 129 structurally valid heads
  (journal-limit), malformed arrays (invalid-request), missing fields and
  unknown variants; assert sentinel note/path/SQL/provider text never appears in
  an error message.
- Table-test §5.1 first-failure precedence: malformed over-limit arrays fail as
  invalid-request before journal limits; valid 129-head/over-limit append is
  journal-limit; closed enums include annotation-conflict and distinct
  not-recoverable/evidence-stale.
- Assert every fixed copy string matches spec §5.1 verbatim and every closed
  reason maps to one message.
- Source-import assertion: zero runtime imports from Svelte, Tauri, SQLite or
  provider SDKs (use a deliberately forbidden fixture import check to prove
  detection).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/materialization-contract.test.ts` and `npm run check` pass
- [ ] All §5.1 shapes and closed reason copy are exported; no runtime platform/provider import enters the module
- [ ] Structural-validation vs journal-limit distinction and safe-integer/head-cardinality bounds are tested

---

### TASK-04 — Native per-book reader/mutation lease registry

**Wave**: 2  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: —  
**Spec refs**: FR-05, FR-17, FR-26, NFR-02, NFR-03, NFR-08  
**Files in scope**: `src-tauri/src/reader_lease.rs` (new, including `#[cfg(test)]` module), `src-tauri/src/lib.rs` (only add `mod reader_lease;`)  
**Agent**: rust-engineer  
**Tech context**: Rust in-process admission registry with opaque paired leases; no cross-process locking claim.

**Description**: Implement the shared native per-book reader/mutation admission registry and the logic behind `acquire_book_lease`/`release_book_lease`. Tokens are native-generated opaque UUIDs scoped to the invoking application window, book and mode (`reader` or `mutation`); no arbitrary renderer-supplied token creates ownership. Admit one owner per book, allow independent books, return `LeaseReply` acquired or deferred `reader-busy`/`contention` (reader ownership before mutation contention), reject wrong window/book/mode/expired/foreign tokens as `invalid-request`, return `{released:false}` on duplicate release, release window-owned tokens only after admitted work settles on teardown, and map poisoned lock to sanitized `storage-error`. Expose lease validation helpers used by native store commands. In-process only; cross-process SQLite CAS stays authoritative.

**Test to write first** (TDD):
```
- Acquire reader on book A; second reader/mutation on A returns deferred with
  reader-busy/contention per precedence; mutation on book B acquires
  independently; release returns true and duplicate release false.
- Foreign/wrong-book/wrong-window/wrong-mode/expired lease tokens fail as
  invalid-request; a forged renderer token never creates ownership.
- Hold admitted work across window teardown and release: assert no replacement
  owner enters until settlement completes; after settlement a new owner acquires.
- Poison the registry lock and assert storage-error with a fixed message.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib reader_lease` passes
- [ ] Changed Rust files pass `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/reader_lease.rs src-tauri/src/lib.rs`
- [ ] No renderer-supplied token creates ownership; no sync lock is held across await; no cross-process guarantee is claimed

---

### TASK-05 — Content availability and recoverability store operations

**Wave**: 2  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-01, TASK-02  
**Spec refs**: FR-10, FR-15, FR-16, FR-21, NFR-02, NFR-03, NFR-05  
**Files in scope**: `src-tauri/src/content_store.rs` (additive operations and tests; no schema rewrite; do not touch `lib.rs`)  
**Agent**: rust-engineer  
**Tech context**: Native SQLite content-presence/evidence helpers using caller-owned transactions; generation CAS and provider-scope classification.

**Description**: Add transaction-borrowing content/evidence helpers in `content_store.rs` for use by all materialization transactions and catalog reads: read availability without selecting data, create explicit absent content for metadata-only projections with origin download, install present content with generation increment and origin (import/download), mark absent on eviction while retaining origin/evidence, read expected content state and metadata/removed rows, record evidence only for exact current active/approved/verified configuration/epoch/fingerprint/length, read current provider scope inside the same transaction, and classify recoverability in the exact order: mismatched evidence id/fingerprint/length/config/epoch or inactive/unverified provider → `evidence-stale`; no evidence row with import origin → `only-known-copy`; no evidence row otherwise → `not-recoverable`; exact current row → verified. Known missing/corrupt remote object removes its evidence; scope/epoch change retains a stale row. No BLOB selection in listing/eligibility helpers; no frontend flags.

**Test to write first** (TDD):
```
- Using a migrated v2 database fixture, exercise generation 0→1→2 across
  install/absences; assert absent metadata-only creates origin download and
  install sets origin per boundary, eviction keeps origin/evidence and increments
  generation, and origin import/download distinction is preserved.
- Table-test recoverability classification: exact current evidence → verified;
  wrong evidence_id/fingerprint/length/configuration/epoch or inactive/unverified
  provider → evidence-stale; missing row with import origin → only-known-copy;
  missing row with download/other origin → not-recoverable.
- Recording evidence with a stale/old scope or inactive/unverified provider
  fails and writes nothing; current active/approved/verified scope writes the
  exact row. Corrupt/missing remote invalidation removes evidence.
- Trace/list helper queries assert no selection of `publication_content.data`
  for catalog/eligibility and no note text is returned.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib content_store` passes
- [ ] Changed Rust file passes `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/content_store.rs`
- [ ] Evidence classification order and distinct stale/only-known-copy/not-recoverable reasons are exact; no BLOB is loaded for listing/eligibility

---

### TASK-06 — Library/reading store migration entry, v2 reads and leased write

**Wave**: 3  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-01, TASK-04  
**Spec refs**: FR-10, FR-11, FR-13, FR-20, FR-24, NFR-02, NFR-05  
**Files in scope**: `src-tauri/src/library_store.rs`, `src-tauri/src/reading_store.rs` (including their `#[cfg(test)]` modules)  
**Agent**: rust-engineer  
**Tech context**: Native SQLite library/reading stores, Tauri binary IPC responses, hidden-publication access checks and lease-gated writes.

**Description**: Call `content_store::migrate` from both openers before serving requests and update queries to the separated content table. `list_library` retains `BookMetadata[]` but returns only present nonremoved publications. Add `read_publication_v2` returning raw bounded binary IPC bytes only for present nonremoved content and typed rejection for absent/removed/corrupt/unavailable; add `read_reading_state_v2` returning `ReadingState | null` only for nonremoved identities (null = genuine missing state). Add `write_leased_reading_state` requiring a valid **reader** lease for the book and performing visibility check + save/staging in one local transaction; mutation/foreign/expired tokens and hidden books reject without row/outbox changes; trigger failure rolls back save and staging together. Existing legacy `read_publication`, `read_reading_state`, `write_reading_state` and `migrate_reading_state` keep their legacy string-rejection shapes but deny removed/hidden publications with a fixed sanitized `invalid-request` message; legacy migration cannot unhide. Provide crate-private identity-retaining native reads (not exposed through any IPC boundary) so retained bytes/notes/state for removed identities remain retrievable for a future approved restoration without leaking through library/catalog/reader/export paths. No IndexedDB fallback.

**Test to write first** (TDD):
```
- Open a migrated v1 fixture through both stores: list_library contains only
  present nonremoved rows; read_publication_v2 returns exact bytes for present,
  typed rejection for absent/removed/corrupt, and never exposes hidden bytes.
- read_reading_state_v2 returns null for genuine missing state and exact state
  for present; removed identity rejects; legacy read/write/migrate reject hidden
  with fixed string shape and leave rows/outbox unchanged.
- Crate-private identity-retaining reads return exact retained bytes/state/notes
  for a removed identity, while every public/v2/legacy read/write/export path
  still rejects and cannot unhide it.
- write_leased_reading_state with a valid reader lease saves and stages state
  atomically; mutation/foreign/expired token refuses; injected trigger failure
  rolls back state and outbox together.
- Spy/trace list query: no publication BLOB column is selected; catalog read does
  not change stored publication bytes.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib library_store` and `... --lib reading_store` pass
- [ ] Changed Rust files pass `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/library_store.rs src-tauri/src/reading_store.rs`
- [ ] Both store openers run the common migration; hidden legacy access fails closed with fixed sanitized errors and unchanged legacy shapes
- [ ] Additive v2 reads and leased write are present; no BLOB is loaded by listing; crate-private identity reads retain exact hidden data while reached paths deny it

---

### TASK-07 — Pure combined publication projection planning

**Wave**: 2  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-03  
**Spec refs**: FR-01, FR-02, FR-03, FR-04, FR-20, NFR-08  
**Files in scope**: `src/lib/sync/book-materialization.ts`, `src/lib/sync/materialization.ts` (and their colocated tests)  
**Agent**: typescript-engineer  
**Tech context**: Platform-free causal-journal projection planning over existing journal/operation heads.

**Description**: Extend the pure projectors so one publication's metadata and all annotation changes are planned as one unit before a single native commit. A live plan includes next metadata, next reading snapshot, all intended highlight changes and their `observedUpdates`, preserving local CFI/WPM and never materializing remote progress or hidden restores. An observed-equal value is unchanged; ambiguous highlight heads yield whole-publication deferred `annotation-conflict`; omitted changed/unobserved annotations, divergent local rows or mismatched observed values refuse/defer the whole publication and name affected entities with no observation advance; a sole book tombstone yields a tombstone plan retaining bytes/state while competing heads or later live heads cannot silently restore hidden content. Keep existing exported helpers compatible for legacy callers/tests. No runtime Svelte/Tauri/SQLite/provider imports.

**Test to write first** (TDD):
```
- Two unambiguous highlight heads + metadata change + local CFI/WPM: assert one
  combined plan contains metadata, both reading changes and both observed
  updates, with CFI/WPM unchanged.
- Give one highlight two concurrent heads: assert whole publication outcome is
  deferred annotation-conflict, the entity list names the affected highlight,
  and no observed update or partial applied result exists.
- Change one local highlight away from its observed version or omit a changed
  highlight: assert whole publication defers/refuses local-divergence or omitted
  entity with no partial observation advance.
- Sole book tombstone plans removed retention; competing heads defer; a later
  live head cannot restore an already removed identity.
- Equal observed values produce unchanged; no runtime platform imports pass
  source-import assertion.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/book-materialization.test.ts src/lib/sync/materialization.test.ts` and `npm run check` pass
- [ ] Combined metadata + all annotation changes plan atomically; any ambiguous/divergent/omitted annotation prevents all publication writes and applies no partial result
- [ ] Pure module has zero runtime Svelte/Tauri/SQLite/provider-SDK imports

---

### TASK-08 — Pure annotation review and exact-head resolution planning

**Wave**: 2  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-03  
**Spec refs**: FR-06, FR-07, FR-08, FR-09, NFR-01, NFR-08  
**Files in scope**: `src/lib/sync/annotation-review.ts` (new), `src/lib/sync/annotation-review.test.ts` (new)  
**Agent**: typescript-engineer  
**Tech context**: Pure TypeScript causal-head review and exact-parent resolution planning.

**Description**: Implement the pure annotation review and resolution planner. A review returns bookId, displayed revision, complete book/highlight head identifiers, exact reviewed head sets, every alternative including deletions, anchor locator/quoted excerpt/note text for live values, and factual provenance only (operation ID, declared creation time — null for a tombstone — and causal parents), labelled as declared metadata that never orders/ranks/selects. Order alternatives deterministically by operation ID; never prefer by timestamp, arrival or UUID ranking; no alternative preselected; a sole head produces no conflict. Resolution planning accepts only semantic equality with a displayed live alternative (all `Highlight` fields) or explicit deletion (`null`), creates one fresh UUID operation whose parents are exactly the complete reviewed head set (2–128), and rejects edited/synthesized values, forged/duplicate/partial/stale heads, wrong book/highlight, reused operation ID or stale revision with the closed outcomes; 129+ reviewed heads or append exceeding 20,000 operations/8 MiB is `journal-limit` with no pruning/truncation; no automatic retry. Pure module only.

**Test to write first** (TDD):
```
- Build a journal with two live heads and one deleted head: assert review lists
  all heads/alternatives, complete book/highlight head ids, revision, anchors
  and notes, provenance with null creation time for deletion, deterministic
  operation-id ordering, and no chosen/preselected alternative.
- Select a displayed live value (all fields semantically equal): resolution plan
  has exactly the reviewed parents and a fresh UUID; explicit deletion is
  permitted even when no head is deleted.
- Edited text/anchor/quote/timestamp matching no reviewed live alternative →
  invalid-selection with no plan; omitted/duplicate/forged head, stale revision,
  wrong publication/highlight, reused UUID → refused without plan.
- 128 heads valid; 129 heads or 20,001 operations or >8 MiB → journal-limit;
  reordered inputs produce the same head set/cardinality checks.
- Source-import assertion: no runtime Svelte/Tauri/SQLite/provider-SDK import.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/annotation-review.test.ts` and `npm run check` pass
- [ ] Review exposes all alternatives/heads/revision with no preselection; provenance never orders or ranks
- [ ] Resolution accepts only a displayed live value or explicit deletion and exact complete reviewed parents; limits return journal-limit

---

### TASK-09 — Pure remote resume review and locator-only adoption planning

**Wave**: 2  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-03  
**Spec refs**: FR-23, FR-24, FR-25, FR-26, NFR-08  
**Files in scope**: `src/lib/sync/resume-review.ts` (new), `src/lib/sync/resume-review.test.ts` (new)  
**Agent**: typescript-engineer  
**Tech context**: Platform-free per-device progress review and CFI-only adoption planning.

**Description**: Implement candidate review from per-device progress heads: retain every usable head even when a device has several; include the complete current head set per device (including unusable heads) in `deviceHeads`; exclude null/tombstoned/malformed-CFI operations from candidate positions without erasing them from reviewed head facts; expose device ID, operation ID, validated locator summary, declared read time labelled as declared metadata, displayed revision and local keep-local option; never rank by timestamp/distance/UUID and preselect none; zero/one usable position does not mandate a remote-choice panel; keep-local/cancel plans no write/request. Adoption planning selects only the exact stored CFI, preserves local WPM, highlights, observations and every other-device progress head, stages ordinary later capture (no immediate progress operation), treats unchanged CFI as unchanged/no staging, allows 225 WPM only for genuine canonical absent state after migration, and excludes removed/conflict/absent content/pending capture/stale revision or head/selected-operation mismatch with closed named outcomes; invalid locator syntax is invalid-locator; no auto retry. Pure module only.

**Test to write first** (TDD):
```
- Device A has two usable heads, device B has one usable and one null head:
  assert both A heads are candidates, B's usable head is a candidate, B's
  deviceHeads still contains its complete head set, local keep-local is marked
  and no alternative is preselected; declaration times do not affect order.
- Zero or one usable position yields a no-mandatory-panel/keep-local plan with
  no write or provider request.
- Valid CFI adoption plan copies only CFI, preserves local WPM/highlights/
  observations/other-device heads and expresses later ordinary capture (no
  immediate operation); unchanged CFI → unchanged/no staging; genuine absent
  state + migration permits 225 WPM.
- Malformed syntax → invalid-locator; changed head set/operation/revision/
  content-absent/removed/conflict/pending-capture/reader-busy refusal produces
  no write plan; source-import assertion finds no platform/provider imports.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/resume-review.test.ts` and `npm run check` pass
- [ ] Complete device head facts survive unusable heads; no ranking/preselection or inferred choice exists
- [ ] Adoption plan copies only CFI, preserves pace/history and stages later local-device capture; limits/refusals are named

---

### TASK-10 — Pure content lifecycle and independent catalog availability

**Wave**: 2  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-03  
**Spec refs**: FR-10, FR-11, FR-15, FR-16, FR-17, FR-18, FR-19, FR-20, FR-21, FR-22, NFR-05, NFR-07, NFR-09  
**Files in scope**: `src/lib/sync/content-lifecycle.ts` (new), `src/lib/sync/catalog-availability.ts`, `src/lib/sync/catalog-presentation.ts`, `src/lib/sync/remote-catalog.ts` (and their colocated tests)  
**Agent**: typescript-engineer  
**Tech context**: Pure TypeScript availability/eligibility matrix and confirmation planning; no provider or body access.

**Description**: Separate content availability from metadata presence and causal status across the catalog presentation. Compute the cross product of availability (`present` with generation/byteLength, `absent`, unknown/`legacy-candidate` advisory), causal status (live/conflict/tombstone), observed/unobserved and pending capture: only present nonremoved verified content may open; initial download is offered only for eligible unobserved absent live content; redownload only for eligible observed absent content with intact metadata/observed history; hidden/removed/conflicted/pending-capture states suppress transfers with fixed reasons and no provider/body read. Represent governed tombstones as labelled records without exposing notes/anchors/quotes/bytes or open/download/redownload controls. Provide `content-lifecycle.ts` pure plans for explicit download/redownload/eviction/global-removal/verify-copy confirmations with distinct consequence copy (eviction byte-only vs global removal retaining local data/remote objects and no M4 restoration), sibling-control intent outside the row open control, exact-head requirements and recoverability/evidence reason precedence (only-known-copy/not-recoverable/evidence-stale/verified). No failure starts transfer or implicit verification; pure module only.

**Test to write first** (TDD):
```
- Table-test availability × causal status × observed × pending capture:
  present nonremoved opens; unobserved absent live downloads; observed absent
  live redownloads only with intact history; conflict/tombstone/removed/pending
  states render fixed labels and grant no transfer; legacy-candidate never opens.
- Evidence table: exact current verified enables eviction; wrong identity/epoch
  gives evidence-stale; missing import proof gives only-known-copy; missing
  other proof gives not-recoverable; each refusal has no side effect.
- Lifecycle confirmation plans: separate eviction and global-removal plans with
  distinct copy, retained-data consequences, sibling-control intent and exact
  heads; tombstone summary hides note/anchor/quote/bytes; removed row has no
  open/download/redownload plan.
- Assert no repository body method or provider port is called by listing,
  review or eligibility; source-import assertion finds no platform/provider
  imports in pure planners.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/catalog-availability.test.ts src/lib/sync/catalog-presentation.test.ts src/lib/sync/remote-catalog.test.ts src/lib/sync/content-lifecycle.test.ts` and `npm run check` pass
- [ ] Availability is independent of metadata/causal status; open/download/redownload/evict/remove eligibility and fixed refusals are covered
- [ ] Pure modules perform no body/provider read and import no Svelte/Tauri/SQLite/provider SDK at runtime

---

### TASK-11 — Additive foreground materialization result formatting

**Wave**: 2  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-03  
**Spec refs**: FR-04, NFR-07, NFR-08  
**Files in scope**: `src/lib/sync/foreground-status.ts` (and its colocated test)  
**Agent**: typescript-engineer  
**Tech context**: Pure TypeScript status formatting extending M3 view models without changing existing fields.

**Description**: Add optional `materialization?: MaterializationReport` formatting to the foreground status surface while preserving M3's nine display states, three outcome fields, `application: 'not-applied'`, configuration-scoped completion and `Synchronized (journal only)` label. Produce independent per-publication/entity rows for applied/unchanged/deferred/refused with fixed reason copy, never deriving reading-state application/applied from journal convergence, content availability, successful transfer or missing evaluation; reject unknown variants/reasons to `error`; sanitize copy with no interpolated provider/SQL/path/note text. Pure module only.

**Test to write first** (TDD):
```
- Report with publication A applied (revision advanced) and publication C
  deferred annotation-conflict: assert A's row shows applied only from its
  publication outcome, C shows deferred with exact fixed copy, and the M3
  journal row still reads Synchronized (journal only) with all original fields.
- Report where every entity defers: zero applied, each entity listed with its
  named reason, no row inferred from convergence or transfer success.
- Composed M3 + M4 view preserves `application: 'not-applied'` and optional
  absence of materialization as not-evaluated.
- Unknown variant/reason maps to error; sentinel provider/SQL/path/note text
  never appears in rendered text; source-import assertion finds no platform
  imports.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/foreground-status.test.ts` and `npm run check` pass
- [ ] M3 nine states and three outcomes are unchanged; M4 rows are additive and never infer applied from journal convergence
- [ ] Fixed reason copy and sanitization are asserted; module remains pure

---

### TASK-12 — Isolated offline CFI locator validator

**Wave**: 2  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-03  
**Spec refs**: FR-24, FR-26, NFR-08, NFR-09  
**Files in scope**: `src/lib/engine.ts`, `src/lib/engine.test.ts` (new)  
**Agent**: typescript-engineer  
**Tech context**: Pinned Foliate engine/EPUB DOM locator resolution with explicit resource teardown; no network or navigation-success inference.

**Description**: Implement `LocatorValidator`/CFI resolution in `src/lib/engine.ts` behind the §5.1 platform-free contract: `resolveLocator(bytes, cfi)` loads an isolated offline document from the provided fingerprint-matched bytes, resolves CFI package/spine path and DOM point/range target, validates offsets/assertions against that spine document, denies external resources and network, distinguishes `resolved`/`invalid`/`unavailable`, never falls back to section start or fetches, does not treat `goTo()` completion as proof, and exposes `destroy()` that releases all engine/DOM/document resources on success, refusal and error. The caller holds the mutation lease and destroys the validator in `finally` before release. Do not add a cancellation method to the validator.

**Test to write first** (TDD):
```
- With a mocked pinned-engine/package document, a valid point CFI and a valid
  range CFI resolve to the exact target/range; malformed package/spine path,
  DOM target, offset or assertion returns invalid; unavailable engine/document
  returns unavailable; no section-start fallback occurs.
- Assert external-resource/network requests are denied and zero fetch calls
  occur; assert destroy() runs on success, invalid, unavailable and thrown
  error paths, releasing document/listeners before return.
- Assert goTo() success alone never authorizes resolution; source imports stay
  within the pinned engine and local validation modules only.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/engine.test.ts` and `npm run check` pass
- [ ] Valid CFI resolves offline; invalid/unavailable never falls back or fetches; resources are released on every path
- [ ] `LocatorValidator` matches the §5.1 contract and has no invented cancellation method

---

### TASK-13 — Runtime-validated typed IPC adapters

**Wave**: 2  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-03  
**Spec refs**: FR-04, FR-10, FR-11, FR-12, FR-13, FR-20, FR-24, NFR-05, NFR-07, NFR-08  
**Files in scope**: `src/lib/sync/native-repository.ts`, `src/lib/native-library.ts`, `src/lib/native-state.ts`, plus new colocated test files `src/lib/sync/native-repository.test.ts`, `src/lib/native-library.test.ts`, `src/lib/native-state.test.ts`  
**Agent**: typescript-engineer  
**Tech context**: Tauri typed IPC with runtime decoders/validators and fail-closed native errors; no IndexedDB fallback.

**Description**: Add runtime-validated typed adapters for the additive §5.1 command surface (leases, v2 reads, catalog, projection, annotation, install/redownload, verify, evict, remove, adopt) using the shared contract shapes and `{input}` envelopes; preserve existing M3 command/envelope/boolean/string contracts and the closed 28-code `SyncErrorCode` taxonomy in `provider-session.ts` (import only, do not edit that file). Update `native-library.ts` and `native-state.ts` so reached M4 reads/writes use the additive v2 reads and typed leased write, never falling back to IndexedDB on native failure. Validate every successful and rejected reply, raw bounded `ArrayBuffer`/base64, nullable state, catalog, lease and report; reject unknown variants/codes, corrupt binary/JSON, missing fields or malformed request errors as fixed sanitized `storage-error`/`invalid-request` with no sentinel provider/SQL/path/note text. Validate all requests at the adapter boundary before dispatch. No body reads for catalog/eligibility; at most one body per lifecycle action.

**Test to write first** (TDD):
```
- With a mocked invoke, round-trip every §5.1 success reply and fixed error
  envelope; assert `{input}` arguments, exact raw ArrayBuffer bytes, nullable
  reading state, catalog item and lease/report decoding.
- Feed unknown command variant/code, corrupt Base64/JSON, missing fields and
  sentinel provider/SQL/path/note strings: assert sanitized storage-error/
  invalid-request with zero sentinel text and no IndexedDB access.
- Request validation rejects malformed structures/UUID/fingerprint/heads and
  preserves NativeError code mapping; v2 read/leased-write adapters are used by
  native-library/native-state.
- Repository-port spies prove 0 publication-body reads for catalog/eligibility
  and ≤1 for a lifecycle action; legacy M3 shapes remain unchanged.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/native-repository.test.ts src/lib/native-library.test.ts src/lib/native-state.test.ts` and `npm run check` pass
- [ ] All §5.1 replies reject unknown shapes/codes as sanitized errors; native failures never fall back to IndexedDB
- [ ] `provider-session.ts` is unchanged; legacy command shapes remain compatible; body-read bounds are tested

---

### TASK-14 — Sync store migration entry, legacy compatibility and BLOB-free catalog listing

**Wave**: 3  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-01, TASK-02, TASK-05  
**Spec refs**: FR-10, FR-11, FR-20, FR-22, NFR-04, NFR-05, NFR-08  
**Files in scope**: `src-tauri/src/sync_store.rs` (including its `#[cfg(test)]` module)  
**Agent**: rust-engineer  
**Tech context**: Native sync SQLite store, atomic sync-document reads, catalog query without BLOB/notes and typed error conversion.

**Description**: Run `content_store::migrate` from the sync store opener before serving requests and migrate existing sync commands to the separated content table without changing their successful shapes or boolean CAS contracts. `insert_sync_book`/legacy metadata paths must write content rows consistently (import origin for imported bytes; metadata-only absence where applicable) and never reintroduce a `books.data` dependency; hidden/removed identities are denied with fixed sanitized `invalid-request` shapes while legacy rejection shapes stay strings where established. Add `list_materialization_catalog` returning `{revision, pendingCapture, items: CatalogItem[]}` with metadata, availability, removed and recoverability classification derived from current provider scope/evidence, using `content_store` helpers; select no publication BLOB and no note text, do not fabricate CatalogItems for journal-only tombstones lacking metadata, and return typed `storage-error`/sanitized failures. Preserve journal `read_sync_snapshot`/`commit_sync_snapshot` and existing sync command contracts.

**Test to write first** (TDD):
```
- Open a migrated fixture with present, absent and removed rows, evidence and a
  journal-only tombstone: assert list_materialization_catalog returns exact
  revision/pendingCapture/items with independent availability/removed/
  recoverability, and does not fabricate a metadata item for the tombstone-only
  identity. Trace SQL/repository reads to prove no data/BLOB or note selection.
- Legacy sync snapshot/commit/highlight/book/conflict/insert shapes remain
  unchanged and hidden publications reject with fixed sanitized errors; insert
  writes the expected content row/origin.
- Pending outbox sets pendingCapture; empty library returns a named empty
  envelope; corrupt storage/decoding fails typed without leaking SQL/path/text.
- Table-test recoverability verified/missing/stale through the catalog query
  against current provider scope/epoch.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib sync_store` passes
- [ ] Changed Rust file passes `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/sync_store.rs`
- [ ] Catalog listing returns no BLOB/notes, preserves legacy sync shapes and denies hidden access
- [ ] Migration entry runs before requests and provider-scoped recoverability labels derive from current evidence

---

### TASK-15 — Native combined publication transaction and tombstone projection

**Wave**: 3  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-01, TASK-04, TASK-05  
**Spec refs**: FR-01, FR-02, FR-03, FR-04, FR-05, FR-20, NFR-01, NFR-02, NFR-03, NFR-08  
**Files in scope**: `src-tauri/src/materialization_store.rs` (new; projection slice and `#[cfg(test)]` module), `src-tauri/src/lib.rs` (only add `mod materialization_store;`)  
**Agent**: rust-engineer  
**Tech context**: Rust SQLite `BEGIN IMMEDIATE` combined publication transaction with revision/outbox/row/causal guards and echo suppression.

**Description**: Create `materialization_store.rs` and implement `apply_sync_publication` for live and tombstone projections. Each method visibly begins/ends its own `IMMEDIATE` transaction; no transaction/lock spans network/engine/await. Validate structures and limits, require a matching live mutation lease, then check caller-visible revision, global empty outbox, pending capture, expected metadata/state/content/removed rows, visibility and causal facts against the stored sync document (not a caller replacement document). Live projection requires sole live book head; `highlightHeads` covers every changed/unobserved highlight; selected highlight values must match stored sole heads; local rows equal previously observed values or genuine absence; unchanged CFI/WPM and unrelated observations stay equal; ambiguous highlight heads yield whole-publication deferred `annotation-conflict`; divergent/omitted changed entities defer/refuse with no partial write. Commit metadata, entire intended reading snapshot, observations and metadata-only explicit absent content (origin download) in one transaction, advance revision once, suppress only `(kind, bookId)` echoes generated after proving the global outbox empty; no remote progress operation. Tombstone projection requires sole selected tombstone, guarded observed/local correspondence, sets removed, observes that book head, retains all bytes/state; remote-only identity derives metadata from last causal live ancestor (else journal-only summary without inventing content); already-hidden identity cannot be live-projected. On guard failure or injected SQLite failure, roll back rows/observations/operations/outbox/revision together and return named `PublicationResult`/entity outcomes, never applied for partial. Enforce 20,000-op/8 MiB/128-head limits (structurally valid over-limit → `journal-limit`; malformed → `invalid-request`).

**Test to write first** (TDD):
```
- Apply metadata change + two highlight changes + one deletion together in one
  transaction: assert observations advance to exact stored operations, own
  echoes disappear, revision advances once, CFI/WPM/unrelated rows unchanged;
  replay after fresh read returns unchanged.
- Ambiguous highlight heads, omitted changed highlight, changed local row,
  changed revision, pending outbox/pending capture or masked lease each write
  nothing and return the named deferred/refused reason with affected entities;
  no entity is labelled applied.
- Tombstone sole head sets removed, obs book head and retains exact bytes/
  notes/state/other observations; last live ancestor supplies remote-only
  metadata; ancestry-less tombstone remains journal-only; conflict/later live
  projection cannot hide/restore implicitly.
- Inject a SQLite trigger failure after metadata/state/observation/echo:
  reopen proves full rollback; 128 vs 129 heads and over-limit append produce
  journal-limit vs malformed invalid-request with 0 committed rows.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib materialization_store` passes
- [ ] Changed Rust files pass `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/materialization_store.rs src-tauri/src/lib.rs`
- [ ] Metadata, all annotations, observations, content absence and revision commit atomically; any intended entity failing prevents all writes
- [ ] Guard precedence, limits, tombstone retention/hidden behavior and rollback/echo suppression are tested

---

### TASK-16 — Native recoverability verification command and cancellation seam

**Wave**: 3  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-02, TASK-05  
**Spec refs**: FR-15, FR-17, NFR-07, NFR-09  
**Files in scope**: `src-tauri/src/sync_foreground.rs`, `src-tauri/src/sync_http.rs` (including their `#[cfg(test)]` modules)  
**Agent**: tauri-expert  
**Tech context**: Native Tauri transport/ticket seam, trusted destination and secure credentials; existing `probe_with` sender/clock conventions and cooperative cancellation.

**Description**: Add crate-private foreground-ticket inspection/admission in `sync_foreground.rs` for verification work and implement `verify_sync_recoverability` in `sync_http.rs` without a new cancellation endpoint. Request `VerifyRequest` carries the existing caller-bound foreground admission handle `runId` (not a UUID or caller credential); validate it against the admitted ticket and trusted caller. Use existing trusted native transport policy, credentials and approved destination; no caller URL/header/scope. Mirror `sync_verify::probe_with` injected sender/clock/ticket predicate and publication-sized bounded immutable-read sender (not the 64 KiB probe reply bound), with 60-second total deadline and 10-second connect bound. Check cancellation before dispatch, after every awaited send/body validation, and at final evidence admission; timeout is typed `timed-out`, known offline at owning boundary is refused `offline`, other transport failures keep fixed provider categories. At final admission hold the short ticket guard through the synchronous evidence transaction in ticket-then-SQLite order, check cancellation before writes and commit; cancellation recorded first returns refused/cancelled with zero evidence, commit first stands even if later cancel/close arrives; stale/unknown/foreign run uses existing typed rejection rules; disconnect/switch invalidates session/config/epoch and returns `stale-session`/`stale-review` without evidence; corrupt/missing body grants no proof; no evidence creation installs local bytes; no sync guard across await; production TLS/redirect/HTTPS-only policy unchanged; results remain deterministic with injected sender/clock/ticket.

**Test to write first** (TDD):
```
- With injected trusted sender/clock/ticket, an exact fingerprint/length
  immutable read commits evidence for the current active/approved/verified
  scope and returns applied, with zero local content installation.
- Pause sender/validation and cancel through the existing run-id convention
  before final admission; release reply → refused/cancelled and zero evidence
  writes while ownership stays held until settlement. Cancel after commit →
  evidence and applied result stand. Wrong run/foreign caller/stale session
  rejects typed with no write.
- Advance injected clock past 60 s total deadline → timed-out; known offline
  boundary → refused/offline; corrupt/missing body or fixed provider error →
  no proof; provider switch/disconnect during await → stale-session/stale-
  review, late old-scope reply writes nothing.
- Assert no synchronous guard is held across sender await; ticket is taken
  before SQLite transaction and cancelled-before-write vs commit-before-cancel
  ordering is deterministic; no live request or HTTPS weakening occurs.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib sync_http` and `... --lib sync_foreground` pass
- [ ] Changed Rust files pass `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/sync_http.rs src-tauri/src/sync_foreground.rs`
- [ ] Only a verified immutable read in current provider configuration/epoch can mint evidence; no local body is installed
- [ ] Ticket-then-SQLite order, cancellation/deadline/offline/stale cases, no locks across await and commit precedence are covered deterministically

---

### TASK-17 — Persistent `SyncStorage` ports, repository and fake storage

**Wave**: 3  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-03, TASK-07  
**Spec refs**: FR-01, FR-02, FR-03, FR-04, NFR-02, NFR-03, NFR-08  
**Files in scope**: `src/lib/sync/persistent.ts`, `src/lib/sync/persistent.test.ts`  
**Agent**: typescript-engineer  
**Tech context**: TypeScript storage-port composition and strengthened in-memory canonical-row fake storage.

**Description**: Extend `SyncStorage` and `PersistentJournalRepository` additively for combined-publication planning/application per the contract, keeping existing methods compatible. Strengthen the fake storage used by tests to hold actual canonical metadata, reading-state, content-availability, expected-row and observed-version rows instead of only revision/pending flags; compare expected values semantically (absent reading state distinct from default state, field order independent). A matching guard must commit metadata, all planned annotations and observations together, advance revision once and suppress only owned `(kind, bookId)` echoes. Inject changed revision, changed row, pending capture, storage failure and rejected plan: every failed attempt leaves the complete snapshot identical and requires a fresh read/re-plan; no partial application or automatic retry. Expose pure planning entry points without platform imports.

**Test to write first** (TDD):
```
- Build fake canonical rows with metadata + two highlights + observations;
  apply a matching combined plan: assert all rows/observations commit, revision
  advances once, only owned echoes are removed and unrelated rows/observations
  stay equal.
- Reorder JSON object fields in expected values: assert semantic equality still
  matches; null/absent reading state is distinct from default state.
- Change revision, change one row, insert pending snapshot, inject storage
  failure or reject plan: assert full snapshot (rows, observations, outbox,
  revision) is byte/structurally identical pre/post and a fresh read is required.
- Assert existing repository planning/load/merge/capture behavior remains
  compatible; source-import assertion finds no platform runtime imports.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/persistent.test.ts` and `npm run check` pass
- [ ] Fake storage compares canonical rows semantically and proves all-or-nothing combined commit/echo suppression
- [ ] Existing `SyncStorage` callers stay compatible; no runtime platform imports are added

---

### TASK-18 — Reader/mutation gate integration and explicit transfer orchestration

**Wave**: 3  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-03, TASK-10, TASK-13  
**Spec refs**: FR-05, FR-12, FR-13, FR-14, FR-21, FR-24, FR-25, NFR-05, NFR-09  
**Files in scope**: `src/lib/storage.ts`, `src/lib/reader-session.ts`, `src/lib/sync/inactive-highlights.ts`, `src/lib/sync/selected-book.ts` (and their colocated test files; add `selected-book.test.ts` updates as needed)  
**Agent**: typescript-engineer  
**Tech context**: TypeScript reader session/gate lifetime, queued-save settlement, explicit transfer preflight and cancellation-flow orchestration.

**Description**: Integrate the shared JS per-book gate with the native reader/mutation lease adapter from TASK-13. `ReaderSession` acquires both shared JS gate and native reader lease before canonical reads, invalidates callbacks on close, waits for every queued save including rejections, and releases both in paired cleanup (also on acquisition/read/save failure); reopening after a projection/adoption acquires a fresh lease and reads committed state, never an old closure. Mutations share the same gate plus native mutation lease; reader ownership maps to `reader-busy` before mutation `contention`; held reader or unsettled saves block mutation. `storage.ts` composition uses v2 reads and `write_leased_reading_state`, never IndexedDB fallback. Extend `SelectedBookMaterializer` for explicit confirmed initial download and redownload: one bounded body transfer, fingerprint/size/EPUB/rights preflight outside write locks, choose initial install vs redownload without clearing observations, check the injected application cancellation/flow generation after transfer/preflight and before install/redownload dispatch, no automatic retry, ≤1 body only after confirmation, lease held through settlement; cancellation after synchronous native dispatch cannot revoke a committed result or report rollback.

**Test to write first** (TDD):
```
- Controlled async leases/saves: reader acquires JS gate + native reader lease
  before reads; close rejects new saves, keeps ownership until successful and
  rejected saves settle, then releases both; reopening after a mutation takes a
  fresh lease and committed snapshot. Held reader/unsettled save blocks mutation
  with reader-busy/contention; failure paths pair-cleanup without leak.
- Explicit transfer with fake catalog/provider: before confirmation zero body
  reads/provider calls; after confirmation ≤1 bounded body, validation picks
  install vs redownload, preserves observations, and cancellation/flow token
  changed after transfer/preflight prevents dispatch with no auto retry.
- Cancellation after simulated committed native dispatch leaves committed
  outcome, cannot claim rollback; offline/preflight failure stale selection
  never dispatches; native failure never falls back to IndexedDB.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/reader-session.test.ts src/lib/sync/inactive-highlights.test.ts src/lib/sync/selected-book.test.ts` and `npm run check` pass
- [ ] Gate/lease ownership is held through settlement and paired cleanup on failure; reopening reads committed state afresh
- [ ] Transfer reads ≤1 body only after explicit confirmation, preflight/cancellation checks precede dispatch and no auto retry occurs

---

### TASK-19 — Native annotation resolution transaction

**Wave**: 4  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-15  
**Spec refs**: FR-06, FR-07, FR-08, FR-09, NFR-01, NFR-02, NFR-03, NFR-08  
**Files in scope**: `src-tauri/src/materialization_store.rs` (additive `resolve_sync_annotation` implementation and tests; do not touch `lib.rs`)  
**Agent**: rust-engineer  
**Tech context**: Native SQLite transaction appending an exact-parent highlight resolution operation with observation and echo updates.

**Description**: Add `resolve_sync_annotation` to `materialization_store.rs`: begin one `IMMEDIATE` transaction; validate structure/limits and matching mutation lease; check live sole book, exact complete book heads, exact complete highlight heads (2–128), revision, expected state, empty outbox/pending capture, visibility/removed/conflict. Accept only semantic equality with a displayed current live alternative (all `Highlight` fields) or explicit deletion (`null`, allowed even if no head is already deleted); fresh supplied UUID `resolution.operationId` identifies the new operation; parents exactly equal reviewed heads. Edited text/anchor/quote/timestamp or synthesized value is `refused/invalid-selection`; stale revision or changed head set is `refused/stale-review`; reused UUID, wrong publication/highlight, missing/duplicate/partial parents, removed/conflicted book, pending capture, reader-busy, contention and journal capacity return the closed named outcome/typed error. Append exactly one highlight operation, update only that highlight, observe new operation, preserve unrelated highlights and CFI/WPM, suppress state echo, advance revision once; enforce 20,000-op/8 MiB/128-parent graph limits; rollback on any error/failure; no partially committed entity or auto retry.

**Test to write first** (TDD):
```
- Review H1/H2 and choose displayed live H2 value: assert exactly one highlight
  operation appended with parents H1,H2 and fresh UUID, state shows H2 value,
  observation equals new op, outbox has no echo, revision advances once, CFI/
  WPM/unrelated highlights/device heads unchanged.
- Choose explicit deletion when no head is deleted: assert one operation with
  reviewed parents, highlight removed, observation updated, no echo.
- Edited text/anchor/quote/timestamp → invalid-selection with full snapshot
  unchanged; changed revision/head set/omitted/duplicate/forged/reused UUID →
  stale-review/refused; removed/conflicted/pending capture/busy/contention →
  named outcome; 128 parents valid vs 129 or append over limits → journal-limit.
- Inject SQLite trigger failure after append/observation/echo/revision: reopen
  proves rollback; no automatic retry occurs.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib materialization_store` passes
- [ ] Changed Rust file passes `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/materialization_store.rs`
- [ ] Exact reviewed parents, displayed-value/deletion-only resolution, atomic observation/echo/revision and limit/refusal precedence are covered
- [ ] No edited/synthesized value or automatic retry can write; failure/rollback is proven

---

### TASK-20 — Materialization-session projection and annotation-review orchestration

**Wave**: 4  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-07, TASK-08, TASK-11, TASK-17, TASK-18  
**Spec refs**: FR-01, FR-03, FR-04, FR-05, FR-06, FR-07, FR-08, FR-09, NFR-03, NFR-07  
**Files in scope**: `src/lib/sync/materialization-session.ts` (new), `src/lib/sync/materialization-session.test.ts` (new)  
**Agent**: typescript-engineer  
**Tech context**: Injected application-owned orchestration above the reader/library branch; no peer feature calls, no scheduler and no platform persistence/provider logic.

**Description**: Create `materialization-session.ts` with injected ports for canonical migration, bounded capture settlement, fresh snapshots, native materialization commands, reader/mutation gate and refresh. Implement explicit foreground-only projection and annotation-review flows: acquire mutation lease/gate; migration and settled bounded capture precede a fresh revision-bound snapshot (empty outbox alone is not proof capture ran); pending capture defers; plan publication and all annotations before one commit; apply combined publication with one outcome per entity/publication and additive `MaterializationReport`; load `AnnotationReview` through canonical snapshot/capture (pending capture defers, no provider calls, note/anchor/quote only for nonremoved publications), consume review before awaiting, confirm exact revision/heads/value, refuse stale review and require fresh review with no automatic retry, and invalidate late callbacks by flow generation. Preserve committed result if post-commit refresh fails and reread only; never replay mutation. Map reader-busy/contention/annotation-conflict/failure reasons to fixed sanitized outcome copy; never infer applied from journal convergence or transfer success; features do not call peer features and no background scheduler/automatic retry on reader close exists.

**Test to write first** (TDD):
```
- Controlled ports prove order gate → migration → settled bounded capture →
  fresh snapshot → plan/apply → refresh; empty outbox before migration/capture
  is insufficient; capture failure or pending capture defers without native
  command call or provider request.
- Combined publication with metadata + two annotation changes invokes apply
  once with one publication result/entity outcomes; reader-busy/contention/
  annotation-conflict map to named outcomes, never applied.
- Annotation review load uses fresh snapshot and no provider call; confirm
  consumes review before await, sends exact revision/heads/value; changed
  revision/head set refuses stale-review and requires fresh review; late
  callback after dismiss/flow change is ignored; no automatic retry.
- Commit succeeds then refresh rejects: committed outcome is preserved with
  fixed refresh error, reread only and mutation not replayed; storage failure
  leaves snapshot identical; source-import assertion finds no Svelte/Tauri/
  SQLite/provider runtime import in planning modules.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/materialization-session.test.ts` and `npm run check` pass
- [ ] Explicit foreground gate/migration/capture/snapshot/apply/refresh order and whole-publication outcome fidelity are proven
- [ ] Review consume/stale/cancel/late-callback rules and commit-then-refresh-failure behavior are covered; no peer/feature coupling or scheduler exists

---

### TASK-21 — Native content installation and redownload transactions

**Wave**: 5  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-19  
**Spec refs**: FR-12, FR-13, FR-14, FR-21, FR-22, NFR-01, NFR-02, NFR-03, NFR-05, NFR-08  
**Files in scope**: `src-tauri/src/materialization_store.rs` (additive `install_sync_content`/`redownload_sync_content` and tests; do not touch `lib.rs`)  
**Agent**: rust-engineer  
**Tech context**: Native SQLite guarded content installation/redownload with base64 bound, SHA-256/size verification and generation CAS.

**Description**: Add `install_sync_content` and `redownload_sync_content` in one transaction slice. Validate bounded base64/body ≤50 MiB, fingerprint SHA-256 and byte length, structure/limits, matching mutation lease and caller-visible guards; EPUB/rights preflight uses the existing immutable-publication validation boundary before installation, while native hash/size checks remain authoritative. Recheck revision, outbox/pending capture, expected metadata/state/content/removed rows, sole live selected book head and reader/lease exclusion at commit. Initial install requires no book observation and verified native absence (or expected null unknown identity), creates metadata/content origin download atomically and observes only the chosen book; it still refuses previously observed absences. Redownload requires existing matching metadata, intact observed book history and expected absent content generation; installs content only, sets origin download, increments generation, preserves metadata/annotations/reading state/observations/other-device history and clear observations never; hidden/removed/conflicted/pending capture/already present/wrong hash/length/malformed base64/zero/over-limit/protected unsupported content refuse with named outcome/typed errors. Generation CAS rejects concurrent/ABA overwrite; injected failure rolls back content/catalog/observations/outbox/revision together; at most one publication body accepted per lifecycle mutation; no observations cleared.

**Test to write first** (TDD):
```
- Live unobserved sole head + verified ≤50 MiB bytes: install creates
  metadata/content present origin download/generation 0, observes only chosen
  book, routes no partial BLOB; offline reopen fixture reads exact bytes/state.
- Wrong hash/length, malformed/over-limit/zero Base64, protected/unsupported
  EPUB, already present, conflict, removed, pending capture, changed revision/
  row/outbox or foreign lease writes nothing and keeps prior rows/history.
- Evict → reopen → redownload at fresh revision/head: assert absent expected
  generation accepted, generation increments, origin becomes download, metadata/
  notes/position/observations/device histories unchanged; missing history/
  metadata or ineligible states refuse without clearing observations.
- Two native connections/ABA competition: loser CAS refuses, old generation
  cannot overwrite/duplicate/reset history; injected SQLite failure rolls back
  all rows/observations/revision/outbox; body count ≤1.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib materialization_store` passes
- [ ] Changed Rust file passes `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/materialization_store.rs`
- [ ] Hash/size/body bounds and preflight-boundary checks are authoritative; initial-install vs redownload eligibility and generation ABA are exact
- [ ] Redownload preserves observations/history and clears nothing; failures roll back atomically; body bound ≤1

---

### TASK-22 — Materialization-session lifecycle orchestration

**Wave**: 5  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-10, TASK-13, TASK-17, TASK-18, TASK-20  
**Spec refs**: FR-12, FR-14, FR-15, FR-16, FR-17, FR-19, FR-20, FR-21, FR-22, NFR-03, NFR-07, NFR-09  
**Files in scope**: `src/lib/sync/materialization-session.ts` (additive lifecycle slice), `src/lib/storage.ts` (native session composition factory), and `src/lib/sync/materialization-session.test.ts`  
**Agent**: typescript-engineer  
**Tech context**: Injected application lifecycle orchestration and native composition factory; existing foreground ticket ports, explicit confirmation and flow cancellation.

**Description**: Extend `materialization-session.ts` with lifecycle orchestration for explicit download, redownload, verify-copy/recoverability, eviction and global removal, and add the native composition factory in `storage.ts`. Every action is explicit and confirmation-consumed before awaiting; no provider request occurs for listing/review/eligibility and transfers issue provider work only after confirmation. Transfer actions use the bounded preflight/one-body path and injected cancellation/flow token: cancellation/offline/timeout/preflight failure before dispatch never calls install/redownload and never auto-retries; after synchronous native commit cancellation cannot revoke or report rollback. Verify-copy acquires the existing foreground ticket through injected `acquire_sync_session`, passes its `runId` in `VerifyRequest`, routes cancellation through existing `cancel_sync_run`/foreground cancellation port, and finalizes through `finish_sync_run` with `deferred` on completed verification (no journal success record), `cancelled` on cancellation, `failed` on error, only after work settles; a committed evidence result remains applied independently of non-journal finalization. Eviction and global-removal flows use distinct confirmation plans/copy (retained local data/remote objects, no M4 restoration/user access), exact current heads for normal removal (never invent zero-head UI), map only-known-copy/not-recoverable/evidence-stale/pending-capture/reader-busy/contention/stale-review/etc to fixed closed outcomes, refresh after commit and handle commit-success/refresh-failure without replay; invalidate stale callbacks/flow generations and no automatic retry.

**Test to write first** (TDD):
```
- Controlled ports/clock/ticket: verify-copy acquires a foreground ticket,
  sends its runId, checks cancellation before dispatch/after await/final
  admission, finishes deferred on completed evidence (no journal success),
  cancelled on cancel, failed on error after settlement; post-commit cancel
  retains applied result. No provider request before confirmation or for
  listing/review/eligibility.
- Download/redownload: explicit confirm starts ≤1 body transfer; pre-dispatch
  cancel/offline/preflight failure never invokes install/redownload and never
  retries; post-dispatch cancel cannot claim rollback; commit/refresh order and
  refresh failure preserve committed outcome.
- Eviction and global removal use separate confirmations/copy and distinct
  reviewed heads; commit-success/failure map fixed reasons, stale review
  requires fresh review, cancelled/dismissed flow invalidates late callbacks;
  storage factory has no IndexedDB fallback and no runtime provider access
  outside the explicit transfer/verify action.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm test -- src/lib/sync/materialization-session.test.ts` and `npm run check` pass
- [ ] Explicit confirmation/flow-token/one-body/non-retry rules and foreground ticket finalization are tested with injected ports
- [ ] Eviction/global-removal confirmations are distinct; committed outcomes survive later cancel/refresh failure; no provider call occurs for listing/review/eligibility

---

### TASK-23 — Native eviction and global removal transactions

**Wave**: 6  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-21  
**Spec refs**: FR-16, FR-17, FR-18, FR-19, FR-20, NFR-01, NFR-02, NFR-03, NFR-08  
**Files in scope**: `src-tauri/src/materialization_store.rs` (additive `evict_sync_content`/`remove_sync_publication` and tests; do not touch `lib.rs`)  
**Agent**: rust-engineer  
**Tech context**: Native SQLite transactional eviction/evidence authority and confirmed global-removal tombstone append.

**Description**: Add `evict_sync_content` and `remove_sync_publication`. Eviction in one `IMMEDIATE` transaction checks present content, exact expected content/metadata/state/removed rows, displayed revision, empty outbox/pending capture, matching mutation lease/reader exclusion and current provider identity/epoch/active/verification in the **same transaction**, then classifies evidence in exact order: existing row with wrong evidence id/fingerprint/length/configuration/epoch/inactive-unverified provider → `evidence-stale`; no evidence row with import origin → `only-known-copy`; no row otherwise → `not-recoverable`; exact current row → eviction allowed. Remove only cached bytes → absent + generation increment, retain metadata/origin/evidence/annotations/reading state/observations/journal/outbox, generate no tombstone/echo; guard failure/contention writes nothing; known missing/corrupt remote invalidates evidence. Global removal appends exactly one null book operation with fresh UUID and parents equal reviewed current book heads (0–128; ordinary imported/captured requires exact nonempty heads; zero-head only defensive native compatibility for genuinely history-free metadata row with no observation/capture/outbox), verifies displayed revision, expected catalog state and empty outbox, observes the new operation, sets removed, advances revision once, preserves bytes/notes/state/annotations/other observations/other-device history, performs no provider request/DELETE and no highlight/progress tombstones. Fresh already-removed matching review returns unchanged; stale replay/forged/partial/duplicate heads/conflict/outbox/lease/limit refuse with named outcomes; failure rolls back; recent hidden identities stay hidden and inaccessible.

**Test to write first** (TDD):
```
- Eviction with exact current evidence, matching rows/generation, inactive
  reader and empty outbox removes only data, increments generation, preserves
  metadata/state/notes/origin/evidence/history/journal/outbox; table-test
  only-known-copy, not-recoverable, evidence-stale, pending capture, reader-
  busy, changed rows/revision → nothing removed.
- Separate-connection provider switch/destination change and held IMMEDIATE
  lock serialize with eviction; stale frontend scope cannot authorize; injected
  SQLite failure rolls back all rows.
- Ordinary imported captured publication requires exact nonempty reviewed
  head(s): remove appends one tombstone op with exact parents/observation, sets
  removed, preserves bytes/notes/state/other history, zero provider requests/
  DELETE. Empty/partial heads refuse; dedicated history-free fixture accepts
  zero-head compatibility once; fresh already-removed unchanged; stale replay,
  conflict, outbox, lease, 129 heads/over-limit refuse; reopen/identity checks
  prove hidden data retained internally and inaccessible through public reads.
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib materialization_store` passes
- [x] Changed Rust file passes `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/materialization_store.rs`
- [x] Eviction uses same-transaction provider scope and exact evidence classification, changes bytes only and preserves all history; no tombstone/echo
- [x] Global removal exact-head/nonempty rule, defensive zero-head compatibility fixture, retention/hidden boundaries, no provider DELETE and atomic rollback are proven

---

### TASK-24 — Materialization-session resume review and adoption orchestration

**Wave**: 6  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-09, TASK-12, TASK-13, TASK-22  
**Spec refs**: FR-23, FR-24, FR-25, FR-26, NFR-03, NFR-07, NFR-09  
**Files in scope**: `src/lib/sync/materialization-session.ts` (additive resume slice), `src/lib/storage.ts` (resume composition), and `src/lib/sync/materialization-session.test.ts`  
**Agent**: typescript-engineer  
**Tech context**: Injected resume review/adoption orchestration with isolated engine resolver port, mutation lease lifetime and flow-token cancellation.

**Description**: Extend `materialization-session.ts` and `storage.ts` composition for inactive-reader, migration-first, network-free resume review and adoption. `loadResumeReview` settles migration/bounded capture first then reads fresh revision-based candidates, never calls a provider, preserves complete device head facts and marks local keep-local with no preselection; zero provider requests for listing/review. On confirmed choice, acquire mutation lease/gate, read at most one fingerprint-matched body under the same adapter contract, resolve the exact stored CFI through the injected `LocatorValidator` port offline, validate locator syntax/target, check the existing application flow token while resolution is pending (await owned work; no validator cancellation method added), and dispatch adoption only when still current; destroy validator in `finally` before lease release. Send only the stored selected CFI plus exact device/progress head set, expected revision/state and lease; on success preserve local WPM/highlights/observations/other-device heads, stage normal later capture (no immediate operation), return committed result and re-read/open fresh state; unchanged CFI returns unchanged/no staging; genuine canonical absent state permits 225 after migration. Invalid/unavailable locator, absent content, removed/conflict, changed head/state/generation/revision, pending capture, reader-busy, contention or cancelled flow returns named outcome with no durable change and no retry; keep-local/cancel writes nothing and requests nothing; later capture uses local-device parents only.

**Test to write first** (TDD):
```
- Resume review load: controlled snapshot with multiple device heads including
  unusable heads returns complete head facts, keep-local local CFI, declared
  readAt metadata and no preselection/provider call; pending capture defers;
  migration/capture runs before fresh snapshot.
- Confirmed valid selection resolves exact CFI offline under mutation lease,
  destroys validator in finally before release, dispatches adopt with only CFI
  and exact heads/revision/state; success preserves WPM/highlights/observations/
  other-device heads and expresses later capture (no immediate op). Unchanged
  CFI → unchanged; canonical absent → 225 only after migration.
- Pause resolveLocator and change flow token/cancel: await owned work, check
  token before dispatch, destroy, zero adoption/retry. Inject invalid/
  unavailable locator, absent/mismatched bytes, changed head/state/generation/
  revision or active reader: named refusal/deferral, no durable change, no
  retry; keep-local/cancel and review/eligibility issue zero provider requests.
- Storage composition exposes resume ports without platform logic or IndexedDB
  fallback; pure review module import boundary remains intact.
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npm test -- src/lib/sync/materialization-session.test.ts` and `npm run check` pass
- [x] Resume review preserves complete head facts and no preselect/network; adoption copies only CFI, preserves pace/history and stages later capture
- [x] Locator validation is offline, bounded, destroyed before lease release, flow-token guarded and never auto-retried

---

### TASK-25 — Catalog availability, lifecycle controls, confirmations and M4 status UI

**Wave**: 6  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-10, TASK-11, TASK-13, TASK-18, TASK-22  
**Spec refs**: FR-04, FR-11, FR-12, FR-13, FR-15, FR-16, FR-17, FR-18, FR-19, FR-20, FR-21, FR-22, NFR-06, NFR-07, NFR-09  
**Files in scope**: `src/RemoteCatalog.svelte`, `src/SyncStatus.svelte`, `src/App.svelte`, `src/style.css`, `e2e/catalog-conflict.spec.ts`, `e2e/materialization-lifecycle.spec.ts` (new)  
**Agent**: ui-designer  
**Tech context**: Svelte 5 presentation/composition and Playwright Chromium/WebKit acceptance; existing `src/style.css` conventions only (UI canon absent/OQ-33).

**Description**: Wire the M4 catalog/lifecycle surface above the library branch using App-owned injected session callbacks and existing style conventions. Show content availability independently from causal status (including remote-only/absent and legacy-candidate never openable): Open only for present nonremoved; Download only for eligible unobserved absent live content; Redownload only for eligible observed absent content; fixed unavailable/deferred labels from the additive materialization result; local import without evidence offers explicit verify-copy confirmation (using the existing foreground-session flow); eviction and global removal are separate actions with distinct consequence copy and separate confirmations, both outside the whole-row book-opening `button.book` control (no nested interactive controls). Global-removal confirmation states local data and remote objects are retained and M4 offers no restoration or user-facing access; removed publications disappear from openable/library rows and expose no Open/Download/Redownload/notes/bytes/resume while the labelled tombstone remains inspectable in the catalog review. Refresh after commit; preserve committed result plus refresh-error copy if refresh fails; fixed sanitized reason copy; no provider request on listing/review/eligibility/removal and transfer only after explicit confirmation. SyncStatus renders additive M4 rows independently of all M3 rows and keeps `Synchronized (journal only)`. Catalog review/confirmations follow settings-style focus lifecycle: focus named panel after render, restore trigger on close, Escape dismisses unconfirmed review, focus surviving row/result after refresh, accessible name on panel, `role="status"` outcome region, keyboard open/confirm/cancel/Escape, duplicate confirm disabled while pending, `button:focus-visible` outline.

**Test to write first** (TDD):
```
Playwright Chromium/WebKit with strict mocked native IPC and page.route:
- Remote-only absent row renders independent availability label, own Download
  button outside row Open, no Open control; after explicit confirmed download
  and refresh row becomes openable via button.book. Reload with network routes
  aborted and provider disabled: installed bytes, committed state and highlights
  still open offline (browser reload, not installed-runtime proof).
- Observed absent row offers Redownload; present row never offers download;
  conflicted/tombstoned/pending-capture states suppress transfers with fixed
  labels. Mutually exclusive eviction/global-removal confirmations show
  distinct copy; global confirmation names retained local/remote data and no
  restoration; tombstone row is labelled/inspectable with zero open/download/
  redownload controls and no note/bytes exposure.
- Verify-copy action is explicit, cancellation/offline/error shows fixed copy
  and no transfer occurs before confirmation; zero provider requests for
  listing/review/eligibility/removal (route spy).
- SyncStatus preserves all M3 rows including Synchronized (journal only) and
  adds independent M4 applied/deferred/refused rows; sentinel provider/SQL/path/
  note inputs never render. Keyboard open/confirm/cancel/Escape, focus return
  and surviving-row focus, accessible names, role status, no nested controls
  and focus-visible style pass for every panel/control.
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npm run check` and `npm run build` pass, then `npx playwright test --workers=2 e2e/catalog-conflict.spec.ts e2e/materialization-lifecycle.spec.ts` passes in Chromium and WebKit
- [x] Availability/lifecycle controls sit outside the whole-row open control; eviction/removal confirmations are distinct and correct about retention/no restoration
- [x] Offline browser reload proves committed download state/highlights; SyncStatus keeps M3 journal-only row and adds independent M4 rows; zero unsolicited provider requests
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. *(Advisory: canon file absent at plan time; see Context notice and OQ-33. Use existing `src/style.css` conventions and record a CANON GAP note for any uncovered control.)*

---

### TASK-26 — Native resume adoption transaction

**Wave**: 7  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-23  
**Spec refs**: FR-23, FR-24, FR-25, FR-26, NFR-01, NFR-02, NFR-03, NFR-08  
**Files in scope**: `src-tauri/src/materialization_store.rs` (additive `adopt_sync_resume` implementation and tests; do not touch `lib.rs`)  
**Agent**: rust-engineer  
**Tech context**: Native SQLite locator-only adoption transaction, normal state-trigger capture retention and revision bump.

**Description**: Add `adopt_sync_resume` to `materialization_store.rs`: begin one `IMMEDIATE` transaction; validate structure/limits and matching mutation lease; check exact selected device head set and progress head identity, non-null stored CFI equal to request, bounded valid CFI syntax (native syntax; DOM resolution belongs to trusted application engine seam and is never trusted from a caller boolean), live metadata, present content generation, expected local state/rows, removed/conflict, pending capture, empty outbox and revision. Copy only CFI into reading state; preserve WPM, highlights, observations, operations and every other-device progress head; keep the normal state-trigger snapshot for later capture (no immediate progress operation appended and no observation change); advance local journal revision once to invalidate reviews even though operations/observations are unchanged; unchanged CFI returns `unchanged` without staging; genuine canonical absent state uses `emptyState(bookId)` (225 WPM) only after migration. Reject stale review/invalid selection/invalid locator/content absent/removed/conflict/pending capture/divergence/reader busy/contention with named outcomes and no durable change; no caller `valid:true` bypass; rollback on error/trigger failure; next capture parents this device's observed progress only.

**Test to write first** (TDD):
```
- Valid selected stored CFI with current revision/expected state/content/
  head set: adopt copies only CFI, preserves WPM/highlights/observations/
  operations/other device heads, keeps state-trigger snapshot pending for later
  capture, advances revision once; unchanged CFI returns unchanged without
  staging; canonical absent after migration uses 225 WPM and preserves rules.
- Change selected device head set/progress id/CFI/state/generation/content
  presence/visibility/revision/outbox after review or annex active reader:
  refuse/defer named outcome with full snapshot unchanged and no observation/
  operation append, no retry; caller valid:true cannot authorize.
- Inject SQLite failure after CFI/snapshot/revision: reopen proves full
  rollback; subsequent capture emits local-device parents only and preserves
  source/other-device heads; limits/malformed structures return journal-limit/
  invalid-request with 0 committed rows.
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib materialization_store` passes
- [x] Changed Rust file passes `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/materialization_store.rs`
- [x] Adoption changes only CFI, preserves pace/history/observations, keeps later capture staging and bumps revision to invalidate reviews
- [x] Exact selected head/progress/CFI/state/generation guards, absent-state 225 rule, unchanged no-op, refusal/no-retry and rollback are proven

---

### TASK-27 — Annotation/resume review panels, App wiring and reader flow

**Wave**: 7  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-12, TASK-20, TASK-24, TASK-25  
**Spec refs**: FR-06, FR-07, FR-08, FR-09, FR-11, FR-20, FR-23, FR-24, FR-25, FR-26, NFR-06, NFR-07, NFR-09  
**Files in scope**: `src/AnnotationReview.svelte` (new), `src/ResumeReview.svelte` (new), `src/App.svelte`, `src/RemoteCatalog.svelte`, `src/style.css`, `e2e/reader.spec.ts`, `e2e/materialization-reviews.spec.ts` (new)  
**Agent**: ui-designer  
**Tech context**: Svelte 5 transient presentation-only panels, App-owned callbacks and Playwright Chromium/WebKit real pinned-engine EPUB fixtures (canon absent/OQ-33).

**Description**: Build `AnnotationReview.svelte` and `ResumeReview.svelte` as transient presentation-only panels with injected load/confirm/cancel callbacks, and wire them through `App.svelte`/`RemoteCatalog.svelte` over the TASK-20/TASK-24 session. Annotation review lists every alternative's anchor (locator and quoted excerpt), note text, complete current book/highlight head identifiers, displayed revision, deterministic operation-id order, no preselected alternative; each alternative shows provenance operation ID, declared creation time (null creation time for deletion) and causal parents labelled as declared metadata that never orders, ranks or selects; edited values are not editable; confirm disabled while pending; stale review refuses and forces a fresh review with no auto retry; removed records expose no notes/bytes/resume/open/download/redownload. Resume review lists each usable device session with device ID, validated locator position summary, declared snapshot time labelled as declared metadata, complete device head set, local keep-local option, no preselection; one/zero usable positions avoids mandatory remote choice; keep-local/cancel writes nothing/requests nothing; adoption failure shows named reason; reader opens from freshly committed state only after adoption or explicit keep-local. Both panels: accessible panel name, `role="status"` outcome region, keyboard open/confirm/cancel/Escape dismissal, focus panel on open (tabindex=-1 like `SyncSettings.svelte`) not alternative control, focus return to trigger or surviving result/heading, disabled duplicate confirm, no nested interactive controls, existing `button:focus-visible` outline. App ensures post-projection reader reopen loads committed state, resume validation resolves exact CFI offline before adoption and destroys validator before lease release, late completion never reopens a dismissed panel; zero provider requests for listing/review/eligibility (page.route spy) and no transfer before explicit confirm.

**Test to write first** (TDD):
```
Playwright Chromium/WebKit with controlled native/engine mocks and real
pinned-engine EPUB fixtures:
- Annotation review displays anchors/quotes/notes, complete heads/revision,
  provenance labelled declared metadata, null deletion timestamp and no
  preselection/ordering by timestamp; focus starts on panel, keyboard
  tab/open/confirm/cancel/Escape works, focus returns to surviving result and
  focus-visible outline appears; stale review forces fresh review without
  append/auto-retry; removed record hides notes/bytes/resume/open/download/
  redownload.
- Resume review lists per-device locators/head sets/declared times and
  keep-local with no preselection; one usable position needs no mandatory
  choice panel; valid real EPUB point/range CFI resolves and adoption leads to
  reader opening post-adoption state; malformed/outside-spine/DOM/offset/
  assertion CFI refuses without fallback/fetch; validator destroy occurs
  before lease release; pending selection blocks opening; late completion after
  dismiss/transition does not reopen.
- Post-projection reopen in reader loads committed projection state; zero
  provider requests for listing/review/eligibility; every panel has accessible
  name/role status/no nested controls; cancel/keep-local performs no write or
  request; sentinel provider/SQL/path/note strings never render.
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npm run check` and `npm run build` pass, then `npx playwright test --workers=2 e2e/materialization-reviews.spec.ts e2e/reader.spec.ts` passes in Chromium and WebKit
- [x] Annotation review shows all alternatives/provenance/heads/revision with no preselection/editing; stale review requires fresh review and never auto-retries
- [x] Resume review shows full device candidates/keep-local, validates real pinned-engine CFI offline, preserves pace/history, and opens reader from committed state only after explicit choice
- [x] Accessibility/focus lifecycle and zero-network listing/review/eligibility are asserted in both engines; removed publications expose no retained content
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. *(Advisory: canon file absent at plan time; see Context notice and OQ-33. Use existing `src/style.css` conventions and record a CANON GAP note for any uncovered control.)*

---

### TASK-28 — Tauri handler registration and shared managed lease registry

**Wave**: 8  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-04, TASK-06, TASK-14, TASK-15, TASK-16, TASK-19, TASK-21, TASK-23, TASK-26  
**Spec refs**: FR-05, FR-10, FR-15, FR-17, FR-20, FR-24, NFR-08  
**Files in scope**: `src-tauri/src/lib.rs` (including its `#[cfg(test)]` module)  
**Agent**: tauri-expert  
**Tech context**: Tauri 2 command registration, shared managed state construction and trusted-caller command boundary.

**Description**: Register all 14 additive M4 commands exactly once in `lib.rs` and construct one managed native lease registry shared by every reached reader/M4 command: `acquire_book_lease`, `release_book_lease`, `write_leased_reading_state`, `read_publication_v2`, `read_reading_state_v2`, `list_materialization_catalog`, `apply_sync_publication`, `resolve_sync_annotation`, `install_sync_content`, `redownload_sync_content`, `verify_sync_recoverability`, `evict_sync_content`, `remove_sync_publication`, `adopt_sync_resume`. Preserve all existing handler entries, M3 command/envelope/boolean/string contracts and application-window trust checks; no duplicate registration or untrusted frame access. Ensure module declarations from TASK-01/04/15 are present and ordering/imports are clean; wire the managed lease state into library/reading/materialization/verify commands without giving the renderer arbitrary token ownership. Tests verify listed handlers, legacy entries, state sharing and trusted-origin rejection boundaries compile and behave; no source edits outside `lib.rs`.

**Test to write first** (TDD):
```
- Inspect the single tauri::generate_handler! invocation: assert every one of
  the 14 command names occurs exactly once alongside the existing M3/legacy
  commands, and no removed caller-scoped command is reintroduced.
- Assert reader/mutation commands share one managed lease registry instance
  and acquired tokens are native-generated/scoped; a publication-frame or
  untrusted caller is rejected by the existing trusted-window boundary.
- Assert legacy handler entries and command signatures compile unchanged;
  module declarations for content_store/reader_lease/materialization_store are
  present exactly once.
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib` passes
- [x] Changed Rust file passes `rustfmt --edition 2021 --config skip_children=true --check src-tauri/src/lib.rs` with no unrelated reformat
- [x] All 14 commands registered once, one shared managed lease registry, trusted-window restriction and existing M3 contracts preserved

---

### TASK-29 — Engineering documentation and docs-policy assertions

**Wave**: 8  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: yes  
**Depends on**: TASK-06, TASK-14, TASK-16, TASK-24, TASK-25, TASK-26, TASK-27  
**Spec refs**: FR-10, FR-15, FR-16, FR-20, FR-24, NFR-08  
**Files in scope**: `docs/sync.md`, `docs/architecture.md`, `docs/reading-core.md`, `docs/development.md`, `scripts/docs-policy.test.mjs`  
**Agent**: tauri-expert  
**Tech context**: Tauri/Rust/SQLite architecture and engineering documentation; no technical-writer specialist in the roster, so the Tauri architecture domain owner owns the docs and docs-policy assertions.

**Description**: Update the engineering documentation to match the implemented M4 boundary and remove stale claims that remote materialization, selective download, eviction, removal and resume remain unreachable. `docs/sync.md` documents combined publication transaction/observations/echo, additive `MaterializationReport` preserving M3 journal-only status, exact annotation review/provenance, separated `publication_content`/`content_recoverability` and migration, recoverability epoch/evidence verification, explicit download/redownload/evict/global-removal/tombstone retention/hidden-access rules, resume adoption/later capture and deterministic validation level. `docs/architecture.md` maps new modules (`content_store.rs`, `materialization_store.rs`, `reader_lease.rs`, `materialization-contract.ts`, `annotation-review.ts`, `resume-review.ts`, `content-lifecycle.ts`, `materialization-session.ts`, `AnnotationReview.svelte`, `ResumeReview.svelte`), keeps SQLite authoritative, the in-process lease explicitly not cross-process, and the native transport/ticket authority. `docs/reading-core.md` documents CFI-only adoption, preserved local pace/history, no immediate operation, later local-device capture and 225 WPM only for genuine absent state after migration. `docs/development.md` adds deterministic M4 validation commands/files and keeps installed/mobile/live-provider lanes separate and unverified. Add failing assertions in `scripts/docs-policy.test.mjs` first for these named contracts/commands/modules and no stale exclusion claims; do not change source, test fixtures or evidence register here; make no installed/live-provider claims.

**Test to write first** (TDD):
```
Add assertions to scripts/docs-policy.test.mjs (then run node --test
scripts/docs-policy.test.mjs, expect failure before docs updates):
- docs/sync.md names publication_content/content_recoverability/migration,
  apply_sync_publication, MaterializationReport, verify_sync_recoverability,
  annotation review exact heads, eviction/redownload/global-removal retention,
  resume adoption, M4 deterministic tier/validation and no stale "remote
  materialization remains absent"/"M4 remain unreachable" claims; no
  installed/live pass claims.
- docs/architecture.md names all new modules, shared in-process lease boundary
  (not cross-process), SQLite authority and native transport/ticket authority.
- docs/reading-core.md names CFI-only adoption, local pace preservation, later
  local-device capture and genuine-absent 225 rule.
- docs/development.md names M4 deterministic tests/spec files, the locked
  Rust/browser/tooling commands and keeps installed/live lanes separate.
Then update the four documents until assertions pass.
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `node --test scripts/docs-policy.test.mjs` and `npm run test:tooling` pass
- [x] All four docs updated with M4 behavior, module map, retention/reading-adoption semantics and deterministic validation; stale M4-exclusion claims removed
- [x] No source/test/evidence changes outside scope; no installed/device/live-provider claim appears

---

### TASK-30 — Full deterministic verification and post-verification evidence binding

**Wave**: 9  
**Status**: archived
**Archived-date**: 2026-12-14
**Parallel**: no  
**Depends on**: TASK-28, TASK-29  
**Spec refs**: FR-01–FR-26 (verification evidence), NFR-02–NFR-09  
**Files in scope**: `docs/evidence/reports/m4-materialization.md` (new), `docs/evidence/register.json`, `docs/evidence/README.md`, `scripts/check-evidence.test.mjs`  
**Agent**: tauri-expert  
**Tech context**: Evidence-register policy tests, deterministic verification reporting and commit-bound evidence; no documentation specialist in the roster, Tauri/architecture domain owner owns evidence tooling.

**Description**: Run the full deterministic verification on the clean verified code commit and bind M4 evidence to the real 40-hex code commit supplied by the orchestrator after verification. First add M4 policy assertions in `scripts/check-evidence.test.mjs`: `m4-` rows may only use deterministic tiers `landed-component`/`product-wiring` and environments `linux-library`/`browser-simulation`, must bind the exact supplied 40-hex commit, must include at least one native/library row and one browser/product-wiring row with a non-empty `reachedPath`, and a synthetic `verified-release`/release row must fail; run the test to fail before rows exist. Then run the actual verification commands in order on the supplied commit: focused new Vitest suites, `npm test`, `npm run check`, `npm run build`, then `npx playwright test --workers=2` sequentially after build, `npm run test:tooling`, `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`, and scoped `rustfmt --edition 2021 --config skip_children=true --check` on every changed Rust file (`lib.rs` included). Record exact observed outcomes/failures, unavailable commands and scope in `docs/evidence/reports/m4-materialization.md`; do not claim unrun/skipped commands passed. Add `m4-` rows to `docs/evidence/register.json` and the M4 section to `docs/evidence/README.md` (mirroring M3 row structure: artifact/path/digest, commit, tier, environment, disposition, reachedPath; no installed/device/live-provider claim, no `verified-release`). Re-run `npm run check:evidence` and `npm run test:tooling` after the evidence files are written. If the orchestrator-supplied verified commit SHA is unavailable or verification fails, leave this task blocked/report the failure; never invent a SHA, tier, digest or pass claim.

**Test to write first** (TDD):
```
1. Add M4 evidence-policy tests to scripts/check-evidence.test.mjs first:
   register's m4- rows must exist, use only landed-component/product-wiring,
   only linux-library/browser-simulation, exact supplied verified 40-hex
   commit, native + browser rows with reachedPath; synthetic m4 verified-
   release/release row and missing commit are rejected. Run
   node --test scripts/check-evidence.test.mjs: fails until rows are valid.
2. Write the report from actual command output observed on the verified code
   commit (each command, exit/result summary, environment/scope, pre-existing
   4-file rustfmt drift reported not cleaned; no unexecuted claim).
3. Add register rows/README section bound to the supplied commit and valid
   artifacts; run npm run check:evidence and npm run test:tooling: pass.
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] Focused suites then `npm test`, `npm run check`, `npm run build`, `npx playwright test --workers=2` (after build), `npm run test:tooling`, `npm run check:evidence`, `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`, and scoped `rustfmt --edition 2021 --config skip_children=true --check` on changed Rust files (including `lib.rs`) are actually run and their observed outcomes recorded
- [x] `node --test scripts/check-evidence.test.mjs` and `npm run check:evidence` pass with M4 rows bound only to the orchestrator-supplied real 40-hex verified commit
- [x] No `verified-release`, installed/device/live-provider or mobile acceptance claim is made; pre-existing four-file rustfmt drift is preserved; no source changes outside evidence/test files; task remains blocked if the real SHA is unavailable

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. SQL stays only in `src-tauri/src/` native repositories/schema; no SQL, Tauri, Svelte, SQLite or provider-SDK runtime import enters pure domain modules (`materialization-contract.ts`, `book-materialization.ts`, `materialization.ts`, `annotation-review.ts`, `resume-review.ts`, `content-lifecycle.ts`, `catalog-availability.ts`, `catalog-presentation.ts`, `remote-catalog.ts`, `foreground-status.ts`). New domain modules need source-import assertions proving zero forbidden runtime imports.
8. One agent owns red→green per task: write the failing test first, implement the smallest coherent change, then make the named checks pass. Do not emit or expect separate test/implementation tasks, model hints or test/implementation role splits. Shared-crate wave-end gates run after all wave tasks merge; new Rust modules compile through the ordered `lib.rs` module lines (TASK-01 → TASK-04 → TASK-15) and final registration (TASK-28).
9. Shared-file serialization is mandatory per the §3 ownership table. In particular `lib.rs`, `materialization_store.rs`, `storage.ts`, `materialization-session.ts`, `App.svelte`, `RemoteCatalog.svelte`, `persistent.ts`, `sync_store.rs` and `native-repository.ts` are written only by the listed ordered tasks; `provider-session.ts` is unchanged (closed 28-code taxonomy preserved).
10. Rust formatting: only Rust files changed by the task must pass `rustfmt --edition 2021 --config skip_children=true --check <file>` (use `skip_children=true` for `lib.rs`); never reformat the four pre-existing drift files, add blanket suppressions or change formatter configuration. No `std::sync` guard or SQL transaction spans an `await`, network, engine or DOM call.
11. Reader/mutation lease and JS gate ownership is acquired before canonical reads, held through all queued saves including failures and settlement, and released in paired `finally`/explicit teardown; SQLite CAS/revision/outbox/expected-row transactions remain authoritative. The in-process lease is not a cross-process guarantee.
12. M4 outcomes are additive: preserve M3's nine display states, three outcome fields, `application: 'not-applied'`, configuration-scoped completion and `Synchronized (journal only)`. Never infer applied from journal convergence, content availability, transfer success or missing evaluation; never report a partially committed/deferred publication as applied.
13. No task runs live provider/network probes, uses real credentials, executes `scripts/sync-probe.py`, modifies CI/release workflows, adds installed/mobile/live-provider claims, or invents an evidence tier/SHA. TASK-30 stays blocked until the orchestrator supplies the real verified 40-hex code commit; if unavailable, record the blocker without fabricating proof.
14. UI tasks (TASK-25, TASK-27) use existing `src/style.css` conventions and the advisory UI-compliance criterion because `docs/canon/ui-design-bible.md` is absent (OQ-33). Do not invent canon tokens/IDs; record any uncovered case with `<!-- CANON GAP: ... -->`.
15. Spec §6.3 Help Impact is absent; no help-update wave is generated. Do not add one without updating §6 first.

---

## 6. Plan Changes

<!-- Append-only log. One line per change, structured format.
     If this SP derives from a LP, deviations that affect downstream
     milestones must be flagged with [LP-IMPACT] for propagation. -->

<!-- - YYYY-MM-DD | TASK-XX | added/removed/changed | reason | [LP-IMPACT] if applicable -->
- 2026-12-14 | TASK-06/15 | added | Update the `src-tauri/src/lib.rs` disconnect fixture from a legacy `books(..., data)` insert to the v2 metadata + `publication_content` layout, because the content migration removed the `data` column and the existing test now fails. Test-only change, no production behaviour.
- 2026-12-14 | TASK-15/16 | changed | TASK-15 and TASK-16 independently declared the same M4 outcome vocabulary (`DeferredReason`, `RefusedReason`, `Outcome`). Keep one definition in `materialization_store.rs` and import it from `sync_http.rs` so the closed reason set cannot drift; no wire-shape change.
- 2026-12-14 | TASK-21 | accepted-limitation | Native install/redownload enforce authoritative SHA-256 and size but do not re-validate EPUB structure or rights; the reached orchestrated path (`SelectedBookMaterializer`) performs EPUB/rights preflight before dispatch and maps failures to `unsupported-content`. A direct IPC call bypassing orchestration can store fingerprint-matching bytes that later fail to open, so the reader path must stay fail-closed. Recorded as a residual risk rather than a completed rights check.
- 2026-12-14 | TASK-25 | changed | Extend test scope to `e2e/foreground-sync.spec.ts`: its strict native mock must implement the reader lease and v2 read/write commands used by the M4 reader wiring, preserving unknown-command rejection and existing foreground assertions.
- 2026-12-14 | TASK-21 | changed | Reopen native install trust-boundary conformance: a hash-matched body is not proof of EPUB structure or rights. A bounded reusable native validator and any necessary direct dependency require implementation and tests before install IPC registration; the earlier limitation is not acceptance of an invariant violation.
- 2026-12-14 | TASK-21 | added | Implement the reopened native preflight as a focused module `src-tauri/src/epub_preflight.rs` (bounded archive parsing mirroring `src/lib/epub-validation.ts`), called by install/redownload before any write. Files: the new module, one `lib.rs` module line, the `materialization_store.rs` call site and tests, `Cargo.toml`/`Cargo.lock` if a direct dependency is needed. Followed by a separate security review before TASK-28 registers the commands.
- 2026-12-14 | TASK-24/25 | changed | Wave 6 conformance review: fix redownload of evicted books (`selected-book.ts` catalog port must see content-absent rows), legacy IndexedDB import of removed/absent identities (`library-repository.ts`), content origin in eviction eligibility, missing test scenarios, release-error handling, snapshot observations and lifecycle control states. Scope extends to `selected-book.ts`, `library-repository.ts`, `content-lifecycle.ts` and their tests.
- 2026-12-14 | TASK-06 | changed | Re-importing the EPUB of an evicted publication must restore its bytes (`library_store.rs`) instead of returning success without them.
- 2026-12-14 | TASK-21 | changed | Security review PASS for IPC registration; fix BUG-001 (CP437 0xFF), BUG-002 (0x7855 on mimetype), BUG-003 (valid Unicode path field refused), BUG-005 (name decode table), BUG-006 (stale comments). BUG-004 refusals (trailing bytes, ZIP64, control characters in names) are intentional.
- 2026-12-14 | TASK-28 | added | Install/redownload handlers must run the 50 MiB decode, hash and preflight off the main thread (async command with blocking work).
- 2026-12-14 | TASK-09 | changed | `isValidCfiSyntax` in `resume-review.ts` rejects three-part CFI ranges and accepts two-part ones; the pinned engine emits three-part ranges. Fix with tests, matching the native check in `materialization_store.rs`.
- 2026-12-14 | TASK-27 | changed | Wave 7 review: resolve fixed-layout bare spine CFIs in `engine.ts`; reject offset-only range sides in all CFI checks; add capture-after-adoption test; unstick annotation panel on settings change; e2e gaps.
- 2026-12-14 | TASK-14 | changed | Native catalog reply must send content `origin` (the TypeScript decoder and e2e mock already expect it).
- 2026-12-14 | TASK-28 | changed | Wave 8 review: release a window's leases on webview reload; make lease and leased reading commands async; stream the content migration one book at a time (still one transaction, corrupt row still aborts per spec); trusted-window check on the catalog command; test untrusted rejection for all 14 commands. Files extend to `reader_lease.rs`, `reading_store.rs`, `library_store.rs`, `content_store.rs`, `sync_store.rs`.
- 2026-12-14 | TASK-31 | added | Plan gap: spec §4.3 runs projection in the explicit foreground flow, but no task calls `projectPublication`. Wire it into the user-started sync run (after merge and capture; never downloads, resolves conflicts, adopts progress, evicts or removes), aggregate the MaterializationReport into SyncStatus, plus docs-note fixes. Wave 8.
- 2026-12-14 | TASK-31 | completed | Foreground projection wired and reviewed (PASS). Follow-up, not fixed: per-book catalog/journal rereads make a large first sync slow (`storage.ts` migrate/refresh ports).
- 2026-12-14 | TASK-30 | blocked | Deterministic checks pass on the uncommitted tree; evidence rows need a real verified commit SHA and the owner has not authorised a commit.
- 2026-12-14 | TASK-30 | completed | Owner authorised the commit; evidence bound to d8fe2669282649193e9c45ad3a89a75807ab7980. The four-file rustfmt drift the plan expected no longer exists.
