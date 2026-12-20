> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Library UI slice 3: remote discovery and cloud marks

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_spec: null  # path to LP-spec if this SP derives from a long-plan phase
milestone: null    # milestone number from LP-plan, if applicable
```

**Date**: 2026-12-20
**Authors**: sp-pm · sp-architect · sp-qa
**Approved by**: <name, YYYY-MM-DD> · <name, YYYY-MM-DD>
**Status**: archived
**Archived-date**: 2026-12-20
**Plan ref**: `${docs-root}/plans/sp-20261220-library-remote-discovery-plan.md`

---

## 1. Context & Problem

<!-- OWNER: sp-pm. No other agent modifies this section.
     Why does this work exist? What user or system problem does it solve?
     Be specific: who is affected, how often, what breaks or is missing.
     If parent_spec is set, ground this section in the parent's §1 and the
     relevant milestone's FRs — do not reinvent context. -->

**Who and how often.** A reader who synchronizes with their own Dropbox or WebDAV folder, on two or more devices or with a folder they fill by hand (for example a Calibre library). The problem occurs every time they open the library after adding a book outside minima or on another device.

**What is missing.** The shelf lists only books whose bytes are on this device. A file placed in the sync folder never appears. A book added on another device is reachable only through the separate catalog section, without cover, grouping or reading progress. The listing, ranged metadata reads, extraction queue, first-open download and source linking exist and are unit-tested, but no sync cycle or screen calls them.

**What is more than wiring** (static assessment of `827708e`, `sp-20261220-library-remote-discovery-assessment/consolidated-inputs.md`):

- Extracted titles and covers are written natively but nothing can read them back.
- Publication uploads every newly live book, so a book the user placed in the folder would be duplicated.
- Nothing runs when a source file disappears.
- Another device can download only the minima copy, not the source file.
- The native download can be neither cancelled nor observed for progress.
- A book recorded only as a source, with no copy and no local bytes, would block publication of the whole journal.

**Owner decisions that override the approved delta** (`sp-20261218-library-export-settings-spec.md`), confirmed 2026-12-20:

1. A linked book the user placed in the folder gets no minima copy while that file is there; other devices download it from the source path. This is an explicit exception to "publish metadata only after the object is verified": the verified source file is the copy.
2. If the source disappears (deleted, moved, renamed, rewritten), the next synchronization on a device that holds the book uploads that device's copy, replacing LIB-012's "not uploaded again". Disappearance counts only after a complete listing.
3. Real download progress and native cancel are built (Gate 1).
4. The sync disclosure becomes version 3 (Gate 3): same five categories, with wording that says a device holding a book uploads its own copy if the user's file disappears.

**In scope** (one pull request):

- "Synchronize now", and nothing else, also lists the sync folder and subfolders and reads titles and covers without whole-book downloads.
- One shelf for local books, books known from other devices and books found in the folder, with the cloud mark, the download states of bible §6.6, grouping, series folders and reading progress.
- Tap to download, verify and open, with determinate progress and cancel.
- The publication changes for owner decisions 1 and 2.
- Disclosure version 3 and asking for consent again.
- A short checklist the owner runs on a test folder.

**Out of scope:**

- Settings page, book actions sheet, Removed books.
- Building or extending Remove downloaded copy or Remove from library. Existing actions change only as FR-22 and FR-23 require.
- Forced full re-listing; new handling for weak WebDAV ETags.
- Any background, startup or timed network activity; search; other ebook formats; Obsidian and quote export.
- Removing a duplicate that cannot be detected without the file's hash (FR-10).
- Live Dropbox or WebDAV verification and device smoke tests. Testing uses fakes only; the live check stays pending in the pull request.

---

## 2. Functional Requirements

<!-- OWNER: sp-pm. No other agent modifies this section.
     Each requirement: one sentence, uniquely identified, testable (pass/fail).
     Priority column is the single authority — do not use RFC 2119 verbs
     (SHALL/SHOULD/MAY) in the requirement text. -->

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | "Synchronize now" lists the approved sync folder and its subfolders for EPUB files, and no other event (startup, timer, opening the library) starts a listing or a metadata read. | Must |
| FR-02 | Each synchronization reads title, author, grouping metadata and cover of at most 200 not-yet-read found files, without keeping any whole book on the device. | Must |
| FR-03 | Titles and covers are read after the journal has been published, under a visible phase of their own that lasts until reading ends, and a second "Synchronize now" during it starts no second run. | Must |
| FR-04 | A failure or interruption of listing or reading leaves the result of highlight and progress synchronization unchanged and is reported separately with the action to take (synchronize again, or library too large). | Must |
| FR-05 | A found file appears on the shelf only after it has been read. | Must |
| FR-06 | While found files remain unread, including those whose read failed and will be retried, the library shows the quiet line "N books still to catalogue", and shows nothing when N is zero. | Must |
| FR-07 | Books known from other devices and not stored here appear on the same shelf as local and found books, carrying the same cloud mark. | Must |
| FR-08 | Books not on the device follow the chosen grouping, sorting and series-folder rules using their full metadata. | Must |
| FR-09 | Cards for books not on the device remain available offline and after an application restart, and the last complete list stays visible while local changes await capture. | Must |
| FR-10 | Entries that match by book identity, or by a recorded source path and revision, show as one card, while an imported book whose identical file is in the folder shows twice until the cloud one is downloaded. | Must |
| FR-11 | Books removed from the library never appear on the shelf, including when their file is still in the folder. | Must |
| FR-12 | A found file that is protected or malformed appears with the label "Unsupported" and its file name when no title is available, and tapping it explains why it cannot be opened without downloading. | Must |
| FR-13 | Tapping a book not on the device downloads it, verifies size, identity and the publication preflight, installs it through the guarded download path and opens it. | Must |
| FR-14 | A downloaded book opens automatically only if the user is still in the library with no other book or decision open; otherwise it becomes a local book without interrupting. | Should |
| FR-15 | The download takes the first that works of a currently listed source file, then the minima copy, and otherwise states that the book cannot be downloaded yet. | Must |
| FR-16 | While downloading, the card shows real progress from received bytes: a determinate ring in Paper and Night, a percentage in E-ink. | Must |
| FR-17 | Tapping a downloading book cancels the native transfer without confirmation, installs nothing, shows "Download cancelled" and leaves the next download able to start at once. | Must |
| FR-18 | A failed download marks the card as failed, changes nothing in the library, and the next tap retries. | Must |
| FR-19 | Tapping a book not on the device while offline or with sync off shows the offline explanation and changes nothing. | Must |
| FR-20 | One book downloads at a time; tapping another says so, and a tap made while titles are being read is never refused because of that reading. | Must |
| FR-21 | A book linked to a source file that is present in this run’s listing of the current folder is published without uploading a minima copy. | Must |
| FR-22 | "Remove downloaded copy" is not carried out unless a minima copy has been verified or a source file is currently listed, so it never deletes the only reachable bytes. | Must |
| FR-23 | The separate catalog section keeps conflict and removal actions, no longer offers the download of books shown on the shelf, and does not report a missing copy for a book backed by a listed source. | Must |
| FR-24 | After a complete listing shows none of a book’s recorded sources, synchronizing on a device that holds the book uploads and verifies its copy. | Must |
| FR-25 | A partial, bounded, cancelled or failed listing never counts as the disappearance of a source. | Must |
| FR-26 | A book with no local bytes, no listed source and no minima copy does not stop the publication of highlights, progress or other books, including after a change of sync folder. | Must |
| FR-27 | Imported books with no listed source are uploaded as they are today. | Must |
| FR-28 | Deleting, moving or rewriting a source file never removes a journalled or local book, its highlights or its progress, and a rewritten file appears as a second book. | Must |
| FR-29 | A found book never downloaded on any device leaves the shelf once a complete listing no longer contains its file. | Must |
| FR-30 | Disconnecting or changing the sync folder hides found-only cards of the previous folder at once, while books known from the journal stay. | Must |
| FR-31 | Books not on the device show the reading-progress bar or finished mark, using this device’s progress or else the latest among devices. | Must |
| FR-32 | Downloading a book keeps its highlights, notes, progress and finished state and publishes no edit other than the link between the book and its source. | Must |
| FR-33 | Two devices recording the same source for the same book produce no conflict for the user to resolve. | Must |
| FR-34 | Every new string on the shelf, its notices and its accessible names exists in English and Italian. | Must |
| FR-35 | minima never creates, renames, changes or deletes a file the user placed in the sync folder. | Must |
| FR-36 | The pull request includes a checklist for the owner to run on a test folder (add, open on a second device, delete, rename, rewrite, cancel, lost network, folder change), marked as not yet run. | Should |
| FR-37 | The sync disclosure is version 3, with the same five ordered categories and the added sentence "If a book file you put in the folder disappears, a device that has the book uploads its own copy." in English and Italian, and native code and TypeScript accept only that exact version and tuple for any remote request, so a version 2 consent authorizes none until the user consents again. | Must |

Priority key — **Must**: blocks acceptance. **Should**: included if it does not jeopardise the deadline. **Could**: deferred unless trivial.

---

## 3. Non-Functional Requirements

<!-- OWNER: sp-pm. No other agent modifies this section.
     Omit rows that do not apply — do not fill placeholder rows. -->

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Network | No discovery, read or download request without a user action | 0 requests to the provider from startup, library browsing and idle time in a fake-transport run |
| NFR-02 | Data use | Metadata read per found file on a server that honours ranges | ≤ 8 MiB transferred per file; a range-ignoring server falls back to one transient download ≤ 50 MiB with 0 bytes kept |
| NFR-03 | Data use | No repeated verification of a minima copy already confirmed for the current folder | 0 whole-object uploads or downloads for it on the next synchronization with nothing changed |
| NFR-04 | Capacity | Bounds of one synchronization | ≤ 200 metadata reads; listing depth ≤ 16, ≤ 50,000 entries, ≤ 10,000 EPUBs; reaching a bound is reported |
| NFR-05 | Responsiveness | Progress of a download | Updates at least every 1 s while bytes arrive; value never decreases; reaches 100% only when all bytes are received |
| NFR-06 | Responsiveness | Cancel | Card back to "not on this device" within 200 ms of the tap; native transfer stopped and download slot free within 2 s |
| NFR-07 | Performance | Shelf built from local data with 2,000 books of mixed origin | < 500 ms p95 on the Linux reference environment, no book bytes loaded |
| NFR-08 | Accessibility | Cloud card and its states | Target is the whole cover (≥ 48 × 48 CSS px); disc edge and icon contrast ≥ 3:1 in Paper, Night and E-ink; 100% of states present in the accessible name |
| NFR-09 | Motion | Progress display | 0 animations in E-ink and under reduced motion (value updates only) |
| NFR-10 | Privacy | Data and destinations | 0 destinations other than the chosen provider; 0 disclosure categories beyond the existing five (disclosure version 3, FR-37); 0 credentials or paths of user files in diagnostics |
| NFR-11 | Localization | New strings | 100% present in English and Italian with plural forms; no clipping at a width of 360 CSS px |

---

## 4. Architecture Overview

<!-- OWNER: sp-architect. Do not modify sections 1, 2, 3, 7, 8. -->

Design in one paragraph. "Synchronize now" becomes one composed action (`sync-now.ts`): the admitted foreground run lists the folder first, then captures, merges and publishes with a **publication policy** that knows which newly live books are backed by a listed source file or are not held here, then runs a **source fallback** stage that uploads the copy of a held book whose sources a complete listing no longer shows; after the run is finalized and projected, a separate **catalogue run** reads up to 200 titles and covers under its own visible phase. Native code owns everything that needs the listing or the scope: a new local read model (`remote_shelf.rs`) answers the shelf rows, the thumbnails, the unread count and the per-book source presence, and refuses rows of another provider, folder or grant without any session or network. A new transfer slot (`remote_transfer.rs`) admits one whole download at a time, lets a tapped open pre-empt an extraction fallback, reports received bytes over a Tauri channel and cancels the native transfer. The shelf itself is a pure merge (`shelf.ts`) of local books, books known only from the journal and found files. No new logic goes into `App.svelte` (wiring only), `SyncEngine`, `materialization_store.rs` or `foreground-session.ts` state (one pass-through field).

### 4.1 Components involved

UI names follow bible §6.6 and §6.7: cover, cloud disc (`Not on this device`), progress ring, `Unsupported` label, reading-progress bar, finished check-mark disc, series folder card, interim book menu, header line, sync panel, Toast, Banner.

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| `src-tauri/src/remote_shelf.rs` | New | Local read model over `remote_files`, `remote_thumbnails`, `discovery_state` and the new `remote_object_confirmations`: shelf page, thumbnail, unread count, source presence (`listed` / `absent` / `unknown`), object confirmation. Scope = the configured scope computed from the stored active provider row (no session, no keyring, no network). Plain functions over `&Connection`, one statement per read. |
| `src-tauri/src/remote_shelf_commands.rs` | New | Commands `list_remote_shelf`, `read_remote_thumbnail`, `match_listed_sources` (local, no session) and `record_remote_object` (gated: it asserts a remote fact). Authentication, argument bounds and hand-over only, like `remote_discovery_commands.rs`. |
| `src-tauri/src/remote_transfer.rs` | New | The download slot: one whole download at a time, with a purpose (`open` or `extraction`); `open` pre-empts `extraction` and waits at most 2 s for the slot; cancel by transfer id; progress throttling. Replaces `RemoteDiscovery::begin_download` and its `download_in_flight` flag. |
| `remote_discovery.rs`, `remote_discovery_commands.rs` | Existing | `discover_remote_files` becomes cancellable (`cancel_remote_discovery`) and persists whether the last run of the current scope was complete. Listing rules unchanged. |
| `remote_files_store.rs` | Existing | Only the completeness writes: clear at run start and in `bind_scope`, set in `finish_listing` for a complete run; `bind_scope` also deletes confirmations of other scopes. No new reads here (they go to `remote_shelf.rs`). |
| `remote_read.rs`, `remote_read_commands.rs` | Existing | `download_remote_file` goes through the transfer slot with optional purpose, transfer id and progress channel; new `download_remote_object` reads the content-addressed object `minima-book-v1-<sha>.epub` with the same slot, bounds, progress and cancel. |
| `sync_http.rs` | Existing | Two contained changes: an optional received-bytes sink in the whole-read chunk loop, and `discovery_scope(kind, stored, grant)` extracted from `approved_scope` so `configured_scope(kind)` computes the same hash offline. Nothing else. |
| `catalog_schema.rs` + `catalog_schema_v9.sql` | New migration | `discovery_state.listing_complete` and `remote_object_confirmations` (§5.2). |
| `lib.rs`, `build.rs`, `capabilities/default.json`, `permissions/autogenerated/*.toml`, `scripts/native-config.test.mjs`, Playwright mocks, `DEVELOPMENT.md` | Existing | Seven new commands, 51 to 58, through the full CLAUDE.md checklist in one native task. |
| `src/lib/sync/discovery-cycle.ts` | New | The `ForegroundCycle` the native composition hands to the session: discover, then `SyncCoordinator.run`, then the source fallback; returns the cycle plus a discovery stage report. Listing failure is a value, never a thrown journal failure (FR-04). |
| `src/lib/sync/source-presence.ts` | New | Typed classification of books by source presence and holding (`PublicationPolicy`), paging `match_listed_sources` by 500 books. Shared by publication, fallback and shelf. |
| `src/lib/sync/source-fallback.ts` | New | FR-24 stage: after a reconciled publish and a complete listing, upload and confirm the copy of each held, source-backed book whose sources are all absent, at most 50 per cycle. |
| `src/lib/sync/catalogue-run.ts` | New | Runs `runExtractionQueue` after the foreground run with its own `AbortController`, phase and single flight; reloads the shelf as files are recorded. |
| `src/lib/sync/sync-now.ts` | New | The "Synchronize now" action: foreground run, then catalogue run; coalesces a second tap while either runs (FR-03); aborts both on a settings change. |
| `src/lib/sync/cloud-download.ts` | New | Owner of the one tapped download: admission, resolver (listed source, then object, then "cannot be downloaded yet"), card state with progress, cancel, outcome to notices, source append, open-if-allowed (FR-14). |
| `src/lib/sync/journal-review.ts` | New | The `DiscoveredBookReview` port that no code implements today, read from the local journal: unknown, known, removed, conflicted, capture-pending. |
| `publications.ts` | Existing | `beforePublish` takes the injected `PublicationPolicy` and names the two invariant exceptions in its doc (§5.4). Verification of any object it uploads is unchanged. |
| `native-coordinator.ts` | Existing | Composes the policy, the discovery cycle, the fallback and the remote-library adapter for one provider session; the foreground cancellation also cancels discovery. |
| `remote-library.ts` | Existing | Decoders for the new commands; `download` gains purpose, transfer id and progress; `downloadObject`, `cancelDownload`, `cancelDiscovery`, `shelf`, `thumbnail`, `matchSources`, `recordObject`. |
| `discovered-download.ts` | Existing | Optional expected book id; review union extended; `sources-full` becomes an open without a new source; header text updated. |
| `remote-extraction.ts`, `remote-extraction-queue.ts` | Existing | A download refused by `contention` or pre-empted (`cancelled` while the signal is not aborted) defers that file instead of stopping the run (FR-20); per-file progress callback. |
| `persistent.ts` | Existing | `appendBookSource(change, parents)` with revision CAS (C4). |
| `journal.ts` | Existing | Concurrent book heads with identical values collapse into one deterministic merge (FR-33, OQ-17). Format unchanged. |
| `catalog-availability.ts`, `content-lifecycle.ts` | Existing | The catalog section stops offering download for books on the shelf and stops offering `Verify the remote copy` for a book backed by a listed source; the eviction evidence gate is unchanged (FR-22, OQ-04). |
| `foreground-session.ts`, `foreground-status.ts` | Existing | Pass-through of the discovery stage into the outcome; separate listing and reading rows in the status (FR-04). |
| `src/lib/shelf.ts` | New | Pure merge of local entries, journal-only books, removed books, found rows and source matches into `ShelfEntry[]` (FR-05, FR-07 to FR-11, FR-29, FR-30). |
| `src/lib/shelf-loader.ts` | New | Reads the four local inputs (no network), keeps the last good journal part while capture is pending and the last good found part when the native read fails (FR-09). |
| `library-entry.ts`, `library-refresh.ts` | Existing | `toLibraryBook` also accepts a journal `BookValue` with its full enrichment; the refresh `list` port returns `ShelfEntry[]`. |
| `strings.ts` | Existing | New English and Italian strings with plurals (FR-34). |
| `BookCard.svelte` | Existing | One typed `availability` prop: cloud disc in the trailing corner, progress ring (Paper, Night) or percentage (E-ink), `!` in `chrome.danger`, `Unsupported` label; state in the accessible name; no interim book menu on cloud cards (OQ-05). |
| `BookCover.svelte` | Existing | Takes a thumbnail from `read_remote_thumbnail` for found and matched rows; typographic cover otherwise (OQ-11). Object URLs revoked on teardown. |
| `LibraryGrid.svelte`, `SeriesFolder.svelte` | Existing | Shelf keys instead of book ids; the "still to catalogue" line under the grid heading (FR-06). |
| `SyncStatus.svelte` | Existing | Reading phase as text in the polite live region; listing notices; `library-too-large` Banner. |
| `RemoteCatalog.svelte` | Existing | Conflict and removal rows only, through `lifecycleRowActions` (FR-23). |
| `App.svelte` | Existing | Wiring only: constructs `sync-now`, `cloud-download` and the shelf loader once, passes props, calls `dispose` in the settings-change path. |

### 4.2 Component interactions

Synchronize now (FR-01 to FR-04, FR-21, FR-24 to FR-27):

```mermaid
sequenceDiagram
    participant UI as SyncStatus
    participant SN as sync-now.ts
    participant FS as foreground-session.ts
    participant DC as discovery-cycle.ts
    participant RD as discover_remote_files
    participant CO as coordinator and engine
    participant PT as publications.ts
    participant SP as source-presence.ts
    participant SF as source-fallback.ts
    participant CR as catalogue-run.ts
    UI->>SN: Synchronize now
    SN->>FS: start (coalesced if running)
    FS->>DC: run(control) under the admitted ticket
    DC->>RD: discover, cancellable
    RD-->>DC: report complete, partial or bound-reached, or an error code
    Note over DC,RD: a listing error becomes stage not-listed and the run goes on
    DC->>CO: run(control): capture, fetch, merge
    CO->>PT: beforePublish(remote, merged)
    PT->>SP: classify newly live books
    SP-->>PT: presence, rows, held
    PT-->>CO: uploads done, exceptions counted
    CO-->>DC: reconciled
    alt reconciled and listing complete
        DC->>SF: run(merged journal)
        SF->>SP: presence of held source-backed books
        SF->>PT: ensureRemote(id) for absent and unconfirmed
        SF->>SP: record_remote_object(id)
    end
    DC-->>FS: cycle result plus discovery stage
    FS-->>SN: outcome after finalization and projection
    alt stage is listed
        SN->>CR: start(session, report)
        CR-->>UI: phase reading titles, then idle
    end
```

Tap on a cloud card (FR-13 to FR-20, FR-32):

```mermaid
sequenceDiagram
    participant Card as BookCard
    participant CD as cloud-download.ts
    participant RL as remote-library.ts
    participant TR as remote_transfer.rs
    participant DD as discovered-download.ts
    participant JR as journal-review.ts
    participant PJ as persistent.ts
    Card->>CD: tap(entry)
    alt a download is active for this card
        CD->>RL: cancel_remote_download(transfer)
        TR-->>RL: download rejects cancelled, slot freed
        CD-->>Card: cloud disc, Toast Download cancelled
    else another card downloads
        CD-->>Card: Toast Another book is downloading
    else start
        CD->>CD: admission ticket, provider session
        CD->>RL: download(source row, open, transfer, progress)
        RL->>TR: begin(open), pre-empts an extraction
        TR-->>CD: progress received and total, at most every 250 ms
        alt source gone, changed or hash differs
            CD->>RL: downloadObject(bookId, transfer, progress)
        end
        RL-->>DD: bytes and native SHA-256
        DD->>DD: verifyPublication
        DD->>JR: review(sha256)
        JR-->>DD: unknown, known, removed, conflicted or capture-pending
        DD->>DD: install or create under the lease, then link
        DD-->>CD: opened with change and parents
        CD->>PJ: appendBookSource(change, parents)
        CD-->>Card: local book, opened only if allowed
    end
```

### 4.3 Data flow

**Shelf build** (on library show, after every sync stage, after a download; local reads only). `shelf-loader.ts` reads `list_library` (local entries), the local journal snapshot (live book heads with their full `BookValue`, tombstoned books and the values their tombstones superseded), `list_remote_shelf` pages (current scope only) and `match_listed_sources` for every journal and removed book with sources. `buildShelf` then emits one entry per book or file, `arrangeLibrary` groups it unchanged, and `deriveBookMarks` (already journal-aware) supplies the bar or check mark by book id (FR-31). A found row never has a book id, so marks, menus and focus maps keyed by book id ignore it by construction.

**Decision table** for one book on device X after a synchronization. "Presence" is `match_listed_sources` for the current scope; "held" means local content `present`.

| # | Journal | Held on X | Presence | Card on X | Publication on X | Tap on X |
|---|---|---|---|---|---|---|
| 1 | live, no sources | yes | n/a | local | newly live: upload and verify before publish (FR-27) | opens |
| 2 | live, sources | yes | `listed` | local | no copy (exception A, FR-21) | opens |
| 3 | live, sources | yes | `absent`, not confirmed | local | fallback uploads and confirms (FR-24) | opens |
| 4 | live, sources | yes | `absent`, confirmed | local | nothing (NFR-03) | opens |
| 5 | live, sources | yes | `unknown` | local | nothing uploaded, nothing blocked (FR-25, OQ-09) | opens |
| 6 | live | no | `listed` (matched row) | cloud, row thumbnail | newly live: published without copy (exception B) | downloads the listed source |
| 7 | live | no | not listed | cloud, typographic cover | newly live: published without copy (exception B, FR-26) | object, else "can't be downloaded yet" |
| 8 | none | no | row `ready`, unmatched | found cloud card | n/a | downloads, creates the book with its source |
| 9 | none | no | row `pending` or `failed` | none, counted in "still to catalogue" | n/a | n/a |
| 10 | none | no | row `unsupported` | `Unsupported` label, file name if no title | n/a | explanation, no request |
| 11 | none | no | row deleted by a complete sweep | none (FR-29) | n/a | n/a |
| 12 | tombstoned | any | rows matching its last sources | none for journal-only and found cards (FR-11); a book present on this device is always shown (amended 2026-12-20) | unchanged | n/a |
| 13 | any | any | scope not current (disconnected, other folder or grant) | found cards hidden; journal cards stay (FR-30) | presence `unknown` for all | journal cards: offline explanation when sync is off |

**Bytes.** A tapped download moves at most 50 MiB once, provider to native, then base64 to the WebView as today; progress is received bytes over the declared length (or the listed size). The WebView verifies SHA-256, size and the §5.2 preflight, the guarded install re-verifies, native links the row only for the hash it computed. A fallback upload reads the local bytes, verifies them and writes the object create-only; it never writes, renames or deletes a user file (FR-35), since every write targets `minima-book-v1-<sha>.epub` through the existing content-addressed transport.

---

## 5. API / Contracts / Data Model

<!-- OWNER: sp-architect. -->

### 5.1 New or changed API endpoints

All commands: `require_trusted` first (`caller-authorization-rejected`), arguments camelCase on the wire, errors are the closed `SyncErrorCode` set as `{code, message}` with no path, provider text or credential (NFR-10). Gated commands run `approved_scope(kind, session, destination)` before any read and return the gate codes in their order (`stale-session`, `unapproved`, `destination-mismatch`, ...). Local commands take no session and make no request (NFR-01): their scope is `configured_scope(kind)`, the same SHA-256 as `approved_scope` over the stored active row's destination and grant, or none when no verified active row of that kind exists.

```
list_remote_shelf                                   (new, local)
Request:  { provider: "dropbox"|"webdav", after?: { path: string, revision: string } | null, limit?: 1..500 (default 500) }
Response: {
  scope: "current" | "not-current",        // not-current: rows [], unread 0, listingComplete false
  rows: ShelfRow[],                          // ordered by (path, revision); live rows only (never no-remote-copy)
  unread: number,                            // first page only (after absent), else 0: unlinked rows of status pending|failed with revision <> ''
  listingComplete: boolean,                  // discovery_state.listing_complete = 1 for the current scope
  next?: { path, revision }                  // present when more rows may follow
}
ShelfRow = { path, revision, size, status: "ready"|"unsupported"|"pending"|"failed",
             fingerprint?: sha256,           // linked rows (any live status)
             metadata?: RemoteBookMetadata,  // status ready only, as recorded by record_remote_metadata
             thumbnail: boolean }
           // pending and failed rows appear only when linked, so the shelf can dedupe them; unlinked ones are only counted
Bounds:   reply <= 4 MiB; a page stops early at the byte bound and sets next
Errors:   invalid-request (limit), invalid-remote-path (cursor path), storage-error

read_remote_thumbnail                               (new, local)
Request:  { provider, path, revision }
Response: { mime: "image/jpeg"|"image/png"|"image/webp", encoded: base64 } | null   // null: no thumbnail, row not live or scope not current
Errors:   invalid-remote-path, invalid-request (empty revision), storage-error

match_listed_sources                                (new, local)
Request:  { provider, books: { bookId: sha256, sources: { path, revision }[] (0..16) }[] (1..500) }
Response: { bookId, presence: "listed"|"absent"|"unknown", rows: { path, revision }[], objectConfirmed: boolean }[]   // input order
Rules:    listed   = a live row (status <> no-remote-copy, revision <> '') of the current scope has a source's revision and its
                     path (Dropbox: fold_case on both sides; WebDAV: exact), or a live row has fingerprint = bookId; rows = those rows
          absent   = not listed and listing_complete = 1 for the current scope
          unknown  = otherwise, and for every book when the scope is not current
          objectConfirmed = remote_object_confirmations has (provider, current scope, bookId)
Errors:   invalid-request (count, bad sha256, > 16 sources, duplicate bookId), invalid-remote-path, storage-error

record_remote_object                                (new, gated)
Request:  { kind, session, destination, bookId: sha256 }
Response: null                                      // idempotent upsert of (kind, approved scope, bookId, now)
Errors:   gate codes, invalid-request, storage-error
Caller:   only source-fallback.ts and PublicationTransfer after ensureRemote resolved for that id

download_remote_file                                (changed, additive)
Request:  { kind, session, destination, path, revision, maxBytes,
            purpose?: "open"|"extraction" (default "extraction"),
            transfer?: TransferId,                  // [A-Za-z0-9-]{8,64}; required when progress is given
            progress?: Channel<TransferProgress> }
Response: DownloadedFile { size, sha256, bytes(base64) }   // unchanged; the hash is attested on the row only after the last byte
Errors:   as today, plus
          contention  another open holds the slot, or an extraction meets any holder
          cancelled   cancel_remote_download(transfer), or an extraction pre-empted by an open
          invalid-request  malformed transfer id, or a transfer id already active

download_remote_object                              (new, gated)
Request:  { kind, session, destination, bookId: sha256, transfer: TransferId, progress?: Channel<TransferProgress> }
Response: { status: "downloaded", size, sha256, bytes } | { status: "missing" }   // missing: 404 / Dropbox not_found
Rules:    object name built natively (minima-book-v1-<bookId>.epub, the publicationObjectName rule); purpose open;
          <= 50 MiB; no listed row required or written; the WebView still verifies sha256 = bookId
Errors:   gate codes, offline, contention, cancelled, invalid-request, provider-request-failed

cancel_remote_download                              (new)
Request:  { transfer: TransferId }
Response: { status: "cancelling" | "not-running" }  // idempotent; not-running when the id is not the active transfer
Effect:   the active read future is dropped (HTTP body stream closed); its command rejects cancelled; the slot is free when
          that future has ended, within 2 s (NFR-06); no hash is attested, no row changes

cancel_remote_discovery                             (new)
Request:  {}
Response: { status: "cancelling" | "not-running" }
Effect:   the run stops before its next provider request, commits the page it is in with its cursor or walk,
          leaves listing_complete = 0 and rejects cancelled; the single-flight flag clears when the task ends

discover_remote_files                               (changed, behaviour only)
          sets listing_complete = 0 in the transaction that binds the scope at run start; sets it to 1 in the
          finish_listing transaction only when the report status is complete (Dropbox incremental to the end counts;
          partial, bound-reached, cancelled or any error never do). Report shape unchanged.
```

TypeScript contracts (exported symbols only):

```ts
// remote-library.ts (additions)
export type TransferId = string;
export interface TransferProgress { received: number; total: number | null }
export interface DownloadOptions { purpose: 'open' | 'extraction'; transfer?: TransferId; onProgress?: (p: TransferProgress) => void }
export type ObjectDownload = { status: 'downloaded'; file: DownloadedFile } | { status: 'missing' };
export interface ShelfRow { path: string; revision: string; size: number; status: 'ready' | 'unsupported' | 'pending' | 'failed';
  fingerprint?: string; metadata?: RemoteBookMetadata; thumbnail: boolean }
export interface ShelfPage { scope: 'current' | 'not-current'; rows: ShelfRow[]; unread: number; listingComplete: boolean; next?: RemoteFileKey }
export type SourcePresence = 'listed' | 'absent' | 'unknown';
export interface SourceMatch { bookId: string; presence: SourcePresence; rows: RemoteFileKey[]; objectConfirmed: boolean }
export interface RemoteLibraryPort {               // existing members kept; download gains options (default purpose 'extraction')
  download(file: RemoteFileKey, maxBytes: number, options?: DownloadOptions): Promise<RemoteReply<DownloadedFile>>;
  downloadObject(bookId: string, transfer: TransferId, onProgress?: (p: TransferProgress) => void): Promise<RemoteReply<ObjectDownload>>;
  cancelDownload(transfer: TransferId): Promise<RemoteReply<'cancelling' | 'not-running'>>;
  cancelDiscovery(): Promise<RemoteReply<'cancelling' | 'not-running'>>;
  recordObject(bookId: string): Promise<RemoteReply<null>>;
}
/** Local, sessionless reads; usable offline and in the library before any sync. */
export interface RemoteShelfPort {
  shelf(after?: RemoteFileKey): Promise<RemoteReply<ShelfPage>>;
  thumbnail(file: RemoteFileKey): Promise<RemoteReply<CoverImage | null>>;
  matchSources(books: { bookId: string; sources: RemoteFileKey[] }[]): Promise<RemoteReply<SourceMatch[]>>;
}
export function nativeRemoteShelf(provider: ProviderKind): RemoteShelfPort | undefined;   // undefined in the browser preview

// source-presence.ts
export interface PublicationPolicy {
  /** Called once per beforePublish and once per fallback; pages by 500; a failed native read yields 'unknown' for all. */
  classify(books: { bookId: string; sources: RemoteFileKey[] }[]): Promise<ReadonlyMap<string, SourceMatch>>;
  /** Book ids whose content is present on this device (from list_library). Rejects on storage failure. */
  held(): Promise<ReadonlySet<string>>;
  confirm(bookId: string): Promise<void>;
}

// publications.ts (changed)
constructor(local: LocalPublicationSource, remote: PublicationObjects, policy?: PublicationPolicy)  // absent: today's behaviour
// beforePublish, for each newly live id, in this order:
//   not held                      -> skip, count unreachable   (exception B, FR-26)
//   held, no sources              -> ensureRemote, confirm     (FR-27; a failure stops publication as today)
//   held, presence listed         -> skip, count sourceBacked  (exception A, FR-21)
//   held, presence unknown        -> skip, count deferred      (FR-25, OQ-09)
//   held, presence absent         -> ensureRemote, confirm
export interface PreparationOutcome { verifiedObjects: number; scope: 'new-references-only';
  sourceBacked?: number; unreachable?: number; deferred?: number }   // additive

// source-fallback.ts
export const MAX_FALLBACK_UPLOADS_PER_CYCLE = 50;
export interface FallbackReport { uploaded: number; failed: number; remaining: number;
  skipped?: 'listing-incomplete' | 'not-reconciled' | 'cancelled' }
export function runSourceFallback(ports: { journal(): Promise<Journal>; policy: PublicationPolicy;
  transfer: Pick<PublicationTransfer, 'ensureRemote'> }, listing: DiscoveryReport | null, control: CycleControl): Promise<FallbackReport>;
// candidates: live books with sources, held, presence 'absent', !objectConfirmed; sorted by id; first 50.
// One failed upload is counted and the next candidate continues; cancellation stops; the journal outcome is never changed.

// discovery-cycle.ts
export type DiscoveryStage =
  | { kind: 'listed'; report: DiscoveryReport; fallback: FallbackReport }
  | { kind: 'not-listed'; code: SyncErrorCode };         // offline, cancelled, contention, stale-session, ...
export type DiscoveringCycleResult = SyncCycle & { discovery: DiscoveryStage };
export function discoveringCycle(ports: { remote: Pick<RemoteLibraryPort, 'discover'>; coordinator: SyncCoordinator;
  fallback: Parameters<typeof runSourceFallback>[0] }): ForegroundCycle;

// catalogue-run.ts
export type CataloguePhase = { kind: 'idle' } | { kind: 'reading'; recorded: number; total: number };
export interface CatalogueSummary { queue: QueueSummary | null; unread: number }
export class CatalogueRun {
  constructor(ports: { library(session: ProviderSession): QueueLibrary; makeThumbnail: ExtractionPorts['makeThumbnail'];
    reloadShelf(): Promise<void> }, observe: (phase: CataloguePhase) => void);
  start(session: ProviderSession, report: DiscoveryReport): Promise<CatalogueSummary>;  // a second call while reading returns the same promise
  cancel(): Promise<void>;                                                           // aborts and awaits the queue
}

// sync-now.ts
export interface SyncNow { start(): Promise<void>; readonly busy: boolean; dispose(): Promise<void> }
export function syncNow(ports: { session: ForegroundSession; catalogue: CatalogueRun }): SyncNow;

// cloud-download.ts
export type CloudCardState =
  | { kind: 'not-on-device' } | { kind: 'downloading'; fraction: number | null } | { kind: 'failed' };
export type CloudNotice = 'download-cancelled' | 'another-downloading' | 'offline' | 'cannot-download-yet'
  | 'unsupported' | 'admission-busy' | { deferred: DeferredReason };
export interface CloudDownloadPorts {
  admit(signal: AbortSignal): Promise<{ session: ProviderSession; release(): Promise<void> } | 'sync-off' | 'admission-busy'>;
  remote(session: ProviderSession): Pick<RemoteLibraryPort, 'download' | 'downloadObject' | 'cancelDownload'>;
  // Amended 2026-12-20: `options` carries the transfer id and progress; without it there is no cancel.
  openDiscovered(session: ProviderSession, file: RemoteFileKey, flow: TransferFlowControl, expected: string | undefined, options: DownloadOptions): Promise<DiscoveredDownloadResult>;
  installObject(bookId: string, bytes: ArrayBuffer, flow: TransferFlowControl): Promise<SelectedTransferResult>;
  appendSource(change: Change, parents: string[]): Promise<'appended' | 'stale' | 'unchanged'>;
  canOpen(): boolean; openBook(bookId: string): void; reloadShelf(): Promise<void>; notify(notice: CloudNotice): void;
}
export class CloudDownloads {
  constructor(ports: CloudDownloadPorts);
  tap(entry: Extract<ShelfEntry, { origin: 'journal' | 'found' }>): void;   // starts, cancels, or notifies
  state(key: ShelfKey): CloudCardState;
  subscribe(listener: () => void): () => void;
  dispose(): Promise<void>;                                                  // cancels the active transfer, awaits settlement
}
// Resolver for a journal entry: each matched listed row in order through openDiscovered(expected = bookId); on
// remote-file-gone, revision-changed or verification-failed the next row; then downloadObject; 'missing' ->
// 'cannot-download-yet' and the card returns to not-on-device (not failed). A found entry: openDiscovered(row).
// An 'opened' change is appended with exactly its parents; 'stale' re-reviews and retries at most 3 times.

// discovered-download.ts (changed)
export type DiscoveredBookReview =
  | { kind: 'unknown' } | { kind: 'known'; value: BookValue; heads: string[]; install: SelectedBookTransferConfirmation | null }
  | { kind: 'removed' } | { kind: 'conflicted' } | { kind: 'capture-pending' };          // added
// results added: { kind: 'refused'; reason: 'removed' | 'conflicted' }, { kind: 'deferred'; reason: 'capture-pending' }
// ~ sources-full no longer yields source-refused: the book opens with change null (I8)
// downloadDiscovered(ports, file, expected?: string): a sha256 other than expected -> verification-failed before review

// persistent.ts (added)
appendBookSource(change: Extract<Change, { kind: 'book' }>, parents: string[]): Promise<'appended' | 'stale' | 'unchanged'>;
// one revision-checked native journal append (the existing direct-append path); 'stale' when the book's current
// heads are not exactly parents; never stages an outbox entry.

// shelf.ts
export type ShelfKey = string;   // sha256 for book entries; 'file:' + revision + ':' + path for found rows (cannot collide)
export type ShelfEntry =
  | { origin: 'local'; key: ShelfKey; bookId: string; book: LibraryBook; entry: LibraryEntry }
  | { origin: 'journal'; key: ShelfKey; bookId: string; book: LibraryBook; rows: RemoteFileKey[]; thumbnail?: RemoteFileKey }
  | { origin: 'found'; key: ShelfKey; file: RemoteFileKey & { size: number }; book: LibraryBook; fileName: string;
      unsupported: boolean; thumbnail?: RemoteFileKey };
export interface ShelfInput {
  local: LibraryEntry[];
  journal: { live: Map<string, BookValue>; conflicted: Set<string>; removed: Map<string, RemoteFileKey[]> };
  found: { scope: 'current' | 'not-current'; rows: ShelfRow[] };
  matches: SourceMatch[];
}
export function buildShelf(input: ShelfInput): ShelfEntry[];
// local wins over journal for one id; journal live books not local and not conflicted become journal entries
// (OQ-06); rows matched to any local, journal or removed book, and rows whose fingerprint is such a book, are absorbed;
// the rest of the current-scope rows with status ready or unsupported become found entries; removed books and rows
// matched to their last live sources never appear (FR-11); a found unsupported row without a title uses its file name.
```

UI contract (`BookCard.svelte`, additive prop):

```ts
availability?: { kind: 'on-device' } | { kind: 'not-on-device' } | { kind: 'downloading'; fraction: number | null }
             | { kind: 'failed' } | { kind: 'unsupported' };            // absent = on-device
// accessible name: "<title>, <author>, <state>[, <mark>]" with state from strings.ts:
// not on this device | downloading, 40% | download failed | unsupported ; mark: 40% read | finished
// cloud cards have rows = [] (no interim book menu, no Book actions button); tap and Enter call CloudDownloads.tap
```

### 5.2 Data model changes

```
Table: discovery_state                       (catalog schema v9; column added by migration code when absent)
+ listing_complete: INTEGER NULL CHECK(listing_complete IN (0,1))   -- NULL or 0: the last run of the bound scope is not known complete

Table: remote_object_confirmations           (added, catalog schema v9)
+ provider: TEXT NOT NULL
+ scope: TEXT NOT NULL CHECK(length(scope) = 64)        -- the discovery scope (kind, destination, grant)
+ book_id: TEXT NOT NULL CHECK(length(book_id) = 64)
+ confirmed_at: TEXT NOT NULL
  PRIMARY KEY (provider, scope, book_id)
  Device-local: no outbox trigger, not journalled, not synchronized. bind_scope deletes rows of other scopes.

Journal v2 (minima-journal-v2.json): format unchanged
~ merge rule: concurrent book heads whose values are equal (sources compared as sets) collapse into the deterministic
  merge operation instead of surfacing as a book conflict (FR-33). Not breaking: v2 readers already accept merge operations.

Wire and module contracts
~ download_remote_file: optional purpose, transfer, progress                     (additive)
~ PublicationTransfer constructor: optional policy; PreparationOutcome: optional counts   (additive)
~ ForegroundCycle.run result and ForegroundOutcome: optional discovery stage     (additive)
~ DiscoveredBookReview / DiscoveredDownloadResult: three review kinds added; sources-full -> opened   (breaking for tests only)
~ LibraryRefreshPorts.list: LibraryEntry[] -> ShelfEntry[]                       (breaking: App.svelte, LibraryGrid, SeriesFolder, tests)
~ QueueOptions: optional onRecorded; QueueSummary: deferred count; download contention no longer a run stop   (behaviour change)
- RemoteDiscovery::begin_download and download_in_flight                         (removed, replaced by remote_transfer)

Migration: forward-only, like v3 to v8 (applied migrations are never edited); additive, so an older binary ignores both
Backfill:  no. NULL listing_complete means unknown, so no fallback upload until one complete listing has run;
           no confirmations means each fallback object is uploaded or verified once
Downtime:  none
```

### 5.3 Events / Messages (if applicable)

```
Event: TransferProgress                       (Tauri 2 ipc::Channel passed to download_remote_file / download_remote_object)
Payload: { received: number, total: number | null }    // total: declared Content-Length, else the listed size, else null
Producer: remote_transfer.rs (sink called from the whole-read chunk loop in sync_http.rs)
Consumers: remote-library.ts -> cloud-download.ts -> BookCard ring or E-ink percentage

Ordering: per transfer, in send order; received never decreases; first message received = 0; then at most one per
          250 ms while bytes arrive (so at least one per second, NFR-05); a final message with received = total only
          after the last chunk. Messages of a cancelled or ended transfer are dropped by the consumer by transfer id.
Idempotency: not required; the consumer keeps max(received) per transfer and ignores other transfer ids.
```

Playwright mocks of `__TAURI_INTERNALS__` must provide `transformCallback` (the `Channel` constructor needs it) and answer the seven new commands; a green e2e run still says nothing about the native side.

### 5.4 Invariant exceptions, resolved assumptions and canon gaps

**Exceptions to "publish metadata only after required immutable EPUB objects are verified available"** (AGENTS.md, `docs/sync.md`, `publications.ts` module doc; owner decisions 1 and 2, 2026-12-20). Both are decided in `beforePublish` through the injected policy, never in a transport adapter, and both are named in the same commit:

- **A. The verified source file is the copy.** A newly live book is published without a minima object when the current scope's listing holds one of its journalled sources, or a row this device linked to it. Verification is the native SHA-256 attested at download and checked at link time (`link_remote_file`). It lasts only while the source is listed: the fallback stage uploads the copy once a complete listing shows every source absent (replaces LIB-012 "does not upload again").
- **B. No copy is reachable from this device.** A newly live book whose content this device does not hold is published without its object (FR-26), so a folder change or a deleted remote journal never blocks highlights and progress. Other devices then show "can't be downloaded yet" until a holding device synchronizes. This also covers imported books without sources.
- Deferral, not an exception: a held, source-backed book with presence `unknown` is neither uploaded nor blocking (OQ-09).

**Resolved assumptions** (no §8 change; for sp-qa and the plan):

1. `MAX_FALLBACK_UPLOADS_PER_CYCLE = 50` (assumed bound, AGENTS.md "bound queues"); the rest goes next cycle and is counted in the content outcome. Owner may change it. Amended 2026-12-20: the bound is one allowance of 50 per synchronization, shared by publication and fallback (`MAX_SOURCE_COPIES_PER_SYNC` in `publications.ts`).
2. FR-21 "this run's listing": the presence state of the current scope after this run's discovery attempt. If this run's listing failed, rows still live from the last listing of the same scope count as `listed` for exception A; `absent` additionally needs `listing_complete = 1` and this run's report `complete` (two gates).
3. A cloud download holds a foreground admission ticket for its whole transfer and install, like the catalog section's lifecycle actions (`readCancellablePublication`), so it never overlaps a sync run's journal phase; it does not need one against the catalogue run, which runs after finalization on the same provider session.
4. FR-22 is met by keeping today's eviction gate (verified minima copy evidence only); a listed source does not enable eviction (OQ-04).
5. Found rows are matched to books natively only (case folding stays in Rust); the WebView never compares paths.
6. Removed books are matched by the sources of the live values their tombstones superseded, since a tombstone has no value.
7. A rewritten file is a new revision row, so it never matches the old book's source: second card (FR-28), and the old book's presence becomes `absent` after a complete listing (fallback upload on a holder).
8. The listing runs before capture: a capture deferral still leaves the listing and the catalogue run useful; the fallback runs only after a reconciled publish.
9. A source added to the journal by another device after this device listed can read as `absent` for one cycle; the only effect is one create-only upload of an object that may exist (idempotent).
10. Spec canon (`docs/canon/spec/`) does not exist, so §6.2 records claims, not deltas.

**Documents to update in the same pull request:** AGENTS.md (the invariant line: name exceptions A and B; the "all discovery code is unwired" status), CLAUDE.md (the "unwired, no caller yet" line and the composition order), `docs/sync.md` (cycle order, exceptions, fallback, transfer slot), `docs/architecture.md` (new modules), `DEVELOPMENT.md` (58 commands, status), the header comments "nothing calls this yet" in `remote-library.ts`, `discovered-download.ts`, `native-coordinator.ts`, `remote_discovery_commands.rs`, `remote_read_commands.rs`, and a note on LIB-012 in `sp-20261218-library-export-settings-spec.md` §3.5. Run `npm run test:tooling` after the docs.

**Canon gaps** (bible §6.6, §6.7, §10; also OQ-01, OQ-02): placement and copy of the "still to catalogue" line; the reading-phase sentence in the sync panel; the listing-incomplete and listing-failed sentences; `This book can’t be downloaded yet. Synchronize on a device that has it.`; `This book can’t be opened. It’s protected or damaged.`; `Another book is downloading. Try again when it finishes.`; the size of the E-ink percentage inside the 28 px disc; the ring with an unknown total; the empty state when only unread files exist.

---

## 6. Edge Cases, Spec Impact & Help Impact

<!-- OWNER: sp-architect for all three subsections (§6.1, §6.2, §6.3).
     sp-qa MUST cover §6.1 with tests in §7.1/§7.2 but MUST NOT modify §6.2 or §6.3.
     §6.2 is conditional — see spec-impact-trigger.md for inclusion rules.
     §6.3 is conditional — see help-impact-trigger.md for inclusion rules. -->

### 6.1 Edge Cases

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | Empty: browser preview, or no provider connected | Shelf = local books only; `nativeRemoteShelf` is undefined or answers `not-current`; no "still to catalogue" line; zero remote commands (NFR-01). |
| EC-02 | Empty: connected, folder empty, nothing journalled | Bible §6.6 empty state unchanged; listing `complete`; no line, no gap. |
| EC-03 | Empty shelf, only unread found files | The empty state stays and the "still to catalogue" line sits under it. <!-- CANON GAP: empty state combined with the still-to-read line --> |
| EC-04 | Error: listing fails (offline, provider error, gate refusal) | Stage `not-listed`; journal outcome as if no listing existed; no fallback, no catalogue run; one sentence in the sync panel to synchronize again (FR-04); shelf keeps its rows. |
| EC-05 | Error: listing `bound-reached` | `library-too-large` Banner (bible §6.7); found books already recorded stay; no fallback upload while the bound is reached (OQ-09); the catalogue run still reads the 200 next files. |
| EC-06 | Error: `list_remote_shelf` or `match_listed_sources` fails or does not decode | Shelf keeps its last good found part and its last good matches; no notice (advisory read); the next refresh retries. |
| EC-07 | Error: thumbnail missing or unreadable | Typographic cover (bible §6.6); no error. |
| EC-08 | Error: network drops during a tapped download | Card state `failed` (cloud disc with `!` in `chrome.danger`, name `download failed`); nothing installed; slot released; next tap retries (FR-18). |
| EC-09 | Error: a listed source returns bytes whose SHA-256 is not the journal book's id | That row is skipped as `verification-failed` and the next candidate is tried; never installed as another book. |
| EC-10 | Error: no listed source and the object is `missing` | Toast `This book can’t be downloaded yet…`; card back to the plain cloud disc, not `failed` (FR-15, FR-26). |
| EC-11 | Error: a found file fails the full preflight (protected or malformed) at download | Nothing installed; the row is recorded `unsupported` through `record_remote_metadata`; card shows the `Unsupported` label; Toast with the protected-or-damaged explanation (FR-12). |
| EC-12 | Error: install deferred (reader open on that book, capture pending, contention) | Existing deferral sentence as a Toast; card back to the cloud disc; bytes discarded; nothing linked or journalled. |
| EC-13 | Error: link fails after install (`installed-unlinked`) | Book is local and opens; no source appended; publication then treats it by the decision table (row 1 or 2), so at worst a copy is uploaded. |
| EC-14 | Error: `appendBookSource` stale three times | Book stays local; source unrecorded; the next publication finds the linked row (presence `listed` through its fingerprint) or uploads (no sources): never a missing book. |
| EC-15 | Error: book already has 16 sources | Opens with no new source (I8); presence still `listed` through the linked row. |
| EC-16 | Error: fallback upload fails for one book | Counted in `failed`; other candidates continue; journal outcome unchanged; retried next cycle (no confirmation written). |
| EC-17 | Error: recorded `metadata_json` no longer decodes | The page decode fails as a broken boundary (`provider-request-failed`), EC-06 applies; native validated it on write, so this is a defect, covered by a Rust test. |
| EC-18 | Concurrency: tap while titles are being read and an extraction full download holds the slot | `open` pre-empts: native cancels the extraction transfer and admits the open within 2 s; the queue defers that file (still pending, still counted) and continues; the run does not fail (FR-20). |
| EC-19 | Concurrency: tap a second cloud card while one downloads | Toast `Another book is downloading…`; the first continues; no request. |
| EC-20 | Concurrency: tap during the journal phase of a sync run | Admission `contention`: the existing lifecycle contention sentence as a Toast; nothing starts. <!-- CANON GAP: no bible string for an admission refusal on a cover tap --> |
| EC-21 | Concurrency: "Synchronize now" while a tapped download holds admission | The sync run is refused as busy with today's contention reason; the download continues. |
| EC-22 | Concurrency: second "Synchronize now" during the catalogue run | `sync-now` returns the running promise: no second run, no second listing (FR-03). |
| EC-23 | Concurrency: cancel tapped as the last bytes arrive | Either the command already resolved (cancel answers `not-running`; the flow generation is stale, so the bytes are discarded before install), or it rejects `cancelled`; never a partial book or a held slot (FR-17). |
| EC-24 | Concurrency: disconnect, reauthorize or folder change during a download or the catalogue run | `dispose` cancels the transfer and aborts the queue before native state changes; later replies fail `stale-session`; found-only cards disappear at once (scope `not-current`) and journal cards stay (FR-30). |
| EC-25 | Concurrency: devices A and B link the same source to the same book before either syncs | One book, one source, no conflict: identical heads collapse (FR-33). Different sources: union merge, no conflict. |
| EC-26 | Concurrency: same bytes imported on A and found on B | B's found card opens and joins A's book (review `known`, AC-20); until then two cards exist on a device holding both (accepted, Gate 1). |
| EC-27 | Concurrency: a book tombstoned on another device while this device downloads it | Review answers `removed`; nothing installed; card disappears at the next shelf build (FR-11). |
| EC-28 | Disappearance: source deleted, moved, renamed or rewritten, holder syncs with a complete listing | Presence `absent`; fallback uploads, verifies and confirms the copy; the book, highlights and progress stay; a rewrite adds a second card (FR-24, FR-28). |
| EC-29 | Disappearance: partial, bound-reached, cancelled or failed listing, or a single read 404 followed by an incomplete listing | Presence `unknown` (`listing_complete` is 0 from run start); no fallback upload; no card removed (FR-25). |
| EC-30 | Disappearance: never-downloaded found file deleted, complete listing | Native sweep deletes the unlinked row; the card is gone (FR-29); with a partial listing it stays. |
| EC-31 | Disappearance: a reauthorization (new grant, same folder) | New scope: rows retired and confirmations dropped; presence `unknown` until the next complete listing; no upload in the meantime (C1). |
| EC-32 | Folder change with held source-backed books | First complete listing of the new folder: their sources are absent there, so each held one is uploaded once, at most 50 per cycle (OQ-03); unheld ones show "can't be downloaded yet". |
| EC-33 | Weak-ETag WebDAV file | Row `unsupported` with empty revision: `Unsupported` label with its file name; never counted in "still to catalogue"; no read is attempted (OQ-08). |
| EC-34 | Total size unknown during a download | Ring drawn with its track only, and the E-ink disc shows no number, until the final message; never a moving or indeterminate animation (NFR-09). <!-- CANON GAP: determinate ring without a known total --> |
| EC-35 | Reader opened, or a dialog raised, while a download runs | The book is installed and becomes a local card; it does not open (FR-14). |
| EC-36 | App closed during a download | The native future is dropped with the process; nothing attested or installed; on restart the card is a plain cloud disc (OQ-07). |
| EC-37 | Restart offline with journal and found cards | Shelf rebuilt from SQLite only; same cards; covers from local thumbnails; zero provider requests (FR-09, NFR-01). |
| EC-38 | Capture pending during a shelf refresh | The journal part of the last good shelf is kept; found part refreshed (FR-09). Amended 2026-12-20: additions are held back but removals are not, so tombstones of the stored journal apply. If the first journal read after a removal fails, the card can show until the next good read (accepted). |
| EC-39 | Book-level conflict on a book with no local bytes | No shelf card; the catalog section shows the conflict (OQ-06). |
| EC-40 | Found file whose metadata title is empty but readable | Card titled by the file name (without extension), grouped under unknown author or year (bible §6.6). |

### 6.2 Spec Impact (conditional)

The trigger fires: this plan changes user-visible behaviour (one shelf with cloud marks, download states, the "still to catalogue" line), a declared rule (LIB-012 "does not upload again"), a public contract (seven new native commands) and a protocol invariant (two named exceptions). No delta can be written: `docs/canon/spec/` does not exist, so there is no slice to anchor to and no verbatim `old:` text (spec-impact-trigger §5.2). Validator: NOT VALIDATED.

Claims to capture when the spec canon is bootstrapped (OQ-15):

1. Library: one shelf lists books on this device, books known from other devices and books found in the sync folder; the last two carry the cloud disc; a found file appears only once its title has been read; "N books still to catalogue" counts unread found files.
2. Library: tapping a book not on this device downloads it (listed source file first, then the minima copy), with determinate progress, cancel by tapping again, and opens it.
3. Synchronization: "Synchronize now" also lists the sync folder and subfolders and reads at most 200 titles and covers per run, after the journal is published; nothing else lists or reads.
4. Synchronization: a book whose file the user placed in the folder gets no minima copy while that file is listed; when a complete listing no longer shows it, the next synchronization on a device holding the book uploads that copy (replaces LIB-012 "not uploaded again").
5. Synchronization: a book this device does not hold never blocks publication of highlights and progress; other devices say it cannot be downloaded yet.
6. Limits: 200 metadata reads per synchronization; one download at a time; at most 50 fallback uploads per synchronization.

### 6.3 Help Impact (conditional)

Omitted: no user-facing help, onboarding, FAQ or tutorial page exists (`docs/help/` is absent and AGENTS.md declares no `help-root`), so no documented page goes stale.

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

<!-- OWNER: sp-qa. Which units need new tests? What behaviour must be covered? -->

Tags: [FR-nn], [EC-nn], [NFR-nn] name what a test proves; [REG] marks a regression test for a latent defect found by the assessment, written failing first. Rust tests run under `cargo test --lib`, TypeScript under Vitest (no DOM). Playwright never runs Rust. All use injected fakes, fake clocks and fixtures: no sleeps, live provider or real credential.

**Rust**

- [ ] `remote_shelf` page — rows ordered by (path, revision); only live rows of the configured scope; `pending`/`failed` rows only when linked; `unread` on the first page only, counting unlinked `pending` and `failed` rows with a non-empty revision, not `ready`, `unsupported`, linked or empty-revision ones [FR-05, FR-06, EC-03, EC-33] [REG: failed rows are retried but not counted]
- [ ] `remote_shelf` scope — no active provider, another provider, folder or grant gives `not-current`, rows `[]`, unread 0, `listingComplete` false; `configured_scope` equals `approved_scope` for the same stored row, per provider, with no keyring or network access [FR-30, EC-01, EC-24, EC-31]
- [ ] `remote_shelf` paging and bounds — 1,201 rows page without gap or repeat; a page stops before 4 MiB and sets `next`; limit 0 or 501 is `invalid-request`; a bad cursor path is `invalid-remote-path`; a path holding quotes and `%` round-trips as data; a `metadata_json` that no longer decodes is an error, never a partial row [EC-17]
- [ ] `remote_shelf` thumbnail — returns mime and bytes for a live current row; `null` for no thumbnail, a retired row or another scope; empty revision is `invalid-request` [EC-07]
- [ ] `remote_shelf` presence — `listed` by path and revision (Dropbox case-folded, WebDAV exact) and by linked fingerprint; a changed revision or a moved path is not listed; `absent` only with `listing_complete = 1`; NULL or 0 gives `unknown`; a `no-remote-copy` row left by a rebind, a single 404 or a partial page never yields `absent` by itself [FR-24, FR-25, FR-28, EC-28, EC-29] [REG]
- [ ] `remote_shelf` match bounds — 0 or 501 books, a bad sha256, 17 sources or a duplicate id is rejected; reply keeps input order; an unsafe source path is `invalid-remote-path`
- [ ] `remote_object_confirmations` — upsert is idempotent; `objectConfirmed` only for the same provider and scope; `bind_scope` deletes other scopes; an upsert writes no outbox row [NFR-03, EC-31]
- [ ] `catalog_schema` v9 — migrates a populated v8 database keeping every row; running twice is a no-op; `listing_complete` rejects 2; a failed step leaves version 8
- [ ] `remote_files_store` completeness — 0 from the transaction that binds the scope at run start; 1 only in `finish_listing` of a complete run (Dropbox incremental to the end included); partial, bound-reached, cancelled and error leave 0; a complete sweep deletes an unlinked deleted row and keeps it after a partial one [FR-25, FR-29, EC-05, EC-29, EC-30]
- [ ] `remote_discovery` cancel and bounds — cancel stops before the next request, commits the current page with its cursor or walk, rejects `cancelled` and frees single flight; depth 16, 50,000 entries and 10,000 EPUBs report `bound-reached` [NFR-04, EC-05]
- [ ] `remote_transfer` admission — one holder; second open is `contention`; extraction meeting any holder is `contention`; open pre-empts extraction (which rejects `cancelled`) and is admitted within 2 s on a fake clock; malformed id (7 or 65 chars, `/`) and an already active id are `invalid-request` [FR-20, EC-18, EC-19]
- [ ] `remote_transfer` cancel — active id answers `cancelling`, the read future is dropped and the slot is free when it ends; unknown or finished id answers `not-running`, also when repeated; a new transfer starts afterwards; no hash is attested and no row changes [FR-17, NFR-06, EC-23, EC-36] [REG: today the permit stays held after a UI cancel]
- [ ] `remote_transfer` progress — first message `received = 0`; at most one per 250 ms and at least one per second while chunks arrive (fake clock); monotonic; `received = total` only after the last chunk; `total` is Content-Length, else listed size, else null; a short body never reports completion [FR-16, NFR-05, EC-34]
- [ ] `download_remote_object` — name is built natively from a validated 64-hex id (traversal, uppercase or other length is `invalid-request`); 404 and Dropbox `not_found` give `missing`; other statuses give `provider-request-failed`; over 50 MiB is refused mid-stream; no row is written [FR-15, EC-10]
- [ ] `remote_metadata` — a `ready` row can be recorded `unsupported` after a failed full preflight, dropping its thumbnail; a stale scope is not recordable [FR-12, EC-11]
- [ ] `sync_http` — `discovery_scope` extraction keeps the hashes existing databases hold (fixed vectors); the received-bytes sink leaves size limits, redirect refusal and HTTPS-only unchanged
- [ ] new command errors and caller gate — untrusted caller is `caller-authorization-rejected` for all seven; serialized errors carry only `{code, message}` with no path, provider body or credential [NFR-10]
- [ ] journal wire fixture — a TypeScript-encoded v2 journal with non-empty `sources` and a merge of two identical heads decodes natively and re-encodes unchanged [FR-33] [REG: no such fixture]

**TypeScript**

- [ ] `journal` identical heads — two concurrent book heads with equal values, sources in different order, merge into one deterministic operation on both devices (same id, either input order, idempotent on re-merge); different sources union; a differing title still conflicts; a tombstone against a source append keeps today's outcome [FR-33, EC-25] [REG: OQ-17]
- [ ] `source-presence` — 501 books make two native calls; a failed or malformed reply yields `unknown` for all; `held` is exactly content `present` and rejects on storage failure [EC-06]
- [ ] `publications` policy — one case per `beforePublish` branch: not held (skipped, `unreachable`), held without sources (uploaded; failure stops publication), `listed` (`sourceBacked`), `unknown` (`deferred`), `absent` (uploaded, confirmed only after verification); without a policy, behaviour is unchanged [FR-21, FR-26, FR-27, EC-32] [REG: a source-only unheld book blocks the journal today]
- [ ] `source-fallback` — candidates only live, sourced, held, `absent`, unconfirmed; sorted by id; 51 candidates upload 50 and report `remaining` 1; one failure is counted and the next continues with no confirmation; incomplete listing or unreconciled publish skips; cancel stops; the journal outcome never changes [FR-24, FR-25, NFR-03, EC-16]
- [ ] `discovery-cycle` — order is discover, coordinator, fallback; each listing error code becomes `not-listed` with the journal run still executed and no fallback; a coordinator failure still fails the cycle [FR-04, EC-04]
- [ ] `catalogue-run` — starts only after a `listed` stage and finalization; a second start returns the same promise; `cancel` aborts and awaits; shelf reloads per recorded file; read or reload failure ends `idle` and leaves the sync result [FR-03, FR-04, EC-22, EC-24]
- [ ] `sync-now` — a second tap during the run or the reading returns the running work (one listing); busy admission starts no catalogue run; `dispose` aborts both and ignores late replies [FR-03, EC-21, EC-22]
- [ ] `remote-extraction-queue` — 250 files read 200; `contention` and pre-emption defer that file (pending, counted, not a failure) and the run continues; signal abort still stops; `onRecorded` fires once per record [FR-02, FR-20, NFR-04, EC-18] [REG: contention stops the whole run today]
- [ ] `remote-library` decoders — valid and malformed replies for shelf, thumbnail, match, record, object download, both cancels and progress; wrong types, extra presence or status values and oversize arrays are rejected; `nativeRemoteShelf` is undefined in the preview [EC-01]
- [ ] `cloud-download` state machine — second tap on the active card cancels and notifies `download-cancelled`; another card notifies `another-downloading` with no request; fraction keeps the maximum, ignores other transfer ids and is null without total; `dispose` cancels and settles [FR-16, FR-17, FR-20, EC-19, EC-34]
- [ ] `cloud-download` resolver — listed rows in order; `remote-file-gone`, `revision-changed` and `verification-failed` move on; then the object; `missing` notifies `cannot-download-yet` without `failed`; a network error gives `failed` and does not fall through silently to success; a retry succeeds [FR-15, FR-18, EC-08, EC-09, EC-10]
- [ ] `cloud-download` outcomes — sync off or offline: `offline`, zero requests; admission busy: notice, nothing starts; bytes arriving after cancel are discarded before install; `canOpen` false installs without opening; deferred install links and journals nothing; lease and ticket released on every path (success, failure, cancel, throw) [FR-14, FR-17, FR-19, EC-12, EC-20, EC-23, EC-35]
- [ ] `journal-review` — answers `unknown`, `known` (with heads), `removed`, `conflicted`, `capture-pending` from a journal fixture [FR-11, EC-27]
- [ ] `discovered-download` — an unexpected sha256 fails before review; a preflight failure installs nothing and records `unsupported`; `removed`, `conflicted`, `capture-pending` write nothing; link failure gives `installed-unlinked` and no append; 16 sources opens with `change` null [FR-13, EC-09, EC-11, EC-13, EC-15, EC-27] [REG: `sources-full` refused the open]
- [ ] `persistent.appendBookSource` — appends with exactly the given parents; `stale` on other heads; `unchanged` when present; a revision CAS loss writes nothing; three stale replies leave the book local; no outbox row [FR-32, EC-14]
- [ ] `shelf.buildShelf` — every row of the §4.3 decision table; local wins; absorption by rows, fingerprint and removed sources; imported-plus-folder shows two entries; conflicted unheld book has none; unread rows none; unsupported and empty-title rows use the file name; found keys never equal a sha256 [FR-05, FR-07, FR-10, FR-11, FR-12, FR-29, EC-26, EC-39, EC-40]
- [ ] `shelf-loader` — capture pending keeps the last journal part; a failed or undecodable shelf or match read keeps the last found part and matches; local data still refreshes; no provider port is reachable from it [FR-09, NFR-01, EC-02, EC-06, EC-37, EC-38]
- [ ] `library-entry`, `library-view`, `reading-marks` — a journal `BookValue` keeps series, position, year and language; grouping, sorting and folders mix origins; marks prefer this device's progress, else the latest [FR-08, FR-31]
- [ ] `foreground-status` — separate listing and reading rows; `not-listed` leaves the three sync outcomes as without a listing; bound and offline sentences carry their action and no path [FR-04, NFR-10]
- [ ] `catalog-availability`, `content-lifecycle` — no download offered for a shelf book; no verify or missing-copy result for a source-backed one; eviction still requires verified copy evidence when the source is listed [FR-22, FR-23]
- [ ] `strings` — every new key exists in both languages; counts 1 and 3 give singular and plural [FR-34, NFR-11]

### 7.2 Integration tests

<!-- OWNER: sp-qa. -->

- [ ] `discovery-cycle` + `SyncCoordinator` + `publications`, two devices over one fake folder — B opens a found file and publishes: no object is written; A downloads it from the source path; A and B converge with one book and one source [FR-21, FR-32, FR-33, EC-25, EC-26]
- [ ] same composition, disappearance — delete, move, rename and rewrite, one case each: a holder with a complete listing uploads once, confirms, and B downloads the object; the next unchanged sync does 0 whole-object transfers; a rewrite adds a second file without removing the book [FR-24, FR-28, NFR-03, EC-28]
- [ ] same composition, incomplete listing — partial, bound-reached, cancelled, error, and read-404-then-partial: no upload, no removal, highlights and progress still publish [FR-25, EC-05, EC-29]
- [ ] same composition, folder and grant change — unheld sourced books do not block publication; after a complete listing each held one uploads once, 50 then the rest next cycle; reauthorization uploads nothing before that listing [FR-26, EC-31, EC-32]
- [ ] same composition, recording fake transport — every write, move or delete request names only journal files or `minima-book-v1-<sha>.epub`, creation is create-only, an existing object is verified and not overwritten [FR-35, NFR-10]
- [ ] `foreground-session` + `sync-now` + `catalogue-run` — journal published before the first metadata read; listing failure, reading failure and admission refusal each leave the sync outcome; disconnect during listing, fallback and reading ends without error and nothing later is recorded [FR-03, FR-04, EC-04, EC-21, EC-24]
- [ ] `native-coordinator` composition — discovery, policy, fallback and library share one session; foreground cancel also calls `cancel_remote_discovery`; construction, app start and library browsing make 0 provider requests [FR-01, NFR-01]
- [ ] `discover_remote_files` + `cancel_remote_discovery` (Rust, fake transport) — nested folders list; success reply shape as §5.1; offline, gate refusal and cancel return their codes, `listing_complete` 0 [FR-01, FR-25, EC-04]
- [ ] `list_remote_shelf`, `read_remote_thumbnail`, `match_listed_sources` (Rust, temp database) — after discover and `record_remote_metadata`, a reopened database returns the metadata, thumbnail and presence with the §5.1 shape and no session; a corrupt or busy database returns `storage-error` [FR-09, EC-37] [REG: recorded metadata has no read path]
- [ ] `record_remote_object` — success is idempotent and read back by match; each gate refusal (`stale-session`, `unapproved`, `destination-mismatch`) writes nothing [NFR-03]
- [ ] `download_remote_file` (fake transport) — optional arguments absent behaves as before; progress and hash on success; offline, mid-body drop, revision change, file gone, timeout, contention and cancel return their codes, free the slot and attest nothing; extraction over range-ignoring server is at most 50 MiB with 0 bytes kept and ranged reads at most 8 MiB per file [FR-02, FR-17, FR-18, NFR-02, EC-08]
- [ ] `download_remote_object` + `cancel_remote_download` (fake transport) — `downloaded` and `missing` shapes; error, timeout and cancel; cancel of an unknown id is `not-running`; malformed id is `invalid-request` [FR-15, FR-17]
- [ ] `cloud-download` + `discovered-download` + lifecycle lease — tap to installed, linked and appended; SHA-256, size or preflight mismatch installs nothing; a tap during extraction pre-empts it; an open reader on that book defers [FR-13, FR-20, FR-32, EC-09, EC-12, EC-18]
- [ ] native install and link (Rust) — downloading a journalled book keeps highlights, notes, progress and finished state and stages no outbox entry besides the appended link; a book tombstoned meanwhile is not installed [FR-32, EC-27]
- [ ] `shelf-loader` + `buildShelf` performance — 2,000 mixed books, 30 runs on Linux, p95 under 500 ms including the native reads timed separately in an ignored Rust test on a seeded database (sum reported); no content BLOB query [NFR-07]
- [ ] command registration — `lib.rs` count asserts (58), `build.rs`, capability, permission files and `scripts/native-config.test.mjs` cover the seven commands; `npm run test:tooling` passes after the docs edits
- [ ] Playwright mocked Tauri, Chromium and WebKit (`e2e/library-grid.spec.ts`, `foreground-sync.spec.ts`, `catalog-conflict.spec.ts`, `library-marks.spec.ts`, `accessibility.spec.ts`) — mocks provide `transformCallback` and the seven commands, and fail on any unmocked command; covers states in Paper, Night and E-ink, keyboard cancel, state in the accessible name, target at least 48 x 48 px, computed contrast at least 3:1 for disc edge and icon, no animation in E-ink and reduced motion, cancel to cloud card within 200 ms, 360 px in English and Italian, zero provider commands on start, browse and offline restart [FR-07, FR-16, FR-19, NFR-01, NFR-06, NFR-08, NFR-09, NFR-11]

### 7.3 Acceptance tests

<!-- OWNER: sp-pm (initial draft), sp-qa (enrichment).
     Map each FR to at least one acceptance test.
     "Existing tests affected" lists tests that must break or be updated
     because the FR changes existing behaviour. Leave blank for net-new behaviour.

     UI-visible FRs: every FR that produces, modifies, or controls a user-visible
     surface (component, screen, state, motion, layout, copy that appears on
     screen) MUST have at least one acceptance test row whose Then clause asserts
     compliance with ${docs-root}/canon/ui-design-bible.md — e.g. "Then the empty
     state renders the EmptyState component in its `idle` variant per canon
     §components.EmptyState". Use canon vocabulary (component names, state IDs,
     token IDs) rather than generic prose. sp-qa enforces this in its
     UI-compliance coverage step. If the canon file is absent, sp-qa surfaces
     the canon-absent notice instead and tests fall back to feature-intrinsic
     assertions. -->

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | A connected folder with EPUBs three levels deep | The user chooses `Synchronize now` | Every EPUB is listed | `foreground-session.test.ts`; Playwright Tauri mocks |
| FR-01 | The same folder, app just started | The user browses the library without synchronizing | No provider request is made |  |
| FR-02 | 250 unread EPUBs on a range-capable fake server | One synchronization | 200 are read with ≤ 8 MiB each and no book bytes stored; the next synchronization reads the other 50 | `remote-extraction-queue.test.ts` |
| FR-02 | A server that answers a range request with the whole body | Synchronization | Metadata appears through a transient download and no bytes are kept |  |
| FR-03 | New highlights and 200 unread files | `Synchronize now`, then a second tap during reading | The journal is published before the first read; the status names the reading phase as text (bible §7: no spinner) in a polite live region; no second run starts | `foreground-session.test.ts`, `foreground-status.test.ts` |
| FR-03 | Titles are being read | Sync is disconnected or the folder changes | Reading stops, the phase ends without an error, and the already published result stays | `foreground-session.test.ts` |
| FR-04 | Journal publication succeeds | Listing then fails | Highlights and progress show synced; a separate sentence in the sync panel says the folder could not be listed and to synchronize again | `foreground-status.test.ts` |
| FR-04 | A folder over a listing bound | Synchronization | The `library-too-large` notice appears as a bible §6.7 Banner; books already found stay |  |
| FR-05 | One file read and one not yet read | The shelf is shown | Only the read one has a card |  |
| FR-05 | A file whose read failed for lack of network | The shelf is shown, then again after a successful synchronization | No card first; the card appears after the successful read |  |
| FR-06 | 3 unread files, one of them failed | The library is shown | One muted 12 px line in chrome tokens under the grid heading reads `3 books still to catalogue` (`1 book still to catalogue` for one) | `e2e/library-grid.spec.ts` |
| FR-06 | All files read | The library is shown | No such line and no empty gap |  |
| FR-07 | Device A added a book; B synchronized and has not downloaded it | B shows the library | The book is on the shelf; accessible name ends `not on this device`. Cloud disc per bible §6.6: 28 px `page.card` disc, 1 px `page.rule` edge, 16 px cloud in `page.ink-muted`, bottom trailing corner (E-ink: white disc, black edge and icon). | `catalog-availability.test.ts`, `e2e/library-grid.spec.ts` |
| FR-07 | A local book | The shelf is shown | It has no cloud disc |  |
| FR-08 | Two local books and one cloud book of one series, grouped by author | The shelf is shown | One series folder card per bible §6.6 with `3 books`; inside, the cloud book is in series order with its disc; the folder card has no disc | `library-view.test.ts` |
| FR-08 | A journal-only book with a publication year and no cover | Grouping by publication year | It sits under its year with a typographic cover (bible §6.6) and the cloud disc |  |
| FR-09 | Cloud books on the shelf | Restart offline | The same cards are shown, with no provider request | `e2e/library-grid.spec.ts` |
| FR-09 | A highlight awaiting capture | The library refreshes | Cloud cards do not disappear | `library-refresh.test.ts` |
| FR-10 | A journalled book and a listed file matching its recorded source | The shelf is shown | One card |  |
| FR-10 | A book imported here and the same bytes in the folder | Before and after tapping the cloud card | Two cards before; one local card after, with highlights kept | `unknown-book.test.ts` |
| FR-11 | A removed book whose file is still in the folder | Synchronization | No card, and the file is untouched |  |
| FR-11 | A removed book known from the journal | The shelf is shown | No card |  |
| FR-12 | A DRM-protected EPUB in the folder | Synchronization | A card shows the `Unsupported` label per bible §6.6 and no cloud disc |  |
| FR-12 | That card | Tap | `This book can’t be opened. It’s protected or damaged.` appears as a bible §6.7 Toast; no download starts |  |
| FR-13 | A cloud book, online | Tap | It downloads, passes size, SHA-256 and preflight, opens at the synchronized position, and has no disc on return | `discovered-download.test.ts` |
| FR-13 | Downloaded bytes whose SHA-256 differs from the book identity, or that fail preflight | Verification | Nothing is installed; the card shows the failed state | `discovered-download.test.ts` |
| FR-14 | A download in progress | The user stays in the library or its series folder | The book opens when ready |  |
| FR-14 | A download in progress | The user opens another book before it ends | The reading view is not interrupted; the downloaded book is local on return |  |
| FR-15 | A listed source and a minima copy | Tap | The source file is read | `discovered-download.test.ts`, `catalog-availability.test.ts` |
| FR-15 | The source changed since listing and a minima copy exists | Tap | The copy is downloaded |  |
| FR-15 | No listed source and no copy | Tap | `This book can’t be downloaded yet. Synchronize on a device that has it.` (bible §6.7 Toast); the card keeps the cloud disc |  |
| FR-16 | Paper or Night, a slow fake transfer at 40% | Downloading | A 2 px `page.accent` determinate ring around the cloud disc shows 40%; the accessible name says `downloading, 40%` | `e2e/library-grid.spec.ts` |
| FR-16 | E-ink, same transfer | Downloading | A black-on-white percentage replaces the ring per bible §6.6 and §8; no animation |  |
| FR-17 | A download at 40% | Tap the card, or activate it by keyboard | Toast `Download cancelled` (bible §6.7, `role="status"`); card shows the plain cloud disc; no bytes installed; another cloud book can start at once | `discovered-download.test.ts`, Rust `remote_read` tests |
| FR-17 | A cancel sent as the last bytes arrive | The transfer settles | The book is either installed or not; never a partial book or a held download slot |  |
| FR-18 | The network drops mid-download | The transfer fails | Cloud disc with `!` in `chrome.danger`; accessible name says `download failed`; no book installed | `discovered-download.test.ts` |
| FR-18 | A failed card, network back | Tap | The download restarts and succeeds |  |
| FR-19 | Offline, a cloud book | Tap | `This book isn’t on this device yet. Connect to download it.` (bible §6.6); card and library unchanged |  |
| FR-19 | Sync disconnected, a journalled cloud book | Tap | The same explanation; no request |  |
| FR-20 | A download in progress | Tap a second cloud book | `Another book is downloading. Try again when it finishes.` (bible §6.7 Toast); the first continues |  |
| FR-20 | Titles are being read | Tap a cloud book | The download starts with no busy error, and the synchronization run does not fail | `remote-extraction-queue.test.ts` |
| FR-21 | A book first opened on B from the folder, its file still listed | B synchronizes | Metadata and source are published; no minima copy is uploaded | `publications.test.ts`, `coordinator.test.ts`, `unknown-book.test.ts` |
| FR-21 | A book whose recorded source is not in this run’s listing | A holding device synchronizes after a complete listing | The source is not trusted: the copy is uploaded |  |
| FR-22 | A source-backed book whose file has gone and has no verified copy | Remove downloaded copy is requested from the book menu or catalog section | It is not offered or is refused; local bytes remain | `content-lifecycle.test.ts`, `e2e/book-actions.spec.ts` |
| FR-22 | A book with a verified minima copy | Remove downloaded copy | It works as today and the card gains the cloud disc |  |
| FR-23 | A cloud book and a conflicted book | The library is shown | The catalog section offers no download for the shelf book; the conflict action is still there | `e2e/catalog-conflict.spec.ts` |
| FR-23 | A source-backed book with no minima copy | `Verify the remote copy` is used or offered | No missing-copy result is reported for it | `catalog-availability.test.ts` |
| FR-24 | A linked book held by A; its file is deleted, moved, renamed or rewritten (one case each) | A synchronizes with a complete listing | A uploads and verifies the copy; B can then download it | `publications.test.ts`, `coordinator.test.ts` |
| FR-24 | The same, but A does not hold the book | A synchronizes | Nothing is uploaded; B still says it cannot be downloaded yet |  |
| FR-25 | A linked book; listing returns partial, bound-reached, cancelled or an error (one case each) | Synchronization | No fallback upload happens and no card is removed | Rust `remote_discovery` tests |
| FR-25 | A single read reports the file gone, then the listing is incomplete | Synchronization | No fallback upload |  |
| FR-26 | A journal with a source-backed book this device does not hold, then the sync folder is changed | Synchronization | Highlights, progress and other books publish; that book shows as not on this device and cannot be downloaded yet | `publications.test.ts`, `coordinator.test.ts` |
| FR-26 | The same book after a holding device synchronizes | Tap on the first device | It downloads from the uploaded copy |  |
| FR-27 | A newly imported book, no matching file | Synchronization | Its copy is uploaded and verified before its metadata is published |  |
| FR-27 | That upload fails | Synchronization | Its metadata is not published, as today |  |
| FR-28 | A downloaded linked book with highlights | Its file is deleted and the device synchronizes | Book, highlights and progress remain |  |
| FR-28 | A Calibre rewrite of a linked file | Synchronization | The original book remains and the new revision appears as a second card |  |
| FR-29 | A found book never downloaded | Its file is deleted; synchronization with a complete listing | Its card is gone |  |
| FR-29 | The same with a partial listing | Synchronization | Its card stays |  |
| FR-30 | Found-only and journalled cloud books | Disconnect | Found-only cards are gone; journalled ones stay |  |
| FR-30 | Cards from folder X | The folder changes to Y, before synchronizing | No found-only card from X is shown |  |
| FR-31 | A at 40%; B has not downloaded the book (AC-33) | B synchronizes and shows the library | Bar at 40% per bible §6.6 (`page.rule` track, `page.ink` fill) with the cloud disc; the name says `40% read`; no number drawn | `reading-marks.test.ts`, `e2e/library-marks.spec.ts` |
| FR-31 | A finished and a never-read book, neither on B | B shows the library | The finished one has the check-mark disc in the leading corner beside the cloud disc; the never-read one has neither bar nor mark |  |
| FR-32 | A cloud book with highlights and progress from A | B downloads and opens it | All are present; after synchronizing, the only new operation is the source link | `native-coordinator.test.ts`, `discovered-download.test.ts` |
| FR-32 | The same bytes imported on A and found on B (AC-20) | A synchronizes; B opens the found card | One book with A’s highlights |  |
| FR-33 | A and B both download the same source before synchronizing | Both synchronize | One book, one source entry, no conflict in the catalog section | `journal.test.ts` |
| FR-33 | A and B record different sources for one book | Both synchronize | Both sources are kept, with no conflict |  |
| FR-34 | The Italian catalog | Every new string is rendered at 360 px | All are present with correct singular and plural (`1 libro ancora da catalogare`) and nothing is clipped | `strings.test.ts` |
| FR-34 | A key missing in one language | Type check | It fails |  |
| FR-35 | Any scenario above with a recording fake server | All requests are inspected | No write, move or delete targets a user file |  |
| FR-35 | A user file and minima objects in one folder | Fallback upload | Only the content-addressed object is created, create-only |  |
| FR-36 | The pull request | Review | The checklist covers every listed case and states it is not run |  |
| FR-01 | A connected library | The sync panel is opened from the header sync button | `Synchronize now` is the only control that starts listing, inside that panel per canon §6.6 (Header) | `e2e/sync-settings.spec.ts` |
| FR-02 | A file whose metadata read fails | Synchronization | It is not on the shelf, is counted as still to catalogue, and the other files are read |  |
| FR-10 | A book matched to a listed file, not downloaded | The shelf is shown | One cover card with title, author and the cloud disc per canon §6.6 (Not on this device) |  |
| FR-13 | A cloud card | Download completes and the user returns to the library | The card renders as an ordinary grid card per canon §6.6 (Library grid), without cloud disc or ring |  |
| FR-14 | A download ends while a confirmation or resume review is open | The download completes | The dialog keeps focus, nothing opens, and the card renders without cloud disc per canon §6.6 | `e2e/library-grid.spec.ts` |
| FR-19 | E-ink, offline | A cloud cover is activated by keyboard | The canon §6.6 explanation appears in black on white with no animation (canon §7, §8.2); focus stays on the cover |  |
| FR-16 | A transfer with no known total | Downloading | The ring track only, or in E-ink no number, until the final message; no indeterminate animation per canon §7 (EC-34) |  |
| FR-22 | A source-backed book with no verified copy | The interim book menu opens | `Remove downloaded copy` is absent, not disabled, per canon §6.6 | `e2e/book-actions.spec.ts` |
| FR-23 | A cloud card | Long press, right-click or menu key | No book menu opens (OQ-05); a conflict is resolved in a Dialog per canon §6.7 | `e2e/book-actions.spec.ts` |
| FR-29 | The only unread and found files are deleted | Synchronization with a complete listing | The shelf shows the canon §6.6 empty state with no still-to-read line (EC-02) <!-- CANON GAP: empty state with unread files --> |  |
| FR-30 | A found card inside a series folder | Disconnect | The folder recomputes per canon §6.6 (Folder behaviour); with fewer than two books it closes and focus moves to the remaining card |  |
| FR-34 | Italian, E-ink, 360 px | A cloud, downloading, failed and unsupported card are focused | Each accessible name carries the Italian state per canon §6.6, with no clipping |  |
| FR-37 | A new connection, English and then Italian | The disclosure is shown (canon §6.8, full sentences) | The five categories appear in order with the new sentence (Italian: `Se il file di un libro che hai messo nella cartella scompare, un dispositivo che ha il libro carica la propria copia.`), and approving records version 3 | `e2e/sync-settings.spec.ts`, `provider-session.test.ts`, Rust `sync_provider` tests |
| FR-37 | A database holding a version 2 consent | The app starts and the user looks at sync | No run is admitted and no provider request is made; the user is asked to consent again; local reading, highlights and progress are unaffected | `e2e/foreground-sync.spec.ts`, `e2e/foreground-projection.spec.ts`, `e2e/materialization-lifecycle.spec.ts` |
| FR-37 | The same database | The user consents to version 3 | Synchronization works, without deleting or resetting the database | Rust `sync_provider` tests |
| FR-37 | A version 2 consent, or a version 3 one with a missing, extra or reordered category | Native and, separately, TypeScript validate it for a remote request (synchronize, listing, read, download, upload) | Both reject it and nothing is sent | `lib.rs` IPC tests, `sync_http` tests |

---

## 8. Open Questions

<!-- All agents may append to this section. No agent removes another's entries.
     Mark resolved items with [RESOLVED] and the resolution, do not delete them. -->

- [x] **OQ-01** — Owner decision at Gate 2 (2026-12-20): the line reads "N books still to catalogue" (Italian `N libri ancora da catalogare`), one muted line under the grid heading. Canon gap: add to bible §10. [RESOLVED]
- [ ] **OQ-02** — [ASSUMED] New copy with no canon string: `This book can’t be downloaded yet. Synchronize on a device that has it.`, `This book can’t be opened. It’s protected or damaged.`, `Another book is downloading. Try again when it finishes.`; Italian equivalents are written at build time and added to bible §10.
- [ ] **OQ-03** — [ASSUMED] After a change of sync folder, a device holding books uploads them into the new folder once its listing is complete, because no source is there. This may be a large upload, with no warning.
- [ ] **OQ-04** — [ASSUMED] Where only a listed source backs a book, keeping today’s refusal of Remove downloaded copy (no verified minima copy) is acceptable; FR-22 does not require enabling eviction for source-only books.
- [ ] **OQ-05** — [ASSUMED] Cards for books not on the device have no book menu in this slice (no Mark as finished, Clear or Remove there); removal stays in the catalog section.
- [ ] **OQ-06** — [ASSUMED] A book with an unresolved book-level conflict and no local bytes has no shelf card until it is resolved in the catalog section.
- [ ] **OQ-07** — [ASSUMED] A download opens the book automatically only if the user is still in the library (FR-14), one tapped download runs at a time with no queue (FR-20), and a download does not continue after the app is closed.
- [ ] **OQ-08** — [ASSUMED] A found file on a server without a strong ETag keeps today’s native outcome (`Unsupported`, shown by file name). The "protected or damaged" explanation would then be wrong; the open weak-ETag decision is not changed here.
- [ ] **OQ-09** — [ASSUMED] With a partial or bounded listing, a linked book whose source was not seen is neither uploaded nor blocked; the decision waits for a complete listing. A library that always exceeds the bounds therefore never gets the fallback copy.
- [ ] **OQ-10** — [ASSUMED] The match that skips an upload is the recorded source path and revision (or a locally linked identity) in this run’s listing of the current folder; file contents are not read again. A file deleted just after the listing is handled by the next synchronization.
- [ ] **OQ-11** — [ASSUMED] A journalled book with no matching listed file, hence no thumbnail, uses the typographic cover; covers are not synchronized.
- [x] **OQ-12** — [RESOLVED] Owner decision at Gate 3 (2026-12-20): the consent gets a new disclosure version (3) with added wording; a version 2 consent authorizes nothing (FR-37). No database reset is needed for a database created under version 2: its schema check is `consent_version >= 1`, so version 3 can be stored with no migration. Only a database created before version 2 (check `= 1`) still has to be deleted, as already documented in `docs/sync.md`. The former assumption that version 2 covered the new behaviour is withdrawn.
- [ ] **OQ-13** — [ASSUMED] A minima copy already uploaded is never deleted when the same book is later found as a source file.
- [x] **OQ-14** — Accepted at Gate 1 (2026-12-20), recorded for traceability: disconnecting hides found-only books; a book imported and present in the folder shows twice until the cloud one is downloaded; changing the folder never blocks highlight and progress synchronization. [RESOLVED]
- [ ] **OQ-15** — Canon to consolidate: LIB-012 ("not uploaded again"), the "publish only after the object is verified" invariant (two exceptions: listed source, FR-21; no copy reachable from this device, FR-26), bible §6.6 (ring and percentage as built, "still to catalogue" line), `docs/sync.md`. For sp-architect to record in §6.2.
- [ ] **OQ-16** — Vision check: no conflict. NG2 (no discovery feeds) is not touched because only the user’s own folder is listed (B3, P4); P2 holds because reading local books needs no network; D1 supports FR-22 and FR-24.
- [ ] **OQ-17** — Risk to verify before design (from the assessment, not executed): concurrent identical source links may raise a book conflict today (FR-33).
- [x] **OQ-18** — FR-21 says "present in this run’s listing", but §5.4 (resolved assumption 2) counts rows still live from the last listing of the same scope as `listed` when this run’s listing failed. §7 tests follow §5.4; owner or PM to confirm the wording. The FR-21 acceptance rows cover only a run with a successful listing. [RESOLVED: approved by the owner with the specification at Gate 2, 2026-12-20]
- [x] **OQ-19** — FR-26 covers a book with no local bytes, no listed source and no minima copy; §5.4 exception B also publishes an imported book with no sources that this device does not hold, without its object. Wider than source-backed books; needs owner confirmation. [RESOLVED: approved by the owner with the specification at Gate 2, 2026-12-20]
- [x] **OQ-20** — At most 50 fallback uploads per synchronization (`MAX_FALLBACK_UPLOADS_PER_CYCLE`, §5.1, §6.2 claim 6) is stated by no FR or NFR. Owner to confirm; tests assert 50. [RESOLVED: approved by the owner with the specification at Gate 2, 2026-12-20]
- [x] **OQ-21** — A tapped download holds the foreground admission for its whole transfer and install, so "Synchronize now" is refused as busy meanwhile (§5.4 assumption 3, EC-21). No FR states it; owner to confirm. [RESOLVED: approved by the owner with the specification at Gate 2, 2026-12-20]
- [ ] **OQ-22** — [OQ-CANON-GAP] Bible §6.6, §6.7 and §10 have no string or anatomy for the items listed under "Canon gaps" in §5.4; §7.3 rows that depend on them assert the spec wording until the bible is updated.
- [ ] **OQ-23** — Verification limits, not blocking: the HTTPS-only transport cannot reach a plain-HTTP fixture, so native transfer, cancel and progress are tested through an injected sender; NFR-07 is measured on Linux only and not end to end through IPC; device WebViews and live providers stay unverified.

---

## 9. Glossary

**Conditional** — omit this section if `parent_spec` is set and its §9 covers every domain term used in this spec.

<!-- If a parent_spec exists, inherit its glossary (spec §9).
     Only add terms here that are new to THIS spec or that refine
     a parent definition for this specific context.
     Do not redefine terms from the parent — reference them. -->


| Term | Definition |
|------|------------|
| | |
