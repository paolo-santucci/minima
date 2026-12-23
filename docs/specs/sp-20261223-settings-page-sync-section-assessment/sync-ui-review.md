**Summary.** The sync UI works and has e2e coverage, but it is built as an inline header drop-down, not a page. Two components (`SyncSettings.svelte`, `SyncStatus.svelte`) are tightly coupled to `App.svelte`. The data the new Settings page needs mostly already reaches the frontend. Static review only, nothing run. I did not write the report file at `docs/specs/sp-20261223-settings-page-sync-section-assessment/sync-ui-review.md`: my mandate is read-only and forbids report files, so please persist this text yourself.

## Answers to the specific questions

1. **`journal_completed_at` reaches the frontend already.**
   - Rust: `sync_provider.rs:369-384`, `current_journal_success()`, returns it only for an active, verified row with consent and a configuration id.
   - Wire: it arrives as `SyncSettingsSnapshot.lastSuccess.completedAt`, decoded and bounded in `provider-session.ts` (`TIMESTAMP`, `MAX_TIMESTAMP`).
   - `App.svelte:503-509` merges it with the run outcome.
   - `App.svelte:533` `currentSuccess = currentJournalSuccess(...)` is the scope-filtered value to use. Do not use the raw `syncSnapshot.lastSuccess`.
   - `timeAgo()` in `sync-line.ts:15` formats relative time. `SyncStatus` still prints the raw ISO string via `formatLastSuccess` (`foreground-status.ts:685`).
   - No new IPC command is needed for "Last synchronized".
2. **Disconnect has no confirmation today.**
   - `SyncSettings.svelte:281-303`, `disconnect()`, runs on click.
   - The only confirmation is for Switch (`requestSwitch` / `confirmSwitch`, lines 310-370).
   - The spec text "unchanged behavior and confirmation" is ambiguous: it needs a new confirmation, not a reuse.
   - `ConfirmDialog.svelte` and the `<dialog>` handling in `goBack` (`App.svelte:1733`) exist and can be reused.
   - Disconnect calls `onbeforechange` (`App.svelte:833-853`), which gates the action and cancels and settles the run. It then calls `syncSettings.disconnect(kind)`, which keeps an inactive row. `onchanged` re-reads the snapshot on every terminal. Keep this order.
3. **The "Synchronized books" review list is `RemoteCatalog.svelte` (362 lines).**
   - `App.svelte:1859` mounts it permanently, inside `<div hidden={!syncOpen}>`, only under `isTauri()`.
   - It is a collapsed button, `Synchronized books`, that expands in place (lines 264-277). `back()` at line 163 closes its inner layer.
   - It is owned by `App.svelte`, which supplies `load`, `resolve`, `request`, the shelf facts and `disabled`.
   - The app mounts it permanently, so that it keeps its state while the panel toggles.
4. **Materialization lines.**
   - `SyncStatus.svelte:76-83` renders them from `formatMaterialization(materialization ?? outcome?.materialization)`.
   - The data is `lifecycleReport` in `App.svelte`, written at lines 738, 791, 1335, 1460 and 1510.
   - The `<dl data-sync-materialization>` is always rendered and shows "Not evaluated" when empty.
5. **Browser preview.**
   - The header cloud button is always shown.
   - `SyncSettings` shows two paragraphs ("Synchronization requires the native application...", lines 426-428), plus Close.
   - `SyncStatus` also renders in preview (`!isTauri() || syncSnapshotReady`) with state `disabled` and reason runtime-unsupported.
   - `RemoteCatalog` is not mounted.
   - Android Back and the Escape key still work through `syncOpen`.

## Findings

### Critical (blocks a clean implementation)

- **C1. The panel's open state and key handling are scattered across three places, and a page layer would be a fourth.**
  - Open state lives inside `SyncSettings` (`open`, `toggle()` exported), mirrored into `App` through `onopenchange` → `syncOpen`.
  - Escape is handled by `SyncSettings`'s own `<svelte:window onkeydown>` (lines 185-189, 421), not by `App.key()`.
  - Android Back is handled in `goBack` (`App.svelte:1743`) through `syncSettingsPanel?.toggle()`.
  - `escapeInner()` (line 1717) and `backNeeded` (line 1730) do not know about it.
  - One level of Back (sub-page → Settings → library) needs an explicit layer stack owned by `App.svelte`. The page should be a pure presentation component with `onback`.
  - Fix: add a `settingsView: null | 'page' | 'sync-setup'` state in `App.svelte` and put the gear, the cloud panel and the page into `escapeInner()`, `backNeeded` and `goBack`.
  - Remove the window keydown listener from `SyncSettings`. Two window handlers will double-close or fight with `onLifecycleKeydown` and the `defaultPrevented` ordering.
  - Focus restore follows the existing `closeSeriesFolder` pattern (`App.svelte:1713`).
- **C2. The setup form and the connected-state view are fused in one 525-line file.**
  - `SyncSettings.svelte` holds the form, the disclosure, the switch confirmation, the status sentence, the lifecycle handlers and the panel chrome.
  - The spec splits these into a Settings row, a setup sub-page and a status panel.
  - Splitting is an SRP requirement, not optional. Move the chrome out (`SettingsPage`, a sub-page shell) and keep the lifecycle handlers (`connect`, `reauthorize`, `disconnect`, `confirmSwitch`) in one component with the `onbeforechange` / `onchanged` contract unchanged.
  - Do not re-implement or move the credential-clearing logic (`clearCredential` before `await`, lines 223-248). That is a security invariant: no credential state survives the submit.
- **C3. Reauthorize is missing from the spec.**
  - The feature description lists "provider choice, app key, disclosure list, Connect, switch provider or destination" and Disconnect.
  - The current panel also offers `Reauthorize` (line 503), which is the only way out of the `needs authorization` state without disconnecting.
  - The spec must say where it goes, or the reauthorization flow becomes unreachable.
  - e2e `sync-settings.spec.ts:725` ("reauthorization never establishes the missing consent") depends on it.

### Important

- **I1. The provider row has more states than "Connected / Not connected".**
  - `describeSnapshot` (lines 126-142) distinguishes five: no provider, unverified, failed verification, inactive and active. It also has the secure-storage-unavailable case.
  - The row subtitle must cover all of them without calling any non-active state "Connected". e2e at lines 529-600 asserts this today.
  - For Dropbox, `destination` is the literal `'/'` (`DROPBOX_ROOT`), which today renders as "connected to / (active)". Do not display it.
  - The row copy "its own folder in Dropbox (Apps)" must be a constant.
  - The WebDAV equivalent should show the destination URL, so the spec should pin the exact sentence.
- **I2. Stale `CANON GAP` comments.**
  - `SyncSettings.svelte:2-7`, `SyncStatus.svelte:2-8` and `RemoteCatalog.svelte:3-8` say the UI bible is absent. `docs/canon/ui-design-bible.md` exists, with §6.6 header, §6.8 form and the Settings page at line 302.
  - They will mislead the next implementer and the `ui-designer` audit. Replace them with citations to the actual sections as the files are touched.
- **I3. Strings.**
  - The `src/lib/strings.ts` catalog (145 lines, `LibraryStrings`, `en` and `it`) is the pattern for new strings. It is typed by interface.
  - All sync UI copy is hard-coded English in the `.svelte` files and in `settings.ts` (`MESSAGES`) and `foreground-status.ts`.
  - The new strings must go into `LibraryStrings`, per the spec. Do not extend the hard-coded English. The legacy strings are out of scope.
  - Note the contradiction: the same page will mix catalog strings with inline ones until the legacy copy migrates.
- **I4. The raw ISO timestamp is shown to the user.**
  - `formatLastSuccess` returns "...on 2026-01-02T03:04:05Z. journal synchronized; book files and reading state not verified." That sentence is an existing test contract.
  - The new "Last synchronized" row needs a localized date. Use `Intl.DateTimeFormat`, plus `timeAgo` if relative.
  - Do not reuse `formatLastSuccess`.
- **I5. The counts "N books, M not on this device" have no existing source.**
  - `shelfEntries` (`App.svelte:131`) has an `origin` field (`'local'` or other). `books` (line 133) is the local count only.
  - Derive N = `shelfEntries.length` and M = the entries whose origin is not `'local'`. Make it a pure, tested function. `strings.books(count)` already handles plural.
  - Decide whether cloud-only journal books count in N. The spec says "N books" and should say so.
- **I6. `SyncStatus` is reused in two places.**
  - `App.svelte:1847` (library) and `App.svelte:1986-2000` (the reader's `panel === 'sync'`), with the same long prop list copied twice.
  - Moving the library-side usage into a "small panel" is fine, but the reader instance must keep working. `e2e/foreground-sync.spec.ts` and `materialization-*.spec.ts` exercise it.
  - Do not remove `Synchronize now` from the reader panel by accident.
- **I7. Duplicate scope logic.** `SyncSettings` receives `foregroundReason` and also reads its own `syncSettings.read()` (`refresh()`, line 197), separately from `App.refreshForegroundSettings` (line 671). The page and the row need one snapshot source, `App.syncSnapshot`. Pass it down as a prop. A second reader will produce stale disagreement after `onchanged`.
- **I8. `RemoteCatalog` placement.**
  - It is mounted permanently, hidden (`hidden={!syncOpen}`), so it keeps its state and `catalog` flows to `App.shelvedCatalog` for materialization.
  - If it moves under the cloud panel, the `hidden` div must stay mounted or `oncatalog` data and the review state are lost. Changing visibility is safe; unmounting is not.
  - Its `disabled` expression (line 1859) must be kept verbatim.

### Suggestion

- **S1.** The e2e preview test (`sync-settings.spec.ts:402`) asserts the old preview copy. It needs updating, with the new sentence "Synchronization is available in the minima app, not in this preview."
- **S2.** `Icon.svelte` already has `'settings'`. Check that the drawn path is the six-tooth line icon the bible wants.
- **S3.** The `aria-label="Synchronization"` button is asserted in about 40 e2e locations. The new header keeps it, so the new gear needs `aria-label="Settings"`. Do not rename the cloud button.
- **S4.** `settings.ts` has a name collision with `src/lib/settings.ts` (device-local settings IPC). Name the new module distinctly.

## What was done well

- The lifecycle gate, `onbeforechange` → native op → `onchanged` (`App.svelte:833-874`), is careful and well-tested (`e2e` lines 841-1070). The transition flag, the settings generation and the unconditional re-read make a half-revoked setup impossible to show.
- Credentials never enter component state: cleared before the await, and tested ("leaves no credential in the DOM or storage", e2e 452).
- `provider-session.ts` decodes every native reply, with bounded strings and a closed error-code set, so no provider text reaches the UI. `messageFor` falls back to a generic sentence for an unknown code.

## Verdict: APPROVE WITH NOTES for starting implementation, once C1-C3 are written into the spec.

## Spec Inputs

**Components and files that will be affected**
- `src/App.svelte` (2021 lines, the biggest risk): gear button; `settingsView` state; `escapeInner`, `backNeeded`, `goBack`, `key()`; the cloud panel mount; the counts derivation; focus restore.
- `src/SyncSettings.svelte`: split into setup sub-page, page row and lifecycle logic. Remove the window Escape handler, the panel chrome and the `open`/`toggle` API.
- `src/SyncStatus.svelte`: keep; reused by the library panel and the reader panel.
- `src/RemoteCatalog.svelte`: keep mounted; only its parent moves.
- `src/lib/strings.ts` and `strings.test.ts`: new English and Italian entries.
- `src/lib/sync/sync-line.ts`: a possible home for a date formatter.
- `Icon.svelte`: verify the `settings` glyph.
- New: a Settings page component, a sub-page shell, a pure `sync-section` summary module (row label, last-synchronized text, counts).
- e2e: `sync-settings.spec.ts` (1169 lines, about 40 locators), `library-grid.spec.ts` (Disconnect at 2027 and 2216), `materialization-reviews.spec.ts:242`, `materialization-lifecycle.spec.ts:755`, `foreground-sync.spec.ts`.
- No native or IPC change. A new command would touch the long list in CLAUDE.md, so avoid one.

**Patterns to follow**
- Lifecycle gate: `onbeforechange` / `onchanged`, with `App.svelte` owning the foreground session.
- Pure derivation modules with colocated vitest, like `sync-line.ts`.
- `ConfirmDialog` / `dialog[open]` for the Disconnect confirmation (the `goBack` dialog branch already handles it).
- Escape consumed by the innermost layer (`defaultPrevented`, `stopPropagation`; see `onConfirmationKeydown`, `App.svelte:1400`).
- Catalog strings in `strings.ts`, with Italian reviewed.
- Credential cleared before `await`.

**Anti-patterns to avoid**
- Window-level key listeners inside child components.
- A second `syncSettings.read()` owner.
- Duplicating the long `SyncStatus` prop list a third time (the reader and library copies already exist).
- Hard-coded copy in new components.
- Showing the raw `'/'` destination or an ISO timestamp.
- Calling unverified, inactive or failed rows "Connected".
- Stale `CANON GAP` comments.
- Unmounting `RemoteCatalog`.

**Integration constraints**
- `SyncSettingsSnapshot`: `provider`, `consent`, `lastSuccess` (scoped by Rust), `secureStorage`, `admissionWatermark`.
- `ProviderRecord`: `kind`, `destination`, `verification`, `active`, `appKey`, `credentialPresent`.
- Commands: `read_sync_settings`, `connect_sync_provider` (the consent travels with the connect, `DISCLOSURE_VERSION` 4, five ordered categories), `reauthorize_sync_provider`, `disconnect_sync_provider(kind)`, `cancel_sync_connect`.
- Disconnect retains an inactive row; a replacement grant clears `journal_completed_at`.
- `syncDisabledReason` gates `Synchronize now`.
- `syncTransition` must keep gating the foreground action and `RemoteCatalog.disabled`.
- Preview: `status()` returns `unavailable`, and no `invoke` is allowed there.
- The disclosure list must stay visible before Connect, and the switch confirmation must show the new destination.
- Out of scope: the `connect_dropbox` ordering fix.

**Tech debt that blocks or complicates**
- Blocking: C1 (the layer and key model) and C2 (the fused component).
- Complicating: I3 (hard-coded strings) and I7 (a second snapshot reader).
- Cheap but real: the stale canon comments and the duplicated `SyncStatus` props.

**Test coverage baseline**
- Unit (vitest): `provider-session.test.ts` (642 lines), `settings.test.ts` (177), `foreground-status.test.ts` (803), `sync-line.test.ts` (77), `strings.test.ts`. No Svelte component unit tests exist for `SyncSettings`, `SyncStatus` or `RemoteCatalog`; the only component tests are `BookCover`, `Icon` and `ReaderNotices`.
- e2e (Chromium + WebKit with a mocked `__TAURI_INTERNALS__`): `sync-settings.spec.ts` covers preview, invalid input, sanitized rejection, connect and cancel, retained rows, switch, consent, disclosure v4, foreground ownership, lifecycle transitions and accessibility.
- Gaps for the new feature (none is covered today):
  - a Disconnect confirmation (confirm and cancel, focus return);
  - the last-synchronized row, including its scope filtering;
  - the N / M counts;
  - a back stack of sub-page → Settings → library, by Escape, Android Back and the Back arrow;
  - the gear in preview;
  - the cloud panel without the setup form;
  - Italian strings (`strings.test.ts` pattern).
- Native flows are not covered by e2e at all, and no live provider or device run has been done; do not claim verification.

**Memory proposal for the caller to persist (evolving-agent REFLECT):** in minima, UI "CANON GAP" comments in sync Svelte files are stale because the bible now exists, so do not treat them as evidence of an absent canon. Panel Escape and Back logic lives in three places in `App.svelte` plus the child component. Check all of them when reviewing any new UI layer.
