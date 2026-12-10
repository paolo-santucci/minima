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

Use the [development container guide](.devcontainer/README.md) to start the preconfigured Linux/amd64 environment with Docker or VS Code Dev Containers. It covers the GHCR image, first-run project setup, Android SDK/NDK installation, the Android emulator (KVM), and local builds and tests. The image is available after its first successful publication by GitHub Actions; the guide also explains how to build it locally.

For iOS, the planned build and simulator-test environment is GitHub Actions on macOS with Xcode, rather than the Linux container. The iOS workflow is not yet implemented.

### Manual setup

    npm install
    npm run check
    npm test
    npm run dev
    npm run tauri -- dev

Native development requires Rust and the Tauri platform prerequisites. Git is required for the pinned Foliate engine. Use trusted EPUBs during the PoC.

## License

Minima is licensed under the [Mozilla Public License 2.0](LICENSE) (MPL-2.0). Third-party dependencies retain their respective licenses. Future DRM integrations are subject to separate compatibility and distribution reviews.
