## Module: Reading, library, annotations, and export

**Path**: `src/App.svelte`, `src/RemoteCatalog.svelte`, `src/lib/` outside sync, `e2e/`  
**Agent**: code-reviewer

### Findings

- The working baseline already covers a minimal Foliate reader, ephemeral controls, CFI navigation, highlight and note editing, adaptive chapter time, device-local typography, and stale-session protection. Preserve these behaviors. Explicit invalid-locator recovery retaining the original value is missing; safe area, focus, back, rotation, native process lifecycle and touch selection still need installed-app verification.
- Reuse canonical native SQLite storage, incremental IndexedDB migration and the queued reader-session gate. A final save failure is reported but close can complete with no retained retry workflow; separate failed durability from lease release. Preview duplicate import may replace metadata under the same key; add a renamed duplicate acceptance case. Measure peak memory under representative and limit-size native imports.
- Preserve deterministic Markdown generation, guarded desktop replacement and safe update-copy. Native mobile save/share, cancel/revocation recovery and Flatpak portal behavior are not reached. Extend regression coverage for malformed markers, invalid UTF-8, BOM and preservation of user-owned text.
- The app already reaches advisory catalog inspection and explicit live book metadata choices against the last merged journal. No reached authorization/status/disconnect, selected download, eviction/global removal, annotation conflict review or cross-device resume flow was found.
- EPUB preflight checks declared ZIP limits and protection indicators; the reader removes active markup and applies a document policy. Establish measured parser/resource bounds and actual native IPC isolation before claiming untrusted EPUB support. Add sanitized operation errors before production provider integration; current frontend prints raw exceptions.
- Browser E2E covers synthetic EPUB 3 import, reading, export, reopen, semantic chapter time and typography; catalog conflict E2E mocks native IPC. Add EPUB 2, invalid CFI, mid-chapter reflow, touch/RTL, process termination and installed-platform acceptance. Verify AC-01–08, AC-14 and AC-16 at the corresponding runtime boundaries; sync AC-09–13/15 require separate live-provider evidence.

### Affected files

- `src/{App,RemoteCatalog}.svelte`, `src/style.css`, `src/lib/{engine,chapter-index,reading-pace,typography,reader-session,storage,library-repository,state-repository}.ts`.
- `src/lib/{epub-validation,export,obsidian-note,obsidian-export,native-library}.ts`, `e2e/{reader,catalog-conflict}.spec.ts`.

### Risks

- Browser reload, synthetic selection and mocked native invokes are useful regressions but do not validate native persistence, grants or touch interactions.
- Snapshot persistence must surface unsaved changes without discarding previously committed state.
- Keep minimally scoped temporary controls accessible and preserve the reader's existing presentation and export ownership contracts.

### Tech debt

- Keep native file, lifecycle and provider composition out of `App.svelte` where another module owns the job.
- Session-only theme, whitespace tokenization and richer locator envelopes need separate scope/decision treatment; do not promote unapproved proposals to release gates.
