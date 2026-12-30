# Minima

> Nothing but the book.

Distraction-free, local-first eBook reader for Linux, Android and iOS.

**[minima.paolosantucci.com](https://minima.paolosantucci.com/)** ·
[Manual](https://minima.paolosantucci.com/help/) ·
[Become a tester](https://minima.paolosantucci.com/testers/) ·
[Privacy](https://minima.paolosantucci.com/privacy/) ·
[Italiano](https://minima.paolosantucci.com/it/)

## What it does

- Shows the text and the time left in the chapter. The controls appear when you
  ask for them.
- Paper and Night appearances, an E-ink mode, and pages or scrolling.
- Highlights and notes, exported as one Markdown note per book. For Obsidian
  there are also a canvas map of the book and single quotes.
- Optional synchronization through your own Dropbox or WebDAV folder, started
  with a tap.
- No minima account, no telemetry, no ads. The app speaks English and Italian.

Minima reads DRM-free EPUB files up to 50 MB. It does not open books protected
by DRM; Readium LCP and Adobe DRM may come later, subject to feasibility.

## Try the beta

Minima is in development and not in the stores yet. A beta can have bugs, even
ones that lose data: keep a copy of your books and export the notes you care
about.

- **iPhone and iPad:** [join on TestFlight](https://testflight.apple.com/join/Xxab67f7).
- **Android:** join the testers' group, then the test on Google Play. The two
  links are on the [testers page](https://minima.paolosantucci.com/testers/).
- **Linux (x86_64):** download the
  [Flatpak beta](https://github.com/paolo-santucci/minima/releases/download/flatpak-beta/minima-beta.flatpak)
  and install it with the
  [commands on the website](https://minima.paolosantucci.com/#linux).

Something doesn't work? Write to
[apps@paolosantucci.com](mailto:apps@paolosantucci.com).

## Project documents

- [Specification](docs/Minima-Specification.md),
  [architecture](docs/architecture.md) and
  [development memory](DEVELOPMENT.md), which records decisions and progress.
- [Synchronization](docs/sync.md) and [Obsidian export](docs/obsidian.md).
- [Development setup](docs/development.md) and
  [store releases](docs/store-release.md).

## Development

Dependencies are locked: `package-lock.json` and `src-tauri/Cargo.lock` are
committed. `npm ci` installs exactly the npm lock; its postinstall never
downloads Foliate and requires the verified pin named by
`MINIMA_FOLIATE_SOURCE` (`johnfactotum/foliate-js` revision
`78914aef4466eb960965702401634c2cb348e9b1`, archive SHA-256
`4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38`; provenance
in [docs/evidence/reports/foliate-source.md](docs/evidence/reports/foliate-source.md)).

    MINIMA_FOLIATE_SOURCE="$HOME/.cache/minima/foliate.tar.gz" npm ci
    npm run check
    npm test
    npm run build
    npm run dev
    npm run tauri -- dev
    npm run tauri -- build --no-bundle -- --locked     # local release path
    cargo test --manifest-path src-tauri/Cargo.toml --lib --locked

Verify the archive's SHA-256 before installing and see
[docs/development.md](docs/development.md) for the download command and the
full setup. Native development requires Rust, the Tauri platform prerequisites
and, for the installed lanes, a prepared host. The lane adapters are
`scripts/native/android.sh`, `scripts/native/ios.sh` and
`scripts/native/flatpak.sh`; each takes `MINIMA_NATIVE_COMMIT` (the full 40-hex
tested SHA) and a fresh output directory. This host has no JDK, Android SDK,
`adb` or emulator, no Xcode, no flatpak-builder and no Docker or Podman, so
Android, iOS and Flatpak are blocked: no installed smoke has passed and a
successful lane action is not a smoke result. The protocol and the evidence
register are [docs/native-smoke.md](docs/native-smoke.md) and
[docs/evidence/register.json](docs/evidence/register.json).

### Development container

The image `ghcr.io/paolo-santucci/minima` has Node.js 22, stable Rust, the Tauri
2 Linux prerequisites, the Playwright system libraries, JDK 17 and the Android
Rust targets, the headless Android emulator's libraries, `git`, `gh`,
`git-filter-repo`, `vim`, `ripgrep` and `just`; the bootstrap installs the
Android SDK (after you accept its licences); its common parts come from the
`container/common` submodule
([common-container](https://github.com/paolo-santucci/common-container)). It
runs with rootless Podman (SELinux on),
[airtight-box](https://github.com/paolo-santucci/airtight-box) or Docker. The
bootstrap needs the verified archive mounted read-only and passed as
`MINIMA_FOLIATE_SOURCE`:

    podman run -it --rm --userns=keep-id:uid=1000,gid=1000 \
        -v "$PWD":/workspace:Z -v minima-home:/home/dev \
        -v "$HOME/.cache/minima/foliate.tar.gz:/opt/minima/foliate.tar.gz:ro,Z" \
        -e MINIMA_FOLIATE_SOURCE=/opt/minima/foliate.tar.gz \
        ghcr.io/paolo-santucci/minima:latest
    minima-bootstrap

`:Z` relabels only the archive file for this container; drop it on hosts
without SELinux, and never run it privileged or with SELinux labels disabled.
`minima-bootstrap` then runs the locked `npm ci`, installs the matching
Playwright browsers and fetches the crates with `--locked`;
`minima-smoke-test` checks the environment. Details, including the airtight-box
and Docker variants, the `chmod 0444` step that makes the archive readable to
uid 1000, the `/dev/kvm` the headless emulator needs, and how to download
the Flatpak CI builds: [CONTAINER.md](CONTAINER.md).

## Support

If you find minima useful, you can support its development:

<div align="center">
<a href="https://ko-fi.com/D1D31YPYRX" target="_blank"><img height="36" src="https://storage.ko-fi.com/cdn/kofi3.png?v=6" alt="Support minima on Ko-fi"></a>
</div>

## License

Minima is licensed under the [Mozilla Public License 2.0](LICENSE) (MPL-2.0). Third-party dependencies retain their respective licenses. The bundled reading fonts, Literata and Atkinson Hyperlegible Next, are under the SIL Open Font License 1.1 (packaged by Fontsource); their licence texts ship with the app in `licenses/` (source: `public/licenses/`). Future DRM integrations are subject to separate compatibility and distribution reviews.
