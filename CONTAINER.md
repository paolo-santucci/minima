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
- [Bootstrap](#bootstrap)
- [Smoke tests](#smoke-tests)
- [Daily work](#daily-work)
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
| Tools | `git`, `git-filter-repo`, `gh` (from GitHub's apt repository), `vim`, `ripgrep` (`rg`), `just`, `shellcheck`, `jq`, `python3` (for `scripts/sync-probe.py`), `curl`, `wget`, `openssh-client`, `bash-completion` |
| Seeds | An npm cache for `package.json` (`/opt/npm-cache-seed`) and a crate cache for `src-tauri/Cargo.toml` (`/opt/cargo-seed`); the bootstrap copies them into `~/.npm` and `~/.cargo` |
| User | `dev`, uid/gid 1000, **no sudo** |
| Helpers | `minima-bootstrap`, `minima-smoke-test` |

The repository does not commit `package-lock.json` or `Cargo.lock` yet, so
Node.js, Rust and the dependencies follow their latest compatible releases,
as CI does. The weekly image rebuild keeps the toolchains current; the seeds
only save downloads.

Environment: `RUSTUP_HOME` is set and `PATH` has Node.js and the rustup
proxies. `/etc/profile.d/10-minima.sh`, read by login shells and by
interactive bash, adds `~/.cargo/bin` and restores the rest for shells that do
not inherit the image environment (`su -`, SSH, some terminal integrations).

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
minima-bootstrap --clone         # clones into ~/minima, then sets everything up
cd ~/minima
npm test
npm run tauri -- dev             # the desktop shell, on your desktop
```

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
| `-p 127.0.0.1:1420:1420 -p 127.0.0.1:4173:4173` | Optional: the Vite dev server (`npm run dev -- --host 0.0.0.0`) and `vite preview`, reachable from a browser on the host only |
| `--memory`, `--pids-limit` | Compiling Tauri and running two browsers need room; the pids limit counts threads |

For GPU rendering add `--device /dev/dri`. For a one-off shell instead of a
long-running container:

```bash
podman run -it --rm --userns=keep-id:uid=1000,gid=1000 \
    -v "$PWD":/workspace:Z -v minima-home:/home/dev \
    ghcr.io/paolo-santucci/minima:latest
```

Root commands: `podman exec --user root minima apt-get install -y PACKAGE`.
Changes made this way stay in that container only; add lasting packages to
the Containerfile.

## Use it with Docker

The image works with Docker as well, on Linux:

```bash
docker run -it --rm -v "$PWD":/workspace -v minima-home:/home/dev \
    ghcr.io/paolo-santucci/minima:latest
```

The development user is uid 1000: the checkout must be writable by uid 1000
(or pass `--user "$(id -u):$(id -g)"`).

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
| Project | `npm install --prefer-offline` (its postinstall fetches the pinned Foliate engine into `vendor/`), `npx playwright install chromium webkit` (into `~/.cache/ms-playwright`), `cargo fetch` for `src-tauri` |
| Smoke test | Runs `minima-smoke-test` at the level you choose |

```text
minima-bootstrap [options]
  --non-interactive    never prompt; steps that need input are reported instead
  --interactive        prompt even when stdin does not look like a terminal
  --repo DIR           the checkout
  --clone[=DIR]        clone the repository into DIR (default ~/minima)
  --skip-project-setup skip Minima's steps (caches, npm install, the
                       Playwright browsers, the crates)
  --skip-smoke-test    do not run the smoke test at the end
  --smoke-level LEVEL  image | project | full  (default: image)
```

It ends with a summary of what is still to do by hand and exits with status 1
if anything failed.

## Smoke tests

`minima-smoke-test` checks that the environment is healthy. It runs every
check and reports all problems at once; warnings do not fail the run.

| Level | Checks |
| --- | --- |
| *(default)* image | Non-root user, writable home, image environment, UTF-8 locale. `git`, `gh`, `git-filter-repo`, `vim`, `rg`, `just`, `curl`, `jq`, `shellcheck`, `python3`, `node`, `npm`, `npx`, `cargo`, `rustc`, `gcc`, `pkg-config`, `patchelf`, `xvfb-run`, `dbus-run-session`, each one found and the main ones exercised (commit, history rewrite, search, headless edit, a recipe, lint). Node.js is 22 and runs an ES module; rustfmt and Clippy are installed and `cargo` builds and runs a crate offline. `pkg-config` finds WebKitGTK 4.1, JavaScriptCore, libsoup 3, GTK 3, ayatana-appindicator, librsvg and OpenSSL, the libxdo headers are there, and `cc` compiles and links a WebKitGTK program. Xvfb and a private D-Bus start. The npm and crate seeds and their copies in your home. Host: display, GPU render node, session bus (warnings when missing) |
| `--project` | Also: the checkout is readable by git and writable, `node_modules` and `vendor/foliate-js` are in place, then `npm run check`, `npm test`, `npm run build` and `cargo test --manifest-path src-tauri/Cargo.toml --lib` (the `ci.yml` jobs except Playwright and the audit) |
| `--full` | Also: the Playwright browsers for the installed `@playwright/test` are present and `npx playwright test` passes on Chromium and WebKit |

```bash
minima-smoke-test              # the image, in seconds, offline
minima-smoke-test --project    # plus check, unit tests, builds
minima-smoke-test --full       # plus the end-to-end tests
```

## Daily work

The commands of [docs/development.md](docs/development.md) run unchanged
inside the container:

```bash
npm install                      # also refreshes vendor/foliate-js
npm run check
npm test
npm run build
npx playwright test
cargo test --manifest-path src-tauri/Cargo.toml --lib
npm run dev                      # browser preview, http://127.0.0.1:1420
npm run tauri -- dev             # desktop shell (needs a display)
```

To open the browser preview from the host, start Vite with `npm run dev --
--host 0.0.0.0` in a Podman container published with `-p
127.0.0.1:1420:1420`. `npm audit`, which `ci.yml` also runs, works as well
but depends on the advisory database of the day.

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

Only `package.json`, `src-tauri/Cargo.toml`, the files in `container/` and
the common parts are sent to the build (`.dockerignore`, which Podman reads too).

## How CI builds and publishes the image

`.github/workflows/container.yml`:

| Trigger | Builds and tests | Publishes |
| --- | --- | --- |
| Push to `main` touching `container/**`, `.dockerignore`, `.gitmodules` or the workflow | yes | `latest`, `sha-<commit>` |
| Pull request to `main` touching the same paths | yes | no |
| Weekly schedule (Monday 05:17 UTC): Ubuntu security fixes, new Node.js 22 and Rust releases | yes | `latest`, `sha-<commit>`, `YYYYMMDD` |
| Manual run (**Actions → Container image → Run workflow**) | yes | when run on `main` |

The image is the environment, not the application: a change to the sources,
to `package.json` or `src-tauri/Cargo.toml`, or to any other file outside the paths above does not
rebuild it. The seeds catch up at the weekly rebuild; until then the
bootstrap and the package manager fetch what is missing.

Every run lints the scripts in `container/` with shellcheck (following the
common frameworks), executes the image smoke test, then the bootstrap and the
`--project` smoke test against the checkout. A manual run can also tick
*full_check* (the Playwright tests). Nothing is published unless every step
passes. Dependabot (`.github/dependabot.yml`) opens a pull request when
`container/common` changes; the same workflow tests it.

## What the image does not contain

- **Mobile toolchains:** Android SDK/NDK and Xcode are not set up until the
  project initialises its mobile targets.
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
| `vendor/foliate-js is missing` | Run `minima-bootstrap` or `npm install` (needs network for the pinned Foliate commit) |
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
- The bootstrap no longer reports the display, the GPU and the session bus:
  the smoke test does, as warnings.
- The `USERNAME`, `USER_UID` and `USER_GID` build arguments are gone: the
  user is always `dev`, uid/gid 1000.
