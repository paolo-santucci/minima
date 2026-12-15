# Consolidated assessment inputs — SP native trust boundary (M2)

**Consolidated from** (all at `d12a2b8`):
- `native-sync-rust-review.md`
- `frontend-sync-review.md`
- `sync-ui-review.md`
- `platform-wiring-review.md`

**Feature**: LP Milestone 2 "native trust boundary" — FR-06, FR-07, FR-08, FR-09. Credentials only in platform secure storage; approved destination, scope and credentials resolved natively; Dropbox PKCE and WebDAV HTTPS consent; conditional-semantics verification gate; minimal settings surface; M3 status/orchestration excluded.

All four reports agree the landed sync core is sound and the work is additive except for one deliberate removal (the caller-scoped transport). No Critical defect exists in the unchanged baseline; every Critical item below is a condition on the M2 design.

---

## Unified Spec Inputs

### Components and files that will be affected

**New native modules** (one job each):
- `src-tauri/src/sync_provider.rs` — provider configuration/approval/verification persistence and commands (or a deliberate extension of `sync_store.rs`).
- `src-tauri/src/sync_secret.rs` — credential store port + Linux Secret Service impl + Apple Keychain (cfg) + fail-closed `Unavailable`, plus an in-memory fake for tests.
- `src-tauri/src/sync_auth.rs` — PKCE S256, state/verifier lifecycle, loopback listener, deep-link callback adapter (mobile cfg only), token exchange.
- `src-tauri/src/sync_verify.rs` — conditional-semantics probe (create-only, readback, strong ETag/rev, conditional update, stale-token rejection, cleanup).

**Extended native files**: `src-tauri/src/sync_http.rs` (reuse client limits and the untouched caller-side validator; native-only request construction), `src-tauri/src/lib.rs` (state wiring, plugin registration, handler list), `src-tauri/src/sync_schema.sql` (additive `sync_provider` DDL), `src-tauri/Cargo.toml` + `Cargo.lock`, `src-tauri/tauri.conf.json`, `src-tauri/Info.ios.plist` (new), `src-tauri/capabilities/default.json` (new), Android manifest under `src-tauri/gen/android/`.

**Frontend**: new `src/lib/sync/provider-session.ts` (typed IPC surface, availability, session registry) and `src/lib/sync/settings.ts` (pure validation + code→message mapping); new `src/SyncSettings.svelte`; edits to `src/lib/sync/native-http.ts`, `native-coordinator.ts`, `dropbox.ts`, `webdav.ts`, `publication-providers.ts`, `src/lib/storage.ts`, `src/App.svelte` (one entry point), `src/style.css` (base form rule).

**Tests**: Rust unit tests in each new module and in `sync_http.rs`; `src/lib/sync/provider-session.test.ts`, `settings.test.ts`, `native-coordinator.test.ts`, rewritten `providers.test.ts`, `publication-providers.test.ts`; `e2e/sync-settings.spec.ts`; `scripts/native-config.test.mjs` for mobile/config consistency; updated `scripts/native/flatpak.test.mjs` if the manifest policy changes.

**Packaging/CI/docs**: `packaging/flatpak/com.paolosantucci.minima.yml`, `scripts/native/flatpak.sh`, `docs/sync.md`, `docs/sync-probes.md`, `docs/architecture.md`, `docs/development.md`, `docs/evidence/register.json` + `README.md`.

### Patterns to follow

- Injected transports (`HttpTransport`, `BinaryTransport`) and discriminated unions for expected outcomes; native is the only credential owner.
- Typed `#[tauri::command]` with `State<'_, Managed…>`; short lexical lock scopes; IMMEDIATE transaction with CAS returning `false` on contention (as `commit_sync_snapshot` does).
- Exact canonical destination equality; allowlists; sensitive-header marking; sanitized `{code, message}` errors on the new surface.
- `RemoteCatalog.svelte` shape for a transient panel: component owns open/busy/message, App owns visibility only.
- Commit-bound, redacting native lane adapters for pending runtime evidence; evidence rows limited to tiers actually executed.

### Anti-patterns present that must not be propagated

- Caller-supplied folder/scope/`Authorization` (`Scope`, `SyncScope`, `SyncSession`) — the bypass M2 exists to close.
- Widening the caller-scoped validator to reach PROPFIND/DELETE/`delete_v2`/token exchange.
- `Result<_, String>` surfaced to the UI as free-form text; `catch {}` collapsing credential-setup failures; `fail()` + `console.error` echoing provider messages.
- Hiding sync when `!isTauri()` instead of disclosing that it needs the native app.
- Credential-shaped frontend state, per-factory `isTauri()` checks, a generic provider factory that hides destination/credential ownership.
- Lock guards held across `await`, blocked secret-service calls on the UI thread, setup-time failure when a credential backend is absent.

### Integration constraints

- **IPC break**: `sync_http_request`/`sync_binary_request` must be removed from `generate_handler!`; only `native-http.ts` calls them and no App/e2e code imports the factories, so removal is low-risk but must update the e2e `__TAURI_INTERNALS__` switch (it throws on unknown commands).
- **Single active provider**: a partial unique index enforces it; approval resets verification and active state; transitions CAS in one transaction; verification failure persists `failed, active=0`.
- **Lock ordering**: read config under a short lock, drop it, then do credential/network work. Keyring and loopback calls go through `spawn_blocking` with a bound.
- **Mobile**: host-independent PKCE/redirect/state logic is unit-tested on Linux; plugin/manifest/plist wiring is authored and recorded as not compiled; desktop does not register a deep-link scheme.
- **Capabilities**: add `capabilities/default.json` scoped to the main window with `core:default`; never add app-level `permissions/` for a subset (it flips `has_app_acl`).
- **Evidence**: mocked OAuth/provider tests can never be recorded as live-provider evidence; `provider: n/a` unless a real provider was exercised.

### Tech debt that blocks or complicates

1. `sync_http.rs` validator is single-purpose and requires caller auth; verification and token exchange need a native-only path (no widening).
2. Flatpak finish-args policy plus validator/tests forbid `--share=network` and `--socket=session-bus` — an owner decision (see cross-module concern 1).
3. No secure-storage abstraction, no keyring dependency, no session bus and no keyring daemon in this container: the Linux round trip cannot be validated here.
4. No typed error taxonomy, no redaction test, no component-test harness (UI verified through Playwright only).
5. Three SQLite connections on one file, no WAL, no general migration runner.
6. `cargo fmt --check` already fails repo-wide; format changed files only.
7. Lockfiles and offline Flatpak caches make dependency additions an explicit re-provisioning step.

### Test coverage baseline

- **Rust**: 22 library tests — `sync_http.rs` 5 (validator only, no network), `sync_store.rs` 10 (CAS/rollback), library 3, reading 3, obsidian 1. No `src-tauri/tests` suite.
- **Frontend**: 111–153 `it(...)` across `src/**/*.test.ts` (M1 recorded 152 passing at `60eca28`); 17 sync test files; `native-http.test.ts` covers only the Base64 codec; no `native-coordinator` test; no settings tests.
- **E2E**: `catalog-conflict.spec.ts` (4) + `reader.spec.ts` (2) on Chromium and WebKit; no sync-settings or preview-fallback coverage.
- **Required additions**: secret-port fake incl. `Unavailable`/`Denied`; approval/transport destination parity incl. hostile inputs; provider CAS transitions + one-active constraint; PKCE S256 vector, state single-use/wrong-state/timeout/cancel; token-exchange sanitization against a fixture server; verification success/failure/cleanup/disable-on-failure (207/412/409); "no request before approval/credential"; absence of the old command names and credential fields; browser-preview fail-closed; UI redaction in DOM/console/storage.

---

## Cross-module concerns

1. **Flatpak policy conflicts with the milestone (platform Critical 1).** The M1 manifest grants no network and no session bus, and the validator plus tests actively reject those grants. Installed-Flatpak sync therefore cannot work unless the policy is amended (minimum: `--share=network`, `--socket=session-bus`, `--talk-name=org.freedesktop.secrets`) with positive tests, or M2 declares Flatpak sync fail-closed and records the sandbox check as pending. **Owner decision required at Gate 1.**
2. **The IPC reshape is a three-layer change.** Rust handler list, TS adapters/coordinator, rewritten adapter tests and the e2e mock switch must land together; a partial change leaves a credential bypass or a broken mock.
3. **Session identity spans Rust, coordinator and UI.** Session generation/invalidation is required so a disconnect or reauthorize cannot leave a stale coordinator writing (frontend I3), and it must be rejected natively, not only in TS.
4. **The error taxonomy is shared.** One serde-tagged Rust enum must map to one TS union consumed by `provider-session.ts`, `settings.ts` and the panel; otherwise each layer re-invents sanitization and leaks provider text.
5. **Capability file must not flip `has_app_acl`.** Adding `capabilities/default.json` is safe; adding app-level `permissions/` for only the sync commands would require granting every existing command at once.
6. **Removal vs. reuse of `sync_http.rs`.** Frontend wants the validator kept byte-for-byte; native needs a separate request builder. The plan must place the shared *client limits* (TLS, no redirect, timeouts, bounds) in one place without widening the caller allowlist.
7. **Dependency additions invalidate prepared offline caches.** `Cargo.lock`/`package-lock.json`, the Flatpak caches and possibly the container image need an explicit re-provisioning step; CI blocks rather than fetching.
8. **Mobile truthfulness.** Both the platform reviewer and the parent spec forbid claiming unexecuted checks: mobile wiring must be recorded as authored-not-compiled, and Android credentials as a fail-closed gap.

---

## Per-module detail

<details>
<summary>Native sync Rust — critical and important findings</summary>

- **C-1** Remove `sync_http_request`/`sync_binary_request`; delete `Scope`/`SyncScope`; adapters stop constructing `Authorization`.
- **C-2** Native-only request constructor for PROPFIND/DELETE/`delete_v2`/probe objects and a separate bounded token-exchange client; caller path keeps rejecting them.
- **I-1** Typed sanitized `SyncError` for the new surface only.
- **I-2** Additive `sync_provider` DDL with CHECK constraints, partial unique index for one active provider, CAS transitions, no secret columns.
- **I-3** One `validate_destination(kind, raw)` used by approval and request resolution, with hostile-input parity tests.
- **I-4** `SecretStore` port with `Unavailable`/`Denied`/`Backend`; `spawn_blocking`; never fail setup; in-memory fake in tests.
- **I-5** One pending OAuth flow; 32 random bytes for state/verifier; S256; fixed `127.0.0.1:53682`; single accept; bounded parse; single-use state; verifier dropped after use; cancel closes the listener; no token in IPC/logs/errors.
- **I-6** Frontend carries no credential state; session at most `{kind}`.
- **I-7** Mobile/deep link authored behind cfg, recorded unverified; frame isolation stays M5.
- **I-8** Credential/OAuth/verification coverage currently zero.

</details>

<details>
<summary>Frontend sync — critical and important findings</summary>

- **C1** Reject caller-supplied `Authorization` natively with a distinct error; synthesize it after URL/method/conditional validation; test the rejection.
- **C2** IPC carries an opaque provider id plus the request; native resolves kind/destination/credential; adapters pass `destination` as an explicit hint compared exactly, with a typed `destination-mismatch` before credential injection; delete `SyncSession`.
- **I1** Remove credential constructor parameters and header construction from all four adapters; tests assert no `authorization` key outbound.
- **I2** Typed Rust enum ↔ TS union; map 401/403 to `reauthorization-required` natively.
- **I3** `connect` returns a session id/generation; native rejects stale ids; disconnect increments; test zero provider I/O after disconnect.
- **I4** `provider-session.ts` is the single browser gate; `status()` returns `unavailable` in preview; tests assert no `invoke`.
- **I5** Table-driven test that journal and binary adapters derive identical paths/URLs.
- **I6** New `native-coordinator.test.ts` asserting no credential arguments.

</details>

<details>
<summary>Sync settings UI — critical and important findings</summary>

- **C1** UI must not touch the credential-bearing session contract; new commands only.
- **C2** Always render the library-level synchronization entry; disclose native-only in preview; Playwright test with no mock.
- **C3** Serializable `{code, message}` error contract with native-authored sanitized text; panel maps codes; redaction test.
- **I1** New `src/SyncSettings.svelte`; do not extend `App.svelte` or the reader `panel` union.
- **I2** Password inputs, focus move/return, panel-scoped `role="status"`/error region, Escape preserved.
- **I3** Shared base rule for inputs/selects in both themes.
- **I4** Panel-local busy; cancellation is a second command; no event/state machine in M2.
- **I5** Availability/capability field from the native snapshot; do not infer from `isTauri()`.
- **I6** Pure `settings.ts` + unit tests; E2E for preview disclosure, invalid URL, auth rejection, connect/cancel, disconnect confirmation, no secrets in storage.

</details>

<details>
<summary>Platform wiring — critical and important findings</summary>

- **Critical 1** Flatpak policy vs. desktop credential flow (decision).
- **Critical 2** Mobile "compile-level only" cannot be compiled here; keep logic host-testable and record the shell as unverified.
- **Important 3** Remove the caller-scoped transport from the handler list and the docs in the same commit.
- **Important 4** Add `capabilities/default.json` (`core:default`, main window); avoid app-level `permissions/`.
- **Important 5** Commit `Info.ios.plist` with `CFBundleURLTypes`; track or deterministically generate the Android intent-filter; verify `init` idempotence; add a tooling test.
- **Important 6** Native-only verification/token modules; do not widen the caller transport.
- **Important 7** Update both lockfiles in wave 1 and re-provision Flatpak caches/container image.
- **Important 8** Provider table in `SyncStore`; short lock scope; no guard across `await`.
- **Important 9** Evidence rows limited to executed tiers; `ci-policy` unchanged unless a real lane is added.
- **S10** `scripts/native-config.test.mjs` for scheme/plist/manifest/`bundle.active` consistency.
- **S11** Loopback: bind first, exact path, single-use state, timeout, categorized errors, `PortUnavailable`.
- **S12** No desktop deep-link scheme for M2.

</details>
