# Native and sync layer: pre-implementation review for library UI slice 3 (remote discovery, cloud marks)

**Summary.** The building blocks (listing, ranged extraction, rows, linking, first-open download) are careful and well tested in isolation, but none of them is composed. Two of the owner's decisions (no copy for a linked file; upload when the source disappears) have no support, and the obvious signal for the second (`status = 'no-remote-copy'`) is not proof of disappearance. Static review only: no tests or builds were run.

**Verdict (readiness): REQUEST CHANGES** to the design before coding. Critical items are defects only if the feature is built on the current contracts.

Paths are relative to /home/minima-dev/minima. RS = src-tauri/src, TS = src/lib/sync.

## Critical

**C1. `no-remote-copy` must not trigger the fallback upload.** RS/remote_files_store.rs:253-340, 415-435, 766-840, 931-960.
It is set by: a complete sweep; a Dropbox `deleted` entry (mid-listing, page by page); a new revision at the same path (also in a partial run); a WebDAV 404 on read; and `bind_scope`, which retires every row when folder **or grant** changes. Disconnect and reauthorize therefore mark all linked rows as gone, and a partial relisting would upload them all, against "disappearance only counts after a complete listing".
Fix: add a separate native predicate, for example "journalled sources absent from the last complete listing of the current scope". Persist per scope the marker of the last complete sweep or update; answer "unknown" for partial, bound-reached, unrecordable, rebound-not-yet-completed, or never listed. Test rebind followed by a partial run.

**C2. "Complete" is not defined strongly enough for that predicate.** RS/remote_discovery.rs:425-437, 690-710, 1170-1340.
`status` is `complete` for an incremental Dropbox update; a too-deep branch makes every run `bound-reached`; WebDAV unchanged-ETag subtrees are stamped as seen for up to 7 days, so a deletion can go unnoticed (forced re-listing is out of scope). Decide: incremental-to-the-end counts for Dropbox; `partial` and `bound-reached` never count; document the WebDAV delay in the owner checklist.

**C3. Publication would copy a linked user file, and blocks nothing for the fallback.** TS/publications.ts:109-126, TS/native-coordinator.ts:33-48.
`beforePublish` uploads every newly live id. A book created by `createBook` from a discovered file is newly live, so it gets a Minima copy. And a book whose source later disappears is already live remotely, so it is never uploaded by this path.
Fix, two explicit steps in the coordinator (not inside `PublicationTransfer`'s verification): (a) an injected port `verifiedSource(id)` that skips the upload only when a journal head source matches a row of this scope's listing whose `downloaded_sha256`/fingerprint equals id (the "verified" exception); (b) a reconcile step after a complete listing: for each present, live book whose sources are all gone, `ensureRemote(id)` (create-only, idempotent). Books with no local bytes are skipped.
Order per cycle: fetch/merge journal, then list, then decide, then publish. Listing before the fetch can mistake a newer source for a vanished one.

**C4. No way to append a source to an existing book.** TS/discovered-download.ts:152-238; TS/persistent.ts (no method).
`downloadDiscovered` returns `{change, parents}` for a known book and nothing consumes it; `DiscoveredBookReview` has no implementation. Other devices would never learn the path, and this device would lose the basis for C3.
Fix: add `PersistentJournalRepository.appendBookSource(bookId, link, parents)` with revision CAS and `observed` update, plus the review port. Same for a linked file whose bytes this device already holds.

**C5. Journalled books cannot be downloaded from their source.** TS/selected-book.ts:166, src/App.svelte:927-933 (the download path the app uses; `nativeSelectedDownload` has no app caller).
Both read only `minima-book-v1-<sha>.epub`. Under the new decision that object does not exist for linked books.
Fix: one resolver at the composition root: try the object, else a current listed row matching a journal source (`download` requires a local row, so discovery must have run here); verify SHA-256 against the book id; else "cannot be downloaded yet". Do not route known books through `createBook`.

## Important

**I1. No read API for the shelf.** RS/remote_discovery_commands.rs:167-240, RS/remote_files_store.rs:47-56,174-205.
`list_remote_files` returns path, revision, size, status, fingerprint: no `metadata_json`, and nothing reads `remote_thumbnails`. It also checks no scope. Add a local-only command (no session, works offline), e.g. `list_remote_shelf(provider, after)` returning metadata and thumbnail for `ready`, unlinked rows whose scope is current, paged with a byte bound, plus the pending/failed count. Do not require `approved_scope` with a live session for display, but never show rows of another provider or folder.

**I2. Disconnect and provider switch leave rows behind.** `sync_provider::disconnect` never touches `remote_files`; only the next discovery's `bind_scope` does. Found-only cards would stay after disconnect. Decide (hide is recommended) and test it.

**I3. Journal enrichment and sources are stripped from the catalog.** TS/remote-catalog.ts:24-50 returns `bookMetadataOf` (title, author, filename). Cloud cards for journalled books would have no series, year or sources to group, sort or join. Build a separate read type from journal heads; do not widen `BookMetadata` (it is the CAS and import payload).

**I4. Shelf identity and duplicates.** Cards come from three sources (local rows, journalled-not-local, listed-unlinked). Join by journal source (path, revision, size) to row, then by fingerprint, in one pure module. Residual duplicates with no hash: a moved file, or an imported book also in the folder, shows a second cloud card until downloaded. Tell the owner, or accept explicitly. Also hide rows linked to removed/tombstoned books, so a removed book does not reappear from its file.

**I5. Download cannot be cancelled and reports no progress.** RS/remote_read.rs:419-456, RS/remote_read_commands.rs:129-175.
The TS flow only discards the reply; native keeps reading up to 50 MiB and holds the single download permit, so the next tap returns `contention`. Add `cancel_remote_download` (abort the future, release the permit) and apply the same to the object read used for journalled books. A determinate ring (bible 6.6) needs progress events or an agreed indeterminate ring.

**I6. Discovery is not cancellable or admitted.** RS/remote_discovery_commands.rs:123-165 spawns a task that outlives the caller; only a session change stops it. Cancel of "Synchronize now" must stop listing and extraction: pass an `AbortSignal` to the queue (supported) and add a native cancel, or check the foreground ticket between pages. Put the composition in a new TS module, not in `foreground-session.ts` or App.svelte (1740 lines).

**I7. "N books still to read" would be wrong.** RS/remote_files_store.rs:874-881 counts only `pending`, ignores scope, and the report predates extraction; `failed` rows are retried but not counted. Compute it in the I1 read after the queue ends. State whether failed counts.

**I8. Source cap.** TS/journal.ts:300-331: sources are union-only, max 16, never pruned. After 16 moves or revisions, `sources-full` makes an already installed book report a failed open. Treat it as opened-without-new-source, or prune sources observed as gone in a later operation (spec 6.1 allows it).

**I9. Docs and gates.** docs/sync.md and docs/architecture.md must record the "verified source is the copy" exception and the LIB-012 departure; spec §3.5 should be amended. "Nothing calls this yet" comments in TS/remote-library.ts, native-coordinator.ts, RS/remote_discovery.rs, remote_read_commands.rs become false.

## Suggestions

- TS/remote-extraction-queue.ts reads rows of any scope and relies on `record` to refuse; make the new read API scope-aware so it can reuse it.
- Verify the lifecycle rows of the catalog section for linked books with no object: "verify copy" reads the object and will report it missing; "evict" needs verified evidence. Copy should not call this an error.
- Weak-ETag files are `unsupported` with an empty revision; the shelf will show them as Unsupported. Handling stays out of scope; list it in the checklist.

## What is done well

- Writes take `&Transaction`, and a Dropbox page commits with its cursor (remote_files_store.rs, remote_discovery.rs).
- Linking is attested by a natively computed hash, and scope is checked on read, record and link.
- "Unrecordable is never deleted", case folding in Rust, and bounded walks are good foundations; keep these rules in the new predicate.

## Spec Inputs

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
