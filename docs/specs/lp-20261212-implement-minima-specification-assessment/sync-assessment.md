## Module: Synchronization

**Path**: `src/lib/sync/`  
**Agent**: code-reviewer

### Findings

| Requirements | Already implemented | Remaining launch work |
|---|---|---|
| SYN-002, 004–005, 013–015, 018–020 | Causal journal, durable SQLite capture, exact-sequence acknowledgement, bounded merge/CAS and required publication preparation in native composition | Reuse the coordinator under one application-owned session, drain deferred capture and distinguish each phase's result; add cancellation, teardown and safe retry. |
| SYN-003, 011, 022–023; DBX-003, DAV-001–002 | Both journal and immutable object adapters; native JSON and binary transport; validated identity/preflight and create-only behavior | Bind both transports to one trusted consent-bound session and verify conditional behavior with authorized live providers. |
| SYN-008–012; DBX-001–002/004, DAV-003–004 | Session factories accept supplied authorization; opt-in diagnostics exist | Implement native configuration and secure credentials, Dropbox browser PKCE/callback/refresh, WebDAV compatibility checks, status, disconnect and deliberate provider switch. |
| SYN-001, 016, 021, 024–025 | Per-device progress retained; guard-protected inactive highlight and book-metadata application | Invoke projection from orchestration; offer explicit remote-session resume without silently importing pace; report journal, content and materialization separately. |
| SYN-004, 015, 017, 024–025 | Explicit local-live and remote-only-live metadata review wired; explicit remote-only tombstone resolution implemented below UI | Preserve existing review and exact-head guards; complete annotation edit/delete/merge review, tombstone intent and metadata application without cross-lane fallback. |
| SYN-006–007, 023–027 | Last-merged advisory catalog, revision/head-bound selection and verified initial insertion | Expose selected download; define durable availability, guarded redownload and byte-only eviction; separate confirmed global tombstones from cache management. |

Use the current journal-backed catalog where appropriate. Initial insertion rightly refuses previously observed absence; do not broaden it to implement redownload. Preserve changes when outbox, lease or CAS guards defer materialization. A merged journal is not evidence that remote highlights are visible or EPUB content is locally available.

### Affected files

- `src/lib/sync/{journal,engine,coordinator,native-coordinator,native-http,persistent,materialization,inactive-highlights,book-materialization,selected-book,remote-catalog,catalog-availability,book-conflict,local-book-conflict,remote-book-conflict}.ts`.
- `src/lib/sync/{dropbox,webdav,publications,publication-providers}.ts`, `src/lib/storage.ts`, `src/{App,RemoteCatalog}.svelte`, `src-tauri/src/{sync_store,sync_http,book_conflict}.rs`, `docs/{sync,sync-probes}.md`.

### Risks

- Production activation before trusted native authorization, scope and provider verification; unintended upload during provider switching.
- Stale reviews, active-reader writes and pending local work must never become implicit causal parents or be silently overwritten.
- Journal capacity is finite; provide actionable safe recovery without assuming compaction was approved. Measure full-buffer transfer and cancellation on devices.
- Existing mocked providers, component tests and catalog E2E cannot close AC-09–13, AC-15 or AC-16 for installed apps and both providers.

### Tech debt

- Keep consent/session ownership, progress application and content lifecycle in focused modules. Preserve explicit transaction and lease ownership.
- Strengthen deterministic orchestration, limits, associativity and failure-path coverage. Preserve existing components rather than implementing them again from draft status tables.
