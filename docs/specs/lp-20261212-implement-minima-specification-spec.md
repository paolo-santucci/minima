# [LP-SPEC] Complete MIN-SPEC-001 for a coordinated iOS, Android and Linux Flatpak launch

```yaml
# metadata
project: minima
version: 1.0.0
supersedes: null
context-priority: high
```

**Date**: 2026-12-12
**Author**: lp-spec-writer
**Status**: approved
**Plan ref**: `${docs-root}/plans/lp-20261212-implement-minima-specification-plan.md`

---

## 1. Context & Problem

### 1.1 Current state

The implementation baseline is `main` at `60eca28` (merge of PR #1). [CI run 48957737097](https://github.com/paolo-santucci/minima/actions/runs/48957737097) passed frontend checks, Chromium/WebKit browser E2E and Linux Rust library tests. It did not validate installed native apps, Flatpak, physical devices or live providers. The requirements source, [`MIN-SPEC-001`](../Minima-Specification.md), was authored against `e54b2f2`; its implementation-status tables are historical. See the [merged assessment](lp-20261212-implement-minima-specification-assessment/lp-20261212-implement-minima-specification-assessment.md) for the updated baseline.

The work is best understood in three tiers, and this plan must never blur them:

**Tier 1 — Landed components (code plus automated test at repository level, present at `60eca28`).** These exist and are to be preserved and extended, never re-implemented:

| Area | Landed at `60eca28` |
| --- | --- |
| Reading | foliate-js adapter behind a `ReaderEngine` boundary, CFI navigation, internal link/TOC resolution, selection and highlight drawing, transient reader controls, adaptive chapter-time and per-publication pace, device-local typography |
| Persistence | Native SQLite `books` / `reading_states` / `sync_document` / `sync_outbox`, bundled `rusqlite`, transactional outbox triggers that stage changes in the same transaction as the write, one-time legacy backfill, native-first incremental IndexedDB migration |
| Sync domain | Causal journal validation, deterministic merge by operation ID, head/tombstone computation, `SyncEngine` with bounded compare-and-swap retries and a **required** publication-preparation hook, persistent repository and native repository, Dropbox and WebDAV journal adapters, publication transfer with SHA-256 identity plus structural preflight and create-only semantics, native JSON and native binary transports, `SyncCoordinator`, guarded highlight and book-metadata projection, selected-book insertion, explicit local-live and remote-only book-conflict review, advisory remote catalog |
| Export | Deterministic managed Markdown note, checksum-guarded merge, refusal on modified managed region, guarded desktop native write through a one-use selection token, safe update-copy fallback |
| Platform | Tauri 2 native shell, typed IPC command set, restrictive application CSP, desktop-only Obsidian dialog capability, Linux Rust library test job, browser E2E in two engines, development container image |

**Tier 2 — Product wiring (what the application actually reaches).** These are the primary engineering gaps:

- `nativeSyncCoordinator` and `nativeSelectedDownload` exist and are unit-tested, but **no application code calls them**; the native session type still accepts provider folder and authorization as caller-supplied values.
- The inactive-highlight projection is composed but never invoked by any orchestration path.
- Only the advisory catalog inspection and the explicit live book-metadata choice are reached from the UI. There is **no** reached authorization, status, disconnect, selected download, eviction, global removal, annotation conflict review or cross-device resume flow.
- The registered `sync_http_request` command resolves provider scope and authorization from its caller. This is a protocol-validation boundary, not a user-consent boundary.
- The native `books` table requires a non-null `BLOB`, so a remote-only book with metadata but no local bytes cannot be represented without a schema evolution.

**Tier 3 — Verified release behavior (executed on an installed runtime, with the real integration).** At `60eca28` this tier is empty beyond the browser. There is no signed iOS or Android artifact, no installed Flatpak, no physical-device acceptance, no authorized live Dropbox or WebDAV session, and no published gate evidence. MIN-SPEC-001 release gates G1–G7 are all open.

### 1.2 Problem statement

MIN-SPEC-001 defines a complete reading product with mandatory synchronization on three platforms, but the repository holds only Tier 1 components: the production workflows are unwired, the provider trust boundary is caller-supplied, and no platform beyond browser-level evidence has been exercised. The remaining mandatory work therefore spans native bring-up on iOS and Android, Linux packaging on one supported Flatpak target, a consent-bound and application-owned synchronization path for both Dropbox and WebDAV, and installed-runtime acceptance evidence — none of which can be closed by writing more unit tests.

### 1.3 Opportunity

The repository already contains the hard parts of the causal sync protocol, the native durability layer and the reader; what is missing is the connective tissue and the physical validation that turns them into a shippable product. Bringing native platforms up in parallel with the sync gaps surfaces platform blockers — toolchain, secure storage, document grants, packaging — while the protocol work is still cheap to change, instead of discovering them after the sync path is frozen. A single coordinated launch lets one set of acceptance scenarios, one evidence register and one release-gate pack serve all three platforms, which is far cheaper than three separate release efforts and is the only way to honour the owner-confirmed scope of both providers with one active provider at a time.

---

## 2. Goals & Non-Goals

### Goals

1. Close every **mandatory** MIN-SPEC-001 capability that is not yet implemented or not yet proven, without regressing any landed component.
2. Produce a coordinated launch surface: an iOS application, an Android application, and one supported Linux Flatpak target (Fedora proposed) that share one release gate pack.
3. Support **both** Dropbox and WebDAV as opt-in providers, with **exactly one active provider per library at a time**, each independently validated against an authorized live account or server.
4. Move provider scope, destination and credentials out of caller control and into the trusted native layer backed by platform secure storage, with production activation gated on consent and provider verification.
5. Convert the existing sync components into one application-owned session that drains pending capture, materializes remote state safely, exposes a truthful status surface, and can be cancelled, retried, disconnected and deliberately switched.
6. Distinguish **landed component**, **product wiring** and **verified release behavior** in every status, plan and release claim, and bind every release-gate claim to a named evidence artifact, commit, runtime and provider.
7. Trace every source requirement family, acceptance scenario `AC-01`–`AC-16` and release gate `G1`–`G7` to planned scope and to the evidence type that can actually close it.
8. Preserve existing work: extend the landed journal, CAS engine, native store, transports, guards, conflict-review primitives, reader and export machinery instead of replacing them.

### Non-Goals

1. **DRM of any kind.** Readium LCP and Adobe DRM are excluded (MIN-SPEC-001 §15.4, `DRM-001`–`DRM-003`). Protected publications continue to fail closed.
2. **Simultaneous multi-provider synchronization.** One active provider per library; no automatic provider switching and no background upload to a newly selected destination.
3. **Additional Linux packaging formats.** Exactly one supported Flatpak target; no rpm, deb, AppImage, Snap or Arch packaging in this plan.
4. **New product scope from unapproved MIN-SPEC-001 proposals.** The following are explicitly *not* release gates here: persistent theme and system appearance (`UX-016`), library search and sorting (`LIB-007`), annotation re-anchoring (`ANN-006`), remembered note destinations (`OBS-009`), local backup tooling (`DAT-005`), user-resettable pace (`TIME-004`), and automatic sync scheduling (`SYN-028`).
5. **Remote-object garbage collection**, resumable or streaming transfer, and durable upload manifests — explicitly deferred by MIN-SPEC-001 §10.8.
6. **Automatic journal compaction or history pruning.** Out of scope until the retention policy is approved (`O-08`); bounds are handled as a recoverable capacity condition instead (§3 FR-26).
7. **New performance thresholds.** MIN-SPEC-001 §16 figures stay *proposed*; this plan measures and records, and adopts thresholds only with owner approval.
8. **New product features, alternative readers or formats** (PDF, MOBI, CBZ, audiobooks, OPDS, buying, social reading, a hosted Minima account).
9. **A hosted service, telemetry, analytics or advertising.**
10. **Automatic acceptance of licences, provisioning of signing identities, or submission to any store or distribution channel.** Those remain owner actions.

---

## 3. Functional Requirements

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | The project maintains a machine-checkable evidence register that maps every source requirement family (`PRD`, `UX`, `PLAT`, `LIB`, `READ`, `TIME`, `ANN`, `OBS`, `SYN`, `DBX`, `DAV`, `DAT`, `ARC`, `IOS`, `AND`, `SEC`, `NFR`, `ERR`), every acceptance scenario `AC-01`–`AC-16` and every release gate `G1`–`G7` to a named evidence artifact labelled with its tier (landed component, product wiring, verified release behavior) and bound to a commit, a runtime and — where applicable — a provider. | Must |
| FR-02 | The project builds, signs, installs and launches an iOS application on simulator and on a physical device, and records the supported OS versions, device classes and architectures in use. | Must |
| FR-03 | The project builds and installs a debug Android application on emulator and on a physical device and produces a signed release-candidate artifact, recording the supported OS versions, target API level and device classes in use. | Must |
| FR-04 | The project builds, installs, launches and upgrades one supported Flatpak target (Fedora proposed), verifying that library, reading state and notes survive installation and upgrade, and records the runtime, SDK, architecture and host. | Must |
| FR-05 | On each of the three platforms, the user can import a publication through an OS-authorized picker or share intent and export or share a Markdown note, where cancellation, revoked permission and unavailable destination produce an explicit non-success outcome and a safe updated-copy fallback. | Must |
| FR-06 | Provider credentials are stored and resolved only through platform secure storage (Keychain on iOS, Keystore-backed storage on Android, Secret Service or equivalent on Linux) and never appear in frontend storage, journal payloads, exports, logs, diagnostics or CI output. | Must |
| FR-07 | The active sync destination, scope and credentials are owned by the trusted native layer and resolved from native-owned approved configuration, so that no frontend caller can supply the provider scope, folder or authorization of a production session. | Must |
| FR-08 | The user can authorize, reauthorize, cancel and disconnect each provider through a flow in which the Dropbox authorization-code-with-PKCE callback completes exactly once in an external system browser with validated state and redirect, and in which an explicitly configured existing HTTPS WebDAV folder is accepted only with TLS verification enabled. | Must |
| FR-09 | Synchronization for a provider remains blocked until that provider has been verified for create-only writes, strong revision or ETag semantics and conditional update against an isolated test object, and a failed verification disables the provider instead of relaxing the conditions. | Must |
| FR-10 | One application-owned session per library drains pending capture in bounded batches, runs a single-flight cycle with progress and safe cancellation, and reports journal convergence, content availability and reader-state materialization as three distinct outcomes. | Must |
| FR-11 | The library surfaces the synchronization state (disabled, authorizing, idle, pending, synchronizing, offline, needs authorization, conflict, error) with the last successful synchronization time, an actionable sanitized reason and an assurance that local data is intact, and never reports success for work that has only been requested. | Must |
| FR-12 | Disconnecting or switching provider leaves the local library, reading state and notes intact, requires explicit approval of the new destination, and never uploads a library to a newly selected destination without that approval. | Must |
| FR-13 | A validated remote journal projection is applied to native catalog and reading state in one transaction that also updates the observed-version mapping, enqueues no local-edit outbox entries for remote-applied state, and re-evaluates instead of overwriting when the local revision or local state changes during application. | Must |
| FR-14 | Concurrent annotation heads are preserved in durable state and are resolved only through an explicit review that shows both alternatives with their provenance and anchors the resulting operation to exactly the heads the user reviewed. | Must |
| FR-15 | A book whose metadata is known but whose bytes are absent appears in the library as remote-only, can be downloaded on explicit request, opens offline once its bytes have been verified, and has its content availability reported separately from its metadata availability. | Must |
| FR-16 | Removing the local cached bytes of a book preserves its library identity, highlights and progress. Global removal is a separate confirmed action that records a tombstone without physically deleting remote objects and can be undone. The user can also clear the highlights, notes and reading position of one book, and can combine clearing with global removal in one action that requires an additional explicit confirmation naming both effects, because it is the one irreversible combination. Clearing never deletes remote objects or other books' data. | Must |
| FR-17 | When devices hold different reading positions, the application presents an explicit resume choice among the available per-device sessions and never selects a position automatically because it appears further into the book. | Must | Approved by the owner, 2026-12-18.
| FR-18 | The native reader releases its session only after queued saves settle, distinguishes a durably saved state from a merely displayed one, retains a failed save for explicit retry instead of discarding it, and invalidates stale asynchronous callbacks when the selected book changes. | Must |
| FR-19 | An unresolvable saved location falls back to a safe recoverable position, preserves the original value for diagnosis, reports the fallback to the user and leaves the reader usable. | Must |
| FR-20 | Publication import refuses structurally invalid, over-limit or protected archives before rendering, and the installed application on each platform demonstrates that publication content cannot reach privileged IPC, unrestricted filesystem access or unsolicited network requests. | Must |
| FR-21 | Markdown export produces a deterministic and idempotent managed note that refuses to overwrite a modified managed region, preserves user-authored text outside that region, and on mobile and Flatpak completes through an OS-authorized destination or an explicit safe updated-copy fallback. | Must |
| FR-22 | Each release gate `G1`–`G7` carries recorded evidence produced by executing the applicable acceptance scenarios on installed runtimes and authorized live providers, with every scenario that involves synchronization executed independently against Dropbox and against WebDAV. | Must |
| FR-23 | npm and Cargo lockfiles are committed and used by CI, container and release builds, and the pinned foliate-js revision is prepared from an explicit pinned source path so that a package build does not depend on an unpinned fetch. | Must |
| FR-24 | Signed release artifacts, the version policy, distribution metadata and privacy declarations are prepared for each supported channel, and submission occurs only after explicit owner approval. | Must |
| FR-25 | Provider activation is a first-class and reversible user setting recorded in native storage together with its destination and consent state, so that a restart or an application update neither re-enables synchronization implicitly nor discards locally staged changes. | Must |
| FR-26 | When a journal, a pending snapshot or a transfer exceeds the documented bounds, the application preserves the staged data, reports an actionable capacity condition and offers explicit remediation instead of truncating or silently skipping the item. | Must |
| FR-27 | The shared reader preserves offline import and resume, transient accessible controls, highlights, logical position across reflow and adaptive chapter time, and native suspension resets active pace sampling. | Must |
| FR-28 | Highlights and notes are made on the page itself, without leaving it. One annotation bar, shown next to a text selection or after a tap on an existing highlight, offers icon actions with accessible names: highlight and add note for a selection, edit or add note and remove for an existing highlight. A note is typed in a compact sheet that keeps the page visible and is saved on every change, so no dismissal discards it. Removing a highlight shows an undo notice; the removal is committed to durable state and to the outbox only when the notice ends, so undo needs no new journal operation. A selection that overlaps or touches an existing highlight merges with it, and no note text is lost. A tap on a highlight opens the bar and never turns a page, in every tap-zone preset. `H` highlights and `N` highlights and opens the note sheet while a selection or highlight is active, as fixed keys. Creating a highlight without a pointer or touch selection is a documented gap. | Must | Approved by the owner, 2026-12-18. |

### 3.1 Source traceability map

Every source family resolves to planned scope and to the evidence tier that can actually close it. "Verified release behavior" for a synchronization scenario means an installed runtime plus an authorized live provider account or server; a mocked adapter, a converged journal or a browser test can never close it.

| Source family | Source IDs | Planned scope | Evidence tier required to close |
| --- | --- | --- | --- |
| Product principles | `PRD-001`–`PRD-006` | FR-11, FR-12, FR-14, FR-16, FR-21 | Verified release behavior on an installed app |
| User experience | `UX-001`–`UX-010`, `UX-011`–`UX-016` | FR-11, FR-14, FR-15, FR-18, FR-20, FR-21 | Verified release behavior; `UX-016` out of scope (§3.2) |
| Platform priorities | `PLAT-001`–`PLAT-005` | FR-02, FR-03, FR-04, FR-05, FR-23 | Verified release behavior; `PLAT-005` optional refinement |
| Library and publication | `LIB-001`–`LIB-007` | FR-05, FR-15, FR-16, FR-20 | Verified release behavior; `LIB-007` out of scope |
| Reading engine | `READ-001`–`READ-007` | FR-18, FR-19, FR-20 | Verified release behavior on each installed platform |
| Reading time and pace | `TIME-001`–`TIME-004` | FR-17, FR-18 | Verified release behavior; the landed pace computation is preserved unchanged |
| Highlights and notes | `ANN-001`–`ANN-006` | FR-14, FR-18, FR-28 | Verified release behavior; `ANN-006` out of scope |
| Obsidian export | `OBS-001`–`OBS-009` | FR-05, FR-21 | Verified release behavior; `OBS-009` out of scope |
| Sync user contract | `SYN-001`–`SYN-012` | FR-07, FR-08, FR-09, FR-10, FR-11, FR-12, FR-25 | Verified release behavior with both live providers |
| Sync causal protocol | `SYN-013`–`SYN-023` | FR-07, FR-10, FR-13, FR-15 | Verified release behavior with both live providers; landed merge/CAS reused |
| Sync materialization and lifecycle | `SYN-024`–`SYN-028` | FR-13, FR-14, FR-15, FR-16, FR-17 | Verified release behavior with both live providers; background scheduling out of scope |
| Dropbox integration | `DBX-001`–`DBX-004` | FR-08, FR-09 | Authorized live Dropbox account and registered app |
| WebDAV integration | `DAV-001`–`DAV-004` | FR-08, FR-09 | Authorized live WebDAV server, per supported server matrix |
| Data model and persistence | `DAT-001`–`DAT-005` | FR-13, FR-15, FR-16, FR-23 | Verified release behavior; `DAT-005` out of scope |
| Application architecture | `ARC-001`–`ARC-005` | FR-06, FR-07, FR-10, FR-20 | Landed component plus verified native IPC isolation |
| iOS integration | `IOS-001`–`IOS-008` | FR-02, FR-05, FR-06, FR-08, FR-20, FR-24 | Verified release behavior on a signed physical-device install |
| Android integration | `AND-001`–`AND-008` | FR-03, FR-05, FR-06, FR-08, FR-20, FR-24 | Verified release behavior on a signed physical-device install |
| Linux platform | MIN-SPEC-001 §14.3 | FR-04, FR-05, FR-06, FR-08, FR-21 | Verified release behavior in an installed Flatpak |
| Security and privacy | `SEC-001`–`SEC-008` | FR-06, FR-07, FR-11, FR-20, FR-25 | Verified release behavior plus a documented threat review |
| DRM | `DRM-001`–`DRM-003` | Out of scope (§2 Non-Goals) | Not applicable — fail-closed behaviour preserved as-is |
| Quality attributes | `NFR-001`–`NFR-014` | §4 NFR-01–NFR-12 | Measured and recorded; thresholds owner-approved |
| Error handling | `ERR-001`, `ERR-002` | FR-11, FR-18, FR-26 | Verified release behavior under fault injection |

Acceptance scenarios and release gates:

| Scenario | Requirement exercised | Planned scope | Closing evidence |
| --- | --- | --- | --- |
| `AC-01` first offline reading | `LIB-001`, `READ-002` | FR-05, FR-18 | Installed app, network disabled, fresh profile |
| `AC-02` duplicate import | `LIB-002`, `DAT-001` | FR-20, FR-18 | Installed app, identical bytes under two filenames |
| `AC-03` adaptive pace | `TIME-003` | FR-18 | Installed app with deliberate turns, pause, jump, reverse |
| `AC-04` reflow | `UX-015`, `READ-002` | FR-18, FR-19 | Installed app, typography change plus rotation |
| `AC-05` mobile lifecycle | `IOS-007`, `AND-007`, `READ-005` | FR-18, FR-02, FR-03 | Physical device, background, terminate, relaunch |
| `AC-06` Obsidian manual content | `OBS-003`, `OBS-004` | FR-21 | Installed app export/update cycle |
| `AC-07` Obsidian conflict | `OBS-005` | FR-21 | Installed app, edited managed region |
| `AC-08` mobile native export | `OBS-007`, `OBS-008` | FR-05, FR-21 | Physical device, cancel and revoked-permission paths |
| `AC-09` two-device independent edits | `SYN-001`, `SYN-004` | FR-10, FR-13, FR-22 | Two installed devices, live provider, run per provider |
| `AC-10` concurrent edit/delete | `ANN-004`, `SYN-017` | FR-14, FR-22 | Two installed devices, live provider, run per provider |
| `AC-11` interrupted upload | `SYN-020`, `SYN-022` | FR-10, FR-15, FR-22 | Installed device, interrupted transfer, run per provider |
| `AC-12` selective download | `SYN-006`, `SYN-026` | FR-15, FR-16, FR-22 | Two installed devices, live provider, run per provider |
| `AC-13` auth lifecycle | `SYN-008`, `DBX-002`, `DAV-001` | FR-08, FR-12, FR-22 | Live provider, expire/revoke/reauthorize/disconnect, run per provider |
| `AC-14` malicious EPUB | `SEC-001`–`SEC-004` | FR-20 | Installed app, inert hostile fixtures, defensive refusal only |
| `AC-15` corrupt remote | `SYN-014`, `SYN-023` | FR-13, FR-15 | Live provider returning malformed content, run per provider |
| `AC-16` migration and contention | `DAT-002`, `SYN-018` | FR-13, FR-16, FR-23 | Upgraded install plus injected disk failure and concurrent change |

| Gate | Scope | Planned scope | Closing evidence |
| --- | --- | --- | --- |
| `G1` Build and installation | Signed native builds and physical-device installation | FR-02, FR-03, FR-04, FR-23, FR-24 | Signed installs on iOS and Android devices; installed Flatpak on the supported target |
| `G2` Reading and local data | `AC-01`–`AC-05` on both mobile platforms and applicable installed Flatpak scenarios | FR-05, FR-18, FR-19, FR-27 | Device and installed Flatpak execution records |
| `G3` Highlights and Obsidian | `AC-06`–`AC-08`, document handling, conflict and permission recovery | FR-14, FR-21, FR-05 | Device-level execution records |
| `G4` Synchronization | `AC-09`–`AC-13`, `AC-15`, `AC-16` on **both** providers; authorization, transfer, materialization, selective availability, conflict UI | FR-08–FR-17, FR-22 | Live-provider records, one set per provider |
| `G5` Security and privacy | Threat review, native publication and IPC isolation, dependency and licensing review, least privilege, privacy disclosure, `AC-14` | FR-06, FR-07, FR-20 | Threat review document plus isolation test results |
| `G6` Reliability and accessibility | Agreed budgets measured, screen readers and core controls usable, recovery scenarios passed | FR-18, FR-26, §4 NFR-06–NFR-08 | Measurement report plus device screen-reader walkthroughs |
| `G7` Distribution | Approved signing, versioning, store metadata, privacy declarations, current platform submission requirements | FR-24 | Owner approval record; preparation artifacts only before approval |

### 3.2 Optional proposals excluded from release gates

These MIN-SPEC-001 items are proposals or deferred capabilities. They are explicitly **not** part of this initiative's scope and must not be treated as launch blockers, and they must not be silently promoted into downstream SP acceptance criteria.

| Proposal | Disposition in this plan |
| --- | --- |
| `UX-016` persistent theme, system appearance following | Out of scope. The session-only theme toggle is preserved as-is. |
| `LIB-007` library search and sorting | Out of scope. No catalog redesign. |
| `ANN-006` unresolved-annotation re-anchor | Out of scope; FR-19 covers only *locator* recovery, not annotation re-anchoring. |
| `OBS-009` remembered note destination | Out of scope; each export re-uses an explicit destination. |
| `DAT-005` local backup and recovery tooling | Out of scope; uninstall and clear-data consequences are documented instead. |
| `TIME-004` configurable or resettable pace | Out of scope; adaptive pace remains automatic and per-device. |
| `SYN-028` automatic scheduling | Manual foreground sync only for the launch baseline; automatic resume, local-change, connectivity and background triggers require separate approval. |
| `PLAT-005` device-class matrix refinement | Optional refinement; the matrix actually exercised is recorded in the evidence register. |
| `DRM-001`–`DRM-003` LCP and Adobe DRM | Out of scope; protected publications continue to fail closed. |

### 3.3 Open release decisions

These are owner decisions, not engineering tasks, and each one blocks a specific downstream activity. They are tracked in §8 as well so they are visible at the spec gate.

| Decision | Blocks | Owner action required |
| --- | --- | --- |
| Supported iOS and Android OS versions, target SDK/API level and device matrix | `G1`, `G7`, final signed artifact configuration | Approve the matrix before the signed build is produced |
| Flatpak target, runtime, SDK version and architecture | FR-04, `G1` | Confirm Fedora as the supported target and the runtime baseline |
| Provider account, folder and OAuth app registration | FR-08, FR-09, `G4` | Register the Dropbox app, approve redirect URIs, own the test accounts and folder |
| Supported WebDAV server matrix | FR-09, `DAV-004` | Approve the servers that may be claimed as compatible |
| Signing identities, certificates and distribution channels | FR-24, `G7` | Provide credentials and approve submission |
| Performance, memory and battery budgets | `G6`, NFR-07/NFR-08 | Approve thresholds after measurement, not before |
| Journal retention and compaction policy | FR-26 | Approve before any history pruning is designed |
| Explicit resume selection policy and global-removal restoration rules | FR-16, FR-17 | Approve the user-facing rules |

---

## 4. Non-Functional Requirements

<!-- CANON ABSENT — no ${docs-root}/canon/ui-design-bible.md found.
     Ask the project owner to establish the UI canon to enable compliance gating. -->

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Security | Credentials and tokens never enter frontend storage, journals or exports; credentials, tokens, personal note text and sensitive paths stay out of logs, diagnostics and CI output. User-authorized journal sync and Markdown export intentionally carry personal notes. | Redaction tests for error and diagnostic paths, plus log review at `G5`. |
| NFR-02 | Security | Publication content frames are denied access to synchronization IPC, arbitrary path writes, shell execution and unrestricted network requests in all three native runtimes. | Native origin and frame isolation test executed on iOS, Android and the installed Flatpak; a passing script-removal fixture alone does not satisfy this. |
| NFR-03 | Robustness | Journal, archive, entry, state, note and transfer sizes stay within the documented bounds, and malformed or over-limit input is refused without process termination. | Fuzz and limit corpus in CI, plus device runs with the documented maximum-size publication. |
| NFR-04 | Privacy | No telemetry, analytics, tracking pixel, account or proprietary backend is introduced, and synchronization remains opt-in and is never triggered by installation or upgrade. | Dependency and code review plus observed network traffic during acceptance. |
| NFR-05 | Reliability | No committed annotation or reading position is lost across restart, OS termination, disk-full, interrupted transfer or revision conflict. | Fault-injection acceptance executed on installed applications. |
| NFR-06 | Accessibility | VoiceOver, TalkBack and Linux keyboard navigation reach the library, reader controls, highlights, export and synchronization status, with accessible names, visible focus and adequate touch targets. | Device screen-reader walkthrough per platform recorded at `G6`; numeric touch-target minima remain subject to owner approval. |
| NFR-07 | Performance | Import, open, page turn, reflow, synchronization cycle and full-buffer transfer are measured on a reference corpus for each platform, and the MIN-SPEC-001 §16 figures are recorded as proposed targets rather than adopted thresholds. | Measurement report registered per platform; thresholds adopted only after owner approval. |
| NFR-08 | Memory | Importing, reading and synchronizing a 50 MiB publication completes on reference devices without an OS kill, and peak memory is recorded across IPC, archive parsing, reflow and transfer. | Device measurement with recorded peak figures. |
| NFR-09 | Reproducibility | npm and Cargo lockfiles are committed and used by CI, container and release builds; the pinned foliate-js revision is prepared from an explicit pinned source path; toolchain and image revisions are recorded. | A clean CI run from a fresh checkout reproduces the build. |
| NFR-10 | Maintainability | Shared domain code stays free of Svelte, Tauri, SQLite and provider-SDK dependencies, mobile business logic is not duplicated per platform, and each handwritten source file stays within the repository's aggregate complexity limit. | Dependency-boundary and complexity checks in review. |
| NFR-11 | Observability | Failures are surfaced as categorized, sanitized and actionable messages at the UI boundary; raw provider error bodies, credentials and personal content are never displayed. | Error-contract review plus redaction test. |
| NFR-12 | Portability | Platform differences in paths, pointer width, filesystem semantics, WebView behaviour and native capabilities are handled by explicit capability detection rather than by host-platform assumption; no desktop-only capability leaks into mobile builds. | Cross-platform capability review covering all three targets. |

---

## 5. Architectural Constraints

### 5.1 Stack & patterns

- **Shell and core**: Tauri 2.x native application shell; Rust, stable toolchain, edition 2021; bundled `rusqlite` with SQLite compiled in; `serde`/`serde_json`, `sha2`, `base64`; `reqwest` with `rustls` for native HTTPS.
- **Frontend**: Svelte 5 with TypeScript in strict mode and Vite; the pinned foliate-js revision `78914aef4466eb960965702401634c2cb348e9b1` behind the `ReaderEngine` adapter boundary; `@zip.js/zip.js` and `fflate` at the pinned versions.
- **Testing**: Vitest for TypeScript, Playwright for Chromium/WebKit browser E2E, Rust unit and integration tests for native behaviour, plus installed-application acceptance for the tiers that require it.
- **Layering**: `src/` holds presentation and composition; `src/lib/` holds domain models and focused capabilities; `src/lib/sync/` holds journal, reconciliation, provider adapters and synchronization composition; `src-tauri/src/` owns persistence, filesystem access, validation, transport and IPC registration.
- **Architecture styles**: typed Tauri IPC contracts with validated arguments and sanitized errors; native repositories owning all SQL and schema migrations; domain logic testable without a WebView, Tauri, SQLite or a provider; dependency injection by explicit construction rather than service location.
- **Change discipline**: extend landed modules instead of adding parallel ones; a new capability becomes a new focused module rather than a new responsibility inside an existing file; public APIs documented with Rustdoc or TSDoc; commits atomic on the established development branch.

### 5.2 Integration boundaries

| System | Direction | Contract / Notes |
|--------|-----------|------------------|
| Dropbox content and metadata API | outbound | Authorization code with PKCE S256 in an external system browser; `files/download` and `files/upload` on `content.dropboxapi.com` only; `autorename:false`; strict `add`/`update` semantics; metadata revision taken from the download result header; exact path/not-found and path/conflict errors mapped to missing-object and compare-and-swap outcomes, other conflicts remain errors; no client secret in the public client. |
| WebDAV server (HTTPS) | outbound | Explicit existing folder, no embedded credentials, query or fragment; Basic or Bearer over validated TLS; strong `ETag` required, weak or missing fails closed; `If-None-Match: *` for creation, `If-Match` for update, HTTP 412 signals contention; no plaintext fallback and no certificate-check bypass; private-CA handling requires an explicit decision. |
| Apple Keychain | outbound | Native-only storage for OAuth refresh tokens and WebDAV credentials; deletion on disconnect removes the selected entries; no plaintext secret in JavaScript storage. |
| Android Keystore-backed secure storage | outbound | Native-only storage for provider credentials; token and key material never enter the WebView, the journal or the sync document. |
| Linux Secret Service (or equivalent) | outbound | Native-only credential storage inside the Flatpak sandbox; access checked at runtime, with a documented fallback when the service is unavailable. |
| iOS document picker and share sheet | outbound | User-selected document import; share or save of a UTF-8 Markdown note; security-scoped access revoked at the end of use, with an explicit updated-copy fallback when a grant is revoked. |
| Android Storage Access Framework and share intents | outbound | Content-URI import including cloud document providers; persisted URI permission only when explicitly granted and needed; no broad filesystem permission. |
| XDG document portal (Flatpak) | outbound | Portal-selected Markdown destination; portal grants that cannot support guarded replacement fall back to a safe copy, and the desktop strategy of writing a sibling temporary file and renaming must be verified inside the sandbox. |
| GitHub Actions | inbound | Authoritative CI and container workflows; new lanes for native build/smoke, packaging and evidence publication must not weaken the existing blocking checks. |
| Apple and Android distribution channels | outbound | Signed artifacts, version policy, store metadata and privacy declarations; submission only after explicit owner approval. |
| Flatpak / OSTree | outbound | One supported target (Fedora proposed); clean install, upgrade and retained-data verification; packaging declared with least privilege. |

### 5.3 Hard constraints

- **Native is the source of truth.** SQLite in the native layer is the durable store. IndexedDB remains the browser-preview store only; the native app never reads, imports or deletes it, and a failed native write must never silently fall back to it. SQL, schema and migrations live in native repositories and schema files, with parameterized statements; no arbitrary SQL is issued from the frontend or exposed through IPC.
- **Publication identity and immutability.** SHA-256 over the exact original bytes is the publication identity; stored EPUB bytes are immutable; a repeated fingerprint reuses the existing record and its reading state rather than creating a duplicate; no duplicate bytes are stored for the same fingerprint; catalog queries never load EPUB blobs.
- **Sync transport rules.** The SQLite database is never synchronized. The journal is `minima-journal-v1.json` in the user-authorized folder; publications are immutable `minima-book-v1-<sha256>.epub` objects created with create-only semantics. Remote writes are conditional — Dropbox revision or WebDAV strong ETag — and unconditional overwrite is forbidden. TLS certificate verification stays enabled, redirects are not followed, requests and responses stay bounded.
- **Causal integrity.** Merge is a deterministic union by operation ID; a new local edit references only operations actually observed; explicit observed-version state, tombstones and per-device progress are preserved; concurrent heads remain conflicts and are never resolved by clock, position or arrival order; remote-applied state does not create local-edit outbox entries; history is never pruned unsafely.
- **Consent and credential ownership.** Provider destination, scope and credentials are resolved in the trusted native layer from native-owned approved configuration and platform secure storage. A caller-supplied scope or authorization is not acceptable for a production session. Publication frames have no access to synchronization IPC or unrestricted filesystem or network capability. An empty outbox is a projection guard, not evidence that capture ran.
- **Activation gate.** Production synchronization stays disabled until consent, native configuration, secure credential storage, provider verification, conflict handling and provider-specific evidence are in place. Installation and upgrade never upload existing data.
- **Provider scope.** Both Dropbox and WebDAV are supported. Exactly one provider is active per library at a time. Switching provider requires explicit destination approval and never uploads to a newly selected destination implicitly. Provider credentials, typography preferences, platform file grants and secure-storage entries are never synchronized.
- **No account, no backend, no telemetry.** No mandatory Minima account, proprietary backend, telemetry, advertising or tracking. Journal and note payloads are plaintext within the user's own provider account; no end-to-end encryption is claimed.
- **Fail closed on protected content.** Protected or unsupported publications are refused before materialization, transfer or export; no unauthorized plaintext, key material or credential is exposed. DRM, including Readium LCP and Adobe DRM, is outside launch scope.
- **Export safety.** Markdown export is deterministic and idempotent, one managed note per publication fingerprint, with a checksummed managed region. A modified managed region, a foreign publication identity, malformed markers, invalid UTF-8 or an oversized note is refused and the original file is left untouched. Native file operations accept a user-selected file, never an arbitrary path supplied by JavaScript, and the residual external-writer race is documented rather than overstated as a filesystem compare-and-swap.
- **Defensive-only security work.** Security work in this plan is limited to detection, containment, refusal, least privilege and acceptance fixtures for inert hostile inputs. No exploit development, weaponised proof-of-concept or reproduction guidance is produced, and no real credential, live customer data or unowned folder is used in testing.
- **Owner-controlled gates.** Live provider accounts and folders, OAuth application registration, signing identities, licence acceptance and store or distribution submission require explicit owner action. Agents never accept a licence, provision signing material or submit a release on the owner's behalf.
- **Evidence discipline.** Every status, plan and release claim states its evidence tier — landed component, product wiring or verified release behavior — and names the commit, runtime, device or OS and provider behind it. The existence of code, a passing mock, a converged journal or a green frontend/Linux CI never closes a release gate. CI run 48957737097 at commit `60eca28` is the current baseline and covers only the browser and the Linux Rust library.
- **Preserve landed work.** The journal, compare-and-swap engine, native coordinator construction, immutable transfer, guarded materializers, revision-bound selection, explicit conflict-review primitives, reader, adaptive pace, typography and managed export are reused and extended. A change that alters a documented module boundary updates the corresponding document in the same commit.
- **Accessibility and minimalism.** The permanent reading view continues to contain the publication and the chapter-time indicator only; library, navigation, highlights, notes, typography, export and synchronization controls stay transient or library-level. Controls carry accessible names, visible focus and adequate contrast, and OS accessibility overrides take priority over aesthetic defaults.
- **UI design baseline.** The UI canon is absent. Preserve the existing reader design and use `src/style.css` as the implementation reference. Canon bootstrap is separate owner-directed work.

---

## 6. High-Level Roadmap

The gantt expresses sequencing and relative effort only. It carries **no** committed release date; scheduling and distribution decisions remain owner-approved (§3.3). Native bring-up (Phase 1) and native reader/export hardening (Phase 5) overlap the synchronization phases deliberately, so that platform blockers surface while the protocol work is still cheap to change.

```mermaid
gantt
    title High-Level Roadmap
    dateFormat YYYY-MM-DD
    section Phase 1
    Baseline lock and native bring-up :p1, 2026-12-15, 21d
    section Phase 2
    Native trust boundary :p2, after p1, 14d
    section Phase 3
    Sync orchestration and status :p3, after p2, 21d
    section Phase 4
    Materialization and content lifecycle :p4, after p3, 21d
    section Phase 5
    Reader and export hardening on native runtimes :p5, after p1, 28d
    section Phase 6
    Authorized live evidence and release gates :p6, after p4 p5, 28d
```

| Phase | Description | Key deliverable | FRs included | Depends on |
|-------|-------------|-----------------|--------------|------------|
| 1 | Baseline lock, evidence model and native bring-up | Committed lockfiles, pinned Foliate preparation, evidence register, mobile scaffold and build/smoke lanes, and first installed Flatpak; signed physical-device and final package gates carry to Phase 6 | FR-01, FR-02, FR-03, FR-04, FR-23 | — |
| 2 | Native trust boundary for synchronization | Native-owned provider configuration, platform secure credential storage, Dropbox PKCE authorization and callback, WebDAV consent and compatibility verification | FR-06, FR-07, FR-08, FR-09 | Phase 1 |
| 3 | Application-owned synchronization orchestration and status | One single-flight session per library, bounded capture drain, cancellation and teardown, status state machine with last-success time, disconnect and deliberate switch | FR-10, FR-11, FR-12, FR-25 | Phase 2 |
| 4 | Materialization, conflicts, catalog and content lifecycle | Guarded remote projection with observed-version update, annotation conflict review, selective download and metadata/content separation, eviction versus global removal, explicit cross-device resume | FR-13, FR-14, FR-15, FR-16, FR-17 | Phase 3 |
| 5 | Native reader, export and platform file hardening | Failed-save recovery and lease discipline, invalid-locator fallback, native touch and lifecycle, mobile import/export and share paths, Flatpak portal export with copy fallback, publication validation and isolation hardening | FR-05, FR-18, FR-19, FR-20, FR-21, FR-27 | Phase 1 (overlaps Phases 2–4) |
| 6 | Authorized live-provider evidence and release gates | Authorized signed mobile device installs and final Flatpak upgrade checks, two-device live runs per provider, `AC-01`–`AC-16` evidence, `G1`–`G7`, measurement and threat review, distribution preparation | FR-02, FR-03, FR-04, FR-22, FR-24, FR-26 | Phases 3, 4, 5 |

Phase entry rule: a phase may start when its dependencies have landed **and** their evidence tier is recorded. No phase may close a release gate on evidence from an earlier tier.

---

## 7. Risks & Mitigations

| ID | Risk | Likelihood | Impact | Mitigation |
|----|------|-----------|--------|------------|
| R-01 | Production activation before trusted native authorization, secure storage and provider verification would expose user data or publish to an unintended destination (assessment `AR-01`). | High | High | FR-06–FR-09 land before any production activation; the native session stops accepting caller-supplied scope and credentials; provider verification failure disables the provider instead of relaxing the conditions; the activation gate in §5.3 is checked at every release review. |
| R-02 | Weakening compare-and-swap, observed-parent or capture/acknowledgement invariants under outbox contention, reader writes, stale reviews or eviction would lose user data (assessment `AR-02`). | Med | High | Reuse the landed CAS engine, exact-sequence acknowledgement and guarded materializers unchanged; keep resolution anchored to exactly the reviewed heads; drain capture in bounded batches and report deferrals; the eviction and removal paths are separated and both preserve highlights and progress (FR-13, FR-14, FR-16). |
| R-03 | Green frontend and Linux-library CI, or a converged journal, being mistaken for installed or live-provider acceptance (assessment `AR-03`). | High | High | The three-tier evidence model and the evidence register (FR-01) make the distinction explicit; CI run 48957737097 at `60eca28` is recorded as browser and Linux-library evidence only; `AC-09`–`AC-13` and `AC-15` require an installed runtime and an authorized live provider, executed once per provider (FR-22). |
| R-04 | Missing native targets, missing Flatpak packaging, portal and credential constraints inside the sandbox, and unavailable external access, signing or release approvals (assessment `AR-04`). | High | High | Phase 1 starts the three lanes in parallel and proves a build and install before the sync work is finished; the Flatpak target is restricted to one host and architecture with least privilege; portal grants that cannot support guarded replacement fall back to a safe copy; owner approvals are isolated as explicit gates (§3.3) so that their absence blocks only the gated activity. |
| R-05 | Actual EPUB expansion, device memory and failure recovery remain unverified, and journal capacity is finite (assessment `AR-05`). | High | High | Measure import, read and transfer on reference devices against the documented bounds (NFR-03, NFR-08); record the measured expansion behaviour before claiming untrusted-EPUB support; FR-26 turns a bound breach into an actionable, recoverable capacity condition instead of a truncation; no compaction is designed until the retention policy is approved. |
| R-06 | Unlocked dependency resolution and stale status figures cause build drift or duplicated work (assessment `AR-06`). | Med | Med | Lockfiles are committed and used by CI, container and release builds, with an explicit pinned foliate preparation path (FR-23); the evidence register supersedes the historical status tables of MIN-SPEC-001; landed components are reused rather than re-implemented (§5.3). |
| R-07 | The desktop guarded note replacement depends on writing a sibling temporary file and renaming, which a portal grant or a sandbox may not permit; the residual external-writer race is not a true filesystem compare-and-swap. | Med | Med | Verify the strategy inside the installed Flatpak and on each mobile platform (Phase 5); where the grant cannot support replacement, produce an explicit safe updated copy and instruct the user (FR-05, FR-21); keep the refusal path for a modified managed region so that no silent overwrite is possible. |
| R-08 | Bounded full-buffer transfer of immutable publications may exceed device memory or may not be cancellable, and the journal limit may be reached by a long-lived library. | Med | Med | Measure peak memory and cancellation on reference devices (NFR-08); keep the transport bounded and the operation cancellable; report a capacity condition with remediation rather than dropping staged data (FR-26); streaming transfer is explicitly out of scope and must not be implied. |
| R-09 | The pinned foliate-js revision is fetched by the postinstall script, so a package or release build could depend on an unpinned or unavailable upstream source, compromising reproducibility and supply-chain review. | Med | Med | Provide an explicit pinned source preparation path for package builds (FR-23); audit the pinned engine and its substitutions separately from the npm audit, retaining upstream licensing (MIN-SPEC-001 §13.2). |
| R-10 | A single provider is configured, verified or revoked in ways that leak into the other, or that the account owner intends for a different folder than the application uses. | Med | High | One active provider per library with an explicit destination approval and consent record in native storage (FR-12, FR-25); the WebDAV probe and the Dropbox registration are separately owned and separately revoked; no automatic upload to a new destination on switch or reinstall. |
| R-11 | The unavailable native toolchains in the development environment (`flatpak`, `flatpak-builder`, `adb`, `sdkmanager`, `xcodebuild` were not on `PATH`) silently convert Phase 1 into a paper exercise. | High | Med | Record tool availability as part of the Phase 1 evidence entry; provide the container and CI changes needed to obtain each toolchain rather than installing it ad hoc; where a toolchain requires an owner machine or licence, that lane is reported as blocked with the exact blocker rather than skipped. |
| R-12 | Scope creep from the optional MIN-SPEC-001 proposals, or from a second Linux package format or a second provider mode, reappears inside the plan. | Med | Med | §2 Non-Goals and §3.2 enumerate the excluded proposals explicitly; §5.3 forbids simultaneous providers and additional package formats; any SP that proposes one of them must be rejected at the spec gate with a reference to these sections. |

---

## 8. Open Questions

- [x] **OQ-01** — [DECIDED, owner, 2026-12-18] The supported iOS and Android OS versions, target SDK/API level and device matrix are the minimum versions supported by the installed Tauri 2 toolchain, recorded in the evidence register. The generated Android project currently reads `minSdk` 24 and `targetSdk`/`compileSdk` 37; the iOS minimum is taken from the generated project when the iOS lane first runs. *Basis:* `PLAT-004` and `O-01` refuse to assume versions, and the toolchain is the only verifiable constraint. The owner accepted this default; the device matrix and signed-build configuration are still confirmed before M6.
- [x] **OQ-02** — [DECIDED, owner, 2026-12-18] The single supported Flatpak target is Fedora with the declared runtime and SDK (`org.gnome.Platform`/`org.gnome.Sdk` 51 in the current manifest), restricted to one architecture that the evidence register names. *Basis:* Fedora is the owner's proposal and the developer reference environment (`PLAT-004`); one host and architecture is the smallest claim that can be verified.
- [x] **OQ-03** — [DECIDED, owner, 2026-12-18] No server list is fixed in advance. At registration the application probes the user-chosen WebDAV server (`DAV-003`: round trip, create-only conflict, strong ETag, revision-conditional update, stale-write rejection) and refuses it with an actionable report when it fails. Supported means "passes that gate", and no compatibility claim is made for a named product. *Basis:* the gate already exists in M2 (conditional-semantics verification); `DAV-004` still asks for representative-server testing before any named claim, so the owner-run live probe stays an M6 activity and its servers are recorded in the evidence register as observed, not promised.
- [ ] **OQ-04** — [ASSUMED] The evidence register lives in the repository as a versioned document under `docs/`, one row per requirement, scenario and gate, with tier, commit, runtime and provider columns. *Defensible default:* the assessment already establishes the requirement-to-evidence mapping pattern and no other store was nominated.
- [ ] **OQ-05** — [ASSUMED] Launch with bounded manual foreground sync. Automatic triggers are a separate decision under proposed `SYN-028`.
- [x] **OQ-06** — [DECIDED, owner, 2026-12-18] The explicit cross-device resume policy offers the available per-device sessions as explicit choices and never auto-selects; no automatic selection rule is implemented. *Defensible default:* `SYN-016` and `SYN-017` forbid automatic selection by position and require explicit confirmation when ambiguous.
- [x] **OQ-07** — [DECIDED, owner, 2026-12-18] Superseded by the FR-16 decision: global removal records a tombstone, deletes no remote object, and is undoable. The user can also clear the highlights, notes and reading position of one book, alone or together with removal ("remove and clear", which needs an additional explicit confirmation as the one irreversible combination). Clearing applies across devices through highlight and progress tombstones, so a clear on one device clears the book's annotations and position everywhere. Remote objects are never garbage-collected. Design of the undo and clear operations remains to be specified (causal operation parented on the tombstone head; guarded revisions and reader leases stay authoritative).
- [x] **OQ-08** — [DECIDED, owner, 2026-12-18] Journal bounds are treated as a recoverable capacity condition with explicit remediation; no compaction, truncation or history pruning is implemented. *Defensible default:* `SYN-018` forbids silent truncation and `O-08` leaves compaction unapproved.
- [ ] **OQ-09** — [ASSUMED] The MIN-SPEC-001 §16 numerical performance, startup, memory and battery figures are recorded as proposed measurement targets and are not adopted as release thresholds without owner approval. *Defensible default:* §1.2 of MIN-SPEC-001 states they are proposals requiring measurement, and the assessment lists acceptance budgets as open for the spec gate.
- [x] **OQ-10** — [DECIDED, owner] A 48 CSS px minimum touch target for reader and library controls is adopted on every platform; checkbox, radio, range and textarea remain to be covered. Accessibility budgets are still validated by device measurement. *Basis:* `UX-014` states the adopted figure, and `G6` requires agreed budgets.
- [ ] **OQ-11** — [ASSUMED] The provider session is single-flight per library, enforced by the application-owned coordinator session, with stale sessions invalidated on disconnect or provider switch. *Defensible default:* the landed coordinator documents "one coordinator per active session" and the native assessment notes that a single instance alone does not enforce single-flight.
- [ ] **OQ-12** — [ASSUMED] Use the existing UI as the design baseline. Canon bootstrap is outside this initiative unless separately requested.
- [ ] **OQ-13** — [ASSUMED] Live provider access, OAuth app registration, signing credentials, licence acceptance and store submission are performed by the owner and are not attempted by the automation; the plan only defines the artifacts that require them. *Defensible default:* the request states these are owner-controlled, and repository policy forbids accepting licences or using real credentials without authorization. *Owner sequencing, 2026-12-18:* the owner performs these steps and tests the mobile builds only after the Flatpak build is stable; Flatpak acceptance therefore precedes mobile device acceptance in M6.
- [ ] **OQ-14** — [ASSUMED] The release-candidate version identity and channel naming are decided at distribution-preparation time and are not fixed by this plan. *Defensible default:* `O-18` assigns store packaging, Linux package formats and version policy to an owner approval, and the manifests currently read 0.1.0.
- [ ] **OQ-15** — [ASSUMED] The Linux Flatpak portal grant for Markdown updates is assumed to be able to replace a user-selected file only where the portal permits it; where it does not, the safe updated-copy fallback is the accepted behaviour. *Defensible default:* `OBS-007` documents that the desktop strategy is not a filesystem compare-and-swap, and the platform assessment flags the portal constraint explicitly.
- [ ] **OQ-16** — [ASSUMED] Two-device acceptance for `AC-09`–`AC-13` uses two physical devices of different platform classes where available, otherwise two devices of the same class; the matrix actually used is recorded in the evidence register. *Defensible default:* `PLAT-005` proposes one small-screen device per OS but is optional, and the requirement is about causal convergence rather than device variety.
- [ ] **OQ-17** — [ASSUMED] Preserve TypeScript structural/protection preflight and native size/hash checks initially. Specify an authoritative validated-ingestion path and verify native command isolation before activation; whether structural verification must move natively is a design decision.
- [ ] **OQ-18** — [ASSUMED] The `books.data BLOB NOT NULL` schema constraint is evolved with an explicit versioned migration that preserves existing rows and their reading state, rather than by introducing a parallel catalog table in this initiative. *Defensible default:* `DAT-002` and the native assessment require versioned migrations that preserve data, and the assessment explicitly asks for a guarded restoration path before eviction is introduced.
- [x] **OQ-19** — [DECIDED, owner, 2026-12-18] Highlight and note flow (FR-28). A tap on a highlight always opens the annotation bar, with no long-press, and so turns no page even under `Forward anywhere`. The bar uses icons, each with an accessible name and, on desktop, a tooltip. Undo of a removal is not a causal sync operation: the removal stays local and reversible until the notice ends, then is committed (OQ-07's undo design applies only to global removal). The notice length stays at the bible's 6 s or the next page turn. Overlapping highlights merge. `H` and `N` are fixed keys. Creating a highlight from the keyboard or a screen reader, without a pointer selection, is a documented gap and is not claimed as met by NFR-06. *Proposed, not yet confirmed by the owner:* the merged highlight keeps the ID of the earliest-created one, the absorbed highlights are tombstoned, and their notes are joined in document order with a blank line; undo before commit restores all of them. A crash inside the notice window loses the removal and keeps the highlight, which is the safe direction (D1). *Basis:* UX research of 2026-12-18 (desk research only, no participant sessions); the validation plan is an open item for M5/M6.

---

## 9. Glossary

| Term | Definition |
|------|------------|
| MIN-SPEC-001 | The consolidated product and technical specification at `docs/Minima-Specification.md`, revision 1.0 draft. Its implementation-status tables are historical; this LP uses the requirement text and the owner-confirmed scope only. |
| AC-01 … AC-16 | The release acceptance scenarios defined in MIN-SPEC-001 §18.2. They are execution requirements, not claims of current coverage. |
| G1 … G7 | The mobile MVP go/no-go release gates defined in MIN-SPEC-001 §19.2: build and installation, reading and local data, highlights and Obsidian, synchronization, security and privacy, reliability and accessibility, distribution. |
| Landed component | Tier 1: code that exists in the repository and is covered by automated tests at repository level. |
| Product wiring | Tier 2: a component is reached by the application composition or a user-visible flow. |
| Verified release behavior | Tier 3: behaviour executed on an installed runtime — a signed iOS or Android application on a physical device, or an installed Flatpak — with the real integration, including authorized live providers where the scenario requires them. |
| Evidence register | The versioned mapping from source requirement families, acceptance scenarios and release gates to named evidence artifacts, each labelled with its tier and bound to a commit, runtime and provider. |
| CFI | EPUB Canonical Fragment Identifier — the structural, reflow-independent location of a passage, stored as the reading position. |
| Spine | The ordered list of reading resources in an EPUB; not the same as chapters. |
| TOC | Table of contents, used as the semantic chapter boundary source. |
| Fingerprint | The SHA-256 of the exact original EPUB bytes; the publication identity. |
| Journal | The versioned causal operation list `minima-journal-v1.json` stored in the user-authorized provider folder. |
| Operation / head / tombstone | An immutable causal mutation; a head is an operation not superseded by any child; a tombstone is a null-valued operation representing deletion. |
| Causal parent | The explicitly observed operation that a new operation supersedes. |
| Outbox | The durable, transactionally staged local mutations awaiting journal capture. |
| Observed version | The per-entity map of the operation the application has actually applied, updated atomically with materialization. |
| Materialization | Applying a validated journal projection to the local catalog and reading state while preserving causality and conflicts. |
| CAS | Compare-and-swap — a conditional remote write that succeeds only against an expected revision or strong ETag. |
| ETag | The HTTP entity tag returned by a WebDAV server; a strong ETag is required for journal compare-and-swap. |
| Revision | Dropbox's opaque file version identifier, or the local optimistic storage counter, depending on context. |
| Selective download | The explicit, user-requested retrieval of a remote book's bytes after its metadata is known. |
| Eviction | Removal of the local cached bytes of a book while preserving its identity, highlights and progress. |
| Global removal | A separate confirmed user action that records a tombstone without deleting remote objects. |
| Single-flight | The rule that one library runs at most one synchronization session at a time, with stale sessions invalidated. |
| Bounded capture drain | Consuming pending outbox snapshots in finite batches, reporting deferrals rather than blocking or truncating. |
| Projection guard | A check that a remote-applied change did not originate locally, used to suppress outbox echoes. |
| PKCE | Proof Key for Code Exchange — the protection used by the public-client OAuth authorization-code flow. |
| SAF | Android Storage Access Framework, for user-authorized documents and content URIs. |
| Security-scoped resource | The iOS mechanism that grants temporary access to a user-selected document. |
| Secret Service | The Linux desktop credential service used for native-only credential storage. |
| Managed region | The checksum-protected Markdown section owned by Minima, distinct from user-authored content outside it. |
| Adaptive pace | The per-publication reading-speed estimate learned from valid forward-turn samples, stored per device and never merged across devices. |
| Flatpak | The Linux application packaging format used for the single supported Linux target; runs the application in a restricted sandbox. |
| OSTree | The content-addressed update mechanism behind a Flatpak installation; the reason upgrade retains or replaces application data as it does. |
| XDG document portal | The mediated file-access interface used by sandboxed desktop applications, including Flatpak, to obtain user-selected documents. |
| DRM / LCP | Digital rights management; Readium Licensed Content Protection. Both are outside launch scope and protected publications fail closed. |
| Owner approval gate | A decision reserved to the product owner — live accounts and folders, OAuth registration, signing identities, licence acceptance, distribution submission and performance thresholds. |
| NFR | Non-functional requirement — a quality attribute with a measurable condition. |
| LP / SP | Long plan (this document and its plan) / short plan (a phase-scoped plan with its own specification). |

---

## 10. Spec Impact (conditional)

N/A — this document is a new LP-spec, not a revision of an existing one. The §10 spec-impact workflow applies at LP-spec revision time.
