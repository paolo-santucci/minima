> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Complete milestone S and prepare milestone V: Removed books/Restore, Settings placeholders, book-actions sheet, review dialogs and V evidence preparation

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_plan: null
parent_milestone: null
```

**Date**: 2026-12-23
**Author**: sp-planner
**Status**: archived
**Archived-date**: 2026-12-24
**Spec ref**: `docs/specs/sp-20261223-settings-book-actions-and-v-prep-spec.md`

---

## 1. Context

This plan completes milestone S and prepares milestone V in minima without expanding scope beyond the approved spec: append-only causal Restore and journal-only cloud-card removal (no operation rewrite, no remote delete, no provider request), the Settings `Removed books` level and inert export placeholders, the App-level `BookActionsSheet` replacing the interim card popover, one named/counted confirmation and review-dialog contract, the single remote-position offer with `Start from the beginning`, the conflict/copy/jargon audit, and V runbook/checklist/evidence truthfulness preparation that keeps every installed/live `m5-*` row blocked. The plan was ordered from the code assessment (`docs/specs/sp-20261223-settings-book-actions-and-v-prep-assessment/`): the shared contracts, back-stack model, strings, native descendant projection and focused restore module are built before consumers; App.svelte, shared dialogs and e2e helpers are serialised; all whole-tree gates run in sole-writer/verification waves. Evidence from the spec: §6.3 Help Impact is absent, so no help-update wave is generated.

**Pre-flight (orchestrator, before Wave 1).** `git fetch` and verify the feature branch base: PR #65 (build-time Dropbox app key; field hidden when configured) is on the assessed base, PR #64 (cloud-only covers) was not. Rebase/merge PR #64 if it has landed before starting; preserve PR #65 and PR #64 files (`cover_object_store.rs`, `cover_objects.rs`, `cover_thumbnails.rs`, `SyncSettings.svelte` key-hidden state, `scripts/native/flatpak.sh`, `docs/development.md`, `docs/two-device-sync-checklist.md`, `packaging/flatpak/README.md`) and do not overwrite their work. If PR #64 is still absent, V wording tasks record current-base reality and make no claim about cloud-only covers. The agent roster was audited from `.opencode/opencode.json` (24 agents); every task below names a deployed specialist and no task uses `general-purpose`.

> ⚠️ **Spec gaps**: none blocking. Carried assumptions: OQ-01–OQ-17 are resolved as design defaults in the spec; OQ-16 requires the V-prep evidence row to bind only to an orchestrator-supplied real commit and artifact digest, otherwise the row is omitted and the debt recorded in `docs/evidence/README.md`; OQ-24 (canon slices absent) and OQ-25 (canon gaps) are recorded in TASK-14; `ui-designer` may lack a Read tool for PNG mockups (roster risk recorded in §6), so the audit falls back to the bible and `docs/references/mockups/README.md` if PNGs cannot be opened; device/live/WebKit-device behaviour stays unverified.

**FR coverage map.** FR-01, FR-02, FR-03, FR-04: TASK-07, TASK-08, TASK-17, TASK-19, TASK-25, TASK-26. FR-05, FR-06, FR-07, FR-10: TASK-04, TASK-07, TASK-08, TASK-11, TASK-12, TASK-15, TASK-19, TASK-25. FR-08, FR-09: TASK-04, TASK-05, TASK-19. FR-11, FR-12: TASK-08, TASK-20, TASK-27, TASK-28. FR-13: TASK-17, TASK-25, TASK-26. FR-14–FR-24: TASK-01, TASK-02, TASK-03, TASK-10, TASK-13, TASK-21, TASK-27, TASK-28. FR-25: TASK-01, TASK-13, TASK-17, TASK-21, TASK-23, TASK-31. FR-26–FR-30: TASK-02, TASK-13, TASK-15, TASK-16, TASK-19, TASK-23, TASK-29, TASK-30. FR-31: TASK-10, TASK-30. FR-32, FR-33: TASK-01, TASK-09, TASK-11, TASK-28, TASK-30. FR-34: TASK-01, TASK-14, TASK-33. FR-35: TASK-22. FR-36–FR-40: TASK-18. FR-41, FR-42: TASK-18, TASK-24, TASK-31. FR-43: TASK-06. FR-44: TASK-18, TASK-24, TASK-31, TASK-32. NFR-01–NFR-11 are covered by the corresponding module tests, TASK-31 policy checks and TASK-32 gates.

---

## 2. Dependency Graph

```mermaid
graph TD
    T01["TASK-01 strings"] --> T07["TASK-07 contracts"]
    T01 --> T08["TASK-08 removed-books"]
    T01 --> T09["TASK-09 lifecycle"]
    T01 --> T10["TASK-10 book-actions"]
    T01 --> T11["TASK-11 conflict copy"]
    T01 --> T13["TASK-13 shared dialogs"]
    T01 --> T14["TASK-14 bible"]
    T01 --> T16["TASK-16 resume helpers"]
    T01 --> T17["TASK-17 settings components"]
    T01 --> T21["TASK-21 book components"]
    T01 --> T23["TASK-23 review components"]

    T02["TASK-02 back-stack"] --> T17
    T02 --> T25["TASK-25 App settings"]
    T02 --> T27["TASK-27 App sheet"]
    T02 --> T29["TASK-29 App reviews"]
    T03["TASK-03 icons"] --> T21

    T04["TASK-04 native projection"] --> T12["TASK-12 restore module"]
    T04 --> T15["TASK-15 command wiring"]
    T04 --> T20["TASK-20 native removal"]
    T05["TASK-05 TS projection"] --> T25
    T06["TASK-06 Flatpak docs"] --> T24["TASK-24 evidence docs"]

    T07 --> T15
    T07 --> T16
    T07 --> T19["TASK-19 session"]
    T07 --> T25
    T08 --> T17
    T08 --> T19
    T08 --> T25
    T08 --> T27
    T09 --> T21
    T09 --> T27
    T10 --> T21
    T10 --> T30["TASK-30 reviews/copy e2e"]
    T11 --> T30

    T12 --> T15
    T13 --> T17
    T13 --> T21
    T13 --> T23
    T13 --> T26["TASK-26 settings e2e"]
    T14 --> T18["TASK-18 V runbook core"]

    T15 --> T19
    T15 --> T22["TASK-22 live docs"]
    T15 --> T25
    T16 --> T19
    T16 --> T22
    T16 --> T23
    T16 --> T29
    T17 --> T25
    T17 --> T26
    T18 --> T22
    T18 --> T24
    T18 --> T31["TASK-31 final policy"]

    T19 --> T25
    T19 --> T27
    T19 --> T29
    T20 --> T27
    T20 --> T28["TASK-28 sheet e2e"]
    T20 --> T30
    T21 --> T27
    T22 --> T24
    T22 --> T31
    T23 --> T29
    T24 --> T31

    T25 --> T26
    T26 --> T28
    T26 --> T30
    T27 --> T28
    T28 --> T30
    T29 --> T30
    T30 --> T31
    T31 --> T32["TASK-32 verification"]
    T32 --> T33["TASK-33 UI audit"]
```

---

## 3. Execution Waves

### Wave 1 — Foundations and projection contracts

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Add all new/changed en/it catalog strings and plural helpers | ✓ | — |
| TASK-02 | Explicit `SettingsBackState`/`LibraryLayers` back-stack and layer order | ✓ | — |
| TASK-03 | Add `trash`, `cloud-off`, `clear` glyphs to `Icon` | ✓ | — |
| TASK-04 | Native verified-descendant live projection and restore helpers | ✓ | — |
| TASK-05 | TS verified-descendant projection and restored-card availability | ✓ | — |
| TASK-06 | Flatpak README host checks, owner-blocked prerequisites and tests | ✓ | — |

### Wave 2 — Domain modules, native restore module, shared dialogs and canon

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-07 | `RestoreRequest`, `ResumeReview.fraction` parser and removed reason | ✓ | TASK-01 |
| TASK-08 | Pure `removed-books.ts` list and restore plan | ✓ | TASK-01 |
| TASK-09 | Cloud journal-only removal plan, display title and catalog copy | ✓ | TASK-01 |
| TASK-10 | `bookActionModel` for local/cloud/preview rows | ✓ | TASK-01 |
| TASK-11 | Plain conflict label and library sync line | ✓ | TASK-01 |
| TASK-12 | New `restore_publication.rs` module and restore transaction | ✓ | TASK-04 |
| TASK-13 | Shared `Sheet` subtitle, `ConfirmDialog` hold/tone and `ReviewDialog` | ✓ | TASK-01 |
| TASK-14 | UI design bible amendments for S and canon gaps | ✓ | TASK-01 |

### Wave 3 — Native wiring, resume planner, Settings components and V runbooks

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-15 | `restore_sync_publication` command wiring, fixture and TS adapter | ✓ | TASK-04, TASK-07, TASK-12 |
| TASK-16 | `resume-review.ts` offer predicate, fraction and position helpers | ✓ | TASK-01, TASK-07 |
| TASK-17 | `SettingsPage`/`RemovedBooks`/`SyncSettings` components and policy checks | ✓ | TASK-01, TASK-02, TASK-08, TASK-13 |
| TASK-18 | M5 runbook, two-device checklist, native-smoke annex and docs-policy | ✓ | TASK-14 |

### Wave 4 — Session integration, native journal-only removal, book components and live docs

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-19 | `MaterializationSession.restorePublication`, fraction equality and review load | ✓ | TASK-07, TASK-08, TASK-15, TASK-16 |
| TASK-20 | Journal-only removal in `materialization_store.rs` | ✓ | TASK-04 |
| TASK-21 | `BookCard` gestures and `BookActionsSheet` component | ✓ | TASK-01, TASK-03, TASK-10, TASK-13 |
| TASK-22 | Update live design/status docs and stale-phrase policy checks | ✓ | TASK-15, TASK-16, TASK-18 |

### Wave 5 — Review components and evidence documentation

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-23 | `ResumeReview`/`AnnotationReview`/`RemoteCatalog` modal dialogs | ✓ | TASK-01, TASK-13, TASK-16 |
| TASK-24 | Evidence README M5 section, register policy and conditional v-prep row | ✓ | TASK-06, TASK-18, TASK-22 |

### Wave 6 — App Settings and Removed books integration

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-25 | App.loadCatalog removed rows, remove/restore flow, Settings routing | — | TASK-02, TASK-05, TASK-07, TASK-08, TASK-15, TASK-17, TASK-19 |

### Wave 7 — Settings and Removed books e2e

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-26 | Shared e2e names/helpers and Settings/Removed books/placeholders e2e | — | TASK-13, TASK-17, TASK-25 |

### Wave 8 — App book-actions sheet and confirmation integration

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-27 | App sheet state, confirmation dialogs, removal/eviction flows and layers | — | TASK-02, TASK-08, TASK-09, TASK-19, TASK-20, TASK-21 |

### Wave 9 — Book-actions sheet, confirmation and removal e2e

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-28 | Sheet/gesture/anatomy/confirmation/cloud-removal Playwright suite | — | TASK-20, TASK-26, TASK-27 |

### Wave 10 — App review dialog and resume integration

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-29 | App resume offer, review dialog layers, RemoteCatalog dismissal and focus | — | TASK-02, TASK-16, TASK-19, TASK-23 |

### Wave 11 — Reviews, resume, copy and conflict e2e

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-30 | Resume/review dialog, conflict/copy, cloud and accessibility Playwright suite | — | TASK-10, TASK-11, TASK-20, TASK-26, TASK-28, TASK-29 |

### Wave 12 — Final source-policy and tooling strengthening

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-31 | Final policy checks, seeded violations and stale CANON GAP sweep | — | TASK-06, TASK-18, TASK-22, TASK-24, TASK-30 |

### Wave 13 — Verification gates and evidence truthfulness

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-32 | Run every project gate serially and verify V truthfulness | — | TASK-31 |

### Wave 14 — Final design audit

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-33 | `ui-designer` audit in Paper, Night and E-ink | — | TASK-32 |

---

## 4. Tasks

### TASK-01 — Strings catalog expansion and plural helpers

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-25, FR-28, FR-32, FR-33, FR-34, NFR-08
**Files in scope**: `src/lib/strings.ts`, `src/lib/strings.test.ts`
**Agent**: typescript-engineer
**Tech context**: TypeScript en/it UI string catalog, `Intl.PluralRules`, `UI_LANGUAGE` display rules

**Description**:
Extend `LibraryStrings`, `SettingsStrings`/`SETTINGS_CATALOG` and sibling helpers with every new/changed key in spec §5.1.5: Settings `Removed books` row/count/level/empty/Restore status and alert, three inert placeholder headings and note, book-actions header state (`On this device`/`Not on this device`), row labels, busy/changed/failed sentences, clear/remove confirmation titles and bodies, restore/removal success sentences, review headings/choices/status/error strings, position fallback, conflict sentence and removed reason. English text must match the spec verbatim (`Book removed. You can restore it in Settings → Synchronization → Removed books.`, `Book restored. It will appear on all devices after the next synchronization.`, `No removed books.`, `These settings aren’t available yet.`, `Two versions of a book need your choice. Open Synchronization to choose.`, `This book was removed from the library. Restore it in Settings.`, plain labels `Remove`, `Use this position`, `Use this version`, `Resolved`, `Resolve this highlight`, `Start from the beginning`, `Keep this device’s position`). Italian entries are provisional, distinct and non-empty; `UI_LANGUAGE='en'` stays displayed. Add plural/interpolation helpers (`removedBookCount`, clear counts, titled remove) where the UI needs them; keep `plain`/formatter tests updated. Out of scope: pure resume position/device formatters (TASK-16), component code.

**Test to write first** (TDD):
```
strings.test.ts: en/it key sets are equal and a missing key fails; exact English assertions for the sentences above; UI_LANGUAGE='en' returns the English group; Italian values are non-empty, differ from English and contain no TODO/[ASSUMED]; removedBookCount(0) -> no detail / '', (1) -> '1 book', (2) -> '2 books'; clear counts pluralize 1/0/42/7 without HTML; removing title includes the supplied book title verbatim and never provider/note text; every new key is reachable through a helper or group export.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Key parity and exact English copy assertions cover every new key (NFR-08)
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-02 — Explicit settings back-stack and library layer order

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-03, FR-23, FR-29, FR-30, NFR-06
**Files in scope**: `src/lib/back-stack.ts`, `src/lib/back-stack.test.ts`, `src/lib/back-button.test.ts`
**Agent**: typescript-engineer
**Tech context**: pure TypeScript discriminated unions, no Svelte/Tauri imports

**Description**:
Implement spec §5.1.5 exactly: `SettingsBackState` gains `level: 'page' | 'sync-setup' | 'removed-books'`, `confirming: 'disconnect' | null` and `restoring: boolean`; `settingsBack` returns `'close-confirmation' | 'hold' | 'sync-setup' | 'removed-books' | 'leave'` with a total order (`confirming !== null` wins; `transition || restoring` holds; then the level). Replace `LibraryLayers.inner`/`clearConfirmation` with explicit `confirmation`, `bookActions`, `review` beside `settings`, `viewSheet`, `seriesFolder`, `syncPanel`; `LibraryLayerId` uses `'confirmation' | 'book-actions' | 'review'`; `topLibraryLayer` precedence is `settings > confirmation > book-actions > review > view-sheet > series-folder > sync-panel`. Document why DOM order is never read. Out of scope: any component wiring.

**Test to write first** (TDD):
```
settingsBack: every combination of level (3), confirming (2), transition (2), restoring (2) = 24 cases: confirming -> close-confirmation (even with transition/restoring); else transition or restoring -> hold; else removed-books -> removed-books; sync-setup -> sync-setup; page -> leave. Frozen inputs yield the same result twice. topLibraryLayer: all 7 booleans, the ordered clearing sequence, and an exhaustive generated grid where null iff all false and otherwise the first true field; stale layers and a state that could close two layers fail. back-button.test: driver over next + close + removed-books/restoring steps returns held then one-layer steps and never null before closing; Android Back/Escape share the same step.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Functions are total, pure and free of DOM queries; no `dialog[open]` usage is introduced
- [ ] `back-button.test.ts` still covers driver registration while any explicit layer is open

---

### TASK-03 — Add `trash`, `cloud-off` and `clear` icons

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-16, NFR-06, NFR-07
**Files in scope**: `src/Icon.svelte`, `src/Icon.test.ts`
**Agent**: ui-designer
**Tech context**: Svelte 5 SVG line icons, bible §5 icon rules and E-ink stroke rule

**Description**:
Extend the closed `IconName` union with `trash` (Remove from library), `cloud-off` (Remove downloaded copy) and `clear` (Clear highlights and notes). All are 24 px view box line glyphs, 1.5 px stroke (1.9 px in E-ink as existing icons), `fill="none"`, `currentColor`, `aria-hidden="true"`. Do not alter existing glyphs or settings/forward/back icons.

**Test to write first** (TDD):
```
Icon.test.ts: render each new name: one svg, viewBox 24, stroke currentColor, fill none, aria-hidden true; in E-ink class stroke-width 1.9; each path differs from every other glyph; existing names and the closed-union unknown-name behaviour stay green; the three new icons are 24 px line icons with no text.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Existing 5 Icon tests stay green
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-04 — Native verified-descendant live projection and restore helpers

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-06, FR-08, NFR-09
**Files in scope**: `src-tauri/src/materialization_store.rs` (and its test module)
**Agent**: rust-engineer
**Tech context**: Rust SQLite materialization store, causal journal operations, `BookWrite`, guarded projection

**Description**:
Implement the native half of spec §5.1.3 and FR-08: `plan_live`/`execute_apply` accept a sole live `book` head for a removed identity only when it causally descends from the observed/current tombstone head set and its metadata matches the retained/ancestor metadata; return a `BookWrite::Restore` that clears `books.removed = 1 → 0` without touching metadata columns, bytes, annotations, reading state or recoverability, observes the live head and bumps revision once. Keep refusing non-descendant, forged/null metadata, competing live+tombstone or two-live heads, and `expected.removed` without an observed tombstone with the existing closed outcomes; ordinary `BookWrite::Update` (`removed = 0`) and tombstone projections stay unchanged. Capture the stored journal version in `ParsedDocument`; replace metadata-only ancestor search with a full-value `last_causal_live_ancestor_value` helper and expose only the minimal `pub(crate)` parsers/guards TASK-12 needs. Update the pinned `tombstone_conflict_and_later_live_projection_never_hide_or_restore` test to the new contract. No schema/migration change; `sync_store::apply_book` stays closed.

**Test to write first** (TDD):
```
materialization_store.rs tests: (1) removed row + observed tombstone + sole live head descending from it with matching metadata -> Restore plan, removed 1→0, observed points at live head, revision +1, bytes/annotations/state byte-identical, zero outbox rows; (2) non-descendant live head -> refused removed with 0 writes; (3) forged/null/mismatched metadata -> deferred local-divergence; (4) competing live+tombstone or two live heads -> refused book-conflict; (5) expected.removed with no observed tombstone -> refused removed; (6) ordinary live update and kind:tombstone tests unchanged; (7) `last_causal_live_ancestor_value` returns the full v2 value for a unique nearest ancestor, rejects conflicting nearest ancestors and drops `sources`; (8) `ParsedDocument` records journal v1 vs v2.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No metadata column, outbox row, provider call or remote object change on any path (NFR-04, NFR-05)
- [ ] Existing pinned tombstone/live projection test is updated to the new descendant rule
- [ ] `install_sync_content` Initial mode admits a restored journal-only book with no local `books` row when the stored observed key names its sole current live head (FR-10), while still refusing other observed/absent cases

---

### TASK-05 — TypeScript verified-descendant projection and post-restore availability

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-09, FR-10, NFR-09
**Files in scope**: `src/lib/sync/book-materialization.ts`, `src/lib/sync/book-materialization.test.ts`, `src/lib/sync/catalog-presentation.ts`, `src/lib/sync/catalog-presentation.test.ts`, `src/lib/sync/catalog-availability.ts`, `src/lib/sync/catalog-availability.test.ts`, `src/lib/sync/foreground-projection.ts`, `src/lib/sync/foreground-projection.test.ts`
**Agent**: typescript-engineer
**Tech context**: pure TypeScript journal projection and catalog status contracts

**Description**:
Implement the TS half of spec §5.1.3/FR-09/FR-10: `planPublicationProjection` accepts exactly one live book head when it causally descends from the observed/current tombstone head set and retained/ancestor metadata matches, producing `projection.kind = 'live'`, `removed: false`, `observedUpdates[bookKey] = head.id` and one revision bump; still refuses non-descendant, forged/null metadata, competing live+tombstone/two-live heads and `expected.removed` without an observed tombstone. Verify restored retained rows project present/available and absent-content restored identities become download-eligible cloud cards (not lost/removed) through `catalog-presentation`/`catalog-availability`; a removed row whose head changes to a verified live descendant is re-candidated by `foreground-projection`, while tombstone/non-descendant/unchanged heads are not. Update pinned refusal expectations. No native wire change.

**Test to write first** (TDD):
```
book-materialization.test.ts: descendant live head + matching metadata -> applied live plan, removed false, observedUpdates and +1 revision; non-descendant -> refused removed; metadata mismatch/null -> deferred local-divergence; live+tombstone and two live -> refused book-conflict; no observed tombstone with expected.removed -> refused removed. catalog-presentation/availability: restored retained row present/available; absent-content restored identity cloud-download eligible; removed/conflict states unchanged. foreground-projection.test: changed live-descendant head re-candidates; unchanged/tombstone/non-descendant does not; ordering unchanged.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Verified-descendant predicate matches the native rule case-for-case (NFR-09)
- [ ] `projectionCandidates` re-candidates a removed row only when its changed book head is a live causal descendant of the observed tombstone; unchanged, tombstone, non-descendant and non-book heads are not candidated
- [ ] No provider read or write is added to projection

---

### TASK-06 — Flatpak README host checks and owner-blocked prerequisites

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-38, FR-43, FR-44
**Files in scope**: `packaging/flatpak/README.md`, `scripts/native/flatpak.test.mjs`
**Agent**: infra-ops
**Tech context**: Flatpak packaging docs, native host checks, secret-free documentation

**Description**:
Document in `packaging/flatpak/README.md` the host checks the owner performs on an installed Flatpak: the launcher icon appears, the document-portal picker label is recorded, and whether the app-key field is hidden by a built key (preserving PR #65's build-time `MINIMA_DROPBOX_APP_KEY` behaviour). Record hosts, accounts, the app-key secret, and the lowercase desktop-entry `Name` casing as owner-blocked prerequisites or pending owner decisions rather than failures. State no secret value or key material. Do not change the manifest or workflow unless a test-enforced factual error requires it; keep existing flatpak tests green.

**Test to write first** (TDD):
```
scripts/native/flatpak.test.mjs: assert the README contains a host-checks section naming launcher icon, document-portal picker label and app-key field visibility; names MINIMA_DROPBOX_APP_KEY and hosts/accounts as owner-blocked prerequisites; contains no secret/token value or synthetic pass claim; existing manifest/README section tests remain green; a seeded README missing the host checks fails the new test.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No secret or key value appears in the README or tests; no installed/live pass is claimed
- [ ] PR #65 build-key behaviour is described without contradicting it

---

### TASK-07 — Restore and resume wire contracts

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-05, FR-07, FR-28, FR-32, NFR-03
**Files in scope**: `src/lib/sync/materialization-contract.ts`, `src/lib/sync/materialization-contract.test.ts`
**Agent**: typescript-engineer
**Tech context**: TypeScript closed wire contracts, validation/encoding, journal-version bounds

**Description**:
Add `RestoreRequest = Guard & { reviewedHeads: string[]; operationId: string }` and `validateRestoreRequest`/`encodeRestoreRequest` with structure validation (64-hex fingerprint, safe revision, UUID leaseId/operationId, unique UUID heads at most 128, shape-checked `Expected` including `removed`) and closed reason mapping. Extend `ResumeReview` candidates with `fraction: number | null` and update `parseResumeReview`/`decodeResumeReview` to accept only `0..1` with at most 3 decimals or null, rejecting missing/out-of-range/extra fields. Make `REASON_MESSAGES.removed` read the catalog sentence added in TASK-01. Keep `AdoptRequest`, `ResumeSelection` and the native adopt wire unchanged; keep closed outcome/reason vocabularies unchanged. Out of scope: session code (TASK-19), component rendering (TASK-23).

**Test to write first** (TDD):
```
materialization-contract.test.ts: encode/validate round-trip camelCase request; unknown field, malformed fingerprint, non-safe revision, non-UUID lease/operation, duplicate/empty/129 heads and malformed expected rejected with the closed error shape; 128 heads and boundary revision accepted; parse/decode fraction 0, 0.42, 1 and null accepted, missing, -0.01, 1.01, 4 decimals and strings rejected; REASON_MESSAGES.removed equals the catalog sentence; AdoptRequest keys and closed reason/outcome lists unchanged.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No new reason/outcome vocabulary or wire field is introduced (NFR-03)
- [ ] `REASON_MESSAGES.removed` contains no provider or note text

---

### TASK-08 — Pure `removed-books.ts` list and restore plan

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-02, FR-04, FR-05, FR-10, NFR-01, NFR-03
**Files in scope**: `src/lib/sync/removed-books.ts` (new), `src/lib/sync/removed-books.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: pure TypeScript journal/tombstone projection and guarded restore planning; no Svelte/Tauri/SQLite/provider imports

**Description**:
Create the module specified in spec §5.1.4: `journalRemovedBooks(journal)` derives journal-only tombstones with deterministic exact current `book` head sets and unique nearest causal live ancestor metadata (null when absent/conflicting, ignoring live/non-book heads); `buildRemovedBooks({entries, journalRemoved})` unions native removed rows (`entry.removed === true`) with journal-only tombstones, deduplicates (native wins), sorts by title collation then `bookId`, applies title fallback (`metadata.title` non-empty → filename → catalog `Removed`) and author only when present, and renders journal rows when entries is null; `planRestore(row, {revision, expected, pendingCapture})` returns the guarded restore plan or closed unchanged/deferred/refused decision per spec, validating native vs journal expected shapes, exact non-empty unique heads ≤128, metadata availability and pending capture. No read, provider, mutation or Svelte import.

**Test to write first** (TDD):
```
removed-books.test.ts: journal with live/tombstone/non-book/conflicting heads -> only tombstone heads with deterministic order and ancestor metadata/null; buildRemovedBooks union/dedupe/sort/fallback/author/entries-null cases; native row beats journal duplicate; EC-01/EC-04/EC-05/EC-12 matrix; planRestore native row expected.removed true + matching metadata -> plan with exact reviewedHeads; journal-only row expected null metadata/state/content removed false -> plan; mismatch -> refused stale-review; no metadata source -> refused unavailable; pendingCapture -> deferred pending-capture; empty/duplicate/129 heads -> invalid-selection/journal-limit; pure input objects unchanged; no port calls.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Module performs no I/O and has no Svelte/Tauri/SQLite/provider import (NFR-01)
- [ ] Head-set and cap boundaries are covered at 0/1/128/129 (NFR-03)

---

### TASK-09 — Content lifecycle: cloud removal, display title and catalog copy

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-11, FR-12, FR-20, FR-21, FR-32
**Files in scope**: `src/lib/sync/content-lifecycle.ts`, `src/lib/sync/content-lifecycle.test.ts`
**Agent**: typescript-engineer
**Tech context**: pure lifecycle planner over `CatalogAvailabilityEntry`, closed confirmation/outcome contracts, catalog-backed copy

**Description**:
Extend `planRemoval`/`planLifecycleConfirmation` to accept a journal-only live cloud identity (no native row: `expected.metadata/state/content = null`, `removed: false`, exact non-empty unique heads ≤128), returning `unchanged` for all-tombstone identities and keeping native guards; refuse conflicts/pending/stale/over-limit with existing reasons. Add `displayTitle(entry)` preferring native/local metadata title, sole non-null cloud version title, filename fallback and null for conflict/deletion-only; make remove confirmation copy catalog-backed and name the title with the spec body and `Remove` verb; success copy distinguishes removal and points to restore; remove `LIFECYCLE_COPY` (copy now in en/it catalogs); eviction keeps its guarded plan but is executed without a confirmation dialog library-wide. Keep exactHeads/request shapes and provider/note text untouched; no remote deletion or provider call.

**Test to write first** (TDD):
```
content-lifecycle.test.ts: journal-only cloud entry with exact heads -> remove plan with null expected and reviewed heads; all-tombstone -> unchanged; conflicting/pending/stale/duplicate/129 heads refused; native removal/eviction guards unchanged; displayTitle native title, sole cloud version title, filename fallback, null for conflict/deletion-only; remove title/body include the supplied title, focus-relevant labels use catalog values, no 'cannot bring back'/'restoration unavailable', no provider/note interpolation; eviction produces a guarded plan and no confirmation copy.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No remote delete, provider request or local-row requirement for cloud removal (FR-12, NFR-05)
- [ ] `LIFECYCLE_COPY` is removed and no touched old sentence remains

---

### TASK-10 — `bookActionModel` for local, cloud and preview rows

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-16, FR-17, FR-18, FR-20, FR-21, NFR-02
**Files in scope**: `src/lib/book-actions.ts`, `src/lib/book-actions.test.ts`
**Agent**: typescript-engineer
**Tech context**: pure model over `ShelfEntry`, marks and lifecycle facts; no Svelte/Tauri/provider import

**Description**:
Add `bookActionModel({entry, marks, lifecycle})` returning header `{title, author, state: 'on-device' | 'not-on-device'}` and `rows` in LIB-013 order with the reserved `export` slot never emitted: finish/unfinish, optional evict only when local bytes exist and a remote copy is known, optional clear when annotated, optional remove on local and cloud cards, `page.rule` divider before danger rows. Rows derive from the shelf key/`ShelfEntry` plus marks and lifecycle facts, never from `LibraryEntry` alone; inapplicable rows are omitted (never disabled); browser preview offers only supported local mark/clear actions and omits sync-only removal/eviction. No I/O on model construction.

**Test to write first** (TDD):
```
book-actions.test.ts: table over local annotated/unannotated, cloud with/without mark, local-only (no evict), local with remote copy (evict), preview (mark/clear only), finished/unfinished basis; header title/author/state from ShelfEntry; row order exactly finish/unfinish -> optional evict -> divider -> optional clear -> optional remove; export absent and never emitted; inapplicable rows omitted; no disabled marker; model building performs zero reads; unknown/missing marks do not invent data.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Zero I/O on sheet model construction (NFR-02)
- [ ] Cloud rows include mark/clear-when-annotated/remove; preview excludes sync-only rows

---

### TASK-11 — Plain conflict label and library sync line

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-31, FR-33, NFR-06
**Files in scope**: `src/lib/sync/foreground-status.ts`, `src/lib/sync/foreground-status.test.ts`, `src/lib/sync/sync-line.ts`, `src/lib/sync/sync-line.test.ts`
**Agent**: typescript-engineer
**Tech context**: pure foreground sync status and library status-line derivation

**Description**:
Replace `FOREGROUND_STATE_LABELS.conflict`/the sync line with the catalog sentence `Two versions of a book need your choice. Open Synchronization to choose.` while keeping `conflict` in `NEEDS_READER` with its attention shape/mark and leaving every other state label unchanged. `#sync-line` remains plain prose with no nested control; the sync button already opens the panel where `Synchronized books` is reachable. Remove the old `Remote journal conflict; review required` wording from source and tests.

**Test to write first** (TDD):
```
sync-line.test.ts: conflict line equals the exact catalog sentence; mark remains the attention shape and agrees with the line; other states keep existing labels; no HTML/control markup in the line. foreground-status.test.ts: conflict is NEEDS_READER; the label is the exact sentence; no occurrence of 'journal conflict' or 'review required'; unrelated statuses and details unchanged.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No nested control or HTML element is introduced in the sync line

---

### TASK-12 — New native `restore_publication.rs` module and guarded restore transaction

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-04
**Spec refs**: FR-05, FR-06, FR-07, FR-10, NFR-03, NFR-04, NFR-05
**Files in scope**: `src-tauri/src/restore_publication.rs` (new), `src-tauri/src/lib.rs` (module declaration only; tests if the existing test module needs the new declaration), and the module's own tests
**Agent**: rust-engineer
**Tech context**: Rust SQLite `IMMEDIATE` transaction, revision CAS, journal v1/v2 value shapes, lease/trusted-window guards

**Description**:
Create the focused module of spec §5.1.1 implementing `RestoreRequest` parsing/validation, `restore_sync_publication` transaction and the exact value derivation. Follow the 11-step guard order: trusted window; structure validation (UUID/hex/safe revision/head limit 128); `admit_mutation`; one `IMMEDIATE` transaction; read `sync_document`/empty outbox; parse document (`Missing` → deferred local-divergence, `Limit` → refused journal-limit, `Corrupt` → storage-error); idempotent `operationId` check returning `unchanged` for the already-observed live head; revision CAS; expected rows (`books` incl. `removed=true`, `publication_content`, `reading_states`, or journal-only nulls); exact reviewed tombstone heads (zero-head compatibility path only with retained row and no observation); value derivation from the unique nearest causal live ancestor (v2: 15 `BOOK_V2_KEYS`, no sources; v1: 3 keys) or synthesized `withBookDefaults`-equivalent defaults from the retained 4-field metadata, refusing mismatch/unavailable; validate the resulting value with the journal-version parser before commit; caps; append one live `book` operation parented on reviewed heads, set observation, `UPDATE books SET removed=0 WHERE id=?1 AND removed=1` changing exactly one row only for a retained row, bump revision once, serialize and re-parse before commit, CAS update. Journal-only restore must create/change no `books`, `publication_content` or `reading_states` row. No metadata column write, outbox row, remote object change or provider request; every non-applied path rolls back. Reuse the minimal `pub(crate)` helpers exposed by TASK-04; do not edit `materialization_store.rs` for new logic. Wire the module declaration in `lib.rs` now; command handler wiring belongs to TASK-15.

**Test to write first** (TDD):
```
Module tests: (1) valid retained row request -> one live book op, observation set, removed 1→0, revision +1, original tombstone and all other operations unchanged, bytes/annotations/state untouched, 0 outbox rows, parse_document accepted; (2) repeat same operationId -> unchanged, 0 writes; colliding id -> refused invalid-selection; (3) stale revision/heads/expected row/state/content/removed -> closed outcome with 0 writes and unchanged digest; (4) non-empty outbox -> deferred pending-capture; missing document -> storage-error; corrupt document -> storage-error; (5) untrusted window -> caller-authorization-rejected; malformed request -> invalid-request; bad lease -> deferred reader-busy/contention; (6) journal-only tombstone with unique ancestor -> no local rows, v2 15-key value without sources; v1 3-key value; conflicting/no ancestor -> refused unavailable; ancestor/row mismatch -> deferred local-divergence; malformed candidate -> storage-error; (7) caps at 0/1/128/129 heads, 20,000 operations, 8 MiB and max revision; (8) injected mid-transaction failure rolls back; value never commits unless post-write parse succeeds.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No operation deletion/rewrite; one append, one observation and one revision bump on applied (FR-05, NFR-04)
- [ ] No metadata column, outbox row, remote delete, provider call or consent-version change (FR-06, FR-12, NFR-05)
- [ ] Every failure/refusal/contention path leaves the database digest and journal unchanged

---

### TASK-13 — Shared dialog components: `Sheet` subtitle, `ConfirmDialog` hold and `ReviewDialog`

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-14, FR-22, FR-29, FR-30, FR-34, NFR-06, NFR-07
**Files in scope**: `src/Sheet.svelte`, `src/ConfirmDialog.svelte`, `src/ReviewDialog.svelte` (new), `src/style.css` (dialog token additions only), `src/lib/settings-page.policy.test.ts` (dialog source-policy checks)
**Agent**: ui-designer
**Tech context**: Svelte 5 modal `<dialog>` patterns, bible §6.3.1 Sheet, §6.7 Dialog, §8 E-ink tokens

**Description**:
Extend `Sheet.svelte` with optional `subtitle?: string | null` rendered under the title and referenced by `aria-describedby` only when present; `ViewSheet` props/behaviour stay unchanged and initial focus remains the close icon button. Update `ConfirmDialog.svelte` with `aria-labelledby`/`aria-describedby`, optional `tone?: 'danger' | 'primary'` (default danger), optional `pending?: boolean` that blocks Escape/native cancel/close and repeat confirm while true, Cancel first in DOM and focus, and confirm verb in danger; remove stale `CANON GAP` comments and cite §6.7. Add `src/ReviewDialog.svelte` per spec §5.1.5: modal `<dialog>` with labelled heading, optional `pending`, optional `status` (`role="status"`), Escape `stopPropagation` and prevented while pending, native cancel prevented while pending, `ondismiss` fires exactly once, owner removes and restores focus. Add only needed shared dialog CSS tokens (Paper/Night/E-ink; no motion; 1.5 px E-ink edge). Out of scope: consumer wiring (TASK-17/21/23/25/27/29) and dead-class removal.

**Test to write first** (TDD):
```
settings-page.policy.test.ts additions (source-policy; components have no unit harness): Sheet contains optional subtitle rendered with aria-describedby only when present and ViewSheet props untouched; ConfirmDialog has aria-labelledby, aria-describedby, pending guards on cancel/Escape/repeat confirm, tone prop, Cancel before confirm, no stale CANON GAP; ReviewDialog file exists with dialog/showModal/labelled heading/status role/pending Escape+cancel guard/once dismissal; style.css has E-ink dialog edge and no review-panel-only duplicate rule. The new assertions fail before the edits.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Existing ViewSheet/ConfirmDialog flows keep their current behavior; pending block and Escape propagation are explicit
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-14 — UI design bible amendments for S and recorded canon gaps

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01
**Spec refs**: FR-34, FR-25, EC-06
**Files in scope**: `docs/canon/ui-design-bible.md`, `scripts/docs-policy.test.mjs` (bible assertions only)
**Agent**: ui-designer
**Tech context**: UI design canon authoring; bible §5, §6.3.1, §6.6, §6.7, §6.8, §9.3, §10; docs-policy tests

**Description**:
Amend the bible in the same change as localization copy: §6.6 removes the interim anchored menu and cloud-card-no-menu caveat and documents the built `Book actions` sheet (header title/author/state, LIB-013 rows, 56 px/24 px icon row anatomy, omitted not disabled rows, divider and danger rows, eviction asks no confirmation library-wide, named/counted confirmations, states); §6.7/§6.8 document the dialog/review anatomy, `Removed books` row/list/empty/Restore and the three inert `Obsidian`/`Book map`/`Quote export` placeholder sections and the fixed notes; §10 lists every new English/Italian string added in TASK-01; record the mockup divergence (no highlight/note counts and no eviction hint; OQ-05), the Removed books list/empty-state canon gap (OQ-19/OQ-25), the review-dialog anatomy gap and the canon-slice absence (OQ-24). Do not change design tokens or unrelated sections; do not claim device/live verification.

**Test to write first** (TDD):
```
Add failing docs-policy assertions: bible no longer contains the interim anchored-menu/cloud-card-no-menu caveat; §6.6 names the built Book actions sheet, eviction no-confirmation rule, named/counted confirmation and omitted-not-disabled rows; §6.7/§6.8 name Resume/Resolve/Choose heading copy, Removed books/Restore, placeholders in order and their note; §10 contains the new strings; the mockup counts/hint divergence and OQ-24/OQ-25 gaps are recorded. Then edit the bible; node --test scripts/docs-policy.test.mjs passes.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Every S departure and canon gap is recorded with its OQ reference; no tokens or unrelated sections change
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-15 — `restore_sync_publication` wiring, fixture and TypeScript adapter

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-04, TASK-07, TASK-12
**Spec refs**: FR-07, EC-22, NFR-10
**Files in scope**: `src-tauri/src/materialization_commands.rs`, `src-tauri/src/lib.rs`, `src-tauri/build.rs`, `src-tauri/capabilities/default.json`, `src-tauri/permissions/autogenerated/restore_sync_publication.toml`, `src-tauri/src/m4_wire_fixtures.json`, `src/lib/sync/native-repository.ts`, `src/lib/sync/native-repository.test.ts`, `src/lib/sync/native-wire.test.ts`
**Agent**: tauri-expert
**Tech context**: Tauri 2 typed IPC command registration, capability/permission drift checks, Rust↔TS fixture parity

**Description**:
Wire the new command exactly once through every drift-checked point: `materialization_commands.rs` binding in the trusted-window/shared-lease/dedicated-connection/spawn_blocking pattern; `lib.rs` import and `generate_handler!`; `build.rs` `COMMANDS`; `capabilities/default.json` `allow-restore-sync-publication` immediately after `core:default`; generated `permissions/autogenerated/restore_sync_publication.toml`; `m4_wire_fixtures.json` fixture entry 14 → 15; `native-repository.ts` `NativeMaterializationIpc.restoreSyncPublication` and `outcomeCommand('restore_sync_publication', encodeRestoreRequest, …)`; fixture/typescript loops and handler tests. Add the trusted-window rejection case for `restore_sync_publication` and the stale-revision fixture (revision 7 against stored 0 returns `stale-review`). Do not edit docs count or behavior copy here (TASK-22 owns docs; 50-command assertions are updated with policy in TASK-22/TASK-31). Run `node --test scripts/native-config.test.mjs`, the narrow Rust tests and native-wire tests.

**Test to write first** (TDD):
```
Update native-wire.test.ts/lib.rs fixture tests first: fixture has 15 entries including restore_sync_publication with the expected request/outcome; native-wire loops every fixture command and round-trips encode/decode; native-repository test asserts method mapping; Rust handler tests assert the 50-handler list includes restore once, `allow-restore-sync-publication` exists in capability order, untrusted window returns caller-authorization-rejected, and the stale fixture returns refused stale-review with 0 writes. Native-config tooling then passes; missing/misordered entries fail.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] All six drift points plus the trusted-window loop and fixture loop agree (EC-22)
- [ ] No docs count is guessed here; TASK-22 updates the documented 50 registered commands

---

### TASK-16 — Pure resume offer predicate, fraction and position helpers

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01, TASK-07
**Spec refs**: FR-26, FR-27, FR-28, NFR-02
**Files in scope**: `src/lib/sync/resume-review.ts`, `src/lib/sync/resume-review.test.ts`
**Agent**: typescript-engineer
**Tech context**: pure TypeScript resume planner and presentation helpers; no I/O/provider/body read

**Description**:
Replace `requiresChoice` with `offer: 'none' | 'single-remote' | 'multiple'` per spec §5.1.4: `'multiple'` when more than one usable candidate exists; `'single-remote'` only when `localCfi === null` (absent state or state with null CFI), exactly one usable candidate exists and its `deviceId !== localDeviceId`; otherwise `'none'`. Preserve `localCfi` null semantics and `expected.state` distinction; exclude malformed CFIs; never rank/preselect/auto-adopt; keep `keepLocal` (`{deviceId, cfi}`) and `planResumeAdoption`/`AdoptRequest` unchanged. Carry `fraction` from the progress head. Add pure helpers `positionText(fraction, strings)` (`0.42` → `42% through the book`, null → `Position saved`), device label numbering only when several remote devices exist (never “Device 2” for a sole remote), and catalog-driven time/label formatting.

**Test to write first** (TDD):
```
resume-review.test.ts: offer matrix — localCfi null + one remote -> single-remote; localCfi null + local-only candidate -> none; localCfi set + one remote -> none; >1 usable candidates -> multiple (any localCfi); zero/malformed CFIs -> none; local candidate same as local position is not offered as remote; both absent-state and state-with-null-CFI trigger single-remote when one remote exists; candidate fraction copied; positionText(0.42) and null exact; device labels for one remote omit numbering, two remotes number consistently; keepLocal/start-from-beginning plan writes nothing; no I/O or body read.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `AdoptRequest`, `ResumeSelection` and native wire are unchanged
- [ ] No provider/body read and no auto-adopt or preselection path exists

---

### TASK-17 — Settings components: Removed books level, Restore row and inert placeholders

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01, TASK-02, TASK-08, TASK-13
**Spec refs**: FR-01, FR-02, FR-03, FR-13, FR-24, FR-32, NFR-01, NFR-06, NFR-07, NFR-08
**Files in scope**: `src/SettingsPage.svelte`, `src/RemovedBooks.svelte` (new), `src/SyncSettings.svelte` (level/back wiring only), `src/lib/settings-page.policy.test.ts` (Settings source checks)
**Agent**: ui-designer
**Tech context**: Svelte 5 modal Settings page, bible §6.8 two-line Row/Folder page, §6.7 Dialog, §10 strings; `SettingsStrings` only

**Description**:
Extend `SettingsPage.svelte` to the three explicit levels (`page`, `sync-setup`, `removed-books`) with explicit rendering per level (no `{:else}` fallthrough), typed `confirming: 'disconnect' | null`, page-owned `restoringId` and notice state, and `settingsBack` usage; add the always-present `Removed books` two-line Row after `Last synchronized` and before `Disconnect` with forward chevron and `1 book`/`N books` detail only when non-zero, independent of `ready`/unreadable/preview state; render the three inert sections `Obsidian`, `Book map`, `Quote export` in that order after `Synchronization`, each with `h3.settings-section-label` and one muted `p.settings-note`, zero interactive/focusable elements, zero `lib/settings` import and zero `settings_load`/`settings_save`/`settings_reset` calls. Add `RemovedBooks.svelte` per the §5.1.5 props contract: `Back` first, list of rows with title, author only when present, 48 px `Restore` control, `No removed books.` empty note, bounded status/alert notice, focus targets for SettingsPage; no nested dialog and no extra read. `SyncSettings.svelte` gets only the level/back hook needed and stays within its 350-line budget. Remove stale `CANON GAP` comments in touched files and cite the real bible §6.8/§6.7. No new style classes beyond reused canon classes unless required.

**Test to write first** (TDD):
```
settings-page.policy.test.ts additions fail first: SettingsPage has explicit branches for all three levels and no removed-books fallthrough; removed row independent of ready; placeholders are exactly three inert sections in order with zero button/input/a11y focus markup, zero lib/settings import and zero settings_* calls; RemovedBooks has Back + Restore rows + empty note and no nested dialog; no hard-coded catalog literals or stale CANON GAP in touched Svelte; SyncSettings line count <= 350 and no new settings read. Existing strings/back-stack tests remain green; behavior proof follows in TASK-26.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Placeholders add 0 native settings calls and 0 interactive elements (FR-13, NFR-01)
- [ ] Removed books Row/list renders without snapshot readiness and issues no read/provider call (FR-01, FR-02)
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-18 — V runbook core: M5 rule, real fixture, blocked S scenarios, checklist and native-smoke annex

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-14
**Spec refs**: FR-36, FR-37, FR-38, FR-39, FR-40, FR-44, NFR-11
**Files in scope**: `docs/evidence/runbooks/m5-installed-runtime.md`, `docs/two-device-sync-checklist.md`, `docs/native-smoke.md`, `scripts/docs-policy.test.mjs` (runbook/checklist/native-smoke assertions only)
**Agent**: tauri-expert
**Tech context**: native installed-runtime runbook, evidence truthfulness, docs-policy tests

**Description**:
Rewrite the M5 runbook to the validator-consistent rule: blocked rows never become `pass`; an executed installed run is a new reviewed row or an explicitly re-pinned policy change; obligation/gate closure requires an observed `verified-release`/`release` pass with package digest, blocker null and the eight native steps passed; all six `m5-*` rows stay blocked and `AC-01`–`AC-08`/`AC-14` open. Fix the fixture section to name `tests/fixtures/native-smoke/minima-smoke.epub` with SHA-256 `36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46`; record the hostile-EPUB inventory as an owner-blocked prerequisite with no nonexistent path. Add blocked S scenarios (Settings Removed books/Restore, inert placeholders, book-actions sheet on local/cloud cards, single remote offer with start-from-beginning and no auto-adopt, cover sync, build-key hiding the app-key field), the Flatpak launcher-icon and document-portal picker-label check, and owner prerequisites (hosts, device matrix, test accounts, app registration/redirect, owned test folder, `MINIMA_DROPBOX_APP_KEY`), keeping every scenario not run. Update checklist cases 1, 4, 6 and 8 for the current base (build-key hiding, explicit single offer with position/start/no auto-adopt, Settings → Removed books → Restore with EPUB/cover objects present, current cover wording preserving PR #64 only when present), keep `Status: not run` and state a filled checklist is not evidence; remove stale `planned for milestone S`, `There is no Restore yet`, `Settings is not built`. Add only an annex to `docs/native-smoke.md` stating S/provider scenarios are outside the fixed eight-step protocol and not verified; keep steps/fixture tokens unchanged. Add failing docs-policy assertions for these requirements and no-pass/secret scans; no pass, fixture or secret is fabricated.

**Test to write first** (TDD):
```
docs-policy.test.mjs first: assert the runbook contains the corrected promotion rule and no blocked→pass instruction; names the real fixture path + digest and owner-blocked hostile inventory; lists all S scenarios, Flatpak icon/picker-label checks and owner prerequisites; contains no secret value or pass claim. Assert the checklist cases 1/4/6/8 phrases, `Status: not run` and 'a filled checklist is not evidence', and absence of stale S-era phrases. Assert native-smoke keeps the eight step tokens/ordering and annex wording and contains no pass claim. Seeded insertion of 'blocked to pass' or a fabricated pass/secret fails. Then edit the three docs and run the policy suite.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No `m5-*` row is changed from blocked, no native step is added and no secret value appears (FR-44)
- [ ] Current base is stated honestly (PR #65 present; PR #64 only if merged in pre-flight) (OQ-15)

---

### TASK-19 — `MaterializationSession`: restore flow, fraction equality and review loading

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-07, TASK-08, TASK-15, TASK-16
**Spec refs**: FR-04, FR-05, FR-07, FR-26, FR-28, FR-29, NFR-02, NFR-05
**Files in scope**: `src/lib/sync/materialization-session.ts`, `src/lib/sync/materialization-session.test.ts`
**Agent**: typescript-engineer
**Tech context**: TypeScript materialization session ports, mutation lease/capture/settle/revision/refresh sequencing

**Description**:
Extend `MaterializationCommands`/`MaterializationSession` with optional `restoreSyncPublication` and `restorePublication(plan, flow)` sharing the existing consumed/in-flight, lease acquisition/release, settle/capture, revision revalidation, refresh and `leaseReleaseFailed` guarantees; map applied/unchanged to refresh and deferred/refused to fixed copy, send exactly one typed command, ignore duplicate/late activation, never call a provider. Update `copyResumeReview`/`sameResumeReview` to copy/compare `fraction` so fraction drift is `stale-review`, while `AdoptRequest` stays unchanged. Update `loadResumeReview`/result handling to use the new `offer` discriminant from TASK-16 and keep zero writes/provider/body reads; `keepLocal`/start-from-beginning writes nothing.

**Test to write first** (TDD):
```
materialization-session.test.ts: restorePublication acquires one lease, sends exactly one restore_sync_publication with the reviewed expected/heads/revision, refreshes on applied and unchanged, maps deferred/refused messages, propagates leaseReleaseFailed without retrying a committed outcome, ignores duplicate/late/cancelled calls, rolls back busy/contention; copy/same review: changing only fraction makes the review stale, copies all fields; loadResumeReview: single-remote/multiple/none offer with zero writes/network/body reads; start-from-beginning writes no adoption.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Restore uses the same lease/revision/refresh guarantees as remove and leaves provider/consent state untouched (NFR-05)
- [ ] No `AdoptRequest` or native adopt wire change is introduced (FR-28)

---

### TASK-20 — Native journal-only removal in `run_removal`

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-04
**Spec refs**: FR-11, FR-12, NFR-04, NFR-05
**Files in scope**: `src-tauri/src/materialization_store.rs` (and its test module)
**Agent**: rust-engineer
**Tech context**: Rust guarded removal transaction, journal append, synthetic expected rows

**Description**:
Implement spec §5.1.2's changed semantics: retain-row removal keeps every existing guard and sets `books.removed = 1`; a journal-only live cloud identity (`expected.metadata = null`, `state = null`, `content = null`, `removed = false`, no `books`/`publication_content`/`reading_states` rows) with a non-empty `reviewedHeads` equal to the current `book` head set appends one null `book` operation parented on those heads, sets `observed`, and bumps revision once with zero local rows created or changed; an all-tombstone identity returns `unchanged`. All stale/conflicting/pending/outbox/collision/limit/lease/parse outcomes stay closed and write nothing. No metadata column, outbox row, highlight/progress tombstone, provider request or remote delete.

**Test to write first** (TDD):
```
materialization_store.rs removal tests: retained-row path unchanged; journal-only live identity with exact non-empty heads -> one null book op, observed updated, revision +1, no books/content/state rows, 0 outbox rows, digest changes only by that journal append; all-tombstone -> unchanged; stale revision, moved/live head set, pending outbox, expected row mismatch, duplicate/colliding operation id, 129 heads, journal limits, busy lease -> existing closed reasons with 0 writes; no provider/remote-delete call; apply_book still refuses removed rows.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Journal-only removal creates zero local rows and deletes no remote object (FR-11, FR-12)
- [ ] Every refusal/deferral path leaves the database digest unchanged (NFR-04)

---

### TASK-21 — `BookCard` gestures and `BookActionsSheet` component

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01, TASK-03, TASK-10, TASK-13
**Spec refs**: FR-14, FR-15, FR-16, FR-17, FR-18, FR-19, FR-20, FR-21, FR-24, FR-25, NFR-06, NFR-07, NFR-08
**Files in scope**: `src/BookCard.svelte`, `src/BookActionsSheet.svelte` (new), `src/style.css` (remove `.book-menu`, add sheet row/divider tokens only), `src/lib/settings-page.policy.test.ts` (book-component checks)
**Agent**: ui-designer
**Tech context**: Svelte 5 gestures, bible §6.3.1 Sheet, §6.6 Book actions, §5 icons, §8 E-ink

**Description**:
Remove the anchored `.book-menu`, placement/outside-dismiss listeners, hard-coded labels, disabled-row state and stale `CANON GAP` from `BookCard.svelte`. Keep and widen long press with movement slop + `pointercancel` cancellation, right-click/contextmenu, keyboard menu key and the focus-only `Book actions` button to local and cloud covers; folder tiles ignore gestures; a tap still only opens/downloads; long-press release opens nothing/downloads nothing; the trigger exposes `aria-haspopup="dialog"`, `aria-expanded`, and the book title description; `BookCard` only reports `onactions(trigger)`. Build `BookActionsSheet.svelte` on `Sheet` with optional subtitle (`author · On this device`/`Not on this device` from `ShelfEntry`), close icon initial focus, LIB-013 rows from `bookActionModel` (56 px min, 24 px line icon + label, omitted inapplicable rows, no disabled rows, `page.rule` divider before danger rows, `chrome.danger` clear/remove), notices inside the dialog, and the preview-only supported actions policy. No `Export…` row. No native read on open. Remove `.book-menu` CSS and add only needed sheet row/divider tokens; preserve ViewSheet styles.

**Test to write first** (TDD):
```
settings-page.policy.test.ts additions fail first: BookCard contains no .book-menu, no hard-coded action labels, no disabled-row logic, handles contextmenu/menu key/long-press movement/pointercancel and exposes aria-haspopup/aria-expanded/title; folder suppression remains in LibraryGrid contract; BookActionsSheet exists, uses Sheet, model rows, 56 px/24 px markers, page.rule divider before danger rows, no Export row, no disabled attribute, notices slot; style.css has no .book-menu rule and keeps ViewSheet rules; no stale CANON GAP. Behavior proof follows in TASK-28.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No action buttons are added to the grid and no sheet opens for folder cards (FR-15)
- [ ] Sheet opens with 0 native/provider reads and omits inapplicable rows rather than disabling them (NFR-02)
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-22 — Live design and progress documents reflect S and current reality

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-15, TASK-16, TASK-18
**Spec refs**: FR-35, FR-34, EC-24, NFR-11
**Files in scope**: `docs/sync.md`, `docs/architecture.md`, `docs/reading-core.md`, `docs/development.md`, `DEVELOPMENT.md`, `scripts/docs-policy.test.mjs` (live-doc assertions only)
**Agent**: tauri-expert
**Tech context**: minima design and progress documentation; command-table count and docs-policy tokens

**Description**:
Update live docs without rewriting history: `docs/sync.md` documents the restore descendant rule, tombstone clearing, journal-only cloud removal/restore and no remote deletion while keeping pinned tokens (`remove_sync_publication`, tombstone/retain wording); `docs/architecture.md` reflects the built Settings page/book-actions sheet/review dialogs and the 50 registered commands; `docs/reading-core.md` records the single remote-position offer rule and keeps CFI/local-pace/225 assertions; `docs/development.md` removes the stale absent-canon sentence and keeps deterministic validation sections; `DEVELOPMENT.md` adds a new truthful S/V-prep entry with no history rewrite or fabricated installed/live pass. Add failing docs-policy assertions for the new wording/absence of stale phrases before editing. Out of scope: runbooks/checklist (TASK-18), evidence README/register (TASK-24).

**Test to write first** (TDD):
```
docs-policy.test.mjs first: assert docs/sync.md contains restore descendant/tombstone clearing/no remote delete and no 'no restore action exists yet'; docs/architecture.md contains built Settings/sheet/review wording and '50 registered commands'; docs/reading-core.md contains the single-remote-offer rule and no '>1 only' sentence; docs/development.md does not say the canon is absent; DEVELOPMENT.md has the new S/V-prep entry and historical entries unchanged. Existing pinned tokens/assertions remain green; seeded stale phrases fail.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Pinned docs-policy tokens and reading-core assertions stay intact
- [ ] No installed/device/live pass is claimed; no historical DEVELOPMENT entry is rewritten

---

### TASK-23 — Modal review components: `ResumeReview`, `AnnotationReview`, `RemoteCatalog`

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-01, TASK-13, TASK-16
**Spec refs**: FR-27, FR-29, FR-30, FR-33, FR-25, NFR-06, NFR-07
**Files in scope**: `src/ResumeReview.svelte`, `src/AnnotationReview.svelte`, `src/RemoteCatalog.svelte`, `src/style.css` (remove `.review-panel` rules only), `src/lib/settings-page.policy.test.ts` (review source checks)
**Agent**: ui-designer
**Tech context**: Svelte 5 modal `<dialog>` via `ReviewDialog`, bible §6.7/§6.8/§9.3, catalog-backed copy, E-ink tokens

**Description**:
Convert all three inline review panels to `ReviewDialog` modals with one contract. `ResumeReview`: heading `Resume reading`; 48 px radio rows with no preselection; primary `Use this position` disabled until a choice; secondary `Keep this device’s position` when local CFI exists else `Start from the beginning`; `Cancel`; position text from `positionText` (fraction or fallback); device labels never “Device 2” for a sole remote; CFIs/operation IDs/heads behind `<details>`; loading/failure messages inside with `role="status"`; pending holds Escape/cancel/close and repeat confirm; late results after dismissal ignored. `AnnotationReview`: heading `Resolve this highlight`, loading on mount without auto-confirm, alternatives/no preselection, `Use this version`/explicit choice copy, same pending/Escape/cancel/focus contract. `RemoteCatalog`: selected-version review becomes the same modal heading `Choose a version` with `Use this version`, exposes `back()` and cancels open annotation/version dialogs when the panel closes or Settings opens; focus returns to the annotation/version trigger or surviving catalog target. Remove `.review-panel` CSS and stale `CANON GAP` comments; no hard-coded English labels. Keep `AdoptRequest` unchanged.

**Test to write first** (TDD):
```
settings-page.policy.test.ts additions fail first: all three components use ReviewDialog/<dialog>, no .review-panel, no stale CANON GAP, labels from catalog, ResumeReview has 48 px radio markup, disabled-until-choice primary, localCFI null branch `Start from the beginning`, details technical block, pending Escape guard; AnnotationReview/RemoteCatalog have labelled headings and pending/cancel guards; RemoteCatalog cancels its dialog on close/settings signal. Existing review pure tests stay green; behavior proof follows in TASK-30.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No `.review-panel` inline code or stale `CANON GAP` remains (FR-30)
- [ ] No preselection, auto-confirm or auto-adopt path exists; `AdoptRequest` and native wire unchanged
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-24 — Evidence README M5 section, register policy and conditional V-prep row

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: yes
**Depends on**: TASK-06, TASK-18, TASK-22
**Spec refs**: FR-41, FR-42, FR-44, NFR-11
**Files in scope**: `docs/evidence/README.md`, `docs/evidence/register.json`, `scripts/check-evidence.test.mjs`
**Agent**: tauri-expert
**Tech context**: evidence register schema/validator rules, M2–M5 provenance, docs truthfulness tests

**Description**:
Add the M5 section to `docs/evidence/README.md` listing the six blocked `m5-*` rows and the Linux/browser supporting rows, explicitly stating neither is installed evidence; expand Pending checks with owner-blocked prerequisites/checks (hosts, device matrix, accounts, `MINIMA_DROPBOX_APP_KEY`, Flatpak icon and picker label, UT-1, M5 runbook, screen-reader walks, device measurements); extend the clean-checkout list with the M5 runbook, reports, fixture and V-prep artifacts without rewriting M2–M4 history. Extend `scripts/check-evidence.test.mjs` policy: `m5-` remains reserved for the six blocked rows and Linux/browser supporting rows (reject synthetic m5 source-review/pass); `v-prep-` rows pass only with `landed-component`/`source-review`, `provider: 'n/a'`, 64-hex artifact digest and 40-hex commit; all six `m5-*` stay blocked and `AC-01`–`AC-08`/`AC-14` stay open with `closing: []`; fabricated pass/secret records are rejected. Add exactly one reviewed `v-prep-` row only if the orchestrator supplies a verified real V-prep commit and artifact SHA-256 (bind that commit; no placeholder); if no stable commit exists before merge, omit the row and record the debt in README prose per OQ-16. Never alter historical rows or `m5-*` dispositions. Run `node scripts/check-evidence.mjs` and the policy tests.

**Test to write first** (TDD):
```
check-evidence.test.mjs additions fail first: fixture register with a valid v-prep landed-component/source-review row (valid commit/digest/provider n/a) passes; missing commit/digest, m5- prefix source-review, or pass row fails; blocked-to-pass edit fails; fabricated installed/live pass and secret-shaped values fail; M5 assertion keeps six m5 IDs blocked and AC-01..08/14 open closing []. README assertions require M5 section, supporting-row distinction, pending owner checks and clean-checkout artifact paths. Then update README/register/tests; node scripts/check-evidence.mjs exits 0.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Historical M2–M4/M5 rows and obligations are untouched; 6/6 `m5-*` rows remain `blocked` (FR-44)
- [ ] No placeholder commit/digest or secret is written; the conditional-row path is respected (OQ-16)

---

### TASK-25 — App Settings integration: removed rows, restore flow and layer routing

**Wave**: 6
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-02, TASK-05, TASK-07, TASK-08, TASK-15, TASK-17, TASK-19
**Spec refs**: FR-01, FR-02, FR-03, FR-04, FR-13, FR-24, FR-32, NFR-01, NFR-06
**Files in scope**: `src/App.svelte`, `src/lib/settings-page.policy.test.ts` (App source checks)
**Agent**: ui-designer
**Tech context**: Svelte 5 composition root, Settings modal wiring, focus restoration and Android Back routing

**Description**:
In `App.svelte`, derive `removedJournal = journalRemovedBooks(local.journal)` beside `annotationConflicts` in `loadCatalog()` and pass `removedRows = buildRemovedBooks({entries: shelvedCatalog?.entries ?? null, journalRemoved})` into Settings on the already-loaded catalog/journal (no new read on open/level switch). Pass `onrestore(row)` that builds `expected` from the displayed row plus retained state only for a native row, calls `planRestore` then `MaterializationSession.restorePublication`, refreshes library/catalog/journey on applied/unchanged, returns the fixed result message, keeps the row/focus on failure, and sets the page `restoringId`/notice. Route `settingsBack` levels (`page`/`sync-setup`/`removed-books`) and pending Restore holds through Back/Escape/Android Back; focus returns to gear, provider row, Removed books row, Disconnect or the next Restore/Back per spec; avoid `dialog[open]` queries in `goBack`; pass Settings strings/preview flags so Removed books row and placeholders render before ready/unreadable/preview. Keep `notices` inside the Settings page; no provider/native read on open or level switch.

**Test to write first** (TDD):
```
settings-page.policy.test.ts additions fail first: App derives/passes removedJournal/removedRows and onrestore, imports removed-books/planRestore/restorePublication, wires restored refresh and page restoring state, removes Settings two-level assumptions, has no dialog[open] query in goBack, uses settingsBack for three levels and pending restore hold. Run narrow vitest and `npm run check` (sole frontend writer in this wave). Behavior proof is completed in TASK-26; no provider calls or new listing command.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Opening Settings/Removed books adds 0 native reads and 0 provider requests (NFR-01)
- [ ] Restore success/failure refresh, copy and focus rules match FR-04; pending Restore holds all navigation (FR-03)
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-26 — Settings, Removed books and placeholder e2e with shared e2e names/helpers

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-13, TASK-17, TASK-25
**Spec refs**: FR-01, FR-02, FR-03, FR-04, FR-13, FR-24, FR-33, NFR-01, NFR-06, NFR-07, NFR-08, NFR-10
**Files in scope**: `e2e/support/names.ts` (new), `e2e/support/sync-ui.ts`, `e2e/settings-page.spec.ts`, `e2e/settings-appearance.spec.ts`, `e2e/sync-settings.spec.ts`, `e2e/cloud-panel.spec.ts` (settings mocks/assertions), `e2e/native-storage.spec.ts` (settings mocks/assertions)
**Agent**: test-writer-fixer
**Tech context**: Playwright Chromium/WebKit with strict mocked Tauri IPC, shared accessible-name constants, three appearances

**Description**:
Create `e2e/support/names.ts` exporting accessible names/labels derived from `CATALOG.en` (Settings, Removed books, placeholders, book-actions/review/lifecycle names used by later suites), and extend `sync-ui.ts` with `openRemovedBooks`/`restoreRemoved`. Update all settings-opening specs' strict mocks and assertions: `Removed books` row after `Last synchronized` before `Disconnect` with `1 book`/`N books` (none at zero), list of native + journal-only rows in title order with filename fallback/author only when present, empty `No removed books.` with only Back focusable, Restore pending hold/duplicate activation, applied row removal/focus next Restore or Back/`role="status"`, failure row retained/`role="alert"`/focus Restore, Back/Escape/Android Back one-level steps with focus targets, not-ready/unreadable/preview independence (no `Not connected` flash), placeholders `Obsidian`, `Book map`, `Quote export` in order with 0 focusable/interactive elements and 0 native/`settings_*` calls, 390 px/200% no clipping and Paper/Night/E-ink tokens. Replace old absence assertions with positive checks; no test deleted/skipped/weakened. Keep existing slice-1 sync/setup/Disconnect regressions green.

**Test to write first** (TDD):
```
Write failing Playwright assertions first: settings-page.spec.ts renders the Removed books Row/list/empty/Restore applied+failed/focus/back/Escape/Android Back and placeholders; settings-appearance.spec.ts checks placeholders/row/list tokens in Paper/Night/E-ink, 390 px and 200% text with no controls; sync-settings/cloud-panel/native-storage strict mocks accept the new Settings payload and assert 0 settings_load/save/reset and 0 provider calls on open/level switch. Update helpers/names and implementations expected in tests; run targeted specs on Chromium and WebKit; a seeded old absence assertion fails before edits.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] No stale absence assertions for Removed books/placeholders remain; shared names are used for renamed labels (FR-33)
- [ ] 0 native calls on open/level switch and 0 `settings_*` calls asserted (NFR-01)
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-27 — App book-actions sheet, confirmation dialogs and removal/eviction integration

**Wave**: 8
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-02, TASK-08, TASK-09, TASK-19, TASK-20, TASK-21
**Spec refs**: FR-14, FR-15, FR-16, FR-17, FR-18, FR-19, FR-20, FR-21, FR-22, FR-23, FR-24, FR-33, NFR-02, NFR-05
**Files in scope**: `src/App.svelte`, `src/style.css` (remove `.lifecycle-confirmation` only), `src/lib/settings-page.policy.test.ts` (App/sheet source checks)
**Agent**: ui-designer
**Tech context**: Svelte 5 composition root, explicit `LibraryLayers` stack, lifecycle session calls, focus fallbacks

**Description**:
Integrate the sheet and confirmations in `App.svelte`: own `bookActionsKey`/trigger state, mount `BookActionsSheet` once from `bookActionModel` over live entries/marks/catalog, gate opening on settings/reviews/confirmation/transition/open-dialog state, close on removal/entry disappearance and return focus to the invoking visible card/folder member or fallback (never detached). Wire mark/unmark/clear through existing `BookActions` lease/outcome port with fixed busy/changed/failed notices and no position change; clear opens the counted `ConfirmDialog` with `Cancel` first and `Clear` danger + pending hold; eviction executes `planLifecycle…`+`confirmLifecycle` immediately with no confirmation library-wide; `Remove from library` opens the named `ConfirmDialog` (`Remove “<title>” from the library on all devices?`), Cancel first/`Remove` danger/pending hold, then publishes local/cloud removal through the session, closes the sheet, refreshes, hides the card, keeps local data and shows fixed failure/success copy. Add explicit `book-actions`/`confirmation` layer routing in `goBack`/`escapeInner`/`backNeeded`/`canOpenDownload`; no `dialog[open]` DOM query; keep `role="status"` notices outside/closed dialogs as required; remove the inline `.lifecycle-confirmation` rendering and dead CSS; preview offers only mark/clear with 0 native calls.

**Test to write first** (TDD):
```
settings-page.policy.test.ts additions fail first: App owns bookActionsKey/sheet mount/confirmation state, uses explicit LibraryLayers book-actions/confirmation, routes Escape/Back one layer, has no dialog[open] query, no inline lifecycle-confirmation, gates sheet triggers during other layers; BookActionsSheet receives model/strings/actions and sheet closes on removal; notices and focus fallback hooks present. Run narrow vitest and `npm run check` (sole frontend writer). Behavior proof follows in TASK-28; no native/provider call on sheet open, no remote delete.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Eviction asks no confirmation anywhere and removal erases no local data/remote object (FR-20, FR-21)
- [ ] Sheet/confirmation layers close exactly one per Escape/Back with focus fallback and no `dialog[open]` query (FR-22, FR-23)
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-28 — Book-actions sheet, confirmation, cloud-removal and layer e2e

**Wave**: 9
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-20, TASK-26, TASK-27
**Spec refs**: FR-11, FR-12, FR-14–FR-24, FR-32, FR-33, NFR-02, NFR-05, NFR-06, NFR-07, NFR-10
**Files in scope**: `e2e/book-actions.spec.ts`, `e2e/library-grid.spec.ts`, `e2e/library-layers.spec.ts`, `e2e/preview-marks-storage.spec.ts`, `e2e/materialization-lifecycle.spec.ts`, `e2e/cloud-panel.spec.ts`
**Agent**: test-writer-fixer
**Tech context**: Playwright Chromium/WebKit mocked native layer, gesture/layer/focus/appearance assertions

**Description**:
Update and extend the six specs using `e2e/support/names.ts`: cover sheet opening via long press (threshold, movement/`pointercancel` cancel, release no open/download), right-click, keyboard menu key and focus-only `Book actions` on local and cloud cards; folder tiles ignore gestures; tap only opens/downloads; no grid action buttons; header title/author/`On this device`/`Not on this device`; LIB-013 row order with `Export…` absent, 56 px rows, 24 px line icons, omitted not disabled rows, divider + `chrome.danger` for clear/remove; close icon initial focus, Escape/Back one layer, focus return/fallback; mark/unmark busy/changed/failed sentences without position change; clear counted dialog singular/plural/zero-write/pending hold; immediate eviction no confirmation library-wide (including synchronized-books list) with `Not on this device`; named removal dialog title/body/Cancel-first/Remove danger/pending hold/cloud removal card hidden, listed for Restore, 0 remote object deletes/0 provider calls; preview offers only mark/clear with 0 native calls; 390 px/200% and Paper/Night/E-ink checks; remove assertions for `.book-menu`, `.lifecycle-confirmation`, disabled rows and old jargon. Update all strict mocks. No test deleted/skipped/weakened.

**Test to write first** (TDD):
```
Rewrite/add failing Playwright tests first for every bullet above, using shared names; assert exact new copy and absence of old jargon; mock commands throw on unexpected calls and assert no provider/network/delete; assert focus targets and one-layer Escape/Back; assert 56 px rows, 24 px icons, danger/divider colors in Paper/Night/E-ink and no clipping at 390 px/200%; assert preview zero native calls. Run these specs on Chromium and WebKit after implementation.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] All six specs pass on Chromium and WebKit; 0 provider requests and 0 remote deletes asserted (NFR-05)
- [ ] No `.book-menu`, `.lifecycle-confirmation`, disabled-row or old jargon assertions remain
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-29 — App review dialog, single-offer resume and RemoteCatalog integration

**Wave**: 10
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-02, TASK-16, TASK-19, TASK-23
**Spec refs**: FR-23, FR-26, FR-27, FR-28, FR-29, FR-30, NFR-02, NFR-06
**Files in scope**: `src/App.svelte`, `src/lib/settings-page.policy.test.ts` (App/review source checks)
**Agent**: ui-designer
**Tech context**: Svelte 5 composition root, modal review layer, resume flow gating and focus restoration

**Description**:
Wire the new `ResumeReviewResult.offer` into `openExisting` and dialogs: mount `ResumeReview` as a modal only for `offer !== 'none'` (multiple or null-local CFI + exactly one remote), never preselect/auto-adopt, keep `Start from the beginning` on the existing `keepLocal` path with 0 adoption writes, keep `cancel`/dismiss position unchanged with focus back to the invoking card/folder member, propagate `fraction` presentation data without changing `AdoptRequest`/native wire, and ignore late results after external dismissal via flow generation. Add `review` to the explicit `LibraryLayers` stack above folder/grid and route Escape/Back to close only the topmost review/dialog; make dialog-open gating and `canOpenDownload` check explicit layer booleans. Mount `AnnotationReview` as a modal in the RemoteCatalog/sync-panel flow and ensure `RemoteCatalog` cancels its annotation/version dialogs when the panel closes or Settings opens. Keep loading/failure/status copy inside dialogs and focus returning to the annotation/version trigger or surviving catalog/folder target. Remove old inline review branches and `dialog[open]` queries; no provider/body reads added.

**Test to write first** (TDD):
```
settings-page.policy.test.ts additions fail first: App switches on offer none/single-remote/multiple, mounts ReviewDialog-based ResumeReview/AnnotationReview, routes explicit review layer in goBack/escapeInner/backNeeded/canOpenDownload with no dialog[open] query, passes fraction/position data, cancels RemoteCatalog dialogs on Settings/panel close, keeps late-result flow guard. Run narrow vitest and `npm run check` (sole frontend writer). Behavior proof follows in TASK-30; no auto-adopt/preselection/write on cancel or start-from-beginning.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `offer='none'` opens locally with 0 writes; single-remote and multiple mount a labelled modal without preselection (FR-26, FR-29)
- [ ] No `AdoptRequest` or native wire change; no provider/body read on review load (FR-28, NFR-02)
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-30 — Review, resume, conflict, copy and accessibility e2e

**Wave**: 11
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-10, TASK-11, TASK-20, TASK-26, TASK-28, TASK-29
**Spec refs**: FR-26–FR-33, FR-12, FR-23, FR-44, NFR-02, NFR-05, NFR-06, NFR-07, NFR-10
**Files in scope**: `e2e/materialization-reviews.spec.ts`, `e2e/catalog-conflict.spec.ts`, `e2e/accessibility.spec.ts`, `e2e/settings-appearance.spec.ts`, `e2e/cloud-panel.spec.ts`, `e2e/foreground-sync.spec.ts`, `e2e/library-grid.spec.ts`, `e2e/library-layers.spec.ts`
**Agent**: test-writer-fixer
**Tech context**: Playwright Chromium/WebKit, mocked native layer, appearance/accessibility/structural assertions

**Description**:
Update and extend the specs using shared names: single remote offer for absent-state and null-CFI variants with exactly one remote candidate (modal Review Dialog labelled, focus moved inside, one 48 px radio row no preselection, `Use this position` disabled until choice, `Start from the beginning` 0 adoption writes, cancel/Escape no position change and focus return, no auto-adopt), multi-candidate dialog, zero/local-only/malformed cases open with no offer; fraction `0.42`/null rendering and drift stale; CFIs/IDs/heads inside `<details>`; sole remote device unnumbered; pending hold Escape/close/repeat, late results ignored; folder Escape closes only the review; AnnotationReview and version review dialogs (loading/failure inside, no preselection/explicit `Use this version`, pending/cancel, `RemoteCatalog` cancels on panel close/Settings open, focus return); conflict two-version sentence + attention mark/`NEEDS_READER` and sync button opens panel with `Synchronized books`; absence of all six jargon strings; removal/restore copy truth; cloud-card removal/provider/remote-delete assertions; 390 px/200% text, reduced motion, Paper/Night/E-ink, accessibility settings/focus. Update strict mocks; no test deleted/skipped/weakened.

**Test to write first** (TDD):
```
Write/add failing Playwright tests first for the full matrix: resume offer single/multi/none with absent/null-CFI/local-only/malformed; dialog role/name/focus/no-preselection/disabled primary/start-from-beginning 0 writes/cancel focus; fraction/copy/details/numbering/pending/late results/folder Escape; annotation+version dialog contract; conflict wording/attention/panel reachability; jargon absence and named removal copy; cloud remove/no remote delete; accessibility and three-appearance/200% checks; assert 0 provider/remote-delete calls. Run after implementation on Chromium and WebKit.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] All listed specs pass on Chromium and WebKit with 0 provider calls/remote deletes (NFR-05)
- [ ] No old jargon, inline `.review-panel`, stale CANON GAP text or old promise in assertions remains
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-31 — Final source-policy and tooling strengthening with seeded violations

**Wave**: 12
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-06, TASK-18, TASK-22, TASK-24, TASK-30
**Spec refs**: FR-25, FR-34, FR-35, FR-36, FR-37, FR-38, FR-40, FR-41, FR-42, FR-44, NFR-08, NFR-10, NFR-11
**Files in scope**: `src/lib/settings-page.policy.test.ts`, `scripts/docs-policy.test.mjs`, `scripts/check-evidence.test.mjs`, `scripts/native/flatpak.test.mjs`
**Agent**: typescript-engineer
**Tech context**: Node test runner source-policy checkers, seeded-violation tests, docs/evidence truthfulness

**Description**:
Consolidate and strengthen the policy checks required by FR-25/FR-42 without weakening any existing check: `settings-page.policy.test.ts` scans every touched Svelte component (`SettingsPage`, `RemovedBooks`, `BookActionsSheet`, `BookCard`, `RemoteCatalog`, `AnnotationReview`, `ResumeReview`, `ReviewDialog`, `ConfirmDialog`, `Sheet`) for no hard-coded catalog literals, no stale canon-absent `CANON GAP` (remaining notes cite the bible section), placeholders have 0 interactive/focusable elements/0 `settings_*` calls/0 `lib/settings` imports, `goBack` has no `dialog[open]` query, single settings read call site, and line budgets are green; each checker has a seeded-violation fixture that fails. `docs-policy.test.mjs` scans the M5 runbook and `native-smoke` and the checklist/README/Flatpak README for no-pass claims, required S/Flatpak/pre-requisite/checklist wording and stale S-era phrases, with seeded deviations failing while pinned tokens stay asserted. `check-evidence.test.mjs` enforces the M5 blocked/obligation rules, `m5-` prefix restrictions and `v-prep-` row commit/artifact rules, rejecting fabricated pass/secret/incomplete records. `flatpak.test.mjs` keeps host-check/prerequisite/no-secret assertions. Run `npm run test:tooling` and `node scripts/check-evidence.mjs`.

**Test to write first** (TDD):
```
For each checker: first add a failing seeded fixture (e.g. a component with a literal or CANON GAP, a placeholder with a button/settings import, a doc with 'blocked to pass' or a fabricated pass/secret, an m5 source-review row, a v-prep row missing commit/digest) and assert it fails; then add the real assertion/source and assert it passes. Run node --test on the affected scripts, then npm run test:tooling and node scripts/check-evidence.mjs (exit 0). Existing assertions remain green; no check is deleted, relaxed or skipped.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Every new checker rejects its seeded violation and accepts the corrected source (NFR-10)
- [ ] Evidence truthfulness rules hold: 6/6 `m5-*` blocked, obligations open with empty closing, no pass/secret; `npm run test:tooling` and `node scripts/check-evidence.mjs` exit 0 (NFR-11)

---

### TASK-32 — Verification gates and evidence truthfulness check

**Wave**: 13
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-31
**Spec refs**: NFR-10, NFR-11, FR-44
**Files in scope**: no source edits; report only; any failure returns to the owning task
**Agent**: test-writer-fixer
**Tech context**: minima toolchain, serial gate execution, evidence truthfulness checks, complexity reporting

**Description**:
Run the gates serially and record actual results (never a queued/pending run as green): `npm run check`; `npm test`; `npm run build`; `npm run test:tooling`; `npm run check:evidence` and `node scripts/check-evidence.mjs`; `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`; `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` (record the inherited baseline; format only touched files and never reformat unrelated code); `node --test scripts/native-config.test.mjs`; `npx playwright test` on Chromium and WebKit with port 4173 free; run touched-file complexity measurement with the repository analyzer or state it is unavailable. Then verify truthfulness by inspection/tests: 6/6 `m5-*` rows blocked, `AC-01`–`AC-08`/`AC-14` open with `closing: []`, no installed/device/live pass claim anywhere, no secret/key value, register exits 0 and any `v-prep-` row is bound to a real supplied commit/artifact or the README debt is recorded, docs say 50 registered commands, consent version 4 unchanged, no restore/remove provider request or remote delete path, and Playwright WebKit is not reported as a device WebView. A red gate is reported to the owning task; no test is deleted, skipped or weakened.

**Test to write first** (TDD):
```
Gate list above; every command is a failing check if it exits non-zero, and every truthfulness assertion is checked explicitly (required counts/strings/absence of pass/secret and the register validator). Record each as completed, failed or not run with its observed exit/result; a red gate fails this task and returns to the owner.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Every gate result is recorded as completed, failed or not run; no gate is inferred
- [ ] V truthfulness checks pass (6/6 `m5-*` blocked, obligations open with empty closing, no fabricated pass/secret) (FR-44, NFR-11)
- [ ] Unverified device/WebView/live-provider behaviour is stated explicitly

---

### TASK-33 — Final `ui-designer` audit in Paper, Night and E-ink

**Wave**: 14
**Status**: archived
**Archived-date**: 2026-12-24
**Parallel**: no
**Depends on**: TASK-32
**Spec refs**: FR-34, NFR-06, NFR-07
**Files in scope**: read-only audit; fixes only in the UI files owned by the task that introduced the defect (`src/SettingsPage.svelte`, `src/RemovedBooks.svelte`, `src/BookActionsSheet.svelte`, `src/BookCard.svelte`, `src/ResumeReview.svelte`, `src/AnnotationReview.svelte`, `src/RemoteCatalog.svelte`, `src/ConfirmDialog.svelte`, `src/ReviewDialog.svelte`, `src/Sheet.svelte`, `src/App.svelte`, `src/style.css`, `src/Icon.svelte`)
**Agent**: ui-designer
**Tech context**: UI design bible §5/§6.3.1/§6.6/§6.7/§6.8/§9.3/§10, `docs/references/README.md` and relevant wiki pages, approved mockups in Paper/Night/E-ink

**Description**:
Read `docs/canon/ui-design-bible.md`, `docs/references/README.md` and the wiki pages it points to for Settings/Removed books/book-actions/review dialogs, plus the book-actions and settings mockups in Paper, Night and E-ink. Audit the built Removed books row/list/empty/Restore flow, inert placeholders, book-actions sheet on local and cloud cards and inside a folder, confirmations, resume/annotation/version review dialogs, focus/Back/Escape/pending holds and copy in Paper, Night and E-ink at 390 px and 200% text (Chromium with mocked native layer; temporary Italian rendering may be used but not committed). Check 48/56 px targets, visible `chrome.focus`, no clipped labels, E-ink `#000000`/`#FFFFFF` only and no motion, no colour-only state. The audit does not claim device WebView, Android Back on device or live providers. Record the list of bible sections, wiki pages and mockups followed and the pass or blocking-issue verdict for the PR; if a blocking deviation is found, route the fix to the owning file/task and re-run affected gates of TASK-32. Record the roster risk if mockup PNGs cannot be opened and use the bible/README descriptions instead. (Fix bullet only if required; no product behavior changes.)

**Test to write first** (TDD):
```
Audit checklist as test: for each surface × appearance (Paper/Night/E-ink) × 390 px/200% text, open and compare tokens/anatomy/states/focus/motion with the bible and mockups; any blocking deviation is a failing item before fixes; record the evidence/screenshot/measurement and re-check after any fix. Existing Playwright appearance/accessibility specs must stay green.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Audit verdict, named bible sections/wiki pages/mockups and any mockup-Read fallback are recorded in the report; no blocking deviation remains
- [ ] Affected gates of TASK-32 are re-run after any fix; no device/live claim is added
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt or code-quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. **Multi-writer waves (1–5) run only targeted Vitest/Rust/Node tests.** Whole-tree `npm run check` runs only in sole-frontend-writer waves TASK-23, TASK-25, TASK-27, TASK-29 and TASK-32; Playwright runs only in TASK-26, TASK-28, TASK-30 and TASK-32. No task may run a whole-tree gate concurrently with another frontend writer.
8. **Serial shared files:** `src/App.svelte`, `src/lib/back-stack.ts`, `src/lib/strings.ts`, `src/lib/settings-page.policy.test.ts`, `scripts/docs-policy.test.mjs`, `scripts/check-evidence.test.mjs`, `e2e/support/names.ts`, `src/style.css` and native command wiring are touched only by the task/wave listed; never edit them from a parallel sibling.
9. **PR base protection:** preserve PR #64 (cloud-only covers) and PR #65 (build-time app key) files and behavior; V wording reflects the actual base and makes no cloud-cover claim if PR #64 is absent. No task reverts or duplicates their work.
10. **Evidence truth:** no `m5-*` row may change from `blocked` to `pass`, no installed/device/live pass may be claimed or fabricated, no secret/key value may be written, and no placeholder commit/digest is allowed. A `v-prep-` register row is added only with a verified real commit and artifact SHA-256; otherwise README prose records the debt.
11. **Agent assignment:** each task names one deployed specialist from `.opencode/opencode.json`; `general-purpose` is not used; no per-task model hints or test/impl splits exist.
12. **Gate discipline:** TASK-32 runs commands one at a time and records the observed result; Playwright WebKit is not a device WebView; device, live-provider, Android/iOS/Flatpak installed behavior remains unverified.
13. **Canon:** all UI tasks read the UI design bible, the UX reference wiki and the applicable approved mockups; any uncovered canon gap is recorded as a `<!-- CANON GAP: ... -->` comment or report item and listed against OQ-24/OQ-25.

---

## 6. Plan Changes

<!-- Append-only log. One line per change, structured format. -->

- 2026-12-23 | plan | note | §6.3 Help Impact is absent from the spec: no help-update wave is generated.
- 2026-12-23 | plan | note | Pre-flight rebase/verify PR #64 and PR #65 before Wave 1; preserve their cloud-cover and build-key work (spec OQ-15, assessment consolidated-inputs branch note).
- 2026-12-23 | plan | note | Agent roster audited from `.opencode/opencode.json` (24 deployed IDs); no `general-purpose` assignment is used.
- 2026-12-23 | TASK-24 | note | V-prep register row is conditional on an orchestrator-supplied verified commit and artifact digest (OQ-16); omit and record debt in README when unavailable.
- 2026-12-23 | TASK-33 | note | Roster risk recorded: `ui-designer` may lack a Read tool for PNG mockups; fallback to the bible and `docs/references/mockups/README.md` descriptions if PNGs cannot be opened.
- 2026-12-24 | TASK-04 | changed | Wave 1 conformance: `install_sync_content` Initial guard must admit restored journal-only books whose observed key is the sole current live head (FR-10); no file-scope change.
- 2026-12-24 | TASK-05 | changed | Wave 1 conformance: add `src/lib/sync/foreground-projection.ts` to scope and require a causal-descendant filter so non-descendant removed heads are not re-candidated (FR-09).
- 2026-12-24 | TASK-07 | changed | Wave 2 conformance: add `src/lib/sync/catalog-presentation.test.ts` to update two removed-reason assertions to the catalog sentence from TASK-01.
