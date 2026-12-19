> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Library UI slice 1: local library grid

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
**Archived-date**: 2026-12-19
**Spec ref**: `docs/specs/sp-20261219-library-grid-grouping-spec.md`

---

## 1. Context

Slice 1 of the library UI: grouping and sorting through a `View` sheet, series folders, stored enriched metadata reaching the UI without ever delaying the shelf, three book menu fixes and a small EN+IT catalog. Requirements, contracts and edge cases live in the spec; the assessment is in `docs/specs/sp-20261219-library-grid-grouping-assessment/`. The assessment's ordering is followed: data path first, then `BookCard` and `Sheet`, then grid, View sheet and folder screen. No new IPC command, schema version or network path. No Help Impact wave (the spec has no §6.3).

Every UI task reads `docs/canon/ui-design-bible.md` §6.6 (and §6.3.1, §9.3, §10, §11 as relevant), `docs/references/README.md` with the pages it points to, and the matching mockups in Paper, Night and E-ink, and names them in its report. The bible wins over a mockup image, except the folder subtitle and captions, which the owner approved as drawn (OQ-03; bible updated in TASK-16).

> ⚠️ Spec gaps (non-blocking; planned on the spec's stated assumption): OQ-22 confirmation wording keeps today's behaviour; OQ-23 undated books under `Author` sort keep the existing `library-view.ts` order; OQ-27 the real native reply is not exercised end to end; OQ-08 Android system back is not handled. Spec §6.2 writes no spec delta because no spec canon exists.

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
    T01 --> T06
    T03 --> T06
    T01 --> T07
    T01 --> T08
    T07 --> T09
    T08 --> T09
    T04 --> T10
    T05 --> T10
    T06 --> T10
    T09 --> T10
    T10 --> T11
    T11 --> T12
    T12 --> T13
    T13 --> T14
    T14 --> T15
    T14 --> T16
    T14 --> T17
    T15 --> T18
    T16 --> T18
    T17 --> T18
    T02 --> T19
    T18 --> T19
```

---

## 3. Execution Waves

`src/App.svelte` and `src/style.css` are changed by one task at a time. Playwright builds the whole tree on port 4173, so no two Playwright tasks share a wave.

### Wave 1 — Contracts and pure foundations (data path tech debt first)

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Library read type and IPC reply decoding (TypeScript contract) | ✓ | — |
| TASK-02 | Extend `list_library` with per-column decoded enriched fields | ✓ | — |
| TASK-03 | Add the folded-name `key` to series cards | ✓ | — |
| TASK-04 | Device-local library view preference | ✓ | — |
| TASK-05 | English and Italian string catalog | ✓ | — |

### Wave 2 — Mapper and refresh schedule

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-06 | Row-to-`LibraryBook` mapper | ✓ | TASK-01, TASK-03 |
| TASK-07 | Reload ordering and single-flight metadata fill | ✓ | TASK-01 |

### Wave 3 — BookCard extraction and menu defects

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-08 | Extract `BookCard` and fix the three book menu defects | — | TASK-01 |

### Wave 4 — Refresh wiring

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-09 | Wire `libraryRefresh` into App: shelf never waits, fills regroup, no stale list | — | TASK-07, TASK-08 |

### Wave 5 — Grouped grid

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-10 | `LibraryGrid`: grouped and sorted shelf | — | TASK-04, TASK-05, TASK-06, TASK-09 |

### Wave 6 — View sheet

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-11 | `Sheet` and `ViewSheet` behind the `View` button | — | TASK-10 |

### Wave 7 — Series folders

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-12 | Series folder card and full-screen `SeriesFolder` | — | TASK-11 |

### Wave 8 — Folder flows and Escape

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-13 | Flows, notices and Escape layering inside an open folder | — | TASK-12 |

### Wave 9 — Dissolution and focus

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-14 | Folder dissolution and focus restore chain | — | TASK-13 |

### Wave 10 — Cross-cutting checks and docs

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-15 | Cross-cutting accessibility, appearance, privacy and locale checks | ✓ | TASK-14 |
| TASK-16 | Update the UI design bible §6.6 and §10 | ✓ | TASK-14 |
| TASK-17 | Update architecture, DEVELOPMENT.md and AGENTS.md status | ✓ | TASK-14 |

### Wave 11 — ui-designer audit

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-18 | `ui-designer` conformance audit in Paper, Night and E-ink | — | TASK-15, TASK-16, TASK-17 |

### Wave 12 — Final gates

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-19 | Full quality gates, one suite at a time | — | TASK-02, TASK-18 |

---

## 4. Tasks

### TASK-01 — Library read type and IPC reply decoding (TypeScript contract)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-01, FR-02, FR-09, NFR-03 (spec 5.1.2)
**Files in scope**: `src/lib/model.ts`, `src/lib/native-library.ts`, `src/lib/native-library.test.ts`, `src/lib/library-repository.ts`, `src/lib/library-repository.test.ts`, `src/lib/storage.ts`, `src/lib/storage.test.ts`, `src/lib/sync/local-book-conflict.ts`, `src/lib/sync/remote-book-conflict.ts` (only to pass `metadataOf` where a listed row is written or compared)
**Agent**: typescript-engineer
**Tech context**: IPC trust-boundary decoding, additive type widening

**Description**:
Add `CatalogAuthor` and `LibraryEntry extends BookMetadata` to `model.ts`. `listLibrary()` decodes per spec 5.1.2: identity fields strict, each enriched field bounded and nulled on its own, unknown keys dropped. `LibraryStore.list` / `LibraryService.list` / `listBooks` return `LibraryEntry[]`; the browser store returns six `null`s (no IndexedDB version bump); `getMetadata` returns exactly four keys. `BookMetadata` is unchanged. Out: Rust, App.svelte.

**Test to write first** (TDD):
```
native-library.test.ts
- full row round-trips; a four-key row decodes with six null values; extra key "x" is not copied
- per field: titleSort 4097 units, series 1025, 33 authors, one author with blank sort, seriesIndex NaN/Infinity, published "1813-13-99x", language "en us" -> that field alone null, sibling row unaffected
- one row with bad id or filename without .epub -> whole list rejects 'storage-error', no native text
library-repository.test.ts
- preview record -> {id,title,author,filename} plus six nulls
- getMetadata(enriched entry): Object.keys is exactly id,title,author,filename
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] Writers and compare-and-swap rows never receive an enriched field
- [x] Scoped tests only: `npx vitest run src/lib/native-library.test.ts src/lib/library-repository.test.ts src/lib/storage.test.ts src/lib/sync`; `npm run check` shows no error in files in scope

---

### TASK-02 — Extend `list_library` with per-column decoded enriched fields

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-01, FR-02, NFR-02, NFR-03 (spec 5.1.1)
**Files in scope**: `src-tauri/src/library_store.rs`, `src-tauri/src/reading_store.rs` (test assertion on `list()` only)
**Agent**: tauri-expert
**Tech context**: Rust, rusqlite ValueRef decoding, serde flatten; no new command, no schema change

**Description**:
Add the six columns to `LIBRARY_LIST_SELECT`, add `LibraryEntry` and `CatalogAuthor`, return `Vec<LibraryEntry>` from `list()` and the command, decoding each column per the spec 5.1.1 table. `BookMetadata`, `lib.rs`, `build.rs` and capabilities stay unchanged. The SELECT must not contain `data` or `blob`.

**Test to write first** (TDD):
```
filled row: six values returned unchanged, published '0101-01-01' passed through, entry.book == fixture
all-NULL row (also metadata_checked='failed'): six None, row listed
one corrupt column per case beside a good row: bad JSON, [], 33 authors, blank sort, 1025-byte name/series, 4097-byte title_sort, published '1813-13-99x', series_index 9e999 or text, language with space/'<'/36 bytes -> only that field None, call Ok
BLOB x'00' and CAST(x'ff' AS TEXT) -> None; exact limits (4096, 1024, 35, 32) accepted
serialized JSON keys exactly id,title,author,filename,titleSort,authors,published,series,seriesIndex,language (null when absent)
import + backfill -> listed row carries EPUB title sort, authors, date, series, position, language; removed/absent books excluded; listing adds no outbox row
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `list_library_never_selects_or_changes_publication_blob` passes unmodified
- [x] Scoped run only: `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked library_store::` and `reading_store::`; rustfmt applied only to touched code

---

### TASK-03 — Add the folded-name `key` to series cards

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-22, FR-16, FR-24 (spec 5.1.4)
**Files in scope**: `src/lib/library-view.ts`, `src/lib/library-view.test.ts`
**Agent**: typescript-engineer
**Tech context**: pure module, additive type change

**Description**:
Series card becomes `{kind:"series", key, name, books}` with `key = fold(name)`. No other behaviour change; add the missing coverage from spec 7.1. Existing cases keep passing.

**Test to write first** (TDD):
```
books with series 'Little Women', 'little women ', 'Líttle Women' -> one card, one key, lead book's name; series '   ' -> ordinary cards
descending with sortBy author and title reverses cards within a group only; group and folder member order unchanged
indexes -1,0,1.5,2,3,3,100000,null -> ascending, ties by sort title, null last, for every LibraryView
year grouping puts a folder under its lead book's year; cross-author series sits under the lead's first author
[] -> no groups; all dates/series null -> one unknown-year group, no folder
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] Scoped run: `npx vitest run src/lib/library-view.test.ts`

---

### TASK-04 — Device-local library view preference

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-20, FR-21 (spec 5.1.6)
**Files in scope**: `src/lib/library-view-preference.ts` (new), `src/lib/library-view-preference.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: localStorage preference, pattern of appearance.ts

**Description**:
`LIBRARY_VIEW_KEY = "minima.library-view.v1"`, `normalizeLibraryView`, `loadLibraryView`, `saveLibraryView` with the spec 5.1.6 contract. Not part of `SettingsRepository`.

**Test to write first** (TDD):
```
every valid {groupBy,sortBy,descending} survives a round-trip
null, array, string, groupBy:'foo' with sortBy:'title' -> bad field takes default, valid field kept; descending:'yes' -> false; extra keys dropped
missing key, invalid JSON, throwing getItem -> default, no throw
save writes only the three keys; a throwing setItem propagates
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] Scoped run: `npx vitest run src/lib/library-view-preference.test.ts`

---

### TASK-05 — English and Italian string catalog

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-37, FR-38 (spec 5.1.9)
**Files in scope**: `src/lib/strings.ts` (new), `src/lib/strings.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: i18n catalog, Intl.PluralRules, Intl.NumberFormat

**Description**:
`LibraryStrings`, `CATALOG.en/it`, `UI_LANGUAGE = "en"`, `strings`. Wording from bible §10, else spec OQ-01 and 5.4 A-03. Existing app strings are not moved.

**Test to write first** (TDD):
```
both languages define the same keys, every value/formatter non-empty
books(1)='1 book', books(2)='2 books', IT '1 libro' / '2 libri'; booksInLibrary and libraryHeading for 0,1,2 ('Library · 6 books' / 'Libreria · 6 libri')
bookNumber(1.5) = 'Book 1.5' / 'Libro 1,5'
with navigator.language stubbed to 'it-IT', strings.view === 'View'
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] Scoped run: `npx vitest run src/lib/strings.test.ts`

---

### TASK-06 — Row-to-`LibraryBook` mapper

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: TASK-01, TASK-03
**Spec refs**: FR-03, FR-04, FR-09 (spec 5.1.3)
**Files in scope**: `src/lib/library-entry.ts` (new), `src/lib/library-entry.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: pure mapping with fallbacks

**Description**:
`toLibraryBook(entry)` per the spec 5.1.3 table: title-sort and author fallbacks, `0101` as no date.

**Test to write first** (TDD):
```
stored titleSort/authors win; titleSort null -> title; authors null or [] with author 'Jane Austen' -> [{name,sort:'Jane Austen'}]; author '   ' -> []
published '0101', '0101-01', '0101-01-01', null -> null; '0100', '1010', '1813-01-01' kept
series and seriesIndex 0 copied unchanged
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] Scoped run: `npx vitest run src/lib/library-entry.test.ts`

---

### TASK-07 — Reload ordering and single-flight metadata fill

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-05, FR-06, FR-07, FR-08 (spec 5.1.5)
**Files in scope**: `src/lib/library-refresh.ts` (new), `src/lib/library-refresh.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: async ordering, cancellation, injected ports; no Svelte or storage imports

**Description**:
`libraryRefresh(ports)` with `reload()` and `requestFill()` exactly per 5.1.5, TSDoc stating the generation invariant, queue bound of one and cancellation. Drive ordering with hand-resolved promises, no sleeps.

**Test to write first** (TDD):
```
reloads resolved in reverse order: only the newer list published; older stays pending until the newer publishes, then 'superseded'; superseded rejection -> 'superseded', failed not called
newest reload rejects -> rejects with list error, publish not called
updated>0 -> one re-list; updated=0 or undefined -> none; rejected fill -> failed('fill') and re-list; failing re-list -> failed('list'); requestFill never rejects
three requestFill during a held drain: same promise, never two fill calls, exactly one follow-up (also after a rejected first drain); later call starts a new drain
isCancelled() true -> no follow-up, no publish; fill receives the same predicate
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] Scoped run: `npx vitest run src/lib/library-refresh.test.ts`

---

### TASK-08 — Extract `BookCard` and fix the three book menu defects

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: no
**Depends on**: TASK-01
**Spec refs**: FR-29, FR-32, FR-33, FR-34, NFR-05 (spec 5.1.7 Book menu, 5.1.10 escapeInner)
**Files in scope**: `src/BookCard.svelte` (new), `src/App.svelte`, `src/style.css`, `e2e/library-grid.spec.ts` (new, with the fake `__TAURI_INTERNALS__`)
**Agent**: ui-designer
**Tech context**: Svelte 5 component, pointer/keyboard handling, fixed-position menu

**Description**:
Move card markup and the existing menu from App into `BookCard` (props per 5.1.7); render it through an App `bookCard` snippet in the current flat shelf. `longPressed` local and reset on pointerdown; focus into menu; Escape and outside tap; placement clamped on both axes with resize/scroll follow. Add `escapeInner()` in App (menu, confirmation, resume) used by `key()`, with `onLifecycleKeydown` returning early on `defaultPrevented`. Keep `.shelf`, `.book`, `.library-row`, list name `Library`, `book-title-<id>`. The new spec file mock must return enriched rows, hold/release/reject `list_library` and `backfill_catalog_metadata`, record commands and throw on unknown ones.

**Test to write first** (TDD):
```
mouse hold 500 ms, release over the menu, click another book -> opens on first click; same by touch
menu open -> focus on first enabled action (Cancel when all disabled); Escape -> closed, focus on cover
outside pointerdown+click -> only menu closes, no book opens; a following click opens normally
Tab out of the open menu, Escape -> menu closes, focus on cover
at 360, 390, 900 px, 1st and 3rd/last column in the last visible row, RTL title -> menu rect inside [16, innerWidth-16]x[16, innerHeight-16], scrollWidth <= clientWidth, targets >= 48 px
right-click and keyboard 'Book actions' show the same evict/remove actions and disabled conditions as before
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npx playwright test e2e/library-grid.spec.ts --project=chromium` and `--project=webkit`, run one after the other; if WebKit cannot run, report it as not verified, never as passed
- [x] `e2e/materialization-lifecycle.spec.ts`, `covers.spec.ts`, `accessibility.spec.ts` pass unmodified
- [x] `npm run check` clean
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-09 — Wire `libraryRefresh` into App: shelf never waits, fills regroup, no stale list

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: no
**Depends on**: TASK-07, TASK-08
**Spec refs**: FR-05, FR-06, FR-07, FR-08, NFR-01
**Files in scope**: `src/App.svelte`, `e2e/library-grid.spec.ts`, `e2e/native-storage.spec.ts` (drain test name/comment and listing order only)
**Agent**: tauri-expert
**Tech context**: WebView/IPC ordering, Svelte 5 lifecycle

**Description**:
`books` becomes `LibraryEntry[]`, written only by the `publish` port. Mount `reload().then(requestFill)`; `closeBook` calls `requestFill` after `stopReader`; `refreshLibrary` awaits `reload()` then requests a fill without awaiting; `importFile` looks the book up after `reload()` with the `outcome.book` fallback; conflict resolve re-lists instead of splicing; writers get `metadataOf(entry)`; `destroyed` is `isCancelled`; fill failure shows `BACKFILL_FAILED_MESSAGE`; replace the stale comment.

**Test to write first** (TDD):
```
backfill held -> every card and Continue reading visible and enabled, a book opens
list rejects at mount -> fixed storage notice, empty shelf, no backfill command; later reload rejects -> shown books stay
updated>0 -> second list_library and new titles shown; partial then 'fail' -> fixed message and filled books shown
import (leased, skipped), return to library -> release_book_lease precedes next backfill call; same after sync run and lifecycle download
reader close + two refreshes during a held drain -> exactly one follow-up, never two outstanding
hold post-fill list, confirm removal, resolve newer first and held last -> removed book stays gone
superseded removal/import reload -> focus on a connected element after newer publish
conflict resolve -> re-listed; open book or reload page during held drain -> no page error
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npx playwright test e2e/library-grid.spec.ts --project=chromium` and `--project=webkit`, run one after the other; if WebKit cannot run, report it as not verified, never as passed
- [x] `e2e/native-storage.spec.ts`, `catalog-conflict.spec.ts`, `files.spec.ts` pass
- [x] `npm run check` clean
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-10 — `LibraryGrid`: grouped and sorted shelf

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: no
**Depends on**: TASK-04, TASK-05, TASK-06, TASK-09
**Spec refs**: FR-01, FR-03, FR-09, FR-10, FR-11, FR-12, FR-13, FR-14, FR-15, FR-35 (spec 5.1.8)
**Files in scope**: `src/LibraryGrid.svelte` (new), `src/App.svelte`, `src/style.css`, `e2e/library-grid.spec.ts`
**Agent**: ui-designer
**Tech context**: Svelte 5 presentation, bible §6.6 Library grid, mockups library-grouped-*

**Description**:
`libraryView = $state(loadLibraryView())`, `arranged = arrangeLibrary(books.map(toLibraryBook), libraryView)`, `entriesById`. Move heading row and list into `LibraryGrid` with the nested-group structure of 5.1.8; heading via `strings`; titles carry `lang`. Series cards are rendered as their member books for now (folder card is TASK-12), so every book stays reachable. File input and empty state stay in App. Cloud and progress marks are out.

**Test to write first** (TDD):
```
enriched rows, no stored view -> headings are authors, Alcott before Austen by sort name, 'Unknown author' last; 1813 before 1815; two-author book listed once
four-key rows -> plain-author headings, no alert
seeded groupBy year -> 1868, 1813, 'Unknown year' (0101 book there); title -> 'D–F' holds Émile, '#' last, no empty V–Z
seeded sortBy author / title -> order follows sort names / sort titles
backfill updated>0 -> books move under new headings without reload
9 books -> 'Library · 9 books'; Continue reading above first group and opens its book
empty library -> no heading row or group heading; one book -> 'Library · 1 book'
browser preview import -> grouped by plain author; seeded year grouping -> single 'Unknown year'
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npx playwright test e2e/library-grid.spec.ts --project=chromium` and `--project=webkit`, run one after the other; if WebKit cannot run, report it as not verified, never as passed
- [x] One outer list named `Library`; `covers.spec.ts`, `accessibility.spec.ts`, `materialization-reviews.spec.ts` pass
- [x] 0 px horizontal overflow at 360, 390, 900 px; `npm run check` clean
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-11 — `Sheet` and `ViewSheet` behind the `View` button

**Wave**: 6
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: no
**Depends on**: TASK-10
**Spec refs**: FR-16, FR-17, FR-18, FR-19, FR-20, FR-21 (spec 5.1.7, 5.1.9)
**Files in scope**: `src/Sheet.svelte` (new), `src/ViewSheet.svelte` (new), `src/LibraryGrid.svelte`, `src/Icon.svelte` (`view` glyph), `src/App.svelte`, `src/style.css`, `e2e/library-grid.spec.ts`
**Agent**: ui-designer
**Tech context**: native <dialog> showModal, radio groups, bible §6.3.1, mockups library-view-sheet-*

**Description**:
Sheet implements the layer protocol inline. ViewSheet has `Group by`, `Sort by` fieldsets and the Ascending/Descending pair (legend `Order` visually hidden). `changeView` assigns then saves in try/catch. `View` disabled while resume or lifecycle confirmation is pending; `appNotices` snippet (busy, error) renders inside the sheet while open, once only.

**Test to write first** (TDD):
```
View -> dialog 'View' with current selection checked (Author, Publication date, Ascending); choose Title -> title headings before close; re-choosing selected value changes nothing
Descending -> cards reverse within groups, group order unchanged
Escape and close button -> dialog gone, focus on View; Tab never reaches library
reload -> three choices restored; corrupt stored value -> default, no alert; setItem throws -> applied, no alert
no native command sent by any view change
empty library -> no View; pending removal confirmation -> View disabled
< 600 px bottom sheet, >= 600 px trailing side sheet; E-ink white, 1.5 px black edge, inverted selection, no animation
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npx playwright test e2e/library-grid.spec.ts --project=chromium` and `--project=webkit`, run one after the other; if WebKit cannot run, report it as not verified, never as passed
- [x] Targets >= 48 px; `npm run check` clean
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-12 — Series folder card and full-screen `SeriesFolder`

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: no
**Depends on**: TASK-11
**Spec refs**: FR-22, FR-23, FR-24, FR-25, FR-26, FR-28, FR-29 (spec 5.1.7, 5.1.8)
**Files in scope**: `src/SeriesFolder.svelte` (new), `src/LibraryGrid.svelte`, `src/Icon.svelte` (`back` glyph), `src/App.svelte`, `src/style.css`, `e2e/library-grid.spec.ts`
**Agent**: ui-designer
**Tech context**: native <dialog>, bible §6.6 Series folders, mockups series-folder-*

**Description**:
Folder card button (`<series>, N books`, two offset frames, no long press, context menu prevented). `openSeries`/`openFolder` by key; dialog with `Back`, `h2`, subtitle, captions `Book N · year`, cards through the same `bookCard` snippet; `overscroll-behavior: contain`. No mockup footnote. `showBook` clears openSeries, viewOpen and menu id. Focus on close goes to the folder card with `preventScroll`.

**Test to write first** (TDD):
```
'Little Women' + 'little women ' -> one card '<name>, 2 books' in lead book's group; single-volume series -> ordinary card
click/Enter -> dialog with series heading, library inert; activating a book opens it
positions 2,1.5,1,none,3,3 -> order 1,1.5,2,3,3 (by sort title), unpositioned; unchanged under Descending+Title
subtitle '<lead author> · 4 books in your library'; no author -> count only; captions 'Book 1.5 · 1868', position only for 0101, year only, none
Back and Escape after scrolling -> same scroll position, focus on folder card
long press / right-click folder card -> no menu; long press then tap opens folder
book in folder shows the same actions and disabled rules; disabled folder card while resume or operation pending
book-title-<id> ids unique with folder open
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npx playwright test e2e/library-grid.spec.ts --project=chromium` and `--project=webkit`, run one after the other; if WebKit cannot run, report it as not verified, never as passed
- [x] No control other than the reader back button is named `Library`
- [x] `npm run check` clean
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-13 — Flows, notices and Escape layering inside an open folder

**Wave**: 8
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: no
**Depends on**: TASK-12
**Spec refs**: FR-30, FR-31, FR-33 (spec 5.1.7 steps 2 and 5, 5.1.10)
**Files in scope**: `src/App.svelte`, `src/SeriesFolder.svelte`, `src/style.css`, `e2e/library-grid.spec.ts`
**Agent**: ui-designer
**Tech context**: Svelte 5 snippets, top-layer dialog keyboard routing

**Description**:
Define `libraryFlows` (ResumeReview, lifecycle confirmation, status) and render flows and `appNotices` inside the folder while open, in place otherwise, exactly once. Dialog keydown per the layer protocol with `escapeInner`; the confirmation section consumes its own Escape.

**Test to write first** (TDD):
```
Remove from library in folder -> confirmation visible, focused, operable inside the dialog
sync panel open, folder, menu: Escape closes menu only, second closes folder, sync panel still open
pending confirmation: Escape cancels it only (also with focus on a book card), no mutating command; with lifecycleBusy Escape does nothing
resume conflict on open from folder -> review inside dialog; Cancel/Escape keeps folder, focus on card, position unchanged; confirm opens reader
Opening book…, open failure, failed removal, status each appear exactly once inside the dialog and not duplicated after close
Tab out of an open menu in folder, Escape -> menu only
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npx playwright test e2e/library-grid.spec.ts --project=chromium` and `--project=webkit`, run one after the other; if WebKit cannot run, report it as not verified, never as passed
- [x] `materialization-reviews.spec.ts` and `materialization-lifecycle.spec.ts` pass
- [x] `npm run check` clean
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-14 — Folder dissolution and focus restore chain

**Wave**: 9
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: no
**Depends on**: TASK-13
**Spec refs**: FR-27, FR-36 (spec 5.1.10, EC-14, EC-15, EC-25a, EC-28)
**Files in scope**: `src/App.svelte`, `src/SeriesFolder.svelte`, `e2e/library-grid.spec.ts`
**Agent**: ui-designer
**Tech context**: focus management after async publish

**Description**:
`lastFolderMembers`; `publish` closes a folder whose key has no card and focuses the survivor (only when no lifecycle restore is pending); the single post-lifecycle restore; fallback chain card, folder card, Continue reading, View, Import EPUB, also used by `closeBook`; status stays a live region set after `tick()`; clear menu id when its book is gone; folder moves focus to Back only if the focused card left.

**Test to write first** (TDD):
```
2-book folder, confirmed Remove -> dialog gone, survivor is ordinary card with focus; same for Remove downloaded copy and for a fill that renames a series
3-book folder, remove middle -> stays open, focus next member; remove last -> previous; status present once, focus moves once
failed removal -> focus back on trigger, status announced
close reader after opening from folder -> focus on folder card; folder gone -> book card; book gone -> Continue reading, else View; empty library -> Import EPUB
publish while View sheet / folder / menu open -> sheet focus stays; folder keeps key and scroll; menu clears if its book left
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npx playwright test e2e/library-grid.spec.ts --project=chromium` and `--project=webkit`, run one after the other; if WebKit cannot run, report it as not verified, never as passed
- [x] `npm run check` clean
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-15 — Cross-cutting accessibility, appearance, privacy and locale checks

**Wave**: 10
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: TASK-14
**Spec refs**: FR-38, NFR-02, NFR-04, NFR-05 (spec 7.2)
**Files in scope**: `e2e/library-grid.spec.ts`, `e2e/accessibility.spec.ts` (extend Tab enumeration only), `src/style.css`, `src/LibraryGrid.svelte`, `src/SeriesFolder.svelte`, `src/Sheet.svelte`, `src/ViewSheet.svelte`, `src/BookCard.svelte`
**Agent**: ui-designer
**Tech context**: WCAG 2.2, E-ink tokens, Playwright

**Description**:
Add the spec 7.2 cross-cutting scenarios and fix what they find in the listed files. Already passing assertions are acceptable here: the deliverable is the coverage.

**Test to write first** (TDD):
```
for Paper, Night, E-ink (seed minima.appearance.v1): grid, sheet, folder, menu -> targets >= 48x48, text contrast >= 4.5:1; E-ink white, 1.5 px black edges, black frames, no transition/animation
Tab enumeration reaches View, folder cards, Back, sheet controls with accessible names
360/390/900 px -> no horizontal overflow on grid, sheet, folder
locale it-IT -> every new string English
title/author/series '<img src=x onerror=...>' -> literal text, no element created
grouping, sorting, folder use, fill -> no off-origin request, no mutating/provider command beyond backfill
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] Test added; where it fails first, the fix makes it pass
- [x] `npx playwright test e2e/library-grid.spec.ts e2e/accessibility.spec.ts` on chromium then webkit
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-16 — Update the UI design bible §6.6 and §10

**Wave**: 10
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: TASK-14
**Spec refs**: FR-25, FR-30, FR-37 (spec OQ-01, OQ-03, OQ-24, OQ-26)
**Files in scope**: `docs/canon/ui-design-bible.md`, `docs/references/mockups/README.md` (only if it needs to note the dropped folder footnote)
**Agent**: ui-designer
**Tech context**: design canon editing

**Description**:
§6.6: keep the mockup folder subtitle and `Book N · year` captions (OQ-03), no footnote; back glyph; hidden `Order` legend; interim book menu (placement, dismissal) and inline confirmation marked temporary until the actions sheet; folder behaviour (A-05, A-06). §10: add the OQ-01 and A-03 wording. Do not mark unbuilt items as done.

**Test to write first** (TDD):
```
check before editing (must fail): rg finds 'Libro N', 'Autore sconosciuto', 'Order', 'N books in your library' in §10 and subtitle/caption text in §6.6 -> absent
after: every CATALOG.en/it entry in src/lib/strings.ts has the same wording in §10
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] Wording matches `src/lib/strings.ts` exactly
- [x] No code or other docs changed

---

### TASK-17 — Update architecture, DEVELOPMENT.md and AGENTS.md status

**Wave**: 10
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: yes
**Depends on**: TASK-14
**Spec refs**: FR-01, NFR-06 (spec 4.1; AGENTS.md module-boundary rule)
**Files in scope**: `docs/architecture.md`, `DEVELOPMENT.md`, `AGENTS.md` (Current status section only)
**Agent**: tauri-expert
**Tech context**: module map and status documentation

**Description**:
Describe the extended `list_library` reply, the new modules and components, the view preference key and what stays unbuilt (progress, discovery, Settings, export, Italian UI) and unverified (devices, installed smoke). No progress-rubric inflation; do not claim WebKit or ui-designer results not yet observed. Do not touch `STATUS.yaml`.

**Test to write first** (TDD):
```
before: rg 'library-refresh|library-entry|SeriesFolder|minima.library-view.v1' docs/architecture.md -> no match
after: all new modules named, and npm run test:tooling passes with 0 failures
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] `npm run test:tooling` passes
- [x] No claim of installed, device or live-provider verification

---

### TASK-18 — `ui-designer` conformance audit in Paper, Night and E-ink

**Wave**: 11
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: no
**Depends on**: TASK-15, TASK-16, TASK-17
**Spec refs**: NFR-07, NFR-04, NFR-05
**Files in scope**: `src/LibraryGrid.svelte`, `src/BookCard.svelte`, `src/SeriesFolder.svelte`, `src/Sheet.svelte`, `src/ViewSheet.svelte`, `src/Icon.svelte`, `src/style.css`, `src/App.svelte`, `e2e/library-grid.spec.ts`
**Agent**: ui-designer
**Tech context**: visual audit against bible and mockups

**Description**:
Screenshot grid, View sheet and folder screen (native mock, 390x844) in the three appearances and compare with `library-grouped-*`, `library-view-sheet-*`, `series-folder-*`, following `docs/references/README.md`. Exclude cloud marks, progress and the gear. Fix Critical and High findings; report the others and the wiki pages and mockups followed. Screenshots go to the session scratchpad. If the images cannot be viewed, stop and report NFR-07 as not verified.

**Test to write first** (TDD):
```
for each fix: first an assertion in e2e/library-grid.spec.ts that reproduces the deviation (e.g. computed heading font-size 15px, italic; cover grid 3 columns at 390 px; frame offset 1 px), failing, then passing
audit output: 9 screen/appearance pairs listed with findings by severity; 0 open Critical or High
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] 3 of 3 appearances reviewed, 0 open Critical or High
- [x] Any fix is covered by a test and passes on chromium and webkit
- [x] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `docs/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report. (If the canon file is absent, this criterion is advisory — the canon-absent notice carries forward.)

---

### TASK-19 — Full quality gates, one suite at a time

**Wave**: 12
**Status**: archived
**Archived-date**: 2026-12-19
**Parallel**: no
**Depends on**: TASK-02, TASK-18
**Spec refs**: NFR-06, NFR-02, NFR-03
**Files in scope**: Test files only (`src/**/*.test.ts`, `e2e/`), for genuine test defects; production failures are reported back, not patched
**Agent**: test-writer-fixer
**Tech context**: sequential suite execution, flaky-test awareness

**Description**:
Run sequentially: `npm run check`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`, `npm run test:tooling`, `npm run check:evidence`, `npm run build`, `npm run test:e2e`. Record counts per suite and browser.

**Test to write first** (TDD):
```
each command above -> exit 0, 0 failures
git diff main -- e2e src src-tauri: no test deleted, skipped or weakened (no new .skip/.only/#[ignore])
```

**Acceptance criteria**:
- [x] Test written and failing before implementation starts
- [x] Implementation makes the test pass
- [x] No regressions in existing tests
- [x] All suites pass, run one at a time, with counts reported
- [x] Unrun or unavailable scope (WebKit, device) reported as not verified

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. Parallel tasks share one working tree: each runs only its own scoped tests, and a compile or check error in another task's files is reported, not fixed. Never run two test suites at once. The orchestrator runs `npm run check` and `npm test` after Waves 1 and 2, one after the other.
8. No task performs git writes, and no task edits `STATUS.yaml`.
9. Existing tests are not deleted, skipped or weakened; expectations change only where the spec changes the contract.

---

## 6. Plan Changes

- 2026-12-19 | TASK-08 | deviation | an outside tap on another control in `.lifecycle-actions` closes the menu and still acts (not swallowed), so existing remote-catalog lifecycle flows keep working.
- 2026-12-19 | TASK-16, TASK-17 | assigned | no technical-writer is deployed; bible edits go to ui-designer and module/status docs to tauri-expert, so no general-purpose task is needed.
- 2026-12-19 | TASK-18 | risk | the ui-designer definition lists no Read tool; if it cannot open the mockup PNGs the orchestrator reports this to the owner and NFR-07 stays not verified.
