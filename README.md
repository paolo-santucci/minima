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

## License

Minima is licensed under the [Mozilla Public License 2.0](LICENSE) (MPL-2.0). Third-party dependencies retain their respective licenses. Future DRM integrations are subject to separate compatibility and distribution reviews.
