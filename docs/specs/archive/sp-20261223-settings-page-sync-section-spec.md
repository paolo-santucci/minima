> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Settings page, slice 1: Synchronization section (UX-017)

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_spec: null  # path to LP-spec if this SP derives from a long-plan phase
milestone: null    # milestone number from LP-plan, if applicable
```

**Date**: 2026-12-23
**Authors**: sp-pm · sp-architect · sp-qa
**Approved by**: <name, YYYY-MM-DD> · <name, YYYY-MM-DD>
**Status**: archived
**Archived-date**: 2026-12-23
**Plan ref**: `${docs-root}/plans/sp-20261223-settings-page-sync-section-plan.md`

---

## 1. Context & Problem

<!-- OWNER: sp-pm. No other agent modifies this section.
     Why does this work exist? What user or system problem does it solve?
     Be specific: who is affected, how often, what breaks or is missing.
     If parent_spec is set, ground this section in the parent's §1 and the
     relevant milestone's FRs — do not reinvent context. -->

**Who and how often.** Every minima reader who connects, checks or changes a sync provider (Dropbox or WebDAV). This is a rare, deliberate task (setup once, check occasionally, disconnect almost never), but today it is the only place a reader can configure anything, and it sits in the wrong surface.

**What is missing or wrong today** (assessment: `docs/specs/sp-20261223-settings-page-sync-section-assessment/consolidated-inputs.md`):

- Provider setup, status and disconnect live in one `525-line `SyncSettings` panel opened from the header cloud icon. The parent delta spec (UX-017, bible §6.6 and §6.8, owner decisions of 2026-12-18) moves provider setup into a full-screen Settings page opened by a gear in the library header, and keeps the cloud icon for the state and a small status panel. None of that is built: there is no gear, no Settings page and no setup sub-page.
- Disconnect runs on one tap with no confirmation; only the provider switch confirms. Owner decision 2026-12-23: Disconnect gets a ConfirmDialog (none exists today).
- Back handling is spread over four mechanisms (the panel's own window keydown, the App key handler, the `escapeInner`/`backNeeded` booleans and `goBack()` closing the first open dialog in DOM order). A Settings page with a sub-page and a ConfirmDialog above it cannot be handled correctly by that.
- Reauthorize exists and must stay reachable. The "Last synchronized" value is available as `snapshot.lastSuccess.completedAt` (non-null only for an active, verified row with current consent); no new IPC is needed.

**In scope (this slice, UX-017 slice 1).**
1. A gear button in the library header, library only.
2. A full-screen Settings page (back action, title, device-local sentence) showing only the Synchronization section: provider row, "Last synchronized" row, Disconnect.
3. A setup sub-page carrying today's form unchanged in behaviour (provider choice, app key, disclosure list, Connect, switch provider or destination, Reauthorize).
4. The header cloud icon keeps its state and opens a smaller panel (full status, Synchronize now, Materialization lines, Synchronized books review list) with no setup form.
5. A confirmation dialog for Disconnect.
6. A single back/layer model: sub-page, then Settings, then library, with ConfirmDialog above any of them; Escape, back arrow and Android Back behave the same; focus returns to the opener at each level.
7. Browser preview: gear and page shown; the section says "Synchronization is available in the minima app, not in this preview."
8. New strings in the English and Italian catalogs.

**Out of scope (non-goals of this slice).** The Obsidian, Book map and Quote export sections and their settings; the Removed books row; export of any kind; the book-actions sheet; any new native command, IPC contract, schema change or consent-version change; changes to sync behaviour, to the sync disclosure or to how a run is performed; the `connect_dropbox` browser-ordering fix (separate PR); showing the Italian UI (the app keeps showing English, `UI_LANGUAGE='en'`); automatic or timed sync; showing Settings in the reader.

**Vision alignment.** Verdict against `docs/canon/product-vision.md`: aligned. The gear lives only in the library chrome, so the reading view is untouched (NS, P1, D2). The cloud-icon status stays reachable and polite (P5). Disconnect confirmation protects the reader from an accidental loss of sync setup (D1, P3). The page holds sync only and adds no option that changes reading, so NG3 and B1 are not strained; the later sections (Obsidian and others) are separate slices. B3 (own storage) is served by keeping setup clear. No conflict found.

**Governing sources.** Parent delta spec `docs/specs/sp-20261218-library-export-settings-spec.md` §5 (UX-017); `docs/canon/ui-design-bible.md` §5, §6.6, §6.7, §6.8, §8, §9.3, §10, §11; approved mockups settings-paper, settings-night, settings-eink (the sync part only); AGENTS.md UX rules (bible, UX wiki index and pages, mockups, ui-designer audit are mandatory).

---

## 2. Functional Requirements

<!-- OWNER: sp-pm. No other agent modifies this section.
     Each requirement: one sentence, uniquely identified, testable (pass/fail).
     Priority column is the single authority — do not use RFC 2119 verbs
     (SHALL/SHOULD/MAY) in the requirement text. -->

All rows trace to UX-017 unless another source is named.

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | The library header shows a Settings icon button (six-tooth gear line icon, 24 px) with accessible name `Settings`, placed after the sync and import buttons. | Must |
| FR-02 | The Settings button is not rendered in the reader or in any layer other than the library. | Must |
| FR-03 | Activating the Settings button opens a full-screen Settings page. | Must |
| FR-04 | The Settings page shows a back action, the title `Settings` and the sentence `These settings stay on this device.` | Must |
| FR-05 | The Settings page shows only the Synchronization section; the Obsidian, Book map and Quote export sections and the Removed books row are not rendered. | Must |
| FR-06 | The Synchronization section shows a provider row whose text names the provider and its state, using `Connected` only for a verified, active provider with current consent. | Must |
| FR-07 | For a connected Dropbox provider the row reads `Dropbox` with the detail `Connected · its own folder in Dropbox (Apps)`, and for a connected WebDAV provider it shows the equivalent text for the WebDAV destination. | Must |
| FR-08 | With no provider the provider row reads `Not connected`. | Must |
| FR-09 | For a configured but unverified, failed, inactive or consent-outdated provider the row shows a state text that does not contain the word `Connected`. | Must |
| FR-10 | The provider row ends with a chevron and opens the setup sub-page when activated. | Must |
| FR-11 | The Synchronization rows are not rendered until the sync settings snapshot has been read. | Must |
| FR-12 | The `Last synchronized` row shows the time of the last successful run taken from `lastSuccess.completedAt`, formatted for the reader (never ISO). | Must |
| FR-13 | The `Last synchronized` row also shows the book counts as `N books, M not on this device` with correct singular and plural forms, including zero. | Must |
| FR-14 | When there is no last success the row reads `Not yet synchronized`. | Must |
| FR-15 | A foreground run outcome that carries a newer `lastSuccess` updates the `Last synchronized` row without reopening the page. | Should |
| FR-16 | The Settings page shows a Disconnect button in the danger colour (bold black in E-ink) whenever the provider is active (connected, needs authorization, needs approval); it is absent for none, failed and retained inactive rows (OQ-16, owner 2026-12-23). | Must |
| FR-17 | Activating Disconnect opens a ConfirmDialog that names the consequence, with a confirming `Disconnect` button in the danger colour and a `Cancel` button that has focus first. | Must |
| FR-18 | Confirming the dialog disconnects the provider through `disconnect_sync_provider` and the Settings page then shows `Not connected`. | Must |
| FR-19 | Cancelling the dialog, pressing Escape in it, or activating Back in it leaves the provider connected and closes only the dialog. | Must |
| FR-20 | The setup sub-page contains today's setup form: provider choice, app key, the disclosure list, Connect, and switch provider or destination. | Must |
| FR-21 | The setup sub-page keeps the five-category disclosure list visible before Connect and the switch confirmation naming the new destination. | Must |
| FR-22 | Reauthorize is reachable on the setup sub-page. | Must |
| FR-23 | The setup actions Connect, switch, Reauthorize and Disconnect keep their change lifecycle (credential cleared before the await, `onbeforechange` and `onchanged` around the change) wherever they are triggered from. | Must |
| FR-24 | The header cloud icon keeps its accessible name `Synchronization`, `aria-expanded`, state mark and the polite `sync-line` live region. | Must |
| FR-25 | Activating the cloud icon opens a small panel with the full status, Synchronize now, the Materialization lines and the Synchronized books review list. | Must |
| FR-26 | The cloud panel contains no provider setup form. | Must |
| FR-27 | The Synchronized books review list stays mounted and keeps its disabled state during a sync transition, now inside the cloud panel. | Must |
| FR-28 | Synchronize now stays disabled while a sync transition is running. | Must |
| FR-29 | In the browser preview the gear and the Settings page are shown, no native command is invoked, and the Synchronization section reads `Synchronization is available in the minima app, not in this preview.` | Must |
| FR-30 | The Back arrow in the setup sub-page returns to the Settings page and focus goes to the provider row. | Must |
| FR-31 | The Back arrow in the Settings page returns to the library and focus goes to the Settings button. | Must |
| FR-32 | Escape closes exactly the topmost layer (ConfirmDialog, then sub-page, then Settings page, then nothing further) and restores focus as in FR-30 and FR-31. | Must |
| FR-33 | The Android Back action closes exactly the topmost layer in the same order as Escape. | Must |
| FR-34 | Closing a ConfirmDialog returns focus to the Disconnect button. | Must |
| FR-35 | The Settings page and sub-page are drawn with chrome tokens in Paper, Night and E-ink following the approved settings mockups (sync part), with every control at least 48 px. | Must |
| FR-36 | All new user-facing strings come from a `SettingsStrings` group in the English and Italian catalogs, with parity and plain-text tests passing. | Must |
| FR-37 | The Italian strings are reviewed by the en-it-software-translator before merge. | Should |
| FR-38 | The pull request names the bible sections, UX wiki pages and mockups followed and records a passed ui-designer audit. | Must |
| FR-39 | The stale `CANON GAP` comments in the sync UI files are removed. | Could |

Priority key — **Must**: blocks acceptance. **Should**: included if it does not jeopardise the deadline. **Could**: deferred unless trivial.

---

## 3. Non-Functional Requirements

<!-- OWNER: sp-pm. No other agent modifies this section.
     Omit rows that do not apply — do not fill placeholder rows. -->

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Performance | Opening the Settings page or the setup sub-page needs no native or network call. | 0 invoke calls on open, measured in e2e |
| NFR-02 | Performance | The page and the sub-page appear after activation without a perceptible wait. | < 100 ms p95 from activation to rendered title in Chromium e2e |
| NFR-03 | Accessibility | Every interactive element on the new surfaces meets the minimum target. | >= 48 x 48 CSS px (target.min), 0 violations at 390 px width |
| NFR-04 | Accessibility | Text and focus contrast on the new surfaces in Paper, Night and E-ink. | text >= 4.5:1; focus ring and edges >= 3:1; 0 axe violations |
| NFR-05 | Accessibility | Focus is restored on every close path (back arrow, Escape, Android Back, dialog close). | 100% of the 5 close paths land on the named opener |
| NFR-06 | Accessibility | The layer model never leaves a stray open layer. | 0 open dialogs remain after the full back sequence from the deepest state |
| NFR-07 | Localization | Italian strings fit the smallest supported phone. | 0 clipped or overlapping labels at 390 px width at 200% root text size |
| NFR-08 | Maintainability | No new native command or IPC change. | 0 new commands; command-count asserts unchanged |
| NFR-09 | Maintainability | The existing sync-settings behaviour is preserved by the move. | 0 failing tests among the existing sync e2e specs (sync-settings 22 and the 8 other specs) after locator updates; 0 deleted or skipped tests |
| NFR-10 | Maintainability | New pure modules (provider-row text, last-synchronized label and counts, back stack) are covered by colocated unit tests. | 100% of the 6 provider states, the null, no-consent and plural cases, and every stack transition covered |
| NFR-11 | Maintainability | No handwritten file grows beyond the repository limit and the fused panel is split. | <= 500 aggregate cyclomatic complexity per file; `SyncSettings.svelte` <= 300 lines [ASSUMED] |
| NFR-12 | Maintainability | Sync snapshot state keeps one owner. | 1 `syncSettings.read()` owner; 0 new duplicated `SyncStatus` prop lists |
| NFR-13 | Privacy | The new surfaces expose no credential or token. | 0 occurrences of a token or password in DOM, logs or notices in e2e |
| NFR-14 | Reliability | Gating prevents a wrong "Not connected" flash before the snapshot is read. | 0 frames showing the provider row before `syncSnapshotReady` |

---

## 4. Architecture Overview

<!-- OWNER: sp-architect. Do not modify sections 1, 2, 3, 7, 8. -->

The UI canon exists (`docs/canon/ui-design-bible.md`), so no canon-absent notice applies. Component names below are the bible's: the library **header** and its **Icon buttons** (§5.1, §6.6), **Rows** (§5.1), **Text button** and **Filled button** (§5.1), the **Dialog** notice (§6.7, implemented by `ConfirmDialog`), the **Settings** page (§6.8) and the **Folder screen** pattern it copies (§6.6). The bible has no state-ID vocabulary (no `Component/state` IDs), so states are named by bible section and token (`chrome.danger`, `chrome.focus`, `chrome.disabled`, `target.min`, `radius.control`).

### 4.1 Components involved

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| `src/App.svelte` | Existing, edited | Composition root, as today. Adds the Settings **Icon button** (`Icon name="settings"`, accessible name from `settingsStrings.settings`) as the third header button after `Synchronization` and `Import EPUB`, inside the `{#if !current}` library branch only (FR-01, FR-02). Owns exactly two new booleans: `settingsOpen` and `syncPanelOpen` (the latter replaces `syncOpen`, which was mirrored out of `SyncSettings` through `onopenchange`). Stays the **single owner** of the sync snapshot (`syncSnapshot`, `syncSnapshotReady`, `refreshForegroundSettings`) and of the lifecycle hooks `beginSyncSettingsChange` / `endSyncSettingsChange`, unchanged (FR-23, NFR-12). Routes Android Back and library Escape through `topLibraryLayer` (§5.1) instead of the DOM-order `dialog[open]` query. Renders the full status once, as a `syncStatus` snippet used by both the cloud panel and the reader's sync panel, which removes the duplicated `SyncStatus` prop list (NFR-12). Restores focus to the gear and to the cloud trigger. |
| `src/SettingsPage.svelte` | **New** | The **Settings** page of bible §6.8, built on the **Folder screen** pattern of §6.6 (`SeriesFolder`): one full-screen modal `<dialog class="settings-page">`, opened on mount with `showModal()` and removed by its owner in `onclose`. Holds two levels in local state, `page` and `sync-setup` (one dialog, never two nested pages), and the Disconnect confirmation flag. Level `page`: Back **Icon button**, title `Settings` (page serif 24 px, semibold), muted subtitle, rule, section label `Synchronization`, then the provider **Row** with a trailing chevron, the `Last synchronized` **Row**, and the Disconnect button in `chrome.danger`; in the preview, the preview sentence instead of the rows (FR-03 to FR-19, FR-29). Level `sync-setup`: Back **Icon button**, title `Synchronization` (OQ-07) and `<SyncSettings>`. Owns the Disconnect lifecycle (the explicit `try/finally` around `onbeforechange`, `syncSettings.disconnect` and `onchanged`) and the `ConfirmDialog` over it. Listens for Escape on the document (the `SeriesFolder` pattern) and exports `back()` for Android Back. Renders the app's `notices` snippet inside the dialog, because the modal makes the rest inert. |
| `src/SyncSettings.svelte` | Existing, reduced | Becomes the content of the setup sub-page only: provider choice, Dropbox app key or WebDAV fields, the disclosure list, Connect, Reauthorize, `Switch provider or destination` with its inline switch confirmation, and Cancel while busy (FR-20 to FR-23). **Removed:** `open`, `toggle()`, `trigger`, `onopenchange`, the `<svelte:window onkeydown>` listener, the `Close` button, its own `syncSettings.read()` and local `snapshot` (I2, I7), `describeSnapshot` (replaced by `providerRow`), the preview paragraphs (the page shows the preview sentence and the sub-page is never mounted in the preview), the Disconnect button and `disconnect()` (Disconnect moves to the Settings page, behind the Dialog), and the stale `CANON GAP` comment (FR-39). **Added:** a `snapshot` prop and an exported `escapeInner()` that declines a pending switch. The four flows keep their code at the call site: credential cleared before the first `await`, `onbeforechange` before and `onchanged` in `finally`. The `section aria-label="Synchronization settings"` element stays, so most e2e locators survive the move. |
| `src/lib/sync/settings.ts` | Existing, extended | Receives the two pure setup builders now inside `SyncSettings`: `buildSetup(form)` and `consented(setup)`, with `DROPBOX_ROOT` and `CATEGORY_LABELS`. Moving them keeps `SyncSettings.svelte` under its size bound (NFR-11) and makes the consent tuple unit-testable; the call order around them does not move. |
| `src/lib/back-stack.ts` | **New**, pure | Which layer Back or Escape closes, in one tested order: `topLibraryLayer(open)` for the library and `settingsBack(layers)` inside Settings (FR-30 to FR-34, NFR-05, NFR-06, NFR-10). It decides only; each caller performs the close and the focus move at its own call site. Lives next to `back-button.ts`, which stays unchanged. |
| `src/lib/sync/sync-section.ts` | **New**, pure | The three derived values of the Synchronization section: `providerRow(snapshot, strings)` (title, detail and a state id for every provider state, FR-06 to FR-09), `lastSynchronized(success, counts, now, strings, locale)` (FR-12 to FR-14) and `shelfCounts(entries)` (FR-13), plus `webdavDestinationLabel(destination)`. No Svelte, Tauri or IPC import; colocated Vitest (NFR-10). Named distinctly from `src/lib/settings.ts` and `src/lib/sync/settings.ts` (S4). |
| `src/lib/strings.ts` (+ `strings.test.ts`) | Existing, extended | A new `SettingsStrings` interface, `SETTINGS_CATALOG: Record<UiLanguage, SettingsStrings>` and `settingsStrings = SETTINGS_CATALOG[UI_LANGUAGE]`, beside the unchanged `LibraryStrings` (FR-36). The parity and plain-text tests gain the new group. `UI_LANGUAGE` stays `'en'`. |
| `src/ConfirmDialog.svelte` | Existing, unchanged | The **Dialog** of bible §6.7 for Disconnect: modal and titled, `Cancel` focused first, the confirming button in `chrome.danger` (`.confirm-destructive`), Escape stopped at the dialog, `onclose={oncancel}`. |
| `src/SyncStatus.svelte` | Existing, comment only | The full status (state, outcomes, Materialization lines, `Synchronize now`), rendered by the `syncStatus` snippet in the cloud panel and in the reader panel. Only its stale `CANON GAP` comment changes (FR-39). |
| `src/RemoteCatalog.svelte` | Existing, comment only | The `Synchronized books` review list. It stays permanently mounted: its `<div hidden={!syncPanelOpen}>` wrapper moves inside the cloud panel container, and its `disabled` expression is kept verbatim (FR-27, finding 11). Stale `CANON GAP` comment removed. |
| `src/Icon.svelte` (+ `Icon.test.ts`) | Existing, edited | Adds `forward`, the trailing chevron of a **Row** that opens a sub-page: the `back` chevron mirrored, 24 px, 1.5 px stroke (E-ink 1.9 px), `currentColor`. The `settings` gear already exists (six-tooth, owner-approved). |
| `src/style.css` | Existing, edited | `.settings-page` joins the existing `.series-folder` page rules by selector list (no copied block, finding S2); new `.settings-section-label`, `.settings-row` (48 px minimum, `radius.control`, `chrome.pressed`, inset `chrome.focus`), `.settings-danger` (text in `--page-danger`, weight 600, so E-ink is bold black because `chrome.danger` is `#000000` there) and `.sync-panel` (the cloud panel container). |
| `e2e/support/sync-ui.ts` | **New**, test support | Shared page helpers `openSettings(page)`, `openSyncSetup(page)`, `openSyncPanel(page)`, `closeSettings(page)` and `confirmDisconnect(page)`. Extracted **first**, while they still drive the old panel, so the UI move is a change of helper bodies plus behaviour tests, not a mechanical edit across nine specs (finding 10, NFR-09). |
| `docs/canon/ui-design-bible.md` | Existing, edited in the same PR | §6.6 (cloud panel holds status only), §6.8 (Settings slice 1, setup sub-page, Disconnect behind a Dialog, Dropbox wording) and §10 (the new English and Italian strings), so the bible keeps describing the shipped design (AGENTS: update the design document in the same commit). |
| `src/lib/back-button.ts`, `src/SeriesFolder.svelte`, `src/Sheet.svelte`, `src/ViewSheet.svelte`, `src-tauri/` | Existing, unchanged | Reference patterns only. No native command, capability, permission or schema file changes (NFR-08). |

### 4.2 Component interactions

Opening Settings, entering the setup sub-page and going back one level at a time (Escape shown; the Back arrow and Android Back reach the same decision through `settingsBack` and `topLibraryLayer`):

```mermaid
sequenceDiagram
    actor R as Reader
    participant App as App.svelte
    participant BS as lib/back-stack.ts
    participant SP as SettingsPage.svelte
    participant SS as SyncSettings.svelte
    R->>App: activate Settings gear
    App->>App: syncPanelOpen = false, settingsOpen = true
    App->>SP: mount with snapshot, ready, lastSuccess, counts, now, transition
    SP->>SP: showModal, focus Back
    Note over App,SP: no invoke on open when ready is true
    R->>SP: activate provider row
    SP->>SP: level = sync-setup, tick, focus sub-page Back
    SP->>SS: mount with snapshot and lifecycle hooks
    R->>SP: Escape on the document
    SP->>BS: settingsBack(level sync-setup, confirming false, transition false)
    BS-->>SP: sync-setup
    SP->>SS: escapeInner()
    alt a switch confirmation is pending
        SS-->>SP: true, switch declined, sub-page stays
    else nothing pending
        SS-->>SP: false
        SP->>SP: preventDefault, level = page, tick, focus provider row
    end
    R->>SP: Escape again
    SP->>BS: settingsBack(level page, confirming false, transition false)
    BS-->>SP: leave
    SP->>SP: native cancel closes the dialog
    SP->>App: onclose
    App->>App: settingsOpen = false, tick, focus Settings gear
```

Disconnect behind a confirmation, with the lifecycle order kept at the call site:

```mermaid
sequenceDiagram
    actor R as Reader
    participant SP as SettingsPage.svelte
    participant CD as ConfirmDialog.svelte
    participant App as App.svelte
    participant PS as provider-session.ts
    participant N as Native disconnect_sync_provider
    R->>SP: activate Disconnect
    SP->>CD: mount, confirming = true
    CD->>CD: showModal, focus Cancel
    alt Cancel, Escape or Android Back
        CD->>SP: oncancel via native close
        SP->>SP: confirming = false, tick, focus Disconnect
    else confirm Disconnect
        R->>CD: activate Disconnect
        CD->>SP: onconfirm
        SP->>SP: confirming = false, disconnecting = true, failure cleared
        SP->>App: await onbeforechange
        App->>App: syncTransition = true, dispose run owner, settle lifecycle
        SP->>PS: syncSettings.disconnect(kind)
        PS->>N: invoke disconnect_sync_provider
        N-->>PS: snapshot or SyncError
        PS-->>SP: ok or error result
        alt error
            SP->>SP: failure = messageFor(code)
        end
        SP->>App: finally await onchanged
        App->>PS: syncSettings.read()
        PS-->>App: snapshot
        App->>App: syncSnapshot updated, syncTransition = false
        App-->>SP: new snapshot prop
        SP->>SP: disconnecting = false, tick, focus Disconnect or provider row
    end
```

### 4.3 Data flow

**Snapshot (one owner).** `App.refreshForegroundSettings` remains the only caller of `syncSettings.read()` outside the lifecycle commands. It runs at startup (native only) and at the end of every lifecycle change through `endSyncSettingsChange`. `App` passes the result down: `snapshot={syncSnapshot}` and `ready={syncSnapshotReady}` to `SettingsPage`, which passes `snapshot` on to `SyncSettings`. Neither child reads the snapshot itself. One exception keeps an unreadable state recoverable: when Settings opens in the native runtime while `syncSnapshotReady` is false (the last read failed), `App` calls `refreshForegroundSettings()` once. With a ready snapshot, opening Settings or the sub-page makes no call (NFR-01).

**Provider row.** `providerRow(snapshot, settingsStrings)` maps the snapshot to `{ state, title, detail }` by the table in §5.1. Only a verified, active row with a credential and a consent for its destination is `connected` (FR-06, FR-09). The Dropbox destination `/` is never rendered; a WebDAV destination is shown as `host/path` by `webdavDestinationLabel` (FR-07, OQ-02).

**Last synchronized.** `App.currentSuccess` (already scoped to the current configuration through `currentJournalSuccess`, and already overridden by a newer foreground outcome) goes in as `lastSuccess`. `shelfCounts(shelfEntries)` gives `books = shelfEntries.length` (every card on the shelf, local and cloud) and `notOnDevice` = entries with `origin === 'journal'`. `App.now` (ticked every minute) is the clock. `lastSynchronized(...)` returns `Not yet synchronized`, or `Today at 14:12 · 9 books, 2 not on this device`. Because all inputs are App state, a run that finishes while the page is open updates the row without reopening (FR-15).

**Lifecycle.** Connect, Reauthorize and Switch run in `SyncSettings` and Disconnect runs in `SettingsPage`. Each does the same thing at its own call site: guard, credential cleared (where one exists), `await onbeforechange()`, one or two `syncSettings.*` calls, and `finally { await onchanged() }`. `onbeforechange` is `App.beginSyncSettingsChange` (it sets `syncTransition`, disposes the run owner and settles the lifecycle). `onchanged` is `App.endSyncSettingsChange` (it re-reads and clears `syncTransition`). `App` passes `transition={syncTransition}` back down, and while it is true the Settings layers hold against Back and Escape (§4.4).

**Cloud panel.** The header cloud button toggles `syncPanelOpen` directly in `App`. When it is open, `App` renders a `<div class="sync-panel">` under the header line containing the `syncStatus` snippet (shown when `!isTauri() || syncSnapshotReady`, as today). The permanently mounted `RemoteCatalog` wrapper sits in the same container position with `hidden={!syncPanelOpen}`, so its state and its `oncatalog` feed survive closing. `aria-expanded={syncPanelOpen}` on the cloud button now reflects this panel (FR-24, FR-25, I7).

**Preview.** `App` computes `const syncPreview = status().status === 'unavailable'` once and passes it as `preview`. With `preview` true, `SettingsPage` renders the section label and the sentence `Synchronization is available in the minima app, not in this preview.`, and nothing else in the section. It never mounts `SyncSettings`, renders no Disconnect and makes no call. The cloud panel shows `SyncStatus` in its disabled state, as today (FR-29).

### 4.4 Layer model (Back, Escape and focus)

One order, decided in `lib/back-stack.ts` and performed at the call site:

1. **Inside Settings** (only while `settingsOpen`), by `settingsBack({ level, confirming, transition })`:
   1. `close-confirmation`: the Disconnect Dialog is open. Escape is stopped at the Dialog and the native `close` ends in `oncancel`. Android Back reaches `SettingsPage.back()`, which sets `confirming = false` and so removes the Dialog. Removing a dialog fires no `close` event, so the page moves the focus itself. Focus goes to Disconnect (FR-19, FR-34).
   2. `hold`: `transition` is true. Escape and Back are consumed (`preventDefault`) and nothing closes. The sub-page's own `Cancel` is the way out of a waiting connect (EC-12, EC-29).
   3. `sync-setup`: first `SyncSettings.escapeInner()`, which declines a pending switch; otherwise `level = 'page'`, then `tick` and focus on the provider row (FR-30).
   4. `leave`: the native dialog closes and `App.closeSettings()` focuses the gear (FR-31).
2. **Library**, by `topLibraryLayer({ settings, clearConfirmation, viewSheet, inner, seriesFolder, syncPanel })`, topmost first: `settings` (step 1, then close), `clear-confirmation` (`pendingClear`), `view-sheet`, `inner` (book menu, lifecycle confirmation, resume review, via the existing `escapeInner()`), `series-folder`, and `sync-panel` (first `remoteCatalog.back()`, then close the panel and focus the cloud button).
3. **Who listens.**
   - Modal layers (Settings, `ConfirmDialog`, `Sheet`, `SeriesFolder`) own their Escape: the Dialog and Sheet stop it at the dialog, while the folder and Settings stop it on the document. So the window `key()` handler sees Escape only when no modal layer is open, and there it acts only on `inner` and `sync-panel`.
   - Android Back has one entry, `goBack()`. Its library branch is a `switch` over `topLibraryLayer(...)`, with each case calling the existing close function (`cancelClear`, `closeView`, `escapeInner`, `closeSeriesFolder`, `closeSyncPanel`) or `settingsPage.back() || closeSettings()`.
   - The reader branch of `goBack` is unchanged.
   - `backNeeded = !!current || topLibraryLayer(open) !== null`, so the Back listener is registered while Settings alone is open (C1).
4. **Mutual exclusion.**
   - Opening Settings closes the cloud panel first; the panel and the page never show together.
   - The gear is disabled while `busy || closingReader || resume !== null || lifecyclePlan !== null`, like `View`, so Settings never hides an open decision. It stays enabled during a foreground run and during `syncTransition` (OQ-10).
   - The Settings page is modal, so the header and the shelf are inert under it and no second layer can open from the library.

---

## 5. API / Contracts / Data Model

<!-- OWNER: sp-architect. -->

### 5.1 New or changed API endpoints

**No new or changed IPC endpoint** (NFR-08). The slice uses these existing native commands through `src/lib/sync/provider-session.ts`. Their request and response shapes, error codes and registration are unchanged, so the new-command checklist of CLAUDE.md does not apply and the Playwright mocks need no new command.

```
read_sync_settings          (App.refreshForegroundSettings only: at startup, after every lifecycle change,
                             and once when Settings opens over an unready snapshot)
Request:  {}
Response: SyncSettingsSnapshot = { secureStorage, provider: ProviderRecord | null, consent?, lastSuccess?, admissionWatermark? }
Errors:   SyncError { code } -> App sets syncSnapshotReady = false; the section shows strings.unreadable

disconnect_sync_provider    (SettingsPage, after the Dialog is confirmed)
Request:  { kind: ProviderKind }
Response: SyncSettingsSnapshot (the row is retained, inactive and unverified)
Errors:   SyncError { code } -> inline role="alert" line under Disconnect with messageFor(code); onchanged still re-reads

connect_sync_provider, reauthorize_sync_provider, cancel_sync_connect   (SyncSettings, unchanged)
```

The contracts below are the frontend ones this slice adds or changes. They are TypeScript module and component contracts. The exact names may be refined in the plan, but the shapes and semantics are binding.

**`src/lib/back-stack.ts` (new, pure)**

```ts
/** A library layer that Back or Escape closes (bible §2, §9.3). */
export type LibraryLayer =
  | 'settings' | 'clear-confirmation' | 'view-sheet' | 'inner' | 'series-folder' | 'sync-panel';

/** What is open over the library right now; every field is read from App state, never from the DOM. */
export interface OpenLibraryLayers {
  /** The Settings page at any level; its own levels are resolved by settingsBack. */
  readonly settings: boolean;
  /** The clear-highlights ConfirmDialog (pendingClear). */
  readonly clearConfirmation: boolean;
  readonly viewSheet: boolean;
  /** A book menu, a lifecycle confirmation or a resume review: what escapeInner() closes. */
  readonly inner: boolean;
  readonly seriesFolder: boolean;
  /** The cloud panel; its Synchronized books list closes first through RemoteCatalog.back(). */
  readonly syncPanel: boolean;
}

/** The one layer Back closes next, topmost first in the order above; null when the library has none. */
export function topLibraryLayer(open: OpenLibraryLayers): LibraryLayer | null;

export type SettingsLevel = 'page' | 'sync-setup';

export interface SettingsLayers {
  readonly level: SettingsLevel;
  /** The Disconnect Dialog is open. */
  readonly confirming: boolean;
  /** A settings lifecycle change is in flight (App.syncTransition). */
  readonly transition: boolean;
}

/**
 * What one Back or Escape does inside Settings:
 * 'close-confirmation' closes only the Dialog; 'hold' consumes the key and closes nothing;
 * 'sync-setup' lets the setup decline a pending switch, else returns to the page;
 * 'leave' closes the Settings page.
 */
export type SettingsBackStep = 'close-confirmation' | 'hold' | 'sync-setup' | 'leave';

/** Precedence: confirming, then transition, then level. Total: every input has exactly one step. */
export function settingsBack(layers: SettingsLayers): SettingsBackStep;
```

**`src/lib/sync/sync-section.ts` (new, pure)**

```ts
import type { SyncSettingsSnapshot } from './provider-session';
import type { JournalSuccessView } from './foreground-status';
import type { ShelfEntry } from '../shelf';
import type { SettingsStrings } from '../strings';

export type ProviderRowState =
  | 'none' | 'secure-storage-unavailable' | 'failed' | 'inactive'
  | 'needs-authorization' | 'needs-approval' | 'connected';

export interface ProviderRow {
  /** Machine-readable, rendered as data-provider-state for tests; never shown. */
  readonly state: ProviderRowState;
  /** First line: the provider name, or strings.notConnected. */
  readonly title: string;
  /** Muted second line; null when the row has one line. */
  readonly detail: string | null;
}

/** Total over every snapshot; never says Connected unless state is 'connected'. */
export function providerRow(snapshot: SyncSettingsSnapshot, strings: SettingsStrings): ProviderRow;

/** WebDAV destination for display: host and path without a trailing slash; the raw string if it does not parse. */
export function webdavDestinationLabel(destination: string): string;

export interface ShelfCounts { readonly books: number; readonly notOnDevice: number }

/** books = every shelf card; notOnDevice = cards with origin 'journal'. */
export function shelfCounts(entries: readonly ShelfEntry[]): ShelfCounts;

/**
 * The Last synchronized detail line. null or an unparseable completedAt gives strings.notYetSynchronized.
 * Same local calendar day as now: strings.syncedToday(time); otherwise a localized short date and time.
 * Counts follow the time, joined by ' · '. locale undefined means the device locale (tests pass a fixed one).
 */
export function lastSynchronized(
  success: JournalSuccessView | null, counts: ShelfCounts, now: Date,
  strings: SettingsStrings, locale: string | undefined,
): string;
```

Provider row mapping. The rows are evaluated top to bottom and the first match wins. The order matters: native writes `active = true` only together with `Verified`, and a disconnect leaves the row `Unverified` and inactive.

| # | Condition | state | title | detail |
|---|-----------|-------|-------|--------|
| 1 | `secureStorage === 'unavailable'` | `secure-storage-unavailable` | provider name, or `Not connected` | `secureStorageUnavailable` |
| 2 | `provider === null` | `none` | `Not connected` | null |
| 3 | `verification === 'failed'` | `failed` | provider name | `verificationFailed` |
| 4 | `!active` (unverified: disconnected, abandoned or interrupted setup) | `inactive` | `Not connected` | `inactiveDetail(name)` |
| 5 | `!credentialPresent` | `needs-authorization` | provider name | `needsAuthorization` |
| 6 | no `consent`, or `consent.destination !== provider.destination` | `needs-approval` | provider name | `needsApproval` |
| 7 | otherwise | `connected` | provider name | Dropbox: `connectedDropbox`; WebDAV: `connectedWebdav(webdavDestinationLabel(destination))` |

**`src/lib/strings.ts`: `SettingsStrings` (new group).** The proposed English is binding for tests. The Italian is a draft for en-it-software-translator review (FR-37); the reviewed wording replaces it before merge.

```ts
export interface SettingsStrings {
  settings: string;            // 'Settings' / 'Impostazioni' (bible §10)
  back: string;                // 'Back' / 'Indietro'
  deviceOnly: string;          // 'These settings stay on this device.' / 'Queste impostazioni restano su questo dispositivo.'
  synchronization: string;     // 'Synchronization' / 'Sincronizzazione' (section label and sub-page title)
  preview: string;             // 'Synchronization is available in the minima app, not in this preview.'
                               // / 'La sincronizzazione è disponibile nell’app minima, non in questa anteprima.'
  unreadable: string;          // 'The synchronization settings can’t be read right now.'
                               // / 'Le impostazioni di sincronizzazione non si possono leggere ora.'
  providerName(kind: ProviderKind): string;  // 'Dropbox' | 'WebDAV' in both languages
  notConnected: string;        // 'Not connected' / 'Non connesso'
  connectedDropbox: string;    // 'Connected · its own folder in Dropbox (Apps)' / 'Connesso · la sua cartella in Dropbox (App)'
  connectedWebdav(destination: string): string;  // 'Connected · <destination>' / 'Connesso · <destination>'
  verificationFailed: string;  // 'Verification failed · set it up again' / 'Verifica non riuscita · configuralo di nuovo'
  inactiveDetail(name: string): string;  // '<name> · connect again to synchronize' / '<name> · connettiti di nuovo per sincronizzare'
  needsAuthorization: string;  // 'Needs you to sign in again' / 'Serve un nuovo accesso'
  needsApproval: string;       // 'Needs your approval again' / 'Serve di nuovo la tua approvazione'
  secureStorageUnavailable: string; // 'Secure storage isn’t available on this device' / 'L’archivio sicuro non è disponibile su questo dispositivo'
  lastSynchronized: string;    // 'Last synchronized' / 'Ultima sincronizzazione'
  notYetSynchronized: string;  // 'Not yet synchronized' / 'Non ancora sincronizzato'
  syncedToday(time: string): string;     // 'Today at <time>' / 'Oggi alle <time>'
  /** '9 books, 2 not on this device'; '9 books' when notOnDevice is 0; ICU plurals through counter(). */
  shelfCounts(books: number, notOnDevice: number): string;  // it: '9 libri, 2 non su questo dispositivo'
  disconnect: string;          // 'Disconnect' / 'Disconnetti'
  disconnectTitle(name: string): string; // 'Disconnect <name>?' / 'Disconnettere <name>?'
  disconnectBody: string;      // 'This device stops synchronizing. Your books, highlights and notes stay on this device,
                               //  and nothing is deleted from the sync folder.'
                               // / 'Questo dispositivo smette di sincronizzare. Libri, evidenziazioni e note restano su
                               //  questo dispositivo e nulla viene eliminato dalla cartella di sincronizzazione.'
  cancel: string;              // 'Cancel' / 'Annulla'
}
export const SETTINGS_CATALOG: Record<UiLanguage, SettingsStrings>;
export const settingsStrings: SettingsStrings; // SETTINGS_CATALOG[UI_LANGUAGE]
```

The moved setup-form copy (labels, disclosure category labels, progress sentences, `messageFor` texts) stays hard-coded English in this slice; migrating it is a separate increment.

**`src/SettingsPage.svelte` (new component)**

```ts
interface SettingsPageProps {
  strings: SettingsStrings;
  /** Browser preview: the section shows strings.preview only; no row, no Disconnect, no SyncSettings, no call. */
  preview: boolean;
  /** App.syncSnapshotReady. False: no row is rendered (FR-11, NFR-14); with a known read failure, strings.unreadable. */
  ready: boolean;
  /** App.syncSnapshot, the single snapshot (NFR-12). */
  snapshot: SyncSettingsSnapshot | null;
  /** App.currentSuccess, already scoped to the current configuration. */
  lastSuccess: JournalSuccessView | null;
  counts: ShelfCounts;
  now: Date;
  /** App.syncTransition: Back and Escape hold while it is true. */
  transition: boolean;
  /** Passed through to SyncSettings, unchanged. */
  foregroundReason: StatusReason | null;
  onbeforechange: () => void | Promise<void>;
  onchanged: () => void | Promise<void>;
  /** The native dialog closed (Back arrow at page level, Escape, or App calling close); App removes the page and focuses the gear. */
  onclose: () => void;
  /** App's notices (errors, download toasts), which the modal would otherwise make inert. */
  notices: Snippet;
}
/** Android Back: performs one settingsBack step and returns true, or returns false when the step is 'leave'. */
export function back(): boolean;
```

Errors: a rejected `syncSettings.disconnect` result (`status: 'error'`) sets the inline failure line and still runs `onchanged`. An `'unavailable'` result cannot occur because the page never calls in the preview; it is treated as a no-op. An exception thrown by `onbeforechange` or `onchanged` propagates, as it does from the setup flows today. The `finally` still resets `disconnecting`, and the rejection reaches the existing `fail` path, not a swallow.

**`src/SyncSettings.svelte` (changed component contract)**

```ts
interface SyncSettingsProps {
  snapshot: SyncSettingsSnapshot | null;      // + new: replaces the component's own read
  foregroundReason: StatusReason | null;      //   unchanged
  onbeforechange: () => void | Promise<void>; //   unchanged
  onchanged: () => void | Promise<void>;      //   unchanged
  // - trigger, - onopenchange                    removed
}
// - export function toggle()                     removed
// + export function escapeInner(): boolean       declines a pending switch; true when it did
```

The form's provider selection follows the configured kind: it initializes from `snapshot.provider?.kind` on mount and follows a change of configured kind, which is the existing `refresh()` rule moved to an effect on the prop.

**`src/lib/sync/settings.ts` (extended)**

```ts
export const DROPBOX_ROOT = '/';
export const CATEGORY_LABELS: Record<DisclosureCategories[number], string>;
export interface SetupForm {
  provider: ProviderKind; appKey: string; folder: string;
  authMode: 'basic' | 'bearer'; username: string; password: string; token: string;
}
export type Setup = { ok: true; value: ConnectInput } | { ok: false; error: SyncError };
export function buildSetup(form: SetupForm): Setup;          // moved verbatim from SyncSettings
export function consented(setup: ConnectInput): ConnectInput; // moved verbatim: DISCLOSURE_VERSION, DISCLOSURE_CATEGORIES
```

### 5.2 Data model changes

No SQLite table, migration, journal format, consent version or IPC payload changes. The disclosure stays version 4 with its five ordered categories. Frontend contract changes (breaking for internal consumers only: `App.svelte` and the e2e specs):

```
Component: SyncSettings.svelte
- trigger: HTMLElement              (removed — breaking: App stops passing it)
- onopenchange: (open) => void      (removed — breaking: App owns syncPanelOpen)
- toggle(): Promise<void>           (removed — breaking: the header cloud now toggles App.syncPanelOpen)
- disconnect button and flow        (removed — moved to SettingsPage behind a Dialog)
- Close button, window Escape       (removed)
+ snapshot: SyncSettingsSnapshot | null   (added, required)
+ escapeInner(): boolean            (added)

App.svelte state
~ syncOpen -> syncPanelOpen         (modified: owned by App, no longer mirrored from a child)
+ settingsOpen: boolean             (added)
~ goBack() library branch           (modified: switch over topLibraryLayer, no DOM dialog query)
~ backNeeded                        (modified: !!current || topLibraryLayer(open) !== null)

DOM contract used by e2e
~ section[aria-label="Synchronization settings"]   (modified: now inside the Settings sub-page, reached by gear -> provider row)
~ button "Disconnect"               (modified: on the Settings page; asks a ConfirmDialog first)
~ preview copy                      (modified: "Synchronization requires the native application." -> strings.preview, on the Settings page)
= button "Synchronization"          (unchanged name, aria-expanded now tracks the cloud panel, data-sync-mark, aria-describedby="sync-line")

Migration: reversible (frontend only)
Backfill:  no
Downtime:  none
```

### 5.3 Events / Messages (if applicable)

No message bus or new event. The only events are the component callbacks above (`onclose`, `onbeforechange`, `onchanged`) and the native `close` and `cancel` events of the dialogs. They are synchronous UI events. Ordering is the lexical order at each call site, which §4.2 shows. Idempotency comes from local guards: `disconnecting` and the existing `busy` in the setup, and `ConfirmDialog` being unmounted on the first `onconfirm`. A second activation is ignored, never queued.

### 5.4 Architecture decisions and resolved assumptions

These record the architect's answers to the §8 items addressed to the architect. §8 itself is not edited here; the orchestrator may mark the items resolved.

- **AD-01 (OQ-11, finding 1): one decided order, performed at the call site.** `lib/back-stack.ts` decides and `App` / `SettingsPage` act. This removes the DOM-order query from the library branch and the per-layer `backNeeded` list, and keeps each close and focus move visible (helper policy). The reader branch of `goBack` is out of scope and unchanged.
- **AD-02 (OQ-11, finding 2): split by job.** `SettingsPage` is the page and its levels. `SyncSettings` is the setup form. `App` keeps the snapshot, the run and the lifecycle hooks. App gains two booleans, not Settings levels.
- **AD-03 (OQ-06 revised):** Disconnect is shown only for an **active** provider (state `connected`, `needs-authorization` or `needs-approval`), as today. A disconnected row is retained inactive, so showing Disconnect for every configured row would offer it again right after it succeeded. FR-16 "whenever a provider is configured" is read as "whenever a provider is connected or active". Failed and inactive rows are fixed through the setup sub-page (Switch), as today. For PM/QA to confirm.
- **AD-04 (FR-18):** after a successful Disconnect the retained row is inactive, so the row reads `Not connected` with the detail `Dropbox · connect again to synchronize` (mapping row 4). This satisfies FR-18 and FR-09 without hiding that a setup is retained.
- **AD-05 (OQ-05):** `N` counts every shelf card (local and cloud, as `Library · N books` does, bible §6.6 Not on this device). The `M not on this device` clause is left out when M is 0, and counts are shown only next to a time.
- **AD-06 (OQ-04):** times use the device locale (`Intl.DateTimeFormat(undefined, …)`, hour and minute), so a 24-hour region gets `14:12` as the mockup shows, while the words come from the UI language. A different calendar day gets a short localized date and time. `now` is App's minute clock.
- **AD-07 (OQ-08):** the cloud panel stays an inline, non-modal region under the header line (not a Sheet), width `panel.width`, on `page.card` with the 1 px `page.ink-muted` edge and 16 px corners of a §6.7 card, no shadow. Escape and Back close it. Final geometry is for ui-designer.
- **AD-08 (OQ-09):** `SyncSettings.svelte` is bounded at **≤ 350 lines** after the split, instead of the assumed 300. What remains is the four lifecycle flows, whose ordering must stay at the call site and not be hidden in helpers. Cyclomatic complexity stays ≤ 500 per file.
- **AD-09 (NFR-01 nuance):** opening Settings makes no call while the snapshot is ready. In the native runtime with a failed last read, one `refreshForegroundSettings()` is made so the unreadable state can recover. For PM/QA to confirm this reading of NFR-01.
- **AD-10:** Back and Escape **hold** during a settings lifecycle change, because leaving mid-change would drop the progress line, the failure line and the connect `Cancel`.
- **Canon gaps to fix in the bible with this PR** (listed in §6.1 and to be surfaced in §8 by the orchestrator): the forward chevron icon, the Settings section-label style, the two-line Row, the danger text button, the cloud panel anatomy, and the Disconnect Dialog copy.

---

## 6. Edge Cases, Spec Impact & Help Impact

<!-- OWNER: sp-architect for all three subsections (§6.1, §6.2, §6.3).
     sp-qa MUST cover §6.1 with tests in §7.1/§7.2 but MUST NOT modify §6.2 or §6.3.
     §6.2 is conditional — see spec-impact-trigger.md for inclusion rules.
     §6.3 is conditional — see help-impact-trigger.md for inclusion rules. -->

### 6.1 Edge Cases

<!-- OWNER: sp-architect.
     States that require special handling.
     Must include at minimum: empty-state, error-state, and concurrency cases. -->

UI states are named by bible section and token. The canon has no component state-ID scheme. `data-provider-state` values are the `ProviderRowState` ids of §5.1.

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | **Empty: no provider** | Provider **Row** `data-provider-state="none"`: `Not connected`, one line, chevron. `Last synchronized` reads `Not yet synchronized`. No Disconnect. The row opens the sub-page with the empty form and the disclosure list before Connect (FR-08, FR-21). |
| EC-02 | **Empty shelf after a successful run** | `Today at 14:12 · 0 books`. The plural is correct (`0 books` / `0 libri`) and the M clause is absent. |
| EC-03 | **M is 0** | `9 books` with no `, 0 not on this device` clause (AD-05). M = 1 gives `1 not on this device`, and N = 1 gives `1 book`. |
| EC-04 | **Snapshot not read yet** (startup race) | Only the section label is rendered. No provider row, no `Last synchronized` and no Disconnect, so a wrong `Not connected` never flashes (FR-11, NFR-14). The rows appear when `ready` turns true, without reopening. |
| EC-05 | **Error: the snapshot read failed** | The section shows `strings.unreadable` and no rows. Opening Settings in this state triggers one `refreshForegroundSettings()` (AD-09), and its success renders the rows in place. A second failure keeps the sentence. No retry loop and no timer. |
| EC-06 | **Error: secure storage unavailable** | Row state `secure-storage-unavailable` with `secureStorageUnavailable` as the detail. It never says `Connected`. The sub-page stays reachable, and its existing `messageFor('secure-storage-unavailable')` handling is unchanged. |
| EC-07 | **Error: Disconnect rejected by native** | The Dialog is already closed. An inline `role="alert"` line under Disconnect shows `messageFor(code)` (a sanitized fixed sentence, no provider text). `onchanged` still re-reads, so the row shows whatever native now reports (normally still `connected`). Focus goes to Disconnect. A later Disconnect clears the line first. |
| EC-08 | **Error: the re-read after a lifecycle change fails** | `endSyncSettingsChange` sets `syncSnapshotReady = false`, as today. The page drops its rows and shows `strings.unreadable`. Focus is not left on a removed node: it goes to the page's Back button. |
| EC-09 | **Concurrency: Disconnect confirmed while a foreground run is admitted** | `beginSyncSettingsChange` disposes the run owner and settles it before `disconnect_sync_provider` is sent. That order is unchanged and lives at the SettingsPage call site. The stale completion cannot write `Last synchronized`. |
| EC-10 | **Concurrency: a run finishes while Settings is open** (started earlier from the cloud panel) | `currentSuccess` changes and the `Last synchronized` row updates in place (FR-15). The provider row changes only if the snapshot changes. |
| EC-11 | **Concurrency: double activation** (Disconnect pressed twice; Confirm pressed twice) | The first press mounts the Dialog, and while it is modal the page button behind it is inert. The first `onconfirm` unmounts the Dialog and sets `disconnecting`. A second call returns at the guard. Exactly one `disconnect_sync_provider` is sent. |
| EC-12 | **Concurrency: Back or Escape during a lifecycle change** | `settingsBack` returns `hold`: the key is consumed and no layer closes, including the native dialog `cancel`, which a `cancel` handler prevents as a second guard. The progress line stays. After `onchanged` clears the transition, Back works again. |
| EC-13 | **Escape on the sub-page with a pending switch confirmation** | Only the switch is declined (`SyncSettings.escapeInner()` returns true). The sub-page stays, nothing is written, and the former setup is kept. |
| EC-14 | **Escape with focus in a text field on the sub-page** | The document listener still applies the step. The field keeps its value, and a pending credential is not cleared by navigation alone. The credential fields are cleared only by a submit, as today. Leaving the sub-page unmounts the form, which discards any typed credential with the component. |
| EC-15 | **Gear pressed while the cloud panel is open** | The panel closes without moving the focus, then Settings opens. `RemoteCatalog` stays mounted with `hidden`, so its expanded state and catalog feed survive. On return, focus goes to the gear, not the cloud button. |
| EC-16 | **Gear while a resume review or lifecycle confirmation is pending, a book is opening, or the reader is closing** | The gear is disabled (`chrome.disabled`, never opacity), as `View` is, so Settings never hides an open decision. Once the user has confirmed and the action is running (an admitted verification, a position adoption being validated), the gear is enabled again so Disconnect can still cancel it (owner, 2026-12-23). |
| EC-17 | **A download toast or app error while Settings is open** | The `notices` snippet is rendered inside the Settings dialog, so the toast or `role="alert"` error is visible and its Dismiss works under the modal. |
| EC-18 | **The configured kind changes on the sub-page** (a Switch from Dropbox to WebDAV succeeds) | The new snapshot arrives as a prop, and the form's provider select follows the configured kind, as the old `refresh()` did. The disclosure list stays hidden because a provider row now exists. |
| EC-19 | **Destination display** | Dropbox's `/` is never rendered; the detail is the fixed `its own folder in Dropbox (Apps)` (FR-07, OQ-01). WebDAV shows `host/path` (for example `dav.example.test/books`). Validation already refuses user info in the URL, so no credential can appear, and an unparseable value is shown raw, since it is a non-secret approved destination (NFR-13). |
| EC-20 | **Unusual `completedAt`** | Unparseable gives `Not yet synchronized`. A future time on the same calendar day (clock skew) gives `Today at …`; on another day, the short date and time. Never ISO (FR-12). |
| EC-21 | **Midnight passes with the page open** | App's minute clock `now` ticks, and `Today at 23:58` becomes the short date and time without reopening. |
| EC-22 | **Browser preview** | Gear, page, title and subtitle as in native. The section has the label and `strings.preview` only: no rows, no Disconnect, and `SyncSettings` is never mounted. Zero `invoke` calls. The cloud panel shows `SyncStatus` disabled, with no setup form (FR-29). |
| EC-23 | **Reader** | No gear in the DOM (FR-02). The reader's sync panel renders the same `syncStatus` snippet as before, so `Synchronize now` is still there. |
| EC-24 | **Android Back with nothing open over the library** | `topLibraryLayer` returns null, so `backNeeded` is false and no listener is registered. Back leaves the app as the platform does (bible §2). |
| EC-25 | **Android Back sequence from the deepest state** (Dialog over Settings, or the sub-page) | Each event closes exactly one layer: Dialog, then sub-page, then Settings, then the listener is unregistered. No dialog stays open (NFR-06). Device behaviour stays unverified (OQ-13). |
| EC-26 | **Focus target removed** | After a successful Disconnect the button is gone, so focus goes to the provider row. The provider row is one element whose text changes with the state, never re-keyed, so a snapshot update does not drop its focus. On the sub-page swap, focus goes to the sub-page Back button after `tick` (finding S1). |
| EC-27 | **Narrow screen and large text** (360 to 390 px, 200 % text, Italian) | The header keeps the wordmark and three 48 px **Icon buttons** without overlap. Row text wraps, and the chevron stays at the trailing edge, vertically centred. The Disconnect label wraps rather than truncating. No control is smaller than `target.min` (NFR-03, NFR-07). |
| EC-28 | **E-ink** | Disconnect uses `chrome.danger` = `#000000` at weight 600, so it is bold black. Its press inverts (`chrome.pressed`). The chevron and gear use the 1.9 px stroke, the rule is black, and there are no greys or shadows (bible §8). |
| EC-29 | **Dropbox connect waiting for the browser authorization, then Back** | `hold` (EC-12). The sub-page shows the progress line and `Cancel`, which calls `cancel_sync_connect` as today. Once the transition ends, Back leaves the sub-page. |
| EC-30 | **Reduced motion** | The page and the sub-page appear without transition in every appearance. Nothing animates. |
| EC-31 | **Disconnect for an inactive, failed or absent row** | It is not rendered (AD-03). Recovery goes through the provider row, the sub-page and Switch, as today. |

Canon gaps found while designing. They are to be raised in §8 by the orchestrator and closed by the bible edit in the same PR:

- <!-- CANON GAP: §5 icon list names a back chevron but no forward chevron for a Row that opens a sub-page; the settings mockups draw one. -->
- <!-- CANON GAP: §5 has no token for the uppercase muted Settings section label (SYNCHRONIZATION in the mockups). -->
- <!-- CANON GAP: §5.1 Row defines one line; the Settings rows have a title and a muted detail line. -->
- <!-- CANON GAP: §5.1 Text button is page.accent only; Disconnect is a text button in chrome.danger, weight 600 (mockup). -->
- <!-- CANON GAP: §6.6 places the full status behind the sync icon but gives the panel no anatomy now that setup has left it. -->
- <!-- CANON GAP: §6.8 and §10 have no Disconnect confirmation copy and no Dropbox "its own folder in Dropbox (Apps)" wording. -->

### 6.2 Spec Impact (conditional)

**Trigger: fires.** The slice changes user-visible behaviour: a Settings page reached from a new header gear, provider setup moved out of the cloud panel, Disconnect now asks for confirmation, a new `Last synchronized` row, and new preview copy.

**No `spec-deltas:` entries are written, because the spec canon has no slices.** `docs/canon/spec/` does not exist (only `product-vision.md`, `product-narrative.md` and `ui-design-bible.md` are under `docs/canon/`). By `spec-impact-trigger.md` §5.2, a delta needs an existing slice and heading to anchor to. Writing one here would mean fabricating `domain`, `section-anchor` and `old:`. This is recorded as a **canon gap: spec canon not bootstrapped**.

Claims to capture when the spec canon is bootstrapped (suggested domains `settings` and `sync`):

1. The library header has a Settings gear (library only). It opens a full-screen Settings page whose sentence is `These settings stay on this device.` In this release the page holds only the Synchronization section.
2. The Synchronization section shows the provider and its state, `Connected` only for a verified, active provider with current consent. For Dropbox it reads `Connected · its own folder in Dropbox (Apps)`.
3. The section shows `Last synchronized` as a local time with `N books, M not on this device`, or `Not yet synchronized`.
4. Provider setup (choice, app key or WebDAV fields, the five-category disclosure, Connect, Reauthorize, Switch) is on a sub-page of Settings, not behind the cloud icon.
5. Disconnect asks for confirmation in a dialog (owner decision 2026-12-23). It keeps the books, highlights and notes on the device and deletes nothing in the sync folder.
6. The cloud icon opens a status panel: full status, `Synchronize now`, materialization lines and the Synchronized books list.
7. In the browser preview, the section says `Synchronization is available in the minima app, not in this preview.`

The UI-side counterpart is not a spec delta: the bible edits of §4.1 (§6.6, §6.8, §10), made in the implementation PR.

Validator: `python3 .claude/skills/spec-changelog/scripts/validate-spec-deltas.py docs/specs/sp-20261223-settings-page-sync-section-spec.md`. Run on 2026-12-23: exit 2, **NOT VALIDATED**. PyYAML is not installed in the container, and in any case there is no `docs/canon/spec/` to check against and no delta to check.

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

<!-- OWNER: sp-qa. Which units need new tests? What behaviour must be covered? -->

- [ ] `topLibraryLayer` (src/lib/back-stack.ts, colocated back-stack.test.ts) — all six fields false returns null (EC-24, FR-33). Each single field true returns exactly its own layer id (six cases). Failure path: the input object is frozen with Object.freeze and a second call with the same value returns the same result, so the function never mutates or reads outside its argument.
- [ ] `topLibraryLayer` precedence — all six true returns `settings`; clearing fields one by one in the order settings, clear-confirmation, view-sheet, inner, series-folder yields `clear-confirmation`, `view-sheet`, `inner`, `series-folder`, `sync-panel`, then null (FR-32, FR-33).
- [ ] `topLibraryLayer` regression for assessment finding 1 (DOM-order `goBack()`) — `viewSheet + seriesFolder` returns `view-sheet` and `seriesFolder + syncPanel` returns `series-folder` whatever the order the dialogs were opened; `settings + viewSheet` returns `settings`. No test may read the DOM.
- [ ] `topLibraryLayer` exhaustive — all 64 boolean combinations: the result is null if and only if every field is false; otherwise it is the first true field in the documented order and that field is true.
- [ ] `settingsBack` (same module) — the 8 combinations of `{level, confirming, transition}` give: confirming true gives `close-confirmation` for either level and either transition value; confirming false and transition true gives `hold` for either level; confirming false, transition false, level `sync-setup` gives `sync-setup`; level `page` gives `leave` (EC-12, EC-13, EC-29).
- [ ] `settingsBack` precedence and totality — `confirming + transition` returns `close-confirmation` (not `hold`); every input returns exactly one of the four steps; `sync-setup` is returned only when neither flag is set.
- [ ] Back-event driver in `back-stack.test.ts` (FR-33, EC-25, NFR-06) — a tiny test-local state machine applies `topLibraryLayer` and `settingsBack` to a stack {settings open, level sync-setup, confirming true} and is fed the back event repeatedly. Expected step sequence: `close-confirmation`, `sync-setup` (returns to page), `leave` (settings closed), then `null` (left to the host). A fourth event changes nothing. This is the only automated Android Back evidence; Playwright cannot press it.
- [ ] `back-button.ts` adapter (existing back-button.test.ts, extend with its fake registrar) — with `backNeeded` computed as `!!current || topLibraryLayer(open) !== null`, the listener is registered while only Settings is open (C1 regression: it was not before), unregistered when the last layer closes, and registered once only across several layer changes. Failure path: a registrar that rejects does not throw into the caller (use whatever the existing tests assert for rejection).
- [ ] `providerRow` (src/lib/sync/sync-section.ts, colocated sync-section.test.ts) mapping table of §5.1, one case per row, with the exact English from `SETTINGS_CATALOG.en`: (1) secureStorage `unavailable` with a provider gives state `secure-storage-unavailable`, title the provider name, detail `secureStorageUnavailable`; with provider null gives title `Not connected`; (2) provider null gives `none`, `Not connected`, detail null; (3) verification `failed` gives `failed`; (4) not active gives `inactive` with title `Not connected` and detail `Dropbox · connect again to synchronize` (AD-04); (5) active, no credential gives `needs-authorization`; (6a) no consent and (6b) consent for another destination give `needs-approval`; (7a) Dropbox gives `connected` with detail `Connected · its own folder in Dropbox (Apps)` and (7b) WebDAV gives `Connected · <host/path>` (FR-06 to FR-09, EC-01, EC-06, EC-19).
- [ ] `providerRow` ordering and safety — verification `failed` together with not active returns `failed` (row 3 before row 4); secure storage unavailable wins over a failed row (row 1 first). For every non-`connected` state, `title + detail` never contains the word `Connected` (case-sensitive, English, and `Connesso` for the Italian catalog). Property over a generated grid of {secureStorage, provider null or kind, verification, active, credentialPresent, consent null, match or mismatch}: the function returns a value for every input (total, no throw) and `state === 'connected'` only when verified, active, credential present and consent matches. The serialized row never contains the app key, a password or a token placed in the snapshot (NFR-13).
- [ ] `webdavDestinationLabel` — `https://dav.example.test/books/` gives `dav.example.test/books`; port kept (`host:8443/x`); root path gives the bare host; a URL with user info (`https://u:p@host/x`) never returns `u` or `p` (EC-19, NFR-13); an unparseable string is returned unchanged and does not throw; an empty string returns an empty string; Dropbox `/` is never passed to it.
- [ ] `shelfCounts` — empty list gives `{books: 0, notOnDevice: 0}`; 3 local plus 2 `origin 'journal'` gives `{5, 2}`; all journal gives `{n, n}`; input list is not mutated (EC-02, EC-03).
- [ ] `lastSynchronized` — with fixed `locale 'en-GB'` and a `now` built from local-date components (so the test does not depend on TZ): null success gives `Not yet synchronized` and no counts clause (FR-14); same local day gives `Today at 14:12 · 9 books, 2 not on this device` (FR-12, FR-13); another day gives a short date and time, never matching `/\d{4}-\d{2}-\d{2}T/` or ending in `Z` (no ISO); counts `{0,0}` gives `0 books` with no M clause; `{9,0}` gives `9 books`; `{1,0}` gives `1 book`; `{9,1}` gives `1 not on this device` (EC-02, EC-03).
- [ ] `lastSynchronized` boundaries — an unparseable `completedAt` (`'garbage'`, empty string) gives `Not yet synchronized` without throwing (EC-20); `completedAt` 23:59:59 with `now` 00:00:00 the next day gives the not-today form while the same instant with `now` 23:59:59 gives `Today at` (EC-21); a time later than `now` on the same calendar day gives `Today at` (clock skew, EC-20); `locale 'en-US'` produces 12-hour output and `'en-GB'` 24-hour, so the device setting is honoured (AD-06).
- [ ] `SETTINGS_CATALOG` (extend strings.test.ts) — en and it have identical key sets, and function-valued keys (`providerName`, `connectedWebdav`, `inactiveDetail`, `syncedToday`, `shelfCounts`, `disconnectTitle`) exist in both; no value contains `<`, `>` or `&` markup (FR-36). Exact English strings of FR-04, FR-07, FR-08, FR-14, FR-29 are asserted verbatim (`These settings stay on this device.`, `Connected · its own folder in Dropbox (Apps)`, `Not connected`, `Not yet synchronized`, `Synchronization is available in the minima app, not in this preview.`). Failure path: a key present in en and missing in it fails the parity test, proven by a deliberately incomplete fixture catalog passed to the same comparison function.
- [ ] `SettingsStrings.shelfCounts` plurals — en: (0,0) `0 books`, (1,0) `1 book`, (2,0) `2 books`, (9,2) `9 books, 2 not on this device`, (3,1) `3 books, 1 not on this device`; it: `0 libri`, `1 libro`, `9 libri, 2 non su questo dispositivo` (reviewed wording replaces the draft before merge). Unreviewed Italian does not contain `TODO`, `[ASSUMED]` or the English text of the same key (FR-37). `connectedWebdav(x)` and `disconnectTitle(x)` include x verbatim.
- [ ] `providerName` — returns `Dropbox` and `WebDAV` in both languages; every other string that mentions a provider takes the name as an argument and never hard-codes it, so `Disconnect Dropbox?` and `Disconnect WebDAV?` both render.
- [ ] `buildSetup` and `consented` (src/lib/sync/settings.ts, existing settings.test.ts, moved verbatim from SyncSettings, so the tests prove the move changed nothing) — Dropbox with an empty app key returns `{ok: false}` with a `SyncError` code; WebDAV with an `http://` folder, a folder with a query, or a folder with user info is refused; basic auth without username or password is refused; bearer without token is refused; a valid Dropbox and a valid WebDAV form return `ok: true`; the error object never contains the password or the token typed in the form (NFR-13). `consented(setup)` adds `DISCLOSURE_VERSION` 4 and the five categories in the order library metadata, highlights and notes, per-device progress, referenced EPUB files, book covers; it is idempotent (`consented(consented(x))` deep-equals `consented(x)`). `CATEGORY_LABELS` has a label for each of the five categories and no other key (FR-21).
- [ ] `Icon` (src/Icon.test.ts, existing 5 tests) — `settings` renders one svg, 24 viewBox, `stroke="currentColor"`, `fill="none"`, `aria-hidden`, and six tooth sub-paths (FR-01); the forward chevron renders the same way and its path differs from the back chevron (FR-10). Failure path: an unknown icon name still behaves as the existing tests assert (no crash).
- [ ] Source-policy tests (vitest reading files with `node:fs`, colocated `settings-page.policy.test.ts`; the harness has no DOM, so structure is asserted from source) — (a) `src/App.svelte` contains no `dialog[open]` query string in `goBack` (finding 1, AD-01); (b) `src/SyncSettings.svelte` contains no `svelte:window`, no `open` or `toggle` export, no `syncSettings.read(` and no `CANON GAP` (FR-39, NFR-12, I2); (c) the whole of `src/` has exactly one `syncSettings.read(` call site outside `provider-session.ts` and its tests, in `App.svelte` (NFR-12); (d) `SyncStatus` prop list is written once in `App.svelte` (the `syncStatus` snippet) and not copied (NFR-12); (e) `SyncSettings.svelte` has at most 350 lines (AD-08; NFR-11 says 300, see OQ-22); (f) `SettingsPage.svelte` and `SyncSettings.svelte` contain no string literal from the new catalog keys (FR-36); (g) `CANON GAP` matches 0 in `SyncSettings.svelte`, `SyncStatus.svelte` and `RemoteCatalog.svelte` (FR-39); (h) `src-tauri/` has no diff against `main` and the command-count asserts in `lib.rs` and `scripts/native-config.test.mjs` still pass unchanged (NFR-08). Each of these fails when the forbidden pattern is added, shown by a one-line fixture string.
- [ ] Complexity and size gate (NFR-11) — cyclomatic complexity of every touched handwritten file is measured with the analyser the repository already uses, or the report says it is unavailable; no file above 500. Not a vitest case; recorded in the PR.
- [ ] Svelte components (`SettingsPage`, `SyncSettings`, `ConfirmDialog` use) have no unit tests, because the harness has no DOM and no Svelte test library (assessment baseline). Their behaviour is covered only by §7.2 Playwright cases, and the logic that can be pure is held in the three modules above on purpose (see OQ-26).

### 7.2 Integration tests

<!-- OWNER: sp-qa. -->

**Existing-test baseline (before any UI move).** Extract `openSyncSetup(page)` and `openSettings(page)` into one shared e2e helper (`e2e/helpers/settings.ts`) FIRST, switch the ~22 `sync-settings.spec.ts` tests and the ~8 other specs (foreground-sync, foreground-projection, catalog-conflict, materialization-reviews, materialization-lifecycle, native-storage, accessibility, library-grid) to it while the old panel still exists, and run them one suite at a time green on both Chromium and WebKit. Then move the UI and change only the helper body. The count from `npx playwright test --list` of those specs is recorded before and must be the same or greater after; `grep -E "test\.(skip|fixme)"` over them returns nothing (NFR-09). Suites run one at a time (CLAUDE.md).

**Settings entry and page (Playwright, mocked native layer, Chromium + WebKit).**

- [ ] `e2e/settings-page.spec.ts: gear` — library shows `Settings` button after `Synchronization` and `Import EPUB` (DOM order and Tab order); opening a book removes it from the DOM (FR-01, FR-02); closing the book restores it; it is absent with the book map, a sheet or the Appearance panel open in the reader; it is disabled (`chrome.disabled`, `disabled` attribute, no opacity) and ignores click and Enter while a resume review is pending, a lifecycle confirmation is pending, a book is opening or the reader is closing, and enabled again afterwards; enabled during a foreground run and during `syncTransition` (EC-16, OQ-10).
- [ ] `settings-page.spec.ts: open and content` — activating the gear opens one `dialog.settings-page` with Back first, heading `Settings`, the sentence `These settings stay on this device.` and only the `Synchronization` section; `Obsidian`, `Book map`, `Quote export`, `Removed books` absent from the dialog text and DOM; the library header and shelf are inert behind it; focus lands on Back; `aria-labelledby` points at the heading (FR-03, FR-04, FR-05, §11).
- [ ] `settings-page.spec.ts: zero native calls on open` — with a ready snapshot, the invoke log is identical before and after opening Settings and the sub-page: 0 new calls (NFR-01, AD-09). With the startup read failed, opening Settings makes exactly one `read_sync_settings`; a second failure shows `The synchronization settings can’t be read right now.`, no rows, and no further call after 2 s with the clock advanced (no loop, no timer); a success renders the rows in place (EC-05).
- [ ] `settings-page.spec.ts: not ready gating` — `read_sync_settings` is held pending by the mock; Settings opened in the meantime shows the section label only, and a MutationObserver installed before opening records that no provider row, `Last synchronized` row or Disconnect node is ever inserted until the read resolves; after resolve the rows appear without reopening (FR-11, EC-04, NFR-14).
- [ ] `settings-page.spec.ts: provider row per state` — the mock returns one snapshot per `ProviderRowState` for both Dropbox and WebDAV (14 cases: none, secure-storage-unavailable, failed, inactive, needs-authorization, needs-approval by absent consent and by consent for another destination, connected). Each asserts `data-provider-state`, the title and detail text, `Connected` present only in the connected case, one row element whose text changes while focus stays when the mock swaps the snapshot (EC-26), and for WebDAV the destination as `host/path` with no leading `/`, no user info (`https://u:p@…` in the mock must not appear) (FR-06 to FR-09, EC-01, EC-06, EC-19).
- [ ] `settings-page.spec.ts: Last synchronized` — `page.clock` fixed at 14:30 local; `completedAt` 14:12 today shows `Today at 14:12 · N books, M not on this device` with N and M taken from a mocked shelf of local and journal cards (9 and 2; 1 and 0; 0 and 0); an earlier day shows a localized date and time; null and a snapshot with outdated consent show `Not yet synchronized` and no stale time; text never matches an ISO pattern; `completedAt` garbage shows `Not yet synchronized` (FR-12 to FR-14, EC-02, EC-03, EC-20).
- [ ] `settings-page.spec.ts: live updates` — with Settings open, `page.clock.fastForward` past midnight turns `Today at 23:58` into the dated form without reopening (EC-21); a foreground run started earlier from the cloud panel finishes with a newer `lastSuccess` and the row changes in place while the provider row stays (FR-15, EC-10); a failed run leaves the previous time.
- [ ] `settings-page.spec.ts: Disconnect visibility` — Disconnect is present for connected, needs-authorization and needs-approval; absent for none, failed, inactive, secure-storage-unavailable and while not ready (FR-16, FR-08, EC-31, AD-03; see OQ-16).
- [ ] `settings-page.spec.ts: Disconnect confirmation` — activating Disconnect opens a modal ConfirmDialog titled `Disconnect Dropbox?` with the body naming that books, highlights and notes stay and nothing is deleted from the sync folder; `Cancel` has focus; the invoke log has no `disconnect_sync_provider`. Cancel, Escape and the dialog’s own Back each close only the dialog (the Settings page stays), 0 disconnect calls, focus on Disconnect (FR-17, FR-19, FR-34).
- [ ] `settings-page.spec.ts: confirmed Disconnect` — confirm calls `disconnect_sync_provider` once with the configured `kind`; the invoke log order is `(run owner settled/cancelled) → disconnect_sync_provider → read_sync_settings`, with the password field of the form empty at the moment the mock receives the call; afterwards the row reads `Not connected` with the detail `Dropbox · connect again to synchronize`, Disconnect is gone and focus is on the provider row (FR-18, FR-23, EC-26, AD-04). Other cases: pressing Confirm twice (double click and Enter-Enter) sends exactly one call (EC-11); confirming while a foreground run is admitted settles it before the call and the stale completion never changes `Last synchronized` (EC-09, migrated from the existing disconnect-cancels-run test).
- [ ] `settings-page.spec.ts: Disconnect failure` — the mock rejects `disconnect_sync_provider` with a typed `SyncError`: the dialog is already closed, a `role="alert"` line under Disconnect shows the fixed mapped sentence and none of the mock’s provider text, `read_sync_settings` is still called, the row reflects the re-read snapshot, focus is on Disconnect; a second Disconnect clears the line before running (EC-07). When the re-read after the change also fails, the rows are replaced by the unreadable sentence and focus is on the page Back button, not on a removed node (EC-08). When the mock throws from the re-read, the error reaches the app’s error notice, not a swallow.
- [ ] `settings-page.spec.ts: sub-page` — the provider row opens `Synchronization` sub-page by pointer and by Enter and Space; it shows today’s form (provider choice, app key for Dropbox, WebDAV fields, five-category disclosure in order before Connect, Connect, Switch provider or destination, Reauthorize when needed) and has no Close button; focus moves to the sub-page Back after `tick`; the page behind is not interactive (FR-10, FR-20, FR-21, FR-22, EC-26).
- [ ] `settings-page.spec.ts: kind follows snapshot` — a successful Switch from Dropbox to WebDAV delivers a new snapshot as a prop; the sub-page provider select follows the configured kind, the disclosure list stays hidden because a provider row exists, and the form fields are those of WebDAV only (EC-18).
- [ ] `settings-page.spec.ts: setup flows moved intact` — the existing sync-settings scenarios run through the helper unchanged in assertion: connect Dropbox with the consent version 4 payload and five categories; refused http folder and query with no native call; native rejection renders the mapped sentence and leaves no credential in DOM or storage; pending connect is announced and Cancel settles it; switch discloses the new destination, decline writes nothing, confirm disconnects before a consented connect; reauthorize never establishes consent; a failed revoke or failed connect never exposes the stale active setup (FR-21, FR-22, FR-23). A Reauthorize rejection renders its mapped sentence and the form stays usable; on each of Connect, Reauthorize, Switch, Disconnect, the log shows `onbeforechange effect (foreground action disabled) → native call(s) → re-read → foreground action enabled` even when the native call fails (`finally`).
- [ ] `settings-page.spec.ts: back and Escape per level` — from library: gear, provider row, Back arrow lands on Settings with focus on the provider row (FR-30); Back arrow again lands on the library with the same scroll offset and focus on the gear (FR-31); the same sequence with Escape only (FR-32); the same with Back arrow, Escape and dialog close for the five close paths of NFR-05, each asserting `document.activeElement` is the named opener; after the full sequence from the deepest state (Settings, sub-page, dialog open from a second visit) `document.querySelectorAll('dialog[open]').length === 0` (NFR-06). Dialog over Settings: Escape closes only the dialog, the next Escape the page. Escape with focus inside the app-key text field applies the step and leaves the typed value intact until the sub-page unmounts, then the form shows an empty field on reopening (EC-14). Escape with a pending switch confirmation declines only the switch (EC-13). Escape with nothing open does nothing (EC-24).
- [ ] `settings-page.spec.ts: hold during a change` — with `connect_sync_provider` held pending by the mock, Escape and the Back arrow close nothing, the native dialog `cancel` is prevented, the progress line and `Cancel` remain; `Cancel` calls `cancel_sync_connect` and settles; after `onchanged` Escape leaves the sub-page again (FR-30, EC-12, EC-29, AD-10). The same hold during a confirmed Disconnect.
- [ ] `library-layers.spec.ts: layer order regression` (the assessment’s blocking finding) — in the library with a series folder open then a View sheet opened over it, Escape closes the sheet first and the folder second (not DOM order); with the cloud panel open and a series folder open Escape closes the folder first; with the cloud panel open and its review list expanded Escape collapses the list first (`remoteCatalog.back()`), then closes the panel with focus on the cloud button; the gear while the cloud panel is open closes the panel without moving focus, opens Settings, and closing Settings puts focus on the gear (EC-15); the clear-highlights confirmation (`pendingClear`) closes before an underlying book menu (FR-32).
- [ ] `back-button integration (Tauri mock)` — if the e2e native mock can deliver the Android Back event to the callback that `back-button.ts` registers, feed it through the mock for each layer and assert the same sequence as Escape; if it cannot (Playwright cannot press Android Back, see OQ-18), this scenario is dropped and FR-33 stays covered only by the unit driver, with Android Back reported unverified on device (OQ-13).

**Cloud panel and preview.**

- [ ] `e2e/cloud-panel.spec.ts: contents` — the header `Synchronization` button keeps name, `aria-expanded` (false closed, true open), `data-sync-mark` and `aria-describedby="sync-line"`, and `#sync-line` stays a polite live region (`aria-live="polite"`) (FR-24); opening the panel shows the full status, `Synchronize now`, Materialization lines and the Synchronized books list, for each of the seven provider states and for no provider, and in none of them a provider choice, app key, WebDAV field, Connect, Reauthorize or Disconnect (FR-25, FR-26).
- [ ] `cloud-panel.spec.ts: gating and persistence` — during a lifecycle transition (connect pending in Settings, then Settings closed is impossible by hold; use a transition started from the sub-page and a held `read_sync_settings`) `Synchronize now` and the review list are disabled, and enabled after it settles (FR-27, FR-28); `Synchronize now` with no transition issues one foreground run command; the review list is expanded, the panel is closed and reopened, the list is still expanded and its state kept (RemoteCatalog stays mounted, `hidden` when closed); the reader’s sync panel still shows `Synchronize now` (EC-23).
- [ ] `native-storage.spec.ts: preview` — in the browser preview (no `__TAURI_INTERNALS__`) the gear is present, Settings opens, the section shows the label and `Synchronization is available in the minima app, not in this preview.` only, no provider row, no Disconnect, no `SyncSettings` node, and the invoke spy records 0 calls across gear, page, back, cloud icon and cloud panel; the cloud panel is disabled and has no setup form (FR-29, EC-22). The existing preview assertion for the old sentence (`Synchronization requires the native application.`, sync-settings test at line ~403) is updated to the new sentence, not deleted.
- [ ] `settings-page.spec.ts: notices under the modal` — an app error notice and a download toast raised while Settings is open appear inside the Settings dialog and their Dismiss buttons work (EC-17).

**Appearance, accessibility and performance (`accessibility.spec.ts` and `settings-page.spec.ts`).**

- [ ] `accessibility.spec.ts: axe` — 0 axe violations on Settings, sub-page, Disconnect dialog and cloud panel in Paper, Night and E-ink, at 390 px width, Chromium and WebKit (NFR-04); every button, link and row on those surfaces has a bounding box of at least 48 x 48 CSS px (NFR-03, FR-35); focus ring computed style equals `chrome.focus` with contrast of at least 3:1 against its background (NFR-04).
- [ ] `settings-page.spec.ts: appearances` — computed styles per bible §4.1, §5, §8: Disconnect colour is `#9E2F22` in Paper, `#F0A08F` in Night, `#000000` with font-weight 600 in E-ink; E-ink shows only black and white backgrounds and borders, no box-shadow anywhere on the new surfaces, gear and chevron stroke 1.9 px; Paper and Night rows use `radius.control` and no shadow; text contrast at least 4.5:1 (FR-16, FR-35, EC-28).
- [ ] `settings-page.spec.ts: narrow and large text` — at 360 and 390 px with root font size 200%, the header shows the wordmark and three 48 px buttons without overlap, row text wraps, the chevron stays at the trailing edge vertically centred, the Disconnect label wraps rather than clipping (no element with `scrollWidth > clientWidth`) (EC-27, NFR-03). Italian rendering (NFR-07) cannot be exercised because `UI_LANGUAGE='en'`; see OQ-20.
- [ ] `settings-page.spec.ts: reduced motion` — with `page.emulateMedia({reducedMotion: 'reduce'})` in all three appearances, opening and closing the page, sub-page and dialog yields computed `animation-name: none` and `transition-duration: 0s` on the new surfaces (EC-30, FR-35).
- [ ] `settings-page.spec.ts: timing` — 20 activations of the gear in Chromium measure `performance.now()` from the click to the visible heading; p95 below 100 ms (NFR-02). Recorded as a measurement with a warning on breach on slow CI, not a hard failure (OQ-21).
- [ ] `settings-page.spec.ts: privacy sweep` — a sentinel password, token and app key are typed or placed in mock snapshots across connect, reauthorize, disconnect and switch; after each flow the DOM text, the console messages, the visible notices and `localStorage`, `sessionStorage` and IndexedDB dumps contain 0 occurrences of the password and token sentinels (NFR-13).
- [ ] `strings parity (vitest)` — see §7.1; no Playwright counterpart. NFR-10 is met by the §7.1 modules (back-stack, sync-section, strings): 6 provider states plus the connected case, null, no-consent and plural cases, and every stack transition each have a named case; the count is confirmed by reading the test names against that list.

**Native and tooling (no new native code).**

- [ ] `cargo test --lib --locked` and `node --test scripts/native-config.test.mjs` — run once each, unchanged, and still pass with the same command count (49): proves NFR-08 and that no IPC changed. No new Rust test is written. `npm run check`, `npm test`, `npm run build`, `npm run test:tooling` (docs wording, after any bible edit) and `npm run test:e2e` run one at a time and are reported only as completed.
- [ ] Not verified, and not claimed (OQ-13): Android Back on a device, device WebView focus behaviour (Playwright WebKit is not a device), any live Dropbox or WebDAV provider run, the Rust side of any command. The ui-designer audit (FR-38) is a recorded review, not an automated test.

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

The UI canon exists (`docs/canon/ui-design-bible.md`), so canon-compliance rows below cite its vocabulary. Mocked native layer, Chromium and WebKit, unless stated. Android Back cannot be pressed in Playwright: rows for FR-33 are checked at the unit level (back stack fed with the back event) and native device behaviour stays unverified.

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | Library shown | The header is inspected | A button named `Settings` with the gear line icon (24 px, 1.5 px stroke, E-ink 1.9 px, `currentColor`) follows `Synchronization` and `Import EPUB` and is a 48 px circular icon button per bible §5.1 and §6.6 | library-grid, accessibility |
| FR-01 | Library shown | Keyboard Tab goes through the header | Focus order is Synchronization, Import, Settings, each with the `chrome.focus` ring | |
| FR-01 | QA+ Library header at 360 and 390 px, root text 200% | The header is rendered | Wordmark and three icon buttons do not overlap and each is 48 x 48 minimum per canon §5.1 Icon button and §6.6 header (EC-27) |  |
| FR-01 | QA+ A resume review, lifecycle confirmation, opening book or closing reader is active | The gear is clicked or Enter is pressed | Nothing opens; the button is drawn in `chrome.disabled` (not opacity) as View is (EC-16) |  |
| FR-02 | A book is open in the reader | The controls are opened | No `Settings` button exists in the DOM | |
| FR-02 | Library shown with the book map or a sheet open | The DOM is searched | Exactly one `Settings` button exists, in the library header | |
| FR-02 | QA+ A book is open, then closed | The library returns | The gear is absent while reading and present again after closing |  |
| FR-03 | Library shown | Settings is activated | A full-screen layer opens on `page.sheet`, as in the settings mockup | |
| FR-03 | QA+ The cloud panel is open | The gear is activated | The panel closes first, then Settings opens; only one layer shows (EC-15) |  |
| FR-03 | QA+ Library, ready snapshot | Settings opens as a Folder screen | Renders per canon §6.6 Folder screen pattern and §6.8: one modal `<dialog>`, header and shelf inert, 0 native invocations (NFR-01) |  |
| FR-04 | Settings open | The page is inspected | Back action named `Back` first, heading `Settings` (page serif), sentence `These settings stay on this device.` in `chrome.text-muted` per bible §6.8 | |
| FR-04 | QA+ Settings open | The Back arrow is activated | The library shows and focus is on `Settings`; the heading is the accessible name of the dialog per canon §11 |  |
| FR-05 | Settings open | The sections are listed | Only `Synchronization` is present; text `Obsidian`, `Book map`, `Quote export`, `Removed books` is absent | |
| FR-05 | QA+ Browser preview, Settings open | The page is listed | Only the `Synchronization` label and the preview sentence are shown; the hidden sections are absent there too |  |
| FR-06 | Verified active Dropbox with consent v4 | Settings opens | Provider row text contains `Connected` | |
| FR-06 | Each of: connecting or unverified, failed, inactive retained, consent outdated | Settings opens | The row shows the state text for that state and never `Connected` | |
| FR-06 | QA+ Verified Dropbox but no consent, or consent for another destination, or no credential, or secure storage unavailable | Settings opens | Each reads its own state text and never `Connected` (needs approval, needs sign-in, secure storage); each Row follows canon §5.1 Row with `chrome.text-muted` detail |  |
| FR-07 | Active Dropbox | Settings opens | Row shows `Dropbox` over `Connected · its own folder in Dropbox (Apps)` in the row style (48 px minimum, `type.chrome`, detail `chrome.text-muted`) | |
| FR-07 | Active WebDAV with a destination | Settings opens | Row shows `WebDAV` with the equivalent connected text naming the destination, not a raw path with a leading slash | |
| FR-07 | QA+ WebDAV destination with user info in the URL, and Dropbox with destination `/` | Settings opens | No `/` alone, no user name and no password appears in the row (NFR-13, EC-19) |  |
| FR-08 | No provider | Settings opens | Row reads `Not connected` and Disconnect is absent | |
| FR-08 | QA+ The snapshot read failed | Settings opens | The section shows `The synchronization settings can’t be read right now.`, not `Not connected`, and one re-read is made (EC-05) |  |
| FR-08 | QA+ No provider | The provider Row is inspected | Renders per canon §5.1 Row with a trailing forward chevron <!-- CANON GAP: §5 names no forward chevron icon; mockups draw one --> |  |
| FR-09 | Provider failed | Settings opens | The row shows the failed-state text, not `Connected`, and the setup sub-page remains reachable | |
| FR-09 | QA+ Provider disconnected earlier (inactive retained) | Settings opens | Title `Not connected`, detail `Dropbox · connect again to synchronize`, no `Connected` (AD-04) |  |
| FR-10 | Settings open | The row is activated by pointer, then by Enter | The setup sub-page opens both times; the chevron is drawn at the trailing end as a line icon | |
| FR-10 | QA+ Snapshot not ready | Settings opens | No provider Row exists to activate; once ready it is activated by Space as well as Enter |  |
| FR-10 | QA+ Provider Row focused by keyboard | The row is inspected | The `chrome.focus` ring shows and the row is at least `target.min` high per canon §5.1 and §11 |  |
| FR-11 | The snapshot read is pending | Settings opens | No provider, Last synchronized or Disconnect row is rendered; after the read they appear | |
| FR-11 | QA+ The read is delayed and resolves after Settings opened | Settings is open during the delay | No row node is ever inserted before the read resolves; rows appear without reopening (EC-04, NFR-14) |  |
| FR-12 | `lastSuccess.completedAt` is a fixed time today | Settings opens | The row shows a localized time such as `Today at 14:12` and no ISO string | |
| FR-12 | `completedAt` is on an earlier day | Settings opens | The row shows a localized date and time | |
| FR-12 | QA+ `completedAt` is unparseable text | Settings opens | The row reads `Not yet synchronized` and nothing throws (EC-20) |  |
| FR-12 | QA+ Midnight passes with Settings open | The minute clock ticks | `Today at 23:58` becomes the dated form without reopening (EC-21) |  |
| FR-12 | QA+ Last synchronized Row | It is inspected | Renders per canon §5.1 Row as a two-line Row, title `type.chrome`, detail `chrome.text-muted` <!-- CANON GAP: §5.1 Row defines one line --> |  |
| FR-13 | 9 books held in the journal, 2 not on this device | Settings opens | The detail reads `9 books, 2 not on this device` | |
| FR-13 | 1 book, 0 not on this device | Settings opens | The detail reads `1 book` with correct singular and no `0 not on this device` clause error (0 handled as designed) | |
| FR-13 | QA+ 0 books after a successful run, and 9 books with 0 not on this device | Settings opens | `0 books` and `9 books`, no `0 not on this device` clause (AD-05, EC-02, EC-03); this refines the PM row that mentions a `0 not on this device` clause, AD-05 governs (OQ-17) |  |
| FR-14 | `lastSuccess` is null | Settings opens | The row reads `Not yet synchronized` | |
| FR-14 | Consent is outdated so `lastSuccess` is null | Settings opens | The row reads `Not yet synchronized` and not a stale time | |
| FR-14 | QA+ A failed or no-consent snapshot after an earlier success | Settings opens | The row reads `Not yet synchronized` and no counts are shown without a time |  |
| FR-15 | Settings open and a foreground run succeeds | The run outcome arrives | The row shows the new time without reopening | |
| FR-15 | QA+ Settings open and a foreground run fails | The failed outcome arrives | The previous time stays; the row does not change |  |
| FR-16 | Active provider | Settings opens | Disconnect is shown in `chrome.danger` (Paper `#9E2F22`, Night `#F0A08F`) with its text label; in E-ink it is bold black | |
| FR-16 | No provider | Settings opens | Disconnect is not rendered | |
| FR-16 | QA+ Provider inactive, failed or secure storage unavailable | Settings opens | Disconnect is not rendered (AD-03, EC-31); recovery is through the provider Row and the sub-page. Needs PM confirmation (OQ-16) |  |
| FR-16 | QA+ Active provider | Disconnect is inspected | Renders as a text button in `chrome.danger` at weight 600, at least 48 px, per canon §5.1 Text button <!-- CANON GAP: §5.1 Text button is page.accent only --> |  |
| FR-17 | Active provider | Disconnect is activated | A ConfirmDialog opens, modal and titled, naming the consequence, with `Cancel` focused and a `Disconnect` button in `chrome.danger` per bible §6.7 | |
| FR-17 | Active provider | Disconnect is activated | No `disconnect_sync_provider` call has happened yet | sync-settings disconnect tests |
| FR-17 | QA+ Disconnect dialog open | Its anatomy is inspected | Renders per canon §6.7 Dialog: modal, titled `Disconnect Dropbox?`, body naming that books, highlights and notes stay and nothing is deleted in the folder <!-- CANON GAP: §6.8 and §10 carry no Disconnect copy --> |  |
| FR-18 | ConfirmDialog open | Disconnect is confirmed | `disconnect_sync_provider(kind)` is called once and the row reads `Not connected` | sync-settings disconnect tests |
| FR-18 | The disconnect call rejects | Disconnect is confirmed | An error notice is shown, the dialog closes, the row state is unchanged and the credential field is empty | |
| FR-18 | QA+ Confirm is pressed twice quickly | Both presses land | Exactly one `disconnect_sync_provider` call (EC-11) |  |
| FR-18 | QA+ A foreground run is admitted | Disconnect is confirmed | The run is settled before the native call and its stale completion does not write `Last synchronized` (EC-09) | sync-settings disconnect-cancels-run test |
| FR-18 | QA+ The re-read after Disconnect fails | The change ends | The section shows the unreadable sentence and focus is on the page Back button (EC-08) |  |
| FR-19 | ConfirmDialog open | Cancel is activated | The dialog closes, 0 disconnect calls, the provider row unchanged | |
| FR-19 | ConfirmDialog open | Escape is pressed | Only the dialog closes; the Settings page stays open; 0 disconnect calls | |
| FR-19 | QA+ ConfirmDialog open | Back inside the dialog (arrow, or Android Back step) is activated | Only the dialog closes, focus on Disconnect, 0 disconnect calls |  |
| FR-20 | Settings open, no provider | The setup sub-page is opened | Provider choice, app key field, disclosure list, Connect are present as in today's form | sync-settings (all 22: locators move) |
| FR-20 | Active provider | The sub-page is opened | The switch provider or destination control is present | |
| FR-20 | QA+ Sub-page open | It is inspected | Renders per canon §6.8 and the §6.6 Folder screen pattern: Back, title `Synchronization`, form controls at least `target.min`, no Close button |  |
| FR-20 | QA+ Browser preview | The page is browsed | The sub-page is never mounted; there is no row to open it |  |
| FR-21 | No provider | The sub-page is opened | The five categories (Library metadata, Highlights and notes, Per-device reading progress, Referenced EPUB files, Cover images of your books) are listed in order before Connect | |
| FR-21 | Active provider, a different destination chosen | Switch is activated | The confirmation names the new destination | |
| FR-21 | QA+ Switch to an unusable destination | Switch is confirmed | It is refused locally with no native call; Escape instead declines a pending switch and keeps the sub-page (EC-13) | sync-settings unusable-destination test |
| FR-22 | Provider needing reauthorization | The sub-page is opened | A Reauthorize action is present and calls `reauthorize_sync_provider` | |
| FR-22 | QA+ The reauthorize call rejects | Reauthorize is activated | The mapped sentence shows, the form stays usable and `onchanged` still runs |  |
| FR-23 | Any of Connect, switch, Reauthorize, confirmed Disconnect | The action runs | `onbeforechange` fires before and `onchanged` after; the credential is cleared before the first await | sync-settings, foreground-sync |
| FR-23 | QA+ Connect fails natively | The failure returns | The password field is empty, `onchanged` ran (re-read, foreground action enabled), and 0 occurrences of the secret in DOM or storage (NFR-13) |  |
| FR-24 | Library shown | The header cloud button is inspected | Name `Synchronization`, `aria-expanded`, `data-sync-mark` and `aria-describedby="sync-line"` are as before; the line is a polite live region | foreground-sync, accessibility |
| FR-24 | QA+ A connect is pending | The header is read by assistive technology | `#sync-line` is a polite live region referenced by `aria-describedby`; name `Synchronization` unchanged, per canon §6.6 and §4.5 |  |
| FR-25 | Provider connected | The cloud icon is activated | A panel opens with the full status, `Synchronize now`, Materialization lines and the Synchronized books list | foreground-projection, materialization-reviews, materialization-lifecycle |
| FR-25 | QA+ Cloud panel open with the review list expanded | Escape is pressed | The list collapses first; a second Escape closes the panel and focus is on the cloud button |  |
| FR-25 | QA+ Cloud panel | It is inspected | Renders as an inline card per canon §6.7 (1 px edge, 16 px corners, no shadow) <!-- CANON GAP: §6.6 gives the cloud panel no anatomy --> |  |
| FR-26 | Any provider state | The cloud panel is open | No provider choice, app key or Connect control is in the panel | sync-settings |
| FR-26 | QA+ Each of the seven provider states and no provider | The cloud panel opens | No provider choice, app key, WebDAV field, Connect, Reauthorize or Disconnect is present |  |
| FR-27 | A sync transition running | The cloud panel is open | The Synchronized books list is present and disabled | catalog-conflict |
| FR-27 | QA+ The review list was expanded, the panel closed and reopened | The panel reopens | The list is still expanded (RemoteCatalog stayed mounted) |  |
| FR-28 | A sync transition running | The panel is open | `Synchronize now` is disabled | foreground-sync |
| FR-28 | No transition running | Synchronize now is activated | One foreground run starts | |
| FR-29 | Browser preview | The gear is activated | The page opens, the section shows the preview sentence, no provider row, and no invoke was made | native-storage |
| FR-29 | Browser preview | The cloud icon is activated | No setup form appears and nothing invokes a native command | |
| FR-29 | QA+ Browser preview | Settings page is viewed | Renders the section label and the sentence per canon §6.8 and §10; 0 invocations, no Disconnect, no `SyncSettings` node (EC-22) |  |
| FR-30 | Sub-page open from Settings | The Back arrow is activated | The Settings page shows and focus is on the provider row | |
| FR-30 | QA+ A connect is pending on the sub-page | The Back arrow or Escape is used | Nothing closes (hold, AD-10); after Cancel settles it, Back leaves the sub-page and focus is on the provider row (EC-12, EC-29) |  |
| FR-30 | QA+ Focus is in the app-key field | Escape is pressed | The step applies from the field and the typed credential is discarded with the unmounted form (EC-14) |  |
| FR-31 | Settings open | The Back arrow is activated | The library shows at the same scroll position and focus is on `Settings` | |
| FR-31 | QA+ Library scrolled, Settings opened | Back arrow is activated | The scroll position is unchanged and focus is on the gear |  |
| FR-32 | Sub-page open | Escape is pressed once | Settings page shows, focus on the provider row; a second Escape shows the library with focus on `Settings` | |
| FR-32 | Sub-page open with a ConfirmDialog above it | Escape is pressed | Only the dialog closes; the sub-page stays | |
| FR-32 | The library with the cloud panel open | Escape is pressed | Only the panel closes | |
| FR-32 | QA+ A series folder and a View sheet are open in the library | Escape is pressed twice | The sheet closes first, then the folder (not DOM order) |  |
| FR-32 | QA+ Nothing open over the library | Escape is pressed | Nothing happens (EC-24) |  |
| FR-32 | QA+ The deepest state (sub-page, then a ConfirmDialog from Settings) | The full back sequence is run | 0 `dialog[open]` remain (NFR-06) |  |
| FR-33 | Back stack holds sub-page, Settings | The Android Back event is fed twice | The first pops to Settings, the second to the library; a third event is left to the host | |
| FR-33 | ConfirmDialog above Settings | The Android Back event is fed | Only the dialog closes | |
| FR-33 | QA+ Only Settings is open | The back listener state is read | It is registered (backNeeded true), and unregistered after the last layer closes |  |
| FR-33 | QA+ A connect is pending | The Android Back event is fed | Hold: no layer closes (EC-12) |  |
| FR-34 | ConfirmDialog opened from Disconnect | It is cancelled or closed | Focus is on the Disconnect button | |
| FR-34 | QA+ Disconnect failed | The dialog has closed | Focus is on Disconnect; after a success it is on the provider row (EC-07, EC-26) |  |
| FR-35 | Settings and sub-page in Paper, Night, E-ink | Computed styles are read | Chrome tokens only; in E-ink only black and white; targets >= `target.min` (48 px); rows use `radius.control`; no shadows, per bible §5, §8 and §11 | accessibility |
| FR-35 | Prefers-reduced-motion on | The page opens | No motion plays | |
| FR-35 | QA+ Settings, sub-page, dialog and cloud panel in Paper, Night and E-ink at 390 px | Axe and size checks run | 0 violations; targets at least 48 px; `chrome.focus` ring at least 3:1 per canon §11 and §8 |  |
| FR-35 | QA+ A download toast or error while Settings is open | It is raised | The notice shows inside the Settings dialog and Dismiss works per canon §6.7 (EC-17) |  |
| FR-36 | The catalogs | The strings test runs | Every new key exists in en and it with equal key sets and no markup | strings.test.ts |
| FR-36 | Source scan | The new files are searched | No hard-coded user-facing English in the new components | |
| FR-36 | QA+ The Italian catalog | The parity and plural tests run | Same keys as en, plural forms for 0, 1 and many, no markup, and an incomplete fixture catalog fails the check |  |
| FR-37 | The PR | The Italian keys are reviewed | The reviewer sign-off is recorded in the PR | |
| FR-37 | QA+ The pull request | Italian keys are changed | The translator sign-off is in the PR and no Italian value contains `TODO` or `[ASSUMED]` (process check, not automated) |  |
| FR-38 | The PR description | It is read at merge time | It names bible §5, §6.6, §6.8, the wiki pages used, the three settings mockups and a ui-designer audit result | |
| FR-38 | QA+ The ui-designer audit finds a blocking issue | The PR is prepared | The PR is not marked done; the audit result and named bible sections, wiki pages and mockups are in the description |  |
| FR-39 | The source tree | `CANON GAP` is searched in the sync UI files | 0 stale matches | |
| FR-39 | QA+ Other sync UI files | `CANON GAP` is searched | 0 matches in `SyncSettings.svelte`, `SyncStatus.svelte` and `RemoteCatalog.svelte`; new `CANON GAP` comments only where §6.1 lists one |  |

---

## 8. Open Questions

<!-- All agents may append to this section. No agent removes another's entries.
     Mark resolved items with [RESOLVED] and the resolution, do not delete them. -->

- [ ] **OQ-01** — [ASSUMED] Mockup divergence: the settings mockups show `Connected · folder Apps/minima`, a Removed books row and Disconnect placed after it. This slice follows the request: the Dropbox detail is `its own folder in Dropbox (Apps)` because the API exposes no app folder name; Removed books is hidden. The bible says a mockup wins over the bible text, so the mockups' sync part is a target for layout only. Gate 2 to confirm.
- [ ] **OQ-02** — [ASSUMED] WebDAV connected wording: `WebDAV` over `Connected · <destination>` with the destination shown as a readable name, not a raw `/` path. Exact copy to be fixed with the translator.
- [ ] **OQ-03** — [ASSUMED] State texts for unverified, failed, inactive retained and consent-outdated providers are not specified by the request; assumed short sentences (for example `Not verified`, `Needs attention`, `Not active`, `Needs permission again`) that never use `Connected`. Copy to be settled in the SettingsStrings group.
- [ ] **OQ-04** — [ASSUMED] `Last synchronized` format: `Today at HH:MM` for today and a localized short date and time otherwise (as the mockup shows `Today at 14:12`), using the device locale and 12/24-hour setting.
- [ ] **OQ-05** — [ASSUMED] Counts `N books, M not on this device` are taken from the library already held in the app (books known to the shelf), and the clause for M is shown also when M is 0 only if the architect finds it clearer; the acceptance rows tolerate either rendering of zero as long as plurals are right.
- [ ] **OQ-06** — [ASSUMED] Disconnect is shown on the Settings page whenever a provider is configured (any of the retained states), absent with none. The ConfirmDialog text names that the device stops syncing and that books and highlights already on this device stay. Exact copy to be fixed with the translator.
- [ ] **OQ-07** — [ASSUMED] Sub-page title is `Synchronization` with a Back action, following the SeriesFolder pattern.
- [ ] **OQ-08** — [ASSUMED] The cloud panel stays anchored under the header cloud icon as a small panel (not full screen); its geometry is for the architect and ui-designer, within bible §6.3.1 and §6.7.
- [ ] **OQ-09** — [ASSUMED] `SyncSettings.svelte` is left at or under 300 lines after the split (NFR-11); the limit is a judgement and the architect may set another bound.
- [ ] **OQ-10** — [ASSUMED] Opening Settings while a sync transition runs is allowed; only the setup actions are gated, as today by `syncTransition`.
- [ ] **OQ-11** — Architect review needed (assessment findings 1, 2, 8, 10, 11): one explicit back/layer stack in App (replacing the four mechanisms and DOM-order `goBack()`), the SyncSettings split into setup content, Settings rows and lifecycle hooks kept in App, a single `syncSettings.read()` owner, the e2e helper extraction (`openSyncSetup(page)`) done before moving the UI, and RemoteCatalog staying mounted while its parent moves into the cloud panel. These are design choices, deliberately not fixed in §2.
- [ ] **OQ-12** — Spec impact for the architect: this slice builds only part of UX-017 (Synchronization section, setup sub-page, Disconnect confirmation, preview sentence); the parent delta and bible §6.6 and §6.8 describe the full page. The architect decides whether §6.2 deltas are needed (for example the Disconnect confirmation, now stated in §6.8 as unconfirmed).
- [ ] **OQ-13** — Verification limits: Android Back and device WebView behaviour cannot be verified in Playwright and stay unverified; this slice must not claim them as verified.
- [ ] **OQ-14** — Vision check: no conflict with product-vision NG1 to NG3 found; recorded here for Gate 2. Scope growth of Settings (Obsidian and others) must be re-checked against NG3 and B1 in its own slice.

- [ ] **OQ-15** — [OQ-CANON-GAP] The §6.1 gaps (forward chevron, uppercase muted section label, two-line Row, danger text button, cloud-panel anatomy, Disconnect copy and the Dropbox wording) have no bible anchor, so the §7.3 rows for FR-08, FR-12, FR-16, FR-17 and FR-25 carry a CANON GAP comment and assert the mockup and token behaviour instead of an anchor. They become canon-anchored rows once the bible edit lands in the same PR. Not testability-blocking.
- [x] **OQ-16** — [RESOLVED 2026-12-23, owner at Gate 2: Disconnect shows only for an active provider (connected, needs-authorization, needs-approval), per AD-03 and EC-31; FR-16 reads accordingly.] [ASSUMED] FR-16 says Disconnect shows whenever a provider is configured, AD-03 says only for an active provider (connected, needs-authorization, needs-approval) and EC-31 hides it for failed and inactive rows. The tests follow AD-03 and EC-31. PM to confirm and, if FR-16 stands as written, the Disconnect-visibility case changes.
- [ ] **OQ-17** — [ASSUMED] The PM row for FR-13 (1 book, 0 not on this device) expects "no clause error"; AD-05 and EC-03 say the M clause is omitted when M is 0. Tests assert omission.
- [ ] **OQ-18** — Android Back is not pressable in Playwright. FR-33 and EC-25 are verified through the unit driver of `back-stack` and, only if the e2e native mock can fire the back-button callback, through one integration case. If neither is possible for the callback, FR-33 has unit coverage only. Device behaviour stays unverified (OQ-13). Not blocking.
- [ ] **OQ-19** — [ASSUMED] The five-close-path focus test (NFR-05) counts: Back arrow, Escape, Android Back step, dialog Cancel and dialog Escape. If the plan lists other paths the count changes.
- [ ] **OQ-20** — NFR-07 (Italian fits at 390 px and 200% text) cannot be asserted in e2e because `UI_LANGUAGE='en'` and the Italian catalog is not shown. Proposed: the ui-designer audit renders the Italian catalog once through a temporary local override and the result is recorded in the PR. Without that, NFR-07 is verified only by length review of the Italian strings. Testability-limited, not blocking.
- [ ] **OQ-21** — NFR-02 (p95 below 100 ms) is timing-based. CI variance can make it flaky, so it is reported as a measurement with a warning, not a hard failure. PM to confirm that is acceptable.
- [ ] **OQ-22** — NFR-11 says `SyncSettings.svelte` at most 300 lines [ASSUMED]; AD-08 sets 350. The source-policy test uses 350. PM and architect to align the NFR text.
- [ ] **OQ-23** — FR-37 and FR-38 are process requirements (translator review, ui-designer audit, named sources in the PR). They have checklist rows, not automated tests.
- [ ] **OQ-24** — Playwright WebKit is not a device WebView. Focus and `showModal` behaviour on iOS and Android WebView stay unverified and must not be reported as passed.
- [ ] **OQ-25** — Existing tests that must change with the move (not deleted): sync-settings tests that open the panel with `section[aria-label="Synchronization settings"]`, click `Close` or expect focus back on the cloud trigger after Escape (line ~509 now returns to the provider row), the preview test with the old sentence (line ~403), all Disconnect tests (now behind the dialog), and the locators in foreground-sync, foreground-projection, catalog-conflict, materialization-reviews, materialization-lifecycle, native-storage, accessibility and library-grid. Done through the shared helper first (§7.2 baseline).
- [ ] **OQ-26** — Components have no unit tests (no DOM, no Svelte test library in the repository). The order of Disconnect, Connect, Reauthorize and Switch lifecycle calls is therefore verified only by e2e call-order logs from the mocked native layer. Adding a component test dependency is out of scope for this slice; revisit if the e2e logs prove flaky.
- [ ] **OQ-27** — Playwright never runs the native side and the Rust code is untouched, so no Rust test is added. If the plan nevertheless changes native code, the command-count and registration tests must be extended and this strategy revisited.

Assessment reference: `docs/specs/sp-20261223-settings-page-sync-section-assessment/consolidated-inputs.md` ("Unified Spec Inputs").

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
