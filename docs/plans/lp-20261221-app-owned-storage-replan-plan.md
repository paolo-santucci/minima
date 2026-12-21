# [LP-PLAN] Re-plan: app-owned cloud storage, then completion of the MVP

```yaml
# metadata
project: minima
version: 1.0.0
supersedes: null   # amends lp-20261212-implement-minima-specification-plan.md (M1 to M6 stay valid)
context-priority: high
```

**Date**: 2026-12-21
**Status**: draft, waiting for owner approval
**Inputs**: the project recap of 2026-12-21 (local, not in the repository), [long plan](lp-20261212-implement-minima-specification-plan.md), [library, export and settings delta](../specs/sp-20261218-library-export-settings-spec.md), [remote discovery specification](../specs/archive/sp-20261220-library-remote-discovery-spec.md), code at `f9f2e2b`

---

## 1. The change of requirement

**D18 (owner, 2026-12-21).** The sync folder is minima's own storage. Only the application puts files there. The user does not add, rename or delete files in it, and minima does not look for files it did not write.

D18 withdraws these parts of the delta of 2026-12-18:

| Withdrawn | What it was |
|---|---|
| D1, second half; LIB-008 | Discovery of any EPUB the user places in the folder or its subfolders |
| D2; LIB-009; DAV-005; DBX-004 as amended | Titles and covers read over ranged requests; recursive listing; the range probe |
| LIB-002, provisional identity and linking; journal `sources` | A file identified by path and revision until first download |
| A3 | `Unsupported` cards for protected or damaged files found in the folder |
| A4; the note under LIB-012; disclosure sentence of version 3 | "minima never changes your files", and the upload of a copy when the user's file disappears |
| Publication exception A and the 50-copy bound | A held book published without a minima copy while its source file is listed |
| AC-17, AC-18, AC-20, AC-32 (the user-file part) | Acceptance scenarios of discovery |

What a book's life looks like after D18, which is the model of milestone M4: a book enters by **Import** on a device; the next synchronization uploads it as `minima-book-v1-<sha256>.epub` and publishes its metadata only after that object is verified; other devices learn of it from the journal, show it as **Not on this device**, and download that object on tap.

## 2. What stays and what goes

**Stays** (built, on main, not tied to discovery):

- Catalog metadata columns, the backfill from stored EPUBs, `epub_metadata`, device-local settings IPC (schema v3 to v5).
- Journal v2 and its richer book value, without `sources`.
- Grouping, sorting, the View sheet, series folders, progress and finished marks, clear highlights (PRs #45, #47).
- The one shelf with local books and books known from the journal, the cloud disc, tap to download, the single download slot, progress, cancel and their notices (the object half of PR #48).
- Publication exception B (a device that does not hold a book's bytes may publish its metadata).
- All UI audit work (PRs #50 to #53).

**Goes** (inventory to be confirmed line by line in the R0 specification):

| Layer | Removed |
|---|---|
| Native modules | `remote_discovery` and its submodules, `remote_discovery_commands`, `remote_files_store`, `remote_metadata`, `remote_link`; the discovered-file half of `remote_read`, `remote_read_commands` and `remote_shelf`; listing and ranged-read operations in `sync_http`; the range probe in `sync_verify` |
| Native commands | Certain: `discover_remote_files`, `list_remote_files`, `read_remote_range`, `download_remote_file`, `record_remote_metadata`, `link_remote_file`, `match_listed_sources`, `cancel_remote_discovery` (58 to 50). To decide in R0: `list_remote_shelf`, `read_remote_thumbnail`, `record_remote_object` |
| Schema | A new forward migration, version 10, drops `remote_files`, `remote_thumbnails`, `discovery_state` and, if R0 finds no remaining reader, `remote_object_confirmations`. Versions 6 to 9 are applied migrations and are not edited |
| TypeScript | `discovery-cycle`, `source-fallback`, `source-presence`, `listed-sources`, `remote-extraction`, `remote-extraction-queue`, `catalogue-run`, `discovered-download`, `unknown-book`, `journal-review`; the found-file half of `shelf`, `shelf-loader`, `cloud-download`, `remote-library`, `native-coordinator`; the second phase of `sync-now`; `sources` in `journal` and `persistent`; exception A in `publications`. `zip-index` and `epub-package` lose their only caller: delete them unless export needs them |
| UI and strings | Found cards, `Unsupported` cards, `N books still to catalogue`, the `Sync folder` and `Titles and covers` status rows, the folder-too-large banner, "your file in the sync folder" wording in confirmations; the unreachable Remote catalog download path (already on the housekeeping list) |
| Consent | Disclosure **version 4**: library metadata, highlights and notes, per-device progress, referenced EPUB files and their covers (OD-1; a category of its own or part of the EPUB one, fixed in R0), no discovery category, no "file disappears" sentence. A version 3 consent authorizes nothing until reconnect, as the rule in AGENTS.md requires |
| Tests | Their unit, integration and e2e cases, the Playwright mocks of the removed commands, `remote_path_cases.json`, the command-count asserts |
| Documents | `docs/Minima-Specification.md`, the delta specification, `docs/architecture.md`, `docs/sync.md`, bible §6.6, §6.7 and the string list, `AGENTS.md`, `CLAUDE.md`, `DEVELOPMENT.md`, `docs/remote-discovery-live-checklist.md` (replaced by a shorter two-device checklist), `scripts/docs-policy.test.mjs` |

**How: forward removal, not `git revert`.** PR #48 is one 13,000-line commit that also carries the shelf and the download slot, which stay. PR #43 mixes discovery with the storage work, which stays. PRs #50 to #53 changed the same UI files afterwards, and schema versions 6 to 9 may already be applied to developer databases. A revert would undo wanted work and conflict throughout. The commits `b31cd12`, `bb6841c`, `010b2ef`, `6845f97`, `3265e69`, `504356a`, `6cf0a6d` and `9ffa4cb` are the inventory to remove against.

## 3. Owner decisions

| ID | Question | Decision |
|---|---|---|
| OD-1 | Cover of a book that is not on this device | **Decided 2026-12-21:** minima downloads the cover together with the metadata that fills the library view. Design (approved): the device that publishes a book also uploads its cover thumbnail (at most 256 KiB) as an object of its own, named by the book's SHA-256; a synchronization downloads the covers of the books this device does not hold. The cover is new provider content, so it is part of disclosure version 4 |
| OD-2 | `sources` in journals already written by development builds | **Decided 2026-12-21:** never written, ignored when read. No journal version 3, because no client is released |
| OD-3 | `Remove from library` and the remote object | **Approved 2026-12-21:** FR-16 as written: a tombstone, no physical deletion, `Restore` in Settings. Cleaning orphan objects is post-MVP |
| OD-4 | The app's object is missing at the provider | **Decided 2026-12-21:** no listing and no repair pass. The download fails with the existing notice |
| OD-5 | Open decisions that D18 makes moot | **Decided 2026-12-21:** closed as not applicable: "force full listing" and "weak or missing ETag falls back to date and size". R0 confirms in code that both concern only listed files. Lowercase `productName` and the v1-only client divergence stay open |

## 4. Milestones

Each milestone is run with `/short-plan`, on its own feature branch, through a pull request to main. Effort is relative; no dates are committed.

### R. Rollback to app-owned storage (effort L)

| Step | Content | Done when |
|---|---|---|
| R0 | Amend the delta specification and `docs/Minima-Specification.md` for D18 and OD-1 to OD-5, including the cover object (name, bounds, validation, when it is uploaded and read); write the removal inventory per file, including which half of each shared module stays | Owner approves the amended specification |
| R1 | TypeScript and UI: remove the discovery cycle, extraction, found cards and strings; `Synchronize now` is one phase again; disclosure version 4 in Rust and TypeScript; strict publication rule with exception B only | `check`, Vitest, e2e and tooling green; `ui-designer` run on the library and sync screens in Paper, Night and E-ink |
| R2 | Native: remove the modules and commands, add schema version 10, update `generate_handler!`, `build.rs`, capabilities, permission files, count asserts, Playwright mocks | Cargo tests and all suites green; a database at version 9 with discovery rows migrates and keeps every book, highlight and position |
| R3 | Covers (OD-1): upload of the cover object with the book, download for books not on this device into the existing device-local thumbnail store, typographic cover until it arrives or when the book has none | Cloud cards show covers in the e2e suite; a missing or invalid cover object never blocks a synchronization |
| R4 | Documents: architecture, sync, bible, AGENTS.md, CLAUDE.md, DEVELOPMENT.md, the two-device checklist; STATUS.yaml | `npm run test:tooling` and `check:evidence` green; CI green on main |

R1 comes before R2 so that every pull request leaves a working application: callers go first, then what they called. The rubric values do not rise for a removal.

**Before R1:** the low audit items now uncommitted in the working tree on main (motion, gesture inset, text scale, pills, running head) are finished and merged through their own pull request, so that R1 starts from a clean tree. They touch `App.svelte`, `BookCard.svelte` and `LibraryGrid.svelte`, which R1 also edits.

**→ Pause UT-1 (section 5).**

### S. Settings and book actions (effort L)

Settings page (bible §6.8): provider setup moves out of the sync panel; `Removed books` with `Restore`; sections for export are placeholders until milestone E. Book-actions sheet (LIB-013) on local and cloud cards, replacing the interim menu. The audit leftovers that depend on them: removal confirmation names the book, jargon remnants (`Confirm eviction`, `Adopt selected position`, `Deletion record`, `Remote journal conflict`), reviews as dialogs, conflict hint on the library header, resume choices say where in the book. Also: a single remote reading position offered to a device that has none.

**→ Pause UT-2.**

### A. Annotation on the page (effort L)

The rest of FR-28: annotation bar, note sheet, merge of overlapping highlights (confirm the survivor ID with the owner first), selection bar. Sync status in the reader toolbar (P5). Layout and volume keys.

**→ Pause UT-3.**

### E. Export (effort XL)

Vault folder grant, templates and placeholders, book note found by `minima_id`, covers, canvas export, quote export, the Export sheet, the Settings sections for them. Replace the browser download behind the native `Download a copy` button.

**→ Pause UT-4.**

### I. Italian UI (effort M)

The whole interface in Italian through the existing catalog, with the `en-it-software-translator` agent and an owner read-through. Placed after E so that strings are translated once.

### V. Installed and live acceptance (effort XL; long plan M1 MC-03, M2 MC-03, M5, M6)

Android, iOS and Flatpak installed smoke; the M5 installed-runtime runbook; live Dropbox and WebDAV probes; signed builds; the PR #17 Flatpak icon and picker label. The preparation of hosts, accounts and budgets is owner work and can start today, in parallel with R to I.

**→ Pause UT-5, the release decision.**

### Carried over from the long plan, the recap and STATUS.yaml

Checked on 2026-12-21 against the long plan (M1 to M6 and its definition of done), the long specification (§3.3 and §8), the recap and STATUS.yaml. Items already named in a milestone above are not repeated.

| Item | Source | Where |
|---|---|---|
| Rest of FR-16: undo design of global removal, clear highlights, notes **and reading position** of one book, confirmed remove-and-clear | OQ-07, STATUS.yaml | S |
| A removed book can reappear as a cloud card when the first journal read after removal fails | STATUS.yaml known issue | R1, with the shelf changes |
| `ui-designer` re-check of the four late fixes of PR #53 | recap | With the low audit pull request |
| 48 px targets on checkbox, radio, range and textarea | OQ-10 | S (Settings is where most of them are) |
| Merged-highlight survivor ID and note joining, proposed and not confirmed | OQ-19 | Owner confirms before A |
| Test script for annotating (the FR-28 validation plan was never written) | OQ-19 | Written during A, run at UT-3 |
| Large first synchronization rereads the catalog and journal per book | M4 follow-up | V: measure at UT-5 scale first, fix only if the measurement asks for it |
| Publication frames share the app's origin (design gap) | M5 known gap | V, with the installed isolation check of M5 MC-03 |
| Live probe of each provider before its configuration may synchronize | M2 MC-03 | UT-1 for the first provider, V for both |
| Screen-reader walkthroughs and device measurements | M5 MC-03 | V |
| Flatpak acceptance before the mobile builds | OQ-13, owner sequencing | V |
| The e2e fix of PR #52 and the Flatpak tooling flake, unproven | recap | Watched on every CI run on main; reported if either returns |

Owner decisions and owner work that the plan waits for, none of them new:

| Decision or action | Needed by |
|---|---|
| Lowercase `productName`; the v1-only client divergence | Before V |
| Dropbox app registration, redirect, test accounts and one owned test folder | UT-1 |
| Prepared Android, iOS and Flatpak hosts; device matrix confirmation | V |
| Performance, memory and battery budgets, approved after measurement | V (OQ-09) |
| Signing identities, release version and channels, submission | UT-5 (OQ-14) |

Not carried over, by earlier decision: library search (proposed, not MVP), automatic synchronization, journal compaction, creating a highlight without a pointer or touch selection (documented gap), cleaning of orphan remote objects, DRM (post-MVP).

### Order and what can run in parallel

```
low audit PR → R0 → R1 → R2 → R3 → R4 → UT-1 → S → UT-2 → A → UT-3 → E → UT-4 → I → V → UT-5
                                   host and account preparation (owner) ─────────────┘
```

S before A and E because Settings hosts sync setup and every export option, and the book-actions sheet is the entry to export. A before E because quote export sits on the selection bar that A builds.

## 5. Pauses for user tests

Rules for every pause:

- **Enter** only with main green in CI and a build the tester can install or launch. A written script of tasks is prepared during the milestone, not at the pause.
- **During** the pause no feature work starts on the tested area. Work that the test cannot invalidate may continue (documents, tooling, host preparation).
- **Leave** when every finding is recorded and sorted into: fix before the next milestone, backlog, or not a problem. Fixes of the first kind are merged before the next milestone starts.
- A test on a desktop window or an emulator is recorded as such. It never counts as device evidence.

| Pause | After | Why here | Who and where | Tasks | Leave when |
|---|---|---|---|---|---|
| **UT-1** First hands-on run, two devices | R | Nothing has ever run in a real Tauri window or against a real provider, and every later screen sits on these flows. Testing before R would test code about to be deleted; testing later lets S build on unproven ground | Owner; Fedora desktop (`npm run tauri -- dev` or the release binary), two profiles or two machines; one owned Dropbox test folder, then one WebDAV folder; an Android emulator if the host is ready | Import three books on A; connect and synchronize; on B connect, see the cloud cards, download and open one; highlight and move on both; synchronize both ways; cause one conflict; cancel a download; go offline and reopen; reconnect after the consent change | The two-device checklist passes on at least one provider, or each failure has a ticket. Findings on the shelf and sync wording go into S |
| **UT-2** Library management | S | Settings and the actions sheet are the last structural library screens. Their problems are cheap to fix now and expensive once export hangs off them | Owner plus two or three readers who have not seen the app; phone-size screen (Android device or emulator) and desktop; Paper, Night and E-ink | Without help: set up sync from Settings; group by year and sort by title; open a series; remove a downloaded copy and get it back; remove a book and restore it; clear highlights; say what the sync icon means | Each task done unaided by most testers, or the fix is merged. O-24 (series under several authors) is answered |
| **UT-3** Reading and annotating | A | The core loop of the product. It needs real hands, a real touch screen and, for E-ink, a real panel | Same readers; a phone, a tablet and an E-ink Android device if one is available; one long session of at least 30 minutes each | Read a chapter; highlight, add a note, edit it, remove one and undo; merge two highlights; change appearance; find a highlight in the book map; resume on the other device | No accidental page turn when annotating, no lost note, and the E-ink findings are written into the wiki page as AGENTS.md requires |
| **UT-4** Export into a real vault | E | Export writes into the user's own notes. The preservation rules must be seen to hold on a real vault before release | Owner with a copy of their own Obsidian vault on desktop; share sheet on Android and iOS | Export a note, edit around it in Obsidian, export again; change the template; move the note; export the canvas, move cards, export again; export a quote on each platform; revoke the vault grant | AC-23 to AC-29 behave as written on the real vault, with no user text lost |
| **UT-5** Release candidate | V | The go or no-go | Owner and a small group; signed iOS and Android builds, the installed Flatpak, both providers | The UT-1 to UT-4 scripts on installed builds, in English and Italian, plus upgrade from the previous build | Gates G1 to G7 have evidence and the owner signs off |

A shorter check, not a pause: after I, the owner reads every Italian screen once; findings are fixed inside V.

## 6. Risks

| Risk | Mitigation |
|---|---|
| A shared module loses more than its discovery half and breaks the object download | R0 names what stays per file; the kept e2e cases for cloud cards and download must stay green through R1 and R2 |
| Version 10 loses data on a developer database | It drops only device-local caches; a migration test starts from a populated version 9 database |
| Reconnect for consent version 4 is forgotten in testing | It is a task of UT-1 |
| Hosts and accounts are not ready when V starts | Preparation starts now; UT-1 needs only a desktop and one test folder |
| The cover object grows into a second discovery (listing, repair, formats) | One create-only object per book, read by name only, bounded like a local thumbnail; no listing and no repair (OD-4) |

## 7. Definition of done

- [ ] No code path lists the remote folder or reads a file minima did not write; the tooling tests assert it.
- [ ] Every milestone above is merged with its gates green, and every pause is left by its own criterion.
- [ ] The long plan's open criteria (M1 MC-03, M2 MC-03, M5 MC-01 to MC-03, M6 MC-01 to MC-03) are met with installed and live evidence, and its definition of done holds.
- [ ] The owner approves the release.

## 8. Plan changes

- 2026-12-21: first version, after owner decision D18.
- 2026-12-21: owner decided OD-1 (covers are downloaded with the metadata), OD-3 and OD-4; step R3 added for covers, documents become R4.
- 2026-12-21: R0 drafted: [sp-20261221-app-owned-storage-spec.md](../specs/sp-20261221-app-owned-storage-spec.md) and the MIN-SPEC-001 amendments; command count after R3 is 49, not 50; four questions for the owner (Q1 to Q4).
- 2026-12-21: carried-over table added after a check against the long plan, its specification, the recap and STATUS.yaml.
- 2026-12-21: owner approved the cover design, decided OD-2 (old `sources` ignored) and OD-5 (both listing decisions closed). No decision is open.
