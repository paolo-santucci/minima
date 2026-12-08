# Minima

> Nothing but the book.

Minima is a distraction-free, local-first eBook reader for Linux, Android and iOS, designed to keep reading and personal knowledge connected.

## Product goals

- A reading view with only the text and estimated time remaining in the chapter.
- Persistent highlights and personal annotations, exportable as one Markdown note per book for Obsidian.
- Offline reading and optional library, progress and annotation synchronization through Dropbox or WebDAV.
- DRM-free EPUB 2/3 first; Readium LCP and Adobe DRM are post-MVP feasibility tracks.

## Status

Project initialization. The reader, sync and DRM integrations are not implemented yet.

The proposed stack is Tauri 2, Svelte 5, TypeScript, Rust, SQLite and foliate-js. Open-source dependencies are preferred. Licensing is pending a decision on compatibility with future DRM SDKs; no distribution license is granted yet.
