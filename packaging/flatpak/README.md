# Flatpak packaging (provisional)

`io.github.paolo_santucci.minima.yml` is the single provisional Flatpak manifest for
minima on **Fedora x86_64** (owner proposal OQ-06). It targets
`org.gnome.Platform//51` with `org.gnome.Sdk//51`, the Freedesktop SDK 26.08
`rust-stable` and `node22` extensions, and the WebKitGTK 4.1 stack shipped by
the GNOME SDK 51 runtime. This target is provisional: the owner confirms the
final runtime baseline before M6, and missing WebKitGTK, extensions or tooling
must stay blocked rather than trigger an automatic SDK substitution.

`TASK-19` owns the real sandbox build, install and installed smoke. This
repository only authors and statically tests the lane; nothing here claims a
Flatpak execution result.

## Commit-bound inputs

The tested commit is the shared native-lane input `MINIMA_NATIVE_COMMIT`: a
full 40-hex SHA with no positional argument fallback, no `HEAD` derivation and
no abbreviated form. `MINIMA_FLATPAK_REPO` names the absolute Git checkout that
contains it (default: this checkout). Both the application source and the
manifest are read from that commit object:

- the app tree comes from `git archive <commit>`;
- the manifest comes from `git show <commit>:packaging/flatpak/io.github.paolo_santucci.minima.yml`;
- the tracked npm/Cargo locks and their provenance digests are read from the
  same commit.

The mutable worktree manifest is never read or trusted, so a dirty checkout
cannot relabel a build. `preflight` and `generate` materialize the commit
manifest into their fresh output directory for review.

## Named refs

| Ref | Purpose |
|---|---|
| `org.gnome.Platform//51` | Runtime; includes WebKitGTK 4.1 |
| `org.gnome.Sdk//51` | Build SDK, includes the `webkit2gtk-4.1` development files |
| `org.freedesktop.Sdk.Extension.rust-stable//26.08` | Rust toolchain |
| `org.freedesktop.Sdk.Extension.node22//26.08` | Node.js and npm for the frontend/CLI build |
| `webkit2gtk-4.1` | Expected WebKitGTK package; the lane records the observed version |

There is no `latest` ref and no automatic runtime/SDK selection anywhere in the
lane. `sdk-extensions` takes the extension ID; flatpak-builder resolves its
branch from the SDK metadata (`26.08` for GNOME 51 under Freedesktop SDK 26.08).
The lane pins the qualified `//26.08` refs in preflight, records each installed
OSTree commit with `flatpak info --show-commit` and blocks if a named ref is
absent or resolves elsewhere.

## Offline inputs

The build phase never downloads npm packages, Cargo crates or the Foliate
engine. The operator provisions clean, disposable inputs once on a connected
host:

| Variable | Required value |
|---|---|
| `MINIMA_FOLIATE_SOURCE` | Absolute path to the pinned Foliate `tar.gz` (`78914aef4466eb960965702401634c2cb348e9b1`) |
| `MINIMA_NPM_CACHE` | Clean npm cache root containing a populated `_cacache` |
| `MINIMA_CARGO_CACHE` | Clean `CARGO_HOME` containing `registry` (and optionally `git`) |
| `MINIMA_NATIVE_COMMIT` | Full 40-hex tested/source-assessed commit shared by all native lanes |
| `MINIMA_FLATPAK_REPO` | Absolute checkout containing that commit |
| `MINIMA_FLATPAK_BUNDLE` | The `.flatpak` artifact produced by `build` (required by `install`/`launch`) |
| `MINIMA_FLATPAK_PROFILE` | Absolute, fresh disposable Flatpak user environment |

The manifest module declares `secret-env: [VITE_MINIMA_DROPBOX_APP_KEY]`: when
that optional host variable is set for `build`, flatpak-builder forwards it only
to the build commands, and Vite embeds it as the Dropbox app key. The setup form
then hides the app key field; unset shows the field for manual entry. It is a
public client identifier, not a secret credential; the manifest, provenance and
sanitized log never contain the value. The GitHub `Flatpak bundle` workflow
supplies it from the `MINIMA_DROPBOX_APP_KEY` repository secret.

Cache handling is deliberately narrow. The lane stages only the trusted
package-cache subtrees used by the offline build:

- `MINIMA_NPM_CACHE/_cacache` — package contents only.
- `MINIMA_CARGO_CACHE/registry` and, when present, `MINIMA_CARGO_CACHE/git`.

npm logs, npm config, Cargo `credentials.toml`, Cargo `config.toml`, Cargo
`bin/`, and every other cache-root file are **not** copied, so registry
credentials and personal configuration cannot enter the build. The lane
rejects a symlinked cache root, a symlinked subtree and any symlink, FIFO,
socket or device inside the selected subtrees. Provision with clean roots:

```sh
npm ci --cache /path/to/clean-npm-cache
CARGO_HOME=/path/to/clean-cargo-home cargo fetch --locked --manifest-path src-tauri/Cargo.toml
```

Do not point these variables at a personal npm/Cargo home.

The shared verified preparer (`scripts/prepare-foliate.mjs`) runs as the `npm
ci` postinstall with `MINIMA_FOLIATE_SOURCE` pointing at the staged archive; it
verifies the digest and applies the pinned ZIP/fflate/PDF substitutions. The
manifest does not re-create the revision stamp or shims itself.

Toolchain overrides exist only for prepared hosts and tests:
`MINIMA_FLATPAK_BIN` (default `flatpak`) and `MINIMA_FLATPAK_BUILDER_BIN`
(default `flatpak-builder`).

## Fresh output lifecycle

Every action requires its **own fresh output directory**: an absent path, or an
existing empty directory. A symlinked output directory is refused. Existing
content is never deleted or overwritten — the lane does not `rm -rf` a
caller-controlled path, and the old `build-root` layout is gone. Each action
writes only lane-owned files into that fresh directory:

- `provenance.json`, plus `flatpak-<action>.log` when the action runs external
  commands (`preflight` and `generate` only materialize the manifest and
  provenance);
- `manifest.yml` from the tested commit (`preflight`, `generate`);
- one unique `flatpak-stage.XXXXXX/` tree (`build`) containing the staged app,
  inputs and the commit manifest;
- `io.github.paolo_santucci.minima.flatpak` (`build`).

```sh
# Each step gets its own fresh output directory.
scripts/native/flatpak.sh preflight  /tmp/minima-fp-preflight
scripts/native/flatpak.sh build      /tmp/minima-fp-build
MINIMA_FLATPAK_BUNDLE=/tmp/minima-fp-build/io.github.paolo_santucci.minima.flatpak \
  scripts/native/flatpak.sh install  /tmp/minima-fp-install
MINIMA_FLATPAK_BUNDLE=/tmp/minima-fp-build/io.github.paolo_santucci.minima.flatpak \
  scripts/native/flatpak.sh launch   /tmp/minima-fp-launch
```

`build` publishes the bundle with the recorded SHA-256; `install` and `launch`
consume exactly that explicit file. The staged tree is unique per build and is
not reused or cleaned implicitly.

## Lane actions

```sh
MINIMA_NATIVE_COMMIT=<40-hex> scripts/native/flatpak.sh <preflight|generate|build|install|launch> <fresh-output-directory>
```

Exit 0 means the requested action succeeded (evidence may still be `pending`),
1 means an execution failure and 2 means a blocked prerequisite or invalid
invocation.

- `preflight` — read-only against the host. Verifies the commit/checkout, the
  commit manifest, `flatpak`, `flatpak-builder`, `git`, `tar`, the named refs,
  WebKitGTK 4.1, the x86_64 architecture, the three offline inputs, the trusted
  cache subtrees and the tracked locks. Missing prerequisites are all listed
  and the result is `blocked`, never passed.
- `generate` — statically validates the commit manifest. Flatpak uses the
  tracked manifest; unlike the mobile lanes it generates no project.
- `build` — stages the tested commit and trusted cache subtrees, then runs one
  `flatpak-builder --force-clean --sandbox --disable-download --arch=x86_64`
  invocation (no build-args breakout, no source download) and exports the
  `.flatpak` bundle. Locks stay authoritative: `npm ci` and
  `npm run tauri -- build --no-bundle -- --locked`.
- `install` — installs the explicit `MINIMA_FLATPAK_BUNDLE` into the disposable
  `MINIMA_FLATPAK_PROFILE` user environment with `flatpak --user install
  --noninteractive --no-deps`. The profile must already contain the same
  `org.gnome.Platform//51` runtime, provisioned once on the prepared host; a
  missing runtime is a blocker, not a reason to fetch it during the lane.
- `launch` — launches the installed `io.github.paolo_santucci.minima` in that profile
  and requires a **new instance** that was absent from the pre-launch
  `flatpak ps` snapshot. An already running instance with the same app ID can
  never satisfy launch; a bounded observation that sees no new instance leaves
  the launch step `pending`, not passed. Import, open, navigate, reopen and
  SQLite steps stay `not-run`; the operator completes
  [`docs/native-smoke.md`](../../docs/native-smoke.md).

No action ever marks manual smoke steps as passed. A successful build, install
or newly observed launch leaves the evidence `pending`.

## Sandbox

`finish-args` grants exactly seven arguments, in manifest order:

- `--share=ipc`, `--socket=wayland`, `--socket=fallback-x11`, `--device=dri` —
  display, input and GPU access.
- `--share=network` — the manual sync path only. A sync runs over HTTPS to the
  confirmed provider destination, and the Dropbox PKCE flow opens the external
  system browser whose redirect returns to the fixed `127.0.0.1:53682` loopback
  listener; that callback is reachable only when the sandbox shares the host
  network namespace.
- `--socket=session-bus` with `--talk-name=org.freedesktop.secrets` — the
  credential port writes the provider credential to the Secret Service, which
  is reached over the session bus; `org.freedesktop.secrets` is the only bus
  name the sandbox may talk to.

Document import uses the existing native picker through the document portal,
which needs no explicit permission and gives no host filesystem access.

Every other permission stays denied: no `--filesystem=` grant (including
`home`/`host`), no `--socket=system-bus`, no devices other than `--device=dri`
(`--device=all`, `--device=input`, `--device=kvm`), no `--usb`, no
`--own-name=`, no `--allow=` and no `--persist=`, and no other `--talk-name=`
beyond `org.freedesktop.secrets`. `scripts/native/flatpak.sh` rejects each of
them and the tooling tests pin the exact accepted set.

Never widen these permissions to work around a portal failure. A portal,
WebKitGTK or extension problem is reported as `blocked`/`failed` with the exact
prerequisite. The build sandbox itself stays offline; npm and Cargo run with
`--offline`/`CARGO_NET_OFFLINE=true` against the staged caches.

The list above is the documented permission set, not a sandbox observation: no
Flatpak sandbox run or installed-sync result is claimed here.

## Application id rename

The id is `io.github.paolo_santucci.minima` since 2026-12-29. Flathub takes the id from the GitHub account, `paolo-santucci`, and writes its hyphen as an underscore ([requirements](https://docs.flathub.org/docs/for-app-authors/requirements)). It is the id of the Flatpak only. The App Store and Google Play keep `io.github.paolosantucci.minima`, which cannot change after the first upload, and so does the Tauri `identifier`, in which the Tauri CLI refuses an underscore. The identifier still names the directory inside the sandbox: the library is in `~/.var/app/io.github.paolo_santucci.minima/data/io.github.paolosantucci.minima`. `FLATPAK_ID` in `src-tauri/src/lib.rs` repeats the manifest `id`: it is the D-Bus name through which an opened `minima:` link reaches the running application.

To Flatpak the new id is another application, with an empty library of its own.

### Keep the library of an older bundle

Close minima, install the new bundle and, before you open it, run:

```sh
old=io.github.paolosantucci.minima
new=io.github.paolo_santucci.minima
cd ~/.var/app && test ! -e "$new" && cp -a "$old" "$new"
```

It copies books, highlights, settings and the sync connection, and changes nothing if the new application already has data. If you opened it by mistake and it holds nothing to keep, delete `~/.var/app/io.github.paolo_santucci.minima` and run the commands again. Two things to do afterwards:

- Remove the old application, `flatpak uninstall io.github.paolosantucci.minima`: both open `minima:` links, and two copies must not synchronize as one device. Its data stays in `~/.var/app/io.github.paolosantucci.minima` until you delete it.
- Choose the Obsidian vault folder again in Settings: Flatpak grants a folder to one application id.

Until 2026-12-24 the id was `com.paolosantucci.minima`. For a bundle of that time use it as `old`, then rename `data/com.paolosantucci.minima` in the new directory to `data/io.github.paolosantucci.minima`.

## Isolation and personal data

`install` and `launch` require an absolute, fresh `MINIMA_FLATPAK_PROFILE` and
run Flatpak with `HOME`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`
and `XDG_STATE_HOME` redirected under that profile. The profile and every
existing XDG directory must resolve outside the real `HOME` and inside the
profile; a lexical `..`, a symlink to the real `HOME`, or a symlinked
`.local`, `.local/share`, `.config`, `.cache` or `.local/state` that escapes the
profile is refused before any Flatpak command runs. The lane never uninstalls,
clears or reuses a personal installation or personal library. Record the
disposable profile in the evidence, then discard the whole directory.

A launch is recorded as `pass` only for a newly spawned instance. If the app is
already running, or no new instance appears within
`MINIMA_FLATPAK_LAUNCH_TIMEOUT` (default 15 s), the launch stays `pending` and
the operator must use a fresh disposable profile.

## The public beta

Every push to `main` that builds also replaces the bundle at a fixed public
address, which the website links to:
<https://github.com/paolo-santucci/minima/releases/download/flatpak-beta/minima-beta.flatpak>.
It is the pre-release `flatpak-beta`, written by the `beta` job of
`.github/workflows/flatpak.yml`; its notes name the commit and the SHA-256. The
bundle is not signed, and a build is not an installed smoke. Keep the tag and the
file name: the website depends on them.

## Test a CI build on your machine

The `Flatpak bundle` workflow (`.github/workflows/flatpak.yml`) runs the lane's
`preflight`, `generate` and `build` on every push to `main`, on pull requests
that change the packaging, a lockfile or the build configuration, and on demand
(`gh workflow run flatpak.yml --ref <branch>`), and keeps the result as the
`minima-flatpak` artifact for 30 days: `io.github.paolo_santucci.minima.flatpak` plus the provenance and logs
of the three actions. The development container does not build Flatpaks:
flatpak-builder's bubblewrap sandbox would need a container with its seccomp
and `/proc` confinement relaxed.

To install a build on your machine, you need `flatpak` and the GitHub CLI
(`gh auth login` once). Download the latest successful build of `main` (for a
pull request, start the workflow on its branch if it did not run, then use
`--branch <its branch>`; in the browser: **Actions → Flatpak
bundle → a run → Artifacts → minima-flatpak**):

```sh
run=$(gh run list --repo paolo-santucci/minima --workflow flatpak.yml \
    --branch main --status success --limit 1 --json databaseId --jq '.[0].databaseId')
gh run download "$run" --repo paolo-santucci/minima --name minima-flatpak \
    --dir ~/Downloads/minima-flatpak
```

Install and run it in a disposable Flatpak user environment, as the lane's
`install` and `launch` do, so your own installation and library stay
untouched (the bundle does not carry its runtime, so GNOME 51 is installed
into the profile first):

```sh
profile=$(mktemp -d -t minima-flatpak-XXXXXX)
fp() {
    HOME="$profile" XDG_DATA_HOME="$profile/.local/share" \
    XDG_CONFIG_HOME="$profile/.config" XDG_CACHE_HOME="$profile/.cache" \
    XDG_STATE_HOME="$profile/.local/state" flatpak "$@"
}
fp --user remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
fp --user install --noninteractive flathub org.gnome.Platform//51
fp --user install --noninteractive ~/Downloads/minima-flatpak/io.github.paolo_santucci.minima.flatpak
fp run io.github.paolo_santucci.minima
```

When you are done, discard the whole profile: `rm -rf "$profile"`. The
application, its runtime and every file it wrote go with it. To follow
[`docs/native-smoke.md`](../../docs/native-smoke.md), record the commit from
`provenance-build.json` in the artifact.

## Host checks on an installed build

These checks are performed by the owner on a host with the bundle installed.
No host check is run here or claimed as passed; record each observed result
with the tested commit from `provenance-build.json`.

- **Launcher icon** — after `fp run io.github.paolo_santucci.minima`, record whether
  the minima launcher icon appears in the desktop shell and application menu
  instead of a generic placeholder. The manifest installs the 512×512 icon
  under the app ID.
- **Document-portal picker label** — open the document picker through the
  document portal and record the picker label shown in the dialog. Record the
  observed label; do not treat its casing as a failure.
- **App-key field visibility** — in Settings → Synchronization, record whether
  the Dropbox app-key field is hidden or shown. A bundle built with the Dropbox
  app key embedded (host `VITE_MINIMA_DROPBOX_APP_KEY` set for `build`, or the
  `Flatpak bundle` workflow supplied from the `MINIMA_DROPBOX_APP_KEY`
  repository secret) hides the app-key field. A bundle built without it shows
  the field for manual entry. Record which build was checked and never record
  the key value.

## Owner-blocked prerequisites and pending decisions

These items are owner-blocked prerequisites or pending owner decisions,
not failures of the lane or the build:

- **Hosts** — a prepared Fedora x86_64 host with Flatpak, flatpak-builder and
  the GNOME 51 runtime, plus the device hosts in the native-smoke and two-device
  checklists, are owner-provided prerequisites.
- **Accounts** — live provider accounts, the owned test folder and any signing
  or store accounts are owner-provided prerequisites.
- **`MINIMA_DROPBOX_APP_KEY` secret** — the repository secret that supplies the
  build-time Dropbox app key is an owner-blocked prerequisite. Until it is set,
  the workflow builds without the embedded key and the app-key field stays
  shown. No secret value or key material is recorded in this README, the
  manifest, provenance or logs.
- **Lowercase desktop-entry `Name` casing** — the desktop entry currently
  declares `Name=Minima`; lowercase project-name casing is a pending owner
  decision (`productName`), not a host-check failure.
