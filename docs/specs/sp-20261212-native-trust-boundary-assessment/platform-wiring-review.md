# Platform wiring review — M2 native trust boundary

**Agent**: code-reviewer · **Date**: 2026-12-12 · **Head**: `d12a2b8` (`feature/m1-locked-baseline`; clean apart from agent housekeeping)
**Mode**: pre-implementation assessment. No feature diff exists yet; the SP spec and plan are declared in `STATUS.yaml` but absent, so this review is against the parent spec §5, long-plan Milestone 2 and the current tree.

## Summary

The existing delivery wiring is disciplined: commit-bound redacting native lanes, a fail-closed caller-scoped IPC validator, locked Tauri/Cargo configuration and a machine-checked evidence register. M2's two delivery-sensitive additions collide with standing policy: the Flatpak lane explicitly forbids the network and session-bus access the desktop credential flow needs, and mobile deep-link/credential registration sits in generated scaffolding that is not tracked or compiled here. Those two decisions must be made in the spec before build; the rest of M2 is mostly additive and testable on Linux.

## Findings

### Critical

**1. Flatpak policy forbids every M2 desktop capability.**

`packaging/flatpak/com.paolosantucci.minima.yml:76-80` grants no network and no session bus; `scripts/native/flatpak.sh:158-172` rejects `--share=network`, `--socket=session-bus`, `--socket=system-bus`, `--talk-name=*`; `scripts/native/flatpak.test.mjs:373-381` asserts that rejection.

Why it matters: the host browser's `127.0.0.1:53682` is not the sandbox's private loopback, and Linux Secret Service needs the session bus (or a portal equivalent). The shipped Flatpak build cannot execute the Dropbox/WebDAV trust boundary as scoped, and the lane refuses the manifest change until `flatpak_validate_manifest` and its tests are updated too.

Fix: decide in the spec between (a) amending the manifest plus the validator allowlist and adding one positive test per new finish-arg, or (b) declaring Flatpak provider sync fail-closed/out-of-scope for M2 and recording the sandbox network/credential check as pending. Do not remove the rejections silently.

**2. "Compile-level only" mobile deep link/credential code is compiled by no lane available here.**

`.github/workflows/ci.yml:72-75` runs only `cargo test --lib` on Linux; `container/Containerfile:27-28` states Android/iOS have no toolchain; `src-tauri/Cargo.toml:24-26` already gates platform deps by target.

Why it matters: `#[cfg(mobile)]` code, and any plugin declared under `[target.'cfg(...mobile)'.dependencies]`, is invisible to host `cargo test`/`cargo check`. Claiming compile-level validation would violate the repository rule against reporting unexecuted checks.

Fix: put PKCE, redirect parsing and state/single-use logic in a host-independent module with Linux unit tests; record the cfg-gated plugin wiring, `Info.plist` and manifest as *not compiled* pending a prepared host. Do not add an evidence row that implies a mobile build.

### Important

**3. The caller-scoped transport must be removed, not shadowed.**

`sync_http.rs:231-238` registers `sync_http_request`/`sync_binary_request`; `lib.rs:30` exposes them; `src/lib/sync/native-http.ts:8-15,43-53` and `native-coordinator.ts:12-33` pass caller-supplied `SyncScope`, folder and authorization. Adding a native-resolved command while leaving these registered keeps the FR-07 bypass open. `docs/sync.md:21` documents the caller-supplied scope as deliberate.

Fix: delete both commands from `generate_handler!` (or replace them with session-id commands that reject caller authorization), delete `SyncSession`/`SyncScope` from the frontend seam, update `src/lib/sync/*` callers, and update `docs/sync.md` and `docs/sync-probes.md` in the same commit.

**4. No capability or permission files exist; new sensitive commands are local-origin-wide by default.**

`src-tauri/gen/schemas/capabilities.json` is `{}`, there is no `src-tauri/capabilities/` or `src-tauri/permissions/`, and `tauri.conf.json:21-23` declares only a CSP. Tauri skips ACL checks for app commands when the origin is local and no app ACL manifest exists; any future JS-side plugin API will be denied because no permission is granted. Publication frames are already mitigated by script stripping and a per-document CSP.

Fix: add `src-tauri/capabilities/default.json` scoped to the `main` window with `core:default`; add `deep-link:default` only if JS uses the plugin API. Prefer a Rust-side/`invoke`-awaited flow over JS events. Do not add app-level `permissions/` for a subset of commands: that flips `has_app_acl` and requires granting all existing commands at once.

**5. Mobile URL-scheme registration has no tracked home.**

`tauri.conf.json` has no `plugins` or mobile keys; `.gitignore:8-19` intentionally ignores `src-tauri/gen/*` except `gen/android/` and `gen/apple/`, but neither tree is committed; `scripts/native/android.sh:413-420` and `ios.sh:367-375` run `init` unconditionally on clean hosts.

Fix: commit `src-tauri/Info.ios.plist` with `CFBundleURLTypes` (Tauri merges it); commit or deterministically generate the Android manifest intent-filter; verify `tauri android init` does not overwrite it on an existing project; add a host-independent tooling test asserting the scheme and filter.

**6. The WebDAV verification gate and Dropbox token exchange cannot use the existing transport.**

`sync_http.rs:92-108` allowlists five headers and requires caller `Authorization`; `:112-147` permits only WebDAV GET/PUT of the journal or `minima-book-v1-<sha256>.epub`, and only Dropbox POST to `content.dropboxapi.com/2/files/{download,upload}` with an API-Arg path. `PROPFIND`, DELETE and an isolated probe object, plus the OAuth token endpoint (`api.dropboxapi.com`), are rejected by design; widening the caller-scoped validator would expose those operations to the WebView.

Fix: add focused native modules (`provider_verify.rs`, `oauth_dropbox.rs`) with their own request builder reusing only the client limits (HTTPS-only, no redirect, timeouts, bounded bodies). Keep `sync_http.rs` untouched as the protocol-scoped transport; remove its caller-auth requirement or retire it per finding 3.

**7. Lockfiles and offline caches gate the delivery pipeline.**

`.github/workflows/ci.yml:30-31` uses `npm ci`; `:72-75` uses `cargo fetch --locked` and `cargo test --locked`; the Flatpak build is offline from `MINIMA_NPM_CACHE`/`MINIMA_CARGO_CACHE`. Adding `tauri-plugin-deep-link`, a keyring port crate and any JS plugin package updates both locks and invalidates the prepared Flatpak caches; the lane blocks rather than fetching. A keyring crate's iOS/Android support is also unproven.

Fix: update `Cargo.lock` and `package-lock.json` in the first build wave; add a short spike for candidate credential crates per platform before the spec fixes the dependency; record "re-provision Flatpak caches and container image" as an operator step.

**8. Persistence placement is not decided and the SQLite wiring has contention constraints.**

`lib.rs:24-27` opens three stores (`reading`, `library`, `sync`) on one `minima.sqlite3` file; each opens its own connection with `busy_timeout` 5 s and no WAL; `sync_migrations` is a one-shot sync seed marker, not a general migration runner. A fourth provider/approval store adds a writer and a lock-ordering question; a sync command that holds `Mutex<SyncStore>` while reading the keyring or awaiting the loopback callback would hold a synchronous lock across `.await`.

Fix: put the provider table in `SyncStore` (or a dedicated store with the same `busy_timeout` and an explicit schema-version step); read config under a short lock, drop the guard, then perform credential/network work; document acquisition order and add an IMMEDIATE-transaction test for approval/verification transitions.

**9. Tooling and evidence policy will fail until updated.**

`scripts/ci-policy.test.mjs:20,175-199` pins the two CI jobs, hosted runners and "no secrets"; `scripts/native-workflow.test.mjs` pins the dispatch-only lane; `scripts/check-evidence.mjs:44-46` fixes tiers/environments, and `docs/evidence/README.md:98-101` requires `provider: n/a` unless a real provider was exercised.

Fix: M2 evidence rows use `landed-component`/`linux-library` or `source-review` with `provider: n/a`; runtime/provider rows stay `blocked` or absent; update `ci-policy` only if a real CI lane is added.

### Suggestion

**10.** Add a host-independent wiring test: a new `scripts/native-config.test.mjs` (run by `npm run test:tooling`) should parse `tauri.conf.json`, `Info.ios.plist`, the Android manifest, `Cargo.toml` and the capability file and assert: the `minima` scheme appears exactly once per platform, no client secret field exists, no secret-bearing command is JS-exposed, and `bundle.active` remains false. This is the only verification of M2's mobile wiring that can run in this environment.

**11.** Design the loopback module for explicit failure: bind before opening the browser, accept only the exact callback path, enforce single-use state and a timeout, return categorized errors, and never log the query or token response. A fixed port can already be occupied: fail with an actionable `PortUnavailable` rather than retrying silently.

**12.** Do not register a desktop deep-link scheme for M2. Desktop uses loopback; cfg-gating the plugin to mobile avoids adding a `.desktop` handler and single-instance requirements outside the milestone.

## What was done well

- The native lane adapters bind every input to an exact commit, use fresh output dirs, redact host paths/devices and refuse to synthesize a pass — the right template for recording M2's pending runtime validation.
- `sync_http.rs` is a genuinely fail-closed transport: HTTPS-only, no redirects, bounded bodies, pinned hosts, conditional-write semantics and sensitive auth headers.
- The reader already neutralises publication frames (script stripping plus `default-src 'none'; script-src 'none'` per document) and the evidence register is machine-validated with immutable artifacts.

## Verdict

**REQUEST CHANGES** — not against the current tree, but against the M2 scope as briefed. Critical findings 1 and 2 must be resolved in the spec/plan (Flatpak policy decision; truthful mobile validation boundary) before implementation; findings 3–9 are mandatory implementation input.

## Spec Inputs

### Components and files affected

- **Tauri/config**: `src-tauri/tauri.conf.json` (`plugins.deep-link` if used; `bundle.iOS.infoPlist`), new `src-tauri/Info.ios.plist`, new `src-tauri/capabilities/default.json`, `src-tauri/Cargo.toml` + `Cargo.lock`, `src-tauri/src/lib.rs` (plugin registration, state, handler list).
- **Native modules**: new credential port (platform impls + fail-closed Unavailable), `oauth_dropbox.rs` (PKCE, loopback), host-testable redirect/state core, `provider_verify.rs` (conditional-semantics probe), provider config store/commands; `sync_http.rs` retired or left strictly caller-free.
- **Generated mobile**: `src-tauri/gen/android/**/AndroidManifest.xml` (tracked or patched), `src-tauri/Info.ios.plist`; lane scripts `scripts/native/android.sh`, `ios.sh` if `init` idempotence changes; tests `scripts/native/android.test.mjs`, `ios.test.mjs`.
- **Frontend**: `src/lib/sync/native-http.ts`, `native-coordinator.ts` (remove `SyncScope`/`SyncSession`), `src/lib/storage.ts` wiring, new settings surface beside `RemoteCatalog.svelte`/`App.svelte`; Vitest + Playwright.
- **Packaging/CI**: `packaging/flatpak/com.paolosantucci.minima.yml`, `scripts/native/flatpak.sh`, `scripts/native/flatpak.test.mjs`, possibly `scripts/ci-policy.test.mjs`; `container/Containerfile` only if a keyring tool is genuinely required.
- **Docs/evidence**: `docs/sync.md`, `docs/sync-probes.md`, `docs/architecture.md` (new port boundary), `docs/development.md` (validation levels), `docs/evidence/register.json` + `README.md`.

### Patterns to follow, anti-patterns to avoid

- Follow: append-only, commit-bound lane adapters; fresh output dirs; redaction-by-default; explicit typed Rust results; parameterized SQL in the owning store; `tauri.conf.json`-driven iOS plist merge; Playwright native IPC mock for UI states.
- Avoid: widening `sync_http.rs` to PROPFIND/DELETE/token exchange; leaving the old caller-auth commands registered; adding a capability-less JS plugin API; committing secrets/redirect URIs with embedded secrets; desktop-only dependencies that break mobile builds; hard-coded `unwrap`/`expect` on credential, keyring or callback failures; logging callback queries, tokens or WebDAV passwords.
- Avoid claiming "compiled on mobile" without a target build; avoid new obligation IDs in the evidence register.

### Integration constraints

- **IPC**: stable command names; no caller-supplied folder, scope, token or authorization for production sessions; errors as sanitized `{code, message}` (`unavailable|denied|unapproved|cancelled|verification-failed|port-unavailable`), never raw provider bodies (NFR-11). Prefer one awaited authorize command plus a cancel command over JS event listening.
- **Data model**: native provider table (kind, approved destination, approval time, verification status, active flag, non-secret Dropbox app key); one active provider; approval/verification transitions inside IMMEDIATE transactions; disconnect removes the keyring entry in the same flow as clearing the active flag.
- **Credentials**: Rust-only port; no plaintext fallback; browser preview and unsupported platforms fail closed; transient password entry crosses IPC once and is never stored or echoed.
- **Config/build**: both lockfiles are authoritative; `bundle.active:false`; no `plugins` key exists yet, so the first plugin config lands here; desktop `.desktop` registration not needed for loopback.
- **Docs**: `docs/sync.md:15,21` and `docs/sync-probes.md:11` currently state PKCE/secure storage are absent and authorization is caller-supplied — update in the M2 commit.

### Tech debt that blocks or complicates

- Flatpak finish-args policy plus its validator and tests (Critical 1).
- Untested caller-scoped seam (`native-coordinator.ts` has no test file), so removal needs new coverage rather than adapting tests.
- Three SQLite connections on one file, no WAL, 5 s busy timeout, no general migration runner (Important 8).
- Mobile scaffolding generation is untracked and the lane `init` is unconditional (Important 5).
- `cargo fmt --check` fails on pre-existing files, so formatting cannot be a gate; target changed files only.
- CI policy tests pin the job list; the native lanes are manual and self-hosted, so no PR lane can prove M2's installed behavior.

### Test coverage baseline (what is and is not provable here)

- **Runs on Linux now**: `npm run check`, `npm test`, `npm run build`, Playwright Chromium/WebKit, `npm run check:evidence`, `npm run test:tooling`, `cargo test --lib`, and a headless Linux native launch (Xvfb/D-Bus) — the latter is not IPC evidence.
- **Provable with new host-independent tests**: PKCE S256 vector, redirect/state and single-use logic, loopback request parsing, provider-table migration/approval CAS, credential redaction, config/plist/manifest consistency.
- **Not provable in this environment (record as pending)**: mobile compile of plugin/manifest/plist wiring, iOS/Android credential implementation, real Secret Service (no keyring daemon, no session bus), Flatpak sandbox network/secret/loopback behavior, real desktop OAuth browser round trip against Dropbox, and live Dropbox/WebDAV provider evidence. Live probes remain owner-gated (`docs/sync-probes.md`).
