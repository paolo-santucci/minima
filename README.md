# Minima

> Nothing but the book.

Distraction-free, local-first eBook reader for Linux, Android and iOS.

## Scope

- Minimal reading view: text and estimated time remaining in the chapter.
- Persistent highlights and one Markdown note per book for Obsidian.
- Offline reading and library synchronization via Dropbox or WebDAV.
- DRM-free EPUB first; Readium LCP and Adobe DRM after MVP, subject to feasibility.

## Status

The EPUB proof of concept passed browser and Linux CI; Reading Core is in
development. The M1 locked baseline adds the committed npm and Cargo locks and
a pinned Foliate source. Installed smoke has not passed on Android, iOS or
Flatpak, so those lanes remain blocked. See [PoC](docs/poc.md),
[requirements](docs/requirements.md), [architecture](docs/architecture.md),
[roadmap](docs/roadmap.md) and [development](docs/development.md).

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
