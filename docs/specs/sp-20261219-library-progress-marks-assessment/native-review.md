# Native review: library progress and finished marks (LIB-014, LIB-015)

Date 2026-12-19. Branch feature/library-progress (tip = main, 7e9a7a6). Static review; no tests or builds run.
Scope: src-tauri/src (reading, library, catalog schema, materialization, sync stores, lib.rs) plus the TS seams they depend on.
Paths below are relative to /home/minima-dev/minima. "ms" = src-tauri/src/materialization_store.rs.

## Direct answers

**Where can fraction, readAt and finished live today?** Nowhere locally.
- `reading_states.payload` is `{id,cfi,highlights,wordsPerMinute}` (reading_store.rs:26-33). No `books` column holds marks (catalog_schema.rs:47-60, versions 3-8).
- `readAt` exists only in journal progress operations; it is the outbox `captured_at` (src/lib/sync/persistent.ts:149-151). `fraction` is in the journal shape but local capture never sets it, so it is always null (journal.ts:233).
- `finished` exists only as a validated journal kind (journal.ts:46,131; ms:1026-1036, 1099, 1207).
- Journal heads are in `sync_document.document` (`journal.operations`, `observed`, `deviceId`).

**Does the outbox capture them?** Only if they are inside the reading_states payload. Triggers `sync_state_insert`/`sync_state_update` snapshot the whole payload when it changes (content_schema_v2.sql, trigger section). Outbox kinds are `CHECK(kind IN ('book','state'))`. A new column or table stages nothing without a new trigger and a table rebuild.

**What happens to a remote `finished` operation on apply?** Parsed, graph-checked, then ignored: no row changes, no error, no `observed` entry (ms:726-728; test ms:10736).

**What happens to a remote progress fraction?** Validated (ms:978-1023) and kept only in the journal document. Projection never applies progress (foreground-projection.ts:53). Resume adoption copies only `cfi` (ms:3782+, `run_adoption`).

**How does highlight removal make tombstones?** Not natively. Removal rewrites the state payload; the trigger stages a `state` row; TS `changesFor` emits `value:null` for each `observed` highlight key missing from the payload (persistent.ts:143-148). Native only applies remote tombstones (ms:2399-2429) and checks the observed-only edit in `apply_highlights` (sync_store.rs:178-290).

## Findings

### Critical (the design must handle these; each would be a real defect)

**C1. New state fields are silently dropped on every round trip.**
- src/lib/sync/materialization-contract.ts:408-426 `parseReadingState` rebuilds four keys. It decodes replies (:1011) and encodes leased writes (:745) and `nextState` (:639).
- reading_store.rs:26-33: serde ignores unknown fields, and the payload is re-serialized from the struct (:57-67).
- Effect: opening a book erases `finished` and `fraction`.
- Fix: add the fields to the Rust struct (`#[serde(default, skip_serializing_if = "Option::is_none")]`), to model.ts, to `parseReadingState` and contract equality (:1104). Add a round-trip test on each side.

**C2. Native compare-and-swap would not see the new fields.**
- ms:546-563 `reading_states_match` and `StateView` (ms:469-515) compare id, cfi, wpm, highlights only. A stale `next_state` can overwrite a newer mark, and a mark-only change computes `changed == false` (ms:1807) so it is never written.
- sync_store.rs:184-195 `apply_highlights` pins cfi and wpm only, so it could alter marks.
- Fix: include the new fields in `StateView`, its equality, and the `apply_highlights` guard.

**C3. A raw engine fraction would wedge sync.**
- journal.ts:130 and ms:996-1006 require 0..1 with at most three decimals. foliate returns an unrounded ratio (vendor/foliate-js/progress.js:83).
- If capture forwards it, `validateOperation` throws, the outbox row is never acknowledged and every later run fails on it.
- Fix: round and clamp where the reader stores it (`Math.round(Math.min(1,Math.max(0,f))*1000)/1000`), and reject other values in `reading_store::encode`.

**C4. "Mark as unfinished" and finished-wins do not work with single-parent capture.**
- persistent.ts:178 parents each change on `observed[key]` only. Remote `finished` is never observed (see above), so a local tombstone becomes a concurrent root; finished wins and the undo has no effect. With two concurrent heads, one parent leaves the other alive.
- Fix: (a) materialize the finished heads (any non-null head means finished) and record the observed version; (b) for `finished`, parent the change on all heads the user was shown (max 128). Record how `observed` (one id per key) represents that, or add an explicit guarded operation. Test: two heads, then unmark, gives one null head.

**C5. A device with no knowledge of a mark must not publish a tombstone.**
- `state` capture sends the whole payload. If "field absent" means "not finished", any highlight edit after a remote finish would publish the undo.
- Fix: three states. Absent = never touched (emit nothing); `finishedAt: string` = finished; `finishedAt: null` = explicitly unmarked (emit tombstone only when different from observed). Rust needs a double `Option` (pattern: `deserialize_present_nullable`, ms:74).

**C6. "Clear highlights and notes" misses unobserved remote highlights.**
- Tombstones come only from `observed` keys. Highlights present in the journal but not yet applied to this device survive the clear and reappear on the next projection, contrary to "every highlight and note". The confirmation counts (local payload) would also be too low.
- Fix: decide explicitly. Either derive counts and tombstones from local payload plus journal highlight heads in one guarded operation, or require projection to be current and document that concurrent remote additions reappear.

### Important

**I1. Fraction-only changes are never published.** persistent.ts:173-174 skips progress when cfi and wpm are equal, so books read before this slice keep `fraction:null` in the journal until the position moves. Fix: also publish when `old.value.fraction == null && change.value.fraction != null`. Do not compare fraction generally: it may vary with layout and would add operations and bump `readAt`.

**I2. Stale fraction after resume adoption.** ms `run_adoption` sets `next_state.cfi` only. Set the fraction from the same progress operation (clear it when null).

**I3. Finished heads already keep books permanently "pending".** foreground-projection.ts:52-56 skips only `progress`; a `finished` head never equals `observed`, so the book is projected on every run. Fixed by C4(a); add a test that a second run has no candidates. A tombstone-only head must also be observed.

**I4. Leases.** `write_leased_reading_state` admits a reader-mode lease only (reading_store.rs:218, reader_lease.rs:349). Library actions must go through `ReaderSessionGate` and release in `finally`, or be a new mutation-lease command. Do not write without a lease. A book with no state row needs `cfi:null, wordsPerMinute:225`.

**I5. The "interim book menu" is gated on the materialization catalog.** App.svelte:959-966 `libraryActions` returns null without a catalog entry; BookCard props are typed to `'evict'|'remove'` (BookCard.svelte:24,31). The browser preview has no catalog. The new actions must be offered independently of it.

**I6. "Turn past the last page" has no signal today.** `ReaderEngine.navigate` (engine.ts:209-222) sets `forwardPageTurn`, but a turn at the end produces no relocate (paginator.js:1045), and swipes turn inside foliate without `navigate`. `atEnd` (paginator.js:1053) is not exposed, and fixed-layout has no `atEnd`. The engine wrapper needs an explicit end event covering keys, taps and swipes, with tests for RTL, scrolled and fixed layout.

**I7. Remote fallback needs a read path.** A book never read here has its latest fraction only in journal heads. `list_library` is a synchronous command holding the library mutex (library_store.rs, `list_library`), and `sync_document` is up to 8 MiB. Fix: a new module (for example `reading_marks.rs`) with its own async command on the blocking pool, reading payloads and `sync_document` in one read transaction and returning `{bookId, fraction, finished}`. Do not widen `BookMetadata`, which is the CAS and journal row. Rule: local non-null fraction, else the fraction of the newest `readAt` progress head across devices (parse the timestamps; do not compare strings with different offsets).

### Suggestion

- ms is 10783 lines and App.svelte 1631. Put mark projection and library actions in new modules instead of growing either.
- model.ts documents `Location.fraction` as "before this position", but progress.js:78-83 includes the current page. Correct the comment; finished state must not be inferred from `fraction === 1`.
- `new_state_payload` (ms:2431) hardcodes the state shape; keep it valid with the new optional fields.

## Integration points

- Persist: model.ts `ReadingState`; reading_store.rs; materialization-contract.ts; App.svelte relocate handler (:760-783).
- Capture: persistent.ts `changesFor`/`applyPending`; journal.ts needs no new shape.
- Apply: ms `plan_live`/`execute_apply` (state write plus `observed` in one transaction, echo deleted at ms:2139-2148), `run_adoption`; foreground-projection.ts.
- Preview: IndexedDB stores the whole state object; only the TS rules apply.
- A new command needs: lib.rs `generate_handler!` and `use`, build.rs `COMMANDS`, capabilities/default.json, permissions/autogenerated, the 49-count asserts (lib.rs:552-553), scripts/native-config.test.mjs, DEVELOPMENT.md:41, and the e2e `__TAURI_INTERNALS__` mocks.

## Test coverage baseline

Rust `#[test]` counts: reading_store 8, library_store 19, catalog_schema 15, materialization_store 59, sync_store 24, reader_lease 12, content_store 16.
Vitest cases (approximate line count): journal 32, persistent 38, materialization 9, materialization-contract 19, foreground-projection 8, resume-review 14, state-repository 4, native-state 4, reader-session 18, library-view 13.
Covered: journal validation of fraction and finished; native parse of v2 shapes; `finished` being a no-op on apply (this test must be rewritten).
Not covered: any local fraction or finished field; capture of either; state round trip with extra fields; finished conflict; unmark; clear-all with unobserved highlights; end-of-book detection; mark display.

## What was done well

- The journal and native parser already accept `fraction` and `finished` with strict bounds, so no journal version or disclosure change is needed.
- Projection is guarded by revision, expected rows and lease, with echo removal in one transaction; marks can reuse it.
- Outbox triggers cover the full state payload, so local capture needs no schema migration.

## Verdict

Pre-implementation: no change under review. Proceed once C1-C6 are written into the plan as tasks with tests.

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
