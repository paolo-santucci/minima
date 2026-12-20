# Sync review: library UI slice 2 (progress and finished marks)

Scope: src/lib/sync plus the native and UI seams it touches. Static review only; no tests or builds were run.
Spec: sp-20261218 §11.2, §12.1 (LIB-013, LIB-014, LIB-015; AC-31, AC-34).

## Summary
The journal format is ready (`fraction`, `finished`, validated in TS and Rust) but nothing produces or consumes either.
Highlight tombstoning already works for highlights this device has observed. The work is mostly plumbing through
`ReadingState`, a journal read projection, and finished semantics for concurrent heads.

## Direct answers
| Question | Answer |
|---|---|
| Who writes `ProgressValue.fraction`? | Nobody. `changesFor` (persistent.ts:148-151) builds progress from cfi, wordsPerMinute, readAt; `normalizeChange` fills `null`. |
| Is `finished` produced or projected? | Neither. Journal type and validation only. Rust parses `StoredKind::Finished` (materialization_store.rs:728, 1195) and never projects it. |
| "Finished wins" path? | None. Concurrent heads are only merged for book `sources`; `heads()` returns both finished heads and no reader of them exists. |
| Remote progress to the card? | Only via the merged journal in the local sync document (`loadObserved`/`load`). No materialization writes it; `projectionCandidates` skips progress. |
| Remove all highlights to tombstones? | Save state with `highlights: []`; trigger stages outbox; `changesFor` (persistent.ts:140-146) emits `value:null` for every **observed** highlight key; parent = observed op. Unobserved remote highlights survive. |

## Findings

### Critical (would be defects if built the obvious way)

C1. New ReadingState fields are silently dropped at four boundaries.
- Rust `ReadingState` (reading_store.rs:26-31) has no `deny_unknown_fields`: a `fraction`/`finishedAt` sent by the WebView is discarded without error.
- `parseReadingState` (materialization-contract.ts:408-425) returns four fields only. Materialization and resume adoption send that stripped value back as expected/next state, and it is written as the payload.
- `state_view`/`reading_states_match` (materialization_store.rs:517, 546-562) and `sameReadingState` (materialization-contract.ts ~1097) ignore other fields, so the loss passes every guard.
- Playwright mocks and the preview keep extra keys, so tests stay green while native loses data.
- Fix: add optional fields to the TS type, the Rust struct (`#[serde(default, skip_serializing_if)]`), the parser and both equality functions. Add a TS-encoded fixture parsed by Rust, and a test that a projection preserves them.

C2. "Finished wins" plus single-parent capture makes "Mark as unfinished" fail.
- `applyPending` sets `parents: [observed[key]]`. With two finished heads, or a remote finished head never observed, the tombstone is concurrent with a non-null head, so "any non-null head wins" keeps the book finished.
- Fix: a user-initiated mark must cite **all current finished heads** (`appendChange` already accepts a parent list), as conflict resolution does. Read side: finished = some head has a non-null value. Never infer a tombstone from an absent local field (a book never marked here must not publish "not finished"). Model local intent as tri-state: absent / finishedAt / explicit null.
- Test: device A finishes, B unfinishes concurrently (finished wins); then either device unfinishes after merge (stays unfinished).

C3. "Clear highlights and notes" only tombstones what this device observed.
- Remote highlights merged into the journal but not materialized (pending projection, `annotation-conflict`, `local-divergence`) are not tombstoned (by design, test persistent.test.ts:613) and reappear. A highlight with two heads stays conflicted: one parent does not supersede both.
- AC-31 ("device B shows none") holds only for highlights A has materialized.
- Fix: state the confirmation counts from local state and accept/document that limit, or (better) block or refuse the action while the journal holds highlight heads for the book that differ from `observed`. Do not change `changesFor` to treat unobserved highlights as deleted: that would delete other devices' work silently.

### Important

I1. Progress dedupe ignores `fraction` (persistent.ts:173-174). After the field is added, an unchanged cfi with old `fraction:null` is skipped, so backfill-by-reopening never publishes. Compare also "old null and new non-null". Do not compare fraction values otherwise: the same cfi can yield a slightly different fraction by screen size and would add operations (20000 op / 8 MiB cap) and bump `readAt`. Note the upgrade bumps `readAt` once, which affects "latest readAt"; accept or preserve the old `readAt`.
Also add `fraction` to the value built at persistent.ts:149-151; adding it only to state changes nothing.

I2. Resume adoption writes a new cfi (materialization_store.rs:3928; resume-review.ts:346-347) and would keep the old fraction. Clear it there (both TS and Rust) so no stale bar shows until the next relocate.

I3. The card needs two sources. The journal is only refreshed by `capture`, which runs only during a manual sync, so local reading since the last sync (or with sync never set up) is not in it. Rule to implement:
 1. local reading_states (cfi present or fraction/finish intent) for this device;
 2. else journal: among all `<book>/progress/<device>` heads pick the latest `Date.parse(readAt)` (tie: stable by op id); a null fraction there shows no bar.
 3. finished = local explicit intent if newer/uncaptured, else any non-null journal finished head.
"Read here" must be decided by this device having state, not by a journal entry with `doc.deviceId`.
There is no bulk state read: per-book `read_reading_state_v2` is N IPC calls. A single typed command returning `{bookId, fraction, finished}` (no highlights, no blobs) is preferable; it carries the full new-command checklist in CLAUDE.md.

I4. `Mark as finished` from the library has no leased write path as is. `write_leased_reading_state` requires a **reader** lease (reading_store.rs:217); materialization uses **mutation** leases. Either open a short `ReaderSession` (reader lease, readState, enqueueState, close; no new command) or add a mutation-leased command. Never write without the gate; surface `reader-busy`. A never-opened book has no state row: create it from `emptyState` (cfi null emits no progress operation).

I5. Remote finished never reaches local state. `projectionCandidates` (foreground-projection.ts:48-58) already selects books with unobserved finished heads, but `publicationEntityKeys` and both planners ignore finished, so `observed` never advances and the book stays a candidate on every sync. Either keep finished journal-only for reading (then exclude it in `projectionCandidates` like progress: simplest), or materialize it in TS **and** Rust `plan_live` with an observed update. Choose one; with journal-only reading, C2's all-heads write is mandatory.

I6. No "past the last page" signal exists. `ReaderEngine.navigate` (engine.ts:209-222) turns through foliate; at the end `#scrollNext` returns without a relocate, and `location.fraction` is the page start so it never reaches 1. Swipes go through foliate's own touchend/snap and bypass `navigate`. Needs an engine-owned `atEnd`/"forward at end" event covering tap, key and swipe, for paginated, scrolled and fixed layout (no local patch to vendor/). Non-linear trailing sections are already skipped by foliate `atEnd`. Test RTL.

I7. Fraction capture point. `bookFraction` (App.svelte:769) is in memory only. Set `reading.fraction` beside `reading.cfi` (App.svelte:762) before `persist()`, rounded to 3 decimals and clamped to [0,1] (validator rejects otherwise, journal.ts:130; materialization_store.rs:999-1005). When the stored locator is the retained one (resume fallback), do not record a fraction that belongs to another position.

### Suggestions
S1. Put the read projection in a new pure module (for example `src/lib/reading-marks.ts`: `progressOf`, `finishedOf`), consumed through `library-refresh` after publish so the shelf never waits. Decoding and graph-checking an 8 MiB journal is not free; do it once per refresh, not per card.
S2. Do not add logic to App.svelte (1631 lines) or materialization-session.ts (1466) beyond wiring.
S3. Browser preview has no journal: derive marks from IndexedDB `states` only.
S4. Re-run the marks read after reader close, after sync and after clear/mark, not only at mount.

## Architecture and patterns to reuse
- Outbox by trigger: any payload change stages `state` (sync_schema.sql:36-50). No new outbox kind is needed if fields live in the payload; a new kind would need a CHECK-constraint table rebuild.
- Materialization deletes its own echo (materialization_store.rs ~2150-2165); keep that.
- Planners are pure; native re-verifies under lease, revision CAS and outbox check.
- v1 local documents and v1 remote journals carry no fraction/finished; the direct journal write path must refuse or upgrade a stored v1 document, as `createBook` does (persistent.ts:388-394).

## Test coverage
Covered: journal fraction bounds and finished entity/tombstone (journal.test.ts:134-146); Rust v2 parsing of fraction/finished (materialization_store.rs tests ~10340-10770); highlight tombstone capture and remote-only preservation (persistent.test.ts).
Missing: fraction emission from capture; dedupe with null to value; bulk clear; concurrent finished heads; unfinish after conflict; extra state fields surviving materialization, resume adoption and leased write; latest-readAt selection; engine end-of-book; marks in e2e (library-grid.spec.ts mock uses a v1 journal and throws on unknown commands).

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
