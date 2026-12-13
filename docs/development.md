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

## Local release path

Build an unbundled binary from the tracked lock:

```sh
npm run tauri -- build --no-bundle -- --locked              # release binary
npm run tauri -- build --debug --no-bundle -- --locked      # debug binary
```

`--no-bundle` skips installers and system packages; packaging is owned by a
separate release task. The arguments after `--` reach Cargo, so `--locked`
makes the build fail instead of resolving a different crate tree.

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

This host cannot run any of them: it has no JDK, Android SDK, `adb` or
emulator, no Xcode, no Flatpak or Flatpak Builder and no Docker or Podman. The
three lanes are therefore **blocked**, no installed smoke has passed, `MC-03`
stays open and `G1`–`G7` stay open. The blocked observations, with the raw
preflight reports behind them, are recorded in
[docs/evidence/register.json](evidence/register.json).
