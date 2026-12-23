> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Settings page slice 1: Synchronization section (UX-017)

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
**Archived-date**: 2026-12-23
**Spec ref**: `docs/specs/sp-20261223-settings-page-sync-section-spec.md`

---

## 1. Context

Provider setup, status and Disconnect live today in one fused panel opened from the header cloud icon, and Back/Escape are routed through four overlapping mechanisms. This plan builds slice 1 of UX-017: a library-only gear opening a full-screen Settings page with only the Synchronization section, a setup sub-page carrying today's form, a ConfirmDialog for Disconnect (owner decision 2026-12-23; shown only for an active provider, OQ-16 resolved per AD-03 and EC-31), a cloud-icon status panel without setup, a single tested back/layer model, the browser-preview sentence, and English and Italian strings. No native or IPC change (NFR-08). Following the assessment (`docs/specs/sp-20261223-settings-page-sync-section-assessment/consolidated-inputs.md`), the tech debt goes first: the e2e helper extraction (TASK-01) and the back-stack module (TASK-02) are Wave 1, and the SyncSettings split (TASK-09) precedes the composition work. Implementation waves 1 to 5 move the code; wave 6 to 7 re-point and extend the e2e suite; wave 8 runs the gates serially; wave 9 is the final ui-designer audit.

All 39 FRs are covered (map below). Out of scope: export, Removed books, Obsidian, Book map and Quote export sections, the `connect_dropbox` browser-ordering fix, the Italian UI display.

FR coverage map: FR-01, FR-02 TASK-11; FR-03 to FR-19 TASK-10 (+TASK-11 for open/close wiring); FR-20 to FR-23 TASK-09; FR-24 to FR-28 TASK-12; FR-29 TASK-10; FR-30 to FR-34 TASK-02, TASK-10, TASK-11; FR-35 TASK-05, TASK-10, TASK-16, TASK-19; FR-36 TASK-03, TASK-17; FR-37 TASK-08; FR-38 TASK-06, TASK-19; FR-39 TASK-09, TASK-12. Verification of each FR is in TASK-14 to TASK-16.

> **Spec gaps**: none blocking. Open items carried as assumptions: OQ-18 (Android Back unit-only unless the mock can fire the callback), OQ-20 (Italian fit checked by audit override only), OQ-21 (timing recorded, not hard), OQ-22 (SyncSettings line bound: 350 used, per AD-08), OQ-26 (no component unit tests; behaviour proven by e2e). §6.3 Help Impact is absent from the spec, so no help-update wave is generated.

---

## 2. Dependency Graph

```mermaid
graph TD
    T01["TASK-01 e2e helpers"] --> T09["TASK-09 SyncSettings reduce"]
    T03["TASK-03 strings"] --> T06["TASK-06 bible edit"]
    T03 --> T07["TASK-07 sync-section"]
    T03 --> T08["TASK-08 Italian review"]
    T03 --> T09
    T04["TASK-04 setup builders"] --> T09
    T02["TASK-02 back-stack"] --> T10["TASK-10 SettingsPage"]
    T03 --> T10
    T05["TASK-05 forward icon"] --> T10
    T07 --> T10
    T02 --> T11["TASK-11 App integration"]
    T07 --> T11
    T09 --> T11
    T10 --> T11
    T11 --> T12["TASK-12 cloud panel"]
    T12 --> T13["TASK-13 e2e wiring"]
    T12 --> T17["TASK-17 policy tests"]
    T13 --> T14["TASK-14 settings-page e2e"]
    T13 --> T15["TASK-15 cloud and layers e2e"]
    T13 --> T16["TASK-16 appearance and a11y"]
    T06 --> T18["TASK-18 verification gates"]
    T08 --> T18
    T14 --> T18
    T15 --> T18
    T16 --> T18
    T17 --> T18
    T18 --> T19["TASK-19 ui-designer audit"]
```

---

## 3. Execution Waves

### Wave 1 — Tech debt and pure foundations

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Shared e2e sync-UI helpers on the old panel | ✓ | — |
| TASK-02 | Pure back-stack module | ✓ | — |
| TASK-03 | SettingsStrings catalogs (en, draft it) | ✓ | — |
| TASK-04 | Move buildSetup/consented to lib/sync/settings.ts | ✓ | — |
| TASK-05 | Icon forward chevron | ✓ | — |

### Wave 2 — Derived text, copy review, canon

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-06 | Bible edit §6.6, §6.8, §10 | ✓ | TASK-03 |
| TASK-07 | sync-section.ts pure module | ✓ | TASK-03 |
| TASK-08 | Italian review of SettingsStrings | ✓ | TASK-03 |

### Wave 3 — Components

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-09 | Reduce SyncSettings to setup content | ✓ | TASK-01, TASK-03, TASK-04 |
| TASK-10 | New SettingsPage.svelte | ✓ | TASK-02, TASK-03, TASK-05, TASK-07 |

### Wave 4 — Composition root

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-11 | App: gear, layer routing, snapshot flow | — | TASK-02, TASK-07, TASK-09, TASK-10 |

### Wave 5 — Cloud panel

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-12 | Cloud status panel, RemoteCatalog stays mounted | — | TASK-11 |

### Wave 6 — Existing e2e on the new UI

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-13 | Wire helpers and update existing specs | — | TASK-12 |

### Wave 7 — New tests

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-14 | settings-page.spec.ts | ✓ | TASK-13 |
| TASK-15 | cloud-panel, library-layers, preview | ✓ | TASK-13 |
| TASK-16 | Appearance, a11y, size, timing | ✓ | TASK-13 |
| TASK-17 | Source-policy tests | ✓ | TASK-12 |

### Wave 8 — Verification gates

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-18 | check, test, build, tooling, e2e, cargo, complexity (serial) | — | TASK-06, TASK-08, TASK-14, TASK-15, TASK-16, TASK-17 |

### Wave 9 — Final audit

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-19 | ui-designer audit (bible, wiki, mockups in Paper, Night, E-ink) | — | TASK-18 |

---

## 4. Tasks

### TASK-01 — Extract shared e2e sync-UI helpers (against the old panel)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: —
**Spec refs**: NFR-09, NFR-05, FR-23 (assessment finding 10)
**Files in scope**: `e2e/support/sync-ui.ts` (new); `e2e/sync-settings.spec.ts`, `e2e/foreground-sync.spec.ts`, `e2e/foreground-projection.spec.ts`, `e2e/catalog-conflict.spec.ts`, `e2e/materialization-reviews.spec.ts`, `e2e/materialization-lifecycle.spec.ts`, `e2e/native-storage.spec.ts`, `e2e/accessibility.spec.ts`, `e2e/library-grid.spec.ts` (locator replacement only)
**Agent**: test-writer-fixer
**Tech context**: Playwright helpers, mocked Tauri IPC

**Description**:
Create `e2e/support/sync-ui.ts` exporting `openSettings(page)`, `openSyncSetup(page)`, `openSyncPanel(page)`, `closeSettings(page)` and `confirmDisconnect(page)`. While the UI is still the old panel, `openSyncSetup` and `openSyncPanel` both click the header `Synchronization` button and wait for `section[aria-label="Synchronization settings"]`; `openSettings`, `closeSettings` and `confirmDisconnect` are stubs that throw `not available before TASK-12` (never called yet). Replace the copy-pasted open/Close/Disconnect locators in the nine specs with the helpers. No assertion is weakened, deleted or skipped. Out of scope: any new behaviour test, any `src/` change.

**Test to write first** (TDD):
```
Refactor-only task: the safety net is the existing suite. Before editing, record the pass count of the nine specs (sync-settings 22 tests, others as is). After replacing locators, the same specs report the same pass count on Chromium and WebKit. Add one new tiny case in sync-settings.spec.ts: `openSyncSetup(page)` then expect `section[aria-label="Synchronization settings"]` visible, proving the helper drives the old panel.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Pass counts of the nine specs are identical before and after (0 deleted, 0 skipped, 0 weakened)
- [ ] No spec contains the string `section[aria-label="Synchronization settings"]` outside `e2e/support/sync-ui.ts`
- [ ] Helpers have TSDoc stating which UI level each one opens

---

### TASK-02 — Pure back/layer module `back-stack.ts` with unit tests

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-30, FR-31, FR-32, FR-33, FR-34, NFR-05, NFR-06, NFR-10
**Files in scope**: `src/lib/back-stack.ts` (new), `src/lib/back-stack.test.ts` (new), `src/lib/back-button.test.ts` (extend)
**Agent**: typescript-engineer
**Tech context**: pure TypeScript, discriminated unions, no Svelte/Tauri imports

**Description**:
Implement `topLibraryLayer({settings, clearConfirmation, viewSheet, inner, seriesFolder, syncPanel})` returning the first true layer id in that order or `null`, and `settingsBack({level, confirming, transition})` returning exactly one of `close-confirmation | hold | sync-setup | leave` (confirming wins over transition; `sync-setup` only when neither flag is set and level is `sync-setup`). Pure and total, no mutation, no DOM reads. Document the order and why DOM order is not used (spec §4.4). `back-button.ts` stays unchanged; extend its test with the registration case.

**Test to write first** (TDD):
```
topLibraryLayer: all six false -> null; each single field true -> its own id (6 cases); all six true -> 'settings'; clearing fields in order settings, clear-confirmation, view-sheet, inner, series-folder yields clear-confirmation, view-sheet, inner, series-folder, sync-panel, null; all 64 combinations: null iff all false, else the first true field; Object.freeze'd input gives the same result twice.
settingsBack: 8 combinations: confirming -> close-confirmation (either level, either transition); !confirming && transition -> hold; level sync-setup, no flags -> sync-setup; level page, no flags -> leave.
Driver: state {settings open, level sync-setup, confirming true}, fed the back event repeatedly -> close-confirmation, sync-setup, leave, null, null (stable).
back-button: with backNeeded = !!current || topLibraryLayer(open) !== null, the listener is registered while only settings is open, unregistered when the last layer closes, registered once across several changes.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Android Back sequence driver covers FR-33 at unit level (device behaviour stays unverified, OQ-13, OQ-18)
- [ ] Module has no import from svelte, @tauri-apps or src/lib/sync

---

### TASK-03 — `SettingsStrings` group in the English and Italian catalogs (draft Italian)

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-36, FR-04, FR-07, FR-08, FR-14, FR-29, NFR-10
**Files in scope**: `src/lib/strings.ts`, `src/lib/strings.test.ts`
**Agent**: typescript-engineer
**Tech context**: string catalog, UiLanguage parity, plural functions

**Description**:
Add the `SettingsStrings` interface, `SETTINGS_CATALOG: Record<UiLanguage, SettingsStrings>` and `settingsStrings = SETTINGS_CATALOG[UI_LANGUAGE]` beside the unchanged `LibraryStrings`. Keys cover: settings (gear name), page title, device-local sentence, section label `Synchronization`, sub-page title, provider names (`providerName`), `Not connected`, `Connected · its own folder in Dropbox (Apps)`, `connectedWebdav(destination)`, `inactiveDetail(provider)` (`Dropbox · connect again to synchronize`), state texts for unverified, failed, needs-authorization, needs-approval and secure-storage-unavailable (none containing `Connected`, OQ-03), `syncedToday(time)`, `syncedOn(dateTime)`, `Not yet synchronized`, `shelfCounts(books, notOnDevice)` with plurals and the M clause omitted when 0, Disconnect, `disconnectTitle(provider)`, confirmation body (books, highlights and notes stay; nothing deleted from the sync folder), Cancel, unreadable, preview sentence `Synchronization is available in the minima app, not in this preview.`, and the Disconnect failure line. `UI_LANGUAGE` stays `en`. Italian values are a first draft, reviewed in TASK-08. Out of scope: moving existing hard-coded sync copy.

**Test to write first** (TDD):
```
en and it key sets are equal (and a deliberately incomplete fixture catalog passed to the same comparison fails); no value contains < > or & markup; verbatim English: 'These settings stay on this device.', 'Connected · its own folder in Dropbox (Apps)', 'Not connected', 'Not yet synchronized', 'Synchronization is available in the minima app, not in this preview.'. shelfCounts en: (0,0)->'0 books', (1,0)->'1 book', (2,0)->'2 books', (9,2)->'9 books, 2 not on this device', (3,1)->'3 books, 1 not on this device'; it: (0,0)->'0 libri', (1,0)->'1 libro', (9,2)->'9 libri, 2 non su questo dispositivo'. connectedWebdav(x) and disconnectTitle(x) include x verbatim; disconnectTitle('Dropbox') and ('WebDAV') both render. No state text other than the connected ones contains 'Connected' or 'Connesso'.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Plural and parity tests cover the new group
- [ ] No Italian value contains TODO or [ASSUMED]

---

### TASK-04 — Move `buildSetup`/`consented` into `lib/sync/settings.ts`

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-20, FR-21, FR-23, NFR-11, NFR-13
**Files in scope**: `src/lib/sync/settings.ts`, `src/lib/sync/settings.test.ts` (`SyncSettings.svelte` is NOT touched here; TASK-06 switches it to the import)
**Agent**: typescript-engineer
**Tech context**: pure setup validation, consent tuple v4

**Description**:
Add `buildSetup(form)`, `consented(setup)`, `DROPBOX_ROOT` and `CATEGORY_LABELS` to `src/lib/sync/settings.ts`, copied verbatim in behaviour from the inline versions in `SyncSettings.svelte`, with TSDoc. The call order around them stays in the component (later task); only the pure functions move. Out of scope: any behaviour change.

**Test to write first** (TDD):
```
Dropbox with empty app key -> {ok:false} with a SyncError code; WebDAV with http:// folder, folder with query, folder with user info -> refused; basic auth without username or password -> refused; bearer without token -> refused; valid Dropbox and valid WebDAV -> ok:true; the error never contains the typed password or token. consented(setup) adds DISCLOSURE_VERSION 4 and the five categories in order (library metadata, highlights and notes, per-device progress, referenced EPUB files, book covers); consented(consented(x)) deep-equals consented(x); CATEGORY_LABELS has exactly the five keys.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Functions behave identically to the inline originals (compare against the current SyncSettings source)

---

### TASK-05 — Add `forward` chevron to `Icon`

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-10, FR-35
**Files in scope**: `src/Icon.svelte`, `src/Icon.test.ts`
**Agent**: ui-designer
**Tech context**: Svelte 5 SVG icon, bible §5 icon rules

**Description**:
Add `forward` to `IconName`: the `back` chevron mirrored, 24 px, 1.5 px stroke (E-ink 1.9 px as the other icons), `currentColor`, `aria-hidden`. Verify the existing `settings` gear (six teeth) is unchanged.

**Test to write first** (TDD):
```
render <Icon name="forward"/>: one svg, viewBox 24, stroke currentColor, fill none, aria-hidden; its path differs from the back chevron; render name="settings": one svg with six tooth sub-paths; an unknown name behaves as the existing tests assert.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Existing 5 Icon tests still pass
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-06 — Bible edit: §6.6, §6.8 and §10 describe the shipped slice

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-38, FR-39, OQ-12, OQ-15
**Files in scope**: `docs/canon/ui-design-bible.md`
**Agent**: ui-designer
**Tech context**: design canon authoring, docs wording tests

**Description**:
Update §6.6 (cloud panel holds status only), §6.8 (Settings slice 1: gear, Synchronization section, setup sub-page, Disconnect behind a Dialog, Dropbox wording `its own folder in Dropbox (Apps)`, preview sentence; remaining sections still unbuilt) and §10 (new English and Italian strings from TASK-03), closing the CANON GAP items of OQ-15 (forward chevron, uppercase muted section label, two-line Row, danger text button, cloud panel anatomy). Do not alter tokens or other sections. Out of scope: code.

**Test to write first** (TDD):
```
docs-policy: after the edit run node --test scripts/docs-policy.test.mjs and npm run test:tooling; both pass (wording assertions on module names and no claims of device or live-provider verification). Grep: the bible mentions the sub-page, the Disconnect Dialog and the preview sentence verbatim.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm run test:tooling` passes
- [ ] No claim of installed, device or live-provider verification is introduced

---

### TASK-07 — Pure `sync-section.ts`: providerRow, lastSynchronized, shelfCounts, webdavDestinationLabel

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-06, FR-07, FR-08, FR-09, FR-12, FR-13, FR-14, FR-15, NFR-10, NFR-13
**Files in scope**: `src/lib/sync/sync-section.ts` (new), `src/lib/sync/sync-section.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: pure derivation of UI text from SyncSettingsSnapshot, Intl date formatting

**Description**:
Implement per spec §5.1 table: `providerRow(snapshot, strings)` returning `{state, title, detail}` with states secure-storage-unavailable, none, failed, inactive, needs-authorization, needs-approval, connected (checked in that order; `connected` only for verified, active, credential present and consent matching the destination); `lastSynchronized(success, counts, now, strings, locale)`; `shelfCounts(entries)` (`books = entries.length`, `notOnDevice = entries with origin "journal"`); `webdavDestinationLabel(destination)` (`host[:port]/path`, never user info, unparseable returned unchanged). No Svelte, Tauri or IPC import.

**Test to write first** (TDD):
```
providerRow: one case per state with exact English from SETTINGS_CATALOG.en: provider null -> none 'Not connected'; verification failed AND not active -> failed (before inactive); not active -> inactive, title 'Not connected', detail 'Dropbox · connect again to synchronize'; active no credential -> needs-authorization; no consent / consent for another destination -> needs-approval; Dropbox connected -> detail 'Connected · its own folder in Dropbox (Apps)'; WebDAV -> 'Connected · host/path'; secure storage unavailable wins over failed. For every non-connected state title+detail never contains 'Connected'/'Connesso'. Property over a generated grid: total (no throw), 'connected' only when all four conditions hold, output never contains the app key, password or token placed in the snapshot.
webdavDestinationLabel: 'https://dav.example.test/books/' -> 'dav.example.test/books'; port kept; root -> bare host; 'https://u:p@host/x' never returns u or p; garbage returned unchanged; '' -> ''.
shelfCounts: [] -> {0,0}; 3 local + 2 journal -> {5,2}; input not mutated.
lastSynchronized (locale en-GB, now from local components): null -> 'Not yet synchronized'; same day -> 'Today at 14:12 · 9 books, 2 not on this device'; other day -> short date and time, never matching /\d{4}-\d{2}-\d{2}T/; {0,0} -> '0 books'; {1,0} -> '1 book'; garbage completedAt -> 'Not yet synchronized'; 23:59:59 vs next-day 00:00:00 -> not-today form; future time same day -> 'Today at'; en-US 12-hour vs en-GB 24-hour.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] All 6 provider states plus connected, null, no-consent and plural cases have named tests (NFR-10)

---

### TASK-08 — Italian review of the `SettingsStrings` group

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-37, NFR-07
**Files in scope**: `src/lib/strings.ts` (Italian values of `SETTINGS_CATALOG.it` only)
**Agent**: en-it-software-translator
**Tech context**: EN to IT UI copy, italian-localization-conventions

**Description**:
Review and correct every Italian value of the `SettingsStrings` group: register, brand lowercase `minima`, provider names, plural forms, length for a 390 px width at 200% text (NFR-07), no English leftovers. Record the sign-off line in the report for the PR (FR-37). English values are not changed here; if an English string needs rewording to translate well, return it as a proposal instead of editing.

**Test to write first** (TDD):
```
strings.test.ts still passes (parity, plural, no markup); Italian shelfCounts: (0,0)->'0 libri', (1,0)->'1 libro', (9,2)->'9 libri, 2 non su questo dispositivo' or the reviewed wording with the test updated; no Italian value equals the English value of its key and none contains TODO or [ASSUMED].
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Translator sign-off recorded in the task report
- [ ] Strings test updated only for reviewed wording

---

### TASK-09 — Reduce `SyncSettings.svelte` to the setup sub-page content

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-01, TASK-03, TASK-04
**Spec refs**: FR-20, FR-21, FR-22, FR-23, FR-39, NFR-11, NFR-12
**Files in scope**: `src/SyncSettings.svelte`
**Agent**: ui-designer
**Tech context**: Svelte 5 component split, prop-driven, lifecycle ordering at call site

**Description**:
Reduce to the setup form only: provider choice, Dropbox app key or WebDAV fields, five-category disclosure list before Connect, Connect, Reauthorize, `Switch provider or destination` with its inline confirmation naming the new destination, Cancel while busy. Remove `open`, `toggle()`, `trigger`, `onopenchange`, the `<svelte:window onkeydown>`, the `Close` button, its own `syncSettings.read()` and local snapshot, `describeSnapshot`, preview paragraphs, the Disconnect button and `disconnect()`, and the stale `CANON GAP` comment. Add a `snapshot` prop and an exported `escapeInner()` that declines a pending switch and returns whether it did. Import `buildSetup`, `consented`, `CATEGORY_LABELS`, `DROPBOX_ROOT` from `lib/sync/settings.ts`. Keep the `section aria-label="Synchronization settings"`. The four flows keep credential cleared before the first await, `onbeforechange` before and `onchanged` in `finally`, at the call site. Target at most 350 lines. Note: the app is not runnable end to end until TASK-11; e2e is run at TASK-12.

**Test to write first** (TDD):
```
npm run check passes. Static: grep src/SyncSettings.svelte for 'svelte:window', 'syncSettings.read(', 'CANON GAP', 'disconnect(' -> 0 matches; wc -l <= 350. Behavioural proof deferred to the moved scenarios of TASK-14 (connect with consent v4 and five categories, refused http folder, switch decline writes nothing, reauthorize never establishes consent).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm run check` passes (svelte-check on src/)
- [ ] Line count at most 350 (OQ-22)
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-10 — New `SettingsPage.svelte`: page, sub-page level, Disconnect behind ConfirmDialog, preview

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-02, TASK-03, TASK-05, TASK-07
**Spec refs**: FR-03, FR-04, FR-05, FR-06, FR-07, FR-08, FR-09, FR-10, FR-11, FR-12, FR-13, FR-14, FR-15, FR-16, FR-17, FR-18, FR-19, FR-29, FR-30, FR-31, FR-32, FR-34, FR-35, NFR-01, NFR-03, NFR-14
**Files in scope**: `src/SettingsPage.svelte` (new), `src/style.css` (`.settings-page` joins `.series-folder` rules by selector list; new `.settings-section-label`, `.settings-row`, `.settings-danger`)
**Agent**: ui-designer
**Tech context**: Svelte 5 modal dialog page (SeriesFolder pattern), bible §6.6 and §6.8, Paper/Night/E-ink tokens

**Description**:
Build the full-screen modal `<dialog class="settings-page">` opened with `showModal()` on mount. Props: snapshot, ready, preview, lastSuccess, counts, now, transition, `onbeforechange`/`onchanged` hooks, `onclose`, the app `notices` snippet. Two local levels `page` and `sync-setup`. Level page: Back icon button, title `Settings`, subtitle `These settings stay on this device.`, rule, section label, provider row with trailing `forward` chevron (`providerRow`), `Last synchronized` row (`lastSynchronized`), Disconnect text button in the danger colour shown only for active states (connected, needs-authorization, needs-approval; absent for none, failed, inactive, secure-storage-unavailable and while not ready; OQ-16 owner decision). No rows before `ready` (NFR-14); unreadable sentence when the last read failed. Preview: section label plus the preview sentence only, no `SyncSettings`, no Disconnect, no native call. Level sync-setup: Back, title `Synchronization`, `<SyncSettings>` with the snapshot and hooks. Disconnect: `ConfirmDialog` (Cancel focused, confirming button danger) then explicit lifecycle at the call site: `await onbeforechange()`, `syncSettings.disconnect(kind)`, `finally await onchanged()`, double-confirm sends one call, failure shown in a `role="alert"` line with the mapped sentence. Keyboard: document-level Escape (SeriesFolder pattern) decided by `settingsBack`; sub-page first calls `SyncSettings.escapeInner()`; `hold` consumes Escape and Back while `transition`; exported `back()` for Android Back returns whether it handled the step. Focus: sub-page Back after tick; provider row on return from sub-page; Disconnect after dialog close; provider row after a successful disconnect; page Back if the re-read failed. Targets at least 48 px, no shadows, `radius.control`, E-ink black/white and bold black Disconnect. No hard-coded user-facing text.

**Test to write first** (TDD):
```
Components have no unit test harness (OQ-26); the logic is tested in TASK-02 and TASK-07 and the behaviour in TASK-14 once the component is mounted by TASK-11. Executable-now check: npm run check passes with the component type-checked against the TASK-02/03/07 exports, and a source scan shows 0 user-facing English literals and 0 'dialog[open]' queries. Full behavioural proof: TASK-14 (provider row opens sub-page by pointer, Enter and Space; Back lands on provider row; confirm sends one disconnect_sync_provider with empty password field; Cancel/Escape/Back close only the dialog and focus Disconnect).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm run check` passes
- [ ] Component imports only back-stack, sync-section, strings, Icon, ConfirmDialog, SyncSettings and provider-session
- [ ] Behaviour proof is delivered by TASK-14; not done on type-check alone: report the preview-mode page and Escape behaviour seen in `npm run dev` once TASK-11 mounts it
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-11 — Integrate Settings into `App.svelte`: gear, layer routing, snapshot flow

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: no
**Depends on**: TASK-02, TASK-07, TASK-09, TASK-10
**Spec refs**: FR-01, FR-02, FR-03, FR-12, FR-15, FR-23, FR-31, FR-32, FR-33, NFR-01, NFR-12, NFR-14
**Files in scope**: `src/App.svelte`
**Agent**: ui-designer
**Tech context**: Svelte 5 composition root, focus restoration, Android Back routing

**Description**:
Add the Settings icon button (`Icon name="settings"`, name from `settingsStrings.settings`) as the third header button after Synchronization and Import, only inside `{#if !current}`; disabled while `busy || closingReader || resume !== null || lifecyclePlan !== null`, enabled during a run and during `syncTransition`. Add `settingsOpen` (opening closes the cloud panel first). Mount `SettingsPage` with snapshot, `syncSnapshotReady`, preview (`status().status === "unavailable"` computed once), `currentSuccess`, `shelfCounts(shelfEntries)`, `now`, `syncTransition`, lifecycle hooks and the `notices` snippet; on close focus the gear after tick. When Settings opens native with `syncSnapshotReady` false call `refreshForegroundSettings()` once; with a ready snapshot no call. Replace the DOM-order `dialog[open]` query in `goBack()` and the window `key()` Escape logic with `topLibraryLayer(...)` cases that call the existing close functions or `settingsPage.back() || closeSettings()`; `backNeeded = !!current || topLibraryLayer(open) !== null`; reader branch unchanged. App stays the single `syncSettings.read()` owner. Out of scope: the cloud panel (TASK-12).

**Test to write first** (TDD):
```
npm run check passes. Static: App.svelte has no "dialog[open]" query in goBack; exactly one 'syncSettings.read(' call site in src outside provider-session. Smoke: npm run dev, library shows the gear after sync and import; reader shows none; gear opens the page; Back arrow and Escape return focus to the gear. Full proof in TASK-14 and TASK-15 (library-layers.spec.ts layer-order regression).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm run check` passes
- [ ] Cloud icon still toggles the old status panel until TASK-12 completes; no regression in its aria attributes
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-12 — Cloud status panel: `syncPanelOpen`, shared `syncStatus` snippet, RemoteCatalog stays mounted

**Wave**: 5
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: no
**Depends on**: TASK-11
**Spec refs**: FR-24, FR-25, FR-26, FR-27, FR-28, FR-39, NFR-12
**Files in scope**: `src/App.svelte`, `src/SyncStatus.svelte` (stale comment only), `src/RemoteCatalog.svelte` (stale comment only), `src/style.css` (`.sync-panel`)
**Agent**: ui-designer
**Tech context**: Svelte 5 snippets, small anchored panel, bible §6.3.1 and §6.6

**Description**:
Replace `syncOpen` (mirrored out of `SyncSettings`) with `syncPanelOpen` owned by App; the cloud button toggles it with `aria-expanded={syncPanelOpen}`, keeping name `Synchronization`, `data-sync-mark`, `aria-describedby="sync-line"` and the polite live region. Render a `<div class="sync-panel">` containing the full status through one `syncStatus` snippet reused by the reader panel (removes the duplicated `SyncStatus` prop list), with `Synchronize now`, Materialization lines and the Synchronized books list; no setup form, no Disconnect. `RemoteCatalog` stays permanently mounted in a `hidden={!syncPanelOpen}` wrapper inside the panel container with its `disabled` expression verbatim. Close focuses the cloud button after tick; Escape and Android Back reach it through `sync-panel` of `topLibraryLayer` (collapse the review list first via `remoteCatalog.back()`). Remove stale `CANON GAP` comments in SyncStatus and RemoteCatalog.

**Test to write first** (TDD):
```
npm run check passes; static grep: 'CANON GAP' in SyncSettings.svelte, SyncStatus.svelte, RemoteCatalog.svelte -> 0; SyncStatus prop list written once in App.svelte. Behaviour proof in TASK-15: panel shows Synchronize now, Materialization and review list for each provider state with no setup control; review list expanded, panel closed and reopened keeps it expanded; Synchronize now and the list disabled during a transition.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `npm run check` passes
- [ ] Reader sync panel still shows Synchronize now (EC-23)
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

### TASK-13 — Wire e2e helpers to the new UI and update the existing specs

**Wave**: 6
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-12
**Spec refs**: NFR-09, FR-10, FR-16, FR-17, FR-29, OQ-25
**Files in scope**: `e2e/support/sync-ui.ts`, the nine specs of TASK-01 (locators and expectations that change by design only)
**Agent**: test-writer-fixer
**Tech context**: Playwright, mocked Tauri IPC, focus assertions

**Description**:
Implement the helper bodies: `openSettings` (gear), `openSyncSetup` (gear then provider row), `openSyncPanel` (cloud button), `closeSettings`, `confirmDisconnect` (Disconnect then confirm in the dialog). Update by-design changes only: no `Close` click, Escape from the sub-page lands focus on the provider row (was cloud trigger, ~line 509), Disconnect tests now confirm through the dialog, the preview test uses `Synchronization is available in the minima app, not in this preview.` (was ~line 403), the status/catalog/materialization specs use `openSyncPanel`. Mock updates only if a command shape needs it (none expected). Nothing deleted or skipped.

**Test to write first** (TDD):
```
Run the nine specs one at a time on Chromium then WebKit: pass counts equal the TASK-01 baseline (sync-settings 22). Each by-design change is listed in the task report with its reason.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Pass counts equal the TASK-01 baseline on Chromium and WebKit
- [ ] 0 skipped, 0 deleted, 0 weakened assertions; changes limited to the by-design list

---

### TASK-14 — New `e2e/settings-page.spec.ts`: page, rows, Disconnect, sub-page, back model

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-13
**Spec refs**: FR-01 to FR-23, FR-29 to FR-34, NFR-01, NFR-05, NFR-06, NFR-13, NFR-14, EC-07, EC-08, EC-11, EC-12, EC-13, EC-14, EC-17, EC-18, EC-24, EC-26, EC-29, EC-31
**Files in scope**: `e2e/settings-page.spec.ts` (new)
**Agent**: test-writer-fixer
**Tech context**: Playwright, invoke spy, call-order logs, privacy sweep

**Description**:
Write the behaviour suite of spec §7.2/§7.3 for the Settings page: gear present in library and absent in reader; title, subtitle, only the Synchronization section; no rows before the snapshot is read; provider row text per state and kind; Last synchronized row (fixed completedAt, null, no consent, update after a foreground outcome); Disconnect visibility (present for connected, needs-authorization, needs-approval; absent for none, failed, inactive, secure-storage-unavailable, not ready); Disconnect dialog (Cancel focused, Cancel/Escape/Back close only the dialog with focus on Disconnect, 0 disconnect calls); confirmed Disconnect (one call, order `settle run -> disconnect_sync_provider -> read_sync_settings`, empty password at the call, row `Not connected`, focus on provider row, double-confirm one call); failure (alert line with mapped sentence only, re-read still called, focus on Disconnect; failed re-read -> unreadable sentence and focus on page Back); sub-page (pointer, Enter, Space; today's form; no Close; focus; kind follows snapshot after Switch); the setup scenarios moved intact incl. lifecycle order on Connect, Reauthorize, Switch, Disconnect even on native failure; back and Escape per level for the five close paths with `document.activeElement` assertions and 0 `dialog[open]` after the full sequence; hold during a pending connect; notices under the modal; privacy sentinel sweep. Android Back through the Tauri mock only if the mock can fire the callback, else report FR-33 as unit-only (OQ-18).

**Test to write first** (TDD):
```
Each scenario above is itself the failing-first test; written against the TASK-13 helpers they fail until behaviour holds. Example: snapshot {provider dropbox, verified, active, credential, consent v4 matching}, lastSuccess completedAt fixed -> page shows title 'Settings', row 'Dropbox' + 'Connected · its own folder in Dropbox (Apps)', button 'Disconnect' with colour #9E2F22 (Paper); click Disconnect -> dialog titled 'Disconnect Dropbox?' with focus on Cancel, invoke log has no disconnect_sync_provider; press Escape -> dialog gone, page open, focus on Disconnect.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Specs pass on Chromium and WebKit, run one project at a time
- [ ] Any case that fails because of a UI defect is reported back to TASK-10/11 owners, not weakened

---

### TASK-15 — New `e2e/cloud-panel.spec.ts` and `e2e/library-layers.spec.ts`; preview case

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-13
**Spec refs**: FR-24 to FR-29, FR-32, FR-33, NFR-01, EC-15, EC-22, EC-23, EC-24
**Files in scope**: `e2e/cloud-panel.spec.ts` (new), `e2e/library-layers.spec.ts` (new), `e2e/native-storage.spec.ts` (preview additions only)
**Agent**: test-writer-fixer
**Tech context**: Playwright, layer order regression, browser preview with 0 invoke calls

**Description**:
Cloud panel: name, `aria-expanded`, `data-sync-mark`, `aria-describedby="sync-line"`, polite live region; contents for each of the seven states and none, never a setup control; transition gating of Synchronize now and the review list; review list state persists across close and reopen; reader panel still has Synchronize now. Layer regression (assessment finding 1): series folder then View sheet over it, Escape closes the sheet first; cloud panel plus series folder, folder first; expanded review list collapses first, then panel closes with focus on the cloud button; gear while the cloud panel is open closes the panel, opens Settings, close returns focus to the gear; `pendingClear` confirmation closes before an underlying book menu; Escape with nothing open does nothing. Preview: gear present, Settings opens, only the label and the preview sentence, 0 invoke calls across gear, page, back, cloud icon and panel.

**Test to write first** (TDD):
```
Layer test: open a series folder, open the View sheet from the library header, press Escape -> sheet closed and folder still open; press Escape -> folder closed (fails today under DOM-order goBack). Preview test: install an invoke spy with no __TAURI_INTERNALS__, click gear, expect text 'Synchronization is available in the minima app, not in this preview.', no 'Disconnect', invoke spy length 0.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Specs pass on Chromium and WebKit
- [ ] Regression test for the DOM-order goBack bug fails on the pre-slice commit and passes now

---

### TASK-16 — Appearance, accessibility, size and timing checks for the new surfaces

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-13
**Spec refs**: FR-35, NFR-02, NFR-03, NFR-04, NFR-07, EC-27, EC-28, EC-30
**Files in scope**: `e2e/accessibility.spec.ts` (additions), `e2e/settings-appearance.spec.ts` (new)
**Agent**: test-writer-fixer
**Tech context**: Playwright, axe, computed styles, reduced motion

**Description**:
Axe on Settings, sub-page, Disconnect dialog and cloud panel in Paper, Night and E-ink at 390 px on Chromium and WebKit; every interactive element at least 48 x 48; focus ring equals `chrome.focus` at least 3:1; Disconnect colour `#9E2F22` Paper, `#F0A08F` Night, `#000000` weight 600 E-ink; E-ink only black and white and no shadows, gear and chevron stroke 1.9 px; Paper/Night rows `radius.control`; 360 and 390 px at 200% root size: no overlap, chevron trailing and centred, no clipped label; reduced motion yields no animation on page, sub-page, dialog; 20 gear activations p95 below 100 ms recorded as a measurement with a warning, not a hard failure (OQ-21). Italian rendering is not testable here (OQ-20), covered by TASK-19.

**Test to write first** (TDD):
```
Input: Settings open in E-ink at 390 px -> assert getComputedStyle(disconnect).color === 'rgb(0, 0, 0)' and fontWeight >= 600; every button bounding box >= 48 x 48; axe results.violations.length === 0.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Specs pass on Chromium and WebKit
- [ ] Timing recorded, not asserted hard

---

### TASK-17 — Source-policy tests for the structural rules

**Wave**: 7
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: yes
**Depends on**: TASK-12
**Spec refs**: FR-36, FR-39, NFR-08, NFR-11, NFR-12
**Files in scope**: `src/lib/settings-page.policy.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: Vitest reading sources with node:fs

**Description**:
Implement the policy checks of spec §7.1: App.svelte has no `dialog[open]` query in `goBack`; SyncSettings.svelte has no `svelte:window`, no `open`/`toggle` export, no `syncSettings.read(`, no `CANON GAP` and at most 350 lines; exactly one `syncSettings.read(` call site in `src/` outside `provider-session.ts` and tests; `SyncStatus` prop list written once in App; SettingsPage and SyncSettings contain no literal from the new catalog keys; no `CANON GAP` in SyncSettings, SyncStatus, RemoteCatalog; `src-tauri/` has no diff against `main`. Each check proven by a one-line fixture that makes it fail.

**Test to write first** (TDD):
```
For each rule a fixture string containing the forbidden pattern makes the checker return a violation; the real files return none.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] All rules pass on the real tree
- [ ] Command count assertions untouched (NFR-08)

---

### TASK-18 — Verification gates, one at a time

**Wave**: 8
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: no
**Depends on**: TASK-06, TASK-08, TASK-14, TASK-15, TASK-16, TASK-17
**Spec refs**: NFR-08, NFR-09, NFR-11, FR-36
**Files in scope**: No source edits except fixes returned to the owning task; report only
**Agent**: test-writer-fixer
**Tech context**: CLAUDE.md verification sequence, serial runs (parallel runs make some tests flaky)

**Description**:
Run serially and report observed results only: `npm run check`; `npm test`; `npm run build`; `npm run test:tooling`; `npm run check:evidence`; `npm run test:e2e` (Chromium and WebKit; port 4173 free); `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` and `node --test scripts/native-config.test.mjs` unchanged with 49 commands. Measure cyclomatic complexity of touched handwritten files with the analyser the repository uses, or state it is unavailable (none above 500). Record what is not verified: Android Back on device, device WebView focus, live providers, Rust behaviour of any command. A failing gate is routed to the task that owns the code; no test is deleted, skipped or weakened.

**Test to write first** (TDD):
```
Gate list above; each is its own check with exit code recorded. A red gate is the failing test; the fix belongs to the owning task.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] Every gate result is recorded as completed, failed or not run, never inferred
- [ ] `git diff main -- src-tauri` is empty

---

### TASK-19 — Final ui-designer audit against bible, UX wiki and mockups (Paper, Night, E-ink)

**Wave**: 9
**Status**: archived
**Archived-date**: 2026-12-23
**Parallel**: no
**Depends on**: TASK-18
**Spec refs**: FR-35, FR-37, FR-38, NFR-03, NFR-04, NFR-07
**Files in scope**: Read-only audit; fixes (if any) only in the files owned by the task that introduced the defect: `src/SettingsPage.svelte`, `src/SyncSettings.svelte`, `src/App.svelte`, `src/style.css`, `src/Icon.svelte`
**Agent**: ui-designer
**Tech context**: UI audit: bible §5, §6.6, §6.8, §8, §9.3, §10, §11, docs/references/README.md and wiki pages, settings-{paper,night,eink} mockups (sync part only)

**Description**:
Read `docs/canon/ui-design-bible.md`, `docs/references/README.md` and the pages it points to for this task, and the three settings mockups plus `docs/references/mockups/README.md`. Audit Settings, sub-page, Disconnect dialog and cloud panel in Paper, Night and E-ink at 390 px (Chromium, mocked native layer), including a temporary local override that renders the Italian catalog once at 390 px and 200% text (NFR-07, OQ-20; the override is not committed). Check mockup divergences recorded as OQ-01 (Dropbox wording, hidden Removed books). Produce the list of bible sections, wiki pages and mockups followed and the pass or blocking-issue verdict for the PR description (FR-38), plus the translator sign-off line from TASK-08. If code changes follow, re-run the affected gates of TASK-18 and log them in section 6. The audit does not claim device WebView, Android Back or live-provider verification.

**Test to write first** (TDD):
```
Audit checklist as test: each surface in each appearance is opened and compared with its mockup; any blocking deviation is a failing item that must be fixed and re-audited before the task closes.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] PR text lists named bible sections, wiki pages and mockups and a passed audit result
- [ ] No blocking issue remains open
- [ ] Affected gates re-run after any fix
- [ ] UI compliance — tokens, component anatomy, interactive states, motion, and accessibility for changes in scope all trace to `${docs-root}/canon/ui-design-bible.md`; any uncovered case is flagged with a `<!-- CANON GAP: ... -->` comment in the implementation or report.

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. Gates (TASK-18) run one command at a time; a gate is reported passed only after it completed successfully. Playwright WebKit is not a device WebView; Android Back, device focus behaviour, live providers and Rust behaviour are reported unverified.
8. No change under `src-tauri/`, `capabilities/`, `permissions/` or the command-count asserts (NFR-08).
9. Tasks TASK-09, TASK-10, TASK-11 leave the app not fully runnable end to end until TASK-12 and TASK-13 land; e2e is not run before TASK-13.
10. Every task names exactly one deployed specialist (ui-designer, typescript-engineer, test-writer-fixer, en-it-software-translator); `general-purpose` is not used.

---

## 6. Plan Changes

<!-- Append-only log. -->

- 2026-12-23 | plan | note | Owner Gate 2: OQ-16 resolved, Disconnect only for an active provider (AD-03, EC-31); FR-16 read accordingly in TASK-10 and TASK-14.
- 2026-12-23 | plan | note | No §6.3 Help Impact in the spec: no help-update wave.
- 2026-12-23 — Wave 2 conformance (orchestrator): the catalog has no title string for the `Last synchronized` row, and `syncedToday` reads "Synchronized today at HH:MM" while the approved mockup and the brainstorm show the row title "Last synchronized" with the value "Today at HH:MM · N books, M not on this device". Fix assigned to TASK-03's agent (typescript-engineer): add `lastSynchronizedTitle` (en "Last synchronized", it "Ultima sincronizzazione"), make `syncedToday` "Today at ${time}" / "Oggi alle ${time}", keep `syncedOn` as the date and time only; update strings and sync-section tests. Done (70 tests pass); the orchestrator aligned bible §6.8 and §10 with the shipped wording. TASK-07 deviation accepted: an active but unverified record maps to `inactive`, never "Connected".
- 2026-12-23 — Wave 3 conformance (orchestrator): TASK-10 first skipped the UX wiki and the Night/E-ink mockups; retried once, it read them (Wiki: docs/references/README.md, calm-technology.md, raskin-humane-interface.md, fitts-law.md, wcag-22.md, eink-displays.md, mobile-platforms.md, nielsen-progressive-disclosure.md. Mockups: settings-paper.png, settings-night.png, settings-eink.png.) and fixed three CSS gaps (Disconnect font, inset focus on bleeding rows, E-ink pressed detail colour). Accepted TASK-10 deviations: optional `unreadable` prop (TASK-11 must pass it), `strings`/`foregroundReason` props, type-only imports from foreground-status, Back label from `libraryStrings.back`, ConfirmDialog as a sibling of the settings dialog. TASK-09: `unavailable` results ignored in the form (never mounted in preview); form provider kind follows the `snapshot` prop. Four App.svelte type errors (toggle/trigger) are expected until TASK-11.
- 2026-12-23 — Wave 4 (TASK-11): App owns `syncOpen` toggling now that SyncSettings has no `toggle`; added `syncUnreadable` for the read-failure sentence; old focus-on-open of the sync panel not recreated (left to TASK-12); outer notices render only when Settings is closed. e2e helper `openSyncPanel` (support/sync-ui.ts) now fails because the setup section lives only in Settings: expected, fixed by TASK-13.
- 2026-12-23 — Wave 5 (TASK-12): `syncOpen` renamed `syncPanelOpen`; one `syncStatus` snippet shared by the library panel and the reader; the panel gets no aria-label (avoids a second "Synchronization" name), focus moves into it on open and back to the cloud button on close. No approved mockup shows the open sync panel, so bible §6.6 is the only visual authority. 34 of 36 sync e2e tests fail only because support/sync-ui.ts still waits for the old setup section: TASK-13 fixes this.
- 2026-12-23 — Wave 6 (TASK-13): 8 of 10 e2e specs at baseline on Chromium and WebKit (sync-settings has 24 tests, all pass). Two tests blocked by the gear gate: materialization-lifecycle.spec.ts:734 and materialization-reviews.spec.ts:559 need Disconnect during an in-flight verification or adoption. Owner decision (2026-12-23): the gear is disabled only while a confirmation or review waits for the user, and enabled once the action is running; EC-16 updated. Fix assigned to TASK-11's agent (App.svelte). Latent TASK-09 bug found: the SyncSettings `$effect` resets the selector to the configured kind on every snapshot change, overriding the user's choice after a failed switch; fix assigned to TASK-09's agent, and the e2e workaround `selectOption('webdav')` is to be removed once fixed. Both fixes done: gear gate `busy || closingReader || (resume !== null && !resumeAdopting) || (lifecyclePlan !== null && !lifecycleBusy)` (new App flag `resumeAdopting`); both blocked tests pass unchanged (lifecycle 25/25, reviews 24/24 on Chromium and WebKit); sync-settings 24/24 on both without the workaround. Observation for the owner: `disconnectFailed` says "Nothing was changed", but a failure after the revoke step may already have changed state.
- 2026-12-23 — Wave 7 conformance (orchestrator): TASK-14 found a real defect (EC-21): App.svelte advances `now` only while a book is open with the clock extra, so "Last synchronized" never rolls past midnight in the library; fix assigned to TASK-11's agent; done (the existing minute timer also runs while Settings is open; settings-page 66/66 on Chromium and WebKit, reader 2/2). TASK-17's rule "src-tauri unchanged vs origin/main" is a one-off property of this PR, not a lasting invariant (it would fail every later native PR and in a shallow CI clone); removed from the policy test (19/19), and the orchestrator checked it once: `git diff $(git merge-base HEAD origin/main) -- src-tauri` is empty. TASK-16: no axe-core in the tree, so an in-page structural check replaces it (adding @axe-core/playwright needs owner approval); accessibility.spec.ts not extended (preview has no sync). TASK-15: the folder+View-sheet layer case also passes at the pre-slice commit (old query skipped .series-folder), kept because the spec names it; only the clear-confirmation Android Back case is a true regression test.
- 2026-12-23 — Wave 8 (TASK-18, run by the orchestrator one at a time): npm run check 0 errors (459 files); npm test 87 files, 1485 tests passed; npm run build ok; test:tooling 284/0; check:evidence valid; full Playwright 1056 passed, 0 failed, 2 skipped (pre-existing browser-specific skips in files.spec.ts:113 and measurement.spec.ts:124), 6.6 min; cargo lib 649 passed.
- 2026-12-23 — Wave 9 (TASK-19 audit): pass, no blocker. Fixed two 200% text overflows (cloud panel, Italian Disconnect button) in style.css; settings-appearance + settings-page 116 passed on Chromium. Followed: Wiki: docs/references/README.md, calm-technology.md, raskin-humane-interface.md, fitts-law.md, wcag-22.md, eink-displays.md, mobile-platforms.md, nielsen-progressive-disclosure.md. Mockups: settings-paper.png, settings-night.png, settings-eink.png., plus library-{paper,night,eink}.png. Two should-fix items outside TASK-19's scope, added as TASK-20 (typescript-engineer, unplanned work logged here first): the cloud panel's last-success sentence shows "Dropbox at / on <ISO timestamp>" (src/lib/sync/foreground-status.ts formatLastSuccess) and the setup disclosure says "to /" for Dropbox (src/SyncSettings.svelte). Both must use the Settings wording (Dropbox: "its own folder in Dropbox (Apps)"; WebDAV: webdavDestinationLabel) and a reader time (never ISO), the problem the owner reported on 2026-12-23.
- 2026-12-23 — TASK-20 done: the panel line reads "…current configuration: its own folder in Dropbox (Apps), today at 4:36 PM." (WebDAV: "WebDAV, <host/path>, today at …"); new strings `dropboxFolder` and `syncedTodayInline` (en/it); `whenSynchronized` extracted in sync-section.ts and shared; the disclosure names the Dropbox folder. Final gates: npm run check 0 errors; npm test 1488 passed; build ok; test:tooling 284/0; full Playwright 1056 passed, 2 pre-existing skips (run before the last wording fix; foreground-sync, cloud-panel, settings-page, sync-settings and settings-appearance re-run after it on both browsers, all pass); cargo lib 649 passed; src-tauri unchanged vs origin/main.

