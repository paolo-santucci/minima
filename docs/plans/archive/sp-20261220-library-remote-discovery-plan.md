> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Library UI slice 3: remote discovery and cloud marks

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_plan: null
parent_milestone: null
```

**Date**: 2026-12-20
**Author**: sp-planner
**Status**: archived
**Archived-date**: 2026-12-20
**Spec ref**: `docs/specs/sp-20261220-library-remote-discovery-spec.md`

---

## 1. Context

One pull request that wires the existing, unwired remote discovery into "Synchronize now", shows local, journal-only and found books on one shelf with cloud marks, downloads on tap with real progress and native cancel, and changes publication per the two owner decisions. Contracts, decision table and edge cases are in the spec (§4-§6) and are not repeated; evidence is in `docs/specs/sp-20261220-library-remote-discovery-assessment/`. §6.3 of the spec is omitted, so there is no help-update wave. The spec canon is absent (no spec-impact deltas); the UI canon is present.

> ⚠️ Spec gaps (not blocking; the plan proceeds on the spec's assumptions)
> - OQ-02 to OQ-11 and OQ-13 remain `[ASSUMED]`; OQ-12 is resolved by the owner at Gate 3: disclosure version 3 (TASK-24, TASK-25).
> - OQ-17 (concurrent identical source may conflict today) is unverified; TASK-02 tests it first.
> - Canon gaps (OQ-22) are closed in TASK-05 before UI work.

**Shared working tree rules (all tasks).** No git writes. At most one Rust-editing task per wave, so no two tasks can break each other's build. Inside a wave a task runs only its own narrow test file or module filter; whole suites, `npm run check` and builds run at wave close, one suite at a time, never concurrently. A narrow Rust run and a narrow Vitest run must not be started at the same moment if either includes the wall-time budget or `annotation-review` tests. Playwright appears in at most one task per wave. `cargo fmt`: format only touched files. Vitest subsets use `npx vitest run <path>`.

---

## 2. Dependency Graph

```mermaid
graph TD
    T01["TASK-01"]
    T02["TASK-02"]
    T03["TASK-03"]
    T04["TASK-04"]
    T05["TASK-05"]
    T06["TASK-06"]
    T07["TASK-07"]
    T08["TASK-08"]
    T09["TASK-09"]
    T10["TASK-10"]
    T11["TASK-11"]
    T12["TASK-12"]
    T13["TASK-13"]
    T14["TASK-14"]
    T15["TASK-15"]
    T16["TASK-16"]
    T17["TASK-17"]
    T18["TASK-18"]
    T19["TASK-19"]
    T20["TASK-20"]
    T21["TASK-21"]
    T22["TASK-22"]
    T23["TASK-23"]
    T24["TASK-24"]
    T25["TASK-25"]
    T01 --> T06
    T04 --> T07
    T04 --> T08
    T02 --> T09
    T03 --> T09
    T04 --> T09
    T10 --> T09
    T04 --> T10
    T04 --> T11
    T01 --> T12
    T06 --> T12
    T05 --> T13
    T07 --> T13
    T08 --> T13
    T01 --> T14
    T06 --> T14
    T12 --> T14
    T07 --> T15
    T08 --> T15
    T09 --> T15
    T13 --> T15
    T07 --> T16
    T09 --> T16
    T10 --> T16
    T13 --> T16
    T05 --> T17
    T10 --> T17
    T14 --> T17
    T09 --> T18
    T15 --> T18
    T17 --> T18
    T11 --> T19
    T13 --> T19
    T15 --> T19
    T18 --> T19
    T19 --> T20
    T14 --> T21
    T19 --> T21
    T19 --> T22
    T16 --> T23
    T20 --> T23
    T21 --> T23
    T22 --> T23
    T14 --> T24
    T14 --> T25
    T05 --> T25
    T24 --> T17
    T25 --> T17
    T24 --> T21
    T25 --> T21
    T25 --> T22
```

---

## 3. Execution Waves

### Wave 1 — Tech debt, contracts and canon

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-01 | Native: schema v9, listing completeness, discovery cancel | rust-engineer | ✓ | — |
| TASK-02 | Journal: collapse identical heads; append a source to a book | typescript-engineer | ✓ | — |
| TASK-03 | Discovered download: review port and new outcomes | typescript-engineer | ✓ | — |
| TASK-04 | Remote library adapter and source presence | typescript-engineer | ✓ | — |
| TASK-05 | Canon and strings for shelf, download and reading states | ui-designer | ✓ | — |

### Wave 2 — Independent modules

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-06 | Native: transfer slot, progress, cancel, object download | rust-engineer | ✓ | TASK-01 |
| TASK-07 | Publication policy and source fallback | typescript-engineer | ✓ | TASK-04 |
| TASK-08 | Extraction queue deferral and catalogue run | typescript-engineer | ✓ | TASK-04 |
| TASK-10 | Shelf merge and loader | typescript-engineer | ✓ | TASK-04 |
| TASK-11 | Catalog section and eviction rules for source-backed books | typescript-engineer | ✓ | TASK-04 |

### Wave 3 — Read model and cycle

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-09 | Cloud download state machine and resolver | typescript-engineer | ✓ | TASK-02, TASK-03, TASK-04, TASK-10 |
| TASK-12 | Native: shelf read model and local commands | rust-engineer | ✓ | TASK-01, TASK-06 |
| TASK-13 | Discovery cycle, sync-now and status rows | typescript-engineer | ✓ | TASK-05, TASK-07, TASK-08 |

### Wave 4 — Registration, composition, integration tests

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-14 | Register the seven native commands | tauri-expert | ✓ | TASK-01, TASK-06, TASK-12 |
| TASK-15 | Native composition of cycle, policy and downloads | typescript-engineer | ✓ | TASK-07, TASK-08, TASK-09, TASK-13 |
| TASK-16 | Two-device integration tests over fake transport | typescript-engineer | ✓ | TASK-07, TASK-09, TASK-10, TASK-13 |

### Wave 5 — Disclosure consent version 3

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-24 | Native: disclosure version 3 | rust-engineer | ✓ | TASK-14 |
| TASK-25 | Disclosure version 3 in TypeScript, settings panel and e2e mocks | ui-designer | ✓ | TASK-05, TASK-14 |

### Wave 6 — Shelf on screen

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-17 | UI: one shelf with cloud marks and the catalogue line | ui-designer | — | TASK-05, TASK-10, TASK-14, TASK-24, TASK-25 |

### Wave 7 — Download on tap

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-18 | UI: tap to download, progress, cancel | ui-designer | — | TASK-09, TASK-15, TASK-17 |

### Wave 8 — Synchronize now on screen

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-19 | UI: Synchronize now, listing notices, catalog section | ui-designer | — | TASK-11, TASK-13, TASK-15, TASK-18 |

### Wave 9 — Audit, docs, checklist

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-20 | UI audit against bible and mockups | ui-designer | ✓ | TASK-19 |
| TASK-21 | Documentation | tauri-expert | ✓ | TASK-14, TASK-19, TASK-24, TASK-25 |
| TASK-22 | Owner live-test checklist | tauri-expert | ✓ | TASK-19, TASK-25 |

### Wave 10 — Final verification

| Task | Description | Agent | Parallel | Depends on |
|------|-------------|-------|----------|------------|
| TASK-23 | Final integration and verification | typescript-engineer | — | TASK-16, TASK-20, TASK-21, TASK-22 |

---

## 4. Tasks

### TASK-01 — Native: schema v9, listing completeness, discovery cancel

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-01, FR-25, NFR-04; EC-04, EC-29, EC-31
**Files in scope**: `src-tauri/src/catalog_schema.rs`, `src-tauri/src/catalog_schema_v9.sql` (new), `src-tauri/src/remote_files_store.rs`, `src-tauri/src/remote_discovery.rs`, `src-tauri/src/remote_discovery_commands.rs`
**Agent**: rust-engineer
**Tech context**: SQLite migration, Tauri command, cancellation

**Description**:
Tech debt first (no trustworthy completeness signal). Add `discovery_state.listing_complete` and `remote_object_confirmations` (spec §5.2); never edit v3-v8. `discover_remote_files` writes `listing_complete = 0` in the scope-binding transaction and `1` only in `finish_listing` with report status `complete`. `bind_scope` deletes confirmations of other scopes. Add the `cancel_remote_discovery` command function (not registered until TASK-14). Out: shelf reads, registration.

**Test to write first** (TDD):
```
- Populated v8 database migrated: rows survive, listing_complete is NULL, confirmations table empty, reopening is idempotent.
- Fake transport: complete run -> listing_complete = 1; partial, bound-reached, error and cancel after page 1 -> 0; a run that follows a complete one and fails -> 0.
- Cancel mid-run: next provider request is never issued, the current page is committed with its cursor, command rejects `cancelled`, a new run is admitted; cancel when idle -> {status:"not-running"}.
- bind_scope with scope B deletes a confirmation of scope A and keeps B's.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Listing rules and report shape unchanged
- [ ] No outbox trigger on the new table

---

### TASK-02 — Journal: collapse identical heads; append a source to a book

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-32, FR-33; EC-14, EC-25; OQ-17
**Files in scope**: `src/lib/sync/journal.ts`, `src/lib/sync/journal.test.ts`, `src/lib/sync/persistent.ts`, `src/lib/sync/persistent.test.ts`
**Agent**: typescript-engineer
**Tech context**: causal journal merge, revision CAS

**Description**:
Tech debt first. Write the concurrent identical-source test before any change and report whether today it raises a book conflict (OQ-17, unverified). Make concurrent book heads with equal values (sources compared as sets) collapse into one deterministic merge operation; wire format unchanged. Add `appendBookSource(change, parents)` per spec §5.1.

**Test to write first** (TDD):
```
- Devices A and B each append source S to book X from the same parent; merge(A,B) and merge(B,A) give one head with the same operation id; re-merge is a no-op.
- Sources [s1] and [s2] union to both; differing titles still conflict; tombstone against source append keeps today's outcome.
- appendBookSource with exact current heads -> "appended", no outbox row; other heads -> "stale"; source already present -> "unchanged"; CAS loss writes nothing.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Existing journal and engine tests unchanged

---

### TASK-03 — Discovered download: review port and new outcomes

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-11, FR-13; EC-09, EC-11, EC-13, EC-15, EC-27
**Files in scope**: `src/lib/sync/discovered-download.ts`, `src/lib/sync/discovered-download.test.ts`, `src/lib/sync/journal-review.ts` (new), `src/lib/sync/journal-review.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: injected ports, typed outcome unions

**Description**:
Tech debt first (no `DiscoveredBookReview` implementation exists). Implement `journal-review.ts` over the local journal snapshot (unknown, known with heads, removed, conflicted, capture-pending). In `discovered-download.ts`: optional `expected` sha256, the added review and result kinds, `sources-full` opens with `change` null, preflight failure records `unsupported` through the existing metadata port.

**Test to write first** (TDD):
```
- downloadDiscovered(ports, file, expected="aa..") receiving bytes with another sha256 -> verification-failed, review never called.
- Review removed -> {status:"refused",reason:"removed"}; conflicted -> refused; capture-pending -> deferred; in all three no install, create or link call.
- Known book with 16 sources -> opened, change null.
- DRM fixture -> nothing installed, row recorded unsupported.
- Link failure -> installed-unlinked, no append.
- journal-review fixtures for each of the five kinds.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No second remote read for one install

---

### TASK-04 — Remote library adapter and source presence

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-15, FR-16, FR-21, FR-25, NFR-01, NFR-03; EC-01, EC-06
**Files in scope**: `src/lib/sync/remote-library.ts`, `src/lib/sync/remote-library.test.ts`, `src/lib/sync/source-presence.ts` (new), `src/lib/sync/source-presence.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: typed Tauri IPC adapter, contract decoders (api-contract-discipline)

**Description**:
Contract first: implement spec §5.1 and §5.3 TypeScript shapes exactly (all additions of `RemoteLibraryPort`, `RemoteShelfPort`, `nativeRemoteShelf`, `ShelfRow`, `ShelfPage`, `SourceMatch`, `TransferProgress`). `source-presence.ts` owns `PublicationPolicy` (classify in pages of 500, held, confirm). The Rust side (TASK-01, 06, 12) must match these names.

**Test to write first** (TDD):
```
- Each new command: a valid reply decodes; wrong type, extra presence/status value, oversize array -> rejected as broken boundary.
- download without options sends purpose "extraction" and no transfer; with onProgress passes a Channel and forwards {received,total}.
- nativeRemoteShelf returns undefined outside Tauri.
- classify 501 books -> two native calls, order kept; one failed reply -> every book "unknown"; held = content present only and rejects on storage failure.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Arguments camelCase as in §5.1
- [ ] Error codes stay in the closed SyncErrorCode set (no new code)

---

### TASK-05 — Canon and strings for shelf, download and reading states

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-06, FR-12, FR-34, NFR-08, NFR-09, NFR-11; OQ-01, OQ-02, OQ-22
**Files in scope**: `docs/canon/ui-design-bible.md` (§6.6, §6.7, §10), `src/lib/strings.ts`, `src/lib/strings.test.ts`
**Agent**: ui-designer
**Tech context**: UI canon, English and Italian copy with plurals

**Description**:
Close the canon gaps of spec §5.4 before any UI is built: still-to-catalogue line (and with the empty state), cloud disc states, E-ink percentage size in the 28 px disc, ring with unknown total, listing and reading rows in the sync panel, the three new notices of OQ-02, admission refusal on a cover tap (reuse the existing contention sentence). Add every new string and accessible-name fragment in en and it. No components.

**Test to write first** (TDD):
```
- count 1 -> "1 book still to catalogue" / "1 libro ancora da catalogare"; 3 -> "3 books still to catalogue" / "3 libri ancora da catalogare".
- "downloading, 40%", "not on this device", "download failed", "unsupported" exist in both languages.
- Every new key is present in both catalogs (type check fails otherwise).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Bible §10 lists every new string in both languages
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-06 — Native: transfer slot, progress, cancel, object download

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-15, FR-16, FR-17, FR-18, FR-20, NFR-02, NFR-05, NFR-06; EC-08, EC-18, EC-23
**Files in scope**: `src-tauri/src/remote_transfer.rs` (new), `src-tauri/src/remote_read.rs`, `src-tauri/src/remote_read_commands.rs`, `src-tauri/src/remote_discovery.rs` (remove begin_download only), `src-tauri/src/sync_http.rs` (received-bytes sink only), `src-tauri/src/lib.rs` (mod and managed state only)
**Agent**: rust-engineer
**Tech context**: Tauri ipc::Channel, async cancellation, bounded HTTP read

**Description**:
Implement spec §5.1 `download_remote_file` (additive), `download_remote_object`, `cancel_remote_download` and §5.3. One slot; `open` pre-empts `extraction` within 2 s; drop of the read future closes the body stream; progress throttled to 250 ms. Remove `begin_download`/`download_in_flight`. Do not hold a sync lock across await. No registration (TASK-14).

**Test to write first** (TDD):
```
With an injected sender and clock:
- 3 chunks -> progress 0, non-decreasing values, final received = total only after the last chunk; no Content-Length -> listed size, else null.
- open while open -> contention; extraction while any -> contention; open while extraction -> extraction rejects cancelled, open admitted.
- cancel active id -> "cancelling", command rejects cancelled, no sha256 attested, slot free; unknown id -> "not-running"; malformed or duplicate id -> invalid-request.
- mid-body drop, offline, timeout, revision change, file gone -> their codes, slot free.
- object 404 -> {status:"missing"}; success name is minima-book-v1-<sha>.epub; over 50 MiB rejected.
- optional arguments absent -> old behaviour (existing tests green).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] sync_http.rs diff limited to the sink
- [ ] Errors carry only code and message

---

### TASK-07 — Publication policy and source fallback

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-04
**Spec refs**: FR-21, FR-24, FR-25, FR-26, FR-27, FR-28, NFR-03; EC-16, EC-32
**Files in scope**: `src/lib/sync/publications.ts`, `src/lib/sync/publications.test.ts`, `src/lib/sync/source-fallback.ts` (new), `src/lib/sync/source-fallback.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: immutable object publication, invariant exceptions A and B

**Description**:
Inject the optional `PublicationPolicy` into `PublicationTransfer`, apply the decision order of spec §5.1, name exceptions A and B in the module doc. New `runSourceFallback` with `MAX_FALLBACK_UPLOADS_PER_CYCLE = 50`. Nothing in SyncEngine or transport adapters.

**Test to write first** (TDD):
```
- First, failing [REG]: newly live source-only book not held -> publish succeeds, unreachable 1.
- held no sources -> ensureRemote then confirm; failure stops publication; listed -> sourceBacked, no upload; unknown -> deferred, no upload; absent -> upload, confirm only after verification.
- no policy -> today's behaviour.
- fallback: 51 candidates -> first 50 by id, remaining 1; one failure counted, next continues, no confirm; listing null/partial/bound-reached -> skipped "listing-incomplete"; unreconciled -> "not-reconciled"; cancel stops.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Journal outcome never changed by the fallback

---

### TASK-08 — Extraction queue deferral and catalogue run

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-04
**Spec refs**: FR-02, FR-03, FR-04, FR-20, NFR-02, NFR-04; EC-18, EC-22, EC-24
**Files in scope**: `src/lib/sync/remote-extraction.ts`, `src/lib/sync/remote-extraction.test.ts`, `src/lib/sync/remote-extraction-queue.ts`, `src/lib/sync/remote-extraction-queue.test.ts`, `src/lib/sync/catalogue-run.ts` (new), `src/lib/sync/catalogue-run.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: single-flight background phase with AbortController

**Description**:
`contention` and pre-emption (`cancelled` while the signal is not aborted) defer that file and the run continues; add `onRecorded` and a deferred count. New `CatalogueRun` per spec §5.1.

**Test to write first** (TDD):
```
- 250 unread fakes -> 200 reads, 50 left.
- file 2 download returns contention [REG] -> file 3 is still read; deferred 1, failed 0.
- cancelled with aborted signal -> run stops.
- start twice while reading -> same promise, one queue; phase reading{recorded,total} then idle; reloadShelf once per recorded file.
- cancel() aborts and awaits; a reload or read rejection ends idle without rejecting the caller.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Extraction keeps purpose "extraction" and keeps 0 bytes

---

### TASK-09 — Cloud download state machine and resolver

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-02, TASK-03, TASK-04, TASK-10
**Spec refs**: FR-13, FR-14, FR-15, FR-16, FR-17, FR-18, FR-19, FR-20, FR-32; EC-09, EC-10, EC-12, EC-19, EC-20, EC-34, EC-35
**Files in scope**: `src/lib/sync/cloud-download.ts` (new), `src/lib/sync/cloud-download.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: ticket and lease lifetime with explicit try/finally

**Description**:
Implement `CloudDownloads` and `CloudDownloadPorts` exactly as spec §5.1: admission, resolver (listed rows, then object, then cannot-download-yet), card state, cancel by transfer id, notices, `appendSource` with up to 3 stale retries, open only if `canOpen()`. Import `ShelfEntry` and `ShelfKey` type-only from `shelf.ts` (TASK-10).

**Test to write first** (TDD):
```
- tap A, tap A -> cancelDownload(A transfer), notice download-cancelled, state not-on-device; bytes arriving afterwards are never installed.
- tap A, tap B -> another-downloading, zero calls for B.
- progress 40/100 then 30/100 -> fraction 0.4; other transfer id ignored; total null -> fraction null.
- rows [r1,r2]: r1 remote-file-gone -> r2; all fail verification -> downloadObject; missing -> cannot-download-yet, state not-on-device.
- network error -> failed, no fallback; next tap succeeds.
- admit sync-off -> offline, zero requests; admission-busy -> notice.
- canOpen false -> installed, openBook not called; deferred -> no append; ticket released on success, failure, cancel and throw.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] dispose cancels the active transfer and awaits settlement

---

### TASK-10 — Shelf merge and loader

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-04
**Spec refs**: FR-05, FR-07, FR-08, FR-09, FR-10, FR-11, FR-12, FR-29, FR-30, FR-31; EC-06, EC-26, EC-38, EC-39, EC-40
**Files in scope**: `src/lib/shelf.ts` (new), `src/lib/shelf.test.ts` (new), `src/lib/shelf-loader.ts` (new), `src/lib/shelf-loader.test.ts` (new), `src/lib/library-entry.ts`, `src/lib/library-view.test.ts`, `src/lib/reading-marks.test.ts`
**Agent**: typescript-engineer
**Tech context**: pure domain merge, last-good caching

**Description**:
`buildShelf` and `ShelfEntry` per spec §5.1 and the §4.3 decision table; `toLibraryBook` also accepts a journal `BookValue` with full enrichment; loader reads four local inputs and keeps the last good journal and found parts. Do not change `library-refresh.ts` (TASK-17).

**Test to write first** (TDD):
```
- One case per decision-table row 1-13.
- local + journal same id -> one local entry; journal row matched by path+revision -> one entry; imported book plus unhashed identical file -> two.
- tombstoned book and rows of its last sources -> none; pending/failed rows -> none; unsupported without title -> file name; found key "file:..." never a sha256.
- grouping by series with 2 local + 1 journal -> one folder of 3; by year a journal book uses its published year.
- capture pending -> previous journal part kept; shelf or match rejects -> previous found part and matches kept, local refreshed; no provider port reachable.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No book bytes loaded

---

### TASK-11 — Catalog section and eviction rules for source-backed books

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-04
**Spec refs**: FR-22, FR-23; OQ-04
**Files in scope**: `src/lib/sync/catalog-availability.ts`, `src/lib/sync/catalog-availability.test.ts`, `src/lib/sync/content-lifecycle.ts`, `src/lib/sync/content-lifecycle.test.ts`
**Agent**: typescript-engineer
**Tech context**: lifecycle eligibility rules

**Description**:
Pure rule changes, with shelf ids and listed presence passed in as inputs: no download offered for a book shown on the shelf; no verify or missing-copy result for a source-backed book; eviction still requires verified copy evidence even when the source is listed. Keep new inputs optional so the current caller compiles; TASK-19 passes them.

**Test to write first** (TDD):
```
- journal book on shelf, not local -> no download selection; conflict and removal entries unchanged.
- source-backed, no object, listed -> no missing result, no verify.
- source-backed, content present, no verified evidence, listed -> evict refused.
- verified copy -> evict allowed as today.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No change when the new inputs are absent

---

### TASK-12 — Native: shelf read model and local commands

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-01, TASK-06
**Spec refs**: FR-06, FR-09, FR-21, FR-24, FR-25, FR-28, FR-30, NFR-03, NFR-07; EC-07, EC-17, EC-28, EC-29, EC-31, EC-33
**Files in scope**: `src-tauri/src/remote_shelf.rs` (new), `src-tauri/src/remote_shelf_commands.rs` (new), `src-tauri/src/sync_http.rs` (discovery_scope/configured_scope only), `src-tauri/src/lib.rs` (mod lines only), `src-tauri/src/journal_v2_fixture.json and its Rust decode test`
**Agent**: rust-engineer
**Tech context**: parameterized SQLite reads, scope check, IPC bounds

**Description**:
Spec §5.1 `list_remote_shelf`, `read_remote_thumbnail`, `match_listed_sources` (local, no session, no keyring, no network) and gated `record_remote_object`. All start with `require_trusted`. Field names must match TASK-04. Add an ignored timing test on a seeded 2,000-book database and report its number.

**Test to write first** (TDD):
```
- Temp database: discover + record_remote_metadata, reopen -> metadata, thumbnail and presence returned [REG: no read path today].
- 1,201 rows page without gap; page stops before 4 MiB with next; limit 0/501 -> invalid-request; bad cursor -> invalid-remote-path.
- other provider/folder/grant -> not-current, rows [], unread 0; configured_scope == approved_scope per provider.
- unread counts unlinked pending+failed with revision only, first page only.
- presence: Dropbox case-folded, WebDAV exact, fingerprint match; absent only with listing_complete=1; no-remote-copy alone never absent.
- record_remote_object idempotent; each gate refusal writes nothing; no outbox row.
- TS-encoded v2 journal with non-empty sources and a merge operation decodes and re-encodes unchanged.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] One statement per read; no content BLOB query

---

### TASK-13 — Discovery cycle, sync-now and status rows

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-05, TASK-07, TASK-08
**Spec refs**: FR-01, FR-03, FR-04; EC-04, EC-05, EC-21, EC-22, EC-24
**Files in scope**: `src/lib/sync/discovery-cycle.ts` (new), `src/lib/sync/discovery-cycle.test.ts` (new), `src/lib/sync/sync-now.ts` (new), `src/lib/sync/sync-now.test.ts` (new), `src/lib/sync/foreground-session.ts`, `src/lib/sync/foreground-session.test.ts`, `src/lib/sync/foreground-status.ts`, `src/lib/sync/foreground-status.test.ts`
**Agent**: typescript-engineer
**Tech context**: foreground cycle composition

**Description**:
`discoveringCycle` (discover, coordinator, fallback), `syncNow` (run then catalogue, coalesced, abort on dispose), one pass-through `discovery` field in the session outcome, separate listing and reading rows in the status with the TASK-05 strings. No new session state.

**Test to write first** (TDD):
```
- order discover < coordinator < fallback; every listing error code -> not-listed, coordinator still runs, fallback not called; coordinator failure still fails.
- not-listed leaves the three sync outcomes identical to a run without listing; offline and bound rows carry an action and no path.
- start twice -> one acquisition, one listing; busy admission -> no catalogue run; dispose during listing/reading -> resolves, later replies ignored.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] The catalogue run starts only after finalization and projection

---

### TASK-14 — Register the seven native commands

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-01, TASK-06, TASK-12
**Spec refs**: FR-01, FR-15, FR-17, NFR-10
**Files in scope**: `src-tauri/src/lib.rs`, `src-tauri/build.rs`, `src-tauri/capabilities/default.json`, `src-tauri/permissions/autogenerated/<7 new>.toml`, `scripts/native-config.test.mjs`, `e2e/*.spec.ts` (only the __TAURI_INTERNALS__ mocks), `DEVELOPMENT.md` (command count only)
**Agent**: tauri-expert
**Tech context**: CLAUDE.md new-command checklist, 51 -> 58

**Description**:
Register `list_remote_shelf`, `read_remote_thumbnail`, `match_listed_sources`, `record_remote_object`, `download_remote_object`, `cancel_remote_download`, `cancel_remote_discovery`. Mocks answer them with empty/not-current replies and provide `transformCallback`.

**Test to write first** (TDD):
```
- Raise both count asserts to 58 first (red), then register.
- Untrusted caller of each of the seven -> caller-authorization-rejected; serialized error holds only code and message.
- node --test scripts/native-config.test.mjs passes with the seven names.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Do not run Playwright or whole suites in this wave

---

### TASK-15 — Native composition of cycle, policy and downloads

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-07, TASK-08, TASK-09, TASK-13
**Spec refs**: FR-01, FR-21, FR-24, NFR-01
**Files in scope**: `src/lib/sync/native-coordinator.ts`, `src/lib/sync/native-coordinator.test.ts`, `src/lib/sync/native-discovered-download.test.ts`
**Agent**: typescript-engineer
**Tech context**: composition root for one provider session

**Description**:
Compose policy, discovery cycle, fallback, catalogue ports and `CloudDownloadPorts` native parts (openDiscovered with `journal-review`, installObject, appendSource) over one session; foreground cancel also calls `cancel_remote_discovery`. Update the "nothing calls this yet" comments.

**Test to write first** (TDD):
```
- Mock invoke: constructing ports and coordinator makes 0 provider commands.
- cycle run calls discover_remote_files before journal fetch with the same session.
- cancel(target) -> cancel_sync_run and cancel_remote_discovery.
- appendSource reaches persistent.appendBookSource; openDiscovered passes expected.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Credentials never reach the WebView

---

### TASK-16 — Two-device integration tests over fake transport

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-07, TASK-09, TASK-10, TASK-13
**Spec refs**: FR-21, FR-24, FR-25, FR-26, FR-28, FR-29, FR-32, FR-33, FR-35, NFR-03, NFR-07, NFR-10
**Files in scope**: `src/lib/sync/remote-discovery-integration.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: Vitest composition with fake folder and fake clock

**Description**:
Compose real `discoveringCycle`, `SyncCoordinator`, `PublicationTransfer`, fallback, shelf and cloud download over a recording fake folder. A defect found is reported to the orchestrator and logged in §6; this task edits only its test file.

**Test to write first** (TDD):
```
- B opens found file, syncs: 0 object writes; A downloads from the source path; one book, one source.
- delete, move, rename, rewrite: holder uploads once, B downloads object; next unchanged sync 0 whole-object transfers; rewrite adds a card.
- partial/bound/cancelled/error listing: no upload, highlights publish.
- folder change: unheld never blocks; 50 then rest.
- every write/move/delete names a journal file or minima-book-v1-<sha>.epub.
- buildShelf with 2,000 mixed books, 30 runs: p95 < 500 ms including the native figure from TASK-12.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No sleeps, network or credentials

---

### TASK-17 — UI: one shelf with cloud marks and the catalogue line

**Wave**: 6
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-05, TASK-10, TASK-14, TASK-24, TASK-25
**Spec refs**: FR-05, FR-06, FR-07, FR-08, FR-09, FR-12, FR-30, FR-31, NFR-01, NFR-08, NFR-11; EC-01, EC-02, EC-03, EC-37
**Files in scope**: `src/App.svelte` (wiring only), `src/lib/library-refresh.ts`, `src/lib/library-refresh.test.ts`, `src/BookCard.svelte`, `src/BookCover.svelte`, `src/LibraryGrid.svelte`, `src/SeriesFolder.svelte`, `src/style.css`, `e2e/library-grid.spec.ts`, `e2e/library-marks.spec.ts`
**Agent**: ui-designer
**Tech context**: Svelte 5, shelf keys, object URL teardown

**Description**:
Wire `shelf-loader` as the refresh `list` port, pass `availability` (not-on-device, unsupported) to `BookCard`, thumbnails with typographic fallback, the "N books still to catalogue" line, marks on cloud cards, no interim menu on cloud cards. Read bible, references wiki index and mockups first.

**Test to write first** (TDD):
```
Playwright mocked Tauri (Chromium, WebKit):
- local + journal + found rows -> one grid; cloud cards named "..., not on this device"; local has no disc.
- unread 3 -> line "3 books still to catalogue"; 0 -> no element.
- series of 2 local + 1 cloud -> folder "3 books", no disc on folder.
- journal book at 40% -> bar and "40% read" beside disc.
- reload offline -> same cards, zero provider commands; disconnect -> found-only gone, journal stays.
- disc edge and icon contrast >= 3:1 in Paper, Night, E-ink; target >= 48 px; 360 px Italian no clipping.
- library-refresh unit: publishes ShelfEntry[] with unchanged ordering rules.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] App.svelte gains wiring only
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-18 — UI: tap to download, progress, cancel

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-09, TASK-15, TASK-17
**Spec refs**: FR-12, FR-13, FR-14, FR-16, FR-17, FR-18, FR-19, FR-20, NFR-06, NFR-08, NFR-09; EC-11, EC-19, EC-34, EC-35
**Files in scope**: `src/App.svelte` (wiring only), `src/BookCard.svelte`, `src/LibraryGrid.svelte`, `src/SeriesFolder.svelte`, `src/style.css`, `e2e/library-grid.spec.ts`, `e2e/accessibility.spec.ts`
**Agent**: ui-designer
**Tech context**: Svelte 5, determinate ring, toasts

**Description**:
Construct `CloudDownloads` once, route cloud-card tap/Enter to it, render downloading (ring; E-ink percentage), failed and unsupported states and the notices; dispose in the settings-change path.

**Test to write first** (TDD):
```
- slow fake at 40% -> ring at 40%, name "downloading, 40%"; E-ink shows "40%", no animation; reduced motion no animation; unknown total -> track only.
- activate by keyboard again -> cancel command, toast "Download cancelled" (role=status), plain disc within 200 ms.
- success in library -> reader opens; dialog open -> no open, focus kept.
- failure -> "!" disc, name "download failed", retry works.
- offline / sync off -> offline sentence, zero provider commands.
- second card -> "Another book is downloading..."; unsupported tap -> explanation, no request.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-19 — UI: Synchronize now, listing notices, catalog section

**Wave**: 8
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-11, TASK-13, TASK-15, TASK-18
**Spec refs**: FR-01, FR-03, FR-04, FR-22, FR-23; EC-05, EC-22, EC-24
**Files in scope**: `src/App.svelte` (wiring only), `src/SyncStatus.svelte`, `src/RemoteCatalog.svelte`, `e2e/foreground-sync.spec.ts`, `e2e/sync-settings.spec.ts`, `e2e/catalog-conflict.spec.ts`, `e2e/book-actions.spec.ts`
**Agent**: ui-designer
**Tech context**: Svelte 5, polite live region, Banner

**Description**:
Route the button to `syncNow`, show reading phase as text and listing sentences, `library-too-large` Banner, reload shelf after stages and files, dispose on disconnect/folder change, pass TASK-11 inputs to the catalog section and book menu.

**Test to write first** (TDD):
```
- Synchronize now -> discover_remote_files, then journal, then extraction reads; app start and browsing -> none.
- second click while reading -> no second listing; status names the reading phase, no spinner.
- listing offline -> sync outcomes succeed plus listing sentence; bound -> Banner.
- shelf book has no download in catalog section; conflict action remains; unverified source-backed book menu has no "Remove downloaded copy".
- disconnect during reading -> phase ends, no error.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-20 — UI audit against bible and mockups

**Wave**: 9
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-19
**Spec refs**: FR-07, FR-12, FR-16, NFR-08, NFR-09, NFR-11
**Files in scope**: `src/*.svelte`, `src/style.css`, `e2e/library-grid.spec.ts`, `e2e/accessibility.spec.ts`
**Agent**: ui-designer
**Tech context**: design audit (Chromium, mocked native layer)

**Description**:
Audit every new state in Paper, Night and E-ink against bible §6.6-§8 and the mockups; fix findings, each with a failing assertion first. Report pages and mockups followed. State that PNGs could not be viewed if so.

**Test to write first** (TDD):
```
- For each finding: a Playwright assertion that fails before the fix.
- Screenshots of cloud, downloading, failed, unsupported and catalogue line in the three appearances saved to the scratchpad.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Report lists findings, fixes, wiki pages and mockups
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-21 — Documentation

**Wave**: 9
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-14, TASK-19, TASK-24, TASK-25
**Spec refs**: FR-21, FR-24, FR-26; OQ-15
**Files in scope**: `docs/sync.md`, `docs/architecture.md`, `DEVELOPMENT.md` (status), `AGENTS.md` (invariant line and current status only), `docs/specs/sp-20261218-library-export-settings-spec.md` (LIB-012 note), `docs/specs/sp-20261220-library-remote-discovery-spec.md` (OQ-12 resolution note), `scripts/docs-policy.test.mjs`
**Agent**: tauri-expert
**Tech context**: project docs, docs-policy tests

**Description**:
Cycle order, exceptions A and B, fallback (50 per cycle), transfer slot, new modules, 58 commands, status with everything unverified stated as such. Consent version 3 (owner decision, Gate 3): update the AGENTS.md invariant line and current status, `docs/sync.md` "Consent and switch" (version 3, the new sentence, a version 2 row reads as no consent, no database reset for a version 2 database) and the version mention in `docs/architecture.md`; mark OQ-12 resolved in the slice spec. `CLAUDE.md` is excluded unless the owner personally approves it (see §6).

**Test to write first** (TDD):
```
- New docs-policy assertions (red first): sync.md names both exceptions, "source fallback" and the transfer slot; architecture.md names remote_shelf, remote_transfer, shelf.ts, cloud-download; sync.md says "disclosure version 3" and no longer says a connect carries version 2; no claim of a live or device pass.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] node --test scripts/docs-policy.test.mjs passes

---

### TASK-22 — Owner live-test checklist

**Wave**: 9
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-19, TASK-25
**Spec refs**: FR-36
**Files in scope**: `docs/remote-discovery-live-checklist.md` (new)
**Agent**: tauri-expert
**Tech context**: manual test script

**Description**:
Short checklist on a test folder the owner chooses: add, open on a second device, delete, rename, rewrite, cancel, lost network, folder change, and an existing version 2 connection asking for consent again (disconnect, reconnect, new sentence visible), each with expected result and a note that the user file is never modified. Marked NOT RUN. The developer database note if any migration needs it.

**Test to write first** (TDD):
```
- grep shows the nine cases and the line "Status: not run".
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No credentials, real paths or claims of passing

---

### TASK-23 — Final integration and verification

**Wave**: 10
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-16, TASK-20, TASK-21, TASK-22
**Spec refs**: all FRs and NFRs
**Files in scope**: `fixes only in files already listed above, each logged in §6`
**Agent**: typescript-engineer
**Tech context**: full CI-equivalent run

**Description**:
Run one suite at a time: npm run check; npm test; cargo test --lib --locked; npm run build; npm run test:tooling; npm run check:evidence; npm run test:e2e; npm audit; rustfmt --check on touched Rust files only. A Rust failure needing a fix is handed to rust-engineer by the orchestrator. Prepare the PR text (live check pending, not run; unverified list). No git writes.

**Test to write first** (TDD):
```
- Every command exits 0; report counts per suite.
- Grep: no remaining "nothing calls this yet" in wired modules; command count 58 in lib.rs, config test and DEVELOPMENT.md.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Known flaky tests rerun alone before being called failures
- [ ] PR text links the checklist and states live, WebKit-device and installed checks as not verified

---

### TASK-24 — Native: disclosure version 3

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-14
**Spec refs**: owner decision Gate 3 (2026-12-20); NFR-10; OQ-12
**Files in scope**: `src-tauri/src/sync_provider.rs`, `src-tauri/src/lib.rs` (the two test disclosure literals only)
**Agent**: rust-engineer
**Tech context**: consent gate, SQLite CHECK compatibility

**Description**:
Set `DISCLOSURE_VERSION = 3`; the five categories and their order are unchanged. Update its doc comment. No schema change and no migration: since version 2 the column is `CHECK (consent_version IS NULL OR consent_version >= 1)`, so a version 2 database stores 3 after a reconnect and needs no reset; its old row reads as no consent through `stored_consent`. A database created by a version 1 build keeps `= 1` and must still be deleted, as already documented. Every remote path already goes through `stored_consent` (`approved_scope`, transport dispatch, foreground admission); add no second check. `sync_http.rs` and `sync_foreground.rs` use the constant and need no edit.

**Test to write first** (TDD):
```
- Connect with disclosureVersion 2 and the five categories -> invalid-request, no row, 0 provider requests, 0 credential writes; 4 -> same; 3 -> consent recorded.
- Stored active verified row with consent_version 2 -> stored_consent None; no foreground candidate; acquire refused unapproved; approved_scope and both transport dispatches -> unapproved with 0 requests; last success hidden.
- That same database (current schema) after disconnect and a version 3 connect -> stored, no constraint error.
- Update existing version literals in the rejection table, legacy CHECK test and lib.rs tests.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No migration or SQL file changed
- [ ] `cargo test --lib --locked` run at wave close

---

### TASK-25 — Disclosure version 3 in TypeScript, settings panel and e2e mocks

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-05, TASK-14
**Spec refs**: owner decision Gate 3 (2026-12-20); FR-34; NFR-10, NFR-11
**Files in scope**: `src/lib/sync/provider-session.ts`, `src/lib/sync/provider-session.test.ts`, `src/SyncSettings.svelte`, `src/lib/strings.ts`, `src/lib/strings.test.ts`, `docs/canon/ui-design-bible.md` (§10), `e2e/sync-settings.spec.ts`, `e2e/foreground-sync.spec.ts`, `e2e/foreground-projection.spec.ts`, `e2e/materialization-lifecycle.spec.ts`, `e2e/library-grid.spec.ts`
**Agent**: ui-designer
**Tech context**: typed IPC contract (api-contract-discipline), Svelte 5 disclosure copy

**Description**:
`DISCLOSURE_VERSION = 3`, same tuple. Add to `strings.ts` and bible §10: "If a book file you put in the folder disappears, a device that has the book uploads its own copy." / "Se il file di un libro che hai messo nella cartella scompare, un dispositivo che ha il libro carica la propria copia." Show the English sentence in `SyncSettings.svelte` in both the connect disclosure and the switch confirmation, as its own paragraph (`data-disclosure-reupload`, no `data-disclosure-category`, so the category list stays five). Asking again uses the existing path: a version 2 row arrives as no consent, the status shows the existing `consent-missing` sentence (disconnect and reconnect) and the reconnect form shows the new disclosure; add no new flow. Move every e2e mock and expectation to version 3.

**Test to write first** (TDD):
```
- decodeDisclosure: version 2 with the five categories -> rejected; version 3 -> accepted; short, reordered, extra tuples at 3 -> rejected.
- Both strings exist in en and it.
- e2e: connect form and switch confirmation show the sentence; recorded consent has disclosureVersion 3; a mock settings snapshot without consent for a connected provider shows "consent-missing", sends no acquire or provider command, and after disconnect the form shows the sentence; 360 px no clipping.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `rg "disclosureVersion: 2" e2e src` finds only deliberate rejection cases
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. No task runs git writes; the orchestrator owns commits after the user asks.
8. Each wave closes with sequential `npm run check`, `npm test` and, if Rust changed, `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`.
9. Every new native command follows the CLAUDE.md checklist (TASK-14).
10. Nothing may be described as verified on a device, installed build or live provider.

---

## 6. Plan Changes
- 2026-12-20 | TASK-23 | fix | comment-only: stale "nothing calls this yet" / "still uploads its own copy" notes in discovered-download.ts, remote_discovery_commands.rs, remote_read_commands.rs, remote_link.rs (remote-library.ts had none); remote_link.rs was not in an earlier task's file list
- 2026-12-20 | TASK-23 | fix | bible 6.6 cloud disc edge amended to page.ink-muted (NFR-08); DEVELOPMENT.md records the ui-designer audit; rustfmt applied to one branch-written hunk in sync_http.rs
- 2026-12-20 | TASK-23 | observation | cargo test warnings (unused `active` in sync_provider.rs, two unused `mut`, two dead functions in sync_verify.rs) predate this branch; not changed
- 2026-12-20 | TASK-19 | fix done | e2e tests moved to the card flow (FR-23); EC-24 title-read transfer now cancelled by its own id
- 2026-12-20 | TASK-19 | observation | the RemoteCatalog download/redownload path is now unreachable from the UI (not removed); Banner sits in the sync panel
- 2026-12-20 | TASK-10/17 | fix done | removals are honoured while capture is pending (refines EC-38; TASK-21 to amend the spec); residual: card may show until the next good journal read if the first read after a removal fails (accepted, to report)
- 2026-12-20 | TASK-17 | canon | bible 6.6 cloud disc edge is below 3:1; NFR-08 wins, ink-muted used; TASK-20/21 to amend the bible
- 2026-12-20 | TASK-07/09 | fix done | both defects fixed; publications.ts holds one 50-copy allowance per synchronization shared with the fallback
- 2026-12-20 | TASK-25 | deviation | disclosure sentence asserted in the switch confirmation (disconnect keeps the provider row)
- 2026-12-20 | TASK-07/09 | fix | (a) cloud download of a minima copy must record the object confirmation; (b) EC-32's 50-upload bound must also hold in the publication policy (holder-first sync). Fix touches publications.ts, cloud-download.ts, native-coordinator.ts and their tests plus the integration test
- 2026-12-20 | TASK-16 | observation | a moved or renamed source file is treated as gone (holder uploads a copy; a second found card elsewhere), as spec §7 says
- 2026-12-20 | TASK-09 | deviation | openDiscovered takes (session, file, flow, expected, options), beyond spec §5.1, so listed downloads have progress and cancel; TASK-15 must pass options and expected through
- 2026-12-20 | TASK-12 | deviation | journal_v2_fixture.json and materialization_store.rs test added; configured_scope does not check consent (local read only) - TASK-24 to confirm no remote request is authorized by v2
- 2026-12-20 | TASK-06 | deviation | also touched sync_http.rs beyond the sink and remote_discovery_commands.rs; accepted (cargo 787 pass)
- 2026-12-20 | TASK-10 | deviation | a book present on this device is always shown, even with only tombstone heads (spec §4.3 row 12 narrowed to journal-only and found cards; spec to be amended by TASK-21); a journal read failure keeps local books
- 2026-12-20 | TASK-02 | fix | resume-review.test.ts fixture adjusted so its conflict stays real

- 2026-12-20 | all | note | Agent roster restricted by the orchestrator to rust-engineer, typescript-engineer, tauri-expert, ui-designer; TASK-21 and TASK-22 (documentation) go to tauri-expert, no writer being permitted.
- 2026-12-20 | TASK-21 | excluded | Spec §5.4 also lists CLAUDE.md (the "unwired, no caller yet" line and composition order). Agent instructions files are changed only on the owner's own approval; ask before adding it.
- 2026-12-20 | TASK-05,17-20 | risk | ui-designer has no Read tool: it reads text through Bash and may be unable to view the PNG mockups; the orchestrator should compare screenshots with docs/references/mockups/ itself.
- 2026-12-20 | TASK-14 | note | Commands are unregistered until wave 4; dead-code warnings in waves 1-3 are expected.
- 2026-12-20 | TASK-24, TASK-25 | added | Owner decision at Gate 3: disclosure version 3 (same five categories, one added sentence); supersedes the consent v2 assumption OQ-12. Inserted as wave 5, later waves renumbered 6-10. TASK-01 to TASK-05 unchanged.
- 2026-12-20 | TASK-17, TASK-21, TASK-22 | changed | Depend on the consent tasks; TASK-21 and TASK-22 cover version 3. No database reset for databases created by a version 2 build.
