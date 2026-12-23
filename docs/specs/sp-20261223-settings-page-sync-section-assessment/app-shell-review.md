# Settings page slice 1 (UX-017): app shell pre-implementation review

**Not saved to a file.** My operating rules make this review read-only and forbid report files, so the report is returned here and not written to `docs/specs/sp-20261223-settings-page-sync-section-assessment/app-shell-review.md`. If you need it on disk, the orchestrator has to write it. I ran no tests, lint or type-check; this is static review only. I did not measure cyclomatic complexity.

**Skills applied:** clean-code, solid-principles and security-baseline. The security surface is untouched except for the credential handling in the setup form.

## Summary

The shell already has most of the pieces. The `settings` gear is in `Icon.svelte`, and `SeriesFolder` is a full-screen page with a back action that can be copied. `ConfirmDialog`, `Sheet` and the `back-button.ts` Android Back listener are also reusable. The hard part is that provider setup lives in `SyncSettings.svelte` (525 lines). That component also owns the open/closed state of the header sync panel, and that state drives `syncOpen`, Back, Escape and focus return. Moving setup behind the gear means splitting that component and rewiring the layer stack in `App.svelte` (2021 lines). About 22 e2e tests and several other specs depend on the current structure.

## Findings

### Critical (must be designed in, or the feature regresses)

**C1. Android Back picks the wrong dialog once two are open.**
- Where: `src/App.svelte:1733-1735`.
- `goBack()` runs `document.querySelector('dialog[open]:not(.series-folder)')` and closes the first match in DOM order, not the topmost.
- This works today only because at most one non-folder dialog is open at a time.
- A Settings `<dialog>` with the Disconnect `ConfirmDialog` over it makes Back close Settings and skip the confirmation. A sub-page would also be skipped.
- Fix:
  - Exclude the page: `dialog[open]:not(.series-folder):not(.settings-page)`.
  - Better, take `[...document.querySelectorAll('dialog[open]')].at(-1)` and route page-level dialogs through an explicit `settingsBack()`.
  - Handle the order sub-page, then Settings, then library with one visible if-chain in `goBack`.
  - Add Settings state to `backNeeded` (`App.svelte:1730`). Without that, the Back listener is never registered while only Settings is open, and Back would leave the app.

**C2. Escape is claimed by three or four competing listeners.**
- `SyncSettings.svelte` registers its own `<svelte:window onkeydown>` that closes itself.
- `App.key` (`App.svelte:1750`) calls `escapeInner()` on the window.
- `SeriesFolder` listens on the document and calls `stopPropagation()`. It calls `preventDefault()` only when an inner layer consumed the key, so the native dialog cancel closes the page otherwise.
- `Sheet` and `ConfirmDialog` stop propagation on the dialog.
- The Settings page must copy the `SeriesFolder` pattern exactly (`SeriesFolder.svelte:60-64`):
  - stop propagation on the document;
  - at sub-page level, `preventDefault()` to suppress the native cancel and go back one level;
  - only at the Settings level, let the native close run.
- The old `SyncSettings` window Escape listener must be deleted along with its `open` state. If it stays, one Escape press would also close the status panel.

### Important

**I1. `SyncSettings` has three jobs and `App.svelte` must not absorb the new one.**
- The three jobs are: the open/toggle/focus-return shell, the setup form and lifecycle (connect, reauthorize, disconnect, switch), and a status sentence.
- Its public contract is `toggle()`, `trigger`, `onopenchange`, `onbeforechange` and `onchanged`. `App.svelte` derives `syncOpen`, `aria-expanded`, `RemoteCatalog hidden={!syncOpen}`, `SyncStatus` visibility and `backNeeded` from it.
- Per AGENTS "a new job gets a new module", split this way:
  - A new `SettingsPage.svelte` (dialog, back, title, subtitle, sections, sub-page state, focus return).
  - A setup component keeping the form and the four flows, without `open`, `trigger` or `onopenchange`. The `onbeforechange`/`onchanged` contract and the credential-clearing order stay as they are.
  - A header status panel, which is what `SyncStatus` plus `RemoteCatalog` already are, driven by an `App.svelte` state variable.
- Do not add Settings state variables and branches to `App.svelte`. It is 2021 lines and the 500 cyclomatic cap per file is at risk. `goBack` and `escapeInner` are already long if-chains.

**I2. Two snapshots of the same data.**
- `SyncSettings` keeps its own `snapshot`, filled by `syncSettings.read()` on open. `App.svelte:412` keeps `syncSnapshot`, refreshed by `endSyncSettingsChange`.
- The provider row and "Not connected" must read the `App.svelte` snapshot, passed as a prop. That one is refreshed after every lifecycle terminal, including a native error, so a stale active setup is never shown.
- The setup sub-page should drop its own `refresh()` on open, or at least not create a second source of truth for the row.

**I3. The provider row must not collapse every state to "Connected".**
- `describeSnapshot` (`SyncSettings.svelte:118-137`) separates secure-storage-unavailable, failed verification, unverified, inactive and active.
- Existing e2e tests (`sync-settings.spec.ts:530`, `:561`, `:582`) pin that an inactive, unverified or failed setup is never called connected.
- The spec lists only "Connected" and "Not connected".
- Extract a pure, unit-testable `providerRowSummary(snapshot)` in `src/lib/sync/` that returns the title and secondary line for every state. Do not inline it in Svelte.
- The destination in `record.destination` is non-secret; WebDAV can show it.

**I4. "Disconnect with unchanged behavior and confirmation" is contradictory against today's code.**
- Today `disconnect()` fires immediately, with no confirmation (`SyncSettings.svelte:261`).
- A confirmation is new behavior. Tests at `sync-settings.spec.ts:530` and `:904` click Disconnect directly and will need a confirming click.
- Use `ConfirmDialog` (§6.7: modal, destructive verb, Cancel first). It passes `onclose={oncancel}` and the owner removes it.
- Ask the owner if "unchanged" means the native behavior only. This is a spec question, not a defect.

**I5. Strings: `LibraryStrings` is a flat interface that is already near its limit.**
- `src/lib/strings.ts` holds only strings added by the library UI (`CATALOG.en`/`.it`, `UI_LANGUAGE='en'`, plural via `counter()`).
- Older copy is hard-coded English in `App.svelte` and `SyncSettings.svelte` (`"Synchronization"`, `"Import EPUB"`, `"Opening book…"`).
- The slice adds roughly 25 keys: `Settings`, "These settings stay on this device.", the section label, the row texts, the preview sentence, the confirmation, "Not yet synchronized" and the counts. Putting them all in `LibraryStrings` makes it a grab bag.
- Define a `SettingsStrings` interface and `CATALOG.settings`, or a sibling `settings-strings.ts`.
- Add parametric entries (`N books, M not on this device`) using `counter()` and `Intl.PluralRules`. Italian `one`/`other` is enough.
- Extend `src/lib/strings.test.ts`. Its `plain` table lists every non-function key by language, which is how an en/it key gap is caught.
- Moved form copy stays in English. The spec says the UI shows English, and Italian review is by `en-it-software-translator`.
- Bible §10 line 377 already has `Settings` / `Impostazioni`. Reuse it.

**I6. The e2e suite is coupled to the sync panel structure.**
- Selectors are keyed to `section[aria-label="Synchronization settings"]`, the `Close` button, and the trigger named `Synchronization`.
- The panel helper at `sync-settings.spec.ts:80` is local to that file. Other specs open the panel to connect through the UI: `foreground-sync`, `foreground-projection`, `catalog-conflict`, `materialization-*`, `native-storage`, `accessibility`.
- Create one shared e2e helper (`openSyncSetup(page)`: gear, then provider row) before moving the UI, or the diff will be a wide mechanical edit mixed with behavior.
- Update the `native-storage` mocks only if a new IPC is added. This slice adds none; the `settings_load` and `settings_save` commands are not needed here.

**I7. Header icon and status panel keep their contract, so be explicit.**
- The header icon keeps `aria-label="Synchronization"`, `aria-expanded`, `data-sync-mark` and `aria-describedby="sync-line"`. e2e tests key on the name.
- `aria-expanded` must now reflect the status panel and not the setup panel.
- Escape and Back for the panel can continue through `remoteCatalog.back()` and the panel toggle. Fold this into `goBack` in the same ordered chain.
- The `RemoteCatalog` wrapper stays mounted (`hidden={!syncOpen}`). Its internal `open` is separate, so do not move it into the Settings page.

**I8. Browser preview behavior is unspecified for the header panel.**
- Today the preview panel says "Synchronization requires the native application." (e2e `:403`). The new copy is "Synchronization is available in the minima app, not in this preview.", and that test needs updating.
- Decide whether the header icon panel shows the same sentence in preview or only the gear page does. `{#if syncOpen && (!isTauri() || syncSnapshotReady)}` already shows `SyncStatus` in preview.
- Preview detection uses `status().status==='unavailable'` inside `SyncSettings`. Move it to a prop or a `lib` function so the Settings page and the header agree.

**I9. Last-synchronized row: use existing data and formatters.**
- Source is `currentSuccess` (`App.svelte:533`), which comes from `currentJournalSuccess(foregroundLastSuccess, foregroundScope)`. The field is `completedAt`. `journal_completed_at` appears only in native and decode code.
- It is scoped to the current configuration, which is the right behavior.
- `formatLastSuccess` (`foreground-status.ts:679`) produces a long ISO sentence with "book files and reading state not verified", which is wrong for the row. `librarySyncLine` (`sync-line.ts:29`) does relative time.
- Add a short `lastSynchronizedLabel(completedAt, now)` next to `sync-line.ts`. Do not duplicate date logic in the component.
- Counts: total from `shelfEntries.length`, not-on-device from entries with `origin !== 'local'` (`entriesByKey`). Compute them in a pure function over shelf entries, not in the template.

### Suggestion

**S1. Focus restoration follows the existing pattern.**
- Pattern: set the state null, `await tick()`, then focus the stored element (`closeSeriesFolder`, `closeView`, `App.svelte:1696-1714`).
- Targets: sub-page back goes to the provider row, Settings back goes to the gear, and Disconnect cancel goes to the Disconnect button.
- Keep a `bind:this` ref for the gear, like `viewButton` and `syncTrigger`.
- `SeriesFolder` has special logic (EC-14) for focus dropping when the focused node is removed. The sub-page swap inside the dialog removes the focused row, so put focus on the sub-page back button after the tick.

**S2. Single dialog with a `page` state, not nested modal dialogs.**
- `SeriesFolder` is `<dialog>` + `showModal()` + `onclose`. Its CSS (`style.css:249-251`) is `position: fixed; inset: 0` on `--page-sheet`.
- Reuse `.series-folder`/`.folder-page` rules by generalizing the class name, or add `.settings-page`. Do not copy 20 lines of CSS. The `$effect` for `showModal()` and the title via `$props.id()` are reusable.
- Reuse the flows/notices snippet idea (`flows`, `notices` props): the modal makes the app's toasts and errors inert. Settings needs `appNotices` rendered inside it so connect errors from `App.svelte` stay visible.
- Rendering order per mockups: back arrow + title (page serif 24 px, semibold), muted subtitle, rule, uppercase section label, rows with chevrons.

**S3. Gear: reuse `Icon name="settings"` and the existing `.icon-button`.**
- The icon name is in `IconName` and drawn (G2 rounded, owner-approved). No icon work is needed.
- Check `src/Icon.test.ts` (5 tests) covers it; add the gear to the header with `aria-label="Settings"`.
- Header is flex `space-between`. Three 48 px targets plus wordmark must fit at 360 px with 200% text; add that to the layout test.

**S4. Disconnect colour.**
- Use `chrome.danger` (§6.8, §6.6 `danger`). In E-ink it must be bold black, not tinted. Add an E-ink override in the same style block as `.confirm-destructive` (`style.css:387` pattern).
- Contrast of danger text on `--page-sheet` in Night needs a check by `ui-designer`.

## Mockup and bible notes (for the spec)

- Bible §6.8 says four sections. This slice shows one by owner scope, so note the bible is not violated but incomplete, and the page will look short against `settings-*.png`.
- The mockup row reads `Connected · folder Apps/minima`. The spec's `its own folder in Dropbox (Apps)` is the decision, because the API exposes no app folder name. Per AGENTS the bible and spec win over mockups; name this deviation in the PR.
- The mockup shows a `Removed books` row and Obsidian, Book map and Quote export. They are hidden in this slice, so mockup conformance is partial by design. Say so in the PR, and make the hidden rows absent, not disabled (§6.6 "left out, not disabled").
- The mockup's `Disconnect` is red text under the rows, with no confirmation drawn.
- Wiki and bible pages to name in the PR: `docs/canon/ui-design-bible.md` §5, §6.3.1, §6.6, §6.7, §6.8, §9.3 and §8. I did not re-read the wiki pages, so list those after reading `docs/references/README.md`.
- I viewed `settings-paper.png` only. The Night and E-ink images, and the library mockups, still need the implementer's read.

## What was done well

- `SeriesFolder`, `Sheet` and `ConfirmDialog` document their ownership contract: open on mount, the owner removes it in `onclose` and restores focus, Escape stops at the layer, and `showModal` makes the rest inert. This makes a Settings page a mechanical copy.
- The sync lifecycle seam is narrow and well commented: `onbeforechange` and `onchanged`, with the foreground action gated, the run settled, and the snapshot re-read on every terminal. The credentials are cleared before the request. This should move unchanged into the setup sub-page.
- `followBackButton` registers Back only while the app has a layer (`backNeeded`), and `back-button.test.ts` covers the listener lifecycle. Sync state is also well tested in e2e (22 specs on `sync-settings`).

**Verdict: APPROVE WITH NOTES.** There is no implementation to reject yet. C1 and C2 must be in the design before coding starts.

## Spec Inputs

### Components and files affected

- **New:** `src/SettingsPage.svelte` (full-screen dialog, section, sub-page state). A setup component split from `SyncSettings.svelte`, or `SyncSettings` slimmed into it. A pure `providerRowSummary` and `lastSynchronizedLabel` in `src/lib/sync/` (next to `sync-line.ts`). A pure shelf-count function. A settings strings catalog with tests.
- **Edit:** `src/App.svelte` (gear button in header after Import, `settingsOpen` state, `goBack`, `backNeeded`, `escapeInner`, focus, snapshot prop). `src/SyncSettings.svelte` (remove `open`, `toggle`, `trigger`, `onopenchange`, the window Escape listener and the `Close` button). `src/lib/strings.ts` and `strings.test.ts`. `src/style.css` (page rules, danger colour, E-ink).
- **Unchanged:** `Icon.svelte` (gear present), `Sheet.svelte`, `ViewSheet.svelte`, `SeriesFolder.svelte` (reference only), `RemoteCatalog.svelte` (stays in the header panel).
- **E2E:** `e2e/sync-settings.spec.ts`, `foreground-sync`, `foreground-projection`, `catalog-conflict`, `materialization-*`, `native-storage`, `accessibility` and `library-grid` (header and Back).

### Patterns to follow and anti-patterns to avoid

- **Follow:**
  - `SeriesFolder`: `<dialog>` + `showModal`, back button first, `$props.id()` title, document `keydown` with `stopPropagation`, `preventDefault` when an inner layer consumed Escape, and `flows`/`notices` snippets.
  - Close, `await tick()`, then focus the opener.
  - `ConfirmDialog` for Disconnect.
  - Pure `lib/` functions for row text, relative time and counts.
  - Explicit `try/finally` around the lifecycle (keep as is).
- **Avoid:**
  - Adding Settings state to `App.svelte`.
  - Querying `dialog[open]` in DOM order.
  - Several window-level Escape handlers.
  - Hard-coded English in new components.
  - Labelling any non-active provider state "Connected".
  - Two snapshot copies.
  - Template logic for counts and dates.
  - Copying `.series-folder` CSS.

### Integration constraints

- The lifecycle contract `onbeforechange`, `onchanged` and `foregroundReason` must stay as is. `syncTransition` gates the foreground action. `endSyncSettingsChange` re-reads the snapshot and, on read failure, sets `syncSnapshotReady=false`.
- The header icon keeps `aria-label="Synchronization"`, `aria-expanded`, `data-sync-mark` and `aria-describedby="sync-line"`, and the polite live region `#sync-line`.
- The data comes from `syncSnapshot`, `currentSuccess.completedAt`, `shelfEntries` and `entriesByKey`.
- Android Back: ordered chain (sub-page, Settings, library); `backNeeded` includes the new state; `followBackButton` stays.
- Strings in en/it in the catalog; `UI_LANGUAGE` stays `'en'`. `ConfirmDialog` props are `title`, `body`, `cancelLabel`, `confirmLabel`, `oncancel` and `onconfirm`.
- No new IPC command, so none of the new-command checklist applies. Disclosure version 4 and the credential rules are unchanged.
- The gear is library-only, so it renders only inside `{#if !current}`.

### Tech debt that blocks or complicates the feature

- `SyncSettings` merges shell, form and status. `App.svelte` is 2021 lines with long if-chains and mixed concerns. The `goBack` DOM-order dialog query (C1). Duplicate Escape listeners (C2). Duplicate snapshot state (I2). Pre-existing hard-coded English (the flat `LibraryStrings` interface will not scale). No shared e2e helper for the sync panel.
- Resolve before starting: C1/C2 design, the helper extraction (I6), and the `SettingsStrings` shape. The rest can be done inside the slice.

### Test coverage baseline

- `src/Icon.test.ts` (5 tests), `src/lib/strings.test.ts` (11 tests, `plain` table), `src/lib/back-button.test.ts`, and `src/lib/sync/` unit tests.
- E2E: `sync-settings.spec.ts` (22 tests, all through the current inline panel), `library-grid.spec.ts` (117 tests, including Escape and the View sheet), `accessibility.spec.ts` (34 tests).
- Gaps:
  - No unit coverage of `goBack` ordering or Escape routing, since both live in `App.svelte` and are exercised only through e2e. The one e2e file that mentions Android Back is `library-grid.spec.ts`; I did not read it to confirm it covers sheet or folder ordering.
  - No component tests for `SeriesFolder`, `Sheet` or `ViewSheet`.
  - No test of a two-level Back with a confirmation open.
  - No Night or E-ink visual check of danger text.
- New tests needed:
  - `providerRowSummary` for each of the six states.
  - Last-synchronized label and counts.
  - String parity en/it.
  - E2E: gear opens the page, sub-page Back, Escape and Android Back one level each, focus returns at each level, Disconnect confirm and cancel, the preview sentence, the 360 px header, and the gear absent in the reader.
  - A real-native or device check remains unverified, as AGENTS notes.

### Relevant files

- `/home/minima-dev/minima/src/App.svelte`
- `/home/minima-dev/minima/src/SyncSettings.svelte`
- `/home/minima-dev/minima/src/SeriesFolder.svelte`
- `/home/minima-dev/minima/src/Sheet.svelte`
- `/home/minima-dev/minima/src/ConfirmDialog.svelte`
- `/home/minima-dev/minima/src/Icon.svelte`
- `/home/minima-dev/minima/src/lib/strings.ts`
- `/home/minima-dev/minima/src/lib/back-button.ts`
- `/home/minima-dev/minima/src/lib/sync/sync-line.ts`
- `/home/minima-dev/minima/docs/canon/ui-design-bible.md`
- `/home/minima-dev/minima/docs/references/mockups/settings-paper.png`

## Proposed lessons for the evolving-agent log (not persisted; return to the writer)

- When reviewing a new full-screen modal page in minima, check `goBack` in `App.svelte` first: it closes `dialog[open]:not(.series-folder)` in DOM order, which mishandles two stacked dialogs. Require an exclusion class or topmost selection, because only one non-folder dialog could be open before.
- In minima, UI moves that relocate a panel break the e2e suites through `section[aria-label=...]` selectors. Ask for a shared page-object helper first.
