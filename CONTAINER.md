# Development container

One image has everything needed to develop and test Minima on Linux: Node.js
22, stable Rust, the Tauri 2 Linux prerequisites (WebKitGTK 4.1 and
friends), the system libraries of Playwright's Chromium and WebKit, Xvfb and
D-Bus for headless runs, and the command-line tools. Your personal state (git
identity, GitHub login, caches, Playwright browsers) lives in your home
directory, not in the image, and a bootstrap script sets it up.

The image is published as **`ghcr.io/paolo-santucci/minima`**, built from
[`container/Containerfile`](container/Containerfile) following the
[common container rules](container/common/RULES.md). Android and iOS are not
initialised in the project yet, so the image has no mobile toolchain.

- [What is in the image](#what-is-in-the-image)
- [Get the image](#get-the-image)
- [Use it with airtight-box](#use-it-with-airtight-box) (recommended for agents)
- [Use it with Podman](#use-it-with-podman)
- [Use it with Docker](#use-it-with-docker)
- [Cloud](#cloud) (Claude Code cloud sessions)
- [Bootstrap](#bootstrap)
- [Smoke tests](#smoke-tests)
- [Locked dependencies and the Foliate source](#locked-dependencies-and-the-foliate-source)
- [Daily work](#daily-work)
- [Native lanes](#native-lanes)
- [Android](#android)
- [Flatpak](#flatpak)
- [Desktop shell and GUI](#desktop-shell-and-gui)
- [Build the image locally](#build-the-image-locally)
- [How CI builds and publishes the image](#how-ci-builds-and-publishes-the-image)
- [What the image does not contain](#what-the-image-does-not-contain)
- [Troubleshooting](#troubleshooting)
- [Changes: common container parts](#changes-common-container-parts)

## What is in the image

| Component | Details |
| --- | --- |
| Base | Ubuntu 24.04, `linux/amd64`: the CI runner, and a platform Playwright supports for WebKit (Fedora is not) |
| Node.js | The latest 22.x from nodejs.org, verified against the release's `SHASUMS256.txt`, in `/opt/node` |
| Rust | Stable through rustup in `/opt/rustup` (proxies in `/opt/cargo/bin`), with rustfmt and Clippy. `CARGO_HOME` stays `~/.cargo`, so the crate cache and `cargo install` belong to you |
| Tauri 2 | `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `libssl-dev`, `build-essential`, `patchelf`, `pkg-config` (the list in `ci.yml`) |
| Playwright | The system libraries Chromium and WebKit need, installed by `playwright install-deps`. The browsers themselves match the `@playwright/test` version npm resolves, so the bootstrap installs them per checkout |
| Headless | Xvfb (`xvfb-run`), D-Bus (`dbus-run-session`), `wayland-info`, DejaVu fonts |
| Android | JDK 17 (`/usr/lib/jvm/java-17`), the Rust targets of the four Android ABIs (`aarch64-linux-android`, `armv7-linux-androideabi`, `i686-linux-android`, `x86_64-linux-android`), the libraries the headless emulator loads and `android-headless`. The SDK, NDK, emulator and system image are installed into your home by the bootstrap (their licence forbids shipping them) |
| Tools | `git`, `git-filter-repo`, `gh` (from GitHub's apt repository), `vim`, `ripgrep` (`rg`), `just`, `shellcheck`, `jq`, `python3` (for `scripts/sync-probe.py`), `curl`, `wget`, `openssh-client`, `bash-completion` |
| Seeds | An npm cache for the tree `package-lock.json` pins (`/opt/npm-cache-seed`) and a crate cache for `src-tauri/Cargo.lock` (`/opt/cargo-seed`); the bootstrap copies them into `~/.npm` and `~/.cargo` |
| User | `dev`, uid/gid 1000, **no sudo** |
| Helpers | `minima-bootstrap`, `minima-smoke-test`, `android-headless` (the headless emulator) |

The repository commits `package-lock.json` and `src-tauri/Cargo.lock`, so the
image seeds resolve exactly those trees — `npm ci` in the Containerfile and
`cargo fetch --locked` for `src-tauri` — and `minima-bootstrap` installs them
the same way. The Node.js and Rust toolchains themselves still follow the
latest 22.x and stable releases; the seeds only save downloads. The Foliate
engine is not in the image and is never fetched by it: the bootstrap prepares
it in each checkout from an explicit, verified archive (see [Locked
dependencies and the Foliate source](#locked-dependencies-and-the-foliate-source)).

Environment: `RUSTUP_HOME` and `JAVA_HOME` are set and `PATH` has Node.js
and the rustup proxies. `/etc/profile.d/10-minima.sh`, read by login shells
and by interactive bash, adds `~/.cargo/bin`, sets `ANDROID_HOME`
(`~/Android/Sdk`), `ANDROID_SDK_ROOT` and `NDK_HOME` (the NDK the Android lane
pins) and puts the SDK's `cmdline-tools`, `platform-tools` and `emulator` on
`PATH`, and restores the rest for shells that do not inherit the image
environment (`su -`, SSH, some terminal integrations).

## Get the image

```bash
podman pull ghcr.io/paolo-santucci/minima:latest
```

Tags: `latest` (default branch), `sha-<commit>` (every published build) and
`YYYYMMDD` (weekly rebuild). If the pull is denied, the GHCR package is still
private: make it public in the package settings, or `podman login ghcr.io`
with a token that can read packages. To build the image yourself, see
[Build the image locally](#build-the-image-locally).

## Use it with airtight-box

[airtight-box](https://github.com/paolo-santucci/airtight-box) runs the image
as a persistent rootless Podman container with its own home, no access to
your real home, and SELinux enforcing. It is the recommended way to let coding
agents work on Minima.

```bash
airtight-box minima --image ghcr.io/paolo-santucci/minima:latest \
    --home-mode shared --gpu auto --gui wayland \
    --pids 4096 --memory 8g

airtight-box --enter minima
# The box home is ~/airtight-home/minima on the host. Download and verify the
# archive there (commands in "Locked dependencies and the Foliate source"), or
# copy it from the host into that directory, then:
MINIMA_FOLIATE_SOURCE="$HOME/.cache/minima/foliate.tar.gz" \
    minima-bootstrap --clone         # clones into ~/minima, then sets everything up
cd ~/minima
npm test
npm run tauri -- dev             # the desktop shell, on your desktop
```

- **Foliate source:** the archive lives inside the box home, so it needs no
  extra mount and no SELinux relabel. The bootstrap never downloads it and
  fails with `MISSING_FOLIATE_SOURCE` if the variable or the file is absent.
- **Home:** `/home/minima` inside the container, `~/airtight-home/minima` on
  the host. With `--home-mode shared` you can open the checkout from the host
  as your own files. The image's `dev` account is renamed after the box
  (`minima`), like its home.
- **GUI:** `--gui wayland` lets the Tauri window open on your desktop. It
  needs the airtight-box SELinux domain, installed once (see the airtight-box
  README). Without it, use `--gui none`: the browser preview, the unit tests
  and the Playwright tests all run headless.
- **Root:** there is no sudo. Run administrative commands from the host with
  `airtight-box --root-run minima COMMAND` (create the box with `--packages`
  if you need `apt-get`).
- **Updating the image:** pull the new image, remove the container and create
  it again with the same command. The home is kept; run `minima-bootstrap`
  again, it only changes what is missing.

## Use it with Podman

Rootless Podman, with your checkout on the host mounted into the container:

```bash
cd ~/src/minima                          # your checkout on the host
podman run -d --name minima \
    --userns=keep-id:uid=1000,gid=1000 \
    -v "$PWD":/workspace:Z \
    -v minima-home:/home/dev \
    -v "$HOME/.cache/minima/foliate.tar.gz:/opt/minima/foliate.tar.gz:ro,Z" \
    -e MINIMA_FOLIATE_SOURCE=/opt/minima/foliate.tar.gz \
    -p 127.0.0.1:1420:1420 -p 127.0.0.1:4173:4173 \
    --memory 8g --pids-limit 4096 \
    ghcr.io/paolo-santucci/minima:latest sleep infinity

podman exec -it minima bash -l
minima-bootstrap
```

What each option does:

| Option | Why |
| --- | --- |
| `--userns=keep-id:uid=1000,gid=1000` | Maps your host user onto `dev`, whatever your host uid, so the checkout is writable and new files belong to you |
| `-v "$PWD":/workspace:Z` | The checkout. `:Z` gives it a private SELinux label for this container, so SELinux stays on (do not use `--security-opt label=disable`). Use `:Z` only on your own project directories, never on your home |
| `-v minima-home:/home/dev` | A named volume for the home: npm and crate caches, Playwright browsers, git configuration and GitHub login survive a new container |
| `-v "$HOME/.cache/minima/foliate.tar.gz:/opt/minima/foliate.tar.gz:ro,Z"` | The verified Foliate archive, read-only. `Z` relabels only that file for this container (drop it on hosts without SELinux); the bootstrap fails closed with `MISSING_FOLIATE_SOURCE` without it |
| `-e MINIMA_FOLIATE_SOURCE=/opt/minima/foliate.tar.gz` | Names the mounted archive; `npm ci` inherits it and verifies the pinned digest |
| `-p 127.0.0.1:1420:1420 -p 127.0.0.1:4173:4173` | Optional: the Vite dev server (`npm run dev -- --host 0.0.0.0`) and `vite preview`, reachable from a browser on the host only |
| `--memory`, `--pids-limit` | Compiling Tauri and running two browsers need room; the pids limit counts threads |

For GPU rendering add `--device /dev/dri`. For a one-off shell instead of a
long-running container:

```bash
podman run -it --rm --userns=keep-id:uid=1000,gid=1000 \
    -v "$PWD":/workspace:Z -v minima-home:/home/dev \
    -v "$HOME/.cache/minima/foliate.tar.gz:/opt/minima/foliate.tar.gz:ro,Z" \
    -e MINIMA_FOLIATE_SOURCE=/opt/minima/foliate.tar.gz \
    ghcr.io/paolo-santucci/minima:latest
```

Root commands: `podman exec --user root minima apt-get install -y PACKAGE`.
Changes made this way stay in that container only; add lasting packages to
the Containerfile.

## Use it with Docker

The image works with Docker as well, on Linux:

```bash
docker run -it --rm -v "$PWD":/workspace -v minima-home:/home/dev \
    -v "$HOME/.cache/minima/foliate.tar.gz:/opt/minima/foliate.tar.gz:ro" \
    -e MINIMA_FOLIATE_SOURCE=/opt/minima/foliate.tar.gz \
    ghcr.io/paolo-santucci/minima:latest
```

The development user is uid 1000: the checkout must be writable by uid 1000
(or pass `--user "$(id -u):$(id -g)"`), and the archive must be world-readable
(`chmod 0444`). Docker on an SELinux host needs `:ro,Z` on the archive file,
the same as Podman.

## Cloud

A Claude Code cloud session runs as root in a disposable virtual machine with
Docker and no `/dev/kvm`. Its HTTPS traffic goes through a proxy on the
machine's loopback, signed by a session certificate. The container needs both.

The cloud environment must allow the package managers, plus these hosts:

| Host | Needed for |
| --- | --- |
| `pkg-containers.githubusercontent.com` | The image layers from GHCR |
| `cdn.playwright.dev` | The Playwright browsers |
| `dl.google.com` | The Android command-line tools and, after the licences, the SDK |

Start Docker if it is off, and pull the image if it is missing:

```bash
docker info >/dev/null 2>&1 || (dockerd >/tmp/dockerd.log 2>&1 &)
for _ in $(seq 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
image=ghcr.io/paolo-santucci/minima:latest
docker image inspect "$image" >/dev/null 2>&1 || docker pull "$image"
```

The environment's setup script can run the same lines, so that new sessions
find the image ready. Download and verify the archive as in [Locked
dependencies and the Foliate source](#locked-dependencies-and-the-foliate-source),
then, from the checkout:

```bash
chown -R 1000:1000 "$PWD"                          # dev, the image's user
git config --global --add safe.directory "$PWD"    # root's git, outside the container

ca=/opt/minima/ca-bundle.crt
docker run -d --init --name minima --network host \
    -v "$PWD":/workspace -w /workspace \
    -v minima-home:/home/dev \
    -v "$HOME/.cache/minima/foliate.tar.gz:/opt/minima/foliate.tar.gz:ro" \
    -e MINIMA_FOLIATE_SOURCE=/opt/minima/foliate.tar.gz \
    -v "$SSL_CERT_FILE:$ca:ro" \
    -e HTTPS_PROXY -e https_proxy -e NO_PROXY -e no_proxy \
    -e SSL_CERT_FILE="$ca" -e NODE_EXTRA_CA_CERTS="$ca" \
    -e CURL_CA_BUNDLE="$ca" -e CARGO_HTTP_CAINFO="$ca" \
    -e GIT_SSL_CAINFO="$ca" -e REQUESTS_CA_BUNDLE="$ca" \
    --memory 8g --pids-limit 4096 \
    ghcr.io/paolo-santucci/minima:latest sleep infinity

docker exec minima bash -lc 'minima-bootstrap --non-interactive --skip-smoke-test'
docker exec minima bash -lc 'minima-smoke-test --full'
```

- **Network:** `--network host` lets the container reach the proxy, which
  listens on the machine's `127.0.0.1`. It also makes `-p` unnecessary: Vite
  and `vite preview` answer on the machine's own ports.
- **Certificate:** the session's CA bundle is mounted read-only, and the
  variables point npm, Cargo, curl, git and Python at it. Never turn TLS
  verification off instead.
- **File ownership:** files that root creates in the checkout afterwards are
  not `dev`'s. Repeat the `chown` if a command in the container cannot write.
- **Android:** the bootstrap leaves the licences to the owner. Never add
  `--accept-android-licenses` unless they ask for it. Until then, the
  smoke test ends with status 1 and seven failures: `SDK licences`, the four
  SDK packages, `NDK_HOME` and the Android lane's preflight. Afterwards only
  the preflight still fails (`missing: emulator`), because the bootstrap does
  not install the emulator without `/dev/kvm`. Any other failure is a real
  problem.
- **Lifetime:** the machine is disposable, and so are the container and the
  `minima-home` volume. Commit and push what must be kept. When a
  session resumes on a restarted machine, Docker is off and the proxy has a
  new port: start Docker, `docker rm -f minima` and create the container
  again. The volume keeps the caches, the browsers and the Android SDK.
- **Time:** on 4 CPUs and 15 GB of memory the bootstrap took about 1 minute
  and `minima-smoke-test --full` about 13 minutes (2026-12-25). Run the
  smoke test in the background.

## Bootstrap

`minima-bootstrap` sets up what an image cannot carry, because it is personal
or belongs to one checkout. It never needs root and every step checks before
it changes anything, so you can run it again at any time.

| Step | What it does |
| --- | --- |
| git identity | Asks for `user.name` and `user.email` if they are missing; sets `init.defaultBranch=main` and `core.editor=vim` only when unset |
| GitHub CLI | Uses `GH_TOKEN`/`GITHUB_TOKEN` if set, otherwise runs `gh auth login` and `gh auth setup-git` |
| Checkout | Finds the checkout (current directory, `/workspace`, `~/minima`) or clones it with `--clone[=DIR]` |
| safe.directory | Marks the checkout safe only if git refuses it (owned by another uid) |
| Caches | Copies the image's npm and crate seeds into `~/.npm` and `~/.cargo` |
| Android SDK | Downloads the command-line tools into `~/Android/Sdk`, shows the Android SDK licences and, once you accept them, installs `platform-tools`, `platforms;android-37.0`, `build-tools;36.0.0` and `ndk;29.0.13846066` (what `scripts/native/android.sh` checks for) |
| Android emulator | With a usable `/dev/kvm`: the emulator, the `system-images;android-36;google_apis;x86_64` image and the AVD `minima-api36`. Without `/dev/kvm` it installs nothing and says how to get it |
| Project | `npm ci --prefer-offline` (from `package-lock.json`; its postinstall prepares the pinned Foliate engine in `vendor/` from `MINIMA_FOLIATE_SOURCE`), `npx playwright install chromium webkit` (into `~/.cache/ms-playwright`), `cargo fetch --manifest-path src-tauri/Cargo.toml --locked` |
| Smoke test | Runs `minima-smoke-test` at the level you choose |

```text
minima-bootstrap [options]
  --non-interactive    never prompt; steps that need input are reported instead
  --interactive        prompt even when stdin does not look like a terminal
  --repo DIR           the checkout
  --clone[=DIR]        clone the repository into DIR (default ~/minima)
  --skip-project-setup skip Minima's steps (caches, npm ci, the
                       Playwright browsers, the crates)
  --skip-smoke-test    do not run the smoke test at the end
  --smoke-level LEVEL  image | project | full  (default: image)
  --accept-android-licenses
                       accept the Android SDK licences without showing them
                       (only once you have read them)
  --skip-android-sdk   do not install or update the Android SDK
  --skip-android-emulator
                       do not install the headless emulator
```

It ends with a summary of what is still to do by hand and exits with status 1
if anything failed. `MINIMA_FOLIATE_SOURCE` is required by the project steps:
without it the bootstrap records `MISSING_FOLIATE_SOURCE` and skips the
dependency install instead of reusing an old `vendor/foliate-js`.

## Smoke tests

`minima-smoke-test` checks that the environment is healthy. It runs every
check and reports all problems at once; warnings do not fail the run.

| Level | Checks |
| --- | --- |
| *(default)* image | Non-root user, writable home, image environment, UTF-8 locale. `git`, `gh`, `git-filter-repo`, `vim`, `rg`, `just`, `curl`, `jq`, `shellcheck`, `python3`, `node`, `npm`, `npx`, `cargo`, `rustc`, `gcc`, `pkg-config`, `patchelf`, `xvfb-run`, `dbus-run-session`, each one found and the main ones exercised (commit, history rewrite, search, headless edit, a recipe, lint). Node.js is 22 and runs an ES module; rustfmt and Clippy are installed and `cargo` builds and runs a crate offline. `pkg-config` finds WebKitGTK 4.1, JavaScriptCore, libsoup 3, GTK 3, ayatana-appindicator, librsvg and OpenSSL, the libxdo headers are there, and `cc` compiles and links a WebKitGTK program. Xvfb and a private D-Bus start. The npm and crate seeds and their copies in your home. Android: JDK 17 compiles and runs a class, the four Android Rust targets, the SDK packages and `NDK_HOME`, the headless emulator (`-accel-check`, its libraries, the system image, the AVD). The Android SDK and emulator are warnings until the bootstrap ran; `/dev/kvm` is a warning, because it depends on how the container was created. Host: display, GPU render node, session bus (warnings when missing) |
| `--project` | Also: the checkout is readable by git and writable, `node_modules` and `vendor/foliate-js` are in place, then `npm run check`, `npm test`, `npm run build` and `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked` (the `ci.yml` jobs except Playwright and the audit), then `scripts/native/android.sh preflight` (it needs `MINIMA_FOLIATE_SOURCE`) |
| `--full` | Also: the Playwright browsers for the installed `@playwright/test` are present and `npx playwright test` passes on Chromium and WebKit |
| `--emulator` | With any level: boots the headless emulator, checks that it shows the screen in a screenshot and stops it (a few minutes, needs `/dev/kvm`) |
| `--skip-android` | With any level: does not check the Android SDK, `NDK_HOME`, the headless emulator and the Android lane preflight. For a container where the bootstrap ran with `--skip-android-sdk --skip-android-emulator`, for example because the SDK licences were not accepted. JDK 17 and the Android Rust targets, which the image ships, are still checked. It cannot be combined with `--emulator` |

```bash
minima-smoke-test              # the image, in seconds, offline
minima-smoke-test --project    # plus check, unit tests, builds
minima-smoke-test --full       # plus the end-to-end tests
minima-smoke-test --emulator   # plus a real boot of the headless emulator
minima-smoke-test --full --skip-android   # everything except the Android SDK, emulator and lane
```

## Locked dependencies and the Foliate source

Both dependency locks are committed and authoritative: `package-lock.json` and
`src-tauri/Cargo.lock`. The image and the bootstrap only ever install from them
(`npm ci`, `cargo fetch --locked`), and a Cargo lock that no longer matches the
manifest fails instead of resolving a new tree.

The Foliate engine is pinned to `johnfactotum/foliate-js` revision
`78914aef4466eb960965702401634c2cb348e9b1` with archive SHA-256
`4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38`; the
inspection and provenance are in
[docs/evidence/reports/foliate-source.md](docs/evidence/reports/foliate-source.md).
Prepare it once on the host, outside the image, and verify the digest before
any mount:

```bash
revision=78914aef4466eb960965702401634c2cb348e9b1
sha256=4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38
archive="$HOME/.cache/minima/foliate.tar.gz"
mkdir -p "$(dirname "$archive")"
curl --fail --silent --show-error --location \
  "https://codeload.github.com/johnfactotum/foliate-js/tar.gz/$revision" \
  --output "$archive"
printf '%s  %s\n' "$sha256" "$archive" | sha256sum --check --strict
chmod 0444 "$archive"
```

`chmod 0444` matters even for a read-only mount: the image's uid 1000 must be
able to read the file whatever the host umask. Pass the archive to a container
as a single-file, read-only mount and name it in `MINIMA_FOLIATE_SOURCE`, as in
the Podman, Docker and airtight-box examples above. `:Z` (or `:z`) relabels
only that file; do not relabel the checkout or your home, do not run the
container privileged and do not disable SELinux labels. The bootstrap rejects a
symlink, a directory or an unreadable path with `MISSING_FOLIATE_SOURCE`, and
`npm ci` verifies the digest again before preparing `vendor/foliate-js`.

## Daily work

The commands of [docs/development.md](docs/development.md) run unchanged
inside the container:

```bash
MINIMA_FOLIATE_SOURCE=/opt/minima/foliate.tar.gz npm ci   # locked install, Foliate prepared
npm run check
npm test
npm run build
npx playwright test
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
npm run tauri -- build --debug --no-bundle -- --locked   # local debug binary
npm run tauri -- build --no-bundle -- --locked           # local release binary
npm run dev                      # browser preview, http://127.0.0.1:1420
npm run tauri -- dev             # desktop shell (needs a display)
```

`--no-bundle` skips installers; the arguments after `--` reach Cargo, so
`--locked` keeps the tracked crate tree. To open the browser preview from the
host, start Vite with `npm run dev -- --host 0.0.0.0` in a Podman container
published with `-p 127.0.0.1:1420:1420`. `npm audit`, which `ci.yml` also runs,
works as well but depends on the advisory database of the day.

## Native lanes

The container runs the Android lane (see [Android](#android)); the Flatpak
is built by CI (see [Flatpak](#flatpak)); iOS needs macOS with Xcode. A
successful build or launch is not installed smoke. The three adapters share the
canonical full 40-hex tested commit `MINIMA_NATIVE_COMMIT`:

```sh
MINIMA_NATIVE_COMMIT=<40-hex> scripts/native/android.sh <action> <fresh-output-dir>
MINIMA_NATIVE_COMMIT=<40-hex> scripts/native/ios.sh <action> <fresh-output-dir>
MINIMA_NATIVE_COMMIT=<40-hex> scripts/native/flatpak.sh <action> <fresh-output-dir>
```

`<action>` is one of `preflight`, `generate`, `build`, `install` or `launch`.
Android needs a JDK, the Android SDK, `adb` and an emulator; iOS needs macOS
with Xcode; Flatpak needs `flatpak` and flatpak-builder, the pinned
`org.gnome.Platform//51` runtime and a disposable profile. The mobile adapters
also take `MINIMA_FOLIATE_SOURCE`, and install/launch read
`MINIMA_ANDROID_SERIAL` or `MINIMA_IOS_UDID`; Flatpak's install and launch read
`MINIMA_FLATPAK_BUNDLE` and `MINIMA_FLATPAK_PROFILE`. Instructions, exit codes
and the fresh-output rule are in [docs/development.md](docs/development.md),
[packaging/flatpak/README.md](packaging/flatpak/README.md) and
[docs/native-smoke.md](docs/native-smoke.md). The operator-only import, open,
navigate, reopen and SQLite observations are what turn a lane into evidence;
the automated actions leave the row `pending`, and the manual `Native smoke`
workflow runs only on the dedicated self-hosted runners. No installed smoke has
passed: Android, iOS and Flatpak are blocked in
[docs/evidence/register.json](docs/evidence/register.json).

## Android

The image has JDK 17 and the Android Rust targets; the bootstrap installs the
Android SDK, NDK and emulator into your home once you accept Google's
licences (they forbid shipping them in an image).

The image builds the APK and runs it on the headless emulator. The emulator
needs `/dev/kvm`:

| Tool | Option |
| --- | --- |
| airtight-box | `--kvm` |
| Podman, Docker | `--device /dev/kvm` |

Your user on the host must be able to read and write `/dev/kvm` (the `kvm`
group, or mode `0666` as on Fedora). Then, inside the container:

```bash
minima-bootstrap                       # shows the Android licences, then installs the SDK and the emulator
export MINIMA_NATIVE_COMMIT=$(git rev-parse HEAD)
out=$(mktemp -d -p "$PWD" .native-out.XXXXXX)   # every action wants a fresh directory
mkdir "$out/generate" "$out/build"
scripts/native/android.sh generate "$out/generate"
scripts/native/android.sh build "$out/build"    # the debug APK, x86_64
MINIMA_ANDROID_SERIAL=$(android-headless start) # boots minima-api36, prints emulator-5554
export MINIMA_ANDROID_SERIAL
mkdir "$out/install" "$out/launch"
scripts/native/android.sh install "$out/install"
scripts/native/android.sh launch "$out/launch"
android-headless screenshot /tmp/screen.png     # then look at the PNG
android-headless stop
```

`npm run tauri -- android build` works the same way: `JAVA_HOME`,
`ANDROID_HOME` and `NDK_HOME` are set by the image's profile. The emulator
renders in software; for one with a window and the GPU, use the
`android-dev-support` distrobox
([common-container](https://github.com/paolo-santucci/common-container/blob/main/docs/android-dev-support.md)).

The `Container image` workflow does all of this on every run: it builds the
APK, installs and launches it on the headless emulator and keeps a
screenshot (artifact `android-lane`).

## Flatpak

The container does not build the Flatpak: flatpak-builder builds inside a
bubblewrap sandbox, which a container can only offer with its seccomp and
`/proc` confinement relaxed. CI builds it instead: the `Flatpak bundle`
workflow (`.github/workflows/flatpak.yml`) runs `scripts/native/flatpak.sh`
on every push to `main`, on pull requests and on demand, and keeps
`io.github.paolosantucci.minima.flatpak` as the `minima-flatpak` artifact. To
download it and test it on your machine, in a disposable Flatpak profile:
[packaging/flatpak/README.md](packaging/flatpak/README.md#test-a-ci-build-on-your-machine).

## Desktop shell and GUI

`npm run tauri -- dev` opens a WebKitGTK window. With airtight-box `--gui
wayland` it appears on your desktop with SELinux still enforcing; plain Podman
cannot connect to your session's Wayland socket while SELinux is on, and
turning SELinux off for the container is not worth it. Without a display, use
the browser preview and the Playwright tests, which cover the reader flows on
Chromium and WebKit.

The native file dialogs (`tauri-plugin-dialog`) go through the XDG desktop
portal on the session bus; inside the container they need a session D-Bus
(`dbus-run-session`) and may fall back to the GTK dialog. Native IPC on real
devices and mobile builds remain outside the container (see
[docs/development.md](docs/development.md)).

## Build the image locally

The build context is the repository root, and the common parts come from the
`container/common` submodule:

```bash
git submodule update --init
podman build -f container/Containerfile -t minima .
```

Then use `localhost/minima` instead of `ghcr.io/paolo-santucci/minima:latest`
in the commands above. Build arguments:

| Argument | Default |
| --- | --- |
| `NODE_MAJOR` | `22` (the `node-version` of `ci.yml`) |

Only `package.json`, both lockfiles, `src-tauri/Cargo.toml`, the files in
`container/` and the common parts are sent to the build (`.dockerignore`, which
Podman reads too).

## How CI builds and publishes the image

`.github/workflows/container.yml`:

| Trigger | Builds and tests | Publishes |
| --- | --- | --- |
| Push to `main` touching `container/**`, `.dockerignore`, `.gitmodules` or the workflow | yes | `latest`, `sha-<commit>` |
| Pull request to `main` touching the same paths | yes | no |
| Weekly schedule (Monday 05:17 UTC): Ubuntu security fixes, new Node.js 22 and Rust releases | yes | `latest`, `sha-<commit>`, `YYYYMMDD` |
| Manual run (**Actions → Container image → Run workflow**) | yes | when run on `main` |

The image is the environment, not the application: a change to the sources,
to `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`,
`src-tauri/Cargo.lock`, `scripts/` or any other file outside the paths above
does not rebuild it. The seeds catch up at the weekly rebuild; until then the
bootstrap, npm and Cargo fetch what is missing.

Every run lints the scripts in `container/` with shellcheck (following the
common frameworks), provisions and verifies the pinned Foliate archive, mounts
it read-only for the bootstrap, executes the image smoke test, then the
bootstrap and the `--project` smoke test against the checkout. The image-level
smoke test needs no archive. A manual run can also tick *full_check* (the
Playwright tests). Nothing is published unless every step passes. Dependabot
(`.github/dependabot.yml`) opens a pull request when `container/common`
changes; the same workflow tests it.

## What the image does not contain

- **The Android SDK, NDK, emulator and system image:** their licence forbids
  redistribution, so the bootstrap installs them into your home after you
  accept it.
- **The Flatpak build tools:** CI builds the Flatpak (see [Flatpak](#flatpak)).
- **Xcode:** the iOS lane needs macOS.
- **The Foliate engine:** prepared per checkout from your verified archive, so
  the image carries neither the archive nor a cached engine.
- **Books and credentials:** only `package.json`, `src-tauri/Cargo.toml` and
  the container scripts enter the build. Use trusted EPUBs, as the PoC notes
  say.
- **Anything personal:** git identity, GitHub login, caches and browsers are
  created in your home by the bootstrap.
- **sudo:** the development user cannot become root. Root work goes through
  the host (`podman exec --user root`, `airtight-box --root-run`), so an agent
  working as the development user cannot either.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `denied` / `unauthorized` pulling the image | The GHCR package is still private: make it public, or `podman login ghcr.io` |
| `Permission denied` on `/workspace` | Rootless Podman: use `--userns=keep-id:uid=1000,gid=1000` and mount with `:Z` |
| `git` refuses the checkout (`dubious ownership`) | Run `minima-bootstrap` (marks it safe) |
| `vendor/foliate-js is missing` | Run `minima-bootstrap` with `MINIMA_FOLIATE_SOURCE` pointing at the verified archive; the postinstall never downloads it |
| `MISSING_FOLIATE_SOURCE` | The archive is absent, unreadable, a symlink or not mounted: prepare and verify it, mount it read-only and export `MINIMA_FOLIATE_SOURCE` |
| `npm ci` fails: the archive digest does not match | The archive is not the pinned revision: download `78914aef4466eb960965702401634c2cb348e9b1` again and verify `4878cd5f…5adf02f38` |
| `cargo fetch --locked failed` | The network is down or `src-tauri/Cargo.lock` is out of date: restore the committed lock, do not resolve an unlocked tree |
| A native lane report says `blocked` | Its `provenance.json` lists what is missing: run `minima-bootstrap` (Android SDK, after the licences), start the emulator for install and launch; Flatpak builds run in CI; iOS needs a Mac. A missing prerequisite is not a pass |
| `no /dev/kvm: the headless emulator cannot run here` | Create the container with `/dev/kvm` (airtight-box `--kvm`, `--device /dev/kvm`), then run `minima-bootstrap` again |
| The emulator boots, then dies with `Segmentation fault` (exit 139) | The emulator's own tcmalloc recursing with NVIDIA's driver, in a container given an NVIDIA GPU: `android-headless` preloads glibc's allocator against it; if you start `$ANDROID_HOME/emulator/emulator` yourself, put `LD_PRELOAD=/lib/x86_64-linux-gnu/libc.so.6` in front. `ANDROID_EMULATOR_KEEP_TCMALLOC=1` turns the preload off |
| Playwright: `Executable doesn't exist` | The browsers do not match the installed `@playwright/test`: run `npx playwright install chromium webkit` (or `minima-bootstrap`) |
| Playwright: missing system libraries | A newer Playwright needs a library the image lacks: pull a newer image, or ask for it to be added |
| `npm run tauri -- dev` fails with `cannot open display` | No display in the container: use airtight-box `--gui wayland`, or the browser preview |
| `Wayland display reachable` fails | airtight-box: `airtight-box --gui-status minima`; after a new login, `airtight-box --restart minima` |
| `this shell lacked RUSTUP_HOME ...` | You entered without the image environment; open a login shell (`bash -l`) |
| `podman build` fails on `container/common/...` | The submodule is not checked out: `git submodule update --init` |

## Changes: common container parts

The scripts are now built on
[common-container](https://github.com/paolo-santucci/common-container),
included as the `container/common` submodule: the common packages (now with
`just`), the user, the profile installation, the bootstrap and smoke-test
frameworks and the Node.js and Rust stacks are shared by every project.

- `--skip-project-setup` now skips all of Minima's steps, the copy of the
  seeded caches included.
- The project installs from the committed `package-lock.json` and
  `src-tauri/Cargo.lock` (`npm ci`, `cargo fetch --locked`) instead of
  resolving fresh trees.
- The Foliate engine is no longer fetched: the bootstrap requires an explicit,
  digest-verified archive in `MINIMA_FOLIATE_SOURCE` and fails closed with
  `MISSING_FOLIATE_SOURCE` otherwise.
- The bootstrap no longer reports the display, the GPU and the session bus:
  the smoke test does, as warnings.
- The `USERNAME`, `USER_UID` and `USER_GID` build arguments are gone: the
  user is always `dev`, uid/gid 1000.
- Android: the image now has JDK 17, the Android Rust targets, the headless
  emulator's libraries and `android-headless`; the bootstrap installs the
  Android SDK, NDK and emulator (after the licences). Create the container
  with `/dev/kvm` for the emulator ([Android](#android)).
- Flatpak: built by CI, not in the container; download the bundle to test it
  ([Flatpak](#flatpak)).
- `android-headless` starts the emulator with glibc's allocator preloaded:
  the emulator's bundled tcmalloc crashes it when NVIDIA's driver is loaded
  ([Troubleshooting](#troubleshooting)).
