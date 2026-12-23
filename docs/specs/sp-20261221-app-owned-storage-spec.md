# [SP-SPEC] App-owned sync storage: withdraw remote discovery, add cover objects

```yaml
# metadata
project: minima
version: 1.0.0
supersedes: "parts of docs/specs/sp-20261218-library-export-settings-spec.md and docs/specs/archive/sp-20261220-library-remote-discovery-spec.md, listed in section 2"
context-priority: high
```

**Date**: 2026-12-21
**Status**: approved by the owner, 2026-12-21
**Plan**: [re-plan](../plans/lp-20261221-app-owned-storage-replan-plan.md), step R0
**Amends**: [MIN-SPEC-001](../Minima-Specification.md) (edited in the same change), the [library, export and settings delta](sp-20261218-library-export-settings-spec.md)
**Code baseline**: `f01257b` (main after PR #54)

---

## 1. Decisions

| ID | Decision | Date |
|---|---|---|
| D18 | The sync folder is minima's own storage. Only minima writes there; the user does not add, rename or delete files in it; minima never lists the folder and never reads a file it did not write. | 2026-12-21 |
| OD-1 | A book's cover travels with the library: the device that publishes a book uploads its cover thumbnail as an object of its own, and other devices download it with the metadata that fills the library view (LIB-016, §4). | 2026-12-21 |
| OD-2 | `sources` in a journal written by a development build is ignored when read and never written. The journal stays version 2. | 2026-12-21 |
| OD-3 | `Remove from library` publishes a tombstone and deletes no remote object; `Restore` in Settings clears it. Cleaning up unreferenced objects is post-MVP. | 2026-12-21 |
| OD-4 | If minima's object is missing at the provider, the download fails with the existing notice. No listing and no repair pass. | 2026-12-21 |
| OD-5 | Closed as not applicable: "force full listing" and "weak or missing WebDAV ETag falls back to date and size". Both concerned listed files only: the journal still requires a strong ETag (DAV-002). | 2026-12-21 |
| OD-6 | A missing or unreadable cover object is asked for again after one day, not seven: a device that syncs before the other has uploaded the cover would otherwise keep the typographic cover for a week. | 2026-12-22 |

### 1.1 Questions for the owner before R1 (all four recommendations accepted by the owner, 2026-12-21)

| ID | Question | Recommendation |
|---|---|---|
| Q1 | Covers in the disclosure: a category of their own, or part of "referenced EPUB files"? | A fifth category, `book-covers`, after `referenced-epub-files`. Each kind of content that leaves the device is named on its own, and the order stays fixed. |
| Q2 | Journal shape without `sources`: omit the key, or write `"sources": []` so builds from PR #48 to now can still read new journals? | Omit it. Those builds were never released; the readers in this change accept a book value with or without the key (§5.2). |
| Q3 | Development libraries hold books that were published without a minima copy (exception A, or deferred by the 50-copy bound). After this change nothing uploads them, so other devices cannot download them (OD-4). | Start UT-1 with a new, empty test folder and a fresh library on each device; no repair code. A device that still holds such a book can export and re-import it. |
| Q4 | Keep the one-slot download command with progress and cancel (`download_remote_object`, `cancel_remote_download`), or fall back to the older generic binary read? | Keep them. The generic read has no slot, progress or cancel, which LIB-012 requires. |

## 2. What is withdrawn

| Requirement or text | Where |
|---|---|
| LIB-008 remote discovery; LIB-009 extraction over ranged reads; DAV-005; the "discovery reads" of §11.4 | MIN-SPEC-001 §5.4, §11.3, §11.4; delta §3.1, §3.2, §6.2 |
| LIB-002 provisional identity and linking; journal `sources` | MIN-SPEC-001 §5.1, §10.3.1; delta §3.1, §6.1 |
| A3 (`Unsupported` cards), A4 ("never changes the user's files"), the "No remote copy" state, the 2026-12-20 note on re-uploading a copy | delta §1.1, §3.5 |
| Publication exception A and the 50-copy bound; source fallback | remote discovery specification §5.4; `publications.ts` |
| The `Sync folder` and `Titles and covers` status rows, the "folder holds more books" banner, `N books still to catalogue` | bible §6.6, §6.8 |
| The sentence of disclosure version 3 about a disappearing file, and the `remote-library-discovery` category | delta §6, bible §10 |
| AC-17, AC-18; AC-20 and AC-32 rewritten | MIN-SPEC-001 §18.2 |
| Remove from library deleting the minima object (LIB-013 as of 2026-12-18) | MIN-SPEC-001 §5.1; delta §11.2 (OD-3) |

Stays: import, the content-addressed EPUB object, publication after verification with exception B, cloud cards for journal books not on this device, tap to download with one slot, progress and cancel, journal v2, schema v3 to v5, grouping, sorting, series folders, progress and finished marks.

## 3. Requirements after this change

The edited text is in MIN-SPEC-001; this section names it.

- **LIB-001.** Books enter by import only. Sync uploads the EPUB object and the cover object.
- **LIB-002.** Identity is the exact-byte SHA-256 computed at import.
- **LIB-012.** No `Unsupported` state. A missing object fails the download (OD-4).
- **LIB-013.** `Remove from library` deletes no remote object (OD-3); `Restore` makes the book live again after the next synchronization.
- **LIB-016 (new).** Cover objects (§4).
- **§10.3.** The folder is minima's own storage; object table gains `minima-cover-v1-<sha256>`.
- **§10.3.1.** `sources` ignored on read, never written (OD-2).
- **§15.5.** minima reads only objects it wrote, by name.
- **AC-20, AC-32** rewritten; **AC-37** added for covers.

## 4. Cover objects (LIB-016)

| Item | Rule |
|---|---|
| Name | `minima-cover-v1-<sha256>`, flat, at the folder root; `<sha256>` is the book's identity, not the image's |
| Content | The device-local thumbnail bytes (LIB-003): JPEG, PNG or WebP, at most 256 KiB |
| Write | Create-only: WebDAV `PUT` with `If-None-Match: *` and the image's MIME type; Dropbox `upload` with mode `add` and `autorename: false`. A create conflict means the object exists and is recorded as present |
| When uploaded | In a synchronization, after the book's EPUB object is verified, for every held book with a thumbnail whose cover is not yet recorded as present for this destination. A failure is recorded and retried at the next synchronization; it never blocks the journal or the publication of the book |
| When downloaded | In a synchronization, after materialization, for live journal books this device does not hold and has no thumbnail for; at most 200 per run, one at a time, each read at most 256 KiB |
| Validation | The bytes are decoded by the rule of `cover_thumbnails` (magic bytes, decode, size). Invalid bytes are dropped and the typographic cover stays |
| Store | The existing `cover_thumbnails` table, **insert if absent**: a downloaded cover never replaces a thumbnail this device made. A live sole-head journal book is stored without a catalog row, and its cloud card reads the thumbnail; a removed book or a book that is neither visible in the catalog nor live in the journal is refused as `not-projected` |
| Missing | A 404 (WebDAV) or `path/not_found` (Dropbox) is recorded with its time; the cover is asked again at most once a day (owner decision 2026-12-22; was 7 days) |
| Never | Listed, repaired, deleted (also not by `Remove from library`), or referenced from the journal |
| Records | A device-local table per destination scope: book id, state (`present`, `missing`), time. No outbox trigger. Disconnecting or switching the destination clears it |
| IPC | Two native commands that read and write the store themselves, so no cover bytes cross IPC: `upload_cover_object(book_id)` and `download_cover_object(book_id)`, both gated like every provider request. The transport's object-name rule gains a third class (journal, book, cover) with its own size limit and content type |

Consent: covers are new content sent to the provider, so they are in disclosure version 4 (§6).

## 5. Data and wire changes

### 5.1 Schema version 10

One forward migration, in one transaction like version 9:

1. `DROP TRIGGER IF EXISTS remote_thumbnails_row_deleted`, `remote_thumbnails_row_retired`.
2. `DROP TABLE IF EXISTS remote_thumbnails`, `remote_object_confirmations`, `discovery_state`, `remote_files`.
3. `CREATE TABLE cover_objects` (provider, scope, book_id, state, checked_at; primary key provider, scope, book_id).

Versions 3 to 9 are applied migrations and are not edited. The migration test starts from a populated version 9 database (books, content, reading states with highlights and positions, outbox, cover thumbnails, settings and rows in every remote table): after the migration every other row is byte-identical, the outbox is unchanged, the four tables and two triggers are gone, versions read 1 to 10, a second run changes nothing, and a failure injected in version 10 leaves version 9 intact and a retry converges.

### 5.2 Journal

- Writers emit book values without `sources`.
- TypeScript (`journal.ts`) and native (`materialization_store.rs`: the 16-key check at 773-775 and the v1/v2 test at 1181) accept a book value with or without `sources` and ignore it. Every other key stays required.
- Merging keeps the union rule only for identical concurrent heads; `sources` no longer distinguishes heads.
- `journal_v2_fixture.json` is regenerated without `sources`, plus one fixture that still has it, to prove it is ignored.

### 5.3 Native commands: 58 → 49

- **Removed (11):** `discover_remote_files`, `list_remote_files`, `read_remote_range`, `download_remote_file`, `record_remote_metadata`, `link_remote_file`, `list_remote_shelf`, `read_remote_thumbnail`, `match_listed_sources`, `record_remote_object`, `cancel_remote_discovery`.
- **Kept:** `download_remote_object`, `cancel_remote_download`.
- **Added in R3 (2):** `upload_cover_object`, `download_cover_object`.

Each change touches `generate_handler!` and the `use` list in `lib.rs`, `COMMANDS` in `build.rs`, `capabilities/default.json`, the permission files, the count asserts, `scripts/native-config.test.mjs`, the Playwright mocks and `DEVELOPMENT.md`.

## 6. Disclosure version 4

- Categories, in order: `library-metadata`, `highlights-and-notes`, `per-device-progress`, `referenced-epub-files`, `book-covers` (Q1).
- No `remote-library-discovery` category, no sentence about a disappearing file.
- Validated in Rust (`sync_provider.rs`: `DISCLOSURE_VERSION`, `DISCLOSURE_CATEGORIES`, `DISCLOSURE_CATEGORIES_JSON`, `stored_consent`) and TypeScript (`provider-session.ts`), with the UI copy in `SyncSettings.svelte` and `strings.ts`.
- A stored version 3 consent reads as no consent: the user reconnects once. No migration of consent rows.

## 7. Removal inventory

From two read-only audits on `f01257b` (tauri-expert for `src-tauri/`, typescript-engineer for `src/`, `e2e/` and `scripts/`). Line numbers are at that commit; R1 and R2 recheck them.

### 7.1 Native (R2)

| File | Action | Goes | Stays |
|---|---|---|---|
| `remote_discovery.rs`, `remote_discovery/*`, `remote_discovery_commands.rs`, `remote_files_store.rs`, `remote_metadata.rs`, `remote_link.rs`, `remote_shelf.rs`, `remote_shelf_commands.rs`, `remote_path_cases.json` | Delete | all | — |
| `remote_read.rs` | Split | the listed-file reads: `ReadPort`, `Target`, `RangeRead`, `attest`, range heads, `read_range`, `download`, `transfer_file` | `DownloadedFile`, `describe`, `refusal_code`, `ObjectPort`, `transfer_object`; moved to a module named for its job, `object_download.rs` |
| `remote_read_commands.rs` | Split | `read_remote_range`, `download_remote_file`, `record_remote_metadata` | `download_remote_object`, `cancel_remote_download`, the progress channel; with the module above |
| `remote_transfer.rs` | Simplify | the extraction purpose and its pre-emption | one slot, cancel, commit, progress |
| `sync_http.rs` | Split | range reads, native listing (`native_parts`, `native_send`, `native_read`), `discovery_scope` and its use in `download_remote_object` (replaced by a gate-only check) | object reads and writes, probes, the Depth 0 folder check |
| `sync_verify.rs` | Split | the range probe | the conditional-write probe |
| `sync_provider.rs` | Split | `range_reads`; disclosure version 3 | the rest; disclosure version 4 |
| `provider_setup_commands.rs` | Split | remembering range support | connect and reauthorize |
| `materialization_store.rs` | Split | `sources` validation, `validate_remote_catalog_metadata`, `is_safe_remote_path` | the rest; tolerant book decode (§5.2) |
| `catalog_schema.rs` | Extend | — | versions 3 to 9; add version 10 |
| `bounded_xml.rs`, `epub_metadata.rs`, `cover_thumbnails.rs`, `content_store.rs`, `sync_store.rs`, `library_store.rs` | Keep | dead comments only | all |
| `lib.rs`, `build.rs`, `capabilities/default.json`, `permissions/autogenerated` | Split | the 11 commands and `RemoteDiscovery` state | the 2 kept commands, `RemoteTransfers` |

### 7.2 Frontend (R1)

| File | Action | Goes | Stays |
|---|---|---|---|
| `sync/discovery-cycle`, `source-fallback`, `source-presence`, `remote-extraction-queue`, `catalogue-run`, `sync-now`, `discovered-download`, `unknown-book`; `lib/listed-sources`, `remote-extraction`, `remote-extraction-fixtures`, `zip-index`, `epub-package`, `remote-path-cases.test` | Delete | all, with their tests | — |
| `sync/cloud-download.ts` | Split | found-file rows, `openDiscovered`, `appendSource`, `recordObject` | tap, admission, `fromObject`, progress, cancel, notices, open |
| `sync/remote-library.ts` | Split | listing, shelf, ranged-read and linking adapters | `downloadObject`, `cancelDownload` and their decoders (about 120 lines) |
| `sync/native-coordinator.ts` | Split | the discovering cycle, discovered download, catalogue ports, `nativeSelectedDownload` (no callers) | publication transfer, coordinator, `installBytes`, the cloud download parts |
| `sync/publications.ts` | Split | exception A, the copy bound, `PublicationPolicy` | verification before publication, exception B, a `held` port |
| `sync/journal.ts`, `persistent.ts` | Split | `sources` merge and link, `appendBookSource`, `createBook` | v2 validation (tolerant, §5.2), v1 upgrade |
| `sync/journal-review.ts`, `download-admission.ts`, `selected-book.ts`, `remote-catalog.ts` | Keep | one moved type | all |
| `sync/foreground-session.ts`, `foreground-status.ts` | Split | the discovery stage, listing and reading rows | the three outcomes |
| `sync/provider-session.ts`, `settings.ts` | Split | disclosure version 3; the discovery error codes when Rust drops them | the rest |
| `sync/catalog-availability.ts`, `content-lifecycle.ts` | Split | `listedSource`; "your file in the sync folder" copy | the rest |
| `lib/shelf.ts`, `shelf-loader.ts` | Split | the `found` origin, rows, thumbnails of listed files | local and journal entries |
| `lib/cover-thumbnails.ts`, `library-refresh.ts`, `safe-path.ts`, `strings.ts`, `storage.ts` | Split | `listedThumbnail`, `unreadTally`, the remote-path rules, the discovery strings, `nativeUnknownBookPorts` | the rest |
| `App.svelte`, `BookCard`, `LibraryGrid`, `RemoteCatalog`, `SyncStatus`, `SyncSettings` | Split | found and unsupported cards, catalogue line, listing rows and banner, discovery disclosure | the shelf, cloud cards, download ring |
| e2e mocks (12 specs) and `scripts/native-config.test.mjs` | Split | the 11 removed commands | `download_remote_object`, `cancel_remote_download` |

**Also in R1:** the remote catalog download path that cannot be reached since PR #48 (`planTransfer`, its copy, `catalog-presentation` 28-32, the RemoteCatalog Download button). It is not discovery, but the plan puts it here.

### 7.3 Tests

Deleted with their modules, or cut to the cases that stay. Kept: the object download, cloud cards, exception B, the conditional-write probe. Added:

- `sources` ignored on read (TypeScript and Rust);
- the version 10 migration (§5.1);
- disclosure version 4 accepted, version 3 refused;
- cover objects in R3 (AC-37).

Run the suites one at a time (CLAUDE.md).

## 8. Order and acceptance

| Step | Done when |
|---|---|
| R1 frontend | No TypeScript or Svelte code calls a removed command; disclosure version 4 in TypeScript and Rust (Rust constants move in R1 so the two never disagree); the tolerant native book decode of §5.2 moves to R1 too, because R1 stops writing `sources` and today's native decoder would refuse such a journal; `check`, Vitest, Playwright and tooling green; `ui-designer` run on the library and sync screens |
| R2 native | The 11 commands and their modules are gone; version 10 and its migration test; tolerant book decode; Cargo tests and all suites green |
| R3 covers | LIB-016 and AC-37 pass with mocked providers in Vitest, Cargo and Playwright |
| R4 documents | `docs/architecture.md`, `docs/sync.md`, bible §6.6, §6.8 and §10, `AGENTS.md`, `CLAUDE.md`, `DEVELOPMENT.md`; `docs/remote-discovery-live-checklist.md` replaced by a two-device checklist; `scripts/docs-policy.test.mjs` updated; tooling and evidence checks green |

Not verified by any of these steps: a real provider, a device or an installed build. UT-1 is the first such run.
