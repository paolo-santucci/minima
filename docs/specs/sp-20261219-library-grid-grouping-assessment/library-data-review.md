# Library data path: pre-implementation review (grid slice 1)

Scope: static review on `feature/library-grid` at da419e4. No tests, type-check or builds were run (read-only). Spec: LIB-003, LIB-010, LIB-011, UX-018, UX-019.

## Summary

The foundations are sound: enriched columns, a bounded idempotent backfill and a pure `arrangeLibrary` exist and are tested. Nothing reads the columns, `arrangeLibrary` has no caller, and backfill runs only at app mount. The slice is feasible with no schema change and no new command. Verdict: ready to plan, provided C1 to C3 are planned as tasks.

## Findings

### Critical (the feature is wrong without these)

**C1. Imported books get no metadata until the next launch.** `src/App.svelte:391-403` is the only backfill caller; import (`:654-655`) only re-lists, and `import_local_publication` fills no columns. Sync inserts and downloads are the same. A new series volume would sit under "Unknown author" outside its folder. Import also opens the book at once, and backfill skips leased books (`src-tauri/src/catalog_backfill.rs:171`).
Fix: a small single-flight "fill then re-list" owner (new module), triggered at mount, after returning from the reader (once the lease is released), and after `refreshLibrary`. A trigger arriving during a drain must queue one more drain.

**C2. Unfilled rows must fall back to plain `author` and `title`.** `title_sort` and `authors_json` are NULL for unchecked books, `failed` books, and permanently for EPUBs with no `dc:creator`. Mapping NULL to `authors: []` puts the whole shelf under "Unknown author" on first launch.
Fix: `titleSort: row.titleSort ?? row.title`; `authors: row.authors?.length ? row.authors : row.author ? [{ name: row.author, sort: row.author }] : []`. The browser preview uses the same function with `published`, `series` and `seriesIndex` null.

**C3. Do not add the new fields to `BookMetadata`** (spec section 7 suggests it). It is the import request payload (`native-library.ts:99`), the `PartialEq` compare-and-swap row in materialization and conflict code (`App.svelte` `expectedOf`), and `App.svelte:749` replaces list entries with a 4-field record.
Fix: a separate read type, `LibraryEntry extends BookMetadata` (TS), and a Rust struct with `#[serde(flatten)] metadata: BookMetadata` plus the optional fields. After a conflict resolve, re-list instead of splicing.

### Important

**I1. Calibre's "no date" sentinel becomes year 0101.** `src-tauri/src/epub_metadata.rs:249-262` accepts any four digits, and Calibre writes `0101-01-01` for an undefined publication date. Such books form a "0101" group and sort first.
Fix in the read mapping: `published?.startsWith('0101') ? null : published`. A parser-only fix would not repair stored rows, because a version bump re-reads only `failed` rows (`catalog_backfill.rs:70-79`).

**I2. A late re-list can overwrite a newer one.** `books` is assigned at `App.svelte:393, 544, 654, 749` with no ordering guard; adding post-backfill reloads makes this reachable (stale list after removal).
Fix: one `reload()` with a generation counter (`const g = ++generation; const next = await listBooks(); if (g === generation) books = next;`).

**I3. Backfill gives no progress signal.** There is no event; the only signal is the resolved promise of `backfillCatalogMetadata()` with totals. It can reject after partly filling.
Fix: re-list when `updated > 0`, and also in the failure branch. Show the shelf first (as now). For a large library (8 books per call, max 1024 per drain) either accept one regroup at the end or add an `onBatch` callback to `backfillUntilDone`. Update the stale comment at `App.svelte:395-397`.

**I4. Enriched decoding must degrade per field.** `listLibrary` (`native-library.ts:66-82`) rejects the whole list on one bad item. Keep that for the four identity fields; turn a malformed optional field into null. On the Rust side, unparsable `authors_json` must become `None`, not an error. Bounds: 32 authors, 1024 bytes per field, finite `series_index`.

**I5. A privacy test constrains the SQL.** `library_store.rs:674` asserts `LIBRARY_LIST_SELECT` contains no `"data"`. Selecting `metadata_checked` or `metadata_parser_version` would fail it. Neither is needed with C2; do not weaken the assert.

**I6. The library has no Escape or layer handling.** `key()` returns early with `!current` (`App.svelte` around line 1244). The View sheet and full-screen folder need Escape, focus trap or inert background, and focus return. `libraryRows` focus restore (`:992-998`) must cope with a row that now lives inside a folder, and an open folder must close or become plain cards when it drops below 2 books.

**I7. Grouped lists break existing selectors and a11y naming.** `e2e/accessibility.spec.ts:584-586` expects a single list named `Library`; `covers.spec.ts:42` uses `.shelf .book`. Decide the structure (region "Library" containing headed lists) before writing markup. Book actions, long press, cover loading and `aria-describedby="book-title-<id>"` must be one component used by both grid and folder, not copied.

### Suggestion

- `App.svelte` is 1503 lines. Extract the card (with actions), shelf, View sheet and folder screen into components before adding grouping.
- Store the view in `localStorage` `minima.library-view.v1` in both runtimes (pattern: `appearance.ts` load/save with normalize). Do not add it to `SettingsRepository`, whose native side allows ten keys only.
- `title_sort` and authors come from the EPUB, while the displayed title and author may be a synced or conflict-resolved value. Sort order can then differ from the visible text. Accept and document.
- `arrangeLibrary`: letters without NFD decomposition (`Ø`, `Ł`, `Æ`) fall in `#`; acceptable per spec.

## What was done well

- `library-view.ts` is pure, storage-agnostic, returns `label: null` for unknown groups (ready for EN/IT), and matches LIB-010/011 including folder placement.
- Backfill is bounded, lease-aware, parser-versioned, writes nothing the outbox watches, and runs off the library lock.
- Catalog listing is strictly decoded at the IPC boundary and never touches book BLOBs, with a test that enforces it.

## Spec Inputs

### Enriched data that exists (`books`, all nullable)

- v3: `subtitle`, `title_sort`, `authors_json` (`[{"name","sort"}]`, NULL if none), `published` (`YYYY[-MM[-DD]]`), `series`, `series_index REAL`, `publisher`, `language`, `isbn10`, `isbn13`, `subjects_json`, `pages`.
- v4/v5 bookkeeping: `metadata_checked` (NULL, `parsed`, `failed`), `metadata_parser_version` (current 2). v6 to v8 concern remote tables only.
- The grid needs only `title_sort`, `authors_json`, `published`, `series`, `series_index`. These map one to one onto `LibraryBook`.

### Backfill

- Command `backfill_catalog_metadata({limit?})` returns `{updated, remaining, failed}`; default 8, max 32; only present, non-removed, unleased books.
- Drain: `backfillUntilDone` (max 128 calls; stops on 0 remaining or no progress). Exposed as `backfillCatalogMetadata(isCancelled)` in `storage.ts`; `undefined` in preview.
- See C1, I2, I3 for triggers and completion.

### Read command: recommended, extend `list_library`

Optional fields on the existing reply need no registration change. Touch: `library_store.rs` (SELECT, new struct, `list()`; its only production caller is the command at `:283`), `native-library.ts` (decoder), `library-repository.ts` (`LibraryStore.list`, `browserLibraryStore`, `LibraryService.list/getMetadata`), `storage.ts` (`listBooks`, the inline native store object), `App.svelte`. `ORDER BY b.title` can stay because the UI sorts.

If a separate command is chosen instead, every place: `lib.rs` `mod`/`use`/`generate_handler!`; `build.rs` `COMMANDS`; `capabilities/default.json`; `permissions/autogenerated/<cmd>.toml`; the two `49` asserts at `lib.rs:552-553`; `scripts/native-config.test.mjs` (run it; it derives the list from the handler); the Playwright mocks, which throw on unknown commands (catalog-conflict, files, foreground-projection, foreground-sync, materialization-lifecycle, materialization-reviews, native-storage, reader-files, sync-settings); the command count in `DEVELOPMENT.md:41`; then `npm run test:tooling`.

### Browser preview path

`browserLibraryStore.list()` reads whole IndexedDB records and returns `metadataOf` (4 fields). Map through the C2 fallback: plain author for name and sort, title as `titleSort`, null date and series. No IndexedDB version bump. With no dates, the default sort is effectively by title.

### Affected files

`library_store.rs`; `src/lib/{native-library,library-repository,storage}.ts`; new `src/lib` modules for row-to-`LibraryBook` mapping, view persistence, metadata refresh, EN+IT strings; new Svelte components; `App.svelte`; `library-view.ts` (consumer only); `src/style.css`; e2e specs.

### Patterns to follow / avoid

- Follow: strict `unknown` decoding with sanitized `syncRejection`; pure modules in `src/lib` with colocated tests; storage chosen once in `storage.ts`; fixed user-facing failure sentences; `BookCover` plus the `coverShelf` effect keyed by book id.
- Avoid: widening `BookMetadata`; SQL or grouping logic in Svelte; IndexedDB fallback for native failures; duplicating card markup; native error text in notices.

### Integration constraints

- "Library · N books" counts books, not folders. Continue reading stays above groups and looks up by id.
- Keep existing actions (`libraryActions`, evict/remove, `lifecycleDisabled`) identical inside folders. The bible's book-actions sheet is out of scope.
- The list holds only content-present books, so evicting a volume can dissolve a folder in this slice. State this in the spec.
- No i18n exists today. Strings are inline and English. The new catalog covers new strings only, the app stays English, and IT wording comes from bible section 6.6 and spec 5.1. Null group labels are named by the UI.
- Mockups: `library-grouped-*`, `library-view-sheet-*`, `series-folder-*`. They also show cloud marks and progress, which are out of scope.

### Tech debt

- Blocks: none. Complicates: single-shot backfill (C1), unordered `books` writes (I2), monolithic `App.svelte`, no library-level layer handling (I6).

### Test coverage baseline

- `library-view.test.ts`: 7 behavioural tests (three groupings, date and title/author sort, folder threshold and order). Missing: descending for author and title sorts, year grouping with a folder, blank series, preview-shaped input (all dates null).
- `library-repository`, `native-library`, `storage`, `catalog-backfill` have unit tests; Rust covers migrations, backfill and list filtering. e2e `native-storage.spec.ts` covers drain order and failure.
- To add (test first): row mapping (fallbacks, 0101, malformed fields); Rust list with filled, NULL and corrupt columns; refresh after import and after reader close, including a queued trigger and stale-result drop; view persistence with invalid JSON; Playwright on Chromium and WebKit for groups, sheet, Escape/focus, folder with actions, persistence across reload, native-mock regroup after backfill. The preview cannot show series or year, so folder e2e needs the native mock.
- `ui-designer` check in Paper, Night and E-ink remains part of done.
