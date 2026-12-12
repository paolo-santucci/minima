# Sync settings UI — pre-implementation assessment

**Assessed revision:** `d12a2b8` (`feature/m1-locked-baseline`; only `AGENTS.md` dirty plus untracked agent-state dirs).
**Scope note:** the brief names `src/lib/components/`, which does not exist. The whole UI is `src/App.svelte` (313 lines), `src/RemoteCatalog.svelte` (127 lines), `src/style.css` (39 lines), `src/main.ts`. Requirements taken from `STATUS.yaml`, the parent LP spec (FR-06–09, FR-11, FR-25, NFR-11, §4) and the landed sync modules.
**Method:** static review only; no tests run. M1 evidence baseline (152 units, 12 Chromium/WebKit E2E, 22 Rust library tests at `60eca28`) cited as recorded, not re-verified.

**Summary:** The UI layer is small and has one good precedent for a transient native-only panel: `RemoteCatalog.svelte` owns its own open/busy/message state and receives narrow typed callbacks from `App.svelte`. The sync settings surface can reuse that shape, but must not copy three things: the credential-bearing session type, the global raw-error notice, and the `isTauri()`-hides-the-feature pattern.

## Findings

### Critical — conditions the M2 implementation must meet

**C1 — UI must not touch the existing credential-bearing session contract.**

`native-coordinator.ts:12-34` (`SyncSession` holds `token`/`authorization`), `native-http.ts:7-14,43-52`, `lib/storage.ts:76-102`. The only TS entry points into sync accept caller-provided scope and credentials; FR-06/FR-07 require the panel to send only non-secret setup inputs to new native commands and receive no credential material back.

Fix: add UI-facing native commands for read-config / approve / connect / cancel / disconnect with a discriminated result; the panel imports only that module. Keep `native-coordinator.ts` out of the UI import graph and add an explicit "not for UI" import-boundary note (or remove the exports in M2).

**C2 — Browser preview must disclose native-only sync; no existing pattern does.**

`App.svelte:258` renders `RemoteCatalog` only when `isTauri()`; `native-http.ts:10,44` throws in preview. Copying the conditional-hide pattern leaves browser users with no entry point and fails the M2 requirement that preview discloses native-only synchronization.

Fix: always render the library-level "Synchronization" entry; when the availability probe says no native host, show exactly that explanation and no credential fields. Add a Playwright test with no `isTauri` mock.

**C3 — No sanitized, categorized error contract exists.**

`App.svelte:48` (displays `e.message` in a global `role=alert` and `console.error`s it), `RemoteCatalog.svelte:31-33,56-57` (all failures collapsed to fixed strings), `sync/http.ts:23-27` ("Dropbox returned HTTP 401"), `sync_http.rs:195,213,231-238` (`Result<_, String>`). NFR-11 requires categorized, sanitized, actionable messages and FR-06 forbids credentials in logs.

Fix: new commands return a serializable error (`{ code: 'invalid-folder' | 'auth-required' | 'verification-failed' | 'secure-storage-unavailable' | 'cancelled' | 'denied' | 'unavailable'; message: string }`) with a native-authored sanitized message. The panel maps code to action, never logs the rejection object, shows errors inside the panel. Add a redaction test asserting the app key/password/token supplied never appears in DOM or console.

### Important

**I1 — Keep the new surface out of `App.svelte`.**

`App.svelte:20-45` (state), `250-259` (library), `281-307` (reader panels) already mix library, reader, panels, export and notices. Follow `RemoteCatalog.svelte:9-19,65-72`: a self-contained component with narrow typed props (`load`, `connect`, `cancel`, `disconnect`, `disabled`) owning `open`/`busy`/`message`. Create `src/SyncSettings.svelte` (flat `src/`, matching the existing layout). Do not extend the reader-only `panel` union (`App.svelte:33`).

**I2 — Sensitive-form accessibility and hygiene have no precedent.**

Panels are `<aside aria-label>` + `<h2>` + text "Close" (`App.svelte:281-307`) with global Escape (`241-245`); there is no focus move/return, `aria-expanded`, or password input. New form: wrap labels, `type="password"` + `autocomplete="off"`/`spellcheck="false"` for WebDAV password/token (app key is non-secret), move focus into the panel on open and back to the trigger on close, keep Escape semantics. Use `role="status"` for progress and a panel-scoped error region.

**I3 — Base CSS does not style form inputs for dark mode.**

`src/style.css:7` styles only `button, textarea`; `select` is scoped to `.typography` (line 38); dark theme at lines 5-6, 20-21. A new input would render with browser defaults and likely unreadable in `main.dark`. Fix: one small shared rule (`input, select { font: inherit; color: inherit; background: transparent; border: 1px solid #9997; }`) plus component-scoped layout; verify both themes.

**I4 — Long-running authorization vs. coarse `busy`.**

`App.svelte:26,258` + `RemoteCatalog.svelte:37,42,47` show the convention: App passes `disabled={busy || closingReader}`, component guards internally. If the panel joins the global `busy`, an OAuth/verification wait blocks import. Design: panel-local `busy` disables its own actions; App-level `disabled` covers only actual library mutations. Cancellation must be a second native command that resolves the pending connect invocation — there is no `@tauri-apps/api/event` usage anywhere, and M3's status machine is out of scope.

**I5 — Provider/platform capability discovery is ad hoc.**

`isTauri()` is called inline in render (`App.svelte:258`) while async capability probing exists for export (`obsidian-export.ts:7-9`). M2 must represent per-platform secure-storage `Unavailable` (Android gap). Return an availability/capability field from the native settings snapshot and render a disabled provider with its reason; do not infer capability from `isTauri()`.

**I6 — UI test coverage for sync controls is absent and the harness is thin.**

`npm test` is `vitest run src` (no jsdom, no component-test library); Playwright has 6 scenarios × Chromium/WebKit. `e2e/catalog-conflict.spec.ts:19-38` shows the proven native-mock pattern. Add: a pure `src/lib/sync/settings.ts` (form validation, code→message mapping) with unit tests; `e2e/sync-settings.spec.ts` for preview disclosure (no mock), invalid WebDAV URL, auth rejection → sanitized actionable message, connect/cancel, disconnect confirmation, and an assertion that `localStorage`/`sessionStorage` gain no credential key.

### Suggestions

- **S1** — Do not introduce a generic dialog/settings abstraction; reuse the `RemoteCatalog` shape, not a wrapper.
- **S2** — Keep the reading view minimal; sync is library-level only.
- **S3** — Follow project conventions: first-line `<!-- SPDX-License-Identifier: MPL-2.0 -->`, lowercase "minima", sentence-case labels, `<h2>` under the library `<h1>`, buttons + JS handlers (CSP sets `form-action 'none'`).

**What was done well**
- `RemoteCatalog.svelte` is a clean, self-contained transient native panel with narrow typed props and a `disabled` contract; four E2E scenarios exercise it.
- Existing accessibility baseline: `aria-label` on panels/toolbars, wrapping `<label>`s, `role="status"`/`role="alert"`, visible focus, no raw provider payloads echoed.
- `lib/storage.ts` centralizes native composition behind factories returning `undefined` outside Tauri; `sync/http.ts:8-21` documents the native transport contract inline.

**Verdict:** `APPROVE WITH NOTES`. Implementation should not begin until C1–C3 are written into the spec/plan as UI contracts.

## Spec Inputs

- **Components/files affected:** `src/App.svelte` (library-level entry + `disabled` wiring only); new `src/SyncSettings.svelte`; `src/style.css` (base input/dark-mode rule only); new `src/lib/sync/settings.ts` (types, validation, code→message mapping; no Svelte imports); `src/lib/storage.ts` (composition factory returning `undefined` in preview); `src-tauri/src/lib.rs:32` (register new commands); new Rust settings/credential module + provider table migration; tests `src/lib/sync/settings.test.ts`, `e2e/sync-settings.spec.ts`.
- **Patterns to follow:** `RemoteCatalog.svelte:9-19,22-43,65-72` (component owns open/busy/message/review state; App owns only visibility/serialization; load on explicit open, not at start); narrow typed props and discriminated result unions; `$state` for form fields, `$state.raw` only for a wholesale-replaced snapshot; panel-local `role="status"` progress and sanitized messages; scoped `<style>` with shared primitives in `style.css`; both themes verified; MPL SPDX header and TSDoc.
- **Anti-patterns to avoid:** hiding the feature when `!isTauri()`; `fail()` global notice + `console.error` for provider errors; caller-supplied `SyncScope`/`SyncSession` with credentials; `catch {}` collapsing credential-setup failures; extending the reader `panel` union.
- **Integration constraints:** `sync_http_request`/`sync_binary_request` must not be called by the UI; introduce the first typed error struct for the new commands; no event API, no opener/shell plugin, no secure-storage crate, no capabilities directory — OAuth launch, storage and callbacks are native-side; CSP `form-action 'none'` and `connect-src 'self'`/`ipc:` force all provider traffic through IPC.
- **Minimum read-only snapshot the UI needs:** `{ native: boolean; active: 'dropbox' | 'webdav' | null; dropbox: { appKey: string | null; authorized: boolean }; webdav: { folder: string | null; authMode: 'basic' | 'bearer' | null; verified: boolean } }` — never credentials. WebDAV setup input structured (`{ mode: 'basic'; username; password }` or `{ mode: 'bearer'; token }`). Scope guard: no last-success time, no status machine, no orchestration buttons, no switch UX (M3).
- **Tech debt:** `App.svelte` is a 313-line multi-responsibility composition root; no error taxonomy or redaction test; no platform-capability module; no Svelte component test harness; base styles omit form controls; `RemoteCatalog`'s `catch {}` and global-disabled coupling should not be copied blindly.
- **Test coverage baseline:** ~153 `it(` declarations across `src/**/*.test.ts`; M1 recorded 152 passing at `60eca28`. E2E: `catalog-conflict.spec.ts` (4) + `reader.spec.ts` (2) on Chromium and WebKit. No sync-settings or preview-fallback coverage. Required new coverage: unit tests for the pure settings module; E2E for preview disclosure, WebDAV invalid URL and auth rejection, connect/cancel, disconnect confirmation, no-secret-in-DOM/console/storage.
