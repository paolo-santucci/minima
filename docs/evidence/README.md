# Evidence register

`register.json` is the versioned, machine-checkable record of what the M1
locked-baseline work and the M2 native trust-boundary milestone have actually
observed and what they have not. It is governed by
the contract in
[`docs/specs/archive/sp-20261212-locked-baseline-native-bring-up-spec.md` §5.1](../specs/archive/sp-20261212-locked-baseline-native-bring-up-spec.md#51-new-or-changed-api-endpoints)
and is validated by [`scripts/check-evidence.mjs`](../../scripts/check-evidence.mjs).

The register is a structural record, not a certification: the validator proves
that the inventory is complete and the rows obey the tier/disposition rules. It
cannot prove that a log is truthful. A passing row still has to be reviewed like
any other artifact.

## Validate

```sh
node scripts/check-evidence.mjs                # defaults to docs/evidence/register.json
node scripts/check-evidence.mjs path/to/register.json
```

`stdout` is one JSON object
`{ valid, counts: { families, linux, acceptance, gates, exclusions, evidence }, errors: [{ code, id, message }] }`.

| Exit | Meaning |
| --- | --- |
| `0` | Required inventory complete and every record satisfies the policy. |
| `1` | Register content is invalid; `errors` names each offending field or ID. |
| `2` | Invocation, read or JSON parse failure; no success claim is printed. |

The validator never fetches the network, writes files or executes registered
strings. Local references must resolve to a regular file inside this repository
and must not escape it through `..`, an absolute path or a symlink. HTTPS
references are shape-checked only: they must be an immutable run/artifact/commit/
digest URL, never a mutable `latest` page.

## Required inventory

The inventory is owned by the validator as a code constant, not by this register,
so removing rows cannot fake completeness. Every ID occurs exactly once:

| Kind | IDs | Count |
| --- | --- | --- |
| `family` | `PRD`, `UX`, `PLAT`, `LIB`, `READ`, `TIME`, `ANN`, `OBS`, `SYN`, `DBX`, `DAV`, `DAT`, `ARC`, `IOS`, `AND`, `SEC`, `NFR`, `ERR` | 18 |
| `linux` | `LINUX-14.3` | 1 |
| `acceptance` | `AC-01`..`AC-16` | 16 |
| `gate` | `G1`..`G7` | 7 |
| `exclusion` | `DRM`, `UX-016`, `LIB-007`, `ANN-006`, `OBS-009`, `DAT-005`, `TIME-004`, `SYN-028` | 8 |

Total: 50 obligations, plus any number of evidence rows.

## ID conventions

- **Obligation IDs** are fixed by the spec inventory. Do not rename, renumber or
  add one here; a genuine inventory change is a validator and spec change.
- **Evidence IDs** are stable, descriptive kebab-case handles
  (`blocked-android-installed-smoke`), never array indices. Never reuse an ID for
  a different observation and never relabel a historical result as the current
  HEAD. Re-ingesting the same observation updates that row in place; a genuinely
  new observation gets a new ID.
- Every evidence row names its `artifact`, the full 40-hex tested `commit`, its
  `tier`, `environment`, `runtime`, `provider` and `disposition`.

## Source references

`Obligation.source` uses `<repository-relative path>#<section or ID> (<source IDs>)`,
for example `docs/Minima-Specification.md#18.2 (AC-01 first offline reading)`.
Sources point at the approved parent specification or MIN-SPEC-001, never at
historical implementation-status tables such as the status assertions in
`DEVELOPMENT.md`. The path before `#` must exist in a clean checkout.

Exclusions must be `scope: "out-of-scope"`, `state: "excluded"`, carry no closing
evidence and point at the approved exclusion reason (parent spec §3.2).

## What the validator enforces

- Full 40-hex commit; `schemaVersion` 1; known enum values only (`skipped` is
  rejected).
- `artifact` is always present, including for blocked rows (a blocker or
  provenance report). `sha256` is a 64-hex digest, or `null` for a textual
  report; `native.package` must carry a digest.
- A nullable required property (`reachedPath`, `blocker`, `native`,
  `native.package`) must exist with `null` when absent, not be omitted.
- `product-wiring` requires a non-empty `reachedPath`.
- `verified-release` requires `environment: "release"` and a passing
  disposition. Lower-tier evidence may support an obligation but never closes a
  gate.
- `installed-native-smoke` requires a `native` object. A `pass` installed row
  additionally requires `product-wiring` tier, a package digest, an observed
  runtime (no `unknown:` values), `blocker: null` and all eight native steps
  (`build`, `install`, `launch`, `import`, `open`, `navigate`, `reopen`,
  `sqlite`) marked `pass`.
- `blocked` requires a `blocker` with non-empty `missingTools`,
  `prerequisite` and `affectedIds`, and must not report every native step as
  `pass`.
- Unobserved runtime fields are written as `unknown: <reason>`. An invented or
  empty value is rejected; for an `installed-native-smoke` pass, an `unknown:`
  value is rejected because the runtime must be observed.
- Providers are `n/a` unless a real provider was exercised (`dropbox` or
  `webdav`), each recorded independently.
- In M1 every gate is `state: "open"` with `closing: []`. The validator rejects
  any gate closure.

## Initial records

The initial M1 rows are bound to `60eca289b480d88ba0f8c3fdc6ca11f464786148`. Every provider
field is `n/a` because no live provider was exercised.

| Evidence ID | Environment | Tier | Disposition | Artifact |
| --- | --- | --- | --- | --- |
| `baseline-ci-48957737097` | `browser-simulation` | `landed-component` | `pass` | CI run 48957737097 (frontend job) |
| `linux-library-ci-48957737097` | `linux-library` | `landed-component` | `pass` | CI run 48957737097 (Linux Rust library job) |
| `source-reached-catalog-conflict-wiring` | `source-review` | `product-wiring` | `pass` | evidence-traceability assessment report |
| `local-native-startup-xvfb` | `local-native-startup` | `landed-component` | `pass` | native-smoke assessment report |
| `blocked-android-installed-smoke` | `installed-native-smoke` | `landed-component` | `blocked` | `docs/evidence/native/android-preflight.json` |
| `blocked-ios-installed-smoke` | `installed-native-smoke` | `landed-component` | `blocked` | `docs/evidence/native/ios-preflight.json` |
| `blocked-flatpak-installed-smoke` | `installed-native-smoke` | `landed-component` | `blocked` | `docs/evidence/native/flatpak-preflight.json` |

What each row does and does not prove:

- **`baseline-ci-48957737097`** records the frontend job: dependency audit,
  Svelte/TypeScript check, Vitest, the production web build and Chromium/WebKit
  browser E2E. It is browser evidence only; it launched no installed
  application and is not acceptance.
- **`linux-library-ci-48957737097`** records the separate Linux Rust library job
  in the same run and commit: `cargo test --lib` under Ubuntu 24.04 with stable
  Rust. It is library evidence for the native SQLite/outbox/transport layer; it
  launched no WebView and is not installed, native-runtime or release evidence.
  It supports `PLAT`, `ARC`, `DAT` and `LINUX-14.3` only as a component-level
  observation and cannot close them.
- **`source-reached-catalog-conflict-wiring`** records that static review reached
  the catalog-conflict review path from `src/App.svelte` through
  `src/lib/storage.ts` into `src/lib/sync/local-book-conflict.ts` and
  `src/lib/sync/remote-book-conflict.ts`. Reached source is product wiring, not an
  executed runtime observation.
- **`local-native-startup-xvfb`** records the bounded Xvfb/D-Bus launch of the
  unbundled Linux build in a disposable profile, which created the app-owned
  SQLite tables and stayed alive for eight seconds. It completed no real IPC
  round trip and is **not** installed smoke.
- **The three `blocked-*-installed-smoke` rows** record that the Android, iOS and
  Flatpak lanes cannot execute on the current host. Each is a complete record:
  it names the exact missing tools, the required host/licence prerequisite and
  the open IDs it leaves unadvanced, and its package is `null` because no build
  succeeded. The artifact is the lane's raw preflight report
  (`docs/evidence/native/<target>-preflight.json`), not a summary by a reviewer.
  A later preflight replaces that report's content and an executed lane updates
  the row in place with the same ID.

`MC-03` (first installed smoke on all three lanes) remains **unsatisfied**:
no installed Android, iOS or Flatpak smoke has passed, so no row can be a native
pass and no gate can close. `G1`–`G7` stay open with empty `closing`.

### What a blocked-lane preflight report contains

Each `docs/evidence/native/<target>-preflight.json` is a TASK-13 capture of one
`scripts/native/<target>.sh preflight <output-dir>` run bound to the tested
commit. Read it in four parts; do not merge them:

| Part | Meaning |
| --- | --- |
| `invocation` | The command and environment used, and the exit code (`2` = blocked prerequisite). `MINIMA_*` device/archive values are recorded as set or unset, never printed. |
| `adapterProvenance` | The lane adapter's own provenance, reproduced verbatim: `result.disposition: "blocked"`, the adapter's `blocker.missingTools`/`prerequisite`/`affectedIds`, and every native step `not-run`. The adapter source is uncommitted M1 worktree code (`adapterSourceState` records this), so it is not evidence that the code shipped in the tested commit. |
| `independentObservations` | Operator probes recorded **outside** the adapter: host kernel/OS facts and `command -v` results with exit codes (`toolAbsence`/`toolPresence`). They are not adapter output and the adapter is not edited to include a tool it did not observe. For Flatpak the adapter stops at the missing tracked manifest before probing tooling, so the absence of `flatpak`/`flatpak-builder` is an independent observation only. |
| `promotion` | The no-pass gate: `passClaimed: false`, `nativeStepsPassed: 0`, the observed step map, and `mc03`/`gates` still open. A `null` `nativeStepsObserved` (Flatpak blocked before step scaffolding) is still not a pass. |

A preflight report proves only that the host is blocked and names why. It never
proves a build, install, launch or smoke, and it cannot close an obligation or a
gate.

## Native trust-boundary milestone rows

TASK-22 recorded the `feature/m2-native-trust-boundary` milestone as three
commits: `dc0dc104073ef14f7cc5813996a6cf83257b57d4` (wave 1),
`a65cdb292655d27f00f18d78502a51b07acba34e` (wave 2) and
`5e41b456d1db1e680a385e6d9cb6b47f41bc2a25` (wave 3). The branch has since been
pushed at `95f24e734c72b8c4fe717ef3a25321d218e1db01` with draft PR #5, and three
runs succeeded on that tip: CI run 49024789516 (`push`), CI run 49024810163
(`pull_request`) and Container image run 49024810165 (`pull_request`), the last
building the image and running both of its smoke tests with GHCR login and
publish skipped off `main`, as expected. Those runs are automation evidence for
the branch tip, not for any single milestone commit: each milestone row stays
bound to its own commit and cites its source artifact, never a GitHub Actions
run.

Every milestone row is `tier: "landed-component"` with
`environment: "source-review"` and `provider: "n/a"`. The tier vocabulary is
unchanged: `source-review` is an *environment*, never a tier, so the plan's
"`landed-component` or `source-review` rows" is read as that tier/environment
pair. Each `sha256` is the digest of the named file at the row's commit,
reproducible with `git show <commit>:<path> | sha256sum`; for files a later wave
did not touch it is also the working-tree digest.

| Evidence ID | Commit | Tier | Environment | Disposition | Artifact |
| --- | --- | --- | --- | --- | --- |
| `native-provider-transport-scope` | `dc0dc10` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_http.rs` |
| `native-provider-table-cas` | `dc0dc10` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_provider.rs` |
| `native-credential-port` | `dc0dc10` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_secret.rs` |
| `native-pkce-core` | `dc0dc10` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_auth/core.rs` |
| `native-loopback-authorization-shell` | `a65cdb2` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_auth.rs` |
| `native-webdav-consent-check` | `a65cdb2` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_verify.rs` |
| `native-verification-gate` | `a65cdb2` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_verify.rs` |
| `native-settings-surface` | `a65cdb2` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_provider.rs` |
| `native-flatpak-three-grants` | `a65cdb2` | `landed-component` | `source-review` | `pass` | `packaging/flatpak/io.github.paolo_santucci.minima.yml` |
| `native-capability-file` | `5e41b45` | `landed-component` | `source-review` | `pass` | `src-tauri/capabilities/default.json` |
| `native-platform-wiring` | `a65cdb2` | `landed-component` | `source-review` | `pass` | `src-tauri/Info.ios.plist` |
| `native-config-tooling-test` | `5e41b45` | `landed-component` | `source-review` | `pass` | `scripts/native-config.test.mjs` |
| `native-lifecycle-session-gating` | `5e41b45` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_http.rs` |
| `native-dropbox-token-cache` | `5e41b45` | `landed-component` | `source-review` | `pass` | `src-tauri/src/sync_auth.rs` |

What each milestone row does and does not prove:

- **`native-provider-transport-scope`** records that wave 1 removed
  `sync_http_request`/`sync_binary_request` from the handler list and deleted the
  caller-supplied scope/authorization surface. `validate_destination` is the
  single approval policy, and the injected test
  `caller_authorization_is_rejected_before_any_other_check` proves a caller
  header is refused before credential work; the typed 25-code error contract
  lives in the same module. This is source review plus in-repo unit tests; no
  provider request was sent.
- **`native-provider-table-cas`** records the additive `sync_provider` table
  (`sync_provider_schema.sql`) with full-row CAS transitions, the one-active
  rule (`rejects_a_second_active_provider`) and the verification/disconnect CAS
  (`verification_and_disconnect_are_compare_and_swap`). The database was not
  migrated on a device.
- **`native-credential-port`** records the `SecretStore` port with its three
  branches: Linux Secret Service, Apple Keychain behind `cfg`, and fail-closed
  typed `Unavailable` on other targets with no plaintext fallback
  (`targets_without_an_implementation_fail_closed`,
  `credential_kind_must_match_the_provider_key`,
  `module_has_no_plaintext_credential_fallback`). The live round trip did not
  run; only typed-unavailable and error-mapping paths executed.
- **`native-pkce-core`** records PKCE generation, the authorization URL, the
  single-use `state`/`code` callback validation and bounded token-response
  parsing. No browser authorization flow was completed.
- **`native-loopback-authorization-shell`** records the desktop loopback shell
  that binds before launching the browser, denies a wrong or repeated state
  without an exchange, and refuses an oversized request line. The shell was not
  launched against a real Dropbox app.
- **`native-webdav-consent-check`** records the HTTPS-only, 207-only PROPFIND
  folder consent check, which runs before any credential is loaded.
- **`native-verification-gate`** records both providers' phase scripts —
  `webdav_probe_runs_create_read_validate_update_stale_delete_in_order` and
  `dropbox_probe_uploads_reads_updates_rejects_the_stale_revision_and_deletes`,
  including cleanup bounds and disable-on-failure state. It is a scripted probe,
  not a live provider result.
- **`native-settings-surface`** records the native `read_sync_settings` command
  and its TypeScript adapter (`src/lib/sync/settings.ts`). The returned snapshot
  carries no secret material (`read_reports_the_dropbox_app_key_but_no_credential`,
  `snapshot_carries_no_secret_material`).
- **`native-flatpak-three-grants`** records the exact seven finish-args in the
  manifest, including `--share=network`, `--socket=session-bus` and
  `--talk-name=org.freedesktop.secrets`, with the retained denials. Only the
  manifest source was reviewed; no sandbox was built or launched.
- **`native-capability-file`** records `capabilities/default.json` as reviewed at
  `5e41b45`: `core:default` scoped to the `main` window, with no app-level
  `permissions/` directory. The file has since gained the per-command allowlist
  of the application manifest; no register row is bound to that version yet.
- **`native-platform-wiring`** records exactly one `minima` scheme/host entry in
  `Info.ios.plist` and the Android intent filter. Both files were reviewed as
  source; neither platform was compiled.
- **`native-config-tooling-test`** records the tooling test that parses
  `tauri.conf.json`, the plist, the Android fragment, `Cargo.toml`, the
  capability file and the handler list, and names the inconsistency it detects
  (`npm run test:tooling` executes it). The row records the landed component,
  not a CI result.
- **`native-lifecycle-session-gating`** records request gating on the session
  generation and that a session change during token resolution is stale without
  sending (`session_change_during_token_resolution_is_stale_without_sending`).
- **`native-dropbox-token-cache`** records access-token-only resolution, caching
  until expiry, a single refresh, and the absence of a persistence or
  serialization path (`cache_reuses_a_live_token_and_refreshes_once_after_expiry`,
  `access_token_cache_has_no_persistence_or_serialization_path`).

## M3 foreground synchronization milestone rows

TASK-17 bound M3 foreground synchronization to the verified local code commit
`1da5badd4fbdc204245cd3dda6d73126917e7a72` (40 files). Two rows record only
what deterministic Linux library and browser-simulation execution observed.
Both are `provider: "n/a"` and carry a reached path; the policy test in
`scripts/check-evidence.test.mjs` rejects any `m3-` row outside
`landed-component`/`product-wiring`, with a non-40-hex commit, a provider or a
release/native-smoke substitution.

| Evidence ID | Commit | Tier | Environment | Disposition | Artifact |
| --- | --- | --- | --- | --- | --- |
| `m3-native-foreground-ticket` | `1da5bad` | `landed-component` | `linux-library` | `pass` | `src-tauri/src/sync_foreground.rs` |
| `m3-foreground-session-wiring` | `1da5bad` | `product-wiring` | `browser-simulation` | `pass` | `docs/evidence/reports/m3-foreground-sync.md` |

The `linux-library` row records the locked Rust library suite (268 tests) that
compiled and executed the native foreground ticket. It launched no WebView, did
not unlock a live Secret Service session and made no provider request. The
`browser-simulation` row records the frontend units, production build and 70
Chromium/WebKit Playwright tests that reached the App-owned session and status
surfaces in browser preview. It did not launch the Tauri application and sent
no synchronization command.

Neither row is installed, native-smoke or release evidence. `MC-03`, `G1`–`G7`
and every live/installed prerequisite remain open. The full command log is in
[the M3 verification report](reports/m3-foreground-sync.md).

The M2 rows above keep the taxonomy observed at their own commits, including the
historical 25-code `SyncErrorCode` wording. At `1da5bad` the closed union is 28
codes (`SYNC_ERROR_CODES` in `src/lib/sync/provider-session.ts`, documented in
the error section of `docs/sync.md`); the M3 rows do not rewrite M2 history.

## M4 materialization and content lifecycle milestone rows

TASK-30 bound M4 materialization and content lifecycle to the verified local code
commit `d8fe2669282649193e9c45ad3a89a75807ab7980`. As for M3, two rows record only what
deterministic Linux library and browser-simulation execution observed. Both are
`provider: "n/a"` and carry a reached path; the policy test in
`scripts/check-evidence.test.mjs` rejects any `m4-` row outside
`landed-component`/`product-wiring`, without that commit, with a provider or with
a release/native-smoke substitution.

| Evidence ID | Commit | Tier | Environment | Disposition | Artifact |
| --- | --- | --- | --- | --- | --- |
| `m4-native-materialization-store` | `d8fe266` | `landed-component` | `linux-library` | `pass` | `src-tauri/src/materialization_store.rs` |
| `m4-materialization-lifecycle-wiring` | `d8fe266` | `product-wiring` | `browser-simulation` | `pass` | `docs/evidence/reports/m4-materialization.md` |

The `linux-library` row records the locked Rust library suite (406 tests). It
launched no WebView, unlocked no live credential store and made no provider
request. The `browser-simulation` row records the frontend units (591 tests),
the production build and 168 Chromium/WebKit Playwright tests. Those specs use
the local-only preview or a mocked native IPC; they did not launch the Tauri
application.

Neither row is installed, native-smoke or release evidence. `MC-03`, `G1`–`G7`
and every live/installed prerequisite remain open. The full command log is in
[the M4 verification report](reports/m4-materialization.md).

## M5 installed-runtime and device milestone rows

M5 records the reader and files work and the installed-runtime runbook
([`docs/evidence/runbooks/m5-installed-runtime.md`](runbooks/m5-installed-runtime.md)).
Two groups of `m5-` rows exist and must not be confused. The prefix `m5-` is reserved
for them; the policy test in `scripts/check-evidence.test.mjs` rejects any other
`m5-` row recorded as `source-review`, and rejects a pass in `verified-release` or
`installed-native-smoke`.

**Six blocked rows** (`landed-component`/`source-review`/`blocked`, provider `n/a`). Each names
the missing host or device and the open IDs it leaves unadvanced:

| Evidence ID | Blocked scenario |
| --- | --- |
| `m5-installed-ios-runbook` | installed iOS run |
| `m5-installed-android-runbook` | installed Android run |
| `m5-installed-flatpak-runbook` | installed Flatpak run |
| `m5-device-screen-reader` | device screen-reader walkthrough |
| `m5-native-publication-isolation` | native publication isolation on a device |
| `m5-device-measurements` | device measurements |

**Linux and browser supporting rows** (`m5-linux-*`): `m5-linux-reader-save-retry-wiring`, `m5-linux-locator-fallback-wiring`, `m5-linux-typed-file-outcomes-wiring`, `m5-linux-accessibility-wiring`, `m5-linux-measurement-proposal`, `m5-linux-native-local-import` and `m5-linux-native-note-files`.
They are `linux-library` or `browser-simulation` observations of the reader and file
paths (see [the M5 report](reports/m5-reader-files.md)).

Neither group is installed evidence. The supporting rows launched no installed
application and no device WebView; the blocked rows record that nothing ran. A
blocked row never becomes `pass` by editing it: an executed installed run is a
new reviewed row, or an explicit re-pinned policy change in the checker tests.

**Application id rename (2026-12-24).** The id changed from `com.paolosantucci.minima` to `io.github.paolosantucci.minima`. `scripts/check-evidence.mjs` now accepts both in `native.appId`: existing rows and the preflight reports under `native/` are bound to historical commits and artifact digests so they keep the id they were recorded with; new rows use the new id. The one exception is the artifact of `native-flatpak-three-grants` (a `source-review` row at `a65cdb2`): the checker requires the artifact to resolve to a repository file, so its `ref` follows the renamed manifest (`packaging/flatpak/io.github.paolosantucci.minima.yml`) and its `sha256` was re-pinned to the renamed file. The row's content (three grants) and commit are unchanged; the old manifest's digest was `60d16b3dc4579a8cc976f5920a4de841fb67eeb15ed3a137a9c072c4cc78d428`. The checker tests pin both and reject any other id.

**Linux application id (2026-12-29).** The id of the Flatpak alone changed again, from `io.github.paolosantucci.minima` to `io.github.paolo_santucci.minima`, the form Flathub asks for. The checker takes the id of the row's target: a new `flatpak` row uses the new id, `android` and `ios` rows keep `io.github.paolosantucci.minima`, and rows recorded under an earlier id of their target stay valid. As before, the artifact of `native-flatpak-three-grants` follows the renamed manifest and its `sha256` was re-pinned; the grants are unchanged and the old digest was `67f27189c3536c9cb77145d573523e95ee24849beb4677ba86f1bdd9429a2343`.
`AC-01`–`AC-08` and `AC-14` stay `open` with `closing: []`, and `MC-03` and
`G1`–`G7` stay open. Only an observed `verified-release`/`release` pass with a package
digest, a null blocker and all eight native steps passed can close one.

## V preparation documentation row

The V preparation work (runbook, two-device checklist, native-smoke annex,
Flatpak README and this register policy) is documentation. The checker test
allows one reviewed row for it under the non-`m5-` prefix `v-prep-`, only as
`landed-component`/`source-review`, provider `n/a`, with a 64-hex artifact digest
computed from a repository file and a 40-hex commit that really contains it.

**Debt (OQ-16):** that work is not yet committed, so no stable commit and no
verified artifact digest exist. There is therefore no `v-prep-` row in the register;
a placeholder commit or digest would be a fabricated record and is refused. The
row is added, once, after the V preparation commit exists and its artifact
digest has been computed from that commit. Until then the register's silence is
not a pass.

## Pending checks (not evidence)

These checks were not run and have no row. They are recorded here so the
register's silence is not read as a pass:

| Check | Environment reason |
| --- | --- |
| Secret Service live round trip | This container has no session D-Bus and no Secret Service daemon; only the typed-unavailable and error-mapping paths executed. |
| Flatpak sandbox behaviour | No `flatpak` or `flatpak-builder` is installed on this host; no bundle was built or launched. |
| iOS and Android compilation and devices | No Xcode, iOS simulator, Android SDK/NDK, emulator or device is available here; the plist and the Android fragment were reviewed as source only. |
| Live Dropbox and WebDAV validation | Requires owner-gated provider credentials and an owned test folder; no live provider request was made. |
| Any check beyond hosted-runner automation | The branch is pushed at `95f24e7` and its runs succeeded there — CI [49024789516](https://github.com/paolo-santucci/minima/actions/runs/49024789516) (`push`), CI [49024810163](https://github.com/paolo-santucci/minima/actions/runs/49024810163) (`pull_request`) and Container image [49024810165](https://github.com/paolo-santucci/minima/actions/runs/49024810165) (`pull_request`) — but those exercise the hosted-runner containers only: no installed runtime, sandbox, credential-store, device or live-provider check ran. |

These checks are owner-blocked V prerequisites. None has been run and none has a row:

| Check | Owner-blocked prerequisite |
| --- | --- |
| Installed iOS, Android and Flatpak runs | Hosts and the device matrix (macOS with Xcode, Android SDK/NDK, a Flatpak host), plus the provider and store accounts the lanes need. |
| Dropbox build key | `MINIMA_DROPBOX_APP_KEY` is supplied by the owner at build time; its value is never written to the repository, a log or this register. |
| Flatpak launcher icon and picker label | Observed only on an installed Flatpak. |
| Two-device synchronization (UT-1) | Two owned devices and an owned test folder; `docs/two-device-sync-checklist.md` is `Status: not run` and a filled checklist is not evidence. |
| M5 runbook execution | Every scenario in `docs/evidence/runbooks/m5-installed-runtime.md` on an installed package. |
| Device screen-reader walks | A physical or installed environment with VoiceOver, TalkBack and Orca. |
| Device measurements | Measured on target devices; the Linux proposal is not a device measurement. |
| Hostile-EPUB inventory (AC-14) | Supplied and approved by the owner; no fixture path exists yet. |

No installed smoke has passed on any lane. `MC-03` remains unsatisfied and
`G1`–`G7` stay open with empty `closing`.

## Adding a reviewed artifact

1. Choose a stable evidence ID (`<what>-<platform/run>`), never an index.
2. Pick the correct `tier`/`environment` pair and disposition. An executed
   installed smoke is `product-wiring`/`installed-native-smoke`; a build log, a
   test run, or a browser simulation is a lower tier.
3. Reference an immutable artifact: a repository-relative file that will be
   committed, or an exact numeric GitHub run/artifact URL, commit URL or content
   digest. Do not link a branch, tag or `latest` page.
4. Fill the full tested commit, the observed runtime (or `unknown: <reason>`),
   and `provider`. Fill `blocker` for a blocked row or `native` for an installed
   row; use `null` for the others.
5. Attach the row to the obligations it advances through `supporting`. Keep
   `closing` empty unless a later reviewed policy allows release-tier closure;
   in M1 every gate stays open.
6. Run `node scripts/check-evidence.mjs` and commit the register with the
   artifact.

## Files a clean checkout must contain

The register is only valid against files that ship in the repository. It
references, directly or by declared digest:

- `docs/Minima-Specification.md` (MIN-SPEC-001 obligation sources)
- `docs/specs/lp-20261212-implement-minima-specification-spec.md` (parent spec
  obligation sources and exclusion reasons)
- `docs/specs/sp-20261212-locked-baseline-native-bring-up-assessment/evidence-review.md`
- `docs/specs/sp-20261212-locked-baseline-native-bring-up-assessment/native-review.md`
- `docs/evidence/native/android-preflight.json` (blocked Android row artifact)
- `docs/evidence/native/ios-preflight.json` (blocked iOS row artifact)
- `docs/evidence/native/flatpak-preflight.json` (blocked Flatpak row artifact)
- `tests/fixtures/native-smoke/minima-smoke.epub` (the declared
  `native.fixtureSha256`; regenerating it changes that digest)
- `scripts/check-evidence.mjs` (the validator this register is checked with)

The milestone rows additionally reference these committed sources:
`src-tauri/src/sync_http.rs`, `src-tauri/src/sync_provider.rs`,
`src-tauri/src/sync_secret.rs`, `src-tauri/src/sync_auth/core.rs`,
`src-tauri/src/sync_auth.rs`, `src-tauri/src/sync_verify.rs`,
`packaging/flatpak/io.github.paolo_santucci.minima.yml`, `src-tauri/Info.ios.plist`,
`src-tauri/capabilities/default.json` and `scripts/native-config.test.mjs`.

The M3 rows add `src-tauri/src/sync_foreground.rs`,
`src/lib/sync/foreground-session.ts`, `src/lib/sync/foreground-status.ts`,
`scripts/check-evidence.test.mjs` and the textual
`docs/evidence/reports/m3-foreground-sync.md`.

The M4 rows add `src-tauri/src/materialization_store.rs` and the textual
`docs/evidence/reports/m4-materialization.md`.

The M5 rows add the textual `docs/evidence/runbooks/m5-installed-runtime.md`,
`docs/evidence/reports/m5-reader-files.md` and the deterministic fixture
`tests/fixtures/native-smoke/minima-smoke.epub` (SHA-256
`36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46`). The V preparation
artifacts (`docs/two-device-sync-checklist.md`, `docs/native-smoke.md`, `packaging/flatpak/README.md`) join the
list when the `v-prep-` row is added (see above); none is listed as a register
artifact today.

The CI run reference is an immutable GitHub Actions run URL and needs no local
file.
