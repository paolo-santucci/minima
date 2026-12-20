# Consolidated assessment inputs: library UI slice 3 (2026-12-20)

Sources: native-review.md, sync-review.md, frontend-review.md in this folder (read them for file:line detail). Static review at 827708e; Vitest 1533 passed there, nothing else was run.

## Cross-cutting findings (deduplicated)

1. No read path for discovered metadata or thumbnails: `record_remote_metadata` writes them, nothing returns them. A paged, scope-checked, offline-capable shelf read is needed.
2. Publication uploads every newly live id. Source-linked books need an explicit "verified current source" skip (never inferred from journal `sources`), and an explicit documented exception to "publish metadata only after the object is verified".
3. Upload on disappearance has no execution path: `SyncEngine` returns early on an unchanged journal and `beforePublish` skips known ids. It needs its own stage after merge, run only after this run's listing is `complete` for the current scope. `no-remote-copy` is NOT proof of disappearance (rebind, 404, partial pages also set it). Do not re-verify existing objects by whole download every cycle.
4. A source-linked book with no local bytes and no current source must not block publication of the whole journal (second explicit exception; say "cannot be downloaded yet").
5. No way to append a source to an existing book, no implementation of `DiscoveredBookReview`; concurrent identical source appends may raise a book conflict (test first).
6. Other devices download only the content-addressed object. One resolver: listed source, else object, else "cannot be downloaded yet". RemoteCatalog verify/redownload/evict must not report a false missing object.
7. Shelf has one source (local rows). A pure shelf module must merge local, journal-only and found rows, dedupe by fingerprint and by (path, revision) against `sources`, use the full journal book value for grouping (`bookMetadataOf` drops it), hide removed books, keep the last good list while capture is pending.
8. `download_remote_file` has no cancel and no progress; its single permit stays held after a UI cancel. Discovery has no cancel either. The bible's determinate ring and e-ink percentage need a native progress channel.
9. Cycle order: list, capture/merge/publish (with source facts), upload-on-disappearance, projection, then extraction last with its own visible phase and abort. Failures there must not turn a converged journal into failed. New modules; nothing new in App.svelte logic, SyncEngine internals or foreground-session state.
10. Scope: disconnect leaves listing rows; found-only cards should hide when the provider or folder is not current. Journal sources are not folder-scoped.
11. "Still to read" must be counted after extraction and scope-checked; failed rows are retried but not counted today.
12. Consent v2 already covers listing and referenced EPUB files; no new category expected.
13. Residual duplicates without a hash (an imported book also present in the folder, a moved file) show as two cards until downloaded.

## Spec Inputs

### From native review


**Affected components and files**
- Rust: remote_files_store.rs (completeness marker, gone-source predicate, shelf read), remote_discovery(.rs, _commands.rs) (cancel, completeness), remote_read(.rs, _commands.rs) (cancel), lib.rs, build.rs, capabilities, permissions.
- TS: publications.ts, native-coordinator.ts, coordinator.ts, persistent.ts, discovered-download.ts, selected-book.ts, remote-library.ts, journal.ts; new modules for the discovery stage, shelf join, cloud-download state.
- UI: App.svelte (wiring only), LibraryGrid.svelte, BookCard.svelte/BookCover.svelte, library-entry.ts, strings.ts, RemoteCatalog.svelte.
- New commands (minimum): shelf read, cancel download, cancel discovery, gone-source query (may be part of the shelf read). Check whether materialization_store or content_store need changes for a source-path install; the existing install takes encoded bytes, so likely none (not verified).

**Patterns to follow:** transaction-per-step functions; typed `{ok, code}` replies with strict decoding; capture flow generation before awaits; mutation lease around install; scope check on every read of rows; injected ports.
**Patterns to avoid:** inferring disappearance from row status; publishing decisions hidden in an adapter; new logic in App.svelte, materialization_store.rs (10,895 lines) or sync_http.rs (7,822); widening `BookMetadata`; relying on inert e2e mocks.

**Integration constraints**
- Manual only; no timer or startup network. Single-flight discovery and single download (`contention` is an outcome).
- At most 200 extractions per cycle; extraction runs after publish so a long run does not delay convergence.
- `createBook` requires journal v2 and no pending capture.
- Progress marks for not-on-device books already derive from the journal (src/lib/reading-marks.ts); they need only cards. Not verified end to end.
- Consent v2 already discloses discovery; uploading a fallback copy falls under referenced EPUB files (owner to confirm no copy change).
- New command checklist per CLAUDE.md.

**Blocking tech debt:** C4 (no source append, no review port), I1 (no shelf read), C1/C2 (no trustworthy completeness signal). Resolve these first.

**Test coverage baseline** (test attributes or files; not executed)
- Rust: remote_discovery 64, remote_files_store 25, remote_read 22, remote_link 15, remote_metadata 10, discovery commands 4, plus lib.rs IPC tests.
- Vitest: remote-library, remote-extraction(-queue), discovered-download, native-discovered-download, publications, coordinator.
- Playwright: remote commands are inert mocks in 5 specs; no discovery or cloud-card UI test.
- Missing: gone-source predicate (scope change, partial, incremental delete, move, rewrite, reappearance); publish skip and fallback upload (two-device fake); source append; source-path download and "cannot be downloaded yet"; disconnect hides cards; cancel releases the permit; shelf join and de-duplication; Rust fixture of a TS-encoded journal with non-empty sources.

### From sync review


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

### From frontend review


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
