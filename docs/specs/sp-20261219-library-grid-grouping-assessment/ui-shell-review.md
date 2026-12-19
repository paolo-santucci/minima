# Pre-implementation assessment: library screen (UI shell)

Scope: Library UI slice 1 (grouping, sorting, series folders, View sheet, EN+IT catalog). Static review only: no tests, build or app run. "Reasoned" means derived from code, not reproduced. Line numbers at HEAD da419e4.

**Summary.** The pure arrangement module (`src/lib/library-view.ts`) is built and matches LIB-010/011, but nothing uses it. The hard parts are around it: no IPC exposes the stored metadata, metadata appears only after a mount-time backfill, the library has no sheet or layering pattern, and per-book flows (confirmation, resume review, menu, focus) assume one flat shelf. Verdict: ready to implement once the High items are planned.

## Critical (design trap that would break a required behaviour)

**C1. Confirmation and resume review render under the shelf.** `src/App.svelte:1347-1361` puts `ResumeReview`, the lifecycle confirmation and its status at the bottom of `.library`. A full-screen series folder drawn over the library would hide them, and `focusLifecyclePanel` would focus something invisible. "Book actions also in folders" and opening a book with a resume conflict would both dead-end.
Fix: move that block into one snippet or component and render it in whichever surface is on top (grid or folder). Test remove, evict and resume choice from inside a folder.

## High

**H1. Enriched metadata has no read path.** `src-tauri/src/library_store.rs:14-17` selects `id,title,author,filename`; `native-library.ts:29-42` decodes those four. The columns exist (`catalog_schema.rs:53-66`) but never reach the UI.
Fix (additive, no new command): a `list_library_entries` store method behind `list_library` returning `#[serde(flatten)] book` plus camelCase `titleSort, authors, published, series, seriesIndex, language`; leave `BookMetadata` unchanged. It is the import input, the journal value and the lifecycle `expected` shape, so widening it ripples into sync. Malformed `authors_json` becomes null, never a failed shelf. Bound every string in the TS decoder; treat absent fields as null (all nine e2e mocks return four fields). Trap: `library_store.rs:674-675` asserts the query text has no "data" or "blob", so selecting `metadata_checked` fails it.

**H2. Metadata is filled only at app start.** Import writes no catalog columns; materialization writes only title, author, filename (`materialization_store.rs:2083-2115`). The backfill runs only in `onMount` (`App.svelte:391-404`) and skips leased books (`catalog_backfill.rs` `run`), and `importFile` opens the imported book immediately (`:654-655`). A new book therefore stays without series and year until the next launch. After the drain nothing re-lists (`:394-396`).
Fix: one owner function "drain, then `books = await listBooks()` if `updated > 0`", called after first listing (not awaited by the shelf), after `closeBook`, and after `refreshLibrary`; coalesce concurrent calls. `e2e/native-storage.spec.ts:170-189` still passes if only `list_library` is re-read; its comment becomes wrong.

**H3. Writing into `books` drops enrichment.** `App.svelte:748-751` replaces an entry with a bare `BookMetadata` after a catalog conflict. Fix: re-list instead of patching, or keep enrichment in a separate map keyed by id.

**H4. Fallbacks for un-enriched and preview books.** `arrangeLibrary` needs `titleSort` and `authors[]`. Map in one pure function: `titleSort ?? title`; `authors` else `author ? [{name: author, sort: author}] : []`; `published, series, seriesIndex` null. During a backfill, the same writer can show under two headings ("Jane Austen" and "Austen, Jane" keys, `library-view.ts` group loop) until the re-list. Accept and document it. `title_sort` comes from the EPUB, so a renamed (synced) title can sort by the old one.

**H5. Existing book-actions menu defects, which folders would copy** (`App.svelte:261-266, 1317-1341`; `style.css:153`):
- (reasoned, mouse) long press opens the menu over the cover, the release lands on the menu, no `click` reaches the book button, `longPressed` stays true and the next tap on a book is swallowed. Fix: reset it in `onpointerdown`.
- no Escape (`key()` returns at `!current`, `:1244`), no outside dismiss, focus does not enter the menu.
- (reasoned) `left:0; min-width:14rem` overflows the viewport from the third column on a phone.
Fix: extract `BookCard.svelte` (cover, menu, long press) used by grid and folder; fix the three there. The bible's full actions sheet stays out of scope.

**H6. No layering, Escape or back pattern fits.** Today's "sheet" is inline `aside.panel` markup bound to the reader grid (`App.svelte` reader branch, `style.css:49,85-89`): no focus-in, no `inert`, no grab handle, no dialog role. Escape is three independent `window` listeners (`App:1241`, `SyncSettings:192-196`, `RemoteCatalog:204`); `SyncSettings` ignores `defaultPrevented`, so one Escape can close two layers. There is no `history`/`popstate` handling, so Android back is unhandled (platform behaviour not verified).
Fix: a small `Sheet.svelte` on native `<dialog>` `showModal()` (focus containment, inert background, Escape via `cancel`), with `preventDefault`/`stopPropagation` on Escape, explicit focus return to the trigger (WebKit does not focus clicked buttons), `page.card`, 24px top corners, grab handle, 1px `page.rule` edge (E-ink `--page-edge`), side sheet at >=600px. Book actions and Export will be its next callers. Decide whether folder/sheet push a history entry for back.

**H7. Do not swap the library out for the folder screen.** Unmounting `.library` destroys `SyncSettings` and `RemoteCatalog`, which `refreshLibrary` calls (`:545`), and loses scroll position. Keep it mounted and `inert` under a full-screen layer. Keep the open folder as state (folded series key), derive members from `arrangeLibrary` output, and close it when fewer than two remain (after Remove or Remove downloaded copy), focusing the surviving card.

## Medium

- **Focus restoration.** `libraryRows[id]` (`:253, 993, 1093`) has no element for a book inside a closed folder. Add fallback: book card, else its folder card, else Continue, else the View button. After a regroup a card is destroyed and recreated; test that `bind:this` still points to the new node. `closeBook` restores no focus today.
- **Visibility.** Rows are only content-present books (`library_store.rs` select), so evicted books do not count toward the two-book threshold. Correct for "local grid"; write it down.
- **App.svelte is 1503 lines.** New modules: `LibraryGrid.svelte`, `BookCard.svelte`, `SeriesFolder.svelte`, `ViewSheet.svelte`, `lib/library-view-preference.ts`, `lib/strings.ts`. App keeps state and callbacks only.
- **Persistence.** `localStorage` `minima.library-view.v1` (spec §3.3), with a normaliser like `appearance.ts`. Not the SQLite `settings` table: it allows ten keys only.
- **i18n.** None exists. Typed `en`/`it` objects (`it satisfies Record<keyof typeof en, ...>`), English fixed, plurals via `Intl.PluralRules`. Cover new strings only. Bible §10 has no Italian for Unknown author, Unknown year, `N books`, Back: needs copy approval.
- **Accessibility and semantics.** `h2` per group, each with its own `ul` inside a list still named "Library" (see selectors). Folder button name "<series>, N books". Radios in two `fieldset`/`legend`, 48px label rows; order as a two-radio pill group. Set `lang` on titles (bible §10). `BookCover` stays decorative.
- **Appearance.** Use `--page-*` only. Folder frames 1px `--page-rule` (black in E-ink, as mocked); E-ink selected pill inverts. `style.css:42` (`.book span` nowrap) also hits any new span in a card. Appearance is changeable only in the reader, so tests seed `minima.appearance.v1`.
- **Icons.** `Icon.svelte` has no View (bars and arrow) or Back glyph.

## Open questions (mockup vs bible/spec)

- Folder mockup adds "Author · N books in your library", "Book 1 · 1868" captions and an explanatory footnote; bible §6.6 names only title and back. Recommend subtitle and captions, no footnote (it describes out-of-scope marks).
- Group headings look ink-coloured in the Paper mockup; bible says `page.ink-muted`. Bible wins.
- Cloud, check, progress bars and Settings gear in mockups are out of scope.
- Spec "Ascending" reverses order within groups only (`library-view.ts`); group order is fixed. Confirm the label is understood that way.

## Done well

- `library-view.ts` is pure, locale-injectable and already handles undated-last and folder placement.
- Cover URLs have one owner with disposal (`cover-thumbnails.ts`), and the shelf already never waits for backfill.
- Lifecycle actions are planned from the displayed entry and revision, so they are reusable from any card.

## Spec Inputs

### Affected components and files
- `src/App.svelte`: library branch (1262-1362), `books` state, mount backfill, `importFile`, `closeBook`, `refreshLibrary`, conflict patch, focus helpers, `key()`.
- New: `LibraryGrid`, `BookCard`, `SeriesFolder`, `ViewSheet`/`Sheet`, `lib/library-view-preference.ts`, `lib/strings.ts`, a row-to-`LibraryBook` mapper.
- `src/style.css`, `src/Icon.svelte`; `BookCover.svelte` unchanged (folder frames belong to the card).
- `src/lib/native-library.ts`, `library-repository.ts`, `storage.ts`; `src-tauri/src/library_store.rs`.
- Docs in the same change: `DEVELOPMENT.md`, AGENTS status, `docs/architecture.md` if the list contract is described.

### Patterns to follow
- Presentation components take data and callbacks; pure logic in `src/lib` with colocated tests (TDD).
- Untrusted IPC replies decoded and bounded at the adapter; fixed user-facing sentences, no native text.
- Device-local preference: versioned `localStorage` key plus normaliser.
- Explicit focus return after close; guard async work with `destroyed`.
- Anti-patterns to avoid: more inline markup/state in App; a second sheet implementation; another unguarded `window` keydown; widening `BookMetadata`; awaiting backfill before showing the shelf.

### Integration constraints
- `arrangeLibrary(books: LibraryBook[], view: LibraryView, locale?)` returns `{label|null, cards: (book | series{name, books})[]}[]`; null label is the unknown group, named by the UI. Heading count is books, not folders.
- Cards carry `LibraryBook`; `openExisting` needs `BookMetadata`: resolve by id.
- Actions: `libraryActions(id)`, `requestLibraryLifecycle(action, id, trigger)`, disabled while `busy || closingReader || lifecycleBusy || lifecyclePlan || resume`.
- Covers: `coverUrls[id]` loaded by the effect over `books`.
- A new IPC command would require the full registration checklist in CLAUDE.md; extending the `list_library` reply avoids it.
- Continue reading stays above the groups.
- Browser preview: IndexedDB rows only, grouped by plain author, no series or year.

### E2E selectors a grouped grid affects
- `e2e/accessibility.spec.ts:584-586`: `getByRole('list', {name:'Library'})` with one `.cover`. Keep one outer list with that name (nested group lists) or update.
- `e2e/covers.spec.ts:42`: `.shelf .book`. Keep both classes.
- `e2e/materialization-reviews.spec.ts:414`: `.book`. Keep.
- `.library input[type=file]` (files, covers): keep the input inside `.library`.
- `getByRole('button', {name:/<title>/})` in most specs: safe for single books; becomes ambiguous or missing if fixtures share a series, or if a new control's name contains a title.
- `name: 'Library', exact: true` is the reader back button: the folder back action must not use that name on the same screen.
- Mocks: nine specs fake `__TAURI_INTERNALS__` and throw on unknown commands. Only series/enrichment tests need new fields in `list_library`.

### Tech debt that blocks or complicates
Order: H1/H2 data path (blocks), C1 and H5 extraction (before folders), H6 Sheet primitive (before View), then grid. H3 with H1.

### Test coverage baseline (by reading, not run)
- `library-view.test.ts`: 7 cases for the pure module. `native-library.test.ts`, `cover-thumbnails.test.ts`, `catalog-backfill.test.ts` cover adapters.
- No component test for the library; e2e covers covers, Continue card, 48px targets, Tab focus, E-ink chrome, lifecycle and resume flows on a flat shelf. No test of the book menu's long press or Escape found.
- Add: decoder and mapper tests (absent, malformed, preview); Rust list test with enriched and NULL rows, plus one asserting the serialized camelCase names (mocks cannot); preference normaliser; string-catalog parity; Playwright for grouping/sort persistence across reload, shelf visible while backfill is held, re-arrange after it, folder open/back/Escape/focus, actions and resume inside a folder, folder collapsing after remove, E-ink and Night screens. Run suites one at a time (known flakiness).
