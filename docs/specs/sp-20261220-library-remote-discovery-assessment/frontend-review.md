# Frontend assessment: library UI slice 3 (remote discovery and cloud marks)

Static review of `main` at 827708e, 2026-12-20. Vitest run: 81 files, 1533 tests passed. `npm run check`, Playwright and cargo were not run.

## Summary

The pure parts and the native discovery, read and link commands are built and tested, but nothing runs them and the shelf knows only local books. Two read paths are missing natively (discovered metadata and thumbnails; journalled enrichment), and the two owner decisions need publication and download behaviour that does not exist. This is more than wiring.

## Critical (blocks the feature as specified)

1. **No way to read a discovered book's title or cover.** `list_remote_files` returns only path, revision, size, status, fingerprint (`src-tauri/src/remote_files_store.rs`, `RemoteFileRow`; decoder in `src/lib/sync/remote-library.ts`). `metadata_json` and `remote_thumbnails` are written by `record_remote_metadata` and never selected outside tests.
   Fix: a paged native "shelf rows" read (metadata fields) plus `read_remote_thumbnail(provider, path, revision)`, with TS decoders. Follow the new-command checklist in CLAUDE.md.
2. **Publication still uploads every new live book.** `PublicationTransfer.beforePublish` (`src/lib/sync/publications.ts`) calls `ensureRemote` for each live id absent from the remote journal. A first-opened discovered book is journalled with `sources` (`unknown-book.ts`) and is uploaded at the next sync, contrary to "no Minima copy".
   Fix: give publication an injected, explicit predicate ("this id has a source verified live in this device's current complete listing"), and write the invariant exception in the module doc and `docs/sync.md`. Do not infer it from `sources` being non-empty: sources are never removed.
3. **Re-upload on disappearance has no mechanism.** `beforePublish` skips every id already in the remote journal (`known.has(id)`), so a vanished source never triggers an upload.
   Fix: a separate module/pass: after a listing with `status: 'complete'`, for each locally present book whose journal value has sources, none matching a listed (path, revision), and no linked copy of this device's own object, run `ensureRemote`.
   - Never run it after `partial`, `bound-reached`, a rejected discovery or a cancel.
   - `ensureRemote` on an existing object reads and verifies the whole EPUB. Persist "object confirmed" per id or bound the pass, else every cycle re-downloads.
   - The pass must compare journal sources with the listing. A `no-remote-copy` row exists only on a device that linked the path itself.
   - A change of sync folder retires all rows. Test that this uploads only into the new scope, and only after its complete listing.
4. **Other devices cannot download a no-copy book.** The catalog download reads only the content-addressed object (`App.svelte` `readRemotePublication`, ~l.925). `downloadDiscovered` reads by path but is keyed by a listed row, not by journal id.
   Fix: one resolver at the composition root: listed row matching a journal source (`downloadDiscovered`), else the object, else the "cannot be downloaded yet" outcome (new copy, en and it; no canon string exists). Both paths must end in the same guarded install. "Verify remote copy" and `redownload` in `RemoteCatalog` must use the same resolver or they report a false missing object.

## Important

5. **One book can appear twice.** An unlinked discovered row whose (path, revision) is in a journalled book's `sources` is the same book; native linking needs a local download hash, so it stays unlinked. The merge must dedupe on sources, and on `fingerprint` for linked rows. A Calibre rewrite is a new revision and correctly stays a second card.
6. **The shelf has one source.** `list_library` returns present, non-removed books only (`library_store.rs` `LibraryStore::list`); evicted and journalled books are absent. `LibraryEntry` has no availability and every map is keyed by `id` (`entriesById`, `coverUrls`, `libraryRows`, `marks`, menu, focus).
   Fix: a pure `src/lib/shelf.ts` merging local, journal and discovered rows into one typed union (`local | journal | discovered`, availability, stable key that cannot collide with a SHA-256), consumed by the existing `libraryRefresh` `list` port. Do not add a fourth state variable to `App.svelte`.
7. **Journalled books lose their grouping data.** `bookMetadataOf` (`journal.ts` l.68) keeps id, title, author, filename, so catalog entries have no authors sort name, date, series or language. The shelf merge must read the full `BookValue` head, or cloud books group wrongly and fall out of series folders (LIB-011).
8. **Cloud books would vanish while capture is pending.** `listCatalogAvailability` returns null then, and `refreshCatalog`/`refreshLibrary` assign it to `catalog`. The shelf source must keep the last good list, as `reloadMarks` does.
9. **Cancel and busy download.** No native command cancels `download_remote_file`; `TransferFlowControl` only discards the result after up to 50 MiB. The one-download permit then makes the next tap `download-busy`, and so does an extraction full-download during sync. Decide: add native cancel, or show the state honestly; serialize tap and queue in one owner, with the tap first. The flow also lacks progress events, so the determinate ring and E-ink percentage of bible 6.6 cannot be drawn without a native channel (canon gap: ask the owner).
10. **Where the cycle step runs.** `ForegroundSessionOwner` runs projection only after `reconciled`, after the native ticket is retired; `foregroundState` then reads finished. Discovery (no native cancel) and extraction (`AbortSignal`) need their own visible phase, or "Synchronize now" looks done while 200 files are read. Also `beginSyncSettingsChange` must abort it, and a second tap must coalesce.
    Order matters: list, then publish/upload, or the publication predicate of finding 2 uses a stale listing.
11. **Duplicate surface.** `RemoteCatalog` (`App.svelte` ~l.1598) still offers download for the books now on the shelf. Keep conflicts and removal; remove its initial download control through `lifecycleRowActions`, and update e2e that clicks it.
12. **Book menu on cloud books.** `menuRows`/`libraryActions` assume a catalog entry; a discovered row has no id and must offer no actions (bible: rows that do not apply are left out). `Remove from library` is out of scope for building, but confirm whether the existing row may appear on journalled cloud books.
13. **`App.svelte` is 1740 lines** and owns catalog, lifecycle, resume and sync. New jobs get new modules (AGENTS.md): shelf merge, discovery cycle (discover, queue, upload pass), open-cloud-book flow. No refactor is required first.
14. **`nativeDiscoveredDownload` has contract gaps to close at the caller** (`native-coordinator.ts` l.73-111): `review` is not implemented anywhere outside tests; the returned `change` must be appended with exactly `parents` under journal CAS; one open per book id. After `opened`, the existing `openChosen`/resume path should take over.

## Suggestion

- "N books still to read": `DiscoveryReport.pendingExtraction` is measured before the queue runs and there is no count command. Return it with the new shelf read. Neither spec nor bible gives the copy or placement (canon gap).
- Rows with an empty revision (weak ETag) are `unsupported` with no metadata: show the file name and the `Unsupported` label.
- `Remove downloaded copy` and `Remove from library` are hard-coded English in `BookCard.svelte` l.58; put new strings in `src/lib/strings.ts`.
- Mockup `series-folder-*` shows a footnote that bible 6.6 says is not part of the screen.
- Add `availability` as one typed prop to `BookCard` (like `mark`), drawn in `.cover-slot` at the trailing corner beside `.read-disc`; reuse the disc style, add an E-ink rule. `SeriesFolder` needs no change beyond receiving the entries; folder cards show no cloud.

## Built but unwired

| Piece | State |
|---|---|
| `discover_remote_files`, `remote_discovery.rs` | no caller |
| `remote-extraction-queue.ts` `runExtractionQueue` (200 per cycle) | no caller; pass `canvasShrink` as `makeThumbnail` |
| `remote-library.ts` `nativeRemoteLibrary` | only `nativeDiscoveredDownload` |
| `nativeDiscoveredDownload` | tests only |
| `library-view.ts` series/grouping | ready for remote books |
| `reading-marks.ts` `latestFraction` | already marks non-local books; AC-33 works once they are on the shelf |

## Test coverage gaps

- Unit: shelf merge and dedupe; upload predicate and disappearance pass (complete, partial, bound, cancelled, scope change, existing object, two sources with one gone); download resolver order; capture-pending retention; cycle cancel and coalescing.
- Rust: the new read commands (scope check, bounds, no-remote-copy, thumbnail MIME).
- E2E: the fake Tauri mocks already answer the six remote commands inertly in the sync specs (e.g. `catalog-conflict.spec.ts` l.83-95); `library-grid`, `library-marks` and `book-actions` need them and the new commands. No spec covers cloud, downloading, failed, unsupported, offline, E-ink marks, or "nothing runs before Synchronize now".
- Two-device scenario with fakes: A first-opens a placed file (no upload), B downloads by source, file removed, B before and after A syncs.
- Owner checklist and live run remain pending; no device WebView check.

## Spec Inputs

**Affected components and files**
- `src/App.svelte`, `BookCard.svelte`, `LibraryGrid.svelte`, `SeriesFolder.svelte`, `RemoteCatalog.svelte`, `SyncStatus.svelte`, `Icon.svelte` (the `sync` glyph is already a cloud; reuse it at 16 px for the disc), `style.css`
- `src/lib/`: `model.ts`, `library-entry.ts`, `strings.ts`, `storage.ts`, new shelf module
- `src/lib/sync/`: `publications.ts`, `native-coordinator.ts`, `foreground-session.ts`, `content-lifecycle.ts`, `catalog-availability.ts`, new cycle and open modules
- `src-tauri/src/`: `remote_files_store.rs`, `remote_discovery_commands.rs`, `lib.rs`, `build.rs`, capabilities, permissions; `scripts/native-config.test.mjs`, `DEVELOPMENT.md`, `e2e/`

**Patterns to follow:** injected ports with typed outcome unions (`discovered-download.ts`, `library-refresh.ts`); pure modules with colocated tests; typed IPC decoders; reader gate and lease around every install; keep last good data on advisory read failure.

**Patterns to avoid:** more state and flows in `App.svelte`; deriving "a copy exists" from `sources`; ordinary import for downloads; a fallback from path to object hidden in a helper; timers or startup runs.

**Integration constraints:** manual "Synchronize now" only; listing complete before any disappearance effect; one native download and one discovery at a time; session and scope checked natively; no echo into the outbox from materialization; no new data category beyond consent v2 is expected.

**Blocking tech debt:** findings 1 and 7 (read paths); findings 2 to 4 (publication assumes one object per live book). Owner input needed on finding 9 (cancel and progress).

**Test coverage baseline:** Vitest 81 files / 1533 passing; discovery pieces unit-tested in isolation; no end-to-end composition of list, extract, record, shelf; no UI test of any remote state.
