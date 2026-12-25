---
docs-root: docs
---

<!-- status-discipline-block:v3 BEGIN — managed by bootstrap-status-discipline skill; do not edit between sentinels -->

## ⭐️ Session Boot — MANDATORY

Before responding to the user's first message in any session:

1. Obtain the current state. If a `[status-inject]` section already appeared in this conversation, that **is** `./STATUS.yaml` — use it and do not read the file again. Otherwise read `./STATUS.yaml` yourself; if only the legacy `./STATUS.md` exists, read that instead — the next `/update-status` will migrate it to YAML.
2. Summarise it in **one line** before any other action: the active plan (if any), the most recent completion, and the most relevant in-progress item or blocker.
3. **If `pending-consolidation` is a non-empty array**, append a second line right after the summary: `⚠ <N> plan(s) archived with unconsolidated spec deltas — see pending-consolidation in STATUS.yaml`. This is a visibility signal, not a blocker — never refuse to proceed because of it.
4. If nothing was injected and no status file exists, ask the user for current project context before proceeding.

## ⚠️ Status Discipline — MANDATORY

Invoke the `update-status` skill (`/update-status`) **proactively**, without waiting to be asked, at every one of these:

- a completed task or logical group of changes;
- a `git commit`;
- a milestone, phase transition, or workflow handoff;
- a significant blocker;
- an explicit user signal: `"stop"`, `"checkpoint"`, `"save progress"`, `"end of session"`, `"that's it"`, `"talk to you tomorrow"`.

A `[status-freshness]` reminder in the conversation means unrecorded commits have already accumulated — act on it at the next natural break. Its **absence proves nothing**: that counter lives in the plugin process and does not survive a one-shot `opencode run`, so the triggers above hold whether or not the sidekick plugins are deployed here.

Do **not** defer to session-end. `STATUS.yaml` is the source of truth between sessions and must reflect reality at every checkpoint.

<!-- status-discipline-block:v3 END -->

# Instructions for coding agents

This file defines repository-specific instructions for all coding agents working on minima. It applies to the entire repository, including application code, native commands, tests, scripts and documentation. Follow explicit owner instructions and preserve the approved product scope and architecture.

## Development container


The development environment is the image `ghcr.io/paolo-santucci/minima`
(`container/`, guide `CONTAINER.md`), built by the rules in
`container/common/RULES.md`. When you work inside it:

- Run `minima-bootstrap` once per container (idempotent; it never needs
  root) and `minima-smoke-test` when the environment seems broken. Use
  `--project` to include the checkout, `--full` for what CI runs.
- There is **no sudo**. Never try to obtain root, add packages at run time or
  disable SELinux; if a package or tool is missing, change
  `container/Containerfile` and say so.
- Never accept a licence on the user's behalf (`--accept-…` flags): ask.
- Never store tokens, keys or personal data in the repository, the image or
  logs.

When you change the container:

- Follow `container/common/RULES.md`: names, layout, required packages,
  what goes in the image and what in the bootstrap.
- **Never edit `container/common/`**: it is a submodule. Common changes go to
  `paolo-santucci/common-container`, then the submodule is updated.
- Keep `CONTAINER.md` in sync in the same commit (sections and tables listed
  in `RULES.md`, section 12) and `README.md`'s container section.
- Before committing: `shellcheck container/*.sh`, `bash -n` on every
  changed script, and parse `.github/workflows/container.yml` as YAML.
- The `Container image` workflow is the proof: an image change is done when
  it is green on the pull request. Report the run; do not claim checks you
  did not run.

## Product and scope

minima is a distraction-free, local-first EPUB reader for Linux, Android and iOS. The permanent reading view contains only the book and estimated time remaining in the chapter. Library, navigation, highlights, notes, typography and export controls are temporary and accessible.

- MVP: DRM-free EPUB 2/3, offline reading, persistent reading position and highlights, adaptive chapter reading time, safe Markdown/Obsidian export, Dropbox or WebDAV synchronization, conflict preservation, selective downloads, and validation/packaging on all three platforms.
- One active sync provider, no required minima account, no telemetry and no proprietary backend. Fedora is the reference development environment.
- Readium LCP and Adobe DRM are post-MVP, conditional on technical feasibility, licensing, certification and distribution constraints. Do not silently expand the MVP or bypass protection.
- Keep the project name lowercase, including user-facing branding. Preserve the existing minimalist design.
- License: MPL-2.0. Preserve existing license notices and use the MPL-2.0 SPDX identifier for new source files where appropriate. Third-party dependencies retain their licenses.

## Current status (2026-12-22)

Authoritative detail is in `STATUS.yaml`, `DEVELOPMENT.md` and the code; verify before relying on this summary.

- **Built and merged into `main`** (PR #43): the library, export and settings delta increments 1 to 3. That is pure library, ISBN, path and template modules, schema v3 to v8, journal v2 (`minima-journal-v2.json`, read-only v1 upgrade), device-local settings IPC and catalog metadata backfill. The remote library discovery of the same PR (listing, ranged reads, metadata extraction, `link_remote_file`, journal `sources`) is withdrawn, see below.
- **The sync folder is minima's own storage** (owner decision D18, 2026-12-21; spec `docs/specs/sp-20261221-app-owned-storage-spec.md`, PRs #55, #59, #58 and #57). Only minima writes there; minima never lists it and never reads a file it did not write. The discovery of PR #48 (listing, found and `Unsupported` cards, title reading, uploads of copies for vanished files) is gone from the frontend (R1). "Synchronize now" runs the journal cycle alone; the shelf shows local books and cloud cards for journal books not on this device, with tap to download, progress and cancel through `download_remote_object` and `cancel_remote_download`. A journal `sources` key is ignored on read and never written (OD-2). `Remove from library` deletes no remote object (OD-3); a missing object fails the download with the existing notice, with no listing or repair (OD-4). The native discovery modules and their 11 commands are removed (R2, PR #58; schema version 10 dropped the discovery tables), and the object download lives in `object_download.rs`. Covers travel as objects of their own, `minima-cover-v1-<sha256>`, through `upload_cover_object` and `download_cover_object` (cover objects (R3), 49 commands): once a run has published and applied the journal, minima uploads the covers of the books this device holds, create-only, then downloads the covers of cloud books. Each direction is capped at 200 per run; a downloaded cover is checked for format by its first bytes and for size (at most 256 KiB) and is inserted only if the device has no thumbnail; an unreadable cover counts as missing and is asked for again after one day; the step stops at the first error that applies to every book or after 5 failures in a row, and it never changes the run's outcome. Nothing runs at startup or on a timer. The two-device checklist (`docs/two-device-sync-checklist.md`) is written for UT-1 and has not been run.
- **Sync disclosure consent is version 4**: five ordered categories, the last one `book-covers` instead of remote library discovery, and no sentence about a disappearing file. A version 3 consent authorizes nothing until reconnect. A developer database created under version 1 must still be deleted.
- **Library UI slice 1 is merged** (PR #45): the local grid, with grouping and sorting from the View sheet (kept on the device), series folders, stored catalog metadata in `list_library`, and an English and Italian catalog for the new strings only (the app shows English). Its `ui-designer` audit (Chromium, mocked native layer) and quality gates were run.
- **Library UI slice 2**: progress bar and finished mark on covers, `Mark as finished` / `Mark as unfinished` (also on turning past the last page) and `Clear highlights and notes` with confirmation, in the interim book menu. Its `ui-designer` audit (Chromium, mocked native layer) and quality gates were run.
- **Not built yet:** the Settings page, the book-actions sheet, Removed books, selection bar and Export quote, Export sheet, the Italian UI, and the Obsidian export increment.
- **UI conformance part 1** (canon at `docs/canon/`, tokens, labels, focus) is merged; of the Part 2 screens only the slice 1 ones are built.
- **Not verified:** no installed Android, iOS or Flatpak smoke, no device (Playwright WebKit is not a device WebView), no live Dropbox or WebDAV run. Never describe them as verified.
- **Open owner decisions:** the v1-only client divergence; lowercase `productName`. The forced full listing and the date-and-size fallback for a weak or missing WebDAV ETag are closed as not applicable (OD-5): they concerned listed files, and the journal still requires a strong ETag.

## Sources of truth

Read the relevant documentation and implementation before changing behavior.

| File | Purpose |
| --- | --- |
| `README.md` | Product scope and entry points |
| `docs/requirements.md` | Requirements and acceptance criteria |
| `docs/architecture.md` | Architectural boundaries and security decisions |
| `docs/roadmap.md` | Phase order and product milestones |
| `docs/development.md` | Development environment and commands |
| `docs/poc.md` | EPUB proof of concept and its limitations |
| `docs/reading-core.md` | Reading state, chapter time, typography and migration |
| `docs/obsidian.md` | Markdown export and preservation contracts |
| `docs/sync.md` | Sync protocol, invariants and integration boundaries |
| `docs/sync-probes.md` | Live provider validation and credential handling |
| `DEVELOPMENT.md` | Current implementation status, CI evidence, remaining work and stable progress rubric |
| `docs/canon/product-vision.md`, `product-narrative.md` | Approved north star, promises, non-goals, decision principles and voice |
| `docs/canon/ui-design-bible.md` | UI design system: appearances (Paper, Night, E-ink), tokens, components, interaction and localization |
| `docs/references/README.md` | UX reference wiki: the sources behind the design rules. **Mandatory reading before any UX work** |
| `docs/references/mockups/README.md` | Approved screen mockups in Paper, Night and E-ink (PNG). Some images are stale or superseded; the README says which |
| `docs/specs/sp-20261218-library-export-settings-spec.md` | Approved delta: grouping and series, Settings, book actions, Obsidian export; its remote library discovery is withdrawn |
| `docs/specs/sp-20261221-app-owned-storage-spec.md` | Approved delta: the sync folder is minima's own storage (D18), cover objects, disclosure version 4 |

**UX best practices are mandatory.** Before any UX, interaction, copy or styling work (a screen, a sheet, a control, a notice, a string, a token), read the UI design bible, then the UX reference wiki index `docs/references/README.md`, then the wiki pages it points you to for your task, and look at the matching approved mockups in `docs/references/mockups/` (all three appearances: Paper, Night, E-ink). Apply the referenced practices (calm technology, progressive disclosure, Fitts and Hick, Raskin on modes and undo, WCAG 2.2, reading typography, e-ink behaviour, mobile platform rules) and say in the commit or PR which wiki pages and mockups you followed. Precedence: product vision, then the spec, then the UI design bible; the wiki explains the reasoning and adds no requirements. Mockups illustrate the bible: where a mockup image disagrees with the bible, the bible wins, and a mockup marked superseded in the mockups README is not a target. Do not ship UI that skips this step. Follow the wiki's rules when you update it: never copy copyrighted or copyleft text, and update a page when you learn something new about its source, for example on a physical e-ink device. Run `ui-designer` against the bible and mockups before declaring a UI increment done.

Design decisions in `docs/` express the intended architecture. Their implementation-status notes can lag behind the code. Where existing APIs disagree or the code is unclear, use the documented design intent to resolve the disagreement, rather than perpetuating accidental implementation details. Verify current behavior against code, tests, HEAD and CI; do not infer completion from an old status note. If a necessary change alters the design or a module boundary, update the corresponding document in the same commit. Do not quietly reinterpret confirmed requirements or waive security invariants.

## Stack and boundaries

- Tauri 2 native application shell; Rust (stable, edition 2021), rusqlite with bundled SQLite, Serde and typed Tauri IPC.
- Svelte 5, TypeScript, Vite, pinned foliate-js rendering engine. Use the existing Svelte 5 reactivity conventions and component syntax.
- Vitest for TypeScript unit/integration tests; Playwright for browser E2E; Rust unit and integration tests for native behavior.
- `src/App.svelte` and UI components are presentation/composition code, not persistence, transport or protocol implementations.
- `src/lib/` contains domain models, reader adapter, state/library repositories, reading pace/time, export and other focused capabilities. `src/lib/sync/` contains journal, reconciliation, provider adapters and synchronization composition.
- `src-tauri/src/` owns native persistence, filesystem access, validation, transport and IPC command registration. Keep SQL in native repositories and schema/migration files; never issue arbitrary SQL from the UI.
- `e2e/`, colocated `*.test.ts` files and Rust test modules exercise behavior at their corresponding boundaries.
- `scripts/` contains build preparation and narrowly scoped development probes. Do not turn probes into production integrations.

Preserve the documented PublicationProvider, ReadingEngine, PublicationLocator, AnnotationRepository, RightsManager, StorageProvider, SyncEngine and ExportEngine boundaries. Some are architectural roles rather than existing symbols; do not create empty abstractions just to match their names.

SQLite is the native local source of truth. IndexedDB is the browser-preview store and a legacy migration source, not a fallback for failed native writes. Keep pure domain code independent of Svelte, Tauri, SQLite and provider SDKs. Native capabilities are exposed through minimal typed IPC contracts, not direct frontend access to arbitrary paths, SQL or HTTP.

## Core principle

Prefer explicit code at the call site over helper indirection when the code controls behavior, ownership, or synchronization.

Follow TDD, Clean Code, SOLID and the Single Level of Abstraction Principle (SLAP). Do not interpret these as permission to add layers, wrappers, interfaces or classes without a real responsibility.

Document public APIs and non-obvious design decisions with native documentation conventions: Rustdoc (`///`, `//!`), TSDoc/JSDoc (`/** ... */`) for TypeScript, and concise comments for Svelte and SQL when appropriate. Explain why a decision was made, which contract it preserves, what is being traversed or searched in a non-obvious loop, and why its exit condition or ordering matters. Do not narrate obvious syntax.

## Modularity

Features are self-contained modules that expose narrow interfaces to the core or composition root. A feature must not know which other feature is consuming it, nor depend on the core's orchestration. It accepts only the inputs, dependencies and state needed to produce its output. The core orchestrates interactions between features. Feature implementations do not call each other directly; compose them through explicit contracts at the core. Shared domain types and lower-level self-contained utilities may be imported without creating peer-feature coupling. Adapters implement the ports they need; dependency direction is toward stable abstractions and domain contracts, not toward UI or concrete peer implementations. No circular imports or hidden service locators.

**A new job gets a new module.** When a change introduces work this tree did not do before (directory enumeration, background scheduling, keeping a cache in step with a row), ask whose job it is, not which existing file happens to need it first. If no module owns that job, create a focused Rust module, TypeScript module or Svelte component with its own narrow interface. Do not teach the first caller an unrelated capability or repeat the same computation across callers.

Two symptoms indicate that a file has taken on a new responsibility rather than deepened its existing one:

- **Its dependency list grows sideways.** New imports from unrelated capabilities or platform layers often indicate a new job.
- **Its halves stop sharing anything.** Unrelated sections have disjoint dependencies, state, invariants or reasons to change, yet compile and evolve together.

Apply the second-caller test: would another caller have to copy the code instead of asking the module that owns the capability? Search for existing implementations before concluding that there is no second caller. Prefer extending a coherent existing API to introducing a competing one.

This does not contradict the helper policy. A self-contained algorithm or data-structure utility with a named responsibility is a legitimate module. An indirection that hides control flow, resource ownership or synchronization is not. The distinction is responsibility, not line count or call count.

Split at the moment the new job appears. If the change exceeds the documented shape of a module, update its architectural description in the same commit. Avoid speculative splits, empty modules and pass-through layers.

## Helper policy

Do not introduce or retain helpers whose main effect is to hide:

- fallback selection or the choice of a data source;
- lock/lease acquisition or release, transaction boundaries or async ordering;
- ownership transfer, borrowing or resource lifetime;
- buffer selection, cleanup ordering or rollback;
- early returns, error propagation or failure routing.

Prefer small local duplication to indirection that makes these decisions invisible. Never wrap an API call in a function whose sole purpose is calling it. A typed adapter implementing a real platform, persistence, provider or IPC boundary is not a redundant wrapper if it establishes a contract (for example typed serialization, dependency inversion or policy enforcement).

Helpers are acceptable for reusable mathematical transformations, format conversion, data-structure operations, self-contained algorithms, substantial repeated behavior, or genuinely complex branching that would otherwise make the caller unreadable. A single-use helper is normally inlined; a distinct responsibility or a demonstrably clearer self-contained algorithm is an exception, not an excuse to hide lifetimes or failures. Do not factor out identical-looking code that has different semantics or may need to evolve independently.

## Locking, ownership and lifetime

Keep synchronization and resource lifetime visible in the caller.

- Acquire a mutex, read/write guard, lease or transaction in the function that begins using the protected resource. Release it in the same lexical/control path, or in one explicit, paired teardown path.
- Prefer Rust RAII, lexical scopes and explicit `drop` where early release matters. In TypeScript use explicit `try/finally`, cancellation and paired cleanup; use Svelte lifecycle cleanup for listeners, subscriptions and resources. Do not return from a convenience helper with a lock held. An explicitly approved guard/lease abstraction must make its ownership and release contract visible to its caller.
- Never hide read/write lock transitions. Avoid holding synchronous Rust locks across `await`, network I/O or callbacks. When async synchronization is necessary, document the protected invariant, acquisition order, cancellation and error behavior.
- Do not use shared mutable global state, `Arc<Mutex<_>>`, unsafe cells, promises or background tasks simply to evade ownership or lifecycle design. Prefer ownership, borrowing, immutable snapshots, message passing and bounded queues.
- Respect Rust's borrow checker, `Send`/`Sync` bounds and compiler/linter checks. Do not add blanket lint suppressions, unsafe trait implementations or unchecked casts to silence synchronization or lifetime problems. If unavoidable unsafe code is explicitly justified, isolate it and document its safety contract.
- Release reader-session leases only after queued saves settle, including failure and teardown paths. Invalidate stale callbacks before releasing resources; prevent an old session from writing into a new one. The in-process reader gate is not a cross-process lock.
- Keep SQLite transactions and compare-and-swap guards authoritative for durable state and cross-process concurrency. Do not replace them with a frontend flag or in-memory mutex.

## Error handling and contracts

Assume validated upstream contracts are valid. Check untrusted inputs and failures at their owning boundaries, not repeatedly in every downstream helper.

- Rust: use typed `Result<T, E>` and domain-specific enums when useful, `Option<T>` for genuine absence, and `?` or explicit `match` for propagation. Do not emulate C integer status codes. Avoid `unwrap`, `expect`, unchecked indexing and panics in production paths that can fail with external input, I/O or user state. Test assertions and documented, genuinely proven invariants are distinct.
- TypeScript: use precise types, discriminated unions for expected domain outcomes (including contention, conflict and deferral), and propagate unexpected failures through rejected promises or explicit errors according to the existing contract. Await or explicitly handle every fallible asynchronous operation. Never swallow a rejection merely to continue a dependent operation.
- Stop the failing operation as early as possible and propagate errors to the boundary that can report, recover or retry. A bounded retry, independently queued operation, or documented recovery path may continue if its contract allows it; never pretend the failed operation succeeded.
- Validate nullable/optional critical inputs at the highest relevant boundary before calling downstream functions. Use Rust pattern matching and TypeScript narrowing, not repeated null guards, non-null assertions or unsafe casts that conceal programmer errors. Distinguish `null`, `undefined`, absent data and a default value when they have different meaning.
- Keep checks for locally owned failures such as storage errors, missing rows, failed allocation where recoverable, cache misses, failed decoding, provider errors, unavailable platform capabilities or concurrent revisions. Boundary validation of EPUB, JSON, IPC, remote provider replies and user-selected files is mandatory.
- Collapse equivalent fallbacks into one visible path near the top of a function where practical. Do not silently switch native storage to IndexedDB, downgrade security, overwrite a conflict, or discard a failed synchronization operation.
- Present actionable errors at the UI boundary. Keep credentials, authorization headers, personal annotation text and sensitive paths out of diagnostics unless strictly necessary and explicitly permitted. Preserve error categories without exposing secrets.

## Editing and coding style

- Prefer editing coherent existing code to adding another abstraction. Minimize new symbols, cross-file entry points, state and data structures. Write the least code that satisfies the full contract, not the least code that makes a test pass.
- Reuse and extend existing APIs where appropriate. Avoid duplication of algorithms, rules and invariants; local duplication is preferred only when a helper would obscure behavior, ownership or synchronization.
- Keep public API minimal. In Rust, private by default, then `pub(super)` or `pub(crate)` as needed, and `pub` only for intentional external contracts. In TypeScript export only supported module contracts. In Svelte expose only necessary props/events. Keep implementation details private.
- Use structs and enums with inherent implementations and traits in Rust; interfaces, discriminated unions, object types and classes in TypeScript when useful; props and composition in Svelte. Prefer composition and explicit dependency injection to inheritance, macro-generated pseudo-classes or artificial hierarchies. Traits/interfaces define real substitutable contracts; use callbacks for behavior only when the responsibility requires them. Do not introduce macros to conceal ordinary control flow.
- Group numerous related parameters into a typed request, configuration or value object with a clear contract. Do not use arbitrary argument bags, untyped maps or large shared context structures to avoid defining dependencies.
- For structural equality use derived `PartialEq`/`Eq` where valid in Rust, and explicit semantic comparisons or existing structural equality for TypeScript domain values. Use byte equality only for canonical byte sequences with defined representation (e.g. hashes or immutable bytes). Never compare raw Rust struct memory, padding or arbitrary JSON serialization as a substitute for semantic equality.
- Prefer linear control flow, guard clauses, early returns, exhaustive `match`/discriminated-union handling and straightforward loops. Aim for no more than two or three explicit conditional branches per function where practical. Never nest conditionals and switches/matches more than three levels; refactor coherently without hiding resource decisions or fragmenting one job into meaningless helpers.
- Maximum aggregate cyclomatic complexity per handwritten source file: 500. Split files by responsibility before exceeding it. Use a consistent language-appropriate analyzer when available, count all functions/methods, and report if measurement is unavailable. Do not mistake lines of code for complexity, exclude code to game the metric, or add a new tool/dependency solely to manufacture a passing result.
- Do not add no-op uses of unused parameters (`void arg`, `let _ = arg`) solely to silence warnings. Remove unnecessary parameters from private APIs. If an external callback or public contract requires an unused parameter, use the idiomatic underscore name or an appropriate destructuring pattern while preserving the contract.
- Respect Rust ownership and RAII instead of manual free functions; release browser object URLs, publication handles, event listeners, timers, subscriptions and other explicit resources using their real APIs. Do not rely on JavaScript garbage collection for externally owned resources or native teardown.
- Use idiomatic `Option` matching and explicit nullish checks instead of C null-pointer macros. Use `strict` TypeScript and preserve existing compiler settings; avoid `any`, double casts, broad suppression comments and unchecked parsing at boundaries.
- Document public APIs (including error/absence semantics, concurrency and ownership contracts) and non-obvious decisions. Prefer Rustdoc `# Errors`, `# Panics` and `# Safety` sections where applicable, and TSDoc/JSDoc for contracts. Comments in English, consistent with the existing codebase.
- Follow local formatting conventions; use rustfmt for Rust. Do not reformat unrelated code, regenerate unrelated files or introduce a formatter/linter configuration change without a concrete reason.

## Cross-platform types and formatting

Linux, Android and iOS differ in architecture, pointer width, filesystem semantics, WebView behavior and native capabilities. Preserve portability rather than inferring the platform from the development machine.

- Use Rust's typed format macros (`format!`, `write!`, `println!`) with the actual type and Display/Debug as appropriate. Do not introduce C printf length specifiers or cast values simply to satisfy formatting. If unavoidable C FFI is explicitly required, use correct ABI types and portable format specifiers for that boundary.
- Use `usize` for in-memory indexing and sizes, fixed-width integers for persistent or wire formats where specified, and checked conversions (`TryFrom`, `checked_*`) at boundaries. Do not serialize pointer-sized assumptions into durable schemas.
- In TypeScript, use typed formatting/interpolation; use `number` only within its safe integer range for integer identifiers, sizes and counters. Where a native or wire contract requires greater precision, define a lossless representation explicitly (for example a decimal string); do not silently coerce to a lossy number or assume BigInt is directly JSON-serializable.
- Use portable path APIs, explicit UTF-8/byte handling and platform capability detection. Distinguish byte lengths from JavaScript UTF-16 code units. Use scoped native capabilities and existing conditional compilation; keep desktop-only APIs out of mobile builds. Do not assume Linux CI validates iOS/Android, native IPC runtime or all WebView behavior.

## Parallelism, performance and optimization

The C project's OpenMP, pixel-vector, aligned-buffer and assembly rules translate into measured, portable optimization, not mandatory C-specific mechanisms.

- Consider parallelizing expensive independent iterations only when measurements show a benefit after scheduling, transfer and synchronization overhead. Do not parallelize small loops mechanically. Preserve deterministic output, ordering contracts and a serial fallback; avoid false sharing, unbounded concurrency and overlapping writes.
- Use safe Rust iterators/slices and bounded work; choose a parallel iterator library or worker architecture only if justified by benchmarks and compatible with the supported platforms. Do not introduce Rayon, Web Workers, SIMD or other dependencies/features merely to satisfy a blanket rule.
- Keep CPU-intensive parsing/hashing or blocking I/O off the UI event loop when warranted. Do not confuse concurrent async I/O with CPU parallelism. Preserve cancellation and memory bounds.
- Prefer compiler auto-vectorization and safe representations. If low-level SIMD becomes relevant, guarantee alignment through the type or verified allocation and ABI contract; use unaligned loads where appropriate. Never promise alignment of an ordinary array or slice solely from incidental addresses or use unsafe assumptions to force optimization. Guard architecture-specific instructions with target/feature checks and provide portable behavior. RGBA-specific C types and OpenMP directives have no role in the current reader stack.
- Measure before and after performance changes with representative EPUBs, library sizes and target environments. Inspect optimized Rust assembly when relevant (for example `cargo rustc --release --lib --manifest-path src-tauri/Cargo.toml -- --emit=asm`), and profile production frontend builds with browser/WebView tools. Compare portable release builds with local target-specific experiments without enabling host-only CPU instructions in distributed packages. Report the workload, build configuration, measurement and tradeoffs. If profiling or assembly inspection cannot run, say so; do not claim measured improvements.

## Storage, synchronization and security invariants

- Treat EPUBs, provider responses, remote journals, legacy data, Markdown files and IPC inputs as untrusted. Keep bounded validation, archive/path checks, active-content isolation, external-link restrictions and least-privilege native commands. Do not weaken preflight or sanitization to make a test fixture work.
- Keep SQL behind typed Rust repository APIs, use parameterized statements and explicit transactions, and keep schema/migration definitions with the persistence layer. Do not expose arbitrary SQL through IPC, or place queries in Svelte, TypeScript domain modules or provider adapters. Preserve data through migrations; never overwrite a canonical native row with stale IndexedDB data.
- Use SHA-256 publication identity and immutable EPUB bytes; retain existing size limits and validate identity/format/rights before materialization or transfer. Catalog reads must not load book BLOBs. Never sync live SQLite databases.
- Keep the causal, versioned journal, explicit observed parents, stable operation/highlight IDs, tombstones and per-device progress. Preserve conflicts instead of silently choosing a winner by clock or position. Distinguish cache eviction from logical deletion.
- Preserve atomic outbox staging, sequence-aware acknowledgement, journal revision CAS, atomic observed-version updates and echo suppression. Never acknowledge a newer local mutation with an older snapshot; never turn a remote projection into a duplicate local edit.
- Use conditional remote writes, strong WebDAV ETags and Dropbox revision semantics; no unconditional overwrite. The sync folder is minima's own storage: never list it, and never read a file minima did not write there. Publish metadata only after required immutable EPUB objects are verified available, with one owner-approved exception decided in `publications.ts`: exception B, a book whose content this device does not hold is published without its object. Every book this device holds is uploaded and verified first. Bound retries, requests, replies and queues.
- Never activate production sync, background scheduling or network access before the appropriate consent, scope, credential storage, conflict handling and provider validation are in place. The sync disclosure is version 4 with five ordered categories (library metadata, highlights and notes, per-device progress, referenced EPUB files, book covers), and a version 3 consent authorizes nothing until the user reconnects; any change to what is sent or read from the provider needs a new version, and native code validates the exact version and tuple on read. Use HTTPS with the existing redirect, scope and header restrictions. Keep credentials in OS secure storage when implemented; never persist or log tokens in plain text, add real credentials to fixtures, or run live probes without permission and an explicitly selected owned test folder.
- Keep Markdown export deterministic and idempotent: one note per publication fingerprint, stable highlight IDs, managed-region checksum, preservation of user text/frontmatter outside that region and explicit refusal of unsafe merges. Use the existing native dialog/capability boundary and atomic replacement strategy; do not claim cross-process atomicity where it is not guaranteed.
- Protected or unsupported publications fail closed. Do not export, synchronize or otherwise expose unauthorized plaintext or DRM credentials. DRM integrations require separate approval and feasibility/licensing checks.
- Reading time remains an estimate; preserve existing rules excluding inactivity, navigation jumps and invalid samples. Keep typography preferences local to the device unless requirements explicitly change.

## Validation

Use test-driven development where feasible: reproduce a bug or express the new contract, implement the smallest coherent change, and run the narrowest relevant test/build target. Cover failure, absence, conflicts, concurrency, retry, rollback and cancellation where relevant. Prefer deterministic fixtures and injected adapters to sleeps, live credentials or external services. Do not delete, skip or weaken tests to obtain a green build.

Reference setup: Git, Node.js 22+, npm, stable Rust and the Tauri platform prerequisites in `docs/development.md`. The postinstall script prepares the pinned Foliate engine. Keep dependencies and build reproducibility under control; follow the existing lockfile plan rather than inventing lockfiles.

Commands (from the repository root, unless indicated):

```sh
MINIMA_FOLIATE_SOURCE="$HOME/.cache/minima/foliate.tar.gz" npm ci  # archive: docs/development.md
npm run check
npm test
npx vitest run src/lib/sync   # subset; `npm test -- <path>` still runs the whole suite
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
npx playwright install --with-deps chromium webkit
npm run test:e2e
```

Select the specific test file/filter and Rust test name for narrow checks. Run broader checks when shared contracts, IPC, schema, rendering or concurrency change. Review relevant dependency audit and CI results. Use Clippy when available and appropriate, without claiming it is an existing CI gate. The current workflow in `.github/workflows/ci.yml` is authoritative for CI commands and jobs.

Local development: `npm run dev` for browser preview; `npm run tauri -- dev` for native development with prerequisites. Native and mobile packaging/runtime validation requires the corresponding platform tools (Linux, Android SDK/NDK, macOS/Xcode for iOS). Browser E2E, Linux native compile/tests, interactive native IPC, physical device tests and live provider tests are distinct validation levels.

Never report a test/build as passed unless the relevant execution actually completed successfully. A queued or in-progress CI run is pending, not green. Record test scope, failures, unavailable tools and unverified behavior.

## Looking at the app on a device (Device preview)

You have no emulator or simulator in a cloud session or in the development container without `/dev/kvm`, and iOS builds need macOS. To see or operate the packaged application, use the `Device preview` workflow (`.github/workflows/device-preview.yml`): GitHub-hosted runners build the app through `scripts/native/android.sh` and `scripts/native/ios.sh`, run one Maestro flow on the Android emulator and on an iOS simulator, and return screenshots, the view hierarchy and logs. It is a batch run, not a live session: you write the whole interaction first, then read what happened. Expect about 20 minutes or more per run, so plan a flow that answers several questions at once.

When to use it: before declaring a UI increment done on mobile, to compare a screen with its mockup, or to check that a build launches. When not to: for anything `npm test`, `npm run test:e2e` or the Rust tests can answer.

1. **Write the flow** as a `.yaml` file under `.maestro/` (start from `.maestro/preview.yaml`; reference: <https://docs.maestro.dev>). Select elements by the accessible names the application already exposes (visible text, `aria-label`); never add a test hook, id or IPC command for a flow. Add `takeScreenshot: <name>` after every step you want to see. Commit and push the flow on your branch. A pull request that changes `.maestro/**` or the workflow starts a run by itself.
2. **Dispatch** on your branch (the workflow must already be on `main`; pushing and dispatching follow the same authorization as any other push):

   ```sh
   gh api -X POST repos/paolo-santucci/minima/actions/workflows/device-preview.yml/dispatches \
     -f ref=<branch> -f 'inputs[target]=both' -f 'inputs[flow]=.maestro/<flow>.yaml'
   ```

   `target` is `both`, `android` or `ios`; pick one when the question is about one platform.
3. **Find the run and wait.** Do not poll in a loop: check when you are woken, or after a delay of several minutes.

   ```sh
   gh api 'repos/paolo-santucci/minima/actions/workflows/device-preview.yml/runs?branch=<branch>&per_page=1' \
     --jq '.workflow_runs[0] | [.id, .head_sha, .status, .conclusion] | @tsv'
   gh api repos/paolo-santucci/minima/actions/runs/<run-id>/jobs \
     --jq '.jobs[] | [.id, .name, .status, .conclusion] | @tsv'
   ```

   Confirm `head_sha` is the commit you mean to look at.
4. **Read the result.** The job log always works; it carries the Maestro output, the lane logs on failure and the screenshots as base64 between `BEGIN DEVICE PREVIEW PNG` and `END DEVICE PREVIEW PNG` markers:

   ```sh
   gh api repos/paolo-santucci/minima/actions/jobs/<job-id>/logs > job.log
   awk '/^[^ ]+ -----BEGIN DEVICE PREVIEW PNG/ { name = $0; sub(/^.*PNG (android|ios) /, "", name); sub(/-----$/, "", name)
          gsub(/\//, "_", name); out = name ".b64"; next }
        /^[^ ]+ -----END DEVICE PREVIEW PNG/ { close(out); out = ""; next }
        out != "" { sub(/^[^ ]+ /, ""); print > out }' job.log
   for f in *.b64; do openssl base64 -d -in "$f" -out "${f%.b64}"; done
   ```

   Then open the PNG files and look at them. The step "Print the accessible text of the last screen" lists the names a flow can select; when a flow fails, the screenshot Maestro took at the failing step is among the printed ones. The complete record (every screenshot, `hierarchy.json`, the Maestro report) is the artifact `device-preview-android` or `device-preview-ios`; downloading it needs the artifact store host in the session's network (`gh api repos/paolo-santucci/minima/actions/artifacts/<id>/zip`).
5. **Report what you observed**, with the run URL and the commit. A failed, cancelled or timed-out run is not a look at the app.

A preview is not evidence. Never record it in `docs/evidence/register.json`, never count it toward `MC-03` or a release gate, and never describe a lane as smoke-tested because of it: the import, open, navigate, reopen and SQLite steps of `docs/native-smoke.md` remain an operator's observation. A hosted emulator or simulator is also not a physical device: gestures, the on-screen keyboard, performance and e-ink behaviour stay unverified.

## Autonomous development workflow

Use the approved roadmap and `DEVELOPMENT.md`; advance the next dependency-ordered increment rather than inventing requirements. At the start of each execution:

1. Discover the Git/GitHub tools actually available and their capabilities. Read the repository, current branch and HEAD, applicable instructions, roadmap, specifications, current code, open issues/PRs and relevant CI status/logs.
2. Resume from the actual HEAD, including work by other contributors. Fix the first relevant reproducible CI failure or, where CI is pending/unavailable, select a safe independent increment if possible. Do not let a pending CI run by itself prevent concrete work.
3. Implement a coherent, testable increment, add regression coverage, run available checks, and update the existing progress/design documents when justified by evidence.
4. Commit atomically, on the feature branch for the current increment (for example `feature/m4-materialization`), and publish it through a pull request targeting `main`. Check the existing branches and open PRs first rather than recreating them. Respect any owner-approved branch and protection changes. Do not commit directly to `main`, force-push, merge, or publish a release without authorization.
5. Check the expected HEAD before publishing, use a fast-forward/expected-SHA guarded update when the tool supports it, and verify the resulting HEAD and PR. If HEAD changed, reread and reconcile rather than overwriting work. Check whether a failed write was applied before any bounded retry. Never bypass approvals or permissions.
6. Inspect GitHub Actions for the new commit and report observed results. Do not create fake commits or cosmetic changes to fulfill a schedule. If genuinely blocked, attempt an independent approved increment or report the exact blocker and minimal next action. Do not modify secrets, permissions, external services or licensing without owner authorization.

## Progress reporting and diagnostics

For scheduled or manually triggered autonomous development runs, follow the owner's reporting instructions. Report in Italian, with concrete changes, commit/PR links, test results, blockers and next roadmap increment. Preserve the existing progress rubric v1 in `DEVELOPMENT.md`: phase weights within MVP are 15%, 20%, 15%, 30%, 20%; overall roadmap weights are MVP 85%, post-MVP DRM 15%. Criteria within each phase are equally weighted, scored 0 (absent), 0.5 (partial or unverified), 1 (verified within scope). Keep the established criteria, including physical-device/live validation; do not count implementation as complete without verification. Do not inflate progress or change weights/criteria without explicitly documenting and justifying an approved methodology change.

Show previous/current progress for every roadmap phase, MVP and overall including DRM, on a comparable 0–100% two-series bar chart, with deltas in percentage points. Values are estimates; reconstruct the previous baseline from evidence or mark it N/D. Documentation-only rule changes do not increase product implementation progress.

Include GitHub diagnostics on every such execution, including blocked or zero-progress runs: date/time and duration if known, known trigger type, available and actually invoked read/write/CI tools, their observed outcomes, sanitized real errors, verified initial/final HEAD, commit/CI links, any approval required, and precise reason for zero advancement. Distinguish verified read access, untested write capability, successful write and failed write. A permissions flag, report or completed automation is not proof of a code change. Never invent results.
