# Architecture

Target baseline: Tauri 2, Svelte 5, TypeScript, Rust, SQLite, foliate-js.

The PoC uses a Foliate engine adapter and IndexedDB. Reading Core now routes native reading state (CFI, annotations, notes and pace) through a typed Rust/SQLite repository, lazily importing old IndexedDB records without overwriting existing SQLite data. Native library metadata and EPUB bytes also use SQLite; catalog reads omit BLOBs, and legacy entries are imported only if missing. Browser preview uses IndexedDB. See [PoC](poc.md) and [Reading Core](reading-core.md).

## Boundaries

PublicationProvider (import and access), ReadingEngine (rendering and navigation), PublicationLocator (versioned position and text context), AnnotationRepository, RightsManager (fail closed for unsupported protection), StorageProvider (conditional remote writes and delta listing), SyncEngine, ExportEngine.

Use SQLite only locally in the target application. Sync immutable publication bytes, versioned JSON records and tombstones; never copy live databases. Use SHA-256 for deduplication, stable IDs for annotations, per-device progress and conditional writes. Keep credentials in OS secure storage. Dropbox uses OAuth PKCE and app folder; WebDAV uses ETags and conditional requests. Do not silently overwrite conflicts. Persist offline operations and retry safely.

Use EPUB CFI where supported, but keep locators engine-neutral. Markdown exports must retain user content and stable highlight IDs.

## Security and DRM

Treat publication content as untrusted; isolate scripts, resource access and native IPC. Validate paths and archive sizes. No plaintext protected books or DRM credentials in sync. Rights checks must cover copy/export/sync. LCP certification and Adobe SDK contracts, supported platforms and costs require separate feasibility checks.

Minima uses MPL-2.0 (file-level copyleft). Proprietary DRM SDKs, if integrated, must remain separately identifiable and their terms and distribution compatibility must be verified. No license compatibility is assumed.
