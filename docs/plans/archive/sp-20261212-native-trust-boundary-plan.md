> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Native trust boundary for synchronization (LP M2: FR-06, FR-07, FR-08, FR-09)

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_plan: docs/plans/lp-20261212-implement-minima-specification-plan.md
parent_milestone: 2
```

**Date**: 2026-12-12
**Author**: sp-planner
**Status**: archived
**Archived-date**: 2026-12-12
**Spec ref**: `docs/specs/sp-20261212-native-trust-boundary-spec.md`

---

## 1. Context

This plan implements LP milestone 2 for minima: it removes the caller-scoped synchronization transport (`sync_http_request`, `sync_binary_request`, native `Scope`, frontend `SyncScope`/`SyncSession`) and replaces it with a native-owned provider session — a provider table with compare-and-swap lifecycle state, a fail-closed `SecretStore` port, Dropbox PKCE authorization in the external browser, WebDAV HTTPS consent, and a conditional-semantics verification gate — plus the minimal transient settings surface, the three Flatpak grants and the capability/plist/manifest wiring required to reach it. Approval, credentials, destination and verification state become native; everything on IPC stays non-secret. The source of truth for behaviour is the spec (§2 FR-01…FR-38, §3 NFR-01…NFR-10, §5 contracts); architecture and component ownership are fixed by spec §4 and are not re-decided here. Ordering is driven by `docs/specs/sp-20261212-native-trust-boundary-assessment/consolidated-inputs.md`: the three-layer IPC reshape (Rust handler list, TS adapters/coordinator, rewritten adapter tests, e2e mock) is one atomic seam, and dependency additions plus both lockfiles belong in the same wave.

**Spec gaps**: none blocking — every FR decomposes into at least one concrete task below.

**Plan-time notes carried into the tasks**

- ⚠️ **Spec inconsistency (non-blocking)**: §7.1 refers to "all 24 codes" while §5.1's `SyncErrorCode` lists **25**. The plan requires one sanitized sentence per code in the §5.1 union (25); the count in §7.1 is the typo.
- ⚠️ **Canon absent**: `docs/canon/ui-design-bible.md` does not exist (spec OQ-02/OQ-22). `[ASSUMED]` UI canon-compliance criteria are advisory until `/ui-canon-bootstrap`; TASK-19 carries the canon-absent notice instead of an invented token assertion, and TASK-21 records the deferral.
- ⚠️ **Environment limits**: this container has no session D-Bus, no Secret Service daemon, no Android/iOS toolchain and no Flatpak host. Runtime platform checks are *recorded as pending*, never reported as passed (spec NFR-05, FR-36, OQ-14/OQ-19).
- ℹ️ **Help wave**: spec §6.3 did **not** fire (`AGENTS.md` declares no `help-root:` and no user-facing help page documents synchronization), so this plan has no help-update wave.
- ℹ️ **Wave-1 verification is wave-scoped**: Wave 1 is one atomic landing (see §5 rule 7). A Wave-1 native task may not be able to compile until the `lib.rs` declarations from TASK-05 exist; individual tasks may run only `cargo fmt` on their own files, and the wave's test/build evidence is produced once the wave is complete.

---

## 2. Dependency Graph

```mermaid
graph TD
    T01["TASK-01 provider store"] --> T16["TASK-16 read_sync_settings"]
    T02["TASK-02 SecretStore"] --> T16
    T01 --> T18["TASK-18 connect/reauthorize/cancel/disconnect"]
    T02 --> T18
    T03["TASK-03 auth core"] --> T11["TASK-11 auth shell"]
    T03 --> T17["TASK-17 token exchange + cache"]
    T11 --> T17
    T11 --> T18
    T04["TASK-04 transport seam"] --> T12["TASK-12 verification probe"]
    T12 --> T18
    T05["TASK-05 handler swap + state"] --> T20["TASK-20 capability + config tooling"]
    T07["TASK-07 TS adapters"]
    T08["TASK-08 provider-session gate"] --> T13["TASK-13 settings.ts"]
    T08 --> T19["TASK-19 settings panel + e2e"]
    T13 --> T19
    T09["TASK-09 e2e mock switch"]
    T10["TASK-10 docs/sync.md seam"] --> T21["TASK-21 docs update"]
    T14["TASK-14 mobile wiring"] --> T20
    T15["TASK-15 Flatpak grants"]
    T06["TASK-06 deps + lockfiles"]
    T17 --> T21
    T18 --> T21
    T19 --> T21
    T20 --> T21
    T18 --> T22["TASK-22 evidence register"]
```

---

## 3. Execution Waves

Wave 1 is the atomic trust-boundary seam: the removed commands, the removed scope types, the new provider-scoped commands, the adapted adapters, their rewritten tests, the e2e mock and every dependency/lockfile change land together in one integrable state. A partially landed rename is a credential bypass and is not permitted.

### Wave 1 — Atomic IPC seam, native foundations, adapters, lockfiles

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
Wave 1 lands as one atomic commit but runs in three ordered batches, because a task cannot compile before the files it declares or imports exist.

**Wave 1A — foundations (parallel)**

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Additive `sync_provider` DDL + `SyncProviderStore` with CAS transitions and one-active index | ✓ | — |
| TASK-02 | `sync_secret.rs` `SecretStore` port, versioned encoding, Linux/Apple/unavailable backends, in-memory fake, `spawn_blocking` bridge | ✓ | — |
| TASK-03 | `sync_auth/core.rs` host-independent PKCE/state/redirect/token-response core | ✓ | — |
| TASK-06 | Target-scoped dependencies in `Cargo.toml` + both lockfiles, locked fetch/build paths | ✓ | — |
| TASK-08 | New `src/lib/sync/provider-session.ts` typed IPC gate + shared `SyncErrorCode` union | ✓ | — |
| TASK-10 | `docs/sync.md`: remove the caller-supplies-authorization/scope statements in the same commit as the seam | ✓ | — |

**Wave 1B — native seam (parallel after 1A)**

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-04 | `sync_http.rs` seam: delete `sync_http_request`/`sync_binary_request`/`Scope`, keep the caller validator byte-for-byte, add `validate_destination`, caller-authorization rejection, native-only builder, `sync_provider_request`/`sync_provider_binary` | ✓ | TASK-06 |
| TASK-05 | `lib.rs`: remove the two caller-scoped handlers, register the two provider-scoped handlers, declare new modules, manage store/secret/session/auth state | ✓ | TASK-01, TASK-02, TASK-03, TASK-04 |

**Wave 1C — consumers (parallel after 1B)**

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-07 | TS adapters and coordinator: drop `SyncScope`/`SyncSession`, no credential parameters, no `Authorization` construction, rewritten tests | ✓ | TASK-08 |
| TASK-09 | e2e native mock switch: recognise only the new command names, throw on the removed ones | ✓ | TASK-04, TASK-05 |

### Wave 2 — Authorization shell, verification probe, read snapshot, packaging consent

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-11 | `sync_auth.rs` desktop shell: pre-bound `127.0.0.1:53682` loopback, single accept, bounded parse, browser launch after bind, flow registry, cancel, cfg-gated mobile `minima://` adapter | ✓ | TASK-03 |
| TASK-12 | `sync_verify.rs` conditional-semantics probe: create-only write, readback, strong validator, conditional update, stale rejection, cleanup on every path | ✓ | TASK-04 |
| TASK-12B | Dropbox conditional-update and stale-revision phases in the native builder | ✓ | TASK-04, TASK-12 |
| TASK-13 | Pure `src/lib/sync/settings.ts` validation + code→sanitized-message map | ✓ | TASK-08 |
| TASK-14 | Mobile platform wiring: `Info.ios.plist`, Android intent-filter fragment, idempotent `android.sh` merge (authored-not-compiled) | ✓ | — |
| TASK-15 | Flatpak: exactly three new grants, validator allows only those, one positive test per grant, all rejections retained | ✓ | — |
| TASK-16 | `read_sync_settings` command: availability + provider snapshot, no credential load, registers in the handler list | ✓ | TASK-01, TASK-02 |

### Wave 3 — Authorization completion, provider lifecycle, settings surface, capability/tooling

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-17 | `sync_auth.rs`: bounded token-exchange client, 401/403 mapping, in-memory access-token cache and refresh | ✓ | TASK-11, TASK-03 |
| TASK-18 | `sync_provider.rs` lifecycle commands: connect (Dropbox + WebDAV), reauthorize, cancel, disconnect, session generation, request gating; registered in the handler list | ✓ | TASK-01, TASK-02, TASK-11, TASK-12 |
| TASK-18B | Resolve the Dropbox access token in the request gate (cache consumer; never inject the refresh token) | — | TASK-17, TASK-18 |
| TASK-19 | `src/SyncSettings.svelte` + always-rendered library entry, shared form base rule, and its Playwright acceptance spec | ✓ | TASK-08, TASK-13 |
| TASK-20 | `src-tauri/capabilities/default.json` (`core:default`, `main` window) + `scripts/native-config.test.mjs` consistency tooling | ✓ | TASK-05, TASK-14 |

### Wave 4 — Documentation and evidence

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-21 | `docs/sync.md`, `docs/sync-probes.md`, `docs/architecture.md`, `docs/development.md` describe the landed trust boundary and validation levels | ✓ | TASK-10, TASK-17, TASK-18, TASK-19, TASK-20 |
| TASK-22 | Evidence register rows for this milestone (`landed-component`/`source-review`, `provider: n/a`) + `npm run check:evidence` | ✓ | TASK-18 |
| TASK-23 | Flatpak README and its policy assertion follow the amended seven-grant sandbox | ✓ | TASK-15 |

---

## 4. Tasks

### TASK-01 — Additive `sync_provider` table and compare-and-swap store

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-11, FR-12, NFR-04, NFR-02 (store lock scope), EC-15, EC-26
**Files in scope**: `src-tauri/src/sync_provider_schema.sql` (new), `src-tauri/src/sync_provider.rs` (new — store portion and its `#[cfg(test)]` module only)
**Agent**: rust-engineer
**Tech context**: SQLite DDL with CHECK constraints and a partial unique index; `rusqlite` IMMEDIATE-transaction compare-and-swap, mirroring `sync_store.rs::commit_sync_snapshot`.

**Description**:
Create the additive schema file and a `SyncProviderStore` that owns its own connection to the same `minima.sqlite3` with the existing `busy_timeout`, applying the DDL in one IMMEDIATE transaction at open (idempotent). Columns exactly per spec §5.2: `kind TEXT PRIMARY KEY CHECK (kind IN ('dropbox','webdav'))`, `destination TEXT NOT NULL CHECK (length(destination) BETWEEN 1 AND 4096)`, `approved_at TEXT NOT NULL`, `verification TEXT NOT NULL CHECK (verification IN ('unverified','verified','failed'))`, `active INTEGER NOT NULL CHECK (active IN (0,1))`, `app_key TEXT CHECK (kind <> 'dropbox' OR (app_key IS NOT NULL AND length(app_key) BETWEEN 1 AND 256))`, table-level `CHECK (active = 0 OR verification = 'verified')`, and `CREATE UNIQUE INDEX sync_provider_one_active ON sync_provider(active) WHERE active = 1`. No secret column of any kind. Expose only read-snapshot and the four CAS transitions (approval → `unverified,0` with refreshed `approved_at`; verification success → `verified,1`; verification failure → `failed,0`; disconnect → `unverified,0`), each reading the expected prior values and updating in one IMMEDIATE transaction, returning `false` on a zero-row update. Do not add lifecycle commands (TASK-18) and do not touch `lib.rs` (TASK-05 declares the module).

**Test to write first** (TDD):
```
- Fresh file-backed DB: open store, assert the table and sync_provider_one_active exist; opening twice is idempotent.
- Constraint table: insert kind='ftp' → rejected; verification='unknown' → rejected; active=2 → rejected; (verification='failed', active=1) → rejected; insert a second active=1 row → unique-index violation.
- CAS: approval with expected ('dropbox','unverified',0,None) → true, approved_at refreshed, verification='unverified', active=0; same call with a mismatched expected state → false and the row is byte-identical to before.
- CAS: verify-success with the matching expected state → ('verified',1); verify-failure → ('failed',0); disconnect → ('unverified',0); each with a mismatched expected state → false, no write.
- Contention: two sequential approvals built from the same stale snapshot → first true, second false; after all calls SELECT count(*) WHERE active=1 <= 1.
- Rollback: inject an error after the UPDATE inside a failing transition → the row is unchanged and the connection is reusable.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] DDL is additive only (no ALTER of existing tables), lives in its own file, and contains no secret column
- [ ] No CAS transition holds a guard across an `await`/network/credential call; the store exposes no credential API
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the two changed files only

---

### TASK-02 — `SecretStore` port with platform backends, encoding and fake

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-01, FR-02, FR-03, FR-04 (storage side), FR-05, NFR-01, NFR-02, NFR-05, EC-07, EC-08
**Files in scope**: `src-tauri/src/sync_secret.rs` (new, including its `#[cfg(test)]` module)
**Agent**: rust-engineer
**Tech context**: Rust port/trait with injected backend, `zeroize`-style discipline by convention, `spawn_blocking` bridge, `cfg(target_os = "linux")` / `cfg(any(target_os = "macos", target_os = "ios"))`, versioned credential envelope.

**Description**:
Define the `SecretStore` port with `store`/`load`/`delete` keyed by `ProviderKind`, returning a discriminated outcome that distinguishes `Absent`, `Stored`, `Deleted`, `Unavailable`, `Denied`, `BackendFailure` and `Malformed`. Payload is a versioned envelope (version byte + tagged payload for Dropbox refresh token and WebDAV Basic {username,password} / Bearer {token}); an unknown version, truncated or oversized payload maps to `Malformed` without panicking and without echoing bytes. Implement: Linux Secret Service (keyring crate, target-scoped in TASK-06), Apple Keychain behind Apple `cfg`, fail-closed `Unavailable` on every other target. No plaintext file, SQLite or environment fallback on any path. Blocking backend calls go through `spawn_blocking` with a wait bound; the port takes only its own handle (no provider-store parameter). Provide an in-memory fake for tests (`fake` feature-free, `#[cfg(test)]` plus a crate-visible test constructor). Implement `Debug`/serialization redaction so credential values never appear in output.

**Test to write first** (TDD):
```
- Round trip with the fake: store a Dropbox refresh token for kind=dropbox → load returns it; delete → Deleted and a later load returns Absent (not an error); a webdav entry is never visible to a dropbox load.
- Taxonomy: fake configured to return Absent/Unavailable/Denied/BackendFailure on store, load and delete → each call returns the distinct discriminant and is matched exhaustively (no string comparison).
- Envelope: unknown version byte, truncated bytes, and a 64 KiB payload → Malformed for each, no panic, no byte echo; the caller-level mapping to `reauthorization-required` is asserted in TASK-18.
- Backend selection: on this Linux target the injected Secret Service backend is selected; a target with no implementation returns Unavailable; the Apple implementation is compiled only under Apple cfg; a source scan of the module finds no fs/SQLite/env read-write call on any credential path.
- Blocking bridge: a fake backend that blocks 10 s does not block an unrelated synchronous path; assert the credential call takes only the secret handle (compile-time shape) so no provider-store guard can be held across it.
- Redaction: with SENTINEL-REFRESH / SENTINEL-PASSWORD / SENTINEL-BEARER stored, `format!("{:?}")` of the credential, the outcome and every returned error contains none of the sentinels.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] `Unavailable` is returned at command time, never at startup; no code path persists a credential outside the platform backend
- [ ] Every backend call is behind `spawn_blocking` with a bounded wait; no guard is held across it
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the changed file only

---

### TASK-03 — Host-independent PKCE, state, redirect and token-response core

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-15, FR-16, FR-18 (URL/parse half), FR-19 (core half), NFR-03, NFR-05, EC-11, EC-12
**Files in scope**: `src-tauri/src/sync_auth/mod.rs` (new module root if required for the submodule), `src-tauri/src/sync_auth/core.rs` (new), `src-tauri/src/sync_auth/core/tests` inline `#[cfg(test)]` only
**Agent**: rust-engineer
**Tech context**: Rust pure module — SHA-256 + base64url without a platform API, RFC 7636 Appendix B vector, injected RNG/clock, no Tauri, no sockets, no filesystem.

**Description**:
Implement the portable core: `pkce` (32 random bytes for verifier and state, unpadded base64url, S256 challenge), `authorization_url` (`https://www.dropbox.com/oauth2/authorize`, `client_id` = stored app key, `response_type=code`, `code_challenge_method=S256`, `token_access_type=offline`, the single redirect constant, **no** `client_secret`), `callback` parsing (exact path, `code`/`state`, at most one each, 8 KiB query bound, no body, no fragment, `error=access_denied` → `AuthorizationDenied`, unknown `error` → typed failure), single-use `consume(state)` where a wrong state returns none **without** consuming the pending flow, `redirect` constant (`http://127.0.0.1:53682/callback` on desktop), and `token_response` parsing (`access_token`, `refresh_token`, `expires_in`; missing access or refresh → `ReauthorizationRequired`; >64 KiB, non-JSON, non-HTTPS → bounded sanitized error). Nothing here may format, log or return a token. Dependencies come from TASK-06; take RNG and clock explicitly.

**Test to write first** (TDD):
```
- PKCE: the RFC 7636 Appendix B verifier/challenge pair reproduces exactly; state and verifier are 32 random bytes in unpadded base64url; two flows differ; challenge == base64url(SHA-256(verifier)).
- Authorization URL: contains client_id=<app key>, response_type=code, code_challenge_method=S256, token_access_type=offline, redirect_uri=<exact constant>; contains no client_secret parameter.
- Callback: exact path + code + state → accepted; wrong path, missing state, repeated state, repeated code, 8193-byte query, a request with a body, a request with a fragment → each rejected; error=access_denied → AuthorizationDenied; unknown error value → typed failure.
- State: first consume(state) → Some, second → None; a wrong state → None and the pending flow is still consumable with the right value.
- Redirect: the URL builder and the exchange use one constant and the two values are equal; desktop value is http://127.0.0.1:53682/callback; no desktop deep-link registration exists in this module.
- Token response: valid pair → parsed; missing refresh_token or access_token → ReauthorizationRequired; 65537-byte body, non-JSON body, http:// token URL, redirect response → bounded sanitized error; assert no branch's output/Debug contains the token text.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] Module imports no Tauri app, socket, browser or filesystem API (source-scan assertion), so it runs in `cargo test --lib` on Linux
- [ ] No `client_secret` path exists; no token value is formatted or logged
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the changed files only

---

### TASK-04 — Transport seam: remove the caller scope, add destination policy, caller-auth rejection, native builder and provider-scoped commands

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-06, FR-07, FR-08 (resolution half), FR-09, FR-10, FR-13 (Rust enum), FR-14 (native rejection), FR-25, NFR-01, NFR-06, EC-03, EC-04, EC-06
**Files in scope**: `src-tauri/src/sync_http.rs` (existing — include its `#[cfg(test)]` module)
**Agent**: tauri-expert
**Tech context**: Tauri 2 `#[tauri::command]` surface over an `reqwest` HTTPS-only, no-redirect, bounded client; preserve the existing allowlist and limits byte-for-byte while adding a native-only construction path.

**Description**:
Delete `sync_http_request`, `sync_binary_request` and the IPC-deserialized `Scope`. Keep `validate_for`'s URL/method/header/conditional allowlist, the accepted header set (`accept`, `content-type`, `if-match`, `if-none-match`, `dropbox-api-arg`), the client limits (HTTPS-only, no redirects, timeouts, body bounds) and the five existing validator tests byte-for-byte; the authorization value becomes a native parameter, never read from a caller header. Add a caller-authorization rejection that runs before any URL/method/header check for `authorization` in every casing. Add `validate_destination(kind, raw)` as the single policy used by both approval (TASK-18) and request resolution: Dropbox — leading `/` required, no trailing slash, no empty segment, no `.`/`..`, no backslash, no control characters, no `//`, ≤4096; WebDAV — HTTPS only, canonicalise host case, drop default port, collapse duplicate slashes, strip one trailing slash, reject userinfo/query/fragment/control/backslash/`..`/empty segment. Add a native-only request builder (separate constructor, not reachable from IPC) permitting PROPFIND `Depth: 0` on the approved folder, probe PUT/GET/DELETE only for `minima-probe-<32 lowercase hex>`, and Dropbox `delete_v2` only for the probe path, with a body bound. Add `sync_provider_request`/`sync_provider_binary` taking `{kind, session, destination, request}`, ordering their work as: reject caller authorization → validate session generation → read provider row under a short lock and require approved+verified+active+credential → exact destination comparison → validate request policy with no credential loaded → load credential on the blocking pool with no lock → re-check the session generation → synthesize exactly one `Authorization` (Basic/Bearer permitted by kind, marked sensitive) → send. Declare the closed `SyncErrorCode` enum and `SyncError` per spec §5.1 in this file (or its existing error module) with native-authored constant messages. No function in this task may hold a guard across `await`/`spawn_blocking`.

**Test to write first** (TDD):
```
- validate_destination (Dropbox): accepts "/", "/Books", "/a/b"; rejects missing leading slash, trailing slash, empty segment, "."/"..", backslash, control characters, "//", 4097 chars → InvalidDestination each.
- validate_destination (WebDAV): accepts "https://dav.example.test/books"; canonicalises "HTTPS://DAV.Example.Test:443//books/" to that same value; rejects http://, userinfo, query, fragment, control chars, backslash, "..", empty segment.
- Parity: a ~30-row hostile table runs through the approval entry point and the resolution entry point; each row either rejects with the identical InvalidDestination code or yields byte-identical canonical output.
- Caller authorization: authorization/Authorization/AUTHORIZATION (and a value with a trailing space) → CallerAuthorizationRejected before any URL, method or header check, and the value is absent from what reaches the sender.
- Caller allowlist unchanged: PROPFIND, DELETE, delete_v2, a token-endpoint URL and a non-probe object name are still rejected through the caller path; the accepted header set is exactly the five names; the five existing validator tests keep their current assertions.
- Native builder: PROPFIND with Depth 0 on the approved folder accepted; probe PUT/GET/DELETE accepted only for minima-probe-<32 lowercase hex>; uppercase/short probe name, another object, another method, oversized body → rejected.
- Policy before credential: an invalid URL/method/header/conditional returns InvalidRequest with 0 SecretStore loads; a valid request loads exactly once and synthesises exactly one header whose scheme matches the kind (Bearer for dropbox and webdav-bearer, Basic for webdav-basic) and is marked sensitive; a scheme the kind does not permit → InvalidCredential.
- Session: a request carrying generation 0 while the counter is 1 → StaleSession with 0 loads and 0 sends.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`, including the five pre-existing `sync_http` tests)
- [ ] `sync_http_request`, `sync_binary_request` and `Scope` no longer exist in the crate; the caller allowlist is unchanged
- [ ] No guard is held across `await`/`spawn_blocking`; policy validation completes before any credential load
- [ ] Every new error message is a native constant (no provider body, path, keyring id, token or password interpolated)
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the changed file only

---

### TASK-05 — `lib.rs`: handler swap, module declarations and native state

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-06, FR-07, FR-14, FR-05 (no secret in state responses), NFR-02, OQ-18
**Files in scope**: `src-tauri/src/lib.rs`
**Agent**: tauri-expert
**Tech context**: Tauri 2 `Builder`/`generate_handler!`/`manage` composition root with explicit dependency construction; no service locator.

**Description**:
Declare the new modules (`sync_provider`, `sync_secret`, `sync_auth`, `sync_verify` as they land) and remove `sync_http_request`/`sync_binary_request` from `generate_handler!` together with their imports. Register `sync_provider_request` and `sync_provider_binary`. Construct and `manage` the non-secret native state: the `SyncProviderStore` (own connection), the `SecretStore` handle, the monotonic session counter (in-memory, `u64`, JS-safe at the boundary) and the auth-flow registry handle. Construction must not fail when no credential backend exists: the secret handle is created in its `Unavailable` form and the failure surfaces at command time. Add `read_sync_settings`-family registrations only when their commands land (TASK-16, TASK-18) so this task stays confined to the request surface.

**Test to write first** (TDD):
```
- A crate-level test builds the same state bundle with an in-memory/fake secret store and asserts both provider-scoped request commands resolve a request carrying a stale (0) generation to StaleSession with zero provider I/O.
- A source-level assertion (unit or tooling) that the compiled handler list contains sync_provider_request and sync_provider_binary and does not contain sync_http_request or sync_binary_request.
- Startup with every credential backend unavailable still constructs the app state: the managed secret handle reports Unavailable and no command panics.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] The two caller-scoped commands are gone from the handler list and from imports in the same change
- [ ] No credential value, token or keyring identifier is stored in managed state that serializes into a response
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the changed file only

---

### TASK-06 — Target-scoped dependencies and both lockfiles

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-36, NFR-08, NFR-05, OQ-07, OQ-20
**Files in scope**: `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `package-lock.json` (only if an npm dependency is actually added)
**Agent**: tauri-expert
**Tech context**: Cargo target-scoped dependency sections (`cfg(target_os = …)`, `cfg(any(target_os = "android", target_os = "ios"))`, `dev-dependencies`), Tauri plugin versioning, lockfile reproducibility.

**Description**:
Add exactly the dependencies the tasks need, target-scoped so mobile/Apple/desktop builds do not pull each other's crates: Linux Secret Service backend, Apple Keychain backend under Apple `cfg`, a desktop browser opener (Tauri opener/shell plugin) under desktop `cfg`, mobile deep-link support under mobile `cfg` only, and `tiny_http` as a `dev-dependency` for provider fixtures (OQ-20). Do not add a DOM test harness (OQ-21). Update `Cargo.lock` in the same change. If no npm dependency is added, `package-lock.json` stays unchanged and that is asserted by running the locked install. Run `cargo fetch --locked` and `cargo test --lib --locked`; if fetch is blocked by this environment, record the exact blocker in the task report and claim no pass (OQ-14).

**Test to write first** (TDD):
```
- Add a Rust test that names a symbol from each new dependency behind the same cfg it is used under (e.g. the keyring entry type on Linux, the opener plugin builder on desktop); before the manifest change it fails to compile, after it compiles and passes.
- Add a tooling assertion (parsed in TASK-20 or as a `cargo metadata --locked` invocation) that `cargo metadata --locked` succeeds and that the new crates appear under their target-scoped sections only, not in the unconditional dependency table.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` succeeds, or the exact fetch/build blocker is recorded and no pass is claimed
- [ ] `Cargo.lock` is tracked and updated; `package-lock.json` is updated only if a package was added
- [ ] No dependency appears unconditionally when it is only valid on one target (mobile-only plugins stay under mobile `cfg`)

---

### TASK-07 — Adapt the four adapters and the coordinator to the provider session

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-06, FR-07 (caller side), FR-01 (no credential parameter), NFR-01, assessment I1/I5
**Files in scope**: `src/lib/sync/native-http.ts`, `src/lib/sync/native-coordinator.ts`, `src/lib/sync/dropbox.ts`, `src/lib/sync/webdav.ts`, `src/lib/sync/publication-providers.ts`, `src/lib/sync/native-http.test.ts`, `src/lib/sync/native-coordinator.test.ts` (new), `src/lib/sync/providers.test.ts`, `src/lib/sync/publication-providers.test.ts`
**Agent**: typescript-engineer
**Tech context**: TypeScript adapters over an injected `HttpTransport`/`BinaryTransport`; Svelte-free domain modules; Vitest in a Node environment.

**Description**:
Delete `SyncScope` and `SyncSession`. `native-http.ts` exports transports that take the non-secret `ProviderSession` (`{kind, session, destination}` from `provider-session.ts`) and the canonical destination hint, and invoke `sync_provider_request`/`sync_provider_binary`; delete the `isTauri()` branch (availability is the gate's job); keep the Base64 binary codec unchanged. `native-coordinator.ts` accepts a `ProviderSession`, passes `{kind, session, destination}` and header-free requests, and contains no `SyncSession`. `dropbox.ts`, `webdav.ts`, `publication-providers.ts` lose their credential constructor parameters and every `Authorization` construction while preserving path derivation, conditional headers and response parsing exactly.

**Test to write first** (TDD):
```
- Fake transport captures the outbound request: no `authorization` key in any casing; every adapter call produces the same URL/path set as before for the same input (journal and binary adapters derive identical paths).
- Constructor shapes: no adapter factory accepts a token, username, password or bearer value (type-level assertion plus a call-site check).
- native-http: both transports invoke sync_provider_request / sync_provider_binary with exactly {kind, session, destination, request}; the existing Base64 codec assertions stay unchanged; assert no isTauri() branch remains in the module.
- native-coordinator: composition with a ProviderSession issues header-free requests, exports no SyncSession, and calls invoke never (spy count 0).
- Grep-level: no remaining reference to sync_http_request, sync_binary_request or SyncScope anywhere under src/.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm test`, `npm test -- src/lib/sync`, `npm run check`)
- [ ] No adapter constructs or forwards an authorization value; no credential-shaped state exists in these modules
- [ ] The binary codec and path derivation are unchanged (existing assertions kept, not rewritten)

---

### TASK-08 — `provider-session.ts`: the single typed IPC gate and shared error union

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-13 (TS union), FR-29, FR-05, NFR-06, EC-02, EC-21, EC-27
**Files in scope**: `src/lib/sync/provider-session.ts` (new), `src/lib/sync/provider-session.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: TypeScript discriminated unions, Tauri `invoke`/`isTauri` boundary, Vitest with a mocked host; no Svelte, no DOM.

**Description**:
Author the single typed gate: `ProviderKind`, `Verification`, `WebdavCredential`, `ConnectInput`, `ReauthorizeInput`, `ProviderRecord`, `SyncSettingsSnapshot`, `ProviderSession`, `SyncErrorCode` (the 25 codes of spec §5.1), `SyncError`, `SettingsResult<T>` and the `SyncSettingsPort` shape. Outside Tauri every method returns `{status:'unavailable', reason:'browser-preview'}` and performs no `invoke`. Normalise every rejection: a string, `null`, an object without `message`, or an unknown `code` becomes `{status:'error', error:{code:'provider-request-failed', message:<generic>}}`; a native `{code, message}` passes through only with those two fields. No unknown field is surfaced, and no method carries a credential into a request command.

**Test to write first** (TDD):
```
- Outside Tauri (isTauri false, spy invoke): read/connect/reauthorize/cancel/disconnect each return {status:'unavailable', reason:'browser-preview'} and the spy records 0 calls.
- Normalisation table: throw 'boom' / throw null / throw {code:'made-up'} / throw {} → provider-request-failed with the generic message; a native {code:'contention', message:'…'} passes through unchanged; an extra field on the error object is dropped.
- Argument shape in a mocked Tauri host: each method invokes exactly read_sync_settings / connect_sync_provider / reauthorize_sync_provider / cancel_sync_connect / disconnect_sync_provider with the documented argument object; ProviderSession has exactly the keys kind|session|destination; no request-command argument contains a credential key or an authorization header.
- Union completeness: the exported SyncErrorCode union has one member per §5.1 code (25) and a compile-time exhaustive switch over it type-checks.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm test`, `npm run check`)
- [ ] The module imports no provider SDK, SQLite or Svelte symbol and holds no credential state
- [ ] Unknown codes fail closed; no message contains a provider body or a credential

---

### TASK-09 — e2e native mock recognises only the new command surface

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-06, assessment integration constraint "IPC break"
**Files in scope**: `e2e/catalog-conflict.spec.ts`
**Agent**: test-writer-fixer
**Tech context**: Playwright test injecting `__TAURI_INTERNALS__`/`invoke` into the page; a switch that throws on unknown commands.

**Description**:
Rewrite the native mock switch so it recognises only the current command names and keeps `default: throw new Error('Unexpected native command: ' + command)`. Add explicit assertions that the removed names are not handled — a call to `sync_http_request` or `sync_binary_request` inside the page surface must throw rather than silently succeed. Keep every existing catalog-conflict assertion intact; do not weaken or delete them. No production file is touched.

**Test to write first** (TDD):
```
- In the injected page context, invoking 'sync_http_request' or 'sync_binary_request' rejects with 'Unexpected native command'.
- Invoking each currently registered command name used by the scenario resolves as before; the four existing catalog-conflict assertions still pass on Chromium.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npx playwright test e2e/catalog-conflict.spec.ts`)
- [ ] The default branch still throws; no removed command name is handled anywhere in the mock

---

### TASK-10 — `docs/sync.md`: remove the caller-authorization statements with the seam

**Wave**: 1
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-37 (seam half), FR-06
**Files in scope**: `docs/sync.md`, `scripts/docs-policy.test.mjs`
**Agent**: tauri-expert
**Tech context**: Developer documentation of a Tauri IPC trust boundary; repo docs-policy tooling test.

**Description**:
In the same change as the seam, rewrite the statements that the caller supplies the folder and the authorization per request (`docs/sync.md` currently states the caller supplies provider folder and authorization, and that "OAuth PKCE and secure credential storage remain open", and that the transport command is registered for future orchestration with caller-supplied scope). Replace them with: native resolves provider kind, approved destination and credential; the WebView carries no credential and no scope; the old commands are gone. Keep the changelog voice and do not claim unexecuted platform results. Add a negative-phrase assertion to `scripts/docs-policy.test.mjs` so the stale claims cannot return.

**Test to write first** (TDD):
```
- Extend scripts/docs-policy.test.mjs: docs/sync.md must not contain 'caller supplies the provider folder', 'authorization per request', or a claim that PKCE/secure storage 'remain open'; the test fails against the current file.
- The same file must contain an explicit statement that provider kind, destination and credential are resolved natively.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm run test:tooling`)
- [ ] No statement claims a runtime, mobile or live-provider result
- [ ] The doc change lands in the same commit as the Wave-1 seam

---

### TASK-11 — Desktop authorization shell: loopback listener, flow registry, browser launch, cancel

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-17, FR-19 (shell half), FR-20 (adapter half), NFR-03, EC-09, EC-10, EC-11, EC-13
**Files in scope**: `src-tauri/src/sync_auth.rs` (new, desktop shell; may re-export `core`), `src-tauri/src/sync_auth/mod.rs` if required
**Agent**: tauri-expert
**Tech context**: Tauri 2 desktop shell — pre-bound `std::net::TcpListener` on `127.0.0.1:53682`, injected browser launcher (Tauri opener plugin), injected clock, single-pending-flow registry behind a short-lived lock, `cfg`-gated mobile adapter.

**Description**:
Implement the desktop shell around `sync_auth/core.rs`: bind the listener **before** opening the browser; on bind failure return `PortUnavailable` without launching the browser; on success launch the external system browser exactly once with the authorization URL, accept at most one connection, read at most one 8 KiB request line with a bounded timeout (300 s, injected clock), hand the line to the core callback parser, close the listener on every exit path, and drop the verifier. Provide a flow registry enforcing exactly one pending flow (`AuthorizationInProgress` for a second begin of either kind), a `cancel` that resolves the pending invocation as `Cancelled` and closes the listener, and `{cancelled:false}` with no I/O when nothing is pending. Guarantee exactly-once completion (a duplicate callback causes no second exchange). Add the `minima://oauth` callback adapter behind mobile `cfg` only, recorded as authored-not-compiled; register no desktop deep-link scheme or plugin.

**Test to write first** (TDD):
```
- Bind ordering: with an injected launcher, a deliberately occupied 127.0.0.1:53682 returns PortUnavailable and the launcher records 0 calls; with a free port the launcher is invoked exactly once and only after the listener is live.
- Single accept: offering two connections reads only the first request line, closes the second unparsed, and closes the listener when the flow resolves.
- Timeout and cancel: advancing the injected clock past 300 s without a callback → TimedOut with the listener closed and no verifier retained; an explicit cancel → Cancelled with the same teardown.
- Single pending flow: a second begin for the same kind and for the other kind each return AuthorizationInProgress while the first stays usable; cancel with no flow returns {cancelled:false} and performs 0 loopback/secret/provider operations.
- Exactly-once completion: delivering the same callback twice produces exactly one exchange (injected exchanger counts 1) and one resolution; after success, failure, cancel and timeout the exchanger retains no code_verifier.
- cfg: a source/compile assertion that the minima:// adapter exists only under mobile cfg and that no desktop deep-link registration is added.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] The browser opens only after a successful bind; the listener and verifier are released on every path
- [ ] No token or verifier value is logged, serialized or returned
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the changed files only

---

### TASK-12 — Conditional-semantics verification probe

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-04
**Spec refs**: FR-24, FR-21 (PROPFIND check), FR-26 (probe half), NFR-03, EC-16, OQ-19
**Files in scope**: `src-tauri/src/sync_verify.rs` (new, including its `#[cfg(test)]` module and `tiny_http`-based fixture test behind the dev-dependency)
**Agent**: rust-engineer
**Tech context**: Rust probe over the native-only request builder from `sync_http.rs`; injected RNG, clock and sender; strong ETag vs `W/` weak validator; 412/409 conditional semantics.

**Description**:
Implement the probe against an isolated object named `minima-probe-<32 lowercase hex>` inside the approved folder: create-only write (`If-None-Match: *`), GET readback, strong `ETag`/revision check (a weak `W/"…"`, a missing ETag or a missing revision fails), conditional update (`If-Match`), a stale write with the superseded token that must be answered 412/409 (a 200/204 answer is a failure), and DELETE with at most two attempts on every exit path including timeout and failure. Add the WebDAV folder check: authenticated PROPFIND with `Depth: 0`, only 207 accepted, 200/301/404/TLS/network mapped to `WebdavFolderUnusable`/`ProviderRequestFailed` for the caller in TASK-18. Provide the ordering and bounded reply (≤64 KiB) through the injected sender; no real socket is used in unit tests.

**Test to write first** (TDD):
```
- Probe name: generates minima-probe- followed by 32 lowercase hex from the injected RNG; uppercase, short and fixed names are rejected by the builder contract.
- Probe sequence against a recording sender: the ordered calls are PUT If-None-Match:* → GET → strong ETag/revision check → PUT If-Match → stale PUT → DELETE; exactly one object is referenced and it is under the approved folder.
- Validator strength: W/"…" weak ETag, missing ETag and missing revision each return VerificationFailed and never reach the conditional update.
- Stale acceptance: a stale PUT answered 200 or 204 → VerificationFailed, not success.
- Cleanup: an injected failure at each of the six phases still issues DELETE within two attempts; a cleanup failure is reported and never turns the outcome into success.
- Bounds: a 65537-byte reply and an injected timeout → typed bounded failure, not a hang.
- PROPFIND: Depth: 0 present; 207 accepted; 200/301/404 → WebdavFolderUnusable.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] The probe never widens the caller-facing allowlist and never creates anything but the isolated probe object
- [ ] Every failure path cleans up and no path records success on a weak validator or an accepted stale write
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the changed file only

---

### TASK-12B — Dropbox conditional-update and stale-revision phases in the native builder

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-04, TASK-12
**Spec refs**: FR-24, FR-09, FR-26, EC-16
**Files in scope**: `src-tauri/src/sync_http.rs` (native-only builder only; the caller validator and allowlist stay byte-for-byte), `src-tauri/src/sync_verify.rs`
**Agent**: rust-engineer
**Tech context**: Dropbox `files/upload` with `mode:{".tag":"update","update":<rev>}` and `autorename:false`; revision read from the download result header; crate-private operation enum.

**Description**:
TASK-12 proved create-only conflict, readback, revision strength and cleanup for Dropbox, but the native builder exposes no revision-update operation, so the conditional-update and stale-revision phases of FR-24 cannot run and a Dropbox provider could be marked `verified` without ever exercising them. Add a crate-private `DropboxProbeUpdate { rev }` native operation (not deserialisable, not reachable from IPC), permit it only for the isolated `minima-probe-<32 lowercase hex>` path, and teach `sync_verify` to run the full Dropbox sequence: create-only upload → download readback → strong revision check → conditional update with the read revision → stale update with the superseded revision, which must be answered by a conflict (409 or `path/conflict`), not success → `delete_v2`. A stale acceptance is a verification failure. Also expose the single authorization-value helper from the transport as `pub(crate)` and use it from `sync_verify`, removing the duplicated scheme mapping.

**Test to write first** (TDD):
```
- The caller allowlist still rejects a caller attempt to reach mode:update, delete_v2 and the probe path.
- The native builder accepts DropboxProbeUpdate only with a non-empty rev and only for minima-probe-<32 lowercase hex>; missing rev, another path, another mode → rejected.
- Recording sender: the ordered Dropbox calls are upload(add) → download → upload(update, rev) → upload(update, stale rev) → delete_v2, all on one probe path.
- A stale update answered 200 or 409-with-path/not_found-shaped body → VerificationFailed; 409 path/conflict → success of the phase.
- Cleanup still runs within two attempts when the update phase fails.
- The shared authorization helper produces byte-identical values to the transport's previous mapping for both Bearer and Basic.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] Caller-facing validation is unchanged; the new operation is crate-private and probe-path-only
- [ ] No path records `verified` when the stale revision is accepted
- [ ] `cargo fmt` run for the changed files only

---

### TASK-13 — Pure `settings.ts`: setup-input validation and sanitized message map

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-08
**Spec refs**: FR-30, FR-22 (client-side half), FR-09 (parity half), FR-05, NFR-07, EC-21
**Files in scope**: `src/lib/sync/settings.ts` (new), `src/lib/sync/settings.test.ts` (new)
**Agent**: typescript-engineer
**Tech context**: Pure TypeScript module — no Svelte, no Tauri, no SQLite, no provider SDK; Vitest in Node.

**Description**:
Implement destination and credential validation for the panel and the code→message map. Destination validation must accept a canonical HTTPS folder and reject `http://`, userinfo, query, fragment, whitespace/control characters, backslash, `..`, an empty value and >4096 characters, trimming a single trailing slash to the same canonical form the native policy produces. Credential validation: Basic requires a non-empty username and a password up to 8192 characters; Bearer requires a non-empty token up to 8192; control characters and surrounding whitespace are rejected; the message never echoes the entered value. Map every code in the shared union to one distinct sanitized, actionable sentence and an unknown code to a generic fallback.

**Test to write first** (TDD):
```
- Destination table: 'https://dav.example.test/books' and 'https://dav.example.test/books/' → the same accepted canonical value; 'http://…', 'https://user:pw@host/p', '…?a=1', '…#frag', '…/a b', '…\\p', 'https://h/../x', '', 4097 chars → each rejected with a specific reason code and a message that does not echo the input.
- Credential table: basic {username:'', password:'x'} rejected; basic {username:'u', password:'x'.repeat(8193)} rejected; bearer {token:''} rejected; bearer with a newline or surrounding spaces rejected; a valid basic and a valid bearer accepted; no returned message contains the password or token string.
- Code map: every code in SyncErrorCode maps to exactly one sentence, all sentences are distinct, and the unknown 'made-up' code maps to the generic fallback; no message contains '{', '}', 'http://', 'https://x.y/z', 'at ' stack text or provider-supplied text.
- Purity: the module's imports contain no svelte, @tauri-apps, SQLite or provider module.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm test`, `npm run check`)
- [ ] Zero Svelte/Tauri/SQLite/provider imports; no message echoes user input
- [ ] Validation and the native policy cannot disagree on a canonical value (parity table kept in the test)

---

### TASK-14 — Mobile platform wiring: iOS plist, Android intent-filter fragment, idempotent merge

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-34, FR-20 (wiring half), NFR-05, EC-23, OQ-06
**Files in scope**: `src-tauri/Info.ios.plist` (new), `src-tauri/mobile/android-intent-filter.xml` (new), `scripts/native/android.sh`, `scripts/native/android.test.mjs`
**Agent**: tauri-expert
**Tech context**: iOS `CFBundleURLTypes` in `Info.plist`, Android `intent-filter` with VIEW/BROWSABLE/DEFAULT for a custom scheme, shell-based idempotent manifest fragment merge; authored but not compiled in this container.

**Description**:
Author `Info.ios.plist` with exactly one `CFBundleURLTypes` entry declaring the `minima` scheme, and a reviewed Android manifest fragment (`src-tauri/mobile/android-intent-filter.xml`) declaring a single VIEW/BROWSABLE intent-filter for `minima`. Extend `scripts/native/android.sh` to merge that fragment into a generated project idempotently (running twice yields one fragment, never a duplicate) after `android init`. Do not commit any generated project and do not claim a build: record the wiring as authored-not-compiled. Keep the desktop `tauri.conf.json` free of any deep-link scheme.

**Test to write first** (TDD):
```
- Info.ios.plist parses as a plist and contains exactly one CFBundleURLTypes entry whose CFBundleURLSchemes has exactly one value, 'minima'; the file contains no client secret field.
- src-tauri/mobile/android-intent-filter.xml parses as XML and declares exactly one intent-filter whose data scheme attribute is 'minima' with VIEW + BROWSABLE + DEFAULT actions/categories; exactly one 'minima' occurrence.
- scripts/native/android.test.mjs: applying the merge to a fixture manifest twice produces exactly one merged fragment (count assertion), and a manifest that already contains the fragment is not modified.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm run test:tooling`)
- [ ] Exactly one `minima` scheme per platform file; the merge is idempotent
- [ ] No generated project, no mobile build claim, no desktop deep-link registration; the task report states the wiring is authored-not-compiled

---

### TASK-15 — Flatpak: exactly three new grants with positive and retained negative validation

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-32, NFR-02 (desktop credential reachability), EC-22, OQ-05
**Files in scope**: `packaging/flatpak/com.paolosantucci.minima.yml`, `scripts/native/flatpak.sh`, `scripts/native/flatpak.test.mjs`
**Agent**: infra-ops
**Tech context**: Flatpak `finish-args` sandbox policy and the repo's shell validator + `node --test` suite; least-privilege grant review.

**Description**:
Add exactly three finish-args to the existing four (`--share=ipc`, `--socket=wayland`, `--socket=fallback-x11`, `--device=dri`): `--share=network`, `--socket=session-bus`, `--talk-name=org.freedesktop.secrets`. Update `scripts/native/flatpak.sh` so those three are the only newly permitted grants and every other rejection stays: system bus, host filesystem, `--device=all`/`--device=input`, `--usb`, `--own-name`, allow/persist, and `--talk-name` for any name other than `org.freedesktop.secrets`. Add one positive test per new grant and keep every existing negative test. Record that no Flatpak host exists here, so the sandbox is validated by policy test only.

**Test to write first** (TDD):
```
- Positive: a manifest with --share=network / --socket=session-bus / --talk-name=org.freedesktop.secrets is accepted by the validator (one test per grant), and the shipped manifest passes the full validation.
- Retained negatives: --socket=system-bus, --filesystem=host, --device=all, --usb, --own-name=x, --talk-name=org.freedesktop.portal.Desktop → each still fails with the existing message.
- Drift: removing one of the three grants from the manifest makes validation fail naming the exact missing grant; adding a fourth forbidden grant fails naming the exact forbidden grant.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm run test:tooling`, `bash -n scripts/native/flatpak.sh`, `shellcheck scripts/native/flatpak.sh` where available)
- [ ] Exactly three new grants; the existing four are unchanged; no other grant becomes permitted
- [ ] The report states the Flatpak runtime was not executed (no host available)

---

### TASK-16 — `read_sync_settings`: availability and provider snapshot

**Wave**: 2
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-01, TASK-02
**Spec refs**: FR-03, FR-11 (read side), FR-13, FR-27 (snapshot input), EC-01, EC-07, EC-24
**Files in scope**: `src-tauri/src/sync_provider.rs` (read command only, added to the store module), `src-tauri/src/lib.rs` (handler registration for this command only)
**Agent**: tauri-expert
**Tech context**: Tauri command reading a short-lived store lock then probing credential availability outside it; no credential load.

**Description**:
Add `read_sync_settings` returning `SyncSettingsSnapshot` (`{secureStorage:'available'|'unavailable', provider: null | {kind, destination, approvedAt, verification, active, credentialPresent, appKey}}`) with no credential value and no keyring identifier. Read the row under a short store lock, release it, then resolve storage availability outside the lock; never load a credential to answer this command. Register it in `generate_handler!`. A missing backend must not fail the command or app startup.

**Test to write first** (TDD):
```
- Fresh database: returns {secureStorage:'available', provider:null}; the fake SecretStore records 0 loads; 0 provider requests.
- No credential backend: returns secureStorage:'unavailable' with status ok; startup and every non-credential command still succeed.
- SQLite locked beyond busy_timeout: returns {code:'storage-error', message} with no partial state and no credential access.
- Populated row: returns kind, destination, approved_at, verification, active, credentialPresent and app_key presence only — assert the serialized JSON contains no token/password substring.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] No credential load and no provider I/O occurs while answering this command; no guard is held across the availability probe
- [ ] The response carries no secret and no keyring identifier
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the changed files only

---

### TASK-17 — Bounded token exchange, 401/403 mapping and in-memory access-token cache

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-11, TASK-03
**Spec refs**: FR-18, FR-04 (access token in memory only), FR-15 (exchange half), NFR-03, EC-12, EC-20
**Files in scope**: `src-tauri/src/sync_auth.rs` (exchange client and cache added to the existing shell)
**Agent**: tauri-expert
**Tech context**: Dedicated bounded HTTPS client (no redirects, 64 KiB reply bound, no client secret), injected clock for expiry, in-memory token cache that is never serialized.

**Description**:
Add the token-exchange client: one POST to the fixed token endpoint with `code`, `code_verifier` and the fixed redirect URI, no client secret, HTTPS only, no redirects, ≤64 KiB reply, 10 s connect / 60 s total timeouts. Map 401/403 to `ReauthorizationRequired`; map redirect responses, non-HTTPS URLs, oversized replies and transport failures to bounded sanitized errors; never log or return a token. Add the in-memory Dropbox access-token cache with expiry: a valid cached token is reused; an absent or expired token is refreshed from the stored refresh token; a 400/401 on refresh returns `ReauthorizationRequired`; the cache is never persisted or serialized and the process holds no access token after a failed refresh.

**Test to write first** (TDD):
```
- Exchange request shape: exactly one POST to the token endpoint carrying code, code_verifier and the exact redirect URI, and no client_secret parameter (fixture sender captures it).
- Mapping: 401 and 403 → ReauthorizationRequired; 30x redirect, http:// token URL, 65537-byte reply, transport error → bounded sanitized error; no token text in the error or in Debug output.
- Cache reuse: two consecutive resolutions within expiry perform one exchange; after the injected clock passes expiry a second exchange happens.
- Cache refresh: a missing/expired cached token with a stored refresh token refreshes once; 400/401 on refresh → ReauthorizationRequired and the cache stays empty.
- No persistence: a source scan finds no file/SQLite/serde path for the access token; the cache is not part of any serializable struct.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] The exchange client is separate from the caller transport and sends no client secret
- [ ] The access token never leaves native memory (no IPC field, log line or serialized structure)
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the changed file only

---

### TASK-18 — Provider lifecycle commands: connect, reauthorize, cancel, disconnect, session generation, request gating

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-01, TASK-02, TASK-11, TASK-12
**Spec refs**: FR-08 (resolution half), FR-10, FR-12, FR-14, FR-21, FR-22, FR-23, FR-26, NFR-02, NFR-04, EC-05, EC-06, EC-09, EC-13, EC-14, EC-15, EC-17, EC-18, EC-26
**Files in scope**: `src-tauri/src/sync_provider.rs` (lifecycle commands and their tests), `src-tauri/src/lib.rs` (handler registration for the five commands and auth-flow state)
**Agent**: rust-engineer
**Tech context**: Composition module: CAS transitions, PKCE flow orchestration, verification gate, session generation; strict rule that no store guard is held across credential, loopback or network work.

**Description**:
Implement `connect_sync_provider`, `reauthorize_sync_provider`, `cancel_sync_connect`, `disconnect_sync_provider` and the provider-request state gate, composing store (TASK-01), secret store (TASK-02), auth shell/exchange (TASK-11/TASK-17) and probe (TASK-12) through explicit construction. Dropbox: validate the destination and app key, CAS approval to `unverified,0`, run PKCE in the external browser, exchange once, run the probe with the access token, commit the refresh token to the secret store **after** verification, CAS to `verified,1`, return a `ProviderSession` with the canonical destination and the new generation. WebDAV: authenticated PROPFIND `Depth: 0` (207 only), then approval CAS, then store the transient credential, then probe; 401/403 → `reauthorization-required`; any other non-207 → `webdav-folder-unusable`; transport error → `provider-request-failed`; nothing persisted on failure. Reauthorize is all-or-nothing (previous credential and row state survive failure or cancel; a credential-write failure is compensated by CAS back and returns `secure-storage-error`). Cancel resolves the pending invocation as `cancelled`. Disconnect cancels any pending flow, CASes to `unverified,0`, deletes the credential (absent = success), increments the generation, and leaves library/reading/note row counts unchanged. Verification failure persists `failed,0` in one transaction and later requests return `verification-failed`. Increment the generation on activation and on disconnect; reject stale or fabricated generations before credential resolution and re-check after credential load.

**Test to write first** (TDD):
```
- connect (WebDAV, 207 fixture): PROPFIND Depth 0 sent; row written unverified/0 then verified/1 by CAS; exactly one webdav credential stored; response is a ProviderSession with the canonical destination.
- connect (WebDAV 401/403): reauthorization-required, no row, no credential. connect (WebDAV 404/200/301/TLS failure/network error): webdav-folder-unusable or provider-request-failed, no row, no credential.
- connect (verification fails after approval): row persisted failed/0 in one transaction, probe DELETE still attempted, later journal request → verification-failed with 0 provider I/O.
- connect (Dropbox full flow): fixture token endpoint returns a pair, injected launcher performs the loopback callback, exactly one exchange, refresh token only in the fake SecretStore, access token only in memory, the response contains no token.
- connect (duplicate callback / replayed state): one exchange, one resolution, duplicate rejected. connect (error=access_denied, wrong state): authorization-denied, nothing stored, verifier dropped.
- connect (port occupied): port-unavailable, launcher 0 calls, token endpoint 0 requests. connect while a flow is pending: authorization-in-progress and the first flow still completes.
- connect (token 401/403): reauthorization-required, nothing stored. connect (reply >64 KiB / redirect / non-HTTPS): bounded sanitized error, nothing stored, verifier dropped.
- reauthorize (success): credential replaced, verified/1, generation N+1, a request with N returns stale-session with 0 provider I/O. reauthorize (failure or cancel): previous credential and row state usable, generation unchanged. reauthorize (credential write fails): compensation CAS restores the previous verification/active values, secure-storage-error.
- cancel (pending): cancelled, listener closed, nothing stored. cancel (none): {cancelled:false}, 0 I/O.
- disconnect (pending flow): flow cancelled first, then revoke and delete. disconnect (connected): snapshot unverified/0, credential deleted (absent = success), library/reading/note counts unchanged. disconnect (keyring delete fails): revocation committed first, secure-storage-error returned, orphan inert.
- Request gating: after disconnect the pre-disconnect generation returns stale-session with 0 sends and 0 loads. Approved+verified+active+matching destination → exactly one request and exactly one synthesized Authorization header, documented response shape returned.
- Request gating: caller authorization header in any casing → caller-authorization-rejected with 0 sends and 0 loads. unapproved / unverified / failed / inactive / credential-absent → each own code, 0 sends, no credential in the error. Destination hint differing by trailing slash, case, extra segment or hostile value → destination-mismatch with 0 sends and 0 loads.
- Concurrency: two concurrent approvals → one success and one contention, never two active rows; activating B while A is active → contention until A is disconnected (EC-15/EC-26).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] No store guard is held across `await`, `spawn_blocking`, loopback or network work; at most one lock is held at a time and it is re-checked before injection
- [ ] Every failure path leaves no partial state and no credential committed; no path records `verified` on probe failure
- [ ] Every response and error is `{code, message}` with native constant text; no token, password, authorization value or keyring identifier appears
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` run for the changed files only

---

### TASK-18B — Resolve the Dropbox access token in the request gate

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: no
**Depends on**: TASK-17, TASK-18
**Spec refs**: FR-04, FR-06, FR-08, EC-20
**Files in scope**: `src-tauri/src/sync_http.rs` (credential resolution in the request gate only; the caller validator/allowlist stay byte-for-byte), `src-tauri/src/lib.rs` (construction and wiring)
**Agent**: rust-engineer
**Tech context**: Async token resolution between credential load and header injection; in-memory cache with injected clock; no guard across `await`.

**Description**:
TASK-18 showed that `SyncRequestState::prepare` injects the loaded Dropbox credential — the stored refresh token — as the `Bearer` value. Dropbox requires a short-lived access token, so Dropbox journal and publication requests would authenticate with the wrong credential and the TASK-17 cache has no consumer. Wire the cache into the request gate: after the policy check and the credential load (refresh token), resolve the access token through `AccessTokenCache::access_token(sender, app_key, refresh_token)`, map `ExchangeError::ReauthorizationRequired` to `reauthorization-required` and every other variant to `provider-request-failed`, inject exactly one `Bearer <access_token>`, and re-check the session generation after the resolution as well as after the load. WebDAV keeps using its stored Basic/Bearer credential unchanged. The refresh token itself must never be used as a bearer value.

**Test to write first** (TDD):
```
- A Dropbox journal request with a fake token sender: the injected Authorization equals Bearer <access token from the fixture exchange>, never the stored refresh token.
- Two consecutive requests within expiry perform one exchange (cache reuse); after the injected clock passes expiry a second exchange occurs.
- A refresh answered 400/401 → reauthorization-required with zero provider sends; a transport failure → provider-request-failed with zero sends.
- A generation change while the token resolves → stale-session with zero sends and zero header injection.
- A WebDAV basic and a WebDAV bearer request still inject their stored credential byte-identically (no exchange occurs).
- The stored refresh token string appears in no Authorization value, error or Debug output.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`cargo test --manifest-path src-tauri/Cargo.toml --lib`)
- [ ] The caller validator, allowlist and the five original validator tests are unchanged
- [ ] No guard is held across the token resolution; the generation is re-checked after it
- [ ] No refresh token is ever injected as a bearer value

---

### TASK-19 — `SyncSettings` panel, always-rendered library entry and Playwright acceptance spec

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-08, TASK-13
**Spec refs**: FR-27, FR-28, FR-29 (UI import half), FR-31, NFR-09, NFR-10, EC-02, EC-25
**Files in scope**: `src/SyncSettings.svelte` (new), `src/App.svelte`, `src/style.css`, `e2e/sync-settings.spec.ts` (new)
**Agent**: ui-designer
**Tech context**: Svelte 5 component following the existing `RemoteCatalog.svelte` panel pattern; no DOM test harness exists (OQ-21), so the acceptance tests are Playwright Chromium/WebKit.

**Description**:
Build the transient library-level panel: provider choice (Dropbox/WebDAV), Dropbox app-key entry, WebDAV folder entry with Basic/Bearer selection, connect / reauthorize / cancel / disconnect, sanitized status, and no status machine, orchestration or switch control (M3). It imports only `provider-session.ts` and `settings.ts`; it holds no credential value after submit and never invokes a request command. Render the synchronization entry unconditionally in the library; in a non-native preview disclose that synchronization requires the native application, show no credential fields and perform no `invoke`. Accessibility: password inputs with autocomplete off, programmatic labels, focus moved into the panel on open and returned to the trigger on close, panel-scoped `role="status"` for progress and a panel-scoped alert region for errors, Escape closes, no focus trap. Add one shared base rule for `input`/`select` in `src/style.css` covering both themes, without redesign. Author `e2e/sync-settings.spec.ts` with the preview disclosure, invalid input, sanitized rejection, connect/cancel, disconnect and storage-hygiene cases.

**Test to write first** (TDD):
```
- Preview (no __TAURI_INTERNALS__, Chromium and WebKit): the synchronization entry is visible; opening it shows the native-only disclosure; no credential field exists in the DOM; no invoke is attempted.
- Invalid input: 'http://host/folder' and a folder with a query are rejected client-side with a sanitized message and no invoke.
- Sanitized rejection: with a mock returning {code:'secure-storage-unavailable'} the panel renders the mapped sentence and the DOM/localStorage/sessionStorage contain no token, password or authorization substring.
- Connect/cancel: connect shows a busy status via role=status; cancel resolves the pending state; Escape closes the panel and focus returns to the trigger.
- Disconnect: disconnect returns the snapshot state and leaves the library list unchanged.
- Accessibility: every field has a programmatic label; password inputs have autocomplete off; tabbing does not leave the document (no trap).
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm run check`, `npm test`, `npx playwright test`)
- [ ] The panel imports only `provider-session.ts` and `settings.ts`; no other UI module reaches a sync command; no credential state is retained after submit
- [ ] No request command is invoked from the UI; no status machine, orchestration control or provider switch is added
- [ ] UI compliance — **canon absent** (`docs/canon/ui-design-bible.md` does not exist; spec OQ-02/OQ-22): this criterion is advisory until `/ui-canon-bootstrap`; the change traces to the existing `RemoteCatalog.svelte` panel shape and `src/style.css` base rule in both themes, and any uncovered state is flagged with a `<!-- CANON GAP: ... -->` comment in the component or the task report

---

### TASK-20 — Tauri capability file and native configuration consistency tooling

**Wave**: 3
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-05, TASK-14
**Spec refs**: FR-33, FR-35, EC-23, S10
**Files in scope**: `src-tauri/capabilities/default.json` (new), `scripts/native-config.test.mjs` (new)
**Agent**: tauri-expert
**Tech context**: Tauri 2 capability/ACL JSON (`core:default`, window scoping) and a `node --test` parser over `tauri.conf.json`, plist XML, Android XML, `Cargo.toml` and the Rust handler list.

**Description**:
Add `src-tauri/capabilities/default.json` granting `core:default` scoped to the `main` window, and add no app-level `permissions/` manifest (which would flip `has_app_acl`). Author `scripts/native-config.test.mjs` (picked up by the existing `npm run test:tooling` glob) to parse: `src-tauri/tauri.conf.json`, `src-tauri/Info.ios.plist`, `src-tauri/mobile/android-intent-filter.xml`, `src-tauri/Cargo.toml`, `src-tauri/capabilities/default.json` and the generated handler list, asserting one `minima` scheme occurrence per platform, no `client secret` field anywhere, no JS-exposed secret-bearing command in the handler list, `core:default` scoped to `main`, absence of app-level `permissions/`, no desktop deep-link plugin in the config, and `bundle.active` remaining false.

**Test to write first** (TDD):
```
- The tooling test fails against the current tree because capabilities/default.json is absent.
- Assertions once present: exactly one minima occurrence in Info.ios.plist and exactly one in the Android fragment; capabilities/default.json has core:default and a main-window scope only; no src-tauri/permissions directory exists; tauri.conf.json has bundle.active === false and no deep-link/opener plugin entry; the generated handler list contains no command name matching /secret|token|credential|password|authorization/; Cargo.toml has no unconditional mobile-only dependency.
- Drift: temporarily duplicating the scheme in the fixture input or setting bundle.active true makes the corresponding assertion fail naming the inconsistency.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm run test:tooling`)
- [ ] `capabilities/default.json` scopes `core:default` to the `main` window only; no app-level `permissions/` is created
- [ ] The tooling test names the exact inconsistency it detects and covers every invariant listed in FR-35
- [ ] No configuration file gains a secret-bearing command, a desktop deep-link scheme or `bundle.active: true`

---

### TASK-21 — Documentation: native-owned provider session, PKCE/WebDAV setup, verification gate, validation levels

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-10, TASK-17, TASK-18, TASK-19, TASK-20
**Spec refs**: FR-37, NFR-05, NFR-10, OQ-14, OQ-22
**Files in scope**: `docs/sync.md`, `docs/sync-probes.md`, `docs/architecture.md`, `docs/development.md`
**Agent**: tauri-expert
**Tech context**: Developer documentation for a Tauri IPC trust boundary and its platform validation levels; claims must match executed checks only.

**Description**:
Describe the landed trust boundary in all four documents, in the same commit as the work they describe: native-owned provider configuration (additive `sync_provider`, CAS transitions, one-active index), the `SecretStore` port and its three branches (Linux Secret Service, Apple Keychain behind cfg, fail-closed `Unavailable` on other targets, no plaintext fallback), Dropbox PKCE in the external browser with the fixed loopback redirect and single-use state, WebDAV HTTPS consent (207-only PROPFIND, Basic/Bearer, transient credential written straight to secure storage), the conditional-semantics verification gate and its disable-on-failure behaviour, the sanitized `{code, message}` taxonomy and the session generation. Remove any remaining statement that PKCE, secure credential storage or provider authorization is unimplemented, and record the validation levels honestly: landed component and source review only; session-bus/Secret Service, mobile compilation, Flatpak sandbox and live provider checks pending; `cargo fmt --check` is repo-wide red and only changed files are formatted; the UI canon remains absent and canon assertions deferred.

**Test to write first** (TDD):
```
- Extend the docs-policy assertions (from TASK-10) so that: docs/sync.md, docs/sync-probes.md, docs/architecture.md and docs/development.md contain no 'OAuth PKCE … remain open' / 'credential storage remain open' / 'unimplemented-PKCE' phrasing; docs/architecture.md names the SecretStore port and the provider table; docs/development.md lists the verification commands actually run and marks the session-bus, mobile and Flatpak checks as pending; no document claims an installed, compiled-mobile or live-provider result.
- The assertions fail against the pre-task tree and pass after the edits.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm run test:tooling`, `npm run check:evidence`)
- [ ] No stale caller-auth, unimplemented-PKCE or caller-scope statement remains in the four documents
- [ ] Every platform or runtime claim is limited to what was executed here; pending checks are marked pending

---

### TASK-22 — Evidence register rows for this milestone

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-18
**Spec refs**: FR-38, NFR-05, OQ-04, OQ-14
**Files in scope**: `docs/evidence/register.json`, `docs/evidence/README.md`
**Agent**: infra-ops
**Tech context**: Repo evidence register validated by `scripts/check-evidence.mjs`; commit-bound rows with an explicit tier and `provider: n/a`.

**Description**:
Record this milestone only as `landed-component` or `source-review` rows bound to the implementation commit, each with `provider: n/a`. Cover: the removed caller-scoped transport and the provider-scoped commands, the `sync_provider` table and CAS transitions, the `SecretStore` port and its three branches, the PKCE core and desktop loopback shell, the WebDAV consent check, the verification gate, the settings surface, the three Flatpak grants, the capability/plist/manifest wiring and the configuration tooling test. Do not record any installed-runtime, mobile-compile, Flatpak-sandbox or live-provider check; note them as pending with the environment reason. Keep the register's existing schema and tier vocabulary unchanged.

**Test to write first** (TDD):
```
- npm run check:evidence fails while the new rows are missing or carry an unsupported tier.
- After the update it passes; assert every new row has provider: 'n/a' and a tier in {landed-component, source-review}; assert no row mentions a mobile build, an installed run, a live provider or a Flatpak sandbox result.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] No regressions in existing tests (`npm run check:evidence`, `npm run test:tooling`)
- [ ] Every new row is `landed-component` or `source-review` with `provider: n/a`
- [ ] No row claims a check that was not executed; pending items state the environment blocker

---

### TASK-23 — Flatpak README follows the amended sandbox

**Wave**: 4
**Status**: archived
**Archived-date**: 2026-12-12
**Parallel**: yes
**Depends on**: TASK-15
**Spec refs**: FR-33, FR-37, EC-22
**Files in scope**: `packaging/flatpak/README.md`, `scripts/native/flatpak.test.mjs` (the assertion that currently matches the stale "no network" wording)
**Agent**: infra-ops
**Tech context**: Flatpak packaging documentation plus the policy test that greps it.

**Description**:
TASK-15 added `--share=network`, `--socket=session-bus` and `--talk-name=org.freedesktop.secrets`, but `packaging/flatpak/README.md` still states that the sandbox grants only display/GPU access and that there is no network permission, and the policy test asserts that false sentence. Update the Sandbox section to the seven granted arguments, explain the loopback OAuth and Secret Service rationale, keep the retained denials explicit, and re-point the README assertion at the new text. Do not weaken the negative assertions.

**Test to write first** (TDD):
```
- The policy test asserts the README lists all seven finish-args and no longer contains '/no network/i'.
- It still fails if a forbidden grant is described as permitted.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation starts
- [ ] Implementation makes the test pass
- [ ] `npm run test:tooling` passes with no regressions
- [ ] README claims match the manifest exactly; no sandbox runtime result is claimed

---

## 5. Conformance Rules

<!-- Rules the orchestrator enforces after each wave. -->

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's "Files in scope" list.
7. **Wave 1 is one atomic landing.** The removal of `sync_http_request`/`sync_binary_request` from `generate_handler!`, the deletion of `Scope`/`SyncScope`/`SyncSession`, the adapted TS adapters, their rewritten tests, the e2e `__TAURI_INTERNALS__` mock change and every dependency/lockfile change must be committed together. Wave 1 must not be committed piecemeal, cherry-picked or merged in separate PRs: a partially landed IPC rename is a credential bypass. Wave-1 verification (`npm run check`, `npm test`, `cargo test --lib --locked`) runs once, after all Wave-1 tasks are `[x]`.
8. **Lockfile rule.** Any dependency added in any wave updates `src-tauri/Cargo.lock` (and `package-lock.json` if an npm package is added) in the same commit as the manifest change. Unlocked resolution is a failure.
9. **Truthfulness of verification.** Only these commands are available here: `npm run check`, `npm test`, `npm test -- src/lib/sync`, `npm run build`, `npm run test:tooling`, `npm run check:evidence`, `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`, `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` (pre-existing repo-wide failures exist — format changed files only), `npx playwright test`. There is no session D-Bus, no Secret Service daemon, no Android/iOS toolchain and no Flatpak host: those runtime checks are recorded as pending, never claimed. `cargo fmt --check` is run only on changed files; the pre-existing repo-wide failure is not "fixed" here.
10. **Trust-boundary invariants (all waves).** No guard is held across `.await`, `spawn_blocking`, loopback or network work. Credential backend and loopback work runs on the blocking pool with a bound. No credential, token, password, authorization value or keyring identifier appears in an IPC response, error, log, DOM node or browser storage entry. A caller-supplied `Authorization` is rejected before any credential work. Policy validation completes before any credential load.
11. **No widening.** The caller-facing `sync_http` allowlist, accepted header set and client limits stay byte-for-byte unchanged; PROPFIND, DELETE, `delete_v2`, probe objects and token exchange are reachable only through the native-only builder.
12. **No scope expansion.** The application-owned sync session, capture drain, status state machine, last-success reporting, switch UX (M3), frame-level capability isolation (M5), DRM, additional providers, a desktop deep-link scheme, a DOM test harness and repo-wide clippy/rustfmt clean-up are out of scope; a task that needs them stops and escalates.
13. **UI canon.** `docs/canon/ui-design-bible.md` is absent, so the canon-compliance criterion in TASK-19 is advisory; it must not be replaced with invented token or component identifiers, and the deferral is recorded in the task report.

---

## 6. Plan Changes

<!-- Append-only log. One line per change, structured format.
     If this SP derives from a LP, deviations that affect downstream
     milestones must be flagged with [LP-IMPACT] for propagation. -->

<!-- - YYYY-MM-DD | TASK-XX | added/removed/changed | reason | [LP-IMPACT] if applicable -->

- 2026-12-12 | TASK-14 | changed | The deployed roster's `mobile-security-engineer` is read-only (edit denied), so the task could never write its files. Reassigned to `tauri-expert`, which owns Tauri mobile configuration (`Info.ios.plist`, manifest, plugin wiring).
- 2026-12-12 | TASK-04/05/07/09 | changed | Wave 1 is one atomic commit but three ordered batches (1A foundations → 1B native seam → 1C consumers), because `lib.rs` cannot compile before the module files it declares exist, and the adapters import `provider-session.ts`. Dependencies added accordingly; no task moved between waves.
- 2026-12-12 | TASK-02/03 | changed | Each foundation module may append its own single `mod <name>;` line to `lib.rs` so its tests run in-repo; TASK-05 still owns final module declarations, state and handler wiring. TASK-02 and TASK-03 therefore run sequentially to avoid racing on `lib.rs`.
- 2026-12-12 | TASK-01 | changed | CAS expectations are the full prior provider row (`None` = absent) rather than a loose tuple, because a legal Dropbox row requires the app key and full-row comparison is the only stale-safe predicate. The plan's tuple is read as the post-approval state.
- 2026-12-12 | TASK-06 | changed | Dependency plumbing carries no source-level TDD test of its own; the per-crate target-scope assertion is folded into TASK-20's `scripts/native-config.test.mjs`, and the Linux build of `secret-service`/`tauri-plugin-opener` is the current proof. Apple/iOS/Android crate compilation remains unverified here and is recorded as pending.
- 2026-12-12 | TASK-02 | changed | `sync_secret.rs` defines a local `ProviderKey` because `sync_provider` is not yet declared; TASK-05/TASK-18 map the provider store's kind onto it at the composition root. A live Secret Service round trip stays pending (no session bus here); the typed-unavailable and error-classification paths are executed.
- 2026-12-12 | TASK-04 | changed | `sync_provider::ProviderKind` is reused with its serde impls housed in `sync_http.rs`; WebDAV duplicate slashes are collapsed only in the leading run and empty interior segments are rejected; Dropbox additionally rejects `?`, `#` and whitespace. The spec's "24 codes" was a typo — the contract is 25 and §7.1/§7.3 were corrected.
- 2026-12-12 | TASK-23 | added | TASK-15 exposed that `packaging/flatpak/README.md` and its policy assertion still claimed "no network". Added a Wave 4 task so the documentation and the test follow the owner-approved seven-grant sandbox instead of keeping a false statement green.
- 2026-12-12 | TASK-12B | added | TASK-12 showed the native builder could not express a Dropbox revision update, so FR-24's conditional-update/stale phases would be skipped while the provider was still marked verified. Added a follow-up task; the probe never builds requests outside the builder, and the Dropbox provider is not verifiable until this lands.
- 2026-12-12 | TASK-14 | changed | TASK-20 caught that the Android fragment declared only `android:scheme="minima"` while the spec and the callback URI are `minima://oauth`. Added `android:host="oauth"` and extended the Android/config assertions, so the app does not capture every `minima://` link.
- 2026-12-12 | TASK-18B | added | TASK-18 found the request gate still injecting the stored Dropbox refresh token as `Bearer` while the TASK-17 access-token cache had no consumer. Added the cache-resolution task; Dropbox requests are not correct until it lands. A failed WebDAV connect deletes the credential it staged, which satisfies "nothing persisted on failure" and needs no owner decision.
