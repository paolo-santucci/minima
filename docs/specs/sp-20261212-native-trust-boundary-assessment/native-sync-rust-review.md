# Native sync Rust surface — pre-implementation assessment

**Feature:** LP M2 "native trust boundary" (FR-06–FR-09), `STATUS.yaml` short-plan `native-trust-boundary`
**Assessed:** tracked HEAD `d12a2b8`; scoped source files unchanged in the working tree
**Method:** static review only — no build, test or network run. Test inventory from source, not execution.

## Summary

The existing native transport is a well-tested, allowlist-validated HTTP client, but it is deliberately caller-scoped and its validator is purpose-built for the journal/publication contract. The feature must delete that surface rather than layer over it, add a native-only request path for verification and OAuth, and introduce provider persistence plus a three-platform credential port without letting SQLite locks cross awaits. Two implementation constraints are critical and must be designed into the spec now.

## Findings

### Critical

**C-1 — Old transport commands must be removed, not shadowed.**

`src-tauri/src/lib.rs:29,32` → `sync_http.rs:16-34,112,231-239` → `src/lib/sync/native-http.ts:7-14` → `native-coordinator.ts:12-14`. The registered `sync_http_request`/`sync_binary_request` accept caller folder (`Scope`) and caller `Authorization`, and stay reachable from the WebView. Adding a native-resolved command beside them leaves the FR-07 bypass and makes acceptance unprovable.

Fix: replace both with kind-scoped `sync_request(kind, request)` / `sync_binary(kind, request)`; delete `Scope`/`SyncScope`; make `DropboxJournalProvider`, `WebDavJournalProvider` and `*PublicationObjects` stop constructing `Authorization`; reduce `SyncSession` to a non-credential marker or remove it; update `native-coordinator.ts`. Add a policy/unit test asserting the old command names and credential fields are absent. No App or e2e caller imports the factories (verified), so removal is low-risk.

**C-2 — Verification and token exchange cannot pass `validate_for`; do not widen the caller path.**

`sync_http.rs:72-80,93-163`; reference semantics in `scripts/sync-probe.py`. Required operations are rejected today: WebDAV `PROPFIND` + `Depth` (method allowlist 119-131, header allowlist 103-104) and `DELETE` cleanup; Dropbox `delete_v2` (endpoint allowlist 146-159); non-journal object names (`object_name` 72-80); and the OAuth token endpoint is outside the Dropbox host allowlist. Loosening `Scope` validation would expose those operations to the frontend.

Fix: add a Rust-only request constructor (e.g. `ObjectKind::{Journal, Publication, Verification{token}}`) plus a separate bounded token-exchange client, constructible only inside native commands; keep caller validation byte-for-byte. Tests: caller path still rejects PROPFIND/DELETE/delete_v2/`minima-probe-*`; native path accepts only the isolated `minima-probe-<32 hex>` object, folder-level PROPFIND (207) and bounded cleanup. Replicate probe semantics: create-only, readback, strong ETag/rev, conditional update, stale-token 412/409, cleanup on every exit path.

### Important

**I-1 — New commands need typed, sanitized errors.**

`sync_store.rs:285,287-344`; `sync_http.rs:36`. Strings force fragile matching for unapproved/disabled/needs-auth/credential-unavailable/denied/verification-failed, and M3 will consume them. Fix: `#[derive(Serialize)] #[serde(tag="code", rename_all="snake_case")] enum SyncError` for the new surface only; no keyring/DBus/provider text or tokens in messages; unknown code fails closed in TS. Keep legacy `Result<_, String>` commands unchanged.

**I-2 — Provider table is additive DDL with enforced invariants.**

`sync_schema.sql:1-59`; `sync_store.rs:35-45`. `sync_migrations` (17-27) is a one-shot seed guard, not a migration framework; each store opens its own connection and runs `CREATE TABLE IF NOT EXISTS` in an Immediate transaction. Fix: keep DDL additive in the owning store's schema, e.g.

```sql
CREATE TABLE IF NOT EXISTS sync_provider (
  kind TEXT PRIMARY KEY CHECK (kind IN ('dropbox','webdav')),
  destination TEXT NOT NULL CHECK (length(destination) BETWEEN 1 AND 4096),
  approved_at TEXT NOT NULL,
  verification TEXT NOT NULL CHECK (verification IN ('unverified','verified','failed')),
  active INTEGER NOT NULL CHECK (active IN (0,1)),
  app_key TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS sync_provider_one_active ON sync_provider(active) WHERE active = 1;
```

No secret columns; timestamps via `strftime('%Y-%m-%dT%H:%M:%fZ','now')`; approval resets `verification='unverified', active=0`; transitions CAS on expected status in one transaction (return `false` on contention like `commit`, 76-80); verification failure persists `failed, active=0` atomically.

**I-3 — One native destination policy shared by approval and transport.**

`sync_http.rs:38-62`; duplicated in TS at `webdav.ts:7-12`, `dropbox.ts:6-12`. Approval must store the canonical destination produced by the same code, or the transport rejects/misinterprets an "approved" value. Fix: expose `pub(crate) fn validate_destination(kind, raw)` (or a small `sync_endpoint` module) used by approve and request resolution; parity tests on hostile inputs (userinfo, query, fragment, control chars, `..`, Dropbox leading `/`); requests resolve only from the stored destination.

**I-4 — Credential port: fail closed, never block the UI, never plaintext.**

`Cargo.toml:15-26` (no keyring/secret-service dependency). Fix: one `SecretStore` port — Linux Secret Service, Apple Keychain behind cfg, `Unavailable` otherwise; distinguish `Unavailable`/`Denied`/`Backend` from "no credential". Call through `tauri::async_runtime::spawn_blocking` with a bound (Secret Service blocks on DBus); never fail `run()`/setup when the backend is absent (headless CI, Android); error only at command time. Store a versioned credential value; refresh token in secure storage, access token memory-only; no file fallback. Tests use an in-memory fake; CI must not require a live keyring. Add target-scoped deps and refresh `Cargo.lock`.

**I-5 — OAuth: one pending flow, fixed loopback, single-use state.**

No random/open/deep-link dependency exists; the token endpoint is outside the transport validator. Fix: managed transient auth state (no global `Arc<Mutex>`), one flow; 32 random bytes for state+verifier (base64url `URL_SAFE_NO_PAD`; `sha2`/`base64` already present); S256; bind `127.0.0.1:53682` only, single accept, bounded HTTP parse and timeout, no random-port fallback; fixed redirect URI in the token exchange; compare state before consuming (single use), reject `error`; exchange via a dedicated bounded client (https-only, no redirects, <=64 KiB); drop the verifier after use; cancel closes the listener. Tokens never enter IPC responses, TS types, logs or errors. If bind fails, report actionably without opening the browser.

**I-6 — Frontend and settings surface: no credential-shaped state.**

`http.ts:3-6,8-14`; `native-coordinator.ts:12-14`; `App.svelte:33,281-292`. Method unions exclude PROPFIND/DELETE, so verification stays native. Fix: transports carry no auth header (native injects); TS session carries at most `{kind}`; provider constructors drop credential args and keep fake transports in tests. Minimal overlay offers connect/reauthorize/cancel/disconnect and WebDAV approve+verify, shows only redacted status (kind, destination, verification, active), uses `isTauri()` fail-closed, persists nothing.

**I-7 — Mobile/deep link is authored-only for now.**

`tauri.conf.json:12-30` has no `plugins` block and `bundle.active=false`; `src-tauri/gen` contains only schemas; no capabilities directory; MC-03 remains blocked. Fix: record deep link as unverified; implement behind cfg with fail-closed runtime and an actionable "not supported on this platform yet" for Android credentials; add deep-link/single-instance config, capability entries and generated mobile manifests only in a change that can at least compile them; do not claim device behavior. App commands are not ACL-gated by default — the boundary is native checks, not IPC permissions; frame isolation is M5.

**I-8 — Credential/OAuth/verification coverage is currently zero.**

Fix: enumerate the additions in the verification section (fake HTTP server for 207/412/409/timeout; fake secret store; assert "no request sent" on unapproved/disabled/unavailable).

### Suggestions

- **S-1** — Assert secret hygiene mechanically: tests that serialized errors, `Response.headers` and logs contain no credential substrings; keep `set_sensitive` on injected headers.
- **S-2** — If verification modes push `sync_http.rs` past complexity/size limits, split policy from execution and keep the caller validator unchanged in a focused module.
- **S-3** — Update `docs/sync.md:15,21,33` and `docs/sync-probes.md:11,21` in the implementation commit; state live probes as not executed; document the provider table/credential contract where the architecture boundary is described.
- **S-4** — Lockfile discipline: add deps, update `Cargo.lock`, verify `cargo fetch --locked` and `cargo test --locked`; CI runs neither clippy nor fmt, and repo-wide `cargo fmt --check` already fails (STATUS known issue) — format changed files only.

## What was done well

- The transport allowlist is genuinely defensive: HTTPS-only, no redirects, no userinfo/query/fragment, bounded bodies, endpoint/method/header/conditional allowlists, and rejection tests (`sync_http.rs:34-175,247-312`).
- Credential hygiene is already considered: sensitive header marking, sanitized network errors, no tokens stored or logged anywhere, error bodies kept out of success paths (198-213).
- The SQLite patterns worth copying are solid: `busy_timeout`, Immediate transactions, CAS revision updates and trigger-forced rollback tests (`sync_store.rs:39-45,66-87,431-440`); `scripts/sync-probe.py` already defines the verification semantics FR-09 asks for.

## Verdict

**APPROVE WITH NOTES** — proceed to spec writing. C-1 and C-2 must appear as design constraints in the spec/plan before implementation; no Critical defect exists in the unchanged baseline.

## Spec Inputs

### Components and files affected

- `src-tauri/src/lib.rs:21-32` — setup/state wiring (provider store, secret/auth/verify state) and the single `generate_handler!`; remove old commands.
- `src-tauri/src/sync_http.rs` — keep the caller-safe client/validation; add native-only verification/token requests; export destination validation.
- New `src-tauri/src/sync_provider.rs` (approval/status persistence + commands), `sync_secret.rs` (port + cfg impls + fake), `sync_auth.rs` (PKCE/loopback/deep link), `sync_verify.rs` (probe). One job per module per repo policy.
- `src-tauri/sync_schema.sql` (or a provider schema file) — additive `sync_provider` DDL.
- `src-tauri/Cargo.toml` + `Cargo.lock` — target-scoped secret-service/keychain, getrandom, browser-open/deep-link deps.
- `src-tauri/tauri.conf.json` and mobile manifests — deep-link config, authored-only.
- `src/lib/sync/{native-http,native-coordinator,dropbox,webdav,publication-providers,http}.ts` (+tests) — remove scope/auth; kind-scoped transports.
- `src/App.svelte` — transient settings overlay entry.
- `docs/sync.md`, `docs/sync-probes.md`; `docs/architecture.md` if the boundary description changes.

### Patterns to follow (and anti-patterns to avoid)

Follow: typed `#[tauri::command]` + `State<'_, Managed…>`; per-operation lock with short lexical scope; Immediate transaction + CAS returning `false`; exact canonical URL equality; allowlists; sanitized `String` errors for legacy commands and a typed enum for the new surface; same-commit docs.

Avoid: caller folder/auth (current `Scope`, `SyncSession`); growing `validate_for` for native needs; duplicated URL policy between TS and Rust; `unwrap`/`expect` on keyring or network; lock guards across `await`; setup-time failure for optional platform capabilities; logging tokens.

### Integration constraints

- **DB:** shared `minima.sqlite3`, four independent connections today; a provider store follows the same open + `execute_batch` pattern; `sync_migrations` is seed-only; partial unique index enforces one active provider.
- **Commands:** removing the old commands is a breaking IPC change, but only `native-http.ts` calls them and the composition factories are unimported by App (verified); no e2e dependency.
- **Frontend interfaces:** `HttpRequest`/`BinaryRequest` method unions exclude PROPFIND/DELETE; native verification only. CSP `connect-src` excludes provider origins, so provider traffic must stay native.
- **Tauri:** no capabilities dir; app commands not ACL-gated; deep-link/mobile projects absent (`gen/schemas` only); `bundle.active=false`; MC-03 blocked; Apple/Android code cannot be compile-validated in Linux CI.
- **CI:** frontend job (`check`, `test`, `build`, Playwright, tooling, evidence) and Linux `cargo test --lib --locked`; no clippy/fmt; new deps require a lock update; tests must not need live keyring/provider/network.

### Tech debt that blocks or complicates

1. Validator is single-purpose and private — verification cannot reuse it without a native-only mode (C-2).
2. String-only errors across the native surface (I-1).
3. No secure-storage abstraction or platform coverage; Apple/Android untestable; pre-existing `cargo fmt` failure.
4. TS session/provider constructors carry token/authorization and tests bake the shape in — refactor spans ~6 files (C-1/I-6).
5. No event/callback or long-running-command precedent for browser-auth completion; choose explicitly (recommended: long-running async command + cancel command for M2).
6. `sync_http.rs` will grow; split if needed.
7. Docs describe the caller-supplied transport as current behavior; rewrite in the same commit.

### Test coverage baseline

- **Rust:** 22 `#[cfg(test)]` tests — `sync_http.rs` 5 (validator-only, no network), `sync_store.rs` 10 (CAS/rollback), library 3, reading 3, obsidian 1; no `src-tauri/tests` integration suite.
- **Frontend:** 17 sync `*.test.ts`; providers use a fake `HttpTransport` with fake tokens; `native-http.test.ts` covers the Base64 codec only; no settings UI tests.
- **E2E:** `catalog-conflict.spec.ts`, `reader.spec.ts`; no sync. Live probes (`scripts/sync-probe.py`) are owner-gated and never run in CI.
- **Required additions:** secret-port fake incl. Unavailable/Denied; approval/transport validation parity; provider CAS transitions and the one-active constraint; auth state/verifier generation, single-use/wrong-state/timeout/cancel, token-exchange sanitization (mock HTTP server); verification success/failure/cleanup/disable-on-failure with a fake server (207/412/409); "no request before credential/approval" assertions; absence of old command names; browser preview fail-closed.
