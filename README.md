# Minima

> Nothing but the book.

Distraction-free, local-first eBook reader for Linux, Android and iOS.

## Scope

- Minimal reading view: text and estimated time remaining in the chapter.
- Persistent highlights and one Markdown note per book for Obsidian.
- Offline reading and library synchronization via Dropbox or WebDAV.
- DRM-free EPUB first; Readium LCP and Adobe DRM after MVP, subject to feasibility.

## Status

EPUB proof of concept passed browser and Linux CI; Reading Core is in development. See [PoC](docs/poc.md), [requirements](docs/requirements.md), [architecture](docs/architecture.md), [roadmap](docs/roadmap.md) and [development](docs/development.md).

## Development

### Dev container (recommended)

Use the [development container guide](docs/devcontainer.md) for Docker, rootless Podman, VS Code, local image builds, and Android emulator setup. The guide also covers the planned iOS GitHub Actions environment.

### Manual setup

    npm install
    npm run check
    npm test
    npm run dev
    npm run tauri -- dev

Native development requires Rust and the Tauri platform prerequisites. Git is required for the pinned Foliate engine. Use trusted EPUBs during the PoC.

### Development container

The image `ghcr.io/paolo-santucci/minima` has Node.js 22, stable Rust, the Tauri 2 Linux prerequisites, the Playwright system libraries, `git`, `gh`, `git-filter-repo`, `vim`, `ripgrep` and `just`; its common parts come from the `container/common` submodule ([common-container](https://github.com/paolo-santucci/common-container)). It runs with rootless Podman (SELinux on), [airtight-box](https://github.com/paolo-santucci/airtight-box) or Docker:

    podman run -it --rm --userns=keep-id:uid=1000,gid=1000 \
        -v "$PWD":/workspace:Z -v minima-home:/home/dev \
        ghcr.io/paolo-santucci/minima:latest
    minima-bootstrap

`minima-bootstrap` sets up git, GitHub CLI, caches, dependencies and the Playwright browsers; `minima-smoke-test` checks the environment. Details: [CONTAINER.md](CONTAINER.md).

## License

Minima is licensed under the [Mozilla Public License 2.0](LICENSE) (MPL-2.0). Third-party dependencies retain their respective licenses. Future DRM integrations are subject to separate compatibility and distribution reviews.
