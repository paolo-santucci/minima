> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Milestone 5 — Native reader, files and publication isolation

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 5
```

**Date**: 2026-12-15
**Authors**: sp-pm · sp-architect · sp-qa
**Approved by**: pending
**Status**: archived
**Archived-date**: 2026-12-15
**Plan ref**: `${docs-root}/plans/sp-20261215-m5-native-reader-files-plan.md`

---

## 1. Context & Problem

### 1.1 Current state

The assessed baseline is `main` at `ca19924` (M4 merged). Parent milestone 5 covers FR-05, FR-18, FR-19, FR-20, FR-21 and FR-27 of the parent spec. The reader, adaptive chapter time, typography persistence, managed Markdown merge, guarded desktop file write and the native EPUB preflight already exist. Code review against HEAD confirmed these gaps:

- **Failed saves are dropped.** `ReaderSession.enqueue` in `src/lib/reader-session.ts` calls `onError` and discards the snapshot; the UI has no saved-versus-displayed state and no retry. `close()` already drains saves before releasing the lease and rethrows the failure.
- **Locator recovery is missing in the reader.** `FoliateLocatorValidator` (`src/lib/engine.ts`) is wired only into materialization; `engine.start` failures in `showBook` go to the generic error path.
- **Export and import have no typed outcomes.** `exportToFile` returns an empty string on cancel, which the UI treats like a normal result; import cancel is only a missing change event; on mobile `choose_obsidian_note` returns an error string because `supports_obsidian_file_export` is desktop-only. `obsidian_file.rs` has one test.
- **Import preflight and bounds are thin.** Only materialization calls `epub_preflight::validate_epub`; the local import path in `App.svelte` opens the file through the engine and stores it. Preflight verifies the declared size of the `mimetype` entry only. No test asserts the CSP, the capability set or the frame sandbox. Vendored foliate frames use sandbox `allow-same-origin allow-scripts`, so script stripping and CSP are defence in depth and cannot by themselves satisfy native isolation.
- **Accessibility gaps.** The chapter-time button has the fixed name "Toggle reading controls", which does not contain its visible text; no minimum touch-target rule exists; some border-less buttons and the textarea lack a visible focus style; only the sync settings have an accessibility test.
- **No measurement harness** exists for import, open, page turn, reflow or memory.

### 1.2 Who is affected

Every reader of the product: a failed save is silent data risk on every page turn, an unresolvable position opens an error instead of a book, and a cancelled or denied export is indistinguishable from success. Maintainers and the owner are affected because installed-runtime gates G2, G3, G5 and G6 cannot be approached without runbooks and a defined evidence boundary.

### 1.3 Scope boundary

**In scope** (deterministic and testable on Linux with cargo, Vitest and mocked Playwright): typed import and export outcomes with a safe-copy fallback; outside-region preservation tests; retained failed save with explicit retry and saved indicator; locator fallback that preserves the original; suspension, reflow and offline-resume tests; transient-control, label-in-name, focus and touch-target-token fixes in Svelte and CSS; native preflight on local import and declared-size checks; bounds and supported-EPUB corpus; static CSP, capability and sandbox assertions; evidence runbooks, not-passed register records and a measurement harness skeleton.

**Out of scope**: installed iOS, Android and Flatpak runs, device screen-reader walkthroughs, native publication-isolation runs on the three runtimes, device measurements and any claim that an acceptance scenario (AC-01 to AC-08, AC-14) or gate (G2, G3, G5, G6) passed. These stay open evidence obligations registered as not passed. Also out of scope: share-intent import and native mobile pickers implementation (needs platform runtimes), a native IPC permission manifest redesign, annotation re-anchoring (parent §3.2), numeric adoption of touch or performance thresholds, and all work of milestones 1 to 4 and 6. Out-of-scope items are listed in §8 with the tag [OUT-OF-SCOPE-FOR-THIS-MILESTONE].

### 1.4 Product vision alignment

`${docs-root}/canon/product-vision.md` is absent from the repository. Alignment was assessed against the parent spec §5.3 and AGENTS.md: local-first, no account, no backend, no telemetry, preserved minimal reading view, fail-closed protected content, no silent overwrite. No conflict was found; the absence is recorded in §8.

---

## 2. Functional Requirements

Each row traces to the parent FR named in its text. Requirements describe observable behaviour on the Linux-testable lane; they never assert installed-platform success.

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | Native and browser Markdown export return one typed outcome from the set saved, unchanged, cancelled, denied, unavailable, refused and copy-made instead of an empty string or a thrown generic error (parent FR-05, FR-21). | Must |
| FR-02 | The export UI shows cancelled, denied, unavailable and refused outcomes as explicit non-success messages and never as success text (parent FR-05). | Must |
| FR-03 | When direct write is unavailable or denied, the user can obtain the merged note as a safe updated copy and the original destination file is left byte-identical (parent FR-05, FR-21). | Must |
| FR-04 | A modified managed region, foreign publication identity, malformed marker, invalid UTF-8 or oversized note is refused with a refused outcome and the destination file stays byte-identical (parent FR-21). | Must |
| FR-05 | Text and frontmatter outside the managed region survive repeated exports byte-for-byte, verified at the note-merge layer and at the native file layer (parent FR-21). | Must |
| FR-06 | Re-exporting unchanged highlights yields the unchanged outcome and performs no write (parent FR-21). | Should |
| FR-07 | The native note write is refused when the destination changed since selection and a selection token is accepted at most once (parent FR-21). | Must |
| FR-08 | Local EPUB import returns a typed outcome from the set imported, duplicate, cancelled, refused and unavailable, and a cancelled import leaves library and reading state unchanged (parent FR-05). | Must |
| FR-09 | Local import passes the bytes through the native structural preflight before they are stored, and a refused archive stores nothing and reports a categorized refusal (parent FR-20). | Must |
| FR-10 | A failed reading-state save is retained by the reader session as the latest unsaved snapshot, and an explicit retry re-submits it in capture order (parent FR-18). | Must |
| FR-11 | The reader shows whether the current position is durably saved or only displayed, and offers a retry control while a failed save is retained (parent FR-18). | Must |
| FR-12 | Closing a reader session with a retained failed save releases the lease only after queued saves settle and reports the failure to the caller (parent FR-18). | Must |
| FR-13 | Save and error callbacks of a previous book session never write to or display state for a newly selected book (parent FR-18). | Must |
| FR-14 | A saved locator that the engine cannot resolve opens the reader at the start of the publication and leaves the reader usable (parent FR-19). | Must |
| FR-15 | The unresolvable saved locator value is kept unmodified in stored state until the user navigates, so the fallback position is not saved over it (parent FR-19). | Must |
| FR-16 | The user is told in the reader that the saved position could not be restored and a fallback position was used (parent FR-19). | Must |
| FR-17 | Page hide, window blur and return to visible reset active pace sampling so that suspended time is never counted as reading time (parent FR-27). | Must |
| FR-18 | A typography change or viewport resize keeps the reader at the same logical position (parent FR-27). | Must |
| FR-19 | Importing a publication and resuming reading work with all network requests blocked and issue no network request (parent FR-27). | Must |
| FR-20 | The permanent reading view contains only the publication and the chapter-time indicator, controls toggle by tap and keyboard, and the chapter-time control name contains its visible text (parent FR-27). | Must |
| FR-21 | Interactive reader and library controls take their minimum size from one touch-target custom property whose proposed value is recorded as not adopted (parent FR-27). | Should |
| FR-22 | Every interactive element in the library, reader controls, highlights and export surfaces shows a visible focus indicator (parent FR-27). | Should |
| FR-23 | A Linux keyboard walkthrough in Chromium and WebKit reaches the library, reader controls, highlights panel and export action by name without a pointer (parent FR-27). | Must |
| FR-24 | Preflight refuses any entry whose declared uncompressed size differs from the bytes actually inflated, not only the mimetype entry (parent FR-20). | Must |
| FR-25 | Defensive tests cover each archive bound (file size, entry count, per-entry size, total expanded size) below, at and above its limit, and accept a corpus of supported EPUB variants (parent FR-20). | Must |
| FR-26 | Static tests assert the application CSP directives, the main-window capability set and the publication frame sandbox attributes so that a change to any of them fails a test (parent FR-20). | Must |
| FR-27 | Architecture documentation records that publication frames are same-origin blob documents and that script stripping and CSP are defence in depth, with native isolation evidence still open (parent FR-20). | Should |
| FR-28 | Runbooks and register records for installed iOS, Android and Flatpak scenarios (AC-01 to AC-08, AC-14, accessibility, measurements) exist with a not-passed disposition and no claim of installed or device success (parent FR-05, FR-18, FR-19, FR-20, FR-21, FR-27). | Must |
| FR-29 | A measurement harness skeleton records import, open, page-turn, reflow and peak-memory fields in a labelled schema as proposed figures from a non-device environment (parent FR-27). | Should |

Priority key — **Must**: blocks acceptance. **Should**: included if it does not jeopardise the deadline. **Could**: deferred unless trivial.

---

## 3. Non-Functional Requirements

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Evidence honesty | No M5 evidence record claims an installed, device or live pass. | 0 M5 register records with disposition pass in tier verified-release or environment installed-native-smoke; `npm run check:evidence` and `npm run test:tooling` exit 0. |
| NFR-02 | Regression | Existing suites stay green and new tests are deterministic. | 0 failures in `npm run check`, `npm test`, `npm run test:tooling`, cargo lib tests and mocked e2e; each new test passes in 3 consecutive runs; 0 real-time sleeps used as synchronization. |
| NFR-03 | Observability | Surfaced export, import and reader errors are categorized and sanitized (parent NFR-11). | 0 occurrences of an absolute path, note text or credential marker in the error strings of the redaction test set (>= 8 cases covering export, import and reader failures). |
| NFR-04 | Robustness | Malformed or over-limit archives are refused without panic (parent NFR-03). | Every corpus case returns Ok or a typed refusal with 0 panics; each case completes in < 1000 ms on the Linux library lane; Linux result is supporting evidence only. |
| NFR-05 | Reliability | No captured reading position is lost after injected save failures (parent NFR-05). | After 3 consecutive injected save failures followed by a successful retry, the persisted state equals the last captured snapshot in 100% of test runs. |
| NFR-06 | Accessibility | Controls in the walkthrough have accessible names containing their visible text and visible focus (parent NFR-06). | 100% of enumerated interactive elements in Chromium and WebKit have an accessible name containing the visible text and a non-zero computed focus indicator; screen-reader walkthroughs recorded as open. |
| NFR-07 | Accessibility | Touch-target size is measured against a proposed, not adopted, minimum (parent NFR-06). | Measured size of each reader and library control recorded in CSS px against a proposed 44 px minimum; the figure is labelled proposed pending owner approval. |
| NFR-08 | Performance | Measurement harness output is labelled by environment and never presented as device evidence (parent NFR-07, NFR-08). | Every harness record contains fields environment, proposed:true and device:false; 0 records labelled device or installed. |
| NFR-09 | Maintainability | New reader retry, locator recovery and export outcome logic live outside `src/App.svelte` (parent NFR-10). | 0 net new retry, recovery or outcome state machines inside `src/App.svelte`; no handwritten file above aggregate cyclomatic complexity 500, or a statement that the analyzer was unavailable. |
| NFR-10 | Portability | Desktop-only export and file capabilities are reached through capability detection (parent NFR-12). | 0 unconditional calls to desktop-only commands in frontend source, asserted by a source scan; the unavailable outcome is produced when the capability probe returns false. |
| NFR-11 | Privacy | Offline resume performs no network access and adds no telemetry (parent NFR-04). | Request log of the offline e2e test contains 0 entries; 0 new dependencies added for tracking or analytics. |

---

## 4. Architecture Overview

<!-- CANON ABSENT — no docs/canon/ui-design-bible.md found.
      Ask the project owner to establish the UI canon to enable compliance gating. -->

UI surfaces in this milestone (`src/App.svelte`, the new `src/ReaderNotices.svelte`, `src/style.css`) are named after the existing Svelte files and CSS classes, because no canon component vocabulary exists. UI states in §6.1 use the feature-local state IDs defined in §5.1 (`SaveStatus/*`, `ResumePlan/*`, `ExportOutcome/*`, `ImportOutcome/*`) instead of canon IDs.

### 4.1 Components involved

Every new job gets its own module (AGENTS.md "Modularity"). `src/App.svelte` only composes: it calls the modules below, routes their typed outcomes to presentation and keeps lease, session and validator lifetimes visible at the call site (NFR-09).

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| `src/lib/reader-session.ts` (`ReaderSession`) | Existing, extended | Owns the reader lease and the serialized save queue. Gains retained-failure bookkeeping, `retry()`, a `SaveStatus` read and subscription, and a close that rejects with `ReaderSaveFailedError` after releasing the lease when the latest captured snapshot is not durable (FR-10, FR-12, FR-13). |
| `src/lib/reader-resume.ts` | **New** | Pure resume planning: turns a saved locator plus a `LocatorValidator` verdict into a `ResumePlan`, and decides which locator is stored while a fallback is active, so the fallback never overwrites the original before user navigation (FR-14, FR-15, FR-16). No Svelte, Tauri or foliate import. |
| `src/lib/engine.ts` (`ReaderEngine`, `FoliateLocatorValidator`) | Existing, extended | `FoliateLocatorValidator` is reused unchanged for the reader. `ReaderEngine`'s relocate `Location` gains `navigated: boolean`, true only for a relocate caused by `navigate()` or `goTo()`, which is the "user navigated" signal FR-15 needs. |
| `src/lib/publication-import.ts` | **New** | Local import use case: file selection result to `ImportOutcome` (imported, duplicate, cancelled, refused, unavailable) over injected ports (open/parse, fingerprint, store). Replaces the inline body of `importFile` in `App.svelte` (FR-08, FR-09). |
| `src/lib/native-library.ts` | Existing, extended | Adds the typed adapter `importLocal()` for the new `import_local_publication` command and decodes its receipt and `PublicationImportError`. The legacy-migration `importIfMissing` path is unchanged. |
| `src/lib/library-repository.ts` (`LibraryService`) | Existing, extended | Adds `importLocal(book)` returning `'imported'` or `'duplicate'`: native through `importLocal`, browser preview through the IndexedDB store with an identity check. `save()` keeps its current contract for migration callers. |
| `src/lib/storage.ts` | Existing, extended | Exports `importLocalBook` (composition of the above). No new fallback: a native failure never reaches IndexedDB. |
| `src/lib/obsidian-export.ts` | Existing, extended | Owns the export outcome contract: `exportToFile`, `exportSnapshot` and the new `saveCopy` return `ExportOutcome` instead of a string or a thrown generic error; maps `NoteFileError` codes; provides `exportOutcomeMessage` for the UI (FR-01, FR-02, FR-03, FR-04, FR-06, NFR-10). |
| `src/lib/obsidian-note.ts` (`mergeNote`) | Existing, contract kept | Remains the single merge and refusal authority. Its `conflict` result gains a reason code and becomes `ExportOutcome` `refused` (FR-04, FR-05). |
| `src/ReaderNotices.svelte` | **New** | Presentation of the transient reader notices: save failure with Retry, the locator-fallback notice, and the saved/unsaved line inside the temporary controls. Props only; no storage or session access (FR-11, FR-16, FR-20). |
| `src/App.svelte` | Existing, slimmed | Composition only: subscribes to `SaveStatus` per session, calls `planResume` with an explicitly created and destroyed validator, renders `ReaderNotices`, maps import and export outcomes to messages. Chapter-time button loses the mismatched `aria-label` and gains `aria-expanded` (FR-20). Adds a `pagehide` listener next to the existing `visibilitychange` and `blur` ones (FR-17). |
| `src/style.css` | Existing, extended | One custom property `--minima-touch-target` (proposed 44px, not adopted) applied as minimum size to reader and library controls; focus-visible rule extended to `textarea` and border-less buttons (`.toc`, `.quote`, `.status`) (FR-21, FR-22). |
| `src-tauri/src/local_import.rs` | **New** | Native command `import_local_publication`: size bound, decode, metadata and identity checks, `epub_preflight::validate_epub`, then `LibraryStore::insert_if_missing`, in that order, returning a typed receipt or `PublicationImportError`. A separate module because it composes `library_store` and `epub_preflight`, and `epub_preflight` already imports from `library_store` (placing the call in `library_store` would create a module cycle) (FR-09). |
| `src-tauri/src/library_store.rs` | Existing, extended | `insert_if_missing` reports `InsertOutcome::{Inserted, AlreadyPresent}` so duplicate detection happens inside the same immediate transaction. `import_publication` (legacy migration) keeps its signature and behaviour. |
| `src-tauri/src/epub_preflight.rs` | Existing, extended | Every entry, not only `mimetype`, is inflated through a fixed-size buffer and refused as `Malformed` when the produced byte count differs from the declared `expanded` size; inflation stops as soon as the count exceeds the declaration (FR-24). Materialization also uses this function, so the change is a strict tightening there too. |
| `src-tauri/src/obsidian_file.rs` | Existing, extended | Commands return `NoteFileError { code }` instead of a free-text `String`; the mobile branch returns `code: "unavailable"`. Adds file-layer tests for outside-region preservation, idempotence, denied, token reuse and atomicity (FR-05, FR-07). |
| `src-tauri/src/lib.rs` | Existing | Registers `import_local_publication`; its source-scan test asserts the registration. |
| `scripts/native-config.test.mjs` | Existing, extended | Static assertions on CSP directives, the `default` capability, and the vendored foliate `sandbox` attribute strings, through a pure checker that is also run against a weakened fixture (FR-26). |
| `scripts/measurement-record.mjs` and `e2e/measurement.spec.ts` | **New** | Measurement harness skeleton: Playwright collects import, open, page-turn, reflow and memory figures; the pure validator enforces the `minima-measurement-v1` schema and the `proposed: true`, `device: false` labels (FR-29, NFR-08). |
| `e2e/reader.spec.ts`, new `e2e/reader-files.spec.ts`, new `e2e/accessibility.spec.ts` | Existing / **New** | Browser-preview coverage of retry, fallback, reflow, offline resume, import and export outcomes, and the keyboard walkthrough. Specs that mock native IPC (`foreground-sync.spec.ts` and any new native-mock spec) add `import_local_publication` and the typed `NoteFileError` shapes to their fake `__TAURI_INTERNALS__`. |
| `docs/architecture.md`, `docs/evidence/register.json`, `docs/evidence/reports/m5-reader-files.md` | Existing / **New** | Same-origin frame and defence-in-depth note (FR-27); M5 runbooks and not-passed records (FR-28, NFR-01). |

### 4.2 Component interactions

**Reader open, locator fallback and save retry** (FR-10 to FR-16):

```mermaid
sequenceDiagram
    participant App as App.svelte
    participant RS as reader-session.ts
    participant Resume as reader-resume.ts
    participant V as FoliateLocatorValidator
    participant Eng as ReaderEngine
    participant Port as storage.ts saveState
    App->>RS: ReaderSession.open(gate, bookId, ports)
    RS-->>App: session (lease held)
    App->>RS: readState(), readBook()
    RS-->>App: ReadingState, bytes
    App->>V: new FoliateLocatorValidator()
    App->>Resume: planResume(V, bytes, state.cfi)
    Resume->>V: resolveLocator(bytes, cfi)
    V-->>Resume: resolved, invalid or unavailable
    Resume-->>App: ResumePlan
    App->>V: destroy() in finally
    alt plan is fallback
        App->>Eng: start(null)
        App->>App: show ResumePlan/fallback notice
    else plan is saved or beginning
        App->>Eng: start(startLocator(plan))
    end
    Eng-->>App: relocate(Location with cfi, navigated)
    App->>Resume: storedLocator(location)
    Resume-->>App: original cfi while fallback active and not navigated
    App->>RS: enqueueState(snapshot, onError)
    RS->>Port: saveState(snapshot, leaseId)
    alt save rejects
        Port-->>RS: error
        RS-->>App: SaveStatus/failed via subscription
        App->>RS: retry() on user action
        RS->>Port: saveState(retained snapshot)
        Port-->>RS: ok
        RS-->>App: SaveStatus/saved
    else save resolves
        RS-->>App: SaveStatus/saved
    end
    App->>RS: close()
    Note over RS,Port: drain queue, release lease, then reject with ReaderSaveFailedError if the newest capture is not durable
```

**Native Markdown export outcomes** (FR-01 to FR-07):

```mermaid
sequenceDiagram
    participant App as App.svelte
    participant OE as obsidian-export.ts
    participant Note as obsidian-note.ts
    participant Cmd as obsidian_file.rs
    App->>OE: exportToFile(book, highlights)
    OE->>Cmd: supports_obsidian_file_export
    alt capability false
        OE-->>App: ExportOutcome/unavailable
    else capability true
        OE->>Cmd: choose_obsidian_note(filename)
        alt dialog closed
            Cmd-->>OE: null
            OE-->>App: ExportOutcome/cancelled
        else read fails
            Cmd-->>OE: NoteFileError code
            OE-->>App: denied without copy, refused, or sanitized rejection for io
        else selection returned
            Cmd-->>OE: token, content, filename
            OE->>Note: mergeNote(book, highlights, content)
            alt conflict
                OE-->>App: ExportOutcome/refused, file untouched
            else unchanged
                OE-->>App: ExportOutcome/unchanged, no write
            else created or updated
                OE->>Cmd: write_obsidian_note(token, merged)
                alt write ok
                    OE-->>App: ExportOutcome/saved
                else denied
                    OE-->>App: ExportOutcome/denied with merged copy
                    App->>OE: saveCopy(copy) on user action
                    OE-->>App: ExportOutcome/copy-made
                else changed or expired
                    OE-->>App: ExportOutcome/refused
                end
            end
        end
    end
```

**Local import** (FR-08, FR-09):

```mermaid
sequenceDiagram
    participant App as App.svelte
    participant PI as publication-import.ts
    participant Eng as engine.ts openPublication
    participant Lib as LibraryService
    participant Cmd as local_import.rs
    participant Pre as epub_preflight.rs
    participant Store as library_store.rs
    App->>PI: importSelection(file or null)
    alt cancel event or no file
        PI-->>App: ImportOutcome/cancelled
    else file selected
        PI->>Eng: openPublication(file) for TS validation and metadata
        PI->>PI: fingerprint(bytes)
        PI->>Lib: importLocal(record)
        Lib->>Cmd: import_local_publication(book, encoded)
        Cmd->>Pre: validate_epub(bytes)
        alt rejection
            Pre-->>Cmd: Rejection
            Cmd-->>PI: PublicationImportError code
            PI-->>App: ImportOutcome/refused with category
        else accepted
            Cmd->>Store: insert_if_missing in immediate transaction
            Store-->>Cmd: Inserted or AlreadyPresent
            Cmd-->>PI: status imported or duplicate
            PI-->>App: ImportOutcome/imported or duplicate
            App->>App: showBook(book)
        end
    end
```

### 4.3 Data flow

1. **Reading position.** The engine reports `Location` with `cfi`, `navigated` and `forwardPageTurn`. `App.svelte` asks the session's `ResumeLocator` (from `reader-resume.ts`) which locator to store: while a fallback is active and `navigated` is false the original saved CFI is written back, otherwise the live CFI is stored and the fallback ends. The whole `ReadingState` snapshot then goes to `ReaderSession.enqueueState`, which numbers it with a capture sequence and serializes it behind the previous save. A failure retains the snapshot only if it is the newest capture; a later successful capture supersedes it. The session publishes `SaveStatus` to one listener per session; `App.svelte` removes the listener in `stopReader` before the lease is released, and its callbacks stay guarded by `readerSession === session`, so a late callback of book A cannot reach book B.
2. **Export.** The highlight snapshot plus the note chosen through the native dialog go through `mergeNote`; only `created` or `updated` content reaches `write_obsidian_note`, which re-reads the destination, compares it with the selection-time content and replaces it atomically through a sibling temporary file. Every path ends in one `ExportOutcome`; only `saved` and `copy-made` produce a user-visible file, and `copy-made` never touches the original destination.
3. **Import.** The selected file goes through TypeScript structural validation and metadata parsing (existing `openPublication`), SHA-256 fingerprinting, base64 over IPC to `import_local_publication`, the native structural preflight, then an insert in one immediate transaction. Nothing is stored before the preflight succeeds. The browser preview stores to IndexedDB after the TypeScript validator only (unchanged; there is no native layer there).
4. **Evidence.** Linux test results feed `docs/evidence/register.json` as supporting records, with disposition `blocked` for every installed or device obligation (FR-28). Measurement records stay in the Playwright output directory and in the M5 report, labelled proposed and non-device.

No data crosses the sync boundary in this milestone: no new journal operation, outbox trigger, provider call or synchronized field.

---

## 5. API / Contracts / Data Model

### 5.1 New or changed API endpoints

There is no HTTP API. The contracts are typed Tauri IPC commands and exported TypeScript module APIs. New TypeScript outcome types are discriminated unions; unexpected failures stay rejected promises with sanitized messages (no path, note text or credential; NFR-03).

#### 5.1.1 IPC `import_local_publication` (new)

```
COMMAND import_local_publication            (src-tauri/src/local_import.rs, registered in lib.rs)
Request:  { book: { id: string (64 hex), title: string, author: string, filename: string (.epub) },
            encoded: string (standard base64, at most ceil(MAX_BOOK_BYTES/3)*4 chars) }
Response: { status: "imported" | "duplicate" }
          imported  = the row or its content was absent and is now present (includes re-installing evicted content)
          duplicate = row and content already present; nothing written; reading state untouched
Errors:   PublicationImportError { code }   (serialized as { "code": "<kebab-case>" })
            "too-large"          encoded length or decoded bytes over MAX_BOOK_BYTES (checked before decoding)
            "invalid-encoding"   base64 decode failure
            "invalid-metadata"   BookMetadata::validate failed
            "identity-mismatch"  SHA-256 of bytes differs from book.id
            "malformed"          Rejection::Malformed (includes declared-size mismatch, FR-24)
            "protected"          Rejection::Protected
            "unsafe-path"        Rejection::UnsafePath
            "limits"             Rejection::Limits
            "not-epub"           Rejection::NotEpub
            "removed"            identity globally removed (existing hidden-access refusal)
            "storage-error"      lock poisoned or SQLite failure
Order:    size bound, decode, metadata, identity, validate_epub, insert (immediate transaction).
          Any error before the insert writes nothing.
```

`import_publication` (legacy migration) is unchanged: same request, `null` response, `String` error, no preflight. Keeping migration rows out of the stricter preflight is deliberate: a legacy IndexedDB row refused by preflight would otherwise make `LibraryService.list()` throw and hide the whole library. Tightening migration is a separate decision (§5.4).

#### 5.1.2 IPC `choose_obsidian_note` and `write_obsidian_note` (changed error type)

```
COMMAND choose_obsidian_note
Request:  { filename: string }                                            (unchanged)
Response: { token: string, content: string | null, filename: string } | null   (null = dialog cancelled, unchanged)
Errors:  ~ NoteFileError { code }                                          (was: free-text String)

COMMAND write_obsidian_note
Request:  { token: string, content: string }                               (unchanged)
Response: null                                                             (unchanged)
Errors:  ~ NoteFileError { code }                                          (was: free-text String)

code:
  "unavailable"        not a desktop build (mobile cfg branch)
  "invalid-selection"  bad suggested filename, non-.md choice, symlink or non-regular file
  "denied"             io::ErrorKind::PermissionDenied or ReadOnlyFilesystem on read, temp create, metadata or persist
  "too-large"          note or content over 8 MiB
  "invalid-encoding"   existing note is not valid UTF-8
  "changed"            destination differs from selection-time content, or the create-only target now exists
  "expired"            token unknown, already consumed or superseded by a newer selection
  "io"                 any other I/O failure (no path and no OS message in the payload)
```

`supports_obsidian_file_export` is unchanged. A token is consumed by the first `write_obsidian_note` that matches it, whether the write succeeds or fails; a second call returns `expired`. The only consumer of the changed error shape is `src/lib/obsidian-export.ts`, updated in the same commit together with the e2e mocks.

#### 5.1.3 `src/lib/obsidian-export.ts` (changed)

```ts
export type ExportRefusal =
  | 'managed-region-edited' | 'foreign-publication' | 'invalid-markers'
  | 'invalid-encoding' | 'too-large' | 'changed-since-selection' | 'invalid-selection';

export interface NoteCopy { readonly filename: string; readonly content: string; }

export type ExportOutcome =
  | { kind: 'saved'; filename: string }
  | { kind: 'unchanged'; filename: string }
  | { kind: 'cancelled' }
  | { kind: 'denied'; copy: NoteCopy | null }       // copy present only when merged content exists
  | { kind: 'unavailable'; copy: NoteCopy | null }
  | { kind: 'refused'; reason: ExportRefusal }
  | { kind: 'copy-made'; filename: string };

/** Native guarded write. Resolves for cancel, denial, unavailability and refusal.
 *  Rejects only for code 'io' and unexpected failures, with a sanitized Error. */
export function exportToFile(book: BookMetadata, highlights: Highlight[]): Promise<ExportOutcome>;

/** Browser or fallback copy: merges with 'existing' (null = new note) and requests a download.
 *  Resolves 'copy-made' or 'refused'; the source of 'existing' is never written. */
export function exportSnapshot(book: BookMetadata, highlights: Highlight[],
  existing?: string | null, filename?: string): Promise<ExportOutcome>;

/** Reads a user-chosen note for the copy path: 8 MiB bound and strict UTF-8.
 *  Resolves the text, or a 'refused' outcome ('too-large' | 'invalid-encoding'). */
export function readNoteFile(file: File): Promise<string | ExportOutcome>;

/** Downloads a copy carried by a 'denied' or 'unavailable' outcome. Returns 'copy-made'. */
export function saveCopy(copy: NoteCopy): ExportOutcome;

/** Fixed user-facing text per outcome; contains no path or note text. */
export function exportOutcomeMessage(outcome: ExportOutcome): { text: string; success: boolean };
```

`mergeNote`'s `conflict` variant gains an additive `code` (`'managed-region-edited' | 'foreign-publication' | 'invalid-markers'`) next to its existing `reason` text, so the mapping never compares strings. The 8 MiB check and strict UTF-8 decode now in `App.svelte` move into `readNoteFile`.

#### 5.1.4 `src/lib/publication-import.ts` (new)

```ts
export type ImportRefusal =
  | 'too-large' | 'invalid-encoding' | 'invalid-metadata' | 'identity-mismatch'
  | 'malformed' | 'protected' | 'unsafe-path' | 'limits' | 'not-epub' | 'removed'
  | 'unreadable-epub';                               // TypeScript validator or parse failure

export type ImportOutcome =
  | { kind: 'imported'; book: BookMetadata }
  | { kind: 'duplicate'; book: BookMetadata }      // existing record; caller opens it, no second record
  | { kind: 'cancelled' }
  | { kind: 'refused'; reason: ImportRefusal }
  | { kind: 'unavailable'; reason: 'file-unreadable' | 'storage-unavailable' };

export interface ImportPorts {
  open(file: File): Promise<{ title: string; author: string; destroy(): void }>; // rejects -> 'unreadable-epub'
  read(file: File): Promise<ArrayBuffer>;            // NotReadableError or NotFoundError -> 'file-unreadable'
  fingerprint(bytes: ArrayBuffer): Promise<string>;
  store(record: BookRecord): Promise<'imported' | 'duplicate'>;   // LibraryService.importLocal
}

/** selection === null is the cancel path (input 'cancel' event or empty FileList).
 *  Rejects only for unexpected failures; native 'storage-error' rejects as a sanitized Error. */
export function importSelection(selection: File | null, ports: ImportPorts): Promise<ImportOutcome>;
```

`destroy()` of the parsed publication is called in a `finally` inside `importSelection`, next to `open`, so the parse lifetime stays in one function.

#### 5.1.5 `src/lib/library-repository.ts` and `src/lib/native-library.ts` (additive)

```ts
interface NativeLibrary { /* existing members */ importLocal(book: BookRecord): Promise<'imported' | 'duplicate'>; }
class LibraryService   { /* existing members */ importLocal(book: BookRecord): Promise<'imported' | 'duplicate'>; }
// Browser preview: 'duplicate' when legacy.ids() contains book.id, else legacy.save(book) then 'imported'.
// native-library.ts decodes { status } strictly; any other shape rejects with 'storage-error'.
// A PublicationImportError is rethrown as PublicationImportFailure { code } (typed Error subclass).
```

#### 5.1.6 `src/lib/reader-session.ts` (extended)

```ts
export type SaveFailureReason = 'storage-error' | 'lease-rejected' | 'identity-mismatch' | 'unavailable';

export type SaveStatus =
  | { kind: 'idle' }                                 // nothing captured yet in this session
  | { kind: 'saving' }                               // newest capture queued or in flight
  | { kind: 'saved' }                                // newest capture durable
  | { kind: 'failed'; reason: SaveFailureReason };   // newest capture rejected and retained

export class ReaderSaveFailedError extends Error { readonly reason: SaveFailureReason; }

class ReaderSession {
  /* existing: open, tryOpen, readState, readBook, enqueue */
  enqueueState(state: ReadingState, onError: (error: unknown) => void): void; // signature unchanged; now numbers and retains
  get saveStatus(): SaveStatus;
  /** One listener; replaces any previous one. Returns an unsubscribe. Never called after close() starts. */
  onSaveStatus(listener: (status: SaveStatus) => void): () => void;
  /** Re-submits the retained snapshot if it is still the newest capture. Returns false when
   *  nothing is retained, a newer capture exists, or the session is closing. */
  retry(): boolean;
  /** Drains, releases the lease, then rejects with ReaderSaveFailedError when the newest capture
   *  is not durable. A lease-release failure is reported only when no save failed (unchanged). */
  close(): Promise<void>;
}
```

Bookkeeping: `captured` (sequence of the newest `enqueueState`), `durable` (highest sequence that saved), `retained` (`seq`, `state`, `reason` of the newest failed capture). Status is `failed` exactly when `retained.seq === captured` and `retained.seq > durable`. `reason` comes from the error's `ContractError` or native sync error code (lease codes give `lease-rejected`); any other error gives `storage-error`; raw messages never reach the status. The existing `onError` callback is still invoked once per failure, so the current error path keeps working.

#### 5.1.7 `src/lib/reader-resume.ts` (new) and `ReaderEngine` location (extended)

```ts
export type ResumePlan =
  | { kind: 'beginning' }                                             // no saved locator
  | { kind: 'saved'; cfi: string }                                    // validator resolved it
  | { kind: 'fallback'; original: string; reason: 'unresolvable' | 'unverifiable' }; // invalid | unavailable

export function planResume(validator: LocatorValidator, bytes: ArrayBuffer, saved: string | null): Promise<ResumePlan>;
export function startLocator(plan: ResumePlan): string | null;        // 'saved' gives its cfi, otherwise null (start)

/** Decides the cfi written to ReadingState for each relocate of one session. */
export class ResumeLocator {
  constructor(plan: ResumePlan);
  get fallbackActive(): boolean;
  storedLocator(location: { cfi: string; navigated: boolean }): string; // original while active and not navigated
}

// engine.ts
export interface Location { /* existing fields, including forwardPageTurn */ navigated: boolean; }   // additive
```

`LocatorValidator` is the existing port in `src/lib/sync/materialization-contract.ts`; `reader-resume.ts` imports only that type. `navigated` is set by `ReaderEngine.navigate()` and `goTo()` and cleared after the next relocate, exactly like `forwardPageTurn` today; relocates from `init`, `setAppearance` reflow or resize carry `navigated: false`. `App.svelte` creates the validator and destroys it in a `finally` around `planResume`, so its lifetime is visible at the call site.

#### 5.1.8 `src/ReaderNotices.svelte` (new, props only)

```ts
props: {
  saveStatus: SaveStatus;
  resumeFallback: boolean;     // true from a 'fallback' plan until dismissed
  controlsVisible: boolean;    // the saved/unsaved line renders only inside the temporary controls
  onretry: () => void;
  ondismissFallback: () => void;
}
```

`SaveStatus/failed` renders a `role="alert"` notice with a Retry button even when controls are hidden: a pending data loss outranks the minimal view, and the notice is transient. `SaveStatus/idle`, `saving` and `saved` render only inside the temporary controls, so the permanent view stays book plus chapter time (FR-20). The fallback notice is a dismissible `role="status"` region.

#### 5.1.9 Measurement record (new, FR-29)

```json
{
  "schema": "minima-measurement-v1",
  "environment": "linux-chromium-playwright",
  "proposed": true,
  "device": false,
  "fixture": { "sha256": "<64 hex>", "bytes": 0 },
  "importMs": 0, "openMs": 0, "reflowMs": 0,
  "pageTurnMs": { "samples": 0, "p50": 0, "p95": 0 },
  "peakMemoryBytes": null,
  "measuredAt": "<ISO-8601>"
}
```

`environment` is one of `linux-chromium-playwright` or `linux-webkit-playwright`. `scripts/measurement-record.mjs` exports `validateMeasurement(record)`; it rejects `device !== false`, `proposed !== true`, any other `environment` (in particular one containing `installed`, `device` or `release`) and any non-finite number. `peakMemoryBytes` is `null` where the engine exposes no memory API (WebKit).

### 5.2 Data model changes

```
SQLite: no schema change, no migration.
Table / Collection: books, reading state, publication content tables       (unchanged)
IndexedDB minima-poc: books, states                                         (unchanged)

TypeScript ReadingState (src/lib/model.ts)                                  (unchanged)
  cfi keeps the original saved locator during a fallback (FR-15); no diagnostic field is added.

Rust LibraryStore::insert_if_missing (crate-internal)
~ return: Result<(), String>  becomes  Result<InsertOutcome, String>        (all callers in crate; tests updated)
+ enum InsertOutcome { Inserted, AlreadyPresent }

Rust obsidian_file commands (IPC error payload)
~ Err(String) becomes Err(NoteFileError { code })                           (breaking for its single consumer, obsidian-export.ts; same commit)

TypeScript ReaderEngine Location
+ navigated: boolean                                                        (additive)

TypeScript MergeResult (obsidian-note.ts)
+ conflict.code                                                             (additive; reason text kept)

Migration: n/a (no persisted shape changes)
Backfill:  no
Downtime:  none
```

### 5.3 Events / Messages (if applicable)

```
Event: SaveStatus change (in-process callback, not a bus)
Payload: SaveStatus (§5.1.6)
Producer: ReaderSession
Consumers: App.svelte (one listener per session)

Ordering: emitted in settle order of the serialized queue, which is capture order.
Idempotency: not required; the consumer renders the latest value. The listener is removed in
             stopReader before session.close(); the session stops emitting once closing starts.

Event: 'cancel' on the EPUB file input (DOM)
Payload: none
Producer: browser file chooser
Consumers: App.svelte, which calls importSelection(null)

Ordering: n/a.
Idempotency: a cancel while busy is ignored, with the same guard as 'change'.
```

The page lifecycle signals `visibilitychange`, `blur` and the new `pagehide` all call the existing `resetPace`; they carry no payload.

### 5.4 Resolved assumptions and design notes

- **OQ-02**: outcome names as in §5.1.3 and §5.1.4; placement in `obsidian-export.ts` (extended) and `publication-import.ts` (new), not in `App.svelte`.
- **OQ-03**: cancel is `importSelection(null)` from the input `cancel` event or an empty `FileList`. A browser that fires neither leaves the library unchanged and shows nothing, which still meets FR-08's "unchanged" clause. WebKit behaviour is established by the e2e run, not assumed.
- **OQ-04 and OQ-05**: confirmed, no schema change; the fallback is the start of the publication (`engine.start(null)`). No nearer-section fallback in M5.
- **OQ-07**: confirmed in code. `BookMetadata::validate_bytes` checks size and SHA-256 only, and only `materialization_store` calls `validate_epub`. Resolution: new `import_local_publication` in its own module; legacy `import_publication` deliberately unchanged, so legacy IndexedDB rows still migrate without native preflight (they were already accepted by the TypeScript validator). Applying preflight to migration needs an owner decision on what happens to refused legacy rows.
- **Validator cost**: `planResume` parses the publication a second time when a saved CFI exists. The harness records `openMs` so the cost is visible; no optimization in M5.
- **Spec Impact**: the trigger fires (typed export and import outcomes, save indicator, locator fallback, stricter preflight), but `docs/canon/spec/` does not exist, so §6.2 is omitted per the orchestrator instruction and no delta is fabricated. Claims to capture at canon bootstrap: export outcome set and safe-copy fallback; import outcome set and native preflight on local import; retained failed save with retry; locator fallback preserving the original; per-entry declared-size refusal.
- **Help Impact**: no `help-root` is declared in `AGENTS.md` and no `docs/help/` exists; `docs/obsidian.md` and `docs/reading-core.md` are developer documents. §6.3 is omitted.

---

## 6. Edge Cases, Spec Impact & Help Impact

### 6.1 Edge Cases

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | **Empty**: library is empty and the user cancels the file chooser. | `ImportOutcome/cancelled`; the empty-library text stays; `busy` returns to false; no message is shown. |
| EC-02 | **Empty**: a book has no saved CFI (first open). | `ResumePlan/beginning`; the validator is not called; no fallback notice. |
| EC-03 | **Empty**: export with zero highlights. | Merge produces a note with an empty managed region; `saved` or `unchanged` as usual; no special case. |
| EC-04 | **Empty**: reader closed before any relocate. | `SaveStatus/idle`; `close()` resolves; lease released. |
| EC-05 | **Error**: the save port rejects once, then the user presses Retry and it succeeds. | `failed`, then `saving`, then `saved`; the persisted state equals the retained snapshot. |
| EC-06 | **Error**: three consecutive save failures, then a successful retry (NFR-05). | Only the newest snapshot is retained; the retry persists exactly the last captured snapshot. |
| EC-07 | **Error**: save rejected because the native lease is no longer valid. | `SaveStatus/failed` with `lease-rejected`; the notice tells the user to reopen the book; close still releases and rejects with `ReaderSaveFailedError`. |
| EC-08 | **Error**: the saved CFI points to a spine index beyond the publication. | Validator `invalid` gives `ResumePlan/fallback` (`unresolvable`); the reader opens at the start; notice shown; stored `cfi` unchanged until navigation. |
| EC-09 | **Error**: the validator returns `unavailable` (parse failure or disposed). | `ResumePlan/fallback` (`unverifiable`); same handling as EC-08. If `openPublication` itself fails, the existing open error path applies. |
| EC-10 | **Error**: the validator resolves the CFI but `engine.start` still rejects. | Existing failure path (`stopReader`, then a sanitized error); no silent fallback, because a resolved locator that cannot render is an engine fault, not a locator one. |
| EC-11 | **Error**: native write denied (read-only directory) after a successful read and merge. | `ExportOutcome/denied` with `copy`; destination byte-identical; "Save a copy" gives `copy-made`. |
| EC-12 | **Error**: reading the chosen note is denied. | `ExportOutcome/denied` with `copy: null`; the message suggests another location or the update-existing copy path. |
| EC-13 | **Error**: the chosen note has an edited managed region, a foreign `minima-begin` identity, malformed or duplicate markers, invalid UTF-8 or more than 8 MiB. | `ExportOutcome/refused` with the matching reason; no write call; file byte-identical. |
| EC-14 | **Error**: on a mobile build `choose_obsidian_note` is reached despite the capability probe. | `NoteFileError` `unavailable` gives `ExportOutcome/unavailable`; the UI offers the copy path. |
| EC-15 | **Error**: an archive whose second entry declares 10 bytes but inflates to 11 (or to 9). | `Rejection::Malformed`; import returns `refused` (`malformed`); zero rows written; for the larger case inflation stops at byte 11. |
| EC-16 | **Error**: an archive exactly at each bound (50 MiB file, 5000 entries, 32 MiB entry, 200 MiB total) and one unit over. | At the bound accepted, over it refused with `limits`; no allocation proportional to a declared size. |
| EC-17 | **Error**: the selected EPUB becomes unreadable between choice and read (file removed, portal grant revoked). | `ImportOutcome/unavailable` (`file-unreadable`); nothing stored. |
| EC-18 | **Error**: the TypeScript validator accepts but the native preflight refuses (native is stricter, for example bytes before the first record). | `refused` with the native category; library unchanged. |
| EC-19 | **Error**: importing an identity that was globally removed. | `refused` (`removed`); no row resurrected. |
| EC-20 | **Error**: native import fails with `storage-error` (SQLite busy past timeout). | `importSelection` rejects with a sanitized error; nothing is written to IndexedDB as a fallback. |
| EC-21 | **Concurrency**: a save of book A is in flight and fails after the user opened book B. | A's listener was removed in `stopReader`; A's `close()` rejection is reported once by the A close path; B's `SaveStatus` and notices are unaffected (FR-13). |
| EC-22 | **Concurrency**: a newer snapshot is captured while an older one is failing. | The older failure is not retained once a newer capture exists; `retry()` returns false; status follows the newer save. |
| EC-23 | **Concurrency**: the user presses Retry while a save is in flight. | `retry()` enqueues behind it; at most one re-submission per press; queue order preserved. |
| EC-24 | **Concurrency**: `close()` is requested while a retry is in flight. | Close waits for the drain, releases the lease, then rejects if the newest capture is still not durable; `retry()` after close starts returns false. |
| EC-25 | **Concurrency**: the note changes on disk between `choose_obsidian_note` and `write_obsidian_note`. | `changed` gives `refused` (`changed-since-selection`); temporary file removed; destination untouched. The residual race after the final comparison is documented, not claimed closed. |
| EC-26 | **Concurrency**: two exports in quick succession (the second selection supersedes the first token). | The first token returns `expired` if used; only the latest selection can write; `exportBusy` prevents overlapping UI calls. |
| EC-27 | **Concurrency**: the same EPUB imported twice concurrently (double activation). | The immediate transaction serializes them; one `imported`, one `duplicate`; one row and one content record. |
| EC-28 | **Concurrency**: materialization targets the book while the reader holds a fallback. | The existing lease and gate defer materialization; the stored CFI is still the original, so a later resume review sees the real saved position. |
| EC-29 | **Lifecycle**: page hidden for 10 minutes mid-page, then visible. | `resetPace` on `visibilitychange`, `pagehide` and `blur`; the next relocate starts a new sample window; the estimate is unchanged by the hidden interval. |
| EC-30 | **Lifecycle**: typography change or resize while a fallback is active. | The relocate has `navigated: false`; the stored `cfi` remains the original; the reader keeps its logical position. |
| EC-31 | **Offline**: all network requests blocked, then reload and reopen. | Import and resume work from local storage; the request log has zero external entries; offline state never triggers a fallback. |
| EC-32 | **UI states (feature-local IDs)**: `SaveStatus/idle`, `SaveStatus/saving`, `SaveStatus/saved`, `SaveStatus/failed`, `ResumePlan/fallback`, each `ExportOutcome/*` and `ImportOutcome/*` message. | Each has a defined rendering; non-success outcomes never render success text (FR-02); focus is not moved automatically to a notice, and its controls are reachable by Tab. <!-- CANON GAP: no canon component or state IDs for transient notices, the save indicator or outcome messages; feature-local IDs are used. --> |

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

<!-- OWNER: sp-qa. Which units need new tests? What behaviour must be covered? -->

- [ ] `ReaderSession.enqueueState` / `saveStatus` (`reader-session.test.ts`) — happy: three snapshots saved in capture order give statuses saving then saved and port receives them in order. Failure: port rejects once, `onError` called exactly once, status `failed` with reason `storage-error`, snapshot retained (FR-10, EC-05).
- [ ] `ReaderSession.retry` — retained failure re-submits the same snapshot once per call and returns true; returns false when nothing is retained, when a newer capture exists (EC-22), after `close()` has started (EC-24). Retry during an in-flight save enqueues behind it, one submission per press (EC-23).
- [ ] `ReaderSession` failure bookkeeping — three consecutive rejections then a resolving retry: port ends holding exactly the last captured snapshot, status `saved`, only the newest snapshot retained (EC-06, NFR-05; repeat in a 3-run loop test with deterministic fake port, no timers).
- [ ] `ReaderSession` reason mapping — a ContractError/native lease code gives `lease-rejected`, identity code gives `identity-mismatch`, capability-missing gives `unavailable`, any other error (including one with a path and note text in its message) gives `storage-error` and the status object contains none of that message (EC-07, NFR-03).
- [ ] `ReaderSession.close` — with a retained failure: lease release is invoked after all queued saves settle (ordering asserted via a call log) and the promise rejects with `ReaderSaveFailedError` carrying the reason; with no failure it resolves; a lease-release failure is surfaced only when no save failed (unchanged contract); no listener call after close starts (FR-12, EC-04, EC-24).
- [ ] `ReaderSession.onSaveStatus` — a second listener replaces the first; unsubscribe stops delivery; a late settle from a closed session A never reaches a listener registered for session B (FR-13, EC-21).
- [ ] `planResume` (`reader-resume.test.ts`) — saved null gives `beginning` and the validator is never called (EC-02); validator `valid` gives `saved`; `invalid` gives `fallback/unresolvable` with original preserved (EC-08); `unavailable` gives `fallback/unverifiable` (EC-09); a validator that throws propagates and is not converted into a fallback. `startLocator` returns the cfi only for `saved`.
- [ ] `ResumeLocator.storedLocator` — while fallback active and `navigated:false` (init, reflow, resize relocate) returns the original string (EC-30); first `navigated:true` returns the new cfi and stays on it afterwards; non-fallback plan always returns the relocate cfi (FR-15).
- [ ] `ReaderEngine` relocate `navigated` flag (`engine.test.ts`, fake foliate view) — `navigate()` and `goTo()` produce `navigated:true` for the next relocate only; `init` and `setAppearance` relocates produce false; flag clears like `forwardPageTurn` (FR-15).
- [ ] `importSelection` (`publication-import.test.ts`, injected ports) — null selection gives `cancelled` with zero port calls (EC-01); valid file gives `imported` and `store` called once; store returning duplicate gives `duplicate` (FR-08); `open` rejecting gives `refused/unreadable-epub`; `read` rejecting NotReadableError/NotFoundError gives `unavailable/file-unreadable` (EC-17); `destroy()` called exactly once on success and on every failure path (finally).
- [ ] `importSelection` error mapping — each `PublicationImportFailure` code (too-large, invalid-encoding, invalid-metadata, identity-mismatch, malformed, protected, unsafe-path, limits, not-epub, removed) maps to `refused` with the same reason (EC-18, EC-19); `storage-error` rejects with a sanitized Error and `store` is not retried (EC-20).
- [ ] `native-library.importLocal` adapter — strict decode: `{status:'imported'}` and `{status:'duplicate'}` accepted; missing status, extra-typed status, null, or string rejects with `storage-error`; `{code:'malformed'}` error payload becomes `PublicationImportFailure` with that code; request carries base64 within the size bound and 64-hex id.
- [ ] `LibraryService.importLocal` — native mode delegates to `native.importLocal` and never touches IndexedDB after a native rejection (EC-20); browser mode returns duplicate when the id exists and imported plus one saved row otherwise; `save()` migration contract unchanged.
- [ ] `exportToFile` / `exportSnapshot` / `saveCopy` (`obsidian-export.test.ts`, mocked invoke) — new note gives `saved` with filename and never an empty string (FR-01); null selection gives `cancelled`; `NoteFileError` codes denied/unavailable give `denied`/`unavailable` carrying the merged `copy` (EC-11, EC-14); denied at read time gives `copy:null` (EC-12); `changed`/`expired`/`invalid-selection`/`too-large`/`invalid-encoding` map to `refused` with the matching reason or `expired` handling; code `io` and unknown shapes reject with a sanitized Error; unchanged merge gives `unchanged` with zero `write_obsidian_note` calls (FR-06).
- [ ] `mergeNote` conflict codes (`obsidian-note.test.ts`) — edited managed region, foreign `minima-begin` identity, duplicate markers, unterminated marker each return `conflict` with the matching `code` and unchanged `reason` text; text and frontmatter above/below the region and CRLF endings are byte-identical across three merges with changed highlights, and a second identical merge is a no-op (FR-04, FR-05, EC-13).
- [ ] `readNoteFile` — 8 MiB exactly accepted, 8 MiB + 1 gives `refused/too-large`; invalid UTF-8 (lone 0xC3) gives `refused/invalid-encoding`; BOM-less valid UTF-8 returns text.
- [ ] `exportOutcomeMessage` — table test over every outcome kind and refusal reason: `success` is true only for saved, unchanged, copy-made; cancelled, denied, unavailable and refused never contain the word "Saved"; no message contains a path separator, note text, or the marker string (FR-02, NFR-03; redaction set of at least 8 cases across export, import and reader errors).
- [ ] Frontend capability scan (`scripts/frontend-capability-scan.test.mjs` or vitest source scan) — no unconditional `invoke('choose_obsidian_note'|'write_obsidian_note')` outside `obsidian-export.ts` capability-gated paths; failing fixture string with an unconditional call is detected (NFR-10).
- [ ] `epub_preflight::validate_epub` declared sizes (Rust) — non-mimetype entry declaring 10 and inflating to 11 gives `Malformed` and inflation stops at byte 11; declaring 10 and inflating to 9 gives `Malformed`; correct declaration accepted; the 8 existing tests untouched and still pass (FR-24, EC-15).
- [ ] `epub_preflight` bounds — file size, entry count, per-entry size and total expanded size each at limit minus one and at limit are accepted, at limit plus one give `Limits`; no allocation proportional to the declared size (assert by a declared 4 GiB entry in a tiny archive refused fast) (FR-25, EC-16, NFR-04).
- [ ] `epub_preflight` corpus — table-driven generated fixtures: EPUB 2, EPUB 3, stored and deflated entries, Unicode entry names, nested directories accepted; traversal, absolute path, duplicate name, bytes before first record, encrypted flag, DRM `encryption.xml`, truncated central directory each return a typed refusal with 0 panics and under 1000 ms per case (FR-25, NFR-04).
- [ ] `local_import::import_local_publication` (Rust) — order of checks asserted by injected-failure fixtures: oversize encoded string gives `too-large` before decode; bad base64 gives `invalid-encoding`; bad metadata gives `invalid-metadata`; wrong SHA-256 gives `identity-mismatch`; each preflight Rejection maps to its code; valid book gives `imported`; second call gives `duplicate` with row count 1; evicted content gives `imported` again; removed identity gives `removed`; any error before insert leaves 0 rows (FR-09, EC-15, EC-19).
- [ ] `LibraryStore::insert_if_missing` (Rust) — returns `Inserted` then `AlreadyPresent`; two threads inserting the same id concurrently give exactly one `Inserted` (EC-27); legacy `import_publication` keeps its signature and does not run preflight.
- [ ] `obsidian_file` file layer (Rust, temp dir, pure functions below the dialog) — outside-region bytes (frontmatter, user text, CRLF) unchanged after write and a second identical write (FR-05); stale destination gives `changed` and the temp file is removed (FR-07, EC-25); consumed token gives `expired` and writes nothing; superseded token gives `expired` (EC-26); read-only directory gives `denied` and destination byte-identical (EC-11); symlink and non-.md and non-regular targets give `invalid-selection`; content over 8 MiB gives `too-large`; invalid UTF-8 note gives `invalid-encoding`; injected persist failure leaves no partial file; payloads contain no path or OS message; mobile cfg branch returns `unavailable` (compile-gated or source scan).
- [ ] `lib.rs` registration scan (Rust) — `import_local_publication` appears in `generate_handler!` and `mod local_import` is declared (existing source-scan test extended).
- [ ] `resetPace` lifecycle (vitest on pace module with fake clock) — a hidden/blur/pagehide reset discards the open sample window; a 10-minute gap between two relocates produces no sample and leaves the estimate unchanged (FR-17, EC-29).
- [ ] `validateMeasurement` (`scripts/measurement-record.test.mjs`, node --test) — a well-formed `minima-measurement-v1` record passes; `device:true`, `proposed:false`, environment containing installed/device/release, NaN or Infinity numbers, missing fields, and unknown schema each rejected; `peakMemoryBytes:null` accepted (FR-29, NFR-08).
- [ ] `scripts/native-config.test.mjs` checker (node --test) — real `tauri.conf.json` CSP directive set equals the recorded expected set; capability `default` is core:default for window `main` only; foliate sandbox strings equal the recorded set; the pure checker run against weakened fixtures (added `unsafe-eval`, `*` in connect-src, extra permission, removed sandbox attribute) fails each (FR-26, OQ-09).
- [ ] `scripts/docs-policy.test.mjs` and `scripts/check-evidence.test.mjs` (node --test) — architecture note for same-origin frames and open evidence present; a sentence pairing installed/live with passed without negation fails; an M5 record with disposition pass in tier verified-release or environment installed-native-smoke fails; M5 installed/device records with disposition blocked pass (FR-27, FR-28, NFR-01).

### 7.2 Integration tests

<!-- OWNER: sp-qa. -->

- [ ] `import_local_publication` over Rust command layer with real SQLite temp DB — valid EPUB: response `{status:"imported"}`, one book row and one content record, no reading-state row; same bytes again: `{status:"duplicate"}`, row count unchanged, reading state untouched; contract shape matches §5.1.1 exactly (no extra fields).
- [ ] `import_local_publication` error scenarios — traversal archive, declared-size mismatch, protected archive each serialize as `{"code":"unsafe-path"|"malformed"|"protected"}` with 0 rows written; concurrent double call on the same bytes from two connections gives one `imported` and one `duplicate` (EC-27); SQLite busy past timeout gives `storage-error` with no path in the payload (EC-20).
- [ ] Materialization regression after preflight tightening — `materialization_store` tests and the existing `epub_preflight` fixtures still pass; an archive with a wrong declared size in a remote change is now refused without partial application.
- [ ] `obsidian_file` commands end-to-end through the real command functions with a temp file (dialog replaced by the token-registry seam) — choose then write on a new note creates it (create-only, `changed` if the target appears meanwhile); choose then write on an existing note updates only the managed region; response/error shapes equal `NoteFileError { code }` of §5.1.2 for each listed code.
- [ ] `exportToFile` against the fake `__TAURI_INTERNALS__` (Vitest, mocked invoke and Playwright) — choose returns null gives `cancelled`; choose rejects `{code:'denied'}` gives `denied` with copy; write rejects `{code:'changed'}` gives `refused/changed-since-selection`; write rejects `{code:'expired'}` is handled without a write retry; `{code:'io'}` rejects sanitized. Two exports in quick succession: only the second token writes and `exportBusy` prevents overlapping UI calls (EC-26).
- [ ] Copy fallback path — capability probe false: merged Markdown delivered as a download (Blob/anchor spy) with `copy-made`, zero `write_obsidian_note` calls, and the source note byte-identical (FR-03, EC-14); a denied outcome then `saveCopy` yields `copy-made` with the merged content.
- [ ] Browser-preview import (Playwright, Chromium and WebKit, IndexedDB) — valid EPUB gives imported and appears in the library; same bytes under another name gives duplicate and one record; a text file renamed .epub gives a categorized refusal and zero records; cancel (file input `cancel` event or empty FileList) leaves library unchanged and `busy` false (EC-01, FR-08).
- [ ] Native-mocked import (Playwright, fake `__TAURI_INTERNALS__` with `import_local_publication`) — mock returns imported, duplicate, and `{code:'malformed'}`; UI shows open-book, open-existing, and a categorized refusal respectively; the fake switch still throws on an unknown command name and a removed legacy-only path is not called for local import (regression of e2e mock default branch).
- [ ] Reader save failure e2e (Playwright with mocked save command failing N times) — page turn then failure: `role=alert` notice with Retry visible even with controls hidden; Retry succeeds then notice removed and saved line appears inside controls; three failures then retry: the last command payload equals the final captured position (NFR-05); closing the book with a retained failure reports the failure once and releases the lease after saves.
- [ ] Book switch during failing save (Playwright) — start save failure on book A, open book B before it settles: no notice, status or error from A visible for B, and B's save commands carry B's id only (FR-13, EC-21).
- [ ] Locator fallback e2e (Playwright, stored state with an out-of-range CFI) — book opens at start, dismissible `role=status` notice shown, navigation works, stored state read back still holds the original CFI, after one page turn the stored CFI is the new position; a locator that validates but whose `engine.start` is forced to reject follows the existing error path without fallback (EC-08, EC-10, FR-14, FR-15, FR-16).
- [ ] Resize and typography e2e (Chromium and WebKit) — mid-chapter position retained after font size change and viewport resize, and with an active fallback the stored CFI stays the original (EC-30, FR-18).
- [ ] Page lifecycle e2e — dispatch `visibilitychange` hidden/visible, `blur` and `pagehide` on the page; with a fake clock advanced 10 minutes, the chapter-time estimate after resume is unchanged and the first relocate starts a new sample (FR-17, EC-29).
- [ ] Offline resume e2e (route blocking all non-local requests, request log) — import then reload then reopen restores position; log has 0 external entries; no fallback notice from being offline (FR-19, EC-31, NFR-11).
- [ ] Keyboard walkthrough (`e2e/accessibility.spec.ts`, Chromium and WebKit) — Tab/Enter/Escape only: import action, book open, reader controls toggle, highlights panel, export action; each enumerated interactive element has accessible name containing its visible text, computed outline non-zero on :focus-visible including textarea and border-less list buttons (FR-20 to FR-23, NFR-06); fails for the old "Toggle reading controls" name.
- [ ] Touch-target measurement (Playwright) — every reader and library control has bounding box >= the `--minima-touch-target` value read from computed style; the value and measured sizes are logged as proposed 44 px, not asserted as a requirement (FR-21, NFR-07).
- [ ] Measurement harness (`e2e/measurement.spec.ts`) — runs on a fixture EPUB in Chromium and WebKit, writes one `minima-measurement-v1` record to the scratch output, record passes `validateMeasurement`; WebKit record has `peakMemoryBytes:null` (FR-29).
- [ ] Export UI outcomes e2e — mocked native: cancelled shows non-success text and no "Saved"; denied shows copy action and the copy produces a download; refused shows reason text without path or note content; saved shows the filename (FR-01, FR-02, FR-03).
- [ ] Redaction set — at least 8 injected failures (3 export, 3 import, 2 reader save) whose raw messages contain `/home/user/secret.md`, note text and `Authorization: Bearer x`; every surfaced string and console output is free of them (NFR-03).
- [ ] Static config integration (`node --test scripts/native-config.test.mjs`) — real files satisfy expected CSP, capability and sandbox sets; run together with `npm run check:evidence` and `npm run test:tooling` to confirm NFR-01 and NFR-02 (regression) exit 0.
- [ ] Regression suite gate — `npm run check`, `npm test`, `npm run test:tooling`, `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`, `npm run test:e2e` all exit 0; each new test passes in three consecutive runs and uses no real-time sleep as synchronization (NFR-02).
- [ ] Complexity check (NFR-09) — report per-file aggregate cyclomatic complexity for touched handwritten files where an analyzer is available, else record "analyzer unavailable"; assert by diff scan that `src/App.svelte` gains no retry, recovery or outcome state machine.

### 7.3 Acceptance tests

<!-- CANON ABSENT — no ${docs-root}/canon/ui-design-bible.md found.
     Ask the project owner to establish the UI canon to enable compliance gating. -->

<!-- OWNER: sp-pm (initial draft), sp-qa (enrichment).
     Rows marked "feature-intrinsic" assert against existing src/style.css conventions because no UI canon exists.
     No row asserts an installed, device or live-provider pass; those scenarios are open evidence obligations (§8 OQ-13). -->

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | Native export mocked to succeed on a new note | the user exports a book with highlights | the outcome is saved and carries the filename, with no empty-string result | `src/lib/obsidian-export.ts` callers; return type changes from string |
| FR-01 | The selection command resolves null, then rejects with a permission error, then reports the capability absent | the user exports three times | the outcomes are cancelled, denied and unavailable respectively, each a distinct typed value | existing e2e export mock |
| FR-02 | Export returns cancelled | the reader shows the result | the message states that nothing was saved, uses no "Saved" wording and the library note is unchanged (feature-intrinsic assertion) | App export message tests |
| FR-02 | Export returns denied or unavailable | the message is shown | the text names the category without path or note content and offers the copy action | none |
| FR-03 | Direct write is unavailable (capability probe false) and a merged note exists | the user chooses the copy action | the merged Markdown is delivered as a download or share copy and no write command is invoked | browser download path in `exportSnapshot` |
| FR-03 | Native write is refused as denied on an existing destination file | the user takes the copy fallback | the destination file bytes are identical to before and the copy outcome is copy-made | none |
| FR-04 | A destination note whose managed region was edited | export runs | the outcome is refused and the file bytes are byte-identical before and after | `src/lib/obsidian-note.ts` tests |
| FR-04 | Destination with a foreign fingerprint, malformed markers, invalid UTF-8 or content over 8 MiB | export runs for each case | each case is refused and the file is untouched | native `read_note` behaviour |
| FR-05 | A note with frontmatter and user text above and below the managed region | three exports with changed highlights run | user text and frontmatter are byte-identical after each run, only the managed region changes | none |
| FR-05 | The same note exercised through the native file layer test | the write is applied | bytes outside the managed region are unchanged and the replacement is atomic (no partial file on injected failure) | single `create_update_and_refuse_stale_write` test |
| FR-06 | An already exported note and unchanged highlights | export runs again | outcome unchanged and the write command is not called | existing unchanged branch |
| FR-07 | A destination modified after selection | the write is invoked with the token | the write is refused and the file is untouched | existing stale-write test |
| FR-07 | A consumed token | the write is invoked a second time | the call fails and no file is written | none |
| FR-08 | The file chooser is opened and closed without a file (cancel event) | the import flow settles | outcome cancelled, library list and reading states unchanged, no busy state left on | none |
| FR-08 | An EPUB with identical bytes under a second filename, then a non-EPUB file | each is imported | outcomes are duplicate (no second record) and refused (categorized, nothing stored) | AC-02 browser analogue |
| FR-09 | A structurally invalid archive (traversal path) offered to local import | import runs | the native preflight refuses it, the book store receives 0 writes and the refusal category is shown | import path in `src/App.svelte` |
| FR-09 | A valid EPUB | import runs | preflight accepts it and exactly one book record is stored | none |
| FR-10 | A reader session whose save port fails once | a snapshot is enqueued and then retry is called | the failed snapshot is retained after the error callback, retry re-submits it and the port receives it | `reader-session.test.ts` onError drop expectation |
| FR-10 | Two snapshots where the older fails and a newer succeeds | the newer one settles | the retained failure is superseded and not re-sent over the newer state | none |
| FR-11 | The mocked save command fails | the reader is open after a page turn | the UI shows an unsaved indicator and a retry control; after retry succeeds the indicator shows saved (feature-intrinsic, canon absent) | reader.spec.ts |
| FR-11 | The save succeeds | a page turn completes | the saved indicator shows and no retry control is present | none |
| FR-12 | A retained failed save and an in-flight save | the session is closed | the lease release happens after queued saves settle and close rejects with the failure | existing close tests |
| FR-13 | Session A has a pending failing save, then book B is selected | session A callbacks fire late | no state, indicator or error from A appears for B and B persists only its own snapshots | none |
| FR-14 | A saved CFI that the validator reports unresolvable | the book opens | the reader starts at the beginning of the publication and navigation works | `engine.start` fail(e) path |
| FR-14 | A valid saved CFI | the book opens | the reader opens at that CFI and no fallback occurs | none |
| FR-15 | A fallback occurred and the user has not navigated | state is read from storage | the stored locator equals the original value | none |
| FR-15 | A fallback occurred and the user then turns the page | the next save settles | the stored locator is the new position | none |
| FR-16 | An unresolvable saved locator | the reader opens | a visible, dismissible notice states the position could not be restored and the reader stays usable (feature-intrinsic, canon absent) | none |
| FR-17 | Reading pace sampling is active | visibilitychange to hidden, then to visible, and a blur event are dispatched | the sampling window resets on each and no sample spans the suspension | no current test |
| FR-17 | A hidden interval of 10 minutes | reading resumes | the pace estimate is unchanged by the hidden interval | none |
| FR-18 | A book open at a mid-chapter position | the font size is changed and the viewport is resized | the reported logical position (CFI or fraction) is the same within the engine tolerance in Chromium and WebKit | reader.spec.ts |
| FR-19 | Network access blocked in the browser context and a book imported | the page is reloaded and the book reopened | the reading position is restored and the request log has 0 external entries | none |
| FR-20 | The reader open with controls hidden | the DOM is inspected | only the publication and the chapter-time control are visible; tap or Enter on the chapter-time control shows then hides the controls (feature-intrinsic, canon absent) | existing toggle behaviour |
| FR-20 | The chapter-time control with text "N min left in chapter" | its accessible name is computed | the name contains the visible text (WCAG 2.5.3) instead of only "Toggle reading controls" | App.svelte aria-label |
| FR-21 | The stylesheet | it is inspected and controls measured | a single custom property defines the minimum size, every reader and library control is at least that size and the value is recorded as proposed (feature-intrinsic, canon absent) | none |
| FR-22 | Keyboard focus moves over every interactive element | focus is applied to each | each shows a non-zero outline or equivalent indicator including textarea and border-less list buttons (feature-intrinsic, canon absent) | none |
| FR-23 | The library with one book | the walkthrough uses Tab, Enter and Escape only | the import action, book open, reader controls, highlights panel and export action are all reached and activated in Chromium and WebKit (feature-intrinsic, canon absent) | sync-settings accessibility pattern |
| FR-24 | An archive whose non-mimetype entry declares a smaller or larger size than it inflates to | preflight runs | a typed refusal is returned and no panic occurs | 8 existing preflight tests unchanged |
| FR-24 | A valid archive with correct declared sizes | preflight runs | it is accepted | none |
| FR-25 | Fixtures at limit minus one, limit and limit plus one for each of the four bounds | preflight runs | below and at the limit are accepted and above it is refused with the limit category | existing limit tests |
| FR-25 | A supported corpus of EPUB 2, EPUB 3, stored and deflated entries and Unicode names | preflight runs | every variant is accepted | none |
| FR-26 | `src-tauri/tauri.conf.json` and `capabilities/default.json` | the config test runs | CSP directives match the expected set, the capability list is core:default for window main only and the frame sandbox attributes in vendored foliate match the recorded set | `scripts/native-config.test.mjs` |
| FR-26 | A CSP directive weakened in a fixture copy | the config test runs against it | the test fails | none |
| FR-27 | `docs/architecture.md` | the docs policy test runs | the same-origin frame note and the open-evidence note are present and no sentence claims installed or live success | `scripts/docs-policy.test.mjs` |
| FR-28 | The evidence register after the change | `npm run check:evidence` runs | it exits 0, every new M5 installed or device record has disposition blocked and none is a verified-release pass | `docs/evidence/register.json` |
| FR-28 | A record edited to claim an installed pass without verified-release tier | the evidence check runs | it fails | none |
| FR-29 | The harness run in Chromium | it executes on a fixture EPUB | it writes a record with import, open, page-turn, reflow and memory fields and environment, proposed and device flags | none |
| FR-29 | The harness output | it is validated | a record flagged device true or environment installed is rejected | none |
| FR-12 | A save fails and is retained, then `close()` is called while a second save is in flight | the queue settles | lease release is recorded after both saves, `close` rejects once with the failure reason, and a retry after close returns false (negative) | none |
| FR-13 | Book A's failing save settles after book B finished opening | B's reader is shown | B shows no unsaved indicator and no error text from A, and B's state persists unchanged (negative) | none |
| FR-16 | A valid saved locator | the reader opens | no fallback notice is rendered; with a fallback the notice is dismissible, and after dismissal the reader stays usable and the stored locator stays the original until navigation (negative and edge) | none |
| FR-18 | A fallback is active and a resize occurs | the viewport changes | the stored locator is still the original value (negative) | none |
| FR-19 | Network blocked and the stored position unresolvable | the reload and reopen run | the fallback notice appears for the locator reason only, the request log still has 0 external entries (negative) | none |
| FR-21 | A control measured below the proposed minimum in a fixture stylesheet | the measurement test runs | the test reports it and the record labels the value proposed, not adopted (negative) | none |
| FR-22 | A new interactive element without a focus indicator in a fixture | the focus test enumerates elements | the test fails and names the element (negative) | none |
| FR-23 | The reader open with the keyboard only | Escape is pressed with the highlights panel open | the panel closes, focus returns to a reachable control and no pointer is needed (negative and edge) | none |
| FR-20 | The reader at rest with a failed save | the DOM is inspected | the failure notice (`role=alert`) is the only addition beyond the publication and chapter-time control, and it is absent once the save succeeds | none |
| FR-02 | Export refused for a managed-region edit | the message is shown | the text contains no "Saved", no path and no note text, and no copy action that would overwrite the destination | none |
| FR-09 | Native preflight refuses a declared-size mismatch | local import runs | refusal category malformed is shown and zero rows exist in book and content tables | none |
| FR-06 | Highlights changed by one item since the last export | export runs | outcome saved, not unchanged (negative of the idempotence row) | none |
| FR-21 | UI-visible surface per canon | canon file absent | no canon-compliance row asserted; deferred as [CANON-DEFERRED] in §8 (see OQ-17) | none |
| FR-25 | A corpus case whose limit plus one is reached through total expanded size across many small entries | preflight runs | refused with the limit category without allocating the total (negative) | none |
| FR-28 | A runbook for installed iOS, Android or Flatpak scenario | the docs policy test runs | the runbook wording passes with no installed or live sentence lacking a negation | `scripts/docs-policy.test.mjs` |

---

## 8. Open Questions

- [ ] **OQ-01** — [ASSUMED] Product vision canon and UI design bible are both absent; UI-visible FRs (FR-02, FR-11, FR-16, FR-20 to FR-23) use feature-intrinsic assertions against existing `src/style.css` conventions. No vision conflict was found against parent §5.3 and AGENTS.md.
- [ ] **OQ-02** — [ASSUMED] The typed outcome set for export is saved, unchanged, cancelled, denied, unavailable, refused and copy-made; import is imported, duplicate, cancelled, refused, unavailable. Names and the TypeScript-side placement (new focused module, not App.svelte) are for sp-architect.
- [ ] **OQ-03** — [ASSUMED] A cancelled import is detected with the file input `cancel` event where the engine supports it; where it does not, no outcome fires and the library is unchanged. Confirm WebKit behaviour at design time.
- [ ] **OQ-04** — [ASSUMED] The original unresolvable locator is preserved by not saving the fallback position until the user navigates, so no schema change and no new sync field is required (FR-15). If a separate diagnostic field is required it needs a native schema change and belongs to sp-architect.
- [ ] **OQ-05** — [ASSUMED] The fallback position is the start of the publication; a nearer section fallback is allowed only if the validator can resolve it.
- [ ] **OQ-06** — [ASSUMED] The touch-target minimum is recorded as a proposed 44 CSS px, exposed as one custom property and not adopted; owner approval is required before it is presented as a requirement (parent §3.3).
- [ ] **OQ-07** — [ASSUMED] Local import calls the native preflight through an existing or a minimal new typed IPC command; a new command needs `lib.rs` registration and e2e mock updates. The browser preview keeps its current engine-level validation. Verify against code that `library_store` does not already run it.
- [ ] **OQ-08** — [ASSUMED] Declared-size verification (FR-24) is the known M4 follow-up and is implemented in `epub_preflight.rs` without changing the existing 8 tests.
- [ ] **OQ-09** — [ASSUMED] FR-26 asserts the current capability and sandbox state as a regression guard. It does not close NFR-02 and does not fix the same-origin frame design gap; the missing app manifest for custom IPC commands is documented (FR-27), not redesigned.
- [ ] **OQ-10** — [ASSUMED] New register records for installed iOS, Android and Flatpak runs use disposition blocked, tier landed-component or product-wiring and are listed only as supporting; none may be a verified-release pass. Wording must pass `scripts/docs-policy.test.mjs` (no "installed" or "live" paired with passed or verified unless negated).
- [ ] **OQ-11** — [ASSUMED] Measurement figures from FR-29 are recorded as proposed values from a non-device environment; no threshold is adopted.
- [ ] **OQ-12** — [ASSUMED] Parent NFR-11 and NFR-12 are covered by NFR-03 and NFR-10 of this spec; parent NFR-02 (installed isolation), NFR-06 screen-reader part, NFR-07 and NFR-08 device figures remain open.
- [ ] **OQ-13** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Installed iOS, Android and Flatpak execution of AC-01 to AC-08 and AC-14, device screen-reader walkthroughs, installed native isolation (NFR-02) and device measurements (NFR-07, NFR-08): open evidence obligations for the installed-runtime lanes and milestone 6; not claimed.
- [ ] **OQ-14** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Share-intent import, Android Storage Access Framework, iOS security-scoped URL handling and Flatpak document-portal implementation require platform runtimes; only the Linux-testable outcome contract and fallback are specified here.
- [ ] **OQ-15** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Synchronization, materialization and provider behaviour (milestones 2 to 4) and release acceptance (milestone 6); annotation re-anchoring (parent §3.2).
- [ ] **OQ-16** — Reviewer headline findings were confirmed against HEAD for `reader-session.ts`, `obsidian-export.ts`, `obsidian_file.rs`, `App.svelte` (aria-label, import path) and the preflight and CSP files. The claim that `library_store::validate_bytes` checks only size and SHA-256 was not re-read and is carried as assessment input (see OQ-07).
- [ ] **OQ-17** — [CANON-DEFERRED] UI canon absent: canon-compliance rows for UI-visible FRs (FR-02, FR-11, FR-16, FR-20 to FR-23) are deferred; rerun the compliance enrichment after `/ui-canon-bootstrap`. No CANON GAP anchor can be cited yet.
- [ ] **OQ-18** — [TESTABILITY] §7.2 file-layer `obsidian_file` tests need a seam below the native dialog (token registry plus path-based functions). §4.1 does not state that the dialog is injectable; sp-architect/implementer must expose the pure functions or the tests cannot run in `cargo test --lib`. Without it only registration and error mapping are testable.
- [ ] **OQ-19** — [TESTABILITY] The file-input `cancel` event (EC-01, FR-08) is not reliably emitted by WebKit under Playwright; the WebKit run may only assert the empty-FileList path. Cancel via `importSelection(null)` is fully covered at the unit layer. Not a blocker.
- [ ] **OQ-20** — [TESTABILITY] FR-18 "within engine tolerance" needs a numeric tolerance (CFI equality or section fraction delta) fixed by sp-architect before implementation; propose exact CFI section/index equality plus fraction delta <= 0.02, recorded as proposed.
- [ ] **OQ-21** — Consistency audit result: all 29 FRs have at least one acceptance row and every Must FR has at least two; the 32 edge cases EC-01 to EC-32 map to §7.1 or §7.2 rows (EC-32 UI states via the Playwright rows and `exportOutcomeMessage` table); every §5.1 contract has an integration row with an error scenario. No testability-blocking question except OQ-18 if its seam is absent. Installed iOS/Android/Flatpak, screen-reader and device-measurement checks remain not-run evidence obligations (OQ-13), never passes.
