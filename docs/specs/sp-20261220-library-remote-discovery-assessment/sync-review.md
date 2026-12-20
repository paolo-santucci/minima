# Sync review: remote discovery and cloud marks (library UI slice 3)

Static pre-implementation review of `src/lib/sync` and `src/lib/remote-extraction*` at `827708e`. No tests, type check or build were run (review only). Paths are relative to the repository root.

## Summary

The pieces (listing, ranged reads, extraction queue, first-open download, link, journal `sources`) exist and have tests, but none is wired into a cycle or screen. Three things are not merely unwired but missing: a way to read extracted titles and covers back, a publication rule that understands source-linked books, and a stage that re-uploads when a source vanishes.

## Critical (resolve in the design before coding)

**C1. Extracted metadata and covers cannot be read back.** `record_remote_metadata` writes `remote_files.metadata_json` and `remote_thumbnails` (`src-tauri/src/remote_files_store.rs:448-490`). `list` selects only path, revision, size, status, fingerprint (`:174-200`; `RemoteFileRow` in `src/lib/sync/remote-library.ts:35-43`). No production command selects either column or the thumbnail table. A found book cannot be shown with a title or cover.
Fix: add a local, paged native shelf read (row plus metadata plus thumbnail, or thumbnail by key), with its decoder, IPC registration and e2e mocks.

**C2. Upload gating contradicts "no copy for a linked book".** `PublicationTransfer.beforePublish` (`src/lib/sync/publications.ts:109-126`) uploads every newly live id. `createUnknownBook` journals a new book with its source (`unknown-book.ts`), so the next cycle uploads it. `discovered-download.ts` header ("A linked book still uploads its own content-addressed copy") states the old behaviour.
Fix: inject a port such as `verifiedSource(id)` and skip only when THIS run's complete listing of the current scope holds a row with `fingerprint === id` and a readable status. Never skip on journal `sources` alone: they are remote-supplied and may be stale. Name the exception where the invariant is stated (publications.ts, docs/sync.md, spec).
Ordering limit: an imported book is linked only after native downloads the remote file (`not-downloaded` otherwise). Import plus a same-bytes file in the folder therefore still uploads, and shows as two cards until linked. Ranged extraction computes no SHA-256. Decide whether that is accepted.

**C3. Re-upload on disappearance has no execution path.** `engine.ts:70-71` returns before publications when the journal is unchanged, and `beforePublish` skips ids already known remotely. Deleting a file changes nothing in the journal.
Fix: a separate stage (new module), after merge and a complete listing: for each live book with `sources`, local bytes, and no listed row matching a source (path+revision) or fingerprint, call `ensureRemote`. Do not call it for every such book every cycle: on an existing object `create` returns false and `ensureRemote` PUTs then downloads and re-verifies up to 50 MiB (`publications.ts:82-100`). Persist "object confirmed for this destination and grant" (compare `content_recoverability`) or add a bounded existence probe. It is per provider scope.

**C4. "Complete listing" is not what `no-remote-copy` means.** The status is also set by a single 404 on read (`retire_revision`, `remote_read.rs:341`), by deletions on partial Dropbox pages (`retire_paths`) and by a folder or account change (`retire_all` via `bind_scope`). The first two can precede a completed listing.
Fix: gate on `DiscoveryReport.status === 'complete'` from this run (`partial` and `bound-reached` never count). Decide what `bound-reached` libraries do (they never re-upload). Rows carried by an unchanged WebDAV collection ETag count as seen. Compare Dropbox paths case-insensitively, as native does (`fold_case`).

**C5. A missing object with no local bytes blocks the whole journal.** After a folder change or a deleted remote journal every live book is "new" again; a source-linked book this device does not hold, with no current source, makes `ensureRemote` throw and nothing publishes (highlights and progress included).
Fix: define the rule: source-linked, not local, not verifiable here means publish the metadata and show "cannot be downloaded yet". That is a second, explicit exception. Test the folder-switch case. Journal sources are also not scoped to a folder or provider, so they survive a switch.

## Important

**I1. Cycle composition.** `SyncCoordinator.run` is capture then engine; `ForegroundSessionOwner` adds projection (`foreground-session.ts:316, 404`). Nothing calls `discover`, `runExtractionQueue` or `link`. Required order: discover, capture/merge/publish with source facts, re-upload stage, projection; extraction (up to 200 files) last, so journal sync is not delayed or cancelled behind it. Inject as ports; do not grow the 687-line session or make SyncEngine know about listings. A discovery or extraction failure must not turn a converged journal into `failed`; report it separately, like `materialization`. A `partial` listing needs another manual sync; say so.

**I2. Cancellation.** The session only has a flag and checkpoints; the queue needs an `AbortSignal` (`remote-extraction-queue.ts:38`). `discover_remote_files` and `download_remote_file` have no native cancel; only invalidating the session stops them. Cancel of a tap download (`discovered-download.ts:157-158`) discards the result after the transfer finishes, while the single native download permit stays held: the retry and extraction fallbacks get `contention`, and the queue stops the whole run on it. No progress events exist for the "determinate ring".
Fix: bridge cancel to an AbortController; show indeterminate progress or add native progress and cancel (decide, bible 6.6).

**I3. Journalled books on other devices.** The catalog download reads only the content-addressed object (`nativeSelectedDownload`), so a source-linked book returns `unavailable`. `nativeDiscoveredDownload` needs a `review` port that no code implements, and `DiscoveredBookReview` (`discovered-download.ts:72-83`) cannot express tombstone, conflict, removed or pending capture.
Also: `download_remote_file` accepts only a path+revision listed on this device in the current scope, so a journal source is usable only after this device's own discovery.
Fix: one resolver that picks, in order, a locally listed source, then the object, then "cannot be downloaded yet"; try other sources on `remote-file-gone`/`revision-changed`; extend the review union. Obtain the provider session through foreground admission, as lifecycle actions do (App.svelte shared request ids), which also excludes a concurrent sync.

**I4. Journal `sources` removal semantics.** Only additions exist (`withLinkedSource`, `journal.ts:324`). `mergeHeadSources` honours a removal only against inherited copies, and identical concurrent heads stay a user-visible book conflict (`withSourceMerges`, `journal.ts:410-418`): two devices that each append or each remove the same source can produce one.
Fix: do not remove sources when a file vanishes; judge presence from the local listing. Add a two-device test for the same link appended concurrently, and fix the merge if it conflicts. A Calibre rewrite keeps the old revision in `sources`; 16 rewrites of one file cannot happen under one id, but 16 copies give `sources-full`.

**I5. Shelf model and dedup.** `toLibraryBook` takes local `LibraryEntry` only. Three inputs must merge: local books, journal entries not local (`catalog-availability`), and listing rows. Match rows to books by fingerprint, else by (path, revision) against `sources`. `bookMetadataOf` (`journal.ts:68`) drops series, published, authors and sources, so grouping would be wrong for not-local books. Put this in a new pure module. Journalled books have no cover unless a matching listing row has a thumbnail.

**I6. Progress on not-on-device books** (OQ-15/AC-33): reading marks derive from local rows. The journal holds per-device `progress.fraction` (may be null) and `finished`. Define which device wins without rewriting state, as a pure derivation.

**I7. "N books still to read".** `pendingExtraction` counts `pending` with no fingerprint only (`remote_files_store.rs:874`), and comes from the discovery report taken before extraction. Failed files are retried but not counted, and `cycle-limit`, `unavailable` and `contention` stops need their own wording. Count from the shelf read after extraction.

**I8. Disappearance rules need one table.** "A never-downloaded book whose file goes leaves the shelf" (native deletes unlinked rows) conflicts with "other devices say it cannot be downloaded yet" for a journalled, source-linked book. Specify by (in journal, local bytes here, current source, object present).

**I9. Consent v2.** Native `gate()` (`sync_http.rs:1480`) rejects every remote request without exact v2 consent, so discovery, reads and download are covered; `list_remote_files` is local. No new category looks necessary: listing and "Referenced EPUB files" are disclosed. Uploading a copy of a file the user just deleted is a behaviour the owner chose; confirm the current wording (`SyncSettings.svelte:62-75`) is enough.

## Suggestion

- No browser `makeThumbnail` is injected: covers over 256 KiB are omitted. `encodeThumbnail` (`src/lib/cover-thumbnails.ts:41`) is the natural base.
- `unknown-book.ts` calls the extractor with a fake port to parse bytes; acceptable, do not copy the pattern further.
- Headers saying "Nothing constructs/calls this yet" (remote-library.ts, discovered-download.ts, native-coordinator.ts, commands) must be updated when wired.
- `foreground-session.ts:231` area: any new stage should be a port, not more private fields.

## What is done well

- Extraction is pure, port-injected, bounded and returns closed outcomes; abort is checked before every request.
- The adapter validates every native reply and keeps provider text out of errors.
- The download flow verifies before install, holds the lease in the owning function and types expected outcomes.

## Spec Inputs

### Affected components and files
- TS: `sync/{native-coordinator,coordinator,foreground-session,foreground-status,publications,discovered-download,remote-library,remote-extraction-queue,catalog-availability,unknown-book,journal}.ts`; new modules for discovery stage, source-presence/re-upload, shelf merge, download resolver; `lib/{library-entry,library-view,reading-marks,storage,strings}.ts`.
- Native: `remote_files_store.rs`, a new shelf read command, possibly object-presence state (new migration, never edit applied ones), plus the CLAUDE.md new-command checklist (`lib.rs`, `build.rs`, capabilities, permissions, `scripts/native-config.test.mjs`, mocks, command count).
- UI: `App.svelte` (1740 lines: add no logic there), `LibraryGrid`, `BookCard`, `BookCover`, `SeriesFolder`, `SyncStatus`, `RemoteCatalog` (conflicts and removal stay).

### Patterns to follow / avoid
- Follow: injected ports, typed outcomes, leases acquired and released in one function, checkpoints between awaits, create-only writes, validate replies at the adapter.
- Avoid: removing journal sources on disappearance; skipping upload on journal data alone; full-object PUT/GET as an existence test; ignoring a partial listing; new work inside SyncEngine or App.svelte.

### Integration constraints
- One native whole download at a time; discovery single-flight; 200 extractions per cycle; journal 8 MiB / 20,000 operations.
- Manual only: no discovery or download on startup or timer.
- Content and library state are keyed by SHA-256, unknown before download; listing rows are keyed by (provider, path, revision).
- Existing "Remove downloaded copy" in RemoteCatalog must refuse, or keep requiring verified proof, for source-linked books with no object (not built as new scope, but reachable).

### Blocking tech debt
- C1 (no shelf read), the upload-invariant design (C2 to C5), the missing `review` implementation and tombstone/conflict outcomes (I3), and the concurrent identical-link conflict (I4, to be confirmed by a test).

### Test coverage baseline
Counts of `it(`/`test(` lines per file (not executed): journal 58, remote-extraction 43, engine 36, discovered-download 28, remote-extraction-queue 26, catalog-availability 17, native-coordinator 15, publications 13, remote-library 12, coordinator 7, unknown-book 5, native-discovered-download 1.
Gaps: no test of discovery/extraction inside a foreground run; no upload-skip or re-upload test; no folder-switch or partial-listing publication test; no concurrent identical-source test; no shelf merge; e2e has discovery mocks only in `e2e/sync-settings.spec.ts`. Playwright never runs Rust, so new native queries need Rust tests. The owner's live checklist should cover: add, open on second device, delete, rename, rewrite, partial network, folder switch.

## Verdict
REQUEST CHANGES to the design (not to merged code): C1 to C5 need decisions before implementation.
