# Development

Reference environment: Fedora with Git, Node.js 22+, npm and stable Rust. Install
the Tauri 2 platform prerequisites from
https://v2.tauri.app/start/prerequisites/ before building the native shell.
Alternatively, the development container (Ubuntu 24.04, like CI) has all of it:
see [CONTAINER.md](../CONTAINER.md).

## Locked install

`package-lock.json` and `src-tauri/Cargo.lock` are committed and authoritative:
install with `npm ci` and fetch crates with `--locked`, never with an unlocked
install. The pinned Foliate engine (`johnfactotum/foliate-js` revision
`78914aef4466eb960965702401634c2cb348e9b1`, archive SHA-256
`4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38`) is never
downloaded by npm: the postinstall reads an explicit archive named by
`MINIMA_FOLIATE_SOURCE`, verifies that digest and prepares `vendor/foliate-js`.
The provenance and inspection notes are in
[docs/evidence/reports/foliate-source.md](evidence/reports/foliate-source.md).

Provision the archive once and verify it before use:

```sh
revision=78914aef4466eb960965702401634c2cb348e9b1
sha256=4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38
archive="$HOME/.cache/minima/foliate.tar.gz"
mkdir -p "$(dirname "$archive")"
curl --fail --silent --show-error --location \
  "https://codeload.github.com/johnfactotum/foliate-js/tar.gz/$revision" \
  --output "$archive"
printf '%s  %s\n' "$sha256" "$archive" | sha256sum --check --strict
```

Then install, check and build:

```sh
MINIMA_FOLIATE_SOURCE="$HOME/.cache/minima/foliate.tar.gz" npm ci
npm run check
npm test
npm run build
npm run dev                                      # browser preview
npm run tauri -- dev                             # desktop shell
cargo fetch --manifest-path src-tauri/Cargo.toml --locked
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
```

Browser tests: `npx playwright install --with-deps chromium webkit` once, then
`npx playwright test` (or `npm run test:e2e`). Repository tooling and the
evidence register are checked with `npm run test:tooling` and
`npm run check:evidence` (`scripts/check-evidence.mjs`); the register contract is
described in [docs/evidence/README.md](evidence/README.md).

A build can set the Dropbox app key to the public client identifier in
`VITE_MINIMA_DROPBOX_APP_KEY` (trimmed; absent or blank shows the manual field).
When set, the setup form uses it without showing the app key field. The frontend
bundle embeds it; never commit the value, put it in the development image or log
it. The GitHub `Flatpak bundle` workflow supplies it from the
`MINIMA_DROPBOX_APP_KEY` repository secret.

## Local release path

Build an unbundled binary from the tracked lock:

```sh
npm run tauri -- build --no-bundle -- --locked              # release binary
npm run tauri -- build --debug --no-bundle -- --locked      # debug binary
```

`--no-bundle` skips installers and system packages; packaging is owned by a
separate release task. The arguments after `--` reach Cargo, so `--locked`
makes the build fail instead of resolving a different crate tree.

## Continuous integration

The `CI` workflow ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) runs
the checks above on every pull request, with the browser tests split in shards.
WebKit has more shards than Chromium because it is about twice as slow. The
browser jobs run in the official Playwright image, which must have the version of
`@playwright/test` in `package-lock.json`: change both together.

The same files are not tested twice. When every job of a pull request passes,
the run keeps an artifact named `ci-validated-<tree>`, after the Git tree it
tested (the pull request merged into `main`). A push to `main` looks for the
artifact of its own tree with `scripts/find-validated-tree.mjs` and, when it
finds one from a successful pull request run of this repository, skips the jobs
and names that run in the log. If `main` moved after the pull request was
tested, the tree differs and CI runs in full; so it does when the lookup fails.

The `Flatpak bundle` workflow runs on every push to `main`, and on pull requests
only when they change the packaging, a lockfile or the build configuration. A
build of `main` also replaces the [public beta](../packaging/flatpak/README.md#the-public-beta). For
a bundle of any other branch, start it by hand:

```sh
gh workflow run flatpak.yml --ref <branch>
```

## Native lanes

The three installed lanes are adapters on a prepared host, not part of `npm ci`
or the container image. They share the canonical tested commit
`MINIMA_NATIVE_COMMIT` (a full 40-hex SHA, no positional or `HEAD` fallback) and
take an action plus a fresh output directory:

```sh
MINIMA_NATIVE_COMMIT=<40-hex> MINIMA_FOLIATE_SOURCE=<archive> \
  scripts/native/android.sh <preflight|generate|build|install|launch> <fresh-output-dir>
MINIMA_NATIVE_COMMIT=<40-hex> MINIMA_FOLIATE_SOURCE=<archive> \
  scripts/native/ios.sh <preflight|generate|build|install|launch> <fresh-output-dir>
MINIMA_NATIVE_COMMIT=<40-hex> scripts/native/flatpak.sh \
  <preflight|generate|build|install|launch> <fresh-output-dir>
```

- **Android** (`scripts/native/android.sh`) needs a prepared host with a JDK, the
  Android SDK and NDK, `adb`, an emulator and accepted licences; install and
  launch also read `MINIMA_ANDROID_SERIAL` (a disposable `emulator-N` serial).
- **iOS** (`scripts/native/ios.sh`) needs macOS on Apple Silicon with Xcode,
  XcodeGen, CocoaPods and an iOS simulator runtime; install and launch read
  `MINIMA_IOS_UDID` (a booted disposable simulator). It never signs.
- **Flatpak** (`scripts/native/flatpak.sh`) needs `flatpak` and
  `flatpak-builder` on Fedora x86_64, the pinned `org.gnome.Platform//51` and
  SDK, clean `MINIMA_NPM_CACHE`/`MINIMA_CARGO_CACHE` roots, and a disposable
  `MINIMA_FLATPAK_PROFILE`; install and launch consume the explicit
  `MINIMA_FLATPAK_BUNDLE` produced by build. The Flatpak build downloads
  nothing. Details:
  [packaging/flatpak/README.md](../packaging/flatpak/README.md).

The Android launcher icons are tracked in `src-tauri/icons/android`, and
`android.sh generate` copies them over the generated template's. After changing
the brand marks (`minima-washi.svg` and `minima-washi-foreground.svg`),
regenerate them from an empty directory outside the checkout and replace the
tracked directory with the `android` output:

```sh
repo=$PWD; out=$(mktemp -d)
(cd "$out" && "$repo/node_modules/.bin/tauri" icon "$repo/src-tauri/icons/android-icon.json" -o "$out")
```

`MINIMA_NATIVE_COMMIT` is the shared input; `MINIMA_FLATPAK_REPO` names the
checkout that contains it. Each action takes its own fresh output directory.
Exit 0 means the requested action succeeded, 1 an execution failure and 2 a
blocked prerequisite or invalid invocation. A successful build, install or
launch is **not** installed smoke: the evidence stays `pending` until an
operator runs the import, open, navigate, reopen and SQLite observations of
[docs/native-smoke.md](native-smoke.md) against the installed application. The
`Native smoke` workflow
([.github/workflows/native-smoke.yml](../.github/workflows/native-smoke.yml))
only dispatches from `main` for the exact `github.sha` and runs the adapters on
the dedicated, owner-prepared self-hosted runners (`inspect` runs preflight,
`automate` runs the full chain); it never writes an operator observation and
never edits the register.

The `Device preview` workflow
([.github/workflows/device-preview.yml](../.github/workflows/device-preview.yml))
is a separate tool for looking at a build without a prepared host, for example
from a coding agent's cloud session. On GitHub-hosted runners it calls the same
adapters (generate, build, install, launch) for the Android emulator, inside
the development image, and for an iOS simulator on macOS, then runs one
[Maestro](https://maestro.dev) flow from `.maestro/` and keeps the screenshots,
the view hierarchy, the Maestro report and the lane logs as an artifact. It
also prints the screenshots to the job log as base64, for a session whose
network cannot reach the artifact store. The emulator, simulator and Maestro
steps are the pinned actions of
[common-device-preview](https://github.com/paolo-santucci/common-device-preview);
minima keeps the hooks in `device-preview/` that call the adapters:

```sh
gh workflow run device-preview.yml --ref <branch> -f target=both -f flow=.maestro/preview.yaml
```

Dispatch needs the workflow on `main`; pull requests that change the workflow,
a hook or the default flow (`.maestro/preview.yaml`) run it too, always with the
default flow: dispatch any other flow you change. A preview is not evidence: a green run says only that the
flow's own steps held on a hosted emulator or simulator. It is **not**
the smoke of [docs/native-smoke.md](native-smoke.md), it records no operator
observation and it never edits the register.

The `Store release` workflow uploads signed builds to TestFlight and to the Play
internal and closed testing tracks; see [store-release.md](store-release.md).

### Runs without a runner

GitHub cancels a job that finds no free runner, mostly on macOS, and marks the
run as failed although it never started. The job then has an annotation that
begins with "The job was not acquired by Runner". The `Rerun unacquired runs`
workflow
([.github/workflows/rerun-unacquired-runs.yml](../.github/workflows/rerun-unacquired-runs.yml))
looks for such runs every 30 minutes and reruns their failed jobs. The rules are
in `scripts/rerun-unacquired-runs.mjs`:

- It examines the failed runs of the last 24 hours of `device-preview.yml`, the
  only workflow on hosted macOS runners that cannot publish. A workflow that
  gains a macOS job must join the `WORKFLOWS` list unless it can publish; a
  tooling test checks it.
- Every unsuccessful job, skipped ones aside, must have that annotation. One job
  that failed for another reason leaves the whole run alone.
- The commit must still be the head of its open pull request or, for other
  events, of its branch, with no newer run of the workflow for the same ref
  (rerunning the older one would cancel it).
- A run is rerun at most three times.
- A run that can publish is never rerun: not one started from a version tag, nor
  `container.yml`, which publishes the development image, nor
  `store-release.yml`, which uploads to the stores. `native-smoke.yml` is
  left out too: it uses the owner's own runners and an operator starts it.

The log says for each run whether it was rerun or why it was skipped. By hand
the workflow only reports, unless `dry_run` is cleared:

```sh
gh workflow run rerun-unacquired-runs.yml                    # report only
gh workflow run rerun-unacquired-runs.yml -f dry_run=false   # rerun
GITHUB_REPOSITORY=paolo-santucci/minima node scripts/rerun-unacquired-runs.mjs   # report, from a checkout
```

This host cannot run any of them: it has no JDK, Android SDK, `adb` or
emulator, no Xcode, no Flatpak or Flatpak Builder and no Docker or Podman. The
three lanes are therefore **blocked**, no installed smoke has passed, `MC-03`
stays open and `G1`–`G7` stay open. The blocked observations, with the raw
preflight reports behind them, are recorded in
[docs/evidence/register.json](evidence/register.json).

## Synchronization validation levels

The native trust boundary is validated here only at the levels that can run in
this container:

- **Linux library tests**:
  `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` compiles the
  real credential port, the PKCE/loopback core, the provider store and
  lifecycle, the request gate and the verification probe, and drives them with
  injected backends, clocks and senders, the loopback flow tests and a
  `tiny_http` fixture server. No browser, session bus or real provider is
  contacted; the only sockets are loopback listeners the tests create.
- **Frontend**: `npm run check`, `npm test` and `npm run build` cover the
  credential-free settings adapter, the destination/credential validation and
  message map, and the panel.
- **Browser E2E**: `npm run test:e2e` exercises the panel against the simulated
  native mock. It is not a native run.
- **Repository tooling**: `npm run test:tooling` runs the capability/config,
  Android merge, Flatpak policy and documentation policy checks, and
  `npm run check:evidence` validates the evidence register.

The M3 foreground session is reachable as manual product wiring. Its validation is deterministic, not installed or live:

- `src/lib/sync/foreground-session.test.ts` and `src/lib/sync/foreground-status.test.ts` cover single-flight admission, cooperative cancellation, the nine-state derivation, the three separate outcomes and the configuration-scoped completion.
- Colocated tests in `src-tauri/src/sync_foreground.rs` cover trusted-caller binding, the prompt-free eligibility gate, admission coalescing, cancellation intent and conditional completion. The three commands are `acquire_sync_session`, `cancel_sync_run` and `finish_sync_run`, registered once in `src-tauri/src/lib.rs`.
- `e2e/foreground-sync.spec.ts` exercises the library-owned run, the restart watermark and the offline, conflict and error states against the simulated native mock in Chromium and WebKit; it is not a native run.
- The locked Rust library command above compiles and drives the foreground module with injected credential backends and scripted providers.

No timer, scheduler or startup synchronization exists: the action is the explicit "Synchronize now" control. Startup reads the credential-free settings snapshot without prompting or starting provider traffic. Prompt-free acquisition is implemented for the Linux Secret Service, the Android Keystore and the iOS Keychain; macOS and every other target keep the foreground path disabled with `runtime-unavailable` or the descriptive `secure-storage-unavailable` instead of prompting. No installed application, real keyring session, mobile device or live provider has exercised the path, so M3 evidence stays `product-wiring`/`landed-component` with `provider: n/a`; installed smoke and live providers remain in the pending lanes below.

### M4 materialization

M4 adds explicit download, eviction, removal, review and resume actions. Its validation is deterministic (`landed-component`/`product-wiring`):

- `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` covers the schema migration (`content_store.rs`), the guarded transactions (`materialization_store.rs`), leases (`reader_lease.rs`), the preflight (`epub_preflight.rs`) and recoverability verification with scripted senders (`sync_http.rs`).
- `npm test` includes, under `src/lib/sync/`, `materialization-contract.test.ts`, `materialization-session.test.ts`, `annotation-review.test.ts`, `resume-review.test.ts`, `content-lifecycle.test.ts`, `publication-read.test.ts`, `native-repository.test.ts`, `native-wire.test.ts` and `foreground-projection.test.ts`.
- `native-wire.test.ts` and the handler tests in `src-tauri/src/lib.rs` share `src-tauri/src/m4_wire_fixtures.json`: the first pins the arguments the adapter sends for the M4 commands, the second drive the registered Rust handlers with the same payloads.
- `npm run check` and `npm run build`, then `npm run test:e2e`: `e2e/materialization-lifecycle.spec.ts`, `e2e/materialization-reviews.spec.ts` and `e2e/foreground-projection.spec.ts` run against the simulated native mock, not Rust.
- `npm run test:tooling` checks this documentation policy.

These commands say nothing about an installed application or a device: M4 installed smoke and physical-device runs are pending, and live providers have not been exercised.

The following are **pending**, with the environment reason:

- **Secret Service round trip**: this container has no session D-Bus and no
  Secret Service daemon, so `store`, `load` and `delete` run only against the
  injected backend. The Linux branch compiles but is never exercised against a
  real keyring.
- **Flatpak sandbox**: no `flatpak` or `flatpak-builder` host is available, so
  the network, session-bus and `org.freedesktop.secrets` grants are validated
  by policy test only.
- **Mobile compile and devices**: no Android SDK/NDK or Xcode is present, so the
  mobile credential backends and the `minima://oauth` callback are built and
  looked at only by the `Device preview` workflow (`.maestro/sync-setup.yaml`),
  on an emulator and a simulator. No physical device has run them.
- **Live providers**: Dropbox and WebDAV need owner-gated credentials and an
  owner-selected test folder. No live login, folder check or probe has been
  executed; the verification gate is proven only with scripted and
  loopback-fixture senders.

`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` is already red
across the repository on the inherited tree, so only the files a change touches
are formatted; a repo-wide formatting pass is not a gate this milestone
satisfies. The UI design canon
(`docs/canon/ui-design-bible.md`) is present and binding for UI work;
canon-token assertions for the Settings page live in
`src/lib/settings-page.policy.test.ts`.
