# Architecture

Target baseline: Tauri 2, Svelte 5, TypeScript, Rust, SQLite, foliate-js.

The PoC uses a Foliate engine adapter and IndexedDB. Reading Core now routes native reading state (CFI, annotations, notes and pace) through a typed Rust/SQLite repository, lazily importing old IndexedDB records without overwriting existing SQLite data. Native library metadata and EPUB bytes also use SQLite; catalog reads omit BLOBs, and legacy entries are imported only if missing. Browser preview uses IndexedDB. See [PoC](poc.md) and [Reading Core](reading-core.md).

## Boundaries

PublicationProvider (import and access), ReadingEngine (rendering and navigation), PublicationLocator (versioned position and text context), AnnotationRepository, RightsManager (fail closed for unsupported protection), StorageProvider (conditional remote writes and delta listing), SyncEngine, ExportEngine.

Use SQLite only locally in the target application. Sync immutable publication bytes, versioned JSON records and tombstones; never copy live databases. Use SHA-256 for deduplication, stable IDs for annotations, per-device progress and conditional writes. Keep credentials in OS secure storage. Dropbox uses OAuth PKCE and app folder; WebDAV uses ETags and conditional requests. Do not silently overwrite conflicts. Persist offline operations and retry safely.

Use EPUB CFI where supported, but keep locators engine-neutral. Markdown exports must retain user content and stable highlight IDs.

## Native trust boundary

Synchronization is native-owned. The WebView may name a provider kind, the session generation and the approved destination it was given, and it hands a WebDAV credential to the setup command on its single transit, but it never stores a credential and never supplies one, a scope or an `Authorization` header to a provider request. Approval, the stored destination, the verification result and the credential are native state; a request that does not match them exactly is refused before any provider call.

Each module owns one job:

- `sync_provider.rs` and `sync_provider_schema.sql` — the additive `sync_provider` table, its compare-and-swap transitions, the single-active index, the four lifecycle commands (`connect_sync_provider`, `reauthorize_sync_provider`, `cancel_sync_connect`, `disconnect_sync_provider`), the credential-free settings snapshot and the shared session counter.
- `sync_secret.rs` — the `SecretStore` port and its three credential branches: Secret Service on Linux, the system Keychain on macOS and iOS behind `cfg`, and a fail-closed `Unavailable` backend on every other target, including Android. No path falls back to plaintext, SQLite, the environment or the WebView.
- `sync_auth.rs` and `sync_auth/core.rs` — Dropbox authorization: the portable PKCE S256, state, redirect and token-response core; the desktop loopback shell; the bounded token client; and the in-memory access-token cache. Refresh tokens go only to the `SecretStore`.
- `sync_http.rs` — the provider-scoped transport commands and the crate-private native request builder that injects the resolved `Authorization` value. It rejects a caller-supplied `Authorization` header before any other check.
- `sync_verify.rs` — the WebDAV folder check (`PROPFIND Depth: 0`, 207 only) and the conditional-semantics probe that decides whether a provider may become `verified/active`.
- `src/lib/sync/provider-session.ts` and `src/lib/sync/settings.ts` — the credential-free IPC adapter, the closed error-code union and the sanitized message map; `src/SyncSettings.svelte` is the transient setup surface. `src-tauri/capabilities/default.json` grants only `core:default`, to the `main` window.

Credential and consent ownership: the user consents through a native command, and the native layer alone decides what that consent stored. Only native code reads the credential, on a blocking pool with no provider-store guard held. The request gate re-checks the session generation after the credential load and after a Dropbox token refresh, so a reauthorize or disconnect cannot let an older request use a newer grant.

## Security and DRM

Treat publication content as untrusted; isolate scripts, resource access and native IPC. Validate paths and archive sizes. No plaintext protected books or DRM credentials in sync. Rights checks must cover copy/export/sync. LCP certification and Adobe SDK contracts, supported platforms and costs require separate feasibility checks.

Minima uses MPL-2.0 (file-level copyleft). Proprietary DRM SDKs, if integrated, must remain separately identifiable and their terms and distribution compatibility must be verified. No license compatibility is assumed.
