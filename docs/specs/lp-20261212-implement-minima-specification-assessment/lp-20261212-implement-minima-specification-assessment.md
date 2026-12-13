# [LP-ASSESS] Implement the minima release specification

```yaml
project: minima
request_type: feature
assessed_modules: 4
```

**Date**: 2026-12-12  
**Author**: code-reviewer (merged by orchestrator)  
**Initiative**: Deliver the remaining MIN-SPEC-001 requirements for one coordinated iOS, Android and Linux Flatpak launch.

## Assessment baseline

- Requirements source: [`MIN-SPEC-001`](../../Minima-Specification.md), originally inspected at `e54b2f2`. Its implementation-status columns are historical.
- Implementation baseline: `main` at [`60eca28`](https://github.com/paolo-santucci/minima/tree/60eca289b480d88ba0f8c3fdc6ca11f464786148), including merged PR #1. [CI run 48957737097](https://github.com/paolo-santucci/minima/actions/runs/48957737097) passed the frontend checks, Chromium/WebKit browser tests and Linux Rust library tests. This run did not validate installed native apps, Flatpak, physical devices or live providers.
- Owner-confirmed scope: both providers, one active at a time; Flatpak on one supported Linux target (Fedora proposed); begin native bring-up early alongside work on the remaining sync gaps. DRM and unapproved proposals are outside launch scope.
- Local tool availability: `flatpak`, `flatpak-builder`, `adb`, `sdkmanager` and `xcodebuild` were not on PATH in this Linux environment.

---

## Module: Synchronization

[Module assessment](sync-assessment.md). Preserve the journal, CAS engine, native coordinator construction, immutable transfer, guarded materializers, revision-bound selection and live metadata conflict review. Finish consent, application-owned orchestration, progress choice, annotation conflicts, selective download UI, guarded redownload, eviction and global removal. Test both providers independently.

## Module: Native persistence, transport, and IPC

[Module assessment](native-assessment.md). Guarded native projection and insertion, sequence-aware acknowledgement and binary transport are implemented. Bind commands to approved native config and secure credentials; verify authority and frame isolation. Preserve migration/native precedence, transaction semantics and the reader gate when extending availability.

## Module: Reading, library, annotations, and export

[Module assessment](reader-assessment.md). Preserve working reader, adaptive pace, typography, highlights, migration-aware persistence and managed Markdown. Close native lifecycle, failed-save recovery, invalid locator, mobile file access, physical touch/accessibility, and publication validation gaps. Browser evidence does not substitute for installed acceptance.

## Module: Platform integration, build, and release

[Module assessment](platform-assessment.md). Native mobile projects and Flatpak packaging are absent. Start all three lanes early, lock dependencies across build and container paths, and validate actual installed-runtime file and credential access. Fedora is proposed, not a confirmed support claim.

## Spec Inputs

### Affected files (consolidated)

| Module | File | Relevance |
|---|---|---|
| Sync | `src/lib/sync/{coordinator,native-coordinator,persistent,materialization,book-materialization,selected-book,remote-catalog,catalog-availability,local-book-conflict,remote-book-conflict,dropbox,webdav,publications}.ts` | Existing contracts to compose and complete |
| Native | `src-tauri/src/{lib,sync_store,sync_http,book_conflict,library_store,reading_store,obsidian_file}.rs`, `src-tauri/src/sync_schema.sql`, `src-tauri/tauri.conf.json` | Native authority, SQLite upgrade, I/O, IPC and runtime |
| Reader | `src/{App,RemoteCatalog}.svelte`, `src/style.css`, `src/lib/{storage,engine,reader-session,epub-validation,obsidian-note,obsidian-export}.ts`, `e2e/` | Reached workflows, reader lifecycle, file access and regression evidence |
| Platform | `src-tauri/Cargo.toml`, `package.json`, npm/Cargo lockfiles, `.gitignore`, `.dockerignore`, `.github/workflows/`, `container/`, `scripts/prepare-foliate.mjs`, new native project and Flatpak inputs | Tracked platform scaffolds, reproducible toolchains and acceptance |

### Key risks (consolidated)

| ID | Risk | Source module | Severity |
|---|---|---|---|
| AR-01 | Caller-supplied provider authority, incomplete consent/secure storage and unverified native IPC isolate production activation from current components | Native, Sync | High |
| AR-02 | Outbox contention, reader writes, stale review and eviction can lose data if CAS/observation invariants are weakened | Native, Sync, Reader | High |
| AR-03 | Green browser/library CI or a converged journal could be mistaken for installed, applied or live-provider acceptance | All | High |
| AR-04 | Missing native targets and Flatpak portal/credential constraints; external access, signing and release approvals | Platform | High |
| AR-05 | Unverified actual EPUB expansion, device memory and failure recovery; bounded journal capacity | Reader, Native, Sync | High |
| AR-06 | Unlocked dependency resolution and stale status figures can cause build drift or duplicate work | Platform, Sync | Med |

### Tech debt (prioritized)

| Priority | Item | Module | Rationale |
|---|---|---|---|
| 1 | Adopt current evidence baseline and start locked native build/smoke lanes; track toolchain, owner access and supported matrix | Platform | Discover delivery blockers in parallel with sync foundations |
| 1 | Specify native command/consent boundary and add deterministic application-session integration under disabled production networking | Native, Sync | Establish prerequisites without exposing incomplete workflows |
| 2 | Finish guarded projection, annotation review, explicit resume, availability model and non-destructive migration | Native, Sync | Reuse landed transactions; prove no echo, stale writes or lost notes |
| 2 | Harden native reader, publication and file-access behavior; distinguish durable saves from displayed success | Reader, Platform | Close AC-01–08, AC-14 and AC-16 gaps |
| 3 | Verify authorized provider scenarios, installed-package upgrades, accessibility and coordinated release gates | All | Close AC-09–13/15 and remaining runtime gaps before launch |

### Integration points

- Shared Svelte/Foliate UI → typed Tauri API → native SQLite, trusted provider configuration and platform-granted documents. Keep provider actions at library level and reader controls transient.
- Per-library foreground orchestration → durable capture → conditional merge and mandatory immutable preparation → guarded projection → catalog/content/reader status. Device progress stays separate; unresolved conflicts remain canonical.
- Dropbox authorization and WebDAV compatibility → approved native destination and secure credential facilities → single active session. Activation, access and signing are distinct from publishing.
- Mobile WebViews and Linux Flatpak → installed tests of origin/IPC restrictions, actual EPUB/file/credential behavior and clean upgrade. Link evidence to commit, runtime and provider.

### Proposed scope boundaries

- **In scope:** MIN-SPEC-001 mandatory launch behaviors as confirmed by the owner; coordinated iOS, Android and one Flatpak target; both Dropbox and WebDAV; early native bring-up overlapping sync work; requirement-to-evidence mapping for AC-01–16 and G1–G7. Preserve installed offline reading, guarded export and causal histories.
- **Out of scope:** DRM, simultaneous providers, other Linux formats, new product scope from unapproved proposals, assumed performance thresholds or release dates, automatic provider switching or remote-object garbage collection.
- **Open for spec gate:** Fedora/runtime and mobile support matrix; provider account and release channels; bounded foreground/manual policy without adopting proposed background scheduling; explicit resume and safe removal/restoration policies; acceptance budgets after measurement. Separate owner approval for live folders, signing and any submission.
- **Vision reference:** no `docs/canon/product-vision.md` exists; use owner-confirmed scope and MIN-SPEC-001 §2 (reading first, offline, ownership, preservation, shared logic and mobile-first interactions).
