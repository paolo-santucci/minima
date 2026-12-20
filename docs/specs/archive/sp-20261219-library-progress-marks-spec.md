> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Library UI slice 2: progress and finished marks

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_spec: null  # path to LP-spec if this SP derives from a long-plan phase
milestone: null    # milestone number from LP-plan, if applicable
```

**Date**: 2026-12-19
**Authors**: sp-pm · sp-architect · sp-qa
**Approved by**: <name, YYYY-MM-DD> · <name, YYYY-MM-DD>
**Status**: archived
**Archived-date**: 2026-12-20
**Plan ref**: `${docs-root}/plans/sp-20261219-library-progress-marks-plan.md`

---

## 1. Context & Problem

<!-- OWNER: sp-pm. No other agent modifies this section.
     Why does this work exist? What user or system problem does it solve?
     Be specific: who is affected, how often, what breaks or is missing.
     If parent_spec is set, ground this section in the parent's §1 and the
     relevant milestone's FRs — do not reinvent context. -->

**Who and how often.** The reader with more than a few books, every time the library is shown. The shelf built in library UI slice 1 (grouping, sorting, series folders) says nothing about where the reader is in each book: an untouched book, one half read and one finished look the same, so the reader has to open a book to find out. A reader who finished a book elsewhere or skipped its ending cannot say so, and a reader who wants to wipe a book's highlights and notes must delete them one by one in the book map.

**What is missing today** (code assessment, `sp-20261219-library-progress-marks-assessment/consolidated-inputs.md`).
- The journal and native validation already accept `fraction` and `finished`, but nothing in the app produces, stores, applies or shows them.
- The local reading-state round trip rebuilds a fixed set of fields, so new marks would be silently dropped on save, comparison, projection or resume adoption unless every such boundary changes together. Playwright mocks cannot detect this on the native side.
- The engine gives no end-of-book signal; swipe and fixed-layout page turns follow different paths.
- The interim book menu depends on the native catalog, so the browser preview has no menu.
- Books whose local copy was removed are not listed today.

**In scope** (LIB-014, LIB-015; delta spec §11.2 and §12.1; bible §6.6):
1. Progress bar and finished check disc on covers in the grid and series folder screen, with accessible names.
2. Recording the fraction read, and showing this device's value or, for a book never read here, the latest one from another device.
3. Finished state: set by turning forward past the last page or by `Mark as finished`, cleared by `Mark as unfinished`, synchronized.
4. `Clear highlights and notes` with a confirmation stating the counts.
5. The actions join the existing interim book menu. New strings are added in English and Italian; the app still shows English. The browser preview shows the marks and supports the same actions, without sync.

**Out of scope:** the full book actions sheet, `Export…` and the export sheet, `Removed books` and restore, remote library discovery in the UI, cloud and other availability marks, listing books that are not on the device, the Settings page, showing the Italian UI, any change to Continue reading, progress on folder cards, a backfill that opens books to compute fractions, and any new network activity. Percentages on screen, streaks, goals and reading counts are excluded permanently (vision NG1).

**Vision alignment.** The marks are peripheral and draw no number (NG1, calm technology) and add nothing to the reading view (P1, D2). All actions work offline (P2). Clearing is the only destructive action; it is explicit, confirmed with counts and does not touch the reading position (P3, D1).

---

## 2. Functional Requirements

<!-- OWNER: sp-pm. No other agent modifies this section.
     Each requirement: one sentence, uniquely identified, testable (pass/fail).
     Priority column is the single authority — do not use RFC 2119 verbs
     (SHALL/SHOULD/MAY) in the requirement text. -->

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | Each book card in the grid and the series folder screen whose book is not finished and has a fraction above 0 shows a progress bar under the cover, filled to that fraction. | Must |
| FR-02 | A book card shows no progress bar and no check disc when the book is not finished and has no stored fraction or a fraction of 0. | Must |
| FR-03 | A finished book card shows a check disc in the leading bottom corner of its cover and no progress bar. | Must |
| FR-04 | The accessible name of a book card includes `N% read` when the bar is shown and `finished` when the check disc is shown, and no progress number is drawn on screen. | Must |
| FR-05 | Series folder cards show no progress bar, check disc or progress wording. | Must |
| FR-06 | Reading a book records the fraction read, clamped to 0..1 and rounded to three decimals, with this device’s reading progress. | Must |
| FR-07 | A card uses this device’s reading progress when the book has been read on this device, whatever other devices report. | Must |
| FR-08 | For a book never read on this device, the card uses the progress with the latest `readAt` among other devices. | Must |
| FR-09 | Progress from another device, when used for a mark, never changes this device’s reading position or reading pace. | Must |
| FR-10 | A forward page turn requested while the last page of a book is shown marks the book as finished. | Must |
| FR-11 | Reaching or showing the last page, jumping to it, or turning backward does not mark a book as finished. | Must |
| FR-12 | The book menu of an unfinished book offers `Mark as finished`, which marks the book as finished without a confirmation. | Must |
| FR-13 | The book menu of a finished book offers `Mark as unfinished`, which clears the finished state without a confirmation. | Must |
| FR-14 | Marking a book finished or unfinished leaves its reading position, stored fraction, highlights and notes unchanged. | Must |
| FR-15 | A finished book stays finished when it is opened and read again, until `Mark as unfinished` is used. | Must |
| FR-16 | The stored fraction and finished state persist across app restarts, later reading saves and the adoption of a position from another device. | Must |
| FR-17 | A manual synchronization publishes the fraction with reading progress, and publishes marking as finished and as unfinished through the journal’s `finished` entity. | Must |
| FR-18 | A manual synchronization applies another device’s finished or unfinished change to this device’s card without creating a new local change to publish. | Must |
| FR-19 | When concurrent changes disagree on a book’s finished state, the book is finished. | Must |
| FR-20 | `Mark as unfinished` on a book with several known finished values supersedes all of them, so a later synchronization does not mark it finished again. | Must |
| FR-21 | The book menu offers `Clear highlights and notes` only when this device knows of at least one highlight for the book, whether local or from the synchronized journal. | Must |
| FR-22 | Choosing `Clear highlights and notes` opens a modal confirmation that states the number of highlights and of notes, names the book and offers `Cancel` and `Clear`. | Must |
| FR-23 | Cancelling the clear confirmation, by `Cancel` or Escape, changes nothing. | Must |
| FR-24 | Confirming the clear removes every highlight and note counted in the confirmation and keeps reading position, fraction and finished state. | Must |
| FR-25 | A manual synchronization publishes a tombstone for every cleared highlight, so that other devices remove them too. | Must |
| FR-26 | The browser preview shows the progress and finished marks and offers `Mark as finished`, `Mark as unfinished` and `Clear highlights and notes`, stored locally with no synchronization. | Should |
| FR-27 | A mark or clear action that cannot be completed, including while the book is in use, shows an error message and leaves the book’s marks, highlights and notes unchanged. | Must |
| FR-28 | Every new user-facing string exists in the English and Italian catalog, with plural forms for counts, and the app displays the English one. | Should |

Priority key — **Must**: blocks acceptance. **Should**: included if it does not jeopardise the deadline. **Could**: deferred unless trivial.

---

## 3. Non-Functional Requirements

<!-- OWNER: sp-pm. No other agent modifies this section.
     Omit rows that do not apply — do not fill placeholder rows. -->

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Performance | The shelf never waits for marks or for a metadata backfill. | With the marks source held unresolved in a test, 100% of book cards render and open. |
| NFR-02 | Privacy | Showing marks and using the new actions start no network activity; only manual synchronization transfers them. | 0 provider requests in tests of display, mark, unmark and clear. |
| NFR-03 | Data safety | No existing reading data is lost or altered by this slice. | 0 changed values among position, pace, highlights and notes after round-trip tests of a pre-slice state; 0 books hidden by a malformed fraction or finished value. |
| NFR-04 | Accessibility | New menu rows and dialog buttons are large enough and keyboard operable (bible §11). | 100% of new controls at least 48 × 48 CSS px and reachable and activatable by keyboard. |
| NFR-05 | Appearance | Marks and dialog use only bible tokens in the three appearances. | In E-ink, 100% of computed colours of bar, disc, menu rows and dialog are `#000000` or `#FFFFFF`; the bar’s read part and the check icon have at least 3:1 contrast against their ground in Paper and Night. |
| NFR-06 | Layout | Marks do not shift titles. | 0 px difference in title top position between cards of one row with a bar, a check disc or no mark, folder cards included. |
| NFR-07 | Compatibility | The new behaviour passes in both configured browser engines. | 100% of the Vitest and Playwright tests pass, Playwright on Chromium and WebKit, suites run one at a time. |

---

## 4. Architecture Overview

<!-- OWNER: sp-architect. Do not modify sections 1, 2, 3, 7, 8. -->

Component names follow `docs/canon/ui-design-bible.md`: §6.6 "Library grid", "Series folders" (folder card, folder screen), "Interim book menu", "Reading progress" (bar, check disc), and §6.7 "Dialog" and "Toast". The bible has no formal state-ID scheme, so §6.1 names UI states as `<canon component>/<state>` built from those headings.
<!-- CANON GAP: the bible defines no component state IDs; §6.1 uses heading-derived IDs (`ReadingProgress/bar`, `InterimBookMenu/open`, `Dialog/confirm-clear`). -->

### 4.1 Components involved

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| `src-tauri/src/reading_store.rs` | Existing | `ReadingState` gains `fraction: Option<f64>` (serde default, skipped when `None`, so pre-slice payload bytes stay identical). Decoding is lenient (a malformed value reads as `None`, never hides or blocks a book); `encode` rejects anything outside 0..1 or with more than three decimals. |
| `src-tauri/src/materialization_store.rs` | Existing | `StateView`, `parse_state_value` and `reading_states_match` compare `fraction` (C2). `run_adoption` sets the next state's `fraction` from the adopted progress operation (absent when it has none). `finished` stays parsed and unprojected: the existing "finished changes no local row" test keeps its meaning. No new responsibility. |
| `src-tauri/src/sync_store.rs` | Existing | `apply_highlights` also pins `fraction` between expected and next state. |
| `src-tauri/src/reading_marks.rs` | **New** | Read-only command `list_reading_marks`: one read transaction over `reading_states` joined to listed books, returning per book whether it is positioned, its stored fraction and its highlight count. Never loads book BLOBs, never reads the sync document. |
| `src-tauri/src/highlight_clear.rs` | **New** | Mutation command `clear_book_highlights`: under the book's mutation lease and in one IMMEDIATE transaction, checks revision and expected state, empties the state's highlights and stores a document that differs from the stored one only by the planned highlight tombstones and their observed versions. Reuses the journal parser of `materialization_store` through a `pub(crate)` function; no SQL outside this module and the stores. |
| `lib.rs`, `build.rs`, `capabilities/default.json`, `permissions/autogenerated/`, `scripts/native-config.test.mjs`, `DEVELOPMENT.md` | Existing | Registration of the two commands (count 49 to 51) per the CLAUDE.md checklist. |
| `src/lib/model.ts` | Existing | `ReadingState.fraction?: number`. `Location.fraction` doc corrected (foliate counts the visible page). |
| `src/lib/reading-marks.ts` | **New** (pure) | One job: turn local reading summaries and the merged journal into a mark per book. `storedFraction`, `finishedOf`, `journalMarks`, `deriveBookMarks`, `spokenPercent`. No Svelte, Tauri or storage imports. |
| `src/lib/book-actions.ts` | **New** | One job: the library's book actions. `BookActions` (mark, unmark, finish from the reader, plan and confirm clear) over injected ports, with the lease acquired and released in each method (`try/finally`); `bookMenuRows` (pure) orders the interim menu rows. |
| `src/lib/sync/persistent.ts` | Existing | Owner of the local sync document. Capture adds `fraction` to progress and publishes a fraction that goes from null to a value (I1). New methods `setFinished`, `planHighlightClear`, `clearHighlights`; `SyncStorage` gains optional `clearHighlights`. Capture never emits `finished`. |
| `src/lib/sync/materialization-contract.ts` | Existing | `parseReadingState` and `sameReadingState` carry and compare `fraction` (C1). |
| `src/lib/sync/resume-review.ts` | Existing | The adopted next state takes the selected head's fraction (I2), mirroring Rust. |
| `src/lib/sync/foreground-projection.ts` | Existing | `projectionCandidates` skips `finished` heads like progress (I3): finished is read, never materialized. |
| `src/lib/sync/native-repository.ts`, `src/lib/native-state.ts` | Existing | Typed adapters for `clear_book_highlights` and `list_reading_marks`, with boundary decoding. |
| `src/lib/engine.ts` | Existing | New `pastEnd` event: a forward turn requested while the book's last page is shown (keys and taps through `navigate`, swipes through the engine's own touch listener, fixed layout through its last spread). No change under `vendor/`. |
| `src/lib/storage.ts` | Existing | Composes `readingMarks` (marks source) and `bookActions` for both runtimes. Browser preview: IndexedDB version 3 adds a `marks` store for finished. |
| `src/lib/strings.ts` | Existing | New keys, English and Italian, with plural forms. |
| `src/BookCard.svelte` | Existing | Library grid card: Reading progress bar or check disc, the mark phrase inside the cover button's accessible name, interim book menu rows typed as `BookMenuRow[]` instead of `{evict, remove}`. |
| `src/LibraryGrid.svelte`, `src/SeriesFolder.svelte` | Existing | Pass each book's mark to its card. The folder card reserves the same 9 px under its cover (NFR-06) and gets no mark. |
| `src/ConfirmDialog.svelte` | **New** | Bible §6.7 Dialog for `Clear highlights and notes`, built on the `Sheet.svelte` pattern (`<dialog>`, `showModal`, Escape stops propagation, owner removes it on close). |
| `src/Icon.svelte`, `src/style.css` | Existing | `check` line icon; bar, disc and dialog rules with page and chrome tokens only. |
| `src/App.svelte` | Existing | Composition only: holds the marks map, reloads it, maps menu rows to `BookActions`, wires `pastEnd`, opens the dialog, announces outcomes, and sets `reading.fraction` in the relocate handler. No new logic beyond wiring (I7). |
| `e2e/*.spec.ts` mocks | Existing | Fake `__TAURI_INTERNALS__` answers `list_reading_marks`, `clear_book_highlights` and carries `fraction`; they prove nothing about Rust. |

### 4.2 Component interactions

Shelf marks, then `Mark as unfinished` in the native app (the browser preview has the same shape, with IndexedDB in place of the journal and native commands):

```mermaid
sequenceDiagram
    autonumber
    participant UI as App.svelte and BookCard
    participant RM as reading-marks.ts
    participant BA as book-actions.ts
    participant Gate as ReaderSessionGate and native lease
    participant PJ as persistent.ts
    participant N as Rust commands
    UI->>UI: libraryRefresh publishes the shelf, cards render with no mark
    par marks load, never awaited by the shelf
        UI->>N: list_reading_marks
        N-->>UI: positioned, fraction, highlight count per book
    and
        UI->>PJ: loadObserved
        PJ-->>UI: merged journal at revision R
    end
    UI->>RM: journalMarks then deriveBookMarks
    RM-->>UI: mark, annotated, finishedBasis per book
    Note over UI: bar, check disc or nothing, the phrase goes into the accessible name
    UI->>BA: markUnfinished(bookId, finishedBasis)
    BA->>Gate: acquire(bookId, mutation)
    alt a reader or a mutation holds the book
        Gate-->>BA: deferred
        BA-->>UI: failed busy, nothing written
    else acquired
        BA->>PJ: setFinished(bookId, false, basis, now)
        PJ->>N: read sync snapshot
        alt current finished heads differ from basis
            PJ-->>BA: stale, nothing written
        else same heads
            PJ->>N: commit_sync_snapshot(R, journal plus one tombstone parented on every head)
            N-->>PJ: committed, or revision moved and the read is repeated at most 8 times
            PJ-->>BA: applied
        end
        BA->>Gate: release, in finally
        BA-->>UI: done, or failed with a reason
    end
    UI->>UI: reload marks
```

`Clear highlights and notes` (native):

```mermaid
sequenceDiagram
    autonumber
    participant UI as App.svelte and ConfirmDialog
    participant BA as book-actions.ts
    participant PJ as persistent.ts
    participant N as Rust clear_book_highlights
    UI->>BA: planClear(bookId)
    BA->>PJ: planHighlightClear(bookId, local state)
    PJ-->>BA: revision, expected state, counts, one tombstone per live highlight key
    BA-->>UI: highlights and notes counts
    UI->>UI: Dialog opens, Cancel has focus
    alt Cancel or Escape
        UI->>UI: dialog closes, nothing changes
    else Clear
        UI->>BA: confirmClear(plan)
        BA->>BA: acquire the mutation lease
        BA->>PJ: clearHighlights(plan, leaseId)
        PJ->>N: bookId, leaseId, revision, expected, document, tombstone ids
        N->>N: one IMMEDIATE transaction checks lease, revision, state and the exact append
        alt every guard holds
            N-->>PJ: applied, highlights emptied, document stored, outbox row staged by the trigger
        else anything changed
            N-->>PJ: deferred, nothing written
        end
        BA->>BA: release the lease, in finally
        BA-->>UI: done, or failed changed
    end
```

Turning past the last page:

```mermaid
sequenceDiagram
    participant User
    participant E as engine.ts ReaderEngine
    participant F as foliate renderer
    participant UI as App.svelte
    participant BA as book-actions.ts
    User->>E: forward key, tap or swipe
    E->>F: atBookEnd, read before the turn
    alt last page shown and the turn is forward
        E->>UI: pastEnd
        UI->>BA: finishFromReader(bookId)
        BA->>BA: setFinished true, no operation when already finished
    else anywhere else
        E->>F: goRight or goLeft as today
    end
```

### 4.3 Data flow

**Fraction (this device).** The relocate handler in `App.svelte` sets `reading.fraction = storedFraction(location.fraction)` beside `reading.cfi`, except while `locator.fallbackActive` (the stored locator is not this position, so its fraction would be wrong). `persist()` saves through the reader lease as today; the outbox trigger stages the whole payload; capture writes `fraction` into this device's progress operation. Capture skips a progress change when cfi and pace are equal, unless the observed fraction is null and the new one is not, so books read before this slice publish a fraction once at their next read without adding operations for layout jitter.

**Finished.** Finished lives only in the journal's `<bookId>/finished` entity, authored by `PersistentJournalRepository.setFinished` through the existing revision-checked `commit_sync_snapshot`. Its value for the card is `finishedOf`: finished when any current head is non-null. Marking finished parents the new operation on every current head and needs no basis, because a concurrent unseen tombstone would lose to it anyway. Marking unfinished carries the head IDs the card was derived from and is refused as stale if they changed, so it supersedes exactly the finished values the reader saw (FR-20) and never an unseen concurrent one (FR-19). Reading state, position, pace and highlights are not touched (FR-14). Opening and reading the book again changes nothing (FR-15). Synchronization publishes the operation like any other; another device sees it on its next card derivation after a manual synchronization, with no projection and no new local change (FR-18).

**Remote progress to the card.** `deriveBookMarks` uses this device's stored fraction when the book is positioned here (cfi present), and otherwise the progress head with the latest `Date.parse(readAt)` among all `<bookId>/progress/*` heads (ties by operation ID). It is derived on read and never written into local state, so position and pace cannot move (FR-09). A book positioned here without a stored fraction shows no bar (OQ-10).

**Clear.** `planHighlightClear` reads the local state and one revision of the document. It counts the union of local highlights and live journal heads `<bookId>/highlight/*` by highlight ID (a note is a non-empty `note` on the local version, or else on any live head), and authors one tombstone per key with a live head, parented on every head of that key, with `observed[key]` set to it. `clear_book_highlights` writes the emptied state and the document together. The state trigger stages an outbox row as for any local edit; when captured, the missing highlights match the observed tombstones and produce nothing, and progress is unchanged, so no duplicate operation appears. Highlights authored only locally and never captured disappear with the payload. Highlights this device has not received are not counted and survive (FR-25, second row).

**Display.** `libraryRefresh` stays the single writer of the shelf list; marks are a separate map in `App.svelte`, loaded after each publish, after the reader closes, after a synchronization finishes and after each action. Cards render before marks arrive (NFR-01); a failed marks load leaves the previous map in place.

**Browser preview.** `states.getAll()` gives the local summaries, the IndexedDB `marks` store gives finished, and actions write IndexedDB under the in-process gate. There is no journal, no sync and no catalog, so the menu offers only the mark and clear rows.

The same commit updates `docs/sync.md` (finished authored by direct append, clear by guarded append, fraction in progress), `docs/architecture.md` (the two new TypeScript modules and two native modules) and the command count in `DEVELOPMENT.md`.

---

## 5. API / Contracts / Data Model

<!-- OWNER: sp-architect. -->

### 5.1 New or changed API endpoints

There is no HTTP API. The contracts are two new Tauri commands, the changed reading-state payload, and the TypeScript module interfaces the UI composes.

```
COMMAND list_reading_marks            (read-only, new, src-tauri/src/reading_marks.rs)
Request:  {}
Response: { items: Array<{
            bookId: string,          // 64 lowercase hex
            positioned: boolean,     // payload cfi is not null
            fraction: number | null, // 0..1, three decimals; null when absent or malformed
            highlights: number       // length of the payload's highlights array, 0 when malformed
          }> }                       // one item per listed book (not removed) that has a reading_states row
Errors:   runtime-unavailable (no store), storage-error (SQLite failure).
          A malformed payload never fails the command: its item reports
          positioned false, fraction null, highlights 0.
Notes:    async, on the blocking pool, one read transaction, never reads books.data
          or sync_document. Does not hold the library mutex used by list_library.
```

```
COMMAND clear_book_highlights         (mutation, new, src-tauri/src/highlight_clear.rs)
Request:  { leaseId: string,           // mutation lease for bookId held by this window
            bookId: string,            // 64 lowercase hex
            revision: number,          // safe integer >= 0, sync_document revision planned against
            expected: ReadingState,    // the state the counts were taken from
            document: string,          // proposed local sync document, <= MAX_DOCUMENT_BYTES
            tombstones: string[] }     // ids of the appended operations, <= 20000, unique UUIDs
Response: { outcome: 'applied', revision: number }                       // revision + 1
        | { outcome: 'deferred', reason: 'stale-revision' | 'local-divergence' | 'contention' }
Errors:   caller-authorization-rejected (untrusted window);
          stale-session (lease missing, released, of another book or not a mutation lease);
          invalid-request (not a fingerprint, removed or unknown book, malformed state,
            expected.highlights empty and tombstones empty, document not version 1,
            journal not version 2, or document is not the stored one plus exactly the
            listed operations, each { kind: 'highlight', bookId, highlightId, value: null }
            parented on exactly the current heads of its key, covering every key of the
            book with a live head, with observed changed only for those keys to those ids,
            deviceId unchanged);
          storage-error (SQLite or stored-document decoding failure).
Effects:  one IMMEDIATE transaction: payload := expected with highlights [] (every other
          field byte-equal), sync_document := document, revision := revision + 1.
          The state trigger stages the outbox row (no echo deletion). Deferred and errors
          write nothing.
```

```
CHANGED  ReadingState (reading_states.payload, read_reading_state_v2, write_leased_reading_state,
         apply_highlights, apply_sync_publication, adopt_sync_resume)
+ fraction?: number     // 0..1, three decimals; absent when unknown; never null on the wire
Errors:  write paths return invalid-request for a fraction outside 0..1, not finite or with
         more than three decimals. Read paths decode a malformed stored value as absent.
Guards:  every expected/next comparison includes fraction (StateView, sameReadingState).
UNCHANGED commit_sync_snapshot: used as is for finished (revision CAS only).
```

TypeScript contracts (exported only what the composition root needs):

```ts
// src/lib/reading-marks.ts — pure
export type ReadingMark =
  | { kind: 'none' }
  | { kind: 'progress'; fraction: number }   // 0 < fraction <= 1
  | { kind: 'finished' };
export interface LocalReading { bookId: string; positioned: boolean; fraction: number | null; highlights: number }
export interface FinishedView { finished: boolean; heads: readonly string[] } // operation ids of current heads
export interface JournalMarks {
  finished: ReadonlyMap<string, FinishedView>;
  latestFraction: ReadonlyMap<string, number | null>;  // newest readAt progress head per book
  annotated: ReadonlySet<string>;                      // books with a live highlight head
}
export interface BookMarks { mark: ReadingMark; annotated: boolean; finishedBasis: readonly string[] }
/** Clamp to 0..1 and round to three decimals; undefined when not finite. */
export function storedFraction(raw: number | undefined): number | undefined;
export function finishedOf(journal: Journal, bookId: string): FinishedView;
export function journalMarks(journal: Journal): JournalMarks;
export function deriveBookMarks(local: readonly LocalReading[], remote: JournalMarks): Map<string, BookMarks>;
/** Whole percent for the accessible name, limited to 1..99. */
export function spokenPercent(fraction: number): number;

// src/lib/book-actions.ts
export type BookMenuRow = 'finish' | 'unfinish' | 'evict' | 'divider' | 'clear' | 'remove';
/** Bible §6.6 order; rows that do not apply are left out; a divider only before clear or remove. */
export function bookMenuRows(input: { marks: BookMarks; lifecycle: { evict: boolean; remove: boolean } | null }): BookMenuRow[];
export type BookActionOutcome =
  | { kind: 'done' }
  | { kind: 'failed'; reason: 'busy' | 'changed' | 'storage' };
export interface ClearPlan { readonly bookId: string; readonly highlights: number; readonly notes: number }
export interface FinishedWriter {   // native: PersistentJournalRepository, preview: IndexedDB marks
  setFinished(bookId: string, finished: boolean, basis: readonly string[] | null, at: string):
    Promise<'applied' | 'unchanged' | 'stale'>;
}
export interface HighlightClearer { // native: journal + clear_book_highlights, preview: IndexedDB states
  plan(bookId: string): Promise<ClearPlan | null>;          // null: nothing to clear
  apply(plan: ClearPlan, leaseId: string | undefined): Promise<'applied' | 'stale'>;
}
export interface BookActionPorts {
  acquire(bookId: string): Promise<BookAccessReply>;        // ReaderSessionGate.acquire(bookId, 'mutation', leases)
  finished: FinishedWriter;
  clearer: HighlightClearer;
  now(): string;
}
export class BookActions {
  constructor(ports: BookActionPorts);
  markFinished(bookId: string): Promise<BookActionOutcome>;
  markUnfinished(bookId: string, basis: readonly string[]): Promise<BookActionOutcome>;
  /** From the open reader: its session owns the book, so no lease is taken. */
  finishFromReader(bookId: string): Promise<BookActionOutcome>;
  planClear(bookId: string): Promise<ClearPlan | null>;
  confirmClear(plan: ClearPlan): Promise<BookActionOutcome>;
}

// src/lib/sync/persistent.ts (additions)
interface SyncStorage { clearHighlights?(request: HighlightClearRequest): Promise<HighlightClearReply> }
class PersistentJournalRepository {
  setFinished(bookId: string, finished: boolean, basis: readonly string[] | null, at: string):
    Promise<'applied' | 'unchanged' | 'stale'>;  // throws after 8 revision conflicts, writes nothing
  planHighlightClear(bookId: string, state: ReadingState | null): Promise<HighlightClearPlan | null>;
  clearHighlights(plan: HighlightClearPlan, leaseId: string): Promise<boolean>; // false: deferred
}

// src/lib/engine.ts
interface ReaderEvents { pastEnd?: () => void }   // added beside relocate, select, toggle, error, annotation
```

Error mapping at the UI boundary: `busy` comes from a deferred lease (`reader-busy` or `contention`); `changed` from `stale` or a deferred clear; `storage` from any thrown error, which is not retried. Each is announced once in the library's existing status region (bible §6.7 Toast kind, `role="status"`) and the marks are reloaded; nothing is retried automatically.

New strings (EN and IT in `CATALOG`; the app shows English). Bible §10 gives the first five; the dialog copy follows §7.3 and the confirm-clear mockups (OQ-04 open); the error lines are [ASSUMED] for `ui-designer` review:

| Key (indicative) | English | Italian |
|---|---|---|
| `mark.read` | `{n}% read` | `Letto al {n}%` |
| `mark.finished` | `finished` | `letto` |
| `bookMenu.finish` | `Mark as finished` | `Segna come letto` |
| `bookMenu.unfinish` | `Mark as unfinished` | `Segna come da leggere` |
| `bookMenu.clear` | `Clear highlights and notes` | `Cancella evidenziazioni e note` |
| `clear.title` (plural on both counts; notes part left out at 0) | `Clear 1 highlight?`, `Clear {h} highlights and {n} notes?` | `Cancellare 1 evidenziazione?`, `Cancellare {h} evidenziazioni e {n} note?` |
| `clear.body` (plural on highlights) | `They are removed from “{title}” on all your devices. This can’t be undone. Your reading position stays.` | `Vengono rimosse da “{title}” su tutti i tuoi dispositivi. Non si può annullare. La posizione di lettura resta.` |
| `clear.bodyLocal` (preview) | the same without `on all your devices` | the same without `su tutti i tuoi dispositivi` |
| `clear.confirm` | `Clear` | `Cancella` |
| `action.busy` | `“{title}” is in use. Try again in a moment.` | `“{title}” è in uso. Riprova tra poco.` |
| `action.changed` | `“{title}” changed. Nothing was changed. Try again.` | `“{title}” è cambiato. Non è stato modificato nulla. Riprova.` |
| `action.failed` | `That didn’t work. Nothing was changed.` | `Non è riuscito. Non è stato modificato nulla.` |

### 5.2 Data model changes

```
Table: reading_states (payload JSON)
+ fraction: number        (added, optional; absent when unknown)
Migration: none (no schema version; reversible: older builds drop the key on their next save, OQ-14)
Backfill:  no (a book gets a fraction at its next read, OQ-10)
Downtime:  none

Table: sync_document (document JSON, local)
+ journal.operations: { kind: 'finished', bookId, value: { finishedAt } | null }   (journal v2 shape already
                        accepted by TS and Rust validators; first local producer)
+ observed["<bookId>/finished"]: operation id   (allowed today: decode checks the key against the operation)
~ highlight tombstones may now be appended outside capture, by clear_book_highlights only
Migration: none (local document version stays 1, journal version stays 2; a stored v1 journal is
           rewritten as v2 by an empty merge before a clear, as merge already does)
Backfill:  no
Downtime:  none

Table: sync_outbox
  unchanged (kinds 'book' and 'state'; finished never goes through it)

IndexedDB minima-poc (browser preview only)
~ version 2 -> 3
+ object store marks { id: bookId, finishedAt: string | null }   (null = marked unfinished)
+ states records may carry fraction
Migration: additive onupgradeneeded; existing stores kept; reversible by ignoring the store

Native IPC surface: 49 -> 51 commands (+ list_reading_marks, + clear_book_highlights)
Journal wire format, provider objects and sync disclosure: unchanged (v2, five categories; OQ-13)
```

No breaking change: `fraction` is optional everywhere, and `finished` already had a validated wire shape.

### 5.3 Events / Messages (if applicable)

```
Event: ReaderEngine pastEnd            (in-process callback)
Payload: none (the book is the engine's)
Producer: src/lib/engine.ts
Consumers: App.svelte -> BookActions.finishFromReader
Ordering: emitted before the (no-op) turn, at most once per request; navigate's guard
          prevents overlap; a swipe counts only when atBookEnd was true at touchstart.
Idempotency: required. setFinished returns 'unchanged' when already finished, so repeated
             forward turns on the last page add nothing.

Event: journal operation <bookId>/finished
Payload: { kind: 'finished', bookId, value: { finishedAt: ISO 8601 } | null, id, parents }
Producer: PersistentJournalRepository.setFinished (local), other devices (merged)
Consumers: reading-marks.finishedOf on every device
Ordering: causal through parents; concurrent heads resolve to finished when any is non-null.
Idempotency: by operation id (journal merge is a union).

Event: journal highlight tombstones from a clear
Payload: { kind: 'highlight', bookId, highlightId, value: null, id, parents: all heads of the key }
Producer: PersistentJournalRepository.clearHighlights via clear_book_highlights
Consumers: existing highlight projection on other devices (materialization.ts)
Ordering: causal; a later or concurrent edit elsewhere follows the existing annotation rules.
Idempotency: by operation id.

Event: marks reload (UI)
Triggers: shelf publish, reader close, foreground sync finished, every book action outcome.
Ordering: a newer load supersedes an older one (sequence number in App); stale results are dropped.
```

### 5.4 Decisions taken here

The questions the orchestrator asked to decide explicitly. One "Orchestrator decision under --auto" is overturned.

1. **Storage of fraction and finished.** `fraction` goes into the reading-state payload, as proposed. `finished` does **not**: it lives only in the journal's `finished` entity, with an IndexedDB store in the preview. *Reason for overturning:* capture parents a change on the one `observed` version of its key, so a payload flag cannot supersede several finished heads (FR-20) without a race or a new multi-version record. A payload flag that already reads `null` also cannot publish an unmark of a finish received later (the payload would not change). Materializing remote finished into the payload would also need a new branch in the native `plan_live` planner. A direct, revision-checked append with the heads the reader saw avoids all three, needs no Rust struct tri-state and no native planner change, and keeps the existing "finished changes no local row" contract.
2. **Remote progress and finished reach the card** by derivation on read (`reading-marks.ts`) over the merged local journal. Neither is written into reading state, so position and pace cannot move. `projectionCandidates` skips `finished`.
3. **Multi-head unmark** is `setFinished(bookId, false, basis)`: one tombstone parented on every current head, refused as stale when the heads differ from the basis the card showed. Mark as finished needs no basis.
4. **Clear covers unobserved journal highlights** through the new guarded command, which appends one tombstone per live key (all heads as parents) together with the emptied state. Counts are exactly that set. Two separate writes were rejected because either failure order leaves a highlight deleted on one side only.
5. **End-of-book detection.** `ReaderEngine.atBookEnd()` is true when the reflowable renderer reports `atEnd` and the current section is linear (paginated and scrolled flows), or, for pre-paginated books, when the last spread is shown. `navigate` checks it before a forward turn (keys and taps, RTL already mirrored). Swipes, which foliate handles without `navigate`, are recognized by an engine touch listener on each loaded document: one touch, no selection, horizontal forward movement past a named threshold, with `atBookEnd()` true at touchstart. If the pinned fixed-layout renderer exposes no spread index, the fallback for pre-paginated books only is "a forward navigate on the last section that resolves with no relocate". The first build task is a spike that settles this against `vendor/` without changing it.
6. **Book menu in the browser preview.** The interim menu no longer depends on the materialization catalog: `bookMenuRows` always offers the mark row, the clear row when `annotated`, and the lifecycle rows only when the native catalog supplies them, so the preview gets the mark and clear rows and no removal or eviction rows. Every book card now has a menu; folder cards still have none.
7. **Leases.** Library actions take the book's mutation lease through `ReaderSessionGate.acquire` and release it in `finally` inside the same `BookActions` method. Finished does not need it for data safety (the revision check guards the document), but taking it gives FR-27 its "in use" error. The past-end mark runs under the reader session that already owns the book.
8. **Size.** Two new native commands, two new TypeScript modules, one new component. No schema version, journal version or disclosure change.

Items for the owner, already open in §8: OQ-02 (bible §6.6 interim menu rows), OQ-04 (dialog copy), OQ-13 (disclosure). Not in §8 yet: the swipe threshold is not in bible §9.2, and the error copy above is not in bible §10.
<!-- CANON GAP: bible §9.2 gives no swipe distance; the engine names one constant and ui-designer reviews it. -->
<!-- CANON GAP: bible §10 lists no copy for a busy or changed book action. -->

---

## 6. Edge Cases, Spec Impact & Help Impact

<!-- OWNER: sp-architect for all three subsections (§6.1, §6.2, §6.3).
     sp-qa MUST cover §6.1 with tests in §7.1/§7.2 but MUST NOT modify §6.2 or §6.3.
     §6.2 is conditional — see spec-impact-trigger.md for inclusion rules.
     §6.3 is conditional — see help-impact-trigger.md for inclusion rules. -->

### 6.1 Edge Cases

<!-- OWNER: sp-architect.
     States that require special handling.
     Must include at minimum: empty-state, error-state, and concurrency cases. -->

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | Empty state: the library has no books | Bible §6.6 empty state unchanged; the marks load returns nothing and starts no request beyond the two local reads. |
| EC-02 | Marks load is slow or rejects | Cards render and open at once (`ReadingProgress/none`). A rejection keeps the previous marks map; the next trigger loads again. No notice: marks are peripheral. A newer load supersedes an older one. |
| EC-03 | `location.fraction` is missing, NaN, negative, above 1 or has more than three decimals | `storedFraction` gives undefined for non-finite values and clamps and rounds the rest; nothing invalid reaches the payload or the journal (C3). |
| EC-04 | A stored payload holds a malformed `fraction` (hand-edited database) | Rust decodes it as absent: the book lists, opens and shows no bar; `list_reading_marks` reports `fraction: null` (NFR-03). The next save writes a valid value or none. |
| EC-05 | Book positioned here before this slice (no fraction), another device has one | No bar until the next read here (OQ-10, FR-07). |
| EC-06 | Book never positioned here; remote progress heads have a null fraction, or none exist | No bar. With several devices, the newest `Date.parse(readAt)` wins whatever the offsets; equal times fall back to operation ID. |
| EC-07 | Fraction 0.004 or 0.999 | `ReadingProgress/bar` shown (fraction above 0); the name says `1% read` or `99% read` (OQ-09). Fraction 0 gives `ReadingProgress/none`. |
| EC-08 | Concurrency: device A marks finished and device B marks unfinished without seeing it | Two heads, one non-null: both show `ReadingProgress/finished` after synchronizing (FR-19). |
| EC-09 | Concurrency: two devices mark finished concurrently, then one marks unfinished | The tombstone names both heads; both devices show unfinished and a later synchronization keeps it (FR-20). |
| EC-10 | Concurrency: a synchronization merges a new finished head between the card's derivation and `Mark as unfinished` | `setFinished` returns stale, nothing is written, the `action.changed` line is announced and marks reload; the book shows finished. |
| EC-11 | Concurrency: a capture or merge commits between `setFinished`'s read and its commit | The revision check fails; read and check repeat, at most 8 times, then `action.failed` with nothing written. |
| EC-12 | Error state: the book is held by a reader session, a materialization or a lifecycle action | `acquire` is deferred: `action.busy` is announced and nothing changes (FR-27). The menu closes and focus returns to the cover. |
| EC-13 | `Mark as finished` on an already finished book, or repeated forward turns on the last page | `unchanged`: no operation, no notice. |
| EC-14 | The local sync document is absent (sync never set up) or holds a v1 journal | `setFinished` creates or rewrites it as v2 through `commit_sync_snapshot`, as capture and merge do; nothing is sent until a manual synchronization with consent. A clear first runs an empty merge to rewrite a v1 journal, then plans. |
| EC-15 | Error state: the journal is at its operation or byte limit | The append throws before any write; `action.failed`; marks unchanged. |
| EC-16 | A book with no known highlight | No `Clear highlights and notes` row; if one is requested anyway, `planClear` returns null and nothing opens. |
| EC-17 | Highlights known only from the journal (projection deferred, or `annotation-conflict`) | Counted and tombstoned with every head of their key as parents (FR-21, FR-24). |
| EC-18 | One highlight with two concurrent heads, one of them already a tombstone | Counted once if any head is live; one tombstone parented on both. |
| EC-19 | Concurrency: an outbox state row for the book is pending when the clear commits | Allowed. The trigger re-stages the emptied payload; capture finds the tombstones already observed and progress unchanged, and appends nothing. |
| EC-20 | Concurrency: between opening the dialog and `Clear`, the state or revision changes (a merge, a capture) | `clear_book_highlights` returns deferred and writes nothing; `action.changed`; the dialog closes (FR-27, second row). |
| EC-21 | Concurrency: another device adds a highlight this device has not received, then this device clears | Not counted and not tombstoned; it survives everywhere (FR-25). |
| EC-22 | Concurrency: another device edits a highlight that this device clears | Two heads (tombstone, edit); the existing annotation review applies on each device (P3). |
| EC-23 | Clearing a book that is finished and positioned | Position, fraction and finished are unchanged; finished lives in another entity. |
| EC-24 | A removed or unlisted book | Not on the shelf, so no menu. `clear_book_highlights` refuses it with invalid-request. |
| EC-25 | Last section is non-linear (`linear="no"`) with no linear successor | `atBookEnd` is false there; the book is finished only from the last linear page (FR-11). |
| EC-26 | Right-to-left book | Forward is the mirrored direction for keys, taps and swipes; turning backward at the end never marks (FR-11). |
| EC-27 | Swipe on the last page: multi-touch, pinch, a selection, a mostly vertical move, or a start inside the system gesture inset | No `pastEnd`. Only a single horizontal forward swipe past the threshold counts. |
| EC-28 | Scrolled layout | Forward keys and taps at the end of the last linear section mark finished; scrolling by touch or wheel never does. |
| EC-29 | Fixed-layout book on its last spread | A forward key, tap or swipe marks finished; a jump to the last spread does not (FR-11). |
| EC-30 | Jump to the last page from Contents, a highlight or resume | No mark: `goTo` never emits `pastEnd`; only a later forward turn does. |
| EC-31 | Resume fallback is active | `reading.fraction` keeps its stored value until the fallback ends. |
| EC-32 | A position from another device is adopted | Fraction becomes that operation's fraction, or absent if it has none; finished is untouched (FR-16). |
| EC-33 | An older build saves the state | It drops `fraction` (accepted, OQ-14); finished is not affected because it is not in the payload. |
| EC-34 | Escape with the dialog open inside a series folder | Closes only `Dialog/confirm-clear`, the folder stays open, focus returns to the cover (bible §6.6 folder behaviour). |
| EC-35 | `InterimBookMenu/open` with only one applicable action | Shows that row and `Cancel`; the divider appears only before a danger row. |
| EC-36 | Browser preview | No journal and no catalog: finished in IndexedDB `marks`, clear in IndexedDB `states` under the in-process gate, no evict or remove rows, `clear.bodyLocal` text, no sync request (FR-26, NFR-02). |
| EC-37 | E-ink appearance | `ReadingProgress/bar` is a 1 px black track with a 3 px black read part; `ReadingProgress/finished` is a white disc with black edge and check; `Dialog/confirm-clear` uses a black filled `Clear` and 1.5 px black edges (NFR-05). |
| EC-38 | A row mixes cards with a bar, a check disc, no mark and folder cards | All reserve 9 px under the cover; title tops align (NFR-06). |

UI states used above (heading-derived, see §4): `ReadingProgress/none`, `ReadingProgress/bar`, `ReadingProgress/finished` (check disc, leading bottom corner, no bar), `InterimBookMenu/open`, `Dialog/confirm-clear` (Cancel focused), and the Toast-kind status line for `action.busy`, `action.changed` and `action.failed`.

### 6.2 Spec Impact

The trigger fires: this slice changes user-visible behaviour (progress and finished marks on the library, two new book actions, a destructive clear that reaches every device). No delta can be written, because the spec canon is not bootstrapped: `docs/canon/spec/` does not exist, so there is no slice to transcribe a `domain`, a `section-anchor` or an `old:` value from (`spec-impact-trigger.md` §5.2, step 1). This is a canon gap, recorded here rather than as fabricated deltas. Validator: NOT VALIDATED.

Claims for the canon bootstrap to capture (library domain):
- A book card shows a thin progress bar while the book is in progress, a check disc in the leading bottom corner when it is finished, and nothing when not started. No number is drawn; the accessible name says `N% read` or `finished`. Series folder cards show no progress.
- The card uses this device's progress, or, for a book never read here, the most recent progress from another device. Progress from another device never moves the reading position.
- A book becomes finished when the reader turns forward past its last page, or by `Mark as finished`; `Mark as unfinished` undoes it. Neither changes the position. Finished is synchronized; when devices disagree concurrently, the book is finished.
- `Clear highlights and notes` asks for confirmation with the counts and removes every highlight and note this device knows of for the book, on all devices after synchronization. Reading position and progress stay.
- The browser preview shows the marks and offers the same actions, stored locally with no synchronization.

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

<!-- OWNER: sp-qa. Which units need new tests? What behaviour must be covered? -->

Vitest has no DOM: pure modules are unit tested here and in Rust test modules; component, focus and appearance behaviour is in §7.2 (Playwright).

**Reading state and fraction**

- [ ] `reading_store` (Rust) — `fraction` 0, 0.123 and 1 round-trip through write and read; a state without it encodes to bytes identical to a pre-slice payload fixture; write paths return `invalid-request` for -0.001, 1.001, NaN, infinity and 0.1234; a stored `"x"`, `null`, 2 or `{}` decodes as absent with position, pace and highlights intact (EC-04, NFR-03)
- [ ] `materialization_store` `state_view`, `reading_states_match`, `run_adoption` (Rust) — states differing only in `fraction` do not match; adoption takes the operation's fraction and removes the old one when the operation has none (EC-32); the existing "finished changes no local row" test stays unchanged and passes
- [ ] `sync_store::apply_highlights` (Rust) — a next state that changes or drops `fraction` against expected is rejected with nothing written
- [ ] `parseReadingState`, `sameReadingState`, `native-state` decoding (TS) — `fraction` survives decode and encode; states differing only in it are unequal; a malformed stored value reads as absent
- [ ] `resume-review` adoption, `projectionCandidates` (TS) — adopted state carries the head's fraction or none (EC-32); a journal whose only new heads are `finished` yields no candidate
- [ ] `persistent.ts` capture — fraction is written into this device's progress; table over equal cfi and pace: null to 0.4 appends one operation, 0.4 to 0.5 and 0.4 to 0.4 append none, changed cfi carries the new fraction; capture never emits a `finished` operation

**Marks derivation (`reading-marks.ts`)**

- [ ] `storedFraction`, `spokenPercent` — 0.123456 gives 0.123; -1 gives 0; 7 gives 1; NaN, infinity and undefined give undefined; spoken values for 0.001, 0.004, 0.42, 0.999 and 1 are 1, 1, 42, 99, 99 (EC-03, EC-07)
- [ ] `finishedOf`, `journalMarks` — no head is not finished; a lone tombstone is not finished; one non-null head among several is finished, in either merge order (EC-08); a tombstone parented on all heads is not finished (EC-09); `annotated` is true only with a live highlight head
- [ ] `journalMarks` latest progress — newest `Date.parse(readAt)` wins across different UTC offsets; equal instants fall back to operation ID; a newest head with null or no fraction yields no bar even when an older one has a value (EC-06)
- [ ] `deriveBookMarks` — finished beats any fraction; positioned here uses the local fraction, or none, whatever remote says (EC-05); not positioned uses remote; fraction 0 gives `none`; a book with no local row but a journal `finished` or highlight head still gets an entry; inputs are not mutated; an empty input gives an empty map (EC-01)

**Actions and journal writes**

- [ ] `bookMenuRows` — table over finished, annotated and lifecycle: exactly one of `finish`/`unfinish`; `clear` only when annotated (EC-16); `divider` only before `clear` or `remove` (EC-35); `lifecycle: null` gives no `evict` or `remove` (EC-36); order as bible §6.6
- [ ] `BookActions` lease handling — `markFinished`, `markUnfinished`, `confirmClear` return `busy` on a deferred acquire with no writer call (EC-12); release exactly once after success, `stale` and a thrown error; `finishFromReader` acquires nothing
- [ ] `BookActions` outcomes — `stale` maps to `changed`; a thrown error maps to `storage`, is not retried and its text is not in the outcome; `unchanged` maps to `done` (EC-13); `planClear` with nothing to clear returns null
- [ ] `setFinished` — absent document creates a v2 one; a v1 journal is rewritten as v2 (EC-14); finish parents on every head; repeating it returns `unchanged` with no commit (EC-13); unfinish with a basis that differs from the current heads returns `stale` with no commit (EC-10); with a matching multi-head basis appends one tombstone parented on all (EC-09); one revision conflict is retried against the fresh document, eight throw with nothing written (EC-11); a journal at its operation or byte limit throws before commit (EC-15)
- [ ] `planHighlightClear` — union by highlight ID of local and live journal heads, counted once (EC-17, EC-18); note count uses the local note, else any live head; a note counts only when `note` is non-empty (§4.3); one tombstone per live key with all its heads as parents and `observed` set to it; other books' keys untouched; local never-captured highlights are counted with no tombstone; nothing known returns null (EC-16); a v1 journal is merged to v2 first (EC-14)
- [ ] `strings` `CATALOG` — every new key has English and Italian, both plural branches for highlights and notes independently (1/0, 1/1, 2/0, 42/7), the notes part absent at 0, the local body without the all-devices phrase

**End of book and preview storage**

- [ ] `engine` `atBookEnd` and forward handling — true only on the last page of the last linear section or the last spread; false at a middle chapter end and in a non-linear last section (EC-25); a forward `navigate` there emits `pastEnd` once and before the turn; backward and `goTo` never emit (EC-30); RTL forward is mirrored (EC-26)
- [ ] `engine` swipe classifier — emits only for one touch, no selection, horizontal forward movement past the threshold, started at the end and outside the gesture inset; table of multi-touch, pinch, selection, vertical, short, backward and inset starts emits nothing (EC-27); scroll and wheel never emit (EC-28)
- [ ] IndexedDB upgrade and preview writers — a version 2 database with books and states opens as 3 with every record unchanged; `marks` round-trips `finishedAt` and null; clear empties highlights and keeps cfi, pace and fraction

### 7.2 Integration tests

<!-- OWNER: sp-qa. -->

Rust cases run against a temporary SQLite database. Playwright cases run on Chromium and WebKit with a faked `__TAURI_INTERNALS__` and prove nothing about native behaviour.

**Native commands**

- [ ] `list_reading_marks` — success: one item per listed book with a state row, correct `positioned`, `fraction` and highlight count; removed books and books without a row are absent; empty library returns `[]` (EC-01). Error: no store gives `runtime-unavailable`; a failing query gives `storage-error`; a malformed payload gives a neutral item beside healthy ones (EC-04). The call changes no table and succeeds with `books.data` and `sync_document` content made unreadable
- [ ] `clear_book_highlights` success — payload equals expected with `highlights: []` and every other field byte-equal; document stored; revision +1; one coalesced `state` outbox row replaces an older pending row that still held highlights (EC-19); finished heads and progress operations untouched (EC-23)
- [ ] `clear_book_highlights` deferred — stale revision, state differing from expected (including only `fraction`) and SQLite contention each return `deferred` and leave payload, document, revision and outbox unchanged (EC-20)
- [ ] `clear_book_highlights` rejection (security boundary) — untrusted window; missing, released, other-book or reader lease (`stale-session`); malformed `bookId`; removed or unknown book (EC-24); document over the byte limit or not version 1; duplicate or non-UUID tombstone ids; and documents that add a non-highlight operation, a non-null value, another book's key, missing or extra parents, omit a live key, change another `observed` entry or `deviceId`, or rewrite an existing operation. Each writes nothing and returns a fixed category with no path, SQL or annotation text
- [ ] `clear_book_highlights` atomicity — a trigger-forced failure after the first write rolls back state, document and revision
- [ ] `planHighlightClear` output to `clear_book_highlights` — a committed JSON fixture produced by the TS planner (multi-head, journal-only highlight, note) is asserted by a Vitest test and accepted by the Rust validator
- [ ] Command registration — 51 commands in `generate_handler!`, `build.rs`, capabilities and permissions (`lib.rs` tests, `scripts/native-config.test.mjs`)
- [ ] Persistence across restart and saves — reopen the store: `fraction` and the `finished` operation are present; a later leased save and a resume adoption keep finished (EC-32)

**Two-device journal (in-memory storage and fake provider)**

- [ ] `engine` cycle, fraction and finished — publish, merge on B, card derivation shows them; B's cfi, pace and outbox are unchanged and B's next publication adds no operation
- [ ] `engine` cycle, conflicts — concurrent finish and unfinish converge to finished in both sync orders (EC-08); concurrent finishes then unfinish stays unfinished after two more cycles (EC-09)
- [ ] `engine` cycle, clear — tombstones remove highlights on B and stay removed; a highlight A never received survives (EC-21); a concurrent edit on B enters annotation review (EC-22); capturing A's post-clear outbox row appends no operation, including when only journal highlights existed
- [ ] `engine` cycle, failure — a provider error or timeout during publish keeps the local finished and tombstone operations, and the next successful run publishes each once
- [ ] Older-build state (no `fraction`) captured after this slice — no crash, finished unaffected (EC-33)

**Library and reader UI (`e2e/`)**

- [ ] Shelf with `list_reading_marks` held, then rejected — every card renders and opens (NFR-01); the rejection keeps the previous marks with no notice; an older reply arriving after a newer one is ignored (EC-02)
- [ ] Relocate to saved state — the saved state carries the rounded fraction; while resume fallback is active the stored fraction is unchanged (EC-31)
- [ ] Past end, preview runtime with a short reflowable fixture — separate key, tap and swipe cases each show the disc on return; turning to the last page, a Contents jump and a backward turn do not (EC-30); repeated forward turns write once (EC-13)
- [ ] Past end variants — RTL book (EC-26), scrolled layout keys against touch scroll (EC-28), fixed-layout last spread against a jump to it (EC-29), non-linear last section (EC-25)
- [ ] Menu actions, failures — a held lease, a rejected write and a `deferred` clear each announce the matching line once in `role="status"`, leave marks unchanged, close the menu and focus the cover; no injected database or provider text is rendered (EC-12, EC-20)
- [ ] `ConfirmDialog` — Cancel focused; Enter or Space on each button; focus stays in the modal; Escape inside a series folder closes only the dialog (EC-34); a title containing `<img onerror>` markup renders as literal text
- [ ] Privacy — display, mark, unmark and clear record 0 provider and HTTP requests and no sync command (NFR-02)
- [ ] Appearance and size — in Paper, Night and E-ink: computed colours of bar, disc, menu rows and dialog come from bible tokens; E-ink values are only `#000000`/`#FFFFFF` (EC-37); 3:1 contrast in Paper and Night; new controls at least 48 × 48 px (NFR-04, NFR-05)
- [ ] Layout — title tops within a row with bar, disc, no mark and folder card differ by 0 px (EC-38, NFR-06)
- [ ] Browser preview — real IndexedDB: mark, unmark, clear and reload persist; no evict or remove rows; local dialog text (EC-36)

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

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | An unfinished book with fraction 0.42 | The grid is shown in Paper, Night and E-ink | A bar 6 px below the cover, as wide as it, has a 3 px rounded `page.rule` track filled 42% in `page.ink` (E-ink: 1 px black track, 3 px black part), per bible §6.6 "Reading progress" | `e2e/library-grid.spec.ts` (card layout, accessible name) |
| FR-01 | A series of two books, one in progress | The series folder screen is opened | The in-progress card shows the same bar as in the grid, per bible §6.6 |  |
| FR-02 | A book never opened, and a book read before this slice with no stored fraction | The grid is shown | Neither card has a bar or disc, both keep the 9 px gap of bible §6.6, and no book is opened to compute a fraction |  |
| FR-02 | A book with no stored fraction | It is opened, a page past the first is reached and the reader returns to the library | The card shows a bar |  |
| FR-03 | A finished book with a stored fraction of 0.8 | The grid and folder screen are shown | A 28 px `page.card` disc with a 1 px `page.rule` edge (E-ink: white, black edge and icon) and a check line icon sits in the leading bottom corner, with no bar, per bible §6.6 |  |
| FR-03 | A right-to-left interface direction and a finished book | The grid is shown | The disc is in the leading (right) bottom corner |  |
| FR-04 | Books at 0.42, 0.0004, 0.001, 0.999 and one finished | Cards are read by assistive technology | Names include `42% read`, no wording (0.000), `1% read`, `99% read` and `finished` as in bible §10, and no percentage is visible | `e2e/library-grid.spec.ts` (card layout, accessible name) |
| FR-04 | A not-started book | Its accessible name is read | It includes neither `read` nor `finished` wording |  |
| FR-05 | A series whose books are all finished or in progress | The grid is shown | The folder card (bible §6.6 "Series folders") has no bar or disc and its name has no progress wording |  |
| FR-05 | The same folder | Its screen is opened | Each book card inside shows its own mark |  |
| FR-06 | A position whose engine fraction is 0.123456 | Progress is saved | The stored fraction is 0.123 |  |
| FR-06 | The engine reports a value outside 0..1, or none | Progress is saved | An out-of-range value is clamped, an absent one stores no fraction, and the position is saved normally |  |
| FR-07 | This device is at 0.2; another device reports 0.7 with a later `readAt` | The card is shown after synchronization | The bar shows 20% |  |
| FR-07 | This device has read the book but has no stored fraction; another reports 0.7 | The card is shown | No bar is shown until the next read here |  |
| FR-08 | A book never read here; devices report 0.3 (older) and 0.6 (newer) | The card is shown after synchronization | The bar shows 60% |  |
| FR-08 | A book never read here; the latest remote progress carries no fraction or a malformed one | The card is shown | No bar is shown and the book is still listed and openable |  |
| FR-09 | This device is at position P; another device is further ahead | Synchronization runs and marks are shown | Position P and reading pace are unchanged |  |
| FR-09 | A book never read here showing another device’s bar | It is opened and closed without a resume decision | The other device’s position is not adopted as this device’s position |  |
| FR-10 | The last page of a reflowable book is shown | The reader turns forward by tap, key or swipe (one test each) | The book is finished and its card shows the check disc on return |  |
| FR-10 | The last page of a fixed-layout book is shown | The reader turns forward | The book is finished |  |
| FR-11 | The reader is one page before the end | A forward turn shows the last page and the book is closed | The book is not finished |  |
| FR-11 | The reader is at the end of a middle chapter, or on the last page after a jump from Contents or a highlight | A forward turn at the chapter end, a jump or a backward turn happens | The book is not finished |  |
| FR-12 | An unfinished book | `Mark as finished` is chosen from the menu opened by long press, right-click or menu key | No confirmation appears, the menu closes, focus returns to the cover and the check disc shows; the menu is the `page.card` menu of bible §6.6 "Interim book menu" | `e2e/library-grid.spec.ts`, `e2e/materialization-lifecycle.spec.ts` (book menu rows, first focus) |
| FR-12 | A finished book | Its menu is opened | `Mark as finished` is absent |  |
| FR-13 | A finished book with fraction 0.8 | `Mark as unfinished` is chosen from the bible §6.6 interim menu | No confirmation appears, the disc disappears and the bar shows 80% | `e2e/library-grid.spec.ts`, `e2e/materialization-lifecycle.spec.ts` (book menu rows, first focus) |
| FR-13 | An unfinished book | Its menu is opened | `Mark as unfinished` is absent |  |
| FR-14 | A book at position P, fraction 0.5, with highlights and notes | It is marked finished, then unfinished | Position, fraction, highlights and notes are identical to the start |  |
| FR-14 | A never-opened book | It is marked finished, then unfinished | It has no position and shows no mark |  |
| FR-15 | A finished book | It is opened, earlier pages are read and it is closed | It is still finished and has no bar |  |
| FR-15 | A book just marked unfinished whose position is on the last page | It is opened and closed without a forward turn | It stays unfinished |  |
| FR-16 | A finished book with a stored fraction | The app restarts and a later reading save happens | Fraction and finished state are still present (native and IndexedDB stores) |  |
| FR-16 | A finished book with a pending resume choice from another device | The other position is adopted | The finished state remains and the fraction is that of the adopted progress, or absent if it has none |  |
| FR-17 | A book read and marked finished offline | Manual synchronization runs | The journal holds progress with the fraction and a `finished` value with `finishedAt` |  |
| FR-17 | A published finished book marked unfinished, and a book never marked | Synchronization runs | The first publishes a `finished` tombstone; the second publishes no `finished` entry |  |
| FR-18 | Device A marks a book finished and synchronizes | Device B synchronizes | The card on B shows the check disc; after A unmarks and both synchronize, B shows none; the position on B never changes |  |
| FR-18 | B has just applied the change from A | B prepares its next publication | No new `finished` change is produced |  |
| FR-19 | A and B change the same book concurrently, one to finished and one to unfinished | Both synchronize, in either order | Both show finished |  |
| FR-19 | A marks finished, B receives it and then marks unfinished | Both synchronize | Both show unfinished (a later change is not a conflict) |  |
| FR-20 | A book with concurrent finished values from two devices | `Mark as unfinished` is chosen and synchronization runs twice | The book stays unfinished |  |
| FR-20 | The same book unmarked on A | B synchronizes | B shows unfinished |  |
| FR-21 | A book with highlights known only from the synchronized journal | Its menu is opened | `Clear highlights and notes` is shown after a `page.rule` divider in `chrome.danger`, above `Remove from library` when present, per bible §6.6 | `e2e/library-grid.spec.ts`, `e2e/materialization-lifecycle.spec.ts` (book menu rows, first focus) |
| FR-21 | A book with no highlight, or whose highlights are all removed | Its menu is opened | The row is absent, not disabled |  |
| FR-22 | A book with 42 highlights, 7 of them with a note | `Clear highlights and notes` is chosen | A modal titled `Clear 42 highlights and 7 notes?` with text `They are removed from “<title>” on all your devices. This can’t be undone. Your reading position stays.` shows `Cancel` (focused) and `Clear` (`chrome.danger`), matching the bible §6.7 Dialog and the confirm-clear mockups in Paper, Night and E-ink (E-ink: black filled `Clear`, 1.5 px black edges) |  |
| FR-22 | A book with 1 highlight and no notes | The dialog opens | The title is `Clear 1 highlight?` |  |
| FR-23 | The clear dialog is open | `Cancel` is activated or Escape pressed | Highlights, notes and journal are unchanged, only the dialog closes (bible §9.3) and focus returns to the cover |  |
| FR-23 | The clear dialog is open inside a series folder | Escape is pressed once | The dialog closes and the folder stays open, per bible §6.6 "Folder behaviour" |  |
| FR-24 | A finished book with a position, a fraction and highlights with notes | `Clear` is confirmed | The book has no highlight or note after reopening; position, fraction and finished state are unchanged |  |
| FR-24 | Two books with highlights | One is cleared | The other keeps all its highlights and notes |  |
| FR-25 | A cleared book on A whose highlights B holds | Both synchronize | B shows none of the cleared highlights, progress is unchanged on both, and another synchronization does not bring them back |  |
| FR-25 | B adds a highlight that A has not yet received, then A clears | Both synchronize | The unseen highlight survives on both devices |  |
| FR-26 | The browser preview with a partly read book that has highlights | Both mark actions and clear are used and the page reloads | Marks, menu rows and dialog of bible §6.6 work and persist; the dialog text omits `on all your devices` |  |
| FR-26 | The browser preview | The menu of a book is opened | No removal or eviction row that needs the native catalog is offered, and no sync request occurs |  |
| FR-27 | The book is held by another reader session or mutation, or storage rejects the write | Mark, unmark or a confirmed clear is attempted | An error message is announced and marks, highlights and notes are unchanged |  |
| FR-27 | A highlight changes between opening the dialog and confirming | `Clear` is confirmed | Nothing that was not counted is removed; if the counted set can no longer be cleared, an error is shown and nothing changes |  |
| FR-28 | The string catalog | Every new key is checked | English and Italian entries exist with singular and plural forms, matching bible §10 where it lists them (`Letto al 42%`, `letto`) |  |
| FR-28 | A device set to Italian | The new menu rows and dialog are shown | They appear in English, as plain menu and dialog text per bible §6.6 |  |
| FR-01 | A finished book with fraction 0.8, and an unfinished book whose stored fraction is malformed | The grid is shown | Neither card draws a `ReadingProgress/bar`; both are listed and open |  |
| FR-07, FR-08, FR-15, FR-18, FR-19 (canon) | A mark that comes from local progress, another device or a synchronized `finished` value, or survives a reread | The card is shown in Paper, Night and E-ink | It is exactly `ReadingProgress/bar`, `ReadingProgress/finished` or `ReadingProgress/none` of bible §6.6 "Reading progress", with no source indicator or visible number |  |
| FR-10, FR-11 (canon) | The reader turns forward past the last page | The reader returns to the library | The card shows the bible §6.6 check disc; no toast, dialog or new control appeared in the reading view |  |
| FR-14, FR-24 (canon) | A marked book is unfinished or cleared | The grid is shown | The card shows the `ReadingProgress` state that matches its unchanged fraction and finished value, per bible §6.6 |  |
| FR-25 (canon) | Highlights removed by a clear on another device | The library is shown after synchronization | The menu omits `Clear highlights and notes` (bible §6.6: rows that do not apply are left out) and no notice is added |  |
| FR-27 | A mark or clear fails as busy, changed or storage | The outcome is shown in each appearance | One line appears in the library status region as the bible §6.7 Toast kind (`role="status"`), with the §5.1 copy, and nothing is retried |  |

---

## 8. Open Questions

<!-- All agents may append to this section. No agent removes another's entries.
     Mark resolved items with [RESOLVED] and the resolution, do not delete them. -->

- [ ] **OQ-01** — [ASSUMED] Scope includes `Clear highlights and notes`, taken from the owner’s earlier slice definition.
- [ ] **OQ-02** — [ASSUMED] Actions join the interim book menu in bible §6.6 order (`Mark as finished` or `Mark as unfinished`, `Remove downloaded copy`, divider, `Clear highlights and notes`, `Remove from library`, `Cancel`). The full sheet, its header with state and counts, row icons, `Export…` and `Removed books` stay out. The bible §6.6 "Interim book menu" paragraph needs the new rows.
- [ ] **OQ-03** — [ASSUMED] The clear confirmation is a modal dialog as in the confirm-clear mockups and bible §6.7; the interim removal actions keep their inline panel unchanged.
- [ ] **OQ-04** — [ASSUMED] Dialog copy follows the confirm-clear mockups. Bible §6.6 gives `Clear 42 highlights and 7 notes on all devices?` and AGENTS.md says the bible wins over an image, but the task asks for the mockups. Owner to confirm and align the bible.
- [ ] **OQ-05** — [ASSUMED] With zero notes the title omits the notes part. A note is a highlight with non-empty note text; counts use singular and plural forms.
- [ ] **OQ-06** — [ASSUMED] The browser preview dialog omits `on all your devices`, because nothing is synchronized there. The native app keeps the full sentence even when sync is not set up.
- [ ] **OQ-07** — [ASSUMED] Clear covers every highlight this device knows of (local and synchronized journal) and exactly those are counted. Highlights not yet received survive. A concurrent edit of a cleared highlight on another device follows the existing highlight conflict rules (P3).
- [ ] **OQ-08** — [ASSUMED] Opening or reading a finished book keeps it finished; only `Mark as unfinished` clears it.
- [ ] **OQ-09** — [ASSUMED] The spoken percentage is a whole number limited to 1..99 for an unfinished book with a bar.
- [ ] **OQ-10** — [ASSUMED] A book read on this device without a stored fraction shows no bar even if another device has one; it gets a bar at its next read. There is no backfill.
- [ ] **OQ-11** — [ASSUMED] Continue reading gets no bar or disc (none in bible §6.6 or the mockups).
- [ ] **OQ-12** — [ASSUMED] The browser preview gets the same local actions without sync. New strings are English and Italian in the catalog and the app stays English.
- [ ] **OQ-13** — [ASSUMED] No sync disclosure change: finished is reading state under the existing categories, although it is per book and not per device. Owner to confirm, since any change to what is sent needs a new disclosure version.
- [ ] **OQ-14** — [ASSUMED] Older app builds drop the new reading-state fields on their next save (local downgrade only), and this is acceptable.
- [ ] **OQ-15** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] AC-33 (bar on a book that is not on the device) cannot be shown because such books are not listed; the discovery and availability slice owns it. FR-08 here covers only listed books never read on this device.
- [ ] **OQ-16** — No installed-package, device or live-provider run is part of this slice; synchronization behaviour is proven with injected or fake providers only. Done also requires a `ui-designer` audit of Paper, Night and E-ink against the `library-grouped-*`, `series-folder-*`, `book-actions-*` and `confirm-clear-*` mockups.
- [ ] **OQ-17** — [TESTABILITY, resolve before the clear tasks] A book never opened on this device can have journal-only highlights and no `reading_states` row (FR-21, EC-17). §5.1 declares `clear_book_highlights` `expected: ReadingState` as non-null and writes `payload := expected`; it does not say whether `expected` may be null, or whether the command then creates a row or only the document. Proposed: accept null, write the document and revision only; add that case to the §7.2 success and fixture tests.
- [ ] **OQ-18** — §5.1 and §4.3 say the state trigger stages an outbox row on clear, but it fires only when the payload changes, so a journal-only clear stages none (the tombstones still publish from the document). EC-19 "appends nothing" also does not hold for a highlight whose `observed` operation is live while every current head is already a tombstone: a later capture adds one redundant tombstone. Tests assert the actual trigger behaviour.
- [ ] **OQ-19** — [TESTABILITY] The swipe distance and gesture inset (EC-27) have no stated values; boundary tests use the named engine constants. The fixed-layout cases (FR-10, EC-29) depend on the §5.4 spike: if the fallback "no relocate" is used, the swipe path for fixed layout must be confirmed.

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
