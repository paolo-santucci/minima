# Pre-implementation assessment: library UI slice 2 (progress and finished marks)

Static review on branch `feature/library-progress`. No tests, lint or builds were run. Line numbers are as read on 2026-12-19.

## Summary

The journal already validates `progress.fraction` and the `finished` entity, but **nothing local produces, stores, reads or projects either**. This slice is not frontend-only: it touches the Rust reading state, TS decoders, outbox capture, a new read path, engine events, the card, a new menu entry path and a new dialog. It is larger than a quick-path plan.

## Critical: the design must resolve these

C1. **Unknown state fields are silently dropped.** `src-tauri/src/reading_store.rs:~22-31` (`ReadingState`: id, cfi, highlights, wordsPerMinute; no `deny_unknown_fields`) and `src/lib/sync/materialization-contract.ts:408-426` (`parseReadingState` rebuilds four fields). Adding `fraction`/`finished` only in `model.ts` passes preview tests and loses the data natively.
Fix: add the fields to the Rust struct with `#[serde(default, skip_serializing_if = "Option::is_none")]` (keeps old payload bytes stable, so no outbox churn), to `parseReadingState`, and to both comparisons: `sameReadingState` (`materialization-contract.ts:1096-1121`) and `reading_states_match` (`materialization_store.rs:~556-562`). A tri-state `finished` (never set / finished / explicitly unfinished) needs `Option<Option<_>>` or an enum, not a plain `Option`.

C2. **Capture ignores both values.** `src/lib/sync/persistent.ts:148-151` emits progress without `fraction`; `:173-174` skips progress when cfi and wpm are equal, so a fraction-only change is never published. No `finished` change is ever emitted.
Fix: add `fraction: state.fraction ?? null` and include it in the skip test. Emit `finished` only from an explicit local value, never from absence (absence would tombstone a remote finish). "Mark as unfinished" must parent on **all** current heads of `<bookId>/finished`, not only `observed[key]`, or a concurrent or never-observed remote finish survives and wins.

C3. **A bad fraction blocks sync.** The journal and `materialization_store.rs:996-1001` accept only 0..1 with at most three decimals; foliate returns raw floats (`vendor/foliate-js/progress.js:74-83`, possibly NaN when total size is 0). One invalid value makes capture throw on every run.
Fix at the source: `Number.isFinite(f) ? Math.round(Math.min(1, Math.max(0, f)) * 1000) / 1000 : null`.

C4. **Forward past the last page: there is no engine event.** In the pinned engine `paginator.js #scrollNext` returns at once when `atEnd` (`paginator.js:~1045,1054`), so `next()` moves nothing and emits no `relocate`. `atEnd` = no later linear section and `page >= pages - 2`.
Fix in `ReaderEngine.navigate` (`src/lib/engine.ts:209-221`), inside the existing guard and **before** awaiting `goLeft/goRight`: `if (forward && this.view.renderer.atEnd) this.events.pastEnd();`. `forward` is already RTL-aware (line 213). Arrow keys, tap zones and App keys all pass through `navigate`.
Two paths it does not cover:
- **Swipe** bypasses `navigate`: the paginator handles touch itself (`paginator.js:568-574, 854-864, snap`); at the end it clamps to the same page and relocates with no flag. The engine needs its own touchstart/touchend on `this.view` and each loaded document: was `atEnd` at touchstart, single touch, no selection or zoom, forward movement past a threshold.
- **Fixed layout** has no `atEnd` (`fixed-layout.js next()/goToSpread` returns silently out of range). Use "forward navigate resolved with no relocate" for pre-paginated books only; in the paginator a lock also yields no relocate, so it is unsafe there.
Guard: a `linear="no"` section with no linear successor also reports `atEnd`; require the current section to be linear.
Do not derive finished from `fraction === 1`: fraction is the end of the visible page, so it is 1 while still on the last page.

C5. **The "existing interim book menu" does not exist in browser preview.** `App.svelte:959-965` `libraryActions` reads `catalog`, set only by `RemoteCatalog`, mounted only under `isTauri()` (line 1489). In preview, and natively for a book with a pending capture or without a live entry (`RemoteCatalog.svelte:46-57`), there is no menu. The new actions must not depend on the catalog. Also update `escapeInner` (`App.svelte:1356`, gated on `libraryActions(bookMenu)`), `BookCard`'s `actions: {evict, remove}` type, long press and context menu gating.

C6. **Clear highlights misses highlights that are not local.** Capture tombstones only keys in `observed` that are absent from local state (`persistent.ts:141-146`). Remote highlights not yet projected, or held in conflict, survive "on all devices" and reappear (AC-31).
Fix: tombstone every live head key `<bookId>/highlight/*` (all heads as parents), and count the confirmation from local plus journal highlights. A clear is a write: open it through `openReaderSession(bookId)` (`storage.ts:133`), `readState`, `enqueueState`, `close()`; a `null` session means "book is busy". Never use unleased `saveState`. Tombstone projection to other devices already exists (`materialization.ts:189`).

## Important

I1. **No read path for card marks.** `list_library` (`library_store.rs:14-18`) returns catalog columns only; preview's `browserLibraryStore.list` likewise. Rule needed: fraction = local value if the book was read here, else the progress head with the latest `readAt`; finished = pending local intent, else any non-null journal head ("finished wins"), else local. This read-time derivation avoids materializing `finished`. Keep it in a new pure module (e.g. `src/lib/reading-marks.ts`) over a narrow port; do not add fields to `BookMetadata`. A native command beats N calls to `read_reading_state_v2` (each carries all highlights).
I2. **Marks would be stale after reading.** `closeBook` (`App.svelte:1221-1234`) calls only `requestFill()`, which re-lists only when backfill updated something (`library-refresh.ts` `fillAndReload`). Call `shelfRefresh.reload()` (or refresh marks) after close and after each new action.
I3. **Resume adoption changes only the CFI** (`materialization_store.rs:~3960-3975`). A stale local fraction then sits beside the adopted position and is republished. Set it to the selected head's fraction, or clear it.
I4. **Resume fallback.** In relocate (`App.svelte:759-784`) `locator.storedLocator` may keep the old CFI (`reader-resume.ts:46-50`). Do not overwrite `fraction` while `fallbackActive`.
I5. **`finished` heads and projection.** `projectionCandidates` (`foreground-projection.ts:47-58`) skips progress but not `finished`, while native projects nothing for it (`materialization_store.rs:726`). Once devices emit it, books may stay candidates on every run. Verify, and skip `finished` like progress if so.
I6. **No confirmation dialog component exists.** The only confirmation is the inline `section.lifecycle-confirmation` in `App.svelte:1409-1418` (focuses the panel, filled confirm first, not danger). Bible §6.6 and `confirm-clear-*` require a dialog, `Cancel` left and focused first, confirm in `danger`. Create `ConfirmDialog.svelte` following `Sheet.svelte` (`<dialog>`, `showModal`, Escape `stopPropagation`, owner removes on `close`). It must work over the `SeriesFolder` modal and be known to `escapeInner`. Leave evict/remove confirmations unchanged unless the spec says otherwise.
I7. **`App.svelte` is 1631 lines** and already owns menu, focus and lifecycle. Put action logic (lease, read, mutate, close) in its own module and marks derivation in another; only compose in App.
I8. **Copy conflicts.** Mockup title `Clear 42 highlights and 7 notes?` vs bible §6.6 `… on all devices?`; AGENTS.md says the bible wins, the mockups README says the mockup does. The body "removed … on all your devices" is false in preview and without sync. Spec must fix strings, plurals (1 highlight, 0 notes) and preview wording.

## Suggestions

- "Not started": the first page already has fraction > 0. Define started (e.g. `cfi !== null && fraction > 0`) and accept that just opening shows a sliver. Define rounding so a bar never announces `0% read` or `100% read` unintentionally.
- Out of slice, pre-existing: PageDown/Space (bible §9.3) are not handled; swipes never set `forwardPageTurn`, so reading pace ignores them.

## How bible §6.6 and the mockups draw the marks

- **Bar** (in progress only): directly under the cover, 6 px below, as wide as the cover; 3 px rounded track `--page-rule`, read part `--page-ink`. E-ink: 1 px black track line, 3 px black square-ended read part. Books without a bar keep the same 9 px gap, **including folder cards** (titles align across rows). `.book` uses `gap: .3rem` (`style.css:40`), so account for it.
- **Check disc** (finished, no bar): 28 px `--page-card` disc, 1 px `--page-rule` edge, 16 px check in ink (darker than the cloud's muted ink in the mockups), **leading** bottom corner, about 6 px inset; use logical properties (`inset-inline-start`). E-ink: white disc, black edge. Trailing corner is reserved for the cloud (not in this slice). `Icon.svelte` has no `check` name.
- No number anywhere. Series folder cards show neither. The Continue reading card shows no bar in the mockups. The series screen shows both marks.
- **Confirm clear**: centred card with large corners on the library (no visible scrim in the mockups), serif title stating counts, muted body, two equal pill buttons: outline `Cancel`, filled `Clear` in `--page-danger` (E-ink: black fill).
- **Menu rows** (book-actions): `Mark as finished`, then divider, then `Clear highlights and notes` in danger.

## Test coverage baseline

- Present: `journal.test.ts:134-146` (fraction validation, finished entity/tombstone); `materialization_store.rs` tests for v2 payload validation and "finished changes no local row" (~10736; update if behaviour changes); `persistent.test.ts` (about 40 cases, none for fraction/finished); `engine.test.ts` (mock renderer, navigate flags); `e2e/library-grid.spec.ts` with native mock and menu focus/dismissal tests.
- Missing: past-end detection (LTR, RTL, non-linear tail, fixed layout, swipe); state round-trip of new fields (Rust and TS decoder); capture of fraction/finished/unfinish with multiple heads; clear with unprojected highlights; lease-busy action; marks precedence; preview menu; accessible names; dialog focus and Escape inside a folder; bar/disc in three appearances.
- Playwright mocks to update: `read_reading_state_v2`/`write_leased_reading_state` users (`library-grid`, `native-storage`, `reader-files`, `files`, `foreground-*`, `materialization-*`) plus any new command. E2E proves nothing about Rust.

## What is done well

- Journal v2 and native validators already cover both values, with strict tests.
- `libraryRefresh` gives one ordered writer of the shelf; the reader gate gives a ready, safe write path for library actions.
- `strings.ts` is a typed EN/IT catalog with plural rules; `Sheet.svelte` is a clean dialog pattern to copy.

## Spec Inputs

### Affected components and files
- UI: `src/BookCard.svelte` (marks, accessible name, menu rows, actions type), `src/LibraryGrid.svelte` (9 px gap on folder cards), `src/SeriesFolder.svelte` (inherits cards), new `src/ConfirmDialog.svelte`, `src/Icon.svelte` (check), `src/style.css`, `src/App.svelte` (composition only).
- Domain: `src/lib/model.ts`, `strings.ts`, new `reading-marks.ts` and book-actions module, `engine.ts` (`pastEnd` event, swipe), `storage.ts`, `library-repository.ts` (preview marks).
- Sync: `persistent.ts`, `materialization-contract.ts`, `foreground-projection.ts`, journal append for clear/unfinish.
- Native: `reading_store.rs`, `materialization_store.rs` (state match, resume adopt), a marks read command if chosen (full new-command checklist in CLAUDE.md).

### Patterns to follow
- One shelf writer through `libraryRefresh`; writes only through a `ReaderSession` lease; pure modules under `src/lib/` over ports; App composes.
- Dialog per `Sheet.svelte`; strings in `CATALOG` (EN and IT); tokens `--page-card/rule/ink/danger/edge`; bible wins over mockups (AGENTS.md).
### Anti-patterns
- Fields added to `BookMetadata`; inferring "unfinished" or a tombstone from absence; finished from `fraction === 1`; unleased `saveState`; actions gated on the sync catalog; more orchestration inside App.svelte; a mark that waits on backfill.

### Integration constraints
- Past-end: `renderer.atEnd` checked in `navigate` before the turn; separate swipe and fixed-layout handling (C4).
- Fraction clamped and rounded to 3 decimals; `null` when unknown; absent fields must not change stored payload bytes.
- "Finished wins" over all heads; unfinish supersedes all heads; position (cfi) and wpm never change from these actions. Note that a state write can publish a first progress op with a fresh `readAt` for a device that has a cfi but no observed progress: verify it does not make this device falsely "latest".
- Browser preview: same actions, no sync, no catalog. Evicted books are not listed today (`status='present'`), so "progress on a book not on the device" (AC-33) cannot be shown in this slice.

### Tech debt that blocks
- C1 (lossy state round-trip) and C5 (menu tied to native catalog) must be fixed first. I7 (App.svelte size) is not blocking but must not grow.

### Test coverage baseline
- Journal and native validation covered; no coverage of production, storage, display or past-end detection (list above). Suites not run in this review; run them one at a time.
- UI done criteria: `ui-designer` audit of Paper, Night, E-ink against `library-grouped-*`, `series-folder-*`, `book-actions-*`, `confirm-clear-*`; WebKit run of the new specs.
