> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Library UI slice 1: local library grid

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
**Archived-date**: 2026-12-19
**Plan ref**: `${docs-root}/plans/sp-20261219-library-grid-grouping-plan.md`

---

## 1. Context & Problem

Today the library is one flat shelf in no order the reader chose: `src/App.svelte` lists every content-present book by title, with no grouping, no sort choice and no notion of a series. Every reader with more than a screenful of books meets this each time they open the app: books by one author are scattered, and the volumes of a series cannot be read off in order. The approved delta (`docs/specs/sp-20261218-library-export-settings-spec.md`: LIB-010, LIB-011, UX-018, UX-019) and UI design bible §6.6 define the target.

Current state at the assessed revision (da419e4, static review only, see `sp-20261219-library-grid-grouping-assessment/`):

- The pure arrangement module `src/lib/library-view.ts` (grouping, sorting, folders) exists and is tested, but nothing calls it.
- The catalog already stores sort title, authors, publication date, series and series position, but the library list returns only id, title, author and filename.
- Stored metadata is filled only when the app mounts, and a book open in the reader is skipped, so an imported, synced or downloaded book stays unfilled until the next launch.
- The library has no sheet, layer or Escape pattern. Lifecycle confirmation and resume review render under the shelf, where a full-screen folder would hide them.
- The book actions menu has three defects that folder cards would copy: a long press can swallow the next tap, the menu cannot be dismissed with Escape or an outside tap, and it overflows the screen from the third column on a phone.

**In scope** (slice 1, local library grid):

- Grouping by author, publication year or title, and sorting by publication date, author or title with a direction, chosen from a `View` button and sheet and kept on the device.
- Series folders for two or more local books of a series, opened full screen in series order.
- Stored enriched metadata of local books reaching the UI, including books added while the app is running.
- The existing book actions on grid and folder cards, with the three menu defects fixed.
- A small English and Italian catalog for the strings this slice adds. The app stays English.
- A browser preview that groups by the plain author string and has no series or year.

**Out of scope:**

- Slice 2: reading progress, finished state and marks, `Mark as finished`, `Clear highlights and notes`.
- Slice 3: remote discovery and remote books, cloud marks, availability states, first-open download.
- Slice 4: the Settings page and its header button.
- Slice 5: Italian translation of the app, language selection and migration of existing strings into the catalog.
- All export items, including `Export…` and `Export quote`.
- The bible §6.6 book actions sheet (the existing menu is kept), library search, and actions on a series folder.

---

## 2. Functional Requirements

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | On the native app the library list provides, for each local book, the stored sort title, authors with their sort names, publication date, series name and series position when they exist. | Must |
| FR-02 | A missing or malformed enriched value is treated as absent for that field alone, and every book is still listed. | Must |
| FR-03 | A book with no stored sort title or authors is arranged by its plain title and plain author string. | Must |
| FR-04 | A stored publication date in the year 0101 is treated as no publication date. | Must |
| FR-05 | The library shows its books, ready to open, without waiting for metadata backfill to finish. | Must |
| FR-06 | When the backfill started at app launch fills books, the library rearranges with the new metadata without a restart. | Must |
| FR-07 | A book imported, synced or downloaded while the app is running receives its stored metadata in the library without a restart, at the latest on return to the library. | Must |
| FR-08 | A library reload that started before a later library change never replaces the result of that change. | Must |
| FR-09 | In the browser preview books are arranged by plain title and plain author string, with no series folder and no publication year. | Must |
| FR-10 | Grouping by author, the default, puts books under a heading naming their first author, ordered by sort name, with `Unknown author` last. | Must |
| FR-11 | Grouping by publication year puts books under year headings, newest first, with `Unknown year` last. | Must |
| FR-12 | Grouping by title puts books under the headings `A–C`, `D–F`, `G–I`, `J–L`, `M–O`, `P–R`, `S–U`, `V–Z` by the first letter of the sort title without diacritics, then `#` for anything else. | Must |
| FR-13 | Sorting by publication date, the default, orders the cards of a group by date and then sort title, with undated books last in both directions. | Must |
| FR-14 | Sorting by author orders the cards of a group by first author sort name, then publication date, then sort title. | Must |
| FR-15 | Sorting by title orders the cards of a group by sort title, then first author sort name. | Must |
| FR-16 | An Ascending or Descending choice, Ascending by default, reverses the order of cards within each group without reordering the groups or the books inside a series folder. | Must |
| FR-17 | A `View` button at the end of the `Library · N books` heading row opens a sheet with the `Group by` choices, the `Sort by` choices and the direction switch, showing the current selection. | Must |
| FR-18 | Each choice in the View sheet rearranges the library at once, with no apply step. | Must |
| FR-19 | The View sheet closes with its close button or Escape and returns focus to the `View` button. | Must |
| FR-20 | The grouping, sort and direction choices are kept on the device, without synchronization, and restored at the next launch. | Must |
| FR-21 | An unreadable or unknown stored view value falls back to its default without an error notice. | Must |
| FR-22 | Two or more listed books whose series names match, ignoring case, accents and surrounding space, appear as one folder card showing the series title and `N books`, placed by the book with the lowest series position. | Must |
| FR-23 | Activating a folder card opens a full-screen list of its books, headed by the series title, with a back action. | Must |
| FR-24 | A series folder lists its books by series position, then books without a position by sort title, breaking ties by sort title, whatever the View choices. | Must |
| FR-25 | The folder screen shows `\<author> · N books in your library` under its title and `Book N · year` under each book, omitting any part that is unknown. | Should |
| FR-26 | The back action or Escape closes the folder screen and returns the reader to the folder card at the previous scroll position. | Must |
| FR-27 | When an open folder drops below two books, the folder screen closes and the remaining book appears as an ordinary card. | Must |
| FR-28 | A long press or right-click on a folder card offers no actions. | Should |
| FR-29 | Every book card, in the grid and in a folder, offers the existing book actions under the same availability and disabled conditions as today. | Must |
| FR-30 | A removal requested from inside a folder shows its confirmation and resulting status visibly and operably over that folder. | Must |
| FR-31 | A resume choice raised by opening a book from inside a folder is shown visibly and operably over that folder. | Must |
| FR-32 | After a long press has opened the book actions menu, the next tap on any book opens that book on the first try. | Must |
| FR-33 | The book actions menu takes focus when it opens and closes on Escape or an outside tap, returning focus to its book without closing the layer beneath. | Must |
| FR-34 | The book actions menu stays wholly inside the viewport for a card in any column. | Must |
| FR-35 | The `Library · N books` heading counts books rather than cards, and Continue reading stays above the groups with its current behaviour. | Must |
| FR-36 | When focus would return to a book that is now inside a closed folder, it goes to that folder card instead. | Should |
| FR-37 | Every string added by this slice has an English and an Italian entry in one catalog, with plural forms for counts. | Must |
| FR-38 | The app displays the English catalog entries whatever the device language. | Must |

Priority key — **Must**: blocks acceptance. **Should**: included if it does not jeopardise the deadline. **Could**: deferred unless trivial.

---

## 3. Non-Functional Requirements

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Responsiveness | Arranging and first display do not depend on metadata backfill | With the backfill command held unresolved in Playwright, 100% of listed books are visible and openable |
| NFR-02 | Privacy and sync safety | Viewing, grouping, sorting, folder use and metadata fill stay local | 0 network requests and 0 new outbox entries in the covering tests |
| NFR-03 | Robustness | Bad enriched data never breaks the shelf | 100% of listed books shown in every malformed-field test case; 0 book content reads by the library list |
| NFR-04 | Accessibility | New and changed controls meet bible §11 | Every new control at least 48 × 48 CSS px; 100% reachable and operable by keyboard with an accessible name; text contrast at least 4.5:1 in Paper, Night and E-ink |
| NFR-05 | Layout | The grid, sheet, folder screen and book menu fit small and wide screens | 0 px horizontal overflow at 360, 390 and 900 CSS px viewport widths |
| NFR-06 | Quality gate | Existing and new automated suites pass, run one at a time | `npm run check`, Vitest, Rust library tests, `npm run test:tooling` and Playwright on Chromium and WebKit finish with 0 failures and no test deleted or newly skipped |
| NFR-07 | Design conformance | `ui-designer` reviews grid, View sheet and folder screen against bible and `library-grouped-*`, `library-view-sheet-*`, `series-folder-*` | 3 of 3 appearances (Paper, Night, E-ink) reviewed with 0 open Critical or High findings |

---

## 4. Architecture Overview

<!-- OWNER: sp-architect. Do not modify sections 1, 2, 3, 7, 8. -->

The slice adds no IPC command, no schema version and no network path. It has three layers, each with one owner:

- **Read path (native and adapters).** `list_library` keeps its name, request and registration. Its reply gains optional enriched fields, read into a separate read type (`LibraryEntry`), so `BookMetadata` (the import payload, journal value and compare-and-swap row) stays exactly four fields.
- **Pure modules (`src/lib/`).** Mapping a read row to the arrangement input, arranging, keeping the view choice, the string catalog, and the single-flight "fill, then re-list" schedule. Each is a new focused module with colocated tests, except `library-view.ts`, which only gains a key on its series card.
- **Presentation (`src/*.svelte`).** New components take data, snippets and callbacks. `App.svelte` keeps the state and the callbacks it already owns (lifecycle, resume, reader, focus) and loses the inline shelf markup.

Component names follow the UI design bible: **Library grid**, **Series folders** and **Grouping and sorting** (§6.6), the **Sheet** pattern (§6.3.1), and **Book actions**, here the existing interim menu rather than the bible's actions sheet (spec OQ-09).

### 4.1 Components involved

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| `src-tauri/src/library_store.rs` | Existing | `LIBRARY_LIST_SELECT` adds `b.title_sort, b.authors_json, b.published, b.series, b.series_index, b.language`. New read struct `LibraryEntry` (`#[serde(flatten)] book: BookMetadata` plus the optional fields) and `CatalogAuthor`. `list()` returns `Vec<LibraryEntry>` and decodes each enriched column per field (§5.1.1). `list_library` returns `Vec<LibraryEntry>`. `BookMetadata` is unchanged. |
| `src-tauri/src/lib.rs`, `build.rs`, capabilities, permissions | Existing, **unchanged** | No new command, so the registration checklist (CLAUDE.md) does not apply. |
| `src/lib/model.ts` | Existing | Adds the shared read types `CatalogAuthor` and `LibraryEntry extends BookMetadata` (§5.1.2). `BookMetadata` is unchanged. |
| `src/lib/native-library.ts` | Existing | `listLibrary()` decodes `LibraryEntry`: identity fields strict, as today; each enriched field bounded and nulled on its own (§5.1.2). |
| `src/lib/library-repository.ts` | Existing | `LibraryStore.list()` and `LibraryService.list()` return `LibraryEntry[]`. `browserLibraryStore.list()` returns entries with every enriched field `null`. `getMetadata()` still returns a four-field `BookMetadata` through `metadataOf`. |
| `src/lib/storage.ts` | Existing | Type only: `listBooks()` now resolves `LibraryEntry[]`. The storage choice and fallbacks are unchanged. |
| `src/lib/library-entry.ts` | **New** | `toLibraryBook(entry)`: the one mapping from a read row to the `LibraryBook` that `arrangeLibrary` takes, with the plain title and author fallbacks and the `0101` no-date rule (FR-02 to FR-04, FR-09). |
| `src/lib/library-view.ts` | Existing | Consumer contract kept. Additive only: the series card carries `key`, the folded series name, so the UI can hold an open folder across regroupings (§5.1.4). |
| `src/lib/library-refresh.ts` | **New** | Owns the reload ordering (newest started reload wins, FR-08) and the single-flight metadata fill with one queued follow-up (FR-05 to FR-07). It has no knowledge of Svelte or storage; App injects the ports (§5.1.5). |
| `src/lib/library-view-preference.ts` | **New** | `minima.library-view.v1` in `localStorage` on both runtimes: per-field normaliser, load and save (FR-20, FR-21). It follows the pattern of `appearance.ts`. It is not part of `SettingsRepository`. |
| `src/lib/strings.ts` | **New** | The EN and IT catalog for strings this slice adds, plural forms through `Intl.PluralRules`. The UI language is fixed to `en` (FR-37, FR-38). |
| `src/Sheet.svelte` | **New** | The bible §6.3.1 **Sheet**: a native `<dialog>` opened with `showModal()`, header with title and close icon, grab handle, bottom sheet on a phone and trailing side sheet at `panel.width` from 600 px. It follows the layer protocol (§5.1.7). Its first caller is `ViewSheet`; book actions and Export are expected next. |
| `src/ViewSheet.svelte` | **New** | **Grouping and sorting** (bible §6.6, UX-018) content inside `Sheet`: `Group by` and `Sort by` radio groups and the `Ascending` / `Descending` pair. Each change is reported at once (FR-17, FR-18). |
| `src/LibraryGrid.svelte` | **New** | **Library grid** (bible §6.6): the `Library · N books` heading row with the trailing `View` button, then one headed group per `LibraryGroup`, with book cards (through the `book` snippet) and **Series folder** cards. |
| `src/BookCard.svelte` | **New** | One book: cover button, title and author with `lang`, optional caption, and the existing **Book actions** menu with its three defects fixed (FR-29, FR-32 to FR-34). Used by the grid and by the folder through one App snippet. |
| `src/SeriesFolder.svelte` | **New** | The full-screen **Series folder** list (bible §6.6, UX-019): native `<dialog>`, `Back` icon button, series title, subtitle, book cards with captions in series order. The App flows and notices are rendered into it while it is open (FR-23 to FR-27, FR-30, FR-31). |
| `src/Icon.svelte` | Existing | Adds the `view` (bars and arrow, bible §6.6) and `back` glyphs. |
| `src/App.svelte` | Existing | Keeps the state: `books: LibraryEntry[]`, `libraryView`, `viewOpen`, `openSeries`, the menu id and the focus registries. Composes `libraryRefresh`. Defines the `bookCard`, `libraryFlows` and `appNotices` snippets once. Replaces the conflict-resolve splice with a reload. Every write to `books` goes through the refresh `publish` port. |
| `src/style.css` | Existing | Group headings, nested group lists, folder card stack, folder screen, sheet, menu placement. Only `--page-*` tokens. `.shelf`, `.book` and `.library-row` keep their names. |
| `e2e/*.spec.ts` native mocks | Existing | Unchanged by default: entries without the new fields decode with `null` values. Only series, year and enrichment tests return the new fields. |
| `docs/architecture.md`, `DEVELOPMENT.md` | Existing | Describe the extended `list_library` reply and the new modules in the same change (AGENTS.md: module boundary changes). |

### 4.2 Component interactions

**Launch, fill and regroup.** The shelf is shown from the first list. The fill runs after it, never before, and a stale list never overwrites a newer one.

```mermaid
sequenceDiagram
    participant App as App.svelte
    participant LR as library-refresh.ts
    participant LS as LibraryService (storage.ts)
    participant N as list_library and backfill_catalog_metadata (Rust)
    participant Arr as library-entry.ts and library-view.ts

    App->>LR: reload()
    LR->>LR: generation = g1
    LR->>LS: list()
    LS->>N: invoke list_library
    N-->>LS: LibraryEntry rows, enriched fields null when bad
    LS-->>LR: LibraryEntry[]
    LR->>App: publish(entries) because g1 is newest
    App->>Arr: arrangeLibrary(entries.map(toLibraryBook), view)
    Arr-->>App: LibraryGroup[] and the grid renders
    App->>LR: requestFill() not awaited by the shelf
    LR->>LS: backfillMetadata(isCancelled)
    LS->>N: backfill_catalog_metadata, batches of 8
    Note over App,LR: User removes a book meanwhile
    App->>LR: reload() from refreshLibrary
    LR->>LR: generation = g2
    alt drain resolves with updated above 0
        N-->>LR: totals
        LR->>LR: reload(), generation = g3
        LR->>LS: list()
    else drain rejects after partial fill
        N-->>LR: error
        LR->>App: failed fill, shows BACKFILL_FAILED_MESSAGE
        LR->>LS: list() as reload g3
    end
    Note over LR: A list result is published only if its generation is still the newest. A g2 result arriving after g3 is dropped.
    LR->>App: publish(entries of g3)
    alt requestFill arrived during the drain
        LR->>LS: one more drain, then stop
    end
```

**Folder layer, flows and Escape.** The library stays mounted and inert under the folder. Flows that a folder action raises render inside the folder.

```mermaid
sequenceDiagram
    actor U as Reader
    participant G as LibraryGrid.svelte
    participant App as App.svelte
    participant F as SeriesFolder.svelte (dialog)
    participant C as BookCard.svelte
    participant Fl as libraryFlows snippet

    U->>G: activate folder card
    G->>App: onfolder(key)
    App->>F: render, openSeries = key
    F->>F: showModal(), library behind is inert
    U->>C: long press on a book
    C->>App: onmenu(true)
    C->>C: menu placed inside viewport, focus first action
    U->>C: Escape
    C->>C: preventDefault and stopPropagation, close menu
    Note over C,F: preventDefault stops the dialog cancel, so the folder stays open
    U->>C: Remove from library
    C->>App: onaction(remove, trigger)
    App->>Fl: lifecyclePlan set
    Fl->>F: confirmation rendered inside the folder and focused
    U->>Fl: Confirm
    App->>App: runLifecycle, then refresh.reload()
    alt the series still has 2 or more books
        App->>F: folder re-renders with the new members
    else fewer than 2 remain
        App->>App: openSeries = null in publish
        App->>G: focus the surviving book card
    end
    U->>F: Escape or Back
    F->>F: keydown stopPropagation, native close
    F->>App: onclose()
    App->>G: focus folder card, preventScroll
```

### 4.3 Data flow

1. **Read.** `list_library` selects the identity columns and six enriched columns of content-present, non-removed books. It never selects `data`, a BLOB or the bookkeeping columns, so the existing privacy assertion holds. Rust decodes each enriched column on its own (§5.1.1). A bad column becomes `null` and does not affect the rest of the row.
2. **Decode.** `native-library.ts` validates the reply at the IPC boundary. A bad identity field rejects the whole list, as today. A bad enriched field becomes `null`. The browser preview builds the same `LibraryEntry` shape from IndexedDB records with every enriched field `null`.
3. **Publish.** `library-refresh` hands the newest list to App (`books = entries`). It is the only writer of `books`.
4. **Map and arrange.** App derives `arranged = arrangeLibrary(books.map(toLibraryBook), libraryView)` and `entriesById = new Map(books.map(e => [e.id, e]))`. `toLibraryBook` applies the fallbacks and the `0101` rule. Arranging is synchronous and pure, and it never waits for a fill.
5. **Render.** `LibraryGrid` renders the groups. Book cards resolve their display entry (title, author, language, cover) by id from `entriesById`, because the arrangement only carries sort keys. The `Library · N books` count is `books.length` (FR-35). Continue reading still looks the book up by id in `books`.
6. **Fill.** `requestFill()` runs at mount, after the first publish. It also runs after `closeBook` (once `stopReader` has released the lease, so the book that was open is no longer skipped) and after every `refreshLibrary` (sync materialization, lifecycle actions, import and download). A drain that updated books, or failed, ends with a reload, which regroups the shelf. There is one regroup per drain: no per-batch callback is added.
7. **View choice.** `ViewSheet` reports each change. App sets `libraryView`, which re-arranges at once, and saves the normalised value under `minima.library-view.v1`. At launch App loads it with a per-field fallback. Nothing reaches SQLite, the outbox or a provider.
8. **Folder.** `openSeries` holds the folded series key. The open folder is derived from `arranged`, so it follows regroupings and fills. When a publish leaves the key with fewer than two books, App closes the folder and focuses the surviving card.

---

## 5. API / Contracts / Data Model

<!-- OWNER: sp-architect. -->

### 5.1 New or changed API endpoints

Contract-first. The only IPC change is additive. Everything else is a TypeScript or Svelte module contract inside the frontend.

#### 5.1.1 `list_library` (changed, additive, same command)

```
IPC list_library
Request:  none (unchanged)
Response: LibraryEntry[]   ordered by title COLLATE NOCASE, then id (unchanged; the UI sorts)
  LibraryEntry = {
    id: string, title: string, author: string, filename: string,   // BookMetadata, flattened, unchanged rules
    titleSort:   string | null,
    authors:     { name: string, sort: string }[] | null,
    published:   string | null,     // YYYY | YYYY-MM | YYYY-MM-DD, as stored (0101 passed through)
    series:      string | null,
    seriesIndex: number | null,     // finite
    language:    string | null
  }
  Every enriched key is always present, as null when absent. Names are camelCase.
Errors (unchanged): Err(String). A poisoned lock gives "Library lock poisoned". A failed prepare or step
  gives the rusqlite text, which the adapter maps to syncRejection(error, 'storage-error'); no native text
  reaches a notice. A malformed enriched column is never an error.
```

```rust
/// One library row as the grid reads it. Separate from [`BookMetadata`], which stays
/// the import payload, journal value and compare-and-swap row.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryEntry {
    #[serde(flatten)]
    pub(crate) book: BookMetadata,
    pub(crate) title_sort: Option<String>,
    pub(crate) authors: Option<Vec<CatalogAuthor>>,
    pub(crate) published: Option<String>,
    pub(crate) series: Option<String>,
    pub(crate) series_index: Option<f64>,
    pub(crate) language: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogAuthor { pub(crate) name: String, pub(crate) sort: String }
```

Per-column decoding in `LibraryStore::list()`. Each column is read with `row.get_ref(i)` and matched on `ValueRef`, so a wrong SQLite type gives `None` instead of a row error:

| Column | Accepted | Otherwise |
|---|---|---|
| `title_sort` | `Text`, valid UTF-8, non-empty after trim, at most `MAX_CATALOG_TEXT_BYTES` (4096) | `None` |
| `authors_json` | `Text` parsing as a JSON array of 1 to 32 `{name, sort}` objects, each string non-empty after trim and at most 1024 bytes | `None` for the whole field. Never a partial list. |
| `published` | `Text` matching `YYYY(-MM(-DD)?)?` | `None` |
| `series` | `Text`, non-empty after trim, at most 1024 bytes | `None` |
| `series_index` | `Real` or `Integer`, converted to `f64`, finite | `None` |
| `language` | `Text`, 1 to 35 bytes, ASCII letters, digits and `-` only | `None` |

Constraints:

- The SELECT must not contain `data` or `blob`. `metadata_checked` and `metadata_parser_version` are not selected, so the assertion at `library_store.rs` ~674 stays as it is.
- Existing `list()` tests compare `entry.book` against their `BookMetadata` fixtures. New tests cover filled, NULL and corrupt columns, plus one serialised JSON snapshot that pins the camelCase names, which the mocks cannot check.

#### 5.1.2 Frontend read type and adapter (`model.ts`, `native-library.ts`, `library-repository.ts`)

```ts
// model.ts
export interface CatalogAuthor { name: string; sort: string }
/** A listed book as the library reads it. Never passed where BookMetadata is written or compared. */
export interface LibraryEntry extends BookMetadata {
  titleSort: string | null;
  authors: CatalogAuthor[] | null;
  /** As stored; the 0101 no-date rule is applied by toLibraryBook, not here. */
  published: string | null;
  series: string | null;
  seriesIndex: number | null;
  /** BCP 47 tag for the lang attribute of title and author (bible §10). */
  language: string | null;
}

// library-repository.ts
export interface LibraryStore { list(): Promise<LibraryEntry[]>; /* other members unchanged */ }
export class LibraryService {
  list(): Promise<LibraryEntry[]>;
  /** Unchanged contract: returns metadataOf(entry), four fields. */
  getMetadata(id: string): Promise<BookMetadata | undefined>;
}
```

Decoder rules (`decodeLibraryEntry(value: unknown): LibraryEntry | null`, private):

- Identity fields: the current `decodeBookMetadata` checks apply unchanged. A failure returns `null`, and `listLibrary()` rejects with `syncFailure('storage-error')`, as today.
- Each enriched key that is absent, of the wrong type or out of bounds decodes to `null` on its own. The bounds mirror §5.1.1 in UTF-16 code units (title sort 4096; series, author name and sort 1024; at most 32 authors; `published` pattern; finite `seriesIndex`; language pattern). The adapter is the trust boundary, so it does not rely on Rust having checked.
- `browserLibraryStore.list()` returns `{ ...metadataOf(record), titleSort: null, authors: null, published: null, series: null, seriesIndex: null, language: null }`. There is no IndexedDB version change.
- Callers that write or compare catalog rows (`expectedOf`, lifecycle plans, `openExisting`, import) pass `metadataOf(entry)`. A `LibraryEntry` must never reach `import_local_publication` or a materialization `expected` row.

#### 5.1.3 `toLibraryBook` (`src/lib/library-entry.ts`, new)

```ts
/** The arrangement input for one listed book. Pure; the same function serves both runtimes. */
export function toLibraryBook(entry: LibraryEntry): LibraryBook;
```

| Output | Rule |
|---|---|
| `id, title` | copied |
| `titleSort` | `entry.titleSort ?? entry.title` (FR-03) |
| `authors` | `entry.authors` when non-empty. Else, when `entry.author.trim()` is non-empty, `[{ name: author, sort: author }]`. Else `[]`, which gives `Unknown author` (FR-03). |
| `published` | `null` when `entry.published` is `null` or starts with `0101` (FR-04, OQ-07). Else copied. |
| `series, seriesIndex` | copied. Always `null` in the preview (FR-09). |

#### 5.1.4 `library-view.ts` (additive)

```ts
export type LibraryCard =
  | { kind: 'book'; book: LibraryBook }
  | { kind: 'series'; key: string; name: string; books: LibraryBook[] };   // + key = fold(name)
```

`key` is the folded name the module already uses to form the series. It is the identity of an open folder and of a folder card's focus target. Existing tests keep passing. One new test pins that `key` is equal for `Little Women` and `little women `. Nothing else in the module changes.

#### 5.1.5 `libraryRefresh` (`src/lib/library-refresh.ts`, new)

```ts
export interface LibraryRefreshPorts {
  list(): Promise<LibraryEntry[]>;
  /** Drains the native backfill; resolves undefined when the store has none (preview). */
  fill(isCancelled: () => boolean): Promise<BackfillReport | undefined>;
  /** The only writer of the shelf. Called synchronously with the newest list. */
  publish(entries: LibraryEntry[]): void;
  /** Reached only from requestFill; App maps 'fill' to BACKFILL_FAILED_MESSAGE and 'list' to fail(). */
  failed(stage: 'fill' | 'list', error: unknown): void;
  isCancelled(): boolean;
}
export type ReloadOutcome = 'published' | 'superseded';
export interface LibraryRefresh {
  /**
   * Lists now. The result is published only if no reload started after this one and the
   * owner is not cancelled. Resolves 'published' once its list is published, or rejects with
   * its list error, when it is still the newest. A superseded reload never resolves early:
   * it waits until the newest reload has settled (published or failed), then resolves
   * 'superseded', so its caller never acts on the shelf it started from. Its own list error
   * is only logged; the newest reload's caller reports a failure (OQ-19).
   */
  reload(): Promise<ReloadOutcome>;
  /**
   * Fills, then re-lists when the drain updated books or failed. Single flight: a call
   * during a drain marks one follow-up drain and returns the running promise, and any
   * number of such calls coalesce into that one follow-up. Never rejects: failures go
   * to ports.failed. It stops before the next drain or publish once isCancelled() is true.
   */
  requestFill(): Promise<void>;
}
export function libraryRefresh(ports: LibraryRefreshPorts): LibraryRefresh;
```

Ordering invariant (FR-08): `generation` is incremented when a reload **starts**, and the module keeps the promise of the newest reload. A result is published only if its generation is still the current one when it resolves. A superseded call then awaits the newest reload's promise, looping while newer ones start, before it resolves (OQ-19). Callers may therefore read `books` and DOM nodes right after `await reload()`. Every call site that used to assign `books` (mount, `refreshLibrary`, `importFile`, catalog conflict resolve) now awaits `reload()`. The conflict path re-lists instead of splicing a four-field record. `importFile` looks the imported book up in `books` after `reload()`, and falls back to `outcome.book` as today.

The module documents the invariant it protects, the queue bound (one follow-up) and cancellation in TSDoc (AGENTS.md: async synchronization). It holds no lock or lease: the native reader lease and `catalog_backfill`'s own bounds stay authoritative.

#### 5.1.6 View preference (`src/lib/library-view-preference.ts`, new)

```ts
export const LIBRARY_VIEW_KEY = 'minima.library-view.v1';
/** Per field: a known value is kept, anything else takes its DEFAULT_LIBRARY_VIEW value. */
export function normalizeLibraryView(value: unknown): LibraryView;
/** Never throws: unreadable storage or invalid JSON gives the default (FR-21). */
export function loadLibraryView(): LibraryView;
/** Writes the normalised value; throws what localStorage throws (quota, disabled). */
export function saveLibraryView(view: LibraryView): void;
```

Stored JSON: `{"groupBy":"author"|"year"|"title","sortBy":"published"|"author"|"title","descending":boolean}`. App catches a save failure, logs it, and keeps the in-memory choice for the session. No notice is shown: the choice is a view preference and no user data is at risk.

#### 5.1.7 Layers: `Sheet.svelte`, `SeriesFolder.svelte` and the book menu

**Layer protocol**, the same for both dialogs. Each owns a native `<dialog>` and implements the protocol inline, with no shared wrapper, so close ordering and focus return stay visible in each caller (helper policy):

1. On mount, call `showModal()`. The browser makes everything outside the dialog inert, so Tab cannot reach the library (FR-19, FR-23). `::backdrop` is transparent: no scrim (bible §6.3.1).
2. A `keydown` handler on the dialog calls `stopPropagation()` for Escape, so the window listeners (App `key()`, `SyncSettings`, `RemoteCatalog`) never see it. Then, in this order: if the event is already `defaultPrevented` (an inner layer consumed it), it does nothing more; else, if the `escapeInner()` prop returns `true` (§5.1.10), it calls `preventDefault()`, so the dialog stays open; else it leaves the default, and the native cancel closes the dialog. The route works wherever focus is inside the dialog, including after Tab has left an open menu (OQ-18).
3. The close and Back buttons call `dialog.close()`. The native `close` event is the single path to `onclose()`.
4. The parent removes the component in `onclose` and restores focus itself after `tick()`, with `focus({ preventScroll: true })`. When the parent removes the component without a close event (the reader opens, or a folder dissolves), it restores focus in that same code path.
5. An inner layer consumes its own Escape with `preventDefault()` and `stopPropagation()` on keydown when focus is inside it: the book menu, the lifecycle confirmation (new handler on its `section`: it calls `cancelLifecycle()` unless `lifecycleBusy`, and consumes the key either way), and `ResumeReview` (as today). That suppresses the dialog's cancel, so one Escape closes exactly the topmost layer and never the folder under a pending confirmation (bible §9.3, OQ-10, OQ-16).

```ts
// Sheet.svelte: bible §6.3.1. Bottom sheet below 600 px, trailing side sheet at panel.width from 600 px.
interface SheetProps { title: string; closeLabel: string; onclose: () => void; children: Snippet }

// ViewSheet.svelte
interface ViewSheetProps {
  view: LibraryView;
  strings: LibraryStrings;
  onchange: (next: LibraryView) => void;   // called per radio change; re-choosing the selected value does not call it
  onclose: () => void;
}

// SeriesFolder.svelte: bible §6.6 Series folders, full screen on the current page appearance.
interface SeriesFolderProps {
  name: string;                                         // display series name (from the lead book)
  books: LibraryBook[];                                 // already in LIB-011 folder order
  entries: ReadonlyMap<string, LibraryEntry>;
  strings: LibraryStrings;
  onclose: () => void;
  /** App's inner-layer Escape route (§5.1.10); true when it closed a menu or cancelled a flow. */
  escapeInner: () => boolean;
  book: Snippet<[entry: LibraryEntry, caption: string | null]>;
  flows: Snippet;                                       // App's libraryFlows, rendered inside the dialog
  notices: Snippet;                                     // App's appNotices, rendered inside the dialog
}
```

- `ViewSheet` markup: two `fieldset`/`legend` groups (`Group by`, `Sort by`) of native radios on 48 px label rows, and a third `fieldset` for the direction pair, its legend `Order` visually hidden (§5.4 A-03). The selected state is shown by the radio mark and by weight, never by colour alone (bible §11). In E-ink the selected pill is inverted.
- `SeriesFolder` header: `Back` icon button (accessible name `Back`, never `Library`, which the reader back button uses), the series title as `h2` (`aria-labelledby` of the dialog), and the subtitle `<first author of books[0]> · <booksInLibrary(n)>`. The author part is omitted when unknown (FR-25). Caption per book: `bookNumber(seriesIndex)` and the year (`published.slice(0, 4)` after `toLibraryBook`), joined by ` · `, with each unknown part omitted, or `null` when both are unknown. The body is one `ul` in the grid style. `overscroll-behavior: contain` keeps the library's scroll position untouched.

**Book menu** (`BookCard.svelte`, the existing menu, not the bible's actions sheet):

```ts
interface BookCardProps {
  entry: LibraryEntry;
  coverUrl: string | undefined;
  caption: string | null;
  actions: { evict: boolean; remove: boolean } | null;   // libraryActions(id), unchanged
  disabled: boolean;          // busy || closingReader || resume !== null (unchanged)
  actionsDisabled: boolean;   // busy || closingReader || lifecycleBusy || lifecyclePlan !== null || resume !== null
  menuOpen: boolean;          // App holds the one open menu id
  onmenu: (open: boolean) => void;
  onopen: () => void;
  onaction: (action: 'evict' | 'remove', trigger: HTMLElement) => void;
  element?: HTMLElement;      // $bindable: the cover button, registered in App's libraryRows[id]
}
```

- **FR-32:** `longPressed` is local to the card and reset to `false` in `onpointerdown` before the 500 ms timer starts. A swallowed release therefore cannot carry over to the next tap.
- **FR-33:** when the menu opens, focus moves to its first enabled action, or to `Cancel` when every action is disabled. Escape with focus elsewhere goes through App's `escapeInner()` (§5.1.10, OQ-18). A keydown Escape on the menu calls `preventDefault` and `stopPropagation`, closes the menu and focuses the cover button. While the menu is open, an `$effect` registers a capture-phase `pointerdown` and `click` pair on `document` and removes it in the effect's cleanup. A pointer down outside the menu and its cover closes the menu, and the click of that same gesture is stopped, so no book opens and the layer underneath stays.
- **FR-34:** the menu is `position: fixed` and placed on both axes from `getBoundingClientRect()` of the card and the menu, when it opens. Inline: it aligns to the card's inline start, or to its inline end when the start alignment would cross `innerWidth - 16 px`. Block: it opens below the top of the cover, as today, or flips to end at the card's bottom edge when it would cross `innerHeight - 16 px`. The result is then clamped into `[16 px, innerWidth - 16 px] × [16 px, innerHeight - 16 px]`. CSS caps the width at `min(14rem, 100vw - 2 × space.4)` and the height at `calc(100dvh - 32px)`, with `overflow-y: auto` beyond it. The same `$effect` that owns the dismissal listeners recomputes the placement on `resize` and on capture-phase `scroll`, once per animation frame, and removes those listeners in its cleanup (OQ-17). Targets stay at least 48 px.
- `id="book-title-<id>"` stays unique, because a book is either in the grid or inside its folder, never in both.

#### 5.1.8 `LibraryGrid.svelte`

```ts
interface LibraryGridProps {
  groups: LibraryGroup[];
  groupBy: GroupBy;                          // names the null-label group: unknownAuthor or unknownYear
  count: number;                             // books.length, not the number of cards (FR-35)
  entries: ReadonlyMap<string, LibraryEntry>;
  coverUrls: Record<string, string | undefined>;
  strings: LibraryStrings;
  viewDisabled: boolean;                     // resume !== null || lifecyclePlan !== null
  folderDisabled: boolean;                   // same rule as BookCard.disabled
  onview: () => void;
  onfolder: (key: string) => void;
  book: Snippet<[entry: LibraryEntry, caption: string | null]>;
  viewButton?: HTMLElement;                  // $bindable
  folderCards: Record<string, HTMLElement | undefined>;   // filled by key, read by App for focus
}
```

Structure, which keeps the existing selectors (assessment I7): the heading row is `<p class="shelf-heading" aria-hidden="true">` with the visible `Library · N books`, then the `View` icon button. Below it, one `<ul class="shelf" aria-label="Library">` holds an `<li class="library-group">` per group. Each group contains an `<h2>` (grid heading style: italic page serif, 15 px, `page.ink-muted`) and a nested `<ul aria-labelledby>` of `<li class="library-row">` cards. The folder card is a `button` named `<series>, <books(n)>`. It shows the first book's `BookCover` over two 1 px `page.rule` offset frames, the series title (cover-title style) and `books(n)` (author style). Its `oncontextmenu` calls `preventDefault` and it has no long-press handler (FR-28). The file input and the empty state stay in App's `.library`.

#### 5.1.9 String catalog (`src/lib/strings.ts`, new)

```ts
export type UiLanguage = 'en' | 'it';
export interface LibraryStrings {
  view: string; close: string; back: string; order: string;
  groupBy: string; sortBy: string;
  author: string; publicationYear: string; title: string; publicationDate: string;
  ascending: string; descending: string;
  unknownAuthor: string; unknownYear: string;
  libraryHeading(count: number): string;   // "Library · 6 books"
  books(count: number): string;            // "1 book" / "2 books"
  booksInLibrary(count: number): string;   // "3 books in your library"
  bookNumber(position: number): string;    // "Book 1.5"; IT "Libro 1,5" (Intl.NumberFormat, bible §10 decimal comma)
}
export const CATALOG: Record<UiLanguage, LibraryStrings>;
/** Fixed in this slice (FR-38); slice 5 adds selection. */
export const UI_LANGUAGE: UiLanguage = 'en';
export const strings: LibraryStrings = CATALOG[UI_LANGUAGE];
```

Plurals use `new Intl.PluralRules(language).select(n)` with `one` and `other` forms per language. Wording comes from bible §10 where it exists, and otherwise from spec OQ-01 and §5.4. Unit tests check that both languages define every key, that no entry is empty, and the `1 book / 2 books` and `1 libro / 2 libri` forms. Existing strings are not moved into the catalog (OQ-02).

#### 5.1.10 App composition rules

- `libraryView = $state(loadLibraryView())`. `changeView(next)` assigns it and then saves it inside `try/catch`.
- `arranged = $derived(arrangeLibrary(books.map(toLibraryBook), libraryView))`. Collation uses the device locale, as the module does by default.
- `openSeries: string | null`. `openFolder = $derived(the series card in arranged whose key === openSeries)`. `lastFolderMembers: string[]` is updated while the folder is open.
- The `publish` port does `books = entries`. Then, if `openSeries` is set and no card with that key remains, it sets `openSeries = null` and, after `tick()`, focuses the first id of `lastFolderMembers` that is still listed (FR-27).
- `showBook` (the reader opens) sets `openSeries = null`, `viewOpen = false` and the menu id to `null`. The library unmounts with the reader, as today.
- Focus target for a book id, in this order (FR-36, `closeBook`): `libraryRows[id]` if connected, else `folderCards[key of the series card containing id]`, else the Continue reading button, else `viewButton` when the library has books, else the `Import EPUB` button, which is the only target on an empty library (EC-28, OQ-21). `closeBook` now restores focus with it, which it does not do today.
- Focus after a lifecycle action (evict or remove) is decided in one place, the existing restore after `confirmLifecycle`, which runs after `await refreshLibrary()`. The trigger is used first, when still connected, as today. Else, when the action came from an open folder: if the folder still exists, focus goes to the next member of `lastFolderMembers` after the acted-on book that is still listed, else the previous one; if the folder dissolved, focus goes to the surviving card (FR-27). Else the chain above applies, with the book's id. The lifecycle status is no longer the focus target. It stays a `role="status"` live region, and App sets `lifecycleMessage` after the `tick()` that moved the flows between folder and library, so the region announces it in its new place (OQ-20). The dissolution focus in `publish` (above) applies only when no lifecycle restore is pending, as after a fill or a sync, so focus is moved once.
- `escapeInner(): boolean`, in App, closes the topmost inner layer and returns `true`, or returns `false` when there is none. In order: an open book menu (the menu id is cleared and its cover button focused); a pending lifecycle confirmation (`cancelLifecycle()` unless `lifecycleBusy`; consumed either way); a pending resume review (`cancelResume()`). The folder dialog calls it (§5.1.7). In the grid, App `key()` calls it before its `!current` early return, after `onLifecycleKeydown`, and calls `preventDefault()` when it returns `true`. `onLifecycleKeydown` returns early on a `defaultPrevented` event, so one key never cancels twice (OQ-16, OQ-18).
- `{#snippet libraryFlows()}` holds `ResumeReview`, the lifecycle confirmation and `lifecycleMessage`, moved unchanged. `{#snippet appNotices()}` holds the `busy` and `error` notices. Each is rendered exactly once: inside `SeriesFolder` while a folder is open, and in its current place otherwise. While the View sheet is open, `appNotices` is rendered inside it. The sheet is never open while a flow is pending, because `viewDisabled` prevents that.
- Triggers: mount `reload().then(() => requestFill())`; `closeBook` calls `requestFill()` after `stopReader`; `refreshLibrary` awaits `reload()` and then calls `requestFill()` without awaiting it. `destroyed` is the `isCancelled` port. The stale comment above the mount backfill is replaced.

### 5.2 Data model changes

```
SQLite table: books                  no change (columns exist since catalog schema v3 to v5)
  read only: title_sort, authors_json, published, series, series_index, language
  not read:  metadata_checked, metadata_parser_version, other v3 columns, data

IPC reply: list_library item
+ titleSort: string | null           (added, optional for consumers)
+ authors: {name, sort}[] | null     (added)
+ published: string | null           (added)
+ series: string | null              (added)
+ seriesIndex: number | null         (added)
+ language: string | null            (added)
  id, title, author, filename        unchanged

TS type: BookMetadata                unchanged (no ~ or - entries)
TS type: LibraryStore.list / LibraryService.list
~ return type BookMetadata[] -> LibraryEntry[]   (widening subtype; every BookMetadata reader still type-checks.
                                                  Not breaking for consumers. Writers must use metadataOf.)
TS type: LibraryCard (series)
+ key: string                        (added)

localStorage: minima.library-view.v1 (new key, both runtimes, never synced)
+ { groupBy, sortBy, descending }

IndexedDB: no change, no version bump.

Migration: none (no schema change). Reversible: yes. Dropping the read fields needs no data change.
Backfill:  no new backfill. The existing catalog_backfill is only re-triggered (mount, reader close, refresh).
Downtime:  none
```

Breaking changes: **0**. The reply is additive, and older mocks that send four fields still decode. Rust `list()` changes its return type, but its only production caller is the command, whose JSON shape is a superset.

### 5.3 Events / Messages (if applicable)

No events or messages: no Tauri event, no outbox entry and no journal operation is added. `catalog_backfill` writes no column the outbox watches, and nothing in this slice writes the catalog (NFR-02). The only ordering rule is internal, the reload generation in §5.1.5:

```
Ordering:    per App instance, by reload start; the newest started reload is the only one published.
Idempotency: publish is idempotent (the shelf is replaced by a full list); a duplicate requestFill
             during a drain coalesces into one follow-up drain.
```

### 5.4 Resolved assumptions and points for §8

These are architect decisions, proposed for the owner. They are recorded here because this pass writes §4 to §6 only.

- **A-01** No new IPC command: `list_library` is extended (consolidated input 1). `language` is included so that titles get `lang` (bible §10). No other v3 column is read.
- **A-02** The `0101` rule lives in `toLibraryBook`, not in Rust or the parser, so it applies to stored rows and has one tested owner (OQ-07).
- **A-03** New strings not in bible §10 or OQ-01: `Order` / `Ordine` (visually hidden legend of the direction pair) and `Library · N books` / `Libreria · N libri`. To add to bible §10 with OQ-01.
- **A-04** One regroup per drain, at its end. No per-batch callback. A large first fill (up to 1024 books) regroups once.
- **A-05** Opening a book from a folder closes the folder, because the library unmounts under the reader as it does today. On return, focus goes to the folder card (FR-36).
- **A-06** `View` is disabled while a resume review or a lifecycle confirmation is pending, so the sheet never hides an open decision.
- **A-07** Spec impact: the spec canon is not bootstrapped. See §6.2.

---

## 6. Edge Cases, Spec Impact & Help Impact

<!-- OWNER: sp-architect for all three subsections (§6.1, §6.2, §6.3).
     sp-qa MUST cover §6.1 with tests in §7.1/§7.2 but MUST NOT modify §6.2 or §6.3.
     §6.2 is conditional — see spec-impact-trigger.md for inclusion rules.
     §6.3 is conditional — see help-impact-trigger.md for inclusion rules. -->

### 6.1 Edge Cases

UI states are named by bible section, because the bible has no state-ID scheme. "Library grid", "Series folders", "Sheet" and "Book actions" are the bible §6.6 and §6.3.1 component names.

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | **Empty library** (0 books), native or preview | The bible §6.6 empty state (*Nothing but the book. Import an EPUB to begin.*) is shown as today. No heading row, no `View` button and no group headings appear. `requestFill` still runs and finds nothing. |
| EC-02 | **One book**, or every book in one unknown group | One group, headed `Unknown author` or `Unknown year`. Under title grouping the heading is a range or `#`. The heading row reads `Library · 1 book`. |
| EC-03 | **List fails** at mount (native rejection) | `reload()` rejects. App's existing `fail(e)` shows the fixed notice and the shelf stays empty, as today. `requestFill` is not started, because the chain stops at the rejection. Nothing falls back to IndexedDB. |
| EC-04 | **One identity field invalid** in one row (bad id, `.epub` missing) | The whole list rejects (unchanged boundary rule), giving EC-03. Enriched fields never cause this. |
| EC-05 | **Malformed enriched data**: invalid `authors_json`, 33 authors, a wrong SQLite type, `series_index` NaN or infinite, an over-long series, `published` = `1813-13-99x` | Only that field is `null`, in Rust and again in the TS decoder. The book is listed and arranged with the fallbacks of §5.1.3. No notice appears (FR-02, NFR-03). |
| EC-06 | **Unfilled row** (backfill not run yet, `failed`, or no `dc:creator`) | It falls back to the plain title and plain author string. It sits under `Unknown author` only when the author string is blank too (FR-03). |
| EC-07 | `published` = `0101`, `0101-01` or `0101-01-01` | It is treated as undated: `Unknown year` group, last in both directions of the date sort, and no year in the folder caption (FR-04). |
| EC-08 | **Backfill held unresolved** (NFR-01) | The shelf, Continue reading and every card are visible and open on the first activation. The View sheet works. Only the regroup waits. |
| EC-09 | **Backfill rejects** after a partial fill | `failed('fill', e)` shows the existing `BACKFILL_FAILED_MESSAGE`, then a reload publishes the books already filled. The shelf stays usable. The next trigger retries from where the drain stopped. |
| EC-10 | **Concurrency: stale list.** A post-fill reload (g1) is in flight when a removal's `refreshLibrary` reload (g2) starts, and g1 resolves last | g1 is dropped and the removed book does not reappear (FR-08). g1's caller resolves `superseded` only after g2 has settled, so it never acts on the old shelf (OQ-19). If g1 rejects, its error is only logged and shows no notice. |
| EC-11 | **Concurrency: triggers during a drain.** `closeBook` and two `refreshLibrary` calls arrive while a drain runs | They coalesce into exactly one follow-up drain. There are never two concurrent `backfill_catalog_metadata` drains from one App. |
| EC-12 | **Concurrency: leased book.** A book is imported and opens straight away, so the backfill skips it under the lease | The `requestFill` after `closeBook` runs once `stopReader` has released the lease. The book is filled and regrouped on return to the library (FR-07). |
| EC-13 | **Unmount during a drain or reload** | `isCancelled()` stops the next drain call and every publish. A call already in flight finishes natively (existing `backfillUntilDone` contract). |
| EC-14 | **Concurrency: regroup while a layer is open.** A fill or sync publishes while the View sheet, a folder or a book menu is open | Sheet: the grid behind re-arranges, and the sheet and its focus stay. Folder: its members re-derive by `key`, and its scroll and focus stay unless the focused card left the folder, in which case focus moves to the Back button. Menu: if its book is no longer listed, App clears the menu id and focus goes to the fallback chain of §5.1.10. |
| EC-15 | **Folder dissolves** below two books (removal, eviction, or a fill that renames a series) while it is open | The folder closes without a close event. App focuses the surviving card with `preventScroll`. With zero survivors, focus goes to the fallback chain (FR-27). |
| EC-16 | **Series name variants** (`Little Women`, `little women `, `Líttle Women`) and a blank or whitespace series | Variants form one folder under one key. The display name is the lead book's name. A blank series is not a series (existing `fold` rule). |
| EC-17 | **Series positions**: equal, fractional, missing, negative, a large integer | The folder order is index ascending, ties by sort title, books without an index last. `Book N` shows the number with the language's decimal separator: `1.5` EN, `1,5` IT. |
| EC-18 | **Series across authors** under author grouping | The folder sits under the first author of its lowest-positioned book. Its subtitle names that author (spec O-24). |
| EC-19 | **Stored view unreadable**: invalid JSON, `null`, an array, an unknown `groupBy`, `descending` = `"yes"` | Each bad field takes its default, valid fields are kept, and no notice appears (FR-21). |
| EC-20 | **Saving the view throws** (quota, storage disabled in the WebView) | The choice applies for the session, the error is logged, no notice appears, and the next launch shows the last saved value or the default. |
| EC-21 | **Escape layering.** The book menu is open inside a folder, and the sync panel was open before the folder | The 1st Escape closes the menu only, and the dialog does not cancel. The 2nd closes the folder only. The sync panel and App `key()` never see either key, because the layer stops propagation (bible §9.3, OQ-10). |
| EC-22 | **Outside tap** while the book menu is open, in the grid or in a folder | Only the menu closes. That gesture opens no book and does not close the folder (FR-33). |
| EC-23 | **Notices while a layer is open**: an open failure from a folder, `Opening book…`, a lifecycle status | They render inside the top dialog, through the `appNotices` and `libraryFlows` snippets, so they are never hidden under the top layer or made inert. They render exactly once. |
| EC-24 | **Resume review raised from a folder**, then cancelled | The review shows inside the folder on `page.card`. Cancel leaves the folder open with focus on the book card, and no position changes (FR-31). Confirm opens the reader and closes the folder (§5.4 A-05). |
| EC-25 | **Removal confirmation** requested from a folder that then fails, or is dismissed with Escape | The bible §6.6 confirmation and status render inside the folder. Escape cancels the confirmation only and the folder stays open (OQ-16). On failure the folder and its books are unchanged, focus returns to the trigger, and the status is announced through its live region (FR-30, OQ-20). |
| EC-25a | **Removal from a folder that stays open** (three or more books) | Focus goes to the next listed member, else the previous one. The folder stays open and the status is announced (OQ-20). |
| EC-26 | **Menu on narrow or short screens**: a card in the 3rd column at 360 px, a card in the 1st column, a card in the last visible row, a landscape phone, RTL title text | The menu box stays within `[16 px, innerWidth - 16 px] × [16 px, innerHeight - 16 px]`, scrolling inside when taller than the viewport, with no horizontal overflow (NFR-05). Its targets are at least 48 px. The placement uses inline-start and inline-end, and flips upward near the bottom (OQ-17). |
| EC-26a | **Escape after Tab left the menu**, in the grid or in a folder | The menu closes and focus returns to its cover. The folder stays open (OQ-18). |
| EC-27 | **Long press, then tap** on the same or another book, with mouse or touch | The next activation opens the book on the first try (FR-32). A long press on a folder card does nothing and does not swallow the following tap (FR-28). |
| EC-28 | **Focus target gone** after the reader closes: the book was evicted or removed while elsewhere, or its folder dissolved | The chain is book card, then folder card, then Continue reading, then `View`. With an empty library there is no `View`, and focus goes to the `Import EPUB` button (FR-36, OQ-21). |
| EC-29 | **Duplicate titles** across a series and test fixtures (selector ambiguity) | Folder card names are `<series>, N books` and contain no book title. The Back button is named `Back`, not `Library`. One outer list named `Library` remains. |
| EC-30 | **E-ink appearance** | Sheet and folder are white with the 1.5 px black `--page-edge`. Folder frames are black. The selected radio is inverted. No grey and no animation (bible §8.2). |
| EC-31 | **Browser preview** with books imported before this slice | Grouped by the plain author string, sorted by title in practice (all dates null), with no folders and no year groups. The `Publication year` grouping shows one `Unknown year` group (FR-09). |
| EC-32 | **Italian device locale** | Every new string comes from `CATALOG.en` (FR-38). Collation still uses the device locale, as `arrangeLibrary` does today. |

<!-- CANON GAP: bible §6.6 Series folders names only the series title and the back action. The folder subtitle and the "Book N · year" captions come from the approved mockup (spec OQ-03). Bible §6.6 to be updated in the same change once the owner confirms. -->
<!-- CANON GAP: the bible defines no back-arrow glyph for the folder screen and no visible label for the Ascending / Descending group. This design uses a "back" line icon in the icon token style and a visually hidden legend "Order" / "Ordine" (§5.4 A-03). -->
<!-- CANON GAP: the interim book menu (spec OQ-09) is not a bible component. Its placement and dismissal rules here are temporary until the §6.6 book actions sheet is built. -->

### 6.2 Spec Impact (conditional)

**The trigger fires, but no delta can be written.** This slice changes user-visible behavior: grouping, sorting with direction, the `View` sheet, series folders, and the book menu's dismissal and placement. It also changes a public contract, the additive `list_library` reply. But `docs/canon/spec/` does not exist (no `INDEX.md` and no slice), so there is no `domain` to name, no heading to anchor and no `old` text to transcribe. Following `spec-impact-trigger.md` §5.2 step 1, no `spec-deltas` entry is written. A fabricated anchor would stop `/finalize-plan`.

**Canon gap record.** These are the claims to capture when the spec canon is bootstrapped (`canon-from-spec`), likely in a `library` slice:

1. The library grid is grouped by author (default), publication year or title, and sorted by publication date (default), author or title, ascending by default. The direction reverses cards within a group only. The choice is stored on the device under `minima.library-view.v1` and never synchronized.
2. Two or more local books whose series names match (case, accents and surrounding space ignored) form a folder card, which opens a full-screen list in series order. Evicted books do not count in this slice.
3. Books without stored metadata, and all books in the browser preview, are arranged by their plain title and author. A stored `0101` date counts as no date.
4. `list_library` returns `titleSort, authors, published, series, seriesIndex, language` as optional fields, `null` when absent or malformed.
5. The library's new strings exist in English and Italian, and the app displays English.

Validator: `python3 .claude/skills/spec-changelog/scripts/validate-spec-deltas.py docs/specs/sp-20261219-library-grid-grouping-spec.md` exited 2 on 2026-12-19, because PyYAML is not installed. There is also no canon directory to check against. This subsection is therefore **NOT VALIDATED**, not passed.

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

Vitest runs in a Node environment with no DOM, so Svelte components are covered in §7.2 and §7.3 only. Stub `localStorage` with `vi.stubGlobal` (as `last-read.test.ts` does) and drive async ordering with hand-resolved promises, never sleeps. Extend the existing files named below; do not repeat the seven grouping, sorting and folder cases already in `library-view.test.ts`.

Component behaviour (FR-17 to FR-19, FR-23 and FR-25 to FR-36, including the Svelte and `App.svelte` side of the others) has no unit level here and is covered by the Playwright tests of §7.2 and the rows of §7.3. FR-10 to FR-12 and FR-14 to FR-15 rest mainly on the existing `library-view.test.ts` cases, which must keep passing.

**Rust, `library_store.rs` test module**

- [ ] `LibraryStore::list` filled row — a row with all six columns set returns them unchanged, `book` equals the `BookMetadata` fixture, and `published = 0101-01-01` is passed through (FR-01, EC-07).
- [ ] `LibraryStore::list` unfilled row — all six columns NULL gives six `None` and the row is listed; so does a row with `metadata_checked = 'failed'` (FR-02, EC-06).
- [ ] `LibraryStore::list` corrupt columns, one case per column beside a well-formed second row — invalid JSON, `[]`, 33 authors, one author with a blank `sort` or a 1025-byte name (the whole field is `None`, never partial), `published = 1813-13-99x`, a 1025-byte or blank `series`, `title_sort` of 4097 bytes, `series_index` infinite (`9e999`) and non-numeric text, `language` with a space, `<` or 36 bytes. Only that field is `None`; both rows are returned and the call is `Ok` (EC-05).
- [ ] `LibraryStore::list` wrong types and limits — a BLOB (`x'00'`) in each text column and invalid UTF-8 (`CAST(x'ff' AS TEXT)`) give `None` (TEXT affinity converts numbers to text, so an integer is not a wrong-type case). The exact limits (4096, 1024 and 35 bytes, 32 authors) are accepted (EC-05).
- [ ] `LibraryEntry` serialization — the JSON has exactly `id, title, author, filename, titleSort, authors, published, series, seriesIndex, language`, flattened, with every enriched key present as `null` when absent (FR-01). The mocks cannot check this.

**`native-library.test.ts`, `library-repository.test.ts`**

- [ ] `listLibrary` decoding — a full row round-trips; a four-key row decodes with six `null` values; unknown extra keys are not copied into the entry.
- [ ] `listLibrary` per-field degradation — for each enriched key: wrong type, over bound (4097, 1025 code units, 33 authors), `NaN` and `Infinity` index, non-matching `published` and `language`. That field alone is `null`, and a sibling row is unaffected (EC-05).
- [ ] `listLibrary` failure — one row with a bad id or a filename without `.epub` rejects the whole list with `storage-error`, and the rejection carries no native message text (EC-04, EC-03).
- [ ] `browserLibraryStore.list` — a record saved before this slice returns the four fields plus six `null` values, with no IndexedDB version change (FR-09, EC-31).
- [ ] `LibraryService.getMetadata` — for an enriched entry returns exactly the four `BookMetadata` keys (`Object.keys`), so no enriched value reaches import or compare-and-swap.

**`library-entry.test.ts` (new)**

- [ ] `toLibraryBook` — stored `titleSort` and `authors` win; `null` title sort falls back to `title`; `null` or empty `authors` falls back to the author string as name and sort; a blank or whitespace author gives `[]` (FR-03, EC-06).
- [ ] `toLibraryBook` dates — `0101`, `0101-01`, `0101-01-01` and `null` give `null`; `0100`, `1010` and `1813-01-01` are kept; `series` and `seriesIndex` `0` are copied unchanged (FR-04, EC-07).

**`library-view.test.ts` (additions only)**

- [ ] `arrangeLibrary` series key — `Little Women`, `little women ` and `Líttle Women` give one card with one `key` and the lead book's name; a whitespace-only series gives ordinary cards (FR-22, EC-16).
- [ ] `arrangeLibrary` descending — `author` and `title` sorts reverse cards within a group; group order and folder member order do not change (FR-16).
- [ ] `arrangeLibrary` folder order — indexes `-1, 0, 1.5, 2, 3, 3, 100000` and one `null`, ties by sort title, unchanged for every `LibraryView` (FR-24, EC-17).
- [ ] `arrangeLibrary` placement — year grouping puts a folder under its lead book's year; author grouping puts a cross-author series under the lead's first author (EC-18).
- [ ] `arrangeLibrary` small and preview-shaped input — `[]` gives no groups; one book gives one group; all dates and series `null` gives one unknown year group and no folder (FR-09, EC-01, EC-02, EC-31).

**`library-refresh.test.ts` (new)**

- [ ] `reload` ordering — two reloads resolved in reverse order publish only the newer list; the older resolves `superseded`, and not before the newer list is published (held newer list: the older promise stays pending). A superseded rejection resolves `superseded` after the newer one settles, publishes nothing and does not call `failed` (FR-08, EC-10, OQ-19).
- [ ] `reload` error — the newest reload rejects with the list error and `publish` is not called, so the previous shelf stays (EC-03).
- [ ] `requestFill` outcomes — `updated > 0` re-lists once; `updated = 0` and `undefined` (preview) do not list; a rejected fill calls `failed('fill')` and still re-lists; a failing re-list calls `failed('list')`. The returned promise never rejects (FR-06, EC-09).
- [ ] `requestFill` single flight — three calls during a held drain give the same promise, never two concurrent `fill` calls, and exactly one follow-up drain; the follow-up runs even when the first drain rejected; a call after completion starts a new drain (FR-07, EC-11, EC-12).
- [ ] `libraryRefresh` cancellation — once `isCancelled()` is true, no follow-up drain starts and nothing is published by an in-flight list or fill; `fill` receives the same predicate (EC-13).

**`library-view-preference.test.ts`, `strings.test.ts` (new)**

- [ ] `normalizeLibraryView` — every valid combination is kept; `null`, an array, a string, unknown `groupBy` or `sortBy` and `descending: "yes"` take the default per field; extra keys are dropped (FR-21, EC-19).
- [ ] `loadLibraryView` / `saveLibraryView` — round-trip under `minima.library-view.v1`; missing key, invalid JSON and a throwing `getItem` give the default without throwing; `save` writes only the three normalised keys and lets a quota error propagate (FR-20, EC-20).
- [ ] `CATALOG` — both languages define the same keys with non-empty results; wording equals bible §10 where §10 defines it, and §8 OQ-01 and §5.4 A-03 otherwise; `books`, `booksInLibrary` and `libraryHeading` for 0, 1, 2; `bookNumber(1.5)` is `Book 1.5` / `Libro 1,5`; `UI_LANGUAGE` is `en` with `navigator.language` stubbed to `it-IT` (FR-37, FR-38, EC-17, EC-32).

### 7.2 Integration tests

**Native boundary (`cargo test --lib`)**

- [ ] `list_library` success — after a real import and `backfill_catalog_metadata`, the listed row carries the EPUB's title sort, authors, date, series, position and language; absent and removed books are still excluded (FR-01).
- [ ] `list_library` error — a poisoned lock returns `Err("Library lock poisoned")`; an unreadable database returns `Err`; malformed enriched data returns `Ok` (EC-03, EC-05).
- [ ] `list_library` privacy and sync safety — `list_library_never_selects_or_changes_publication_blob` passes unmodified, and listing adds no outbox row (NFR-02, NFR-03). `a_backfill_stages_nothing_in_the_outbox` already covers the fill; do not duplicate it.

**Playwright, Chromium and WebKit**

Put the new native scenarios in `e2e/library-grid.spec.ts` with a fake `__TAURI_INTERNALS__` that returns enriched `list_library` rows, changes them when a backfill resolves, can hold, release or reject each `backfill_catalog_metadata` and `list_library` call, records every command, and throws on unknown commands. Select the folder screen and sheet by role `dialog` and name. Give series fixtures titles that no other control name contains.

- [ ] `list_library` to grid — enriched mock rows produce author headings, date order and a folder; four-key rows (the existing mocks) produce the plain-string fallback with no alert (FR-01, FR-03).
- [ ] `list_library` rejection at mount — the fixed storage notice shows, no native text appears, the shelf is empty, no `backfill_catalog_metadata` is sent and IndexedDB is never opened (EC-03, EC-04).
- [ ] `list_library` rejection on a later reload — the books already shown stay, the fixed notice shows, and the next successful reload updates the shelf.
- [ ] Held backfill — every card and Continue reading are visible and enabled, a book opens, and the View sheet regroups while the command is unresolved (NFR-01, EC-08).
- [ ] Backfill resolves and rejects — `updated > 0` causes a second `list_library` and a regroup; a partial fill then `'fail'` shows the fixed message and the filled books regrouped (EC-09). Update the comment and name of the drain test in `native-storage.spec.ts`, which says nothing displays the new columns.
- [ ] Regression, mount-only fill — import a second series volume, which opens at once and is skipped by the mock while leased; return to the library. `release_book_lease` precedes the next backfill call and the folder appears without `page.reload()` (EC-12). Repeat for a book added by a sync run and by a lifecycle download.
- [ ] Triggers during a drain — hold a drain, cause a reader close and two refreshes, release: exactly one further drain, with never two calls outstanding (EC-11).
- [ ] Stale list — hold the post-fill `list_library`, confirm a removal, resolve the newer list first and the held one last: the removed book stays gone (FR-08, EC-10).
- [ ] Superseded caller — supersede the reload that follows a removal or an import and resolve the newer one late: once it resolves, which is only after the newer list is published, focus is on a connected element and the imported book has the right card (OQ-19).
- [ ] Catalog conflict resolve — the shelf is re-listed and the resolved book keeps its series and date.
- [ ] Teardown — open a book, or reload the page, during a held drain: no page error, and the fill resumes on return (EC-13).
- [ ] Regroup under a layer — publish while the View sheet, a folder and a book menu are each open: the sheet and its focus stay; the folder keeps its `key` and scroll, moving focus to `Back` only if the focused card left; the menu clears when its book is gone (EC-14).
- [ ] View persistence — reload restores all three choices; a corrupt stored value gives the default with no alert; a `setItem` that throws still applies the choice and shows no alert; no native command is sent by any view change (EC-19, EC-20, NFR-02).
- [ ] Empty and one-book library — native and preview: the empty state has no heading row, `View` or group heading; one book gives one group and `Library · 1 book` (EC-01, EC-02).
- [ ] Folder dissolution — a confirmed removal, a confirmed eviction and a fill that renames a series each close an open folder, focus the survivor (or the fallback chain with none) and leave no dialog in the DOM (EC-15). A removal from a three-book folder keeps it open and focuses the next book (the previous one for the last); in both cases the `role="status"` message is present once and focus moves only once (EC-25a, OQ-20).
- [ ] Escape layering — sync panel open, then folder, then menu: the first Escape closes only the menu, the second only the folder, and the sync panel is still open (EC-21).
- [ ] Regression, lifecycle Escape inside a folder — with a confirmation pending in the folder, Escape cancels the confirmation only; a second closes the folder. `cancelLifecycle` sends no mutating command. Same with focus moved off the confirmation to a folder card, and with `lifecycleBusy`, where Escape does nothing and the folder stays (OQ-16).
- [ ] Regression, swallowed tap — mouse hold 500 ms, release over the menu, click another book: it opens on the first click; same by touch events; a long press on a folder card followed by a tap opens the folder (EC-27).
- [ ] Regression, menu dismissal — focus enters the menu; Escape returns it to the cover; an outside pointer down closes only the menu and that click opens nothing, in grid and folder; with every action disabled focus goes to `Cancel`; the document listeners are gone after close, shown by the next click working; after Tab moves focus out of an open menu, Escape still closes the menu only and focuses its cover, in grid and folder (EC-22, EC-26a).
- [ ] Regression, menu placement — at 360, 390 and 900 px, for first, third and last-column cards in the last visible row and in a folder, with RTL title text: the menu box is inside the viewport on both axes and `scrollWidth <= clientWidth` (EC-26, NFR-05).
- [ ] Flows and notices over a folder — `Opening book…`, an open failure, lifecycle status, a failed removal and the resume review each appear exactly once, inside the dialog, and are operable; after closing the folder they are not duplicated (EC-23, EC-24, EC-25).
- [ ] Focus fallback — after the reader closes: card, folder card, `Continue reading`, `View`, and the import button on an empty library (EC-28, OQ-21).
- [ ] Selectors and names — one outer list named `Library`; folder card named `<series>, N books`; the folder back button named `Back`; `book-title-<id>` ids unique with a folder open (EC-29).
- [ ] Appearance and accessibility — seed `minima.appearance.v1` with each appearance and check grid, sheet, folder and menu: targets at least 48 × 48, text contrast at least 4.5:1, E-ink white with 1.5 px black edges, black frames, inverted selection, no transition or animation; extend the Tab enumeration in `accessibility.spec.ts` to the new controls (EC-30, NFR-04).
- [ ] Preview — imported books group by plain author and, under `Publication year`, in one `Unknown year` group with no folder; no book menu actions are offered (EC-31, FR-09).
- [ ] Italian locale (`locale: 'it-IT'`) — all new strings are English (EC-32).
- [ ] Untrusted text — a title, author and series containing `<img src=x onerror=...>` render as literal text in card, folder heading and subtitle, with no element created.
- [ ] Series variants and positions — name variants give one folder card; equal, fractional, missing and negative positions render in order with `Book 1.5` (EC-16, EC-17, EC-18).
- [ ] No network or writes — grouping, sorting, folder use and fill make no request off the app origin and send no mutating or provider command beyond the backfill (NFR-02).

**Gates and manual review**

- [ ] NFR-06 — run one at a time: `npm run check`, `npm test`, `cargo test --lib --locked`, `npm run test:tooling`, `npm run test:e2e`; existing specs keep their assertions (`.shelf .book`, list named `Library`, four `.lifecycle-actions` buttons in the disabled-controls test).
- [ ] NFR-07 — `ui-designer` compares grid, View sheet and folder screen with the `library-grouped-*`, `library-view-sheet-*` and `series-folder-*` mockups in Paper, Night and E-ink; cloud marks, progress and the Settings gear are excluded.

### 7.3 Acceptance tests

Folder, series, year and lifecycle scenarios run against the Playwright native mock, since the browser preview has no series or year. Native-side scenarios of FR-01 to FR-04 are covered by Rust or Vitest tests where the mock cannot reach. "Existing tests affected" comes from the assessment and was not executed.

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | Native mock lists two books with full stored metadata | the library loads | the cards are grouped and ordered from the stored authors, dates, series and positions, not from the plain strings |  |
| FR-01 | A catalog row with every enriched column empty | the native list is read | the row is returned with its four identity fields and each enriched field absent |  |
| FR-02 | One row holds unparsable authors data and a non-finite series position, another is well formed | the library loads | both books are listed, the bad fields count as absent and no error notice appears |  |
| FR-02 | A row whose series value is over the accepted length or of the wrong type | the library loads | only that field is absent; the rest of the row is used |  |
| FR-03 | A native book with title and author but no sort title or authors list | grouped by author | it sits under its plain author string, not under `Unknown author` |  |
| FR-03 | A book with neither an authors list nor an author string | grouped by author | it sits under `Unknown author`, last |  |
| FR-04 | A book stored with `published` = `0101-01-01` | grouped by publication year | it sits under `Unknown year` and no `0101` heading exists |  |
| FR-04 | The same book and a book dated 1813 | sorted by publication date in either direction within a group | the `0101` book is last |  |
| FR-05 | The backfill command never resolves (native mock) | the app launches | every book card is visible and opening one reaches the reader |  |
| FR-05 | The backfill command rejects | the app launches | the shelf stays complete and usable | `e2e/native-storage.spec.ts` backfill cases (comment and listing order) |
| FR-06 | Unfilled books in the native mock | the launch backfill reports updated books | the groups and folders reflect the new metadata without a reload | `e2e/native-storage.spec.ts` |
| FR-06 | The backfill fills some books and then fails | the failure is reported | the books already filled are shown regrouped and the shelf stays usable |  |
| FR-07 | A second volume of a series is imported while running (native mock) | the reader returns to the library after the import opens it | the series appears as a folder without a restart |  |
| FR-07 | A fill is already running when another book arrives from a sync or download | both finish | the later book is filled too, with no restart and no second concurrent fill |  |
| FR-08 | A reload is in flight | a book is removed and the older reload resolves last | the removed book does not reappear |  |
| FR-08 | Two reloads resolve out of order | the older one resolves second | the newer list stays on screen |  |
| FR-09 | Two imported books with the same author in the browser preview | the library loads | both sit under one heading with the plain author string and no folder exists |  |
| FR-09 | Books whose EPUBs declare a series and a date, in the preview | grouped by publication year | all books sit under `Unknown year` and no folder exists |  |
| FR-10 | Books by Austen and Alcott and one without author | the app launches with no stored view | headings are the author names, Alcott before Austen by sort name, `Unknown author` last, in the bible §6.6 Library grid heading style (italic page serif, 15 px, `page.ink-muted`) above three-column covers on a phone | `e2e/covers.spec.ts` (`.shelf` selector), `e2e/accessibility.spec.ts` (single list named `Library`) |
| FR-10 | A book with two authors | grouped by author | it appears once, under the first author only |  |
| FR-11 | Books dated 1868, 1813 and none | `Publication year` is chosen | headings read 1868, 1813, `Unknown year` in the bible §6.6 group heading style |  |
| FR-11 | The same books with `Descending` | grouped by publication year | the headings keep that order and `Unknown year` stays last |  |
| FR-12 | Sort titles `Émile`, `Kim` and `1984` | `Title` grouping is chosen | `Émile` is under `D–F`, `Kim` under `J–L`, `1984` under `#`, last, in the bible §6.6 group heading style |  |
| FR-12 | No book falls in `V–Z` | grouped by title | no empty `V–Z` heading is shown |  |
| FR-13 | One author with books dated 1815 and 1813 | the default view is shown | 1813 precedes 1815 |  |
| FR-13 | An undated book in the same group | the direction is switched to `Descending` | 1815 precedes 1813 and the undated book is still last |  |
| FR-14 | A year group with authors of different sort names | `Author` sort is chosen | cards follow the sort names, not the display names |  |
| FR-14 | Two books by one author, dated 1815 and 1813, and two more sharing one date | sorted by author | 1813 precedes 1815, and the two sharing a date follow their sort titles |  |
| FR-15 | Titles with sort titles `Odyssey, The` and `Persuasion` | `Title` sort is chosen | cards follow the sort titles |  |
| FR-15 | Two books with equal sort titles | sorted by title | they are ordered by first author sort name |  |
| FR-16 | Two author groups and a folder | `Descending` is chosen | cards reverse within each group, the group order is unchanged, and the folder still opens in ascending series order |  |
| FR-16 | No stored view | the sheet is opened | `Ascending` is the selected state, shown by more than colour |  |
| FR-17 | A populated library | `View` is activated | a sheet in the bible §6.3.1 pattern opens (`page.card`, 24 px top corners, grab handle, 1 px `page.rule` edge, no shadow or scrim, title `View` and close icon) with radio groups `Group by` and `Sort by` and the `Ascending` / `Descending` switch |  |
| FR-17 | A viewport 600 px or wider, and separately the E-ink appearance | the sheet is open | it is a trailing side sheet at `panel.width` on the wide screen, and in E-ink it is white with a 1.5 px black edge and no grey or animation |  |
| FR-18 | The sheet is open on the default view | `Title` grouping is selected | the grid behind shows title headings before the sheet is closed, and the radio state matches, per bible §6.6 |  |
| FR-18 | The sheet is open | the choice already selected is activated again | the arrangement and the stored view are unchanged |  |
| FR-19 | The sheet was opened with the keyboard | Escape is pressed | only the sheet closes and focus is visibly on `View`, per bible §9.3 and §11 |  |
| FR-19 | The sheet is open over the library | Tab is pressed repeatedly | focus never reaches the library behind, which is inert, per bible §11 |  |
| FR-20 | Grouping `Title`, sort `Author`, `Descending` chosen | the app is reloaded | all three are restored |  |
| FR-20 | A view was changed | the outbox and sync payload are inspected | nothing about the view is in them |  |
| FR-21 | The stored value is not valid JSON | the app launches | the default view is shown with no error |  |
| FR-21 | The stored value has one unknown field value and two valid ones | the app launches | the unknown one takes its default and the valid ones are kept |  |
| FR-22 | Books with series `Little Women` and `little women ` (native mock) | the library loads | one folder card sits in the group of the lowest-positioned book: first book cover over two 1 px offset `page.rule` frames, series title in the cover-title style, `2 books` in the author style, per bible §6.6 Series folders |  |
| FR-22 | A series with a single listed book, including one whose other volume was evicted | the library loads | that book is an ordinary card and no folder exists |  |
| FR-23 | A folder card | it is tapped or activated by keyboard | a full-screen list in the grid style opens per bible §6.6, on the current page appearance, with the series title as heading and a back control named `Back`; the library behind is inert |  |
| FR-23 | The folder screen is open | a book is activated | that book opens in the reader |  |
| FR-24 | Positions 2, 1.5, 1, one book without position and two sharing position 3 | the folder is opened | the order is 1, 1.5, 2, the two 3s by sort title, then the unpositioned book, in the grid style of bible §6.6 |  |
| FR-24 | `Descending` and `Title` sort are selected | the folder is opened | the series order is unchanged |  |
| FR-25 | A series with positions and dates, spanning two authors | the folder is opened | the subtitle names the first author of the lowest-positioned book with the book count, captions read `Book 1 · 1868` in `page.ink-muted`, and no footnote is shown (series-folder mockup) |  |
| FR-25 | A book without position and another without date | the folder is opened | captions show only the known part, with no stray separator, and none when both are unknown |  |
| FR-26 | A folder opened after scrolling the library | the back control is activated | the library returns at the same scroll position with focus on the folder card, visible per bible §11 |  |
| FR-26 | A folder is open with the book actions menu open inside it | Escape is pressed twice | the first press closes the menu and the second closes the folder |  |
| FR-27 | An open folder with two books | one is removed from the library and confirmed | the folder screen closes, the remaining book is an ordinary card per bible §6.6 and has focus |  |
| FR-27 | An open folder with two books | `Remove downloaded copy` is used on one | the same dissolution happens |  |
| FR-28 | A folder card | it is long-pressed or right-clicked | no minima menu opens and the card keeps its bible §6.6 appearance |  |
| FR-28 | A folder card | it is long-pressed and then tapped | the folder opens on the first tap |  |
| FR-29 | A book in a folder | its actions are opened by long press, right-click or keyboard | `Remove downloaded copy` and `Remove from library` appear exactly when they would in the grid, with no new buttons drawn on the cover (bible §6.6) | `e2e/materialization-lifecycle.spec.ts` (check for flat-shelf selectors) |
| FR-29 | A lifecycle operation or resume choice is pending | the menu is opened on any card | the actions are disabled |  |
| FR-30 | A folder is open | `Remove from library` is chosen | the confirmation is visible above the folder, has focus and can be confirmed or cancelled, using bible §6.6 wording and controls as today |  |
| FR-30 | A folder is open and the removal fails or is cancelled | the flow ends | the status or the unchanged folder is visible there and no book is lost |  |
| FR-31 | A book in a folder has a resume conflict | it is opened | the resume review is visible above the folder on the `page.card` surface and either choice works |  |
| FR-31 | The same review | it is cancelled | the folder is still open and no reading position changed |  |
| FR-32 | A card menu was opened by a mouse long press | the button is released and another book is clicked | that book opens on the first click |  |
| FR-32 | A menu opened by touch long press and then dismissed | the same book is tapped | it opens on the first tap, and the menu keeps its bible §6.6 trigger gestures |  |
| FR-33 | The menu is open | Escape is pressed | the menu closes and focus returns to its book, per bible §9.3 |  |
| FR-33 | The menu is open inside a folder | a tap lands outside it | only the menu closes; the folder stays and no book opens |  |
| FR-34 | A 360 px wide viewport | the menu is opened on a third-column card | the menu is fully on screen with no horizontal scrolling, and its targets are at least 48 px (bible §11) |  |
| FR-34 | The same viewport | the menu is opened on a first-column card in a folder | it is fully on screen |  |
| FR-35 | Nine books of which four form a folder | the library loads | the heading reads `Library · 9 books` in the bible §6.6 heading style and Continue reading sits above the first group |  |
| FR-35 | The last read book is inside a folder | Continue reading is activated | that book opens |  |
| FR-36 | A book inside a folder was opened from it | the reader closes with the folder closed | focus is visible on the folder card, per bible §11 |  |
| FR-36 | That folder no longer exists | the reader closes | focus is visible on the book card, or on Continue reading or `View` if it has no card |  |
| FR-37 | The catalog | it is checked by a unit test | every key has a non-empty English and Italian entry with the wording of bible §10 where §10 defines it |  |
| FR-37 | A count of 1 and of 2 | each language formats `N books` | they give `1 book` / `2 books` and `1 libro` / `2 libri` |  |
| FR-38 | A device or browser set to Italian | the library, View sheet and folder are used | all strings added by this slice appear in English, in sentence case per bible §10 |  |
| FR-38 | The View sheet with an Italian locale | it is opened | no Italian string is mixed into the English screens |  |
| FR-01 | Native rows with full metadata | the grid renders | headings and cards follow bible §6.6 Library grid and Grouping and sorting |  |
| FR-25 | A folder whose lead book has no author | the folder is opened | the subtitle shows the count only, under the series title, with the bible §6.6 Series folders title and back action unchanged <!-- CANON GAP: bible §6.6 defines no folder subtitle or captions (OQ-03) --> |  |
| FR-02 | One row with bad enriched fields | the grid renders | its card has the same bible §6.6 anatomy (2:3 cover, title, author) as the others, with no warning mark |  |
| FR-03 | An unfilled row beside a filled one | the grid renders | both use the bible §6.6 card and group heading styles |  |
| FR-04 | A book dated 0101 in a series with a position | the folder is opened | its caption shows the position only, with no year and no stray separator (bible §6.6 Series folders) |  |
| FR-05 | A backfill that is held | the shelf is shown | it is the normal bible §6.6 grid with no spinner, placeholder or banner (calm, §6.7) |  |
| FR-05 | The list command rejects at launch | the app launches | a fixed notice shows per bible §6.7, no native text appears and no backfill is requested |  |
| FR-06 | An open View sheet while a fill is held | the fill resolves | the grid regroups behind the bible §6.3.1 Sheet, which stays open with its focus |  |
| FR-07 | An imported book left in the reader and skipped by the backfill | the reader is closed | the book moves to its bible §6.6 group or folder once the lease is released |  |
| FR-08 | The reload that follows a fill is superseded and then fails | the newer reload has resolved | the bible §6.6 grid shows the newer list and no notice appears |  |
| FR-09 | A preview book | the card is long-pressed | no removal action is offered, and the card follows bible §6.6 |  |
| FR-13 | Books sharing a publication date | the default view is shown | they follow sort title, in the bible §6.6 grid |  |
| FR-14 | The sheet | `Author` sort is chosen | its radio is selected and the grid reorders per bible §6.6 Grouping and sorting |  |
| FR-15 | A folder among ordinary cards | `Title` sort is chosen | the folder card takes the place of its lead book, keeping its bible §6.6 Series folders anatomy |  |
| FR-16 | The E-ink appearance | the sheet is open | the selected direction pill is inverted per bible §8.2 |  |
| FR-17 | An empty library, and separately a pending removal confirmation | the library is shown | there is no `View` button on the empty state and `View` is disabled during the confirmation (bible §6.6) |  |
| FR-20 | Saving the view throws | a choice is made | the grid applies it, per bible §6.6, with no notice |  |
| FR-21 | A stored unknown `groupBy` | the sheet is opened | the default `Author` radio is selected, per bible §6.6 |  |
| FR-23 | A resume review or an open operation is pending | the folder card is inspected | it is disabled like a book card (bible §6.6, §11) |  |
| FR-30 | A removal confirmation is pending inside a folder | Escape is pressed | only the confirmation is dismissed, the folder stays open and focus returns to the book (bible §9.3; see OQ-16) <!-- CANON GAP: bible §6.6 specifies a confirmation dialog and no eviction confirmation; the interim inline confirmation is not a canon component --> |  |
| FR-31 | A resume review raised inside a folder | Escape is pressed | only the review is cancelled, the folder stays open and focus is on the book card (bible §9.3) |  |
| FR-33 | The menu is open in a folder and Tab has moved focus out of it | Escape is pressed | only the menu closes and the folder stays open (bible §9.3; see OQ-18) |  |
| FR-34 | A card in the last visible row, in the grid and in a folder | the menu is opened | the whole menu is visible vertically and horizontally, with 48 px targets (bible §11; see OQ-17) |  |
| FR-36 | The library is empty when focus must be restored | the flow ends | focus is visibly on the import button (bible §11) |  |

---

## 8. Open Questions

- [ ] **OQ-01** — [ASSUMED] **Italian wording not in bible §10:** `Unknown author` = `Autore sconosciuto`, `Unknown year` = `Anno sconosciuto`, `1 book` / `N books` = `1 libro` / `N libri`, `Back` = `Indietro`, `Close` = `Chiudi`, `N books in your library` = `N libri nella tua libreria`, `Book N` = `Libro N`. To be added to bible §10 once approved.
- [ ] **OQ-02** — [ASSUMED] **Catalog scope:** only strings this slice adds (including the `Library · N books` heading if it is moved into the new grid). No language detection or switch. Italian fit on small screens stays unverified until slice 5.
- [ ] **OQ-03** — [ASSUMED] **Folder subtitle and captions (FR-25):** kept as the approved mockup shows them, although bible §6.6 does not mention them and says "grid style", and AGENTS.md makes the bible win over a disagreeing image. The mockups README states the opposite precedence. Owner to confirm, and bible §6.6 to be updated in the same change. The mockup footnote is dropped because it describes cloud marks and finished checks, which are out of scope.
- [ ] **OQ-04** — [ASSUMED] **Evicted books** are not listed in this slice, so they do not count toward the two-book threshold and eviction can dissolve a folder. LIB-011 counting of remote-only books arrives with slice 3.
- [ ] **OQ-05** — [ASSUMED] **Sort keys** come from the EPUB, so a synced or renamed displayed title or author can sort or group by the older value. Accepted for this slice. During a fill, one writer may briefly appear under two headings.
- [ ] **OQ-06** — [ASSUMED] **View persistence** uses the key `minima.library-view.v1` (LIB-010) in device storage on both the native app and the preview, not the native settings allowlist.
- [ ] **OQ-07** — [ASSUMED] **Year 0101** is Calibre's "no date" value and is treated as absent at read time; stored rows are not rewritten.
- [ ] **OQ-08** — [ASSUMED] **Android system back** does not close the sheet or folder in this slice (no history handling exists anywhere in the app today). Escape and the on-screen back and close controls do. Confirm, or add it as a requirement. Not verified on a device.
- [ ] **OQ-09** — [ASSUMED] **Book actions** stay as the existing menu with `Remove downloaded copy` and `Remove from library`; the bible §6.6 actions sheet waits for a later slice. Only the three listed defects are fixed (FR-32 to FR-34).
- [ ] **OQ-10** — [ASSUMED] **Menu layering:** Escape closes the topmost layer only (menu, then sheet or folder), per bible §9.3.
- [ ] **OQ-11** — [ASSUMED] **Unreadable stored view** falls back silently (FR-21): it is a view preference with no user data at risk.
- [ ] **OQ-12** — [ASSUMED] **NFR thresholds:** 360 CSS px as the narrowest tested width, and "0 open Critical or High findings" as the meaning of "ui-designer checked".
- [ ] **OQ-13** — [ASSUMED] **Header icons:** the mockups show the sync icon and Settings gear; this slice does not change the library header.
- [ ] **OQ-14** — [ASSUMED] **Vision alignment:** no conflict found. Grouping and sorting are a small owner-approved view choice, not the deep customizing of NG3; nothing is added to the reading view (D2) and no stats appear (NG1). This rests on the parent delta, which is the approval LIB-007 asked for.
- [ ] **OQ-15** — [ASSUMED] **Not verified:** no installed Linux, Android or iOS smoke and no device run is part of the done criteria.
- [x] **OQ-16** — [RESOLVED] Escape on a pending confirmation is consumed by the confirmation itself, or routed through `escapeInner()` when focus is elsewhere in the folder; it cancels the confirmation and never closes the folder (§5.1.7 steps 2 and 5, §5.1.10). Original: **[BLOCKS FR-30] Escape on a removal confirmation inside a folder.** The confirmation is dismissed today by a `window` listener (`onLifecycleKeydown`). §5.1.7 step 2 makes the folder dialog stop Escape propagation without `preventDefault`, so Escape would close the folder and leave the confirmation pending. §5.1.7 needs the confirmation to consume Escape itself (as `ResumeReview` does), or the dialog to defer to it.
- [x] **OQ-17** — [RESOLVED] The menu is fixed-positioned and clamped on both axes, flips upward near the bottom, scrolls when taller than the viewport, and follows resize and scroll (§5.1.7 FR-34, EC-26). Original: **FR-34 vertical placement.** FR-34 says wholly inside the viewport; §5.1.7 and EC-26 place and bound the menu horizontally only. A card in the last visible row can open the menu below the fold. The design needs a vertical rule.
- [x] **OQ-18** — [RESOLVED] Escape anywhere goes through `escapeInner()`, which closes an open menu first, from the folder dialog and from App `key()` in the grid (§5.1.10, EC-26a). Original: **Menu Escape with focus outside the menu.** §5.1.7 handles Escape on the menu only. After Tab leaves an open menu, Escape closes the folder (or does nothing in the grid), against FR-33 and EC-21.
- [x] **OQ-19** — [RESOLVED] A superseded `reload()` resolves only after the newest reload has settled, so callers never act on the old shelf (§5.1.5). Original: **Superseded reload.** `reload()` resolves `superseded` before the newer list is published (§5.1.5), so `importFile` and focus restore can act on the old shelf. Decide whether callers wait for the newest publish.
- [x] **OQ-20** — [RESOLVED] One restore decides focus: the trigger, else the next or previous folder member if the folder stays, else the survivor if it dissolved, else the chain. The status stays a live region and is not focused (§5.1.10, EC-25, EC-25a). Original: **Focus after a removal from a folder.** Today, when the row is gone, focus goes to the lifecycle status. §5.1.10 lists a chain without the status, and FR-27 wants the surviving card. Decide which wins, both when the folder dissolves and when it stays open. §7 tests assume the survivor on dissolution.
- [x] **OQ-21** — [RESOLVED] The chain ends at `View` only when books exist, else at `Import EPUB` (§5.1.10, EC-28). Original: **Empty-library focus target.** EC-28 ends the fallback chain at the import button; §5.1.10 ends at `View`, which does not exist on an empty library. §7 follows EC-28.
- [ ] **OQ-22** — **Confirmation wording.** The FR-30 row says "bible §6.6 wording and controls as today", which differ: the app shows `Confirm removal` and `Confirm eviction` with its own copy, while bible §6.6 has a dialog with `Remove`, `Cancel` focused first and no confirmation for `Remove downloaded copy`. §7 assumes today's behaviour (OQ-09). Owner to confirm.
- [ ] **OQ-23** — **Undated books under `Author` sort.** FR-14 does not place them; the existing module puts them first when ascending and last when descending among one author's books, unlike the date sort (FR-13). Owner to confirm.
- [ ] **OQ-24** — **New strings to approve:** `Order` / `Ordine` and `Library · N books` / `Libreria · N libri` (§5.4 A-03), with OQ-01, then add to bible §10.
- [ ] **OQ-25** — [ASSUMED] **Folder behaviour to confirm** (§5.4 A-05, A-06): opening a book closes its folder, and `View` is disabled while a resume review or removal confirmation is pending.
- [ ] **OQ-26** — [OQ-CANON-GAP] Bible §6.6 does not define the folder subtitle and captions, a back glyph, the direction legend, or the interim book menu and its confirmation (§6.1 comments). Related to OQ-03 and OQ-09.
- [ ] **OQ-27** — **Test limits.** NFR-02's outbox clause is verifiable only in Rust (the Playwright mock has no outbox). `cargo test` cannot drive the Tauri command through a WebView, and Playwright never runs native code, so the real reply reaching the UI is not exercised end to end. A SQLite `NaN` is stored as NULL, so EC-05's NaN case exists only in the TypeScript decoder.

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
