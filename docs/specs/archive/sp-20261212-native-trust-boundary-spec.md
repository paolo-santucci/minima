> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Native trust boundary for synchronization

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 2
```

**Date**: 2026-12-12
**Authors**: sp-pm · sp-architect · sp-qa
**Approved by**: pending (Gate 2)
**Status**: archived
**Archived-date**: 2026-12-12
**Plan ref**: `${docs-root}/plans/sp-20261212-native-trust-boundary-plan.md`

---

## 1. Context & Problem

### 1.1 Current state

The assessed baseline is tracked HEAD `d12a2b8`, immediately after the M1 short plan was archived. M1 closed with committed lockfiles, a machine-checked evidence register and authored native lanes; installed Android, iOS and Flatpak smoke results are recorded as blocked, and CI evidence remains browser-simulation and Linux Rust library only. No installed native runtime has exercised synchronization.

The synchronization core is landed and should be preserved: the causal journal, deterministic merge, bounded compare-and-swap engine, Dropbox and WebDAV journal adapters, immutable publication transfer with SHA-256 identity, native JSON and binary transports, the SQLite outbox/capture path and the native coordinator composition. The problem is not the protocol. It is the trust boundary around it:

- **The transport is caller-scoped.** `sync_http_request` and `sync_binary_request` accept a caller-supplied `Scope {kind, folder}` and require a caller-supplied `Authorization` header (`src-tauri/src/sync_http.rs`, registered in `src-tauri/src/lib.rs`). The frontend `SyncScope` and `SyncSession` types (`src/lib/sync/native-http.ts`, `native-coordinator.ts`) carry folder and token/authorization from the WebView, and all four provider adapters construct credential headers. `docs/sync.md` states this explicitly: the caller supplies scope and authorization, and this is "protocol scoping, not a user-consent boundary."
- **No provider configuration or verification state exists.** There is no provider table, no approved destination, no approval timestamp and no verification status. Nothing can gate a production request on consent.
- **No secure credential storage exists.** There is no `SecretStore` abstraction, no keyring dependency and no platform credential implementation. `docs/sync.md` and `docs/sync-probes.md` record that OAuth PKCE and secure credential storage remain open and that no access tokens are stored.
- **No authorization lifecycle exists.** There is no PKCE flow, no loopback callback, no mobile URL scheme, no reauthorize, cancel or native disconnect path, and no sanitized error taxonomy for setup failures.
- **No conditional-semantics verification gate exists.** The probe semantics exist only in the development script `scripts/sync-probe.py`; nothing in the application verifies a provider before use, and `sync_http.rs` deliberately rejects the `PROPFIND`, `DELETE`, `delete_v2` and token-endpoint operations that verification and exchange require.
- **The installed Linux sandbox cannot run the flow as currently packaged.** The Flatpak manifest grants no network and no session bus, and `scripts/native/flatpak.sh` plus `scripts/native/flatpak.test.mjs` actively reject `--share=network`, `--socket=session-bus` and `--talk-name=*`.
- **Platform wiring is absent.** There is no `src-tauri/capabilities/` directory, no `src-tauri/Info.ios.plist`, no tracked Android manifest and no tracked mobile URL-scheme registration; `bundle.active` is false.
- **No settings surface exists.** There is no library-level synchronization entry, no form for provider selection or WebDAV folder approval, and browser preview hides native-only catalog functionality instead of disclosing that synchronization needs the native application.

The people affected are every user who configures Dropbox or WebDAV, every provider request issued on their behalf, security and release reviewers of gates `G4` and `G5`, Flatpak users, and the M3 implementers who consume the session contract. The gap is present for every production synchronization attempt and every review of the credential boundary.

### 1.2 Problem statement

The landed protocol is ready for a trusted session, but production authority is caller-owned. Enabling synchronization without this milestone would either preserve a WebView-accessible credential and destination bypass or ship an unverified provider connection, and the current Flatpak sandbox forbids the network and session-bus access the desktop flow requires. The milestone exists to move provider kind, approved destination and credentials into the trusted native layer, prove the boundary with automated tests, deliver real Dropbox and WebDAV authorization lifecycles and a conditional-semantics verification gate, and expose only the minimal setup surface needed to reach them.

This is parent `FR-06`–`FR-09` and the implementation portions of `MC-01`–`MC-03` of LP milestone 2; the live-probe clause of `MC-03` remains owner-gated (OQ-04). It is the prerequisite for M3 orchestration and status: no application-owned synchronization session, status machine, switch flow or activation UI is delivered here.

### 1.3 Opportunity

M2 is the cheapest point to reshape the sync IPC. Only `native-http.ts` calls the two caller-scoped commands, no App or e2e code imports the provider factories, and the existing validator, client limits and probe semantics can be reused rather than reinvented. The Linux, Apple and fail-closed credential branches, the host-independent PKCE core and the verification probe can all be tested on the current Linux runner with injected fakes, while the mobile wiring is authored truthfully and recorded as not compiled. Closing this boundary unblocks M3 and removes the largest open security finding behind `G4`/`G5`.

No product-vision canon exists at `${docs-root}/canon/product-vision.md`; alignment is assessed against the approved parent specification §2 goals and non-goals and the repository product scope in `AGENTS.md` (OQ-01). No UI design canon exists at `${docs-root}/canon/ui-design-bible.md`; the existing `src/style.css` and `RemoteCatalog.svelte` conventions remain the design baseline (OQ-02).

### 1.4 Scope boundary

**In scope**

- Removal of the caller-scoped transport (`sync_http_request`, `sync_binary_request`, native `Scope`, frontend `SyncScope`/`SyncSession`) and replacement with provider-scoped commands that reject caller-supplied `Authorization` and resolve kind, approved destination and credential natively.
- An additive `sync_provider` table with approval, verification and active state, one-active-provider enforcement and compare-and-swap transitions, plus native settings read/approve/connect/cancel/disconnect commands.
- A Rust `SecretStore` port with Linux Secret Service, Apple Keychain behind `cfg` and fail-closed `Unavailable` elsewhere, no plaintext fallback, called through `spawn_blocking` outside any provider-store lock.
- Dropbox authorization-code with PKCE S256 in the external system browser: host-independent PKCE/state/redirect core, fixed desktop loopback `127.0.0.1:53682`, mobile `minima://` deep link behind `cfg` (authored, not compiled here), single-use state, bounded exchange, refresh token in secure storage, access token in memory only, exactly-once completion and cancellation.
- WebDAV setup against an existing HTTPS folder verified by authenticated `PROPFIND`, with Basic or Bearer credentials and refusal of userinfo, query, fragment and control characters.
- A native conditional-semantics verification step against an isolated `minima-probe` object (create-only write, readback, strong ETag/revision, conditional update, stale-token rejection, cleanup on every path) that disables the provider on failure.
- Typed sanitized `{code, message}` errors on the new surface and a session generation that invalidates stale coordinators natively.
- A minimal transient library-level settings surface (`src/SyncSettings.svelte`, `src/lib/sync/provider-session.ts`, pure `src/lib/sync/settings.ts`) with provider choice, Dropbox app key, connect/reauthorize/cancel/disconnect, WebDAV folder with Basic/Bearer, sanitized messages and a browser-preview native-only disclosure.
- Packaging and configuration: exactly three new Flatpak grants with positive validator tests and retained rejections, `src-tauri/capabilities/default.json`, `src-tauri/Info.ios.plist`, an Android `minima` intent-filter, and `scripts/native-config.test.mjs`.
- Both lockfiles, `docs/sync.md`, `docs/sync-probes.md`, `docs/architecture.md`, `docs/development.md`, and evidence-register rows limited to `landed-component` and `source-review`.

**Out of scope**

- **M3 work:** the application-owned synchronization session, bounded capture drain, status state machine, last-success reporting, orchestration controls and the provider switch UX. Parent `FR-10`–`FR-12` and `FR-25` are not delivered here; the `active` column and state snapshot exist only to gate native requests.
- **Frame-level capability isolation** of publication frames (parent `NFR-02`), reserved for M5.
- **Live provider probes, installed-runtime acceptance and release-gate closure.** Owner authorization, real accounts/folders, signing and store submission remain owner actions; M2 evidence stays at `landed-component` or `source-review` with `provider: n/a` (OQ-04).
- **A desktop deep-link scheme.** Desktop uses loopback only; no `.desktop` handler or single-instance requirement is added.
- **Repo-wide clippy and rustfmt clean-up.** Only changed files are formatted; the pre-existing `cargo fmt --check` failure is not repaired here.
- DRM, additional providers, simultaneous multi-provider sync, automatic background synchronization, additional Linux package formats, and adoption of proposed performance thresholds.

A requirement in this document is not evidence. The verification gate and the platform limits above are delivered as authored or landed components; they do not claim an installed or live result.

---

## 2. Functional Requirements

Parent traceability: parent `FR-06` decomposes into FR-01–FR-05; parent `FR-07` into FR-06–FR-14; parent `FR-08` into FR-15–FR-23; parent `FR-09` into FR-24–FR-26. FR-27–FR-38 are the milestone-requested settings, packaging, configuration, lockfile, documentation and evidence deliverables that make those four FRs reachable and reviewable. No FR below introduces scope outside parent `FR-06`–`FR-09` or the approved milestone brief.

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | The native layer exposes one `SecretStore` port with store, load and delete operations keyed by provider kind, returning a discriminated outcome that distinguishes an absent credential from `Unavailable`, `Denied` and a backend failure. | Must |
| FR-02 | The port is implemented with Linux Secret Service on Linux, Apple Keychain behind Apple `cfg`, and a fail-closed `Unavailable` result on every other target, with no plaintext file, SQLite or environment fallback on any path. | Must |
| FR-03 | The application starts and completes non-credential commands when no credential backend is available, and a credential-dependent command returns `secure-storage-unavailable` at command time instead of failing setup. | Must |
| FR-04 | A Dropbox refresh token is persisted only in the SecretStore and its access token exists only in native process memory, with neither value present in an IPC response or frontend type. | Must |
| FR-05 | No new command response, serialized error, log line, DOM node or browser storage entry contains a token, password, authorization header or keyring identifier, and provider error bodies are never forwarded to the UI. | Must |
| FR-06 | The caller-scoped `sync_http_request` and `sync_binary_request` commands, the native `Scope` type and the frontend `SyncScope` and `SyncSession` types are removed, and the four provider adapters accept no credential parameter and construct no authorization header. | Must |
| FR-07 | The native layer exposes provider-scoped request commands that take a provider id plus the request, reject a caller-supplied `Authorization` header with a distinct typed code, and synthesize the credential header natively only after URL, method and conditional validation. | Must |
| FR-08 | The provider-scoped commands resolve provider kind, approved destination and credential from native storage, and compare an adapter-supplied destination hint exactly against the approved value before injecting any credential, returning `destination-mismatch` otherwise. | Must |
| FR-09 | One native `validate_destination(kind, raw)` policy produces the canonical destination stored at approval and used at resolution, rejecting userinfo, query, fragment, control characters, traversal, backslash and a Dropbox folder without the required leading slash with the same typed code on both paths. | Must |
| FR-10 | A journal or publication request performs no provider I/O unless the provider record is approved, active and verified and a credential is stored, returning the corresponding typed state code instead. | Must |
| FR-11 | An additive `sync_provider` table stores `kind`, `destination`, `approved_at`, `verification`, `active` and `app_key` with kind/verification/active CHECK constraints, a partial unique index permitting at most one active row, and no secret column [ASSUMED: exact DDL types and owning store are architect-owned, OQ-17]. | Must |
| FR-12 | Approval, verification and activation transitions compare-and-swap on an expected prior state inside one IMMEDIATE transaction and return false on contention, with approval resetting `verification='unverified', active=0`, successful verification persisting `verified, active=1`, and failed verification persisting `failed, active=0` [ASSUMED: successful verification activates the provider, OQ-11]. | Must |
| FR-13 | Every command on the new surface returns a serde-tagged `{code, message}` error from a closed enum with native-authored sanitized text, and the TypeScript union fails closed on an unknown code. | Must |
| FR-14 | A connect command returns a session generation, every provider request carries it, disconnect and reauthorize increment it, and a request with a stale or fabricated generation is rejected natively before credential resolution with zero provider I/O [ASSUMED: the generation is in-memory native state, OQ-10]. | Must |
| FR-15 | The Dropbox authorization-code flow uses PKCE S256 with 32 random bytes for state and verifier, the stored app key, exactly one pending flow, and a single-use state value compared before consumption. | Must |
| FR-16 | The PKCE, redirect-URI and state lifecycle logic lives in a host-independent module that compiles and unit-tests on Linux without a Tauri app, loopback listener, browser or platform API. | Must |
| FR-17 | On desktop the authorization callback is served on a pre-bound fixed `127.0.0.1:53682` loopback listener that accepts at most one request on the exact callback path with a bounded parse and timeout, opens the external system browser only after a successful bind, and returns `port-unavailable` without opening the browser when the bind fails [ASSUMED: 300 s callback timeout, OQ-08]. | Must |
| FR-18 | The authorization code exchange uses the fixed redirect URI and a dedicated bounded client (HTTPS only, no redirects, reply ≤64 KiB, no client secret), maps a token-endpoint 401/403 to `reauthorization-required`, and never logs or returns a token [ASSUMED: 64 KiB reply bound, OQ-08]. | Must |
| FR-19 | The Dropbox callback completes exactly once, rejects `error` responses, wrong states and duplicate callbacks without a second token exchange, drops the verifier after use, and resolves a cancel command as `cancelled` while closing the listener. | Must |
| FR-20 | A `minima://` deep-link callback adapter is authored only for mobile builds behind `cfg` and recorded as authored-not-compiled, while desktop builds register no deep-link scheme or plugin. | Must |
| FR-21 | WebDAV setup accepts only an existing HTTPS folder whose authenticated PROPFIND returns 207 using a Basic or Bearer credential, and refuses a URL containing userinfo, query, fragment or control characters [ASSUMED: 207-only acceptance and no custom-CA support, OQ-09]. | Must |
| FR-22 | The WebDAV password or bearer token crosses IPC once as a transient setup input, is written directly to the SecretStore, and is never persisted in frontend storage, echoed in a response or retained in provider configuration. | Must |
| FR-23 | Reauthorize replaces the stored credential and resets verification and active through the CAS transition, while disconnect deletes the credential entry, clears the active flag and leaves the library, reading state and notes unchanged [ASSUMED: a failed or cancelled reauthorize keeps the previous credential and state, OQ-16]. | Must |
| FR-24 | Provider verification writes and reads back only an isolated `minima-probe-<32 hex>` object with create-only semantics, checks a strong ETag or revision, performs a conditional update, proves stale-token rejection with 412/409, and removes the object on every exit path including timeout and failure [ASSUMED: Depth 0 PROPFIND and 32 lowercase hex, OQ-08]. | Must |
| FR-25 | A native-only request builder permits the PROPFIND, DELETE, `delete_v2` and probe-object operations that verification and token exchange require, while the caller-facing transport keeps rejecting those operations and its allowlist remains unchanged. | Must |
| FR-26 | A failed verification persists `failed, active=0` in one transaction and leaves the provider disabled with a `verification-failed` outcome on later sync requests, and no failure path relaxes the conditions or records `verified`. | Must |
| FR-27 | The transient library-level `src/SyncSettings.svelte` surface provides provider choice, Dropbox app key entry, connect, reauthorize, cancel and disconnect, WebDAV folder entry with Basic or Bearer selection, and sanitized status, without any status-machine, orchestration or switch control reserved for M3 [ASSUMED: panel placement and copy follow the existing `RemoteCatalog.svelte` pattern, OQ-02]. | Must |
| FR-28 | The synchronization entry is always rendered in the library, and in a non-native browser preview it discloses that synchronization requires the native application, shows no credential fields and performs no `invoke` call. | Must |
| FR-29 | `src/lib/sync/provider-session.ts` is the single typed IPC gate for the settings surface, returns `unavailable` with a preview reason outside Tauri, and no other UI module reaches a sync command or holds credential state. | Must |
| FR-30 | A pure `src/lib/sync/settings.ts` module validates WebDAV folder and credential input and maps error codes to sanitized user-facing messages, with no Svelte, Tauri, SQLite or provider dependency. | Must |
| FR-31 | The settings surface uses password inputs with autocomplete disabled, moves focus into the panel on open and back to the trigger on close, announces progress through a panel-scoped `role=status`, reports errors through a panel-scoped alert region, and preserves Escape-to-close. | Must |
| FR-32 | The Flatpak manifest grants exactly `--share=network`, `--socket=session-bus` and `--talk-name=org.freedesktop.secrets` in addition to the existing four grants, `scripts/native/flatpak.sh` allows only those three new grants, one positive validator test per grant passes, and every other rejection remains [ASSUMED: "exactly" means three new grants on top of the existing four, OQ-05]. | Must |
| FR-33 | The repository contains `src-tauri/capabilities/default.json` granting `core:default` scoped to the `main` window, with no app-level `permissions/` manifest. | Must |
| FR-34 | The repository contains `src-tauri/Info.ios.plist` with a `CFBundleURLTypes` entry for the `minima` scheme and an Android manifest intent-filter for the same scheme, both recorded as authored-not-compiled [ASSUMED: the Android manifest is tracked or deterministically generated, OQ-06]. | Must |
| FR-35 | `scripts/native-config.test.mjs` parses the Tauri config, iOS plist, Android manifest, Cargo manifest and capability file and asserts one `minima` scheme occurrence per platform, no client secret field, no JS-exposed secret-bearing command and `bundle.active` remaining false. | Must |
| FR-36 | `package-lock.json` and `src-tauri/Cargo.lock` are updated with every new dependency, and the locked `npm ci`, `cargo fetch --locked` and `cargo test --lib --locked` paths succeed from a clean checkout [ASSUMED: dependency fetch and Flatpak cache re-provisioning can be blocked in this environment and is recorded, not claimed, OQ-14]. | Must |
| FR-37 | `docs/sync.md`, `docs/sync-probes.md`, `docs/architecture.md` and `docs/development.md` describe the native-owned provider session, SecretStore port, PKCE and WebDAV setup, verification gate and validation levels in the same commit, with no stale caller-auth or unimplemented-PKCE statement. | Must |
| FR-38 | The evidence register records this milestone only as `landed-component` or `source-review` rows bound to the implementation commit with `provider: n/a`, and no row claims an installed, mobile-compiled or live-provider check [ASSUMED: existing register tiers and validator, OQ-04]. | Must |

Priority key — **Must**: blocks acceptance. **Should**: included if it does not jeopardise the deadline. **Could**: deferred unless trivial.

---

## 3. Non-Functional Requirements

Parent mapping: NFR-01 corresponds to parent `NFR-01` (credential and log hygiene); NFR-02 and NFR-03 sharpen the parent security and robustness constraints for the new commands; NFR-04 corresponds to parent `NFR-05` (no committed data loss under failure); NFR-05 corresponds to parent `NFR-12` (portability and truthful platform claims); NFR-06 corresponds to parent `NFR-11` (categorized sanitized failures); NFR-07 corresponds to parent `NFR-10` (maintainability and complexity); NFR-08 corresponds to parent `NFR-09` (reproducibility); NFR-09 corresponds to parent `NFR-06` (accessibility); NFR-10 corresponds to parent `NFR-04` (privacy and no telemetry). Parent `NFR-02` (publication-frame isolation) is not carried by this milestone and is recorded in §8.

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Security | New command responses, serialized errors, logs, rendered DOM and browser storage never contain a token, password, authorization header or keyring identifier, and provider error bodies are not forwarded to the UI. | Redaction test across every new command and the settings panel: 0 credential substrings in IPC, errors, logs, DOM, `localStorage` and `sessionStorage`; 100% of error messages native-authored. |
| NFR-02 | Responsiveness | Provider-store locks cover only short read and transition scopes, and credential-backend calls execute on the blocking pool without a store guard. | Source review and test: 0 lock guards held across `await`, credential or network calls; with a fake `SecretStore` that blocks 10 s, an unrelated provider-status command completes in ≤100 ms. |
| NFR-03 | Robustness | Authorization and verification traffic is bounded and fails closed instead of hanging, unbounded-reading or retrying forever. | Callback wait ≤300 s; callback request line ≤8 KiB; token reply ≤64 KiB; probe reply ≤64 KiB; connect 10 s and total 60 s client timeouts; cleanup ≤2 attempts; each bound has a test. |
| NFR-04 | Reliability | Approval, verification and disconnect transitions never leave partial state, and the one-active-provider invariant holds under contention. | 100% of injected-failure cases roll back to the previous row; two concurrent approvals produce 1 success and 1 CAS false; 0 observed states with two active rows. |
| NFR-05 | Portability | Host-independent authorization logic runs on Linux, platform shells are `cfg`-gated, and unexecuted mobile or desktop-deep-link wiring is never reported as compiled or executed. | 100% of PKCE/state/redirect tests execute in `cargo test --lib` on Linux; 0 evidence rows claim mobile compilation or device execution; 0 desktop deep-link registrations; 3 credential paths mapped (Linux Secret Service, Apple Keychain, fail-closed `Unavailable`). |
| NFR-06 | Observability | Every new command returns the closed tagged error/outcome taxonomy with sanitized, actionable text. | 100% of new commands in the error matrix return `{code, message}`; 0 raw provider bodies or secrets in messages; 1 shared TypeScript union; unknown code fails closed. |
| NFR-07 | Maintainability | Each new capability is a focused module with a narrow interface; pure settings and domain code stay free of Svelte, Tauri, SQLite and provider SDKs; changed files stay within repository complexity and formatting rules. | 0 prohibited imports in `settings.ts` and `provider-session.ts`; one job per new Rust module; ≤500 aggregate cyclomatic complexity per handwritten file; 100% of changed Rust files pass `rustfmt`. |
| NFR-08 | Reproducibility | Both lockfiles are committed and used by install, fetch, test and build paths, with no unlocked resolution added by this milestone. | 2 lockfiles updated and tracked; 100% of install/build/test steps use `npm ci` or `--locked`; clean-checkout locked fetch succeeds. |
| NFR-09 | Accessibility | The settings surface is keyboard and screen-reader operable with labelled fields, visible focus, panel-scoped announcements and no focus trap. | 100% of fields have programmatic labels; focus enters the panel and returns to the trigger in 100% of open/close runs; 0 keyboard traps; both themes render form controls through the shared base rule. |
| NFR-10 | Privacy | No telemetry, background scheduling or unsolicited network activity is introduced, and provider traffic occurs only for an explicit user authorization, verification or request. | 0 network requests on startup or panel open in tests; dependency review finds no analytics SDK; verification creates and deletes only the isolated probe object. |

---

## 4. Architecture Overview

<!-- OWNER: sp-architect. Do not modify sections 1, 2, 3, 7, 8. -->

<!-- CANON ABSENT — no ${docs-root}/canon/ui-design-bible.md exists (OQ-02).
     Components are therefore named with their existing repository identifiers and §6.1
     uses feature-intrinsic UI states; canon component/state/token assertions are deferred
     until canon bootstrap rather than invented. -->

### 4.1 Components involved

The landed journal, reconciliation, compare-and-swap, publication-transfer and SQLite snapshot code is reused unchanged. The trust boundary is moved, not rebuilt: the caller-scoped transport is deleted, and a native provider store, credential port, authorization module and verification probe are introduced around the existing validator and client limits.

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| `src-tauri/src/sync_provider.rs` | New | Owns `sync_provider` persistence and the lifecycle commands: read snapshot, approval/verification/activation compare-and-swap transitions, connect (composing `sync_auth` and `sync_verify`), reauthorize, cancel and disconnect. It never holds a store lock across credential, loopback or network work. |
| `src-tauri/src/sync_provider_schema.sql` | New | Additive `sync_provider` DDL, kind/verification/active CHECK constraints, `active = 1 ⇒ verified` invariant and the partial unique index permitting one active row. Included by `SyncProviderStore::initialize` inside one IMMEDIATE transaction. |
| `src-tauri/src/sync_secret.rs` | New | The `SecretStore` port (store/load/delete keyed by provider kind) with a versioned credential encoding, Linux Secret Service implementation, Apple Keychain behind Apple `cfg`, fail-closed `Unavailable` elsewhere and an in-memory fake for tests. Blocking backend calls run through `spawn_blocking` with a wait bound. |
| `src-tauri/src/sync_auth.rs` | New | The authorization module shell: the desktop `127.0.0.1:53682` loopback listener (bind before browser, single accept, 8 KiB request-line bound, 300 s timeout, cancel), external browser launch, the dedicated bounded token-exchange client and the in-memory Dropbox access-token cache. The `minima://` callback adapter is compiled only for mobile targets and is recorded as authored-not-compiled. |
| `src-tauri/src/sync_auth/core.rs` | New | The host-independent core of the same module: PKCE S256 (32 random bytes for state and verifier), authorization-URL construction, redirect and callback parsing, single-use state, error mapping and token-response parsing. Portable dependencies only — no Tauri app, loopback, browser or platform API — so it unit-tests in `cargo test --lib` on Linux. |
| `src-tauri/src/sync_verify.rs` | New | The conditional-semantics probe: create-only write of `minima-probe-<32 lowercase hex>`, readback, strong ETag/revision check, conditional update, stale-token rejection (412/409) and cleanup on every exit path with at most two attempts. |
| `src-tauri/src/sync_http.rs` | Existing, modified | Keeps the caller-facing URL/method/header/conditional allowlist and client limits byte-for-byte (the authorization value becomes a native parameter instead of a caller header); deletes `sync_http_request`/`sync_binary_request` and the IPC-deserialized `Scope`; exposes `sync_provider_request`/`sync_provider_binary`; adds the native-only request builder used by verification (PROPFIND, probe PUT/GET/DELETE, Dropbox probe download/upload/`delete_v2`) and the native destination policy shared by approval and resolution. |
| `src-tauri/src/lib.rs` | Existing, modified | Registers the provider store, secret-store handle, session counter and auth-flow state; removes the two caller-scoped commands from `generate_handler!` and registers the seven new commands. |
| `src-tauri/src/sync_store.rs` | Existing, unchanged | Journal snapshot/outbox persistence and its CAS contract are untouched; provider configuration is a separate store, not a new responsibility inside this file. |
| `src-tauri/Cargo.toml` + `Cargo.lock` | Existing, modified | Target-scoped additions only: Linux Secret Service, Apple Keychain under Apple `cfg`, mobile deep-link support under mobile `cfg`, a desktop browser opener. Crate selection is proven by a spike (OQ-07); both lockfiles are updated in the first wave. |
| `src/lib/sync/provider-session.ts` | New | The single typed IPC gate for the settings surface: availability, snapshot/connect/reauthorize/cancel/disconnect, the shared `SyncErrorCode` union, `ProviderSession` and `ProviderRecord` types. Returns `unavailable` with `browser-preview` outside Tauri and performs no `invoke` there. |
| `src/lib/sync/settings.ts` | New | Pure setup-input validation (WebDAV folder and credential form) and error-code→sanitized-message mapping. No Svelte, Tauri, SQLite or provider import. |
| `src/SyncSettings.svelte` | New | The transient library-level panel: provider choice, Dropbox app key, WebDAV folder with Basic/Bearer, connect/reauthorize/cancel/disconnect, sanitized status, preview disclosure, panel-scoped `role="status"`/alert regions, focus move and return, Escape-to-close. Owns its open/busy/message state; no status machine or orchestration control. |
| `src/lib/sync/native-http.ts` | Existing, modified | `SyncScope` deleted; transports take a non-secret `ProviderSession` and the canonical destination hint and invoke the new provider-scoped commands. The binary codec is unchanged. No `isTauri()` branch remains; the gate decides availability. |
| `src/lib/sync/native-coordinator.ts` | Existing, modified | `SyncSession` deleted; composition accepts a `ProviderSession`; provider constructors no longer receive credentials. |
| `src/lib/sync/dropbox.ts`, `webdav.ts`, `publication-providers.ts` | Existing, modified | Credential parameters and `Authorization` construction removed; path derivation, conditional headers and response parsing are preserved byte-for-byte. |
| `src/lib/storage.ts` | Existing, unchanged | Its selected-download composition already takes a `read` callback, so the `ProviderSession`-based composition stays in `native-coordinator.ts`; no credential or sync-transport import enters this module. |
| `src/App.svelte` | Existing, modified | Renders `SyncSettings` unconditionally in the library; no `isTauri()` hide and no reader-panel union change. |
| `src/style.css` | Existing, modified | One shared base rule for `input`/`select` in both themes; no redesign. |
| `e2e/catalog-conflict.spec.ts` + new `e2e/sync-settings.spec.ts` | Existing, modified / New | The native mock switch recognises only the new command names and throws on the removed ones; the new spec covers preview disclosure, invalid input, sanitized rejection, connect/cancel, disconnect and storage hygiene. |
| `packaging/flatpak/com.paolosantucci.minima.yml` | Existing, modified | Adds exactly three finish-args on top of the existing four: `--share=network`, `--socket=session-bus`, `--talk-name=org.freedesktop.secrets`. |
| `scripts/native/flatpak.sh` + `scripts/native/flatpak.test.mjs` | Existing, modified | Validator allows only those three new grants, keeps every other rejection, and adds one positive test per grant plus retained negative tests. |
| `src-tauri/capabilities/default.json` | New | `core:default` scoped to the `main` window; no app-level `permissions/` manifest, so `has_app_acl` is not flipped. |
| `src-tauri/Info.ios.plist` | New | `CFBundleURLTypes` with exactly one `minima` scheme; merged by Tauri at iOS build time and recorded as authored-not-compiled. |
| `src-tauri/mobile/android-intent-filter.xml` | New | The reviewed manifest fragment declaring the `minima` VIEW/BROWSABLE intent-filter; `scripts/native/android.sh` merges it into a generated project idempotently on a prepared host. A partial generated project is not committed. |
| `scripts/native/android.sh` | Existing, modified | Adds the idempotent fragment merge after `android init`; authored, not executed here. |
| `scripts/native-config.test.mjs` | New | Host-independent consistency test over `tauri.conf.json`, `Info.ios.plist`, the Android fragment, `Cargo.toml`, `capabilities/default.json` and the generated handler list. |
| `src-tauri/tauri.conf.json` | Existing, unchanged | Remains without a desktop deep-link scheme or plugin and with `bundle.active: false`; the tooling test pins both invariants. |

### 4.2 Component interactions

Dropbox connect and the verification gate. Approval, credential persistence and activation are CAS transitions inside `sync_provider.rs`; the probe runs with the credential value in memory before a Dropbox refresh token is committed to secure storage.

```mermaid
sequenceDiagram
    participant UI as SyncSettings.svelte
    participant Gate as provider-session.ts
    participant Provider as sync_provider.rs
    participant Auth as sync_auth.rs
    participant Verify as sync_verify.rs
    participant Secret as sync_secret.rs
    participant Store as SyncProviderStore
    participant Browser as System browser
    participant Api as Dropbox or WebDAV

    UI->>Gate: connect(input)
    Gate->>Provider: connect_sync_provider(input)
    Provider->>Provider: validate_destination and setup input
    alt Dropbox
        Provider->>Store: CAS approval to unverified and inactive
        Provider->>Auth: begin PKCE flow
        Auth->>Auth: bind 127.0.0.1:53682 and generate state and verifier
        Auth->>Browser: open authorization URL after bind
        Browser->>Auth: GET callback with code and state
        Auth->>Api: bounded token exchange
        Auth-->>Provider: refresh token and access token in native memory
        Provider->>Verify: verify with access token
    else WebDAV
        Provider->>Api: authenticated PROPFIND Depth 0
        Provider->>Store: CAS approval to unverified and inactive
        Provider->>Secret: store WebDAV credential after 207
        Provider->>Verify: verify with credential
    end
    Verify->>Api: create, read back, conditional update, stale update, delete probe
    Verify-->>Provider: conditional semantics confirmed
    Note over Provider,Secret: Dropbox only — commit the refresh token after verification
    Provider->>Secret: store Dropbox refresh token
    Provider->>Store: CAS verified and active
    Provider-->>Gate: ProviderSession
    Gate-->>UI: ok with session and canonical destination
```

Provider-scoped request resolution. The caller never supplies a credential; the command rejects one, validates the session, destination and request policy natively with no credential present, then loads the credential and synthesises exactly one header before sending.

```mermaid
sequenceDiagram
    participant Adapter as journal or publication adapter
    participant Transport as native-http.ts
    participant Http as sync_http.rs
    participant Store as SyncProviderStore
    participant Secret as sync_secret.rs
    participant Auth as sync_auth.rs
    participant Api as provider

    Adapter->>Transport: header-free request
    Transport->>Http: sync_provider_request with kind, session, destination, request
    Http->>Http: reject caller authorization
    Http->>Http: validate session generation
    Http->>Store: read provider row under a short lock
    Store-->>Http: approved, verified, active, stored destination
    Http->>Http: compare destination hint exactly
    Http->>Http: validate URL, method, headers and conditional headers
    Http->>Secret: load credential on the blocking pool
    Secret-->>Http: credential or typed absence
    alt Dropbox access token absent or expired
        Http->>Auth: refresh with stored refresh token
        Auth-->>Http: access token in memory
    end
    Http->>Http: synthesize exactly one Authorization header and re-check session
    Http->>Api: bounded HTTPS request
    Api-->>Http: status, allowlisted headers, bounded body
    Http-->>Transport: response or typed sanitized error
```

### 4.3 Data flow

**Trust boundary.** Everything that crosses IPC is non-secret: provider kind, canonical destination, app key, WebDAV setup input on its single transit, session generation and the request envelope. Credentials live only in the native process and the platform credential backend. A Dropbox refresh token is written only to `SecretStore`; its access token lives in an in-memory native cache and is never serialized, logged or returned. No command response, error, log line or frontend type carries a token, password or authorization value.

**Setup flow.** The panel sends `connect_sync_provider` with the setup input. Native validates the destination with the same `validate_destination(kind, raw)` function used later for resolution, performs the kind-specific approval, then proves the credential with the conditional-semantics probe before persisting activation. For Dropbox the approval stores kind, destination and the non-secret app key, then the PKCE flow runs: one pending flow, pre-bound `127.0.0.1:53682`, external browser, single bounded callback read, single-use state, bounded token exchange and a dropped verifier. For WebDAV the transient credential is used for the authenticated `PROPFIND` (Depth 0, 207 only) before it is written to `SecretStore`, and the probe then proves create-only, strong-validator and stale-rejection behaviour. TLS certificate verification stays enabled; no private-CA or client-certificate handling is added (OQ-09). The token exchange is a PKCE public-client flow with no client secret sent or stored. Reauthorize repeats the same steps against a new credential and commits nothing unless authorization and verification both succeed; the previous credential and row state survive a failure or cancellation.

**Request flow.** `sync_provider_request` and `sync_provider_binary` receive only `{kind, session, destination, request}`. Native rejects a caller-supplied `authorization` header first, validates the in-memory session generation, reads the provider row under a short store lock, requires approved + verified + active, compares the destination hint exactly against the stored canonical value, and validates the request policy (URL, method, header allowlist, conditional headers and bodies) with no credential present. Only then does it load the credential on the blocking pool with no lock held, re-checks the session generation, and synthesizes exactly one `Authorization` header (Basic or Bearer, marked sensitive) whose scheme the validated provider kind permits. The request is sent through the existing HTTPS-only, no-redirect, bounded client, so an invalid request performs no keyring or provider I/O. A 401/403 from the provider is mapped to `reauthorization-required` without a body; other provider statuses return the existing bounded `{status, headers, body}` response that the adapters parse for protocol outcomes (Dropbox path/not-found, path/conflict, WebDAV 404/412). The settings surface never receives that response.

**Persistence and locking.** `SyncProviderStore` opens its own connection to the same `minima.sqlite3`, sets the same `busy_timeout`, and creates the additive table and index inside one IMMEDIATE transaction at open. Approval, verification success and verification failure each read the expected prior row and update it with a compare-and-swap inside an IMMEDIATE transaction; a zero-row update rolls back and reports `contention`. The partial unique index is the final authority on "at most one active provider". Commands acquire at most one of the provider-store, session-counter and auth-flow locks at a time, release it before any `.await`, `spawn_blocking` or network call, and re-check the session generation after credential load to close the reauthorize race.

**Session generation.** Native holds a monotonic in-memory generation. A successful connect or reauthorize activation returns it; disconnect increments it; a failed or cancelled reauthorize leaves it unchanged so the previous working session keeps its validity. Every provider request must present the current value, and stale or fabricated values are rejected before credential resolution and before any provider I/O. The generation is not persisted: M2 has no orchestration state, and a process restart requires a new connect.

**Packaging path.** Inside the Flatpak sandbox, `--share=network` makes the host loopback reachable by the external browser for the `127.0.0.1:53682` callback, and `--socket=session-bus` with `--talk-name=org.freedesktop.secrets` reaches the Secret Service. The three grants are the minimum for the desktop flow; system bus, host filesystem, `--device=all`, own-name, allow and persist remain rejected by the validator. Without a usable backend, setup still starts and credential-dependent commands fail closed with `secure-storage-unavailable`.

**Mobile path.** PKCE, redirect, callback parsing, state and error mapping in `sync_auth/core.rs` compile and unit-test on Linux as host-independent code. The `minima://` adapter, `Info.ios.plist`, the Android fragment and the mobile deep-link dependency are authored behind `cfg` and recorded as authored-not-compiled; Android credential storage returns `Unavailable` in M2 and no device or mobile-compile claim is made. Desktop registers no deep-link scheme.

**UI path.** `SyncSettings.svelte` imports only `provider-session.ts` and `settings.ts`. `native-http.ts`, `native-coordinator.ts` and `storage.ts` are composition modules, not UI: `native-http.ts` is reachable only through a session obtained from `provider-session.ts`, `storage.ts` already takes a read callback, and no component imports `native-coordinator.ts`. The UI import graph therefore reaches a sync command only through `provider-session.ts`, and none of these modules holds credential state. Outside Tauri the gate returns `unavailable` with `browser-preview`, the panel discloses that synchronization needs the native application and renders no credential fields.

---

## 5. API / Contracts / Data Model

<!-- OWNER: sp-architect. -->

### 5.1 New or changed API endpoints

No new HTTP endpoint is exposed by minima. Provider traffic stays native; the WebView keeps its existing CSP with no provider origin in `connect-src` and `form-action 'none'`. The shared boundary is the typed Tauri IPC command set, the closed error taxonomy and the frontend contract below. Command names are architect-owned (OQ-13) and replace, never shadow, the caller-scoped transport.

**Removed IPC and types (breaking).**

- Commands `sync_http_request` and `sync_binary_request` are deleted from `generate_handler!`; only `native-http.ts` called them.
- The IPC-deserialized native `Scope` and the TypeScript `SyncScope` and `SyncSession` are deleted. `validate_for` keeps its URL/method/header/conditional rules and receives a native-only resolved endpoint; its authorization value is passed natively and is never read from a caller header.

**Rust error contract (closed).** Every command on the new surface returns `Result<T, SyncError>`, serialized as `{code, message}`. The message is a native-authored constant per code; no provider body, dynamic path, keyring identifier, token or password is interpolated.

```rust
#[derive(Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SyncErrorCode {
    InvalidDestination, InvalidCredential, InvalidAppKey, InvalidRequest,
    CallerAuthorizationRejected, DestinationMismatch, StaleSession,
    Unapproved, Unverified, VerificationFailed, Inactive, CredentialAbsent,
    SecureStorageUnavailable, SecureStorageDenied, SecureStorageError,
    ReauthorizationRequired, WebdavFolderUnusable, ProviderRequestFailed,
    AuthorizationInProgress, AuthorizationDenied, Cancelled, TimedOut,
    PortUnavailable, Contention, StorageError,
}

#[derive(Serialize)]
pub struct SyncError { pub code: SyncErrorCode, pub message: &'static str }
```

**Shared typed values.**

```rust
#[derive(Clone, Copy, Deserialize, Serialize)] #[serde(rename_all = "lowercase")]
pub enum ProviderKind { Dropbox, Webdav }

#[derive(Serialize)] #[serde(rename_all = "lowercase")]
pub enum Verification { Unverified, Verified, Failed }

#[derive(Serialize)] #[serde(rename_all = "lowercase")]
pub enum WebdavAuthMode { Basic, Bearer }

#[derive(Serialize)] #[serde(rename_all = "lowercase")]
pub enum SecureStorage { Available, Unavailable }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSession { kind: ProviderKind, session: u64, destination: String }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRecord {
    kind: ProviderKind, destination: String,
    verification: Verification, active: bool,
    app_key: Option<String>, webdav_auth_mode: Option<WebdavAuthMode>,
    credential_present: bool,
}

#[derive(Serialize)] #[serde(rename_all = "camelCase")]
pub struct SyncSettingsSnapshot { secure_storage: SecureStorage, provider: Option<ProviderRecord> }
```

`session` is a JSON-safe integer (`< 2^53`), compared byte-for-byte by value. `app_key` is the non-secret Dropbox public-client identifier (OQ-15); `credential_present` is a boolean, never the credential.

**Commands.**

```
COMMAND read_sync_settings
Request:  none
Response: SyncSettingsSnapshot
          secureStorage: 'available' | 'unavailable'
          provider: null | ProviderRecord
Errors:   storage-error
Notes:    Reads the row under a short store lock, releases it, then probes the
          credential backend for presence on the blocking pool. A backend
          failure reports secureStorage 'unavailable', never an exception at
          startup and never a credential value.
```

```
COMMAND connect_sync_provider
Request:  { kind: 'dropbox', destination: string, appKey: string }
        | { kind: 'webdav', destination: string,
            credential: { mode: 'basic', username: string, password: string }
                      | { mode: 'bearer', token: string } }
Response: ProviderSession
Errors:   invalid-destination | invalid-app-key | invalid-credential |
          storage-error | contention | authorization-in-progress |
          port-unavailable | authorization-denied | cancelled | timed-out |
          reauthorization-required | webdav-folder-unusable |
          provider-request-failed | verification-failed |
          secure-storage-unavailable | secure-storage-denied | secure-storage-error
Notes:    The one setup action. Validates the destination with
          validate_destination; for WebDAV it first proves the folder with an
          authenticated PROPFIND (Depth 0, 207 only) using the transient
          credential, then persists approval (unverified/inactive by CAS) and
          stores the credential; for Dropbox it persists approval before the
          browser flow. Both then run the probe and activate by CAS. A
          verification failure persists failed/inactive in one transaction. A
          Dropbox refresh token is committed only after the probe succeeds; it
          is never returned.
```

```
COMMAND reauthorize_sync_provider
Request:  { kind: 'dropbox' }
        | { kind: 'webdav',
            credential: { mode: 'basic', username: string, password: string }
                      | { mode: 'bearer', token: string } }
Response: ProviderSession
Errors:   As connect_sync_provider plus unapproved
Notes:    All-or-nothing. Runs authorization and the probe with the new
          credential in native memory, then replaces the stored credential and
          CASes verified/active. A failed, cancelled or storage-failed run keeps
          the previous credential and row state (compensation CAS on a partial
          write failure) per OQ-16.
```

```
COMMAND cancel_sync_connect
Request:  none
Response: { cancelled: boolean }
Errors:   none expected
Notes:    Resolves the single pending authorization as cancelled and closes the
          loopback listener. Idempotent: with no pending flow it returns false
          and performs no I/O.
```

```
COMMAND disconnect_sync_provider
Request:  { kind: 'dropbox' | 'webdav' }
Response: SyncSettingsSnapshot
Errors:   storage-error | contention | secure-storage-unavailable |
          secure-storage-denied | secure-storage-error
Notes:    Cancels any pending flow first, CASes the row to unverified/inactive,
          then deletes the credential entry (an absent entry is success) and
          increments the session generation. Revocation is committed before the
          keyring delete so a delete failure leaves an inert orphan, never a
          usable credential. Library, reading-state and note rows are untouched.
```

```
COMMAND sync_provider_request
Request:  { kind: 'dropbox' | 'webdav', session: number, destination: string,
            request: { method: string, url: string,
                       headers: Record<string, string>, body?: string } }
Response: { status: number, headers: Record<string, string>, body: string }
Errors:   caller-authorization-rejected | stale-session | unapproved |
          unverified | verification-failed | inactive | destination-mismatch |
          credential-absent | secure-storage-unavailable | secure-storage-denied |
          secure-storage-error | invalid-request | reauthorization-required |
          provider-request-failed
```

```
COMMAND sync_provider_binary
Request:  { kind: 'dropbox' | 'webdav', session: number, destination: string,
            request: { method: string, url: string,
                       headers: Record<string, string>, body?: string } }
          body is the existing bounded Base64 codec; no credential ever appears.
Response: { status: number, encoded: string }
Errors:   Same set as sync_provider_request.
```

**Resolution order (normative).** Both request commands apply these checks in order, and each failure occurs before credential injection and before any provider I/O. The `kind` argument is a selector only: the authoritative kind, destination, state and credential are read from the native row and the platform credential store; a caller cannot introduce a second destination or any credential.

1. Caller-supplied `authorization` header present → `caller-authorization-rejected`.
2. Session generation differs from the native value → `stale-session`.
3. No provider row for `kind` → `unapproved`; `verification = 'unverified'` → `unverified`; `verification = 'failed'` → `verification-failed`; `active = 0` → `inactive`.
4. Destination hint not byte-identical to the stored canonical destination → `destination-mismatch` (a trailing slash, case change, extra segment or hostile value all mismatch).
5. Request policy validation with no credential present (URL, method, header allowlist, conditional headers and bodies) → `invalid-request`. An invalid request performs no credential load.
6. Credential load: `Absent` → `credential-absent`; `Unavailable` → `secure-storage-unavailable`; `Denied` → `secure-storage-denied`; a backend failure → `secure-storage-error`; a malformed or unknown-version stored value → `reauthorization-required`.
7. Session generation re-check after load → `stale-session`, credential discarded.
8. Synthesize exactly one `Authorization` header from the credential, assert its scheme is permitted for the validated provider kind and mark it sensitive.
9. Send: network/TLS/timeout → `provider-request-failed`; 401/403 → `reauthorization-required` (no body); otherwise the bounded response above.

The non-credential caller allowlist does not change: `accept`, `content-type`, `if-match`, `if-none-match` and `dropbox-api-arg` remain the only caller headers, the method/endpoint/object/conditional rules are preserved, and `authorization` moves from an accepted caller header to a rejected one.

The bounded response object of the two request commands is the existing protocol transport, not an error surface: it carries no credential, is never logged, and is parsed only by the provider adapters for journal/publication outcomes. Every settings path and every error returns only the `{code, message}` contract with a native constant message — no provider body, token, keyring identifier or reflected path.

**Native-only request builder (FR-25).** `sync_http.rs` gains a `pub(crate)` constructor that accepts only: (a) WebDAV `PROPFIND` Depth 0 on the approved folder, (b) WebDAV `PUT`/`GET`/`DELETE` on exactly `{destination}/minima-probe-<32 lowercase hex>`, (c) Dropbox content-API `download`/`upload` on exactly `{destination}/minima-probe-<32 lowercase hex>` and (d) Dropbox `api.dropboxapi.com/2/files/delete_v2` for the same probe path. `sync_auth.rs` owns a separate bounded token-exchange client for `api.dropboxapi.com/oauth2/token`. Neither is reachable from IPC. The caller-facing transport continues to reject `PROPFIND`, `DELETE`, `delete_v2`, probe object names and every non-journal endpoint; its allowlist is not widened.

**Frontend contract (`src/lib/sync/provider-session.ts`).**

```ts
export type ProviderKind = 'dropbox' | 'webdav';
export type Verification = 'unverified' | 'verified' | 'failed';
export type WebdavCredential =
  | { mode: 'basic'; username: string; password: string }
  | { mode: 'bearer'; token: string };
export type ConnectInput =
  | { kind: 'dropbox'; destination: string; appKey: string }
  | { kind: 'webdav'; destination: string; credential: WebdavCredential };
export type ReauthorizeInput =
  | { kind: 'dropbox' }
  | { kind: 'webdav'; credential: WebdavCredential };

export interface ProviderRecord {
  kind: ProviderKind; destination: string; verification: Verification;
  active: boolean; appKey: string | null;
  webdavAuthMode: 'basic' | 'bearer' | null; credentialPresent: boolean;
}
export interface SyncSettingsSnapshot {
  secureStorage: 'available' | 'unavailable';
  provider: ProviderRecord | null;
}
export interface ProviderSession { kind: ProviderKind; session: number; destination: string }

export type SyncErrorCode =
  | 'invalid-destination' | 'invalid-credential' | 'invalid-app-key'
  | 'invalid-request' | 'caller-authorization-rejected' | 'destination-mismatch'
  | 'stale-session' | 'unapproved' | 'unverified' | 'verification-failed'
  | 'inactive' | 'credential-absent' | 'secure-storage-unavailable'
  | 'secure-storage-denied' | 'secure-storage-error'
  | 'reauthorization-required' | 'webdav-folder-unusable'
  | 'provider-request-failed' | 'authorization-in-progress'
  | 'authorization-denied' | 'cancelled' | 'timed-out' | 'port-unavailable'
  | 'contention' | 'storage-error';
export interface SyncError { code: SyncErrorCode; message: string }

export type SettingsResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'error'; error: SyncError }
  | { status: 'unavailable'; reason: 'browser-preview' };

export interface SyncSettingsPort {
  read(): Promise<SettingsResult<SyncSettingsSnapshot>>;
  connect(input: ConnectInput): Promise<SettingsResult<ProviderSession>>;
  reauthorize(input: ReauthorizeInput): Promise<SettingsResult<ProviderSession>>;
  cancel(): Promise<SettingsResult<{ cancelled: boolean }>>;
  disconnect(kind: ProviderKind): Promise<SettingsResult<SyncSettingsSnapshot>>;
}
```

The module is the only UI-reachable sync IPC gate. It returns `{status:'unavailable', reason:'browser-preview'}` outside Tauri without calling `invoke`, normalizes any rejection that is not a recognised `{code, message}` to `provider-request-failed` with a generic message, and exports no credential-shaped field. `settings.ts` maps every known code to one sanitized actionable sentence and an unknown code to a generic fallback; it imports no Svelte, Tauri, SQLite or provider module.

**UI states (canon absent).** The panel uses feature-intrinsic states — `closed`, `loading`, `preview`, `ready`, `busy`, `error` — with the library-level entry always rendered. The absent canon is recorded in §8 OQ-02; no canon component or token identifier is asserted here.

### 5.2 Data model changes

**Native SQLite (additive; provider configuration and consent record only).**

```
Table: sync_provider (new)
+ kind: TEXT PRIMARY KEY CHECK (kind IN ('dropbox','webdav'))
+ destination: TEXT NOT NULL CHECK (length(destination) BETWEEN 1 AND 4096)
+ approved_at: TEXT NOT NULL
+ verification: TEXT NOT NULL CHECK (verification IN ('unverified','verified','failed'))
+ active: INTEGER NOT NULL CHECK (active IN (0,1))
+ app_key: TEXT CHECK (kind <> 'dropbox' OR (app_key IS NOT NULL AND length(app_key) BETWEEN 1 AND 256))
+ CHECK (active = 0 OR verification = 'verified')

Index: sync_provider_one_active UNIQUE ON sync_provider(active) WHERE active = 1
```

- **No secret column** exists or is added; the Dropbox app key is a public-client identifier (OQ-15), and credentials live only in `SecretStore`.
- **Canonical destination** is produced by one policy: WebDAV is an absolute HTTPS URL with host, no userinfo, query, fragment, control characters, backslash, dot segments or empty segments, with a lowercased host, default port removed and the path normalised to one leading slash and no trailing slash; Dropbox is `/` for the app-folder root or `/segment[/segment…]` with no trailing slash, no empty/dot segments, no control characters and no backslash. Approval stores that value; request resolution compares the hint byte-for-byte against it.
- **Store:** `SyncProviderStore` in `sync_provider.rs`, own connection to the same `minima.sqlite3`, `busy_timeout` 5 s, DDL in `sync_provider_schema.sql` executed in one IMMEDIATE transaction at open (the existing per-store `CREATE TABLE IF NOT EXISTS` pattern; `sync_migrations` is not a migration framework).
- **Transitions:** approval resets `verification='unverified', active=0`, `approved_at` refreshed; successful verification writes `verified, active=1`; failed verification writes `failed, active=0`; disconnect writes `unverified, active=0`. Each reads the expected prior values and updates by CAS inside one IMMEDIATE transaction, returning `contention` on a zero-row update; the unique index rejects a second active row.
- **Migration:** additive, no backfill, no downtime; existing databases gain the empty table at startup. Reversible by dropping the table (setup consent metadata only; user library, reading state, notes and journal are untouched). Not a breaking change to any existing table.

```
Table: sync_document, sync_outbox, sync_migrations, books, reading_states (existing)
~ no change
Migration: none
```

**Breaking contract changes.**

```
- COMMAND sync_http_request, sync_binary_request   (removed)
- TYPE    Scope (native IPC), SyncScope, SyncSession (removed)
~ COMMAND transport envelope: caller {scope, authorization} -> native {kind, session, destination, request}
~ TYPE    provider adapter constructors: credential parameter removed; requests carry no authorization key
~ BEHAVIOUR provider 401/403 on a request -> typed reauthorization-required instead of a raw status
```

**Configuration artifacts (authored; mobile items not compiled here).**

- `packaging/flatpak/com.paolosantucci.minima.yml` finish-args become exactly: `--share=ipc`, `--socket=wayland`, `--socket=fallback-x11`, `--device=dri`, `--share=network`, `--socket=session-bus`, `--talk-name=org.freedesktop.secrets`. `scripts/native/flatpak.sh` allows exactly those three additions and keeps rejecting `--socket=system-bus`, any other `--talk-name=`, `--filesystem=`, `--device=all/input`, `--usb`, `--own-name=`, `--allow=` and `--persist=`; `scripts/native/flatpak.test.mjs` keeps every existing rejection assertion and adds one positive test per new grant (removing the grant fails the validator).
- `src-tauri/capabilities/default.json`: `{ "identifier": "default", "windows": ["main"], "permissions": ["core:default"] }`. No `src-tauri/permissions/` directory is created; app commands stay guarded by native checks rather than ACLs, so `has_app_acl` is not flipped.
- `src-tauri/Info.ios.plist`: one `CFBundleURLTypes` dictionary whose `CFBundleURLSchemes` is exactly `["minima"]`.
- `src-tauri/mobile/android-intent-filter.xml`: one intent-filter with `VIEW`, `DEFAULT`, `BROWSABLE` and `android:scheme="minima" android:host="oauth"`; `scripts/native/android.sh` merges it into `src-tauri/gen/android/app/src/main/AndroidManifest.xml` after `android init` idempotently. No partial generated project is committed (M1 EC-09 / AGENTS.md scaffold rule).
- `src-tauri/tauri.conf.json`: unchanged — no desktop deep-link scheme or plugin, `bundle.active: false`, identifier `com.paolosantucci.minima`, CSP unchanged.
- `src-tauri/Cargo.toml`: new dependencies are target-scoped — Linux Secret Service under `cfg(target_os = "linux")`, Apple Keychain under `cfg(target_vendor = "apple")`, `tauri-plugin-deep-link` under `cfg(any(target_os = "android", target_os = "ios"))`, browser opener under desktop `cfg`. Both lockfiles are updated in the first wave (FR-36).
- `scripts/native-config.test.mjs` asserts: one `minima` scheme occurrence per platform across plist and fragment; no `minima` scheme or deep-link plugin in `tauri.conf.json`; `bundle.active === false`; the mobile plugin dependency is under a mobile target section; the capability file targets only `main` with `core:default`; no app-level `permissions/`; no `client_secret`/`clientSecret` key in any parsed config; no command in `generate_handler!` matches `/secret|token|credential|password/i`.

### 5.3 Events / Messages (if applicable)

No new application events, background work or schedulers are introduced. Authorization completion and cancellation are request/response: the pending `connect_sync_provider` invocation resolves exactly once with a session or a typed error, and `cancel_sync_connect` resolves it as `cancelled`. The settings panel reads the snapshot only on explicit open; no event listener, polling loop or startup network call is added. State changes that M3 will own (status machine, last-success reporting) are not modelled here.

---

## 6. Edge Cases, Spec Impact & Help Impact

<!-- OWNER: sp-architect for all three subsections (§6.1, §6.2, §6.3).
     sp-qa MUST cover §6.1 with tests in §7.1/§7.2 but MUST NOT modify §6.2 or §6.3.
     §6.2 is conditional — see spec-impact-trigger.md for inclusion rules.
     §6.3 is conditional — see help-impact-trigger.md for inclusion rules. -->

### 6.1 Edge Cases

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | Empty state: fresh database, no provider row | `read_sync_settings` returns `provider: null`; the panel shows setup fields and the preview/native state; no provider traffic occurs before an explicit connect. |
| EC-02 | Browser preview (no Tauri host) | `provider-session` returns `{status:'unavailable', reason:'browser-preview'}` without `invoke`; the panel discloses that synchronization requires the native application and renders no credential field. |
| EC-03 | Caller supplies an `Authorization` header on a provider request | `caller-authorization-rejected` before session, row or credential work; the header is never forwarded and zero provider I/O occurs. |
| EC-04 | Destination hint differs by trailing slash, case, extra segment or hostile value | `destination-mismatch` before credential load and injection; zero provider I/O. |
| EC-05 | Missing, zero, fabricated or reauthorize-invalidated session generation | `stale-session` before credential resolution; zero provider I/O. A generation change detected after credential load discards the credential and returns `stale-session`. |
| EC-06 | Provider state unapproved, unverified, failed, inactive or credential-absent | Each returns its own code (`unapproved`, `unverified`, `verification-failed`, `inactive`, `credential-absent`) with zero provider I/O and no credential in the error. |
| EC-07 | No credential backend, backend denied, backend failure | `secure-storage-unavailable`, `secure-storage-denied`, `secure-storage-error` at command time; startup and non-credential commands still succeed; no plaintext fallback is attempted. |
| EC-08 | Stored credential has an unknown version or malformed payload | `reauthorization-required`; parse details are not returned, logged or rendered. |
| EC-09 | A second connect while one flow is pending (same or other kind) | `authorization-in-progress`; the first flow is unaffected; only one pending flow exists. |
| EC-10 | Port 53682 occupied | `port-unavailable` with an actionable message; the browser is not opened and the token endpoint is never called. |
| EC-11 | Wrong callback path, oversized request line (>8 KiB), duplicate callback, wrong state, `error=access_denied`, or 300 s timeout | At most one callback is accepted; wrong path/size closes without exchange; a duplicate performs no second exchange; wrong state and `error` map to `authorization-denied`; timeout is `timed-out`; the verifier is dropped and the listener closed on every path. |
| EC-12 | Token endpoint 401/403, redirect response, non-HTTPS URL or reply over 64 KiB | `reauthorization-required` or a bounded sanitized error; nothing is stored; the verifier is dropped. |
| EC-13 | Cancel with a pending flow; cancel with none; disconnect while a flow is pending | Cancel resolves the pending invocation as `cancelled` and closes the listener; with no flow it returns `{cancelled:false}`; disconnect cancels first, then revokes and deletes. |
| EC-14 | Reauthorize fails, is cancelled, or the credential write fails | The previous credential and row state remain usable; a partial write failure is compensated by CAS back to the previous verification/active values and returns `secure-storage-error`. |
| EC-15 | Two concurrent approvals or activations; activation while another provider is active | One transition succeeds, the other returns `contention` and writes nothing; the partial unique index guarantees zero observed states with two active rows; switching requires an explicit disconnect first (OQ-12). |
| EC-16 | Verification fails at any phase: create conflict, missing readback, missing/weak ETag or revision, stale update unexpectedly accepted, cleanup failure, timeout, over-limit reply | The row persists `failed, active=0` in one transaction; cleanup is attempted on every exit path (≤2 attempts); no path records `verified` or relaxes the gate. |
| EC-17 | WebDAV approval: 401/403, 404, 200/301, TLS failure or network error instead of 207 | `reauthorization-required` for 401/403, `webdav-folder-unusable` for any other non-207, `provider-request-failed` for transport failure; no row and no stored credential are written. |
| EC-18 | Provider returns 401/403 on a journal or publication request | Mapped natively to `reauthorization-required` with no body; adapters see the typed error; the settings panel never sees the response. |
| EC-19 | A provider error body contains token-like text | The bounded response is parsed only by the protocol adapters; the raw body is absent from new-surface errors, logs, DOM, `localStorage` and `sessionStorage`. |
| EC-20 | Dropbox access token expired or absent in the native cache | Refreshed natively from the stored refresh token before injection; a 400/401 on refresh returns `reauthorization-required`; the cache is never persisted or serialized. |
| EC-21 | A TypeScript error code outside the union | `settings.ts` returns a generic sanitized message; no unknown field is rendered or logged; the operation still fails closed. |
| EC-22 | Flatpak manifest or validator drifts (a grant missing, a forbidden grant added) | `flatpak.sh` fails with the exact missing/forbidden grant; one positive test per new grant and all retained rejection tests fail the build. |
| EC-23 | Capability, plist, fragment, Cargo or handler-list drift | `scripts/native-config.test.mjs` fails and names the inconsistency: duplicate scheme, wrong window, missing `core:default`, app-level `permissions/`, `bundle.active=true`, desktop deep-link plugin or secret-bearing command name. |
| EC-24 | SQLite unavailable, locked beyond `busy_timeout`, or a transition CAS loses | `storage-error` or `contention`; the transaction rolls back; no partial row state is written and no credential is used. |
| EC-25 | Panel accessibility states (loading, busy, error, closed) | Focus enters the panel on open and returns to the trigger on close; progress uses a panel-scoped `role="status"`; errors use a panel-scoped alert region; Escape closes; fields keep programmatic labels and password inputs keep autocomplete off. |
| EC-26 | Two provider kinds: B approved while A is active | B is persisted unverified/inactive; A's active session stays valid; connecting B fails activation with `contention` until A is disconnected. |
| EC-27 | Unknown/rejected invoke shape from the WebView (missing field, wrong type) | The gate normalizes it to `provider-request-failed` with the generic message; no native state changes; no partial transition. |

**Impact evaluation.** §6.2 trigger: **fires** on the merits — this milestone changes user-visible setup behaviour (native provider authorization and verification become reachable), the packaged sandbox grants (network, session bus and Secret Service) and the IPC transport contract. However, `${docs-root}/canon/spec/` contains no slices at all (cold start), so no delta can name a valid `domain`, `section-anchor` or byte-for-byte `old:`; writing one would fail `validate-spec-deltas.py` and fabricate canon. **No deltas are written.** The canon gap is reported for §8: once `/canon-bootstrap` creates the synchronization slice, it must capture (a) native-resolved provider kind, destination approval and credentials, (b) Dropbox PKCE in the external browser, (c) the WebDAV folder check and conditional-semantics verification gate, (d) the three Flatpak grants, and (e) one active provider per library. §6.3 trigger: **does not fire** — AGENTS.md declares no `help-root:` and `${docs-root}/help/` does not exist; no user-facing help, onboarding, FAQ, tutorial or release-notes page describes synchronization. `docs/sync.md`, `docs/sync-probes.md`, `docs/architecture.md` and `docs/development.md` are developer documentation updated under FR-37, not help pages.

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

<!-- OWNER: sp-qa. Which units need new tests? What behaviour must be covered? -->

**Test seams.** Every native unit below runs in `cargo test --lib` with explicit injected dependencies — a fake `SecretStore`, a recording HTTP sender, a recording browser launcher, an injected clock, an injected RNG and a flow registry — and never touches a session bus, a real socket, a browser, a provider or a credential. Production wiring constructs the real implementations in `lib.rs` (OQ-18). Frontend units run under `vitest run src` (Node environment, no DOM). Tooling units run under `npm run test:tooling` (`node --test`).

**Coverage map.** FR-21, FR-23, FR-27, FR-28 and FR-31 are exercised at integration/e2e level only (§7.2) because they require a provider fixture, the loopback flow or a browser; FR-32–FR-35 and FR-38 are verified by the repository tooling tests below; FR-36 by the locked-install checks; FR-37 is a documentation-review acceptance row with no unit subject. Every other FR has at least one unit test here.

**Rust — `sync_secret` (SecretStore port)**

- [ ] `sync_secret::SecretStore` (in-memory fake) — store → load → delete round-trips a Dropbox refresh token and a WebDAV Basic/Bearer payload keyed by provider kind; after `delete`, `load` returns the `Absent` outcome (not an error) and a `webdav` load never observes the `dropbox` entry (FR-01, EC-01).
- [ ] `sync_secret::SecretStore` outcome taxonomy — with backends configured to produce `Absent`, `Unavailable`, `Denied` and a backend failure, each store/load/delete call returns the distinct discriminant, and the outcomes are matched exhaustively (no stringly-typed comparison) (FR-01, EC-07).
- [ ] `sync_secret` credential encoding — the stored payload is a versioned envelope; an unknown version byte, a truncated payload and an oversized payload each return the typed malformed outcome without panicking, without echoing bytes, and mapped to `reauthorization-required` by the caller (FR-04, EC-08).
- [ ] `sync_secret` backend selection and no-fallback invariant — on Linux the injected Secret Service backend is selected; a target with no implementation returns `Unavailable`; the Apple Keychain implementation is present only under Apple `cfg`; a source scan of the module finds no filesystem, SQLite or environment read/write symbol on any credential path (FR-02, NFR-05).
- [ ] `sync_secret` blocking bridge — a fake backend that blocks for 10 s completes without holding a provider-store guard: `load` takes only the secret handle, and the store handle is not a parameter of any credential call (NFR-02).
- [ ] `sync_secret` redaction — `Debug` and serde output of the credential value, the store outcome and every command error contains no credential substring when the fake holds sentinel values (`SENTINEL-REFRESH`, `SENTINEL-PASSWORD`, `SENTINEL-BEARER`) (FR-05, NFR-01).

**Rust — `sync_http` destination policy, caller validator and native builder**

- [ ] `sync_http::validate_destination` (Dropbox) — accepts `/`, `/Books`, `/a/b`; rejects a missing leading slash, a trailing slash, an empty segment, `.`/`..`, backslash, control characters, `//` and a value over 4096 characters, each with `InvalidDestination` (FR-09).
- [ ] `sync_http::validate_destination` (WebDAV) — accepts `https://dav.example.test/books`; canonicalises an uppercase host to lowercase, removes the default port, collapses duplicate slashes and strips a trailing slash; rejects `http://`, userinfo, query, fragment, control characters, backslash, `..` and an empty segment (FR-09, FR-21).
- [ ] `sync_http::validate_destination` parity — a table of ~30 raw inputs runs through the approval path and the request-resolution path: for each input both either reject with the identical `InvalidDestination` code or produce byte-identical canonical output (FR-08, FR-09).
- [ ] `sync_http::validate_for` caller-authorization rejection — a request carrying `authorization`, `Authorization` or `AUTHORIZATION` (and a value with a trailing space) returns `CallerAuthorizationRejected` before any URL, method or header check, and the header is absent from the values returned to the sender (FR-07, EC-03).
- [ ] `sync_http::validate_for` caller allowlist unchanged — PROPFIND, DELETE, `delete_v2`, a token-endpoint URL and a non-probe object name remain rejected; the accepted header set remains exactly `accept`, `content-type`, `if-match`, `if-none-match`, `dropbox-api-arg`; the existing five validator tests keep their current assertions (FR-25, regression for the existing `sync_http` suite).
- [ ] `sync_http` native-only request builder — accepts PROPFIND with `Depth: 0` on the approved folder, probe PUT/GET/DELETE only for `minima-probe-<32 lowercase hex>`, and Dropbox `delete_v2` only for the probe path; rejects any other object name, method or body over the bound (FR-25, FR-24).
- [ ] `sync_http` policy-before-credential and header synthesis — an invalid URL, method, header or conditional header returns `InvalidRequest` with 0 `SecretStore` loads; a valid request loads once and synthesises exactly one header whose scheme matches the kind (`Bearer` for Dropbox and WebDAV-Bearer, `Basic` for WebDAV-Basic) marked sensitive; a scheme that the kind does not permit returns `InvalidCredential` (FR-07, FR-10).

**Rust — `sync_auth/core` (host-independent)**

- [ ] `sync_auth::core::pkce` — the RFC 7636 Appendix B verifier/challenge pair reproduces exactly; `state` and `verifier` are 32 random bytes in unpadded base64url and two successive flows differ; the challenge equals base64url(SHA-256(verifier)) (FR-15, FR-16).
- [ ] `sync_auth::core::authorization_url` — the URL builder emits `https://www.dropbox.com/oauth2/authorize` with `client_id` = stored app key, `response_type=code`, `code_challenge_method=S256`, `token_access_type=offline` and the exact redirect URI; no `client_secret` parameter exists (FR-15, FR-18).
- [ ] `sync_auth::core::callback` — accepts the exact path with `code` and `state`; rejects a wrong path, a missing `state`, a repeated `state` or `code` parameter, an 8 KiB+ query, `error=access_denied` (`AuthorizationDenied`), an unknown `error` value and a request carrying a body or fragment (FR-17, FR-19, EC-11).
- [ ] `sync_auth::core::state` — the first `consume(state)` succeeds and the second returns none; a wrong or expired state returns none **without** consuming the pending flow (FR-15, FR-19).
- [ ] `sync_auth::core` redirect and platform constants — the redirect URI used by the URL builder and by the exchange is one constant and the two are equal; the desktop value is `http://127.0.0.1:53682/callback`, the `minima://oauth` callback adapter compiles only under mobile `cfg`, and no desktop deep-link registration exists (FR-16, FR-20).
- [ ] `sync_auth::core::token_response` — accepts `{access_token, refresh_token, expires_in}`; a missing `access_token` or `refresh_token` yields `ReauthorizationRequired`; a reply over 64 KiB, a non-JSON body and a non-HTTPS URL yield the bounded sanitized error; no branch returns or formats a token (FR-18, EC-12).

**Rust — `sync_auth` desktop shell**

- [ ] `sync_auth::loopback` bind ordering — with an injected browser launcher, a failed bind returns `PortUnavailable` and the launcher records 0 calls; a successful bind invokes the launcher exactly once and only after the listener is live (FR-17, EC-10).
- [ ] `sync_auth::loopback` single accept — two connections are offered; only the first request line is read, the second connection is closed unparsed, and the listener is closed after the flow resolves (FR-17, EC-11).
- [ ] `sync_auth::loopback` timeout and cancellation — advancing the injected clock past 300 s without a callback yields `TimedOut`, closes the listener and drops the verifier; an explicit cancel yields `Cancelled` with the same teardown (FR-17, FR-19, EC-11).
- [ ] `sync_auth` single-pending-flow state — exactly one pending flow: a second `begin` for the same or the other kind returns `AuthorizationInProgress` while the first stays usable; `cancel` resolves the pending invocation once and, with no flow, returns `{cancelled:false}` and performs no I/O (FR-19, EC-09, EC-13).
- [ ] `sync_auth` exactly-once completion and verifier lifetime — a duplicate callback delivered to one pending flow produces exactly one exchange (the injected exchanger counts 1) and one resolution; after success, failure, cancel and timeout the exchanger retains no `code_verifier` (FR-19).

**Rust — `sync_verify` (conditional-semantics probe)**

- [ ] `sync_verify` probe object name — generates `minima-probe-` plus 32 lowercase hex characters from the injected RNG; rejects an uppercase, short or fixed probe name (FR-24).
- [ ] `sync_verify` probe sequence — against a recording sender the ordered calls are create-only PUT (`If-None-Match: *`), GET readback, strong `ETag`/revision check, conditional PUT (`If-Match`), stale PUT with the superseded token, DELETE; exactly one object is referenced and it lives under the approved folder (FR-24).
- [ ] `sync_verify` validator strength — a weak `ETag` (`W/"…"`), a missing ETag and a missing revision each return `VerificationFailed` and never reach the conditional update (FR-24, EC-16).
- [ ] `sync_verify` stale acceptance — a stale write answered with 200/204 instead of 412/409 is a failure, not a success (FR-24, EC-16).
- [ ] `sync_verify` cleanup on every exit path — an injected failure at each of the six phases still issues DELETE within two attempts, and a cleanup failure is reported without turning the outcome into success (FR-24, EC-16).
- [ ] `sync_verify` WebDAV PROPFIND — the request carries `Depth: 0`, only 207 is accepted, and 200/301/404 map to `WebdavFolderUnusable` (FR-21, FR-24).

**Rust — `sync_provider::SyncProviderStore`**

- [ ] `SyncProviderStore::initialize` — running twice on an empty database creates `sync_provider` with the six columns, the kind/verification/active CHECKs, the `active = 0 OR verification = 'verified'` invariant and the partial unique index, with no secret column; the second call is a no-op (FR-11).
- [ ] `SyncProviderStore` constraints — direct inserts of an unknown `kind`, `verification='unknown'`, `active=2`, and `active=1` with `verification='failed'` are each rejected; a second `active=1` row violates `sync_provider_one_active` (FR-11, EC-26).
- [ ] `SyncProviderStore` CAS transitions — approval with the matching expected state refreshes `approved_at` and writes `unverified/0`; a mismatched expected state returns false and writes nothing; verification success writes `verified/1`, failure `failed/0`, disconnect `unverified/0`, each by CAS (FR-12, FR-23).
- [ ] `SyncProviderStore` rollback — an injected SQL failure inside a transition leaves the previous row byte-identical and returns `StorageError`; a zero-row CAS returns `Contention` (NFR-04, EC-24).
- [ ] `sync_provider::read_sync_settings` — an empty database returns `provider: null` with `secureStorage` reflecting backend availability, and performs 0 credential loads; `credential_present` is a boolean and no snapshot field carries a credential (FR-01, FR-11, EC-01).

**Rust — `sync_provider` command layer**

- [ ] `sync_provider` session generation — connect returns N; disconnect and a successful reauthorize return N+1; a failed or cancelled reauthorize leaves N; a request carrying N-1, 0, `u64::MAX` or a fabricated value returns `StaleSession` with 0 secret loads and 0 sends; the value is always a JS-safe integer at the IPC boundary (`≤ 2^53-1`, or serialized as a string) (FR-14, EC-05, OQ-23).
- [ ] `sync_provider` gate order — a recording harness asserts the documented order: caller authorization, session generation, provider row state, destination equality, request policy, credential load, generation re-check, header synthesis, send (FR-07, FR-08, FR-10, FR-14).
- [ ] `sync_provider` error contract — every `SyncErrorCode` serialises to `{code, message}` with a kebab-case code and a static message; a serde sweep asserts no message contains a URL, path, `:`-qualified identifier, provider text or token-shaped substring; the enum has no non-exhaustive escape and the TypeScript union carries the same 25 codes (FR-13, NFR-06).
- [ ] `sync_provider::connect` input rejection — an empty app key, a key over 256 characters, control characters, a blank WebDAV username, an empty bearer token and an invalid destination each return their documented code before any store write or credential store call (FR-09, FR-21, FR-22).
- [ ] `sync_provider` WebDAV setup transience — after a successful connect the provider row, the settings snapshot and the returned session contain no password or token field, and the fake `SecretStore` holds exactly one entry for `webdav` (FR-22).

**TypeScript — gate, pure settings and adapters**

- [ ] `provider-session.ts` outside Tauri — `status`, `connect`, `reauthorize`, `cancel` and `disconnect` return `{status:'unavailable', reason:'browser-preview'}` and a spy `invoke` records 0 calls (FR-29, EC-02).
- [ ] `provider-session.ts` normalisation — a rejection that is a string, `null`, `{code:'made-up'}` or an object without `message` becomes `provider-request-failed` with the generic message; a native `{code:'contention', message}` passes through unchanged; no unknown field is surfaced (FR-13, EC-21, EC-27).
- [ ] `provider-session.ts` argument and type shape — inside a mocked Tauri host each method invokes exactly the documented command name with the documented argument object; `ProviderSession` has exactly `kind | session | destination`; `sync_provider_request`/`sync_provider_binary` arguments carry no credential key and no `authorization` header (FR-06, FR-29).
- [ ] `settings.ts` destination validation — accepts a canonical HTTPS folder; rejects `http://`, userinfo, query, fragment, whitespace/control characters, backslash, `..`, an empty value and a value over 4096 characters; a single trailing slash is trimmed to the same canonical form the native policy produces (FR-30, FR-09).
- [ ] `settings.ts` credential validation — Basic requires a non-empty username and a password up to 8192 characters; Bearer requires a non-empty token up to 8192; control characters and surrounding whitespace are rejected; the returned message never echoes the entered value (FR-30, FR-22).
- [ ] `settings.ts` code map and purity — all 25 codes map to one distinct sanitized actionable sentence and an unknown code maps to the generic fallback; no message contains a brace, URL, stack frame or provider text; a source scan finds no Svelte, Tauri, SQLite or provider import (FR-30, EC-21, NFR-07).
- [ ] `dropbox.ts`, `webdav.ts`, `publication-providers.ts` (rewritten `providers.test.ts`, `publication-providers.test.ts`) — an outbound request captured by a fake transport has no `authorization` key, the constructor exposes no credential parameter, and the journal and binary adapters derive identical URLs/paths for the same input (FR-06, assessment I1/I5).
- [ ] adapter outcome mapping — a typed `reauthorization-required` from the transport surfaces as the typed outcome, and a raw `{status:401}` reply is never treated as success (FR-07, EC-18).
- [ ] `native-coordinator.ts` — composition accepts a `ProviderSession`, passes `{kind, session, destination}` and header-free requests, contains no `SyncSession` and calls `invoke` never (directly or transitively through an adapter) (FR-06, FR-29).
- [ ] `native-http.ts` — both transports take a `ProviderSession` plus the destination hint and invoke `sync_provider_request`/`sync_provider_binary`; `native-http.test.ts` keeps its existing Base64 codec assertions unchanged and gains an assertion that no `isTauri()` branch remains (FR-06).

**Repository tooling**

- [ ] `scripts/native/flatpak.test.mjs` — one positive test per new grant proves that removing `--share=network`, `--socket=session-bus` or `--talk-name=org.freedesktop.secrets` fails the validator; all retained rejections (system bus, any other `--talk-name`, filesystem, `device=all/input`, `--usb`, own-name, allow, persist) still pass; the manifest finish-args equal exactly the seven expected grants (FR-32, EC-22).
- [ ] `scripts/native-config.test.mjs` — passes on the tree and, for each mutation, fails naming the inconsistency: duplicate `minima` scheme, `minima` scheme or deep-link plugin in `tauri.conf.json`, missing `core:default`, a capability window other than `main`, an app-level `permissions/` directory, `bundle.active=true`, the mobile deep-link dependency outside a mobile target section, a `client_secret`/`clientSecret` key, and a `generate_handler!` name matching `/secret|token|credential|password/i` (FR-33, FR-34, FR-35, EC-23).
- [ ] evidence-register validator — M2 rows are accepted only as `landed-component` or `source-review` with `provider: n/a` and a bound commit; a row claiming `verified`, `installed` or `mobile-compiled` is rejected (FR-38).
- [ ] locked-install check — from the committed locks, `npm ci`, `cargo fetch --locked` and `cargo test --lib --locked` succeed; removing a newly added dependency from either lock file makes the corresponding check fail and name the package (FR-36, NFR-08).
- [ ] changed-file quality gate — `cargo fmt --check` passes on every changed Rust file (the pre-existing repo-wide failure is not in scope), and each new handwritten file measures at or below the 500 aggregate cyclomatic-complexity limit with a reported measurement or an explicit "measurement unavailable" note (NFR-07).

### 7.2 Integration tests

<!-- OWNER: sp-qa. -->

**Mechanism.** Native integration tests live beside the modules and run under `cargo test --lib`. Provider traffic is reproduced with a `tiny_http` fixture server on an ephemeral loopback port, reached through the injected sender (OQ-19): the production client is `https_only(true)` with redirects disabled, so a plain-HTTP fixture is not reachable end-to-end and TLS configuration is asserted on the builder instead of being claimed live. Browser-preview and settings-surface behaviour is verified in `e2e/sync-settings.spec.ts` on Chromium and WebKit. No test uses a real credential, a live provider, a real session bus or the network.

`read_sync_settings`

- [ ] `read_sync_settings` on a fresh database — returns `{secureStorage:'available', provider:null}`, the fake `SecretStore` records 0 loads, and no provider request is issued (EC-01).
- [ ] `read_sync_settings` with no credential backend — returns `secureStorage:'unavailable'` and status `ok`; startup and every non-credential command still succeed (FR-03, EC-07).
- [ ] `read_sync_settings` with SQLite locked beyond `busy_timeout` — returns `{code:'storage-error', message}` with no partial state and no credential access (EC-24).

`connect_sync_provider` — WebDAV

- [ ] `connect_sync_provider` (WebDAV, fixture returns 207) — an authenticated `PROPFIND` with `Depth: 0` is sent, the row is written `unverified/0` then `verified/1` by CAS, one `webdav` credential is stored, and the response is a `ProviderSession` with the canonical destination (FR-21, FR-12).
- [ ] `connect_sync_provider` (WebDAV, 401/403) — returns `reauthorization-required`, writes no provider row and stores no credential (EC-17).
- [ ] `connect_sync_provider` (WebDAV, 404 / 200 / 301 / TLS failure / network error) — returns `webdav-folder-unusable` for non-207 and `provider-request-failed` for transport failure, with no row and no stored credential (EC-17).
- [ ] `connect_sync_provider` (verification fails after approval) — the row is persisted `failed/0` in one transaction, the probe DELETE is still attempted, and a later journal request returns `verification-failed` with 0 provider I/O (FR-26, EC-16).

`connect_sync_provider` — Dropbox

- [ ] `connect_sync_provider` (Dropbox, full flow) — the fixture token endpoint returns a token pair, the injected browser launcher performs the loopback callback, exactly one exchange occurs, the refresh token reaches only the fake `SecretStore`, the access token stays in native memory, and the response contains no token (FR-15, FR-18, FR-04).
- [ ] `connect_sync_provider` (duplicate callback and replayed state) — the exchanger counts exactly one call, the invocation resolves once, and the duplicate is rejected (FR-19).
- [ ] `connect_sync_provider` (`error=access_denied`, wrong state) — resolves `authorization-denied` and writes no credential and no active row; the verifier is dropped (FR-19, EC-11).
- [ ] `connect_sync_provider` (port 53682 occupied) — returns `port-unavailable`, the browser launcher records 0 calls and the token endpoint records 0 requests (FR-17, EC-10).
- [ ] `connect_sync_provider` while a flow is pending — the second call returns `authorization-in-progress`, the first flow still completes normally (EC-09).
- [ ] `connect_sync_provider` (token endpoint 401/403) — returns `reauthorization-required` and stores nothing (EC-12).
- [ ] `connect_sync_provider` (token reply over 64 KiB, redirect response, non-HTTPS URL) — each returns the bounded sanitized error, stores nothing and drops the verifier (EC-12, NFR-03).

`reauthorize_sync_provider`

- [ ] `reauthorize_sync_provider` (success) — the stored credential is replaced, verification resets and ends `verified/1`, the generation increments, and a request with the previous generation returns `stale-session` with 0 provider I/O (FR-23, FR-14).
- [ ] `reauthorize_sync_provider` (failure or cancel) — the previous credential and the previous row state remain usable and the previous session generation stays valid (FR-23, EC-14).
- [ ] `reauthorize_sync_provider` (credential write fails after replacement) — the compensation CAS restores the previous verification/active values and returns `secure-storage-error` (EC-14).

`cancel_sync_connect`

- [ ] `cancel_sync_connect` (pending flow) — resolves the pending invocation as `cancelled`, closes the listener, and leaves no pending flow and no credential (EC-13).
- [ ] `cancel_sync_connect` (no flow) — returns `{cancelled:false}` with 0 loopback, secret and provider I/O (EC-13).
- [ ] `disconnect_sync_provider` while a flow is pending — cancels the flow first, then revokes and deletes the credential (EC-13).

`disconnect_sync_provider`

- [ ] `disconnect_sync_provider` (connected provider) — returns a snapshot with `unverified/0`, deletes the credential entry (an absent entry is success), and leaves library, reading-state and note row counts unchanged (FR-23).
- [ ] `disconnect_sync_provider` (keyring delete fails) — revocation is committed before the delete, the orphan is inert, and the command returns `secure-storage-error` (FR-23).
- [ ] `sync_provider_request` after disconnect — the pre-disconnect generation returns `stale-session` with 0 provider requests and 0 credential loads (FR-14, EC-05).

`sync_provider_request`

- [ ] `sync_provider_request` (approved, verified, active, matching destination) — exactly one provider request reaches the fixture sender, carries exactly one synthesized `Authorization` header, and returns the documented `{status, headers, body}` shape (FR-07, FR-10).
- [ ] `sync_provider_request` (caller `authorization` header) — returns `caller-authorization-rejected` with 0 sends and 0 credential loads, in every header casing (EC-03, FR-07).
- [ ] `sync_provider_request` (unapproved / unverified / failed / inactive / credential absent) — each returns its own code, with 0 sends and no credential value in the error (EC-06, FR-10).
- [ ] `sync_provider_request` (destination hint differs by trailing slash, case, extra segment or hostile value) — returns `destination-mismatch` with 0 sends and 0 credential loads (EC-04, FR-08).
- [ ] `sync_provider_request` (invalid URL, method, caller header or conditional header) — returns `invalid-request` and the fake `SecretStore` records 0 loads (FR-07).
- [ ] `sync_provider_request` (provider 401/403) — returns `reauthorization-required` with no body, and the settings gate never observes the response (EC-18).
- [ ] `sync_provider_request` (provider 5xx, timeout, network failure) — returns `provider-request-failed`, and a reply over 64 KiB is truncated per the existing bound (NFR-03).
- [ ] `sync_provider_request` (expired or absent access token) — refreshes natively from the stored refresh token, then sends one request with the new token; a 400/401 on refresh returns `reauthorization-required` and clears the cache (EC-20, FR-04).
- [ ] `sync_provider_request` (generation changes between credential load and send) — the credential is discarded, `stale-session` returns and the fixture sender records 0 requests (EC-05).
- [ ] `sync_provider_request` (lock scope) — with a fake `SecretStore` that blocks 10 s, a concurrent `read_sync_settings` completes in ≤100 ms (NFR-02).

`sync_provider_binary`

- [ ] `sync_provider_binary` (publication upload/download) — returns `{status, encoded}`, the adapter decodes it, and neither the request nor the response payload contains a credential (FR-07).
- [ ] `sync_provider_binary` (caller auth / stale session / state / destination mismatch) — returns the same code set as the JSON command with 0 sends (FR-07, FR-14).

Cross-cutting integration

- [ ] `connect_sync_provider` for a second kind while one provider is active — the first provider keeps its active row and valid session; the second is persisted unverified/inactive and activation returns `contention` until disconnect (EC-15, EC-26).
- [ ] two concurrent approvals of the same row — exactly one succeeds, the other returns `contention`, and the database is never observed with two active rows (NFR-04, EC-15).
- [ ] handler registration — `generate_handler!` registers the seven new commands and neither removed name; the e2e mock switch throws `Unexpected native command: sync_http_request` when an old name is invoked (FR-06, regression).
- [ ] redaction sweep — every new command runs in its success and failure modes with sentinel credentials; captured IPC payloads, serialized errors, native log records, `console.*` output, DOM, `localStorage` and `sessionStorage` contain 0 sentinel occurrences, including when a provider error body carries a token-like string (NFR-01, FR-05, EC-19).
- [ ] no unsolicited traffic — starting the application and opening the settings panel produce 0 provider or analytics requests, asserted by a zero-count route intercept in Playwright and by 0 sender calls natively (NFR-10).

`e2e/sync-settings.spec.ts` (Chromium and WebKit)

- [ ] browser preview without a Tauri mock — the library renders the Synchronization entry, opening it discloses that synchronization requires the native application, no credential field is rendered, and a pre-installed `invoke` counter stays at 0 (FR-28, EC-02).
- [ ] native mock, Dropbox happy path — provider choice and app key submit, the busy state is announced through the panel's `role="status"`, and the connected snapshot renders the canonical destination with no token in the DOM (FR-27, FR-31).
- [ ] invalid WebDAV input (`http://`, userinfo, query) — inline validation messages appear and the connect command is never invoked (FR-30, FR-27).
- [ ] native rejection (`contention`, `invalid-destination`) — the sanitized message appears in the panel-scoped alert region, the panel stays open and its actions re-enable (FR-27).
- [ ] connect then cancel while busy — the `cancelled` outcome renders, actions re-enable, and no credential reaches browser storage (FR-27, EC-13).
- [ ] disconnect confirmation — the snapshot returns to `provider: null`/unverified, credential fields clear, and the library content is unchanged (FR-23, FR-27).
- [ ] keyboard and focus — opening by keyboard moves focus into the panel, Escape closes it and returns focus to the trigger, tab order is not trapped, password inputs are `type="password"` with `autocomplete="off"` and programmatic labels, and both colour schemes render the shared input rule (FR-31, EC-25, NFR-09).
- [ ] storage hygiene — after a failed Bearer connect using a sentinel token, the token is absent from the DOM, `console`, `localStorage` and `sessionStorage` (NFR-01, FR-22).
- [ ] `e2e/catalog-conflict.spec.ts` regression — the native mock recognises only the current command names and every existing catalog-conflict assertion still passes (FR-06).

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

<!-- CANON ABSENT — no ${docs-root}/canon/ui-design-bible.md found.
     Ask the project owner to establish the UI canon to enable compliance gating. -->

UI-visible FRs in this spec are FR-27, FR-28 and FR-31 (the transient settings surface and its library entry). Because the UI canon is absent, those rows assert feature-intrinsic behavior against the existing `RemoteCatalog.svelte` panel shape, `src/style.css` base rule and both colour themes; canon-token assertions are deferred under OQ-02 and recorded as `[CANON-DEFERRED]` in OQ-22 rather than invented. FR-29 and FR-30 are non-visual modules with unit-level acceptance. No row below authorizes a live provider request, a mobile build or an installed-runtime claim.

**Contract interpretation for PM rows:** "no provider I/O" means the injected fake transport or fixture server observes zero outbound requests; "typed outcome" means the `{code, message}` contract of FR-13; "unchanged" for local data means row counts and values in the library, reading-state and annotations tables before and after the operation are identical.

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | A fake `SecretStore` containing a Dropbox credential | `load(dropbox)` runs, then `load(webdav)` with no entry | The first returns the stored value and the second returns the distinct `absent` outcome, not an error | — |
| FR-01 | Fake backends configured to return `denied`, `unavailable` and a backend failure | Store, load and delete run against each backend | The three typed outcomes are distinguishable, and no plaintext file, SQLite row or environment variable is created | — |
| FR-02 | A Linux test build with an injected fake Secret Service backend | Store, load and delete run | The Linux implementation is selected and round-trips through the fake without touching a live session bus | — |
| FR-02 | The non-Apple platform wiring and the source `cfg` gates | A credential-dependent command runs and the source is reviewed | The command returns `unavailable`, Apple Keychain code exists only under Apple `cfg`, and no plaintext fallback branch exists | — |
| FR-03 | No Secret Service daemon, keyring or credential backend | The application starts and a non-credential command runs | Setup succeeds and the non-credential command completes | — |
| FR-03 | No credential backend | Connect and a provider request run | Each returns `secure-storage-unavailable` and the fake provider transport records zero requests | — |
| FR-04 | A successful Dropbox token exchange | Native credential state and the IPC response are inspected | The refresh token is in the fake `SecretStore`, the access token exists only in native memory, and neither appears in the response | — |
| FR-04 | A completed connect | The frontend snapshot, serialized command outputs and TypeScript types are inspected | No access-token or refresh-token field exists on the frontend side | — |
| FR-05 | Every new command in success and failure modes | Responses, errors, logs, DOM, `localStorage` and `sessionStorage` are scanned | No token, password, authorization value or keyring identifier is present | — |
| FR-05 | A provider reply carrying a token-like string in its error body | The error is mapped and rendered | The raw body is absent from the message, the console and the page | — |
| FR-06 | The M2 tree | The native handler list, TypeScript exports and imports are inspected | `sync_http_request`, `sync_binary_request`, `Scope`, `SyncScope` and `SyncSession` are absent, and an old command name in the e2e mock throws as unknown | `native-http.test.ts` codec tests survive; `providers.test.ts`, `publication-providers.test.ts` and Rust `sync_http` tests rewritten |
| FR-06 | A Dropbox or WebDAV journal or publication adapter | An outbound request is captured | The request has no `authorization` key and the constructor accepts no credential parameter | `providers.test.ts`, `publication-providers.test.ts` |
| FR-07 | An approved provider with a stored credential | A provider-scoped request includes an `Authorization` header | The request returns the caller-authorization code, the header is not forwarded and zero provider requests occur | Rust `sync_http` tests that currently supply auth |
| FR-07 | A header-free request that passes URL, method and conditional validation | The request is sent | Native adds exactly one credential header with the expected scheme and the provider receives it once | Rust `sync_http` validation tests |
| FR-08 | The approved destination `https://dav.example.test/books` and a hint with the identical canonical value | A request resolves | Native injects the credential and issues the request against the stored destination | — |
| FR-08 | A hint differing by trailing slash, case, an extra segment, or a hostile value | A request resolves | `destination-mismatch` returns before credential injection and zero provider requests occur | — |
| FR-09 | A table of valid Dropbox and WebDAV destinations | Approval validation and request resolution run | Both accept the same set and produce byte-identical canonical values | — |
| FR-09 | Userinfo, query, fragment, control character, backslash or `..` input | Either approval or resolution validates it | Both reject it with the same `invalid-destination` code | — |
| FR-10 | The states unapproved, inactive, unverified and credential-absent | A journal or binary provider request runs | Each returns its typed state code and the fake transport observes zero requests | — |
| FR-10 | An approved, active, verified provider with a stored credential | A valid request runs | Exactly one request is issued and it carries the native credential | — |
| FR-11 | An empty database | The schema initializes twice | `sync_provider` exists with its six columns, the kind/verification/active CHECK constraints and no secret column, and the second initialization is a no-op | — |
| FR-11 | One active provider row | A second active row is inserted directly | The partial unique index rejects it and no state with two active rows exists | — |
| FR-12 | Expected state `unverified, active=0` | Approval runs, then a second approval with any other expected state | The first updates `approved_at` and resets verification with active 0; the second returns false and writes nothing | — |
| FR-12 | A verification result | The transaction commits, including an injected failure case | Success persists `verified, active=1`, failure persists `failed, active=0`, and the injected failure leaves the previous row unchanged | — |
| FR-13 | Each failure mode of the new commands | Commands are invoked | Every result is `{code, message}` with a code from the closed enum and a native-authored message containing no provider text | — |
| FR-13 | A code unknown to the TypeScript union | It is mapped for display | It degrades to a generic sanitized message, and no unknown field is rendered or logged | — |
| FR-14 | A connect result with generation N | A request carries N, then disconnect or reauthorize produces N+1 and the old request is repeated | N is accepted before the change and rejected natively after it with zero provider I/O | — |
| FR-14 | A missing, zero or fabricated generation | A provider request runs | It is rejected before credential resolution and no provider request occurs | — |
| FR-15 | A started Dropbox flow | State, verifier and challenge are inspected | State and verifier are 32 random bytes base64url and the challenge equals the base64url S256 hash of the verifier | — |
| FR-15 | A pending flow | A second start and a replayed state arrive | Only one flow remains pending, the second start is rejected, and the replay triggers no second exchange | — |
| FR-16 | The host-independent authorization core | `cargo test --lib` runs on Linux | PKCE vector, redirect parsing, state single-use and error-mapping tests pass without a Tauri app or platform API | — |
| FR-16 | The core module's dependency list | Imports are reviewed | It depends only on portable crates and no loopback, browser, plugin or platform API | — |
| FR-17 | Port 53682 is free | Authorization starts | The listener binds before the external browser opens and accepts exactly one request on the exact callback path | — |
| FR-17 | Port 53682 is occupied, or a wrong path or timeout occurs | Authorization starts | `port-unavailable` returns with no browser and zero provider requests; the wrong path or timeout ends the flow with one accept at most | — |
| FR-18 | A valid authorization code | The exchange runs | It uses the fixed redirect URI and a bounded HTTPS-only no-redirect client with a 64 KiB reply limit and no client secret, and no token appears in logs or IPC | — |
| FR-18 | A 401/403 reply or an over-limit reply | The outcome is mapped | The result is `reauthorization-required` or a bounded sanitized error and nothing is stored | — |
| FR-19 | A valid callback | It is accepted, then a duplicate callback arrives | Exactly one token exchange occurs, the connect invocation resolves once, and the duplicate is rejected without a second exchange | — |
| FR-19 | `error=access_denied`, a wrong state, or an explicit cancel | The flow is processed | It resolves `denied` or `cancelled`, the listener closes, the verifier is dropped and no credential is written | — |
| FR-20 | A desktop build | Tauri config, handler registration and the configuration test are inspected | No deep-link scheme, plugin or callback adapter is active for desktop | — |
| FR-20 | The mobile `cfg` source and the configuration test | They are reviewed and the configuration test runs | The `minima://` adapter exists only behind mobile `cfg`, no lane records it as compiled, and Android credential lookup returns `unavailable` | — |
| FR-21 | An existing HTTPS folder with a valid Basic or Bearer credential | WebDAV setup runs | An authenticated PROPFIND returns 207 and the folder becomes approvable | — |
| FR-21 | Userinfo, query, fragment, control characters, a non-HTTPS URL, or a PROPFIND non-207 | WebDAV setup runs | Setup rejects it with a sanitized code and no approved provider record is written | — |
| FR-22 | A WebDAV password or bearer token entered in the panel | Approval runs | It crosses IPC once, is written to the fake `SecretStore`, and is absent from the response, frontend state and browser storage | — |
| FR-22 | A rejected WebDAV approval | The panel renders the error | The credential string is absent from the DOM, console, `localStorage` and `sessionStorage` | — |
| FR-23 | An existing credential | Reauthorize succeeds, then fails or is cancelled | Success replaces the credential and resets verification/active; failure or cancellation keeps the previous credential and provider state | — |
| FR-23 | A connected provider | Disconnect completes | The credential entry is deleted, active stays 0 and the library, reading-state and note counts are unchanged | — |
| FR-24 | A fixture server supporting conditional writes | Verification runs | It creates only `minima-probe-<32 hex>`, reads it back, verifies a strong ETag or revision, conditionally updates, observes stale rejection 412/409 and deletes the probe | — |
| FR-24 | An injected 412, 409, timeout or malformed reply at each phase | Verification runs | Cleanup is attempted on every exit path, the provider is disabled and the `verification-failed` outcome returns | — |
| FR-25 | The native-only request builder | PROPFIND, DELETE, `delete_v2` and probe-object requests are constructed | They are accepted only for the isolated probe name and bounded bodies | — |
| FR-25 | The caller-facing transport | The same methods, endpoints or object names are attempted | They remain rejected and the caller allowlist is byte-for-byte unchanged | Rust `sync_http` rejection tests |
| FR-26 | An approved provider | Verification fails, then a journal request runs | The persisted state is `failed, active=0` and the journal request returns `verification-failed` with zero provider I/O | — |
| FR-26 | A successful verification | State is read and a valid request runs | `verified, active=1` persists and the request proceeds; no failing path records verified or active | — |
| FR-27 | The native library screen | Synchronization is opened | The panel offers provider choice, Dropbox app key, connect/reauthorize/cancel/disconnect and WebDAV folder with Basic/Bearer, and contains no status-machine, orchestration or switch control | — |
| FR-27 | A provider error | The panel renders it | The actionable sanitized message appears inside the panel error region, and the panel stays open with its actions re-enabled | — |
| FR-28 | The browser preview with no Tauri mock | The library renders and Synchronization is opened | The entry is visible, the panel discloses that synchronization requires the native application, and no credential field is shown | `e2e/reader.spec.ts` library assertions |
| FR-28 | The native app | The library renders and the panel is opened | Native status loads only on explicit open and the preview disclosure is absent | — |
| FR-29 | A non-Tauri host | `provider-session` status runs | It returns `unavailable` with the preview reason and the test observes zero `invoke` calls | — |
| FR-29 | The UI module graph | Imports are inspected and a mock `invoke` captures arguments | Only `provider-session.ts` reaches sync commands, `native-coordinator` is not imported by UI, and no token or authorization argument is passed | — |
| FR-30 | Table-driven WebDAV inputs | Validation runs | Valid Basic/Bearer forms pass, malformed or untrusted forms fail, and the module imports no Svelte, Tauri or provider module | — |
| FR-30 | Every defined error code, plus an unknown code | It is mapped for display | Each known code returns a sanitized actionable message and the unknown code falls back to a safe generic message | — |
| FR-31 | The panel opened from the trigger by keyboard | It opens and then closes with Escape | Focus enters the panel, Escape closes it and focus returns to the trigger | — |
| FR-31 | The credential fields and message regions in both themes | They are inspected and rendered | Fields are `type=password` with autocomplete off and programmatic labels, progress uses `role=status`, errors use a panel-scoped alert region, and the shared base rule styles inputs in both themes | — |
| FR-32 | The amended manifest and validator | The Flatpak preflight runs | `--share=network`, `--socket=session-bus` and `--talk-name=org.freedesktop.secrets` are present, accepted and each has a passing positive test | `scripts/native/flatpak.test.mjs` grant assertions |
| FR-32 | Any other forbidden grant (filesystem, system bus, `device=all`, own-name, allow, persist) | The validator runs | It is rejected exactly as before | `scripts/native/flatpak.test.mjs` rejection assertions |
| FR-33 | `src-tauri/capabilities/default.json` | It is parsed | `core:default` is scoped to the `main` window and no app-level `permissions/` manifest exists | — |
| FR-33 | A capability for another window or a missing main-window scope | The tooling test runs | It fails | — |
| FR-34 | `src-tauri/Info.ios.plist` | It is parsed | `CFBundleURLTypes` declares the `minima` scheme exactly once | — |
| FR-34 | The Android manifest | It is parsed | An intent-filter declares the `minima` scheme and docs/evidence record it as authored-not-compiled | — |
| FR-35 | The tracked configuration files | The native-config test runs | Scheme consistency per platform, absence of a client secret, absence of a JS-exposed secret-bearing command and `bundle.active=false` all pass | — |
| FR-35 | A mutated config with a duplicate scheme, a client secret field or `bundle.active=true` | The native-config test runs | It fails and names the inconsistency | — |
| FR-36 | The updated dependency set | A clean checkout runs `npm ci`, `cargo fetch --locked` and `cargo test --lib --locked` | All succeed from the committed locks | CI frontend and Linux Rust install steps |
| FR-36 | A lockfile omitting a new dependency, or an install path resolving unlocked | The locked check runs | It fails | `ci.yml` locked steps |
| FR-37 | The implementation commit | The four documents are reviewed | They describe the native-owned session, `SecretStore` port, PKCE/WebDAV setup, verification gate and validation levels without caller-auth claims | — |
| FR-37 | Text stating caller-supplied scope remains or that PKCE/secure storage are unimplemented | The documentation review runs | The stale claim is flagged and removed | — |
| FR-38 | The evidence register | `check-evidence` runs | Every new M2 row is `landed-component` or `source-review` with `provider: n/a` and a bound commit | `scripts/check-evidence.test.mjs` |
| FR-38 | A row claiming an installed, mobile-compiled or live-provider check | The register is validated and reviewed | It is rejected and `MC-03`'s live-probe clause remains open | `scripts/check-evidence.test.mjs` |
| FR-01 | A stored credential whose version byte is unknown, or whose payload is truncated | It is loaded | The typed malformed outcome maps to `reauthorization-required`; nothing panics and no bytes are echoed | — |
| FR-03 | No credential backend, and a WebDAV approval is attempted | Connect runs | `secure-storage-unavailable` returns and no provider row is left approved; the previous state is unchanged | — |
| FR-04 | An expired native access token | A journal request runs | It is refreshed from the stored refresh token, exactly one request is sent, and no token is persisted, logged or returned | — |
| FR-05 | Every new command in success and failure modes with sentinel credentials | Captured native logs and `console` output are scanned | 0 sentinel occurrences in stdout/stderr, console capture and log records | — |
| FR-06 | TypeScript source that still imports the deleted names | `npm run check` and the test build run | Re-importing `SyncScope`/`SyncSession` fails to compile and no production import references them | `native-http.test.ts` codec assertions retained |
| FR-07 | A caller header named `Authorization` in mixed case, or with a trailing space | A provider request runs | `caller-authorization-rejected` in every casing and the header is never forwarded | — |
| FR-08 | A destination hint that matches the canonical value but has no provider row | The request resolves | `unapproved` returns before any credential load and zero provider requests occur | — |
| FR-11 | A direct insert of `active=1, verification='failed'` | The insert runs | The `active ⇒ verified` CHECK rejects it and the table is unchanged | — |
| FR-12 | A disconnect CAS whose expected state no longer matches | The transition runs | It returns false/`contention` and the row is byte-identical afterwards | — |
| FR-14 | A request carrying the generation of a disconnected provider | The request runs | `stale-session` returns with 0 credential loads and 0 provider requests | — |
| FR-16 | A callback with a repeated `state`, a missing `code`, or an oversized query | The host-independent core parses it | Each is rejected with the documented code before any exchange | — |
| FR-22 | A WebDAV Bearer token is submitted and the probe then rejects the folder | The row, snapshot, response and browser storage are inspected | The token is absent from all four and no credential is retained after the failure | EC-14, EC-17 |
| FR-23 | Disconnect for a provider with no stored credential entry | Disconnect runs | It succeeds idempotently, active stays 0, and no error is shown | — |
| FR-24 | A stale conditional write accepted with 200 instead of 412/409 | Verification runs | Verification fails, the provider is disabled and the probe object is still deleted | — |
| FR-26 | Cleanup itself fails after a verification failure | The outcome is recorded and later requests are made | The provider stays `failed, active=0` and no path records `verified` or `active` | — |
| FR-29 | A native rejection that is a string, `null`, or `{code:'made-up'}` | The gate normalises it | `provider-request-failed` with the generic message returns and no unknown field is rendered | EC-27 |
| FR-30 | A Basic credential with an empty username, and a Bearer token containing a newline | Validation runs | Both are rejected with a sanitized message that does not echo the entered value | — |
| FR-33 | A capability file that adds an app command permission or targets a window other than `main` | The configuration test runs | It fails and names the capability inconsistency | — |
| FR-34 | A plist declaring two `minima` schemes, or a fragment declaring a different scheme | The configuration test runs | It fails and names the duplicate or mismatched scheme | — |
| FR-36 | A lockfile missing a newly added dependency | The locked check runs | The corresponding locked fetch/test fails and names the missing package | — |

---

## 8. Open Questions

<!-- All agents may append to this section. No agent removes another's entries.
     Mark resolved items with [RESOLVED] and the resolution, do not delete them. -->

Assessment inputs: `docs/specs/sp-20261212-native-trust-boundary-assessment/consolidated-inputs.md` (native Rust, frontend sync, settings UI and platform wiring reviews at `d12a2b8`). Items surfaced for architect review are OQ-07 (credential crate and target-scoped dependencies), OQ-13 (command/error contracts and native-only request builder placement) and OQ-17 (provider-table placement, SQLite connections and lock ordering); the Flatpak policy decision is OQ-05 and the truthful mobile boundary is OQ-06.

- [ ] **OQ-01** — [ASSUMED] The product-vision canon is absent; alignment is judged against the approved parent specification §2 goals and non-goals and the repository product scope in `AGENTS.md`. *Defensible default:* no `${docs-root}/canon/product-vision.md` exists, and the parent specification is the approved product direction for this milestone.
- [ ] **OQ-02** — [ASSUMED] The UI design canon is absent; the settings surface follows the existing `RemoteCatalog.svelte` transient-panel shape, `src/style.css` visual baseline, both colour themes, wrapped labels and sentence-case copy. *Defensible default:* the parent specification records the canon as absent and preserves the existing UI baseline; inventing canon tokens is forbidden.
- [ ] **OQ-03** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] Parent `NFR-02` (publication frames denied synchronization IPC and unrestricted capabilities) is reserved for M5 frame-level capability isolation and is not claimed by this milestone, even though the plan's M2 generation brief lists it.
- [ ] **OQ-04** — [OUT-OF-SCOPE-FOR-THIS-MILESTONE] [ASSUMED] Live provider probes, installed-runtime acceptance and release-gate closure are owner-gated and remain at M6; M2 evidence rows use only `landed-component`/`source-review` with `provider: n/a`, and the live-probe clause of `MC-03` stays open. *Defensible default:* the milestone brief excludes live probes and the repository forbids claiming unexecuted checks.
- [ ] **OQ-05** — [ASSUMED] The three Flatpak grants are authorized by the milestone request; "exactly" means three new grants on top of the existing `--share=ipc`, `--socket=wayland`, `--socket=fallback-x11` and `--device=dri`. Sandbox network/Secret Service behavior remains unverified because no Flatpak toolchain exists in this environment. *Defensible default:* the request names the exact grants and the assessment records the toolchain absence.
- [ ] **OQ-06** — [ASSUMED] Mobile wiring is authored, not compiled: Android credential storage returns `Unavailable` in M2, the `minima://` adapter is mobile-`cfg` only, the Android manifest is tracked or deterministically generated (architect decides), and no desktop deep-link is registered. *Defensible default:* the platform assessment and parent `R-11` forbid reporting an unexecuted mobile build; the brief explicitly excludes a desktop scheme.
- [ ] **OQ-07** — [ASSUMED] The credential/keyring crate and its target-scoped `cfg` dependency declaration are selected by sp-architect/plan and proven by a small spike before the spec fixes the dependency; CI and tests use an in-memory fake and never require a live keyring or session bus. *Defensible default:* no keyring dependency exists today, and the assessment warns that adding one invalidates prepared caches.
- [ ] **OQ-08** — [ASSUMED] Authorization and verification bounds are: 300 s callback wait, 8 KiB callback request line, 64 KiB token reply, 64 KiB probe reply, 10 s connect / 60 s total client timeouts, fixed port 53682 with no random fallback, Depth 0 PROPFIND, `minima-probe-<32 lowercase hex>`, and at most two cleanup attempts. *Defensible default:* values are at or below the existing transport limits and mirror `scripts/sync-probe.py` semantics.
- [ ] **OQ-09** — [ASSUMED] WebDAV accepts only an existing HTTPS folder with an authenticated `PROPFIND` 207 at approval; private-CA/custom client-certificate handling is out of scope, TLS verification stays enabled, and the supported server matrix remains the owner-nominated one from parent `OQ-03`. *Defensible default:* the parent specification requires strong conditional semantics and no certificate-check bypass.
- [ ] **OQ-10** — [ASSUMED] The session generation is native in-memory state that increments on disconnect, reauthorize and a new approval; the first successful callback completes a pending flow and duplicate callbacks are rejected without a second exchange. *Defensible default:* M2 has no orchestration persistence, and the assessment requires native stale-session rejection rather than TS-only checks.
- [ ] **OQ-11** — [ASSUMED] Successful verification sets `verified, active=1` for the just-approved provider, while M3 owns the status state machine, switch UX and parent `FR-25` reversible activation UI. A read-only credential-free status snapshot (kind, destination, verification, active, app-key presence) serves the panel. *Defensible default:* the milestone brief requires the `active` column and the verification gate but excludes M3 orchestration and switch UX.
- [ ] **OQ-12** — [ASSUMED] Activation returns CAS false while another provider is active; the user disconnects the current provider before connecting another, so no implicit switch is implemented in M2. *Defensible default:* the partial unique index enforces one active row and the switch UX is explicitly M3.
- [ ] **OQ-13** — [ASSUMED] Command names, argument shapes, the Rust error enum/TS union and the exact read-only snapshot shape are architect-owned; this spec fixes behavior, not signatures. The caller-facing `sync_http.rs` allowlist stays byte-for-byte unchanged, and the native-only builder is a separate focused module. *Defensible default:* the architecture assessment requires policy separation and forbids widening the caller validator.
- [ ] **OQ-14** — [ASSUMED] Evidence rows, documentation updates, both lockfiles and cache re-provisioning are delivery requirements; if dependency fetch or Flatpak/container cache refresh is blocked in this environment, the lane records the exact blocker and claims no pass. Repo-wide clippy/rustfmt clean-up is excluded; only changed files are formatted. *Defensible default:* repository evidence and reporting rules forbid inferred results, and the assessment records the pre-existing `cargo fmt --check` failure.
- [ ] **OQ-15** — [ASSUMED] The Dropbox app key is a non-secret public-client identifier, is required for approval/connect, is stored in `sync_provider.app_key`, is editable in the panel, and is never accompanied by a client secret; app registration and redirect-URI approval remain owner actions. *Defensible default:* PKCE public clients have no secret, and the milestone brief names `app_key` in the provider table.
- [ ] **OQ-16** — [ASSUMED] A failed or cancelled reauthorize is all-or-nothing: the previous credential and provider state remain usable, and no partial replacement is committed. *Defensible default:* replacing a working credential with a failed flow would silently break a verified provider.
- [ ] **OQ-17** — [ASSUMED] The `sync_provider` table lives in `SyncStore` or a dedicated store chosen by sp-architect, with the same `busy_timeout`, short lock scopes and an IMMEDIATE-transaction CAS contract; the fourth connection on one SQLite file and its lock ordering are documented. *Defensible default:* the architecture assessment recommends extending `SyncStore` and forbids holding a synchronous lock across `.await`.
- [ ] **OQ-18** — [ASSUMED] [TESTABILITY] Every new native module must accept its dependencies by explicit construction — secret-store handle, HTTP sender, browser launcher, clock, RNG and flow registry — so `cargo test --lib` can exercise them without a session bus, loopback bind, external browser, network or live provider. Production wiring constructs the real implementations in `lib.rs`. *Defensible default:* parent §5.1 requires dependency injection by explicit construction rather than service location, and this container has no session D-Bus and no Secret Service provider.
- [ ] **OQ-19** — [TESTABILITY] The production client is `https_only(true)` with redirects disabled and no injectable trust anchor (OQ-09). A plain-HTTP `tiny_http` fixture is therefore unreachable end-to-end, so integration coverage is split: request construction and resolution assert zero network; the send path runs against the fixture through the injected sender; TLS-only, no-redirect and timeout bounds are asserted on the client builder. An HTTPS fixture with a test trust anchor would require an explicit owner decision, and no TLS behaviour is claimed as executed until then.
- [ ] **OQ-20** — [TESTABILITY] `tiny_http` becomes a dev-dependency (plus a loopback TLS feature only if OQ-19 is resolved), so it must appear in `Cargo.lock` under FR-36. If dependency fetch is blocked in this environment (OQ-14), the fixture-server tests are recorded as not run — never skipped silently and never reported as passing.
- [ ] **OQ-21** — [TESTABILITY] No DOM test harness exists: `vitest run src` is Node-only and the repository has no `jsdom`/`@testing-library/svelte`. Component behaviour for FR-27, FR-28 and FR-31 is therefore verified only in Playwright Chromium and WebKit. A component-level unit test would require adding a DOM environment, which is a dependency decision outside this milestone.
- [ ] **OQ-22** — [CANON-DEFERRED] The UI design canon is absent (OQ-02). The canon-compliance assertions for the UI-visible FRs (FR-27, FR-28, FR-31) are deferred: §7.3 asserts the feature-intrinsic states (`closed`, `loading`, `preview`, `ready`, `busy`, `error`) and the existing `RemoteCatalog.svelte`/`src/style.css` baseline instead of invented component or token identifiers. Revisit at the next plan iteration after `/ui-canon-bootstrap`.
- [ ] **OQ-23** — [ASSUMED] [TESTABILITY] The session generation is a `u64` in Rust and a `number` in TypeScript. Either the counter is guaranteed to stay at or below `Number.MAX_SAFE_INTEGER`, or the IPC contract serialises it as a decimal string; the tests assert the chosen representation so a fabricated or wrapped value can never be silently accepted. *Defensible default:* `AGENTS.md` forbids lossy `number` use for integer identifiers outside the safe range.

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
