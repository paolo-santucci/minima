> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Library UI slice 2: progress and finished marks

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_plan: null
parent_milestone: null
```

**Date**: 2026-12-19
**Author**: sp-planner
**Status**: archived
**Archived-date**: 2026-12-20
**Spec ref**: `docs/specs/sp-20261219-library-progress-marks-spec.md`

---

## 1. Context

Covers gain progress and finished marks, the interim book menu gains `Mark as finished / unfinished` and `Clear highlights and notes`, and finished and fraction travel through the journal. See the spec; assessment in `docs/specs/sp-20261219-library-progress-marks-assessment/`. The boundaries that silently drop new reading-state fields are fixed first (Wave 1). No help-update wave: the spec has no §6.3. Branch: `feature/library-progress`. All tasks share one working tree.

> ⚠️ Spec gaps (planned with [ASSUMED] choices, see §6): OQ-17 (nullable `expected` for a never-opened book), OQ-18 (actual outbox trigger behaviour), OQ-19 (swipe thresholds; fixed-layout spread index), OQ-02 (bible menu rows), OQ-04 (dialog copy), OQ-13 (disclosure unchanged).

---

## 2. Dependency Graph

```mermaid
graph TD
    T1["TASK-01"]
    T2["TASK-02"]
    T3["TASK-03"]
    T4["TASK-04"]
    T5["TASK-05"]
    T6["TASK-06"]
    T7["TASK-07"]
    T8["TASK-08"]
    T9["TASK-09"]
    T10["TASK-10"]
    T11["TASK-11"]
    T12["TASK-12"]
    T13["TASK-13"]
    T14["TASK-14"]
    T15["TASK-15"]
    T16["TASK-16"]
    T17["TASK-17"]
    T18["TASK-18"]
    T1 --> T6
    T2 --> T7
    T3 --> T7
    T3 --> T8
    T7 --> T9
    T8 --> T9
    T1 --> T10
    T6 --> T10
    T9 --> T10
    T2 --> T11
    T3 --> T11
    T8 --> T11
    T9 --> T11
    T5 --> T12
    T6 --> T12
    T11 --> T12
    T4 --> T13
    T12 --> T13
    T10 --> T14
    T13 --> T14
    T14 --> T15
    T14 --> T16
    T15 --> T17
    T16 --> T17
    T17 --> T18
```

---

## 3. Execution Waves

### Wave 1 — Tech debt (field-dropping boundaries) and independent foundations

TASK-01 is the only Rust task. No `npm run check`, `npm test`, `npm run build` or Playwright inside a task; the orchestrator runs `npm run check` and `npm test` once at wave end.

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Carry `fraction` across the native reading-state boundaries | ✓ | — |
| TASK-02 | Carry `fraction` across the TypeScript reading-state boundaries | ✓ | — |
| TASK-03 | Pure marks derivation module `reading-marks.ts` | ✓ | — |
| TASK-04 | Engine `pastEnd`: end-of-book detection (spike first) | ✓ | — |
| TASK-05 | Catalog strings, English and Italian with plurals | ✓ | — |

### Wave 2 — Marks read command, journal writes, action module

TASK-06 is the only Rust task. Scoped Vitest only; orchestrator runs `npm run check` and `npm test` at wave end.

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-06 | Native command `list_reading_marks` and its registration (49 to 50) | ✓ | TASK-01 |
| TASK-07 | Capture publishes `fraction`; `setFinished` with multi-head parents | ✓ | TASK-02, TASK-03 |
| TASK-08 | `book-actions.ts`: `BookActions` and `bookMenuRows` | ✓ | TASK-03 |

### Wave 3 — Clear contract and planner

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-09 | Clear planner and `clearHighlights` in the sync repository, with wire fixture | — | TASK-07, TASK-08 |

### Wave 4 — Clear command and runtime composition

TASK-10 is the only Rust task; TASK-11 is the only task touching the frontend build, so it may run Playwright.

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-10 | Native command `clear_book_highlights` and its registration (50 to 51) | ✓ | TASK-01, TASK-06, TASK-09 |
| TASK-11 | Compose both runtimes: native adapters, preview store v3, `readingMarks` and `bookActions` | ✓ | TASK-02, TASK-03, TASK-08, TASK-09 |

### Wave 5 — Marks on screen

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-12 | Show marks on covers and record the fraction while reading | — | TASK-05, TASK-06, TASK-11 |

### Wave 6 — Finished actions and end of book

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-13 | Menu actions `Mark as finished / unfinished` and mark on turning past the end | — | TASK-04, TASK-12 |

### Wave 7 — Clear highlights and notes

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-14 | `Clear highlights and notes` with confirmation dialog | — | TASK-10, TASK-13 |

### Wave 8 — Extra coverage and documents

TASK-15 is the only Playwright task; TASK-16 touches docs and policy tests only.

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-15 | End-of-book variants and cross-cutting acceptance coverage | ✓ | TASK-14 |
| TASK-16 | Update design and status documents | ✓ | TASK-14 |

### Wave 9 — UI audit

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-17 | UI audit of Paper, Night and E-ink against mockups | — | TASK-15, TASK-16 |

### Wave 10 — Final verification

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-18 | Full verification, suites one at a time | — | TASK-17 |

---

## 4. Tasks

### TASK-01 — Carry `fraction` across the native reading-state boundaries

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-06, FR-16, FR-24, NFR-03 (C1, C2; EC-04, EC-32)
**Files in scope**:
- src-tauri/src/reading_store.rs
- src-tauri/src/materialization_store.rs (StateView, parse_state_value, reading_states_match, run_adoption, their tests)
- src-tauri/src/sync_store.rs (apply_highlights and its tests)
**Agent**: rust-engineer
**Tech context**: Rust, serde, rusqlite, guarded transactions

**Description**:
Tech debt, first. `ReadingState.fraction: Option<f64>` (serde default, skipped when None, pre-slice payload bytes identical). Lenient decode, strict encode (spec §4.1, §5.1). State comparison, adoption and the highlight guard include it. `finished` stays unprojected. No new module or command.

**Test to write first** (TDD):
```
fraction 0, 0.123, 1 round-trip; no fraction encodes byte-equal to a pre-slice fixture; writes of -0.001, 1.001, NaN, inf, 0.1234 return invalid-request; stored "x", null, 2, {} read as absent with cfi, pace, highlights intact; states differing only in fraction do not match; adoption takes the operation's fraction, or removes it when the operation has none; apply_highlights rejects a next state that changes or drops fraction and writes nothing.
```

**Verify with**: `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked reading_store::` then `... materialization_store::` and `... sync_store::` (run one after another)

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] The existing "finished changes no local row" test is unchanged and passes

---

### TASK-02 — Carry `fraction` across the TypeScript reading-state boundaries

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-06, FR-09, FR-16, FR-18, NFR-03 (C1; I2, I3)
**Files in scope**:
- src/lib/model.ts
- src/lib/sync/materialization-contract.ts + .test.ts
- src/lib/sync/resume-review.ts + .test.ts
- src/lib/sync/foreground-projection.ts + .test.ts
- src/lib/native-state.ts + .test.ts
- src/lib/state-repository.ts + .test.ts (only if it rebuilds state fields)
**Agent**: typescript-engineer
**Tech context**: TypeScript strict, boundary decoding

**Description**:
Tech debt, first. Optional `fraction` on `ReadingState` (never null on the wire), fix the `Location.fraction` doc, decode/compare it, adopted state takes the head's fraction, `projectionCandidates` skips `finished` heads.

**Test to write first** (TDD):
```
fraction 0.4 survives decode and encode; states differing only in fraction are unequal; "x" or 2 reads as absent; adopting a head with 0.7 gives 0.7 and one with null gives no key; a journal whose only new heads are `finished` yields no candidate.
```

**Verify with**: `npx vitest run src/lib/sync/materialization-contract.test.ts src/lib/sync/resume-review.test.ts src/lib/sync/foreground-projection.test.ts src/lib/native-state.test.ts src/lib/state-repository.test.ts`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-03 — Pure marks derivation module `reading-marks.ts`

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-01, FR-02, FR-03, FR-07, FR-08, FR-09, FR-15, FR-19, NFR-03
**Files in scope**:
- src/lib/reading-marks.ts (new)
- src/lib/reading-marks.test.ts (new)
**Agent**: typescript-engineer
**Tech context**: Pure domain TypeScript over the journal types

**Description**:
Exactly the §5.1 contract: `storedFraction`, `finishedOf`, `journalMarks`, `deriveBookMarks`, `spokenPercent` and the exported types. No Svelte, Tauri or storage imports.

**Test to write first** (TDD):
```
storedFraction: 0.123456→0.123, -1→0, 7→1, NaN/inf/undefined→undefined. spokenPercent: 0.001, 0.004, 0.42, 0.999, 1→1, 1, 42, 99, 99. One non-null finished head among several→finished in either order; lone or all-parent tombstone→not finished. Newest Date.parse(readAt) wins across offsets, ties by operation id, newest head without fraction→no bar. Local positioned beats remote; not positioned uses remote; 0→none; journal-only finished or highlight head still yields an entry; inputs unmutated; empty→empty map.
```

**Verify with**: `npx vitest run src/lib/reading-marks.test.ts`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-04 — Engine `pastEnd`: end-of-book detection (spike first)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-10, FR-11 (EC-25 to EC-30; spec §5.4.5)
**Files in scope**:
- src/lib/engine.ts
- src/lib/engine.test.ts
- vendor/foliate-js/{paginator,fixed-layout}.js (read only)
**Agent**: mobile-app-builder
**Tech context**: foliate-js renderer, touch gestures, RTL, fixed layout

**Description**:
First settle by reading `vendor/` whether the fixed-layout renderer exposes a spread index; if not, use the §5.4.5 fallback for pre-paginated books only and say so in the report (OQ-19). Then `atBookEnd()`, `pastEnd` in `ReaderEvents`, check in `navigate` before a forward turn, and the swipe listener with named threshold and gesture-inset constants. No change under `vendor/`; no App wiring.

**Test to write first** (TDD):
```
atBookEnd true only on the last page of the last linear section or last spread; false at a middle chapter end and in a non-linear last section; forward navigate there emits pastEnd once, before the turn; backward and goTo never emit; RTL mirrored. Swipe table: emits only for one touch, no selection, horizontal forward past threshold, started at end outside inset; multi-touch, pinch, selection, vertical, short, backward, inset start, scroll and wheel emit nothing.
```

**Verify with**: `npx vitest run src/lib/engine.test.ts`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-05 — Catalog strings, English and Italian with plurals

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-04, FR-12, FR-13, FR-21, FR-22, FR-26, FR-27, FR-28
**Files in scope**:
- src/lib/strings.ts
- src/lib/strings.test.ts
**Agent**: typescript-engineer
**Tech context**: String catalog, plural forms

**Description**:
Every key of the spec §5.1 table (names as listed, adapted to the catalog's naming). App stays English.

**Test to write first** (TDD):
```
every new key has en and it; clear title for (h,n) = (1,0), (1,1), (2,0), (42,7) picks both plural branches independently and omits the notes part at 0; clear.bodyLocal has no "on all your devices" / "su tutti i tuoi dispositivi".
```

**Verify with**: `npx vitest run src/lib/strings.test.ts`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-06 — Native command `list_reading_marks` and its registration (49 to 50)

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-01, FR-02, FR-21, NFR-01, NFR-02, NFR-03
**Files in scope**:
- src-tauri/src/reading_marks.rs (new)
- src-tauri/src/lib.rs
- src-tauri/build.rs
- src-tauri/capabilities/default.json
- src-tauri/permissions/autogenerated/list_reading_marks.toml
- scripts/native-config.test.mjs
- DEVELOPMENT.md (command count only)
**Agent**: tauri-expert
**Tech context**: Tauri 2 IPC, capabilities, read-only SQLite

**Description**:
Contract in spec §5.1: one read transaction over `reading_states` joined to listed books, on the blocking pool, never reading `books.data` or `sync_document`, not holding the library mutex. Follow the CLAUDE.md new-command checklist.

**Test to write first** (TDD):
```
one item per listed book with a state row (positioned, fraction, highlight count); removed books and books without a row absent; empty→[]; malformed payload→neutral item beside healthy ones; no store→runtime-unavailable; failing query→storage-error; no table changes; succeeds with books.data and sync_document unreadable.
```

**Verify with**: `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` and `node --test scripts/native-config.test.mjs scripts/docs-policy.test.mjs`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above

---

### TASK-07 — Capture publishes `fraction`; `setFinished` with multi-head parents

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-02, TASK-03
**Spec refs**: FR-06, FR-12, FR-13, FR-17, FR-18, FR-19, FR-20, NFR-02, NFR-03
**Files in scope**:
- src/lib/sync/persistent.ts
- src/lib/sync/persistent.test.ts
- src/lib/sync/engine.test.ts
**Agent**: typescript-engineer
**Tech context**: Causal journal, revision CAS

**Description**:
Capture adds `fraction` to progress and publishes a null-to-value change (I1), never emits `finished`. `setFinished(bookId, finished, basis, at)` per §5.1 and §4.3 (applied, unchanged, stale; 8 revision retries; v1 rewritten as v2). Adds two-device cycle tests for fraction and finished.

**Test to write first** (TDD):
```
equal cfi and pace: null→0.4 appends one op, 0.4→0.5 and 0.4→0.4 none; changed cfi carries new fraction. setFinished: absent doc creates v2; finish parents every head; repeat→unchanged, no commit; unfinish with differing basis→stale, no commit; matching two-head basis→one tombstone parented on both; one conflict retried, eight throw with nothing written; at journal limit throws before commit. Two devices: concurrent finish/unfinish converge to finished in both orders; finish, finish, unfinish stays unfinished after two cycles; B's cfi, pace and next publication unchanged; a provider failure keeps local ops, next run publishes each once.
```

**Verify with**: `npx vitest run src/lib/sync/persistent.test.ts src/lib/sync/engine.test.ts`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-08 — `book-actions.ts`: `BookActions` and `bookMenuRows`

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-12, FR-13, FR-14, FR-21, FR-24, FR-26, FR-27 (I5/C5)
**Files in scope**:
- src/lib/book-actions.ts (new)
- src/lib/book-actions.test.ts (new)
**Agent**: typescript-engineer
**Tech context**: Ports, lease lifecycle with try/finally

**Description**:
Exactly the §5.1 contract, over injected ports only. Lease acquired and released inside each method; `finishFromReader` takes none. Menu rows no longer depend on the native catalog.

**Test to write first** (TDD):
```
rows table over finished x annotated x lifecycle (null): exactly one finish/unfinish, clear only when annotated, divider only before clear or remove, no evict/remove for null, bible order. Deferred acquire→busy with no writer call; release exactly once after success, stale and throw; stale→changed; throw→storage, not retried, message not in outcome; unchanged→done; planClear with nothing→null.
```

**Verify with**: `npx vitest run src/lib/book-actions.test.ts`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-09 — Clear planner and `clearHighlights` in the sync repository, with wire fixture

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-07, TASK-08
**Spec refs**: FR-21, FR-22, FR-24, FR-25 (EC-14, EC-17 to EC-22; OQ-17, OQ-18)
**Files in scope**:
- src/lib/sync/persistent.ts
- src/lib/sync/persistent.test.ts
- src/lib/sync/engine.test.ts
- src-tauri/src/highlight_clear_fixture.json (new)
**Agent**: typescript-engineer
**Tech context**: Journal tombstones, IPC contract

**Description**:
Define `HighlightClearRequest/Reply` (request per §5.1, `expected: ReadingState | null`, [ASSUMED] for OQ-17) and optional `SyncStorage.clearHighlights`; `planHighlightClear`, `clearHighlights`. Contract is fixed here before the Rust handler (TASK-10).

**Test to write first** (TDD):
```
union by highlight id of local and live journal heads counted once; a note counts only when non-empty, local first else any live head; one tombstone per live key parented on all heads with observed set; other books untouched; never-captured local highlights counted with no tombstone; nothing known→null; v1 merged to v2 first; null state with journal-only highlights plans. The planner output (multi-head, journal-only, note) equals the committed fixture. Two devices: tombstones remove on B and stay; unseen highlight survives; concurrent edit enters annotation review; capture after clear appends nothing for observed tombstones (assert actual trigger behaviour, OQ-18).
```

**Verify with**: `npx vitest run src/lib/sync/persistent.test.ts src/lib/sync/engine.test.ts`; `npm run check` (sole task in wave)

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-10 — Native command `clear_book_highlights` and its registration (50 to 51)

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-01, TASK-06, TASK-09
**Spec refs**: FR-24, FR-25, FR-27, NFR-02, NFR-03
**Files in scope**:
- src-tauri/src/highlight_clear.rs (new)
- src-tauri/src/materialization_store.rs (pub(crate) journal parser only)
- src-tauri/src/lib.rs
- src-tauri/build.rs
- src-tauri/capabilities/default.json
- src-tauri/permissions/autogenerated/clear_book_highlights.toml
- scripts/native-config.test.mjs
- DEVELOPMENT.md (command count only)
**Agent**: rust-engineer
**Tech context**: IMMEDIATE transaction, mutation lease, bounded validation (security boundary)

**Description**:
Contract and rejection list in spec §5.1; reads the fixture of TASK-09 (read only). [ASSUMED, OQ-17] `expected: null` is accepted only when the book has no state row, and writes document and revision only.

**Test to write first** (TDD):
```
applied: payload = expected with highlights [] (all else byte-equal), document stored, revision+1, one coalesced outbox state row; finished and progress ops untouched; journal-only/null-expected case writes no row and stages nothing; fixture accepted. Deferred (stale revision, state differing only in fraction, contention) and every §7.2 rejection (window, lease, bookId, removed book, size, version, ids, extra/missing ops or parents, observed, deviceId) write nothing with a fixed category; a forced failure after the first write rolls back all.
```

**Verify with**: `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` and `node --test scripts/native-config.test.mjs scripts/docs-policy.test.mjs`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above

---

### TASK-11 — Compose both runtimes: native adapters, preview store v3, `readingMarks` and `bookActions`

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-02, TASK-03, TASK-08, TASK-09
**Spec refs**: FR-07, FR-08, FR-16, FR-24, FR-26, FR-27, NFR-02
**Files in scope**:
- src/lib/storage.ts + storage.test.ts
- src/lib/sync/native-repository.ts + .test.ts
- src/lib/native-state.ts + .test.ts
- e2e/preview-marks-storage.spec.ts (new)
**Agent**: typescript-engineer
**Tech context**: IPC adapters, IndexedDB upgrade, composition root

**Description**:
Typed adapters for `clear_book_highlights` and `list_reading_marks` with boundary decoding (written against the §5.1 contract, no dependency on TASK-10 code). `storage.ts` composes `readingMarks` (marks source) and `bookActions` for both runtimes; IndexedDB version 3 adds `marks`. A failed native write never falls back to IndexedDB.

**Test to write first** (TDD):
```
adapters send exactly the contract arguments and reject malformed replies; native marks source merges list_reading_marks with loadObserved; preview writers round-trip finishedAt and null, clear empties highlights and keeps cfi, pace, fraction. Playwright: a seeded version-2 database opens as 3 with books and states unchanged.
```

**Verify with**: `npx vitest run src/lib/storage.test.ts src/lib/sync/native-repository.test.ts src/lib/native-state.test.ts`; `npx playwright test e2e/preview-marks-storage.spec.ts`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-12 — Show marks on covers and record the fraction while reading

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-05, TASK-06, TASK-11
**Spec refs**: FR-01 to FR-09, FR-16, FR-26, NFR-01, NFR-02, NFR-05, NFR-06
**Files in scope**:
- src/BookCard.svelte
- src/LibraryGrid.svelte
- src/SeriesFolder.svelte
- src/Icon.svelte
- src/style.css
- src/App.svelte
- e2e/library-marks.spec.ts (new)
- e2e/*.spec.ts (native mocks: add list_reading_marks, fraction)
**Agent**: ui-designer
**Tech context**: Svelte 5, design tokens, accessible names

**Description**:
Bar, check disc, spoken phrase, 9 px reserve on folder cards; marks map in App with sequence-numbered reload (shelf publish, reader close, sync finished); `reading.fraction = storedFraction(...)` in the relocate handler except while resume fallback is active. No new App logic beyond wiring.
Mandatory before any edit: `docs/canon/ui-design-bible.md` (§6.6, §6.7, §11), `docs/references/README.md` and the pages it points to, `docs/references/mockups/README.md` and the named mockups; name them in the report. Mockups: library-grouped-*, series-folder-* (Paper, Night, E-ink).

**Test to write first** (TDD):
```
0.42→bar 42% and name "42% read"; 0 or none→nothing; finished (fraction 0.8)→disc, no bar, "finished", leading corner also in RTL; folder card none, inside folder each card has its mark; no visible number; held then rejected marks source→all cards render and open, previous map kept, no notice, older reply ignored; saved state carries rounded fraction, unchanged during fallback; title tops differ 0 px; E-ink colours only #000/#FFF, 3:1 in Paper and Night.
```

**Verify with**: `npx playwright test e2e/library-marks.spec.ts e2e/library-grid.spec.ts` then `npm test`, `npm run check`, and finally `npm run test:e2e` (sole frontend task in wave)

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-13 — Menu actions `Mark as finished / unfinished` and mark on turning past the end

**Wave**: 6
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-04, TASK-12
**Spec refs**: FR-10 to FR-15, FR-26, FR-27, NFR-02, NFR-04
**Files in scope**:
- src/BookCard.svelte
- src/LibraryGrid.svelte
- src/SeriesFolder.svelte
- src/App.svelte
- src/style.css
- e2e/book-actions.spec.ts (new)
- e2e/library-grid.spec.ts
- e2e/materialization-lifecycle.spec.ts
**Agent**: ui-designer
**Tech context**: Svelte 5, interim book menu, status toast

**Description**:
Menu rows typed as `BookMenuRow[]` from `bookMenuRows`; every book card has a menu (preview included); actions through `BookActions` with `finishedBasis`; outcome lines in the status region; `pastEnd`→`finishFromReader`. The `clear` row is filtered out until TASK-14. Update the existing specs' expected menu rows and first focus in this task (lines near library-grid 312, 384, 1162, 1173; lifecycle 962).
Mandatory before any edit: `docs/canon/ui-design-bible.md` (§6.6, §6.7, §11), `docs/references/README.md` and the pages it points to, `docs/references/mockups/README.md` and the named mockups; name them in the report. Mockups: book-actions-* (row order and labels only; the full sheet is out of scope).

**Test to write first** (TDD):
```
unfinished card offers Mark as finished→disc, no confirmation, position and highlights unchanged; Mark as unfinished restores the bar; busy lease, rejected write and stale basis each announce the matching line once, marks unchanged, menu closed, cover focused; key, tap and swipe past the last page each show the disc on return; reaching the last page, Contents jump and backward turn do not; repeated turns write once; no reading-view toast; rows 48x48 px and keyboard operable; 0 provider requests.
```

**Verify with**: `npx playwright test e2e/book-actions.spec.ts e2e/library-grid.spec.ts e2e/materialization-lifecycle.spec.ts`; then `npm test`, `npm run check`, `npm run test:e2e`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-14 — `Clear highlights and notes` with confirmation dialog

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-10, TASK-13
**Spec refs**: FR-21 to FR-28, NFR-02, NFR-04, NFR-05
**Files in scope**:
- src/ConfirmDialog.svelte (new)
- src/App.svelte
- src/BookCard.svelte
- src/style.css
- e2e/book-actions.spec.ts
- e2e/library-grid.spec.ts
- e2e/*.spec.ts (native mocks: clear_book_highlights)
**Agent**: ui-designer
**Tech context**: `<dialog>` modal on the Sheet.svelte pattern

**Description**:
Show the `clear` row in `chrome.danger` after the divider; bible §6.7 Dialog; `planClear` then `confirmClear`; preview uses `clear.bodyLocal`. Dialog copy follows the mockups [ASSUMED, OQ-04].
Mandatory before any edit: `docs/canon/ui-design-bible.md` (§6.6, §6.7, §11), `docs/references/README.md` and the pages it points to, `docs/references/mockups/README.md` and the named mockups; name them in the report. Mockups: confirm-clear-* and book-actions-* (Paper, Night, E-ink).

**Test to write first** (TDD):
```
42 highlights/7 notes→title "Clear 42 highlights and 7 notes?" and body naming the book, Cancel focused; 1/0→"Clear 1 highlight?"; no highlights→row absent; journal-only highlights→row present; Cancel and Escape change nothing and focus the cover; Escape inside a folder closes only the dialog; Clear removes counted ones, keeps position, fraction, finished, other books; deferred or rejected→matching line once; title with <img onerror> renders as text; preview persists after reload with no evict/remove rows; E-ink black filled Clear, 1.5 px edges.
```

**Verify with**: `npx playwright test e2e/book-actions.spec.ts e2e/library-grid.spec.ts`; then `npm test`, `npm run check`, `npm run test:e2e`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-15 — End-of-book variants and cross-cutting acceptance coverage

**Wave**: 8
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-14
**Spec refs**: FR-10, FR-11, FR-16, FR-26, NFR-02, NFR-04, NFR-05 (EC-25 to EC-29, EC-36)
**Files in scope**:
- e2e/past-end.spec.ts (new, fixtures built inside it)
- e2e/book-actions.spec.ts
**Agent**: test-writer-fixer
**Tech context**: Playwright Chromium and WebKit, EPUB fixtures

**Description**:
Coverage the UI tasks do not include. Tests only; a product defect is reported to the orchestrator and logged in §6, not fixed here.

**Test to write first** (TDD):
```
RTL forward marks, backward does not; scrolled layout keys mark, touch scroll and wheel do not; fixed-layout last spread forward marks, jump does not; non-linear last section does not; multi-touch, selection, vertical and inset swipes do not; preview mark, unmark, clear and reload persist with 0 network requests in all three appearances.
```

**Verify with**: `npx playwright test e2e/past-end.spec.ts e2e/book-actions.spec.ts`

**Acceptance criteria**:
- [x] TDD exception: these are acceptance tests over finished behaviour; each must be shown to fail when its trigger is removed from the test input.
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-16 — Update design and status documents

**Wave**: 8
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: yes
**Depends on**: TASK-14
**Spec refs**: FR-17, FR-24, FR-28, NFR-07
**Files in scope**:
- docs/sync.md
- docs/architecture.md
- DEVELOPMENT.md
- docs/canon/ui-design-bible.md (§6.6 interim menu rows only, OQ-02)
- scripts/docs-policy.test.mjs
**Agent**: tauri-expert
**Tech context**: Architecture and sync docs; docs-policy tests

**Description**:
Per spec §4.3: finished authored by direct append, clear by guarded append, fraction in progress, two new TypeScript and two native modules, count 51. No claim of device, installed or live-provider passes. No change to AGENTS.md or STATUS.yaml.

**Test to write first** (TDD):
```
add docs-policy assertions for `clear_book_highlights`, `list_reading_marks` and count 51, fail, then edit docs to pass.
```

**Verify with**: `npm run test:tooling`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above

---

### TASK-17 — UI audit of Paper, Night and E-ink against mockups

**Wave**: 9
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-15, TASK-16
**Spec refs**: FR-01, FR-03, FR-22, FR-28, NFR-04, NFR-05, NFR-06
**Files in scope**:
- src/BookCard.svelte
- src/LibraryGrid.svelte
- src/SeriesFolder.svelte
- src/ConfirmDialog.svelte
- src/Icon.svelte
- src/style.css
- src/App.svelte (presentation fixes only)
- e2e/library-marks.spec.ts
- e2e/book-actions.spec.ts
**Agent**: ui-designer
**Tech context**: Visual and accessibility audit

**Description**:
Screenshot the three appearances, compare, fix deviations (bible wins over images), review the [ASSUMED] error copy. If images cannot be opened, report that as not audited; do not claim a pass.
Mandatory before any edit: `docs/canon/ui-design-bible.md` (§6.6, §6.7, §11), `docs/references/README.md` and the pages it points to, `docs/references/mockups/README.md` and the named mockups; name them in the report. Mockups: library-grouped-*, series-folder-*, book-actions-*, confirm-clear-*.

**Test to write first** (TDD):
```
for each deviation found, add a failing assertion (colour, size, offset, order) before the fix; none found→report the comparison table.
```

**Verify with**: `npx playwright test e2e/library-marks.spec.ts e2e/book-actions.spec.ts`; `npm run check`

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-18 — Full verification, suites one at a time

**Wave**: 10
**Status**: archived
**Archived-date**: 2026-12-20
**Parallel**: no
**Depends on**: TASK-17
**Spec refs**: NFR-03, NFR-07
**Files in scope**:
- none (read-only; failures reported to the orchestrator)
**Agent**: test-writer-fixer
**Tech context**: CI-equivalent run

**Description**:
Run sequentially: check, Vitest, build, tooling, evidence, cargo, Playwright on both engines. Report exact results; unrun engines or device/live checks are stated as unverified.

**Test to write first** (TDD):
```
no new test; the gate is every command below exiting 0.
```

**Verify with**: `npm run check`, `npm test`, `npm run build`, `npm run test:tooling`, `npm run check:evidence`, `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`, `npm run test:e2e`

**Acceptance criteria**:
- [x] Verification task: the test-first criteria do not apply.
- [x] No regressions in the scoped tests above
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. No task runs a git write (add, commit, branch, stash, checkout, push). STATUS.yaml is not touched by tasks.
8. Within a wave, run only the task's "Verify with" commands; at most one cargo build and one Playwright run at a time (port 4173 must be free).
9. Format only touched hunks (`cargo fmt --check` is already red on the inherited tree). No change under `vendor/`.
10. A green Playwright run says nothing about Rust; device, installed-package and live-provider behaviour stays unverified.

---

## 6. Plan Changes

- 2026-12-19 | TASK-09, TASK-10 | changed | [ASSUMED] OQ-17: `expected` is `ReadingState | null`; null only without a state row, writing document and revision only
- 2026-12-19 | TASK-09 | changed | [ASSUMED] OQ-18: tests assert the actual state-trigger behaviour
- 2026-12-19 | TASK-16 | added | roster for this run has no technical writer; documents assigned to tauri-expert
- 2026-12-19 | TASK-16 | added | bible §6.6 interim menu rows (OQ-02) flagged for owner review
- 2026-12-19 | TASK-17 | changed | risk: ui-designer may lack a tool to open PNG mockups; if so the audit is reported as not done
