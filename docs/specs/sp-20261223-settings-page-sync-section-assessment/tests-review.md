I did not write the report to `docs/specs/sp-20261223-settings-page-sync-section-assessment/tests-review.md`. My standing rules say to return findings directly, so the full report is below and the caller can save it. This is a static review: I ran no tests, and no sources were modified. I read the e2e specs, `SyncSettings.svelte`, `SyncStatus.svelte` and the relevant parts of `App.svelte` and `sync_provider.rs`.

# Tests review: Settings page slice 1 (UX-017)

## Summary
The sync UI has no Vitest component tests. Its behaviour is pinned almost entirely by Playwright specs against hand-copied fake `window.__TAURI_INTERNALS__` mocks. Moving the setup form behind a gear, a Settings page and a sub-page will break most of `sync-settings.spec.ts`, plus several smaller helpers in other specs. That work has to be planned as a refactor of test scaffolding, not an incidental fix-up. The mockups `settings-{paper,night,eink}.png` and the six-tooth gear icon (`Icon.svelte` already has a `settings` name) are present.

## Findings

### Critical (will break or mislead the implementation)

**C1. Locators bound to the old panel's identity.** The panel is `section[aria-label="Synchronization settings"]` (`src/SyncSettings.svelte:424`), a library-header section toggled by the "Synchronization" button. These places match it or its content directly:
- `e2e/sync-settings.spec.ts:8, 80` (`openSyncPanel` and `panel()`, about 40 uses).
- `e2e/foreground-sync.spec.ts:9, 404`.
- `e2e/foreground-projection.spec.ts:10`.
- `e2e/materialization-lifecycle.spec.ts:10, 755, 1007`. The last two scope Disconnect with `getByRole('region', {name:'Synchronization settings'})`.
- `e2e/sync-settings.spec.ts:1115`, the focus-trap check, which uses `closest('section[aria-label="Synchronization settings"]')`.

These fail by name once the form lives in a sub-page. A new accessible name for the Settings page and for the setup sub-page has to be decided in the spec before the specs are rewritten.

**C2. The Disconnect and setup flow moves out of the cloud panel.** The cloud panel keeps Synchronize now, status and Synchronized books, but Disconnect, the provider form and Connect move to Settings. Specs that reach Disconnect through the "Synchronization" button must now go gear, then Settings, then Synchronization section:
- `library-grid.spec.ts:2026-2027, 2215-2216`
- `materialization-reviews.spec.ts:241-242`
- `materialization-lifecycle.spec.ts:750-755, 1003-1007`
- `sync-settings.spec.ts:550, 827, 864, 925, 1056` and others.

Disconnect also has a confirmation step. Its test expectations about `beginSyncSettingsChange` ordering must be kept.

**C3. Preview-mode wording assertion.** `sync-settings.spec.ts:413` asserts `Synchronization requires the native application.` The feature changes this to "Synchronization is available in the minima app, not in this preview." That test also asserts `panel.locator('input')`, `select` and `button Close` counts and zero native commands. It has to be rewritten against the Settings page.

**C4. Back and Escape layering is untested in the multi-level case.** Current Back handling (`App.svelte:1728-1744`) knows one sync layer: `syncOpen && !remoteCatalog?.back()` then `syncSettingsPanel?.toggle()`. `backNeeded` (line 1730) and `escapeInner` are also boolean-keyed. The new stack is sub-page, then Settings, then library, with focus restored at each level.
- The only existing coverage is `back-button.test.ts` (the listener adapter) and the Escape-returns-focus test at `sync-settings.spec.ts:509`.
- No test drives `goBack()` on Android. Playwright cannot send Android Back, so `goBack` would need to be a pure, exported stack function with a Vitest test.
- The existing `<dialog open>` and `RemoteCatalog.back()` interplay must stay layered correctly: dialog first, then sub-page, Settings, cloud panel.

### Important

**I1. What the mocks return for provider snapshots.**
- Every spec hand-writes `read_sync_settings` with the shape `{secureStorage, provider, consent, lastSuccess, admissionWatermark}`.
- Twelve files do this: `sync-settings`, `foreground-sync`, `foreground-projection`, `materialization-lifecycle`, `materialization-reviews`, `library-grid` (two places), `library-marks`, `native-storage`, `reader-files`, `files`, `book-actions` and `catalog-conflict`.
- `journal_completed_at` is never exposed as a field. Native derives `lastSuccess = { scope:{configurationId,kind,destination}, completedAt }` through `current_journal_success` (`sync_provider.rs:370-384`). It is `None` unless the row is active and verified, has a `configuration_id`, and has a current stored consent.
- Nearly every mock returns `lastSuccess: null` and `consent: null`:
  - `sync-settings.spec.ts:125, 246`
  - `materialization-lifecycle.spec.ts:259`
  - `foreground-projection.spec.ts:115, 124`
  - `book-actions.spec.ts:101`
  - `library-grid.spec.ts:258`
- Only `foreground-sync.spec.ts:60, 199, 548` can seed a non-null `lastSuccess` through `options.lastSuccess`.
- `acquire_sync_session` and `finish_sync_run` also return `lastSuccess`, with `completedAt: '2026-01-02T03:04:05Z'`.
- The "Last synchronized" row must read from the snapshot's `lastSuccess.completedAt`, plus the live `foregroundState.outcome.lastSuccess` (`App.svelte:504-520`). Both paths need coverage. The "Not yet synchronized" case is the default in nearly all mocks, so it is exercised implicitly but never asserted.
- The connected-no-consent case yields no `lastSuccess` by design. The row must not claim a time there. Add a test for it.

**I2. No component or unit tests for `SyncSettings` or `SyncStatus`.**
- Vitest only covers the pure modules: `provider-session.test.ts` (42 cases, decoding and the IPC wrapper), `foreground-status.test.ts` (803 lines), `sync-line.test.ts`, `foreground-session.test.ts`, `materialization-session.test.ts`, and `settings.test.ts` (WebDAV validation and `messageFor`).
- Everything UI-level (focus move and return, switch confirmation, disclosure list, busy and transition gating) is e2e-only.
- The existing in-repo pattern for light component tests is `render` from `svelte/server` plus a source-text read, as in `Icon.test.ts` and `BookCover.test.ts`. It can cover static output only: row labels, the provider-row text for the three states, "Not yet synchronized", and the preview string.
- Interaction cannot be covered that way.
- Extract the new row-text logic (provider row, last-synchronized text, "N books, M not on this device") into a pure module under `src/lib/sync/` with Vitest tests. This follows AGENTS.md's modularity rule and `sync-line.ts`'s precedent. Do not bury it in a Svelte template.

**I3. Duplicated open-panel helpers.**
- The pattern `if (aria-expanded !== 'true') click('Synchronization')` is copy-pasted dozens of times. `library-grid.spec.ts` has about 30 matches and `materialization-lifecycle.spec.ts` about 11. Each spec also has its own `openSyncPanel` or `trigger`.
- Three specs define near-identical copies of the `openSyncPanel` helper: `sync-settings`, `foreground-sync`, `foreground-projection`. Two more, `materialization-lifecycle.spec.ts:8` and `library-grid.spec.ts`, inline it.
- Introduce one shared e2e helper module (`e2e/support/sync-ui.ts`: `openCloudPanel`, `openSettings`, `openSyncSetup`, `disconnect`) before changing the UI, so the UI change is a one-file edit for locators.
- Do not create it by search-and-replace after the fact.

**I4. `SyncStatus` is rendered in two hosts.**
- It appears in the library header region (`App.svelte:1847`) and in the reader's `panel === 'sync'` aside (`App.svelte:1990`).
- The feature touches only the library host. Tests at `foreground-sync.spec.ts:481-494` (reader has no Synchronize now button) and 504 should still pass. Add an explicit assertion that the reader host is unchanged.
- If the cloud panel becomes a separate small panel, check that `syncOpen` still gates the `hidden` `RemoteCatalog` div (line 1859).
- The e2e flow `Synchronization`, then `Synchronized books`, then `[data-catalog-row]` relies on that div (`library-grid.spec.ts:351-355, 1281-1285`). Specs that expect `Synchronized books` under the "Synchronization" button should survive only if the cloud panel keeps hosting it.

**I5. "N books, M not on this device" has no stated data source in the test layer.**
- It must come from existing `shelfFacts` / `catalog`, which the mocks fill through `list_library` and the journal document.
- The count is lazy: `catalog` is only loaded when the catalog panel has opened (`App.svelte:1859`, `load={loadCatalog}`).
- If the Settings page reads `catalog` while the cloud panel was never opened, N and M will be absent or stale.
- Decide the source and add a test where the page is opened first, with no prior panel open. Seed the journal with books not on this device (for example the cloud-card scenarios in `library-grid.spec.ts`).

**I6. Focus restoration and the accessibility spec.**
- `accessibility.spec.ts:191` fixes the Tab order as Synchronization, then Import. A gear "after sync and import" keeps those two intact.
- The existing focus-return test uses `trigger(page).toBeFocused()` after Escape and Close. It needs three analogues: sub-page back to its row, Settings back to the gear, and the cloud panel to its icon.
- `sync-settings.spec.ts:1071-1119` (labelled fields, `autocomplete=off`, no focus trap) must move onto the sub-page.
- The Disconnect colour contrast (danger colour, bold black in E-ink) has no assertion. `accessibility.spec.ts` should cover Paper, Night and E-ink for the new page. Today the sync panel is not in its scope.

### Suggestion

**S1.** The `sync-settings.spec.ts` mock declares `DESTINATION`, `MockProvider` and `MockConsent` locally. Move the shared snapshot builders (`providerRow(kind)`, `consent()`, `snapshot()`) next to the e2e helper from I3 so the new rows can be seeded consistently.

**S2.** `sync-settings.spec.ts:413, 749, 760` and similar use `getByRole('button', { name: 'Synchronize now' })` unscoped. These are fine if the cloud panel is unique, but they would silently match a second instance. Scope them to the cloud panel's accessible name.

**S3.** The `CANON GAP` header comments in `SyncSettings.svelte` and `SyncStatus.svelte` are stale: the bible exists. Clear them when the files are touched.

## Positives
- The strict-mock discipline is good. The sync mock throws on unknown commands and refuses a reordered or mismatched disclosure tuple, so a wrong request fails loudly (`sync-settings.spec.ts` mock, `connect_sync_provider`).
- There is solid lifecycle and race coverage for disconnect, switch, deferred disconnect and stale completions (`sync-settings.spec.ts:841-1069`). Those tests encode `AGENTS.md` ownership invariants and should be preserved as-is, only re-navigated.
- Pure logic is well tested: `provider-session.test.ts`, `foreground-status.test.ts` (803 lines) and `sync-line.test.ts` cover the contracts the new rows will build on.

## Test baseline for SyncSettings and SyncStatus
- Vitest: nothing direct. No test imports `SyncSettings` or `SyncStatus`. They are covered indirectly through `provider-session`, `foreground-status` and `foreground-session`. I did not run the suites.
- Playwright: roughly 80 locator uses of the panel, the trigger or Disconnect across 8 specs. Per file, matches for the `Synchronization` / `Synchronization settings` / `Disconnect` / `Synchronized books` locators:

  | Spec | Matches |
  |---|---|
  | `library-grid` | 30 |
  | `materialization-lifecycle` | 11 |
  | `sync-settings` | 11 |
  | `materialization-reviews` | 9 |
  | `catalog-conflict` | 7 |
  | `foreground-sync` | 7 |
  | `foreground-projection` | 2 |
  | `native-storage` | 2 |

## Spec Inputs

**Components and files affected**
- UI: `src/App.svelte` (header, `syncOpen`, `syncSettingsPanel`, `goBack`, `backNeeded`, `escapeInner`, and the Escape handling in `key`), `src/SyncSettings.svelte` (split into a Settings section and a setup sub-page), `src/SyncStatus.svelte` (cloud panel), and `src/Icon.svelte` (the `settings` icon exists).
- New components: a Settings page and a sync-section component.
- New pure module: row-text logic under `src/lib/sync/`. Strings and catalogs: not inspected (the translation files were outside what I read).
- e2e specs to rewrite or re-navigate: `sync-settings`, `foreground-sync`, `foreground-projection`, `materialization-lifecycle`, `materialization-reviews`, `library-grid`, `catalog-conflict`, `native-storage`, `accessibility`.
- Native: the spec says no new IPC. The snapshot fields already exist, so the command-count asserts in `lib.rs` are untouched.

**Patterns to follow**
- Pure module plus Svelte host: `sync-line.ts`, `foreground-status.ts`, `catalog-presentation.ts`.
- Strict throwing mocks, and the `svelte/server` `render` pattern for static output (`Icon.test.ts`).
- Panels keep `tabindex=-1` with focus moved on open and returned to the trigger on close (`SyncSettings.svelte:153-175`). Back and Escape both go through one layered close.
- Avoid:
  - Per-spec hand-copied panel openers.
  - Locating by an `aria-label` that exists only for tests.
  - Embedding row-text logic in the template.
  - Adding a boolean per layer to `backNeeded`.

**Integration constraints**
- Snapshot shape: `SyncSettingsSnapshot` = `{secureStorage, provider{kind,destination,verification,active,appKey,webdavAuthMode,credentialPresent}, consent, lastSuccess{scope,completedAt}|null, admissionWatermark}`. The `completedAt` of `lastSuccess` is the exposed form of `journal_completed_at`.
- `lastSuccess` is non-null only for an active, verified provider with a configuration id and current consent (`sync_provider.rs:370-384`). A retained inactive row has none.
- Foreground outcome `lastSuccess` overrides the snapshot's (`App.svelte:504-520`).
- `syncSnapshotReady` gates `SyncStatus`. The same gating is needed for the Settings rows to avoid flashing "Not connected".
- Lifecycle hooks `onbeforechange` / `onchanged` (`beginSyncSettingsChange` / `endSyncSettingsChange`) must wrap Disconnect and the switch unchanged.
- `RemoteCatalog` is mounted in a `hidden` div tied to `syncOpen`, and `Synchronized books` depends on it.
- Android Back goes through `followBackButton` in `App.svelte`. Playwright cannot press it.
- The `<dialog open>` layer is closed first by `goBack`.

**Tech debt that blocks or complicates**
- No shared e2e helpers (I3), which makes this change touch about 80 locators.
- `App.svelte` is 2021 lines and carries the layer logic as booleans. Adding two levels (Settings, sub-page) fits poorly. Extract a small pure "back stack" and unit-test it before adding levels. That also resolves C4.
- Stale `CANON GAP` header comments (S3).
- `SyncSettings` mixes setup form, status, disconnect and preview disclosure in about 525 lines. It should be split into the Settings section and the setup sub-page as part of this feature, not afterwards.
- Preview and native behaviour is selected by `status().status === 'unavailable'` at module init (`preview` state in `SyncSettings`). Check that the Settings page reuses it rather than adding a second `isTauri()` check.

**Test coverage baseline and gaps to close**
- Add Vitest for the row-text module: three provider states, Dropbox and WebDAV wording, "Last synchronized" with a fixed `completedAt`, "Not yet synchronized", and the "N books, M not on this device" plural and zero cases.
- Add Vitest for the back-stack function: sub-page, Settings, library, with a dialog above.
- Add e2e for:
  - The gear's presence and absence (library only, not in the reader, present in preview).
  - The Settings page title and subtitle.
  - Hidden rows (Obsidian, Book map, Quote export, Removed books).
  - Provider row navigation to the sub-page, with focus returning.
  - A non-null `lastSuccess` row and the no-consent case.
  - Disconnect confirmation and danger styling.
  - Escape, Back button and arrow at each level.
  - The cloud panel having no setup form.
  - The preview sentence.
  - E-ink and Night appearance snapshots.
- Preserve the lifecycle and race specs by re-navigating only.
- Required quality gates: `npm run check`, `npx vitest run src/lib/sync`, `npm run test:e2e` (Chromium and WebKit), and `npm run test:tooling` if docs wording changes. Run the suites one at a time, as CLAUDE.md warns. Say that the native side and the Android Back button remain unverified.

**Verdict: APPROVE WITH NOTES** for starting. This is a pre-implementation assessment, so the verdict does not apply to code. The e2e helper consolidation (I3) and the back-stack extraction (C4) should land before the UI move.

**Proposed reflection lesson for the caller to persist** (I have no write path to the experiences store): "When assessing minima UI moves, grep e2e for the aria-label and button names first. `Synchronization settings` and `Disconnect` locators are copy-pasted across 8 specs with no shared helper, so require a helper-extraction commit ahead of the UI change."

Absolute paths reviewed: `/home/minima-dev/minima/e2e/sync-settings.spec.ts`, `/home/minima-dev/minima/e2e/foreground-sync.spec.ts`, `/home/minima-dev/minima/e2e/library-grid.spec.ts`, `/home/minima-dev/minima/e2e/materialization-reviews.spec.ts`, `/home/minima-dev/minima/e2e/materialization-lifecycle.spec.ts`, `/home/minima-dev/minima/src/SyncSettings.svelte`, `/home/minima-dev/minima/src/SyncStatus.svelte`, `/home/minima-dev/minima/src/App.svelte`, `/home/minima-dev/minima/src-tauri/src/sync_provider.rs`.
