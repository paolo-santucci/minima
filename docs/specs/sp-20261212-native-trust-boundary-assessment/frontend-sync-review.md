# Frontend sync review — M2 native trust boundary (pre-implementation)

**Module**: `src/lib/sync/` (17 implementation files, 17 colocated test files) plus the native contract in `src-tauri/src/sync_http.rs`, `sync_schema.sql`, `lib.rs`
**Baseline**: HEAD `d12a2b8`, last verified CI `d17a562`. Static review only; no tests executed.

**Summary**: The module is small, transport-injected, and already separates capture, conditional publication, and provider adapters cleanly, so M2 can remove credentials without restructuring the sync core. Risk is concentrated in three places: the native validator currently *requires* a caller-supplied `Authorization` header, destination/scope is caller-owned end to end, and no TS test would notice if adapters stopped using their credential parameter while keeping the constructor signature. Address C1–C2 in the spec and I1–I3 in the first implementation wave; the conditional-write protocol is well covered and should only be refactored mechanically.

## Findings

### Critical

**C1 — Native guard still accepts a caller-supplied credential, so injection can be bypassed**

`src-tauri/src/sync_http.rs:93-112` (validation), `231-239` (commands). The `authorization` header is allowlisted (line 103) and *mandatory* (line 112); the prefix checks at 116/134 are the only credential validation. If M2 merely injects a credential when the header is absent, a frontend bug or XSS can still send any bearer token, bypassing secure storage and consent.

Fix: remove `authorization` from the caller allowlist, reject its presence with a distinct error, and synthesize the header from the native provider record *after* URL/method/conditional validation. Add a Rust test asserting caller-supplied `Authorization` is rejected. The five tests at `247-312` supply auth today and must move to a native session fixture.

**C2 — Destination/scope is still chosen by the frontend**

`src/lib/sync/native-http.ts:7-13,43-52`; `native-coordinator.ts:12-34`. `SyncScope = {kind, folder}` and `SyncSession` carry the approved destination (and credential) from the caller, and native validates requests against that same caller value (`sync_http.rs:113-161`); "approved destination" is therefore nominal.

Fix: IPC carries only an opaque `providerId` plus the request; native resolves kind, destination and credential from its provider table. Because adapters must build provider paths (`dropbox.ts:7-12`, `webdav.ts:6-12`), pass `destination` as an explicitly named *hint*: native compares it exactly to the approved value and returns a typed `destination-mismatch` before injecting credentials. Delete `SyncSession`; `nativeSelectedDownload` takes a provider id, not credentials.

### Important

**I1 — Credential parameter duplicated in four adapters and untested**

`dropbox.ts:30`, `webdav.ts:19`, `publication-providers.ts:49,69`; tests `providers.test.ts:13,26,38,51`, `publication-providers.test.ts:14,21,27,39`. No TS test asserts the header exists, so keeping the parameter but ignoring it compiles and passes.

Fix: remove credential parameters and header construction; make the transport the sole credential owner. Rewrite tests to assert the outbound request has **no** `authorization` key while preserving the conditional-header assertions. Add a Rust test that the header is added exactly once with the expected scheme.

**I2 — Error contract is `Result<_, String>` and TS flattens auth failures**

`sync_http.rs:194-239`; `http.ts:19-21`; `dropbox.ts:40,57`; `webdav.ts:27-28,38`. `invoke` rejects with a raw string; `httpFailure` collapses 401/403 into `HTTP N`. The new surface needs `unapproved | disabled | denied | reauthorization-required | unavailable`; string matching would leak provider bodies and break silently.

Fix: define a serde-tagged error/outcome enum in Rust and a matching discriminated union in `provider-session.ts`; map 401/403 to `reauthorization-required` natively and never pass raw provider bodies through status. Keep `httpFailure` only for journal-level errors.

**I3 — No session generation or invalidation**

`native-coordinator.ts:19-34`; `coordinator.ts:12-33`. A coordinator holds fixed providers for its lifetime; disconnect/reauthorize cannot invalidate it, and the native transport is stateless. A stale coordinator keeps producing 401s or races a new session.

Fix: `connect` returns a `sessionId`/generation; every native request carries it and native rejects stale ids. `nativeSyncCoordinator(providerId, sessionId)`, with the new module owning a small registry; disconnect increments the generation. Test that a request after disconnect performs zero provider I/O.

**I4 — Browser fail-closed is dispersed, inconsistent, and untested**

`native-repository.ts:7-8` (returns `undefined`), `native-http.ts:10,44` (throws), `native-coordinator.ts:39-47` (calls the transport before the materializer check).

Fix: make `provider-session.ts` the single gate; `status()` returns `{status:'unavailable', reason:'browser-preview'}` and connect returns a typed `unsupported`. Tests stub `isTauri`/`invoke` and assert no `invoke` occurs. `App.svelte:258` already gates native catalog on `isTauri()`; sync should consume `status()`, not repeat the check per factory.

**I5 — Destination/path logic duplicated across journal and binary adapters**

`dropbox.ts:7-27` vs `publication-providers.ts:31-46`; `webdav.ts:6-16` vs `publication-providers.ts:24-30`. M2 must keep two independent path builders in lockstep with native validation; divergence appears as out-of-scope rejections that look like provider errors.

Fix: add a table-driven test proving both adapters derive identical paths/URLs for the same destination and id; let native validation stay authoritative. Do not extract a shared provider factory — this is protocol conformance, not a new abstraction.

**I6 — Composition and browser rejection untested**

`native-coordinator.ts` has no test file; `native-http.test.ts:5-17` covers only the Base64 codec.

Fix: add `native-coordinator.test.ts`: wiring for both kinds, selected-download wiring, no credential argument, browser-preview rejection. Mock `invoke` and assert the arguments contain no `token`/`authorization`.

### Suggestion

- **S1 — Naming**: replace `SyncScope` with `ProviderId`/`ProviderEndpoint`; do not deserialize the Rust `Scope` enum (`sync_http.rs:14-19`) from IPC at all. `docs/sync.md:21` documents the caller-scoped contract and must be updated with the code.
- **S2 — Error bodies**: `sync_http.rs:207-212` forwards non-2xx bodies to JS. Acceptable for provider parsing; ensure provider-session status neither forwards nor logs them.
- **S3 — Bounds**: keep status/validation commands free of publication payloads; do not read journal bytes to compute status.
- **S4 — Capture ordering**: `SyncCoordinator.run` drains the local outbox before the first provider call (`coordinator.ts:24-28`). That is local-only and safe; do not move provider validation into capture.

## What was done well

- The native request validator (`sync_http.rs:89-163`) is genuinely defensive: HTTPS-only, no redirects, header allowlist, exact path derivation, strong-ETag and create-only semantics, covered at `247-312`. This is the asset to preserve.
- Adapters are transport-injected and small, with no persistence or logging of credentials; changing the credential source is localized.
- Engine/coordinator separate fetched-state merge from conditional publication and bound retries (`engine.ts:23-40`, `coordinator.ts:20-33`), with meaningful regression tests.

**Verdict**: `APPROVE WITH NOTES` — sound base for M2, but implementation must not start until the spec encodes C1 (reject caller credentials) and C2 (native-resolved destination). Treat I1–I3 as acceptance criteria, not follow-ups.

## Spec Inputs

### Components and files affected

- **New** `src/lib/sync/provider-session.ts` + test: status/connect/reauthorize/cancel/disconnect, typed outcomes, browser `unavailable`, session registry.
- `native-http.ts`: delete `SyncScope`; transports take provider id/session; keep `encodeBinary`/`decodeBinary` unchanged.
- `native-coordinator.ts`: delete `SyncSession`; credential-free factories; selected download takes provider id.
- `dropbox.ts`, `webdav.ts`, `publication-providers.ts`: credential-free constructors and headerless requests; update `http.ts`/`publication-providers.ts` contract docs.
- `src-tauri/src/sync_http.rs`: resolve provider natively, inject credential, reject caller auth; `src-tauri/src/lib.rs:26-32` management/registration; `sync_schema.sql` provider table (currently none).
- Tests: `providers.test.ts`, `publication-providers.test.ts`, `native-http.test.ts`, new `provider-session.test.ts` and `native-coordinator.test.ts`, Rust validation tests.
- `storage.ts:78-81` (selected materializer composition); minimal transient settings surface gated by session status; `docs/sync.md` and `docs/sync-probes.md` status text.

### Patterns to follow (and anti-patterns to avoid)

- **Follow**: injected `HttpTransport`/`BinaryTransport` ports; native allowlist + sensitive-header flag; composition root in `native-coordinator.ts`; discriminated unions for expected outcomes; Rust CAS/transactions owning SQL; fail-closed defaults.
- **Avoid (present today)**: credential in constructors; caller-owned scope; `Result<_,String>` surfaced as JS strings; per-factory `isTauri()` checks; string-matched error categories; a generic provider factory that would hide destination/credential ownership.

### Integration constraints

- Existing IPC names/args (`sync_http_request`, `sync_binary_request`, `read_sync_snapshot`, …) change shape; coordinate TS, Rust, and the e2e mock switch (`e2e/catalog-conflict.spec.ts:19-38`, which throws on unknown commands).
- `sync_schema.sql` has no provider table or migration framework (`CREATE TABLE IF NOT EXISTS` at store open, `sync_migrations` rows only). The provider table must survive existing databases and be written only by native commands after approval.
- Do not alter `JournalProvider.compareAndSwap`, `SyncEngine` retry semantics, or `SyncCoordinator` deferred behavior; conditional-write validation must remain behaviorally identical.
- Credentials never cross IPC; only non-secret app key/destination/status may. Tauri events are unused today, and no opener plugin is installed — connect must own browser launching and completion/cancel, not the UI.
- `Mutex<SyncStore>`/`Mutex<SyncHttp>` pattern (`lib.rs:26-29`) applies to the new store; never hold the lock across `await`/network.
- Mobile: Apple/Android `cfg` split; Android secure storage is fail-closed `Unavailable`, which TS must render as typed status, not an exception.
- Exactly one active provider; status returns one record; stale session ids and cancelled flows must be rejected natively (exactly-once completion).

### Tech debt that blocks or complicates the feature

- Four credential sites plus duplicated path derivation (I1, I5).
- No TS IPC mock layer for sync; only e2e stubs `__TAURI_INTERNALS__`.
- Coordinator lifetime is fixed at construction; no invalidation signal exists (I3).
- Native side is stateless between requests; adding a provider store introduces shared DB handles and a new lock/ordering surface.
- PKCE loopback/deep-link completion needs an async/cancel contract with no event infrastructure; `tauri.conf.json` has no capabilities directory (adding a deep-link plugin requires capability work).
- Provider session module does not yet exist; spec authoring precedes implementation.

### Test coverage baseline

- 111 `it(...)` tests across 17 `src/lib/sync/*.test.ts` files. Transport-relevant: `providers.test.ts` (4), `publication-providers.test.ts` (3), `native-http.test.ts` (2, codec only), `coordinator.test.ts` (4), `engine.test.ts` (7). No test file for `native-coordinator.ts`.
- Rust: 5 validation tests in `sync_http.rs:247-312` (WebDAV conditional, binary object scoping, Dropbox strict create, Base64, journal scope) and 10 in `sync_store.rs`. These are the regression gate for "conditional-write behaviour must not regress".
- Gaps for M2: no test asserts adapters *send* or *omit* `Authorization`; no test that caller auth is rejected; no status/connect/cancel/disconnect state tests; no fail-closed test for browser preview; no test that a denied/disabled/unapproved session issues zero requests; no test that disconnect invalidates an in-flight coordinator.
- Suggested gate after implementation: `npm run check`, `npm test -- src/lib/sync`, `cargo test --manifest-path src-tauri/Cargo.toml --lib`, `cargo fmt -- --check`, plus the e2e specs that mock IPC.
