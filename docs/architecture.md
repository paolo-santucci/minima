# Architecture

Target baseline: Tauri 2, Svelte 5, TypeScript, Rust, SQLite, foliate-js.

The PoC uses a Foliate engine adapter and IndexedDB. Reading Core now routes native reading state (CFI, annotations, notes and pace) through a typed Rust/SQLite repository. Native library metadata and EPUB bytes also use SQLite; catalog reads omit BLOBs. Browser preview uses IndexedDB. The native app never reads, imports or deletes IndexedDB data: books, highlights or notes that exist only there are no longer shown by the native app, although they stay on disk untouched, and a book known to the sync journal but absent from the native catalog shows as "Not downloaded". See [PoC](poc.md) and [Reading Core](reading-core.md).

## Boundaries

PublicationProvider (import and access), ReadingEngine (rendering and navigation), PublicationLocator (versioned position and text context), AnnotationRepository, RightsManager (fail closed for unsupported protection), StorageProvider (conditional remote writes and delta listing), SyncEngine, ExportEngine.

Use SQLite only locally in the target application. Sync immutable publication bytes, versioned JSON records and tombstones; never copy live databases. Use SHA-256 for deduplication, stable IDs for annotations, per-device progress and conditional writes. Keep credentials in OS secure storage. Dropbox uses OAuth PKCE and app folder; WebDAV uses ETags and conditional requests. Do not silently overwrite conflicts. Persist offline operations and retry safely.

Use EPUB CFI where supported, but keep locators engine-neutral. Markdown exports must retain user content and stable highlight IDs.

## Native trust boundary

Synchronization is native-owned. The provider store remains the configuration authority for approval, disclosure consent, attempt ownership, verification, scope and completion; the M3 foreground session adds an in-process ticket table and never a second configuration. The WebView may name a provider kind, the session generation and the approved destination it was given, and it hands a WebDAV credential to the setup command on its single transit, but it never stores a credential and never supplies one, a scope or an `Authorization` header to a provider request. Approval, the stored destination, the verification result and the credential are native state; a request that does not match them exactly is refused before any provider call. The M3 foreground session is reached product wiring validated deterministically on Linux and in the browser; it is not installed, native-smoke or live-provider evidence.

Each module owns one job:

- `sync_provider.rs` and `sync_provider_schema.sql` — the additive `sync_provider` table, its compare-and-swap transitions, the single-active index, the four lifecycle commands (`connect_sync_provider`, `reauthorize_sync_provider`, `cancel_sync_connect`, `disconnect_sync_provider`), the credential-free settings snapshot and the shared session counter. It remains the configuration authority: approval, disclosure consent, durable attempt ownership, verification, the current scope and the completion record all live in this store, and no foreground ticket may replace them.
- `sync_foreground.rs` — the process-local ticket table and the three foreground commands (`acquire_sync_session`, `cancel_sync_run`, `finish_sync_run`): trusted-caller binding, the prompt-free runtime and eligibility gate, admission coalescing, cooperative cancellation intent and the conditional completion that compares the durable attempt, grant, configuration and destination before writing.
- `sync_secret.rs` — the `SecretStore` port and its three credential branches: Secret Service on Linux, the system Keychain on macOS and iOS behind `cfg`, and a fail-closed `Unavailable` backend on every other target, including Android. No path falls back to plaintext, SQLite, the environment or the WebView. Only the Linux Secret Service branch currently proves a prompt-free presence read; acquisition reports `runtime-unavailable` elsewhere instead of prompting.
- `sync_auth.rs` and `sync_auth/core.rs` — Dropbox authorization: the portable PKCE S256, state, redirect and token-response core; the desktop loopback shell; the bounded token client; and the in-memory access-token cache. Refresh tokens go only to the `SecretStore`.
- `sync_http.rs` — the provider-scoped transport commands and the crate-private native request builder that injects the resolved `Authorization` value. It rejects a caller-supplied `Authorization` header before any other check.
- `sync_verify.rs` — the WebDAV folder check (`PROPFIND Depth: 0`, 207 only) and the conditional-semantics probe that decides whether a provider may become `verified/active`.
- `src/lib/sync/provider-session.ts` and `src/lib/sync/settings.ts` — the credential-free IPC adapter, the closed error-code union and the sanitized message map; `src/SyncSettings.svelte` is the transient setup surface. `src-tauri/capabilities/default.json` grants `core:default` and the per-command application permissions described below, to the `main` window only.
- `src/lib/sync/foreground-session.ts`, `src/lib/sync/foreground-status.ts` and `src/SyncStatus.svelte` — one application-owned session per library with single-flight admission, cooperative cancellation and the terminal result; the nine-state derivation; and the library-only status surface with the three outcomes and the configuration-scoped historical completion. The session is constructed above the library/reader branch so opening a book or closing the panel neither destroys nor restarts a run.

Credential and consent ownership: the user consents through a native command, and the native layer alone decides what that consent stored. Only native code reads the credential, on a blocking pool with no provider-store guard held. The request gate re-checks the session generation after the credential load and after a Dropbox token refresh, so a reauthorize or disconnect cannot let an older request use a newer grant.

## Materialization and content lifecycle

SQLite stays authoritative for catalog, content, reading state, journal and observations; the WebView plans and requests, native code rechecks and writes. Content availability, global visibility and recoverability evidence are separate facts (content schema v2). Behavior is described in [Synchronization](sync.md#m4-materialization). Validation is deterministic only; installed, physical-device and live-provider acceptance remain open.

- `content_store.rs` and `content_schema_v2.sql` — the schema migration, `publication_content`, `content_recoverability` and their generation and evidence rules.
- `catalog_schema.rs` and `catalog_schema_v3.sql` — schema version 3: nullable catalog metadata columns on `books` and the device-local `remote_files`, `discovery_state`, `settings` and `note_destinations` tables. None is synchronized or staged to the outbox; the metadata backfill from stored EPUBs is not implemented yet.
- `materialization_store.rs` — the guarded transactions for publication projection, annotation resolution, install, redownload, eviction, global removal and resume adoption.
- `materialization_commands.rs` — the IPC surface of those transactions: binds the invoking window, the lease registry and a dedicated connection, and runs each on the blocking pool.
- `reader_lease.rs` — one reader or mutation owner per book, shared in-process with the TypeScript `ReaderSessionGate`. It is not cross-process; SQLite compare-and-swap guards cover that case.
- `epub_preflight.rs` — bounded structural and rights check of downloaded bytes before they are written.
- `sync_http.rs` (`verify_sync_recoverability`) — native transport reads the remote object and records evidence.
- `src/lib/sync/materialization-contract.ts` — typed requests, strict reply decoding and the closed outcome vocabulary.
- `src/lib/sync/materialization-session.ts` — lease, capture, snapshot, plan, commit, refresh and release ordering over injected ports.
- `src/lib/sync/foreground-projection.ts` — the [projection stage](sync.md#foreground-projection-stage) of a user-started synchronization: selects publications with unobserved heads and aggregates one report; `App.svelte` injects it into the foreground session.
- `src/lib/sync/annotation-review.ts`, `resume-review.ts` and `content-lifecycle.ts` — pure review and confirmation planners with no I/O.
- `src/lib/sync/publication-read.ts` — one cancellable body read under its own foreground ticket.
- `src/AnnotationReview.svelte` and `src/ResumeReview.svelte` — presentation of the two explicit reviews.

Authority: the caller never supplies a provider URL, scope or credential. The native transport resolves them from the provider store, and provider work for a body read or a verification runs under a foreground ticket admitted by `sync_foreground.rs`. The lease, v2 read, leased write and materialization mutation commands accept only the trusted main window.

## Reader files and frame isolation

Publication frames are same-origin blob documents: the engine builds each section as a blob and renders it in a frame that shares the application origin. Script stripping and the per-document CSP are defence in depth, not an isolation boundary, and native isolation evidence remains open. The app declares a Tauri AppManifest with a per-command allowlist: each of the 39 registered commands (`COMMANDS` in `src-tauri/build.rs`) is granted to window `main` alongside `core:default`, with no `deny-*` entries and no platform filter, and `scripts/native-config.test.mjs` keeps the handler list, the manifest and the grants equal. The trusted-window checks and typed contracts listed above still apply. The allowlist separates windows, not documents, so it is not an isolation boundary for publication frames. Nothing here is installed-device evidence; the installed-runtime isolation test (NFR-02) is deferred to M6.

- `local_import.rs` — native import of a user-selected EPUB: bounded base64 decode, SHA-256 identity, `epub_preflight.rs` and the catalog insert, returning `imported` or `duplicate` or a code-only refusal. It is separate from `library_store.rs` to avoid a cycle with the preflight, and it is the only native command for a user import. The preflight applies per-entry declared-size refusal: an entry whose declared expanded size disagrees with its data is rejected, never trusted.
- `src/lib/publication-import.ts` — `importSelection`, which resolves to a typed `ImportOutcome` (imported, duplicate, cancelled, refused, unavailable) and rejects only for unexpected failures.
- `src/lib/reader-resume.ts` — `planResume` and `ResumeLocator`: an unresolvable or unverifiable saved locator becomes a fallback plan that keeps the original until the first user navigation.
- `src/ReaderNotices.svelte` — presentation of the retained failed save with its retry, and of the locator-fallback notice. `src/lib/obsidian-export.ts` returns a typed `ExportOutcome`, with a safe copy download when a direct write is denied or unavailable.

## Security and DRM

Treat publication content as untrusted; isolate scripts, resource access and native IPC. Validate paths and archive sizes. No plaintext protected books or DRM credentials in sync. Rights checks must cover copy/export/sync. LCP certification and Adobe SDK contracts, supported platforms and costs require separate feasibility checks.

Minima uses MPL-2.0 (file-level copyleft). Proprietary DRM SDKs, if integrated, must remain separately identifiable and their terms and distribution compatibility must be verified. No license compatibility is assumed.
