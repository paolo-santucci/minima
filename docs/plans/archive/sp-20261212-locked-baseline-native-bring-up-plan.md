> **⚠ ARCHIVED — NOT current truth.** This document captured state at planning time. Current behavior may have diverged. Consult the current codebase or active spec docs.

# [SP-PLAN] Locked baseline and native bring-up

```yaml
# metadata
project: minima
version: 1.0.0
context-priority: high
parent_plan: docs/plans/lp-20261212-implement-minima-specification-plan.md
parent_milestone: 1
```

**Date**: 2026-12-12
**Author**: sp-planner
**Status**: archived
**Archived-date**: 2026-12-12
**Spec ref**: `docs/specs/sp-20261212-locked-baseline-native-bring-up-spec.md`

---

## 1. Context

This SP implements LP milestone M1: commit the assessed dependency locks, enforce them in CI/container/release paths, replace the Foliate network fetch with a verified local-source preparation, add a machine-checkable evidence register, and deliver the shared native smoke procedure plus Android, iOS and Flatpak lane inputs. Initial evidence uses the consolidated assessment in `docs/specs/sp-20261212-locked-baseline-native-bring-up-assessment/consolidated-inputs.md`. The baseline at `60eca289b480d88ba0f8c3fdc6ca11f464786148` passes browser and Linux-library CI but no installed lane; the three installed targets are **blocked** here because this host has no JDK/Android SDK/NDK/`adb`/emulator, no Xcode, and no Flatpak/Flatpak Builder. It also has no Docker/Podman, so the container image and native lane workflows can be authored and statically tested but not executed locally. The actual Android/iOS/Flatpak generation and smoke tasks are therefore isolated in a final gated wave. `MC-03` stays open unless all three installed smoke results exist; `G1`–`G7` stay open; this plan completing does not complete M1.

**Verification tiers used by this plan**

| Tier | Meaning | Executable here |
|---|---|---|
| L0 | Node/shell/static policy tests on the checkout | Yes |
| L1 | Clean local Linux locked build (`npm ci` with supplied archive, Cargo `--locked`, Tauri `--no-bundle`) | Yes, if the Foliate archive is available |
| L2 | Container image build/smoke on a Docker/Podman runner | No — external CI proof |
| L3 | Installed Android/iOS/Flatpak smoke on prepared hosts with an operator | No — gated wave |

**⚠️ Spec gaps and execution limits** (flagged, not invented):
- **G1 Foliate digest** — §5.1 gives a *candidate* SHA-256 that must be reconfirmed before adoption. TASK-02 performs that reconfirmation and records provenance; if the pinned archive cannot be obtained, TASK-02 stops `blocked` and does not adopt the constant.
- **G2 Flatpak offline inputs** — §4.3 requires local verified Foliate/npm/Cargo sources but does not fix their mount layout. TASK-09 defines explicit env inputs and a README; the real sandbox build remains TASK-19 (gated).
- **G3 Native scaffold delivery** — FR-12/13 require committed generated Android/iOS projects. Without the target toolchains, TASK-07/08 deliver the lane scripts, tests and blocked evidence only. TASK-17/18 are the only path to committed scaffolds and installed smoke.
- **G4 Container proof** — no Docker/Podman locally. TASK-10 is static validation; the container workflow run is an external L2 result and must be recorded as pending until it actually runs.
- **[ASSUMED] UI canon** — `docs/canon/ui-design-bible.md` is absent at plan time; the TASK-17/18 canon bullet is advisory, revisit after `/ui-canon-bootstrap`. No design change is introduced.

Build mode: canonical short-plan build with `--auto`. Only Waves 1–6 are auto-dispatchable; Wave 7 (TASK-17/18/19) is gated and must be skipped by the automated build. Every task uses a deployed specialist (`infra-ops`, `typescript-engineer`, `android-app-expert`, `ios-app-expert`, `code-reviewer`); no `general-purpose` fallback is used. No UI surface, IPC command or data contract changes. The UI canon is absent and §6.3 is omitted by the spec, so there is no help-update wave and no UI-compliance bullet on these non-UI tasks (the generated mobile scaffolds carry the canon-absent fallback).

---

## 2. Dependency Graph

```mermaid
graph TD
    T01["TASK-01 Locks tracked"] --> T10["TASK-10 Container locks"]
    T02["TASK-02 Foliate local source"] --> T10
    T01 --> T11["TASK-11 CI enforcement"]
    T01 --> T14["TASK-14 Local verification"]
    T02 --> T14
    T02 --> T15["TASK-15 Docs"]
    T03["TASK-03 Evidence checker"] --> T04["TASK-04 Initial register"]
    T03 --> T11
    T03 --> T13["TASK-13 Blocked evidence"]
    T03 --> T14
    T03 --> T15
    T04 --> T11
    T04 --> T13
    T04 --> T14
    T04 --> T15
    T05["TASK-05 Smoke fixture/protocol"] --> T11
    T05 --> T12["TASK-12 Native smoke workflow"]
    T05 --> T14
    T05 --> T15
    T06["TASK-06 Native adapter lib"] --> T07["TASK-07 Android lane"]
    T06 --> T08["TASK-08 iOS lane"]
    T06 --> T09["TASK-09 Flatpak lane"]
    T06 --> T11
    T06 --> T12
    T06 --> T13
    T06 --> T14
    T07 --> T11
    T07 --> T12
    T07 --> T13
    T07 --> T14
    T07 --> T15
    T08 --> T11
    T08 --> T12
    T08 --> T13
    T08 --> T14
    T08 --> T15
    T09 --> T11
    T09 --> T12
    T09 --> T13
    T09 --> T14
    T09 --> T15
    T10 --> T14
    T10 --> T15
    T11 --> T14
    T11 --> T15
    T12 --> T14
    T12 --> T15
    T13 --> T14
    T13 --> T15
    T14 --> T16["TASK-16 Handoff review"]
    T15 --> T16
    T07 --> T17["TASK-17 Gated Android"]
    T13 --> T17
    T16 --> T17
    T08 --> T18["TASK-18 Gated iOS"]
    T13 --> T18
    T16 --> T18
    T09 --> T19["TASK-19 Gated Flatpak"]
    T13 --> T19
    T16 --> T19
```

TASK-17/18/19 are gated terminal nodes: they must not be dispatched by the automated build.

---

## 3. Execution Waves

### Wave 1 — Independent foundations

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-01 | Track candidate lockfiles and generated native project paths | ✓ | — |
| TASK-02 | Foliate verified local-source preparer and tests | ✓ | — |
| TASK-03 | Evidence checker, inventory and tests | ✓ | — |
| TASK-05 | Synthetic EPUB fixture and shared smoke protocol | ✓ | — |
| TASK-06 | Shared native adapter contract and provenance helper | ✓ | — |

### Wave 2 — Platform inputs and initial evidence

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-04 | Initial evidence register and README | ✓ | TASK-03 |
| TASK-07 | Android lane script and contract tests | ✓ | TASK-06 |
| TASK-08 | iOS lane script and contract tests | ✓ | TASK-06 |
| TASK-09 | Flatpak manifest and lane script | ✓ | TASK-06 |
| TASK-10 | Container lock inputs, bootstrap and image filters | ✓ | TASK-01, TASK-02 |

### Wave 3 — CI, dispatch and blocked evidence

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-11 | CI locked commands and evidence validation | ✓ | TASK-01, TASK-03, TASK-04, TASK-05, TASK-06, TASK-07, TASK-08, TASK-09 |
| TASK-12 | Dispatchable native-smoke workflow | ✓ | TASK-05, TASK-06, TASK-07, TASK-08, TASK-09 |
| TASK-13 | Blocked-lane preflight evidence and register update | ✓ | TASK-03, TASK-04, TASK-06, TASK-07, TASK-08, TASK-09 |

### Wave 4 — Local verification sweep

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-14 | Run L0/L1 checks and record exact results | — | TASK-01–TASK-13 |

### Wave 5 — Documentation

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-15 | Sync README, CONTAINER and development docs | — | TASK-02–TASK-05, TASK-07–TASK-14 |

### Wave 6 — Handoff

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-16 | Boundary review and truthful M1 handoff report | — | TASK-14, TASK-15 |

### Wave 7 — Gated native execution (do not dispatch without prepared hosts)

| Task | Description | Parallel | Depends on |
|------|-------------|----------|------------|
| TASK-17 | Android emulator generation, build, install, launch and manual smoke | ✓* | TASK-07, TASK-13, TASK-16 |
| TASK-18 | iOS simulator generation, build, install, launch and manual smoke | ✓* | TASK-08, TASK-13, TASK-16 |
| TASK-19 | Flatpak build, install, launch and manual smoke | ✓* | TASK-09, TASK-13, TASK-16 |

\* Parallel across separate prepared hosts; not executable on the current host. Leaving these unchecked is the expected outcome until an operator supplies the runner, licence and manual smoke.

---

## 4. Tasks

### TASK-01 — Track the candidate lockfiles and native scaffold paths

**Wave**: 1
**Status**: [x]
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-05, FR-12, FR-13, NFR-01
**Files in scope**: `package-lock.json`, `src-tauri/Cargo.lock`, `.gitignore`
**Agent**: infra-ops
**Tech context**: Git staging, dependency-lock provenance and generated-project tracking; no resolution changes

**Description**:
Stage the existing `package-lock.json` and `src-tauri/Cargo.lock` exactly as observed at the assessed revision. Do not run `npm update`, `cargo update` or edit manifests. Also replace the wholesale `src-tauri/gen/` ignore with rules that keep generated schemas/build output ignored but allow reviewed `src-tauri/gen/android/` and `src-tauri/gen/apple/` sources to be tracked later. Record both SHA-256 values so later tasks can prove the locks stayed byte-identical.

**Test to write first** (TDD):
```
Before staging: `git ls-files --error-unmatch package-lock.json src-tauri/Cargo.lock` fails.
After staging: it exits 0; `git check-ignore` exits 1 for both.
`git check-ignore src-tauri/gen/android/app/build.gradle.kts` and
`src-tauri/gen/apple/minima.xcodeproj/project.pbxproj` exit 1 (trackable),
while `git check-ignore src-tauri/gen/schemas/desktop-schema.json` exits 0 (still ignored).
Record `sha256sum`; run `npm ci --ignore-scripts --no-audit --no-fund` in an isolated manifest-and-lock copy (other tasks use this checkout's `node_modules`) and
`cargo fetch --manifest-path src-tauri/Cargo.toml --locked`; both exit 0 and
the two lock digests are unchanged. `git diff --exit-code` on the locks is empty.
```

**Acceptance criteria**:
- [ ] Test written and failing before staging
- [ ] Both lockfiles are tracked and not ignored
- [ ] Generated Android/iOS sources are trackable; schemas/build output remain ignored
- [ ] Candidate resolutions unchanged; recorded digests match after the checks
- [ ] `npm ci --ignore-scripts` and `cargo fetch --locked` pass without rewriting either lock
- [ ] No manifest or unrelated file touched

---

### TASK-02 — Verified local-source Foliate preparation

**Wave**: 1
**Status**: [x]
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-09, FR-10, NFR-01
**Files in scope**: `scripts/prepare-foliate.mjs`, `scripts/prepare-foliate.test.mjs`, `docs/evidence/reports/foliate-source.md`
**Agent**: typescript-engineer
**Tech context**: Node ESM CLI, SHA-256, tar archive inspection, atomic staging/replacement

**Description**:
Replace the `git fetch` implementation with `MINIMA_FOLIATE_SOURCE=/absolute/archive.tar.gz` input. Reconfirm the candidate digest `4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38` against the pinned revision `78914aef4466eb960965702401634c2cb348e9b1` and record the observed digest/provenance. Require one top-level `foliate-js-<revision>/` directory, hash before extraction, reject traversal/absolute/link entries, extract into unique staging, require entry points and `LICENSE`, preserve the ZIP/fflate substitutions and fail-closed PDF stub, then publish by atomic rename while preserving the previous target on any failure. Use an exclusive lock in `vendor/` with paired release. Remove every network fallback and every trust in `.minima-revision` alone. Export testable functions; the CLI and postinstall use the pinned constants. If the archive cannot be obtained or the digest differs, stop `blocked` and do not adopt a new constant.

**Test to write first** (TDD):
```
Create fixture tar.gz files in a temp dir with `tar`.
1. Valid archive at a test revision/digest -> target has epub.js, LICENSE,
   .minima-revision, vendor/zip.js, vendor/fflate.js, fail-closed pdf.js.
2. Missing `MINIMA_FOLIATE_SOURCE` -> nonzero MISSING_SOURCE; prior target bytes unchanged.
3. Wrong digest, wrong root revision, corrupt gzip -> categorized nonzero; prior target preserved.
4. Entries `../evil`, `/abs`, symlink/hardlink -> rejected before any write outside staging.
5. Missing LICENSE/engine entry -> rejected; no publication.
6. Lock already held -> second invocation fails LOCKED; paired cleanup on first failure.
7. Static assert: script contains no `git`, `https://`, `curl` or other network fallback.
Run each case twice with network disabled; identical outcomes, bounded runtime.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation
- [ ] Pinned revision/digest reconfirmed and recorded in `docs/evidence/reports/foliate-source.md`
- [ ] No network code on the success or failure path
- [ ] Missing/invalid source never reuses a prior target or `.minima-revision` stamp
- [ ] Unsafe archives and interrupted staging publish nothing; prior target preserved byte-for-byte
- [ ] Deterministic tests pass with network denied; no unrelated file touched

---

### TASK-03 — Evidence checker and explicit inventory

**Wave**: 1
**Status**: [x]
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-01, FR-02, FR-03, NFR-04
**Files in scope**: `scripts/check-evidence.mjs`, `scripts/check-evidence.test.mjs`
**Agent**: typescript-engineer
**Tech context**: Node ESM CLI, JSON schema/policy validation, exit codes, fail-closed diagnostics

**Description**:
Implement `node scripts/check-evidence.mjs [register-path]` for the version-1 `Register` contract in spec §5.1. The checker owns an explicit inventory independent of register contents: 18 families (`PRD`, `UX`, `PLAT`, `LIB`, `READ`, `TIME`, `ANN`, `OBS`, `SYN`, `DBX`, `DAV`, `DAT`, `ARC`, `IOS`, `AND`, `SEC`, `NFR`, `ERR`), `LINUX-14.3`, `AC-01`–`AC-16`, `G1`–`G7` and exclusions `DRM`, `UX-016`, `LIB-007`, `ANN-006`, `OBS-009`, `DAT-005`, `TIME-004`, `SYN-028`. Validate required fields, enums, 40-hex commits, SHA-256 values, references, blocked/pass combinations and M1 tier/gate policy. Exit 0 only on valid content; 1 on invalid content; 2 on invocation/read/JSON failure. Never fetch, dump file contents or expose sensitive absolute paths.

**Test to write first** (TDD):
```
Use `node:test` with temp registers.
1. Complete valid register -> exit 0, JSON counts 18/1/16/7/8 plus evidence count.
2. Remove each required ID in turn -> exit 1, MISSING_OBLIGATION with that ID.
3. Duplicate obligation/evidence ID, dangling supporting/closing reference, missing artifact,
   invalid enum (including `skipped`), short commit, invalid SHA-256 -> exit 1 with field/ID errors.
4. Blocked evidence without `blocker` or with all native steps pass -> exit 1.
5. Browser/library evidence closing a gate, or any M1 gate closure -> exit 1.
6. Pass installed evidence without package/product-wiring/reachedPath/native -> exit 1.
7. Explicit unknown-runtime reason accepted; invented or missing runtime rejected.
8. Bad argument, missing file, malformed JSON -> exit 2; no success JSON or stack trace.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation
- [ ] Exit codes and stdout shape match spec §5.1 exactly
- [ ] Inventory counts are fixed by code, not by register-provided counts
- [ ] M1 gates can never be closed; blocked/pending never validate as pass
- [ ] Diagnostics name fields/IDs without file contents or sensitive paths
- [ ] Deterministic offline behavior; no network dependency

---

### TASK-04 — Initial evidence register and attribution README

**Wave**: 2
**Status**: [x]
**Parallel**: yes
**Depends on**: TASK-03
**Spec refs**: FR-01, FR-03, FR-04, FR-17, NFR-04
**Files in scope**: `docs/evidence/register.json`, `docs/evidence/README.md`
**Agent**: typescript-engineer
**Tech context**: Evidence traceability, commit-bound records, acceptance/gate inventory

**Description**:
Create the version-1 register with every required obligation exactly once and initial evidence that distinguishes: baseline CI 48957737097 at `60eca289b480d88ba0f8c3fdc6ca11f464786148`; source-reached wiring; the bounded local Linux startup; and blocked Android, iOS and Flatpak lanes. Each record carries artifact, exact tested commit, tier, environment, runtime (or explicit unknown reason), provider `n/a`, disposition and reached path where required. Obligation sources point to the approved parent/MIN-SPEC-001, not historical `DEVELOPMENT.md` status assertions. All `G1`–`G7` remain `open` with empty `closing`; exclusions are `out-of-scope`/`excluded` with no closing evidence. The README explains stable ID conventions, how to add a reviewed artifact and why a blocked record is complete.

**Test to write first** (TDD):
```
Run `node scripts/check-evidence.mjs docs/evidence/register.json` -> exit 0.
Assert counts 18 families / 1 Linux / 16 acceptance / 7 gates / 8 exclusions.
Inject in a temp copy: a missing family, a closed gate and a blocked lane with no missing tool
-> each exits 1. Assert the three native records are `blocked`, name their missing tools and
affected IDs, and that no browser/library/local-startup record closes a gate.
```

**Acceptance criteria**:
- [ ] Test written and failing before the register is accepted
- [ ] Every required ID present once; exclusions explicit and non-closing
- [ ] Baseline, source-reached, local-startup and blocked-lane records are distinct and commit-bound
- [ ] `G1`–`G7` open with `closing: []`; `MC-03` explicitly unsatisfied
- [ ] Checker passes on the committed register; README matches the actual schema

---

### TASK-05 — Synthetic EPUB fixture and shared smoke protocol

**Wave**: 1
**Status**: [x]
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-15, FR-16, NFR-02
**Files in scope**: `scripts/generate-native-smoke-fixture.mjs`, `scripts/generate-native-smoke-fixture.test.mjs`, `tests/fixtures/native-smoke/minima-smoke.epub`, `tests/fixtures/native-smoke/README.md`, `docs/native-smoke.md`
**Agent**: typescript-engineer
**Tech context**: Deterministic ZIP/EPUB generation, SHA-256, operator protocol and SQLite inspection

**Description**:
Generate one small synthetic EPUB with fixed bytes: `mimetype` first and stored, `META-INF/container.xml`, an OPF with title `Minima Native Smoke`, and at least two spine items. Commit the fixture and its digest. Write one runner-neutral manual protocol used by all three lanes: fresh disposable profile, import via the existing picker, open, navigate into item two, wait for durable save, record location, terminate, reopen, then inspect app-owned `minima.sqlite3` read-only (book ID/bytes hash/title, reading-state payload) using Android `run-as`, the simulator data container or the isolated Flatpak data directory. Define pass/fail/blocked/not-run/pending, forbid mocked IPC/test inserts/browser fallback, and state that a local startup or table creation is not smoke.

**Test to write first** (TDD):
```
Run the generator twice -> identical SHA-256; committed fixture matches the constant.
Parse the ZIP with fflate: `mimetype` is first and stored as `application/epub+zip`,
container.xml points to the OPF, title is `Minima Native Smoke`, spine has >= 2 itemrefs,
no remote URL/DRM, and the declared SHA-256 matches the file.
Doc assertions: import/open/navigate/terminate/reopen, per-platform read-only SQLite commands,
app ID com.paolosantucci.minima, disposition vocabulary, MC-03 rule, no browser fallback.
```

**Acceptance criteria**:
- [ ] Test written and failing before the fixture/protocol exist
- [ ] Fixture bytes and SHA-256 are reproducible and committed
- [ ] One protocol covers all three lanes with no platform-specific business logic
- [ ] SQLite assertions cover absence before import, title/digest/state after reopen
- [ ] Cancellation/unavailable picker is non-success; no personal profile is modified

---

### TASK-06 — Shared native adapter contract and provenance helper

**Wave**: 1
**Status**: [x]
**Parallel**: yes
**Depends on**: —
**Spec refs**: FR-16, FR-19, NFR-02, NFR-03
**Files in scope**: `scripts/native/lib.sh`, `scripts/native/lib.test.mjs`
**Agent**: infra-ops
**Tech context**: Bash adapter contract, exit codes 0/1/2, sanitized provenance JSON

**Description**:
Provide the small shared shell contract sourced by the three adapters: action/output-directory parsing, explicit tool accumulation, blocked-vs-execution-failure exit codes, atomic `provenance.json` emission matching spec §5.1, sanitized log naming, and explicit profile/device selection. Keep the helper visible and thin: it must not choose tools, hide failures, acquire privileges or delete personal data. Adapters own their platform commands.

**Test to write first** (TDD):
```
Source lib.sh in bash with a temp output dir.
1. Valid action -> native_preflight_init succeeds and creates the dir.
2. Missing tools -> native_require accumulates exact names; finish writes
   result.disposition=blocked, missingTools and prerequisite; process exits 2.
3. Invalid action/missing outdir -> exit 2, no provenance pass claim.
4. Emitted JSON has schemaVersion/target/commit/generation/hostPrerequisites/
   runtime/tools/runnerImage/commands/lockProof/result fields; unknown values are explicit.
5. Static assert: no sudo, no permission grants, no rm of a personal profile, no pass
   for an action that was not executed.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation
- [ ] Exit 0/1/2 semantics match spec §5.1 in every adapter test
- [ ] Provenance is written atomically; partial/failed actions never claim pass
- [ ] No privilege escalation, blanket permission, credential or personal-data deletion
- [ ] Helper stays target-neutral; platform commands remain in each adapter

---

### TASK-07 — Android lane script and contract tests

**Wave**: 2
**Status**: [x]
**Parallel**: yes
**Depends on**: TASK-06
**Spec refs**: FR-07, FR-12, FR-18, FR-19, NFR-03
**Files in scope**: `scripts/native/android.sh`, `scripts/native/android.test.mjs`
**Agent**: android-app-expert
**Tech context**: Tauri 2 Android CLI, Gradle/ADB emulator lane, locked child Cargo, provenance

**Description**:
Implement `scripts/native/android.sh <preflight|generate|build|install|launch> <output-directory>`. Preflight is read-only and lists every missing prerequisite (`java`, Android SDK/NDK, `sdkmanager`, `emulator`, `adb`, accepted licences, local Tauri CLI, both lockfiles). Generate/build use the locked local CLI and pass the trailing Cargo argument (`-- --locked`); install/launch use the explicit emulator serial and app ID `com.paolosantucci.minima`. The lane must not create placeholder scaffolds, a dev-server URL, new IPC/SQL commands, desktop-only capabilities, or accept licences. Record the source trace for Tauri CLI 2.13.0 → cargo-mobile2 0.23.0, but leave `lockProof: null` until a real target log and negative-drift proof exist. Actual generation/smoke is TASK-17.

**Test to write first** (TDD):
```
Fake `java`, `adb`, `emulator`, `sdkmanager` and local Tauri CLI in a temp PATH that log argv.
1. preflight -> exit 0; provenance lists exact tools, app ID and selected serial.
2. generate/build -> logs contain `android init` and `android build --debug -- --locked`.
3. install/launch -> `adb -s <serial> install -r <apk>` and `am start -n
   com.paolosantucci.minima/.MainActivity`; no dev URL.
4. Empty PATH -> exit 2, names every missing tool, executes no generate/build action.
5. Missing explicit profile/serial, or licence not accepted -> exit 2 blocked.
6. Static: no placeholder scaffold, no new IPC, no desktop capability, no permission widening.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation
- [ ] Blocked preflight exits 2 with all exact missing tools and no dependent action
- [ ] Locked local CLI and trailing Cargo argument are asserted; no claim of child-process proof
- [ ] App ID, SQLite/IPC boundary and platform guards unchanged
- [ ] No scaffold is committed by this task; TASK-17 owns real generation and smoke
- [ ] `lockProof` stays null until actual target-log and negative-drift evidence exists

---

### TASK-08 — iOS lane script and contract tests

**Wave**: 2
**Status**: [x]
**Parallel**: yes
**Depends on**: TASK-06
**Spec refs**: FR-07, FR-13, FR-18, FR-19, NFR-03
**Files in scope**: `scripts/native/ios.sh`, `scripts/native/ios.test.mjs`
**Agent**: ios-app-expert
**Tech context**: Tauri 2 iOS CLI, XcodeGen/CocoaPods, `simctl`, locked child Cargo, provenance

**Description**:
Implement `scripts/native/ios.sh <preflight|generate|build|install|launch> <output-directory>`. Preflight reports absent macOS/Xcode/Xcode licence/first-launch status/XcodeGen/CocoaPods/simulator runtime and the selected booted UDID. Generate/build use the locked local CLI recipe: `ios init --ci --skip-targets-install` and `ios build --debug --target aarch64-sim --no-sign --ci -- --locked`; install/launch use `xcrun simctl install <UDID> <app>` and `xcrun simctl launch <UDID> com.paolosantucci.minima`. No direct-Xcode bypass, placeholder project, dev URL, new IPC or permission expansion. Record the same Tauri CLI 2.13.0 → cargo-mobile2 0.23.0 source trace as TASK-07, but leave `lockProof: null` until an actual simulator run proves child Cargo locking. Actual generation/smoke is TASK-18.

**Test to write first** (TDD):
```
Fake `xcodebuild`, `xcrun`, `xcodegen`, `pod` and local Tauri CLI in a temp PATH that log argv.
1. On a fake macOS environment, preflight -> exit 0 with selected UDID.
2. generate/build logs contain the two exact CLI commands and `-- --locked`.
3. install/launch logs contain `simctl install`/`simctl launch` and the app ID.
4. On Linux/empty PATH -> exit 2, names xcodebuild/licence/runtime/tools, no generation claim.
5. Missing UDID/profile -> exit 2; no direct Xcode build path.
6. Static: no placeholder scaffold, new IPC, dev URL or desktop capability.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation
- [ ] Blocked preflight exits 2 with exact host/tool prerequisites
- [ ] Source-traced commands match the spec recipe; no unverified lock claim
- [ ] App ID and IPC/SQLite boundary unchanged
- [ ] No scaffold is committed by this task; TASK-18 owns real generation and smoke

---

### TASK-09 — Flatpak manifest and lane script

**Wave**: 2
**Status**: [x]
**Parallel**: yes
**Depends on**: TASK-06
**Spec refs**: FR-14, FR-18, FR-19, NFR-03
**Files in scope**: `packaging/flatpak/com.paolosantucci.minima.yml`, `packaging/flatpak/README.md`, `scripts/native/flatpak.sh`, `scripts/native/flatpak.test.mjs`
**Agent**: infra-ops
**Tech context**: Fedora x86_64 Flatpak, GNOME Platform/SDK 51, GNOME SDK extensions, document portal

**Description**:
Add one provisional manifest for `com.paolosantucci.minima` targeting Fedora x86_64, `org.gnome.Platform//51` and `org.gnome.Sdk//51`, pinned WebKitGTK/Rust/Node extensions and revisions, offline npm/Cargo/Foliate inputs supplied by explicit environment paths, and only display/GPU/document-portal permissions required to launch and import (no network, no broad host filesystem, no blanket session bus). Implement `scripts/native/flatpak.sh <preflight|generate|build|install|launch> <output-directory>`; `generate` validates the tracked manifest, and build/install/launch stop on the first failure. Missing `flatpak`, `flatpak-builder`, runtime, SDK or extensions is exit 2 with exact prerequisites; never widen permissions to fix a portal failure or silently select “latest”. The real sandbox build is TASK-19.

**Test to write first** (TDD):
```
Static parse of the manifest: app ID, runtime/SDK refs and command; no `--share=network`,
`--filesystem=home`/host, `--socket=session-bus`; display/GPU/document-portal grants present;
extensions and offline source inputs explicit, not “latest”.
Fake flatpak/flatpak-builder logging argv: preflight succeeds with all tools, missing
tool/runtime gives exit 2 and no install; build/install/launch use the manifest and app ID.
README documents MINIMA_FOLIATE_SOURCE, npm/Cargo cache paths and prepared-host prerequisites.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation
- [ ] Manifest is provisional GNOME 51 with exact refs/extensions and offline inputs
- [ ] Permissions are only those needed for display/GPU/import; no permission widening
- [ ] Missing tooling/runtime/extension exits 2 with exact blockers
- [ ] No actual build or sandbox smoke is claimed locally; TASK-19 owns that result

---

### TASK-10 — Container lock inputs, bootstrap and image filters

**Wave**: 2
**Status**: [x]
**Parallel**: yes
**Depends on**: TASK-01, TASK-02
**Spec refs**: FR-06, FR-08, FR-11, NFR-01
**Files in scope**: `.dockerignore`, `container/Containerfile`, `container/bootstrap.sh`, `container/smoke-test.sh`, `.github/workflows/container.yml`, `scripts/container-policy.test.mjs`
**Agent**: infra-ops
**Tech context**: Docker build context, project-owned container scripts, GitHub Actions path filters; never edit `container/common/`

**Description**:
Put both tracked lockfiles in the image build context, seed npm with `npm ci --ignore-scripts` against `package-lock.json`, seed Cargo with `--locked`, make bootstrap require an explicit verified `MINIMA_FOLIATE_SOURCE` and run `npm ci`, make smoke run `cargo test --locked`, and add both lockfiles to the container workflow path filters (including lock-only changes). Update the bootstrap/smoke messages and the workflow’s Foliate provisioning/mount so the explicit source reaches the container. Do not modify `container/common/`, add package installs or claim an image build locally.

**Test to write first** (TDD):
```
scripts/container-policy.test.mjs reads the files and asserts:
- .dockerignore contains !package-lock.json and !src-tauri/Cargo.lock.
- Containerfile copies both locks, uses `npm ci --ignore-scripts` and cargo seed `--locked`.
- bootstrap.sh uses `npm ci` and fails with MISSING_FOLIATE_SOURCE when unset.
- smoke-test.sh uses `cargo test ... --locked`.
- container.yml paths include both locks; bootstrap receives MINIMA_FOLIATE_SOURCE.
Before edits: assertions fail on npm install/missing locks. After: `bash -n` and shellcheck pass.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation
- [ ] Both lockfiles enter the context and drive npm/Cargo seed resolution
- [ ] Bootstrap and smoke use locked commands; missing Foliate source fails closed
- [ ] Lock-only path filters cover both files
- [ ] `container/common` gitlink unchanged; no image build claimed without a runner
- [ ] `bash -n` and `shellcheck container/*.sh` pass

---

### TASK-11 — CI locked commands and evidence validation

**Wave**: 3
**Status**: [x]
**Parallel**: yes
**Depends on**: TASK-01, TASK-03, TASK-04, TASK-05, TASK-06, TASK-07, TASK-08, TASK-09
**Spec refs**: FR-06, FR-11, NFR-01, NFR-04
**Files in scope**: `.github/workflows/ci.yml`, `package.json`, `scripts/ci-policy.test.mjs`
**Agent**: infra-ops
**Tech context**: GitHub Actions, npm/Cargo lock enforcement, Foliate provisioning, policy tests

**Description**:
Replace `npm install` with a named Foliate provisioning step (download the pinned archive, set `MINIMA_FOLIATE_SOURCE`) followed by `npm ci` in both jobs. Use `cargo fetch --locked` and `cargo test --locked`; run `npm run check:evidence` (which invokes `node scripts/check-evidence.mjs`) and `npm run test:tooling`. Add only the minimal package scripts `check:evidence` and `test:tooling` (the latter includes `scripts/*.test.mjs` and `scripts/native/*.test.mjs`). Keep the existing browser/E2E checks blocking and separate. Do not add native jobs here.

**Test to write first** (TDD):
```
scripts/ci-policy.test.mjs reads ci.yml and package.json and asserts:
- no `npm install`; both jobs use `npm ci` with MINIMA_FOLIATE_SOURCE set by a provisioning step;
- no unlocked Cargo fetch/test; `--locked` present;
- `npm run check:evidence` and `npm run test:tooling` are steps, and the tooling script includes the native adapter tests;
- package.json has exactly the `check:evidence` and `test:tooling` scripts;
- no native/self-hosted job or signing/provider secret is introduced.
Before edits: assertions fail.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation
- [ ] Clean-checkout CI resolves Node/Cargo only from the tracked locks
- [ ] CI provisions Foliate explicitly and never falls back to a network preparer
- [ ] Evidence validation runs on ordinary changes (and lock-only changes via the container workflow)
- [ ] Existing browser/Linux-library checks remain blocking; no native lane is claimed
- [ ] `npm run test:tooling` and `npm run check:evidence` pass locally

---

### TASK-12 — Dispatchable native-smoke workflow

**Wave**: 3
**Status**: [x]
**Parallel**: yes
**Depends on**: TASK-05, TASK-06, TASK-07, TASK-08, TASK-09
**Spec refs**: FR-04, FR-16, FR-17, FR-19, NFR-04
**Files in scope**: `.github/workflows/native-smoke.yml`, `scripts/native-workflow.test.mjs`
**Agent**: infra-ops
**Tech context**: GitHub Actions manual dispatch, prepared self-hosted runners, artifact provenance

**Description**:
Add one manually dispatched workflow with a required target (`android|ios|flatpak`) and exact commit input. Jobs target owner-prepared runner labels, use isolated outputs/profiles, call the corresponding lane actions, upload provenance/logs even on failure, and never require signing/provider secrets or run on pull requests. A missing runner remains pending/blocked; build/install/launch can be automated, but the manual smoke stays `not-run` until an operator executes `docs/native-smoke.md`. Existing browser/Linux-library checks stay separate and blocking.

**Test to write first** (TDD):
```
scripts/native-workflow.test.mjs reads the YAML and asserts:
- only workflow_dispatch (no push/pull_request), required target and commit inputs;
- three target jobs on explicit self-hosted labels, selected by target;
- calls scripts/native/<target>.sh for the requested actions;
- upload-artifact uses `if: always()` and includes provenance;
- no `secrets.` reference, no signing/provider credential, no PR exposure;
- manual smoke is not synthesized and a missing runner cannot produce a pass.
```

**Acceptance criteria**:
- [ ] Test written and failing before implementation
- [ ] Dispatch selects exactly one target and isolatable outputs
- [ ] Provenance uploads on failure; queued/absent runner is pending/blocked, not pass
- [ ] No untrusted PR path, signing secret or provider secret
- [ ] Manual smoke remains not-run until an operator records it
- [ ] Original CI checks remain separate and blocking

---

### TASK-13 — Blocked-lane preflight evidence and register update

**Wave**: 3
**Status**: [x]
**Parallel**: yes
**Depends on**: TASK-03, TASK-04, TASK-06, TASK-07, TASK-08, TASK-09
**Spec refs**: FR-04, FR-16, FR-17, NFR-04
**Files in scope**: `docs/evidence/native/android-preflight.json`, `docs/evidence/native/ios-preflight.json`, `docs/evidence/native/flatpak-preflight.json`, `docs/evidence/register.json`
**Agent**: infra-ops
**Tech context**: Local preflight execution, provenance capture, serialized register edit

**Description**:
Run each lane `preflight` on this host with explicit output directories. Expected result: exit 2 with exact missing tools (no JDK/SDK/NDK/emulator/adb; no Xcode; no Flatpak/Flatpak Builder), sanitized provenance JSON and no pass claim. Save the three reports and add one blocked evidence record per target to the register, bound to the actual current HEAD, with `affectedIds` naming the open obligations. Leave `MC-03` and `G1`–`G7` open. Do not install tools, accept licences, widen permissions or fabricate a result.

**Test to write first** (TDD):
```
Capture the three preflight runs: each exits 2, writes provenance.json with
result.disposition=blocked, non-empty missingTools/prerequisite/affectedIds, and
no native step marked pass. JSON has the spec §5.1 fields and sanitized paths.
Then `node scripts/check-evidence.mjs docs/evidence/register.json` exits 0 with three
new blocked records, MC-03 still incomplete and every gate open.
```

**Acceptance criteria**:
- [ ] Test/observations captured before the register edit
- [ ] Three blocked records are commit-bound and name exact missing tools and affected IDs
- [ ] No pass, pending or skipped record is presented as installed smoke
- [ ] `MC-03` and all gates remain open; no permission/tool installation occurred
- [ ] Register still passes the checker and preserves earlier observations

---

### TASK-14 — Local verification sweep and evidence report

**Wave**: 4
**Status**: [x]
**Parallel**: no
**Depends on**: TASK-01–TASK-13
**Spec refs**: FR-06, FR-10, NFR-01, NFR-04
**Files in scope**: `docs/evidence/reports/m1-local-verification.md`
**Agent**: test-writer-fixer
**Tech context**: Verification tiers, exact command/version capture, no false pass

**Description**:
Run the feasible L0/L1 checks and record exact commands, versions, outcomes and limits. Do not run the container image, native lanes or any live provider. Report a failing or unavailable check as such; do not repair code in this task. Cover lock digests, `npm ci --ignore-scripts`, `cargo fetch --locked`, `cargo test --lib --locked`, `npm run check`, `npm test`, `npm run build`, `node --test scripts/*.test.mjs`, `node scripts/check-evidence.mjs`, `bash -n`/`shellcheck` on native scripts, and the documented Tauri `--no-bundle -- --locked` command when prerequisites exist. Record Node/Rust/image/lane-tool identities where observed.

**Test to write first** (TDD):
```
Create the report skeleton with one row per command and expected result before running.
Each row records command, observed output/exit, version/identity, and pass/fail/unavailable.
The task is complete only when every row is filled; unavailable is not pass.
```

**Acceptance criteria**:
- [ ] Report skeleton created before execution
- [ ] Every L0/L1 check has an observed result, not an inferred one
- [ ] Lock digests unchanged; all feasible locked commands pass
- [ ] Container/native/real-Foliate limitations are recorded as unavailable or blocked
- [ ] No code fix is made here; no gate, `MC-02` or `MC-03` is claimed closed without evidence

---

### TASK-15 — Sync README, CONTAINER and development documentation

**Wave**: 5
**Status**: [x]
**Parallel**: no
**Depends on**: TASK-02–TASK-05, TASK-07–TASK-14
**Spec refs**: FR-11, NFR-01, NFR-03
**Files in scope**: `README.md`, `CONTAINER.md`, `docs/development.md`, `docs/evidence/README.md`, `scripts/docs-policy.test.mjs`
**Agent**: infra-ops
**Tech context**: Developer setup documentation, container/CI commands, native lane blockers

**Description**:
Update the three required setup documents so they match the implemented behavior: `npm ci` with explicit `MINIMA_FOLIATE_SOURCE`, tracked lockfiles (remove the “not committed yet” claim), Cargo `--locked`, release build commands `npm run tauri -- build [--debug] --no-bundle -- --locked`, lane commands (`scripts/native/<target>.sh` actions), `docs/native-smoke.md`, the evidence register/checker and the exact local blockers (no JDK/Android SDK/adb/emulator, Xcode, Flatpak/Flatpak Builder, Docker/Podman). Update the evidence README to point blocked rows to TASK-13's raw preflight artifact references and distinguish independent tool probes from adapter output. Do not claim a lane passed or modify `container/common`.

**Test to write first** (TDD):
```
scripts/docs-policy.test.mjs asserts all three docs contain the locked setup path,
MINIMA_FOLIATE_SOURCE, release --locked commands, lane actions and blocker language;
no obsolete `npm install` or “locks not committed” claim remains; every linked path exists;
no lane-pass claim contradicts the register; the common gitlink is unchanged.
Before edits: at least one assertion fails.
```

**Acceptance criteria**:
- [ ] Test written and failing before documentation edits
- [ ] All three documents describe the same locked setup and release commands
- [ ] Foliate source preparation and native lane/blocker instructions are present
- [ ] No obsolete unlocked command or false pass claim remains
- [ ] `container/common` untouched; links resolve

---

### TASK-16 — Boundary review and truthful M1 handoff

**Wave**: 6
**Status**: [x]
**Parallel**: no
**Depends on**: TASK-14, TASK-15
**Spec refs**: FR-03, FR-04, FR-18, NFR-02, NFR-03, NFR-04
**Files in scope**: `docs/evidence/reports/m1-handoff.md`
**Agent**: code-reviewer
**Tech context**: Tauri app boundary, evidence/acceptance review, no release-gate closure

**Description**:
Review the delivered result against the spec without changing code. Confirm the app ID `com.paolosantucci.minima`, existing SQLite schema and typed IPC command set are unchanged; no desktop capability leaked into mobile scopes; no new test/SQL/path IPC; no dev-server URL in packaged paths; register passes and blocked records are truthful; `container/common` gitlink unchanged. For the gated lanes, review the scripts/manifest and record the absent generated scaffolds as blocked, not as delivered. Write the handoff report with `MC-01`, `MC-02` and `MC-03` status, the three blocked lanes, all `G1`–`G7` open, and the exact remaining owner/runner prerequisites. Include a standing instruction to re-run this review after any gated lane executes; the report is point-in-time evidence, not a permanent M1 verdict. `MC-03` stays open; M1 is not finished.

**Test to write first** (TDD):
```
Review checklist first, then execute:
`node scripts/check-evidence.mjs docs/evidence/register.json` -> 0;
`git diff` on src-tauri/src, tauri.conf.json and container/common shows no boundary change;
`rg` finds no new IPC/path/SQL command and no dev URL in native/package inputs;
all blockers and open gates match the register. Any contradiction fails the task.
```

**Acceptance criteria**:
- [ ] Checklist created and every item observed, not assumed
- [ ] App ID, schema and typed IPC command set unchanged; no new product/IPC feature
- [ ] No desktop-only capability, browser fallback or dev URL in native/package paths
- [ ] `MC-03` explicitly open; `G1`–`G7` open; `MC-02` only as evidenced
- [ ] Report names exact prepared-host/licence/operator prerequisites and next action
- [ ] No code edits, permission widening or release claim

---

### TASK-17 — [GATED] Android scaffold generation and installed smoke

**Wave**: 7 (gated — do not dispatch automatically)
**Status**: [ ] (gated)
**Parallel**: yes (separate prepared host)
**Depends on**: TASK-07, TASK-13, TASK-16
**Spec refs**: FR-07, FR-12, FR-15, FR-16, FR-18, FR-19
**Files in scope**: `src-tauri/gen/android/**`, `docs/evidence/native/android-execution.json`, `docs/evidence/register.json`
**Agent**: android-app-expert
**Tech context**: Tauri 2 Android generation, Gradle debug APK, emulator install, real typed IPC smoke

**Description**:
Only on a prepared host with JDK, Android SDK/NDK, emulator, `adb`, accepted licences, a disposable emulator/profile and an operator. Run preflight, generate the real project, commit reviewed generated sources/config (TASK-01 already makes only `src-tauri/gen/android` trackable), build the debug APK, install and launch on the disposable emulator. Execute `docs/native-smoke.md` with the real picker and typed IPC; inspect terminated app-owned SQLite read-only. Prove child Cargo receives `--locked` with an actual log and a negative-drift test in a disposable copy. Update provenance/register with exact commit, package/fixture digests, runtime, device class, architecture and each step. A missing tool/licence/profile is `blocked`, never a pass.

**Test to write first** (TDD):
```
On the prepared host: preflight exit 0; generate produces the conventional project;
build log shows `--locked`; negative drift fails; APK installs and launches with
com.paolosantucci.minima; the shared smoke import/open/navigate/terminate/reopen passes;
read-only SQLite inspection matches title, fixture SHA-256 and recorded location.
If any prerequisite is absent, the run exits 2 blocked and the task stays unchecked.
```

**Acceptance criteria**:
- [ ] Real generated scaffold committed; no placeholder or handwritten substitute
- [ ] Locked build/install/launch and child-Cargo proof recorded
- [ ] Manual smoke completes all shared steps with real IPC and SQLite assertions
- [ ] Evidence binds exact commit, package/fixture SHA-256, runtime and app ID
- [ ] No permission expansion, test IPC, personal data or signing secret
- [ ] `MC-03` only improves if the other two lanes also pass; gates stay open
- [ ] UI compliance — canon absent at plan time (`docs/canon/ui-design-bible.md` does not exist); criterion advisory, revisit after `/ui-canon-bootstrap`. Generated scaffold keeps the existing reader UI and `src/style.css` baseline and adds no design surface (spec OQ-16).

---

### TASK-18 — [GATED] iOS scaffold generation and installed smoke

**Wave**: 7 (gated — do not dispatch automatically)
**Status**: [ ] (gated)
**Parallel**: yes (separate prepared host)
**Depends on**: TASK-08, TASK-13, TASK-16
**Spec refs**: FR-07, FR-13, FR-15, FR-16, FR-18, FR-19
**Files in scope**: `src-tauri/gen/apple/**`, `docs/evidence/native/ios-execution.json`, `docs/evidence/register.json`
**Agent**: ios-app-expert
**Tech context**: Tauri 2 iOS generation, Xcode simulator app, `simctl`, real typed IPC smoke

**Description**:
Only on a prepared Apple Silicon macOS host with Xcode and its licence accepted, XcodeGen, CocoaPods, the selected simulator runtime/UDID and an operator. Run preflight, generate the real project, commit reviewed generated sources/config (TASK-01 already makes only `src-tauri/gen/apple` trackable), build the simulator app, install/launch with `simctl`, execute the shared manual smoke and inspect the terminated simulator data container read-only. Prove child Cargo locking with actual logs and negative drift. Record provenance/register. Missing host/tool/runtime is `blocked`, never a pass.

**Test to write first** (TDD):
```
Preflight exit 0; generate shows the exact `ios init --ci --skip-targets-install` recipe;
build shows `--target aarch64-sim --no-sign --ci -- --locked`; negative drift fails;
`simctl install`/`launch` use the recorded UDID and app ID; shared smoke and read-only
SQLite assertions pass. Any missing prerequisite exits 2 blocked; task stays unchecked.
```

**Acceptance criteria**:
- [ ] Real generated scaffold committed; no placeholder or direct-Xcode bypass
- [ ] Locked simulator build and child-Cargo proof recorded
- [ ] Manual smoke completes with real IPC and read-only SQLite assertions
- [ ] Evidence binds exact commit, package/fixture SHA-256, runtime/UDID and app ID
- [ ] No signing identity, permission expansion, test IPC or personal data
- [ ] `MC-03` only improves if the other two lanes also pass; gates stay open
- [ ] UI compliance — canon absent at plan time (`docs/canon/ui-design-bible.md` does not exist); criterion advisory, revisit after `/ui-canon-bootstrap`. Generated scaffold keeps the existing reader UI and `src/style.css` baseline and adds no design surface (spec OQ-16).

---

### TASK-19 — [GATED] Flatpak build, install and installed smoke

**Wave**: 7 (gated — do not dispatch automatically)
**Status**: [ ] (gated)
**Parallel**: yes (separate prepared host)
**Depends on**: TASK-09, TASK-13, TASK-16
**Spec refs**: FR-14, FR-15, FR-16, FR-18, FR-19
**Files in scope**: `packaging/flatpak/**`, `docs/evidence/native/flatpak-execution.json`, `docs/evidence/register.json`
**Agent**: infra-ops
**Tech context**: Fedora x86_64 Flatpak builder, GNOME 51 runtime, document portal, sandbox smoke

**Description**:
Only on a prepared Fedora x86_64 host with `flatpak`, `flatpak-builder`, the named GNOME Platform/SDK 51, required extensions, WebKitGTK, an isolated user environment and an operator. Validate the tracked manifest, build and install the application offline from supplied locked/verified sources, launch with the declared narrow permissions, execute the shared manual smoke through the document portal and inspect app-owned SQLite read-only. Record exact runtime/SDK refs, OSTree commits, extensions, tool versions, artifact digests and result. A missing dependency or portal failure is `blocked`/`failed`; never widen permissions or substitute a newer SDK.

**Test to write first** (TDD):
```
Preflight exit 0 with exact refs/commits; build/install succeed offline; launch uses the
app ID; portal import completes the shared smoke; read-only SQLite matches title, fixture
SHA-256 and location. Sandbox inspection shows no network/broad-host/blanket-bus grant.
Missing runtime/SDK/extension exits 2 blocked; no automatic SDK substitution.
```

**Acceptance criteria**:
- [ ] Manifest validated against the prepared host; exact refs/OSTree/extensions recorded
- [ ] Offline build/install/launch uses only the supplied locked/verified sources
- [ ] Manual smoke completes through the document portal with SQLite assertions
- [ ] Sandbox has no network, broad host filesystem or blanket session-bus access
- [ ] Evidence binds commit, package/fixture SHA-256, runtime and app ID
- [ ] `MC-03` only improves if the other two lanes also pass; gates stay open

---

## 5. Conformance Rules

1. No task in wave N+1 may start before all tasks in wave N are `[x]`.
2. Any work not in this plan must be added to section 6 before it starts.
3. A task is complete only when all its acceptance criteria are checked.
4. Deviations are logged in section 6 before the deviating work begins.
5. Implementers must not act on assessment findings, tech debt, or code quality issues that are not listed in their task's spec refs and acceptance criteria.
6. Implementers must not modify files outside their task's **Files in scope** list.
7. **Gated wave**: TASK-17/18/19 must not be dispatched by the automated build. Without the prepared host, licence, disposable profile, runner and operator they stay unchecked and are recorded as `blocked`; they are not a pass. Leaving them unchecked is the expected outcome of this plan on the current host.
8. **Milestone truth**: completing this plan is not completing M1. `MC-03` remains open unless all three actual installed smoke results exist; `G1`–`G7` remain open; `MC-02` is only as strong as the clean CI/container execution actually recorded.
9. **No widening**: never install SDKs ad hoc, accept licences, add `sudo`, add network/broad filesystem/session-bus grants, add test IPC or clear personal data. Missing prerequisites produce exit 2/blocked.
10. **Common submodule**: `container/common/` is read-only here; no task may change its gitlink.
11. **Verification honesty**: L0 static tests are not L2 container proof or L3 installed smoke. A queued/pending/unavailable result is recorded as such.
12. **No help-update wave**: spec §6.3 is omitted; no user-facing help page is made stale.
13. **UI canon**: no task changes a UI surface; the canon-absent notice in §8 OQ-10/OQ-16 carries forward.
14. **Serialized register edits**: TASK-17/18/19 may execute on separate prepared hosts, but each writes its own `*-execution.json` and register incorporation is serialized by the operator; no two lanes edit `docs/evidence/register.json` concurrently.

---

## 6. Plan Changes

<!-- Append-only log. One line per change, structured format. -->

<!-- - YYYY-MM-DD | TASK-XX | added/removed/changed | reason | [LP-IMPACT] if applicable -->

- 2026-12-12 | TASK-01/02/03/05/06 | verified | Wave 1 tooling checks: 50 Node tests, Bash syntax, ShellCheck and Git scope passed. Both lockfiles are in the index with their original digests; the atomic commit is pending integration.
- 2026-12-12 | TASK-02 | clarified | Checksum-verified codeload archive includes PAX metadata; ignore metadata records and use validated entry names. Document the two-rename replacement gap and retained-backup recovery.
- 2026-12-12 | TASK-06 | changed | Adapters pass the exact commit into the helper and use Node serialization. Successful automated actions produce pending smoke evidence until the operator supplies observed steps.
- 2026-12-12 | TASK-06/07/08 | verification repair | Check the provenance destination and action log before running install/launch; verify the embedded application ID of the actual mobile package before installation.
- 2026-12-12 | TASK-09 | verification repair | Stage the manifest from the tested commit, copy only explicit package-cache inputs, refuse existing staging and unsafe profile paths, and avoid using another running instance as launch evidence.
- 2026-12-12 | TASK-04/07/08/09/10 | verified | 132 tooling tests pass; ShellCheck and evidence validation pass. Static and fake-command lane contracts only; no installed runtime or image build.
- 2026-12-12 | TASK-11/12/13 | verified | Locked CI and gated dispatch pass 160 local policy/tooling tests. Captured three blocked preflights from the M1 worktree against the assessed baseline, with separate Flatpak host probes. Exact dispatch commit and upload allowlist verified statically.
- 2026-12-12 | TASK-14 | reassigned | The static reviewer cannot run builds or tests. The test runner executes the sweep; the orchestrator records the report.
- 2026-12-12 | TASK-14 | verified | Clean-source locked frontend install/build, 152 units, 12 browser E2E, 22 Rust tests, 160 tooling tests and locked unbundled Linux debug build passed. Existing Rust formatting differences and missing host runtimes were recorded separately.
- 2026-12-12 | TASK-15 | verified | Setup, container and evidence documentation match the implemented commands and preflight artifacts; all 171 tooling tests and register validation pass.
- 2026-12-12 | TASK-09/16 | verification repair | Boundary review found that Flatpak's isolated staging omitted the Foliate archive required by the manifest. Add a failing source-staging assertion and restore the explicit copy before running the builder.
- 2026-12-12 | TASK-16 | verified | App and submodule boundaries confirmed. The staging regression was fixed; all 174 tooling tests and the evidence validator now pass. MC-01 met; the image and all installed native lanes still require external execution. [LP-IMPACT]
- 2026-12-12 | TASK-16 | handoff | Publish the verified foundation as an atomic branch commit with its linked requirements and new evidence. `DEVELOPMENT.md` records partial progress on the existing reproducibility criterion; the milestone and gated tasks remain active.
