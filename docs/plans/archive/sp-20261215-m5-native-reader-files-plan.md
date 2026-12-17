> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Milestone 5 — Native reader, files and publication isolation

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_plan: docs/plans/lp-20261212-implement-minima-specification-plan.md
parent_milestone: 5
```

**Date**: 2026-12-15
**Author**: sp-planner
**Status**: archived
**Archived-date**: 2026-12-15
**Spec ref**: `docs/specs/sp-20261215-m5-native-reader-files-spec.md`

---

## 1. Context

This plan implements milestone 5 of the MIN-SPEC-001 plan (FR-05, FR-18, FR-19, FR-20, FR-21, FR-27 of the parent spec): typed Markdown export and local import outcomes with a safe-copy fallback, a retained failed save with explicit retry and a saved indicator, a locator fallback that preserves the original saved position, native structural preflight on local import with per-entry declared-size checks, static CSP, capability and sandbox assertions, accessibility fixes, a measurement harness skeleton, and evidence runbooks. Only what is deterministic on Linux (cargo, Vitest, node tests, mocked Playwright) is implemented. Installed iOS, Android and Flatpak runs, device screen-reader walkthroughs, native publication-isolation runs, device measurements and live providers stay open evidence obligations recorded as blocked and are never claimed as passed. Requirement IDs below (FR-01 to FR-29, NFR-01 to NFR-11) are those of the M5 spec; each maps to a parent FR in the spec.

<!-- CANON ABSENT — no docs/canon/ui-design-bible.md found.
      Ask the project owner to establish the UI canon to enable compliance gating. -->

**Spec gaps / notes (not invented, flagged)**:
- ⚠️ Spec gaps: none blocking. OQ-18 (test seam below the native dialog) is resolved inside TASK-02; OQ-20 (reflow tolerance) is fixed in TASK-16 as a proposed value (exact CFI section/index equality plus section fraction delta <= 0.02); OQ-19 (WebKit file-input cancel) limits the WebKit run of TASK-17 to the empty-FileList path.
- Spec section 6.3 (Help Impact) is omitted by the spec (no `help-root`, no help pages), so no help-update wave exists. Spec section 6.2 (Spec Impact) is omitted because `docs/canon/spec/` does not exist.
- No FR is already satisfied without code: FR-27 (architecture note) and FR-28 (runbooks/records) are documentation tasks (TASK-20, TASK-21).
- Contract ordering: the IPC contracts (spec 5.1.1 and 5.1.2) are fixed in the spec before any consumer task; TASK-02 and TASK-05 change the `obsidian_file` error shape and its single consumer and must land in the same commit (spec 5.1.2).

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
    T01["TASK-01"] --> T10["TASK-10"]
    T03["TASK-03"] --> T11["TASK-11"]
    T03["TASK-03"] --> T12["TASK-12"]
    T05["TASK-05"] --> T12["TASK-12"]
    T09["TASK-09"] --> T12["TASK-12"]
    T03["TASK-03"] --> T13["TASK-13"]
    T04["TASK-04"] --> T13["TASK-13"]
    T05["TASK-05"] --> T13["TASK-13"]
    T09["TASK-09"] --> T13["TASK-13"]
    T11["TASK-11"] --> T13["TASK-13"]
    T12["TASK-12"] --> T13["TASK-13"]
    T02["TASK-02"] --> T14["TASK-14"]
    T10["TASK-10"] --> T14["TASK-14"]
    T13["TASK-13"] --> T14["TASK-14"]
    T13["TASK-13"] --> T15["TASK-15"]
    T13["TASK-13"] --> T16["TASK-16"]
    T13["TASK-13"] --> T17["TASK-17"]
    T13["TASK-13"] --> T18["TASK-18"]
    T07["TASK-07"] --> T19["TASK-19"]
    T13["TASK-13"] --> T19["TASK-19"]
    T10["TASK-10"] --> T20["TASK-20"]
    T13["TASK-13"] --> T20["TASK-20"]
    T14["TASK-14"] --> T20["TASK-20"]
    T15["TASK-15"] --> T20["TASK-20"]
    T16["TASK-16"] --> T20["TASK-20"]
    T17["TASK-17"] --> T20["TASK-20"]
    T18["TASK-18"] --> T20["TASK-20"]
    T19["TASK-19"] --> T20["TASK-20"]
    T10["TASK-10"] --> T21["TASK-21"]
    T13["TASK-13"] --> T21["TASK-21"]
    T14["TASK-14"] --> T21["TASK-21"]
    T15["TASK-15"] --> T21["TASK-21"]
    T16["TASK-16"] --> T21["TASK-21"]
    T17["TASK-17"] --> T21["TASK-21"]
    T18["TASK-18"] --> T21["TASK-21"]
    T19["TASK-19"] --> T21["TASK-21"]
    T20["TASK-20"] --> T22["TASK-22"]
    T21["TASK-21"] --> T22["TASK-22"]
```

---

## 3. Execution Waves

### Wave 1 — Foundations: contracts, pure modules, native layers and guard tests (no file overlap)

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Preflight: per-entry declared-size check, bounds and supported-EPUB corpus | ✓ | — |
| TASK-02 | Native note file layer: NoteFileError codes, test seam and file-layer tests | ✓ | — |
| TASK-03 | Reader session: retained failed save, retry, SaveStatus and ReaderSaveFailedError | ✓ | — |
| TASK-04 | Reader resume planning and engine navigated flag | ✓ | — |
| TASK-05 | Export outcomes: typed ExportOutcome, merge conflict codes, readNoteFile, messages | ✓ | — |
| TASK-06 | Static CSP, capability and frame-sandbox assertions | ✓ | — |
| TASK-07 | Measurement record validator (minima-measurement-v1) | ✓ | — |
| TASK-08 | Pace reset lifecycle tests | ✓ | — |
| TASK-09 | Local import use case and typed adapters (TypeScript) | ✓ | — |

### Wave 2 — Native local import, notices UI and cross-cutting guard tests

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-10 | Native local import command with preflight and duplicate detection | ✓ | TASK-01 |
| TASK-11 | Reader notices component and CSS: touch-target token, focus indicators | ✓ | TASK-03 |
| TASK-12 | Cross-cutting guard tests: frontend capability scan and redaction set | ✓ | TASK-03, TASK-05, TASK-09 |

### Wave 3 — App.svelte composition

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-13 | App.svelte composition: notices, outcomes, import, lifecycle and control name | — | TASK-03, TASK-04, TASK-05, TASK-09, TASK-11, TASK-12 |

### Wave 4 — Native mock updates and new e2e specs

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-14 | Native IPC mocks in existing specs for new commands and typed errors | ✓ | TASK-02, TASK-10, TASK-13 |
| TASK-15 | E2E: save failure, retry, book switch and locator fallback | ✓ | TASK-13 |
| TASK-16 | E2E: reflow, page lifecycle and offline resume | ✓ | TASK-13 |
| TASK-17 | E2E: import and export outcomes | ✓ | TASK-13 |
| TASK-18 | E2E: keyboard walkthrough, accessible names, focus and touch-target measurement | ✓ | TASK-13 |
| TASK-19 | E2E: measurement harness run | ✓ | TASK-07, TASK-13 |

### Wave 5 — Documentation and evidence records

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-20 | Architecture and reader/export documentation | ✓ | TASK-10, TASK-13, TASK-14, TASK-15, TASK-16, TASK-17, TASK-18, TASK-19 |
| TASK-21 | Evidence register, M5 runbooks and report | ✓ | TASK-10, TASK-13, TASK-14, TASK-15, TASK-16, TASK-17, TASK-18, TASK-19 |

### Wave 6 — Full verification and report

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-22 | Full verification and report results | — | TASK-20, TASK-21 |

---

## 4. Tasks

### TASK-01 — Preflight: per-entry declared-size check, bounds and supported-EPUB corpus

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-24, FR-25, NFR-04
**Files in scope**: `src-tauri/src/epub_preflight.rs` (production code and its `#[cfg(test)]` module only)
**Agent**: rust-engineer
**Tech context**: Rust zip structural validation, bounded inflation, generated archive fixtures

**Description**:
Every entry (not only `mimetype`) is inflated through a fixed-size buffer and refused as `Rejection::Malformed` when the produced byte count differs from the declared expanded size; inflation stops as soon as the count exceeds the declaration. Add table-driven generated fixtures for each bound (file size, entry count, per-entry size, total expanded size) at limit minus one, limit and limit plus one, plus a supported corpus (EPUB 2, EPUB 3, stored, deflated, Unicode and nested names) and a refusal corpus. Out of scope: any change to the 8 existing tests, `materialization_store.rs`, and local import wiring (TASK-10).

**Test to write first** (TDD):
```
non-mimetype entry declares 10 bytes, inflates to 11 -> Err(Malformed), inflation halted at byte 11
non-mimetype entry declares 10, inflates to 9 -> Err(Malformed)
correct declaration -> Ok
each of the 4 bounds: limit-1 and limit -> Ok; limit+1 -> Err(Limits)
declared 4 GiB entry in a tiny archive -> refused fast, no allocation proportional to the declaration
many small entries whose sum is limit+1 -> Err(Limits) without allocating the total
corpus: EPUB2, EPUB3, stored, deflated, Unicode names, nested dirs -> Ok;
traversal, absolute path, duplicate name, bytes before first record, encrypted flag, DRM encryption.xml,
truncated central directory -> typed Err, 0 panics, each case < 1000 ms
the 8 existing tests pass unchanged
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Each corpus case returns Ok or a typed refusal with 0 panics and completes in < 1000 ms
- [ ] Materialization tests (`materialization_store`) still pass after the tightening

---

### TASK-02 — Native note file layer: NoteFileError codes, test seam and file-layer tests

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-03, FR-04, FR-05, FR-07, NFR-03, NFR-10
**Files in scope**: `src-tauri/src/obsidian_file.rs` only
**Agent**: rust-engineer
**Tech context**: Rust Tauri commands, atomic file replace, selection-token registry, tempdir tests

**Description**:
Commands `choose_obsidian_note` and `write_obsidian_note` return `NoteFileError { code }` (serialized `{ "code": "<kebab>" }`) instead of free-text strings, with the code set of spec section 5.1.2 (unavailable, invalid-selection, denied, too-large, invalid-encoding, changed, expired, io). A token is consumed by the first matching write whether it succeeds or fails. Expose pure path-based functions below the native dialog so `cargo test --lib` can exercise the token registry and write path without a dialog (resolves OQ-18). Payloads never contain a path or an OS message. The mobile cfg branch returns `unavailable`. Out of scope: `lib.rs` (command names are unchanged, so no registration change) and the TypeScript consumer (TASK-05, which must land in the same commit per spec 5.1.2).

**Test to write first** (TDD):
```
temp dir note with frontmatter, user text above/below the managed region, CRLF; write twice -> bytes outside region unchanged, second identical write is a no-op
destination modified after selection -> Err(changed), temp file removed, destination untouched
token reused after a write -> Err(expired), nothing written; token superseded by a newer selection -> Err(expired)
read-only directory -> Err(denied), destination byte-identical
symlink, non-.md, non-regular target -> Err(invalid-selection); content over 8 MiB -> Err(too-large); invalid UTF-8 note -> Err(invalid-encoding)
injected persist failure -> no partial file; serialized payload of every error contains no path and no OS message
create-only target that appears meanwhile -> Err(changed)
mobile cfg branch -> unavailable (compile-gated test or source scan)
the existing create_update_and_refuse_stale_write test still passes
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Error payloads serialize exactly as `{"code":"..."}` for every listed code
- [ ] Temporary files are never left behind on any failure path

---

### TASK-03 — Reader session: retained failed save, retry, SaveStatus and ReaderSaveFailedError

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-10, FR-12, FR-13, NFR-03, NFR-05
**Files in scope**: `src/lib/reader-session.ts`, `src/lib/reader-session.test.ts`
**Agent**: typescript-engineer
**Tech context**: TypeScript async queue, injected ports, discriminated unions

**Description**:
Extend `ReaderSession` per spec 5.1.6: capture sequence numbering in `enqueueState`, retained newest failed snapshot, `saveStatus`, single-listener `onSaveStatus`, `retry()`, and `close()` that drains saves, releases the lease and then rejects with `ReaderSaveFailedError` when the newest capture is not durable. The existing `onError` callback is still invoked once per failure. Lease release stays visible in `close()` (explicit try/finally, AGENTS.md locking rules). Out of scope: `App.svelte` wiring (TASK-13).

**Test to write first** (TDD):
```
port rejects once: onError called once, status failed(storage-error), snapshot retained; retry() -> true, port receives the same snapshot, status saved
3 snapshots saved in order: statuses saving then saved, port order == capture order
3 consecutive failures then retry succeeds: port holds exactly the last captured snapshot, only the newest retained (NFR-05, 3-run loop, fake port, no timers)
older failure then newer success: retry() -> false, status follows newer save
retry() while a save is in flight enqueues behind it, one submission per call; retry() after close() starts -> false
reason mapping: lease code -> lease-rejected, identity code -> identity-mismatch, capability missing -> unavailable, other error whose message contains a path and note text -> storage-error and the status object contains none of that text
close() with retained failure: call log shows lease release after all saves settle, then rejects ReaderSaveFailedError(reason); no failure -> resolves; release failure surfaced only when no save failed; no listener call after close starts
onSaveStatus: second listener replaces first; unsubscribe stops delivery; late settle of closed session A never reaches B's listener
the existing onError-drop expectation is updated to the new retained contract
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `enqueueState` and `onError` signatures are unchanged for existing callers
- [ ] Raw error messages never appear in `SaveStatus`

---

### TASK-04 — Reader resume planning and engine navigated flag

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-14, FR-15, FR-18
**Files in scope**: `src/lib/reader-resume.ts` (new), `src/lib/reader-resume.test.ts` (new), `src/lib/engine.ts`, `src/lib/engine.test.ts`
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript planning module, foliate engine wrapper, LocatorValidator port from sync/materialization-contract

**Description**:
Create `reader-resume.ts` with `planResume`, `startLocator` and `ResumeLocator` (spec 5.1.7); it imports only the `LocatorValidator` type and has no Svelte, Tauri or foliate import. Extend `ReaderEngine` `Location` with `navigated: boolean`, true only for the relocate following `navigate()` or `goTo()`, cleared like `forwardPageTurn`. `FoliateLocatorValidator` is reused unchanged. Out of scope: `App.svelte` composition and validator lifetime (TASK-13).

**Test to write first** (TDD):
```
planResume(validator, bytes, null) -> beginning and the validator is never called
validator valid -> saved(cfi); invalid -> fallback(unresolvable, original kept); unavailable -> fallback(unverifiable); validator throws -> promise rejects (not converted to a fallback)
startLocator: saved -> cfi, every other plan -> null
ResumeLocator with fallback active: storedLocator({cfi:'new', navigated:false}) -> original; first navigated:true -> 'new' and stays on live values afterwards; non-fallback plan always returns the relocate cfi
engine.test.ts (fake foliate view): navigate() and goTo() give navigated:true for the next relocate only; init and setAppearance relocates give false; flag clears after one relocate
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `reader-resume.ts` has no import from Svelte, Tauri or foliate
- [ ] Existing `engine.test.ts` cases pass unchanged

---

### TASK-05 — Export outcomes: typed ExportOutcome, merge conflict codes, readNoteFile, messages

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-01, FR-03, FR-04, FR-05, FR-06, NFR-03, NFR-10
**Files in scope**: `src/lib/obsidian-export.ts`, `src/lib/obsidian-export.test.ts` (new), `src/lib/obsidian-note.ts`, `src/lib/obsidian-note.test.ts`
**Agent**: typescript-engineer
**Tech context**: TypeScript discriminated unions, Tauri invoke adapter, capability detection, deterministic Markdown merge

**Description**:
Implement spec 5.1.3: `ExportOutcome` union, `exportToFile`, `exportSnapshot`, `saveCopy`, `readNoteFile` (8 MiB bound and strict UTF-8 moved out of `App.svelte`) and `exportOutcomeMessage`; map `NoteFileError` codes; add the additive `code` to `mergeNote` conflict results while keeping `reason` text. Desktop-only commands are reached only after the capability probe. Raw errors for code `io` and unknown shapes are sanitized. Out of scope: `App.svelte` call sites (TASK-13) and the Rust side (TASK-02, same commit per spec 5.1.2).

**Test to write first** (TDD):
```
mocked invoke: choose -> null gives cancelled; choose rejects {code:'denied'} gives denied(copy:null); write rejects denied gives denied with merged copy; capability false gives unavailable with copy; new note gives saved(filename), never an empty string
write rejects changed -> refused(changed-since-selection); expired/invalid-selection/too-large/invalid-encoding -> refused with the matching reason; code io and unknown shapes reject with a sanitized Error
unchanged merge -> unchanged and zero write_obsidian_note calls; highlights changed by one item -> saved
mergeNote: edited managed region, foreign minima-begin identity, duplicate markers, unterminated marker -> conflict with matching code and unchanged reason text; text/frontmatter above and below region and CRLF byte-identical across 3 merges with changed highlights; second identical merge is a no-op
readNoteFile: exactly 8 MiB ok; 8 MiB+1 -> refused(too-large); lone 0xC3 byte -> refused(invalid-encoding)
exportOutcomeMessage table over every kind and refusal reason: success true only for saved, unchanged, copy-made; no message contains "Saved" for non-success, a path separator, note text or the marker string
saveCopy(copy) -> copy-made and the source note is never written
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No function returns an empty string as an outcome
- [ ] Messages contain no path, note text or marker string

---

### TASK-06 — Static CSP, capability and frame-sandbox assertions

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-26
**Files in scope**: `scripts/native-config.test.mjs`, `scripts/native-config-checker.mjs` (new, pure checker)
**Agent**: tauri-expert
**Tech context**: Tauri 2 tauri.conf.json CSP, capabilities/default.json, vendored foliate iframe sandbox attributes

**Description**:
Add a pure checker and tests asserting the current state as a regression guard: CSP directive set, `default` capability equal to `core:default` for window `main` only, and the vendored foliate `sandbox` attribute strings (`allow-same-origin allow-scripts`). The checker is also run against weakened fixture copies. The test does not close NFR-02 and does not fix the same-origin frame design gap (OQ-09). Out of scope: changing CSP, capabilities or vendored code.

**Test to write first** (TDD):
```
real tauri.conf.json: CSP directives equal the recorded expected set
capabilities/default.json: permissions == ["core:default"], windows == ["main"]
vendored foliate frame sandbox strings equal the recorded set
checker on fixtures: added unsafe-eval, "*" in connect-src, an extra permission, removed sandbox attribute -> each fails
existing native-config tests unchanged and passing
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Weakening any asserted directive, permission or sandbox attribute fails a test
- [ ] Existing assertions in `native-config.test.mjs` still pass

---

### TASK-07 — Measurement record validator (minima-measurement-v1)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-29, NFR-08
**Files in scope**: `scripts/measurement-record.mjs` (new), `scripts/measurement-record.test.mjs` (new)
**Agent**: typescript-engineer
**Tech context**: Node ESM pure validator, node --test

**Description**:
Export `validateMeasurement(record)` for the schema of spec 5.1.9. It rejects `device !== false`, `proposed !== true`, any environment other than `linux-chromium-playwright` or `linux-webkit-playwright` (in particular one containing installed, device or release), non-finite numbers, missing fields and unknown schema; `peakMemoryBytes: null` is accepted. Out of scope: the Playwright collection spec (TASK-19).

**Test to write first** (TDD):
```
well-formed record -> valid
device:true -> rejected; proposed:false -> rejected
environment "installed-android" / "device-pixel" / "release-linux" -> rejected
importMs NaN or Infinity -> rejected; missing field -> rejected; schema "v2" -> rejected
peakMemoryBytes:null -> accepted
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `node --test scripts/measurement-record.test.mjs` passes
- [ ] Validator contains no environment value that permits an installed or device label

---

### TASK-08 — Pace reset lifecycle tests

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-17
**Files in scope**: `src/lib/reading-pace.test.ts` (and `src/lib/reading-pace.ts` only if a defect is found)
**Agent**: test-writer-fixer
**Tech context**: Vitest fake clock, reading pace sampling

**Description**:
Add deterministic tests that a reset (as triggered by hidden, blur and pagehide) discards the open sample window and that a 10 minute gap between relocates yields no sample and leaves the estimate unchanged. Listener registration for `pagehide` is in TASK-13. Out of scope: `App.svelte`.

**Test to write first** (TDD):
```
fake clock: relocate at t0, reset(), relocate at t0+10min -> no sample recorded, estimate unchanged
reset() then relocate -> new sample window starts
without reset the same 10 min gap would be discarded only by existing invalid-sample rules (control assertion)
no real-time sleeps
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Tests are deterministic with a fake clock and pass 3 consecutive runs
- [ ] Existing pace tests unchanged

---

### TASK-09 — Local import use case and typed adapters (TypeScript)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-08, FR-09, NFR-03, NFR-09
**Files in scope**: `src/lib/publication-import.ts` (new), `src/lib/publication-import.test.ts` (new), `src/lib/native-library.ts`, `src/lib/native-library.test.ts`, `src/lib/library-repository.ts`, `src/lib/library-repository.test.ts`, `src/lib/storage.ts`, `src/lib/storage.test.ts`
**Agent**: typescript-engineer
**Tech context**: TypeScript ports and adapters, Tauri IPC decoding, IndexedDB preview store

**Description**:
Implement spec 5.1.4 and 5.1.5: `importSelection` over injected ports with `destroy()` in a `finally`, `PublicationImportFailure` typed error, `native-library.importLocal` with strict `{status}` decoding, `LibraryService.importLocal` (native delegates; browser preview identity check then save; no native-to-IndexedDB fallback) and `importLocalBook` composition in `storage.ts`. The contract of `import_local_publication` is spec 5.1.1; the Rust side is TASK-10. `save()` migration contract unchanged. Out of scope: `App.svelte` (TASK-13).

**Test to write first** (TDD):
```
importSelection(null) -> cancelled, zero port calls; valid file -> imported, store called once; store duplicate -> duplicate
open rejects -> refused(unreadable-epub); read rejects NotReadableError or NotFoundError -> unavailable(file-unreadable); destroy() called exactly once on success and on every failure path
each PublicationImportFailure code (too-large ... removed) -> refused with the same reason; storage-error rejects with a sanitized Error and store is not retried
native-library.importLocal: {status:'imported'|'duplicate'} accepted; missing status, wrong type, null, string -> rejects storage-error; {code:'malformed'} -> PublicationImportFailure('malformed'); request base64 within bound, 64-hex id
LibraryService.importLocal native: delegates, never touches IndexedDB after a native rejection; browser: duplicate when id exists, else imported plus exactly one saved row; save() unchanged
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No native failure ever reaches IndexedDB
- [ ] Parse handle lifetime stays inside `importSelection`

---

### TASK-10 — Native local import command with preflight and duplicate detection

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-09, NFR-03, NFR-04
**Files in scope**: `src-tauri/src/local_import.rs` (new), `src-tauri/src/library_store.rs`, `src-tauri/src/lib.rs`, and crate files whose callers/tests of `insert_if_missing` must follow its new return type
**Agent**: rust-engineer
**Tech context**: Rust Tauri command, rusqlite immediate transaction, typed error enum, command registration

**Description**:
Implement `import_local_publication` per spec 5.1.1 in its own module (it composes `library_store` and `epub_preflight`; placing it in `library_store` would create a cycle). Check order: size bound, base64 decode, metadata, SHA-256 identity, `validate_epub`, then `LibraryStore::insert_if_missing`, which now returns `InsertOutcome::{Inserted, AlreadyPresent}` inside one immediate transaction. Register the command in `lib.rs` and extend its source-scan test. Legacy `import_publication` keeps its signature and does not run preflight. Out of scope: TypeScript adapters (TASK-09) and e2e mocks (TASK-14).

**Test to write first** (TDD):
```
oversize encoded string -> too-large before decode; bad base64 -> invalid-encoding; bad metadata -> invalid-metadata; wrong SHA-256 -> identity-mismatch
each preflight Rejection -> malformed/protected/unsafe-path/limits/not-epub; declared-size mismatch archive -> malformed with 0 rows
valid EPUB (real temp SQLite) -> {status:"imported"}, 1 book row, 1 content record, no reading-state row; same bytes again -> {status:"duplicate"}, counts unchanged, reading state untouched; evicted content -> imported again; removed identity -> removed
two threads/connections import the same bytes -> exactly one imported, one duplicate
SQLite busy past timeout -> storage-error, no path in payload
insert_if_missing returns Inserted then AlreadyPresent; legacy import_publication unchanged
lib.rs source scan: import_local_publication in generate_handler! and mod local_import declared
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Response shape equals spec 5.1.1 exactly (no extra fields)
- [ ] Any error before the insert leaves 0 rows
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked local_import` passes

---

### TASK-11 — Reader notices component and CSS: touch-target token, focus indicators

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-11, FR-16, FR-20, FR-21, FR-22
**Files in scope**: `src/ReaderNotices.svelte` (new), `src/style.css`
**Agent**: ui-designer
**Tech context**: Svelte 5 props-only component, CSS custom property, focus-visible rules

**Description**:
Create `ReaderNotices.svelte` per spec 5.1.8: save-failure `role="alert"` notice with Retry (shown even when controls are hidden), dismissible fallback `role="status"` notice, and the saved/unsaved line only inside the temporary controls. Props only, no storage or session access. In `style.css` add `--minima-touch-target` (proposed 44px, recorded as not adopted) used as minimum size for reader and library controls, and extend the focus-visible rule to `textarea` and the border-less `.toc`, `.quote`, `.status` buttons. Out of scope: wiring into `App.svelte` (TASK-13).

**Test to write first** (TDD):
```
component test or e2e-ready markup: status failed -> role=alert with Retry button, status saved -> no retry control and saved text only when controlsVisible
resumeFallback true -> role=status notice with dismiss; ondismissFallback fires once on click
stylesheet: --minima-touch-target defined once; every reader/library control min-size references it; textarea, .toc, .quote, .status have a non-zero :focus-visible outline
no new hex colors or spacing values outside existing style.css conventions
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Permanent view adds nothing besides the book, chapter time and a failure notice
- [ ] Notices are reachable by Tab and do not steal focus
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (Canon file is absent at plan time: this criterion is advisory, existing `src/style.css` conventions apply, and the canon-absent notice in section 1 carries forward; see section 6 [ASSUMED].)

---

### TASK-12 — Cross-cutting guard tests: frontend capability scan and redaction set

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-03, TASK-05, TASK-09
**Spec refs**: NFR-03, NFR-10, FR-02
**Files in scope**: `scripts/frontend-capability-scan.test.mjs` (new), `src/lib/redaction.test.ts` (new)
**Agent**: test-writer-fixer
**Tech context**: node --test source scan, Vitest redaction cases

**Description**:
Add a source scan asserting no unconditional `invoke` of `choose_obsidian_note` or `write_obsidian_note` outside the capability-gated paths of `obsidian-export.ts` (and a failing fixture string proving detection). Add a redaction test with at least 8 injected failures (3 export, 3 import, 2 reader save) whose raw messages contain `/home/user/secret.md`, note text and `Authorization: Bearer x`; every surfaced string and console output must be free of them. The scan also runs against `App.svelte` after TASK-13. Out of scope: production code changes (defects are reported to the owning task).

**Test to write first** (TDD):
```
scan: fixture with an unconditional invoke('write_obsidian_note') -> detected; real src/ tree -> no violation
redaction: 8 injected failures -> surfaced messages and console output contain none of "/home/user/secret.md", the note text, "Bearer"
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Scan and redaction tests pass on the current tree
- [ ] A seeded violation makes the scan fail

---

### TASK-13 — App.svelte composition: notices, outcomes, import, lifecycle and control name

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: no
**Depends on**: TASK-03, TASK-04, TASK-05, TASK-09, TASK-11, TASK-12
**Spec refs**: FR-02, FR-08, FR-11, FR-13, FR-14, FR-16, FR-17, FR-20, NFR-09
**Files in scope**: `src/App.svelte`; selector-only edits (old name "Toggle reading controls") in `e2e/reader.spec.ts`, `e2e/materialization-reviews.spec.ts`, `e2e/materialization-lifecycle.spec.ts`, `e2e/foreground-sync.spec.ts`, `e2e/foreground-projection.spec.ts`
**Agent**: ui-designer
**Tech context**: Svelte 5 composition root, session and validator lifetime at call site, file input cancel event, aria

**Description**:
Compose only, with no new retry, recovery or outcome state machine inside `App.svelte`: subscribe to `SaveStatus` per session and remove the listener in `stopReader` before the lease is released (callbacks stay guarded by `readerSession === session`); create the `FoliateLocatorValidator`, call `planResume` and destroy it in a `finally`; start the engine from `startLocator(plan)`; store the locator through `ResumeLocator`; render `ReaderNotices`; route import through `importLocalBook`/`importSelection` (including the `cancel` event on the file input) and export through the new outcomes and `exportOutcomeMessage`; add a `pagehide` listener (add and remove) next to `visibilitychange` and `blur`; remove the mismatched `aria-label` from the chapter-time button and add `aria-expanded`. Update the old control name selector in the five listed specs to match the visible text. Out of scope: new e2e coverage (wave 4) and native mock additions (TASK-14).

**Test to write first** (TDD):
```
npm run check and npm test stay green
frontend scan (TASK-12) still passes against App.svelte
diff scan: App.svelte gains no retry, recovery or outcome state machine (logic lives in reader-session, reader-resume, publication-import, obsidian-export)
in the five specs the chapter-time button is located by its visible text and the specs still pass in the mocked e2e run for those files
the chapter-time button accessible name equals its visible text and aria-expanded toggles with controls (asserted in TASK-18)
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `pagehide` listener is added and removed with the other lifecycle listeners
- [ ] Session listener and validator lifetimes are visible at their call sites
- [ ] No stale callback of a previous session can reach a new session
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (Canon file is absent at plan time: this criterion is advisory, existing `src/style.css` conventions apply, and the canon-absent notice in section 1 carries forward; see section 6 [ASSUMED].)

---

### TASK-14 — Native IPC mocks in existing specs for new commands and typed errors

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-02, TASK-10, TASK-13
**Spec refs**: FR-08, FR-09, FR-01
**Files in scope**: `e2e/foreground-sync.spec.ts`, `e2e/foreground-projection.spec.ts`, `e2e/materialization-reviews.spec.ts`, `e2e/materialization-lifecycle.spec.ts`, `e2e/catalog-conflict.spec.ts`, `e2e/sync-settings.spec.ts`
**Agent**: tauri-expert
**Tech context**: Playwright fake window.__TAURI_INTERNALS__, Tauri IPC command shapes

**Description**:
Audit every fake `__TAURI_INTERNALS__` switch and add `import_local_publication` (imported, duplicate, `{code}` error) and typed `NoteFileError` shapes for `choose_obsidian_note` and `write_obsidian_note` wherever a flow can reach them; the default branch must keep throwing on unknown command names. Out of scope: new spec files and `App.svelte`.

**Test to write first** (TDD):
```
each audited fake switch: import_local_publication returns the 5.1.1 shapes; choose/write note return null or {code}
unknown command name still throws in the default branch (regression test or assertion in each spec)
npx playwright test for the listed specs (chromium) passes
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No fake accepts a legacy string error shape for obsidian commands
- [ ] Existing scenarios in the listed specs are unchanged

---

### TASK-15 — E2E: save failure, retry, book switch and locator fallback

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-13
**Spec refs**: FR-10, FR-11, FR-12, FR-13, FR-14, FR-15, FR-16, NFR-05
**Files in scope**: `e2e/reader-files.spec.ts` (new)
**Agent**: ui-designer
**Tech context**: Playwright with mocked native save commands, role=alert and role=status assertions

**Description**:
Cover spec 7.2 rows: save failure notice with Retry visible with controls hidden, retry success and saved line inside controls, three failures then retry persists the final captured position, close with retained failure reports once and releases after saves, book A failing save while book B opens (B shows nothing from A and carries B ids only), out-of-range CFI fallback (starts at beginning, dismissible notice, stored CFI still original until one page turn), and a resolvable CFI whose `engine.start` is forced to reject following the existing error path without fallback.

**Test to write first** (TDD):
```
failing save then page turn: role=alert with Retry visible; Retry succeeds -> alert removed, saved line inside controls
3 failures then retry: last save payload == final captured position
A failing save settles after B shown: B has no unsaved indicator, no error text, B save commands carry B id only
stored cfi out of range: opens at start, dismissible role=status notice, stored state read back == original; after one page turn stored cfi == new position
valid cfi + forced engine.start rejection -> existing error path, no fallback notice
reader at rest with failed save: DOM additions beyond book and chapter time == the alert only
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Specs pass in Chromium and WebKit
- [ ] No real-time sleeps used for synchronization (NFR-02)

---

### TASK-16 — E2E: reflow, page lifecycle and offline resume

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-13
**Spec refs**: FR-17, FR-18, FR-19, NFR-11
**Files in scope**: `e2e/reader-lifecycle.spec.ts` (new)
**Agent**: ui-designer
**Tech context**: Playwright fake clock, route blocking, viewport resize, visibilitychange/blur/pagehide dispatch

**Description**:
Cover mid-chapter position retention after font-size change and viewport resize (tolerance proposed per OQ-20: exact CFI section/index equality plus section fraction delta <= 0.02, recorded as proposed), stored CFI staying original when a fallback is active, hide/blur/pagehide with a fake clock advanced 10 minutes leaving the chapter-time estimate unchanged, and import then reload then reopen with all non-local requests blocked (request log has 0 external entries, no fallback notice from being offline, unresolvable position gives the locator-reason notice only).

**Test to write first** (TDD):
```
font size change and resize: section index equal, fraction delta <= 0.02; with fallback active stored cfi == original
visibilitychange hidden/visible, blur, pagehide + 10 min fake clock: estimate unchanged, next relocate starts a new sample
route blocks all non-local requests; import, reload, reopen restores position; request log 0 external entries
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Chromium and WebKit pass
- [ ] Tolerance values are recorded as proposed, not requirements

---

### TASK-17 — E2E: import and export outcomes

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-13
**Spec refs**: FR-01, FR-02, FR-03, FR-08, FR-09, NFR-03
**Files in scope**: `e2e/files.spec.ts` (new)
**Agent**: ui-designer
**Tech context**: Playwright browser-preview IndexedDB import, mocked native import and export, download spy

**Description**:
Cover browser-preview import (valid, duplicate under another name, text file renamed .epub refused with zero records, cancel via `cancel` event or empty FileList leaving library unchanged and busy false; WebKit may assert only the empty-FileList path per OQ-19), native-mocked import (imported, duplicate, `{code:"malformed"}` with zero rows shown as categorized refusal), and export outcome UI (cancelled shows non-success text and no "Saved", denied offers a copy action producing a download, refused shows reason text without path or note content, saved shows filename, capability false gives download with zero write calls and byte-identical source, two quick exports where only the second token writes).

**Test to write first** (TDD):
```
import: valid -> in library; same bytes new name -> one record; text as .epub -> refused, 0 records; cancel -> unchanged
native mock: imported / duplicate / malformed -> open-book / open-existing / categorized refusal
export: cancelled text has no "Saved"; denied -> copy download == merged content; refused text has no path/note content; capability false -> download, 0 write_obsidian_note calls
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Chromium and WebKit pass (WebKit cancel path per OQ-19)
- [ ] Fake IPC default branch still throws on unknown commands

---

### TASK-18 — E2E: keyboard walkthrough, accessible names, focus and touch-target measurement

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-13
**Spec refs**: FR-20, FR-21, FR-22, FR-23, NFR-06, NFR-07
**Files in scope**: `e2e/accessibility.spec.ts` (new)
**Agent**: ui-designer
**Tech context**: Playwright keyboard-only flow, accessible name computation, computed outline, bounding boxes

**Description**:
Follow the `e2e/sync-settings.spec.ts` accessibility pattern. With Tab, Enter and Escape only reach the import action, open a book, toggle reader controls, open the highlights panel and trigger export; every enumerated interactive element has an accessible name containing its visible text and a non-zero focus indicator (including textarea and border-less list buttons); Escape closes the panel and returns focus to a reachable control. Measure every reader and library control against `--minima-touch-target` and log the value and sizes labelled proposed 44 px, not adopted. Screen-reader walkthroughs are recorded as open, not claimed.

**Test to write first** (TDD):
```
chapter-time button name contains "min left in chapter" and the old name "Toggle reading controls" is absent
enumerated controls: accessible name contains visible text; :focus-visible outline width > 0
Escape with highlights panel open -> panel closes, focus on a reachable control, no pointer used
bounding boxes >= computed --minima-touch-target; log labelled proposed
a fixture element without a focus indicator makes the enumeration fail naming the element
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Chromium and WebKit pass
- [ ] Measurement output is labelled proposed and not adopted
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (Canon file is absent at plan time: this criterion is advisory, existing `src/style.css` conventions apply, and the canon-absent notice in section 1 carries forward; see section 6 [ASSUMED].)

---

### TASK-19 — E2E: measurement harness run

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-07, TASK-13
**Spec refs**: FR-29, NFR-08
**Files in scope**: `e2e/measurement.spec.ts` (new)
**Agent**: ui-designer
**Tech context**: Playwright timing collection, performance.memory where exposed, minima-measurement-v1 output

**Description**:
On a fixture EPUB collect import, open, page-turn (p50, p95), reflow and peak memory, write one record to the Playwright scratch output and validate it with `validateMeasurement`. WebKit records `peakMemoryBytes: null`. Figures are proposed, from a non-device environment.

**Test to write first** (TDD):
```
Chromium run writes a record; validateMeasurement(record) accepts it
WebKit record has peakMemoryBytes null and passes
record carries environment, proposed:true, device:false; a hand-edited device:true copy is rejected
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No record is labelled device or installed
- [ ] No threshold is asserted or adopted

---

### TASK-20 — Architecture and reader/export documentation

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-10, TASK-13, TASK-14, TASK-15, TASK-16, TASK-17, TASK-18, TASK-19
**Spec refs**: FR-27, FR-28
**Files in scope**: `docs/architecture.md`, `docs/obsidian.md`, `docs/reading-core.md`, `docs/development.md` (only if commands change), `scripts/docs-policy.test.mjs`
**Agent**: typescript-engineer
**Tech context**: Documentation wording governed by docs-policy tests; no installed or live claim

**Description**:
Record that publication frames are same-origin blob documents, that script stripping and CSP are defence in depth and native isolation evidence remains open, that the app has no AppManifest gating custom IPC commands, the new typed export and import outcomes and safe-copy fallback, retained failed save with retry, locator fallback preserving the original, and per-entry declared-size refusal. Extend `docs-policy.test.mjs` to assert these notes and to reject an installed or live sentence without negation. Update module descriptions for the new modules (`local_import`, `reader-resume`, `publication-import`, `ReaderNotices`) in the same commit as required by AGENTS.md.

**Test to write first** (TDD):
```
docs-policy: architecture note for same-origin frames and open native isolation evidence present
docs-policy: a sentence pairing installed/live with passed or verified without negation -> test fails
node --test scripts/docs-policy.test.mjs passes
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No sentence claims an installed, device or live pass
- [ ] Module descriptions match the code that landed

---

### TASK-21 — Evidence register, M5 runbooks and report

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: yes
**Depends on**: TASK-10, TASK-13, TASK-14, TASK-15, TASK-16, TASK-17, TASK-18, TASK-19
**Spec refs**: FR-28, NFR-01
**Files in scope**: `docs/evidence/register.json`, `docs/evidence/reports/m5-reader-files.md` (new), `docs/evidence/runbooks/m5-installed-runtime.md` (new), `scripts/check-evidence.test.mjs`
**Agent**: typescript-engineer
**Tech context**: Evidence register schema (check-evidence.mjs), runbook and report wording under docs-policy

**Description**:
Add runbooks for installed iOS, Android and Flatpak scenarios (AC-01 to AC-08, AC-14), device screen-reader walkthroughs, native publication isolation and device measurements, each as an open obligation. Add register records for them with disposition `blocked` and tier `landed-component` or `product-wiring` (supporting only), plus supporting records for the Linux-lane tests. Create the M5 report with a results placeholder that TASK-22 fills. Extend `check-evidence.test.mjs` so an M5 record claiming a pass in tier verified-release or environment installed-native-smoke fails and blocked records pass.

**Test to write first** (TDD):
```
npm run check:evidence exits 0 with the new records
record edited to claim an installed pass without verified-release tier -> check fails
runbook and report wording: node --test scripts/docs-policy.test.mjs passes
0 M5 records with disposition pass in tier verified-release or environment installed-native-smoke
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Every installed or device obligation is recorded as blocked and not claimed
- [ ] Measurement figures are described as proposed, non-device

---

### TASK-22 — Full verification and report results

**Wave**: 6
**Status**: archived
**Archived-date**: 2026-12-15
**Parallel**: no
**Depends on**: TASK-20, TASK-21
**Spec refs**: NFR-01, NFR-02, NFR-09, NFR-11
**Files in scope**: `docs/evidence/reports/m5-reader-files.md` (results section); defect-fix edits only in test files created or modified by TASK-01 to TASK-21, logged in section 6 before they happen
**Agent**: test-writer-fixer
**Tech context**: Verification workflow, flaky-test triage, cyclomatic complexity report

**Description**:
Run the full verification set and record the actual results (and any unavailable tool) in the M5 report: `npm run check`, `npm test`, `npm run build`, `npm run test:tooling`, `npm run check:evidence`, `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`, `npm run test:e2e`. Re-run the new tests three consecutive times to confirm determinism, report per-file cyclomatic complexity for touched files where an analyzer exists (else state it was unavailable), and confirm by diff scan that `App.svelte` gained no retry, recovery or outcome state machine. Pre-existing red items (for example `cargo fmt --check`) are reported, not fixed. Do not report any command as passed unless it completed successfully.

**Test to write first** (TDD):
```
npm run check, npm test, npm run build, npm run test:tooling, npm run check:evidence, cargo test --lib --locked, npm run test:e2e all exit 0
each new test file passes in 3 consecutive runs
report lists each command with its actual result and any not-run item
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] All seven verification commands completed with exit 0 or the failure is recorded with its first cause
- [ ] Report states that installed, device and live-provider evidence remain open and not passed

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. No task, report, register record or document may claim that an installed (iOS, Android, Flatpak), device, screen-reader or live-provider scenario passed; AC-01 to AC-08, AC-14 and gates G2, G3, G5, G6 stay open. Documentation wording must satisfy `scripts/docs-policy.test.mjs`.
8. Thresholds (touch target, performance, reflow tolerance) are recorded as proposed and never adopted without owner approval.
9. Format only touched Rust files (`cargo fmt --check` is already red on the inherited tree); do not claim a command passed unless it completed successfully.
10. TASK-02 and TASK-05 change one IPC error contract and its only consumer: they merge together.
11. `src/App.svelte` receives composition only; retry, recovery and outcome logic stays in its own modules.

---

## 6. Plan Changes

- 2026-12-15 — [UNPLANNED] TASK-23 (ui-designer): TASK-18 found that Escape is ignored while a panel button has focus and that closing a panel does not return focus to the opener (WebKit loses its Tab start point). Fixed in src/App.svelte (+ e2e/accessibility.spec.ts test.fail markers removed). Within FR-27 transient accessible controls; no scope change.

<!-- Append-only log. -->

- 2026-12-15 | all tasks | changed | Agent roster restricted by the orchestrator to rust-engineer, tauri-expert, typescript-engineer, test-writer-fixer, ui-designer (general-purpose not allowed); `.opencode/agents/` was not audited. No task uses general-purpose, so no escalation entry is needed. Documentation tasks (TASK-20, TASK-21) are assigned to typescript-engineer because they own `scripts/*.mjs` policy tests; no technical-writer exists in the permitted roster.
- 2026-12-15 | TASK-11, TASK-13, TASK-18 | added | [ASSUMED] canon-absent at plan time; UI-compliance criterion is advisory, revisit after /ui-canon-bootstrap (spec OQ-17).
- 2026-12-15 | TASK-13 | changed | The aria-label change renames the chapter-time button's accessible name, which five existing e2e specs select by the old text; their selector lines are included in TASK-13 scope so the suite is not left red between waves.
