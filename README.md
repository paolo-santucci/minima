# Minima

> Nothing but the book.

Distraction-free, local-first eBook reader for Linux, Android and iOS.

## Scope

- Minimal reading view: text and estimated time remaining in the chapter.
- Persistent highlights and one Markdown note per book for Obsidian.
- Offline reading and library synchronization via Dropbox or WebDAV.
- DRM-free EPUB first; Readium LCP and Adobe DRM after MVP, subject to feasibility.

## Status

Initial scaffold only. The sample UI is not a functional EPUB reader yet.

See [requirements](docs/requirements.md), [architecture](docs/architecture.md), [roadmap](docs/roadmap.md) and [development](docs/development.md).

## Development

```sh
npm install
npm run check
npm test
npm run dev
npm run tauri -- dev
```

Native development requires Rust and the Tauri platform prerequisites.

## License

The existing [GNU GPL v3](LICENSE) remains in force. MPL-2.0 is a proposed alternative; a license change requires the copyright holder's decision and a review of third-party code and DRM SDK terms.
