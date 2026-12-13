## Module: Native persistence, transport, and IPC

**Path**: `src-tauri/src/`, `src/lib/sync/native-*.ts`  
**Agent**: code-reviewer

### Findings

- SQLite already stages book and reading-state changes in the write transaction, coalesces by sequence, and commits journal revision and exact outbox acknowledgement together. Guarded highlight and metadata projection and selected book insertion update observations atomically. Projection checks expected local state and prevents outbox echoes. Existing component tests cover rollback, contention, stale acknowledgements and canonical native data.
- Native JSON and immutable binary transport already exists: bounded HTTPS, no redirects, validated protocol paths/headers, conditional journal writes and create-only EPUB writes. Binary data uses Base64 across IPC and raw network bytes. `nativeSyncCoordinator` and `nativeSelectedDownload` have no application caller; the composition and tests do not establish native transport runtime or live-provider behavior.
- Scope and authorization currently come from the caller. Production requires native-owned approved destination and provider configuration, platform secure storage, credential lifecycle and one active provider. Verify effective command authorization in the three native WebViews; CSP and registered commands alone do not establish isolation.
- Read-only advisory catalog and book-conflict paths are integrated over the last merged journal. Inactive highlight projection is composed but not invoked; progress choice, annotation conflict review, cache eviction and ordinary global removal remain missing. Native resolution primitives must remain anchored to exact reviewed heads. `books.data` is non-null and previously observed absence is refused by initial insertion; design a guarded restoration path before introducing eviction.
- Native insert rechecks size and byte identity; structural and rights checks currently run upstream in TypeScript. Document and enforce mutation/validation authority, including consistency between projected highlights, observed IDs and the causal journal. Preserve CAS and rollback while extending coverage.
- Legacy migration is incremental and native-first. A versioned schema evolution and restart/recovery evidence are needed before changing availability storage. Desktop note replacement is guarded but not a cross-process file CAS.

### Affected files

- `src-tauri/src/{library_store,reading_store,sync_store,book_conflict,sync_http,lib,obsidian_file}.rs`, `src-tauri/src/sync_schema.sql`.
- `src/lib/storage.ts`, `src/lib/sync/{persistent,native-repository,native-http,native-coordinator}.ts`, `src-tauri/tauri.conf.json`.

### Risks

- An empty outbox is a projection guard, so scheduling must drain bounded batches and report deferrals.
- A single coordinator instance does not alone enforce single-flight at application scope; stale sessions must be invalidated.
- Bounded full-buffer transfer does not prove memory or cancellation behavior on native devices.
- A converged journal may still have unapplied reader state or unavailable content.

### Tech debt

- Clarify native/TypeScript validation ownership and run defensive native acceptance checks.
- Define sanitized diagnostic and cancellation contracts; do not expose raw provider error bodies or secrets.
