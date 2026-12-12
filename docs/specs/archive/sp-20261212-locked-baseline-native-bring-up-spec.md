> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-SPEC] Locked baseline and native bring-up

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_spec: docs/specs/lp-20261212-implement-minima-specification-spec.md
milestone: 1
```

**Date**: 2026-12-12
**Authors**: sp-pm · sp-architect · sp-qa
**Approved by**: Short-plan `--auto` gate
**Status**: archived
**Archived-date**: 2026-12-12
**Plan ref**: `${docs-root}/plans/sp-20261212-locked-baseline-native-bring-up-plan.md`

---

## 1. Context & Problem

### 1.1 Current state

The verified baseline is `60eca289b480d88ba0f8c3fdc6ca11f464786148`. [CI 48957737097](https://github.com/paolo-santucci/minima/actions/runs/48957737097) passed frontend checks, the production web build, Chromium/WebKit browser E2E and Linux Rust library tests. It did not launch an installed application on any platform. The local container baseline recorded 56 passing health checks, and `npm audit`, Svelte check, 152 unit tests, the Vite build, 12 Chromium/WebKit E2E tests and 22 Linux Rust library tests passed. `cargo fmt --check` reproduced unrelated differences already present at the baseline; M1 neither attributes nor repairs them. Parent specification §1.1 places the existing code in the **landed component** tier; **product wiring** and **verified release behavior** are largely absent, and no release gate `G1`–`G7` is closed.

M1 implementation has since verified that locked unbundled Linux debug and release builds both complete successfully, scratch `npm ci` and locked cross-target Cargo fetch pass, and a bounded Xvfb/D-Bus launch initializes app-owned SQLite in a disposable profile. That launch completed no real IPC round trip and produced no installed Flatpak result, so it is not installed-smoke evidence and does not satisfy `MC-03`.

Three baseline gaps define this milestone:

- **Unlocked dependency resolution at the assessed revision.** `package-lock.json` and `src-tauri/Cargo.lock` existed in the checkout but were untracked. CI ran `npm install`; the container build context excluded both lockfiles and seeded dependencies from manifests alone; the container image workflow did not trigger on lock-only changes; Cargo resolution was unrestricted. M1 verification now shows scratch `npm ci` and locked cross-target Cargo fetch passing. CI, container and release-path enforcement remain required. Foliate already fetches a pinned commit; package builds still need an explicit verified source input to avoid depending on a fetch during preparation (`R-06`, `R-09`).
- **No installed native lanes.** At the assessed revision no Android project, iOS project or Flatpak manifest was tracked. The current Linux container has no JDK, Android SDK/NDK, emulator or `adb`, no `xcodebuild`, and no `flatpak` or `flatpak-builder`. No installed Android, iOS or Flatpak smoke has run; the bounded Linux launch above exercised only an unbundled build, and the environment cannot silently convert this milestone into a paper exercise (`R-04`, `R-11`).
- **No reviewer-traceable evidence model.** The parent specification's prose traceability tables cannot enforce completeness. Historical status tables in `DEVELOPMENT.md` and `MIN-SPEC-001` can be mistaken for current evidence, and a green browser or Linux-library CI result can be mistaken for installed acceptance (`R-03`).

### 1.2 Problem statement

Maintainers, release reviewers and the downstream M2–M6 agents cannot currently answer, from the repository alone, which build inputs produced a checkout, which requirement family, acceptance scenario or release gate an artifact actually closes, or which native targets have been exercised. This affects every clean checkout, CI run, container image build, milestone handoff and release claim. The result is build drift, duplicated work, late discovery of platform blockers and an evidence claim that cannot survive review.

### 1.3 Opportunity

M1 is the cheapest point to lock the dependency graph and start the three native lanes, while synchronization and materialization work has not yet made platform assumptions. One evidence register and one runner-neutral smoke procedure can serve all later milestones, and starting Android, iOS and Flatpak scaffolds now surfaces toolchain, portal and packaging blockers before the sync path is frozen. The work extends the landed Tauri/SQLite/IPC application; it does not add product features.

### 1.4 Scope boundary

**In scope**

- A versioned, machine-checkable evidence register covering all 18 parent requirement families, Linux §14.3, `AC-01`–`AC-16` and `G1`–`G7`, plus its validator and initial records.
- Committing both lockfiles and enforcing them in clean-checkout CI, container bootstrap/smoke and documented release build commands.
- Verifying lock enforcement for mobile child Cargo processes and including the lockfiles in the container build context and image-workflow path filters.
- An explicit, pinned Foliate source-preparation path with deterministic tests and fail-closed behaviour.
- Committed Android debug, iOS simulator and Fedora x86_64 Flatpak scaffolds and lane scripts that reuse the existing app ID `com.paolosantucci.minima`, SQLite stores and typed IPC.
- One runner-neutral smoke procedure built on a synthetic EPUB, with recorded launch, local-library and real-IPC evidence where a prepared runtime exists.
- Blocked-lane records that name the exact missing tool and prerequisite whenever a lane cannot execute on the current container.

**Out of scope**

- Signed iOS/Android artifacts, physical-device installation and acceptance; final Flatpak package and upgrade/data-survival acceptance — these remain at M6 (`FR-02`–`FR-04` in the parent specification, `MC-03` second clause).
- Any new application feature, IPC command, UI surface or design change; synchronization activation, provider trust boundary, live Dropbox/WebDAV access and materialization (Phases 2–5).
- Installing Android/iOS SDKs, accepting licences, provisioning signing identities or submitting to any store; those are owner actions.
- Additional Linux package formats, DRM, simultaneous providers, automatic synchronization and adoption of proposed performance thresholds.
- The broader M5/M6 acceptance scenarios and release-gate evidence beyond the M1 lane smoke.
- Closing any release gate `G1`–`G7`. A blocked or skipped lane is a complete evidence record, not a pass.

A blocked lane does not satisfy `MC-03` and does not prevent independent M1 increments from landing. The existing frontend and Linux Rust CI checks remain in place. The owner controls SDK licences, the release matrix, signing, provider access and distribution. Fedora x86_64 is the proposed Flatpak smoke target, pending owner confirmation of the final runtime and SDK.

No product-vision canon file exists at `${docs-root}/canon/product-vision.md`; alignment is assessed against the approved parent specification §2 goals and non-goals, which remain binding.

---

## 2. Functional Requirements

Parent traceability: parent `FR-01` decomposes into `FR-01`–`FR-04`; parent `FR-23` decomposes into `FR-05`–`FR-11`; parent `FR-02`–`FR-04` are scoped for M1 to lane delivery, lane provenance and first installed smoke by `FR-12`–`FR-17` and `FR-19`, with signed physical-device and final package acceptance reserved for M6. Parent `FR-05`+ are not in this SP.

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | The repository contains a versioned evidence register [ASSUMED: JSON under `${docs-root}/`, OQ-01] whose required inventory with stable evidence IDs covers all 18 parent requirement families, Linux §14.3, every acceptance scenario `AC-01`–`AC-16` and every release gate `G1`–`G7`, and which explicitly records the excluded DRM and optional-proposal families as out of scope. | Must |
| FR-02 | A repository Node script validates the evidence register and exits non-zero for missing required IDs, duplicate IDs, dangling evidence references or records that omit required fields. | Must |
| FR-03 | Every evidence record names its artifact, exact tested commit, evidence tier, execution environment (browser simulation, Linux library, installed native smoke or release), runtime, provider (or `n/a`) and, for product-wiring evidence, the reached application path, and every release gate remains open unless release-tier evidence satisfies it. | Must |
| FR-04 | Every native lane that has not executed is recorded as blocked with the exact missing tool, the required host or licence prerequisite and the evidence IDs it leaves open. | Must |
| FR-05 | `package-lock.json` and `src-tauri/Cargo.lock` are tracked in the repository at the candidate resolutions observed at the assessed revision, without dependency upgrades [ASSUMED: commit existing candidates as-is, OQ-02]. | Must |
| FR-06 | Every clean-checkout dependency install and Cargo fetch/build/test step in CI, container seed/bootstrap/smoke and the documented release build command uses `npm ci` for Node dependencies and `--locked` for Cargo fetch, build and test [ASSUMED: release path is documented, OQ-03]. | Must |
| FR-07 | The project verifies whether Android and iOS child Cargo processes inherit lock enforcement and records the verified route or adds the explicit locked argument where inheritance is not proven. | Must |
| FR-08 | The container build context includes both lockfiles and the container image workflow triggers on lockfile-only changes. | Must |
| FR-09 | Package builds prepare Foliate from an explicitly supplied source path at revision `78914aef4466eb960965702401634c2cb348e9b1`, preserve the ZIP substitutions and upstream license, and fail without any network fallback when the supplied source is missing, invalid or at another revision. | Must |
| FR-10 | Deterministic tests cover successful pinned Foliate preparation, revision mismatch, required substitutions, license retention and bounded failure without network access. | Must |
| FR-11 | `CONTAINER.md`, `README.md` and the development documentation describe lockfile-based setup, explicit Foliate source preparation, native lane commands and known blockers, without modifying the `container/common` submodule. | Should |
| FR-12 | The repository commits an Android debug scaffold and a lane that constructs the locked build, install, launch and shared-smoke commands for an emulator and fails with an exact blocker when the toolchain is absent [ASSUMED: conventional generated project paths, OQ-04]. | Must |
| FR-13 | The repository commits an iOS simulator scaffold and a lane that constructs the locked build, install, launch and shared-smoke commands and reports unavailability when `xcodebuild` is absent [ASSUMED: conventional generated project paths, OQ-04]. | Must |
| FR-14 | The repository commits one Flatpak manifest [ASSUMED: Fedora x86_64 with GNOME Platform and SDK 51, OQ-06] and a lane that builds and installs the application against the named runtime and SDK with only the permissions required for reading and document import [ASSUMED: document-portal and display permissions only, OQ-13]. | Must |
| FR-15 | A single runner-neutral smoke procedure uses one synthetic EPUB [ASSUMED: repository-generated fixture, OQ-07] to import, open, navigate, terminate and reopen the application, then verifies the expected title, SHA-256 fingerprint and saved location through host-side inspection of app-owned SQLite in a disposable profile. | Must |
| FR-16 | Each executed lane records a pass or fail [ASSUMED: fixed disposition vocabulary, OQ-12] bound to the app ID `com.paolosantucci.minima`, exact commit, artifact identity, runtime including OS/API version, device class and architecture where applicable [ASSUMED: toolchain-minimum matrix, OQ-05], and the smoke steps completed. | Must |
| FR-17 | Each lane that cannot execute [ASSUMED: execution requires a prepared host, OQ-08 and OQ-09] records a blocked disposition that leaves `MC-03` unsatisfied, and no blocked or skipped result is accepted as installed smoke, a native pass or a release-gate closure. | Must |
| FR-18 | Every generated scaffold and package retains the existing app ID, SQLite schema and typed IPC command set, with desktop-only capabilities kept out of mobile builds and no new application or IPC feature added. | Must |
| FR-19 | Each native scaffold and lane records its generation command, tool version, exact inputs and host prerequisites so the lane can be reproduced on another prepared host. | Must |

Priority key — **Must**: blocks acceptance. **Should**: included if it does not jeopardise the deadline. **Could**: deferred unless trivial.

---

## 3. Non-Functional Requirements

Parent mapping: `NFR-01` corresponds to parent `NFR-09` (reproducibility), `NFR-02` to parent `NFR-10` (maintainability), `NFR-03` to parent `NFR-12` (portability); `NFR-04` makes the parent evidence-integrity obligation measurable for M1.

| ID | Category | Requirement | Metric |
|----|----------|-------------|--------|
| NFR-01 | Reproducibility | A clean checkout resolves dependencies only from the committed lockfiles in CI and container paths, every package build obtains Foliate from the explicit pinned source rather than an unpinned fetch, and exact observed Node, Rust, runner-image and lane-tool revisions are recorded. | Clean CI run: 2 lockfiles tracked; 100% of install/build steps use `npm ci` and `--locked`; 0 network fallbacks in Foliate preparation; exact Node, Rust, image and lane-tool revisions recorded for each executed lane. |
| NFR-02 | Maintainability | The three native lanes share one smoke procedure and thin platform adapters, without duplicating mobile business logic, and shared domain code remains free of Svelte, Tauri, SQLite and provider-SDK imports. | 1 smoke procedure for 3 lanes; 0 domain-module imports of Svelte/Tauri/SQLite/provider SDKs; ≤500 aggregate cyclomatic complexity per handwritten source file. |
| NFR-03 | Portability | Scaffolds, manifests and lane scripts handle paths, filesystem semantics, WebView behaviour and native capabilities by explicit detection rather than host-platform assumption, and keep desktop-only capabilities out of mobile builds. | Cross-platform review covers 3 targets; 0 desktop-only capabilities exposed in generated mobile scopes; identical app ID `com.paolosantucci.minima` on all 3 targets. |
| NFR-04 | Auditability | Evidence validation is deterministic and fail-closed, and blocked or pending records cannot be read as passes. | Validator exits 0 only when 100% of required IDs are present, 0 duplicate IDs, 0 dangling references, and every blocked lane names a missing tool and prerequisite; validator runs in CI on every change. |

---

## 4. Architecture Overview

<!-- OWNER: sp-architect. Do not modify sections 1, 2, 3, 7, 8. -->

### 4.1 Components involved

No UI surface is changed. The UI canon is absent; smoke uses the existing reader and `src/style.css` baseline without proposing components or states.

| Component | New / Existing | Role in this feature |
|-----------|---------------|----------------------|
| Evidence register and checker | New | `docs/evidence/register.json`, `scripts/check-evidence.mjs` and Node tests; inventory completeness, references and evidence-tier rules, without a database or new dependency. |
| Foliate source preparation | Existing | Extend `scripts/prepare-foliate.mjs` with explicit checksum-verified local archive input, safe staging, substitutions and deterministic Node tests. |
| Locked dependency inputs | Existing, newly tracked | Review and commit `package-lock.json` and `src-tauri/Cargo.lock` without upgrades. |
| CI and container paths | Existing | Wire locked installs, source provisioning, command-policy checks and register validation into existing workflows, project-owned container scripts and documentation. Do not modify `container/common/`. |
| Android lane | New | Generated `src-tauri/gen/android/`, `scripts/native/android.sh` and generation provenance; real debug APK build/install/launch on a prepared emulator. |
| iOS lane | New | Generated `src-tauri/gen/apple/`, `scripts/native/ios.sh` and provenance; real simulator build/install/launch on macOS/Xcode. |
| Flatpak lane | New | `packaging/flatpak/com.paolosantucci.minima.yml`, `scripts/native/flatpak.sh` and provenance; sandbox build/install/launch on the proposed Fedora x86_64 host. |
| Shared smoke and dispatch | New | `docs/native-smoke.md`, deterministic synthetic EPUB inputs under `tests/fixtures/native-smoke/`, and `.github/workflows/native-smoke.yml`; one manual protocol and three explicitly selected prepared-runner jobs. |
| Native application boundary | Existing, unchanged | Tauri app ID, command registration, native SQLite repositories, reader UI and capability separation are smoke subjects, not new APIs. |

**Independent implementation boundaries:** register/checker, Foliate preparer, and each target scaffold/adapter can be developed independently against §5. A subsequent wiring increment owns shared `package.json`, CI/container edits and cross-cutting documentation; parallel tasks must not each edit these files. Target adapters own only their target paths. The shared smoke protocol/fixture is delivered once, then consumed by all lanes. Register initialization and result incorporation are serialized; jobs produce separate artifacts rather than editing the register concurrently.

### 4.2 Component interactions

```mermaid
sequenceDiagram
    actor Maintainer
    participant Inputs as Locks and local Foliate archive
    participant Lane as Prepared target runner
    participant App as Installed minima
    participant Store as App-owned SQLite
    participant Check as Evidence checker
    Maintainer->>Lane: Dispatch target at exact commit
    Lane->>Inputs: Verify archive and locked dependencies
    alt Toolchain or authorized runner unavailable
        Lane-->>Maintainer: Blocked result with prerequisite
    else Target available
        Lane->>Lane: Build, install, launch packaged assets
        Maintainer->>App: Shared manual import, open, navigate
        App->>Store: Existing typed IPC persistence
        Maintainer->>App: Terminate and reopen without clearing data
        App->>Store: Existing typed IPC load
        Maintainer->>Store: Read-only host inspection after termination
        Lane-->>Maintainer: Build provenance and observed smoke result
    end
    Maintainer->>Check: Incorporate reviewed artifacts into register
    Check-->>Maintainer: Valid structure or explicit errors, not runtime certification
```

### 4.3 Data flow

1. A clean checkout supplies both tracked locks. An explicit provisioning step obtains the pinned Foliate archive and verifies its recorded digest before `MINIMA_FOLIATE_SOURCE=/absolute/archive.tar.gz npm ci`; package preparation itself never fetches. CI may download in that named provisioning step; an offline package build supplies the same archive locally. The container seeds npm using `npm ci --ignore-scripts` and Cargo using the existing seed script's `--locked` option; bootstrap prepares Foliate from the supplied source and runs `npm ci`. Include locks in `.dockerignore` and image workflow filters. Caches never override locks.
2. Direct Cargo fetch/build/test commands use `--locked`. The documented unbundled Linux debug/release paths retain `npm run tauri -- build [--debug] --no-bundle -- --locked`. Mobile adapters use the locked local CLI (no opportunistic `npx` install), pass the CLI-supported trailing Cargo argument, and verify on the actual target tooling that child Cargo receives `--locked`. Record command/log proof plus a negative lock-drift test in a disposable copy. Source review or a cross-target `cargo fetch` alone is not that verification; block the build if the route is unproven.
3. Generate Android/iOS projects using that CLI on prepared hosts, record exact command, tool versions, inputs and generated-file provenance, and commit reviewed source/configuration only. No handwritten placeholder counts as generated scaffold. Missing Java/SDK/NDK or Xcode means generation and its delivery obligation are **blocked**, not accomplished. Do not add business logic to generated projects or bypass desktop capability guards. Android installs a debug APK through `adb`; iOS installs the simulator `.app` using `xcrun simctl` on the selected booted simulator. Both package production frontend assets, not a development-server URL.
4. Flatpak candidate: Fedora host, x86_64, `org.gnome.Platform//51` with `org.gnome.Sdk//51`, based on the official Tauri GNOME SDK 51 example's WebKitGTK dependency set. This is a proposal requiring dependency/build validation and owner confirmation, not an assertion that plain Freedesktop SDK contains WebKitGTK. Record exact runtime/SDK refs and OSTree commits plus required Rust/Node SDK extensions and versions; do not resolve “newest” silently. The manifest supplies local verified Foliate and locked npm/Cargo sources for an offline build phase, installs the existing binary/assets, and grants only validated display/GPU/session needs. Use document portals rather than broad host filesystem access; no network permission or blanket session-bus access. Missing SDK extensions, WebKitGTK, portal support or tooling leaves the lane blocked or failed rather than widening permissions.
5. Dispatchable native CI consumes owner-prepared runner labels/identities and an explicit target, uses isolated test data, uploads provenance even on failure, and never requires signing/distribution secrets. A queue waiting for a runner is `pending`, not passed; the maintainer records the unavailable-runner blocker if it cannot execute. Build/install/launch can be automated, but manual smoke remains `not-run` until an operator executes the single protocol. No self-hosted native job is exposed to untrusted pull-request execution. Existing browser/Linux-library checks remain blocking and separate.
6. The synthetic fixture has fixed bytes, a documented SHA-256, known title and at least two spine items. The operator imports via the existing picker, opens, navigates into the second item, waits for the save, captures the observed location, terminates, reopens and confirms restored position. After termination, host tools inspect app-owned `minima.sqlite3` read-only: `books.id` equals the fixture SHA-256, `books.title` matches, stored bytes hash correctly, and `reading_states.book_id`/decoded `payload` match the captured persisted location. Use a fresh emulator/simulator/app profile or disposable Flatpak user environment, never a personal library. Android debug `run-as`, the simulator app data container and the isolated Flatpak data directory are host-side inspection routes, not application IPC.
7. Retain sanitized observations and provenance in a CI artifact or repository evidence report and reference them from the register. A build artifact, initialized SQLite tables or an eight-second local startup cannot substitute for completed installed import/navigation/reopen observations. MC-03 stays unsatisfied until all required installed lanes pass; all G1–G7 stay open in M1.

---

## 5. API / Contracts / Data Model

<!-- OWNER: sp-architect. -->

### 5.1 New or changed API endpoints

**No HTTP endpoint, application IPC command or product data contract changes.** The following repository-tool contracts are the complete shared boundary; implementation follows these shapes.

```ts
type Disposition = 'pass' | 'fail' | 'blocked' | 'not-run' | 'pending';
type Tier = 'landed-component' | 'product-wiring' | 'verified-release';
type Environment = 'source-review' | 'browser-simulation' | 'linux-library'
  | 'local-native-startup' | 'installed-native-smoke' | 'release';
type Target = 'android' | 'ios' | 'flatpak';
type Artifact = {
  ref: string;                  // repository-relative file or immutable HTTPS artifact URL
  sha256: string | null;        // required for built package/fixture, null for textual report
};
type Blocker = { missingTools: string[]; prerequisite: string; affectedIds: string[] };
type Runtime = {
  os: string; version: string; arch: string; deviceClass: string;
  webview: string;             // observed version or explicit "unknown: <reason>"
};
type Native = {
  target: Target; appId: 'com.paolosantucci.minima';
  package: Artifact | null;    // null only before a successful build
  fixtureSha256: string;
  steps: {
    build: Disposition; install: Disposition; launch: Disposition;
    import: Disposition; open: Disposition; navigate: Disposition;
    reopen: Disposition; sqlite: Disposition;
  };
};
type Evidence = {
  id: string; artifact: Artifact; commit: string; // full 40-hex tested/source-assessed SHA
  tier: Tier; environment: Environment; runtime: Runtime;
  provider: 'n/a' | 'dropbox' | 'webdav';
  disposition: Disposition;
  reachedPath: string | null;  // required, nonempty for product-wiring
  blocker: Blocker | null;     // required for blocked
  native: Native | null;      // required for installed-native-smoke
};
type Obligation = {
  id: string; kind: 'family' | 'linux' | 'acceptance' | 'gate' | 'exclusion';
  source: string;             // repository-relative source document plus section/ID
  scope: 'in-scope' | 'out-of-scope';
  state: 'open' | 'closed' | 'excluded';
  supporting: string[];       // Evidence IDs; observations, not automatic closure
  closing: string[];          // Evidence IDs accepted for closure
};
type Register = { schemaVersion: 1; obligations: Obligation[]; evidence: Evidence[] };
type Provenance = {
  schemaVersion: 1; target: Target; commit: string;
  generation: { command: string; tools: Record<string, string>; inputs: Artifact[] };
  hostPrerequisites: string[]; runtime: Runtime;
  tools: Record<string, string>; runnerImage: string; // exact identity or explicit unavailable reason
  commands: string[]; lockProof: Artifact | null; result: Evidence;
};
```

**Evidence checker:** `node scripts/check-evidence.mjs [register-path]` defaults to `docs/evidence/register.json`. Input is JSON `Register`; stdout is JSON `{valid:boolean, counts:{families:number, linux:number, acceptance:number, gates:number, exclusions:number, evidence:number}, errors:Array<{code:string,id:string|null,message:string}>}`. Exit 0 means structural/policy validation only; exit 1 means invalid content, exit 2 means invocation/read/JSON parse failure. Diagnostics identify fields/IDs without dumping file contents or sensitive absolute paths. Errors include unsupported version, missing/duplicate inventory or evidence ID, invalid enums/commit/digest, absent required fields, dangling source/artifact/evidence reference, invalid blocked/pass combination and forbidden closure/tier escalation.

The checker owns a small explicit inventory independent of register contents: families `PRD`, `UX`, `PLAT`, `LIB`, `READ`, `TIME`, `ANN`, `OBS`, `SYN`, `DBX`, `DAV`, `DAT`, `ARC`, `IOS`, `AND`, `SEC`, `NFR`, `ERR`; `LINUX-14.3`; `AC-01`–`AC-16`; `G1`–`G7`; exclusions `DRM`, `UX-016`, `LIB-007`, `ANN-006`, `OBS-009`, `DAT-005`, `TIME-004`, `SYN-028`. Family coverage does not cancel explicitly excluded individual proposals. Source references point to MIN-SPEC-001 or the approved parent, not historical implementation-status assertions. Local file references must exist inside the repository; HTTPS references must identify the tested run/artifact, not a mutable “latest” URL. No remote network check is required by the deterministic checker.

All required obligation IDs occur once; exclusions have `scope:out-of-scope`, `state:excluded`, no closing evidence and a reason in their referenced source. In-scope rows remain open with empty closing references when unverified. Every evidence row has an artifact, including blocked rows (a blocker/provenance report); unknown runtime values are explicit reasons, never invented versions. Evidence IDs are stable descriptive handles, not array indexes. Initial records distinguish the assessed baseline CI, source-reached wiring, local startup, and three blocked installed lanes.

`pass` installed smoke requires a package digest, actual installed runtime, `product-wiring` tier, nonempty reached path, no blocker and all eight declared native steps passed. `reopen` covers terminating the process and reopening the book in a fresh process without clearing app data. `verified-release` requires `environment:release` and a passing disposition; browser/library/local-startup evidence cannot carry it. Lower-tier evidence may support but never close a release gate. In M1 every gate has `state:open` and `closing:[]`; the checker rejects any closure until a later reviewed policy change defines release obligations. It cannot certify the truth of logs or provider/device coverage by schema alone.

**Foliate preparer:** `MINIMA_FOLIATE_SOURCE=/absolute/archive.tar.gz node scripts/prepare-foliate.mjs` (also invoked by postinstall). Input is a local tar.gz for revision `78914aef4466eb960965702401634c2cb348e9b1`; candidate SHA-256 is `4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38` from the assessment and must be reconfirmed before adopting it as the constant. Success exits 0 and produces `vendor/foliate-js`; failure exits nonzero with categorized missing-source, checksum, unsafe-archive, missing-entry/license, substitution or filesystem error. No source input means failure even if an old revision stamp exists. Hash before extraction, reject traversal/absolute/link entries, extract only inside unique staging, validate entry points/license, apply ZIP/fflate substitutions and fail-closed PDF stub, then replace the target. An equivalent immutable local source requires equally strong content verification and explicit provenance, not trust in `.minima-revision` alone.

**Target adapters:** `scripts/native/<target>.sh <preflight|generate|build|install|launch> <output-directory>` for `android`, `ios`, `flatpak`. Explicit environment inputs select the local Foliate archive, prepared device/simulator and toolchain paths; each adapter documents these in its provenance. Preflight is read-only and lists all missing prerequisites; generate uses actual target tooling (Flatpak validates its tracked manifest rather than generating a mobile project). Build/install/launch stop on the first dependent failure. Output is `provenance.json` conforming to `Provenance` plus sanitized logs and package artifacts; exit 0 means the requested action succeeded, 1 means execution failure, 2 means blocked prerequisite or invalid invocation. Action success never sets unexecuted smoke steps to pass. Host data/profile selection must be explicit before install/launch; existing personal data is not cleared.

**Shared manual result:** the operator completes the `Evidence.native.steps` observations using `docs/native-smoke.md` and adds the report reference. No operator observation is synthesized by CI. A missing manual step keeps the smoke `not-run` or `pending`; a reached assertion failure is `fail`; an unavailable prerequisite is `blocked`.

### 5.2 Data model changes

- **Added:** version-1 JSON register, target provenance reports and tracked build inputs described above.
- **Unchanged:** native `books`, `reading_states`, sync schema, IndexedDB migration contract and IPC serialization. No SQLite migration, data backfill or downtime; additive repository artifacts can be reverted without modifying user data.
- **Breaking changes:** none to product contracts; `~` developer setup intentionally requires an explicit verified Foliate source and locked installs instead of implicit postinstall fetch. Document this setup change in the same increment. No removed product fields or APIs.

### 5.3 Events / Messages (if applicable)

No new application events or background work. Target jobs publish independent provenance artifacts keyed by target, full commit and run/attempt identity. A maintainer incorporates them in a serialized register edit, preserving older observations; re-ingestion of the same stable evidence ID is a reviewed update, not a second duplicate row. Out-of-order job completion cannot replace newer evidence by timestamp or imply a different commit was tested.

---

## 6. Edge Cases, Spec Impact & Help Impact

<!-- OWNER: sp-architect for all three subsections (§6.1, §6.2, §6.3).
     sp-qa MUST cover §6.1 with tests in §7.1/§7.2 but MUST NOT modify §6.2 or §6.3.
     §6.2 is conditional — see spec-impact-trigger.md for inclusion rules.
     §6.3 is conditional — see help-impact-trigger.md for inclusion rules. -->

### 6.1 Edge Cases

| ID | Scenario | Expected behaviour |
|----|----------|-------------------|
| EC-01 | Empty register or omitted inventory/exclusion | Reject missing IDs explicitly; an empty evidence array is not completed coverage. Open obligations may lack pass evidence but initial known observations/blockers are recorded. |
| EC-02 | Malformed JSON, duplicate IDs, missing artifact or dangling evidence reference | Nonzero checker exit with stable categorized diagnostics; no partial success summary. |
| EC-03 | Browser/library/local startup mislabeled as installed or release success | Reject invalid tier/environment/native-step combinations; supporting evidence never closes gates. |
| EC-04 | Missing Foliate source, wrong archive digest/revision or forged revision stamp | Fail without fetch or reuse-by-stamp; leave a previously valid target intact. |
| EC-05 | Unsafe archive, missing engine/license, substitution failure or interrupted staging | Refuse before publication; remove only invocation-owned staging, retain prior usable target and report failure. |
| EC-06 | Concurrent preparers or lane runs | Use unique staging/output/profile paths; reject concurrent publication to the same vendor target with a visible exclusive lock and paired cleanup. Separate checkouts for parallel builds; no shared register writes or personal profile cleanup. |
| EC-07 | Lock drift, absent/untracked lock or warm cache hiding resolution | Check tracked locks, clean `npm ci`, locked Cargo and negative drift fixtures; fail instead of updating locks during build. |
| EC-08 | Mobile CLI accepts an argument but child Cargo inheritance is unverified | Do not call mobile locking verified; require actual target command/log and negative drift proof. Cross-target fetch is resolution evidence only. |
| EC-09 | Java/SDK/NDK/Xcode absent, licence not approved, generator unavailable | Block generation/build with exact tools/host prerequisite and affected IDs. Do not commit substitute scaffolds or report generated delivery complete. |
| EC-10 | Flatpak SDK lacks WebKitGTK/extensions, runtime unavailable or Fedora unconfirmed | Keep named GNOME 51 candidate provisional, report exact dependency/owner blocker; no assumption about Freedesktop contents or automatic SDK upgrade. |
| EC-11 | No prepared CI runner, queued dispatch or no manual operator | Record pending/blocked or not-run as applicable; runner configuration and delivered scripts are not executed smoke. |
| EC-12 | Fresh disposable library, cancelled import or failed picker/portal | Begin with no fixture row; cancellation or failure yields no successful import assertion. Native platform gaps are reported, not patched by new test IPC or permission expansion. |
| EC-13 | Launch succeeds but imported row, byte hash, navigation save or reopen differs | Fail at the observed step; retain diagnostics and no native pass. SQLite table creation alone is insufficient. |
| EC-14 | Application still running, WAL data outstanding or database inaccessible | Terminate cleanly and inspect consistent read-only state including WAL where needed; inability to inspect blocks the assertion. Never modify production data or infer success from stale rows. |
| EC-15 | Old artifact, changed fixture bytes, stale profile or different commit | Reject mismatched provenance; rerun in a fresh disposable profile with the specified fixture/package digest. Never relabel historical results as the current HEAD. |
| EC-16 | Native build exposes desktop capabilities or packages a dev URL | Fail boundary/package review; retain the existing command set and platform guards. No smoke pass via browser fallback. |
| EC-17 | Successful emulator/simulator/Flatpak smoke is presented as M6 acceptance | Keep G1–G7 open; signed devices, upgrade/data survival, live providers and release budgets remain external release evidence. |

**Impact evaluation:** §6.2 is omitted: no existing product behavior, provider or limit is changed, and there is no spec canon destination for build-dependency/setup claims. Do not fabricate deltas; the canon absence is already tracked by §8 OQ-10/OQ-11, and owner confirmation of the provisional SDK belongs with OQ-06. §6.3 is omitted: no existing user-facing help/onboarding/FAQ/tutorial/release-notes page is made stale; developer/container setup documentation is updated as implementation documentation under FR-11.

---

## 7. Test Strategy

<!-- Section 7.3 is initially written by sp-pm.
     Sections 7.1 and 7.2 are written by sp-qa.
     sp-qa enriches 7.3 but does not remove existing tests. -->

### 7.1 Unit tests

<!-- OWNER: sp-qa. Which units need new tests? What behaviour must be covered? -->

- [ ] `check-evidence.mjs inventory` — FR-01, EC-01: accept exactly 18 families, 1 Linux obligation, 16 scenarios, 7 gates and 8 exclusions from §5.1; delete each required ID in turn and reject it even if register-provided counts claim completeness; exclusions remain excluded with no closing evidence.
- [ ] `check-evidence.mjs record validation` — FR-02, EC-02: accept a complete version-1 record; reject unsupported versions, duplicate obligation/evidence IDs, dangling references, missing artifacts/fields, invalid enums, abbreviated commits and invalid SHA-256 values with field/ID diagnostics rather than raw input.
- [ ] `check-evidence.mjs tier policy` — FR-03, EC-03/17: accept correctly attributed browser, library and local-startup supporting observations; reject their promotion to installed/release evidence, empty product-wiring paths and any M1 gate closure, including a purported release pass.
- [ ] `check-evidence.mjs blocker validation` — FR-04: accept blocked Android/iOS/Flatpak reports with tools, prerequisite and affected IDs; reject empty/missing blocker fields and blocked results with all steps marked pass; explicit unknown-runtime reasons are accepted, invented or missing values are not.
- [ ] `CI/container lock-input policy` — FR-05, EC-07: accept both tracked candidate locks with unchanged resolutions; reject absent, ignored, untracked or upgraded replacements, regardless of a warm dependency cache.
- [ ] `CI/container command-policy checks` — FR-06: accept `npm ci`, seed `npm ci --ignore-scripts`, direct Cargo fetch/build/test with `--locked`, and the two exact Linux Tauri commands in §7.2; reject `npm install`, missing locks and unlocked nested commands, naming the file/step.
- [ ] `android.sh / ios.sh lock-proof policy` — FR-07, EC-08: retain the Tauri CLI 2.13.0 → cargo-mobile2 0.23.0 trailing-argument trace as source-review evidence; reject a source trace, accepted CLI argument or cross-target fetch as actual child-process proof; require target logs plus negative drift proof before verified build claims.
- [ ] `container build-context / image-filter checks` — FR-08: include both exact lock paths and match either lock-only change; reject an ignore-rule exclusion or missing workflow filter even if the other lock is covered.
- [ ] `prepare-foliate.mjs source verification` — FR-09, EC-04: accept the independently reconfirmed pinned archive digest; reject unset/missing input, wrong revision/digest, corrupt gzip and forged `.minima-revision` without network calls or mutation of a previously valid target.
- [ ] `prepare-foliate.mjs staging and substitutions` — FR-09/10, EC-05/06: valid staging retains upstream license, ZIP/fflate substitutions and fail-closed PDF stub; inert traversal, absolute, symlink/hardlink entries, missing engine/license, substitution mismatch, filesystem failure or interruption publish nothing, preserve prior target and clean only invocation-owned staging; contending publication fails with visible lock ownership and paired release.
- [ ] `Foliate deterministic Node tests` — FR-10: repeated valid/invalid fixture runs yield identical outcomes with network denied; deliberately omit a required license/substitution assertion in a review mutation and require the relevant fixture assertion to fail, not silently skip; wrong-source cases finish within the test harness deadline.
- [ ] `CI/container documentation checks` — FR-11: accept matching setup/lane commands and blocker descriptions in all three required documentation locations; reject obsolete unlocked examples, a contradicted lane-pass claim or changed `container/common` gitlink.
- [ ] `scripts/native/android.sh` — FR-12, EC-09: with explicit emulator/toolchain/profile inputs, construct locked local-CLI generation/build, `adb` install and launch actions; missing JDK/SDK/NDK/emulator/adb or unapproved licence yields all exact prerequisites, exit 2 and no placeholder scaffold or dependent action.
- [ ] `scripts/native/ios.sh` — FR-13, EC-09: construct the source-traced simulator recipe in §7.2 with selected UDID and disposable profile; absent macOS/Xcode/XcodeGen/CocoaPods/runtime/target produces exit 2, no generation claim and no direct-Xcode bypass of the CLI options server.
- [ ] `Flatpak manifest / scripts/native/flatpak.sh` — FR-14, EC-10: retain provisional Fedora x86_64, `org.gnome.Platform//51` and `org.gnome.Sdk//51`, explicit extensions and revisions; reject missing dependencies, automatic “latest”/SDK substitution, network/broad filesystem/blanket session-bus grants; never widen permissions to fix a portal failure.
- [ ] `shared smoke fixture and protocol` — FR-15: verify reproducible fixed bytes, declared title, SHA-256 and at least two spine items, with one protocol consumed by three lanes; changed fixture bytes or missing navigation/reopen/SQLite assertion invalidates completion.
- [ ] `native provenance result policy` — FR-16, EC-13/15: accept a fully observed installed result with exact commit, package/fixture digests, app ID, runtime and reached path; reject missing identity, stale commit, package mismatch or any incomplete/failed required step as a pass; step-count ambiguity is tracked in OQ-15.
- [ ] `native dispatch disposition policy` — FR-17, EC-11: distinguish executed pass/fail, queued pending, absent prerequisite blocked and unobserved manual smoke not-run; reject skipped as an enum and reject interpreting any non-pass as MC-03 completion while independent increments remain eligible to proceed.
- [ ] `native application boundary checks` — FR-18, EC-16: accept unchanged app ID, schema, IPC registration and platform guards; reject an added smoke/SQL/path command, desktop-only mobile capability, dev-server URL or browser persistence fallback.
- [ ] `native provenance metadata` — FR-19: accept generation command, exact tools/inputs/digests, prerequisites, commands, runtime and runner identity or explicit unavailable reason; remove each required field in turn and require a named-field error rather than guessed versions.

### 7.2 Integration tests

<!-- OWNER: sp-qa. -->

- [ ] `check-evidence.mjs CLI` — Run default and explicit register paths against repository fixtures offline: exit 0 and §5.1 JSON shape with counts 18/1/16/7/8 and evidence count; missing ID plus duplicate plus dangling artifact returns exit 1, `valid:false` and all relevant `{code,id,message}` errors. Bad arguments, unreadable file and malformed JSON return exit 2 with no success claim; no full input, sensitive path or stack trace is exposed. Covers EC-01/02.
- [ ] `checker reference boundary` — Accept existing repository-relative source/artifact references and immutable HTTPS run/artifact references without fetching; reject escape paths, symlink escapes, missing local targets and mutable “latest” references offline, without disclosing file contents outside the repository. Covers FR-02/03.
- [ ] `initial register / CI validation` — Check assessed CI, source-reached wiring, eight-second startup and three blocked installed-lane records remain distinct, commit-bound observations; all G1–G7 are open with empty closing arrays. Run validation on ordinary and lock-only CI changes; injecting a gate closure or incomplete blocker fails the check. Covers FR-01–04/17, EC-03/17.
- [ ] `clean locked checkout / container / release commands` — With explicit verified Foliate source and provisioned dependency access, run `npm ci`, `cargo fetch --manifest-path src-tauri/Cargo.toml --locked`, `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked`, `npm run tauri -- build --debug --no-bundle -- --locked` and `npm run tauri -- build --no-bundle -- --locked`; locks remain byte-identical. Inspect seed/bootstrap/smoke and documented release paths for equivalent enforcement. In disposable copies introduce manifest/lock drift and remove each lock, including with warm caches: fail before resolution updates, leaving reviewed locks untouched. Covers FR-05/06, EC-07; historical success is not a new execution.
- [ ] `container context / image workflow` — Build-context inspection includes both tracked locks; test path-filter matching separately for npm-only and Cargo-only changes and observe an actual lock-only image run on an authorized runner. Removing either allowlist/filter entry fails; verify common submodule gitlink unchanged. A simulated path-filter match alone is not image-build evidence. Covers FR-08/11.
- [ ] `Foliate local archive / postinstall` — Reconfirm the candidate digest before adopting it; with network unavailable run `MINIMA_FOLIATE_SOURCE=/absolute/archive.tar.gz node scripts/prepare-foliate.mjs` and the `npm ci` postinstall path using supplied dependencies. Assert exit 0, pinned output, license, ZIP/fflate substitutions and refusing PDF stub. Missing input despite a stale stamp, wrong revision/digest and invalid archive fail nonzero before fallback fetch and preserve the old target byte-for-byte; fail the test on any attempted network use. Covers FR-09/10, EC-04.
- [ ] `Foliate hostile archive / publication lifecycle` — Offline inert fixtures cover traversal/absolute/link entries, missing license/entry and substitution mismatch, with isolated validator/staging tests where checksum rejection would otherwise mask extraction checks; failure or interruption preserves old vendor bytes and unrelated files. Race two preparers at a controlled publication barrier: one exclusive publisher, visible contention, unique staging and paired cleanup on success/failure; next invocation can acquire the released lock. Use a harness deadline, not sleeps, and record its configured value. Covers EC-05/06.
- [ ] `scripts/native/android.sh contract` — On a prepared, authorized emulator host run preflight/generate/build/install/launch and validate each `Provenance` report, exact app ID, packaged frontend and actual generated Android sources. Exit 0 applies only to the requested successful action, not manual smoke. Missing tools/licence gives exit 2 with exact blocker; a real build/install/launch failure gives exit 1, stops dependent actions and retains sanitized logs. Current container execution is blocked, not replaced with generated placeholders. Covers FR-12/19, EC-09/16.
- [ ] `scripts/native/ios.sh contract` — On prepared Apple Silicon macOS use the locked local CLI `ios init --ci --skip-targets-install` and `npm run tauri -- ios build --debug --target aarch64-sim --no-sign --ci -- --locked`; verify generated `minima_iOS` scheme and `gen/apple/build/arm64-sim/Minima.app`, then `xcrun simctl install <UDID> <app-path>` and `xcrun simctl launch <UDID> com.paolosantucci.minima`. Validate §5.1 provenance and exit 0 per action; missing Xcode/runtime/tools gives exit 2, build/install/launch failure exit 1 with no later actions. This source-derived recipe is not a simulator execution result. Covers FR-13/19, EC-09/16.
- [ ] `mobile CLI / child Cargo lock enforcement` — Separately on Android and iOS capture actual child Cargo arguments proving trailing `-- --locked` arrived, then run a manifest/lock-drift negative in a disposable copy with dependencies available: lock refusal without resolution changes. Accept CLI/cargo-mobile2 source tracing only as static support; without target logs and negative proof leave execution blocked. A successful cross-target fetch cannot satisfy this check. Covers FR-07, EC-08.
- [ ] `scripts/native/flatpak.sh / manifest contract` — On prepared Fedora x86_64 validate then build/install/launch against provisional GNOME Platform/SDK 51 with explicit OSTree and extension versions, offline build inputs and document portal; validate §5.1 provenance and exit 0 per completed action. Missing Flatpak/builder/runtime/WebKitGTK/extensions yields exit 2, reached build/portal failures yield non-success without permission expansion or automatic SDK changes. Inspect resulting sandbox for no network/broad-host/blanket-bus access. Current container cannot execute this lane. Covers FR-14/19, EC-10/16.
- [ ] `native-smoke workflow / prepared runners` — Explicit authorized dispatch selects one target and isolated outputs; completed actions upload provenance even on failure. Absent runner stays pending/blocked, missing operator leaves smoke not-run, no untrusted PR starts a self-hosted job, and signing/provider secrets are not requested. Verify original browser/Linux-library checks remain blocking; runner setup alone produces no smoke pass. Covers FR-04/17, EC-11.
- [ ] `installed Android / shared manual smoke` — On an actual debug emulator install use a fresh selected profile, existing picker and real typed IPC: import fixture, verify title, open/navigate into spine item two, wait for durable save, record location, terminate/reopen and observe restoration. After termination inspect app-owned SQLite read-only via debug `run-as`: book ID and stored-byte hash equal fixture digest, title matches, state book ID/decoded payload match recorded location. Cancellation or picker failure creates no fixture row/pass; a missing/wrong row, hash or location fails at that step. No mock IPC, direct test inserts or browser substitute. Covers FR-12/15/16, EC-12/13.
- [ ] `installed iOS / shared manual smoke` — On the selected booted simulator perform the identical protocol against packaged assets and actual IPC, then inspect its terminated app data container read-only for the same title/digest/bytes/state assertions. Cancellation/unavailable picker is non-success; navigation/reopen mismatch fails rather than falling back to IndexedDB or adding test IPC. Preserve selected simulator identity in evidence. Covers FR-13/15/16, EC-12/13.
- [ ] `installed Flatpak / shared manual smoke` — On the named Fedora x86_64 runtime perform the identical protocol via the document portal in an isolated Flatpak user environment; inspect terminated app-owned SQLite read-only for the same title/digest/bytes/state assertions. Portal cancellation/failure or missing native persistence records non-success, without broadening sandbox grants. A standalone Linux binary/Xvfb startup is not this result. Covers FR-14/15/16, EC-12/13.
- [ ] `shared smoke / SQLite inspection lifecycle` — Verify the fixture row is absent before import; after clean termination inspect a consistent database/WAL snapshot without changing data. While app is running, data is outstanding or access is denied, stop/block the assertion until safe inspection is possible; never treat stale rows or table creation as proof. Verify database/profile files are not modified by inspection. Covers FR-15, EC-14.
- [ ] `lane provenance / result incorporation` — Feed separately produced target artifacts to serialized register review in reverse completion order; retain original commit/run identities, stable IDs and historical observations. Same-ID re-ingestion is reviewed update, not duplicate append. Mismatched package/fixture hashes, commit or stale profile rejects the new pass claim; parallel lanes use separate checkouts, outputs and profiles with no concurrent register writes or personal data cleanup. Covers FR-16/19, EC-06/15.
- [ ] `native packages / unchanged application boundary` — Review all three packaged identifiers, production assets, schema and registered IPC against baseline; a mobile desktop-capability leak, dev URL or extra SQL/path/smoke IPC fails boundary review. Browser-only persistence or SQLite initialized without UI import/save/reload cannot count as native IPC success. Covers FR-18, EC-16.
- [ ] `three-lane evidence / milestone handoff` — Only reviewed Android-emulator, iOS-simulator and installed-Flatpak observations completing the shared protocol support MC-03; replace any one with blocked/pending/not-run/fail or local-startup/browser/library evidence and MC-03 stays open. Even three passing smoke reports leave G1–G7 open and M6 signed-device/upgrade/live-provider acceptance unclaimed. Covers FR-03/04/16/17, EC-03/11/17.
- [ ] `setup documentation / provenance reproduction` — On a second prepared host follow the documented generation/input/tool commands without undocumented resolution or source downloads; verify exact inputs and versions in the result. Missing prerequisite yields a named blocker, conflicting pass claims or changed common gitlink fail review. Covers FR-11/19.

**Verification execution policy:** These are test definitions, not executed results. This container lacks all three installed-lane prerequisites; actual generation, child-Cargo propagation and runtime smoke remain blocked. Command-construction fixtures may test adapter control flow, never certify a scaffold, installed app or real IPC. MC-01 checks register coverage and truthful baseline attribution; MC-02 requires clean locked build evidence; MC-03 remains open until all three installed smoke results exist. Independent register, lock and source-preparation work can proceed.

**NFR verification:** NFR-01 uses the clean-checkout, command-policy, container and offline Foliate checks: two tracked locks, 100% locked relevant commands, zero preparation network attempts and recorded exact Node/Rust/image/lane-tool identities. NFR-02 uses review of one shared protocol across three thin adapters, dependency-import inspection (zero prohibited domain imports), and a consistent available complexity analyzer (≤500 aggregate cyclomatic complexity per handwritten source file); unavailable measurement is reported unverified, not passed. NFR-03 uses a three-target identifier/capability/package/path review (including paths with spaces) and actual prepared-host runtime results, with zero desktop-only mobile grants. NFR-04 uses checker positive/negative fixtures for every inventory ID, duplicate and dangling reference, validates blocked prerequisites, compares repeated offline output for determinism and verifies CI invokes it on every change.

### 7.3 Acceptance tests

<!-- OWNER: sp-pm (initial draft), sp-qa (enrichment).
     Map each FR to at least one acceptance test.
     "Existing tests affected" lists tests that must break or be updated
     because the FR changes existing behaviour. Leave blank for net-new behaviour.

     UI-visible FRs: every FR that produces, modifies, or controls a user-visible
     surface (component, screen, state, motion, layout, copy that appears on
     screen) MUST have at least one acceptance test row whose Then clause asserts
     compliance with ${docs-root}/canon/ui-design-bible.md — e.g. "Then the empty
     state renders the EmptyState component in its `idle` variant per canon
     §components.EmptyState". Use canon vocabulary (component names, state IDs,
     token IDs) rather than generic prose. sp-qa enforces this in its
     UI-compliance coverage step. If the canon file is absent, sp-qa surfaces
     the canon-absent notice instead and tests fall back to feature-intrinsic
     assertions. -->

<!-- CANON ABSENT — no ${docs-root}/canon/ui-design-bible.md found.
     Ask the project owner to establish the UI canon to enable compliance gating. -->

No new UI surface is introduced. FR-12–FR-15 exercise existing visible library/reader states through installed smoke; assertions below remain feature-intrinsic, and canon compliance is deferred under OQ-16 rather than inventing canon anchors.

**Contract interpretation for retained PM rows:** “status” in blocker prose means §5.1 `disposition`; “all steps” means every declared required step, subject to OQ-15. The FR-09 supplied-source success row is implemented by the verified local tar.gz contract in §5.1 (or its explicitly verified equivalent), not trust in a directory revision stamp. Counts in checker output use §5.1 aggregate fields, not a new per-family API. In M1 no gate closure is permitted even with purported release-tier evidence. Schema validity cannot certify runtime truth; provenance/log review is required. No test below authorizes actual platform execution in this container.

| FR | Given | When | Then | Existing tests affected |
|----|-------|------|------|------------------------|
| FR-01 | The repository at the M1 implementation commit | The evidence validator enumerates required IDs | All 18 parent families, Linux §14.3, `AC-01`–`AC-16` and `G1`–`G7` are present exactly once with a source reference, and the excluded DRM and optional-proposal families are recorded as out of scope | — |
| FR-01 | A register copy with the `DBX` family section deleted or with the DRM exclusion removed | The validator runs | It exits non-zero and names the missing family or exclusion | — |
| FR-02 | A register whose records have unique IDs and resolvable artifact references | The validator runs | It exits 0 and reports per-family, per-scenario and per-gate counts | — |
| FR-02 | A register copy containing a duplicate `AC-09` and a record pointing to a non-existent artifact path | The validator runs | It exits non-zero and names both the duplicate ID and the dangling reference | — |
| FR-03 | Every record in the register | Records are reviewed against the assessed commit | Each record carries an artifact, exact tested commit, tier, execution environment, runtime and provider (or `n/a`), product-wiring records name the reached application path, and no gate is marked closed without release-tier evidence | — |
| FR-03 | A record that labels a Linux Rust library test as `verified-release` evidence for `G1` | The validator runs | It rejects the tier claim and leaves `G1` open | — |
| FR-04 | The current Linux container with the three native lanes present | The lane disposition is assessed | Each unexecuted lane has a blocked record naming the missing tool(s), required host or licence prerequisite and affected evidence IDs | — |
| FR-04 | A blocked lane record with status `pass` or with no missing-tool field | The validator runs | It rejects the record and reports the lane as blocked, not passed | — |
| FR-05 | A fresh clone at the M1 implementation commit | `git ls-files package-lock.json src-tauri/Cargo.lock` runs | Both lockfiles are tracked and match the candidate resolutions observed at the assessed revision with no dependency upgrades | — |
| FR-05 | A branch where either lockfile is deleted, ignored or replaced by a manifest-only resolution | The lockfile tracking check runs | It exits non-zero and names the missing or untracked lockfile | — |
| FR-06 | The CI and container seed/bootstrap/smoke commands on a clean checkout | The locked build path executes | Frontend install uses `npm ci`, Cargo fetch/build/test use `--locked`, and every step completes successfully | `ci.yml` frontend and `linux-native` install steps; container bootstrap scripts |
| FR-06 | A workflow or script step that still uses `npm install` or unlocked Cargo resolution | The command-policy check runs | It exits non-zero and names the offending file and step | `ci.yml` install steps; container shellcheck and smoke scripts |
| FR-07 | A prepared Android or iOS build host | The mobile lane invokes Cargo | The child process consumes `src-tauri/Cargo.lock` through verified inheritance or an explicit locked argument, and the lane records which route was used | — |
| FR-07 | The mobile lane with explicit locking removed and inheritance unverified | The lane check runs | It fails instead of allowing a newer crate resolution | — |
| FR-08 | The container build context and image workflow definitions | `.dockerignore` and the workflow path filters are inspected | Both lockfiles are included in the build context and a lockfile-only change triggers the image workflow | Container workflow path-filter and image-build checks |
| FR-08 | A `.dockerignore` allowlist without the lockfiles, or a lock-only change that does not trigger the image workflow | The container input check runs | It fails, naming the absent lockfile or the missing path filter | Container workflow path-filter checks |
| FR-09 | A supplied Foliate source directory at revision `78914aef4466eb960965702401634c2cb348e9b1` | Package preparation runs with network access disabled | `vendor/foliate-js` contains the pinned revision, ZIP substitutions, fail-closed PDF stub and upstream license, with no network fetch | Postinstall path used by container bootstrap and CI |
| FR-09 | A supplied source at a different revision, a missing supplied source, or an invalid supplied source | Package preparation runs | It exits non-zero, performs no fallback fetch and does not replace a valid existing target | Postinstall path used by container bootstrap and CI |
| FR-10 | The Foliate preparation test suite on a clean checkout | The suite runs | Success, substitution and license assertions pass deterministically without network access | — |
| FR-10 | Mismatched-revision and invalid-source fixtures | The suite runs | The expected fail-closed outcomes are asserted, failures are bounded, and the suite exits 0 only when every case behaves as expected | — |
| FR-11 | The M1 documentation changes | `CONTAINER.md`, `README.md` and development docs are reviewed | They document `npm ci`, locked Cargo, the explicit Foliate source path, lane commands and known blockers | Container `shellcheck` and existing docs links |
| FR-11 | Documentation that claims a lane passed while the register records it blocked, or a modified `container/common` gitlink | The docs and submodule check runs | It fails and identifies the contradictory claim or submodule change | Container workflow submodule and script checks |
| FR-12 | A prepared Android host with JDK, SDK, emulator and `adb` | The Android lane runs | It builds a debug APK, installs and launches it on the emulator and completes the shared smoke procedure | — |
| FR-12 | The current container without JDK, Android SDK/NDK, emulator or `adb` | The Android lane runs | It exits non-zero, names each missing tool and writes no pass record | — |
| FR-13 | A macOS host with Xcode and an iOS simulator | The iOS lane runs | It builds, installs and launches the simulator app and completes the shared smoke procedure | — |
| FR-13 | A Linux host without `xcodebuild` | The iOS lane runs | It reports the lane unavailable and records a blocker instead of a pass | — |
| FR-14 | A prepared Linux host with `flatpak` and `flatpak-builder` and the named runtime and SDK | The Flatpak lane runs | It builds and installs the Fedora x86_64 application, launches it under the declared narrow permissions and completes the shared smoke procedure | — |
| FR-14 | A host missing the Flatpak toolchain, runtime or SDK, or a manifest requesting permissions beyond reading and document import | The Flatpak lane or manifest check runs | It exits non-zero with the exact missing prerequisite or over-broad permission and claims no installation | — |
| FR-15 | The shared smoke procedure and the repository's synthetic EPUB | The procedure runs against an installed lane | It imports, opens, navigates, terminates and reopens with the expected title, SHA-256 fingerprint and saved position read by host-side inspection of the disposable profile's app-owned SQLite | — |
| FR-15 | A run where the application writes only browser-preview storage and no app-owned SQLite row exists | The smoke procedure verifies persistence | It fails and records no native IPC evidence | — |
| FR-16 | An executed lane | Smoke completes | The register records `pass` with app ID `com.paolosantucci.minima`, exact commit, artifact identity, runtime including OS/API version, device class and architecture, and the smoke steps completed | — |
| FR-16 | A lane where launch succeeds but import, navigation or reopen fails | Smoke completes | The register records `fail` with the failed step and no pass | — |
| FR-17 | A lane whose smoke cannot execute on the current container | Smoke is attempted | The register records blocked with the missing tool, required host or licence prerequisite and affected evidence IDs, and `MC-03` remains unsatisfied | — |
| FR-17 | A blocked or skipped record counted as installed smoke, a native pass or a release-gate closure | The validator runs | It rejects the claim and keeps `MC-03` and the affected gate open | — |
| FR-18 | Each generated scaffold and the Flatpak manifest | Identifiers, commands and capabilities are compared with the landed application | All use `com.paolosantucci.minima`, the existing SQLite schema and typed IPC command set, with no new application or IPC feature | Existing Tauri identifier and capability configuration checks |
| FR-18 | A mobile scaffold exposing a desktop-only dialog capability or a newly added IPC command | The boundary check runs | It fails and identifies the leaked capability or new command | Existing Tauri identifier and capability configuration checks |
| FR-19 | Each generated scaffold and native lane | Its generation command, tool version, inputs and prerequisites are inspected | All required provenance is recorded and the lane can be re-run on another prepared host without undocumented steps | — |
| FR-19 | A lane missing its tool version, generation command or host prerequisite | The lane metadata check runs | It exits non-zero and names the missing provenance field | — |
| FR-02 | Malformed JSON or an artifact reference escaping the repository | The checker runs without Internet | It returns exit 2 for JSON parse failure or exit 1 for invalid reference, emits the §5.1 safe diagnostic shape and reads no outside artifact content | — |
| FR-03 | A purported passing release-tier record in the M1 register | A reviewer attempts to close any G1–G7 obligation | The checker rejects closure; every gate retains open state and empty closing references regardless of supporting evidence | — |
| FR-07 | Only the CLI 2.13.0/cargo-mobile2 0.23.0 source trace and cross-target locked fetch exist | Mobile lock evidence is classified | It is static/resolution support only; actual child propagation and negative drift proof remain unverified on both targets | — |
| FR-09 | A verified local pinned tar.gz and a previously valid vendor target | Offline preparation encounters inert traversal/link entries, corrupt content or forged revision stamp | It fails closed without fetch, outside writes or replacement of the prior target; checksum and archive-validation assertions are exercised at their owning boundaries | Postinstall preparation |
| FR-10 | Two concurrent preparers and controlled interruption before publication | Deterministic offline tests run | Contention is explicit, only one publisher can own the target, invocation-owned staging is cleaned and the old target survives failed publication | — |
| FR-12 | Android tools or generator are unavailable | Generation is requested | Generation and scaffold delivery are blocked with exact prerequisites; no handwritten placeholder or command-construction test is reported as generated scaffold | — |
| FR-13 | Prepared Apple Silicon host with recorded tools and selected simulator | The source-derived CLI recipe is actually run | Generated scaffold, simulator app, install/launch observations and child-lock proof are recorded separately; source inspection alone does not satisfy execution | — |
| FR-14 | Provisional Fedora x86_64 GNOME Platform/SDK 51 candidate | Runtime, extensions, WebKitGTK and sandbox are reviewed and exercised on a prepared host | Exact refs/OSTree commits are recorded, document import works with narrow grants and candidate status is retained pending owner confirmation; missing support never triggers automatic SDK substitution | — |
| FR-15 | Fresh disposable installed profile on each of Android, iOS and Flatpak | The operator imports via the existing picker, navigates to item two, saves, terminates and reopens | Existing library shows the expected title and reader restores observed location; read-only native SQLite inspection confirms fixture ID/bytes/state, with no mocked IPC or test inserts | — |
| FR-15 | Running app, inaccessible SQLite/WAL or stale profile | Host inspection cannot establish consistent saved state | The assertion is blocked or failed as observed, never inferred from table existence or browser storage, and no personal data is modified | — |
| FR-16 | Package, fixture, commit or runtime differs from its referenced smoke report | Evidence is incorporated | The mismatched pass claim is rejected and rerun requirements are explicit; historical observations are not relabelled | — |
| FR-17 | One of the three lanes is queued, lacks an operator or lacks a prepared host | M1 acceptance is reviewed | Pending/not-run/blocked remains non-pass, MC-03 stays open and G1–G7 remain open while independent M1 work proceeds | — |

---

## 8. Open Questions

<!-- All agents may append to this section. No agent removes another's entries.
     Mark resolved items with [RESOLVED] and the resolution, do not delete them. -->

- [ ] **OQ-01** — [ASSUMED] The evidence register is a versioned JSON document under `${docs-root}/` (exact path finalized by sp-architect) and its validator is a Node 22 script using the existing toolchain with no new runtime dependency. *Defensible default:* parent OQ-04 establishes a versioned document under `docs/`; the assessment requires standard JSON and the existing Node toolchain.
- [ ] **OQ-02** — [ASSUMED] The lockfiles currently present but untracked at the assessed revision are committed after a clean install without dependency upgrades; candidate npm/Tauri API/CLI and Rust Tauri package versions are 2.13.0. *Defensible default:* the assessment records these candidates and warns against build drift; M1 locks the baseline rather than refreshing it.
- [ ] **OQ-03** — [ASSUMED] No dedicated release workflow exists at baseline, so M1 enforces locks in the existing CI and container paths and documents the locked release build commands; a signed release workflow arrives with M6. *Defensible default:* parent `FR-23` requires release builds to use locks, but M1 owns no signing or distribution artifact.
- [ ] **OQ-04** — [ASSUMED] Android and iOS scaffolds are committed in the Tauri CLI's conventional generated project paths, while build outputs, keystores and SDK installations remain untracked. *Defensible default:* no mobile project is currently tracked, and the assessment requires committed reproducible lanes without distribution credentials.
- [ ] **OQ-05** — [ASSUMED] The supported iOS/Android OS versions, target API level and device matrix follow the installed Tauri 2 toolchain minimums and are recorded, not frozen, at M1; the owner approves the release matrix before signed builds. *Defensible default:* parent OQ-01 and §3.3 reserve this decision.
- [ ] **OQ-06** — [ASSUMED] The Flatpak candidate targets Fedora x86_64 with `org.gnome.Platform//51` and `org.gnome.Sdk//51`. Record exact installed revisions and validate WebKitGTK and extension availability on the prepared host; the owner confirms the final runtime baseline before M6. Fedora is the owner's proposed target (parent OQ-02), and the Tauri Flatpak guide provides a WebKitGTK build baseline on GNOME SDK 51.
- [ ] **OQ-07** — [ASSUMED] The smoke fixture is a small synthetic EPUB created for the repository, containing one title, at least two spine items and no DRM or copyrighted content. *Defensible default:* the assessment requires one synthetic EPUB and no fixture may depend on unowned or protected content.
- [ ] **OQ-08** — [ASSUMED] Lane execution requires a prepared host or an owner-provided runner; M1 adds lane scripts and dispatchable workflow definitions but does not install SDKs ad hoc, accept licences or use the current tool-less container as a substitute. *Defensible default:* parent `R-11` and the assessment forbid a paper exercise and require the exact blocker to be reported.
- [ ] **OQ-09** — [ASSUMED] The current Linux container remains without Android SDK/NDK/emulator/`adb`, Xcode and Flatpak tooling; M1 records these as blockers while the register, lockfile and lane-delivery increments proceed independently. *Defensible default:* the native assessment observed these absences directly.
- [ ] **OQ-10** — [ASSUMED] The UI canon is absent and this SP contains no UI-visible FRs; the existing reader design and `src/style.css` remain unchanged, and canon bootstrap is separate owner-directed work. *Defensible default:* the parent spec records the canon as absent and preserves the existing UI baseline.
- [ ] **OQ-11** — [ASSUMED] The product-vision canon is absent; alignment is judged against the approved parent specification §2 goals and non-goals. *Defensible default:* the parent specification is the approved product direction and its non-goals are binding for this milestone.
- [ ] **OQ-12** — [ASSUMED] The evidence register uses a fixed disposition vocabulary (`pass`, `fail`, `blocked`, `not-run`, `pending`) and a blocked or pending record is a complete record without pass evidence. *Defensible default:* the evidence assessment requires traceable blockers and distinct proof, not missing rows.
- [ ] **OQ-13** — [ASSUMED] The Flatpak manifest grants only the display, GPU, document-portal and minimal runtime permissions required to launch the reader and import a user-selected EPUB; network access is withheld until synchronization activation is separately approved. *Defensible default:* the native assessment requires narrow sandbox permissions, and no provider traffic is in M1 scope.
- [ ] **OQ-14** — [ASSUMED] M1 records all release gates `G1`–`G7` as open and does not claim any gate closure; signed physical-device and installed Flatpak upgrade acceptance remain M6 evidence. *Defensible default:* parent `MC-03` and §1.1 reserve those obligations.
- [x] **OQ-15** — [RESOLVED] §5.1 requires the eight declared `Native.steps` keys. The `reopen` step requires termination and a fresh process with the same app data.
- [ ] **OQ-16** — [CANON-DEFERRED] Revisit existing-reader/library compliance assertions for FR-12–FR-15 after owner-directed `/ui-canon-bootstrap`; no `docs/canon/ui-design-bible.md` exists in this run. Preserve feature-intrinsic smoke assertions and existing `src/style.css` baseline; no fabricated canon anchors or design changes.

**QA testability audit:** All 19 FRs have unit and acceptance coverage; all 18 Must FRs have happy and negative acceptance coverage. All 17 §6.1 edge cases are covered in §7.1/§7.2. There are no new HTTP/IPC endpoints; checker, preparer, three target adapters and shared manual-result contracts each have success and error integration coverage. All four NFR metrics have verification approaches. Existing 38 PM acceptance rows are retained and 12 enrichment rows added (50 total). No tests target Spec Impact. OQ-08/09 block actual native generation/runtime evidence in this container, OQ-06/13 require prepared-host dependency/permission validation of the provisional GNOME 51 target, OQ-05 reserves release-matrix approval, and §5.1 requires independent reconfirmation of the candidate Foliate digest before constant adoption. These do not turn blocked records into passes or prevent independent M1 work.

---

## 9. Glossary

**Conditional** — omit this section if `parent_spec` is set and its §9 covers every domain term used in this spec.

<!-- If a parent_spec exists, inherit its glossary (spec §9).
     Only add terms here that are new to THIS spec or that refine
     a parent definition for this specific context.
     Do not redefine terms from the parent — reference them. -->


| Term | Definition |
|------|------------|
| | |
