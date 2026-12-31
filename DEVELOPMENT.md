# Minima development memory

## Product and decisions

- Linux, Android, iOS; text and remaining chapter time only while reading.
- Local-first; EPUB without DRM for MVP; Dropbox and WebDAV; one Markdown file per book for Obsidian.
- Readium LCP and Adobe DRM after MVP, subject to contracts and technical feasibility.
- MPL-2.0; Tauri 2, Svelte 5, TypeScript, Rust, foliate-js (pinned), SQLite target.
- TDD, Clean Code, SOLID, SLAP. Keep pure domain logic independent of UI and persistence; add tests for changes. Never mark unexecuted tests as passed.

## Status (2026-12-12) — M1 foundation

The [evidence register](docs/evidence/register.json) traces the assessed revision, browser and Linux Rust CI, reached workflows, and open acceptance obligations. Locked npm/Cargo setup and explicit verified Foliate preparation now cover CI, the development container and the local package commands. Android, iOS and Flatpak lane inputs are available; the mobile scaffolds and the three installed-runtime smoke results remain open. See the [M1 handoff](docs/evidence/reports/m1-handoff.md).

Local checks passed: 174 tooling tests, 152 frontend unit tests, 12 browser E2E tests, 22 Rust library tests and an unbundled locked Linux build. The image and installed target claims require their own execution evidence. Existing Rust formatting differences remain.

Rubric v1: only phase 5's reproducible lockfiles/builds criterion advances from 0 to 0.5 while external verification remains open. Phase 5 rises from 20% to 30%, weighted MVP from 51.5% to 53.5%, and overall including DRM from 43.775% to 45.475%. The other criteria and weights are unchanged.

## Status (2026-12-08)

PoC baseline `c835026` passed [CI](https://github.com/paolo-santucci/minima/actions/runs/48100994685) (audit, frontend checks/build, Chromium + WebKit E2E, Linux native job). No mobile device or live provider validation. Publication isolation is defense in depth, not a security audit. Use trusted books.

Reading Core: adaptive reading pace per book, with bounded samples from deliberate page turns in the same spine section; no background, long pauses, jumps or reverse samples. The estimate persists with reading state. Time now uses the boundaries of every TOC entry at any depth (since 2026-12-26; before, a chapter nested in a linked part counted the whole part), including fragment anchors and multiple spine sections, with section fallback. Swipe-based learning is not yet implemented. Tests added; current CI must be checked.

Native reading state now uses Rust/SQLite through typed commands. Native library metadata and immutable EPUB bytes use SQLite too, with SHA-256 verification. Browser preview retains IndexedDB. The IndexedDB migration path this increment originally added has since been removed (see 2026-12-17). Catalog queries exclude book BLOBs; native import uses bounded Base64 and binary reads, pending on-device validation. Rust and TypeScript tests added; check current CI and exercise native IPC on a real device.

Typography is configurable through temporary controls (serif/sans, size, spacing, margins) with device-local persistence. Added chapter-boundary and typography domain tests. CI 48120033901: native Rust job and both Obsidian reader flows passed; both typography E2E tests timed out on the Font label. Added explicit accessible name and corrected panel heading; frontend CI 48156870933 passed, including all four E2E tests. Native job for 9db0115 had already passed.

Obsidian v0.3 started: deterministic fingerprinted filenames, checksum-protected managed section, idempotent replacement, preserved manual content outside the region, conflict refusal for edited/legacy/wrong-book notes. Browser exports an updated copy; desktop selects a file through native dialog and uses guarded atomic replacement (external concurrent write race remains). No direct mobile vault integration; desktop control is capability-gated. Invalid UTF-8 updates are refused and portable filenames are bounded by UTF-8 bytes. Tests added; see [Obsidian](docs/obsidian.md).

Sync v0.4 started: versioned causal operation journal, explicit observed parents, multi-value conflicts (including edit/delete), per-device reading progress, deterministic merge, bounded CAS retries. In-memory repository is only a reference implementation; not yet connected to library, SQLite or network. Dropbox and WebDAV journal adapters added over an injected HTTP transport (strong ETag/revision CAS, strict creation, simulated HTTP tests). Native transport, credentials, actual book transfer, production mutation journal and materialization still open. No production sync enabled. Sync domain checks and unit tests passed on 5817438; full baseline CI 48157517906 passed (852d227).

Native SQLite sync outbox now captures actual book/state writes transactionally, seeds legacy records once, and coalesces pending snapshots. Persistent journal repository uses revision CAS and atomic acknowledgement, retains a local observed-version map and device ID, and generates highlight tombstones. Native HTTPS journal transport now implemented (endpoint/header validation, conditional writes, no redirects, byte/time bounds); not wired to production sync UI. Remote materialization, automatic capture orchestration, provider configuration and secure auth remain open. Full CI 48169807877 passed on 61b1ba9, including native Rust/outbox/transport and frontend E2E.

Immutable EPUB object transfer added: content-addressed flat filenames, 50 MiB bound, SHA-256 and DRM/ZIP preflight on send/download, create-only Dropbox/WebDAV binary adapter contracts, verification after creation conflict, journal prepublication hook. Full CI 48173610330 passed on 0b866b2. Native binary transport now supports scoped content-addressed EPUB downloads and create-only uploads, with bounded Base64 IPC, raw HTTP bytes and strict provider reply limits. Validation and codec tests added; this new increment is pending CI. Authorized scope, credential storage, remote materialization and live tests remain open. No production cloud traffic enabled.

Development container: `ghcr.io/paolo-santucci/minima` (container/, CONTAINER.md, container.yml) provides Node.js 22, stable Rust, the Tauri 2 Linux prerequisites, Playwright system libraries and the developer CLI tools for rootless Podman, airtight-box or Docker; `minima-bootstrap` installs dependencies, Foliate and the Playwright browsers per checkout, `minima-smoke-test` checks image, project (check, unit tests, build, cargo lib tests) and full (Playwright) levels. Checked at authoring only with `bash -n` and runs outside the image; the image build and smoke tests run in the new workflow.

## Owner decisions (2026-12-17) — M5

- The app declares a Tauri AppManifest: its commands (37 at M5, 39 since the cover thumbnails of 2026-12-18, 43 since the device-local settings and the catalog metadata backfill of 2026-12-18, 45 since the remote discovery listing and paging commands of 2026-12-18, 48 since the ranged read, full download and metadata recording commands of 2026-12-18, 49 since `link_remote_file` of 2026-12-19, 50 since `list_reading_marks` of 2026-12-19, 51 since `clear_book_highlights` of 2026-12-19, 58 since the shelf reads, the object download and the two cancel commands of 2026-12-20, 47 since the removal of remote discovery of 2026-12-22, 49 since the cover objects of 2026-12-22, 50 since `restore_sync_publication` of 2026-12-24, 57 since the vault and book-details commands of 2026-12-25, 58 since `create_vault_quote`) are each granted to window `main` only, alongside `core:default`. `migrate_reading_state` and `import_publication` are removed.
- Reader and library controls have a 48 CSS px minimum touch target on every platform.
- The native app never reads, imports or deletes IndexedDB data. Books, highlights or notes that exist only there are no longer shown by the native app; the data is left on disk untouched, and a book known to the sync journal but absent from the native catalog shows as "Not downloaded" instead of "Possible legacy copy". Browser preview is unchanged.
- No installed-runtime, physical-device or live-provider evidence is claimed for these changes. Rubric v1 values are unchanged.

Follow-ups:

- FU-1: done. `read_reading_state` and `write_reading_state` (unleased whole-state write, no production caller) are removed with their adapters and `reading_store.rs` functions.
- FU-2: done. Radio rows, ranges and textareas meet the 48 CSS px minimum; the radio box keeps its native size and the app has no checkbox.
- FU-3: NFR-02 installed-runtime isolation test (M6).
- FU-4: add an evidence register row for the allowlist capability once a commit exists to bind it to.
- Done: the reader header, panel, toolbar and chapter time are grid rows, so an open panel ends where a wrapped toolbar begins; on a short screen the toolbar scrolls.
- Open, out of scope here: the selection button (`bottom: 7rem`) can still overlap a wrapped toolbar.

## Scroll layout and volume keys (2026-12-25)

- `Layout: Pages · Scroll` and, on Android, `Volume keys turn pages` in the Appearance panel (bible §4.4, §6.5, §9). Both are device-local. E-ink stays in pages and has the volume keys on by default.
- The pinned paginator throws and stays locked when a scrolled book is turned past either end, and ignores the first scroll after a jump that moved nothing. `engine.ts` guards both; keep its tests when the engine is updated.
- The volume keys need Kotlin in the generated Android project: `src-tauri/mobile/kotlin/` is copied after `android init`. New shell code goes there in its own file.
- Checked in Chromium and by unit tests. No physical device, touch momentum or e-ink panel has been tried.
- The browser can scroll before the page hears of the wheel event that did it. `engine.ts` therefore judges a wheel gesture by the ends that were on screen before the event (`edgesBefore`); reading them at the event opened the next chapter with the notch that reached the end.

## Page turns that came back on Android (2026-12-26)

- The paginator snaps to the nearest page after every touch, a tap too. Where a CSS pixel is not a whole number of screen pixels (many Android phones), a page never rests exactly on the offset it snaps to, so a tap started a second slide towards the page it had just left, and that one could end last. `settleTouches` in `engine.ts` drops a snap with nothing to settle and holds one asked for during a turn.
- The paginator also decided a swipe by the speed of its last touch sample alone, so one pixel backwards at the lift undid the turn. `swipe-release.ts` decides by distance (bible §9.2).
- An emulated `deviceScaleFactor` keeps whole CSS pixels and hides the first fault. `e2e/page-turn-touch.spec.ts` starts Chromium with `--force-device-scale-factor` instead. Not tried on a physical device yet.

## Owner decision (2026-12-18) — library cover thumbnails

- Covers are a device-local cache (LIB-003): table `cover_thumbnails` (fingerprint, MIME, ≤ 256 KiB bytes) applied by `CoverStore::open` with `CREATE TABLE IF NOT EXISTS`, no migration version and no sync trigger. Commands `read_cover_thumbnail` / `write_cover_thumbnail` (base64 `{ mime, encoded }`, JPEG/PNG/WebP checked by magic bytes, visible catalog books only).
- The WebView makes the thumbnail (`src/lib/cover-thumbnails.ts`, ≤ 240 × 360 JPEG) from `publication.getCover()` when a book is imported (since 2026-12-27) and when a book without one opens on the device. Browser preview keeps them in IndexedDB `minima-poc` version 2, store `covers`.
- No installed-runtime or physical-device evidence is claimed.

## Owner decision (2026-12-18) — remote library, canvas and quote export, Settings

- Approved and consolidated into the [specification](docs/Minima-Specification.md) and the UI design bible; delta kept active for the implementation plan at [`docs/specs/sp-20261218-library-export-settings-spec.md`](docs/specs/sp-20261218-library-export-settings-spec.md). All of it is MVP, Mandatory.
- Library: EPUBs placed anywhere under the sync folder (`Apps/minima` on Dropbox, app-folder access) are discovered recursively; metadata and cover come from range reads; a provisional path + revision identity is linked to SHA-256 on first download; grouping (author, year, title letter) and sorting (date, author, title) are the user's choice; series fold into folders from two books; opening downloads. Minima never changes user files in the folder. Journal format v2 adds metadata and `sources` (LIB-008 to LIB-012, §10.3.1). Discovery, range reads, linking and `sources` were withdrawn on 2026-12-21 (D18, see the 2026-12-22 entry below); grouping, sorting and series folders stay.
- Export: vault folder granted once on the device, destinations relative to it; title and note templates with placeholders; notes found by `minima_id`; cover export; book map as a JSON Canvas mind map with edit-preserving re-export; single-quote export (folder on Linux, share sheet on mobile) (OBS-009 to OBS-015).
- Settings: gear in the library header; device-local; provider setup moves there, the sync cloud is Synchronize now, in the library and in the reader's top bar, and the line under the header opens the status (UX-017 to UX-019; owner decision, 2026-12-24).
- Documentation only; nothing implemented. Rubric v1 values are unchanged.

## Owner decision (2026-12-18) — export placement and library book actions

- Export is a book-level action, so it leaves the reading bar (three items: Contents, Highlights, Appearance). One Export button in the book map header opens the export sheet; `Export…` in the library book actions opens the same sheet. Export quote stays on the selection bar (spec UX-005, §9.5.4; bible §6.2, §6.3).
- Library book actions (LIB-013; bible §6.6): long press, right-click or menu key opens a sheet with `Export…`, `Remove downloaded copy`, `Clear highlights and notes` and `Remove from library`. The last two confirm. `Remove from library` removes the book on every device with a book tombstone and never deletes a file the user placed in the sync folder; `Removed books` in Settings restores. Since D18 (2026-12-21) the folder holds no user files, and removal deletes no remote object (OD-3).
- Chosen icons: View (V1), Highlight (H2), Add note (Q1), Export quote (E1).
- The owner approved this design and its two assumptions the same day: removal asks for confirmation rather than offering Undo, and Settings lists `Removed books` with `Restore`.
- Documentation and mockups only; nothing implemented.

## Owner decision (2026-12-18) — reading progress, finished books, metadata placeholders

- Covers show reading progress as a thin bar and a check when finished, never a number (LIB-014). `Mark as finished` and `Mark as unfinished` join the book actions; a book also becomes finished past its last page (LIB-015). The journal `progress` value gains `fraction` and a `finished` entity is added (journal v2).
- Placeholders (OBS-010): `authors` and `genres` are lists that render as YAML lists in frontmatter; `|link` makes wikilinks; `pages`, `isbn`, `isbn13` and `number` are new; `number` replaces `series_index`. The catalog stores `isbn10`, `isbn13`, `subjects[]` and `pages` (LIB-003).
- Approved by the owner, with assumptions A6 (no estimated page count) and A7 (links chosen in the template with `|link`). Documentation and mockups only.

## Increment: library UI slice 1, local library grid (2026-12-19)

Merged in PR #45; see the [specification](docs/specs/archive/sp-20261219-library-grid-grouping-spec.md) and the [module map](docs/architecture.md#library-shelf-local-grid).

- `list_library` also returns the stored sort title, authors, publication date, series, series position and language, each decoded on its own. No new command (still 49), schema version or network path.
- Grouping by author, publication year or title and sorting with a direction from the View sheet, kept on the device under `minima.library-view.v1`; series folders; the existing book actions with three menu defects fixed; an English and Italian catalog for the new strings only (the app shows English).
- Not built: reading progress and finished marks, remote discovery in the UI, the Settings page, export from the library, the book actions sheet, the Italian UI.
- Not verified: no physical device, installed-runtime smoke or live provider run, and the real native `list_library` reply has not been exercised end to end. The `ui-designer` audit (Chromium screenshots, mocked native layer) and the final quality gates were run, and Playwright passed on Chromium and WebKit.
- Rubric v1 values are unchanged.

## Increment: library UI slice 2, progress and finished marks (2026-12-19)

See the [specification](docs/specs/archive/sp-20261219-library-progress-marks-spec.md) and the [module map](docs/architecture.md#reading-marks-and-book-actions).

- Covers show a progress bar or a finished check; the book menu gains `Mark as finished`, `Mark as unfinished` and `Clear highlights and notes`, and a forward turn past the last page marks the book finished.
- Two new native commands, `list_reading_marks` and `clear_book_highlights` (51 in total), in `reading_marks.rs` and `highlight_clear.rs`; two new TypeScript modules, `reading-marks.ts` and `book-actions.ts`. No new network path.
- Not built: remote discovery in the UI, the Settings page, export from the library, the full book actions sheet, the Italian UI.
- Not verified: no physical device, installed-runtime smoke or live provider run.
- Rubric v1 values are unchanged.

## Increment: remote library in the app (2026-12-20)

Branch `feature/library-remote-discovery`, later merged in PR #48. Withdrawn on 2026-12-21 by owner decision D18 and removed from the frontend in R1 (see the 2026-12-22 entry below); the entry is kept as history. See the [specification](docs/specs/archive/sp-20261220-library-remote-discovery-spec.md) and the [module map](docs/architecture.md#remote-library-and-cloud-shelf).

- "Synchronize now" lists the sync folder, publishes the journal with two publication exceptions, uploads the copy of held books whose source files are gone (at most 50 per synchronization) and reads titles and covers (at most 200 files).
- One shelf holds local, journal-only and found books; a cloud card downloads on tap, with progress and cancel.
- Schema v9, seven new commands (58 in total), sync disclosure version 3.
- Known limits: the Remote catalog download and redownload path is unreachable from the UI but not removed; if the first journal read after a removal fails, the removed card can show until the next good read; a moved or renamed source counts as gone.
- The `ui-designer` audit of this increment ran (Chromium and WebKit, mocked native layer), and its layout findings were fixed.
- Not verified: no physical device, installed-runtime smoke or live provider run. Automated coverage uses fakes, injected transports and mocked IPC.
- Rubric v1 values are unchanged.

## Owner decision and increment: app-owned sync storage, R0 and R1 (2026-12-22)

See the [specification](docs/specs/sp-20261221-app-owned-storage-spec.md) and the [re-plan](docs/plans/lp-20261221-app-owned-storage-replan-plan.md).

- Owner decision D18 (2026-12-21): the sync folder is minima's own storage. Only minima writes there, the user does not add, rename or delete files in it, and minima never lists it or reads a file it did not write. Books enter by import only.
- The owner also decided OD-1 (a book's cover travels as an object of its own, step R3), OD-2 (a journal `sources` key is ignored on read and never written; the journal stays version 2), OD-3 (`Remove from library` publishes a tombstone and deletes no remote object), OD-4 (a missing object fails the download with the existing notice, with no listing and no repair) and OD-5 (the forced full listing and the date-and-size fallback for weak or missing WebDAV ETags are closed as not applicable), and accepted the four recommendations Q1 to Q4.
- R0 (PR #55) amended the specification, the delta and the plan. Documentation only.
- R1 (PR #56) removed discovery from the frontend: no listing, no found or `Unsupported` cards, no title reading, no uploads of copies for vanished files, and publication keeps exception B only. Cloud cards for journal books not on this device stay, with tap to download, progress and cancel. Sync disclosure is version 4 (five categories ending in `book-covers`) in TypeScript and Rust, and a version 3 consent authorizes nothing until reconnect. Book values are read with or without `sources` in both runtimes.
- R2 (PR #58) removed the native discovery modules and their 11 commands (58 to 47) and added schema version 10, which drops the four discovery tables and their two triggers and creates `cover_objects`. The object download moved to `object_download.rs`.
- R3 (cover objects, LIB-016): once a run has published and applied the journal, minima uploads the thumbnails of the books this device holds, create-only, as `minima-cover-v1-<sha256>`, then downloads the covers of cloud books. Uploads and downloads are each capped at 200 per run; a downloaded cover is checked for format by its first bytes (JPEG, PNG or WebP) and size (at most 256 KiB) and inserted only if no thumbnail exists; an unreadable or missing cover is asked for again after one day (owner decision 2026-12-22); the step stops at the first error that applies to every book or after 5 failures in a row and never changes the run's outcome; covers are never listed, repaired or deleted. `cover_objects` records present or missing per destination scope and is cleared on disconnect or switch. Commands `upload_cover_object` and `download_cover_object` (47 to 49).
- R4a (PR #57) and R4b updated the documents.
- The two-device checklist for UT-1 is [docs/two-device-sync-checklist.md](docs/two-device-sync-checklist.md); it replaces the remote discovery live checklist and has not been run.
- Not verified: no physical device, installed-runtime smoke or live provider run. Automated coverage uses fakes, injected transports and mocked IPC.
- Rubric v1 values are unchanged: a removal does not raise them.

## Increment: Settings, Removed books and restore (2026-12-24)

Milestone S, live documents. Native: `restore_sync_publication` (`restore_publication.rs`) restores a removed publication from the journal alone, with no provider request and no remote deletion; the command count is 50. Frontend: the Settings page and the Removed books list, the book actions sheet (`BookActionsSheet.svelte`) and the modal review dialogs (`ReviewDialog.svelte`) are built and used by `App.svelte`, and the restore adapter is in `native-repository.ts`. The resume review offers a single remote position when this device has none. Evidence: deterministic unit and docs-policy tests only. No installed, device or live-provider run has passed, and none is claimed. Rubric v1 unchanged: a documentation update does not raise product progress.

## Increment: Dropbox synchronization fixed (2026-12-24)

Five merged PRs unblocked Dropbox: #61 (the probe reads the upload revision from the reply body), #63 (the probe cleanup uses the Dropbox JSON RPC, and a failed verification shows a single sentence), #64 (cloud-only journal books store and read covers without a books row), #65 (the Dropbox app key is set at build time from the repository secret, and the field is hidden when it is configured) and #67 (the sync cloud synchronizes on a tap, in the library and the reader). The owner reports that the build with the secret succeeded, and that the latest Flatpak built from the repository registered the Dropbox provider and synchronized correctly (2026-12-24). This is an owner report: it is not in the [evidence register](docs/evidence/register.json), the installed Flatpak is `app/com.paolosantucci.minima/x86_64/master`, ostree commit `96e9596474923605634b1ce96b56239ebf37d6b64b16a31fa3be68818ec9f1a3`, exported 2026-12-24 15:11:22 UTC. The owner confirms it was built from the PR #67 merge (`62ca07e`); the `Flatpak bundle` run [51610786590](https://github.com/paolo-santucci/minima/actions/runs/51610786590) on that commit was green, and the export is 7 minutes after it started. The run's artifact `minima-flatpak` (id 17778546857, 5,777,672 bytes) was created at 15:11:31 UTC, 9 seconds after the export, with digest `sha256:d613f9f01d0a7c3c10eb1ae474b53262147d9ac56fadfc32ea6bbb15acaee2c2` (the digest of the uploaded artifact, not of the ostree commit; the link between the two is the timing and the owner's confirmation). No register row is added: the evidence policy has no row type for an owner-reported live provider run, and only an observed release pass with all eight native steps can close an obligation. No recorded installed-runtime smoke, device or two-device (UT-1) pass is claimed. Open: `connect_dropbox` opens the browser before `current_row` and `approve_grant` succeed, and the Disconnect failure copy may be wrong if the revoke already ran. Rubric v1 unchanged until a register row exists.

The application id changed on 2026-12-24 from `com.paolosantucci.minima` to `io.github.paolosantucci.minima` (Flatpak, Tauri `identifier`, so also the Android package and the iOS bundle id, the scripts and the checker pins). The installed ref quoted above is the old id: the entry records what the owner ran. The per-user data directory derives from the identifier, so the Flatpak data directory is now `~/.var/app/io.github.paolosantucci.minima`; an existing install of the old id keeps its data in the old directory, nothing migrates, and the new app starts empty and needs the provider reconnected. The old Flatpak can be removed with `flatpak uninstall com.paolosantucci.minima`. Unverified: no build, install or launch under the new id has run locally.

## Increment: vault folder and Obsidian notes from templates (2026-12-25)

First part of the export work (UX-017 Obsidian section, OBS-001, OBS-002, OBS-007, OBS-009 to OBS-011, OBS-015), desktop only. The vault folder is granted once in Settings; `Save to vault` then finds the book's note by `minima_id` and updates its managed section, or creates it from the templates, with the cover when a covers folder is set. Seven commands (57 in total): `read_vault`, `choose_vault_folder`, `choose_vault_subfolder`, `find_vault_note`, `create_vault_note`, `write_vault_cover` (`vault.rs`, `vault_files.rs`) and `read_book_details` (`book_details.rs`).

Decisions worth keeping:

- New files are created with `create_new` instead of a temporary file and a no-replace rename, which the Flatpak document portal may not support. A crash during the write can leave a partial new note; an existing one is never at risk, because updates keep the guarded write.
- The vault path stays native. JavaScript sends a book id, a stem and content.
- `create_vault_note` never looks for an older note: the caller runs `find_vault_note` first.
- A note with `minima_highlight` in its frontmatter is not the book's note, so the coming quote notes, which carry the same `minima_id`, will not make a book ambiguous.
- The metadata of the open book is filled on demand: the background fill skips leased books, and a note created without its metadata would stay so.
- A template without `minima_id`, or with another value for it, is corrected when the note is rendered; otherwise the next export would create a second note.
- `Reset to default` restores both note templates and offers `Undo reset` until the next edit.

Not built: book-map canvas, quote export, mobile. Unverified: an installed Linux or Flatpak run, in particular that the portal keeps the granted folder after a restart. Rubric v1 unchanged.

## Increment: the UI matches the mockups (2026-12-25)

Owner request: fix every difference between the app and `docs/references/mockups/`. The bible sections that disagreed with the mockups were corrected (§5, §6.2 to §6.4, §6.6, §6.8, §9.3).

- The focus ring follows the keyboard (`src/lib/input-modality.ts`): WebKit matches `:focus-visible` when code moves the focus after a tap, so Back and Close wore a ring on iOS and Linux.
- Book map: title under Close, each chapter's first words (`src/lib/chapter-openings.ts`, read once per book when the controls first open), and cards with only the passage and its note. Their actions open from a long press, right-click, the menu key or a focus-only button (`src/lib/press-actions.ts`, shared with the library covers).
- `Export…` in the library book actions opens the same export sheet. The highlights are read under a book lease that is released before anything is written.
- The page never moves for the controls (bible §6.1), so the top bar was made slimmer instead of pushing the text down.

Not built: the book-map canvas and its Settings section (they followed, with `Export quote`, below). Checked in the browser preview and with a mocked native layer only, not on a device.

## Increment: note, export and highlight actions cards (2026-12-26)

From 600 px the note sheet, the export sheet and the book map's highlight actions are cards like the library's View card, instead of side sheets (bible §6.3.1, §6.4).

- The note card hangs under the last visible line of the passage, or over it at the foot of the page, and follows it when the page is laid out again. From the book map it hangs under the highlight's card.
- The export card hangs under the map's `Export` button, or under the book in the library. A press outside closes it.
- `placeCard` (`anchored-card.ts`) is the one placement rule, now also for the View card: under the anchor, else over it, else inside the window. `lastVisibleLines` (`passage-anchor.ts`) and `ReaderEngine.passageRect` find the passage.
- The highlight actions hang under the highlight's card on the map, where the note card then opens.
- Below 600 px all three stay bottom sheets.
- Checked in Chromium and by unit tests, not on a tablet with its on-screen keyboard.

## Increment: single-quote export (2026-12-25)

OBS-014 on desktop: `Export quote` in both forms of the selection bar and the `E` key, the Quote export section of Settings, and one command, `create_vault_quote` (58 in total).

Decisions worth keeping:

- The highlight is saved before the export. A merge caused by it is committed at once, without the `Undo` toast, because the quote note names the surviving highlight.
- `minima_highlight` is added to a quote note that declares `minima_id` without it; otherwise the next book export would write into the quote.
- An existing file chosen in the save dialog is refused: quote notes are create-only.
- The action is left out on the mobile shells until there is a share sheet. The browser preview downloads the note.
- The export sections of Settings share one `ExportSettings` (`export-settings.svelte.ts`), so choosing the vault enables the folders of all of them. The book-map section will use it too.

Not built: book-map canvas (it followed, below), the mobile vault and share sheet. Rubric v1 unchanged.

## Increment: book map as a canvas (2026-12-25)

OBS-012 and OBS-013 on desktop: `Export map` in the export sheet, from the book map or the library, and the Book map section of Settings. No new command: `find_vault_note`, `create_vault_note` and `write_vault_cover` take a `kind`, `note` or `canvas`, as `note_destinations` already does.

Decisions worth keeping:

- Layout: a card has a fixed direction (the middle of its sector) and takes the first free place along it, outwards. One rule serves the first export and an update, where new cards go around whatever the reader put there. A branch opens at most 120°, so a chapter's highlights stay on its side. In a chapter with dozens of highlights the lines pass behind the nearer cards.
- Edges are `minima:edge:<kind>:<key>` of the child, without a hash because they hold no text. Only a new card gets one, so an edge the reader deleted stays deleted.
- A canvas that holds the maps of two books is refused: ids of chapters and highlights do not name their book, so the other map would look removed.
- A second contents entry with the same href gets a numbered key. Chapters with the same title are told apart by section.
- The map is offered with a vault only: a canvas chosen in a dialog could not reach its cover.
- The last line of a highlight card is the word `minima`, as OBS-012 says; the mockup does not show it.

The layout was looked at in a drawing of the JSON, not in Obsidian. Not built: the mobile vault and share sheet. Rubric v1 unchanged.

## Increment: synchronization on Android and iOS (2026-12-25)

Three things kept sync off on phones: Android had no credential store, the iOS Keychain branch was reported as unable to read without a prompt, so no run was ever admitted, and the Dropbox sign-in opened no browser and received no callback.

- Android: `android-native-keyring-store` behind the existing `SecretStore` port. The key asks for no authentication, so a run never prompts. A store restored from a backup has lost its key and is started again; the user reconnects.
- iOS: presence is read with a query that skips items that would ask for authentication. macOS stays off, because its login keychain can ask for a password.
- Dropbox: the default browser opens through the opener plugin and comes back with `minima://oauth`. Tauri delivers opened links itself (`RunEvent::Opened`), on Android too, so `tauri-plugin-deep-link` is gone. A link with another state is skipped instead of ending the sign-in, because any application can open one.
- The Dropbox app must list `minima://oauth` among its redirect URIs, beside the desktop one.

The iOS Keychain refuses every call from an unsigned build, and `scripts/native/ios.sh` never signs: on that simulator build a credential cannot be kept, and it says nothing about a signed one. A Device preview with a temporary probe and a locally signed simulator build ([run](https://github.com/paolo-santucci/minima/actions/runs/51863691154)) kept a credential across a restart, as the [Android emulator](https://github.com/paolo-santucci/minima/actions/runs/51860938490) did, and on both the sign-in opened the browser and took the callback. A preview is not evidence.

Known limit: if the system ends minima while the browser is open, the sign-in has to be started again. Not verified: a live Dropbox or WebDAV run, and a physical device. Rubric v1 unchanged.

## Increment: Italian interface (2026-12-25)

- The interface follows the device: `ui-language.ts` takes the first preferred language that is English or Italian, else English, once at start. There is no setting for it. `<html lang>` follows, and `Info.ios.plist` declares both languages, so iOS draws its own menus over the app in the same one.
- The text that was written in components and modules moved to catalogs with both languages: `reader-strings.ts` and `sync/sync-strings.ts` are new, `strings.ts` and `export-strings.ts` grew. The English wording did not change.
- `untranslated-text.test.ts` parses every component and fails on text outside a catalog; `catalogs.test.ts` checks that both languages have the same entries. Unit tests always read English (`src/test-language.ts`). `e2e/italian.spec.ts` walks the library, the reader and Settings in Italian at 320 px and fails on cut text.
- Still English in Italian: technical errors outside the closed error lists (for example an IndexedDB failure), and the `Section N` name a highlight stores when its book has no contents, which is synchronized data.
- Not verified: the language minima reads in an installed Android, iOS or Flatpak app. The Italian wording has not been read by a second person.

## Increment: faster CI (2026-12-25)

Four WebKit shards instead of two; no CI run on `main` for a tree that passed in its pull request; no Flatpak build on pull requests that do not touch the packaging. The rules are in [development setup](docs/development.md#continuous-integration).

- The marker is named after the Git tree, not the commit: a merge commit is always new, its files usually are not. It is an artifact because caches of a pull request cannot be read from `main`.
- A `CI` run on `main` with skipped jobs is green because its tree passed elsewhere: cite the pull request run its log names as evidence.

## Increment: export on Android and iOS (2026-12-25)

OBS-008, OBS-009 and OBS-014 on mobile: the vault folder, the note, the map and the share sheet. One command, `share_note` (59 in total). The interface is the desktop one; only `Share note…` and the Quote export section differ.

Decisions worth keeping:

- `vault.rs` knows two traits (`vault_port.rs`), and each platform implements them. Desktop and iOS share the path code; Android has no paths, so `vault_documents.rs` keeps the same rules over documents.
- Those Android rules are in Rust, behind a small trait, because Linux can test them there. The Kotlin plugin only carries calls and has no capability, so the page cannot reach it.
- An Android document cannot be replaced atomically. The note is copied to the app's own storage before the write and restored when what is found is a beginning of the new text; anything else is somebody's edit and is left alone.
- A separate plugin crate was not used: a path dependency would break the image's `cargo fetch`, which sees only `Cargo.toml` and `Cargo.lock`.
- iOS uses typed UIKit bindings (`objc2`, already in the tree) and no Swift. The security scope of the last opened vault stays open until the next one, because the guarded write follows the search in another command.
- `cargo check` for the Android and iOS targets runs on Linux with a stub C compiler; it checks the types, and the device preview builds the rest.
- Nothing is reported after a share, on either platform: Android never says what was done.

Limits: a note iCloud keeps only online is not found; no `NSFileCoordinator`; nothing here ran on a physical phone.

## Increment: folder completion in Settings (2026-12-26)

Owner request: the folder fields suggest the folders of the vault while a path is typed (UX-017). One command, `list_vault_folders` (60 in total), on every platform.

- One level is read at a time, when the path reaches it. Reading the whole tree first would take one provider query for each folder on Android.
- The field is a combobox of our own (`FolderInput.svelte`), not a `datalist`, whose look and behaviour differ in each WebView. The order and the matching are in `folder-suggestions.ts`.
- Suggestions are a help only: when the vault cannot be read there are none, and the field works as before.
- On Android the on-screen keyboard lies over the page and does not resize it, so there the field scrolls to the top when its list opens. iOS scrolls by itself, and a second scroll took the field out of view. The Android preview showed the list hidden behind the keyboard; `obsidian-settings.spec.ts` checks the place of the list, not a real keyboard.

## Increment: exports that are not set up open Settings (2026-12-26)

Each export depends on its own settings only (`src/lib/export-setup.ts`): the note needs a vault, the map a vault and a canvas folder. A row that is not set up says so and opens Settings at its section; closing Settings returns to the export sheet.

Decisions worth keeping:

- An empty canvas folder is "not set up" for `Export map`, no longer the vault itself. The rule is the frontend's: the native side would still write at the top of the vault. The notes folder keeps its rule, empty means the vault.
- `Save to vault` no longer opens the save dialog without a vault. The dialog is `Export Markdown…`, offered with and without one.
- Settings can open over a book, so `App.svelte` draws it outside the library. The book is not closed and gets no keys, volume keys included.
- The section is brought into view only after the export settings are read, because what loads above it would push it away.
- A quote without a vault still opens the save dialog, or the share sheet on a phone (OBS-014).

Checked with a mocked native layer in Chromium and WebKit, not on a device. Rubric v1 unchanged.

## Increment: Android system bars follow the appearance (2026-12-26)

On a phone in dark mode, Paper had white status icons and a grey band behind the gesture handle. The template's `enableEdgeToEdge()` follows the theme of the phone and leaves `isNavigationBarContrastEnforced` on. `SystemBars.kt` now sets both bars transparent, and the page tells it whether it is dark (`src/lib/system-bars.ts`).

- With three-button navigation the page now shows behind the buttons too, with no band.
- `.maestro/system-bars.yaml` shows the bars in the three appearances.

## Increment: Android insets from the shell (2026-12-26)

The Android WebView of the preview emulator reports a bottom `env(safe-area-inset-bottom)` of zero under the navigation bar, so with three buttons a tap on Appearance opened the recent apps. `ShellInsets.kt` reports the system bars and the cutout to `src/lib/shell-insets.ts`. The stylesheet reads `--inset-*`, the larger of the two sources; use these and not `env()`. The on-screen keyboard is left out on purpose.

## Increment: cloud books arranged like local ones (2026-12-27)

A cloud card was arranged by title and author alone: the backfill reads series, date and sort names from the EPUB, but the outbox never staged them. So on another device a series fell apart, sorting by date had nothing to sort, and one author had two groups, "Sontag, Susan" for the book on the device and "Susan Sontag" for the one in the cloud.

- A run now adds the description of the held books to the journal (`describeBooks`, see `docs/sync.md`). The device that holds the books must synchronize once with this version before the others see it.
- Versions of a book compete only when title or author differ. Everything else is a file name or a fact read from the same bytes.
- `arrangeLibrary` uses one sort name per author for the whole library.
- The library, the full-screen dialogs and the book map paint a strip of page behind the transparent status bar, so scrolled text no longer runs under the clock.

Checked with a mocked native layer in Chromium and WebKit, not on a device. Rubric v1 unchanged.

## Increment: system bars hidden while reading (2026-12-28)

The page of the book hides the Android system bars and the iOS status bar; they come back with the controls (bible §2, owner decision 14).

- The book is laid out with `--reading-inset-*`, the edges covered while the bars are hidden, so it does not move when they return. `--inset-*` is for everything else.
- iOS gives no such value: a top safe area up to 40 px is read as a status bar, a larger one as a cutout.
- New command `set_status_bar_hidden` (63 commands), for iOS only; Android uses `MinimaSystemBars.hide`.
- `.maestro/immersive-reading.yaml` shows the page before, during and after the controls, on both platforms.

Not tried on a physical device. Rubric v1 unchanged.

## Work remaining

Native IPC and migration validation; semantic chapter/typography verification on real books; Obsidian native dialog/IPC and merge validation; mobile export; cloud sync and credentials; mobile validation; lockfiles and reproducible builds. See [architecture](docs/architecture.md), [PoC](docs/poc.md), [roadmap](docs/roadmap.md) and [development setup](docs/development.md).

## Status (2026-12-09)

Previous HEAD `a9d0126` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48180818575) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48180830917), validating the native binary transport in automated tests. Added a bounded sync coordinator and native composition for journal, outbox, immutable publication preparation and provider transports. The coordinator defers remote access while capture is incomplete, rejects overlapping cycles on the same instance and releases the guard on failure. New regression tests are included, pending CI. No UI, scheduler or cloud traffic enabled; consent, secure credentials and remote materialization are still required.

### Roadmap progress rubric v1 (estimates, not time estimates)

Baseline: `a9d0126` with green CI. Current: coordinator increment in this commit, CI pending. Each phase has equal-weight acceptance criteria scored 0 (absent), 0.5 (implemented in part or not yet verified), 1 (criterion verified within its stated scope). Do not count unvalidated implementation as complete; physical-device/live checks are distinct criteria. Retain the same criteria and weights in future updates. MVP phase weights total 100%; overall roadmap weights MVP 85%, post-MVP DRM 15%. DRM feasibility from the spikes is tracked only in phase 6, not an MVP dependency.

| Phase | MVP weight | Criteria (baseline → current) | Baseline | Current |
| --- | ---: | --- | ---: | ---: |
| 1 Spikes | 15% | EPUB/CFI/isolation automated checks 1→1; Dropbox probe & OAuth feasibility 0.5→0.5; WebDAV concurrency probe live 0.5→0.5; Obsidian export feasibility across OS 0.5→0.5 | 62.5% | 62.5% |
| 2 Reading core | 20% | SQLite library/state automated checks 1→1; adaptive semantic chapter time incl. swipes 0.5→0.5; typography/navigation/resume on real EPUBs 0.5→0.5; native runtime migration validation 0→0 | 50% | 50% |
| 3 Highlights/export | 15% | stable native highlights on device 0.5→0.5; managed Markdown merge automated checks 1→1; desktop vault runtime 0.5→0.5; mobile export 0→0 | 50% | 50% |
| 4 Sync | 30% | causal journal/CAS tests 1→1; provider adapters/native journal transport tests 1→1; durable capture/repository tests 1→1; immutable transfer/native binary tests 1→1; bounded capture/transfer/reconcile composition 0→0.5; authorized configuration/secure auth 0→0; remote materialization/conflict UX 0→0; live providers/selective downloads 0→0 | 50% | 56.25% |
| 5 MVP validation/packaging | 20% | Linux automated compile/tests 1→1; Linux runtime/package 0→0; Android runtime/package 0→0; iOS runtime/package 0→0; reproducible lockfiles/builds 0→0 | 20% | 20% |
| 6 Post-MVP DRM | excluded | LCP feasibility/licensing 0→0; LCP integration/validation 0→0; Adobe feasibility/licensing 0→0; Adobe integration/validation 0→0 | 0% | 0% |

Weighted MVP: 45.875% → 47.75% (+1.875 pp). Overall including DRM: 38.99375% → 40.5875% (+1.59375 pp). Rubric introduced here; historical values before baseline are not claimed. No device or live provider validation inferred from CI.

### Increment: remote highlight projection (2026-12-09)

Parent `064a79a` introduces the bounded coordinator; its CI is in progress (push 48235050430 and PR 48235055781). Added a pure highlight projection and read-only persistent repository plan. Applies only unambiguous causal heads for a live book, retains local divergence and conflicts, preserves local reading position/pace, and returns observed-version updates for a future atomic transaction. Pending outbox snapshots defer planning. Six regression tests added; new CI pending. No reader database writes or production sync enabled by this increment.

Rubric v1 unchanged (previous snapshot `064a79a` → this commit). Only phase 4 remote materialization/conflict UX changes 0→0.5 for partial implementation; the coordinator remains 0.5 pending verification. Criteria and weights remain as above.

| Phase | Previous | Current | Delta pp |
| --- | ---: | ---: | ---: |
| 1 Spikes | 62.5% | 62.5% | 0 |
| 2 Reading core | 50% | 50% | 0 |
| 3 Highlights/export | 50% | 50% | 0 |
| 4 Sync | 56.25% | 62.5% | +6.25 |
| 5 MVP validation/packaging | 20% | 20% | 0 |
| 6 Post-MVP DRM | 0% | 0% | 0 |
| MVP weighted | 47.75% | 49.625% | +1.875 |
| Overall incl. DRM | 40.5875% | 42.18125% | +1.59375 |

Next: implement the atomic native reader-state/journal transaction with outbox and state guards, suppressing echo operations; then materialize metadata/bytes, enable authorized provider configuration and validate on real providers/devices.


### Increment: atomic native highlight application (2026-12-09)

Parent `c4b443e` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48235303357) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48235308305); coordinator parent `064a79a` passed [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48235055781). Added a native transaction and typed repository bridge for already-persisted reading states: revision, empty outbox and reader snapshot guards; journal/device identity unchanged; observed versions and state persisted together; trigger echo removed within the transaction. Rust regression test covers rejection, atomic application, replay and subsequent local capture. New CI pending. No UI or network activation. Missing reader rows and stale in-memory reader sessions still require orchestration.

Rubric v1 unchanged: bounded coordinator 0.5→1 (automated CI verified); remote materialization/conflict UX stays 0.5 (partial, new CI pending). Phase 4: 62.5%→68.75% (+6.25 pp); phases 1/2/3/5/6 unchanged at 62.5/50/50/20/0%. Weighted MVP 49.625%→51.5% (+1.875 pp); overall including DRM 42.18125%→43.775% (+1.59375 pp).

Next: verify this CI, handle absent reader rows and reader-session coordination before enabling application; then book metadata/bytes and conflict UX.


### Regression coverage: atomic highlight application (2026-12-09)

Concurrent HEAD `1211f4b` already implemented the planned transaction. Retained it and added a forced SQLite journal-update failure to verify rollback of reader state, document revision and outbox echo; added TypeScript regression cases for rejected application, successful acknowledgement without duplicate highlight operations, and pending local edits. CI for the parent was in progress at start (48236536405 and 48236542711); new tests not yet executed. Rubric v1 and estimates unchanged from parent (MVP 51.5%, overall 43.775%; phase 4 68.75%). No production sync enabled. Next: verify CI, then missing reader rows and active-reader coordination.


### Increment: guarded creation of missing reader states (2026-12-09)

Parent `97f7830` passed [push/PR CI](https://github.com/paolo-santucci/minima/actions/runs/48236645404) and [second run](https://github.com/paolo-santucci/minima/actions/runs/48236639390). Native highlight application can now create a missing reader row for an existing local book with an explicit absence guard, default local position/pace, atomic observed-version update and echo suppression. It refuses missing books, concurrent row creation and pending outbox work. The TypeScript repository exposes an explicit missing-state path; callers must first check legacy migration and exclude active readers. Added Rust and TypeScript regression coverage; new CI pending. No UI or network activation. Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, MVP 51.5%, overall 43.775%; all deltas zero, remote materialization remains partial. Next: reader-session and legacy migration coordination, then metadata/bytes and conflict UX.


### Increment: migration-aware inactive highlight materialization (2026-12-09)

Parent `97a98a3` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48254081998) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48254094251). Added a persisted-state lookup that distinguishes genuine absence from a default state and performs conditional legacy migration before materialization. A per-book in-process lease excludes simultaneous reader sessions and projection; the materializer holds it across asynchronous lookup and atomic application, defers on contention and releases on failure. Eight regression tests added; new CI pending. This is a composition boundary: the App must acquire the same lease before loading a reader and release it only after pending saves settle; no UI or production sync is enabled. Cross-process safety remains with native CAS guards.

Rubric v1 unchanged (previous → current): phases 1–6 62.5→62.5 / 50→50 / 50→50 / 68.75→68.75 / 20→20 / 0→0%; MVP 51.5→51.5%; overall including DRM 43.775→43.775%; all deltas 0 pp. Materialization/conflict UX remains partial. Next: integrate the shared lease into reader lifecycle and ensure queued saves settle before release; then book metadata/bytes and conflict UX.


### Increment: reader lifecycle and save-drain lease (2026-12-09)

Parent `9ff03e0` passed [CI run 48256192789](https://github.com/paolo-santucci/minima/actions/runs/48256192789) and [CI run 48256184864](https://github.com/paolo-santucci/minima/actions/runs/48256184864). App now acquires the shared per-book lease before loading/migrating state and retains it through queued saves, including failure and teardown paths. Stale callbacks cannot persist into a later session; deletion is captured before waiting for the renderer. Native inactive highlight composition uses the same gate and migration service without activating network or scheduling. Three regression tests added; new CI pending. Physical-device validation remains open.

Rubric v1 unchanged (previous → current): phases 1–6 62.5→62.5 / 50→50 / 50→50 / 68.75→68.75 / 20→20 / 0→0%; MVP 51.5→51.5%; overall including DRM 43.775→43.775%; all deltas 0 pp. Materialization/conflict UX remains partial. Next: guarded remote book metadata/bytes materialization, followed by conflict UX and authorized provider configuration.


### Increment: guarded remote book metadata projection (2026-12-09)

Parent `0c08e3e` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48277272195) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48277284576). Added a pure per-book metadata projection and read-only persistent repository plan with journal revision and pending-outbox guard. New download and causal metadata update candidates are distinguished from conflicts, tombstones, local divergence and previously observed missing catalog rows (possible cache eviction). No observed version is committed, no bytes downloaded and no catalog rows written. Seven regression tests added; new CI pending.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, MVP 51.5%, overall 43.775%; all deltas 0 pp. Remote materialization/conflict UX remains partial. Next: atomic native catalog insertion/update with verified EPUB bytes, revision/catalog/outbox guards and echo suppression; then explicit selective-download and conflict UX. No production sync enabled.


### Increment: atomic update of existing remote book metadata (2026-12-09)

Parent `83e5ec7` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48279932835) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48279944120). Added the guarded native catalog metadata update and typed persistent repository/IPC bridge for already downloaded books. The transaction verifies journal revision, empty outbox, original catalog metadata and the sole live journal head; updates only metadata and its observation, preserves immutable bytes and suppresses its own trigger echo. Ordinary metadata changes now stage an outbox snapshot. Added native rollback/guard and repository regression coverage; new CI pending. No new download, eviction, conflict resolution or production network activation.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: guarded insertion of newly selected remote EPUBs with verified bytes, explicit selective-download policy and conflict UX.


### Increment: guarded insertion of explicitly selected remote publications (2026-12-09)

Parent `43898e0` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48301351846) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48301363475). Added an explicit selected-book download repository method, existing EPUB/DRM and SHA-256 preflight, bounded native binary IPC, and an atomic catalog insertion path sharing the metadata transaction guards. A stale revision, pending outbox, existing catalog row or prior observation cannot authorize a replacement; the verified BLOB and observed version commit together without an import echo. Added Rust rollback/identity/contention and TypeScript download/acknowledgement regression tests; new CI pending. No UI, automatic download, cloud traffic or credential storage activated.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, compose the selected-download path with native library/legacy migration and explicit selective-download/conflict UI; then authorized provider configuration and live validation.


### Increment: migration-aware selected download composition (2026-12-09)

Parent `a0a67f6` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48329408611) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48329425169). Added a targeted migration-aware catalog lookup and explicit selected-download materializer, sharing the reader gate with native highlight composition. Existing native/legacy books do not request remote bytes; a failed migration, contention or conflict does not authorize an overwrite. Native factory uses the scoped binary provider adapter; native CAS remains authoritative across processes. Nine regression tests added, not yet executed at commit creation. No UI, scheduler or production cloud access enabled.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, expose read-only remote catalog and explicit selection/conflict UX, then authorized provider configuration and live validation.

### Increment: read-only merged remote catalog (2026-12-09)

Parent `b245aa5` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48341931601) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48341945881). Added a revision-tagged, read-only remote catalog from the last merged journal, preserving every causal book head, tombstones, conflict status and locally observed version. Pending outbox work defers the listing; no publication bytes, provider request or durable write occurs. Two repository regression tests cover mixed catalog states, supersession, pending edits, unchanged storage and empty journals; new CI pending. No UI or network activation.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: compose catalog entries with local availability and explicit selection/conflict presentation, then authorized provider configuration and live validation.

### Increment: read-only catalog availability (2026-12-10)

Parent `003fc2e` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48417864468) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48417891337). Added an advisory native catalog composition joining the merged journal with native metadata and legacy IndexedDB keys without reading EPUB bytes or migrating data. Only unobserved live remote-only entries are offered for explicit selection; conflicts, tombstones and previously observed absences remain visible but ineligible. Storage failures propagate; pending capture defers the listing. Four regression cases added; new CI pending at commit creation. No UI, download, cloud traffic or credential activation.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, add explicit catalog selection/conflict presentation using this advisory model and guarded download, then authorized provider configuration and live validation.


### Increment: revision-bound explicit catalog selection (2026-12-10)

Parent `45dca81` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48477783818) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48477790596), frontend and linux-native jobs. Added a pure catalog selection contract that binds an eligible live publication to its displayed revision and causal head. The migration-aware materializer forwards this selection to the persistent repository; stale revisions, changed heads or mismatched identities defer before provider reads, while native CAS remains authoritative after transfer. Regression cases cover eligibility, forwarding, stale/mismatched requests, unchanged storage and valid selection. Existing direct guarded download remains compatible. New tests are pending CI; no local runner available through the connector. No production UI or provider activation.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: connect explicit selection and conflict presentation to the UI with authorized provider configuration and live validation.

### Increment: native read-only remote catalog presentation (2026-12-10)

Parent `f880074` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48485153954) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48485162236), including frontend checks, unit tests, build, browser E2E and Linux Rust tests. Added a native-only, explicitly opened read-only catalog panel in the library. It presents separate local availability and causal status, all conflicting versions and deletion records, and pending/empty/error states. Refresh reads the local merged snapshot only; no provider contact, download, conflict resolution or credential activation. Four regression cases cover presentation of remote eligibility, previous observation, legacy/native copies, conflicts and tombstones. New tests are pending CI; no local runner is available through the connector. Native runtime UI validation remains open.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: connect explicit revision-bound selection to authorized provider configuration and guarded download, and implement conflict resolution separately.


### Increment: revision-bound explicit book conflict planning (2026-12-10)

Parent `5e801b3` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48492133577) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48492140082), frontend checks, unit tests, build, browser E2E and Linux Rust tests. Added a pure explicit book conflict resolution plan and a read-only persistent repository entry point: only the selected current head and the complete reviewed head set at the displayed revision can form a causal change; pending local edits, stale selections and parent-limit overflow defer. Selecting a deletion produces only a tombstone proposal. No journal, observed mapping, local bytes or provider is modified. Four domain regression cases and one repository regression case added; CI pending at commit creation, no local repository runner through the connector. Native atomic resolution and explicit UI confirmation, secure provider configuration and live validation remain open.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: atomic native resolution with outbox and local catalog guards; authorized provider configuration and selective download activation remain gated.


### Increment: atomic live conflict resolution for an existing catalog row (2026-12-10)

Parent `89fc9c0` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48493036359) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48493041957): 129 frontend unit tests, 4 browser E2E and 19 Linux Rust tests. Added a guarded native transaction entry point and typed persistent repository operation for an explicitly reviewed live book conflict on an already observed local catalog row. The native validator requires an exact single-operation append with all current heads and the selected metadata; revision, empty outbox, expected catalog row and unchanged unrelated observations remain atomic guards. No physical deletion, remote-only resolution, download, UI activation or network access. Added TypeScript and Rust regression cases for stale and incomplete reviews, tombstones, divergence, pending changes, rollback and echo suppression. New tests not executed locally; CI pending. Complexity tooling unavailable through connector.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, add explicit confirmation and catalog coordination, handle remote-only and deletion decisions independently, then authorized provider configuration and selective download activation.


### Increment: reader-safe local conflict coordination (2026-12-10)

Parent `353e182` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48495036791) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48495043067), including frontend type checks, unit tests, build, browser E2E and Linux Rust tests. Added a displayed-revision conflict selection contract for previously observed native books and a local-only resolver that acquires the shared reader lease, reads current native metadata without migrating or loading EPUB bytes, and holds the lease through the guarded transaction. Absence, active readers and rejected reviews defer; storage failures propagate. Ten regression cases cover eligibility, selection completeness, metadata forwarding, reader exclusion, contention and failure cleanup. New tests are pending CI; no local repository runner or complexity measurement available through the connector. No confirmation UI, deletion, download or provider activation.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, wire explicit confirmation and refresh into the native catalog panel, then handle remote-only/deletion choices separately and authorized provider configuration.

### Increment: explicit native catalog conflict confirmation (2026-12-11)

Parent `20514b8` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48578996955) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48579018406), including frontend type checks, unit tests, build, browser E2E and Linux Rust tests. Added a separate review/confirmation step for eligible live versions, bound to the displayed revision and head set. Native resolution uses the existing reader lease and guarded transaction; library metadata is updated from the committed result, and the catalog is refreshed after success, deferral or failure without retrying the mutation. Deletion and remote-only choices remain read-only. Added two browser E2E scenarios with simulated native IPC covering cancellation, successful resolution and rejected review; they are not native-runtime tests. New checks pending CI; local dependency runner and complexity measurement unavailable through connector.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, then remote-only and deletion decisions independently, authorized provider configuration and selective download activation.


### Increment: atomic remote-only live conflict resolution (2026-12-11)

Parent `9289fb5` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48678053373) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48678064444); frontend checks, unit tests, build, browser E2E and Linux Rust tests succeeded. Added a separate journal-only native transaction and typed repository/IPC operation for explicitly reviewed live conflicts on unobserved remote-only publications. It preserves all observations, refuses a current native catalog row, pending outbox work, stale revision, incomplete head review and tombstone selection, and commits only the causal append. No EPUB download or deletion, local observation, UI or provider activation. Two TypeScript and one Rust regression tests added, not executed locally; new CI pending. Local runner and complexity measurement unavailable through connector. Caller must still exclude legacy copies and active readers before exposing this operation.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, add migration-aware remote-only conflict coordination and explicit UI review; handle deletion separately and authorize provider configuration.

### Increment: reader-safe remote-only conflict coordination (2026-12-11)

Parent `8389181` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48688699077) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48688706411); frontend type checks, unit tests, build, browser E2E and Linux Rust tests succeeded. Added a remote-only conflict resolver and native composition using the shared reader lease and read-only native metadata/legacy key checks. Possible local copies and active readers defer; rejected atomic reviews require fresh confirmation; errors propagate and leases are released. No migration, EPUB reads, local observation, UI or provider activation. Seven TypeScript regression cases added; not executed locally, new CI pending. Local runner and complexity measurement unavailable through connector. Legacy absence is advisory across storage systems; native CAS remains authoritative for native rows.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, add explicit remote-only conflict selection/confirmation UI with fresh review after deferral; handle deletion separately and authorize provider configuration.

### Increment: explicit remote-only conflict confirmation (2026-12-11)

Parent `b77d159` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48730602723) and [PR CI](https://github.com/paolo-santucci/minima/actions/runs/48730608644), including frontend checks, unit tests, build, Chromium/WebKit E2E and Linux Rust tests. Extended catalog selection to unobserved remote-only live conflicts and bound confirmation to the reviewed local/remote scope. The native remote resolver is invoked only after explicit confirmation; successful journal resolution refreshes the catalog without adding a local book. Rejected reviews refresh without retry; deletion and possible legacy copies remain ineligible. Two unit and two simulated native IPC E2E cases added, not executed locally; new CI pending. No network activation, download or deletion. Local test runner and complexity measurement not available through the connector.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, address explicit deletion/eviction policy and conflict UX, then authorize provider configuration and live validation.


### Increment: explicit remote-only tombstone transaction (2026-12-11)

Parent `f484d02` passed [push CI](https://github.com/paolo-santucci/minima/actions/runs/48762036120): frontend type checks, unit tests, build, Chromium/WebKit E2E and Linux Rust tests. Added explicit live/deletion intent to the remote-only repository, typed IPC and native causal append validator; local conflict resolution remains live-only. A reviewed tombstone can be recorded only for an unobserved absent publication at the same revision with an empty outbox and unchanged observations; no physical deletion, eviction, download or network request is performed. New TypeScript and Rust regression cases cover intent mismatch, stale/incomplete review, missing payload, contention and observation preservation. UI and reader/legacy coordination for deletion remain gated; existing UI defaults to live. Tests written before production changes but not executed locally; new CI pending, complexity measurement unavailable through connector.

Rubric v1 unchanged: phases 1–6 62.5/50/50/68.75/20/0%, weighted MVP 51.5%, overall 43.775%; all deltas zero, remote materialization/conflict UX remains partial. Next: verify CI, add explicit deletion confirmation and separate cache eviction policy, then authorized provider configuration and live validation.

### Increment: received highlights and notes reach the book (2026-12-26)

Reported from the first real use with Dropbox, an Android phone and the desktop app: highlights and notes did not cross. Three defects in the step after the journal had converged, each reproduced by a test before the fix. A book open in the reader was skipped and nothing applied it later; `ReaderSession.lend` now lends it to its projection and the open page and map show what arrived. A book downloaded from the cloud opened without the highlights already in the local journal; opening a book now applies them first (`projectReceived`). The same EPUB imported on two devices under different file names was a book conflict that blocked every highlight; such versions are now merged. See [docs/sync.md](docs/sync.md#foreground-projection-stage). Which of the three the report hit is not known, and no device or live provider run has been made for this change.

### Increment: a cloud book downloads with local edits staged (2026-12-26)

Reported from an Android e-ink device, build 31: a tap on a cloud book sometimes ended with "Some changes are not synchronized yet", and worked after a synchronization. The native install requires an empty outbox, any reading or import stages a row in it, and the tapped download was the one install path that did not capture first. `nativeCloudDownloadParts` now drains the outbox into the local journal before its review and reviews again, up to three times, when an edit arrives during the install. The native guard is unchanged. The bounded drain is shared with the synchronization cycle (`drainCapture` in `coordinator.ts`). Reproduced and covered by unit tests over a native double; not run on a device.

### Increment: merging the copies of a book (2026-12-26)

Reported from two devices: a device with books of its own was connected, and two books then showed twice. The identity is already the SHA-256 of the file, so the files differed; the owner thinks their metadata did. `Merge with the other copy` in the book actions folds the other copies into the one on this device (LIB-020). No new native command, journal format or provider request. A cloud copy is never downloaded for it: its highlights come from the journal. Removed copies leave their EPUB object in the sync folder, as every removal does (OD-3). Unit tests cover the matching, the text search, the journal read and the order of the merge; `e2e/merge-copies.spec.ts` covers the real EPUB reading over a mocked native layer. Not run on a device or with a live provider. Known limit, not new: `Remove from library` is missing from the sheet while a local edit awaits capture; the merge captures first and is not affected.

### Increment: cleaning up the cloud (2026-12-27)

The owner asked for a way to clean up "when the worst happens" and chose both a list by title and a restart, which amends OD-3: a confirmed cleanup may delete remote objects. The folder is still never listed (D18).

- `Cloud content` in Settings lists the books of the cloud by title and deletes the files of removed ones for good (LIB-018).
- `Start over from this device` rebuilds the cloud from the books held here (LIB-019). The danger is the other devices: they would merge their old history back. A restarted journal therefore carries an `epoch`. Older apps refuse the unknown key, and newer ones stop until the reader chooses what to keep.
- Cleanups are cycles of the foreground session, so admission, cancellation and status stay in one place. See [Cleaning up the cloud](docs/sync.md#cleaning-up-the-cloud).

Checked with unit tests over two simulated devices, Rust tests with a fake provider and Chromium with a fake native layer. Not run against Dropbox or a WebDAV server, nor on a device. Rubric v1 unchanged.

### Increment: import several books and stay in the library (2026-12-27)

Owner request. The file input accepts several files (`multiple`), and an import no longer opens the book (LIB-017): the shelf lists the new books, a toast counts them, and the failed files are listed with their reasons. `importFiles` runs the existing `importSelection` over the selection one file at a time, so memory stays bounded by one book, and a failure does not stop the files after it. The thumbnail used to be made by the opening that followed an import; the new `keepCover` port makes it from the publication the import has already parsed, so covers show at once and the next synchronization can upload them. The refusal texts in `strings.ts` now hold the reason alone; `importSummary` composes the notice. No native command changed: on Android wry's file chooser already returns several files when the input asks for them (read in its source, not run on a device). E2E specs open an imported book through `e2e/support/import.ts`; in `measurement.spec.ts`, `importMs` now ends when the book is on the shelf and `openMs` starts from there, so neither compares with earlier records.

### Increment: every chapter on the exported map (2026-12-27)

Owner request, which changes OBS-012: `Export map` puts every entry of the contents on the canvas, with highlights or not. A chapter without highlights weighs as much as one highlight in the radial layout, so it has a sector of its own. Consequences for OBS-013: deleting the last highlight of a chapter no longer removes the chapter's card, and an update of an older map adds the missing chapters without moving a card, so they can land out of order around the old ones; deleting the canvas and exporting again gives the clean layout. Looked at in a drawing of the JSON, not in Obsidian.

### Increment: a Synchronization page and clearer sync details (2026-12-27)

Owner request: the cloud settings and the sync pop-up were confusing. The owner approved the second round of mockups (`docs/references/mockups/sync-*`).

- Settings has one `Synchronization` row that opens a page: state, books, services, technical details (bible §6.8). `Books in the cloud` joins the former `Removed books` and `Cloud content` levels. There is no `Synchronize now` in it, by owner decision.
- The clouds are a list (`sync-services.ts`), so that another one is a kind, its texts and its fields in `SyncConnect.svelte`. Only Dropbox and WebDAV exist; the native side still needs its own adapter for a new one.
- The sync details say the state in plain words, one action and the facts (`sync-overview.ts`), and list the choices that wait (`sync-choices.ts`). The former `Synchronized books` list is gone: evicting and removing are in the book actions sheet, verifying a remote copy is in the technical details.
- Changing cloud asks once: the connect page names what is replaced and what is sent, and `Connect` switches. The disclosure is unchanged, version 4.

No native command, journal format or provider request changed. Unit tests and Playwright over a mocked native layer; not run on a device or with a live provider. Rubric v1 unchanged.

### Increment: a menu for each export (2026-12-27)

Owner request. Settings keeps the vault folder on its first page and gives `Book note`, `Book map` and `Quotes` a menu each, in the levels the Synchronization menu introduced. The menus that write to the vault are disabled until one is chosen; on Android and iOS quotes are shared, so theirs always opens. The export settings are now read once when Settings opens, not each time its first page is drawn, so an edit is still there on the way back. Consequence on a computer without a vault: the templates of `Export Markdown…` cannot be edited until a vault is chosen. Checked with unit tests and in Chromium with a fake native layer; the Maestro export flow was adapted and not run.

### Increment: no encryption question in TestFlight (2026-12-27)

Owner request. App Store Connect asked about encryption at every build. `Info.ios.plist` now declares that the app uses only the encryption of iOS, and two changes make that true: `reqwest` takes TLS from Secure Transport on iOS (`native-tls`), and the bundle gets zip.js without its ciphers, which minima never used. Declaring it with `rustls` in the package would have been wrong.

The cost is TLS 1.3: Secure Transport stops at 1.2, so from iOS a WebDAV server that accepts only 1.3 looks offline. The way out, if a reader needs it, is a transport over `URLSession`, or `rustls` again with the French declaration. See [Encryption declaration](docs/store-release.md#encryption-declaration). Not run on a device or with a live provider. Rubric v1 unchanged.

### Increment: longer titles when grouped by author (2026-12-28)

Owner request. Grouped by author, a card no longer repeats the author under the title, and the title may take three lines instead of two. Folder cards keep their count and two lines; the other groupings and the folder screen are unchanged. In this grouping a co-author is named only in the book actions sheet. Titles shown whole were tried first and found too long. Checked in Chromium with a fake native layer, not on a device.

### Increment: E-ink as a mode, paragraph spacing, an Appearance panel without scrolling (2026-12-28)

Owner decisions, after a discussion of automatic detection:

- **E-ink is a mode of the screen, not a third appearance.** It is a checkbox in Settings, `Display`; the Appearance panel offers Paper and Night, and with the mode on Night is the exact inverse of Paper. Nothing detects or suggests e-ink: Android has no API for it and a list of models would always be behind. `resolveAppearance` turns the theme and the mode into one of four `AppearanceName`s; ask `isEink` and `themeOf`, never compare with `'eink'`. The stylesheet has one set of rules, `data-appearance="eink"`, for both: only the custom properties differ. A stored `appearance: 'eink'` is read as Paper with the mode on.
- **Paragraph spacing** is null until the reader sets it, which keeps the book's. A value is the space above every `p`, so the wider scene breaks some books set are replaced too; books that build paragraphs from other elements do not change.
- **The Appearance panel is low and has pages** instead of `More`, in every appearance, so that the text above it shows each change. Every value is a slider between − and +, with E-ink mode on and off. `e2e/appearance-panel.spec.ts` checks, in both languages and with the system bars, that no page scrolls from 360 × 720 px and that a third of the text area or more stays in view; a new choice has to keep that.

Checked with unit tests and in Chromium. The owner then read on an e-ink device: inverted Night leaves no ghosts. The adapted `.maestro/system-bars.yaml` was not run. Rubric v1 unchanged.

### Increment: a template for the highlights (2026-12-28)

Owner request. The format of a highlight inside the book note is a setting, `obsidian.highlightTemplate` (OBS-016). No new command.

- `highlight-template.ts` owns the two rules the other templates do not have: sections (`{{#note}}`) and the quote prefix repeated on every line. They are not in the quote template.
- The default gives the same bytes as before, so an update alone changes no note. A test pins it.
- `{{export_date}}` is refused there: the managed block would change every day and no export would be `unchanged`.
- An older version refuses the new key in its native allowlist, but settings are local to a device, so no version reads another's.

### Increment: links from a note to its highlight (2026-12-28)

Owner request. `{{minima_link}}` gives `minima://highlight/<book>/<highlight>` (OBS-017). One command, `take_highlight_link` (65 in total).

- The native side only announces a link with a window event; the page takes it with the command. A link that starts the application waits this way until the page is ready.
- `tauri-plugin-single-instance` (Linux only) is new. Before, a second start opened a second window on the same database; now it hands over its arguments and ends. Without a session bus the application starts normally. Dropbox on the desktop still uses loopback, not a link.
- The Android manifest filter names both hosts. A manifest generated before is refused as stale: remove `src-tauri/gen/android` and generate it again.
- The cards of the book map still have no link.
- Known limit: Android may deliver the same link again when it restores the app from the recent apps after ending its process.

### Increment: editing the metadata of a book (2026-12-28)

Owner request. `Edit details…` in the book actions edits title, authors (Calibre's notation: `&` between names, `&&` for an ampersand), year, series and number (LIB-021).

- The EPUB is never touched, because its hash is the book's identity. The edit is a patch: `metadata-edit.ts` compares the typed fields with the ones shown, so an untouched year keeps its full date and an untouched author keeps the sort name of the EPUB. New command `edit_book_metadata` (64 commands).
- Until now a received version of a book changed only title, author and file name of the row, and the other facts were always read from the EPUB. `journal_catalog.rs` now writes all of them, on every path that applies a version. A new path that applies a version has to call it.
- The outbox payload of an edit has a `description`; the trigger on `books` still stages only three fields. Journal format unchanged. A device with an older version keeps the edited facts in its journal, but shows on its books only the title and the author.
- Two versions of a book are now equivalent only when date, series and number agree too, otherwise a merge would drop one of two edits silently. The version choice in the sync details shows those facts.
- Limits: a book that is only in the cloud, and the browser preview, offer no edit. Covers and the other fields are not editable.

Checked with unit tests, Rust tests and Playwright over a fake native layer. Not run on a device or against a live sync folder. Rubric v1 unchanged.

### Increment: selecting text across pages (2026-12-28)

Owner report: a selection could not be dragged to the next page, and the page slid sideways while selecting. Traced on the hosted emulator and simulator:

- The paginator took the touches that move a selection for a swipe, and dragged the page. The engine now keeps those touches from it, also while a handle passes over the other and the selection is empty for a moment.
- The browser scrolls the paginator's box to follow a selection. The engine puts it back in the scroll event, before the frame is drawn.
- A touch the browser takes over ends in `touchcancel`, which the paginator ignores, so the page could stay between two pages. It now settles.
- iOS takes the text down to the end of the chapter when the finger is below the last line. A dragged end that leaves the page goes back to where it was.

An end held for 800 ms at the last or first word of the page turns it (`selection-turn.ts`, bible §6.4). The finger's place is not used: Android sends the page no event while a handle is dragged, only a `contextmenu` when it is let go. While text is selected a swipe does nothing. `.maestro/selection.yaml` replays the gestures. Rubric v1 unchanged.

### Increment: a full share sheet on iPhone (2026-12-28)

Reported from an iPhone: the share sheet opened as a narrow panel with its content cut off, from the export sheet and from a quote. Presented from tao's view controller, the sheet of iOS 26 opens at the right size (375 × 560 on the simulator) and then takes a landscape one (856 × 402), of which an upright iPhone shows a strip. A popover source, a preferred size and the page sheet style made no difference; a plain controller in a window of its own did, so `ios_sheets.rs` presents the sheet from one and removes the window when the sheet closes. What in tao causes it is not known. The iOS preview ran on `macos-15`, an older SDK than the release, so it could not show this: it now uses `macos-26`, as `store-release.yml` does, and `.maestro/share-sheet.yaml` opens the sheet twice. Seen on a simulator, not on a device; iPad was not looked at. Rubric v1 unchanged.

The same change fixes two defects of the E-ink book map, found by a test that failed on WebKit. A list measured again, as when the chapters' first words arrive, went back to the current chapter and undid a page turn. The first words were never read when the controls opened before the book had finished loading.

### Increment: selecting text on e-ink (2026-12-28)

Owner report from the Bigme, build 41: a selection is slow to start, seems not to move while it is dragged, and then takes the whole next page at once. On iPhone it works. No trace from the device: the causes below are read from the code and the report.

- The selection had the system's pale tint, a grey that a fast e-ink refresh drops. E-ink mode now inverts selected text (`readerCSS`).
- The selection bar moved with every change of the selection, each time a refresh of the panel. In E-ink mode the engine reports a dragged selection only when it is let go, or after 1 s of rest (Android does not always tell of the release).
- After a turn the finger still lies at the corner, so the selection took all of the new page. On every device it now takes the first word there, and nothing more until the finger comes away from the line of the turn (`restsAfterTurn`). On the emulator the last move of the handle still took the page, because Android tells of it with or after the release; the end is now corrected at the release too, and for 300 ms after it. Known limit: Android hides the handles of a selection that a script has set, so a finger let go at the corner right after the turn leaves the passage without handles; one that moves on before letting go has them.

The work of one selection change is not the cause as far as measured: with Chromium slowed six times and a chapter of 600 paragraphs, no task passed 50 ms. The panel itself was not tried. `.maestro/selection-eink.yaml` replays the gestures with E-ink mode on. Rubric v1 unchanged.

### Increment: the Flathub id on Linux (2026-12-29)

Flathub writes the hyphen of the GitHub account as an underscore, so the id of the Flatpak is now `io.github.paolo_santucci.minima`. The stores keep `io.github.paolosantucci.minima`, which cannot change after the first upload. The Tauri `identifier` keeps it too, on every platform: the Tauri CLI refuses an underscore there, also from a `tauri.linux.conf.json`. So inside the sandbox the data directory still has the store id. The single-instance plugin takes its D-Bus name from the identifier unless told otherwise; it now gets the Flatpak id (`FLATPAK_ID` in `lib.rs`), because a sandbox may own only names under its own id, and because an old and a new bundle must not answer for each other. A test holds it equal to the manifest.

An installed Flatpak keeps its library under the old id. The commands to copy it are in [packaging/flatpak/README.md](packaging/flatpak/README.md#keep-the-library-of-an-older-bundle), and a test runs them as written.

Not ready for Flathub: its linter refuses `--socket=session-bus`, which the manifest still grants. Rubric v1 unchanged.

### Increment: feedback from Settings (2026-12-29)

Owner request. `Send feedback`, the last row of Settings, opens an email to `apps@paolosantucci.com` with the version, the system and the device already written (bible §6.8). One command, `open_feedback_email` (66 in total). No server and no new dependency to download: `libc`, already in the tree, is now named for Android and iOS.

- The email never names a book, and minima sends nothing itself, so the privacy manifest does not change.
- The build number comes from the configuration the release workflow passes (`versionCode`, `bundleVersion`). Linux packages have none.
- iOS gives the identifier of the model, such as `iPhone17,1`, not its name. On Linux the system is read from `/run/host/os-release` inside a Flatpak.
- Only Android always says when no email app opened. The address is therefore always written in the row.

### Increment: a Ko-fi link (2026-12-29)

Owner request, as in Métra. `Support the project`, under the feedback row, opens the Ko-fi page of minima in the browser (`open_support_page`, 67 commands). The README, the Sponsor button of GitHub and the site have the same link. Nothing is unlocked and nothing loads from Ko-fi inside the app.

The row is drawn on every platform. Apple restricts links to payments outside in-app purchase in most countries (guideline 3.1.1) and allows optional gifts between people (3.2.1 vii); which one a review applies is not known. The payments policy of Google Play was not read. Rubric v1 unchanged.

### Increment: Cancel works through the whole connection (2026-12-31)

Reported by a user: `Cancel` did nothing on the waiting page after a Dropbox activation that failed. The cancel reached only the wait for the browser. Later steps show the same page and ignored it: the token exchange (up to 60 s) and the verification of the folder. A WebDAV connection could not be cancelled at all, and a tap while the former setup was being disconnected was lost, so the browser still opened.

- `sync_cancel.rs` holds one signal for each setup; `cancel_sync_connect` raises it. A cancel wins until the activation, and a credential already written is then deleted. A cancelled verification is not recorded as failed.
- The verification runs as its own task: a cancel stops waiting for it, and it still deletes its probe object.
- `SyncConnect.svelte` remembers the tap, so nothing that has not begun begins. It also gives the form back at once, without waiting for the native side. This is a protection, not a cause that was found. When the native side ends, the settings are read again; a connection made before the cancel arrived is shown.

Each case was reproduced by a failing test first. **The report itself is not explained.** The user then said that Dropbox, in the browser, refused the account because the app had reached its limit of users: most likely no link came back, so minima was still waiting for the browser, where the cancel already worked. `.maestro/sync-cancel.yaml` cancels three sign-ins left in the browser (return by launcher, by Back, after 70 seconds) and passes on the Android emulator with a debug build (run 52936307487). Not run on a phone, with a release build or against Dropbox. Rubric v1 unchanged.

### Fix: selection handles in hyphenated text on Android (2026-12-31)

Owner report with a screenshot. When a selection began at the first word of a paragraph with hyphenated lines, Android drew the start handle at the last hyphen of the paragraph, even with one word selected, and a drag then went wrong. Reproduced on the emulator. The reading styles now put an empty, isolated `::before` in each paragraph (`HANDLES_CSS` in `src/lib/typography.ts`); a floated or absolute one does not help, and word joiners in `content` do but break drop caps. `e2e/paragraph-marker.spec.ts` checks that no line moves. WebKit does not have the fault and any `::before` there takes the drop cap away, so the rule leaves WebKit out.

Not fixed: when a selection ends exactly at a hyphen, Android draws the end handle at the start of the next line. That is the same place in the text, and only turning hyphenation off would move it. Rubric v1 unchanged.
