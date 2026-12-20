# Consolidated assessment: library UI slice 2

Module reports (read for detail): native-review.md, sync-review.md, frontend-review.md (same directory).

## Cross-module concerns
1. Field-dropping ReadingState boundaries (Rust struct, parseReadingState, sameReadingState, state_view/match, apply_highlights guard) must change together and first; e2e mocks cannot catch it.
2. "Finished wins" needs a multi-head write path for unmark and a read/apply path for concurrent heads.
3. The book menu is derived from the native materialization catalog and is absent in browser preview.
4. No end-of-book signal exists in the engine (swipe and fixed layout bypass navigate / have no atEnd).
5. Evicted books are not listed today, so AC-33 on a not-downloaded book cannot be shown until the discovery slice.

## Orchestrator decisions under --auto [ASSUMED]
- Scope includes Clear highlights and notes (owner's earlier slice definition).
- Store fraction and finished in the reading_states payload (no schema version) unless the architect finds a reason not to; remote progress is derived at read time, never moves position.
- Clear covers every highlight this device knows of (local and journal); the confirmation counts exactly those.
- Opening or reading a finished book keeps it finished; only Mark as unfinished clears it.
- Browser preview gets the same local actions, no sync.
- Actions join the interim book menu; the full actions sheet is out of scope.
- No disclosure change: finished is reading state under the existing categories (flag for the owner).

<details><summary>Native spec inputs</summary>

## Spec Inputs

### Affected components and files
- Native: src-tauri/src/reading_store.rs, materialization_store.rs (StateView, plan_live, adoption), sync_store.rs (apply_highlights); new reading_marks module and lib.rs/build.rs/capabilities if a read command is added.
- TS: src/lib/model.ts, sync/materialization-contract.ts, sync/persistent.ts, sync/foreground-projection.ts, sync/materialization.ts, engine.ts, state-repository.ts.
- UI: src/App.svelte, BookCard.svelte, LibraryGrid.svelte, SeriesFolder.svelte, strings.ts, e2e mocks.

### Recommended storage
- In the reading_states payload: `fraction?: number` and `finishedAt?: string | null` (three states). No new table, trigger or schema version. `readAt` is not needed locally (local value wins).
- Remote progress: derive at read time from journal heads; do not materialize. Remote finished: materialize through guarded apply and advance `observed`.

### Patterns to follow
- Guarded native transaction (revision, expected rows, lease, echo delete); leases visible in the caller with `try/finally`; bounded validation at the boundary; a new job gets a new module; tolerant per-field decoding so a bad mark never hides a book (library_store.rs `catalog_text`).

### Anti-patterns
- Widening BookMetadata; a UI-only flag; writing state without a lease; storing unrounded fraction; "absent means unfinished"; comparing ReadingState without the new fields; growing App.svelte or materialization_store.rs with new responsibilities; creating a tombstone for progress when clearing annotations.

### Integration constraints
- Marks must survive: reader save, contract decode/encode, projection, adoption, conflict resolution.
- Finished: any non-null head wins; undo must supersede all shown heads.
- Sync stays manual; no new network content category, so disclosure stays v2.
- Shelf renders without waiting for marks or backfill; no fraction means no bar.
- Older builds drop the new payload keys on their next save (local downgrade only).

### Tech debt that blocks
- Must be handled inside this slice: four-key state reconstruction (C1), partial CAS equality (C2), single-parent capture for `finished` (C4), catalog-gated book menu (I5).
- Not blocking: file size of materialization_store.rs and App.svelte.

### Test coverage baseline
- Journal and native parsing of fraction and finished are covered; everything local (storage, capture, apply, display, actions, end detection) has no coverage.
- Add first: state round trip with marks (Rust and TS); capture three-state table; finished conflict and unmark; second projection run has no candidates; fraction rounding; clear with unobserved highlights; resume adoption fraction.

### Open decisions for the planner
- Clear: include unobserved journal highlights, or only what this device shows (C6)?
- Does opening or reading a finished book keep it finished? (Assumed yes: only "Mark as unfinished" clears it.)

</details>

<details><summary>Sync spec inputs</summary>

## Spec Inputs

### Affected components and files
- src/lib/model.ts: ReadingState optional `fraction`, `finishedAt` (tri-state).
- src/lib/sync/persistent.ts: changesFor (fraction, finished), dedupe, all-heads parents for marks.
- src/lib/sync/materialization-contract.ts: parseReadingState, sameReadingState.
- src/lib/sync/foreground-projection.ts (finished candidates); resume-review.ts (clear fraction).
- New src/lib/reading-marks.ts (read projection); src/lib/library-refresh.ts and src/lib/storage.ts (wiring, both runtimes).
- src/lib/engine.ts (end-of-book event); src/App.svelte (fraction capture, menu actions, confirmation).
- src-tauri: reading_store.rs (struct), materialization_store.rs (state_view, match, adopt); if a bulk or mutation command is added, the full new-command list in CLAUDE.md.
- e2e/library-grid.spec.ts mocks, plus strings.ts EN+IT.

### Patterns to follow
- Pure planner/projection modules; inject ports; one focused module per new job.
- Writes under the reader gate and native lease; durable state through the outbox trigger.
- Journal appends with observed or explicitly reviewed parents; revision CAS.
- Bounded validation at both TS and Rust boundaries.

### Anti-patterns
- Emitting tombstones from mere local absence (finished) or for unobserved highlights.
- Choosing progress by array order or cfi position; only latest readAt for display, never to move position.
- Unleased state writes; silent IndexedDB fallback; progress materialized into local cfi.
- Trusting green e2e for native field preservation.

### Integration constraints
- fraction: number or null, 0..1, three decimals; finishedAt: parseable date, at most 64 chars.
- Finished never changes cfi or progress; clear highlights keeps progress (AC-31, AC-34).
- Rust and TS journal/state shapes change together; applied schema migrations are never edited.
- No new network activity; no disclosure change expected (progress and highlights categories already listed; confirm that "finished" falls under per-device progress or library metadata, since it is per book, not per device. Owner/spec call).

### Tech debt that blocks
- Field-dropping ReadingState boundaries (C1): fix first.
- No multi-head write path or finished resolution (C2): design before UI.
- No end-of-book signal (I6): spike early.
- Not blocking: enrichment not crossing materialization; App.svelte size.

### Test coverage baseline
- Vitest: journal.test.ts, persistent.test.ts cover format and highlight tombstones; zero tests produce fraction or finished from app state.
- Rust: v2 parsing covered; nothing preserves extra state fields.
- Playwright: Chromium and WebKit projects exist; no progress/finished/clear specs. No run was performed for this review. Run suites one at a time (known flakiness).

</details>

<details><summary>Frontend spec inputs</summary>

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

</details>
